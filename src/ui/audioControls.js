import { AudioManager } from '../audio/audioManager.js';

export function initAudioControls() {
    const root = document.createElement('section');
    root.className = 'audio-controls';
    root.innerHTML = `
        <button class="audio-controls__trigger" type="button" aria-expanded="false"
            aria-controls="audio-controls-panel" aria-label="Open audio controls" title="Audio controls">
            <span aria-hidden="true">♫</span>
        </button>
        <div class="audio-controls__panel" id="audio-controls-panel" hidden>
            <div class="audio-controls__heading">
                <strong>Audio audition</strong>
                <button class="audio-controls__mute" type="button" aria-pressed="false">Mute</button>
            </div>
            <label class="audio-controls__track">
                <span>Track</span>
                <select name="track">
                    <option value="auto">Auto</option>
                    <option value="off">Off</option>
                    <option value="orbit">Orbit</option>
                    <option value="prologue">Prologue</option>
                    <option value="base">Base</option>
                    <option value="storm">Storm</option>
                </select>
            </label>
            <label class="audio-controls__slider">
                <span>Music <output name="music-value"></output></span>
                <input name="music-volume" type="range" min="0" max="1" step="0.01">
            </label>
            <label class="audio-controls__slider">
                <span>SFX <output name="sfx-value"></output></span>
                <input name="sfx-volume" type="range" min="0" max="1" step="0.01">
            </label>
        </div>
    `;
    document.body.append(root);

    const trigger = root.querySelector('.audio-controls__trigger');
    const panel = root.querySelector('.audio-controls__panel');
    const mute = root.querySelector('.audio-controls__mute');
    const track = root.querySelector('select[name="track"]');
    const musicSlider = root.querySelector('input[name="music-volume"]');
    const sfxSlider = root.querySelector('input[name="sfx-volume"]');
    const musicValue = root.querySelector('output[name="music-value"]');
    const sfxValue = root.querySelector('output[name="sfx-value"]');
    const prefs = AudioManager.getPreferences();

    function renderPrefs() {
        const current = AudioManager.getPreferences();
        trigger.setAttribute('aria-label', current.muted ? 'Unmute audio' : 'Mute audio');
        trigger.classList.toggle('is-muted', current.muted);
        mute.setAttribute('aria-pressed', String(current.muted));
        mute.textContent = current.muted ? 'Unmute' : 'Mute';
        musicSlider.value = String(current.musicVolume);
        sfxSlider.value = String(current.sfxVolume);
        musicValue.textContent = `${Math.round(current.musicVolume * 100)}%`;
        sfxValue.textContent = `${Math.round(current.sfxVolume * 100)}%`;
    }

    function setPanelOpen(open) {
        panel.hidden = !open;
        trigger.setAttribute('aria-expanded', String(open));
    }

    musicSlider.value = String(prefs.musicVolume);
    sfxSlider.value = String(prefs.sfxVolume);
    renderPrefs();

    trigger.addEventListener('click', () => {
        setPanelOpen(panel.hidden);
    });
    mute.addEventListener('click', () => {
        AudioManager.setMuted(!AudioManager.getPreferences().muted);
        renderPrefs();
    });
    musicSlider.addEventListener('input', () => {
        AudioManager.setMusicVolume(Number(musicSlider.value));
        renderPrefs();
    });
    sfxSlider.addEventListener('input', () => {
        AudioManager.setSfxVolume(Number(sfxSlider.value));
        renderPrefs();
    });
    track.addEventListener('change', () => {
        AudioManager.setManualTrack(track.value === 'auto' ? null : track.value);
    });
    document.addEventListener('pointerdown', (event) => {
        if (!root.contains(event.target)) setPanelOpen(false);
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') setPanelOpen(false);
    });
}
