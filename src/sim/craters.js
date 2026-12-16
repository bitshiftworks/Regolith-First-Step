/* ===================================================================
   V2 CRATER COLLISION MASK — SINGLE SOURCE OF TRUTH (60x60 WORLD)
   =================================================================== */

import {
    WORLD_SIZE,
    WORLD_CENTER,
    getTileUnlockTier,
    isValidWorldTile,
} from './mapBounds.js';

export const DEFAULT_RIM_BUFFER = 0.65;
export const MAX_GRADABLE_RADIUS = 2.5;
export const CRATER_GRADE_MIN_TIER = 4;

// Deterministic PRNG so each Landing Zone has a distinct, repeatable crater field
function hashString(str) {
    let h = 2166136261 >>> 0;
    const s = String(str || 'south-pole-rim');
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function mulberry32(seed) {
    let a = seed >>> 0;
    return function nextRand() {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * Generates the immutable 60x60 crater array once at colony initialization.
 * Preserves a flat Lander Hub apron at (30, 30), keeps road corridors navigable
 * between rims, and clears a Tier 5 Launch Plateau in the outer ring.
 */
export function generateWorldCraters(siteId) {
    const rand = mulberry32(hashString(`regolith-v2-craters:${siteId || 'south-pole-rim'}`));
    const craters = [];
    const hubX = WORLD_CENTER + 0.5;
    const hubY = WORLD_CENTER + 0.5;

    // Reserve one clean outer plateau for the Tier 5 Heavy Launch Complex
    const plateauCorners = [
        { x: 51.5, y: 8.5 },
        { x: 8.5, y: 51.5 },
        { x: 51.5, y: 51.5 },
        { x: 8.5, y: 8.5 },
    ];
    const plateau = plateauCorners[Math.floor(rand() * plateauCorners.length)];

    // Density multiplier by site profile (South Pole / Mare / Highlands)
    const idStr = String(siteId || '');
    const densityMult = idStr.includes('mare') ? 0.8 : idStr.includes('highland') ? 1.15 : 1.0;

    // Ring specs matching the v2 Technical Design Specification
    const ringSpecs = [
        { tier: 1, count: Math.round(2 * densityMult), minR: 1.15, maxR: 1.45, minGap: 2.2 },
        { tier: 2, count: Math.round(10 * densityMult), minR: 1.5, maxR: 2.5, minGap: 2.0 },
        { tier: 3, count: Math.round(14 * densityMult), minR: 2.5, maxR: 3.9, minGap: 2.0 },
        { tier: 4, count: Math.round(18 * densityMult), minR: 1.8, maxR: 3.8, minGap: 1.85 },
        { tier: 5, count: Math.round(16 * densityMult), minR: 2.0, maxR: 4.1, minGap: 1.9 },
    ];

    let nextId = 1;

    ringSpecs.forEach((spec) => {
        let placed = 0;
        let attempts = 0;
        const maxAttempts = spec.count * 45;

        while (placed < spec.count && attempts < maxAttempts) {
            attempts++;
            const tx = Math.floor(rand() * WORLD_SIZE);
            const ty = Math.floor(rand() * WORLD_SIZE);
            if (getTileUnlockTier(tx, ty) !== spec.tier) continue;

            const radius = Number((spec.minR + rand() * (spec.maxR - spec.minR)).toFixed(2));
            const cx = Number((tx + 0.25 + rand() * 0.5).toFixed(2));
            const cy = Number((ty + 0.25 + rand() * 0.5).toFixed(2));
            const rimBuffer = DEFAULT_RIM_BUFFER;
            const blockR = radius + rimBuffer;

            // Keep craters inside the 60x60 map edges
            if (
                cx - blockR < 0.75 ||
                cy - blockR < 0.75 ||
                cx + blockR > WORLD_SIZE - 0.75 ||
                cy + blockR > WORLD_SIZE - 0.75
            ) {
                continue;
            }

            // Keep the starter Lander Hub 7x7 apron + immediate expansion ring flat
            const distHub = Math.hypot(cx - hubX, cy - hubY);
            if (distHub < blockR + 5.8) continue;

            // Keep the reserved Tier 5 Launch Plateau clear
            const distPlateau = Math.hypot(cx - plateau.x, cy - plateau.y);
            if (distPlateau < blockR + 4.8) continue;

            // Leave navigable road corridors between neighboring crater rims
            let overlaps = false;
            for (let i = 0; i < craters.length; i++) {
                const o = craters[i];
                const minDist = blockR + (o.radius + o.rimBuffer) + spec.minGap;
                const dx = cx - o.cx;
                const dy = cy - o.cy;
                if (dx * dx + dy * dy < minDist * minDist) {
                    overlaps = true;
                    break;
                }
            }
            if (overlaps) continue;

            craters.push({
                id: `cr-${nextId++}`,
                cx,
                cy,
                radius,
                rimBuffer,
                tier: spec.tier,
                depth: Number((0.68 + rand() * 0.32).toFixed(2)),
                graded: false,
            });
            placed++;
        }
    });

    return craters;
}

/**
 * Returns the ungraded Crater blocking tile (tx, ty), or null if clear.
 */
export function getCraterBlockingTile(tx, ty, craters) {
    if (!Array.isArray(craters) || craters.length === 0) return null;
    const tileCenterX = tx + 0.5;
    const tileCenterY = ty + 0.5;
    for (let i = 0; i < craters.length; i++) {
        const c = craters[i];
        if (!c || c.graded) continue;
        const dx = tileCenterX - c.cx;
        const dy = tileCenterY - c.cy;
        const blockRadius = c.radius + (c.rimBuffer ?? DEFAULT_RIM_BUFFER);
        if (dx * dx + dy * dy <= blockRadius * blockRadius) {
            return c;
        }
    }
    return null;
}

export function isTileBlockedByCrater(tx, ty, craters) {
    return Boolean(getCraterBlockingTile(tx, ty, craters));
}

/**
 * Multi-tile footprint check across (col..col+w-1, row..row+h-1).
 * Ready for 2x2 Silos/Tanks and 3x2 Ag Hangar in Slice 4.
 */
export function isFootprintBlockedByCrater(col, row, w = 1, h = 1, craters = []) {
    for (let dy = 0; dy < h; dy++) {
        for (let dx = 0; dx < w; dx++) {
            if (isTileBlockedByCrater(col + dx, row + dy, craters)) return true;
        }
    }
    return false;
}

/**
 * Tier 4+ Heavy Crater Grading eligibility (small craters <= 2.5 tiles only).
 */
export function canGradeCrater(crater, activeTier) {
    return Boolean(
        crater &&
        !crater.graded &&
        crater.radius <= MAX_GRADABLE_RADIUS &&
        (Number(activeTier) || 1) >= CRATER_GRADE_MIN_TIER
    );
}

/**
 * True if (tx, ty) is buildable and sits in the rim-affinity annulus just outside
 * a crater's collision mask (radius + rimBuffer + 0.5 .. +2.5).
 */
export function isTileInCraterRimAnnulus(
    tx,
    ty,
    craters,
    minOffset = 0.5,
    maxOffset = 2.5
) {
    if (!isValidWorldTile(tx, ty) || isTileBlockedByCrater(tx, ty, craters)) return false;
    const cx = tx + 0.5;
    const cy = ty + 0.5;
    for (let i = 0; i < craters.length; i++) {
        const c = craters[i];
        if (!c || c.graded) continue;
        const d = Math.hypot(cx - c.cx, cy - c.cy);
        const rimOuter = c.radius + (c.rimBuffer ?? DEFAULT_RIM_BUFFER);
        if (d >= rimOuter + minOffset && d <= rimOuter + maxOffset) {
            return true;
        }
    }
    return false;
}