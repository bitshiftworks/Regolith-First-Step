import { WORLD_SIZE, isTileInBounds } from './mapBounds.js';
import { isTileBlockedByCrater } from './craters.js';

/* ===================================================================
   V2 UNIFIED ROAD GRAPH & POWER-INJECTION BFS
   Run rebuildLogisticsGraph() ONLY on structural, solar, battery, or
   flare state mutations — never inside the 60fps animation loop.
   =================================================================== */

export const CORE_UMBILICAL_RADIUS = 4;
export const VOLTAGE_NOMINAL_MAX_HOPS = 9;
export const VOLTAGE_WARNING_MAX_HOPS = 12;

const CARDINAL_DIRS = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
];

const ROAD_DIRS = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
];

const LANDMARK_TYPES = new Set(['lander', 'pod', 'mining-bot', 'comms-dish']);
const GENERATOR_TYPES = new Set(['lander', 'solar', 'battery']);

export function makeRoadKey(col, row) {
    return `${col},${row}`;
}

export function parseRoadKey(key) {
    const parts = String(key).split(',');
    const col = parseInt(parts[0], 10);
    const row = parseInt(parts[1], 10);
    if (Number.isNaN(col) || Number.isNaN(row)) return null;
    return { col, row };
}

/**
 * Returns every tile covered by a structure's footprint (supports 1x1, 2x2, 3x2).
 */
export function getStructureFootprintTiles(struct, catalog) {
    const spec = catalog && struct ? catalog[struct.type] : null;
    const w = (struct && struct.w) || (spec && spec.w) || 1;
    const h = (struct && struct.h) || (spec && spec.h) || 1;
    const tiles = [];
    for (let dy = 0; dy < h; dy++) {
        for (let dx = 0; dx < w; dx++) {
            tiles.push({ col: struct.col + dx, row: struct.row + dy });
        }
    }
    return tiles;
}

/**
 * Returns unique road keys orthogonally adjacent to any tile of a structure's footprint.
 */
export function getStructureAdjacentRoadKeys(struct, roadSet, catalog) {
    const found = new Set();
    const fp = getStructureFootprintTiles(struct, catalog);
    for (let i = 0; i < fp.length; i++) {
        const { col, row } = fp[i];
        if (roadSet.has(makeRoadKey(col, row))) {
            found.add(makeRoadKey(col, row));
        }
        for (let d = 0; d < ROAD_DIRS.length; d++) {
            const k = makeRoadKey(col + ROAD_DIRS[d][0], row + ROAD_DIRS[d][1]);
            if (roadSet.has(k)) found.add(k);
        }
    }
    return Array.from(found);
}

/**
 * True if any tile of the structure lies within Chebyshev distance 4 of the Hub footprint.
 * Keeps Tier 1 starter deployments powered and prevents softlocks before roads unlock.
 */
export function isInCoreUmbilical(struct, landerCol, landerRow, catalog, landerW = 2, landerH = 2) {
    const fp = getStructureFootprintTiles(struct, catalog);
    for (let i = 0; i < fp.length; i++) {
        const dx = Math.max(landerCol - fp[i].col, 0, fp[i].col - (landerCol + landerW - 1));
        const dy = Math.max(landerRow - fp[i].row, 0, fp[i].row - (landerRow + landerH - 1));
        if (Math.max(dx, dy) <= CORE_UMBILICAL_RADIUS) return true;
    }
    return false;
}

export function classifyVoltage(hops) {
    if (!Number.isFinite(hops) || hops > VOLTAGE_WARNING_MAX_HOPS) return 'DEAD';
    if (hops > VOLTAGE_NOMINAL_MAX_HOPS) return 'WARNING';
    return 'NOMINAL';
}

function isStructOperational(s) {
    return Boolean(s && !s.surgeDamaged && !s.understaffed);
}

function isSolarGenerating(s, builder) {
    if (!s || s.type !== 'solar' || !isStructOperational(s)) return false;
    const isNight = Boolean(builder.isNight);
    const solarFactor = typeof builder.solarFactor === 'number' ? builder.solarFactor : 1;
    return !isNight && solarFactor > 0.05;
}

