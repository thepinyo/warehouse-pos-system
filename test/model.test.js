const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../model.js');

test('placement rejects occupied and out-of-bounds cells, but permits the selected object', () => {
  const state = model.sample();
  assert.equal(model.canPlace(state, 1, 1), false);
  assert.equal(model.canPlace(state, 1, 1, '1'), true);
  assert.equal(model.canPlace(state, 0, 0), true);
  assert.equal(model.canPlace(state, -1, 0), false);
  assert.equal(model.canPlace(state, 8, 0), false);
  assert.equal(model.canPlace(state, 0.5, 0), false);
});

test('resizing preserves all objects and enforces the supported dimensions', () => {
  const state = model.sample();
  assert.equal(model.canResize(state, 12, 12), true);
  assert.equal(model.canResize(state, 7, 8), false);
  assert.equal(model.canResize(state, 8, 7), false);
  assert.equal(model.canResize(state, 13, 8), false);
  assert.equal(model.canResize(state, 8, 3.5), false);
});

test('saved layouts are validated before use', () => {
  const state = model.sample();
  assert.equal(model.validState(state), true);
  assert.equal(model.validState({ ...state, objects: [...state.objects, { ...state.objects[0], id: 'duplicate-cell' }] }), false);
  assert.equal(model.validState({ ...state, objects: [{ ...state.objects[0], style: 'unknown' }] }), false);
  assert.equal(model.validState({ ...state, objects: [{ ...state.objects[0], color: 'invalid' }] }), false);
  assert.equal(model.validState({ ...state, objects: [{ ...state.objects[0], x: 8 }] }), false);
  assert.equal(model.validState({ ...state, objects: [null] }), false);
});

test('multi-cell objects cannot overlap or extend outside the warehouse', () => {
  const state = model.sample();
  assert.equal(model.canPlace(state, 0, 0, undefined, 2, 2), false);
  assert.equal(model.canPlace(state, 6, 6, undefined, 2, 2), false);
  assert.equal(model.canPlace(state, 7, 0, undefined, 2, 1), false);
  assert.equal(model.canPlace(state, 1, 1, '1', 2, 2), true);
  state.objects[0].width = 2;
  state.objects[0].depth = 2;
  assert.equal(model.canPlace(state, 2, 2), false);
  assert.equal(model.validState(state), true);
  state.objects[0].width = 4;
  assert.equal(model.validState(state), false);
});

test('shelf slots allow independent boxes but reject overlap and invalid levels', () => {
  const state = model.sample();
  assert.equal(model.canPlaceOnShelf(state, '1', 0, 0), false);
  assert.equal(model.canPlaceOnShelf(state, '1', 0, 0, '7'), true);
  assert.equal(model.canPlaceOnShelf(state, '1', 0, 1), true);
  assert.equal(model.canPlaceOnShelf(state, '1', 4, 0), false);
  assert.equal(model.canPlaceOnShelf(state, '4', 0, 0), false);
  assert.equal(model.validState(state), true);
  assert.equal(model.validState({ ...state, objects: state.objects.map(item => item.id === '8' ? { ...item, level: 0, slot: 0 } : item) }), false);
  assert.equal(model.validState({ ...state, objects: state.objects.filter(item => item.id !== '1') }), false);
  assert.equal(model.validState({ ...state, objects: state.objects.map(item => item.id === '7' ? { ...item, quantity: -1 } : item) }), false);
});

