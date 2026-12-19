import test from 'node:test';
import assert from 'node:assert/strict';

test('a colony tick recovers a full Ice Pocket hopper after recalculating budgets', async () => {
    globalThis.window = {
        innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1, addEventListener() {},
    };
    const context = new Proxy({}, {
        get: (_, key) => key === 'createRadialGradient' || key === 'createLinearGradient'
            ? () => ({ addColorStop() {} })
            : () => {},
    });
    globalThis.document = { createElement: () => ({ getContext: () => context }) };

    const { BaseBuilderEngine } = await import('../src/phases/builder.js');
    const { GameState } = await import('../src/sim/state.js');
    const { checkFootprintClear } = await import('../src/sim/storage.js');
    BaseBuilderEngine.initColony(null, {}, 'standard', false, null);
    const b = GameState.builder;
    const lander = b.structures.find((s) => s.id === 'lm-lander');
    assert.equal(lander.w, 2);
    assert.equal(lander.h, 2);
    for (let row = lander.row - 3; row < lander.row + 5; row++) {
        for (let col = lander.col - 3; col < lander.col + 5; col++) {
            assert.equal(b.revealed[row * b.cols + col], 1);
        }
    }
    assert.equal(checkFootprintClear(31, 30, 1, 1, b).reason, 'OCCUPIED');
    assert.equal(b.surveyBot.dockedBuildingId, 'lm-lander');
    assert.equal(b.cargoRover.dockedBuildingId, 'lm-lander');
    b.roads = ['32,30', '33,30', '34,30', '35,30'];
    b.craters = [];
    b.anomalies = [{ id: 'test-ice', type: 'ice', vx: 37, vy: 31, discovered: true }];
    const scrubber = {
        id: 'test-scrubber', type: 'scrubber', col: 36, row: 30, w: 2, h: 2,
        hopper: { regolith: 0, ice: 0, o2: 72, food: 0 },
    };
    b.structures.push(scrubber);
    b.resources.o2Units = b.resources.o2MaxUnits;
    b.resources.ice = 0;

    BaseBuilderEngine.update(0.1);
    assert.equal(scrubber.hopper.o2, 0);
    assert.ok(scrubber.hopper.ice > 0);
    assert.equal(scrubber.hopperFull, false);
});
