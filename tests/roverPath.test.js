import test from 'node:test';
import assert from 'node:assert/strict';
import {
    findRoverPath,
    getRoverPathLayoutKey,
    isInCoreUmbilical,
} from '../src/sim/logisticsGraph.js';

test('road bends stay on the road while unroaded goals remain reachable', () => {
    const roads = ['25,25', '26,25', '27,25', '28,25', '28,26', '28,27', '28,28'];
    const builder = { activeTier: 1, roads, structures: [], craters: [] };
    const path = findRoverPath(25, 25, 28, 28, builder);
    assert.ok(path.every(({ col, row }) => roads.includes(`${col},${row}`)));
    const offRoadPath = findRoverPath(25, 25, 30, 28, builder);
    assert.deepEqual(offRoadPath.at(-1), { col: 30, row: 28 });
});

test('same-count road, structure, and crater edits invalidate route layout', () => {
    const builder = {
        activeTier: 1, roads: ['25,25'], structures: [{ type: 'silo', col: 26, row: 25, w: 2, h: 2 }],
        craters: [{ cx: 28, cy: 28, radius: 1, graded: false }],
    };
    const initial = getRoverPathLayoutKey(builder);
    builder.roads[0] = '25,26';
    const movedRoad = getRoverPathLayoutKey(builder);
    assert.notEqual(movedRoad, initial);
    builder.structures[0].col++;
    const movedStructure = getRoverPathLayoutKey(builder);
    assert.notEqual(movedStructure, movedRoad);
    builder.craters[0].graded = true;
    assert.notEqual(getRoverPathLayoutKey(builder), movedStructure);
});

test('off-road travel detours around a water tank and crater', () => {
    const builder = {
        activeTier: 1, roads: [], structures: [{ type: 'water_tank', col: 27, row: 25, w: 2, h: 2 }],
        craters: [{ cx: 30, cy: 25, radius: 0.6, graded: false }],
    };
    const path = findRoverPath(25, 25, 32, 25, builder);
    assert.ok(path.every(({ col, row }) => !(col >= 27 && col <= 28 && row >= 25 && row <= 26)));
    assert.ok(path.every(({ col, row }) => !(col === 30 && row === 25)));
    assert.deepEqual(path.at(-1), { col: 32, row: 25 });
});

test('rover routing avoids upgraded 2x2 facility footprints', () => {
    const builder = {
        activeTier: 1,
        roads: [],
        structures: [
            { type: 'habitat', col: 27, row: 25, w: 2, h: 2 },
            { type: 'sinterer', col: 30, row: 25, w: 2, h: 2 },
        ],
        craters: [],
    };
    const path = findRoverPath(25, 25, 34, 25, builder);
    for (const { col, row } of path) {
        assert.ok(!(col >= 27 && col <= 28 && row >= 25 && row <= 26));
        assert.ok(!(col >= 30 && col <= 31 && row >= 25 && row <= 26));
    }
    assert.deepEqual(path.at(-1), { col: 34, row: 25 });
});

test('rovers can exit a 2x2 Lander but cannot path into its footprint', () => {
    const lander = { id: 'lm-lander', type: 'lander', col: 30, row: 30, w: 2, h: 2 };
    const builder = {
        activeTier: 1,
        cols: 60,
        rows: 60,
        landerCol: 30,
        landerRow: 30,
        roads: ['32,30'],
        structures: [lander],
        craters: [],
    };
    const exitPath = findRoverPath(30, 30, 32, 30, builder);
    assert.deepEqual(exitPath.at(-1), { col: 32, row: 30 });
    assert.equal(
        Math.abs(exitPath[0].col - 30) + Math.abs(exitPath[0].row - 30),
        1
    );
    assert.ok(
        exitPath.every(
            ({ col, row }) => col < 30 || col >= 32 || row < 30 || row >= 32
        )
    );
    assert.deepEqual(findRoverPath(32, 30, 31, 31, builder), []);
    assert.equal(isInCoreUmbilical({ col: 35, row: 35 }, 30, 30), true);
    assert.equal(isInCoreUmbilical({ col: 36, row: 36 }, 30, 30), false);
});
