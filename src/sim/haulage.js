/* ===================================================================
   V2 PHYSICAL RESOURCE HAULAGE & REMOTE EXTRACTOR HOPPERS
   Core-umbilical buildings (<=4 tiles from Hub) stay direct-piped.
   Remote producers fill local hoppers hauled by Cargo Rover CRG-01.
   =================================================================== */

import { makeRoadKey, parseRoadKey, getStructureAdjacentRoadKeys } from './logisticsGraph.js';
import { getFootprintSize, addCappedResource } from './storage.js';

export const HAUL_CONFIG = Object.freeze({
    hopperCapStandard: 72,
    hopperCapLarge: 144,
    roverBaseCapacity: 24,
    roverUpgradeCapacityAdd: 12,
    pickupMinThreshold: 6,
    loadTimeSec: 1.1,
    unloadTimeSec: 0.9,
});

export const HAULABLE_PRODUCER_TYPES = new Set([
    'sinterer',
    'scrubber',
    'hydroponics',
    'ag_hangar',
]);

const RESOURCE_KEYS = ['regolith', 'ice', 'o2', 'food'];

export function needsPhysicalHaulage(struct) {
    return Boolean(
        struct &&
        HAULABLE_PRODUCER_TYPES.has(struct.type) &&
        !struct.inCoreUmbilical
    );
}

export function getHopperCap(struct) {
    return struct && struct.type === 'ag_hangar'
        ? HAUL_CONFIG.hopperCapLarge
        : HAUL_CONFIG.hopperCapStandard;
}

export function ensureStructHopper(struct) {
    if (!struct) return null;
    if (!struct.hopper || typeof struct.hopper !== 'object') {
        struct.hopper = { regolith: 0, ice: 0, o2: 0, food: 0 };
    } else {
        for (let i = 0; i < RESOURCE_KEYS.length; i++) {
            const k = RESOURCE_KEYS[i];
            if (typeof struct.hopper[k] !== 'number' || Number.isNaN(struct.hopper[k])) {
                struct.hopper[k] = 0;
            }
        }
    }
    return struct.hopper;
}

export function getHopperTotal(struct) {
    if (!struct || !struct.hopper) return 0;
    return (
        (struct.hopper.regolith || 0) +
        (struct.hopper.ice || 0) +
        (struct.hopper.o2 || 0) +
        (struct.hopper.food || 0)
    );
}

export function getHopperFillRatio(struct) {
    const cap = Math.max(1, getHopperCap(struct));
    return Math.min(1, getHopperTotal(struct) / cap);
}

export function getCargoRoverCapacity(cr) {
    const count = Math.max(1, (cr && cr.count) || 1);
    return (
        HAUL_CONFIG.roverBaseCapacity +
        (count - 1) * HAUL_CONFIG.roverUpgradeCapacityAdd
    );
}

export function getCargoTotal(cargo) {
    if (!cargo) return 0;
    return (
        (cargo.regolith || 0) +
        (cargo.ice || 0) +
        (cargo.o2 || 0) +
        (cargo.food || 0)
    );
}

export function getPrimaryCargoResource(cargo) {
    if (!cargo) return 'regolith';
    let bestKey = 'regolith';
    let bestVal = -1;
    for (let i = 0; i < RESOURCE_KEYS.length; i++) {
        const k = RESOURCE_KEYS[i];
        const v = Number(cargo[k]) || 0;
        if (v > bestVal) {
            bestVal = v;
            bestKey = k;
        }
    }
    return bestKey;
}

export function hasColonyHeadroom(resourceKey, resources) {
    if (!resources) return true;
    if (resourceKey === 'regolith') {
        return (resources.regolith || 0) < (resources.regolithCap || 250) - 0.1;
    }
    if (resourceKey === 'ice') {
        return (resources.ice || 0) < (resources.iceCap || 120) - 0.1;
    }
    if (resourceKey === 'o2') {
        return (resources.o2Units || 0) < (resources.o2MaxUnits || 160) - 0.25;
    }
    if (resourceKey === 'food') {
        return (resources.foodUnits || 0) < (resources.foodMaxUnits || 120) - 0.25;
    }
    return true;
}

