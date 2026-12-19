import {
    LANDING_ZONES,
    CARGO_CATALOG,
    BUILD_CATALOG,
    WEARABLE_STRUCT_TYPES,
    COLONY_SITE_PROFILES,
    HUNKER_SITE_PROFILES,
    MILESTONE_DEFS,
    MTV_CONFIG,
} from '../data/config.js';
import { HAZARD_TUNING, randomHazardInterval } from '../data/hazardTuning.js';
import { ROVER_TUNING, normalizeDockedRoverState } from '../data/roverTuning.js';
import { createRegolithTerrainGL } from '../render/regolithTerrainGL.js';
import {
    REGOLITH_LIGHT_MODES,
    getSunDirection,
    getSunAmbient,
    getSunShadowVector,
} from '../render/regolithSun.js';

import { getUnlockedMemos } from '../data/memos.js';

import {
    WORLD_SIZE,
    WORLD_CENTER,
    MAX_PERIMETER_TIER,
    clampPerimeterTier,
    getActiveBounds,
    getTileUnlockTier,
    isTileInBounds,
    isFootprintInBounds,
} from '../sim/mapBounds.js';

import {
    generateWorldCraters,
    getCraterBlockingTile,
    isTileBlockedByCrater,
    isFootprintBlockedByCrater,
    isTileInCraterRimAnnulus,
    isVertexInCraterRimAnnulus,
    ensureCraterNames,
} from '../sim/craters.js';

import {
    rebuildLogisticsGraph,
    findRoverPath,
    getRoverPathLayoutKey,
    isInCoreUmbilical,
} from '../sim/logisticsGraph.js';
import {
    WATER_BALANCE,
    getFootprintSize,
    getOccupiedTiles,
    getFootprintCenterPx,
    getStructureCoveringTile,
    isPodTileReserved,
    checkFootprintClear,
    getAnomaliesAtTile,
    discoverAnomaliesAtTile,
    getAnomalyNearFootprint,
    addCappedResource,
    ensureV2Resources,
} from '../sim/storage.js';

import {
    HAUL_CONFIG,
    needsPhysicalHaulage,
    ensureStructHopper,
    getHopperCap,
    getHopperTotal,
    getHopperFillRatio,
    getHaulableHopperTotal,
    getCargoRoverCapacity,
    getCargoTotal,
    getPrimaryCargoResource,
    tickRemoteHoppers,
    findNearestDropoff,
    findBestHaulJob,
    pickRoadDockTile,
    loadFromHopper,
    unloadCargoToColony,
} from '../sim/haulage.js';

import {
    TIER_TARGETS,
    CRATER_GRADE_CONFIG,
    getEarnedPerimeterTier,
    evaluateTierLogistics,
    getCraterGradeStatus,
} from '../sim/progression.js';

import { AudioFX } from '../audio/audio.js';
import { MissionArchive } from '../sim/archive.js';
import { GameState } from '../sim/state.js';
import { ActiveSave } from '../sim/save.js';

/* ===================================================================
5C. PHASE 4 ENGINE: TACTICAL GRID BASE BUILDER & COLONY SIM
=================================================================== */
export const BaseBuilderEngine = (function createBaseBuilderEngine() {
    let viewW = window.innerWidth;
    let viewH = window.innerHeight;
    let viewDpr = Math.min(window.devicePixelRatio || 1, 2);

    const TILE_SIZE = 56;
    const TERRAIN_PAD = 280;
    const COL_LETTERS = [
        'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O',
        'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', 'AA', 'AB', 'AC', 'AD',
    ];

    function colLabel(c) {
        if (COL_LETTERS && COL_LETTERS[c]) return COL_LETTERS[c];
        let n = c;
        let label = '';
        do {
            label = String.fromCharCode(65 + (n % 26)) + label;
            n = Math.floor(n / 26) - 1;
        } while (n >= 0);
        return label;
    }

    let terrainCanvas = null;
    let terrainKey = '';
    let regolithGL = null;
    let regolithGLAttempted = false;
    let regolithGLBakedSignature = '';
    let lightingMode = REGOLITH_LIGHT_MODES.SWEEPING;
    let fogPattern = null;
    let nextStructId = 1;
    let roverPathLayouts = new WeakMap();
    let logisticsGraph = {
        roadStates: new Map(),
        structStates: new Map(),
        stats: {
            totalRoads: 0,
            connectedRoads: 0,
            nominalRoads: 0,
            warningRoads: 0,
            deadRoads: 0,
            lowVoltageCount: 0,
        },
    };
    let lastLogisticsSig = '';

    function syncLogisticsGraph(force = false) {
        const b = GameState.builder;
        if (!b || !b.initialized) return logisticsGraph;

        const solarOn = !b.isNight && (typeof b.solarFactor === 'number' ? b.solarFactor : 1) > 0.05 ? 1 : 0;
        const battOn = b.resources && (b.resources.powerStoredKwh || 0) > 0.5 ? 1 : 0;
        const flareOn = b.solarFlare && b.solarFlare.state === 'ACTIVE' ? 1 : 0;
        const roadSig = Array.isArray(b.roads) ? b.roads.join(';') : '';
        const structSig = Array.isArray(b.structures)
            ? b.structures
                .map((s) => `${s.id}:${s.type}:${s.col},${s.row}:${s.surgeDamaged ? 1 : 0}${s.understaffed ? 1 : 0}`)
                .join('|')
            : '';
        const sig = `${b.landerCol},${b.landerRow}|${solarOn}${battOn}${flareOn}|${roadSig}|${structSig}`;

        if (!force && sig === lastLogisticsSig) {
            return logisticsGraph;
        }
        lastLogisticsSig = sig;
        logisticsGraph = rebuildLogisticsGraph(b, BUILD_CATALOG);

        // Stamp live voltage/connectivity flags onto each structure for budgets, rendering & inspector
        b.structures.forEach((s) => {
            const st = logisticsGraph.structStates.get(s.id);
            if (!st) return;
            s.inCoreUmbilical = st.inCoreUmbilical;
            s.connectedToHub = st.connectedToHub;
            s.bestVoltage = st.bestVoltage;
            s.lowVoltage = st.lowVoltage;
            s.powerSource = st.source;
            s.powerReason = st.reason;
            s.repeaterOnline = st.repeaterOnline;
        });

        if (b.resources) {
            b.resources.lowVoltageCount = logisticsGraph.stats.lowVoltageCount;
        }
        return logisticsGraph;
    }

    const WRECKAGE_REWARDS = [
        {
            label: '+2 Spare Bot Parts',
            apply(b) {
                b.inventory.botParts += 2;
            },
        },
        {
            label: 'Solar Array Blueprint (+1 Solar Kit & +15 t Regolith)',
            apply(b) {
                b.inventory.solarKits += 1;
                b.resources.regolith += 15;
            },
        },
        {
            label: 'Battery Vault Salvage (+1 Battery Kit & +1 Bot Part)',
            apply(b) {
                b.inventory.batteryKits += 1;
                b.inventory.botParts += 1;
            },
        },
        {
            label: 'Electrolysis Blueprint (+1 O2 Scrubber Kit)',
            apply(b) {
                b.inventory.scrubberKits += 1;
            },
        },
        {
            label: 'Bio-Dome Blueprint (+1 Hydroponic Dome Kit)',
            apply(b) {
                b.inventory.hydroponicsKits += 1;
            },
        },
        {
            label: 'Precursor Alloy Cache (+30 t Regolith & +1 Bot Part)',
            apply(b) {
                b.resources.regolith += 30;
                b.inventory.botParts += 1;
            },
        },
    ];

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

    function getProfile() {
        const siteId =
            GameState.builder.siteId ||
            (GameState.committedSite && GameState.committedSite.id) ||
            'south-pole-rim';
        return COLONY_SITE_PROFILES[siteId] || COLONY_SITE_PROFILES['south-pole-rim'];
    }

    function getViewportCenter() {
        const hudTop = 52;
        const buildBarBottom = 114;
        return {
            x: viewW * 0.5,
            y: hudTop + Math.max(120, viewH - hudTop - buildBarBottom) * 0.5,
        };
    }

    function tileCenter(col, row) {
        return {
            x: (col + 0.5) * TILE_SIZE,
            y: (row + 0.5) * TILE_SIZE,
        };
    }

    function getLanderStructure() {
        const b = GameState.builder;
        return (
            (Array.isArray(b.structures) && b.structures.find((s) => s && s.type === 'lander')) || {
                id: 'lm-lander',
                type: 'lander',
                col: b.landerCol,
                row: b.landerRow,
                w: 2,
                h: 2,
            }
        );
    }

    function isLanderTile(col, row) {
        const lander = getLanderStructure();
        const { w, h } = getFootprintSize(lander, BUILD_CATALOG);
        return (
            col >= lander.col &&
            col < lander.col + w &&
            row >= lander.row &&
            row < lander.row + h
        );
    }

    function getLanderFootprintDistance(col, row) {
        const lander = getLanderStructure();
        const { w, h } = getFootprintSize(lander, BUILD_CATALOG);
        const dx = Math.max(lander.col - col, 0, col - (lander.col + w - 1));
        const dy = Math.max(lander.row - row, 0, row - (lander.row + h - 1));
        return Math.max(dx, dy);
    }

    function getLanderCenter() {
        const lander = getLanderStructure();
        const { w, h } = getFootprintSize(lander, BUILD_CATALOG);
        return getFootprintCenterPx(lander.col, lander.row, w, h, TILE_SIZE);
    }

    function getStructureCenterTile(struct) {
        const { w, h } = getFootprintSize(struct, BUILD_CATALOG);
        return {
            col: struct.col + Math.floor(w / 2),
            row: struct.row + Math.floor(h / 2),
        };
    }

    function getLanderDockTile(fromCol, fromRow) {
        const b = GameState.builder;
        return pickRoadDockTile(
            getLanderStructure(),
            fromCol,
            fromRow,
            new Set(Array.isArray(b.roads) ? b.roads : []),
            BUILD_CATALOG
        );
    }

    function getEffectiveZoom() {
        const b = GameState.builder;
        const t = Math.max(0, Math.min(1, b.zoomAnim));
        const eased = 1 - Math.pow(1 - t, 3);
        const introMult = 1 + (1 - eased) * 0.72;
        return b.camera.zoom * introMult;
    }

    function clampCameraPan() {
        const b = GameState.builder;
        const bounds = getActiveBounds(b.activeTier || 1);
        const halfSpan = (bounds.size * 0.5 + 3) * TILE_SIZE;
        b.camera.panX = Math.max(-halfSpan, Math.min(halfSpan, b.camera.panX));
        b.camera.panY = Math.max(-halfSpan, Math.min(halfSpan, b.camera.panY));
    }

    function screenToWorld(sx, sy) {
        const b = GameState.builder;
        const scale = getEffectiveZoom();
        const vc = getViewportCenter();
        const hub = getLanderCenter();
        const camX = hub.x + b.camera.panX;
        const camY = hub.y + b.camera.panY;
        return {
            x: (sx - vc.x) / scale + camX,
            y: (sy - vc.y) / scale + camY,
        };
    }

    function screenToTile(sx, sy) {
        const b = GameState.builder;
        const wp = screenToWorld(sx, sy);
        const col = Math.floor(wp.x / TILE_SIZE);
        const row = Math.floor(wp.y / TILE_SIZE);
        if (col < 0 || col >= b.cols || row < 0 || row >= b.rows) return null;
        return { col, row };
    }

    function panBy(dxScreen, dyScreen) {
        const b = GameState.builder;
        const scale = getEffectiveZoom();
        b.camera.panX -= dxScreen / scale;
        b.camera.panY -= dyScreen / scale;
        clampCameraPan();
    }

    function zoomAt(factor, sx, sy, immediate) {
        const b = GameState.builder;
        const cam = b.camera;
        const vc = getViewportCenter();
        const hub = getLanderCenter();
        const anchorX = typeof sx === 'number' ? sx : vc.x;
        const anchorY = typeof sy === 'number' ? sy : vc.y;

        const oldScale = getEffectiveZoom();
        const worldBeforeX = (anchorX - vc.x) / oldScale + (hub.x + cam.panX);
        const worldBeforeY = (anchorY - vc.y) / oldScale + (hub.y + cam.panY);

        const nextZoom = Math.max(cam.minZoom, Math.min(cam.maxZoom, cam.targetZoom * factor));
        cam.targetZoom = nextZoom;
        if (immediate) {
            cam.zoom = nextZoom;
        } else {
            cam.zoom = cam.zoom + (nextZoom - cam.zoom) * 0.42;
        }

        const newScale = getEffectiveZoom();
        const nextCamX = worldBeforeX - (anchorX - vc.x) / newScale;
        const nextCamY = worldBeforeY - (anchorY - vc.y) / newScale;
        cam.panX = nextCamX - hub.x;
        cam.panY = nextCamY - hub.y;
        clampCameraPan();
    }

    function zoomByStep(dir) {
        const vc = getViewportCenter();
        zoomAt(dir > 0 ? 1.24 : 1 / 1.24, vc.x, vc.y, false);
        AudioFX.playStepTap();
    }

    function centerOnHub() {
        const b = GameState.builder;
        b.camera.panX = 0;
        b.camera.panY = 0;
        b.camera.targetZoom = 1.0;
        AudioFX.playStepTap();
    }

    function fitSector() {
        const b = GameState.builder;
        const bounds = getActiveBounds(b.activeTier || 1);
        const hudTop = 64;
        const buildBarBottom = 132;
        const availW = Math.max(280, viewW - 84);
        const availH = Math.max(220, viewH - hudTop - buildBarBottom);
        const gridPx = bounds.size * TILE_SIZE + 64;
        const fitZ = Math.max(
            b.camera.minZoom,
            Math.min(1.0, Math.min(availW / gridPx, availH / gridPx))
        );
        b.camera.panX = 0;
        b.camera.panY = 0;
        b.camera.targetZoom = fitZ;
        AudioFX.playStepTap();
    }

    function getZoomPercent() {
        return Math.round(GameState.builder.camera.zoom * 100);
    }

    function computeView(w, h, dpr) {
        viewW = w;
        viewH = h;
        viewDpr = dpr;
        buildTerrainCache();
        ensureFogPattern();
        ensureRegolithBaked(ensureRegolithGL());
    }

    function ensureFogPattern() {
        if (fogPattern) return;
        const patCanvas = document.createElement('canvas');
        patCanvas.width = 16;
        patCanvas.height = 16;
        const pctx = patCanvas.getContext('2d');
        pctx.fillStyle = 'rgba(6, 10, 17, 0.89)';
        pctx.fillRect(0, 0, 16, 16);
        pctx.strokeStyle = 'rgba(34, 211, 238, 0.065)';
        pctx.lineWidth = 1;
        pctx.beginPath();
        pctx.moveTo(-2, 16);
        pctx.lineTo(16, -2);
        pctx.moveTo(6, 18);
        pctx.lineTo(18, 6);
        pctx.stroke();
        fogPattern = pctx.createPattern(patCanvas, 'repeat');
    }

    function getSiteTheme() {
        const b = GameState.builder;
        const siteId =
            (b && b.siteId) ||
            (GameState.committedSite && GameState.committedSite.id) ||
            'south-pole-rim';
        const zone = LANDING_ZONES.find((z) => z.id === siteId) || LANDING_ZONES[0];
        return (
            (zone && zone.surfaceTheme) || {
                sunVec: { x: 0.72, y: 0.45 },
                shadowAlpha: 0.78,
                baseTint: '#2a2926',
            }
        );
    }

    function loadLightingMode() {
        try {
            const stored = window.localStorage?.getItem('regolith-p8b-lighting-mode');
            if (stored === REGOLITH_LIGHT_MODES.FIXED || stored === REGOLITH_LIGHT_MODES.FLAT) {
                lightingMode = stored;
            } else {
                lightingMode = REGOLITH_LIGHT_MODES.SWEEPING;
            }
        } catch {
            lightingMode = REGOLITH_LIGHT_MODES.SWEEPING;
        }
    }

    loadLightingMode();

    function getLightingMode() {
        return lightingMode;
    }

    function setLightingMode(mode) {
        if (
            mode !== REGOLITH_LIGHT_MODES.SWEEPING &&
            mode !== REGOLITH_LIGHT_MODES.FIXED &&
            mode !== REGOLITH_LIGHT_MODES.FLAT
        ) {
            return lightingMode;
        }
        lightingMode = mode;
        try {
            window.localStorage?.setItem('regolith-p8b-lighting-mode', lightingMode);
        } catch {
            // Visual preference storage is optional.
        }
        return lightingMode;
    }

    function cycleLightingMode() {
        const next = lightingMode === REGOLITH_LIGHT_MODES.SWEEPING
            ? REGOLITH_LIGHT_MODES.FIXED
            : lightingMode === REGOLITH_LIGHT_MODES.FIXED
                ? REGOLITH_LIGHT_MODES.FLAT
                : REGOLITH_LIGHT_MODES.SWEEPING;
        return setLightingMode(next);
    }

    function ensureRegolithGL() {
        if (!regolithGLAttempted) {
            regolithGLAttempted = true;
            regolithGL = createRegolithTerrainGL();
        }
        return regolithGL;
    }

    function getLightingSite() {
        const b = GameState.builder;
        const siteId =
            b.siteId ||
            (GameState.committedSite && GameState.committedSite.id) ||
            'south-pole-rim';
        const zone = LANDING_ZONES.find((zoneEntry) => zoneEntry.id === siteId) || LANDING_ZONES[0];
        return zone;
    }

    function collectLocalLights(worldLeft, worldRight, worldTop, worldBottom) {
        const b = GameState.builder;
        const lights = [];
        const hub = getLanderCenter();
        lights.push({
            x: hub.x,
            y: hub.y,
            z: 22,
            dx: 0,
            dy: 0,
            dz: 0,
            r: 0.72,
            g: 0.36,
            b: 0.14,
            radius: 210,
        });

        const candidates = [];
        function addLight(x, y, color, radius) {
            if (x + radius < worldLeft || x - radius > worldRight ||
                y + radius < worldTop || y - radius > worldBottom) return;
            candidates.push({ x, y, z: 24, ...color, radius });
        }
        const amber = { r: 0.72, g: 0.34, b: 0.12 };
        const cyan = { r: 0.08, g: 0.34, b: 0.42 };
        for (const pod of b.supplyPods || []) {
            if (pod.status === 'IN_TRANSIT_CARGO' || pod.status === 'COLLECTED') continue;
            const pos = tileCenter(pod.col, pod.row);
            addLight(pos.x, pos.y, amber, 145);
        }
        for (const structure of b.structures || []) {
            if (structure.id === 'lm-pod' && b.resupply?.state === 'IN_TRANSIT') {
                const pos = tileCenter(structure.col, structure.row);
                addLight(pos.x, pos.y, amber, 145);
            } else if (['landing_beacon', 'comms_relay', 'scrubber', 'sinterer'].includes(structure.type) &&
                !structure.surgeDamaged && !structure.understaffed && !structure.lowVoltage) {
                const { w, h } = getFootprintSize(structure, BUILD_CATALOG);
                const pos = getFootprintCenterPx(structure.col, structure.row, w, h, TILE_SIZE);
                addLight(pos.x, pos.y, structure.type === 'landing_beacon' ? amber : cyan, 130);
            }
        }
        for (const anomaly of b.anomalies || []) {
            if (anomaly.type === 'ice' && anomaly.discovered) {
                addLight(anomaly.vx * TILE_SIZE, anomaly.vy * TILE_SIZE, cyan, 110);
            }
        }

        const rovers = [];
        if (b.surveyBot && b.surveyBot.state !== 'FAULT') rovers.push(b.surveyBot);
        if (Array.isArray(b.cargoRovers) && b.cargoRovers.length) rovers.push(...b.cargoRovers);
        else if (b.cargoRover?.unlocked) rovers.push(b.cargoRover);
        rovers
            .filter((rover) => rover.state !== 'FAULT' && Number.isFinite(rover.x) && Number.isFinite(rover.y))
            .forEach((rover) => {
                if (rover.x + 118 < worldLeft || rover.x - 118 > worldRight ||
                    rover.y + 118 < worldTop || rover.y - 118 > worldBottom) return;
                candidates.push({
                    x: rover.x,
                    y: rover.y,
                    z: 12,
                    dx: Math.cos(rover.facing || 0),
                    dy: Math.sin(rover.facing || 0),
                    dz: 0.18,
                    r: 0.72,
                    g: 0.88,
                    b: 1.0,
                    radius: 118,
                });
            });
        const centerX = (worldLeft + worldRight) / 2;
        const centerY = (worldTop + worldBottom) / 2;
        candidates.sort((a, c) => Math.hypot(a.x - centerX, a.y - centerY)
            - Math.hypot(c.x - centerX, c.y - centerY));
        return lights.concat(candidates.slice(0, 7));
    }

    function ensureRegolithBaked(gl) {
        if (!gl) return false;
        const b = GameState.builder;
        if (!b.initialized) return false;
        const siteId =
            b.siteId ||
            (GameState.committedSite && GameState.committedSite.id) ||
            'south-pole-rim';
        const craterSig = (Array.isArray(b.craters) ? b.craters : [])
            .map((crater) => `${crater.id || ''}:${crater.cx}:${crater.cy}:${crater.radius}:${crater.graded ? 1 : 0}`)
            .join('|');
        const roadSig = (Array.isArray(b.roads) ? b.roads : []).join('|');
        const pads = (Array.isArray(b.structures) ? b.structures : [])
            .filter((structure) => structure.type === 'landing_pad')
            .map((structure) => {
                const size = getFootprintSize(structure, BUILD_CATALOG);
                return { col: structure.col, row: structure.row, w: size.w, h: size.h };
            });
        const padSig = pads.map((pad) => `${pad.col}:${pad.row}:${pad.w}:${pad.h}`).join('|');
        const bounds = getActiveBounds(b.activeTier || 1);
        const signature = `${siteId}:${b.cols}:${b.rows}:${bounds.size}:${craterSig}:${roadSig}:${padSig}`;
        if (signature === regolithGLBakedSignature) return gl.isReady?.() !== false;

        const worldWidth = b.cols * TILE_SIZE + TERRAIN_PAD * 2;
        const worldHeight = b.rows * TILE_SIZE + TERRAIN_PAD * 2;
        const ok = gl.bake({
            siteId,
            worldWidth,
            worldHeight,
            padX: TERRAIN_PAD,
            padY: TERRAIN_PAD,
            tileSize: TILE_SIZE,
            bounds,
            craters: Array.isArray(b.craters) ? b.craters : [],
            roads: Array.isArray(b.roads) ? b.roads : [],
            pads,
        });
        if (ok) regolithGLBakedSignature = signature;
        return ok;
    }

    function buildTerrainCache() {
        const b = GameState.builder;
        const siteId =
            b.siteId || (GameState.committedSite && GameState.committedSite.id) || 'south-pole-rim';
        const totalW = b.cols * TILE_SIZE + TERRAIN_PAD * 2;
        const totalH = b.rows * TILE_SIZE + TERRAIN_PAD * 2;
        const craterSig = Array.isArray(b.craters)
            ? `${b.craters.length}:${b.craters.filter((c) => c.graded).length}`
            : '0:0';
        const key = `${totalW}x${totalH}:${siteId}:${craterSig}`;
        if (terrainKey === key && terrainCanvas) return;
        terrainKey = key;

        terrainCanvas = document.createElement('canvas');
        terrainCanvas.width = totalW;
        terrainCanvas.height = totalH;
        const tctx = terrainCanvas.getContext('2d');

        const theme = getSiteTheme();
        const sun = theme.sunVec || { x: 0.72, y: 0.45 };
        const shadowAlpha = typeof theme.shadowAlpha === 'number' ? theme.shadowAlpha : 0.78;
        const shadowAngle = Math.atan2(sun.y, sun.x);
        const litAngle = shadowAngle + Math.PI;

        const cxMid = totalW * 0.5;
        const cyMid = totalH * 0.5;
        const bgGrad = tctx.createRadialGradient(
            cxMid - sun.x * totalW * 0.16,
            cyMid - sun.y * totalH * 0.16,
            90,
            cxMid,
            cyMid,
            totalW * 0.68
        );
        if (siteId === 'mid-latitudes-mare') {
            bgGrad.addColorStop(0, '#363430');
            bgGrad.addColorStop(0.55, '#23221f');
            bgGrad.addColorStop(1, '#131211');
        } else if (siteId === 'far-side-basin') {
            bgGrad.addColorStop(0, '#484540');
            bgGrad.addColorStop(0.55, '#312f2b');
            bgGrad.addColorStop(1, '#181715');
        } else {
            bgGrad.addColorStop(0, '#413e39');
            bgGrad.addColorStop(0.55, '#2b2926');
            bgGrad.addColorStop(1, '#161514');
        }
        tctx.fillStyle = bgGrad;
        tctx.fillRect(0, 0, totalW, totalH);

        const seedMap = {
            'south-pole-rim': 410991,
            'mid-latitudes-mare': 882113,
            'far-side-basin': 619047,
        };
        const rand = mulberry32(seedMap[siteId] || 410991);

        // Broad highland & basaltic regolith albedo mottling
        for (let i = 0; i < 220; i++) {
            const mx = rand() * totalW;
            const my = rand() * totalH;
            const mr = 32 + rand() * 96;
            const bright = rand() > 0.48;
            const mGrad = tctx.createRadialGradient(mx, my, mr * 0.12, mx, my, mr);
            if (bright) {
                mGrad.addColorStop(0, `rgba(218, 213, 204, ${(0.024 + rand() * 0.04).toFixed(3)})`);
                mGrad.addColorStop(1, 'rgba(218, 213, 204, 0)');
            } else {
                mGrad.addColorStop(0, `rgba(10, 10, 11, ${(0.035 + rand() * 0.055).toFixed(3)})`);
                mGrad.addColorStop(1, 'rgba(10, 10, 11, 0)');
            }
            tctx.fillStyle = mGrad;
            tctx.beginPath();
            tctx.arc(mx, my, mr, 0, Math.PI * 2);
            tctx.fill();
        }

        // Fine Apollo regolith pebbles & micro-pits across world canvas
        for (let i = 0; i < 2600; i++) {
            const x = rand() * totalW;
            const y = rand() * totalH;
            const sz = 0.7 + rand() * 1.6;
            const light = rand() > 0.48;
            tctx.fillStyle = light
                ? `rgba(224, 219, 210, ${(0.035 + rand() * 0.065).toFixed(3)})`
                : `rgba(8, 8, 9, ${(0.08 + rand() * 0.13).toFixed(3)})`;
            tctx.fillRect(x, y, sz, sz);
        }

        // Subtle ambient micro-pockmarks (purely decorative; kept small so they never read as blocking craters)
        const microCount = siteId === 'mid-latitudes-mare' ? 65 : 95;
        for (let i = 0; i < microCount; i++) {
            const cx = rand() * totalW;
            const cy = rand() * totalH;
            const cr = 4 + Math.pow(rand(), 1.8) * 11;

            tctx.fillStyle = `rgba(6, 6, 7, ${(shadowAlpha * 0.28).toFixed(3)})`;
            tctx.beginPath();
            tctx.arc(cx, cy, cr, 0, Math.PI * 2);
            tctx.fill();

            tctx.strokeStyle = 'rgba(224, 219, 210, 0.1)';
            tctx.lineWidth = 0.9;
            tctx.beginPath();
            tctx.arc(cx, cy, cr * 1.03, litAngle - 1.0, litAngle + 1.0);
            tctx.stroke();
        }

        // Single-source-of-truth immutable world craters (multi-tile bowls + unstable rim buffers)
        const craters = Array.isArray(b.craters) ? b.craters : [];
        ensureCraterNames(craters, siteId);
        for (let i = 0; i < craters.length; i++) {
            const c = craters[i];
            const cx = TERRAIN_PAD + c.cx * TILE_SIZE;
            const cy = TERRAIN_PAD + c.cy * TILE_SIZE;
            const cr = c.radius * TILE_SIZE;
            const blockR = (c.radius + (c.rimBuffer ?? 0.65)) * TILE_SIZE;

            if (c.graded) {
                // Bulldozed / Heavy-Graded flat regolith apron (Tier 4+)
                const gGrad = tctx.createRadialGradient(cx, cy, cr * 0.1, cx, cy, blockR);
                gGrad.addColorStop(0, 'rgba(130, 124, 114, 0.28)');
                gGrad.addColorStop(0.75, 'rgba(105, 100, 92, 0.16)');
                gGrad.addColorStop(1, 'rgba(105, 100, 92, 0)');
                tctx.fillStyle = gGrad;
                tctx.beginPath();
                tctx.arc(cx, cy, blockR, 0, Math.PI * 2);
                tctx.fill();

                tctx.strokeStyle = 'rgba(168, 162, 150, 0.22)';
                tctx.lineWidth = 1.1;
                tctx.setLineDash([5, 5]);
                tctx.beginPath();
                tctx.arc(cx, cy, cr * 0.92, 0, Math.PI * 2);
                tctx.stroke();
                tctx.setLineDash([]);
                continue;
            }

            // Soft pale ejecta blanket extending over the unstable rim buffer
            const apron = tctx.createRadialGradient(cx, cy, cr * 0.88, cx, cy, blockR * 1.18);
            apron.addColorStop(0, 'rgba(220, 215, 206, 0.15)');
            apron.addColorStop(0.65, 'rgba(206, 201, 192, 0.07)');
            apron.addColorStop(1, 'rgba(206, 201, 192, 0)');
            tctx.fillStyle = apron;
            tctx.beginPath();
            tctx.arc(cx, cy, blockR * 1.18, 0, Math.PI * 2);
            tctx.fill();

            // Subtle dashed exclusion rim indicator so road planners can read the safe lip
            tctx.strokeStyle = 'rgba(245, 158, 11, 0.2)';
            tctx.lineWidth = 1.1;
            tctx.setLineDash([6, 6]);
            tctx.beginPath();
            tctx.arc(cx, cy, blockR, 0, Math.PI * 2);
            tctx.stroke();
            tctx.setLineDash([]);

            // Outer cast rim shadow aligned with sunVec
            tctx.strokeStyle = `rgba(5, 5, 6, ${(shadowAlpha * 0.65).toFixed(3)})`;
            tctx.lineWidth = Math.max(2.2, cr * 0.12);
            tctx.beginPath();
            tctx.arc(cx, cy, cr * 1.04, shadowAngle - 1.05, shadowAngle + 1.05);
            tctx.stroke();

            // Deep rocky crater bowl aligned with sunVec
            tctx.save();
            tctx.beginPath();
            tctx.arc(cx, cy, cr, 0, Math.PI * 2);
            tctx.clip();

            const lx = Math.cos(litAngle) * cr;
            const ly = Math.sin(litAngle) * cr;
            const cGrad = tctx.createLinearGradient(cx + lx, cy + ly, cx - lx, cy - ly);
            cGrad.addColorStop(0, `rgba(4, 4, 5, ${Math.min(0.96, shadowAlpha * 1.12).toFixed(3)})`);
            cGrad.addColorStop(0.55, 'rgba(18, 17, 15, 0.84)');
            cGrad.addColorStop(1, 'rgba(188, 183, 174, 0.34)');
            tctx.fillStyle = cGrad;
            tctx.fillRect(cx - cr, cy - cr, cr * 2, cr * 2);

            // Inner terraced shadow crescent
            tctx.strokeStyle = 'rgba(3, 3, 4, 0.78)';
            tctx.lineWidth = Math.max(2.2, cr * 0.08);
            tctx.beginPath();
            tctx.arc(cx, cy, cr - 2, litAngle - 1.0, litAngle + 1.0);
            tctx.stroke();
            tctx.restore();

            // Crisp sunlit crater rim crest highlight
            tctx.strokeStyle = 'rgba(232, 227, 218, 0.38)';
            tctx.lineWidth = 1.8;
            tctx.beginPath();
            tctx.arc(cx, cy, cr + 1.2, litAngle - 1.1, litAngle + 1.1);
            tctx.stroke();

            // Subtle cartographic crater label stamped into terrain (stays hidden under Fog of War)
            if (c.name) {
                tctx.save();
                tctx.font = c.isPrimary
                    ? '600 10px "IBM Plex Mono", monospace'
                    : '500 9px "IBM Plex Mono", monospace';
                tctx.textAlign = 'center';
                tctx.textBaseline = 'middle';
                tctx.fillStyle = c.isPrimary
                    ? 'rgba(226, 232, 240, 0.72)'
                    : 'rgba(148, 198, 214, 0.52)';
                tctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
                tctx.shadowBlur = 4;
                tctx.fillText(c.name.toUpperCase(), cx, cy);
                tctx.restore();
            }

        }

        // Small scattered angular basalt boulders on clear tiles
        for (let i = 0; i < 95; i++) {
            const c = Math.floor(rand() * b.cols);
            const r = Math.floor(rand() * b.rows);
            if (getLanderFootprintDistance(c, r) <= 2) continue;
            if (isCraterTile(c, r, true)) continue;
            const bx = TERRAIN_PAD + (c + 0.2 + rand() * 0.6) * TILE_SIZE;
            const by = TERRAIN_PAD + (r + 0.2 + rand() * 0.6) * TILE_SIZE;
            const bSize = 1.8 + rand() * 2.8;

            tctx.fillStyle = `rgba(5, 5, 6, ${(shadowAlpha * 0.85).toFixed(3)})`;
            tctx.beginPath();
            tctx.ellipse(
                bx + sun.x * bSize * 1.9,
                by + sun.y * bSize * 1.7,
                bSize * 2.0,
                bSize * 0.8,
                shadowAngle,
                0,
                Math.PI * 2
            );
            tctx.fill();

            tctx.fillStyle = '#78746d';
            tctx.beginPath();
            tctx.arc(bx, by, bSize, 0, Math.PI * 2);
            tctx.fill();
        }

        // Descent thruster radial blast scour & footpad compression rings around Lunar Lander Hub
        const hub = getLanderCenter();
        const hubX = TERRAIN_PAD + hub.x;
        const hubY = TERRAIN_PAD + hub.y;
        const blastR = TILE_SIZE * 1.35;
        const blastGrad = tctx.createRadialGradient(hubX, hubY, 8, hubX, hubY, blastR);
        blastGrad.addColorStop(0, 'rgba(10, 10, 11, 0.72)');
        blastGrad.addColorStop(0.5, 'rgba(20, 19, 18, 0.36)');
        blastGrad.addColorStop(0.82, 'rgba(205, 200, 190, 0.07)');
        blastGrad.addColorStop(1, 'rgba(20, 19, 18, 0)');
        tctx.fillStyle = blastGrad;
        tctx.beginPath();
        tctx.arc(hubX, hubY, blastR, 0, Math.PI * 2);
        tctx.fill();
    }

    function isCraterTile(col, row) {
        const b = GameState.builder;
        if (!b || col < 0 || col >= b.cols || row < 0 || row >= b.rows) return false;
        return isTileBlockedByCrater(col, row, b.craters);
    }

    function getCraterAt(col, row) {
        const b = GameState.builder;
        if (!b || col < 0 || col >= b.cols || row < 0 || row >= b.rows) return null;
        const siteId =
            b.siteId || (GameState.committedSite && GameState.committedSite.id) || 'south-pole-rim';
        ensureCraterNames(b.craters, siteId);
        return getCraterBlockingTile(col, row, b.craters);
    }


    function ensureTilesArray() {
        const b = GameState.builder;
        const total = b.cols * b.rows;
        if (!Array.isArray(b.tiles) || b.tiles.length !== total) {
            b.tiles = Array.from({ length: total }, () => ({ isPrepped: false }));
        }
        return b.tiles;
    }

    function isTilePrepped(col, row) {
        const b = GameState.builder;
        if (!b || col < 0 || col >= b.cols || row < 0 || row >= b.rows) return false;
        const tiles = ensureTilesArray();
        const cell = tiles[row * b.cols + col];
        return Boolean(cell && cell.isPrepped);
    }

    function setTilePrepped(col, row, val) {
        const b = GameState.builder;
        if (!b || col < 0 || col >= b.cols || row < 0 || row >= b.rows) return;
        const tiles = ensureTilesArray();
        const idx = row * b.cols + col;
        if (!tiles[idx]) tiles[idx] = { isPrepped: false };
        tiles[idx].isPrepped = Boolean(val);
    }

    function isFootprintPrepped(col, row, w, h) {
        for (let dy = 0; dy < h; dy++) {
            for (let dx = 0; dx < w; dx++) {
                if (!isTilePrepped(col + dx, row + dy)) return false;
            }
        }
        return true;
    }

    function setFootprintPrepped(col, row, w, h, val) {
        for (let dy = 0; dy < h; dy++) {
            for (let dx = 0; dx < w; dx++) setTilePrepped(col + dx, row + dy, val);
        }
    }

    function getSitePrepJobAt(col, row, w = 1, h = 1) {
        const b = GameState.builder;
        if (!Array.isArray(b.sitePrepJobs)) return null;
        return b.sitePrepJobs.find((job) => {
            const jobW = job.w || 2;
            const jobH = job.h || 2;
            return (
                col < job.col + jobW &&
                col + w > job.col &&
                row < job.row + jobH &&
                row + h > job.row
            );
        }) || null;
    }

    function getFootprintChebyshevDistance(col, row, w, h, otherCol, otherRow, otherW, otherH) {
        const dx = Math.max(otherCol - (col + w - 1), 0, col - (otherCol + otherW - 1));
        const dy = Math.max(otherRow - (row + h - 1), 0, row - (otherRow + otherH - 1));
        return Math.max(dx, dy);
    }

    function isTier2Unlocked() {
        const ms = ensureMilestonesObj();
        return Boolean(ms.commsRelayUnlocked || ms.completed.includes('tier2'));
    }

    function ensureMarsProgram() {
        const b = GameState.builder;
        if (!b.marsProgram || typeof b.marsProgram !== 'object') {
            b.marsProgram = {
                stage: 0,
                fuelLoaded: 0,
                fuelingActive: false,
                launching: false,
                launchAnim: 0,
                launched: false,
                launchedAtMet: 0,
            };
        }
        return b.marsProgram;
    }

    function isLaunchComplexSiteValid(col, row) {
        const b = GameState.builder;
        const fw = BUILD_CATALOG.launch_complex.w;
        const fh = BUILD_CATALOG.launch_complex.h;
        if (!isFootprintInBounds(col, row, fw, fh, b.activeTier || 1)) {
            return { ok: false, reason: 'FOOTPRINT OUT OF BOUNDS' };
        }
        const footprint = getOccupiedTiles(col, row, fw, fh);
        if (footprint.some(({ col: tileCol, row: tileRow }) => !isRevealed(tileCol, tileRow))) {
            return { ok: false, reason: 'SCAN SECTOR FIRST' };
        }
        if (
            isFootprintBlockedByCrater(col, row, fw, fh, b.craters) ||
            footprint.some(({ col: tileCol, row: tileRow }) =>
                getAnomaliesAtTile(tileCol, tileRow, b.anomalies).length > 0
            )
        ) {
            return { ok: false, reason: 'CRATER / OBSTRUCTED' };
        }
        let landerDist = Infinity;
        footprint.forEach(({ col: tileCol, row: tileRow }) => {
            landerDist = Math.min(landerDist, getLanderFootprintDistance(tileCol, tileRow));
        });
        if (landerDist < MTV_CONFIG.minLanderDist) {
            return {
                ok: false,
                reason: `BLAST ZONE: ${MTV_CONFIG.minLanderDist}+ TILES FROM HUB (${landerDist}/${MTV_CONFIG.minLanderDist})`,
            };
        }
        const nearHab = b.structures.some(
            (s) => {
                if (s.type !== 'habitat') return false;
                const { w: habW, h: habH } = getFootprintSize(s, BUILD_CATALOG);
                return getFootprintChebyshevDistance(
                    col, row, fw, fh, s.col, s.row, habW, habH
                ) < MTV_CONFIG.minHabitatDist;
            }
        );
        if (nearHab) {
            return {
                ok: false,
                reason: `BLAST ZONE: ${MTV_CONFIG.minHabitatDist}+ TILES FROM HABITATS`,
            };
        }
        if (getSitePrepJobAt(col, row, fw, fh)) {
            return { ok: false, reason: 'SITE PREP IN PROGRESS' };
        }
        if (!isFootprintPrepped(col, row, fw, fh)) {
            return { ok: false, reason: 'PREP SITE FIRST (12t)' };
        }
        return { ok: true, reason: 'LAUNCH SITE READY' };
    }

    function isCrawlerwayConnected() {
        const b = GameState.builder;
        if (!b || !b.initialized) return false;
        const pad = b.structures.find((s) => s.type === 'launch_complex');
        if (!pad) return false;
        const roadSet = new Set(Array.isArray(b.roads) ? b.roads : []);
        if (roadSet.size === 0) return false;

        const dirs = [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
        ];
        const visited = new Set();
        const queue = [];

        // Start BFS from any Sintered Road tile cardinally adjacent to the Lunar Lander Hub
        const lander = getLanderStructure();
        const { w, h } = getFootprintSize(lander, BUILD_CATALOG);
        for (let dy = 0; dy < h; dy++) {
            for (let dx = 0; dx < w; dx++) {
                const fc = lander.col + dx;
                const fr = lander.row + dy;
                for (let i = 0; i < dirs.length; i++) {
                    const nc = fc + dirs[i][0];
                    const nr = fr + dirs[i][1];
                    if (isLanderTile(nc, nr)) continue;
                    const key = roadKey(nc, nr);
                    if (roadSet.has(key) && !visited.has(key)) {
                        visited.add(key);
                        queue.push([nc, nr]);
                    }
                }
            }
        }

        while (queue.length > 0) {
            const [c, r] = queue.shift();
            const { w: padW, h: padH } = getFootprintSize(pad, BUILD_CATALOG);
            const touchesPadCardinally = getOccupiedTiles(pad.col, pad.row, padW, padH)
                .some((tile) => Math.abs(tile.col - c) + Math.abs(tile.row - r) === 1);
            if (touchesPadCardinally) {
                return true;
            }
            for (let i = 0; i < dirs.length; i++) {
                const nc = c + dirs[i][0];
                const nr = r + dirs[i][1];
                const key = roadKey(nc, nr);
                if (roadSet.has(key) && !visited.has(key)) {
                    visited.add(key);
                    queue.push([nc, nr]);
                }
            }
        }
        return false;
    }

    function advanceMarsStage() {
        const b = GameState.builder;
        const mp = ensureMarsProgram();
        const pad = b.structures.find((s) => s.type === 'launch_complex');
        if (!pad) return false;
        if (mp.launched || mp.launching || mp.stage >= 2) return false;

        if (pad.understaffed || pad.surgeDamaged || b.resources.brownout || isSafeModeOn() || b.nightModeEnabled) {
            AudioFX.playAlert();
            GameState.showToast(
                'LAUNCH COMPLEX OFFLINE',
                'Ensure the Heavy Launch Complex is powered, staffed, repaired, and not in Safe Mode or Night Mode.',
                'amber',
                4.5
            );
            return false;
        }
        if (!isCrawlerwayConnected()) {
            AudioFX.playAlert();
            GameState.showToast(
                'SINTERED CRAWLERWAY REQUIRED',
                'Pave a continuous Sintered Road connecting the Lunar Lander Hub to the Heavy Launch Complex before heavy stage assembly.',
                'amber',
                5.2
            );
            return false;
        }

        const { w: padW, h: padH } = getFootprintSize(pad, BUILD_CATALOG);
        const padPos = getFootprintCenterPx(pad.col, pad.row, padW, padH, TILE_SIZE);
        if (mp.stage === 0) {
            if (
                b.resources.regolith < MTV_CONFIG.stage1Regolith ||
                (b.inventory.botParts || 0) < MTV_CONFIG.stage1BotParts
            ) {
                AudioFX.playAlert();
                GameState.showToast(
                    'INSUFFICIENT STAGE 1 MATERIALS',
                    `Need ${MTV_CONFIG.stage1Regolith} t Regolith & ${MTV_CONFIG.stage1BotParts} Spare Bot Parts to erect MTV-01 Core Tanker & Gantry.`,
                    'amber',
                    4.8
                );
                return false;
            }
            b.resources.regolith -= MTV_CONFIG.stage1Regolith;
            b.inventory.botParts -= MTV_CONFIG.stage1BotParts;
            mp.stage = 1;
            b.ripples.push({ x: padPos.x, y: padPos.y, age: 0, maxAge: 1.5, color: '#f97316' });
            AudioFX.playObjectRestored();
            GameState.showToast(
                'MTV-01 STAGE 1 COMPLETE · CORE TANKER ERECTED',
                'Cryo propellant core and gantry truss assembled on the pad. Stage 2 (Mars Hab & NTR Drive) ready for fabrication.',
                'emerald',
                6.0
            );
        } else if (mp.stage === 1) {
            if (
                b.resources.regolith < MTV_CONFIG.stage2Regolith ||
                (b.resources.ice || 0) < MTV_CONFIG.stage2Ice ||
                (b.inventory.botParts || 0) < MTV_CONFIG.stage2BotParts
            ) {
                AudioFX.playAlert();
                GameState.showToast(
                    'INSUFFICIENT STAGE 2 MATERIALS',
                    `Need ${MTV_CONFIG.stage2Regolith} t Regolith, ${MTV_CONFIG.stage2Ice} t Ice & ${MTV_CONFIG.stage2BotParts} Spare Bot Parts for Mars Hab & NTR Drive.`,
                    'amber',
                    5.0
                );
                return false;
            }
            b.resources.regolith -= MTV_CONFIG.stage2Regolith;
            b.resources.ice -= MTV_CONFIG.stage2Ice;
            b.inventory.botParts -= MTV_CONFIG.stage2BotParts;
            mp.stage = 2;
            b.ripples.push({ x: padPos.x, y: padPos.y, age: 0, maxAge: 1.6, color: '#38bdf8' });
            AudioFX.playAllRestored();
            GameState.showToast(
                'MTV-01 STACK COMPLETE · READY FOR CRYO FUELING',
                `Mars Hab & NTR Drive mated! Begin pumping ${MTV_CONFIG.fuelRequired} t LH2/LOX Cryo Propellant via Crawlerway umbilicals.`,
                'emerald',
                6.5
            );
        }

        recalcColonyBudgets();
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save(`mtv-stage-${mp.stage}`);
        return true;
    }

    function toggleMarsFueling() {
        const b = GameState.builder;
        const mp = ensureMarsProgram();
        const pad = b.structures.find((s) => s.type === 'launch_complex');
        if (!pad || mp.stage < 2 || mp.launching || mp.launched) return false;
        if (mp.fuelLoaded >= MTV_CONFIG.fuelRequired) return false;

        if (!mp.fuelingActive) {
            if (pad.understaffed || pad.surgeDamaged || b.resources.brownout || isSafeModeOn() || b.nightModeEnabled) {
                AudioFX.playAlert();
                GameState.showToast(
                    'CRYO PUMPS LOCKED · PAD OFFLINE',
                    'Restore Launch Complex power and staffing, and stand down Safe Mode or Night Mode before cryo loading.',
                    'amber',
                    4.5
                );
                return false;
            }
            if (!isCrawlerwayConnected()) {
                AudioFX.playAlert();
                GameState.showToast(
                    'CRAWLERWAY DISCONNECTED',
                    'Reconnect the Sintered Road between Lander Hub and Launch Complex to pump LH2/LOX.',
                    'amber',
                    4.5
                );
                return false;
            }
            if ((b.resources.propellant || 0) <= 0.1) {
                AudioFX.playAlert();
                GameState.showToast(
                    'NO CRYO PROPELLANT IN STORAGE',
                    'Run powered O2 Scrubbers with Ice Reserves to electrolyze LH2/LOX Cryo Propellant first.',
                    'amber',
                    4.8
                );
                return false;
            }
        }

        mp.fuelingActive = !mp.fuelingActive;
        recalcColonyBudgets();
        AudioFX.playSelect();
        GameState.showToast(
            mp.fuelingActive ? 'CRYO PROPELLANT LOADING INITIATED' : 'CRYO PROPELLANT LOADING PAUSED',
            mp.fuelingActive
                ? 'Pumping LH2/LOX into MTV-01 tanks (−2.5 kW cryo-pump bus draw).'
                : 'Cryo transfer valves closed.',
            mp.fuelingActive ? 'cyan' : 'amber',
            3.8
        );
        GameState.emit('BUILDER_UPDATED');
        return true;
    }

    function launchMarsShip() {
        const b = GameState.builder;
        const mp = ensureMarsProgram();
        const pad = b.structures.find((s) => s.type === 'launch_complex');
        if (!pad || mp.launching || mp.launched) return false;

        if (mp.stage < 2 || mp.fuelLoaded < MTV_CONFIG.fuelRequired) {
            AudioFX.playAlert();
            GameState.showToast(
                'LAUNCH HOLD · MTV-01 NOT READY',
                'Complete Stage 2 assembly and load 1,200 t Cryo Propellant before ignition.',
                'amber',
                4.5
            );
            return false;
        }
        if (!isCrawlerwayConnected()) {
            AudioFX.playAlert();
            GameState.showToast(
                'LAUNCH HOLD · CRAWLERWAY BROKEN',
                'Maintain an intact Sintered Road link from Lander Hub to Launch Complex for launch umbilical telemetry.',
                'amber',
                4.5
            );
            return false;
        }
        if (pad.understaffed || pad.surgeDamaged || b.resources.brownout || isSafeModeOn() || b.nightModeEnabled) {
            AudioFX.playAlert();
            GameState.showToast(
                'LAUNCH HOLD · PAD SYSTEMS NOT NOMINAL',
                'Power, staff, and repair the Heavy Launch Complex and stand down Safe Mode or Night Mode before ignition.',
                'amber',
                4.5
            );
            return false;
        }
        if (b.solarFlare && b.solarFlare.state !== 'CLEAR') {
            AudioFX.playAlert();
            GameState.showToast(
                'LAUNCH SCRUBBED · SOLAR WEATHER HOLD',
                'Wait until Solar Weather returns to CLEAR (no CME warning or active storm) to launch MTV-01.',
                'amber',
                5.0
            );
            return false;
        }

        if (b.paused) b.paused = false;
        mp.fuelingActive = false;
        mp.launching = true;
        mp.launchAnim = 0;
        b.selectedStructureId = null;

        // Pan camera smoothly to frame the Heavy Launch Complex for liftoff!
        const hub = getLanderCenter();
        const padPos = tileCenter(pad.col, pad.row);
        b.camera.panX = padPos.x - hub.x;
        b.camera.panY = padPos.y - hub.y;
        b.camera.targetZoom = Math.max(0.85, Math.min(1.15, b.camera.zoom));
        clampCameraPan();

        b.shakeTime = 0.8;
        b.ripples.push({ x: padPos.x, y: padPos.y, age: 0, maxAge: 2.0, color: '#fbbf24' });
        spawnRegolithDust(padPos.x, padPos.y, 26, 2.8, 'rgba(251, 191, 36, 0.55)');
        AudioFX.playCommit();

        const siteId =
            b.siteId || (GameState.committedSite && GameState.committedSite.id);
        const zone = LANDING_ZONES.find((z) => z.id === siteId);

        GameState.showToast(
            'IGNITION · MTV-01 TRANS-MARS INJECTION!',
            `Main cryo engines at 100% thrust! Mars Transfer Vehicle clearing ${zone ? zone.name : 'Lunar'} launch tower!`,
            'emerald',
            7.0
        );
        GameState.emit('BUILDER_UPDATED');
        return true;
    }

    function selectTile(col, row) {
        const b = GameState.builder;
        if (col === null || col === undefined || row === null || row === undefined) {
            b.selectedTile = null;
        } else {
            b.selectedStructureId = null;
            b.selectedTile = { col, row };
        }
        GameState.emit('BUILDER_UPDATED');
    }

    function startSitePrep(col, row) {
        const b = GameState.builder;
        const code = coordCode(col, row);
        const { w, h } = getFootprintSize(BUILD_CATALOG.landing_pad, BUILD_CATALOG);
        if (!b.initialized || b.lifeSupport.colonyLost) return false;
        if (!isTier2Unlocked()) {
            AudioFX.playAlert();
            GameState.showToast(
                'SITE PREP LOCKED · MILESTONE TIER 2',
                'Complete Milestone Tier 2 (Closed-Loop Life Support) to unlock Site Prep & Landing Pad construction.',
                'amber',
                4.5
            );
            return false;
        }
        if (
            !isFootprintInBounds(col, row, w, h, b.activeTier || 1) ||
            !isFootprintRevealed(col, row, w, h) ||
            isFootprintBlockedByCrater(col, row, w, h, b.craters) ||
            getAnomaliesOnFootprint(col, row, w, h).length > 0
        ) {
            AudioFX.playAlert();
            GameState.showToast(
                'REQUIRES SURVEYED FLAT TERRAIN — SCAN SECTOR FIRST',
                `Landing Pad footprint at [${code}] must be fully surveyed, crater-clear, and anomaly-free.`,
                'amber',
                4.5
            );
            return false;
        }
        const footprint = getOccupiedTiles(col, row, w, h);
        if (footprint.some(({ col: tileCol, row: tileRow }) =>
            getStructureAt(tileCol, tileRow) || getSupplyPodAt(tileCol, tileRow)
        )) {
            AudioFX.playAlert();
            GameState.showToast(
                `TILE OCCUPIED · [${code}]`,
                'Cannot grade & sinter an occupied 2×2 Landing Pad footprint.',
                'amber',
                3.5
            );
            return false;
        }
        if (isFootprintPrepped(col, row, w, h)) {
            AudioFX.playStepTap();
            GameState.showToast(
                `SITE ALREADY PREPPED · [${code}]`,
                'The full 2×2 sintered apron is ready — select LANDING PAD in the Build Bar.',
                'cyan',
                3.8
            );
            return false;
        }
        if (getSitePrepJobAt(col, row, w, h)) {
            AudioFX.playStepTap();
            return false;
        }
        const PREP_COST = 12;
        if (b.resources.regolith < PREP_COST) {
            AudioFX.playAlert();
            GameState.showToast(
                'INSUFFICIENT REGOLITH FOR SITE PREP',
                `Need ${PREP_COST} t Regolith to grade & sinter a Landing Pad apron (have ${b.resources.regolith.toFixed(1)} t).`,
                'amber',
                4.2
            );
            return false;
        }
        b.resources.regolith = Math.max(0, b.resources.regolith - PREP_COST);
        const footprintKeys = new Set(footprint.map(({ col: tileCol, row: tileRow }) => roadKey(tileCol, tileRow)));
        b.roads = b.roads.filter((key) => !footprintKeys.has(key));
        if (!Array.isArray(b.sitePrepJobs)) b.sitePrepJobs = [];
        b.sitePrepJobs.push({ col, row, w, h, progress: 0, duration: 4.0 });
        const pos = getFootprintCenterPx(col, row, w, h, TILE_SIZE);
        b.ripples.push({ x: pos.x, y: pos.y, age: 0, maxAge: 1.0, color: '#38bdf8' });
        AudioFX.playSelect();
        GameState.showToast(
            `GRADING & SINTERING SITE · [${code}]`,
            b.paused
                ? 'Site prep queued (−12t Regolith). Unpause to sinter the full 2×2 apron (4s).'
                : 'Spent 12t Regolith. Compacting & sintering the full 2×2 Landing Pad apron (4s)...',
            'cyan',
            4.2
        );
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save('site-prep-start');
        return true;
    }

    function getCraterGradeInfo(col, row) {
        const b = GameState.builder;
        const crater = getCraterBlockingTile(col, row, b.craters);
        return { crater, ...getCraterGradeStatus(crater, b) };
    }

    function startCraterGrading(col, row) {
        const b = GameState.builder;
        if (!b.initialized || b.lifeSupport.colonyLost) return false;
        const info = getCraterGradeInfo(col, row);
        if (!info.crater || info.crater.graded) return false;

        if (!info.eligible) {
            AudioFX.playAlert();
            GameState.showToast('CRATER GRADING UNAVAILABLE', info.reason, 'amber', 4.4);
            return false;
        }
        if ((b.resources.regolith || 0) < CRATER_GRADE_CONFIG.regolithCost) {
            AudioFX.playAlert();
            GameState.showToast(
                'INSUFFICIENT REGOLITH FOR CRATER GRADING',
                `Need ${CRATER_GRADE_CONFIG.regolithCost} t Regolith to backfill & grade this crater (have ${(b.resources.regolith || 0).toFixed(1)} t).`,
                'amber',
                4.4
            );
            return false;
        }

        b.resources.regolith = Math.max(0, b.resources.regolith - CRATER_GRADE_CONFIG.regolithCost);
        if (!Array.isArray(b.craterGradeJobs)) b.craterGradeJobs = [];
        b.craterGradeJobs.push({
            craterId: info.crater.id,
            cx: info.crater.cx,
            cy: info.crater.cy,
            radius: info.crater.radius,
            progress: 0,
            duration: CRATER_GRADE_CONFIG.durationSec,
        });

        b.ripples.push({
            x: info.crater.cx * TILE_SIZE,
            y: info.crater.cy * TILE_SIZE,
            age: 0,
            maxAge: 1.2,
            color: '#f59e0b',
        });
        AudioFX.playSelect();
        GameState.showToast(
            `HEAVY CRATER GRADING INITIATED · [${coordCode(col, row)}]`,
            `Spent ${CRATER_GRADE_CONFIG.regolithCost} t Regolith. Backfilling crater (R=${info.crater.radius.toFixed(1)}) into flat terrain (${CRATER_GRADE_CONFIG.durationSec}s)...`,
            'cyan',
            4.6
        );
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save('crater-grade-start');
        return true;
    }

    function coordCode(col, row) {
        return `${colLabel(col) || '?'}-${String(row + 1).padStart(2, '0')}`;
    }

    function isRevealed(col, row) {
        const b = GameState.builder;
        if (!b.revealed || col < 0 || col >= b.cols || row < 0 || row >= b.rows) return false;
        return b.revealed[row * b.cols + col] === 1;
    }

    function getAnomalyAt(col, row) {
        const anomalies = getAnomaliesAtTile(col, row, GameState.builder.anomalies);
        const wreckage = anomalies.find((anomaly) => anomaly.type === 'wreckage');
        if (wreckage) return wreckage;
        return anomalies
            .filter((anomaly) => anomaly.discovered)
            .sort((a, b) => {
                const da = Math.hypot(a.vx - col - 0.5, a.vy - row - 0.5);
                const db = Math.hypot(b.vx - col - 0.5, b.vy - row - 0.5);
                return da - db ||
                    a.vx - b.vx ||
                    a.vy - b.vy ||
                    String(a.id || '').localeCompare(String(b.id || ''));
            })[0] || null;
    }

    function getAnomaliesOnFootprint(col, row, w, h) {
        const found = new Set();
        for (let dy = 0; dy < h; dy++) {
            for (let dx = 0; dx < w; dx++) {
                getAnomaliesAtTile(col + dx, row + dy, GameState.builder.anomalies)
                    .forEach((anomaly) => found.add(anomaly));
            }
        }
        return Array.from(found);
    }

    function isFootprintRevealed(col, row, w, h) {
        for (let dy = 0; dy < h; dy++) {
            for (let dx = 0; dx < w; dx++) {
                if (!isRevealed(col + dx, row + dy)) return false;
            }
        }
        return true;
    }

    function hasRevealedAnomalyNear(col, row, type, w = 1, h = 1) {
        return Boolean(getRevealedAnomalyNear(col, row, type, w, h));
    }

    function getRevealedAnomalyNear(col, row, type, w = 1, h = 1) {
        return getAnomalyNearFootprint(col, row, w, h, GameState.builder.anomalies, type);
    }

    function revealSquare(centerCol, centerRow, radius) {
        const b = GameState.builder;
        if (!b.revealed) return { newlyRevealed: 0, discoveredAnomalies: [] };
        const bounds = getActiveBounds(b.activeTier || 1);
        let newlyRevealed = 0;
        const discoveredAnomalies = [];

        const minC = Math.max(bounds.min, centerCol - radius);
        const maxC = Math.min(bounds.max, centerCol + radius);
        const minR = Math.max(bounds.min, centerRow - radius);
        const maxR = Math.min(bounds.max, centerRow + radius);

        for (let r = minR; r <= maxR; r++) {
            for (let c = minC; c <= maxC; c++) {
                const idx = r * b.cols + c;
                if (b.revealed[idx] === 0) {
                    b.revealed[idx] = 1;
                    b.revealedCount += 1;
                    newlyRevealed += 1;
                    discoveredAnomalies.push(...discoverAnomaliesAtTile(c, r, b.anomalies));
                }
            }
        }
        return { newlyRevealed, discoveredAnomalies };
    }

    function getActiveExploredStats() {
        const b = GameState.builder;
        const bounds = getActiveBounds(b.activeTier || 1);
        const total = bounds.size * bounds.size;
        if (!b.revealed) return { revealed: 0, total, pct: 0, size: bounds.size };
        let revealed = 0;
        for (let r = bounds.min; r <= bounds.max; r++) {
            const rowOff = r * b.cols;
            for (let c = bounds.min; c <= bounds.max; c++) {
                if (b.revealed[rowOff + c] === 1) revealed++;
            }
        }
        return {
            revealed,
            total,
            pct: total > 0 ? Math.round((revealed / total) * 100) : 0,
            size: bounds.size,
        };
    }

    function getVertexTiles(vx, vy) {
        return [
            { col: vx - 1, row: vy - 1 },
            { col: vx, row: vy - 1 },
            { col: vx - 1, row: vy },
            { col: vx, row: vy },
        ];
    }

    function getVertexTier(vx, vy) {
        const tiles = getVertexTiles(vx, vy);
        if (tiles.some(({ col, row }) => !isTileInBounds(col, row, MAX_PERIMETER_TIER))) {
            return null;
        }
        const tiers = tiles.map(({ col, row }) => getTileUnlockTier(col, row));
        return tiers.every((tier) => tier === tiers[0]) ? tiers[0] : null;
    }

    function isVertexCraterClear(vx, vy, craters) {
        return getVertexTiles(vx, vy).every(
            ({ col, row }) =>
                isTileInBounds(col, row, MAX_PERIMETER_TIER) &&
                !isTileBlockedByCrater(col, row, craters)
        );
    }

    function isVertexOutsideCore(vx, vy, builder = GameState.builder) {
        return getVertexTiles(vx, vy).every(
            ({ col, row }) =>
                !isInCoreUmbilical(
                    { col, row, w: 1, h: 1 },
                    builder.landerCol,
                    builder.landerRow,
                    BUILD_CATALOG
                )
        );
    }

    function isVertexInsideCore(vx, vy, builder = GameState.builder) {
        return getVertexTiles(vx, vy).every(
            ({ col, row }) =>
                isInCoreUmbilical(
                    { col, row, w: 1, h: 1 },
                    builder.landerCol,
                    builder.landerRow,
                    BUILD_CATALOG
                )
        );
    }

    function getAnomalyPoint(anomaly) {
        return anomaly.type === 'wreckage'
            ? { x: anomaly.col + 0.5, y: anomaly.row + 0.5 }
            : { x: anomaly.vx, y: anomaly.vy };
    }

    function isTooClose(x, y, anomalies) {
        return anomalies.some((anomaly) => {
            const point = getAnomalyPoint(anomaly);
            return Math.abs(point.x - x) <= 2 && Math.abs(point.y - y) <= 2;
        });
    }

    function generateAnomalies(siteId) {
        const b = GameState.builder;
        const craters = Array.isArray(b.craters) ? b.craters : [];
        const seedBase =
            siteId === 'mid-latitudes-mare'
                ? 77312
                : siteId === 'far-side-basin'
                    ? 99251
                    : 51407;
        const rand = mulberry32(seedBase + (Math.floor(GameState.metSeconds * 13) % 997));

        const iceBoost = siteId === 'south-pole-rim' ? 1.25 : siteId === 'mid-latitudes-mare' ? 0.8 : 1.0;
        const veinBoost = siteId === 'mid-latitudes-mare' ? 1.25 : 1.0;
        const wreckBoost = siteId === 'far-side-basin' ? 1.3 : 1.0;

        // Per-tier quotas across the immutable 60x60 world
        const tierQuotas = [
            { tier: 1, ice: 2, vein: 4, wreckage: 3, rimBias: 0.35, highYield: false },
            { tier: 2, ice: Math.round(5 * iceBoost), vein: Math.round(5 * veinBoost), wreckage: Math.round(3 * wreckBoost), rimBias: 0.78, highYield: false },
            { tier: 3, ice: Math.round(7 * iceBoost), vein: Math.round(6 * veinBoost), wreckage: Math.round(4 * wreckBoost), rimBias: 0.85, highYield: true },
            { tier: 4, ice: Math.round(9 * iceBoost), vein: Math.round(7 * veinBoost), wreckage: Math.round(4 * wreckBoost), rimBias: 0.9, highYield: true },
            { tier: 5, ice: Math.round(7 * iceBoost), vein: Math.round(6 * veinBoost), wreckage: Math.round(3 * wreckBoost), rimBias: 0.85, highYield: true },
        ];

        const placed = [];
        let rewardCursor = 0;
        let nextAnomId = 1;

        const makeDeposit = (type, vx, vy, tier, highYield, starterUmbilical = false) => ({
            id: `anom-${nextAnomId++}`,
            type,
            vx,
            vy,
            tier,
            highYield: Boolean(highYield),
            starterUmbilical,
            rimDeposit: isVertexInCraterRimAnnulus(vx, vy, craters, 0.5, 2.5),
            discovered: false,
            scanned: false,
            rewardIndex: -1,
            rewardText: '',
        });

        const landmarkFootprints = [
            { col: b.landerCol, row: b.landerRow, w: 2, h: 2 },
            { col: b.landerCol - 2, row: b.landerRow + 2, w: 1, h: 1 },
            { col: b.landerCol + 2, row: b.landerRow - 2, w: 1, h: 1 },
        ];

        const getStarterCandidates = (minVertex, maxVertex) => {
            const candidates = [];
            for (let vy = minVertex; vy <= maxVertex; vy++) {
                for (let vx = minVertex; vx <= maxVertex; vx++) {
                    if (
                        getVertexTier(vx, vy) !== 1 ||
                        !isVertexCraterClear(vx, vy, craters) ||
                        !isVertexInsideCore(vx, vy, b)
                    ) continue;
                    const tiles = getVertexTiles(vx, vy);
                    if (
                        tiles.some((tile) =>
                            landmarkFootprints.some((landmark) => {
                                const { w, h } = getFootprintSize(landmark, BUILD_CATALOG);
                                return (
                                    tile.col >= landmark.col &&
                                    tile.col < landmark.col + w &&
                                    tile.row >= landmark.row &&
                                    tile.row < landmark.row + h
                                );
                            })
                        )
                    ) continue;
                    candidates.push({ vx, vy });
                }
            }
            return candidates;
        };

        const chooseStarterPair = (candidates) => {
            const pairs = [];
            for (let i = 0; i < candidates.length; i++) {
                for (let j = i + 1; j < candidates.length; j++) {
                    const a = candidates[i];
                    const bCandidate = candidates[j];
                    if (
                        Math.abs(a.vx - bCandidate.vx) >= 2 ||
                        Math.abs(a.vy - bCandidate.vy) >= 2
                    ) {
                        pairs.push([a, bCandidate]);
                    }
                }
            }
            return pairs.length ? pairs[Math.floor(rand() * pairs.length)] : null;
        };

        let starterPair = chooseStarterPair(getStarterCandidates(28, 34));
        if (!starterPair) starterPair = chooseStarterPair(getStarterCandidates(27, 35));
        if (starterPair) {
            placed.push(makeDeposit('vein', starterPair[0].vx, starterPair[0].vy, 1, false, true));
            placed.push(makeDeposit('ice', starterPair[1].vx, starterPair[1].vy, 1, false, true));
        }

        function tryPlaceInTier(type, count, quota) {
            let attempts = 0;
            let done = 0;
            while (done < count && attempts < count * 180) {
                attempts++;
                const isWreckage = type === 'wreckage';
                const c = 1 + Math.floor(rand() * (b.cols - 2));
                const r = 1 + Math.floor(rand() * (b.rows - 2));
                const vx = isWreckage ? null : c + 1;
                const vy = isWreckage ? null : r + 1;
                const candidateTiles = isWreckage ? [{ col: c, row: r }] : getVertexTiles(vx, vy);
                if (isWreckage) {
                    if (getTileUnlockTier(c, r) !== quota.tier) continue;
                    if (isTileBlockedByCrater(c, r, craters)) continue;
                } else {
                    if (
                        getVertexTier(vx, vy) !== quota.tier ||
                        !isVertexCraterClear(vx, vy, craters)
                    ) continue;
                    if (candidateTiles.some(({ col, row }) => getLanderFootprintDistance(col, row) < 4)) continue;
                    if (quota.highYield && !isVertexOutsideCore(vx, vy)) continue;
                }

                const candidateX = isWreckage ? c + 0.5 : vx;
                const candidateY = isWreckage ? r + 0.5 : vy;
                const wantsRim =
                    (type === 'ice' || isWreckage) &&
                    attempts < count * 120 &&
                    rand() < quota.rimBias;
                const inRim = isWreckage
                    ? isTileInCraterRimAnnulus(c, r, craters, 0.5, 2.5)
                    : isVertexInCraterRimAnnulus(vx, vy, craters, 0.5, 2.5);
                if (wantsRim && !inRim) continue;
                if (isTooClose(candidateX, candidateY, placed)) continue;

                if (isWreckage) {
                    placed.push({
                        id: `anom-${nextAnomId++}`,
                        type,
                        col: c,
                        row: r,
                        tier: quota.tier,
                        highYield: false,
                        rimDeposit: inRim,
                        discovered: false,
                        scanned: false,
                        rewardIndex: rewardCursor++ % WRECKAGE_REWARDS.length,
                        rewardText: '',
                    });
                } else {
                    placed.push(makeDeposit(type, vx, vy, quota.tier, quota.highYield));
                }
                done++;
            }
        }

        tierQuotas.forEach((q) => {
            const starterCount = q.tier === 1 && starterPair ? 1 : 0;
            tryPlaceInTier('ice', q.ice - starterCount, q);
            tryPlaceInTier('vein', q.vein - starterCount, q);
            tryPlaceInTier('wreckage', q.wreckage, q);
        });

        return placed;
    }

    function seedOuterRingAnomalies(oldCols, oldRows, pad) {
        const b = GameState.builder;
        const rand = mulberry32(
            91237 + Math.floor(GameState.metSeconds * 19) + b.cols * 31
        );
        const existing = b.anomalies;
        let nextNum = existing.length + 1;
        let rewardCursor = existing.filter((a) => a.type === 'wreckage').length;

        function isOuterRing(c, r) {
            return c < pad || c >= pad + oldCols || r < pad || r >= pad + oldRows;
        }

        function tryPlaceOuter(type, count, highYield) {
            let attempts = 0;
            let done = 0;
            while (done < count && attempts < 2000) {
                attempts++;
                const c = 1 + Math.floor(rand() * (b.cols - 2));
                const r = 1 + Math.floor(rand() * (b.rows - 2));
                if (type === 'wreckage') {
                    if (!isOuterRing(c, r) || isTileBlockedByCrater(c, r, b.craters)) continue;
                    if (isTooClose(c + 0.5, r + 0.5, existing)) continue;
                    existing.push({
                        id: `anom-outer-${nextNum++}`,
                        type,
                        col: c,
                        row: r,
                        highYield: false,
                        discovered: false,
                        scanned: false,
                        rewardIndex: rewardCursor++ % WRECKAGE_REWARDS.length,
                        rewardText: '',
                    });
                } else {
                    const vx = c + 1;
                    const vy = r + 1;
                    const tiles = getVertexTiles(vx, vy);
                    if (
                        !tiles.every(({ col, row }) => isOuterRing(col, row)) ||
                        getVertexTier(vx, vy) === null ||
                        !isVertexCraterClear(vx, vy, b.craters) ||
                        !isVertexOutsideCore(vx, vy) ||
                        isTooClose(vx, vy, existing)
                    ) continue;
                    existing.push({
                        id: `anom-outer-${nextNum++}`,
                        type,
                        vx,
                        vy,
                        tier: getVertexTier(vx, vy),
                        highYield: Boolean(highYield),
                        starterUmbilical: false,
                        rimDeposit: isVertexInCraterRimAnnulus(vx, vy, b.craters, 0.5, 2.5),
                        discovered: false,
                        scanned: false,
                        rewardIndex: -1,
                        rewardText: '',
                    });
                }
                done++;
            }
        }

        tryPlaceOuter('ice', 9, true);
        tryPlaceOuter('vein', 9, true);
        tryPlaceOuter('wreckage', 5, false);
    }

    function getStructureAt(col, row) {
        return getStructureCoveringTile(col, row, GameState.builder.structures, BUILD_CATALOG);
    }

    let nextPodId = 1;

    function roadKey(col, row) {
        return `${col},${row}`;
    }

    function hasRoadAt(col, row) {
        const b = GameState.builder;
        if (!Array.isArray(b.roads) || b.roads.length === 0) return false;
        return b.roads.includes(roadKey(col, row));
    }

    function getSupplyPodAt(col, row) {
        const b = GameState.builder;
        if (!Array.isArray(b.supplyPods)) return null;
        return b.supplyPods.find((p) => p.col === col && p.row === row && p.status !== 'COLLECTED') || null;
    }

    function summarizePayload(payload) {
        const p = payload || {};
        const parts = [];
        if (p['inflatable-habitat']) parts.push(`${p['inflatable-habitat']}× Habitat`);
        if (p['colonist-transfer']) parts.push(`${p['colonist-transfer']}× Colonist`);
        if (p['solar-panel-array']) parts.push(`${p['solar-panel-array']}× Solar`);
        if (p['battery-bank']) parts.push(`${p['battery-bank']}× Battery`);
        if (p['spare-bot-parts']) parts.push(`${p['spare-bot-parts']}× Bot Parts`);
        if (p['o2-scrubber-kit']) parts.push(`${p['o2-scrubber-kit']}× O2 Scrubber`);
        if (p['hydroponic-dome-kit']) parts.push(`${p['hydroponic-dome-kit']}× Hydroponic Dome`);
        if (p['cargo-rover-kit']) parts.push(`${p['cargo-rover-kit']}× Cargo Rover`);
        if (p['o2-water-tanks']) parts.push(`${p['o2-water-tanks']}× O2 Tanks`);
        if (p['mre-rations']) parts.push(`${p['mre-rations']}× MRE Crates`);
        if (p['dust-filters']) parts.push(`${p['dust-filters']}× Dust Filters`);
        if (p['thermal-blankets']) parts.push(`${p['thermal-blankets']}× Thermal Blankets`);
        return parts.join(', ') || 'Resupply cargo';
    }

    function getOperationalLandingPad() {
        const b = GameState.builder;
        if (!b || !b.initialized || !Array.isArray(b.structures)) return null;
        if (b.nightModeEnabled || (b.resources && b.resources.brownout)) return null;
        return (
            b.structures.find(
                (s) => s.type === 'landing_pad' && !s.surgeDamaged && !s.understaffed && !s.lowVoltage
            ) || null
        );
    }

    function isPodLandingTileClear(col, row, ignoreInbound = false, allowedPad = null) {
        const b = GameState.builder;
        if (!isTileInBounds(col, row, b.activeTier || 1) ||
            hasRoadAt(col, row) || isTileBlockedByCrater(col, row, b.craters)) return false;
        if (b.structures.some((st) => {
            if (!st || st.id === 'lm-pod' || st === allowedPad) return false;
            const { w, h } = getFootprintSize(st, BUILD_CATALOG);
            return col >= st.col && col < st.col + w && row >= st.row && row < st.row + h;
        })) return false;
        if (getSupplyPodAt(col, row)) return false;
        if (!ignoreInbound && isPodTileReserved(col, row, b)) return false;
        return !getAnomaliesAtTile(col, row, b.anomalies).some(
            (anomaly) => anomaly.type === 'ice' || anomaly.type === 'vein' ||
                (anomaly.type === 'wreckage' && !anomaly.scanned)
        );
    }

    function isPodPadAvailable(pad, ignoreInbound = false) {
        if (!pad || getOperationalLandingPad() !== pad) return false;
        const { w, h } = getFootprintSize(pad, BUILD_CATALOG);
        return getOccupiedTiles(pad.col, pad.row, w, h).every(
            ({ col, row }) => isPodLandingTileClear(col, row, ignoreInbound, pad)
        );
    }

    function pickPodTile(precisionMode, beaconPlaced, isSubsequent, beaconCoords, ignoreInbound = false) {
        const b = GameState.builder;
        const lc = b.landerCol;
        const lr = b.landerRow;
        const isFree = (col, row) => isPodLandingTileClear(col, row, ignoreInbound);

        // Operational Landing Pad redirects ALL Standard Drop pods straight to its tile (0 kg penalty!)
        if (precisionMode !== 'precision') {
            const pad = getOperationalLandingPad();
            if (isPodPadAvailable(pad, ignoreInbound)) {
                return { col: pad.col, row: pad.row, guidedByPad: true };
            }
        }

        // Initial Phase 3 -> Phase 4 transition: map exact placed beacon offset (dx, dy) relative to Lander onto the Phase 4 starting sector
        if (
            !isSubsequent &&
            beaconPlaced &&
            beaconCoords &&
            typeof beaconCoords.x === 'number' &&
            typeof beaconCoords.y === 'number'
        ) {
            const WORLD_UNITS_PER_TILE = 85;
            let dxTiles = beaconCoords.x / WORLD_UNITS_PER_TILE;
            let dyTiles = beaconCoords.y / WORLD_UNITS_PER_TILE;
            const mag = Math.hypot(dxTiles, dyTiles);
            if (mag < 0.75) {
                const ang = mag > 0.01 ? Math.atan2(dyTiles, dxTiles) : Math.PI * 0.75;
                dxTiles = Math.cos(ang);
                dyTiles = Math.sin(ang);
            }
            const clampedDx = Math.max(-3, Math.min(3, dxTiles));
            const clampedDy = Math.max(-3, Math.min(3, dyTiles));
            const targetColF = lc + clampedDx;
            const targetRowF = lr + clampedDy;
            const dirLen = Math.max(0.001, Math.hypot(clampedDx, clampedDy));
            const dirX = clampedDx / dirLen;
            const dirY = clampedDy / dirLen;

            let bestTile = null;
            let bestScore = Infinity;
            for (let r = lr - 3; r <= lr + 3; r++) {
                for (let c = lc - 3; c <= lc + 3; c++) {
                    if (c === lc && r === lr) continue;
                    if (!isFree(c, r)) continue;
                    const distSq = (c - targetColF) * (c - targetColF) + (r - targetRowF) * (r - targetRowF);
                    const vecLen = Math.max(0.001, Math.hypot(c - lc, r - lr));
                    const align = ((c - lc) / vecLen) * dirX + ((r - lr) / vecLen) * dirY;
                    const score = distSq - align * 0.15;
                    if (score < bestScore) {
                        bestScore = score;
                        bestTile = { col: c, row: r, syncedToBeacon: true };
                    }
                }
            }
            if (bestTile) return bestTile;
        }

        let candidates;
        if (precisionMode === 'precision') {
            const lander = getLanderStructure();
            const { w, h } = getFootprintSize(lander, BUILD_CATALOG);
            candidates = [];
            for (let r = lander.row - 1; r <= lander.row + h; r++) {
                for (let c = lander.col - 1; c <= lander.col + w; c++) {
                    if (getLanderFootprintDistance(c, r) === 1) candidates.push([c, r]);
                }
            }
        } else if (beaconPlaced) {
            // Beacon narrows Standard Drop to mid-range (dist 2-3)
            candidates = [
                [lc - 2, lr - 2],
                [lc + 2, lr + 1],
                [lc - 2, lr + 1],
                [lc + 1, lr - 2],
                [lc - 1, lr + 2],
                [lc + 2, lr - 1],
                [lc - 3, lr],
                [lc + 3, lr],
            ];
        } else if (isSubsequent) {
            // Distant Standard Drop (3-5 tiles away) makes roads & Cargo Rover genuinely valuable!
            candidates = [
                [lc - 4, lr - 3],
                [lc + 4, lr - 3],
                [lc - 4, lr + 3],
                [lc + 4, lr + 3],
                [lc - 5, lr],
                [lc + 5, lr],
                [lc, lr - 5],
                [lc, lr + 5],
                [lc - 3, lr - 4],
                [lc + 3, lr + 4],
                [lc - 3, lr + 3],
                [lc + 3, lr - 3],
            ];
        } else {
            // Initial Launch #1 Standard Drop lands on the outer edge of the 8x8 reveal.
            candidates = [
                [lc - 3, lr - 3],
                [lc + 3, lr - 3],
                [lc - 3, lr + 3],
                [lc + 3, lr + 3],
                [lc - 3, lr],
                [lc + 3, lr],
                [lc, lr - 3],
                [lc, lr + 3],
            ];
        }

        const open = candidates.filter(([c, r]) => isFree(c, r));
        if (open.length && precisionMode === 'precision') {
            return { col: open[0][0], row: open[0][1] };
        }
        if (open.length) {
            const pick = open[Math.floor(Math.random() * open.length)];
            return { col: pick[0], row: pick[1] };
        }
        const bounds = getActiveBounds(b.activeTier || 1);
        const lander = getLanderStructure();
        const { w, h } = getFootprintSize(lander, BUILD_CATALOG);
        for (let radius = 1; radius <= bounds.size; radius++) {
            for (let r = Math.max(bounds.min, lander.row - radius);
                r <= Math.min(bounds.max, lander.row + h - 1 + radius); r++) {
                for (let c = Math.max(bounds.min, lander.col - radius);
                    c <= Math.min(bounds.max, lander.col + w - 1 + radius); c++) {
                    if (getLanderFootprintDistance(c, r) === radius && isFree(c, r)) {
                        return { col: c, row: r };
                    }
                }
            }
        }
        return null;
    }

    function setPodTarget(pos) {
        const b = GameState.builder;
        b.podCol = pos.col;
        b.podRow = pos.row;
        let marker = b.structures.find((s) => s.id === 'lm-pod');
        if (!marker) {
            marker = { id: 'lm-pod', type: 'pod', isLandmark: true, label: 'SUPPLY POD DROP ZONE' };
            b.structures.push(marker);
        }
        marker.col = pos.col;
        marker.row = pos.row;
    }

    function unpackPayload(payload, isInitial) {
        const b = GameState.builder;
        const p = payload || {};
        const habQty = p['inflatable-habitat'] || 0;
        const crewQty = p['colonist-transfer'] || 0;
        const solQty = p['solar-panel-array'] || 0;
        const batQty = p['battery-bank'] || 0;
        const botQty = p['spare-bot-parts'] || 0;
        const scrubQty = p['o2-scrubber-kit'] || 0;
        const hydroQty = p['hydroponic-dome-kit'] || 0;
        const cargoQty = p['cargo-rover-kit'] || 0;
        const o2Qty = p['o2-water-tanks'] || 0;
        const mreQty = p['mre-rations'] || 0;
        const filterQty = p['dust-filters'] || 0;
        const blanketQty = p['thermal-blankets'] || 0;

        b.inventory.habitatKits += habQty;
        b.inventory.solarKits += solQty;
        b.inventory.batteryKits += batQty;
        b.inventory.botParts += botQty;
        b.inventory.scrubberKits += scrubQty;
        b.inventory.hydroponicsKits += hydroQty;
        b.inventory.cargoRovers = (b.inventory.cargoRovers || 0) + cargoQty;
        b.inventory.o2Tanks += o2Qty;
        b.inventory.mreRations += mreQty;
        b.inventory.dustFilters += filterQty;
        b.inventory.thermalBlankets += blanketQty;

        let colonistsArrived = 0;
        if (crewQty > 0 && !b.lifeSupport.colonyLost) {
            const habCount = b.structures.filter((s) => s.type === 'habitat').length;
            const cap = 1 + habCount * BUILD_CATALOG.habitat.colonists;
            b.resources.colonistCap = cap;
            const openBeds = Math.max(0, cap - b.resources.colonists);
            colonistsArrived = Math.min(crewQty, openBeds);
            if (colonistsArrived > 0) {
                b.resources.colonists += colonistsArrived;
                b.resources.peakColonists = Math.max(
                    b.resources.peakColonists || 1,
                    b.resources.colonists
                );
            }
        }

        if (cargoQty > 0) {
            b.cargoFleetOwned = (b.cargoFleetOwned || 0) + cargoQty;
            b.cargoRover.unlocked = true;
            b.cargoRover.count = b.cargoFleetOwned;
            ensureCargoFleet();
        }

        ensureV2Resources(b.resources, b);
        if (o2Qty > 0) {
            b.resources.o2Units = Math.min(
                b.resources.o2MaxUnits,
                b.resources.o2Units + o2Qty * 120
            );
            b.resources.ice = addCappedResource(b.resources.ice, o2Qty * 35, b.resources.iceCap);
        }

        if (mreQty > 0) {
            b.resources.foodUnits = Math.min(
                b.resources.foodMaxUnits,
                b.resources.foodUnits + mreQty * 80
            );
        }

        const hubPos = getLanderCenter();
        if (!isInitial) {
            b.ripples.push({
                x: hubPos.x,
                y: hubPos.y,
                age: 0,
                maxAge: 1.4,
                color: '#10b981',
            });
        }
        return { colonistsArrived };
    }

    function spawnLandedSupplyPod(col, row, payload, precisionMode, deliveryNum) {
        const b = GameState.builder;
        // Reveal a 3x3 ring around pod landing tile so distant pods are always visible
        revealSquare(col, row, 1);
        const chebDist = getLanderFootprintDistance(col, row);
        const adjacentToLander = precisionMode === 'precision' && chebDist <= 1;
        const summary = summarizePayload(payload);

        const pod = {
            id: `pod-${nextPodId++}`,
            deliveryNum: deliveryNum || b.resupply.deliveryCount || 1,
            col,
            row,
            payload: { ...(payload || {}) },
            summary,
            precisionMode: precisionMode || 'standard',
            adjacentToLander,
            status: adjacentToLander ? 'AUTO_UNLOADING' : 'AWAITING_RETRIEVAL',
            autoUnloadRemaining: adjacentToLander ? 3.0 : 0,
            assignedBot: null,
            landedAtMet: GameState.metSeconds,
        };

        b.supplyPods.push(pod);
        const pos = tileCenter(col, row);
        b.ripples.push({
            x: pos.x,
            y: pos.y,
            age: 0,
            maxAge: 1.5,
            color: adjacentToLander ? '#22d3ee' : '#f59e0b',
        });
        return pod;
    }

    function finalizePodDelivery(pod, viaBotLabel) {
        const b = GameState.builder;
        if (!pod) return;
        const hadCargoRoverBefore = b.cargoRover.unlocked;
        const unpackRes = unpackPayload(pod.payload, false) || {};
        b.supplyPods = b.supplyPods.filter((p) => p.id !== pod.id);
        b.podMarkers.push({ col: pod.col, row: pod.row, deliveryNum: pod.deliveryNum });
        if (b.podMarkers.length > 14) b.podMarkers.shift();

        recalcColonyBudgets();
        AudioFX.playAllRestored();

        const roverUnlockedNow = !hadCargoRoverBefore && b.cargoRover.unlocked;
        const extraNotes = [];
        if (unpackRes.colonistsArrived > 0) {
            extraNotes.push(
                `+${unpackRes.colonistsArrived} Colonist${unpackRes.colonistsArrived > 1 ? 's' : ''} aboard (+${unpackRes.colonistsArrived * 3} module bandwidth)!`
            );
        }
        if (roverUnlockedNow) {
            extraNotes.push('Dedicated Cargo Rover (CRG-01) deployed at Lander Hub!');
        }
        const extraNote = extraNotes.length > 0 ? ' ' + extraNotes.join(' ') : '';
        GameState.showToast(
            `POD #${String(pod.deliveryNum).padStart(2, '0')} UNPACKED AT COLONY`,
            `${viaBotLabel ? `${viaBotLabel} delivered` : 'Auto-unloaded'} cargo: ${pod.summary}.${extraNote}`,
            'emerald',
            6.5
        );
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save('autosave');
    }

    function isWearableStruct(struct) {
        return Boolean(struct && !struct.isLandmark && WEARABLE_STRUCT_TYPES.includes(struct.type));
    }

    function getStructCondition(struct) {
        if (!isWearableStruct(struct)) return 100;
        if (typeof struct.condition !== 'number' || Number.isNaN(struct.condition)) return 100;
        return Math.max(0, Math.min(100, struct.condition));
    }

    function getWearMult(struct) {
        return getStructCondition(struct) < 50 ? 0.6 : 1.0;
    }

    function getRepairCost(struct) {
        if (!struct || struct.isLandmark) return 0;
        const cond = typeof struct.condition === 'number' ? struct.condition : 100;
        const needsWearRepair = isWearableStruct(struct) && cond < 90;
        const needsSurgeRepair = Boolean(struct.surgeDamaged);

        if (!needsWearRepair && !needsSurgeRepair) return 0;

        const spec = BUILD_CATALOG[struct.type];
        const baseBuildCost = (spec && spec.regolithCost) || 12;

        // Scale wear repair proportionally to missing condition (capped at ~40% of build cost at 0%)
        const missingRatio = Math.max(0, Math.min(1, (100 - cond) / 100));
        const wearCost = needsWearRepair ? Math.max(1, Math.ceil(baseBuildCost * 0.4 * missingRatio)) : 0;

        // A tripped breaker adds a small flat diagnostic/bus reset cost.
        const surgeCost = needsSurgeRepair ? 3 : 0;

        return wearCost + surgeCost;
    }

    function selectStructure(structId) {
        const b = GameState.builder;
        b.selectedStructureId = structId || null;
        b.selectedTile = null;
        GameState.emit('BUILDER_UPDATED');
    }

    function repairStructureCondition(structId) {
        const b = GameState.builder;
        const struct = b.structures.find((s) => s.id === structId);
        if (!struct) return false;
        const cost = getRepairCost(struct);
        if (cost <= 0) return false;
        if (
            struct.surgeDamaged &&
            struct.hazardDamageSource !== 'MICROMETEORITE' &&
            b.solarFlare &&
            b.solarFlare.state === 'ACTIVE'
        ) {
            AudioFX.playAlert();
            GameState.showToast(
                'REPAIR HELD · CME STORM ACTIVE',
                'Wait for the active solar storm to subside before clearing surge damage.',
                'amber',
                4.0
            );
            return false;
        }
        if (b.resources.regolith < cost) {
            AudioFX.playAlert();
            GameState.showToast(
                'INSUFFICIENT REGOLITH FOR REPAIR',
                `Need ${cost} t Regolith to restore module to 100% condition (have ${b.resources.regolith.toFixed(1)} t).`,
                'amber',
                4.2
            );
            return false;
        }

        b.resources.regolith = Math.max(0, b.resources.regolith - cost);
        struct.condition = 100;
        if (struct.surgeDamaged) {
            struct.surgeDamaged = false;
            struct.repairing = false;
            struct.repairProgress = 0;
            delete struct.hazardDamageSource;
        }
        recalcColonyBudgets();
        const pos = tileCenter(struct.col, struct.row);
        b.ripples.push({ x: pos.x, y: pos.y, age: 0, maxAge: 1.0, color: '#10b981' });
        AudioFX.playObjectRestored();
        const spec = BUILD_CATALOG[struct.type];
        GameState.showToast(
            `MODULE REPAIRED · ${spec ? spec.name.toUpperCase() : 'UNIT'} [${coordCode(struct.col, struct.row)}]`,
            `Spent ${cost} t Regolith. Structural condition restored to 100% full output.`,
            'emerald',
            4.2
        );
        if (b.selectedStructureId === struct.id) {
            b.selectedStructureId = null;
        }
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save('repair');
        return true;
    }

    function ensureMilestonesObj() {
        const b = GameState.builder;
        if (!b.milestones || typeof b.milestones !== 'object') {
            b.milestones = {
                completed: [],
                awards: [],
                unseenCount: 0,
                tier1PositiveHours: 0,
                tier2ClosedLoopHours: 0,
                commsRelayUnlocked: false,
                maintenanceBayUnlocked: false,
                gridExpanded: (b.activeTier || 1) >= 2,
                fastChargeUnlocked: false,
            };
        }
        if (!Array.isArray(b.milestones.completed)) b.milestones.completed = [];
        if (!Array.isArray(b.milestones.awards)) b.milestones.awards = [];
        if (typeof b.milestones.tier3StableHours !== 'number') {
            b.milestones.tier3StableHours = 0;
        }
        if ((b.activeTier || 1) < 2 && !b.milestones.completed.includes('tier3')) {
            b.milestones.gridExpanded = false;
            b.milestones.fastChargeUnlocked = false;
        }
        if (b.milestones.completed.includes('tier4')) {
            b.milestones.maintenanceBayUnlocked = true;
        }
        return b.milestones;
    }

    function hasFastChargeUnlocked() {
        const ms = ensureMilestonesObj();
        return Boolean(
            ms.fastChargeUnlocked || ms.completed.includes('tier3') || ms.gridExpanded
        );
    }

    function getSurveyScanDuration() {
        return hasFastChargeUnlocked() ? 2.5 : 4.0;
    }

    function getSurveyRechargeDuration() {
        return hasFastChargeUnlocked() ? 10.0 : 25.0;
    }

    function hasCommsRelayBuilt() {
        return GameState.builder.structures.some((s) => s.type === 'comms_relay');
    }

    function completeMilestone(def) {
        const b = GameState.builder;
        const ms = ensureMilestonesObj();
        if (ms.completed.includes(def.id)) return;
        ms.completed.push(def.id);
        ms.unseenCount = (ms.unseenCount || 0) + 1;
        const site = GameState.committedSite || LANDING_ZONES[0];
        const award = {
            id: def.id,
            tier: def.tier,
            code: def.code,
            title: def.title,
            badge: def.badge,
            siteCode: site.code,
            siteName: site.name,
            earnedAtMet: GameState.metSeconds,
            earnedAtISO: new Date().toISOString(),
        };
        ms.awards.push(award);
        MissionArchive.recordAward(award);

        if (def.id === 'tier2') {
            ms.commsRelayUnlocked = true;
        }
        if (def.id === 'tier3') {
            ms.fastChargeUnlocked = true;
            if (b.surveyBot && b.surveyBot.state === 'RECHARGING') {
                b.surveyBot.rechargeDuration = 10.0;
                b.surveyBot.rechargeRemaining = Math.min(b.surveyBot.rechargeRemaining || 10.0, 10.0);
            }
        }
        if (def.id === 'tier4') {
            ms.maintenanceBayUnlocked = true;
        }

        const earnedTier = getEarnedPerimeterTier(ms.completed);
        if (earnedTier > clampPerimeterTier(b.activeTier || 1)) {
            expandPerimeter(earnedTier, true);
        }

        AudioFX.playAllRestored();
        GameState.showToast(
            `MILESTONE COMPLETE · TIER ${def.tier}: ${def.title}`,
            `${def.rewardText} Badge recorded in Mission Archive.`,
            'emerald',
            7.5
        );
        GameState.emit('ARCHIVE_UPDATED');
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save(`milestone-${def.id}`);
    }

    function getMilestoneProgress() {
        const b = GameState.builder;
        const ms = ensureMilestonesObj();
        const expStats = getActiveExploredStats();
        const exploredPct = expStats.pct;
        const res = b.resources;
        const sf = b.solarFlare || {};
        const logi = evaluateTierLogistics(b, logisticsGraph && logisticsGraph.stats);

        const expanded = Boolean(ms.gridExpanded || (b.activeTier || 1) >= 2);
        const flaresSurvived = Number(sf.flaresSurvived) || 0;
        const regolith = Number(res.regolith) || 0;
        const ice = Number(res.ice) || 0;
        const water = Number(res.water) || 0;
        const colonists = Number(res.colonists) || 0;

        return {
            completed: ms.completed,
            awards: ms.awards,
            unseenCount: ms.unseenCount || 0,
            explored: expStats,
            commsRelayUnlocked: Boolean(ms.commsRelayUnlocked || ms.completed.includes('tier2')),
            maintenanceBayUnlocked: Boolean(ms.maintenanceBayUnlocked || ms.completed.includes('tier4')),
            gridExpanded: expanded,
            fastChargeUnlocked: hasFastChargeUnlocked(),
            relayBuilt: logi.relayBuilt,
            tiers: {
                tier1: {
                    exploredPct,
                    revealReq: TIER_TARGETS.tier1.revealPct,
                    exploredMet: exploredPct >= TIER_TARGETS.tier1.revealPct,
                    positiveHours: ms.tier1PositiveHours || 0,
                    hoursReq: TIER_TARGETS.tier1.positiveHours,
                    hoursMet: (ms.tier1PositiveHours || 0) >= TIER_TARGETS.tier1.positiveHours,
                    currentlyPositive: res.o2NetPerHr > 0 && res.powerNetKw > 0 && !res.brownout,
                },
                tier2: {
                    modulesReady: logi.tier2CoreReady,
                    storageCount: logi.storageBuiltCount,
                    storageReq: TIER_TARGETS.tier2.storageRequired,
                    zeroWarnings: logi.zeroWarnings,
                    closedLoopHours: ms.tier2ClosedLoopHours || 0,
                    hoursReq: TIER_TARGETS.tier2.closedLoopHours,
                    hoursMet: (ms.tier2ClosedLoopHours || 0) >= TIER_TARGETS.tier2.closedLoopHours,
                    colonists,
                    colonistsReq: TIER_TARGETS.tier2.colonists,
                    colonistsMet: colonists >= TIER_TARGETS.tier2.colonists,
                },
                tier3: {
                    relayBuilt: logi.relayBuilt,
                    expanded,
                    hasSilo: logi.hasSilo,
                    hasWaterTank: logi.hasWaterTank,
                    hasO2Tank: logi.hasO2Tank,
                    storageComplete: logi.hasSilo && logi.hasWaterTank && logi.hasO2Tank,
                    connectedRoads: logi.connectedRoads,
                    roadsReq: TIER_TARGETS.tier3.linkedRoads,
                    roadsMet: logi.connectedRoads >= TIER_TARGETS.tier3.linkedRoads,
                    stableHours: ms.tier3StableHours || 0,
                    hoursReq: TIER_TARGETS.tier3.stableHours,
                    hoursMet: (ms.tier3StableHours || 0) >= TIER_TARGETS.tier3.stableHours,
                    colonists,
                    colonistsReq: TIER_TARGETS.tier3.colonists,
                    colonistsMet: colonists >= TIER_TARGETS.tier3.colonists,
                },
                tier4: {
                    expanded: (b.activeTier || 1) >= 4,
                    activeSize: expStats.size,
                    exploredPct,
                    revealReq: TIER_TARGETS.tier4.revealPct,
                    exploredMet: (b.activeTier || 1) >= 4 && exploredPct >= TIER_TARGETS.tier4.revealPct,
                    colonists,
                    colonistsReq: TIER_TARGETS.tier4.colonists,
                    colonistsMet: colonists >= TIER_TARGETS.tier4.colonists,
                    flaresSurvived,
                    flaresReq: TIER_TARGETS.tier4.flaresSurvived,
                    flaresMet: flaresSurvived >= TIER_TARGETS.tier4.flaresSurvived,
                    regolith,
                    regolithReq: TIER_TARGETS.tier4.regolith,
                    regolithMet: regolith >= TIER_TARGETS.tier4.regolith,
                    ice,
                    iceReq: TIER_TARGETS.tier4.ice,
                    iceMet: ice >= TIER_TARGETS.tier4.ice,
                    water,
                    waterReq: TIER_TARGETS.tier4.water,
                    waterMet: water >= TIER_TARGETS.tier4.water,
                },
                tier5: {
                    padBuilt: Boolean(b.structures.some((s) => s.type === 'launch_complex')),
                    crawlerwayLinked: isCrawlerwayConnected(),
                    stage: (b.marsProgram && b.marsProgram.stage) || 0,
                    fuelLoaded: (b.marsProgram && b.marsProgram.fuelLoaded) || 0,
                    fuelRequired: MTV_CONFIG.fuelRequired,
                    launched: Boolean(b.marsProgram && b.marsProgram.launched),
                },
            },
        };
    }

    function updateMilestones(simHours) {
        const b = GameState.builder;
        const ms = ensureMilestonesObj();
        const res = b.resources;
        const sf = b.solarFlare || {};
        const exploredPct = getActiveExploredStats().pct;
        const logi = evaluateTierLogistics(b, logisticsGraph && logisticsGraph.stats);

        // Tier 1: Reveal 50% + positive O2 & Power for 48 lunar hours
        if (!ms.completed.includes('tier1')) {
            if (res.o2NetPerHr > 0 && res.powerNetKw > 0 && !res.brownout) {
                ms.tier1PositiveHours = Math.min(
                    TIER_TARGETS.tier1.positiveHours,
                    (ms.tier1PositiveHours || 0) + simHours
                );
            }
            if (
                exploredPct >= TIER_TARGETS.tier1.revealPct &&
                (ms.tier1PositiveHours || 0) >= TIER_TARGETS.tier1.positiveHours
            ) {
                completeMilestone(MILESTONE_DEFS[0]);
            }
            return;
        }

        // Tier 2: 4+ Colonists, Core 4 + Storage Tank, 96h zero warnings
        if (!ms.completed.includes('tier2')) {
            if (logi.tier2CoreReady && logi.zeroWarnings) {
                ms.tier2ClosedLoopHours = Math.min(
                    TIER_TARGETS.tier2.closedLoopHours,
                    (ms.tier2ClosedLoopHours || 0) + simHours
                );
            }
            if (
                (ms.tier2ClosedLoopHours || 0) >= TIER_TARGETS.tier2.closedLoopHours &&
                (res.colonists || 0) >= TIER_TARGETS.tier2.colonists
            ) {
                completeMilestone(MILESTONE_DEFS[1]);
            }
            return;
        }

        // Tier 3: 6+ Colonists, Comms Relay, all 3 Storage Tanks, 15+ connected roads, 96h stable
        if (!ms.completed.includes('tier3')) {
            if (logi.tier3GridReady) {
                ms.tier3StableHours = Math.min(
                    TIER_TARGETS.tier3.stableHours,
                    (ms.tier3StableHours || 0) + simHours
                );
            }
            if (
                logi.relayBuilt &&
                logi.hasSilo &&
                logi.hasWaterTank &&
                logi.hasO2Tank &&
                logi.connectedRoads >= TIER_TARGETS.tier3.linkedRoads &&
                (ms.tier3StableHours || 0) >= TIER_TARGETS.tier3.stableHours &&
                (res.colonists || 0) >= TIER_TARGETS.tier3.colonists
            ) {
                completeMilestone(MILESTONE_DEFS[2]);
            }
            return;
        }

        // Tier 4: 65% reveal on 50x50, 8+ Colonists, 3+ flares, 1000t Regolith, 400t Ice, 250t Water
        if (!ms.completed.includes('tier4')) {
            if (
                (b.activeTier || 1) >= 4 &&
                exploredPct >= TIER_TARGETS.tier4.revealPct &&
                (res.colonists || 0) >= TIER_TARGETS.tier4.colonists &&
                (sf.flaresSurvived || 0) >= TIER_TARGETS.tier4.flaresSurvived &&
                (res.regolith || 0) >= TIER_TARGETS.tier4.regolith &&
                (res.ice || 0) >= TIER_TARGETS.tier4.ice &&
                (res.water || 0) >= TIER_TARGETS.tier4.water
            ) {
                completeMilestone(MILESTONE_DEFS[3]);
            }
        }
    }

    function markMilestonesSeen() {
        const ms = ensureMilestonesObj();
        if (ms.unseenCount > 0) {
            ms.unseenCount = 0;
            GameState.emit('BUILDER_UPDATED');
        }
    }

    function ensureMemosObj() {
        const b = GameState.builder;
        if (!b.memos || typeof b.memos !== 'object') {
            b.memos = {
                readIds: [],
                autoShownIds: [],
                pendingAutoOpenId: null,
            };
        }
        if (!Array.isArray(b.memos.readIds)) b.memos.readIds = [];
        if (!Array.isArray(b.memos.autoShownIds)) b.memos.autoShownIds = [];
        return b.memos;
    }

    function getCommsState() {
        const ms = ensureMilestonesObj();
        const memos = ensureMemosObj();
        const unlocked = getUnlockedMemos(ms.completed);
        const readSet = new Set(memos.readIds);
        const unreadCount = unlocked.filter((m) => !readSet.has(m.id)).length;
        return {
            unlocked,
            readIds: memos.readIds,
            unreadCount,
            pendingAutoOpenId: memos.pendingAutoOpenId || null,
        };
    }

    function markMemoRead(memoId) {
        if (!memoId) return;
        const memos = ensureMemosObj();
        let changed = false;
        if (!memos.readIds.includes(memoId)) {
            memos.readIds.push(memoId);
            changed = true;
        }
        if (!memos.autoShownIds.includes(memoId)) {
            memos.autoShownIds.push(memoId);
            changed = true;
        }
        if (memos.pendingAutoOpenId === memoId) {
            memos.pendingAutoOpenId = null;
            changed = true;
        }
        if (changed) {
            GameState.emit('BUILDER_UPDATED');
            ActiveSave.save('memo-read');
        }
    }

    function consumePendingMemo() {
        const b = GameState.builder;
        if (!b || !b.initialized || b.zoomAnim < 0.98) return null;
        const memos = ensureMemosObj();
        const id = memos.pendingAutoOpenId;
        if (!id) return null;
        memos.pendingAutoOpenId = null;
        if (!memos.autoShownIds.includes(id)) {
            memos.autoShownIds.push(id);
        }
        return id;
    }

    function expandPerimeter(explicitTier = null, silent = false) {
        const b = GameState.builder;
        const ms = ensureMilestonesObj();
        const currentTier = clampPerimeterTier(b.activeTier || 1);
        const nextTier =
            explicitTier !== null
                ? clampPerimeterTier(explicitTier)
                : Math.min(MAX_PERIMETER_TIER, currentTier + 1);

        if (nextTier <= currentTier) {
            const curBounds = getActiveBounds(currentTier);
            if (!silent) {
                GameState.showToast(
                    `PERIMETER AT TIER ${currentTier} (${curBounds.size}×${curBounds.size})`,
                    currentTier >= MAX_PERIMETER_TIER
                        ? 'Colony telemetry grid is already operating at full 60×60 range.'
                        : `Tier ${nextTier} perimeter is already unlocked.`,
                    'cyan',
                    3.5
                );
            }
            return false;
        }

        // Manual Comms Relay expansion check
        if (explicitTier === null) {
            if (b.nightModeEnabled) {
                AudioFX.playAlert();
                GameState.showToast(
                    'COMMS RELAY PAUSED · NIGHT MODE',
                    'Stand down Night Mode to expand the perimeter.',
                    'amber',
                    4.5
                );
                return false;
            }
            const relay = b.structures.find((s) => s.type === 'comms_relay');
            if (!relay) {
                AudioFX.playAlert();
                GameState.showToast(
                    'COMMS RELAY REQUIRED',
                    'Unlock at Milestone Tier 2 and construct a Comms Relay before expanding the perimeter.',
                    'amber',
                    4.5
                );
                return false;
            }
            if (relay.understaffed) {
                AudioFX.playAlert();
                GameState.showToast(
                    'COMMS RELAY UNDERSTAFFED — NEED CREW',
                    'Ship additional Colonists from Earth Resupply to staff the Comms Relay before expanding the perimeter.',
                    'amber',
                    4.8
                );
                return false;
            }
        }

        b.activeTier = nextTier;
        const bounds = getActiveBounds(nextTier);
        ms.gridExpanded = nextTier >= 2;
        b.camera.minZoom = nextTier >= 4 ? 0.22 : nextTier >= 2 ? 0.30 : 0.36;
        clampCameraPan();
        computeView(viewW, viewH, viewDpr);

        const hubPos = getLanderCenter();
        b.ripples.push({ x: hubPos.x, y: hubPos.y, age: 0, maxAge: 1.8, color: '#a78bfa' });
        AudioFX.playAllRestored();

        if (!silent) {
            GameState.showToast(
                `PERIMETER EXPANDED · TIER ${nextTier} (${bounds.size}×${bounds.size} SECTOR)`,
                `Telemetry clearance widened to coordinates ${bounds.min}..${bounds.max}. Existing structures and terrain remain anchored in place.`,
                'emerald',
                6.5
            );
            GameState.emit('BUILDER_UPDATED');
            ActiveSave.save(`expand-perimeter-t${nextTier}`);
        }

        return true;
    }

    function recalcColonyBudgets() {
        const b = GameState.builder;
        const prof = getProfile();
        const res = b.resources;
        const sf = b.solarFlare;
        const ms = ensureMilestonesObj();
        const safeMode = Boolean(sf && sf.safeModeEnabled);
        const nightMode = b.nightModeEnabled;

        // Pass 1: Determine Habitat bed capacity and operational crew bandwidth (3 modules per colonist; excludes Roads & Battery Banks)
        let totalHabBedsCount = 0;
        b.structures.forEach((s) => {
            if (s.type === 'habitat') totalHabBedsCount++;
        });

        res.colonistCap = 1 + totalHabBedsCount * BUILD_CATALOG.habitat.colonists;
        res.colonists = Math.max(0, Math.min(res.colonists, res.colonistCap));
        res.peakColonists = Math.max(res.peakColonists || 1, res.colonists);

        const staffCap = res.colonists * 3;
        let staffableModules = 0;
        let staffedModules = 0;
        let understaffedCount = 0;


        const STAFF_PRIORITY = {
            scrubber: 1,
            hydroponics: 1,
            ag_hangar: 1,
            habitat: 2,
            solar: 3,
            sinterer: 4,
            maintenance_bay: 5,
            comms_relay: 6,
            landing_pad: 7,
            launch_complex: 8,
        };
        const PASSIVE_TYPES = new Set([
            'battery',
            'substation',
            'silo',
            'water_tank',
            'o2_tank',
            'rover_garage',
        ]);
        const staffCandidates = [];

        b.structures.forEach((s) => {
            if (s.isLandmark || PASSIVE_TYPES.has(s.type)) {
                s.understaffed = false;
                return;
            }
            staffCandidates.push(s);
        });

        staffCandidates.sort(
            (a, c) => (STAFF_PRIORITY[a.type] || 99) - (STAFF_PRIORITY[c.type] || 99)
        );

        staffCandidates.forEach((s) => {
            staffableModules++;
            if (staffedModules < staffCap) {
                s.understaffed = false;
                staffedModules++;
            } else {
                s.understaffed = true;
                understaffedCount++;
            }
        });

        res.staffCap = staffCap;
        res.staffableModules = staffableModules;
        res.staffedModules = staffedModules;
        res.understaffedCount = understaffedCount;

        // Pass 1B: Sync all 7 storage caps & rebuild road/power-injection BFS
        ensureV2Resources(res, b);
        syncLogisticsGraph();

        // Pass 2: Sum output & load for staffed, powered modules only
        let activeHabCount = 0;
        let substationOnlineCount = 0;
        let siloCount = 0;
        let garageCount = 0;
        let waterTankCount = 0;
        let o2TankCount = 0;
        let agHangarEff = 0;
        let agHangarLoadCount = 0;
        let agIceO2Bonus = 0;
        let agIceFoodBonus = 0;
        let solarEff = 0;
        let batteryCapAdd = 0;
        let sintererEff = 0;
        let sintererLoadCount = 0;
        let scrubberEff = 0;
        let scrubberIceO2Bonus = 0;
        let scrubberLoadCount = 0;
        let hydroponicsEff = 0;
        let hydroIceO2Bonus = 0;
        let hydroIceFoodBonus = 0;
        let hydroLoadCount = 0;
        let relayCount = 0;
        let padCount = 0;
        let maintCount = 0;
        let launchComplexCount = 0;
        let iceExtractionPerHr = 0;
        let damagedCount = 0;
        let repairingCount = 0;

        b.structures.forEach((s) => {
            s.remoteRates = null;
            if (s.surgeDamaged) {
                damagedCount++;
                if (s.repairing) repairingCount++;
            }
            if (s.understaffed || s.lowVoltage) return;
            if (nightMode && s.type === 'sinterer') return;

            const wm = getWearMult(s);
            const { w: fw, h: fh } = getFootprintSize(s, BUILD_CATALOG);
            const remoteHaul = needsPhysicalHaulage(s);
            if (remoteHaul) {
                ensureStructHopper(s);
                s.hopperFull = getHopperTotal(s) >= getHopperCap(s) - 0.05;
            } else {
                s.hopperFull = false;
            }

            if (s.type === 'habitat') {
                activeHabCount++;
            } else if (s.type === 'substation') {
                if (!s.surgeDamaged && s.repeaterOnline) substationOnlineCount++;
            } else if (s.type === 'silo') {
                if (!s.surgeDamaged) siloCount++;
            } else if (s.type === 'water_tank') {
                if (!s.surgeDamaged) waterTankCount++;
            } else if (s.type === 'o2_tank') {
                if (!s.surgeDamaged) o2TankCount++;
            } else if (s.type === 'rover_garage') {
                if (!s.surgeDamaged) garageCount++;
            } else if (s.type === 'ag_hangar') {
                if (!s.surgeDamaged && (!s.hopperFull || remoteHaul)) {
                    if (!s.hopperFull) agHangarLoadCount++;
                    const iceAnom = getRevealedAnomalyNear(s.col, s.row, 'ice', fw, fh);
                    const o2Add = iceAnom ? (iceAnom.highYield ? 1.8 : 1.2) * wm : 0;
                    const foodAdd = iceAnom ? (iceAnom.highYield ? 2.4 : 1.5) * wm : 0;
                    const iceAdd = iceAnom ? (iceAnom.highYield ? 3.2 : 2.0) * wm : 0;
                    if (remoteHaul) {
                        s.remoteRates = {
                            regolith: 0,
                            ice: iceAdd,
                            o2: wm * BUILD_CATALOG.ag_hangar.o2PerHr + o2Add,
                            food: wm * BUILD_CATALOG.ag_hangar.foodPerHr + foodAdd,
                        };
                    } else {
                        agHangarEff += wm;
                        agIceO2Bonus += o2Add;
                        agIceFoodBonus += foodAdd;
                        iceExtractionPerHr += iceAdd;
                    }
                }
            } else if (s.type === 'solar') {
                solarEff += wm;
            } else if (s.type === 'battery') {
                batteryCapAdd += BUILD_CATALOG.battery.storageKwh * wm;
            } else if (s.type === 'comms_relay') {
                if (!s.surgeDamaged) relayCount++;
            } else if (s.type === 'landing_pad') {
                if (!s.surgeDamaged) padCount++;
            } else if (s.type === 'maintenance_bay') {
                if (!s.surgeDamaged) maintCount++;
            } else if (s.type === 'launch_complex') {
                if (!s.surgeDamaged) launchComplexCount++;
            } else if (s.type === 'sinterer') {
                if (!s.surgeDamaged && (!s.hopperFull || remoteHaul)) {
                    if (!s.hopperFull) sintererLoadCount++;
                    const veinAnom = getRevealedAnomalyNear(s.col, s.row, 'vein', fw, fh);
                    const veinMult = veinAnom ? (veinAnom.highYield ? 2.5 : 2.0) : 1.0;
                    const iceAnom = getRevealedAnomalyNear(s.col, s.row, 'ice', fw, fh);
                    const iceAdd = iceAnom ? (iceAnom.highYield ? 2.8 : 1.8) * wm : 0;
                    if (remoteHaul) {
                        s.remoteRates = {
                            regolith: wm * veinMult * BUILD_CATALOG.sinterer.regolithPerHr,
                            ice: iceAdd,
                            o2: 0,
                            food: 0,
                        };
                    } else {
                        sintererEff += wm * veinMult;
                        iceExtractionPerHr += iceAdd;
                    }
                }
            } else if (s.type === 'scrubber') {
                if (!s.surgeDamaged && (!s.hopperFull || remoteHaul)) {
                    if (!s.hopperFull) scrubberLoadCount++;
                    const iceAnom = getRevealedAnomalyNear(s.col, s.row, 'ice', fw, fh);
                    const o2Add = iceAnom ? (iceAnom.highYield ? 2.2 : 1.5) * wm : 0;
                    const iceAdd = iceAnom ? (iceAnom.highYield ? 3.8 : 2.4) * wm : 0;
                    if (remoteHaul) {
                        s.remoteRates = {
                            regolith: 0,
                            ice: iceAdd,
                            o2: wm * BUILD_CATALOG.scrubber.o2PerHr + o2Add,
                            food: 0,
                        };
                    } else {
                        scrubberEff += wm;
                        scrubberIceO2Bonus += o2Add;
                        iceExtractionPerHr += iceAdd;
                    }
                }
            } else if (s.type === 'hydroponics') {
                if (!s.surgeDamaged && (!s.hopperFull || remoteHaul)) {
                    if (!s.hopperFull) hydroLoadCount++;
                    const iceAnom = getRevealedAnomalyNear(s.col, s.row, 'ice', fw, fh);
                    const o2Add = iceAnom ? (iceAnom.highYield ? 0.9 : 0.6) * wm : 0;
                    const foodAdd = iceAnom ? (iceAnom.highYield ? 0.8 : 0.5) * wm : 0;
                    const iceAdd = iceAnom ? (iceAnom.highYield ? 2.4 : 1.5) * wm : 0;
                    if (remoteHaul) {
                        s.remoteRates = {
                            regolith: 0,
                            ice: iceAdd,
                            o2: wm * BUILD_CATALOG.hydroponics.o2PerHr + o2Add,
                            food: wm * BUILD_CATALOG.hydroponics.foodPerHr + foodAdd,
                        };
                    } else {
                        hydroponicsEff += wm;
                        hydroIceO2Bonus += o2Add;
                        hydroIceFoodBonus += foodAdd;
                        iceExtractionPerHr += iceAdd;
                    }
                }
            }
        });

        if (sf) sf.damagedCount = damagedCount;

        res.powerCapacityKwh = Math.round(60 + batteryCapAdd);
        if (res.powerStoredKwh > res.powerCapacityKwh) {
            res.powerStoredKwh = res.powerCapacityKwh;
        }

        b.dustEfficiency = b.inventory.dustFilters > 0 ? 0.97 : 0.84;
        const landerRtgKw = 2.5;
        const solarShieldMult = safeMode ? 0.3 : 1.0; // Safe Mode cuts Solar Array generation by 70%
        const solarGenKw =
            solarEff *
            BUILD_CATALOG.solar.powerKw *
            b.solarFactor *
            b.dustEfficiency *
            solarShieldMult;
        res.powerGenKw = landerRtgKw + solarGenKw;

        const habPowerMult = b.inventory.thermalBlankets > 0 ? 0.7 : 1.0;
        const habLoad = activeHabCount * Math.abs(BUILD_CATALOG.habitat.powerKw) * habPowerMult;
        const sinterLoad = safeMode
            ? 0
            : sintererLoadCount * Math.abs(BUILD_CATALOG.sinterer.powerKw);
        const scrubberLoad = scrubberLoadCount * Math.abs(BUILD_CATALOG.scrubber.powerKw);
        const hydroLoad = hydroLoadCount * Math.abs(BUILD_CATALOG.hydroponics.powerKw);
        const agHangarLoad = agHangarLoadCount * Math.abs(BUILD_CATALOG.ag_hangar.powerKw);
        const siloLoad = siloCount * Math.abs(BUILD_CATALOG.silo.powerKw);
        const waterTankLoad = waterTankCount * Math.abs(BUILD_CATALOG.water_tank.powerKw);
        const o2TankLoad = o2TankCount * Math.abs(BUILD_CATALOG.o2_tank.powerKw);
        const garageLoad = garageCount * Math.abs(BUILD_CATALOG.rover_garage.powerKw);
        const substationLoad = substationOnlineCount * Math.abs(BUILD_CATALOG.substation.powerKw);
        const relayLoad = nightMode ? 0 : relayCount * Math.abs(BUILD_CATALOG.comms_relay.powerKw);
        const padLoad = nightMode ? 0 : padCount * Math.abs(BUILD_CATALOG.landing_pad.powerKw);
        const maintLoad = safeMode || nightMode
            ? 0
            : maintCount * Math.abs(BUILD_CATALOG.maintenance_bay.powerKw);
        const launchComplexLoad = safeMode || nightMode
            ? 0
            : launchComplexCount * Math.abs(BUILD_CATALOG.launch_complex.powerKw);
        const mp = b.marsProgram;
        const cryoPumpLoad =
            !safeMode && !nightMode &&
                launchComplexCount > 0 &&
                mp &&
                mp.fuelingActive &&
                mp.stage >= 2 &&
                mp.fuelLoaded < MTV_CONFIG.fuelRequired &&
                (res.propellant || 0) > 0.05 &&
                isCrawlerwayConnected()
                ? 2.5
                : 0;
        const repairLoad = repairingCount * 1.2;
        const activeShieldDrawKw = safeMode ? 1.5 : 0; // Continuous -1.5 kW active shielding draw when Safe Mode is ON

        // Escalating difficulty: after Tier 2, lunar night / deep polar twilight increases bus battery drain by +25%
        const tier2Completed = ms.completed.includes('tier2');
        const isDeepNight =
            b.isNight || (prof.cycleMode === 'polar' && b.solarFactor < 0.8);
        const nightDrainMult = tier2Completed && isDeepNight ? 1.25 : 1.0;
        res.nightEscalationActive = nightDrainMult > 1.0;

        res.powerLoadKw =
            (habLoad + sinterLoad + scrubberLoad + hydroLoad + relayLoad + padLoad + maintLoad + repairLoad + launchComplexLoad + cryoPumpLoad + substationLoad + agHangarLoad + siloLoad + waterTankLoad + o2TankLoad + garageLoad) *
            nightDrainMult +
            activeShieldDrawKw;
        res.powerNetKw = res.powerGenKw - res.powerLoadKw;

        res.brownout = res.powerStoredKwh <= 0.1 && res.powerNetKw < 0;

        // Regolith & Ice production: Rich Vein boosts Sinterers; Ice Pockets boost Scrubbers/Hydroponics/Ice reserves
        const hypoxiaHalt = b.lifeSupport.hypoxiaActive || b.lifeSupport.colonyLost;
        const starvationMult = b.lifeSupport.starvationActive ? 0.5 : 1.0;
        res.regolithPerHr =
            res.brownout || hypoxiaHalt || safeMode
                ? 0.0
                : sintererEff * BUILD_CATALOG.sinterer.regolithPerHr * starvationMult;

        const baseIceTrickle = prof.iceO2Trickle * 1.2;
        res.icePerHr =
            res.brownout || hypoxiaHalt
                ? 0.0
                : (baseIceTrickle + (safeMode ? 0 : iceExtractionPerHr)) * starvationMult;

        // Water balance (Ice -> Liquid Water melting vs crew, agriculture & electrolysis draw)
        const hasIceToMelt = !res.brownout && (res.ice || 0) > 0.05;
        const tankMelt = safeMode ? 0 : waterTankCount * WATER_BALANCE.waterTankMeltPerHr;
        res.waterMeltPerHr = hasIceToMelt ? WATER_BALANCE.landerMeltPerHr + tankMelt : 0.0;
        res.waterDrainPerHr =
            res.colonists * WATER_BALANCE.colonistDrainPerHr +
            (res.brownout
                ? 0
                : hydroLoadCount * WATER_BALANCE.hydroWaterPerHr +
                agHangarLoadCount * WATER_BALANCE.agHangarWaterPerHr +
                scrubberLoadCount * WATER_BALANCE.scrubberWaterPerHr);
        res.waterNetPerHr = res.waterMeltPerHr - res.waterDrainPerHr;
        const waterDryMult = (res.water || 0) <= 0.05 && res.waterNetPerHr < 0 ? 0.5 : 1.0;

        // Active road-linked remote production (delivered in chunks by Cargo Rovers)
        const hasCargoFleet = Boolean(
            (b.cargoRover && b.cargoRover.unlocked) || (b.cargoFleetOwned || 0) > 0
        );
        let remoteO2PerHr = 0;
        let remoteFoodPerHr = 0;
        if (!res.brownout && hasCargoFleet) {
            b.structures.forEach((s) => {
                if (!s.remoteRates || !s.connectedToHub || s.hopperFull) return;
                const dryMult = s.type === 'ag_hangar' ? waterDryMult : 1.0;
                remoteO2PerHr += (s.remoteRates.o2 || 0) * dryMult;
                remoteFoodPerHr += (s.remoteRates.food || 0) * starvationMult * waterDryMult;
            });
        }

        // O2 balance (piped rate drives continuous tick; total rate drives HUD & milestones)
        const scrubberO2 = res.brownout
            ? 0.0
            : scrubberEff * BUILD_CATALOG.scrubber.o2PerHr + scrubberIceO2Bonus;
        const hydroO2 = res.brownout
            ? 0.0
            : hydroponicsEff * BUILD_CATALOG.hydroponics.o2PerHr + hydroIceO2Bonus;
        const agO2 = res.brownout
            ? 0.0
            : (agHangarEff * BUILD_CATALOG.ag_hangar.o2PerHr + agIceO2Bonus) * waterDryMult;
        const o2Income = 0.6 + prof.iceO2Trickle + scrubberO2 + hydroO2 + agO2;
        const o2Drain = activeHabCount * Math.abs(BUILD_CATALOG.habitat.o2PerHr);
        const canElectrolyzeIce =
            !res.brownout && !safeMode && scrubberLoadCount > 0 && (res.ice || 0) > 0.05;
        const iceElectrolysisO2 = canElectrolyzeIce ? scrubberLoadCount * 2.4 : 0;
        res.propellantNetPerHr = canElectrolyzeIce ? scrubberLoadCount * 1.5 : 0;
        res.o2PipedNetPerHr = o2Income + iceElectrolysisO2 - o2Drain;
        res.o2NetPerHr = res.o2PipedNetPerHr + remoteO2PerHr;

        // Food balance (Hydroponic Domes + Tier 3 3x2 Ag Hangars)
        const hydroFood = res.brownout
            ? 0.0
            : (hydroponicsEff * BUILD_CATALOG.hydroponics.foodPerHr + hydroIceFoodBonus) *
            starvationMult *
            waterDryMult;
        const agFood = res.brownout
            ? 0.0
            : (agHangarEff * BUILD_CATALOG.ag_hangar.foodPerHr + agIceFoodBonus) *
            starvationMult *
            waterDryMult;
        const foodDrain = res.colonists * 0.35;
        res.foodPipedNetPerHr = hydroFood + agFood - foodDrain;
        res.foodNetPerHr = res.foodPipedNetPerHr + remoteFoodPerHr;
        const hunkerProf =
            HUNKER_SITE_PROFILES[b.siteId] || HUNKER_SITE_PROFILES['south-pole-rim'];
        const coolBase = hunkerProf ? hunkerProf.coolRateLowC : 2.4;
        const blanketCoolMult = b.inventory.thermalBlankets > 0 ? 0.62 : 1.0;
        const curTemp = typeof res.habitatTempC === 'number' ? res.habitatTempC : 20.0;

        if (res.brownout) {
            res.tempRatePerHr = -(coolBase * blanketCoolMult);
        } else if (curTemp < 20.0) {
            res.tempRatePerHr = 3.6;
        } else {
            res.tempRatePerHr = 0.0;
        }
    }

    function initColony(site, initialPayload, precisionMode, beaconPlaced, beaconCoords) {
        const b = GameState.builder;
        roverPathLayouts = new WeakMap();
        const prof =
            COLONY_SITE_PROFILES[(site && site.id) || 'south-pole-rim'] ||
            COLONY_SITE_PROFILES['south-pole-rim'];

        b.initialized = true;
        b.siteId = site ? site.id : 'south-pole-rim';
        ActiveSave.markFreshLZ01Started(b.siteId);
        b.activeTier = 1;
        b.cols = WORLD_SIZE;
        b.rows = WORLD_SIZE;
        b.landerCol = WORLD_CENTER;
        b.landerRow = WORLD_CENTER;
        b.craters = generateWorldCraters(b.siteId);
        b.zoomAnim = 0;
        b.camera = {
            panX: 0,
            panY: 0,
            zoom: 1.0,
            targetZoom: 1.0,
            minZoom: 0.36,
            maxZoom: 2.15,
        };
        b.speed = 1;
        b.paused = false;
        b.solarHours = 12;
        b.solarFactor = prof.maxSolar;
        b.isNight = false;
        b.nightModeEnabled = false;
        b.selectedTool = null;
        b.hoverTile = null;
        b.selectedTile = null;

        b.inventory = {
            habitatKits: 0,
            solarKits: 0,
            batteryKits: 0,
            botParts: 0,
            scrubberKits: 0,
            hydroponicsKits: 0,
            cargoRovers: 0,
            o2Tanks: 0,
            mreRations: 0,
            dustFilters: 0,
            thermalBlankets: 0,
        };

        const landerPwrPct = Math.max(25, GameState.hunker.power || 75);
        const landerO2Pct = Math.max(30, GameState.hunker.o2 || 80);

        b.resources = {
            regolith: 25.0,
            regolithPerHr: 0.0,
            ice: 20.0,
            icePerHr: 0.0,
            powerStoredKwh: (landerPwrPct / 100) * 60,
            powerCapacityKwh: 60,
            powerGenKw: 2.5,
            powerLoadKw: 0,
            powerNetKw: 2.5,
            brownout: false,
            nightEscalationActive: false,
            o2Units: Math.round((landerO2Pct / 100) * 160),
            o2MaxUnits: 160,
            o2NetPerHr: 0.6 + prof.iceO2Trickle,
            foodUnits: 100,
            foodMaxUnits: 120,
            foodNetPerHr: -0.35,
            colonists: 1,
            colonistCap: 1,
            peakColonists: 1,
            staffedModules: 0,
            staffableModules: 0,
            staffCap: 3,
            understaffedCount: 0,
            habitatTempC: 20.0,
            tempRatePerHr: 0.0,
            propellant: 0,
            propellantNetPerHr: 0,
        };

        b.lifeSupport = {
            lowO2Warned: false,
            hypoxiaActive: false,
            graceDurationSec: 20,
            graceRemainingSec: 20,
            casualtyIntervalSec: 10,
            casualtyTimerSec: 10,
            lowFoodWarned: false,
            starvationActive: false,
            starvationGraceSec: 30,
            starvationGraceRemainingSec: 30,
            starvationCasualtyIntervalSec: 15,
            starvationCasualtyTimerSec: 15,
            alarmTimerSec: 0,
            colonyLost: false,
            lossCause: null,
            lostAtMetSeconds: 0,
            lowTempWarned: false,
            hypothermiaActive: false,
            hypothermiaGraceSec: 20,
            hypothermiaGraceRemainingSec: 20,
            hypothermiaCasualtyTimerSec: 10,
        };

        b.milestones = {
            completed: [],
            awards: [],
            unseenCount: 0,
            tier1PositiveHours: 0,
            tier2ClosedLoopHours: 0,
            commsRelayUnlocked: false,
            gridExpanded: false,
            fastChargeUnlocked: false,
            maintenanceBayUnlocked: false,
        };

        b.memos = {
            readIds: [],
            autoShownIds: [],
            pendingAutoOpenId: 'memo_init',
        };

        b.selectedStructureId = null;

        // Initialize the 20x20 grid and anomalies outside the symmetric 8x8 Hub reveal.
        b.revealed = new Uint8Array(b.cols * b.rows);
        b.tiles = Array.from({ length: b.cols * b.rows }, () => ({ isPrepped: false }));
        b.sitePrepJobs = [];
        b.craterGradeJobs = [];
        b.milestones.tier3StableHours = 0;
        b.revealedCount = 0;
        b.wreckageScannedCount = 0;
        b.anomalies = generateAnomalies(b.siteId);
        b.roads = [];
        b.supplyPods = [];
        b.podMarkers = [];
        // Union of radius-3 squares around each Hub tile forms the symmetric 8x8 reveal.
        getOccupiedTiles(b.landerCol, b.landerRow, 2, 2).forEach(({ col, row }) => {
            revealSquare(col, row, 3);
        });

        // Core landmarks inside initial 8x8 revealed zone
        b.structures = [
            { id: 'lm-lander', type: 'lander', col: b.landerCol, row: b.landerRow, w: 2, h: 2, isLandmark: true, label: 'LUNAR LANDER HUB' },
            { id: 'lm-miner', type: 'mining-bot', col: b.landerCol - 2, row: b.landerRow + 2, isLandmark: true, label: 'MINING BOT (MNR-01)' },
            { id: 'lm-comms', type: 'comms-dish', col: b.landerCol + 2, row: b.landerRow - 2, isLandmark: true, label: 'HIGH-GAIN COMMS (HGA-04)' },
        ];

        const podPos = pickPodTile(
            precisionMode || 'standard',
            Boolean(beaconPlaced),
            false,
            beaconCoords || null,
            true
        );
        if (podPos) setPodTarget(podPos);
        else {
            b.podCol = b.landerCol;
            b.podRow = b.landerRow;
        }

        // Initialize SRV-02 stowed inside the Lander's integrated shelter.
        const botParkCol = b.landerCol;
        const botParkRow = b.landerRow;
        const botStart = getLanderCenter();
        b.surveyBot = {
            x: botStart.x,
            y: botStart.y,
            col: botParkCol,
            row: botParkRow,
            facing: -Math.PI * 0.75,
            targetCol: null,
            targetRow: null,
            state: 'IDLE',
            homeBuildingId: LANDER_SHELTER_ID,
            dockedBuildingId: LANDER_SHELTER_ID,
            dockTargetBuildingId: null,
            batteryPct: ROVER_TUNING.batteryCapacityPct,
            emergencyDocked: false,
            dockElapsedSec: 0,
            scanProgress: 0,
            scanDuration: 4.0,
            rechargeDuration: 25.0,
            rechargeRemaining: 0,
            needsRechargeAfterReturn: false,
            haulPodId: null,
            carryingPod: null,
            loadProgress: 0,
            radiationFault: false,
            faultRepairing: false,
            faultRepairProgress: 0,
            tracks: [],
            pulseActive: false,
            pulseAge: 0,
            pulseX: botStart.x,
            pulseY: botStart.y,
        };

        const cargoParkCol = b.landerCol;
        const cargoParkRow = b.landerRow;
        const cargoStart = getLanderCenter();
        b.cargoFleetOwned = 0;
        b.cargoRovers = [];
        b.cargoRover = {
            unlocked: false,
            count: 0,
            x: cargoStart.x,
            y: cargoStart.y,
            col: cargoParkCol,
            row: cargoParkRow,
            facing: -Math.PI * 0.25,
            targetCol: null,
            targetRow: null,
            state: 'IDLE',
            homeBuildingId: LANDER_SHELTER_ID,
            dockedBuildingId: LANDER_SHELTER_ID,
            dockTargetBuildingId: null,
            batteryPct: ROVER_TUNING.batteryCapacityPct,
            emergencyDocked: false,
            dockElapsedSec: 0,
            haulPodId: null,
            carryingPod: null,
            loadProgress: 0,
            radiationFault: false,
            faultRepairing: false,
            faultRepairProgress: 0,
            tracks: [],
        };

        b.repairBot = {
            active: false,
            x: 0,
            y: 0,
            col: b.landerCol,
            row: b.landerRow,
            facing: 0,
            targetCol: null,
            targetRow: null,
            targetStructId: null,
            state: 'STANDBY',
            repairProgress: 0,
            repairDuration: 2.5,
            onRoad: false,
            tracks: [],
        };

        b.ripples = [];
        b.floatTexts = [];
        b.dustPuffs = [];
        b.shakeTime = 0;
        b.roverUpgradeTier = 0;
        b.marsProgram = {
            stage: 0,
            fuelLoaded: 0,
            fuelingActive: false,
            launching: false,
            launchAnim: 0,
            launched: false,
            launchedAtMet: 0,
        };
        b.resupply = {
            state: podPos ? 'ALIGNING' : 'IN_TRANSIT',
            alignDurationSec: prof.alignDurationSec,
            openDurationSec: prof.openWindowSec,
            timeRemainingSec: prof.alignDurationSec,
            transitDurationSec: prof.podTransitSec,
            transitRemainingSec: 0,
            landingAnim: podPos ? 1 : 0,
            pendingPayload: podPos ? null : { ...(initialPayload || {}) },
            pendingPrecision: precisionMode || 'standard',
            pendingGuidedByPad: false,
            deliveryCount: podPos ? 1 : 0,
        };

        // Initialize periodic Solar Flare (CME) weather cycle.
        b.solarFlare = {
            state: 'CLEAR',
            phase4ElapsedSec: 0,
            nextFlareInSec: randomHazardInterval(
                HAZARD_TUNING.FLARE_CLEAR_GAP_MIN_SEC,
                HAZARD_TUNING.FLARE_CLEAR_GAP_MAX_SEC
            ),
            phaseRemainingSec: 0,
            phaseDurationSec: 0,
            warningDurationSec: HAZARD_TUNING.FLARE_WARNING_DURATION_SEC,
            stormDurationSec: HAZARD_TUNING.FLARE_BASE_STORM_DURATION_SEC,
            safeModeEnabled: false,
            surgeApplied: false,
            damagedCount: 0,
            flareCount: 0,
            flaresSurvived: 0,
            intensityLevel: 1.0,
            audioCueTimer: 0,
        };
        b.hazardDirector = {
            activeHazard: null,
            nextMicrometeoriteInSec: randomHazardInterval(
                HAZARD_TUNING.MICROMETEORITE_INTERVAL_MIN_SEC,
                HAZARD_TUNING.MICROMETEORITE_INTERVAL_MAX_SEC
            ),
            micrometeoriteAlertRemainingSec: 0,
            lastMicrometeorite: null,
        };

        // Spawn Launch #1 Supply Pod physically on its landing tile (auto-unloads in 3s if adjacent via Precision Drop, else awaits retrieval!)
        const initialPod = podPos && spawnLandedSupplyPod(
            b.podCol,
            b.podRow,
            initialPayload,
            precisionMode || 'standard',
            1
        );
        lastLogisticsSig = '';
        ensureV2Resources(b.resources, b);
        ensureCargoFleet();
        autoMigrateDockedRoversToGarages();
        recalcColonyBudgets();
        terrainKey = '';
        computeView(viewW, viewH, viewDpr);
        if (initialPod) {
            GameState.showToast(
                initialPod.adjacentToLander
                    ? `SUPPLY POD #01 AT LANDER [${coordCode(b.podCol, b.podRow)}] · AUTO-UNLOADING`
                    : `SUPPLY POD #01 LANDED [${coordCode(b.podCol, b.podRow)}] · AWAITING RETRIEVAL`,
                initialPod.adjacentToLander
                    ? `Precision Drop adjacent to Lander — unloading automatically in 3s (${initialPod.summary}).`
                    : `${initialPod.precisionMode === 'precision' ? 'Precision' : 'Standard'} Drop at [${coordCode(b.podCol, b.podRow)}]. Tap the pulsing Supply Pod or click DISPATCH BOT TO RETRIEVE (${initialPod.summary}).`,
                initialPod.adjacentToLander ? 'cyan' : 'amber',
                7.2
            );
        } else {
            GameState.showToast(
                'SUPPLY POD HOLDING IN ORBIT',
                'No safe landing tile is available. Clear a tile to receive the initial cargo.',
                'amber',
                7.2
            );
        }
        GameState.emit('BUILDER_UPDATED');
    }

    function scheduleResupplyDelivery(quantities, precisionMode) {
        const b = GameState.builder;
        const prof = getProfile();
        const mode = precisionMode || GameState.manifest.precisionMode || 'standard';

        if (b.resupply.state === 'IN_TRANSIT') {
            GameState.showToast('POD ALREADY IN TRANSIT', 'Wait for the current delivery to land.', 'amber', 4.5);
            return false;
        }
        const nextPodPos = pickPodTile(mode, GameState.hunker.beaconPlaced, true, null);
        if (!nextPodPos) {
            GameState.showToast('NO SAFE LANDING SITE', 'Clear a tile before chartering a resupply.', 'amber', 5);
            return false;
        }
        GameState.rocketsChartered = (GameState.rocketsChartered || 1) + 1;
        setPodTarget(nextPodPos);

        b.resupply.pendingPayload = { ...quantities };
        b.resupply.pendingPrecision = mode;
        b.resupply.pendingGuidedByPad = Boolean(nextPodPos.guidedByPad);
        b.resupply.state = 'IN_TRANSIT';
        b.resupply.transitDurationSec = prof.podTransitSec;
        b.resupply.transitRemainingSec = prof.podTransitSec;
        b.resupply.landingAnim = 0;

        const totals = GameState.getManifestTotals();
        const dropCode = coordCode(b.podCol, b.podRow);
        const dropLabel = nextPodPos.guidedByPad
            ? 'Landing Pad Guided Drop (0 kg penalty)'
            : mode === 'precision'
                ? 'Precision Drop'
                : 'Standard Drop';
        GameState.showToast(
            'EARTH RESUPPLY CHARTERED · POD INBOUND',
            `Rocket launched (${totals.massKg} kg · ${totals.volumeM3.toFixed(1)} m³). ${dropLabel} targeting [${dropCode}] in ${prof.podTransitSec}s.`,
            'cyan',
            5.5
        );
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save('launch');
        return true;
    }

    function isBotInSafeZone() {
        return Boolean(GameState.builder.surveyBot.dockedBuildingId);
    }

    function triggerElectronicsSurge() {
        const b = GameState.builder;
        const sf = b.solarFlare;
        sf.surgeApplied = true;
        const intensity = Math.max(1.0, Number(sf.intensityLevel) || 1.0);

        // Unshielded CME impact deals immediate radiation/thermal wear to all wearable structures
        b.structures.forEach((s) => {
            if (isWearableStruct(s)) {
                const wearHit = Math.round(
                    (HAZARD_TUNING.UNSHIELDED_STRUCTURE_WEAR_MIN +
                        Math.random() *
                            (HAZARD_TUNING.UNSHIELDED_STRUCTURE_WEAR_MAX -
                                HAZARD_TUNING.UNSHIELDED_STRUCTURE_WEAR_MIN)) *
                        intensity
                );
                s.condition = Math.max(5, getStructCondition(s) - wearHit);
            }
        });

        const eligible = b.structures.filter(
            (s) => HAZARD_TUNING.CME_TRIP_ELIGIBLE_TYPES.includes(s.type) && !s.surgeDamaged
        );
        if (eligible.length === 0) {
            recalcColonyBudgets();
            return 0;
        }

        const tripChance = Math.min(
            HAZARD_TUNING.SURGE_TRIP_MAX_CHANCE,
            HAZARD_TUNING.SURGE_TRIP_BASE_CHANCE +
                (intensity - 1) * HAZARD_TUNING.SURGE_TRIP_PER_INTENSITY
        );
        const tripped = [];
        eligible.forEach((s) => {
            if (Math.random() < tripChance) tripped.push(s);
        });
        if (tripped.length === 0) {
            tripped.push(eligible[Math.floor(Math.random() * eligible.length)]);
        }

        tripped.forEach((s) => {
            s.surgeDamaged = true;
            s.hazardDamageSource = 'CME';
            s.repairing = false;
            s.repairProgress = 0;
            const pos = tileCenter(s.col, s.row);
            b.ripples.push({ x: pos.x, y: pos.y, age: 0, maxAge: 1.35, color: '#f59e0b' });
        });

        recalcColonyBudgets();
        return tripped.length;
    }

    function triggerMicrometeoriteImpact() {
        const b = GameState.builder;
        const director = b.hazardDirector;
        const targets = b.structures.filter(isWearableStruct);
        director.nextMicrometeoriteInSec = randomHazardInterval(
            HAZARD_TUNING.MICROMETEORITE_INTERVAL_MIN_SEC,
            HAZARD_TUNING.MICROMETEORITE_INTERVAL_MAX_SEC
        );
        if (targets.length === 0) return false;

        const struct = targets[Math.floor(Math.random() * targets.length)];
        const wearHit = Math.round(
            HAZARD_TUNING.MICROMETEORITE_CONDITION_WEAR_MIN +
                Math.random() *
                    (HAZARD_TUNING.MICROMETEORITE_CONDITION_WEAR_MAX -
                        HAZARD_TUNING.MICROMETEORITE_CONDITION_WEAR_MIN)
        );
        struct.condition = Math.max(0, getStructCondition(struct) - wearHit);

        let tripped = false;
        let evacuatedRovers = 0;
        if (
            !struct.surgeDamaged &&
            HAZARD_TUNING.MICROMETEORITE_TRIP_ELIGIBLE_TYPES.includes(struct.type) &&
            Math.random() < HAZARD_TUNING.MICROMETEORITE_LOCAL_TRIP_CHANCE
        ) {
            struct.surgeDamaged = true;
            struct.hazardDamageSource = 'MICROMETEORITE';
            struct.repairing = false;
            struct.repairProgress = 0;
            tripped = true;
            if (struct.type === 'rover_garage') {
                evacuatedRovers = evacuateGarageRovers(struct);
            }
        }

        const pos = tileCenter(struct.col, struct.row);
        b.ripples.push({ x: pos.x, y: pos.y, age: 0, maxAge: 1.35, color: '#f59e0b' });
        director.activeHazard = 'MICROMETEORITE';
        director.micrometeoriteAlertRemainingSec =
            HAZARD_TUNING.MICROMETEORITE_ALERT_DURATION_SEC;
        director.lastMicrometeorite = {
            structureId: struct.id,
            structureType: struct.type,
            col: struct.col,
            row: struct.row,
            condition: struct.condition,
            tripped,
            evacuatedRovers,
        };
        recalcColonyBudgets();

        const spec = BUILD_CATALOG[struct.type];
        const impactTitle = tripped
            ? `MICROMETEORITE IMPACT · ${spec ? spec.name.toUpperCase() : 'STRUCTURE'} TRIPPED`
            : `MICROMETEORITE IMPACT · ${spec ? spec.name.toUpperCase() : 'STRUCTURE'} WORN`;
        const impactNotes = [
            `${wearHit} condition points lost at [${coordCode(struct.col, struct.row)}].`,
            tripped ? 'Local breaker trip; manual repair is available immediately.' : '',
            evacuatedRovers > 0
                ? `${evacuatedRovers} rover${evacuatedRovers === 1 ? '' : 's'} evacuated from the Garage.`
                : '',
        ].filter(Boolean);
        GameState.showToast(impactTitle, impactNotes.join(' '), tripped ? 'amber' : 'cyan', 6.0);
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save('autosave');
        return true;
    }

    function isSafeModeOn() {
        const sf = GameState.builder.solarFlare;
        return Boolean(sf && sf.safeModeEnabled);
    }

    function isNightModeShed(type) {
        return Boolean(
            GameState.builder.nightModeEnabled &&
            ['sinterer', 'comms_relay', 'landing_pad', 'maintenance_bay', 'launch_complex'].includes(type)
        );
    }

    function recallBotsForSafeMode() {
        const b = GameState.builder;
        const bot = b.surveyBot;
        let recalledAny = false;

        if (b.selectedTool === 'survey') {
            b.selectedTool = null;
        }

        if (bot && !bot.radiationFault && !bot.dockedBuildingId) {
            if ((bot.state === 'HAULING_OUT' || bot.state === 'LOADING_POD') && bot.haulPodId) {
                const pod = b.supplyPods.find((p) => p.id === bot.haulPodId);
                if (pod && pod.status === 'ASSIGNED') {
                    pod.status = 'AWAITING_RETRIEVAL';
                    pod.assignedBot = null;
                }
                bot.haulPodId = null;
                bot.loadProgress = 0;
            }
            if (
                bot.state === 'MOVING' ||
                bot.state === 'SCANNING' ||
                bot.state === 'HAULING_OUT' ||
                bot.state === 'LOADING_POD' ||
                (bot.state === 'IDLE' && !isBotInSafeZone())
            ) {
                setRoverReturnTarget(createRoverAdapter('survey', bot));
                bot.scanProgress = 0;
                bot.needsRechargeAfterReturn = false;
                recalledAny = true;
            }
        }

        ensureCargoFleet().forEach((cr) => {
            if (cr.radiationFault) return;
            if ((cr.state === 'HAULING_OUT' || cr.state === 'LOADING_POD') && cr.haulPodId) {
                const pod = b.supplyPods.find((p) => p.id === cr.haulPodId);
                if (pod && pod.status === 'ASSIGNED') {
                    pod.status = 'AWAITING_RETRIEVAL';
                    pod.assignedBot = null;
                }
                cr.haulPodId = null;
                cr.loadProgress = 0;
            }
            if (
                cr.state === 'HAULING_OUT' ||
                cr.state === 'LOADING_POD' ||
                cr.state === 'RES_TO_PICKUP' ||
                cr.state === 'RES_LOADING' ||
                cr.state === 'RES_TO_DROPOFF' ||
                cr.state === 'RES_UNLOADING' ||
                (cr.state === 'IDLE' && !isCargoRoverInSafeZone(cr))
            ) {
                cr.haulJob = null;
                cr.loadProgress = 0;
                setRoverReturnTarget(createRoverAdapter('cargo', cr));
                recalledAny = true;
            }
        });

        return recalledAny;
    }

    function toggleSafeMode(forceVal) {
        const b = GameState.builder;
        if (!b.initialized || b.lifeSupport.colonyLost) return;
        const sf = b.solarFlare;
        const next = typeof forceVal === 'boolean' ? forceVal : !sf.safeModeEnabled;
        if (next === sf.safeModeEnabled) return;

        if (next) b.nightModeEnabled = false;
        sf.safeModeEnabled = next;
        AudioFX.playSafeModeToggle(next);

        let recalledBots = false;
        if (next) {
            recalledBots = recallBotsForSafeMode();
        }

        // Disabling Safe Mode mid-storm exposes unshielded production modules!
        if (!next && sf.state === 'ACTIVE' && !sf.surgeApplied) {
            const trippedCount = triggerElectronicsSurge();
            recalcColonyBudgets();
            GameState.showToast(
                'SAFE MODE DISENGAGED DURING CME STORM',
                trippedCount > 0
                    ? `Unshielded grid hit by radiation surge! ${trippedCount} production module${trippedCount > 1 ? 's' : ''} tripped offline — tap flashing wrench to repair after storm.`
                    : 'Grid shield dropped during active CME radiation. Solar Arrays restored.',
                trippedCount > 0 ? 'crimson' : 'amber',
                6.0
            );
        } else {
            recalcColonyBudgets();
            GameState.showToast(
                next ? 'SAFE MODE ENGAGED · GRID SHIELDED' : 'SAFE MODE DISENGAGED · NOMINAL GRID',
                next
                    ? `Shield grid active (−1.5 kW draw, Solar −70%, Sinterers halted). ${recalledBots ? 'Active rovers recalled to Lander Hub, ' : ''}new rover dispatches locked & SRV-02 recharging paused.`
                    : 'Full Solar Array output, Regolith Sinterers, rover dispatches, and SRV-02 recharging restored.',
                next ? 'cyan' : 'emerald',
                5.0
            );
        }
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save('safemode');
    }

    function toggleNightMode() {
        const b = GameState.builder;
        if (!b.initialized || b.lifeSupport.colonyLost) return;
        const next = !b.nightModeEnabled;
        if (next && (!b.isNight || getProfile().cycleMode === 'polar' || !b.solarFlare || b.solarFlare.state !== 'CLEAR')) {
            GameState.showToast(
                'NIGHT MODE UNAVAILABLE',
                'Night Mode requires lunar night and CLEAR solar weather. Use Safe Mode during solar alerts.',
                'amber',
                4.5
            );
            return;
        }
        if (next) b.solarFlare.safeModeEnabled = false;
        b.nightModeEnabled = next;
        recalcColonyBudgets();
        GameState.showToast(
            next ? 'NIGHT MODE ON · SHIELDS DOWN' : 'NIGHT MODE OFF',
            next
                ? 'Non-essential loads paused. The colony remains unshielded from CME surges.'
                : 'Non-essential loads restored when otherwise operational.',
            next ? 'amber' : 'emerald',
            4.5
        );
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save('autosave');
    }

    function startStructureRepair(struct) {
        const b = GameState.builder;
        const sf = b.solarFlare;
        const spec = BUILD_CATALOG[struct.type];
        const code = coordCode(struct.col, struct.row);

        if (sf.state === 'ACTIVE' && struct.hazardDamageSource !== 'MICROMETEORITE') {
            AudioFX.playAlert();
            GameState.showToast(
                `REPAIR HELD · CME STORM ACTIVE [${code}]`,
                `Wait for the active solar storm to subside before re-energizing ${spec ? spec.name : 'module'}.`,
                'amber',
                4.2
            );
            return;
        }

        if (struct.repairing) {
            const pct = Math.round((struct.repairProgress || 0) * 100);
            AudioFX.playStepTap();
            GameState.showToast(
                `REPAIR IN PROGRESS · ${spec ? spec.name.toUpperCase() : 'MODULE'} [${code}]`,
                `${struct.hazardDamageSource === 'MICROMETEORITE' ? 'Clearing impact breakers' : 'Clearing surge breakers'} (${pct}% complete · drawing 1.2 kW).`,
                'amber',
                3.2
            );
            return;
        }

        // Deduct small diagnostic power surge if battery has charge, then run 3.5s repair
        b.resources.powerStoredKwh = Math.max(0, b.resources.powerStoredKwh - 2.5);
        struct.repairing = true;
        struct.repairProgress = 0;
        recalcColonyBudgets();

        const pos = tileCenter(struct.col, struct.row);
        b.ripples.push({ x: pos.x, y: pos.y, age: 0, maxAge: 0.9, color: '#f59e0b' });
        AudioFX.playSelect();
        GameState.showToast(
            `${struct.hazardDamageSource === 'MICROMETEORITE' ? 'IMPACT' : 'SURGE'} REPAIR INITIATED · ${spec ? spec.name.toUpperCase() : 'MODULE'} [${code}]`,
            b.paused
                ? 'Diagnostic reset queued (−2.5 kWh pulse). Unpause to complete 3.5s restoration.'
                : `${struct.hazardDamageSource === 'MICROMETEORITE' ? 'Resetting impact-tripped breakers' : 'Resetting radiation-tripped breakers'} (−2.5 kWh pulse, 3.5s restoration).`,
            'amber',
            4.0
        );
        GameState.emit('BUILDER_UPDATED');
    }

    function startSurveyBotRepair() {
        const b = GameState.builder;
        const bot = b.surveyBot;
        const sf = b.solarFlare;

        if (!bot.radiationFault) return;
        if (sf.state === 'ACTIVE') {
            AudioFX.playAlert();
            GameState.showToast(
                'SRV-02 REBOOT BLOCKED · CME STORM ACTIVE',
                'Radiation flux too high for remote firmware reboot. Wait for storm to clear.',
                'amber',
                4.2
            );
            return;
        }
        if (bot.faultRepairing) {
            AudioFX.playStepTap();
            GameState.showToast(
                'SRV-02 REBOOTING',
                `Remote radiation-fault recovery ${Math.round((bot.faultRepairProgress || 0) * 100)}% complete.`,
                'amber',
                3.0
            );
            return;
        }

        bot.faultRepairing = true;
        bot.faultRepairProgress = 0;
        b.ripples.push({ x: bot.x, y: bot.y, age: 0, maxAge: 0.9, color: '#f59e0b' });
        AudioFX.playSelect();
        GameState.showToast(
            'SRV-02 REMOTE REBOOT INITIATED',
            b.paused
                ? 'Firmware recovery queued for SRV-02. Unpause to complete 2.5s reboot.'
                : 'Uploading clean telemetry stack to SRV-02 (2.5s recovery).',
            'amber',
            4.0
        );
        GameState.emit('BUILDER_UPDATED');
    }

    const LANDER_SHELTER_ID = 'lm-lander';

    function createRoverAdapter(kind, rover) {
        return {
            id: kind === 'survey' ? 'srv-02' : rover.id,
            kind,
            rover,
            get homeBuildingId() {
                return rover.homeBuildingId || LANDER_SHELTER_ID;
            },
            set homeBuildingId(value) {
                rover.homeBuildingId = value || LANDER_SHELTER_ID;
            },
            get dockedBuildingId() {
                return rover.dockedBuildingId || null;
            },
            set dockedBuildingId(value) {
                rover.dockedBuildingId = value || null;
            },
            get batteryPct() {
                return Number.isFinite(Number(rover.batteryPct))
                    ? Math.max(0, Math.min(ROVER_TUNING.batteryCapacityPct, Number(rover.batteryPct)))
                    : ROVER_TUNING.batteryCapacityPct;
            },
            set batteryPct(value) {
                rover.batteryPct = Math.max(
                    0,
                    Math.min(ROVER_TUNING.batteryCapacityPct, Number(value) || 0)
                );
            },
            get state() {
                return rover.state;
            },
            set state(value) {
                rover.state = value;
            },
            get isDocked() {
                return Boolean(rover.dockedBuildingId);
            },
            get chargeRatePctPerSimSecond() {
                return hasFastChargeUnlocked()
                    ? ROVER_TUNING.fastChargeRatePctPerSimSecond
                    : ROVER_TUNING.dockChargeRatePctPerSimSecond;
            },
        };
    }

    function getRoverAdapters() {
        const b = GameState.builder;
        const adapters = [];
        if (b.surveyBot) adapters.push(createRoverAdapter('survey', b.surveyBot));
        if (Array.isArray(b.cargoRovers)) {
            b.cargoRovers.forEach((rover) => {
                if (rover) adapters.push(createRoverAdapter('cargo', rover));
            });
        }
        return adapters;
    }

    function getShelters() {
        const b = GameState.builder;
        const lander = (b.structures || []).find((s) => s.id === LANDER_SHELTER_ID);
        const garages = (b.structures || [])
            .filter((s) => s.type === 'rover_garage')
            .sort((a, c) => String(a.id).localeCompare(String(c.id)));
        return [
            ...(lander
                ? [{
                      id: LANDER_SHELTER_ID,
                      structure: lander,
                      capacity: 2,
                      col: lander.col,
                      row: lander.row,
                      isLander: true,
                  }]
                : [{
                      id: LANDER_SHELTER_ID,
                      structure: null,
                      capacity: 2,
                      col: b.landerCol,
                      row: b.landerRow,
                      isLander: true,
                  }]),
            ...garages.map((structure) => ({
                id: structure.id,
                structure,
                capacity: 3,
                col: structure.col,
                row: structure.row,
                isLander: false,
            })),
        ];
    }

    function getShelter(shelterId) {
        return getShelters().find((shelter) => shelter.id === shelterId) || null;
    }

    function isShelterOnline(shelterId) {
        const b = GameState.builder;
        if (b.resources.brownout) return false;
        const shelter = getShelter(shelterId);
        if (!shelter) return false;
        if (shelter.isLander) return true;
        return !shelter.structure.surgeDamaged && !shelter.structure.lowVoltage;
    }

    function getShelterUse(shelterId, exceptRover) {
        const usedBy = new Set();
        getRoverAdapters().forEach((adapter) => {
            if (adapter.rover === exceptRover) return;
            const rover = adapter.rover;
            if (
                adapter.homeBuildingId === shelterId ||
                adapter.dockedBuildingId === shelterId ||
                rover.dockTargetBuildingId === shelterId
            ) {
                usedBy.add(rover);
            }
        });
        return usedBy.size;
    }

    function hasOpenShelterBay(shelter, exceptRover) {
        return Boolean(shelter && getShelterUse(shelter.id, exceptRover) < shelter.capacity);
    }

    function getShelterCandidates() {
        const shelters = getShelters();
        return [
            ...shelters.filter((shelter) => !shelter.isLander),
            ...shelters.filter((shelter) => shelter.isLander),
        ];
    }

    function getFirstShelterWithOpenBay(exceptRover, requireOnline = true) {
        return (
            getShelterCandidates().find(
                (shelter) =>
                    (!requireOnline || isShelterOnline(shelter.id)) &&
                    hasOpenShelterBay(shelter, exceptRover)
            ) || getShelter(LANDER_SHELTER_ID)
        );
    }

    function getShelterPosition(shelterId) {
        const shelter = getShelter(shelterId) || getShelter(LANDER_SHELTER_ID);
        const pos = shelter.isLander
            ? getLanderCenter()
            : tileCenter(shelter.col, shelter.row);
        return { col: shelter.col, row: shelter.row, x: pos.x, y: pos.y };
    }

    function getShelterApproach(shelter, fromCol, fromRow) {
        if (shelter && shelter.isLander) {
            return getLanderDockTile(fromCol, fromRow);
        }
        return { col: shelter.col, row: shelter.row };
    }

    function snapRoverIntoShelter(adapter, shelterId, emergency = false) {
        const position = getShelterPosition(shelterId);
        const rover = adapter.rover;
        adapter.dockedBuildingId = shelterId;
        rover.dockTargetBuildingId = null;
        rover.emergencyDocked = Boolean(emergency);
        rover.x = position.x;
        rover.y = position.y;
        rover.col = position.col;
        rover.row = position.row;
        rover.targetCol = null;
        rover.targetRow = null;
        rover.path = [];
        rover.pathTargetKey = '';
        rover.onRoad = false;
        rover.dockElapsedSec = 0;
        adapter.state = adapter.batteryPct < ROVER_TUNING.batteryCapacityPct ? 'RECHARGING' : 'IDLE';
    }

    function chooseShelterForReturn(adapter) {
        const home = getShelter(adapter.homeBuildingId);
        if (
            home &&
            isShelterOnline(home.id) &&
            hasOpenShelterBay(home, adapter.rover)
        ) {
            return home;
        }
        const alternate = getShelterCandidates().find(
            (shelter) =>
                !shelter.isLander &&
                isShelterOnline(shelter.id) &&
                hasOpenShelterBay(shelter, adapter.rover)
        );
        if (alternate) return alternate;
        return getShelter(LANDER_SHELTER_ID);
    }

    function evacuateGarageRovers(garage) {
        let evacuated = 0;
        getRoverAdapters().forEach((adapter) => {
            if (adapter.dockedBuildingId !== garage.id) return;
            const shelter = chooseShelterForReturn(adapter);
            const emergency =
                !isShelterOnline(shelter.id) ||
                !hasOpenShelterBay(shelter, adapter.rover);
            adapter.homeBuildingId = shelter.id;
            snapRoverIntoShelter(adapter, shelter.id, emergency);
            evacuated++;
        });
        return evacuated;
    }

    function setRoverReturnTarget(adapter, returnState = 'RETURNING') {
        const shelter = chooseShelterForReturn(adapter);
        const approach = getShelterApproach(shelter, adapter.rover.col, adapter.rover.row);
        adapter.dockedBuildingId = null;
        adapter.rover.dockTargetBuildingId = shelter.id;
        adapter.rover.targetCol = approach.col;
        adapter.rover.targetRow = approach.row;
        adapter.rover.path = [];
        adapter.rover.pathTargetKey = '';
        adapter.state = returnState;
        return shelter;
    }

    function ensureRoverDockTarget(adapter) {
        const target = getShelter(adapter.rover.dockTargetBuildingId);
        const targetIsInvalid = target &&
            target.isLander &&
            (!Number.isFinite(adapter.rover.targetCol) ||
                !Number.isFinite(adapter.rover.targetRow) ||
                isLanderTile(adapter.rover.targetCol, adapter.rover.targetRow));
        if (
            target &&
            isShelterOnline(target.id) &&
            hasOpenShelterBay(target, adapter.rover)
            && !targetIsInvalid
        ) {
            return target;
        }
        return setRoverReturnTarget(adapter);
    }

    function estimateRoverTravelDrain(
        adapter,
        targetCol,
        targetRow,
        baseSpeedPx,
        loadFraction,
        startCol = adapter.rover.col,
        startRow = adapter.rover.row
    ) {
        const b = GameState.builder;
        const path = findRoverPath(startCol, startRow, targetCol, targetRow, b);
        const fleetMult = 1 + (b.roverUpgradeTier || 0) * 0.2;
        let fromCol = startCol;
        let fromRow = startRow;
        let elapsedSeconds = 0;
        path.forEach((waypoint) => {
            const tileDistance = Math.hypot(waypoint.col - fromCol, waypoint.row - fromRow);
            const onRoad =
                hasRoadAt(fromCol, fromRow) ||
                isLanderTile(fromCol, fromRow);
            const speedMult = (onRoad ? 2.5 : 1) * fleetMult;
            elapsedSeconds += (tileDistance * TILE_SIZE) / (baseSpeedPx * speedMult);
            fromCol = waypoint.col;
            fromRow = waypoint.row;
        });
        return (
            elapsedSeconds *
            ROVER_TUNING.travelDrainPctPerSimSecond *
            (1 + ROVER_TUNING.loadDrainMultiplier * Math.max(0, Math.min(1, loadFraction)))
        );
    }

    function getRoverLoadFraction(adapter, forceFullLoad = false) {
        if (forceFullLoad) return 1;
        const rover = adapter.rover;
        if (rover.carryingPod) return 1;
        if (rover.resourceCargo) {
            const capacity =
                adapter.kind === 'cargo' ? Math.max(1, getCargoRoverCapacity(rover)) : 1;
            return Math.max(0, Math.min(1, getCargoTotal(rover.resourceCargo) / capacity));
        }
        return 0;
    }

    function getReturnDrainEstimate(adapter, baseSpeedPx, loadFraction) {
        const shelter = chooseShelterForReturn(adapter);
        const approach = getShelterApproach(shelter, adapter.rover.col, adapter.rover.row);
        return estimateRoverTravelDrain(
            adapter,
            approach.col,
            approach.row,
            baseSpeedPx,
            loadFraction
        );
    }

    function getDispatchBatteryRequirement(adapter, targetCol, targetRow, outboundSpeed, returnSpeed, returnLoad) {
        const outbound = estimateRoverTravelDrain(
            adapter,
            targetCol,
            targetRow,
            outboundSpeed,
            getRoverLoadFraction(adapter)
        );
        const home = chooseShelterForReturn(adapter);
        const returnDrain = estimateRoverTravelDrain(
            adapter,
            home.col,
            home.row,
            returnSpeed,
            returnLoad,
            targetCol,
            targetRow
        );
        return Math.max(
            outbound + returnDrain + ROVER_TUNING.dispatchReservePct,
            outbound + ROVER_TUNING.minimumReturnReservePct
        );
    }

    function canDispatchRover(adapter, targetCol, targetRow, outboundSpeed, returnSpeed, returnLoad) {
        return (
            adapter.batteryPct >=
            getDispatchBatteryRequirement(
                adapter,
                targetCol,
                targetRow,
                outboundSpeed,
                returnSpeed,
                returnLoad
            )
        );
    }

    function startRoverReturn(adapter, message) {
        const target = setRoverReturnTarget(adapter);
        adapter.rover.scanProgress = 0;
        adapter.rover.needsRechargeAfterReturn = false;
        if (adapter.rover.haulPodId && !adapter.rover.carryingPod) {
            const pod = GameState.builder.supplyPods.find((item) => item.id === adapter.rover.haulPodId);
            if (pod && pod.status === 'ASSIGNED') {
                pod.status = 'AWAITING_RETRIEVAL';
                pod.assignedBot = null;
            }
            adapter.rover.haulPodId = null;
            adapter.rover.loadProgress = 0;
        }
        if (adapter.kind === 'cargo' && !adapter.rover.carryingPod) {
            adapter.rover.haulJob = null;
            adapter.rover.resourceCargo = null;
        }
        if (message) {
            GameState.showToast(
                `${adapter.id.toUpperCase()} LOW BATTERY · RETURNING`,
                `${message} Routing to ${target.isLander ? 'Lander shelter' : 'assigned shelter'} for charging.`,
                'amber',
                4.5
            );
        }
    }

    function autoMigrateDockedRoversToGarages() {
        const b = GameState.builder;
        if (isSafeModeOn() || b.resources.brownout) return;
        const garages = getShelterCandidates().filter(
            (shelter) => !shelter.isLander && isShelterOnline(shelter.id)
        );
        if (!garages.length) return;
        getRoverAdapters().forEach((adapter) => {
            if (
                adapter.dockedBuildingId !== LANDER_SHELTER_ID ||
                adapter.homeBuildingId !== LANDER_SHELTER_ID
            ) {
                return;
            }
            const garage = garages.find((shelter) => hasOpenShelterBay(shelter, adapter.rover));
            if (garage) {
                adapter.homeBuildingId = garage.id;
                snapRoverIntoShelter(adapter, garage.id);
            }
        });
    }

    function normalizeRoverShelters() {
        getRoverAdapters().forEach((adapter) => {
            if (!getShelter(adapter.homeBuildingId)) adapter.homeBuildingId = LANDER_SHELTER_ID;
            if (
                adapter.dockedBuildingId &&
                !getShelter(adapter.dockedBuildingId)
            ) {
                adapter.dockedBuildingId = null;
                adapter.rover.emergencyDocked = false;
                if (['IDLE', 'RECHARGING'].includes(adapter.state)) {
                    snapRoverIntoShelter(adapter, LANDER_SHELTER_ID);
                }
            }
            if (
                adapter.rover.dockTargetBuildingId &&
                !getShelter(adapter.rover.dockTargetBuildingId)
            ) {
                adapter.rover.dockTargetBuildingId = null;
            }
            if (
                !adapter.dockedBuildingId &&
                ['IDLE', 'RECHARGING'].includes(adapter.state)
            ) {
                snapRoverIntoShelter(adapter, adapter.homeBuildingId);
            }
        });
    }

    function updateRoverBatteryPolicies() {
        getRoverAdapters().forEach((adapter) => {
            const rover = adapter.rover;
            if (adapter.dockedBuildingId) {
                if (adapter.batteryPct <= 0) {
                    adapter.batteryPct = 0;
                    if (adapter.state === 'STRANDED') snapRoverIntoShelter(adapter, adapter.dockedBuildingId);
                }
                return;
            }

            if (adapter.batteryPct <= 0) {
                adapter.batteryPct = 0;
                adapter.state = 'STRANDED';
                rover.targetCol = null;
                rover.targetRow = null;
                rover.dockTargetBuildingId = null;
                rover.path = [];
                rover.pathTargetKey = '';
                rover.onRoad = false;
                return;
            }

            if (
                adapter.state === 'RETURNING' ||
                adapter.state === 'HAULING_BACK' ||
                adapter.state === 'RES_TO_DROPOFF'
            ) {
                return;
            }

            const baseSpeed =
                adapter.kind === 'survey'
                    ? adapter.state === 'MOVING' || adapter.state === 'HAULING_OUT'
                        ? 92
                        : 96
                    : adapter.state === 'RES_TO_PICKUP'
                        ? 108
                        : 108;
            const returnLoad =
                adapter.kind === 'cargo' &&
                ['HAULING_OUT', 'LOADING_POD', 'RES_TO_PICKUP', 'RES_LOADING'].includes(
                    adapter.state
                )
                    ? 1
                    : getRoverLoadFraction(adapter);
            const returnDrain = getReturnDrainEstimate(adapter, baseSpeed, returnLoad);
            const returnThreshold = Math.max(
                ROVER_TUNING.minimumReturnReservePct,
                returnDrain + ROVER_TUNING.returnSafetyBufferPct
            );
            if (adapter.batteryPct <= returnThreshold) {
                startRoverReturn(
                    adapter,
                    `Charge reached ${Math.floor(adapter.batteryPct)}%; estimated return reserve is ${Math.ceil(returnDrain + ROVER_TUNING.returnSafetyBufferPct)}%.`
                );
            }
        });
    }

    function advanceRoverCharging(elapsedSimSeconds) {
        const b = GameState.builder;
        const reserveKwh = Math.max(
            b.resources.powerCapacityKwh * (ROVER_TUNING.colonyPowerReservePct / 100),
            ROVER_TUNING.minimumColonyPowerReserveKwh
        );
        getRoverAdapters().forEach((adapter) => {
            const rover = adapter.rover;
            if (!adapter.dockedBuildingId) return;
            if (adapter.batteryPct >= ROVER_TUNING.batteryCapacityPct) {
                adapter.batteryPct = ROVER_TUNING.batteryCapacityPct;
                rover.dockElapsedSec = 0;
                rover.rechargeRemaining = 0;
                adapter.state = 'IDLE';
                return;
            }

            rover.dockElapsedSec = (rover.dockElapsedSec || 0) + elapsedSimSeconds;
            const rate = adapter.chargeRatePctPerSimSecond;
            const requestedGainPct = Math.min(
                ROVER_TUNING.batteryCapacityPct - adapter.batteryPct,
                rate * elapsedSimSeconds
            );
            const mayCharge =
                !isSafeModeOn() &&
                !b.resources.brownout &&
                isShelterOnline(adapter.dockedBuildingId);
            let actualGainPct = 0;
            if (mayCharge) {
                const requestedKwh =
                    (requestedGainPct / 100) * ROVER_TUNING.nominalBatteryKwh;
                const availableKwh = Math.max(0, b.resources.powerStoredKwh - reserveKwh);
                const usedKwh = Math.min(requestedKwh, availableKwh);
                actualGainPct =
                    (usedKwh / ROVER_TUNING.nominalBatteryKwh) * 100;
                b.resources.powerStoredKwh = Math.max(
                    reserveKwh,
                    b.resources.powerStoredKwh - usedKwh
                );
            }

            adapter.batteryPct = Math.min(
                ROVER_TUNING.batteryCapacityPct,
                adapter.batteryPct + actualGainPct
            );
            rover.rechargeDuration = 100 / rate;
            rover.rechargeRemaining =
                (ROVER_TUNING.batteryCapacityPct - adapter.batteryPct) / rate;
            adapter.state =
                adapter.batteryPct >= ROVER_TUNING.batteryCapacityPct ? 'IDLE' : 'RECHARGING';
            if (adapter.batteryPct >= ROVER_TUNING.batteryCapacityPct) {
                rover.dockElapsedSec = 0;
                AudioFX.playRechargeFull();
                GameState.emit('BUILDER_UPDATED');
            }
        });
    }

    function getCargoBayCap() {
        return Math.max(1, getShelters().reduce((sum, shelter) => sum + shelter.capacity, 0) - 1);
    }

    function getCargoParkSlot(slotIndex) {
        const rover = GameState.builder.cargoRovers && GameState.builder.cargoRovers[slotIndex];
        const adapter = rover ? createRoverAdapter('cargo', rover) : null;
        const shelter = adapter ? getShelter(adapter.homeBuildingId) : getFirstShelterWithOpenBay();
        return { col: shelter.col, row: shelter.row };
    }

    function createCargoRoverUnit(slotIndex) {
        const shelter = getFirstShelterWithOpenBay();
        const slot = shelter ? { col: shelter.col, row: shelter.row } : getCargoParkSlot(slotIndex);
        const pos = tileCenter(slot.col, slot.row);
        return {
            id: `crg-${slotIndex + 1}`,
            callsign: `CRG-${String(slotIndex + 1).padStart(2, '0')}`,
            slotIndex,
            unlocked: true,
            count: 1,
            x: pos.x,
            y: pos.y,
            col: slot.col,
            row: slot.row,
            homeBuildingId: shelter ? shelter.id : LANDER_SHELTER_ID,
            dockedBuildingId: shelter ? shelter.id : LANDER_SHELTER_ID,
            dockTargetBuildingId: null,
            batteryPct: ROVER_TUNING.batteryCapacityPct,
            emergencyDocked: false,
            dockElapsedSec: 0,
            facing: -Math.PI * 0.25,
            targetCol: null,
            targetRow: null,
            state: 'IDLE',
            haulPodId: null,
            carryingPod: null,
            haulJob: null,
            resourceCargo: null,
            loadProgress: 0,
            radiationFault: false,
            faultRepairing: false,
            faultRepairProgress: 0,
            onRoad: false,
            tracks: [],
            path: [],
            pathTargetKey: '',
        };
    }

    function syncLegacyCargoSummary() {
        const b = GameState.builder;
        const fleet = Array.isArray(b.cargoRovers) ? b.cargoRovers : [];
        const owned = Math.max(b.cargoFleetOwned || 0, fleet.length);
        const bayCap = getCargoBayCap();
        if (!b.cargoRover) b.cargoRover = {};
        b.cargoRover.unlocked = owned > 0 || fleet.length > 0;
        b.cargoRover.count = owned;
        b.cargoRover.activeCount = fleet.length;
        b.cargoRover.bayCap = bayCap;
        if (fleet.length > 0) {
            const first = fleet[0];
            b.cargoRover.homeBuildingId = first.homeBuildingId || LANDER_SHELTER_ID;
            b.cargoRover.dockedBuildingId = first.dockedBuildingId || null;
            b.cargoRover.batteryPct = first.batteryPct ?? ROVER_TUNING.batteryCapacityPct;
        }
        const anyFault = fleet.some((r) => r.radiationFault);
        const busyCount = fleet.filter((r) => r.state !== 'IDLE').length;
        b.cargoRover.radiationFault = anyFault;
        b.cargoRover.state = anyFault
            ? 'FAULT'
            : busyCount > 0
                ? 'HAULING'
                : 'IDLE';
    }

    function ensureCargoFleet() {
        const b = GameState.builder;
        if (!b || !b.initialized) return [];
        if (!Array.isArray(b.cargoRovers)) b.cargoRovers = [];

        // Migrate single legacy CRG-01 into fleet[0]
        if (b.cargoRovers.length === 0 && b.cargoRover && b.cargoRover.unlocked) {
            const first = {
                ...createCargoRoverUnit(0),
                ...b.cargoRover,
                id: 'crg-1',
                callsign: 'CRG-01',
                slotIndex: 0,
                count: 1,
                homeBuildingId: b.cargoRover.homeBuildingId || LANDER_SHELTER_ID,
                dockedBuildingId: b.cargoRover.dockedBuildingId || LANDER_SHELTER_ID,
                batteryPct: Number.isFinite(Number(b.cargoRover.batteryPct))
                    ? Number(b.cargoRover.batteryPct)
                    : ROVER_TUNING.batteryCapacityPct,
            };
            b.cargoRovers.push(first);
        }

        b.cargoFleetOwned = Math.max(
            b.cargoFleetOwned || 0,
            (b.cargoRover && b.cargoRover.count) || 0,
            b.cargoRovers.length
        );

        const targetActive = Math.min(b.cargoFleetOwned, getCargoBayCap());
        let spawnedNow = 0;
        while (b.cargoRovers.length < targetActive) {
            const unit = createCargoRoverUnit(b.cargoRovers.length);
            b.cargoRovers.push(unit);
            b.ripples.push({ x: unit.x, y: unit.y, age: 0, maxAge: 1.3, color: '#fbbf24' });
            spawnedNow++;
        }

        b.cargoRovers.forEach((r, idx) => {
            r.slotIndex = idx;
            r.id = `crg-${idx + 1}`;
            r.callsign = `CRG-${String(idx + 1).padStart(2, '0')}`;
            r.count = 1;
            if (!Array.isArray(r.tracks)) r.tracks = [];
            if (!r.homeBuildingId) r.homeBuildingId = LANDER_SHELTER_ID;
            if (typeof r.batteryPct !== 'number' || !Number.isFinite(r.batteryPct)) {
                r.batteryPct = ROVER_TUNING.batteryCapacityPct;
            }
            r.batteryPct = Math.max(0, Math.min(ROVER_TUNING.batteryCapacityPct, r.batteryPct));
            normalizeDockedRoverState(r);
            if (!r.dockedBuildingId && (r.state === 'IDLE' || r.state === 'RECHARGING')) {
                r.dockedBuildingId = r.homeBuildingId;
            }
        });

        syncLegacyCargoSummary();
        b.cargoFleetLastSpawned = spawnedNow;
        normalizeRoverShelters();
        return b.cargoRovers;
    }

    function isCargoRoverInSafeZone(rover) {
        const cr = rover || (GameState.builder.cargoRovers && GameState.builder.cargoRovers[0]);
        return Boolean(cr && cr.dockedBuildingId);
    }

    function startCargoRoverRepair(rover) {
        const b = GameState.builder;
        const fleet = ensureCargoFleet();
        const cr = rover || fleet.find((r) => r.radiationFault);
        const sf = b.solarFlare;
        if (!cr || !cr.radiationFault) return;

        if (sf.state === 'ACTIVE') {
            AudioFX.playAlert();
            GameState.showToast(
                `${cr.callsign} REBOOT BLOCKED · CME STORM ACTIVE`,
                `Wait for the solar storm to subside before rebooting ${cr.callsign}.`,
                'amber',
                4.2
            );
            return;
        }
        if (cr.faultRepairing) {
            AudioFX.playStepTap();
            GameState.showToast(
                `${cr.callsign} REBOOTING`,
                `Cargo Rover radiation recovery ${Math.round((cr.faultRepairProgress || 0) * 100)}% complete.`,
                'amber',
                3.0
            );
            return;
        }

        cr.faultRepairing = true;
        cr.faultRepairProgress = 0;
        b.ripples.push({ x: cr.x, y: cr.y, age: 0, maxAge: 0.9, color: '#f59e0b' });
        AudioFX.playSelect();
        GameState.showToast(
            `${cr.callsign} REMOTE REBOOT INITIATED`,
            b.paused
                ? `Firmware recovery queued for ${cr.callsign}. Unpause to complete 2.5s reboot.`
                : `Uploading clean firmware to ${cr.callsign} (2.5s recovery).`,
            'amber',
            4.0
        );
        GameState.emit('BUILDER_UPDATED');
    }

    function getSurveyBotBusyMessage() {
        const bot = GameState.builder.surveyBot;
        if (isSafeModeOn()) {
            return 'LOCKED — SAFE MODE active. Disengage Safe Mode to dispatch or recharge SRV-02.';
        }
        if (bot.radiationFault) {
            return bot.faultRepairing
                ? `SRV-02 REBOOTING (${Math.round((bot.faultRepairProgress || 0) * 100)}%)`
                : 'SRV-02 RADIATION FAULT — tap rover after storm clears to reboot.';
        }
        if (bot.state === 'RECHARGING') {
            const rem = Math.ceil(bot.rechargeRemaining || 0);
            return `SRV-02 RECHARGING AT LANDER — ready in 00:${String(rem).padStart(2, '0')}.`;
        }
        if (bot.state === 'SCANNING') {
            const rem = Math.max(0, (bot.scanDuration || 4) * (1 - (bot.scanProgress || 0)));
            return `SRV-02 SCANNING SECTOR — lidar sweep completes in ${rem.toFixed(1)}s.`;
        }
        if (bot.state === 'RETURNING') {
            const rc = getSurveyRechargeDuration();
            return `SRV-02 RETURNING TO LANDER HUB for ${rc}s${hasFastChargeUnlocked() ? ' Fast-Charge' : ' recharge'}.`;
        }
        if (
            bot.state === 'HAULING_OUT' ||
            bot.state === 'LOADING_POD' ||
            bot.state === 'HAULING_BACK'
        ) {
            return 'SRV-02 HAULING SUPPLY POD — wait until cargo reaches the Lunar Lander.';
        }
        if (bot.state === 'MOVING') {
            return `SRV-02 EN ROUTE to [${coordCode(bot.targetCol, bot.targetRow)}] — one task at a time.`;
        }
        return '';
    }

    function dispatchBotToRetrievePod(podOrNull) {
        const b = GameState.builder;
        const sf = b.solarFlare;
        const pod =
            podOrNull ||
            b.supplyPods.find((p) => p.status === 'AWAITING_RETRIEVAL') ||
            null;

        if (!pod) {
            AudioFX.playStepTap();
            GameState.showToast(
                'NO PODS AWAITING RETRIEVAL',
                'All landed Supply Pods are already assigned or unloaded.',
                'cyan',
                3.2
            );
            return false;
        }

        if (pod.status === 'AUTO_UNLOADING') {
            AudioFX.playStepTap();
            GameState.showToast(
                `POD #${String(pod.deliveryNum).padStart(2, '0')} AUTO-UNLOADING`,
                `Adjacent Precision Drop unpacking automatically (${Math.ceil(pod.autoUnloadRemaining)}s remaining).`,
                'cyan',
                3.5
            );
            return false;
        }

        if (pod.status === 'ASSIGNED') {
            AudioFX.playStepTap();
            GameState.showToast(
                `POD #${String(pod.deliveryNum).padStart(2, '0')} RETRIEVAL IN PROGRESS`,
                `${pod.assignedBot === 'cargo' ? 'Cargo Rover CRG-01' : 'Survey Bot SRV-02'} is already en route to [${coordCode(pod.col, pod.row)}].`,
                'cyan',
                3.5
            );
            return false;
        }

        if (isSafeModeOn()) {
            AudioFX.playAlert();
            GameState.showToast(
                'LOCKED — SAFE MODE',
                'Cargo Rover CRG-01 and Survey Bot SRV-02 cannot dispatch while Safe Mode is ON. Disengage Safe Mode to retrieve pods.',
                'amber',
                4.6
            );
            return false;
        }

        const podInSafeZone = getLanderFootprintDistance(pod.col, pod.row) <= 2;
        if (sf && sf.state === 'ACTIVE' && !podInSafeZone) {
            AudioFX.playAlert();
            GameState.showToast(
                'CME STORM ACTIVE · RETRIEVAL HELD',
                'Wait for the solar storm to clear before dispatching rovers beyond the Lander perimeter.',
                'amber',
                4.4
            );
            return false;
        }

        // 1. Prefer closest idle (or empty-pickup) Cargo Rover from the fleet!
        const cargoFleet = ensureCargoFleet();
        const availableRovers = cargoFleet.filter((rover) => {
            const adapter = createRoverAdapter('cargo', rover);
            return (
                !rover.radiationFault &&
                (rover.state === 'IDLE' || rover.state === 'RECHARGING') &&
                Boolean(rover.dockedBuildingId) &&
                canDispatchRover(adapter, pod.col, pod.row, 108, 102, 1)
            );
        });
        availableRovers.sort(
            (a, c) =>
                (Math.abs(a.col - pod.col) + Math.abs(a.row - pod.row)) -
                (Math.abs(c.col - pod.col) + Math.abs(c.row - pod.row))
        );
        const cr = availableRovers[0];
        if (cr) {
            cr.haulJob = null;
            cr.dockedBuildingId = null;
            cr.dockTargetBuildingId = null;
            cr.emergencyDocked = false;
            cr.dockElapsedSec = 0;
            cr.state = 'HAULING_OUT';
            cr.haulPodId = pod.id;
            cr.targetCol = pod.col;
            cr.targetRow = pod.row;
            cr.loadProgress = 0;
            pod.status = 'ASSIGNED';
            pod.assignedBot = 'cargo';

            const dest = tileCenter(pod.col, pod.row);
            b.ripples.push({ x: dest.x, y: dest.y, age: 0, maxAge: 1.0, color: '#f59e0b' });
            AudioFX.playSelect();
            GameState.showToast(
                `${cr.callsign} DISPATCHED → POD #${String(pod.deliveryNum).padStart(2, '0')} [${coordCode(pod.col, pod.row)}]`,
                b.paused
                    ? `Cargo haul queued for ${cr.callsign}. Unpause to retrieve cargo.`
                    : `${cr.callsign} rolling out to haul pod back to Lunar Lander. SRV-02 stays free for recon!`,
                'amber',
                4.8
            );
            GameState.emit('BUILDER_UPDATED');
            ActiveSave.save('pod-dispatch');
            return true;
        }

        // 2. Fall back to Survey Bot (SRV-02) ONLY if completely IDLE (one task at a time!)
        const bot = b.surveyBot;
        const surveyAdapter = createRoverAdapter('survey', bot);
        if (
            !bot.radiationFault &&
            (bot.state === 'IDLE' || bot.state === 'RECHARGING') &&
            bot.dockedBuildingId &&
            canDispatchRover(surveyAdapter, pod.col, pod.row, 92, 86, 1)
        ) {
            bot.dockedBuildingId = null;
            bot.dockTargetBuildingId = null;
            bot.emergencyDocked = false;
            bot.dockElapsedSec = 0;
            bot.state = 'HAULING_OUT';
            bot.haulPodId = pod.id;
            bot.targetCol = pod.col;
            bot.targetRow = pod.row;
            bot.loadProgress = 0;
            bot.needsRechargeAfterReturn = false;
            pod.status = 'ASSIGNED';
            pod.assignedBot = 'survey';
            if (b.selectedTool === 'survey') b.selectedTool = null;

            const dest = tileCenter(pod.col, pod.row);
            b.ripples.push({ x: dest.x, y: dest.y, age: 0, maxAge: 1.0, color: '#22d3ee' });
            AudioFX.playSelect();
            GameState.showToast(
                `SRV-02 DISPATCHED → POD #${String(pod.deliveryNum).padStart(2, '0')} [${coordCode(pod.col, pod.row)}]`,
                b.paused
                    ? 'Pod retrieval queued for SRV-02. Unpause to haul cargo back to Lander.'
                    : 'Survey Bot rolling to retrieve Supply Pod (build Sintered Roads for 2.5× speed or ship a Cargo Rover Kit!).',
                'cyan',
                5.0
            );
            GameState.emit('BUILDER_UPDATED');
            ActiveSave.save('pod-dispatch');
            return true;
        }

        const lowBatteryRovers = cargoFleet.filter(
            (rover) =>
                !rover.radiationFault &&
                (rover.state === 'IDLE' || rover.state === 'RECHARGING') &&
                rover.dockedBuildingId &&
                !canDispatchRover(
                    createRoverAdapter('cargo', rover),
                    pod.col,
                    pod.row,
                    108,
                    102,
                    1
                )
        );
        if (
            !bot.radiationFault &&
            (bot.state === 'IDLE' || bot.state === 'RECHARGING') &&
            bot.dockedBuildingId &&
            !canDispatchRover(surveyAdapter, pod.col, pod.row, 92, 86, 1)
        ) {
            lowBatteryRovers.push(bot);
        }
        if (lowBatteryRovers.length > 0) {
            AudioFX.playAlert();
            GameState.showToast(
                'LOW BATTERY · POD DISPATCH HELD',
                'No docked rover has enough charge for the estimated loaded return and safety reserve.',
                'amber',
                4.5
            );
            return false;
        }

        // Both bots unavailable — inform player cleanly without interrupting active task
        AudioFX.playAlert();
        const busyReason =
            cr && cr.unlocked && cr.radiationFault
                ? 'Cargo Rover CRG-01 has a radiation fault (tap to reboot) and ' +
                (getSurveyBotBusyMessage() || 'SRV-02 is unavailable.')
                : cr && cr.unlocked
                    ? `CRG-01 is busy hauling another pod and ${getSurveyBotBusyMessage() || 'SRV-02 is busy.'}`
                    : getSurveyBotBusyMessage() || 'No idle bot available right now.';
        GameState.showToast('BOT BUSY · RETRIEVAL LOCKED', busyReason, 'amber', 4.5);
        return false;
    }

    function recallSurveyBot() {
        const b = GameState.builder;
        const bot = b.surveyBot;
        if (!b.initialized || b.lifeSupport.colonyLost) return;
        if (bot.radiationFault) {
            startSurveyBotRepair();
            return;
        }
        if (
            bot.dockedBuildingId ||
            bot.state === 'RETURNING' ||
            bot.state === 'HAULING_BACK'
        ) {
            AudioFX.playStepTap();
            GameState.showToast('SRV-02 ALREADY RETURNING / SHELTERED', 'Survey Bot is heading to or docked at the Lander Hub.', 'cyan', 3.2);
            return;
        }
        // If bot was assigned to retrieve a pod but hasn't picked it up yet, release the pod cleanly
        if ((bot.state === 'HAULING_OUT' || bot.state === 'LOADING_POD') && bot.haulPodId) {
            const pod = b.supplyPods.find((p) => p.id === bot.haulPodId);
            if (pod && pod.status === 'ASSIGNED') {
                pod.status = 'AWAITING_RETRIEVAL';
                pod.assignedBot = null;
            }
            bot.haulPodId = null;
            bot.loadProgress = 0;
        }
        setRoverReturnTarget(createRoverAdapter('survey', bot));
        bot.scanProgress = 0;
        bot.needsRechargeAfterReturn = false;
        if (b.selectedTool === 'survey') b.selectedTool = null;

        const dest = tileCenter(bot.targetCol, bot.targetRow);
        b.ripples.push({ x: dest.x, y: dest.y, age: 0, maxAge: 0.9, color: '#10b981' });
        AudioFX.playSelect();
        GameState.showToast(
            'SRV-02 EMERGENCY RECALL',
            'Survey Bot returning to its assigned shelter.',
            'emerald',
            4.0
        );
        GameState.emit('BUILDER_UPDATED');
    }

    function dispatchSurveyBot(col, row) {
        const b = GameState.builder;
        const bot = b.surveyBot;
        const sf = b.solarFlare;
        const code = coordCode(col, row);

        if (bot.radiationFault) {
            startSurveyBotRepair();
            return;
        }

        if (isSafeModeOn()) {
            AudioFX.playAlert();
            GameState.showToast(
                'LOCKED — SAFE MODE',
                'Survey Bot SRV-02 cannot dispatch while Safe Mode / Shield Grid is ON. Stand down Safe Mode to resume surface ops.',
                'amber',
                4.6
            );
            if (b.selectedTool === 'survey') b.selectedTool = null;
            GameState.emit('BUILDER_UPDATED');
            return;
        }

        // ONE TASK AT A TIME: Lock out new dispatch commands while driving, scanning, returning, hauling, or recharging!
        if (bot.state !== 'IDLE' && !(bot.state === 'RECHARGING' && bot.dockedBuildingId)) {
            AudioFX.playAlert();
            GameState.showToast(
                'SRV-02 BUSY · DISPATCH LOCKED',
                getSurveyBotBusyMessage(),
                'amber',
                4.2
            );
            if (b.selectedTool === 'survey') b.selectedTool = null;
            GameState.emit('BUILDER_UPDATED');
            return;
        }

        // If player tapped an unassigned Supply Pod while in Survey mode, seamlessly dispatch pod retrieval!
        const podHere = getSupplyPodAt(col, row);
        if (podHere && podHere.status === 'AWAITING_RETRIEVAL') {
            dispatchBotToRetrievePod(podHere);
            return;
        }

        const targetInSafeZone = getLanderFootprintDistance(col, row) <= 2;
        if (sf.state === 'ACTIVE' && !targetInSafeZone) {
            AudioFX.playAlert();
            GameState.showToast(
                'CME STORM ACTIVE · ROVER EGRESS BLOCKED',
                'Cannot dispatch SRV-02 beyond the Lander radiation perimeter during an active solar storm.',
                'amber',
                4.4
            );
            return;
        }

        const scanSec = getSurveyScanDuration();
        const rechargeSec = getSurveyRechargeDuration();
        const adapter = createRoverAdapter('survey', bot);
        const requiredBattery = getDispatchBatteryRequirement(adapter, col, row, 92, 96, 0);
        if (!canDispatchRover(adapter, col, row, 92, 96, 0)) {
            GameState.showToast(
                'LOW BATTERY · SCAN DISPATCH HELD',
                `SRV-02 needs ${Math.ceil(requiredBattery)}% charge for the estimated round trip and safety reserve.`,
                'amber',
                4.5
            );
            GameState.emit('BUILDER_UPDATED');
            return;
        }
        bot.targetCol = col;
        bot.targetRow = row;
        bot.scanProgress = 0;
        bot.scanDuration = scanSec;
        bot.needsRechargeAfterReturn = true;
        bot.dockedBuildingId = null;
        bot.dockTargetBuildingId = null;
        bot.emergencyDocked = false;
        bot.dockElapsedSec = 0;

        const dest = tileCenter(col, row);
        const dist = Math.hypot(dest.x - bot.x, dest.y - bot.y);
        bot.state = dist < 8 ? 'SCANNING' : 'MOVING';
        b.selectedTool = null; // Exit dispatch targeting immediately once locked onto a task

        b.ripples.push({
            x: dest.x,
            y: dest.y,
            age: 0,
            maxAge: 0.9,
            color: '#10b981',
        });

        AudioFX.playSelect();
        const anom = getAnomalyAt(col, row);
        GameState.showToast(
            `SURVEY BOT DISPATCHED → [${code}]`,
            b.paused
                ? `Waypoint [${code}] queued for SRV-02. Unpause to drive & run ${scanSec}s lidar sweep.`
                : anom && anom.discovered && anom.type === 'wreckage' && !anom.scanned
                    ? `SRV-02 rolling to Precursor Wreckage at [${code}] (${scanSec}s scan, then returns to shelter for up to ${rechargeSec}s recharge).`
                    : `SRV-02 rolling to [${code}] (passive 3×3 trail vision + ${scanSec}s 5×5 sweep, then recharges at its shelter).`,
            'emerald',
            4.6
        );
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save('survey');
    }

    function completeSurveySweep(col, row) {
        const b = GameState.builder;
        const bot = b.surveyBot;
        const center = tileCenter(col, row);
        const code = coordCode(col, row);
        const rechargeSec = getSurveyRechargeDuration();
        const chargeLabel = hasFastChargeUnlocked() ? `${rechargeSec}s Fast-Charge` : `${rechargeSec}s recharge`;

        // Clear full 5x5 radius (center ± 2 tiles)
        const sweep = revealSquare(col, row, 2);

        bot.pulseActive = true;
        bot.pulseAge = 0;
        bot.pulseX = center.x;
        bot.pulseY = center.y;
        bot.scanProgress = 0;

        setRoverReturnTarget(createRoverAdapter('survey', bot));
        bot.needsRechargeAfterReturn = true;

        b.ripples.push({
            x: center.x,
            y: center.y,
            age: 0,
            maxAge: 1.25,
            color: '#22d3ee',
        });

        // Check for unscanned Precursor Wreckage directly on (or right next to) target
        let salvagedWreck = null;
        const directAnom = getAnomalyAt(col, row);
        if (directAnom && directAnom.type === 'wreckage' && !directAnom.scanned) {
            salvagedWreck = directAnom;
        } else {
            salvagedWreck = b.anomalies.find(
                (a) =>
                    a.type === 'wreckage' &&
                    a.discovered &&
                    !a.scanned &&
                    Math.abs(a.col - col) <= 1 &&
                    Math.abs(a.row - row) <= 1
            );
        }

        if (salvagedWreck) {
            salvagedWreck.scanned = true;
            const reward = WRECKAGE_REWARDS[salvagedWreck.rewardIndex % WRECKAGE_REWARDS.length];
            salvagedWreck.rewardText = reward.label;
            reward.apply(b);
            b.wreckageScannedCount += 1;
            recalcColonyBudgets();

            const wPos = tileCenter(salvagedWreck.col, salvagedWreck.row);
            b.ripples.push({
                x: wPos.x,
                y: wPos.y,
                age: 0,
                maxAge: 1.5,
                color: '#fbbf24',
            });
            AudioFX.playAllRestored();
            GameState.showToast(
                `PRECURSOR WRECKAGE SALVAGED · [${coordCode(salvagedWreck.col, salvagedWreck.row)}]`,
                `Recovered: ${reward.label}. SRV-02 returning to its shelter for ${chargeLabel}.`,
                'emerald',
                7.0
            );
            GameState.emit('BUILDER_UPDATED');
            ActiveSave.save('autosave');
            return;
        }

        // Summarize newly discovered anomalies in the 5x5 sweep
        if (sweep.discoveredAnomalies.length > 0) {
            AudioFX.playObjectRestored();
            const labels = sweep.discoveredAnomalies.map((a) => {
                const c = a.type === 'wreckage'
                    ? coordCode(a.col, a.row)
                    : coordCode(a.vx, a.vy);
                if (a.type === 'ice') return `Ice Pocket [${c}]`;
                if (a.type === 'vein') return `Rich Regolith Vein [${c}]`;
                return `Precursor Wreckage [${c}]`;
            });
            GameState.showToast(
                `ANOMALIES DETECTED · SECTOR [${code}]`,
                `5×5 sweep revealed ${labels.join(', ')}. SRV-02 returning to its shelter for ${chargeLabel}.`,
                'cyan',
                7.2
            );
        } else {
            AudioFX.playStepTap();
            GameState.showToast(
                `LIDAR SWEEP COMPLETE · [${code}]`,
                sweep.newlyRevealed > 0
                    ? `Charted ${sweep.newlyRevealed} new tiles (${getActiveExploredStats().pct}% explored). SRV-02 returning to its shelter for ${chargeLabel}.`
                    : `Sector [${code}] mapped. SRV-02 returning to its shelter for ${chargeLabel}.`,
                'cyan',
                5.0
            );
        }

        recalcColonyBudgets();
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save('autosave');
    }

    function canAfford(buildId) {
        const spec = BUILD_CATALOG[buildId];
        if (!spec)
            return { ok: false, locked: false, maxed: false, useKit: false, kitCount: 0, regolithCost: 0 };
        if (spec.requiresMilestone) {
            const ms = ensureMilestonesObj();
            let unlocked = false;
            let requiredTier = 2;
            if (spec.requiresMilestone === 'tier2') {
                unlocked = Boolean(ms.commsRelayUnlocked) || ms.completed.includes('tier2');
                requiredTier = 2;
            } else if (spec.requiresMilestone === 'tier3') {
                unlocked = ms.completed.includes('tier3');
                requiredTier = 3;
            } else if (spec.requiresMilestone === 'tier4') {
                unlocked = Boolean(ms.maintenanceBayUnlocked) || ms.completed.includes('tier4');
                requiredTier = 4;
            } else {
                unlocked = ms.completed.includes(spec.requiresMilestone);
            }
            if (!unlocked) {
                return {
                    ok: false,
                    locked: true,
                    requiredTier,
                    maxed: false,
                    useKit: false,
                    kitCount: 0,
                    regolithCost: spec.regolithCost,
                };
            }
        }
        if (spec.maxCount) {
            const builtCount = GameState.builder.structures.filter((s) => s.type === buildId).length;
            if (builtCount >= spec.maxCount) {
                return {
                    ok: false,
                    locked: false,
                    maxed: true,
                    useKit: false,
                    kitCount: 0,
                    regolithCost: spec.regolithCost,
                };
            }
        }
        const kitCount = spec.kitKey ? GameState.builder.inventory[spec.kitKey] || 0 : 0;
        if (kitCount > 0) {
            return {
                ok: true,
                locked: false,
                maxed: false,
                useKit: true,
                kitCount,
                regolithCost: spec.regolithCost,
            };
        }
        if (spec.kitOnly) {
            return { ok: false, locked: false, maxed: false, useKit: true, kitCount: 0, regolithCost: 0 };
        }
        const hasRegolith = GameState.builder.resources.regolith >= spec.regolithCost;
        return {
            ok: hasRegolith,
            locked: false,
            maxed: false,
            useKit: false,
            kitCount: 0,
            regolithCost: spec.regolithCost,
        };
    }

    function selectTool(tool) {
        const b = GameState.builder;
        if (tool && BUILD_CATALOG[tool]) {
            const spec = BUILD_CATALOG[tool];
            const afford = canAfford(tool);
            if (afford.locked) {
                AudioFX.playAlert();
                const reqTier = afford.requiredTier || 2;
                const reqTitle =
                    reqTier === 4
                        ? 'Tier 4 (Lunar Outpost Certified)'
                        : reqTier === 3
                            ? 'Tier 3 (Expanded Perimeter)'
                            : 'Tier 2 (Closed-Loop Life Support)';
                GameState.showToast(
                    `${spec.name.toUpperCase()} LOCKED · MILESTONE TIER ${reqTier}`,
                    `Complete ${reqTitle} in MILESTONES to unlock ${spec.name} construction.`,
                    'amber',
                    4.8
                );
                return;
            }
            if (afford.maxed) {
                AudioFX.playAlert();
                GameState.showToast(
                    `LIMIT REACHED · MAX ${spec.maxCount} ${spec.name.toUpperCase()}`,
                    `Colony can operate at most ${spec.maxCount} ${spec.name} at a time. Deconstruct the existing structure to relocate it.`,
                    'amber',
                    4.5
                );
                return;
            }
        }
        if (tool === 'survey') {
            const bot = b.surveyBot;
            if (bot.radiationFault) {
                startSurveyBotRepair();
                return;
            }
            if (isSafeModeOn()) {
                AudioFX.playAlert();
                GameState.showToast(
                    'LOCKED — SAFE MODE',
                    'Survey Bot SRV-02 is locked while Safe Mode is ON. Disengage Safe Mode to dispatch scans.',
                    'amber',
                    4.4
                );
                b.selectedTool = null;
                GameState.emit('BUILDER_UPDATED');
                return;
            }
            if (
                bot.state !== 'IDLE' &&
                !(bot.state === 'RECHARGING' && bot.dockedBuildingId)
            ) {
                AudioFX.playAlert();
                GameState.showToast(
                    'SRV-02 BUSY · DISPATCH LOCKED',
                    getSurveyBotBusyMessage(),
                    'amber',
                    4.0
                );
                b.selectedTool = null;
                GameState.emit('BUILDER_UPDATED');
                return;
            }
        }
        b.selectedTool = b.selectedTool === tool ? null : tool;
        if (b.selectedTool !== null) {
            b.selectedStructureId = null;
            b.selectedTile = null;
        }
        AudioFX.playSelect();
        GameState.emit('BUILDER_UPDATED');
    }

    function setSpeed(mult) {
        GameState.builder.speed = mult;
        GameState.builder.paused = false;
        AudioFX.playStepTap();
        GameState.emit('BUILDER_UPDATED');
    }

    function togglePause(forcePaused) {
        const b = GameState.builder;
        if (!b.initialized || b.lifeSupport.colonyLost) return;
        b.paused = typeof forcePaused === 'boolean' ? forcePaused : !b.paused;
        AudioFX.playStepTap();
        GameState.emit('BUILDER_UPDATED');
    }

    function handleHover(sx, sy) {
        GameState.builder.hoverTile = screenToTile(sx, sy);
    }

    function computeRoadLine(c0, r0, c1, r1) {
        const tiles = [{ col: c0, row: r0 }];
        let c = c0;
        let r = r0;
        while (c !== c1 || r !== r1) {
            const dc = c1 - c;
            const dr = r1 - r;
            const stepC = dc === 0 ? 0 : dc > 0 ? 1 : -1;
            const stepR = dr === 0 ? 0 : dr > 0 ? 1 : -1;
            c += stepC;
            r += stepR;
            tiles.push({ col: c, row: r });
        }
        return tiles;
    }

    function validateRoadTile(col, row, b) {
        if (!isTileInBounds(col, row, b.activeTier || 1)) {
            return { ok: false, reason: 'OUT_OF_BOUNDS' };
        }
        if (!isRevealed(col, row)) {
            return { ok: false, reason: 'UNEXPLORED' };
        }
        if (isPodTileReserved(col, row, b)) {
            return { ok: false, reason: 'OCCUPIED', label: 'a landed or inbound Supply Pod' };
        }
        const st = getStructureAt(col, row);
        if (st && st.type !== 'pod') {
            return { ok: false, reason: 'OCCUPIED', label: st.label || 'an existing structure' };
        }
        if (isTileBlockedByCrater(col, row, b.craters)) {
            return { ok: false, reason: 'CRATER' };
        }
        const an = getAnomalyAt(col, row);
        if (an && an.type === 'wreckage' && !an.scanned) {
            return { ok: false, reason: 'WRECKAGE' };
        }
        return { ok: true };
    }

    function isTileClippedByDiagonalRoad(col, row) {
        const up = hasRoadAt(col, row - 1);
        const down = hasRoadAt(col, row + 1);
        const left = hasRoadAt(col - 1, row);
        const right = hasRoadAt(col + 1, row);

        if (up && left && !hasRoadAt(col - 1, row - 1)) return true;
        if (up && right && !hasRoadAt(col + 1, row - 1)) return true;
        if (down && left && !hasRoadAt(col - 1, row + 1)) return true;
        if (down && right && !hasRoadAt(col + 1, row + 1)) return true;
        return false;
    }

    function isFootprintClippedByDiagonalRoad(col, row, fw, fh) {
        for (let dy = 0; dy < fh; dy++) {
            for (let dx = 0; dx < fw; dx++) {
                if (hasRoadAt(col + dx, row + dy)) return true;
                if (isTileClippedByDiagonalRoad(col + dx, row + dy)) return true;
            }
        }
        return false;
    }

    function handleTap(sx, sy) {
        const b = GameState.builder;
        if (b.selectedTool !== 'road' && b.roadAnchor) b.roadAnchor = null;
        const tile = screenToTile(sx, sy);
        if (!tile) return;

        if (!isTileInBounds(tile.col, tile.row, b.activeTier || 1)) {
            const reqTier = getTileUnlockTier(tile.col, tile.row);
            AudioFX.playAlert();
            GameState.showToast(
                `PERIMETER LOCKED · TIER ${reqTier} CLEARANCE`,
                `Coordinates [${coordCode(tile.col, tile.row)}] lie outside your Tier ${b.activeTier || 1} telemetry boundary.`,
                'amber',
                3.6
            );
            return;
        }


        const existing = getStructureAt(tile.col, tile.row);
        const revealed = isRevealed(tile.col, tile.row);
        const anom = getAnomalyAt(tile.col, tile.row);
        const code = coordCode(tile.col, tile.row);

        // 1. DISPATCH SURVEY BOT mode: can tap ANY tile (explored or fogged!)
        if (b.selectedTool === 'survey') {
            dispatchSurveyBot(tile.col, tile.row);
            return;
        }

        // 2. DEMOLISH mode (supports dismantling Sintered Roads as well as structures!)
        if (b.selectedTool === 'demolish') {
            if (!existing) {
                if (hasRoadAt(tile.col, tile.row)) {
                    const key = roadKey(tile.col, tile.row);
                    b.roads = b.roads.filter((k) => k !== key);
                    b.resources.regolith += 2;
                    recalcColonyBudgets();
                    const pos = tileCenter(tile.col, tile.row);
                    b.ripples.push({ x: pos.x, y: pos.y, age: 0, maxAge: 0.65, color: '#f43f5e' });
                    AudioFX.playReturn();
                    GameState.showToast(
                        `DISMANTLED · SINTERED ROAD [${code}]`,
                        'Salvaged 2 t sintered regolith from road tile.',
                        'amber',
                        3.2
                    );
                    GameState.emit('BUILDER_UPDATED');
                    ActiveSave.save('demolish');
                }
                return;
            }
            if (existing.isLandmark) {
                AudioFX.playAlert();
                GameState.showToast(
                    'DECONSTRUCTION BLOCKED',
                    `${existing.label} at [${code}] is core mission hardware and cannot be dismantled.`,
                    'amber',
                    3.5
                );
                return;
            }
            if (
                existing.type === 'launch_complex' &&
                b.marsProgram &&
                (b.marsProgram.stage > 0 ||
                    b.marsProgram.fuelLoaded > 0 ||
                    b.marsProgram.launching ||
                    b.marsProgram.launched)
            ) {
                AudioFX.playAlert();
                GameState.showToast(
                    'DECONSTRUCTION BLOCKED · MTV-01 ON PAD',
                    'Cannot dismantle the Heavy Launch Complex once MTV-01 assembly or fueling has started.',
                    'amber',
                    4.5
                );
                return;
            }
            const spec = BUILD_CATALOG[existing.type];
            b.structures = b.structures.filter((s) => s.id !== existing.id);
            if (existing.type === 'maintenance_bay' && b.repairBot) {
                b.repairBot.active = false;
                b.repairBot.state = 'STANDBY';
                b.repairBot.targetStructId = null;
                b.repairBot.targetCol = null;
                b.repairBot.targetRow = null;
                b.repairBot.repairProgress = 0;
                b.repairBot.onRoad = false;
                b.repairBot.tracks = [];
            }
            if (existing.usedKit && spec) {
                b.inventory[spec.kitKey] = (b.inventory[spec.kitKey] || 0) + 1;
            } else if (spec) {
                b.resources.regolith += Math.round(spec.regolithCost * 0.5);
            }
            const pos = tileCenter(tile.col, tile.row);
            b.ripples.push({ x: pos.x, y: pos.y, age: 0, maxAge: 0.75, color: '#f43f5e' });
            recalcColonyBudgets();
            AudioFX.playReturn();
            GameState.showToast(
                `DISMANTLED · ${spec ? spec.name.toUpperCase() : 'MODULE'}`,
                existing.usedKit
                    ? `Repacked 1× ${spec.kitLabel} from sector [${code}] back into colony inventory.`
                    : `Salvaged ${Math.round(spec.regolithCost * 0.5)} t sintered regolith from sector [${code}].`,
                'amber',
                4.0
            );
            GameState.emit('BUILDER_UPDATED');
            ActiveSave.save('demolish');
            return;
        }

        // 3. BUILD STRUCTURE / SINTERED ROAD mode
        if (b.selectedTool && BUILD_CATALOG[b.selectedTool]) {
            const spec = BUILD_CATALOG[b.selectedTool];
            if (!revealed) {
                AudioFX.playAlert();
                if (spec.id === 'landing_pad') {
                    GameState.showToast(
                        'REQUIRES SURVEYED FLAT TERRAIN — SCAN SECTOR FIRST',
                        `Sector [${code}] is still obscured by Fog of War. Dispatch SRV-02 to survey flat ground before site prep.`,
                        'amber',
                        4.6
                    );
                } else {
                    GameState.showToast(
                        `UNEXPLORED SECTOR · [${code}]`,
                        'Cannot construct inside orbital Fog of War. Use DISPATCH SURVEY BOT [S] to scout this sector first.',
                        'amber',
                        4.0
                    );
                }
                return;
            }

            // Sintered Road two-tap placement (Tap 1 = Start Anchor, Tap 2 = Pave 8-way line)
            if (spec.isRoad) {
                const anchor = b.roadAnchor;

                // TAP 1: Set start anchor (existing road tiles are allowed so you can branch off them)
                if (!anchor) {
                    if (!hasRoadAt(tile.col, tile.row)) {
                        const check = validateRoadTile(tile.col, tile.row, b);
                        if (!check.ok) {
                            AudioFX.playAlert();
                            const msg =
                                check.reason === 'CRATER'
                                    ? 'Cannot start a road on an ungraded crater rim.'
                                    : check.reason === 'WRECKAGE'
                                        ? 'Scan and salvage Precursor Wreckage before paving here.'
                                        : `Cannot pave Sintered Road over ${check.label || 'this tile'}.`;
                            GameState.showToast(`ROAD BLOCKED · [${code}]`, msg, 'amber', 3.4);
                            return;
                        }
                    }
                    b.roadAnchor = { col: tile.col, row: tile.row };
                    const pos = tileCenter(tile.col, tile.row);
                    b.ripples.push({ x: pos.x, y: pos.y, age: 0, maxAge: 0.7, color: '#38bdf8' });
                    AudioFX.playStepTap();
                    GameState.showToast(
                        `ROAD START · [${code}]`,
                        'Tap an end tile to pave a straight or 45° diagonal road (tap same tile for 1 tile).',
                        'cyan',
                        3.0
                    );
                    GameState.emit('BUILDER_UPDATED');
                    return;
                }

                // TAP 2: Compute 8-way path from anchor -> tapped tile
                const pathTiles = computeRoadLine(anchor.col, anchor.row, tile.col, tile.row);
                const toPave = [];

                for (let i = 0; i < pathTiles.length; i++) {
                    const pt = pathTiles[i];
                    if (hasRoadAt(pt.col, pt.row)) continue;
                    const check = validateRoadTile(pt.col, pt.row, b);
                    if (!check.ok) {
                        const badCode = coordCode(pt.col, pt.row);
                        AudioFX.playAlert();
                        const msg =
                            check.reason === 'CRATER'
                                ? `Path blocked by crater rim at [${badCode}]. Tap a clear endpoint around it.`
                                : check.reason === 'WRECKAGE'
                                    ? `Path blocked by unscanned wreckage at [${badCode}].`
                                    : check.reason === 'UNEXPLORED'
                                        ? `Path enters unexplored Fog of War at [${badCode}].`
                                        : `Path blocked by ${check.label || 'a structure'} at [${badCode}].`;
                        GameState.showToast('ROAD PATH BLOCKED', msg, 'amber', 3.8);
                        return;
                    }
                    toPave.push(pt);
                }

                // Nothing new to pave (all tiles already roads)
                if (toPave.length === 0) {
                    b.roadAnchor = null;
                    AudioFX.playStepTap();
                    GameState.emit('BUILDER_UPDATED');
                    return;
                }

                const totalCost = toPave.length * spec.regolithCost;
                if (b.resources.regolith < totalCost) {
                    AudioFX.playAlert();
                    GameState.showToast(
                        'INSUFFICIENT REGOLITH',
                        `Need ${totalCost} t Regolith to pave ${toPave.length} road tile${toPave.length > 1 ? 's' : ''} (have ${Math.floor(b.resources.regolith)} t).`,
                        'amber',
                        3.8
                    );
                    return;
                }

                b.resources.regolith = Math.max(0, b.resources.regolith - totalCost);
                for (let i = 0; i < toPave.length; i++) {
                    const pt = toPave[i];
                    b.roads.push(roadKey(pt.col, pt.row));
                    const pos = tileCenter(pt.col, pt.row);
                    b.ripples.push({ x: pos.x, y: pos.y, age: 0, maxAge: 0.55, color: '#38bdf8' });
                }

                b.roadAnchor = null;
                recalcColonyBudgets();
                AudioFX.playStepTap();
                if (!canAfford('road').ok) b.selectedTool = null;
                GameState.emit('BUILDER_UPDATED');
                ActiveSave.save('road');
                return;
            }

            // Universal multi-tile footprint check (1x1, 2x2, 3x2)
            const fw = spec.w || 1;
            const fh = spec.h || 1;
            const fpCheck = checkFootprintClear(tile.col, tile.row, fw, fh, b, BUILD_CATALOG);
            if (!fpCheck.ok) {
                AudioFX.playAlert();
                const badCode = fpCheck.tile ? coordCode(fpCheck.tile.col, fpCheck.tile.row) : code;
                if (fpCheck.reason === 'UNEXPLORED') {
                    GameState.showToast(
                        `UNEXPLORED FOOTPRINT · [${badCode}]`,
                        `${spec.name} (${fw}×${fh}) requires all tiles revealed from Fog of War.`,
                        'amber',
                        4.0
                    );
                } else if (fpCheck.reason === 'WRECKAGE') {
                    GameState.showToast(
                        spec.id === 'landing_pad'
                            ? 'REQUIRES SURVEYED FLAT TERRAIN — SCAN SECTOR FIRST'
                            : `WRECKAGE BLOCKING FOOTPRINT · [${badCode}]`,
                        'Dispatch the Survey Bot to scan and salvage Precursor Wreckage before building here.',
                        'amber',
                        4.2
                    );
                } else {
                    GameState.showToast(
                        `FOOTPRINT OCCUPIED · [${badCode}]`,
                        `${spec.name} (${fw}×${fh}) overlaps an existing structure or Supply Pod. Pick an open ${fw}×${fh} clear area.`,
                        'amber',
                        3.6
                    );
                }
                return;
            }
            if (!isFootprintInBounds(tile.col, tile.row, fw, fh, b.activeTier || 1)) {
                AudioFX.playAlert();
                GameState.showToast(
                    `FOOTPRINT OUT OF BOUNDS · [${code}]`,
                    `${spec.name} (${fw}×${fh}) extends beyond your active Tier ${b.activeTier || 1} perimeter.`,
                    'amber',
                    4.0
                );
                return;
            }
            if (isFootprintBlockedByCrater(tile.col, tile.row, fw, fh, b.craters)) {
                AudioFX.playAlert();
                GameState.showToast(
                    `BLOCKED: UNSTABLE CRATER RIM · [${code}]`,
                    `Cannot construct ${spec.name} on an ungraded crater or unstable rim buffer.`,
                    'amber',
                    4.4
                );
                return;
            }

            if (isFootprintClippedByDiagonalRoad(tile.col, tile.row, fw, fh)) {
                AudioFX.playAlert();
                GameState.showToast(
                    `BLOCKED: DIAGONAL ROAD CLEARANCE · [${code}]`,
                    `Cannot construct ${spec.name} inside a 45° diagonal road shoulder.`,
                    'amber',
                    4.0
                );
                return;
            }

            // Two-Step "Survey & Site Prep" prerequisite for Landing Pad
            if (spec.id === 'landing_pad') {
                if (getAnomaliesOnFootprint(tile.col, tile.row, fw, fh).length > 0) {
                    AudioFX.playAlert();
                    GameState.showToast(
                        'REQUIRES SURVEYED FLAT TERRAIN — SCAN SECTOR FIRST',
                        `The 2×2 footprint at [${code}] overlaps a terrain anomaly. Select clear, surveyed flat regolith.`,
                        'amber',
                        4.6
                    );
                    return;
                }
                const activePrep = getSitePrepJobAt(tile.col, tile.row, fw, fh);
                if (activePrep) {
                    AudioFX.playStepTap();
                    GameState.showToast(
                        `SITE PREP IN PROGRESS · [${code}]`,
                        `Grading & sintering landing apron (${Math.round((activePrep.progress || 0) * 100)}% complete).`,
                        'cyan',
                        3.6
                    );
                    return;
                }
                if (!isFootprintPrepped(tile.col, tile.row, fw, fh)) {
                    AudioFX.playAlert();
                    GameState.showToast(
                        'SITE NOT PREPPED — TAP TILE TO GRADE & SINTER FIRST',
                        `Exit Build mode, tap clear 2×2 sector [${code}], and run PREP SITE (12t total) before placing the Landing Pad.`,
                        'amber',
                        5.0
                    );
                    return;
                }
            }

            // Blast-exclusion & prepped apron check for Tier 5 Heavy Launch Complex
            if (spec.id === 'launch_complex') {
                const check = isLaunchComplexSiteValid(tile.col, tile.row);
                if (!check.ok) {
                    AudioFX.playAlert();
                    GameState.showToast(
                        `INVALID LAUNCH SITE · [${code}]`,
                        `${check.reason}. Prep a flat tile at least ${MTV_CONFIG.minLanderDist} tiles from the Lander Hub and ${MTV_CONFIG.minHabitatDist} tiles from Habitats.`,
                        'amber',
                        5.2
                    );
                    return;
                }
            }

            const cost = canAfford(b.selectedTool);
            if (!cost.ok) {
                AudioFX.playAlert();
                GameState.showToast(
                    spec.kitOnly ? 'EARTH KIT REQUIRED' : 'INSUFFICIENT KITS OR REGOLITH',
                    spec.kitOnly
                        ? `${spec.name} requires 1× ${spec.kitLabel} shipped via Earth Resupply.`
                        : `Need 1× ${spec.kitLabel} (via Earth Resupply) or ${spec.regolithCost} t Sintered Regolith to build ${spec.name}.`,
                    'amber',
                    4.5
                );
                return;
            }

            if (cost.useKit) {
                b.inventory[spec.kitKey] -= 1;
            } else {
                b.resources.regolith = Math.max(0, b.resources.regolith - spec.regolithCost);
            }

            // Clear any road tiles beneath the full (fw × fh) footprint
            const fpTiles = getOccupiedTiles(tile.col, tile.row, fw, fh);
            const fpRoadKeys = new Set(fpTiles.map((t) => roadKey(t.col, t.row)));
            b.roads = b.roads.filter((k) => !fpRoadKeys.has(k));

            const newStruct = {
                id: `st-${nextStructId++}`,
                type: spec.id,
                col: tile.col,
                row: tile.row,
                w: fw,
                h: fh,
                isLandmark: false,
                usedKit: cost.useKit,
                builtAt: GameState.metSeconds,
            };
            if (WEARABLE_STRUCT_TYPES.includes(spec.id)) {
                newStruct.condition = 100;
            }
            b.structures.push(newStruct);
            b.selectedTile = null;

            const pos = getFootprintCenterPx(tile.col, tile.row, fw, fh, TILE_SIZE);
            b.ripples.push({ x: pos.x, y: pos.y, age: 0, maxAge: 0.9, color: spec.color });

            recalcColonyBudgets();
            AudioFX.playObjectRestored();

            if (!canAfford(b.selectedTool).ok) {
                b.selectedTool = null;
            }

            // Report any anomaly synergy or crew-bandwidth status activated by this placement
            let bonusNote = '';
            if (spec.id === 'habitat') {
                bonusNote =
                    ' +4 Habitat beds ready! Charter Colonist Transfer Berths from Earth Resupply to add crew (+3 modules/colonist).';
            } else if (spec.id === 'rover_garage') {
                const beforeLen = Array.isArray(b.cargoRovers) ? b.cargoRovers.length : 0;
                const fleetNow = ensureCargoFleet();
                const deployed = fleetNow.length - beforeLen;
                bonusNote =
                    deployed > 0
                        ? ` +3 Rover Bays online — ${deployed} queued Cargo Rover${deployed > 1 ? 's' : ''} rolled out immediately!`
                        : ` +3 Cargo Rover Bays online (${fleetNow.length}/${getCargoBayCap()} active). Ship or craft additional rovers!`;
            } else if (spec.id === 'comms_relay') {
                b.selectedStructureId = newStruct.id;
                bonusNote = !ensureMilestonesObj().gridExpanded
                    ? ' Tap the Comms Relay or open MILESTONES to EXPAND PERIMETER (30×30)!'
                    : ' Deep-sector relay online.';
            } else if (spec.id === 'landing_pad') {
                bonusNote =
                    ' Guidance beacon active — ALL Standard Drop supply pods will now auto-target this pad with 0 kg penalty!';
            } else if (spec.id === 'maintenance_bay') {
                const bayTile = getStructureCenterTile(newStruct);
                const bayPos = tileCenter(bayTile.col, bayTile.row);
                b.repairBot = {
                    active: true,
                    x: bayPos.x,
                    y: bayPos.y,
                    col: bayTile.col,
                    row: bayTile.row,
                    facing: 0,
                    targetCol: null,
                    targetRow: null,
                    targetStructId: null,
                    state: b.solarFlare && b.solarFlare.safeModeEnabled ? 'SHELTERED' : 'STANDBY',
                    repairProgress: 0,
                    repairDuration: 2.5,
                    onRoad: false,
                    tracks: [],
                };
                b.selectedStructureId = newStruct.id;
                bonusNote =
                    ' Autonomous Repair Bot (REP-01) deployed! Automatically repairs colony modules below 75% condition using Regolith.';
            } else if (spec.id === 'launch_complex') {
                b.selectedStructureId = newStruct.id;
                bonusNote =
                    ' Pave a continuous Sintered Road (Crawlerway) from the Lander Hub to this pad, then tap it to assemble & fuel MTV-01!';
            } else if (
                spec.id === 'sinterer' &&
                hasRevealedAnomalyNear(tile.col, tile.row, 'vein', fw, fh)
            ) {
                const vAnom = getRevealedAnomalyNear(tile.col, tile.row, 'vein', fw, fh);
                bonusNote = vAnom && vAnom.highYield
                    ? ' HIGH-YIELD VEIN SYNERGY: 2.5× output (+8.0 t/h)!'
                    : ' RICH VEIN SYNERGY: 2× output (+6.4 t/h)!';
            } else if (
                spec.id === 'scrubber' &&
                hasRevealedAnomalyNear(tile.col, tile.row, 'ice', fw, fh)
            ) {
                bonusNote = ' ICE POCKET SYNERGY: O2 boost + active Ice Reserve extraction!';
            } else if (
                spec.id === 'hydroponics' &&
                hasRevealedAnomalyNear(tile.col, tile.row, 'ice', fw, fh)
            ) {
                bonusNote = ' ICE POCKET SYNERGY: Food/O2 boost + Ice Reserve extraction!';
            }
            if (newStruct.understaffed) {
                bonusNote +=
                    ' UNDERSTAFFED — NEED CREW: ship Colonists via Earth Resupply (max 3 active modules per colonist).';
            }

            GameState.showToast(
                `CONSTRUCTED · ${spec.name.toUpperCase()} [${code}]`,
                (cost.useKit
                    ? `Deployed from unpacked ${spec.kitLabel}. Linked to colony bus.`
                    : `3D-sintered using ${spec.regolithCost} t lunar regolith. Linked to colony bus.`) +
                bonusNote,
                newStruct.understaffed ? 'amber' : bonusNote ? 'emerald' : 'cyan',
                5.4
            );
            GameState.emit('BUILDER_UPDATED');
            ActiveSave.save('build');
            return;
        }


        // 4. INSPECT mode (no build tool selected)
        // 4A. Check if player tapped a radiation-faulted Survey Bot or Cargo Rover to trigger remote reboot
        const bot = b.surveyBot;
        const tilePos = tileCenter(tile.col, tile.row);
        const tappedBotTile =
            bot.radiationFault &&
            ((Math.round(bot.col) === tile.col && Math.round(bot.row) === tile.row) ||
                Math.hypot(tilePos.x - bot.x, tilePos.y - bot.y) < TILE_SIZE * 0.72);
        if (tappedBotTile) {
            startSurveyBotRepair();
            return;
        }

        const tappedCargo = ensureCargoFleet().find(
            (r) =>
                r.radiationFault &&
                ((Math.round(r.col) === tile.col && Math.round(r.row) === tile.row) ||
                    Math.hypot(tilePos.x - r.x, tilePos.y - r.y) < TILE_SIZE * 0.72)
        );
        if (tappedCargo) {
            startCargoRoverRepair(tappedCargo);
            return;
        }

        // 4B. Check if player tapped a physical Supply Pod awaiting retrieval!
        const supplyPod = getSupplyPodAt(tile.col, tile.row);
        if (supplyPod) {
            dispatchBotToRetrievePod(supplyPod);
            return;
        }

        if (!revealed) {
            if (b.selectedStructureId || b.selectedTile) {
                b.selectedStructureId = null;
                b.selectedTile = null;
                GameState.emit('BUILDER_UPDATED');
            }
            AudioFX.playStepTap();
            GameState.showToast(
                `UNEXPLORED SECTOR · [${code}]`,
                'Masked by orbital Fog of War. Activate DISPATCH SURVEY BOT [S] and tap here to clear a 5×5 area.',
                'cyan',
                4.0
            );
            return;
        }

        if (existing) {
            // Select structure for the floating Inspector / Repair / Expand card
            b.selectedTile = null;
            b.selectedStructureId = existing.id;
            GameState.emit('BUILDER_UPDATED');

            // Tap a surge-damaged structure to also initiate quick power-pulse repair if not repairing
            if (existing.surgeDamaged && !existing.repairing) {
                startStructureRepair(existing);
                return;
            }

            AudioFX.playStepTap();
            return;
        }

        // Inspecting a revealed anomaly tile
        if (anom && anom.discovered) {
            const anomalyCode = anom.type === 'wreckage'
                ? coordCode(anom.col, anom.row)
                : coordCode(anom.vx, anom.vy);
            if (b.selectedStructureId || b.selectedTile) {
                b.selectedStructureId = null;
                b.selectedTile = null;
                GameState.emit('BUILDER_UPDATED');
            }
            if (anom.type === 'ice') {
                AudioFX.playStepTap();
                GameState.showToast(
                    `${anom.highYield ? 'HIGH-YIELD ' : ''}SUBSURFACE ICE POCKET · [${anomalyCode}]`,
                    anom.highYield
                        ? 'Deep outer-ring glacial lens! Adjacent O2 Scrubbers, Hydroponics, or Sinterers harvest bonus O2/Food and rapid Ice Reserves.'
                        : 'Shallow water-ice lens detected. Center a 2×2 O2 Scrubber, Hydroponic Dome, or Sinterer on this crosshair to boost life support & harvest Ice Reserves.',
                    'cyan',
                    5.2
                );
            } else if (anom.type === 'vein') {
                AudioFX.playStepTap();
                GameState.showToast(
                    `${anom.highYield ? 'HIGH-YIELD ' : ''}RICH REGOLITH VEIN · [${anomalyCode}]`,
                    anom.highYield
                        ? 'Outer-ring ultra-dense ilmenite seam! Adjacent Regolith Sinterers produce 2.5× output (+8.0 t/h).'
                        : 'High-ilmenite sintered ore seam. Center a 2×2 Regolith Sinterer on this crosshair to DOUBLE output (+6.4 t/h).',
                    'amber',
                    5.2
                );
            } else if (anom.type === 'wreckage') {
                if (!anom.scanned) {
                    // One-tap convenience: dispatch SRV-02 directly to salvage unscanned wreckage!
                    dispatchSurveyBot(tile.col, tile.row);
                } else {
                    AudioFX.playStepTap();
                    GameState.showToast(
                        `SALVAGED PRECURSOR WRECKAGE · [${code}]`,
                        `Already scanned by SRV-02 (Recovered: ${anom.rewardText}). Tile is clear for construction.`,
                        'emerald',
                        4.2
                    );
                }
            }
            return;
        }

        // 4C. Inspect an empty revealed terrain tile (allows Site Prep for Landing Pad!)
        b.selectedStructureId = null;
        b.selectedTile = { col: tile.col, row: tile.row };
        AudioFX.playStepTap();
        GameState.emit('BUILDER_UPDATED');
    }

    function applyColonyCasualty(cause) {
        const b = GameState.builder;
        const res = b.resources;
        const ls = b.lifeSupport;
        if (ls.colonyLost) return;

        res.colonists = Math.max(0, res.colonists - 1);
        AudioFX.playAlert();

        if (res.colonists <= 0) {
            ls.colonyLost = true;
            ls.lossCause = cause || 'HYPOXIA';
            ls.lostAtMetSeconds = GameState.metSeconds;
            b.paused = false;
            b.selectedTool = null;
            recalcColonyBudgets();

            if (!GameState.runRecorded) {
                const site = GameState.committedSite || LANDING_ZONES[0];
                GameState.runRecorded = true;
                MissionArchive.recordRun({
                    siteName: site.name,
                    siteCode: site.code,
                    difficulty: site.difficulty,
                    outcome:
                        ls.lossCause === 'STARVATION'
                            ? 'Colony Lost to Starvation'
                            : ls.lossCause === 'HYPOTHERMIA'
                                ? 'Colony Lost to Hypothermia'
                                : 'Colony Lost to Hypoxia',
                    isFailure: true,
                    metSeconds: ls.lostAtMetSeconds,
                    peakPopulation: res.peakColonists || 1,
                    rocketsChartered: Math.max(1, GameState.rocketsChartered),
                    awards: (b.milestones && b.milestones.awards) || [],
                });
                GameState.emit('ARCHIVE_UPDATED');
            }

            ActiveSave.clear();

            if (
                GameState.phase === 'MANIFEST' &&
                GameState.manifest.returnPhase === 'BASE_BUILDER'
            ) {
                GameState.transitionTo('BASE_BUILDER');
            }
            GameState.emit('COLONY_LOST');
        } else {
            const isStarve = cause === 'STARVATION';
            const isFreeze = cause === 'HYPOTHERMIA';
            GameState.showToast(
                isStarve
                    ? 'COLONIST LOST TO STARVATION'
                    : isFreeze
                        ? 'COLONIST LOST TO HYPOTHERMIA'
                        : 'COLONIST LOST TO HYPOXIA',
                isStarve
                    ? `Zero Food emergency: 1 colonist lost (${res.colonists} crew remaining). Power a Hydroponic Dome or ship MRE Ration Crates!`
                    : isFreeze
                        ? `Freezing habitat emergency: 1 colonist lost (${res.colonists} crew remaining). Restore bus power to re-energize heaters!`
                        : `Zero O2 emergency: 1 colonist lost (${res.colonists} crew remaining). Restore O2 immediately via powered Scrubber or Earth Resupply!`,
                'crimson',
                6.5
            );
            GameState.emit('BUILDER_UPDATED');
        }
    }

    function spawnRegolithDust(wx, wy, count = 2, speedScale = 1, color = 'rgba(186, 178, 166, 0.42)') {
        const b = GameState.builder;
        if (!Array.isArray(b.dustPuffs)) b.dustPuffs = [];
        for (let i = 0; i < count; i++) {
            if (b.dustPuffs.length >= 140) b.dustPuffs.shift();
            const ang = Math.random() * Math.PI * 2;
            const spd = (4 + Math.random() * 12) * speedScale;
            b.dustPuffs.push({
                x: wx + (Math.random() - 0.5) * 6,
                y: wy + (Math.random() - 0.5) * 6,
                vx: Math.cos(ang) * spd,
                vy: Math.sin(ang) * spd,
                r: 2.2 + Math.random() * 3.2,
                age: 0,
                maxAge: 0.45 + Math.random() * 0.45,
                color,
            });
        }
    }

    function update(dt) {
        const b = GameState.builder;
        if (!b.initialized || b.lifeSupport.colonyLost) return;

        // Smooth intro zoom-out, camera zoom easing & visual ripples stay responsive while paused
        if (b.zoomAnim < 1) {
            b.zoomAnim = Math.min(1, b.zoomAnim + dt / 1.35);
            if (b.zoomAnim >= 1 && b.memos && b.memos.pendingAutoOpenId) {
                GameState.emit('BUILDER_UPDATED');
            }
        }
        const zoomDiff = b.camera.targetZoom - b.camera.zoom;
        if (Math.abs(zoomDiff) > 0.001) {
            b.camera.zoom += zoomDiff * Math.min(1, dt * 11);
        } else {
            b.camera.zoom = b.camera.targetZoom;
        }

        if (b.surveyBot.pulseActive) {
            b.surveyBot.pulseAge += dt;
            if (b.surveyBot.pulseAge >= 1.45) {
                b.surveyBot.pulseActive = false;
            }
        }

        for (let i = b.ripples.length - 1; i >= 0; i--) {
            b.ripples[i].age += dt;
            if (b.ripples[i].age >= b.ripples[i].maxAge) {
                b.ripples.splice(i, 1);
            }
        }

        if (Array.isArray(b.floatTexts)) {
            for (let i = b.floatTexts.length - 1; i >= 0; i--) {
                b.floatTexts[i].age += dt;
                b.floatTexts[i].y -= dt * 18;
                if (b.floatTexts[i].age >= b.floatTexts[i].maxAge) {
                    b.floatTexts.splice(i, 1);
                }
            }
        }

        if (Array.isArray(b.dustPuffs)) {
            for (let i = b.dustPuffs.length - 1; i >= 0; i--) {
                const p = b.dustPuffs[i];
                p.age += dt;
                p.x += p.vx * dt;
                p.y += p.vy * dt;
                if (p.age >= p.maxAge) {
                    b.dustPuffs.splice(i, 1);
                }
            }
        }

        if (b.shakeTime > 0) {
            b.shakeTime = Math.max(0, b.shakeTime - dt);
        }

        // Planning Mode: freeze simulation clocks, rover transit, resource flow & orbital timers
        if (b.paused) return;

        // Helper: move any rover smoothly along a road-preferring, building/crater-avoiding A* path
        // with 2.5x speed boost on Sintered Roads and passive 3x3 trail vision for Survey Bot (SRV-02)!
        let roverLayoutKey;
        function stepRoverToward(rover, targetCol, targetRow, baseSpeedPx, stepDt) {
            const adapter = getRoverAdapters().find((candidate) => candidate.rover === rover);
            if (adapter && adapter.batteryPct <= 0 && !adapter.dockedBuildingId) {
                adapter.state = 'STRANDED';
                rover.targetCol = null;
                rover.targetRow = null;
                rover.dockTargetBuildingId = null;
                return false;
            }
            if (!roverLayoutKey) {
                roverLayoutKey = getRoverPathLayoutKey(b);
            }
            const pathKey = `${targetCol},${targetRow}`;
            if (
                rover.pathTargetKey !== pathKey ||
                roverPathLayouts.get(rover) !== roverLayoutKey ||
                !Array.isArray(rover.path) ||
                rover.path.length === 0
            ) {
                rover.path = findRoverPath(rover.col, rover.row, targetCol, targetRow, b);
                rover.pathTargetKey = pathKey;
                roverPathLayouts.set(rover, roverLayoutKey);
            }
            if (rover.path.length === 0) return false;

            const wp = rover.path.length > 0 ? rover.path[0] : { col: targetCol, row: targetRow };
            const isFinalWp = rover.path.length <= 1;
            const dest = tileCenter(wp.col, wp.row);
            const dx = dest.x - rover.x;
            const dy = dest.y - rover.y;
            const dist = Math.hypot(dx, dy);
            const prevCol = rover.col;
            const prevRow = rover.row;
            const onRoad =
                hasRoadAt(rover.col, rover.row) ||
                isLanderTile(rover.col, rover.row);
            rover.onRoad = onRoad;
            const fleetMult = 1 + (b.roverUpgradeTier || 0) * 0.2;
            const speedMult = (onRoad ? 2.5 : 1.0) * fleetMult;
            const moveStep = baseSpeedPx * speedMult * stepDt;
            const movementSeconds =
                dist > 0.5
                    ? Math.min(stepDt, dist / (baseSpeedPx * speedMult))
                    : 0;

            if (dist > 0.5) {
                const desiredAngle = Math.atan2(dy, dx);
                let deltaA = desiredAngle - rover.facing;
                while (deltaA > Math.PI) deltaA -= Math.PI * 2;
                while (deltaA < -Math.PI) deltaA += Math.PI * 2;
                rover.facing += deltaA * Math.min(1, dt * 11);
            }

            let arrived = false;
            if (dist <= moveStep + 2.5) {
                rover.x = dest.x;
                rover.y = dest.y;
                rover.col = wp.col;
                rover.row = wp.row;
                if (rover.path.length > 0) rover.path.shift();
                if (isFinalWp || rover.path.length === 0) {
                    rover.path = [];
                    rover.pathTargetKey = '';
                    arrived = true;
                }
            } else {
                rover.x += (dx / dist) * moveStep;
                rover.y += (dy / dist) * moveStep;
                rover.col = Math.max(0, Math.min(b.cols - 1, Math.floor(rover.x / TILE_SIZE)));
                rover.row = Math.max(0, Math.min(b.rows - 1, Math.floor(rover.y / TILE_SIZE)));

                const lastTrack = rover.tracks[rover.tracks.length - 1];
                if (!lastTrack || Math.hypot(rover.x - lastTrack.x, rover.y - lastTrack.y) > 12) {
                    rover.tracks.push({ x: rover.x, y: rover.y, angle: rover.facing, age: 0, onRoad });
                    if (rover.tracks.length > 64) rover.tracks.shift();
                }

                if (!onRoad && Math.random() < stepDt * 16) {
                    spawnRegolithDust(rover.x, rover.y, 1, 0.75);
                }
            }

            if (adapter && movementSeconds > 0) {
                const loadFraction = getRoverLoadFraction(adapter);
                const drainPct =
                    ROVER_TUNING.travelDrainPctPerSimSecond *
                    movementSeconds *
                    (1 + ROVER_TUNING.loadDrainMultiplier * loadFraction);
                adapter.batteryPct -= drainPct;
            }

            // Passive 3x3 trail vision while SRV-02 enters each new tile in transit
            if (
                rover === b.surveyBot &&
                (rover.col !== prevCol ||
                    rover.row !== prevRow ||
                    rover.lastTrailCol !== rover.col ||
                    rover.lastTrailRow !== rover.row)
            ) {
                rover.lastTrailCol = rover.col;
                rover.lastTrailRow = rover.row;
                const trail = revealSquare(rover.col, rover.row, 1);
                if (trail.newlyRevealed > 0 || trail.discoveredAnomalies.length > 0) {
                    if (trail.discoveredAnomalies.length > 0) {
                        const labels = trail.discoveredAnomalies.map((a) => {
                            const c = a.type === 'wreckage'
                                ? coordCode(a.col, a.row)
                                : coordCode(a.vx, a.vy);
                            if (a.type === 'ice') return `Ice Pocket [${c}]`;
                            if (a.type === 'vein') return `Rich Regolith Vein [${c}]`;
                            return `Precursor Wreckage [${c}]`;
                        });
                        AudioFX.playStepTap();
                        GameState.showToast(
                            'SRV-02 TRAIL SENSOR CONTACT',
                            `Passive 3×3 sweep spotted ${labels.join(', ')} en route.`,
                            'cyan',
                            4.6
                        );
                    }
                    GameState.emit('BUILDER_UPDATED');
                }
            }

            return arrived;
        }

        // Physical Supply Pods adjacent to Lunar Lander auto-unload after 3s (scaled by game speed)
        const simScaledDt = dt * b.speed;
        for (let i = b.supplyPods.length - 1; i >= 0; i--) {
            const pod = b.supplyPods[i];
            if (pod.status === 'AUTO_UNLOADING') {
                if (pod.precisionMode !== 'precision' || getLanderFootprintDistance(pod.col, pod.row) > 1) {
                    pod.status = 'AWAITING_RETRIEVAL';
                    pod.autoUnloadRemaining = 0;
                    pod.adjacentToLander = false;
                    GameState.showToast(
                        'SUPPLY POD AWAITING RETRIEVAL',
                        `Dispatch a rover to retrieve pod #${String(pod.deliveryNum).padStart(2, '0')}.`,
                        'amber',
                        4.5
                    );
                    continue;
                }
                pod.autoUnloadRemaining = Math.max(0, (pod.autoUnloadRemaining || 0) - simScaledDt);
                if (pod.autoUnloadRemaining <= 0) {
                    finalizePodDelivery(pod, null);
                }
            }
        }

        // Survey Bot Rover (SRV-02): passive 3x3 trail vision, 4s/2.5s scan, return-to-Lander, 25s/10s recharge
        const bot = b.surveyBot;
        const roverDt = dt * b.speed;
        if (bot.radiationFault) {
            bot.onRoad = false;
            if (bot.faultRepairing && b.solarFlare.state !== 'ACTIVE') {
                bot.faultRepairProgress = Math.min(
                    1,
                    (bot.faultRepairProgress || 0) + simScaledDt / 2.5
                );
                if (bot.faultRepairProgress >= 1) {
                    bot.radiationFault = false;
                    bot.faultRepairing = false;
                    bot.faultRepairProgress = 0;
                    // Resume haul cleanly if carrying or assigned a pod!
                    if (bot.carryingPod) {
                        setRoverReturnTarget(createRoverAdapter('survey', bot), 'HAULING_BACK');
                    } else if (bot.haulPodId) {
                        const p = b.supplyPods.find((x) => x.id === bot.haulPodId);
                        if (p) {
                            bot.state = 'HAULING_OUT';
                            bot.targetCol = p.col;
                            bot.targetRow = p.row;
                        } else {
                            bot.haulPodId = null;
                            bot.state = 'IDLE';
                        }
                    } else if (bot.needsRechargeAfterReturn || !bot.dockedBuildingId) {
                        setRoverReturnTarget(createRoverAdapter('survey', bot));
                    } else {
                        bot.state = 'IDLE';
                    }
                    b.ripples.push({ x: bot.x, y: bot.y, age: 0, maxAge: 1.0, color: '#10b981' });
                    AudioFX.playObjectRestored();
                    GameState.showToast(
                        'SRV-02 REBOOT COMPLETE · ONLINE',
                        'Radiation fault cleared. Survey Bot telemetry nominal.',
                        'emerald',
                        4.2
                    );
                    GameState.emit('BUILDER_UPDATED');
                    ActiveSave.save('autosave');
                }
            }
        } else if (bot.state === 'MOVING' && bot.targetCol !== null && bot.targetRow !== null) {
            const arrived = stepRoverToward(bot, bot.targetCol, bot.targetRow, 92, roverDt);
            if (arrived) {
                bot.state = 'SCANNING';
                bot.scanProgress = 0;
                bot.scanDuration = getSurveyScanDuration();
                AudioFX.playStepTap();
                GameState.emit('BUILDER_UPDATED');
            }
        } else if (bot.state === 'SCANNING' && bot.targetCol !== null) {
            bot.onRoad = false;
            bot.scanProgress += simScaledDt / Math.max(0.5, bot.scanDuration || getSurveyScanDuration());
            if (bot.scanProgress >= 1) {
                completeSurveySweep(bot.targetCol, bot.targetRow);
            }
        } else if (bot.state === 'RETURNING') {
            const adapter = createRoverAdapter('survey', bot);
            const shelter = ensureRoverDockTarget(adapter);
            const arrived = stepRoverToward(bot, bot.targetCol, bot.targetRow, 96, roverDt);
            if (arrived) {
                const overflow =
                    getShelterUse(shelter.id, bot) >= shelter.capacity &&
                    !bot.emergencyDocked;
                snapRoverIntoShelter(adapter, shelter.id, overflow);
                bot.needsRechargeAfterReturn = false;
                bot.rechargeRemaining = 0;
                GameState.emit('BUILDER_UPDATED');
            }
        } else if (bot.state === 'RECHARGING') {
            bot.onRoad = false;
        } else if (bot.state === 'HAULING_OUT' && bot.haulPodId) {
            const pod = b.supplyPods.find((p) => p.id === bot.haulPodId);
            if (!pod) {
                bot.haulPodId = null;
                bot.state = 'IDLE';
            } else {
                const arrived = stepRoverToward(bot, pod.col, pod.row, 92, roverDt);
                if (arrived) {
                    bot.state = 'LOADING_POD';
                    bot.loadProgress = 0;
                    bot.onRoad = false;
                    AudioFX.playStepTap();
                }
            }
        } else if (bot.state === 'LOADING_POD' && bot.haulPodId) {
            const pod = b.supplyPods.find((p) => p.id === bot.haulPodId);
            if (!pod) {
                bot.haulPodId = null;
                bot.state = 'IDLE';
            } else {
                bot.loadProgress = Math.min(1, (bot.loadProgress || 0) + simScaledDt / 0.85);
                if (bot.loadProgress >= 1) {
                    pod.status = 'IN_TRANSIT_CARGO';
                    bot.carryingPod = pod;
                    setRoverReturnTarget(createRoverAdapter('survey', bot), 'HAULING_BACK');
                    AudioFX.playSelect();
                    GameState.emit('BUILDER_UPDATED');
                }
            }
        } else if (bot.state === 'HAULING_BACK' && bot.carryingPod) {
            const adapter = createRoverAdapter('survey', bot);
            const shelter = ensureRoverDockTarget(adapter);
            const arrived = stepRoverToward(bot, bot.targetCol, bot.targetRow, 86, roverDt);
            if (arrived) {
                const delivered = bot.carryingPod;
                bot.carryingPod = null;
                bot.haulPodId = null;
                snapRoverIntoShelter(adapter, shelter.id);
                finalizePodDelivery(delivered, 'SRV-02');
            }
        } else {
            bot.onRoad = false;
        }

        // Dedicated Cargo Rover Fleet (CRG-01..N): parallel pod retrieval & automated road haulage
        const cargoFleet = ensureCargoFleet();
        autoMigrateDockedRoversToGarages();
        const getReservedHoppers = (excludeId) => {
            const set = new Set();
            for (let j = 0; j < cargoFleet.length; j++) {
                const other = cargoFleet[j];
                if (!other || other.id === excludeId) continue;
                if (
                    (other.state === 'RES_TO_PICKUP' || other.state === 'RES_LOADING') &&
                    other.haulJob &&
                    other.haulJob.structId
                ) {
                    set.add(other.haulJob.structId);
                }
            }
            return set;
        };

        for (let rIdx = 0; rIdx < cargoFleet.length; rIdx++) {
            const cr = cargoFleet[rIdx];
            const adapter = createRoverAdapter('cargo', cr);

            if (cr.radiationFault) {
                cr.onRoad = false;
                if (cr.faultRepairing && b.solarFlare.state !== 'ACTIVE') {
                    cr.faultRepairProgress = Math.min(
                        1,
                        (cr.faultRepairProgress || 0) + simScaledDt / 2.5
                    );
                    if (cr.faultRepairProgress >= 1) {
                        cr.radiationFault = false;
                        cr.faultRepairing = false;
                        cr.faultRepairProgress = 0;
                        if (cr.carryingPod) {
                            setRoverReturnTarget(adapter, 'HAULING_BACK');
                        } else if (cr.haulPodId) {
                            const p = b.supplyPods.find((x) => x.id === cr.haulPodId);
                            if (p) {
                                cr.state = 'HAULING_OUT';
                                cr.targetCol = p.col;
                                cr.targetRow = p.row;
                            } else {
                                cr.haulPodId = null;
                                cr.state = 'IDLE';
                            }
                        } else {
                            setRoverReturnTarget(adapter);
                        }
                        b.ripples.push({ x: cr.x, y: cr.y, age: 0, maxAge: 1.0, color: '#10b981' });
                        AudioFX.playObjectRestored();
                        GameState.showToast(
                            `${cr.callsign} REBOOT COMPLETE · ONLINE`,
                            'Cargo Rover radiation fault cleared. Resuming haul operations.',
                            'emerald',
                            4.0
                        );
                        GameState.emit('BUILDER_UPDATED');
                        ActiveSave.save('autosave');
                    }
                }
            } else if (cr.state === 'HAULING_OUT' && cr.haulPodId) {
                const pod = b.supplyPods.find((p) => p.id === cr.haulPodId);
                if (!pod) {
                    cr.haulPodId = null;
                    setRoverReturnTarget(adapter);
                } else {
                    const arrived = stepRoverToward(cr, pod.col, pod.row, 108, roverDt);
                    if (arrived) {
                        cr.state = 'LOADING_POD';
                        cr.loadProgress = 0;
                        cr.onRoad = false;
                        AudioFX.playStepTap();
                    }
                }
            } else if (cr.state === 'LOADING_POD' && cr.haulPodId) {
                const pod = b.supplyPods.find((p) => p.id === cr.haulPodId);
                if (!pod) {
                    cr.haulPodId = null;
                    cr.state = 'RETURNING';
                } else {
                    cr.loadProgress = Math.min(1, (cr.loadProgress || 0) + simScaledDt / 0.65);
                    if (cr.loadProgress >= 1) {
                        pod.status = 'IN_TRANSIT_CARGO';
                        cr.carryingPod = pod;
                        setRoverReturnTarget(adapter, 'HAULING_BACK');
                        AudioFX.playSelect();
                        GameState.emit('BUILDER_UPDATED');
                    }
                }
            } else if (cr.state === 'HAULING_BACK' && cr.carryingPod) {
                const shelter = ensureRoverDockTarget(adapter);
                const arrived = stepRoverToward(cr, cr.targetCol, cr.targetRow, 102, roverDt);
                if (arrived) {
                    const delivered = cr.carryingPod;
                    cr.carryingPod = null;
                    cr.haulPodId = null;
                    snapRoverIntoShelter(adapter, shelter.id);
                    finalizePodDelivery(delivered, cr.callsign);
                }
            } else if (cr.state === 'RES_TO_PICKUP') {
                const job = cr.haulJob;
                const src = job && b.structures.find((s) => s.id === job.structId);
                if (!job || !src || !src.connectedToHub) {
                    cr.haulJob = null;
                    setRoverReturnTarget(adapter);
                } else {
                    const arrived = stepRoverToward(cr, job.pickupCol, job.pickupRow, 108, roverDt);
                    if (arrived) {
                        cr.state = 'RES_LOADING';
                        cr.loadProgress = 0;
                        cr.onRoad = false;
                    }
                }
            } else if (cr.state === 'RES_LOADING') {
                const job = cr.haulJob;
                const src = job && b.structures.find((s) => s.id === job.structId);
                if (!job || !src) {
                    cr.haulJob = null;
                    setRoverReturnTarget(adapter);
                } else {
                    cr.loadProgress = Math.min(
                        1,
                        (cr.loadProgress || 0) + simScaledDt / HAUL_CONFIG.loadTimeSec
                    );
                    if (cr.loadProgress >= 1) {
                        const loaded = loadFromHopper(src, getCargoRoverCapacity(cr), b.resources);
                        if (getCargoTotal(loaded) > 0.05) {
                            cr.resourceCargo = loaded;
                            const primaryRes = getPrimaryCargoResource(loaded);
                            const drop = findNearestDropoff(
                                cr.col,
                                cr.row,
                                primaryRes,
                                b,
                                BUILD_CATALOG,
                                src.id
                            );
                            cr.haulJob = { ...job, dropoff: drop };
                            cr.targetCol = drop.col;
                            cr.targetRow = drop.row;
                            cr.state = 'RES_TO_DROPOFF';
                            cr.loadProgress = 0;
                        } else {
                            cr.haulJob = null;
                            cr.state = 'RETURNING';
                        }
                        GameState.emit('BUILDER_UPDATED');
                    }
                }
            } else if (cr.state === 'RES_TO_DROPOFF') {
                const drop = cr.haulJob && cr.haulJob.dropoff;
                const fallbackDock = getLanderDockTile(cr.col, cr.row);
                const dropCol = drop ? drop.col : fallbackDock.col;
                const dropRow = drop ? drop.row : fallbackDock.row;
                const arrived = stepRoverToward(cr, dropCol, dropRow, 102, roverDt);
                if (arrived) {
                    cr.state = 'RES_UNLOADING';
                    cr.loadProgress = 0;
                    cr.onRoad = false;
                }
            } else if (cr.state === 'RES_UNLOADING') {
                cr.loadProgress = Math.min(
                    1,
                    (cr.loadProgress || 0) + simScaledDt / HAUL_CONFIG.unloadTimeSec
                );
                if (cr.loadProgress >= 1) {
                    const delivery = unloadCargoToColony(cr.resourceCargo, b.resources);
                    const drop = cr.haulJob && cr.haulJob.dropoff;
                    if (delivery.total > 0.05 && delivery.text) {
                        const fx = drop ? drop.centerCol * TILE_SIZE : cr.x;
                        const fy = drop ? drop.centerRow * TILE_SIZE - 14 : cr.y - 14;
                        if (!Array.isArray(b.floatTexts)) b.floatTexts = [];
                        b.floatTexts.push({
                            x: fx,
                            y: fy,
                            text: delivery.text,
                            color: delivery.color,
                            age: 0,
                            maxAge: 2.0,
                        });
                        b.ripples.push({
                            x: fx,
                            y: fy + 14,
                            age: 0,
                            maxAge: 0.9,
                            color: delivery.color,
                        });
                    }
                    cr.resourceCargo = null;
                    cr.haulJob = null;
                    cr.loadProgress = 0;
                    recalcColonyBudgets();

                    const stormSafe =
                        !isSafeModeOn() && !(b.solarFlare && b.solarFlare.state === 'ACTIVE');
                    const nextJob = stormSafe
                        ? findBestHaulJob(b, cr, BUILD_CATALOG, getReservedHoppers(cr.id))
                        : null;
                    if (
                        nextJob &&
                        canDispatchRover(adapter, nextJob.pickupCol, nextJob.pickupRow, 108, 102, 1)
                    ) {
                        cr.haulJob = nextJob;
                        cr.dockedBuildingId = null;
                        cr.dockTargetBuildingId = null;
                        cr.emergencyDocked = false;
                        cr.dockElapsedSec = 0;
                        cr.targetCol = nextJob.pickupCol;
                        cr.targetRow = nextJob.pickupRow;
                        cr.state = 'RES_TO_PICKUP';
                    } else {
                        setRoverReturnTarget(adapter);
                    }
                    GameState.emit('BUILDER_UPDATED');
                }
            } else if (cr.state === 'RETURNING') {
                const shelter = ensureRoverDockTarget(adapter);
                const arrived = stepRoverToward(cr, cr.targetCol, cr.targetRow, 108, roverDt);
                if (arrived) {
                    const overflow =
                        getShelterUse(shelter.id, cr) >= shelter.capacity &&
                        !cr.emergencyDocked;
                    snapRoverIntoShelter(adapter, shelter.id, overflow);
                    if (cr.resourceCargo && getCargoTotal(cr.resourceCargo) > 0.05) {
                        unloadCargoToColony(cr.resourceCargo, b.resources);
                        cr.resourceCargo = null;
                        recalcColonyBudgets();
                    }
                    GameState.emit('BUILDER_UPDATED');
                }
            } else if (cr.state === 'RECHARGING' && !cr.dockedBuildingId) {
                setRoverReturnTarget(adapter);
            } else {
                cr.onRoad = false;
                const stormSafe =
                    !isSafeModeOn() && !(b.solarFlare && b.solarFlare.state === 'ACTIVE');
                if ((cr.state === 'IDLE' || cr.state === 'RECHARGING') && stormSafe && cr.dockedBuildingId) {
                    cr.haulScanCooldown = (cr.haulScanCooldown || 0) - dt;
                    if (cr.haulScanCooldown <= 0) {
                        cr.haulScanCooldown = 0.5 + rIdx * 0.12;
                        const job = findBestHaulJob(b, cr, BUILD_CATALOG, getReservedHoppers(cr.id));
                        if (
                            job &&
                            canDispatchRover(adapter, job.pickupCol, job.pickupRow, 108, 102, 1)
                        ) {
                            cr.haulJob = job;
                            cr.dockedBuildingId = null;
                            cr.dockTargetBuildingId = null;
                            cr.emergencyDocked = false;
                            cr.dockElapsedSec = 0;
                            cr.targetCol = job.pickupCol;
                            cr.targetRow = job.pickupRow;
                            cr.loadProgress = 0;
                            cr.state = 'RES_TO_PICKUP';
                            GameState.emit('BUILDER_UPDATED');
                        }
                    }
                }
            }

            for (let i = cr.tracks.length - 1; i >= 0; i--) {
                cr.tracks[i].age += dt;
                if (cr.tracks[i].age > 18) cr.tracks.splice(i, 1);
            }
        }
        syncLegacyCargoSummary();
        updateRoverBatteryPolicies();

        // Autonomous Repair Bot (REP-01 — deployed by Tier 4 Maintenance Bay)
        const maintBay = b.structures.find((s) => s.type === 'maintenance_bay');
        const maintBayDock = maintBay ? getStructureCenterTile(maintBay) : null;
        if (!b.repairBot) {
            b.repairBot = {
                active: false,
                x: 0,
                y: 0,
                col: b.landerCol,
                row: b.landerRow,
                facing: 0,
                targetCol: null,
                targetRow: null,
                targetStructId: null,
                state: 'STANDBY',
                repairProgress: 0,
                repairDuration: 2.5,
                onRoad: false,
                tracks: [],
            };
        }
        const rb = b.repairBot;
        if (!maintBay) {
            if (rb.active) {
                rb.active = false;
                rb.state = 'STANDBY';
                rb.targetStructId = null;
                rb.targetCol = null;
                rb.targetRow = null;
                rb.onRoad = false;
                rb.tracks = [];
            }
        } else {
            if (!rb.active || (rb.x === 0 && rb.y === 0)) {
                const bayPos = tileCenter(maintBayDock.col, maintBayDock.row);
                rb.active = true;
                rb.x = bayPos.x;
                rb.y = bayPos.y;
                rb.col = maintBayDock.col;
                rb.row = maintBayDock.row;
                rb.state = b.solarFlare && b.solarFlare.safeModeEnabled ? 'SHELTERED' : 'STANDBY';
            }
            const bayOperational =
                !b.resources.brownout && !maintBay.surgeDamaged && !maintBay.understaffed && !b.nightModeEnabled;
            const safeModePaused = Boolean(b.solarFlare && b.solarFlare.safeModeEnabled);
            const stormActive = Boolean(b.solarFlare && b.solarFlare.state === 'ACTIVE');

            const findNextRepairTarget = () => {
                let best = null;
                let bestCond = Infinity;
                for (let i = 0; i < b.structures.length; i++) {
                    const s = b.structures[i];
                    if (!isWearableStruct(s)) continue;
                    const cond = getStructCondition(s);
                    if (cond >= 75) continue;
                    if (s.surgeDamaged && stormActive) continue;
                    const rCost = getRepairCost(s);
                    if (rCost <= 0 || b.resources.regolith < rCost) continue;
                    if (cond < bestCond) {
                        bestCond = cond;
                        best = s;
                    }
                }
                return best;
            };

            if (rb.state === 'SHELTERED') {
                rb.onRoad = false;
                if (!safeModePaused) {
                    rb.state = 'STANDBY';
                    GameState.emit('BUILDER_UPDATED');
                }
            } else if (rb.state === 'STANDBY') {
                rb.onRoad = false;
                if (safeModePaused) {
                    rb.state = 'SHELTERED';
                    GameState.emit('BUILDER_UPDATED');
                } else if (bayOperational) {
                    const nextTarget = findNextRepairTarget();
                    if (nextTarget) {
                        rb.state = 'EN_ROUTE';
                        rb.targetStructId = nextTarget.id;
                        rb.targetCol = nextTarget.col;
                        rb.targetRow = nextTarget.row;
                        rb.repairProgress = 0;
                        GameState.emit('BUILDER_UPDATED');
                    }
                }
            } else if (rb.state === 'EN_ROUTE') {
                if (safeModePaused || !bayOperational) {
                    rb.state = 'RETURNING';
                    rb.targetStructId = null;
                    rb.targetCol = maintBayDock.col;
                    rb.targetRow = maintBayDock.row;
                    GameState.emit('BUILDER_UPDATED');
                } else {
                    const target = b.structures.find((s) => s.id === rb.targetStructId);
                    const targetCost = target ? getRepairCost(target) : 0;
                    if (
                        !target ||
                        getStructCondition(target) >= 100 ||
                        (target.surgeDamaged && stormActive) ||
                        b.resources.regolith < targetCost
                    ) {
                        const nextTarget = findNextRepairTarget();
                        if (nextTarget) {
                            rb.targetStructId = nextTarget.id;
                            rb.targetCol = nextTarget.col;
                            rb.targetRow = nextTarget.row;
                        } else {
                            rb.state = 'RETURNING';
                            rb.targetStructId = null;
                            rb.targetCol = maintBayDock.col;
                            rb.targetRow = maintBayDock.row;
                        }
                        GameState.emit('BUILDER_UPDATED');
                    } else {
                        const arrived = stepRoverToward(rb, target.col, target.row, 96, roverDt);
                        if (arrived) {
                            rb.state = 'REPAIRING';
                            rb.repairProgress = 0;
                            rb.repairDuration = 2.5;
                            rb.onRoad = false;
                            GameState.emit('BUILDER_UPDATED');
                        }
                    }
                }
            } else if (rb.state === 'REPAIRING') {
                rb.onRoad = false;
                const target = b.structures.find((s) => s.id === rb.targetStructId);
                if (!target || !bayOperational) {
                    rb.state = 'RETURNING';
                    rb.targetStructId = null;
                    rb.targetCol = maintBayDock.col;
                    rb.targetRow = maintBayDock.row;
                    rb.repairProgress = 0;
                    GameState.emit('BUILDER_UPDATED');
                } else {
                    rb.repairProgress = Math.min(
                        1,
                        (rb.repairProgress || 0) + simScaledDt / Math.max(0.5, rb.repairDuration || 2.5)
                    );
                    if (rb.repairProgress >= 1) {
                        const rCost = getRepairCost(target);
                        if (rCost > 0 && b.resources.regolith >= rCost) {
                            b.resources.regolith = Math.max(0, b.resources.regolith - rCost);
                            target.condition = 100;
                            if (target.surgeDamaged && !stormActive) {
                                target.surgeDamaged = false;
                                target.repairing = false;
                                target.repairProgress = 0;
                                delete target.hazardDamageSource;
                            }
                            const pos = tileCenter(target.col, target.row);
                            b.ripples.push({ x: pos.x, y: pos.y, age: 0, maxAge: 1.0, color: '#fb923c' });
                            recalcColonyBudgets();
                            AudioFX.playObjectRestored();
                            const tSpec = BUILD_CATALOG[target.type];
                            GameState.showToast(
                                `REP-01 REPAIRED · ${tSpec ? tSpec.name.toUpperCase() : 'MODULE'} [${coordCode(target.col, target.row)}]`,
                                `Restored to 100% structural condition (${rCost}t Regolith).`,
                                'emerald',
                                3.6
                            );
                            ActiveSave.save('auto-repair');
                        }
                        rb.repairProgress = 0;
                        const nextTarget =
                            !safeModePaused && bayOperational ? findNextRepairTarget() : null;
                        if (nextTarget) {
                            rb.state = 'EN_ROUTE';
                            rb.targetStructId = nextTarget.id;
                            rb.targetCol = nextTarget.col;
                            rb.targetRow = nextTarget.row;
                        } else {
                            rb.state = 'RETURNING';
                            rb.targetStructId = null;
                            rb.targetCol = maintBayDock.col;
                            rb.targetRow = maintBayDock.row;
                        }
                        GameState.emit('BUILDER_UPDATED');
                    }
                }
            } else if (rb.state === 'RETURNING') {
                const arrived = stepRoverToward(
                    rb, maintBayDock.col, maintBayDock.row, 96, roverDt
                );
                if (arrived) {
                    const bayPos = tileCenter(maintBayDock.col, maintBayDock.row);
                    rb.x = bayPos.x;
                    rb.y = bayPos.y;
                    rb.col = maintBayDock.col;
                    rb.row = maintBayDock.row;
                    rb.targetStructId = null;
                    rb.targetCol = null;
                    rb.targetRow = null;
                    rb.onRoad = false;
                    rb.state = safeModePaused ? 'SHELTERED' : 'STANDBY';
                    GameState.emit('BUILDER_UPDATED');
                }
            }

            if (!Array.isArray(rb.tracks)) rb.tracks = [];
            for (let i = rb.tracks.length - 1; i >= 0; i--) {
                rb.tracks[i].age += dt;
                if (rb.tracks[i].age > 18) rb.tracks.splice(i, 1);
            }
        }

        // Advance active surge-damaged module repairs (3.5s at 1x, paused during full brownout)
        let anyRepaired = false;
        b.structures.forEach((s) => {
            if (
                s.surgeDamaged &&
                s.repairing &&
                !b.resources.brownout &&
                (b.solarFlare.state !== 'ACTIVE' ||
                    s.hazardDamageSource === 'MICROMETEORITE')
            ) {
                s.repairProgress = Math.min(1, (s.repairProgress || 0) + (dt * b.speed) / 3.5);
                if (s.repairProgress >= 1) {
                    s.surgeDamaged = false;
                    s.repairing = false;
                    s.repairProgress = 0;
                    delete s.hazardDamageSource;
                    anyRepaired = true;
                    const spec = BUILD_CATALOG[s.type];
                    const pos = tileCenter(s.col, s.row);
                    b.ripples.push({ x: pos.x, y: pos.y, age: 0, maxAge: 1.0, color: '#10b981' });
                    AudioFX.playObjectRestored();
                    GameState.showToast(
                        `MODULE RESTORED · ${spec ? spec.name.toUpperCase() : 'UNIT'} [${coordCode(s.col, s.row)}]`,
                        'Surge breakers reset. Full production output restored to colony bus.',
                        'emerald',
                        4.2
                    );
                }
            }
        });
        if (anyRepaired) {
            recalcColonyBudgets();
            GameState.emit('BUILDER_UPDATED');
            ActiveSave.save('repair');
        }

        // Advance active Landing Pad site-prep grading & sintering jobs (4s at 1x)
        if (Array.isArray(b.sitePrepJobs) && b.sitePrepJobs.length > 0) {
            let anyPrepped = false;
            for (let i = b.sitePrepJobs.length - 1; i >= 0; i--) {
                const job = b.sitePrepJobs[i];
                job.progress = Math.min(
                    1,
                    (job.progress || 0) + simScaledDt / Math.max(0.5, job.duration || 4.0)
                );
                if (job.progress >= 1) {
                    setFootprintPrepped(job.col, job.row, job.w || 2, job.h || 2, true);
                    b.sitePrepJobs.splice(i, 1);
                    anyPrepped = true;
                    const pos = getFootprintCenterPx(
                        job.col, job.row, job.w || 2, job.h || 2, TILE_SIZE
                    );
                    b.ripples.push({ x: pos.x, y: pos.y, age: 0, maxAge: 1.1, color: '#38bdf8' });
                    AudioFX.playObjectRestored();
                    GameState.showToast(
                        `SITE PREPPED · SINTERED APRON READY [${coordCode(job.col, job.row)}]`,
                        'Compacted 2×2 sintered apron complete. You can now construct the Landing Pad here.',
                        'emerald',
                        5.0
                    );
                }
            }
            if (anyPrepped) {
                GameState.emit('BUILDER_UPDATED');
                ActiveSave.save('site-prep');
            }
        }

        // Advance active Tier 4+ Heavy Crater Grading jobs
        if (Array.isArray(b.craterGradeJobs) && b.craterGradeJobs.length > 0) {
            let anyGraded = false;
            for (let i = b.craterGradeJobs.length - 1; i >= 0; i--) {
                const job = b.craterGradeJobs[i];
                job.progress = Math.min(
                    1,
                    (job.progress || 0) + simScaledDt / Math.max(0.5, job.duration || 6.0)
                );
                if (job.progress >= 1) {
                    const crater = Array.isArray(b.craters)
                        ? b.craters.find((c) => c.id === job.craterId)
                        : null;
                    if (crater) crater.graded = true;
                    b.craterGradeJobs.splice(i, 1);
                    anyGraded = true;
                    b.ripples.push({
                        x: job.cx * TILE_SIZE,
                        y: job.cy * TILE_SIZE,
                        age: 0,
                        maxAge: 1.4,
                        color: '#10b981',
                    });
                    AudioFX.playObjectRestored();
                    GameState.showToast(
                        'CRATER GRADED · TERRAIN RECLAIMED',
                        'Crater bowl backfilled and compacted. Area is now clear for roads and structures.',
                        'emerald',
                        5.2
                    );
                }
            }
            if (anyGraded) {
                terrainKey = '';
                computeView(viewW, viewH, viewDpr);
                GameState.emit('BUILDER_UPDATED');
                ActiveSave.save('crater-graded');
            }
        }

        for (let i = bot.tracks.length - 1; i >= 0; i--) {
            bot.tracks[i].age += dt;
            if (bot.tracks[i].age > 18) bot.tracks.splice(i, 1);
        }

        const prof = getProfile();
        const simHours = dt * 0.72 * b.speed;
        b.solarHours += simHours;

        const phase = (b.solarHours % prof.cycleHours) / prof.cycleHours;
        if (prof.cycleMode === 'polar') {
            const wave = 0.5 + 0.5 * Math.sin(phase * Math.PI * 2);
            b.solarFactor = prof.minSolar + (prof.maxSolar - prof.minSolar) * wave;
            b.isNight = false;
        } else {
            if (phase < 0.5) {
                const sunArc = Math.sin((phase / 0.5) * Math.PI);
                b.solarFactor = Math.max(0.12, Math.pow(sunArc, 0.55) * prof.maxSolar);
                b.isNight = false;
            } else {
                b.solarFactor = 0.0;
                b.isNight = true;
            }
        }

        const nightModeExitedAtDaybreak = b.nightModeEnabled && !b.isNight;
        if (nightModeExitedAtDaybreak) b.nightModeEnabled = false;
        recalcColonyBudgets();
        if (nightModeExitedAtDaybreak) {
            GameState.showToast('NIGHT MODE OFF · DAYLIGHT', 'Non-essential loads restored.', 'cyan', 4.0);
            GameState.emit('BUILDER_UPDATED');
            ActiveSave.save('autosave');
        }
        const res = b.resources;
        const ls = b.lifeSupport;

        res.powerStoredKwh = Math.max(
            0,
            Math.min(res.powerCapacityKwh, res.powerStoredKwh + res.powerNetKw * simHours)
        );
        res.brownout = res.powerStoredKwh <= 0.1 && res.powerNetKw < 0;
        advanceRoverCharging(simScaledDt);

        if (res.regolithPerHr > 0) {
            res.regolith = addCappedResource(res.regolith, res.regolithPerHr * simHours, res.regolithCap);
        }
        if (res.icePerHr > 0) {
            res.ice = addCappedResource(res.ice, res.icePerHr * simHours, res.iceCap);
        }

        tickRemoteHoppers(b, simHours);

        // Melt Ice -> Liquid Water only up to Water Tank headroom + active consumption
        const waterDrainStep = (res.waterDrainPerHr || 0) * simHours;
        const curWater = Number(res.water) || 0;
        const waterAfterDrain = Math.max(0, curWater - waterDrainStep);
        const waterHeadroom = Math.max(0, (res.waterCap || 100) - waterAfterDrain);
        const iceMelted = Math.min(
            res.ice || 0,
            (res.waterMeltPerHr || 0) * simHours,
            waterHeadroom / WATER_BALANCE.iceToWaterRatio
        );
        if (iceMelted > 0) {
            res.ice = Math.max(0, (res.ice || 0) - iceMelted);
        }
        res.water =
            curWater > (res.waterCap || 100)
                ? waterAfterDrain
                : Math.min(res.waterCap || 100, waterAfterDrain + iceMelted * WATER_BALANCE.iceToWaterRatio);

        if (res.propellantNetPerHr > 0 && res.ice > 0 && (res.propellant || 0) < (res.propellantCap || 250)) {
            const propHeadroom = Math.max(0, (res.propellantCap || 250) - (res.propellant || 0));
            const maxIceForProp = propHeadroom / 1.25;
            const iceUsed = Math.min(res.ice, (res.propellantNetPerHr / 1.5) * 1.2 * simHours, maxIceForProp);
            res.ice = Math.max(0, res.ice - iceUsed);
            res.propellant = addCappedResource(res.propellant, iceUsed * 1.25, res.propellantCap);
        }

        res.regolithFull = (res.regolith || 0) >= (res.regolithCap || 250) - 0.05;
        res.iceFull = (res.ice || 0) >= (res.iceCap || 120) - 0.05;
        res.waterFull = (res.water || 0) >= (res.waterCap || 100) - 0.05;
        res.propellantFull = (res.propellant || 0) >= (res.propellantCap || 250) - 0.05;

        // Tier 5 MTV-01 Cryo Propellant Transfer & Liftoff Sequence
        const mp = b.marsProgram;
        if (mp) {
            const launchPad = b.structures.find((s) => s.type === 'launch_complex');
            const padReady = Boolean(
                launchPad &&
                !launchPad.surgeDamaged &&
                !launchPad.understaffed &&
                !res.brownout &&
                !b.nightModeEnabled &&
                !(b.solarFlare && b.solarFlare.safeModeEnabled)
            );
            if (mp.fuelingActive && !mp.launching && !mp.launched && !b.nightModeEnabled) {
                if (!padReady || mp.stage < 2 || !isCrawlerwayConnected()) {
                    mp.fuelingActive = false;
                    GameState.emit('BUILDER_UPDATED');
                } else if (mp.fuelLoaded < MTV_CONFIG.fuelRequired && (res.propellant || 0) > 0.01) {
                    const needed = MTV_CONFIG.fuelRequired - mp.fuelLoaded;
                    const pumped = Math.min(
                        needed,
                        res.propellant,
                        MTV_CONFIG.fuelPumpPerHr * simHours
                    );
                    res.propellant = Math.max(0, res.propellant - pumped);
                    mp.fuelLoaded = Math.min(MTV_CONFIG.fuelRequired, mp.fuelLoaded + pumped);
                    if (mp.fuelLoaded >= MTV_CONFIG.fuelRequired - 0.01) {
                        mp.fuelLoaded = MTV_CONFIG.fuelRequired;
                        mp.fuelingActive = false;
                        AudioFX.playAllRestored();
                        GameState.showToast(
                            'MTV-01 TANKS PRESSURIZED · 100% FUELED',
                            '1,200 t LH2/LOX loaded. Verify CLEAR solar weather and initiate Trans-Mars Injection!',
                            'emerald',
                            7.0
                        );
                        GameState.emit('BUILDER_UPDATED');
                        ActiveSave.save('mtv-fueled');
                    }
                }
            }

            if (mp.launching && !mp.launched && launchPad) {
                mp.launchAnim = Math.min(1, (mp.launchAnim || 0) + dt / 4.8);
                const padPos = tileCenter(launchPad.col, launchPad.row);
                if (mp.launchAnim < 0.72) {
                    b.shakeTime = Math.max(b.shakeTime, 0.2);
                    if (Math.random() < dt * 28) {
                        spawnRegolithDust(
                            padPos.x,
                            padPos.y,
                            2,
                            2.6,
                            'rgba(251, 191, 36, 0.48)'
                        );
                    }
                }
                if (mp.launchAnim >= 1) {
                    mp.launching = false;
                    mp.launched = true;
                    mp.launchedAtMet = GameState.metSeconds;
                    const t5Def = MILESTONE_DEFS.find((d) => d.id === 'tier5');
                    if (t5Def) completeMilestone(t5Def);
                    if (!GameState.runRecorded) {
                        const site = GameState.committedSite || LANDING_ZONES[0];
                        GameState.runRecorded = true;
                        MissionArchive.recordRun({
                            siteName: site.name,
                            siteCode: site.code,
                            difficulty: site.difficulty,
                            outcome: 'MTV-01 Trans-Mars Launch',
                            isFailure: false,
                            metSeconds: mp.launchedAtMet,
                            peakPopulation: res.peakColonists || res.colonists || 1,
                            rocketsChartered: Math.max(1, GameState.rocketsChartered),
                            awards: (b.milestones && b.milestones.awards) || [],
                        });
                        GameState.emit('ARCHIVE_UPDATED');
                    }
                    ActiveSave.save('mtv-launched');
                    GameState.emit('MARS_LAUNCHED');
                }
            }
        }

        // Gradual structural wear on active modules + extra CME radiation wear when unshielded
        const sfCur = b.solarFlare;
        const dustMitigation = b.inventory.dustFilters > 0 ? 0.75 : 1.0;
        const cmeActiveUnshielded = Boolean(
            sfCur && sfCur.state === 'ACTIVE' && !sfCur.safeModeEnabled
        );
        const cmeIntensity = sfCur ? Math.max(1, Number(sfCur.intensityLevel) || 1) : 1;
        const wearDt = dt * b.speed;
        b.structures.forEach((s) => {
            if (!isWearableStruct(s)) return;
            if (typeof s.condition !== 'number' || Number.isNaN(s.condition)) s.condition = 100;
            const baseRatePerHr =
                s.type === 'sinterer'
                    ? 0.34
                    : s.type === 'solar' || s.type === 'scrubber' || s.type === 'hydroponics'
                        ? 0.26
                        : 0.16;
            const normalWear = baseRatePerHr * simHours * dustMitigation;
            const stormWear = cmeActiveUnshielded
                ? HAZARD_TUNING.ACTIVE_STORM_WEAR_PER_SIM_SECOND *
                  cmeIntensity *
                  wearDt
                : 0;
            s.condition = Math.max(0, s.condition - normalWear - stormWear);
        });

        const o2StepRate =
            typeof res.o2PipedNetPerHr === 'number' ? res.o2PipedNetPerHr : res.o2NetPerHr;
        res.o2Units = Math.max(
            0,
            Math.min(res.o2MaxUnits, res.o2Units + o2StepRate * simHours)
        );

        const foodStepRate =
            typeof res.foodPipedNetPerHr === 'number' ? res.foodPipedNetPerHr : res.foodNetPerHr;
        res.foodUnits = Math.max(
            0,
            Math.min(res.foodMaxUnits, res.foodUnits + foodStepRate * simHours)
        );

        // 1. LOW O2 WARNING (< 20%)
        const o2Pct = (res.o2Units / Math.max(1, res.o2MaxUnits)) * 100;
        if (o2Pct < 20 && !ls.lowO2Warned) {
            ls.lowO2Warned = true;
            AudioFX.playAlert();
            GameState.showToast(
                'CRITICAL: O2 RESERVES BELOW 20%',
                'Colony oxygen reserves have dropped below 20%. Power an O2 Scrubber or charter O2/Water Tanks immediately.',
                'crimson',
                7.0
            );
        } else if (o2Pct >= 23 && ls.lowO2Warned) {
            ls.lowO2Warned = false;
        }

        // 2. LOW FOOD WARNING (< 20%)
        const foodPct = (res.foodUnits / Math.max(1, res.foodMaxUnits)) * 100;
        if (foodPct < 20 && !ls.lowFoodWarned) {
            ls.lowFoodWarned = true;
            AudioFX.playAlert();
            GameState.showToast(
                'CRITICAL: FOOD RESERVES BELOW 20%',
                'Colony rations are critically low. Build a powered Hydroponic Dome or charter MRE Ration Crates from Earth.',
                'amber',
                7.0
            );
        } else if (foodPct >= 23 && ls.lowFoodWarned) {
            ls.lowFoodWarned = false;
        }

        // 3. ZERO O2 EMERGENCY
        const scaledDt = dt * b.speed;
        if (res.o2Units <= 0.001) {
            res.o2Units = 0;

            if (!ls.hypoxiaActive) {
                ls.hypoxiaActive = true;
                ls.graceRemainingSec = ls.graceDurationSec;
                ls.casualtyTimerSec = ls.casualtyIntervalSec;
                ls.alarmTimerSec = 0;
                recalcColonyBudgets();
                GameState.showToast(
                    'LIFE SUPPORT FAILURE — HYPOXIA ALERT',
                    'Colony O2 depleted! Crew & Regolith Sinterers halted. Restore O2 within 20s before crew casualties begin.',
                    'crimson',
                    8.0
                );
                GameState.emit('BUILDER_UPDATED');
            }

            if (ls.graceRemainingSec > 0) {
                ls.graceRemainingSec = Math.max(0, ls.graceRemainingSec - scaledDt);
                if (ls.graceRemainingSec <= 0) {
                    ls.casualtyTimerSec = ls.casualtyIntervalSec;
                    applyColonyCasualty('HYPOXIA');
                    if (ls.colonyLost) return;
                }
            } else {
                ls.casualtyTimerSec -= scaledDt;
                if (ls.casualtyTimerSec <= 0) {
                    ls.casualtyTimerSec += ls.casualtyIntervalSec;
                    applyColonyCasualty('HYPOXIA');
                    if (ls.colonyLost) return;
                }
            }
        } else if (ls.hypoxiaActive) {
            ls.hypoxiaActive = false;
            ls.graceRemainingSec = ls.graceDurationSec;
            ls.casualtyTimerSec = ls.casualtyIntervalSec;
            recalcColonyBudgets();
            AudioFX.playObjectRestored();
            GameState.showToast(
                'O2 RESTORED — HYPOXIA ALERT CLEARED',
                'Colony oxygen restored above 0%. Crew returning to duty and Regolith Sinterers resuming operations.',
                'emerald',
                6.5
            );
            GameState.emit('BUILDER_UPDATED');
        }

        // 4. ZERO FOOD EMERGENCY
        if (res.foodUnits <= 0.001) {
            res.foodUnits = 0;

            if (!ls.starvationActive) {
                ls.starvationActive = true;
                ls.starvationGraceRemainingSec = ls.starvationGraceSec;
                ls.starvationCasualtyTimerSec = ls.starvationCasualtyIntervalSec;
                ls.alarmTimerSec = 0;
                recalcColonyBudgets();
                GameState.showToast(
                    'RATIONS EXHAUSTED — STARVATION ALERT',
                    'Colony food hit 0%! Colony production slowed by 50%. Build a Hydroponic Dome or ship MRE Crates within 30s.',
                    'amber',
                    8.0
                );
                GameState.emit('BUILDER_UPDATED');
            }

            if (ls.starvationGraceRemainingSec > 0) {
                ls.starvationGraceRemainingSec = Math.max(
                    0,
                    ls.starvationGraceRemainingSec - scaledDt
                );
                if (ls.starvationGraceRemainingSec <= 0) {
                    ls.starvationCasualtyTimerSec = ls.starvationCasualtyIntervalSec;
                    applyColonyCasualty('STARVATION');
                    if (ls.colonyLost) return;
                }
            } else {
                ls.starvationCasualtyTimerSec -= scaledDt;
                if (ls.starvationCasualtyTimerSec <= 0) {
                    ls.starvationCasualtyTimerSec += ls.starvationCasualtyIntervalSec;
                    applyColonyCasualty('STARVATION');
                    if (ls.colonyLost) return;
                }
            }
        } else if (ls.starvationActive) {
            ls.starvationActive = false;
            ls.starvationGraceRemainingSec = ls.starvationGraceSec;
            ls.starvationCasualtyTimerSec = ls.starvationCasualtyIntervalSec;
            recalcColonyBudgets();
            AudioFX.playObjectRestored();
            GameState.showToast(
                'RATIONS RESTORED — STARVATION CLEARED',
                'Colony food reserves replenished. Full colony production restored.',
                'emerald',
                6.0
            );
            GameState.emit('BUILDER_UPDATED');
        }
        // 4B. HABITAT THERMAL REGULATION & BROWNOUT HYPOTHERMIA
        if (typeof res.habitatTempC !== 'number') res.habitatTempC = 20.0;
        if (res.brownout) {
            res.habitatTempC = Math.max(-20.0, res.habitatTempC + res.tempRatePerHr * simHours);
        } else {
            res.habitatTempC = Math.min(20.0, res.habitatTempC + 3.6 * simHours);
        }

        if (res.habitatTempC < 10.0 && !ls.lowTempWarned) {
            ls.lowTempWarned = true;
            AudioFX.playAlert();
            GameState.showToast(
                `THERMAL WARNING · HABITAT TEMP ${res.habitatTempC.toFixed(1)}°C`,
                'Bus power at 0% — habitat heaters offline. Restore power or engage Safe Mode to shed non-essential load before cabin temp hits 0°C.',
                'amber',
                7.0
            );
        } else if (res.habitatTempC >= 12.0 && ls.lowTempWarned) {
            ls.lowTempWarned = false;
        }

        if (res.habitatTempC <= 0.001) {
            res.habitatTempC = 0;

            if (!ls.hypothermiaActive) {
                ls.hypothermiaActive = true;
                ls.hypothermiaGraceRemainingSec = ls.hypothermiaGraceSec || 20;
                ls.hypothermiaCasualtyTimerSec = 10;
                ls.alarmTimerSec = 0;
                GameState.showToast(
                    'LIFE SUPPORT FAILURE — CABIN HYPOTHERMIA (0.0°C)',
                    'Habitats have frozen! Restore colony power within 20s to re-energize heaters before crew casualties begin.',
                    'crimson',
                    22.0
                );
                GameState.emit('BUILDER_UPDATED');
            }

            if (ls.hypothermiaGraceRemainingSec > 0) {
                ls.hypothermiaGraceRemainingSec = Math.max(
                    0,
                    ls.hypothermiaGraceRemainingSec - scaledDt
                );
                if (ls.hypothermiaGraceRemainingSec <= 0) {
                    ls.hypothermiaCasualtyTimerSec = 10;
                    applyColonyCasualty('HYPOTHERMIA');
                    if (ls.colonyLost) return;
                }
            } else {
                ls.hypothermiaCasualtyTimerSec -= scaledDt;
                if (ls.hypothermiaCasualtyTimerSec <= 0) {
                    ls.hypothermiaCasualtyTimerSec += 10;
                    applyColonyCasualty('HYPOTHERMIA');
                    if (ls.colonyLost) return;
                }
            }
        } else if (ls.hypothermiaActive) {
            ls.hypothermiaActive = false;
            ls.hypothermiaGraceRemainingSec = ls.hypothermiaGraceSec || 20;
            ls.hypothermiaCasualtyTimerSec = 10;
            AudioFX.playObjectRestored();
            GameState.showToast(
                'HEATERS ONLINE — HYPOTHERMIA CLEARED',
                'Habitat temperature rising above 0.0°C. Crew thermal safety restored.',
                'emerald',
                6.0
            );
            GameState.emit('BUILDER_UPDATED');
        }
        if (ls.hypoxiaActive || ls.starvationActive || ls.hypothermiaActive) {
            ls.alarmTimerSec -= dt;
            if (ls.alarmTimerSec <= 0) {
                AudioFX.playHypoxiaAlarm();
                ls.alarmTimerSec = ls.hypoxiaActive
                    ? ls.graceRemainingSec > 0
                        ? 2.2
                        : 1.5
                    : 2.8;
            }
        }


        // 5. COLONY HAZARD DIRECTOR (scaled by b.speed, respects Pause)
        const sf = b.solarFlare;
        const hazardDirector = b.hazardDirector;
        if (hazardDirector.activeHazard === 'MICROMETEORITE') {
            hazardDirector.micrometeoriteAlertRemainingSec = Math.max(
                0,
                (Number(hazardDirector.micrometeoriteAlertRemainingSec) || 0) - dt
            );
            if (hazardDirector.micrometeoriteAlertRemainingSec <= 0) {
                hazardDirector.activeHazard = null;
            }
        }
        if (sf) {
            if (sf.state === 'CLEAR') {
                sf.phase4ElapsedSec = (sf.phase4ElapsedSec || 0) + scaledDt;
                sf.nextFlareInSec = Math.max(
                    0,
                    (Number(sf.nextFlareInSec) || 0) - scaledDt
                );
                if (
                    sf.nextFlareInSec <= 0 &&
                    hazardDirector.activeHazard !== 'MICROMETEORITE'
                ) {
                    sf.state = 'WARNING';
                    if (b.nightModeEnabled) {
                        b.nightModeEnabled = false;
                        recalcColonyBudgets();
                    }
                    sf.warningDurationSec = HAZARD_TUNING.FLARE_WARNING_DURATION_SEC;
                    sf.phaseDurationSec = HAZARD_TUNING.FLARE_WARNING_DURATION_SEC;
                    sf.phaseRemainingSec = sf.phaseDurationSec;
                    sf.surgeApplied = false;
                    sf.flareCount = (sf.flareCount || 0) + 1;
                    hazardDirector.activeHazard = 'SOLAR_FLARE';
                    if (HAZARD_TUNING.AUTO_SET_SPEED_TO_ONE_ON_WARNING) b.speed = 1;
                    AudioFX.playAlert();
                    GameState.showToast(
                        `SOLAR FLARE DETECTED — CME IMPACT IN ${sf.warningDurationSec}s`,
                        'High-energy coronal mass ejection inbound! Engage SAFE MODE / SHIELD GRID and recall SRV-02 to Lander perimeter before impact.',
                        'amber',
                        8.0
                    );
                    GameState.emit('BUILDER_UPDATED');
                    ActiveSave.save('autosave');
                }
            } else if (sf.state === 'WARNING') {
                if (HAZARD_TUNING.AUTO_SET_SPEED_TO_ONE_ON_WARNING) b.speed = 1;
                sf.phaseRemainingSec = Math.max(0, sf.phaseRemainingSec - scaledDt);
                if (sf.phaseRemainingSec <= 0) {
                    const survived = Number(sf.flaresSurvived) || 0;
                    sf.intensityLevel = Math.min(
                        HAZARD_TUNING.FLARE_MAX_INTENSITY,
                        Number(
                            (
                                1 +
                                survived * HAZARD_TUNING.FLARE_INTENSITY_PER_SURVIVED
                            ).toFixed(2)
                        )
                    );
                    sf.stormDurationSec = Math.min(
                        HAZARD_TUNING.FLARE_MAX_STORM_DURATION_SEC,
                        HAZARD_TUNING.FLARE_BASE_STORM_DURATION_SEC +
                            survived * HAZARD_TUNING.FLARE_STORM_DURATION_PER_SURVIVED_SEC
                    );
                    const flareClass =
                        survived >= 4
                            ? 'CLASS X4+'
                            : survived === 3
                                ? 'CLASS X3'
                                : survived === 2
                                    ? 'CLASS X2'
                                    : survived === 1
                                        ? 'CLASS X1'
                                        : 'CLASS M5';

                    sf.state = 'ACTIVE';
                    sf.phaseDurationSec = sf.stormDurationSec;
                    sf.phaseRemainingSec = sf.phaseDurationSec;
                    sf.audioCueTimer =
                        HAZARD_TUNING.RADIATION_AUDIO_CUE_INTERVAL_SEC;
                    AudioFX.playSolarFlareAlert(false);

                    let trippedCount = 0;
                    if (!sf.safeModeEnabled) {
                        trippedCount = triggerElectronicsSurge();
                    }

                    let botFaultedNow = false;
                    if (!isBotInSafeZone() && !bot.radiationFault) {
                        if ((b.inventory.botParts || 0) > 0) {
                            b.inventory.botParts -= 1;
                            b.ripples.push({ x: bot.x, y: bot.y, age: 0, maxAge: 1.1, color: '#10b981' });
                            GameState.showToast(
                                'SRV-02 CME SURGE BYPASSED (−1 BOT PART)',
                                'Redundant avionics board hot-swapped automatically during solar storm.',
                                'emerald',
                                5.0
                            );
                        } else {
                            bot.radiationFault = true;
                            bot.faultRepairing = false;
                            bot.faultRepairProgress = 0;
                            bot.state = 'FAULT';
                            bot.targetCol = null;
                            bot.targetRow = null;
                            bot.scanProgress = 0;
                            botFaultedNow = true;
                            b.ripples.push({ x: bot.x, y: bot.y, age: 0, maxAge: 1.4, color: '#a78bfa' });
                        }
                    }

                    const impactNotes = ['Comms Blackout: Earth Resupply timers paused.'];
                    if (sf.safeModeEnabled) {
                        impactNotes.push('Safe Mode shielded all production modules.');
                    } else if (trippedCount > 0) {
                        impactNotes.push(
                            `Electronics surge tripped ${trippedCount} unshielded module${trippedCount > 1 ? 's' : ''} offline & accelerated hull wear!`
                        );
                    } else {
                        impactNotes.push('Unshielded modules taking elevated radiation wear.');
                    }
                    if (botFaultedNow) {
                        impactNotes.push('SRV-02 stalled by radiation fault away from Lander.');
                    }

                    GameState.showToast(
                        `CME IMPACT (${flareClass}) — ACTIVE SOLAR STORM (${sf.stormDurationSec}s)`,
                        impactNotes.join(' '),
                        trippedCount > 0 || botFaultedNow ? 'crimson' : 'amber',
                        8.0
                    );
                    GameState.emit('BUILDER_UPDATED');
                    ActiveSave.save('autosave');
                }
            } else if (sf.state === 'ACTIVE') {
                // If SRV-02 is still outside Lander perimeter during active storm, bypass with 1 Bot Part or stall it
                if (
                    !isBotInSafeZone() &&
                    !bot.radiationFault &&
                    bot.cmeBypassedFlare !== sf.flareCount
                ) {
                    if ((b.inventory.botParts || 0) > 0) {
                        b.inventory.botParts -= 1;
                        bot.cmeBypassedFlare = sf.flareCount;
                        b.ripples.push({ x: bot.x, y: bot.y, age: 0, maxAge: 1.1, color: '#10b981' });
                        AudioFX.playObjectRestored();
                        GameState.showToast(
                            'SRV-02 CME SURGE BYPASSED (−1 BOT PART)',
                            'Redundant avionics board hot-swapped automatically during solar storm.',
                            'emerald',
                            5.0
                        );
                    } else {
                        bot.radiationFault = true;
                        bot.faultRepairing = false;
                        bot.faultRepairProgress = 0;
                        bot.state = 'FAULT';
                        bot.targetCol = null;
                        bot.targetRow = null;
                        bot.scanProgress = 0;
                        b.ripples.push({ x: bot.x, y: bot.y, age: 0, maxAge: 1.3, color: '#a78bfa' });
                        AudioFX.playAlert();
                        GameState.showToast(
                            'SRV-02 RADIATION FAULT',
                            'Survey Bot stalled by solar particle flux outside Lander perimeter. Tap SRV-02 after storm clears to reboot.',
                            'crimson',
                            6.0
                        );
                    }
                    GameState.emit('BUILDER_UPDATED');
                }

                // Also check every Cargo Rover in the fleet during active CME storm
                cargoFleet.forEach((cr) => {
                    if (
                        !isCargoRoverInSafeZone(cr) &&
                        !cr.radiationFault &&
                        cr.cmeBypassedFlare !== sf.flareCount
                    ) {
                        if ((b.inventory.botParts || 0) > 0) {
                            b.inventory.botParts -= 1;
                            cr.cmeBypassedFlare = sf.flareCount;
                            b.ripples.push({ x: cr.x, y: cr.y, age: 0, maxAge: 1.1, color: '#10b981' });
                            AudioFX.playObjectRestored();
                            GameState.showToast(
                                `${cr.callsign} CME SURGE BYPASSED (−1 BOT PART)`,
                                'Redundant avionics board hot-swapped automatically during solar storm.',
                                'emerald',
                                5.0
                            );
                        } else {
                            cr.radiationFault = true;
                            cr.faultRepairing = false;
                            cr.faultRepairProgress = 0;
                            cr.state = 'FAULT';
                            b.ripples.push({ x: cr.x, y: cr.y, age: 0, maxAge: 1.3, color: '#a78bfa' });
                            AudioFX.playAlert();
                            GameState.showToast(
                                `${cr.callsign} RADIATION FAULT`,
                                `Cargo Rover stalled by CME particle flux away from Lander/Garage. Tap ${cr.callsign} after storm clears to reboot.`,
                                'crimson',
                                5.5
                            );
                        }
                        GameState.emit('BUILDER_UPDATED');
                    }
                });

                // Subtle periodic comms static / low-frequency radiation pulse mid-storm
                sf.audioCueTimer = (sf.audioCueTimer || 0) - dt;
                if (sf.audioCueTimer <= 0 && sf.phaseRemainingSec > 4) {
                    AudioFX.playSolarFlareAlert(true);
                    sf.audioCueTimer = HAZARD_TUNING.RADIATION_AUDIO_CUE_INTERVAL_SEC;
                }

                sf.phaseRemainingSec = Math.max(0, sf.phaseRemainingSec - scaledDt);
                if (sf.phaseRemainingSec <= 0) {
                    sf.state = 'CLEAR';
                    sf.phaseRemainingSec = 0;
                    sf.phaseDurationSec = 0;
                    sf.surgeApplied = false;
                    sf.flaresSurvived = (Number(sf.flaresSurvived) || 0) + 1;
                    sf.intensityLevel = Math.min(
                        HAZARD_TUNING.FLARE_MAX_INTENSITY,
                        Number(
                            (
                                1 +
                                sf.flaresSurvived *
                                    HAZARD_TUNING.FLARE_INTENSITY_PER_SURVIVED
                            ).toFixed(2)
                        )
                    );
                    sf.nextFlareInSec = randomHazardInterval(
                        HAZARD_TUNING.FLARE_CLEAR_GAP_MIN_SEC,
                        HAZARD_TUNING.FLARE_CLEAR_GAP_MAX_SEC
                    );
                    hazardDirector.activeHazard = null;
                    hazardDirector.nextMicrometeoriteInSec = randomHazardInterval(
                        HAZARD_TUNING.MICROMETEORITE_INTERVAL_MIN_SEC,
                        HAZARD_TUNING.MICROMETEORITE_INTERVAL_MAX_SEC
                    );
                    AudioFX.playObjectRestored();

                    const recoveryNotes = [
                        `Storm #${sf.flaresSurvived} survived. Earth Resupply telemetry restored.`,
                    ];
                    if (sf.safeModeEnabled) {
                        recoveryNotes.push(
                            'Stand down Safe Mode now to stop the −1.5 kW shield draw, restore full Solar & Sinterers, and unlock rovers & SRV-02 recharging!'
                        );
                    }
                    if (sf.damagedCount > 0) {
                        recoveryNotes.push(
                            `Tap ${sf.damagedCount} damaged module${sf.damagedCount > 1 ? 's' : ''} (amber wrench) to repair.`
                        );
                    }
                    if (bot.radiationFault) {
                        recoveryNotes.push('Tap SRV-02 to run remote firmware reboot.');
                    }
                    if (cargoFleet.some((r) => r.radiationFault)) {
                        recoveryNotes.push('Tap faulted Cargo Rovers to reboot.');
                    }

                    GameState.showToast(
                        'SOLAR STORM SUBSIDING — NOMINAL OPERATIONS RESUMED',
                        recoveryNotes.join(' '),
                        'emerald',
                        7.2
                    );
                    GameState.emit('BUILDER_UPDATED');
                    ActiveSave.save('autosave');
                }
            }
        }

        if (sf && sf.state === 'CLEAR' && hazardDirector.activeHazard !== 'MICROMETEORITE') {
            hazardDirector.nextMicrometeoriteInSec = Math.max(
                0,
                (Number(hazardDirector.nextMicrometeoriteInSec) || 0) - scaledDt
            );
            if (
                hazardDirector.nextMicrometeoriteInSec <= 0 &&
                hazardDirector.activeHazard === null
            ) {
                triggerMicrometeoriteImpact();
            }
        }

        // 6. PROGRESSION MILESTONES & CERTIFICATION TRACKING
        updateMilestones(simHours);

        // Timed Orbital Earth Resupply Window Cycle (frozen cleanly during ACTIVE CME Comms Blackout)
        const r = b.resupply;
        const resupplySpeed = b.speed <= 1 ? b.speed : 1 + (b.speed - 1) * 0.5;
        const commsBlackout = Boolean(sf && sf.state === 'ACTIVE');

        if (!commsBlackout) {
            if (r.state === 'IN_TRANSIT') {
                if (r.transitRemainingSec > 0) {
                    r.transitRemainingSec = Math.max(0, r.transitRemainingSec - dt * resupplySpeed);
                } else if (r.landingAnim < 1) {
                    r.landingAnim = Math.min(1, r.landingAnim + dt / 1.9);
                    if (r.landingAnim >= 1) {
                        const payload = r.pendingPayload || {};
                        const precision = r.pendingPrecision || 'standard';
                        const pad = r.pendingGuidedByPad ? getOperationalLandingPad() : null;
                        const targetValid = pad && pad.col === b.podCol && pad.row === b.podRow
                            ? isPodPadAvailable(pad, true)
                            : !r.pendingGuidedByPad && isPodLandingTileClear(b.podCol, b.podRow, true);
                        const target = targetValid
                            ? { col: b.podCol, row: b.podRow, guidedByPad: Boolean(pad) }
                            : pickPodTile(precision, GameState.hunker.beaconPlaced, true, null, true);
                        if (!target) {
                            r.transitRemainingSec = 10;
                            r.landingAnim = 0;
                            GameState.showToast(
                                'SUPPLY POD HOLDING IN ORBIT',
                                'No safe landing tile is available. Clear a tile to receive the cargo.',
                                'amber',
                                7
                            );
                            GameState.emit('BUILDER_UPDATED');
                            return;
                        }
                        setPodTarget(target);
                        const guidedByPad = Boolean(target.guidedByPad);
                        r.deliveryCount += 1;
                        r.state = 'ALIGNING';
                        r.pendingPayload = null;
                        r.pendingGuidedByPad = false;
                        r.timeRemainingSec = r.alignDurationSec;

                        // Spawn physical Supply Pod on landing tile — do NOT add cargo until unloaded/retrieved!
                        const landedPod = spawnLandedSupplyPod(
                            b.podCol,
                            b.podRow,
                            payload,
                            precision,
                            r.deliveryCount
                        );
                        const podPos = tileCenter(b.podCol, b.podRow);
                        b.shakeTime = 0.34;
                        spawnRegolithDust(
                            podPos.x,
                            podPos.y,
                            18,
                            2.2,
                            'rgba(205, 196, 182, 0.55)'
                        );
                        AudioFX.playObjectRestored();

                        GameState.showToast(
                            landedPod.adjacentToLander
                                ? `SUPPLY POD #${String(r.deliveryCount).padStart(2, '0')} TOUCHDOWN [${coordCode(b.podCol, b.podRow)}] · AUTO-UNLOADING`
                                : `SUPPLY POD #${String(r.deliveryCount).padStart(2, '0')} TOUCHDOWN [${coordCode(b.podCol, b.podRow)}] · AWAITING RETRIEVAL`,
                            landedPod.adjacentToLander
                                ? `${guidedByPad ? 'Landing Pad Guided Drop' : 'Precision Drop'} adjacent to Lander — unloading automatically in 3s (${landedPod.summary}).`
                                : `${guidedByPad ? 'Guided directly onto Landing Pad' : 'Touchdown confirmed'} at [${coordCode(b.podCol, b.podRow)}] — tap pod or click DISPATCH BOT TO RETRIEVE (${landedPod.summary}).`,
                            landedPod.adjacentToLander ? 'cyan' : 'amber',
                            7.0
                        );
                        GameState.emit('BUILDER_UPDATED');
                        ActiveSave.save('pod-landed');
                    }
                }
            } else if (r.state === 'ALIGNING') {
                r.timeRemainingSec = Math.max(0, r.timeRemainingSec - dt * resupplySpeed);
                if (r.timeRemainingSec <= 0) {
                    r.state = 'OPEN';
                    r.timeRemainingSec = r.openDurationSec;
                    AudioFX.playObjectRestored();
                    GameState.showToast(
                        `EARTH RESUPPLY WINDOW OPEN · T-00:${String(Math.round(r.openDurationSec)).padStart(2, '0')}`,
                        'Trans-lunar injection alignment achieved! Click CHARTER RESUPPLY ROCKET before the launch window closes.',
                        'amber',
                        6.5
                    );
                    GameState.emit('BUILDER_UPDATED');
                }
            } else if (r.state === 'OPEN') {
                r.timeRemainingSec = Math.max(0, r.timeRemainingSec - dt);
                if (r.timeRemainingSec <= 0) {
                    r.state = 'ALIGNING';
                    r.timeRemainingSec = r.alignDurationSec;
                    AudioFX.playAlert();
                    if (
                        GameState.phase === 'MANIFEST' &&
                        GameState.manifest.returnPhase === 'BASE_BUILDER'
                    ) {
                        GameState.transitionTo('BASE_BUILDER');
                    }
                    GameState.showToast(
                        'TRANSFER WINDOW MISSED',
                        'Transfer window missed — recalculating next alignment.',
                        'amber',
                        6.2
                    );
                    GameState.emit('BUILDER_UPDATED');
                }
            }
        }
    }

    /* --- PROCEDURAL ANOMALY, ROVER & STRUCTURE RENDERERS --- */
    function getShadowOffset(dist) {
        const b = GameState.builder;
        return getSunShadowVector({
            site: getLightingSite(),
            solarHours: b.solarHours,
            mode: lightingMode,
            distance: dist,
        });
    }

    function drawAnomaly(ctx, anom, timeSec) {
        if (!anom.discovered) return;
        const pos = anom.type === 'wreckage'
            ? tileCenter(anom.col, anom.row)
            : { x: anom.vx * TILE_SIZE, y: anom.vy * TILE_SIZE };
        const r = TILE_SIZE * 0.42;
        ctx.save();
        ctx.translate(pos.x, pos.y);

        if (anom.type === 'ice') {
            const pulse = 0.55 + 0.35 * Math.sin(timeSec * 2.6 + anom.vx);
            const grad = ctx.createRadialGradient(0, 0, 2, 0, 0, r * 1.15);
            grad.addColorStop(0, `rgba(56, 189, 248, ${0.42 * pulse})`);
            grad.addColorStop(0.65, `rgba(34, 211, 238, ${0.2 * pulse})`);
            grad.addColorStop(1, 'rgba(34, 211, 238, 0)');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(0, 0, r * 1.15, 0, Math.PI * 2);
            ctx.fill();

            // Crystalline subsurface ice shards
            ctx.strokeStyle = 'rgba(125, 211, 252, 0.78)';
            ctx.fillStyle = 'rgba(14, 116, 144, 0.35)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(0, -r * 0.56);
            ctx.lineTo(r * 0.44, -r * 0.1);
            ctx.lineTo(r * 0.24, r * 0.52);
            ctx.lineTo(-r * 0.38, r * 0.36);
            ctx.lineTo(-r * 0.48, -r * 0.2);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();

            // Inner glacial fracture lines
            ctx.strokeStyle = 'rgba(224, 242, 254, 0.55)';
            ctx.lineWidth = 0.9;
            ctx.beginPath();
            ctx.moveTo(-r * 0.28, -r * 0.14);
            ctx.lineTo(r * 0.24, r * 0.2);
            ctx.moveTo(0, -r * 0.4);
            ctx.lineTo(-r * 0.08, r * 0.36);
            ctx.stroke();

            ctx.strokeStyle = 'rgba(224, 242, 254, 0.92)';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(-r * 0.9, 0); ctx.lineTo(-r * 0.38, 0);
            ctx.moveTo(r * 0.38, 0); ctx.lineTo(r * 0.9, 0);
            ctx.moveTo(0, -r * 0.9); ctx.lineTo(0, -r * 0.38);
            ctx.moveTo(0, r * 0.38); ctx.lineTo(0, r * 0.9);
            ctx.stroke();

            ctx.font = '600 7.5px "IBM Plex Mono", monospace';
            ctx.fillStyle = anom.highYield ? '#bae6fd' : 'rgba(125, 211, 252, 0.92)';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillText(anom.highYield ? 'RICH ICE ×1.5' : 'ICE POCKET', 0, r * 0.62);
        } else if (anom.type === 'vein') {
            const pulse = 0.6 + 0.32 * Math.sin(timeSec * 2.2 + anom.vy);
            const grad = ctx.createRadialGradient(0, 0, 2, 0, 0, r * 1.12);
            grad.addColorStop(0, `rgba(245, 158, 11, ${0.42 * pulse})`);
            grad.addColorStop(0.65, `rgba(217, 119, 6, ${0.2 * pulse})`);
            grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(0, 0, r * 1.12, 0, Math.PI * 2);
            ctx.fill();

            // Rich mineral ore strata bands
            ctx.strokeStyle = '#fbbf24';
            ctx.lineWidth = 2.0;
            ctx.beginPath();
            ctx.moveTo(-r * 0.62, r * 0.28);
            ctx.lineTo(-r * 0.14, -r * 0.12);
            ctx.lineTo(r * 0.2, r * 0.06);
            ctx.lineTo(r * 0.6, -r * 0.36);
            ctx.stroke();

            ctx.strokeStyle = 'rgba(253, 224, 71, 0.62)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(-r * 0.45, -r * 0.26);
            ctx.lineTo(r * 0.05, -r * 0.42);
            ctx.lineTo(r * 0.46, r * 0.22);
            ctx.stroke();

            ctx.strokeStyle = 'rgba(253, 224, 71, 0.95)';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(-r * 0.9, 0); ctx.lineTo(-r * 0.38, 0);
            ctx.moveTo(r * 0.38, 0); ctx.lineTo(r * 0.9, 0);
            ctx.moveTo(0, -r * 0.9); ctx.lineTo(0, -r * 0.38);
            ctx.moveTo(0, r * 0.38); ctx.lineTo(0, r * 0.9);
            ctx.stroke();

            ctx.font = '600 7.5px "IBM Plex Mono", monospace';
            ctx.fillStyle = anom.highYield ? '#fde047' : 'rgba(251, 191, 36, 0.94)';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillText(anom.highYield ? 'HIGH VEIN 2.5×' : 'RICH VEIN 2×', 0, r * 0.62);
        } else if (anom.type === 'wreckage') {
            const scanned = anom.scanned;
            // Debris hull plates
            ctx.fillStyle = scanned ? 'rgba(87, 83, 78, 0.45)' : 'rgba(120, 116, 109, 0.85)';
            ctx.strokeStyle = scanned ? '#57534e' : '#34d399';
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.moveTo(-r * 0.5, -r * 0.22);
            ctx.lineTo(r * 0.15, -r * 0.48);
            ctx.lineTo(r * 0.52, r * 0.12);
            ctx.lineTo(-r * 0.12, r * 0.44);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();

            // Detached Kapton solar strut
            ctx.strokeStyle = scanned ? 'rgba(120, 116, 109, 0.5)' : '#f59e0b';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(-r * 0.6, r * 0.36);
            ctx.lineTo(r * 0.42, -r * 0.36);
            ctx.stroke();

            if (!scanned) {
                const wave = (timeSec * 0.9 + anom.col * 0.3) % 1;
                ctx.strokeStyle = `rgba(16, 185, 129, ${(1 - wave) * 0.78})`;
                ctx.lineWidth = 1.4;
                ctx.beginPath();
                ctx.arc(0, 0, r * (0.42 + wave * 0.75), 0, Math.PI * 2);
                ctx.stroke();

                ctx.fillStyle = '#34d399';
                ctx.beginPath();
                ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
                ctx.fill();
            }

            ctx.font = '600 7.5px "IBM Plex Mono", monospace';
            ctx.fillStyle = scanned ? 'rgba(168, 162, 150, 0.58)' : '#34d399';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillText(scanned ? 'SALVAGED' : 'WRECKAGE · SCAN', 0, r * 0.62);
        }

        ctx.restore();
    }

    function drawSurveyBotRover(ctx, timeSec) {
        const b = GameState.builder;
        const bot = b.surveyBot;
        if (bot.dockedBuildingId) return;
        const sh = getShadowOffset(5.5);

        // Fading regolith wheel tracks
        if (bot.tracks.length > 1) {
            ctx.save();
            bot.tracks.forEach((tr) => {
                const alpha = Math.max(0, (1 - tr.age / 18) * 0.34);
                ctx.fillStyle = `rgba(8, 8, 9, ${alpha})`;
                const nx = -Math.sin(tr.angle) * 5;
                const ny = Math.cos(tr.angle) * 5;
                ctx.beginPath();
                ctx.arc(tr.x + nx, tr.y + ny, 1.8, 0, Math.PI * 2);
                ctx.arc(tr.x - nx, tr.y - ny, 1.8, 0, Math.PI * 2);
                ctx.fill();
            });
            ctx.restore();
        }

        // Dashed route line & waypoint marker when dispatched, returning, or hauling
        if (
            bot.targetCol !== null &&
            bot.targetRow !== null &&
            (bot.state === 'MOVING' ||
                bot.state === 'SCANNING' ||
                bot.state === 'RETURNING' ||
                bot.state === 'HAULING_OUT' ||
                bot.state === 'HAULING_BACK')
        ) {
            const dest = tileCenter(bot.targetCol, bot.targetRow);
            const isHaul = bot.state === 'HAULING_OUT' || bot.state === 'HAULING_BACK';
            const isReturn = bot.state === 'RETURNING';
            ctx.save();
            ctx.strokeStyle = isHaul
                ? 'rgba(245, 158, 11, 0.78)'
                : isReturn
                    ? 'rgba(56, 189, 248, 0.65)'
                    : 'rgba(16, 185, 129, 0.72)';
            ctx.lineWidth = 1.6;
            ctx.setLineDash([6, 4]);
            ctx.beginPath();
            ctx.moveTo(bot.x, bot.y);
            if (Array.isArray(bot.path) && bot.path.length > 0) {
                for (let i = 0; i < bot.path.length; i++) {
                    const wp = tileCenter(bot.path[i].col, bot.path[i].row);
                    ctx.lineTo(wp.x, wp.y);
                }
            } else {
                ctx.lineTo(dest.x, dest.y);
            }
            ctx.stroke();
            ctx.setLineDash([]);

            if (bot.state === 'MOVING' || bot.state === 'SCANNING') {
                // Destination 5x5 sweep footprint outline (clamped to active perimeter)
                const bnd = getActiveBounds(b.activeTier || 1);
                const sMinC = Math.max(bnd.min, bot.targetCol - 2);
                const sMaxC = Math.min(bnd.max, bot.targetCol + 2);
                const sMinR = Math.max(bnd.min, bot.targetRow - 2);
                const sMaxR = Math.min(bnd.max, bot.targetRow + 2);
                const fx = sMinC * TILE_SIZE;
                const fy = sMinR * TILE_SIZE;
                const fw = (sMaxC - sMinC + 1) * TILE_SIZE;
                const fh = (sMaxR - sMinR + 1) * TILE_SIZE;
                ctx.strokeStyle = 'rgba(16, 185, 129, 0.42)';
                ctx.lineWidth = 1.3;
                ctx.setLineDash([5, 4]);
                ctx.strokeRect(fx + 1, fy + 1, fw - 2, fh - 2);
                ctx.setLineDash([]);

                ctx.strokeStyle = '#34d399';
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.arc(dest.x, dest.y, 7 + Math.sin(timeSec * 6) * 2, 0, Math.PI * 2);
                ctx.stroke();
            }
            ctx.restore();
        }

        // Cyan power tether when SRV-02 is recharging at the Lander Hub
        if (bot.state === 'RECHARGING') {
            const hub = getLanderCenter();
            ctx.save();
            ctx.strokeStyle = `rgba(34, 211, 238, ${0.45 + 0.35 * Math.sin(timeSec * 7)})`;
            ctx.lineWidth = 2;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(hub.x, hub.y);
            ctx.lineTo(bot.x, bot.y);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();
        }

        // Expanding 5x5 lidar sweep pulse on completion
        if (bot.pulseActive) {
            const p = Math.min(1, bot.pulseAge / 1.45);
            ctx.save();
            ctx.strokeStyle = `rgba(34, 211, 238, ${(1 - p) * 0.85})`;
            ctx.lineWidth = 2.4;
            ctx.beginPath();
            ctx.arc(bot.pulseX, bot.pulseY, TILE_SIZE * (0.4 + p * 2.6), 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        }

        // Rover chassis
        ctx.save();
        ctx.translate(bot.x, bot.y);

        // Road 2.5x speed-boost ring glow
        if (bot.onRoad && bot.state !== 'IDLE' && bot.state !== 'RECHARGING' && !bot.radiationFault) {
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(0, 0, 15 + Math.sin(timeSec * 14) * 1.5, 0, Math.PI * 2);
            ctx.stroke();
        }

        // Soft headlight cone when moving
        if (
            bot.state === 'MOVING' ||
            bot.state === 'RETURNING' ||
            bot.state === 'HAULING_OUT' ||
            bot.state === 'HAULING_BACK'
        ) {
            ctx.save();
            ctx.rotate(bot.facing);
            const beam = ctx.createRadialGradient(12, 0, 2, 34, 0, 44);
            beam.addColorStop(0, 'rgba(56, 189, 248, 0.34)');
            beam.addColorStop(1, 'rgba(56, 189, 248, 0)');
            ctx.fillStyle = beam;
            ctx.beginPath();
            ctx.moveTo(8, -5);
            ctx.lineTo(54, -22);
            ctx.lineTo(54, 22);
            ctx.lineTo(8, 5);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
        }

        // Active 4s lidar scan sweep cone + concentric radar pulse rings while scanning
        if (bot.state === 'SCANNING') {
            const sweepA = timeSec * 5.2;
            const radarWave = (timeSec * 1.15) % 1;
            ctx.save();
            ctx.strokeStyle = `rgba(52, 211, 153, ${(1 - radarWave) * 0.78})`;
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.arc(0, 0, TILE_SIZE * (0.3 + radarWave * 1.85), 0, Math.PI * 2);
            ctx.stroke();

            ctx.fillStyle = 'rgba(16, 185, 129, 0.22)';
            ctx.strokeStyle = 'rgba(52, 211, 153, 0.85)';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.arc(0, 0, TILE_SIZE * 1.45, sweepA, sweepA + 0.9);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            ctx.restore();
        }

        // Sun-aligned vacuum shadow
        ctx.fillStyle = 'rgba(4, 4, 5, 0.62)';
        ctx.beginPath();
        ctx.ellipse(sh.x, sh.y, 14, 10, sh.angle, 0, Math.PI * 2);
        ctx.fill();

        ctx.rotate(bot.facing);
        // 6 articulated rover wheels
        ctx.fillStyle = '#1c1917';
        [-8, 0, 8].forEach((wx) => {
            ctx.fillRect(wx - 2.5, -10.5, 5, 3);
            ctx.fillRect(wx - 2.5, 7.5, 5, 3);
        });
        // Warm-white Apollo thermal chassis
        ctx.fillStyle = bot.radiationFault ? '#d6d1c7' : '#ebe7df';
        ctx.strokeStyle = bot.radiationFault
            ? '#f59e0b'
            : bot.state === 'IDLE'
                ? '#38bdf8'
                : bot.state === 'RECHARGING'
                    ? '#22d3ee'
                    : bot.carryingPod
                        ? '#f59e0b'
                        : '#34d399';
        ctx.lineWidth = bot.radiationFault ? 2 : 1.5;
        ctx.fillRect(-10, -7, 20, 14);
        ctx.strokeRect(-10, -7, 20, 14);
        // Lidar sensor turret (or glowing strapped cargo crate when hauling back!)
        if (bot.carryingPod) {
            ctx.fillStyle = '#f59e0b';
            ctx.strokeStyle = '#fef3c7';
            ctx.lineWidth = 1.1;
            ctx.fillRect(-7, -4.5, 10, 9);
            ctx.strokeRect(-7, -4.5, 10, 9);
        } else {
            ctx.fillStyle = bot.radiationFault ? '#7c3aed' : '#0284c7';
            ctx.beginPath();
            ctx.arc(2, 0, 4.4, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = bot.radiationFault ? '#fde68a' : '#e0f2fe';
            ctx.beginPath();
            ctx.arc(3.5, 0, 1.6, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();

        // Radiation fault, scan, loading, or recharge progress bar
        if (bot.radiationFault) {
            drawSurgeWrenchBadge(
                ctx,
                bot.x,
                bot.y,
                timeSec,
                bot.faultRepairing ? bot.faultRepairProgress || 0 : -1,
                bot.faultRepairing ? 'REBOOT' : 'RAD FAULT'
            );
        } else if (bot.state === 'SCANNING') {
            const barW = 40;
            ctx.fillStyle = 'rgba(9, 12, 16, 0.92)';
            ctx.fillRect(bot.x - barW * 0.5, bot.y - 25, barW, 5);
            ctx.fillStyle = '#34d399';
            ctx.fillRect(
                bot.x - barW * 0.5 + 1,
                bot.y - 24,
                (barW - 2) * Math.min(1, bot.scanProgress),
                3
            );
        } else if (bot.state === 'RECHARGING') {
            const pct =
                1 - (bot.rechargeRemaining || 0) / Math.max(1, bot.rechargeDuration || 25);
            const barW = 40;
            ctx.fillStyle = 'rgba(9, 12, 16, 0.92)';
            ctx.fillRect(bot.x - barW * 0.5, bot.y - 25, barW, 5);
            ctx.fillStyle = '#22d3ee';
            ctx.fillRect(bot.x - barW * 0.5 + 1, bot.y - 24, (barW - 2) * Math.min(1, pct), 3);
        } else if (bot.state === 'LOADING_POD') {
            const barW = 36;
            ctx.fillStyle = 'rgba(9, 12, 16, 0.92)';
            ctx.fillRect(bot.x - barW * 0.5, bot.y - 25, barW, 5);
            ctx.fillStyle = '#f59e0b';
            ctx.fillRect(
                bot.x - barW * 0.5 + 1,
                bot.y - 24,
                (barW - 2) * Math.min(1, bot.loadProgress || 0),
                3
            );
        }

        // Micro callsign / state tag
        if (!bot.radiationFault) {
            ctx.font = '600 8px "IBM Plex Mono", monospace';
            let tag = 'SRV-02';
            let colr = 'rgba(56, 189, 248, 0.92)';
            if (bot.state === 'SCANNING') {
                tag = `SCAN ${Math.ceil((bot.scanDuration || 4) * (1 - bot.scanProgress))}s`;
                colr = '#34d399';
            } else if (bot.state === 'RECHARGING') {
                tag = `CHG ${String(Math.ceil(bot.rechargeRemaining)).padStart(2, '0')}s`;
                colr = '#22d3ee';
            } else if (bot.state === 'RETURNING') {
                tag = bot.onRoad ? 'SRV-02 2.5×' : 'RETURNING';
                colr = '#38bdf8';
            } else if (bot.state === 'HAULING_BACK') {
                tag = bot.onRoad ? 'CARGO 2.5×' : 'HAULING';
                colr = '#fbbf24';
            } else if (bot.state === 'HAULING_OUT' || bot.state === 'LOADING_POD') {
                tag = bot.onRoad ? 'POD 2.5×' : 'TO POD';
                colr = '#fbbf24';
            } else if (bot.state === 'MOVING') {
                tag = bot.onRoad ? 'SRV-02 2.5×' : 'SRV-02';
                colr = '#34d399';
            }
            ctx.fillStyle = colr;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillText(tag, bot.x, bot.y + 13);
        }
    }

    function drawShelterBayStatus(ctx) {
        const adapters = getRoverAdapters();
        getShelters().forEach((shelter) => {
            const structure = shelter.structure;
            const footprint = structure
                ? getFootprintSize(structure)
                : { w: 1, h: 1 };
            const center = getFootprintCenterPx(
                shelter.col,
                shelter.row,
                footprint.w,
                footprint.h,
                TILE_SIZE
            );
            const occupants = adapters.filter(
                (adapter) => adapter.dockedBuildingId === shelter.id
            );
            const positions = shelter.isLander
                ? [
                      [-TILE_SIZE * 0.13, TILE_SIZE * 0.19],
                      [TILE_SIZE * 0.13, TILE_SIZE * 0.19],
                  ]
                : [
                      [-TILE_SIZE * 0.2, -TILE_SIZE * 0.12],
                      [TILE_SIZE * 0.2, -TILE_SIZE * 0.12],
                      [-TILE_SIZE * 0.2, TILE_SIZE * 0.17],
                  ];
            occupants.slice(0, positions.length).forEach((adapter, index) => {
                const [dx, dy] = positions[index];
                const charging =
                    adapter.batteryPct < ROVER_TUNING.batteryCapacityPct &&
                    !isSafeModeOn() &&
                    !GameState.builder.resources.brownout &&
                    isShelterOnline(shelter.id) &&
                    GameState.builder.resources.powerStoredKwh >
                        Math.max(
                            GameState.builder.resources.powerCapacityKwh *
                                (ROVER_TUNING.colonyPowerReservePct / 100),
                            ROVER_TUNING.minimumColonyPowerReserveKwh
                        );
                ctx.fillStyle = charging
                    ? '#22d3ee'
                    : adapter.rover.emergencyDocked
                        ? '#f59e0b'
                        : '#34d399';
                ctx.strokeStyle = '#0b111c';
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.arc(center.x + dx, center.y + dy, Math.max(2.5, TILE_SIZE * 0.055), 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
            });

            if (occupants.some((adapter) => adapter.batteryPct < ROVER_TUNING.batteryCapacityPct)) {
                const canCharge =
                    !isSafeModeOn() &&
                    !GameState.builder.resources.brownout &&
                    isShelterOnline(shelter.id) &&
                    GameState.builder.resources.powerStoredKwh >
                        Math.max(
                            GameState.builder.resources.powerCapacityKwh *
                                (ROVER_TUNING.colonyPowerReservePct / 100),
                            ROVER_TUNING.minimumColonyPowerReserveKwh
                        );
                ctx.save();
                ctx.font = `700 ${Math.max(7, TILE_SIZE * 0.12)}px "IBM Plex Mono", monospace`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillStyle = 'rgba(5, 10, 18, 0.88)';
                ctx.fillRect(
                    center.x + TILE_SIZE * 0.17,
                    center.y + TILE_SIZE * 0.15,
                    TILE_SIZE * 0.3,
                    TILE_SIZE * 0.16
                );
                ctx.fillStyle = canCharge ? '#22d3ee' : '#f59e0b';
                ctx.fillText(
                    canCharge ? 'CHG' : 'HOLD',
                    center.x + TILE_SIZE * 0.32,
                    center.y + TILE_SIZE * 0.23
                );
                ctx.restore();
            }
        });
    }

    function drawCargoRover(ctx, timeSec) {
        const fleet = ensureCargoFleet();
        for (let idx = 0; idx < fleet.length; idx++) {
            drawSingleCargoRover(ctx, fleet[idx], timeSec);
        }
    }

    function drawSingleCargoRover(ctx, cr, timeSec) {
        if (!cr || cr.dockedBuildingId) return;
        const sh = getShadowOffset(6);

        // Fading wheel tracks
        if (cr.tracks && cr.tracks.length > 1) {
            ctx.save();
            cr.tracks.forEach((tr) => {
                const alpha = Math.max(0, (1 - tr.age / 18) * 0.36);
                ctx.fillStyle = tr.onRoad
                    ? `rgba(56, 189, 248, ${alpha * 0.7})`
                    : `rgba(8, 8, 9, ${alpha})`;
                const nx = -Math.sin(tr.angle) * 6.5;
                const ny = Math.cos(tr.angle) * 6.5;
                ctx.beginPath();
                ctx.arc(tr.x + nx, tr.y + ny, 2.0, 0, Math.PI * 2);
                ctx.arc(tr.x - nx, tr.y - ny, 2.0, 0, Math.PI * 2);
                ctx.fill();
            });
            ctx.restore();
        }

        // Route line while hauling pods or resources
        if (
            cr.targetCol !== null &&
            cr.targetRow !== null &&
            (cr.state === 'HAULING_OUT' ||
                cr.state === 'HAULING_BACK' ||
                cr.state === 'RES_TO_PICKUP' ||
                cr.state === 'RES_TO_DROPOFF')
        ) {
            const dest = tileCenter(cr.targetCol, cr.targetRow);
            ctx.save();
            ctx.strokeStyle = 'rgba(245, 158, 11, 0.72)';
            ctx.lineWidth = 1.6;
            ctx.setLineDash([5, 4]);
            ctx.beginPath();
            ctx.moveTo(cr.x, cr.y);
            if (Array.isArray(cr.path) && cr.path.length > 0) {
                for (let i = 0; i < cr.path.length; i++) {
                    const wp = tileCenter(cr.path[i].col, cr.path[i].row);
                    ctx.lineTo(wp.x, wp.y);
                }
            } else {
                ctx.lineTo(dest.x, dest.y);
            }
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();
        }

        ctx.save();
        ctx.translate(cr.x, cr.y);

        if (cr.onRoad && cr.state !== 'IDLE' && !cr.radiationFault) {
            ctx.strokeStyle = 'rgba(251, 191, 36, 0.6)';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(0, 0, 17 + Math.sin(timeSec * 14) * 1.5, 0, Math.PI * 2);
            ctx.stroke();
        }

        // Sun-aligned vacuum shadow
        ctx.fillStyle = 'rgba(4, 4, 5, 0.64)';
        ctx.beginPath();
        ctx.ellipse(sh.x, sh.y, 16, 11, sh.angle, 0, Math.PI * 2);
        ctx.fill();

        ctx.rotate(cr.facing);
        // 6 heavy cargo hauler wheels
        ctx.fillStyle = '#1c1917';
        [-9.5, 0, 9.5].forEach((wx) => {
            ctx.fillRect(wx - 3, -12, 6, 3.4);
            ctx.fillRect(wx - 3, 8.6, 6, 3.4);
        });
        // Flatbed chassis (Kapton-gold industrial hauler)
        ctx.fillStyle = '#383530';
        ctx.strokeStyle = cr.radiationFault ? '#f59e0b' : '#fbbf24';
        ctx.lineWidth = 1.6;
        ctx.fillRect(-12, -8.5, 24, 17);
        ctx.strokeRect(-12, -8.5, 24, 17);
        // Forward armored cab
        ctx.fillStyle = '#d97706';
        ctx.fillRect(4, -6.5, 7, 13);
        ctx.fillStyle = '#e0f2fe';
        ctx.fillRect(7.5, -4.5, 2.5, 9);
        // Rear flatbed cargo crate (Supply Pod or mined resource bins)
        const hasResCargo = cr.resourceCargo && getCargoTotal(cr.resourceCargo) > 0.05;
        if (cr.carryingPod) {
            ctx.fillStyle = '#22d3ee';
            ctx.strokeStyle = '#ecfeff';
            ctx.lineWidth = 1.2;
            ctx.fillRect(-10, -5.5, 11.5, 11);
            ctx.strokeRect(-10, -5.5, 11.5, 11);
        } else if (hasResCargo) {
            const pRes = getPrimaryCargoResource(cr.resourceCargo);
            ctx.fillStyle =
                pRes === 'ice'
                    ? '#38bdf8'
                    : pRes === 'o2'
                        ? '#34d399'
                        : pRes === 'food'
                            ? '#4ade80'
                            : '#f59e0b';
            ctx.strokeStyle = '#fef3c7';
            ctx.lineWidth = 1.1;
            ctx.fillRect(-10, -5.5, 11.5, 11);
            ctx.strokeRect(-10, -5.5, 11.5, 11);
        } else {
            ctx.strokeStyle = 'rgba(168, 162, 150, 0.45)';
            ctx.lineWidth = 1;
            ctx.strokeRect(-10, -6, 11.5, 12);
        }
        ctx.restore();

        if (cr.radiationFault) {
            drawSurgeWrenchBadge(
                ctx,
                cr.x,
                cr.y,
                timeSec,
                cr.faultRepairing ? cr.faultRepairProgress || 0 : -1,
                cr.faultRepairing ? 'REBOOT' : 'RAD FAULT'
            );
        } else {
            if (
                cr.state === 'LOADING_POD' ||
                cr.state === 'RES_LOADING' ||
                cr.state === 'RES_UNLOADING'
            ) {
                const barW = 36;
                ctx.fillStyle = 'rgba(9, 12, 16, 0.92)';
                ctx.fillRect(cr.x - barW * 0.5, cr.y - 25, barW, 5);
                ctx.fillStyle = cr.state === 'RES_UNLOADING' ? '#34d399' : '#fbbf24';
                ctx.fillRect(
                    cr.x - barW * 0.5 + 1,
                    cr.y - 24,
                    (barW - 2) * Math.min(1, cr.loadProgress || 0),
                    3
                );
            }
            ctx.font = '600 8px "IBM Plex Mono", monospace';
            ctx.fillStyle = cr.carryingPod
                ? '#22d3ee'
                : cr.state === 'RES_TO_DROPOFF' || cr.state === 'RES_UNLOADING'
                    ? '#34d399'
                    : '#fbbf24';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            const crTag =
                cr.state === 'HAULING_BACK'
                    ? cr.onRoad
                        ? 'CRG-01 2.5×'
                        : 'DELIVERING'
                    : cr.state === 'HAULING_OUT'
                        ? cr.onRoad
                            ? 'CRG-01 2.5×'
                            : 'TO POD'
                        : cr.state === 'RES_TO_PICKUP'
                            ? cr.onRoad
                                ? 'HAUL 2.5×'
                                : 'TO MINE'
                            : cr.state === 'RES_LOADING'
                                ? 'LOADING'
                                : cr.state === 'RES_TO_DROPOFF'
                                    ? cr.onRoad
                                        ? 'CARGO 2.5×'
                                        : 'TO SILO'
                                    : cr.state === 'RES_UNLOADING'
                                        ? 'UNLOADING'
                                        : cr.callsign;
            ctx.fillText(crTag, cr.x, cr.y + 14);
        }
    }

    function drawRepairBot(ctx, timeSec) {
        const b = GameState.builder;
        const rb = b.repairBot;
        if (!rb || !rb.active) return;
        const sh = getShadowOffset(4.8);

        // Fading tracks
        if (rb.tracks && rb.tracks.length > 1) {
            ctx.save();
            rb.tracks.forEach((tr) => {
                const alpha = Math.max(0, (1 - tr.age / 18) * 0.34);
                ctx.fillStyle = tr.onRoad
                    ? `rgba(251, 146, 60, ${alpha * 0.85})`
                    : `rgba(8, 8, 9, ${alpha})`;
                const nx = -Math.sin(tr.angle) * 5;
                const ny = Math.cos(tr.angle) * 5;
                ctx.beginPath();
                ctx.arc(tr.x + nx, tr.y + ny, 1.7, 0, Math.PI * 2);
                ctx.arc(tr.x - nx, tr.y - ny, 1.7, 0, Math.PI * 2);
                ctx.fill();
            });
            ctx.restore();
        }

        // Route line while en route or returning
        if (
            rb.targetCol !== null &&
            rb.targetRow !== null &&
            (rb.state === 'EN_ROUTE' || rb.state === 'RETURNING')
        ) {
            const dest = tileCenter(rb.targetCol, rb.targetRow);
            ctx.save();
            ctx.strokeStyle =
                rb.state === 'EN_ROUTE'
                    ? 'rgba(251, 146, 60, 0.78)'
                    : 'rgba(168, 162, 150, 0.48)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(rb.x, rb.y);
            if (Array.isArray(rb.path) && rb.path.length > 0) {
                for (let i = 0; i < rb.path.length; i++) {
                    const wp = tileCenter(rb.path[i].col, rb.path[i].row);
                    ctx.lineTo(wp.x, wp.y);
                }
            } else {
                ctx.lineTo(dest.x, dest.y);
            }
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();
        }

        ctx.save();
        ctx.translate(rb.x, rb.y);

        // Road speed-boost halo
        if (rb.onRoad && (rb.state === 'EN_ROUTE' || rb.state === 'RETURNING')) {
            ctx.strokeStyle = 'rgba(251, 146, 60, 0.72)';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(0, 0, 14 + Math.sin(timeSec * 14) * 1.4, 0, Math.PI * 2);
            ctx.stroke();
        }

        // Sun-aligned vacuum shadow
        ctx.fillStyle = 'rgba(4, 4, 5, 0.62)';
        ctx.beginPath();
        ctx.ellipse(sh.x, sh.y, 12, 9, sh.angle, 0, Math.PI * 2);
        ctx.fill();

        ctx.rotate(rb.facing);
        // Tracked treads
        ctx.fillStyle = '#1c1917';
        ctx.fillRect(-9.5, -10.5, 19, 3.2);
        ctx.fillRect(-9.5, 7.3, 19, 3.2);

        // Safety-orange engineering chassis
        ctx.fillStyle = '#ea580c';
        ctx.strokeStyle = '#fed7aa';
        ctx.lineWidth = 1.4;
        ctx.fillRect(-8.5, -7, 17, 14);
        ctx.strokeRect(-8.5, -7, 17, 14);

        // Dark service cowl + status LED
        ctx.fillStyle = '#292524';
        ctx.fillRect(-5.5, -4.5, 9, 9);
        const ledBlink = 0.55 + 0.45 * Math.sin(timeSec * (rb.state === 'REPAIRING' ? 16 : 5));
        ctx.fillStyle =
            rb.state === 'SHELTERED'
                ? `rgba(245, 158, 11, ${ledBlink.toFixed(2)})`
                : rb.state === 'REPAIRING'
                    ? `rgba(56, 189, 248, ${ledBlink.toFixed(2)})`
                    : `rgba(52, 211, 153, ${ledBlink.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(-1, 0, 2.3, 0, Math.PI * 2);
        ctx.fill();

        // Articulated welding / wrench arm at nose
        ctx.strokeStyle = '#ebe7df';
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(7.5, -2.5);
        ctx.lineTo(13, -3.5);
        ctx.moveTo(7.5, 2.5);
        ctx.lineTo(13, 3.5);
        ctx.stroke();

        // Electric welding arc + flying sparks while actively repairing
        if (rb.state === 'REPAIRING') {
            const arcR = 3.2 + Math.sin(timeSec * 42) * 1.4;
            ctx.fillStyle = 'rgba(224, 242, 254, 0.95)';
            ctx.beginPath();
            ctx.arc(14, 0, arcR, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(14, 0, arcR + 3.2, 0, Math.PI * 2);
            ctx.stroke();

            for (let i = 0; i < 6; i++) {
                const ang = timeSec * 14 + i * 1.05;
                const dist = 4 + ((timeSec * 34 + i * 7) % 10);
                const sx = 14 + Math.cos(ang) * dist;
                const sy = Math.sin(ang) * dist;
                ctx.fillStyle = i % 2 === 0 ? '#fde047' : '#38bdf8';
                ctx.fillRect(sx - 1, sy - 1, 2.1, 2.1);
            }
        }
        ctx.restore();

        // Welding progress bar & tag
        if (rb.state === 'REPAIRING') {
            const barW = 36;
            ctx.fillStyle = 'rgba(9, 12, 16, 0.92)';
            ctx.fillRect(rb.x - barW * 0.5, rb.y - 23, barW, 5);
            ctx.fillStyle = '#fb923c';
            ctx.fillRect(
                rb.x - barW * 0.5 + 1,
                rb.y - 22,
                (barW - 2) * Math.min(1, rb.repairProgress || 0),
                3
            );
        }

        if (rb.state !== 'STANDBY' && rb.state !== 'SHELTERED') {
            ctx.font = '600 8px "IBM Plex Mono", monospace';
            ctx.fillStyle = rb.state === 'REPAIRING' ? '#38bdf8' : '#fb923c';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            const rbTag =
                rb.state === 'REPAIRING'
                    ? `WELDING ${Math.round((rb.repairProgress || 0) * 100)}%`
                    : rb.onRoad
                        ? 'REP-01 2.5×'
                        : rb.state === 'RETURNING'
                            ? 'REP-01 RTB'
                            : 'REP-01';
            ctx.fillText(rbTag, rb.x, rb.y + 13);
        }
    }

    function drawPreppedSites(ctx, minC, maxC, minR, maxR, timeSec) {
        const b = GameState.builder;
        const tiles = ensureTilesArray();
        ctx.save();

        // 1. Completed compacted warm-basalt sintered aprons (isPrepped === true)
        for (let r = minR; r <= maxR; r++) {
            for (let c = minC; c <= maxC; c++) {
                const idx = r * b.cols + c;
                if (!tiles[idx] || !tiles[idx].isPrepped) continue;
                const tx = c * TILE_SIZE;
                const ty = r * TILE_SIZE;
                const cx = tx + TILE_SIZE * 0.5;
                const cy = ty + TILE_SIZE * 0.5;
                const pad = 4;
                const sz = TILE_SIZE - pad * 2;

                ctx.fillStyle = '#292724';
                ctx.fillRect(tx + pad, ty + pad, sz, sz);
                ctx.strokeStyle = 'rgba(168, 162, 150, 0.55)';
                ctx.lineWidth = 1.2;
                ctx.strokeRect(tx + pad + 0.5, ty + pad + 0.5, sz - 1, sz - 1);

                ctx.fillStyle = '#201e1c';
                ctx.fillRect(tx + pad + 5, ty + pad + 5, sz - 10, sz - 10);

                ctx.strokeStyle = 'rgba(56, 189, 248, 0.58)';
                ctx.lineWidth = 1.3;
                const br = 6;
                const x0 = tx + pad + 3;
                const y0 = ty + pad + 3;
                const x1 = tx + TILE_SIZE - pad - 3;
                const y1 = ty + TILE_SIZE - pad - 3;
                ctx.beginPath();
                ctx.moveTo(x0, y0 + br); ctx.lineTo(x0, y0); ctx.lineTo(x0 + br, y0);
                ctx.moveTo(x1 - br, y0); ctx.lineTo(x1, y0); ctx.lineTo(x1, y0 + br);
                ctx.moveTo(x0, y1 - br); ctx.lineTo(x0, y1); ctx.lineTo(x0 + br, y1);
                ctx.moveTo(x1 - br, y1); ctx.lineTo(x1, y1); ctx.lineTo(x1, y1 - br);
                ctx.stroke();

                if (!getStructureAt(c, r)) {
                    ctx.font = '700 7.5px "IBM Plex Mono", monospace';
                    ctx.fillStyle = 'rgba(125, 211, 252, 0.85)';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillText('PREPPED', cx, cy);
                }
            }
        }

        // 2. Active 4-second grading & sintering progress indicators
        if (Array.isArray(b.sitePrepJobs)) {
            b.sitePrepJobs.forEach((job) => {
                const jobW = job.w || 2;
                const jobH = job.h || 2;
                if (
                    job.col + jobW - 1 < minC ||
                    job.col > maxC ||
                    job.row + jobH - 1 < minR ||
                    job.row > maxR
                ) return;
                const tx = job.col * TILE_SIZE;
                const ty = job.row * TILE_SIZE;
                const jobPxW = jobW * TILE_SIZE;
                const jobPxH = jobH * TILE_SIZE;
                const cx = tx + jobPxW * 0.5;
                const cy = ty + jobPxH * 0.5;
                const prog = Math.max(0, Math.min(1, job.progress || 0));

                ctx.fillStyle = 'rgba(38, 35, 31, 0.76)';
                ctx.fillRect(tx + 4, ty + 4, jobPxW - 8, jobPxH - 8);
                ctx.strokeStyle = 'rgba(245, 158, 11, 0.88)';
                ctx.lineWidth = 1.6;
                ctx.setLineDash([4, 3]);
                ctx.strokeRect(tx + 4, ty + 4, jobPxW - 8, jobPxH - 8);
                ctx.setLineDash([]);

                const scanY = ty + 6 + ((timeSec * 38) % (jobPxH - 12));
                ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.moveTo(tx + 6, scanY);
                ctx.lineTo(tx + jobPxW - 6, scanY);
                ctx.stroke();

                const bw = Math.min(jobPxW - 14, jobPxH - 14);
                ctx.fillStyle = 'rgba(8, 8, 9, 0.92)';
                ctx.fillRect(cx - bw * 0.5, ty + jobPxH - 15, bw, 6);
                ctx.fillStyle = '#f59e0b';
                ctx.fillRect(cx - bw * 0.5 + 1, ty + jobPxH - 14, (bw - 2) * prog, 4);

                ctx.font = '700 7.5px "IBM Plex Mono", monospace';
                ctx.fillStyle = '#fde68a';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(`PREP ${Math.round(prog * 100)}%`, cx, cy);
            });
        }

        // 3. Active Tier 4+ Heavy Crater Grading rings
        if (Array.isArray(b.craterGradeJobs)) {
            b.craterGradeJobs.forEach((job) => {
                const cx = job.cx * TILE_SIZE;
                const cy = job.cy * TILE_SIZE;
                const r = (job.radius + 0.65) * TILE_SIZE;
                const prog = Math.max(0, Math.min(1, job.progress || 0));

                ctx.strokeStyle = 'rgba(245, 158, 11, 0.35)';
                ctx.lineWidth = 3;
                ctx.beginPath();
                ctx.arc(cx, cy, r, 0, Math.PI * 2);
                ctx.stroke();

                ctx.strokeStyle = '#fbbf24';
                ctx.lineWidth = 3.2;
                ctx.beginPath();
                ctx.arc(cx, cy, r, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * prog);
                ctx.stroke();

                ctx.font = '700 9px "IBM Plex Mono", monospace';
                ctx.fillStyle = '#fde68a';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(`GRADING ${Math.round(prog * 100)}%`, cx, cy);
            });
        }

        ctx.restore();
    }

    function drawSinteredRoads(ctx, minC, maxC, minR, maxR) {
        const b = GameState.builder;
        if (!Array.isArray(b.roads) || b.roads.length === 0) return;
        const roadSet = new Set(b.roads);
        const roadStates = logisticsGraph && logisticsGraph.roadStates;
        const flareActive = Boolean(b.solarFlare && b.solarFlare.state === 'ACTIVE');

        const ROAD_DOCK_TYPES = new Set([
            'launch_complex',
            'substation',
            'landing_pad',
            'maintenance_bay',
            'silo',
            'water_tank',
            'o2_tank',
            'ag_hangar',
            'rover_garage',
            'lander',
            'sinterer',
            'scrubber',
            'hydroponics',
        ]);

        // Pick one cardinal dock per structure, falling back to a diagonal dock.
        const dockLinks = new Set();
        const CARDINAL_OFFSETS = [[0, -1], [0, 1], [-1, 0], [1, 0]];
        const DIAGONAL_OFFSETS = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
        for (let i = 0; i < b.structures.length; i++) {
            const st = b.structures[i];
            if (!st || !ROAD_DOCK_TYPES.has(st.type)) continue;
            const spec = BUILD_CATALOG[st.type];
            const w = st.w || (spec && spec.w) || 1;
            const h = st.h || (spec && spec.h) || 1;
            const midC = st.col + (w - 1) * 0.5;
            const midR = st.row + (h - 1) * 0.5;

            let best = null;
            let bestDist = Infinity;

            for (const offsets of [CARDINAL_OFFSETS, DIAGONAL_OFFSETS]) {
                for (let dy = 0; dy < h; dy++) {
                    for (let dx = 0; dx < w; dx++) {
                        const fc = st.col + dx;
                        const fr = st.row + dy;
                        for (let d = 0; d < offsets.length; d++) {
                            const rc = fc + offsets[d][0];
                            const rr = fr + offsets[d][1];
                            if (!roadSet.has(roadKey(rc, rr))) continue;
                            const dist = Math.hypot(rc - midC, rr - midR);
                            if (dist < bestDist) {
                                bestDist = dist;
                                best = `${rc},${rr}->${fc},${fr}`;
                            }
                        }
                    }
                }
                if (best) break;
            }
            if (best) dockLinks.add(best);
        }

        const connectsTo = (fromC, fromR, toC, toR) => {
            if (roadSet.has(roadKey(toC, toR))) {
                return true;
            }
            return dockLinks.has(`${fromC},${fromR}->${toC},${toR}`);
        };

        // Precompute visible tiles + 8-way connections once
        const visible = [];
        for (let i = 0; i < b.roads.length; i++) {
            const key = b.roads[i];
            const [cStr, rStr] = key.split(',');
            const col = Number(cStr);
            const row = Number(rStr);
            if (col < minC - 1 || col > maxC + 1 || row < minR - 1 || row > maxR + 1) continue;

            const nUp = connectsTo(col, row, col, row - 1);
            const nDown = connectsTo(col, row, col, row + 1);
            const nLeft = connectsTo(col, row, col - 1, row);
            const nRight = connectsTo(col, row, col + 1, row);

            const dUpLeft = dockLinks.has(`${col},${row}->${col - 1},${row - 1}`) || (connectsTo(col, row, col - 1, row - 1) && !(nUp || nLeft));
            const dUpRight = dockLinks.has(`${col},${row}->${col + 1},${row - 1}`) || (connectsTo(col, row, col + 1, row - 1) && !(nUp || nRight));
            const dDownLeft = dockLinks.has(`${col},${row}->${col - 1},${row + 1}`) || (connectsTo(col, row, col - 1, row + 1) && !(nDown || nLeft));
            const dDownRight = dockLinks.has(`${col},${row}->${col + 1},${row + 1}`) || (connectsTo(col, row, col + 1, row + 1) && !(nDown || nRight));

            visible.push({
                key,
                col,
                row,
                tx: col * TILE_SIZE,
                ty: row * TILE_SIZE,
                nUp,
                nDown,
                nLeft,
                nRight,
                dUpLeft,
                dUpRight,
                dDownLeft,
                dDownRight,
            });
        }
        if (visible.length === 0) return;

        // Helper for rotated diagonal roadbed/curb/trench arms
        const drawDiagArm = (cx, cy, cornerX, cornerY, width, color) => {
            const dx = cornerX - cx;
            const dy = cornerY - cy;
            const len = Math.hypot(dx, dy);
            const angle = Math.atan2(dy, dx);
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(angle);
            ctx.fillStyle = color;
            ctx.fillRect(0, -width * 0.5, len + 0.75, width);
            ctx.restore();
        };

        // Shared seamless shape helper (overlapping layers automatically erase internal tile seams)
        const fillRoadLayer = (pad, color) => {
            const rw = TILE_SIZE - pad * 2;
            ctx.fillStyle = color;
            for (let i = 0; i < visible.length; i++) {
                const t = visible[i];
                const cx = t.tx + TILE_SIZE * 0.5;
                const cy = t.ty + TILE_SIZE * 0.5;
                const hasDiag = t.dUpLeft || t.dUpRight || t.dDownLeft || t.dDownRight;

                // Center joint: round hub for diagonal segments (no poking corners), square for cardinal
                if (hasDiag) {
                    ctx.beginPath();
                    ctx.arc(cx, cy, rw * 0.5, 0, Math.PI * 2);
                    ctx.fill();
                } else {
                    ctx.fillRect(t.tx + pad, t.ty + pad, rw, rw);
                }

                // Cardinal arms (extend to tile center so they meet round diagonal joints seamlessly)
                const half = TILE_SIZE * 0.5;
                if (t.nUp) ctx.fillRect(t.tx + pad, t.ty, rw, half);
                if (t.nDown) ctx.fillRect(t.tx + pad, cy, rw, half);
                if (t.nLeft) ctx.fillRect(t.tx, t.ty + pad, half, rw);
                if (t.nRight) ctx.fillRect(cx, t.ty + pad, half, rw);

                // Diagonal arms
                if (t.dUpLeft) drawDiagArm(cx, cy, t.tx, t.ty, rw, color);
                if (t.dUpRight) drawDiagArm(cx, cy, t.tx + TILE_SIZE, t.ty, rw, color);
                if (t.dDownLeft) drawDiagArm(cx, cy, t.tx, t.ty + TILE_SIZE, rw, color);
                if (t.dDownRight) drawDiagArm(cx, cy, t.tx + TILE_SIZE, t.ty + TILE_SIZE, rw, color);
            }
        };

        // Helper for parallel tire tracks along a diagonal arm
        const traceDiagTireTracks = (cx, cy, cornerX, cornerY) => {
            const dx = cornerX - cx;
            const dy = cornerY - cy;
            const len = Math.hypot(dx, dy) || 1;
            const px = (-dy / len) * 7.5;
            const py = (dx / len) * 7.5;
            ctx.moveTo(cx + px, cy + py);
            ctx.lineTo(cornerX + px, cornerY + py);
            ctx.moveTo(cx - px, cy - py);
            ctx.lineTo(cornerX - px, cornerY - py);
        };

        // Helper for centerline conduit & voltage trace across all active arms
        const traceCenterArms = (t, cx, cy, armCount, stubHalfLen) => {
            if (t.nUp || t.nDown) {
                ctx.moveTo(cx, t.nUp ? t.ty : cy);
                ctx.lineTo(cx, t.nDown ? t.ty + TILE_SIZE : cy);
            }
            if (t.nLeft || t.nRight) {
                ctx.moveTo(t.nLeft ? t.tx : cx, cy);
                ctx.lineTo(t.nRight ? t.tx + TILE_SIZE : cx, cy);
            }
            if (t.dUpLeft) {
                ctx.moveTo(cx, cy);
                ctx.lineTo(t.tx, t.ty);
            }
            if (t.dUpRight) {
                ctx.moveTo(cx, cy);
                ctx.lineTo(t.tx + TILE_SIZE, t.ty);
            }
            if (t.dDownLeft) {
                ctx.moveTo(cx, cy);
                ctx.lineTo(t.tx, t.ty + TILE_SIZE);
            }
            if (t.dDownRight) {
                ctx.moveTo(cx, cy);
                ctx.lineTo(t.tx + TILE_SIZE, t.ty + TILE_SIZE);
            }
            if (armCount === 0) {
                ctx.moveTo(cx - stubHalfLen, cy);
                ctx.lineTo(cx + stubHalfLen, cy);
            }
        };

        ctx.save();

        // Pass 1: Compacted dark regolith shoulder trench
        fillRoadLayer(7, 'rgba(12, 11, 10, 0.78)');

        // Pass 2: Raised sintered-basalt outer curbs (continuous around corners & T-junctions)
        fillRoadLayer(9.5, '#7c756b');

        // Pass 3: Main paved sintered-basalt roadbed (distinct warm slate-grey vs dark lunar soil)
        fillRoadLayer(11.5, '#4b4741');

        // Pass 4: Twin rover tire-wear tracks + recessed centerline voltage conduit
        for (let i = 0; i < visible.length; i++) {
            const t = visible[i];
            const cx = t.tx + TILE_SIZE * 0.5;
            const cy = t.ty + TILE_SIZE * 0.5;
            const armCount =
                (t.nUp ? 1 : 0) +
                (t.nDown ? 1 : 0) +
                (t.nLeft ? 1 : 0) +
                (t.nRight ? 1 : 0) +
                (t.dUpLeft ? 1 : 0) +
                (t.dUpRight ? 1 : 0) +
                (t.dDownLeft ? 1 : 0) +
                (t.dDownRight ? 1 : 0);

            // Subtle compacted tire ruts flanking the centerline
            ctx.strokeStyle = 'rgba(24, 22, 20, 0.36)';
            ctx.lineWidth = 3.2;
            ctx.beginPath();
            if (t.nUp || t.nDown) {
                const y0 = t.nUp ? t.ty : cy - 8;
                const y1 = t.nDown ? t.ty + TILE_SIZE : cy + 8;
                ctx.moveTo(cx - 7.5, y0);
                ctx.lineTo(cx - 7.5, y1);
                ctx.moveTo(cx + 7.5, y0);
                ctx.lineTo(cx + 7.5, y1);
            }
            if (t.nLeft || t.nRight) {
                const x0 = t.nLeft ? t.tx : cx - 8;
                const x1 = t.nRight ? t.tx + TILE_SIZE : cx + 8;
                ctx.moveTo(x0, cy - 7.5);
                ctx.lineTo(x1, cy - 7.5);
                ctx.moveTo(x0, cy + 7.5);
                ctx.lineTo(x1, cy + 7.5);
            }
            if (t.dUpLeft) traceDiagTireTracks(cx, cy, t.tx, t.ty);
            if (t.dUpRight) traceDiagTireTracks(cx, cy, t.tx + TILE_SIZE, t.ty);
            if (t.dDownLeft) traceDiagTireTracks(cx, cy, t.tx, t.ty + TILE_SIZE);
            if (t.dDownRight) traceDiagTireTracks(cx, cy, t.tx + TILE_SIZE, t.ty + TILE_SIZE);
            ctx.stroke();

            // Dark recessed center conduit channel
            ctx.strokeStyle = 'rgba(15, 18, 24, 0.75)';
            ctx.lineWidth = 4.2;
            ctx.beginPath();
            traceCenterArms(t, cx, cy, armCount, 7);
            ctx.stroke();

            // Voltage state trace embedded inside the conduit channel
            const rState = roadStates ? roadStates.get(t.key) : null;
            const voltage = rState ? rState.voltage : 'DEAD';
            const tripped = voltage === 'WARNING' && flareActive;

            let busColor = 'rgba(244, 63, 94, 0.88)';
            let busDash = [4, 4];
            let busWidth = 1.7;

            if (voltage === 'NOMINAL') {
                busColor = 'rgba(16, 185, 129, 0.92)';
                busDash = [];
                busWidth = 1.9;
            } else if (voltage === 'WARNING' && !tripped) {
                busColor = 'rgba(245, 158, 11, 0.94)';
                busDash = [6, 4];
                busWidth = 1.8;
            }

            ctx.strokeStyle = busColor;
            ctx.lineWidth = busWidth;
            ctx.setLineDash(busDash);
            ctx.beginPath();
            traceCenterArms(t, cx, cy, armCount, 6);
            ctx.stroke();
            ctx.setLineDash([]);

            // Subtle terminal node cap at junctions & corners
            const isStraight =
                armCount === 2 &&
                ((t.nUp && t.nDown) ||
                    (t.nLeft && t.nRight) ||
                    (t.dUpLeft && t.dDownRight) ||
                    (t.dUpRight && t.dDownLeft));

            if (armCount >= 3 || (armCount === 2 && !isStraight)) {
                ctx.fillStyle = '#262420';
                ctx.beginPath();
                ctx.arc(cx, cy, 3.6, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = busColor;
                ctx.beginPath();
                ctx.arc(cx, cy, 1.8, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        ctx.restore();
    }



    function drawPhysicalSupplyPods(ctx, minC, maxC, minR, maxR, timeSec) {
        const b = GameState.builder;
        const sh = getShadowOffset(7);

        // Subtle salvaged empty pad markers left behind after retrieval
        if (Array.isArray(b.podMarkers)) {
            ctx.save();
            b.podMarkers.forEach((m) => {
                if (m.col < minC || m.col > maxC || m.row < minR || m.row > maxR) return;
                if (hasRoadAt(m.col, m.row) || getStructureAt(m.col, m.row) || getSupplyPodAt(m.col, m.row)) return;
                const pos = tileCenter(m.col, m.row);
                ctx.strokeStyle = 'rgba(168, 162, 150, 0.32)';
                ctx.lineWidth = 1.1;
                ctx.setLineDash([3, 3]);
                ctx.beginPath();
                ctx.arc(pos.x, pos.y, TILE_SIZE * 0.24, 0, Math.PI * 2);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.font = '600 7px "IBM Plex Mono", monospace';
                ctx.fillStyle = 'rgba(168, 162, 150, 0.5)';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'top';
                ctx.fillText(`PAD #${String(m.deliveryNum).padStart(2, '0')}`, pos.x, pos.y + TILE_SIZE * 0.27);
            });
            ctx.restore();
        }

        if (!Array.isArray(b.supplyPods)) return;
        b.supplyPods.forEach((pod) => {
            if (pod.status === 'IN_TRANSIT_CARGO' || pod.status === 'COLLECTED') return;
            if (pod.col < minC - 1 || pod.col > maxC + 1 || pod.row < minR - 1 || pod.row > maxR + 1) return;

            const pos = tileCenter(pod.col, pod.row);
            const pulse = 0.5 + 0.5 * Math.sin(timeSec * 5.2);
            const isAuto = pod.status === 'AUTO_UNLOADING';
            const isAssigned = pod.status === 'ASSIGNED';
            const beaconCol = isAuto
                ? '#22d3ee'
                : isAssigned
                    ? '#34d399'
                    : pulse > 0.5
                        ? '#f59e0b'
                        : '#22d3ee';

            ctx.save();
            ctx.translate(pos.x, pos.y);

            // Pulsing amber/cyan recovery beacon ring
            const wave = (timeSec * 0.9) % 1;
            ctx.strokeStyle = isAuto
                ? `rgba(34, 211, 238, ${(1 - wave) * 0.8})`
                : `rgba(245, 158, 11, ${(1 - wave) * 0.85})`;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(0, 0, TILE_SIZE * (0.28 + wave * 0.42), 0, Math.PI * 2);
            ctx.stroke();

            // Sun-aligned vacuum shadow
            ctx.fillStyle = 'rgba(4, 4, 5, 0.64)';
            ctx.beginPath();
            ctx.ellipse(sh.x, sh.y, TILE_SIZE * 0.28, TILE_SIZE * 0.21, sh.angle, 0, Math.PI * 2);
            ctx.fill();

            // 4 landing struts
            ctx.strokeStyle = '#a8a296';
            ctx.lineWidth = 1.6;
            for (let i = 0; i < 4; i++) {
                const a = (i * Math.PI) / 2 + Math.PI / 4;
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.lineTo(Math.cos(a) * TILE_SIZE * 0.34, Math.sin(a) * TILE_SIZE * 0.34);
                ctx.stroke();
            }

            // Supply Pod pressure hull with Kapton gold trim
            ctx.fillStyle = '#ebe7df';
            ctx.strokeStyle = beaconCol;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(0, 0, TILE_SIZE * 0.24, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            ctx.strokeStyle = '#d97706';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.arc(0, 0, TILE_SIZE * 0.16, 0, Math.PI * 2);
            ctx.stroke();

            // Center pulsing beacon core
            ctx.fillStyle = beaconCol;
            ctx.beginPath();
            ctx.arc(0, 0, TILE_SIZE * 0.09, 0, Math.PI * 2);
            ctx.fill();

            // Tactical status pill
            const labelTxt = isAuto
                ? `UNLOADING ${Math.ceil(pod.autoUnloadRemaining)}s`
                : isAssigned
                    ? pod.assignedBot === 'cargo'
                        ? 'CRG-01 EN ROUTE'
                        : 'SRV-02 EN ROUTE'
                    : 'AWAITING RETRIEVAL';
            ctx.font = '700 7.5px "IBM Plex Mono", monospace';
            const textW = Math.max(54, ctx.measureText(labelTxt).width + 10);
            ctx.fillStyle = isAuto
                ? 'rgba(8, 32, 46, 0.92)'
                : isAssigned
                    ? 'rgba(8, 34, 24, 0.92)'
                    : 'rgba(30, 19, 8, 0.94)';
            ctx.strokeStyle = beaconCol;
            ctx.lineWidth = 1;
            ctx.fillRect(-textW * 0.5, TILE_SIZE * 0.33, textW, 13);
            ctx.strokeRect(-textW * 0.5, TILE_SIZE * 0.33, textW, 13);

            ctx.fillStyle = isAuto ? '#bae6fd' : isAssigned ? '#a7f3d0' : '#fde68a';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(labelTxt, 0, TILE_SIZE * 0.33 + 6.5);

            ctx.font = '700 7.5px "IBM Plex Mono", monospace';
            ctx.fillStyle = '#f5f2eb';
            ctx.textBaseline = 'bottom';
            ctx.fillText(`SUPPLY POD #${String(pod.deliveryNum).padStart(2, '0')}`, 0, -TILE_SIZE * 0.3);

            ctx.restore();
        });
    }

    function drawSurgeWrenchBadge(ctx, cx, cy, timeSec, repairProgress, tagLabel) {
        const flash = 0.55 + 0.45 * Math.sin(timeSec * 8.5);
        const isRepairing = repairProgress >= 0;
        ctx.save();
        ctx.translate(cx, cy);

        ctx.strokeStyle = isRepairing
            ? `rgba(56, 189, 248, ${0.55 + 0.35 * flash})`
            : `rgba(245, 158, 11, ${0.45 + 0.5 * flash})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, TILE_SIZE * 0.41, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = 'rgba(12, 13, 16, 0.9)';
        ctx.strokeStyle = isRepairing ? '#38bdf8' : `rgba(251, 191, 36, ${0.65 + 0.35 * flash})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(0, -3, 11.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.save();
        ctx.translate(0, -3);
        ctx.rotate(-Math.PI / 4);
        ctx.strokeStyle = isRepairing ? '#7dd3fc' : `rgba(251, 191, 36, ${0.65 + 0.35 * flash})`;
        ctx.fillStyle = isRepairing ? '#38bdf8' : `rgba(245, 158, 11, ${0.65 + 0.35 * flash})`;
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-6, 0);
        ctx.lineTo(3.5, 0);
        ctx.stroke();
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(5.5, 0, 3.4, 0.55, Math.PI * 2 - 0.55);
        ctx.stroke();
        ctx.restore();

        if (isRepairing) {
            const barW = 36;
            ctx.fillStyle = 'rgba(9, 12, 16, 0.92)';
            ctx.fillRect(-barW * 0.5, 11, barW, 6);
            ctx.fillStyle = '#38bdf8';
            ctx.fillRect(-barW * 0.5 + 1, 12, (barW - 2) * Math.min(1, repairProgress), 4);
            ctx.font = '700 7.5px "IBM Plex Mono", monospace';
            ctx.fillStyle = '#bae6fd';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            ctx.fillText(`${tagLabel || 'FIX'} ${Math.round(repairProgress * 100)}%`, 0, 19);
        } else {
            const pillW = tagLabel === 'RAD FAULT' ? 48 : 38;
            ctx.fillStyle = 'rgba(28, 18, 8, 0.92)';
            ctx.strokeStyle = `rgba(245, 158, 11, ${0.6 + 0.4 * flash})`;
            ctx.lineWidth = 1;
            ctx.fillRect(-pillW * 0.5, 11, pillW, 12);
            ctx.strokeRect(-pillW * 0.5, 11, pillW, 12);
            ctx.font = '700 7.5px "IBM Plex Mono", monospace';
            ctx.fillStyle = '#fde68a';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(tagLabel || 'SURGE', 0, 17);
        }

        ctx.restore();
    }

    function drawConduits(ctx) {
        const b = GameState.builder;
        const hub = getLanderCenter();
        const brownout = b.resources.brownout;
        ctx.save();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = brownout
            ? 'rgba(245, 158, 11, 0.36)'
            : 'rgba(34, 211, 238, 0.28)';

        b.structures.forEach((s) => {
            if (s.type === 'lander') return;
            if (!s.inCoreUmbilical) return;
            const { w: fw, h: fh } = getFootprintSize(s, BUILD_CATALOG);
            const p = getFootprintCenterPx(s.col, s.row, fw, fh, TILE_SIZE);
            ctx.beginPath();
            ctx.moveTo(hub.x, hub.y);
            ctx.lineTo(p.x, hub.y);
            ctx.lineTo(p.x, p.y);
            ctx.stroke();

            ctx.fillStyle = brownout
                ? 'rgba(245, 158, 11, 0.55)'
                : 'rgba(34, 211, 238, 0.5)';
            ctx.beginPath();
            ctx.arc(p.x, hub.y, 2.2, 0, Math.PI * 2);
            ctx.fill();
        });

        // Dotted cyan perimeter for direct-piped Core Umbilical zone (<= 4 tiles from Hub)
        const UMBILICAL_R = 4;
        const ux = (b.landerCol - UMBILICAL_R) * TILE_SIZE;
        const uy = (b.landerRow - UMBILICAL_R) * TILE_SIZE;
        const { w, h } = getFootprintSize(getLanderStructure(), BUILD_CATALOG);
        const uWidth = (UMBILICAL_R * 2 + w) * TILE_SIZE;
        const uHeight = (UMBILICAL_R * 2 + h) * TILE_SIZE;
        const placingProducer =
            b.selectedTool === 'sinterer' ||
            b.selectedTool === 'scrubber' ||
            b.selectedTool === 'hydroponics' ||
            b.selectedTool === 'ag_hangar';

        ctx.strokeStyle = placingProducer
            ? 'rgba(34, 211, 238, 0.58)'
            : 'rgba(34, 211, 238, 0.24)';
        ctx.lineWidth = placingProducer ? 1.8 : 1.2;
        ctx.setLineDash([6, 6]);
        ctx.strokeRect(ux + 1, uy + 1, uWidth - 2, uHeight - 2);
        ctx.setLineDash([]);

        ctx.font = '600 8.5px "IBM Plex Mono", monospace';
        ctx.fillStyle = placingProducer
            ? 'rgba(103, 232, 249, 0.92)'
            : 'rgba(34, 211, 238, 0.45)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(
            'CORE UMBILICAL · DIRECT PIPED (≤4 TILES)',
            ux + uWidth * 0.5,
            uy - 3
        );
        ctx.restore();
    }

    function drawLanderHub(ctx, cx, cy, sz, timeSec) {
        const r = sz * 0.34;
        const sh = getShadowOffset(8);
        ctx.save();
        ctx.translate(cx, cy);

        ctx.strokeStyle = 'rgba(34, 211, 238, 0.25)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.arc(0, 0, sz * 0.46, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        // Sun-aligned vacuum shadow + contact AO
        ctx.fillStyle = 'rgba(4, 4, 5, 0.46)';
        ctx.beginPath();
        ctx.ellipse(sh.x, sh.y, r * 1.24, r * 0.96, sh.angle, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = 'rgba(4, 4, 5, 0.45)';
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.06, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#a8a296';
        ctx.lineWidth = 2.2;
        for (let i = 0; i < 4; i++) {
            const a = (i * Math.PI) / 2 + Math.PI / 4;
            ctx.beginPath();
            ctx.moveTo(Math.cos(a) * r * 0.5, Math.sin(a) * r * 0.5);
            ctx.lineTo(Math.cos(a) * r * 1.28, Math.sin(a) * r * 1.28);
            ctx.stroke();
            ctx.fillStyle = '#d6d1c7';
            ctx.beginPath();
            ctx.arc(Math.cos(a) * r * 1.28, Math.sin(a) * r * 1.28, 3, 0, Math.PI * 2);
            ctx.fill();
        }

        // Octagonal Kapton gold-foil descent stage
        const foilGrad = ctx.createLinearGradient(-r, -r, r, r);
        foilGrad.addColorStop(0, '#f59e0b');
        foilGrad.addColorStop(0.5, '#b47b16');
        foilGrad.addColorStop(1, '#5c3c09');
        ctx.fillStyle = foilGrad;
        ctx.strokeStyle = '#fde68a';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
            const a = (i * Math.PI) / 4 + Math.PI / 8;
            const px = Math.cos(a) * r;
            const py = Math.sin(a) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#ebe7df';
        ctx.strokeStyle = '#57534e';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.56, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        const pulse = 0.65 + 0.35 * Math.sin(timeSec * 3.5);
        ctx.fillStyle = `rgba(34, 211, 238, ${pulse})`;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.22, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
    }

    function drawSupplyPodPad(ctx, cx, cy, sz, timeSec) {
        const r = GameState.builder.resupply;
        const inTransit = r.state === 'IN_TRANSIT';
        const sh = getShadowOffset(1);
        ctx.save();
        ctx.translate(cx, cy);

        const half = sz * 0.42;
        ctx.strokeStyle = inTransit
            ? 'rgba(245, 158, 11, 0.85)'
            : 'rgba(168, 162, 150, 0.45)';
        ctx.lineWidth = 1.5;
        const c = 7;
        [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
        ].forEach(([dx, dy]) => {
            ctx.beginPath();
            ctx.moveTo(dx * half, dy * (half - c));
            ctx.lineTo(dx * half, dy * half);
            ctx.lineTo(dx * (half - c), dy * half);
            ctx.stroke();
        });

        const isDescending = inTransit && r.transitRemainingSec <= 0 && r.landingAnim < 1;
        const ease = isDescending ? 1 - Math.pow(1 - r.landingAnim, 3) : 1;
        const altitude = isDescending ? (1 - ease) * 140 : 0;
        const podScale = isDescending ? 1 + (1 - ease) * 0.48 : 1;

        const landedPod = getSupplyPodAt(GameState.builder.podCol, GameState.builder.podRow);
        if (isDescending || (landedPod && landedPod.status !== 'IN_TRANSIT_CARGO')) {
            ctx.fillStyle = `rgba(4, 4, 5, ${0.58 * ease})`;
            ctx.beginPath();
            ctx.ellipse(
                sh.x * (6 + altitude * 0.35),
                sh.y * (6 + altitude * 0.35),
                sz * 0.24 * (1 + (1 - ease) * 0.3),
                sz * 0.19 * (1 + (1 - ease) * 0.3),
                sh.angle,
                0,
                Math.PI * 2
            );
            ctx.fill();
        }

        if (isDescending && r.landingAnim > 0.25) {
            const ringR = sz * (0.28 + (1 - ease) * 0.65);
            ctx.strokeStyle = `rgba(218, 213, 204, ${(1 - ease) * 0.68})`;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(0, 0, ringR, 0, Math.PI * 2);
            ctx.stroke();
        }

        if (isDescending) {
            ctx.save();
            ctx.translate(0, -altitude);
            ctx.scale(podScale, podScale);

            const flameH = 14 + Math.sin(timeSec * 45) * 4;
            const grad = ctx.createRadialGradient(0, 6, 1, 0, 10, flameH);
            grad.addColorStop(0, '#fef08a');
            grad.addColorStop(0.5, 'rgba(245, 158, 11, 0.85)');
            grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(0, 8, flameH, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = '#a8a296';
            ctx.lineWidth = 1.6;
            for (let i = 0; i < 4; i++) {
                const a = (i * Math.PI) / 2;
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.lineTo(Math.cos(a) * sz * 0.3, Math.sin(a) * sz * 0.3);
                ctx.stroke();
            }

            ctx.fillStyle = '#ebe7df';
            ctx.strokeStyle = '#44403c';
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.arc(0, 0, sz * 0.22, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            ctx.strokeStyle = '#d97706';
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.arc(0, 0, sz * 0.13, 0, Math.PI * 2);
            ctx.stroke();

            ctx.restore();
        }
        ctx.restore();
    }

    function drawLandmarkBot(ctx, type, cx, cy, sz, timeSec) {
        const sh = getShadowOffset(5.5);
        ctx.save();
        ctx.translate(cx, cy);
        const r = sz * 0.22;

        ctx.fillStyle = 'rgba(4, 4, 5, 0.6)';
        ctx.beginPath();
        ctx.ellipse(sh.x, sh.y, r * 1.15, r * 0.88, sh.angle, 0, Math.PI * 2);
        ctx.fill();

        if (type === 'comms-dish') {
            ctx.fillStyle = '#d6d1c7';
            ctx.strokeStyle = '#22d3ee';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(0, 0, r * 1.05, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.strokeStyle = '#1c1917';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(-r * 0.6, 0);
            ctx.lineTo(r * 0.6, 0);
            ctx.moveTo(0, -r * 0.6);
            ctx.lineTo(0, r * 0.6);
            ctx.stroke();
            const wave = (timeSec * 0.7) % 1;
            ctx.strokeStyle = `rgba(34, 211, 238, ${(1 - wave) * 0.5})`;
            ctx.beginPath();
            ctx.arc(0, 0, r * (1.1 + wave * 0.9), 0, Math.PI * 2);
            ctx.stroke();
        } else {
            ctx.fillStyle = '#d97706';
            ctx.strokeStyle = '#fbbf24';
            ctx.lineWidth = 1.3;
            ctx.fillRect(-r, -r * 0.75, r * 2, r * 1.5);
            ctx.strokeRect(-r, -r * 0.75, r * 2, r * 1.5);
            ctx.fillStyle = '#1c1917';
            ctx.fillRect(-r * 1.15, -r * 0.95, r * 2.3, r * 0.26);
            ctx.fillRect(-r * 1.15, r * 0.7, r * 2.3, r * 0.26);
        }

        ctx.restore();
    }

    function drawHabitat(ctx, cx, cy, sz, timeSec, ghost) {
        const brownout = !ghost && GameState.builder.resources.brownout;
        const hypoxia = !ghost && GameState.builder.lifeSupport.hypoxiaActive;
        const freezing =
            !ghost &&
            typeof GameState.builder.resources.habitatTempC === 'number' &&
            GameState.builder.resources.habitatTempC < 7.0;
        const sh = getShadowOffset(7.5);
        ctx.save();
        ctx.translate(cx, cy);
        const w = sz * 0.74;
        const h = sz * 0.54;

        if (!ghost) {
            ctx.fillStyle = 'rgba(4, 4, 5, 0.64)';
            ctx.beginPath();
            ctx.ellipse(sh.x, sh.y, w * 0.56, h * 0.56, sh.angle, 0, Math.PI * 2);
            ctx.fill();
        }

        ctx.fillStyle = '#57534e';
        ctx.strokeStyle = '#a8a296';
        ctx.lineWidth = 1.2;
        ctx.fillRect(w * 0.32, -h * 0.22, w * 0.24, h * 0.44);
        ctx.strokeRect(w * 0.32, -h * 0.22, w * 0.24, h * 0.44);

        // Apollo white-cream multilayer insulation hull
        ctx.fillStyle = '#ebe7df';
        ctx.strokeStyle = hypoxia ? '#f43f5e' : brownout ? '#f59e0b' : '#22d3ee';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.roundRect(-w * 0.48, -h * 0.48, w * 0.88, h * 0.96, h * 0.44);
        ctx.fill();
        ctx.stroke();

        ctx.strokeStyle = 'rgba(68, 64, 60, 0.35)';
        ctx.lineWidth = 1.1;
        [-0.22, 0, 0.2].forEach((offset) => {
            ctx.beginPath();
            ctx.moveTo(w * offset, -h * 0.46);
            ctx.lineTo(w * offset, h * 0.46);
            ctx.stroke();
        });

        const glowCol = hypoxia
            ? `rgba(244, 63, 94, ${0.42 + 0.48 * Math.sin(timeSec * 9)})`
            : freezing
                ? `rgba(125, 211, 252, ${0.48 + 0.42 * Math.sin(timeSec * 6)})`
                : brownout
                    ? `rgba(245, 158, 11, ${0.4 + 0.45 * Math.sin(timeSec * 8)})`
                    : '#22d3ee';
        ctx.fillStyle = glowCol;
        ctx.fillRect(-w * 0.28, -h * 0.14, w * 0.48, h * 0.28);

        ctx.restore();
    }

    function drawSolarArray(ctx, cx, cy, sz, ghost) {
        const solarFactor = ghost ? 0.9 : GameState.builder.solarFactor;
        const sh = getShadowOffset(6.5);
        ctx.save();
        ctx.translate(cx, cy);
        const wingW = sz * 0.34;
        const wingH = sz * 0.68;

        if (!ghost) {
            ctx.fillStyle = 'rgba(4, 4, 5, 0.6)';
            ctx.fillRect(-sz * 0.42 + sh.x, -wingH * 0.5 + sh.y, wingW, wingH);
            ctx.fillRect(sz * 0.08 + sh.x, -wingH * 0.5 + sh.y, wingW, wingH);
        }

        const panelColor =
            solarFactor > 0.2
                ? `rgb(${Math.round(14 + solarFactor * 20)}, ${Math.round(48 + solarFactor * 66)}, ${Math.round(92 + solarFactor * 94)})`
                : '#161514';
        ctx.fillStyle = panelColor;
        ctx.strokeStyle = solarFactor > 0.2 ? '#38bdf8' : '#78716c';
        ctx.lineWidth = 1.3;

        ctx.fillRect(-sz * 0.42, -wingH * 0.5, wingW, wingH);
        ctx.strokeRect(-sz * 0.42, -wingH * 0.5, wingW, wingH);
        ctx.fillRect(sz * 0.08, -wingH * 0.5, wingW, wingH);
        ctx.strokeRect(sz * 0.08, -wingH * 0.5, wingW, wingH);

        ctx.strokeStyle = 'rgba(186, 230, 253, 0.3)';
        ctx.lineWidth = 0.8;
        for (let i = 1; i < 4; i++) {
            const y = -wingH * 0.5 + (wingH * i) / 4;
            ctx.beginPath();
            ctx.moveTo(-sz * 0.42, y);
            ctx.lineTo(-sz * 0.42 + wingW, y);
            ctx.moveTo(sz * 0.08, y);
            ctx.lineTo(sz * 0.08 + wingW, y);
            ctx.stroke();
        }

        // Kapton-gold busbars & warm-titanium central mast
        ctx.strokeStyle = 'rgba(234, 179, 8, 0.55)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(-sz * 0.42 + wingW * 0.5, -wingH * 0.5 + 1);
        ctx.lineTo(-sz * 0.42 + wingW * 0.5, wingH * 0.5 - 1);
        ctx.moveTo(sz * 0.08 + wingW * 0.5, -wingH * 0.5 + 1);
        ctx.lineTo(sz * 0.08 + wingW * 0.5, wingH * 0.5 - 1);
        ctx.stroke();

        ctx.fillStyle = '#d6d1c7';
        ctx.beginPath();
        ctx.arc(0, 0, sz * 0.1, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
    }

    function drawBatteryBank(ctx, cx, cy, sz, ghost) {
        const chargePct = ghost
            ? 0.85
            : GameState.builder.resources.powerStoredKwh /
            Math.max(1, GameState.builder.resources.powerCapacityKwh);
        const sh = getShadowOffset(6);
        ctx.save();
        ctx.translate(cx, cy);
        const w = sz * 0.64;
        const h = sz * 0.6;

        if (!ghost) {
            ctx.fillStyle = 'rgba(4, 4, 5, 0.62)';
            ctx.fillRect(-w * 0.5 + sh.x, -h * 0.5 + sh.y, w, h);
        }

        ctx.fillStyle = '#292724';
        ctx.strokeStyle = '#10b981';
        ctx.lineWidth = 1.5;
        ctx.fillRect(-w * 0.5, -h * 0.5, w, h);
        ctx.strokeRect(-w * 0.5, -h * 0.5, w, h);

        const barColor =
            chargePct <= 0.18 ? '#f43f5e' : chargePct <= 0.38 ? '#f59e0b' : '#10b981';
        const cellW = (w - 14) / 4;
        for (let i = 0; i < 4; i++) {
            const x = -w * 0.5 + 4 + i * (cellW + 2);
            const cellH = h - 10;
            ctx.fillStyle = 'rgba(12, 12, 14, 0.9)';
            ctx.fillRect(x, -cellH * 0.5, cellW, cellH);

            const fillH = cellH * Math.max(0.06, chargePct);
            ctx.fillStyle = barColor;
            ctx.fillRect(x, cellH * 0.5 - fillH, cellW, fillH);
        }

        ctx.restore();
    }

    function drawSinterer(ctx, cx, cy, sz, timeSec, ghost) {
        const active =
            !ghost &&
            !GameState.builder.resources.brownout &&
            !GameState.builder.lifeSupport.hypoxiaActive &&
            !GameState.builder.lifeSupport.colonyLost;
        const sh = getShadowOffset(6.5);
        ctx.save();
        ctx.translate(cx, cy);
        const r = sz * 0.34;

        if (!ghost) {
            ctx.fillStyle = 'rgba(4, 4, 5, 0.64)';
            ctx.beginPath();
            ctx.arc(sh.x, sh.y, r * 1.06, 0, Math.PI * 2);
            ctx.fill();
        }

        ctx.fillStyle = '#383530';
        ctx.strokeStyle = active ? '#f59e0b' : '#78716c';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        const glow = active ? 0.65 + 0.3 * Math.sin(timeSec * 5.2) : 0.15;
        const kilnGrad = ctx.createRadialGradient(0, 0, 1, 0, 0, r * 0.62);
        kilnGrad.addColorStop(0, active ? '#fef08a' : '#57534e');
        kilnGrad.addColorStop(0.55, `rgba(245, 158, 11, ${glow})`);
        kilnGrad.addColorStop(1, 'rgba(20, 19, 18, 0.9)');
        ctx.fillStyle = kilnGrad;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.64, 0, Math.PI * 2);
        ctx.fill();

        const armAngle = active ? timeSec * 1.9 : 0.4;
        ctx.strokeStyle = '#ebe7df';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(armAngle) * r * 0.9, Math.sin(armAngle) * r * 0.9);
        ctx.stroke();

        ctx.restore();
    }

    function drawO2Scrubber(ctx, cx, cy, sz, timeSec, ghost) {
        const active = !ghost && !GameState.builder.resources.brownout;
        const sh = getShadowOffset(6);
        ctx.save();
        ctx.translate(cx, cy);
        const w = sz * 0.66;
        const h = sz * 0.56;

        if (!ghost) {
            ctx.fillStyle = 'rgba(4, 4, 5, 0.62)';
            ctx.fillRect(-w * 0.5 + sh.x, -h * 0.5 + sh.y, w, h);
        }

        ctx.fillStyle = '#292724';
        ctx.strokeStyle = active ? '#34d399' : '#78716c';
        ctx.lineWidth = 1.5;
        ctx.fillRect(-w * 0.5, -h * 0.5, w, h);
        ctx.strokeRect(-w * 0.5, -h * 0.5, w, h);

        const tankR = sz * 0.14;
        [-w * 0.22, w * 0.22].forEach((tx) => {
            ctx.fillStyle = '#dcd7cd';
            ctx.strokeStyle = active ? '#10b981' : '#57534e';
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.arc(tx, 0, tankR, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            const pulse = active ? 0.55 + 0.45 * Math.sin(timeSec * 4.5 + tx) : 0.25;
            ctx.fillStyle = `rgba(16, 185, 129, ${pulse})`;
            ctx.beginPath();
            ctx.arc(tx, 0, tankR * 0.48, 0, Math.PI * 2);
            ctx.fill();
        });

        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-w * 0.08, 0);
        ctx.lineTo(w * 0.08, 0);
        ctx.stroke();

        ctx.restore();
    }

    function drawHydroponicDome(ctx, cx, cy, sz, timeSec, ghost) {
        const active = !ghost && !GameState.builder.resources.brownout;
        const sh = getShadowOffset(6.5);
        ctx.save();
        ctx.translate(cx, cy);
        const r = sz * 0.36;

        if (!ghost) {
            ctx.fillStyle = 'rgba(4, 4, 5, 0.64)';
            ctx.beginPath();
            ctx.arc(sh.x, sh.y, r * 1.05, 0, Math.PI * 2);
            ctx.fill();
        }

        ctx.fillStyle = '#14241b';
        ctx.strokeStyle = active ? '#4ade80' : '#78716c';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        const bedCol = active ? '#22c55e' : '#3f3f46';
        ctx.fillStyle = bedCol;
        [-0.42, 0, 0.42].forEach((rowY) => {
            const halfW = r * (rowY === 0 ? 0.66 : 0.48);
            ctx.fillRect(-halfW, rowY * r - r * 0.12, halfW * 2, r * 0.24);
        });

        const pulse = active ? 0.22 + 0.14 * Math.sin(timeSec * 3.4) : 0.05;
        const domeGrad = ctx.createRadialGradient(-r * 0.25, -r * 0.25, 1, 0, 0, r);
        domeGrad.addColorStop(0, `rgba(187, 247, 208, ${pulse + 0.16})`);
        domeGrad.addColorStop(1, `rgba(16, 185, 129, ${pulse * 0.4})`);
        ctx.fillStyle = domeGrad;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.94, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = 'rgba(235, 231, 223, 0.28)';
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(-r * 0.92, 0);
        ctx.lineTo(r * 0.92, 0);
        ctx.moveTo(0, -r * 0.92);
        ctx.lineTo(0, r * 0.92);
        ctx.stroke();

        ctx.restore();
    }

    function drawCommsRelay(ctx, cx, cy, sz, timeSec, ghost) {
        const sh = getShadowOffset(6.5);
        ctx.save();
        ctx.translate(cx, cy);
        const r = sz * 0.36;

        if (!ghost) {
            ctx.fillStyle = 'rgba(4, 4, 5, 0.64)';
            ctx.beginPath();
            ctx.arc(sh.x, sh.y, r * 1.02, 0, Math.PI * 2);
            ctx.fill();
        }

        // Octagonal reinforced base plinth
        ctx.fillStyle = ghost ? 'rgba(139, 92, 246, 0.28)' : '#231f3b';
        ctx.strokeStyle = ghost ? '#a78bfa' : '#8b5cf6';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
            const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
            const px = Math.cos(a) * r;
            const py = Math.sin(a) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Parabolic dish & mast
        ctx.strokeStyle = '#ebe7df';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.56, 0, Math.PI * 2);
        ctx.stroke();

        const rot = ghost ? 0 : timeSec * 1.1;
        ctx.save();
        ctx.rotate(rot);
        ctx.strokeStyle = '#c4b5fd';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(-r * 0.55, 0);
        ctx.lineTo(r * 0.55, 0);
        ctx.moveTo(0, -r * 0.55);
        ctx.lineTo(0, r * 0.55);
        ctx.stroke();
        ctx.restore();

        // Central telemetry beacon
        const pulse = ghost ? 0.8 : 0.65 + 0.35 * Math.sin(timeSec * 4.5);
        ctx.fillStyle = `rgba(34, 211, 238, ${pulse.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.24, 0, Math.PI * 2);
        ctx.fill();

        if (!ghost) {
            const wave = (timeSec * 0.85) % 1;
            ctx.strokeStyle = `rgba(167, 139, 250, ${(0.55 * (1 - wave)).toFixed(2)})`;
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.arc(0, 0, r * (0.45 + wave * 0.9), 0, Math.PI * 2);
            ctx.stroke();
        }
        ctx.restore();
    }

    function drawLandingPad(ctx, cx, cy, sz, timeSec, ghost) {
        ctx.save();
        ctx.translate(cx, cy);
        const half = sz * 0.42;

        // Sintered basalt blast apron
        ctx.fillStyle = ghost ? 'rgba(56, 189, 248, 0.22)' : '#1e1d1b';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.4;
        ctx.fillRect(-half, -half, half * 2, half * 2);
        ctx.strokeRect(-half, -half, half * 2, half * 2);

        // Inner hazard perimeter & target ring
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.arc(0, 0, half * 0.66, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        // Bold "H" landing marker
        ctx.strokeStyle = '#f5f2eb';
        ctx.lineWidth = 2.0;
        const h = half * 0.34;
        ctx.beginPath();
        ctx.moveTo(-h, -h);
        ctx.lineTo(-h, h);
        ctx.moveTo(h, -h);
        ctx.lineTo(h, h);
        ctx.moveTo(-h, 0);
        ctx.lineTo(h, 0);
        ctx.stroke();

        // 4 corner guidance strobes
        const blink = ghost ? 0.75 : 0.45 + 0.55 * Math.sin(timeSec * 5.2);
        ctx.fillStyle = `rgba(52, 211, 153, ${blink.toFixed(2)})`;
        const cOff = half - 3.5;
        [
            [-cOff, -cOff],
            [cOff, -cOff],
            [-cOff, cOff],
            [cOff, cOff],
        ].forEach(([bx, by]) => {
            ctx.beginPath();
            ctx.arc(bx, by, 2.2, 0, Math.PI * 2);
            ctx.fill();
        });
        ctx.restore();
    }

    function drawMaintenanceBay(ctx, cx, cy, sz, timeSec, ghost) {
        const sh = getShadowOffset(5.5);
        ctx.save();
        ctx.translate(cx, cy);
        const half = sz * 0.42;

        if (!ghost) {
            ctx.fillStyle = 'rgba(4, 4, 5, 0.62)';
            ctx.fillRect(-half + sh.x, -half + sh.y, half * 2, half * 2);
        }

        // Armored hangar pad with safety-orange trim
        ctx.fillStyle = ghost ? 'rgba(251, 146, 60, 0.22)' : '#1c1917';
        ctx.strokeStyle = '#fb923c';
        ctx.lineWidth = 1.5;
        ctx.fillRect(-half, -half, half * 2, half * 2);
        ctx.strokeRect(-half, -half, half * 2, half * 2);

        // Overhead gantry rails
        ctx.fillStyle = '#44403c';
        ctx.fillRect(-half + 3, -half + 3, half * 2 - 6, 5);
        ctx.fillRect(-half + 3, half - 8, half * 2 - 6, 5);

        // Central service bay floor + wrench emblem
        ctx.fillStyle = '#141312';
        ctx.fillRect(-half * 0.56, -half * 0.42, half * 1.12, half * 0.84);
        ctx.strokeStyle = 'rgba(251, 146, 60, 0.88)';
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(-half * 0.28, half * 0.22);
        ctx.lineTo(half * 0.24, -half * 0.22);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(half * 0.24, -half * 0.22, 3.6, 0.4, Math.PI * 1.75);
        ctx.stroke();

        // Corner service beacons
        const blink = ghost ? 0.8 : 0.45 + 0.55 * Math.sin(timeSec * 4.2);
        ctx.fillStyle = `rgba(251, 146, 60, ${blink.toFixed(2)})`;
        [
            [-half + 3.5, -half + 3.5],
            [half - 3.5, -half + 3.5],
            [-half + 3.5, half - 3.5],
            [half - 3.5, half - 3.5],
        ].forEach(([bx, by]) => {
            ctx.beginPath();
            ctx.arc(bx, by, 2.0, 0, Math.PI * 2);
            ctx.fill();
        });
        ctx.restore();
    }

    function drawLaunchComplex(ctx, cx, cy, sz, timeSec, ghost) {
        const b = GameState.builder;
        const mp = ghost ? { stage: 0, fuelLoaded: 0, launching: false, launched: false } : ensureMarsProgram();
        const sh = getShadowOffset(7.5);
        ctx.save();
        ctx.translate(cx, cy);
        const half = sz * 0.45;

        if (!ghost) {
            ctx.fillStyle = 'rgba(4, 4, 5, 0.68)';
            ctx.fillRect(-half + sh.x, -half + sh.y, half * 2, half * 2);
        }

        // Reinforced blast apron & flame trench
        ctx.fillStyle = ghost ? 'rgba(249, 115, 22, 0.22)' : '#1c1917';
        ctx.strokeStyle = '#f97316';
        ctx.lineWidth = 1.6;
        ctx.fillRect(-half, -half, half * 2, half * 2);
        ctx.strokeRect(-half, -half, half * 2, half * 2);

        // Dark recessed blast deflector trench
        ctx.fillStyle = '#0c0a09';
        ctx.fillRect(-half * 0.72, -half * 0.26, half * 1.44, half * 0.52);

        // Safety chevron corners
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.75)';
        ctx.lineWidth = 1.3;
        ctx.strokeRect(-half + 3.5, -half + 3.5, half * 2 - 7, half * 2 - 7);

        // Red-orange steel umbilical gantry tower (left edge)
        ctx.fillStyle = '#ea580c';
        ctx.fillRect(-half + 4, -half + 4, 5.5, half * 1.6);
        ctx.strokeStyle = '#fed7aa';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(-half + 9.5, -half + 8);
        ctx.lineTo(-2, -half + 8);
        ctx.stroke();

        // Cryo vapor vent shimmer while fueling or fully fueled
        if (!ghost && !mp.launched && !mp.launching && (mp.fuelingActive || mp.fuelLoaded >= MTV_CONFIG.fuelRequired)) {
            const puff = (timeSec * 1.4) % 1;
            ctx.fillStyle = `rgba(186, 230, 253, ${(0.38 * (1 - puff)).toFixed(2)})`;
            ctx.beginPath();
            ctx.arc(4 + puff * 10, -4 - puff * 6, 4 + puff * 8, 0, Math.PI * 2);
            ctx.fill();
        }

        // MTV-01 Rocket Stack (Stage 1 core -> Stage 2 full ship -> Animated Liftoff)
        if (!ghost && !mp.launched && mp.stage >= 1) {
            const liftEase = mp.launching ? Math.pow(mp.launchAnim || 0, 2.35) : 0;
            const liftY = -liftEase * 460;
            const shipScale = 1 + liftEase * 0.55;

            ctx.save();
            ctx.translate(0, liftY);
            ctx.scale(shipScale, shipScale);

            if (mp.launching) {
                const flameR = 16 + Math.sin(timeSec * 52) * 5 + liftEase * 24;
                const flGrad = ctx.createRadialGradient(0, 6, 2, 0, 12, flameR);
                flGrad.addColorStop(0, '#ffffff');
                flGrad.addColorStop(0.35, '#fef08a');
                flGrad.addColorStop(0.7, 'rgba(249, 115, 22, 0.85)');
                flGrad.addColorStop(1, 'rgba(249, 115, 22, 0)');
                ctx.fillStyle = flGrad;
                ctx.beginPath();
                ctx.arc(0, 12, flameR, 0, Math.PI * 2);
                ctx.fill();
            }

            // Stage 1: Orange/silver LH2-LOX booster core
            ctx.fillStyle = '#d97706';
            ctx.strokeStyle = '#fde68a';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(0, 0, half * 0.42, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            // Stage 2: White Mars Hab fairing + twin solar wings + cyan core
            if (mp.stage >= 2) {
                ctx.fillStyle = '#0284c7';
                ctx.fillRect(-half * 0.78, -2.5, half * 1.56, 5);
                ctx.fillStyle = '#f8fafc';
                ctx.strokeStyle = '#38bdf8';
                ctx.lineWidth = 1.4;
                ctx.beginPath();
                ctx.arc(0, 0, half * 0.3, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();

                const coreGlow = 0.65 + 0.35 * Math.sin(timeSec * 6);
                ctx.fillStyle = `rgba(56, 189, 248, ${coreGlow.toFixed(2)})`;
                ctx.beginPath();
                ctx.arc(0, 0, half * 0.13, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.restore();
        }

        ctx.restore();
    }

    function drawRegolithSilo(ctx, cx, cy, sz, timeSec, ghost) {
        const sh = getShadowOffset(8);
        const half = sz * 0.9;
        ctx.save();
        ctx.translate(cx, cy);

        if (!ghost) {
            ctx.fillStyle = 'rgba(4, 4, 5, 0.64)';
            ctx.fillRect(-half + sh.x, -half + sh.y, half * 2, half * 2);
        }

        // Reinforced 2x2 concrete/basalt plinth
        ctx.fillStyle = ghost ? 'rgba(245, 158, 11, 0.18)' : '#25221e';
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 1.6;
        ctx.fillRect(-half, -half, half * 2, half * 2);
        ctx.strokeRect(-half, -half, half * 2, half * 2);

        // Twin cylindrical bulk hoppers + central conveyor bridge
        const drumR = sz * 0.36;
        const fillPct = ghost
            ? 0.65
            : Math.min(1, (GameState.builder.resources.regolith || 0) / Math.max(1, GameState.builder.resources.regolithCap || 250));
        [
            [-sz * 0.42, -sz * 0.4],
            [sz * 0.42, -sz * 0.4],
            [-sz * 0.42, sz * 0.4],
            [sz * 0.42, sz * 0.4],
        ].forEach(([dx, dy]) => {
            ctx.fillStyle = '#3f3a34';
            ctx.strokeStyle = '#a8a296';
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.arc(dx, dy, drumR, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = fillPct > 0.92 ? '#fbbf24' : '#b45309';
            ctx.beginPath();
            ctx.arc(dx, dy, drumR * (0.32 + fillPct * 0.45), 0, Math.PI * 2);
            ctx.fill();
        });

        // Cross gantry & hopper status beacon
        ctx.strokeStyle = '#78716c';
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(-sz * 0.42, 0);
        ctx.lineTo(sz * 0.42, 0);
        ctx.moveTo(0, -sz * 0.4);
        ctx.lineTo(0, sz * 0.4);
        ctx.stroke();

        const blink = ghost ? 0.7 : 0.55 + 0.45 * Math.sin(timeSec * 3.5);
        ctx.fillStyle = `rgba(251, 191, 36, ${blink.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(0, 0, 4.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
    }

    function drawWaterTank(ctx, cx, cy, sz, timeSec, ghost) {
        const sh = getShadowOffset(8);
        const half = sz * 0.9;
        ctx.save();
        ctx.translate(cx, cy);

        if (!ghost) {
            ctx.fillStyle = 'rgba(4, 4, 5, 0.64)';
            ctx.fillRect(-half + sh.x, -half + sh.y, half * 2, half * 2);
        }

        ctx.fillStyle = ghost ? 'rgba(56, 189, 248, 0.18)' : '#17222c';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.6;
        ctx.fillRect(-half, -half, half * 2, half * 2);
        ctx.strokeRect(-half, -half, half * 2, half * 2);

        // Large central heated spherical water cistern
        const r = sz * 0.66;
        const grad = ctx.createRadialGradient(-r * 0.25, -r * 0.25, 3, 0, 0, r);
        grad.addColorStop(0, '#bae6fd');
        grad.addColorStop(0.55, '#0284c7');
        grad.addColorStop(1, '#0c4a6e');
        ctx.fillStyle = grad;
        ctx.strokeStyle = '#7dd3fc';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Thermal jacket ribs & ice-melter coil glow
        ctx.strokeStyle = 'rgba(235, 231, 223, 0.45)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(-r, 0);
        ctx.lineTo(r, 0);
        ctx.moveTo(0, -r);
        ctx.lineTo(0, r);
        ctx.stroke();

        const pulse = ghost ? 0.6 : 0.55 + 0.45 * Math.sin(timeSec * 4.0);
        ctx.strokeStyle = `rgba(251, 191, 36, ${pulse.toFixed(2)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.42, 0, Math.PI * 2);
        ctx.stroke();

        ctx.restore();
    }

    function drawO2Tank(ctx, cx, cy, sz, timeSec, ghost) {
        const sh = getShadowOffset(8);
        const half = sz * 0.9;
        ctx.save();
        ctx.translate(cx, cy);

        if (!ghost) {
            ctx.fillStyle = 'rgba(4, 4, 5, 0.64)';
            ctx.fillRect(-half + sh.x, -half + sh.y, half * 2, half * 2);
        }

        ctx.fillStyle = ghost ? 'rgba(34, 211, 238, 0.18)' : '#162026';
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 1.6;
        ctx.fillRect(-half, -half, half * 2, half * 2);
        ctx.strokeRect(-half, -half, half * 2, half * 2);

        // Twin pressurized O2 & LH2/LOX cryo cylinders
        const cylW = sz * 1.46;
        const cylH = sz * 0.54;
        [-sz * 0.4, sz * 0.4].forEach((oy, idx) => {
            ctx.fillStyle = idx === 0 ? '#e2e8f0' : '#cbd5e1';
            ctx.strokeStyle = idx === 0 ? '#34d399' : '#38bdf8';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.roundRect(-cylW * 0.5, oy - cylH * 0.5, cylW, cylH, cylH * 0.46);
            ctx.fill();
            ctx.stroke();

            // Pressure band stripes
            ctx.fillStyle = idx === 0 ? '#10b981' : '#0284c7';
            ctx.fillRect(-cylW * 0.25, oy - cylH * 0.46, 7, cylH * 0.92);
            ctx.fillRect(cylW * 0.2, oy - cylH * 0.46, 7, cylH * 0.92);
        });

        // Cryo manifold pipe linking both cylinders
        const pulse = ghost ? 0.6 : 0.6 + 0.4 * Math.sin(timeSec * 4.8);
        ctx.strokeStyle = `rgba(34, 211, 238, ${pulse.toFixed(2)})`;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(0, -sz * 0.4);
        ctx.lineTo(0, sz * 0.4);
        ctx.stroke();

        ctx.restore();
    }

    function drawAgHangar(ctx, cx, cy, sz, timeSec, ghost) {
        const active = !ghost && !GameState.builder.resources.brownout;
        const sh = getShadowOffset(9);
        const halfW = sz * 1.42;
        const halfH = sz * 0.9;
        ctx.save();
        ctx.translate(cx, cy);

        if (!ghost) {
            ctx.fillStyle = 'rgba(4, 4, 5, 0.66)';
            ctx.fillRect(-halfW + sh.x, -halfH + sh.y, halfW * 2, halfH * 2);
        }

        // Reinforced 3x2 agricultural hull frame
        ctx.fillStyle = ghost ? 'rgba(74, 222, 128, 0.18)' : '#13241b';
        ctx.strokeStyle = active ? '#4ade80' : '#78716c';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.roundRect(-halfW, -halfH, halfW * 2, halfH * 2, 12);
        ctx.fill();
        ctx.stroke();

        // 3 illuminated vertical-farm aeroponic bays
        const bayW = sz * 0.78;
        const bayH = sz * 1.44;
        [-sz * 0.92, 0, sz * 0.92].forEach((bx) => {
            ctx.fillStyle = active ? '#15803d' : '#27272a';
            ctx.fillRect(bx - bayW * 0.5, -bayH * 0.5, bayW, bayH);
            ctx.fillStyle = active ? '#22c55e' : '#3f3f46';
            for (let r = 0; r < 4; r++) {
                const ry = -bayH * 0.42 + r * (bayH * 0.24);
                ctx.fillRect(bx - bayW * 0.4, ry, bayW * 0.8, bayH * 0.13);
            }
        });

        // Glass arched rib glazing + grow-light shimmer
        const glow = active ? 0.14 + 0.08 * Math.sin(timeSec * 3.2) : 0.03;
        ctx.fillStyle = `rgba(187, 247, 208, ${glow.toFixed(2)})`;
        ctx.beginPath();
        ctx.roundRect(-halfW + 4, -halfH + 4, halfW * 2 - 8, halfH * 2 - 8, 9);
        ctx.fill();

        ctx.strokeStyle = 'rgba(235, 231, 223, 0.42)';
        ctx.lineWidth = 1.4;
        [-sz * 0.46, sz * 0.46].forEach((rx) => {
            ctx.beginPath();
            ctx.moveTo(rx, -halfH);
            ctx.lineTo(rx, halfH);
            ctx.stroke();
        });

        ctx.restore();
    }

    function drawRoverGarage(ctx, cx, cy, sz, timeSec, ghost) {
        const sh = getShadowOffset(8);
        const half = sz * 0.92;
        ctx.save();
        ctx.translate(cx, cy);

        if (!ghost) {
            ctx.fillStyle = 'rgba(4, 4, 5, 0.65)';
            ctx.fillRect(-half + sh.x, -half + sh.y, half * 2, half * 2);
        }

        // Reinforced 2x2 bay apron
        ctx.fillStyle = ghost ? 'rgba(251, 191, 36, 0.18)' : '#201e1c';
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 1.6;
        ctx.fillRect(-half, -half, half * 2, half * 2);
        ctx.strokeRect(-half, -half, half * 2, half * 2);

        // 3 numbered rover parking bays
        const bayW = sz * 0.72;
        const bayH = sz * 0.7;
        const bays = [
            [-sz * 0.44, -sz * 0.44],
            [sz * 0.44, -sz * 0.44],
            [-sz * 0.44, sz * 0.44],
        ];
        bays.forEach(([bx, by]) => {
            ctx.fillStyle = '#141312';
            ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
            ctx.lineWidth = 1.1;
            ctx.fillRect(bx - bayW * 0.5, by - bayH * 0.5, bayW, bayH);
            ctx.strokeRect(bx - bayW * 0.5, by - bayH * 0.5, bayW, bayH);
        });

        // Bottom-right dispatch control booth & beacon
        ctx.fillStyle = '#383530';
        ctx.strokeStyle = '#a8a296';
        ctx.lineWidth = 1.2;
        ctx.fillRect(sz * 0.08, sz * 0.1, sz * 0.7, sz * 0.66);
        ctx.strokeRect(sz * 0.08, sz * 0.1, sz * 0.7, sz * 0.66);

        const blink = ghost ? 0.7 : 0.5 + 0.5 * Math.sin(timeSec * 4.2);
        ctx.fillStyle = `rgba(52, 211, 153, ${blink.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(sz * 0.43, sz * 0.43, 3.8, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
    }

    function drawStructureByType(ctx, type, cx, cy, sz, timeSec, ghost) {
        if (type === 'lander') drawLanderHub(ctx, cx, cy, sz, timeSec);
        else if (type === 'pod') drawSupplyPodPad(ctx, cx, cy, sz, timeSec);
        else if (type === 'mining-bot' || type === 'comms-dish') {
            drawLandmarkBot(ctx, type, cx, cy, sz, timeSec);
        } else if (type === 'habitat') drawHabitat(ctx, cx, cy, sz, timeSec, ghost);
        else if (type === 'solar') drawSolarArray(ctx, cx, cy, sz, ghost);
        else if (type === 'battery') drawBatteryBank(ctx, cx, cy, sz, ghost);
        else if (type === 'silo') drawRegolithSilo(ctx, cx, cy, sz, timeSec, ghost);
        else if (type === 'water_tank') drawWaterTank(ctx, cx, cy, sz, timeSec, ghost);
        else if (type === 'o2_tank') drawO2Tank(ctx, cx, cy, sz, timeSec, ghost);
        else if (type === 'ag_hangar') drawAgHangar(ctx, cx, cy, sz, timeSec, ghost);
        else if (type === 'rover_garage') drawRoverGarage(ctx, cx, cy, sz, timeSec, ghost);
        else if (type === 'substation') {
            const r = sz * 0.31;
            ctx.fillStyle = '#141923';
            ctx.strokeStyle = '#34d399';
            ctx.lineWidth = 1.8;
            ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
            ctx.strokeRect(cx - r, cy - r, r * 2, r * 2);

            // Copper transformer coils
            ctx.fillStyle = '#f59e0b';
            ctx.fillRect(cx - r * 0.65, cy - r * 0.45, r * 0.42, r * 0.9);
            ctx.fillRect(cx + r * 0.23, cy - r * 0.45, r * 0.42, r * 0.9);

            // Central high-voltage repeater node
            const pulse = ghost ? 0.6 : 0.65 + 0.35 * Math.sin((timeSec || 0) * 4.5);
            ctx.fillStyle = `rgba(52, 211, 153, ${pulse.toFixed(2)})`;
            ctx.beginPath();
            ctx.arc(cx, cy, r * 0.28, 0, Math.PI * 2);
            ctx.fill();
        } else if (type === 'sinterer') drawSinterer(ctx, cx, cy, sz, timeSec, ghost);
        else if (type === 'scrubber') drawO2Scrubber(ctx, cx, cy, sz, timeSec, ghost);
        else if (type === 'hydroponics') drawHydroponicDome(ctx, cx, cy, sz, timeSec, ghost);
        else if (type === 'comms_relay') drawCommsRelay(ctx, cx, cy, sz, timeSec, ghost);
        else if (type === 'landing_pad') drawLandingPad(ctx, cx, cy, sz, timeSec, ghost);
        else if (type === 'maintenance_bay') drawMaintenanceBay(ctx, cx, cy, sz, timeSec, ghost);
        else if (type === 'launch_complex') drawLaunchComplex(ctx, cx, cy, sz, timeSec, ghost);
        else if (type === 'rover_garage') drawRoverGarage(ctx, cx, cy, sz, timeSec, ghost);
    }

    const NATIVE_TWO_TILE_ART = new Set(['silo', 'water_tank', 'o2_tank', 'rover_garage']);

    function drawStructureForFootprint(ctx, type, cx, cy, w, h, timeSec, ghost) {
        // These renderers already draw their artwork in multi-tile native units.
        const nativeW = type === 'ag_hangar' ? 3 :
            NATIVE_TWO_TILE_ART.has(type) ? 2 : 1;
        const nativeH = nativeW > 1 ? 2 : 1;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(w / nativeW, h / nativeH);
        drawStructureByType(ctx, type, 0, 0, TILE_SIZE, timeSec, ghost);
        ctx.restore();
    }

    function drawFogOfWar(ctx, minC, maxC, minR, maxR, timeSec) {
        const b = GameState.builder;
        if (!b.revealed) return;
        ensureFogPattern();

        ctx.save();
        ctx.fillStyle = fogPattern || 'rgba(6, 10, 17, 0.89)';

        // 1. Stylized orbital-scan fog mask on visible unrevealed tiles
        for (let r = minR; r <= maxR; r++) {
            for (let c = minC; c <= maxC; c++) {
                if (b.revealed[r * b.cols + c] === 1) continue;
                const tx = c * TILE_SIZE;
                const ty = r * TILE_SIZE;
                ctx.fillRect(tx, ty, TILE_SIZE, TILE_SIZE);

                // Subtle orbital scan crosshair tick at center of unrevealed tiles
                ctx.strokeStyle = 'rgba(100, 116, 139, 0.16)';
                ctx.lineWidth = 1;
                const cx = tx + TILE_SIZE * 0.5;
                const cy = ty + TILE_SIZE * 0.5;
                ctx.beginPath();
                ctx.moveTo(cx - 4, cy);
                ctx.lineTo(cx + 4, cy);
                ctx.moveTo(cx, cy - 4);
                ctx.lineTo(cx, cy + 4);
                ctx.stroke();
            }
        }

        // 2. Crisp glowing cyan-slate orbital frontier edges bordering revealed tiles
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.42)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let r = minR; r <= maxR; r++) {
            for (let c = minC; c <= maxC; c++) {
                if (b.revealed[r * b.cols + c] === 1) continue;
                const tx = c * TILE_SIZE;
                const ty = r * TILE_SIZE;
                if (r > 0 && b.revealed[(r - 1) * b.cols + c] === 1) {
                    ctx.moveTo(tx, ty + 0.5);
                    ctx.lineTo(tx + TILE_SIZE, ty + 0.5);
                }
                if (r < b.rows - 1 && b.revealed[(r + 1) * b.cols + c] === 1) {
                    ctx.moveTo(tx, ty + TILE_SIZE - 0.5);
                    ctx.lineTo(tx + TILE_SIZE, ty + TILE_SIZE - 0.5);
                }
                if (c > 0 && b.revealed[r * b.cols + (c - 1)] === 1) {
                    ctx.moveTo(tx + 0.5, ty);
                    ctx.lineTo(tx + 0.5, ty + TILE_SIZE);
                }
                if (c < b.cols - 1 && b.revealed[r * b.cols + (c + 1)] === 1) {
                    ctx.moveTo(tx + TILE_SIZE - 0.5, ty);
                    ctx.lineTo(tx + TILE_SIZE - 0.5, ty + TILE_SIZE);
                }
            }
        }
        ctx.stroke();

        // 3. Subtle orbital radar sweep line gliding across the grid
        const totalH = b.rows * TILE_SIZE;
        const totalW = b.cols * TILE_SIZE;
        const scanY = ((timeSec * 68) % (totalH + 120)) - 60;
        const scanGrad = ctx.createLinearGradient(0, scanY - 26, 0, scanY + 6);
        scanGrad.addColorStop(0, 'rgba(34, 211, 238, 0)');
        scanGrad.addColorStop(0.85, 'rgba(34, 211, 238, 0.06)');
        scanGrad.addColorStop(1, 'rgba(34, 211, 238, 0.16)');
        ctx.fillStyle = scanGrad;
        ctx.fillRect(0, Math.max(0, scanY - 26), totalW, 32);

        ctx.restore();
    }

    function drawPerimeterLockOverlay(ctx, scale) {
        const b = GameState.builder;
        const tier = clampPerimeterTier(b.activeTier || 1);
        const bounds = getActiveBounds(tier);
        const totalW = b.cols * TILE_SIZE;
        const totalH = b.rows * TILE_SIZE;
        const ax = bounds.min * TILE_SIZE;
        const ay = bounds.min * TILE_SIZE;
        const aw = bounds.size * TILE_SIZE;
        const ah = bounds.size * TILE_SIZE;

        ctx.save();

        // Dim locked outer tiles with 4 clean rectangles around the active square
        if (tier < MAX_PERIMETER_TIER) {
            ctx.fillStyle = 'rgba(4, 7, 13, 0.76)';
            ctx.fillRect(0, 0, totalW, ay); // Top strip
            ctx.fillRect(0, ay + ah, totalW, totalH - (ay + ah)); // Bottom strip
            ctx.fillRect(0, ay, ax, ah); // Left strip
            ctx.fillRect(ax + aw, ay, totalW - (ax + aw), ah); // Right strip

            // Hazard border around the active perimeter
            const lw = Math.max(1.5, 2.2 / Math.max(0.5, scale));
            ctx.strokeStyle = 'rgba(15, 23, 42, 0.95)';
            ctx.lineWidth = lw + 1.5;
            ctx.strokeRect(ax, ay, aw, ah);

            ctx.strokeStyle = 'rgba(245, 158, 11, 0.82)';
            ctx.lineWidth = lw;
            ctx.setLineDash([12, 8]);
            ctx.strokeRect(ax, ay, aw, ah);
            ctx.setLineDash([]);

            // Top & bottom clearance banner right outside the active fence
            const nextTier = tier + 1;
            const nextSize = 10 + nextTier * 10;
            const label = `PERIMETER LOCKED — TIER ${nextTier} TELEMETRY CLEARANCE (${nextSize}×${nextSize})`;
            ctx.font = '700 11px "IBM Plex Mono", monospace';
            const textW = ctx.measureText(label).width + 20;
            const cx = ax + aw * 0.5;

            const drawTag = (ty) => {
                ctx.fillStyle = 'rgba(9, 13, 21, 0.9)';
                ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)';
                ctx.lineWidth = 1;
                ctx.fillRect(cx - textW * 0.5, ty - 11, textW, 22);
                ctx.strokeRect(cx - textW * 0.5, ty - 11, textW, 22);
                ctx.fillStyle = '#fbbf24';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(label, cx, ty);
            };
            drawTag(ay - 22);
            drawTag(ay + ah + 22);
        } else {
            // Tier 5 full 60x60 unlocked cyan outer frame
            ctx.strokeStyle = 'rgba(34, 211, 238, 0.42)';
            ctx.lineWidth = 1.8 / Math.max(0.5, scale);
            ctx.strokeRect(0.5, 0.5, totalW, totalH);
        }

        ctx.restore();
    }

    function render(ctx, width, height, dpr, timeSec) {
        const b = GameState.builder;
        if (!b.initialized) return;

        if (!terrainCanvas) computeView(width, height, dpr);

        // Space void backdrop outside the terrain apron
        ctx.fillStyle = '#050608';
        ctx.fillRect(0, 0, width, height);

        const scale = getEffectiveZoom();
        const vc = getViewportCenter();
        const hub = getLanderCenter();
        const camX = hub.x + b.camera.panX;
        const camY = hub.y + b.camera.panY;
        const shakeMagnitude = b.shakeTime > 0 ? (b.shakeTime / 0.34) * 5.5 : 0;
        const shakeX = shakeMagnitude ? (Math.random() - 0.5) * shakeMagnitude * 2 : 0;
        const shakeY = shakeMagnitude ? (Math.random() - 0.5) * shakeMagnitude * 2 : 0;
        let glGroundDrawn = false;

        // Compute visible tile bounds for fast 60fps culling on grid
        const worldLeft = camX - vc.x / scale;
        const worldRight = camX + (width - vc.x) / scale;
        const worldTop = camY - vc.y / scale;
        const worldBottom = camY + (height - vc.y) / scale;
        const minC = Math.max(0, Math.floor(worldLeft / TILE_SIZE) - 1);
        const maxC = Math.min(b.cols - 1, Math.ceil(worldRight / TILE_SIZE) + 1);
        const minR = Math.max(0, Math.floor(worldTop / TILE_SIZE) - 1);
        const maxR = Math.min(b.rows - 1, Math.ceil(worldBottom / TILE_SIZE) + 1);

        if (lightingMode !== REGOLITH_LIGHT_MODES.FLAT) {
            const gl = ensureRegolithGL();
            if (ensureRegolithBaked(gl)) {
                const site = getLightingSite();
                glGroundDrawn = gl.draw(ctx, {
                    width,
                    height,
                    dpr,
                    viewCenterX: vc.x + shakeX * scale,
                    viewCenterY: vc.y + shakeY * scale,
                    scale,
                    cameraX: camX,
                    cameraY: camY,
                    worldPadX: TERRAIN_PAD,
                    worldPadY: TERRAIN_PAD,
                    worldWidth: b.cols * TILE_SIZE + TERRAIN_PAD * 2,
                    worldHeight: b.rows * TILE_SIZE + TERRAIN_PAD * 2,
                    sun: getSunDirection({
                        site,
                        solarHours: b.solarHours,
                        mode: lightingMode,
                    }),
                    ambient: getSunAmbient({
                        site,
                        solarHours: b.solarHours,
                        mode: lightingMode,
                    }),
                    lights: collectLocalLights(worldLeft, worldRight, worldTop, worldBottom),
                }) === true;
            }
        }

        ctx.save();
        ctx.translate(vc.x, vc.y);
        ctx.scale(scale, scale);
        ctx.translate(-camX, -camY);

        if (shakeMagnitude) ctx.translate(shakeX, shakeY);

        // 1. WebGL ground underlay or existing Canvas 2D terrain fallback
        if (!glGroundDrawn) {
            ctx.drawImage(terrainCanvas, -TERRAIN_PAD, -TERRAIN_PAD);
        } else {
            ctx.save();
            for (const crater of b.craters || []) {
                if (crater.graded) continue;
                const x = crater.cx * TILE_SIZE;
                const y = crater.cy * TILE_SIZE;
                const rim = (crater.radius + (crater.rimBuffer ?? 0.65)) * TILE_SIZE;
                ctx.strokeStyle = 'rgba(245, 158, 11, 0.2)';
                ctx.lineWidth = 1.1;
                ctx.setLineDash([6, 6]);
                ctx.beginPath();
                ctx.arc(x, y, rim, 0, Math.PI * 2);
                ctx.stroke();
                ctx.setLineDash([]);
                if (crater.name) {
                    ctx.font = crater.isPrimary
                        ? '600 10px "IBM Plex Mono", monospace'
                        : '500 9px "IBM Plex Mono", monospace';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillStyle = crater.isPrimary
                        ? 'rgba(226, 232, 240, 0.72)'
                        : 'rgba(148, 198, 214, 0.52)';
                    ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
                    ctx.shadowBlur = 4;
                    ctx.fillText(crater.name.toUpperCase(), x, y);
                }
            }
            ctx.restore();
        }

        // 2. Tactical grid overlay
        const totalW = TILE_SIZE * b.cols;
        const totalH = TILE_SIZE * b.rows;
        ctx.strokeStyle = 'rgba(203, 213, 225, 0.1)';
        ctx.lineWidth = 1 / Math.max(0.65, scale);
        ctx.beginPath();
        for (let c = minC; c <= maxC + 1; c++) {
            const x = c * TILE_SIZE + 0.5;
            ctx.moveTo(x, minR * TILE_SIZE);
            ctx.lineTo(x, (maxR + 1) * TILE_SIZE);
        }
        for (let r = minR; r <= maxR + 1; r++) {
            const y = r * TILE_SIZE + 0.5;
            ctx.moveTo(minC * TILE_SIZE, y);
            ctx.lineTo((maxC + 1) * TILE_SIZE, y);
        }
        ctx.stroke();

        // Active perimeter bounds & coordinate axis labels
        const activeBounds = getActiveBounds(b.activeTier || 1);
        const ax = activeBounds.min * TILE_SIZE;
        const ay = activeBounds.min * TILE_SIZE;
        const aw = activeBounds.size * TILE_SIZE;
        const ah = activeBounds.size * TILE_SIZE;

        ctx.strokeStyle = 'rgba(34, 211, 238, 0.36)';
        ctx.lineWidth = 1.6 / Math.max(0.65, scale);
        ctx.strokeRect(ax + 0.5, ay + 0.5, aw, ah);

        ctx.font = '600 10px "IBM Plex Mono", monospace';
        ctx.fillStyle = 'rgba(168, 162, 150, 0.68)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        for (let c = activeBounds.min; c <= activeBounds.max; c++) {
            ctx.fillText(colLabel(c), (c + 0.5) * TILE_SIZE, ay - 5);
        }
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let r = activeBounds.min; r <= activeBounds.max; r++) {
            ctx.fillText(String(r + 1).padStart(2, '0'), ax - 7, (r + 0.5) * TILE_SIZE);
        }

        // 2A. Prepped sintered landing aprons & active grading jobs
        drawPreppedSites(ctx, minC, maxC, minR, maxR, timeSec);

        // 2B. Sintered Roads (2.5x bot movement speed surface)
        drawSinteredRoads(ctx, minC, maxC, minR, maxR);

        if (b.selectedTool === 'road' && b.roadAnchor) {
            const ax = b.roadAnchor.col * TILE_SIZE;
            const ay = b.roadAnchor.row * TILE_SIZE;
            ctx.save();
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 2.5;
            ctx.strokeRect(ax + 3, ay + 3, TILE_SIZE - 6, TILE_SIZE - 6);
            ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
            ctx.fillRect(ax + 3, ay + 3, TILE_SIZE - 6, TILE_SIZE - 6);
            ctx.restore();
        }

        // 3. Revealed resource anomalies (Ice Pockets, Rich Regolith Veins, Precursor Wreckage)
        b.anomalies.forEach((anom) => {
            if (!anom.discovered) return;
            const x = anom.type === 'wreckage' ? anom.col + 0.5 : anom.vx;
            const y = anom.type === 'wreckage' ? anom.row + 0.5 : anom.vy;
            if (x < minC || x > maxC + 1 || y < minR || y > maxR + 1) return;
            drawAnomaly(ctx, anom, timeSec);
        });

        // 4. Power bus conduits
        drawConduits(ctx);

        // 5. Structures & Landmarks
        b.structures.forEach((s) => {
            const { w: fw, h: fh } = getFootprintSize(s, BUILD_CATALOG);
            if (
                s.col + fw - 1 < minC - 1 ||
                s.col > maxC + 1 ||
                s.row + fh - 1 < minR - 1 ||
                s.row > maxR + 1
            ) {
                return;
            }
            const pos = getFootprintCenterPx(s.col, s.row, fw, fh, TILE_SIZE);
            const tx = s.col * TILE_SIZE;
            const ty = s.row * TILE_SIZE;
            const isSelected = b.selectedStructureId && s.id === b.selectedStructureId;
            const wearable = isWearableStruct(s);
            const cond = wearable ? getStructCondition(s) : 100;

            if (isSelected) {
                ctx.save();
                ctx.strokeStyle = s.type === 'comms_relay' ? '#c4b5fd' : '#22d3ee';
                ctx.fillStyle =
                    s.type === 'comms_relay'
                        ? 'rgba(139, 92, 246, 0.16)'
                        : 'rgba(34, 211, 238, 0.14)';
                ctx.lineWidth = 2;
                ctx.fillRect(tx + 1.5, ty + 1.5, fw * TILE_SIZE - 3, fh * TILE_SIZE - 3);
                ctx.strokeRect(tx + 1.5, ty + 1.5, fw * TILE_SIZE - 3, fh * TILE_SIZE - 3);
                ctx.restore();
            }

            if (
                s.id === 'lm-pod' &&
                b.structures.some((o) => o.type === 'landing_pad' && o.col === s.col && o.row === s.row)
            ) {
                return;
            }
            ctx.save();
            if (s.surgeDamaged || s.understaffed || s.lowVoltage) ctx.globalAlpha = 0.62;
            drawStructureForFootprint(ctx, s.type, pos.x, pos.y, fw, fh, timeSec, false);
            if (['habitat', 'landing_pad', 'lander', 'solar', 'comms_relay'].includes(s.type)) {
                const shadow = getShadowOffset(1);
                ctx.save();
                ctx.globalAlpha = s.type === 'landing_pad' ? 0.10 : 0.16;
                ctx.strokeStyle = s.type === 'solar' ? 'rgba(56, 189, 248, 0.72)' : 'rgba(224, 231, 238, 0.62)';
                ctx.lineWidth = 1.2 / Math.max(0.65, scale);
                ctx.beginPath();
                ctx.moveTo(pos.x - fw * 18 - shadow.x * 2, pos.y - fh * 18 - shadow.y * 2);
                ctx.lineTo(pos.x + fw * 18 - shadow.x * 2, pos.y - fh * 18 - shadow.y * 2);
                ctx.stroke();
                ctx.restore();
            }
            ctx.restore();

            if (wearable && cond < 85) {
                const bw = TILE_SIZE - 14;
                const bh = 3.5;
                const bx = pos.x - bw * 0.5;
                const by = ty + 4;
                ctx.fillStyle = 'rgba(8, 8, 9, 0.86)';
                ctx.fillRect(bx - 1, by - 1, bw + 2, bh + 2);
                ctx.fillStyle = cond < 35 ? '#f43f5e' : cond < 50 ? '#f59e0b' : '#10b981';
                ctx.fillRect(bx, by, bw * Math.max(0.03, cond / 100), bh);
            }

            if (needsPhysicalHaulage(s)) {
                const fillRatio = getHopperFillRatio(s);
                const barH = fh * TILE_SIZE - 14;
                const barW = 4.5;
                const bx = tx + fw * TILE_SIZE - 7.5;
                const by = ty + 7;
                ctx.fillStyle = 'rgba(8, 8, 9, 0.88)';
                ctx.fillRect(bx - 1, by - 1, barW + 2, barH + 2);
                if (fillRatio > 0.01) {
                    const fhPx = Math.max(2, barH * fillRatio);
                    ctx.fillStyle = s.hopperFull
                        ? '#f43f5e'
                        : fillRatio > 0.7
                            ? '#fbbf24'
                            : '#38bdf8';
                    ctx.fillRect(bx, by + barH - fhPx, barW, fhPx);
                }
            }

            if (s.surgeDamaged) {
                drawSurgeWrenchBadge(
                    ctx,
                    pos.x,
                    pos.y,
                    timeSec,
                    s.repairing ? s.repairProgress || 0 : -1,
                    s.repairing
                        ? 'FIX'
                        : s.hazardDamageSource === 'MICROMETEORITE'
                            ? 'IMPACT'
                            : 'SURGE'
                );
                return;
            }

            ctx.font = '600 8px "IBM Plex Mono", monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'top';
            if (s.understaffed) {
                ctx.fillStyle = '#fbbf24';
                ctx.fillText('NEED CREW', pos.x, pos.y + TILE_SIZE * 0.39);
            } else if (s.lowVoltage) {
                ctx.fillStyle = '#fb7185';
                const lvTag =
                    s.type === 'substation'
                        ? 'NEED ≤9 HOP'
                        : s.powerReason && s.powerReason.includes('FLARE')
                            ? 'FLARE TRIP'
                            : s.powerReason && s.powerReason.includes('NO POWER BUS')
                                ? 'NO POWER BUS'
                                : 'LOW VOLTAGE';
                ctx.fillText(lvTag, pos.x, pos.y + TILE_SIZE * 0.39);
            } else if (s.type === 'substation') {
                ctx.fillStyle = '#34d399';
                ctx.fillText('REPEATER ON', pos.x, pos.y + TILE_SIZE * 0.39);
            } else if (needsPhysicalHaulage(s) && s.hopperFull) {
                const hasCR = Boolean(b.cargoRover && b.cargoRover.unlocked);
                const haulableTotal = getHaulableHopperTotal(s, b.resources);
                ctx.fillStyle = '#fb7185';
                ctx.fillText(
                    haulableTotal < 1
                        ? 'STORAGE FULL'
                        : !s.connectedToHub
                        ? 'NO ROAD LINK'
                        : !hasCR
                            ? 'NEED CRG-01'
                            : 'HOPPER FULL',
                    pos.x,
                    pos.y + fh * TILE_SIZE * 0.39
                );
            } else if (needsPhysicalHaulage(s) && !s.connectedToHub) {
                ctx.fillStyle = '#fbbf24';
                ctx.fillText('LINK ROAD', pos.x, pos.y + fh * TILE_SIZE * 0.39);
            } else if (wearable && cond < 50) {
                ctx.fillStyle = cond < 30 ? '#fb7185' : '#fbbf24';
                ctx.fillText(`WORN ${Math.round(cond)}%`, pos.x, pos.y + TILE_SIZE * 0.39);
            } else if (s.type === 'lander') {
                ctx.fillStyle = 'rgba(251, 191, 36, 0.88)';
                ctx.fillText('LANDER HUB', pos.x, pos.y + fh * TILE_SIZE * 0.4);
            } else if (s.type === 'pod') {
                const inTransit = b.resupply.state === 'IN_TRANSIT';
                if (inTransit) {
                    ctx.fillStyle = 'rgba(245, 158, 11, 0.92)';
                    ctx.fillText('POD INBOUND', pos.x, pos.y + TILE_SIZE * 0.4);
                }
            } else if (s.type === 'comms_relay') {
                const expanded = Boolean((b.milestones && b.milestones.gridExpanded) || (b.activeTier || 1) >= 2);
                ctx.fillStyle = expanded ? '#c4b5fd' : '#38bdf8';
                ctx.fillText(expanded ? 'RELAY 30×30' : 'EXPAND 30×30', pos.x, pos.y + TILE_SIZE * 0.39);
            } else if (s.type === 'landing_pad') {
                const padOnline = !b.resources.brownout && !s.surgeDamaged && !s.understaffed;
                ctx.fillStyle = padOnline ? '#34d399' : '#f59e0b';
                ctx.fillText(padOnline ? 'LANDING PAD' : 'PAD OFFLINE', pos.x, pos.y + TILE_SIZE * 0.39);
            } else if (s.type === 'maintenance_bay') {
                const bayOnline = !b.resources.brownout && !s.surgeDamaged && !s.understaffed;
                const safeModeOn = Boolean(b.solarFlare && b.solarFlare.safeModeEnabled);
                ctx.fillStyle = !bayOnline ? '#f59e0b' : safeModeOn ? '#fbbf24' : '#fb923c';
                ctx.fillText(
                    !bayOnline ? 'BAY OFFLINE' : safeModeOn ? 'SHELTERED' : 'MAINT BAY',
                    pos.x,
                    pos.y + TILE_SIZE * 0.39
                );
            } else if (s.type === 'launch_complex') {
                const mp = ensureMarsProgram();
                const roadOk = isCrawlerwayConnected();
                ctx.fillStyle = mp.launched
                    ? '#34d399'
                    : mp.launching
                        ? '#fde047'
                        : !roadOk
                            ? '#fb7185'
                            : '#fb923c';
                const lbl = mp.launched
                    ? 'MTV-01 LAUNCHED'
                    : mp.launching
                        ? 'LIFTOFF!'
                        : !roadOk
                            ? 'NEED ROAD LINK'
                            : mp.stage === 0
                                ? 'MTV-01 STG 0/2'
                                : mp.stage === 1
                                    ? 'MTV-01 STG 1/2'
                                    : mp.fuelLoaded >= MTV_CONFIG.fuelRequired
                                        ? 'READY TO LAUNCH'
                                        : `FUEL ${Math.round((mp.fuelLoaded / MTV_CONFIG.fuelRequired) * 100)}%`;
                ctx.fillText(lbl, pos.x, pos.y + TILE_SIZE * 0.42);
            } else if (
                s.type === 'sinterer' &&
                hasRevealedAnomalyNear(s.col, s.row, 'vein', fw, fh)
            ) {
                ctx.fillStyle = '#fbbf24';
                ctx.fillText('2× VEIN', pos.x, pos.y + TILE_SIZE * 0.39);
            } else if (
                (s.type === 'scrubber' || s.type === 'hydroponics' || s.type === 'ag_hangar') &&
                hasRevealedAnomalyNear(s.col, s.row, 'ice', fw, fh)
            ) {
                ctx.fillStyle = '#38bdf8';
                ctx.fillText('+ICE', pos.x, pos.y + TILE_SIZE * 0.39);
            }
        });

        // Highlight selected empty tile when Tile Inspector is open
        if (b.selectedTile && !b.selectedStructureId) {
            const stx = b.selectedTile.col * TILE_SIZE;
            const sty = b.selectedTile.row * TILE_SIZE;
            ctx.save();
            ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 2;
            ctx.fillRect(stx + 1.5, sty + 1.5, TILE_SIZE - 3, TILE_SIZE - 3);
            ctx.strokeRect(stx + 1.5, sty + 1.5, TILE_SIZE - 3, TILE_SIZE - 3);
            ctx.restore();
        }

        // 5B. Physical landed Supply Pods awaiting auto-unload or bot retrieval
        drawPhysicalSupplyPods(ctx, minC, maxC, minR, maxR, timeSec);

        // 6. Stylized Orbital-Scan Fog of War (covers unrevealed tiles)
        drawFogOfWar(ctx, minC, maxC, minR, maxR, timeSec);

        drawPerimeterLockOverlay(ctx, scale)

        // 7. Mobile Survey Bot (SRV-02), Cargo Rover (CRG-01), & Autonomous Repair Bot (REP-01)
        drawShelterBayStatus(ctx);
        drawCargoRover(ctx, timeSec);
        drawRepairBot(ctx, timeSec);
        drawSurveyBotRover(ctx, timeSec);

        // 7B. Regolith Dust Plumes (suppressed on Sintered Roads)
        if (Array.isArray(b.dustPuffs)) {
            b.dustPuffs.forEach((p) => {
                const t = p.age / p.maxAge;
                ctx.fillStyle = p.color;
                ctx.globalAlpha = (1 - t) * 0.55;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.r * (1 + t * 1.4), 0, Math.PI * 2);
                ctx.fill();
            });
            ctx.globalAlpha = 1;
        }

        // 8. Placement / Discovery ripples
        b.ripples.forEach((rip) => {
            const p = rip.age / rip.maxAge;
            ctx.strokeStyle = rip.color;
            ctx.globalAlpha = (1 - p) * 0.78;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(rip.x, rip.y, TILE_SIZE * (0.28 + p * 0.82), 0, Math.PI * 2);
            ctx.stroke();
            ctx.globalAlpha = 1;
        });

        if (Array.isArray(b.floatTexts)) {
            ctx.save();
            ctx.font = '700 10px "IBM Plex Mono", monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            b.floatTexts.forEach((ft) => {
                const alpha = Math.max(0, 1 - ft.age / ft.maxAge);
                ctx.globalAlpha = alpha;
                ctx.fillStyle = 'rgba(6, 10, 17, 0.85)';
                const tw = ctx.measureText(ft.text).width + 10;
                ctx.fillRect(ft.x - tw * 0.5, ft.y - 8, tw, 16);
                ctx.fillStyle = ft.color || '#fbbf24';
                ctx.fillText(ft.text, ft.x, ft.y);
            });
            ctx.restore();
        }

        // 9. Hovered tile ghost, 5x5 Survey Preview, or targeting reticle
        if (b.hoverTile && GameState.phase === 'BASE_BUILDER') {
            const { col, row } = b.hoverTile;
            const tx = col * TILE_SIZE;
            const ty = row * TILE_SIZE;
            const center = tileCenter(col, row);
            const existing = getStructureAt(col, row);
            const revealed = isRevealed(col, row);
            const anom = getAnomalyAt(col, row);
            const podHere = getSupplyPodAt(col, row);
            let coordX = tx + 4;
            let coordY = ty + 3;
            let coordBaseline = 'top';

            const inBounds = isTileInBounds(col, row, b.activeTier || 1);
            if (!inBounds) {
                const reqTier = getTileUnlockTier(col, row);
                ctx.fillStyle = 'rgba(244, 63, 94, 0.16)';
                ctx.strokeStyle = 'rgba(245, 158, 11, 0.75)';
                ctx.lineWidth = 1.4;
                ctx.setLineDash([4, 3]);
                ctx.fillRect(tx + 1, ty + 1, TILE_SIZE - 2, TILE_SIZE - 2);
                ctx.strokeRect(tx + 1, ty + 1, TILE_SIZE - 2, TILE_SIZE - 2);
                ctx.setLineDash([]);

                ctx.font = '700 9px "IBM Plex Mono", monospace';
                ctx.fillStyle = '#fbbf24';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'bottom';
                ctx.fillText(`LOCKED · TIER ${reqTier} CLEARANCE`, center.x, ty - 3);
            } else

                if (b.selectedTool === 'survey') {
                    const sMinC = Math.max(activeBounds.min, col - 2);
                    const sMaxC = Math.min(activeBounds.max, col + 2);
                    const sMinR = Math.max(activeBounds.min, row - 2);
                    const sMaxR = Math.min(activeBounds.max, row + 2);
                    const sx0 = sMinC * TILE_SIZE;
                    const sy0 = sMinR * TILE_SIZE;
                    const sw = (sMaxC - sMinC + 1) * TILE_SIZE;
                    const sh = (sMaxR - sMinR + 1) * TILE_SIZE;

                    ctx.fillStyle = 'rgba(16, 185, 129, 0.14)';
                    ctx.strokeStyle = '#34d399';
                    ctx.lineWidth = 1.8;
                    ctx.setLineDash([6, 4]);
                    ctx.fillRect(sx0 + 1, sy0 + 1, sw - 2, sh - 2);
                    ctx.strokeRect(sx0 + 1, sy0 + 1, sw - 2, sh - 2);
                    ctx.setLineDash([]);

                    ctx.strokeStyle = '#22d3ee';
                    ctx.lineWidth = 1.8;
                    ctx.strokeRect(tx + 2, ty + 2, TILE_SIZE - 4, TILE_SIZE - 4);
                } else if (b.selectedTool === 'demolish') {
                    const valid = Boolean((existing && !existing.isLandmark) || (!existing && hasRoadAt(col, row)));
                    const { w, h } = getFootprintSize(existing, BUILD_CATALOG);
                    const hx = existing ? existing.col * TILE_SIZE : tx;
                    const hy = existing ? existing.row * TILE_SIZE : ty;
                    ctx.fillStyle = valid ? 'rgba(244, 63, 94, 0.24)' : 'rgba(148, 163, 184, 0.08)';
                    ctx.strokeStyle = valid ? '#f43f5e' : 'rgba(148, 163, 184, 0.35)';
                    ctx.lineWidth = 1.6;
                    ctx.fillRect(hx + 1, hy + 1, w * TILE_SIZE - 2, h * TILE_SIZE - 2);
                    ctx.strokeRect(hx + 1, hy + 1, w * TILE_SIZE - 2, h * TILE_SIZE - 2);
                } else if (b.selectedTool && BUILD_CATALOG[b.selectedTool]) {
                    const spec = BUILD_CATALOG[b.selectedTool];
                    const afford = canAfford(b.selectedTool);
                    const blockedWreck = Boolean(anom && anom.type === 'wreckage' && !anom.scanned);
                    const isPad = spec.id === 'landing_pad';
                    const isLaunch = spec.id === 'launch_complex';
                    const launchCheck = isLaunch ? isLaunchComplexSiteValid(col, row) : { ok: true, reason: '' };
                    const fw = spec.w || 1;
                    const fh = spec.h || 1;
                    const fpInBounds = isFootprintInBounds(col, row, fw, fh, b.activeTier || 1);
                    const craterBlocked = isFootprintBlockedByCrater(col, row, fw, fh, b.craters);
                    const diagRoadBlocked = !spec.isRoad && isFootprintClippedByDiagonalRoad(col, row, fw, fh);
                    const fpCheck = spec.isRoad
                        ? { ok: true, reason: '' }
                        : checkFootprintClear(col, row, fw, fh, b, BUILD_CATALOG);
                    const padTerrainBlocked = isPad && (
                        craterBlocked || getAnomaliesOnFootprint(col, row, fw, fh).length > 0
                    );
                    const padPrepped = isPad ? isFootprintPrepped(col, row, fw, fh) : true;
                    const padPrepping = isPad
                        ? Boolean(getSitePrepJobAt(col, row, fw, fh))
                        : false;
                    const valid = spec.isRoad
                        ? revealed &&
                        fpInBounds &&
                        !craterBlocked &&
                        !isPodTileReserved(col, row, b) &&
                        (!existing || existing.type === 'pod') &&
                        !hasRoadAt(col, row) &&
                        !blockedWreck &&
                        afford.ok
                        : fpCheck.ok &&
                        fpInBounds &&
                        !craterBlocked &&
                        !diagRoadBlocked &&
                        !padTerrainBlocked &&
                        padPrepped &&
                        !padPrepping &&
                        launchCheck.ok &&
                        afford.ok;
                    const ghostW = fw * TILE_SIZE - 2;
                    const ghostH = fh * TILE_SIZE - 2;
                    const ghostCenter = getFootprintCenterPx(col, row, fw, fh, TILE_SIZE);

                    ctx.fillStyle = valid ? 'rgba(34, 211, 238, 0.16)' : 'rgba(244, 63, 94, 0.22)';
                    ctx.strokeStyle = valid ? '#22d3ee' : '#f43f5e';
                    ctx.lineWidth = 1.6;
                    ctx.fillRect(tx + 1, ty + 1, ghostW, ghostH);
                    ctx.strokeRect(tx + 1, ty + 1, ghostW, ghostH);

                    ctx.save();
                    ctx.globalAlpha = valid ? 0.68 : 0.35;
                    if (spec.isRoad) {
                        ctx.fillStyle = '#44403c';
                        ctx.fillRect(tx + 11, ty + 11, TILE_SIZE - 22, TILE_SIZE - 22);
                    } else {
                        drawStructureForFootprint(
                            ctx, b.selectedTool, ghostCenter.x, ghostCenter.y, fw, fh, timeSec, true
                        );
                    }
                    ctx.restore();

                    const synergyType = b.selectedTool === 'sinterer'
                        ? 'vein'
                        : ['scrubber', 'hydroponics', 'ag_hangar'].includes(b.selectedTool)
                            ? 'ice'
                            : null;
                    const matchedDeposit = synergyType
                        ? getRevealedAnomalyNear(col, row, synergyType, fw, fh)
                        : null;
                    if (matchedDeposit) {
                        const vx = matchedDeposit.vx * TILE_SIZE;
                        const vy = matchedDeposit.vy * TILE_SIZE;
                        ctx.save();
                        ctx.strokeStyle = synergyType === 'vein' ? '#fbbf24' : '#38bdf8';
                        ctx.lineWidth = 2.4;
                        ctx.beginPath();
                        ctx.arc(vx, vy, TILE_SIZE * 0.3, 0, Math.PI * 2);
                        ctx.moveTo(vx - 11, vy); ctx.lineTo(vx - 4, vy);
                        ctx.moveTo(vx + 4, vy); ctx.lineTo(vx + 11, vy);
                        ctx.moveTo(vx, vy - 11); ctx.lineTo(vx, vy - 4);
                        ctx.moveTo(vx, vy + 4); ctx.lineTo(vx, vy + 11);
                        ctx.stroke();
                        ctx.restore();
                    }

                    let hoverTag = '';
                    let hoverCol = '#34d399';
                    if (revealed && craterBlocked) {
                        hoverTag = 'BLOCKED: UNSTABLE CRATER RIM';
                        hoverCol = '#fb7185';
                    } else if (isLaunch) {
                        if (valid) {
                            hoverTag = 'LAUNCH COMPLEX SITE READY';
                            hoverCol = '#34d399';
                        } else if (!existing && !podHere) {
                            hoverTag = launchCheck.reason;
                            hoverCol = launchCheck.reason.includes('PREP') ? '#fbbf24' : '#fb7185';
                        }
                    } else
                        if (isPad) {
                            if (valid) {
                                hoverTag = 'PREPPED APRON · READY';
                                hoverCol = '#34d399';
                            } else if (!revealed) {
                                hoverTag = 'SCAN SECTOR FIRST';
                                hoverCol = '#fb7185';
                            } else if (padTerrainBlocked) {
                                hoverTag = 'CRATER / OBSTRUCTED';
                                hoverCol = '#fb7185';
                            } else if (padPrepping) {
                                hoverTag = 'SITE PREP IN PROGRESS';
                                hoverCol = '#fbbf24';
                            } else if (!existing && !podHere && !padPrepped) {
                                hoverTag = 'PREP SITE FIRST (12t)';
                                hoverCol = '#fbbf24';
                            }
                        } else if (valid) {
                            if (
                                b.selectedTool === 'sinterer' &&
                                hasRevealedAnomalyNear(col, row, 'vein', fw, fh)
                            ) {
                                hoverTag = '2× RICH VEIN BOOST';
                                hoverCol = '#fbbf24';
                            } else if (
                                b.selectedTool === 'scrubber' &&
                                hasRevealedAnomalyNear(col, row, 'ice', fw, fh)
                            ) {
                                hoverTag = '+1.5 O2/h ICE BOOST';
                                hoverCol = '#38bdf8';
                            } else if (
                                (b.selectedTool === 'hydroponics' ||
                                    b.selectedTool === 'ag_hangar') &&
                                hasRevealedAnomalyNear(col, row, 'ice', fw, fh)
                            ) {
                                hoverTag = '+ICE O2 & FOOD BOOST';
                                hoverCol = '#38bdf8';
                            }
                        }
                    if (hoverTag) {
                        ctx.font = '700 9px "IBM Plex Mono", monospace';
                        ctx.fillStyle = hoverCol;
                        ctx.textAlign = 'center';
                        ctx.textBaseline = 'bottom';
                        ctx.fillText(hoverTag, ghostCenter.x, ty - 14);
                    }
                    const isProducer = Boolean(synergyType || b.selectedTool === 'sinterer');
                    if (isProducer) {
                        const directPiped = isInCoreUmbilical(
                            { type: b.selectedTool, col, row, w: fw, h: fh },
                            b.landerCol,
                            b.landerRow,
                            BUILD_CATALOG
                        );
                        ctx.font = '700 9px "IBM Plex Mono", monospace';
                        ctx.fillStyle = directPiped ? '#67e8f9' : '#fbbf24';
                        ctx.textAlign = 'center';
                        ctx.textBaseline = 'bottom';
                        ctx.fillText(
                            directPiped
                                ? 'DIRECT-PIPED · CORE UMBILICAL'
                                : 'ROVER-HAULED · ROAD + CARGO ROVER REQUIRED',
                            ghostCenter.x,
                            ty - 3
                        );
                    }
                } else {
                    const { w, h } = getFootprintSize(existing, BUILD_CATALOG);
                    const hx = existing ? existing.col * TILE_SIZE : tx;
                    const hy = existing ? existing.row * TILE_SIZE : ty;
                    ctx.strokeStyle = existing
                        ? 'rgba(34, 211, 238, 0.72)'
                        : anom && anom.discovered
                            ? 'rgba(16, 185, 129, 0.72)'
                            : 'rgba(168, 162, 150, 0.34)';
                    ctx.lineWidth = 1.3;
                    ctx.strokeRect(hx + 1, hy + 1, w * TILE_SIZE - 2, h * TILE_SIZE - 2);
                    if (existing && (w > 1 || h > 1)) {
                        coordX = hx + 4;
                        coordY = hy - 3;
                        coordBaseline = 'bottom';
                    }
                }

            ctx.font = '600 9px "IBM Plex Mono", monospace';
            ctx.fillStyle = 'rgba(235, 231, 223, 0.88)';
            ctx.textAlign = 'left';
            ctx.textBaseline = coordBaseline;
            ctx.fillText(coordCode(col, row), coordX, coordY);
        }

        ctx.restore();

        // 10. Airless Lunar Night Shadow Wash (screen-space atmosphere)
        const darkness = Math.max(0, (1 - b.solarFactor) * 0.56);
        if (darkness > 0.04) {
            ctx.fillStyle = `rgba(4, 4, 5, ${darkness.toFixed(3)})`;
            ctx.fillRect(0, 0, width, height);
        }

        // 10B. Habitat Frost Vignette when brownout drops cabin temp below 7°C
        const habTemp =
            typeof b.resources.habitatTempC === 'number' ? b.resources.habitatTempC : 20.0;
        if (habTemp < 7.0) {
            const frostAlpha = Math.min(0.42, ((7.0 - habTemp) / 7.0) * 0.42);
            const frost = ctx.createRadialGradient(
                width * 0.5,
                height * 0.5,
                Math.min(width, height) * 0.3,
                width * 0.5,
                height * 0.5,
                Math.max(width, height) * 0.72
            );
            frost.addColorStop(0, 'rgba(34, 211, 238, 0)');
            frost.addColorStop(1, `rgba(125, 211, 252, ${frostAlpha.toFixed(3)})`);
            ctx.fillStyle = frost;
            ctx.fillRect(0, 0, width, height);
        }

        // 11. Solar Flare (CME) Radiation Glow & Faint Static Interference Overlay
        const sf = b.solarFlare;
        if (sf && sf.state === 'ACTIVE') {
            const pulse = 0.5 + 0.5 * Math.sin(timeSec * 3.1);
            const shift = 0.5 + 0.5 * Math.cos(timeSec * 1.9);

            const radGrad = ctx.createRadialGradient(
                width * 0.5,
                height * 0.5,
                Math.min(width, height) * 0.16,
                width * 0.5,
                height * 0.5,
                Math.max(width, height) * 0.72
            );
            radGrad.addColorStop(0, `rgba(245, 158, 11, ${(0.04 + 0.03 * pulse).toFixed(3)})`);
            radGrad.addColorStop(0.62, `rgba(139, 92, 246, ${(0.08 + 0.045 * shift).toFixed(3)})`);
            radGrad.addColorStop(1, `rgba(217, 119, 6, ${(0.16 + 0.07 * pulse).toFixed(3)})`);
            ctx.fillStyle = radGrad;
            ctx.fillRect(0, 0, width, height);

            ctx.save();
            const bandCount = 14;
            for (let i = 0; i < bandCount; i++) {
                const seed = Math.sin(i * 73.17 + Math.floor(timeSec * 18) * 19.31);
                const y = ((i / bandCount) * height + ((timeSec * (42 + (i % 4) * 18)) % height)) % height;
                const alpha = 0.028 + Math.abs(seed) * 0.055;
                ctx.fillStyle =
                    i % 2 === 0
                        ? `rgba(253, 224, 71, ${alpha.toFixed(3)})`
                        : `rgba(196, 181, 253, ${alpha.toFixed(3)})`;
                ctx.fillRect(0, y, width, i % 3 === 0 ? 2 : 1);
            }

            const tick = Math.floor(timeSec * 20);
            for (let i = 0; i < 24; i++) {
                const sx = Math.abs(Math.sin(tick * 12.9898 + i * 78.233) * 43758.5453) % 1;
                const sy = Math.abs(Math.sin(tick * 39.346 + i * 11.135) * 23421.631) % 1;
                ctx.fillStyle =
                    i % 2 === 0 ? 'rgba(251, 191, 36, 0.22)' : 'rgba(196, 181, 253, 0.24)';
                ctx.fillRect(sx * width, sy * height, 2 + (i % 3) * 2, 1.5);
            }
            ctx.restore();
        } else if (sf && sf.state === 'WARNING' && sf.phaseRemainingSec <= 10) {
            const warnPulse = 0.5 + 0.5 * Math.sin(timeSec * 4.5);
            const warnGrad = ctx.createRadialGradient(
                width * 0.5,
                height * 0.5,
                Math.min(width, height) * 0.34,
                width * 0.5,
                height * 0.5,
                Math.max(width, height) * 0.72
            );
            warnGrad.addColorStop(0, 'rgba(245, 158, 11, 0)');
            warnGrad.addColorStop(1, `rgba(245, 158, 11, ${(0.05 + 0.06 * warnPulse).toFixed(3)})`);
            ctx.fillStyle = warnGrad;
            ctx.fillRect(0, 0, width, height);
        }
    }

    function reinforceCargoFleet() {
        const b = GameState.builder;
        const fleet = ensureCargoFleet();
        const bayCap = getCargoBayCap();
        if ((b.cargoFleetOwned || 0) >= bayCap) {
            AudioFX.playAlert();
            GameState.showToast(
                `ROVER BAYS FULL (${fleet.length}/${bayCap})`,
                'Construct a 2×2 Rover Garage (+3 bays) before assembling additional Cargo Rovers.',
                'amber',
                4.8
            );
            return false;
        }
        if (b.inventory.botParts < 2 || b.resources.regolith < 25) {
            AudioFX.playAlert();
            GameState.showToast(
                'INSUFFICIENT SALVAGE',
                'Requires 2 Spare Bot Parts and 25 t Regolith to assemble a Cargo Rover.',
                'amber',
                4.5
            );
            return false;
        }
        b.inventory.botParts -= 2;
        b.resources.regolith -= 25;
        b.cargoFleetOwned = (b.cargoFleetOwned || 0) + 1;
        b.cargoRover.unlocked = true;
        b.cargoRover.count = b.cargoFleetOwned;
        const updated = ensureCargoFleet();
        const newest = updated[updated.length - 1];
        AudioFX.playObjectRestored();
        GameState.showToast(
            `${newest ? newest.callsign : 'CARGO ROVER'} DEPLOYED (${updated.length}/${bayCap} BAYS)`,
            'Physical Cargo Rover rolled out of bay and joined automated Sintered Road haulage.',
            'emerald',
            5.5
        );
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save('cargo-craft');
        return true;
    }

    function getRoverControlState() {
        return getRoverAdapters().map((adapter) => {
            const shelter = getShelter(adapter.dockedBuildingId);
            const needsCharge =
                adapter.isDocked && adapter.batteryPct < ROVER_TUNING.batteryCapacityPct;
            const chargePausedReason = !needsCharge
                ? ''
                : isSafeModeOn()
                    ? 'SAFE MODE'
                    : GameState.builder.resources.brownout
                        ? 'BROWNOUT'
                        : !isShelterOnline(adapter.dockedBuildingId)
                            ? 'SHELTER OFFLINE'
                            : GameState.builder.resources.powerStoredKwh <=
                                Math.max(
                                    GameState.builder.resources.powerCapacityKwh *
                                        (ROVER_TUNING.colonyPowerReservePct / 100),
                                    ROVER_TUNING.minimumColonyPowerReserveKwh
                                )
                                ? 'POWER RESERVE'
                                : '';
            return {
                id: adapter.id,
                kind: adapter.kind,
                label:
                    adapter.kind === 'survey'
                        ? 'SRV-02'
                        : adapter.rover.callsign || adapter.id.toUpperCase(),
                state: adapter.state,
                batteryPct: Math.round(adapter.batteryPct),
                homeBuildingId: adapter.homeBuildingId,
                dockedBuildingId: adapter.dockedBuildingId,
                chargePausedReason:
                    adapter.batteryPct < ROVER_TUNING.batteryCapacityPct &&
                    !isSafeModeOn() &&
                    !GameState.builder.resources.brownout &&
                    shelter &&
                    !isShelterOnline(shelter.id)
                        ? 'SHELTER OFFLINE'
                        : chargePausedReason,
                isCharging:
                    adapter.state === 'RECHARGING' &&
                    adapter.batteryPct < ROVER_TUNING.batteryCapacityPct &&
                    !isSafeModeOn() &&
                    !GameState.builder.resources.brownout &&
                    Boolean(shelter && isShelterOnline(shelter.id)) &&
                    GameState.builder.resources.powerStoredKwh >
                        Math.max(
                            GameState.builder.resources.powerCapacityKwh *
                                (ROVER_TUNING.colonyPowerReservePct / 100),
                            ROVER_TUNING.minimumColonyPowerReserveKwh
                        ),
                isStranded: adapter.state === 'STRANDED',
                isDocked: adapter.isDocked,
            };
        });
    }

    function getShelterControlState(shelterId) {
        const shelter = getShelter(shelterId);
        if (!shelter) return null;
        const occupants = getRoverControlState().filter(
            (rover) => rover.dockedBuildingId === shelter.id
        );
        return {
            id: shelter.id,
            label: shelter.isLander ? 'Lander Integrated Shelter' : 'Rover Garage',
            capacity: shelter.capacity,
            online: isShelterOnline(shelter.id),
            occupants,
        };
    }

    function getShelterOptions() {
        return getShelterCandidates().map((shelter) => ({
            id: shelter.id,
            label: shelter.isLander ? 'LANDER' : `GARAGE ${shelter.id.toUpperCase()}`,
            capacity: shelter.capacity,
            reserved: getShelterUse(shelter.id),
            online: isShelterOnline(shelter.id),
        }));
    }

    function assignRoverHome(roverId, shelterId) {
        const adapter = getRoverAdapters().find((item) => item.id === roverId);
        const target = getShelter(shelterId);
        if (!adapter || !target || !isShelterOnline(shelterId)) {
            GameState.showToast(
                'SHELTER ASSIGNMENT FAILED',
                'Select an existing, online Lander shelter or Rover Garage.',
                'amber',
                4.0
            );
            return false;
        }
        if (adapter.homeBuildingId === shelterId) return true;

        if (!hasOpenShelterBay(target, adapter.rover)) {
            const occupant = getRoverAdapters().find(
                (other) =>
                    other.rover !== adapter.rover &&
                    other.dockedBuildingId === shelterId &&
                    other.homeBuildingId === shelterId &&
                    other.state !== 'STRANDED'
            );
            const current = getShelter(adapter.dockedBuildingId || adapter.homeBuildingId);
            if (
                !occupant ||
                !adapter.dockedBuildingId ||
                !current ||
                current.id === shelterId ||
                !isShelterOnline(current.id)
            ) {
                GameState.showToast(
                    'SHELTER BAY FULL',
                    'That shelter has no free bay; a swap is available only with another docked rover.',
                    'amber',
                    4.0
                );
                return false;
            }
            occupant.homeBuildingId = current.id;
            snapRoverIntoShelter(occupant, current.id);
        }

        adapter.homeBuildingId = shelterId;
        if (adapter.dockedBuildingId) {
            snapRoverIntoShelter(adapter, shelterId);
        } else if (adapter.state === 'RETURNING') {
            setRoverReturnTarget(adapter);
        }
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save('autosave');
        GameState.showToast(
            'ROVER SHELTER ASSIGNED',
            `${adapter.id.toUpperCase()} home shelter set to ${target.isLander ? 'Lander' : 'Garage'}.`,
            'cyan',
            3.5
        );
        return true;
    }

    function towStrandedRover(roverId) {
        const adapter = getRoverAdapters().find((item) => item.id === roverId);
        if (!adapter || adapter.state !== 'STRANDED') return false;
        const shelter = chooseShelterForReturn(adapter);
        const emergency =
            getShelterUse(shelter.id, adapter.rover) >= shelter.capacity ||
            !hasOpenShelterBay(shelter, adapter.rover);
        adapter.dockedBuildingId = null;
        adapter.batteryPct = Math.max(
            adapter.batteryPct,
            ROVER_TUNING.strandedRecoveryChargePct
        );
        snapRoverIntoShelter(adapter, shelter.id, emergency);
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save('autosave');
        GameState.showToast(
            'EMERGENCY TOW COMPLETE',
            `${adapter.id.toUpperCase()} recovered to ${shelter.isLander ? 'Lander' : 'Garage'} shelter${emergency ? ' (temporary overflow bay)' : ''}.`,
            'emerald',
            4.0
        );
        return true;
    }

    function upgradeRoverFleet() {
        const b = GameState.builder;
        if ((b.roverUpgradeTier || 0) >= 2) {
            AudioFX.playStepTap();
            GameState.showToast('FLEET AT MAX SPEC', 'All colony rovers are already upgraded to Mark III.', 'amber', 4.0);
            return false;
        }
        if (b.inventory.botParts < 1 || b.resources.regolith < 10) {
            AudioFX.playAlert();
            GameState.showToast(
                'INSUFFICIENT SALVAGE',
                'Requires 1 Spare Bot Part and 10 t Regolith for fleet drivetrain overhaul.',
                'amber',
                4.5
            );
            return false;
        }
        b.inventory.botParts -= 1;
        b.resources.regolith -= 10;
        b.roverUpgradeTier = (b.roverUpgradeTier || 0) + 1;
        AudioFX.playObjectRestored();
        GameState.showToast(
            `ROVER FLEET MARK ${b.roverUpgradeTier === 1 ? 'II' : 'III'}`,
            'High-torque hub motors online across all rovers (+20% travel speed).',
            'emerald',
            5.5
        );
        GameState.emit('BUILDER_UPDATED');
        ActiveSave.save('rover-upgrade');
        return true;
    }

    function onStateRestored() {
        const b = GameState.builder;
        if (getProfile().cycleMode === 'polar') b.nightModeEnabled = false;
        let maxId = nextStructId;
        if (Array.isArray(b.structures)) {
            b.structures.forEach((s) => {
                if (s && typeof s.id === 'string' && s.id.startsWith('st-')) {
                    const n = parseInt(s.id.slice(3), 10);
                    if (!Number.isNaN(n) && n >= maxId) maxId = n + 1;
                }
            });
        }
        nextStructId = maxId;
        let maxPodId = nextPodId;
        if (Array.isArray(b.supplyPods)) {
            b.supplyPods.forEach((p) => {
                if (p && typeof p.id === 'string' && p.id.startsWith('pod-')) {
                    const n = parseInt(p.id.slice(4), 10);
                    if (!Number.isNaN(n) && n >= maxPodId) maxPodId = n + 1;
                }
            });
        }
        nextPodId = maxPodId;
        const restoredBay = Array.isArray(b.structures)
            ? b.structures.find((s) => s.type === 'maintenance_bay')
            : null;
        if (restoredBay) {
            const bayPos = tileCenter(restoredBay.col, restoredBay.row);
            if (!b.repairBot || !b.repairBot.active || (b.repairBot.x === 0 && b.repairBot.y === 0)) {
                b.repairBot = {
                    active: true,
                    x: bayPos.x,
                    y: bayPos.y,
                    col: restoredBay.col,
                    row: restoredBay.row,
                    facing: 0,
                    targetCol: null,
                    targetRow: null,
                    targetStructId: null,
                    state: b.solarFlare && b.solarFlare.safeModeEnabled ? 'SHELTERED' : 'STANDBY',
                    repairProgress: 0,
                    repairDuration: 2.5,
                    onRoad: false,
                    tracks: [],
                };
            }
        } else if (b.repairBot) {
            b.repairBot.active = false;
        }
        if (b.resources && typeof b.resources.habitatTempC !== 'number') {
            b.resources.habitatTempC = 20.0;
            b.resources.tempRatePerHr = 0.0;
        }
        if (b.lifeSupport && typeof b.lifeSupport.hypothermiaActive !== 'boolean') {
            b.lifeSupport.lowTempWarned = false;
            b.lifeSupport.hypothermiaActive = false;
            b.lifeSupport.hypothermiaGraceSec = 20;
            b.lifeSupport.hypothermiaGraceRemainingSec = 20;
            b.lifeSupport.hypothermiaCasualtyTimerSec = 10;
        }
        if (!Array.isArray(b.dustPuffs)) b.dustPuffs = [];
        if (!Array.isArray(b.floatTexts)) b.floatTexts = [];
        if (typeof b.shakeTime !== 'number') b.shakeTime = 0;
        if (typeof b.roverUpgradeTier !== 'number') b.roverUpgradeTier = 0;
        ensureMarsProgram();
        if (b.resources && typeof b.resources.propellant !== 'number') {
            b.resources.propellant = 0;
            b.resources.propellantNetPerHr = 0;
        }
        if (!Array.isArray(b.craters) || b.craters.length === 0) {
            b.craters = generateWorldCraters(b.siteId);
            terrainKey = '';
        }
        ensureTilesArray();
        terrainKey = '';
        lastLogisticsSig = '';
        roverPathLayouts = new WeakMap();
        if (Array.isArray(b.structures)) {
            b.structures.forEach((s) => {
                const { w, h } = getFootprintSize(s, BUILD_CATALOG);
                s.w = w;
                s.h = h;
            });
        }
        ensureV2Resources(b.resources, b);
        if (!Array.isArray(b.craterGradeJobs)) b.craterGradeJobs = [];
        const msRestored = ensureMilestonesObj();
        const earnedTier = getEarnedPerimeterTier(msRestored.completed);
        if (earnedTier > clampPerimeterTier(b.activeTier || 1)) {
            b.activeTier = earnedTier;
            msRestored.gridExpanded = earnedTier >= 2;
            b.camera.minZoom = earnedTier >= 4 ? 0.22 : earnedTier >= 2 ? 0.30 : 0.36;
            clampCameraPan();
        }
        const restoredMemos = ensureMemosObj();
        const restoredUnlocked = getUnlockedMemos(msRestored.completed);
        if (restoredMemos.autoShownIds.length === 0 && restoredUnlocked.length > 0) {
            const latest = restoredUnlocked[restoredUnlocked.length - 1];
            restoredUnlocked.forEach((m) => {
                if (m.id !== latest.id && !restoredMemos.autoShownIds.includes(m.id)) {
                    restoredMemos.autoShownIds.push(m.id);
                }
            });
            if (!restoredMemos.readIds.includes(latest.id)) {
                restoredMemos.pendingAutoOpenId = latest.id;
            }
        }
        ensureCargoFleet();
        autoMigrateDockedRoversToGarages();
        recalcColonyBudgets();
        computeView(viewW, viewH, viewDpr);
    }

    function getRepairBotStatusLabel() {
        const b = GameState.builder;
        const bay = b.structures.find((s) => s.type === 'maintenance_bay');
        const rb = b.repairBot;
        if (!bay) return 'OFFLINE';
        if (b.nightModeEnabled) return 'PAUSED — NIGHT MODE';
        if (bay.understaffed) return 'UNDERSTAFFED — NEED CREW';
        if (b.resources.brownout || bay.surgeDamaged) return 'BAY OFFLINE';
        const safeModeOn = Boolean(b.solarFlare && b.solarFlare.safeModeEnabled);
        if (!rb || !rb.active) return safeModeOn ? 'SHELTERED — SAFE MODE' : 'STANDBY';
        if (rb.state === 'SHELTERED' || (safeModeOn && rb.state === 'STANDBY')) {
            return 'SHELTERED — SAFE MODE';
        }
        if (rb.state === 'EN_ROUTE') {
            const t = b.structures.find((s) => s.id === rb.targetStructId);
            const tSpec = t ? BUILD_CATALOG[t.type] : null;
            const tName = tSpec ? tSpec.name.toUpperCase() : 'MODULE';
            const tCoord = t ? ` [${coordCode(t.col, t.row)}]` : '';
            return `EN ROUTE TO ${tName}${tCoord}`;
        }
        if (rb.state === 'REPAIRING') {
            const t = b.structures.find((s) => s.id === rb.targetStructId);
            const tSpec = t ? BUILD_CATALOG[t.type] : null;
            const tName = tSpec ? tSpec.name.toUpperCase() : 'MODULE';
            const pct = Math.round((rb.repairProgress || 0) * 100);
            return `REPAIRING ${tName} (${pct}%)`;
        }
        if (rb.state === 'RETURNING') {
            return safeModeOn ? 'RETURNING TO SHELTER' : 'RETURNING TO BAY';
        }
        return 'STANDBY';
    }

    return {
        initColony,
        onStateRestored,
        computeView,
        scheduleResupplyDelivery,
        canAfford,
        selectTool,
        selectStructure,
        selectTile,
        startSitePrep,
        getCraterGradeInfo,
        startCraterGrading,
        isCraterTile,
        getCraterAt,
        isTilePrepped,
        getSitePrepJobAt,
        isTier2Unlocked,
        isSafeModeOn,
        isNightModeShed,
        repairStructureCondition,
        getRepairCost,
        getStructCondition,
        isWearableStruct,
        expandPerimeter,
        getMilestoneProgress,
        markMilestonesSeen,
        getCommsState,
        markMemoRead,
        consumePendingMemo,
        getOperationalLandingPad,
        getRepairBotStatusLabel,
        getLightingMode,
        setLightingMode,
        cycleLightingMode,
        hasFastChargeUnlocked,
        getSurveyScanDuration,
        getSurveyRechargeDuration,
        getRoverControlState,
        getShelterControlState,
        getShelterOptions,
        assignRoverHome,
        towStrandedRover,
        setSpeed,
        togglePause,
        toggleSafeMode,
        toggleNightMode,
        recallSurveyBot,
        dispatchBotToRetrievePod,
        reinforceCargoFleet,
        upgradeRoverFleet,
        isBotInSafeZone,
        panBy,
        zoomAt,
        zoomByStep,
        centerOnHub,
        fitSector,
        getZoomPercent,
        coordCode,
        handleHover,
        handleTap,
        update,
        render,
        getProfile,
        isLaunchComplexSiteValid,
        isCrawlerwayConnected,
        advanceMarsStage,
        toggleMarsFueling,
        launchMarsShip,
    };
})();
