'use strict';

const { randomUUID } = require('node:crypto');
const M = require('../model.js');

const structureRoles = new Set(['system_admin', 'owner', 'manager']);
const costRoles = new Set(['system_admin', 'owner', 'manager']);
const objectFields = ['id', 'type', 'style', 'name', 'color', 'x', 'y', 'rotation', 'width', 'depth', 'code', 'levelCount', 'legacyLevelSpacing', 'legacyPillar', 'shelfId', 'level', 'slot', 'stackOn', 'boxSize', 'legacySize', 'sku', 'quantity', 'notes'];
const productFields = ['id', 'name', 'sku', 'barcode', 'details', 'costCents', 'priceCents', 'tags', 'icon', 'image'];
const movementFields = ['id', 'type', 'timestamp', 'boxId', 'productId', 'productName', 'boxName', 'location', 'quantity', 'before', 'after', 'unitCents', 'notes', 'photo', 'destinationBoxId', 'destinationBoxName', 'destinationLocation', 'destinationBefore', 'destinationAfter'];
const pick = (source, fields) => Object.fromEntries(fields.filter(field => Object.hasOwn(source, field)).map(field => [field, source[field]]));

class InvalidOperation extends Error {}
class ForbiddenOperation extends Error {}

function canPerform(role, operation) {
  if (structureRoles.has(role)) return ['layout', 'catalog', 'assignment', 'purchase', 'sale', 'issue', 'transfer', 'count', 'receive_new'].includes(operation);
  if (role === 'assistant_manager') return ['purchase', 'sale', 'issue', 'transfer', 'count'].includes(operation);
  return role === 'employee' && ['purchase', 'sale', 'issue', 'transfer'].includes(operation);
}

function validImage(image) {
  if (image === '') return true;
  if (typeof image !== 'string' || image.length > 300000) return false;
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(image);
  if (!match) return false;
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > 200 * 1024 || bytes.toString('base64') !== match[2]) return false;
  if (match[1] === 'png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (match[1] === 'jpeg') return bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
}

function validateDemoImport(input) {
  const keysAllowed = (value, fields) => value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => fields.includes(key));
  if (!keysAllowed(input, ['name', 'width', 'depth', 'gridVersion', 'objects', 'catalog', 'movements']) ||
      !Array.isArray(input.objects) || input.objects.length > 500 ||
      (input.catalog !== undefined && (!Array.isArray(input.catalog) || input.catalog.length > 500)) ||
      (input.movements !== undefined && (!Array.isArray(input.movements) || input.movements.length > 2000))) {
    throw new InvalidOperation('ข้อมูลเดโมไม่รองรับหรือมีขนาดใหญ่เกินไป');
  }
  const state = { ...input, catalog: input.catalog || [], movements: input.movements || [] };
  if (!state.objects.every(item => keysAllowed(item, [...objectFields, 'productIds', 'stock']) &&
        typeof item.id === 'string' && item.id.length <= 128 &&
        (item.stock === undefined || Array.isArray(item.stock) && item.stock.every(entry => keysAllowed(entry, ['productId', 'quantity'])))) ||
      !state.catalog.every(item => keysAllowed(item, productFields) && typeof item.id === 'string' && item.id.length <= 128 && validImage(item.image)) ||
      !state.movements.every(item => keysAllowed(item, movementFields) && typeof item.id === 'string' && item.id.length <= 128 && validImage(item.photo))) {
    throw new InvalidOperation('ข้อมูลเดโมมีรูปแบบที่ไม่รองรับ');
  }
  let valid;
  try { valid = M.validState(state); }
  catch (error) {
    if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
    valid = false;
  }
  if (!valid) throw new InvalidOperation('ข้อมูลเดโมไม่ถูกต้องหรือทับกัน');
  return state;
}

function visibleState(state, role) {
  if (costRoles.has(role)) return state;
  return {
    ...state,
    catalog: state.catalog.map(product => { const { costCents, ...visible } = product; return visible; }),
    movements: state.movements.map(entry => {
      const { unitCostCents, ...withoutCost } = entry;
      if (entry.type === 'sale') return withoutCost;
      const { unitCents, ...visible } = withoutCost; return visible;
    })
  };
}

