const VERTEX_SHADER = `
attribute vec2 position;
void main() {
    gl_Position = vec4(position, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uSize;
uniform float uDpr;
uniform vec2 uViewCenter;
uniform vec2 uCamera;
uniform float uScale;
uniform vec2 uWorldPad;
uniform vec2 uMacroSize;
uniform vec3 uSunDir;
uniform float uSunIntensity;
uniform float uAmbient;
uniform vec3 uGroundTint;
uniform sampler2D uDetailAlbedo;
uniform sampler2D uDetailNormal;
uniform sampler2D uMacroAlbedo;
uniform sampler2D uMacroNormal;
uniform vec3 uLightPos[8];
uniform vec3 uLightDir[8];
uniform vec4 uLightColor[8];
uniform float uLightRadius[8];
uniform float uLightCount;

void main() {
    vec2 screen = vec2(gl_FragCoord.x / uDpr, (uSize.y - gl_FragCoord.y) / uDpr);
    vec2 world = ((screen - uViewCenter) / uScale) + uCamera;
    vec2 detailUv = world / 896.0;
    vec2 macroUv = (world + uWorldPad) / uMacroSize;
    if (macroUv.x < 0.0 || macroUv.x > 1.0 || macroUv.y < 0.0 || macroUv.y > 1.0) discard;

    vec3 detailAlbedo = texture2D(uDetailAlbedo, detailUv).rgb;
    vec3 macroAlbedo = texture2D(uMacroAlbedo, macroUv).rgb;
    vec3 detailNormal = normalize(texture2D(uDetailNormal, detailUv).rgb * 2.0 - 1.0);
    vec3 macroNormal = normalize(texture2D(uMacroNormal, macroUv).rgb * 2.0 - 1.0);
    vec3 normal = normalize(vec3(
        detailNormal.xy + macroNormal.xy,
        detailNormal.z * macroNormal.z
    ));

    float daylight = max(dot(normal, normalize(uSunDir)), 0.0);
    vec3 albedo = clamp(detailAlbedo * (macroAlbedo * 1.35 + 0.72), 0.0, 1.0);
    vec3 color = albedo * (
        uAmbient + (1.0 - uAmbient) * daylight * 1.45 * uSunIntensity
    ) * uGroundTint;

    for (int i = 0; i < 8; i++) {
        if (float(i) >= uLightCount) break;
        vec3 delta = vec3(uLightPos[i].xy - world, uLightPos[i].z);
        float distance = length(delta.xy);
        float radius = max(uLightRadius[i], 1.0);
        float reach = 1.0 - smoothstep(0.0, radius, distance);
        float cone = 1.0;
        vec3 lightDir = uLightDir[i];
        if (length(lightDir) > 0.1) {
            vec2 fromLight = world - uLightPos[i].xy;
            cone = smoothstep(0.18, 0.72, dot(fromLight / max(length(fromLight), 0.001), normalize(lightDir.xy)));
        }
        float facing = max(dot(normal, normalize(delta)), 0.0);
        float localLight = reach * cone * mix(0.85 + 0.15 * facing, 0.42 + 0.58 * facing, uLightColor[i].a);
        color += albedo * uLightColor[i].rgb * localLight * 0.46;
    }

    gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}`;

function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Unable to allocate Regolith shader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const message = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error(`Regolith shader compilation failed: ${message}`);
    }
    return shader;
}

