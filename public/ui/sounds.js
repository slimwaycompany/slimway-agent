// SlimWay sounds — WebAudio melody generators, no audio files
// Exposes: window.ui.playSound(type), window.ui.testSound(type, soundCode, volume),
//          window.ui.updateSoundPrefs(prefs, policy), window.ui.initSounds(),
//          window.ui.MELODY_NAMES, window.ui.DEFAULT_SOUNDS
(function () {
  'use strict';

  var _ctx = null;
  var _masterGain = null;
  var _compressor = null;
  var _prefs = { enabled: false, volume: 70, events: {} };
  var _prefsLoaded = false;
  var _lastSoundAt = 0;
  var _swFocused = true; // assume focused on first load
  var _swBC = null;

  var MELODY_NAMES = ['rise','double','alert','knock','chord','ping','splash','calm','bell','marimba','gong','pip','chime','fanfare'];

  var DEFAULT_SOUNDS = {
    new_lead:       'rise',
    touch_due:      'double',
    task_due:       'alert',
    booking_missed: 'knock',
    shift_start:    'chord',
    message:        'ping',
    feed:           'splash',
    notify:         'ping',
    summary_open:   'calm',
  };

  function getCtx() {
    if (!_ctx) {
      try {
        _ctx = new (window.AudioContext || window.webkitAudioContext)();
        _compressor = _ctx.createDynamicsCompressor();
        _compressor.threshold.setValueAtTime(-20, _ctx.currentTime);
        _compressor.knee.setValueAtTime(10, _ctx.currentTime);
        _compressor.ratio.setValueAtTime(4, _ctx.currentTime);
        _compressor.attack.setValueAtTime(0.003, _ctx.currentTime);
        _compressor.release.setValueAtTime(0.1, _ctx.currentTime);
        _masterGain = _ctx.createGain();
        _masterGain.connect(_compressor);
        _compressor.connect(_ctx.destination);
      } catch (e) { return null; }
    }
    if (_ctx.state === 'suspended') { try { _ctx.resume(); } catch (e) {} }
    return _ctx;
  }

  function setMasterVolume(vol) {
    if (!_masterGain || !_ctx) return;
    // vol 0–100 → gain 0.0–1.5 (100 is notably louder than the old per-oscillator 0.2 peaks)
    _masterGain.gain.setValueAtTime((vol / 100) * 1.5, _ctx.currentTime);
  }

  function unlockCtx() {
    var c = getCtx();
    if (c && c.state !== 'suspended') {
      document.removeEventListener('click', unlockCtx, true);
      document.removeEventListener('keydown', unlockCtx, true);
    }
  }
  document.addEventListener('click', unlockCtx, true);
  document.addEventListener('keydown', unlockCtx, true);

  // BroadcastChannel: last-focused window plays; others suppress
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      _swBC = new BroadcastChannel('sw-sounds');
      _swBC.onmessage = function (e) {
        if (e.data === 'focused') _swFocused = false;
        if (e.data === 'played') _lastSoundAt = Date.now(); // sync anti-spam
      };
    }
  } catch (e) {}

  window.addEventListener('focus', function () {
    _swFocused = true;
    if (_swBC) _swBC.postMessage('focused');
  });

  function loadPrefs() {
    if (_prefsLoaded) return;
    _prefsLoaded = true;
    fetch('/kviz/api/me/prefs/sounds', { credentials: 'include' })
      .then(function (r) { return r.ok ? r.json() : {}; })
      .then(function (d) {
        if (d.effective) _prefs = d.effective;
        else if (d.enabled !== undefined) _prefs = d; // old flat format, server migrates
      })
      .catch(function () {});
  }
  loadPrefs();

  // tone: connects to masterGain (or destination if masterGain not ready)
  function tone(ctx, freq, startAt, dur, gainVal, waveType) {
    var osc = ctx.createOscillator();
    var env = ctx.createGain();
    osc.type = waveType || 'sine';
    osc.frequency.setValueAtTime(freq, startAt);
    env.gain.setValueAtTime(0, startAt);
    env.gain.linearRampToValueAtTime(gainVal, startAt + 0.02);
    env.gain.setValueAtTime(gainVal, startAt + dur - 0.03);
    env.gain.linearRampToValueAtTime(0, startAt + dur);
    osc.connect(env);
    env.connect(_masterGain || ctx.destination);
    osc.start(startAt);
    osc.stop(startAt + dur);
  }

  var MELODIES = {
    // 8 renamed from original
    rise: function (ctx, t) {
      tone(ctx, 440, t,      0.12, 0.18, 'sine');
      tone(ctx, 554, t+0.1,  0.12, 0.18, 'sine');
      tone(ctx, 659, t+0.2,  0.18, 0.22, 'sine');
    },
    double: function (ctx, t) {
      tone(ctx, 523, t,      0.1, 0.16, 'sine');
      tone(ctx, 523, t+0.18, 0.1, 0.12, 'sine');
    },
    alert: function (ctx, t) {
      tone(ctx, 494, t,      0.12, 0.17, 'triangle');
      tone(ctx, 440, t+0.12, 0.12, 0.17, 'triangle');
      tone(ctx, 392, t+0.24, 0.16, 0.17, 'triangle');
    },
    knock: function (ctx, t) {
      tone(ctx, 880, t,      0.08, 0.2,  'square');
      tone(ctx, 880, t+0.14, 0.08, 0.15, 'square');
    },
    chord: function (ctx, t) {
      tone(ctx, 523, t, 0.4, 0.14, 'sine');
      tone(ctx, 659, t, 0.4, 0.14, 'sine');
      tone(ctx, 784, t, 0.4, 0.14, 'sine');
    },
    ping: function (ctx, t) {
      tone(ctx, 740, t,      0.1,  0.18, 'sine');
      tone(ctx, 622, t+0.12, 0.14, 0.14, 'sine');
    },
    splash: function (ctx, t) {
      tone(ctx, 587, t,      0.08, 0.14, 'sine');
      tone(ctx, 740, t+0.09, 0.14, 0.18, 'sine');
    },
    calm: function (ctx, t) {
      tone(ctx, 440, t, 0.3, 0.14, 'sine');
    },
    // 6 new
    bell: function (ctx, t) {
      tone(ctx, 1047, t,      0.08, 0.22, 'sine');
      tone(ctx, 523,  t,      0.3,  0.08, 'sine');
      tone(ctx, 1047, t+0.35, 0.1,  0.14, 'sine');
    },
    marimba: function (ctx, t) {
      tone(ctx, 523,  t,     0.09, 0.2, 'triangle');
      tone(ctx, 659,  t+0.1, 0.09, 0.2, 'triangle');
      tone(ctx, 784,  t+0.2, 0.09, 0.2, 'triangle');
      tone(ctx, 1047, t+0.3, 0.09, 0.2, 'triangle');
    },
    gong: function (ctx, t) {
      tone(ctx, 196, t,     0.6, 0.18, 'sine');
      tone(ctx, 294, t,     0.6, 0.08, 'sine');
      tone(ctx, 98,  t+0.1, 0.5, 0.06, 'sine');
    },
    pip: function (ctx, t) {
      tone(ctx, 880, t, 0.06, 0.15, 'sine');
    },
    chime: function (ctx, t) {
      tone(ctx, 1319, t,      0.07, 0.18, 'sine');
      tone(ctx, 1047, t+0.08, 0.07, 0.16, 'sine');
      tone(ctx, 880,  t+0.16, 0.07, 0.18, 'sine');
      tone(ctx, 1047, t+0.26, 0.09, 0.14, 'sine');
    },
    fanfare: function (ctx, t) {
      tone(ctx, 523,  t,     0.1, 0.18, 'square');
      tone(ctx, 659,  t+0.1, 0.1, 0.18, 'square');
      tone(ctx, 784,  t+0.2, 0.1, 0.18, 'square');
      tone(ctx, 1047, t+0.3, 0.2, 0.2,  'square');
    },
  };

  function isEnabled(eventType) {
    if (!_prefs.enabled) return false;
    var ev = _prefs.events && _prefs.events[eventType];
    if (ev && ev.on === false) return false;
    return true;
  }

  function getEffectiveSound(eventType) {
    var ev = _prefs.events && _prefs.events[eventType];
    var code = (ev && ev.sound) ? ev.sound : (DEFAULT_SOUNDS[eventType] || 'ping');
    return MELODIES[code] ? code : (DEFAULT_SOUNDS[eventType] || 'ping');
  }

  function getEffectiveVolume(eventType) {
    var masterVol = typeof _prefs.volume === 'number' ? _prefs.volume : 70;
    var ev = _prefs.events && _prefs.events[eventType];
    return (ev && typeof ev.volume === 'number') ? ev.volume : masterVol;
  }

  function playMelody(soundCode, vol) {
    var ctx = getCtx();
    if (!ctx) return;
    var fn = MELODIES[soundCode];
    if (!fn) return;
    setMasterVolume(vol);
    try { fn(ctx, ctx.currentTime + 0.05); } catch (e) {}
    _lastSoundAt = Date.now();
    if (_swBC) _swBC.postMessage('played');
  }

  function playSound(eventType) {
    if (!isEnabled(eventType)) return;
    if (!_swFocused) return;
    if (Date.now() - _lastSoundAt < 5000) return; // anti-spam: max 1 per 5s
    playMelody(getEffectiveSound(eventType), getEffectiveVolume(eventType));
  }

  // Bypasses anti-spam and focus check — for settings preview
  function testSound(eventType, soundCode, volume) {
    var ctx = getCtx();
    if (!ctx) return;
    var code = soundCode || getEffectiveSound(eventType || 'ping');
    var vol = typeof volume === 'number' ? volume : getEffectiveVolume(eventType || 'ping');
    if (!MELODIES[code]) return;
    setMasterVolume(vol);
    try { MELODIES[code](ctx, ctx.currentTime + 0.05); } catch (e) {}
  }

  function updateSoundPrefs(newPrefs, newPolicy) {
    if (newPrefs) _prefs = newPrefs;
    // newPolicy not stored locally — server enforces it
    void newPolicy;
  }

  window.ui = window.ui || {};
  window.ui.playSound       = playSound;
  window.ui.testSound       = testSound;
  window.ui.updateSoundPrefs = updateSoundPrefs;
  window.ui.initSounds      = function () { getCtx(); loadPrefs(); };
  window.ui.MELODY_NAMES    = MELODY_NAMES;
  window.ui.DEFAULT_SOUNDS  = DEFAULT_SOUNDS;
}());
