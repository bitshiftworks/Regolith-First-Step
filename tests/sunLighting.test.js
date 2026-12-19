import test from 'node:test';
import assert from 'node:assert/strict';

import {
    REGOLITH_LIGHT_MODES,
    POLAR_360_CYCLE_SOL_HOURS,
    getSunDirection,
    getSunAmbient,
    getSunShadowVector,
    getTwilightFactor,
} from '../src/render/regolithSun.js';
import { createRegolithTerrainGL, sampleCraterProfile } from '../src/render/regolithTerrainGL.js';
import { generateWorldCraters } from '../src/sim/craters.js';

test('LZ-01 Sweeping sun completes 360 degrees across one 14-sol cycle', () => {
    assert.equal(POLAR_360_CYCLE_SOL_HOURS, 14 * 24);
    const site = { id: 'south-pole-rim' };
    const elevations = [];
    let lastAzimuth = null;
    let crossedFullCircle = false;

    for (let index = 0; index <= 100; index++) {
        const solarHours = POLAR_360_CYCLE_SOL_HOURS * index / 100;
        const sun = getSunDirection({
            site,
            solarHours,
            mode: REGOLITH_LIGHT_MODES.SWEEPING,
        });
        assert.ok(sun.z >= Math.sin(10 * Math.PI / 180) - 0.001);
        assert.ok(sun.z <= Math.sin(18 * Math.PI / 180) + 0.001);
        const azimuth = Math.atan2(sun.y, sun.x);
        if (lastAzimuth !== null && azimuth < lastAzimuth - 3) crossedFullCircle = true;
        lastAzimuth = azimuth;
        elevations.push(sun.z);
    }

    assert.equal(crossedFullCircle, true);
    assert.ok(Math.max(...elevations) > Math.sin(17 * Math.PI / 180) - 0.001);
});

test('polar sweep follows the simulation clock and shadows point away from the sun', () => {
    const site = { id: 'south-pole-rim', surfaceTheme: { sunVec: { x: 0.84, y: 0.54 } } };
    const sweep = { site, solarHours: 14, mode: REGOLITH_LIGHT_MODES.SWEEPING };
    const sun = getSunDirection(sweep);
    const shadow = getSunShadowVector(sweep);
    const later = getSunDirection({ ...sweep, solarHours: 14 + 0.72 * 4 });
    const fixed = getSunDirection({ ...sweep, mode: REGOLITH_LIGHT_MODES.FIXED });
    assert.ok(sun.x * shadow.x + sun.y * shadow.y < 0);
    assert.ok(Math.hypot(later.x - sun.x, later.y - sun.y) > 0.04);
    assert.deepEqual(getSunDirection(sweep), sun);
    assert.ok(Math.hypot(fixed.x - sun.x, fixed.y - sun.y) > 1);
    const flatShadow = getSunShadowVector({ ...sweep, mode: REGOLITH_LIGHT_MODES.FLAT });
    assert.ok(flatShadow.x > 0 && flatShadow.y > 0);
});

test('LZ-02 and LZ-03 separate lunar day and night ambient', () => {
    const mare = { id: 'mid-latitudes-mare' };
    const farSide = { id: 'far-side-basin' };

    const mareDay = getSunDirection({ site: mare, solarHours: 24, mode: REGOLITH_LIGHT_MODES.SWEEPING });
    const mareNight = getSunDirection({ site: mare, solarHours: 72, mode: REGOLITH_LIGHT_MODES.SWEEPING });
    const farDay = getSunDirection({ site: farSide, solarHours: 24, mode: REGOLITH_LIGHT_MODES.SWEEPING });
    const farNight = getSunDirection({ site: farSide, solarHours: 72, mode: REGOLITH_LIGHT_MODES.SWEEPING });

    assert.ok(mareDay.z > 0);
    assert.ok(farDay.z > 0);
    assert.ok(mareNight.z < 0);
    assert.ok(farNight.z < 0);
    assert.ok(getSunAmbient({ site: mare, solarHours: 72, mode: REGOLITH_LIGHT_MODES.SWEEPING }) >= 0.08);
    assert.equal(getSunAmbient({ site: farSide, solarHours: 72, mode: REGOLITH_LIGHT_MODES.SWEEPING }), 0);
});