function dashboardSummary(state, role, now = new Date(), unitCosts = {}) {
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const today = date.format(now);
  let knownStock = 0n, unknownLocations = 0, legacyBoxes = 0;
  for (const box of state.objects.filter(M.isBox)) {
    for (const productId of box.productIds || []) {
      const quantity = M.boxQuantity(box, productId);
      if (quantity === null) unknownLocations++;
      else knownStock += BigInt(quantity);
    }
    if (box.quantity > 0) legacyBoxes++;
  }
  let sold = 0n, revenue = 0n, cogs = 0n, salesCount = 0, missingCostCount = 0;
  for (const movement of state.movements) {
    if (movement.type !== 'sale' || date.format(new Date(movement.timestamp)) !== today) continue;
    salesCount++;
    sold += BigInt(movement.quantity);
    revenue += BigInt(movement.quantity) * BigInt(movement.unitCents);
    if (costRoles.has(role)) {
      const cost = Object.hasOwn(unitCosts, movement.id) ? unitCosts[movement.id] : undefined;
      if (!Number.isSafeInteger(cost) || cost < 0 || cost > 99999999999) missingCostCount++;
      else cogs += BigInt(movement.quantity) * BigInt(cost);
    }
  }
  const financial = salesCount && !missingCostCount
    ? { cogsCents: cogs.toString(), profitCents: (revenue - cogs).toString(), missingCostCount }
    : { cogsCents: null, profitCents: null, missingCostCount };
  return {
    asOf: now.toISOString(), timeZone: 'Asia/Bangkok',
    stock: { knownQuantity: knownStock.toString(), unknownLocations, legacyBoxes },
    recordedSales: { quantity: sold.toString(), revenueCents: revenue.toString() },
    ...(costRoles.has(role) ? { financial } : {})
  };
}

function boxLocation(state, box) {
  if (box.shelfId) {
    const shelf = state.objects.find(item => item.id === box.shelfId);
    return `${box.name} · ${M.shelfCode(shelf)} ${shelf.name} · ชั้น ${box.level + 1} · แถว ${box.slot % M.maxGridRows + 1} ช่อง ${Math.floor(box.slot / M.maxGridRows) + 1}`;
  }
  return `${box.name} · พื้นโกดัง · กว้าง ${box.x + 1}, ลึก ${box.y + 1}`;
}

