import { LANDING_ZONES, HUNKER_SITE_PROFILES } from '../data/config.js';
import { AudioFX } from '../audio/audio.js';
import { MissionArchive } from '../sim/archive.js';
import { GameState } from '../sim/state.js';
import { ActiveSave } from '../sim/save.js';
import { PrologueEngine } from './prologue.js';
import { getTwilightFactor } from '../render/regolithSun.js';

import { isAssistEnabled, tickAssistHints } from '../sim/hints.js';

let hintTimer = 0;

/* ===================================================================
5B. PHASE 3B ENGINE: HUNKER_DOWN SURVIVAL & SUPPLY POD LANDING
=================================================================== */
export const HunkerDownEngine = (function createHunkerDownEngine() {
    // 72 simulated hours paced at ~55 real-world seconds at 1x speed (~45% slower for smooth EVA & rationing)
    const HOURS_PER_REAL_SEC = 72.0 / 55.0;
    const POD_LZ = { x: -165, y: -108 }; // Default drop zone NW of Lander when no beacon is placed
    let hoverEvaTarget = null; // 'dust' | 'beacon' | 'airlock' | null
    let hoverWorldPos = null;
    let evaSparkTimer = 0;

    function getProfile() {
        const site = GameState.committedSite || LANDING_ZONES[0];
        return (
            HUNKER_SITE_PROFILES[site.id] || HUNKER_SITE_PROFILES['south-pole-rim']
        );
    }

    function getTheme() {
        const site = GameState.committedSite || LANDING_ZONES[0];
        return site.surfaceTheme;
    }

    function isInCrater(wx, wy, pad = 12) {
        const craters = PrologueEngine.getCraters ? PrologueEngine.getCraters() : [];
        return craters.some((c) => Math.hypot(wx - c.x, wy - c.y) < c.r + pad);
    }

    function resetForSite(site) {
        const h = GameState.hunker;
        const p = GameState.prologue;
        const astro = p.astronaut;
        const payload = GameState.manifest.lockedPayload || GameState.manifest.quantities || {};

        h.hoursTotal = 72;
        h.hoursRemaining = 72;
        h.speed = 1;
        h.power = 100;
        h.o2 = 100;
        h.cabinTemp = 20.0;
        h.switches = {
            heater: 'HIGH',
            comms: 'ACTIVE',
            scrubber: 'NORMAL',
        };

        // Preserve astronaut's live position from Prologue (do NOT snap inside!)
        astro.targetX = null;
        astro.targetY = null;
        astro.suitPower = Math.max(45, astro.suitPower || 100);
        astro.suitO2 = Math.max(45, astro.suitO2 || 100);
        p.activeRepairId = null;
        p.pendingRepairId = null;
        p.activeDebrisId = null;
        p.pendingDebrisId = null;
        if (PrologueEngine.syncLegacyDebrisFlags) PrologueEngine.syncLegacyDebrisFlags();

        h.astronautInside = Math.hypot(astro.x, astro.y) <= p.landerRadius;
        astro.isRecharging = h.astronautInside;

        const beaconObstacles = [
            ...(p.objects || []).map((o) => ({ x: o.x, y: o.y, r: 36 })),
            ...(p.debrisFields || []).map((d) => ({ x: d.x, y: d.y, r: 34 })),
        ];
        const randomBeacon = PrologueEngine.findValidSpawn
            ? PrologueEngine.findValidSpawn({
                minRadius: 130,
                maxRadius: 255,
                clearance: 36,
                obstacles: beaconObstacles,
            })
            : { x: -175, y: 125 };

        h.panelDust = 0;
        h.brushProgress = 0;
        h.beaconPlaced = false;
        h.beaconX = null;
        h.beaconY = null;
        h.beaconAimMode = false;
        h.beaconSpot = {
            x: Math.round(randomBeacon.x * 10) / 10,
            y: Math.round(randomBeacon.y * 10) / 10,
        };

        const unscannedDebris = (p.debrisFields || []).filter((d) => !d.scavenged).length;
        if (unscannedDebris < 2 && (p.debrisFields || []).length < 7 && PrologueEngine.spawnAdditionalDebrisFields) {
            PrologueEngine.spawnAdditionalDebrisFields(2 - unscannedDebris, [
                { type: 'emergency-cell', label: 'RESERVE CELL' },
                { type: 'bot-parts', label: '+1 BOT PARTS' },
                { type: 'regolith', label: '+15t REGOLITH' },
            ]);
        }


        h.beaconProgress = 0;
        h.activeEvaTask = null;
        h.pendingEvaTask = null;
        h.hasDustFilters = (payload['dust-filters'] || 0) > 0;
        h.hasThermalBlankets = (payload['thermal-blankets'] || 0) > 0;

        h.status = 'SURVIVING';
        h.failCause = null;
        h.failReason = '';
        h.failHeadline = '';
        h.landingProgress = 0;
        h.podLanded = false;
        h.lowWarnPlayed = false;
        hoverEvaTarget = null;
        hoverWorldPos = null;
        computeRates();
        GameState.emit('HUNKER_UPDATED');
    }

    function computeRates() {
        const h = GameState.hunker;
        const prof = getProfile();
        const basePower = 0.18;
        const blanketMult = h.hasThermalBlankets ? 0.7 : 1.0;
        const heaterPower =
            (h.switches.heater === 'HIGH' ? 0.68 : 0.22) * prof.thermalMult * blanketMult;
        const commsPower =
            h.switches.comms === 'ACTIVE' ? 0.36 * prof.commsMult : 0.05;
        const scrubberPower = h.switches.scrubber === 'NORMAL' ? 0.26 : 0.09;

        // Lander auxiliary solar panels offset battery drain — drops as regolith dust builds up
        h.solarTricklePerHr = 0.48 * (1 - (h.panelDust / 100) * 0.92);

        h.powerDrainPerHr = Math.max(
            0.07,
            basePower + heaterPower + commsPower + scrubberPower - h.solarTricklePerHr
        );
        h.o2DrainPerHr = h.switches.scrubber === 'NORMAL' ? 0.78 : 1.12;
        return prof;
    }

    function toggleSwitch(name) {
        const h = GameState.hunker;
        if (h.status !== 'SURVIVING') return;

        if (name === 'heater') {
            h.switches.heater = h.switches.heater === 'HIGH' ? 'LOW' : 'HIGH';
        } else if (name === 'comms') {
            h.switches.comms = h.switches.comms === 'ACTIVE' ? 'STANDBY' : 'ACTIVE';
        } else if (name === 'scrubber') {
            h.switches.scrubber = h.switches.scrubber === 'NORMAL' ? 'ECO' : 'NORMAL';
        }

        computeRates();
        AudioFX.playSelect();
        GameState.emit('HUNKER_UPDATED');
    }

    function setSpeed(speedVal) {
        const h = GameState.hunker;
        if (![1, 2, 4].includes(speedVal)) return;
        h.speed = speedVal;
        AudioFX.playHover();
        GameState.emit('HUNKER_UPDATED');
    }

    function commandEvaTask(task, options) {
        const opts = options || {};
        const h = GameState.hunker;
        const astro = GameState.prologue.astronaut;
        if (h.status !== 'SURVIVING') return;

        if (task === 'debris') {
            PrologueEngine.commandGoToDebris(opts.debris || null);
            return;
        }
        GameState.prologue.activeDebrisId = null;
        GameState.prologue.pendingDebrisId = null;
        if (PrologueEngine.syncLegacyDebrisFlags) PrologueEngine.syncLegacyDebrisFlags();

        if (task === 'airlock') {
            h.beaconAimMode = false;
            h.activeEvaTask = null;
            h.pendingEvaTask = 'airlock';
            astro.targetX = 0;
            astro.targetY = 76;
            PrologueEngine.pushRipple(0, 76, '#22D3EE');
            AudioFX.playStepTap();
            GameState.emit('HUNKER_UPDATED');
            return;
        }

        if (task === 'dust') {
            h.beaconAimMode = false;
            if (h.panelDust < 5) {
                GameState.showToast(
                    'LANDER SOLAR PANELS CLEAN',
                    'Photovoltaic wings have minimal regolith dust right now. Wait until dust accumulates before brushing.',
                    'emerald',
                    3.5
                );
                AudioFX.playHover();
                return;
            }
            const dist = Math.hypot(astro.x - h.panelSpot.x, astro.y - h.panelSpot.y);
            if (dist <= 62) {
                astro.targetX = null;
                astro.targetY = null;
                astro.facing = Math.atan2(-46 - astro.y, 0 - astro.x);
                h.activeEvaTask = 'dust';
                h.pendingEvaTask = null;
                AudioFX.playSelect();
            } else {
                astro.targetX = h.panelSpot.x;
                astro.targetY = h.panelSpot.y;
                h.activeEvaTask = null;
                h.pendingEvaTask = 'dust';
                PrologueEngine.pushRipple(h.panelSpot.x, h.panelSpot.y, '#F59E0B');
                AudioFX.playStepTap();
            }
            GameState.emit('HUNKER_UPDATED');
            return;
        }

        if (task === 'beacon') {
            if (h.beaconPlaced) {
                h.beaconAimMode = false;
                GameState.showToast(
                    'LANDING BEACON ACTIVE',
                    'Guidance transponder is already transmitting — incoming pod will touch down directly on your beacon.',
                    'emerald',
                    3.5
                );
                AudioFX.playHover();
                return;
            }
            if (opts.fromPanel && !h.beaconAimMode) {
                h.beaconAimMode = true;
                AudioFX.playSelect();
                GameState.showToast(
                    'TAP FLAT GROUND TO PLACE BEACON',
                    'Tap any open flat lunar ground outside craters around the Lander to plant your Landing Beacon, or tap PLANT LANDING BEACON again for the highlighted site.',
                    'cyan',
                    4.5
                );
                GameState.emit('HUNKER_UPDATED');
                return;
            }
            h.beaconAimMode = false;
            const dist = Math.hypot(astro.x - h.beaconSpot.x, astro.y - h.beaconSpot.y);
            if (dist <= 68) {
                astro.targetX = null;
                astro.targetY = null;
                astro.facing = Math.atan2(h.beaconSpot.y - astro.y, h.beaconSpot.x - astro.x);
                h.activeEvaTask = 'beacon';
                h.pendingEvaTask = null;
                AudioFX.playSelect();
            } else {
                const angle = Math.atan2(astro.y - h.beaconSpot.y, astro.x - h.beaconSpot.x);
                astro.targetX = h.beaconSpot.x + Math.cos(angle) * 26;
                astro.targetY = h.beaconSpot.y + Math.sin(angle) * 26;
                h.activeEvaTask = null;
                h.pendingEvaTask = 'beacon';
                PrologueEngine.pushRipple(h.beaconSpot.x, h.beaconSpot.y, '#22D3EE');
                AudioFX.playStepTap();
            }
            GameState.emit('HUNKER_UPDATED');
        }
    }

    function findEvaTargetAtWorld(wx, wy) {
        const h = GameState.hunker;
        // Lander solar panel wings sit just north of the Lander hull
        if (
            Math.hypot(wx - h.panelSpot.x, wy - (h.panelSpot.y + 8)) <= 48 ||
            (Math.abs(wx) <= 60 && wy >= -76 && wy <= -24)
        ) {
            return 'dust';
        }
        // Generous touch target around beacon ring AND its "TAP FLAT GROUND TO PLACE BEACON" pill below it
        if (
            Math.hypot(wx - h.beaconSpot.x, wy - h.beaconSpot.y) <= 72 ||
            (Math.abs(wx - h.beaconSpot.x) <= 98 &&
                wy >= h.beaconSpot.y + 18 &&
                wy <= h.beaconSpot.y + 64)
        ) {
            return 'beacon';
        }
        if (Math.hypot(wx, wy) <= 46) {
            return 'airlock';
        }
        return null;
    }

    function handleTap(sx, sy) {
        const h = GameState.hunker;
        if (h.status !== 'SURVIVING') return;

        const wPos = PrologueEngine.screenToWorld(sx, sy);

        // If player armed beacon placement mode, tapping open flat regolith outside craters sets the beacon coordinates
        if (h.beaconAimMode && !h.beaconPlaced) {
            const clampedSpot = PrologueEngine.clampWalkWorld(wPos.x, wPos.y);
            const dLander = Math.hypot(clampedSpot.x, clampedSpot.y);
            if (dLander < 66) {
                const a = dLander > 0.1 ? Math.atan2(clampedSpot.y, clampedSpot.x) : Math.PI * 0.75;
                clampedSpot.x = Math.cos(a) * 76;
                clampedSpot.y = Math.sin(a) * 76;
            }
            if (isInCrater(clampedSpot.x, clampedSpot.y, 12)) {
                AudioFX.playAlert();
                PrologueEngine.pushRipple(clampedSpot.x, clampedSpot.y, '#EF4444');
                GameState.showToast(
                    'UNEVEN CRATER SLOPE · UNSAFE LZ',
                    'Supply pod landing legs require level regolith. Tap flat ground outside crater rims to plant the beacon.',
                    'amber',
                    4.2
                );
                return;
            }
            h.beaconSpot = {
                x: Math.round(clampedSpot.x * 10) / 10,
                y: Math.round(clampedSpot.y * 10) / 10,
            };
            commandEvaTask('beacon');
            return;
        }

        const hit = findEvaTargetAtWorld(wPos.x, wPos.y);
        if (hit) {
            commandEvaTask(hit);
            return;
        }

        const hitDebris = PrologueEngine.findDebrisAtWorld
            ? PrologueEngine.findDebrisAtWorld(wPos.x, wPos.y)
            : null;
        if (hitDebris && !hitDebris.scavenged) {
            PrologueEngine.commandGoToDebris(hitDebris);
            return;
        }

        const clamped = PrologueEngine.clampWalkWorld(wPos.x, wPos.y);
        const astro = GameState.prologue.astronaut;
        astro.targetX = clamped.x;
        astro.targetY = clamped.y;
        h.activeEvaTask = null;
        h.pendingEvaTask = null;
        GameState.prologue.activeDebrisId = null;
        GameState.prologue.pendingDebrisId = null;
        if (PrologueEngine.syncLegacyDebrisFlags) PrologueEngine.syncLegacyDebrisFlags();
        PrologueEngine.pushRipple(clamped.x, clamped.y, '#22D3EE');
        AudioFX.playStepTap();
        GameState.emit('HUNKER_UPDATED');
    }

    function handleHover(sx, sy) {
        const h = GameState.hunker;
        if (h.status !== 'SURVIVING') {
            hoverEvaTarget = null;
            hoverWorldPos = null;
            return;
        }
        const wPos = PrologueEngine.screenToWorld(sx, sy);
        hoverWorldPos = wPos;
        const hoveredDebris = PrologueEngine.findDebrisAtWorld
            ? PrologueEngine.findDebrisAtWorld(wPos.x, wPos.y)
            : null;
        GameState.prologue.hoverObjectId = hoveredDebris && !hoveredDebris.scavenged ? hoveredDebris.id : null;
        const next = findEvaTargetAtWorld(wPos.x, wPos.y);
        if (next !== hoverEvaTarget) {
            hoverEvaTarget = next;
            if (next) AudioFX.playHover();
        }
    }

    function triggerFailure(cause, headline, reason) {
        const h = GameState.hunker;
        h.status = 'FAILED';
        h.failCause = cause;
        h.failHeadline = headline;
        h.failReason = reason;
        h.activeEvaTask = null;
        h.pendingEvaTask = null;
        if (!GameState.runRecorded) {
            const site = GameState.committedSite || LANDING_ZONES[0];
            GameState.runRecorded = true;
            MissionArchive.recordRun({
                siteName: site.name,
                siteCode: site.code,
                difficulty: site.difficulty,
                outcome: `Failed: ${headline}`,
                isFailure: true,
                metSeconds: GameState.metSeconds,
                peakPopulation: 1,
                rocketsChartered: Math.max(1, GameState.rocketsChartered),
            });
            GameState.emit('ARCHIVE_UPDATED');
        }
        ActiveSave.clear();
        AudioFX.playAlert();
        GameState.emit('HUNKER_FAILED');
    }

    function update(dt) {
        const h = GameState.hunker;
        const p = GameState.prologue;
        const astro = p.astronaut;

        PrologueEngine.tickAmbientEffects(dt);

        hintTimer += dt;
        if (hintTimer >= 1.0) {
            hintTimer = 0;
            tickAssistHints(GameState);
        }

        if (h.status === 'SURVIVING') {
            // 1. Keep astronaut moveable & active during the 72-hour countdown
            const move = PrologueEngine.stepAstronautMovement(dt, 130);
            const prevInside = h.astronautInside;
            h.astronautInside = Math.hypot(astro.x, astro.y) <= p.landerRadius;
            astro.isRecharging = h.astronautInside;

            if (!prevInside && h.astronautInside) {
                GameState.showToast(
                    'AIRLOCK SEALED · LANDER LIFE SUPPORT',
                    'Astronaut back inside Lander perimeter. Suit reserves recharging; you may step out anytime for EVA maintenance.',
                    'emerald',
                    4.5
                );
                GameState.emit('HUNKER_UPDATED');
            }

            // Suit Power & O2 management (real-time dt so 2x/4x speed never unfairly drains EVA)
            if (h.astronautInside) {
                astro.suitPower = Math.min(100, astro.suitPower + dt * 32);
                astro.suitO2 = Math.min(100, astro.suitO2 + dt * 36);
            } else {
                const working = Boolean(h.activeEvaTask || p.activeDebrisId);
                const suitPwrDrain = working ? 3.2 : move.isMoving ? 2.5 : 1.5;
                const suitO2Drain = working ? 2.8 : move.isMoving ? 2.2 : 1.4;
                const assistMult = isAssistEnabled(GameState) ? 0.5 : 1.0;
                astro.suitPower = Math.max(0, astro.suitPower - suitPwrDrain * assistMult * dt);
                astro.suitO2 = Math.max(0, astro.suitO2 - suitO2Drain * assistMult * dt);

                if (astro.suitPower <= 0.1 || astro.suitO2 <= 0.1) {
                    astro.x = 0;
                    astro.y = 78;
                    astro.targetX = null;
                    astro.targetY = null;
                    h.activeEvaTask = null;
                    h.pendingEvaTask = null;
                    p.activeDebrisId = null;
                    p.pendingDebrisId = null;
                    if (PrologueEngine.syncLegacyDebrisFlags) PrologueEngine.syncLegacyDebrisFlags();
                    astro.suitPower = 45;
                    astro.suitO2 = 45;
                    h.astronautInside = true;
                    AudioFX.playAlert();
                    GameState.showToast(
                        'EMERGENCY TETHER RECALL',
                        'EVA suit depleted during countdown — safety tether pulled astronaut back to Lander airlock.',
                        'crimson',
                        5.5
                    );
                    GameState.emit('HUNKER_UPDATED');
                }
            }

            if (move.arrived && h.pendingEvaTask) {
                const task = h.pendingEvaTask;
                h.pendingEvaTask = null;
                if (task === 'dust' && h.panelDust >= 4) {
                    if (Math.hypot(astro.x - h.panelSpot.x, astro.y - h.panelSpot.y) <= 68) {
                        h.activeEvaTask = 'dust';
                        astro.facing = Math.atan2(-44 - astro.y, 0 - astro.x);
                        AudioFX.playSelect();
                    }
                } else if (task === 'beacon' && !h.beaconPlaced) {
                    if (Math.hypot(astro.x - h.beaconSpot.x, astro.y - h.beaconSpot.y) <= 70) {
                        h.activeEvaTask = 'beacon';
                        astro.facing = Math.atan2(h.beaconSpot.y - astro.y, h.beaconSpot.x - astro.x);
                        AudioFX.playSelect();
                    }
                }
                GameState.emit('HUNKER_UPDATED');
            }

            if (move.arrived && p.pendingDebrisId) {
                const targetDebris = (p.debrisFields || []).find((d) => d.id === p.pendingDebrisId);
                if (targetDebris && !targetDebris.scavenged) {
                    if (Math.hypot(astro.x - targetDebris.x, astro.y - targetDebris.y) <= targetDebris.interactRadius + 10) {
                        p.activeDebrisId = targetDebris.id;
                        astro.facing = Math.atan2(targetDebris.y - astro.y, targetDebris.x - astro.x);
                        AudioFX.playSelect();
                    }
                }
                p.pendingDebrisId = null;
                if (PrologueEngine.syncLegacyDebrisFlags) PrologueEngine.syncLegacyDebrisFlags();
                GameState.emit('HUNKER_UPDATED');
            }

            if (p.activeDebrisId && PrologueEngine.stepActiveDebrisSalvage) {
                PrologueEngine.stepActiveDebrisSalvage(dt);
            }

            // 2. Active EVA Tasks: Brush Lander Solar Panels or Plant Landing Beacon
            if (h.activeEvaTask === 'dust') {
                if (Math.hypot(astro.x - h.panelSpot.x, astro.y - h.panelSpot.y) > 78) {
                    h.activeEvaTask = null;
                } else {
                    h.brushProgress = Math.min(1, h.brushProgress + dt / 1.5);
                    h.panelDust = Math.max(0, h.panelDust - dt * 78);
                    evaSparkTimer += dt;
                    if (evaSparkTimer >= 0.16) {
                        evaSparkTimer = 0;
                        AudioFX.playRepairTick();
                        p.sparks.push({
                            x: (Math.random() - 0.5) * 48,
                            y: -46 + (Math.random() - 0.5) * 12,
                            vx: (Math.random() - 0.5) * 38,
                            vy: -12 - Math.random() * 24,
                            life: 0.25,
                            color: '#d6d1c7',
                        });
                    }
                    if (h.brushProgress >= 1 || h.panelDust <= 0.5) {
                        h.panelDust = 0;
                        h.brushProgress = 0;
                        h.activeEvaTask = null;
                        AudioFX.playObjectRestored();
                        GameState.showToast(
                            'LANDER SOLAR PANELS BRUSHED',
                            'Electrostatic dust cleared — auxiliary solar array back to peak output, lowering battery drain.',
                            'emerald',
                            4.8
                        );
                        GameState.emit('HUNKER_UPDATED');
                    }
                }
            } else if (h.activeEvaTask === 'beacon' && !h.beaconPlaced) {
                if (Math.hypot(astro.x - h.beaconSpot.x, astro.y - h.beaconSpot.y) > 78) {
                    h.activeEvaTask = null;
                } else {
                    h.beaconProgress = Math.min(1, h.beaconProgress + dt / 1.6);
                    evaSparkTimer += dt;
                    if (evaSparkTimer >= 0.16) {
                        evaSparkTimer = 0;
                        AudioFX.playRepairTick();
                        p.sparks.push({
                            x: h.beaconSpot.x + (Math.random() - 0.5) * 16,
                            y: h.beaconSpot.y + (Math.random() - 0.5) * 16,
                            vx: (Math.random() - 0.5) * 32,
                            vy: (Math.random() - 0.5) * 32,
                            life: 0.24,
                            color: '#22D3EE',
                        });
                    }
                    if (h.beaconProgress >= 1) {
                        h.beaconPlaced = true;
                        h.beaconX = Math.round(h.beaconSpot.x * 10) / 10;
                        h.beaconY = Math.round(h.beaconSpot.y * 10) / 10;
                        h.beaconAimMode = false;
                        h.beaconProgress = 1;
                        h.activeEvaTask = null;
                        AudioFX.playObjectRestored();
                        GameState.showToast(
                            'LANDING BEACON ACTIVE',
                            'Laser guidance transponder planted! Incoming Earth supply pod will touch down directly on this beacon.',
                            'cyan',
                            5.5
                        );
                        GameState.emit('HUNKER_UPDATED');
                        ActiveSave.save('beacon');
                    }
                }
            }

            // 3. Survival Countdown, Dust Buildup & Lander Telemetry
            const dtHours = dt * HOURS_PER_REAL_SEC * h.speed;
            const dustRatePerHr = h.hasDustFilters ? 0.68 : 1.9;
            if (h.activeEvaTask !== 'dust') {
                h.panelDust = Math.min(100, h.panelDust + dustRatePerHr * dtHours);
            }

            const prof = computeRates();

            h.hoursRemaining = Math.max(0, h.hoursRemaining - dtHours);
            h.power = Math.max(0, h.power - h.powerDrainPerHr * dtHours);
            h.o2 = Math.max(0, h.o2 - h.o2DrainPerHr * dtHours);

            if (h.switches.heater === 'HIGH') {
                h.cabinTemp = Math.min(22.0, h.cabinTemp + 1.45 * dtHours);
            } else {
                h.cabinTemp = Math.max(-20.0, h.cabinTemp - prof.coolRateLowC * dtHours);
            }

            // Low-reserve warning alert
            if (
                !h.lowWarnPlayed &&
                (h.power < 22 || h.o2 < 22 || h.cabinTemp < 5.5)
            ) {
                h.lowWarnPlayed = true;
                AudioFX.playAlert();
            }

            // Failure checks
            if (h.power <= 0.01) {
                triggerFailure(
                    'POWER',
                    'Lander Power Exhausted',
                    'Battery bus hit 0% before supply pod arrival. Switch Earth Comms to STANDBY, cycle Cabin Heater to LOW, and brush dust off Lander solar panels.'
                );
                return;
            }
            if (h.o2 <= 0.01) {
                triggerFailure(
                    'O2',
                    'Oxygen Reserves Depleted',
                    'Lander O2 tanks reached 0% before resupply touchdown. Return O2 Scrubber to NORMAL mode to lower oxygen consumption.'
                );
                return;
            }
            if (h.cabinTemp <= 0.0) {
                triggerFailure(
                    'FREEZE',
                    'Cabin Hypothermia (0.0°C)',
                    'Lander interior froze under lunar night radiation. Pulse Cabin Heater to HIGH periodically to maintain cabin temperature above 0°C.'
                );
                return;
            }

            // Survival achieved -> begin Supply Pod landing sequence!
            if (h.hoursRemaining <= 0) {
                h.hoursRemaining = 0;
                h.status = 'LANDING';
                h.landingProgress = 0;
                h.activeEvaTask = null;
                h.pendingEvaTask = null;
                AudioFX.playAllRestored();
                GameState.showToast(
                    'SUPPLY POD FINAL APPROACH · T-00:00',
                    h.beaconPlaced
                        ? 'Survival window cleared! Supply pod locked onto your Landing Beacon for final descent.'
                        : 'Survival window cleared! Earth cargo pod retrorockets ignited — final descent initiated.',
                    'emerald',
                    5.0
                );
                GameState.emit('HUNKER_UPDATED');
            }
        } else if (h.status === 'LANDING') {
            h.landingProgress = Math.min(1, h.landingProgress + dt / 3.4);
            if (h.landingProgress >= 0.72 && !h.podLanded) {
                h.podLanded = true;
                AudioFX.playCommit();
            }
            if (h.landingProgress >= 1) {
                h.status = 'COMPLETE';
                GameState.transitionTo('BASE_BUILDER');
            }
        }
    }

    function drawHunkerEvaInteractiveNodes(ctx, timeSec) {
        const h = GameState.hunker;
        const s = PrologueEngine.getScale();
        const theme = getTheme();
        const sun = theme.sunVec;
        const astro = GameState.prologue.astronaut;

        // 1. Lander Auxiliary Solar Panel Wings (North of Lander hull) with Apollo regolith dust overlay
        const pPos = PrologueEngine.worldToScreen(0, -48);
        const dustFrac = h.panelDust / 100;
        const isDustHover = hoverEvaTarget === 'dust' || h.activeEvaTask === 'dust';

        ctx.save();
        ctx.translate(pPos.x, pPos.y);

        // Directional vacuum cast shadows under both solar wings
        ctx.fillStyle = `rgba(4, 4, 5, ${theme.shadowAlpha * 0.85})`;
        ctx.fillRect((-45 + sun.x * 10) * s, (-9 + sun.y * 9) * s, 36 * s, 18 * s);
        ctx.fillRect((9 + sun.x * 10) * s, (-9 + sun.y * 9) * s, 36 * s, 18 * s);

        // Wing struts
        ctx.strokeStyle = '#a8a296';
        ctx.lineWidth = 2 * s;
        ctx.beginPath();
        ctx.moveTo(0, 18 * s);
        ctx.lineTo(0, 0);
        ctx.moveTo(-46 * s, 0);
        ctx.lineTo(46 * s, 0);
        ctx.stroke();

        // Left & right photovoltaic panels with cell grid & gold busbar
        const drawWing = (x) => {
            const wPanel = 36 * s;
            const hPanel = 18 * s;
            const yTop = -9 * s;

            const cellGrad = ctx.createLinearGradient(x, yTop, x + wPanel, yTop + hPanel);
            cellGrad.addColorStop(0, '#0f3d5e');
            cellGrad.addColorStop(0.5, '#0a2942');
            cellGrad.addColorStop(1, '#071b2e');

            ctx.fillStyle = cellGrad;
            ctx.strokeStyle =
                h.activeEvaTask === 'dust'
                    ? '#22D3EE'
                    : h.panelDust > 45
                        ? '#F59E0B'
                        : isDustHover
                            ? '#38bdf8'
                            : '#94a3b8';
            ctx.lineWidth = 1.4 * s;
            ctx.fillRect(x, yTop, wPanel, hPanel);
            ctx.strokeRect(x, yTop, wPanel, hPanel);

            // Photovoltaic cell grid lines & Kapton-gold center busbar
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
            ctx.lineWidth = 0.75 * s;
            ctx.beginPath();
            for (let c = 1; c < 4; c++) {
                const gx = x + (wPanel * c) / 4;
                ctx.moveTo(gx, yTop + 1);
                ctx.lineTo(gx, yTop + hPanel - 1);
            }
            ctx.stroke();

            ctx.strokeStyle = 'rgba(234, 179, 8, 0.45)';
            ctx.lineWidth = 1 * s;
            ctx.beginPath();
            ctx.moveTo(x + 1, 0);
            ctx.lineTo(x + wPanel - 1, 0);
            ctx.stroke();

            // Warm-ash Apollo regolith dust film accumulating over panels
            if (dustFrac > 0.03) {
                ctx.fillStyle = `rgba(154, 148, 138, ${0.18 + dustFrac * 0.7})`;
                ctx.fillRect(x + 1, yTop + 1, wPanel - 2, hPanel - 2);
            }
        };
        drawWing(-45 * s);
        drawWing(9 * s);

        // Panel dust label
        const dustPct = Math.round(h.panelDust);
        const panelText =
            h.activeEvaTask === 'dust'
                ? 'BRUSHING SOLAR PANELS...'
                : dustPct >= 15
                    ? `SOLAR PANELS · ${dustPct}% DUST (TAP)`
                    : `SOLAR PANELS · ${dustPct}% DUST`;
        ctx.font = '600 9px "IBM Plex Mono", monospace';
        ctx.textAlign = 'center';
        const pw = ctx.measureText(panelText).width + 10;
        ctx.fillStyle = 'rgba(10, 12, 16, 0.88)';
        ctx.strokeStyle =
            h.activeEvaTask === 'dust'
                ? '#22D3EE'
                : dustPct >= 45
                    ? 'rgba(245, 158, 11, 0.85)'
                    : 'rgba(148, 163, 184, 0.45)';
        ctx.lineWidth = 1;
        ctx.fillRect(-pw * 0.5, -28 * s, pw, 16);
        ctx.strokeRect(-pw * 0.5, -28 * s, pw, 16);
        ctx.fillStyle =
            h.activeEvaTask === 'dust'
                ? '#22D3EE'
                : dustPct >= 45
                    ? '#F59E0B'
                    : '#d6d1c7';
        ctx.textBaseline = 'middle';
        ctx.fillText(panelText, 0, -28 * s + 8);

        // Brushing progress bar
        if (h.activeEvaTask === 'dust') {
            const barW = 96;
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(-barW * 0.5, -38 * s, barW, 6);
            ctx.fillStyle = '#22D3EE';
            ctx.fillRect(-barW * 0.5, -38 * s, barW * h.brushProgress, 6);
        }
        ctx.restore();

        // 2. Flat Spot for Landing Beacon (clear, high-contrast touch target)
        const beaconWorldX =
            h.beaconPlaced && typeof h.beaconX === 'number' ? h.beaconX : h.beaconSpot.x;
        const beaconWorldY =
            h.beaconPlaced && typeof h.beaconY === 'number' ? h.beaconY : h.beaconSpot.y;
        const bPos = PrologueEngine.worldToScreen(beaconWorldX, beaconWorldY);
        const isBeaconHover =
            hoverEvaTarget === 'beacon' || h.activeEvaTask === 'beacon' || h.beaconAimMode;
        ctx.save();
        ctx.translate(bPos.x, bPos.y);

        // Soft radial beacon landing zone highlight so flat spot stands out clearly on touchscreens
        const ringPulse = 0.5 + 0.5 * Math.sin(timeSec * 3.6);
        if (!h.beaconPlaced) {
            const spotGlow = ctx.createRadialGradient(0, 0, 4 * s, 0, 0, 38 * s);
            spotGlow.addColorStop(0, `rgba(34, 211, 238, ${(0.14 + ringPulse * 0.1).toFixed(3)})`);
            spotGlow.addColorStop(1, 'rgba(34, 211, 238, 0)');
            ctx.fillStyle = spotGlow;
            ctx.beginPath();
            ctx.arc(0, 0, 38 * s, 0, Math.PI * 2);
            ctx.fill();
        }

        // Flat site survey ring (enlarged for effortless touch tapping)
        ctx.strokeStyle = h.beaconPlaced
            ? 'rgba(16, 185, 129, 0.85)'
            : isBeaconHover
                ? '#22D3EE'
                : `rgba(34, 211, 238, ${(0.62 + ringPulse * 0.3).toFixed(2)})`;
        ctx.lineWidth = isBeaconHover || h.beaconPlaced ? 2.0 : 1.5;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.arc(0, 0, 32 * s, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        if (h.beaconPlaced) {
            // Directional vacuum shadow under tripod laser beacon
            ctx.fillStyle = `rgba(4, 4, 5, ${theme.shadowAlpha * 0.9})`;
            ctx.beginPath();
            ctx.ellipse(
                sun.x * 11 * s,
                sun.y * 10 * s,
                12 * s,
                6.5 * s,
                Math.atan2(sun.y, sun.x),
                0,
                Math.PI * 2
            );
            ctx.fill();

            // Deployed tripod laser beacon with pulsing signal ring
            const pulse = (timeSec * 0.85) % 1;
            ctx.strokeStyle = `rgba(34, 211, 238, ${(1 - pulse) * 0.72})`;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(0, 0, (10 + pulse * 34) * s, 0, Math.PI * 2);
            ctx.stroke();

            ctx.strokeStyle = '#d6d1c7';
            ctx.lineWidth = 2.2 * s;
            for (let i = 0; i < 3; i++) {
                const a = (i * Math.PI * 2) / 3 - Math.PI / 2;
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.lineTo(Math.cos(a) * 13 * s, Math.sin(a) * 13 * s);
                ctx.stroke();
            }

            // Kapton gold housing & emerald/cyan laser emitter
            ctx.fillStyle = '#d97706';
            ctx.beginPath();
            ctx.arc(0, 0, 6.5 * s, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = '#10B981';
            ctx.beginPath();
            ctx.arc(0, 0, 4.2 * s, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = '#ecfeff';
            ctx.beginPath();
            ctx.arc(0, 0, 1.9 * s, 0, Math.PI * 2);
            ctx.fill();
        } else {
            // Pulsing crosshair center indicating flat landing ground
            ctx.strokeStyle = `rgba(34, 211, 238, ${(0.72 + ringPulse * 0.25).toFixed(2)})`;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(-10 * s, 0);
            ctx.lineTo(10 * s, 0);
            ctx.moveTo(0, -10 * s);
            ctx.lineTo(0, 10 * s);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(0, 0, (14 + ringPulse * 6) * s, 0, Math.PI * 2);
            ctx.stroke();
        }

        const bLabel = h.beaconPlaced
            ? 'LANDING BEACON · LOCKED'
            : h.activeEvaTask === 'beacon'
                ? 'PLANTING BEACON...'
                : 'TAP FLAT GROUND TO PLACE BEACON';
        ctx.font = '700 10px "IBM Plex Mono", monospace';
        ctx.textAlign = 'center';
        const bw = ctx.measureText(bLabel).width + 16;
        const pillH = 21;
        const pillY = 34 * s;
        ctx.fillStyle = h.beaconPlaced
            ? 'rgba(6, 24, 18, 0.92)'
            : 'rgba(8, 20, 32, 0.94)';
        ctx.strokeStyle = h.beaconPlaced
            ? 'rgba(16, 185, 129, 0.85)'
            : `rgba(34, 211, 238, ${(0.78 + ringPulse * 0.22).toFixed(2)})`;
        ctx.lineWidth = 1.4;
        ctx.fillRect(-bw * 0.5, pillY, bw, pillH);
        ctx.strokeRect(-bw * 0.5, pillY, bw, pillH);
        ctx.fillStyle = h.beaconPlaced ? '#34d399' : '#67e8f9';
        ctx.textBaseline = 'middle';
        ctx.fillText(bLabel, 0, pillY + pillH * 0.5);

        if (h.activeEvaTask === 'beacon' && !h.beaconPlaced) {
            const barW = 104;
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(-barW * 0.5, -42 * s, barW, 6);
            ctx.fillStyle = '#22D3EE';
            ctx.fillRect(-barW * 0.5, -42 * s, barW * h.beaconProgress, 6);
        }
        ctx.restore();

        // 2B. Live placement preview reticle when player armed custom flat-ground beacon placement
        if (h.beaconAimMode && !h.beaconPlaced && hoverWorldPos) {
            const aimPos = PrologueEngine.worldToScreen(hoverWorldPos.x, hoverWorldPos.y);
            const unsafeCrater =
                isInCrater(hoverWorldPos.x, hoverWorldPos.y, 12) ||
                Math.hypot(hoverWorldPos.x, hoverWorldPos.y) < 66;
            const aimColor = unsafeCrater ? '#EF4444' : '#22D3EE';

            ctx.save();
            ctx.translate(aimPos.x, aimPos.y);
            ctx.strokeStyle = aimColor;
            ctx.lineWidth = 1.6;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.arc(0, 0, 26 * s, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.moveTo(-9 * s, 0);
            ctx.lineTo(9 * s, 0);
            ctx.moveTo(0, -9 * s);
            ctx.lineTo(0, 9 * s);
            ctx.stroke();

            if (unsafeCrater) {
                ctx.font = '700 9px "IBM Plex Mono", monospace';
                ctx.textAlign = 'center';
                ctx.fillStyle = '#FCA5A5';
                ctx.fillText('CRATER / HULL HAZARD', 0, 36 * s);
            }
            ctx.restore();
        }

        // 3. Active EVA tool beam from Astronaut
        if (h.activeEvaTask) {
            const aScreen = PrologueEngine.worldToScreen(astro.x, astro.y);
            const tScreen = h.activeEvaTask === 'dust' ? pPos : bPos;
            ctx.save();
            ctx.strokeStyle = 'rgba(34, 211, 238, 0.82)';
            ctx.lineWidth = 1.8;
            ctx.setLineDash([4, 3]);
            ctx.lineDashOffset = -timeSec * 40;
            ctx.beginPath();
            ctx.moveTo(aScreen.x, aScreen.y);
            ctx.lineTo(tScreen.x, tScreen.y);
            ctx.stroke();
            ctx.restore();
        }
    }

    function drawSupplyPod(ctx, timeSec, staticLanded) {
        const h = GameState.hunker;
        const s = PrologueEngine.getScale();
        const theme = getTheme();
        const sun = theme.sunVec;
        const hasExactBeacon =
            h.beaconPlaced && typeof h.beaconX === 'number' && typeof h.beaconY === 'number';
        const targetWorldX = hasExactBeacon ? h.beaconX : POD_LZ.x;
        const targetWorldY = hasExactBeacon ? h.beaconY : POD_LZ.y;
        const lz = PrologueEngine.worldToScreen(targetWorldX, targetWorldY);
        const tRaw = staticLanded ? 1 : h.landingProgress;

        // Drop Zone target reticle centered directly on beacon (or fallback LZ)
        ctx.save();
        ctx.translate(lz.x, lz.y);
        ctx.strokeStyle = staticLanded || h.podLanded
            ? 'rgba(16, 185, 129, 0.5)'
            : 'rgba(245, 158, 11, 0.75)';
        ctx.lineWidth = 1.3;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.arc(0, 0, 38 * s, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        // Descent interpolation (0 -> 0.72 descending directly onto beacon center, 0.72 -> 1.0 settled with dust ring)
        const descentT = Math.min(1, tRaw / 0.72);
        const easeOut = 1 - Math.pow(1 - descentT, 3);

        const startScreen = PrologueEngine.worldToScreen(
            targetWorldX - 220,
            targetWorldY - 240
        );
        const podX = startScreen.x + (lz.x - startScreen.x) * easeOut;
        const podY = startScreen.y + (lz.y - startScreen.y) * easeOut;
        const altitudeScale = 1 + (1 - easeOut) * 0.85;

        // Touchdown warm-ash Apollo regolith dust shockwave rings
        if (tRaw >= 0.68 && !staticLanded) {
            const dustT = Math.min(1, (tRaw - 0.68) / 0.32);
            ctx.save();
            ctx.strokeStyle = `rgba(218, 213, 204, ${(1 - dustT) * 0.68})`;
            ctx.lineWidth = (4.2 - dustT * 3) * s;
            ctx.beginPath();
            ctx.arc(lz.x, lz.y, (18 + dustT * 84) * s, 0, Math.PI * 2);
            ctx.stroke();

            ctx.strokeStyle = `rgba(168, 162, 150, ${(1 - dustT) * 0.42})`;
            ctx.lineWidth = (2.2 - dustT * 1.5) * s;
            ctx.beginPath();
            ctx.arc(lz.x, lz.y, (10 + dustT * 52) * s, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        }

        // Converging cast vacuum shadow aligned with sunVec
        ctx.save();
        const altShadow = (1 - easeOut) * 56 * s;
        ctx.fillStyle = `rgba(4, 4, 5, ${(0.35 + easeOut * 0.52) * theme.shadowAlpha})`;
        ctx.beginPath();
        ctx.ellipse(
            lz.x + sun.x * (22 * s + altShadow),
            lz.y + sun.y * (19 * s + altShadow),
            24 * s,
            16 * s,
            Math.atan2(sun.y, sun.x),
            0,
            Math.PI * 2
        );
        ctx.fill();
        ctx.restore();

        // Cargo Supply Pod procedural vector sprite
        ctx.save();
        ctx.translate(podX, podY);
        ctx.scale(altitudeScale, altitudeScale);

        // Retrorocket exhaust plume while descending
        if (!staticLanded && descentT < 0.99) {
            const flicker = 0.85 + Math.sin(timeSec * 45) * 0.15;
            const flameGrad = ctx.createRadialGradient(0, 0, 4 * s, 0, 0, 38 * s * flicker);
            flameGrad.addColorStop(0, 'rgba(255, 251, 235, 0.96)');
            flameGrad.addColorStop(0.38, 'rgba(245, 158, 11, 0.74)');
            flameGrad.addColorStop(1, 'rgba(245, 158, 11, 0)');
            ctx.fillStyle = flameGrad;
            ctx.beginPath();
            ctx.arc(0, 0, 38 * s * flicker, 0, Math.PI * 2);
            ctx.fill();
        }

        // 4 Deployed Cargo Pod Stabilizer Legs & Footpads
        ctx.strokeStyle = '#a8a296';
        ctx.lineWidth = 2.4 * s;
        for (let i = 0; i < 4; i++) {
            const a = Math.PI * 0.25 + (i * Math.PI) / 2;
            const legLen = (14 + easeOut * 14) * s;
            const lx = Math.cos(a) * legLen;
            const ly = Math.sin(a) * legLen;
            ctx.beginPath();
            ctx.moveTo(Math.cos(a) * 10 * s, Math.sin(a) * 10 * s);
            ctx.lineTo(lx, ly);
            ctx.stroke();

            if (easeOut > 0.6) {
                ctx.fillStyle = '#44403c';
                ctx.beginPath();
                ctx.arc(lx, ly, 3.2 * s, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        // Hexagonal Earth Supply Pod Chassis with Kapton gold thermal trim
        const r = 17 * s;
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
            const a = (i * Math.PI) / 3;
            const hx = Math.cos(a) * r;
            const hy = Math.sin(a) * r;
            if (i === 0) ctx.moveTo(hx, hy);
            else ctx.lineTo(hx, hy);
        }
        ctx.closePath();
        ctx.fillStyle = '#ebe7df';
        ctx.strokeStyle = '#22D3EE';
        ctx.lineWidth = 1.5 * s;
        ctx.fill();
        ctx.stroke();

        // Inner Kapton foil thermal ring
        ctx.strokeStyle = '#d97706';
        ctx.lineWidth = 1.4 * s;
        ctx.beginPath();
        ctx.arc(0, 0, 11.5 * s, 0, Math.PI * 2);
        ctx.stroke();

        // Thermal nose cap & telemetry beacon
        ctx.fillStyle = '#1c1917';
        ctx.beginPath();
        ctx.arc(0, 0, 7.5 * s, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = staticLanded || h.podLanded ? '#10B981' : '#F59E0B';
        ctx.beginPath();
        ctx.arc(0, 0, 3.2 * s, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();

        // Label once settled
        if (staticLanded || h.podLanded) {
            ctx.save();
            ctx.font = '600 10px "IBM Plex Mono", monospace';
            ctx.fillStyle = '#10B981';
            ctx.textAlign = 'center';
            ctx.fillText('SUPPLY POD · DELIVERED', lz.x, lz.y + 48 * s);
            ctx.restore();
        }
    }

    function getGroundLighting(h, elapsedHours) {
        const dust = Math.max(0, Math.min(1, h.panelDust / 100));
        const power = Math.max(0, Math.min(1, h.power / 15));
        const warning = power > 0 && (h.power < 22 || h.o2 < 22 || h.cabinTemp < 5.5);
        const clock = Math.max(0, GameState.metSeconds);
        const pulse = warning ? 0.5 + 0.5 * Math.sin(clock * 4) : 0;
        const angle = clock * 0.65;
        const lights = [];

        if (power > 0) {
            lights.push({
                x: 0, y: 30, z: 15, radius: 115,
                r: 0.20 * power, g: 0.11 * power, b: 0.055 * power,
            });
        }
        if (h.beaconPlaced && Number.isFinite(h.beaconX) && Number.isFinite(h.beaconY) && power > 0) {
            lights.push({
                x: h.beaconX, y: h.beaconY, z: 12, radius: 80,
                r: 0.025 * power, g: 0.09 * power, b: 0.08 * power,
            });
        }
        if (warning) {
            lights.push({
                x: 0, y: 0, z: 8, radius: 260,
                dx: Math.cos(angle), dy: Math.sin(angle),
                relief: 1,
                r: 0.30 * pulse * power, g: 0.13 * pulse * power, b: 0.025 * pulse * power,
            });
        }

        const solarHours = 12 + elapsedHours;
        const twilightFactor = getTwilightFactor({
            site: GameState.committedSite || LANDING_ZONES[0],
            solarHours,
        });

        return {
            solarHours,
            twilightFactor,
            tint: [1 - dust * 0.04, 1 - dust * 0.025, 1 - dust * 0.015],
            landerLightScale: power,
            lights,
        };
    }

    function drawGroundAtmosphere(ctx, width, height, h, prof, elapsedFrac, twilightFactor, glGroundDrawn) {
        const isPolarSite = (GameState.committedSite || LANDING_ZONES[0]).id === 'south-pole-rim';
        const nightFactor = isPolarSite ? elapsedFrac : 1 - twilightFactor;
        const darkness = nightFactor * prof.nightDarkness * (glGroundDrawn ? 0.08 : 0.65);
        if (darkness > 0.001) {
            ctx.fillStyle = `rgba(4, 4, 5, ${darkness})`;
            ctx.fillRect(0, 0, width, height);
        }

        const dust = Math.max(0, Math.min(1, h.panelDust / 100));
        if (dust > 0.05) {
            const drift = Math.max(0, GameState.metSeconds) * 7;
            ctx.save();
            ctx.strokeStyle = `rgba(192, 199, 205, ${dust * 0.09})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let i = 0; i < 12; i++) {
                const x = (i * 131 + drift) % (width + 50) - 25;
                const y = (i * 83 + i * i * 19) % height;
                ctx.moveTo(x, y);
                ctx.lineTo(x + 12 + dust * 13, y - 4);
            }
            ctx.stroke();
            ctx.restore();
        }

        if (h.cabinTemp < 7) {
            const frostAlpha = Math.min(0.12, ((7 - h.cabinTemp) / 7) * 0.12);
            const frost = ctx.createRadialGradient(
                width * 0.5, height * 0.5, Math.min(width, height) * 0.3,
                width * 0.5, height * 0.5, Math.max(width, height) * 0.72
            );
            frost.addColorStop(0, 'rgba(34, 211, 238, 0)');
            frost.addColorStop(1, `rgba(125, 211, 252, ${frostAlpha})`);
            ctx.fillStyle = frost;
            ctx.fillRect(0, 0, width, height);
        }
    }

    function render(ctx, width, height, dpr, timeSec) {
        const h = GameState.hunker;
        const prof = getProfile();
        const elapsedHours = Math.max(0, Math.min(h.hoursTotal, h.hoursTotal - h.hoursRemaining));
        const elapsedFrac = h.hoursTotal > 0 ? elapsedHours / h.hoursTotal : 0;

        const groundLighting = getGroundLighting(h, elapsedHours);
        PrologueEngine.render(ctx, width, height, dpr, timeSec, {
            hideAstronaut: false,
            groundLighting,
            drawGroundOverlay: (groundCtx, w, heightPx, glGroundDrawn) =>
                drawGroundAtmosphere(
                    groundCtx,
                    w,
                    heightPx,
                    h,
                    prof,
                    elapsedFrac,
                    groundLighting.twilightFactor,
                    glGroundDrawn
                ),
        });

        // Draw interactive Solar Panel wings & Flat Beacon Spot
        drawHunkerEvaInteractiveNodes(ctx, timeSec);

        // Lander thermal cabin glow indicator at (0,0)
        const landerPos = PrologueEngine.worldToScreen(0, 0);
        const s = PrologueEngine.getScale();
        const isHot = h.switches.heater === 'HIGH';
        const glowColor =
            h.cabinTemp < 5
                ? 'rgba(239, 68, 68, 0.34)'
                : isHot
                    ? 'rgba(245, 158, 11, 0.28)'
                    : 'rgba(34, 211, 238, 0.16)';

        const cabinGlow = ctx.createRadialGradient(
            landerPos.x,
            landerPos.y,
            4 * s,
            landerPos.x,
            landerPos.y,
            64 * s
        );
        cabinGlow.addColorStop(0, glowColor);
        cabinGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = cabinGlow;
        ctx.beginPath();
        ctx.arc(landerPos.x, landerPos.y, 64 * s, 0, Math.PI * 2);
        ctx.fill();

        // Animate Supply Pod landing when countdown completes
        if (h.status === 'LANDING' || h.status === 'COMPLETE') {
            drawSupplyPod(ctx, timeSec, false);
        }
    }

    return {
        resetForSite,
        toggleSwitch,
        setSpeed,
        commandEvaTask,
        handleTap,
        handleHover,
        getProfile,
        update,
        render,
        drawSupplyPod,
    };
})();