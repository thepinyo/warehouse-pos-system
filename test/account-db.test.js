'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

test('account migration enforces store approval, scoped invitations and private grants', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    await db.exec(readFileSync(join(__dirname, '../supabase/migrations/202612100001_account_foundation.sql'), 'utf8'));
    const rpc = async (action, data) => (await db.query('select public.ws_account_rpc($1,$2::jsonb) as result', [action, JSON.stringify(data)])).rows[0].result;
    for (const user of ['admin', 'owner', 'employee', 'outsider']) {
      await rpc('session_create', { subject: user, name: user, token_hash: `${user}-session`, csrf_hash: `${user}-csrf` });
    }
    await db.exec("update public.ws_users set system_admin = true where line_subject = 'admin'");
    const session = user => ({ session_hash: `${user}-session`, csrf_hash: `${user}-csrf` });
    const admin = session('admin'), owner = session('owner'), employee = session('employee'), outsider = session('outsider');
    const store = await rpc('register_store', { ...owner, name: 'Store' });
    assert.equal(store.status, 'pending');
    await assert.rejects(rpc('create_warehouse', { ...owner, store_id: store.id, name: 'Blocked' }), /forbidden/);
    await assert.rejects(rpc('approve_store', { ...owner, store_id: store.id }), /forbidden/);
    await rpc('approve_store', { ...admin, store_id: store.id });
    const first = await rpc('create_warehouse', { ...owner, store_id: store.id, name: 'One' });
    const second = await rpc('create_warehouse', { ...owner, store_id: store.id, name: 'Two' });
    await assert.rejects(rpc('create_invite', { ...employee, store_id: store.id, role: 'employee', warehouse_ids: [first.id], invite_hash: 'bad' }), /forbidden/);
    await assert.rejects(rpc('create_invite', { ...owner, store_id: store.id, role: 'owner', warehouse_ids: [first.id], invite_hash: 'bad' }), /invalid role/);
    await rpc('create_invite', { ...owner, store_id: store.id, role: 'employee', warehouse_ids: [first.id], invite_hash: 'valid' });
    await rpc('accept_invite', { ...employee, invite_hash: 'valid' });
    await assert.rejects(rpc('accept_invite', { ...outsider, invite_hash: 'valid' }), /invalid invitation/);
    const warehouses = await rpc('warehouses', { ...employee, store_id: store.id });
    assert.deepEqual(warehouses.map(item => item.id), [first.id]);
    assert.notEqual(first.id, second.id);
    const other = await rpc('register_store', { ...admin, name: 'Other' });
    await rpc('approve_store', { ...admin, store_id: other.id });
    await assert.rejects(rpc('warehouses', { ...employee, store_id: other.id }), /forbidden/);
    await assert.rejects(rpc('create_invite', { ...owner, store_id: store.id, role: 'employee', warehouse_ids: [other.id], invite_hash: 'other' }), /invalid warehouses/);
    await assert.rejects(rpc('create_warehouse', { ...owner, csrf_hash: 'wrong', store_id: store.id, name: 'Bad' }), /unauthorized/);
    await rpc('create_invite', { ...owner, store_id: store.id, role: 'employee', warehouse_ids: [first.id], invite_hash: 'expired' });
    await db.exec("update public.ws_invites set expires_at = now() - interval '1 minute' where token_hash = 'expired'");
    await assert.rejects(rpc('accept_invite', { ...outsider, invite_hash: 'expired' }), /invalid invitation/);
    await rpc('oauth_start', { cookie_hash: 'cookie', state_hash: 'state', nonce: 'nonce', verifier: 'verifier' });
    assert.deepEqual(await rpc('oauth_consume', { cookie_hash: 'cookie', state_hash: 'state' }), { nonce: 'nonce', verifier: 'verifier' });
    await assert.rejects(rpc('oauth_consume', { cookie_hash: 'cookie', state_hash: 'state' }), /invalid transaction/);
    assert.equal(await rpc('me', { session_hash: 'expired' }), null);
    await db.exec('set role service_role');
    assert.equal((await rpc('me', { session_hash: 'owner-session' })).stores[0].id, store.id);
    await db.exec('reset role');
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from public.ws_users'), /permission denied/);
      await assert.rejects(db.query("select public.ws_account_rpc('me','{}'::jsonb)"), /permission denied/);
      await db.exec('reset role');
    }
  } finally {
    await db.close();
  }
});