function mulberry32(seed) {
    let a = seed >>> 0;
    return function next() {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t ^ Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function hashString(value) {
    let hash = 2166136261 >>> 0;
    const text = String(value || 'south-pole-rim');
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

function smoothstep(edge0, edge1, value) {
    const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
}

function createCraterProfile(crater) {
    const seed = hashString(`${crater.id || ''}:${crater.cx}:${crater.cy}:${crater.radius}`);
    const phaseA = (seed / 4294967296) * Math.PI * 2;
    const phaseB = (((seed >>> 8) ^ 0x9e3779b9) / 4294967296) * Math.PI * 2;
    const phaseC = (((seed >>> 16) ^ 0x85ebca6b) / 4294967296) * Math.PI * 2;

    return (angle, distanceRatio) => {
        const warp = 1
            + 0.072 * Math.sin(angle * 3 + phaseA)
            + 0.022 * Math.sin(angle * 5 + phaseB)
            + 0.012 * Math.sin(angle * 8 + phaseC);
        const radius = distanceRatio / warp;

        if (radius >= 1.68) return 0;
        if (crater.scour) return -23 * (1 - smoothstep(0.78, 1.08, radius));
        if (crater.graded) return 14 * (1 - smoothstep(0.75, 1.05, radius));

        const wallShape = 1
            + 0.035 * Math.sin(angle * 2 + phaseB)
            + 0.018 * Math.sin(angle * 5 + phaseC);
        const bowl = -49 * wallShape * (1 - smoothstep(0.58, 0.99, radius));
        const slump = -2.2 * Math.sin(angle * 2 + phaseC)
            * Math.exp(-(((radius - 0.68) / 0.15) ** 2));
        const ridgeWidth = 0.061 * (1
            + 0.14 * Math.sin(angle * 2 + phaseA)
            + 0.07 * Math.sin(angle * 6 + phaseB));
        const ridgeHeight = 34 * (0.91
            + 0.12 * Math.sin(angle * 4 + phaseC)
            + 0.05 * Math.cos(angle * 7 + phaseA));
        const ridge = ridgeHeight
            * Math.exp(-0.5 * ((radius - 0.91) / ridgeWidth) ** 2);
        const skirtFade = smoothstep(0.95, 1.10, radius)
            * (1 - smoothstep(1.05, 1.68, radius));
        const skirtMottle = 0.68
            + 0.19 * Math.sin(angle * 9 + phaseB + radius * 13)
            + 0.13 * Math.sin(angle * 4 - phaseA - radius * 7);
        const skirt = 4.2 * skirtFade * skirtMottle;

        return bowl + slump + ridge + skirt;
    };
}

export function sampleCraterProfile(crater, angle, distanceRatio) {
    if (!crater || !Number.isFinite(angle) || !Number.isFinite(distanceRatio)) return 0;
    return createCraterProfile(crater)(angle, distanceRatio);
}

function makeDetailTextures(gl, site) {
    const size = 512;
    const seed = hashString(`regolith-detail:${site?.id || site?.code || site || 'south-pole-rim'}`);
    const rand = mulberry32(seed);

    const albedoCanvas = document.createElement('canvas');
    albedoCanvas.width = size;
    albedoCanvas.height = size;
    const albedoCtx = albedoCanvas.getContext('2d');
    if (!albedoCtx) throw new Error('Unable to create Regolith detail albedo');
    const albedo = albedoCtx.createImageData(size, size);
    const normal = albedoCtx.createImageData(size, size);

    const makeNoise = (cells) => Float32Array.from({ length: cells * cells }, () => rand());
    const broadNoise = makeNoise(4);
    const mottleNoise = makeNoise(12);
    const grainNoise = makeNoise(128);
    const microNoise = makeNoise(256);
    const height = new Float32Array(size * size);
    function sample(noise, cells, x, y) {
        const gx = x * cells / size;
        const gy = y * cells / size;
        const ix = Math.floor(gx);
        const iy = Math.floor(gy);
        const fx = gx - ix;
        const fy = gy - iy;
        const sx = fx * fx * (3 - 2 * fx);
        const sy = fy * fy * (3 - 2 * fy);
        const at = (dx, dy) => noise[((iy + dy) % cells) * cells + (ix + dx) % cells];
        const top = at(0, 0) * (1 - sx) + at(1, 0) * sx;
        const bottom = at(0, 1) * (1 - sx) + at(1, 1) * sx;
        return top * (1 - sy) + bottom * sy;
    }

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const index = (y * size + x) * 4;
            const broad = sample(broadNoise, 4, x, y);
            const mottle = sample(mottleNoise, 12, x, y);
            const grain = sample(grainNoise, 128, x, y);
            const micro = sample(microNoise, 256, x, y);
            height[y * size + x] = broad * 6.0 + grain * 0.02 + micro * 0.012;
            const tone = 110 + (broad - 0.5) * 10 + (mottle - 0.5) * 2.4
                + (grain - 0.5) * 7 + (micro - 0.5) * 2;
            albedo.data[index] = Math.max(0, Math.min(255, tone - 2));
            albedo.data[index + 1] = Math.max(0, Math.min(255, tone));
            albedo.data[index + 2] = Math.max(0, Math.min(255, tone + 3));
            albedo.data[index + 3] = 255;
        }
    }
    for (let i = 0; i < 30; i++) {
        const cx = rand() * size;
        const cy = rand() * size;
        const radius = 3 + rand() * 7;
        const depth = 0.12 + rand() * 0.12;
        const extent = Math.ceil(radius * 1.45);
        for (let dy = -extent; dy <= extent; dy++) {
            for (let dx = -extent; dx <= extent; dx++) {
                const distance = Math.hypot(dx, dy) / radius;
                if (distance >= 1.45) continue;
                const x = (Math.round(cx) + dx + size) % size;
                const y = (Math.round(cy) + dy + size) % size;
                const bowl = distance < 1 ? -depth * (1 - distance * distance) ** 2 : 0;
                const rim = distance >= 1
                    ? depth * 0.10 * Math.sin(Math.PI * (distance - 1) / 0.45) ** 2 : 0;
                height[y * size + x] += bowl + rim;
            }
        }
    }
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const index = (y * size + x) * 4;
            const nx = (height[y * size + (x + size - 1) % size] - height[y * size + (x + 1) % size]) * 0.9;
            const ny = (height[((y + size - 1) % size) * size + x] - height[((y + 1) % size) * size + x]) * 0.9;
            const length = Math.hypot(nx, ny, 1);
            normal.data[index] = Math.round((nx / length * 0.5 + 0.5) * 255);
            normal.data[index + 1] = Math.round((ny / length * 0.5 + 0.5) * 255);
            normal.data[index + 2] = Math.round((1 / length * 0.5 + 0.5) * 255);
            normal.data[index + 3] = 255;
        }
    }

    albedoCtx.putImageData(albedo, 0, 0);
    const normalCanvas = document.createElement('canvas');
    normalCanvas.width = size;
    normalCanvas.height = size;
    const normalCtx = normalCanvas.getContext('2d');
    if (!normalCtx) throw new Error('Unable to create Regolith detail normal');
    normalCtx.putImageData(normal, 0, 0);

    return [
        { canvas: albedoCanvas, wrap: gl.REPEAT },
        { canvas: normalCanvas, wrap: gl.REPEAT },
    ];
}

