export const REGOLITH_LIGHT_MODES = Object.freeze({
    SWEEPING: 'Sweeping',
    FIXED: 'Fixed Raking',
    FLAT: 'Flat 2D',
});

export const POLAR_360_CYCLE_SOL_HOURS = 14 * 24;
export const EARTHSHINE_AMBIENT = 0.12;
export const FAR_SIDE_NIGHT_AMBIENT = 0;
const LUNAR_CYCLE_HOURS = 96;
const TWILIGHT_BUFFER_HOURS = 4;
const NIGHT_ELEVATION = -2 * Math.PI / 180;
const DAY_AMBIENT = 0.24;

function normalizeMode(mode) {
    if (mode === REGOLITH_LIGHT_MODES.FIXED) return REGOLITH_LIGHT_MODES.FIXED;
    if (mode === REGOLITH_LIGHT_MODES.FLAT) return REGOLITH_LIGHT_MODES.FLAT;
    return REGOLITH_LIGHT_MODES.SWEEPING;
}

function normalizeSite(site) {
    if (!site) return 'south-pole-rim';
    const value = String(site.id || site.code || site || '').toLowerCase();
    if (value.includes('mare') || value.includes('lz-02') || value === 'lz-02') {
        return 'mid-latitudes-mare';
    }
    if (value.includes('far') || value.includes('basin') || value.includes('lz-03') || value === 'lz-03') {
        return 'far-side-basin';
    }
    return 'south-pole-rim';
}

function normalizeVector(x, y, z) {
    const length = Math.hypot(x, y, z) || 1;
    return { x: x / length, y: y / length, z: z / length };
}

function smoothstep(edge0, edge1, value) {
    const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
}

function getClockHours(solarHours, simClock) {
    return Number.isFinite(solarHours) ? solarHours : (Number(simClock) || 0) / 3600;
}

function getLunarPhase(clockHours) {
    return ((clockHours % LUNAR_CYCLE_HOURS) + LUNAR_CYCLE_HOURS) % LUNAR_CYCLE_HOURS
        / LUNAR_CYCLE_HOURS;
}

export function getTwilightFactor({ site, simClock = 0, solarHours = null } = {}) {
    if (normalizeSite(site) === 'south-pole-rim') return 1;
    const phaseHours = getLunarPhase(getClockHours(solarHours, simClock)) * LUNAR_CYCLE_HOURS;
    const dawnHours = phaseHours <= LUNAR_CYCLE_HOURS / 2
        ? phaseHours
        : phaseHours - LUNAR_CYCLE_HOURS;
    if (phaseHours < TWILIGHT_BUFFER_HOURS ||
        phaseHours > LUNAR_CYCLE_HOURS - TWILIGHT_BUFFER_HOURS) {
        return smoothstep(-TWILIGHT_BUFFER_HOURS, TWILIGHT_BUFFER_HOURS, dawnHours);
    }
    if (phaseHours <= LUNAR_CYCLE_HOURS / 2 - TWILIGHT_BUFFER_HOURS) return 1;
    if (phaseHours < LUNAR_CYCLE_HOURS / 2 + TWILIGHT_BUFFER_HOURS) {
        return 1 - smoothstep(
            LUNAR_CYCLE_HOURS / 2 - TWILIGHT_BUFFER_HOURS,
            LUNAR_CYCLE_HOURS / 2 + TWILIGHT_BUFFER_HOURS,
            phaseHours
        );
    }
    return 0;
}

export function getSunDirection({ site, simClock = 0, solarHours = null, mode } = {}) {
    const siteId = normalizeSite(site);
    const safeMode = normalizeMode(mode);
    const surfaceSun = site?.surfaceTheme?.sunVec || (
        siteId === 'far-side-basin'
            ? { x: 0.88, y: 0.47 }
            : siteId === 'mid-latitudes-mare'
                ? { x: 0.72, y: 0.69 }
                : { x: 0.84, y: 0.54 }
    );

    if (safeMode === REGOLITH_LIGHT_MODES.FIXED) {
        const azimuth = Math.atan2(-surfaceSun.y, -surfaceSun.x);
        const elevation = siteId === 'south-pole-rim' ? 14 * Math.PI / 180 : 38 * Math.PI / 180;
        return normalizeVector(
            Math.cos(azimuth) * Math.cos(elevation),
            Math.sin(azimuth) * Math.cos(elevation),
            Math.sin(elevation)
        );
    }

    if (safeMode === REGOLITH_LIGHT_MODES.FLAT) {
        return normalizeVector(-surfaceSun.x, -surfaceSun.y, 0.55);
    }

    if (siteId === 'south-pole-rim') {
        const cycle = POLAR_360_CYCLE_SOL_HOURS;
        const clockHours = getClockHours(solarHours, simClock);
        const phase = ((clockHours % cycle) + cycle) % cycle / cycle;
        const azimuth = phase * Math.PI * 2;
        const elevationPhase = 0.5 + 0.5 * Math.sin(phase * Math.PI * 2);
        const elevation = (10 + elevationPhase * 8) * Math.PI / 180;
        return normalizeVector(
            Math.cos(azimuth) * Math.cos(elevation),
            Math.sin(azimuth) * Math.cos(elevation),
            Math.sin(elevation)
        );
    }

    const clockHours = getClockHours(solarHours, simClock);
    const phase = getLunarPhase(clockHours);
    const daylightFactor = getTwilightFactor({ site, solarHours: clockHours });
    const daytimeProgress = Math.min(1, phase * 2);
    const daytimeElevation = (35 + 10 * Math.sin(daytimeProgress * Math.PI)) * Math.PI / 180;
    const elevation = NIGHT_ELEVATION
        + (daytimeElevation - NIGHT_ELEVATION) * daylightFactor;
    const azimuth = phase < 0.5
        ? -Math.PI * 0.82 + smoothstep(0, 1, phase * 2) * Math.PI * 1.64
        : Math.PI * 0.82 + smoothstep(0, 1, (phase - 0.5) * 2) * Math.PI * 0.36;

    return normalizeVector(
        Math.cos(azimuth) * Math.cos(elevation),
        Math.sin(azimuth) * Math.cos(elevation),
        Math.sin(elevation)
    );
}

export function getSunAmbient({ site, simClock = 0, solarHours = null, mode } = {}) {
    const siteId = normalizeSite(site);
    if (siteId === 'south-pole-rim') return DAY_AMBIENT;
    const nightAmbient = siteId === 'mid-latitudes-mare'
        ? EARTHSHINE_AMBIENT
        : FAR_SIDE_NIGHT_AMBIENT;
    const daylightFactor = getTwilightFactor({ site, simClock, solarHours });
    return nightAmbient + (DAY_AMBIENT - nightAmbient) * daylightFactor;
}

export function getSunShadowVector({ site, simClock = 0, solarHours = null, mode, distance = 1 } = {}) {
    const sun = getSunDirection({ site, simClock, solarHours, mode });
    const length = Math.hypot(sun.x, sun.y) || 1;
    const factor = distance / length;
    return {
        x: -sun.x * factor,
        y: -sun.y * factor,
        angle: Math.atan2(-sun.y, -sun.x),
    };
}
