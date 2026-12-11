'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createHandler } = require('../server/account-api');
const M = require('../model');

test('warehouse API does not expose restricted snapshot maps', async () => {
  const session = 'S'.repeat(43), csrf = 'C'.repeat(43);
  const warehouseId = '89c9947a-9532-4c44-9d73-c62cebe38ada';
  const state = { ...M.sample(), catalog: [], movements: [] };
  const read = async role => {
    const handler = createHandler({ origin: 'https://example.test' }, async action => {
      assert.equal(action, 'warehouse_summary');
      return { revision: 7, role, state, ...(role === 'owner' ? { unitCosts: { 'private-id': 500 } } : {}) };
    });
    const response = await handler(new Request('https://example.test/api/warehouse-data/read', {
      method: 'POST', headers: { origin: 'https://example.test', 'content-type': 'application/json',
        cookie: `__Host-ws-session=${session}; __Host-ws-csrf=${csrf}`, 'x-csrf-token': csrf },
      body: JSON.stringify({ warehouseId })
    }));
    return { status: response.status, body: await response.json() };
  };
  const owner = await read('owner');
  assert.equal(owner.status, 200);
  assert.equal(owner.body.unitCosts, undefined);
  assert.doesNotMatch(JSON.stringify((await read('employee')).body), /unitCosts|cogsCents|profitCents/);
});

