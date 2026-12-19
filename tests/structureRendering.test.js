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
        ellipse(x, y, rx, ry) { record('ellipse', x - rx, y - ry, rx * 2, ry * 2); },
        fillText(text, x, y) {
            shapes.push({
                kind: 'text', text, baseline: state.textBaseline,
                x: state.tx + x * state.sx, y: state.ty + y * state.sy,
            });
        },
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

test('pod shadows disappear after delivery and saved markers do not cover roads', async () => {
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
    b.structures = b.structures.filter((s) => s.id === 'lm-lander' || s.id === 'lm-pod');
    b.craters = [];
    b.anomalies = [];
    b.revealed.fill(1);
    b.resupply.state = 'ALIGNING';
    b.podMarkers = [{ col: 27, row: 29, deliveryNum: 2 }];
    b.roads = ['27,29'];
    GameState.phase = 'BASE_BUILDER';
    BaseBuilderEngine.computeView(1600, 1000, 1);
    const render = () => {
        const { ctx, shapes } = createRecordingContext();
        BaseBuilderEngine.render(ctx, 1600, 1000, 1, 0);
        return shapes;
    };
    b.supplyPods = [{ col: b.podCol, row: b.podRow, status: 'AWAITING_RETRIEVAL', deliveryNum: 1 }];
    assert.ok(render().some((s) => s.kind === 'ellipse' && s.fillStyle === 'rgba(4, 4, 5, 0.58)'));
    b.supplyPods = [];
    const after = render();
    assert.equal(after.some((s) => s.kind === 'ellipse' && s.fillStyle === 'rgba(4, 4, 5, 0.58)'), false);
    assert.equal(after.some((s) => s.kind === 'arc' && s.strokeStyle === 'rgba(168, 162, 150, 0.32)'), false);
    b.resupply.state = 'IN_TRANSIT';
    b.resupply.transitRemainingSec = 0;
    b.resupply.landingAnim = 0.5;
    assert.ok(render().some((s) => s.kind === 'ellipse' && s.fillStyle === 'rgba(4, 4, 5, 0.5075)'));
    b.resupply.state = 'ALIGNING';
    b.roads = [];
    assert.ok(render().some((s) => s.kind === 'arc' && s.strokeStyle === 'rgba(168, 162, 150, 0.32)'));
});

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

