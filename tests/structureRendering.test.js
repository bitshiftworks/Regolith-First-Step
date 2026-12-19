import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILD_CATALOG } from '../src/data/config.js';
import { getStructureCoveringTile } from '../src/sim/storage.js';
import { isFootprintBlockedByCrater, isTileBlockedByCrater } from '../src/sim/craters.js';

function createRecordingContext() {
    let state = { sx: 1, sy: 1, tx: 0, ty: 0 };
    const stack = [];
    const shapes = [];
    const gradient = { addColorStop() {} };
    const methods = {
        save() { stack.push({ ...state }); },
        restore() { state = stack.pop(); },
        translate(x, y) { state.tx += x * state.sx; state.ty += y * state.sy; },
        scale(x, y) { state.sx *= x; state.sy *= y; },
        fillRect(x, y, w, h) { record('fillRect', x, y, w, h); },
        strokeRect(x, y, w, h) { record('strokeRect', x, y, w, h); },
        roundRect(x, y, w, h) { record('roundRect', x, y, w, h); },
        arc(x, y, r) { record('arc', x - r, y - r, r * 2, r * 2); },
        createLinearGradient() { return gradient; },
        createRadialGradient() { return gradient; },
        createPattern() { return {}; },
        measureText(text) { return { width: text.length * 6 }; },
    };
    function record(kind, x, y, w, h) {
        shapes.push({
            kind, fillStyle: state.fillStyle, strokeStyle: state.strokeStyle,
            x: state.tx + x * state.sx, y: state.ty + y * state.sy,
            w: w * state.sx, h: h * state.sy,
        });
    }
    return {
        shapes,
        ctx: new Proxy({}, {
            get(_, key) {
                if (key in methods) return methods[key];
                if (key in state) return state[key];
                return () => {};
            },
            set(_, key, value) { state[key] = value; return true; },
        }),
    };
}

test('multi-tile native artwork stays aligned with live and ghost footprint frames', async () => {
    globalThis.window = {
        innerWidth: 1600, innerHeight: 1000, devicePixelRatio: 1, addEventListener() {},
    };
    globalThis.document = {
        createElement: () => ({ getContext: () => createRecordingContext().ctx }),
    };
    const { BaseBuilderEngine } = await import('../src/phases/builder.js');
    const { GameState } = await import('../src/sim/state.js');
    BaseBuilderEngine.initColony(null, {}, 'standard', false, null);
    const b = GameState.builder;
    b.activeTier = 4;
    b.revealed.fill(1);
    b.anomalies = [];
    GameState.phase = 'BASE_BUILDER';
    BaseBuilderEngine.computeView(1600, 1000, 1);

    const cases = [
        ['silo', '#25221e', 'rgba(245, 158, 11, 0.18)', 1.8, 1.8, 'fillRect'],
        ['water_tank', '#17222c', 'rgba(56, 189, 248, 0.18)', 1.8, 1.8, 'fillRect'],
        ['o2_tank', '#162026', 'rgba(34, 211, 238, 0.18)', 1.8, 1.8, 'fillRect'],
        ['rover_garage', '#201e1c', 'rgba(251, 191, 36, 0.18)', 1.84, 1.84, 'fillRect'],
        ['ag_hangar', '#13241b', 'rgba(74, 222, 128, 0.18)', 2.84, 1.8, 'roundRect'],
        ['habitat', '#ebe7df', '#ebe7df', 1.3024, 1.0368, 'roundRect'],
        ['sinterer', '#383530', '#383530', 1.36, 1.36, 'arc'],
        ['scrubber', '#292724', '#292724', 1.32, 1.12, 'fillRect'],
        ['hydroponics', '#14241b', '#14241b', 1.44, 1.44, 'arc'],
        ['landing_pad', '#1e1d1b', 'rgba(56, 189, 248, 0.22)', 1.68, 1.68, 'fillRect'],
        ['maintenance_bay', '#1c1917', 'rgba(251, 146, 60, 0.22)', 1.68, 1.68, 'fillRect'],
        ['launch_complex', '#1c1917', 'rgba(249, 115, 22, 0.22)', 1.8, 1.8, 'fillRect'],
    ];
    for (const [type, liveColor, ghostColor, artW, artH, kind] of cases) {
        const { w, h } = BUILD_CATALOG[type];
        b.structures = [{ id: 'subject', type, col: 27, row: 29, w, h }];
        b.selectedStructureId = 'subject';
        b.selectedTool = type;
        b.hoverTile = { col: 34, row: 29 };
        b.craters = [{ cx: 34 + w - 0.5, cy: 29 + h - 0.5, radius: 0.1, rimBuffer: 0 }];
        for (let dy = 0; dy < h; dy++) {
            for (let dx = 0; dx < w; dx++) {
                assert.equal(getStructureCoveringTile(27 + dx, 29 + dy, b.structures, BUILD_CATALOG)?.id, 'subject');
            }
        }
        assert.equal(getStructureCoveringTile(27 + w, 29, b.structures, BUILD_CATALOG), null);
        assert.equal(isTileBlockedByCrater(34, 29, b.craters), false);
        assert.equal(isFootprintBlockedByCrater(34, 29, w, h, b.craters), true);
        const { ctx, shapes } = createRecordingContext();
        BaseBuilderEngine.render(ctx, 1600, 1000, 1, 0);

        const frame = shapes.find((shape) =>
            shape.kind === 'strokeRect' && shape.strokeStyle === '#22d3ee' &&
            Math.abs(shape.w / shape.h - (w * 56 - 3) / (h * 56 - 3)) < 0.0001
        );
        assert.ok(frame, `${type} selection frame`);
        const scale = frame.w / (w * 56 - 3);
        const ghostFrame = shapes.find((shape) =>
            shape.kind === 'strokeRect' && shape.strokeStyle === '#f43f5e' &&
            Math.abs(shape.w / scale - (w * 56 - 2)) < 0.001 &&
            Math.abs(shape.h / scale - (h * 56 - 2)) < 0.001
        );
        assert.ok(ghostFrame, `${type} crater-blocked ghost frame`);
        const live = shapes.find((shape) => shape.fillStyle === liveColor && shape.kind === kind);
        const ghost = shapes.find((shape) => shape.fillStyle === ghostColor &&
            shape.kind === kind && shape.x > frame.x + 2 * 56 * scale);
        assert.ok(live && ghost, `${type} live and ghost artwork`);
        for (const art of [live, ghost]) {
            assert.ok(Math.abs(art.w / scale - artW * 56) < 0.001, `${type} art width`);
            assert.ok(Math.abs(art.h / scale - artH * 56) < 0.001, `${type} art height`);
        }
        const artOffsetX = type === 'habitat' ? -0.04 * 0.74 * 2 * 56 * scale : 0;
        assert.ok(Math.abs((live.x + live.w / 2) - (frame.x + frame.w / 2) - artOffsetX) < 0.001);
        assert.ok(Math.abs((live.y + live.h / 2) - (frame.y + frame.h / 2)) < 0.001);
        assert.ok(Math.abs((ghost.x + ghost.w / 2) - (frame.x + frame.w / 2) - 7 * 56 * scale - artOffsetX) < 0.001);
        assert.ok(Math.abs((ghost.y + ghost.h / 2) - (frame.y + frame.h / 2)) < 0.001);
        assert.ok(Math.abs((ghost.x + ghost.w / 2) - (ghostFrame.x + ghostFrame.w / 2) - artOffsetX) < 0.001);
        assert.ok(Math.abs((ghost.y + ghost.h / 2) - (ghostFrame.y + ghostFrame.h / 2)) < 0.001);
    }
});
