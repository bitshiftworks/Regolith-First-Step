import test from 'node:test';
import assert from 'node:assert/strict';

test('Prologue and Hunker share registered WebGL ground and fall back without double drawing', async () => {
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
        uniform1fv() {}, viewport() {}, clearColor() {}, clear() {}, drawArrays() {},
        deleteTexture() {}, deleteBuffer() {}, deleteProgram() {}, deleteShader() {}, getExtension: () => null,
    };
    const gradient = () => ({ addColorStop() {} });
    function makeContext(canvas) {
        const ctx = {
            canvas, images: [], ellipses: [], depth: 0,
            createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
            getImageData: () => ({ data: new Uint8ClampedArray(canvas.width * canvas.height * 4).fill(128) }),
            createRadialGradient: gradient, createLinearGradient: gradient, putImageData() {},
            measureText: () => ({ width: 40 }),
            drawImage(image) { this.images.push(image); },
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
        const landerShadow = target.ellipses.find((ellipse) => Math.abs(ellipse[2] - 48 * uniforms.uScale) < 0.001);
        assert.ok(landerShadow[0] * uniforms.uSunDir[0] + landerShadow[1] * uniforms.uSunDir[1] < 0);
        assert.ok(uniforms.uLightColor[0] > uniforms.uLightColor[1]);
        const crater = PrologueEngine.getCraters()[0];
        assert.ok(arcs.some(([x, y, r]) => Math.abs(x - (crater.x + 1024) / 4) < 0.001 &&
            Math.abs(y - (crater.y + 1024) / 4) < 0.001 && Math.abs(r - crater.r / 4) < 0.001));
        assert.ok(arcs.some(([x, y, r]) => x === 256 && y === 256 && r === 30.5));
        assert.equal(target.depth, 0);

        target.images.length = 0;
        GameState.phase = 'HUNKER_DOWN';
        HunkerDownEngine.render(target, 960, 560, 2, 2);
        assert.deepEqual(target.images.map((image) => image.kind), ['webgl']);
        assert.equal(textureUploads, 4);
        assert.equal(target.depth, 0);

        BaseBuilderEngine.setLightingMode('Flat 2D');
        target.images.length = 0;
        HunkerDownEngine.render(target, 960, 560, 2, 3);
        assert.deepEqual(target.images.map((image) => image.kind), ['fallback']);
        assert.equal(target.images[0].width, 1920);
        assert.equal(target.depth, 0);

        BaseBuilderEngine.setLightingMode('Sweeping');
        lostHandler({ preventDefault() {} });
        target.images.length = 0;
        PrologueEngine.render(target, 800, 600, 1, 4);
        assert.deepEqual(target.images.map((image) => image.kind), ['fallback']);
        assert.equal(target.images[0].width, 800);
        assert.equal(target.depth, 0);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
        if (previousWindow === undefined) delete globalThis.window;
        else globalThis.window = previousWindow;
    }
});
