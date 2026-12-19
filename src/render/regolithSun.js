export const REGOLITH_LIGHT_MODES = Object.freeze({
    SWEEPING: 'Sweeping',
    FIXED: 'Fixed Raking',
    FLAT: 'Flat 2D',
});

export const POLAR_360_CYCLE_SOL_HOURS = 14 * 24;
export const EARTHSHINE_AMBIENT = 0.10;
export const FAR_SIDE_NIGHT_AMBIENT = 0.03;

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

export function getSunDirection({ site, simClock = 0, solarHours = 0, mode } = {}) {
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
        const clockHours = Number.isFinite(solarHours) ? solarHours : (Number(simClock) || 0) / 3600;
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

    const cycle = 96;
    const clockHours = Number.isFinite(solarHours) ? solarHours : (Number(simClock) || 0) / 3600;
    const phase = ((clockHours % cycle) + cycle) % cycle / cycle;
    const daylight = phase < 0.5;
    const arcPhase = daylight ? phase / 0.5 : 0;
    const elevation = daylight
        ? (35 + 10 * Math.sin(arcPhase * Math.PI)) * Math.PI / 180
        : 0;
    const azimuth = daylight
        ? -Math.PI * 0.82 + arcPhase * Math.PI * 1.64
        : 0;

    if (!daylight) {
        return normalizeVector(0, 0, -0.02);
    }
    return normalizeVector(
        Math.cos(azimuth) * Math.cos(elevation),
        Math.sin(azimuth) * Math.cos(elevation),
        Math.sin(elevation)
    );
}

export function getSunAmbient({ site, simClock = 0, solarHours = 0, mode } = {}) {
    const sun = getSunDirection({ site, simClock, solarHours, mode });
    const siteId = normalizeSite(site);
    if (sun.z > 0.05) return 0.24;
    if (siteId === 'mid-latitudes-mare') return EARTHSHINE_AMBIENT;
    if (siteId === 'far-side-basin') return FAR_SIDE_NIGHT_AMBIENT;
    return 0.24;
}

export function getSunShadowVector({ site, simClock = 0, solarHours = 0, mode, distance = 1 } = {}) {
    const sun = getSunDirection({ site, simClock, solarHours, mode });
    const length = Math.hypot(sun.x, sun.y) || 1;
    const factor = distance / length;
    return {
        x: -sun.x * factor,
        y: -sun.y * factor,
        angle: Math.atan2(-sun.y, -sun.x),
    };
}