function applyOperation(state, role, operation, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InvalidOperation('ข้อมูลไม่ถูกต้อง');
  if (!canPerform(role, operation)) throw new ForbiddenOperation('ไม่มีสิทธิดำเนินการ');
  let next;
  if (operation === 'receive_new') {
    if (!structureRoles.has(role) || !input.product || input.product.id) throw new InvalidOperation('ไม่มีสิทธิสร้างสินค้าใหม่');
    if (typeof input.product.barcode !== 'string' || !input.product.barcode.trim()) throw new InvalidOperation('ระบุบาร์โค้ดสินค้า');
    const withProduct = applyOperation(state, role, 'catalog', { product: input.product });
    const product = withProduct.catalog[withProduct.catalog.length - 1];
    return applyOperation(withProduct, role, 'purchase', { ...input, productId: product.id });
  } else if (operation === 'layout') {
    if (!structureRoles.has(role) || !input.layout || !Array.isArray(input.layout.objects) || input.layout.objects.length > 500) throw new InvalidOperation('ไม่สามารถแก้โครงสร้างได้');
    const objects = input.layout.objects.map(item => {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || item.id.length > 128) throw new InvalidOperation('องค์ประกอบไม่ถูกต้อง');
      const clean = pick(item, objectFields);
      const old = state.objects.find(existing => existing.id === item.id);
      if (old?.productIds?.length) {
        if (!M.isBox(clean)) throw new InvalidOperation('นำสินค้าออกจากกล่องก่อนเปลี่ยนชนิด');
        clean.productIds = old.productIds;
        clean.stock = old.stock || [];
      }
      return clean;
    });
    if (state.objects.some(old => old.productIds?.length && !objects.some(item => item.id === old.id))) throw new InvalidOperation('นำสินค้าออกจากกล่องก่อนลบ');
    next = { ...state, name: input.layout.name, width: input.layout.width, depth: input.layout.depth, objects };
  } else if (operation === 'catalog') {
    if (!structureRoles.has(role)) throw new InvalidOperation('ไม่สามารถแก้สินค้าได้');
    if (input.removeId) {
      if (M.productLocations(state, input.removeId).length) throw new InvalidOperation('นำสินค้าออกจากทุกกล่องก่อนลบ');
      if (!state.catalog.some(product => product.id === input.removeId)) throw new InvalidOperation('ไม่พบสินค้า');
      next = { ...state, catalog: state.catalog.filter(product => product.id !== input.removeId) };
    } else {
      if (!input.product || typeof input.product !== 'object') throw new InvalidOperation('ข้อมูลสินค้าไม่ถูกต้อง');
      const product = pick(input.product, productFields);
      if (!product.id) product.id = randomUUID();
      else if (!state.catalog.some(existing => existing.id === product.id)) throw new InvalidOperation('ไม่พบสินค้าที่แก้ไข');
      const barcode = product.barcode?.trim().toLocaleLowerCase();
      if (barcode && state.catalog.some(existing => existing.id !== product.id && existing.barcode?.trim().toLocaleLowerCase() === barcode)) {
        throw new InvalidOperation('บาร์โค้ดนี้มีอยู่ในแค็ตตาล็อกแล้ว กรุณาเลือกสินค้าเดิม');
      }
      if (!M.validCatalogProduct(product) || !validImage(product.image)) throw new InvalidOperation('ข้อมูลสินค้าไม่ถูกต้อง');
      next = { ...state, catalog: [...state.catalog.filter(existing => existing.id !== product.id), product] };
    }
  } else if (operation === 'assignment') {
    if (!structureRoles.has(role)) throw new InvalidOperation('ไม่สามารถแก้การเชื่อมสินค้าได้');
    const box = state.objects.find(item => item.id === input.boxId && M.isBox(item));
    if (!box || !state.catalog.some(product => product.id === input.productId)) throw new InvalidOperation('ไม่พบกล่องหรือสินค้า');
    const linked = (box.productIds || []).includes(input.productId);
    if (input.mode === 'add' && !linked) {
      const changed = { ...box, productIds: [...(box.productIds || []), input.productId], stock: [...(box.stock || []), { productId: input.productId, quantity: 0 }] };
      next = { ...state, objects: state.objects.map(item => item.id === box.id ? changed : item) };
    } else if (input.mode === 'remove' && linked && M.boxQuantity(box, input.productId) === 0) {
      const changed = { ...box, productIds: box.productIds.filter(id => id !== input.productId), stock: (box.stock || []).filter(entry => entry.productId !== input.productId) };
      next = { ...state, objects: state.objects.map(item => item.id === box.id ? changed : item) };
    } else throw new InvalidOperation('นำสินค้าออกได้เมื่อยอดเป็น 0 เท่านั้น หรือสินค้าเชื่อมอยู่แล้ว');
  } else if (['purchase', 'sale', 'issue', 'transfer', 'count'].includes(operation)) {
    if (operation === 'count' && !['system_admin', 'owner', 'manager', 'assistant_manager'].includes(role)) throw new InvalidOperation('ไม่มีสิทธินับยอด');
    const box = state.objects.find(item => item.id === input.boxId && M.isBox(item));
    const product = state.catalog.find(item => item.id === input.productId);
    const destination = state.objects.find(item => item.id === input.destinationBoxId && M.isBox(item));
    if (!box || !product) throw new InvalidOperation('ไม่พบกล่องหรือสินค้า');
    if (!validImage(input.photo || '')) throw new InvalidOperation('รูปภาพไม่ถูกต้อง');
    const unitCents = operation === 'purchase'
      ? (costRoles.has(role) && input.unitCents !== undefined ? input.unitCents : product.costCents)
      : operation === 'sale' ? (input.unitCents ?? product.priceCents) : 0;
    const result = M.recordMovement(state, { type: operation, boxId: box.id, productId: product.id,
      destinationBoxId: destination?.id, quantity: input.quantity, unitCents, notes: input.notes || '', photo: input.photo || '',
      id: randomUUID(), timestamp: new Date().toISOString(), location: boxLocation(state, box),
      destinationLocation: destination ? boxLocation(state, destination) : undefined });
    if (result.error) throw new InvalidOperation(result.error);
    next = result.state;
  } else throw new InvalidOperation('ไม่รองรับรายการนี้');
  if (!M.validState(next)) throw new InvalidOperation('ข้อมูลโกดังไม่ถูกต้องหรือทับกัน');
  return next;
}

module.exports = { applyOperation, validateDemoImport, visibleState, dashboardSummary, InvalidOperation, ForbiddenOperation };
