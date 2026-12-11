'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const M = require('../model');
const source = readFileSync(join(__dirname, '../app.js'), 'utf8');
const cameraSource = source.slice(source.indexOf('  function cameraCoords('), source.indexOf('  function poly('));
const viewSource = source.slice(source.indexOf('  function viewExtents('), source.indexOf('  function drawShelfLabel('));
const imageSource = source.slice(source.indexOf('  function productArt('), source.indexOf('  function renderStructureItems('));
const previewSource = source.slice(source.indexOf('  function locationPreview('), source.indexOf('  function renderStructureItems('));
const descriptionSource = source.slice(source.indexOf('  function locationDescription('), source.indexOf('  function drawLocatedBox('));
assert.ok(cameraSource.includes('function project('));
assert.ok(viewSource.includes('function focusedZoom('));
assert.ok(imageSource.includes('function productArt('));

function camera(viewMode, viewRotation, viewport, item) {
  const state = M.sample();
  const svg = { getBoundingClientRect: () => viewport, setAttribute: (_name, value) => { svg.viewBox = value.split(' ').map(Number); } };
  const create = new Function('M', 'state', 'svg', 'viewMode', 'viewRotation', 'item', `
    const $ = () => svg;
    let focusBoxId = item.id, focusAmount = 1, zoom = 1;
    ${cameraSource}
    ${viewSource}
    zoom = focusedZoom(item); applyViewBox();
    return { zoom, project, box: boxViewGeometry(item) };
  `);
  return { ...create(M, state, svg, viewMode, viewRotation, item), viewBox: svg.viewBox };
}

test('focused box remains fully visible and enlarged across views and viewport sizes', () => {
  const sample = M.sample();
  for (const viewport of [{ width: 540, height: 360 }, { width: 310, height: 320 }]) {
    for (const id of ['4', '7', '8', '9']) {
      for (const [mode, rotation] of [['isometric', 0], ['isometric', 1], ['isometric', 2], ['isometric', 3], ['front', 0], ['side', 0], ['top', 0]]) {
        const item = sample.objects.find(object => object.id === id);
        const { box, project, viewBox, zoom } = camera(mode, rotation, viewport, item);
        const corners = [];
        for (const x of [box.x1, box.x2]) for (const y of [box.y1, box.y2]) for (const z of [box.base, box.base + box.height]) corners.push(project(x, y, z));
        const xs = corners.map(point => point[0]), ys = corners.map(point => point[1]);
        const [left, top, width, height] = viewBox;
        assert.ok(Math.min(...xs) >= left && Math.max(...xs) <= left + width, `${mode} ${rotation} ${id} horizontal`);
        assert.ok(Math.min(...ys) >= top && Math.max(...ys) <= top + height, `${mode} ${rotation} ${id} vertical`);
        const pixels = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * Math.min(viewport.width / width, viewport.height / height);
        assert.ok(pixels >= 55 || zoom === 10, `${mode} ${rotation} ${id} size ${pixels}`);
      }
    }
  }
});

test('product art uses validated images and falls back to the icon if missing or broken', () => {
  function element(tag) {
    return { tag, children: [], attributes: {}, listeners: {},
      append(child) { this.children.push(child); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, callback) { this.listeners[name] = callback; } };
  }
  const artFor = new Function('M', 'document', `${imageSource}; return productArt;`)(M, { createElement: element });
  const base = { name: 'Tea', icon: '📦' };
  const image = artFor({ ...base, image: 'data:image/png;base64,AAAA' });
  assert.equal(image.children[0].tag, 'img');
  assert.equal(image.children[0].alt, 'รูป Tea');
  image.children[0].listeners.error();
  assert.equal(image.children[0].textContent, '📦');
  for (const value of ['', 'https://example.test/untrusted.png']) {
    const fallback = artFor({ ...base, image: value });
    assert.equal(fallback.children[0].textContent, '📦');
    assert.equal(fallback.children[0].attributes['aria-hidden'], 'true');
  }
});

test('isometric thumbnails frame and highlight the actual shelf or floor box without changing the model', () => {
  const state = M.sample();
  const before = JSON.stringify(state);
  const element = tag => ({
    tag, attributes: {}, children: [],
    setAttribute(name, value) { this.attributes[name] = value; },
    append(...children) { this.children.push(...children); }
  });
  const svgElement = (tag, attributes) => Object.assign(element(tag), { attributes });
  const boxViewGeometry = box => box.shelfId ? M.placedBoxGeometry(state, box) : M.floorBoxGeometry(box);
  const drawingSource = source.slice(source.indexOf('  const points ='), source.indexOf('  function drawBox('));
  const render = new Function('M', 'state', 'document', 'svgElement', 'boxViewGeometry',
    `let viewMode = 'top', viewRotation = 2; ${drawingSource} ${previewSource} return locationPreview;`)(M, state, { createElement: element }, svgElement, boxViewGeometry);
  const describe = new Function('M', 'state', `${descriptionSource} return locationDescription;`)(M, state);
  const context = {
    shelves: state.objects.filter(item => item.type === 'shelf'),
    areas: state.objects.filter(item => item.type === 'floor'),
    boxes: state.objects.filter(item => M.isBox(item))
  };
  const positions = [];
  for (const id of ['7', '9', '4']) {
    const box = state.objects.find(item => item.id === id), geometry = boxViewGeometry(box);
    const preview = render(box, context), scene = preview.children[0];
    assert.equal(preview.attributes['aria-hidden'], 'true');
    const outline = scene.children.find(child => child.attributes.class === 'location-preview-target');
    const corners = outline.attributes.points.split(' ').map(point => point.split(',').map(Number));
    const expectedX = ((geometry.x1 + geometry.x2) / 2 - (geometry.y1 + geometry.y2) / 2) * 36 + state.depth * 36 + 30;
    const expectedY = ((geometry.x1 + geometry.x2) / 2 + (geometry.y1 + geometry.y2) / 2) * 18 + 130 - geometry.base - geometry.height / 2;
    const [left, top, width, height] = scene.attributes.viewBox.split(' ').map(Number);
    assert.ok(Math.abs((left + width / 2) - expectedX) < 1e-8);
    assert.ok(Math.abs((top + height / 2) - expectedY) < 1e-8);
    assert.ok(corners.every(([x, y]) => x >= left && x <= left + width && y >= top && y <= top + height));
    assert.ok(scene.children.some(child => child.attributes.fill === box.color));
    if (box.shelfId) assert.ok(scene.children.some(child => child.attributes.fill === state.objects.find(item => item.id === box.shelfId).color));
    positions.push([expectedX, expectedY]);
    assert.match(describe(box), box.shelfId ? /ชั้นวาง [AB].*ชั้น.*แถว.*ช่อง/ : /พื้นที่สินค้า.*กว้าง.*ลึก/);
    assert.ok(describe(box).includes(box.sku || box.id));
  }
  assert.equal(new Set(positions.map(point => point.join(','))).size, 3);
  assert.equal(JSON.stringify(state), before);
  const floor = state.objects.find(item => item.id === '4');
  const oldView = render(floor, context).children[0].attributes.viewBox;
  floor.x += .25;
  assert.notEqual(render(floor, context).children[0].attributes.viewBox, oldView);
});
