'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createHandler } = require('../server/account-api');
const M = require('../model');

test('warehouse API enforces scope, roles, stock and optimistic concurrency', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    for (const migration of ['202612100001_account_foundation.sql', '202612100002_warehouse_data.sql']) {
      await db.exec(readFileSync(join(__dirname, '../supabase/migrations', migration), 'utf8'));
    }
    const rpc = async (action, data) => {
      const isWarehouse = action.startsWith('warehouse_');
      try {
        return (await db.query(`select public.${isWarehouse ? 'ws_warehouse_rpc' : 'ws_account_rpc'}($1,$2::jsonb) as result`,
          [isWarehouse ? action.slice(10) : action, JSON.stringify(data)])).rows[0].result;
      } catch (e) {
        if (/forbidden|unauthorized|invalid warehouses/.test(e.message)) {
          const { AccountDenied } = require('../server/account-api');
          throw new AccountDenied(e.message);
        }
        throw e;
      }
    };
    const hash = value => createHash('sha256').update(value).digest('hex');
    const credentials = {};
    for (const [index, user] of ['admin', 'owner', 'employee', 'assistant', 'outsider', 'manager', 'admin2'].entries()) {
      const session = String.fromCharCode(65 + index).repeat(43), csrf = String.fromCharCode(75 + index).repeat(43);
      credentials[user] = { session, csrf, auth: { session_hash: hash(session), csrf_hash: hash(csrf) } };
      await rpc('session_create', { subject: user, name: user, token_hash: hash(session), csrf_hash: hash(csrf) });
    }
    await db.exec("update public.ws_users set system_admin = true where line_subject in ('admin', 'admin2')");
    const store = await rpc('register_store', { ...credentials.owner.auth, name: 'Store' });
    await rpc('approve_store', { ...credentials.admin.auth, store_id: store.id });
    const one = await rpc('create_warehouse', { ...credentials.owner.auth, store_id: store.id, name: 'One' });
    const two = await rpc('create_warehouse', { ...credentials.owner.auth, store_id: store.id, name: 'Two' });
    const otherStore = await rpc('register_store', { ...credentials.outsider.auth, name: 'Other' });
    await rpc('approve_store', { ...credentials.admin.auth, store_id: otherStore.id });
    const otherWarehouse = await rpc('create_warehouse', { ...credentials.outsider.auth, store_id: otherStore.id, name: 'Other warehouse' });
    for (const [user, role] of [['employee', 'employee'], ['assistant', 'assistant_manager'], ['manager', 'manager']]) {
      await rpc('create_invite', { ...credentials.owner.auth, store_id: store.id, role, warehouse_ids: [one.id], invite_hash: user });
      await rpc('accept_invite', { ...credentials[user].auth, invite_hash: user });
    }
    await rpc('create_invite', { ...credentials.owner.auth, store_id: store.id, role: 'employee', warehouse_ids: [one.id], invite_hash: 'admin2' });
    await rpc('accept_invite', { ...credentials.admin2.auth, invite_hash: 'admin2' });
    const handler = createHandler({ origin: 'https://example.test' }, rpc);
    async function request(user, path, body) {
      const { session, csrf } = credentials[user];
      const response = await handler(new Request(`https://example.test${path}`, {
        method: 'POST', headers: { origin: 'https://example.test', 'content-type': 'application/json',
          cookie: `__Host-ws-session=${session}; __Host-ws-csrf=${csrf}`, 'x-csrf-token': csrf },
        body: JSON.stringify(body)
      }));
      return { status: response.status, body: await response.json() };
    }
    const read = (user, id = one.id) => request(user, '/api/warehouse-data/read', { warehouseId: id });
    const apply = (user, revision, operation, input, id = one.id) => request(user, '/api/warehouse-data/apply', { warehouseId: id, revision, operation, input });
    assert.equal((await read('employee', two.id)).status, 403);
    assert.equal((await read('manager', two.id)).status, 403);
    assert.equal((await read('outsider')).status, 403);
    assert.equal((await read('owner', otherWarehouse.id)).status, 403);
    await db.exec("update public.ws_stores set status = 'pending'");
    assert.equal((await read('owner')).status, 403);
    await db.exec("update public.ws_stores set status = 'active'");
    let response = await read('owner');
    assert.equal(response.status, 200);
    const layout = M.sample();
    response = await apply('owner', response.body.revision, 'layout', { layout });
    assert.equal(response.status, 200);
    const product = { name: 'Tea', sku: 'T', barcode: '123', details: '', icon: '📦', image: '', tags: ['drink'], costCents: 500, priceCents: 800 };
    response = await apply('owner', response.body.revision, 'catalog', { product });
    assert.equal(response.status, 200);
    const id = response.body.state.catalog[0].id;
    const secondRead = await read('owner', two.id);
    assert.equal(secondRead.body.state.catalog[0].id, id);
    const secondLayout = await apply('owner', secondRead.body.revision, 'layout', { layout }, two.id);
    assert.equal(secondLayout.status, 200);
    const secondStock = await apply('owner', secondLayout.body.revision, 'purchase', { boxId: '7', productId: id, quantity: 1 }, two.id);
    assert.equal(secondStock.status, 200);
    const deletion = await apply('owner', secondStock.body.revision, 'catalog', { removeId: id });
    assert.equal(deletion.status, 400);
    assert.match(deletion.body.error, /สินค้านี้ยังเชื่อมอยู่/);
    response = await read('owner');
    const rev = response.body.revision;
    assert.equal((await apply('employee', rev, 'layout', { layout })).status, 403);
    assert.equal((await apply('employee', rev, 'catalog', { product })).status, 403);
    assert.equal((await apply('assistant', rev, 'catalog', { product })).status, 403);
    assert.equal((await read('manager')).body.state.catalog[0].costCents, 500);
    response = await apply('employee', rev, 'purchase', { boxId: '7', productId: id, quantity: 5 });
    assert.equal(response.status, 200);
    assert.equal(response.body.state.catalog[0].costCents, undefined);
    assert.equal(response.body.state.movements[0].unitCents, undefined);
    assert.equal((await read('employee')).body.state.catalog[0].costCents, undefined);
    assert.equal((await apply('assistant', rev, 'sale', { boxId: '7', productId: id, quantity: 1 })).status, 409);
    const revision = response.body.revision;
    assert.equal((await apply('employee', revision, 'issue', { boxId: '7', productId: id, quantity: 6 })).status, 400);
    response = await apply('employee', revision, 'transfer', { boxId: '7', destinationBoxId: '8', productId: id, quantity: 2 });
    assert.equal(response.status, 200);
    assert.equal(M.boxQuantity(response.body.state.objects.find(box => box.id === '7'), id), 3);
    assert.equal(M.boxQuantity(response.body.state.objects.find(box => box.id === '8'), id), 2);
    assert.equal(response.body.state.movements.length, 2);
    assert.equal((await apply('employee', response.body.revision, 'count', { boxId: '7', productId: id, quantity: 0 })).status, 403);
    const saved = await read('owner');
    assert.equal(saved.body.state.movements[0].unitCents, 500);
    assert.equal(saved.body.state.catalog[0].costCents, 500);
    const raceRevision = saved.body.revision;
    let arrivals = 0, release;
    const barrier = new Promise(resolve => { release = resolve; });
    const racingRpc = async (action, data) => {
      const result = await rpc(action, data);
      if (action === 'warehouse_read' && ++arrivals === 2) release();
      if (action === 'warehouse_read') await barrier;
      return result;
    };
    const raceHandler = createHandler({ origin: 'https://example.test' }, racingRpc);
    const racingRequest = async () => {
      const { session, csrf } = credentials.employee;
      return raceHandler(new Request('https://example.test/api/warehouse-data/apply', {
        method: 'POST', headers: { origin: 'https://example.test', 'content-type': 'application/json',
          cookie: `__Host-ws-session=${session}; __Host-ws-csrf=${csrf}`, 'x-csrf-token': csrf },
        body: JSON.stringify({ warehouseId: one.id, revision: raceRevision, operation: 'issue', input: { boxId: '7', productId: id, quantity: 2 } })
      }));
    };
    const raced = await Promise.all([racingRequest(), racingRequest()]);
    assert.deepEqual(raced.map(result => result.status).sort(), [200, 409]);
    const afterRace = await read('owner');
    assert.equal(M.boxQuantity(afterRace.body.state.objects.find(box => box.id === '7'), id), 1);
    assert.equal(afterRace.body.state.movements.length, 3);
    const created = await apply('owner', afterRace.body.revision, 'receive_new', {
      product: { ...product, name: 'Coffee', barcode: '456' }, boxId: '7', quantity: 4, photo: '', notes: ''
    });
    assert.equal(created.status, 200);
    const coffee = created.body.state.catalog.find(item => item.barcode === '456');
    assert.equal(M.boxQuantity(created.body.state.objects.find(item => item.id === '7'), coffee.id), 4);
    assert.equal((await read('owner', two.id)).body.state.catalog.find(item => item.barcode === '456').id, coffee.id);
    const failedNew = await apply('owner', created.body.revision, 'receive_new', {
      product: { ...product, name: 'Bad', barcode: '789' }, boxId: 'missing', quantity: 4
    });
    assert.equal(failedNew.status, 400);
    assert.equal((await read('owner')).body.state.catalog.some(item => item.barcode === '789'), false);
    await assert.rejects(rpc('warehouse_commit', {
      ...credentials.employee.auth, warehouse_id: one.id, operation: null, role: 'employee',
      revision: afterRace.body.revision, state: afterRace.body.state
    }), /forbidden/);
    await assert.rejects(rpc('warehouse_commit', {
      ...credentials.employee.auth, warehouse_id: one.id, operation: 'purchase', role: 'manager',
      revision: afterRace.body.revision, state: afterRace.body.state
    }), /forbidden/);
    const listMembers = user => request(user, '/api/members/list', { storeId: store.id });
    const updateMember = (user, userId, role, warehouseIds) => request(user, '/api/members/update', { storeId: store.id, userId, role, warehouseIds });
    const revokeMember = (user, userId) => request(user, '/api/members/revoke', { storeId: store.id, userId });
    const listing = await listMembers('owner');
    assert.equal(listing.status, 200);
    const member = name => listing.body.find(item => item.name === name);
    const employeeId = member('employee').userId, ownerId = member('owner').userId;
    const managerId = member('manager').userId, assistantId = member('assistant').userId;
    const admin2Id = member('admin2').userId;
    assert.equal(member('owner').manageable, false);
    assert.equal(member('admin2').systemAdmin, true);
    assert.equal(member('admin2').manageable, false);
    assert.deepEqual(member('employee').warehouseIds, [one.id]);
    assert.equal((await listMembers('employee')).status, 403);
    assert.equal((await listMembers('outsider')).status, 403);
    assert.equal((await updateMember('employee', employeeId, 'manager', [one.id])).status, 403);
    assert.equal((await updateMember('owner', ownerId, 'manager', [one.id])).status, 403);
    assert.equal((await updateMember('owner', employeeId, 'owner', [])).status, 403);
    assert.equal((await updateMember('owner', employeeId, 'manager', [otherWarehouse.id])).status, 403);
    assert.equal((await read('employee', one.id)).status, 200);
    assert.deepEqual((await listMembers('owner')).body.find(item => item.userId === employeeId).warehouseIds, [one.id]);
    assert.equal((await updateMember('owner', employeeId, 'employee', [])).status, 400);
    const outsiderId = (await db.query("select id from public.ws_users where line_subject = 'outsider'")).rows[0].id;
    assert.equal((await updateMember('owner', outsiderId, 'manager', [one.id])).status, 403);
    assert.equal((await request('owner', '/api/members/list', { storeId: otherStore.id })).status, 403);
    assert.equal((await revokeMember('admin', admin2Id)).status, 403);
    assert.equal((await updateMember('admin', ownerId, 'employee', [one.id])).status, 400);
    assert.equal((await revokeMember('admin', ownerId)).status, 400);
    assert.equal((await updateMember('owner', managerId, 'employee', [one.id])).status, 200);
    assert.equal((await read('manager')).body.state.catalog[0].costCents, undefined);
    assert.equal((await apply('manager', created.body.revision, 'layout', { layout })).status, 403);
    assert.equal((await request('manager', '/api/warehouse-data/apply', {
      warehouseId: one.id, revision: created.body.revision, expectedRole: 'manager', operation: 'issue',
      input: { boxId: '7', productId: id, quantity: 1 }
    })).status, 403);
    await assert.rejects(rpc('warehouse_commit', {
      ...credentials.manager.auth, warehouse_id: one.id, operation: 'purchase', role: 'manager',
      revision: created.body.revision, state: created.body.state
    }), /forbidden/);
    assert.equal((await updateMember('owner', employeeId, 'employee', [two.id])).status, 200);
    assert.equal((await read('employee', one.id)).status, 403);
    assert.equal((await read('employee', two.id)).status, 200);
    assert.equal((await revokeMember('owner', employeeId)).status, 200);
    assert.equal((await read('employee', two.id)).status, 403);
    assert.deepEqual((await rpc('me', { session_hash: credentials.employee.auth.session_hash })).stores, []);
    assert.equal((await read('owner')).body.state.movements.length, 4);
    assert.equal((await updateMember('admin', assistantId, 'owner', [])).status, 200);
    assert.equal((await updateMember('owner', assistantId, 'employee', [one.id])).status, 403);
    const ownerRace = await Promise.all([
      updateMember('admin', ownerId, 'employee', [one.id]),
      updateMember('admin', assistantId, 'employee', [one.id])
    ]);
    assert.deepEqual(ownerRace.map(item => item.status).sort(), [200, 400]);
    assert.equal((await listMembers('admin')).body.filter(item => item.role === 'owner').length, 1);
    await db.exec("update public.ws_stores set status = 'pending'");
    assert.equal((await listMembers('admin')).status, 403);
    assert.equal((await revokeMember('admin', managerId)).status, 403);
    assert.equal((await updateMember('admin', managerId, 'employee', [one.id])).status, 403);
    await db.exec("update public.ws_stores set status = 'active'");
    await db.exec('set role anon');
    await assert.rejects(db.query('select * from public.ws_warehouse_data'), /permission denied/);
    await assert.rejects(db.query("select public.ws_warehouse_rpc('read','{}'::jsonb)"), /permission denied/);
    await db.exec('reset role');
  } finally { await db.close(); }
});
