'use strict';

const { randomBytes, createHash, timingSafeEqual } = require('node:crypto');
const line = require('./line-oauth');
const warehouse = require('./warehouse-operations');

const token = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cookieNames = { transaction: '__Host-ws-oauth', session: '__Host-ws-session', csrf: '__Host-ws-csrf' };
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
class AccountDenied extends Error {}

function cookies(request) {
  const parsed = {};
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim(), value = part.slice(index + 1).trim();
    if (Object.hasOwn(parsed, name)) throw new Error('Duplicate cookie');
    parsed[name] = value;
  }
  return parsed;
}

function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookie(name, value, maxAge, httpOnly = true) {
  return `${name}=${value}; Path=/; Secure; SameSite=Lax; Max-Age=${maxAge}${httpOnly ? '; HttpOnly' : ''}`;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}

function redirect(url, cookieValues = []) {
  const result = new Headers({ ...headers, Location: url });
  cookieValues.forEach(value => result.append('Set-Cookie', value));
  return new Response(null, { status: 303, headers: result });
}

function getConfig(env) {
  const origin = env.APP_ORIGIN, supabase = env.SUPABASE_URL;
  const secretKey = env.SUPABASE_SECRET_KEY, legacyKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const bootstrapSubject = env.BOOTSTRAP_ADMIN_LINE_SUBJECT;
  if (!origin || !supabase || !(secretKey || legacyKey) || !env.LINE_CHANNEL_ID || !env.LINE_CHANNEL_SECRET) throw new Error('Not configured');
  if (bootstrapSubject && !/^U[0-9a-f]{32}$/.test(bootstrapSubject)) throw new Error('Invalid configuration');
  if ((secretKey && legacyKey) || (secretKey && !secretKey.startsWith('sb_secret_')) || (legacyKey && legacyKey.startsWith('sb_'))) throw new Error('Invalid configuration');
  const app = new URL(origin), db = new URL(supabase);
  if (app.protocol !== 'https:' || app.origin !== origin || db.protocol !== 'https:' ||
      db.origin !== supabase || app.username || app.password || db.username || db.password) throw new Error('Invalid configuration');
  return {
    origin, supabase, serviceKey: secretKey || legacyKey, legacyKey: !!legacyKey, bootstrapSubject,
    line: { channelId: env.LINE_CHANNEL_ID, channelSecret: env.LINE_CHANNEL_SECRET, redirectUri: `${origin}/api/auth/callback` }
  };
}