function stampMacroFeatureMap(gl, macro, bake) {
    const size = macro.size;
    const worldWidth = bake.worldWidth;
    const worldHeight = bake.worldHeight;
    const padX = bake.padX;
    const padY = bake.padY;
    const tileSize = bake.tileSize;

    const heightCanvas = document.createElement('canvas');
    heightCanvas.width = size;
    heightCanvas.height = size;
    const heightCtx = heightCanvas.getContext('2d');
    if (!heightCtx) throw new Error('Unable to create Regolith height map');
    heightCtx.fillStyle = '#808080';
    heightCtx.fillRect(0, 0, size, size);

    const toMacro = (x, y) => ({
        x: ((x + padX) / worldWidth) * size,
        y: ((y + padY) / worldHeight) * size,
    });

    const heightData = heightCtx.getImageData(0, 0, size, size);
    (bake.craters || []).forEach((crater) => {
        if (!crater) return;
        const point = toMacro(crater.cx * tileSize, crater.cy * tileSize);
        const radius = Math.max(4, crater.radius * tileSize / worldWidth * size);
        const extent = Math.ceil(radius * 1.68 * 1.106);
        const left = Math.max(0, Math.floor(point.x - extent));
        const right = Math.min(size - 1, Math.ceil(point.x + extent));
        const top = Math.max(0, Math.floor(point.y - extent));
        const bottom = Math.min(size - 1, Math.ceil(point.y + extent));
        const profile = createCraterProfile(crater);

        for (let y = top; y <= bottom; y++) {
            for (let x = left; x <= right; x++) {
                const dx = x + 0.5 - point.x;
                const dy = y + 0.5 - point.y;
                const distanceRatio = Math.hypot(dx, dy) / radius;
                if (distanceRatio > 1.68 * 1.106) continue;
                const angle = Math.atan2(dy, dx);
                const index = (y * size + x) * 4;
                const height = Math.max(0, Math.min(255,
                    heightData.data[index] + profile(angle, distanceRatio)));
                heightData.data[index] = height;
                heightData.data[index + 1] = height;
                heightData.data[index + 2] = height;
            }
        }
    });
    heightCtx.putImageData(heightData, 0, 0);

    (bake.roads || []).forEach((road) => {
        if (!road) return;
        const [col, row] = String(road).split(',');
        const point = toMacro(Number(col) * tileSize, Number(row) * tileSize);
        const roadSize = tileSize / worldWidth * size;
        heightCtx.fillStyle = '#a7a7a7';
        heightCtx.fillRect(point.x + roadSize * 0.08, point.y + roadSize * 0.08, roadSize * 0.84, roadSize * 0.84);
    });

    (bake.pads || []).forEach((pad) => {
        if (!pad) return;
        const point = toMacro(pad.col * tileSize, pad.row * tileSize);
        const width = pad.w * tileSize / worldWidth * size;
        const height = pad.h * tileSize / worldHeight * size;
        heightCtx.fillStyle = '#9b9b9b';
        heightCtx.fillRect(point.x, point.y, width, height);
        heightCtx.strokeStyle = '#b2b2b2';
        heightCtx.lineWidth = Math.max(2, width * 0.04);
        heightCtx.strokeRect(point.x + 2, point.y + 2, width - 4, height - 4);
    });

    const normalCanvas = document.createElement('canvas');
    normalCanvas.width = size;
    normalCanvas.height = size;
    const normalCtx = normalCanvas.getContext('2d');
    if (!normalCtx) throw new Error('Unable to create Regolith macro normal');
    const normalData = normalCtx.createImageData(size, size);
    const strength = 8.5;

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const index = (y * size + x) * 4;
            const left = heightData.data[((y * size) + Math.max(0, x - 1)) * 4] / 255;
            const right = heightData.data[((y * size) + Math.min(size - 1, x + 1)) * 4] / 255;
            const up = heightData.data[(Math.max(0, y - 1) * size + x) * 4] / 255;
            const down = heightData.data[(Math.min(size - 1, y + 1) * size + x) * 4] / 255;
            let nx = (left - right) * strength;
            let ny = (up - down) * strength;
            const length = Math.sqrt(nx * nx + ny * ny + 1);
            nx /= length;
            ny /= length;
            const nz = 1 / length;
            normalData.data[index] = Math.round((nx * 0.5 + 0.5) * 255);
            normalData.data[index + 1] = Math.round((ny * 0.5 + 0.5) * 255);
            normalData.data[index + 2] = Math.round((nz * 0.5 + 0.5) * 255);
            normalData.data[index + 3] = 255;
        }
    }
    normalCtx.putImageData(normalData, 0, 0);

    const albedoCanvas = document.createElement('canvas');
    albedoCanvas.width = size;
    albedoCanvas.height = size;
    const albedoCtx = albedoCanvas.getContext('2d');
    if (!albedoCtx) throw new Error('Unable to create Regolith macro albedo');
    albedoCtx.fillStyle = bake.siteId.includes('mare') ? '#242930'
        : bake.siteId.includes('far') ? '#34343a'
        : '#303238';
    albedoCtx.fillRect(0, 0, size, size);

    const rand = mulberry32(hashString(`regolith-macro:${bake.siteId}`));
    for (let i = 0; i < 320; i++) {
        const x = rand() * size;
        const y = rand() * size;
        const radius = 8 + rand() * 38;
        albedoCtx.fillStyle = rand() > 0.5
            ? `rgba(214,218,224,${0.015 + rand() * 0.025})`
            : `rgba(8,8,9,${0.018 + rand() * 0.035})`;
        albedoCtx.beginPath();
        albedoCtx.arc(x, y, radius, 0, Math.PI * 2);
        albedoCtx.fill();
    }

    return [
        { canvas: albedoCanvas, wrap: gl.CLAMP_TO_EDGE },
        { canvas: normalCanvas, wrap: gl.CLAMP_TO_EDGE },
    ];
}

