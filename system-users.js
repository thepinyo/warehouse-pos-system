'use strict';

(() => {
  const $ = id => document.getElementById(id);
  let users = [];
  function csrf() {
    const item = document.cookie.split('; ').find(part => part.startsWith('__Host-ws-csrf='));
    return item ? item.slice('__Host-ws-csrf='.length) : '';
  }
  async function request(path, body) {
    const response = await fetch(path, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
      body: JSON.stringify(body), cache: 'no-store'
    });
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(response.status === 409 ? 'สิทธิเปลี่ยนแล้ว กรุณาโหลดรายการใหม่' :
        response.status === 400 && data.error ? data.error : 'ไม่มีสิทธิหรือไม่สามารถดำเนินการได้');
      error.status = response.status;
      throw error;
    }
    return data;
  }
  function render() {
    const query = $('user-search').value.trim().toLocaleLowerCase();
    const results = $('user-results');
    results.replaceChildren();
    const matches = users.filter(user => `${user.name} ${user.lineSubject}`.toLocaleLowerCase().includes(query));
    if (!matches.length) { results.textContent = 'ไม่พบผู้ใช้'; return; }
    for (const user of matches) {
      const row = document.createElement('div'); row.className = 'account-member';
      const name = document.createElement('strong'); name.textContent = `${user.name || 'ผู้ใช้ LINE'}${user.isSelf ? ' (คุณ)' : ''}`;
      const identity = document.createElement('p'); identity.className = 'field-note'; identity.textContent = `LINE subject: ${user.lineSubject}`;
      const status = document.createElement('p'); status.className = 'field-note'; status.textContent = user.systemAdmin ? 'ผู้ดูแลระบบ' : 'ผู้ใช้ทั่วไป';
      row.append(name, identity, status);
      if (!user.isSelf) {
        const button = document.createElement('button'); button.type = 'button'; button.className = 'button button-outline';
        button.textContent = user.systemAdmin ? 'ถอนสิทธิผู้ดูแลระบบ' : 'มอบสิทธิผู้ดูแลระบบ';
        button.addEventListener('click', async () => {
          const enabled = !user.systemAdmin;
          if (!confirm(`${enabled ? 'มอบ' : 'ถอน'}สิทธิผู้ดูแลระบบให้ ${user.name || 'ผู้ใช้ LINE'}\nLINE subject: ${user.lineSubject}\nยืนยันหรือไม่?`)) return;
          button.disabled = true;
          try {
            await request('/api/system-users/set-admin', { userId: user.id, enabled, expectedAdmin: user.systemAdmin });
            await load();
            $('admin-status').textContent = 'บันทึกสิทธิแล้ว';
          } catch (error) {
            $('admin-status').textContent = error.message + (error.status ? '' : ' · ผลการบันทึกอาจเปลี่ยนแล้ว กรุณาโหลดหน้าใหม่');
            if (error.status === 401 || error.status === 403) {
              users = [];
              $('user-results').replaceChildren();
              $('admin-content').hidden = true;
              $('admin-denied').hidden = false;
            } else if (error.status && error.status < 500 && error.status !== 409) button.disabled = false;
            else $('admin-reload').hidden = false;
          }
        });
        row.append(button);
      } else {
        const self = document.createElement('p'); self.className = 'field-note'; self.textContent = 'ไม่สามารถเปลี่ยนสิทธิของตนเอง';
        row.append(self);
      }
      results.append(row);
    }
  }
  async function load() {
    users = await request('/api/system-users/list', {});
    render();
  }
  $('user-search').addEventListener('input', render);
  $('admin-reload').addEventListener('click', () => location.reload());
  (async () => {
    try {
      const account = await fetch('/api/account', { cache: 'no-store' });
      if (account.status === 401) {
        $('admin-status').textContent = 'กรุณาเข้าสู่ระบบก่อน';
        $('admin-denied').hidden = false;
        return;
      }
      if (!account.ok) throw new Error('บริการบัญชียังไม่พร้อม');
      const current = await account.json();
      if (!current.system_admin) {
        $('admin-status').textContent = 'ไม่มีสิทธิผู้ดูแลระบบ';
        $('admin-denied').hidden = false;
        return;
      }
      await load();
      $('admin-content').hidden = false;
      $('admin-status').textContent = 'จัดการผู้ใช้ระบบ';
    } catch (error) {
      $('admin-content').hidden = true;
      $('admin-status').textContent = error.message || 'ไม่สามารถโหลดข้อมูลได้';
    }
  })();
})();