export function getHaulableHopperTotal(struct, resources) {
    if (!struct || !struct.hopper) return 0;
    return RESOURCE_KEYS.reduce((total, key) => {
        const amount = Number(struct.hopper[key]) || 0;
        return total + (amount > 0.05 && hasColonyHeadroom(key, resources) ? amount : 0);
    }, 0);
}

/**
 * Advances local output hoppers for all remote (non-umbilical) producers.
 * Pauses production cleanly once a building's hopper hits capacity.
 */
const PRIMARY_OUTPUTS = Object.freeze({
    sinterer: ['regolith'],
    scrubber: ['o2'],
    hydroponics: ['food', 'o2'],
    ag_hangar: ['food', 'o2'],
});

export function tickRemoteHoppers(builder, simHours) {
    if (!builder || !Array.isArray(builder.structures) || simHours <= 0) return;
    const res = builder.resources || {};
    const ls = builder.lifeSupport || {};
    const safeMode = Boolean(builder.solarFlare && builder.solarFlare.safeModeEnabled);
    const halted = Boolean(res.brownout || ls.hypoxiaActive || ls.colonyLost);
    const starvationMult = ls.starvationActive ? 0.5 : 1.0;

    for (let i = 0; i < builder.structures.length; i++) {
        const s = builder.structures[i];
        if (!needsPhysicalHaulage(s)) {
            s.hopperFull = false;
            continue;
        }

        const hopper = ensureStructHopper(s);
        const cap = getHopperCap(s);
        const primaryKeys = PRIMARY_OUTPUTS[s.type] || [];
        const anyOutputNeedsHeadroom =
            primaryKeys.some((pk) => hasColonyHeadroom(pk, res)) ||
            (!safeMode && (s.remoteRates?.ice || 0) > 0 && hasColonyHeadroom('ice', res));

        // Vent stranded overflow (e.g. capped Ice/O2) so it never chokes Food or O2 production
        if (anyOutputNeedsHeadroom) {
            for (let kIdx = 0; kIdx < RESOURCE_KEYS.length; kIdx++) {
                const k = RESOURCE_KEYS[kIdx];
                if ((hopper[k] || 0) > 0 && !hasColonyHeadroom(k, res)) {
                    hopper[k] = 0;
                }
            }
        }

        let curTotal = getHopperTotal(s);
        if (curTotal >= cap - 0.05) {
            s.hopperFull = true;
            continue;
        }
        s.hopperFull = false;

        if (halted || s.surgeDamaged || s.understaffed || s.lowVoltage || !s.remoteRates) {
            continue;
        }

        const rates = s.remoteRates;
        const rawDeltas = {
            regolith: safeMode ? 0 : (rates.regolith || 0) * starvationMult * simHours,
            ice: safeMode ? 0 : (rates.ice || 0) * starvationMult * simHours,
            o2: (rates.o2 || 0) * simHours,
            food: (rates.food || 0) * starvationMult * simHours,
        };

        let totalDelta = 0;
        const deltas = { regolith: 0, ice: 0, o2: 0, food: 0 };
        for (let kIdx = 0; kIdx < RESOURCE_KEYS.length; kIdx++) {
            const k = RESOURCE_KEYS[kIdx];
            if (anyOutputNeedsHeadroom && !hasColonyHeadroom(k, res)) continue;
            deltas[k] = rawDeltas[k];
            totalDelta += deltas[k];
        }
        if (totalDelta <= 0) continue;

        const room = Math.max(0, cap - curTotal);
        const scale = totalDelta > room ? room / totalDelta : 1;
        hopper.regolith += deltas.regolith * scale;
        hopper.ice += deltas.ice * scale;
        hopper.o2 += deltas.o2 * scale;
        hopper.food += deltas.food * scale;

        curTotal = getHopperTotal(s);
        s.hopperFull = curTotal >= cap - 0.05;
    }
}