test('deconstruct hover and click target the same complete footprint', async (t) => {
    globalThis.window = {
        innerWidth: 1600, innerHeight: 1000, devicePixelRatio: 1, addEventListener() {},
    };
    globalThis.document = {
        createElement: () => ({ getContext: () => createRecordingContext().ctx }),
    };
    const { BaseBuilderEngine } = await import('../src/phases/builder.js');
    const { GameState } = await import('../src/sim/state.js');
    const { ActiveSave } = await import('../src/sim/save.js');
    t.mock.method(ActiveSave, 'save', () => true);
    BaseBuilderEngine.initColony(null, {}, 'standard', false, null);
    const b = GameState.builder;
    const lander = b.structures.find((s) => s.id === 'lm-lander');
    const landmarks = b.structures.filter((s) => s.isLandmark);
    b.activeTier = 4;
    b.revealed.fill(1);
    b.craters = [];
    b.anomalies = [];
    b.selectedTool = 'demolish';
    b.selectedStructureId = null;
    b.camera.zoom = 1;
    b.camera.panX = 0;
    b.camera.panY = 0;
    b.zoomAnim = 1;
    GameState.phase = 'BASE_BUILDER';
    BaseBuilderEngine.computeView(1600, 1000, 1);

    const screenPos = (col, row) => ({
        x: 800 + (col - (lander.col + 1)) * 56,
        y: 469 + (row - (lander.row + 1)) * 56,
    });

    const inspectFootprints = async () => {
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
        const lander = b.structures.find((s) => s.id === 'lm-lander');
        const landmarks = b.structures.filter((s) => s.isLandmark && s.id !== 'lm-lander');
        b.activeTier = 4;
        b.revealed.fill(1);
        b.craters = [];
        b.anomalies = [];
        b.supplyPods = [];
        b.roads = [];
        b.selectedTool = null;
        b.camera.zoom = b.camera.targetZoom = 1;
        b.camera.panX = b.camera.panY = 0;
        b.zoomAnim = 1;
        GameState.phase = 'BASE_BUILDER';
        BaseBuilderEngine.computeView(1600, 1000, 1);
        const screenPos = (col, row) => ({
            x: 800 + (col - (lander.col + 1)) * 56,
            y: 469 + (row - (lander.row + 1)) * 56,
        });
        const inspect = (col, row, anchorCol, anchorRow, w, h, color) => {
            b.hoverTile = { col, row };
            const { ctx, shapes } = createRecordingContext();
            BaseBuilderEngine.render(ctx, 1600, 1000, 1, 0);
            const origin = screenPos(anchorCol, anchorRow);
            const frame = shapes.find((shape) =>
                shape.kind === 'strokeRect' && shape.strokeStyle === color &&
                shape.x === origin.x + 1 && shape.y === origin.y + 1 &&
                shape.w === w * 56 - 2 && shape.h === h * 56 - 2
            );
            assert.ok(frame, `inspect frame for ${col},${row}`);
            const label = shapes.findLast((shape) =>
                shape.kind === 'text' && shape.text === BaseBuilderEngine.coordCode(col, row)
            );
            assert.ok(label, `coordinate label for ${col},${row}`);
            const multi = w > 1 || h > 1;
            const labelOrigin = screenPos(multi ? anchorCol : col, multi ? anchorRow : row);
            assert.deepEqual(
                { x: label.x, y: label.y, baseline: label.baseline },
                { x: labelOrigin.x + 4, y: labelOrigin.y + (multi ? -3 : 3), baseline: multi ? 'bottom' : 'top' }
            );
        };

        const structures = [
            lander,
            ...['habitat', 'sinterer', 'hydroponics', 'scrubber', 'landing_pad', 'maintenance_bay',
                'launch_complex', 'silo', 'water_tank', 'o2_tank', 'rover_garage', 'ag_hangar', 'battery']
                .map((type) => ({ id: 'subject', type, col: 26, row: 28 })),
            ...landmarks,
        ];
        for (const structure of structures) {
            b.structures = structure === lander ? [lander] : [lander, structure];
            const w = structure.w || BUILD_CATALOG[structure.type]?.w || 1;
            const h = structure.h || BUILD_CATALOG[structure.type]?.h || 1;
            for (const [dx, dy] of [[0, 0], [w - 1, h - 1]]) {
                const col = structure.col + dx;
                const row = structure.row + dy;
                b.selectedStructureId = null;
                inspect(col, row, structure.col, structure.row, w, h, 'rgba(34, 211, 238, 0.72)');
                const pos = screenPos(col + 0.5, row + 0.5);
                BaseBuilderEngine.handleTap(pos.x, pos.y);
                assert.equal(b.selectedStructureId, structure.id);
            }
        }

        b.structures = [lander];
        b.selectedStructureId = null;
        b.roads = ['25,30'];
        inspect(25, 30, 25, 30, 1, 1, 'rgba(168, 162, 150, 0.34)');
        inspect(24, 30, 24, 30, 1, 1, 'rgba(168, 162, 150, 0.34)');
        b.anomalies = [{ id: 'wreck', type: 'wreckage', col: 24, row: 30, discovered: true, scanned: true }];
        inspect(24, 30, 24, 30, 1, 1, 'rgba(16, 185, 129, 0.72)');
    };
    const highlight = (col, row, valid) => {
        b.hoverTile = { col, row };
        const { ctx, shapes } = createRecordingContext();
        BaseBuilderEngine.render(ctx, 1600, 1000, 1, 0);
        const shape = shapes.find((item) =>
            item.kind === 'strokeRect' &&
            item.strokeStyle === (valid ? '#f43f5e' : 'rgba(148, 163, 184, 0.35)')
        );
        assert.ok(shape, `highlight at ${col},${row}`);
        return { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
    };
    const expected = (col, row, w, h) => {
        const pos = screenPos(col, row);
        return { x: pos.x + 1, y: pos.y + 1, w: w * 56 - 2, h: h * 56 - 2 };
    };

    for (const [type, w, h] of [['silo', 2, 2], ['ag_hangar', 3, 2], ['battery', 1, 1]]) {
        for (const [dx, dy] of [[0, 0], [w - 1, h - 1]]) {
            const subject = { id: 'subject', type, col: 26, row: 28 };
            const neighbor = { id: 'neighbor', type: 'battery', col: 24, row: 28 };
            b.structures = [lander, subject, neighbor];
            b.roads = [];
            assert.deepEqual(highlight(26 + dx, 28 + dy, true), expected(26, 28, w, h));
            const pos = screenPos(26 + dx + 0.5, 28 + dy + 0.5);
            BaseBuilderEngine.handleTap(pos.x, pos.y);
            assert.equal(b.structures.some((s) => s.id === 'subject'), false);
            assert.equal(b.structures.some((s) => s.id === 'neighbor'), true);
        }
    }

    b.structures = [lander];
    b.roads = ['25,30'];
    assert.deepEqual(highlight(25, 30, true), expected(25, 30, 1, 1));
    assert.deepEqual(highlight(24, 30, false), expected(24, 30, 1, 1));
    for (const landmark of landmarks) {
        b.structures = landmark === lander ? [lander] : [lander, landmark];
        const w = landmark.w || 1;
        const h = landmark.h || 1;
        for (const [dx, dy] of [[0, 0], [w - 1, h - 1]]) {
            assert.deepEqual(
                highlight(landmark.col + dx, landmark.row + dy, false),
                expected(landmark.col, landmark.row, w, h)
            );
            const pos = screenPos(landmark.col + dx + 0.5, landmark.row + dy + 0.5);
            BaseBuilderEngine.handleTap(pos.x, pos.y);
            assert.ok(b.structures.includes(landmark));
        }
    }
    await t.test('inspect hover and click resolve the complete structure footprint', inspectFootprints);
});
