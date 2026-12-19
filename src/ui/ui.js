import {
    PHASES,
    PHASE_META,
    LANDING_ZONES,
    CARGO_CATALOG,
    BUILD_CATALOG,
    MILESTONE_DEFS,
    MANIFEST_LIMITS,
    MTV_CONFIG,
} from '../data/config.js';

import {
    recordMissionFailure,
    shouldOfferAssist,
    setAssistEnabled,
} from '../sim/hints.js';

import { AudioFX } from '../audio/audio.js';
import { MissionArchive } from '../sim/archive.js';
import { GameState } from '../sim/state.js';
import { ActiveSave } from '../sim/save.js';
import { getHopperCap, getHaulableHopperTotal } from '../sim/haulage.js';
import {
    ensureStudioProfile,
    signInWithGoogle,
    signOutCurrentUser,
    watchAuthState,
} from '../sim/identity.js';
import { CloudSave } from '../sim/cloudSave.js';
import { OrbitRenderer } from '../render/globe.js';
import { PrologueEngine } from '../phases/prologue.js';
import { HunkerDownEngine } from '../phases/hunker.js';
import { BaseBuilderEngine } from '../phases/builder.js';
import { ViewportController } from './viewport.js';


/* ===================================================================
7. MISSION CONTROL UI CONTROLLER (HUD, INSPECTOR, EVA, MANIFEST)
=================================================================== */
export const UIController = (function createUIController() {
    const elPhaseLabel = document.getElementById('hud-phase-label');
    const elPhasePipeline = document.getElementById('hud-phase-pipeline');
    const elMet = document.getElementById('hud-met');
    const elPowerMetric = document.getElementById('hud-power-metric');
    const elPowerLabel = document.getElementById('hud-power-label');
    const elPowerVal = document.getElementById('hud-power-val');
    const elPowerUnit = document.getElementById('hud-power-unit');
    const elPowerBar = document.getElementById('hud-power-bar');
    const elO2Metric = document.getElementById('hud-o2-metric');
    const elO2Label = document.getElementById('hud-o2-label');
    const elO2Val = document.getElementById('hud-o2-val');
    const elO2Unit = document.getElementById('hud-o2-unit');
    const elO2Bar = document.getElementById('hud-o2-bar');
    const elFoodMetric = document.getElementById('hud-food-metric');
    const elFoodLabel = document.getElementById('hud-food-label');
    const elFoodVal = document.getElementById('hud-food-val');
    const elFoodUnit = document.getElementById('hud-food-unit');
    const elFoodBar = document.getElementById('hud-food-bar');
    const elAudioBtn = document.getElementById('btn-audio-toggle');
    const elCloudAccountStatus = document.getElementById('cloud-account-status');
    const elBtnGoogleSignIn = document.getElementById('btn-google-sign-in');
    const elBtnGoogleSignOut = document.getElementById('btn-google-sign-out');
    const elCloudConflictOverlay = document.getElementById('cloud-conflict-overlay');
    const elCloudConflictDetails = document.getElementById('cloud-conflict-details');
    const elBtnCloudKeepLocal = document.getElementById('btn-cloud-keep-local');
    const elBtnCloudRestore = document.getElementById('btn-cloud-restore');
    const elBtnCloudCancel = document.getElementById('btn-cloud-cancel');
    const elBtnHudSave = document.getElementById('btn-hud-save');
    const elBtnHudLoad = document.getElementById('btn-hud-load');
    const elBtnHudAbort = document.getElementById('btn-hud-abort');

    // Phase 1 DOM
    const elOrbitUi = document.getElementById('orbit-ui');
    const elOrbitResumeBanner = document.getElementById('orbit-resume-banner');
    const elResumePhaseTag = document.getElementById('resume-phase-tag');
    const elResumeSiteTitle = document.getElementById('resume-site-title');
    const elResumeMetVal = document.getElementById('resume-met-val');
    const elResumeExtraVal = document.getElementById('resume-extra-val');
    const elBtnResumeColony = document.getElementById('btn-resume-colony');
    const elCursorCoords = document.getElementById('cursor-coords');
    const elBtnAutoRotate = document.getElementById('btn-autorotate');
    const elBtnGrid = document.getElementById('btn-grid');
    const elBtnResetView = document.getElementById('btn-reset-view');
    const elBtnOrbitArchive = document.getElementById('btn-orbit-archive');
    const elSiteList = document.getElementById('site-list');
    const elInspectorBody = document.getElementById('inspector-body');
    const elCommitBtn = document.getElementById('btn-commit-landing');
    const elCommitFoot = document.getElementById('commit-footnote');

    // Phase 2 (PROLOGUE) DOM
    const elPrologueUi = document.getElementById('prologue-ui');
    const elEvaCount = document.getElementById('eva-progress-count');
    const elEvaList = document.getElementById('eva-objective-list');
    const elEvaUmbilical = document.getElementById('eva-umbilical-status');
    const elEvaSiteName = document.getElementById('eva-site-name');
    const elEvaSiteDiff = document.getElementById('eva-site-diff');
    const elEvaBottomStack = document.getElementById('eva-bottom-stack');
    const elContactWrap = document.getElementById('contact-earth-wrap');
    const elBtnContactEarth = document.getElementById('btn-contact-earth');
    const elToast = document.getElementById('mission-toast');
    const elToastSource = document.getElementById('toast-source');
    const elToastTime = document.getElementById('toast-time');
    const elToastMsg = document.getElementById('toast-message');

    // Phase 3A (MANIFEST) DOM
    const elManifestUi = document.getElementById('manifest-ui');
    const elManifestKicker = document.getElementById('manifest-kicker');
    const elManifestHeading = document.getElementById('manifest-site-heading');
    const elManifestBrief = document.getElementById('manifest-brief');
    const elManifestDiff = document.getElementById('manifest-difficulty-tag');
    const elMassCard = document.getElementById('mass-capacity-card');
    const elMassVal = document.getElementById('manifest-mass-val');
    const elMassBar = document.getElementById('manifest-mass-bar');
    const elMassNote = document.getElementById('manifest-mass-note');
    const elVolCard = document.getElementById('vol-capacity-card');
    const elVolVal = document.getElementById('manifest-vol-val');
    const elVolBar = document.getElementById('manifest-vol-bar');
    const elVolNote = document.getElementById('manifest-vol-note');
    const elCargoList = document.getElementById('manifest-cargo-list');
    const elBtnPrecisionStd = document.getElementById('btn-precision-standard');
    const elPrecisionPadBadge = document.getElementById('precision-pad-badge');
    const elPrecisionStdDesc = document.getElementById('precision-std-desc');
    const elBtnPrecisionExact = document.getElementById('btn-precision-exact');
    const elPrecisionNote = document.getElementById('precision-status-note');
    const elManifestAdvisory = document.getElementById('manifest-advisory-text');
    const elManifestFdAdvisory = document.getElementById('manifest-fd-advisory');
    const elBtnManifestClear = document.getElementById('btn-manifest-clear');
    const elBtnReplayPrologue = document.getElementById('btn-replay-prologue');
    const elBtnLockLaunch = document.getElementById('btn-lock-launch');

    // Phase 3B (HUNKER_DOWN) DOM
    const elHunkerUi = document.getElementById('hunker-ui');
    const elHunkerCountdown = document.getElementById('hunker-countdown');
    const elSpeedBtns = document.querySelectorAll('.speed-btn');
    const elHunkerAirlockAlert = document.getElementById('hunker-airlock-alert');
    const elHunkerAirlockSuit = document.getElementById('hunker-airlock-suit');
    const elHunkerSiteInfo = document.getElementById('hunker-site-info');
    const elHunkerManifestSummary = document.getElementById('hunker-manifest-summary');
    const elBtnHunkerTaskDust = document.getElementById('btn-hunker-task-dust');
    const elHunkerDustStat = document.getElementById('hunker-dust-stat');
    const elBtnHunkerTaskBeacon = document.getElementById('btn-hunker-task-beacon');
    const elHunkerBeaconStat = document.getElementById('hunker-beacon-stat');
    const elHunkerStatusTag = document.getElementById('hunker-status-tag');
    const elHunkerPwrVal = document.getElementById('hunker-pwr-val');
    const elHunkerPwrBar = document.getElementById('hunker-pwr-bar');
    const elHunkerO2Val = document.getElementById('hunker-o2-val');
    const elHunkerO2Bar = document.getElementById('hunker-o2-bar');
    const elHunkerTempVal = document.getElementById('hunker-temp-val');
    const elHunkerTempBar = document.getElementById('hunker-temp-bar');
    const elBtnToggleHeater = document.getElementById('btn-toggle-heater');
    const elBtnToggleComms = document.getElementById('btn-toggle-comms');
    const elBtnToggleScrubber = document.getElementById('btn-toggle-scrubber');
    const elHeaterEffect = document.getElementById('switch-heater-effect');
    const elCommsEffect = document.getElementById('switch-comms-effect');
    const elScrubberEffect = document.getElementById('switch-scrubber-effect');
    const elHunkerEnvBox = document.getElementById('hunker-env-box');

    // Mission Failed & Archive Modal DOM
    const elFailedUi = document.getElementById('mission-failed-ui');
    const elFailedHeadline = document.getElementById('failed-headline');
    const elFailedReason = document.getElementById('failed-reason');
    const elFailedStats = document.getElementById('failed-stats');
    const elFailedDebrief = document.getElementById('failed-debrief');
    const elBtnFailedArchive = document.getElementById('btn-failed-archive');
    const elBtnFailedManifest = document.getElementById('btn-failed-manifest');
    const elBtnFailedRetry = document.getElementById('btn-failed-retry');
    const elColonyFailedUi = document.getElementById('colony-failed-ui');
    const elColonyFailedKicker = document.getElementById('colony-failed-kicker');
    const elColonyFailedHeadline = document.getElementById('colony-failed-headline');
    const elColonyFailedLead = document.getElementById('colony-failed-lead');
    const elColonyFailedStats = document.getElementById('colony-failed-stats');
    const elColonyFailedDebrief = document.getElementById('colony-failed-debrief');
    const elBtnColonyArchive = document.getElementById('btn-colony-archive');
    const elBtnColonyRetryOrbit = document.getElementById('btn-colony-retry-orbit');
    const elArchiveUi = document.getElementById('archive-ui');
    const elArchiveCountTag = document.getElementById('archive-count-tag');
    const elArchiveAwardsCount = document.getElementById('archive-awards-count');
    const elArchiveAwardsList = document.getElementById('archive-awards-list');
    const elArchiveTbody = document.getElementById('archive-tbody');
    const elArchiveEmpty = document.getElementById('archive-empty');
    const elBtnArchiveClear = document.getElementById('btn-archive-clear');
    const elBtnArchiveClose = document.getElementById('btn-archive-close');
    const elMilestonesUi = document.getElementById('milestones-ui');
    const elMilestonesProgressTag = document.getElementById('milestones-progress-tag');
    const elMilestonesList = document.getElementById('milestones-list');
    const elBtnMilestonesClose = document.getElementById('btn-milestones-close');
    const elFeedbackUi = document.getElementById('feedback-ui');
    const elFeedbackCatBtns = Array.from(document.querySelectorAll('.feedback-cat-btn'));
    const elFeedbackNote = document.getElementById('feedback-note');
    const elFeedbackTelemetry = document.getElementById('feedback-telemetry');
    const elBtnFeedbackCopy = document.getElementById('btn-feedback-copy');
    const elBtnFeedbackEmail = document.getElementById('btn-feedback-email');
    const elBtnFeedbackClose = document.getElementById('btn-feedback-close');
    const elBtnBuilderFeedback = document.getElementById('btn-builder-feedback');
    const elBtnColonyFeedback = document.getElementById('btn-colony-feedback');
    const elAbortUi = document.getElementById('abort-confirm-ui');
    const elAbortLead = document.getElementById('abort-confirm-lead');
    const elBtnAbortCancel = document.getElementById('btn-abort-cancel');
    const elBtnAbortConfirm = document.getElementById('btn-abort-confirm');
    const elLoadUi = document.getElementById('load-confirm-ui');
    const elLoadLead = document.getElementById('load-confirm-lead');
    const elLoadMeta = document.getElementById('load-confirm-meta');
    const elBtnLoadCancel = document.getElementById('btn-load-cancel');
    const elBtnLoadConfirm = document.getElementById('btn-load-confirm');

    // Phase 4 (BASE_BUILDER) DOM
    const elBuilderUi = document.getElementById('base-builder-ui');
    const elBuilderAlertStack = document.getElementById('builder-alert-stack');
    const elHudBar = document.querySelector('.hud-bar');
    const elPauseBanner = document.getElementById('builder-pause-banner');
    const elBtnPauseBannerResume = document.getElementById('btn-pause-banner-resume');
    const elFlareBanner = document.getElementById('builder-flare-banner');
    const elFlareBannerTitle = document.getElementById('flare-banner-title');
    const elFlareBannerSub = document.getElementById('flare-banner-sub');
    const elBtnFlareRecall = document.getElementById('btn-flare-recall');
    const elBtnFlareSafemode = document.getElementById('btn-flare-safemode');
    const elHypoxiaBanner = document.getElementById('builder-hypoxia-banner');
    const elHypoxiaSub = document.getElementById('hypoxia-sub');
    const elHypoxiaTimer = document.getElementById('hypoxia-timer');
    const elStarvationBanner = document.getElementById('builder-starvation-banner');
    const elStarvationSub = document.getElementById('starvation-sub');
    const elStarvationTimer = document.getElementById('starvation-timer');
    const elBuilderHeading = document.getElementById('builder-site-heading');
    const elBuilderDiff = document.getElementById('builder-difficulty-tag');
    const elColonyCrewVal = document.getElementById('colony-crew-val');
    const elColonyCrewSub = document.getElementById('colony-crew-sub');
    const elColonyStaffRow = document.getElementById('colony-staff-row');
    const elColonyStaffVal = document.getElementById('colony-staff-val');
    const elColonyRegolithVal = document.getElementById('colony-regolith-val');
    const elColonyRegolithSub = document.getElementById('colony-regolith-sub');
    const elColonyIceVal = document.getElementById('colony-ice-val');
    const elColonyIceSub = document.getElementById('colony-ice-sub');
    const elColonyPwrNet = document.getElementById('colony-pwr-net');
    const elColonyPwrBat = document.getElementById('colony-pwr-bat');
    const elColonyO2Kpi = document.getElementById('colony-o2-kpi');
    const elColonyO2Val = document.getElementById('colony-o2-val');
    const elColonyO2Sub = document.getElementById('colony-o2-sub');
    const tempKpiEl = document.getElementById('colony-temp-kpi');
    const tempValEl = document.getElementById('colony-temp-val');
    const tempSubEl = document.getElementById('colony-temp-sub');
    const elColonyFoodKpi = document.getElementById('colony-food-kpi');
    const elColonyFoodVal = document.getElementById('colony-food-val');
    const elColonyFoodSub = document.getElementById('colony-food-sub');
    const elColonyPropKpi = document.getElementById('colony-prop-kpi');
    const elColonyPropVal = document.getElementById('colony-prop-val');
    const elColonyPropSub = document.getElementById('colony-prop-sub');
    const elBtnCraftCargo = document.getElementById('btn-craft-cargo');
    const elBtnUpgradeFleet = document.getElementById('btn-upgrade-fleet');
    const elHudSolarChip = document.getElementById('hud-solar-chip');
    const elHudBuilderSpeedWrap = document.getElementById('hud-builder-speed-wrap');
    const elBtnHudMenu = document.getElementById('btn-hud-menu');
    const elBtnHudFullscreen = document.getElementById('btn-hud-fullscreen');
    const elHudMenuDropdown = document.getElementById('hud-menu-dropdown');
    const elBuildModalBackdrop = document.getElementById('build-modal-backdrop');
    const elBtnBuilderComms = document.getElementById('btn-builder-comms');
    const elCommsBtnText = document.getElementById('comms-btn-text');
    const elCommsNewBadge = document.getElementById('comms-new-badge');
    const elCommsModalBackdrop = document.getElementById('comms-modal-backdrop');
    const elCommsMemoList = document.getElementById('comms-memo-list');
    const elCommsMemoReader = document.getElementById('comms-memo-reader');
    const elBtnCommsClose = document.getElementById('btn-comms-modal-close');
    const elBtnCommsAck = document.getElementById('btn-comms-ack');

    let activeCommsMemoId = null;
    let pausedByMilestonesModal = false;
    let lastCommsRenderSig = '';
    let commsSaveHydrationComplete = true;

    const SECTOR_PROSE_NAMES = {
        'LZ-01': 'South Pole',
        'LZ-02': 'Mid-Latitude Mare',
        'LZ-03': 'Far Side',
    };

    function formatMemoCopy(text) {
        const zone = LANDING_ZONES.find((z) => z.id === GameState.selectedSiteId);
        const sectorName = zone
            ? (SECTOR_PROSE_NAMES[zone.code] || zone.name)
            : 'Lunar';
        return String(text).replaceAll('{{SECTOR}}', sectorName);
    }

    function renderCommsModal() {
        if (!elCommsMemoList || !elCommsMemoReader) return;
        const comms = BaseBuilderEngine.getCommsState();
        const unlocked = comms.unlocked || [];
        if (unlocked.length === 0) return;

        if (!activeCommsMemoId || !unlocked.some((m) => m.id === activeCommsMemoId)) {
            activeCommsMemoId = unlocked[unlocked.length - 1].id;
        }
        const readList = comms.readIds || [];
        const current = unlocked.find((m) => m.id === activeCommsMemoId) || unlocked[unlocked.length - 1];

        const renderSig = `${GameState.selectedSiteId || ''}|${current.id}|${unlocked.map((m) => m.id).join(',')}|${readList.join(',')}`;
        if (renderSig === lastCommsRenderSig) return;
        lastCommsRenderSig = renderSig;

        const readSet = new Set(readList);

        elCommsMemoList.innerHTML = unlocked
            .slice()
            .reverse()
            .map((m) => {
                const isActive = m.id === current.id;
                const isUnread = !readSet.has(m.id);
                return `
                  <button class="comms-memo-tab ${isActive ? 'is-active' : ''}" type="button" data-memo-id="${m.id}">
                    <div class="comms-memo-tab-top">
                      <span>${m.code}</span>
                      ${isUnread ? '<span class="comms-unread-dot" aria-label="Unread"></span>' : ''}
                    </div>
                    <span class="comms-memo-tab-sub">${formatMemoCopy(m.subject)}</span>
                  </button>
                `;
            })
            .join('');

        const paragraphsHtml = (current.body || []).map((p) => `<p>${formatMemoCopy(p)}</p>`).join('');
        elCommsMemoReader.innerHTML = `
          <div class="comms-meta-grid">
            <div class="comms-meta-item"><span>FROM</span><strong>${current.from}</strong></div>
            <div class="comms-meta-item"><span>TO</span><strong>${current.to}</strong></div>
            <div class="comms-meta-item"><span>CHANNEL</span><strong>${current.channel}</strong></div>
            <div class="comms-meta-item is-class"><span>CLASSIFICATION</span><strong>${current.classification}</strong></div>
          </div>
          <h3 class="comms-subject">${formatMemoCopy(current.subject)}</h3>
          <div class="comms-body-text">${paragraphsHtml}</div>
          <div class="comms-telemetry-foot">${current.telemetryFootnote}</div>
        `;
    }


    let pausedByCommsModal = false; // keep this once near pausedByMilestonesModal (skip if already declared)

    function syncModalPauseBadges() {
        const showPaused =
            GameState.phase === 'MANIFEST' ||
            (GameState.phase === 'BASE_BUILDER' && GameState.builder.paused);

        document.querySelectorAll('[data-sim-paused-badge]').forEach((el) => {
            el.classList.toggle('is-hidden', !showPaused);
        });
    }

    function openCommsModal(targetMemoId = null) {
        if (!elCommsModalBackdrop) return;

        const comms = BaseBuilderEngine.getCommsState();
        if (!comms.unlocked || comms.unlocked.length === 0) return;

        if (targetMemoId) {
            activeCommsMemoId = targetMemoId;
        } else {
            const readSet = new Set(comms.readIds || []);
            const firstUnread = comms.unlocked.find((m) => !readSet.has(m.id));
            activeCommsMemoId = firstUnread
                ? firstUnread.id
                : comms.unlocked[comms.unlocked.length - 1].id;
        }

        elCommsModalBackdrop.classList.remove('is-hidden');
        elCommsModalBackdrop.setAttribute('aria-hidden', 'false');
        if (GameState.phase === 'BASE_BUILDER' && !GameState.builder.lifeSupport.colonyLost) {
            if (!GameState.builder.paused) {
                pausedByCommsModal = true;
                BaseBuilderEngine.togglePause(true);
            }
        }
        syncModalPauseBadges();
        BaseBuilderEngine.markMemoRead(activeCommsMemoId);
        renderCommsModal();
        AudioFX.playSelect();
    }


    function closeCommsModal() {
        if (!elCommsModalBackdrop || elCommsModalBackdrop.classList.contains('is-hidden')) return;
        elCommsModalBackdrop.classList.add('is-hidden');
        elCommsModalBackdrop.setAttribute('aria-hidden', 'true');
        lastCommsRenderSig = '';
        if (pausedByCommsModal) {
            pausedByCommsModal = false;
            if (GameState.builder.paused && !GameState.builder.lifeSupport.colonyLost) {
                BaseBuilderEngine.togglePause(false);
            }
        }
        try {
            AudioFX.playStepTap();
        } catch (_) { }
    }

    function syncCommsHud() {
        if (!elBtnBuilderComms) return;
        const comms = BaseBuilderEngine.getCommsState();
        if (elCommsBtnText) {
            elCommsBtnText.textContent = `COMMS ${comms.unlocked.length}/6`;
        }
        const hasUnread = comms.unreadCount > 0;
        if (elCommsNewBadge) {
            elCommsNewBadge.classList.toggle('is-hidden', !hasUnread);
        }
        elBtnBuilderComms.classList.toggle('has-new', hasUnread);
        if (!commsSaveHydrationComplete) return;

        // Auto-open incoming dispatch when no other modal is blocking the screen
        const commsOpen = elCommsModalBackdrop && !elCommsModalBackdrop.classList.contains('is-hidden');
        const buildOpen = elBuildModalBackdrop && !elBuildModalBackdrop.classList.contains('is-hidden');
        const msOpen = elMilestonesUi && !elMilestonesUi.classList.contains('is-hidden');
        if (!commsOpen && !buildOpen && !msOpen && !GameState.builder.lifeSupport.colonyLost) {
            const pendingId = BaseBuilderEngine.consumePendingMemo();
            if (pendingId) {
                openCommsModal(pendingId);
            }
        } else if (commsOpen) {
            syncModalPauseBadges();
            renderCommsModal();
        }
    }

    if (elBtnBuilderComms) {
        elBtnBuilderComms.addEventListener('click', () => openCommsModal(null));
    }
    let lastCommsDismissTs = 0;
    function handleCommsDismiss(e) {
        if (e) {
            e.preventDefault();
            e.stopPropagation();
        }
        const now = performance.now();
        if (now - lastCommsDismissTs < 250) return;
        lastCommsDismissTs = now;
        closeCommsModal();
    }

    if (elBtnCommsClose) {
        elBtnCommsClose.addEventListener('touchend', handleCommsDismiss, { passive: false });
        elBtnCommsClose.addEventListener('click', handleCommsDismiss);
    }
    if (elBtnCommsAck) {
        elBtnCommsAck.addEventListener('touchend', handleCommsDismiss, { passive: false });
        elBtnCommsAck.addEventListener('click', handleCommsDismiss);
    }
    if (elCommsModalBackdrop) {
        // Stop map pan/zoom handlers from stealing touches inside the modal
        ['pointerdown', 'touchstart'].forEach((evt) => {
            elCommsModalBackdrop.addEventListener(
                evt,
                (e) => {
                    e.stopPropagation();
                },
                { passive: true }
            );
        });
        elCommsModalBackdrop.addEventListener('click', (e) => {
            if (e.target === elCommsModalBackdrop) handleCommsDismiss(e);
        });
    }

    if (elCommsMemoList) {
        elCommsMemoList.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-memo-id]');
            if (!btn) return;
            activeCommsMemoId = btn.dataset.memoId;
            BaseBuilderEngine.markMemoRead(activeCommsMemoId);
            renderCommsModal();
            AudioFX.playStepTap();
        });
    }
    window.addEventListener('keydown', (e) => {
        if (
            e.key === 'Escape' &&
            elCommsModalBackdrop &&
            !elCommsModalBackdrop.classList.contains('is-hidden')
        ) {
            closeCommsModal();
        }
    });
    const elBtnBuildModalClose = document.getElementById('btn-build-modal-close');
    const elBtnBuildModalCloseFooter = document.getElementById('btn-build-modal-close-footer');
    const elBuildTabBtns = Array.from(document.querySelectorAll('.build-tab-btn'));
    const elBuildTabStructures = document.getElementById('build-tab-structures');
    const elBuildTabUpgrades = document.getElementById('build-tab-upgrades');
    const elBuildUpgradeDot = document.getElementById('build-upgrade-dot');
    const elTabUpgradesBadge = document.getElementById('tab-upgrades-badge');
    const elColonySolarPhase = document.getElementById('colony-solar-phase');
    const elColonySolarDay = document.getElementById('colony-solar-day');
    const elColonySolarBar = document.getElementById('colony-solar-bar');
    const elColonyWeatherBox = document.getElementById('colony-weather-box');
    const elColonyWeatherVal = document.getElementById('colony-weather-val');
    const elBtnHudSafemode = document.getElementById('btn-hud-safemode');
    const elHudSafemodeState = document.getElementById('hud-safemode-state');
    const elNightModeControl = document.getElementById('night-mode-control');
    const elBtnHudNightmode = document.getElementById('btn-hud-nightmode');
    const elHudNightmodeState = document.getElementById('hud-nightmode-state');
    const elColonyNightSub = document.getElementById('colony-night-sub');
    const elColonyShieldSub = document.getElementById('colony-shield-sub');
    const elInvCoreKits = document.getElementById('inv-core-kits');
    const elInvBotParts = document.getElementById('inv-botparts');
    const elInvLifeSupKits = document.getElementById('inv-lifesup-kits');
    const elInvO2Tanks = document.getElementById('inv-o2tanks');
    const elResupplyBadge = document.getElementById('resupply-badge');
    const elResupplyClock = document.getElementById('resupply-clock');
    const elResupplyDeliveryCount = document.getElementById('resupply-delivery-count');
    const elResupplyBar = document.getElementById('resupply-bar');
    const elResupplySub = document.getElementById('resupply-sub');
    const elBtnCharterResupply = document.getElementById('btn-charter-resupply');
    const elBtnRetrievePod = document.getElementById('btn-retrieve-pod');
    const elBtnBuilderPause = document.getElementById('btn-builder-pause');
    const elBtnBuilderLighting = document.getElementById('btn-builder-lighting');
    const elBuilderSpeedBtns = document.querySelectorAll('.builder-speed-btn[data-bspeed]');
    const elBtnBuilderMilestones = document.getElementById('btn-builder-milestones');
    const elMilestonesBtnText = document.getElementById('milestones-btn-text');
    const elMilestonesNewBadge = document.getElementById('milestones-new-badge');
    const elBtnBuilderArchive = document.getElementById('btn-builder-archive');
    const elStructInspectCard = document.getElementById('struct-inspect-card');
    const elStructInspectTitle = document.getElementById('struct-inspect-title');
    const elStructInspectCoord = document.getElementById('struct-inspect-coord');
    const elBtnStructInspectClose = document.getElementById('btn-struct-inspect-close');
    const elStructStaffBadge = document.getElementById('struct-staff-badge');
    const elStructCondRow = document.getElementById('struct-cond-row');
    const elStructCondLabel = document.getElementById('struct-cond-label');
    const elStructCondVal = document.getElementById('struct-cond-val');
    const elStructCondBar = document.getElementById('struct-cond-bar');
    const elStructInspectDesc = document.getElementById('struct-inspect-desc');
    const elRoverShelterInspector = document.getElementById('rover-shelter-inspector');
    const elStructInspectActions = document.getElementById('struct-inspect-actions');
    const elBtnStructRepair = document.getElementById('btn-struct-repair');
    const elBtnStructExpand = document.getElementById('btn-struct-expand');
    const elBtnTilePrep = document.getElementById('btn-tile-prep');
    const elStructMtvPanel = document.getElementById('struct-mtv-panel');
    const elMtvStatusRoad = document.getElementById('mtv-status-road');
    const elMtvStatusStage = document.getElementById('mtv-status-stage');
    const elMtvStatusFuel = document.getElementById('mtv-status-fuel');
    const elMtvFuelBar = document.getElementById('mtv-fuel-bar');
    const elMtvStatusWeather = document.getElementById('mtv-status-weather');
    const elBtnMtvStage = document.getElementById('btn-mtv-stage');
    const elBtnMtvFuel = document.getElementById('btn-mtv-fuel');
    const elBtnMtvLaunch = document.getElementById('btn-mtv-launch');
    const elMarsVictoryUi = document.getElementById('mars-victory-ui');
    const elMarsVictoryStats = document.getElementById('mars-victory-stats');
    const elBtnVictoryArchive = document.getElementById('btn-victory-archive');
    const elBtnVictoryContinue = document.getElementById('btn-victory-continue');
    const elBuildBarShell = document.getElementById('build-bar-shell');
    const elBuildBarFrame = document.getElementById('build-bar-frame');
    const elBtnBuildMenuToggle = document.getElementById('btn-build-menu-toggle');
    const elBuildToggleLabel = document.getElementById('build-toggle-label');
    const elBuildToggleGlyph = document.getElementById('build-toggle-glyph');
    const elBuildModeBanner = document.getElementById('build-mode-banner');
    const elBuildModeText = document.getElementById('build-mode-text');
    const elBuildBar = document.getElementById('build-bar');
    const elBtnBuildScrollLeft = document.getElementById('btn-build-scroll-left');
    const elBtnBuildScrollRight = document.getElementById('btn-build-scroll-right');
    const elBuildCards = document.querySelectorAll('.build-card');
    const elSurveyPillGroup = document.getElementById('survey-pill-group');
    const elBtnSurveyPill = document.getElementById('btn-survey-pill');
    const elSurveyPillText = document.getElementById('survey-pill-text');
    const elBtnSurveyPopoverToggle = document.getElementById('btn-survey-popover-toggle');
    const elSurveyBotPopover = document.getElementById('survey-bot-popover');
    const elBtnSurveyPopoverClose = document.getElementById('btn-survey-popover-close');
    const elSurveyPopoverStatus = document.getElementById('survey-popover-status');
    const elBtnSurveyPopoverDispatch = document.getElementById('btn-survey-popover-dispatch');
    const elBtnSurveyPopoverRecall = document.getElementById('btn-survey-popover-recall');
    const elSurveyBtnSub = document.getElementById('survey-btn-sub');
    const elRoverFleetControls = document.getElementById('rover-fleet-controls');
    const elSurveyBtnBarTrack = document.getElementById('survey-btn-bar-track');
    const elSurveyBtnBar = document.getElementById('survey-btn-bar');
    const elBtnBuildDemolish = document.getElementById('btn-build-demolish');
    const elBtnDockInspect = document.getElementById('btn-dock-inspect');
    const elBtnBuildCancel = document.getElementById('btn-build-cancel');
    const elColonySectorLabel = document.getElementById('colony-sector-label');
    const elColonyExploredVal = document.getElementById('colony-explored-val');
    const elColonySurveyStatus = document.getElementById('colony-survey-status');
    const elColonyCargoRow = document.getElementById('colony-cargo-row');
    const elColonyCargoStatus = document.getElementById('colony-cargo-status');
    const elBtnMapZoomIn = document.getElementById('btn-map-zoom-in');
    const elBtnMapZoomOut = document.getElementById('btn-map-zoom-out');
    const elBtnMapCenter = document.getElementById('btn-map-center');
    const elBtnMapFit = document.getElementById('btn-map-fit');
    const elMapZoomReadout = document.getElementById('map-zoom-readout');
    const elHypothermiaBanner = document.getElementById('builder-hypothermia-banner');
    const elHypothermiaSub = document.getElementById('hypothermia-sub');
    const elHypothermiaTimer = document.getElementById('hypothermia-timer');

    // Mobile Top HUD Sim Controls & Collapsible Panels / Corner Pills
    const elHudMobileSim = document.getElementById('hud-mobile-sim');
    const elBtnHudMobilePause = document.getElementById('btn-hud-mobile-pause');
    const elBtnHudMobileSpeed = document.getElementById('btn-hud-mobile-speed');
    const elEvaPanel = document.getElementById('eva-hud-panel');
    const elPillEva = document.getElementById('pill-eva-panel');
    const elPillEvaText = document.getElementById('pill-eva-text');
    const elBtnMinEva = document.getElementById('btn-min-eva');
    const elHunkerLeftPanel = document.getElementById('hunker-left-panel');
    const elPillHunkerLeft = document.getElementById('pill-hunker-left');
    const elPillHunkerLeftText = document.getElementById('pill-hunker-left-text');
    const elBtnMinHunkerLeft = document.getElementById('btn-min-hunker-left');
    const elLanderConsole = document.getElementById('lander-console');
    const elPillHunkerConsole = document.getElementById('pill-hunker-console');
    const elPillHunkerConsoleText = document.getElementById('pill-hunker-console-text');
    const elBtnMinHunkerConsole = document.getElementById('btn-min-hunker-console');
    const elColonyPanel = document.getElementById('colony-panel');
    const elPillColony = document.getElementById('pill-colony-panel');
    const elPillColonyText = document.getElementById('pill-colony-text');
    const elBtnMinColony = document.getElementById('btn-min-colony');
    const elColonyInvSection = document.getElementById('colony-inv-section');
    const elBtnToggleKits = document.getElementById('btn-toggle-kits');
    const elKitsToggleGlyph = document.getElementById('kits-toggle-glyph');
    const elResupplyPanel = document.getElementById('resupply-panel');
    const elPillResupply = document.getElementById('pill-resupply-panel');
    const elPillResupplyText = document.getElementById('pill-resupply-text');
    const elBtnMinResupply = document.getElementById('btn-min-resupply');

    function isCompactViewport() {
        return window.innerWidth < 768;
    }

    let lastWasCompact = isCompactViewport();
    let isBuildMenuOpen = false;
    let isSurveyPopoverOpen = false;
    let lastBuildBannerVisible = false;
    let pausedByBuildFlow = false;
    let activeBuildTab = 'structures';
    let isHudMenuOpen = false;

    function setHudMenuOpen(open) {
        isHudMenuOpen = Boolean(open);
        if (elHudMenuDropdown) elHudMenuDropdown.classList.toggle('is-hidden', !isHudMenuOpen);
        if (elBtnHudMenu) elBtnHudMenu.setAttribute('aria-expanded', String(isHudMenuOpen));
    }

    function setActiveBuildTab(tab) {
        activeBuildTab = tab === 'upgrades' ? 'upgrades' : 'structures';
        elBuildTabBtns.forEach((btn) => {
            const active = btn.dataset.buildTab === activeBuildTab;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-selected', String(active));
        });
        if (elBuildTabStructures) {
            elBuildTabStructures.classList.toggle('is-hidden', activeBuildTab !== 'structures');
        }
        if (elBuildTabUpgrades) {
            elBuildTabUpgrades.classList.toggle('is-hidden', activeBuildTab !== 'upgrades');
        }
    }
    const panelCollapsed = {
        eva: lastWasCompact,
        hunkerLeft: lastWasCompact,
        hunkerConsole: false,
        colony: lastWasCompact,
        colonyKits: lastWasCompact,
        resupply: lastWasCompact,
    };

    let lastBuilderToastTopPx = -1;

    function syncBuilderToastTop() {
        if (GameState.phase !== 'BASE_BUILDER') return;
        const compact = window.innerWidth < 768;
        const hudBottom = elHudBar
            ? Math.ceil(elHudBar.getBoundingClientRect().bottom)
            : compact
                ? 76
                : 56;
        let topPx = compact ? hudBottom + 54 : hudBottom + 12;
        if (elBuilderAlertStack) {
            const stackRect = elBuilderAlertStack.getBoundingClientRect();
            if (stackRect && stackRect.height > 2) {
                topPx = Math.max(topPx, Math.ceil(stackRect.bottom) + 8);
            }
        }
        if (topPx !== lastBuilderToastTopPx) {
            lastBuilderToastTopPx = topPx;
            document.documentElement.style.setProperty('--builder-toast-top', `${topPx}px`);
        }
    }

    function syncBuilderBottomLayout() {
        const root = document.documentElement;
        if (GameState.phase !== 'BASE_BUILDER' || !elBuildBarShell) {
            root.style.setProperty('--builder-dock-bottom', '64px');
            return;
        }
        const rect = elBuildBarShell.getBoundingClientRect();
        const shellHeight = rect && rect.height > 0 ? rect.height : isBuildMenuOpen ? 132 : 40;
        const bottomPad = window.innerWidth < 768 ? 10 : 14;
        const dockBottom = Math.round(bottomPad + shellHeight + 10);
        root.style.setProperty('--builder-dock-bottom', `${dockBottom}px`);
        syncBuilderToastTop();
    }

    function setBuildMenuOpen(open, playSound) {
        const nextOpen = Boolean(open);
        isBuildMenuOpen = nextOpen;

        if (elBuildModalBackdrop) {
            elBuildModalBackdrop.classList.toggle('is-hidden', !isBuildMenuOpen);
        }
        if (elBtnBuildMenuToggle) {
            elBtnBuildMenuToggle.classList.toggle('is-expanded', isBuildMenuOpen);
            elBtnBuildMenuToggle.setAttribute('aria-expanded', String(isBuildMenuOpen));
        }
        if (elBuildToggleGlyph) {
            elBuildToggleGlyph.textContent = isBuildMenuOpen ? '−' : '+';
        }

        // Auto-pause while Build Workshop is open; immediately resume on close
        if (GameState.phase === 'BASE_BUILDER' && !GameState.builder.lifeSupport.colonyLost) {
            if (isBuildMenuOpen) {
                if (!GameState.builder.paused) {
                    pausedByBuildFlow = true;
                    BaseBuilderEngine.togglePause(true);
                }
            } else if (pausedByBuildFlow) {
                pausedByBuildFlow = false;
                if (GameState.builder.paused) {
                    BaseBuilderEngine.togglePause(false);
                }
            }
        }

        if (playSound) AudioFX.playHover();
        requestAnimationFrame(syncBuilderBottomLayout);
    }

    function setSurveyPopoverOpen(open) {
        isSurveyPopoverOpen = Boolean(open);
        if (elSurveyBotPopover) {
            elSurveyBotPopover.classList.toggle('is-hidden', !isSurveyPopoverOpen);
        }
        if (elBtnSurveyPopoverToggle) {
            elBtnSurveyPopoverToggle.setAttribute('aria-expanded', String(isSurveyPopoverOpen));
            elBtnSurveyPopoverToggle.textContent = isSurveyPopoverOpen ? '▾' : '▴';
        }
    }

    function isCompactHudWidth() {
        return window.innerWidth <= 1366;
    }

    function syncAudioButtonLabel() {
        const compact = isCompactHudWidth();
        const isOn = elAudioBtn.getAttribute('aria-pressed') === 'true';
        elAudioBtn.textContent = compact
            ? isOn
                ? 'SFX ON'
                : 'SFX OFF'
            : isOn
                ? 'AUDIO ON'
                : 'AUDIO OFF';
        elBtnHudAbort.textContent = compact ? 'ABORT' : 'ABORT / NEW RUN';
    }

    function syncCollapsiblePanels() {

        elEvaPanel.classList.toggle('is-panel-collapsed', panelCollapsed.eva);
        elPillEva.classList.toggle('is-hidden', !panelCollapsed.eva);

        elHunkerLeftPanel.classList.toggle('is-panel-collapsed', panelCollapsed.hunkerLeft);
        elPillHunkerLeft.classList.toggle('is-hidden', !panelCollapsed.hunkerLeft);

        elLanderConsole.classList.toggle('is-panel-collapsed', panelCollapsed.hunkerConsole);
        elPillHunkerConsole.classList.toggle('is-hidden', !panelCollapsed.hunkerConsole);

        elColonyPanel.classList.toggle('is-panel-collapsed', panelCollapsed.colony);
        elPillColony.classList.toggle('is-hidden', !panelCollapsed.colony);

        if (elColonyInvSection && elBtnToggleKits && elKitsToggleGlyph) {
            elColonyInvSection.classList.toggle('is-kits-collapsed', panelCollapsed.colonyKits);
            elBtnToggleKits.setAttribute('aria-expanded', String(!panelCollapsed.colonyKits));
            elKitsToggleGlyph.textContent = panelCollapsed.colonyKits ? '+' : '−';
        }

        elResupplyPanel.classList.toggle('is-panel-collapsed', panelCollapsed.resupply);
        elPillResupply.classList.toggle('is-hidden', !panelCollapsed.resupply);
    }

    function setPanelCollapsed(key, collapsed) {
        panelCollapsed[key] = collapsed;
        // On narrow mobile screens, keep only one expanded side panel at a time
        if (!collapsed && isCompactViewport()) {
            if (key === 'colony') panelCollapsed.resupply = true;
            else if (key === 'resupply') panelCollapsed.colony = true;
            else if (key === 'hunkerLeft') panelCollapsed.hunkerConsole = true;
            else if (key === 'hunkerConsole') panelCollapsed.hunkerLeft = true;
        }
        AudioFX.playHover();
        syncCollapsiblePanels();
    }

    function formatMET(totalSeconds) {
        const hrs = Math.floor(totalSeconds / 3600);
        const mins = Math.floor((totalSeconds % 3600) / 60);
        const secs = Math.floor(totalSeconds % 60);
        const tenths = Math.floor((totalSeconds % 1) * 10);
        const pad = (n) => String(n).padStart(2, '0');
        return `T+${pad(hrs)}:${pad(mins)}:${pad(secs)}.${tenths}`;
    }

    function formatLatLon(lat, lon) {
        const ns = lat >= 0 ? 'N' : 'S';
        const ew = lon >= 0 ? 'E' : 'W';
        return `${Math.abs(lat).toFixed(1)}° ${ns} · ${Math.abs(lon).toFixed(1)}° ${ew}`;
    }

    function renderHudPipeline() {
        const activeIdx = PHASES.indexOf(GameState.phase);
        elPhaseLabel.textContent = GameState.phase;
        elPhasePipeline.innerHTML = PHASES.map((phaseKey, i) => {
            const cls =
                i < activeIdx
                    ? 'phase-pip is-done'
                    : i === activeIdx
                        ? 'phase-pip is-active'
                        : 'phase-pip';
            return `<span class="${cls}" title="${phaseKey}"></span>`;
        }).join('');
    }

    /* --- PHASE 1 UI --- */
    function renderSiteSelectorList() {
        elSiteList.innerHTML = LANDING_ZONES.map((zone) => {
            const isSelected = GameState.selectedSiteId === zone.id;
            return `
                <button
                  type="button"
                  class="site-option ${isSelected ? 'is-selected' : ''}"
                  data-site-id="${zone.id}"
                  role="radio"
                  aria-checked="${isSelected}"
                >
                  <span class="site-option-main">
                    <span class="site-option-name">${zone.code} · ${zone.name}</span>
                    <span class="site-option-meta">${zone.coordsText}</span>
                  </span>
                  <span class="difficulty-label diff-${zone.difficultyKey}">
                    ${zone.difficulty.toUpperCase()}
                  </span>
                </button>
              `;
        }).join('');

        elSiteList.querySelectorAll('.site-option').forEach((btn) => {
            btn.addEventListener('click', () => {
                GameState.selectSite(btn.dataset.siteId, { slew: true });
            });
        });
    }

    function renderInspectorBody() {
        const site = GameState.getSiteById(GameState.selectedSiteId);

        if (!site) {
            elInspectorBody.innerHTML = `
                <div class="inspector-empty">
                  <h3>Awaiting Landing Zone Selection</h3>
                  <p>
                    Click any target reticle on the lunar globe or pick one of the three surveyed sites above to inspect illumination cycles, thermal extremes, water-ice access, and Earth comms latency.
                  </p>
                </div>
              `;
            elCommitBtn.disabled = true;
            elCommitFoot.textContent =
                'Select a landing zone to unlock de-orbit authorization';
            return;
        }

        const modifierClass =
            site.modifierTone === 'amber'
                ? 'is-amber'
                : site.modifierTone === 'crimson'
                    ? 'is-crimson'
                    : '';

        elInspectorBody.innerHTML = `
              <div class="site-detail-header">
                <div class="site-detail-kicker">
                  <span>${site.code} · ${site.region}</span>
                  <span class="difficulty-label diff-${site.difficultyKey}">
                    ${site.difficulty.toUpperCase()}
                  </span>
                </div>
                <h2 class="site-detail-title">${site.name}</h2>
                <p class="site-summary">${site.summary}</p>
              </div>

              <div class="env-grid">
                <div class="env-cell">
                  <span class="env-label">Coordinates</span>
                  <span class="env-value">${site.coordsText}</span>
                </div>
                <div class="env-cell">
                  <span class="env-label">Solar Cycle</span>
                  <span class="env-value">${site.env.solar}</span>
                </div>
                <div class="env-cell">
                  <span class="env-label">Thermal Envelope</span>
                  <span class="env-value">${site.env.thermal}</span>
                </div>
                <div class="env-cell">
                  <span class="env-label">Water Ice Access</span>
                  <span class="env-value">${site.env.ice}</span>
                </div>
                <div class="env-cell is-full">
                  <span class="env-label">Comms &amp; Resupply Profile</span>
                  <span class="env-value">${site.env.comms} · ${site.env.resupply}</span>
                </div>
              </div>

              <div class="ratings-list">
                ${site.ratings
                .map(
                    (r) => `
                  <div class="rating-row">
                    <div class="rating-header">
                      <span class="rating-name">${r.label}</span>
                      <span class="rating-stat">${r.text}</span>
                    </div>
                    <div class="rating-track">
                      <div class="rating-fill" style="width: ${r.value}%; background: ${r.tone};"></div>
                    </div>
                  </div>
                `
                )
                .join('')}
              </div>

              <div class="modifier-box ${modifierClass}">
                <span class="modifier-title diff-${site.difficultyKey}">
                  ${site.modifierTitle}
                </span>
                <p class="modifier-text">${site.modifierNote}</p>
              </div>
            `;

        elCommitBtn.disabled = false;
        elCommitFoot.textContent = `De-orbit target locked: ${site.code} ${site.name} (${site.difficulty})`;
    }

    /* --- PHASE 2 (PROLOGUE) UI --- */
    function renderEvaChecklist() {
        const p = GameState.prologue;
        const restoredCount = p.objects.filter((o) => o.repaired).length;
        elEvaCount.textContent = `${restoredCount} / ${p.objects.length} ONLINE`;
        elEvaCount.style.color = p.allRestored ? 'var(--accent-emerald)' : 'var(--accent-cyan)';
        elPillEvaText.textContent = p.allRestored
            ? `TASKS ${restoredCount}/${p.objects.length} · OK`
            : `TASKS ${restoredCount}/${p.objects.length}`;
        elPillEva.classList.toggle('is-open', p.allRestored);

        const debris = p.debris;
        const debrisHtml = debris
            ? (() => {
                const dStateClass = debris.scavenged
                    ? 'is-online'
                    : p.scavengingDebris
                        ? 'is-repairing'
                        : 'is-offline';
                const dStateLabel = debris.scavenged
                    ? 'SALVAGED'
                    : p.scavengingDebris
                        ? `${Math.round(debris.progress * 100)}%`
                        : 'SALVAGE';
                const dSub = debris.scavenged
                    ? 'Transceiver Module secured'
                    : 'Recover Transceiver for Comms Dish';
                return `
                    <button type="button" class="eva-obj-btn" data-debris="true">
                      <span class="eva-obj-info">
                        <span class="eva-obj-name">${debris.scavenged ? 'Transceiver Salvaged' : debris.name}</span>
                        <span class="eva-obj-sub">${dSub}</span>
                      </span>
                      <span class="eva-obj-state ${dStateClass}">${dStateLabel}</span>
                    </button>
                  `;
            })()
            : '';

        elEvaList.innerHTML =
            debrisHtml +
            p.objects
                .map((obj) => {
                    const isRepairing = p.activeRepairId === obj.id;
                    const missingPart = Boolean(obj.requiresTransceiver && !p.hasTransceiver && !obj.repaired);
                    const stateClass = obj.repaired
                        ? 'is-online'
                        : isRepairing
                            ? 'is-repairing'
                            : 'is-offline';
                    const stateLabel = obj.repaired
                        ? 'ONLINE'
                        : isRepairing
                            ? `${Math.round(obj.progress * 100)}%`
                            : missingPart
                                ? 'NEED PART'
                                : obj.progress > 0
                                    ? `PAUSED ${Math.round(obj.progress * 100)}%`
                                    : 'OFFLINE';
                    const subText = missingPart
                        ? 'Requires Transceiver from Debris Field'
                        : obj.subTask;

                    return `
                    <button type="button" class="eva-obj-btn" data-obj-id="${obj.id}">
                      <span class="eva-obj-info">
                        <span class="eva-obj-name">${obj.repaired ? obj.onlineName : obj.name}</span>
                        <span class="eva-obj-sub">${subText}</span>
                      </span>
                      <span class="eva-obj-state ${stateClass}">${stateLabel}</span>
                    </button>
                  `;
                })
                .join('');

        elEvaList.querySelectorAll('.eva-obj-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (btn.dataset.debris === 'true') {
                    PrologueEngine.commandGoToDebris();
                    return;
                }
                const obj = p.objects.find((o) => o.id === btn.dataset.objId);
                if (obj) PrologueEngine.commandGoToObject(obj);
            });
        });

        // Show "CONTACT EARTH FOR RESUPPLY" button once all 3 objects are restored
        if (p.allRestored) {
            elContactWrap.classList.remove('is-hidden');
            requestAnimationFrame(() => elContactWrap.classList.add('is-visible'));
        } else {
            elContactWrap.classList.remove('is-visible');
            elContactWrap.classList.add('is-hidden');
        }
    }

    function renderToast() {
        const t = GameState.toast;
        elToast.className = `mission-toast is-${t.tone} ${t.visible ? 'is-visible' : ''}`;
        elToastSource.textContent = t.source;
        elToastTime.textContent = t.timestamp;
        elToastMsg.textContent = t.message;
        if (GameState.phase === 'BASE_BUILDER' && t.visible) {
            syncBuilderToastTop();
        }
    }

    /* --- PHASE 3A (MANIFEST) PACKER UI --- */
    function renderManifestScreen() {
        const site = GameState.committedSite || LANDING_ZONES[0];
        const totals = GameState.getManifestTotals();
        const isColonyCharter = GameState.manifest.returnPhase === 'BASE_BUILDER';
        const isPrecision = GameState.manifest.precisionMode === 'precision';
        const openWin =
            isColonyCharter && GameState.builder.resupply.state === 'OPEN'
                ? ` · CLOSES ${formatSecClock(GameState.builder.resupply.timeRemainingSec)}`
                : '';

        elManifestKicker.textContent = isColonyCharter
            ? `COLONY RESUPPLY CHARTER · POD #${String(GameState.builder.resupply.deliveryCount + 1).padStart(2, '0')}${openWin}`
            : 'PHASE 03 · EARTH SUPPLY ROCKET MANIFEST';
        elManifestHeading.textContent = isColonyCharter
            ? `${site.code} · Charter Earth Resupply Rocket`
            : `${site.code} · Pack Earth Supply Rocket`;
        elManifestBrief.innerHTML = isColonyCharter
            ? `Earth trans-lunar launch window is open. Allocate colony kits, O2 scrubbers, or life-support consumables within <strong>${totals.maxMassKg.toLocaleString()} kg</strong> and <strong>${MANIFEST_LIMITS.maxVolumeM3.toFixed(1)} m³</strong> before alignment closes.`
            : `Earth relay confirmed. Fairing capacity: <strong>${totals.maxMassKg.toLocaleString()} kg</strong> / <strong>${MANIFEST_LIMITS.maxVolumeM3.toFixed(1)} m³</strong>. Allocate payload mass and descent guidance for initial surface operations.`;
        elBtnReplayPrologue.classList.toggle('is-hidden', !isColonyCharter);
        elBtnReplayPrologue.textContent = 'CANCEL / RETURN TO BASE';
        elBtnLockLaunch.textContent = isColonyCharter
            ? 'CHARTER & LAUNCH RESUPPLY'
            : 'LOCK MANIFEST & LAUNCH';

        elManifestDiff.textContent = `${site.difficulty.toUpperCase()} SITE`;
        elManifestDiff.className = `difficulty-label diff-${site.difficultyKey}`;

        // Landing Precision toggle state + Operational Landing Pad Guided Drop badge
        const opPad = isColonyCharter ? BaseBuilderEngine.getOperationalLandingPad() : null;
        elBtnPrecisionStd.classList.toggle('is-active', !isPrecision);
        elBtnPrecisionStd.setAttribute('aria-checked', String(!isPrecision));
        elBtnPrecisionExact.classList.toggle('is-active', isPrecision);
        elBtnPrecisionExact.setAttribute('aria-checked', String(isPrecision));
        if (elPrecisionPadBadge) {
            elPrecisionPadBadge.classList.toggle('is-hidden', !opPad);
        }
        if (elPrecisionStdDesc) {
            elPrecisionStdDesc.textContent = opPad
                ? `Landing Pad beacon online at [${BaseBuilderEngine.coordCode(opPad.col, opPad.row)}]: Standard Drop lands directly on your pad with 0 kg mass penalty.`
                : 'Pod lands on a random distant grid tile (plant a Landing Beacon in Hunker Down to tighten scatter).';
        }
        elPrecisionNote.textContent = isPrecision
            ? `${totals.maxMassKg} KG MAX (−${MANIFEST_LIMITS.precisionMassPenaltyKg} KG PRECISION)`
            : opPad
                ? `${totals.maxMassKg} KG MAX · LANDING PAD GUIDED`
                : `${totals.maxMassKg} KG MAX PAYLOAD`;

        // Mass capacity bar (uses effective max mass after Precision Drop penalty)
        const massPct = Math.min(100, (totals.massKg / Math.max(1, totals.maxMassKg)) * 100);
        elMassCard.classList.toggle('is-over', totals.overMass);
        elMassVal.textContent = `${totals.massKg.toLocaleString()} / ${totals.maxMassKg.toLocaleString()} kg`;
        elMassBar.style.width = `${massPct}%`;
        elMassBar.className = `capacity-fill ${totals.overMass ? 'is-over' : massPct > 85 ? 'is-warn' : ''}`;
        elMassNote.textContent = totals.overMass
            ? `OVER MASS LIMIT BY ${(totals.massKg - totals.maxMassKg).toLocaleString()} KG`
            : `${(totals.maxMassKg - totals.massKg).toLocaleString()} kg remaining`;

        // Volume capacity bar
        const volPct = Math.min(100, (totals.volumeM3 / MANIFEST_LIMITS.maxVolumeM3) * 100);
        elVolCard.classList.toggle('is-over', totals.overVolume);
        elVolVal.textContent = `${totals.volumeM3.toFixed(1)} / ${MANIFEST_LIMITS.maxVolumeM3.toFixed(1)} m³`;
        elVolBar.style.width = `${volPct}%`;
        elVolBar.className = `capacity-fill ${totals.overVolume ? 'is-over' : volPct > 85 ? 'is-warn' : ''}`;
        elVolNote.textContent = totals.overVolume
            ? `OVER VOLUME LIMIT BY ${(totals.volumeM3 - MANIFEST_LIMITS.maxVolumeM3).toFixed(1)} M³`
            : `${(MANIFEST_LIMITS.maxVolumeM3 - totals.volumeM3).toFixed(1)} m³ remaining`;

        // Cargo items list with +/- steppers
        elCargoList.innerHTML = CARGO_CATALOG.map((item) => {
            const qty = GameState.manifest.quantities[item.id] || 0;
            const isCrewItem = Boolean(item.isColonist);
            const maxAllowed = isCrewItem ? Math.min(10, totals.availBerths || 0) : 10;
            const classBadge = isCrewItem
                ? !isColonyCharter
                    ? 'COLONY CHARTER ONLY'
                    : totals.availBerths > 0
                        ? `OPEN BEDS: ${totals.availBerths}`
                        : 'REQUIRES OPEN HABITAT BED'
                : item.density;
            const descSuffix = isCrewItem
                ? !isColonyCharter
                    ? ' Build an Inflatable Habitat on the surface, then charter Colonists on Earth Resupply flights.'
                    : totals.availBerths <= 0
                        ? ' Build an Inflatable Habitat (+4 beds) before manifesting more crew.'
                        : ''
                : '';
            return `
                <div class="cargo-row ${qty > 0 ? 'has-qty' : ''}">
                  <div class="cargo-info">
                    <div class="cargo-name-line">
                      <span class="cargo-name">${item.name}</span>
                      <span class="cargo-class">${classBadge}</span>
                    </div>
                    <span class="cargo-desc">${item.desc}${descSuffix}</span>
                  </div>
                  <div class="cargo-specs">
                    <span><strong>${item.massKg} kg</strong> / unit</span>
                    <span><strong>${item.volumeM3.toFixed(1)} m³</strong> / unit</span>
                  </div>
                  <div class="qty-stepper">
                    <button
                      type="button"
                      class="qty-btn"
                      data-cargo-id="${item.id}"
                      data-delta="-1"
                      aria-label="Remove ${item.name}"
                      ${qty <= 0 ? 'disabled' : ''}
                    >−</button>
                    <span class="qty-value">${qty}</span>
                    <button
                      type="button"
                      class="qty-btn"
                      data-cargo-id="${item.id}"
                      data-delta="1"
                      aria-label="Add ${item.name}"
                      ${qty >= maxAllowed ? 'disabled' : ''}
                    >+</button>
                  </div>
                </div>
              `;
        }).join('');

        elCargoList.querySelectorAll('.qty-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                GameState.adjustCargo(btn.dataset.cargoId, Number(btn.dataset.delta));
            });
        });

        if (totals.overMass || totals.overVolume) {
            elManifestAdvisory.textContent = `LAUNCH BLOCKED: Reduce payload within ${totals.maxMassKg.toLocaleString()} kg and ${MANIFEST_LIMITS.maxVolumeM3.toFixed(1)} m³ limits.`;
            elManifestAdvisory.style.color = 'var(--accent-crimson)';
        } else if (totals.itemCount === 0) {
            elManifestAdvisory.textContent =
                'Pack at least one module before authorizing Earth resupply launch.';
            elManifestAdvisory.style.color = 'var(--accent-amber)';
        } else {
            const dropTxt = isPrecision ? 'Precision Drop' : 'Standard Drop';
            elManifestAdvisory.textContent = `${totals.itemCount} modules staged (${totals.massKg} kg · ${totals.volumeM3.toFixed(1)} m³ · ${dropTxt}) for ${site.name}.`;
            elManifestAdvisory.style.color = 'var(--accent-cyan)';
        }

        renderManifestFlightDirectorAdvisory(totals);
        const cmeBlackout =
            GameState.manifest.returnPhase === 'BASE_BUILDER' &&
            GameState.builder.solarFlare &&
            GameState.builder.solarFlare.state === 'ACTIVE';
        elBtnLockLaunch.disabled = !totals.isValid || cmeBlackout;
        if (cmeBlackout) {
            elBtnLockLaunch.textContent = 'COMMS BLACKOUT — CME STORM';
            elManifestAdvisory.textContent =
                'COMMS BLACKOUT: Earth launch authorization blocked until active Solar Storm clears. Window timer is paused.';
            elManifestAdvisory.style.color = 'var(--accent-amber)';
        }
    }

    function renderManifestFlightDirectorAdvisory(totalsArg) {
        const totals = totalsArg || GameState.getManifestTotals();
        const qty = GameState.manifest.quantities;
        const isColonyCharter =
            GameState.manifest.returnPhase === 'BASE_BUILDER' && GameState.builder.initialized;
        const warnings = [];

        if (totals.itemCount > 0 && !totals.overMass && !totals.overVolume) {
            const hasFoodSupport =
                (qty['mre-rations'] || 0) > 0 || (qty['hydroponic-dome-kit'] || 0) > 0;
            const hasO2Support =
                (qty['o2-water-tanks'] || 0) > 0 || (qty['o2-scrubber-kit'] || 0) > 0;

            if (isColonyCharter) {
                const res = GameState.builder.resources;
                const foodPct = (res.foodUnits / Math.max(1, res.foodMaxUnits)) * 100;
                const o2Pct = (res.o2Units / Math.max(1, res.o2MaxUnits)) * 100;

                if (foodPct < 35 && !hasFoodSupport) {
                    warnings.push(
                        'Zero rations manifested. Current food reserves projected to deplete before next window.'
                    );
                }
                if (o2Pct < 35 && !hasO2Support) {
                    warnings.push(
                        'No O2 support manifested. Monitor life support margins.'
                    );
                }
            } else if ((qty['inflatable-habitat'] || 0) > 0) {
                if (!hasFoodSupport) {
                    warnings.push(
                        'Zero rations manifested alongside an Inflatable Habitat. Expanded crew will accelerate food depletion.'
                    );
                }
                if (!hasO2Support) {
                    warnings.push(
                        'No O2 support manifested alongside an Inflatable Habitat. Monitor life support margins closely.'
                    );
                }
            }
        }

        if (warnings.length === 0) {
            elManifestFdAdvisory.classList.add('is-hidden');
            elManifestFdAdvisory.innerHTML = '';
        } else {
            elManifestFdAdvisory.classList.remove('is-hidden');
            elManifestFdAdvisory.innerHTML = warnings
                .map(
                    (msg) =>
                        `<span class="manifest-fd-line"><strong>FLIGHT DIRECTOR ADVISORY:</strong> ${msg}</span>`
                )
                .join('');
        }
    }

    /* --- PHASE 3B (HUNKER_DOWN) CONSOLE UI --- */
    function formatCountdown(hoursFloat) {
        const totalMins = Math.max(0, Math.ceil(hoursFloat * 60));
        const hh = Math.floor(totalMins / 60);
        const mm = totalMins % 60;
        return `T-${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    }

    function renderHunkerStaticPanel() {
        const site = GameState.committedSite || LANDING_ZONES[0];
        const prof = HunkerDownEngine.getProfile();
        const h = GameState.hunker;

        elHunkerSiteInfo.textContent = `${site.code} · ${site.name}`;
        elHunkerManifestSummary.innerHTML = CARGO_CATALOG.filter(
            (item) => (GameState.manifest.quantities[item.id] || 0) > 0
        )
            .map(
                (item) => `
                <div class="manifest-mini-row">
                  <span>${item.name}</span>
                  <strong>×${GameState.manifest.quantities[item.id]}</strong>
                </div>
              `
            )
            .join('');

        // Sync speed buttons
        elSpeedBtns.forEach((btn) => {
            btn.classList.toggle('is-active', Number(btn.dataset.speed) === h.speed);
        });

        // Sync Lander rationing switches (reflecting Thermal Blankets -30% draw if packed)
        const blanketMult = h.hasThermalBlankets ? 0.7 : 1.0;
        const heaterHigh = h.switches.heater === 'HIGH';
        elBtnToggleHeater.textContent = h.switches.heater;
        elBtnToggleHeater.className = `toggle-btn ${heaterHigh ? 'is-high' : 'is-low'}`;
        elHeaterEffect.textContent = heaterHigh
            ? `Warms +1.45°C/h · -${(0.82 * prof.thermalMult * blanketMult).toFixed(2)}% PWR/h`
            : `Cools -${prof.coolRateLowC.toFixed(2)}°C/h · -${(0.26 * prof.thermalMult * blanketMult).toFixed(2)}% PWR/h`;

        const commsActive = h.switches.comms === 'ACTIVE';
        elBtnToggleComms.textContent = h.switches.comms;
        elBtnToggleComms.className = `toggle-btn ${commsActive ? 'is-high' : 'is-low'}`;
        elCommsEffect.textContent = commsActive
            ? `Live telemetry · -${(0.44 * prof.commsMult).toFixed(2)}% PWR/h`
            : 'Beacon only · -0.06% PWR/h';

        const scrubNormal = h.switches.scrubber === 'NORMAL';
        elBtnToggleScrubber.textContent = h.switches.scrubber;
        elBtnToggleScrubber.className = `toggle-btn ${scrubNormal ? 'is-high' : 'is-low'}`;
        elScrubberEffect.textContent = scrubNormal
            ? 'O2 -0.95%/h · PWR -0.32%/h'
            : 'O2 -1.32%/h · PWR -0.10%/h';

        const perks = [];
        if (h.hasThermalBlankets) perks.push('MLI Blankets −30% heater draw');
        if (h.hasDustFilters) perks.push('Dust Filters −65% dust buildup');
        const perkNote = perks.length > 0 ? ` · <strong>${perks.join(' · ')}</strong>` : '';

        elHunkerEnvBox.innerHTML = `
              Site: <strong>${prof.ambientLabel}</strong> · Thermal Load <strong>${prof.thermalMult.toFixed(2)}x</strong> · Solar Trickle <strong>+${h.solarTricklePerHr.toFixed(2)}%/h</strong>${perkNote}. Tap ground or EVA tasks anytime.
            `;
    }

    function renderFailedModal() {
        const h = GameState.hunker;
        const site = GameState.committedSite || LANDING_ZONES[0];
        const survivedHrs = Math.max(0, h.hoursTotal - h.hoursRemaining);

        elFailedHeadline.textContent = h.failHeadline || 'Mission Failed';
        elFailedReason.textContent = h.failReason;
        elFailedStats.innerHTML = `
              <div class="env-cell">
                <span class="env-label">Hours Survived</span>
                <span class="env-value">${survivedHrs.toFixed(1)} / 72.0 h</span>
              </div>
              <div class="env-cell">
                <span class="env-label">Pod ETA Remaining</span>
                <span class="env-value">${formatCountdown(h.hoursRemaining)}</span>
              </div>
              <div class="env-cell">
                <span class="env-label">Landing Site</span>
                <span class="env-value">${site.name} (${site.difficulty})</span>
              </div>
            `;

        const debriefByCause = {
            POWER:
                'Pack Thermal Blankets (−30% heater load) or a Battery Bank, keep Earth Comms on STANDBY, and brush regolith dust off the Lander solar wings during the 72-hour wait.',
            FREEZE:
                'Pack Thermal Blankets to cut cabin heater draw by 30% and cycle the Cabin Heater to HIGH whenever interior temperature dips toward 5°C.',
            O2:
                'Keep the Lander O2 Scrubber on NORMAL to preserve breathing reserves, and manifest O2/Water Tanks or an O2 Scrubber Kit for sustained colony margins.',
        };
        elFailedDebrief.textContent =
            debriefByCause[h.failCause] ||
            'Review your payload mass allocation and cycle Lander thermal, comms, and scrubber buses to stretch reserves to T-00:00.';

        recordMissionFailure(GameState);

        // Remove any previous assist prompt before re-rendering
        const oldAssist = elFailedUi.querySelector('.assist-offer-box');
        if (oldAssist) oldAssist.remove();

        if (shouldOfferAssist(GameState)) {
            const box = document.createElement('div');
            box.className = 'assist-offer-box';
            box.style.cssText =
                'margin-top:12px;padding:10px 12px;border:1px solid rgba(56,189,248,0.45);background:rgba(14,116,144,0.18);border-radius:6px;display:flex;align-items:center;justify-content:space-between;gap:10px;';
            box.innerHTML = `
                <span style="font-size:12px;color:#e0f2fe;">
                    <strong>3 consecutive failures.</strong> Enable Mission Assist (0.5× pace + contextual tips)?
                </span>
                <button type="button" class="builder-speed-btn" style="white-space:nowrap;border-color:#38bdf8;color:#38bdf8;">
                    ENABLE ASSIST
                </button>
            `;
            const btn = box.querySelector('button');
            btn.addEventListener('click', () => {
                setAssistEnabled(true);
                btn.textContent = 'ASSIST ENABLED ✓';
                btn.disabled = true;
            });
            elFailedDebrief.parentNode.insertBefore(box, elFailedDebrief.nextSibling);
        }

        elFailedUi.classList.remove('is-hidden');
        requestAnimationFrame(() => elFailedUi.classList.add('is-visible'));
    }

    /* --- PHASE 4 (BASE_BUILDER) COLONY HUD & BUILD BAR UI --- */
    function formatSecClock(secFloat) {
        const s = Math.max(0, Math.ceil(secFloat));
        const mm = Math.floor(s / 60);
        const ss = s % 60;
        return `T-${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
    }

    function renderBaseBuilderStatic() {
        const site = GameState.committedSite || LANDING_ZONES[0];
        const b = GameState.builder;

        elBuilderHeading.textContent = `${site.code} · ${site.name}`;
        elBuilderDiff.textContent = site.difficulty.toUpperCase();
        elBuilderDiff.className = `difficulty-label diff-${site.difficultyKey}`;

        // Sync Pause & Speed buttons (PAUSE / 0.5x / 1x / 2x)
        elBtnBuilderPause.classList.toggle('is-pause-active', b.paused);
        elBtnBuilderPause.textContent = b.paused ? 'PAUSED' : 'PAUSE';
        elPauseBanner.classList.toggle('is-hidden', !b.paused || b.lifeSupport.colonyLost);

        if (elBtnBuilderLighting) {
            const lightingMode = BaseBuilderEngine.getLightingMode();
            elBtnBuilderLighting.textContent =
                lightingMode === 'Fixed Raking'
                    ? 'LIGHT: FIXED'
                    : lightingMode === 'Flat 2D'
                        ? 'LIGHT: FLAT'
                        : 'LIGHT: SWEEP';
        }

        elBuilderSpeedBtns.forEach((btn) => {
            btn.classList.toggle('is-active', !b.paused && Number(btn.dataset.bspeed) === b.speed);
        });

        // Sync unpacked Earth kit inventory
        const inv = b.inventory;
        elInvCoreKits.textContent = `${inv.habitatKits} · ${inv.solarKits} · ${inv.batteryKits}`;
        elInvCoreKits.classList.toggle(
            'is-zero',
            inv.habitatKits + inv.solarKits + inv.batteryKits <= 0
        );
        elInvBotParts.textContent = String(inv.botParts);
        elInvBotParts.classList.toggle('is-zero', inv.botParts <= 0);
        elInvLifeSupKits.textContent = `${inv.scrubberKits} · ${inv.hydroponicsKits}`;
        elInvLifeSupKits.classList.toggle(
            'is-zero',
            inv.scrubberKits + inv.hydroponicsKits <= 0
        );
        elInvO2Tanks.textContent = `${inv.o2Tanks} · ${inv.mreRations} · ${inv.dustFilters} · ${inv.thermalBlankets}`;
        elInvO2Tanks.classList.toggle(
            'is-zero',
            inv.o2Tanks + inv.mreRations + inv.dustFilters + inv.thermalBlankets <= 0
        );

        // Sync Build Bar cards
        Object.keys(BUILD_CATALOG).forEach((id) => {
            const spec = BUILD_CATALOG[id];
            const afford = BaseBuilderEngine.canAfford(id);
            const btn = document.getElementById(`build-btn-${id}`);
            const badge = document.getElementById(`build-badge-${id}`);
            const costEl = document.getElementById(`build-cost-${id}`);
            if (!btn || !badge || !costEl) return;

            btn.classList.toggle('is-selected', b.selectedTool === id);
            btn.classList.toggle('is-locked', Boolean(afford.locked));
            btn.classList.toggle('is-unaffordable', !afford.ok && !afford.locked);

            if (afford.locked) {
                const reqTier = afford.requiredTier || 2;
                badge.textContent = `TIER ${reqTier} LOCK`;
                badge.className = 'build-card-count is-short';
                costEl.textContent = `Unlock at Milestone Tier ${reqTier}`;
                costEl.className = 'build-card-cost is-short';
            } else if (afford.maxed) {
                badge.textContent = `BUILT ${spec.maxCount}/${spec.maxCount}`;
                badge.className = 'build-card-count';
                costEl.textContent = `Limit ${spec.maxCount} per colony`;
                costEl.className = 'build-card-cost';
            } else if (afford.kitCount > 0) {
                badge.textContent = `${afford.kitCount} KIT${afford.kitCount > 1 ? 'S' : ''}`;
                badge.className = 'build-card-count';
                costEl.textContent = `Uses 1× ${spec.kitLabel}`;
                costEl.className = 'build-card-cost';
            } else if (spec.kitOnly) {
                badge.textContent = 'EARTH KIT';
                badge.className = 'build-card-count is-short';
                costEl.textContent = `Ship 1× ${spec.kitLabel} from Earth`;
                costEl.className = 'build-card-cost is-short';
            } else if (spec.isRoad) {
                badge.textContent = afford.ok ? 'ROAD' : 'NEED 4t';
                badge.className = afford.ok
                    ? 'build-card-count is-regolith'
                    : 'build-card-count is-short';
                costEl.textContent = `Uses ${spec.regolithCost}t Regolith`;
                costEl.className = afford.ok ? 'build-card-cost' : 'build-card-cost is-short';
            } else if (afford.ok) {
                badge.textContent = 'SINTER';
                badge.className = 'build-card-count is-regolith';
                costEl.textContent = `Uses ${spec.regolithCost}t Regolith`;
                costEl.className = 'build-card-cost';
            } else {
                badge.textContent = 'NEED MATS';
                badge.className = 'build-card-count is-short';
                costEl.textContent = spec.kitKey
                    ? `Need 1 Kit or ${spec.regolithCost}t Regolith`
                    : `Need ${spec.regolithCost}t Regolith`;
                costEl.className = 'build-card-cost is-short';
            }
        });

        elBtnBuildDemolish.classList.toggle('is-demolish-active', b.selectedTool === 'demolish');
        if (elBtnDockInspect) {
            const inInspect = b.selectedTool === null;
            elBtnDockInspect.classList.toggle('is-inspect-active', inInspect);
            elBtnDockInspect.classList.toggle('is-cancel-ready', !inInspect);
            elBtnDockInspect.textContent = inInspect ? 'INSPECT' : '× CANCEL';
        }

        if (pausedByBuildFlow && !isBuildMenuOpen && b.selectedTool === null && b.paused) {
            pausedByBuildFlow = false;
            BaseBuilderEngine.togglePause(false);
        }

        const readyKits =
            (inv.habitatKits || 0) +
            (inv.solarKits || 0) +
            (inv.batteryKits || 0) +
            (inv.scrubberKits || 0) +
            (inv.hydroponicsKits || 0);
        const canUpgradeAny =
            ((inv.botParts || 0) >= 2 && (b.resources.regolith || 0) >= 25) ||
            ((b.roverUpgradeTier || 0) < 2 && (inv.botParts || 0) >= 1 && (b.resources.regolith || 0) >= 10);
        const readyTotal = readyKits + (canUpgradeAny ? 1 : 0);
        if (elBuildUpgradeDot) {
            elBuildUpgradeDot.classList.toggle('is-hidden', readyTotal <= 0);
        }
        if (elTabUpgradesBadge) {
            elTabUpgradesBadge.classList.toggle('is-hidden', readyTotal <= 0);
            elTabUpgradesBadge.textContent = String(readyTotal);
        }

        // Sync Milestones HUD Button & New Completion Badge
        const msProg = BaseBuilderEngine.getMilestoneProgress();

        // Sector recon, standalone Survey Bot (SRV-02) pill & Cargo Rover (CRG-01) telemetry readouts
        const exp = msProg.explored || {
            revealed: b.revealedCount,
            total: b.cols * b.rows,
            pct: Math.round((b.revealedCount / Math.max(1, b.cols * b.rows)) * 100),
            size: b.cols,
        };
        if (elColonySectorLabel) {
            elColonySectorLabel.textContent = `Sector Explored (${exp.size}×${exp.size})`;
        }
        if (elBtnMapFit) {
            elBtnMapFit.title = `Fit entire ${exp.size}×${exp.size} sector`;
        }
        elColonyExploredVal.textContent = `${exp.pct}% · ${exp.revealed}/${exp.total}`;
        elMapZoomReadout.textContent = `${BaseBuilderEngine.getZoomPercent()}%`;

        elMilestonesBtnText.textContent = `MILESTONES ${msProg.completed.length}/${MILESTONE_DEFS.length}`;
        const hasNewMs = msProg.unseenCount > 0;
        elMilestonesNewBadge.classList.toggle('is-hidden', !hasNewMs);
        elBtnBuilderMilestones.classList.toggle('has-new', hasNewMs);
        elBtnBuilderMilestones.classList.toggle('has-new', hasNewMs);
        syncCommsHud();

        const bot = b.surveyBot;
        const safeModeOn = BaseBuilderEngine.isSafeModeOn();
        const surveyArmed = b.selectedTool === 'survey' && !safeModeOn;
        elSurveyPillGroup.classList.remove('is-survey-active', 'is-busy', 'is-recharging', 'is-fault');
        elSurveyBtnBarTrack.classList.add('is-hidden');
        elSurveyBtnBar.classList.remove('is-scan', 'is-haul');

        let pillText = 'SRV-02 • READY';
        let popoverStatus = 'READY';
        let dispatchBtnLabel = surveyArmed ? 'CANCEL DISPATCH' : 'DISPATCH SCAN [S]';
        let dispatchDisabled = false;
        let showRecall = false;

        if (bot.radiationFault) {
            elSurveyPillGroup.classList.add('is-fault');
            if (bot.faultRepairing) {
                const rPct = Math.round((bot.faultRepairProgress || 0) * 100);
                elColonySurveyStatus.textContent = `REBOOTING ${rPct}%`;
                elColonySurveyStatus.style.color = 'var(--accent-cyan)';
                pillText = `SRV-02 • REBOOT ${rPct}%`;
                popoverStatus = `REMOTE REBOOTING ${rPct}%`;
                dispatchBtnLabel = `REBOOTING ${rPct}%`;
                dispatchDisabled = true;
                elSurveyBtnBarTrack.classList.remove('is-hidden');
                elSurveyBtnBar.style.width = `${rPct}%`;
            } else {
                const stormBlocking = b.solarFlare && b.solarFlare.state === 'ACTIVE';
                elColonySurveyStatus.textContent = 'RADIATION FAULT';
                elColonySurveyStatus.style.color = 'var(--accent-amber)';
                pillText = stormBlocking ? 'SRV-02 • RAD FAULT' : 'SRV-02 • TAP FIX';
                popoverStatus = stormBlocking
                    ? 'RADIATION FAULT — WAIT FOR CME CLEAR'
                    : 'RADIATION FAULT — READY FOR REMOTE REBOOT';
                dispatchBtnLabel = stormBlocking ? 'WAIT (STORM)' : 'REBOOT SRV-02';
                dispatchDisabled = Boolean(stormBlocking);
            }
        } else if (safeModeOn) {
            if (bot.state === 'RETURNING') {
                elColonySurveyStatus.textContent = 'RECALLING · SAFE MODE';
                elColonySurveyStatus.style.color = 'var(--accent-amber)';
                pillText = 'LOCKED — SAFE MODE';
                popoverStatus = 'LOCKED — SAFE MODE · RETURNING TO SHELTER';
                elSurveyPillGroup.classList.add('is-fault');
                dispatchBtnLabel = 'LOCKED — SAFE MODE';
                dispatchDisabled = true;
            } else if (bot.state === 'HAULING_BACK') {
                elColonySurveyStatus.textContent = 'HAULING · SAFE MODE';
                elColonySurveyStatus.style.color = 'var(--accent-amber)';
                pillText = 'SRV-02 • RETURNING';
                popoverStatus = 'LOCKED — SAFE MODE · DELIVERING POD TO SHELTER';
                elSurveyPillGroup.classList.add('is-busy');
                dispatchBtnLabel = 'LOCKED — SAFE MODE';
                dispatchDisabled = true;
            } else if (bot.state === 'RECHARGING') {
                const remSec = Math.ceil(bot.rechargeRemaining || 0);
                const pct = Math.round(
                    (1 - (bot.rechargeRemaining || 0) / Math.max(1, bot.rechargeDuration || 25)) * 100
                );
                elColonySurveyStatus.textContent = `CHG PAUSED (${remSec}s)`;
                elColonySurveyStatus.style.color = 'var(--accent-amber)';
                pillText = 'LOCKED — SAFE MODE';
                popoverStatus = `LOCKED — SAFE MODE · RECHARGE PAUSED (${remSec}s LEFT)`;
                elSurveyPillGroup.classList.add('is-fault');
                elSurveyBtnBarTrack.classList.remove('is-hidden');
                elSurveyBtnBar.style.width = `${Math.max(2, pct)}%`;
                dispatchBtnLabel = 'LOCKED — SAFE MODE';
                dispatchDisabled = true;
            } else {
                elColonySurveyStatus.textContent = 'LOCKED — SAFE MODE';
                elColonySurveyStatus.style.color = 'var(--accent-amber)';
                pillText = 'LOCKED — SAFE MODE';
                popoverStatus = 'LOCKED — SAFE MODE · STAND DOWN SHIELD TO DISPATCH';
                elSurveyPillGroup.classList.add('is-fault');
                dispatchBtnLabel = 'LOCKED — SAFE MODE';
                dispatchDisabled = true;
            }
        } else if (bot.state === 'STRANDED') {
            elColonySurveyStatus.textContent = 'STRANDED · TOW REQUIRED';
            elColonySurveyStatus.style.color = 'var(--accent-amber)';
            pillText = `SRV-02 • STRANDED ${Math.round(bot.batteryPct ?? 0)}%`;
            popoverStatus = 'STRANDED · USE EMERGENCY TOW IN ROVER CONTROLS';
            elSurveyPillGroup.classList.add('is-fault');
            dispatchBtnLabel = 'STRANDED · TOW REQUIRED';
            dispatchDisabled = true;
        } else if (bot.state === 'MOVING') {
            const destCode = BaseBuilderEngine.coordCode(bot.targetCol, bot.targetRow);
            elColonySurveyStatus.textContent = `EN ROUTE → ${destCode}`;
            elColonySurveyStatus.style.color = 'var(--accent-cyan)';
            pillText = `SRV-02 • TO ${destCode}`;
            popoverStatus = `EN ROUTE TO SECTOR ${destCode}`;
            elSurveyPillGroup.classList.add('is-busy');
            dispatchBtnLabel = `EN ROUTE → ${destCode}`;
            dispatchDisabled = true;
            showRecall = true;
        } else if (bot.state === 'SCANNING') {
            const scanPct = Math.round((bot.scanProgress || 0) * 100);
            const scanRem = Math.ceil((bot.scanDuration || 4) * (1 - (bot.scanProgress || 0)));
            elColonySurveyStatus.textContent = `SCANNING ${scanPct}%`;
            elColonySurveyStatus.style.color = 'var(--accent-emerald)';
            pillText = `SRV-02 • SCANNING ${scanRem}s`;
            popoverStatus = `LIDAR SWEEP IN PROGRESS (${scanPct}%)`;
            elSurveyPillGroup.classList.add('is-busy');
            elSurveyBtnBarTrack.classList.remove('is-hidden');
            elSurveyBtnBar.classList.add('is-scan');
            elSurveyBtnBar.style.width = `${scanPct}%`;
            dispatchBtnLabel = `SCANNING ${scanPct}%`;
            dispatchDisabled = true;
            showRecall = true;
        } else if (bot.state === 'RETURNING') {
            elColonySurveyStatus.textContent = 'RETURNING TO SHELTER';
            elColonySurveyStatus.style.color = 'var(--accent-cyan)';
            pillText = 'SRV-02 • RETURNING';
            popoverStatus = 'RETURNING TO ASSIGNED SHELTER';
            elSurveyPillGroup.classList.add('is-recharging');
            dispatchBtnLabel = 'RETURNING TO HUB';
            dispatchDisabled = true;
        } else if (bot.state === 'RECHARGING') {
            const remSec = Math.ceil(bot.rechargeRemaining || 0);
            const pct = Math.round(
                (1 - (bot.rechargeRemaining || 0) / Math.max(1, bot.rechargeDuration || 25)) * 100
            );
            const clk = `00:${String(remSec).padStart(2, '0')}`;
            const chargeInfo = BaseBuilderEngine.getRoverControlState().find(
                (rover) => rover.id === 'srv-02'
            );
            const paused = chargeInfo && chargeInfo.chargePausedReason;
            elColonySurveyStatus.textContent = paused ? `CHARGE HOLD · ${paused}` : `RECHARGING ${clk}`;
            elColonySurveyStatus.style.color = 'var(--accent-cyan)';
            pillText = `SRV-02 • CHG ${remSec}s`;
            popoverStatus = paused
                ? `SHELTER CHARGE PAUSED · ${paused}`
                : `SHELTER RECHARGING · ${clk} REMAINING`;
            elSurveyPillGroup.classList.add('is-recharging');
            elSurveyBtnBarTrack.classList.remove('is-hidden');
            elSurveyBtnBar.style.width = `${Math.max(2, pct)}%`;
            dispatchBtnLabel = `DISPATCH SCAN · ${Math.round(bot.batteryPct ?? 100)}%`;
            dispatchDisabled = false;
        } else if (
            bot.state === 'HAULING_OUT' ||
            bot.state === 'LOADING_POD' ||
            bot.state === 'HAULING_BACK'
        ) {
            const haulTxt =
                bot.state === 'HAULING_BACK' ? 'HAULING CARGO' : 'RETRIEVING POD';
            elColonySurveyStatus.textContent = haulTxt;
            elColonySurveyStatus.style.color = 'var(--accent-amber)';
            pillText = bot.state === 'HAULING_BACK' ? 'SRV-02 • HAULING' : 'SRV-02 • TO POD';
            popoverStatus = haulTxt;
            elSurveyPillGroup.classList.add('is-busy');
            elSurveyBtnBarTrack.classList.remove('is-hidden');
            elSurveyBtnBar.classList.add('is-haul');
            elSurveyBtnBar.style.width = bot.state === 'HAULING_BACK' ? '75%' : '35%';
            dispatchBtnLabel = haulTxt;
            dispatchDisabled = true;
            showRecall = bot.state === 'HAULING_OUT';
        } else {
            const atCode = BaseBuilderEngine.coordCode(Math.round(bot.col), Math.round(bot.row));
            elColonySurveyStatus.textContent = `READY @ ${atCode} · ${Math.round(bot.batteryPct ?? 100)}%`;
            elColonySurveyStatus.style.color = 'var(--accent-emerald)';
            pillText = surveyArmed ? 'SRV-02 • TAP TILE' : 'SRV-02 • READY';
            popoverStatus = surveyArmed
                ? 'DISPATCH ARMED — TAP ANY GRID TILE TO SCOUT'
                : `STANDBY READY @ SECTOR ${atCode} · BATTERY ${Math.round(bot.batteryPct ?? 100)}%`;
            if (surveyArmed) {
                elSurveyPillGroup.classList.add('is-survey-active');
            }
        }

        elSurveyPillText.textContent = pillText;
        if (elSurveyPopoverStatus) {
            elSurveyPopoverStatus.textContent = popoverStatus;
        }
        if (elBtnSurveyPopoverDispatch) {
            elBtnSurveyPopoverDispatch.textContent = dispatchBtnLabel;
            elBtnSurveyPopoverDispatch.disabled = dispatchDisabled;
            elBtnSurveyPopoverDispatch.classList.toggle('is-active', surveyArmed && !dispatchDisabled);
        }
        if (elBtnSurveyPopoverRecall) {
            elBtnSurveyPopoverRecall.classList.toggle('is-hidden', !showRecall);
        }
        renderRoverFleetControls();

        // Dedicated Cargo Rover (CRG-01) status row in Colony Recon Box
        const cr = b.cargoRover;
        if (cr && cr.unlocked) {
            elColonyCargoRow.classList.remove('is-hidden');
            if (cr.radiationFault) {
                elColonyCargoStatus.textContent = cr.faultRepairing
                    ? `REBOOTING ${Math.round((cr.faultRepairProgress || 0) * 100)}%`
                    : 'RAD FAULT';
                elColonyCargoStatus.style.color = 'var(--accent-amber)';
            } else if (cr.state === 'RETURNING') {
                elColonyCargoStatus.textContent = safeModeOn ? 'RECALLING · SAFE MODE' : 'RETURNING TO SHELTER';
                elColonyCargoStatus.style.color = 'var(--accent-amber)';
            } else if (safeModeOn && cr.state === 'IDLE') {
                elColonyCargoStatus.textContent = 'LOCKED — SAFE MODE';
                elColonyCargoStatus.style.color = 'var(--accent-amber)';
            } else if (cr.state === 'HAULING_OUT' || cr.state === 'LOADING_POD') {
                elColonyCargoStatus.textContent = 'RETRIEVING POD';
                elColonyCargoStatus.style.color = 'var(--accent-amber)';
            } else if (cr.state === 'HAULING_BACK') {
                elColonyCargoStatus.textContent = 'DELIVERING CARGO';
                elColonyCargoStatus.style.color = 'var(--accent-cyan)';
            } else if (cr.state === 'HAULING' || (typeof cr.state === 'string' && cr.state.startsWith('RES_'))) {
                elColonyCargoStatus.textContent = 'HAULING CARGO';
                elColonyCargoStatus.style.color = 'var(--accent-cyan)';
            } else if (cr.state === 'RECHARGING') {
                elColonyCargoStatus.textContent = 'CHARGING';
                elColonyCargoStatus.style.color = 'var(--accent-cyan)';
            } else if (cr.state === 'STRANDED') {
                elColonyCargoStatus.textContent = 'STRANDED · TOW REQUIRED';
                elColonyCargoStatus.style.color = 'var(--accent-amber)';
            } else {
                elColonyCargoStatus.textContent = 'STANDBY';
                elColonyCargoStatus.style.color = 'var(--accent-emerald)';
            }
            elColonyCargoStatus.textContent += ` · ${Math.round(cr.batteryPct ?? 100)}%`;
        } else {
            elColonyCargoRow.classList.add('is-hidden');
        }

        // Sync "DISPATCH BOT TO RETRIEVE POD" button in Earth Resupply Panel
        const awaitingPods = (b.supplyPods || []).filter((p) => p.status === 'AWAITING_RETRIEVAL');
        if (awaitingPods.length > 0 && !b.lifeSupport.colonyLost) {
            const nextPod = awaitingPods[0];
            const cargoReady =
                !safeModeOn &&
                cr &&
                cr.unlocked &&
                !cr.radiationFault &&
                (cr.state === 'IDLE' || cr.state === 'RECHARGING') &&
                cr.dockedBuildingId &&
                Number(cr.batteryPct ?? 100) >= 20;
            const surveyReady =
                !safeModeOn &&
                !bot.radiationFault &&
                (bot.state === 'IDLE' || bot.state === 'RECHARGING') &&
                bot.dockedBuildingId &&
                Number(bot.batteryPct ?? 100) >= 20;
            const anyBotReady = cargoReady || surveyReady;
            const botTag = cargoReady ? 'CRG-01' : 'SRV-02';
            elBtnRetrievePod.classList.remove('is-hidden');
            elBtnRetrievePod.disabled = !anyBotReady;
            elBtnRetrievePod.textContent = safeModeOn
                ? 'LOCKED — SAFE MODE'
                : anyBotReady
                    ? `DISPATCH ${botTag} TO RETRIEVE POD #${String(nextPod.deliveryNum).padStart(2, '0')}`
                    : `POD #${String(nextPod.deliveryNum).padStart(2, '0')} WAITING · BOT BUSY`;
        } else {
            elBtnRetrievePod.classList.add('is-hidden');
        }

        // Update Survey Bot quick-action subtitle for Inductive Fast-Charge upgrade
        const fastChargeOn = BaseBuilderEngine.hasFastChargeUnlocked();
        const scanSec = BaseBuilderEngine.getSurveyScanDuration();
        const rcSec = BaseBuilderEngine.getSurveyRechargeDuration();
        if (elSurveyBtnSub) {
            elSurveyBtnSub.textContent = safeModeOn
                ? `Safe Mode active · Rovers locked & recharge paused · ${Math.round(bot.batteryPct ?? 100)}%`
                : fastChargeOn
                    ? `5×5 Sweep (${scanSec}s) · 3×3 Trail · shelter fast-charge · ${Math.round(bot.batteryPct ?? 100)}%`
                    : `5×5 Sweep (${scanSec}s) · 3×3 Trail · shelter recharge · ${Math.round(bot.batteryPct ?? 100)}%`;
        }

        // Placement / Survey / Demolish helper banner above Build Bar
        let bannerVisible = false;
        if (b.selectedTool === 'survey') {
            bannerVisible = true;
            elBuildModeBanner.classList.remove('is-hidden', 'is-demolish');
            elBuildModeBanner.classList.add('is-survey');
            elBuildModeText.textContent = fastChargeOn
                ? `SURVEY BOT DISPATCH · 3×3 TRAIL + ${scanSec}s LIDAR SWEEP (${rcSec}s FAST-CHARGE)`
                : `SURVEY BOT DISPATCH · 3×3 TRAIL + ${scanSec}s LIDAR SWEEP (${rcSec}s RECHARGE)`;
        } else if (b.selectedTool === 'demolish') {
            bannerVisible = true;
            elBuildModeBanner.classList.remove('is-hidden', 'is-survey');
            elBuildModeBanner.classList.add('is-demolish');
            elBuildModeText.textContent = 'DECONSTRUCT MODE · TAP A STRUCTURE OR ROAD TO SALVAGE';
        } else if (b.selectedTool && BUILD_CATALOG[b.selectedTool]) {
            bannerVisible = true;
            const spec = BUILD_CATALOG[b.selectedTool];
            elBuildModeBanner.classList.remove('is-hidden', 'is-demolish', 'is-survey');
            elBuildModeText.textContent = spec.isRoad
                ? 'PAVING SINTERED ROAD (4t/tile · 2.5× BOT SPEED) — TAP START & END TO PAVE STRAIGHT OR DIAGONAL'
                : spec.id === 'landing_pad'
                    ? 'PLACING LANDING PAD · TAP A PREPPED SINTERED APRON (TAP FLAT TILE FIRST TO PREP)'
                    : spec.id === 'launch_complex'
                        ? `PLACING HEAVY LAUNCH COMPLEX · PREPPED SITE ≥${MTV_CONFIG.minLanderDist} FROM HUB & ≥${MTV_CONFIG.minHabitatDist} FROM HABITATS`
                        : `PLACING ${spec.name.toUpperCase()} · TAP REVEALED REGOLITH TILE`;
        } else {
            elBuildModeBanner.classList.add('is-hidden');
            elBuildModeBanner.classList.remove('is-demolish', 'is-survey');
        }
        if (bannerVisible !== lastBuildBannerVisible) {
            lastBuildBannerVisible = bannerVisible;
            requestAnimationFrame(syncBuilderBottomLayout);
        }

        renderStructureInspector();
        if (!elMilestonesUi.classList.contains('is-hidden')) {
            renderMilestonesModal();
        }
    }

    function renderRoverControlMarkup() {
        const rovers = BaseBuilderEngine.getRoverControlState();
        const shelters = BaseBuilderEngine.getShelterOptions();
        if (rovers.length === 0) return '';
        return rovers
            .map((rover) => {
                const batteryClass =
                    rover.batteryPct <= 20
                        ? 'is-critical'
                        : rover.batteryPct <= 45
                            ? 'is-low'
                            : '';
                const status = rover.isStranded
                    ? 'STRANDED'
                    : rover.isCharging
                        ? 'CHARGING'
                        : rover.chargePausedReason
                            ? `CHARGE HOLD · ${rover.chargePausedReason}`
                            : rover.isDocked
                                ? 'DOCKED'
                                : rover.state.replaceAll('_', ' ');
                const options = shelters
                    .map(
                        (shelter) =>
                            `<option value="${shelter.id}" ${
                                rover.homeBuildingId === shelter.id ? 'selected' : ''
                            }>${shelter.label} · ${shelter.reserved}/${shelter.capacity}${
                                shelter.online ? '' : ' · OFFLINE'
                            }</option>`
                    )
                    .join('');
                return `<div class="rover-control-card">
                  <div class="rover-control-head"><span>${rover.label}</span><span>${status}</span></div>
                  <div class="rover-battery-track"><div class="rover-battery-fill ${batteryClass}" style="width:${rover.batteryPct}%"></div></div>
                  <div class="rover-control-meta"><span>BATTERY ${rover.batteryPct}% · HOME ${rover.homeBuildingId}</span><span>${rover.dockedBuildingId ? `DOCKED ${rover.dockedBuildingId}` : 'TRANSIT'}</span></div>
                  <div class="rover-control-actions">
                    <select class="rover-home-select" data-rover-home="${rover.id}" aria-label="Assign ${rover.label} home shelter">${options}</select>
                    ${
                        rover.isStranded
                            ? `<button class="rover-tow-btn" type="button" data-rover-tow="${rover.id}">EMERGENCY TOW</button>`
                            : ''
                    }
                  </div>
                </div>`;
            })
            .join('');
    }

    function updateRoverControlContainer(container, prefixMarkup = '') {
        if (!container) return;
        const markup = `${prefixMarkup}${renderRoverControlMarkup()}`;
        if (container.dataset.renderedMarkup === markup) return;
        if (container.contains(document.activeElement)) return;
        container.innerHTML = markup;
        container.dataset.renderedMarkup = markup;
    }

    function renderRoverFleetControls() {
        updateRoverControlContainer(elRoverFleetControls);
    }

    function renderStructureInspector() {
        const b = GameState.builder;
        if (elRoverShelterInspector) {
            elRoverShelterInspector.classList.add('is-hidden');
        }
        if (
            GameState.phase !== 'BASE_BUILDER' ||
            (!b.selectedStructureId && !b.selectedTile) ||
            b.lifeSupport.colonyLost
        ) {
            elStructInspectCard.classList.add('is-hidden');
            return;
        }

        // Tile Inspector mode (empty revealed terrain tile for Landing Pad Site Prep)
        if (!b.selectedStructureId && b.selectedTile) {
            const { col, row } = b.selectedTile;
            const occupied =
                b.structures.some((s) => s.col === col && s.row === row) ||
                (Array.isArray(b.supplyPods) &&
                    b.supplyPods.some(
                        (p) =>
                            p.col === col &&
                            p.row === row &&
                            p.status !== 'IN_TRANSIT_CARGO' &&
                            p.status !== 'COLLECTED'
                    ));
            if (occupied || col < 0 || row < 0 || col >= b.cols || row >= b.rows) {
                b.selectedTile = null;
                elStructInspectCard.classList.add('is-hidden');
                return;
            }

            const code = BaseBuilderEngine.coordCode(col, row);
            const crater = BaseBuilderEngine.getCraterAt
                ? BaseBuilderEngine.getCraterAt(col, row)
                : null;
            const isCrater = Boolean(crater) || BaseBuilderEngine.isCraterTile(col, row);
            const isPrepped = BaseBuilderEngine.isTilePrepped(col, row);
            const prepJob = BaseBuilderEngine.getSitePrepJobAt(col, row);
            const tier2Unlocked = BaseBuilderEngine.isTier2Unlocked();


            elStructInspectCoord.textContent = code;
            elStructInspectCard.classList.remove('is-worn', 'is-relay');
            if (elStructStaffBadge) elStructStaffBadge.classList.add('is-hidden');
            elBtnStructRepair.classList.add('is-hidden');
            elBtnStructExpand.classList.add('is-hidden');

            if (elStructMtvPanel) elStructMtvPanel.classList.add('is-hidden');

            if (prepJob) {
                const pct = Math.round((prepJob.progress || 0) * 100);
                elStructInspectTitle.textContent = 'Site Prep In Progress';
                elStructCondRow.classList.remove('is-hidden');
                if (elStructCondLabel) elStructCondLabel.textContent = 'Grading & Sintering';
                elStructCondVal.textContent = `${pct}% · COMPACTING APRON`;
                elStructCondVal.className = 'is-worn';
                elStructCondBar.style.width = `${Math.max(4, pct)}%`;
                elStructCondBar.className = 'struct-cond-fill is-worn';
                elStructInspectDesc.textContent =
                    'Leveling lunar regolith and laser-sintering a compacted dark-grey Landing Pad apron (4s cycle).';
                elBtnTilePrep.classList.add('is-hidden');
                elStructInspectActions.classList.add('is-hidden');
            } else if (isPrepped) {
                elStructInspectTitle.textContent = 'Prepped Landing Apron';
                elStructCondRow.classList.add('is-hidden');
                elStructInspectDesc.textContent =
                    'Compacted dark-grey sintered landing apron ready for construction. Select Landing Pad in the Build Bar and tap this tile to deploy.';
                elBtnTilePrep.classList.add('is-hidden');
                elStructInspectActions.classList.add('is-hidden');
            } else if (isCrater) {
                elStructInspectTitle.textContent =
                    crater && crater.name ? `${crater.name} Crater` : 'Cratered Terrain';
                elStructCondRow.classList.add('is-hidden');

                if (crater) {
                    const gradable = crater.radius <= 2.5;
                    const tier = b.activeTier || 1;
                    const gradeHint = gradable
                        ? tier >= 4
                            ? 'Small bowl (≤ 2.5 tiles) — eligible for Heavy Crater Grading.'
                            : 'Small bowl (≤ 2.5 tiles) — unlock Tier 4 Heavy Crater Grading to level, or route roads around the rim.'
                        : 'Major impact basin (> 2.5 tiles) — permanent terrain obstacle; route Sintered Roads around the exclusion rim.';
                    const geology = crater.geologyNote ? `${crater.geologyNote}. ` : '';
                    elStructInspectDesc.textContent = `${geology}${gradeHint}`;
                } else {
                    elStructInspectDesc.textContent =
                        'Impact crater depression detected. Uneven ground cannot be graded for a Landing Pad — choose surveyed clear flat terrain instead.';
                }

                elBtnTilePrep.classList.add('is-hidden');
                elStructInspectActions.classList.add('is-hidden');

            } else {
                elStructInspectTitle.textContent = 'Surveyed Flat Terrain';
                elStructCondRow.classList.add('is-hidden');
                if (tier2Unlocked) {
                    const canAffordPrep = b.resources.regolith >= 12;
                    elStructInspectDesc.textContent =
                        'Clear, surveyed flat regolith eligible for Landing Pad construction. Grade & sinter this tile first to lay a compacted landing apron.';
                    elStructInspectActions.classList.remove('is-hidden');
                    elBtnTilePrep.classList.remove('is-hidden');
                    elBtnTilePrep.disabled = !canAffordPrep;
                    elBtnTilePrep.textContent = canAffordPrep
                        ? 'PREP SITE (12t REGOLITH)'
                        : 'PREP SITE (NEED 12t REGOLITH)';
                } else {
                    elStructInspectDesc.textContent =
                        'Clear, surveyed flat lunar regolith. Complete Milestone Tier 2 (Closed-Loop Life Support) to unlock Landing Pad Site Prep.';
                    elBtnTilePrep.classList.add('is-hidden');
                    elStructInspectActions.classList.add('is-hidden');
                }
            }

            elStructInspectCard.classList.remove('is-hidden');
            return;
        }

        // Structure Inspector mode
        const struct = b.structures.find((s) => s.id === b.selectedStructureId);
        if (!struct) {
            b.selectedStructureId = null;
            elStructInspectCard.classList.add('is-hidden');
            return;
        }

        const spec = BUILD_CATALOG[struct.type];
        const title = spec
            ? spec.name
            : struct.type === 'lander'
                ? 'Lunar Lander Hub'
                : struct.type === 'pod'
                    ? 'Supply Drop Pad'
                    : struct.type === 'mining-bot'
                        ? 'Mining Bot MK-I'
                        : 'Comms Dish';
        elStructInspectTitle.textContent = title;
        elStructInspectCoord.textContent = BaseBuilderEngine.coordCode(struct.col, struct.row);

        const wearable = BaseBuilderEngine.isWearableStruct(struct);
        const cond = wearable
            ? Math.max(
                  0,
                  Math.min(100, Math.round(BaseBuilderEngine.getStructCondition(struct)))
              )
            : 100;
        const repairCost = BaseBuilderEngine.getRepairCost(struct);
        const msProg = BaseBuilderEngine.getMilestoneProgress();
        const isUnderstaffed = Boolean(struct.understaffed);
        const isLowVoltage = Boolean(struct.lowVoltage);
        const nightShed = BaseBuilderEngine.isNightModeShed(struct.type);

        elStructInspectCard.classList.toggle(
            'is-worn',
            isUnderstaffed || isLowVoltage || (wearable && (cond < 50 || struct.surgeDamaged))
        );
        elStructInspectCard.classList.toggle('is-relay', struct.type === 'comms_relay');
        if (elStructStaffBadge) {
            elStructStaffBadge.classList.toggle('is-hidden', !isUnderstaffed);
        }
        if (elBtnTilePrep) elBtnTilePrep.classList.add('is-hidden');

        if (wearable) {
            elStructCondRow.classList.remove('is-hidden');
            if (elStructCondLabel) elStructCondLabel.textContent = 'Structural Condition';
            const stateCls = cond < 35 ? 'is-crit' : cond < 50 ? 'is-worn' : 'is-ok';
            const stateLbl = struct.surgeDamaged
                ? `${cond}% · ${struct.hazardDamageSource === 'MICROMETEORITE' ? 'IMPACT' : 'SURGE'} TRIPPED`
                : cond < 50
                    ? `${cond}% · DEGRADED (−40% OUTPUT)`
                    : cond < 80
                        ? `${cond}% · LIGHT WEAR`
                        : `${cond}% · NOMINAL`;
            elStructCondVal.textContent = stateLbl;
            elStructCondVal.className = stateCls;
            elStructCondBar.style.width = `${Math.max(2, cond)}%`;
            elStructCondBar.className = `struct-cond-fill ${stateCls === 'is-ok' ? '' : stateCls}`.trim();
        } else {
            elStructCondRow.classList.add('is-hidden');
        }

        const baseDesc =
            (spec && typeof spec.desc === 'string' && spec.desc.trim()) ||
            (spec ? `${spec.name} colony structure.` : 'Core expedition landmark integrated into the colony power and logistics bus.');

        if (
            elRoverShelterInspector &&
            (struct.id === 'lm-lander' || struct.type === 'rover_garage')
        ) {
            const shelter = BaseBuilderEngine.getShelterControlState(struct.id);
            if (shelter) {
                const summary = `<div class="rover-shelter-summary">${shelter.label} · ${shelter.occupants.length}/${shelter.capacity} OCCUPIED · ${
                    shelter.online ? 'ONLINE' : 'OFFLINE'
                }</div>`;
                elRoverShelterInspector.classList.remove('is-hidden');
                updateRoverControlContainer(elRoverShelterInspector, summary);
            }
        }

        let descText = '';
        if (struct.type === 'comms_relay') {
            descText = isUnderstaffed
                ? 'Deep-space telemetry relay offline due to crew shortage. Ship additional Colonists from Earth Resupply to staff this relay.'
                : msProg.gridExpanded
                    ? 'Deep-space telemetry relay online. Colony perimeter expanded to 30×30 with high-yield outer-ring deposits active. Spend Regolith below to repair lunar dust & CME wear.'
                    : 'Deep-space telemetry relay online. Trigger EXPAND PERIMETER to add 5 Fog-of-War tiles on all 4 sides (20×20 → 30×30).';
        } else if (struct.type === 'landing_pad') {
            const padOnline = !b.resources.brownout && !struct.surgeDamaged && !isUnderstaffed;
            descText = isUnderstaffed
                ? 'Guidance beacon halted due to crew shortage. Ship Colonists from Earth Resupply to staff this pad and enable free guided drops.'
                : padOnline
                    ? 'Guidance beacon online. ALL Standard Drop supply pods automatically target and land directly on this tile with 0 kg mass penalty.'
                    : 'Guidance beacon offline (brownout or surge trip). Restore colony power and repair damage to resume free guided drops.';
        } else if (struct.type === 'maintenance_bay') {
            const botStatus = BaseBuilderEngine.getRepairBotStatusLabel();
            const bayOnline = !b.resources.brownout && !struct.surgeDamaged && !isUnderstaffed;
            descText = isUnderstaffed
                ? `REP-01 STATUS: ${botStatus}. Ship Colonists via Earth Resupply (max 3 active modules per colonist) to staff this bay.`
                : bayOnline
                    ? `REP-01 STATUS: ${botStatus}. Automatically dispatches to repair any colony structure below 75% Structural Condition using Regolith reserves (paused in Safe Mode).`
                    : `REP-01 STATUS: ${botStatus}. Restore colony power and repair surge damage to resume autonomous maintenance dispatches.`;
        } else if (struct.type === 'launch_complex') {
            const mp = b.marsProgram || { stage: 0, fuelLoaded: 0, launched: false };
            descText = mp.launched
                ? 'MTV-01 has departed on a Trans-Mars Injection trajectory. Heavy Launch Complex remains certified as a permanent monument.'
                : isUnderstaffed
                    ? 'Launch Complex gantry halted due to crew shortage. Ship Colonists via Earth Resupply to staff this complex.'
                    : 'Blast-hardened heavy launch gantry for MTV-01. Link a continuous Sintered Road from the Lander Hub, assemble Stages 1–2, load 1,200 t Cryo Propellant, and launch in CLEAR solar weather.';
        } else if (isUnderstaffed) {
            descText = `Output halted — colony exceeds crew bandwidth (max 3 active modules per colonist). Ship Colonist Transfer Berths from Earth Resupply to activate. ${baseDesc}`;
        } else if (wearable && cond < 50) {
            descText = `${baseDesc} Condition below 50% reduces output/capacity by 40%. Spend Regolith to restore to 100%.`;
        } else if (wearable) {
            descText = `${baseDesc} Subject to gradual lunar dust & CME wear — keep above 50% for full performance.`;
        } else if (struct.type === 'substation') {
            descText = struct.repeaterOnline
                ? 'Road-bus voltage repeater online. Resets Sintered Road power hops back to 0 to extend NOMINAL trunk lines across distant sectors.'
                : 'Repeater offline — connect directly to a NOMINAL (green, ≤9 hop) Sintered Road tile to energize and reset power hops to 0.';
        } else {
            descText = baseDesc;
        }
        if (isLowVoltage && struct.type !== 'substation') {
            descText = `[${struct.powerReason || 'LOW VOLTAGE'}] ${descText}`;
        }
        if (nightShed) {
            descText = `[PAUSED — NIGHT MODE · POWER LOAD SHED] ${baseDesc}`;
        }

        if (struct.hopper && !struct.inCoreUmbilical) {
            const h = struct.hopper;
            const hParts = [];
            if ((h.regolith || 0) > 0.05) hParts.push(`${h.regolith.toFixed(1)}t Regolith`);
            if ((h.ice || 0) > 0.05) hParts.push(`${h.ice.toFixed(1)}t Ice`);
            if ((h.o2 || 0) > 0.05) hParts.push(`${h.o2.toFixed(1)} O2`);
            if ((h.food || 0) > 0.05) hParts.push(`${h.food.toFixed(1)} Food`);
            const cap = getHopperCap(struct);
            const total = (h.regolith || 0) + (h.ice || 0) + (h.o2 || 0) + (h.food || 0);
            const haulableTotal = getHaulableHopperTotal(struct, b.resources);
            const routeNote = struct.hopperFull && haulableTotal < 1
                ? 'STORAGE FULL'
                : !struct.connectedToHub
                ? 'LINK ROAD TO HUB FOR CRG-01 PICKUP'
                : struct.hopperFull
                    ? 'HOPPER FULL — AWAITING CRG-01'
                    : 'CRG-01 AUTO-HAUL ACTIVE';
            descText = `[HOPPER ${total.toFixed(1)}/${cap}${hParts.length ? ': ' + hParts.join(', ') : ''} · ${routeNote}] ${descText}`;
        }

        elStructInspectDesc.textContent = descText;

        const showRepair = wearable && repairCost > 0;
        const showExpand = struct.type === 'comms_relay' && !msProg.gridExpanded;
        elStructInspectActions.classList.toggle('is-hidden', !showRepair && !showExpand);

        if (showRepair) {
            const stormLock = Boolean(
                struct.surgeDamaged &&
                    struct.hazardDamageSource !== 'MICROMETEORITE' &&
                    b.solarFlare &&
                    b.solarFlare.state === 'ACTIVE'
            );
            const canPay = b.resources.regolith >= repairCost && !stormLock;
            elBtnStructRepair.classList.remove('is-hidden');
            elBtnStructRepair.disabled = !canPay;
            elBtnStructRepair.textContent = stormLock
                ? 'CME REPAIR HELD (STORM ACTIVE)'
                : `REPAIR (${repairCost}t REGOLITH)`;
        } else {
            elBtnStructRepair.classList.add('is-hidden');
        }

        if (showExpand) {
            const relayOffline = Boolean(struct.surgeDamaged || b.resources.brownout || isUnderstaffed || nightShed);
            elBtnStructExpand.classList.remove('is-hidden');
            elBtnStructExpand.disabled = relayOffline;
            elBtnStructExpand.textContent = nightShed
                ? 'PAUSED — NIGHT MODE'
                : isUnderstaffed
                ? 'UNDERSTAFFED — NEED CREW'
                : relayOffline
                    ? 'RELAY OFFLINE — RESTORE POWER'
                    : 'EXPAND PERIMETER (30×30)';
        } else {
            elBtnStructExpand.classList.add('is-hidden');
        }

        if (elStructMtvPanel) {
            const isLaunchPad = struct.type === 'launch_complex';
            elStructMtvPanel.classList.toggle('is-hidden', !isLaunchPad);

            if (isLaunchPad) {
                const mp = b.marsProgram || {
                    stage: 0,
                    fuelLoaded: 0,
                    fuelingActive: false,
                    launching: false,
                    launched: false,
                };
                const roadOk = BaseBuilderEngine.isCrawlerwayConnected();
                const padOnline =
                    !b.resources.brownout &&
                    !struct.surgeDamaged &&
                    !isUnderstaffed &&
                    !nightShed &&
                    !BaseBuilderEngine.isSafeModeOn();
                const weatherClear = !b.solarFlare || b.solarFlare.state === 'CLEAR';
                const fuelPct = Math.min(100, (mp.fuelLoaded / MTV_CONFIG.fuelRequired) * 100);
                const fuelFull = mp.fuelLoaded >= MTV_CONFIG.fuelRequired;

                if (elMtvStatusRoad) {
                    elMtvStatusRoad.textContent = roadOk ? 'LINKED ✓' : 'NOT LINKED';
                    elMtvStatusRoad.style.color = roadOk ? '#34d399' : '#fb7185';
                }
                if (elMtvStatusStage) {
                    elMtvStatusStage.textContent = mp.launched
                        ? 'DEPARTED ✓'
                        : mp.launching
                            ? 'LIFTOFF!'
                            : `STAGE ${mp.stage} / 2`;
                    elMtvStatusStage.style.color =
                        mp.launched || mp.stage >= 2 ? '#34d399' : '#fbbf24';
                }
                if (elMtvStatusFuel) {
                    elMtvStatusFuel.textContent = mp.launched
                        ? 'EXPENDED'
                        : `${Math.floor(mp.fuelLoaded)} / ${MTV_CONFIG.fuelRequired} t (${Math.round(fuelPct)}%)`;
                    elMtvStatusFuel.style.color = fuelFull ? '#34d399' : '#38bdf8';
                }
                if (elMtvFuelBar) {
                    elMtvFuelBar.style.width = `${mp.launched ? 100 : fuelPct}%`;
                }
                if (elMtvStatusWeather) {
                    elMtvStatusWeather.textContent = weatherClear
                        ? 'CLEAR (GO)'
                        : `${b.solarFlare.state} (HOLD)`;
                    elMtvStatusWeather.style.color = weatherClear ? '#34d399' : '#fb7185';
                }

                // Stage 1 / Stage 2 Assembly Button
                if (elBtnMtvStage) {
                    const showStage = !mp.launched && !mp.launching && mp.stage < 2;
                    elBtnMtvStage.classList.toggle('is-hidden', !showStage);
                    if (showStage) {
                        if (mp.stage === 0) {
                            const canPay =
                                b.resources.regolith >= MTV_CONFIG.stage1Regolith &&
                                (b.inventory.botParts || 0) >= MTV_CONFIG.stage1BotParts;
                            elBtnMtvStage.textContent = `ASSEMBLE STAGE 1 (${MTV_CONFIG.stage1Regolith}t REG · ${MTV_CONFIG.stage1BotParts} PARTS)`;
                            elBtnMtvStage.disabled = !padOnline || !roadOk || !canPay;
                        } else {
                            const canPay =
                                b.resources.regolith >= MTV_CONFIG.stage2Regolith &&
                                (b.resources.ice || 0) >= MTV_CONFIG.stage2Ice &&
                                (b.inventory.botParts || 0) >= MTV_CONFIG.stage2BotParts;
                            elBtnMtvStage.textContent = `ASSEMBLE STAGE 2 (${MTV_CONFIG.stage2Regolith}t REG · ${MTV_CONFIG.stage2Ice}t ICE · ${MTV_CONFIG.stage2BotParts} PARTS)`;
                            elBtnMtvStage.disabled = !padOnline || !roadOk || !canPay;
                        }
                    }
                }

                // Cryo Propellant Fueling Toggle Button
                if (elBtnMtvFuel) {
                    const showFuel = !mp.launched && !mp.launching && mp.stage >= 2 && !fuelFull;
                    elBtnMtvFuel.classList.toggle('is-hidden', !showFuel);
                    if (showFuel) {
                        const hasProp = (b.resources.propellant || 0) > 0.1;
                        elBtnMtvFuel.classList.toggle('is-active', Boolean(mp.fuelingActive));
                        elBtnMtvFuel.textContent = mp.fuelingActive && nightShed
                            ? 'PAUSE CRYO FUELING · NIGHT MODE (0 kW)'
                            : mp.fuelingActive
                            ? 'PAUSE CRYO FUELING (−2.5 kW)'
                            : hasProp
                                ? 'BEGIN CRYO FUELING (−2.5 kW)'
                                : 'NEED CRYO PROPELLANT (SCRUBBERS)';
                        elBtnMtvFuel.disabled = !mp.fuelingActive && (!padOnline || !roadOk || !hasProp);
                    }
                }

                // Launch Ignition Button
                if (elBtnMtvLaunch) {
                    const showLaunch = !mp.launched && mp.stage >= 2 && (fuelFull || mp.launching);
                    elBtnMtvLaunch.classList.toggle('is-hidden', !showLaunch);
                    if (showLaunch) {
                        elBtnMtvLaunch.textContent = mp.launching
                            ? 'MAIN ENGINES FIRING...'
                            : !weatherClear
                                ? 'HOLD — WAIT FOR CLEAR SOLAR WEATHER'
                                : !roadOk
                                    ? 'HOLD — RECONNECT CRAWLERWAY'
                                    : !padOnline
                                        ? 'HOLD — PAD OFFLINE'
                                        : 'INITIATE TRANS-MARS INJECTION';
                        elBtnMtvLaunch.disabled =
                            mp.launching || !fuelFull || !weatherClear || !roadOk || !padOnline;
                    }
                }
            }
        }

        elStructInspectCard.classList.remove('is-hidden');
    }

    function renderMilestonesModal() {
        const prog = BaseBuilderEngine.getMilestoneProgress();
        const completedCount = prog.completed.length;
        elMilestonesProgressTag.textContent = `${completedCount} / ${MILESTONE_DEFS.length} COMPLETE`;

        const reqChip = (label, value, met) => `
              <div class="milestone-req ${met ? 'is-met' : ''}">
                <span>${label}</span>
                <strong>${value}${met ? ' ✓' : ''}</strong>
              </div>
            `;

        elMilestonesList.innerHTML = MILESTONE_DEFS.map((def, idx) => {
            const isDone = prog.completed.includes(def.id);
            const prevDone = idx === 0 || prog.completed.includes(MILESTONE_DEFS[idx - 1].id);
            const isActive = !isDone && prevDone;
            const isLocked = !isDone && !prevDone;

            const statusTag = isDone
                ? '<span class="milestone-status-tag is-complete">CERTIFIED ✓</span>'
                : isActive
                    ? '<span class="milestone-status-tag is-active">IN PROGRESS</span>'
                    : '<span class="milestone-status-tag">LOCKED · PREV TIER</span>';

            let reqsHtml = '';
            let actionHtml = '';

            if (def.id === 'tier1') {
                const t = prog.tiers.tier1;
                reqsHtml =
                    reqChip('Sector Reveal', `${Math.min(100, Math.round(t.exploredPct))}% / ${t.revealReq}%`, t.exploredMet || isDone) +
                    reqChip('Positive O2 & Power', `${Math.min(t.hoursReq, t.positiveHours).toFixed(1)} / ${t.hoursReq}h`, t.hoursMet || isDone);
            } else if (def.id === 'tier2') {
                const t = prog.tiers.tier2;
                reqsHtml =
                    reqChip('Active Colonists', `${t.colonists} / ${t.colonistsReq}`, t.colonistsMet || isDone) +
                    reqChip('Core 4 + Storage Tank', t.modulesReady ? 'ONLINE' : 'MISSING', t.modulesReady || isDone) +
                    reqChip('Zero-Warning Streak', `${Math.min(t.hoursReq, t.closedLoopHours).toFixed(1)} / ${t.hoursReq}h`, t.hoursMet || isDone);
            } else if (def.id === 'tier3') {
                const t = prog.tiers.tier3;
                const tankDoneCount = (t.hasSilo ? 1 : 0) + (t.hasWaterTank ? 1 : 0) + (t.hasO2Tank ? 1 : 0);
                reqsHtml =
                    reqChip('Active Colonists', `${t.colonists} / ${t.colonistsReq}`, t.colonistsMet || isDone) +
                    reqChip('Comms Relay', t.relayBuilt ? 'ONLINE' : 'BUILD RELAY', t.relayBuilt || isDone) +
                    reqChip('Storage Suite', `${tankDoneCount} / 3 TANKS`, t.storageComplete || isDone) +
                    reqChip('Hub-Linked Roads', `${t.connectedRoads} / ${t.roadsReq}`, t.roadsMet || isDone) +
                    reqChip('Grid Stability', `${Math.min(t.hoursReq, t.stableHours).toFixed(1)} / ${t.hoursReq}h`, t.hoursMet || isDone);
            } else if (def.id === 'tier4') {
                const t = prog.tiers.tier4;
                reqsHtml =
                    reqChip('50×50 Map Reveal', `${t.expanded ? Math.min(100, Math.round(t.exploredPct)) : 0}% / ${t.revealReq}%`, t.exploredMet || isDone) +
                    reqChip('Active Colonists', `${t.colonists} / ${t.colonistsReq}`, t.colonistsMet || isDone) +
                    reqChip('Solar Flares Survived', `${t.flaresSurvived} / ${t.flaresReq}`, t.flaresMet || isDone) +
                    reqChip('Regolith Reserves', `${Math.floor(t.regolith)} / ${t.regolithReq}t`, t.regolithMet || isDone) +
                    reqChip('Ice & Water', `${Math.floor(t.ice)}/${t.iceReq}t · ${Math.floor(t.water)}/${t.waterReq}t`, (t.iceMet && t.waterMet) || isDone);
            } else if (def.id === 'tier5') {
                const t = prog.tiers.tier5;
                reqsHtml =
                    reqChip('Launch Complex', t.padBuilt ? 'BUILT' : 'BUILD PAD', t.padBuilt || isDone) +
                    reqChip('Crawlerway Road', t.crawlerwayLinked ? 'LINKED' : 'PAVE ROAD', t.crawlerwayLinked || isDone) +
                    reqChip('MTV-01 Stack', `Stage ${t.stage} / 2`, t.stage >= 2 || isDone) +
                    reqChip(
                        'Cryo Propellant',
                        `${Math.floor(t.fuelLoaded)} / ${t.fuelRequired}t`,
                        t.fuelLoaded >= t.fuelRequired || isDone
                    ) +
                    reqChip('Mars Departure', t.launched ? 'LAUNCHED' : 'PENDING', t.launched || isDone);
            }

            return `
                <article class="milestone-item ${isDone ? 'is-complete' : isActive ? 'is-active' : 'is-locked'}">
                  <div class="milestone-item-head">
                    <div>
                      <span class="milestone-tier-label">TIER ${def.tier} · ${def.code}</span>
                      <h3 class="milestone-title">${def.title}</h3>
                    </div>
                    ${statusTag}
                  </div>
                  <p class="milestone-desc">${def.summary}</p>
                  <div class="milestone-reqs">${reqsHtml}</div>
                  <div class="milestone-reward-row">
                    <span>REWARD: ${def.rewardText}</span>
                    ${actionHtml}
                  </div>
                </article>
              `;
        }).join('');
    }

    function openMilestonesModal() {
        BaseBuilderEngine.markMilestonesSeen();
        renderMilestonesModal();

        if (GameState.phase === 'BASE_BUILDER' && !GameState.builder.lifeSupport.colonyLost) {
            if (!GameState.builder.paused) {
                pausedByMilestonesModal = true;
                BaseBuilderEngine.togglePause(true);
            }
        }
        syncModalPauseBadges();

        AudioFX.playSelect();
        elMilestonesUi.classList.remove('is-hidden');
        requestAnimationFrame(() => elMilestonesUi.classList.add('is-visible'));
    }

    function closeMilestonesModal(silent = false) {
        if (!silent) AudioFX.playReturn();
        elMilestonesUi.classList.remove('is-visible');
        elMilestonesUi.classList.add('is-hidden');
        if (pausedByMilestonesModal) {
            pausedByMilestonesModal = false;
            if (GameState.builder.paused && !GameState.builder.lifeSupport.colonyLost) {
                BaseBuilderEngine.togglePause(false);
            }
        }
        syncModalPauseBadges();
    }


    document.getElementById('btn-milestones-close-x')?.addEventListener('click', () => {
        closeMilestonesModal();
    });

    document.getElementById('btn-manifest-close-x')?.addEventListener('click', () => {
        document.getElementById('btn-replay-prologue')?.click();
    });

    const elOrbitPanel = document.querySelector('#orbit-ui .inspector-panel');
    const elOrbitInspectorBody = document.getElementById('inspector-body');
    const elOrbitFooter = document.querySelector('#orbit-ui .inspector-footer');
    const elOrbitScrollHint = document.getElementById('orbit-scroll-hint');
    const elBtnOrbitScrollDown = document.getElementById('btn-orbit-scroll-down');

    if (elOrbitFooter && getComputedStyle(elOrbitFooter).position === 'static') {
        elOrbitFooter.style.position = 'relative';
    }

    function getOrbitScrollTarget() {
        const bodyScrolls =
            elOrbitInspectorBody &&
            elOrbitInspectorBody.scrollHeight - elOrbitInspectorBody.clientHeight > 12;
        if (bodyScrolls) return elOrbitInspectorBody;

        const panelScrolls =
            elOrbitPanel &&
            elOrbitPanel.scrollHeight - elOrbitPanel.clientHeight > 12;
        return panelScrolls ? elOrbitPanel : null;
    }

    function syncOrbitScrollHint() {
        if (!elOrbitScrollHint) return;
        if (!GameState.selectedSiteId) {
            elOrbitScrollHint.classList.remove('is-visible');
            return;
        }

        const target = getOrbitScrollTarget();
        if (!target) {
            elOrbitScrollHint.classList.remove('is-visible');
            return;
        }

        const remaining = target.scrollHeight - target.clientHeight - target.scrollTop;
        elOrbitScrollHint.classList.toggle('is-visible', remaining > 12);
    }

    elBtnOrbitScrollDown?.addEventListener('click', () => {
        const target = getOrbitScrollTarget();
        if (target) {
            target.scrollBy({ top: 240, behavior: 'smooth' });
        }
    });

    elOrbitPanel?.addEventListener('scroll', syncOrbitScrollHint, { passive: true });
    elOrbitInspectorBody?.addEventListener('scroll', syncOrbitScrollHint, { passive: true });
    window.addEventListener('resize', syncOrbitScrollHint);

    if (elOrbitPanel) {
        new MutationObserver(() => requestAnimationFrame(syncOrbitScrollHint)).observe(
            elOrbitPanel,
            { childList: true, subtree: true }
        );
    }

    requestAnimationFrame(syncOrbitScrollHint);




    /* --- PLAYTESTER FEEDBACK MODAL (PURE CLIENT-SIDE, ZERO APIs) --- */
    let feedbackCategory = 'BUG';
    let feedbackCopyResetTimer = null;

    function buildFeedbackTelemetryLine() {
        const hrs = Math.floor(GameState.metSeconds / 3600);
        const mins = Math.floor((GameState.metSeconds % 3600) / 60);
        const secs = Math.floor(GameState.metSeconds % 60);
        const pad = (n) => String(n).padStart(2, '0');
        const metStr = `T+${pad(hrs)}:${pad(mins)}:${pad(secs)}`;

        const b = GameState.builder;
        const res = b && b.resources ? b.resources : null;
        const solNum = b ? Math.floor((b.solarHours || 0) / 24) + 1 : 1;
        const solHr = b ? Math.floor((b.solarHours || 0) % 24) : 0;
        const solStr = `Sol ${String(solNum).padStart(2, '0')} (${pad(solHr)}:00)`;
        const pwrPct = res
            ? Math.round((res.powerStoredKwh / Math.max(1, res.powerCapacityKwh)) * 100)
            : 0;
        const o2Pct = res
            ? Math.round((res.o2Units / Math.max(1, res.o2MaxUnits)) * 100)
            : 0;
        const foodPct = res
            ? Math.round((res.foodUnits / Math.max(1, res.foodMaxUnits)) * 100)
            : 0;
        const crewStr = res ? `${res.colonists}/${res.colonistCap}` : '0/0';
        const screenStr = `${window.innerWidth}x${window.innerHeight}`;

        return `Phase: ${GameState.phase} | MET: ${metStr} | ${solStr} | Pwr/O2/Food: ${pwrPct}% / ${o2Pct}% / ${foodPct}% | Colonists: ${crewStr} | Screen: ${screenStr}`;
    }

    function buildFeedbackReport() {
        const telemetry = buildFeedbackTelemetryLine();
        const note = elFeedbackNote ? elFeedbackNote.value.trim() : '';
        const subject = `Regolith Playtest [${feedbackCategory}]`;
        const body = [
            `Category: ${feedbackCategory}`,
            '',
            'Note:',
            note || '(No note entered)',
            '',
            'Telemetry:',
            telemetry,
        ].join('\n');
        return { telemetry, subject, body };
    }

    function refreshFeedbackReport() {
        const { telemetry, subject, body } = buildFeedbackReport();
        if (elFeedbackTelemetry) {
            elFeedbackTelemetry.textContent = telemetry;
        }
        if (elBtnFeedbackEmail) {
            elBtnFeedbackEmail.setAttribute(
                'href',
                `mailto:support@bitshiftworks.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
            );
        }
        return body;
    }

    function setFeedbackCategory(cat) {
        feedbackCategory = cat || 'BUG';
        elFeedbackCatBtns.forEach((btn) => {
            const active = btn.dataset.fbCat === feedbackCategory;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', String(active));
        });
        refreshFeedbackReport();
    }

    function resetFeedbackCopyButton() {
        if (feedbackCopyResetTimer) {
            clearTimeout(feedbackCopyResetTimer);
            feedbackCopyResetTimer = null;
        }
        if (elBtnFeedbackCopy) {
            elBtnFeedbackCopy.textContent = 'COPY REPORT';
            elBtnFeedbackCopy.classList.remove('is-copied');
        }
    }

    function openFeedbackModal() {
        resetFeedbackCopyButton();
        refreshFeedbackReport();
        AudioFX.playSelect();
        elFeedbackUi.classList.remove('is-hidden');
        requestAnimationFrame(() => elFeedbackUi.classList.add('is-visible'));
    }

    function closeFeedbackModal(silent = false) {
        if (!silent) AudioFX.playReturn();
        resetFeedbackCopyButton();
        elFeedbackUi.classList.remove('is-visible');
        elFeedbackUi.classList.add('is-hidden');
    }

    function copyFeedbackReportToClipboard() {
        const reportText = refreshFeedbackReport();
        const markCopied = () => {
            if (!elBtnFeedbackCopy) return;
            elBtnFeedbackCopy.textContent = 'COPIED TO CLIPBOARD';
            elBtnFeedbackCopy.classList.add('is-copied');
            if (feedbackCopyResetTimer) clearTimeout(feedbackCopyResetTimer);
            feedbackCopyResetTimer = setTimeout(() => {
                resetFeedbackCopyButton();
            }, 2200);
        };
        const fallbackCopy = () => {
            const ta = document.createElement('textarea');
            ta.value = reportText;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.top = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            try {
                document.execCommand('copy');
            } catch (_err) {
                // Ignore clipboard fallback error in restricted sandboxes
            }
            document.body.removeChild(ta);
            markCopied();
        };

        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(reportText).then(markCopied).catch(fallbackCopy);
        } else {
            fallbackCopy();
        }
    }

    function syncOrbitButtons() {
        elBtnAutoRotate.classList.toggle('is-active', GameState.orbit.autoRotate);
        elBtnAutoRotate.textContent = `AUTO-SPIN: ${GameState.orbit.autoRotate ? 'ON' : 'OFF'}`;

        elBtnGrid.classList.toggle('is-active', GameState.orbit.showGraticule);
        elBtnGrid.textContent = `GRATICULE: ${GameState.orbit.showGraticule ? 'ON' : 'OFF'}`;

        const count = MissionArchive.load().length;
        elBtnOrbitArchive.textContent =
            count > 0 ? `MISSION ARCHIVE (${count})` : 'MISSION ARCHIVE';
    }

    function renderArchiveTable() {
        const runs = MissionArchive.load();
        const permanentAwards = MissionArchive.loadAwards();
        elArchiveCountTag.textContent = `${runs.length} RUN${runs.length === 1 ? '' : 'S'}`;
        elBtnArchiveClear.disabled = runs.length === 0;

        if (elArchiveAwardsCount && elArchiveAwardsList) {
            elArchiveAwardsCount.textContent = `${permanentAwards.length} / ${MILESTONE_DEFS.length} CERTIFIED`;
            if (permanentAwards.length === 0) {
                elArchiveAwardsList.innerHTML =
                    '<span class="archive-medal-chip is-empty">Complete Phase 4 Milestones to earn permanent certifications.</span>';
            } else {
                elArchiveAwardsList.innerHTML = permanentAwards
                    .map(
                        (a) =>
                            `<span class="archive-medal-chip" title="Earned at ${a.siteCode || ''} · ${a.siteName || ''}">★ ${a.code || `T${a.tier}`} · ${a.title}</span>`
                    )
                    .join('');
            }
        }

        if (runs.length === 0) {
            elArchiveTbody.innerHTML = '';
            elArchiveEmpty.classList.remove('is-hidden');
        } else {
            elArchiveEmpty.classList.add('is-hidden');
            elArchiveTbody.innerHTML = runs
                .map((run) => {
                    const runAwards = Array.isArray(run.awards) ? run.awards : [];
                    const awardsCell =
                        runAwards.length > 0
                            ? `<span class="archive-run-medals">${runAwards
                                .map(
                                    (a) =>
                                        `<span class="archive-run-medal" title="${a.title || ''}">${a.code || `T${a.tier}`}</span>`
                                )
                                .join('')}</span>`
                            : '<span style="color:var(--text-muted)">—</span>';
                    return `
                  <tr>
                    <td>${run.dateLabel}</td>
                    <td>${run.siteCode} · ${run.siteName}</td>
                    <td>
                      <span class="archive-outcome ${run.isFailure ? 'is-fail' : 'is-ok'}">
                        ${run.outcome}
                      </span>
                    </td>
                    <td>${awardsCell}</td>
                    <td>${formatMET(run.metSeconds)}</td>
                    <td>${run.peakPopulation}</td>
                    <td>${run.rocketsChartered}</td>
                  </tr>
                `;
                })
                .join('');
        }
        syncOrbitButtons();
    }

    function openArchiveModal() {
        renderArchiveTable();
        AudioFX.playSelect();
        elArchiveUi.classList.remove('is-hidden');
        requestAnimationFrame(() => elArchiveUi.classList.add('is-visible'));
    }

    function closeArchiveModal() {
        AudioFX.playReturn();
        elArchiveUi.classList.remove('is-visible');
        elArchiveUi.classList.add('is-hidden');
    }

    function openAbortModal() {
        if (GameState.phase === 'ORBIT_SELECT') return;
        const isColony =
            GameState.phase === 'BASE_BUILDER' ||
            (GameState.phase === 'MANIFEST' && GameState.manifest.returnPhase === 'BASE_BUILDER');
        elAbortLead.textContent = isColony
            ? 'Abandon current colony and return to Orbit Select? Active colony metrics will be archived to your Mission Logbook.'
            : 'Abandon current lunar expedition and return to Orbit Select? Unsaved surface progress will be cleared.';
        AudioFX.playSelect();
        elAbortUi.classList.remove('is-hidden');
        requestAnimationFrame(() => elAbortUi.classList.add('is-visible'));
    }

    function closeAbortModal(silent = false) {
        if (!silent) AudioFX.playReturn();
        elAbortUi.classList.remove('is-visible');
        elAbortUi.classList.add('is-hidden');
    }

    function openLoadModal() {
        const saved = ActiveSave.load();
        if (!saved) {
            GameState.showToast(
                'NO SAVED COLONY FOUND',
                'Click SAVE during an active mission to store a local checkpoint.',
                'amber',
                3.5
            );
            syncHudLoadButton();
            return;
        }
        const site = LANDING_ZONES.find((z) => z.id === saved.committedSiteId) || LANDING_ZONES[0];
        const phaseInfo = PHASE_META[saved.phase] || { short: saved.phase };
        elLoadLead.textContent = 'Reload last saved state? Unsaved progress will be lost.';
        elLoadMeta.innerHTML = `
              <span>SITE <strong>${site.code} · ${site.name}</strong></span>
              <span>PHASE <strong>${phaseInfo.short.toUpperCase()}</strong></span>
              <span>MET <strong>${formatMET(saved.metSeconds || 0)}</strong></span>
            `;
        AudioFX.playSelect();
        elLoadUi.classList.remove('is-hidden');
        requestAnimationFrame(() => elLoadUi.classList.add('is-visible'));
    }

    function closeLoadModal(silent = false) {
        if (!silent) AudioFX.playReturn();
        elLoadUi.classList.remove('is-visible');
        elLoadUi.classList.add('is-hidden');
    }

    function syncHudLoadButton() {
        const hasSaved = ActiveSave.hasSave();
        elBtnHudLoad.classList.toggle('is-hidden', !hasSaved);
    }

    function renderColonyFailedModal() {
        const b = GameState.builder;
        const site = GameState.committedSite || LANDING_ZONES[0];
        const peak = b.resources.peakColonists || 1;
        const isStarve = b.lifeSupport.lossCause === 'STARVATION';
        const isFreeze = b.lifeSupport.lossCause === 'HYPOTHERMIA';

        elPauseBanner.classList.add('is-hidden');
        elFlareBanner.classList.add('is-hidden');
        elHypoxiaBanner.classList.add('is-hidden');
        if (elHypothermiaBanner) elHypothermiaBanner.classList.add('is-hidden');
        elStarvationBanner.classList.add('is-hidden');

        elColonyFailedKicker.textContent = isStarve
            ? 'CRITICAL RATIONS FAILURE · COLONY LOST'
            : isFreeze
                ? 'CRITICAL THERMAL FAILURE · COLONY LOST'
                : 'CRITICAL LIFE-SUPPORT FAILURE · COLONY LOST';
        elColonyFailedHeadline.textContent = isStarve
            ? 'MISSION FAILED — COLONY LOST TO STARVATION'
            : isFreeze
                ? 'MISSION FAILED — COLONY LOST TO HYPOTHERMIA'
                : 'MISSION FAILED — COLONY LOST TO HYPOXIA';
        elColonyFailedLead.textContent = isStarve
            ? 'Colony food reserves remained at 0% beyond survival tolerance. All crew members were lost to starvation and surface operations have ceased.'
            : isFreeze
                ? 'Bus power hit 0% and habitat heaters shut down, dropping cabin temperature to 0.0°C beyond survival tolerance. All crew members were lost to hypothermia.'
                : 'Colony oxygen reserves remained at 0% beyond emergency survival tolerance. All crew members were lost to hypoxia and surface operations have ceased.';

        elColonyFailedStats.innerHTML = `
              <div class="env-cell">
                <span class="env-label">Final Mission Elapsed Time</span>
                <span class="env-value">${formatMET(b.lifeSupport.lostAtMetSeconds || GameState.metSeconds)}</span>
              </div>
              <div class="env-cell">
                <span class="env-label">Peak Population</span>
                <span class="env-value">${peak} Colonist${peak === 1 ? '' : 's'}</span>
              </div>
              <div class="env-cell">
                <span class="env-label">Rockets Chartered</span>
                <span class="env-value">${Math.max(1, GameState.rocketsChartered)} Launch${GameState.rocketsChartered === 1 ? '' : 'es'}</span>
              </div>
              <div class="env-cell">
                <span class="env-label">Landing Site</span>
                <span class="env-value">${site.name} (${site.difficulty})</span>
              </div>
            `;

        elColonyFailedDebrief.textContent = isStarve
            ? 'Pack MRE Ration Crates on Launch #1 for an early pantry buffer, or deploy a powered Hydroponic Dome before expanding crew with Inflatable Habitats.'
            : isFreeze
                ? 'Build Battery Banks to store daytime solar power for lunar nights, manifest Thermal Blankets to cut heat loss by 38%, or engage Safe Mode to shed non-essential load before batteries hit 0%.'
                : 'Manifest O2/Water Tanks for an immediate breathing buffer, or reserve fairing mass for an O2 Scrubber Kit sited near a Subsurface Ice Pocket before adding more crew.';

        elColonyFailedUi.classList.remove('is-hidden');
        requestAnimationFrame(() => elColonyFailedUi.classList.add('is-visible'));
    }

    function renderMarsVictoryModal() {
        if (!elMarsVictoryUi) return;
        const b = GameState.builder;
        const site = GameState.committedSite || LANDING_ZONES[0];
        const peak = (b.resources && b.resources.peakColonists) || 1;
        const met = (b.marsProgram && b.marsProgram.launchedAtMet) || GameState.metSeconds;
        const solNum = Math.floor((b.solarHours || 0) / 24) + 1;

        if (elMarsVictoryStats) {
            elMarsVictoryStats.innerHTML = `
           <div class="env-cell">
             <span class="env-label">Launch MET</span>
             <span class="env-value">${formatMET(met)} (Sol ${solNum})</span>
           </div>
           <div class="env-cell">
             <span class="env-label">Landing Site</span>
             <span class="env-value">${site.code} · ${site.name}</span>
           </div>
           <div class="env-cell">
             <span class="env-label">Peak Population</span>
             <span class="env-value">${peak} Colonist${peak === 1 ? '' : 's'}</span>
           </div>
           <div class="env-cell">
             <span class="env-label">Rockets Chartered</span>
             <span class="env-value">${Math.max(1, GameState.rocketsChartered)} Launch${GameState.rocketsChartered === 1 ? '' : 'es'}</span>
           </div>
         `;
        }

        elMarsVictoryUi.classList.remove('is-hidden');
        requestAnimationFrame(() => elMarsVictoryUi.classList.add('is-visible'));
    }

    function closeMarsVictoryModal(silent = false) {
        if (!elMarsVictoryUi) return;
        if (!silent) AudioFX.playReturn();
        elMarsVictoryUi.classList.remove('is-visible');
        elMarsVictoryUi.classList.add('is-hidden');
    }

    let saveFlashTimer = null;

    function flashHudSaveSuccess() {
        if (saveFlashTimer) clearTimeout(saveFlashTimer);
        elBtnHudSave.textContent = 'SAVED ✓';
        elBtnHudSave.classList.add('is-saved');
        saveFlashTimer = setTimeout(() => {
            elBtnHudSave.textContent = 'SAVE';
            elBtnHudSave.classList.remove('is-saved');
            saveFlashTimer = null;
        }, 1800);
    }

    function renderResumeBanner() {
        const saved = ActiveSave.load();
        if (!saved) {
            elOrbitResumeBanner.classList.add('is-hidden');
            return;
        }
        const site = LANDING_ZONES.find((z) => z.id === saved.committedSiteId);
        if (!site) {
            elOrbitResumeBanner.classList.add('is-hidden');
            return;
        }
        const phaseInfo = PHASE_META[saved.phase] || { short: saved.phase };
        elResumePhaseTag.textContent = phaseInfo.short.toUpperCase();
        elResumeSiteTitle.textContent = `${site.code} · ${site.name}`;
        elResumeMetVal.textContent = formatMET(saved.metSeconds || 0);

        if (saved.phase === 'BASE_BUILDER' && saved.builder && saved.builder.resources) {
            const r = saved.builder.resources;
            const solNum = Math.floor((saved.builder.solarHours || 0) / 24) + 1;
            elResumeExtraVal.textContent = `SOL ${String(solNum).padStart(2, '0')} · CREW ${r.colonists}/${r.colonistCap}`;
        } else if (saved.phase === 'HUNKER_DOWN' && saved.hunker) {
            elResumeExtraVal.textContent = `ARRIVAL T-${Math.ceil(saved.hunker.hoursRemaining || 0)}H`;
        } else if (saved.phase === 'MANIFEST') {
            elResumeExtraVal.textContent =
                saved.manifest && saved.manifest.returnPhase === 'BASE_BUILDER'
                    ? 'RESUPPLY CHARTER'
                    : 'LAUNCH #1 PAYLOAD';
        } else {
            const repaired = Array.isArray(saved.prologue && saved.prologue.objects)
                ? saved.prologue.objects.filter((o) => o.repaired).length
                : 0;
            elResumeExtraVal.textContent = `EVA REBOOT ${repaired}/3`;
        }

        elOrbitResumeBanner.classList.remove('is-hidden');
    }

    function syncPhaseVisibility() {
        const phase = GameState.phase;
        elOrbitUi.classList.toggle('is-hidden', phase !== 'ORBIT_SELECT');
        elPrologueUi.classList.toggle('is-hidden', phase !== 'PROLOGUE');
        elHunkerUi.classList.toggle('is-hidden', phase !== 'HUNKER_DOWN');
        elBuilderUi.classList.toggle('is-hidden', phase !== 'BASE_BUILDER');
        elEvaBottomStack.classList.toggle('is-builder-mode', phase === 'BASE_BUILDER');

        // Clear pulse classes and emergency banners when leaving BASE_BUILDER
        elPowerMetric.classList.remove('is-crit-pulse');
        elO2Metric.classList.remove('is-o2-pulse', 'is-crit-pulse');
        elFoodMetric.classList.remove('is-food-pulse', 'is-crit-pulse');
        setHudMenuOpen(false);
        if (elBtnBuilderMilestones) {
            elBtnBuilderMilestones.classList.toggle('is-hidden', phase !== 'BASE_BUILDER');
        }
        if (elBtnBuilderComms) {
            elBtnBuilderComms.classList.toggle('is-hidden', GameState.phase !== 'BASE_BUILDER');
        }
        if (elHudSolarChip) {
            elHudSolarChip.classList.toggle('is-hidden', phase !== 'BASE_BUILDER');
        }
        if (elHudBuilderSpeedWrap) {
            elHudBuilderSpeedWrap.classList.toggle('is-hidden', phase !== 'BASE_BUILDER');
        }

        if (phase !== 'BASE_BUILDER') {
            if (elColonyO2Kpi) elColonyO2Kpi.classList.remove('is-o2-pulse');
            if (elColonyFoodKpi) elColonyFoodKpi.classList.remove('is-food-pulse');
            elPauseBanner.classList.add('is-hidden');
            elFlareBanner.classList.add('is-hidden');
            elHypoxiaBanner.classList.add('is-hidden');
            if (elHypothermiaBanner) elHypothermiaBanner.classList.add('is-hidden');
            elStarvationBanner.classList.add('is-hidden');
            elStructInspectCard.classList.add('is-hidden');
            closeMilestonesModal(true);
            closeMarsVictoryModal(true);
        }

        // Close Abort, Load & Mission Failed modals whenever switching phase cleanly
        closeAbortModal(true);
        closeLoadModal(true);
        elFailedUi.classList.remove('is-visible');
        elFailedUi.classList.add('is-hidden');
        if (!GameState.builder.lifeSupport.colonyLost || phase !== 'BASE_BUILDER') {
            elColonyFailedUi.classList.remove('is-visible');
            elColonyFailedUi.classList.add('is-hidden');
        }

        if (phase === 'ORBIT_SELECT') {
            renderResumeBanner();
        }

        if (phase === 'PROLOGUE') {
            if (isCompactViewport()) {
                panelCollapsed.eva = true;
            }
            const site = GameState.committedSite || LANDING_ZONES[0];
            elEvaSiteName.textContent = `${site.code} · ${site.name}`;
            elEvaSiteDiff.textContent = site.difficulty.toUpperCase();
            elEvaSiteDiff.className = `difficulty-label diff-${site.difficultyKey}`;
            renderEvaChecklist();
        } else {
            elContactWrap.classList.remove('is-visible');
            elContactWrap.classList.add('is-hidden');
        }

        if (phase === 'MANIFEST') {
            renderManifestScreen();
            elManifestUi.classList.remove('is-hidden');
            requestAnimationFrame(() => elManifestUi.classList.add('is-visible'));
        } else {
            elManifestUi.classList.remove('is-visible');
            elManifestUi.classList.add('is-hidden');
        }

        if (phase === 'HUNKER_DOWN') {
            if (isCompactViewport()) {
                panelCollapsed.hunkerLeft = true;
            }
            panelCollapsed.hunkerConsole = false;
            renderHunkerStaticPanel();
        }

        if (phase === 'BASE_BUILDER') {
            if (isCompactViewport()) {
                panelCollapsed.colony = true;
                panelCollapsed.colonyKits = true;
                panelCollapsed.resupply = true;
            }
            setBuildMenuOpen(false, false);
            setSurveyPopoverOpen(false);
            renderBaseBuilderStatic();
            requestAnimationFrame(() => {
                syncBuildBarScrollButtons();
                syncBuilderBottomLayout();
            });
        } else {
            setSurveyPopoverOpen(false);
            syncBuilderBottomLayout();
        }

        const isSimPhase = phase === 'BASE_BUILDER' || phase === 'HUNKER_DOWN';
        elHudMobileSim.classList.toggle('is-sim-phase', isSimPhase);
        elBtnHudMobilePause.classList.toggle('is-hidden', phase !== 'BASE_BUILDER');
        elBtnHudSave.classList.toggle('is-hidden', phase === 'ORBIT_SELECT');
        syncHudLoadButton();
        elBtnHudAbort.classList.toggle('is-hidden', phase === 'ORBIT_SELECT');
        syncCollapsiblePanels();
        syncAudioButtonLabel();
        renderHudPipeline();
    }

    function syncBuildBarScrollButtons() {
        if (!elBuildBar) return;
        const maxScroll = Math.max(0, elBuildBar.scrollWidth - elBuildBar.clientWidth);
        const hasOverflow = maxScroll > 4;
        elBtnBuildScrollLeft.classList.toggle(
            'is-hidden',
            !hasOverflow || elBuildBar.scrollLeft <= 2
        );
        elBtnBuildScrollRight.classList.toggle(
            'is-hidden',
            !hasOverflow || elBuildBar.scrollLeft >= maxScroll - 2
        );
    }

    function applyTelemetryTone(elNum, elBar, pct, isRecharging) {
        elNum.classList.remove('is-amber', 'is-crimson', 'is-emerald');
        elBar.classList.remove('is-amber', 'is-crimson', 'is-emerald');

        if (pct < 25) {
            elNum.classList.add('is-crimson');
            elBar.classList.add('is-crimson');
        } else if (pct <= 40) {
            elNum.classList.add('is-amber');
            elBar.classList.add('is-amber');
        } else if (isRecharging && pct < 99.5) {
            elNum.classList.add('is-emerald');
            elBar.classList.add('is-emerald');
        }
    }

    function applyHudTelemetryTrend(
        elMetric,
        elNum,
        elUnit,
        elBar,
        pct,
        trendDir,
        rateText,
        isDrainingActive,
        isCritical
    ) {
        const clampedPct = Math.min(100, Math.max(0, pct));
        elBar.style.width = `${clampedPct}%`;
        elUnit.textContent = rateText;

        const crit = Boolean(isCritical || clampedPct < 25);
        elNum.classList.remove('is-amber', 'is-crimson', 'is-emerald');
        elBar.classList.remove('is-amber', 'is-crimson', 'is-emerald', 'is-draining');
        elUnit.classList.remove('is-gain', 'is-drain', 'is-crit', 'is-steady');

        if (crit) {
            elNum.classList.add('is-crimson');
            elBar.classList.add('is-crimson');
            elUnit.classList.add('is-crit');
        } else if (clampedPct <= 40 && trendDir < 0) {
            elNum.classList.add('is-amber');
            elBar.classList.add('is-amber');
            elUnit.classList.add('is-drain');
        } else if (trendDir > 0) {
            elNum.classList.add('is-emerald');
            elBar.classList.add('is-emerald');
            elUnit.classList.add('is-gain');
        } else if (trendDir < 0) {
            elUnit.classList.add('is-drain');
        } else {
            elUnit.classList.add('is-steady');
        }

        if (isDrainingActive && clampedPct > 0.2) {
            elBar.classList.add('is-draining');
        }
        if (elMetric) {
            elMetric.classList.toggle('is-crit-pulse', crit);
        }
    }

    function updateLiveReadouts(timeSec) {
        elMet.textContent = formatMET(GameState.metSeconds);
        syncModalPauseBadges();

        // Auto-dismiss expired mission toast in any phase
        if (GameState.toast.visible && performance.now() > GameState.toast.expiresAt) {
            GameState.toast.visible = false;
            renderToast();
        }

        if (GameState.phase === 'PROLOGUE') {
            const astro = GameState.prologue.astronaut;
            const pwr = Math.round(astro.suitPower);
            const o2 = Math.round(astro.suitO2);

            const compact = isCompactHudWidth();
            const pwrGain = astro.isRecharging && astro.suitPower < 99.5;
            const pwrDrain = !astro.isRecharging;
            elPowerLabel.textContent = compact ? 'PWR' : 'SUIT PWR';
            elPowerVal.textContent = `${pwr}%`;
            applyHudTelemetryTrend(
                elPowerMetric,
                elPowerVal,
                elPowerUnit,
                elPowerBar,
                astro.suitPower,
                pwrGain ? 1 : pwrDrain ? -1 : 0,
                pwrGain ? '▲ CHG' : pwrDrain ? '▼ EVA' : 'NOM',
                pwrDrain,
                astro.suitPower < 25
            );

            const o2Gain = astro.isRecharging && astro.suitO2 < 99.5;
            const o2Drain = !astro.isRecharging;
            elO2Label.textContent = compact ? 'O2' : 'SUIT O2';
            elO2Val.textContent = `${o2}%`;
            applyHudTelemetryTrend(
                elO2Metric,
                elO2Val,
                elO2Unit,
                elO2Bar,
                astro.suitO2,
                o2Gain ? 1 : o2Drain ? -1 : 0,
                o2Gain ? '▲ CHG' : o2Drain ? '▼ EVA' : 'NOM',
                o2Drain,
                astro.suitO2 < 25
            );

            elFoodLabel.textContent = 'FOOD';
            elFoodVal.textContent = '100%';
            applyHudTelemetryTrend(
                elFoodMetric,
                elFoodVal,
                elFoodUnit,
                elFoodBar,
                100,
                0,
                'STBY',
                false,
                false
            );

            elEvaUmbilical.textContent = astro.isRecharging
                ? 'Umbilical linked · Recharging Suit Power & O2'
                : 'Tap ground to move · Return near Lander to recharge';
            elEvaUmbilical.style.color = astro.isRecharging
                ? 'var(--accent-cyan)'
                : 'var(--text-secondary)';

            if (GameState.prologue.scavengingDebris && GameState.prologue.debris) {
                const dBtn = elEvaList.querySelector('[data-debris="true"] .eva-obj-state');
                if (dBtn) {
                    dBtn.textContent = `${Math.round(GameState.prologue.debris.progress * 100)}%`;
                }
            }

            if (GameState.prologue.activeRepairId) {
                const activeObj = GameState.prologue.objects.find(
                    (o) => o.id === GameState.prologue.activeRepairId
                );
                if (activeObj) {
                    const btn = elEvaList.querySelector(
                        `[data-obj-id="${activeObj.id}"] .eva-obj-state`
                    );
                    if (btn) {
                        btn.textContent = `${Math.round(activeObj.progress * 100)}%`;
                    }
                }
            }
        } else if (GameState.phase === 'HUNKER_DOWN') {
            const h = GameState.hunker;
            const astro = GameState.prologue.astronaut;
            const pwr = Math.round(h.power);
            const o2 = Math.round(h.o2);

            const compact = isCompactHudWidth();
            const hunkerRunning = h.status === 'SURVIVING';
            const activePwrPct = h.astronautInside ? h.power : astro.suitPower;
            const activeO2Pct = h.astronautInside ? h.o2 : astro.suitO2;

            // Top HUD synced to Lander survival reserves (or EVA suit if outside)
            elPowerLabel.textContent = compact
                ? 'PWR'
                : h.astronautInside
                    ? 'LANDER PWR'
                    : 'SUIT PWR';
            elPowerVal.textContent = `${Math.round(activePwrPct)}%`;
            applyHudTelemetryTrend(
                elPowerMetric,
                elPowerVal,
                elPowerUnit,
                elPowerBar,
                activePwrPct,
                hunkerRunning ? -1 : 0,
                h.astronautInside
                    ? `▼ -${h.powerDrainPerHr.toFixed(1)}%/h`
                    : '▼ EVA',
                hunkerRunning,
                activePwrPct < 25 || (h.astronautInside && h.powerDrainPerHr >= 2.2)
            );

            elO2Label.textContent = compact
                ? 'O2'
                : h.astronautInside
                    ? 'LANDER O2'
                    : 'SUIT O2';
            elO2Val.textContent = `${Math.round(activeO2Pct)}%`;
            applyHudTelemetryTrend(
                elO2Metric,
                elO2Val,
                elO2Unit,
                elO2Bar,
                activeO2Pct,
                hunkerRunning ? -1 : 0,
                h.astronautInside
                    ? `▼ -${h.o2DrainPerHr.toFixed(1)}%/h`
                    : '▼ EVA',
                hunkerRunning,
                activeO2Pct < 25 || (h.astronautInside && h.o2DrainPerHr >= 1.8)
            );

            elFoodLabel.textContent = 'FOOD';
            elFoodVal.textContent = '100%';
            applyHudTelemetryTrend(
                elFoodMetric,
                elFoodVal,
                elFoodUnit,
                elFoodBar,
                100,
                0,
                'STBY',
                false,
                false
            );

            // Pulsing RETURN TO LANDER AIRLOCK warning whenever astronaut is outside
            const showAirlockWarn = !h.astronautInside && h.status === 'SURVIVING';
            elHunkerAirlockAlert.classList.toggle('is-hidden', !showAirlockWarn);
            if (showAirlockWarn) {
                elHunkerAirlockSuit.textContent = `SUIT PWR ${Math.round(astro.suitPower)}% · O2 ${Math.round(astro.suitO2)}% · TAP TO RETURN`;
            }

            // Countdown banner
            elHunkerCountdown.textContent =
                h.status === 'LANDING'
                    ? 'T-00:00 · LANDING'
                    : formatCountdown(h.hoursRemaining);
            elHunkerCountdown.classList.toggle('is-arrival', h.status === 'LANDING');

            // Active EVA task live stats (Dust Buildup & Landing Beacon)
            const dustPct = Math.round(h.panelDust);
            if (h.activeEvaTask === 'dust') {
                elHunkerDustStat.textContent = `BRUSH ${Math.round(h.brushProgress * 100)}%`;
                elHunkerDustStat.className = 'hunker-eva-task-stat is-good';
            } else {
                elHunkerDustStat.textContent = `${dustPct}% DUST`;
                elHunkerDustStat.className = `hunker-eva-task-stat ${dustPct >= 65 ? 'is-crit' : dustPct <= 15 ? 'is-good' : ''
                    }`;
            }

            if (h.beaconPlaced) {
                elHunkerBeaconStat.textContent = 'ACTIVE';
                elHunkerBeaconStat.className = 'hunker-eva-task-stat is-good';
            } else if (h.activeEvaTask === 'beacon') {
                elHunkerBeaconStat.textContent = `PLANT ${Math.round(h.beaconProgress * 100)}%`;
                elHunkerBeaconStat.className = 'hunker-eva-task-stat is-good';
            } else if (h.beaconAimMode) {
                elHunkerBeaconStat.textContent = 'TAP GROUND';
                elHunkerBeaconStat.className = 'hunker-eva-task-stat is-good';
            } else {
                elHunkerBeaconStat.textContent = 'UNPLACED';
                elHunkerBeaconStat.className = 'hunker-eva-task-stat';
            }

            // Lander console vitals
            elHunkerPwrVal.textContent = `${pwr}% (-${h.powerDrainPerHr.toFixed(2)}%/h)`;
            elHunkerPwrBar.style.width = `${h.power}%`;
            applyTelemetryTone(elHunkerPwrVal, elHunkerPwrBar, h.power, false);

            elHunkerO2Val.textContent = `${o2}% (-${h.o2DrainPerHr.toFixed(2)}%/h)`;
            elHunkerO2Bar.style.width = `${h.o2}%`;
            applyTelemetryTone(elHunkerO2Val, elHunkerO2Bar, h.o2, false);

            const tempPct = Math.max(0, Math.min(100, (h.cabinTemp / 22) * 100));
            elHunkerTempVal.textContent = `${h.cabinTemp >= 0 ? '+' : ''}${h.cabinTemp.toFixed(1)}°C`;
            elHunkerTempBar.style.width = `${tempPct}%`;
            applyTelemetryTone(
                elHunkerTempVal,
                elHunkerTempBar,
                h.cabinTemp <= 3.5 ? 12 : h.cabinTemp <= 8.0 ? 28 : 80,
                false
            );

            if (h.status === 'LANDING') {
                elHunkerStatusTag.textContent = 'POD ARRIVAL';
                elHunkerStatusTag.className = 'difficulty-label diff-standard';
            } else if (!h.astronautInside) {
                elHunkerStatusTag.textContent = 'EVA ACTIVE';
                elHunkerStatusTag.className = 'difficulty-label diff-hard';
            } else if (h.power < 20 || h.o2 < 20 || h.cabinTemp < 4.5) {
                elHunkerStatusTag.textContent = 'CRITICAL';
                elHunkerStatusTag.className = 'difficulty-label diff-brutal';
            } else if (h.power < 40 || h.o2 < 40 || h.cabinTemp < 9.0) {
                elHunkerStatusTag.textContent = 'CAUTION';
                elHunkerStatusTag.className = 'difficulty-label diff-hard';
            } else {
                elHunkerStatusTag.textContent = 'NOMINAL';
                elHunkerStatusTag.className = 'difficulty-label diff-standard';
            }

            // Sync Hunker corner pills & mobile top-bar speed button
            elPillHunkerLeftText.textContent =
                dustPct >= 65 ? `EVA · ${dustPct}% DUST` : h.beaconPlaced ? 'EVA · BEACON' : 'EVA OPS';
            elPillHunkerLeft.classList.toggle('is-warn', dustPct >= 65);

            elPillHunkerConsoleText.textContent = `LANDER ${pwr}% · ${Math.round(h.cabinTemp)}°C`;
            const hunkerCrit = h.power < 20 || h.o2 < 20 || h.cabinTemp < 4.5;
            const hunkerWarn = !hunkerCrit && (h.power < 40 || h.o2 < 40 || h.cabinTemp < 9.0);
            elPillHunkerConsole.classList.toggle('is-crit', hunkerCrit);
            elPillHunkerConsole.classList.toggle('is-warn', hunkerWarn);

            elBtnHudMobileSpeed.textContent = `${h.speed}x`;
            elBtnHudMobileSpeed.classList.toggle('is-speed-fast', h.speed > 1);
        } else if (GameState.phase === 'BASE_BUILDER') {
            const b = GameState.builder;
            const res = b.resources;
            const ls = b.lifeSupport;
            const r = b.resupply;
            const prof = BaseBuilderEngine.getProfile();

            const batPct = (res.powerStoredKwh / Math.max(1, res.powerCapacityKwh)) * 100;
            const o2Pct = (res.o2Units / Math.max(1, res.o2MaxUnits)) * 100;
            const foodPct = (res.foodUnits / Math.max(1, res.foodMaxUnits)) * 100;
            const lowO2 = o2Pct < 20;
            const lowFood = foodPct < 20;

            const compact = isCompactHudWidth();
            const isSimActive = !b.paused && !ls.colonyLost;

            // Top HUD synced to Colony Power, O2 & Food bus with live directional trends
            const pwrDir = res.powerNetKw > 0.05 ? 1 : res.powerNetKw < -0.05 ? -1 : 0;
            const pwrRateStr =
                pwrDir > 0
                    ? `▲ +${res.powerNetKw.toFixed(1)}${compact ? 'kW' : ' kW'}`
                    : pwrDir < 0
                        ? `▼ ${res.powerNetKw.toFixed(1)}${compact ? 'kW' : ' kW'}`
                        : `0.0${compact ? 'kW' : ' kW'}`;
            const pwrRunwayHrs =
                res.powerNetKw < -0.05 ? res.powerStoredKwh / Math.abs(res.powerNetKw) : Infinity;
            const pwrCrit = res.brownout || batPct < 25 || (batPct < 55 && pwrRunwayHrs < 6);
            elPowerLabel.textContent = compact ? 'PWR' : 'COLONY PWR';
            elPowerVal.textContent = `${Math.round(batPct)}%`;
            applyHudTelemetryTrend(
                elPowerMetric,
                elPowerVal,
                elPowerUnit,
                elPowerBar,
                batPct,
                pwrDir,
                pwrRateStr,
                isSimActive && (pwrDir < 0 || res.brownout),
                pwrCrit
            );

            const o2Dir = res.o2NetPerHr > 0.02 ? 1 : res.o2NetPerHr < -0.02 ? -1 : 0;
            const o2RateStr =
                o2Dir > 0
                    ? `▲ +${res.o2NetPerHr.toFixed(1)}/h`
                    : o2Dir < 0
                        ? `▼ ${res.o2NetPerHr.toFixed(1)}/h`
                        : '0.0/h';
            const o2RunwayHrs =
                res.o2NetPerHr < -0.02 ? res.o2Units / Math.abs(res.o2NetPerHr) : Infinity;
            const o2Crit = ls.hypoxiaActive || o2Pct < 25 || (o2Pct < 55 && o2RunwayHrs < 6);
            elO2Label.textContent = compact ? 'O2' : 'COLONY O2';
            elO2Val.textContent = `${Math.round(o2Pct)}%`;
            applyHudTelemetryTrend(
                elO2Metric,
                elO2Val,
                elO2Unit,
                elO2Bar,
                o2Pct,
                o2Dir,
                o2RateStr,
                isSimActive && (o2Dir < 0 || ls.hypoxiaActive),
                o2Crit
            );

            const foodDir = res.foodNetPerHr > 0.02 ? 1 : res.foodNetPerHr < -0.02 ? -1 : 0;
            const foodRateStr =
                foodDir > 0
                    ? `▲ +${res.foodNetPerHr.toFixed(1)}/h`
                    : foodDir < 0
                        ? `▼ ${res.foodNetPerHr.toFixed(1)}/h`
                        : '0.0/h';
            const foodRunwayHrs =
                res.foodNetPerHr < -0.02 ? res.foodUnits / Math.abs(res.foodNetPerHr) : Infinity;
            const foodCrit = ls.starvationActive || foodPct < 25 || (foodPct < 55 && foodRunwayHrs < 6);
            elFoodLabel.textContent = 'FOOD';
            elFoodVal.textContent = `${Math.round(foodPct)}%`;
            applyHudTelemetryTrend(
                elFoodMetric,
                elFoodVal,
                elFoodUnit,
                elFoodBar,
                foodPct,
                foodDir,
                foodRateStr,
                isSimActive && (foodDir < 0 || ls.starvationActive),
                foodCrit
            );

            // Zero O2 Hypoxia Emergency Banner (20s grace -> 10s casualty intervals)
            const showHypoxiaBanner = ls.hypoxiaActive && !ls.colonyLost;
            elHypoxiaBanner.classList.toggle('is-hidden', !showHypoxiaBanner);
            if (showHypoxiaBanner) {
                if (ls.graceRemainingSec > 0) {
                    elHypoxiaTimer.textContent = `GRACE ${formatSecClock(ls.graceRemainingSec)}`;
                    elHypoxiaSub.textContent =
                        'O2 at 0% · Crew & Sinterers halted · Restore O2 via Scrubber or Shipment';
                } else {
                    elHypoxiaTimer.textContent = `LOSS IN ${formatSecClock(ls.casualtyTimerSec)}`;
                    elHypoxiaSub.textContent = `HYPOXIA CASUALTIES ACTIVE · ${res.colonists} crew remaining · Restore O2 immediately`;
                }
            }

            // Zero Temp Hypothermia Emergency Banner (20s grace -> 10s casualty intervals)
            const showHypothermiaBanner = Boolean(ls.hypothermiaActive) && !ls.colonyLost;
            if (elHypothermiaBanner) {
                elHypothermiaBanner.classList.toggle('is-hidden', !showHypothermiaBanner);
                if (showHypothermiaBanner && elHypothermiaTimer && elHypothermiaSub) {
                    if (ls.hypothermiaGraceRemainingSec > 0) {
                        elHypothermiaTimer.textContent = `GRACE ${formatSecClock(ls.hypothermiaGraceRemainingSec)}`;
                        elHypothermiaSub.textContent =
                            'Cabin at 0.0°C · Heaters offline · Restore bus power or engage Safe Mode immediately';
                    } else {
                        elHypothermiaTimer.textContent = `LOSS IN ${formatSecClock(ls.hypothermiaCasualtyTimerSec)}`;
                        elHypothermiaSub.textContent = `HYPOTHERMIA CASUALTIES ACTIVE · ${res.colonists} crew remaining · Restore power immediately`;
                    }
                }
            }

            // Zero Food Starvation Emergency Banner (30s grace -> 15s casualty intervals)
            const showStarveBanner = ls.starvationActive && !ls.colonyLost;
            elStarvationBanner.classList.toggle('is-hidden', !showStarveBanner);
            if (showStarveBanner) {
                if (ls.starvationGraceRemainingSec > 0) {
                    elStarvationTimer.textContent = `GRACE ${formatSecClock(ls.starvationGraceRemainingSec)}`;
                    elStarvationSub.textContent =
                        'Food at 0% · Colony production slowed −50% · Build Hydroponics or ship MRE Crates';
                } else {
                    elStarvationTimer.textContent = `LOSS IN ${formatSecClock(ls.starvationCasualtyTimerSec)}`;
                    elStarvationSub.textContent = `STARVATION CASUALTIES ACTIVE · ${res.colonists} crew remaining · Restore Food immediately`;
                }
            }

            // Solar Flare (CME) Warning, Active Storm & Safe Mode Reminder Banner + Colony HUD Weather Box
            const sf = b.solarFlare;
            const commsBlackout = Boolean(sf && sf.state === 'ACTIVE');
            const botAway = !BaseBuilderEngine.isBotInSafeZone();
            const hazardDirector = b.hazardDirector;
            const micrometeoriteAlert = Boolean(
                hazardDirector &&
                    hazardDirector.micrometeoriteAlertRemainingSec > 0 &&
                    hazardDirector.lastMicrometeorite
            );

            if (sf && !ls.colonyLost) {
                elFlareBanner.classList.remove('is-active', 'is-reminder');
                elBtnFlareSafemode.classList.remove('is-hidden');
                if (sf.state === 'WARNING') {
                    elFlareBanner.classList.remove('is-hidden');
                    elFlareBannerTitle.textContent = `SOLAR FLARE DETECTED — CME IMPACT IN ${formatSecClock(sf.phaseRemainingSec)}`;
                    elFlareBannerSub.textContent = sf.safeModeEnabled
                        ? `SAFE MODE ENGAGED · Production buses shielded (Solar −70%, Sinterers halted)${botAway ? ' · Recall SRV-02!' : ''}`
                        : `Unshielded production modules & remote SRV-02 at risk! Engage Safe Mode before impact.`;
                    elBtnFlareSafemode.textContent = sf.safeModeEnabled
                        ? 'SAFE MODE: ON · SHIELDED'
                        : 'SAFE MODE / SHIELD GRID';
                    elBtnFlareSafemode.classList.toggle('is-shielded', sf.safeModeEnabled);
                    elBtnFlareRecall.classList.toggle('is-hidden', !botAway || b.surveyBot.radiationFault);
                } else if (sf.state === 'ACTIVE') {
                    elFlareBanner.classList.remove('is-hidden');
                    elFlareBanner.classList.add('is-active');
                    elFlareBannerTitle.textContent = `SOLAR STORM ACTIVE — RADIATION BLACKOUT ${formatSecClock(sf.phaseRemainingSec)}`;
                    elFlareBannerSub.textContent = sf.safeModeEnabled
                        ? 'Comms Blackout (Resupply paused) · Safe Mode shielding grid (Solar −70%, Sinterers halted)'
                        : `Comms Blackout (Resupply paused)${sf.damagedCount > 0 ? ` · ${sf.damagedCount} damaged module${sf.damagedCount > 1 ? 's' : ''} offline` : ' · Grid unshielded'}`;
                    elBtnFlareSafemode.textContent = sf.safeModeEnabled
                        ? 'SAFE MODE: ON · SHIELDED'
                        : 'SAFE MODE / SHIELD GRID';
                    elBtnFlareSafemode.classList.toggle('is-shielded', sf.safeModeEnabled);
                    elBtnFlareRecall.classList.add('is-hidden');
                } else if (micrometeoriteAlert) {
                    const impact = hazardDirector.lastMicrometeorite;
                    const impactSpec = BUILD_CATALOG[impact.structureType];
                    const conditionPct = Math.max(
                        0,
                        Math.min(100, Math.round(impact.condition))
                    );
                    elFlareBanner.classList.remove('is-hidden');
                    elFlareBannerTitle.textContent =
                        `MICROMETEORITE IMPACT · ${impactSpec ? impactSpec.name.toUpperCase() : 'STRUCTURE'} [${BaseBuilderEngine.coordCode(impact.col, impact.row)}]`;
                    elFlareBannerSub.textContent = impact.tripped
                        ? `LOCAL BREAKER TRIPPED · ${conditionPct}% CONDITION${impact.evacuatedRovers ? ` · ${impact.evacuatedRovers} rover${impact.evacuatedRovers === 1 ? '' : 's'} evacuated` : ''} · Manual repair available.`
                        : `${conditionPct}% STRUCTURAL CONDITION · Localized damage; colony operations continue.`;
                    elBtnFlareSafemode.classList.remove('is-shielded');
                    elBtnFlareSafemode.classList.add('is-hidden');
                    elBtnFlareRecall.classList.add('is-hidden');
                } else if (sf.safeModeEnabled) {
                    elFlareBanner.classList.remove('is-hidden');
                    elFlareBanner.classList.add('is-reminder');
                    elFlareBannerTitle.textContent = 'SOLAR WEATHER NOMINAL — STAND DOWN SAFE MODE';
                    elFlareBannerSub.textContent =
                        'Drawing −1.5 kW shield power · Solar −70% · Sinterers halted · Rovers locked & SRV-02 recharge paused.';
                    elBtnFlareSafemode.textContent = 'STAND DOWN SAFE MODE';
                    elBtnFlareSafemode.classList.add('is-shielded');
                    elBtnFlareRecall.classList.add('is-hidden');
                } else {
                    elFlareBanner.classList.add('is-hidden');
                }

                // Sync Colony Panel Solar Weather & Grid Shield box
                elColonyWeatherBox.classList.toggle(
                    'is-warning',
                    sf.state === 'WARNING' || micrometeoriteAlert
                );
                elColonyWeatherBox.classList.toggle('is-active', sf.state === 'ACTIVE');
                elColonyWeatherBox.classList.toggle('is-shielded', sf.safeModeEnabled);
                elColonyWeatherVal.classList.toggle(
                    'is-warning',
                    sf.state === 'WARNING' || micrometeoriteAlert
                );
                elColonyWeatherVal.classList.toggle('is-active', sf.state === 'ACTIVE');
                if (sf.state === 'WARNING') {
                    elColonyWeatherVal.textContent = `CME ${formatSecClock(sf.phaseRemainingSec)}`;
                } else if (sf.state === 'ACTIVE') {
                    elColonyWeatherVal.textContent = `STORM ${formatSecClock(sf.phaseRemainingSec)}`;
                } else {
                    elColonyWeatherVal.textContent = micrometeoriteAlert
                        ? 'MICROMETEORITE'
                        : sf.damagedCount > 0
                        ? `CLEAR · ${sf.damagedCount} DAMAGE`
                        : 'NOMINAL';
                }
                elBtnHudSafemode.classList.toggle('is-on', sf.safeModeEnabled);
                elBtnHudSafemode.classList.toggle('is-urgent', sf.state === 'WARNING' || sf.state === 'ACTIVE');
                elHudSafemodeState.textContent = sf.safeModeEnabled ? 'ON' : 'OFF';
                const polarSite = BaseBuilderEngine.getProfile().cycleMode === 'polar';
                const nightReason = polarSite
                    ? 'Unavailable at polar sites: there is no lunar night.'
                    : !b.isNight
                        ? 'Unavailable during daylight; requires lunar night.'
                        : sf.state !== 'CLEAR'
                            ? 'Requires CLEAR solar weather; use Safe Mode during solar alerts.'
                            : 'Sheds non-essential loads; Safe Mode will be switched off.';
                elBtnHudNightmode.disabled = !b.nightModeEnabled && (polarSite || !b.isNight || sf.state !== 'CLEAR');
                elNightModeControl.title = nightReason;
                elBtnHudNightmode.title = nightReason;
                elBtnHudNightmode.classList.toggle('is-on', b.nightModeEnabled);
                elBtnHudNightmode.setAttribute('aria-pressed', String(b.nightModeEnabled));
                elHudNightmodeState.textContent = b.nightModeEnabled ? 'ON' : 'OFF';
                elColonyNightSub.classList.toggle('is-unshielded', b.nightModeEnabled);
                elColonyNightSub.textContent = b.nightModeEnabled
                    ? 'SHIELDS DOWN · Sinterers, relay, landing pad, maintenance dispatch, launch complex & cryopump paused.'
                    : nightReason;
                elColonyShieldSub.textContent = b.nightModeEnabled
                    ? 'Unshielded: use Safe Mode for CME protection.'
                    : sf.safeModeEnabled
                    ? 'Shield ON (−1.5 kW): Solar −70%, Sinterers halted, rovers locked & SRV-02 recharge paused.'
                    : sf.damagedCount > 0
                        ? `${sf.damagedCount} damaged module${sf.damagedCount > 1 ? 's' : ''} offline — tap the wrench on the map to repair.`
                        : 'Shields production from CME surges (−1.5 kW, Solar −70%, halts Sinterers & locks rovers).';
            }

            // Keep Top-Center Phase 4 Toast cleanly positioned below HUD & active alert banners
            syncBuilderToastTop();

            // Top-Left Colony Telemetry KPIs
            const habCount = b.structures.filter((s) => s.type === 'habitat').length;
            const openBeds = Math.max(0, res.colonistCap - res.colonists);
            elColonyCrewVal.textContent = `${res.colonists} / ${res.colonistCap}`;
            elColonyCrewVal.style.color = ls.hypoxiaActive
                ? 'var(--accent-crimson)'
                : ls.starvationActive
                    ? 'var(--accent-amber)'
                    : 'var(--text-primary)';
            elColonyCrewSub.textContent = ls.hypoxiaActive
                ? 'Halted · Hypoxia'
                : ls.starvationActive
                    ? 'Starving (−50% work)'
                    : openBeds > 0
                        ? `${openBeds} Open Bed${openBeds === 1 ? '' : 's'} (Ship Crew)`
                        : habCount > 0
                            ? `${habCount} Hab${habCount > 1 ? 's' : ''} · Beds Full`
                            : 'Lander Quarters';

            if (elColonyStaffRow && elColonyStaffVal) {
                const staffCap = res.staffCap || Math.max(3, res.colonists * 3);
                const staffed = res.staffedModules || 0;
                const staffable = res.staffableModules || 0;
                const understaffed = res.understaffedCount || 0;
                elColonyStaffRow.classList.toggle('is-over', understaffed > 0);
                elColonyStaffVal.textContent =
                    understaffed > 0
                        ? `STAFFED: ${staffed}/${staffCap} MODULES · ${understaffed} NEED CREW`
                        : `STAFFED: ${staffable}/${staffCap} MODULES`;
            }

            const regCap = res.regolithCap || 250;
            elColonyRegolithVal.textContent = `${res.regolith.toFixed(0)} / ${regCap} t`;
            elColonyRegolithVal.style.color = res.regolithFull ? 'var(--accent-amber)' : '';
            elColonyRegolithSub.textContent = res.regolithFull
                ? 'FULL · BUILD SILO'
                : ls.hypoxiaActive
                    ? 'Halted (0% O2)'
                    : sf && sf.safeModeEnabled
                        ? 'Halted (Safe Mode)'
                        : b.nightModeEnabled
                            ? 'Halted (Night Mode)'
                        : res.brownout
                            ? 'Sinterers Paused'
                            : ls.starvationActive
                                ? `+${res.regolithPerHr.toFixed(1)} t/h (−50%)`
                                : `+${res.regolithPerHr.toFixed(1)} t/h`;

            if (elColonyIceVal && elColonyIceSub) {
                const iceCap = res.iceCap || 120;
                elColonyIceVal.textContent = `${(res.ice || 0).toFixed(0)} / ${iceCap} t`;
                elColonyIceVal.style.color = res.iceFull ? 'var(--accent-amber)' : '';
                elColonyIceSub.textContent = res.iceFull
                    ? 'FULL · BUILD WATER TANK'
                    : ls.hypoxiaActive
                        ? 'Halted (0% O2)'
                        : res.brownout
                            ? 'Extractors Paused'
                            : `+${(res.icePerHr || 0).toFixed(1)} t/h gross`;
            }

            const elColonyWaterKpi = document.getElementById('colony-water-kpi');
            const elColonyWaterVal = document.getElementById('colony-water-val');
            const elColonyWaterSub = document.getElementById('colony-water-sub');
            if (elColonyWaterVal && elColonyWaterSub) {
                const wVal = Number(res.water) || 0;
                const wCap = res.waterCap || 100;
                const wRate = Number(res.waterNetPerHr) || 0;
                const waterDryPenaltyActive = wVal <= 0.05 && wRate < 0;
                elColonyWaterVal.textContent = `${wVal.toFixed(0)} / ${wCap} t`;
                if (wVal <= 0.1) {
                    elColonyWaterVal.style.color = 'var(--accent-crimson)';
                    elColonyWaterSub.textContent = waterDryPenaltyActive
                        ? 'DRY · −50% AG OUTPUT'
                        : wVal <= 0.05
                            ? 'DRY'
                            : 'LOW';
                    if (elColonyWaterKpi) elColonyWaterKpi.style.borderColor = 'rgba(244, 63, 94, 0.7)';
                } else if (res.waterFull) {
                    elColonyWaterVal.style.color = '#38bdf8';
                    elColonyWaterSub.textContent = 'FULL · TANK NOMINAL';
                    if (elColonyWaterKpi) elColonyWaterKpi.style.borderColor = '';
                } else {
                    elColonyWaterVal.style.color = wVal < 20 ? 'var(--accent-amber)' : '#7dd3fc';
                    elColonyWaterSub.textContent = `${wRate >= 0 ? '+' : ''}${wRate.toFixed(1)} t/h (ICE MELT)`;
                    if (elColonyWaterKpi) elColonyWaterKpi.style.borderColor = '';
                }
            }

            elColonyPwrNet.textContent = `${res.powerNetKw >= 0 ? '+' : ''}${res.powerNetKw.toFixed(1)} kW`;
            elColonyPwrNet.style.color = res.brownout
                ? 'var(--accent-crimson)'
                : res.powerNetKw < 0
                    ? 'var(--accent-amber)'
                    : 'var(--accent-cyan)';
            const twilightOrNightLabel = b.isNight ? ' · +25% NIGHT' : ' · +25% TWILIGHT';
            elColonyPwrBat.textContent = `${res.powerStoredKwh.toFixed(0)} / ${res.powerCapacityKwh} kWh${res.nightEscalationActive ? twilightOrNightLabel : ''
                }`;

            if (b.selectedStructureId || b.selectedTile) {
                renderStructureInspector();
            }
            if (!elMilestonesUi.classList.contains('is-hidden')) {
                renderMilestonesModal();
            }

            if (elColonyO2Kpi && elColonyO2Val && elColonyO2Sub) {
                elColonyO2Kpi.classList.toggle('is-o2-pulse', lowO2);
                elColonyO2Val.textContent = `${Math.round(o2Pct)}%`;
                elColonyO2Val.style.color =
                    o2Pct < 20
                        ? 'var(--accent-crimson)'
                        : o2Pct <= 40
                            ? 'var(--accent-amber)'
                            : 'var(--text-primary)';
                elColonyO2Sub.textContent = ls.hypoxiaActive
                    ? '0% · HYPOXIA ALERT'
                    : `${res.o2NetPerHr >= 0 ? '+' : ''}${res.o2NetPerHr.toFixed(1)} u/h`;
            }
            if (tempValEl && tempSubEl) {
                const tempC =
                    typeof b.resources.habitatTempC === 'number' ? b.resources.habitatTempC : 20.0;
                const rate =
                    typeof b.resources.tempRatePerHr === 'number' ? b.resources.tempRatePerHr : 0;

                tempValEl.textContent = `${tempC.toFixed(1)}°C`;

                if (b.lifeSupport.hypothermiaActive || tempC <= 0.05) {
                    tempSubEl.textContent = 'HYPOTHERMIA';
                    tempValEl.style.color = '#f43f5e';
                    tempSubEl.style.color = '#fda4af';
                    if (tempKpiEl) tempKpiEl.style.borderColor = 'rgba(244, 63, 94, 0.75)';
                } else if (tempC < 10.0 || b.resources.brownout) {
                    const sign = rate > 0 ? '+' : '';
                    tempSubEl.textContent =
                        rate !== 0 ? `${sign}${rate.toFixed(1)}°C/h` : 'HEATERS OFF';
                    tempValEl.style.color = tempC < 7.0 ? '#7dd3fc' : '#fbbf24';
                    tempSubEl.style.color = tempC < 7.0 ? '#bae6fd' : '#fde68a';
                    if (tempKpiEl) {
                        tempKpiEl.style.borderColor =
                            tempC < 7.0 ? 'rgba(125, 211, 252, 0.7)' : 'rgba(245, 158, 11, 0.65)';
                    }
                } else if (rate > 0.05) {
                    tempSubEl.textContent = `+${rate.toFixed(1)}°C/h`;
                    tempValEl.style.color = '#34d399';
                    tempSubEl.style.color = '#6ee7b7';
                    if (tempKpiEl) tempKpiEl.style.borderColor = '';
                } else {
                    tempSubEl.textContent = 'NOMINAL';
                    tempValEl.style.color = '';
                    tempSubEl.style.color = '';
                    if (tempKpiEl) tempKpiEl.style.borderColor = '';
                }
            }


            if (elColonyFoodKpi && elColonyFoodVal && elColonyFoodSub) {
                elColonyFoodKpi.classList.toggle('is-food-pulse', lowFood);
                elColonyFoodVal.textContent = `${Math.round(foodPct)}%`;
                elColonyFoodVal.style.color =
                    foodPct < 20
                        ? 'var(--accent-crimson)'
                        : foodPct <= 40
                            ? 'var(--accent-amber)'
                            : 'var(--text-primary)';
                elColonyFoodSub.textContent = ls.starvationActive
                    ? '0% · STARVATION'
                    : `${res.foodNetPerHr >= 0 ? '+' : ''}${res.foodNetPerHr.toFixed(1)} u/h`;
            }

            if (elColonyPropVal && elColonyPropSub) {
                const propT = typeof res.propellant === 'number' ? res.propellant : 0;
                const propRate =
                    typeof res.propellantNetPerHr === 'number' ? res.propellantNetPerHr : 0;
                const propCap = res.propellantCap || 250;
                elColonyPropVal.textContent = `${propT.toFixed(0)} / ${propCap} t`;
                if (res.propellantFull) {
                    elColonyPropSub.textContent = 'FULL · BUILD O2 TANK';
                    elColonyPropVal.style.color = 'var(--accent-amber)';
                    elColonyPropSub.style.color = 'var(--accent-amber)';
                    if (elColonyPropKpi) elColonyPropKpi.style.borderColor = 'rgba(245, 158, 11, 0.55)';
                } else if (propRate > 0) {
                    elColonyPropSub.textContent = `+${propRate.toFixed(1)} t/h LH2·LOX`;
                    elColonyPropVal.style.color = '#38bdf8';
                    elColonyPropSub.style.color = '#7dd3fc';
                    if (elColonyPropKpi) elColonyPropKpi.style.borderColor = 'rgba(56, 189, 248, 0.5)';
                } else {
                    elColonyPropSub.textContent =
                        (res.ice || 0) <= 0.05 ? 'NO ICE FEED' : 'NEED SCRUBBER';
                    elColonyPropVal.style.color = '';
                    elColonyPropSub.style.color = '';
                    if (elColonyPropKpi) elColonyPropKpi.style.borderColor = '';
                }
            }

            if (elBtnCraftCargo) {
                const owned = (b.cargoRover && b.cargoRover.count) || 0;
                const bayCap = (b.cargoRover && b.cargoRover.bayCap) || 1;
                const baysFull = owned >= bayCap;
                const canCraft = !baysFull && (b.inventory.botParts || 0) >= 2 && (res.regolith || 0) >= 25;
                elBtnCraftCargo.textContent = baysFull
                    ? `BAYS FULL (${owned}/${bayCap}) · BUILD ROVER GARAGE`
                    : `ASSEMBLE CRG-${String(owned + 1).padStart(2, '0')} (${owned}/${bayCap} BAYS · 2 PARTS · 25t)`;
                elBtnCraftCargo.disabled = !canCraft || ls.colonyLost;
            }

            if (elBtnUpgradeFleet) {
                const tier = b.roverUpgradeTier || 0;
                if (tier >= 2) {
                    elBtnUpgradeFleet.textContent = 'ROVER FLEET · MAX SPEC (MK III)';
                    elBtnUpgradeFleet.disabled = true;
                } else {
                    const nextMk = tier === 0 ? 'MK II' : 'MK III';
                    const canUpgrade = (b.inventory.botParts || 0) >= 1 && (res.regolith || 0) >= 10;
                    elBtnUpgradeFleet.textContent = `UPGRADE FLEET ${nextMk} (1 PART · 10t)`;
                    elBtnUpgradeFleet.disabled = !canUpgrade || ls.colonyLost;
                }
            }

            // Solar Cycle readout
            const solNum = Math.floor(b.solarHours / 24) + 1;
            const solHr = Math.floor(b.solarHours % 24);
            const solarPct = Math.round(b.solarFactor * 100);
            elColonySolarPhase.textContent = b.isNight
                ? `NIGHT · 0%`
                : sf && sf.safeModeEnabled
                    ? `SHIELD · ${solarPct}%`
                    : `DAY · ${solarPct}%`;
            elColonySolarDay.textContent = `SOL ${String(solNum).padStart(2, '0')} · ${String(solHr).padStart(2, '0')}:00`;
            elColonySolarDay.classList.toggle('is-night', b.isNight);
            elColonySolarBar.style.width = `${solarPct}%`;
            elColonySolarBar.classList.toggle('is-night', b.isNight);

            // Top-Right Earth Resupply Window readout (ALIGNING -> OPEN -> IN_TRANSIT, paused on CME Blackout)
            elResupplyDeliveryCount.textContent = `POD #${String(r.deliveryCount).padStart(2, '0')} LANDED`;

            if (commsBlackout) {
                elResupplyBadge.textContent = 'BLACKOUT';
                elResupplyBadge.className = 'difficulty-label diff-brutal';
                elResupplyClock.textContent = `CME ${formatSecClock(sf.phaseRemainingSec)}`;
                elResupplyClock.className = 'resupply-clock is-closing';
                const stormPct =
                    ((sf.phaseDurationSec - sf.phaseRemainingSec) / Math.max(1, sf.phaseDurationSec)) * 100;
                elResupplyBar.style.width = `${Math.min(100, Math.max(0, stormPct))}%`;
                elResupplyBar.className = 'resupply-bar-fill is-closing';
                elResupplySub.textContent =
                    'Solar radiation comms blackout — Earth resupply window paused until storm clears.';
                elBtnCharterResupply.disabled = true;
                elBtnCharterResupply.textContent = 'COMMS BLACKOUT — CME';
            } else if (r.state === 'IN_TRANSIT') {
                const isLanding = r.transitRemainingSec <= 0;
                const progress = isLanding
                    ? 100
                    : ((r.transitDurationSec - r.transitRemainingSec) / Math.max(1, r.transitDurationSec)) * 100;
                elResupplyBadge.textContent = b.paused ? 'PAUSED' : isLanding ? 'LANDING' : 'INBOUND';
                elResupplyBadge.className = 'difficulty-label diff-hard';
                elResupplyClock.textContent = isLanding
                    ? 'TOUCHDOWN'
                    : formatSecClock(r.transitRemainingSec);
                elResupplyClock.className = 'resupply-clock is-inbound';
                elResupplyBar.style.width = `${Math.min(100, Math.max(0, progress))}%`;
                elResupplyBar.className = 'resupply-bar-fill is-inbound';
                elResupplySub.textContent = b.paused
                    ? 'Simulation paused — pod descent held while planning.'
                    : isLanding
                        ? 'Retro-burn engaged over Drop Zone. Unpacking cargo...'
                        : 'Chartered Earth supply pod in trans-lunar descent.';
                elBtnCharterResupply.disabled = true;
                elBtnCharterResupply.textContent = isLanding ? 'POD LANDING...' : 'POD IN TRANSIT...';
            } else if (r.state === 'OPEN') {
                const pct = (r.timeRemainingSec / Math.max(1, r.openDurationSec)) * 100;
                const isClosing = r.timeRemainingSec <= 10;
                elResupplyBadge.textContent = b.paused ? 'PAUSED' : isClosing ? 'CLOSING' : 'WINDOW OPEN';
                elResupplyBadge.className = isClosing
                    ? 'difficulty-label diff-hard'
                    : 'difficulty-label diff-standard';
                elResupplyClock.textContent = `CLOSES IN ${formatSecClock(r.timeRemainingSec)}`;
                elResupplyClock.className = `resupply-clock ${isClosing ? 'is-closing' : 'is-open'}`;
                elResupplyBar.style.width = `${Math.min(100, Math.max(0, pct))}%`;
                elResupplyBar.className = `resupply-bar-fill ${isClosing ? 'is-closing' : 'is-open'}`;
                elResupplySub.textContent = b.paused
                    ? 'Launch window open — you may still charter a rocket while paused.'
                    : 'Launch window active! Charter before alignment closes or wait for next orbit.';
                elBtnCharterResupply.disabled = false;
                elBtnCharterResupply.textContent = 'CHARTER RESUPPLY ROCKET';
            } else {
                const pct =
                    ((r.alignDurationSec - r.timeRemainingSec) / Math.max(1, r.alignDurationSec)) * 100;
                elResupplyBadge.textContent = b.paused ? 'PAUSED' : 'ALIGNING';
                elResupplyBadge.className = 'difficulty-label diff-standard';
                elResupplyClock.textContent = formatSecClock(r.timeRemainingSec);
                elResupplyClock.className = 'resupply-clock';
                elResupplyBar.style.width = `${Math.min(100, Math.max(0, pct))}%`;
                elResupplyBar.className = 'resupply-bar-fill';
                elResupplySub.textContent = b.paused
                    ? 'Simulation paused — orbital alignment timer held while planning.'
                    : 'Orbital launch alignment in progress. Prepare cargo priorities.';
                elBtnCharterResupply.disabled = true;
                elBtnCharterResupply.textContent = `ALIGNING ${formatSecClock(r.timeRemainingSec)}`;
            }

            // Sync Collapsed Corner Pills & Compact Mobile Top-Bar Pause/Speed
            elPillColonyText.textContent = `HUD · ${res.colonists}/${res.colonistCap} · ${Math.floor(res.regolith)}t`;
            const colonyCrit = ls.hypoxiaActive || res.brownout;
            const colonyWarn =
                !colonyCrit &&
                (lowO2 ||
                    lowFood ||
                    ls.starvationActive ||
                    (res.understaffedCount || 0) > 0 ||
                    (sf && (sf.state !== 'CLEAR' || sf.damagedCount > 0 || sf.safeModeEnabled)));
            elPillColony.classList.toggle('is-crit', colonyCrit);
            elPillColony.classList.toggle('is-warn', colonyWarn);

            elPillResupply.classList.remove('is-open', 'is-warn');
            if (commsBlackout) {
                elPillResupplyText.textContent = `BLACKOUT ${formatSecClock(sf.phaseRemainingSec)}`;
                elPillResupply.classList.add('is-warn');
            } else if (r.state === 'IN_TRANSIT') {
                elPillResupplyText.textContent =
                    r.transitRemainingSec <= 0
                        ? 'POD LANDING'
                        : `POD ${formatSecClock(r.transitRemainingSec)}`;
                elPillResupply.classList.add('is-warn');
            } else if (r.state === 'OPEN') {
                elPillResupplyText.textContent = `RESUPPLY OPEN ${formatSecClock(r.timeRemainingSec)}`;
                elPillResupply.classList.add(r.timeRemainingSec <= 10 ? 'is-warn' : 'is-open');
            } else {
                elPillResupplyText.textContent = `RESUPPLY ${formatSecClock(r.timeRemainingSec)}`;
            }

            elBtnHudMobilePause.textContent = b.paused ? '▶' : '⏸';
            elBtnHudMobilePause.classList.toggle('is-paused', b.paused);
            elBtnHudMobileSpeed.textContent = `${b.speed}x`;
            elBtnHudMobileSpeed.classList.toggle('is-speed-fast', !b.paused && b.speed > 1);

            // Keep Build Bar affordability live as regolith accumulates
            renderBaseBuilderStatic();
        } else {
            const isColonyCharter =
                GameState.phase === 'MANIFEST' &&
                GameState.manifest.returnPhase === 'BASE_BUILDER';

            // Live open-window countdown (or CME Comms Blackout notice) inside Manifest header during recurring colony charters
            if (isColonyCharter && GameState.builder.resupply.state === 'OPEN') {
                const sfM = GameState.builder.solarFlare;
                const pauseTag = GameState.builder.paused ? ' · SIM PAUSED' : '';
                if (sfM && sfM.state === 'ACTIVE') {
                    elManifestKicker.textContent = `COMMS BLACKOUT · CME STORM ${formatSecClock(sfM.phaseRemainingSec)} (WINDOW PAUSED)`;
                    renderManifestTotals();
                } else {
                    elManifestKicker.textContent = `COLONY RESUPPLY CHARTER · WINDOW CLOSES IN ${formatSecClock(GameState.builder.resupply.timeRemainingSec)}${pauseTag}`;
                    if (elBtnLockLaunch.textContent === 'COMMS BLACKOUT — CME STORM') {
                        elBtnLockLaunch.textContent = 'CHARTER RESUPPLY ROCKET';
                        renderManifestTotals();
                    } else {
                        renderManifestFlightDirectorAdvisory();
                    }
                }
            }

            if (!isColonyCharter) {
                // Orbital / Launch #1 pre-colony bus telemetry
                const powerNow = 12.4 + Math.sin(timeSec * 0.7) * 0.14;
                const powerPct = (powerNow / GameState.telemetry.powerMaxKw) * 100;

                elPowerLabel.textContent = 'PWR';
                elPowerVal.textContent = `${powerNow.toFixed(1)}`;
                applyHudTelemetryTrend(
                    elPowerMetric,
                    elPowerVal,
                    elPowerUnit,
                    elPowerBar,
                    powerPct,
                    0,
                    '/ 15.0 kW',
                    false,
                    false
                );

                const o2Now = Math.max(
                    95.0,
                    99.4 - GameState.metSeconds * 0.0002 + Math.cos(timeSec * 0.4) * 0.03
                );
                elO2Label.textContent = 'O2';
                elO2Val.textContent = `${o2Now.toFixed(1)}%`;
                applyHudTelemetryTrend(
                    elO2Metric,
                    elO2Val,
                    elO2Unit,
                    elO2Bar,
                    o2Now,
                    0,
                    `${GameState.telemetry.o2Hours}h`,
                    false,
                    false
                );

                elFoodLabel.textContent = 'FOOD';
                elFoodVal.textContent = '100%';
                applyHudTelemetryTrend(
                    elFoodMetric,
                    elFoodVal,
                    elFoodUnit,
                    elFoodBar,
                    100,
                    0,
                    'STBY',
                    false,
                    false
                );
            }

            if (
                GameState.orbit.cursorLatDeg !== null &&
                GameState.orbit.cursorLonDeg !== null
            ) {
                const coords = formatLatLon(
                    GameState.orbit.cursorLatDeg,
                    GameState.orbit.cursorLonDeg
                );
                const crater = GameState.orbit.hoverCrater;
                if (crater) {
                    elCursorCoords.textContent =
                        window.innerWidth <= 820
                            ? `${crater.name.toUpperCase()} · ${crater.diameterKm}KM`
                            : `${coords} · ${crater.name.toUpperCase()} (${crater.diameterKm} KM)`;
                } else {
                    elCursorCoords.textContent = coords;
                }
            } else {
                elCursorCoords.textContent = '---° · ---°';
            }
        }

        const manifestCloseX = document.getElementById('btn-manifest-close-x');
        if (manifestCloseX) {
            const canReturn = GameState.manifest.returnPhase === 'BASE_BUILDER';
            manifestCloseX.classList.toggle('is-hidden', !canReturn);
        }


    }

    // Wire controls
    elBtnAutoRotate.addEventListener('click', () => {
        GameState.orbit.autoRotate = !GameState.orbit.autoRotate;
        if (GameState.orbit.autoRotate) GameState.orbit.slewTargetLon = null;
        AudioFX.playHover();
        syncOrbitButtons();
    });

    elBtnGrid.addEventListener('click', () => {
        GameState.orbit.showGraticule = !GameState.orbit.showGraticule;
        AudioFX.playHover();
        syncOrbitButtons();
    });

    elBtnResetView.addEventListener('click', () => {
        AudioFX.playHover();
        OrbitRenderer.resetOrbitView();
    });

    elBtnOrbitArchive.addEventListener('click', openArchiveModal);
    elBtnFailedArchive.addEventListener('click', openArchiveModal);
    elBtnColonyArchive.addEventListener('click', openArchiveModal);
    elBtnBuilderMilestones.addEventListener('click', openMilestonesModal);
    elBtnMilestonesClose.addEventListener('click', () => closeMilestonesModal(false));
    elMilestonesUi.addEventListener('click', (e) => {
        if (e.target === elMilestonesUi) closeMilestonesModal(false);
    });
    elMilestonesList.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action="expand-perimeter"]');
        if (!btn) return;
        if (BaseBuilderEngine.expandPerimeter()) {
            closeMilestonesModal(true);
        }
    });

    elBtnStructInspectClose.addEventListener('click', () => {
        AudioFX.playReturn();
        BaseBuilderEngine.selectStructure(null);
    });
    elBtnStructRepair.addEventListener('click', () => {
        if (GameState.builder.selectedStructureId) {
            BaseBuilderEngine.repairStructureCondition(GameState.builder.selectedStructureId);
        }
    });
    elBtnStructExpand.addEventListener('click', () => {
        BaseBuilderEngine.expandPerimeter();
    });
    elBtnTilePrep.addEventListener('click', () => {
        if (GameState.builder.selectedTile) {
            const { col, row } = GameState.builder.selectedTile;
            const crInfo = BaseBuilderEngine.getCraterGradeInfo(col, row);
            if (crInfo && crInfo.crater && !crInfo.crater.graded) {
                BaseBuilderEngine.startCraterGrading(col, row);
            } else {
                BaseBuilderEngine.startSitePrep(col, row);
            }
        }
    });

    if (elBtnMtvStage) {
        elBtnMtvStage.addEventListener('click', () => {
            BaseBuilderEngine.advanceMarsStage();
        });
    }
    if (elBtnMtvFuel) {
        elBtnMtvFuel.addEventListener('click', () => {
            BaseBuilderEngine.toggleMarsFueling();
        });
    }
    if (elBtnMtvLaunch) {
        elBtnMtvLaunch.addEventListener('click', () => {
            BaseBuilderEngine.launchMarsShip();
        });
    }
    if (elBtnVictoryContinue) {
        elBtnVictoryContinue.addEventListener('click', () => {
            closeMarsVictoryModal(false);
        });
    }
    if (elBtnVictoryArchive) {
        elBtnVictoryArchive.addEventListener('click', () => {
            closeMarsVictoryModal(true);
            openArchiveModal();
        });
    }
    if (elMarsVictoryUi) {
        elMarsVictoryUi.addEventListener('click', (e) => {
            if (e.target === elMarsVictoryUi) closeMarsVictoryModal(false);
        });
    }

    elBtnBuilderArchive.addEventListener('click', openArchiveModal);
    if (elBtnBuilderFeedback) {
        elBtnBuilderFeedback.addEventListener('click', openFeedbackModal);
    }
    if (elBtnColonyFeedback) {
        elBtnColonyFeedback.addEventListener('click', openFeedbackModal);
    }
    elFeedbackCatBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            AudioFX.playSelect();
            setFeedbackCategory(btn.dataset.fbCat);
        });
    });
    if (elFeedbackNote) {
        elFeedbackNote.addEventListener('input', refreshFeedbackReport);
    }
    if (elBtnFeedbackCopy) {
        elBtnFeedbackCopy.addEventListener('click', () => {
            AudioFX.playSelect();
            copyFeedbackReportToClipboard();
        });
    }
    if (elBtnFeedbackEmail) {
        elBtnFeedbackEmail.addEventListener('click', () => {
            AudioFX.playSelect();
            refreshFeedbackReport();
        });
    }
    if (elBtnFeedbackClose) {
        elBtnFeedbackClose.addEventListener('click', () => closeFeedbackModal(false));
    }
    if (elFeedbackUi) {
        elFeedbackUi.addEventListener('click', (e) => {
            if (e.target === elFeedbackUi) closeFeedbackModal(false);
        });
    }

    elBtnArchiveClose.addEventListener('click', closeArchiveModal);
    elBtnArchiveClear.addEventListener('click', () => {
        MissionArchive.clear();
        AudioFX.playReturn();
        renderArchiveTable();
    });

    elAudioBtn.addEventListener('click', () => {
        const isOn = AudioFX.toggle();
        elAudioBtn.setAttribute('aria-pressed', String(isOn));
        syncAudioButtonLabel();
    });

    // Mobile Top HUD Pause / Speed Listeners
    elBtnHudMobilePause.addEventListener('click', () => {
        if (GameState.phase === 'BASE_BUILDER') {
            BaseBuilderEngine.togglePause();
        }
    });

    elBtnHudMobileSpeed.addEventListener('click', () => {
        if (GameState.phase === 'BASE_BUILDER') {
            const speeds = [0.5, 1, 2, 4];
            const idx = speeds.indexOf(GameState.builder.speed);
            const nextSpeed = speeds[(idx + 1) % speeds.length];
            BaseBuilderEngine.setSpeed(nextSpeed);
        } else if (GameState.phase === 'HUNKER_DOWN') {
            const speeds = [1, 2, 4];
            const idx = speeds.indexOf(GameState.hunker.speed);
            const nextSpeed = speeds[(idx + 1) % speeds.length];
            HunkerDownEngine.setSpeed(nextSpeed);
        }
    });

    // Collapsible Panel & Corner Pill Listeners
    elBtnMinEva.addEventListener('click', () => setPanelCollapsed('eva', true));
    elPillEva.addEventListener('click', () => setPanelCollapsed('eva', false));
    elBtnMinHunkerLeft.addEventListener('click', () => setPanelCollapsed('hunkerLeft', true));
    elPillHunkerLeft.addEventListener('click', () => setPanelCollapsed('hunkerLeft', false));
    elBtnMinHunkerConsole.addEventListener('click', () => setPanelCollapsed('hunkerConsole', true));
    elPillHunkerConsole.addEventListener('click', () => setPanelCollapsed('hunkerConsole', false));
    elBtnMinColony.addEventListener('click', () => setPanelCollapsed('colony', true));
    elPillColony.addEventListener('click', () => setPanelCollapsed('colony', false));
    if (elBtnToggleKits) {
        elBtnToggleKits.addEventListener('click', () =>
            setPanelCollapsed('colonyKits', !panelCollapsed.colonyKits)
        );
    }
    elBtnMinResupply.addEventListener('click', () => setPanelCollapsed('resupply', true));
    elPillResupply.addEventListener('click', () => setPanelCollapsed('resupply', false));

    window.addEventListener('resize', () => {
        const nowCompact = isCompactViewport();
        if (nowCompact !== lastWasCompact) {
            lastWasCompact = nowCompact;
            panelCollapsed.eva = nowCompact;
            panelCollapsed.hunkerLeft = nowCompact;
            if (!nowCompact) panelCollapsed.hunkerConsole = false;
            panelCollapsed.colony = nowCompact;
            panelCollapsed.colonyKits = nowCompact;
            panelCollapsed.resupply = nowCompact;
            syncCollapsiblePanels();
        }
        syncAudioButtonLabel();
        syncBuildBarScrollButtons();
        syncBuilderBottomLayout();
    });

    if (elBuildBar) {
        elBuildBar.addEventListener(
            'wheel',
            (e) => {
                if (elBuildBar.scrollWidth <= elBuildBar.clientWidth + 2) return;
                if (Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
                    e.preventDefault();
                    e.stopPropagation();
                    elBuildBar.scrollLeft += e.deltaY;
                    syncBuildBarScrollButtons();
                }
            },
            { passive: false }
        );
        elBuildBar.addEventListener('scroll', syncBuildBarScrollButtons, { passive: true });
    }
    if (elBtnBuildScrollLeft && elBuildBar) {
        elBtnBuildScrollLeft.addEventListener('click', () => {
            elBuildBar.scrollBy({ left: -260, behavior: 'smooth' });
            AudioFX.playHover();
        });
    }
    if (elBtnBuildScrollRight && elBuildBar) {
        elBtnBuildScrollRight.addEventListener('click', () => {
            elBuildBar.scrollBy({ left: 260, behavior: 'smooth' });
            AudioFX.playHover();
        });
    }

    elCommitBtn.addEventListener('click', () => {
        if (!GameState.selectedSiteId) return;
        GameState.transitionTo('PROLOGUE');
    });

    elBtnContactEarth.addEventListener('click', () => {
        GameState.transitionTo('MANIFEST');
    });

    // Phase 3A (MANIFEST) controls
    elBtnPrecisionStd.addEventListener('click', () => {
        GameState.setPrecisionMode('standard');
    });

    elBtnPrecisionExact.addEventListener('click', () => {
        GameState.setPrecisionMode('precision');
    });

    elBtnReplayPrologue.addEventListener('click', () => {
        if (GameState.manifest.returnPhase === 'BASE_BUILDER') {
            GameState.transitionTo('BASE_BUILDER');
        }
    });

    elBtnManifestClear.addEventListener('click', () => {
        GameState.clearManifest();
    });

    elBtnLockLaunch.addEventListener('click', () => {
        const totals = GameState.getManifestTotals();
        if (!totals.isValid) return;
        if (GameState.manifest.returnPhase === 'BASE_BUILDER') {
            if (GameState.builder.solarFlare && GameState.builder.solarFlare.state === 'ACTIVE') {
                AudioFX.playAlert();
                return;
            }
            const scheduled = BaseBuilderEngine.scheduleResupplyDelivery(
                GameState.manifest.quantities,
                GameState.manifest.precisionMode
            );
            if (scheduled) GameState.transitionTo('BASE_BUILDER');
        } else {
            GameState.transitionTo('HUNKER_DOWN');
        }
    });

    // Phase 3B (HUNKER_DOWN) controls
    elSpeedBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            HunkerDownEngine.setSpeed(Number(btn.dataset.speed));
        });
    });

    elBtnHunkerTaskDust.addEventListener('click', () => {
        HunkerDownEngine.commandEvaTask('dust');
    });

    elBtnHunkerTaskBeacon.addEventListener('click', () => {
        HunkerDownEngine.commandEvaTask('beacon', { fromPanel: true });
    });

    elHunkerAirlockAlert.addEventListener('click', () => {
        HunkerDownEngine.commandEvaTask('airlock');
    });

    elBtnToggleHeater.addEventListener('click', () => {
        HunkerDownEngine.toggleSwitch('heater');
    });

    elBtnToggleComms.addEventListener('click', () => {
        HunkerDownEngine.toggleSwitch('comms');
    });

    elBtnToggleScrubber.addEventListener('click', () => {
        HunkerDownEngine.toggleSwitch('scrubber');
    });

    // Mission Failed modal controls
    elBtnFailedRetry.addEventListener('click', () => {
        elFailedUi.classList.remove('is-visible');
        elFailedUi.classList.add('is-hidden');
        GameState.runRecorded = false;
        HunkerDownEngine.resetForSite(GameState.committedSite || LANDING_ZONES[0]);
        AudioFX.playCommit();
    });

    elBtnFailedManifest.addEventListener('click', () => {
        GameState.runRecorded = false;
        GameState.transitionTo('MANIFEST');
    });

    elBtnColonyRetryOrbit.addEventListener('click', () => {
        elColonyFailedUi.classList.remove('is-visible');
        elColonyFailedUi.classList.add('is-hidden');
        GameState.metSeconds = 0;
        GameState.transitionTo('ORBIT_SELECT');
    });

    // Phase 4 (BASE_BUILDER) controls
    if (elBtnBuildMenuToggle) {
        elBtnBuildMenuToggle.addEventListener('click', () => {
            setBuildMenuOpen(!isBuildMenuOpen, true);
        });
    }

    // Top-Right MENU ☰ dropdown
    if (elBtnHudMenu) {
        elBtnHudMenu.addEventListener('click', (e) => {
            e.stopPropagation();
            AudioFX.playHover();
            setHudMenuOpen(!isHudMenuOpen);
        });
    }
    if (elHudMenuDropdown) {
        elHudMenuDropdown.addEventListener('click', () => {
            setHudMenuOpen(false);
        });
    }
    document.addEventListener('click', (e) => {
        if (
            isHudMenuOpen &&
            elHudMenuDropdown &&
            elBtnHudMenu &&
            !elHudMenuDropdown.contains(e.target) &&
            !elBtnHudMenu.contains(e.target)
        ) {
            setHudMenuOpen(false);
        }
    });

    function syncFullscreenButton() {
        if (!elBtnHudFullscreen) return;
        const supported = Boolean(
            document.fullscreenEnabled || document.webkitFullscreenEnabled
        );
        elBtnHudFullscreen.classList.toggle('is-hidden', !supported);
        const active = Boolean(
            document.fullscreenElement || document.webkitFullscreenElement
        );
        elBtnHudFullscreen.textContent = active ? 'EXIT FULLSCREEN' : 'ENTER FULLSCREEN';
    }

    if (elBtnHudFullscreen) {
        syncFullscreenButton();
        document.addEventListener('fullscreenchange', syncFullscreenButton);
        document.addEventListener('webkitfullscreenchange', syncFullscreenButton);

        elBtnHudFullscreen.addEventListener('click', async () => {
            const root = document.documentElement;
            const active = Boolean(
                document.fullscreenElement || document.webkitFullscreenElement
            );
            try {
                if (!active) {
                    if (root.requestFullscreen) await root.requestFullscreen();
                    else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
                } else {
                    if (document.exitFullscreen) await document.exitFullscreen();
                    else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
                }
            } catch {
                // Ignore browser gesture/orientation rejections
            }
            syncFullscreenButton();
        });
    }

    // Center Build / Upgrade Modal tabs & close
    elBuildTabBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            AudioFX.playHover();
            setActiveBuildTab(btn.dataset.buildTab);
        });
    });
    if (elBtnBuildModalClose) {
        elBtnBuildModalClose.addEventListener('click', () => {
            setBuildMenuOpen(false, true);
        });
    }

    if (elBtnBuildModalCloseFooter) {
        elBtnBuildModalCloseFooter.addEventListener('click', () => {
            setBuildMenuOpen(false, true);
        });
    }

    if (elBuildModalBackdrop) {
        elBuildModalBackdrop.addEventListener('click', (e) => {
            if (e.target === elBuildModalBackdrop) setBuildMenuOpen(false, true);
        });
    }

    // Selecting a structure closes modal & stays paused while placing
    elBuildCards.forEach((card) => {
        card.addEventListener('click', () => {
            const id = card.dataset.buildId;
            BaseBuilderEngine.selectTool(id);
            if (GameState.builder.selectedTool === id) {
                setBuildMenuOpen(false, false);
            }
        });
    });

    if (elBtnSurveyPill) {
        elBtnSurveyPill.addEventListener('click', () => {
            BaseBuilderEngine.selectTool('survey');
            if (isSurveyPopoverOpen) setSurveyPopoverOpen(false);
        });
    }

    if (elBtnSurveyPopoverToggle) {
        elBtnSurveyPopoverToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            AudioFX.playHover();
            setSurveyPopoverOpen(!isSurveyPopoverOpen);
        });
    }

    if (elBtnSurveyPopoverClose) {
        elBtnSurveyPopoverClose.addEventListener('click', () => {
            AudioFX.playHover();
            setSurveyPopoverOpen(false);
        });
    }

    if (elBtnSurveyPopoverDispatch) {
        elBtnSurveyPopoverDispatch.addEventListener('click', () => {
            BaseBuilderEngine.selectTool('survey');
            setSurveyPopoverOpen(false);
        });
    }

    if (elBtnSurveyPopoverRecall) {
        elBtnSurveyPopoverRecall.addEventListener('click', () => {
            BaseBuilderEngine.recallSurveyBot();
            setSurveyPopoverOpen(false);
        });
    }

    function bindRoverControlActions(container) {
        if (!container) return;
        container.addEventListener('change', (event) => {
            const select = event.target.closest('select[data-rover-home]');
            if (!select) return;
            BaseBuilderEngine.assignRoverHome(select.dataset.roverHome, select.value);
        });
        container.addEventListener('click', (event) => {
            const towButton = event.target.closest('button[data-rover-tow]');
            if (!towButton) return;
            BaseBuilderEngine.towStrandedRover(towButton.dataset.roverTow);
        });
    }

    bindRoverControlActions(elRoverFleetControls);
    bindRoverControlActions(elRoverShelterInspector);

    elBtnBuildDemolish.addEventListener('click', () => {
        BaseBuilderEngine.selectTool('demolish');
    });

    if (elBtnDockInspect) {
        elBtnDockInspect.addEventListener('click', () => {
            if (GameState.builder.selectedTool !== null) {
                GameState.builder.selectedTool = null;
                AudioFX.playReturn();
                if (pausedByBuildFlow) {
                    pausedByBuildFlow = false;
                    BaseBuilderEngine.togglePause(false);
                }
                GameState.emit('BUILDER_UPDATED');
            } else {
                AudioFX.playStepTap();
            }
        });
    }

    elBtnMapZoomIn.addEventListener('click', () => {
        BaseBuilderEngine.zoomByStep(1);
    });

    elBtnMapZoomOut.addEventListener('click', () => {
        BaseBuilderEngine.zoomByStep(-1);
    });

    elBtnMapCenter.addEventListener('click', () => {
        BaseBuilderEngine.centerOnHub();
    });

    elBtnMapFit.addEventListener('click', () => {
        BaseBuilderEngine.fitSector();
    });

    elBtnBuildCancel.addEventListener('click', () => {
        if (GameState.builder.selectedTool !== null) {
            GameState.builder.selectedTool = null;
            AudioFX.playReturn();
            if (pausedByBuildFlow) {
                pausedByBuildFlow = false;
                BaseBuilderEngine.togglePause(false);
            }
            GameState.emit('BUILDER_UPDATED');
        }
    });

    elBtnBuilderPause.addEventListener('click', () => {
        pausedByBuildFlow = false;
        BaseBuilderEngine.togglePause();
    });

    if (elBtnBuilderLighting) {
        elBtnBuilderLighting.addEventListener('click', () => {
            BaseBuilderEngine.cycleLightingMode();
            GameState.emit('BUILDER_UPDATED');
            AudioFX.playHover();
        });
    }

    if (elBtnPauseBannerResume) {
        elBtnPauseBannerResume.addEventListener('click', () => {
            pausedByBuildFlow = false;
            BaseBuilderEngine.togglePause(false);
        });
    }

    elBuilderSpeedBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            pausedByBuildFlow = false;
            BaseBuilderEngine.setSpeed(Number(btn.dataset.bspeed));
        });
    });

    if (elBtnCraftCargo) {
        elBtnCraftCargo.addEventListener('click', () => {
            BaseBuilderEngine.reinforceCargoFleet();
        });
    }
    if (elBtnUpgradeFleet) {
        elBtnUpgradeFleet.addEventListener('click', () => {
            BaseBuilderEngine.upgradeRoverFleet();
        });
    }

    elBtnCharterResupply.addEventListener('click', () => {
        if (GameState.builder.resupply.state !== 'OPEN') return;
        if (GameState.builder.solarFlare && GameState.builder.solarFlare.state === 'ACTIVE') {
            AudioFX.playAlert();
            return;
        }
        GameState.transitionTo('MANIFEST');
    });

    elBtnRetrievePod.addEventListener('click', () => {
        BaseBuilderEngine.dispatchBotToRetrievePod();
    });

    elBtnFlareSafemode.addEventListener('click', () => {
        BaseBuilderEngine.toggleSafeMode();
    });

    elBtnHudSafemode.addEventListener('click', () => {
        BaseBuilderEngine.toggleSafeMode();
    });

    elBtnHudNightmode.addEventListener('click', () => {
        BaseBuilderEngine.toggleNightMode();
    });

    elBtnFlareRecall.addEventListener('click', () => {
        BaseBuilderEngine.recallSurveyBot();
    });

    elBtnResumeColony.addEventListener('click', () => {
        ActiveSave.resume();
    });

    elBtnHudSave.addEventListener('click', () => {
        if (ActiveSave.save('manual')) {
            AudioFX.playSelect();
            flashHudSaveSuccess();
            syncHudLoadButton();
            renderResumeBanner();
            const site = GameState.committedSite || LANDING_ZONES[0];
            const phaseLabel =
                (PHASE_META[GameState.phase] && PHASE_META[GameState.phase].short) ||
                GameState.phase;
            GameState.showToast(
                'CHECKPOINT SAVED · LOCAL STORAGE',
                `Saved ${site.code} · ${phaseLabel} (${formatMET(GameState.metSeconds)}). Use LOAD or RESUME anytime.`,
                'emerald',
                3.2
            );
        }
    });

    elBtnHudLoad.addEventListener('click', openLoadModal);
    elBtnLoadCancel.addEventListener('click', () => closeLoadModal(false));
    elBtnLoadConfirm.addEventListener('click', () => {
        closeLoadModal(true);
        ActiveSave.resume();
        syncHudLoadButton();
    });
    elLoadUi.addEventListener('click', (e) => {
        if (e.target === elLoadUi) closeLoadModal(false);
    });

    elBtnHudAbort.addEventListener('click', openAbortModal);
    elBtnAbortCancel.addEventListener('click', () => closeAbortModal(false));
    elBtnAbortConfirm.addEventListener('click', () => {
        closeAbortModal(true);
        ActiveSave.clear();
        syncHudLoadButton();
        GameState.transitionTo('ORBIT_SELECT');
    });
    elAbortUi.addEventListener('click', (e) => {
        if (e.target === elAbortUi) closeAbortModal(false);
    });

    window.addEventListener('keydown', (e) => {
        const abortOpen = !elAbortUi.classList.contains('is-hidden');
        const loadOpen = !elLoadUi.classList.contains('is-hidden');
        const archiveOpen = !elArchiveUi.classList.contains('is-hidden');
        const milestonesOpen = !elMilestonesUi.classList.contains('is-hidden');
        const feedbackOpen = Boolean(elFeedbackUi && !elFeedbackUi.classList.contains('is-hidden'));
        const victoryOpen = Boolean(elMarsVictoryUi && !elMarsVictoryUi.classList.contains('is-hidden'));
        if (e.key === 'Escape') {

            if (victoryOpen) {
                closeMarsVictoryModal(false);
                return;
            }

            if (isHudMenuOpen) {
                setHudMenuOpen(false);
                return;
            }
            if (isBuildMenuOpen) {
                setBuildMenuOpen(false, true);
                return;
            }

            if (feedbackOpen) {
                closeFeedbackModal(false);
                return;
            }
            if (loadOpen) {
                closeLoadModal(false);
                return;
            }
            if (abortOpen) {
                closeAbortModal(false);
                return;
            }
            if (milestonesOpen) {
                closeMilestonesModal(false);
                return;
            }
            if (archiveOpen) {
                closeArchiveModal();
                return;
            }
            if (isSurveyPopoverOpen) {
                setSurveyPopoverOpen(false);
                AudioFX.playReturn();
                return;
            }
            if (GameState.phase === 'BASE_BUILDER' && GameState.builder.selectedTool !== null) {
                GameState.builder.selectedTool = null;
                AudioFX.playReturn();
                if (pausedByBuildFlow) {
                    pausedByBuildFlow = false;
                    BaseBuilderEngine.togglePause(false);
                }
                GameState.emit('BUILDER_UPDATED');
                return;
            }
            if (
                GameState.phase === 'BASE_BUILDER' &&
                (GameState.builder.selectedStructureId || GameState.builder.selectedTile)
            ) {
                AudioFX.playReturn();
                BaseBuilderEngine.selectStructure(null);
            }
            return;
        }

        if (
            GameState.phase === 'BASE_BUILDER' &&
            !abortOpen &&
            !loadOpen &&
            !archiveOpen &&
            !milestonesOpen &&
            !feedbackOpen &&
            !GameState.builder.lifeSupport.colonyLost
        ) {
            const tag = (document.activeElement && document.activeElement.tagName) || '';
            if (tag === 'INPUT' || tag === 'TEXTAREA') return;

            // Spacebar toggles Pause
            if (e.code === 'Space' || e.key === ' ') {
                e.preventDefault();
                BaseBuilderEngine.togglePause();
                return;
            }
            // S toggles Survey Bot dispatch mode
            if (e.key === 's' || e.key === 'S') {
                e.preventDefault();
                BaseBuilderEngine.selectTool('survey');
                return;
            }
            // + / - zoom map camera
            if (e.key === '+' || e.key === '=') {
                e.preventDefault();
                BaseBuilderEngine.zoomByStep(1);
                return;
            }
            if (e.key === '-' || e.key === '_') {
                e.preventDefault();
                BaseBuilderEngine.zoomByStep(-1);
            }
        }
    });

    // Subscribe to state machine events
    GameState.subscribe((eventType) => {
        if (eventType === 'SAVE_HYDRATING') {
            commsSaveHydrationComplete = false;
            if (elCommsModalBackdrop) {
                elCommsModalBackdrop.classList.add('is-hidden');
                elCommsModalBackdrop.setAttribute('aria-hidden', 'true');
            }
            pausedByCommsModal = false;
            lastCommsRenderSig = '';
        } else if (eventType === 'SAVE_HYDRATED') {
            commsSaveHydrationComplete = true;
            if (GameState.phase === 'BASE_BUILDER') syncCommsHud();
        } else if (eventType === 'SITE_SELECTED') {
            renderSiteSelectorList();
            renderInspectorBody();
        } else if (eventType === 'PHASE_CHANGED') {
            syncPhaseVisibility();
        } else if (eventType === 'SAVE_UPDATED') {
            syncHudLoadButton();
            if (GameState.phase === 'ORBIT_SELECT') renderResumeBanner();
        } else if (eventType === 'ORBIT_SETTINGS_CHANGED') {
            syncOrbitButtons();
        } else if (eventType === 'ARCHIVE_UPDATED') {
            renderArchiveTable();
        } else if (eventType === 'PROLOGUE_UPDATED') {
            if (GameState.phase === 'PROLOGUE') renderEvaChecklist();
        } else if (eventType === 'MANIFEST_UPDATED') {
            if (GameState.phase === 'MANIFEST') renderManifestScreen();
        } else if (eventType === 'HUNKER_UPDATED') {
            if (GameState.phase === 'HUNKER_DOWN') renderHunkerStaticPanel();
        } else if (eventType === 'HUNKER_FAILED') {
            if (GameState.phase === 'HUNKER_DOWN') renderFailedModal();
        } else if (eventType === 'COLONY_LOST') {
            if (GameState.phase === 'BASE_BUILDER') renderColonyFailedModal();
        } else if (eventType === 'MARS_LAUNCHED') {
            if (GameState.phase === 'BASE_BUILDER') renderMarsVictoryModal();
        } else if (eventType === 'BUILDER_UPDATED') {
            if (GameState.phase === 'BASE_BUILDER') renderBaseBuilderStatic();
        } else if (eventType === 'TOAST_UPDATED') {
            renderToast();
        }
    });



    /* --- MULTI-SLOT SAVE MANAGER & JSON SNAPSHOT MODAL --- */
    function initSaveSlotsModal() {
        const btnOpen = document.getElementById('btn-hud-slots');
        const overlay = document.getElementById('save-slots-overlay');
        const btnClose = document.getElementById('btn-slots-close');
        const btnFooterClose = document.getElementById('btn-slots-footer-close');
        const inputLabel = document.getElementById('slot-label-input');
        const btnCreate = document.getElementById('btn-slot-create');
        const elHint = document.getElementById('slots-save-hint');
        const elList = document.getElementById('slots-list-container');
        const btnExportCur = document.getElementById('btn-slots-export-current');
        const btnImportJson = document.getElementById('btn-slots-import-json');

        if (!overlay || !elList) return;

        let pendingDeleteId = null;
        let pendingDeleteTimer = null;

        const escapeSlotHtml = (str) =>
            String(str || '').replace(/[&<>"']/g, (ch) =>
                ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])
            );

        const formatStamp = (iso) => {
            if (!iso) return 'Unknown time';
            try {
                const d = new Date(iso);
                return d.toLocaleString(undefined, {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                });
            } catch {
                return iso;
            }
        };

        const formatMetShort = (sec) => {
            const safe = Math.max(0, Number(sec) || 0);
            const h = String(Math.floor(safe / 3600)).padStart(2, '0');
            const m = String(Math.floor((safe % 3600) / 60)).padStart(2, '0');
            const s = String(Math.floor(safe % 60)).padStart(2, '0');
            return `T+${h}:${m}:${s}`;
        };

        const isModalOpen = () => !overlay.classList.contains('is-hidden');

        const renderSlots = () => {
            const activeSaveStatus = ActiveSave.getActiveSaveStatus();
            const canSave = ActiveSave.canSaveCurrentRun();
            if (btnCreate) btnCreate.disabled = !canSave;
            if (inputLabel) inputLabel.disabled = !canSave;
            if (btnExportCur) btnExportCur.disabled = !canSave && !ActiveSave.hasSave();

            if (elHint) {
                elHint.textContent = activeSaveStatus === 'reset_required'
                    ? 'Older colony preserved. Start a fresh LZ-01 colony to use the updated facility layout.'
                    : canSave
                    ? 'Saves the current expedition to a dedicated slot without overwriting other campaigns.'
                    : 'Start or load an expedition to create a new save slot. You can still load or import saved runs below.';
            }

            const rows = [];

            if (activeSaveStatus === 'reset_required') {
                rows.push(`
                  <div class="slots-empty" role="status">
                    <strong>OLDER COLONY PRESERVED</strong><br>
                    Older colony preserved. Start a fresh LZ-01 colony to use the updated facility layout.
                  </div>
                `);
            }

            const auto = ActiveSave.load();
            if (auto) {
                const site = LANDING_ZONES.find((z) => z.id === auto.committedSiteId) || LANDING_ZONES[0];
                const phaseLabel =
                    (PHASE_META[auto.phase] && PHASE_META[auto.phase].short) || auto.phase;
                const tierTag =
                    auto.phase === 'BASE_BUILDER' && auto.builder
                        ? ` · T${Number(auto.builder.activeTier) || 1}`
                        : '';
                const crewTag =
                    auto.phase === 'BASE_BUILDER' && auto.builder && auto.builder.resources
                        ? ` · ${auto.builder.resources.colonists || 1} Crew`
                        : '';

                rows.push(`
                  <div class="slot-row is-autosave">
                    <div class="slot-info">
                      <div class="slot-title-line">
                        <span class="slot-title">${escapeSlotHtml(site.code)} · ${escapeSlotHtml(site.name)}</span>
                        <span class="slot-badge is-autosave">AUTOSAVE</span>
                      </div>
                      <div class="slot-meta">
                        ${escapeSlotHtml(phaseLabel)}${tierTag} · ${formatMetShort(auto.metSeconds)}${crewTag} · ${escapeSlotHtml(formatStamp(auto.savedAtISO))}
                      </div>
                    </div>
                    <div class="slot-actions">
                      <button class="slot-btn is-load" type="button" data-slot-action="load-auto">LOAD</button>
                      <button class="slot-btn" type="button" data-slot-action="export-auto">JSON</button>
                    </div>
                  </div>
                `);
            }

            const slots = ActiveSave.listSlots();
            if (slots.length === 0) {
                rows.push(`
                  <div class="slots-empty">
                    No named save slots yet. Enter an optional label above and tap <strong>SAVE NEW SLOT</strong> to bookmark a phase or keep separate Standard / Hard / Brutal campaigns.
                  </div>
                `);
            } else {
                slots.forEach((slot) => {
                    const diffLower = String(slot.difficulty || 'standard').toLowerCase();
                    const diffClass =
                        diffLower === 'brutal'
                            ? 'is-brutal'
                            : diffLower === 'hard'
                                ? 'is-hard'
                                : '';
                    const tierTag = slot.phase === 'BASE_BUILDER' && slot.tier ? ` · T${slot.tier}` : '';
                    const crewTag =
                        slot.phase === 'BASE_BUILDER' ? ` · ${slot.colonists || 1} Crew` : '';
                    const isConfirmDel = pendingDeleteId === slot.id;

                    rows.push(`
                      <div class="slot-row">
                        <div class="slot-info">
                          <div class="slot-title-line">
                            <span class="slot-title">${escapeSlotHtml(slot.label)}</span>
                            <span class="slot-badge ${diffClass}">${escapeSlotHtml(slot.difficulty || 'STANDARD')}</span>
                          </div>
                          <div class="slot-meta">
                            ${escapeSlotHtml(slot.siteCode)} ${escapeSlotHtml(slot.siteName)} · ${escapeSlotHtml(slot.phaseLabel)}${tierTag} · ${escapeSlotHtml(slot.metLabel || formatMetShort(slot.metSeconds))}${crewTag} · ${escapeSlotHtml(formatStamp(slot.savedAtISO))}
                          </div>
                        </div>
                        <div class="slot-actions">
                          <button class="slot-btn is-load" type="button" data-slot-action="load" data-slot-id="${escapeSlotHtml(slot.id)}">LOAD</button>
                          <button class="slot-btn" type="button" data-slot-action="overwrite" data-slot-id="${escapeSlotHtml(slot.id)}" ${canSave ? '' : 'disabled'}>UPDATE</button>
                          <button class="slot-btn" type="button" data-slot-action="export" data-slot-id="${escapeSlotHtml(slot.id)}">JSON</button>
                          <button class="slot-btn is-delete ${isConfirmDel ? 'is-confirm' : ''}" type="button" data-slot-action="delete" data-slot-id="${escapeSlotHtml(slot.id)}">${isConfirmDel ? 'CONFIRM?' : 'DEL'}</button>
                        </div>
                      </div>
                    `);
                });
            }

            elList.innerHTML = rows.join('');
        };

        const openModal = () => {
            setHudMenuOpen(false);
            pendingDeleteId = null;
            renderSlots();
            overlay.classList.remove('is-hidden');
            requestAnimationFrame(() => overlay.classList.add('is-visible'));
            AudioFX.playSelect();
        };

        const closeModal = () => {
            pendingDeleteId = null;
            if (pendingDeleteTimer) clearTimeout(pendingDeleteTimer);
            overlay.classList.remove('is-visible');
            overlay.classList.add('is-hidden');
        };

        if (btnOpen) btnOpen.addEventListener('click', openModal);
        if (btnClose) btnClose.addEventListener('click', closeModal);
        if (btnFooterClose) btnFooterClose.addEventListener('click', closeModal);

        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) closeModal();
        });

        if (inputLabel) {
            inputLabel.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    closeModal();
                    return;
                }
                if (e.key === 'Enter' && ActiveSave.canSaveCurrentRun()) {
                    e.preventDefault();
                    if (btnCreate) btnCreate.click();
                    return;
                }
                e.stopPropagation();
            });
        }

        if (btnCreate) {
            btnCreate.addEventListener('click', () => {
                if (!ActiveSave.canSaveCurrentRun()) return;
                const label = inputLabel ? inputLabel.value.trim() : '';
                const meta = ActiveSave.saveToSlot(null, label);
                if (meta) {
                    if (inputLabel) inputLabel.value = '';
                    AudioFX.playSelect();
                    GameState.showToast(
                        'SAVE SLOT CREATED',
                        `Stored "${meta.label}" (${meta.siteCode} · ${meta.phaseLabel}).`,
                        'emerald',
                        4.0
                    );
                    renderSlots();
                }
            });
        }

        if (btnExportCur) {
            btnExportCur.addEventListener('click', () => {
                const filename = ActiveSave.exportJSON();
                if (filename) {
                    AudioFX.playSelect();
                    GameState.showToast(
                        'SNAPSHOT EXPORTED',
                        `Downloaded ${filename}. Import it anytime on any device.`,
                        'cyan',
                        4.5
                    );
                }
            });
        }

        if (btnImportJson) {
            btnImportJson.addEventListener('click', async () => {
                const ok = await ActiveSave.promptImportJSON();
                if (ok) {
                    closeModal();
                } else {
                    const resetRequired = ActiveSave.getLastSaveStatus() === 'reset_required';
                    GameState.showToast(
                        resetRequired ? 'OLDER COLONY PRESERVED' : 'IMPORT FAILED',
                        resetRequired
                            ? 'Older colony preserved. Start a fresh LZ-01 colony to use the updated facility layout.'
                            : 'Selected file is not a valid Regolith save snapshot.',
                        'amber',
                        4.5
                    );
                }
            });
        }

        elList.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-slot-action]');
            if (!btn || btn.disabled) return;
            const action = btn.dataset.slotAction;
            const slotId = btn.dataset.slotId;

            if (action === 'load-auto') {
                if (ActiveSave.resume()) {
                    closeModal();
                } else if (ActiveSave.getLastSaveStatus() === 'reset_required') {
                    GameState.showToast(
                        'OLDER COLONY PRESERVED',
                        'Older colony preserved. Start a fresh LZ-01 colony to use the updated facility layout.',
                        'amber',
                        5.0
                    );
                }
                return;
            }
            if (action === 'export-auto') {
                const filename = ActiveSave.exportJSON();
                if (filename) AudioFX.playSelect();
                return;
            }
            if (!slotId) return;

            if (action === 'load') {
                if (ActiveSave.loadSlot(slotId)) {
                    closeModal();
                } else if (ActiveSave.getSlotSaveStatus(slotId) === 'reset_required') {
                    GameState.showToast(
                        'OLDER COLONY PRESERVED',
                        'Older colony preserved. Start a fresh LZ-01 colony to use the updated facility layout.',
                        'amber',
                        5.0
                    );
                }
            } else if (action === 'overwrite') {
                const existing = ActiveSave.listSlots().find((s) => s.id === slotId);
                const meta = ActiveSave.saveToSlot(slotId, existing ? existing.label : '');
                if (meta) {
                    AudioFX.playSelect();
                    GameState.showToast(
                        'SLOT UPDATED',
                        `Overwrote "${meta.label}" at ${meta.metLabel}.`,
                        'emerald',
                        3.5
                    );
                    renderSlots();
                }
            } else if (action === 'export') {
                const filename = ActiveSave.exportJSON(slotId);
                if (filename) AudioFX.playSelect();
            } else if (action === 'delete') {
                if (pendingDeleteId !== slotId) {
                    pendingDeleteId = slotId;
                    if (pendingDeleteTimer) clearTimeout(pendingDeleteTimer);
                    pendingDeleteTimer = setTimeout(() => {
                        pendingDeleteId = null;
                        if (isModalOpen()) renderSlots();
                    }, 3000);
                    renderSlots();
                    return;
                }
                pendingDeleteId = null;
                if (pendingDeleteTimer) clearTimeout(pendingDeleteTimer);
                ActiveSave.deleteSlot(slotId);
                AudioFX.playReturn();
                renderSlots();
            }
        });

        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && isModalOpen()) closeModal();
        });

        GameState.subscribe((eventType) => {
            if (
                isModalOpen() &&
                (eventType === 'SAVE_UPDATED' || eventType === 'PHASE_CHANGED')
            ) {
                renderSlots();
            }
        });
    }

    let cloudAccountInitialized = false;
    let cloudUser = null;
    let elCloudRetry = null;
    let elCloudReset = null;
    let cancelCloudConflict = null;

    function setCloudAccountStatus(message, isError = false, state = CloudSave.getCheckState()) {
        if (!elCloudAccountStatus) return;
        elCloudAccountStatus.textContent = message;
        elCloudAccountStatus.dataset.state = isError ? 'error' : 'normal';
        if (elCloudRetry) elCloudRetry.classList.toggle('is-hidden', state !== 'error' && state !== 'timeout');
        if (elCloudReset) elCloudReset.classList.toggle('is-hidden', state !== 'reset_required');
    }

    function getSaveDescription(save, cloudSave = null) {
        const phase = (PHASE_META[save.phase] && PHASE_META[save.phase].short) || save.phase;
        const tier = save.builder ? ` · TIER ${Number(save.builder.activeTier) || 1}` : '';
        const timestamp = cloudSave
            ? cloudSave.updatedAt && typeof cloudSave.updatedAt.toDate === 'function'
                ? cloudSave.updatedAt.toDate().toLocaleString()
                : 'Timestamp unavailable'
            : save.savedAtISO
                ? new Date(save.savedAtISO).toLocaleString()
                : 'Timestamp unavailable';
        return `${phase}${tier} · ${timestamp}`;
    }

    function chooseCloudConflict(localSave, cloudSave) {
        if (
            !elCloudConflictOverlay ||
            !elCloudConflictDetails ||
            !elBtnCloudKeepLocal ||
            !elBtnCloudRestore ||
            !elBtnCloudCancel
        ) {
            return Promise.resolve('cancel');
        }

        elCloudConflictDetails.textContent =
            `THIS DEVICE: ${getSaveDescription(localSave)}\n` +
            `CLOUD: ${getSaveDescription(JSON.parse(cloudSave.payload), cloudSave)}`;
        elCloudConflictOverlay.classList.remove('is-hidden');
        elCloudConflictOverlay.classList.add('is-visible');

        return new Promise((resolve) => {
            const finish = (choice) => {
                cancelCloudConflict = null;
                elCloudConflictOverlay.classList.add('is-hidden');
                elCloudConflictOverlay.classList.remove('is-visible');
                elBtnCloudKeepLocal.removeEventListener('click', keepLocal);
                elBtnCloudRestore.removeEventListener('click', restoreCloud);
                elBtnCloudCancel.removeEventListener('click', cancel);
                elCloudConflictOverlay.removeEventListener('click', onBackdrop);
                window.removeEventListener('keydown', onKeyDown);
                resolve(choice);
            };
            const keepLocal = () => finish('local');
            const restoreCloud = () => finish('cloud');
            const cancel = () => finish('cancel');
            const onBackdrop = (event) => {
                if (event.target === elCloudConflictOverlay) cancel();
            };
            const onKeyDown = (event) => {
                if (event.key === 'Escape') cancel();
            };

            cancelCloudConflict = cancel;
            elBtnCloudKeepLocal.addEventListener('click', keepLocal);
            elBtnCloudRestore.addEventListener('click', restoreCloud);
            elBtnCloudCancel.addEventListener('click', cancel);
            elCloudConflictOverlay.addEventListener('click', onBackdrop);
            window.addEventListener('keydown', onKeyDown);
            elBtnCloudKeepLocal.focus();
        });
    }

    async function handleCloudUser(user, retry = false) {
        if ((!user || !cloudUser || cloudUser.uid !== user.uid) && cancelCloudConflict) {
            cancelCloudConflict();
        }
        cloudUser = user;
        CloudSave.setCurrentUser(user);
        if (!user) {
            if (elBtnGoogleSignIn) elBtnGoogleSignIn.classList.remove('is-hidden');
            if (elBtnGoogleSignOut) elBtnGoogleSignOut.classList.add('is-hidden');
            setCloudAccountStatus('GUEST · SAVING LOCALLY');
            return;
        }

        if (elBtnGoogleSignIn) elBtnGoogleSignIn.classList.add('is-hidden');
        if (elBtnGoogleSignOut) elBtnGoogleSignOut.classList.remove('is-hidden');
        if (!retry && CloudSave.getCheckState() !== 'idle') return;

        await CloudSave.checkAccount(user.uid, async ({ isCurrent, waitFor }) => {
            const profile = await waitFor(() => ensureStudioProfile(user, (_currentUser, warning = '') =>
                isCurrent() ? window.prompt(
                    `${warning ? `${warning}\n\n` : ''}Create your shared studio gamertag (3-24 letters, numbers, spaces, dots, underscores, or hyphens).`
                ) : null,
                { retry }
            ));
            if (!profile) {
                throw new Error('Studio profile setup was not completed.');
            }

            ActiveSave.getActiveSaveStatus();
            const cloudSave = await waitFor(() => CloudSave.readCloudSave(user.uid));
            const localSave = ActiveSave.load();
            let message = `SIGNED IN AS ${profile.gamertag || user.displayName || user.uid}`;

            if (cloudSave && localSave) {
                const choice = await chooseCloudConflict(localSave, cloudSave);
                if (!isCurrent()) return;
                if (choice === 'local') {
                    await waitFor(() => CloudSave.uploadLocalSave(user.uid, isCurrent));
                    message = 'CLOUD SAVE COMPLETE';
                } else if (choice === 'cloud') {
                    CloudSave.restoreCloudSave(cloudSave);
                    message = 'CLOUD SAVE RESTORED TO THIS DEVICE';
                } else {
                    throw new Error('Cloud conflict deferred. Retry to choose which colony to keep.');
                }
            } else if (cloudSave) {
                if (window.confirm('A cloud colony is available. Restore it to this device?')) {
                    CloudSave.restoreCloudSave(cloudSave);
                    message = 'CLOUD SAVE RESTORED TO THIS DEVICE';
                } else {
                    throw new Error('Cloud restore deferred. Retry before syncing a local colony.');
                }
            } else if (localSave) {
                if (window.confirm('Upload this device’s local colony to your cloud saves?')) {
                    await waitFor(() => CloudSave.uploadLocalSave(user.uid, isCurrent));
                    message = 'CLOUD SAVE COMPLETE';
                } else {
                    message = 'LOCAL SAVE KEPT · CLOUD UPLOAD DEFERRED';
                }
            } else {
                message = `SIGNED IN AS ${profile.gamertag || user.uid} · NO SAVES YET`;
            }
            return message;
        });
    }

    function initCloudAccount() {
        if (cloudAccountInitialized) return;
        cloudAccountInitialized = true;
        if (elCloudAccountStatus) {
            elCloudRetry = document.createElement('button');
            elCloudRetry.type = 'button';
            elCloudRetry.className = 'hud-menu-item is-hidden';
            elCloudRetry.setAttribute('role', 'menuitem');
            elCloudRetry.textContent = 'RETRY CLOUD CHECK';
            elCloudAccountStatus.after(elCloudRetry);
            elCloudRetry.addEventListener('click', () => {
                if (cloudUser) void handleCloudUser(cloudUser, true);
            });

            elCloudReset = document.createElement('button');
            elCloudReset.type = 'button';
            elCloudReset.className = 'hud-menu-item is-hidden';
            elCloudReset.setAttribute('role', 'menuitem');
            elCloudReset.textContent = 'RESET OLDER CLOUD SAVE';
            elCloudRetry.after(elCloudReset);
            elCloudReset.addEventListener('click', async () => {
                const user = cloudUser;
                if (!user || !window.confirm(
                    'Replace the older cloud colony with this device’s valid local colony? If none exists yet, the next fresh local save will replace it. The older cloud colony cannot be recovered.'
                )) return;
                try {
                    await CloudSave.resetLegacyCloudSave(user.uid, true);
                } catch (error) {
                    CloudSave.logError(error);
                    setCloudAccountStatus(`CLOUD ERROR: ${CloudSave.errorMessage(error)}`, true);
                }
            });
        }
        CloudSave.setStatusHandler(setCloudAccountStatus);

        if (elBtnGoogleSignIn) {
            elBtnGoogleSignIn.addEventListener('click', async () => {
                elBtnGoogleSignIn.disabled = true;
                setCloudAccountStatus('OPENING GOOGLE SIGN-IN');
                try {
                    await signInWithGoogle();
                } catch (error) {
                    CloudSave.logError(error);
                    const message =
                        error.code === 'auth/popup-blocked'
                            ? 'Popup blocked. Allow popups for this site and try again.'
                            : error.code === 'auth/popup-closed-by-user'
                                ? 'Google sign-in cancelled.'
                                : `Google sign-in failed: ${CloudSave.errorMessage(error)}`;
                    setCloudAccountStatus(message, error.code !== 'auth/popup-closed-by-user');
                } finally {
                    elBtnGoogleSignIn.disabled = false;
                }
            });
        }

        if (elBtnGoogleSignOut) {
            elBtnGoogleSignOut.addEventListener('click', async () => {
                elBtnGoogleSignOut.disabled = true;
                try {
                    await signOutCurrentUser();
                } catch (error) {
                    CloudSave.logError(error);
                    setCloudAccountStatus(
                        `Sign-out failed: ${CloudSave.errorMessage(error)}`,
                        true
                    );
                } finally {
                    elBtnGoogleSignOut.disabled = false;
                }
            });
        }

        try {
            void watchAuthState(
                (user) => {
                    void handleCloudUser(user);
                },
                (error) => {
                    CloudSave.logError(error);
                    void handleCloudUser(null);
                    setCloudAccountStatus(
                        `Authentication state failed: ${CloudSave.errorMessage(error)}`,
                        true
                    );
                }
            ).catch((error) => {
                CloudSave.logError(error);
                setCloudAccountStatus(
                    `CLOUD SIGN-IN UNAVAILABLE: ${CloudSave.errorMessage(error)}`,
                    true
                );
            });
        } catch (error) {
            CloudSave.logError(error);
            setCloudAccountStatus(
                `CLOUD SIGN-IN UNAVAILABLE: ${CloudSave.errorMessage(error)}`,
                true
            );
        }
    }

    // Initial UI sync
    initSaveSlotsModal();
    renderHudPipeline();
    renderSiteSelectorList();
    renderInspectorBody();
    syncOrbitButtons();
    syncPhaseVisibility();

    return { updateLiveReadouts, initCloudAccount };
})();