test('warehouse API enforces scope, roles, stock and optimistic concurrency', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    for (const migration of ['202612100001_account_foundation.sql', '202612100002_warehouse_data.sql', '202612100005_demo_import.sql', '202612100006_sale_cost_snapshots.sql']) {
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
    assert.equal((await apply('employee', rev, 'receive_new', {
      product: { ...product, id: undefined, barcode: 'new-employee' }, boxId: '8', quantity: 1
    })).status, 403);
    assert.equal((await read('manager')).body.state.catalog[0].costCents, 500);
    response = await apply('employee', rev, 'purchase', { boxId: '7', productId: id, quantity: 5 });
    assert.equal(response.status, 200);
    assert.equal(response.body.state.catalog[0].costCents, undefined);
    assert.equal(response.body.state.movements[0].unitCents, undefined);
    assert.equal(response.body.dashboard.financial, undefined);
    const employeeRead = await read('employee');
    assert.equal(employeeRead.body.state.catalog[0].costCents, undefined);
    assert.equal(employeeRead.body.dashboard.financial, undefined);
    assert.deepEqual(employeeRead.body.dashboard.stock, { knownQuantity: '5', unknownLocations: 0, legacyBoxes: 3 });
    assert.equal((await read('owner', two.id)).body.dashboard.stock.knownQuantity, '1');
    assert.equal((await read('manager')).body.dashboard.financial.cogsCents, null);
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
      if (action === 'warehouse_summary' && ++arrivals === 2) release();
      if (action === 'warehouse_summary') await barrier;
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
    const duplicate = await apply('manager', created.body.revision, 'receive_new', {
      product: { ...product, id: undefined, name: 'Duplicate coffee', barcode: ' 456 ' }, boxId: '8', quantity: 2
    });
    assert.equal(duplicate.status, 400);
    assert.equal((await read('owner')).body.state.catalog.filter(item => item.barcode?.trim() === '456').length, 1);
    assert.equal((await read('owner')).body.state.movements.length, 4);
    const failedNew = await apply('owner', created.body.revision, 'receive_new', {
      product: { ...product, name: 'Bad', barcode: '789' }, boxId: 'missing', quantity: 4
    });
    assert.equal(failedNew.status, 400);
    assert.equal((await read('owner')).body.state.catalog.some(item => item.barcode === '789'), false);
    const employeeSale = await apply('employee', created.body.revision, 'sale', {
      boxId: '7', productId: coffee.id, quantity: 2, unitCents: 2000, unitCostCents: 1, costCents: 2
    });
    assert.equal(employeeSale.status, 200);
    assert.equal(employeeSale.body.state.movements.at(-1).unitCostCents, undefined);
    assert.equal(employeeSale.body.dashboard.financial, undefined);
    assert.doesNotMatch(JSON.stringify(employeeSale.body), /unitCostCents|costCents|cogsCents|profitCents/);
    const saleRead = await read('owner');
    assert.equal(saleRead.body.state.movements.at(-1).unitCostCents, undefined);
    const firstSaleId = saleRead.body.state.movements.at(-1).id;
    assert.equal((await db.query('select cost_unit_cents from public.ws_sale_cost_snapshots where warehouse_id = $1 and movement_id = $2', [one.id, firstSaleId])).rows[0].cost_unit_cents, 500);
    assert.deepEqual(saleRead.body.dashboard.financial, { cogsCents: '1000', profitCents: '3000', missingCostCount: 0 });
    const assistantSaleRead = await read('assistant');
    assert.equal(assistantSaleRead.body.state.movements.at(-1).unitCostCents, undefined);
    assert.doesNotMatch(JSON.stringify(assistantSaleRead.body), /unitCostCents|costCents|cogsCents|profitCents/);
    const priceEdit = await apply('owner', saleRead.body.revision, 'catalog', { product: { ...coffee, costCents: 3000 } });
    assert.equal(priceEdit.status, 200);
    assert.equal(priceEdit.body.state.movements.at(-1).unitCostCents, undefined);
    assert.deepEqual(priceEdit.body.dashboard.financial, saleRead.body.dashboard.financial);
    let reads = 0, releaseSecondReads;
    const secondReads = new Promise(resolve => { releaseSecondReads = resolve; });
    const concurrentRpc = async (action, data) => {
      const result = await rpc(action, data);
      if (action === 'warehouse_summary') {
        reads++;
        if (reads === 2) releaseSecondReads();
        await secondReads;
      }
      return result;
    };
    const concurrentHandler = createHandler({ origin: 'https://example.test' }, concurrentRpc);
    const concurrent = async (user, operation, input) => {
      const { session, csrf } = credentials[user];
      return concurrentHandler(new Request('https://example.test/api/warehouse-data/apply', {
        method: 'POST', headers: { origin: 'https://example.test', 'content-type': 'application/json',
          cookie: `__Host-ws-session=${session}; __Host-ws-csrf=${csrf}`, 'x-csrf-token': csrf },
        body: JSON.stringify({ warehouseId: one.id, revision: priceEdit.body.revision, operation, input })
      }));
    };
    const competing = await Promise.all([
      concurrent('employee', 'sale', { boxId: '7', productId: coffee.id, quantity: 1, unitCents: 2000, unitCostCents: 1 }),
      concurrent('owner', 'catalog', { product: { ...coffee, costCents: 4000 } })
    ]);
    assert.deepEqual(competing.map(item => item.status).sort(), [200, 409]);
    let afterCompeting = await read('owner');
    if (competing[0].status === 409) {
      const retried = await apply('employee', afterCompeting.body.revision, 'sale', { boxId: '7', productId: coffee.id, quantity: 1, unitCents: 2000 });
      assert.equal(retried.status, 200);
      afterCompeting = await read('owner');
      assert.equal(afterCompeting.body.dashboard.financial.cogsCents, '5000');
    } else assert.equal(afterCompeting.body.dashboard.financial.cogsCents, '4000');
    assert.equal(afterCompeting.body.state.movements.at(-2).unitCostCents, undefined);
    assert.equal((await read('owner', two.id)).body.dashboard.recordedSales.quantity, '0');
    const beforeLegacy = await rpc('warehouse_read', { ...credentials.employee.auth, warehouse_id: one.id });
    const legacyNext = require('../server/warehouse-operations').applyOperation(beforeLegacy.state, 'employee', 'sale', {
      boxId: '7', productId: coffee.id, quantity: 1, unitCents: 2000, unitCostCents: 1
    });
    const legacyCommit = {
      ...credentials.employee.auth, warehouse_id: one.id, operation: 'sale', role: 'employee',
      revision: beforeLegacy.revision, state: legacyNext
    };
    await assert.rejects(rpc('warehouse_commit', legacyCommit), /outdated warehouse API/);
    const legacyResult = await rpc('warehouse_commit', { ...legacyCommit, api_generation: 2 });
    assert.equal(legacyResult.state.movements.at(-1).unitCostCents, undefined);
    const legacyRead = await rpc('warehouse_read', { ...credentials.employee.auth, warehouse_id: one.id });
    assert.equal(legacyRead.state.movements.at(-1).unitCostCents, undefined);
    const privateSummary = await rpc('warehouse_summary', { ...credentials.owner.auth, warehouse_id: one.id });
    assert.equal(privateSummary.unitCosts[legacyNext.movements.at(-1).id], beforeLegacy.state.catalog.find(item => item.id === coffee.id).costCents);
    const employeeSummary = await rpc('warehouse_summary', { ...credentials.employee.auth, warehouse_id: one.id, role: 'owner' });
    assert.equal(employeeSummary.unitCosts, undefined);
    const injected = structuredClone(legacyRead.state);
    injected.movements.at(-1).unitCostCents = 1;
    await assert.rejects(rpc('warehouse_commit', {
      ...credentials.owner.auth, warehouse_id: one.id, api_generation: 2, operation: 'layout', role: 'owner',
      revision: legacyRead.revision, state: injected
    }), /ws_no_embedded_sale_cost/);
    assert.equal((await rpc('warehouse_read', { ...credentials.owner.auth, warehouse_id: one.id })).revision, legacyRead.revision);
    await db.exec('set role service_role');
    await assert.rejects(db.query('select * from public.ws_sale_cost_snapshots'), /permission denied/);
    await assert.rejects(db.query("select public.ws_warehouse_rpc_v1('read', '{}'::jsonb)"), /permission denied/);
    await db.exec('reset role');
    await assert.rejects(rpc('warehouse_commit', {
      ...credentials.employee.auth, warehouse_id: one.id, api_generation: 2, operation: null, role: 'employee',
      revision: afterRace.body.revision, state: afterRace.body.state
    }), /forbidden/);
    await assert.rejects(rpc('warehouse_commit', {
      ...credentials.employee.auth, warehouse_id: one.id, api_generation: 2, operation: 'purchase', role: 'manager',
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
    assert.equal((await apply('manager', legacyRead.revision, 'layout', { layout })).status, 403);
    assert.equal((await request('manager', '/api/warehouse-data/apply', {
      warehouseId: one.id, revision: created.body.revision, expectedRole: 'manager', operation: 'issue',
      input: { boxId: '7', productId: id, quantity: 1 }
    })).status, 403);
    await assert.rejects(rpc('warehouse_commit', {
      ...credentials.manager.auth, warehouse_id: one.id, api_generation: 2, operation: 'purchase', role: 'manager',
      revision: created.body.revision, state: created.body.state
    }), /forbidden/);
    assert.equal((await updateMember('owner', employeeId, 'employee', [two.id])).status, 200);
    assert.equal((await read('employee', one.id)).status, 403);
    assert.equal((await read('employee', two.id)).status, 200);
    assert.equal((await revokeMember('owner', employeeId)).status, 200);
    assert.equal((await read('employee', two.id)).status, 403);
    assert.deepEqual((await rpc('me', { session_hash: credentials.employee.auth.session_hash })).stores, []);
    assert.equal((await read('owner')).body.state.movements.length, 7);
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
