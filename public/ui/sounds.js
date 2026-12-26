// SlimWay sounds — mp3 files via AudioContext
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
  var _swFocused = true;
  var _swBC = null;
  var _buffers = {};

  // gain multiplier, start and end offset (seconds); end -1 = play to end of file
  var SOUND_FILES = {
    '2toon':   { gain: 2.2,  start: 0,    end: 1.0 },
    'ok':      { gain: 1.1,  start: 0,    end: 0.6 },
    'classic': { gain: 0.36, start: 0,    end: 0.95 },
    'crash':   { gain: 0.62, start: 0,    end: 1.05 },
    'disck':   { gain: 0.5,  start: 0.65, end: 1.0 },
    'error':   { gain: 2.9,  start: 0.58, end: 0.95 },
    'hw':      { gain: 0.56, start: 0,    end: 1.25 },
    'old':     { gain: 1.07, start: 0,    end: 1.7 },
    'old2':    { gain: 3.9,  start: 0,    end: 1.4 },
    'rim':     { gain: 1.4,  start: 0,    end: 1.3 },
    'steam':   { gain: 2.6,  start: 0,    end: -1 },
    'toon':    { gain: 0.54, start: 0,    end: 1.0 },
  };

  // Legacy generated-melody names → treat as "use default"
  var LEGACY_NAMES = ['rise','double','alert','knock','chord','ping','splash','calm','bell','marimba','gong','pip','chime','fanfare'];

  var MELODY_NAMES = Object.keys(SOUND_FILES);

  var DEFAULT_SOUNDS = {
    new_lead:       '2toon',
    touch_due:      'toon',
    task_due:       'error',
    booking_missed: 'disck',
    shift_start:    'classic',
    message:        'steam',
    feed:           'ok',
    notify:         'old',
    summary_open:   'hw',
    achievement:    'crash',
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

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      _swBC = new BroadcastChannel('sw-sounds');
      _swBC.onmessage = function (e) {
        if (e.data === 'focused') _swFocused = false;
        if (e.data === 'played') _lastSoundAt = Date.now();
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
        else if (d.enabled !== undefined) _prefs = d;
      })
      .catch(function () {});
  }
  loadPrefs();

  function getBuffer(name) {
    var cached = _buffers[name];
    if (cached) return Promise.resolve(cached);
    var ctx = getCtx();
    if (!ctx) return Promise.reject(new Error('no ctx'));
    var p = fetch('/ui/sounds/' + name + '.mp3')
      .then(function (r) { return r.arrayBuffer(); })
      .then(function (ab) {
        return new Promise(function (resolve, reject) {
          ctx.decodeAudioData(ab, resolve, reject);
        });
      })
      .then(function (buf) { _buffers[name] = buf; return buf; })
      .catch(function (err) { delete _buffers[name]; throw err; });
    _buffers[name] = p;
    return p;
  }

  function doPlay(soundCode, vol) {
    var params = SOUND_FILES[soundCode];
    if (!params) return;
    getBuffer(soundCode).then(function (buf) {
      if (!buf || !_ctx || !_masterGain) return;
      var startOff = params.start;
      var endOff = params.end > 0 ? params.end : buf.duration;
      if (endOff > buf.duration) endOff = buf.duration;
      var duration = Math.max(0, endOff - startOff);
      if (duration < 0.01) return;
      setMasterVolume(vol);
      var when = _ctx.currentTime + 0.05;
      var gainNode = _ctx.createGain();
      gainNode.gain.setValueAtTime(params.gain, _ctx.currentTime);
      if (duration > 0.1) {
        gainNode.gain.setValueAtTime(params.gain, when + duration - 0.05);
        gainNode.gain.linearRampToValueAtTime(0, when + duration);
      }
      gainNode.connect(_masterGain);
      var src = _ctx.createBufferSource();
      src.buffer = buf;
      src.connect(gainNode);
      src.start(when, startOff, duration);
    }).catch(function () {});
  }

  function resolveSound(code) {
    if (!code || LEGACY_NAMES.indexOf(code) >= 0) return null;
    return SOUND_FILES[code] ? code : null;
  }

  function isEnabled(eventType) {
    if (!_prefs.enabled) return false;
    var ev = _prefs.events && _prefs.events[eventType];
    if (ev && ev.on === false) return false;
    return true;
  }

  function getEffectiveSound(eventType) {
    var ev = _prefs.events && _prefs.events[eventType];
    var code = (ev && ev.sound) ? resolveSound(ev.sound) : null;
    return code || DEFAULT_SOUNDS[eventType] || 'ok';
  }

  function getEffectiveVolume(eventType) {
    var masterVol = typeof _prefs.volume === 'number' ? _prefs.volume : 70;
    var ev = _prefs.events && _prefs.events[eventType];
    return (ev && typeof ev.volume === 'number') ? ev.volume : masterVol;
  }

  function playSound(eventType) {
    if (!isEnabled(eventType)) return;
    if (!_swFocused) return;
    if (Date.now() - _lastSoundAt < 5000) return;
    _lastSoundAt = Date.now();
    if (_swBC) _swBC.postMessage('played');
    doPlay(getEffectiveSound(eventType), getEffectiveVolume(eventType));
  }

  // Bypasses anti-spam and focus check — for settings preview
  function testSound(eventType, soundCode, volume) {
    var code = soundCode ? resolveSound(soundCode) : null;
    if (!code && eventType) code = getEffectiveSound(eventType);
    if (!code) code = 'ok';
    var vol = typeof volume === 'number' ? volume : getEffectiveVolume(eventType || 'feed');
    doPlay(code, vol);
  }

  function updateSoundPrefs(newPrefs, newPolicy) {
    if (newPrefs) _prefs = newPrefs;
    void newPolicy;
  }

  window.ui = window.ui || {};
  window.ui.playSound        = playSound;
  window.ui.testSound        = testSound;
  window.ui.updateSoundPrefs = updateSoundPrefs;
  window.ui.initSounds       = function () { getCtx(); loadPrefs(); };
  window.ui.MELODY_NAMES     = MELODY_NAMES;
  window.ui.DEFAULT_SOUNDS   = DEFAULT_SOUNDS;
}());
