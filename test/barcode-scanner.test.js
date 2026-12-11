'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const source = readFileSync(require.resolve('../app.js'), 'utf8');
const readerSource = source.slice(source.indexOf('  let decoderLoad;'), source.indexOf('  function setScannedBarcode'));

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
