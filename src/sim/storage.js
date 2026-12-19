/* ===================================================================
   V2 7-RESOURCE STORAGE CAPS & MULTI-TILE FOOTPRINT ENGINE
   Supports 1x1, 2x2 (Silo, O2 Tank, Water Tank), and 3x2 (Ag Hangar).
   =================================================================== */

export const BASE_STORAGE_CAPS = Object.freeze({
    powerCapacityKwh: 60,
    regolithCap: 250,
    iceCap: 120,
    waterCap: 100,
    o2MaxUnits: 160,
    foodMaxUnits: 120,
    propellantCap: 250,
});

export const STORAGE_BONUS_BY_TYPE = Object.freeze({
    silo: {
        regolithCap: 750,
    },
    water_tank: {
        waterCap: 300,
        iceCap: 250,
    },
    o2_tank: {
        o2MaxUnits: 400,
        propellantCap: 500,
    },
    ag_hangar: {
        foodMaxUnits: 360,
    },
});

export const WATER_BALANCE = Object.freeze({
    landerMeltPerHr: 0.9,       // Baseline Lander RTG melter (Ice -> Water)
    waterTankMeltPerHr: 2.2,    // Active heated Water Tank melter (Ice -> Water)
    iceToWaterRatio: 1.0,       // 1.0 t Ice -> 1.0 t Liquid Water
    colonistDrainPerHr: 0.08,   // Net unrecycled crew water loss per colonist
    hydroWaterPerHr: 0.28,      // Hydroponic Dome water consumption
    agHangarWaterPerHr: 0.72,   // 3x2 Ag Hangar water consumption
    scrubberWaterPerHr: 0.35,   // O2 Scrubber electrolysis water draw
});

export function getFootprintSize(structOrType, catalog = {}) {
    if (!structOrType) return { w: 1, h: 1 };
    if (typeof structOrType === 'string') {
        const spec = catalog[structOrType];
        return {
            w: (spec && spec.w) || 1,
            h: (spec && spec.h) || 1,
        };
    }
    const spec = catalog[structOrType.type];
    return {
        w: structOrType.w || (spec && spec.w) || 1,
        h: structOrType.h || (spec && spec.h) || 1,
    };
}

export function getOccupiedTiles(col, row, w = 1, h = 1) {
    const tiles = [];
    for (let dy = 0; dy < h; dy++) {
        for (let dx = 0; dx < w; dx++) {
            tiles.push({ col: col + dx, row: row + dy });
        }
    }
    return tiles;
}

/**
 * Pixel center of a multi-tile footprint (col..col+w-1, row..row+h-1).
 */
export function getFootprintCenterPx(col, row, w = 1, h = 1, tileSize = 56) {
    return {
        x: (col + w * 0.5) * tileSize,
        y: (row + h * 0.5) * tileSize,
    };
}

/**
 * Returns the structure whose footprint covers (col, row), preferring
 * real structures over the legacy 'lm-pod' drop marker.
 */
export function getStructureCoveringTile(col, row, structures = [], catalog = {}) {
    if (!Array.isArray(structures)) return null;
    let fallbackPod = null;
    for (let i = 0; i < structures.length; i++) {
        const s = structures[i];
        if (!s) continue;
        const { w, h } = getFootprintSize(s, catalog);
        if (col >= s.col && col < s.col + w && row >= s.row && row < s.row + h) {
            if (s.id === 'lm-pod') {
                fallbackPod = s;
            } else {
                return s;
            }
        }
    }
    return fallbackPod;
}

export function isPodTileReserved(col, row, builder) {
    return Boolean(
        builder && (
            (builder.resupply && builder.resupply.state === 'IN_TRANSIT' &&
                builder.podCol === col && builder.podRow === row) ||
            (Array.isArray(builder.supplyPods) && builder.supplyPods.some(
                (pod) => pod.col === col && pod.row === row &&
                    pod.status !== 'COLLECTED' && pod.status !== 'IN_TRANSIT_CARGO'
            ))
        )
    );
}

/**
 * Validates every tile of a multi-tile footprint against Fog of War,
 * existing structures, landed Supply Pods, and unscanned Wreckage.
 */
export function checkFootprintClear(col, row, w, h, builder, catalog = {}) {
    const tiles = getOccupiedTiles(col, row, w, h);
    const revealedArr = builder && builder.revealed;
    const cols = (builder && builder.cols) || 60;
    const rows = (builder && builder.rows) || 60;
    const structures = (builder && builder.structures) || [];
    const anomalies = (builder && builder.anomalies) || [];

    for (let i = 0; i < tiles.length; i++) {
        const { col: tc, row: tr } = tiles[i];
        if (tc < 0 || tc >= cols || tr < 0 || tr >= rows) {
            return { ok: false, reason: 'OUT_OF_BOUNDS', tile: tiles[i] };
        }
        if (revealedArr && revealedArr[tr * cols + tc] !== 1) {
            return { ok: false, reason: 'UNEXPLORED', tile: tiles[i] };
        }
        const existing = getStructureCoveringTile(tc, tr, structures, catalog);
        if (existing && existing.id !== 'lm-pod') {
            return { ok: false, reason: 'OCCUPIED', tile: tiles[i], existing };
        }
        if (isPodTileReserved(tc, tr, builder)) {
            return { ok: false, reason: 'POD_OCCUPIED', tile: tiles[i] };
        }
        const wreck = anomalies.find(
            (a) => a.col === tc && a.row === tr && a.type === 'wreckage' && !a.scanned
        );
        if (wreck) {
            return { ok: false, reason: 'WRECKAGE', tile: tiles[i], wreck };
        }
    }

    return { ok: true, reason: '' };
}

