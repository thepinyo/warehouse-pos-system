(() => {
  'use strict';
  const M = window.WarehouseModel;
  const STORAGE_KEY = 'warehouse-studio-layout-v1';
  const $ = id => document.getElementById(id);
  const svgNS = 'http://www.w3.org/2000/svg';
  let state;
  let catalogEditingId = null;
  let catalogImageRemoved = false;
  let catalogFormVersion = 0;
  let selectedId = null;
  let tool = 'select';
  let toastTimer;
  let storageWarning = false;
  let viewRotation = 0;
  let viewMode = 'isometric';
  let zoom = 1;
  let targetZoom = 1;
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
  function save(nextState = state) {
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
  function commitState(nextState) {
    if (!save(nextState)) return false;
    state = nextState;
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
  function cameraProject(x, y, z = 0) {
    if (viewMode === 'front') return [x * 60 + 30, 160 - z];
    if (viewMode === 'side') return [y * 60 + 30, 160 - z];
    if (viewMode === 'top') return [x * 55 + 30, y * 55 + 30];
    const cameraDepth = viewRotation % 2 ? state.width : state.depth;
    return [(x - y) * 36 + cameraDepth * 36 + 30, (x + y) * 18 + 130 - z];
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
  function cuboid(parent, x1, y1, x2, y2, base, height, color, outlined = false) {
    const corners = [cameraCoords(x1, y1), cameraCoords(x2, y2)];
    const left = Math.min(corners[0][0], corners[1][0]), right = Math.max(corners[0][0], corners[1][0]);
    const back = Math.min(corners[0][1], corners[1][1]), front = Math.max(corners[0][1], corners[1][1]);
    const a = cameraProject(left, back, base), b = cameraProject(right, back, base), c = cameraProject(right, front, base), d = cameraProject(left, front, base);
    const at = cameraProject(left, back, base + height), bt = cameraProject(right, back, base + height), ct = cameraProject(right, front, base + height), dt = cameraProject(left, front, base + height);
    poly(parent, [d, c, ct, dt], { fill: shade(color, .78), stroke: shade(color, .72), 'stroke-width': .45 });
    poly(parent, [b, c, ct, bt], { fill: shade(color, .88), stroke: shade(color, .72), 'stroke-width': .45 });
    poly(parent, [at, bt, ct, dt], { fill: color, stroke: shade(color, .78), 'stroke-width': .45 });
    if (outlined) poly(parent, outlineHull([a, b, c, d, at, bt, ct, dt]), { class: 'object-outline' });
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
    sku.textContent = item.type === 'shelf' ? `ขนาด ${M.sizeOf(item).width} × ${M.sizeOf(item).depth} ช่อง · ${M.shelfPlacementLevels(item)} ระดับ` : `SKU: ${item.sku || '—'} · จำนวน: ${item.quantity ?? 0}`;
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
  function addBoxToShelf(item) {
    const slot = M.firstShelfSlot(state, item.id);
    if (!slot) { notify('ชั้นวางนี้เต็มแล้ว'); return; }
    const box = { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, type: 'product', style: 'boxes', name: 'กล่องสินค้า', color: M.styles.product.color, x: item.x, y: item.y, rotation: 0, quantity: 0, sku: '', notes: '' };
    attachToShelf(box, item, slot.level, slot.slot);
    state.objects.push(box); selectedId = box.id; tool = 'select';
    save(); render(); notify('เพิ่มกล่องบนชั้นวางแล้ว');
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
      const shelf = state.objects.find(object => object.id === item.shelfId);
      const box = M.placedBoxGeometry(state, item);
      cuboid(group, box.x1, box.y1, box.x2, box.y2, box.base, box.height, item.color, true);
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
      cuboid(group, box.x1, box.y1, box.x2, box.y2, .2, box.height, item.color, true);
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
    const select = () => { selectedId = item.id; tool = 'select'; render(); };
    let drag;
    group.addEventListener('pointerover', event => {
      event.stopPropagation();
      $('warehouse').querySelectorAll('.highlighted').forEach(element => element.classList.remove('highlighted'));
      group.classList.add('highlighted');
    });
    group.addEventListener('pointerout', event => {
      event.stopPropagation();
      $('warehouse').querySelectorAll('.highlighted').forEach(element => element.classList.remove('highlighted'));
      const next = event.relatedTarget?.closest?.('.object') || $('warehouse').querySelector('.selected');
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
    group.addEventListener('pointerup', event => {
      if (!drag || gestureActive) return;
      event.stopPropagation();
      const current = svgPoint(event), dx = current.x - drag.start.x, dy = current.y - drag.start.y;
      if (drag.moved) {
        if (state.objects.some(object => object.stackOn === item.id)) { drag = null; notify('ย้ายกล่องที่ซ้อนอยู่ด้านบนก่อน'); select(); return; }
        const targetShelf = shelfUnderPointer(group, item, event);
        const cx = (dx / 36 + dy / 18) / 2, cy = (dy / 18 - dx / 36) / 2;
        const [worldX, worldY] = viewMode === 'front' ? [dx / 60, 0] : viewMode === 'side' ? [0, dx / 60] : viewMode === 'top' ? [dx / 55, dy / 55] : [[cx, cy], [cy, -cx], [-cx, -cy], [-cy, cx]][viewRotation];
        const nextX = item.x + Math.round(worldX);
        const nextY = item.y + Math.round(worldY);
        if (item.type === 'product' && targetShelf) {
          const slot = shelfSlotAt(targetShelf, event, item);
          if (M.canPlaceOnShelf(state, targetShelf.id, slot.level, slot.slot, item.id, item.boxSize, item.legacySize)) { attachToShelf(item, targetShelf, slot.level, slot.slot); save(); notify('วางกล่องบนชั้นวางแล้ว'); }
          else notify('ช่องนี้มีสินค้าอยู่แล้ว');
        } else if (item.type === 'product' && item.style === 'boxes') {
          const targetFloor = floorBoxTarget(event, item);
          if (!targetFloor || !M.canPlaceBoxOnFloor(state, targetFloor.x, targetFloor.y, item.id, item.boxSize, item.legacySize)) notify('วางกล่องไม่ได้: ตำแหน่งไม่ว่างหรืออยู่นอกพื้นที่ (ใช้มุม Isometric หรือด้านบน)');
          else {
            delete item.shelfId; delete item.level; delete item.slot; delete item.stackOn;
            item.x = targetFloor.x; item.y = targetFloor.y;
            save(); notify('วางกล่องบนพื้นแล้ว');
          }
        } else if (M.isPillar(item)) {
          const targetFloor = floorTarget(event, { width, depth }) || (viewMode === 'front' || viewMode === 'side' ? { x: item.x + Math.round(worldX / M.shelfCellWidth) * M.shelfCellWidth, y: item.y + Math.round(worldY / M.shelfCellWidth) * M.shelfCellWidth } : null);
          if (!targetFloor || !M.canPlaceFine(state, targetFloor.x, targetFloor.y, item.id, width, depth)) notify('วางเสาไม่ได้: ตำแหน่งอยู่นอกพื้นที่หรือทับวัตถุอื่น');
          else { item.x = targetFloor.x; item.y = targetFloor.y; save(); notify('ย้ายเสาแล้ว'); }
        } else if ((item.type === 'floor' ? M.canPlaceFloor : M.canPlace)(state, nextX, nextY, item.id, width, depth)) {
          delete item.shelfId; delete item.level; delete item.slot; delete item.stackOn;
          item.x = nextX; item.y = nextY;
          if (item.type === 'shelf') moveShelfContents(item);
          save();
          notify('ย้ายองค์ประกอบแล้ว');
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
    group.addEventListener('pointercancel', () => { drag = null; group.removeAttribute('transform'); group.classList.remove('dragging'); });
    group.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); select(); } });
    return group;
  }
  function place(x, y) {
    if (tool === 'select') {
      selectedId = null;
      render();
      return;
    }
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
    save();
    render();
    notify('เพิ่มองค์ประกอบแล้ว');
  }
  function applyViewBox() {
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
    const viewHeight = baseHeight - top;
    $('warehouse').setAttribute('viewBox', `${(viewWidth - viewWidth / zoom) / 2} ${top + (viewHeight - viewHeight / zoom) / 2} ${viewWidth / zoom} ${viewHeight / zoom}`);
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
      if (tool === 'product') addBoxToShelf(shelf);
      else { selectedId = shelf.id; tool = 'select'; render(); }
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
    svg.append(svgElement('g', { id: 'shelf-labels' }));
    drawShelfLabels();
  }
  function render() {
    const item = state.objects.find(object => object.id === selectedId);
    if (!item) selectedId = null;
    $('canvas-title').firstChild.textContent = `${state.name || 'โกดังไม่มีชื่อ'} `;
    $('canvas-subtitle').textContent = `มุมมอง ${document.querySelector(`[data-view="${viewMode}"]`).textContent} · ${state.width} × ${state.depth} ช่อง`;
    $('canvas-size').textContent = `${state.width} × ${state.depth} ช่อง`;
    $('object-count').textContent = state.objects.length;
    $('warehouse-name').value = state.name;
    $('grid-width').value = state.width;
    $('grid-depth').value = state.depth;
    $('warehouse-properties').hidden = Boolean(item);
    $('object-properties').hidden = !item;
    $('product-tooltip').hidden = true;
    $('properties-title').textContent = item ? 'แก้ไของค์ประกอบ' : 'ตั้งค่าโกดัง';
    $('properties-description').textContent = item ? 'ปรับแต่งองค์ประกอบที่เลือกบนผัง' : 'ปรับแต่งพื้นที่ให้เหมาะกับการใช้งานของคุณ';
    $('canvas-hint').textContent = tool === 'select' ? '↖  คลิกเพื่อแก้ไข · ลากเพื่อย้าย' : tool === 'product' ? '＋  คลิกพื้นหรือชั้นวางเพื่อเพิ่มสินค้า' : `＋  คลิกช่องว่างเพื่อวาง${M.styles[tool].label}`;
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
    renderCatalog();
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
      const name = document.createElement('span'); name.textContent = `${product.icon} ${product.name}`;
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'box-remove'; remove.textContent = 'นำออก'; remove.setAttribute('aria-label', `นำ ${product.name} ออกจากกล่อง`);
      remove.addEventListener('click', () => {
        const objects = state.objects.map(item => item.id === box.id ? { ...item, productIds: item.productIds.filter(value => value !== id) } : item);
        if (commitState({ ...state, objects })) notify('นำสินค้าออกจากกล่องแล้ว');
      });
      row.append(name, remove); list.append(row);
    }
    const available = catalog.filter(product => !ids.includes(product.id));
    const options = available.map(product => {
      const option = document.createElement('option'); option.value = product.id; option.textContent = `${product.icon} ${product.name}${product.sku ? ` · ${product.sku}` : ''}`; return option;
    });
    if (!options.length) {
      const option = document.createElement('option'); option.value = ''; option.textContent = catalog.length ? 'เพิ่มสินค้าครบแล้ว' : 'ยังไม่มีสินค้าในแค็ตตาล็อก'; options.push(option);
    }
    $('box-catalog-product').replaceChildren(...options);
    $('box-catalog-product').disabled = $('box-add-product').disabled = !available.length;
  }
  function locationDescription(box) {
    const name = box.name || 'กล่องไม่มีชื่อ';
    if (box.shelfId) {
      const shelf = state.objects.find(item => item.id === box.shelfId);
      return `${name} · ${M.shelfCode(shelf)} ${shelf.name} · ชั้น ${box.level + 1} · แถว ${box.slot % M.maxGridRows + 1} ช่อง ${Math.floor(box.slot / M.maxGridRows) + 1}`;
    }
    const area = state.objects.find(item => item.type === 'floor' && box.x >= item.x && box.y >= item.y && box.x < item.x + M.sizeOf(item).width && box.y < item.y + M.sizeOf(item).depth);
    return `${name} · ${area ? area.name : 'พื้นโกดัง'} · กว้าง ${box.x + 1}, ลึก ${box.y + 1}`;
  }
  function selectLocation(box) {
    if (viewMode !== 'isometric') document.querySelector('[data-view="isometric"]').click();
    selectedId = box.id; tool = 'select'; setZoom(1); render();
    $('canvas-area').scrollIntoView({ behavior: 'smooth', block: 'center' });
    const element = [...$('warehouse').querySelectorAll('[data-id]')].find(node => node.dataset.id === box.id);
    if (element) element.focus({ preventScroll: true });
  }
  function catalogButton(text, handler, label = text) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'catalog-action'; button.textContent = text; button.setAttribute('aria-label', label); button.addEventListener('click', handler);
    return button;
  }
  function renderCatalog() {
    const results = $('catalog-results'), products = M.searchCatalog(state, $('catalog-search').value);
    results.replaceChildren();
    if (!products.length) {
      const empty = document.createElement('p'); empty.className = 'catalog-empty';
      empty.textContent = (state.catalog || []).length ? 'ไม่พบสินค้าที่ตรงกับคำค้นหา' : 'ยังไม่มีสินค้า เพิ่มสินค้าเพื่อเชื่อมกับกล่องในโกดัง';
      results.append(empty); return;
    }
    for (const product of products) {
      const card = document.createElement('article'); card.className = 'catalog-card';
      const art = document.createElement('div'); art.className = 'catalog-art';
      if (product.image) {
        const image = document.createElement('img'); image.src = product.image; image.alt = `รูป ${product.name}`; art.append(image);
      } else art.textContent = product.icon;
      const content = document.createElement('div');
      const name = document.createElement('h3'); name.textContent = `${product.icon} ${product.name}`;
      const meta = document.createElement('div'); meta.className = 'catalog-meta';
      meta.textContent = `SKU: ${product.sku || '—'} · ต้นทุน ฿${(product.costCents / 100).toFixed(2)} · ราคาขาย ฿${(product.priceCents / 100).toFixed(2)}`;
      content.append(name, meta);
      if (product.details) { const details = document.createElement('div'); details.className = 'catalog-meta'; details.textContent = product.details; content.append(details); }
      if (product.tags.length) { const tags = document.createElement('div'); tags.className = 'catalog-tags'; tags.textContent = product.tags.map(tag => `#${tag}`).join('  '); content.append(tags); }
      const actions = document.createElement('div'); actions.className = 'catalog-actions';
      actions.append(catalogButton('แก้ไข', () => editCatalogProduct(product), `แก้ไข ${product.name}`), catalogButton('ลบ', () => deleteCatalogProduct(product), `ลบ ${product.name}`));
      content.append(actions);
      const locations = M.productLocations(state, product.id);
      const label = document.createElement('div'); label.className = 'catalog-location-label'; label.textContent = locations.length ? `ตำแหน่งสินค้า (${locations.length} กล่อง)` : 'ยังไม่ได้เชื่อมกับกล่อง';
      content.append(label);
      if (locations.length) {
        const list = document.createElement('div'); list.className = 'catalog-locations';
        for (const box of locations) {
          const button = catalogButton(`⌖ ${locationDescription(box)}`, () => selectLocation(box));
          button.className = 'location-button'; list.append(button);
        }
        content.append(list);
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
    $('catalog-details').value = product?.details || '';
    $('catalog-cost').value = ((product?.costCents ?? 0) / 100).toFixed(2);
    $('catalog-price').value = ((product?.priceCents ?? 0) / 100).toFixed(2);
    $('catalog-tags').value = (product?.tags || []).join(', ');
    $('catalog-icon').value = product?.icon || M.catalogIcons[0];
    $('catalog-image').value = '';
    $('catalog-image-current').hidden = !product?.image;
    $('catalog-name').focus();
  }
  function deleteCatalogProduct(product) {
    const locations = M.productLocations(state, product.id);
    if (locations.length) { notify(`สินค้านี้อยู่ใน ${locations.length} กล่อง กรุณานำออกจากทุกกล่องก่อนลบ`); return; }
    if (!window.confirm(`ลบสินค้า “${product.name}” จากแค็ตตาล็อกหรือไม่?`)) return;
    if (commitState({ ...state, catalog: state.catalog.filter(item => item.id !== product.id) })) {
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
  state = load();
  $('catalog-icon').replaceChildren(...M.catalogIcons.map(icon => {
    const option = document.createElement('option'); option.value = icon; option.textContent = icon; return option;
  }));
  $('catalog-new').addEventListener('click', () => editCatalogProduct(null));
  $('catalog-cancel').addEventListener('click', () => { catalogFormVersion++; $('catalog-form').hidden = true; catalogEditingId = null; });
  $('catalog-form').addEventListener('input', () => { catalogFormVersion++; });
  $('catalog-search').addEventListener('input', renderCatalog);
  $('catalog-image-remove').addEventListener('click', () => {
    catalogFormVersion++; catalogImageRemoved = true; $('catalog-image').value = ''; $('catalog-image-current').hidden = true;
  });
  const priceInCents = value => {
    if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(value)) return null;
    const [whole, fraction = ''] = value.split('.');
    return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  };
  async function readCatalogImage(file) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 200 * 1024 || !file.size) throw new Error('เลือกรูป PNG, JPEG หรือ WebP ขนาดไม่เกิน 200 KB');
    const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const png = bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value);
    const jpeg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    const webp = bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
    if (!(file.type === 'image/png' && png || file.type === 'image/jpeg' && jpeg || file.type === 'image/webp' && webp)) throw new Error('ไฟล์ไม่ตรงกับชนิดรูปภาพที่รองรับ');
    const url = URL.createObjectURL(file);
    try {
      const image = new Image(); image.src = url;
      await image.decode();
      if (image.naturalWidth > 4096 || image.naturalHeight > 4096) throw new Error('รูปภาพต้องมีขนาดไม่เกิน 4096 × 4096 พิกเซล');
    } finally { URL.revokeObjectURL(url); }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์รูปภาพได้'));
      reader.readAsDataURL(file);
    });
  }
  $('catalog-form').addEventListener('submit', async event => {
    event.preventDefault();
    const name = $('catalog-name').value.trim(), costCents = priceInCents($('catalog-cost').value), priceCents = priceInCents($('catalog-price').value);
    const tags = $('catalog-tags').value.split(',').map(tag => tag.trim()).filter(Boolean);
    if (!name || costCents === null || priceCents === null) { notify('ระบุชื่อและราคาที่ไม่ติดลบ โดยใช้ทศนิยมไม่เกิน 2 ตำแหน่ง'); return; }
    if (tags.length > 12 || tags.some(tag => tag.length > 40) || new Set(tags.map(tag => tag.toLocaleLowerCase())).size !== tags.length) { notify('แท็กต้องไม่ซ้ำกัน ยาวไม่เกิน 40 ตัวอักษร และมีไม่เกิน 12 แท็ก'); return; }
    const editingId = catalogEditingId, formVersion = catalogFormVersion;
    const sku = $('catalog-sku').value.trim(), details = $('catalog-details').value.trim(), icon = $('catalog-icon').value;
    const existing = (state.catalog || []).find(product => product.id === editingId);
    if (editingId && !existing) { notify('ไม่พบสินค้าที่กำลังแก้ไข'); return; }
    let image = catalogImageRemoved ? '' : existing?.image || '';
    const file = $('catalog-image').files[0];
    $('catalog-save').disabled = true;
    try {
      if (file) image = await readCatalogImage(file);
      if (catalogFormVersion !== formVersion || catalogEditingId !== editingId || (editingId && !(state.catalog || []).some(product => product.id === editingId))) { notify('ข้อมูลที่กำลังแก้ไขเปลี่ยนไป กรุณาลองบันทึกอีกครั้ง'); return; }
      let id = editingId;
      if (!id) {
        do { id = `${Date.now()}-${Math.random().toString(36).slice(2)}`; } while ((state.catalog || []).some(product => product.id === id));
      }
      const product = { id, name, sku, details, costCents, priceCents, tags, icon, image };
      if (!M.validCatalogProduct(product)) { notify('ข้อมูลสินค้าไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง'); return; }
      const catalog = editingId ? state.catalog.map(item => item.id === editingId ? product : item) : [...(state.catalog || []), product];
      if (commitState({ ...state, catalog })) {
        $('catalog-form').hidden = true; catalogEditingId = null; notify(editingId ? 'แก้ไขสินค้าแล้ว' : 'เพิ่มสินค้าแล้ว');
      }
    } catch (error) {
      notify(error.message || 'ไม่สามารถอ่านรูปภาพได้ กรุณาเลือกไฟล์รูปที่ถูกต้อง');
    } finally { $('catalog-save').disabled = false; }
  });
  $('box-add-product').addEventListener('click', () => {
    const box = selected(), id = $('box-catalog-product').value;
    if (!box || !M.isBox(box) || !(state.catalog || []).some(product => product.id === id) || (box.productIds || []).includes(id)) { notify('ไม่สามารถเพิ่มสินค้านี้ลงกล่องได้'); return; }
    const objects = state.objects.map(item => item.id === box.id ? { ...item, productIds: [...(item.productIds || []), id] } : item);
    if (commitState({ ...state, objects })) notify('เพิ่มสินค้าลงกล่องแล้ว');
  });
  function setZoom(value) {
    targetZoom = Math.max(.6, Math.min(2, value));
    $('zoom-label').textContent = `${Math.round(targetZoom * 100)}%`;
    if (zoomFrame !== null) return;
    let lastTime;
    const step = time => {
      const elapsed = lastTime === undefined ? 16 : Math.min(time - lastTime, 50);
      lastTime = time;
      zoom += (targetZoom - zoom) * (1 - Math.exp(-elapsed / 75));
      if (Math.abs(targetZoom - zoom) < .001) {
        zoom = targetZoom;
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
    render();
  }));
  $('zoom-in').addEventListener('click', () => setZoom(targetZoom + .1));
  $('zoom-out').addEventListener('click', () => setZoom(targetZoom - .1));
  const canvasArea = $('canvas-area');
  canvasArea.addEventListener('wheel', event => { event.preventDefault(); setZoom(targetZoom * Math.exp(-event.deltaY * .0015)); }, { passive: false });
  canvasArea.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch') return;
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (touches.size !== 2) return;
    const [a, b] = [...touches.values()];
    gestureActive = true;
    gesture = { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), zoom: targetZoom, swipeX: (a.x + b.x) / 2 };
    $('product-tooltip').hidden = true;
    document.querySelectorAll('.object.dragging').forEach(element => { element.removeAttribute('transform'); element.classList.remove('dragging'); });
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
    setZoom(gesture.zoom * distance / gesture.distance);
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
  $('warehouse-name').addEventListener('input', event => {
    state.name = event.target.value;
    $('canvas-title').firstChild.textContent = `${state.name || 'โกดังไม่มีชื่อ'} `;
    save();
  });
  $('resize-btn').addEventListener('click', () => {
    const width = Number($('grid-width').value), depth = Number($('grid-depth').value);
    if (!M.canResize(state, width, depth)) {
      notify('ขนาดต้องอยู่ระหว่าง 3–12 ช่อง และต้องไม่มีวัตถุนอกพื้นที่ใหม่');
      return;
    }
    state.width = width; state.depth = depth;
    save(); render(); notify('ปรับขนาดพื้นที่แล้ว');
  });
  $('object-name').addEventListener('input', event => { selected().name = event.target.value; save(); draw(); });
  $('shelf-code').addEventListener('change', event => {
    const item = selected(), code = event.target.value.trim() || `R-${item.id}`;
    if (state.objects.some(object => object.type === 'shelf' && object.id !== item.id && M.shelfCode(object).toLocaleLowerCase() === code.toLocaleLowerCase())) {
      event.target.value = M.shelfCode(item); notify('รหัสชั้นวางนี้มีอยู่แล้ว'); return;
    }
    item.code = code; event.target.value = code; save(); draw();
  });
  $('shelf-level-apply').addEventListener('click', () => {
    const item = selected(), input = $('shelf-level-count'), count = Number(input.value);
    if (input.value === '' || !Number.isInteger(count) || count < 1 || count > 8) { input.value = M.shelfPlacementLevels(item); notify('จำนวนชั้นต้องเป็นจำนวนเต็มตั้งแต่ 1 ถึง 8'); return; }
    if (!M.canResizeShelf(state, { ...item, levelCount: count }, M.sizeOf(item).width, M.sizeOf(item).depth)) {
      input.value = M.shelfPlacementLevels(item); notify('กล่องบนชั้นไม่พอดีกับจำนวนชั้นใหม่ กรุณาย้ายกล่องก่อน'); return;
    }
    item.levelCount = count; save(); render(); notify('ปรับจำนวนชั้นแล้ว');
  });
  $('object-style').addEventListener('change', event => {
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
      if (event.target.value !== 'boxes') delete item.productIds;
    }
    if (item.type === 'structure' && (item.style === 'pillar' || event.target.value === 'pillar')) {
      const toPillar = event.target.value === 'pillar', size = M.sizeOf(item);
      const width = toPillar ? M.shelfCellWidth : Math.ceil(size.width), depth = toPillar ? M.shelfCellWidth : Math.ceil(size.depth);
      const valid = toPillar ? M.canPlaceFine(state, item.x, item.y, item.id, width, depth) : M.canPlace(state, item.x, item.y, item.id, width, depth);
      if (!valid) { event.target.value = item.style; notify('รูปแบบใหม่ไม่พอดีกับตำแหน่งนี้ กรุณาย้ายก่อน'); return; }
      item.width = width; item.depth = depth; delete item.legacyPillar;
    }
    item.style = event.target.value; save(); render();
  });
  $('object-color').addEventListener('input', event => { selected().color = event.target.value; save(); draw(); });
  $('move-btn').addEventListener('click', () => {
    const x = Number($('object-x').value) - 1, y = Number($('object-y').value) - 1;
    const item = selected(), { width, depth } = M.sizeOf(item);
    const valid = M.isFloorBox(item) ? M.canPlaceBoxOnFloor(state, x, y, item.id, item.boxSize, item.legacySize) : M.isPillar(item) ? M.canPlaceFine(state, x, y, item.id, width, depth) : (item.type === 'floor' ? M.canPlaceFloor : M.canPlace)(state, x, y, item.id, width, depth);
    if (!valid) { notify('ตำแหน่งไม่ถูกต้องหรือมีองค์ประกอบอยู่แล้ว'); return; }
    selected().x = x; selected().y = y;
    if (selected().type === 'shelf') moveShelfContents(selected());
    save(); render(); notify('ย้ายองค์ประกอบแล้ว');
  });
  $('rotate-btn').addEventListener('click', () => { selected().rotation = 1 - selected().rotation; save(); draw(); });
  $('object-resize-btn').addEventListener('click', () => {
    const item = selected(), width = Number($('object-width').value), depth = Number($('object-depth').value);
    const valid = M.isPillar(item) ? M.canPlaceFine(state, item.x, item.y, item.id, width, depth) : (item.type === 'floor' ? M.canPlaceFloor : M.canPlace)(state, item.x, item.y, item.id, width, depth);
    if (!valid) { notify('ขนาดไม่ถูกต้อง ทับพื้นที่ประเภทเดียวกัน หรือเกินพื้นที่โกดัง'); return; }
    if (item.type === 'shelf' && !M.canResizeShelf(state, item, width, depth)) { notify('ย้ายกล่องจากช่องที่จะหายไปก่อนลดขนาดชั้นวาง'); return; }
    item.width = width; item.depth = depth; delete item.legacyPillar;
    save(); render(); notify('ปรับขนาดองค์ประกอบแล้ว');
  });
  for (const [id, field] of [['product-sku', 'sku'], ['product-notes', 'notes']]) {
    $(id).addEventListener('input', event => { selected()[field] = event.target.value; save(); });
  }
  $('product-quantity').addEventListener('change', event => {
    const value = Number(event.target.value);
    if (event.target.value === '' || !Number.isSafeInteger(value) || value < 0 || value > 999999999) {
      event.target.value = selected().quantity ?? 0;
      notify('จำนวนต้องเป็นจำนวนเต็มตั้งแต่ 0 ถึง 999999999');
      return;
    }
    selected().quantity = value; save();
  });
  $('box-size').addEventListener('change', event => {
    const item = selected(), size = event.target.value;
    if (state.objects.some(object => object.stackOn === item.id) || (item.shelfId && !M.canPlaceOnShelf(state, item.shelfId, item.level, item.slot, item.id, size, false, item.stackOn)) || (M.isFloorBox(item) && !M.canPlaceBoxOnFloor(state, item.x, item.y, item.id, size))) {
      event.target.value = item.boxSize || 'medium';
      notify('ขนาดไม่พอดีหรือมีกล่องซ้อนอยู่ด้านบน');
      return;
    }
    item.boxSize = size; delete item.legacySize; save(); render();
  });
  $('product-shelf').addEventListener('change', event => { updateLevelOptions(event.target.value); updateSlotOptions(event.target.value); updateSupportOptions(); });
  $('product-level').addEventListener('change', () => updateSupportOptions());
  $('product-support').addEventListener('change', event => {
    const support = state.objects.find(item => item.id === event.target.value);
    if (support) $('product-slot').value = String(support.slot);
  });
  $('product-place-btn').addEventListener('click', () => {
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
    save(); render(); notify('จัดวางสินค้าแล้ว');
  });
  $('delete-btn').addEventListener('click', () => {
    if (state.objects.some(item => item.shelfId === selectedId || item.stackOn === selectedId)) { notify('กรุณาย้ายหรือลบกล่องที่อยู่ด้านบนก่อน'); return; }
    if (selected().productIds?.length && !window.confirm('ลบกล่องและตำแหน่งสินค้าที่เชื่อมอยู่หรือไม่? รายการสินค้าในแค็ตตาล็อกจะยังคงอยู่')) return;
    const objects = state.objects.filter(item => item.id !== selectedId);
    if (commitState({ ...state, objects })) { selectedId = null; render(); notify('ลบองค์ประกอบแล้ว'); }
  });
  $('deselect-btn').addEventListener('click', () => { selectedId = null; render(); });
  $('reset-btn').addEventListener('click', () => {
    if (!window.confirm('แทนที่ผังปัจจุบันด้วยผังตัวอย่างหรือไม่? ตำแหน่งสินค้าที่เชื่อมกับกล่องจะถูกลบ แต่แค็ตตาล็อกสินค้าจะยังคงอยู่')) return;
    const next = { ...M.sample(), catalog: state.catalog || [] };
    if (commitState(next)) { selectedId = null; tool = 'select'; render(); notify('คืนค่าผังตัวอย่างแล้ว'); }
  });
  render();
  document.fonts.ready.then(() => drawShelfLabels());
  if (storageWarning) notify('ไม่สามารถอ่านผังที่บันทึกไว้ได้ กำลังแสดงผังตัวอย่าง');
})();
