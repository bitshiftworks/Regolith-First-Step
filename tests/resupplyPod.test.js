import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILD_CATALOG } from '../src/data/config.js';
import { checkFootprintClear } from '../src/sim/storage.js';

async function setup(t) {
    globalThis.window = {
        innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1, addEventListener() {},
    };
    const ctx = new Proxy({}, {
        get: (_, key) => key === 'createRadialGradient' || key === 'createLinearGradient'
            ? () => ({ addColorStop() {} })
            : () => {},
    });
    globalThis.document = { createElement: () => ({ getContext: () => ctx }) };
    const { BaseBuilderEngine: engine } = await import('../src/phases/builder.js');
    const { GameState } = await import('../src/sim/state.js');
    const { ActiveSave } = await import('../src/sim/save.js');
    t.mock.method(ActiveSave, 'save', () => true);
    GameState.hunker.beaconPlaced = false;
    GameState.phase = 'BASE_BUILDER';
    engine.initColony(null, {}, 'standard', false, null);
    const b = GameState.builder;
    b.structures = b.structures.filter((s) => s.id === 'lm-lander');
    b.anomalies = [];
    b.craters = [];
    b.roads = [];
    b.supplyPods = [];
    b.revealed.fill(1);
    b.resupply.state = 'OPEN';
    return { engine, GameState, b };
}

function touchdown(engine, b, col, row, precision) {
    b.podCol = col;
    b.podRow = row;
    b.resupply.state = 'IN_TRANSIT';
    b.resupply.pendingPayload = { 'spare-bot-parts': 1 };
    b.resupply.pendingPrecision = precision;
    b.resupply.pendingGuidedByPad = false;
    b.resupply.transitRemainingSec = 0;
    b.resupply.landingAnim = 0.99;
    engine.update(0.1);
}

test('precision targeting visits every exterior tile of the 2x2 Hub', async (t) => {
    const { engine, b } = await setup(t);
    const ring = [];
    for (let row = 29; row <= 32; row++) {
        for (let col = 29; col <= 32; col++) {
            if (col < 30 || col > 31 || row < 30 || row > 31) ring.push([col, row]);
        }
    }
    assert.equal(ring.length, 12);
    for (const [col, row] of ring) {
        b.resupply.state = 'OPEN';
        b.roads = ring.filter(([c, r]) => c !== col || r !== row).map(([c, r]) => `${c},${r}`);
        assert.equal(engine.scheduleResupplyDelivery({}, 'precision'), true);
        assert.deepEqual([b.podCol, b.podRow], [col, row]);
    }
});

test('only precision drops adjacent to the Hub auto-unload', async (t) => {
    const { engine, GameState, b } = await setup(t);
    for (const [col, row, mode, status] of [
        [29, 32, 'precision', 'AUTO_UNLOADING'],
        [29, 28, 'precision', 'AWAITING_RETRIEVAL'],
        [29, 32, 'standard', 'AWAITING_RETRIEVAL'],
    ]) {
        b.supplyPods = [];
        touchdown(engine, b, col, row, mode);
        assert.equal(b.supplyPods[0].status, status);
        assert.deepEqual([b.supplyPods[0].col, b.supplyPods[0].row], [col, row]);
        if (mode === 'standard') assert.doesNotMatch(GameState.toast.message, /Precision Drop/);
    }
});

test('older in-flight auto-unloads that are no longer eligible await retrieval', async (t) => {
    const { engine, b } = await setup(t);
    for (const [col, row, precisionMode] of [[29, 32, 'standard'], [29, 28, 'precision']]) {
        b.supplyPods = [{
            id: 'legacy', deliveryNum: 2, col, row, precisionMode,
            status: 'AUTO_UNLOADING', autoUnloadRemaining: 0.01,
            payload: { 'spare-bot-parts': 1 },
        }];
        engine.update(0.1);
        assert.equal(b.supplyPods[0].status, 'AWAITING_RETRIEVAL');
        assert.equal(b.supplyPods[0].autoUnloadRemaining, 0);
    }
});