export function getAnomaliesAtTile(col, row, anomalies = []) {
    if (!Array.isArray(anomalies)) return [];
    return anomalies.filter((anomaly) => {
        if (!anomaly) return false;
        if (anomaly.type === 'wreckage') {
            return anomaly.col === col && anomaly.row === row;
        }
        return (
            (anomaly.type === 'ice' || anomaly.type === 'vein') &&
            col >= anomaly.vx - 1 &&
            col <= anomaly.vx &&
            row >= anomaly.vy - 1 &&
            row <= anomaly.vy
        );
    });
}

export function discoverAnomaliesAtTile(col, row, anomalies = []) {
    const discovered = [];
    getAnomaliesAtTile(col, row, anomalies).forEach((anomaly) => {
        if (!anomaly.discovered) {
            anomaly.discovered = true;
            discovered.push(anomaly);
        }
    });
    return discovered;
}

/**
 * Returns a discovered vertex deposit only when its four incident tiles fit inside
 * the structure footprint.
 */
export function getAnomalyNearFootprint(col, row, w, h, anomalies = [], type) {
    if (!Array.isArray(anomalies)) return null;
    let regularMatch = null;
    for (let i = 0; i < anomalies.length; i++) {
        const a = anomalies[i];
        if (!a || a.type !== type || !a.discovered) continue;
        if (
            (type !== 'ice' && type !== 'vein') ||
            a.vx < col + 1 ||
            a.vx > col + w - 1 ||
            a.vy < row + 1 ||
            a.vy > row + h - 1
        ) continue;
        if (a.highYield) return a;
        if (!regularMatch) regularMatch = a;
    }
    return regularMatch;
}

/**
 * Recomputes all 7 resource storage ceilings from the Lander Hub,
 * Earth Resupply tank shipments, and built multi-tile storage facilities.
 * Passive tank volume stays intact during brief brownouts so stockpiles never vanish.
 */
export function computeStorageCaps(builder) {
    const inv = (builder && builder.inventory) || {};
    const structures = Array.isArray(builder && builder.structures) ? builder.structures : [];

    const caps = {
        regolithCap: BASE_STORAGE_CAPS.regolithCap,
        iceCap: BASE_STORAGE_CAPS.iceCap,
        waterCap: BASE_STORAGE_CAPS.waterCap,
        o2MaxUnits: BASE_STORAGE_CAPS.o2MaxUnits + (Number(inv.o2Tanks) || 0) * 120,
        foodMaxUnits: BASE_STORAGE_CAPS.foodMaxUnits + (Number(inv.mreRations) || 0) * 80,
        propellantCap: BASE_STORAGE_CAPS.propellantCap,
    };

    for (let i = 0; i < structures.length; i++) {
        const s = structures[i];
        if (!s) continue;
        const bonus = STORAGE_BONUS_BY_TYPE[s.type];
        if (!bonus) continue;
        if (bonus.regolithCap) caps.regolithCap += bonus.regolithCap;
        if (bonus.iceCap) caps.iceCap += bonus.iceCap;
        if (bonus.waterCap) caps.waterCap += bonus.waterCap;
        if (bonus.o2MaxUnits) caps.o2MaxUnits += bonus.o2MaxUnits;
        if (bonus.foodMaxUnits) caps.foodMaxUnits += bonus.foodMaxUnits;
        if (bonus.propellantCap) caps.propellantCap += bonus.propellantCap;
    }

    return caps;
}

/**
 * Adds a positive delta up to `cap` without erasing any legacy pre-cap surplus.
 */
export function addCappedResource(current, delta, cap) {
    const cur = Math.max(0, Number(current) || 0);
    if (delta <= 0) return Math.max(0, cur + delta);
    if (cur >= cap) return cur;
    return Math.min(cap, cur + delta);
}

/**
 * Hydrates missing v2 resource fields cleanly on older saves.
 */
export function ensureV2Resources(resources, builder) {
    if (!resources) return;
    const caps = computeStorageCaps(builder);
    resources.regolithCap = caps.regolithCap;
    resources.iceCap = caps.iceCap;
    resources.waterCap = caps.waterCap;
    resources.o2MaxUnits = caps.o2MaxUnits;
    resources.foodMaxUnits = caps.foodMaxUnits;
    resources.propellantCap = caps.propellantCap;

    if (typeof resources.water !== 'number' || Number.isNaN(resources.water)) {
        resources.water = 60.0;
    }
    if (typeof resources.waterNetPerHr !== 'number' || Number.isNaN(resources.waterNetPerHr)) {
        resources.waterNetPerHr = 0.0;
    }

    resources.regolithFull = (resources.regolith || 0) >= caps.regolithCap - 0.05;
    resources.iceFull = (resources.ice || 0) >= caps.iceCap - 0.05;
    resources.waterFull = (resources.water || 0) >= caps.waterCap - 0.05;
    resources.propellantFull = (resources.propellant || 0) >= caps.propellantCap - 0.05;
}