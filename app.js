(async () => {
  'use strict';
  const M = window.WarehouseModel;
  const STORAGE_KEY = 'warehouse-studio-layout-v1';
  const $ = id => document.getElementById(id);
  const svgNS = 'http://www.w3.org/2000/svg';
  const params = new URLSearchParams(location.search);
  const warehouseId = params.get('warehouse');
  if (warehouseId === null && params.get('demo') !== '1') {
    location.replace('index.html');
    return;
  }
  const online = warehouseId !== null;
  let revision, role, confirmedState, dashboard, requiresReload = false, saving = false;
  const canEdit = () => !online || ['system_admin', 'owner', 'manager'].includes(role);
  const canCount = () => canEdit() || role === 'assistant_manager';
  const canSeeCost = () => canEdit();
  const csrf = () => document.cookie.split('; ').find(part => part.startsWith('__Host-ws-csrf='))?.slice('__Host-ws-csrf='.length) || '';
  class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }
  async function api(path, body) {
    const response = await fetch(path, { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() }, body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw new ApiError(result.error || 'ไม่สามารถติดต่อบริการโกดัง', response.status);
    return result;
  }
  const recovery = document.createElement('div');
  recovery.className = 'save-recovery';
  recovery.hidden = true;
  recovery.setAttribute('role', 'alert');
  const recoveryText = document.createElement('span');
  const reloadButton = document.createElement('button');
  reloadButton.type = 'button'; reloadButton.className = 'button button-subtle'; reloadButton.textContent = 'โหลดข้อมูลจากเซิร์ฟเวอร์ใหม่';
  recovery.append(recoveryText, ' ', reloadButton);
  document.querySelector('main').before(recovery);
  async function loadRemote() {
    const result = await api('/api/warehouse-data/read', { warehouseId });
    state = result.state; role = result.role; revision = result.revision; dashboard = result.dashboard;
    confirmedState = structuredClone(state);
    requiresReload = false;
    recovery.hidden = true;
    document.querySelector('main').hidden = false;
    document.querySelector('main').inert = false;
    document.querySelector('main .prototype-note').innerHTML = '<span class="prototype-note-full"><strong>ข้อมูลร้านค้าที่เข้าสู่ระบบ</strong> · ข้อมูลแยกจากเดโมในเครื่อง · ซื้อ/ขาย/เบิกเป็นบันทึกทดลอง ไม่มีการชำระเงินจริง</span><span class="prototype-note-compact">ข้อมูลร้านค้า · บันทึกทดลอง ไม่ชำระเงินจริง</span>';
    $('save-status').textContent = 'ข้อมูลจากเซิร์ฟเวอร์';
  }
  reloadButton.addEventListener('click', () => location.reload());
  let state;
  let page = 'structure';
  let cameraStream = null;
  let scanFrame = null;
  let cameraRequest = 0;
  let scanImageRequest = 0;
  let scanPickerRequest = null;
  let scanPickerPage = null;
  let catalogScanBarcode = null;
  let movementTarget = null;
  let catalogEditingId = null;
  let catalogImageRemoved = false;
  let catalogFormVersion = 0;
  let selectedId = null;
  let located = null;
  let previewObserver;
  let tool = 'select';
  let toastTimer;
  let storageWarning = false;
  let viewRotation = 0;
  let viewMode = 'isometric';
  let zoom = 1;
  let targetZoom = 1;
  let focusBoxId = null, focusAmount = 0, targetFocus = 0;
  let autoFocusZoom = false;
  let zoomFrame = null;
  let targetRotation = 0;
  let rotationTimer;
  const touches = new Map();
  let gestureActive = false;
  let gesture;

  function notify(message) {
    $('toast').textContent = message;
    $('toast').classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 3500);
  }
  function load() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (!saved) return M.sample();
      const parsed = M.migrateLayout(JSON.parse(saved));
      if (M.validState(parsed)) return parsed;
      storageWarning = true;
    } catch (error) {
      storageWarning = true;
    }
    return M.sample();
  }
  async function save(nextState = state, operation = 'layout', input = { layout: { name: nextState.name, width: nextState.width, depth: nextState.depth, objects: nextState.objects } }) {
    if (online) {
      if (requiresReload || saving) return false;
      saving = true;
      document.querySelector('main').inert = true;
      $('reset-btn').disabled = true;
      $('save-status').textContent = 'กำลังบันทึก…';
      recovery.setAttribute('role', 'status');
      recoveryText.textContent = 'กำลังบันทึกข้อมูล กรุณารอสักครู่';
      reloadButton.hidden = true;
      recovery.hidden = false;
      try {
        const result = await api('/api/warehouse-data/apply', { warehouseId, revision, expectedRole: role, operation, input });
        state = result.state; role = result.role; revision = result.revision; dashboard = result.dashboard; confirmedState = structuredClone(state);
        $('save-status').textContent = 'บันทึกบนเซิร์ฟเวอร์แล้ว';
        return true;
      } catch (error) {
        state = structuredClone(confirmedState);
        if (error instanceof ApiError && error.status === 400) {
          $('save-status').textContent = 'ไม่ได้บันทึกรายการ';
          render();
          notify(error.message);
          return false;
        }
        requiresReload = true;
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) document.querySelector('main').hidden = true;
        recovery.setAttribute('role', 'alert');
        const message = error instanceof ApiError ? error.message : 'ไม่สามารถติดต่อเซิร์ฟเวอร์ได้';
        recoveryText.textContent = `${message} · ผลการบันทึกอาจเปลี่ยนแล้ว โหลดข้อมูลใหม่และตรวจสอบยอดหรือประวัติก่อนทำรายการซ้ำ`;
        reloadButton.hidden = false;
        recovery.hidden = false;
        $('save-status').textContent = 'ยังไม่ได้ยืนยันการบันทึก';
        render();
        return false;
      } finally {
        saving = false;
        if (!requiresReload) recovery.hidden = true;
        document.querySelector('main').inert = requiresReload;
        $('reset-btn').disabled = requiresReload || !canEdit();
      }
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextState));
      $('save-status').innerHTML = '<span>●</span> บันทึกอัตโนมัติ';
      return true;
    } catch (error) {
      $('save-status').textContent = 'ไม่สามารถบันทึกในเบราว์เซอร์ได้';
      notify('ไม่สามารถบันทึกข้อมูลในเบราว์เซอร์ได้ กรุณาตรวจสอบการตั้งค่า');
      return false;
    }
  }
  async function commitState(nextState, operation, input) {
    if (!await save(nextState, operation, input)) return false;
    if (!online) state = nextState;
    render();
    return true;
  }
  function svgElement(tag, attributes = {}) {
    const element = document.createElementNS(svgNS, tag);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    return element;
  }
  const points = list => list.map(point => point.join(',')).join(' ');
  function shade(hex, factor) {
    const channels = [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * factor));
    return `rgb(${channels.join(',')})`;
  }
  function cameraCoords(x, y) {
    if (viewMode !== 'isometric') return [x, y];
    if (viewRotation === 1) return [state.depth - y, x];
    if (viewRotation === 2) return [state.width - x, state.depth - y];
    if (viewRotation === 3) return [y, state.width - x];
    return [x, y];
  }
  function isometricProject(x, y, z, depth) {
    return [(x - y) * 36 + depth * 36 + 30, (x + y) * 18 + 130 - z];
  }
  function cameraProject(x, y, z = 0) {
    if (viewMode === 'front') return [x * 60 + 30, 160 - z];
    if (viewMode === 'side') return [y * 60 + 30, 160 - z];
    if (viewMode === 'top') return [x * 55 + 30, y * 55 + 30];
    const cameraDepth = viewRotation % 2 ? state.width : state.depth;
    return isometricProject(x, y, z, cameraDepth);
  }
  function project(x, y, z = 0) {
    return cameraProject(...cameraCoords(x, y), z);
  }
  function poly(parent, coords, attributes = {}) {
    const element = svgElement('polygon', { points: points(coords), ...attributes });
    parent.append(element);
    return element;
  }
  function line(parent, start, end, attributes = {}) {
    parent.append(svgElement('line', { x1: start[0], y1: start[1], x2: end[0], y2: end[1], ...attributes }));
  }
  function outlineHull(coords) {
    const sorted = [...coords].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const half = list => {
      const result = [];
      for (const point of list) {
        while (result.length >= 2 && cross(result[result.length - 2], result[result.length - 1], point) <= 0) result.pop();
        result.push(point);
      }
      result.pop();
      return result;
    };
    return [...half(sorted), ...half([...sorted].reverse())];
  }
  function cuboid(parent, x1, y1, x2, y2, base, height, color, outlined = false, camera = { coords: cameraCoords, project: cameraProject }) {
    const corners = [camera.coords(x1, y1), camera.coords(x2, y2)];
    const left = Math.min(corners[0][0], corners[1][0]), right = Math.max(corners[0][0], corners[1][0]);
    const back = Math.min(corners[0][1], corners[1][1]), front = Math.max(corners[0][1], corners[1][1]);
    const a = camera.project(left, back, base), b = camera.project(right, back, base), c = camera.project(right, front, base), d = camera.project(left, front, base);
    const at = camera.project(left, back, base + height), bt = camera.project(right, back, base + height), ct = camera.project(right, front, base + height), dt = camera.project(left, front, base + height);
    poly(parent, [d, c, ct, dt], { fill: shade(color, .78), stroke: shade(color, .72), 'stroke-width': .45 });
    poly(parent, [b, c, ct, bt], { fill: shade(color, .88), stroke: shade(color, .72), 'stroke-width': .45 });
    poly(parent, [at, bt, ct, dt], { fill: color, stroke: shade(color, .78), 'stroke-width': .45 });
    if (outlined) poly(parent, outlineHull([a, b, c, d, at, bt, ct, dt]), { class: 'object-outline' });
  }
  function drawBox(group, item, box) {
    if (!located || selectedId !== item.id || located.boxId !== item.id) {
      cuboid(group, box.x1, box.y1, box.x2, box.y2, box.base, box.height, item.color, true);
      return;
    }
    const corners = [];
    for (const x of [box.x1, box.x2]) for (const y of [box.y1, box.y2]) for (const z of [box.base, box.base + box.height]) corners.push(project(x, y, z));
    poly(group, outlineHull(corners), { class: 'object-outline', 'pointer-events': 'all' });
  }
  function moveShelfContents(shelf) {
    state.objects.filter(object => object.shelfId === shelf.id).forEach(object => { object.x = shelf.x; object.y = shelf.y; });
  }
  function attachToShelf(item, shelf, level, slot, stackOn = '') {
    item.shelfId = shelf.id; item.level = level; item.slot = slot;
    if (stackOn) item.stackOn = stackOn; else delete item.stackOn;
    item.x = shelf.x; item.y = shelf.y; item.style = 'boxes';
    item.boxSize ||= 'medium';
  }
  function shelfSlotAt(shelf, event, item) {
    const levels = M.shelfPlacementLevels(shelf);
    const matrix = $('warehouse').getScreenCTM();
    let best, distance = Infinity;
    for (let level = 0; level < levels; level++) for (const slot of M.shelfSlots(shelf)) {
      if (item.shelfId === shelf.id && viewMode === 'top' && level !== item.level) continue;
      if (item.shelfId === shelf.id && viewMode === 'front' && slot % M.maxGridRows !== item.slot % M.maxGridRows) continue;
      if (item.shelfId === shelf.id && viewMode === 'side' && Math.floor(slot / M.maxGridRows) !== Math.floor(item.slot / M.maxGridRows)) continue;
      const box = M.boxGeometry(shelf, level, slot, item.boxSize || 'medium', item.legacySize);
      const position = project((box.x1 + box.x2) / 2, (box.y1 + box.y2) / 2, box.base + box.height / 2);
      const point = new DOMPoint(...position).matrixTransform(matrix);
      const d = Math.hypot(event.clientX - point.x, event.clientY - point.y);
      if (d < distance) { distance = d; best = { level, slot }; }
    }
    return best;
  }
  function shelfUnderPointer(group, item, event) {
    group.style.pointerEvents = 'none';
    const target = document.elementsFromPoint(event.clientX, event.clientY).map(element => element.closest?.('[data-id], [data-shelf-id]')).find(element => element && (element.dataset.id || element.dataset.shelfId) !== item.id && state.objects.some(object => object.id === (element.dataset.id || element.dataset.shelfId) && object.type === 'shelf'));
    group.style.pointerEvents = '';
    return target && state.objects.find(object => object.id === (target.dataset.id || target.dataset.shelfId));
  }
  function showTooltip(item, event) {
    const tooltip = $('product-tooltip');
    tooltip.replaceChildren();
    const title = document.createElement('strong');
    title.textContent = item.type === 'shelf' ? `${M.shelfCode(item)} · ${item.name || 'ชั้นวางไม่มีชื่อ'}` : item.name || 'สินค้าไม่มีชื่อ';
    const sku = document.createElement('span');
    sku.textContent = item.type === 'shelf' ? `ขนาด ${M.sizeOf(item).width} × ${M.sizeOf(item).depth} ช่อง · ${M.shelfPlacementLevels(item)} ระดับ` : `SKU กล่อง: ${item.sku || '—'} · จำนวนเดิมของกล่อง: ${item.quantity ?? 0}`;
    const notes = document.createElement('span');
    notes.textContent = item.type === 'shelf' ? `กล่องบนชั้น ${state.objects.filter(box => box.shelfId === item.id).length} กล่อง` : item.notes || 'ไม่มีหมายเหตุ';
    tooltip.append(title, sku, notes);
    if (M.isBox(item) && item.productIds?.length) {
      const contents = document.createElement('span');
      contents.textContent = `สินค้า: ${item.productIds.map(id => state.catalog.find(product => product.id === id).name).join(', ')}`;
      tooltip.append(contents);
    }
    tooltip.hidden = false;
    const area = $('canvas-area').getBoundingClientRect();
    const bounds = event.currentTarget.getBoundingClientRect();
    const left = event.clientX || bounds.left + bounds.width / 2;
    const top = event.clientY || bounds.top;
    tooltip.style.left = `${Math.max(8, Math.min(area.width - tooltip.offsetWidth - 8, left - area.left + 12))}px`;
    tooltip.style.top = `${Math.max(8, Math.min(area.height - tooltip.offsetHeight - 8, top - area.top + 12))}px`;
  }
  function floorPointAt(event) {
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform($('warehouse').getScreenCTM().inverse());
    if (viewMode === 'top') return [(point.x - 30) / 55, (point.y - 30) / 55];
    if (viewMode !== 'isometric') return null;
    const cameraDepth = viewRotation % 2 ? state.width : state.depth;
    const u = (point.x - cameraDepth * 36 - 30) / 36, v = (point.y - 130) / 18;
    const a = (u + v) / 2, b = (v - u) / 2;
    const [x, y] = [[a, b], [b, state.depth - a], [state.width - a, state.depth - b], [state.width - b, a]][viewRotation];
    return [x, y];
  }
  function floorCellAt(event) {
    const point = floorPointAt(event);
    if (!point) return null;
    const step = tool === 'product' || tool === 'structure' ? M.shelfCellWidth : 1;
    return point.map(value => Math.floor(value / step) * step);
  }
  function floorTarget(event, footprint) {
    const point = floorPointAt(event);
    if (!point || point[0] < 0 || point[1] < 0 || point[0] >= state.width || point[1] >= state.depth) return null;
    const snap = (value, size, limit) => Math.max(0, Math.min(limit - size, Math.round((value - size / 2) / M.shelfCellWidth) * M.shelfCellWidth));
    return { x: snap(point[0], footprint.width, state.width), y: snap(point[1], footprint.depth, state.depth), ...footprint };
  }
  function floorBoxTarget(event, item) {
    return floorTarget(event, M.floorFootprint({ ...item, style: 'boxes', shelfId: undefined }));
  }
  async function addBoxToShelf(item) {
    if (!canEdit()) return;
    const slot = M.firstShelfSlot(state, item.id);
    if (!slot) { notify('ชั้นวางนี้เต็มแล้ว'); return; }
    const box = { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, type: 'product', style: 'boxes', name: 'กล่องสินค้า', color: M.styles.product.color, x: item.x, y: item.y, rotation: 0, quantity: 0, sku: '', notes: '' };
    attachToShelf(box, item, slot.level, slot.slot);
    state.objects.push(box); selectedId = box.id; tool = 'select';
    if (await save()) { render(); notify('เพิ่มกล่องบนชั้นวางแล้ว'); }
  }
  function drawObject(item) {
    const group = svgElement('g', { class: `object${selectedId === item.id ? ' selected highlighted' : ''}`, tabindex: '0', role: 'button', 'data-id': item.id, 'aria-label': `${item.name}, ${M.styles[item.type].label}, ช่อง ${item.x + 1}, ${item.y + 1}` });
    const x = item.x, y = item.y;
    const { width, depth } = M.sizeOf(item);
    const xEnd = x + width, yEnd = y + depth;
    if (!item.shelfId && item.type !== 'floor' && !M.isFloorBox(item)) poly(group, [project(x + .08, y + .08), project(xEnd - .08, y + .08), project(xEnd - .08, yEnd - .08), project(x + .08, yEnd - .08)], { fill: '#678d83', opacity: '.15' });
    if (item.type === 'floor') {
      cuboid(group, x, y, xEnd, yEnd, -2, 2.2, item.color, true);
      if (viewMode === 'isometric' || viewMode === 'top') {
        for (let column = 1; column < width / M.shelfCellWidth; column++) line(group, project(x + column * M.shelfCellWidth, y, .21), project(x + column * M.shelfCellWidth, yEnd, .21), { stroke: '#ffffff', opacity: column % 4 ? '.42' : '.75', 'stroke-width': column % 4 ? '.35' : '.7', 'pointer-events': 'none' });
        for (let row = 1; row < depth / M.shelfCellWidth; row++) line(group, project(x, y + row * M.shelfCellWidth, .21), project(xEnd, y + row * M.shelfCellWidth, .21), { stroke: '#ffffff', opacity: row % 4 ? '.42' : '.75', 'stroke-width': row % 4 ? '.35' : '.7', 'pointer-events': 'none' });
      }
    } else if (item.shelfId) {
      const box = M.placedBoxGeometry(state, item);
      drawBox(group, item, box);
    } else if (item.type === 'shelf') {
      const { x1, y1, x2, y2, height, levels, step } = M.shelfGeometry(item);
      const grid = M.shelfGridGeometry(item);
      const posts = [[x1, y1], [x1, y2 - .08], [x2 - .08, y1], [x2 - .08, y2 - .08]];
      posts.sort((a, b) => cameraCoords(...a).reduce((sum, n) => sum + n) - cameraCoords(...b).reduce((sum, n) => sum + n));
      const post = ([px, py]) => cuboid(group, px, py, px + .08, py + .08, 0, height, item.color);
      posts.slice(0, 2).forEach(post);
      for (let level = 0; level <= (viewMode === 'top' ? 0 : levels); level++) {
        cuboid(group, x1, y1, x2, y2, level * step, 5, item.color);
        for (let column = 0; column <= grid.columns; column++) {
          const sx = grid.x + grid.cellWidth * column;
          line(group, project(sx, grid.y1, level * step + 5), project(sx, grid.y2, level * step + 5), { stroke: '#c0e0df', 'stroke-width': '.7', opacity: '.75' });
        }
        for (let row = 0; row <= grid.rows; row++) {
          const sy = grid.y1 + grid.cellWidth * row;
          line(group, project(grid.x, sy, level * step + 5), project(grid.x + grid.cellWidth * grid.columns, sy, level * step + 5), { stroke: '#c0e0df', 'stroke-width': '.7', opacity: '.75' });
        }
        state.objects.filter(box => box.shelfId === item.id && (viewMode === 'top' || box.level === level)).sort((a, b) => {
          const aBox = M.placedBoxGeometry(state, a), bBox = M.placedBoxGeometry(state, b);
          return aBox.base - bBox.base || cameraCoords((aBox.x1 + aBox.x2) / 2, (aBox.y1 + aBox.y2) / 2).reduce((sum, n) => sum + n) - cameraCoords((bBox.x1 + bBox.x2) / 2, (bBox.y1 + bBox.y2) / 2).reduce((sum, n) => sum + n);
        }).forEach(box => group.append(drawObject(box)));
      }
      const front = svgElement('g', { 'pointer-events': 'none' });
      posts.slice(2).forEach(([px, py]) => cuboid(front, px, py, px + .08, py + .08, 0, height, item.color));
      group.append(front);
      poly(group, [project(x1, y1, height), project(x2, y1, height), project(x2, y2, height), project(x2, y2), project(x1, y2), project(x1, y1)], { class: 'object-outline', 'pointer-events': 'none' });
    } else if (M.isFloorBox(item)) {
      const box = M.floorBoxGeometry(item);
      drawBox(group, item, { ...box, base: .2 });
    } else if (item.type === 'product') {
      const height = item.style === 'barrel' ? 54 : item.style === 'pallet' ? 35 : 47;
      cuboid(group, x + .08, y + .08, xEnd - .08, yEnd - .08, 0, 7, '#aa815d');
      cuboid(group, x + .15, y + .15, xEnd - .15, yEnd - .15, 7, height, item.color, true);
      if (item.style === 'boxes') {
        const face = item.rotation ? [[xEnd - .15, y + .15], [xEnd - .15, yEnd - .15]] : [[x + .15, yEnd - .15], [xEnd - .15, yEnd - .15]];
        line(group, project((face[0][0] + face[1][0]) / 2, (face[0][1] + face[1][1]) / 2, 7), project((face[0][0] + face[1][0]) / 2, (face[0][1] + face[1][1]) / 2, height + 7), { stroke: '#f5dfc2', 'stroke-width': 2 });
        line(group, project(...face[0], height / 2 + 7), project(...face[1], height / 2 + 7), { stroke: '#f5dfc2', 'stroke-width': 2 });
      } else if (item.style === 'barrel') {
        for (const z of [height * .3 + 7, height * .7 + 7]) line(group, project(x + .15, yEnd - .15, z), project(xEnd - .15, yEnd - .15, z), { stroke: '#f0dac3', 'stroke-width': 3 });
      }
    } else {
      const wall = item.style === 'wall', pillar = M.isPillar(item) && !item.legacyPillar;
      const xMargin = pillar ? 0 : wall && !item.rotation ? .08 : .35;
      const yMargin = pillar ? 0 : wall && item.rotation ? .08 : .35;
      const x1 = x + xMargin, x2 = xEnd - xMargin;
      const y1 = y + yMargin, y2 = yEnd - yMargin;
      const height = item.style === 'pillar' ? 100 : wall ? 73 : 40;
      cuboid(group, x1, y1, x2, y2, 0, height, item.color, true);
    }
    const editable = () => page === 'structure' ? item.type !== 'product' : page === 'placement' && item.type === 'product';
    const select = () => { if (!editable()) return; selectedId = item.id; tool = 'select'; render(); };
    let drag;
    group.addEventListener('pointerover', event => {
      event.stopPropagation();
      if (located && located.boxId === selectedId && item.id !== selectedId) return;
      $('warehouse').querySelectorAll('.highlighted').forEach(element => element.classList.remove('highlighted'));
      group.classList.add('highlighted');
    });
    group.addEventListener('pointerout', event => {
      event.stopPropagation();
      $('warehouse').querySelectorAll('.highlighted').forEach(element => element.classList.remove('highlighted'));
      const next = located && located.boxId === selectedId ? $('warehouse').querySelector('.selected') : event.relatedTarget?.closest?.('.object') || $('warehouse').querySelector('.selected');
      if (next) next.classList.add('highlighted');
    });
    if (item.type === 'product' || item.type === 'shelf') {
      group.addEventListener('pointerenter', event => showTooltip(item, event));
      group.addEventListener('pointermove', event => { if (!drag && event.target.closest('.object') === group) showTooltip(item, event); });
      group.addEventListener('pointerleave', () => { $('product-tooltip').hidden = true; });
      group.addEventListener('focus', event => showTooltip(item, event));
      group.addEventListener('blur', () => { $('product-tooltip').hidden = true; });
    }
    const svgPoint = event => {
      const matrix = $('warehouse').getScreenCTM();
      return new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    };
    group.addEventListener('pointerdown', event => {
      if (event.button !== 0 || gestureActive) return;
      event.stopPropagation();
      if (!editable() && !(page === 'placement' && tool === 'product' && item.type === 'shelf')) return;
      if (item.id === located?.boxId) {
        located.startedAt = performance.now() - 3000;
        const overlay = $('location-highlight');
        const body = overlay?.querySelector('.locate-body');
        if (body) { body.classList.add('idle'); group.prepend(body); }
        if (overlay) overlay.style.visibility = 'hidden';
      }
      $('product-tooltip').hidden = true;
      const start = svgPoint(event);
      drag = { start, clientX: event.clientX, clientY: event.clientY, moved: false };
      group.setPointerCapture(event.pointerId);
      group.classList.add('dragging');
    });
    group.addEventListener('pointermove', event => {
      if (!drag || gestureActive) return;
      if (Math.hypot(event.clientX - drag.clientX, event.clientY - drag.clientY) > 5) drag.moved = true;
      if (!drag.moved) return;
      const current = svgPoint(event);
      let dx = current.x - drag.start.x, dy = current.y - drag.start.y;
      document.querySelectorAll('.snap-indicator').forEach(element => element.remove());
      const target = item.type === 'product' && shelfUnderPointer(group, item, event);
      if (target) {
        const slot = shelfSlotAt(target, event, item), box = M.boxGeometry(target, slot.level, slot.slot, item.boxSize || 'medium', item.legacySize);
        const source = item.shelfId ? M.placedBoxGeometry(state, item) : M.isFloorBox(item) ? M.floorBoxGeometry(item) : null;
        const from = source ? project((source.x1 + source.x2) / 2, (source.y1 + source.y2) / 2, source.base + source.height / 2) : project(x + width / 2, y + depth / 2, 25);
        const to = project((box.x1 + box.x2) / 2, (box.y1 + box.y2) / 2, box.base + box.height / 2);
        dx = to[0] - from[0]; dy = to[1] - from[1];
        const g = M.shelfGeometry(target), grid = M.shelfGridGeometry(target), cell = M.shelfSlotBounds(target, slot.slot), z = slot.level * g.step + 5.2;
        const x2 = Math.min(grid.x + grid.columns * grid.cellWidth, Math.max(cell.x2, box.x2));
        const y2 = Math.min(grid.y2, Math.max(cell.y2, box.y2));
        poly($('warehouse'), [project(cell.x1, cell.y1, z), project(x2, cell.y1, z), project(x2, y2, z), project(cell.x1, y2, z)], { class: 'snap-indicator', fill: M.canPlaceOnShelf(state, target.id, slot.level, slot.slot, item.id, item.boxSize, item.legacySize) ? '#58bf9d' : '#dc7770', opacity: '.55', 'pointer-events': 'none' });
      } else if (item.type === 'product' && item.style === 'boxes') {
        const targetFloor = floorBoxTarget(event, item);
        if (targetFloor) {
          const source = item.shelfId ? M.placedBoxGeometry(state, item) : M.floorBoxGeometry(item);
          const box = M.floorBoxGeometry({ ...item, shelfId: undefined, x: targetFloor.x, y: targetFloor.y });
          const from = project((source.x1 + source.x2) / 2, (source.y1 + source.y2) / 2, source.base + source.height / 2);
          const to = project((box.x1 + box.x2) / 2, (box.y1 + box.y2) / 2, .2 + box.height / 2);
          dx = to[0] - from[0]; dy = to[1] - from[1];
          const { x: fx, y: fy, width: fw, depth: fd } = targetFloor;
          poly($('warehouse'), [project(fx, fy, .3), project(fx + fw, fy, .3), project(fx + fw, fy + fd, .3), project(fx, fy + fd, .3)], { class: 'snap-indicator', fill: M.canPlaceBoxOnFloor(state, fx, fy, item.id, item.boxSize, item.legacySize) ? '#58bf9d' : '#dc7770', opacity: '.55', 'pointer-events': 'none' });
        }
      } else if (M.isPillar(item)) {
        const targetFloor = floorTarget(event, { width, depth });
        if (targetFloor) {
          const from = project(x + width / 2, y + depth / 2, 50), to = project(targetFloor.x + width / 2, targetFloor.y + depth / 2, 50);
          dx = to[0] - from[0]; dy = to[1] - from[1];
          const { x: fx, y: fy } = targetFloor;
          poly($('warehouse'), [project(fx, fy, .3), project(fx + width, fy, .3), project(fx + width, fy + depth, .3), project(fx, fy + depth, .3)], { class: 'snap-indicator', fill: M.canPlaceFine(state, fx, fy, item.id, width, depth) ? '#58bf9d' : '#dc7770', opacity: '.55', 'pointer-events': 'none' });
        }
      }
      group.setAttribute('transform', `translate(${dx} ${dy})`);
    });
    group.addEventListener('pointerup', async event => {
      if (!drag || gestureActive) return;
      event.stopPropagation();
      const current = svgPoint(event), dx = current.x - drag.start.x, dy = current.y - drag.start.y;
      if (drag.moved) {
        if (!canEdit()) { drag = null; select(); return; }
        if (state.objects.some(object => object.stackOn === item.id)) { drag = null; notify('ย้ายกล่องที่ซ้อนอยู่ด้านบนก่อน'); select(); return; }
        const targetShelf = shelfUnderPointer(group, item, event);
        const cx = (dx / 36 + dy / 18) / 2, cy = (dy / 18 - dx / 36) / 2;
        const [worldX, worldY] = viewMode === 'front' ? [dx / 60, 0] : viewMode === 'side' ? [0, dx / 60] : viewMode === 'top' ? [dx / 55, dy / 55] : [[cx, cy], [cy, -cx], [-cx, -cy], [-cy, cx]][viewRotation];
        const nextX = item.x + Math.round(worldX);
        const nextY = item.y + Math.round(worldY);
        if (item.type === 'product' && targetShelf) {
          const slot = shelfSlotAt(targetShelf, event, item);
          if (M.canPlaceOnShelf(state, targetShelf.id, slot.level, slot.slot, item.id, item.boxSize, item.legacySize)) { attachToShelf(item, targetShelf, slot.level, slot.slot); if (await save()) notify('วางกล่องบนชั้นวางแล้ว'); }
          else notify('ช่องนี้มีสินค้าอยู่แล้ว');
        } else if (item.type === 'product' && item.style === 'boxes') {
          const targetFloor = floorBoxTarget(event, item);
          if (!targetFloor || !M.canPlaceBoxOnFloor(state, targetFloor.x, targetFloor.y, item.id, item.boxSize, item.legacySize)) notify('วางกล่องไม่ได้: ตำแหน่งไม่ว่างหรืออยู่นอกพื้นที่ (ใช้มุม Isometric หรือด้านบน)');
          else {
            delete item.shelfId; delete item.level; delete item.slot; delete item.stackOn;
            item.x = targetFloor.x; item.y = targetFloor.y;
            if (await save()) notify('วางกล่องบนพื้นแล้ว');
          }
        } else if (M.isPillar(item)) {
          const targetFloor = floorTarget(event, { width, depth }) || (viewMode === 'front' || viewMode === 'side' ? { x: item.x + Math.round(worldX / M.shelfCellWidth) * M.shelfCellWidth, y: item.y + Math.round(worldY / M.shelfCellWidth) * M.shelfCellWidth } : null);
          if (!targetFloor || !M.canPlaceFine(state, targetFloor.x, targetFloor.y, item.id, width, depth)) notify('วางเสาไม่ได้: ตำแหน่งอยู่นอกพื้นที่หรือทับวัตถุอื่น');
          else { item.x = targetFloor.x; item.y = targetFloor.y; if (await save()) notify('ย้ายเสาแล้ว'); }
        } else if ((item.type === 'floor' ? M.canPlaceFloor : M.canPlace)(state, nextX, nextY, item.id, width, depth)) {
          delete item.shelfId; delete item.level; delete item.slot; delete item.stackOn;
          item.x = nextX; item.y = nextY;
          if (item.type === 'shelf') moveShelfContents(item);
          if (await save()) notify('ย้ายองค์ประกอบแล้ว');
        } else notify('วางไม่ได้: ตำแหน่งอยู่นอกพื้นที่หรือทับวัตถุอื่น');
      } else if (tool === 'product' && item.type === 'shelf') {
        drag = null; group.classList.remove('dragging'); addBoxToShelf(item); return;
      } else if (item.type === 'floor' && tool !== 'select') {
        drag = null; group.classList.remove('dragging');
        const cell = floorCellAt(event);
        if (cell) place(...cell); else notify('เพิ่มองค์ประกอบบนพื้นได้ในมุมมอง Isometric หรือด้านบน');
        return;
      }
      drag = null;
      select();
    });
    group.addEventListener('pointercancel', () => { drag = null; group.removeAttribute('transform'); group.classList.remove('dragging'); document.querySelectorAll('.snap-indicator').forEach(element => element.remove()); const overlay = $('location-highlight'); const body = group.querySelector('.locate-body'); if (overlay && body) overlay.prepend(body); if (overlay) overlay.style.visibility = ''; });
    group.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); select(); } });
    return group;
  }
  async function place(x, y) {
    if (page !== 'structure' && page !== 'placement') return;
    if (tool === 'select') {
      selectedId = null;
      render();
      return;
    }
    if (!canEdit()) return;
    const valid = tool === 'structure' ? M.canPlaceFine(state, x, y, undefined, M.shelfCellWidth, M.shelfCellWidth) : (tool === 'product' ? M.canPlaceBoxOnFloor : tool === 'floor' ? M.canPlaceFloor : M.canPlace)(state, x, y);
    if (!valid) { notify('ตำแหน่งนี้อยู่นอกพื้นที่หรือมีองค์ประกอบประเภทเดียวกันอยู่แล้ว'); return; }
    const config = M.styles[tool];
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const item = { id, type: tool, style: Object.keys(config.variants)[0], name: config.label, color: config.color, x, y, rotation: 0 };
    if (tool === 'shelf') {
      item.levelCount = 4;
      let n = 1;
      const codes = new Set(state.objects.filter(object => object.type === 'shelf').map(object => M.shelfCode(object).toLocaleLowerCase()));
      while (codes.has(`r-${String(n).padStart(3, '0')}`)) n++;
      item.code = `R-${String(n).padStart(3, '0')}`;
    }
    state.objects.push(item);
    selectedId = id;
    tool = 'select';
    if (await save()) { render(); notify('เพิ่มองค์ประกอบแล้ว'); }
  }
  function viewExtents() {
    const viewWidth = viewMode === 'front' ? state.width * 60 + 60 : viewMode === 'side' ? state.depth * 60 + 60 : viewMode === 'top' ? state.width * 55 + 60 : (state.width + state.depth) * 36 + 60;
    const baseHeight = viewMode === 'front' || viewMode === 'side' ? 200 : viewMode === 'top' ? state.depth * 55 + 60 : (state.width + state.depth) * 18 + 195;
    let top = 0;
    if (viewMode !== 'top') for (const shelf of state.objects.filter(item => item.type === 'shelf')) {
      const g = M.shelfGeometry(shelf);
      const height = Math.max(g.height, ...state.objects.filter(item => item.shelfId === shelf.id).map(item => {
        const box = M.placedBoxGeometry(state, item);
        return box.base + box.height;
      }));
      for (const x of [g.x1, g.x2]) for (const y of [g.y1, g.y2]) top = Math.min(top, project(x, y, height)[1] - 30);
    }
    return { viewWidth, viewHeight: baseHeight - top, top };
  }
  function boxViewGeometry(item) {
    return item.shelfId ? M.placedBoxGeometry(state, item) : { ...M.floorBoxGeometry(item), base: .2 };
  }
  function applyViewBox() {
    const { viewWidth, viewHeight, top } = viewExtents();
    let centerX = viewWidth / 2, centerY = top + viewHeight / 2;
    const item = state.objects.find(object => object.id === focusBoxId && M.isBox(object));
    if (item) {
      const box = boxViewGeometry(item);
      if (box) {
        const [x, y] = project((box.x1 + box.x2) / 2, (box.y1 + box.y2) / 2, box.base + box.height / 2);
        centerX += (x - centerX) * focusAmount;
        centerY += (y - centerY) * focusAmount;
      }
    }
    $('warehouse').setAttribute('viewBox', `${centerX - viewWidth / zoom / 2} ${centerY - viewHeight / zoom / 2} ${viewWidth / zoom} ${viewHeight / zoom}`);
  }
  function focusedZoom(item) {
    const box = boxViewGeometry(item);
    if (!box) return 2;
    const corners = [];
    for (const x of [box.x1, box.x2]) for (const y of [box.y1, box.y2]) for (const z of [box.base, box.base + box.height]) corners.push(project(x, y, z));
    const width = Math.max(...corners.map(point => point[0])) - Math.min(...corners.map(point => point[0]));
    const height = Math.max(...corners.map(point => point[1])) - Math.min(...corners.map(point => point[1]));
    const { viewWidth, viewHeight } = viewExtents(), viewport = $('warehouse').getBoundingClientRect();
    const scale = Math.min(viewport.width / viewWidth, viewport.height / viewHeight);
    if (!scale || !Number.isFinite(scale)) return 2;
    return Math.max(.6, Math.min(10, Math.max(2, 72 / (Math.max(width, height) * scale)), viewport.width * .55 / (width * scale || 1), viewport.height * .55 / (height * scale || 1)));
  }
  function drawShelfLabel(shelf, occupied, view, measure) {
    const { width, depth } = M.sizeOf(shelf);
    const height = viewMode === 'top' ? 0 : Math.max(M.shelfGeometry(shelf).height, ...state.objects.filter(item => item.shelfId === shelf.id).map(item => {
      const box = M.placedBoxGeometry(state, item);
      return box.base + box.height;
    }));
    const [x, y] = project(shelf.x + width / 2, viewMode === 'top' ? shelf.y : shelf.y + depth / 2, height);
    const label = `${M.shelfCode(shelf)} · ${shelf.name || 'ชั้นวางไม่มีชื่อ'}`;
    const characters = typeof Intl.Segmenter === 'function' ? Array.from(new Intl.Segmenter('th', { granularity: 'grapheme' }).segment(label), part => part.segment) : Array.from(label);
    let visible = label;
    while (characters.length && measure(visible) > 104) {
      characters.pop();
      visible = `${characters.join('')}…`;
    }
    const labelWidth = Math.max(46, measure(visible) + 12), labelHeight = 16, gap = 3;
    if (x < view.x || x > view.x + view.width || y < view.y || y > view.y + view.height || view.width < labelWidth || view.height < labelHeight) return null;
    const clampX = value => Math.max(view.x, Math.min(view.x + view.width - labelWidth, value));
    const clampY = value => Math.max(view.y, Math.min(view.y + view.height - labelHeight, value));
    const desiredX = clampX(x - labelWidth / 2), desiredY = clampY(y - labelHeight - 12);
    const candidatesX = [desiredX, view.x, view.x + view.width - labelWidth, ...occupied.flatMap(box => [box.x - labelWidth - gap, box.x + box.width + gap])].map(clampX).sort((a, b) => Math.abs(a - desiredX) - Math.abs(b - desiredX));
    const candidatesY = [desiredY, view.y, view.y + view.height - labelHeight, ...occupied.flatMap(box => [box.y - labelHeight - gap, box.y + box.height + gap])].map(clampY).sort((a, b) => Math.abs(a - desiredY) - Math.abs(b - desiredY));
    let best, bestDistance = Infinity;
    for (const cy of candidatesY) {
      const verticalDistance = (cy - desiredY) ** 2;
      if (verticalDistance >= bestDistance) break;
      const row = occupied.filter(box => cy < box.y + box.height + gap && box.y < cy + labelHeight + gap);
      for (const cx of candidatesX) {
        const distance = (cx - desiredX) ** 2 + verticalDistance;
        if (distance >= bestDistance) break;
        if (row.some(box => cx < box.x + box.width + gap && box.x < cx + labelWidth + gap)) continue;
        bestDistance = distance; best = { x: cx, y: cy, width: labelWidth, height: labelHeight };
        break;
      }
    }
    if (!best) return null;
    occupied.push(best);
    const group = svgElement('g', { class: 'shelf-label', 'data-shelf-id': shelf.id, tabindex: '0', role: 'button', 'aria-label': `ชั้นวาง ${label}` });
    const connector = svgElement('line', { x1: x, y1: y, x2: best.x + labelWidth / 2, y2: best.y + labelHeight, stroke: '#407b79', 'stroke-width': '.6', 'pointer-events': 'none' });
    group.append(svgElement('rect', { x: best.x, y: best.y, width: labelWidth, height: labelHeight, rx: 4 }));
    const text = svgElement('text', { x: best.x + labelWidth / 2, y: best.y + 11, 'text-anchor': 'middle' });
    text.textContent = visible;
    group.append(text);
    const activate = () => {
      if (page === 'placement' && tool === 'product') addBoxToShelf(shelf);
      else if (page === 'structure') { selectedId = shelf.id; tool = 'select'; render(); }
    };
    group.addEventListener('click', activate);
    group.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); } });
    group.addEventListener('pointerenter', event => showTooltip(shelf, event));
    group.addEventListener('pointermove', event => showTooltip(shelf, event));
    group.addEventListener('pointerleave', () => { $('product-tooltip').hidden = true; });
    group.addEventListener('focus', event => showTooltip(shelf, event));
    group.addEventListener('blur', () => { $('product-tooltip').hidden = true; });
    return { group, connector };
  }
  function drawShelfLabels() {
    const layer = $('shelf-labels');
    if (!layer) return;
    layer.replaceChildren();
    const view = $('warehouse').viewBox.baseVal, occupied = [];
    const connectors = svgElement('g'), labels = svgElement('g');
    layer.append(connectors, labels);
    const measurement = svgElement('g', { class: 'shelf-label', visibility: 'hidden', 'pointer-events': 'none' });
    const measurementText = svgElement('text');
    measurement.append(measurementText);
    layer.append(measurement);
    const measure = value => { measurementText.textContent = value; return measurementText.getComputedTextLength(); };
    for (const shelf of state.objects.filter(item => item.type === 'shelf')) {
      const label = drawShelfLabel(shelf, occupied, view, measure);
      if (label) {
        connectors.append(label.connector);
        labels.append(label.group);
      }
    }
    measurement.remove();
    if (page === 'home') layer.querySelectorAll('[tabindex]').forEach(element => { element.setAttribute('tabindex', '-1'); element.setAttribute('aria-hidden', 'true'); });
  }
  function draw() {
    const svg = $('warehouse');
    svg.replaceChildren();
    applyViewBox();
    const base = svgElement('g');
    svg.append(base);
    const rotated = viewMode === 'isometric' && viewRotation % 2;
    const cameraWidth = rotated ? state.depth : state.width, cameraDepth = rotated ? state.width : state.depth;
    poly(base, [cameraProject(0, cameraDepth), cameraProject(cameraWidth, cameraDepth), cameraProject(cameraWidth, cameraDepth, -10), cameraProject(0, cameraDepth, -10)], { fill: '#b7cfc0' });
    poly(base, [cameraProject(cameraWidth, 0), cameraProject(cameraWidth, cameraDepth), cameraProject(cameraWidth, cameraDepth, -10), cameraProject(cameraWidth, 0, -10)], { fill: '#a3c0ae' });
    for (let x = 0; x < state.width; x++) {
      for (let y = 0; y < state.depth; y++) {
        const tile = poly(base, [project(x, y), project(x + 1, y), project(x + 1, y + 1), project(x, y + 1)], { fill: (x + y) % 2 ? '#e5f0e8' : '#eaf3eb', stroke: '#c9ded0', 'stroke-width': 1, class: 'tile', tabindex: '0', role: 'button', 'aria-label': `ช่อง ${x + 1}, ${y + 1}` });
        tile.addEventListener('click', event => {
          const cell = (tool === 'product' || tool === 'structure') && (event.clientX || event.clientY) ? floorCellAt(event) : null;
          place(...(cell || [x, y]));
        });
        tile.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); place(x, y); } });
      }
    }
    if (viewMode === 'isometric' || viewMode === 'top') {
      for (let x = 1; x < state.width / M.shelfCellWidth; x++) if (x % 4) line(base, project(x * M.shelfCellWidth, 0, .01), project(x * M.shelfCellWidth, state.depth, .01), { stroke: '#c2d9cc', opacity: '.7', 'stroke-width': '.35', 'pointer-events': 'none' });
      for (let y = 1; y < state.depth / M.shelfCellWidth; y++) if (y % 4) line(base, project(0, y * M.shelfCellWidth, .01), project(state.width, y * M.shelfCellWidth, .01), { stroke: '#c2d9cc', opacity: '.7', 'stroke-width': '.35', 'pointer-events': 'none' });
    }
    const cameraOrder = item => {
      const { width, depth } = M.floorFootprint(item);
      if (viewMode === 'front') return item.y + depth;
      if (viewMode === 'side') return item.x + width;
      return Math.max(...[[item.x, item.y], [item.x + width, item.y], [item.x, item.y + depth], [item.x + width, item.y + depth]].map(p => cameraCoords(...p).reduce((a, b) => a + b)));
    };
    state.objects.filter(item => item.type === 'floor').forEach(item => svg.append(drawObject(item)));
    state.objects.filter(item => !item.shelfId && item.type !== 'floor').sort((a, b) => cameraOrder(a) - cameraOrder(b)).forEach(item => svg.append(drawObject(item)));
    drawLocatedBox(svg);
    svg.append(svgElement('g', { id: 'shelf-labels' }));
    drawShelfLabels();
    updateLocationCard();
    if (page === 'home') svg.querySelectorAll('[tabindex]').forEach(element => { element.setAttribute('tabindex', '-1'); element.setAttribute('aria-hidden', 'true'); });
  }
  function render() {
    const item = state.objects.find(object => object.id === selectedId);
    if (!item) selectedId = null;
    if (located && located.boxId !== selectedId) located = null;
    $('canvas-title').firstChild.textContent = `${state.name || 'โกดังไม่มีชื่อ'} `;
    $('canvas-subtitle').textContent = `มุมมอง ${document.querySelector(`[data-view="${viewMode}"]`).textContent} · ${state.width} × ${state.depth} ช่อง`;
    $('canvas-size').textContent = `${state.width} × ${state.depth} ช่อง`;
    $('object-count').textContent = state.objects.length;
    $('warehouse-name').value = state.name;
    $('grid-width').value = state.width;
    $('grid-depth').value = state.depth;
    $('warehouse-properties').hidden = Boolean(item) || page !== 'structure';
    $('object-properties').hidden = !item;
    $('product-tooltip').hidden = true;
    $('properties-title').textContent = item ? 'แก้ไของค์ประกอบ' : page === 'placement' ? 'จัดวางกล่องสินค้า' : 'ตั้งค่าโกดัง';
    $('properties-description').textContent = item ? 'ปรับแต่งองค์ประกอบที่เลือกบนผัง' : page === 'placement' ? 'เลือกกล่องบนผังเพื่อจัดการสินค้า' : 'ปรับแต่งพื้นที่ให้เหมาะกับการใช้งานของคุณ';
    $('canvas-hint').textContent = page === 'home' ? 'ภาพโกดังแบบอ่านอย่างเดียว · ซูมและหมุนมุมมองได้' : tool === 'select' ? '↖  คลิกเพื่อแก้ไข · ลากเพื่อย้าย' : tool === 'product' ? '＋  คลิกพื้นหรือชั้นวางเพื่อเพิ่มสินค้า' : `＋  คลิกช่องว่างเพื่อวาง${M.styles[tool].label}`;
    document.querySelectorAll('.tool').forEach(button => { button.classList.toggle('active', button.dataset.tool === tool); button.setAttribute('aria-pressed', String(button.dataset.tool === tool)); });
    if (item) {
      $('object-type').textContent = M.styles[item.type].label;
      $('object-icon').textContent = { floor: '▦', shelf: '▤', product: '▣', structure: '▥' }[item.type];
      $('object-name').value = item.name;
      $('shelf-details').hidden = item.type !== 'shelf';
      $('shelf-code').value = item.type === 'shelf' ? M.shelfCode(item) : '';
      $('shelf-level-count').value = item.type === 'shelf' ? M.shelfPlacementLevels(item) : '';
      $('object-color').value = item.color;
      $('object-x').value = item.x + 1;
      $('object-y').value = item.y + 1;
      const footprint = M.floorFootprint(item);
      const finePosition = M.isFloorBox(item) || M.isPillar(item);
      $('object-x').max = finePosition ? state.width + 1 - footprint.width : state.width;
      $('object-y').max = finePosition ? state.depth + 1 - footprint.depth : state.depth;
      $('object-x').step = $('object-y').step = finePosition ? String(M.shelfCellWidth) : '1';
      $('object-width').value = M.sizeOf(item).width;
      $('object-depth').value = M.sizeOf(item).depth;
      $('object-width').min = $('object-depth').min = M.isPillar(item) ? String(M.shelfCellWidth) : '1';
      $('object-width').step = $('object-depth').step = M.isPillar(item) ? String(M.shelfCellWidth) : '1';
      $('object-width').max = $('object-depth').max = item.type === 'floor' ? '12' : '3';
      $('object-size-note').textContent = M.isPillar(item) ? 'ขนาด 0.25–3 ช่อง เพิ่มครั้งละ 0.25 ช่อง' : item.type === 'floor' ? 'ขนาดไม่เกินกริดโกดัง พื้นแต่ละส่วนต้องไม่ทับกัน' : 'ขนาด 1–3 ช่องต่อด้าน ต้องไม่ทับวัตถุอื่น';
      $('rotate-btn').hidden = item.type === 'floor';
      $('object-style').replaceChildren(...Object.entries(M.styles[item.type].variants).map(([value, label]) => {
        const option = document.createElement('option');
        option.value = value; option.textContent = label;
        return option;
      }));
      $('object-style').value = item.style;
      $('object-style').disabled = Boolean(item.shelfId);
      $('floor-position').hidden = Boolean(item.shelfId);
      $('floor-size').hidden = Boolean(item.shelfId) || M.isFloorBox(item);
      $('product-details').hidden = item.type !== 'product';
      $('box-contents').hidden = !M.isBox(item);
      if (M.isBox(item)) renderBoxContents(item);
      if (item.type === 'product') {
        $('product-sku').value = item.sku || '';
        $('product-quantity').value = item.quantity ?? 0;
        $('product-notes').value = item.notes || '';
        $('box-size').value = item.boxSize || 'medium';
        const shelves = state.objects.filter(object => object.type === 'shelf');
        const floorOption = document.createElement('option');
        floorOption.value = ''; floorOption.textContent = 'บนพื้นโกดัง';
        $('product-shelf').replaceChildren(floorOption, ...shelves.map(shelf => {
          const option = document.createElement('option');
          option.value = shelf.id; option.textContent = `${M.shelfCode(shelf)} · ${shelf.name || 'ชั้นวางไม่มีชื่อ'}`;
          return option;
        }));
        $('product-shelf').value = item.shelfId || '';
        updateLevelOptions(item.shelfId, item.level ?? 0);
        updateSlotOptions(item.shelfId, item.slot ?? 0);
        updateSupportOptions(item.stackOn || '');
      }
    }
    draw();
    if (page === 'home') renderDashboard();
    renderStructureItems();
    renderCatalog();
    renderReceiving();
    if (online) {
      if (!canEdit()) document.querySelectorAll('#warehouse-properties input, #warehouse-properties button, #object-properties input, #object-properties select, #object-properties textarea, #object-properties button').forEach(control => {
        if (!control.closest('#box-contents') && control.id !== 'deselect-btn') control.disabled = true;
      });
      $('box-assign-controls').hidden = !canEdit();
      $('catalog-new').hidden = !canEdit();
      $('receive-cost-field').hidden = !canSeeCost();
      $('receive-cost').required = canSeeCost();
    }
  }
  function selected() { return state.objects.find(item => item.id === selectedId); }
  function renderBoxContents(box) {
    const list = $('box-contents-list'), catalog = state.catalog || [], ids = box.productIds || [];
    list.replaceChildren();
    if (!ids.length) {
      const empty = document.createElement('p'); empty.className = 'catalog-empty'; empty.textContent = 'ยังไม่มีสินค้าในกล่อง'; list.append(empty);
    }
    for (const id of ids) {
      const product = catalog.find(entry => entry.id === id);
      const row = document.createElement('div'); row.className = 'box-content-row';
      const quantity = M.boxQuantity(box, id);
      const name = document.createElement('span'); name.textContent = `${product.name} · ${quantity === null ? 'รอนับจำนวน' : `${quantity} ชิ้น`}`;
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'box-remove'; remove.textContent = 'นำออก'; remove.setAttribute('aria-label', `นำ ${product.name} ออกจากกล่อง`);
      const transfer = catalogButton('ย้าย', () => { form.hidden = !form.hidden; if (!form.hidden) destination.focus(); }, `ย้าย ${product.name} ไปกล่องอื่น`);
      remove.addEventListener('click', async () => {
        if (M.boxQuantity(box, id) !== 0) { notify('นับจำนวนและนำสินค้าออกจนเหลือ 0 ก่อนยกเลิกการเชื่อม'); return; }
        const objects = state.objects.map(item => item.id === box.id ? { ...item, productIds: item.productIds.filter(value => value !== id), stock: (item.stock || []).filter(entry => entry.productId !== id) } : item);
        if (await commitState({ ...state, objects }, 'assignment', { boxId: box.id, productId: id, mode: 'remove' })) notify('นำสินค้าออกจากกล่องแล้ว');
      });
      row.append(productArt(product, 'box-product-art'), name, transfer); if (canEdit()) row.append(remove); list.append(row);
      const form = document.createElement('form'); form.className = 'transfer-form'; form.hidden = true; form.dataset.productId = id;
      const source = document.createElement('p'); source.className = 'stock-hint'; source.textContent = `ต้นทาง: ${locationDescription(box)} · ${quantity === null ? 'รอนับจำนวน' : `คงเหลือ ${quantity} ชิ้น`}`;
      const destinationLabel = document.createElement('label'); destinationLabel.textContent = 'กล่องปลายทาง';
      const destination = document.createElement('select'); destination.required = true; destination.setAttribute('aria-label', `กล่องปลายทาง ${product.name}`);
      const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = 'เลือกกล่องปลายทาง';
      destination.append(placeholder, ...state.objects.filter(item => M.isBox(item) && item.id !== box.id).map(item => {
        const option = document.createElement('option'); option.value = item.id;
        const balance = (item.productIds || []).includes(id) ? M.boxQuantity(item, id) : 0;
        option.textContent = `${locationDescription(item)} · ${balance === null ? 'รอนับจำนวน' : `คงเหลือ ${balance} ชิ้น`}`;
        return option;
      }));
      const quantityLabel = document.createElement('label'); quantityLabel.textContent = 'จำนวนที่ย้าย';
      const amount = document.createElement('input'); amount.type = 'number'; amount.min = '1'; amount.max = '999999999'; amount.step = '1'; amount.required = true; amount.setAttribute('aria-label', `จำนวนที่ย้าย ${product.name}`);
      const submit = document.createElement('button'); submit.type = 'submit'; submit.className = 'button button-subtle'; submit.textContent = 'ตรวจสอบและยืนยันการย้าย';
      destinationLabel.append(destination); quantityLabel.append(amount); form.append(source, destinationLabel, quantityLabel, submit);
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const target = state.objects.find(item => item.id === destination.value && M.isBox(item));
        if (!target || !amount.value) { notify('เลือกกล่องปลายทางและระบุจำนวน'); return; }
        const value = Number(amount.value), targetLocation = locationDescription(target);
        const result = M.recordMovement(state, { type: 'transfer', boxId: box.id, destinationBoxId: target.id, productId: id, quantity: value, unitCents: 0, notes: '', photo: '', id: newId(), timestamp: new Date().toISOString(), location: locationDescription(box), destinationLocation: targetLocation });
        if (result.error) { notify(result.error); return; }
        if (!window.confirm(`ย้าย ${product.name} จำนวน ${value} ชิ้น\nจาก: ${locationDescription(box)}\nไป: ${targetLocation}\nยืนยันการย้ายสินค้าหรือไม่?`)) return;
        if (await commitState(result.state, 'transfer', { boxId: box.id, destinationBoxId: target.id, productId: id, quantity: value })) notify('ย้ายสินค้าและบันทึกยอดทั้งสองกล่องแล้ว');
      });
      list.append(form);
      if (quantity === null && canCount()) {
        const controls = document.createElement('div'); controls.className = 'stock-control';
        const input = document.createElement('input'); input.type = 'number'; input.min = '0'; input.max = '999999999'; input.step = '1'; input.placeholder = 'จำนวนที่นับ'; input.setAttribute('aria-label', `จำนวนเริ่มต้น ${product.name}`);
        const button = catalogButton('บันทึกยอดนับ', () => {
          if (input.value === '') { notify('ระบุจำนวนที่นับได้ รวมถึง 0 หากไม่มีสินค้า'); return; }
          recordStock('count', box.id, id, Number(input.value), 0, '', '');
        });
        controls.append(input, button); list.append(controls);
      }
    }
    const available = M.searchCatalog(state, $('box-product-search').value).filter(product => !ids.includes(product.id));
    const options = available.map(product => {
      const option = document.createElement('option'); option.value = product.id; option.textContent = `${product.icon} ${product.name}${product.sku ? ` · ${product.sku}` : ''}`; return option;
    });
    if (!options.length) {
      const option = document.createElement('option'); option.value = ''; option.textContent = !catalog.length ? 'ยังไม่มีสินค้าในแค็ตตาล็อก' : $('box-product-search').value ? 'ไม่พบสินค้าที่เพิ่มได้' : 'เพิ่มสินค้าครบแล้ว'; options.push(option);
    }
    $('box-catalog-product').replaceChildren(...options);
    $('box-catalog-product').disabled = $('box-add-product').disabled = !available.length;
  }
  function locationDescription(box) {
    const name = `${box.name || 'กล่องไม่มีชื่อ'} · รหัส ${box.sku || box.id}`;
    if (box.shelfId) {
      const shelf = state.objects.find(item => item.id === box.shelfId);
      return `${name} · ${M.shelfCode(shelf)} ${shelf.name} · ชั้น ${box.level + 1} · แถว ${box.slot % M.maxGridRows + 1} ช่อง ${Math.floor(box.slot / M.maxGridRows) + 1}`;
    }
    const area = state.objects.find(item => item.type === 'floor' && box.x >= item.x && box.y >= item.y && box.x < item.x + M.sizeOf(item).width && box.y < item.y + M.sizeOf(item).depth);
    return `${name} · ${area ? area.name : 'พื้นโกดัง'} · กว้าง ${box.x + 1}, ลึก ${box.y + 1}`;
  }
  function drawLocatedBox(svg) {
    if (!located || selectedId !== located.boxId) return;
    const item = state.objects.find(object => object.id === located.boxId && M.isBox(object));
    if (!item) return;
    const box = boxViewGeometry(item);
    if (!box) return;
    const overlay = svgElement('g', { id: 'location-highlight', 'pointer-events': 'none', 'aria-hidden': 'true' });
    const elapsed = Math.max(0, performance.now() - located.startedAt);
    const body = svgElement('g', { class: `locate-body${elapsed >= 3000 ? ' idle' : ''}`, 'pointer-events': 'none' });
    const [pivotX, pivotY] = project((box.x1 + box.x2) / 2, (box.y1 + box.y2) / 2, box.base);
    body.style.transformOrigin = `${pivotX}px ${pivotY}px`;
    body.style.animationDelay = `-${elapsed}ms`;
    cuboid(body, box.x1, box.y1, box.x2, box.y2, box.base, box.height, item.color);
    overlay.append(body);
    const corners = [];
    for (const x of [box.x1, box.x2]) for (const y of [box.y1, box.y2]) for (const z of [box.base, box.base + box.height]) corners.push(project(x, y, z));
    const hull = outlineHull(corners);
    const halo = poly(overlay, hull, { class: `locate-halo${elapsed >= 3000 ? ' idle' : ''}` });
    halo.style.animationDelay = `-${elapsed}ms`;
    poly(overlay, hull, { class: 'locate-outline' });
    svg.append(overlay);
  }
  function updateLocationCard() {
    const box = located && selectedId === located.boxId && state.objects.find(item => item.id === located.boxId && M.isBox(item));
    $('location-card').hidden = !box;
    if (!box) return;
    const product = (state.catalog || []).find(item => item.id === located.productId && (box.productIds || []).includes(item.id));
    const quantity = product ? M.boxQuantity(box, product.id) : null;
    $('location-card-product').textContent = product ? `${product.icon} ${product.name} · ${quantity === null ? 'รอนับจำนวน' : `${quantity} ชิ้น`}` : 'ตำแหน่งกล่องสินค้า';
    $('location-card-details').textContent = locationDescription(box);
  }
  function selectLocation(box, product) {
    selectedId = box.id; located = { boxId: box.id, productId: product.id, startedAt: performance.now() };
    focusBoxId = box.id; autoFocusZoom = true;
    tool = 'select'; setZoom(focusedZoom(box), 1); render();
    $('canvas-area').scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
    const element = [...$('warehouse').querySelectorAll('[data-id]')].find(node => node.dataset.id === box.id);
    if (element) element.focus({ preventScroll: true });
    $('product-tooltip').hidden = true;
  }
  function catalogButton(text, handler, label = text) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'catalog-action'; button.textContent = text; button.setAttribute('aria-label', label); button.addEventListener('click', handler);
    return button;
  }
  function productArt(product, className = 'catalog-art') {
    const art = document.createElement('div'); art.className = className;
    const fallback = () => {
      const icon = document.createElement('span'); icon.textContent = product.icon; icon.setAttribute('aria-hidden', 'true');
      art.replaceChildren(icon);
    };
    if (product.image && M.validImage(product.image)) {
      const image = document.createElement('img'); image.alt = `รูป ${product.name}`;
      image.addEventListener('error', fallback, { once: true });
      image.src = product.image; art.append(image);
    } else fallback();
    return art;
  }
  function locationPreview(box, context) {
    const preview = document.createElement('span'); preview.className = 'location-preview';
    preview.setAttribute('aria-hidden', 'true');
    const geometry = boxViewGeometry(box);
    if (!geometry) return preview;
    const camera = { coords: (x, y) => [x, y], project: (x, y, z = 0) => isometricProject(x, y, z, state.depth) };
    const corners = [];
    for (const x of [geometry.x1, geometry.x2]) for (const y of [geometry.y1, geometry.y2]) for (const z of [geometry.base, geometry.base + geometry.height]) corners.push(camera.project(x, y, z));
    const xs = corners.map(point => point[0]), ys = corners.map(point => point[1]);
    const centerX = (Math.min(...xs) + Math.max(...xs)) / 2, centerY = (Math.min(...ys) + Math.max(...ys)) / 2;
    const width = Math.max(90, (Math.max(...xs) - Math.min(...xs)) * 2.5, (Math.max(...ys) - Math.min(...ys)) * 2.5 / .7), height = width * .7;
    const scene = svgElement('svg', { viewBox: `${centerX - width / 2} ${centerY - height / 2} ${width} ${height}` });
    const cx = (geometry.x1 + geometry.x2) / 2, cy = (geometry.y1 + geometry.y2) / 2;
    for (let x = Math.max(0, Math.floor(cx) - 2); x < Math.min(state.width, Math.ceil(cx) + 2); x++) {
      for (let y = Math.max(0, Math.floor(cy) - 2); y < Math.min(state.depth, Math.ceil(cy) + 2); y++) {
        poly(scene, [camera.project(x, y), camera.project(x + 1, y), camera.project(x + 1, y + 1), camera.project(x, y + 1)], { fill: (x + y) % 2 ? '#e5f0e8' : '#eaf3eb', stroke: '#c9ded0', 'stroke-width': 1 });
      }
    }
    const near = item => Math.abs(item.x + M.sizeOf(item).width / 2 - cx) < 2.5 && Math.abs(item.y + M.sizeOf(item).depth / 2 - cy) < 2.5;
    for (const area of context.areas.filter(near).slice(0, 4)) {
      const { width: w, depth: d } = M.sizeOf(area);
      cuboid(scene, area.x, area.y, area.x + w, area.y + d, -2, 2.2, area.color, false, camera);
    }
    const shelves = context.shelves.filter(item => item.id === box.shelfId || near(item)).sort((a, b) => Number(b.id === box.shelfId) - Number(a.id === box.shelfId)).slice(0, 4);
    for (const shelf of shelves) {
      const g = M.shelfGeometry(shelf);
      const posts = [[g.x1, g.y1], [g.x1, g.y2 - .08], [g.x2 - .08, g.y1], [g.x2 - .08, g.y2 - .08]];
      for (const [x, y] of posts) cuboid(scene, x, y, x + .08, y + .08, 0, g.height, shelf.color, false, camera);
      for (let level = 0; level <= g.levels; level++) cuboid(scene, g.x1, g.y1, g.x2, g.y2, level * g.step, 5, shelf.color, false, camera);
    }
    const neighbors = context.boxes.filter(item => {
      if (item.id === box.id || (item.shelfId && !shelves.some(shelf => shelf.id === item.shelfId))) return false;
      const g = boxViewGeometry(item);
      return g && Math.abs((g.x1 + g.x2) / 2 - cx) < 2.5 && Math.abs((g.y1 + g.y2) / 2 - cy) < 2.5;
    }).slice(0, 12);
    for (const item of neighbors) {
      const g = boxViewGeometry(item);
      if (g) cuboid(scene, g.x1, g.y1, g.x2, g.y2, g.base, g.height, item.color, false, camera);
    }
    cuboid(scene, geometry.x1, geometry.y1, geometry.x2, geometry.y2, geometry.base, geometry.height, box.color, false, camera);
    poly(scene, outlineHull(corners), { class: 'location-preview-target' });
    const caption = document.createElement('span'); caption.textContent = 'ภาพย่อ Isometric';
    preview.append(scene, caption);
    return preview;
  }
  function renderStructureItems() {
    $('structure-items').hidden = page !== 'structure';
    const list = $('structure-items-list');
    const items = state.objects.filter(item => item.type !== 'product');
    list.replaceChildren();
    for (const item of items) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'structure-item';
      button.setAttribute('aria-pressed', String(item.id === selectedId));
      const name = document.createElement('strong'); name.textContent = item.type === 'shelf' ? `${M.shelfCode(item)} · ${item.name}` : item.name || M.styles[item.type].label;
      const meta = document.createElement('span'); meta.textContent = `${M.styles[item.type].label} · ${M.sizeOf(item).width} × ${M.sizeOf(item).depth}`;
      button.append(name, meta);
      button.addEventListener('click', () => {
        selectedId = item.id; tool = 'select'; render();
        if (window.matchMedia('(max-width: 850px)').matches) $('object-properties').scrollIntoView({ behavior: 'smooth', block: 'start' });
        $('object-name').focus({ preventScroll: true });
      });
      list.append(button);
    }
    if (!items.length) { const empty = document.createElement('p'); empty.className = 'field-note'; empty.textContent = 'ยังไม่มีองค์ประกอบ'; list.append(empty); }
  }
  function manageBoxProduct(box, product) {
    setPage('placement');
    selectedId = box.id;
    $('box-product-search').value = '';
    render();
    if (!(box.productIds || []).includes(product.id)) $('box-catalog-product').value = product.id;
    $('box-contents').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    const target = (box.productIds || []).includes(product.id) ? $('box-contents') : $('box-catalog-product');
    if (target === $('box-contents')) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
  }
  function renderCatalog() {
    const results = $('catalog-results'), products = catalogScanBarcode === null
      ? M.searchCatalog(state, $('catalog-search').value)
      : matchingBarcodes(state.catalog || [], catalogScanBarcode);
    previewObserver?.disconnect();
    const previewContext = {
      shelves: state.objects.filter(item => item.type === 'shelf'),
      areas: state.objects.filter(item => item.type === 'floor'),
      boxes: state.objects.filter(item => M.isBox(item))
    };
    const pendingPreviews = new Map();
    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
      if (previewObserver !== observer) return;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const box = pendingPreviews.get(entry.target);
        if (box && entry.target.isConnected) entry.target.replaceWith(locationPreview(box, previewContext));
        pendingPreviews.delete(entry.target);
        observer.unobserve(entry.target);
      }
    }, { rootMargin: '200px' }) : null;
    previewObserver = observer;
    function previewFor(box) {
      if (!observer) return locationPreview(box, previewContext);
      const placeholder = document.createElement('span');
      placeholder.className = 'location-preview location-preview-loading';
      placeholder.setAttribute('aria-hidden', 'true');
      pendingPreviews.set(placeholder, box);
      observer.observe(placeholder);
      return placeholder;
    }
    results.replaceChildren();
    $('catalog-result-count').textContent = `พบ ${products.length} รายการ`;
    if (!products.length) {
      const empty = document.createElement('p'); empty.className = 'catalog-empty';
      empty.textContent = (state.catalog || []).length ? 'ไม่พบสินค้าที่ตรงกับคำค้นหา' : 'ยังไม่มีสินค้า เพิ่มสินค้าเพื่อเชื่อมกับกล่องในโกดัง';
      results.append(empty); return;
    }
    for (const product of products) {
      const card = document.createElement('article'); card.className = 'catalog-card';
      const art = productArt(product);
      const content = document.createElement('div');
      const name = document.createElement('h3'); name.textContent = product.name;
      const meta = document.createElement('div'); meta.className = 'catalog-meta';
      meta.textContent = `SKU: ${product.sku || '—'} · บาร์โค้ด: ${product.barcode || '—'}${canSeeCost() ? ` · ต้นทุน ฿${(product.costCents / 100).toFixed(2)}` : ''} · ราคาขาย ฿${(product.priceCents / 100).toFixed(2)}`;
      content.append(name, meta);
      if (product.details) { const details = document.createElement('div'); details.className = 'catalog-meta'; details.textContent = product.details; content.append(details); }
      if (product.tags.length) { const tags = document.createElement('div'); tags.className = 'catalog-tags'; tags.textContent = product.tags.map(tag => `#${tag}`).join('  '); content.append(tags); }
      const actions = document.createElement('div'); actions.className = 'catalog-actions';
      if (canEdit()) actions.append(catalogButton('แก้ไข', () => editCatalogProduct(product), `แก้ไข ${product.name}`), catalogButton('ลบ', () => deleteCatalogProduct(product), `ลบ ${product.name}`));
      content.append(actions);
      const locations = M.productLocations(state, product.id);
      const label = document.createElement('div'); label.className = 'catalog-location-label'; label.textContent = locations.length ? `ตำแหน่งสินค้า (${locations.length} กล่อง)` : 'ยังไม่ได้เชื่อมกับกล่อง';
      content.append(label);
      if (locations.length) {
        const list = document.createElement('div'); list.className = 'catalog-locations';
        for (const box of locations) {
          const quantity = M.boxQuantity(box, product.id);
          const button = catalogButton(`⌖ ${locationDescription(box)} · ${quantity === null ? 'รอนับจำนวน' : `${quantity} ชิ้น`}`, () => selectLocation(box, product));
          button.className = 'location-button';
          const description = document.createElement('span'); description.textContent = button.textContent;
          button.replaceChildren(description, previewFor(box));
          list.append(button);
          const transactions = document.createElement('div'); transactions.className = 'catalog-actions';
          transactions.append(catalogButton('จัดการสินค้าในกล่อง', () => manageBoxProduct(box, product), `จัดการ ${product.name} ใน ${box.name}`));
          for (const [type, text] of [['purchase', 'ซื้อ / รับเข้า'], ['sale', 'ขาย'], ['issue', 'เบิกออก']]) transactions.append(catalogButton(text, () => openMovement(type, box, product)));
          list.append(transactions);
        }
        content.append(list);
      }
      const boxes = state.objects.filter(item => M.isBox(item) && !item.productIds?.includes(product.id));
      if (boxes.length && canEdit()) {
        const assign = document.createElement('div'); assign.className = 'catalog-assign';
        const select = document.createElement('select'); select.setAttribute('aria-label', `เลือกกล่องเพื่อเพิ่ม ${product.name}`);
        boxes.forEach(box => { const option = document.createElement('option'); option.value = box.id; option.textContent = locationDescription(box); select.append(option); });
        const button = catalogButton('เลือกและเพิ่ม', () => {
          const box = state.objects.find(item => item.id === select.value && M.isBox(item));
          if (!box) { notify('ไม่พบกล่องที่เลือก'); return; }
          manageBoxProduct(box, product);
        });
        assign.append(select, button); content.append(assign);
      }
      card.append(art, content); results.append(card);
    }
  }
  function editCatalogProduct(product) {
    catalogFormVersion++;
    catalogEditingId = product?.id || null; catalogImageRemoved = false;
    $('catalog-form').hidden = false;
    $('catalog-form-title').textContent = product ? 'แก้ไขสินค้า' : 'เพิ่มสินค้า';
    $('catalog-name').value = product?.name || '';
    $('catalog-sku').value = product?.sku || '';
    $('catalog-barcode').value = product?.barcode || '';
    $('catalog-details').value = product?.details || '';
    $('catalog-cost').value = ((product?.costCents ?? 0) / 100).toFixed(2);
    $('catalog-price').value = ((product?.priceCents ?? 0) / 100).toFixed(2);
    $('catalog-tags').value = (product?.tags || []).join(', ');
    $('catalog-icon').value = product?.icon || M.catalogIcons[0];
    $('catalog-image').value = '';
    clearPreparedImage('catalog-image');
    $('catalog-image-current').hidden = !product?.image;
    $('catalog-name').focus();
  }
  async function deleteCatalogProduct(product) {
    const locations = M.productLocations(state, product.id);
    if (locations.length) { notify(`สินค้านี้อยู่ใน ${locations.length} กล่อง กรุณานำออกจากทุกกล่องก่อนลบ`); return; }
    if (!window.confirm(`ลบสินค้า “${product.name}” จากแค็ตตาล็อกหรือไม่?`)) return;
    if (await commitState({ ...state, catalog: state.catalog.filter(item => item.id !== product.id) }, 'catalog', { removeId: product.id })) {
      if (catalogEditingId === product.id) { catalogFormVersion++; catalogEditingId = null; $('catalog-form').hidden = true; }
      notify('ลบสินค้าแล้ว');
    }
  }
  function updateLevelOptions(shelfId, selectedLevel = 0) {
    const shelf = state.objects.find(item => item.id === shelfId && item.type === 'shelf');
    const levels = shelf ? M.shelfPlacementLevels(shelf) : 0;
    $('product-level').replaceChildren(...Array.from({ length: levels }, (_, level) => {
      const option = document.createElement('option');
      option.value = String(level); option.textContent = level === levels - 1 ? `ชั้น ${level + 1} (บนสุด)` : `ชั้น ${level + 1}`;
      return option;
    }));
    $('product-level').disabled = !shelf;
    if (levels) $('product-level').value = String(Math.min(selectedLevel, levels - 1));
  }
  function updateSupportOptions(selectedSupport = '') {
    const shelfId = $('product-shelf').value, level = Number($('product-level').value);
    const floor = document.createElement('option');
    floor.value = ''; floor.textContent = 'พื้นชั้นวาง';
    const products = state.objects.filter(item => item.shelfId === shelfId && item.level === level && item.id !== selectedId);
    $('product-support').replaceChildren(floor, ...products.map(item => {
      const option = document.createElement('option');
      option.value = item.id; option.textContent = item.name || 'กล่องไม่มีชื่อ';
      return option;
    }));
    $('product-support').disabled = !shelfId;
    $('product-support').value = products.some(item => item.id === selectedSupport) ? selectedSupport : '';
  }
  function updateSlotOptions(shelfId, selectedSlot = 0) {
    const shelf = state.objects.find(item => item.id === shelfId && item.type === 'shelf');
    const slots = shelf ? M.shelfSlots(shelf) : [];
    $('product-slot').replaceChildren(...slots.map(slot => {
      const option = document.createElement('option');
      option.value = String(slot); option.textContent = `แถว ${slot % M.maxGridRows + 1} · ช่อง ${Math.floor(slot / M.maxGridRows) + 1}`;
      return option;
    }));
    $('product-slot').disabled = !shelf;
    if (slots.length) $('product-slot').value = String(slots.includes(selectedSlot) ? selectedSlot : slots[0]);
  }
  if (online) {
    document.querySelector('main').inert = true;
    $('reset-btn').disabled = true;
    $('save-status').textContent = 'กำลังโหลดข้อมูลร้านค้า…';
    document.querySelector('main .prototype-note').textContent = 'กำลังโหลดข้อมูลที่ได้รับสิทธิจากเซิร์ฟเวอร์ โดยไม่ใช้ข้อมูลเดโมในเครื่อง';
    try { await loadRemote(); }
    catch (error) {
      requiresReload = true;
      document.querySelector('main').hidden = true;
      recoveryText.textContent = error instanceof ApiError && error.status === 401
        ? 'ยังไม่ได้เข้าสู่ระบบ หรือ session หมดอายุ กรุณาเข้าสู่ระบบผ่านหน้าบัญชี'
        : error instanceof ApiError && error.status === 403
          ? 'ไม่สามารถเปิดโกดังนี้ได้ กรุณาตรวจสอบสิทธิหรือ session ในหน้าบัญชี'
          : 'ไม่สามารถติดต่อบริการโกดังได้ กรุณาลองใหม่หรือตรวจสอบสถานะบริการ';
      recovery.hidden = false;
      return;
    }
    $('reset-btn').hidden = !canEdit();
    $('reset-btn').disabled = !canEdit();
  } else {
    state = load();
    document.querySelector('main').hidden = false;
    $('reset-btn').disabled = false;
  }
  $('catalog-icon').replaceChildren(...M.catalogIcons.map(icon => {
    const option = document.createElement('option'); option.value = icon; option.textContent = icon; return option;
  }));
  $('catalog-new').addEventListener('click', () => editCatalogProduct(null));
  $('catalog-cancel').addEventListener('click', () => { catalogFormVersion++; clearPreparedImage('catalog-image'); $('catalog-form').hidden = true; catalogEditingId = null; });
  $('catalog-form').addEventListener('input', () => { catalogFormVersion++; });
  $('catalog-form').addEventListener('change', () => { catalogFormVersion++; });
  $('catalog-search').addEventListener('input', () => {
    catalogScanBarcode = null;
    if (page === 'search') {
      scanImageRequest++; stopCamera(); $('scan-image').value = '';
      $('scan-status').textContent = 'สแกนบาร์โค้ดหรือเลือกรูปรหัสเพื่อค้นหา';
    }
    renderCatalog();
  });
  $('box-product-search').addEventListener('input', () => { const box = selected(); if (box && M.isBox(box)) renderBoxContents(box); });
  $('catalog-image-remove').addEventListener('click', () => {
    catalogFormVersion++; catalogImageRemoved = true; $('catalog-image').value = ''; clearPreparedImage('catalog-image'); $('catalog-image-current').hidden = true;
  });
  const priceInCents = value => {
    if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(value)) return null;
    const [whole, fraction = ''] = value.split('.');
    return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  };
  class ImagePreparationError extends Error {}
  async function readCatalogImage(file) {
    if (!file.size) throw new ImagePreparationError('ไฟล์รูปว่างเปล่า กรุณาเลือกรูปใหม่');
    const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const png = bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value);
    const jpeg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    const webp = bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
    const heif = bytes.length >= 12 && String.fromCharCode(...bytes.slice(4, 8)) === 'ftyp'
      && ['heic', 'heix', 'hevc', 'hevx', 'heis', 'hevm', 'mif1', 'msf1'].includes(String.fromCharCode(...bytes.slice(8, 12)));
    const type = png ? 'image/png' : jpeg ? 'image/jpeg' : webp ? 'image/webp' : heif ? 'image/heif' : '';
    if (!type || (file.type && !(file.type === type || heif && ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'].includes(file.type)))) {
      throw new ImagePreparationError('เลือกรูป PNG, JPEG, WebP หรือ HEIC/HEIF ที่อุปกรณ์รองรับ');
    }
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new ImagePreparationError('เปิดรูปไม่ได้ ไฟล์อาจเสียหรืออุปกรณ์ไม่รองรับชนิดนี้'));
        image.src = url;
      });
      if (!image.naturalWidth || !image.naturalHeight) throw new ImagePreparationError('ไม่สามารถอ่านขนาดรูปได้ กรุณาเลือกรูปใหม่');
      let blob = file.type === type ? file : new Blob([file], { type });
      if (heif || file.size > 200 * 1024 || Math.max(image.naturalWidth, image.naturalHeight) > 1280) {
        const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
        if (!context) throw new ImagePreparationError('อุปกรณ์ไม่สามารถปรับขนาดรูปได้ กรุณาเลือกรูปอื่น');
        let scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
        let outputType = 'image/webp';
        blob = null;
        for (let attempt = 0; attempt < 6 && !blob; attempt++) {
          canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
          if (outputType === 'image/jpeg') { context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); }
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          for (const quality of [0.86, 0.72, 0.58, 0.46]) {
            let candidate = await new Promise(resolve => canvas.toBlob(resolve, outputType, quality));
            if (!candidate) throw new ImagePreparationError('อุปกรณ์ไม่สามารถย่อรูปได้ กรุณาเลือกรูปอื่น');
            if (candidate.type !== outputType && outputType === 'image/webp') {
              outputType = 'image/jpeg';
              context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
              context.drawImage(image, 0, 0, canvas.width, canvas.height);
              candidate = await new Promise(resolve => canvas.toBlob(resolve, outputType, quality));
            }
            if (!candidate || candidate.type !== outputType) throw new ImagePreparationError('เบราว์เซอร์ไม่รองรับการบันทึกรูป กรุณาเลือกรูปอื่น');
            if (candidate.size <= 200 * 1024) { blob = candidate; break; }
          }
          scale *= 0.75;
        }
        canvas.width = canvas.height = 0;
        if (!blob) throw new ImagePreparationError('ไม่สามารถย่อรูปให้มีขนาดที่บันทึกได้ กรุณาเลือกรูปอื่น');
      }
      return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reader.onabort = () => reject(new ImagePreparationError('ไม่สามารถอ่านไฟล์รูปภาพได้ กรุณาเลือกรูปใหม่'));
        reader.readAsDataURL(blob);
      });
    } finally { URL.revokeObjectURL(url); }
  }
  const preparedImages = new Map();
  function clearPreparedImage(id) {
    preparedImages.delete(id);
    $(id + '-status').textContent = '';
    $(id + '-preview').hidden = true;
    $(id + '-preview').removeAttribute('src');
  }
  for (const id of ['catalog-image', 'receive-photo']) {
    $(id).addEventListener('change', () => {
      clearPreparedImage(id);
      const file = $(id).files[0];
      if (!file) return;
      const selection = { file, result: readCatalogImage(file).then(data => ({ data }), error => ({
        error: error instanceof ImagePreparationError ? error : new Error('ปรับรูปไม่ได้ ไฟล์อาจเสียหรืออุปกรณ์มีหน่วยความจำไม่พอ กรุณาเลือกรูปอื่น', { cause: error })
      })) };
      preparedImages.set(id, selection);
      $(id + '-status').textContent = 'กำลังปรับขนาดรูป…';
      selection.result.then(result => {
        if (preparedImages.get(id) !== selection) return;
        if (result.error) {
          $(id + '-status').textContent = result.error.message || 'ปรับรูปไม่ได้ อุปกรณ์อาจมีหน่วยความจำไม่พอ กรุณาเลือกรูปอื่น';
          return;
        }
        $(id + '-preview').src = result.data;
        $(id + '-preview').hidden = false;
        $(id + '-status').textContent = 'รูปพร้อมบันทึกแล้ว';
      });
    });
  }
  async function preparedImage(id, file) {
    const selection = preparedImages.get(id);
    if (!selection || selection.file !== file) throw new Error('กรุณาเลือกรูปใหม่ก่อนบันทึก');
    const result = await selection.result;
    if (result.error) throw result.error;
    return result.data;
  }
  $('catalog-form').addEventListener('submit', async event => {
    event.preventDefault();
    const name = $('catalog-name').value.trim(), costCents = priceInCents($('catalog-cost').value), priceCents = priceInCents($('catalog-price').value);
    const tags = $('catalog-tags').value.split(',').map(tag => tag.trim()).filter(Boolean);
    if (!name || costCents === null || priceCents === null) { notify('ระบุชื่อและราคาที่ไม่ติดลบ โดยใช้ทศนิยมไม่เกิน 2 ตำแหน่ง'); return; }
    if (tags.length > 12 || tags.some(tag => tag.length > 40) || new Set(tags.map(tag => tag.toLocaleLowerCase())).size !== tags.length) { notify('แท็กต้องไม่ซ้ำกัน ยาวไม่เกิน 40 ตัวอักษร และมีไม่เกิน 12 แท็ก'); return; }
    const editingId = catalogEditingId, formVersion = catalogFormVersion;
    const sku = $('catalog-sku').value.trim(), barcode = $('catalog-barcode').value.trim(), details = $('catalog-details').value.trim(), icon = $('catalog-icon').value;
    const existing = (state.catalog || []).find(product => product.id === editingId);
    if (editingId && !existing) { notify('ไม่พบสินค้าที่กำลังแก้ไข'); return; }
    if (barcode && (state.catalog || []).some(product => product.id !== editingId && product.barcode === barcode)) { notify('บาร์โค้ดนี้มีอยู่ในแค็ตตาล็อกแล้ว'); return; }
    let image = catalogImageRemoved ? '' : existing?.image || '';
    const file = $('catalog-image').files[0];
    $('catalog-save').disabled = true;
    try {
      if (file) image = await preparedImage('catalog-image', file);
      if (catalogFormVersion !== formVersion || catalogEditingId !== editingId || (editingId && !(state.catalog || []).some(product => product.id === editingId))) { notify('ข้อมูลที่กำลังแก้ไขเปลี่ยนไป กรุณาลองบันทึกอีกครั้ง'); return; }
      let id = editingId;
      if (!id) {
        do { id = `${Date.now()}-${Math.random().toString(36).slice(2)}`; } while ((state.catalog || []).some(product => product.id === id));
      }
      const product = { id, name, sku, barcode, details, costCents, priceCents, tags, icon, image };
      if (!M.validCatalogProduct(product)) { notify('ข้อมูลสินค้าไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง'); return; }
      const catalog = editingId ? state.catalog.map(item => item.id === editingId ? product : item) : [...(state.catalog || []), product];
      const submitted = editingId ? product : { ...product, id: undefined };
      if (await commitState({ ...state, catalog }, 'catalog', { product: submitted })) {
        clearPreparedImage('catalog-image'); $('catalog-form').hidden = true; catalogEditingId = null; notify(editingId ? 'แก้ไขสินค้าแล้ว' : 'เพิ่มสินค้าแล้ว');
      }
    } catch (error) {
      notify(error.message || 'ไม่สามารถอ่านรูปภาพได้ กรุณาเลือกไฟล์รูปที่ถูกต้อง');
    } finally { $('catalog-save').disabled = false; }
  });
  $('box-add-product').addEventListener('click', async () => {
    const box = selected(), id = $('box-catalog-product').value;
    if (!box || !M.isBox(box) || !(state.catalog || []).some(product => product.id === id) || (box.productIds || []).includes(id)) { notify('ไม่สามารถเพิ่มสินค้านี้ลงกล่องได้'); return; }
    const objects = state.objects.map(item => item.id === box.id ? { ...item, productIds: [...(item.productIds || []), id], stock: [...(item.stock || []), { productId: id, quantity: 0 }] } : item);
    if (await commitState({ ...state, objects }, 'assignment', { boxId: box.id, productId: id, mode: 'add' })) notify('เพิ่มสินค้าลงกล่องแล้ว');
  });
  const movementNames = { count: 'ยอดนับเริ่มต้น', purchase: 'ซื้อ / รับเข้า', sale: 'ขาย', issue: 'เบิกออก', transfer: 'ย้ายระหว่างกล่อง' };
  const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  async function recordStock(type, boxId, productId, quantity, unitCents, notes, photo, sourceState = state) {
    const box = sourceState.objects.find(item => item.id === boxId);
    if (!box || !M.isBox(box)) { notify('ไม่พบกล่องเป้าหมาย'); return false; }
    if (online) {
      if (!await commitState(state, type, { boxId, productId, quantity, unitCents, notes, photo })) return false;
    } else {
      const result = M.recordMovement(sourceState, { type, boxId, productId, quantity, unitCents, notes, photo, id: newId(), timestamp: new Date().toISOString(), location: locationDescription(box) });
      if (result.error) { notify(result.error); return false; }
      if (!await commitState(result.state)) return false;
    }
    notify('บันทึกรายการและยอดสินค้าแล้ว');
    return true;
  }
  function openMovement(type, box, product) {
    movementTarget = { type, boxId: box.id, productId: product.id };
    $('movement-title').textContent = movementNames[type];
    $('movement-target').textContent = `${product.name} · ${locationDescription(box)} · คงเหลือ ${M.boxQuantity(box, product.id) === null ? 'รอนับจำนวน' : M.boxQuantity(box, product.id)}`;
    $('movement-quantity').value = '';
    const showPrice = type !== 'purchase' || canSeeCost();
    $('movement-price-field').hidden = !showPrice;
    $('movement-price').required = showPrice;
    $('movement-price').value = showPrice ? ((type === 'purchase' ? product.costCents : type === 'sale' ? product.priceCents : 0) / 100).toFixed(2) : '';
    $('movement-notes').value = '';
    $('movement-form').hidden = false;
    $('movement-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('movement-quantity').focus({ preventScroll: true });
  }
  $('movement-cancel').addEventListener('click', () => { movementTarget = null; $('movement-form').hidden = true; });
  let movementSaving = false;
  $('movement-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (movementSaving) return;
    const cents = priceInCents($('movement-price').value), quantity = Number($('movement-quantity').value);
    if (!movementTarget || (cents === null && !(movementTarget.type === 'purchase' && !canSeeCost())) || !$('movement-quantity').value) { notify('ระบุจำนวนและราคาที่ถูกต้อง'); return; }
    movementSaving = true;
    try {
      if (await recordStock(movementTarget.type, movementTarget.boxId, movementTarget.productId, quantity, cents ?? undefined, $('movement-notes').value.trim(), '')) {
        movementTarget = null; $('movement-form').hidden = true;
      }
    } finally { movementSaving = false; }
  });
  function renderReceiving() {
    const boxSelect = $('receive-box'), previousBox = boxSelect.value;
    const product = (state.catalog || []).find(item => item.id === selectedReceiveProductId);
    const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = 'เลือกกล่องเป้าหมาย';
    const boxes = state.objects.filter(M.isBox).filter(box => {
      if (receiveMode !== 'existing' || !product) return true;
      return !(box.productIds || []).includes(product.id) || M.boxQuantity(box, product.id) !== null;
    }).map(box => {
      const option = document.createElement('option'); option.value = box.id; option.textContent = locationDescription(box); return option;
    });
    boxSelect.replaceChildren(placeholder, ...boxes);
    boxSelect.value = boxes.some(option => option.value === previousBox) ? previousBox : '';
    $('receive-box-status').textContent = product && !boxes.length
      ? 'ทุกกล่องที่เชื่อมสินค้านี้ยังไม่ทราบยอด กรุณาให้ผู้มีสิทธินับยอดเริ่มต้นก่อน'
      : !boxes.length ? 'ยังไม่มีกล่องสินค้าในโกดัง กรุณาให้ผู้มีสิทธิจัดวางกล่องก่อนรับสินค้า'
      : product && !M.productLocations(state, product.id).length
        ? 'สินค้านี้ยังไม่มีตำแหน่งในโกดัง เลือกกล่องเพื่อรับเข้าและเชื่อมสินค้าได้'
        : '';
    $('receive-new-mode').disabled = !canEdit();
    $('receive-new-permission-note').hidden = canEdit();
    $('receive-existing-mode').setAttribute('aria-pressed', String(receiveMode === 'existing'));
    $('receive-new-mode').setAttribute('aria-pressed', String(receiveMode === 'new'));
    $('receive-existing-fields').hidden = receiveMode !== 'existing';
    $('receive-new-fields').hidden = receiveMode !== 'new';
    $('receive-barcode-label').textContent = receiveMode === 'existing'
      ? 'ค้นหาสินค้าเดิมด้วยชื่อ, SKU หรือบาร์โค้ด'
      : 'บาร์โค้ดสินค้าใหม่ *';
    $('receive-barcode').placeholder = receiveMode === 'existing' ? 'ค้นหาหรือพิมพ์บาร์โค้ด' : 'พิมพ์หรือสแกนบาร์โค้ดใหม่';
    $('receive-barcode').required = receiveMode === 'new';
    $('receive-product').required = receiveMode === 'existing';
    $('receive-name').required = receiveMode === 'new' && canEdit();
    $('receive-sale-price').required = receiveMode === 'new' && canEdit();
    updateReceiveProducts();
    const history = $('movement-history'); history.replaceChildren();
    if (!(state.movements || []).length) { const empty = document.createElement('p'); empty.className = 'catalog-empty'; empty.textContent = 'ยังไม่มีรายการเคลื่อนไหว'; history.append(empty); }
    for (const entry of [...(state.movements || [])].reverse()) {
      const row = document.createElement('div'); row.className = 'stock-line';
      const title = document.createElement('strong'); title.textContent = `${movementNames[entry.type]} · ${entry.productName} · ${entry.quantity} ชิ้น`;
      const details = document.createElement('div');
      details.textContent = entry.type === 'transfer'
        ? `${new Date(entry.timestamp).toLocaleString('th-TH')} · จาก ${entry.location} (${entry.before} → ${entry.after}) · ไป ${entry.destinationLocation} (${entry.destinationBefore} → ${entry.destinationAfter})`
        : `${new Date(entry.timestamp).toLocaleString('th-TH')} · ${entry.location} · ${entry.before === null ? 'รอนับ' : entry.before} → ${entry.after}${entry.unitCents === undefined ? '' : ` · ฿${(entry.unitCents / 100).toFixed(2)}/ชิ้น`}`;
      row.append(title, details);
      if (entry.notes) { const notes = document.createElement('div'); notes.textContent = entry.notes; row.append(notes); }
      if (entry.photo) { const image = document.createElement('img'); image.src = entry.photo; image.alt = `รูปประกอบ ${entry.productName}`; row.append(image); }
      history.append(row);
    }
  }
  let receiveMode = 'existing', selectedReceiveProductId = '';
  function normalizedBarcode(value) { return value.trim().toLocaleLowerCase(); }
  function matchingBarcodes(catalog, barcode) {
    const normalized = normalizedBarcode(barcode);
    return normalized ? catalog.filter(item => normalizedBarcode(item.barcode || '') === normalized) : [];
  }
  function updateReceiveProducts() {
    const query = $('receive-barcode').value.trim(), catalog = state.catalog || [];
    const matches = query ? M.searchCatalog(state, query) : catalog;
    const barcode = normalizedBarcode(query);
    const exact = matchingBarcodes(catalog, barcode);
    if (receiveMode === 'existing') {
      if (exact.length === 1) selectedReceiveProductId = exact[0].id;
      else if (exact.length > 1 || !matches.some(item => item.id === selectedReceiveProductId)) selectedReceiveProductId = '';
      const select = $('receive-product'), placeholder = document.createElement('option');
      placeholder.value = ''; placeholder.textContent = matches.length ? 'เลือกสินค้าเดิมจากรายการ' : 'ไม่พบสินค้าในแค็ตตาล็อก';
      const options = matches.slice(0, 100);
      for (const item of exact) if (!options.some(option => option.id === item.id)) options.push(item);
      select.replaceChildren(placeholder, ...options.map(item => {
        const option = document.createElement('option'); option.value = item.id;
        option.textContent = `${item.name} · SKU ${item.sku || '—'} · บาร์โค้ด ${item.barcode || '—'}`;
        return option;
      }));
      select.value = options.some(item => item.id === selectedReceiveProductId) ? selectedReceiveProductId : '';
      const product = catalog.find(item => item.id === select.value);
      selectedReceiveProductId = product?.id || '';
      const summary = $('receive-product-summary');
      summary.hidden = !product;
      summary.textContent = product ? `${product.icon} ${product.name} · SKU ${product.sku || '—'} · บาร์โค้ด ${product.barcode || '—'} · รับเข้าได้แม้ยังไม่มีตำแหน่งหรือยอดเป็นศูนย์` : '';
      $('receive-existing-status').textContent = exact.length > 1
        ? `พบบาร์โค้ดซ้ำ ${exact.length} รายการในข้อมูลเดิม กรุณาเลือกสินค้าที่ถูกต้องจากรายการ`
        : product ? 'ยืนยันสินค้าเดิมแล้ว · การรับเข้าจะเพิ่มยอดในกล่องที่เลือก'
          : matches.length ? `พบ ${matches.length} รายการ${matches.length > 100 ? ' · แสดง 100 รายการแรก กรุณาค้นหาให้แคบลง' : ''} · เลือกสินค้าที่ต้องการรับเข้า`
            : query ? 'ไม่พบสินค้าเดิม · หากต้องการสร้างสินค้า ให้เลือก “รับสินค้าใหม่” (เฉพาะผู้มีสิทธิ)' : 'ค้นหาด้วยชื่อ, SKU หรือบาร์โค้ด แล้วเลือกสินค้าเดิม';
      if (product && canSeeCost()) $('receive-cost').value = (product.costCents / 100).toFixed(2);
    } else {
      $('receive-match').textContent = exact.length
        ? `พบบาร์โค้ดนี้ในสินค้าเดิม ${exact.length} รายการ กรุณาเลือก “รับสินค้าเดิม” เพื่อป้องกันการสร้างซ้ำ`
        : query ? 'ไม่พบบาร์โค้ดซ้ำ · กรอกข้อมูลสินค้าใหม่และรับเข้าได้' : 'ระบุบาร์โค้ดเพื่อตรวจสอบสินค้าซ้ำ';
    }
  }
  function setReceiveMode(mode) {
    if (mode === 'new' && !canEdit()) return;
    receiveMode = mode;
    selectedReceiveProductId = '';
    receivingVersion++;
    renderReceiving();
    $('receive-barcode').focus();
  }
  $('receive-existing-mode').addEventListener('click', () => setReceiveMode('existing'));
  $('receive-new-mode').addEventListener('click', () => setReceiveMode('new'));
  $('receive-product').addEventListener('change', () => {
    selectedReceiveProductId = $('receive-product').value;
    renderReceiving();
  });
  function matchBarcode() {
    updateReceiveProducts();
    renderReceiving();
  }
  let receivingVersion = 0;
  $('receive-barcode').addEventListener('input', matchBarcode);
  $('receiving-form').addEventListener('input', () => { receivingVersion++; });
  $('receiving-form').addEventListener('change', () => { receivingVersion++; });
  $('receiving-form').addEventListener('submit', async event => {
    event.preventDefault();
    const barcode = $('receive-barcode').value.trim(), boxId = $('receive-box').value, quantity = Number($('receive-quantity').value);
    const cost = canSeeCost() ? priceInCents($('receive-cost').value) : undefined, sale = priceInCents($('receive-sale-price').value), notes = $('receive-notes').value.trim();
    const productName = $('receive-name').value.trim(), sku = $('receive-sku').value.trim(), details = $('receive-details').value.trim();
    const version = receivingVersion, file = $('receive-photo').files[0];
    if (!boxId || !$('receive-quantity').value || !Number.isSafeInteger(quantity) || quantity <= 0 || (canSeeCost() && cost === null)) { notify('เลือกกล่อง ระบุจำนวนเต็มบวก และตรวจสอบต้นทุน'); return; }
    let product = receiveMode === 'existing'
      ? (state.catalog || []).find(item => item.id === selectedReceiveProductId)
      : (state.catalog || []).find(item => normalizedBarcode(item.barcode || '') === normalizedBarcode(barcode));
    if (receiveMode === 'existing' && !product) { notify('เลือกสินค้าเดิมจากแค็ตตาล็อกก่อนบันทึก'); return; }
    if (receiveMode === 'new' && !canEdit()) { notify('สิทธิ์ของคุณไม่สามารถสร้างสินค้าใหม่ได้'); return; }
    if (receiveMode === 'new' && !barcode) { notify('ระบุบาร์โค้ดสินค้าใหม่'); return; }
    if (receiveMode === 'new' && product) { notify('บาร์โค้ดนี้มีอยู่แล้ว กรุณาเลือกโหมดรับสินค้าเดิม'); return; }
    if (receiveMode === 'new' && (!productName || sale === null)) { notify('ระบุชื่อและราคาขายสำหรับสินค้าใหม่'); return; }
    $('receive-save').disabled = true;
    try {
      const photo = file ? await preparedImage('receive-photo', file) : '';
      if (version !== receivingVersion || page !== 'receiving') { notify('ข้อมูลการรับเปลี่ยนไป กรุณาบันทึกอีกครั้ง'); return; }
      product = receiveMode === 'existing'
        ? (state.catalog || []).find(item => item.id === selectedReceiveProductId)
        : (state.catalog || []).find(item => normalizedBarcode(item.barcode || '') === normalizedBarcode(barcode));
      let next = state;
      if (receiveMode === 'new') {
        product = { id: newId(), name: productName, sku, barcode, details, costCents: cost, priceCents: sale, tags: [], icon: M.catalogIcons[0], image: '' };
        if (!M.validCatalogProduct(product)) { notify('ข้อมูลสินค้าใหม่ไม่ถูกต้อง'); return; }
        next = { ...state, catalog: [...(state.catalog || []), product] };
      }
      const saved = receiveMode === 'new'
        ? online
          ? await commitState(next, 'receive_new', { product: { ...product, id: undefined }, boxId, quantity, unitCents: cost, notes, photo })
          : await recordStock('purchase', boxId, product.id, quantity, cost, notes, photo, next)
        : await recordStock('purchase', boxId, product.id, quantity, canSeeCost() ? cost ?? undefined : undefined, notes, photo);
      if (saved) {
        if (receiveMode === 'new' && online) notify('สร้างสินค้าใหม่และบันทึกรับเข้าแล้ว');
        $('receiving-form').reset(); clearPreparedImage('receive-photo'); selectedReceiveProductId = ''; receivingVersion++; matchBarcode(); renderReceiving();
      }
    } catch (error) { notify(error.message || 'ไม่สามารถอ่านรูปภาพได้'); }
    finally { $('receive-save').disabled = false; }
  });
  function stopCamera() {
    cameraRequest++;
    if (scanFrame !== null) clearTimeout(scanFrame);
    scanFrame = null;
    if (cameraStream) cameraStream.getTracks().forEach(track => track.stop());
    cameraStream = null; $('scan-video').srcObject = null; $('scan-video').hidden = true;
    $('scan-preview').hidden = true; $('scan-zoom-controls').hidden = true; $('scan-zoom').disabled = false;
    $('scan-start').hidden = false; $('scan-stop').hidden = true;
  }
  let decoderLoad;
  function loadDecoder() {
    if (window.ZXing?.BrowserMultiFormatReader) return Promise.resolve(window.ZXing);
    if (!decoderLoad) decoderLoad = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'zxing.min.js';
      script.onload = () => {
        if (window.ZXing?.BrowserMultiFormatReader) resolve(window.ZXing);
        else { decoderLoad = null; script.remove(); reject(new Error('ไม่สามารถโหลดตัวอ่านบาร์โค้ดได้')); }
      };
      script.onerror = () => { decoderLoad = null; script.remove(); reject(new Error('ไม่สามารถโหลดตัวอ่านบาร์โค้ดได้')); };
      document.head.append(script);
    });
    return decoderLoad;
  }
  async function barcodeReader() {
    if ('BarcodeDetector' in window) {
      try {
        const detector = new BarcodeDetector();
        return { detect: source => detector.detect(source) };
      } catch (error) {
        if (error.name !== 'NotSupportedError') throw error;
      }
    }
    const ZXing = await loadDecoder();
    const reader = new ZXing.BrowserMultiFormatReader();
    return {
      async detect(source) {
        try { return [{ rawValue: reader.decode(source).getText() }]; }
        catch (error) {
          if (error instanceof ZXing.NotFoundException || error instanceof ZXing.ChecksumException || error instanceof ZXing.FormatException) return [];
          throw error;
        }
      }
    };
  }
  function setScannedBarcode(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 80) {
      $('scan-status').textContent = 'บาร์โค้ดไม่ถูกต้องหรือยาวเกิน 80 ตัวอักษร กรุณาตรวจสอบและพิมพ์เอง';
      return;
    }
    if (page === 'search') {
      $('catalog-search').value = value;
      catalogScanBarcode = normalizedBarcode(value);
      renderCatalog();
      const count = matchingBarcodes(state.catalog || [], catalogScanBarcode).length;
      $('scan-status').textContent = count
        ? `อ่านบาร์โค้ดแล้ว: ${value} · พบ ${count} รายการ`
        : `อ่านบาร์โค้ดแล้ว: ${value} · ไม่พบสินค้าในแค็ตตาล็อก`;
    } else {
      $('receive-barcode').value = value;
      $('receive-barcode').dispatchEvent(new Event('input', { bubbles: true }));
      $('scan-status').textContent = `อ่านบาร์โค้ดแล้ว: ${$('receive-barcode').value}`;
    }
  }
  function showCameraZoom(track) {
    if (typeof track.getCapabilities !== 'function' || typeof track.applyConstraints !== 'function') return;
    let capabilities, current;
    try { capabilities = track.getCapabilities(); current = track.getSettings?.().zoom; }
    catch (error) {
      $('scan-status').textContent = 'ตรวจสอบการซูมไม่ได้ ลองขยับกล้องเข้าใกล้บาร์โค้ด';
      return;
    }
    const zoom = capabilities.zoom;
    if (!zoom || !Number.isFinite(zoom.min) || !Number.isFinite(zoom.max) || zoom.max <= zoom.min) return;
    const input = $('scan-zoom');
    input.min = zoom.min; input.max = zoom.max;
    input.step = Number.isFinite(zoom.step) && zoom.step > 0 ? zoom.step : 'any';
    input.value = Number.isFinite(current) ? current : zoom.min;
    $('scan-zoom-value').textContent = Number.isFinite(current) ? `${current.toFixed(1)}×` : '';
    $('scan-zoom-controls').hidden = false;
  }
  $('scan-zoom').addEventListener('change', async event => {
    const track = cameraStream?.getVideoTracks()[0], request = cameraRequest;
    if (!track) return;
    const input = event.currentTarget, zoom = Number(input.value);
    input.disabled = true;
    try {
      await track.applyConstraints({ advanced: [{ zoom }] });
      if (request !== cameraRequest) return;
      const actual = track.getSettings?.().zoom;
      if (!Number.isFinite(actual)) {
        $('scan-zoom-value').textContent = '';
        $('scan-status').textContent = 'ยืนยันระดับซูมไม่ได้ ลองขยับกล้องเข้าใกล้บาร์โค้ด';
      } else {
        input.value = actual;
        $('scan-zoom-value').textContent = `${actual.toFixed(1)}×`;
      }
    } catch (error) {
      if (request === cameraRequest) $('scan-status').textContent = 'ซูมกล้องไม่ได้ ลองขยับกล้องเข้าใกล้บาร์โค้ด';
    } finally { if (request === cameraRequest) input.disabled = false; }
  });
  $('scan-start').addEventListener('click', async () => {
    scanImageRequest++; $('scan-image').value = '';
    if (window.isSecureContext === false) { $('scan-status').textContent = 'กล้องต้องใช้หน้า HTTPS ที่เชื่อถือได้ หากเปิดผ่านตัวอย่างให้เปิดหน้า HTTPS โดยตรง หรือพิมพ์บาร์โค้ด'; return; }
    if (!navigator.mediaDevices?.getUserMedia) { $('scan-status').textContent = 'เบราว์เซอร์นี้ไม่สามารถเปิดกล้องได้ กรุณาใช้ Safari ผ่าน HTTPS หรือพิมพ์บาร์โค้ด'; return; }
    stopCamera(); const request = cameraRequest, scanPage = page;
    $('scan-start').hidden = true; $('scan-stop').hidden = false;
    $('scan-status').textContent = 'กำลังขอสิทธิ์ใช้กล้อง';
    try {
      const streamPromise = navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      const readerPromise = barcodeReader().then(reader => ({ reader }), error => ({ error }));
      const stream = await streamPromise;
      if (request !== cameraRequest || page !== scanPage || document.hidden) { stream.getTracks().forEach(track => track.stop()); return; }
      cameraStream = stream; $('scan-video').srcObject = stream; $('scan-video').hidden = false; $('scan-preview').hidden = false;
      await $('scan-video').play();
      if (request !== cameraRequest) return;
      $('scan-status').textContent = 'กำลังเตรียมตัวอ่านบาร์โค้ด';
      const result = await readerPromise;
      if (request !== cameraRequest) return;
      if (result.error) throw result.error;
      const detector = result.reader;
      $('scan-status').textContent = 'ให้บาร์โค้ดอยู่ในกรอบและรอภาพชัด หากเบลอให้ขยับออกเล็กน้อย';
      const track = stream.getVideoTracks()[0];
      if (track) showCameraZoom(track);
      const scan = async () => {
        if (request !== cameraRequest || !cameraStream) return;
        try {
          const video = $('scan-video');
          const codes = video.readyState >= 2 && video.videoWidth ? await detector.detect(video) : [];
          if (request !== cameraRequest) return;
          const code = codes.find(item => item.rawValue)?.rawValue;
          if (code) { stopCamera(); setScannedBarcode(code); return; }
          scanFrame = setTimeout(scan, 100);
        } catch (error) {
          if (request !== cameraRequest) return;
          stopCamera(); $('scan-status').textContent = 'อ่านบาร์โค้ดจากกล้องไม่ได้ กรุณาพิมพ์หรือเลือกรูปรหัส';
        }
      };
      scanFrame = setTimeout(scan, 0);
    } catch (error) {
      if (request !== cameraRequest) return;
      stopCamera();
      $('scan-status').textContent = error.name === 'NotAllowedError' || error.name === 'SecurityError'
        ? 'ไม่ได้รับสิทธิ์ใช้กล้อง กรุณาอนุญาตกล้องใน Safari และการตั้งค่าอุปกรณ์ หากเปิดในตัวอย่างให้ลองเปิดหน้า HTTPS โดยตรง'
        : error.name === 'NotFoundError' || error.name === 'OverconstrainedError'
          ? 'ไม่พบกล้องที่ใช้ได้ กรุณาตรวจสอบอุปกรณ์หรือพิมพ์บาร์โค้ด'
          : error.message === 'ไม่สามารถโหลดตัวอ่านบาร์โค้ดได้'
            ? 'ไม่สามารถโหลดตัวอ่านบาร์โค้ดได้ กรุณาตรวจสอบการเชื่อมต่อหรือพิมพ์บาร์โค้ด'
            : 'เปิดกล้องหรืออ่านภาพไม่ได้ กรุณาตรวจสอบอุปกรณ์หรือพิมพ์บาร์โค้ด';
    }
  });
  $('scan-stop').addEventListener('click', () => { stopCamera(); $('scan-status').textContent = 'หยุดกล้องแล้ว'; });
  $('scan-image-button').addEventListener('click', () => $('scan-image').click());
  $('scan-image').addEventListener('click', () => { scanPickerRequest = scanImageRequest; scanPickerPage = page; });
  $('scan-image').addEventListener('change', async event => {
    const file = event.target.files[0]; if (!file) return;
    if (!['search', 'receiving'].includes(page) || (scanPickerRequest !== null && (scanPickerRequest !== scanImageRequest || scanPickerPage !== page))) {
      scanPickerRequest = null; event.target.value = ''; return;
    }
    scanPickerRequest = null;
    stopCamera(); const request = ++scanImageRequest, scanPage = page;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) { $('scan-status').textContent = 'เลือกรูป PNG, JPEG หรือ WebP ขนาดไม่เกิน 5 MB'; event.target.value = ''; return; }
    $('scan-status').textContent = 'กำลังอ่านบาร์โค้ดจากรูป';
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; image.src = url; });
      const codes = await (await barcodeReader()).detect(image);
      if (request !== scanImageRequest || page !== scanPage) return;
      const code = codes.find(item => item.rawValue)?.rawValue;
      if (code) setScannedBarcode(code); else $('scan-status').textContent = 'ไม่พบบาร์โค้ดในรูป กรุณาลองใหม่หรือพิมพ์เอง';
    } catch (error) {
      if (request === scanImageRequest && page === scanPage) $('scan-status').textContent = 'อ่านรูปรหัสไม่ได้ กรุณาลองใหม่หรือพิมพ์เอง';
    } finally { URL.revokeObjectURL(url); if (request === scanImageRequest) event.target.value = ''; }
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden && ['search', 'receiving'].includes(page)) { stopCamera(); $('scan-status').textContent = 'หยุดกล้องเมื่อออกจากหน้า'; } });
  function renderDashboard() {
    $('dashboard-cogs-card').hidden = !canSeeCost();
    $('dashboard-profit-card').hidden = !canSeeCost();
    $('dashboard-edit').disabled = !canEdit();
    $('dashboard-edit-note').hidden = canEdit();
    if (!dashboard) {
      $('dashboard-stock').textContent = $('dashboard-sold').textContent = $('dashboard-revenue').textContent = '—';
      $('dashboard-stock-note').textContent = 'ไม่สามารถแสดงยอดได้';
      $('dashboard-cogs').textContent = $('dashboard-profit').textContent = '—';
      $('dashboard-cogs-note').textContent = $('dashboard-profit-note').textContent = 'ไม่สามารถแสดงยอดได้';
      return;
    }
    const number = value => new Intl.NumberFormat('th-TH').format(BigInt(value));
    const money = value => {
      const cents = BigInt(value), absolute = cents < 0n ? -cents : cents;
      return `${cents < 0n ? '−' : ''}฿${number(absolute / 100n)}.${String(absolute % 100n).padStart(2, '0')}`;
    };
    $('dashboard-stock').textContent = `${number(dashboard.stock.knownQuantity)} ชิ้น`;
    const incomplete = [];
    if (dashboard.stock.unknownLocations) incomplete.push(`${dashboard.stock.unknownLocations} ตำแหน่งไม่ทราบยอด`);
    if (dashboard.stock.legacyBoxes) incomplete.push(`${dashboard.stock.legacyBoxes} กล่องมียอดเดิมที่ไม่ได้แยกรายสินค้า`);
    $('dashboard-stock-note').textContent = incomplete.length ? `ยอดที่ทราบเท่านั้น · ${incomplete.join(' · ')}` : 'ยอดสินค้าที่เชื่อมกับกล่อง';
    $('dashboard-sold').textContent = `${number(dashboard.recordedSales.quantity)} ชิ้น`;
    $('dashboard-revenue').textContent = money(dashboard.recordedSales.revenueCents);
    if (dashboard.financial && canSeeCost()) {
      const financial = dashboard.financial;
      if (financial.cogsCents === null || financial.profitCents === null) {
        $('dashboard-cogs').textContent = $('dashboard-profit').textContent = 'ไม่พร้อมใช้งาน';
        const note = financial.missingCostCount
          ? `ข้อมูลไม่ครบ · ${financial.missingCostCount} รายการไม่มีต้นทุน ณ เวลาขาย`
          : 'ไม่มีรายการขายที่บันทึกในวันนี้';
        $('dashboard-cogs-note').textContent = $('dashboard-profit-note').textContent = note;
      } else {
        $('dashboard-cogs').textContent = money(financial.cogsCents);
        $('dashboard-profit').textContent = money(financial.profitCents);
        $('dashboard-cogs-note').textContent = 'ต้นทุนตามข้อมูลสินค้า ณ เวลาขาย ไม่ใช่ต้นทุนตามล็อต';
        $('dashboard-profit-note').textContent = 'ยอดขายที่บันทึก ลบต้นทุนตามข้อมูลสินค้า ณ เวลาขาย';
      }
    } else {
      $('dashboard-cogs').textContent = $('dashboard-profit').textContent = '—';
      $('dashboard-cogs-note').textContent = $('dashboard-profit-note').textContent = '';
    }
    $('dashboard-as-of').textContent = `ข้อมูล ณ ${new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short', timeZone: dashboard.timeZone }).format(new Date(dashboard.asOf))} น. · เวลาไทย`;
  }
  let dashboardRequest = 0, dashboardLoading = false;
  async function refreshDashboard() {
    if (!online || page !== 'home' || dashboardLoading || requiresReload || saving) return;
    const request = ++dashboardRequest;
    dashboardLoading = true;
    try {
      const result = await api('/api/warehouse-data/read', { warehouseId });
      if (page !== 'home' || request !== dashboardRequest) return;
      state = result.state; role = result.role; revision = result.revision; dashboard = result.dashboard;
      confirmedState = structuredClone(state);
      render();
    } catch (error) {
      if (page !== 'home' || request !== dashboardRequest) return;
      dashboard = null;
      renderDashboard();
      $('dashboard-as-of').textContent = 'อัปเดตภาพรวมไม่สำเร็จ กรุณากลับเข้าหน้าหลักอีกครั้ง';
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        requiresReload = true;
        document.querySelector('main').hidden = true;
        recoveryText.textContent = 'session หมดอายุหรือสิทธิเปลี่ยนไป กรุณาโหลดใหม่และตรวจสอบบัญชี';
        reloadButton.hidden = false;
        recovery.hidden = false;
      }
    } finally {
      dashboardLoading = false;
      if (page === 'home' && request !== dashboardRequest) refreshDashboard();
    }
  }
  function setPage(next) {
    if (page !== next && ['search', 'receiving'].includes(page)) {
      stopCamera(); scanImageRequest++; $('scan-image').value = '';
      if (page === 'receiving') receivingVersion++;
      if (page === 'search') catalogFormVersion++;
    }
    if (page !== next && ['search', 'receiving'].includes(next)) {
      $(next === 'search' ? 'catalog-scanner-slot' : 'receive-scanner-slot').append($('barcode-scanner'));
      $('scan-status').textContent = next === 'search'
        ? 'สแกนบาร์โค้ดหรือเลือกรูปรหัสเพื่อค้นหา'
        : 'พิมพ์บาร์โค้ดได้หากอุปกรณ์ไม่รองรับการสแกน';
    }
    const keepLocated = page === 'search' && next === 'placement' && located?.boxId === selectedId;
    page = next; dashboardRequest++; if (!keepLocated) selectedId = null;
    tool = 'select'; movementTarget = null; $('movement-form').hidden = true;
    document.body.classList.toggle('page-search', page === 'search');
    document.body.classList.toggle('page-home', page === 'home');
    document.querySelector('.mobile-workflow-switch').hidden = !['structure', 'placement'].includes(page);
    document.querySelector('.page-heading h1').textContent = { home: 'หน้าหลักโกดัง', structure: 'ออกแบบโครงสร้างโกดัง', placement: 'จัดวางกล่องสินค้า', search: 'ค้นหาและจัดการสินค้า', receiving: 'รับสินค้าเข้าโกดัง' }[page];
    document.querySelector('.page-heading p').textContent = { home: 'ภาพรวมสินค้าและพื้นที่จัดเก็บของโกดังนี้', structure: 'ปรับพื้นที่ ชั้นวาง และองค์ประกอบโกดัง', placement: 'ย้ายกล่องและจัดการสินค้าภายใน', search: 'ค้นหาตำแหน่งและบันทึกซื้อ ขาย หรือเบิกสินค้า', receiving: 'เลือกสินค้าเดิมหรือสร้างสินค้าใหม่ก่อนบันทึกรับเข้า' }[page];
    document.querySelectorAll('[data-page]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.page === page)));
    $('mobile-home').setAttribute('aria-pressed', String(page === 'home'));
    $('mobile-menu-button').dataset.current = String(page === 'placement');
    $('mobile-menu-button').setAttribute('aria-label', page === 'placement' ? 'เมนูเพิ่มเติม · กำลังจัดวางกล่องสินค้า' : 'เมนูเพิ่มเติม');
    document.querySelector('.workspace').hidden = page === 'receiving';
    $('dashboard').hidden = page !== 'home';
    $('dashboard-home').hidden = !online || page === 'home';
    document.querySelector('.catalog-panel').hidden = page !== 'search';
    $('receiving-page').hidden = page !== 'receiving';
    document.querySelectorAll('[data-tool]').forEach(button => { button.hidden = button.dataset.tool !== 'select' && (!canEdit() || (page === 'structure' ? button.dataset.tool === 'product' : button.dataset.tool !== 'product')); });
    $('reset-btn').hidden = page !== 'structure' || !canEdit();
    $('mobile-reset').hidden = page !== 'structure' || !canEdit();
    matchBarcode(); render();
  }
  const navigate = next => { setPage(next); window.scrollTo({ top: 0, behavior: 'instant' }); };
  const mobileMenu = $('mobile-menu');
  $('mobile-home').addEventListener('click', () => {
    if (!online) { location.href = 'index.html'; return; }
    navigate('home'); refreshDashboard();
  });
  $('mobile-menu-button').addEventListener('click', () => {
    mobileMenu.showModal();
    $('mobile-menu-button').setAttribute('aria-expanded', 'true');
    $('mobile-menu-close').focus();
  });
  $('mobile-menu-close').addEventListener('click', () => mobileMenu.close());
  mobileMenu.addEventListener('click', event => { if (event.target === mobileMenu) mobileMenu.close(); });
  mobileMenu.addEventListener('close', () => { $('mobile-menu-button').setAttribute('aria-expanded', 'false'); $('mobile-menu-button').focus(); });
  $('mobile-placement').addEventListener('click', () => { mobileMenu.close(); navigate('placement'); });
  $('mobile-reset').addEventListener('click', () => { mobileMenu.close(); $('reset-btn').click(); });
  document.querySelectorAll('[data-page]').forEach(button => button.addEventListener('click', () => navigate(button.dataset.page)));
  $('dashboard-home').addEventListener('click', () => { navigate('home'); refreshDashboard(); });
  $('dashboard-edit').addEventListener('click', () => { if (canEdit()) navigate('structure'); });
  $('dashboard-search').addEventListener('click', () => navigate('search'));
  $('dashboard-placement').addEventListener('click', () => navigate('placement'));
  setInterval(() => { if (!document.hidden) refreshDashboard(); }, 60000);
  function setZoom(value, focus = targetFocus) {
    targetZoom = Math.max(.6, Math.min(10, value));
    targetFocus = focus;
    $('zoom-label').textContent = `${Math.round(targetZoom * 100)}%`;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      if (zoomFrame !== null) cancelAnimationFrame(zoomFrame);
      zoomFrame = null; zoom = targetZoom; focusAmount = targetFocus;
      if (!focusAmount) focusBoxId = null;
      applyViewBox(); drawShelfLabels(); return;
    }
    if (zoomFrame !== null) return;
    let lastTime;
    const step = time => {
      const elapsed = lastTime === undefined ? 16 : Math.min(time - lastTime, 50);
      lastTime = time;
      zoom += (targetZoom - zoom) * (1 - Math.exp(-elapsed / 75));
      focusAmount += (targetFocus - focusAmount) * (1 - Math.exp(-elapsed / 75));
      if (Math.abs(targetZoom - zoom) < .001 && Math.abs(targetFocus - focusAmount) < .001) {
        zoom = targetZoom; focusAmount = targetFocus;
        if (!focusAmount) focusBoxId = null;
        zoomFrame = null;
      } else zoomFrame = requestAnimationFrame(step);
      applyViewBox();
      drawShelfLabels();
    };
    zoomFrame = requestAnimationFrame(step);
  }
  function rotateView(direction) {
    if (viewMode !== 'isometric') return;
    targetRotation = (targetRotation + direction + 4) % 4;
    const svg = $('warehouse');
    svg.classList.add('turning');
    clearTimeout(rotationTimer);
    rotationTimer = setTimeout(() => {
      viewRotation = targetRotation;
      const focused = state.objects.find(item => item.id === focusBoxId && M.isBox(item));
      if (autoFocusZoom && focused) setZoom(focusedZoom(focused));
      draw();
      svg.classList.remove('turning');
    }, 140);
  }
  $('view-left').addEventListener('click', () => rotateView(-1));
  $('view-right').addEventListener('click', () => rotateView(1));
  document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => {
    clearTimeout(rotationTimer); $('warehouse').classList.remove('turning');
    viewMode = button.dataset.view; targetRotation = viewRotation;
    $('view-left').disabled = $('view-right').disabled = viewMode !== 'isometric';
    document.querySelectorAll('[data-view]').forEach(option => option.setAttribute('aria-pressed', String(option === button)));
    const focused = state.objects.find(item => item.id === focusBoxId && M.isBox(item));
    if (autoFocusZoom && focused) setZoom(focusedZoom(focused));
    render();
  }));
  $('zoom-in').addEventListener('click', () => { autoFocusZoom = false; setZoom(targetZoom + .1); });
  $('zoom-out').addEventListener('click', () => { autoFocusZoom = false; setZoom(targetZoom - .1); });
  $('zoom-reset').addEventListener('click', () => { autoFocusZoom = false; setZoom(1, 0); });
  const canvasArea = $('canvas-area');
  canvasArea.addEventListener('wheel', event => { event.preventDefault(); autoFocusZoom = false; setZoom(targetZoom * Math.exp(-event.deltaY * .0015)); }, { passive: false });
  canvasArea.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch') return;
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (touches.size !== 2) return;
    const [a, b] = [...touches.values()];
    gestureActive = true;
    gesture = { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), zoom: targetZoom, swipeX: (a.x + b.x) / 2 };
    $('product-tooltip').hidden = true;
    document.querySelectorAll('.object.dragging').forEach(element => { element.removeAttribute('transform'); element.classList.remove('dragging'); });
    const overlay = $('location-highlight'), body = $('warehouse').querySelector('.object .locate-body');
    if (overlay && body) overlay.prepend(body);
    if (overlay) overlay.style.visibility = '';
    document.querySelectorAll('.snap-indicator').forEach(element => element.remove());
    for (const id of touches.keys()) canvasArea.setPointerCapture(id);
    event.preventDefault();
    event.stopPropagation();
  }, true);
  canvasArea.addEventListener('pointermove', event => {
    if (event.pointerType !== 'touch' || !touches.has(event.pointerId)) return;
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!gestureActive) return;
    event.preventDefault(); event.stopPropagation();
    if (touches.size !== 2) return;
    const [a, b] = [...touches.values()];
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    autoFocusZoom = false; setZoom(gesture.zoom * distance / gesture.distance);
    const midpoint = (a.x + b.x) / 2;
    const delta = midpoint - gesture.swipeX;
    if (Math.abs(delta) >= 80) {
      const direction = delta > 0 ? 1 : -1;
      rotateView(direction);
      gesture.swipeX += direction * 80;
    }
  }, true);
  function endTouch(event) {
    if (event.pointerType !== 'touch') return;
    touches.delete(event.pointerId);
    if (!gestureActive) return;
    event.preventDefault(); event.stopPropagation();
    if (touches.size === 0) { gestureActive = false; gesture = null; draw(); }
  }
  canvasArea.addEventListener('pointerup', endTouch, true);
  canvasArea.addEventListener('pointercancel', endTouch, true);
  document.querySelectorAll('.tool').forEach(button => button.addEventListener('click', () => {
    tool = button.dataset.tool;
    selectedId = null;
    render();
  }));
  $('warehouse-name').addEventListener(online ? 'change' : 'input', async event => {
    state.name = event.target.value;
    $('canvas-title').firstChild.textContent = `${state.name || 'โกดังไม่มีชื่อ'} `;
    await save();
  });
  $('resize-btn').addEventListener('click', async () => {
    const width = Number($('grid-width').value), depth = Number($('grid-depth').value);
    if (!M.canResize(state, width, depth)) {
      notify('ขนาดต้องอยู่ระหว่าง 3–12 ช่อง และต้องไม่มีวัตถุนอกพื้นที่ใหม่');
      return;
    }
    state.width = width; state.depth = depth;
    if (await save()) { render(); notify('ปรับขนาดพื้นที่แล้ว'); }
  });
  $('object-name').addEventListener(online ? 'change' : 'input', async event => { selected().name = event.target.value; if (await save()) { draw(); renderStructureItems(); } });
  $('shelf-code').addEventListener('change', async event => {
    const item = selected(), code = event.target.value.trim() || `R-${item.id}`;
    if (state.objects.some(object => object.type === 'shelf' && object.id !== item.id && M.shelfCode(object).toLocaleLowerCase() === code.toLocaleLowerCase())) {
      event.target.value = M.shelfCode(item); notify('รหัสชั้นวางนี้มีอยู่แล้ว'); return;
    }
    item.code = code; event.target.value = code; if (await save()) draw();
  });
  $('shelf-level-apply').addEventListener('click', async () => {
    const item = selected(), input = $('shelf-level-count'), count = Number(input.value);
    if (input.value === '' || !Number.isInteger(count) || count < 1 || count > 8) { input.value = M.shelfPlacementLevels(item); notify('จำนวนชั้นต้องเป็นจำนวนเต็มตั้งแต่ 1 ถึง 8'); return; }
    if (!M.canResizeShelf(state, { ...item, levelCount: count }, M.sizeOf(item).width, M.sizeOf(item).depth)) {
      input.value = M.shelfPlacementLevels(item); notify('กล่องบนชั้นไม่พอดีกับจำนวนชั้นใหม่ กรุณาย้ายกล่องก่อน'); return;
    }
    item.levelCount = count; if (await save()) { render(); notify('ปรับจำนวนชั้นแล้ว'); }
  });
  $('object-style').addEventListener('change', async event => {
    const item = selected();
    if (M.isBox(item) && item.productIds?.length && event.target.value !== 'boxes') {
      event.target.value = item.style; notify('กรุณานำสินค้าออกจากกล่องก่อนเปลี่ยนรูปแบบ'); return;
    }
    if (item.type === 'shelf' && !M.canResizeShelf(state, { ...item, style: event.target.value }, M.sizeOf(item).width, M.sizeOf(item).depth)) {
      event.target.value = item.style;
      notify('กล่องบนชั้นไม่พอดีกับรูปแบบที่เลือก กรุณาย้ายกล่องก่อน');
      return;
    }
    if (item.type === 'product' && !item.shelfId) {
      const valid = event.target.value === 'boxes' ? M.canPlaceBoxOnFloor(state, item.x, item.y, item.id, item.boxSize, item.legacySize) : M.canPlace(state, item.x, item.y, item.id, M.sizeOf(item).width, M.sizeOf(item).depth);
      if (!valid) { event.target.value = item.style; notify('รูปแบบใหม่ไม่พอดีกับตำแหน่งนี้ กรุณาย้ายก่อน'); return; }
      if (event.target.value !== 'boxes') { delete item.productIds; delete item.stock; }
    }
    if (item.type === 'structure' && (item.style === 'pillar' || event.target.value === 'pillar')) {
      const toPillar = event.target.value === 'pillar', size = M.sizeOf(item);
      const width = toPillar ? M.shelfCellWidth : Math.ceil(size.width), depth = toPillar ? M.shelfCellWidth : Math.ceil(size.depth);
      const valid = toPillar ? M.canPlaceFine(state, item.x, item.y, item.id, width, depth) : M.canPlace(state, item.x, item.y, item.id, width, depth);
      if (!valid) { event.target.value = item.style; notify('รูปแบบใหม่ไม่พอดีกับตำแหน่งนี้ กรุณาย้ายก่อน'); return; }
      item.width = width; item.depth = depth; delete item.legacyPillar;
    }
    item.style = event.target.value; if (await save()) render();
  });
  $('object-color').addEventListener(online ? 'change' : 'input', async event => { selected().color = event.target.value; if (await save()) draw(); });
  $('move-btn').addEventListener('click', async () => {
    const x = Number($('object-x').value) - 1, y = Number($('object-y').value) - 1;
    const item = selected(), { width, depth } = M.sizeOf(item);
    const valid = M.isFloorBox(item) ? M.canPlaceBoxOnFloor(state, x, y, item.id, item.boxSize, item.legacySize) : M.isPillar(item) ? M.canPlaceFine(state, x, y, item.id, width, depth) : (item.type === 'floor' ? M.canPlaceFloor : M.canPlace)(state, x, y, item.id, width, depth);
    if (!valid) { notify('ตำแหน่งไม่ถูกต้องหรือมีองค์ประกอบอยู่แล้ว'); return; }
    selected().x = x; selected().y = y;
    if (selected().type === 'shelf') moveShelfContents(selected());
    if (await save()) { render(); notify('ย้ายองค์ประกอบแล้ว'); }
  });
  $('rotate-btn').addEventListener('click', async () => { selected().rotation = 1 - selected().rotation; if (await save()) draw(); });
  $('object-resize-btn').addEventListener('click', async () => {
    const item = selected(), width = Number($('object-width').value), depth = Number($('object-depth').value);
    const valid = M.isPillar(item) ? M.canPlaceFine(state, item.x, item.y, item.id, width, depth) : (item.type === 'floor' ? M.canPlaceFloor : M.canPlace)(state, item.x, item.y, item.id, width, depth);
    if (!valid) { notify('ขนาดไม่ถูกต้อง ทับพื้นที่ประเภทเดียวกัน หรือเกินพื้นที่โกดัง'); return; }
    if (item.type === 'shelf' && !M.canResizeShelf(state, item, width, depth)) { notify('ย้ายกล่องจากช่องที่จะหายไปก่อนลดขนาดชั้นวาง'); return; }
    item.width = width; item.depth = depth; delete item.legacyPillar;
    if (await save()) { render(); notify('ปรับขนาดองค์ประกอบแล้ว'); }
  });
  for (const [id, field] of [['product-sku', 'sku'], ['product-notes', 'notes']]) {
    $(id).addEventListener(online ? 'change' : 'input', async event => { selected()[field] = event.target.value; await save(); });
  }
  $('product-quantity').addEventListener('change', async event => {
    const value = Number(event.target.value);
    if (event.target.value === '' || !Number.isSafeInteger(value) || value < 0 || value > 999999999) {
      event.target.value = selected().quantity ?? 0;
      notify('จำนวนต้องเป็นจำนวนเต็มตั้งแต่ 0 ถึง 999999999');
      return;
    }
    selected().quantity = value; await save();
  });
  $('box-size').addEventListener('change', async event => {
    const item = selected(), size = event.target.value;
    if (state.objects.some(object => object.stackOn === item.id) || (item.shelfId && !M.canPlaceOnShelf(state, item.shelfId, item.level, item.slot, item.id, size, false, item.stackOn)) || (M.isFloorBox(item) && !M.canPlaceBoxOnFloor(state, item.x, item.y, item.id, size))) {
      event.target.value = item.boxSize || 'medium';
      notify('ขนาดไม่พอดีหรือมีกล่องซ้อนอยู่ด้านบน');
      return;
    }
    item.boxSize = size; delete item.legacySize; if (await save()) render();
  });
  $('product-shelf').addEventListener('change', event => { updateLevelOptions(event.target.value); updateSlotOptions(event.target.value); updateSupportOptions(); });
  $('product-level').addEventListener('change', () => updateSupportOptions());
  $('product-support').addEventListener('change', event => {
    const support = state.objects.find(item => item.id === event.target.value);
    if (support) $('product-slot').value = String(support.slot);
  });
  $('product-place-btn').addEventListener('click', async () => {
    const item = selected(), shelfId = $('product-shelf').value;
    if (state.objects.some(object => object.stackOn === item.id)) { notify('ย้ายกล่องที่ซ้อนอยู่ด้านบนก่อน'); return; }
    if (shelfId) {
      const level = Number($('product-level').value), slot = Number($('product-slot').value), support = $('product-support').value;
      if (!M.canPlaceOnShelf(state, shelfId, level, slot, item.id, item.boxSize, item.legacySize, support)) { notify('ตำแหน่งไม่พอดี ไม่มีฐานรองรับ หรือสูงเกินชั้น'); return; }
      const shelf = state.objects.find(object => object.id === shelfId);
      attachToShelf(item, shelf, level, slot, support);
    } else if (item.shelfId) {
      let free;
      for (let y = 0; y < state.depth && !free; y += M.shelfCellWidth) for (let x = 0; x < state.width && !free; x += M.shelfCellWidth) if (M.canPlaceBoxOnFloor(state, x, y, item.id, item.boxSize, item.legacySize)) free = { x, y };
      if (!free) { notify('ไม่มีพื้นที่ว่างสำหรับวางสินค้าบนพื้น'); return; }
      delete item.shelfId; delete item.level; delete item.slot; delete item.stackOn;
      item.x = free.x; item.y = free.y;
    }
    if (await save()) { render(); notify('จัดวางสินค้าแล้ว'); }
  });
  $('delete-btn').addEventListener('click', async () => {
    if (state.objects.some(item => item.shelfId === selectedId || item.stackOn === selectedId)) { notify('กรุณาย้ายหรือลบกล่องที่อยู่ด้านบนก่อน'); return; }
    if ((selected().productIds || []).some(id => M.boxQuantity(selected(), id) !== 0)) { notify('กรุณานับและนำสินค้าออกจนเหลือ 0 ก่อนลบกล่อง'); return; }
    if (online && selected().productIds?.length) { notify('กรุณานำสินค้าออกจากกล่องก่อนลบ'); return; }
    if (selected().productIds?.length && !window.confirm('ลบกล่องและตำแหน่งสินค้าที่เชื่อมอยู่หรือไม่? รายการสินค้าในแค็ตตาล็อกจะยังคงอยู่')) return;
    const objects = state.objects.filter(item => item.id !== selectedId);
    if (await commitState({ ...state, objects })) { selectedId = null; render(); notify('ลบองค์ประกอบแล้ว'); }
  });
  $('deselect-btn').addEventListener('click', () => { selectedId = null; render(); });
  $('reset-btn').addEventListener('click', async () => {
    if (state.objects.some(item => (item.productIds || []).some(id => M.boxQuantity(item, id) !== 0))) { notify('กรุณานับและนำสินค้าออกจนเหลือ 0 ก่อนรีเซ็ตผัง'); return; }
    if (online && state.objects.some(item => item.productIds?.length)) { notify('กรุณานำสินค้าออกจากทุกกล่องก่อนรีเซ็ตผัง'); return; }
    if (!window.confirm('แทนที่ผังปัจจุบันด้วยผังตัวอย่างหรือไม่? ตำแหน่งสินค้าที่เชื่อมกับกล่องจะถูกลบ แต่แค็ตตาล็อกสินค้าจะยังคงอยู่')) return;
    const next = { ...M.sample(), catalog: state.catalog || [], movements: state.movements || [] };
    if (await commitState(next)) { selectedId = null; tool = 'select'; render(); notify('คืนค่าผังตัวอย่างแล้ว'); }
  });
  document.querySelector('.content-layout').prepend(document.querySelector('.catalog-panel'));
  setPage(online ? 'home' : 'structure');
  document.fonts.ready.then(() => drawShelfLabels());
  if (storageWarning) notify('ไม่สามารถอ่านผังที่บันทึกไว้ได้ กำลังแสดงผังตัวอย่าง');
})();
