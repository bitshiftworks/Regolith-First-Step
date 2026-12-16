/* ===================================================================
   V2 MAP BOUNDS — IMMUTABLE 60x60 WORLD WITH TIER-CLAMPED PERIMETER
   =================================================================== */

export const WORLD_SIZE = 60;
export const WORLD_CENTER = 30;
export const MAX_PERIMETER_TIER = 5;

export function clampPerimeterTier(tier) {
    return Math.max(1, Math.min(MAX_PERIMETER_TIER, Math.floor(Number(tier) || 1)));
}

/**
 * Returns inclusive active coordinate bounds for Tier 1..5:
 * T1: 20x20 (20..39)
 * T2: 30x30 (15..44)
 * T3: 40x40 (10..49)
 * T4: 50x50 (5..54)
 * T5: 60x60 (0..59)
 */
export function getActiveBounds(tier) {
    const t = clampPerimeterTier(tier);
    const size = 10 + t * 10;
    const half = size / 2;
    return {
        tier: t,
        min: WORLD_CENTER - half,
        max: WORLD_CENTER + half - 1,
        size,
    };
}

export function isValidWorldTile(col, row) {
    return col >= 0 && col < WORLD_SIZE && row >= 0 && row < WORLD_SIZE;
}

export function isTileInBounds(col, row, tier) {
    const { min, max } = getActiveBounds(tier);
    return col >= min && col <= max && row >= min && row <= max;
}

export function isFootprintInBounds(col, row, w = 1, h = 1, tier = 1) {
    const { min, max } = getActiveBounds(tier);
    return (
        col >= min &&
        row >= min &&
        col + w - 1 <= max &&
        row + h - 1 <= max
    );
}

/**
 * Returns the first perimeter tier (1..5) that unlocks a given world tile.
 * Used during single-pass 60x60 world seeding for ring-scaled craters & deposits.
 */
export function getTileUnlockTier(col, row) {
    for (let t = 1; t <= MAX_PERIMETER_TIER; t++) {
        if (isTileInBounds(col, row, t)) return t;
    }
    return MAX_PERIMETER_TIER;
}