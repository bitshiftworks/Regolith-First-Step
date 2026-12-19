import test from 'node:test';
import assert from 'node:assert/strict';
import {
    findBestHaulJob,
    findNearestDropoff,
    getCargoRoverCapacity,
    getHopperCap,
    getHaulableHopperTotal,
    pickRoadDockTile,
    tickRemoteHoppers,
} from '../src/sim/haulage.js';
import { normalizeDockedRoverState } from '../src/data/roverTuning.js';

const fullResources = () => ({
    regolith: 250, regolithCap: 250, ice: 0, iceCap: 120,
    o2Units: 160, o2MaxUnits: 160, foodUnits: 120, foodMaxUnits: 120,
    water: 0, waterCap: 100,
});

test('full Ice Pocket hoppers vent capped output and resume Ice production', () => {
    for (const [type, key] of [['sinterer', 'regolith'], ['scrubber', 'o2'], ['hydroponics', 'food'], ['ag_hangar', 'food']]) {
        const hopper = { regolith: 0, ice: 0, o2: 0, food: 0 };
        const s = { type, hopper, remoteRates: { [key]: 5, ice: 2 } };
        hopper[key] = getHopperCap(s);
        tickRemoteHoppers({ structures: [s], resources: fullResources() }, 1);
        assert.equal(hopper[key], 0);
        assert.equal(hopper.ice, 2);
        assert.equal(s.hopperFull, false);
    }
});

test('full producers without an uncapped output stop without venting', () => {
    const resources = fullResources();
    const s = { type: 'scrubber', hopper: { o2: 72 }, remoteRates: { o2: 3, ice: 0 } };
    tickRemoteHoppers({ structures: [s], resources }, 1);
    assert.equal(s.hopper.o2, 72);
    assert.equal(s.hopperFull, true);
    assert.equal(getHaulableHopperTotal(s, resources), 0);
    s.remoteRates.ice = 2;
    tickRemoteHoppers({ structures: [s], resources, solarFlare: { safeModeEnabled: true } }, 1);
    assert.equal(s.hopper.o2, 72);
});

test('Water shortage dispatches Ice at 2.5 t and prioritizes it, only with Ice headroom', () => {
    const resources = fullResources();
    resources.regolith = 0;
    const ice = { id: 'ice', type: 'scrubber', col: 31, row: 30, w: 2, h: 2, connectedToHub: true, hopper: { ice: 2.5 } };
    const regolith = { id: 'reg', type: 'sinterer', col: 31, row: 32, w: 2, h: 2, connectedToHub: true, hopper: { regolith: 12 } };
    const builder = { structures: [regolith, ice], resources, roads: ['33,30'], landerCol: 30, landerRow: 30 };
    assert.equal(findBestHaulJob(builder, { col: 30, row: 30 }).structId, 'ice');
    ice.hopper.ice = 2.49;
    assert.equal(findBestHaulJob(builder, { col: 30, row: 30 }).structId, 'reg');
    ice.hopper.ice = 10;
    resources.ice = 120;
    assert.equal(findBestHaulJob(builder, { col: 30, row: 30 }).structId, 'reg');
});

test('ordinary dispatch threshold and rover capacity remain unchanged', () => {
    const resources = fullResources();
    resources.regolith = 0;
    const s = { id: 'reg', type: 'sinterer', col: 31, row: 30, w: 2, h: 2, connectedToHub: true, hopper: { regolith: 5.99 } };
    const builder = { structures: [s], resources, roads: ['33,30'], landerCol: 30, landerRow: 30 };
    assert.equal(findBestHaulJob(builder, { col: 30, row: 30 }), null);
    s.hopper.regolith = 6;
    assert.equal(findBestHaulJob(builder, { col: 30, row: 30 }).structId, 'reg');
    assert.equal(getHopperCap(s), 72);
    assert.equal(getHopperCap({ type: 'ag_hangar' }), 144);
    assert.equal(getCargoRoverCapacity({ count: 1 }), 24);
});

test('dock selection prefers cardinal roads, with diagonal fallback', () => {
    const s = { col: 30, row: 30, w: 2, h: 2 };
    assert.deepEqual(pickRoadDockTile(s, 29, 29, new Set(['29,29', '32,30'])), { col: 32, row: 30 });
    assert.deepEqual(pickRoadDockTile(s, 29, 29, new Set(['29,29'])), { col: 29, row: 29 });
});

test('2x2 drop-off selects an exterior road dock and reports its footprint center', () => {
    const silo = {
        id: 'silo-1', type: 'silo', col: 35, row: 30, w: 2, h: 2,
        connectedToHub: true,
    };
    const lander = {
        id: 'lm-lander', type: 'lander', col: 30, row: 30, w: 2, h: 2,
    };
    const builder = {
        structures: [silo, lander],
        roads: ['34,30', '37,30'],
        resources: fullResources(),
        landerCol: 30,
        landerRow: 30,
    };
    assert.deepEqual(
        findNearestDropoff(38, 30, 'regolith', builder, { silo: { w: 2, h: 2 } }),
        {
            structId: 'silo-1',
            structType: 'silo',
            col: 37,
            row: 30,
            centerCol: 36,
            centerRow: 31,
        }
    );
});

test('Lander docking ignores footprint roads and chooses an exterior cardinal tile', () => {
    const lander = { id: 'lm-lander', type: 'lander', col: 30, row: 30, w: 2, h: 2 };
    const dock = pickRoadDockTile(
        lander,
        30,
        30,
        new Set(['31,30', '32,30', '29,29'])
    );
    assert.deepEqual(dock, { col: 32, row: 30 });

    const fallback = pickRoadDockTile(lander, 30, 30, new Set(['31,30']));
    assert.ok(
        fallback.col < 30 || fallback.col >= 32 || fallback.row < 30 || fallback.row >= 32
    );
});

test('unknown docked states normalize while valid active and fault states survive', () => {
    for (const [batteryPct, expected] of [[100, 'IDLE'], [40, 'RECHARGING']]) {
        const rover = { state: 'DOCKED', batteryPct };
        normalizeDockedRoverState(rover);
        assert.equal(rover.state, expected);
    }
    for (const state of ['RES_TO_PICKUP', 'STRANDED', 'FAULT']) {
        const rover = { state, batteryPct: 40, dockedBuildingId: 'lm-lander' };
        normalizeDockedRoverState(rover);
        assert.equal(rover.state, state);
    }
});