function isBatteryInjecting(s, builder) {
    if (!s || s.type !== 'battery' || !isStructOperational(s)) return false;
    const stored = builder.resources ? Number(builder.resources.powerStoredKwh) || 0 : 0;
    return stored > 0.5;
}

function areFootprintsAdjacent(a, b, catalog) {
    const aTiles = getStructureFootprintTiles(a, catalog);
    const bTiles = getStructureFootprintTiles(b, catalog);
    for (let i = 0; i < aTiles.length; i++) {
        for (let j = 0; j < bTiles.length; j++) {
            const dist =
                Math.abs(aTiles[i].col - bTiles[j].col) +
                Math.abs(aTiles[i].row - bTiles[j].row);
            if (dist <= 1) return true;
        }
    }
    return false;
}

/**
 * Checks if a remote structure is directly adjacent to a dedicated local Solar + Battery pair
 * (with at least one currently active) for off-road microgrid outposts.
 */
function hasDirectLocalMicrogrid(struct, structures, builder, catalog) {
    let hasSolar = false;
    let hasBattery = false;
    let activePower = false;

    for (let i = 0; i < structures.length; i++) {
        const other = structures[i];
        if (!other || other.id === struct.id) continue;
        if (other.type !== 'solar' && other.type !== 'battery') continue;
        if (!areFootprintsAdjacent(struct, other, catalog)) continue;

        if (other.type === 'solar' && isStructOperational(other)) {
            hasSolar = true;
            if (isSolarGenerating(other, builder)) activePower = true;
        } else if (other.type === 'battery' && isStructOperational(other)) {
            hasBattery = true;
            if (isBatteryInjecting(other, builder)) activePower = true;
        }
    }

    return hasSolar && hasBattery && activePower;
}

/**
 * Recomputes the full road connectivity & power-injection graph.
 * Returns:
 *   - roadStates: Map<roadKey, { key, col, row, connectedToHub, powerHops, voltage, poweredNow }>
 *   - structStates: Map<structId, { inCoreUmbilical, connectedToHub, adjacentRoadCount, bestVoltage, powered, lowVoltage, source, reason, repeaterOnline }>
 *   - stats: { totalRoads, connectedRoads, nominalRoads, warningRoads, deadRoads, lowVoltageCount }
 */