test('valid box placements fit within the shelf and below the next level', () => {
  for (const style of ['low', 'rack', 'tall']) for (const rotation of [0, 1]) for (const width of [1, 3]) for (const depth of [1, 3]) {
    const shelf = { x: 2, y: 1, style, rotation, width, depth };
    const g = model.shelfGeometry(shelf);
    const state = { objects: [{ ...shelf, id: 's', type: 'shelf' }] };
    for (let level = 0; level < g.levels; level++) for (const slot of model.shelfSlots(shelf)) for (const size of ['small', 'medium', 'large']) {
      if (!model.canPlaceOnShelf(state, 's', level, slot, undefined, size)) continue;
      const b = model.boxGeometry(shelf, level, slot, size);
      const cell = model.shelfSlotBounds(shelf, slot);
      assert.ok(b.x1 >= cell.x1 - 1e-9 && b.x2 <= cell.x1 + (size === 'large' ? .5 : .25) + 1e-9);
      assert.ok(b.y1 >= cell.y1 - 1e-9 && b.y2 <= cell.y1 + (size === 'large' ? .5 : .25) + 1e-9);
      assert.ok(b.x1 >= g.x1 && b.x2 <= g.x2);
      assert.ok(b.y1 >= g.y1 && b.y2 <= g.y2);
      assert.ok(b.base >= level * g.step + 5);
      assert.ok(b.base + b.height < (level + 1) * g.step);
    }
  }
});

test('shelf width changes slot count without changing box or cell dimensions', () => {
  const state = model.sample(), shelf = state.objects[0];
  const dimensions = box => [box.x2 - box.x1, box.y2 - box.y1, box.height];
  const one = model.boxGeometry(shelf, 0, 0, 'medium');
  const wideShelf = { ...shelf, width: 3, depth: 3, rotation: 1, style: 'tall' };
  const wide = model.boxGeometry(wideShelf, 0, 0, 'medium');
  dimensions(one).forEach((value, i) => assert.ok(Math.abs(value - dimensions(wide)[i]) < 1e-9));
  assert.equal(model.shelfSlotCount(shelf), 4);
  assert.equal(model.shelfSlotCount(wideShelf), 100);
  const grid = model.shelfGridGeometry(shelf), wideGrid = model.shelfGridGeometry(wideShelf);
  assert.equal(grid.cellWidth, wideGrid.cellWidth);
  assert.ok(wideGrid.rows > grid.rows);
  assert.ok(model.boxGeometry(shelf, 0, 0, 'large').height > one.height);
  state.objects[0].width = 2;
  state.objects[6].slot = 40;
  assert.equal(model.validState(state), true);
  assert.equal(model.canResizeShelf(state, state.objects[0], 1), false);
  assert.equal(model.canResizeShelf(state, state.objects[0], 2), true);
  assert.equal(model.canPlaceOnShelf(state, '1', 0, 40, '7'), true);
  assert.equal(model.canPlaceOnShelf(state, '1', 0, 60), false);
});

test('square grid has two independent box positions per row', () => {
  const state = model.sample(), shelf = state.objects[0];
  const first = model.shelfSlotBounds(shelf, 0), second = model.shelfSlotBounds(shelf, 10), nextRow = model.shelfSlotBounds(shelf, 1);
  const defaultBox = model.boxGeometry(shelf, 0, 0, 'medium');
  assert.ok(Math.abs((defaultBox.x2 - defaultBox.x1) - (first.x2 - first.x1)) < 1e-9);
  assert.ok(Math.abs((defaultBox.y2 - defaultBox.y1) - (first.y2 - first.y1)) < 1e-9);
  assert.ok(Math.abs((first.x2 - first.x1) - (first.y2 - first.y1)) < 1e-9);
  assert.equal(first.y1, second.y1);
  assert.ok(Math.abs(first.x2 - second.x1) < 1e-9);
  assert.ok(Math.abs(first.y2 - nextRow.y1) < 1e-9);
  assert.equal(model.canPlaceOnShelf(state, '1', 0, 10), true);
  state.objects.push({ ...state.objects[6], id: 'second', slot: 10 });
  assert.equal(model.validState(state), true);
  for (const size of ['small', 'medium']) {
    const a = model.boxGeometry(shelf, 0, 0, size), b = model.boxGeometry(shelf, 0, 10, size);
    assert.ok(a.x2 <= b.x1 + 1e-9);
  }
});

