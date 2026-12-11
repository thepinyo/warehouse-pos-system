'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../model');
const { applyOperation, visibleState, dashboardSummary } = require('../server/warehouse-operations');

const product = { id: 'p', name: 'Tea', sku: 'T', barcode: '123', details: '', icon: '📦', image: '', tags: [], costCents: 500, priceCents: 800 };
function stateWithLegacy() {
  const state = M.sample();
  state.catalog = [product]; state.movements = [];
  state.objects.find(item => item.id === '7').productIds = ['p'];
  return state;
}

test('dashboard uses Bangkok calendar days, exact arithmetic and identifies incomplete stock', () => {
  const state = stateWithLegacy();
  state.objects.filter(M.isBox).forEach(item => { item.quantity = 0; });
  state.objects.find(item => item.id === '8').productIds = ['p'];
  state.objects.find(item => item.id === '8').stock = [{ productId: 'p', quantity: 3 }];
  state.objects.find(item => item.id === '7').quantity = 4;
  state.movements = [
    { type: 'sale', timestamp: '2026-03-01T16:59:59Z', quantity: 9, unitCents: 500 },
    { type: 'sale', timestamp: '2026-03-01T17:00:00Z', quantity: 999999999, unitCents: 99999999999 },
    { type: 'sale', timestamp: '2026-03-02T16:59:59Z', quantity: 2, unitCents: 123 },
    { type: 'sale', timestamp: '2026-03-02T17:00:00Z', quantity: 8, unitCents: 500 },
    { type: 'purchase', timestamp: '2026-03-02T12:00:00Z', quantity: 9, unitCents: 500 }
  ];
  const summary = dashboardSummary(state, 'manager', new Date('2026-03-02T05:00:00Z'));
  assert.deepEqual(summary.stock, { knownQuantity: '3', unknownLocations: 1, legacyBoxes: 1 });
  assert.deepEqual(summary.recordedSales, { quantity: '1000000001', revenueCents: '99999999899000000247' });
  assert.deepEqual(summary.financial, { cogsCents: null, profitCents: null, missingCostCount: 2 });
  assert.equal(dashboardSummary(state, 'employee', new Date('2026-03-02T05:00:00Z')).financial, undefined);
  assert.equal(dashboardSummary(state, 'assistant_manager', new Date('2026-03-02T05:00:00Z')).financial, undefined);
  assert.equal(dashboardSummary({ ...state, movements: [] }, 'owner', new Date('2026-03-02T05:00:00Z')).financial.cogsCents, null);
});

test('daily financial totals use exact sale snapshots and refuse incomplete or invalid history', () => {
  const state = stateWithLegacy();
  const now = new Date('2026-03-02T05:00:00Z');
  state.movements = [
    { id: 'a', type: 'sale', timestamp: '2026-03-01T17:00:00Z', quantity: 999999999, unitCents: 1 },
    { id: 'b', type: 'sale', timestamp: '2026-03-02T16:59:59Z', quantity: 2, unitCents: 123 },
    { type: 'sale', timestamp: '2026-03-02T17:00:00Z', quantity: 100, unitCents: 1 }
  ];
  const costs = { a: 99999999999, b: 100 };
  assert.deepEqual(dashboardSummary(state, 'manager', now, costs).financial, {
    cogsCents: '99999999899000000201', profitCents: '-99999999897999999956', missingCostCount: 0
  });
  costs.b = 0;
  assert.equal(dashboardSummary(state, 'owner', now, costs).financial.missingCostCount, 0, 'zero is a valid explicit cost');
  delete costs.b;
  assert.deepEqual(dashboardSummary(state, 'owner', now, costs).financial, { cogsCents: null, profitCents: null, missingCostCount: 1 });
  costs.b = -1;
  assert.equal(dashboardSummary(state, 'owner', now, costs).financial.cogsCents, null);
});