export function rebuildLogisticsGraph(builder, catalog = {}) {
    const roadList = Array.isArray(builder && builder.roads) ? builder.roads : [];
    const structures = Array.isArray(builder && builder.structures) ? builder.structures : [];
    const landerCol = typeof builder.landerCol === 'number' ? builder.landerCol : 30;
    const landerRow = typeof builder.landerRow === 'number' ? builder.landerRow : 30;
    const flareActive = Boolean(builder.solarFlare && builder.solarFlare.state === 'ACTIVE');

    const roadSet = new Set();
    const roadStates = new Map();

    for (let i = 0; i < roadList.length; i++) {
        const key = String(roadList[i]);
        const coords = parseRoadKey(key);
        if (!coords) continue;
        roadSet.add(key);
        roadStates.set(key, {
            key,
            col: coords.col,
            row: coords.row,
            connectedToHub: false,
            powerHops: Infinity,
            voltage: 'DEAD',
            poweredNow: false,
        });
    }

    // ---------------------------------------------------------------
    // PASS A: Hub Connectivity BFS (connectedToHub)
    // ---------------------------------------------------------------
    const landerStruct =
        structures.find((s) => s.type === 'lander') || {
            id: 'lm-lander',
            type: 'lander',
            col: landerCol,
            row: landerRow,
            w: 2,
            h: 2,
        };

    const hubQueue = [];
    const hubSeeds = getStructureAdjacentRoadKeys(landerStruct, roadSet, catalog);
    for (let i = 0; i < hubSeeds.length; i++) {
        const st = roadStates.get(hubSeeds[i]);
        if (st && !st.connectedToHub) {
            st.connectedToHub = true;
            hubQueue.push(st);
        }
    }

    let head = 0;
    while (head < hubQueue.length) {
        const cur = hubQueue[head++];
        for (let d = 0; d < ROAD_DIRS.length; d++) {
            const nk = makeRoadKey(cur.col + ROAD_DIRS[d][0], cur.row + ROAD_DIRS[d][1]);
            const next = roadStates.get(nk);
            if (next && !next.connectedToHub) {
                next.connectedToHub = true;
                hubQueue.push(next);
            }
        }
    }

    // ---------------------------------------------------------------
    // PASS B: Multi-Source Power Injection BFS + Substation Repeaters
    // ---------------------------------------------------------------
    const powerQueue = [];

    const seedPowerFromStruct = (struct) => {
        const adj = getStructureAdjacentRoadKeys(struct, roadSet, catalog);
        for (let i = 0; i < adj.length; i++) {
            const st = roadStates.get(adj[i]);
            if (st && st.powerHops > 0) {
                st.powerHops = 0;
                powerQueue.push(st);
            }
        }
    };

    const runPowerPropagation = () => {
        let pHead = 0;
        while (pHead < powerQueue.length) {
            const cur = powerQueue[pHead++];
            const nextHops = cur.powerHops + 1;
            for (let d = 0; d < ROAD_DIRS.length; d++) {
                const nk = makeRoadKey(cur.col + ROAD_DIRS[d][0], cur.row + ROAD_DIRS[d][1]);
                const next = roadStates.get(nk);
                if (next && nextHops < next.powerHops) {
                    next.powerHops = nextHops;
                    powerQueue.push(next);
                }
            }
        }
        powerQueue.length = 0;
    };

    // B1. Primary Injectors: Landing Core (always), active Solar Arrays, charged Battery Banks
    seedPowerFromStruct(landerStruct);
    for (let i = 0; i < structures.length; i++) {
        const s = structures[i];
        if (isSolarGenerating(s, builder) || isBatteryInjecting(s, builder)) {
            seedPowerFromStruct(s);
        }
    }
    runPowerPropagation();

    // B2. Chained Tier 3 Power Substations / Repeaters
    // Active only when touching a NOMINAL (0..9 hop) road tile; resets hop count to 0 to extend trunks.
    const substations = structures.filter(
        (s) => s.type === 'substation' && isStructOperational(s)
    );
    const activeSubstationIds = new Set();
    let substationActivated = true;

    while (substationActivated && substations.length > 0) {
        substationActivated = false;
        for (let i = 0; i < substations.length; i++) {
            const sub = substations[i];
            if (activeSubstationIds.has(sub.id)) continue;
            const adj = getStructureAdjacentRoadKeys(sub, roadSet, catalog);
            const hasNominalFeed = adj.some((k) => {
                const st = roadStates.get(k);
                return st && st.powerHops <= VOLTAGE_NOMINAL_MAX_HOPS;
            });
            if (hasNominalFeed) {
                activeSubstationIds.add(sub.id);
                seedPowerFromStruct(sub);
                substationActivated = true;
            }
        }
        if (substationActivated) {
            runPowerPropagation();
        }
    }

    // Finalize road voltage classifications & summary stats
    let connectedRoads = 0;
    let nominalRoads = 0;
    let warningRoads = 0;
    let deadRoads = 0;

    roadStates.forEach((st) => {
        st.voltage = classifyVoltage(st.powerHops);
        st.poweredNow =
            st.voltage === 'NOMINAL' || (st.voltage === 'WARNING' && !flareActive);
        if (st.connectedToHub) connectedRoads++;
        if (st.voltage === 'NOMINAL') nominalRoads++;
        else if (st.voltage === 'WARNING') warningRoads++;
        else deadRoads++;
    });

    // ---------------------------------------------------------------
    // PASS C: Per-Structure Connectivity, Voltage & Microgrid Status
    // ---------------------------------------------------------------
    const structStates = new Map();
    let lowVoltageCount = 0;

    for (let i = 0; i < structures.length; i++) {
        const s = structures[i];
        const inUmbilical = isInCoreUmbilical(
            s,
            landerCol,
            landerRow,
            catalog,
            landerStruct.w || 2,
            landerStruct.h || 2
        );
        const adjKeys = getStructureAdjacentRoadKeys(s, roadSet, catalog);

        let connectedToHub = inUmbilical;
        let bestHops = Infinity;
        let bestVoltage = 'NONE';

        for (let j = 0; j < adjKeys.length; j++) {
            const rst = roadStates.get(adjKeys[j]);
            if (!rst) continue;
            if (rst.connectedToHub) connectedToHub = true;
            if (rst.powerHops < bestHops) {
                bestHops = rst.powerHops;
                bestVoltage = rst.voltage;
            }
        }

        const isLandmark = Boolean(s.isLandmark || LANDMARK_TYPES.has(s.type));
        const isGenerator = GENERATOR_TYPES.has(s.type);

        if (s.type === 'substation') {
            const repeaterOnline = activeSubstationIds.has(s.id);
            structStates.set(s.id, {
                inCoreUmbilical: inUmbilical,
                connectedToHub,
                adjacentRoadCount: adjKeys.length,
                bestHops,
                bestVoltage: repeaterOnline ? 'NOMINAL' : bestVoltage,
                powered: repeaterOnline,
                lowVoltage: !repeaterOnline && isStructOperational(s),
                repeaterOnline,
                source: repeaterOnline ? 'SUBSTATION' : 'NONE',
                reason: repeaterOnline ? '' : 'NEED NOMINAL FEED (≤9 HOPS)',
            });
            if (!repeaterOnline && isStructOperational(s)) lowVoltageCount++;
            continue;
        }

        if (isLandmark || isGenerator) {
            structStates.set(s.id, {
                inCoreUmbilical: inUmbilical,
                connectedToHub,
                adjacentRoadCount: adjKeys.length,
                bestHops,
                bestVoltage: inUmbilical ? 'NOMINAL' : bestVoltage,
                powered: true,
                lowVoltage: false,
                repeaterOnline: false,
                source: isGenerator ? 'GENERATOR' : 'LANDMARK',
                reason: '',
            });
            continue;
        }

        // Standard remote/local buildings
        let powered = false;
        let source = 'NONE';
        let reason = '';

        if (inUmbilical) {
            powered = true;
            source = 'UMBILICAL';
            bestVoltage = 'NOMINAL';
        } else if (bestVoltage === 'NOMINAL') {
            powered = true;
            source = 'ROAD_GRID';
        } else if (bestVoltage === 'WARNING' && !flareActive) {
            powered = true;
            source = 'ROAD_WARNING';
        } else if (hasDirectLocalMicrogrid(s, structures, builder, catalog)) {
            powered = true;
            source = 'MICROGRID';
            bestVoltage = 'NOMINAL';
        } else {
            powered = false;
            if (bestVoltage === 'WARNING' && flareActive) {
                reason = 'FLARE VOLTAGE TRIP (10–12 HOPS)';
            } else if (adjKeys.length > 0) {
                reason = 'LOW VOLTAGE — INJECT POWER';
            } else {
                reason = 'NO POWER BUS — LINK ROAD';
            }
        }

        const lowVoltage = !powered;
        if (lowVoltage) lowVoltageCount++;

        structStates.set(s.id, {
            inCoreUmbilical: inUmbilical,
            connectedToHub,
            adjacentRoadCount: adjKeys.length,
            bestHops,
            bestVoltage,
            powered,
            lowVoltage,
            repeaterOnline: false,
            source,
            reason,
        });
    }

    return {
        roadStates,
        structStates,
        stats: {
            totalRoads: roadStates.size,
            connectedRoads,
            nominalRoads,
            warningRoads,
            deadRoads,
            lowVoltageCount,
        },
    };
}

