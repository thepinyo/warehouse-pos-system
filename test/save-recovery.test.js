'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const source = readFileSync(join(__dirname, '../app.js'), 'utf8');
const saveSource = source.slice(source.indexOf('  async function save('), source.indexOf('  async function commitState('));
assert.ok(saveSource.includes("api('/api/warehouse-data/apply'"));

function harness(api) {
  const main = { inert: false, hidden: false };
  const recovery = { hidden: true, setAttribute(name, value) { this[name] = value; } };
  const recoveryText = {}, reloadButton = {}, status = {}, reset = {};
  const ctx = { main, recovery, recoveryText, reloadButton, status, reset, api, renders: 0, notices: [] };
  const create = new Function('ctx', `
    const { main, recovery, recoveryText, reloadButton, api } = ctx;
    const document = { querySelector: () => main };
    const $ = id => id === 'save-status' ? ctx.status : ctx.reset;
    const warehouseId = 'warehouse';
    const canEdit = () => true;
    const render = () => { ctx.renders++; };
    const notify = message => ctx.notices.push(message);
    class ApiError extends Error { constructor(message, status) { super(message); this.status = status; } }
    let online = true, state = { quantity: 5 }, confirmedState = { quantity: 5 },
      role = 'owner', revision = 1, requiresReload = false, saving = false;
    ${saveSource}
    return { save, ApiError, snapshot: () => ({ state, requiresReload, saving }) };
  `);
  return { ...ctx, ...create(ctx), ctx };
}

test('pending save stays visible and prevents a duplicate request', async () => {
  let release, calls = 0;
  const wait = new Promise(resolve => { release = resolve; });
  const h = harness(async () => { calls++; await wait; return { state: { quantity: 4 }, role: 'owner', revision: 2 }; });
  const first = h.save(undefined, 'issue', {});
  assert.equal(h.main.inert, true);
  assert.equal(h.recovery.hidden, false);
  assert.equal(h.reloadButton.hidden, true);
  assert.match(h.recoveryText.textContent, /กำลังบันทึก/);
  assert.equal(await h.save(undefined, 'issue', {}), false);
  assert.equal(calls, 1);
  release();
  assert.equal(await first, true);
  assert.equal(h.main.inert, false);
  assert.equal(h.recovery.hidden, true);
  assert.equal(h.snapshot().state.quantity, 4);
});

test('conflicts and uncertain failures expose recovery while keeping edits locked', async () => {
  for (const kind of ['conflict', 'network']) {
    let h;
    h = harness(async () => { throw kind === 'conflict' ? new h.ApiError('ข้อมูลเปลี่ยนแล้ว', 409) : new TypeError('network'); });
    assert.equal(await h.save(undefined, 'issue', {}), false);
    assert.equal(h.main.inert, true);
    assert.equal(h.recovery.hidden, false);
    assert.equal(h.recovery.role, 'alert');
    assert.equal(h.reloadButton.hidden, false);
    assert.match(h.recoveryText.textContent, /ตรวจสอบยอดหรือประวัติ/);
    assert.equal(h.snapshot().state.quantity, 5);
    assert.equal(await h.save(undefined, 'issue', {}), false);
  }
});

test('validation failure unlocks the editor without presenting an uncertain outcome', async () => {
  let h;
  h = harness(async () => { throw new h.ApiError('จำนวนไม่ถูกต้อง', 400); });
  assert.equal(await h.save(undefined, 'issue', {}), false);
  assert.equal(h.main.inert, false);
  assert.equal(h.recovery.hidden, true);
  assert.deepEqual(h.ctx.notices, ['จำนวนไม่ถูกต้อง']);
});

test('duplicate movement submissions invoke stock recording only once', async () => {
  const movementSource = source.slice(source.indexOf('  let movementSaving = false;'), source.indexOf('  function renderReceiving()'));
  assert.ok(movementSource.includes("addEventListener('submit'"));
  let handler, finish, calls = 0;
  const pending = new Promise(resolve => { finish = resolve; });
  const form = { hidden: false, addEventListener(_type, callback) { handler = callback; } };
  const fields = {
    'movement-form': form, 'movement-price': { value: '0' },
    'movement-quantity': { value: '1' }, 'movement-notes': { value: '' }
  };
  new Function('$', 'recordStock', `
    let movementTarget = { type: 'issue', boxId: 'box', productId: 'product' };
    const priceInCents = () => 0, canSeeCost = () => true, notify = () => {};
    ${movementSource}
  `)(id => fields[id], async () => { calls++; await pending; return true; });
  const event = { preventDefault() {} };
  const first = handler(event), duplicate = handler(event);
  assert.equal(calls, 1);
  await duplicate;
  finish();
  await first;
  assert.equal(form.hidden, true);
});
