'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { join } = require('node:path');
const M = require('../model');
const { applyOperation } = require('../server/warehouse-operations');

const url = process.env.SALE_SNAPSHOT_TEST_DATABASE_URL;
const run = promisify(execFile);
const psql = async (...args) => (await run('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-At', ...args])).stdout.trim();
const literal = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

test('real PostgreSQL isolates snapshots and serializes catalog changes with legacy sales', { skip: !url }, async () => {
  const target = new URL(url);
  assert.equal(target.hostname, '127.0.0.1');
  assert.equal(target.pathname, '/ws_sale_snapshot_test');
  await psql('-c', `do $$ begin
    if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
    if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
    if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
  end $$;`);
  for (const migration of ['202612100001_account_foundation.sql', '202612100002_warehouse_data.sql', '202612100005_demo_import.sql', '202612100006_sale_cost_snapshots.sql']) {
    await psql('-f', join(__dirname, '../supabase/migrations', migration));
  }
  const store = '10000000-0000-4000-8000-000000000001';
  const owner = '10000000-0000-4000-8000-000000000002';
  const warehouse = '10000000-0000-4000-8000-000000000003';
  const employee = '10000000-0000-4000-8000-000000000004';
  const product = { id: 'coffee', name: 'Coffee', sku: 'coffee', barcode: '', details: '', icon: '📦', image: '', tags: [], costCents: 500, priceCents: 800 };
  const state = { ...M.sample(), catalog: [product], movements: [] };
  const box = state.objects.find(item => item.id === '7');
  box.productIds = [product.id];
  box.stock = [{ productId: product.id, quantity: 5 }];
  const withoutCatalog = { ...state };
  delete withoutCatalog.catalog;
  await psql('-c', `insert into public.ws_users(id,line_subject) values ('${owner}','owner'), ('${employee}','employee');
    insert into public.ws_sessions(token_hash,user_id,csrf_hash,expires_at) values
      ('owner-session','${owner}','csrf',now()+interval '1 hour'),
      ('employee-session','${employee}','csrf',now()+interval '1 hour');
    insert into public.ws_stores(id,name,status) values ('${store}','fixture','active');
    insert into public.ws_members(store_id,user_id,role) values ('${store}','${owner}','owner'), ('${store}','${employee}','employee');
    insert into public.ws_warehouses(id,store_id,name) values ('${warehouse}','${store}','fixture');
    insert into public.ws_access(store_id,user_id,warehouse_id) values ('${store}','${employee}','${warehouse}');
    update public.ws_store_data set catalog=${literal([product])} where store_id='${store}';
    update public.ws_warehouse_data set state=${literal(withoutCatalog)} where warehouse_id='${warehouse}';`);
  const employeeAuth = { session_hash: 'employee-session', csrf_hash: 'csrf', warehouse_id: warehouse };
  const ownerAuth = { ...employeeAuth, session_hash: 'owner-session' };
  const call = (action, data) => `select public.ws_warehouse_rpc('${action}', ${literal(data)})`;
  const query = async (action, data) => JSON.parse(await psql('-c', `set role service_role; ${call(action, data)}`));
  const legacyState = (await query('read', employeeAuth)).state;
  const next = applyOperation(legacyState, 'employee', 'sale', { boxId: '7', productId: product.id, quantity: 2, unitCents: 800 });
  const sale = { ...employeeAuth, api_generation: 2, revision: 0, role: 'employee', operation: 'sale', state: next };
  const committed = await query('commit', sale);
  assert.equal(committed.revision, 1);
  assert.equal(committed.state.movements.at(-1).unitCostCents, undefined);
  assert.equal((await query('read', employeeAuth)).state.movements.at(-1).unitCostCents, undefined);
  assert.equal((await query('summary', employeeAuth)).unitCosts, undefined);
  assert.equal((await query('summary', ownerAuth)).unitCosts[next.movements.at(-1).id], 500);
  await assert.rejects(psql('-c', 'set role service_role; select * from public.ws_sale_cost_snapshots'), /permission denied/);
  await assert.rejects(psql('-c', "set role service_role; select public.ws_warehouse_rpc_v1('read', '{}'::jsonb)"), /permission denied/);

  const legacyRead = await query('read', employeeAuth);
  const nextSale = applyOperation(legacyRead.state, 'employee', 'sale', { boxId: '7', productId: product.id, quantity: 1, unitCents: 800 });
  const first = spawn('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-At'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '', errors = '';
  first.stderr.on('data', chunk => { errors += chunk; });
  const locked = new Promise((resolve, reject) => {
    first.stdout.on('data', chunk => { output += chunk; if (output.includes('LOCK_ACQUIRED')) resolve(); });
    first.on('error', reject);
    first.on('exit', code => { if (code !== 0) reject(new Error(errors)); });
  });
  const finished = new Promise((resolve, reject) => {
    first.on('exit', code => code === 0 ? resolve() : reject(new Error(errors)));
    first.on('error', reject);
  });
  first.stdin.end(`begin;
    select 1 from public.ws_store_data where store_id='${store}' for update;
    \\echo LOCK_ACQUIRED
    select pg_sleep(1);
    update public.ws_store_data set catalog=${literal([{ ...product, costCents: 3000 }])}, revision=revision+1 where store_id='${store}';
    commit;`);
  await locked;
  const competing = query('commit', { ...employeeAuth, api_generation: 2, operation: 'sale', role: 'employee', revision: legacyRead.revision, state: nextSale });
  const [, rejected] = await Promise.all([finished, competing]);
  assert.equal(rejected.conflict, true);
  const current = await query('read', employeeAuth);
  const retry = applyOperation(current.state, 'employee', 'sale', { boxId: '7', productId: product.id, quantity: 1, unitCents: 800 });
  await query('commit', { ...employeeAuth, api_generation: 2, operation: 'sale', role: 'employee', revision: current.revision, state: retry });
  const costs = (await query('summary', ownerAuth)).unitCosts;
  assert.equal(costs[next.movements.at(-1).id], 500);
  assert.equal(costs[retry.movements.at(-1).id], 3000);
});
