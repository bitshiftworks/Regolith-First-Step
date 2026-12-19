export const ROVER_TUNING = Object.freeze({
    batteryCapacityPct: 100,
    nominalBatteryKwh: 1,
    travelDrainPctPerSimSecond: 0.3,
    loadDrainMultiplier: 0.5,
    dispatchReservePct: 5,
    minimumReturnReservePct: 20,
    returnSafetyBufferPct: 5,
    colonyPowerReservePct: 15,
    minimumColonyPowerReserveKwh: 0.1,
    strandedRecoveryChargePct: 5,
    dockChargeRatePctPerSimSecond: 4,
    fastChargeRatePctPerSimSecond: 10,
});

const ROVER_STATES = new Set([
    'IDLE', 'RECHARGING', 'MOVING', 'SCANNING', 'RETURNING', 'HAULING',
    'HAULING_OUT', 'LOADING_POD', 'HAULING_BACK', 'RES_TO_PICKUP',
    'RES_LOADING', 'RES_TO_DROPOFF', 'RES_UNLOADING', 'STRANDED', 'FAULT',
]);

export function normalizeDockedRoverState(rover) {
    if (!ROVER_STATES.has(rover.state) &&
        (rover.dockedBuildingId || rover.state === 'DOCKED' || !rover.state)) {
        rover.state = rover.batteryPct >= ROVER_TUNING.batteryCapacityPct ? 'IDLE' : 'RECHARGING';
    }
}