test('fallback validates roads, structures, pods, craters, wreckage and every deposit tile', async (t) => {
    const { engine, GameState, b } = await setup(t);
    const allRoads = [];
    for (let row = 20; row <= 39; row++) {
        for (let col = 20; col <= 39; col++) {
            if (col !== 24 || row !== 24) allRoads.push(`${col},${row}`);
        }
    }
    const lander = b.structures[0];
    const blocked = () => {
        b.resupply.state = 'OPEN';
        b.podCol = 38;
        b.podRow = 38;
        const rockets = GameState.rocketsChartered;
        assert.equal(engine.scheduleResupplyDelivery({}, 'standard'), false);
        assert.deepEqual([b.podCol, b.podRow], [38, 38]);
        assert.equal(GameState.rocketsChartered, rockets);
    };
    b.roads = [...allRoads, '24,24'];
    blocked();
    b.roads = allRoads;
    b.structures = [lander, { id: 'occupied', type: 'silo', col: 23, row: 23 }];
    blocked();
    b.structures = [lander];
    b.supplyPods = [{ col: 24, row: 24, status: 'AWAITING_RETRIEVAL' }];
    blocked();
    b.supplyPods = [];
    b.craters = [{ cx: 24.5, cy: 24.5, radius: 0.1, rimBuffer: 0 }];
    blocked();
    b.craters = [];
    b.anomalies = [{ type: 'wreckage', col: 24, row: 24, scanned: false }];
    blocked();
    for (const type of ['ice', 'vein']) {
        for (const discovered of [true, false]) {
            for (const [vx, vy] of [[24, 24], [25, 24], [24, 25], [25, 25]]) {
                b.anomalies = [{ type, vx, vy, discovered }];
                blocked();
            }
        }
    }
    b.anomalies = [];
    assert.equal(engine.scheduleResupplyDelivery({}, 'standard'), true);
    assert.deepEqual([b.podCol, b.podRow], [24, 24]);
});

test('occupied pads are skipped and touchdown redirects after a tile becomes blocked', async (t) => {
    const { engine, b } = await setup(t);
    const pad = { id: 'pad', type: 'landing_pad', col: 25, row: 25 };
    b.structures.push(pad);
    b.resources.brownout = false;
    assert.equal(engine.scheduleResupplyDelivery({}, 'standard'), true);
    assert.deepEqual([b.podCol, b.podRow], [25, 25]);
    assert.equal(b.resupply.pendingGuidedByPad, true);
    b.supplyPods = [{ id: 'existing', col: 26, row: 26, status: 'AWAITING_RETRIEVAL' }];
    b.resupply.transitRemainingSec = 0;
    b.resupply.landingAnim = 0.99;
    engine.update(0.1);
    assert.equal(b.supplyPods.length, 2);
    assert.notDeepEqual([b.supplyPods[1].col, b.supplyPods[1].row], [25, 25]);
    b.resupply.state = 'OPEN';
    b.supplyPods = [{ id: 'existing', col: 26, row: 26, status: 'AWAITING_RETRIEVAL' }];
    assert.equal(engine.scheduleResupplyDelivery({}, 'standard'), true);
    assert.notDeepEqual([b.podCol, b.podRow], [25, 25]);
    assert.equal(b.resupply.pendingGuidedByPad, false);
    b.resupply.state = 'OPEN';
    b.supplyPods = [];
    pad.surgeDamaged = true;
    assert.equal(engine.scheduleResupplyDelivery({}, 'standard'), true);
    assert.notDeepEqual([b.podCol, b.podRow], [25, 25]);
    assert.equal(b.resupply.pendingGuidedByPad, false);
    pad.surgeDamaged = false;
    b.resupply.state = 'OPEN';
    b.structures.push({ id: 'overlap', type: 'battery', col: 26, row: 26 });
    assert.equal(engine.scheduleResupplyDelivery({}, 'standard'), true);
    assert.notDeepEqual([b.podCol, b.podRow], [25, 25]);
    assert.equal(b.resupply.pendingGuidedByPad, false);

    for (const obstacle of ['road', 'structure']) {
        b.structures = b.structures.filter((s) => s.id === 'lm-lander' || s.id === 'lm-pod');
        b.supplyPods = [];
        b.roads = [];
        b.resupply.state = 'OPEN';
        assert.equal(engine.scheduleResupplyDelivery({}, 'standard'), true);
        const [col, row] = [b.podCol, b.podRow];
        if (obstacle === 'road') b.roads.push(`${col},${row}`);
        else b.structures.push({ id: 'new-building', type: 'battery', col, row });
        b.resupply.transitRemainingSec = 0;
        b.resupply.landingAnim = 0.99;
        engine.update(0.1);
        assert.equal(b.supplyPods.length, 1);
        assert.notDeepEqual([b.supplyPods[0].col, b.supplyPods[0].row], [col, row]);
    }
});