test('depth slots and large boxes enforce boundaries and cross-cell collisions', () => {
  const state = model.sample(), shelf = state.objects[0];
  shelf.depth = 2;
  assert.equal(model.shelfRowCount(shelf), 6);
  state.objects[6].slot = 5;
  assert.equal(model.validState(state), true);
  assert.equal(model.canResizeShelf(state, shelf, 1, 1), false);
  assert.equal(model.canPlaceOnShelf(state, '1', 0, 5, '7'), true);
  assert.equal(model.canPlaceOnShelf(state, '1', 0, 6), false);
  assert.equal(model.canPlaceOnShelf(state, '1', 0, 4, undefined, 'large'), false);
  assert.equal(model.canPlaceOnShelf(state, '1', 0, 2, undefined, 'large'), true);
  state.objects.push({ ...state.objects[6], id: 'large', slot: 2, boxSize: 'large' });
  assert.equal(model.canPlaceOnShelf(state, '1', 0, 13), false);
  assert.equal(model.canPlaceOnShelf(state, '1', 0, 14), true);
  assert.equal(model.validState(state), true);
});

test('legacy saved layouts migrate slots and preserve existing box dimensions', () => {
  const old = model.sample();
  delete old.gridVersion;
  old.objects.find(item => item.id === '8').slot = 1;
  const migrated = model.migrateLayout(old);
  assert.equal(model.validState(migrated), true);
  assert.equal(migrated.objects.find(item => item.id === '8').slot, 1);
  assert.equal(migrated.objects.find(item => item.id === '8').legacySize, true);
  const shelf = migrated.objects[0], box = model.boxGeometry(shelf, 1, 1, 'large', true);
  assert.ok(Math.abs(box.x2 - box.x1 - .14) < 1e-9);
});

test('custom footprints cannot exceed the shelf or overlap occupied cells', () => {
  const state = model.sample(), shelf = state.objects[2];
  shelf.width = 2; shelf.depth = 2;
  assert.equal(model.canPlaceOnShelf(state, shelf.id, 0, 0, undefined, '3x3'), true);
  assert.equal(model.canPlaceOnShelf(state, shelf.id, 0, 45, undefined, '3x3'), false);
  assert.equal(model.canPlaceOnShelf(state, shelf.id, 0, 5, undefined, '1x2'), false);
  state.objects.push({ id: 'wide', type: 'product', style: 'boxes', name: 'wide', color: '#e5ad61', x: shelf.x, y: shelf.y, rotation: 0, shelfId: shelf.id, level: 0, slot: 0, boxSize: '1x3' });
  assert.equal(model.validState(state), true);
  assert.equal(model.canPlaceOnShelf(state, shelf.id, 0, 2), false);
  assert.equal(model.canPlaceOnShelf(state, shelf.id, 0, 3), true);
});

test('stacking requires full support and headroom and cannot form cycles', () => {
  const state = model.sample(), shelf = state.objects[2];
  const base = { id: 'base', type: 'product', style: 'boxes', name: 'base', color: '#e5ad61', x: shelf.x, y: shelf.y, rotation: 0, shelfId: shelf.id, level: 0, slot: 0, boxSize: 'medium' };
  state.objects.push(base);
  assert.equal(model.canPlaceOnShelf(state, shelf.id, 0, 0, undefined, 'medium', false, 'base'), true);
  assert.equal(model.canPlaceOnShelf(state, shelf.id, 0, 0, undefined, '1x2', false, 'base'), false);
  const top = { ...base, id: 'top', name: 'top', stackOn: 'base' };
  state.objects.push(top);
  assert.equal(model.validState(state), true);
  assert.equal(model.placedBoxGeometry(state, top).base, model.placedBoxGeometry(state, base).base + 8);
  assert.equal(model.canPlaceOnShelf(state, shelf.id, 0, 0, undefined, 'medium', false, 'top'), false);
  assert.equal(model.canPlaceOnShelf(state, shelf.id, 0, 0, 'base', 'medium', false, 'top'), false);
  assert.equal(model.validState({ ...state, objects: state.objects.filter(item => item.id !== 'base') }), false);
});