test('lunar sunset and sunrise use continuous monotonic twilight ramps', () => {
    const mare = { id: 'mid-latitudes-mare' };
    const farSide = { id: 'far-side-basin' };
    const sample = (solarHours) => ({
        sun: getSunDirection({ site: mare, solarHours, mode: REGOLITH_LIGHT_MODES.SWEEPING }),
        ambient: getSunAmbient({ site: mare, solarHours, mode: REGOLITH_LIGHT_MODES.SWEEPING }),
        twilight: getTwilightFactor({ site: mare, solarHours }),
    });

    let previous = sample(44);
    for (let solarHours = 44.25; solarHours <= 52; solarHours += 0.25) {
        const current = sample(solarHours);
        assert.ok(current.sun.z <= previous.sun.z + 1e-9, 'sunlight should fade monotonically at sunset');
        assert.ok(current.ambient <= previous.ambient + 1e-9, 'ambient should fade monotonically at sunset');
        assert.ok(current.twilight <= previous.twilight + 1e-9);
        previous = current;
    }

    previous = sample(-4);
    for (let solarHours = -3.75; solarHours <= 4; solarHours += 0.25) {
        const current = sample(solarHours);
        assert.ok(current.sun.z >= previous.sun.z - 1e-9, 'sunlight should rise monotonically at dawn');
        assert.ok(current.ambient >= previous.ambient - 1e-9, 'ambient should rise monotonically at dawn');
        assert.ok(current.twilight >= previous.twilight - 1e-9);
        previous = current;
    }

    const sunsetBefore = getSunDirection({ site: mare, solarHours: 48 - 1e-6 });
    const sunsetAfter = getSunDirection({ site: mare, solarHours: 48 + 1e-6 });
    const sunriseBefore = getSunDirection({ site: mare, solarHours: 96 - 1e-6 });
    const sunriseAfter = getSunDirection({ site: mare, solarHours: 1e-6 });
    assert.ok(Math.hypot(
        sunsetBefore.x - sunsetAfter.x,
        sunsetBefore.y - sunsetAfter.y,
        sunsetBefore.z - sunsetAfter.z
    ) < 1e-5);
    assert.ok(Math.hypot(
        sunriseBefore.x - sunriseAfter.x,
        sunriseBefore.y - sunriseAfter.y,
        sunriseBefore.z - sunriseAfter.z
    ) < 1e-5);
    assert.equal(getSunAmbient({
        site: farSide,
        solarHours: 72,
        mode: REGOLITH_LIGHT_MODES.SWEEPING,
    }), 0, 'LZ-03 has no Earthshine ambient outside local lights');
});

test('sun lighting is deterministic, pause-safe, fixed-raking, and flat-2D compatible', () => {
    const site = { id: 'mid-latitudes-mare', surfaceTheme: { sunVec: { x: 0.72, y: 0.69 } } };
    const input = {
        site,
        simClock: 1234,
        solarHours: 36,
        mode: REGOLITH_LIGHT_MODES.SWEEPING,
    };
    assert.deepEqual(getSunDirection(input), getSunDirection(input));

    const fixed = getSunDirection({ ...input, mode: REGOLITH_LIGHT_MODES.FIXED });
    const fixedAgain = getSunDirection({ ...input, solarHours: 72, mode: REGOLITH_LIGHT_MODES.FIXED });
    assert.ok(Math.abs(Math.atan2(fixed.y, fixed.x) - Math.atan2(fixedAgain.y, fixedAgain.x)) < 0.0001);

    const shadow = getSunShadowVector({
        site,
        solarHours: 36,
        mode: REGOLITH_LIGHT_MODES.FLAT,
        distance: 6,
    });
    assert.ok(Number.isFinite(shadow.x));
    assert.ok(Number.isFinite(shadow.y));
    assert.ok(Number.isFinite(shadow.angle));
});

test('crater profile is azimuthally irregular, deterministic, and feathers beyond the ejecta skirt', () => {
    const crater = { id: 'test-crater', cx: 12, cy: 19, radius: 8 };
    const samples = Array.from({ length: 16 }, (_, index) =>
        sampleCraterProfile(crater, index * Math.PI / 8, 0.91));

    assert.ok(Math.max(...samples) - Math.min(...samples) > 3);
    assert.deepEqual(samples, Array.from({ length: 16 }, (_, index) =>
        sampleCraterProfile(crater, index * Math.PI / 8, 0.91)));
    assert.equal(sampleCraterProfile(crater, 0.7, 1.68 * 1.11), 0);
    assert.equal(sampleCraterProfile(crater, 0.7, 1.8), 0);
    for (let angle = 0; angle < Math.PI * 2; angle += Math.PI / 4) {
        let previous = sampleCraterProfile(crater, angle, 1.4);
        for (let radius = 1.41; radius <= 1.9; radius += 0.01) {
            const current = sampleCraterProfile(crater, angle, radius);
            assert.ok(Math.abs(current - previous) < 0.5, 'ejecta skirt should feather without a hard edge');
            previous = current;
        }
    }

    const simCrater = generateWorldCraters('south-pole-rim')[0];
    const originalSimCrater = structuredClone(simCrater);
    sampleCraterProfile(simCrater, 1.2, 0.9);
    assert.deepEqual(simCrater, originalSimCrater);
});

