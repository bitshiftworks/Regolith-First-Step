import test from 'node:test';
import assert from 'node:assert/strict';

test('phase terrain renders in all lighting modes and falls back without double drawing', async () => {
    const previousDocument = globalThis.document;
    const previousWindow = globalThis.window;
    const uniforms = {};
    const arcs = [];
    let lostHandler;
    let textureUploads = 0;
    const gl = {
        VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
        ARRAY_BUFFER: 5, STATIC_DRAW: 6, MAX_TEXTURE_SIZE: 7, NO_ERROR: 0,
        TEXTURE_2D: 8, REPEAT: 9, CLAMP_TO_EDGE: 10, LINEAR: 11,
        createShader: () => ({}), shaderSource() {}, compileShader() {},
        getShaderParameter: () => true, createProgram: () => ({}), attachShader() {},
        linkProgram() {}, getProgramParameter: () => true, useProgram() {},
        createBuffer: () => ({}), bindBuffer() {}, bufferData() {}, getAttribLocation: () => 0,
        enableVertexAttribArray() {}, vertexAttribPointer() {}, getUniformLocation: (_, name) => name,
        getParameter: () => 512, isContextLost: () => false, activeTexture() {},
        createTexture: () => ({}), bindTexture() {}, pixelStorei() {}, texParameteri() {},
        texImage2D() { textureUploads++; }, generateMipmap() {}, getError: () => 0,
        uniform1i() {}, uniform1f(name, x) { uniforms[name] = x; },
        uniform2f(name, x, y) { uniforms[name] = [x, y]; },
        uniform3f(name, x, y, z) { uniforms[name] = [x, y, z]; },
        uniform3fv(name, value) { uniforms[name] = Array.from(value); },
        uniform4fv(name, value) { uniforms[name] = Array.from(value); },
        uniform1fv() {}, viewport() {}, clearColor() {}, clear() {}, drawArrays() {},
        deleteTexture() {}, deleteBuffer() {}, deleteProgram() {}, deleteShader() {}, getExtension: () => null,
    };
    const gradient = () => ({ addColorStop() {} });
    function makeContext(canvas) {
        const ctx = {
            canvas, images: [], ellipses: [], fills: [], depth: 0,
            createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
            getImageData: () => ({ data: new Uint8ClampedArray(canvas.width * canvas.height * 4).fill(128) }),
            createRadialGradient: gradient, createLinearGradient: gradient, putImageData() {},
            measureText: () => ({ width: 40 }),
            drawImage(image) { this.images.push(image); },
            fillRect(x, y, w, h) { this.fills.push({ x, y, w, h, style: this.fillStyle }); },
            ellipse(...args) { this.ellipses.push(args); },
            save() { this.depth++; }, restore() { this.depth--; },
            arc(x, y, r) { if (canvas.kind === 'height') arcs.push([x, y, r]); },
        };
        return new Proxy(ctx, {
            get(target, prop) { return prop in target ? target[prop] : () => {}; },
        });
    }
    let canvasCount = 0;
    globalThis.document = {
        createElement() {
            const canvas = {
                width: 0, height: 0, kind: ++canvasCount === 1 ? 'fallback' : 'texture',
                addEventListener(name, handler) { if (name === 'webglcontextlost') lostHandler = handler; },
                removeEventListener() {},
                getContext(type) {
                    if (type === 'webgl') { this.kind = 'webgl'; return gl; }
                    if (!this.ctx) this.ctx = makeContext(this);
                    return this.ctx;
                },
            };
            // Detail albedo/normal are created before the macro height canvas.
            if (canvasCount === 5) canvas.kind = 'height';
            return canvas;
        },
    };
    globalThis.window = { localStorage: { getItem: () => null, setItem() {} }, addEventListener() {} };

    try {
        const { GameState } = await import('../src/sim/state.js');
        const { LANDING_ZONES } = await import('../src/data/config.js');
        const { BaseBuilderEngine } = await import('../src/phases/builder.js');
        const { PrologueEngine } = await import('../src/phases/prologue.js');
        const { HunkerDownEngine } = await import('../src/phases/hunker.js');
        const target = makeContext({ width: 1920, height: 1120 });
        GameState.committedSite = LANDING_ZONES[0];
        GameState.phase = 'PROLOGUE';
        PrologueEngine.resetForSite(LANDING_ZONES[0]);
        BaseBuilderEngine.setLightingMode('Sweeping');
        PrologueEngine.render(target, 960, 560, 2, 1);

        assert.deepEqual(target.images.map((image) => image.kind), ['webgl']);
        assert.deepEqual(uniforms.uViewCenter, [480, 278]);
        assert.deepEqual(uniforms.uCamera, [0, 0]);
        assert.equal(uniforms.uScale, PrologueEngine.getScale());
        assert.equal(uniforms.uDpr, 2);
        assert.deepEqual(uniforms.uWorldPad, [1024, 1024]);
        assert.deepEqual(uniforms.uGroundTint, [1, 1, 1]);
        assert.equal(uniforms.uLightColor[3], 0);
        const landerShadow = target.ellipses.find((ellipse) => Math.abs(ellipse[2] - 48 * uniforms.uScale) < 0.001);
        assert.ok(landerShadow[0] * uniforms.uSunDir[0] + landerShadow[1] * uniforms.uSunDir[1] < 0);
        assert.ok(uniforms.uLightColor[0] > uniforms.uLightColor[1]);
        assert.equal(arcs.length, 0, 'WebGL crater profiles should not add circular 2D height stamps');
        assert.equal(target.depth, 0);

        target.images.length = 0;
        GameState.phase = 'HUNKER_DOWN';
        HunkerDownEngine.render(target, 960, 560, 2, 2);
        assert.deepEqual(target.images.map((image) => image.kind), ['webgl']);
        assert.equal(textureUploads, 4);
        assert.equal(target.depth, 0);

        GameState.committedSite = LANDING_ZONES[2];
        Object.assign(GameState.hunker, {
            hoursTotal: 72, hoursRemaining: 12, power: 20, o2: 80, cabinTemp: 12,
            panelDust: 80, beaconPlaced: true, beaconX: -175, beaconY: 125,
        });
        GameState.metSeconds = Math.PI / 8;
        const hunkerBefore = structuredClone(GameState.hunker);
        const hazardBefore = structuredClone(GameState.builder.hazardDirector);
        target.images.length = 0;
        HunkerDownEngine.render(target, 960, 560, 2, 2);
        assert.deepEqual(GameState.hunker, hunkerBefore);
        assert.deepEqual(GameState.builder.hazardDirector, hazardBefore);
        assert.deepEqual(target.images.map((image) => image.kind), ['webgl']);
        assert.equal(uniforms.uAmbient, 0);
        assert.ok(uniforms.uSunDir[2] < 0);
        assert.equal(uniforms.uSunIntensity, 0);
        assert.ok(uniforms.uGroundTint[0] < 1 && uniforms.uGroundTint[2] <= 1);
        assert.equal(uniforms.uLightCount, 4);
        assert.equal(uniforms.uLightColor[15], 1);
        assert.ok(uniforms.uLightColor[12] > uniforms.uLightColor[13]);
        const brightPulse = uniforms.uLightColor[12];
        const initialDirection = uniforms.uLightDir.slice(9, 11);
        const uploadsAfterSiteChange = textureUploads;
        GameState.metSeconds = 3 * Math.PI / 8;
        HunkerDownEngine.render(target, 960, 560, 2, 3);
        assert.equal(textureUploads, uploadsAfterSiteChange);
        assert.ok(uniforms.uLightColor[12] < brightPulse);
        assert.notDeepEqual(uniforms.uLightDir.slice(9, 11), initialDirection);

        BaseBuilderEngine.setLightingMode('Fixed Raking');
        GameState.hunker.power = 70;
        GameState.hunker.speed = 4;
        HunkerDownEngine.render(target, 960, 560, 2, 3);
        const fixedSun = uniforms.uSunDir;
        assert.equal(uniforms.uLightCount, 3);
        GameState.hunker.hoursRemaining = 2;
        HunkerDownEngine.render(target, 960, 560, 2, 3);
        assert.deepEqual(uniforms.uSunDir, fixedSun);
        assert.equal(textureUploads, uploadsAfterSiteChange);
        BaseBuilderEngine.setLightingMode('Sweeping');
        GameState.hunker.hoursRemaining = 12;

        GameState.committedSite = LANDING_ZONES[1];
        HunkerDownEngine.render(target, 960, 560, 2, 3);
        assert.equal(uniforms.uAmbient, 0.12);
        GameState.committedSite = LANDING_ZONES[0];
        HunkerDownEngine.render(target, 960, 560, 2, 3);
        assert.ok(uniforms.uSunDir[2] > 0);
        assert.equal(uniforms.uAmbient, 0.24);

        BaseBuilderEngine.setLightingMode('Flat 2D');
        GameState.committedSite = LANDING_ZONES[2];
        target.images.length = 0;
        target.fills.length = 0;
        HunkerDownEngine.render(target, 960, 560, 2, 3);
        assert.deepEqual(target.images.map((image) => image.kind), ['fallback']);
        assert.equal(target.images[0].width, 1920);
        const nightWash = target.fills.find((fill) => fill.w === 960 && fill.h === 560);
        assert.ok(nightWash.style.startsWith('rgba(4, 4, 5, 0.4'));
        assert.equal(target.depth, 0);

        BaseBuilderEngine.setLightingMode('Sweeping');
        lostHandler({ preventDefault() {} });
        target.images.length = 0;
        HunkerDownEngine.render(target, 800, 600, 1, 4);
        assert.deepEqual(target.images.map((image) => image.kind), ['fallback']);
        assert.equal(target.depth, 0);
        target.images.length = 0;
        PrologueEngine.render(target, 800, 600, 1, 4);
        assert.deepEqual(target.images.map((image) => image.kind), ['fallback']);
        assert.equal(target.images[0].width, 800);
        assert.equal(target.depth, 0);

        GameState.committedSite = LANDING_ZONES[1];
        GameState.phase = 'BASE_BUILDER';
        BaseBuilderEngine.initColony(LANDING_ZONES[1], {}, 'standard', false, null);
        BaseBuilderEngine.computeView(800, 600, 1);
        for (const mode of ['Flat 2D', 'Fixed Raking', 'Sweeping']) {
            BaseBuilderEngine.setLightingMode(mode);
            for (const [solarHours, expectedIntensity] of [
                [12, 1], [46, 0.84375], [48, 0.5], [50, 0.15625],
                [60, 0], [94, 0.15625], [0, 0.5], [2, 0.84375],
            ]) {
                GameState.builder.solarHours = solarHours;
                target.images.length = 0;
                BaseBuilderEngine.render(target, 800, 600, 1, 4);
                if (mode !== 'Flat 2D') {
                    assert.ok(target.images.some((image) => image.kind === 'webgl'));
                    assert.equal(uniforms.uSunIntensity, expectedIntensity);
                } else {
                    assert.ok(!target.images.some((image) => image.kind === 'webgl'));
                }
                assert.equal(target.depth, 0);
            }
        }
        lostHandler({ preventDefault() {} });
        target.images.length = 0;
        BaseBuilderEngine.render(target, 800, 600, 1, 4);
        assert.ok(!target.images.some((image) => image.kind === 'webgl'));
        assert.equal(target.depth, 0);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
        if (previousWindow === undefined) delete globalThis.window;
        else globalThis.window = previousWindow;
    }
});
