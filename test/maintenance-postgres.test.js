'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { join } = require('node:path');
const M = require('../model');
const { applyOperation } = require('../server/warehouse-operations');

const url = process.env.MAINTENANCE_TEST_DATABASE_URL;
const run = promisify(execFile);
const psql = async (...args) => (await run('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-At', ...args])).stdout.trim();
const literal = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

test('maintenance drains in-flight legacy writes and the generation fence blocks old APIs', { skip: !url }, async () => {
  const target = new URL(url);
  assert.equal(target.hostname, '127.0.0.1');
  assert.equal(target.pathname, '/ws_maintenance_test');
  await psql('-c', `do $$ begin
    if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
    if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
    if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
  end $$;`);
  for (const migration of ['202612100001_account_foundation.sql', '202612100002_warehouse_data.sql', '202612100005_demo_import.sql']) {
    await psql('-f', join(__dirname, '../supabase/migrations', migration));
  }
  const store = '10000000-0000-4000-8000-000000000001';
  const user = '10000000-0000-4000-8000-000000000002';
  const warehouse = '10000000-0000-4000-8000-000000000003';
  const product = { id: 'coffee', name: 'Coffee', sku: 'coffee', barcode: '', details: '', icon: '📦', image: '', tags: [], costCents: 500, priceCents: 800 };
  const state = { ...M.sample(), catalog: [product], movements: [] };
  const box = state.objects.find(item => item.id === '7');
  box.productIds = [product.id];
  box.stock = [{ productId: product.id, quantity: 5 }];
  const withoutCatalog = { ...state };
  delete withoutCatalog.catalog;
  await psql('-c', `insert into public.ws_users(id,line_subject) values ('${user}','owner');
    insert into public.ws_sessions(token_hash,user_id,csrf_hash,expires_at) values ('owner','${user}','csrf',now()+interval '1 hour');
    insert into public.ws_stores(id,name,status) values ('${store}','fixture','active');
    insert into public.ws_members(store_id,user_id,role) values ('${store}','${user}','owner');
    insert into public.ws_warehouses(id,store_id,name) values ('${warehouse}','${store}','fixture');
    update public.ws_store_data set catalog=${literal([product])} where store_id='${store}';
    update public.ws_warehouse_data set state=${literal(withoutCatalog)} where warehouse_id='${warehouse}';`);
  const auth = { session_hash: 'owner', csrf_hash: 'csrf', warehouse_id: warehouse, role: 'owner', operation: 'sale' };
  const firstSale = applyOperation(state, 'owner', 'sale', { boxId: '7', productId: product.id, quantity: 1, unitCents: 800 });
  const nextSale = applyOperation(firstSale, 'owner', 'sale', { boxId: '7', productId: product.id, quantity: 1, unitCents: 800 });
  const call = (action, data) => `select public.ws_warehouse_rpc('${action}', ${literal(data)})`;
  const first = spawn('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-At'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let firstOutput = '', firstError = '';
  first.stderr.on('data', chunk => { firstError += chunk; });
  const firstDone = new Promise((resolve, reject) => {
    first.on('error', reject);
    first.on('exit', code => code === 0 ? resolve() : reject(new Error(firstError)));
  });
  const firstLocked = new Promise(resolve => first.stdout.on('data', chunk => {
    firstOutput += chunk;
    if (firstOutput.includes('FIRST_WRITTEN')) resolve();
  }));
  first.stdin.write(`set role service_role; begin; ${call('commit', { ...auth, revision: 0, state: firstSale })};\n\\echo FIRST_WRITTEN\n`);
  await firstLocked;
  const maintenance = run('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', join(__dirname, '../scripts/warehouse-maintenance-enter.sql')],
    { env: { ...process.env, PGAPPNAME: 'ws-maintenance-test' } });
  const waitForLock = async name => {
    for (let i = 0; i < 100; i++) {
      if (await psql('-c', `select count(*) from pg_stat_activity where application_name='${name}' and wait_event_type='Lock'`) === '1') return;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    throw new Error(`expected ${name} to wait for a lock`);
  };
  await waitForLock('ws-maintenance-test');
  const legacy = run('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-At', '-c',
    `set role service_role; ${call('commit', { ...auth, revision: 1, state: nextSale })}`],
  { env: { ...process.env, PGAPPNAME: 'ws-legacy-test' } });
  const legacyResult = legacy.then(() => null, error => error);
  await waitForLock('ws-legacy-test');
  first.stdin.end('commit;\n');
  await firstDone;
  await maintenance;
  assert.match((await legacyResult).stderr, /warehouse maintenance in progress/);
  assert.equal(await psql('-c', `select revision from public.ws_store_data where store_id='${store}'`), '1');
  await assert.rejects(psql('-f', join(__dirname, '../scripts/warehouse-maintenance-enter.sql')), /already exists/);
  await assert.rejects(psql('-f', join(__dirname, '../scripts/warehouse-maintenance-exit.sql')), /sale snapshot migration is not installed/);
  await assert.rejects(psql('-c', `update public.ws_store_data set revision=revision+1 where store_id='${store}'`), /warehouse maintenance in progress/);
  await psql('-f', join(__dirname, '../supabase/migrations/202612100006_sale_cost_snapshots.sql'));
  const oldSale = { ...auth, revision: 1, state: nextSale };
  await assert.rejects(psql('-c', `set role service_role; ${call('commit', oldSale)}`), /outdated warehouse API/);
  await assert.rejects(psql('-c', `set role service_role; select public.ws_demo_import_rpc('import', ${literal(auth)})`), /outdated warehouse API/);
  await assert.rejects(psql('-c', `set role service_role; ${call('commit', { ...oldSale, api_generation: 2 })}`), /warehouse maintenance in progress/);
  await psql('-f', join(__dirname, '../scripts/warehouse-maintenance-exit.sql'));
  await assert.rejects(psql('-c', `set role service_role; ${call('commit', oldSale)}`), /outdated warehouse API/);
  await psql('-c', `set role service_role; ${call('commit', { ...oldSale, api_generation: 2 })}`);
  assert.equal(await psql('-c', 'select count(*) from public.ws_sale_cost_snapshots'), '1');
});