test('sale operation never embeds submitted or catalog costs in the movement', () => {
  let state = stateWithLegacy();
  state = applyOperation(state, 'assistant_manager', 'count', { boxId: '7', productId: 'p', quantity: 3 });
  const sold = applyOperation(state, 'employee', 'sale', {
    boxId: '7', productId: 'p', quantity: 2, unitCents: 800, unitCostCents: 1, costCents: 2
  });
  assert.equal(sold.movements.at(-1).unitCostCents, undefined);
  const invalid = structuredClone(sold);
  invalid.movements.at(-1).unitCostCents = -1;
  assert.equal(M.validState(invalid), false);
  invalid.movements.at(-1).unitCostCents = 1.5;
  assert.equal(M.validState(invalid), false);
  assert.equal(M.boxQuantity(sold.objects.find(item => item.id === '7'), 'p'), 1);
  const later = applyOperation(sold, 'owner', 'catalog', { product: { ...product, costCents: 700 } });
  assert.equal(later.movements.at(-1).unitCostCents, undefined);
  assert.deepEqual(dashboardSummary(later, 'owner', new Date(), { [sold.movements.at(-1).id]: 500 }).financial, { cogsCents: '1000', profitCents: '600', missingCostCount: 0 });
  for (const role of ['employee', 'assistant_manager']) {
    const visible = visibleState(later, role);
    assert.equal(visible.catalog[0].costCents, undefined);
    assert.equal(visible.movements.at(-1).unitCostCents, undefined);
    assert.equal(visible.movements.at(-1).unitCents, 800);
    assert.equal(dashboardSummary(later, role).financial, undefined);
  }
  assert.throws(() => applyOperation(later, 'employee', 'sale', { boxId: '7', productId: 'p', quantity: 2 }), /ไม่เพียงพอ/);
  assert.equal(later.movements.length, 2);
});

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

test('all stock roles can receive existing products but only catalog managers can create new ones', () => {
  for (const role of ['employee', 'assistant_manager', 'manager', 'owner', 'system_admin']) {
    const state = stateWithLegacy();
    const received = applyOperation(state, role, 'purchase', {
      boxId: '8', productId: 'p', quantity: 3, unitCents: 500, notes: '', photo: ''
    });
    assert.equal(M.boxQuantity(received.objects.find(item => item.id === '8'), 'p'), 3, `${role} can receive existing product`);
    assert.equal(received.movements.at(-1).type, 'purchase');
    assert.equal(M.boxQuantity(state.objects.find(item => item.id === '8'), 'p'), null, 'input state is unchanged');
    const input = {
      product: { ...product, id: undefined, barcode: `${role}-new`, name: 'New product' },
      boxId: '8', quantity: 2, unitCents: 500
    };
    if (['employee', 'assistant_manager'].includes(role)) assert.throws(() => applyOperation(state, role, 'receive_new', input), /ไม่มีสิทธิ/);
    else {
      const created = applyOperation(state, role, 'receive_new', input);
      assert.equal(created.catalog.length, 2);
      assert.equal(M.boxQuantity(created.objects.find(item => item.id === '8'), created.catalog[1].id), 2);
      assert.equal(created.movements.length, 1);
    }
  }
});

test('new catalog products reject a duplicate legacy barcode without changing stock', () => {
  const state = stateWithLegacy();
  const before = structuredClone(state);
  assert.throws(() => applyOperation(state, 'manager', 'receive_new', {
    product: { ...product, id: undefined, barcode: ' 123 ' }, boxId: '8', quantity: 2, unitCents: 500
  }), /บาร์โค้ดนี้มีอยู่/);
  assert.deepEqual(state, before);
});

test('unprivileged responses exclude costs and image bytes are checked', () => {
  let state = stateWithLegacy();
  state = applyOperation(state, 'manager', 'count', { boxId: '7', productId: 'p', quantity: 1 });
  assert.equal(visibleState(state, 'employee').catalog[0].costCents, undefined);
  assert.equal(visibleState(state, 'employee').movements[0].unitCents, undefined);
  assert.throws(() => applyOperation(state, 'manager', 'catalog', { product: { ...product, image: 'data:image/png;base64,Zm9v' } }), /ไม่ถูกต้อง/);
});