test('topmost shelf supports boxes and stacks with footprint and collision checks', () => {
  for (const style of ['low', 'rack', 'tall']) {
    const state = model.sample(), shelf = state.objects[2];
    shelf.style = style;
    const level = model.shelfLevels(shelf);
    const box = { id: 'top-base', type: 'product', style: 'boxes', name: 'base', color: '#e5ad61', x: shelf.x, y: shelf.y, rotation: 0, shelfId: shelf.id, level, slot: 0, boxSize: 'medium' };
    assert.equal(model.canPlaceOnShelf(state, shelf.id, level, 0, undefined, 'medium'), true);
    assert.equal(model.canPlaceOnShelf(state, shelf.id, level, 11, undefined, '1x2'), false);
    state.objects.push(box);
    assert.equal(model.placedBoxGeometry(state, box).base, model.shelfGeometry(shelf).height);
    assert.equal(model.canPlaceOnShelf(state, shelf.id, level, 0), false);
    assert.equal(model.canPlaceOnShelf(state, shelf.id, level, 0, undefined, 'medium', false, box.id), true);
    state.objects.push({ ...box, id: 'top-stack', stackOn: box.id });
    assert.equal(model.validState(state), true);
    assert.equal(model.canPlaceOnShelf(state, shelf.id, level, 0, undefined, '1x2', false, box.id), false);
  }
});

test('floor areas can be edited independently under objects without overlapping each other', () => {
  const state = model.sample();
  state.objects = state.objects.filter(item => item.type !== 'floor');
  const floor = { id: 'floor-a', type: 'floor', style: 'area', name: 'A', color: '#b8d9cc', x: 0, y: 0, width: 3, depth: 3, rotation: 0 };
  state.objects.push(floor);
  assert.equal(model.validState(state), true);
  assert.equal(model.canPlace(state, 0, 0), true);
  assert.equal(model.canPlaceFloor(state, 2, 2), false);
  assert.equal(model.canPlaceFloor(state, 3, 0, undefined, 2, 3), true);
  assert.equal(model.canPlaceFloor(state, 7, 0, undefined, 2, 1), false);
  assert.equal(model.canPlaceFloor(state, 0, 0, floor.id, 4, 3), true);
  state.objects.push({ ...floor, id: 'floor-b', x: 3, width: 2 });
  assert.equal(model.validState(state), true);
  assert.equal(model.canPlaceFloor(state, 0, 0, floor.id, 4, 3), false);
  assert.equal(model.canResize(state, 4, 8), false);
  state.objects.find(item => item.id === 'floor-b').color = '#123456';
  assert.equal(model.validState(state), true);
});

test('shelf codes remain stable for old layouts and must be unique', () => {
  const state = model.sample();
  assert.equal(model.shelfCode(state.objects[0]), 'R-1');
  state.objects[0].code = 'A-01';
  state.objects[1].code = 'a-01';
  assert.equal(model.validState(state), false);
  state.objects[1].code = 'A-02';
  assert.equal(model.validState(state), true);
});

test('floor boxes use the shelf grid and retain physical dimensions and collision bounds', () => {
  const state = model.sample(), shelf = state.objects[2];
  shelf.width = 2; shelf.depth = 2;
  for (const size of ['small', 'medium', '1x2', '1x3', 'large', '3x3']) {
    const box = { id: 'moved', type: 'product', style: 'boxes', name: 'box', color: '#e5ad61', rotation: 0, x: .25, y: .5, boxSize: size };
    const floor = model.floorBoxGeometry(box), onShelf = model.boxGeometry(shelf, 0, 0, size);
    for (const key of ['height']) assert.equal(floor[key], onShelf[key]);
    for (const [a, b] of [['x1', 'x2'], ['y1', 'y2']]) assert.ok(Math.abs((floor[b] - floor[a]) - (onShelf[b] - onShelf[a])) < 1e-9);
    assert.equal(model.canPlaceBoxOnFloor(state, box.x, box.y, undefined, size), true);
  }
  const box = { id: 'moved', type: 'product', style: 'boxes', name: 'box', color: '#e5ad61', rotation: 0, x: .25, y: .5, boxSize: '1x3' };
  state.objects.push(box);
  assert.equal(model.validState(state), true);
  assert.equal(model.canPlaceBoxOnFloor(state, .25, .75), false);
  assert.equal(model.canPlaceBoxOnFloor(state, .5, .5), true);
  assert.equal(model.canPlaceBoxOnFloor(state, .3, .5), false);
  assert.equal(model.canPlaceBoxOnFloor(state, 7.75, 7.75, undefined, '1x2'), false);
  assert.equal(model.canPlace(state, 0, 0), false);
  assert.equal(model.canPlaceBoxOnFloor(state, 1, 1), false);
  assert.equal(model.canPlaceBoxOnFloor(state, .25, .5, box.id, '3x3'), true);
  assert.equal(model.canPlaceBoxOnFloor(state, .5, .5, box.id, '3x3'), false);
  assert.equal(model.canResize(state, 3, 3), false);
});

