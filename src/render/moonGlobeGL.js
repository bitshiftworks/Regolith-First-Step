const VERTEX_SHADER = `
attribute vec2 position;
void main() {
    gl_Position = vec4(position, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `
precision highp float;
uniform sampler2D colorMap;
uniform sampler2D elevationMap;
uniform vec2 size;
uniform vec2 center;
uniform float radius;
uniform float rotation;
uniform float tilt;
uniform vec3 sun;
uniform vec2 elevationTexel;

const float PI = 3.141592653589793;

float elevation(vec2 uv) {
    return texture2D(elevationMap, uv).r;
}

void main() {
    vec2 p = (vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) - center) / radius;
    float discriminant = 1.0 - dot(p, p);
    float edge = smoothstep(-1.0 / radius, 1.0 / radius, discriminant);
    if (edge <= 0.0) discard;
    vec3 normal = vec3(p, sqrt(max(discriminant, 0.0)));

    float ct = cos(tilt);
    float st = sin(tilt);
    float y0 = normal.y * ct + normal.z * st;
    float z0 = -normal.y * st + normal.z * ct;
    float lat = asin(clamp(-y0, -1.0, 1.0));
    float lon = atan(normal.x, z0) - rotation;
    vec2 uv = vec2(0.5 + lon / (2.0 * PI), 0.5 + lat / PI);

    // Smoothed central differences suppress quantization in the 8-bit elevation map.
    vec2 texel = elevationTexel;
    float east = (elevation(uv + vec2(texel.x, 0.0)) * 2.0
        + elevation(uv + vec2(texel.x, texel.y))
        + elevation(uv + vec2(texel.x, -texel.y))) * 0.25;
    float west = (elevation(uv - vec2(texel.x, 0.0)) * 2.0
        + elevation(uv + vec2(-texel.x, texel.y))
        + elevation(uv - texel)) * 0.25;
    float north = (elevation(uv + vec2(0.0, texel.y)) * 2.0
        + elevation(uv + vec2(texel.x, texel.y))
        + elevation(uv + vec2(-texel.x, texel.y))) * 0.25;
    float south = (elevation(uv - vec2(0.0, texel.y)) * 2.0
        + elevation(uv + vec2(texel.x, -texel.y))
        + elevation(uv - texel)) * 0.25;
    float angle = lon + rotation;
    vec3 tangentEast = vec3(cos(angle), sin(angle) * st, -sin(angle) * ct);
    vec3 tangentNorth = vec3(-sin(lat) * sin(angle),
        -cos(lat) * ct + sin(lat) * cos(angle) * st,
        -cos(lat) * st - sin(lat) * cos(angle) * ct);
    vec2 slope = clamp(vec2(east - west, north - south), -0.12, 0.12);
    vec3 reliefNormal = normalize(normal - 1.1 * (slope.x * tangentEast + slope.y * tangentNorth));
    float daylight = max(dot(reliefNormal, sun), 0.0);
    float limb = 0.84 + 0.16 * sqrt(max(normal.z, 0.0));
    vec3 albedo = texture2D(colorMap, uv).rgb;
    albedo = clamp((albedo - 0.5) * 1.12 + 0.53, 0.0, 1.0);
    vec3 light = vec3(0.12, 0.14, 0.18) + vec3(0.92, 0.89, 0.84) * daylight;
    gl_FragColor = vec4(albedo * light * limb, edge);
}`;

function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Unable to allocate Moon shader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const message = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error(`Moon shader compilation failed: ${message}`);
    }
    return shader;
}

export function createMoonGlobeGL() {
    const canvas = document.createElement('canvas');
    let gl;
    try {
        gl = canvas.getContext('webgl', {
            alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: true,
        });
    } catch (error) {
        console.warn('[Moon globe] WebGL initialization failed; using procedural Moon.', error);
        return null;
    }
    if (!gl) {
        console.warn('[Moon globe] WebGL unavailable; using procedural Moon.');
        return null;
    }

    let program = null;
    let vertex = null;
    let fragment = null;
    let buffer = null;
    const textures = [];
    const images = [];
    let disposed = false;
    let lost = false;
    let failed = false;
    let ready = 0;
    let lastFrame = '';

    function onContextLost(event) {
        event.preventDefault();
        lost = true;
        console.warn('[Moon globe] WebGL context lost; using procedural Moon.');
    }
    canvas.addEventListener('webglcontextlost', onContextLost);

    function dispose() {
        if (disposed) return;
        disposed = true;
        canvas.removeEventListener('webglcontextlost', onContextLost);
        images.forEach((image) => { image.onload = null; image.onerror = null; });
        textures.forEach((texture) => gl.deleteTexture(texture));
        if (buffer) gl.deleteBuffer(buffer);
        if (program) gl.deleteProgram(program);
        if (vertex) gl.deleteShader(vertex);
        if (fragment) gl.deleteShader(fragment);
        const extension = gl.getExtension('WEBGL_lose_context');
        if (extension && !gl.isContextLost()) extension.loseContext();
    }

    try {
        vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
        fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
        program = gl.createProgram();
        if (!program) throw new Error('Unable to allocate Moon program');
        gl.attachShader(program, vertex);
        gl.attachShader(program, fragment);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            throw new Error(`Moon shader linking failed: ${gl.getProgramInfoLog(program)}`);
        }
        gl.useProgram(program);
        buffer = gl.createBuffer();
        if (!buffer) throw new Error('Unable to allocate Moon vertex buffer');
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        const position = gl.getAttribLocation(program, 'position');
        gl.enableVertexAttribArray(position);
        gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

        const uniforms = Object.fromEntries(
            ['size', 'center', 'radius', 'rotation', 'tilt', 'sun', 'elevationTexel'].map((name) =>
                [name, gl.getUniformLocation(program, name)])
        );
        ['lroc_color_2k.jpg', 'ldem_3_8bit.jpg'].forEach((filename, unit) => {
            const texture = gl.createTexture();
            if (!texture) throw new Error('Unable to allocate Moon texture');
            textures.push(texture);
            gl.activeTexture(gl.TEXTURE0 + unit);
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.uniform1i(gl.getUniformLocation(program, unit === 0 ? 'colorMap' : 'elevationMap'), unit);
            const image = new Image();
            images.push(image);
            image.onload = () => {
                if (disposed || lost) return;
                try {
                    let source = image;
                    const width = 2 ** Math.ceil(Math.log2(image.naturalWidth));
                    const height = 2 ** Math.ceil(Math.log2(image.naturalHeight));
                    if (width > gl.getParameter(gl.MAX_TEXTURE_SIZE) || height > gl.getParameter(gl.MAX_TEXTURE_SIZE)) {
                        throw new Error('Moon texture exceeds the WebGL texture size limit');
                    }
                    if (width !== image.naturalWidth || height !== image.naturalHeight) {
                        const scaled = document.createElement('canvas');
                        scaled.width = width;
                        scaled.height = height;
                        const scaledCtx = scaled.getContext('2d');
                        if (!scaledCtx) throw new Error('Unable to resize Moon texture');
                        scaledCtx.drawImage(image, 0, 0, width, height);
                        source = scaled;
                    }
                    gl.activeTexture(gl.TEXTURE0 + unit);
                    gl.bindTexture(gl.TEXTURE_2D, texture);
                    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
                    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
                    const error = gl.getError();
                    if (error !== gl.NO_ERROR) throw new Error(`Moon texture upload failed: ${error}`);
                    if (unit === 1) gl.uniform2f(uniforms.elevationTexel, 1 / width, 1 / height);
                    ready++;
                } catch (error) {
                    failed = true;
                    console.warn(`[Moon globe] Failed to prepare ${filename}; using procedural Moon.`, error);
                }
            };
            image.onerror = () => {
                if (!disposed) {
                    failed = true;
                    console.warn(`[Moon globe] Failed to load ${filename}; using procedural Moon.`);
                }
            };
            image.src = `${import.meta.env.BASE_URL}assets/moon/${filename}`;
        });

        return {
            draw(ctx, layout, dpr, rotation, tilt, sun) {
                if (disposed || lost || failed || gl.isContextLost() || ready !== 2) return false;
                const left = Math.floor((layout.cx - layout.radius) * dpr) - 2;
                const top = Math.floor((layout.cy - layout.radius) * dpr) - 2;
                const right = Math.ceil((layout.cx + layout.radius) * dpr) + 2;
                const bottom = Math.ceil((layout.cy + layout.radius) * dpr) + 2;
                const width = right - left;
                const height = bottom - top;
                const centerX = layout.cx * dpr - left;
                const centerY = layout.cy * dpr - top;
                const pixelRadius = layout.radius * dpr;
                const frame = [width, height, centerX, centerY, pixelRadius, rotation, tilt, sun.x, sun.y, sun.z].join(',');
                if (frame !== lastFrame) {
                    if (canvas.width !== width) canvas.width = width;
                    if (canvas.height !== height) canvas.height = height;
                    gl.viewport(0, 0, width, height);
                    gl.clearColor(0, 0, 0, 0);
                    gl.clear(gl.COLOR_BUFFER_BIT);
                    gl.uniform2f(uniforms.size, width, height);
                    gl.uniform2f(uniforms.center, centerX, centerY);
                    gl.uniform1f(uniforms.radius, pixelRadius);
                    gl.uniform1f(uniforms.rotation, rotation);
                    gl.uniform1f(uniforms.tilt, tilt);
                    gl.uniform3f(uniforms.sun, sun.x, sun.y, sun.z);
                    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
                    lastFrame = frame;
                }
                ctx.drawImage(canvas, left / dpr, top / dpr, width / dpr, height / dpr);
                return true;
            },
            dispose,
        };
    } catch (error) {
        console.warn('[Moon globe] WebGL initialization failed; using procedural Moon.', error);
        dispose();
        return null;
    }
}
