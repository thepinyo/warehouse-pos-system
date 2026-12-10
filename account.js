'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const invitation = new URLSearchParams(location.hash.slice(1)).get('invite');
  if (invitation && /^[A-Za-z0-9_-]{43}$/.test(invitation)) {
    sessionStorage.setItem('warehouse-invitation', invitation);
    history.replaceState(null, '', location.pathname);
  }
  const error = message => { $('account-status').textContent = message; };
  class RequestError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }
  function csrf() {
    const item = document.cookie.split('; ').find(part => part.startsWith('__Host-ws-csrf='));
    return item ? item.slice('__Host-ws-csrf='.length) : '';
  }
  async function request(path, body) {
    const response = await fetch(path, body === undefined ? { cache: 'no-store' } : {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
      body: JSON.stringify(body), redirect: 'follow'
    });
    let result;
    try { result = await response.json(); }
    catch { throw new RequestError('ไม่สามารถติดต่อบริการบัญชีได้', response.status); }
    if (!response.ok) throw new RequestError([400, 409].includes(response.status) && result.error ? result.error : 'ไม่สามารถดำเนินการได้ กรุณาตรวจสอบสิทธิหรือการตั้งค่าบริการ', response.status);
    return result;
  }
  const roles = [['owner', 'เจ้าของร้าน'], ['manager', 'ผู้จัดการ'], ['assistant_manager', 'ผู้ช่วยผู้จัดการ'], ['employee', 'พนักงาน']];
  function addImportControl(container, store, warehouse) {
    const section = document.createElement('section');
    const start = document.createElement('button'); start.type = 'button'; start.className = 'button button-subtle'; start.textContent = 'ตรวจสอบและคัดลอกเดโมในเครื่อง';
    const preview = document.createElement('div'); preview.hidden = true;
    const summary = document.createElement('p'); summary.className = 'field-note';
    const backupBox = document.createElement('div'); backupBox.hidden = true;
    const backup = document.createElement('button'); backup.type = 'button'; backup.className = 'button button-outline'; backup.textContent = 'ดาวน์โหลดสำรองต้นฉบับ';
    const backupNote = document.createElement('p'); backupNote.className = 'field-note'; backupNote.textContent = 'ไฟล์สำรองอาจมีข้อมูลต้นทุน ควรเก็บเป็นความลับ';
    backupBox.append(backup, backupNote);
    const submit = document.createElement('button'); submit.type = 'button'; submit.className = 'button button-subtle'; submit.textContent = 'ยืนยันคัดลอกเข้าโกดัง';
    const status = document.createElement('p'); status.className = 'field-note'; status.setAttribute('role', 'status');
    preview.append(summary, submit); section.append(start, backupBox, preview, status); container.append(section);
    let original, imported, revision;
    start.addEventListener('click', async () => {
      preview.hidden = true; backupBox.hidden = true; status.textContent = ''; start.disabled = true;
      try {
        original = localStorage.getItem('warehouse-studio-layout-v1');
        if (!original) throw new Error('ไม่พบข้อมูลเดโมที่บันทึกในเบราว์เซอร์และเว็บไซต์นี้');
        backupBox.hidden = false;
        imported = window.WarehouseModel.migrateLayout(JSON.parse(original));
        if (!window.WarehouseModel.validState(imported)) throw new Error('ข้อมูลเดโมไม่ถูกต้องหรือไม่รองรับ ไม่ได้คัดลอก');
        const remote = await request('/api/warehouse-data/read', { warehouseId: warehouse.id });
        if (!['system_admin', 'owner', 'manager'].includes(remote.role)) throw new Error('ไม่มีสิทธิคัดลอกเข้าโกดังนี้');
        revision = remote.revision;
        const payload = { warehouseId: warehouse.id, revision, state: imported };
        if (new TextEncoder().encode(JSON.stringify(payload)).length > 400000) throw new Error('ข้อมูลเดโมใหญ่เกินขนาดที่รองรับ ต้นฉบับยังอยู่ในเครื่อง');
        summary.textContent = `ปลายทาง: ร้าน ${store.name} · โกดัง ${warehouse.name} | องค์ประกอบ ${imported.objects.length} · สินค้า ${(imported.catalog || []).length} · ประวัติ ${(imported.movements || []).length} รายการ ต้นฉบับจะยังอยู่ในเบราว์เซอร์ ระบบรับเฉพาะโกดังใหม่ที่ยังไม่แก้ไขและแค็ตตาล็อกร้านว่าง ยอดที่ไม่ทราบจะยังไม่ทราบ ประวัติเป็นข้อมูลจากเดโมที่ไม่ได้ตรวจสอบ`;
        preview.hidden = false;
      } catch (e) {
        status.textContent = e instanceof SyntaxError ? 'ข้อมูลเดโมเสียหาย ไม่ได้คัดลอก' : (e.message || 'ไม่สามารถตรวจสอบเดโมได้');
      } finally { start.disabled = false; }
    });
    backup.addEventListener('click', () => {
      const url = URL.createObjectURL(new Blob([original], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = 'warehouse-demo-backup.json'; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    submit.addEventListener('click', async () => {
      if (!confirm(`คัดลอกข้อมูลเดโมไปยังร้าน ${store.name} · โกดัง ${warehouse.name} หรือไม่? ต้นฉบับยังอยู่ในเครื่อง`)) return;
      submit.disabled = true; start.disabled = true;
      try {
        if (localStorage.getItem('warehouse-studio-layout-v1') !== original) throw new Error('ข้อมูลเดโมเปลี่ยนแล้ว กรุณาตรวจสอบอีกครั้ง');
        await request('/api/warehouse-data/import', { warehouseId: warehouse.id, revision, state: imported });
        preview.hidden = true; status.textContent = 'คัดลอกแล้ว เปิดโกดังปลายทางเพื่อตรวจสอบ ต้นฉบับยังอยู่ในเบราว์เซอร์';
      } catch (e) {
        status.textContent = `${e.message || 'คัดลอกไม่สำเร็จ'} · ต้นฉบับยังอยู่ในเบราว์เซอร์ หากผลไม่ชัดเจนให้เปิดโกดังปลายทางตรวจสอบก่อนลองใหม่`;
        preview.hidden = true;
      } finally { submit.disabled = false; start.disabled = false; }
    });
  }
  async function showMembers(section, store, warehouses) {
    const members = await request('/api/members/list', { storeId: store.id });
    section.replaceChildren();
    const heading = document.createElement('h3'); heading.textContent = 'สมาชิกและสิทธิ';
    const note = document.createElement('p'); note.className = 'field-note';
    note.textContent = 'สิทธิใหม่มีผลกับคำขอถัดไปทันที เจ้าของเห็นทุกโกดัง บทบาทอื่นต้องเลือกอย่างน้อยหนึ่งโกดัง';
    section.append(heading, note);
    for (const member of members) {
      const row = document.createElement('div'); row.className = 'account-member';
      const label = document.createElement('strong');
      label.textContent = `${member.name || 'ผู้ใช้ LINE'} · ${member.userId.slice(0, 8)}${member.isSelf ? ' (คุณ)' : ''}${member.systemAdmin ? ' · ผู้ดูแลระบบ' : ''}`;
      const current = document.createElement('p'); current.className = 'field-note';
      current.textContent = `บทบาทปัจจุบัน: ${roles.find(([value]) => value === member.role)?.[1] || member.role}`;
      row.append(label, current);
      if (!member.manageable) {
        const reason = document.createElement('p'); reason.className = 'field-note';
        reason.textContent = member.isSelf ? 'ไม่สามารถเปลี่ยนสิทธิของตนเอง' : member.systemAdmin ? 'จัดการสิทธิผู้ดูแลระบบในหน้าผู้ใช้ระบบ' : 'เฉพาะผู้ดูแลระบบที่เปลี่ยนสิทธิเจ้าของร้านได้';
        row.append(reason); section.append(row); continue;
      }
      const form = document.createElement('form');
      const roleLabel = document.createElement('label'); roleLabel.textContent = 'บทบาท';
      const role = document.createElement('select'); role.setAttribute('aria-label', `บทบาทของ ${member.name}`);
      for (const [value, text] of roles) {
        if (value === 'owner' && store.role !== 'system_admin') continue;
        const option = document.createElement('option'); option.value = value; option.textContent = text; role.append(option);
      }
      role.value = member.role; roleLabel.append(role);
      const scope = document.createElement('fieldset');
      const legend = document.createElement('legend'); legend.textContent = 'โกดังที่อนุญาต'; scope.append(legend);
      for (const warehouse of warehouses) {
        const item = document.createElement('label'); item.className = 'account-check';
        const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.value = warehouse.id; checkbox.checked = member.warehouseIds.includes(warehouse.id);
        item.append(checkbox, document.createTextNode(warehouse.name)); scope.append(item);
      }
      const updateScope = () => { scope.hidden = role.value === 'owner'; };
      role.addEventListener('change', updateScope); updateScope();
      const save = document.createElement('button'); save.type = 'submit'; save.className = 'button button-subtle'; save.textContent = 'บันทึกสิทธิ';
      const revoke = document.createElement('button'); revoke.type = 'button'; revoke.className = 'button button-outline'; revoke.textContent = 'นำสมาชิกออก';
      const status = document.createElement('p'); status.className = 'field-note'; status.setAttribute('role', 'status');
      const reload = document.createElement('button'); reload.type = 'button'; reload.className = 'button button-subtle'; reload.textContent = 'โหลดหน้าบัญชีใหม่'; reload.hidden = true;
      reload.addEventListener('click', () => location.reload());
      form.append(roleLabel, scope, save, revoke, status);
      form.append(reload);
      const failed = e => {
        status.textContent = e.message;
        if (e instanceof RequestError && e.status >= 400 && e.status < 500) save.disabled = revoke.disabled = false;
        else { status.textContent += ' · ผลการบันทึกอาจเปลี่ยนแล้ว กรุณาโหลดหน้าบัญชีใหม่'; reload.hidden = false; }
      };
      const refreshMembers = async () => {
        try { await showMembers(section, store, warehouses); }
        catch { status.textContent = 'บันทึกแล้ว แต่โหลดรายการไม่สำเร็จ กรุณาโหลดหน้าบัญชีใหม่'; reload.hidden = false; }
      };
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const warehouseIds = role.value === 'owner' ? [] : [...scope.querySelectorAll('input:checked')].map(input => input.value);
        if (role.value !== 'owner' && !warehouseIds.length) { status.textContent = 'เลือกอย่างน้อยหนึ่งโกดัง'; return; }
        if (!confirm(`ยืนยันเปลี่ยนสิทธิของ ${member.name || 'สมาชิก'} หรือไม่?`)) return;
        save.disabled = revoke.disabled = true;
        try {
          await request('/api/members/update', { storeId: store.id, userId: member.userId, role: role.value, warehouseIds });
          await refreshMembers();
        } catch (e) { failed(e); }
      });
      revoke.addEventListener('click', async () => {
        if (!confirm(`นำ ${member.name || 'สมาชิก'} ออกจากร้านหรือไม่? สิทธิโกดังจะถูกยกเลิกทันที`)) return;
        save.disabled = revoke.disabled = true;
        try {
          await request('/api/members/revoke', { storeId: store.id, userId: member.userId });
          await refreshMembers();
        } catch (e) { failed(e); }
      });
      row.append(form); section.append(row);
    }
  }
  async function showWarehouseControls(container, store) {
    const warehouses = await request('/api/warehouses/list', { storeId: store.id });
    const heading = document.createElement('strong'); heading.textContent = 'โกดัง';
    const list = document.createElement('div'); list.className = 'field-note';
    if (!warehouses.length) list.textContent = 'ยังไม่มีโกดัง';
    for (const warehouse of warehouses) {
      const link = document.createElement('a');
      link.href = `index.html?warehouse=${encodeURIComponent(warehouse.id)}`;
      link.textContent = `เปิดโกดัง ${warehouse.name}`;
      link.className = 'account-link';
      list.append(link, document.createElement('br'));
      if (['owner', 'manager', 'system_admin'].includes(store.role)) addImportControl(list, store, warehouse);
    }
    container.append(heading, list);
    if (!['owner', 'system_admin'].includes(store.role)) return;
    const form = document.createElement('form');
    const label = document.createElement('label'); label.textContent = 'ชื่อโกดังใหม่';
    const name = document.createElement('input'); name.required = true; name.maxLength = 120; label.append(name);
    const create = document.createElement('button'); create.type = 'submit'; create.className = 'button button-subtle'; create.textContent = 'สร้างโกดัง';
    form.append(label, create);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      try { await request('/api/warehouses/create', { storeId: store.id, name: name.value }); await refresh(); } catch (e) { error(e.message); }
    });
    container.append(form);
    const members = document.createElement('section'); container.append(members);
    await showMembers(members, store, warehouses);
    if (!warehouses.length) return;
    const inviteForm = document.createElement('form');
    const roleLabel = document.createElement('label'); roleLabel.textContent = 'บทบาทผู้รับคำเชิญ';
    const role = document.createElement('select');
    for (const [value, text] of [['manager', 'ผู้จัดการ'], ['assistant_manager', 'ผู้ช่วยผู้จัดการ'], ['employee', 'พนักงาน']]) {
      const option = document.createElement('option'); option.value = value; option.textContent = text; role.append(option);
    }
    roleLabel.append(role);
    const scope = document.createElement('fieldset');
    const legend = document.createElement('legend'); legend.textContent = 'โกดังที่อนุญาต'; scope.append(legend);
    for (const warehouse of warehouses) {
      const label = document.createElement('label'); label.className = 'account-check';
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.value = warehouse.id;
      label.append(checkbox, document.createTextNode(warehouse.name)); scope.append(label);
    }
    const submit = document.createElement('button'); submit.type = 'submit'; submit.className = 'button button-subtle'; submit.textContent = 'สร้างลิงก์เชิญ (ใช้ได้ครั้งเดียว 24 ชั่วโมง)';
    const output = document.createElement('p'); output.className = 'account-invite-link'; output.setAttribute('role', 'status');
    inviteForm.append(roleLabel, scope, submit, output);
    inviteForm.addEventListener('submit', async event => {
      event.preventDefault();
      const warehouseIds = [...scope.querySelectorAll('input:checked')].map(input => input.value);
      if (!warehouseIds.length) { output.textContent = 'เลือกอย่างน้อยหนึ่งโกดัง'; return; }
      try {
        const result = await request('/api/invitations/create', { storeId: store.id, role: role.value, warehouseIds });
        output.textContent = `ส่งลิงก์นี้ให้ผู้รับที่ต้องการเท่านั้น: ${result.url}`;
      } catch (e) { error(e.message); }
    });
    container.append(inviteForm);
  }
  async function refresh() {
    let response;
    try { response = await fetch('/api/account', { cache: 'no-store' }); } catch { error('ไม่สามารถติดต่อบริการบัญชีได้'); return; }
    if (response.status === 401) { $('account-login').hidden = false; error('ยังไม่ได้เข้าสู่ระบบ บัญชีร้านค้าแยกจากต้นแบบในเครื่อง'); return; }
    if (!response.ok || !(response.headers.get('content-type') || '').includes('application/json')) { error('บริการบัญชียังไม่พร้อมหรือยังไม่ได้ตั้งค่า'); return; }
    const account = await response.json();
    error(`เข้าสู่ระบบแล้ว: ${account.name || 'ผู้ใช้ LINE'}`);
    $('account-content').hidden = $('account-logout').hidden = false;
    const stores = $('account-stores'); stores.replaceChildren();
    if (!account.stores.length) stores.textContent = 'ยังไม่มีร้านค้า';
    for (const store of account.stores) {
      const item = document.createElement('p'); item.className = 'stock-line';
      item.textContent = `${store.name} · ${store.status === 'active' ? 'อนุมัติแล้ว' : 'รออนุมัติ'} · ${store.role}`;
      stores.append(item);
      if (store.status === 'active') {
        const details = document.createElement('details'), summary = document.createElement('summary');
        summary.textContent = 'ดูโกดัง สมาชิก และคำเชิญ'; details.append(summary); stores.append(details);
        details.addEventListener('toggle', async () => {
          if (!details.open || details.dataset.loaded || details.dataset.loading) return;
          details.dataset.loading = 'true';
          try { await showWarehouseControls(details, store); details.dataset.loaded = 'true'; }
          catch (e) { details.replaceChildren(summary); error(e.message); }
          finally { delete details.dataset.loading; }
        });
      }
    }
    $('invitation-section').hidden = !sessionStorage.getItem('warehouse-invitation');
    $('admin-section').hidden = !account.system_admin;
    if (account.system_admin) {
      try {
        const pending = await request('/api/stores/pending', {}), list = $('pending-stores');
        list.replaceChildren();
        if (!pending.length) list.textContent = 'ไม่มีคำขอรออนุมัติ';
        for (const store of pending) {
          const row = document.createElement('div'); row.className = 'stock-line';
          const label = document.createElement('span'); label.textContent = store.name;
          const button = document.createElement('button'); button.className = 'button button-subtle'; button.type = 'button'; button.textContent = 'อนุมัติ';
          button.addEventListener('click', async () => {
            if (!confirm(`อนุมัติร้าน “${store.name}” หรือไม่?`)) return;
            try { await request('/api/stores/approve', { storeId: store.id }); await refresh(); } catch (e) { error(e.message); }
          });
          row.append(label, button); list.append(row);
        }
      } catch (e) { error(e.message); }
    }
  }
  $('register-store').addEventListener('submit', async event => {
    event.preventDefault();
    try { await request('/api/stores/register', { name: $('store-name').value }); $('store-name').value = ''; await refresh(); } catch (e) { error(e.message); }
  });
  $('accept-invitation').addEventListener('click', async () => {
    try { await request('/api/invitations/accept', { token: sessionStorage.getItem('warehouse-invitation') }); sessionStorage.removeItem('warehouse-invitation'); await refresh(); } catch (e) { error(e.message); }
  });
  $('account-logout').addEventListener('click', async () => {
    try {
      await request('/api/auth/logout', {});
      location.reload();
    } catch { error('ออกจากระบบไม่สำเร็จ'); }
  });
  refresh();
})();