test('pillars default to one fine grid cell and can be moved and resized without overlap', () => {
  const state = model.sample(), pillar = state.objects.find(item => item.id === '6');
  assert.deepEqual(model.sizeOf(pillar), { width: model.shelfCellWidth, depth: model.shelfCellWidth });
  assert.equal(model.canPlaceFine(state, 2.25, 4.5, pillar.id, .25, .25), true);
  assert.equal(model.canPlaceFine(state, 2.3, 4.5, pillar.id, .25, .25), false);
  assert.equal(model.canPlaceFine(state, 7.75, 7.75, pillar.id, .5, .25), false);
  assert.equal(model.canPlaceFine(state, .75, 1, pillar.id, .5, .25), false);
  pillar.x = 2.25; pillar.y = 4.5; pillar.width = .5; pillar.depth = .75;
  assert.equal(model.validState(state), true);
  assert.equal(model.canPlaceBoxOnFloor(state, 2.5, 5), false);
  assert.equal(model.canPlace(state, 2, 4), false);
});

test('migration preserves previously saved pillar footprints and appearance', () => {
  const old = model.sample();
  old.gridVersion = 2;
  const migrated = model.migrateLayout(old), pillar = migrated.objects.find(item => item.id === '6');
  assert.equal(migrated.gridVersion, 3);
  assert.deepEqual(model.sizeOf(pillar), { width: 1, depth: 1 });
  assert.equal(pillar.legacyPillar, true);
  assert.equal(model.validState(migrated), true);
  const unchanged = model.migrateLayout(migrated);
  assert.equal(unchanged, migrated);
});

test('configurable shelf levels preserve placement and reject invalid reductions', () => {
  const state = model.sample(), shelf = state.objects[2];
  assert.equal(model.shelfPlacementLevels(shelf), 4);
  assert.equal(model.shelfPlacementLevels({ style: 'low' }), 3);
  assert.equal(model.shelfPlacementLevels({ style: 'low', levelCount: 4 }), 4);
  for (const count of [1, 2, 4, 8]) {
    shelf.levelCount = count;
    assert.equal(model.shelfPlacementLevels(shelf), count);
    assert.ok(Number.isFinite(model.shelfGeometry(shelf).step));
    assert.equal(model.canPlaceOnShelf(state, shelf.id, count - 1, 0), true);
    assert.equal(model.canPlaceOnShelf(state, shelf.id, count, 0), false);
  }
  shelf.levelCount = 4;
  state.objects.push({ id: 'upper', type: 'product', style: 'boxes', name: 'box', color: '#e5ad61', rotation: 0, x: shelf.x, y: shelf.y, shelfId: shelf.id, level: 3, slot: 0, boxSize: 'medium' });
  assert.equal(model.validState(state), true);
  assert.equal(model.canResizeShelf(state, { ...shelf, levelCount: 3 }, 1, 1), false);
  assert.equal(model.canResizeShelf(state, { ...shelf, levelCount: 5 }, 1, 1), true);
  assert.equal(model.validState({ ...state, objects: state.objects.map(item => item.id === shelf.id ? { ...item, levelCount: 0 } : item) }), false);
  assert.equal(model.validState({ ...state, objects: state.objects.map(item => item.id === shelf.id ? { ...item, levelCount: 2.5 } : item) }), false);
});