test('system admin management requires current admin, serializes changes and audits grants and revocations', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    for (const migration of ['202612100001_account_foundation.sql', '202612100003_system_admin_management.sql']) {
      await db.exec(readFileSync(join(__dirname, '../supabase/migrations', migration), 'utf8'));
    }
    const account = async (action, data) => (await db.query('select public.ws_account_rpc($1,$2::jsonb) as result', [action, JSON.stringify(data)])).rows[0].result;
    const adminRpc = async (action, data) => (await db.query('select public.ws_admin_rpc($1,$2::jsonb) as result', [action, JSON.stringify(data)])).rows[0].result;
    const auth = user => ({ session_hash: `${user}-session`, csrf_hash: `${user}-csrf` });
    for (const user of ['first', 'second', 'ordinary']) {
      await account('session_create', { subject: user, name: user, token_hash: `${user}-session`, csrf_hash: `${user}-csrf` });
    }
    await db.exec("update public.ws_users set system_admin = true where line_subject = 'first'");
    const ids = Object.fromEntries((await db.query('select id,line_subject from public.ws_users')).rows.map(row => [row.line_subject, row.id]));
    await assert.rejects(adminRpc('list', auth('ordinary')), /forbidden/);
    await assert.rejects(adminRpc('set', { ...auth('ordinary'), user_id: ids.ordinary, enabled: true, expected_admin: false }), /forbidden/);
    await assert.rejects(adminRpc('set', { ...auth('first'), user_id: ids.first, enabled: false, expected_admin: true }), /forbidden/);
    await assert.rejects(adminRpc('list', { ...auth('first'), csrf_hash: 'bad' }), /forbidden/);
    const listed = await adminRpc('list', auth('first'));
    assert.equal(listed.length, 3);
    assert.equal(listed.find(user => user.id === ids.first).isSelf, true);
    await adminRpc('set', { ...auth('first'), user_id: ids.second, enabled: true, expected_admin: false });
    assert.equal((await adminRpc('set', { ...auth('first'), user_id: ids.second, enabled: false, expected_admin: false })).error, 'stale');
    const concurrent = await Promise.allSettled([
      adminRpc('set', { ...auth('first'), user_id: ids.second, enabled: false, expected_admin: true }),
      adminRpc('set', { ...auth('second'), user_id: ids.first, enabled: false, expected_admin: true })
    ]);
    assert.equal(concurrent.filter(item => item.status === 'fulfilled').length, 1);
    assert.equal((await db.query('select count(*)::int as n from public.ws_users where system_admin')).rows[0].n, 1);
    await assert.rejects(adminRpc('list', auth('second')), /forbidden/);
    assert.equal((await account('me', auth('second'))).system_admin, false);
    const audit = (await db.query('select actor_id,target_id,enabled from public.ws_system_admin_audit order by id')).rows;
    assert.deepEqual(audit, [
      { actor_id: ids.first, target_id: ids.second, enabled: true },
      { actor_id: ids.first, target_id: ids.second, enabled: false }
    ]);
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from public.ws_system_admin_audit'), /permission denied/);
      await assert.rejects(db.query("select public.ws_admin_rpc('list','{}'::jsonb)"), /permission denied/);
      await db.exec('reset role');
    }
  } finally { await db.close(); }
});

