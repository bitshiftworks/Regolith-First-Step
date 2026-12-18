const PREFS_KEY = 'regolith_audio_prefs';
const CROSSFADE_SECONDS = 1.5;

const TRACKS = {
    orbit: { label: 'Orbit', url: './audio/orbit.mp3' },
    prologue: { label: 'Prologue', url: './audio/prologue.mp3' },
    base: { label: 'Base', url: './audio/base.mp3' },
    storm: { label: 'Storm', url: './audio/storm.mp3' },
};

function readPrefs() {
    const defaults = { muted: false, musicVolume: 0.65, sfxVolume: 0.75 };
    try {
        const saved = JSON.parse(window.localStorage.getItem(PREFS_KEY) || 'null');
        if (!saved || typeof saved !== 'object') return defaults;
        return {
            muted: typeof saved.muted === 'boolean' ? saved.muted : defaults.muted,
            musicVolume: clampVolume(saved.musicVolume, defaults.musicVolume),
            sfxVolume: clampVolume(saved.sfxVolume, defaults.sfxVolume),
        };
    } catch {
        return defaults;
    }
}

function clampVolume(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.min(1, Math.max(0, value))
        : fallback;
}

export const AudioManager = (() => {
    const prefs = readPrefs();
    const decodedTracks = new Map();
    const loadingTracks = new Map();
    const failedTracks = new Set();
    const activeSources = new Set();
    let context = null;
    let masterBus = null;
    let musicBus = null;
    let sfxBus = null;
    let gestureUnlocked = false;
    let autoTrack = 'orbit';
    let manualTrack = null;
    let activeTrack = null;
    let requestId = 0;

    function persistPrefs() {
        try {
            window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
        } catch {
            // Audio remains usable when browser storage is unavailable.
        }
    }

    function applyVolumes() {
        if (!context) return;
        const now = context.currentTime;
        musicBus.gain.setTargetAtTime(prefs.musicVolume, now, 0.025);
        sfxBus.gain.setTargetAtTime(prefs.sfxVolume, now, 0.025);
        masterBus.gain.setTargetAtTime(prefs.muted ? 0 : 1, now, 0.025);
    }

    function ensureContext() {
        if (!gestureUnlocked) return null;
        if (context) return context;
        const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextConstructor) return null;

        try {
            context = new AudioContextConstructor();
            masterBus = context.createGain();
            musicBus = context.createGain();
            sfxBus = context.createGain();
            musicBus.connect(masterBus);
            sfxBus.connect(masterBus);
            masterBus.connect(context.destination);
            applyVolumes();
            return context;
        } catch {
            context = null;
            masterBus = null;
            musicBus = null;
            sfxBus = null;
            return null;
        }
    }

    function unlockAudio() {
        gestureUnlocked = true;
        const audio = ensureContext();
        if (!audio) return;

        function finishUnlock() {
            if (audio.state !== 'running') return;
            requestTrack(currentSelection()).catch(() => {});
            window.removeEventListener('pointerdown', unlockAudio, true);
            window.removeEventListener('click', unlockAudio, true);
            window.removeEventListener('keydown', unlockAudio, true);
        }

        if (audio.state === 'suspended') {
            audio.resume().then(finishUnlock).catch(() => {});
        } else {
            finishUnlock();
        }
    }

    function currentSelection() {
        return manualTrack === null ? autoTrack : manualTrack;
    }

    function warnTrackOnce(key, error) {
        if (failedTracks.has(key)) return;
        failedTracks.add(key);
        console.warn(`[Audio] Could not load ${key} music track.`, error);
    }

    function loadTrack(key) {
        if (decodedTracks.has(key)) return Promise.resolve(decodedTracks.get(key));
        if (failedTracks.has(key)) return Promise.resolve(null);
        if (loadingTracks.has(key)) return loadingTracks.get(key);

        const loadPromise = fetch(TRACKS[key].url)
            .then((response) => {
                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}`);
                }
                return response.arrayBuffer();
            })
            .then((buffer) => context.decodeAudioData(buffer))
            .then((buffer) => {
                decodedTracks.set(key, buffer);
                return buffer;
            })
            .catch((error) => {
                warnTrackOnce(key, error);
                return null;
            })
            .finally(() => loadingTracks.delete(key));

        loadingTracks.set(key, loadPromise);
        return loadPromise;
    }

    function estimateGain(source, now) {
        if (now <= source.rampStart) return source.rampFrom;
        if (now >= source.rampEnd) return source.rampTo;
        const progress = (now - source.rampStart) / (source.rampEnd - source.rampStart);
        return source.rampFrom + (source.rampTo - source.rampFrom) * progress;
    }

    function fadeOut(source, now) {
        const from = estimateGain(source, now);
        source.gain.gain.cancelScheduledValues(now);
        source.gain.gain.setValueAtTime(from, now);
        source.gain.gain.linearRampToValueAtTime(0, now + CROSSFADE_SECONDS);
        source.rampFrom = from;
        source.rampTo = 0;
        source.rampStart = now;
        source.rampEnd = now + CROSSFADE_SECONDS;
        try {
            source.node.stop(now + CROSSFADE_SECONDS + 0.03);
        } catch {
            source.node.disconnect();
        }
    }

    async function requestTrack(key) {
        try {
            const id = ++requestId;
            activeTrack = key;
            if (!key || !TRACKS[key]) {
                if (context) {
                    const now = context.currentTime;
                    activeSources.forEach((source) => fadeOut(source, now));
                }
                return;
            }

            const audio = ensureContext();
            if (!audio) return;
            if (audio.state === 'suspended') {
                audio.resume().catch(() => {});
            }

            const buffer = await loadTrack(key);
            if (!buffer || id !== requestId || activeTrack !== key) return;

            const now = audio.currentTime;
            activeSources.forEach((source) => fadeOut(source, now));

            const node = audio.createBufferSource();
            const gain = audio.createGain();
            node.buffer = buffer;
            node.loop = true;
            gain.gain.setValueAtTime(0, now);
            gain.gain.linearRampToValueAtTime(1, now + CROSSFADE_SECONDS);
            node.connect(gain);
            gain.connect(musicBus);
            const source = {
                node,
                gain,
                rampFrom: 0,
                rampTo: 1,
                rampStart: now,
                rampEnd: now + CROSSFADE_SECONDS,
            };
            activeSources.add(source);
            node.addEventListener('ended', () => {
                activeSources.delete(source);
                node.disconnect();
                gain.disconnect();
            }, { once: true });
            node.start(now);
        } catch (error) {
            if (key && TRACKS[key]) warnTrackOnce(key, error);
        }
    }

    window.addEventListener('pointerdown', unlockAudio, true);
    window.addEventListener('click', unlockAudio, true);
    window.addEventListener('keydown', unlockAudio, true);

    return {
        getPreferences() {
            return { ...prefs };
        },
        getSfxBus() {
            return sfxBus;
        },
        getContext() {
            return context;
        },
        setMuted(muted) {
            prefs.muted = Boolean(muted);
            persistPrefs();
            applyVolumes();
        },
        setMusicVolume(volume) {
            prefs.musicVolume = clampVolume(volume, prefs.musicVolume);
            persistPrefs();
            applyVolumes();
        },
        setSfxVolume(volume) {
            prefs.sfxVolume = clampVolume(volume, prefs.sfxVolume);
            persistPrefs();
            applyVolumes();
        },
        setAutoTrack(key) {
            if (key !== null && !TRACKS[key]) return;
            autoTrack = key;
            if (manualTrack === null && activeTrack !== autoTrack) {
                void requestTrack(autoTrack);
            }
        },
        setManualTrack(key) {
            if (key !== null && key !== 'off' && !TRACKS[key]) return;
            manualTrack = key;
            void requestTrack(key === 'off' ? null : key);
        },
    };
})();