test('adding levels preserves spacing, existing box heights, and grows the rack', () => {
  for (const style of ['low', 'rack', 'tall']) {
    const shelf = { ...model.sample().objects[2], style, levelCount: 1 };
    const first = model.shelfGeometry(shelf);
    for (const count of [2, 4, 8]) {
      const enlarged = { ...shelf, levelCount: count }, geometry = model.shelfGeometry(enlarged);
      assert.equal(geometry.step, first.step);
      assert.equal(geometry.height, first.height + (count - 1) * first.step);
      for (let level = 0; level < count; level++) {
        assert.equal(model.boxGeometry(enlarged, level, 0, 'medium').base, 5 + level * first.step);
      }
    }
    assert.equal(model.shelfGeometry({ ...shelf, levelCount: 4 }).height, style === 'low' ? 77 : style === 'rack' ? 78 : 100);
  }
});

test('older layouts with tall stacks retain their spacing and survive save and load', () => {
  const state = model.sample(), shelf = state.objects[2];
  shelf.levelCount = 2;
  const base = { id: 'legacy-base', type: 'product', style: 'boxes', name: 'box', color: '#e5ad61', rotation: 0, x: shelf.x, y: shelf.y, shelfId: shelf.id, level: 0, slot: 0, boxSize: 'large' };
  state.objects.push(base, { ...base, id: 'legacy-top', stackOn: base.id });
  assert.equal(model.validState(state), false);
  const migrated = model.migrateLayout(state);
  const restoredShelf = migrated.objects.find(item => item.id === shelf.id);
  assert.equal(restoredShelf.legacyLevelSpacing, 73);
  assert.equal(model.validState(migrated), true);
  assert.equal(model.shelfGeometry({ ...restoredShelf, levelCount: 3 }).step, 73);
  assert.equal(model.canResizeShelf(migrated, { ...restoredShelf, levelCount: 3 }, 1, 1), true);
  const loaded = model.migrateLayout(JSON.parse(JSON.stringify(migrated)));
  assert.equal(model.validState(loaded), true);
  assert.equal(model.placedBoxGeometry(loaded, loaded.objects.find(item => item.id === 'legacy-top')).base, 17);
});

test('catalog products are searchable and their boxes retain locations across serialization', () => {
  const state = model.sample();
  const product = { id: 'p1', name: 'น้ำดื่ม', sku: 'DRINK-01', details: 'ขวดเล็ก', costCents: 500, priceCents: 1250, tags: ['เครื่องดื่ม', 'เย็น'], icon: '📦', image: '' };
  const second = { ...product, id: 'p2', name: 'ขนม', sku: 'SNACK-01', details: 'ถุงใหญ่', tags: ['อาหาร'] };
  state.catalog = [product, second];
  state.objects.find(item => item.id === '7').productIds = ['p1', 'p2'];
  state.objects.find(item => item.id === '4').productIds = ['p1'];
  assert.equal(model.validState(state), true);
  for (const query of ['น้ำดื่ม', 'drink-01', 'ขวดเล็ก', 'เย็น', 'drink เย็น']) assert.deepEqual(model.searchCatalog(state, query).map(item => item.id), ['p1']);
  assert.deepEqual(model.productLocations(state, 'p1').map(box => box.id), ['4', '7']);
  assert.deepEqual(model.productLocations(state, 'p2').map(box => box.id), ['7']);
  const saved = model.migrateLayout(JSON.parse(JSON.stringify(state)));
  assert.equal(model.validState(saved), true);
  saved.objects.find(item => item.id === '7').productIds = ['p2'];
  assert.deepEqual(model.productLocations(saved, 'p1').map(box => box.id), ['4']);
  assert.equal(model.validState({ ...saved, catalog: [second] }), false);
  assert.equal(model.validState(model.migrateLayout(model.sample())), true);
});

