const STREAK_KEY = 'regolith_std_fail_streak';
const ASSIST_KEY = 'regolith_assist_enabled';

const shownThisRun = new Set();

export function isStandardMode(GameState) {
    const site = GameState.committedSite;
    return Boolean(!site || site.difficultyKey === 'standard');
}

export function isAssistEnabled(GameState) {
    if (GameState && !isStandardMode(GameState)) return false;
    return localStorage.getItem(ASSIST_KEY) === '1';
}

export function setAssistEnabled(enabled) {
    localStorage.setItem(ASSIST_KEY, enabled ? '1' : '0');
    if (enabled) resetFailureStreak();
}

export function getFailureStreak() {
    return parseInt(localStorage.getItem(STREAK_KEY) || '0', 10) || 0;
}

export function resetFailureStreak() {
    localStorage.setItem(STREAK_KEY, '0');
}

export function resetRunHints() {
    shownThisRun.clear();
}

export function recordMissionFailure(GameState) {
    if (!isStandardMode(GameState) || isAssistEnabled(GameState)) return 0;
    const next = getFailureStreak() + 1;
    localStorage.setItem(STREAK_KEY, String(next));
    return next;
}

export function shouldOfferAssist(GameState) {
    return isStandardMode(GameState) && !isAssistEnabled(GameState) && getFailureStreak() >= 3;
}

function fireHint(GameState, id, title, body, tone = 'cyan', onSlowdown = null) {
    if (shownThisRun.has(id)) return;
    shownThisRun.add(id);
    if (typeof onSlowdown === 'function') onSlowdown();
    GameState.showToast(`MISSION ASSIST · ${title}`, body, tone, 6.0);
}

/**
 * Call once per second (or throttled) during Prologue / Hunker / Builder.
 * Pass `onSlowdown` to drop builder speed to 0.5x when a hint fires.
 */
export function tickAssistHints(GameState, onSlowdown = null) {
    if (!isAssistEnabled(GameState)) return;

    const p = GameState.prologue;
    const h = GameState.hunker;
    const astro = GameState.astronaut;

    // --- PROLOGUE / EVA TIPS ---
    if (p && !p.completed) {
        fireHint(
            GameState,
            'prologue_start',
            'PRIORITY 1: BOTS & WRECKAGE',
            'Repair the bots first, then scan the wreckage to find the part to fix the High-Gain Comms.',
            'cyan',
            onSlowdown
        );

        if (p.commsFixed) {
            fireHint(
                GameState,
                'prologue_comms',
                'CALL EARTH RESUPPLY',
                'High-Gain Comms online! Call for Earth Resupply now, and scan the rest of the wreckage while you wait to start with extra parts.',
                'emerald',
                onSlowdown
            );
        }
    }

    if (astro && h && !h.astronautInside) {
        if (astro.suitPower <= 35 || astro.suitO2 <= 35) {
            fireHint(
                GameState,
                'eva_low',
                'EVA SUIT CRITICAL',
                'Return to the Lander immediately to recharge your EVA suit power & O2 — or you will die out there.',
                'amber',
                onSlowdown
            );
        }
    }

    // --- BASE BUILDER TIPS ---
    const b = GameState.builder;
    if (b && Array.isArray(b.structures) && b.structures.length > 0) {
        if (b.solarFlare && b.solarFlare.state === 'WARNING') {
            fireHint(
                GameState,
                'builder_flare',
                'SOLAR STORM INBOUND',
                'Toggle SAFE MODE before the CME hits to shield your grid and shelter active rovers.',
                'amber',
                onSlowdown
            );
        }
    }
}