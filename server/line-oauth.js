'use strict';

const { randomBytes, createHash, timingSafeEqual } = require('node:crypto');

const AUTHORIZE_URL = 'https://access.line.me/oauth2/v2.1/authorize';
const TOKEN_URL = 'https://api.line.me/oauth2/v2.1/token';
const VERIFY_URL = 'https://api.line.me/oauth2/v2.1/verify';
const MAX_AGE_MS = 5 * 60 * 1000;
const randomValue = () => randomBytes(32).toString('base64url');

function configuration(config) {
  if (!config || typeof config.channelId !== 'string' || !config.channelId ||
      typeof config.channelSecret !== 'string' || !config.channelSecret ||
      typeof config.redirectUri !== 'string') throw new Error('LINE configuration is incomplete');
  let url;
  try { url = new URL(config.redirectUri); } catch { throw new Error('LINE callback URL is invalid'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('LINE callback URL must use HTTPS');
  return config;
}

function createLogin(config, now = Date.now()) {
  configuration(config);
  const transaction = { state: randomValue(), nonce: randomValue(), verifier: randomValue(), createdAt: now };
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    response_type: 'code', client_id: config.channelId, redirect_uri: config.redirectUri,
    state: transaction.state, scope: 'openid profile', nonce: transaction.nonce,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(transaction.verifier).digest('base64url')
  }).toString();
  return { url: url.toString(), transaction };
}

function sameValue(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function postForm(url, body, fetcher) {
  let response;
  try {
    response = await fetcher(url, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body), redirect: 'error', signal: AbortSignal.timeout(10000)
    });
  } catch {
    throw new Error('LINE request failed');
  }
  if (!response.ok) throw new Error('LINE request rejected');
  try { return await response.json(); } catch { throw new Error('LINE response is invalid'); }
}

async function completeLogin(config, transaction, callback, options = {}) {
  configuration(config);
  const now = options.now ?? Date.now();
  if (!transaction || !Number.isFinite(now) || !Number.isFinite(transaction.createdAt) || now < transaction.createdAt ||
      now - transaction.createdAt > MAX_AGE_MS || !sameValue(callback?.state, transaction.state) ||
      typeof transaction.state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(transaction.state) ||
      typeof transaction.nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(transaction.nonce) ||
      typeof transaction.verifier !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(transaction.verifier) ||
      typeof callback?.code !== 'string' || !callback.code || callback.code.length > 4096) {
    throw new Error('LINE login transaction is invalid or expired');
  }
  const fetcher = options.fetch ?? globalThis.fetch;
  const tokens = await postForm(TOKEN_URL, {
    grant_type: 'authorization_code', code: callback.code, redirect_uri: config.redirectUri,
    client_id: config.channelId, client_secret: config.channelSecret, code_verifier: transaction.verifier
  }, fetcher);
  if (typeof tokens?.id_token !== 'string' || !tokens.id_token) throw new Error('LINE ID token is missing');
  const claims = await postForm(VERIFY_URL, {
    id_token: tokens.id_token, client_id: config.channelId, nonce: transaction.nonce
  }, fetcher);
  if (!claims || claims.iss !== 'https://access.line.me' || claims.aud !== config.channelId ||
      !sameValue(claims.nonce, transaction.nonce) || typeof claims.sub !== 'string' || !claims.sub ||
      !Number.isFinite(claims.exp) || claims.exp <= now / 1000 ||
      !Number.isFinite(claims.iat) || claims.iat > now / 1000 + 60) {
    throw new Error('LINE identity claims are invalid');
  }
  return { subject: claims.sub, name: typeof claims.name === 'string' ? claims.name : '' };
}

module.exports = { createLogin, completeLogin };
