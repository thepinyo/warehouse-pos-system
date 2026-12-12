'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const source = readFileSync(require.resolve('../app.js'), 'utf8');
const imageSource = source.slice(source.indexOf('  class ImagePreparationError'), source.indexOf('  const preparedImages'));
const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function harness({ width = 3000, height = 2000, encode, failDecode = false } = {}) {
  const draws = [], revoked = [];
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({
      fillRect() { draws.push('white'); },
      drawImage(image, x, y, w, h) { draws.push([w, h]); }
    }),
    toBlob(callback, type, quality) { callback(encode(type, quality)); }
  };
  class Image {
    constructor() { this.naturalWidth = width; this.naturalHeight = height; }
    set src(value) { queueMicrotask(() => failDecode ? this.onerror() : this.onload()); }
  }
  class FileReader {
    async readAsDataURL(blob) {
      this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`;
      this.onload();
    }
  }
  const context = vm.createContext({
    Image, Blob, Uint8Array, FileReader,
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL: url => revoked.push(url) },
    document: { createElement: () => canvas }
  });
  return { read: vm.runInContext(`${imageSource}\nreadCatalogImage`, context), draws, revoked };
}

test('large images are resized and compressed before returning a server-sized data URL', async () => {
  const h = harness({ encode: (type, quality) => new Blob([Buffer.alloc(quality > 0.8 ? 250000 : 150000)], { type }) });
  const result = await h.read(new File([pngHeader, Buffer.alloc(250000)], 'large.png', { type: 'image/png' }));
  assert.match(result, /^data:image\/webp;base64,/);
  assert.equal(Buffer.from(result.split(',')[1], 'base64').length, 150000);
  assert.deepEqual(h.draws[0], [1280, 853]);
  assert.deepEqual(h.revoked, ['blob:test']);
});

test('small images are kept and missing MIME types are corrected from their signature', async () => {
  const h = harness({ width: 100, height: 80 });
  const result = await h.read(new File([pngHeader], 'small.png'));
  assert.match(result, /^data:image\/png;base64,/);
  assert.deepEqual(h.draws, []);
});

test('JPEG fallback paints a white background when WebP encoding is unavailable', async () => {
  const h = harness({ encode: type => new Blob([Buffer.alloc(1000)], { type: type === 'image/webp' ? 'image/png' : type }) });
  const result = await h.read(new File([pngHeader, Buffer.alloc(210000)], 'large.png', { type: 'image/png' }));
  assert.match(result, /^data:image\/jpeg;base64,/);
  assert.ok(h.draws.includes('white'));
});

test('invalid, unsupported and failed conversions reject instead of saving an image', async () => {
  const h = harness({ encode: () => null });
  await assert.rejects(h.read(new File(['not an image'], 'bad.png', { type: 'image/png' })), /เลือกรูป/);
  await assert.rejects(h.read(new File([pngHeader, Buffer.alloc(210000)], 'large.png', { type: 'image/png' })), /ไม่สามารถย่อรูปได้/);
  assert.deepEqual(h.revoked, ['blob:test']);
  const broken = harness({ failDecode: true });
  await assert.rejects(broken.read(new File([pngHeader], 'broken.png', { type: 'image/png' })), /เปิดรูปไม่ได้/);
  assert.deepEqual(broken.revoked, ['blob:test']);
});
