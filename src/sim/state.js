import {
    PHASES,
    LANDING_ZONES,
    MANIFEST_LIMITS,
    CARGO_CATALOG,
} from '../data/config.js';
import { AudioFX } from '../audio/audio.js';
import { MissionArchive } from './archive.js';

/* ===================================================================
           3. CENTRAL GAME STATE & STATE MACHINE
           =================================================================== */
import { HAZARD_TUNING, randomHazardInterval } from '../data/hazardTuning.js';

export const GameState = {
    phase: 'ORBIT_SELECT',
    metSeconds: 0,
    selectedSiteId: null,
    committedSite: null,
    rocketsChartered: 0,
    runRecorded: false,

    telemetry: {
        // Orbit-phase bus telemetry
        powerKw: 12.4,
        powerMaxKw: 15.0,
        o2Percent: 99.4,
        o2Hours: 168,
    },

    orbit: {
        rotationLon: -0.42,
        axialTilt: 0.24,
        autoRotate: true,
        showGraticule: true,
        slewTargetLon: null,
        isDragging: false,
        dragStartX: 0,
        dragMoved: false,
        dragVelocity: 0,
        hoverSiteId: null,
        cursorLatDeg: null,
        cursorLonDeg: null,
        hoverCrater: null,
        craftOrbitAngle: 0.8,
        transitionFlash: 0,
    },

    // Phase 2 (PROLOGUE) state — initialized cleanly on phase entry
    prologue: {
        astronaut: {
            x: 0,
            y: 78,
            vx: 0,
            vy: 0,
            facing: Math.PI * 0.5,
            targetX: null,
            targetY: null,
            walkCycle: 0,
            stepDistAcc: 0,
            leftFootNext: true,
            suitPower: 100,
            suitO2: 100,
            isRecharging: false,
            wasRechargingFull: true,
        },
        landerRadius: 94,
        objects: [],
        debris: null,
        debrisFields: [],
        activeDebrisId: null,
        pendingDebrisId: null,
        salvageBonus: {
            botParts: 0,
            regolith: 0,
            ice: 0,
        },
        salvageAppliedToBuilder: false,
        hasTransceiver: false,
        scavengingDebris: false,
        pendingDebris: false,
        activeRepairId: null,
        pendingRepairId: null,
        hoverObjectId: null,
        footprints: [],
        sparks: [],
        allRestored: false,
        lowWarnPlayed: false,
        blueprintsRecovered: false,
    },

    // Phase 3A (MANIFEST): Earth Supply Rocket payload quantities & precision mode
    manifest: {
        returnPhase: 'HUNKER_DOWN', // 'HUNKER_DOWN' (initial) | 'BASE_BUILDER' (recurring charter)
        precisionMode: 'standard', // 'standard' (0 kg penalty) | 'precision' (-150 kg capacity)
        quantities: {
            'o2-water-tanks': 1,
            'spare-bot-parts': 0,
            'inflatable-habitat': 1,
            'colonist-transfer': 0,
            'solar-panel-array': 1,
            'battery-bank': 0,
            'o2-scrubber-kit': 0,
            'dust-filters': 0,
            'thermal-blankets': 0,
            'mre-rations': 0,
            'hydroponic-dome-kit': 0,
            'cargo-rover-kit': 0,
        },
        lockedPayload: null,
    },

    // Phase 3B (HUNKER_DOWN): 72-hour survival, active EVA ops & pod landing state
    hunker: {
        hoursTotal: 72,
        hoursRemaining: 72,
        speed: 1, // 1x (~55s), 2x (~28s), 4x (~14s)
        power: 100,
        o2: 100,
        cabinTemp: 20.0,
        powerDrainPerHr: 0,
        o2DrainPerHr: 0,
        solarTricklePerHr: 0.48,
        switches: {
            heater: 'HIGH', // 'HIGH' | 'LOW'
            comms: 'ACTIVE', // 'ACTIVE' | 'STANDBY'
            scrubber: 'NORMAL', // 'NORMAL' | 'ECO'
        },
        astronautInside: true,
        panelDust: 0, // 0..100% dust buildup on Lander solar panels
        brushProgress: 0,
        beaconPlaced: false,
        beaconX: null,
        beaconY: null,
        beaconAimMode: false,
        beaconProgress: 0,
        beaconSpot: { x: -175, y: 125 },
        panelSpot: { x: 0, y: -62 },
        activeEvaTask: null, // 'dust' | 'beacon' | null
        pendingEvaTask: null, // 'dust' | 'beacon' | 'airlock' | null
        hasDustFilters: false,
        hasThermalBlankets: false,
        status: 'IDLE', // 'IDLE' | 'SURVIVING' | 'LANDING' | 'FAILED' | 'COMPLETE'
        failCause: null, // 'POWER' | 'O2' | 'FREEZE' | null
        failReason: '',
        failHeadline: '',
        landingProgress: 0, // 0 -> 1 animation when supply pod descends
        podLanded: false,
        lowWarnPlayed: false,
    },

    // Phase 4 (BASE_BUILDER): 24x24 tactical grid colony, Fog of War, Survey Bot & resupply state
    builder: {
        initialized: false,
        siteId: null,
        activeTier: 1, // 1=20x20, 2=30x30, 3=40x40, 4=50x50, 5=60x60
        cols: 60,
        rows: 60,
        landerCol: 30,
        landerRow: 30,
        podCol: 29,
        podRow: 30,
        craters: [], // Populated in Slice 2 (single source of truth crater mask)
        zoomAnim: 0, // 0 -> 1 smooth camera zoom-out from Lander close-up to tactical grid
        camera: {
            panX: 0,
            panY: 0,
            zoom: 1.0,
            targetZoom: 1.0,
            minZoom: 0.4,
            maxZoom: 2.15,
        },
        speed: 1, // 0.5x | 1x | 2x
        paused: false,
        solarHours: 14, // Start mid-morning so player starts in daylight
        solarFactor: 0.88,
        dustEfficiency: 0.92,
        isNight: false,
        nightModeEnabled: false,
        selectedTool: null, // 'habitat' | 'solar' | 'battery' | 'sinterer' | 'scrubber' | 'hydroponics' | 'survey' | 'demolish' | null
        hoverTile: null, // { col, row } | null
        selectedTile: null, // { col, row } | null (empty tile inspector / site prep)
        revealed: null, // Uint8Array(20 * 20 or 30 * 30)
        tiles: [], // Array of { isPrepped: boolean }
        sitePrepJobs: [], // Active 4s grading/sintering jobs { col, row, progress, duration }
        revealedCount: 0,
        anomalies: [], // { id, type: 'ice'|'vein'|'wreckage', col, row, discovered, scanned, rewardIndex, rewardText }
        wreckageScannedCount: 0,
        surveyBot: {
            x: 0,
            y: 0,
            col: 31,
            row: 31,
            facing: -Math.PI * 0.75,
            targetCol: null,
            targetRow: null,
            state: 'IDLE', // 'IDLE' | 'MOVING' | 'SCANNING' | 'RETURNING' | 'RECHARGING' | 'HAULING_OUT' | 'LOADING_POD' | 'HAULING_BACK' | 'FAULT'
            homeBuildingId: 'lm-lander',
            dockedBuildingId: 'lm-lander',
            dockTargetBuildingId: null,
            batteryPct: 100,
            emergencyDocked: false,
            dockElapsedSec: 0,
            scanProgress: 0,
            scanDuration: 4.0,
            rechargeDuration: 25.0,
            rechargeRemaining: 0,
            haulPodId: null,
            carryingPod: null,
            loadProgress: 0,
            radiationFault: false,
            faultRepairing: false,
            faultRepairProgress: 0,
            tracks: [],
            pulseActive: false,
            pulseAge: 0,
            pulseX: 0,
            pulseY: 0,
        },
        cargoRover: {
            unlocked: false,
            count: 0,
            x: 0,
            y: 0,
            col: 29,
            row: 31,
            facing: -Math.PI * 0.25,
            targetCol: null,
            targetRow: null,
            state: 'IDLE', // 'IDLE' | 'HAULING_OUT' | 'LOADING_POD' | 'HAULING_BACK' | 'FAULT'
            homeBuildingId: 'lm-lander',
            dockedBuildingId: 'lm-lander',
            dockTargetBuildingId: null,
            batteryPct: 100,
            emergencyDocked: false,
            dockElapsedSec: 0,
            haulPodId: null,
            carryingPod: null,
            loadProgress: 0,
            radiationFault: false,
            faultRepairing: false,
            faultRepairProgress: 0,
            tracks: [],
        },
        cargoRovers: [],
        cargoFleetOwned: 0,
        repairBot: {
            active: false,
            x: 0,
            y: 0,
            col: 30,
            row: 30,
            facing: 0,
            targetCol: null,
            targetRow: null,
            targetStructId: null,
            state: 'STANDBY', // 'STANDBY' | 'EN_ROUTE' | 'REPAIRING' | 'RETURNING' | 'SHELTERED'
            repairProgress: 0,
            repairDuration: 2.5,
            onRoad: false,
            tracks: [],
        },
        roads: [], // Array of "col,row" keys for 2.5x bot movement speed
        supplyPods: [], // Active landed supply pods awaiting auto-unload or bot retrieval
        podMarkers: [], // Subtle faded salvaged drop-zone markers after pods are hauled
        inventory: {
            habitatKits: 0,
            solarKits: 0,
            batteryKits: 0,
            botParts: 0,
            scrubberKits: 0,
            hydroponicsKits: 0,
            cargoRovers: 0,
            o2Tanks: 0,
            mreRations: 0,
            dustFilters: 0,
            thermalBlankets: 0,
        },
        resources: {
            regolith: 25.0,
            regolithPerHr: 0.0,
            ice: 20.0,
            icePerHr: 0.0,
            powerStoredKwh: 50,
            powerCapacityKwh: 60,
            powerGenKw: 2.5,
            powerLoadKw: 0,
            powerNetKw: 2.5,
            brownout: false,
            o2Units: 200,
            o2MaxUnits: 240,
            o2NetPerHr: 0.6,
            foodUnits: 100,
            foodMaxUnits: 120,
            foodNetPerHr: -0.35,
            colonists: 1,
            colonistCap: 1,
            peakColonists: 1,
            staffedModules: 0,
            staffableModules: 0,
            staffCap: 3,
            understaffedCount: 0,
        },
        lifeSupport: {
            lowO2Warned: false,
            hypoxiaActive: false,
            graceDurationSec: 20,
            graceRemainingSec: 20,
            casualtyIntervalSec: 10,
            casualtyTimerSec: 10,
            lowFoodWarned: false,
            starvationActive: false,
            starvationGraceSec: 30,
            starvationGraceRemainingSec: 30,
            starvationCasualtyIntervalSec: 15,
            starvationCasualtyTimerSec: 15,
            alarmTimerSec: 0,
            colonyLost: false,
            lossCause: null, // 'HYPOXIA' | 'STARVATION'
            lostAtMetSeconds: 0,
        },
        structures: [],
        selectedStructureId: null,
        ripples: [],
        resupply: {
            state: 'ALIGNING', // 'ALIGNING' | 'OPEN' | 'IN_TRANSIT'
            alignDurationSec: 60,
            openDurationSec: 45,
            timeRemainingSec: 60,
            transitDurationSec: 10,
            transitRemainingSec: 0,
            landingAnim: 1, // 0 -> 1 descent animation when recurring pod arrives
            pendingPayload: null,
            pendingPrecision: 'standard',
            deliveryCount: 1,
        },
        solarFlare: {
            state: 'CLEAR', // 'CLEAR' | 'WARNING' | 'ACTIVE'
            phase4ElapsedSec: 0,
            nextFlareInSec: randomHazardInterval(
                HAZARD_TUNING.FLARE_CLEAR_GAP_MIN_SEC,
                HAZARD_TUNING.FLARE_CLEAR_GAP_MAX_SEC
            ),
            phaseRemainingSec: 0,
            phaseDurationSec: 0,
            warningDurationSec: HAZARD_TUNING.FLARE_WARNING_DURATION_SEC,
            stormDurationSec: HAZARD_TUNING.FLARE_BASE_STORM_DURATION_SEC,
            safeModeEnabled: false,
            surgeApplied: false,
            damagedCount: 0,
            flareCount: 0,
            flaresSurvived: 0,
            intensityLevel: 1.0,
            audioCueTimer: 0,
        },
        hazardDirector: {
            activeHazard: null,
            nextMicrometeoriteInSec: randomHazardInterval(
                HAZARD_TUNING.MICROMETEORITE_INTERVAL_MIN_SEC,
                HAZARD_TUNING.MICROMETEORITE_INTERVAL_MAX_SEC
            ),
            micrometeoriteAlertRemainingSec: 0,
            lastMicrometeorite: null,
        },
        milestones: {
            completed: [],
            awards: [],
            unseenCount: 0,
            tier1PositiveHours: 0,
            tier2ClosedLoopHours: 0,
            commsRelayUnlocked: false,
            gridExpanded: false,
            fastChargeUnlocked: false,
            maintenanceBayUnlocked: false,
        },
        memos: {
            /** @type {string[]} */
            readIds: [],
            /** @type {string[]} */
            autoShownIds: [],
            /** @type {string | null} */
            pendingAutoOpenId: null,
        },
    },

    toast: {
        source: '',
        message: '',
        tone: 'cyan',
        timestamp: '',
        expiresAt: 0,
        visible: false,
    },


    listeners: new Set(),
    handlers: {
        resetPrologue: null,
        resetHunker: null,
        initBuilder: null,
        savePhase: null,
    },

    subscribe(fn) {
        this.listeners.add(fn);
    },

    emit(eventType, payload) {
        this.listeners.forEach((fn) => fn(eventType, payload, this));
    },

    getSiteById(id) {
        return LANDING_ZONES.find((z) => z.id === id) || null;
    },

    showToast(source, message, tone, durationSec) {
        const hrs = Math.floor(this.metSeconds / 3600);
        const mins = Math.floor((this.metSeconds % 3600) / 60);
        const secs = Math.floor(this.metSeconds % 60);
        const pad = (n) => String(n).padStart(2, '0');
        const effectiveDur = this.phase === 'BASE_BUILDER' ? 4.5 : durationSec || 6.5;

        this.toast.source = source;
        this.toast.message = message;
        this.toast.tone = tone || 'cyan';
        this.toast.timestamp = `T+${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
        this.toast.expiresAt = performance.now() + effectiveDur * 1000;
        this.toast.visible = true;
        this.emit('TOAST_UPDATED', this.toast);
    },

    selectSite(siteId, options) {
        const opts = options || {};
        const site = this.getSiteById(siteId);
        if (!site) return;

        const changed = this.selectedSiteId !== site.id;
        this.selectedSiteId = site.id;

        if (opts.slew !== false) {
            this.orbit.slewTargetLon = -(site.lonDeg * Math.PI) / 180;
            this.orbit.dragVelocity = 0;
            if (this.orbit.autoRotate) {
                this.orbit.autoRotate = false;
                this.emit('ORBIT_SETTINGS_CHANGED');
            }
        }

        if (changed) AudioFX.playSelect();
        this.emit('SITE_SELECTED', site);
    },

    getEffectiveMaxMassKg() {
        return this.manifest.precisionMode === 'precision'
            ? MANIFEST_LIMITS.baseMaxMassKg - MANIFEST_LIMITS.precisionMassPenaltyKg
            : MANIFEST_LIMITS.baseMaxMassKg;
    },

    setPrecisionMode(mode) {
        if (mode !== 'standard' && mode !== 'precision') return;
        if (this.manifest.precisionMode === mode) return;
        this.manifest.precisionMode = mode;
        AudioFX.playSelect();
        this.emit('MANIFEST_UPDATED');
    },

    getAvailableColonistBerths() {
        if (this.manifest.returnPhase !== 'BASE_BUILDER' || !this.builder.initialized) {
            return 0;
        }
        const b = this.builder;
        const openNow = Math.max(0, (b.resources.colonistCap || 1) - (b.resources.colonists || 0));
        let inTransitCrew = 0;
        if (b.resupply && b.resupply.pendingPayload) {
            inTransitCrew += Number(b.resupply.pendingPayload['colonist-transfer']) || 0;
        }
        if (Array.isArray(b.supplyPods)) {
            b.supplyPods.forEach((p) => {
                if (p && p.payload) {
                    inTransitCrew += Number(p.payload['colonist-transfer']) || 0;
                }
            });
        }
        return Math.max(0, openNow - inTransitCrew);
    },

    getManifestTotals() {
        let massKg = 0;
        let volumeM3 = 0;
        let itemCount = 0;
        const availBerths = this.getAvailableColonistBerths();
        const crewQty = this.manifest.quantities['colonist-transfer'] || 0;
        if (crewQty > availBerths) {
            this.manifest.quantities['colonist-transfer'] = availBerths;
        }
        CARGO_CATALOG.forEach((item) => {
            const qty = this.manifest.quantities[item.id] || 0;
            massKg += qty * item.massKg;
            volumeM3 += qty * item.volumeM3;
            itemCount += qty;
        });
        volumeM3 = Math.round(volumeM3 * 10) / 10;
        const maxMassKg = this.getEffectiveMaxMassKg();
        const overMass = massKg > maxMassKg;
        const overVolume = volumeM3 > MANIFEST_LIMITS.maxVolumeM3;
        const overCrew = (this.manifest.quantities['colonist-transfer'] || 0) > availBerths;
        return {
            massKg,
            maxMassKg,
            volumeM3,
            itemCount,
            overMass,
            overVolume,
            overCrew,
            availBerths,
            isValid: itemCount > 0 && !overMass && !overVolume && !overCrew,
        };
    },

    adjustCargo(itemId, delta) {
        const current = this.manifest.quantities[itemId] || 0;
        const maxAllowed =
            itemId === 'colonist-transfer' ? Math.min(10, this.getAvailableColonistBerths()) : 10;
        const next = Math.max(0, Math.min(maxAllowed, current + delta));
        if (next === current) return;
        this.manifest.quantities[itemId] = next;
        AudioFX.playStepTap();
        this.emit('MANIFEST_UPDATED');
    },

    clearManifest() {
        CARGO_CATALOG.forEach((item) => {
            this.manifest.quantities[item.id] = 0;
        });
        AudioFX.playReturn();
        this.emit('MANIFEST_UPDATED');
    },

    transitionTo(nextPhase) {
        if (!PHASES.includes(nextPhase)) {
            console.warn('Invalid mission phase:', nextPhase);
            return;
        }
        if (this.phase === nextPhase && nextPhase !== 'HUNKER_DOWN') return;

        const prevPhase = this.phase;

        if (nextPhase === 'PROLOGUE') {
            const site = this.getSiteById(this.selectedSiteId) || this.committedSite;
            if (!site) return;
            this.committedSite = site;
            if (prevPhase === 'ORBIT_SELECT') {
                this.metSeconds = 0;
            }
            this.runRecorded = false;
            this.rocketsChartered = 0;
            this.builder.initialized = false;
            this.manifest.returnPhase = 'HUNKER_DOWN';
            this.orbit.transitionFlash = 1.0;

            if (this.handlers.resetPrologue) this.handlers.resetPrologue(site);

            AudioFX.playCommit();
        } else if (nextPhase === 'MANIFEST') {
            if (!this.prologue.allRestored && prevPhase === 'PROLOGUE') return;
            this.manifest.returnPhase =
                prevPhase === 'BASE_BUILDER' ? 'BASE_BUILDER' : 'HUNKER_DOWN';
            this.orbit.transitionFlash = 1.0;
            AudioFX.playCommit();
        } else if (nextPhase === 'HUNKER_DOWN') {
            const totals = this.getManifestTotals();
            if (!totals.isValid) return;
            this.manifest.lockedPayload = {
                ...this.manifest.quantities,
            };
            this.rocketsChartered = 1;
            this.runRecorded = false;
            this.builder.initialized = false;
            this.orbit.transitionFlash = 1.0;
            if (this.handlers.resetHunker) {
                this.handlers.resetHunker(this.committedSite || LANDING_ZONES[0]);
            }
            AudioFX.playCommit();
        } else if (nextPhase === 'BASE_BUILDER') {
            const site = this.committedSite || LANDING_ZONES[0];
            if (!this.builder.initialized || prevPhase === 'HUNKER_DOWN') {
                const beaconCoords =
                    this.hunker.beaconPlaced &&
                        typeof this.hunker.beaconX === 'number' &&
                        typeof this.hunker.beaconY === 'number'
                        ? { x: this.hunker.beaconX, y: this.hunker.beaconY }
                        : null;
                if (this.handlers.initBuilder) {
                    this.handlers.initBuilder(
                        site,
                        this.manifest.lockedPayload || this.manifest.quantities,
                        this.manifest.precisionMode,
                        this.hunker.beaconPlaced,
                        beaconCoords
                    );
                }
                if (this.prologue.salvageBonus && !this.prologue.salvageAppliedToBuilder) {
                    const bonus = this.prologue.salvageBonus;
                    if (bonus.botParts > 0) this.builder.inventory.botParts += bonus.botParts;
                    if (bonus.regolith > 0) this.builder.resources.regolith += bonus.regolith;
                    if (bonus.ice > 0) this.builder.resources.ice += bonus.ice;
                    this.prologue.salvageAppliedToBuilder = true;
                }
                this.orbit.transitionFlash = 1.0;
                AudioFX.playAllRestored();
            } else {
                AudioFX.playCommit();
            }
        } else if (nextPhase === 'ORBIT_SELECT') {
            // Auto-archive active colony expedition when returning to Orbit
            const wasActiveColony =
                prevPhase === 'BASE_BUILDER' ||
                (prevPhase === 'MANIFEST' && this.manifest.returnPhase === 'BASE_BUILDER');
            if (
                wasActiveColony &&
                this.builder.initialized &&
                !this.builder.lifeSupport.colonyLost &&
                !this.runRecorded
            ) {
                const site = this.committedSite || LANDING_ZONES[0];
                this.runRecorded = true;
                MissionArchive.recordRun({
                    siteName: site.name,
                    siteCode: site.code,
                    difficulty: site.difficulty,
                    outcome: 'Colony Operational (Archived)',
                    isFailure: false,
                    metSeconds: this.metSeconds,
                    peakPopulation: this.builder.resources.peakColonists || 1,
                    rocketsChartered: Math.max(1, this.rocketsChartered),
                    awards: (this.builder.milestones && this.builder.milestones.awards) || [],
                });
                this.emit('ARCHIVE_UPDATED');
            }
            this.metSeconds = 0;
            this.builder.initialized = false;
            this.builder.paused = false;
            this.builder.lifeSupport.hypoxiaActive = false;
            this.builder.lifeSupport.starvationActive = false;
            this.builder.lifeSupport.colonyLost = false;
            this.manifest.returnPhase = 'HUNKER_DOWN';
            AudioFX.playReturn();
        }

        this.phase = nextPhase;
        this.emit('PHASE_CHANGED', { from: prevPhase, to: nextPhase });

        if (nextPhase !== 'ORBIT_SELECT') {
            if (this.handlers.savePhase) this.handlers.savePhase('phase');
        }

        if (nextPhase === 'PROLOGUE') {
            this.showToast(
                'MISSION CONTROL · SOLAR FLARE BLACKOUT (T-48H)',
                `Touchdown confirmed at ${this.committedSite.name}. Search the scattered Debris Fields to locate an intact Transceiver for the Comms Dish, salvage bonus colony supplies, and reboot all 3 precursor assets.`,
                'amber',
                10.0
            );
        } else if (nextPhase === 'HUNKER_DOWN') {
            const site = this.committedSite || LANDING_ZONES[0];
            const outside = !this.hunker.astronautInside;
            this.showToast(
                outside
                    ? 'LAUNCH CONFIRMED · RETURN TO LANDER AIRLOCK'
                    : 'EARTH LAUNCH CONFIRMED · T-72:00 TO ARRIVAL',
                outside
                    ? `Supply rocket en route to ${site.name}. Return to the Lander airlock, or stay on EVA to brush solar dust, plant a Landing Beacon, and scavenge remaining debris fields.`
                    : `Supply rocket en route to ${site.name}. Ration Lander systems, brush solar dust, plant a Landing Beacon, or scavenge nearby debris fields before T-00:00.`,
                outside ? 'amber' : 'cyan',
                7.5
            );
        } else if (nextPhase === 'BASE_BUILDER' && prevPhase === 'HUNKER_DOWN') {
            const site = this.committedSite || LANDING_ZONES[0];
            const inv = this.builder.inventory;
            const summaryParts = [];
            if (inv.habitatKits > 0) summaryParts.push(`${inv.habitatKits}× Habitat`);
            if (inv.solarKits > 0) summaryParts.push(`${inv.solarKits}× Solar`);
            if (inv.batteryKits > 0) summaryParts.push(`${inv.batteryKits}× Battery`);
            if (inv.botParts > 0) summaryParts.push(`${inv.botParts}× Bot Parts`);
            if (inv.scrubberKits > 0) summaryParts.push(`${inv.scrubberKits}× O2 Scrubber`);
            if (inv.hydroponicsKits > 0) summaryParts.push(`${inv.hydroponicsKits}× Hydroponic Dome`);
            if (inv.o2Tanks > 0) summaryParts.push(`${inv.o2Tanks}× O2 Tanks`);
            if (inv.mreRations > 0) summaryParts.push(`${inv.mreRations}× MRE Crates`);
            if (inv.dustFilters > 0) summaryParts.push(`${inv.dustFilters}× Dust Filters`);
            if (inv.thermalBlankets > 0) summaryParts.push(`${inv.thermalBlankets}× Thermal Blankets`);

            const bonus = this.prologue.salvageBonus;
            if (bonus && bonus.regolith > 0) summaryParts.push(`+${bonus.regolith}t Salvaged Regolith`);
            if (bonus && bonus.ice > 0) summaryParts.push(`+${bonus.ice}t Salvaged Ice`);
            const dropDesc =
                this.manifest.precisionMode === 'precision'
                    ? 'Precision Drop landed right beside the Lander.'
                    : this.hunker.beaconPlaced
                        ? 'Landing Beacon guided Standard Drop into mid-range sector.'
                        : 'Standard Drop touched down on an outer grid tile.';
            this.showToast(
                'SUPPLY POD UNPACKED · 24×24 SECTOR ONLINE',
                `${site.name} sector active. ${dropDesc} Drag to pan, scroll/pinch to zoom, and dispatch Survey Bot SRV-02 into the fog to reveal Ice Pockets, Rich Regolith Veins & Wreckage. Unpacked: ${summaryParts.join(', ') || 'Standard reserves'}.`,
                'emerald',
                9.5
            );
        }
    },
};