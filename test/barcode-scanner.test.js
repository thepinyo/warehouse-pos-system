'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const source = readFileSync(require.resolve('../app.js'), 'utf8');
const readerSource = source.slice(source.indexOf('  let decoderLoad;'), source.indexOf('  function setScannedBarcode'));
const zoomSource = source.slice(source.indexOf('  function showCameraZoom'), source.indexOf("  $('scan-start').addEventListener"));
const cameraSource = source.slice(source.indexOf("  $('scan-start').addEventListener"), source.indexOf("  $('scan-stop').addEventListener"));
const matchSource = source.slice(source.indexOf('  function normalizedBarcode'), source.indexOf('  function updateReceiveProducts'));

test('barcode reader uses native detection when available', async () => {
  const native = class { async detect(source) { return [{ rawValue: source }]; } };
  const context = vm.createContext({ window: { BarcodeDetector: native }, BarcodeDetector: native });
  const reader = await vm.runInContext(`${readerSource}\nbarcodeReader()`, context);
  assert.equal((await reader.detect('123'))[0].rawValue, '123');
});

test('barcode reader falls back to local decoder and propagates unexpected failures', async () => {
  class NotFoundException extends Error {}
  class ChecksumException extends Error {}
  class FormatException extends Error {}
  class BrowserMultiFormatReader {
    decode(source) {
      if (source === 'empty') throw new NotFoundException();
      if (source === 'failure') throw new Error('decoder failed');
      return { getText: () => source };
    }
  }
  const context = vm.createContext({ window: { ZXing: { BrowserMultiFormatReader, NotFoundException, ChecksumException, FormatException } } });
  const reader = await vm.runInContext(`${readerSource}\nbarcodeReader()`, context);
  assert.equal((await reader.detect('123'))[0].rawValue, '123');
  assert.equal((await reader.detect('empty')).length, 0);
  await assert.rejects(reader.detect('failure'), /decoder failed/);
});

test('scanned barcodes match exactly, including legacy duplicates', () => {
  const context = vm.createContext({});
  const match = vm.runInContext(`${matchSource}\nmatchingBarcodes`, context);
  const products = [{ barcode: 'AbC' }, { barcode: ' abc ' }, { barcode: 'abc1' }, { barcode: '' }];
  assert.equal(match(products, ' ABC ').length, 2);
  assert.equal(match(products, 'missing').length, 0);
  assert.equal(match(products, ' ').length, 0);
});

test('camera zoom is offered only when supported and reports the applied setting', async () => {
  const elements = {
    'scan-zoom': { disabled: false, addEventListener(type, handler) { this.change = handler; } },
    'scan-zoom-controls': { hidden: true },
    'scan-zoom-value': {},
    'scan-status': {}
  };
  const context = vm.createContext({ $: id => elements[id] });
  vm.runInContext(`let cameraStream, cameraRequest = 0;\n${zoomSource}
    globalThis.setTrack = track => { cameraStream = { getVideoTracks: () => [track] }; cameraRequest++; };
    globalThis.show = showCameraZoom;`, context);
  context.show({});
  assert.equal(elements['scan-zoom-controls'].hidden, true);
  context.show({ getCapabilities() { throw new Error('unavailable'); }, applyConstraints() {} });
  assert.match(elements['scan-status'].textContent, /ตรวจสอบการซูมไม่ได้/);
  let actual = 1;
  const track = {
    getCapabilities: () => ({ zoom: { min: 1, max: 3, step: 0.1 } }),
    getSettings: () => ({ zoom: actual }),
    applyConstraints: async constraints => { actual = constraints.advanced[0].zoom; }
  };
  context.setTrack(track);
  context.show(track);
  assert.equal(elements['scan-zoom-controls'].hidden, false);
  assert.equal(elements['scan-zoom-value'].textContent, '1.0×');
  elements['scan-zoom'].value = '2';
  await elements['scan-zoom'].change({ currentTarget: elements['scan-zoom'] });
  assert.equal(elements['scan-zoom-value'].textContent, '2.0×');
  track.applyConstraints = async () => { throw new Error('unsupported'); };
  await elements['scan-zoom'].change({ currentTarget: elements['scan-zoom'] });
  assert.match(elements['scan-status'].textContent, /ซูมกล้องไม่ได้/);
  assert.equal(elements['scan-zoom'].disabled, false);
});

test('a late detector failure cannot stop a newer camera request', async () => {
  const elements = Object.fromEntries(['scan-start', 'scan-stop', 'scan-status', 'scan-video', 'scan-preview', 'scan-image'].map(id => [id, {}]));
  elements['scan-start'].addEventListener = (type, handler) => { elements['scan-start'].click = handler; };
  Object.assign(elements['scan-video'], { play: async () => {}, readyState: 2, videoWidth: 1280 });
  let rejectDetection;
  const detector = { detect: () => new Promise((resolve, reject) => { rejectDetection = reject; }) };
  const stream = { getTracks: () => [], getVideoTracks: () => [] };
  const timers = [];
  const context = vm.createContext({
    $: id => elements[id], window: { isSecureContext: true }, document: { hidden: false },
    navigator: { mediaDevices: { getUserMedia: async () => stream } },
    barcodeReader: async () => detector, showCameraZoom() {}, setScannedBarcode() {},
    setTimeout: fn => { timers.push(fn); return timers.length; }
  });
  vm.runInContext(`let cameraStream, cameraRequest = 0, scanImageRequest = 0, scanFrame, page = 'receiving';
    function stopCamera() { cameraRequest++; cameraStream = null; }
    ${cameraSource}
    globalThis.replaceCamera = stream => { cameraRequest++; cameraStream = stream; };
    globalThis.currentCamera = () => cameraStream;`, context);
  await elements['scan-start'].click();
  const pending = timers.shift()();
  const newer = {};
  context.replaceCamera(newer);
  elements['scan-status'].textContent = 'new camera';
  rejectDetection(new Error('late failure'));
  await pending;
  assert.equal(context.currentCamera(), newer);
  assert.equal(elements['scan-status'].textContent, 'new camera');
});
