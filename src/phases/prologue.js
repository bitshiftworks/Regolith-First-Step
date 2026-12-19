import {
    LANDING_ZONES,
    PRECURSOR_TEMPLATES,
    DEBRIS_FIELD_TEMPLATE,
} from '../data/config.js';
import { AudioFX } from '../audio/audio.js';
import { GameState } from '../sim/state.js';
import { BaseBuilderEngine } from './builder.js';
import { createRegolithTerrainGL } from '../render/regolithTerrainGL.js';
import {
    REGOLITH_LIGHT_MODES,
    getSunDirection,
    getSunAmbient,
    getSunShadowVector,
    getTwilightFactor,
} from '../render/regolithSun.js';

/* ===================================================================
         5. PHASE 2 ENGINE: TOP-DOWN LUNAR SURFACE EVA (PROLOGUE)
         =================================================================== */
export const PrologueEngine = (function createPrologueEngine() {
    // Offscreen cached regolith terrain for silky 60fps performance
    const terrainCanvas = document.createElement('canvas');
    const terrainCtx = terrainCanvas.getContext('2d');
    let terrainDirty = true;
    let regolithGL = null;
    let regolithGLAttempted = false;
    let regolithBakeKey = '';

    // Seed-cached world-space terrain geometry (persists across resize & feeds spawn checks)
    let cachedTerrainSeed = null;
    let cachedAlbedoPatches = [];
    let cachedSpeckles = [];
    let cachedCraters = [];
    let cachedBoulders = [];

    // World-to-screen transform (centered on Lunar Lander at 0,0)
    const view = {
        cx: 0,
        cy: 0,
        scale: 1,
        width: 0,
        height: 0,
        dpr: 1,
    };

    // Tap waypoint ripple feedback
    const tapRipples = [];
    let repairTickTimer = 0;

    const SPAWN_BANDS = {
        'mining-bot': { minRadius: 140, maxRadius: 285, clearance: 30 },
        'survey-bot': { minRadius: 140, maxRadius: 285, clearance: 30 },
        'comms-dish': { minRadius: 190, maxRadius: 365, clearance: 32 },
        debris: { minRadius: 145, maxRadius: 300, clearance: 32 },
    };

    function getCompassDirection(wx, wy) {
        const deg = ((Math.atan2(wy, wx) * 180) / Math.PI + 360) % 360;
        if (deg >= 337.5 || deg < 22.5) return 'east';
        if (deg < 67.5) return 'southeast';
        if (deg < 112.5) return 'south';
        if (deg < 157.5) return 'southwest';
        if (deg < 202.5) return 'west';
        if (deg < 247.5) return 'northwest';
        if (deg < 292.5) return 'north';
        return 'northeast';
    }

    function findValidSpawn(options) {
        const opts = options || {};
        const minRadius = opts.minRadius || 140;
        const maxRadius = opts.maxRadius || 300;
        const clearance = opts.clearance || 30;
        const obstacles = opts.obstacles || [];
        const maxX = 395;
        const maxY = 195;

        ensureTerrainData(getTheme());

        const isClear = (x, y, craterPad, objPad) => {
            if (Math.abs(x) > maxX || Math.abs(y) > maxY) return false;
            if (Math.hypot(x, y) < 125) return false;
            if (Math.hypot(x, y - 80) < 76) return false;

            for (let i = 0; i < cachedCraters.length; i++) {
                const c = cachedCraters[i];
                if (Math.hypot(x - c.x, y - c.y) < c.r + craterPad) return false;
            }
            for (let i = 0; i < obstacles.length; i++) {
                const o = obstacles[i];
                if (Math.hypot(x - o.x, y - o.y) < (o.r || 36) + objPad) return false;
            }
            return true;
        };

        const hasAngleBand =
            typeof opts.minAngle === 'number' && typeof opts.maxAngle === 'number';

        // Pass 1 & 2: Random annular sampling (respects sector band first, relaxes on late retries)
        for (let attempt = 0; attempt < 320; attempt++) {
            const objPad = attempt < 220 ? 66 : 50;
            const angle =
                hasAngleBand && attempt < 200
                    ? opts.minAngle + Math.random() * (opts.maxAngle - opts.minAngle)
                    : Math.random() * Math.PI * 2;
            const dist = minRadius + Math.sqrt(Math.random()) * (maxRadius - minRadius);
            const x = Math.cos(angle) * dist;
            const y = Math.sin(angle) * dist;

            if (isClear(x, y, clearance, objPad)) {
                return { x: Math.round(x), y: Math.round(y) };
            }
        }

        // Deterministic ring-sweep fallback guaranteed to stay out of craters
        for (let r = minRadius; r <= maxRadius + 40; r += 18) {
            for (let deg = 0; deg < 360; deg += 10) {
                const rad = (deg * Math.PI) / 180;
                const x = Math.cos(rad) * r;
                const y = Math.sin(rad) * r;
                if (isClear(x, y, clearance, 52)) {
                    return { x: Math.round(x), y: Math.round(y) };
                }
            }
        }

        return { x: -175, y: -115 };
    }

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

    function ensureTerrainData(theme) {
        if (cachedTerrainSeed === theme.seed) return;
        cachedTerrainSeed = theme.seed;
        terrainDirty = true;
        const rand = mulberry32(theme.seed);

        // 1. Broad overlapping regolith albedo mottling
        cachedAlbedoPatches = Array.from({ length: 110 }, () => ({
            wx: (rand() - 0.5) * 1650,
            wy: (rand() - 0.5) * 1050,
            r: 26 + rand() * 88,
            bright: rand() > 0.48,
            alpha: 0.025 + rand() * 0.045,
        }));

        // 2. Fine regolith pebbles, grains & shadowed micro-pits
        cachedSpeckles = Array.from({ length: 1300 }, () => ({
            wx: (rand() - 0.5) * 1650,
            wy: (rand() - 0.5) * 1050,
            size: 0.7 + rand() * 1.9,
            bright: rand() > 0.46,
            alpha: 0.05 + rand() * 0.16,
        }));

        // 3. Procedural lunar craters in world coordinates (avoiding lander landing pad)
        cachedCraters = [];
        const craterCount = 44;
        for (let i = 0; i < craterCount; i++) {
            const wx = (rand() - 0.5) * 1500;
            const wy = (rand() - 0.5) * 950;
            const r = 11 + Math.pow(rand(), 1.9) * 56;
            if (Math.hypot(wx, wy) < 102 + r * 0.45) continue;

            // Avoid heavy overlapping rims with larger already-placed craters
            const overlapsMajor = cachedCraters.some(
                (other) => Math.hypot(wx - other.x, wy - other.y) < Math.max(r, other.r) * 0.85
            );
            if (overlapsMajor) continue;

            const hasRays = r > 36 && rand() > 0.45;
            const rays = hasRays
                ? Array.from({ length: 10 + Math.floor(rand() * 6) }, (_, k) => ({
                    angle: (k / 12) * Math.PI * 2 + (rand() - 0.5) * 0.35,
                    len: 1.45 + rand() * 0.95,
                    alpha: 0.05 + rand() * 0.06,
                }))
                : null;

            cachedCraters.push({
                x: wx,
                y: wy,
                r,
                outerR: r * 1.24,
                depth: 0.65 + rand() * 0.35,
                rays,
            });
        }

        // 4. Angular fractured basalt boulders (placed clear of lander & crater bowls)
        cachedBoulders = [];
        for (let i = 0; i < 58; i++) {
            const wx = (rand() - 0.5) * 1440;
            const wy = (rand() - 0.5) * 910;
            if (Math.hypot(wx, wy) < 96) continue;
            if (cachedCraters.some((c) => Math.hypot(wx - c.x, wy - c.y) < c.r * 1.08)) {
                continue;
            }

            const size = 2.4 + Math.pow(rand(), 1.4) * 5.8;
            const sides = 6 + Math.floor(rand() * 3);
            const rot = rand() * Math.PI * 2;
            const verts = Array.from({ length: sides }, (_, idx) => ({
                angle: (idx / sides) * Math.PI * 2 + (rand() - 0.5) * 0.28,
                dist: size * (0.72 + rand() * 0.42),
            }));

            cachedBoulders.push({ x: wx, y: wy, size, rot, verts });
        }
    }

    function computeView(width, height, dpr) {
        const hudH = 52;
        const bottomPad = 112;
        const availW = Math.max(320, width - 48);
        const availH = Math.max(260, height - hudH - bottomPad);

        view.width = width;
        view.height = height;
        view.dpr = dpr;
        view.cx = width * 0.5;
        view.cy = hudH + (height - hudH - 56) * 0.5;
        // Logical playfield spans ~960 x 560 centered on Lander (0,0)
        view.scale = Math.max(0.48, Math.min(availW / 960, availH / 560, 1.28));
        terrainDirty = true;
    }

    function worldToScreen(wx, wy) {
        return {
            x: view.cx + wx * view.scale,
            y: view.cy + wy * view.scale,
        };
    }

    function screenToWorld(sx, sy) {
        return {
            x: (sx - view.cx) / view.scale,
            y: (sy - view.cy) / view.scale,
        };
    }

    function getTheme() {
        const site = GameState.committedSite || LANDING_ZONES[0];
        return site.surfaceTheme;
    }

    function pushRipple(wx, wy, color) {
        tapRipples.push({ x: wx, y: wy, age: 0, color: color || '#22D3EE' });
    }

    function syncLegacyDebrisFlags() {
        const p = GameState.prologue;
        const list = p.debrisFields || [];
        p.scavengingDebris = Boolean(p.activeDebrisId);
        p.pendingDebris = Boolean(p.pendingDebrisId);
        p.debris =
            list.find((d) => d.id === p.activeDebrisId) ||
            list.find((d) => !d.scavenged) ||
            list[0] ||
            null;
    }

    function createDebrisFieldNode(index, pos, loot) {
        return {
            hitRadius: 34,
            interactRadius: 64,
            scavengeDuration: 2.8,
            ...DEBRIS_FIELD_TEMPLATE,
            id: `debris-${index}`,
            code: `WRCK-0${index}`,
            name: `Debris Field ${index}`,
            x: pos.x,
            y: pos.y,
            rot: ((index * 1.37) % (Math.PI * 2)) - Math.PI,
            lootType: loot.type,
            lootLabel: loot.label,
            progress: 0,
            scavenged: false,
        };
    }

    function spawnAdditionalDebrisFields(count, lootPool) {
        const p = GameState.prologue;
        if (!Array.isArray(p.debrisFields)) p.debrisFields = [];
        const obstacles = [
            { x: 0, y: 0, r: 62 },
            { x: 0, y: 80, r: 44 },
            ...(p.objects || []).map((o) => ({ x: o.x, y: o.y, r: 36 })),
            ...p.debrisFields.map((d) => ({ x: d.x, y: d.y, r: 34 })),
        ];
        if (GameState.hunker && GameState.hunker.beaconSpot) {
            obstacles.push({
                x: GameState.hunker.beaconSpot.x,
                y: GameState.hunker.beaconSpot.y,
                r: 40,
            });
        }

        const spawned = [];
        for (let i = 0; i < count; i++) {
            const loot = lootPool[i % lootPool.length];
            const pos = findValidSpawn({
                minRadius: 215,
                maxRadius: 365,
                clearance: 26,
                obstacles,
            });
            obstacles.push({ x: pos.x, y: pos.y, r: 34 });
            const nextNum = p.debrisFields.length + 1;
            const node = createDebrisFieldNode(nextNum, pos, loot);
            p.debrisFields.push(node);
            spawned.push(node);
        }
        syncLegacyDebrisFlags();
        return spawned;
    }

    function resetForSite(site) {
        const p = GameState.prologue;
        ensureTerrainData(getTheme());

        p.astronaut = {
            x: 0,
            y: 80,
            vx: 0,
            vy: 0,
            facing: Math.PI * 0.5,
            targetX: null,
            targetY: null,
            walkCycle: 0,
            stepDistAcc: 0,
            leftFootNext: true,
            suitPower: 100,
            suitO2: 100,
            isRecharging: true,
            wasRechargingFull: true,
        };

        const placedObstacles = [
            { x: 0, y: 0, r: 62 },
            { x: 0, y: 80, r: 44 },
        ];

        p.objects = PRECURSOR_TEMPLATES.map((tpl) => {
            const band = SPAWN_BANDS[tpl.id] || {
                minRadius: 150,
                maxRadius: 310,
                clearance: 30,
            };
            const pos = findValidSpawn({
                ...band,
                obstacles: placedObstacles,
            });
            placedObstacles.push({ x: pos.x, y: pos.y, r: 36 });
            return {
                ...tpl,
                x: pos.x,
                y: pos.y,
                progress: 0,
                repaired: false,
                dishAngle: -1.8, // Misaligned until repaired
            };
        });

        const sectorCount = 5;
        const baseAngle = Math.random() * Math.PI * 2;
        const debrisPositions = [];

        for (let i = 0; i < sectorCount; i++) {
            const sectorStart = baseAngle + (i / sectorCount) * Math.PI * 2;
            const sectorEnd = sectorStart + ((Math.PI * 2) / sectorCount) * 0.85;
            const pos = findValidSpawn({
                minRadius: i === 0 ? 140 : 175,
                maxRadius: i === 0 ? 235 : 355,
                minAngle: sectorStart,
                maxAngle: sectorEnd,
                clearance: 26,
                obstacles: placedObstacles,
            });
            placedObstacles.push({ x: pos.x, y: pos.y, r: 34 });
            debrisPositions.push(pos);
        }

        // Sort positions by distance from Lander so the Transceiver always lands in one of the 4 mid/outer piles
        debrisPositions.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));

        const bonusLoots = [
            { type: 'bot-parts', label: '+1 BOT PARTS' },
            { type: 'regolith', label: '+15t REGOLITH' },
            { type: 'ice', label: '+12t CRYO-ICE' },
            { type: 'emergency-cell', label: 'RESERVE CELL' },
        ];
        for (let i = bonusLoots.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [bonusLoots[i], bonusLoots[j]] = [bonusLoots[j], bonusLoots[i]];
        }

        // Insert Transceiver randomly into slots 1..4 (never the single closest pile)
        const transceiverSlot = 1 + Math.floor(Math.random() * 4);
        const finalLoots = [...bonusLoots];
        finalLoots.splice(transceiverSlot, 0, {
            type: 'transceiver',
            label: 'TRANSCEIVER',
        });

        p.debrisFields = debrisPositions.map((pos, idx) =>
            createDebrisFieldNode(idx + 1, pos, finalLoots[idx])
        );
        p.activeDebrisId = null;
        p.pendingDebrisId = null;
        p.salvageBonus = { botParts: 0, regolith: 0, ice: 0 };
        p.salvageAppliedToBuilder = false;
        p.hasTransceiver = false;
        syncLegacyDebrisFlags();
        p.activeRepairId = null;
        p.pendingRepairId = null;
        p.hoverObjectId = null;
        p.footprints = [];
        p.sparks = [];
        p.allRestored = false;
        p.lowWarnPlayed = false;
        p.blueprintsRecovered = false;
        tapRipples.length = 0;
        terrainDirty = true;

        GameState.emit('PROLOGUE_UPDATED');
    }

    /* -----------------------------------------------------------------
       PRE-RENDER PROCEDURAL TOP-DOWN REGOLITH TERRAIN (APOLLO PALETTE)
       ----------------------------------------------------------------- */
    function bakeTerrainCanvas() {
        const theme = getTheme();
        ensureTerrainData(theme);

        terrainCanvas.width = Math.max(1, Math.floor(view.width * view.dpr));
        terrainCanvas.height = Math.max(1, Math.floor(view.height * view.dpr));
        terrainCtx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);

        const w = view.width;
        const h = view.height;
        const s = view.scale;
        const sun = theme.sunVec;
        const shadowAngle = Math.atan2(sun.y, sun.x);
        const litAngle = shadowAngle + Math.PI;

        // 1. Warm-ash Apollo lunar regolith base gradient
        const baseGrad = terrainCtx.createRadialGradient(
            view.cx - sun.x * w * 0.22,
            view.cy - sun.y * h * 0.22,
            36,
            view.cx,
            view.cy,
            Math.max(w, h) * 0.88
        );
        baseGrad.addColorStop(0, '#3e3c38');
        baseGrad.addColorStop(0.54, '#2a2926');
        baseGrad.addColorStop(1, '#161514');
        terrainCtx.fillStyle = baseGrad;
        terrainCtx.fillRect(0, 0, w, h);

        // Subtle regional albedo tint from landing zone profile
        if (theme.baseTint) {
            terrainCtx.save();
            terrainCtx.globalAlpha = 0.18;
            terrainCtx.fillStyle = theme.baseTint;
            terrainCtx.fillRect(0, 0, w, h);
            terrainCtx.restore();
        }

        // 2. Broad regolith albedo mottling (highland dust vs. darker basaltic fines)
        for (let i = 0; i < cachedAlbedoPatches.length; i++) {
            const ap = cachedAlbedoPatches[i];
            const p = worldToScreen(ap.wx, ap.wy);
            const rPx = ap.r * s;
            const pGrad = terrainCtx.createRadialGradient(p.x, p.y, rPx * 0.1, p.x, p.y, rPx);
            if (ap.bright) {
                pGrad.addColorStop(0, `rgba(218, 213, 204, ${ap.alpha})`);
                pGrad.addColorStop(1, 'rgba(218, 213, 204, 0)');
            } else {
                pGrad.addColorStop(0, `rgba(12, 11, 10, ${ap.alpha * 1.35})`);
                pGrad.addColorStop(1, 'rgba(12, 11, 10, 0)');
            }
            terrainCtx.fillStyle = pGrad;
            terrainCtx.beginPath();
            terrainCtx.arc(p.x, p.y, rPx, 0, Math.PI * 2);
            terrainCtx.fill();
        }

        // 3. Subtle tactical survey grid etched faintly over the landing zone
        terrainCtx.save();
        terrainCtx.strokeStyle = 'rgba(203, 213, 225, 0.036)';
        terrainCtx.lineWidth = 1;
        const gridWorld = 80;
        const gridPx = gridWorld * s;
        terrainCtx.beginPath();
        for (let gx = view.cx % gridPx; gx < w; gx += gridPx) {
            terrainCtx.moveTo(gx, 0);
            terrainCtx.lineTo(gx, h);
        }
        for (let gy = view.cy % gridPx; gy < h; gy += gridPx) {
            terrainCtx.moveTo(0, gy);
            terrainCtx.lineTo(w, gy);
        }
        terrainCtx.stroke();
        terrainCtx.restore();

        // 4. Fine procedural regolith pebble/grain speckles & micro-pits
        for (let i = 0; i < cachedSpeckles.length; i++) {
            const sp = cachedSpeckles[i];
            const p = worldToScreen(sp.wx, sp.wy);
            const sz = Math.max(0.7, sp.size * s);
            terrainCtx.fillStyle = sp.bright
                ? `rgba(226, 222, 214, ${sp.alpha * 0.65})`
                : `rgba(8, 8, 9, ${sp.alpha * 1.25})`;
            terrainCtx.fillRect(p.x, p.y, sz, sz);
        }

        // 5. Sun-aligned procedural lunar craters with ejecta aprons, raised rims & deep bowl shadows
        for (let i = 0; i < cachedCraters.length; i++) {
            const c = cachedCraters[i];
            const p = worldToScreen(c.x, c.y);
            const r = c.r * s;

            // Ballistic ejecta streaks on larger fresh impacts
            if (c.rays) {
                for (let k = 0; k < c.rays.length; k++) {
                    const ray = c.rays[k];
                    const r0 = r * 1.04;
                    const r1 = r * ray.len;
                    const rGrad = terrainCtx.createLinearGradient(
                        p.x + Math.cos(ray.angle) * r0,
                        p.y + Math.sin(ray.angle) * r0,
                        p.x + Math.cos(ray.angle) * r1,
                        p.y + Math.sin(ray.angle) * r1
                    );
                    rGrad.addColorStop(0, `rgba(222, 217, 208, ${ray.alpha})`);
                    rGrad.addColorStop(1, 'rgba(222, 217, 208, 0)');
                    terrainCtx.strokeStyle = rGrad;
                    terrainCtx.lineWidth = Math.max(1.2, r * 0.08);
                    terrainCtx.beginPath();
                    terrainCtx.moveTo(p.x + Math.cos(ray.angle) * r0, p.y + Math.sin(ray.angle) * r0);
                    terrainCtx.lineTo(p.x + Math.cos(ray.angle) * r1, p.y + Math.sin(ray.angle) * r1);
                    terrainCtx.stroke();
                }
            }

            // Outer pale ejecta blanket
            const apron = terrainCtx.createRadialGradient(p.x, p.y, r * 0.88, p.x, p.y, r * 1.52);
            apron.addColorStop(0, 'rgba(216, 211, 202, 0.11)');
            apron.addColorStop(1, 'rgba(216, 211, 202, 0)');
            terrainCtx.fillStyle = apron;
            terrainCtx.beginPath();
            terrainCtx.arc(p.x, p.y, r * 1.52, 0, Math.PI * 2);
            terrainCtx.fill();

            // Outer raised rim shadow cast onto surrounding regolith in shadow direction
            terrainCtx.strokeStyle = `rgba(6, 6, 7, ${Math.min(0.85, theme.shadowAlpha * 0.72)})`;
            terrainCtx.lineWidth = Math.max(1.4, r * 0.14);
            terrainCtx.beginPath();
            terrainCtx.arc(p.x, p.y, r * 1.05, shadowAngle - 1.05, shadowAngle + 1.05);
            terrainCtx.stroke();

            // Crater depressed bowl with directional solar relief
            terrainCtx.save();
            terrainCtx.beginPath();
            terrainCtx.arc(p.x, p.y, r, 0, Math.PI * 2);
            terrainCtx.clip();

            const lx = Math.cos(litAngle) * r;
            const ly = Math.sin(litAngle) * r;
            const bowlGrad = terrainCtx.createLinearGradient(p.x + lx, p.y + ly, p.x - lx, p.y - ly);
            bowlGrad.addColorStop(0, `rgba(6, 6, 7, ${Math.min(0.95, theme.shadowAlpha * 1.05)})`);
            bowlGrad.addColorStop(0.52, `rgba(24, 23, 21, ${0.72 * c.depth})`);
            bowlGrad.addColorStop(0.85, 'rgba(164, 159, 150, 0.24)');
            bowlGrad.addColorStop(1, 'rgba(226, 221, 212, 0.38)');
            terrainCtx.fillStyle = bowlGrad;
            terrainCtx.fillRect(p.x - r, p.y - r, r * 2, r * 2);

            // Sunlit far interior wall rim highlight
            terrainCtx.strokeStyle = 'rgba(232, 227, 218, 0.34)';
            terrainCtx.lineWidth = Math.max(1.2, r * 0.085);
            terrainCtx.beginPath();
            terrainCtx.arc(p.x, p.y, r * 0.94, shadowAngle - 1.1, shadowAngle + 1.1);
            terrainCtx.stroke();
            terrainCtx.restore();

            // Raised rim crest highlight on sun-facing edge
            terrainCtx.strokeStyle = 'rgba(224, 219, 210, 0.24)';
            terrainCtx.lineWidth = Math.max(1, r * 0.055);
            terrainCtx.beginPath();
            terrainCtx.arc(p.x, p.y, r * 1.02, litAngle - 1.05, litAngle + 1.05);
            terrainCtx.stroke();
        }

        // 6. Scattered angular lunar boulders with crisp directional vacuum shadows
        for (let i = 0; i < cachedBoulders.length; i++) {
            const b = cachedBoulders[i];
            const p = worldToScreen(b.x, b.y);
            const size = b.size * s;

            // Directional shadow
            terrainCtx.fillStyle = `rgba(5, 5, 6, ${theme.shadowAlpha * 0.94})`;
            terrainCtx.beginPath();
            terrainCtx.ellipse(
                p.x + sun.x * size * 2.1,
                p.y + sun.y * size * 1.9,
                size * 2.25,
                size * 0.85,
                shadowAngle,
                0,
                Math.PI * 2
            );
            terrainCtx.fill();

            // Angular rock polygon
            terrainCtx.save();
            terrainCtx.translate(p.x, p.y);
            terrainCtx.rotate(b.rot);
            terrainCtx.beginPath();
            for (let v = 0; v < b.verts.length; v++) {
                const vert = b.verts[v];
                const vx = Math.cos(vert.angle) * vert.dist * s;
                const vy = Math.sin(vert.angle) * vert.dist * s;
                if (v === 0) terrainCtx.moveTo(vx, vy);
                else terrainCtx.lineTo(vx, vy);
            }
            terrainCtx.closePath();

            const rockGrad = terrainCtx.createLinearGradient(
                Math.cos(litAngle - b.rot) * size,
                Math.sin(litAngle - b.rot) * size,
                Math.cos(shadowAngle - b.rot) * size,
                Math.sin(shadowAngle - b.rot) * size
            );
            rockGrad.addColorStop(0, '#c4bfb5');
            rockGrad.addColorStop(0.55, '#78746d');
            rockGrad.addColorStop(1, '#32302d');
            terrainCtx.fillStyle = rockGrad;
            terrainCtx.fill();
            terrainCtx.restore();
        }

        // 7. Lander descent thruster radial blast scouring & footpad compression rings around (0,0)
        const blastR = 122 * s;
        const blastGrad = terrainCtx.createRadialGradient(
            view.cx,
            view.cy,
            8 * s,
            view.cx,
            view.cy,
            blastR
        );
        blastGrad.addColorStop(0, 'rgba(10, 10, 11, 0.76)');
        blastGrad.addColorStop(0.45, 'rgba(20, 19, 18, 0.42)');
        blastGrad.addColorStop(0.78, 'rgba(195, 190, 181, 0.08)');
        blastGrad.addColorStop(1, 'rgba(20, 19, 18, 0)');
        terrainCtx.fillStyle = blastGrad;
        terrainCtx.beginPath();
        terrainCtx.arc(view.cx, view.cy, blastR, 0, Math.PI * 2);
        terrainCtx.fill();

        // Radial exhaust dust streaks swept outward from descent bell
        terrainCtx.save();
        terrainCtx.translate(view.cx, view.cy);
        for (let i = 0; i < 18; i++) {
            const a = (i / 18) * Math.PI * 2 + 0.14;
            const rInner = 26 * s;
            const rOuter = (78 + (i % 3) * 16) * s;
            const streakGrad = terrainCtx.createLinearGradient(
                Math.cos(a) * rInner,
                Math.sin(a) * rInner,
                Math.cos(a) * rOuter,
                Math.sin(a) * rOuter
            );
            streakGrad.addColorStop(0, 'rgba(12, 12, 13, 0.26)');
            streakGrad.addColorStop(0.65, 'rgba(210, 205, 196, 0.07)');
            streakGrad.addColorStop(1, 'rgba(210, 205, 196, 0)');
            terrainCtx.strokeStyle = streakGrad;
            terrainCtx.lineWidth = (2.5 + (i % 2) * 1.5) * s;
            terrainCtx.beginPath();
            terrainCtx.moveTo(Math.cos(a) * rInner, Math.sin(a) * rInner);
            terrainCtx.lineTo(Math.cos(a) * rOuter, Math.sin(a) * rOuter);
            terrainCtx.stroke();
        }

        // Regolith compression rings around the 4 lander footpads
        for (let i = 0; i < 4; i++) {
            const a = Math.PI * 0.25 + (i * Math.PI) / 2;
            const fx = Math.cos(a) * 44 * s;
            const fy = Math.sin(a) * 44 * s;
            terrainCtx.strokeStyle = 'rgba(216, 211, 202, 0.14)';
            terrainCtx.lineWidth = 1.4 * s;
            terrainCtx.beginPath();
            terrainCtx.arc(fx, fy, 10.5 * s, 0, Math.PI * 2);
            terrainCtx.stroke();
        }
        terrainCtx.restore();

        terrainDirty = false;
    }

    function drawRegolithGround(ctx, width, height, dpr, lighting, ground) {
        if (lighting.mode === REGOLITH_LIGHT_MODES.FLAT) return false;
        if (!regolithGLAttempted) {
            regolithGLAttempted = true;
            regolithGL = createRegolithTerrainGL();
        }
        if (!regolithGL) return false;

        const extent = Math.max(
            2048,
            Math.ceil(2 * Math.max(view.cx, width - view.cx, view.cy, height - view.cy) / view.scale / 512) * 512
        );
        const pad = extent / 2;
        const key = `${lighting.site.id}:${cachedTerrainSeed}:${extent}`;
        if (key !== regolithBakeKey) {
            const craters = cachedCraters.map((crater, index) => ({
                id: `prologue-${index}`,
                cx: crater.x,
                cy: crater.y,
                radius: crater.r,
            }));
            craters.push({ cx: 0, cy: 0, radius: 122, scour: true });
            if (!regolithGL.bake({
                siteId: lighting.site.id,
                worldWidth: extent,
                worldHeight: extent,
                padX: pad,
                padY: pad,
                tileSize: 1,
                craters,
            })) return false;
            regolithBakeKey = key;
        }

        return regolithGL.draw(ctx, {
            width, height, dpr,
            viewCenterX: view.cx,
            viewCenterY: view.cy,
            cameraX: 0,
            cameraY: 0,
            scale: view.scale,
            worldPadX: pad,
            worldPadY: pad,
            worldWidth: extent,
            worldHeight: extent,
            sun: getSunDirection(lighting),
            sunIntensity: ground?.twilightFactor ?? getTwilightFactor(lighting),
            ambient: getSunAmbient(lighting),
            groundTint: ground?.tint,
            lights: [
                {
                    x: 0, y: 0, z: 24, radius: 155,
                    r: 0.26 * (ground?.landerLightScale ?? 1),
                    g: 0.15 * (ground?.landerLightScale ?? 1),
                    b: 0.07 * (ground?.landerLightScale ?? 1),
                },
                ...(ground?.lights || []),
            ],
        });
    }

    function drawRegolithBoulders(ctx, shadow) {
        const s = view.scale;
        for (const b of cachedBoulders) {
            const p = worldToScreen(b.x, b.y);
            const size = b.size * s;
            ctx.fillStyle = 'rgba(5, 6, 8, 0.34)';
            ctx.beginPath();
            ctx.ellipse(p.x + shadow.x * size * 1.5, p.y + shadow.y * size * 1.5,
                size * 2, size * 0.8, shadow.angle, 0, Math.PI * 2);
            ctx.fill();

            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.rotate(b.rot);
            ctx.beginPath();
            for (let v = 0; v < b.verts.length; v++) {
                const vert = b.verts[v];
                const x = Math.cos(vert.angle) * vert.dist * s;
                const y = Math.sin(vert.angle) * vert.dist * s;
                if (v === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            ctx.closePath();
            const angle = shadow.angle - b.rot;
            const rock = ctx.createLinearGradient(-Math.cos(angle) * size, -Math.sin(angle) * size,
                Math.cos(angle) * size, Math.sin(angle) * size);
            rock.addColorStop(0, '#aaaeb1');
            rock.addColorStop(0.55, '#70757a');
            rock.addColorStop(1, '#303338');
            ctx.fillStyle = rock;
            ctx.fill();
            ctx.restore();
        }
    }

    function drawExhaustHaze(ctx) {
        const radius = 115 * view.scale;
        const haze = ctx.createRadialGradient(view.cx, view.cy, radius * 0.15, view.cx, view.cy, radius);
        haze.addColorStop(0, 'rgba(180, 164, 140, 0.035)');
        haze.addColorStop(1, 'rgba(180, 164, 140, 0)');
        ctx.fillStyle = haze;
        ctx.beginPath();
        ctx.arc(view.cx, view.cy, radius, 0, Math.PI * 2);
        ctx.fill();
    }

    /* -----------------------------------------------------------------
       OBJECT HIT-TESTING & POINTER COMMANDS (MOUSE + IPAD TOUCH)
       ----------------------------------------------------------------- */
    function findObjectAtWorld(wx, wy) {
        const objs = GameState.prologue.objects;
        for (let i = 0; i < objs.length; i++) {
            const obj = objs[i];
            if (Math.hypot(wx - obj.x, wy - obj.y) <= obj.hitRadius) {
                return obj;
            }
        }
        return null;
    }

    function findDebrisAtWorld(wx, wy) {
        const list = GameState.prologue.debrisFields || [];
        let best = null;
        let bestDist = Infinity;
        for (let i = 0; i < list.length; i++) {
            const d = list[i];
            const dist = Math.hypot(wx - d.x, wy - d.y);
            if (dist <= d.hitRadius && dist < bestDist) {
                best = d;
                bestDist = dist;
            }
        }
        return best;
    }

    function commandGoToDebris(targetDebris) {
        const p = GameState.prologue;
        const astro = p.astronaut;
        const list = p.debrisFields || [];

        let debris = targetDebris || null;
        if (!debris) {
            // Pick nearest unscanned debris field when triggered from a HUD button
            let bestDist = Infinity;
            for (let i = 0; i < list.length; i++) {
                const d = list[i];
                if (d.scavenged) continue;
                const dist = Math.hypot(astro.x - d.x, astro.y - d.y);
                if (dist < bestDist) {
                    bestDist = dist;
                    debris = d;
                }
            }
        }

        if (!debris) {
            GameState.showToast(
                'DEBRIS FIELDS CLEARED',
                'All scattered wreckage piles in this landing zone have already been scavenged.',
                'emerald',
                3.5
            );
            AudioFX.playHover();
            return;
        }

        if (debris.scavenged) {
            GameState.showToast(
                `${debris.code} · ALREADY SALVAGED`,
                `Recovered ${debris.lootLabel} from this wreckage pile.`,
                'emerald',
                3.2
            );
            AudioFX.playHover();
            return;
        }

        p.activeRepairId = null;
        p.pendingRepairId = null;
        if (GameState.phase === 'HUNKER_DOWN') {
            GameState.hunker.beaconAimMode = false;
            GameState.hunker.activeEvaTask = null;
            GameState.hunker.pendingEvaTask = null;
        }

        const dist = Math.hypot(astro.x - debris.x, astro.y - debris.y);
        if (dist <= debris.interactRadius) {
            astro.targetX = null;
            astro.targetY = null;
            astro.facing = Math.atan2(debris.y - astro.y, debris.x - astro.x);
            p.activeDebrisId = debris.id;
            p.pendingDebrisId = null;
            syncLegacyDebrisFlags();
            AudioFX.playSelect();
        } else {
            const angle = Math.atan2(astro.y - debris.y, astro.x - debris.x);
            const stopDist = Math.max(42, debris.interactRadius * 0.58);
            astro.targetX = debris.x + Math.cos(angle) * stopDist;
            astro.targetY = debris.y + Math.sin(angle) * stopDist;
            p.activeDebrisId = null;
            p.pendingDebrisId = debris.id;
            syncLegacyDebrisFlags();
            AudioFX.playStepTap();
            tapRipples.push({ x: debris.x, y: debris.y, age: 0, color: '#F59E0B' });
        }

        GameState.emit(GameState.phase === 'HUNKER_DOWN' ? 'HUNKER_UPDATED' : 'PROLOGUE_UPDATED');
    }

    function commandGoToObject(obj) {
        const p = GameState.prologue;
        const astro = p.astronaut;

        if (obj.repaired) {
            GameState.showToast(
                `${obj.code} · NOMINAL`,
                `${obj.onlineName} is already online and operating within mission parameters.`,
                'emerald',
                3.5
            );
            AudioFX.playHover();
            return;
        }

        // Dead High-Gain Comms Dish requires salvaged Transceiver from Debris Field first
        if (obj.requiresTransceiver && !p.hasTransceiver) {
            AudioFX.playAlert();
            const unscanned = (p.debrisFields || []).filter((d) => !d.scavenged);
            unscanned.forEach((d) => {
                tapRipples.push({ x: d.x, y: d.y, age: 0, color: '#F59E0B' });
            });
            GameState.showToast(
                'TRANSCEIVER REQUIRED · HGA-04',
                `Blown transceiver cannot be patched in place. Search the ${unscanned.length} unscanned Debris Fields around the landing zone to locate an intact Transceiver Module.`,
                'amber',
                6.5
            );
            return;
        }

        p.activeDebrisId = null;
        p.pendingDebrisId = null;
        syncLegacyDebrisFlags();

        const dist = Math.hypot(astro.x - obj.x, astro.y - obj.y);
        if (dist <= obj.interactRadius) {
            // Close enough -> immediately start repairing
            astro.targetX = null;
            astro.targetY = null;
            astro.facing = Math.atan2(obj.y - astro.y, obj.x - astro.x);
            p.activeRepairId = obj.id;
            p.pendingRepairId = null;
            AudioFX.playSelect();
            GameState.emit('PROLOGUE_UPDATED');
        } else {
            // Walk smoothly to an approach point just beside the object, then auto-repair
            const angle = Math.atan2(astro.y - obj.y, astro.x - obj.x);
            const stopDist = Math.max(46, obj.interactRadius * 0.62);
            astro.targetX = obj.x + Math.cos(angle) * stopDist;
            astro.targetY = obj.y + Math.sin(angle) * stopDist;
            p.activeRepairId = null;
            p.pendingRepairId = obj.id;
            AudioFX.playStepTap();
            tapRipples.push({ x: obj.x, y: obj.y, age: 0, color: '#F59E0B' });
            GameState.emit('PROLOGUE_UPDATED');
        }
    }

    function clampWalkWorld(wx, wy) {
        const halfW = (view.width * 0.47) / view.scale;
        const topWorld = (64 - view.cy) / view.scale;
        const botWorld = (view.height - 62 - view.cy) / view.scale;
        let tx = Math.max(-halfW, Math.min(halfW, wx));
        let ty = Math.max(topWorld, Math.min(botWorld, wy));

        // Keep astronaut outside Lander central descent hull (r=44)
        const dLander = Math.hypot(tx, ty);
        if (dLander < 48) {
            const a = dLander > 0.1 ? Math.atan2(ty, tx) : Math.PI * 0.5;
            tx = Math.cos(a) * 52;
            ty = Math.sin(a) * 52;
        }
        return { x: tx, y: ty };
    }

    function handleTap(sx, sy) {
        const wPos = screenToWorld(sx, sy);
        const hitObj = findObjectAtWorld(wPos.x, wPos.y);
        if (hitObj) {
            commandGoToObject(hitObj);
            return;
        }

        const hitDebris = findDebrisAtWorld(wPos.x, wPos.y);
        if (hitDebris) {
            commandGoToDebris(hitDebris);
            return;
        }

        const clamped = clampWalkWorld(wPos.x, wPos.y);
        const p = GameState.prologue;
        p.astronaut.targetX = clamped.x;
        p.astronaut.targetY = clamped.y;
        p.activeRepairId = null;
        p.pendingRepairId = null;
        p.activeDebrisId = null;
        p.pendingDebrisId = null;
        syncLegacyDebrisFlags();

        tapRipples.push({ x: clamped.x, y: clamped.y, age: 0, color: '#22D3EE' });
        AudioFX.playStepTap();
        GameState.emit('PROLOGUE_UPDATED');
    }

    function handleHover(sx, sy) {
        const wPos = screenToWorld(sx, sy);
        const hit = findObjectAtWorld(wPos.x, wPos.y) || findDebrisAtWorld(wPos.x, wPos.y);
        const nextId = hit ? hit.id : null;
        if (nextId !== GameState.prologue.hoverObjectId) {
            GameState.prologue.hoverObjectId = nextId;
            if (nextId) AudioFX.playHover();
        }
    }

    /* -----------------------------------------------------------------
       SHARED ASTRONAUT LOCOMOTION & VISUAL FX TICK (USED BY PROLOGUE & HUNKER_DOWN)
       ----------------------------------------------------------------- */
    function tickAmbientEffects(dt) {
        const p = GameState.prologue;
        for (let i = tapRipples.length - 1; i >= 0; i--) {
            tapRipples[i].age += dt;
            if (tapRipples[i].age > 0.65) tapRipples.splice(i, 1);
        }
        for (let i = p.sparks.length - 1; i >= 0; i--) {
            const sp = p.sparks[i];
            sp.x += sp.vx * dt;
            sp.y += sp.vy * dt;
            sp.life -= dt;
            if (sp.life <= 0) p.sparks.splice(i, 1);
        }
        for (let i = p.footprints.length - 1; i >= 0; i--) {
            p.footprints[i].age += dt;
            if (p.footprints[i].age > 26) p.footprints.splice(i, 1);
        }
    }

    function stepAstronautMovement(dt, speedOverride) {
        const p = GameState.prologue;
        const astro = p.astronaut;
        let isMoving = false;
        let arrived = false;

        if (astro.targetX !== null && astro.targetY !== null) {
            const dx = astro.targetX - astro.x;
            const dy = astro.targetY - astro.y;
            const dist = Math.hypot(dx, dy);
            const speed = speedOverride || 122; // World units per second

            if (dist <= 4) {
                astro.x = astro.targetX;
                astro.y = astro.targetY;
                astro.targetX = null;
                astro.targetY = null;
                arrived = true;
            } else {
                isMoving = true;
                const step = Math.min(dist, speed * dt);
                const nx = dx / dist;
                const ny = dy / dist;
                let nextX = astro.x + nx * step;
                let nextY = astro.y + ny * step;

                // Softly steer around Lander hull center (radius 44)
                const dLander = Math.hypot(nextX, nextY);
                if (dLander < 46) {
                    const pushA = Math.atan2(nextY, nextX);
                    nextX = Math.cos(pushA) * 46;
                    nextY = Math.sin(pushA) * 46;
                }

                astro.x = nextX;
                astro.y = nextY;
                astro.facing = Math.atan2(ny, nx);
                astro.walkCycle += dt * 9.5;
                astro.stepDistAcc += step;

                if (astro.stepDistAcc >= 16) {
                    astro.stepDistAcc = 0;
                    const side = astro.leftFootNext ? 1 : -1;
                    astro.leftFootNext = !astro.leftFootNext;
                    const perpX = -ny * 4.2 * side;
                    const perpY = nx * 4.2 * side;
                    p.footprints.push({
                        x: astro.x + perpX,
                        y: astro.y + perpY,
                        angle: astro.facing,
                        age: 0,
                    });
                    if (p.footprints.length > 52) p.footprints.shift();
                }
            }
        }
        return { isMoving, arrived };
    }

    /* -----------------------------------------------------------------
       SIMULATION UPDATE: MOVEMENT, SUIT TELEMETRY, RECHARGE, SCAVENGE, REPAIRS
       ----------------------------------------------------------------- */
    function completeDebrisSalvage(d) {
        const p = GameState.prologue;
        const astro = p.astronaut;
        const inHunker = GameState.phase === 'HUNKER_DOWN';
        const bonus = p.salvageBonus || (p.salvageBonus = { botParts: 0, regolith: 0, ice: 0 });

        d.progress = 1;
        d.scavenged = true;
        p.activeDebrisId = null;
        syncLegacyDebrisFlags();
        AudioFX.playObjectRestored();

        if (d.lootType === 'transceiver') {
            p.hasTransceiver = true;
            GameState.showToast(
                `${d.code} · TRANSCEIVER MODULE SALVAGED`,
                'Jackpot — recovered an intact S-band Transceiver! Carry it to the Dead High-Gain Comms Dish (HGA-04).',
                'cyan',
                6.8
            );
        } else if (d.lootType === 'bot-parts') {
            bonus.botParts += 1;
            GameState.showToast(
                `${d.code} · SALVAGED BOT PARTS (+1)`,
                'Recovered intact servo actuators and control boards. +1 Bot Parts stowed for Base Builder deployment.',
                'emerald',
                5.5
            );
        } else if (d.lootType === 'regolith') {
            bonus.regolith += 15;
            GameState.showToast(
                `${d.code} · SINTERED STRUCTURAL SCRAP (+15t)`,
                'Pulled pre-sintered truss plating from the wreckage. +15 t Regolith Mats stowed for Phase 4.',
                'emerald',
                5.5
            );
        } else if (d.lootType === 'ice') {
            bonus.ice += 12;
            GameState.showToast(
                `${d.code} · CRYO-ICE CORE CANISTER (+12t)`,
                'Recovered a sealed precursor drill core. +12 t Ice Reserves stowed for Phase 4 water & propellant.',
                'emerald',
                5.5
            );
        } else if (d.lootType === 'emergency-cell') {
            astro.suitPower = 100;
            astro.suitO2 = 100;
            if (inHunker) {
                GameState.hunker.power = Math.min(100, GameState.hunker.power + 16);
                GameState.hunker.o2 = Math.min(100, GameState.hunker.o2 + 14);
                GameState.showToast(
                    `${d.code} · EMERGENCY CELL RECOVERED`,
                    'Patched intact fuel cell & O2 bottle into the Lander bus: +16% Lander Power, +14% Lander O2, and full EVA suit recharge!',
                    'cyan',
                    6.2
                );
            } else {
                bonus.regolith += 10;
                GameState.showToast(
                    `${d.code} · EMERGENCY RESERVE CELL`,
                    'Topped off EVA Suit Power & O2 to 100% on-site and stowed +10 t structural scrap for Phase 4.',
                    'cyan',
                    5.8
                );
            }
        }

        GameState.emit(inHunker ? 'HUNKER_UPDATED' : 'PROLOGUE_UPDATED');
    }

    function stepActiveDebrisSalvage(dt) {
        const p = GameState.prologue;
        if (!p.activeDebrisId) return;
        const d = (p.debrisFields || []).find((item) => item.id === p.activeDebrisId);
        if (!d || d.scavenged) {
            p.activeDebrisId = null;
            syncLegacyDebrisFlags();
            return;
        }
        const astro = p.astronaut;
        const dist = Math.hypot(astro.x - d.x, astro.y - d.y);
        if (dist > d.interactRadius + 14) {
            p.activeDebrisId = null;
            syncLegacyDebrisFlags();
            GameState.emit(GameState.phase === 'HUNKER_DOWN' ? 'HUNKER_UPDATED' : 'PROLOGUE_UPDATED');
            return;
        }

        astro.facing = Math.atan2(d.y - astro.y, d.x - astro.x);
        d.progress = Math.min(1, d.progress + dt / d.scavengeDuration);

        repairTickTimer += dt;
        if (repairTickTimer >= 0.16) {
            repairTickTimer = 0;
            AudioFX.playRepairTick();
            for (let k = 0; k < 2; k++) {
                const a = Math.random() * Math.PI * 2;
                const spd = 20 + Math.random() * 42;
                p.sparks.push({
                    x: d.x + (Math.random() - 0.5) * 16,
                    y: d.y + (Math.random() - 0.5) * 14,
                    vx: Math.cos(a) * spd,
                    vy: Math.sin(a) * spd,
                    life: 0.22 + Math.random() * 0.18,
                    color: '#22D3EE',
                });
            }
        }

        if (d.progress >= 1) {
            completeDebrisSalvage(d);
        }
    }
    function update(dt) {
        const p = GameState.prologue;
        const astro = p.astronaut;
        const theme = getTheme();

        tickAmbientEffects(dt);

        // 1. Astronaut Movement
        const move = stepAstronautMovement(dt, 122);
        const isMoving = move.isMoving;

        if (move.arrived) {
            if (p.pendingDebrisId) {
                const targetDebris = (p.debrisFields || []).find((d) => d.id === p.pendingDebrisId);
                if (targetDebris && !targetDebris.scavenged) {
                    const dDist = Math.hypot(astro.x - targetDebris.x, astro.y - targetDebris.y);
                    if (dDist <= targetDebris.interactRadius + 10) {
                        p.activeDebrisId = targetDebris.id;
                        astro.facing = Math.atan2(targetDebris.y - astro.y, targetDebris.x - astro.x);
                        AudioFX.playSelect();
                    }
                }
                p.pendingDebrisId = null;
                syncLegacyDebrisFlags();
                GameState.emit('PROLOGUE_UPDATED');
            } else if (p.pendingRepairId) {
                const targetObj = p.objects.find((o) => o.id === p.pendingRepairId);
                if (
                    targetObj &&
                    !targetObj.repaired &&
                    (!targetObj.requiresTransceiver || p.hasTransceiver)
                ) {
                    const objDist = Math.hypot(astro.x - targetObj.x, astro.y - targetObj.y);
                    if (objDist <= targetObj.interactRadius + 8) {
                        p.activeRepairId = targetObj.id;
                        astro.facing = Math.atan2(targetObj.y - astro.y, targetObj.x - astro.x);
                        AudioFX.playSelect();
                    }
                }
                p.pendingRepairId = null;
                GameState.emit('PROLOGUE_UPDATED');
            }
        }

        // 2. Lander Umbilical Proximity Recharge vs. Tighter EVA Suit Drain
        const distToLander = Math.hypot(astro.x, astro.y);
        const inRechargeZone = distToLander <= p.landerRadius;
        astro.isRecharging = inRechargeZone;

        if (inRechargeZone) {
            const wasBelowFull = astro.suitPower < 99.5 || astro.suitO2 < 99.5;
            astro.suitPower = Math.min(100, astro.suitPower + dt * 28);
            astro.suitO2 = Math.min(100, astro.suitO2 + dt * 32);
            if (wasBelowFull && astro.suitPower >= 99.8 && astro.suitO2 >= 99.8) {
                AudioFX.playRechargeFull();
            }
            if (astro.suitPower > 35 && astro.suitO2 > 35) {
                p.lowWarnPlayed = false;
            }
        } else {
            const isWorking = Boolean(p.activeRepairId) || p.scavengingDebris;
            const drainMult = theme.suitDrainMult;
            // Tightened EVA drain forces at least one return to Lander airlock to recharge
            const pwrDrain = (isWorking ? 6.8 : isMoving ? 3.8 : 1.5) * drainMult;
            const o2Drain = (isWorking ? 5.6 : isMoving ? 3.3 : 1.6) * drainMult;

            astro.suitPower = Math.max(0, astro.suitPower - pwrDrain * dt);
            astro.suitO2 = Math.max(0, astro.suitO2 - o2Drain * dt);

            if ((astro.suitPower < 26 || astro.suitO2 < 26) && !p.lowWarnPlayed) {
                p.lowWarnPlayed = true;
                AudioFX.playAlert();
                GameState.showToast(
                    'SUIT LIFE SUPPORT WARNING',
                    'EVA suit reserves below 26%. Return to the Lunar Lander airlock perimeter immediately to recharge Power and O2.',
                    'crimson',
                    5.5
                );
            }

            // Fail-safe emergency tether recall if suit hits 0%
            if (astro.suitPower <= 0.1 || astro.suitO2 <= 0.1) {
                astro.x = 0;
                astro.y = 78;
                astro.targetX = null;
                astro.targetY = null;
                p.activeRepairId = null;
                p.pendingRepairId = null;
                p.activeDebrisId = null;
                p.pendingDebrisId = null;
                syncLegacyDebrisFlags();
                astro.suitPower = 45;
                astro.suitO2 = 45;
                AudioFX.playAlert();
                GameState.showToast(
                    'EMERGENCY TETHER RECALL',
                    'Suit reserves depleted — automatic safety reel returned astronaut to Lander airlock for recharge.',
                    'crimson',
                    6.5
                );
                GameState.emit('PROLOGUE_UPDATED');
            }
        }

        // 3. Active Debris Field Salvage Loop
        stepActiveDebrisSalvage(dt);

        // 4. Active Precursor Object Repair Loop
        if (p.activeRepairId) {
            const obj = p.objects.find((o) => o.id === p.activeRepairId);
            if (!obj || obj.repaired) {
                p.activeRepairId = null;
            } else {
                const dist = Math.hypot(astro.x - obj.x, astro.y - obj.y);
                if (dist > obj.interactRadius + 14) {
                    p.activeRepairId = null;
                    GameState.emit('PROLOGUE_UPDATED');
                } else {
                    astro.facing = Math.atan2(obj.y - astro.y, obj.x - astro.x);
                    obj.progress = Math.min(1, obj.progress + dt / obj.repairDuration);

                    // Smoothly rotate High-Gain Dish toward Earth alignment as repair progresses
                    if (obj.id === 'comms-dish') {
                        obj.dishAngle = -1.8 + obj.progress * 1.15;
                    }

                    // Emit occasional diagnostic/welding sparks
                    repairTickTimer += dt;
                    if (repairTickTimer >= 0.14) {
                        repairTickTimer = 0;
                        AudioFX.playRepairTick();
                        for (let k = 0; k < 2; k++) {
                            const a = Math.random() * Math.PI * 2;
                            const spd = 25 + Math.random() * 55;
                            p.sparks.push({
                                x: obj.x + (Math.random() - 0.5) * 16,
                                y: obj.y + (Math.random() - 0.5) * 16,
                                vx: Math.cos(a) * spd,
                                vy: Math.sin(a) * spd,
                                life: 0.25 + Math.random() * 0.2,
                                color: Math.random() > 0.35 ? '#22D3EE' : '#F59E0B',
                            });
                        }
                    }

                    if (obj.progress >= 1) {
                        obj.progress = 1;
                        obj.repaired = true;
                        p.activeRepairId = null;
                        if (obj.id === 'survey-bot') {
                            p.blueprintsRecovered = true;
                        }

                        const allDone = p.objects.every((o) => o.repaired);
                        if (allDone) {
                            p.allRestored = true;
                            AudioFX.playAllRestored();
                            GameState.showToast(
                                'SITE REBOOT COMPLETE · EARTH RELAY READY',
                                `${obj.toastMessage} All 3 precursor systems restored — contact Earth for resupply manifest.`,
                                'emerald',
                                9.0
                            );
                        } else {
                            AudioFX.playObjectRestored();
                            GameState.showToast(obj.toastSource, obj.toastMessage, 'emerald', 6.5);
                        }
                        GameState.emit('PROLOGUE_UPDATED');
                    }
                }
            }
        }
    }

    /* -----------------------------------------------------------------
       RENDERING: LUNAR LANDER, PRECURSOR ASSETS, ASTRONAUT, PROGRESS BARS
       ----------------------------------------------------------------- */
    function drawLunarLander(ctx, timeSec, shadow) {
        const p = worldToScreen(0, 0);
        const s = view.scale;
        const theme = getTheme();
        const isRecharging = GameState.prologue.astronaut.isRecharging;

        ctx.save();
        ctx.translate(p.x, p.y);

        // Umbilical Recharge Perimeter Ring
        const ringR = GameState.prologue.landerRadius * s;
        ctx.strokeStyle = isRecharging
            ? 'rgba(34, 211, 238, 0.55)'
            : 'rgba(148, 163, 184, 0.22)';
        ctx.lineWidth = isRecharging ? 1.5 : 1;
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.arc(0, 0, ringR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        if (isRecharging) {
            ctx.fillStyle = 'rgba(34, 211, 238, 0.02)';
            ctx.beginPath();
            ctx.arc(0, 0, ringR, 0, Math.PI * 2);
            ctx.fill();
        }

        // Directional lander shadow
        ctx.fillStyle = `rgba(4, 4, 5, ${theme.shadowAlpha * 0.58})`;
        ctx.beginPath();
        ctx.ellipse(
            shadow.x * 34 * s,
            shadow.y * 34 * s,
            48 * s,
            33 * s,
            shadow.angle,
            0,
            Math.PI * 2
        );
        ctx.fill();

        // Tight Contact Shadow directly beneath descent hull
        ctx.fillStyle = 'rgba(4, 4, 5, 0.62)';
        ctx.beginPath();
        ctx.arc(0, 0, 32 * s, 0, Math.PI * 2);
        ctx.fill();

        // 4 Landing Struts & Footpads
        for (let i = 0; i < 4; i++) {
            const a = Math.PI * 0.25 + (i * Math.PI) / 2;
            const padX = Math.cos(a) * 44 * s;
            const padY = Math.sin(a) * 44 * s;

            ctx.fillStyle = 'rgba(4, 4, 5, 0.3)';
            ctx.beginPath();
            ctx.ellipse(padX + shadow.x * 3 * s, padY + shadow.y * 3 * s,
                9 * s, 5 * s, shadow.angle, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = '#78746d';
            ctx.lineWidth = 3 * s;
            ctx.beginPath();
            ctx.moveTo(Math.cos(a) * 20 * s, Math.sin(a) * 20 * s);
            ctx.lineTo(padX, padY);
            ctx.stroke();

            // Circular footpad
            ctx.fillStyle = '#292826';
            ctx.strokeStyle = '#b8b2a6';
            ctx.lineWidth = 1.2 * s;
            ctx.beginPath();
            ctx.arc(padX, padY, 7.5 * s, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        }

        // Octagonal Kapton Gold-Foil Descent Stage
        const octR = 30 * s;
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
            const a = (i * Math.PI) / 4 + Math.PI / 8;
            const ox = Math.cos(a) * octR;
            const oy = Math.sin(a) * octR;
            if (i === 0) ctx.moveTo(ox, oy);
            else ctx.lineTo(ox, oy);
        }
        ctx.closePath();
        const foilGrad = ctx.createLinearGradient(-octR, -octR, octR, octR);
        foilGrad.addColorStop(0, '#f59e0b');
        foilGrad.addColorStop(0.45, '#b47b16');
        foilGrad.addColorStop(1, '#5c3c09');
        ctx.fillStyle = foilGrad;
        ctx.fill();
        ctx.strokeStyle = '#fde68a';
        ctx.lineWidth = 1.2 * s;
        ctx.stroke();

        // Ascent Cabin Deck & Docking Hatch
        ctx.fillStyle = '#1f242c';
        ctx.strokeStyle = '#d6d1c7';
        ctx.lineWidth = 1.3 * s;
        ctx.beginPath();
        ctx.arc(0, 0, 17 * s, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Inner hatch ring + solar-panel wings stub
        ctx.strokeStyle = '#22D3EE';
        ctx.lineWidth = 1.1 * s;
        ctx.beginPath();
        ctx.arc(0, 0, 8.5 * s, 0, Math.PI * 2);
        ctx.stroke();

        // Airlock egress ladder pad at bottom of lander
        ctx.fillStyle = '#a8a296';
        ctx.fillRect(-6 * s, 26 * s, 12 * s, 7 * s);

        // Beacon light
        const beaconAlpha = 0.55 + 0.45 * Math.sin(timeSec * 3.2);
        ctx.fillStyle = `rgba(34, 211, 238, ${beaconAlpha})`;
        ctx.beginPath();
        ctx.arc(0, 0, 2.8 * s, 0, Math.PI * 2);
        ctx.fill();

        // Clean Lander label
        ctx.font = '600 10px "IBM Plex Mono", monospace';
        ctx.fillStyle = isRecharging ? '#22D3EE' : 'rgba(216, 211, 202, 0.82)';
        ctx.textAlign = 'center';
        ctx.fillText(
            isRecharging ? 'LUNAR LANDER · RECHARGING SUIT' : 'LUNAR LANDER · O2/PWR HUB',
            0,
            ringR + 14
        );

        ctx.restore();
    }

    function drawPrecursorObject(ctx, obj, timeSec, shadow) {
        const p = worldToScreen(obj.x, obj.y);
        const s = view.scale;
        const theme = getTheme();

        const isHovered = GameState.prologue.hoverObjectId === obj.id;
        const isRepairing = GameState.prologue.activeRepairId === obj.id;
        const astro = GameState.prologue.astronaut;
        const isNear = Math.hypot(astro.x - obj.x, astro.y - obj.y) <= obj.interactRadius;

        ctx.save();
        ctx.translate(p.x, p.y);

        // Subtle interaction halo when hovered, nearby, or actively repairing
        if (!obj.repaired && (isHovered || isNear || isRepairing)) {
            ctx.strokeStyle = isRepairing
                ? '#22D3EE'
                : isNear
                    ? 'rgba(245, 158, 11, 0.85)'
                    : 'rgba(148, 163, 184, 0.45)';
            ctx.lineWidth = isRepairing ? 1.6 : 1.1;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.arc(0, 0, 34 * s, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
        }

        // Directional cast shadow
        ctx.fillStyle = `rgba(4, 4, 5, ${theme.shadowAlpha * 0.58})`;
        ctx.beginPath();
        ctx.ellipse(
            shadow.x * 15 * s,
            shadow.y * 15 * s,
            24 * s,
            14 * s,
            shadow.angle,
            0,
            Math.PI * 2
        );
        ctx.fill();

        // Contact AO shadow directly under chassis
        ctx.fillStyle = 'rgba(4, 4, 5, 0.55)';
        ctx.beginPath();
        ctx.arc(0, 0, 18 * s, 0, Math.PI * 2);
        ctx.fill();

        // Distinct procedural vector sprite per Precursor Object
        if (obj.id === 'mining-bot') {
            // 6 wheels / tracks
            ctx.fillStyle = '#0f172a';
            for (let wy = -14; wy <= 14; wy += 14) {
                ctx.fillRect(-20 * s, (wy - 4) * s, 6 * s, 8 * s);
                ctx.fillRect(14 * s, (wy - 4) * s, 6 * s, 8 * s);
            }
            // Heavy excavator chassis
            ctx.fillStyle = obj.repaired ? '#334155' : '#29303b';
            ctx.strokeStyle = obj.repaired ? '#10B981' : '#94a3b8';
            ctx.lineWidth = 1.4 * s;
            ctx.fillRect(-15 * s, -18 * s, 30 * s, 36 * s);
            ctx.strokeRect(-15 * s, -18 * s, 30 * s, 36 * s);

            // Front regolith scoop bucket
            ctx.fillStyle = '#475569';
            ctx.fillRect(-16 * s, -26 * s, 32 * s, 8 * s);

            // Control board bay (scorched amber when offline -> crisp cyan when fixed)
            ctx.fillStyle = obj.repaired ? '#064e3b' : '#451a03';
            ctx.fillRect(-8 * s, -6 * s, 16 * s, 14 * s);
            ctx.fillStyle = obj.repaired
                ? '#10B981'
                : Math.sin(timeSec * 8) > 0
                    ? '#F59E0B'
                    : '#78350f';
            ctx.fillRect(-4 * s, -2 * s, 8 * s, 6 * s);

            // Regolith dust clumps over actuators (clears away with repair progress!)
            const dustLeft = 1 - obj.progress;
            if (dustLeft > 0.05) {
                ctx.fillStyle = `rgba(148, 143, 134, ${0.8 * dustLeft})`;
                ctx.beginPath();
                ctx.arc(-14 * s, -10 * s, 7 * s * dustLeft, 0, Math.PI * 2);
                ctx.arc(13 * s, 8 * s, 8 * s * dustLeft, 0, Math.PI * 2);
                ctx.arc(4 * s, -16 * s, 6 * s * dustLeft, 0, Math.PI * 2);
                ctx.fill();
            }
        } else if (obj.id === 'comms-dish') {
            // Tripod concrete/metal legs
            ctx.strokeStyle = '#78746d';
            ctx.lineWidth = 2.6 * s;
            for (let i = 0; i < 3; i++) {
                const a = (i * Math.PI * 2) / 3 + 0.5;
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.lineTo(Math.cos(a) * 24 * s, Math.sin(a) * 24 * s);
                ctx.stroke();
            }

            // Transceiver cabinet
            ctx.fillStyle = '#1e293b';
            ctx.strokeStyle = obj.repaired ? '#10B981' : '#F59E0B';
            ctx.lineWidth = 1.2 * s;
            ctx.fillRect(-10 * s, 12 * s, 20 * s, 10 * s);
            ctx.strokeRect(-10 * s, 12 * s, 20 * s, 10 * s);

            // Rotating Parabolic Dish
            ctx.save();
            ctx.rotate(obj.dishAngle);
            const dishGrad = ctx.createRadialGradient(-4 * s, -4 * s, 2 * s, 0, 0, 21 * s);
            dishGrad.addColorStop(0, '#f1ede4');
            dishGrad.addColorStop(1, '#736f68');
            ctx.fillStyle = dishGrad;
            ctx.beginPath();
            ctx.ellipse(0, 0, 21 * s, 15 * s, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = obj.repaired ? '#22D3EE' : '#94a3b8';
            ctx.lineWidth = 1.5 * s;
            ctx.stroke();

            // Feed horn mast
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 1.6 * s;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(14 * s, 0);
            ctx.stroke();

            ctx.fillStyle = obj.repaired ? '#22D3EE' : '#F59E0B';
            ctx.beginPath();
            ctx.arc(14 * s, 0, 3 * s, 0, Math.PI * 2);
            ctx.fill();

            // Active Earth uplink signal waves once repaired
            if (obj.repaired) {
                const wave = (timeSec * 0.9) % 1;
                ctx.strokeStyle = `rgba(34, 211, 238, ${(1 - wave) * 0.7})`;
                ctx.lineWidth = 1.4;
                ctx.beginPath();
                ctx.arc(14 * s, 0, (8 + wave * 28) * s, -0.6, 0.6);
                ctx.stroke();
            }
            ctx.restore();
        } else if (obj.id === 'survey-bot') {
            // Active LiDAR sweep wedge once blueprints recovered
            if (obj.repaired) {
                const sweepAngle = timeSec * 1.6;
                ctx.fillStyle = 'rgba(34, 211, 238, 0.14)';
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.arc(0, 0, 44 * s, sweepAngle, sweepAngle + 0.55);
                ctx.closePath();
                ctx.fill();
            }

            // 4 wheels
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(-18 * s, -14 * s, 6 * s, 9 * s);
            ctx.fillRect(12 * s, -14 * s, 6 * s, 9 * s);
            ctx.fillRect(-18 * s, 5 * s, 6 * s, 9 * s);
            ctx.fillRect(12 * s, 5 * s, 6 * s, 9 * s);

            // Compact triangular/hexagonal reconnaissance chassis
            ctx.fillStyle = '#334155';
            ctx.strokeStyle = obj.repaired ? '#10B981' : '#94a3b8';
            ctx.lineWidth = 1.4 * s;
            ctx.beginPath();
            ctx.moveTo(0, -19 * s);
            ctx.lineTo(14 * s, -8 * s);
            ctx.lineTo(14 * s, 14 * s);
            ctx.lineTo(-14 * s, 14 * s);
            ctx.lineTo(-14 * s, -8 * s);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();

            // Shielded Local Drive Bay (glows amber corrupted -> emerald pulled)
            ctx.fillStyle = obj.repaired ? '#10B981' : '#F59E0B';
            ctx.fillRect(-6 * s, -4 * s, 12 * s, 10 * s);

            // Mast head camera
            ctx.fillStyle = '#f1ede4';
            ctx.beginPath();
            ctx.arc(0, -10 * s, 4 * s, 0, Math.PI * 2);
            ctx.fill();
        }

        // Fault spark cue on unrepaired objects
        if (!obj.repaired && !isRepairing && Math.sin(timeSec * 5.2 + obj.x) > 0.72) {
            ctx.strokeStyle = '#F59E0B';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(-4 * s, -4 * s);
            ctx.lineTo(3 * s, -10 * s);
            ctx.lineTo(7 * s, -5 * s);
            ctx.stroke();
        }

        // Crisp Object Status Label below hardware
        const missingPart = Boolean(obj.requiresTransceiver && !GameState.prologue.hasTransceiver);
        ctx.font = '600 10px "IBM Plex Mono", monospace';
        ctx.textAlign = 'center';
        const statusText = obj.repaired
            ? `${obj.onlineName.toUpperCase()} · ONLINE`
            : isRepairing
                ? `${obj.code} · REPAIRING`
                : missingPart
                    ? `${obj.code} · NEEDS TRANSCEIVER`
                    : isNear
                        ? `${obj.name.toUpperCase()} · TAP TO FIX`
                        : `${obj.name.toUpperCase()} · OFFLINE`;

        const tw = ctx.measureText(statusText).width + 12;
        ctx.fillStyle = 'rgba(10, 14, 21, 0.84)';
        ctx.strokeStyle = obj.repaired
            ? 'rgba(16, 185, 129, 0.6)'
            : missingPart
                ? 'rgba(239, 68, 68, 0.72)'
                : isNear || isRepairing
                    ? 'rgba(34, 211, 238, 0.8)'
                    : 'rgba(50, 66, 89, 0.8)';
        ctx.lineWidth = 1;
        ctx.fillRect(-tw * 0.5, 29 * s, tw, 18);
        ctx.strokeRect(-tw * 0.5, 29 * s, tw, 18);

        ctx.fillStyle = obj.repaired
            ? '#10B981'
            : missingPart
                ? '#FCA5A5'
                : isRepairing
                    ? '#22D3EE'
                    : '#F59E0B';
        ctx.textBaseline = 'middle';
        ctx.fillText(statusText, 0, 29 * s + 9);

        // Floating Progress Bar directly above object while repairing (or partially repaired)
        if (!obj.repaired && (isRepairing || obj.progress > 0)) {
            const barW = 116;
            const barH = 8;
            const barY = -44 * s;
            const pct = Math.round(obj.progress * 100);

            // Background plate
            ctx.fillStyle = 'rgba(9, 13, 20, 0.92)';
            ctx.strokeStyle = isRepairing ? '#22D3EE' : '#F59E0B';
            ctx.lineWidth = 1;
            ctx.fillRect(-barW * 0.5 - 6, barY - 18, barW + 12, 32);
            ctx.strokeRect(-barW * 0.5 - 6, barY - 18, barW + 12, 32);

            ctx.font = '600 9px "IBM Plex Mono", monospace';
            ctx.fillStyle = isRepairing ? '#22D3EE' : '#F59E0B';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(
                isRepairing ? `REPAIRING · ${pct}%` : `PAUSED · ${pct}%`,
                0,
                barY - 9
            );

            ctx.fillStyle = '#1e293b';
            ctx.fillRect(-barW * 0.5, barY, barW, barH);
            ctx.fillStyle = isRepairing ? '#22D3EE' : '#F59E0B';
            ctx.fillRect(-barW * 0.5, barY, barW * obj.progress, barH);
        }

        ctx.restore();
    }

    function drawSingleDebrisField(ctx, debris, timeSec, shadow) {
        const p = worldToScreen(debris.x, debris.y);
        const s = view.scale;
        const theme = getTheme();
        const astro = GameState.prologue.astronaut;

        const isHovered = GameState.prologue.hoverObjectId === debris.id;
        const isScavenging = GameState.prologue.activeDebrisId === debris.id;
        const isNear = Math.hypot(astro.x - debris.x, astro.y - debris.y) <= debris.interactRadius;
        const isInteractivePhase =
            GameState.phase === 'PROLOGUE' || GameState.phase === 'HUNKER_DOWN';

        ctx.save();
        ctx.translate(p.x, p.y);

        // Interaction halo while unscanned
        if (!debris.scavenged && isInteractivePhase) {
            const pulse = 0.45 + 0.35 * Math.sin(timeSec * 3.8 + debris.x * 0.05);
            ctx.strokeStyle = isScavenging
                ? '#22D3EE'
                : isHovered || isNear
                    ? 'rgba(34, 211, 238, 0.9)'
                    : `rgba(245, 158, 11, ${pulse * 0.65})`;
            ctx.lineWidth = isScavenging ? 1.6 : 1.15;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.arc(0, 0, 30 * s, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
        }

        // Impact scorch & shadow
        ctx.fillStyle = `rgba(4, 4, 5, ${theme.shadowAlpha * 0.52})`;
        ctx.beginPath();
        ctx.ellipse(shadow.x * 9 * s, shadow.y * 9 * s, 25 * s, 15 * s, shadow.angle, 0, Math.PI * 2);
        ctx.fill();

        // Slightly rotated hull shards so each pile looks distinct
        ctx.save();
        ctx.rotate(debris.rot || 0);

        ctx.fillStyle = debris.scavenged ? '#1e293b' : '#334155';
        ctx.strokeStyle = debris.scavenged ? '#475569' : '#64748b';
        ctx.lineWidth = 1.2 * s;
        ctx.beginPath();
        ctx.moveTo(-20 * s, -6 * s);
        ctx.lineTo(-4 * s, -14 * s);
        ctx.lineTo(13 * s, -4 * s);
        ctx.lineTo(4 * s, 11 * s);
        ctx.lineTo(-15 * s, 8 * s);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.strokeStyle = debris.scavenged ? '#64748b' : '#94a3b8';
        ctx.lineWidth = 1.8 * s;
        ctx.beginPath();
        ctx.moveTo(-16 * s, 11 * s);
        ctx.lineTo(18 * s, -10 * s);
        ctx.moveTo(7 * s, 13 * s);
        ctx.lineTo(20 * s, 3 * s);
        ctx.stroke();

        ctx.fillStyle = debris.scavenged ? '#713f12' : '#a16207';
        ctx.fillRect(-12 * s, -3 * s, 9 * s, 6.5 * s);

        // Pulsing unknown salvage ping beacon until scanned
        if (!debris.scavenged) {
            const blink = 0.55 + 0.45 * Math.sin(timeSec * 6.0 + debris.y * 0.05);
            ctx.fillStyle = '#0f172a';
            ctx.strokeStyle = isScavenging ? '#22D3EE' : '#F59E0B';
            ctx.lineWidth = 1.4 * s;
            ctx.fillRect(2 * s, -5.5 * s, 12 * s, 9.5 * s);
            ctx.strokeRect(2 * s, -5.5 * s, 12 * s, 9.5 * s);

            ctx.fillStyle = isScavenging
                ? `rgba(34, 211, 238, ${blink})`
                : `rgba(245, 158, 11, ${blink})`;
            ctx.beginPath();
            ctx.arc(8 * s, -0.75 * s, 2.8 * s, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();

        // Label (always visible while unscanned in Prologue & Hunker; compact loot recap in Prologue once cleared)
        if (isInteractivePhase && (!debris.scavenged || GameState.phase === 'PROLOGUE')) {
            ctx.font = '600 9.5px "IBM Plex Mono", monospace';
            ctx.textAlign = 'center';
            const statusText = debris.scavenged
                ? `${debris.code} · ${debris.lootLabel}`
                : isScavenging
                    ? `${debris.code} · SCANNING`
                    : isNear
                        ? `${debris.code} · TAP TO SCAN`
                        : `${debris.code} · DEBRIS (?)`;
            const tw = ctx.measureText(statusText).width + 10;
            ctx.fillStyle = debris.scavenged ? 'rgba(10, 14, 21, 0.68)' : 'rgba(10, 14, 21, 0.86)';
            ctx.strokeStyle = debris.scavenged
                ? 'rgba(16, 185, 129, 0.35)'
                : isScavenging || isNear
                    ? 'rgba(34, 211, 238, 0.82)'
                    : 'rgba(245, 158, 11, 0.65)';
            ctx.lineWidth = 1;
            ctx.fillRect(-tw * 0.5, 22 * s, tw, 16);
            ctx.strokeRect(-tw * 0.5, 22 * s, tw, 16);

            ctx.fillStyle = debris.scavenged
                ? 'rgba(52, 211, 153, 0.8)'
                : isScavenging || isNear
                    ? '#22D3EE'
                    : '#FBBF24';
            ctx.textBaseline = 'middle';
            ctx.fillText(statusText, 0, 22 * s + 8);

            // Floating progress bar while scanning
            if (!debris.scavenged && (isScavenging || debris.progress > 0)) {
                const barW = 116;
                const barH = 7;
                const barY = -34 * s;
                const pct = Math.round(debris.progress * 100);
                ctx.fillStyle = 'rgba(9, 13, 20, 0.92)';
                ctx.strokeStyle = '#22D3EE';
                ctx.lineWidth = 1;
                ctx.fillRect(-barW * 0.5 - 6, barY - 17, barW + 12, 30);
                ctx.strokeRect(-barW * 0.5 - 6, barY - 17, barW + 12, 30);

                ctx.font = '600 9px "IBM Plex Mono", monospace';
                ctx.fillStyle = '#22D3EE';
                ctx.fillText(`SCANNING · ${pct}%`, 0, barY - 8);

                ctx.fillStyle = '#1e293b';
                ctx.fillRect(-barW * 0.5, barY, barW, barH);
                ctx.fillStyle = '#22D3EE';
                ctx.fillRect(-barW * 0.5, barY, barW * debris.progress, barH);
            }
        }

        ctx.restore();
    }

    function drawDebrisFields(ctx, timeSec, shadow) {
        const list = GameState.prologue.debrisFields || [];
        for (let i = 0; i < list.length; i++) {
            drawSingleDebrisField(ctx, list[i], timeSec, shadow);
        }
    }

    function drawAstronautAndEffects(ctx, timeSec, shadow) {
        const p = GameState.prologue;
        const astro = p.astronaut;
        const s = view.scale;
        const theme = getTheme();

        // 1. Regolith Bootprints
        for (let i = 0; i < p.footprints.length; i++) {
            const fp = p.footprints[i];
            const sp = worldToScreen(fp.x, fp.y);
            const alpha = Math.max(0, (1 - fp.age / 26) * 0.46);
            ctx.save();
            ctx.translate(sp.x, sp.y);
            ctx.rotate(fp.angle);
            ctx.fillStyle = `rgba(8, 8, 9, ${alpha})`;
            ctx.fillRect(-3 * s, -1.6 * s, 6 * s, 3.2 * s);
            ctx.restore();
        }

        // 2. Tap Destination Waypoint Line & Ripple
        if (astro.targetX !== null && astro.targetY !== null) {
            const aPos = worldToScreen(astro.x, astro.y);
            const tPos = worldToScreen(astro.targetX, astro.targetY);
            ctx.save();
            ctx.strokeStyle = 'rgba(34, 211, 238, 0.35)';
            ctx.lineWidth = 1.2;
            ctx.setLineDash([4, 5]);
            ctx.beginPath();
            ctx.moveTo(aPos.x, aPos.y);
            ctx.lineTo(tPos.x, tPos.y);
            ctx.stroke();
            ctx.setLineDash([]);

            ctx.strokeStyle = '#22D3EE';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.arc(tPos.x, tPos.y, 5, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        }

        for (let i = 0; i < tapRipples.length; i++) {
            const r = tapRipples[i];
            const sp = worldToScreen(r.x, r.y);
            const t = r.age / 0.65;
            ctx.save();
            ctx.strokeStyle = r.color;
            ctx.globalAlpha = (1 - t) * 0.7;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, (6 + t * 24) * s, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        }

        const aScreen = worldToScreen(astro.x, astro.y);

        // 3. Umbilical Recharge Tether Line when near Lander & topping off
        if (astro.isRecharging && (astro.suitPower < 99.5 || astro.suitO2 < 99.5)) {
            const lScreen = worldToScreen(0, 0);
            ctx.save();
            ctx.strokeStyle = 'rgba(34, 211, 238, 0.65)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([4, 4]);
            ctx.lineDashOffset = -timeSec * 28;
            ctx.beginPath();
            ctx.moveTo(lScreen.x, lScreen.y);
            ctx.lineTo(aScreen.x, aScreen.y);
            ctx.stroke();
            ctx.restore();
        }

        // 4. Repair / Scavenge Tool Diagnostic Beam when actively working
        if (p.activeRepairId) {
            const obj = p.objects.find((o) => o.id === p.activeRepairId);
            if (obj) {
                const oScreen = worldToScreen(obj.x, obj.y);
                ctx.save();
                ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)';
                ctx.lineWidth = 2;
                ctx.setLineDash([5, 3]);
                ctx.lineDashOffset = -timeSec * 45;
                ctx.beginPath();
                ctx.moveTo(aScreen.x, aScreen.y);
                ctx.lineTo(oScreen.x, oScreen.y);
                ctx.stroke();
                ctx.restore();
            }
        } else if (p.activeDebrisId) {
            const activeDebris = (p.debrisFields || []).find((d) => d.id === p.activeDebrisId);
            if (activeDebris) {
                const dScreen = worldToScreen(activeDebris.x, activeDebris.y);
            ctx.save();
            ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)';
            ctx.lineWidth = 2;
            ctx.setLineDash([5, 3]);
            ctx.lineDashOffset = -timeSec * 45;
            ctx.beginPath();
            ctx.moveTo(aScreen.x, aScreen.y);
            ctx.lineTo(dScreen.x, dScreen.y);
            ctx.stroke();
            ctx.restore();
        }}

        // 5. Player Astronaut Sprite (Top-Down Apollo/Hard Sci-Fi EVA Suit)
        ctx.save();
        ctx.translate(aScreen.x, aScreen.y);

        // Harsh cast vacuum shadow
        ctx.fillStyle = `rgba(4, 4, 5, ${theme.shadowAlpha * 0.58})`;
        ctx.beginPath();
        ctx.ellipse(
            shadow.x * 10 * s,
            shadow.y * 10 * s,
            13 * s,
            7.5 * s,
            shadow.angle,
            0,
            Math.PI * 2
        );
        ctx.fill();

        // Tight boot contact AO shadow
        ctx.fillStyle = 'rgba(4, 4, 5, 0.52)';
        ctx.beginPath();
        ctx.arc(0, 0, 8.5 * s, 0, Math.PI * 2);
        ctx.fill();

        ctx.rotate(astro.facing);
        const stride =
            astro.targetX !== null ? Math.sin(astro.walkCycle) * 3.5 * s : 0;

        // Boots / arms slight stride motion
        ctx.fillStyle = '#a8a296';
        ctx.beginPath();
        ctx.arc(stride, -8 * s, 3.2 * s, 0, Math.PI * 2);
        ctx.arc(-stride, 8 * s, 3.2 * s, 0, Math.PI * 2);
        ctx.fill();

        // PLSS Life-Support Backpack (behind helmet)
        ctx.fillStyle = '#dcd7cd';
        ctx.strokeStyle = '#57534e';
        ctx.lineWidth = 1.1 * s;
        ctx.fillRect(-11 * s, -7.5 * s, 8 * s, 15 * s);
        ctx.strokeRect(-11 * s, -7.5 * s, 8 * s, 15 * s);

        // Shoulders / EVA Torso
        ctx.fillStyle = '#eae6de';
        ctx.beginPath();
        ctx.ellipse(-1 * s, 0, 7 * s, 10.5 * s, 0, 0, Math.PI * 2);
        ctx.fill();

        // Helmet Shell
        ctx.fillStyle = '#faf8f5';
        ctx.strokeStyle = '#78716c';
        ctx.lineWidth = 1.2 * s;
        ctx.beginPath();
        ctx.arc(2.5 * s, 0, 7.2 * s, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Gold-Reflective EVA Visor
        ctx.fillStyle = '#d97706';
        ctx.beginPath();
        ctx.arc(5.2 * s, 0, 4.6 * s, -Math.PI * 0.45, Math.PI * 0.45);
        ctx.fill();

        // Subtle cyan visor specular glint
        ctx.fillStyle = '#22D3EE';
        ctx.beginPath();
        ctx.arc(7.4 * s, -1.6 * s, 1.3 * s, 0, Math.PI * 2);
        ctx.fill();

        // Carried Salvaged Transceiver Module visual indicator
        const commsObj = p.objects.find((o) => o.id === 'comms-dish');
        const carryingTransceiver =
            GameState.phase === 'PROLOGUE' && p.hasTransceiver && commsObj && !commsObj.repaired;
        if (carryingTransceiver) {
            ctx.fillStyle = '#0f172a';
            ctx.strokeStyle = '#22D3EE';
            ctx.lineWidth = 1.2 * s;
            ctx.fillRect(6 * s, 5 * s, 8 * s, 6.5 * s);
            ctx.strokeRect(6 * s, 5 * s, 8 * s, 6.5 * s);
            ctx.fillStyle = '#22D3EE';
            ctx.beginPath();
            ctx.arc(10 * s, 8.2 * s, 1.8 * s, 0, Math.PI * 2);
            ctx.fill();
        }

        ctx.restore();

        if (carryingTransceiver) {
            ctx.save();
            ctx.font = '600 9px "IBM Plex Mono", monospace';
            ctx.textAlign = 'center';
            ctx.fillStyle = '#22D3EE';
            ctx.fillText('TRANSCEIVER CARRIED', aScreen.x, aScreen.y - 18 * s);
            ctx.restore();
        }

        // 6. Repair Sparks
        for (let i = 0; i < p.sparks.length; i++) {
            const sp = p.sparks[i];
            const sc = worldToScreen(sp.x, sp.y);
            ctx.fillStyle = sp.color;
            ctx.globalAlpha = Math.max(0, sp.life * 2.4);
            ctx.fillRect(sc.x - 1.5, sc.y - 1.5, 3, 3);
        }
        ctx.globalAlpha = 1;
    }

    function render(ctx, width, height, dpr, timeSec, options) {
        const opts = options || {};
        if (view.width !== width || view.height !== height || view.dpr !== dpr) {
            computeView(width, height, dpr);
        }

        const site = GameState.committedSite || LANDING_ZONES[0];
        ensureTerrainData(getTheme());
        const ground = opts.groundLighting;
        const lighting = {
            site,
            mode: BaseBuilderEngine.getLightingMode(),
            solarHours: ground?.solarHours ?? (12 + Math.max(0, GameState.metSeconds) / 3600),
        };
        const glGroundDrawn = drawRegolithGround(ctx, width, height, dpr, lighting, ground);
        const shadow = getSunShadowVector(glGroundDrawn
            ? lighting
            : { ...lighting, mode: REGOLITH_LIGHT_MODES.FLAT });
        if (glGroundDrawn) {
            drawRegolithBoulders(ctx, shadow);
            drawExhaustHaze(ctx);
        } else {
            if (terrainDirty) bakeTerrainCanvas();
            ctx.drawImage(terrainCanvas, 0, 0, width, height);
            if (!opts.drawGroundOverlay) {
                const darkness = (1 - getTwilightFactor(lighting)) * 0.56;
                if (darkness > 0.001) {
                    ctx.fillStyle = `rgba(4, 4, 5, ${darkness})`;
                    ctx.fillRect(0, 0, width, height);
                }
            }
        }
        if (opts.drawGroundOverlay) opts.drawGroundOverlay(ctx, width, height, glGroundDrawn);

        // Draw Lunar Lander in center
        drawLunarLander(ctx, timeSec, shadow);

        // Draw Debris Field (Salvageable Transceiver node)
        drawDebrisFields(ctx, timeSec, shadow);

        // Draw 3 Precursor Fleet Objects
        const objs = GameState.prologue.objects;
        for (let i = 0; i < objs.length; i++) {
            drawPrecursorObject(ctx, objs[i], timeSec, shadow);
        }

        // Draw Player Astronaut (kept visible & moveable in PROLOGUE and HUNKER_DOWN)
        if (!opts.hideAstronaut) {
            drawAstronautAndEffects(ctx, timeSec, shadow);
        }
    }

    return {
        computeView,
        worldToScreen,
        screenToWorld,
        clampWalkWorld,
        pushRipple,
        tickAmbientEffects,
        stepAstronautMovement,
        getScale() {
            return view.scale;
        },
        getCraters() {
            ensureTerrainData(getTheme());
            return cachedCraters;
        },
        findValidSpawn,
        resetForSite,
        invalidateTerrain() {
            terrainDirty = true;
            tapRipples.length = 0;
        },
        handleTap,
        handleHover,
        commandGoToObject,
        commandGoToDebris,
        update,
        render,
        findDebrisAtWorld,
        stepActiveDebrisSalvage,
        spawnAdditionalDebrisFields,
        syncLegacyDebrisFlags,
    };
})();