function uploadTexture(gl, canvas, wrap) {
    const texture = gl.createTexture();
    if (!texture) throw new Error('Unable to allocate Regolith texture');
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER,
        wrap === gl.REPEAT ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    if (wrap === gl.REPEAT) gl.generateMipmap(gl.TEXTURE_2D);
    const error = gl.getError();
    if (error !== gl.NO_ERROR) {
        gl.deleteTexture(texture);
        throw new Error(`Regolith texture upload failed: ${error}`);
    }
    return texture;
}

export function createRegolithTerrainGL(options = {}) {
    const canvas = options.canvas || (typeof document !== 'undefined' ? document.createElement('canvas') : null);
    if (!canvas) return null;

    let gl;
    try {
        gl = options.gl || canvas.getContext('webgl', {
            alpha: true,
            premultipliedAlpha: false,
            preserveDrawingBuffer: true,
            antialias: false,
        });
    } catch (error) {
        console.warn('[Regolith terrain] WebGL initialization failed; using Canvas 2D.', error);
        return null;
    }
    if (!gl) {
        console.warn('[Regolith terrain] WebGL unavailable; using Canvas 2D.');
        return null;
    }

    let disposed = false;
    let lost = false;
    let failed = false;
    let program = null;
    let vertex = null;
    let fragment = null;
    let buffer = null;
    const textures = [];
    let bakeSignature = '';
    let bake = null;

    function onContextLost(event) {
        event.preventDefault();
        lost = true;
        console.warn('[Regolith terrain] WebGL context lost; using Canvas 2D.');
    }
    canvas.addEventListener?.('webglcontextlost', onContextLost);

    function dispose() {
        if (disposed) return;
        disposed = true;
        canvas.removeEventListener?.('webglcontextlost', onContextLost);
        textures.forEach((texture) => gl.deleteTexture?.(texture));
        if (buffer) gl.deleteBuffer?.(buffer);
        if (program) gl.deleteProgram?.(program);
        if (vertex) gl.deleteShader?.(vertex);
        if (fragment) gl.deleteShader?.(fragment);
        const extension = gl.getExtension?.('WEBGL_lose_context');
        if (extension && !gl.isContextLost?.()) extension.loseContext();
    }

    try {
        vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
        fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
        program = gl.createProgram();
        if (!program) throw new Error('Unable to allocate Regolith program');
        gl.attachShader(program, vertex);
        gl.attachShader(program, fragment);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            throw new Error(`Regolith shader linking failed: ${gl.getProgramInfoLog(program)}`);
        }
        gl.useProgram(program);

        buffer = gl.createBuffer();
        if (!buffer) throw new Error('Unable to allocate Regolith vertex buffer');
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        const position = gl.getAttribLocation(program, 'position');
        gl.enableVertexAttribArray(position);
        gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

        const names = [
            'uSize', 'uDpr', 'uViewCenter', 'uCamera', 'uScale', 'uWorldPad', 'uMacroSize',
            'uSunDir', 'uSunIntensity', 'uAmbient', 'uGroundTint', 'uDetailAlbedo', 'uDetailNormal',
            'uMacroAlbedo', 'uMacroNormal', 'uLightPos', 'uLightDir',
            'uLightColor', 'uLightRadius', 'uLightCount',
        ];
        const uniforms = Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(program, name)]));
        gl.useProgram(program);

        return {
            bake(nextBake) {
                if (disposed || lost || failed || gl.isContextLost?.()) return false;
                const signatureParts = [
                    nextBake.siteId,
                    nextBake.worldWidth,
                    nextBake.worldHeight,
                    nextBake.bounds?.size,
                    (nextBake.craters || []).map((c) => `${c.id || ''}:${c.cx}:${c.cy}:${c.radius}:${c.graded ? 1 : 0}:${c.scour ? 1 : 0}`).join('|'),
                    (nextBake.roads || []).join('|'),
                    (nextBake.pads || []).map((p) => `${p.col}:${p.row}:${p.w}:${p.h}`).join('|'),
                ];
                const signature = signatureParts.join(':');
                if (signature === bakeSignature && bake) return true;
                try {
                    const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
                    const requestedMacro = 2048;
                    if (maxTexture < 512) throw new Error('Regolith texture size limit is below 512');
                    const macroSize = Math.min(requestedMacro, maxTexture);
                    if (macroSize !== 2048 && macroSize < 256) {
                        throw new Error('Regolith macro texture size limit is too small');
                    }

                    textures.forEach((texture) => gl.deleteTexture(texture));
                    textures.length = 0;

                    const detail = makeDetailTextures(gl, { id: nextBake.siteId });
                    const macroCanvasSize = macroSize;
                    const macroBake = { ...nextBake, size: macroCanvasSize };
                    const macro = stampMacroFeatureMap(gl, { size: macroCanvasSize }, macroBake);

                    gl.activeTexture(gl.TEXTURE0);
                    textures.push(uploadTexture(gl, detail[0].canvas, detail[0].wrap));
                    gl.uniform1i(uniforms.uDetailAlbedo, 0);
                    gl.activeTexture(gl.TEXTURE1);
                    textures.push(uploadTexture(gl, detail[1].canvas, detail[1].wrap));
                    gl.uniform1i(uniforms.uDetailNormal, 1);
                    gl.activeTexture(gl.TEXTURE2);
                    textures.push(uploadTexture(gl, macro[0].canvas, macro[0].wrap));
                    gl.uniform1i(uniforms.uMacroAlbedo, 2);
                    gl.activeTexture(gl.TEXTURE3);
                    textures.push(uploadTexture(gl, macro[1].canvas, macro[1].wrap));
                    gl.uniform1i(uniforms.uMacroNormal, 3);

                    bake = nextBake;
                    bakeSignature = signature;
                    return true;
                } catch (error) {
                    failed = true;
                    console.warn('[Regolith terrain] Failed to prepare textures; using Canvas 2D.', error);
                    return false;
                }
            },
            draw(ctx, layout) {
                if (disposed || lost || failed || !bake || gl.isContextLost?.()) return false;
                const dpr = Math.max(1, Math.min(2, layout.dpr || 1));
                const width = Math.max(1, Math.floor(layout.width * dpr));
                const height = Math.max(1, Math.floor(layout.height * dpr));
                if (canvas.width !== width) canvas.width = width;
                if (canvas.height !== height) canvas.height = height;
                gl.viewport(0, 0, width, height);
                gl.clearColor(0, 0, 0, 0);
                gl.clear(gl.COLOR_BUFFER_BIT);
                gl.useProgram(program);
                gl.uniform2f(uniforms.uSize, width, height);
                gl.uniform1f(uniforms.uDpr, dpr);
                gl.uniform2f(uniforms.uViewCenter, layout.viewCenterX, layout.viewCenterY);
                gl.uniform2f(uniforms.uCamera, layout.cameraX, layout.cameraY);
                gl.uniform1f(uniforms.uScale, layout.scale);
                gl.uniform2f(uniforms.uWorldPad, layout.worldPadX, layout.worldPadY);
                gl.uniform2f(uniforms.uMacroSize, layout.worldWidth, layout.worldHeight);
                gl.uniform3f(uniforms.uSunDir, layout.sun.x, layout.sun.y, layout.sun.z);
                gl.uniform1f(uniforms.uSunIntensity, layout.sunIntensity ?? 1);
                gl.uniform1f(uniforms.uAmbient, layout.ambient);
                const tint = layout.groundTint || [1, 1, 1];
                gl.uniform3f(uniforms.uGroundTint, tint[0], tint[1], tint[2]);

                const lightPos = new Float32Array(24);
                const lightDir = new Float32Array(24);
                const lightColor = new Float32Array(32);
                const lightRadius = new Float32Array(8);
                const lights = (layout.lights || []).slice(0, 8);
                lights.forEach((light, index) => {
                    lightPos[index * 3] = light.x;
                    lightPos[index * 3 + 1] = light.y;
                    lightPos[index * 3 + 2] = light.z || 18;
                    lightDir[index * 3] = light.dx || 0;
                    lightDir[index * 3 + 1] = light.dy || 0;
                    lightDir[index * 3 + 2] = light.dz || 0;
                    lightColor[index * 4] = light.r;
                    lightColor[index * 4 + 1] = light.g;
                    lightColor[index * 4 + 2] = light.b;
                    lightColor[index * 4 + 3] = light.relief || 0;
                    lightRadius[index] = light.radius;
                });
                gl.uniform3fv(uniforms.uLightPos, lightPos);
                gl.uniform3fv(uniforms.uLightDir, lightDir);
                gl.uniform4fv(uniforms.uLightColor, lightColor);
                gl.uniform1fv(uniforms.uLightRadius, lightRadius);
                gl.uniform1f(uniforms.uLightCount, lights.length);

                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
                if (gl.getError?.() !== gl.NO_ERROR) {
                    failed = true;
                    console.warn('[Regolith terrain] WebGL draw failed; using Canvas 2D.');
                    return false;
                }
                ctx.drawImage(canvas, 0, 0, layout.width, layout.height);
                return true;
            },
            isReady() {
                return !disposed && !lost && !failed && Boolean(bake);
            },
            dispose,
        };
    } catch (error) {
        console.warn('[Regolith terrain] WebGL initialization failed; using Canvas 2D.', error);
        dispose();
        return null;
    }
}
