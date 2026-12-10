'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { join } = require('node:path');

const run = promisify(execFile);
const url = process.env.BOOTSTRAP_TEST_DATABASE_URL;
const psql = async (...args) => (await run('psql', [url, '-X', '-v', 'ON_ERROR_STOP=1', '-At', ...args])).stdout.trim();

test('real PostgreSQL serializes competing first-admin bootstraps', { skip: !url }, async () => {
  const target = new URL(url);
  assert.equal(target.hostname, '127.0.0.1');
  assert.equal(target.pathname, '/ws_bootstrap_test');
  await psql('-c', 'create role anon; create role authenticated; create role service_role;');
  for (const migration of ['202612100001_account_foundation.sql', '202612100003_system_admin_management.sql', '202612100004_admin_bootstrap.sql']) {
    await psql('-1', '-f', join(__dirname, '../supabase/migrations', migration));
  }
  const first = spawn('psql', [url, '-X', '-v', 'ON_ERROR_STOP=1', '-At'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '', errors = '';
  first.stderr.on('data', chunk => { errors += chunk; });
  const locked = new Promise((resolve, reject) => {
    first.stdout.on('data', chunk => { output += chunk; if (output.includes('LOCK_ACQUIRED')) resolve(); });
    first.on('error', reject);
    first.on('exit', code => { if (code !== 0) reject(new Error(`first transaction failed: ${errors}`)); });
  });
  first.stdin.write(`begin;
select pg_advisory_xact_lock(4996269000053910852::bigint);
\\echo LOCK_ACQUIRED
select pg_sleep(1);
select public.ws_bootstrap_rpc('session', '{"subject":"first","name":"first","token_hash":"first","csrf_hash":"first"}');
commit;
`);
  first.stdin.end();
  const finished = new Promise((resolve, reject) => {
    first.on('exit', code => code === 0 ? resolve() : reject(new Error(`first transaction failed: ${errors}`)));
    first.on('error', reject);
  });
  await locked;
  const second = psql('-c', `select public.ws_bootstrap_rpc('session', '{"subject":"second","name":"second","token_hash":"second","csrf_hash":"second"}')`);
  await Promise.all([finished, second]);
  assert.equal(await psql('-c', "select string_agg(line_subject, ',') from public.ws_users where system_admin"), 'first');
  assert.equal(await psql('-c', 'select count(*) from public.ws_system_admin_audit where enabled'), '1');
  assert.equal(await psql('-c', 'select completed from public.ws_admin_bootstrap'), 't');
});
