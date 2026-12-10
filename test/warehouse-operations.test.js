'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../model');
const { applyOperation, visibleState } = require('../server/warehouse-operations');

const product = { id: 'p', name: 'Tea', sku: 'T', barcode: '123', details: '', icon: '📦', image: '', tags: [], costCents: 500, priceCents: 800 };
function stateWithLegacy() {
  const state = M.sample();
  state.catalog = [product]; state.movements = [];
  state.objects.find(item => item.id === '7').productIds = ['p'];
  return state;
}

test('legacy unknown stock is never treated as zero and transfer preserves known totals', () => {
  let state = stateWithLegacy();
  assert.throws(() => applyOperation(state, 'employee', 'transfer', { boxId: '7', destinationBoxId: '8', productId: 'p', quantity: 1 }), /นับ/);
  assert.throws(() => applyOperation(state, 'employee', 'count', { boxId: '7', productId: 'p', quantity: 5 }), /สิทธิ/);
  state = applyOperation(state, 'assistant_manager', 'count', { boxId: '7', productId: 'p', quantity: 5 });
  state = applyOperation(state, 'employee', 'transfer', { boxId: '7', destinationBoxId: '8', productId: 'p', quantity: 2 });
  assert.equal(M.boxQuantity(state.objects.find(item => item.id === '7'), 'p'), 3);
  assert.equal(M.boxQuantity(state.objects.find(item => item.id === '8'), 'p'), 2);
  assert.throws(() => applyOperation(state, 'employee', 'transfer', { boxId: '7', destinationBoxId: '7', productId: 'p', quantity: 1 }), /ต่างกัน/);
  assert.throws(() => applyOperation(state, 'employee', 'transfer', { boxId: '7', destinationBoxId: '8', productId: 'p', quantity: 4 }), /ไม่เพียงพอ/);
  state = applyOperation(state, 'employee', 'transfer', { boxId: '7', destinationBoxId: '8', productId: 'p', quantity: 3 });
  assert.equal(M.boxQuantity(state.objects.find(item => item.id === '8'), 'p'), 5);
  assert.equal(state.objects.find(item => item.id === '8').productIds.length, 1);
});

test('layout cannot inject balances or silently discard linked products', () => {
  const state = stateWithLegacy();
  const layout = structuredClone(state);
  layout.objects.find(item => item.id === '7').stock = [{ productId: 'p', quantity: 999 }];
  const result = applyOperation(state, 'manager', 'layout', { layout });
  assert.equal(M.boxQuantity(result.objects.find(item => item.id === '7'), 'p'), null);
  layout.objects = layout.objects.filter(item => item.id !== '7');
  assert.throws(() => applyOperation(state, 'manager', 'layout', { layout }), /นำสินค้าออก/);
});

test('unknown destination requires an initial count and receipt creation is atomic', () => {
  let state = stateWithLegacy();
  state.objects.find(item => item.id === '8').productIds = ['p'];
  state = applyOperation(state, 'assistant_manager', 'count', { boxId: '7', productId: 'p', quantity: 5 });
  assert.throws(() => applyOperation(state, 'employee', 'transfer', { boxId: '7', destinationBoxId: '8', productId: 'p', quantity: 1 }), /ปลายทาง/);
  assert.equal(M.boxQuantity(state.objects.find(item => item.id === '7'), 'p'), 5);
  assert.throws(() => applyOperation(state, 'manager', 'receive_new', {
    product: { ...product, id: undefined, barcode: '789' }, boxId: 'missing', quantity: 5
  }), /ไม่พบ/);
  assert.equal(state.catalog.length, 1);
});

test('unprivileged responses exclude costs and image bytes are checked', () => {
  let state = stateWithLegacy();
  state = applyOperation(state, 'manager', 'count', { boxId: '7', productId: 'p', quantity: 1 });
  assert.equal(visibleState(state, 'employee').catalog[0].costCents, undefined);
  assert.equal(visibleState(state, 'employee').movements[0].unitCents, undefined);
  assert.throws(() => applyOperation(state, 'manager', 'catalog', { product: { ...product, image: 'data:image/png;base64,Zm9v' } }), /ไม่ถูกต้อง/);
});
