'use strict';

// Local test harness only; this is not part of the deployed API.
const http = require('node:http');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createHandler, AccountDenied } = require('../server/account-api');
const { applyOperation } = require('../server/warehouse-operations');
const M = require('../model');

async function main() {
  const port = Number(process.env.PORT || 18766);
  const origin = `http://127.0.0.1:${port}`;
  const db = new PGlite();
  await db.exec('create role anon; create role authenticated; create role service_role;');
  for (const migration of ['202612100001_account_foundation.sql', '202612100002_warehouse_data.sql', '202612100003_system_admin_management.sql', '202612100004_admin_bootstrap.sql', '202612100005_demo_import.sql', '202612100006_sale_cost_snapshots.sql']) {
    await db.exec(readFileSync(join(__dirname, '../supabase/migrations', migration), 'utf8'));
  }
  const rpc = async (action, data) => {
    const warehouse = action.startsWith('warehouse_'), admin = action.startsWith('admin_'), demo = action.startsWith('demo_');
    try {
      return (await db.query(`select public.${warehouse ? 'ws_warehouse_rpc' : admin ? 'ws_admin_rpc' : demo ? 'ws_demo_import_rpc' : 'ws_account_rpc'}($1,$2::jsonb) as result`,
        [warehouse ? action.slice(10) : admin ? action.slice(6) : demo ? action.slice(5) : action, JSON.stringify(data)])).rows[0].result;
    } catch (error) {
      if (/forbidden|unauthorized/.test(error.message)) throw new AccountDenied(error.message);
      throw error;
    }
  };
  const hash = value => createHash('sha256').update(value).digest('hex');
  const users = {};
  for (const user of ['admin', 'owner', 'manager', 'employee', 'assistant', 'outsider']) {
    const session = randomBytes(32).toString('base64url'), csrf = randomBytes(32).toString('base64url');
    users[user] = { session, csrf, auth: { session_hash: hash(session), csrf_hash: hash(csrf) } };
    await rpc('session_create', { subject: user, name: user, token_hash: hash(session), csrf_hash: hash(csrf) });
  }
  await db.exec("update public.ws_users set system_admin = true where line_subject = 'admin'");
  const store = await rpc('register_store', { ...users.owner.auth, name: 'ร้านทดสอบ' });
  await rpc('approve_store', { ...users.admin.auth, store_id: store.id });
  const first = await rpc('create_warehouse', { ...users.owner.auth, store_id: store.id, name: 'โกดังทดสอบ A' });
  const second = await rpc('create_warehouse', { ...users.owner.auth, store_id: store.id, name: 'โกดังทดสอบ B' });
  const emptyStore = await rpc('register_store', { ...users.owner.auth, name: 'ร้านว่างสำหรับทดสอบคัดลอก' });
  await rpc('approve_store', { ...users.admin.auth, store_id: emptyStore.id });
  await rpc('create_warehouse', { ...users.owner.auth, store_id: emptyStore.id, name: 'โกดังว่าง' });
  for (const [user, role] of [['employee', 'employee'], ['assistant', 'assistant_manager'], ['manager', 'manager']]) {
    await rpc('create_invite', { ...users.owner.auth, store_id: store.id, role, warehouse_ids: [first.id], invite_hash: user });
    await rpc('accept_invite', { ...users[user].auth, invite_hash: user });
  }
  const warehouseData = { ...users.owner.auth, warehouse_id: first.id };
  const layout = M.sample();
  let state = { ...layout, catalog: [], movements: [] };
  await rpc('warehouse_commit', { ...warehouseData, api_generation: 2, role: 'owner', operation: 'layout', revision: 0, state });
  state = applyOperation(state, 'owner', 'receive_new', {
    product: { name: 'สินค้าทดสอบ', sku: 'DEMO-01', barcode: '123456789', details: 'ข้อมูลจำลองสำหรับทดสอบ', costCents: 5000, priceCents: 8000, tags: ['ตัวอย่าง'], icon: '📦', image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAZUlEQVR4nO3OsQ1AUBRA0b+OeZSWsoHOUBILKFQKpd4vfEIecZLb3uSkaZlfVQoXAAEBAUULPgtqm6qkdex3FY5XQENXH5aDSi4gICAgICCgmwMCAgICAvop6NFOg6ICAgICim4DeJmXmA5vQ2wAAAAASUVORK5CYII=' },
    boxId: '7', quantity: 12, unitCents: 5000
  });
  await rpc('warehouse_commit', { ...warehouseData, api_generation: 2, role: 'owner', operation: 'receive_new', revision: 1, state });
  state = applyOperation(state, 'owner', 'assignment', { boxId: '4', productId: state.catalog[0].id, mode: 'add' });
  await rpc('warehouse_commit', { ...warehouseData, api_generation: 2, role: 'owner', operation: 'assignment', revision: 2, state });
  state = applyOperation(state, 'owner', 'receive_new', {
    product: { name: 'สินค้าตัวอย่างไม่มีรูป', sku: 'DEMO-02', barcode: '987654321', details: '', costCents: 1000, priceCents: 2000, tags: [], icon: '🥫', image: '' },
    boxId: '8', quantity: 4, unitCents: 1000
  });
  await rpc('warehouse_commit', { ...warehouseData, api_generation: 2, role: 'owner', operation: 'receive_new', revision: 3, state });
  const handler = createHandler({ origin }, rpc);
  const assets = new Map([
    ['/index.html', ['index.html', 'text/html; charset=utf-8']], ['/workspace.html', ['workspace.html', 'text/html; charset=utf-8']], ['/account.html', ['account.html', 'text/html; charset=utf-8']],
    ['/system-users.html', ['system-users.html', 'text/html; charset=utf-8']],
    ['/app.js', ['app.js', 'text/javascript; charset=utf-8']], ['/home.js', ['home.js', 'text/javascript; charset=utf-8']], ['/account.js', ['account.js', 'text/javascript; charset=utf-8']],
    ['/system-users.js', ['system-users.js', 'text/javascript; charset=utf-8']],
    ['/model.js', ['model.js', 'text/javascript; charset=utf-8']], ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
    ['/inventori-logo.png', ['inventori-logo.png', 'image/png']],
    ['/zxing.min.js', ['node_modules/@zxing/library/umd/index.min.js', 'text/javascript; charset=utf-8']]
  ]);
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, origin);
      if (url.pathname === '/fixture/login') {
        const user = users[url.searchParams.get('user')];
        if (!user) { res.writeHead(400).end('unknown fixture'); return; }
        res.writeHead(303, { 'Set-Cookie': [
          `fixture-ws-session=${user.session}; Path=/; HttpOnly; SameSite=Lax`,
          `fixture-ws-csrf=${user.csrf}; Path=/; SameSite=Lax`
        ], Location: url.searchParams.get('home') === '1' ? '/' : `/index.html?warehouse=${url.searchParams.get('warehouse') === 'b' ? second.id : first.id}` }).end();
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const headers = { ...req.headers, cookie: (req.headers.cookie || '').replaceAll('fixture-ws-', '__Host-ws-') };
        const response = await handler(new Request(url, { method: req.method, headers, body: body.length ? body : undefined }));
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      const asset = assets.get(url.pathname === '/' ? '/index.html' : url.pathname);
      if (!asset) { res.writeHead(404).end(); return; }
      const contents = readFileSync(join(__dirname, '..', asset[0]));
      // The embedded browser rejects Secure cookies on HTTP loopback; rename only in this test harness.
      let output = ['home.js', 'app.js', 'account.js', 'system-users.js'].includes(asset[0]) ? contents.toString().replaceAll('__Host-ws-csrf=', 'fixture-ws-csrf=') : contents;
      if (['index.html', 'workspace.html', 'account.html', 'system-users.html'].includes(asset[0])) {
        output = contents.toString().replace('<body>', '<body><details style="width:max-content;max-width:100%;margin:8px 12px 0;padding:5px 8px;border-radius:8px;background:#fff0c2;font:12px system-ui;color:#523d00"><summary style="cursor:pointer">ข้อมูลทดสอบในเครื่อง · เปลี่ยนบทบาท</summary><p style="margin:6px 0">ไม่ใช่ LINE จริง · ข้อมูลหายเมื่อปิด fixture</p><a href="/fixture/login?user=admin">ผู้ดูแลระบบ</a> · <a href="/fixture/login?user=owner">เจ้าของ</a> · <a href="/fixture/login?user=manager">ผู้จัดการ</a> · <a href="/fixture/login?user=assistant">ผู้ช่วย</a> · <a href="/fixture/login?user=employee">พนักงาน</a></details>');
      }
      res.writeHead(200, { 'Content-Type': asset[1], 'Cache-Control': 'no-store' }).end(output);
    } catch (error) { console.error(error); res.writeHead(500).end('fixture error'); }
  });
  server.listen(port, '127.0.0.1', () => console.log(`TEST ONLY ${origin}/fixture/login?user=owner (A ${first.id}, B ${second.id})`));
  process.on('SIGTERM', () => server.close(async () => { await db.close(); process.exit(0); }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
