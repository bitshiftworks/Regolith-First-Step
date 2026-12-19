import { LANDING_ZONES } from '../data/config.js';
import { GameState } from '../sim/state.js';
import { AudioFX } from '../audio/audio.js';
import { createMoonGlobeGL } from './moonGlobeGL.js';

/* ===================================================================
         4. PHASE 1 RENDERER: PROCEDURAL 3D-PROJECTED LUNAR GLOBE
         =================================================================== */
export const OrbitRenderer = (function createOrbitRenderer() {
    function mulberry32(seed) {
        let a = seed >>> 0;
        return function () {
            a |= 0;
            a = (a + 0x6d2b79f5) | 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    const rand = mulberry32(19690720);

    const STARS = Array.from({ length: 240 }, () => ({
        x: rand(),
        y: rand(),
        r: 0.4 + rand() * 1.1,
        alpha: 0.14 + rand() * 0.48,
        twinklePhase: rand() * Math.PI * 2,
        twinkleSpeed: 0.35 + rand() * 0.95,
        tint: rand() > 0.86 ? '#dbeafe' : rand() > 0.8 ? '#fef3c7' : '#f1f5f9',
    }));

    const BASE_MARIA = [
        { lat: 24, lon: -20, rx: 0.34, ry: 0.27, rot: 0.2, alpha: 0.42 },
        { lat: 10, lon: -48, rx: 0.38, ry: 0.44, rot: -0.25, alpha: 0.38 },
        { lat: 26, lon: 18, rx: 0.21, ry: 0.19, rot: 0.1, alpha: 0.41 },
        { lat: 9, lon: 31, rx: 0.25, ry: 0.2, rot: -0.15, alpha: 0.44 },
        { lat: -14, lon: 34, rx: 0.19, ry: 0.15, rot: 0.3, alpha: 0.37 },
        { lat: -22, lon: -16, rx: 0.24, ry: 0.16, rot: -0.1, alpha: 0.35 },
        { lat: 17, lon: 59, rx: 0.15, ry: 0.14, rot: 0.0, alpha: 0.43 },
        { lat: -48, lon: 172, rx: 0.46, ry: 0.36, rot: 0.12, alpha: 0.32 },
        { lat: 28, lon: 148, rx: 0.17, ry: 0.15, rot: -0.2, alpha: 0.28 },
    ];

    // Multi-lobe dark basaltic maria basins
    const MARIA = [];
    BASE_MARIA.forEach((m) => {
        MARIA.push(m);
        const lobeCount = 3 + Math.floor(rand() * 2);
        for (let i = 0; i < lobeCount; i++) {
            const angle = (i / lobeCount) * Math.PI * 2 + rand() * 0.9;
            const spread = 0.55 + rand() * 0.35;
            MARIA.push({
                lat: Math.max(-82, Math.min(82, m.lat + Math.sin(angle) * m.ry * 42 * spread)),
                lon: m.lon + Math.cos(angle) * m.rx * 48 * spread,
                rx: m.rx * (0.45 + rand() * 0.32),
                ry: m.ry * (0.45 + rand() * 0.32),
                rot: m.rot + (rand() - 0.5) * 0.9,
                alpha: m.alpha * (0.62 + rand() * 0.28),
            });
        }
    });

    // Spherical-projected anorthositic highland & basalt regolith mottling
    const ALBEDO_PATCHES = Array.from({ length: 185 }, () => {
        const lat = (Math.asin(2 * rand() - 1) * 180) / Math.PI;
        const lon = rand() * 360 - 180;
        const bright = rand() > 0.46;
        return {
            lat,
            lon,
            r: 0.022 + rand() * 0.082,
            bright,
            alpha: bright ? 0.04 + rand() * 0.06 : 0.045 + rand() * 0.075,
        };
    });

    function buildRayProfile(hasRays) {
        if (!hasRays) return null;
        const count = 12 + Math.floor(rand() * 6);
        return Array.from({ length: count }, (_, idx) => ({
            angle: (idx / count) * Math.PI * 2 + (rand() - 0.5) * 0.28,
            len: 2.2 + rand() * 2.6,
            width: 0.65 + rand() * 1.05,
            alpha: 0.1 + rand() * 0.13,
        }));
    }

    // Real IAU lunar craters (selenographic lat/lon in degrees, diameter in km)
    const NAMED_CRATERS = [
        // Iconic Nearside Rayed & Terraced Craters
        { name: 'Tycho', lat: -43.3, lon: -11.4, diameterKm: 85, depth: 0.94, rays: true },
        { name: 'Copernicus', lat: 9.6, lon: -20.1, diameterKm: 93, depth: 0.90, rays: true },
        { name: 'Aristarchus', lat: 23.7, lon: -47.5, diameterKm: 40, depth: 0.88, rays: true },
        { name: 'Kepler', lat: 8.1, lon: -38.0, diameterKm: 32, depth: 0.84, rays: true },
        { name: 'Theophilus', lat: -11.4, lon: 26.4, diameterKm: 100, depth: 0.90, rays: true },
        { name: 'Langrenus', lat: -8.9, lon: 60.9, diameterKm: 132, depth: 0.88, rays: true },
        { name: 'Proclus', lat: 16.1, lon: 46.8, diameterKm: 28, depth: 0.86, rays: true },
        { name: 'Aristillus', lat: 33.9, lon: 1.2, diameterKm: 55, depth: 0.85, rays: true },

        // Major Nearside Walled Plains & Lava-Flooded Basins
        { name: 'Bailly', lat: -66.8, lon: -68.9, diameterKm: 300, depth: 0.82, rays: false },
        { name: 'Clavius', lat: -58.4, lon: -14.4, diameterKm: 231, depth: 0.88, rays: false },
        { name: 'Schickard', lat: -44.4, lon: -55.1, diameterKm: 212, depth: 0.72, rays: false, darkFloor: true },
        { name: 'Humboldt', lat: -27.0, lon: 80.9, diameterKm: 207, depth: 0.82, rays: false },
        { name: 'Janssen', lat: -44.9, lon: 41.5, diameterKm: 201, depth: 0.76, rays: false },
        { name: 'Petavius', lat: -25.3, lon: 60.4, diameterKm: 184, depth: 0.86, rays: false },
        { name: 'Grimaldi', lat: -5.2, lon: -68.6, diameterKm: 173, depth: 0.70, rays: false, darkFloor: true },
        { name: 'Maginus', lat: -50.0, lon: -6.0, diameterKm: 156, depth: 0.80, rays: false },
        { name: 'Ptolemaeus', lat: -9.2, lon: -1.8, diameterKm: 154, depth: 0.72, rays: false },
        { name: 'Longomontanus', lat: -49.5, lon: -21.7, diameterKm: 145, depth: 0.80, rays: false },
        { name: 'Cleomedes', lat: 27.7, lon: 55.5, diameterKm: 131, depth: 0.78, rays: false },
        { name: 'Endymion', lat: 53.9, lon: 57.0, diameterKm: 122, depth: 0.76, rays: false, darkFloor: true },
        { name: 'Alphonsus', lat: -13.4, lon: -2.8, diameterKm: 119, depth: 0.78, rays: false },
        { name: 'Moretus', lat: -70.6, lon: -5.8, diameterKm: 114, depth: 0.86, rays: false },
        { name: 'Gassendi', lat: -17.5, lon: -39.9, diameterKm: 111, depth: 0.80, rays: false },
        { name: 'Plato', lat: 51.6, lon: -9.3, diameterKm: 101, depth: 0.76, rays: false, darkFloor: true },
        { name: 'Arzachel', lat: -18.2, lon: -1.9, diameterKm: 97, depth: 0.84, rays: false },
        { name: 'Posidonius', lat: 31.8, lon: 29.9, diameterKm: 95, depth: 0.74, rays: false },
        { name: 'Atlas', lat: 46.7, lon: 44.4, diameterKm: 87, depth: 0.82, rays: false },
        { name: 'Archimedes', lat: 29.7, lon: -4.0, diameterKm: 81, depth: 0.74, rays: false, darkFloor: true },

        // South Pole & Far Side / South Pole-Aitken Basin
        { name: 'Shackleton', lat: -89.7, lon: 129.8, diameterKm: 21, depth: 0.96, rays: false },
        { name: 'Schrödinger', lat: -75.0, lon: 132.4, diameterKm: 316, depth: 0.86, rays: false },
        { name: 'Planck', lat: -57.9, lon: 135.8, diameterKm: 319, depth: 0.80, rays: false },
        { name: 'Von Kármán', lat: -44.8, lon: 175.9, diameterKm: 186, depth: 0.82, rays: false, darkFloor: true },
        { name: 'Leibnitz', lat: -38.3, lon: 179.2, diameterKm: 245, depth: 0.82, rays: false },
        { name: 'Apollo', lat: -36.1, lon: -151.8, diameterKm: 524, depth: 0.82, rays: false, darkFloor: true },
        { name: 'Oppenheimer', lat: -35.2, lon: -166.3, diameterKm: 208, depth: 0.80, rays: false },
        { name: 'Tsiolkovskiy', lat: -20.4, lon: 129.1, diameterKm: 184, depth: 0.88, rays: false, darkFloor: true },
        { name: 'Gagarin', lat: -20.2, lon: 149.2, diameterKm: 265, depth: 0.78, rays: false },
        { name: 'Mendeleev', lat: 5.7, lon: 140.9, diameterKm: 313, depth: 0.80, rays: false },
        { name: 'Korolev', lat: -4.0, lon: -157.4, diameterKm: 437, depth: 0.84, rays: false },
        { name: 'Hertzsprung', lat: 2.6, lon: -129.2, diameterKm: 536, depth: 0.80, rays: false },
    ];

    function kmToGlobeRadius(diameterKm) {
        // Preserves visual hierarchy from 21 km (Shackleton ~0.023) to 536 km basins (0.155)
        return Math.min(0.155, Math.max(0.022, Math.pow(diameterKm / 1737.4, 0.62) * 0.36));
    }

    function angularSeparationRad(lat1Deg, lon1Deg, lat2Deg, lon2Deg) {
        const p1 = (lat1Deg * Math.PI) / 180;
        const p2 = (lat2Deg * Math.PI) / 180;
        const dLon = ((lon2Deg - lon1Deg) * Math.PI) / 180;
        const cosAngle =
            Math.sin(p1) * Math.sin(p2) +
            Math.cos(p1) * Math.cos(p2) * Math.cos(dLon);
        return Math.acos(Math.max(-1, Math.min(1, cosAngle)));
    }

    const CRATERS = NAMED_CRATERS.map((c) => ({
        name: c.name,
        diameterKm: c.diameterKm,
        lat: c.lat,
        lon: c.lon,
        r: kmToGlobeRadius(c.diameterKm),
        depth: c.depth,
        darkFloor: Boolean(c.darkFloor),
        rays: buildRayProfile(Boolean(c.rays)),
    }));

    // Fill remaining regolith with smaller secondary craters that never overlap named craters
    let attempts = 0;
    while (CRATERS.length < NAMED_CRATERS.length + 60 && attempts < 450) {
        attempts++;
        const lat = (Math.asin(2 * rand() - 1) * 180) / Math.PI;
        const lon = rand() * 360 - 180;
        const r = 0.012 + Math.pow(rand(), 2.4) * 0.026;

        const overlaps = CRATERS.some(
            (existing) => angularSeparationRad(lat, lon, existing.lat, existing.lon) < (r + existing.r) * 1.15
        );
        if (overlaps) continue;

        CRATERS.push({
            name: null,
            diameterKm: null,
            lat,
            lon,
            r,
            depth: 0.45 + rand() * 0.42,
            darkFloor: false,
            rays: null,
        });
    }

    // Painter's order: oldest/largest basins first, fresh rayed impacts on top
    CRATERS.sort((a, b) => {
        if (Boolean(a.rays) !== Boolean(b.rays)) return a.rays ? 1 : -1;
        return b.r - a.r;
    });

    const SUN = (function () {
        const sx = -0.68;
        const sy = -0.22;
        const sz = 0.7;
        const len = Math.hypot(sx, sy, sz);
        return { x: sx / len, y: sy / len, z: sz / len };
    })();

    let projectedMarkers = [];
    let moonLayout = { cx: 0, cy: 0, radius: 200 };
    let moonGlobeGL = null;
    let moonGlobeAttempted = false;

    GameState.subscribe((eventType) => {
        if (eventType === 'PHASE_CHANGED' && GameState.phase !== 'ORBIT_SELECT') {
            if (moonGlobeGL) moonGlobeGL.dispose();
            moonGlobeGL = null;
            moonGlobeAttempted = false;
        }
    });

    function computeLayout(width, height) {
        moonLayout.width = width;
        moonLayout.height = height;

        const isMobileLandscape = height <= 550 && width > height;
        if (isMobileLandscape) {
            const hudH = 44;
            const leftW = width * 0.45;
            const availH = Math.max(120, height - hudH - 42);
            moonLayout.cx = leftW * 0.5;
            moonLayout.cy = hudH + availH * 0.48;
            moonLayout.radius = Math.max(
                64,
                Math.min(leftW * 0.38, availH * 0.42, 180)
            );
            return;
        }

        const hudEl = document.querySelector('.hud-bar');
        const measuredHudH = hudEl ? Math.ceil(hudEl.getBoundingClientRect().height) : 0;
        const hudH = measuredHudH > 0 ? measuredHudH : (width < 768 ? 108 : 52);

        const isNarrow = width <= 820;
        if (isNarrow) {
            const isPortrait = height > width;
            if (isPortrait) {
                const topBound = hudH + 50;
                const bottomBound = height * 0.45;
                const openH = Math.max(150, bottomBound - topBound);
                moonLayout.cx = width * 0.5;
                moonLayout.cy = topBound + openH * 0.49;
                moonLayout.radius = Math.max(
                    60,
                    Math.min(width * 0.21, openH * 0.31, 145)
                );
                return;
            }

            const availH = Math.max(140, (height - hudH) * 0.45);
            moonLayout.cx = width * 0.5;
            moonLayout.cy = hudH + availH * 0.54;
            moonLayout.radius = Math.max(
                60,
                Math.min(width * 0.21, availH * 0.42, 220)
            );
            return;
        }

        const panelW = width <= 1060 ? 360 : 416;
        const availW = width - panelW;
        const availH = height - hudH;

        moonLayout.cx = availW * 0.5;
        moonLayout.cy = hudH + availH * 0.5;
        moonLayout.radius = Math.max(
            110,
            Math.min(availW * 0.34, availH * 0.36, 265)
        );
    }

    function normalizeAngle(rad) {
        let a = rad % (Math.PI * 2);
        if (a > Math.PI) a -= Math.PI * 2;
        if (a < -Math.PI) a += Math.PI * 2;
        return a;
    }

    function projectSpherePoint(latDeg, lonDeg) {
        const lat = (latDeg * Math.PI) / 180;
        const lon = (lonDeg * Math.PI) / 180 + GameState.orbit.rotationLon;
        const tilt = GameState.orbit.axialTilt;

        const cosLat = Math.cos(lat);
        const x0 = cosLat * Math.sin(lon);
        const y0 = -Math.sin(lat);
        const z0 = cosLat * Math.cos(lon);

        const cosT = Math.cos(tilt);
        const sinT = Math.sin(tilt);
        const x = x0;
        const y = y0 * cosT - z0 * sinT;
        const z = y0 * sinT + z0 * cosT;

        return {
            x,
            y,
            z,
            sx: moonLayout.cx + x * moonLayout.radius,
            sy: moonLayout.cy + y * moonLayout.radius,
        };
    }

    function screenToSphere(mx, my) {
        const dx = (mx - moonLayout.cx) / moonLayout.radius;
        const dy = (my - moonLayout.cy) / moonLayout.radius;
        const r2 = dx * dx + dy * dy;
        if (r2 > 1) return null;

        const z = Math.sqrt(1 - r2);
        const tilt = -GameState.orbit.axialTilt;
        const cosT = Math.cos(tilt);
        const sinT = Math.sin(tilt);

        const x0 = dx;
        const y0 = dy * cosT - z * sinT;
        const z0 = dy * sinT + z * cosT;

        const lat = Math.asin(Math.max(-1, Math.min(1, -y0)));
        const lon = normalizeAngle(Math.atan2(x0, z0) - GameState.orbit.rotationLon);

        return {
            latDeg: (lat * 180) / Math.PI,
            lonDeg: (lon * 180) / Math.PI,
        };
    }

    function drawSpaceBackdrop(ctx, width, height, timeSec) {
        const bgGrad = ctx.createRadialGradient(
            moonLayout.cx,
            moonLayout.cy,
            moonLayout.radius * 0.4,
            moonLayout.cx,
            moonLayout.cy,
            Math.max(width, height) * 0.9
        );
        bgGrad.addColorStop(0, '#0a0d12');
        bgGrad.addColorStop(0.55, '#06080c');
        bgGrad.addColorStop(1, '#030406');
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, width, height);

        ctx.save();
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.026)';
        ctx.lineWidth = 1;
        const step = 64;
        ctx.beginPath();
        for (let x = (width % step) * 0.5; x < width; x += step) {
            ctx.moveTo(x, 0);
            ctx.lineTo(x, height);
        }
        for (let y = 52; y < height; y += step) {
            ctx.moveTo(0, y);
            ctx.lineTo(width, y);
        }
        ctx.stroke();
        ctx.restore();

        for (let i = 0; i < STARS.length; i++) {
            const s = STARS[i];
            const twinkle =
                0.78 + 0.22 * Math.sin(timeSec * s.twinkleSpeed + s.twinklePhase);
            ctx.globalAlpha = s.alpha * twinkle;
            ctx.fillStyle = s.tint;
            ctx.beginPath();
            ctx.arc(s.x * width, s.y * height, s.r, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
    }

    function drawOrbitalRing(ctx) {
        const { cx, cy, radius } = moonLayout;
        const outerR = radius * 1.18;

        ctx.save();
        ctx.translate(cx, cy);

        ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(0, 0, outerR, 0, Math.PI * 2);
        ctx.stroke();

        for (let deg = 0; deg < 360; deg += 5) {
            const rad = (deg * Math.PI) / 180;
            const isMajor = deg % 30 === 0;
            const tickLen = isMajor ? 9 : 4;
            ctx.strokeStyle = isMajor
                ? 'rgba(34, 211, 238, 0.42)'
                : 'rgba(148, 163, 184, 0.2)';
            ctx.beginPath();
            ctx.moveTo(Math.cos(rad) * outerR, Math.sin(rad) * outerR);
            ctx.lineTo(
                Math.cos(rad) * (outerR + tickLen),
                Math.sin(rad) * (outerR + tickLen)
            );
            ctx.stroke();
        }

        ctx.font = '500 10px "IBM Plex Mono", monospace';
        ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        [
            { label: '000° N', angle: -Math.PI / 2 },
            { label: '090° E', angle: 0 },
            { label: '180° S', angle: Math.PI / 2 },
            { label: '270° W', angle: Math.PI },
        ].forEach((c) => {
            const lr = outerR + 24;
            ctx.fillText(c.label, Math.cos(c.angle) * lr, Math.sin(c.angle) * lr);
        });

        const sunAngle = Math.atan2(SUN.y, SUN.x);
        const arrowOuter = outerR + 34;
        const arrowInner = outerR + 12;
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.65)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(Math.cos(sunAngle) * arrowOuter, Math.sin(sunAngle) * arrowOuter);
        ctx.lineTo(Math.cos(sunAngle) * arrowInner, Math.sin(sunAngle) * arrowInner);
        ctx.stroke();

        ctx.fillStyle = 'rgba(245, 158, 11, 0.85)';
        const rawSunX = Math.cos(sunAngle) * (arrowOuter + 14) - 24;
        const minLocalX = -cx + 44;
        const solarLabel = 'SOLAR VECTOR';
        const solarLabelX = Math.max(minLocalX, rawSunX);
        const solarLabelY = Math.sin(sunAngle) * (arrowOuter + 14) - 8;
        const solarFont = '500 10px "IBM Plex Mono", monospace';
        ctx.font = solarFont;
        const solarLabelWidth = ctx.measureText(solarLabel).width;
        const solarLabelHeight = 12;
        let labelX = solarLabelX;
        let labelY = solarLabelY;

        const mare = LANDING_ZONES.find((zone) => zone.code === 'LZ-02');
        if (mare) {
            const marker = projectSpherePoint(mare.latDeg, mare.lonDeg);
            if (marker.z > 0.04) {
                const tagText = `${mare.code} ${mare.name.toUpperCase()}`;
                ctx.font = '600 10px "IBM Plex Mono", monospace';
                const boxW = ctx.measureText(tagText).width + 14;
                const boxH = 20;
                let dirX = marker.x >= 0 ? 1 : -1;
                if (dirX > 0 && marker.sx + 36 + boxW > (moonLayout.width || window.innerWidth || 400) - 8) {
                    dirX = -1;
                } else if (dirX < 0 && marker.sx - 36 - boxW < 8) {
                    dirX = 1;
                }
                const elbowX = dirX * 20;
                const elbowY = marker.y < -0.55 ? 15 : -15;
                const lineEndX = elbowX + dirX * 12;
                const rawTagX = dirX > 0 ? lineEndX : lineEndX - boxW;
                const minTagX = 8 - marker.sx;
                const maxTagX = (moonLayout.width || window.innerWidth || 400) - boxW - 8 - marker.sx;
                const tagX = Math.max(minTagX, Math.min(maxTagX, rawTagX));
                const tagY = elbowY - boxH * 0.5;
                const tagBounds = {
                    left: marker.sx + tagX,
                    right: marker.sx + tagX + boxW,
                    top: marker.sy + tagY,
                    bottom: marker.sy + tagY + boxH,
                };
                const offsets = [
                    [0, -16], [0, 16], [-16, 0], [16, 0],
                    [0, -28], [0, 28], [-32, 0], [32, 0],
                ];
                const overlapsTag = (x, y) => {
                    const left = cx + x - solarLabelWidth * 0.5;
                    const right = cx + x + solarLabelWidth * 0.5;
                    const top = cy + y - solarLabelHeight * 0.5;
                    const bottom = cy + y + solarLabelHeight * 0.5;
                    return left < tagBounds.right + 4 &&
                        right > tagBounds.left - 4 &&
                        top < tagBounds.bottom + 4 &&
                        bottom > tagBounds.top - 4;
                };
                const clearOffset = offsets.find(([dx, dy]) =>
                    !overlapsTag(solarLabelX + dx, solarLabelY + dy));
                if (clearOffset) {
                    labelX += clearOffset[0];
                    labelY += clearOffset[1];
                }
            }
        }

        ctx.font = solarFont;
        ctx.fillText(
            solarLabel,
            labelX,
            labelY
        );

        ctx.restore();
    }

    function getCraftPosition(angle) {
        const orbitR = moonLayout.radius * 1.32;
        const incl = 0.32;
        const x = Math.cos(angle) * orbitR;
        const yFlat = Math.sin(angle) * orbitR * 0.34;
        const z = Math.sin(angle);

        const rx = x * Math.cos(incl) - yFlat * Math.sin(incl);
        const ry = x * Math.sin(incl) + yFlat * Math.cos(incl);

        return { sx: moonLayout.cx + rx, sy: moonLayout.cy + ry, z };
    }

    function drawOrbitPathHalf(ctx, frontHalf) {
        ctx.save();
        ctx.beginPath();
        const steps = 90;
        let penDown = false;
        for (let i = 0; i <= steps; i++) {
            const a = (i / steps) * Math.PI * 2;
            const p = getCraftPosition(a);
            const visible = frontHalf ? p.z >= 0 : p.z < 0;
            if (visible) {
                if (!penDown) {
                    ctx.moveTo(p.sx, p.sy);
                    penDown = true;
                } else {
                    ctx.lineTo(p.sx, p.sy);
                }
            } else {
                penDown = false;
            }
        }
        ctx.strokeStyle = frontHalf
            ? 'rgba(34, 211, 238, 0.38)'
            : 'rgba(34, 211, 238, 0.12)';
        ctx.setLineDash([4, 6]);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);

        const craft = getCraftPosition(GameState.orbit.craftOrbitAngle);
        if ((frontHalf && craft.z >= 0) || (!frontHalf && craft.z < 0)) {
            const ahead = getCraftPosition(GameState.orbit.craftOrbitAngle + 0.06);
            const heading = Math.atan2(ahead.sy - craft.sy, ahead.sx - craft.sx);

            ctx.save();
            ctx.translate(craft.sx, craft.sy);
            ctx.rotate(heading);
            ctx.globalAlpha = frontHalf ? 1 : 0.45;
            ctx.fillStyle = '#22D3EE';
            ctx.beginPath();
            ctx.moveTo(7, 0);
            ctx.lineTo(-4, -4);
            ctx.lineTo(-2, 0);
            ctx.lineTo(-4, 4);
            ctx.closePath();
            ctx.fill();
            ctx.restore();

            if (frontHalf) {
                ctx.font = '500 10px "IBM Plex Mono", monospace';
                ctx.fillStyle = 'rgba(34, 211, 238, 0.85)';
                ctx.fillText('LTV-01', craft.sx + 10, craft.sy - 6);
            }
        }

        ctx.restore();
    }

    function drawGraticuleLines(ctx) {
        ctx.save();
        ctx.lineWidth = 0.8;

        for (let lat = -60; lat <= 60; lat += 30) {
            for (let lon = -180; lon < 180; lon += 12) {
                const p1 = projectSpherePoint(lat, lon);
                const p2 = projectSpherePoint(lat, lon + 12);
                if (p1.z <= 0 && p2.z <= 0) continue;

                const avgZ = Math.max(0, (p1.z + p2.z) * 0.5);
                const lightDot = p1.x * SUN.x + p1.y * SUN.y + p1.z * SUN.z;
                const alpha = (0.04 + Math.max(0, lightDot) * 0.09) * Math.min(1, avgZ * 2.2);

                ctx.strokeStyle = `rgba(34, 211, 238, ${alpha.toFixed(3)})`;
                ctx.beginPath();
                ctx.moveTo(p1.sx, p1.sy);
                ctx.lineTo(p2.sx, p2.sy);
                ctx.stroke();
            }
        }

        for (let lon = -180; lon < 180; lon += 30) {
            for (let lat = -84; lat < 84; lat += 12) {
                const p1 = projectSpherePoint(lat, lon);
                const p2 = projectSpherePoint(lat + 12, lon);
                if (p1.z <= 0 && p2.z <= 0) continue;

                const avgZ = Math.max(0, (p1.z + p2.z) * 0.5);
                const lightDot = p1.x * SUN.x + p1.y * SUN.y + p1.z * SUN.z;
                const alpha = (0.04 + Math.max(0, lightDot) * 0.09) * Math.min(1, avgZ * 2.2);

                ctx.strokeStyle = `rgba(34, 211, 238, ${alpha.toFixed(3)})`;
                ctx.beginPath();
                ctx.moveTo(p1.sx, p1.sy);
                ctx.lineTo(p2.sx, p2.sy);
                ctx.stroke();
            }
        }
        ctx.restore();
    }

    function drawProceduralMoon(ctx) {
        const { cx, cy, radius } = moonLayout;

        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.clip();

        // Base warm-silver lunar regolith dome (Lommel-Seeliger bright sunlit limb, sharp terminator)
        const lightCx = cx + SUN.x * radius * 0.58;
        const lightCy = cy + SUN.y * radius * 0.58;
        const baseGrad = ctx.createRadialGradient(
            lightCx,
            lightCy,
            radius * 0.08,
            cx,
            cy,
            radius * 1.12
        );
        baseGrad.addColorStop(0, '#cfc9be');
        baseGrad.addColorStop(0.55, '#aba59b');
        baseGrad.addColorStop(0.84, '#6b6760');
        baseGrad.addColorStop(1, '#181817');
        ctx.fillStyle = baseGrad;
        ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);

        // 1. Multi-lobe dark charcoal basaltic maria
        for (let i = 0; i < MARIA.length; i++) {
            const m = MARIA[i];
            const p = projectSpherePoint(m.lat, m.lon);
            if (p.z <= -0.18) continue;

            const foreshorten = Math.max(0.16, p.z);
            const radialAngle = Math.atan2(p.y, p.x);
            const lightDot = p.x * SUN.x + p.y * SUN.y + p.z * SUN.z;
            const shadeBoost = Math.max(0.32, 0.7 + lightDot * 0.4);

            ctx.save();
            ctx.translate(p.sx, p.sy);
            ctx.rotate(radialAngle);
            ctx.scale(foreshorten, 1);
            ctx.rotate(m.rot);

            const rX = m.rx * radius;
            const rY = m.ry * radius;
            const mGrad = ctx.createRadialGradient(0, 0, rX * 0.14, 0, 0, Math.max(rX, rY));
            mGrad.addColorStop(0, `rgba(38, 36, 34, ${m.alpha * shadeBoost})`);
            mGrad.addColorStop(0.68, `rgba(48, 46, 43, ${m.alpha * 0.62 * shadeBoost})`);
            mGrad.addColorStop(1, 'rgba(48, 46, 43, 0)');

            ctx.fillStyle = mGrad;
            ctx.beginPath();
            ctx.ellipse(0, 0, rX, rY, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }

        // 2. Anorthositic highland & basalt regolith mottling
        for (let i = 0; i < ALBEDO_PATCHES.length; i++) {
            const ap = ALBEDO_PATCHES[i];
            const p = projectSpherePoint(ap.lat, ap.lon);
            if (p.z <= 0.05) continue;

            const lightDot = p.x * SUN.x + p.y * SUN.y + p.z * SUN.z;
            const vis = Math.min(1, p.z * 2.0) * (0.3 + Math.max(0, lightDot) * 0.7);
            if (vis <= 0.05) continue;

            const foreshorten = Math.max(0.18, p.z);
            const radialAngle = Math.atan2(p.y, p.x);
            const rPx = ap.r * radius;

            ctx.save();
            ctx.translate(p.sx, p.sy);
            ctx.rotate(radialAngle);
            ctx.scale(foreshorten, 1);

            ctx.fillStyle = ap.bright
                ? `rgba(235, 231, 223, ${(ap.alpha * vis).toFixed(3)})`
                : `rgba(28, 27, 25, ${(ap.alpha * vis).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(0, 0, rPx, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }

        // 3. Sun-oriented 3D impact craters & bright ejecta rays
        for (let i = 0; i < CRATERS.length; i++) {
            const c = CRATERS[i];
            const p = projectSpherePoint(c.lat, c.lon);
            if (p.z <= 0.04) continue;

            const foreshorten = Math.max(0.14, p.z);
            const radialDist = Math.hypot(p.x, p.y);
            const radialAngle = radialDist > 1e-5 ? Math.atan2(p.y, p.x) : 0;
            const rPx = c.r * radius;
            const lightDot = p.x * SUN.x + p.y * SUN.y + p.z * SUN.z;
            const visAlpha = Math.min(1, p.z * 2.2) * (0.2 + Math.max(0, lightDot) * 0.8);

            // Project 3D sun direction onto crater's local circular tangent plane
            const cosA = Math.cos(radialAngle);
            const sinA = Math.sin(radialAngle);
            const sunU = SUN.x * (p.z * cosA) + SUN.y * (p.z * sinA) - SUN.z * radialDist;
            const sunV = -SUN.x * sinA + SUN.y * cosA;
            const localSunAngle = Math.atan2(sunV, sunU);
            const antiSunAngle = localSunAngle + Math.PI;

            ctx.save();
            ctx.translate(p.sx, p.sy);
            ctx.rotate(radialAngle);
            ctx.scale(foreshorten, 1);

            // Ballistic ejecta rays for fresh impacts (Tycho, Copernicus, Kepler)
            if (c.rays && lightDot > -0.05) {
                const rayVis = visAlpha * Math.min(1, (lightDot + 0.15) * 1.15);
                for (let k = 0; k < c.rays.length; k++) {
                    const ray = c.rays[k];
                    const rStart = rPx * 1.08;
                    const rEnd = rPx * ray.len;
                    const rayGrad = ctx.createLinearGradient(
                        Math.cos(ray.angle) * rStart,
                        Math.sin(ray.angle) * rStart,
                        Math.cos(ray.angle) * rEnd,
                        Math.sin(ray.angle) * rEnd
                    );
                    rayGrad.addColorStop(0, `rgba(238, 234, 226, ${(ray.alpha * rayVis).toFixed(3)})`);
                    rayGrad.addColorStop(1, 'rgba(238, 234, 226, 0)');

                    ctx.strokeStyle = rayGrad;
                    ctx.lineWidth = ray.width;
                    ctx.beginPath();
                    ctx.moveTo(Math.cos(ray.angle) * rStart, Math.sin(ray.angle) * rStart);
                    ctx.lineTo(Math.cos(ray.angle) * rEnd, Math.sin(ray.angle) * rEnd);
                    ctx.stroke();
                }
            }

            // Soft pale ejecta blanket
            const ejectaGrad = ctx.createRadialGradient(0, 0, rPx * 0.92, 0, 0, rPx * 1.48);
            ejectaGrad.addColorStop(0, `rgba(228, 224, 216, ${(0.2 * visAlpha).toFixed(3)})`);
            ejectaGrad.addColorStop(1, 'rgba(228, 224, 216, 0)');
            ctx.fillStyle = ejectaGrad;
            ctx.beginPath();
            ctx.arc(0, 0, rPx * 1.48, 0, Math.PI * 2);
            ctx.fill();

            // Outer rim shadow cast onto surrounding regolith on anti-sunward side
            ctx.strokeStyle = `rgba(6, 6, 7, ${(0.58 * c.depth * visAlpha).toFixed(3)})`;
            ctx.lineWidth = Math.max(1, rPx * 0.22);
            ctx.beginPath();
            ctx.arc(0, 0, rPx * 1.04, antiSunAngle - 0.95, antiSunAngle + 0.95);
            ctx.stroke();

            // Bowl interior directional relief gradient (stark vacuum shadow -> sunlit far wall)
            const sx = Math.cos(localSunAngle) * rPx * 0.92;
            const sy = Math.sin(localSunAngle) * rPx * 0.92;
            const bowlGrad = ctx.createLinearGradient(sx, sy, -sx, -sy);
            bowlGrad.addColorStop(0, `rgba(5, 5, 6, ${(0.92 * c.depth * visAlpha).toFixed(3)})`);
            bowlGrad.addColorStop(0.5, `rgba(34, 33, 31, ${(0.52 * c.depth * visAlpha).toFixed(3)})`);
            bowlGrad.addColorStop(0.86, `rgba(214, 209, 200, ${(0.36 * visAlpha).toFixed(3)})`);
            bowlGrad.addColorStop(1, `rgba(242, 239, 232, ${(0.6 * visAlpha).toFixed(3)})`);

            ctx.fillStyle = bowlGrad;
            ctx.beginPath();
            ctx.arc(0, 0, rPx * 0.94, 0, Math.PI * 2);
            ctx.fill();

            // Dark lava-flooded basaltic crater floors (Plato, Grimaldi, Von Kármán, Tsiolkovskiy)
            if (c.darkFloor) {
                ctx.fillStyle = `rgba(26, 25, 24, ${(0.52 * visAlpha).toFixed(3)})`;
                ctx.beginPath();
                ctx.arc(0, 0, rPx * 0.72, 0, Math.PI * 2);
                ctx.fill();
            }

            // Crisp sunlit rim highlight arc facing incoming solar rays
            ctx.strokeStyle = `rgba(244, 241, 235, ${(0.68 * visAlpha).toFixed(3)})`;
            ctx.lineWidth = Math.max(0.85, rPx * 0.14);
            ctx.beginPath();
            ctx.arc(0, 0, rPx * 0.96, antiSunAngle - 1.15, antiSunAngle + 1.15);
            ctx.stroke();

            ctx.restore();
        }

        if (GameState.orbit.showGraticule) {
            drawGraticuleLines(ctx);
        }

        // 4. Stark airless solar terminator & faint Earthshine on the night hemisphere
        const shadowCx = cx - SUN.x * radius * 0.86;
        const shadowCy = cy - SUN.y * radius * 0.86;
        const termGrad = ctx.createRadialGradient(
            shadowCx,
            shadowCy,
            radius * 0.18,
            shadowCx,
            shadowCy,
            radius * 1.46
        );
        termGrad.addColorStop(0, 'rgba(6, 7, 9, 0.94)');
        termGrad.addColorStop(0.48, 'rgba(7, 8, 10, 0.85)');
        termGrad.addColorStop(0.68, 'rgba(10, 11, 13, 0.28)');
        termGrad.addColorStop(1, 'rgba(10, 11, 13, 0)');
        ctx.fillStyle = termGrad;
        ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);

        ctx.restore();

        // Crisp sunlit lunar limb (zero artificial atmosphere glow)
        const sunScreenAngle = Math.atan2(SUN.y, SUN.x);
        ctx.save();
        ctx.strokeStyle = 'rgba(236, 232, 224, 0.58)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(
            cx,
            cy,
            radius,
            sunScreenAngle - Math.PI * 0.45,
            sunScreenAngle + Math.PI * 0.45
        );
        ctx.stroke();
        ctx.restore();
    }

    function drawLandingZoneMarkers(ctx, timeSec) {
        projectedMarkers = [];
        const viewW = moonLayout.width || window.innerWidth || 400;

        LANDING_ZONES.forEach((zone) => {
            const p = projectSpherePoint(zone.latDeg, zone.lonDeg);
            const isSelected = GameState.selectedSiteId === zone.id;
            const isHovered = GameState.orbit.hoverSiteId === zone.id;
            const isVisible = p.z > 0.04;

            projectedMarkers.push({
                zone,
                sx: p.sx,
                sy: p.sy,
                z: p.z,
                isVisible,
                hitRadius: 28,
            });

            ctx.save();
            ctx.translate(p.sx, p.sy);

            if (!isVisible) {
                ctx.strokeStyle =
                    isSelected || isHovered ? zone.color : 'rgba(148, 163, 184, 0.36)';
                ctx.setLineDash([3, 3]);
                ctx.lineWidth = 1.1;
                ctx.beginPath();
                ctx.arc(0, 0, isSelected ? 11 : 8, 0, Math.PI * 2);
                ctx.stroke();
                ctx.setLineDash([]);

                ctx.font = '500 10px "IBM Plex Mono", monospace';
                ctx.fillStyle =
                    isSelected || isHovered ? zone.color : 'rgba(148, 163, 184, 0.55)';
                const flipOcculted = p.sx + 115 > viewW;
                ctx.textAlign = flipOcculted ? 'right' : 'left';
                ctx.fillText(`${zone.code} · OCCULTED`, flipOcculted ? -14 : 14, 3);
                ctx.restore();
                return;
            }

            if (isSelected) {
                const pulse = (timeSec * 0.9) % 1;
                ctx.strokeStyle = zone.color;
                ctx.globalAlpha = (1 - pulse) * 0.65;
                ctx.lineWidth = 1.25;
                ctx.beginPath();
                ctx.arc(0, 0, 10 + pulse * 18, 0, Math.PI * 2);
                ctx.stroke();
                ctx.globalAlpha = 1;
            }

            const boxR = isSelected ? 13 : isHovered ? 11 : 9;
            const arm = 4.5;
            ctx.strokeStyle = isSelected ? '#22D3EE' : zone.color;
            ctx.lineWidth = isSelected ? 1.8 : 1.3;
            ctx.beginPath();
            ctx.moveTo(-boxR, -boxR + arm);
            ctx.lineTo(-boxR, -boxR);
            ctx.lineTo(-boxR + arm, -boxR);
            ctx.moveTo(boxR - arm, -boxR);
            ctx.lineTo(boxR, -boxR);
            ctx.lineTo(boxR, -boxR + arm);
            ctx.moveTo(boxR, boxR - arm);
            ctx.lineTo(boxR, boxR);
            ctx.lineTo(boxR - arm, boxR);
            ctx.moveTo(-boxR + arm, boxR);
            ctx.lineTo(-boxR, boxR);
            ctx.lineTo(-boxR, boxR - arm);
            ctx.stroke();

            ctx.fillStyle = isSelected ? '#22D3EE' : zone.color;
            ctx.beginPath();
            ctx.moveTo(0, -3.5);
            ctx.lineTo(3.5, 0);
            ctx.lineTo(0, 3.5);
            ctx.lineTo(-3.5, 0);
            ctx.closePath();
            ctx.fill();

            const tagText = `${zone.code} ${zone.name.toUpperCase()}`;
            ctx.font = '600 10px "IBM Plex Mono", monospace';
            const textW = ctx.measureText(tagText).width;
            const padX = 7;
            const boxW = textW + padX * 2;
            const boxH = 20;

            let dirX = p.x >= 0 ? 1 : -1;
            if (dirX > 0 && p.sx + 36 + boxW > viewW - 8) {
                dirX = -1;
            } else if (dirX < 0 && p.sx - 36 - boxW < 8) {
                dirX = 1;
            }

            const elbowX = dirX * 20;
            const elbowY = p.y < -0.55 ? 15 : -15;
            const lineEndX = elbowX + dirX * 12;

            ctx.strokeStyle = isSelected
                ? 'rgba(34, 211, 238, 0.9)'
                : 'rgba(203, 213, 225, 0.5)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(dirX * (boxR + 2), 0);
            ctx.lineTo(elbowX, elbowY);
            ctx.lineTo(lineEndX, elbowY);
            ctx.stroke();

            const rawTagX = dirX > 0 ? lineEndX : lineEndX - boxW;
            const minTagX = 8 - p.sx;
            const maxTagX = viewW - boxW - 8 - p.sx;
            const tagX = Math.max(minTagX, Math.min(maxTagX, rawTagX));
            const tagY = elbowY - boxH * 0.5;

            ctx.fillStyle = isSelected
                ? 'rgba(10, 18, 28, 0.94)'
                : 'rgba(12, 16, 24, 0.84)';
            ctx.strokeStyle = isSelected ? '#22D3EE' : 'rgba(50, 66, 89, 0.9)';
            ctx.lineWidth = 1;
            ctx.fillRect(tagX, tagY, boxW, boxH);
            ctx.strokeRect(tagX, tagY, boxW, boxH);

            ctx.fillStyle = isSelected ? '#22D3EE' : '#E6EDF6';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(tagText, tagX + padX, elbowY + 0.5);

            ctx.restore();
        });
    }

    function drawManifestBackdrop(ctx, width, height, timeSec) {
        drawSpaceBackdrop(ctx, width, height, timeSec);
        const horizonY = height * 0.88;
        const arcRadius = Math.max(width * 1.4, 1400);
        const arcCenterY = horizonY + arcRadius - 70;

        ctx.save();
        const surfaceGrad = ctx.createLinearGradient(0, horizonY - 80, 0, height);
        surfaceGrad.addColorStop(0, '#2c2a27');
        surfaceGrad.addColorStop(0.35, '#171615');
        surfaceGrad.addColorStop(1, '#09090a');

        ctx.fillStyle = surfaceGrad;
        ctx.beginPath();
        ctx.arc(width * 0.5, arcCenterY, arcRadius, Math.PI * 1.15, Math.PI * 1.85);
        ctx.lineTo(width, height);
        ctx.lineTo(0, height);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = 'rgba(16, 185, 129, 0.5)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(width * 0.5, arcCenterY, arcRadius, Math.PI * 1.2, Math.PI * 1.8);
        ctx.stroke();

        // Earth relay transmission arc rising from lunar base
        const baseX = width * 0.5;
        const baseY = arcCenterY - arcRadius;
        for (let i = 0; i < 3; i++) {
            const pulse = (timeSec * 0.45 + i * 0.33) % 1;
            ctx.strokeStyle = `rgba(34, 211, 238, ${(1 - pulse) * 0.45})`;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(baseX, baseY, 24 + pulse * 260, Math.PI * 1.18, Math.PI * 1.82);
            ctx.stroke();
        }
        ctx.restore();
    }

    function findMarkerAt(mx, my) {
        let best = null;
        let bestDist = Infinity;
        for (let i = 0; i < projectedMarkers.length; i++) {
            const m = projectedMarkers[i];
            const d = Math.hypot(mx - m.sx, my - m.sy);
            const hitR = m.isVisible ? m.hitRadius : 22;
            if (d <= hitR) {
                const score = m.isVisible ? d : d + 100;
                if (score < bestDist) {
                    bestDist = score;
                    best = m;
                }
            }
        }
        return best;
    }

    function findNamedCraterAt(mx, my) {
        let best = null;
        let bestDist = Infinity;
        for (let i = 0; i < CRATERS.length; i++) {
            const c = CRATERS[i];
            if (!c.name) continue;
            const p = projectSpherePoint(c.lat, c.lon);
            if (p.z <= 0.15) continue;
            const hitR = Math.max(12, c.r * moonLayout.radius);
            const d = Math.hypot(mx - p.sx, my - p.sy);
            if (d <= hitR && d < bestDist) {
                bestDist = d;
                best = { name: c.name, diameterKm: c.diameterKm, lat: c.lat, lon: c.lon };
            }
        }
        return best;
    }

    function update(dt) {
        const orbit = GameState.orbit;
        orbit.craftOrbitAngle = (orbit.craftOrbitAngle + dt * 0.24) % (Math.PI * 2);

        if (!orbit.isDragging) {
            if (orbit.slewTargetLon !== null) {
                const diff = normalizeAngle(orbit.slewTargetLon - orbit.rotationLon);
                if (Math.abs(diff) < 0.004) {
                    orbit.rotationLon = orbit.slewTargetLon;
                    orbit.slewTargetLon = null;
                } else {
                    orbit.rotationLon = normalizeAngle(
                        orbit.rotationLon + diff * (1 - Math.exp(-6.5 * dt))
                    );
                }
            } else if (Math.abs(orbit.dragVelocity) > 0.002) {
                orbit.rotationLon = normalizeAngle(
                    orbit.rotationLon + orbit.dragVelocity * dt
                );
                orbit.dragVelocity *= Math.exp(-4.5 * dt);
            } else if (orbit.autoRotate) {
                orbit.rotationLon = normalizeAngle(orbit.rotationLon + dt * 0.14);
            }
        }
    }

    function render(ctx, width, height, timeSec, dpr) {
        drawSpaceBackdrop(ctx, width, height, timeSec);
        drawOrbitalRing(ctx);
        drawOrbitPathHalf(ctx, false);
        if (!moonGlobeAttempted) {
            moonGlobeAttempted = true;
            moonGlobeGL = createMoonGlobeGL();
        }
        if (moonGlobeGL && moonGlobeGL.draw(
            ctx, moonLayout, dpr, GameState.orbit.rotationLon, GameState.orbit.axialTilt, SUN
        )) {
            if (GameState.orbit.showGraticule) drawGraticuleLines(ctx);
        } else {
            drawProceduralMoon(ctx);
        }
        drawOrbitPathHalf(ctx, true);
        drawLandingZoneMarkers(ctx, timeSec);
    }

    return {
        computeLayout,
        normalizeAngle,
        screenToSphere,
        findMarkerAt,
        findNamedCraterAt,
        update,
        render,
        drawManifestBackdrop,
        resetOrbitView() {
            GameState.orbit.rotationLon = -0.42;
            GameState.orbit.slewTargetLon = null;
            GameState.orbit.dragVelocity = 0;
            GameState.orbit.autoRotate = true;
            GameState.emit('ORBIT_SETTINGS_CHANGED');
        },
    };
})();
