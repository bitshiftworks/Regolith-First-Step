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
    BaseBuilderEngine.initColony(null, {}, 'standard', false, null);
    const b = GameState.builder;
    b.roads = ['31,30', '32,30', '33,30', '34,30', '35,30'];
    b.craters = [];
    b.anomalies = [{ type: 'ice', col: 36, row: 31, discovered: true }];
    const scrubber = {
        id: 'test-scrubber', type: 'scrubber', col: 36, row: 30,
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