test('catalog validation rejects bad prices, images and orphaned or duplicate links', () => {
  const state = model.sample();
  const product = { id: 'p', name: 'สินค้า', sku: '', details: '', costCents: 0, priceCents: 1, tags: ['ใหม่'], icon: '📦', image: '' };
  state.catalog = [product];
  const box = state.objects.find(item => item.id === '4');
  box.productIds = ['p'];
  assert.equal(model.validState(state), true);
  for (const change of [{ costCents: -1 }, { priceCents: 0.1 }, { priceCents: Infinity }, { name: ' ' }, { image: 'https://example.com/image.png' }, { image: 'data:image/svg+xml;base64,AAAA' }, { tags: ['ใหม่', 'ใหม่'] }]) {
    assert.equal(model.validCatalogProduct({ ...product, ...change }), false);
  }
  assert.equal(model.validCatalogProduct({ ...product, image: 'data:image/png;base64,AAAA' }), true);
  box.productIds = ['p', 'p'];
  assert.equal(model.validState(state), false);
  box.productIds = ['missing'];
  assert.equal(model.validState(state), false);
  box.productIds = ['p']; box.style = 'pallet';
  assert.equal(model.validState(state), false);
});

test('legacy links remain uncounted until explicitly initialized, then movements update balances atomically', () => {
  const state = model.sample();
  state.catalog = [{ id: 'p', name: 'สินค้า', sku: 'A', barcode: '12345', details: '', costCents: 0, priceCents: 100, tags: [], icon: '📦', image: '' }];
  const box = state.objects.find(item => item.id === '7');
  box.quantity = 99; box.productIds = ['p'];
  assert.equal(model.boxQuantity(box, 'p'), null);
  const base = { boxId: box.id, productId: 'p', unitCents: 100, notes: '', photo: '', timestamp: '2026-01-01T00:00:00.000Z', location: 'R-1', id: 'm1' };
  assert.ok(model.recordMovement(state, { ...base, type: 'purchase', quantity: 3 }).error);
  let result = model.recordMovement(state, { ...base, type: 'count', quantity: 4 });
  assert.equal(model.boxQuantity(result.state.objects.find(item => item.id === box.id), 'p'), 4);
  assert.equal(result.state.movements[0].before, null);
  assert.equal(model.boxQuantity(box, 'p'), null);
  assert.ok(model.recordMovement(result.state, { ...base, id: 'm2', type: 'count', quantity: 8 }).error);
  result = model.recordMovement(result.state, { ...base, id: 'm2', type: 'purchase', quantity: 3 });
  result = model.recordMovement(result.state, { ...base, id: 'm3', type: 'sale', quantity: 2 });
  result = model.recordMovement(result.state, { ...base, id: 'm4', type: 'issue', quantity: 1 });
  assert.equal(model.boxQuantity(result.state.objects.find(item => item.id === box.id), 'p'), 4);
  assert.ok(model.recordMovement(result.state, { ...base, id: 'm5', type: 'sale', quantity: 5 }).error);
  assert.ok(model.recordMovement(result.state, { ...base, id: 'm5', type: 'issue', quantity: 0 }).error);
  assert.equal(result.state.movements.length, 4);
  assert.equal(model.validState(model.migrateLayout(JSON.parse(JSON.stringify(result.state)))), true);
  assert.deepEqual(model.searchCatalog(result.state, '12345').map(item => item.id), ['p']);
});

test('receiving into a new box starts at zero and validates quantities and barcodes', () => {
  const state = model.sample();
  state.catalog = [{ id: 'p', name: 'สินค้า', sku: '', barcode: '123', details: '', costCents: 0, priceCents: 0, tags: [], icon: '📦', image: '' }];
  const base = { id: 'm', timestamp: '2026-01-01T00:00:00.000Z', boxId: '4', productId: 'p', type: 'purchase', quantity: 5, unitCents: 50, notes: '', photo: '', location: 'พื้น' };
  const result = model.recordMovement(state, base);
  assert.equal(model.boxQuantity(result.state.objects.find(item => item.id === '4'), 'p'), 5);
  assert.equal(result.state.movements[0].before, 0);
  assert.equal(model.validState(result.state), true);
  assert.equal(model.validState({ ...state, catalog: [...state.catalog, { ...state.catalog[0], id: 'p2' }] }), false);
  assert.ok(model.recordMovement(state, { ...base, quantity: -1 }).error);
  assert.ok(model.recordMovement(state, { ...base, quantity: 1.5 }).error);
});

