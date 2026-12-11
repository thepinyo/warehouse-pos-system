'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createHandler, AccountDenied } = require('../server/account-api');
const { createLogin } = require('../server/line-oauth');

test('account API and database compose for approval and scoped single-use invitation', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    await db.exec(readFileSync(join(__dirname, '../supabase/migrations/202612100001_account_foundation.sql'), 'utf8'));
    const rpc = async (action, data) => {
      try { return (await db.query('select public.ws_account_rpc($1,$2::jsonb) as value', [action, JSON.stringify(data)])).rows[0].value; }
      catch { throw new AccountDenied('rejected'); }
    };
    const origin = 'https://warehouse.example';
    const config = { origin, line: { channelId: '123', channelSecret: 'secret', redirectUri: `${origin}/api/auth/callback` } };
    const handler = createHandler(config, rpc, { createLogin, completeLogin: async (_config, _tx, callback) => ({ subject: callback.code, name: callback.code }) });
    const login = async subject => {
      const start = await handler(new Request(`${origin}/api/auth/start`));
      const cookie = start.headers.getSetCookie()[0].split(';')[0];
      const state = new URL(start.headers.get('location')).searchParams.get('state');
      const callback = await handler(new Request(`${origin}/api/auth/callback?state=${state}&code=${subject}`, { headers: { cookie } }));
      assert.equal(callback.status, 303);
      assert.equal(callback.headers.get('location'), `${origin}/`);
      const parts = callback.headers.getSetCookie().filter(item => item.startsWith('__Host-ws-session=') || item.startsWith('__Host-ws-csrf=')).map(item => item.split(';')[0]);
      return { cookie: parts.join('; '), csrf: parts.find(item => item.startsWith('__Host-ws-csrf=')).split('=')[1] };
    };
    const post = (who, path, body) => handler(new Request(`${origin}${path}`, {
      method: 'POST', headers: { cookie: who.cookie, origin, 'content-type': 'application/json', 'x-csrf-token': who.csrf }, body: JSON.stringify(body)
    }));
    const admin = await login('admin'), owner = await login('owner'), employee = await login('employee');
    await db.exec("update public.ws_users set system_admin = true where line_subject = 'admin'");
    const registered = await post(owner, '/api/stores/register', { name: 'Store' });
    const store = await registered.json();
    assert.equal(store.status, 'pending');
    assert.equal((await post(owner, '/api/warehouses/create', { storeId: store.id, name: 'A' })).status, 403);
    assert.equal((await post(owner, '/api/stores/approve', { storeId: store.id })).status, 403);
    assert.equal((await post(admin, '/api/stores/approve', { storeId: store.id })).status, 200);
    const warehouse = await (await post(owner, '/api/warehouses/create', { storeId: store.id, name: 'A' })).json();
    const created = await (await post(owner, '/api/invitations/create', { storeId: store.id, role: 'employee', warehouseIds: [warehouse.id] })).json();
    const invite = new URLSearchParams(new URL(created.url).hash.slice(1)).get('invite');
    assert.equal((await post(employee, '/api/invitations/accept', { token: invite })).status, 200);
    assert.equal((await post(employee, '/api/invitations/accept', { token: invite })).status, 403);
    const visible = await (await post(employee, '/api/warehouses/list', { storeId: store.id })).json();
    assert.deepEqual(visible.map(item => item.id), [warehouse.id]);
    assert.equal((await post(employee, '/api/warehouses/create', { storeId: store.id, name: 'B' })).status, 403);
    assert.equal((await post(employee, '/api/stock/update', { storeId: store.id })).status, 400);
    const account = who => handler(new Request(`${origin}/api/account`, { headers: { cookie: who.cookie } }));
    assert.equal((await account(owner)).status, 200);
    assert.equal((await account(owner)).status, 200);
    assert.equal((await account({ cookie: '' })).status, 401);
    assert.equal((await post(employee, '/api/auth/logout', {})).status, 200);
    assert.equal((await account(employee)).status, 401);
    await db.exec("update public.ws_sessions set expires_at = now() - interval '1 minute' where user_id = (select id from public.ws_users where line_subject = 'owner')");
    assert.equal((await account(owner)).status, 401);
  } finally { await db.close(); }
});
