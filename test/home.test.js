'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const source = readFileSync(require('node:path').join(__dirname, '../home.js'), 'utf8');

async function home({ search = '', account = { stores: [] }, lists = {}, accountStatus = 200, invitation = false, fail = false } = {}) {
  const elements = {};
  function element() {
    return { hidden: false, textContent: '', children: [], append(...items) { this.children.push(...items); },
      replaceChildren() { this.children = []; }, addEventListener(_name, fn) { this.listener = fn; } };
  }
  for (const id of ['home-status', 'home-login', 'home-warehouses', 'home-retry']) elements[id] = element();
  const calls = [], locations = [];
  const context = {
    URLSearchParams, AbortSignal,
    document: { cookie: '__Host-ws-csrf=csrf', getElementById: id => elements[id], createElement: element },
    location: { search, hash: '', replace: url => locations.push(url) },
    sessionStorage: { getItem: () => invitation ? 'invite' : null },
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (fail) throw new Error('network error');
      if (url === '/api/account') return { status: accountStatus, ok: accountStatus === 200, json: async () => account };
      const storeId = JSON.parse(options.body).storeId;
      const value = lists[storeId];
      return { ok: Array.isArray(value), json: async () => value };
    }
  };
  vm.runInNewContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  return { elements, locations, calls };
}
const store = (id, status = 'active') => ({ id, name: id, status });
const wh = id => ({ id, name: id });

test('session-validated entry opens one authorized warehouse and offers a chooser for several', async () => {
  const single = await home({ account: { stores: [store('a')] }, lists: { a: [wh('one')] } });
  assert.deepEqual(single.locations, ['workspace.html?warehouse=one']);
  assert.equal(single.calls[1].options.headers['X-CSRF-Token'], 'csrf');
  const several = await home({ account: { stores: [store('a'), store('b')] }, lists: { a: [wh('one')], b: [wh('two')] } });
  assert.deepEqual(several.locations, []);
  assert.equal(several.elements['home-warehouses'].children.length, 2);
  const changed = await home({ search: '?choose=1', account: { stores: [store('a')] }, lists: { a: [wh('two')] } });
  assert.equal(changed.elements['home-warehouses'].children[0].children[0].href, 'workspace.html?warehouse=two');
  assert.deepEqual(changed.locations, []);
});

test('entry fails closed for logged out, pending, missing permissions and service failures', async () => {
  const logout = await home({ accountStatus: 401 });
  assert.equal(logout.elements['home-login'].hidden, false);
  assert.equal(logout.calls.length, 1);
  for (const [options, expected] of [
    [{ account: { stores: [] } }, 'ยังไม่มีร้านค้า'],
    [{ account: { stores: [store('a', 'pending')] } }, 'รออนุมัติ'],
    [{ account: { stores: [store('a')] }, lists: { a: [] } }, 'ยังไม่มีโกดัง'],
    [{ account: { stores: [store('a'), store('b')] }, lists: { a: [wh('one')], b: null } }, 'ไม่สามารถตรวจสอบสิทธิ'],
    [{ fail: true }, 'network error']
  ]) {
    const result = await home(options);
    assert.match(result.elements['home-status'].textContent, new RegExp(expected));
    assert.deepEqual(result.locations, []);
    assert.equal(result.elements['home-warehouses'].children.length, 0);
  }
});

test('deep links and explicitly opened demo preserve their URL without touching local storage', async () => {
  for (const search of ['?warehouse=abc', '?demo=1']) {
    const result = await home({ search });
    assert.deepEqual(result.locations, [`workspace.html${search}`]);
    assert.equal(result.calls.length, 0);
  }
  const invitation = await home({ invitation: true });
  assert.deepEqual(invitation.locations, ['account.html']);
});