/**
 * Prefers a cardinal road tile adjacent to a structure's footprint, then a diagonal one,
 * so Cargo Rovers dock cleanly on the road lane rather than driving onto buildings.
 */
export function pickRoadDockTile(struct, fromCol, fromRow, roadSet, catalog = {}) {
    if (!struct) return { col: fromCol, row: fromRow };
    const { w, h } = getFootprintSize(struct, catalog);
    const isLander = struct.type === 'lander' || struct.id === 'lm-lander';
    const adjKeys = getStructureAdjacentRoadKeys(struct, roadSet, catalog).filter((key) => {
        if (!isLander) return true;
        const point = parseRoadKey(key);
        if (!point) return false;
        const { col, row } = point;
        return (
            col < struct.col ||
            col >= struct.col + w ||
            row < struct.row ||
            row >= struct.row + h
        );
    });
    if (adjKeys.length === 0) {
        if (isLander) {
            const approaches = [];
            for (let dx = 0; dx < w; dx++) {
                approaches.push({ col: struct.col + dx, row: struct.row - 1 });
                approaches.push({ col: struct.col + dx, row: struct.row + h });
            }
            for (let dy = 0; dy < h; dy++) {
                approaches.push({ col: struct.col - 1, row: struct.row + dy });
                approaches.push({ col: struct.col + w, row: struct.row + dy });
            }
            approaches.sort(
                (a, b) =>
                    Math.abs(a.col - fromCol) + Math.abs(a.row - fromRow) -
                    (Math.abs(b.col - fromCol) + Math.abs(b.row - fromRow))
            );
            return approaches[0];
        }
        return { col: struct.col, row: struct.row };
    }

    let best = null;
    let bestDist = Infinity;
    let bestDiagonal = true;
    for (let i = 0; i < adjKeys.length; i++) {
        const pt = parseRoadKey(adjKeys[i]);
        if (!pt) continue;
        const dx = Math.max(struct.col - pt.col, 0, pt.col - (struct.col + w - 1));
        const dy = Math.max(struct.row - pt.row, 0, pt.row - (struct.row + h - 1));
        const diagonal = dx > 0 && dy > 0;
        const d = Math.abs(pt.col - fromCol) + Math.abs(pt.row - fromRow);
        if (!best || (bestDiagonal && !diagonal) || (diagonal === bestDiagonal && d < bestDist)) {
            bestDiagonal = diagonal;
            bestDist = d;
            best = pt;
        }
    }
    return best || { col: struct.col, row: struct.row };
}

/**
 * Finds the closest operational, road-connected storage drop-off for `primaryResource`
 * (Regolith -> Silo, Ice -> Water Tank, O2 -> O2 Tank, Food -> Ag Hangar, or Lander Hub).
 */