test('transfers conserve stock, preserve product metadata, and record both endpoints', () => {
  const state = model.sample();
  const product = { id: 'p', name: 'สินค้า', sku: 'A', details: '', costCents: 500, priceCents: 900, tags: ['ใหม่'], icon: '📦', image: '' };
  state.catalog = [product];
  const source = state.objects.find(item => item.id === '7'), destination = state.objects.find(item => item.id === '4');
  source.productIds = ['p']; source.stock = [{ productId: 'p', quantity: 10 }];
  const transfer = { type: 'transfer', id: 't1', timestamp: '2026-01-01T00:00:00.000Z', boxId: source.id, destinationBoxId: destination.id, productId: product.id, quantity: 4, unitCents: 0, notes: '', photo: '', location: 'ชั้น R-1', destinationLocation: 'พื้น' };
  const first = model.recordMovement(state, transfer).state;
  assert.equal(model.boxQuantity(source, 'p'), 10);
  assert.equal(model.boxQuantity(first.objects.find(item => item.id === '7'), 'p'), 6);
  assert.equal(model.boxQuantity(first.objects.find(item => item.id === '4'), 'p'), 4);
  assert.deepEqual(first.catalog[0], product);
  assert.equal(first.movements.length, 1);
  assert.deepEqual([first.movements[0].before, first.movements[0].after, first.movements[0].destinationBefore, first.movements[0].destinationAfter], [10, 6, 0, 4]);
  const second = model.recordMovement(first, { ...transfer, id: 't2', quantity: 6 }).state;
  const newSource = second.objects.find(item => item.id === '7'), newDestination = second.objects.find(item => item.id === '4');
  assert.equal(model.boxQuantity(newSource, 'p'), 0);
  assert.equal(model.boxQuantity(newDestination, 'p'), 10);
  assert.deepEqual(newDestination.productIds, ['p']);
  assert.equal(newDestination.stock.filter(item => item.productId === 'p').length, 1);
  assert.equal(second.movements.length, 2);
  const loaded = model.migrateLayout(JSON.parse(JSON.stringify(second)));
  assert.equal(model.validState(loaded), true);
  assert.equal(loaded.movements[1].destinationBoxId, '4');
  assert.equal(model.boxQuantity(loaded.objects.find(item => item.id === '4'), 'p'), 10);
  const broken = structuredClone(loaded); broken.movements[1].destinationAfter++;
  assert.equal(model.validState(broken), false);
});

test('transfers reject invalid, unknown, overflowing, and insufficient balances without changing state', () => {
  const state = model.sample();
  state.catalog = [{ id: 'p', name: 'สินค้า', sku: '', details: '', costCents: 0, priceCents: 0, tags: [], icon: '📦', image: '' }];
  const source = state.objects.find(item => item.id === '7'), destination = state.objects.find(item => item.id === '4');
  source.productIds = ['p']; source.stock = [{ productId: 'p', quantity: 5 }];
  const base = { type: 'transfer', id: 't', timestamp: '2026-01-01T00:00:00.000Z', boxId: '7', destinationBoxId: '4', productId: 'p', quantity: 3, unitCents: 0, notes: '', photo: '', location: 'ชั้น', destinationLocation: 'พื้น' };
  for (const change of [{ quantity: 0 }, { quantity: -1 }, { quantity: 1.5 }, { quantity: 6 }, { destinationBoxId: '7' }, { destinationBoxId: 'missing' }, { productId: 'missing' }]) assert.ok(model.recordMovement(state, { ...base, ...change }).error);
  destination.productIds = ['p'];
  assert.ok(model.recordMovement(state, base).error.includes('ปลายทาง'));
  destination.stock = [{ productId: 'p', quantity: 999999999 }];
  assert.ok(model.recordMovement(state, base).error);
  delete source.stock;
  assert.ok(model.recordMovement(state, base).error.includes('จำนวนเริ่มต้น'));
  assert.equal(state.movements, undefined);
  assert.equal(model.boxQuantity(destination, 'p'), 999999999);
});
