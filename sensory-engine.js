/**
 * Sensoory Sensory Engine (v1.0)
 * Adds tactile haptic vibrations, subtle Web Audio UI sound effects,
 * and an offline-ready Ambient Soundscape Player to Sensoory.
 *
 * Upload this file to the root of your GitHub repo (next to index.html)
 * and add <script src="/sensory-engine.js"></script> right before </body>.
 */
(function () {
  'use strict';

  // =========================================================================
  // 1. PREFERENCES & STATE
  // =========================================================================
  const PREFS_KEY = 'sensoory_sensory_prefs_v1';
  const defaultPrefs = {
    haptics: true,
    sfx: true,
    volume: 0.45
  };

  let prefs = { ...defaultPrefs };
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    prefs = { ...defaultPrefs, ...saved };
  } catch (e) {}

  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch (e) {}
  }

  // Curated Ambient Soundscapes (upload matching MP3s to /assets/sounds/)
  const SOUNDSCAPES = [
    { id: 'rain',     name: 'Rain on Windowpane',  file: '/assets/sounds/rain.mp3',     noise: 'brown', freq: 520 },
    { id: 'ocean',    name: 'Night Ocean Waves',   file: '/assets/sounds/ocean.mp3',    noise: 'pink',  freq: 380 },
    { id: 'campfire', name: 'Crackling Campfire',  file: '/assets/sounds/campfire.mp3', noise: 'brown', freq: 680 },
    { id: 'forest',   name: 'Forest Breeze',       file: '/assets/sounds/forest.mp3',   noise: 'pink',  freq: 900 },
    { id: 'train',    name: 'Sleeper Train Hum',   file: '/assets/sounds/train.mp3',    noise: 'brown', freq: 240 },
    { id: 'cafe',     name: 'Quiet Rainy Cafe',    file: '/assets/sounds/cafe.mp3',     noise: 'pink',  freq: 760 },
    { id: 'crickets', name: 'Summer Night Air',    file: '/assets/sounds/crickets.mp3', noise: 'pink',  freq: 1400 },
    { id: 'dawn',     name: '5 AM Morning Calm',   file: '/assets/sounds/dawn.mp3',     noise: 'pink',  freq: 1100 }
  ];

  // =========================================================================
  // 2. HAPTIC VIBRATIONS (ANDROID / MOBILE WEB)
  // =========================================================================
  function vibrate(pattern) {
    if (!prefs.haptics) return;
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(pattern);
      } catch (e) {}
    }
  }

  // =========================================================================
  // 3. SUBTLE UI MICRO-SOUND EFFECTS (WEB AUDIO API)
  // =========================================================================
  let audioCtx = null;

  function getAudioContext() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playTone(freq, duration = 0.09, type = 'sine', gainPeak = 0.08, delay = 0) {
    if (!prefs.sfx) return;
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  // Warm ascending pentatonic scale for 0.5 -> 5.0 star ratings
  const STAR_NOTES = [261.6, 293.7, 329.6, 392.0, 440.0, 523.3, 587.3, 659.3, 784.0, 880.0];

  function playStarSound(ratingVal) {
    const idx = Math.min(9, Math.max(0, Math.round(Number(ratingVal) * 2) - 1));
    const baseFreq = STAR_NOTES[idx] || 523.3;
    playTone(baseFreq, 0.14, 'triangle', 0.09, 0);
    if (Number(ratingVal) >= 4.5) {
      // Subtle warm harmonic sparkle for 4.5 and 5.0 ratings
      playTone(baseFreq * 1.25, 0.18, 'sine', 0.06, 0.055);
      playTone(baseFreq * 1.5, 0.22, 'sine', 0.05, 0.11);
    }
  }

  function playLikeSound() {
    playTone(523.25, 0.07, 'sine', 0.07, 0);
    playTone(783.99, 0.11, 'sine', 0.06, 0.045);
  }

  function playShuffleSound() {
    playTone(392.0, 0.06, 'triangle', 0.06, 0);
    playTone(493.88, 0.06, 'triangle', 0.06, 0.05);
    playTone(659.25, 0.12, 'triangle', 0.07, 0.1);
  }

  function playSoftTap() {
    playTone(320, 0.035, 'sine', 0.035, 0);
  }

  // =========================================================================
  // 4. AMBIENT SOUNDSCAPE ENGINE (MP3 + PROCEDURAL FALLBACK)
  // =========================================================================
  const SOUND_CACHE_NAME = 'sensoory-soundscapes-v1';
  const REMOTE_SOUND_ORIGIN = 'https://sensoory.com';
  let activeSoundId = null;
  let isPlaying = false;
  let htmlAudio = null;
  let activeObjectUrl = null;
  let soundPlayToken = 0;
  let synthNode = null;
  let synthGain = null;
  let usingFallback = false;

  function isNativeCapacitorRuntime() {
    try {
      return Boolean(
        typeof window !== 'undefined' &&
        window.Capacitor &&
        typeof window.Capacitor.isNativePlatform === 'function' &&
        window.Capacitor.isNativePlatform()
      );
    } catch (e) {
      return false;
    }
  }

  function resolveSoundUrl(sc) {
    if (!sc || !sc.file) return '';
    if (isNativeCapacitorRuntime() && sc.file.startsWith('/')) {
      return `${REMOTE_SOUND_ORIGIN}${sc.file}`;
    }
    return sc.file;
  }

  async function resolveCachedSoundSrc(url) {
    if (typeof caches === 'undefined' || !url) return { src: url, isObjectUrl: false };
    try {
      const cache = await caches.open(SOUND_CACHE_NAME);
      const cached = await cache.match(url);
      if (cached && cached.ok) {
        const blob = await cached.blob();
        return { src: URL.createObjectURL(blob), isObjectUrl: true };
      }
      // Cache in background on first stream when online without blocking audio start
      if (typeof fetch === 'function' && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        fetch(url, { mode: 'cors' })
          .then((res) => {
            if (res && res.ok && res.status === 200) {
              cache.put(url, res.clone()).catch(() => {});
            }
          })
          .catch(() => {});
      }
    } catch (e) {}
    return { src: url, isObjectUrl: false };
  }

  function revokeActiveObjectUrl() {
    if (activeObjectUrl) {
      try { URL.revokeObjectURL(activeObjectUrl); } catch (e) {}
      activeObjectUrl = null;
    }
  }

  function stopAmbient() {
    soundPlayToken += 1;
    if (htmlAudio) {
      try {
        htmlAudio.pause();
        htmlAudio.currentTime = 0;
      } catch (e) {}
      htmlAudio = null;
    }
    revokeActiveObjectUrl();
    if (synthNode) {
      try {
        synthNode.stop();
        synthNode.disconnect();
      } catch (e) {}
      synthNode = null;
    }
    if (synthGain) {
      try {
        synthGain.disconnect();
      } catch (e) {}
      synthGain = null;
    }
    isPlaying = false;
    usingFallback = false;
    updatePlayerUI();
  }

  function startProceduralFallback(sc) {
    const ctx = getAudioContext();
    if (!ctx) return;

    const bufferSize = ctx.sampleRate * 3;
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    let lastOut = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      if (sc.noise === 'brown') {
        data[i] = (lastOut + 0.02 * white) / 1.02;
        lastOut = data[i];
        data[i] *= 3.2;
      } else {
        data[i] = (lastOut + 0.08 * white) / 1.08;
        lastOut = data[i];
        data[i] *= 1.8;
      }
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = sc.freq || 500;

    const gain = ctx.createGain();
    gain.gain.value = prefs.volume * 0.25;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start();

    synthNode = src;
    synthGain = gain;
    isPlaying = true;
    usingFallback = true;
    updatePlayerUI();
  }

  async function playSoundscape(soundId) {
    const sc = SOUNDSCAPES.find((s) => s.id === soundId);
    if (!sc) return;

    // Clicking the currently playing track stops it
    if (activeSoundId === soundId && isPlaying) {
      vibrate(10);
      stopAmbient();
      return;
    }

    stopAmbient();
    const myToken = soundPlayToken;
    activeSoundId = soundId;
    vibrate(14);

    // Play from local Cache Storage if saved, otherwise stream on demand and cache; fall back to ambient synth offline
    const targetUrl = resolveSoundUrl(sc);
    const resolved = await resolveCachedSoundSrc(targetUrl);
    if (myToken !== soundPlayToken) {
      if (resolved.isObjectUrl) {
        try { URL.revokeObjectURL(resolved.src); } catch (e) {}
      }
      return;
    }

    if (resolved.isObjectUrl) {
      activeObjectUrl = resolved.src;
    }

    const audio = new Audio(resolved.src);
    audio.loop = true;
    audio.volume = prefs.volume;
    htmlAudio = audio;

    audio.play().then(() => {
      if (myToken !== soundPlayToken) return;
      isPlaying = true;
      usingFallback = false;
      updatePlayerUI();
    }).catch(() => {
      if (myToken !== soundPlayToken) return;
      if (htmlAudio === audio) {
        htmlAudio = null;
        revokeActiveObjectUrl();
        startProceduralFallback(sc);
      }
    });
  }

  function setAmbientVolume(val) {
    prefs.volume = Math.max(0, Math.min(1, Number(val)));
    savePrefs();
    if (htmlAudio) htmlAudio.volume = prefs.volume;
    if (synthGain) synthGain.gain.value = prefs.volume * 0.25;
  }

  // =========================================================================
  // 5. HOOK INTO SENSOORY ACTIONS (ZERO EDITING OF EXISTING LOGIC)
  // =========================================================================
  function attachSensooryHooks() {
    if (!window.Sensoory || window.Sensoory.__sensoryHooked) return;
    window.Sensoory.__sensoryHooked = true;

    const wrap = (methodName, hookFn) => {
      const orig = window.Sensoory[methodName];
      if (typeof orig !== 'function') return;
      window.Sensoory[methodName] = function (...args) {
        try { hookFn(...args); } catch (e) {}
        return orig.apply(this, args);
      };
    };

    wrap('setExperienceRating', (_expId, val) => {
      vibrate(Number(val) >= 4.5 ? [16, 28, 24] : 14);
      playStarSound(val);
    });

    wrap('removeExperienceRating', () => {
      vibrate(10);
      playTone(220, 0.08, 'sine', 0.05);
    });

    wrap('toggleReviewLike', () => {
      vibrate(12);
      playLikeSound();
    });

    wrap('toggleListLike', () => {
      vibrate(12);
      playLikeSound();
    });

    wrap('triggerSurpriseMe', () => {
      vibrate([12, 24, 18]);
      playShuffleSound();
    });

    wrap('navigate', () => {
      vibrate(6);
      playSoftTap();
    });
  }

  // =========================================================================
  // 6. FLOATING SENSORY PLAYER UI
  // =========================================================================
  let panelOpen = false;

  function renderPlayerShell() {
    if (document.getElementById('sensoory-sound-dock')) return;

    const dock = document.createElement('div');
    dock.id = 'sensoory-sound-dock';
    dock.className = 'fixed bottom-20 left-4 md:bottom-6 md:left-6 z-50 flex flex-col items-start gap-2.5';
    dock.innerHTML = `
      <div id="sensoory-sound-panel" class="hidden w-72 sm:w-80 bg-white border border-[#EAE8E1] rounded-2xl shadow-xl p-4 text-[#222222]">
        <div class="flex items-center justify-between pb-3 mb-3 border-b border-[#EAE8E1]">
          <div>
            <p class="font-bold text-sm leading-tight">Sensory Studio</p>
            <p id="sensoory-sound-subtitle" class="text-[11px] text-[#858585]">Ambient loops, SFX & haptics</p>
          </div>
          <button id="sensoory-panel-close" type="button" class="p-1 rounded-lg text-[#858585] hover:text-[#222222] hover:bg-[#FAF9F5]" aria-label="Close">✕</button>
        </div>

        <!-- Tactile & SFX Toggles -->
        <div class="grid grid-cols-2 gap-2 mb-3.5">
          <button id="toggle-sfx-btn" type="button" class="px-3 py-2 rounded-xl border text-xs font-semibold transition flex items-center justify-between"></button>
          <button id="toggle-haptics-btn" type="button" class="px-3 py-2 rounded-xl border text-xs font-semibold transition flex items-center justify-between"></button>
        </div>

        <!-- Volume Slider -->
        <div class="mb-3">
          <div class="flex justify-between text-[11px] text-[#858585] mb-1">
            <span>Ambient Volume</span>
            <span id="sensoory-vol-label">${Math.round(prefs.volume * 100)}%</span>
          </div>
          <input id="sensoory-vol-slider" type="range" min="0" max="1" step="0.05" value="${prefs.volume}" class="w-full accent-[#222222] cursor-pointer" />
        </div>

        <!-- Soundscape Grid -->
        <div id="sensoory-sound-grid" class="grid grid-cols-2 gap-1.5 max-h-48 overflow-y-auto pr-0.5"></div>
      </div>

      <button id="sensoory-sound-fab" type="button" class="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-full bg-[#222222] hover:bg-black text-[#FAF9F5] shadow-lg border border-[#3a3a3a] text-xs font-semibold transition cursor-pointer">
        <span id="sensoory-fab-dot" class="w-2 h-2 rounded-full bg-[#F6D978]"></span>
        <span id="sensoory-fab-label">Soundscapes</span>
      </button>
    `;

    document.body.appendChild(dock);

    document.getElementById('sensoory-sound-fab').onclick = () => {
      panelOpen = !panelOpen;
      vibrate(8);
      updatePlayerUI();
    };

    document.getElementById('sensoory-panel-close').onclick = () => {
      panelOpen = false;
      updatePlayerUI();
    };

    document.getElementById('toggle-sfx-btn').onclick = () => {
      prefs.sfx = !prefs.sfx;
      savePrefs();
      if (prefs.sfx) playLikeSound();
      updatePlayerUI();
    };

    document.getElementById('toggle-haptics-btn').onclick = () => {
      prefs.haptics = !prefs.haptics;
      savePrefs();
      if (prefs.haptics) vibrate([14, 24, 14]);
      updatePlayerUI();
    };

    document.getElementById('sensoory-vol-slider').oninput = (e) => {
      setAmbientVolume(e.target.value);
      document.getElementById('sensoory-vol-label').textContent = Math.round(prefs.volume * 100) + '%';
    };

    updatePlayerUI();
  }

  function updatePlayerUI() {
    const panel = document.getElementById('sensoory-sound-panel');
    if (!panel) return;

    panel.classList.toggle('hidden', !panelOpen);

    const sfxBtn = document.getElementById('toggle-sfx-btn');
    sfxBtn.className = `px-3 py-2 rounded-xl border text-xs font-semibold transition flex items-center justify-between ${
      prefs.sfx ? 'bg-[#FDF7DF] border-[#E6C04D] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#858585]'
    }`;
    sfxBtn.innerHTML = `<span>UI Sounds</span><span>${prefs.sfx ? 'ON' : 'OFF'}</span>`;

    const hapBtn = document.getElementById('toggle-haptics-btn');
    hapBtn.className = `px-3 py-2 rounded-xl border text-xs font-semibold transition flex items-center justify-between ${
      prefs.haptics ? 'bg-[#FDF7DF] border-[#E6C04D] text-[#222222]' : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#858585]'
    }`;
    hapBtn.innerHTML = `<span>Vibrate</span><span>${prefs.haptics ? 'ON' : 'OFF'}</span>`;

    const activeSc = SOUNDSCAPES.find((s) => s.id === activeSoundId);
    const fabLabel = document.getElementById('sensoory-fab-label');
    const fabDot = document.getElementById('sensoory-fab-dot');
    const subtitle = document.getElementById('sensoory-sound-subtitle');

    if (isPlaying && activeSc) {
      fabLabel.textContent = `Playing: ${activeSc.name}`;
      fabDot.className = 'w-2 h-2 rounded-full bg-[#F6D978] animate-ping';
      subtitle.textContent = usingFallback
        ? `Soft synth preview (add ${activeSc.id}.mp3 for HD audio)`
        : `Playing HD offline loop`;
    } else {
      fabLabel.textContent = 'Soundscapes';
      fabDot.className = 'w-2 h-2 rounded-full bg-[#F6D978]';
      subtitle.textContent = 'Ambient loops, SFX & haptics';
    }

    const grid = document.getElementById('sensoory-sound-grid');
    grid.innerHTML = SOUNDSCAPES.map((sc) => {
      const playingThis = isPlaying && activeSoundId === sc.id;
      return `
        <button type="button" data-sc-id="${sc.id}" class="sensoory-sc-btn text-left px-2.5 py-2 rounded-xl border text-[11px] font-semibold transition ${
          playingThis
            ? 'bg-[#F6D978] border-[#D8B43C] text-[#222222]'
            : 'bg-[#FAF9F5] border-[#EAE8E1] text-[#444444] hover:border-[#222222]'
        }">
          <div class="truncate">${playingThis ? '❚❚ ' : '▶ '}${sc.name}</div>
        </button>
      `;
    }).join('');

    grid.querySelectorAll('.sensoory-sc-btn').forEach((btn) => {
      btn.onclick = () => playSoundscape(btn.dataset.scId);
    });
  }

  // Initialize cleanly once DOM & window.Sensoory are ready
  function boot() {
    renderPlayerShell();
    attachSensooryHooks();
    // Retry hook briefly in case module script finishes after DOMContentLoaded
    let tries = 0;
    const timer = setInterval(() => {
      attachSensooryHooks();
      if ((window.Sensoory && window.Sensoory.__sensoryHooked) || ++tries > 30) {
        clearInterval(timer);
      }
    }, 150);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