test('procedural detail bake stays cool, varied, and softly normal-mapped', () => {
    const savedDocument = globalThis.document;
    const images = [];
    globalThis.document = {
        createElement() {
            const canvas = {
                width: 0,
                height: 0,
                getContext() {
                    return {
                        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
                        putImageData: (image) => images.push(image),
                        getImageData: () => ({ data: new Uint8ClampedArray(canvas.width * canvas.height * 4).fill(128) }),
                        createRadialGradient: () => ({ addColorStop() {} }),
                        fillRect() {}, save() {}, restore() {}, beginPath() {}, arc() {}, clip() {},
                        strokeRect() {}, fill() {},
                    };
                },
            };
            return canvas;
        },
    };
    const canvas = { addEventListener() {}, removeEventListener() {} };
    const gl = {
        VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
        ARRAY_BUFFER: 5, STATIC_DRAW: 6, MAX_TEXTURE_SIZE: 7, NO_ERROR: 0,
        TEXTURE_2D: 8, REPEAT: 9, CLAMP_TO_EDGE: 10, LINEAR: 11,
        createShader: () => ({}), shaderSource() {}, compileShader() {},
        getShaderParameter: () => true, createProgram: () => ({}), attachShader() {},
        linkProgram() {}, getProgramParameter: () => true, useProgram() {},
        createBuffer: () => ({}), bindBuffer() {}, bufferData() {}, getAttribLocation: () => 0,
        enableVertexAttribArray() {}, vertexAttribPointer() {}, getUniformLocation: () => ({}),
        getParameter: () => 512, isContextLost: () => false, activeTexture() {},
        createTexture: () => ({}), bindTexture() {}, pixelStorei() {}, texParameteri() {},
        texImage2D() {}, generateMipmap() {}, getError: () => 0, uniform1i() {}, deleteTexture() {},
        deleteBuffer() {}, deleteProgram() {}, deleteShader() {}, getExtension: () => null,
    };
    try {
        const engine = createRegolithTerrainGL({ canvas, gl });
        assert.ok(engine);
        assert.equal(engine.bake({
            siteId: 'south-pole-rim', worldWidth: 3920, worldHeight: 3920,
            padX: 280, padY: 280, tileSize: 56, craters: [], roads: [], pads: [],
        }), true);
        assert.ok(images.length >= 2);
        const [albedo, normals] = images;
        const tones = new Set();
        let normalMagnitude = 0;
        for (let i = 0; i < albedo.data.length; i += 4) {
            tones.add(albedo.data[i]);
            assert.ok(albedo.data[i] <= albedo.data[i + 1] && albedo.data[i + 1] <= albedo.data[i + 2]);
            const x = (normals.data[i] - 127.5) / 127.5;
            const y = (normals.data[i + 1] - 127.5) / 127.5;
            normalMagnitude += Math.hypot(x, y);
        }
        assert.ok(tones.size >= 8 && tones.size <= 25, `expected subtle albedo variation, got ${tones.size} levels`);
        const meanNormal = normalMagnitude / (normals.data.length / 4);
        assert.ok(meanNormal >= 0.037 && meanNormal <= 0.062, `expected restrained relief, got ${meanNormal}`);
        engine.dispose();
    } finally {
        if (savedDocument === undefined) delete globalThis.document;
        else globalThis.document = savedDocument;
    }
});

test('WebGL initialization failure, size limit, and context loss fall back cleanly', () => {
    const missingCanvas = {
        getContext() {
            return null;
        },
    };
    assert.equal(createRegolithTerrainGL({ canvas: missingCanvas }), null);

    let lostHandler = null;
    const fakeCanvas = {
        width: 0,
        height: 0,
        addEventListener(name, handler) {
            if (name === 'webglcontextlost') lostHandler = handler;
        },
        removeEventListener() {},
    };
    const fakeGl = {
        VERTEX_SHADER: 1,
        FRAGMENT_SHADER: 2,
        ARRAY_BUFFER: 3,
        STATIC_DRAW: 4,
        TRIANGLE_STRIP: 5,
        COMPILE_STATUS: 6,
        LINK_STATUS: 7,
        MAX_TEXTURE_SIZE: 8,
        NO_ERROR: 0,
        createShader() { return {}; },
        shaderSource() {},
        compileShader() {},
        getShaderParameter() { return true; },
        getShaderInfoLog() { return ''; },
        deleteShader() {},
        createProgram() { return {}; },
        attachShader() {},
        linkProgram() {},
        getProgramParameter() { return true; },
        getProgramInfoLog() { return ''; },
        deleteProgram() {},
        useProgram() {},
        createBuffer() { return {}; },
        bindBuffer() {},
        bufferData() {},
        getAttribLocation() { return 0; },
        enableVertexAttribArray() {},
        vertexAttribPointer() {},
        getUniformLocation() { return {}; },
        getParameter(name) { return name === 8 ? 128 : 0; },
        isContextLost() { return false; },
        getExtension() { return null; },
        deleteBuffer() {},
        deleteTexture() {},
    };

    const engine = createRegolithTerrainGL({ canvas: fakeCanvas, gl: fakeGl });
    assert.ok(engine);
    assert.equal(engine.bake({
        siteId: 'south-pole-rim',
        worldWidth: 3920,
        worldHeight: 3920,
        craters: [],
        roads: [],
        pads: [],
    }), false);

    assert.equal(engine.draw({}, { width: 800, height: 600, dpr: 1 }), false);
    assert.equal(engine.bake({
        siteId: 'south-pole-rim',
        worldWidth: 3920,
        worldHeight: 3920,
        craters: [],
        roads: [],
        pads: [],
    }), false);
    assert.equal(typeof lostHandler, 'function');
    lostHandler({ preventDefault() {} });
    assert.equal(engine.draw({}, { width: 800, height: 600, dpr: 1 }), false);
    engine.dispose();
});