test('an unoccupied operational pad accepts a guided landing', async (t) => {
    const { engine, b } = await setup(t);
    b.structures.push({ id: 'pad', type: 'landing_pad', col: 25, row: 25 });
    b.resources.brownout = false;
    assert.equal(engine.scheduleResupplyDelivery({}, 'standard'), true);
    assert.equal(b.resupply.pendingGuidedByPad, true);
    b.resupply.transitRemainingSec = 0;
    b.resupply.landingAnim = 0.99;
    engine.update(0.1);
    assert.deepEqual([b.supplyPods[0].col, b.supplyPods[0].row], [25, 25]);
    assert.equal(b.supplyPods[0].status, 'AWAITING_RETRIEVAL');
});

test('a blocked arrival holds its cargo until a safe tile becomes available', async (t) => {
    const { engine, GameState, b } = await setup(t);
    b.roads = [];
    for (let row = 20; row <= 39; row++) {
        for (let col = 20; col <= 39; col++) b.roads.push(`${col},${row}`);
    }
    const deliveries = b.resupply.deliveryCount;
    touchdown(engine, b, 24, 24, 'standard');
    assert.equal(b.resupply.state, 'IN_TRANSIT');
    assert.deepEqual(b.resupply.pendingPayload, { 'spare-bot-parts': 1 });
    assert.equal(b.resupply.deliveryCount, deliveries);
    assert.equal(b.supplyPods.length, 0);
    assert.match(GameState.toast.source, /HOLDING/);
    b.roads = b.roads.filter((key) => key !== '24,24');
    b.resupply.transitRemainingSec = 0;
    b.resupply.landingAnim = 0.99;
    engine.update(0.1);
    assert.deepEqual([b.supplyPods[0].col, b.supplyPods[0].row], [24, 24]);
    assert.equal(b.resupply.pendingPayload, null);
});

test('inbound and landed targets block roads and structures, but completed drop zones do not', async (t) => {
    const { engine, GameState, b } = await setup(t);
    b.structures.push({ id: 'lm-pod', type: 'pod', col: 26, row: 26, isLandmark: true });
    b.podCol = 26;
    b.podRow = 26;
    b.roadAnchor = null;
    b.camera.zoom = b.camera.targetZoom = 1;
    b.camera.panX = b.camera.panY = 0;
    b.zoomAnim = 1;
    engine.computeView(1024, 768, 1);
    b.selectedTool = 'road';
    const x = 512 + (26.5 - 31) * 56;
    const y = 353 + (26.5 - 31) * 56;
    b.resupply.state = 'IN_TRANSIT';
    assert.equal(checkFootprintClear(25, 25, 2, 2, b, BUILD_CATALOG).reason, 'POD_OCCUPIED');
    engine.handleTap(x, y);
    assert.equal(b.roadAnchor, null);
    assert.match(GameState.toast.source, /ROAD BLOCKED/);
    b.resupply.state = 'OPEN';
    b.supplyPods = [{ col: 26, row: 26, status: 'AWAITING_RETRIEVAL' }];
    assert.equal(checkFootprintClear(25, 25, 2, 2, b, BUILD_CATALOG).reason, 'POD_OCCUPIED');
    engine.handleTap(x, y);
    assert.equal(b.roadAnchor, null);
    b.supplyPods = [];
    assert.equal(checkFootprintClear(25, 25, 2, 2, b, BUILD_CATALOG).ok, true);
    engine.handleTap(x, y);
    engine.handleTap(x, y);
    assert.ok(b.roads.includes('26,26'));
});
