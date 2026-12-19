import {
  PHASES,
  PHASE_META,
  LANDING_ZONES,
  CARGO_CATALOG,
  WEARABLE_STRUCT_TYPES,
} from '../data/config.js';
import { HAZARD_TUNING, randomHazardInterval } from '../data/hazardTuning.js';
import { normalizeDockedRoverState } from '../data/roverTuning.js';
import { AudioFX } from '../audio/audio.js';
import { GameState } from './state.js';

/* ===================================================================
   1C. ACTIVE MISSION SAVE, MULTI-SLOT MANAGER & JSON SNAPSHOT I/O
   =================================================================== */
export const ActiveSave = (function createActiveSave() {
  const STORAGE_KEY = 'regolith_first_step_active_save_v2';
  const SLOT_INDEX_KEY = 'regolith_first_step_slot_index_v1';
  const SLOT_KEY_PREFIX = 'regolith_first_step_slot_';
  const SAVE_VERSION = 4;
  const SAVE_STATUS = {
    CURRENT: 'current',
    RESET_REQUIRED: 'reset_required',
    INVALID: 'invalid',
    MISSING: 'missing',
  };
  let lastSavedAtMs = 0;
  let lastSaveStatus = SAVE_STATUS.MISSING;
  let legacySaveDetected = false;
  let freshLZ01StartedAfterLegacy = false;

  const handlers = {
    resetAutoSaveTimer: null,
    onBeforePhaseResume: null,
    onAfterPhaseResume: null,
    onLocalSave: null,
  };

  function cloneJSON(obj) {
    return obj === null || obj === undefined ? obj : JSON.parse(JSON.stringify(obj));
  }

  function formatSaveMet(totalSeconds) {
    const safe = Math.max(0, Number(totalSeconds) || 0);
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = Math.floor(safe % 60);
    const tenths = Math.floor((safe % 1) * 10);
    const pad = (n) => String(n).padStart(2, '0');
    return `T+${pad(hrs)}:${pad(mins)}:${pad(secs)}.${tenths}`;
  }

  function getSaveStatus(data) {
    if (!data || typeof data !== 'object') return SAVE_STATUS.INVALID;
    if (Number.isInteger(data.version) && data.version > 0 && data.version < SAVE_VERSION) {
      return SAVE_STATUS.RESET_REQUIRED;
    }
    if (data.version !== SAVE_VERSION) return SAVE_STATUS.INVALID;
    if (!PHASES.includes(data.phase) || data.phase === 'ORBIT_SELECT') {
      return SAVE_STATUS.INVALID;
    }
    return LANDING_ZONES.some((z) => z.id === data.committedSiteId)
      ? SAVE_STATUS.CURRENT
      : SAVE_STATUS.INVALID;
  }

  function validateSaveData(data) {
    const status = getSaveStatus(data);
    lastSaveStatus = status;
    if (status === SAVE_STATUS.RESET_REQUIRED) legacySaveDetected = true;
    if (status !== SAVE_STATUS.CURRENT) return null;
    const site = LANDING_ZONES.find((z) => z.id === data.committedSiteId);
    return { data, site };
  }

  function getActiveSaveStatus() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        lastSaveStatus = SAVE_STATUS.MISSING;
        return lastSaveStatus;
      }
      validateSaveData(JSON.parse(raw));
      return lastSaveStatus;
    } catch {
      lastSaveStatus = SAVE_STATUS.INVALID;
      return lastSaveStatus;
    }
  }

  function canSaveCurrentRun() {
    if (!GameState || GameState.phase === 'ORBIT_SELECT') return false;
    if (!GameState.committedSite) return false;
    if (GameState.phase === 'HUNKER_DOWN' && GameState.hunker.status === 'FAILED') {
      return false;
    }
    if (GameState.builder.lifeSupport && GameState.builder.lifeSupport.colonyLost) {
      return false;
    }
    if (
      getActiveSaveStatus() === SAVE_STATUS.RESET_REQUIRED &&
      legacySaveDetected &&
      !freshLZ01StartedAfterLegacy
    ) {
      return false;
    }
    return true;
  }

  function markFreshLZ01Started(siteId) {
    if (
      siteId === 'south-pole-rim' &&
      getActiveSaveStatus() === SAVE_STATUS.RESET_REQUIRED &&
      legacySaveDetected
    ) {
      freshLZ01StartedAfterLegacy = true;
    }
  }

  function serialize() {
    const p = GameState.prologue;
    const m = GameState.manifest;
    const h = GameState.hunker;
    const b = GameState.builder;
    const site = GameState.committedSite || LANDING_ZONES[0];

    return {
      version: SAVE_VERSION,
      savedAtISO: new Date().toISOString(),
      phase: GameState.phase,
      selectedSiteId: GameState.selectedSiteId || site.id,
      committedSiteId: site.id,
      metSeconds: GameState.metSeconds,
      rocketsChartered: GameState.rocketsChartered,
      runRecorded: Boolean(GameState.runRecorded),
      prologue: {
        astronaut: cloneJSON(p.astronaut),
        objects: cloneJSON(p.objects),
        debris: cloneJSON(p.debris),
        debrisFields: Array.isArray(p.debrisFields) ? cloneJSON(p.debrisFields) : [],
        salvageBonus: p.salvageBonus
          ? cloneJSON(p.salvageBonus)
          : { botParts: 0, regolith: 0, ice: 0 },
        salvageAppliedToBuilder: Boolean(p.salvageAppliedToBuilder),
        hasTransceiver: Boolean(p.hasTransceiver),
        allRestored: Boolean(p.allRestored),
        lowWarnPlayed: Boolean(p.lowWarnPlayed),
        blueprintsRecovered: Boolean(p.blueprintsRecovered),
        footprints: Array.isArray(p.footprints) ? cloneJSON(p.footprints.slice(-140)) : [],
      },
      manifest: {
        returnPhase: m.returnPhase,
        precisionMode: m.precisionMode,
        quantities: cloneJSON(m.quantities),
        lockedPayload: cloneJSON(m.lockedPayload),
      },
      hunker: {
        hoursTotal: h.hoursTotal,
        hoursRemaining: h.hoursRemaining,
        speed: h.speed,
        power: h.power,
        o2: h.o2,
        cabinTemp: h.cabinTemp,
        powerDrainPerHr: h.powerDrainPerHr,
        o2DrainPerHr: h.o2DrainPerHr,
        solarTricklePerHr: h.solarTricklePerHr,
        switches: cloneJSON(h.switches),
        astronautInside: Boolean(h.astronautInside),
        panelDust: h.panelDust,
        brushProgress: h.brushProgress,
        beaconPlaced: Boolean(h.beaconPlaced),
        beaconX: typeof h.beaconX === 'number' ? h.beaconX : null,
        beaconY: typeof h.beaconY === 'number' ? h.beaconY : null,
        beaconSpot: h.beaconSpot ? cloneJSON(h.beaconSpot) : { x: -175, y: 125 },
        beaconProgress: h.beaconProgress,
        activeEvaTask: h.activeEvaTask,
        pendingEvaTask: h.pendingEvaTask,
        hasDustFilters: Boolean(h.hasDustFilters),
        hasThermalBlankets: Boolean(h.hasThermalBlankets),
        status: h.status,
        landingProgress: h.landingProgress,
        podLanded: Boolean(h.podLanded),
        lowWarnPlayed: Boolean(h.lowWarnPlayed),
      },
      builder: {
        initialized: Boolean(b.initialized),
        siteId: b.siteId,
        activeTier: Number(b.activeTier) || 1,
        cols: b.cols,
        rows: b.rows,
        craters: Array.isArray(b.craters) ? cloneJSON(b.craters) : [],
        landerCol: b.landerCol,
        landerRow: b.landerRow,
        podCol: b.podCol,
        podRow: b.podRow,
        zoomAnim: b.zoomAnim,
        camera: cloneJSON(b.camera),
        speed: b.speed,
        paused: Boolean(b.paused),
        solarHours: b.solarHours,
        solarFactor: b.solarFactor,
        dustEfficiency: b.dustEfficiency,
        isNight: Boolean(b.isNight),
        nightModeEnabled: Boolean(b.nightModeEnabled),
        revealed: b.revealed ? Array.from(b.revealed) : null,
        prepped: Array.isArray(b.tiles) ? b.tiles.map((t) => (t && t.isPrepped ? 1 : 0)) : null,
        sitePrepJobs: Array.isArray(b.sitePrepJobs) ? cloneJSON(b.sitePrepJobs) : [],
        revealedCount: b.revealedCount,
        wreckageScannedCount: b.wreckageScannedCount,
        anomalies: cloneJSON(b.anomalies),
        surveyBot: {
          ...cloneJSON(b.surveyBot),
          tracks: Array.isArray(b.surveyBot.tracks)
            ? cloneJSON(b.surveyBot.tracks.slice(-80))
            : [],
        },
        cargoRover: {
          ...cloneJSON(b.cargoRover),
          tracks: Array.isArray(b.cargoRover && b.cargoRover.tracks)
            ? cloneJSON(b.cargoRover.tracks.slice(-80))
            : [],
        },
        cargoRovers: Array.isArray(b.cargoRovers)
          ? cloneJSON(b.cargoRovers).map((rover) => ({
              ...rover,
              tracks: Array.isArray(rover.tracks) ? rover.tracks.slice(-80) : [],
            }))
          : [],
        cargoFleetOwned: Number(b.cargoFleetOwned) || 0,
        repairBot: {
          ...cloneJSON(b.repairBot),
          tracks: Array.isArray(b.repairBot && b.repairBot.tracks)
            ? cloneJSON(b.repairBot.tracks.slice(-80))
            : [],
        },
        roads: Array.isArray(b.roads) ? cloneJSON(b.roads) : [],
        supplyPods: Array.isArray(b.supplyPods) ? cloneJSON(b.supplyPods) : [],
        podMarkers: Array.isArray(b.podMarkers) ? cloneJSON(b.podMarkers) : [],
        inventory: cloneJSON(b.inventory),
        resources: cloneJSON(b.resources),
        lifeSupport: cloneJSON(b.lifeSupport),
        structures: cloneJSON(b.structures),
        resupply: cloneJSON(b.resupply),
        solarFlare: cloneJSON(b.solarFlare),
        hazardDirector: cloneJSON(b.hazardDirector),
        milestones: cloneJSON(b.milestones),
        memos: b.memos
          ? {
              readIds: Array.isArray(b.memos.readIds) ? b.memos.readIds.slice() : [],
              autoShownIds: Array.isArray(b.memos.autoShownIds)
                ? b.memos.autoShownIds.slice()
                : [],
            }
          : null,
        roverUpgradeTier: Number(b.roverUpgradeTier) || 0,
        marsProgram: b.marsProgram ? cloneJSON(b.marsProgram) : null,
      },
    };
  }

  function hydrate(rawData, options) {
    const opts = options || {};
    const checked = validateSaveData(rawData);
    if (!checked) return false;
    const { data, site } = checked;

    GameState.emit('SAVE_HYDRATING');
    GameState.selectedSiteId = site.id;
    GameState.committedSite = site;
    GameState.metSeconds = Math.max(0, Number(data.metSeconds) || 0);
    GameState.rocketsChartered = Math.max(0, Number(data.rocketsChartered) || 0);
    GameState.runRecorded = Boolean(data.runRecorded);

    // Hydrate Phase 2 (PROLOGUE)
    if (data.prologue) {
      const p = GameState.prologue;
      if (data.prologue.astronaut) {
        Object.assign(p.astronaut, data.prologue.astronaut);
      }
      p.objects = Array.isArray(data.prologue.objects) ? cloneJSON(data.prologue.objects) : [];
      if (Array.isArray(data.prologue.debrisFields) && data.prologue.debrisFields.length > 0) {
        p.debrisFields = cloneJSON(data.prologue.debrisFields);
      } else if (data.prologue.debris) {
        p.debrisFields = [cloneJSON(data.prologue.debris)];
      } else {
        p.debrisFields = [];
      }
      p.debris = p.debrisFields.find((d) => !d.scavenged) || p.debrisFields[0] || null;
      p.activeDebrisId = null;
      p.pendingDebrisId = null;
      p.salvageBonus = Object.assign(
        { botParts: 0, regolith: 0, ice: 0 },
        data.prologue.salvageBonus || {}
      );
      p.salvageAppliedToBuilder = Boolean(data.prologue.salvageAppliedToBuilder);
      p.hasTransceiver = Boolean(data.prologue.hasTransceiver);
      p.scavengingDebris = false;
      p.pendingDebris = false;
      p.activeRepairId = null;
      p.pendingRepairId = null;
      p.hoverObjectId = null;
      p.footprints = Array.isArray(data.prologue.footprints) ? cloneJSON(data.prologue.footprints) : [];
      p.sparks = [];
      p.allRestored = Boolean(data.prologue.allRestored);
      p.lowWarnPlayed = Boolean(data.prologue.lowWarnPlayed);
      p.blueprintsRecovered = Boolean(data.prologue.blueprintsRecovered);
    }

    // Hydrate Phase 3A (MANIFEST)
    if (data.manifest) {
      GameState.manifest.returnPhase =
        data.manifest.returnPhase === 'BASE_BUILDER' ? 'BASE_BUILDER' : 'HUNKER_DOWN';
      GameState.manifest.precisionMode =
        data.manifest.precisionMode === 'precision' ? 'precision' : 'standard';
      CARGO_CATALOG.forEach((item) => {
        GameState.manifest.quantities[item.id] = Math.max(
          0,
          Number(data.manifest.quantities && data.manifest.quantities[item.id]) || 0
        );
      });
      GameState.manifest.lockedPayload = data.manifest.lockedPayload
        ? cloneJSON(data.manifest.lockedPayload)
        : null;
    }

    // Hydrate Phase 3B (HUNKER_DOWN)
    if (data.hunker) {
      const h = GameState.hunker;
      Object.assign(h, cloneJSON(data.hunker));
      h.switches = Object.assign(
        { heater: 'HIGH', comms: 'ACTIVE', scrubber: 'NORMAL' },
        data.hunker.switches || {}
      );
      h.beaconX = typeof data.hunker.beaconX === 'number' ? data.hunker.beaconX : null;
      h.beaconY = typeof data.hunker.beaconY === 'number' ? data.hunker.beaconY : null;
      if (
        data.hunker.beaconSpot &&
        typeof data.hunker.beaconSpot.x === 'number' &&
        typeof data.hunker.beaconSpot.y === 'number'
      ) {
        h.beaconSpot = { x: data.hunker.beaconSpot.x, y: data.hunker.beaconSpot.y };
      } else if (h.beaconPlaced && h.beaconX !== null && h.beaconY !== null) {
        h.beaconSpot = { x: h.beaconX, y: h.beaconY };
      }
      h.beaconAimMode = false;
      h.failCause = null;
      h.failHeadline = '';
      h.failReason = '';
    }

    // Hydrate Phase 4 (BASE_BUILDER)
    if (data.builder) {
      const b = GameState.builder;
      const sb = data.builder;
      b.initialized = Boolean(sb.initialized);
      b.siteId = sb.siteId || site.id;
      b.activeTier = Math.max(1, Math.min(5, Math.floor(Number(sb.activeTier) || 1)));
      b.cols = sb.cols || 60;
      b.rows = sb.rows || 60;
      b.landerCol = typeof sb.landerCol === 'number' ? sb.landerCol : 30;
      b.landerRow = typeof sb.landerRow === 'number' ? sb.landerRow : 30;
      b.podCol = typeof sb.podCol === 'number' ? sb.podCol : 29;
      b.podRow = typeof sb.podRow === 'number' ? sb.podRow : 30;
      b.craters = Array.isArray(sb.craters) ? cloneJSON(sb.craters) : [];
      b.zoomAnim = typeof sb.zoomAnim === 'number' ? sb.zoomAnim : 1;
      if (sb.camera) Object.assign(b.camera, sb.camera);
      b.speed = sb.speed || 1;
      b.paused = Boolean(sb.paused);
      b.solarHours = typeof sb.solarHours === 'number' ? sb.solarHours : 14;
      b.solarFactor = typeof sb.solarFactor === 'number' ? sb.solarFactor : 0.88;
      b.dustEfficiency = typeof sb.dustEfficiency === 'number' ? sb.dustEfficiency : 0.92;
      b.isNight = Boolean(sb.isNight);
      b.nightModeEnabled = sb.nightModeEnabled === true;
      b.selectedTool = null;
      b.hoverTile = null;

      const totalTiles = b.cols * b.rows;
      b.revealed =
        Array.isArray(sb.revealed) && sb.revealed.length === totalTiles
          ? Uint8Array.from(sb.revealed)
          : new Uint8Array(totalTiles);
      b.tiles =
        Array.isArray(sb.prepped) && sb.prepped.length === totalTiles
          ? sb.prepped.map((v) => ({ isPrepped: Boolean(v) }))
          : Array.from({ length: totalTiles }, () => ({ isPrepped: false }));
      b.sitePrepJobs = Array.isArray(sb.sitePrepJobs)
        ? sb.sitePrepJobs
            .filter((j) => j && typeof j.col === 'number' && typeof j.row === 'number')
            .map((j) => ({
              col: j.col,
              row: j.row,
              w: 2,
              h: 2,
              progress: Math.max(0, Math.min(1, Number(j.progress) || 0)),
              duration: Number(j.duration) || 4.0,
            }))
        : [];
      b.selectedTile = null;
      b.revealedCount = Number(sb.revealedCount) || 0;
      b.wreckageScannedCount = Number(sb.wreckageScannedCount) || 0;
      b.anomalies = Array.isArray(sb.anomalies) ? cloneJSON(sb.anomalies) : [];

      if (sb.surveyBot) {
        Object.assign(b.surveyBot, cloneJSON(sb.surveyBot));
        b.surveyBot.radiationFault = Boolean(b.surveyBot.radiationFault);
        b.surveyBot.faultRepairing = Boolean(b.surveyBot.faultRepairing);
        b.surveyBot.faultRepairProgress = Number(b.surveyBot.faultRepairProgress) || 0;
        b.surveyBot.rechargeDuration = Number(b.surveyBot.rechargeDuration) || 25;
        b.surveyBot.rechargeRemaining = Number(b.surveyBot.rechargeRemaining) || 0;
        b.surveyBot.haulPodId = sb.surveyBot.haulPodId || null;
        b.surveyBot.carryingPod = sb.surveyBot.carryingPod ? cloneJSON(sb.surveyBot.carryingPod) : null;
        b.surveyBot.loadProgress = Number(sb.surveyBot.loadProgress) || 0;
        b.surveyBot.needsRechargeAfterReturn = Boolean(sb.surveyBot.needsRechargeAfterReturn);
        b.surveyBot.homeBuildingId = sb.surveyBot.homeBuildingId || 'lm-lander';
        b.surveyBot.dockedBuildingId =
          sb.surveyBot.dockedBuildingId ||
          (['IDLE', 'RECHARGING'].includes(sb.surveyBot.state) ? 'lm-lander' : null);
        b.surveyBot.dockTargetBuildingId = sb.surveyBot.dockTargetBuildingId || null;
        b.surveyBot.batteryPct = Number.isFinite(Number(sb.surveyBot.batteryPct))
          ? Math.max(0, Math.min(100, Number(sb.surveyBot.batteryPct)))
          : 100;
        normalizeDockedRoverState(b.surveyBot);
        b.surveyBot.emergencyDocked = Boolean(sb.surveyBot.emergencyDocked);
        b.surveyBot.dockElapsedSec = Math.max(0, Number(sb.surveyBot.dockElapsedSec) || 0);
        if (sb.surveyBot.state === 'RECHARGING' && sb.surveyBot.batteryPct === undefined) {
          b.surveyBot.state = 'IDLE';
          b.surveyBot.rechargeRemaining = 0;
          b.surveyBot.needsRechargeAfterReturn = false;
        }
      }

      if (sb.cargoRover) {
        Object.assign(b.cargoRover, cloneJSON(sb.cargoRover));
        b.cargoRover.unlocked = Boolean(b.cargoRover.unlocked);
        b.cargoRover.radiationFault = Boolean(b.cargoRover.radiationFault);
        b.cargoRover.faultRepairing = Boolean(b.cargoRover.faultRepairing);
        b.cargoRover.faultRepairProgress = Number(b.cargoRover.faultRepairProgress) || 0;
        b.cargoRover.homeBuildingId = sb.cargoRover.homeBuildingId || 'lm-lander';
        b.cargoRover.dockedBuildingId =
          sb.cargoRover.dockedBuildingId ||
          (sb.cargoRover.state === 'IDLE' ? 'lm-lander' : null);
        b.cargoRover.dockTargetBuildingId = sb.cargoRover.dockTargetBuildingId || null;
        b.cargoRover.batteryPct = Number.isFinite(Number(sb.cargoRover.batteryPct))
          ? Math.max(0, Math.min(100, Number(sb.cargoRover.batteryPct)))
          : 100;
        normalizeDockedRoverState(b.cargoRover);
        b.cargoRover.emergencyDocked = Boolean(sb.cargoRover.emergencyDocked);
        b.cargoRover.dockElapsedSec = Math.max(0, Number(sb.cargoRover.dockElapsedSec) || 0);
      } else {
        b.cargoRover.unlocked = false;
        b.cargoRover.count = 0;
        b.cargoRover.state = 'IDLE';
        b.cargoRover.haulPodId = null;
        b.cargoRover.carryingPod = null;
      }
      b.cargoRovers = Array.isArray(sb.cargoRovers)
        ? cloneJSON(sb.cargoRovers).map((rover) => {
          const normalized = {
            ...rover,
            homeBuildingId: rover.homeBuildingId || 'lm-lander',
            dockedBuildingId:
              rover.dockedBuildingId || (rover.state === 'IDLE' ? 'lm-lander' : null),
            dockTargetBuildingId: rover.dockTargetBuildingId || null,
            batteryPct: Number.isFinite(Number(rover.batteryPct))
              ? Math.max(0, Math.min(100, Number(rover.batteryPct)))
              : 100,
            emergencyDocked: Boolean(rover.emergencyDocked),
            dockElapsedSec: Math.max(0, Number(rover.dockElapsedSec) || 0),
            tracks: Array.isArray(rover.tracks) ? rover.tracks.slice(-80) : [],
          };
          normalizeDockedRoverState(normalized);
          return normalized;
        })
        : [];
      b.cargoFleetOwned = Math.max(
        0,
        Math.floor(Number(sb.cargoFleetOwned) || Number(b.cargoRover.count) || b.cargoRovers.length)
      );

      if (sb.repairBot && typeof sb.repairBot === 'object') {
        Object.assign(b.repairBot, cloneJSON(sb.repairBot));
        b.repairBot.active = Boolean(b.repairBot.active);
        b.repairBot.state = sb.repairBot.state || 'STANDBY';
        b.repairBot.targetStructId = sb.repairBot.targetStructId || null;
        b.repairBot.targetCol = typeof sb.repairBot.targetCol === 'number' ? sb.repairBot.targetCol : null;
        b.repairBot.targetRow = typeof sb.repairBot.targetRow === 'number' ? sb.repairBot.targetRow : null;
        b.repairBot.repairProgress = Number(b.repairBot.repairProgress) || 0;
        b.repairBot.repairDuration = Number(b.repairBot.repairDuration) || 2.5;
        b.repairBot.onRoad = Boolean(sb.repairBot.onRoad);
        b.repairBot.tracks = Array.isArray(sb.repairBot.tracks) ? sb.repairBot.tracks.slice(-80) : [];
      } else {
        b.repairBot = {
          active: false,
          x: 0,
          y: 0,
          col: b.landerCol,
          row: b.landerRow,
          facing: 0,
          targetCol: null,
          targetRow: null,
          targetStructId: null,
          state: 'STANDBY',
          repairProgress: 0,
          repairDuration: 2.5,
          onRoad: false,
          tracks: [],
        };
      }

      b.roads = Array.isArray(sb.roads) ? cloneJSON(sb.roads) : [];
      b.supplyPods = Array.isArray(sb.supplyPods) ? cloneJSON(sb.supplyPods) : [];
      b.podMarkers = Array.isArray(sb.podMarkers) ? cloneJSON(sb.podMarkers) : [];

      if (sb.inventory) {
        Object.assign(b.inventory, cloneJSON(sb.inventory));
        b.inventory.cargoRovers = Number(b.inventory.cargoRovers) || 0;
      }
      if (sb.resources) {
        Object.assign(b.resources, cloneJSON(sb.resources));
        if (typeof b.resources.ice !== 'number' || Number.isNaN(b.resources.ice)) {
          b.resources.ice = 20.0;
        }
        if (typeof b.resources.icePerHr !== 'number' || Number.isNaN(b.resources.icePerHr)) {
          b.resources.icePerHr = 0.0;
        }
      }
      if (sb.lifeSupport) Object.assign(b.lifeSupport, cloneJSON(sb.lifeSupport));

      b.structures = Array.isArray(sb.structures)
        ? cloneJSON(sb.structures).map((s) => {
            if (!s || s.isLandmark) return s;
            if (
              WEARABLE_STRUCT_TYPES.includes(s.type) &&
              (typeof s.condition !== 'number' || Number.isNaN(s.condition))
            ) {
              return { ...s, condition: 100 };
            }
            return s;
          })
        : [];
      b.structures.forEach((s) => {
        if (s && (s.type === 'landing_pad' || s.type === 'launch_complex')) {
          const idx = s.row * b.cols + s.col;
          if (b.tiles[idx]) b.tiles[idx].isPrepped = true;
        }
      });
      const savedMemos =
        sb.memos && typeof sb.memos === 'object' && !Array.isArray(sb.memos)
          ? sb.memos
          : {};
      b.memos = {
        readIds: Array.isArray(savedMemos.readIds)
          ? savedMemos.readIds.filter((id) => typeof id === 'string')
          : [],
        autoShownIds: Array.isArray(savedMemos.autoShownIds)
          ? savedMemos.autoShownIds.filter((id) => typeof id === 'string')
          : [],
        pendingAutoOpenId: null,
      };

      b.roverUpgradeTier = Number(sb.roverUpgradeTier) || 0;
      b.marsProgram = Object.assign(
        {
          stage: 0,
          fuelLoaded: 0,
          fuelingActive: false,
          launching: false,
          launchAnim: 0,
          launched: false,
          launchedAtMet: 0,
        },
        sb.marsProgram && typeof sb.marsProgram === 'object' ? cloneJSON(sb.marsProgram) : {}
      );
      if (b.marsProgram.launching) {
        b.marsProgram.launching = false;
        b.marsProgram.launchAnim = 0;
      }
      b.selectedStructureId = null;
      b.ripples = [];
      if (sb.resupply) Object.assign(b.resupply, cloneJSON(sb.resupply));

      if (sb.solarFlare) {
        Object.assign(b.solarFlare, cloneJSON(sb.solarFlare));
        const flaresSurvived = Number(b.solarFlare.flaresSurvived);
        b.solarFlare.flaresSurvived =
          Number.isFinite(flaresSurvived) && flaresSurvived > 0 ? flaresSurvived : 0;
        const savedIntensity = Number(b.solarFlare.intensityLevel);
        b.solarFlare.intensityLevel =
          Number.isFinite(savedIntensity) && savedIntensity >= 1
            ? Math.min(HAZARD_TUNING.FLARE_MAX_INTENSITY, savedIntensity)
            : Math.min(
                HAZARD_TUNING.FLARE_MAX_INTENSITY,
                1 +
                  b.solarFlare.flaresSurvived *
                    HAZARD_TUNING.FLARE_INTENSITY_PER_SURVIVED
              );
      } else {
        b.solarFlare = {
          state: 'CLEAR',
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
        };
      }
      if (!b.isNight || b.solarFlare.state !== 'CLEAR' || b.solarFlare.safeModeEnabled) {
        b.nightModeEnabled = false;
      }
      const maxFlareInterval = HAZARD_TUNING.FLARE_CLEAR_GAP_MAX_SEC;
      const nextFlareInSec = b.solarFlare.nextFlareInSec;
      b.solarFlare.nextFlareInSec =
        typeof nextFlareInSec === 'number' && Number.isFinite(nextFlareInSec)
          ? Math.max(0, Math.min(maxFlareInterval, nextFlareInSec))
          : randomHazardInterval(
              HAZARD_TUNING.FLARE_CLEAR_GAP_MIN_SEC,
              HAZARD_TUNING.FLARE_CLEAR_GAP_MAX_SEC
            );
      const savedHazardDirector =
        sb.hazardDirector &&
        typeof sb.hazardDirector === 'object' &&
        !Array.isArray(sb.hazardDirector)
          ? cloneJSON(sb.hazardDirector)
          : {};
      const nextMicrometeoriteInSec = savedHazardDirector.nextMicrometeoriteInSec;
      const micrometeoriteAlertRemainingSec =
        savedHazardDirector.micrometeoriteAlertRemainingSec;
      const lastMicrometeorite = savedHazardDirector.lastMicrometeorite;
      const validLastMicrometeorite = Boolean(
        lastMicrometeorite &&
          typeof lastMicrometeorite === 'object' &&
          !Array.isArray(lastMicrometeorite) &&
          typeof lastMicrometeorite.structureId === 'string' &&
          typeof lastMicrometeorite.structureType === 'string' &&
          Number.isFinite(lastMicrometeorite.col) &&
          Number.isFinite(lastMicrometeorite.row) &&
          Number.isFinite(lastMicrometeorite.condition) &&
          typeof lastMicrometeorite.tripped === 'boolean' &&
          Number.isFinite(lastMicrometeorite.evacuatedRovers)
      );
      b.hazardDirector = {
        activeHazard:
          b.solarFlare.state === 'WARNING' || b.solarFlare.state === 'ACTIVE'
            ? 'SOLAR_FLARE'
            : savedHazardDirector.activeHazard === 'MICROMETEORITE' &&
                typeof micrometeoriteAlertRemainingSec === 'number' &&
                Number.isFinite(micrometeoriteAlertRemainingSec) &&
                validLastMicrometeorite &&
                micrometeoriteAlertRemainingSec > 0
              ? 'MICROMETEORITE'
              : null,
        nextMicrometeoriteInSec:
          typeof nextMicrometeoriteInSec === 'number' &&
          Number.isFinite(nextMicrometeoriteInSec)
            ? Math.max(
                0,
                Math.min(HAZARD_TUNING.MICROMETEORITE_INTERVAL_MAX_SEC, nextMicrometeoriteInSec)
              )
            : randomHazardInterval(
                HAZARD_TUNING.MICROMETEORITE_INTERVAL_MIN_SEC,
                HAZARD_TUNING.MICROMETEORITE_INTERVAL_MAX_SEC
              ),
        micrometeoriteAlertRemainingSec:
          b.solarFlare.state === 'CLEAR' &&
          typeof micrometeoriteAlertRemainingSec === 'number' &&
          Number.isFinite(micrometeoriteAlertRemainingSec) &&
          validLastMicrometeorite
            ? Math.max(
                0,
                Math.min(
                  HAZARD_TUNING.MICROMETEORITE_ALERT_DURATION_SEC,
                  micrometeoriteAlertRemainingSec
                )
              )
            : 0,
        lastMicrometeorite: validLastMicrometeorite ? lastMicrometeorite : null,
      };

      const defaultMilestones = {
        completed: [],
        awards: [],
        unseenCount: 0,
        tier1PositiveHours: 0,
        tier2ClosedLoopHours: 0,
        commsRelayUnlocked: false,
        gridExpanded: b.cols >= 30 && b.rows >= 30,
        fastChargeUnlocked: b.cols >= 30 && b.rows >= 30,
        maintenanceBayUnlocked: false,
      };
      if (sb.milestones && typeof sb.milestones === 'object') {
        const completedArr = Array.isArray(sb.milestones.completed)
          ? sb.milestones.completed.slice()
          : [];
        const expandedNow = Boolean(sb.milestones.gridExpanded) || (b.cols >= 30 && b.rows >= 30);
        b.milestones = {
          ...defaultMilestones,
          ...cloneJSON(sb.milestones),
          completed: completedArr,
          awards: Array.isArray(sb.milestones.awards) ? sb.milestones.awards.slice() : [],
          unseenCount: Number(sb.milestones.unseenCount) || 0,
          tier1PositiveHours: Number(sb.milestones.tier1PositiveHours) || 0,
          tier2ClosedLoopHours: Number(sb.milestones.tier2ClosedLoopHours) || 0,
          commsRelayUnlocked:
            Boolean(sb.milestones.commsRelayUnlocked) || completedArr.includes('tier2'),
          gridExpanded: expandedNow,
          fastChargeUnlocked:
            Boolean(sb.milestones.fastChargeUnlocked) ||
            completedArr.includes('tier3') ||
            expandedNow,
          maintenanceBayUnlocked:
            Boolean(sb.milestones.maintenanceBayUnlocked) || completedArr.includes('tier4'),
        };
      } else {
        b.milestones = defaultMilestones;
      }
    }

    const activeSaveStatus = opts.syncAutosave ? getActiveSaveStatus() : SAVE_STATUS.MISSING;
    if (
      opts.syncAutosave &&
      !(
        activeSaveStatus === SAVE_STATUS.RESET_REQUIRED &&
        legacySaveDetected &&
        !freshLZ01StartedAfterLegacy
      )
    ) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
        lastSaveStatus = SAVE_STATUS.CURRENT;
        legacySaveDetected = false;
        freshLZ01StartedAfterLegacy = false;
      } catch {
        // Non-fatal if quota is tight
      }
    }

    if (handlers.onBeforePhaseResume) {
      handlers.onBeforePhaseResume(GameState.builder.initialized);
    }

    const prevPhase = GameState.phase;
    GameState.phase = data.phase;
    GameState.orbit.transitionFlash = 0.85;
    AudioFX.playCommit();
    GameState.emit('PHASE_CHANGED', { from: prevPhase, to: data.phase, resumed: true });

    const phaseLabel = (PHASE_META[data.phase] && PHASE_META[data.phase].short) || data.phase;
    const sourceLabel = opts.sourceLabel || 'Autosave';
    console.info(
      `[REGOLITH LOAD] Restored ${site.code} (${phaseLabel}, MET ${formatSaveMet(data.metSeconds)}) from ${sourceLabel}`
    );
    GameState.showToast(
      `TELEMETRY RESTORED · ${sourceLabel.toUpperCase()}`,
      `Resumed ${site.code} ${site.name} (${phaseLabel}). Auto-save active every 20s.`,
      'emerald',
      5.0
    );
    if (handlers.resetAutoSaveTimer) handlers.resetAutoSaveTimer();
    if (handlers.onAfterPhaseResume) handlers.onAfterPhaseResume();
    GameState.emit('SAVE_HYDRATED');
    return true;
  }

  /* -----------------------------------------------------------------
     ACTIVE AUTOSAVE SLOT (BACKWARDS-COMPATIBLE API)
     ----------------------------------------------------------------- */
  function save(reason) {
    if (!canSaveCurrentRun()) return false;
    try {
      const payload = serialize();
      const saveReason = reason || 'manual';
      const serializedPayload = JSON.stringify(payload);
      window.localStorage.setItem(STORAGE_KEY, serializedPayload);
      lastSaveStatus = SAVE_STATUS.CURRENT;
      legacySaveDetected = false;
      freshLZ01StartedAfterLegacy = false;
      lastSavedAtMs = performance.now();
      if (handlers.resetAutoSaveTimer) handlers.resetAutoSaveTimer();
      const site = GameState.committedSite || LANDING_ZONES[0];
      const phaseLabel =
        (PHASE_META[payload.phase] && PHASE_META[payload.phase].short) || payload.phase;
      console.info(
        `[REGOLITH SAVE:${saveReason}] Stored ${site.code} (${phaseLabel}, MET ${formatSaveMet(payload.metSeconds)}) -> localStorage["${STORAGE_KEY}"]`
      );
      GameState.emit('SAVE_UPDATED', { action: 'save', reason: saveReason });
      if (handlers.onLocalSave) {
        try {
          handlers.onLocalSave({ reason: saveReason, serializedPayload });
        } catch (err) {
          console.error('[REGOLITH CLOUD] Failed to queue cloud save:', err);
        }
      }
      return true;
    } catch (err) {
      console.warn('[REGOLITH SAVE] Failed to write localStorage:', err);
      return false;
    }
  }

  function load() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const checked = validateSaveData(JSON.parse(raw));
      return checked ? checked.data : null;
    } catch {
      return null;
    }
  }

  function hasSave() {
    return Boolean(load());
  }

  function clear() {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
      GameState.emit('SAVE_UPDATED', { action: 'clear' });
    } catch {
      // Ignore storage errors
    }
  }

  function resume() {
    const data = load();
    if (!data) {
      getActiveSaveStatus();
      return false;
    }
    return hydrate(data, { sourceLabel: 'Autosave', syncAutosave: false });
  }

  /* -----------------------------------------------------------------
     NAMED MULTI-SLOT SAVE MANAGER (CAMPAIGNS & DEV PHASE SNAPSHOTS)
     ----------------------------------------------------------------- */
  function readSlotIndex() {
    try {
      const raw = window.localStorage.getItem(SLOT_INDEX_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeSlotIndex(list) {
    window.localStorage.setItem(SLOT_INDEX_KEY, JSON.stringify(list));
  }

  function sanitizeSlotId(rawId) {
    return String(rawId || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .slice(0, 48);
  }

  function buildSlotMeta(id, label, data) {
    const site = LANDING_ZONES.find((z) => z.id === data.committedSiteId) || LANDING_ZONES[0];
    const phaseLabel = (PHASE_META[data.phase] && PHASE_META[data.phase].short) || data.phase;
    const defaultLabel = `${site.code} · ${phaseLabel} · ${formatSaveMet(data.metSeconds)}`;
    return {
      id,
      label: (label && String(label).trim()) || defaultLabel,
      siteId: site.id,
      siteCode: site.code,
      siteName: site.name,
      difficulty: site.difficulty,
      phase: data.phase,
      phaseLabel,
      metSeconds: Math.max(0, Number(data.metSeconds) || 0),
      metLabel: formatSaveMet(data.metSeconds),
      tier: data.builder ? Number(data.builder.activeTier) || 1 : 0,
      colonists:
        data.builder && data.builder.resources
          ? Number(data.builder.resources.colonists) || 1
          : 1,
      savedAtISO: data.savedAtISO || new Date().toISOString(),
    };
  }

  function listSlots() {
    return readSlotIndex().sort((a, b) =>
      String(b.savedAtISO || '').localeCompare(String(a.savedAtISO || ''))
    );
  }

  function saveToSlot(slotId, label) {
    if (!canSaveCurrentRun()) return null;
    try {
      const payload = serialize();
      const id = sanitizeSlotId(slotId) || `slot_${Date.now()}`;
      const meta = buildSlotMeta(id, label, payload);
      window.localStorage.setItem(`${SLOT_KEY_PREFIX}${id}`, JSON.stringify(payload));
      const index = readSlotIndex().filter((s) => s && s.id !== id);
      index.unshift(meta);
      writeSlotIndex(index);
      GameState.emit('SAVE_UPDATED', { action: 'slot-save', slot: meta });
      console.info(`[REGOLITH SLOT] Saved "${meta.label}" -> slot "${id}"`);
      return meta;
    } catch (err) {
      console.warn('[REGOLITH SLOT] Failed to save slot:', err);
      return null;
    }
  }

  function readSlotData(slotId) {
    try {
      const id = sanitizeSlotId(slotId);
      if (!id) return null;
      const raw = window.localStorage.getItem(`${SLOT_KEY_PREFIX}${id}`);
      if (!raw) return null;
      const checked = validateSaveData(JSON.parse(raw));
      return checked ? checked.data : null;
    } catch {
      return null;
    }
  }

  function getSlotSaveStatus(slotId) {
    try {
      const id = sanitizeSlotId(slotId);
      if (!id) return SAVE_STATUS.MISSING;
      const raw = window.localStorage.getItem(`${SLOT_KEY_PREFIX}${id}`);
      return raw ? getSaveStatus(JSON.parse(raw)) : SAVE_STATUS.MISSING;
    } catch {
      return SAVE_STATUS.INVALID;
    }
  }

  function loadSlot(slotId) {
    const id = sanitizeSlotId(slotId);
    const data = readSlotData(id);
    if (!data) return false;
    const meta = readSlotIndex().find((s) => s && s.id === id);
    return hydrate(data, {
      sourceLabel: (meta && meta.label) || `Slot ${id}`,
      syncAutosave: true,
    });
  }

  function deleteSlot(slotId) {
    try {
      const id = sanitizeSlotId(slotId);
      if (!id) return false;
      window.localStorage.removeItem(`${SLOT_KEY_PREFIX}${id}`);
      const next = readSlotIndex().filter((s) => s && s.id !== id);
      writeSlotIndex(next);
      GameState.emit('SAVE_UPDATED', { action: 'slot-delete', slotId: id });
      return true;
    } catch {
      return false;
    }
  }

  /* -----------------------------------------------------------------
     JSON FILE EXPORT & IMPORT (DEV PHASE ARCHIVES & CROSS-DEVICE SYNC)
     ----------------------------------------------------------------- */
  function exportJSON(slotId) {
    const data = slotId
      ? readSlotData(slotId)
      : canSaveCurrentRun()
        ? serialize()
        : load();
    if (!data) {
      console.warn('[REGOLITH EXPORT] No active mission or slot found to export.');
      return false;
    }

    const site = LANDING_ZONES.find((z) => z.id === data.committedSiteId) || LANDING_ZONES[0];
    const metSlug = formatSaveMet(data.metSeconds).replace(/[:.+]/g, '-');
    const slug = slotId
      ? sanitizeSlotId(slotId)
      : `${site.code}-${data.phase}-${metSlug}`.toLowerCase();
    const filename = `regolith-${slug}.json`;

    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    console.info(`[REGOLITH EXPORT] Downloaded ${filename}`);
    return filename;
  }

  function importJSON(rawText, options) {
    const opts = options || {};
    try {
      const parsed = typeof rawText === 'string' ? JSON.parse(rawText) : rawText;
      const checked = validateSaveData(parsed);
      if (!checked) {
        console.warn(
          lastSaveStatus === SAVE_STATUS.RESET_REQUIRED
            ? '[REGOLITH IMPORT] Older save requires a fresh LZ-01 colony; source was left unchanged.'
            : '[REGOLITH IMPORT] Invalid or incompatible save file.'
        );
        return false;
      }
      if (opts.slotId || opts.saveAsSlot) {
        const id = sanitizeSlotId(opts.slotId) || `import_${Date.now()}`;
        const meta = buildSlotMeta(id, opts.label, checked.data);
        window.localStorage.setItem(`${SLOT_KEY_PREFIX}${id}`, JSON.stringify(checked.data));
        const index = readSlotIndex().filter((s) => s && s.id !== id);
        index.unshift(meta);
        writeSlotIndex(index);
        GameState.emit('SAVE_UPDATED', { action: 'slot-import', slot: meta });
      }
      if (opts.loadNow === false) return true;
      return hydrate(checked.data, {
        sourceLabel: opts.label || 'JSON Import',
        syncAutosave: true,
      });
    } catch (err) {
      lastSaveStatus = SAVE_STATUS.INVALID;
      console.warn('[REGOLITH IMPORT] Failed to parse JSON:', err);
      return false;
    }
  }

  function promptImportJSON(options) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.onchange = () => {
        const file = input.files && input.files[0];
        if (!file) {
          resolve(false);
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const baseName = file.name.replace(/\.json$/i, '');
          const ok = importJSON(String(reader.result || ''), {
            saveAsSlot: true,
            label: baseName,
            ...(options || {}),
          });
          resolve(ok);
        };
        reader.onerror = () => resolve(false);
        reader.readAsText(file);
      };
      input.click();
    });
  }

  const api = {
    STORAGE_KEY,
    handlers,
    canSaveCurrentRun,
    getActiveSaveStatus,
    getSlotSaveStatus,
    getLastSaveStatus: () => lastSaveStatus,
    markFreshLZ01Started,
    hasSave,
    save,
    load,
    clear,
    resume,
    listSlots,
    saveToSlot,
    loadSlot,
    deleteSlot,
    exportJSON,
    importJSON,
    promptImportJSON,
    getLastSavedAt() {
      return lastSavedAtMs;
    },
  };

  if (typeof window !== 'undefined') {
    window.RegolithSave = api;
  }

  return api;
})();