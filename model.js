(function (root, factory) {
  const model = factory();
  if (typeof module === 'object' && module.exports) module.exports = model;
  else root.WarehouseModel = model;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const styles = {
    floor: { label: 'พื้นที่พื้น', color: '#b8d9cc', variants: { area: 'พื้นที่พื้น' } },
    shelf: { label: 'ชั้นวางสินค้า', color: '#388997', variants: { rack: 'ชั้นวางมาตรฐาน', tall: 'ชั้นวางสูง', low: 'ชั้นวางเตี้ย' } },
    product: { label: 'สินค้า / พาเลท', color: '#e5ad61', variants: { boxes: 'กล่องสินค้า', pallet: 'พาเลทสินค้า', barrel: 'ถังสินค้า' } },
    structure: { label: 'โครงสร้าง', color: '#9a9fae', variants: { pillar: 'เสา', wall: 'ผนัง', block: 'สิ่งกีดขวาง' } }
  };
  const sample = () => ({
    name: 'โกดังของฉัน', width: 8, depth: 8, gridVersion: 3,
    objects: [
      { id: '1', type: 'shelf', style: 'rack', name: 'ชั้นวาง A', color: '#388997', x: 1, y: 1, rotation: 0, levelCount: 4 },
      { id: '2', type: 'shelf', style: 'tall', name: 'ชั้นวาง B', color: '#388997', x: 3, y: 1, rotation: 0, levelCount: 4 },
      { id: '3', type: 'shelf', style: 'rack', name: 'ชั้นวาง C', color: '#388997', x: 5, y: 1, rotation: 0, levelCount: 4 },
      { id: '4', type: 'product', style: 'boxes', name: 'กล่องสินค้า', color: '#e5ad61', x: 1, y: 4, rotation: 0 },
      { id: '5', type: 'product', style: 'pallet', name: 'พาเลทสินค้า', color: '#dda45e', x: 5, y: 4, rotation: 0 },
      { id: '6', type: 'structure', style: 'pillar', name: 'เสาโกดัง', color: '#9a9fae', x: 7, y: 7, rotation: 0 },
      { id: '7', type: 'product', style: 'boxes', name: 'สินค้าตัวอย่าง A', color: '#e5ad61', x: 1, y: 1, rotation: 0, shelfId: '1', level: 0, slot: 0, boxSize: 'small', sku: 'BOX-001', quantity: 12, notes: '' },
      { id: '8', type: 'product', style: 'boxes', name: 'สินค้าตัวอย่าง B', color: '#df9b4e', x: 1, y: 1, rotation: 0, shelfId: '1', level: 1, slot: 0, boxSize: 'large', sku: 'BOX-002', quantity: 6, notes: '' },
      { id: '9', type: 'product', style: 'boxes', name: 'สินค้าตัวอย่าง C', color: '#e5ad61', x: 3, y: 1, rotation: 0, shelfId: '2', level: 0, slot: 1, boxSize: 'medium', sku: 'BOX-003', quantity: 8, notes: '' },
      { id: 'floor-1', type: 'floor', style: 'area', name: 'พื้นที่ชั้นวาง', color: '#d3e9dd', x: 0, y: 0, width: 7, depth: 3, rotation: 0 },
      { id: 'floor-2', type: 'floor', style: 'area', name: 'พื้นที่สินค้า', color: '#e2e8d2', x: 0, y: 4, width: 7, depth: 3, rotation: 0 }
    ]
  });
  const inBounds = (state, x, y) => Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < state.width && y < state.depth;
  const isPillar = item => item.type === 'structure' && item.style === 'pillar';
  const sizeOf = item => ({ width: item.width ?? (isPillar(item) ? .25 : 1), depth: item.depth ?? (isPillar(item) ? .25 : 1) });
  const shelfCode = item => item.code || `R-${item.id}`;
  const isFloorBox = item => item.type === 'product' && item.style === 'boxes' && !item.shelfId;
  const isBox = item => item.type === 'product' && item.style === 'boxes';
  const catalogIcons = ['📦', '🏷️', '🛒', '🥫', '🧴', '🔧', '👕', '💊'];
  const validImage = image => typeof image === 'string' && image.length <= 300000 && (!image || /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image));
  const validCatalogProduct = product => {
    if (!product || typeof product.id !== 'string' || !product.id ||
        typeof product.name !== 'string' || !product.name.trim() || product.name.length > 80 ||
        typeof product.sku !== 'string' || product.sku.length > 40 ||
        typeof product.details !== 'string' || product.details.length > 500 ||
        !catalogIcons.includes(product.icon) ||
        !Number.isSafeInteger(product.costCents) || product.costCents < 0 || product.costCents > 99999999999 ||
        !Number.isSafeInteger(product.priceCents) || product.priceCents < 0 || product.priceCents > 99999999999 ||
        !Array.isArray(product.tags) || product.tags.length > 12 ||
        !product.tags.every(tag => typeof tag === 'string' && tag.trim() && tag.length <= 40) ||
        new Set(product.tags.map(tag => tag.toLocaleLowerCase())).size !== product.tags.length ||
        (product.barcode !== undefined && (typeof product.barcode !== 'string' || product.barcode.length > 80)) ||
        !validImage(product.image)) return false;
    return true;
  };
  const searchCatalog = (state, query) => {
    const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return (state.catalog || []).filter(product => {
      const text = [product.name, product.sku, product.barcode || '', product.details, ...product.tags].join(' ').toLocaleLowerCase();
      return terms.every(term => text.includes(term));
    });
  };
  const productLocations = (state, productId) => state.objects.filter(item => isBox(item) && item.productIds?.includes(productId));
  const boxQuantity = (box, productId) => box.stock?.find(entry => entry.productId === productId)?.quantity ?? null;
  const validQuantity = value => Number.isSafeInteger(value) && value >= 0 && value <= 999999999;
  function recordMovement(state, movement) {
    const { type, boxId, productId, quantity, unitCents, notes, photo, id, timestamp, location, destinationBoxId, destinationLocation } = movement;
    const box = state.objects.find(item => item.id === boxId && isBox(item));
    const product = (state.catalog || []).find(item => item.id === productId);
    if (!box || !product) return { error: 'ไม่พบกล่องหรือสินค้า' };
    if (!['count', 'purchase', 'sale', 'issue', 'transfer'].includes(type) || !validQuantity(quantity) || (type !== 'count' && quantity === 0)) return { error: 'จำนวนต้องเป็นจำนวนเต็มบวก' };
    if (!Number.isSafeInteger(unitCents) || unitCents < 0 || unitCents > 99999999999 || typeof notes !== 'string' || notes.length > 500 || !validImage(photo) || typeof id !== 'string' || !id || typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp)) || typeof location !== 'string' || !location || location.length > 300) return { error: 'รายละเอียดรายการไม่ถูกต้อง' };
    const linked = (box.productIds || []).includes(productId);
    const before = linked ? boxQuantity(box, productId) : 0;
    if (type !== 'count' && before === null) return { error: 'กรุณานับและกำหนดจำนวนเริ่มต้นของสินค้านี้ก่อน' };
    if (type === 'count' && (!linked || before !== null)) return { error: 'กำหนดจำนวนเริ่มต้นได้เฉพาะสินค้าที่ยังรอนับ' };
    if ((state.movements || []).some(entry => entry.id === id)) return { error: 'รายการนี้ถูกบันทึกแล้ว' };
    if (type === 'transfer') {
      const destination = state.objects.find(item => item.id === destinationBoxId && isBox(item));
      if (!linked || !destination) return { error: 'ไม่พบสินค้าต้นทางหรือกล่องปลายทาง' };
      if (destination.id === box.id) return { error: 'กล่องต้นทางและปลายทางต้องต่างกัน' };
      if (typeof destinationLocation !== 'string' || !destinationLocation || destinationLocation.length > 300) return { error: 'ตำแหน่งปลายทางไม่ถูกต้อง' };
      const destinationLinked = (destination.productIds || []).includes(productId);
      const destinationBefore = destinationLinked ? boxQuantity(destination, productId) : 0;
      if (destinationBefore === null) return { error: 'กรุณานับและกำหนดจำนวนเริ่มต้นในกล่องปลายทางก่อนย้าย' };
      const after = before - quantity, destinationAfter = destinationBefore + quantity;
      if (!validQuantity(after)) return { error: 'สินค้าในกล่องต้นทางไม่เพียงพอ' };
      if (!validQuantity(destinationAfter)) return { error: 'จำนวนในกล่องปลายทางเกินขอบเขตที่รองรับ' };
      const updateBox = (item, value) => ({ ...item, productIds: (item.productIds || []).includes(productId) ? item.productIds : [...(item.productIds || []), productId], stock: [...(item.stock || []).filter(entry => entry.productId !== productId), { productId, quantity: value }] });
      const log = { id, type, timestamp, boxId, productId, productName: product.name, boxName: box.name, location, quantity, before, after, unitCents, notes, photo, destinationBoxId: destination.id, destinationBoxName: destination.name, destinationLocation, destinationBefore, destinationAfter };
      return { state: { ...state, objects: state.objects.map(item => item.id === boxId ? updateBox(item, after) : item.id === destination.id ? updateBox(item, destinationAfter) : item), movements: [...(state.movements || []), log] } };
    }
    const after = type === 'count' ? quantity : type === 'purchase' ? before + quantity : before - quantity;
    if (!validQuantity(after)) return { error: after < 0 ? 'สินค้าในกล่องไม่เพียงพอ' : 'จำนวนเกินขอบเขตที่รองรับ' };
    const updated = { ...box, productIds: linked ? box.productIds : [...(box.productIds || []), productId], stock: [...(box.stock || []).filter(entry => entry.productId !== productId), { productId, quantity: after }] };
    const log = { id, type, timestamp, boxId, productId, productName: product.name, boxName: box.name, location, quantity, before, after, unitCents, notes, photo };
    return { state: { ...state, objects: state.objects.map(item => item.id === boxId ? updated : item), movements: [...(state.movements || []), log] } };
  }
  const floorFootprint = item => {
    if (!isFloorBox(item)) return sizeOf(item);
    const [width, depth] = boxDimensions(item.boxSize, item.legacySize);
    return { width: Math.ceil(width / shelfCellWidth) * shelfCellWidth, depth: Math.ceil(depth / shelfCellWidth) * shelfCellWidth };
  };
  const intersects = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.depth && b.y < a.y + a.depth;
  const floorOccupied = (state, x, y, width, depth, exceptId) => state.objects.some(item =>
    item && item.type !== 'floor' && !item.shelfId && item.id !== exceptId &&
    intersects({ x, y, width, depth }, { x: item.x, y: item.y, ...floorFootprint(item) }));
  const occupied = (state, x, y, exceptId) => state.objects.some(item => {
    return item && item.type !== 'floor' && !item.shelfId && item.id !== exceptId && intersects({ x, y, width: 1, depth: 1 }, { x: item.x, y: item.y, ...floorFootprint(item) });
  });
  const canPlaceFloor = (state, x, y, exceptId, width = 1, depth = 1) => {
    if (!Number.isInteger(width) || !Number.isInteger(depth) || width < 1 || depth < 1 || !inBounds(state, x, y) || !inBounds(state, x + width - 1, y + depth - 1)) return false;
    return !state.objects.some(item => item.type === 'floor' && item.id !== exceptId && x < item.x + sizeOf(item).width && item.x < x + width && y < item.y + sizeOf(item).depth && item.y < y + depth);
  };
  const canPlace = (state, x, y, exceptId, width = 1, depth = 1) => {
    if (!Number.isInteger(width) || !Number.isInteger(depth) || width < 1 || width > 3 || depth < 1 || depth > 3 || !inBounds(state, x, y) || !inBounds(state, x + width - 1, y + depth - 1)) return false;
    return !floorOccupied(state, x, y, width, depth, exceptId);
  };
  const canPlaceFine = (state, x, y, exceptId, width, depth) => {
    if (!Number.isInteger(x / shelfCellWidth) || !Number.isInteger(y / shelfCellWidth) || !Number.isInteger(width / shelfCellWidth) || !Number.isInteger(depth / shelfCellWidth) || width < shelfCellWidth || depth < shelfCellWidth || width > 3 || depth > 3 || x < 0 || y < 0 || x + width > state.width || y + depth > state.depth) return false;
    return !floorOccupied(state, x, y, width, depth, exceptId);
  };
  const canPlaceBoxOnFloor = (state, x, y, exceptId, boxSize = 'medium', legacySize = false) => {
    const { width, depth } = floorFootprint({ type: 'product', style: 'boxes', boxSize, legacySize });
    return canPlaceFine(state, x, y, exceptId, width, depth);
  };
  const canResize = (state, width, depth) => Number.isInteger(width) && Number.isInteger(depth) && width >= 3 && width <= 12 && depth >= 3 && depth <= 12 && state.objects.every(item => item && (item.shelfId || (item.x + floorFootprint(item).width <= width && item.y + floorFootprint(item).depth <= depth)));
  const shelfLevels = shelf => (shelf.levelCount ?? (shelf.style === 'low' ? 3 : 4)) - 1;
  const shelfPlacementLevels = shelf => shelfLevels(shelf) + 1;
  const shelfCellWidth = .25;
  const maxGridRows = 10;
  const shelfColumnCount = shelf => Math.floor((sizeOf(shelf).width - .44 + 1e-9) / (2 * shelfCellWidth)) * 2;
  const shelfRowCount = shelf => Math.floor((sizeOf(shelf).depth - .44 + 1e-9) / shelfCellWidth);
  const shelfSlotCount = shelf => shelfColumnCount(shelf) * shelfRowCount(shelf);
  const shelfGridGeometry = shelf => {
    const columns = shelfColumnCount(shelf), rows = shelfRowCount(shelf);
    return { x: shelf.x + .22, y1: shelf.y + .22, y2: shelf.y + .22 + rows * shelfCellWidth, cellWidth: shelfCellWidth, rows, columns, count: columns * rows };
  };
  const shelfSlots = shelf => {
    const grid = shelfGridGeometry(shelf), slots = [];
    for (let row = 0; row < grid.rows; row++) for (let column = 0; column < grid.columns; column++) slots.push(column * maxGridRows + row);
    return slots;
  };
  const shelfSlotBounds = (shelf, slot) => {
    const grid = shelfGridGeometry(shelf);
    const x1 = grid.x + Math.floor(slot / maxGridRows) * grid.cellWidth;
    const y1 = grid.y1 + (slot % maxGridRows) * grid.cellWidth;
    return { x1, x2: x1 + grid.cellWidth, y1, y2: y1 + grid.cellWidth };
  };
  function boxDimensions(boxSize, legacySize = false) {
    if (legacySize) return { small: [.075, .14, 5], medium: [.11, .19, 8], large: [.14, .24, 12] }[boxSize] ?? [.075, .14, 5];
    return { small: [.18, .18, 5], medium: [.25, .25, 8], '1x2': [.25, .5, 8], '1x3': [.25, .75, 8], large: [.5, .5, 12], '3x3': [.75, .75, 8] }[boxSize] ?? [.25, .25, 8];
  }
  function floorBoxGeometry(item) {
    const [width, depth, height] = boxDimensions(item.boxSize, item.legacySize);
    const footprint = floorFootprint(item);
    const x1 = item.x + (footprint.width - width) / 2, y1 = item.y + (footprint.depth - depth) / 2;
    return { x1, x2: x1 + width, y1, y2: y1 + depth, base: 0, height };
  }
  function shelfGeometry(shelf) {
    const size = sizeOf(shelf), levels = shelfLevels(shelf);
    const step = Math.max(shelf.style === 'tall' ? 95 / 3 : shelf.style === 'low' ? 24 : 73 / 3, shelf.legacyLevelSpacing ?? 0);
    const height = 5 + levels * step;
    const xMargin = shelf.rotation ? .22 : .1, yMargin = shelf.rotation ? .1 : .22;
    return { x1: shelf.x + xMargin, x2: shelf.x + size.width - xMargin, y1: shelf.y + yMargin, y2: shelf.y + size.depth - yMargin, height, levels, step };
  }
  function boxGeometry(shelf, level, slot, boxSize, legacySize = false) {
    const g = shelfGeometry(shelf);
    const dimensions = boxDimensions(boxSize, legacySize);
    const cell = shelfSlotBounds(shelf, slot);
    const centerX = cell.x1 + Math.ceil(dimensions[0] / shelfCellWidth) * shelfCellWidth / 2;
    const centerY = cell.y1 + Math.ceil(dimensions[1] / shelfCellWidth) * shelfCellWidth / 2;
    return { x1: centerX - dimensions[0] / 2, x2: centerX + dimensions[0] / 2, y1: centerY - dimensions[1] / 2, y2: centerY + dimensions[1] / 2, base: level * g.step + 5, height: dimensions[2] };
  }
  function placedBoxGeometry(state, item, seen = new Set()) {
    if (!item || seen.has(item.id)) return null;
    seen.add(item.id);
    const shelf = state.objects.find(object => object.id === item.shelfId && object.type === 'shelf');
    if (!shelf) return null;
    const geometry = boxGeometry(shelf, item.level, item.slot, item.boxSize, item.legacySize);
    if (item.stackOn) {
      const support = state.objects.find(object => object.id === item.stackOn && object.shelfId === item.shelfId && object.level === item.level);
      const base = placedBoxGeometry(state, support, seen);
      if (!base) return null;
      geometry.base = base.base + base.height;
    }
    return geometry;
  }
  const canPlaceOnShelf = (state, shelfId, level, slot, exceptId, boxSize = 'medium', legacySize = false, stackOn = null) => {
    const shelf = state.objects.find(item => item.id === shelfId && item.type === 'shelf');
    if (!shelf || !Number.isInteger(level) || level < 0 || level >= shelfPlacementLevels(shelf) || !Number.isInteger(slot) || slot < 0) return false;
    const grid = shelfGridGeometry(shelf), column = Math.floor(slot / maxGridRows), row = slot % maxGridRows;
    const dimensions = boxDimensions(boxSize, legacySize), width = Math.ceil(dimensions[0] / shelfCellWidth), depth = Math.ceil(dimensions[1] / shelfCellWidth);
    if (column + width > grid.columns || row + depth > grid.rows) return false;
    const candidate = boxGeometry(shelf, level, slot, boxSize, legacySize);
    if (stackOn) {
      const support = state.objects.find(item => item.id === stackOn && item.id !== exceptId && item.shelfId === shelfId && item.level === level);
      const supportBox = placedBoxGeometry(state, support, new Set(exceptId ? [exceptId] : []));
      if (!supportBox || candidate.x1 < supportBox.x1 - 1e-9 || candidate.x2 > supportBox.x2 + 1e-9 || candidate.y1 < supportBox.y1 - 1e-9 || candidate.y2 > supportBox.y2 + 1e-9) return false;
      candidate.base = supportBox.base + supportBox.height;
    }
    if (level < shelfLevels(shelf) && candidate.base + candidate.height > (level + 1) * shelfGeometry(shelf).step + 1e-9) return false;
    return !state.objects.some(item => {
      if (item.id === exceptId || item.shelfId !== shelfId || item.level !== level) return false;
      const otherBox = placedBoxGeometry(state, item);
      if (!otherBox) return true;
      const other = boxDimensions(item.boxSize, item.legacySize), otherColumn = Math.floor(item.slot / maxGridRows), otherRow = item.slot % maxGridRows;
      return candidate.base < otherBox.base + otherBox.height - 1e-9 && otherBox.base < candidate.base + candidate.height - 1e-9 && column < otherColumn + Math.ceil(other[0] / shelfCellWidth) && otherColumn < column + width && row < otherRow + Math.ceil(other[1] / shelfCellWidth) && otherRow < row + depth;
    });
  };
  const firstShelfSlot = (state, shelfId, exceptId, boxSize = 'medium', legacySize = false) => {
    const shelf = state.objects.find(item => item.id === shelfId && item.type === 'shelf');
    if (!shelf) return null;
    for (let level = 0; level < shelfPlacementLevels(shelf); level++) for (const slot of shelfSlots(shelf)) if (canPlaceOnShelf(state, shelfId, level, slot, exceptId, boxSize, legacySize)) return { level, slot };
    return null;
  };
  const canResizeShelf = (state, shelf, width, depth = sizeOf(shelf).depth) => {
    const resized = { ...shelf, width, depth };
    const next = { ...state, objects: state.objects.map(item => item.id === shelf.id ? resized : item) };
    return next.objects.every(box => box.shelfId !== shelf.id || canPlaceOnShelf(next, shelf.id, box.level, box.slot, box.id, box.boxSize, box.legacySize, box.stackOn));
  };
  function migrateLayout(state) {
    if (!state || !Array.isArray(state.objects)) return state;
    if (state.gridVersion !== undefined && state.gridVersion !== 2 && state.gridVersion !== 3) return state;
    let migratedState = state.gridVersion === 3 ? state : { ...state, gridVersion: 3, objects: state.objects.map(item => {
      if (!item) return item;
      let migrated = item;
      if (state.gridVersion === undefined && item.shelfId) migrated = { ...migrated, slot: Math.floor(item.slot / 2) * maxGridRows + item.slot % 2, legacySize: true };
      if (isPillar(item)) migrated = { ...migrated, width: item.width ?? 1, depth: item.depth ?? 1, legacyPillar: true };
      return migrated;
    }) };
    for (const shelf of migratedState.objects) {
      if (!shelf || shelf.type !== 'shelf' || shelf.legacyLevelSpacing !== undefined || shelfLevels(shelf) < 1) continue;
      const oldHeight = shelf.style === 'tall' ? 100 : shelf.style === 'low' ? 53 : 78;
      const oldStep = (oldHeight - 5) / shelfLevels(shelf);
      if (oldStep <= shelfGeometry(shelf).step || canResizeShelf(migratedState, shelf, sizeOf(shelf).width)) continue;
      const preserved = { ...shelf, legacyLevelSpacing: oldStep };
      if (canResizeShelf(migratedState, preserved, sizeOf(shelf).width)) {
        migratedState = { ...migratedState, objects: migratedState.objects.map(item => item === shelf ? preserved : item) };
      }
    }
    return migratedState;
  }
  function validState(state) {
    if (!state || state.gridVersion !== 3 || typeof state.name !== 'string' || state.name.length > 40 || !Array.isArray(state.objects) || !canResize(state, state.width, state.depth)) return false;
    if (state.catalog !== undefined && !Array.isArray(state.catalog)) return false;
    const catalogIds = new Set();
    const barcodes = new Set();
    for (const product of state.catalog || []) {
      if (!validCatalogProduct(product) || catalogIds.has(product.id)) return false;
      catalogIds.add(product.id);
      if (product.barcode) {
        if (barcodes.has(product.barcode)) return false;
        barcodes.add(product.barcode);
      }
    }
    if (state.movements !== undefined && !Array.isArray(state.movements)) return false;
    const movementIds = new Set();
    for (const entry of state.movements || []) {
      if (!entry || typeof entry.id !== 'string' || !entry.id || movementIds.has(entry.id) || !['count', 'purchase', 'sale', 'issue', 'transfer'].includes(entry.type) || typeof entry.timestamp !== 'string' || !Number.isFinite(Date.parse(entry.timestamp)) || !['boxId', 'productId', 'productName', 'boxName', 'location'].every(key => typeof entry[key] === 'string' && entry[key].length <= 300) || !validQuantity(entry.quantity) || (entry.type !== 'count' && entry.quantity === 0) || !(entry.before === null || validQuantity(entry.before)) || !validQuantity(entry.after) || !Number.isSafeInteger(entry.unitCents) || entry.unitCents < 0 || entry.unitCents > 99999999999 || typeof entry.notes !== 'string' || entry.notes.length > 500 || !validImage(entry.photo)) return false;
      if (Object.hasOwn(entry, 'unitCostCents')) return false;
      if (entry.type === 'transfer' && (typeof entry.destinationBoxId !== 'string' || !entry.destinationBoxId || entry.destinationBoxId === entry.boxId || typeof entry.destinationBoxName !== 'string' || entry.destinationBoxName.length > 300 || typeof entry.destinationLocation !== 'string' || !entry.destinationLocation || entry.destinationLocation.length > 300 || !validQuantity(entry.before) || !validQuantity(entry.destinationBefore) || !validQuantity(entry.destinationAfter) || entry.after !== entry.before - entry.quantity || entry.destinationAfter !== entry.destinationBefore + entry.quantity)) return false;
      movementIds.add(entry.id);
    }
    const ids = new Set(), codes = new Set();
    return state.objects.every(item => {
      if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id) || !Object.hasOwn(styles, item.type) || !Object.hasOwn(styles[item.type].variants, item.style) || typeof item.name !== 'string' || item.name.length > 40 || !/^#[0-9a-f]{6}$/i.test(item.color) || (!isFloorBox(item) && !isPillar(item) && !inBounds(state, item.x, item.y)) || ![0, 1].includes(item.rotation)) return false;
      const size = sizeOf(item);
      const maxSize = item.type === 'floor' ? 12 : 3;
      const step = isPillar(item) ? shelfCellWidth : 1;
      if (!Number.isInteger(size.width / step) || size.width < step || size.width > maxSize || !Number.isInteger(size.depth / step) || size.depth < step || size.depth > maxSize || (item.legacyPillar !== undefined && (!isPillar(item) || typeof item.legacyPillar !== 'boolean'))) return false;
      if (item.type === 'shelf') {
        if (item.code !== undefined && (typeof item.code !== 'string' || item.code.length > 24)) return false;
        if (item.levelCount !== undefined && (!Number.isInteger(item.levelCount) || item.levelCount < 1 || item.levelCount > 8)) return false;
        if (item.legacyLevelSpacing !== undefined && (typeof item.legacyLevelSpacing !== 'number' || !Number.isFinite(item.legacyLevelSpacing) || item.legacyLevelSpacing <= 0 || item.legacyLevelSpacing > 95)) return false;
        const code = shelfCode(item).toLocaleLowerCase();
        if (codes.has(code)) return false;
        codes.add(code);
      }
      if (item.type === 'product' && ((item.sku !== undefined && (typeof item.sku !== 'string' || item.sku.length > 40)) || (item.notes !== undefined && (typeof item.notes !== 'string' || item.notes.length > 300)) || (item.quantity !== undefined && (!Number.isSafeInteger(item.quantity) || item.quantity < 0)) || (item.legacySize !== undefined && typeof item.legacySize !== 'boolean') || (item.boxSize !== undefined && !['small', 'medium', '1x2', '1x3', 'large', '3x3'].includes(item.boxSize)))) return false;
      if (item.productIds !== undefined && (!isBox(item) || !Array.isArray(item.productIds) || new Set(item.productIds).size !== item.productIds.length || !item.productIds.every(id => typeof id === 'string' && catalogIds.has(id)))) return false;
      if (item.stock !== undefined && (!isBox(item) || !Array.isArray(item.stock) || new Set(item.stock.map(entry => entry?.productId)).size !== item.stock.length || !item.stock.every(entry => entry && item.productIds?.includes(entry.productId) && validQuantity(entry.quantity)))) return false;
      if (item.shelfId) {
        const shelf = state.objects.find(object => object.id === item.shelfId && object.type === 'shelf');
        if (item.type !== 'product' || item.style !== 'boxes' || !shelf || item.x !== shelf.x || item.y !== shelf.y || (item.legacySize !== undefined && typeof item.legacySize !== 'boolean') || (item.stackOn !== undefined && typeof item.stackOn !== 'string') || !canPlaceOnShelf(state, item.shelfId, item.level, item.slot, item.id, item.boxSize, item.legacySize, item.stackOn)) return false;
      } else {
        if (item.stackOn) return false;
        if (isFloorBox(item) ? !canPlaceBoxOnFloor(state, item.x, item.y, item.id, item.boxSize, item.legacySize) : isPillar(item) ? !canPlaceFine(state, item.x, item.y, item.id, size.width, size.depth) : !(item.type === 'floor' ? canPlaceFloor : canPlace)(state, item.x, item.y, item.id, size.width, size.depth)) return false;
      }
      ids.add(item.id);
      return true;
    });
  }
  return { styles, sample, inBounds, occupied, canPlace, canPlaceFloor, canPlaceFine, canPlaceBoxOnFloor, canResize, validState, validCatalogProduct, validImage, searchCatalog, productLocations, boxQuantity, recordMovement, catalogIcons, sizeOf, floorFootprint, floorBoxGeometry, isFloorBox, isBox, isPillar, shelfCode, shelfLevels, shelfPlacementLevels, shelfGeometry, shelfCellWidth, shelfRowCount, shelfColumnCount, shelfSlotCount, shelfGridGeometry, shelfSlotBounds, shelfSlots, boxGeometry, placedBoxGeometry, canPlaceOnShelf, firstShelfSlot, canResizeShelf, migrateLayout, maxGridRows };
});