/* ===================================================================
   WEIGHTED ROVER A* PATHFINDER (ROAD-PREFERRING, OBSTACLE-AVOIDING)
   =================================================================== */

const PASSABLE_STRUCT_TYPES = new Set(['pod', 'landing_pad']);
const OFF_ROAD_COST = 8;
const OBSTACLE_COST_SCALE = OFF_ROAD_COST / 2.6;

const ASTAR_DIRS = [
    { dc: 1, dr: 0, diag: false },
    { dc: -1, dr: 0, diag: false },
    { dc: 0, dr: 1, diag: false },
    { dc: 0, dr: -1, diag: false },
    { dc: 1, dr: 1, diag: true },
    { dc: 1, dr: -1, diag: true },
    { dc: -1, dr: 1, diag: true },
    { dc: -1, dr: -1, diag: true },
];

export function getRoverPathLayoutKey(builder) {
    return JSON.stringify([
        builder.activeTier, builder.cols, builder.rows, builder.landerCol, builder.landerRow,
        builder.roads,
        (builder.structures || []).map((s) => s && [s.type, s.col, s.row, s.w, s.h]),
        (builder.craters || []).map((c) => c && [c.cx, c.cy, c.radius, c.graded]),
    ]);
}

/**
 * Computes a tile-by-tile path from (startCol, startRow) to (goalCol, goalRow).
 * Strongly prefers Sintered Roads (cost 1.0) over open regolith (8.0) and routes
 * cleanly around buildings and craters without corner-clipping.
 */
