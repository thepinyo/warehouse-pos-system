'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createLogin, completeLogin } = require('../server/line-oauth');

const config = { channelId: '12345', channelSecret: 'test-secret', redirectUri: 'https://example.test/auth/callback' };
const now = 1760000000000;

function provider(transaction, changes = {}) {
  const calls = [];
  const fetch = async (url, request) => {
    calls.push({ url, ...request, body: Object.fromEntries(request.body) });
    const body = calls.length === 1 ? { id_token: 'test-token' } : {
      iss: 'https://access.line.me', aud: config.channelId, nonce: transaction.nonce,
      sub: 'user-id', name: 'User', exp: now / 1000 + 300, iat: now / 1000, ...changes
    };
    return { ok: true, json: async () => body };
  };
  return { calls, fetch };
}

test('LINE login creates independent state, nonce and PKCE challenge', () => {
  const first = createLogin(config, now), second = createLogin(config, now);
  const url = new URL(first.url);
  assert.notEqual(first.transaction.state, second.transaction.state);
  assert.notEqual(first.transaction.nonce, first.transaction.state);
  assert.equal(url.origin, 'https://access.line.me');
  assert.equal(url.searchParams.get('state'), first.transaction.state);
  assert.equal(url.searchParams.get('nonce'), first.transaction.nonce);
  assert.equal(url.searchParams.get('code_challenge'), createHash('sha256').update(first.transaction.verifier).digest('base64url'));
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('client_secret'), null);
});

test('LINE callback exchanges code and verifies token and nonce server-side', async () => {
  const { transaction } = createLogin(config, now), mock = provider(transaction);
  const result = await completeLogin(config, transaction, { state: transaction.state, code: 'code' }, { now, fetch: mock.fetch });
  assert.deepEqual(result, { subject: 'user-id', name: 'User' });
  assert.equal(mock.calls[0].url, 'https://api.line.me/oauth2/v2.1/token');
  assert.equal(mock.calls[0].body.code_verifier, transaction.verifier);
  assert.equal(mock.calls[0].body.redirect_uri, config.redirectUri);
  assert.equal(mock.calls[1].url, 'https://api.line.me/oauth2/v2.1/verify');
  assert.equal(mock.calls[1].body.nonce, transaction.nonce);
  assert.equal(mock.calls[1].body.client_id, config.channelId);
  assert.equal(mock.calls[0].redirect, 'error');
});

test('invalid or expired transactions are rejected before contacting LINE', async () => {
  const { transaction } = createLogin(config, now);
  for (const [tx, callback, time] of [
    [transaction, { state: 'wrong', code: 'code' }, now],
    [transaction, { state: transaction.state, code: '' }, now],
    [transaction, { state: transaction.state, code: 'code' }, now + 300001],
    [{ ...transaction, verifier: '' }, { state: transaction.state, code: 'code' }, now]
  ]) {
    const mock = provider(tx);
    await assert.rejects(completeLogin(config, tx, callback, { now: time, fetch: mock.fetch }), /transaction/);
    assert.equal(mock.calls.length, 0);
  }
  assert.throws(() => createLogin({ ...config, redirectUri: 'http://example.test/callback' }), /HTTPS/);
  assert.throws(() => createLogin({ ...config, channelSecret: '' }), /configuration/);
});

test('rejects invalid provider responses and identity claims', async () => {
  const { transaction } = createLogin(config, now), callback = { state: transaction.state, code: 'code' };
  for (const claims of [
    { nonce: 'wrong' }, { aud: 'other' }, { iss: 'https://other.test' },
    { exp: now / 1000 }, { iat: now / 1000 + 61 }, { sub: '' }
  ]) {
    const mock = provider(transaction, claims);
    await assert.rejects(completeLogin(config, transaction, callback, { now, fetch: mock.fetch }), /claims/);
  }
  await assert.rejects(completeLogin(config, transaction, callback, {
    now, fetch: async () => ({ ok: false })
  }), /rejected/);
  await assert.rejects(completeLogin(config, transaction, callback, {
    now, fetch: async () => ({ ok: true, json: async () => ({}) })
  }), /missing/);
  await assert.rejects(completeLogin(config, transaction, callback, {
    now, fetch: async () => { throw new Error('test-secret'); }
  }), error => error.message === 'LINE request failed');
  await assert.rejects(completeLogin(config, transaction, callback, {
    now, fetch: async () => ({ ok: true, json: async () => { throw new Error('bad json'); } })
  }), /response is invalid/);
});
