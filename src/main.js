import {
    PHASES,
    PHASE_META,
    PHASE_LABELS,
    LANDING_ZONES,
    PRECURSOR_TEMPLATES,
    DEBRIS_FIELD_TEMPLATE,
    MANIFEST_LIMITS,
    CARGO_CATALOG,
    HUNKER_SITE_PROFILES,
    BUILD_CATALOG,
    WEARABLE_STRUCT_TYPES,
    MILESTONE_DEFS,
    COLONY_SITE_PROFILES,
} from './data/config.js';

import { MissionArchive } from './sim/archive.js';
import { AudioFX } from './audio/audio.js';
import { AudioManager } from './audio/audioManager.js';
import { GameState } from './sim/state.js';
import { ActiveSave } from './sim/save.js';
import { CloudSave } from './sim/cloudSave.js';
import { OrbitRenderer } from './render/globe.js';
import { PrologueEngine } from './phases/prologue.js';
import { HunkerDownEngine } from './phases/hunker.js';
import { BaseBuilderEngine } from './phases/builder.js';
import { ViewportController } from './ui/viewport.js';
import { UIController } from './ui/ui.js';
import { initAudioControls } from './ui/audioControls.js';

(function RegolithFirstStep() {
    'use strict';


    /* ===================================================================
       8. MAIN GAME LOOP (60FPS RAF WITH CLAMPED DELTA & 20S AUTO-SAVE)
       =================================================================== */
    let lastTimestamp = performance.now();
    let uiTickAccumulator = 0;
    let autoSaveAccumulator = 0;

    function resetAutoSaveTimer() {
        autoSaveAccumulator = 0;
    }

    initAudioControls();
    ActiveSave.handlers.onLocalSave = ({ reason, serializedPayload }) => {
        CloudSave.onLocalSave(reason, serializedPayload);
    };
    UIController.initCloudAccount();

    function syncAutomaticMusic() {
        switch (GameState.phase) {
            case 'ORBIT_SELECT':
                AudioManager.setAutoTrack('orbit');
                break;
            case 'PROLOGUE':
                AudioManager.setAutoTrack('prologue');
                break;
            case 'HUNKER_DOWN':
                AudioManager.setAutoTrack('storm');
                break;
            case 'BASE_BUILDER':
                AudioManager.setAutoTrack(
                    GameState.builder.solarFlare?.state === 'ACTIVE' ? 'storm' : 'base'
                );
                break;
            case 'MANIFEST':
                AudioManager.setAutoTrack(null);
                break;
        }
    }

    GameState.subscribe((eventType) => {
        if (eventType === 'PHASE_CHANGED' || eventType === 'BUILDER_UPDATED') {
            syncAutomaticMusic();
        }
    });
    syncAutomaticMusic();

    window.addEventListener('beforeunload', () => {
        ActiveSave.save('unload');
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            ActiveSave.save('visibility');
        }
    });

    function gameLoop(now) {
        const dt = Math.min((now - lastTimestamp) / 1000, 0.05);
        lastTimestamp = now;

        const missionHalted =
            GameState.phase === 'MANIFEST' ||
            (GameState.phase === 'BASE_BUILDER' &&
                (GameState.builder.paused || GameState.builder.lifeSupport.colonyLost)) ||
            (GameState.phase === 'HUNKER_DOWN' && GameState.hunker.status === 'FAILED');

        if (GameState.phase === 'ORBIT_SELECT') {
            GameState.metSeconds = 0;
        } else if (!missionHalted) {
            GameState.metSeconds += dt;
        }
        ViewportController.update(dt);
        ViewportController.render(now / 1000);

        if (ActiveSave.canSaveCurrentRun()) {
            autoSaveAccumulator += dt;
            if (autoSaveAccumulator >= 20) {
                autoSaveAccumulator = 0;
                ActiveSave.save('autosave');
            }
        } else {
            autoSaveAccumulator = 0;
        }

        uiTickAccumulator += dt;
        if (uiTickAccumulator >= 0.1) {
            uiTickAccumulator = 0;
            UIController.updateLiveReadouts(now / 1000);
        }

        requestAnimationFrame(gameLoop);
    }

    window.RegolithApp = {
        PHASES,
        LANDING_ZONES,
        GameState,
        ActiveSave,
    };

    GameState.handlers.resetPrologue = (site) => PrologueEngine.resetForSite(site);
    GameState.handlers.resetHunker = (site) => HunkerDownEngine.resetForSite(site);
    GameState.handlers.initBuilder = (...args) => BaseBuilderEngine.initColony(...args);
    GameState.handlers.savePhase = (reason) => ActiveSave.save(reason);

    ActiveSave.handlers.resetAutoSaveTimer = () => {
        if (typeof resetAutoSaveTimer === 'function') resetAutoSaveTimer();
    };
    ActiveSave.handlers.onBeforePhaseResume = (builderInitialized) => {
        PrologueEngine.invalidateTerrain();
        if (builderInitialized) BaseBuilderEngine.onStateRestored();
    };
    ActiveSave.handlers.onAfterPhaseResume = () => {
        if (ViewportController && typeof ViewportController.scheduleResizeAndRedraw === 'function') {
            ViewportController.scheduleResizeAndRedraw();
        }
    };

    requestAnimationFrame(gameLoop);
})();