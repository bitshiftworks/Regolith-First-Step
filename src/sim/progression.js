/* ===================================================================
   V2 PROGRESSION PACING, AUTO-PERIMETER SCALING & CRATER GRADING
   Single source of truth for Tier 1-5 targets and Tier 4+ earthworks.
   =================================================================== */

import { MAX_PERIMETER_TIER, clampPerimeterTier } from './mapBounds.js';
import {
    MAX_GRADABLE_RADIUS,
    CRATER_GRADE_MIN_TIER,
    canGradeCrater,
} from './craters.js';

export const TIER_TARGETS = Object.freeze({
    tier1: {
        revealPct: 50,
        positiveHours: 48,
        unlocksPerimeterTier: 2,
    },
    tier2: {
        colonists: 4,
        closedLoopHours: 96,
        storageRequired: 1,
        unlocksPerimeterTier: 3,
    },
    tier3: {
        colonists: 6,
        linkedRoads: 15,
        stableHours: 96,
        unlocksPerimeterTier: 4,
    },
    tier4: {
        colonists: 8,
        revealPct: 65,
        flaresSurvived: 3,
        regolith: 1000,
        ice: 400,
        water: 250,
        unlocksPerimeterTier: 5,
    },
});

export const CRATER_GRADE_CONFIG = Object.freeze({
    minTier: CRATER_GRADE_MIN_TIER,
    maxRadius: MAX_GRADABLE_RADIUS,
    regolithCost: 65,
    durationSec: 6.0,
});

/**
 * Computes the perimeter clearance tier (1..5) earned from completed milestones.
 * 0 done -> T1 (20x20), T1 -> T2 (30x30), T2 -> T3 (40x40), T3 -> T4 (50x50), T4 -> T5 (60x60).
 */
export function getEarnedPerimeterTier(completedIds = []) {
    const done = new Set(Array.isArray(completedIds) ? completedIds : []);
    let tier = 1;
    if (done.has('tier1')) tier = Math.max(tier, TIER_TARGETS.tier1.unlocksPerimeterTier);
    if (done.has('tier2')) tier = Math.max(tier, TIER_TARGETS.tier2.unlocksPerimeterTier);
    if (done.has('tier3')) tier = Math.max(tier, TIER_TARGETS.tier3.unlocksPerimeterTier);
    if (done.has('tier4')) tier = Math.max(tier, TIER_TARGETS.tier4.unlocksPerimeterTier);
    return clampPerimeterTier(Math.min(MAX_PERIMETER_TIER, tier));
}

/**
 * Evaluates Tier 1-4 infrastructure, storage, and road prerequisites from live builder state.
 */
export function evaluateTierLogistics(builder, logisticsStats = null) {
    const structures = Array.isArray(builder && builder.structures) ? builder.structures : [];
    const res = (builder && builder.resources) || {};
    const ls = (builder && builder.lifeSupport) || {};

    const isOnline = (s) => Boolean(s && !s.surgeDamaged && !s.understaffed && !s.lowVoltage);

    const activeSolar = structures.some((s) => s.type === 'solar' && !s.surgeDamaged && !s.understaffed);
    const activeBattery = structures.some((s) => s.type === 'battery' && !s.surgeDamaged);
    const activeScrubber = structures.some((s) => s.type === 'scrubber' && isOnline(s));
    const activeHydro = structures.some(
        (s) => (s.type === 'hydroponics' || s.type === 'ag_hangar') && isOnline(s)
    );

    const hasSilo = structures.some((s) => s.type === 'silo' && !s.surgeDamaged);
    const hasWaterTank = structures.some((s) => s.type === 'water_tank' && !s.surgeDamaged);
    const hasO2Tank = structures.some((s) => s.type === 'o2_tank' && !s.surgeDamaged);
    const storageBuiltCount = structures.filter(
        (s) =>
            (s.type === 'silo' || s.type === 'water_tank' || s.type === 'o2_tank') &&
            !s.surgeDamaged
    ).length;

    const relayBuilt = structures.some((s) => s.type === 'comms_relay' && isOnline(s));
    const connectedRoads =
        logisticsStats && typeof logisticsStats.connectedRoads === 'number'
            ? logisticsStats.connectedRoads
            : Array.isArray(builder && builder.roads)
                ? builder.roads.length
                : 0;

    const zeroWarnings =
        !ls.lowO2Warned &&
        !ls.lowFoodWarned &&
        !ls.hypoxiaActive &&
        !ls.starvationActive &&
        !ls.hypothermiaActive &&
        !res.brownout;

    const tier2CoreReady =
        activeSolar &&
        activeBattery &&
        activeScrubber &&
        activeHydro &&
        storageBuiltCount >= TIER_TARGETS.tier2.storageRequired &&
        !res.brownout;

    const tier3GridReady =
        relayBuilt &&
        hasSilo &&
        hasWaterTank &&
        hasO2Tank &&
        connectedRoads >= TIER_TARGETS.tier3.linkedRoads &&
        res.powerNetKw >= 0 &&
        res.o2NetPerHr >= 0 &&
        zeroWarnings;

    return {
        activeSolar,
        activeBattery,
        activeScrubber,
        activeHydro,
        hasSilo,
        hasWaterTank,
        hasO2Tank,
        storageBuiltCount,
        relayBuilt,
        connectedRoads,
        zeroWarnings,
        tier2CoreReady,
        tier3GridReady,
    };
}

/**
 * Evaluates whether a crater tile can be graded right now and returns UI-ready status text.
 */
export function getCraterGradeStatus(crater, builder) {
    if (!crater || crater.graded) {
        return { eligible: false, state: 'CLEAR', reason: '' };
    }
    const activeTier = (builder && builder.activeTier) || 1;
    const jobs = Array.isArray(builder && builder.craterGradeJobs) ? builder.craterGradeJobs : [];
    const activeJob = jobs.find((j) => j.craterId === crater.id);
    if (activeJob) {
        return {
            eligible: false,
            state: 'IN_PROGRESS',
            progress: activeJob.progress || 0,
            reason: `Grading crater (${Math.round((activeJob.progress || 0) * 100)}%)...`,
        };
    }
    if (activeTier < CRATER_GRADE_CONFIG.minTier) {
        return {
            eligible: false,
            state: 'LOCKED_TIER',
            reason: `Heavy Crater Grading unlocks at Tier ${CRATER_GRADE_CONFIG.minTier} (50×50).`,
        };
    }
    if (crater.radius > CRATER_GRADE_CONFIG.maxRadius) {
        return {
            eligible: false,
            state: 'TOO_LARGE',
            reason: `Impact basin too deep (R=${crater.radius.toFixed(1)} > ${CRATER_GRADE_CONFIG.maxRadius}). Route roads around rim.`,
        };
    }
    if (!canGradeCrater(crater, activeTier)) {
        return { eligible: false, state: 'BLOCKED', reason: 'Crater cannot be graded.' };
    }
    const reg = (builder && builder.resources && builder.resources.regolith) || 0;
    return {
        eligible: true,
        canAfford: reg >= CRATER_GRADE_CONFIG.regolithCost,
        cost: CRATER_GRADE_CONFIG.regolithCost,
        state: 'READY',
        reason: `Grade & backfill crater (R=${crater.radius.toFixed(1)}) into flat buildable regolith.`,
    };
}