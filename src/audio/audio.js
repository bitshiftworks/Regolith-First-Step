/* ===================================================================
2. SYNTHESIZED MISSION-CONTROL AUDIO (WEB AUDIO API)
=================================================================== */
export const AudioFX = (function createAudioModule() {
    let ctx = null;
    let enabled = true;

    function ensureContext() {
        if (!enabled) return null;
        if (!ctx) {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return null;
            ctx = new AudioCtx();
        }
        if (ctx.state === 'suspended') {
            ctx.resume().catch(() => { });
        }
        return ctx;
    }

    function playTone(freq, duration, type, volume, endFreq) {
        const audio = ensureContext();
        if (!audio) return;

        const now = audio.currentTime;
        const osc = audio.createOscillator();
        const gain = audio.createGain();

        osc.type = type || 'sine';
        osc.frequency.setValueAtTime(freq, now);
        if (endFreq) {
            osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
        }

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(volume || 0.04, now + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

        osc.connect(gain);
        gain.connect(audio.destination);

        osc.start(now);
        osc.stop(now + duration + 0.02);
    }

    return {
        isEnabled() {
            return enabled;
        },
        toggle() {
            enabled = !enabled;
            if (enabled) playTone(620, 0.06, 'sine', 0.035);
            return enabled;
        },
        playSelect() {
            playTone(520, 0.055, 'triangle', 0.04, 780);
        },
        playHover() {
            playTone(880, 0.028, 'sine', 0.016);
        },
        playStepTap() {
            playTone(340, 0.045, 'sine', 0.028, 460);
        },
        playRepairTick() {
            playTone(760, 0.03, 'triangle', 0.014, 920);
        },
        playObjectRestored() {
            playTone(523.25, 0.09, 'triangle', 0.045, 659.25);
            setTimeout(() => playTone(783.99, 0.14, 'sine', 0.045, 1046.5), 95);
        },
        playAllRestored() {
            playTone(523.25, 0.09, 'sine', 0.045);
            setTimeout(() => playTone(659.25, 0.09, 'sine', 0.045), 95);
            setTimeout(() => playTone(783.99, 0.12, 'sine', 0.045), 190);
            setTimeout(() => playTone(1046.5, 0.22, 'triangle', 0.05), 295);
        },
        playRechargeFull() {
            playTone(680, 0.08, 'sine', 0.03, 960);
        },
        playAlert() {
            playTone(280, 0.14, 'sawtooth', 0.032, 210);
        },
        playHypoxiaAlarm() {
            playTone(540, 0.11, 'triangle', 0.024, 480);
            setTimeout(() => playTone(380, 0.14, 'sine', 0.022, 330), 140);
        },
        playSolarFlareAlert(soft) {
            const audio = ensureContext();
            if (!audio) return;
            const now = audio.currentTime;
            const dur = soft ? 0.55 : 0.95;

            // Low-frequency radiation rumble
            const osc = audio.createOscillator();
            const oscGain = audio.createGain();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(soft ? 78 : 96, now);
            osc.frequency.exponentialRampToValueAtTime(soft ? 48 : 44, now + dur);

            const lowpass = audio.createBiquadFilter();
            lowpass.type = 'lowpass';
            lowpass.frequency.setValueAtTime(240, now);

            oscGain.gain.setValueAtTime(0.0001, now);
            oscGain.gain.linearRampToValueAtTime(soft ? 0.024 : 0.038, now + 0.06);
            oscGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

            osc.connect(lowpass);
            lowpass.connect(oscGain);
            oscGain.connect(audio.destination);
            osc.start(now);
            osc.stop(now + dur + 0.04);

            // Filtered comms static interference burst
            const sampleCount = Math.floor(audio.sampleRate * (soft ? 0.36 : 0.58));
            const buffer = audio.createBuffer(1, sampleCount, audio.sampleRate);
            const data = buffer.getChannelData(0);
            for (let i = 0; i < sampleCount; i++) {
                data[i] = (Math.random() * 2 - 1) * (0.45 + 0.55 * Math.sin(i * 0.04));
            }
            const noise = audio.createBufferSource();
            noise.buffer = buffer;

            const bandpass = audio.createBiquadFilter();
            bandpass.type = 'bandpass';
            bandpass.frequency.setValueAtTime(1150, now);
            bandpass.Q.setValueAtTime(2.2, now);

            const noiseGain = audio.createGain();
            noiseGain.gain.setValueAtTime(0.0001, now);
            noiseGain.gain.linearRampToValueAtTime(soft ? 0.014 : 0.024, now + 0.04);
            noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + (soft ? 0.35 : 0.56));

            noise.connect(bandpass);
            bandpass.connect(noiseGain);
            noiseGain.connect(audio.destination);
            noise.start(now);
            noise.stop(now + (soft ? 0.38 : 0.6));
        },
        playSafeModeToggle(isEnabled) {
            if (isEnabled) {
                playTone(320, 0.09, 'triangle', 0.04, 480);
                setTimeout(() => playTone(640, 0.12, 'sine', 0.036, 560), 85);
            } else {
                playTone(540, 0.08, 'sine', 0.034, 360);
            }
        },
        playCommit() {
            playTone(440, 0.08, 'triangle', 0.045, 554);
            setTimeout(() => playTone(659, 0.14, 'sine', 0.045, 880), 85);
        },
        playReturn() {
            playTone(540, 0.08, 'sine', 0.035, 380);
        },
    };
})();