'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createHandler, getConfig, database, AccountDenied } = require('../server/account-api');
const { createLogin } = require('../server/line-oauth');

const env = { APP_ORIGIN: 'https://warehouse.example', SUPABASE_URL: 'https://project.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'secret', LINE_CHANNEL_ID: '123', LINE_CHANNEL_SECRET: 'secret' };
const config = getConfig(env), origin = env.APP_ORIGIN;
const session = 'S'.repeat(43), csrf = 'C'.repeat(43);
const storeId = '20c6f82a-90f8-4423-bd32-8ac76bd2b876', warehouseId = '89c9947a-9532-4c44-9d73-c62cebe38ada';
const sha = value => createHash('sha256').update(value).digest('hex');
const cookie = `__Host-ws-session=${session}; __Host-ws-csrf=${csrf}`;
function makeRequest(path, { method = 'POST', body = {}, headers = {} } = {}) {
  return new Request(origin + path, { method, headers: {
    cookie, origin, 'content-type': 'application/json', 'x-csrf-token': csrf, ...headers
  }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
}
function mock() {
  const calls = [];
  const rpc = async (action, data) => {
    calls.push({ action, data });
    if (action === 'me') return { name: 'User', system_admin: false, stores: [] };
    if (action === 'oauth_consume') return { nonce: 'N'.repeat(43), verifier: 'V'.repeat(43) };
    return {};
  };
  return { calls, handler: createHandler(config, rpc, { createLogin, completeLogin: async () => ({ subject: 'verified', name: 'User' }) }) };
}

test('configuration fails closed and only accepts HTTPS origins', () => {
  assert.throws(() => getConfig({}), /configured/);
  assert.throws(() => getConfig({ ...env, APP_ORIGIN: 'http://example.test' }), /configuration/);
  assert.throws(() => getConfig({ ...env, SUPABASE_URL: 'https://project.supabase.co/path' }), /configuration/);
  assert.throws(() => getConfig({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' }), /configuration/);
  assert.throws(() => getConfig({ ...env, SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_SECRET_KEY: 'sb_publishable_test' }), /configuration/);
  assert.throws(() => getConfig({ ...env, SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test' }), /configuration/);
  assert.throws(() => getConfig({ ...env, BOOTSTRAP_ADMIN_LINE_SUBJECT: 'display name' }), /configuration/);
  assert.throws(() => getConfig({ ...env, BOOTSTRAP_ADMIN_LINE_SUBJECT: `U${'A'.repeat(32)}` }), /configuration/);
});

test('database uses apikey only for modern secrets and keeps legacy bearer compatibility', async () => {
  for (const [settings, expectedAuthorization] of [
    [{ ...env, SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_SECRET_KEY: 'sb_secret_test' }, undefined],
    [env, 'Bearer secret']
  ]) {
    const cfg = getConfig(settings);
    let request;
    const rpc = database(cfg, async (url, options) => {
      request = { url, ...options };
      return Response.json({ ok: true });
    });
    assert.deepEqual(await rpc('warehouse_read', { test: true }), { ok: true });
    assert.equal(request.url, 'https://project.supabase.co/rest/v1/rpc/ws_warehouse_rpc');
    assert.equal(request.headers.apikey, cfg.serviceKey);
    assert.equal(request.headers.Authorization, expectedAuthorization);
    await rpc('admin_list', { session_hash: 'test' });
    assert.equal(request.url, 'https://project.supabase.co/rest/v1/rpc/ws_admin_rpc');
    assert.equal(JSON.parse(request.body).action, 'list');
    await rpc('bootstrap_session', { subject: 'verified' });
    assert.equal(request.url, 'https://project.supabase.co/rest/v1/rpc/ws_bootstrap_rpc');
    assert.equal(JSON.parse(request.body).action, 'session');
    await rpc('demo_import', { warehouse_id: 'test' });
    assert.equal(request.url, 'https://project.supabase.co/rest/v1/rpc/ws_demo_import_rpc');
    assert.equal(JSON.parse(request.body).action, 'import');
  }
});

test('bootstrap is requested only for the configured, successfully verified LINE subject', async () => {
  const subject = `U${'a'.repeat(32)}`, other = `U${'b'.repeat(32)}`;
  for (const [setting, verified, fail, expected] of [
    [undefined, subject, false, 'session_create'],
    [subject, other, false, 'session_create'],
    [subject, subject, false, 'bootstrap_session'],
    [subject, subject, true, undefined]
  ]) {
    const calls = [];
    const rpc = async (action, data) => {
      calls.push({ action, data });
      return action === 'oauth_consume' ? { nonce: 'N'.repeat(43), verifier: 'V'.repeat(43) } : {};
    };
    const handler = createHandler(getConfig({ ...env, BOOTSTRAP_ADMIN_LINE_SUBJECT: setting }), rpc, {
      completeLogin: async () => { if (fail) throw new Error('verification failed'); return { subject: verified, name: 'User' }; }
    });
    const response = await handler(makeRequest(`/api/auth/callback?state=${'S'.repeat(43)}&code=abc`, {
      method: 'GET', headers: { cookie: `__Host-ws-oauth=${'O'.repeat(43)}` }
    }));
    assert.equal(calls[1]?.action, expected);
    assert.equal(response.status, fail ? 503 : 303);
    if (fail) assert.ok(!response.headers.getSetCookie().some(value => value.startsWith('__Host-ws-session=')));
  }
});

test('login stores a hashed browser binding and consumes transaction before issuing session cookies', async () => {
  const { handler, calls } = mock();
  const start = await handler(makeRequest('/api/auth/start', { method: 'GET' }));
  assert.equal(start.status, 303);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const setCookie = start.headers.getSetCookie()[0];
  const id = /__Host-ws-oauth=([^;]+)/.exec(setCookie)[1];
  assert.match(setCookie, /Secure; SameSite=Lax; Max-Age=300; HttpOnly/);
  assert.equal(calls[0].data.cookie_hash, sha(id));
  assert.equal(calls[0].data.state_hash, sha(state));
  const callback = await handler(makeRequest(`/api/auth/callback?state=${state}&code=abc`, { method: 'GET', headers: { cookie: `__Host-ws-oauth=${id}` } }));
  assert.equal(callback.status, 303);
  assert.deepEqual(calls.map(call => call.action), ['oauth_start', 'oauth_consume', 'session_create']);
  const issued = callback.headers.getSetCookie();
  assert.ok(issued.some(value => value.startsWith('__Host-ws-session=') && value.includes('HttpOnly')));
  assert.ok(issued.some(value => value.startsWith('__Host-ws-csrf=') && !value.includes('HttpOnly')));
  assert.ok(issued.every(value => value.includes('Secure')));
  assert.equal(calls[2].data.subject, 'verified');
});

test('denies missing session, cross-origin and missing csrf without database calls', async () => {
  const { handler, calls } = mock();
  assert.equal((await handler(makeRequest('/api/stores/register', { headers: { cookie: '' } }))).status, 401);
  assert.equal((await handler(makeRequest('/api/stores/register', { headers: { origin: 'https://evil.example' } }))).status, 403);
  assert.equal((await handler(makeRequest('/api/stores/register', { headers: { 'x-csrf-token': 'wrong' } }))).status, 403);
  assert.equal((await handler(makeRequest('/api/auth/callback?state=bad&code=x', { method: 'GET' }))).status, 400);
  assert.equal(calls.length, 0);
});

test('account actions bind session and csrf, validate input, and keep invite tokens out of database', async () => {
  const { handler, calls } = mock();
  const bad = await handler(makeRequest('/api/invitations/create', { body: { storeId, role: 'owner', warehouseIds: [warehouseId] } }));
  assert.equal(bad.status, 400);
  assert.equal(calls.length, 0);
  const result = await handler(makeRequest('/api/invitations/create', { body: { storeId, role: 'employee', warehouseIds: [warehouseId], userId: 'ignored' } }));
  const invite = new URL((await result.json()).url).hash.slice('#invite='.length);
  assert.equal(calls[0].action, 'create_invite');
  assert.equal(calls[0].data.invite_hash, sha(invite));
  assert.equal(calls[0].data.session_hash, sha(session));
  assert.equal(calls[0].data.csrf_hash, sha(csrf));
  assert.equal(calls[0].data.userId, undefined);
  const accepted = await handler(makeRequest('/api/invitations/accept', { body: { token: invite } }));
  assert.equal(accepted.status, 200);
  assert.equal(calls[1].data.invite_hash, sha(invite));
  assert.equal((await handler(makeRequest('/api/stock/update'))).status, 400);
});

test('database rejects fail closed and logout clears both cookies', async () => {
  const rejected = createHandler(config, async () => { throw new AccountDenied('forbidden'); });
  assert.equal((await rejected(makeRequest('/api/stores/approve', { body: { storeId } }))).status, 403);
  const { handler, calls } = mock();
  const response = await handler(makeRequest('/api/auth/logout'));
  assert.equal(response.status, 200);
  assert.equal(calls[0].action, 'logout');
  assert.equal(response.headers.getSetCookie().filter(value => value.includes('Max-Age=0')).length, 2);
});

test('system user actions require session and CSRF and preserve expected admin status', async () => {
  const { handler, calls } = mock();
  assert.equal((await handler(makeRequest('/api/system-users/list', { headers: { cookie: '' } }))).status, 401);
  assert.equal((await handler(makeRequest('/api/system-users/list', { headers: { 'x-csrf-token': 'wrong' } }))).status, 403);
  assert.equal((await handler(makeRequest('/api/system-users/set-admin', { body: { userId: storeId, enabled: 'true', expectedAdmin: false } }))).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await handler(makeRequest('/api/system-users/set-admin', { body: { userId: storeId, enabled: true, expectedAdmin: false } }))).status, 200);
  assert.deepEqual(calls[0], { action: 'admin_set', data: { session_hash: sha(session), csrf_hash: sha(csrf), user_id: storeId, enabled: true, expected_admin: false } });
  const denied = createHandler(config, async () => { throw new AccountDenied('forbidden'); });
  assert.equal((await denied(makeRequest('/api/system-users/list'))).status, 403);
  const stale = createHandler(config, async () => ({ error: 'stale' }));
  assert.equal((await stale(makeRequest('/api/system-users/set-admin', { body: { userId: storeId, enabled: true, expectedAdmin: false } }))).status, 409);
});
