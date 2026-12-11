'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createHandler, AccountDenied } = require('../server/account-api');
const M = require('../model');

test('demo import is authorized, atomic, preserves history, and never overwrites', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    for (const migration of ['202612100001_account_foundation.sql', '202612100002_warehouse_data.sql', '202612100005_demo_import.sql', '202612100006_sale_cost_snapshots.sql']) {
      await db.exec(readFileSync(join(__dirname, '../supabase/migrations', migration), 'utf8'));
    }
    const rpc = async (action, data) => {
      const warehouse = action.startsWith('warehouse_'), demo = action.startsWith('demo_');
      try {
        return (await db.query(`select public.${warehouse ? 'ws_warehouse_rpc' : demo ? 'ws_demo_import_rpc' : 'ws_account_rpc'}($1,$2::jsonb) as result`,
          [warehouse ? action.slice(10) : demo ? action.slice(5) : action, JSON.stringify(data)])).rows[0].result;
      } catch (error) {
        if (/forbidden|unauthorized/.test(error.message)) throw new AccountDenied('forbidden');
        throw error;
      }
    };
    const hash = value => createHash('sha256').update(value).digest('hex');
    const users = {};
    for (const [i, name] of ['admin', 'owner', 'manager', 'employee', 'outsider'].entries()) {
      const session = String.fromCharCode(65 + i).repeat(43), csrf = String.fromCharCode(75 + i).repeat(43);
      users[name] = { session, csrf, auth: { session_hash: hash(session), csrf_hash: hash(csrf) } };
      await rpc('session_create', { subject: name, name, token_hash: hash(session), csrf_hash: hash(csrf) });
    }
    await db.exec("update public.ws_users set system_admin = true where line_subject = 'admin'");
    const store = await rpc('register_store', { ...users.owner.auth, name: 'Store' });
    await rpc('approve_store', { ...users.admin.auth, store_id: store.id });
    const one = await rpc('create_warehouse', { ...users.owner.auth, store_id: store.id, name: 'Empty' });
    const two = await rpc('create_warehouse', { ...users.owner.auth, store_id: store.id, name: 'Second' });
    for (const [name, role] of [['manager', 'manager'], ['employee', 'employee']]) {
      await rpc('create_invite', { ...users.owner.auth, store_id: store.id, role, warehouse_ids: [one.id], invite_hash: name });
      await rpc('accept_invite', { ...users[name].auth, invite_hash: name });
    }
    const handler = createHandler({ origin: 'https://example.test' }, rpc);
    const post = async (name, path, body) => {
      const { session, csrf } = users[name];
      const response = await handler(new Request(`https://example.test${path}`, {
        method: 'POST', headers: { origin: 'https://example.test', 'content-type': 'application/json',
          cookie: `__Host-ws-session=${session}; __Host-ws-csrf=${csrf}`, 'x-csrf-token': csrf },
        body: JSON.stringify(body)
      }));
      return { status: response.status, body: await response.json() };
    };
    const read = (user, warehouseId = one.id) => post(user, '/api/warehouse-data/read', { warehouseId });
    const imported = { ...M.sample(), catalog: [
      { id: 'tea', name: 'Tea', sku: 'T', barcode: '1', details: '', costCents: 500, priceCents: 800, tags: [], icon: '📦', image: '' },
      { id: 'unknown', name: 'Unknown', sku: 'U', barcode: '2', details: '', costCents: 1, priceCents: 2, tags: [], icon: '📦', image: '' }
    ], movements: [] };
    imported.objects.find(item => item.id === '7').productIds = ['unknown'];
    const created = M.recordMovement(imported, { id: 'event-1', type: 'purchase', boxId: '7', productId: 'tea',
      quantity: 3, unitCents: 500, notes: '', photo: '', timestamp: '2026-01-01T00:00:00Z', location: 'Shelf' });
    assert.ok(created.state);
    const sold = M.recordMovement(created.state, { id: 'event-2', type: 'sale', boxId: '7', productId: 'tea',
      quantity: 1, unitCents: 800, notes: '', photo: '', timestamp: new Date().toISOString(), location: 'Shelf' });
    const source = sold.state;
    const send = (user, warehouseId = one.id, state = source, revision = 0) =>
      post(user, '/api/warehouse-data/import', { warehouseId, revision, state });
    assert.equal((await send('employee')).status, 403);
    assert.equal((await send('outsider')).status, 403);
    assert.equal((await send('manager', two.id)).status, 403);
    assert.equal((await send('owner', one.id, { ...source, extra: 'unsupported' })).status, 400);
    assert.equal((await send('owner', one.id, { ...source, movements: source.movements.map(entry => entry.type === 'sale' ? { ...entry, unitCostCents: 0 } : entry) })).status, 400);
    assert.equal((await send('owner', one.id, { ...source, catalog: [{ ...source.catalog[0], image: 'data:image/png;base64,YQ==' }] })).status, 400);
    assert.equal((await send('owner', one.id, { ...source, name: 'ก'.repeat(140000) })).status, 400);
    assert.equal((await send('owner', one.id, source, 1)).status, 409);
    await db.query("update public.ws_warehouse_data set state = jsonb_set(state, '{width}', '9') where warehouse_id = $1", [two.id]);
    assert.equal((await send('owner', two.id)).status, 409);
    assert.equal((await read('owner', two.id)).body.state.width, 9);
    await db.query("update public.ws_warehouse_data set state = jsonb_set(state, '{width}', '8') where warehouse_id = $1", [two.id]);
    const raced = await Promise.all([send('manager'), send('owner')]);
    assert.deepEqual(raced.map(item => item.status).sort(), [200, 409]);
    const result = raced.find(item => item.status === 200);
    assert.deepEqual(result.body.state, source);
    assert.equal(M.boxQuantity(result.body.state.objects.find(item => item.id === '7'), 'unknown'), null);
    assert.equal(result.body.state.movements[0].unitCents, 500);
    assert.deepEqual(result.body.dashboard.financial, { cogsCents: null, profitCents: null, missingCostCount: 1 });
    assert.deepEqual((await read('owner')).body.state, source);
    assert.equal((await send('owner', one.id, source, 1)).status, 409);
    assert.equal((await send('owner', two.id, source, 1)).status, 409);
    const audits = (await db.query('select object_count, product_count, movement_count from public.ws_demo_import_audit')).rows;
    assert.deepEqual(audits, [{ object_count: source.objects.length, product_count: 2, movement_count: source.movements.length }]);
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from public.ws_demo_import_audit'), /permission denied/);
      await assert.rejects(db.query("select public.ws_demo_import_rpc('import','{}'::jsonb)"), /permission denied/);
      await db.exec('reset role');
    }
  } finally { await db.close(); }
});
