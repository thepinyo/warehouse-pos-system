'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { join } = require('node:path');
const M = require('../model');

const run = promisify(execFile);
const url = process.env.DEMO_IMPORT_TEST_DATABASE_URL;
const psql = async (...args) => (await run('psql', [url, '-X', '-v', 'ON_ERROR_STOP=1', '-At', ...args])).stdout.trim();

test('real PostgreSQL atomically rejects a competing demo import', { skip: !url }, async () => {
  const target = new URL(url);
  assert.equal(target.hostname, '127.0.0.1');
  assert.equal(target.pathname, '/ws_demo_import_test');
  await psql('-c', 'create role anon; create role authenticated; create role service_role;');
  for (const migration of ['202612100001_account_foundation.sql', '202612100002_warehouse_data.sql', '202612100005_demo_import.sql']) {
    await psql('-f', join(__dirname, '../supabase/migrations', migration));
  }
  const store = '10000000-0000-4000-8000-000000000001';
  const user = '10000000-0000-4000-8000-000000000002';
  const warehouse = '10000000-0000-4000-8000-000000000003';
  await psql('-c', `insert into public.ws_users(id,line_subject) values ('${user}','fixture');
    insert into public.ws_sessions(token_hash,user_id,csrf_hash,expires_at) values ('session','${user}','csrf',now()+interval '1 hour');
    insert into public.ws_stores(id,name,status) values ('${store}','fixture','active');
    insert into public.ws_members(store_id,user_id,role) values ('${store}','${user}','owner');
    insert into public.ws_warehouses(id,store_id,name) values ('${warehouse}','${store}','fixture');`);
  const state = { ...M.sample(), catalog: [], movements: [] };
  const payload = JSON.stringify({ warehouse_id: warehouse, session_hash: 'session', csrf_hash: 'csrf', role: 'owner', revision: 0, state });
  const call = `select public.ws_demo_import_rpc('import', '${payload}'::jsonb)`;
  const first = spawn('psql', [url, '-X', '-v', 'ON_ERROR_STOP=1', '-At'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '', errors = '';
  first.stderr.on('data', chunk => { errors += chunk; });
  const locked = new Promise((resolve, reject) => {
    first.stdout.on('data', chunk => { output += chunk; if (output.includes('LOCK_ACQUIRED')) resolve(); });
    first.on('error', reject);
    first.on('exit', code => { if (code !== 0) reject(new Error(`first import failed: ${errors}`)); });
  });
  const finished = new Promise((resolve, reject) => {
    first.on('exit', code => code === 0 ? resolve() : reject(new Error(`first import failed: ${errors}`)));
    first.on('error', reject);
  });
  first.stdin.end(`begin;
select 1 from public.ws_store_data where store_id = '${store}' for update;
\\echo LOCK_ACQUIRED
select pg_sleep(1);
${call};
commit;
`);
  await locked;
  const second = psql('-c', call);
  const [, rejected] = await Promise.all([finished, second]);
  assert.deepEqual(JSON.parse(rejected), { error: 'stale' });
  assert.equal(await psql('-c', 'select revision from public.ws_store_data'), '1');
  assert.equal(await psql('-c', 'select count(*) from public.ws_demo_import_audit'), '1');
  assert.equal(await psql('-c', "select jsonb_array_length(state->'objects') from public.ws_warehouse_data"), String(state.objects.length));
});
