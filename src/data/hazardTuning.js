export const HAZARD_TUNING = Object.freeze({
    FLARE_CLEAR_GAP_MIN_SEC: 900,
    FLARE_CLEAR_GAP_MAX_SEC: 1200,
    FLARE_WARNING_DURATION_SEC: 45,
    FLARE_BASE_STORM_DURATION_SEC: 35,
    FLARE_STORM_DURATION_PER_SURVIVED_SEC: 5,
    FLARE_MAX_STORM_DURATION_SEC: 55,
    FLARE_INTENSITY_PER_SURVIVED: 0.22,
    FLARE_MAX_INTENSITY: 2.4,
    UNSHIELDED_STRUCTURE_WEAR_MIN: 12,
    UNSHIELDED_STRUCTURE_WEAR_MAX: 20,
    SURGE_TRIP_BASE_CHANCE: 0.55,
    SURGE_TRIP_PER_INTENSITY: 0.25,
    SURGE_TRIP_MAX_CHANCE: 0.92,
    ACTIVE_STORM_WEAR_PER_SIM_SECOND: 0.42,
    RADIATION_AUDIO_CUE_INTERVAL_SEC: 11.5,
    MICROMETEORITE_INTERVAL_MIN_SEC: 240,
    MICROMETEORITE_INTERVAL_MAX_SEC: 360,
    MICROMETEORITE_CONDITION_WEAR_MIN: 8,
    MICROMETEORITE_CONDITION_WEAR_MAX: 14,
    MICROMETEORITE_LOCAL_TRIP_CHANCE: 0.1,
    MICROMETEORITE_ALERT_DURATION_SEC: 8,
    AUTO_SET_SPEED_TO_ONE_ON_WARNING: true,
    CME_TRIP_ELIGIBLE_TYPES: Object.freeze([
        'sinterer',
        'hydroponics',
        'scrubber',
        'substation',
        'comms_relay',
        'landing_pad',
        'maintenance_bay',
        'launch_complex',
    ]),
    MICROMETEORITE_TRIP_ELIGIBLE_TYPES: Object.freeze([
        'sinterer',
        'substation',
        'silo',
        'water_tank',
        'o2_tank',
        'rover_garage',
        'comms_relay',
        'landing_pad',
        'maintenance_bay',
        'launch_complex',
    ]),
});

/**
 * @param {number} minSeconds
 * @param {number} maxSeconds
 * @returns {number}
 */
export function randomHazardInterval(minSeconds, maxSeconds) {
    return minSeconds + Math.random() * (maxSeconds - minSeconds);
}