test('bootstrap is one-time, audited, and does not restore revoked privileges', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    for (const migration of ['202612100001_account_foundation.sql', '202612100003_system_admin_management.sql', '202612100004_admin_bootstrap.sql']) {
      await db.exec(readFileSync(join(__dirname, '../supabase/migrations', migration), 'utf8'));
    }
    const bootstrap = (subject, suffix) => db.query("select public.ws_bootstrap_rpc('session',$1::jsonb)", [JSON.stringify({
      subject, name: subject, token_hash: `session-${suffix}`, csrf_hash: `csrf-${suffix}`
    })]);
    await bootstrap('first', 1);
    assert.deepEqual((await db.query('select line_subject,system_admin from public.ws_users')).rows, [{ line_subject: 'first', system_admin: true }]);
    assert.equal((await db.query('select count(*)::int as n from public.ws_system_admin_audit where enabled')).rows[0].n, 1);
    await db.exec("update public.ws_users set system_admin = false where line_subject = 'first'");
    await bootstrap('first', 2);
    await bootstrap('other', 3);
    assert.equal((await db.query('select count(*)::int as n from public.ws_users where system_admin')).rows[0].n, 0);
    const revoked = (await db.query("select public.ws_account_rpc('me', '{\"session_hash\":\"session-1\"}'::jsonb) as result")).rows[0].result;
    assert.equal(revoked.system_admin, false);
    await assert.rejects(db.query("select public.ws_admin_rpc('list','{\"session_hash\":\"session-1\",\"csrf_hash\":\"csrf-1\"}'::jsonb)"), /forbidden/);
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`);
      await assert.rejects(db.query('select * from public.ws_admin_bootstrap'), /permission denied/);
      await assert.rejects(bootstrap('attack', 4), /permission denied/);
      await db.exec('reset role');
    }
    await db.exec('set role service_role');
    await bootstrap('other', 5);
    await db.exec('reset role');
    assert.equal((await db.query('select count(*)::int as n from public.ws_users where system_admin')).rows[0].n, 0);
  } finally { await db.close(); }
});

test('legacy installations fail closed and operator grants seal the latch', async () => {
  for (const mode of ['unverified-history', 'existing-admin', 'prior-audited-grant']) {
    const db = new PGlite();
    try {
      await db.exec('create role anon; create role authenticated; create role service_role;');
      for (const migration of ['202612100001_account_foundation.sql', '202612100003_system_admin_management.sql']) {
        await db.exec(readFileSync(join(__dirname, '../supabase/migrations', migration), 'utf8'));
      }
      await db.exec("insert into public.ws_users (line_subject,system_admin) values ('old', false)");
      if (mode === 'existing-admin') await db.exec("update public.ws_users set system_admin=true where line_subject='old'");
      if (mode === 'prior-audited-grant') await db.exec("insert into public.ws_system_admin_audit(actor_id,target_id,enabled) select id,id,true from public.ws_users where line_subject='old'");
      await db.exec(readFileSync(join(__dirname, '../supabase/migrations/202612100004_admin_bootstrap.sql'), 'utf8'));
      const state = (await db.query('select completed,legacy_review_required from public.ws_admin_bootstrap')).rows[0];
      assert.equal(state.completed, true);
      assert.equal(state.legacy_review_required, mode === 'unverified-history');
      await db.query("select public.ws_bootstrap_rpc('session',$1::jsonb)", [JSON.stringify({ subject: 'new', name: 'new', token_hash: 'new', csrf_hash: 'csrf' })]);
      assert.equal((await db.query("select system_admin from public.ws_users where line_subject='new'")).rows[0].system_admin, false);
      if (mode === 'unverified-history') {
        await db.exec("update public.ws_users set system_admin=true where line_subject='old'");
        await db.exec("update public.ws_users set system_admin=false where line_subject='old'");
        assert.deepEqual((await db.query('select completed,legacy_review_required from public.ws_admin_bootstrap')).rows[0], { completed: true, legacy_review_required: false });
      }
    } finally { await db.close(); }
  }
});
