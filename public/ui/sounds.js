// SlimWay sounds — WebAudio melody generators, no audio files
// Exposes window.ui.playSound(type) and window.ui.initSounds()
(function () {
  'use strict';
  var _ctx = null;
  var _prefs = { enabled: false };
  var _prefsLoaded = false;

  function getCtx() {
    if (!_ctx) {
      try { _ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; }
    }
    if (_ctx.state === 'suspended') { try { _ctx.resume(); } catch(e) {} }
    return _ctx;
  }

  // Unlock AudioContext on first user gesture
  function unlockCtx() {
    if (_ctx && _ctx.state !== 'suspended') return;
    getCtx();
    document.removeEventListener('click', unlockCtx, true);
    document.removeEventListener('keydown', unlockCtx, true);
  }
  document.addEventListener('click', unlockCtx, true);
  document.addEventListener('keydown', unlockCtx, true);

  // Load prefs from server once
  function loadPrefs() {
    if (_prefsLoaded) return;
    _prefsLoaded = true;
    fetch('/kviz/api/me/prefs/sounds', { credentials: 'include' })
      .then(function(r) { return r.ok ? r.json() : {}; })
      .then(function(d) { _prefs = d; })
      .catch(function() {});
  }
  loadPrefs();

  function isEnabled(type) {
    if (!_prefs.enabled) return false;
    if (_prefs[type] === false) return false;
    return true;
  }

  // Play a tone: freq (Hz), duration (s), type (sine/square/triangle/sawtooth), gain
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
    env.connect(ctx.destination);
    osc.start(startAt);
    osc.stop(startAt + dur);
  }

  var SOUNDS = {
    // Новая заявка: короткий восходящий мотив
    new_lead: function(ctx, t) {
      tone(ctx, 440, t,       0.12, 0.18, 'sine');
      tone(ctx, 554, t+0.1,  0.12, 0.18, 'sine');
      tone(ctx, 659, t+0.2,  0.18, 0.22, 'sine');
    },
    // Касание на сегодня: мягкий двойной пинг
    touch_due: function(ctx, t) {
      tone(ctx, 523, t,       0.1, 0.16, 'sine');
      tone(ctx, 523, t+0.18, 0.1, 0.12, 'sine');
    },
    // Задача просрочена: три нисходящих тона
    task_due: function(ctx, t) {
      tone(ctx, 494, t,       0.12, 0.17, 'triangle');
      tone(ctx, 440, t+0.12, 0.12, 0.17, 'triangle');
      tone(ctx, 392, t+0.24, 0.16, 0.17, 'triangle');
    },
    // Запись без статуса: резкий короткий сигнал
    booking_missed: function(ctx, t) {
      tone(ctx, 880, t,      0.08, 0.2, 'square');
      tone(ctx, 880, t+0.14, 0.08, 0.15, 'square');
    },
    // Начало смены: торжественный аккорд
    shift_start: function(ctx, t) {
      tone(ctx, 523, t, 0.4, 0.14, 'sine');
      tone(ctx, 659, t, 0.4, 0.14, 'sine');
      tone(ctx, 784, t, 0.4, 0.14, 'sine');
    },
    // Новое сообщение в чате: мягкий пинг
    message: function(ctx, t) {
      tone(ctx, 740, t,       0.1, 0.18, 'sine');
      tone(ctx, 622, t+0.12, 0.14, 0.14, 'sine');
    },
    // Новая публикация в ленте: лёгкий всплеск
    feed: function(ctx, t) {
      tone(ctx, 587, t,       0.08, 0.14, 'sine');
      tone(ctx, 740, t+0.09, 0.14, 0.18, 'sine');
    },
    // Открытие сводки: спокойный одиночный тон
    summary_open: function(ctx, t) {
      tone(ctx, 440, t, 0.3, 0.14, 'sine');
    },
  };

  function playSound(type) {
    if (!isEnabled(type)) return;
    var ctx = getCtx();
    if (!ctx) return;
    var fn = SOUNDS[type];
    if (!fn) return;
    try { fn(ctx, ctx.currentTime + 0.05); } catch (e) {}
  }

  // Expose on window.ui (merge with existing ui if present)
  window.ui = window.ui || {};
  window.ui.playSound = playSound;
  window.ui.initSounds = function() { getCtx(); loadPrefs(); };
}());