export function findRoverPath(startCol, startRow, goalCol, goalRow, builder) {
    const cols = (builder && builder.cols) || WORLD_SIZE;
    const rows = (builder && builder.rows) || WORLD_SIZE;
    const sc = Math.max(0, Math.min(cols - 1, Math.round(startCol)));
    const sr = Math.max(0, Math.min(rows - 1, Math.round(startRow)));
    const gc = Math.max(0, Math.min(cols - 1, Math.round(goalCol)));
    const gr = Math.max(0, Math.min(rows - 1, Math.round(goalRow)));

    if (sc === gc && sr === gr) {
        return [{ col: gc, row: gr }];
    }

    const activeTier = (builder && builder.activeTier) || 1;
    const roadSet = new Set(Array.isArray(builder && builder.roads) ? builder.roads : []);
    const craters = Array.isArray(builder && builder.craters) ? builder.craters : [];
    const structures = Array.isArray(builder && builder.structures) ? builder.structures : [];
    const landerCol = typeof builder.landerCol === 'number' ? builder.landerCol : 30;
    const landerRow = typeof builder.landerRow === 'number' ? builder.landerRow : 30;
    const lander = structures.find((s) => s && s.type === 'lander') || {
        col: landerCol,
        row: landerRow,
        w: 2,
        h: 2,
    };
    const landerW = lander.w || 2;
    const landerH = lander.h || 2;
    const startInsideLander =
        sc >= lander.col &&
        sc < lander.col + landerW &&
        sr >= lander.row &&
        sr < lander.row + landerH;
    const isInsideLander = (col, row) =>
        col >= lander.col &&
        col < lander.col + landerW &&
        row >= lander.row &&
        row < lander.row + landerH;

    // Mark every occupied footprint tile of blocking structures
    const blockedStructTiles = new Set();
    for (let i = 0; i < structures.length; i++) {
        const s = structures[i];
        if (!s || PASSABLE_STRUCT_TYPES.has(s.type)) continue;
        const w = s.w || 1;
        const h = s.h || 1;
        for (let dy = 0; dy < h; dy++) {
            for (let dx = 0; dx < w; dx++) {
                blockedStructTiles.add((s.row + dy) * cols + (s.col + dx));
            }
        }
    }

    const total = cols * rows;
    const startIdx = sr * cols + sc;
    const goalIdx = gr * cols + gc;
    if (isInsideLander(gc, gr) && startIdx !== goalIdx) return [];

    const gScore = new Float32Array(total);
    gScore.fill(Infinity);
    const cameFrom = new Int32Array(total);
    cameFrom.fill(-1);
    const closed = new Uint8Array(total);

    const isHardObstacle = (c, r) => {
        const idx = r * cols + c;
        if (isInsideLander(c, r)) return !startInsideLander;
        if (idx === startIdx || idx === goalIdx) return false;
        return blockedStructTiles.has(idx) || isTileBlockedByCrater(c, r, craters);
    };

    const tileMoveCost = (c, r, diag) => {
        const idx = r * cols + c;
        if (idx !== goalIdx && blockedStructTiles.has(idx)) {
            return (diag ? 170.0 : 120.0) * OBSTACLE_COST_SCALE;
        }
        if (idx !== goalIdx && isTileBlockedByCrater(c, r, craters)) {
            return (diag ? 64.0 : 45.0) * OBSTACLE_COST_SCALE;
        }
        const onRoad = roadSet.has(makeRoadKey(c, r)) || isInsideLander(c, r);
        if (onRoad) {
            return diag ? 1.414 : 1.0;
        }
        return diag ? OFF_ROAD_COST * Math.SQRT2 : OFF_ROAD_COST;
    };

    // Compact binary min-heap for fast <1ms queries across 60x60
    const heapIdx = [];
    const heapF = [];
    const heapPush = (idx, f) => {
        let i = heapIdx.length;
        heapIdx.push(idx);
        heapF.push(f);
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (heapF[p] <= f) break;
            heapIdx[i] = heapIdx[p];
            heapF[i] = heapF[p];
            i = p;
        }
        heapIdx[i] = idx;
        heapF[i] = f;
    };
    const heapPop = () => {
        const top = heapIdx[0];
        const lastIdx = heapIdx.pop();
        const lastF = heapF.pop();
        if (heapIdx.length > 0) {
            let i = 0;
            const len = heapIdx.length;
            while (true) {
                const l = (i << 1) + 1;
                const r = l + 1;
                let s = i;
                if (l < len && heapF[l] < lastF) s = l;
                if (r < len && heapF[r] < (s === i ? lastF : heapF[l])) s = r;
                if (s === i) break;
                heapIdx[i] = heapIdx[s];
                heapF[i] = heapF[s];
                i = s;
            }
            heapIdx[i] = lastIdx;
            heapF[i] = lastF;
        }
        return top;
    };

    gScore[startIdx] = 0;
    const heuristic = (c, r) => {
        const dx = Math.abs(c - gc);
        const dy = Math.abs(r - gr);
        return Math.max(dx, dy) + (1.414 - 1) * Math.min(dx, dy);
    };
    heapPush(startIdx, heuristic(sc, sr));

    let found = false;
    while (heapIdx.length > 0) {
        const cur = heapPop();
        if (closed[cur]) continue;
        closed[cur] = 1;

        if (cur === goalIdx) {
            found = true;
            break;
        }

        const cc = cur % cols;
        const cr = (cur / cols) | 0;
        const curG = gScore[cur];

        for (let d = 0; d < ASTAR_DIRS.length; d++) {
            const { dc, dr, diag } = ASTAR_DIRS[d];
            const nc = cc + dc;
            const nr = cr + dr;
            if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
            const currentInsideLander = isInsideLander(cc, cr);
            const nextInsideLander = isInsideLander(nc, nr);
            if (
                (nextInsideLander && !startInsideLander) ||
                (startInsideLander && !currentInsideLander && nextInsideLander) ||
                (startInsideLander && currentInsideLander && diag)
            ) {
                continue;
            }
            const nIdx = nr * cols + nc;
            if (closed[nIdx]) continue;

            // Keep transit inside active perimeter bounds (unless start/goal already sits outside)
            if (nIdx !== goalIdx && !isTileInBounds(nc, nr, activeTier)) continue;

            // Prevent diagonal corner-clipping past buildings or crater rims
            if (diag && (isHardObstacle(cc + dc, cr) || isHardObstacle(cc, cr + dr))) {
                continue;
            }

            const tentativeG = curG + tileMoveCost(nc, nr, diag);
            if (tentativeG < gScore[nIdx]) {
                gScore[nIdx] = tentativeG;
                cameFrom[nIdx] = cur;
                heapPush(nIdx, tentativeG + heuristic(nc, nr));
            }
        }
    }

    if (!found) {
        return [{ col: gc, row: gr }];
    }

    const path = [];
    let node = goalIdx;
    while (node !== -1 && node !== startIdx) {
        path.push({ col: node % cols, row: (node / cols) | 0 });
        node = cameFrom[node];
    }
    path.reverse();
    return path.length > 0 ? path : [{ col: gc, row: gr }];
}