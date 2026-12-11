'use strict';

(() => {
  const params = new URLSearchParams(location.search);
  if (params.has('warehouse') || params.get('demo') === '1') {
    location.replace(`workspace.html${location.search}${location.hash}`);
    return;
  }
  const status = document.getElementById('home-status');
  const login = document.getElementById('home-login');
  const list = document.getElementById('home-warehouses');
  const retry = document.getElementById('home-retry');
  const csrf = () => document.cookie.split('; ').find(part => part.startsWith('__Host-ws-csrf='))?.slice('__Host-ws-csrf='.length) || '';
  async function load() {
    status.textContent = 'กำลังตรวจสอบบัญชีและสิทธิ…';
    login.hidden = retry.hidden = true;
    list.replaceChildren();
    try {
      const response = await fetch('/api/account', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (response.status === 401) {
        status.textContent = 'ยังไม่ได้เข้าสู่ระบบ หรือ session หมดอายุ กรุณาเข้าสู่ระบบด้วย LINE';
        login.hidden = false;
        return;
      }
      if (!response.ok) throw new Error('ไม่สามารถตรวจสอบบัญชีได้ กรุณาลองอีกครั้ง');
      const account = await response.json();
      if (sessionStorage.getItem('warehouse-invitation')) {
        location.replace('account.html');
        return;
      }
      const active = account.stores.filter(store => store.status === 'active');
      if (!active.length) {
        status.textContent = account.stores.length
          ? 'ร้านของคุณยังรออนุมัติ กรุณาตรวจสอบสถานะในหน้าบัญชี'
          : 'บัญชีนี้ยังไม่มีร้านค้า ลงทะเบียนร้านหรือรับคำเชิญในหน้าบัญชี';
        return;
      }
      const results = await Promise.all(active.map(async store => {
        const result = await fetch('/api/warehouses/list', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000),
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
          body: JSON.stringify({ storeId: store.id })
        });
        if (!result.ok) throw new Error('ไม่สามารถตรวจสอบสิทธิโกดังได้ กรุณาลองอีกครั้งหรือเปิดหน้าบัญชี');
        return (await result.json()).map(warehouse => ({ store, warehouse }));
      }));
      const warehouses = results.flat();
      if (warehouses.length === 1 && params.get('choose') !== '1') {
        location.replace(`workspace.html?warehouse=${encodeURIComponent(warehouses[0].warehouse.id)}`);
        return;
      }
      if (!warehouses.length) {
        status.textContent = 'ยังไม่มีโกดังที่คุณมีสิทธิใช้งาน กรุณาสร้างโกดังหรือติดต่อผู้ดูแลร้าน';
        return;
      }
      status.textContent = 'เลือกโกดังที่ต้องการใช้งาน';
      for (const { store, warehouse } of warehouses) {
        const link = document.createElement('a');
        link.className = 'account-link';
        link.href = `workspace.html?warehouse=${encodeURIComponent(warehouse.id)}`;
        link.textContent = `${store.name} · ${warehouse.name}`;
        const row = document.createElement('p'); row.append(link); list.append(row);
      }
    } catch (error) {
      status.textContent = error.name === 'Error' && error.message ? error.message : 'ไม่สามารถติดต่อบริการบัญชีได้ กรุณาลองอีกครั้ง';
      retry.hidden = false;
    }
  }
  retry.addEventListener('click', load);
  load();
})();