export function findNearestDropoff(
    fromCol,
    fromRow,
    primaryResource,
    builder,
    catalog = {},
    excludeStructId = null
) {
    const structures = Array.isArray(builder && builder.structures) ? builder.structures : [];
    const roadSet = new Set(Array.isArray(builder && builder.roads) ? builder.roads : []);
    const landerCol = typeof builder.landerCol === 'number' ? builder.landerCol : 30;
    const landerRow = typeof builder.landerRow === 'number' ? builder.landerRow : 30;

    const preferredType =
        primaryResource === 'regolith'
            ? 'silo'
            : primaryResource === 'ice'
                ? 'water_tank'
                : primaryResource === 'o2'
                    ? 'o2_tank'
                    : primaryResource === 'food'
                        ? 'ag_hangar'
                        : null;

    const candidates = [];
    for (let i = 0; i < structures.length; i++) {
        const s = structures[i];
        if (!s || s.id === excludeStructId) continue;
        if (s.type === 'lander') {
            candidates.push(s);
            continue;
        }
        if (
            preferredType &&
            s.type === preferredType &&
            !s.surgeDamaged &&
            !s.understaffed &&
            !s.lowVoltage &&
            (s.connectedToHub || s.inCoreUmbilical)
        ) {
            candidates.push(s);
        }
    }

    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < candidates.length; i++) {
        const s = candidates[i];
        const dock = pickRoadDockTile(s, fromCol, fromRow, roadSet, catalog);
        const { w, h } = getFootprintSize(s, catalog);
        const d = Math.abs(dock.col - fromCol) + Math.abs(dock.row - fromRow);
        if (d < bestDist) {
            bestDist = d;
            best = {
                structId: s.id,
                structType: s.type,
                col: dock.col,
                row: dock.row,
                centerCol: s.col + w * 0.5,
                centerRow: s.row + h * 0.5,
            };
        }
    }

    if (best) return best;

    const lander = {
        id: 'lm-lander',
        type: 'lander',
        col: landerCol,
        row: landerRow,
        w: 2,
        h: 2,
    };
    const dock = pickRoadDockTile(lander, fromCol, fromRow, roadSet, catalog);
    const { w, h } = getFootprintSize(lander, catalog);
    return {
        structId: lander.id,
        structType: lander.type,
        col: dock.col,
        row: dock.row,
        centerCol: lander.col + w * 0.5,
        centerRow: lander.row + h * 0.5,
    };
}

/**
 * Selects the highest-priority road-connected remote hopper ready for CRG-01 pickup.
 */
export function findBestHaulJob(builder, rover, catalog = {}, reservedStructIds = null) {
    if (!builder || !Array.isArray(builder.structures)) return null;
    const res = builder.resources || {};
    const roadSet = new Set(Array.isArray(builder.roads) ? builder.roads : []);
    if (roadSet.size === 0) return null;

    const rCol = rover ? rover.col : builder.landerCol;
    const rRow = rover ? rover.row : builder.landerRow;

    let bestJob = null;
    let bestScore = -Infinity;

    for (let i = 0; i < builder.structures.length; i++) {
        const s = builder.structures[i];
        if (reservedStructIds && reservedStructIds.has(s.id)) continue;
        if (!needsPhysicalHaulage(s)) continue;
        if (!s.connectedToHub) continue;
        if (!s.hopper) continue;

        // Count only units that actually have colony storage headroom
        const haulableTotal = getHaulableHopperTotal(s, res);

        const cap = getHopperCap(s);
        const foodPct = (res.foodUnits || 0) / Math.max(1, res.foodMaxUnits || 120);
        const o2Pct = (res.o2Units || 0) / Math.max(1, res.o2MaxUnits || 160);
        const waterPct = (res.water || 0) / Math.max(1, res.waterCap || 100);
        const hasUrgentFood = (s.hopper.food || 0) > 0.5 && hasColonyHeadroom('food', res) && foodPct < 0.8;
        const hasUrgentO2 = (s.hopper.o2 || 0) > 0.5 && hasColonyHeadroom('o2', res) && o2Pct < 0.8;
        const hasUrgentWater = (s.hopper.ice || 0) > 0.5 && hasColonyHeadroom('ice', res) && waterPct < 0.8;

        const minTrigger =
            hasUrgentFood || hasUrgentO2 || hasUrgentWater
                ? 2.5
                : Math.min(HAUL_CONFIG.pickupMinThreshold, cap * 0.25);
        if (haulableTotal < minTrigger && !s.hopperFull) continue;
        if (haulableTotal < 1.0) continue;

        const dock = pickRoadDockTile(s, rCol, rRow, roadSet, catalog);
        const dist = Math.abs(dock.col - rCol) + Math.abs(dock.row - rRow);
        const fillRatio = haulableTotal / Math.max(1, cap);
        const lifeSupportBoost =
            (hasUrgentFood ? 3.5 + (1 - foodPct) * 5.0 : 0) +
            (hasUrgentO2 ? 4.0 + (1 - o2Pct) * 6.0 : 0) +
            (hasUrgentWater ? 4.0 + (1 - waterPct) * 6.0 : 0);
        const score =
            fillRatio * 2.2 +
            (s.hopperFull ? 1.5 : 0) +
            lifeSupportBoost +
            haulableTotal * 0.04 -
            dist * 0.025;

        if (score > bestScore) {
            bestScore = score;
            bestJob = {
                structId: s.id,
                structType: s.type,
                pickupCol: dock.col,
                pickupRow: dock.row,
                sourceCol: s.col,
                sourceRow: s.row,
            };
        }
    }

    return bestJob;
}