function database(config, fetcher = fetch) {
  return async (action, data) => {
    let response;
    const warehouseAction = action.startsWith('warehouse_'), adminAction = action.startsWith('admin_'), bootstrapAction = action.startsWith('bootstrap_'), demoAction = action.startsWith('demo_');
    try { response = await fetcher(`${config.supabase}/rest/v1/rpc/${warehouseAction ? 'ws_warehouse_rpc' : adminAction ? 'ws_admin_rpc' : bootstrapAction ? 'ws_bootstrap_rpc' : demoAction ? 'ws_demo_import_rpc' : 'ws_account_rpc'}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { apikey: config.serviceKey, ...(config.legacyKey ? { Authorization: `Bearer ${config.serviceKey}` } : {}), 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: warehouseAction ? action.slice('warehouse_'.length) : adminAction ? action.slice('admin_'.length) : bootstrapAction ? action.slice('bootstrap_'.length) : demoAction ? action.slice('demo_'.length) : action, data })
    }); } catch { throw new Error('Account database unavailable'); }
    if ([400, 401, 403].includes(response.status)) throw new AccountDenied('Account database rejected request');
    if (!response.ok) throw new Error('Account database unavailable');
    return response.json();
  };
}

function createHandler(config, rpc = database(config), lineApi = line) {
  return async request => {
    const url = new URL(request.url);
    if (url.origin !== config.origin) return json({ error: 'Invalid origin' }, 400);
    try {
      const jar = cookies(request);
      if (request.method === 'GET' && url.pathname === '/api/auth/start') {
        const { url: authorize, transaction } = lineApi.createLogin(config.line);
        const id = token();
        await rpc('oauth_start', { cookie_hash: hash(id), state_hash: hash(transaction.state), nonce: transaction.nonce, verifier: transaction.verifier });
        return redirect(authorize, [cookie(cookieNames.transaction, id, 300)]);
      }
      if (request.method === 'GET' && url.pathname === '/api/auth/callback') {
        const id = jar[cookieNames.transaction], state = url.searchParams.get('state'), code = url.searchParams.get('code');
        if (!tokenPattern.test(id || '') || !tokenPattern.test(state || '') ||
            url.searchParams.getAll('state').length !== 1 || url.searchParams.getAll('code').length !== 1 ||
            typeof code !== 'string' || !code || code.length > 4096) return json({ error: 'Invalid login response' }, 400);
        const transaction = await rpc('oauth_consume', { cookie_hash: hash(id), state_hash: hash(state) });
        const identity = await lineApi.completeLogin(config.line, { ...transaction, state, createdAt: Date.now() }, { state, code });
        const session = token(), csrf = token();
        const action = config.bootstrapSubject && same(identity.subject, config.bootstrapSubject) ? 'bootstrap_session' : 'session_create';
        await rpc(action, { subject: identity.subject, name: identity.name, token_hash: hash(session), csrf_hash: hash(csrf) });
        return redirect(`${config.origin}/`, [
          cookie(cookieNames.transaction, '', 0), cookie(cookieNames.session, session, 43200),
          cookie(cookieNames.csrf, csrf, 43200, false)
        ]);
      }
      const session = jar[cookieNames.session];
      if (!tokenPattern.test(session || '')) return json({ error: 'Authentication required' }, 401);
      const auth = { session_hash: hash(session) };
      if (request.method === 'GET' && url.pathname === '/api/account') {
        const account = await rpc('me', auth);
        return account ? json(account) : json({ error: 'Authentication required' }, 401);
      }
      if (request.method !== 'POST' || request.headers.get('origin') !== config.origin) return json({ error: 'Forbidden' }, 403);
      const csrf = jar[cookieNames.csrf], submitted = request.headers.get('x-csrf-token');
      if (!tokenPattern.test(csrf || '') || !same(csrf, submitted)) return json({ error: 'Forbidden' }, 403);
      auth.csrf_hash = hash(csrf);
      if ((request.headers.get('content-type') || '').split(';')[0].trim() !== 'application/json') return json({ error: 'Invalid request' }, 400);
      const raw = await request.text();
      if (raw.length > (url.pathname.startsWith('/api/warehouse-data/') ? 400000 : 8192)) return json({ error: 'Invalid request' }, 400);
      if (url.pathname === '/api/warehouse-data/import' && Buffer.byteLength(raw, 'utf8') > 400000) return json({ error: 'ข้อมูลเดโมใหญ่เกินขนาดที่รองรับ' }, 400);
      let body;
      try { body = JSON.parse(raw); } catch { return json({ error: 'Invalid request' }, 400); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Invalid request' }, 400);
      const validName = value => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 120;
      const validId = value => typeof value === 'string' && uuidPattern.test(value);
      let action, data = {};
      if (['/api/warehouse-data/read', '/api/warehouse-data/apply', '/api/warehouse-data/import'].includes(url.pathname) && validId(body.warehouseId)) {
        const parameters = { ...auth, warehouse_id: body.warehouseId };
        const current = await rpc('warehouse_summary', parameters);
        const response = view => {
          const { unitCosts, ...visible } = view;
          return json({ ...visible, state: warehouse.visibleState(view.state, view.role),
            dashboard: warehouse.dashboardSummary(view.state, view.role, new Date(), unitCosts) });
        };
        if (url.pathname.endsWith('/read')) return response(current);
        if (body.expectedRole !== undefined && body.expectedRole !== current.role) return json({ error: 'สิทธิของคุณเปลี่ยนไป กรุณาโหลดใหม่' }, 403);
        if (!Number.isSafeInteger(body.revision) || body.revision < 0 || current.revision !== body.revision) {
          return json({ error: 'ข้อมูลมีการเปลี่ยนแปลง กรุณาโหลดใหม่' }, 409);
        }
        if (url.pathname.endsWith('/import')) {
          if (!['system_admin', 'owner', 'manager'].includes(current.role)) return json({ error: 'ไม่มีสิทธิดำเนินการ' }, 403);
          let state;
          try { state = warehouse.validateDemoImport(body.state); }
          catch (error) {
            if (error instanceof warehouse.InvalidOperation) return json({ error: error.message }, 400);
            throw error;
          }
          const result = await rpc('demo_import', { ...parameters, api_generation: 2, revision: body.revision, role: current.role, state });
          if (result.error === 'stale') return json({ error: 'ข้อมูลมีการเปลี่ยนแปลง กรุณาโหลดใหม่' }, 409);
          if (result.error === 'not_empty') return json({ error: 'โกดังหรือแค็ตตาล็อกร้านมีข้อมูลแล้ว ไม่สามารถคัดลอกทับ' }, 409);
          return response(await rpc('warehouse_summary', parameters));
        }
        let next;
        try { next = warehouse.applyOperation(current.state, current.role, body.operation, body.input); }
        catch (error) {
          if (error instanceof warehouse.InvalidOperation) return json({ error: error.message }, 400);
          if (error instanceof warehouse.ForbiddenOperation) return json({ error: 'ไม่มีสิทธิดำเนินการ' }, 403);
          throw error;
        }
        const result = await rpc('warehouse_commit', { ...parameters, api_generation: 2, operation: body.operation, revision: body.revision, role: current.role, state: next });
        if (result.conflict) return json({ error: 'ข้อมูลมีการเปลี่ยนแปลง กรุณาโหลดใหม่' }, 409);
        if (result.linked_elsewhere) return json({ error: 'สินค้านี้ยังเชื่อมอยู่ กรุณาติดต่อเจ้าของร้านเพื่อนำออกก่อนลบ' }, 400);
        return response(await rpc('warehouse_summary', parameters));
      }
      if (url.pathname === '/api/auth/logout') action = 'logout';
      else if (url.pathname === '/api/system-users/list') action = 'admin_list';
      else if (url.pathname === '/api/system-users/set-admin' && validId(body.userId) &&
          typeof body.enabled === 'boolean' && typeof body.expectedAdmin === 'boolean') {
        action = 'admin_set'; data = { user_id: body.userId, enabled: body.enabled, expected_admin: body.expectedAdmin };
      }
      else if (url.pathname === '/api/stores/register' && validName(body.name)) { action = 'register_store'; data.name = body.name.trim(); }
      else if (url.pathname === '/api/stores/pending') action = 'pending_stores';
      else if (url.pathname === '/api/stores/approve' && validId(body.storeId)) { action = 'approve_store'; data.store_id = body.storeId; }
      else if (url.pathname === '/api/warehouses/list' && validId(body.storeId)) { action = 'warehouses'; data.store_id = body.storeId; }
      else if (url.pathname === '/api/warehouses/create' && validId(body.storeId) && validName(body.name)) { action = 'create_warehouse'; data = { store_id: body.storeId, name: body.name.trim() }; }
      else if (url.pathname === '/api/members/list' && validId(body.storeId)) { action = 'members'; data.store_id = body.storeId; }
      else if (url.pathname === '/api/members/revoke' && validId(body.storeId) && validId(body.userId)) {
        action = 'revoke_member'; data = { store_id: body.storeId, user_id: body.userId };
      }
      else if (url.pathname === '/api/members/update' && validId(body.storeId) && validId(body.userId) &&
          ['owner', 'manager', 'assistant_manager', 'employee'].includes(body.role) &&
          Array.isArray(body.warehouseIds) && body.warehouseIds.length <= 100 && body.warehouseIds.every(validId) &&
          (body.role === 'owner' ? body.warehouseIds.length === 0 : body.warehouseIds.length > 0)) {
        action = 'update_member'; data = { store_id: body.storeId, user_id: body.userId, role: body.role, warehouse_ids: body.warehouseIds };
      }
      else if (url.pathname === '/api/invitations/create' && validId(body.storeId) && ['manager', 'assistant_manager', 'employee'].includes(body.role) &&
          Array.isArray(body.warehouseIds) && body.warehouseIds.length > 0 && body.warehouseIds.length <= 100 && body.warehouseIds.every(validId)) {
        const invite = token();
        action = 'create_invite'; data = { store_id: body.storeId, role: body.role, warehouse_ids: body.warehouseIds, invite_hash: hash(invite) };
        await rpc(action, { ...auth, ...data });
        return json({ url: `${config.origin}/account.html#invite=${invite}`, expiresInSeconds: 86400 });
      } else if (url.pathname === '/api/invitations/accept' && tokenPattern.test(body.token || '')) {
        action = 'accept_invite'; data.invite_hash = hash(body.token);
      } else return json({ error: 'Unsupported operation or invalid input' }, 400);
      const result = await rpc(action, { ...auth, ...data });
      if (result?.error === 'last_owner') return json({ error: 'ร้านต้องมีเจ้าของอย่างน้อยหนึ่งคน' }, 400);
      if (result?.error === 'last_admin') return json({ error: 'ระบบต้องมีผู้ดูแลระบบอย่างน้อยหนึ่งคน' }, 400);
      if (result?.error === 'stale') return json({ error: 'สิทธิเปลี่ยนแล้ว กรุณาโหลดรายการใหม่' }, 409);
      if (action === 'logout') {
        const resultHeaders = new Headers({ ...headers, 'Content-Type': 'application/json' });
        resultHeaders.append('Set-Cookie', cookie(cookieNames.session, '', 0));
        resultHeaders.append('Set-Cookie', cookie(cookieNames.csrf, '', 0, false));
        return new Response('{}', { headers: resultHeaders });
      }
      return json(result);
    } catch (error) {
      if (error instanceof AccountDenied) return json({ error: 'Request not permitted' }, 403);
      console.error('Account service request failed');
      return json({ error: 'Account service unavailable' }, 503);
    }
  };
}

module.exports = { createHandler, getConfig, database, AccountDenied };