/**
 * Transfers available resources from a remote structure's hopper onto CRG-01's flatbed,
 * respecting both rover capacity and colony storage headroom.
 */
export function loadFromHopper(struct, roverCapacity, resources) {
    const cargo = { regolith: 0, ice: 0, o2: 0, food: 0 };
    if (!struct || !struct.hopper || roverCapacity <= 0) return cargo;

    let remaining = roverCapacity;
    for (let i = 0; i < RESOURCE_KEYS.length; i++) {
        if (remaining <= 0.01) break;
        const k = RESOURCE_KEYS[i];
        const avail = Number(struct.hopper[k]) || 0;
        if (avail <= 0.01 || !hasColonyHeadroom(k, resources)) continue;
        const take = Math.min(avail, remaining);
        struct.hopper[k] = Math.max(0, avail - take);
        cargo[k] += take;
        remaining -= take;
    }

    struct.hopperFull = getHopperTotal(struct) >= getHopperCap(struct) - 0.05;
    return cargo;
}

/**
 * Unloads CRG-01's resource cargo into colony storage (respecting v2 caps)
 * and returns a short summary label + accent color for the floating popup.
 */
export function unloadCargoToColony(cargo, resources) {
    if (!cargo || !resources) return { total: 0, text: '', color: '#fbbf24' };

    const parts = [];
    let deliveredTotal = 0;
    const primary = getPrimaryCargoResource(cargo);

    if ((cargo.regolith || 0) > 0.05) {
        const before = resources.regolith || 0;
        resources.regolith = addCappedResource(before, cargo.regolith, resources.regolithCap || 250);
        const added = Math.max(0, resources.regolith - before);
        if (added > 0.05) {
            deliveredTotal += added;
            parts.push(`+${added.toFixed(1)}t REG`);
        }
    }
    if ((cargo.ice || 0) > 0.05) {
        const before = resources.ice || 0;
        resources.ice = addCappedResource(before, cargo.ice, resources.iceCap || 120);
        const added = Math.max(0, resources.ice - before);
        if (added > 0.05) {
            deliveredTotal += added;
            parts.push(`+${added.toFixed(1)}t ICE`);
        }
    }
    if ((cargo.o2 || 0) > 0.05) {
        const before = resources.o2Units || 0;
        resources.o2Units = Math.min(resources.o2MaxUnits || 160, before + cargo.o2);
        const added = Math.max(0, resources.o2Units - before);
        if (added > 0.05) {
            deliveredTotal += added;
            parts.push(`+${added.toFixed(0)} O2`);
        }
    }
    if ((cargo.food || 0) > 0.05) {
        const before = resources.foodUnits || 0;
        resources.foodUnits = Math.min(resources.foodMaxUnits || 120, before + cargo.food);
        const added = Math.max(0, resources.foodUnits - before);
        if (added > 0.05) {
            deliveredTotal += added;
            parts.push(`+${added.toFixed(0)} FOOD`);
        }
    }

    const color =
        primary === 'ice'
            ? '#38bdf8'
            : primary === 'o2'
                ? '#34d399'
                : primary === 'food'
                    ? '#4ade80'
                    : '#fbbf24';

    return {
        total: deliveredTotal,
        text: parts.join(' · '),
        color,
    };
}