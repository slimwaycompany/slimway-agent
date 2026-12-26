(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var origin = location.origin;

  // Branch switcher
  var SW_BRANCH = window.SW_BRANCH || { active: null, branches: [] };

  function escHtml(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

  function renderBranchLine() {
    var el = $('ua-branch');
    if (!el) return;
    var branches = SW_BRANCH.branches;
    var active = SW_BRANCH.active;
    if (!active || branches.length === 0) return;
    var label = active.short_code + (active.city ? ' · ' + active.city : '');
    if (branches.length <= 1) {
      el.innerHTML = '<div style="font-size:12px;color:var(--text-2);padding-bottom:8px;padding-top:2px">📍 ' + escHtml(label) + '</div>';
      return;
    }
    var html = '<div style="margin-bottom:10px"><div style="font-size:11px;color:var(--text-2);margin-bottom:4px">Филиал</div>';
    html += '<select id="ua-branch-select" style="width:100%;font-size:13px;padding:5px 8px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);cursor:pointer;font-family:inherit">';
    for (var i = 0; i < branches.length; i++) {
      var b = branches[i];
      var sel = b.active ? ' selected' : '';
      html += '<option value="' + escHtml(b.id) + '"' + sel + '>' + escHtml(b.short_code + (b.city ? ' · ' + b.city : '')) + '</option>';
    }
    html += '</select></div>';
    el.innerHTML = html;
    var selEl = $('ua-branch-select');
    if (selEl) {
      selEl.onchange = function () {
        var newId = selEl.value;
        fetch('/kviz/api/me/branch', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ branch_id: newId }), credentials: 'include' })
          .then(function (r) { return r.json(); })
          .then(function (d) { if (d.ok) location.reload(); })
          .catch(function () {});
      };
    }
  }

  // State
  var currentTab          = null;
  var agentAlertCount     = 0;
  var kvizDraftCount      = 0;
  var managerOverdueCount = 0;
  var chatsUnreadCount    = 0;
  var kvizCreated         = false;
  var measureCreated      = false;
  var reportsCreated      = false;
  var dashboardsCreated   = false;
  var scheduleCreated     = false;
  var clientsCreated      = false;
  var funnelCreated       = false;
  var cashierCreated      = false;
  var bpCreated           = false;
  var tasksCreated        = false;
  var skladCreated        = false;
  var serviceCreated      = false;
  var serviceAlertCount   = 0;
  var chatsCreated        = false;
  var settingsCreated     = false;
  var feedCreated         = false;
  var ideasCreated        = false;
  var bpNewCount          = 0;
  var tasksBadgeCount     = 0;
  var bellUnreadCount     = 0;
  var teamChatUnreadCount = 0;

  // ── Badge helpers ───────────────────────────────────────────────────────────
  function setBadge(id, n) {
    var el = $(id);
    if (!el) return;
    if (n > 0) { el.textContent = String(n); el.style.display = 'inline-flex'; }
    else       { el.style.display = 'none'; }
  }

  function updateBadges() {
    var chatsNew   = (currentTab === 'chats')   ? 0 : chatsUnreadCount;
    var bpNew      = (currentTab === 'bp')      ? 0 : bpNewCount;
    var tasksNew   = (currentTab === 'tasks')   ? 0 : tasksBadgeCount;
    var serviceNew = (currentTab === 'service') ? 0 : serviceAlertCount;
    setBadge('badge-tab-kviz',        kvizDraftCount);
    setBadge('badge-tab-chats',       chatsNew);
    setBadge('badge-tab-bp',          bpNew);
    setBadge('badge-tab-tasks',       tasksNew);
    setBadge('badge-tab-service',     serviceNew);
    setBadge('badge-choice-kviz',     kvizDraftCount);
    setBadge('badge-choice-chats',    chatsNew);
    setBadge('badge-choice-bp',       bpNewCount);
    setBadge('badge-choice-tasks',    tasksBadgeCount);
    setBadge('badge-choice-service',  serviceAlertCount);
    setBadge('rail-badge-team-chat',  teamChatUnreadCount);
    updateDrawerBadges();
  }

  function hidePanes() {
    var ids = ['feed-pane', 'kviz-pane', 'measure-pane', 'reports-pane', 'dashboards-pane',
               'schedule-pane', 'clients-pane', 'funnel-pane', 'chats-pane', 'cashier-pane', 'tasks-pane', 'bp-pane', 'sklad-pane', 'service-pane', 'settings-pane', 'ideas-pane'];
    for (var i = 0; i < ids.length; i++) {
      var p = $(ids[i]);
      if (p) p.classList.add('hidden');
    }
    var tabs = ['tab-btn-feed', 'tab-btn-kviz', 'tab-btn-measure', 'tab-btn-reports', 'tab-btn-dashboards',
                'tab-btn-schedule', 'tab-btn-clients', 'tab-btn-funnel', 'tab-btn-chats', 'tab-btn-cashier', 'tab-btn-tasks', 'tab-btn-bp', 'tab-btn-sklad', 'tab-btn-service', 'tab-btn-settings'];
    for (var j = 0; j < tabs.length; j++) {
      var b = $(tabs[j]);
      if (b) b.classList.remove('active');
    }
  }

  // ── Tab persistence ─────────────────────────────────────────────────────────
  function saveTab(name) {
    try {
      localStorage.setItem('sw-last-tab', name);
      sessionStorage.setItem('sw-session', '1');
    } catch (e) {}
  }

  // ── Tab switching ───────────────────────────────────────────────────────────
  var TAB_HOME = {
    feed:     '/kviz/crm/feed',
    ideas:    '/kviz/crm/ideas',
    kviz:     '/kviz/',
    measure:  '/kviz/measure',
    reports:    '/kviz/reports',
    dashboards: '/kviz/dashboards',
    schedule: '/kviz/crm/schedule',
    clients:  '/kviz/crm/clients',
    funnel:   '/kviz/crm/funnel',
    chats:    '/kviz/crm/chats',
    cashier:  '/kviz/crm/cashier',
    tasks:    '/kviz/crm/tasks',
    bp:       '/kviz/crm/bp',
    sklad:    '/kviz/crm/sklad',
    service:  '/kviz/crm/service',
    settings: '/kviz/crm/settings',
  };
  var TAB_FRAME = {
    feed:     'feed-iframe',
    ideas:    'ideas-iframe',
    kviz:     'kviz-iframe',
    measure:  'measure-iframe',
    reports:    'reports-iframe',
    dashboards: 'dashboards-iframe',
    schedule: 'schedule-iframe',
    clients:  'clients-iframe',
    funnel:   'funnel-iframe',
    chats:    'chats-iframe',
    cashier:  'cashier-iframe',
    tasks:    'tasks-iframe',
    bp:       'bp-iframe',
    sklad:    'sklad-iframe',
    service:  'service-iframe',
    settings: 'settings-iframe',
  };
  // tab name → catalog block key (cashier → kassa)
  var TAB_BLOCK = {
    feed:'feed', ideas:'ideas',
    schedule:'schedule', clients:'clients',
    funnel:'funnel', chats:'chats', cashier:'kassa', tasks:'tasks', bp:'bp', sklad:'sklad', service:'service', kviz:'kviz', measure:'measure',
    reports:'reports', dashboards:'dashboards', settings:'settings',
  };
  function canTab(name) {
    var block = TAB_BLOCK[name];
    if (!block) return false;
    var prefix = block + '.';
    var perms = window.SW_PERMS;
    if (!perms) return true;
    if (Object.keys(perms).some(function(k) { return k.indexOf(prefix) === 0; })) return true;
    // fallback: check SW_ACCESS directly (v3 tree users whose perms may be empty)
    var access = window.SW_ACCESS;
    if (!access) return false;
    return Object.keys(access).some(function(item) {
      if (item.indexOf(prefix) !== 0) return false;
      var actions = access[item];
      return Object.keys(actions).some(function(a) { return actions[a].scope !== 'none'; });
    });
  }

  function lazyIframe(paneId, iframeId, src) {
    var f = document.createElement('iframe');
    f.id = iframeId; f.className = 'frame';
    f.src = src; f.setAttribute('allow', 'camera; clipboard-write');
    var pane = $(paneId);
    if (!pane) return;
    pane.appendChild(f);
  }

  function scrollTabIntoView(name) {
    var btn = $('tab-btn-' + name);
    if (btn) btn.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
  }

  function showTab(name) {
    if (!canTab(name)) return;
    if (currentTab === name) {
      var fr = $(TAB_FRAME[name]);
      if (fr) {
        var home = TAB_HOME[name];
        // For React-based tabs send a message so the SPA navigates to root without full reload
        if (name !== 'agent' && fr.contentWindow) {
          try { fr.contentWindow.postMessage({ type: 'sw-nav-home', home: home }, origin); } catch (e) {}
        } else {
          fr.src = home;
        }
      }
      return;
    }
    currentTab = name;
    $('choice-screen').style.display = 'none';
    $('top-bar').style.display = 'flex';
    hidePanes();
    saveTab(name);
    setTimeout(function() { scrollTabIntoView(name); }, 50);

    if (name === 'feed') {
      var fdp = $('feed-pane');
      if (!fdp) return;
      fdp.classList.remove('hidden');
      var fdtb = $('tab-btn-feed');
      if (fdtb) fdtb.classList.add('active');
      if (!feedCreated) {
        lazyIframe('feed-pane', 'feed-iframe', '/kviz/crm/feed');
        feedCreated = true;
      }
      history.replaceState(null, '', '#feed');

    } else if (name === 'ideas') {
      var idp = $('ideas-pane');
      if (!idp) return;
      idp.classList.remove('hidden');
      if (!ideasCreated) {
        lazyIframe('ideas-pane', 'ideas-iframe', '/kviz/crm/ideas');
        ideasCreated = true;
      }
      history.replaceState(null, '', '#ideas');

    } else if (name === 'schedule') {
      var sp = $('schedule-pane');
      if (!sp) return;
      sp.classList.remove('hidden');
      $('tab-btn-schedule').classList.add('active');
      if (!scheduleCreated) {
        lazyIframe('schedule-pane', 'schedule-iframe', '/kviz/crm/schedule');
        scheduleCreated = true;
      }
      history.replaceState(null, '', '#schedule');

    } else if (name === 'clients') {
      var cp = $('clients-pane');
      if (!cp) return;
      cp.classList.remove('hidden');
      $('tab-btn-clients').classList.add('active');
      if (!clientsCreated) {
        lazyIframe('clients-pane', 'clients-iframe', '/kviz/crm/clients');
        clientsCreated = true;
      }
      history.replaceState(null, '', '#clients');

    } else if (name === 'funnel') {
      var fp = $('funnel-pane');
      if (!fp) return;
      fp.classList.remove('hidden');
      $('tab-btn-funnel').classList.add('active');
      if (!funnelCreated) {
        lazyIframe('funnel-pane', 'funnel-iframe', '/kviz/crm/funnel');
        funnelCreated = true;
      }
      history.replaceState(null, '', '#funnel');

    } else if (name === 'chats') {
      var chp = $('chats-pane');
      if (!chp) return;
      chp.classList.remove('hidden');
      var ctb = $('tab-btn-chats');
      if (ctb) ctb.classList.add('active');
      if (!chatsCreated) {
        lazyIframe('chats-pane', 'chats-iframe', '/kviz/crm/chats');
        chatsCreated = true;
      }
      history.replaceState(null, '', '#chats');

    } else if (name === 'cashier') {
      var xp = $('cashier-pane');
      if (!xp) return;
      xp.classList.remove('hidden');
      $('tab-btn-cashier').classList.add('active');
      if (!cashierCreated) {
        lazyIframe('cashier-pane', 'cashier-iframe', '/kviz/crm/cashier');
        cashierCreated = true;
      }
      history.replaceState(null, '', '#cashier');

    } else if (name === 'tasks') {
      var tkp = $('tasks-pane');
      if (!tkp) return;
      tkp.classList.remove('hidden');
      var tktb = $('tab-btn-tasks');
      if (tktb) tktb.classList.add('active');
      if (!tasksCreated) {
        lazyIframe('tasks-pane', 'tasks-iframe', '/kviz/crm/tasks');
        tasksCreated = true;
      }
      history.replaceState(null, '', '#tasks');

    } else if (name === 'bp') {
      var bpp = $('bp-pane');
      if (!bpp) return;
      bpp.classList.remove('hidden');
      var bptb = $('tab-btn-bp');
      if (bptb) bptb.classList.add('active');
      if (!bpCreated) {
        lazyIframe('bp-pane', 'bp-iframe', '/kviz/crm/bp');
        bpCreated = true;
      }
      history.replaceState(null, '', '#bp');

    } else if (name === 'sklad') {
      var skp = $('sklad-pane');
      if (!skp) return;
      skp.classList.remove('hidden');
      var sktb = $('tab-btn-sklad');
      if (sktb) sktb.classList.add('active');
      if (!skladCreated) {
        lazyIframe('sklad-pane', 'sklad-iframe', '/kviz/crm/sklad');
        skladCreated = true;
      }
      history.replaceState(null, '', '#sklad');

    } else if (name === 'service') {
      var svp = $('service-pane');
      if (!svp) return;
      svp.classList.remove('hidden');
      var svtb = $('tab-btn-service');
      if (svtb) svtb.classList.add('active');
      if (!serviceCreated) {
        lazyIframe('service-pane', 'service-iframe', '/kviz/crm/service');
        serviceCreated = true;
      }
      history.replaceState(null, '', '#service');

    } else if (name === 'kviz') {
      var kp = $('kviz-pane');
      if (!kp) return;
      kp.classList.remove('hidden');
      var ktb = $('tab-btn-kviz');
      if (ktb) ktb.classList.add('active');
      if (!kvizCreated) {
        lazyIframe('kviz-pane', 'kviz-iframe', '/kviz/');
        kvizCreated = true;
      }
      history.replaceState(null, '', '#kviz');

    } else if (name === 'measure') {
      $('measure-pane').classList.remove('hidden');
      $('tab-btn-measure').classList.add('active');
      if (!measureCreated) {
        lazyIframe('measure-pane', 'measure-iframe', '/kviz/measure');
        measureCreated = true;
      }
      history.replaceState(null, '', '#measure');

    } else if (name === 'reports') {
      var rp = $('reports-pane');
      if (!rp) return;
      rp.classList.remove('hidden');
      var trb = $('tab-btn-reports');
      if (trb) trb.classList.add('active');
      if (!reportsCreated) {
        lazyIframe('reports-pane', 'reports-iframe', '/kviz/reports');
        reportsCreated = true;
      }
      history.replaceState(null, '', '#reports');

    } else if (name === 'dashboards') {
      var dshp = $('dashboards-pane');
      if (!dshp) return;
      dshp.classList.remove('hidden');
      var dshtb = $('tab-btn-dashboards');
      if (dshtb) dshtb.classList.add('active');
      if (!dashboardsCreated) {
        lazyIframe('dashboards-pane', 'dashboards-iframe', '/kviz/dashboards');
        dashboardsCreated = true;
      }
      history.replaceState(null, '', '#dashboards');

    } else if (name === 'settings') {
      var stp = $('settings-pane');
      if (!stp) return;
      stp.classList.remove('hidden');
      var stb = $('tab-btn-settings');
      if (stb) stb.classList.add('active');
      if (!settingsCreated) {
        lazyIframe('settings-pane', 'settings-iframe', '/kviz/crm/settings');
        settingsCreated = true;
      }
      history.replaceState(null, '', '#settings');
    }

    updateDrawerBadges();
    updateDrawerState(name);
    updateBadges();
  }

  // ── Choice buttons ──────────────────────────────────────────────────────────
  if ($('choice-feed'))    $('choice-feed').onclick    = function () { showTab('feed'); };
  if ($('choice-kviz'))   $('choice-kviz').onclick   = function () { showTab('kviz'); };
  if ($('choice-measure')) $('choice-measure').onclick = function () { showTab('measure'); };
  if ($('choice-schedule')) $('choice-schedule').onclick = function () { showTab('schedule'); };
  if ($('choice-clients'))  $('choice-clients').onclick  = function () { showTab('clients'); };
  if ($('choice-funnel'))  $('choice-funnel').onclick  = function () { showTab('funnel'); };
  if ($('choice-chats'))   $('choice-chats').onclick  = function () { showTab('chats'); };
  if ($('choice-cashier')) $('choice-cashier').onclick  = function () { showTab('cashier'); };
  if ($('choice-tasks'))   $('choice-tasks').onclick   = function () { showTab('tasks'); };
  if ($('choice-bp'))      $('choice-bp').onclick      = function () { showTab('bp'); };
  if ($('choice-sklad'))   $('choice-sklad').onclick   = function () { showTab('sklad'); };
  if ($('choice-service')) $('choice-service').onclick = function () { showTab('service'); };
  if ($('choice-reports'))     $('choice-reports').onclick     = function () { showTab('reports'); };
  if ($('choice-dashboards'))  $('choice-dashboards').onclick  = function () { showTab('dashboards'); };
  if ($('choice-settings')) $('choice-settings').onclick = function () { showTab('settings'); };

  // ── Tab buttons ─────────────────────────────────────────────────────────────
  if ($('tab-btn-feed'))     $('tab-btn-feed').onclick     = function () { showTab('feed'); };
  if ($('tab-btn-kviz'))     $('tab-btn-kviz').onclick     = function () { showTab('kviz'); };
  if ($('tab-btn-measure'))  $('tab-btn-measure').onclick  = function () { showTab('measure'); };
  if ($('tab-btn-schedule')) $('tab-btn-schedule').onclick = function () { showTab('schedule'); };
  if ($('tab-btn-clients'))  $('tab-btn-clients').onclick  = function () { showTab('clients'); };
  if ($('tab-btn-funnel'))   $('tab-btn-funnel').onclick   = function () { showTab('funnel'); };
  if ($('tab-btn-chats'))  $('tab-btn-chats').onclick  = function () { showTab('chats'); };
  if ($('tab-btn-cashier')) $('tab-btn-cashier').onclick  = function () { showTab('cashier'); };
  if ($('tab-btn-tasks'))   $('tab-btn-tasks').onclick   = function () { showTab('tasks'); };
  if ($('tab-btn-bp'))      $('tab-btn-bp').onclick      = function () { showTab('bp'); };
  if ($('tab-btn-sklad'))   $('tab-btn-sklad').onclick   = function () { showTab('sklad'); };
  if ($('tab-btn-service')) $('tab-btn-service').onclick = function () { showTab('service'); };
  if ($('tab-btn-reports'))     $('tab-btn-reports').onclick     = function () { showTab('reports'); };
  if ($('tab-btn-dashboards'))  $('tab-btn-dashboards').onclick  = function () { showTab('dashboards'); };
  if ($('tab-btn-settings')) $('tab-btn-settings').onclick = function () { showTab('settings'); };

  // ── Permission filtering (SW_PERMS) ─────────────────────────────────────────
  function applyPermissions() {
    var tabNames2 = ['feed','schedule','clients','funnel','chats','cashier','tasks','bp','sklad','kviz','measure','reports','dashboards','ideas'];
    for (var ti = 0; ti < tabNames2.length; ti++) {
      var tn = tabNames2[ti];
      if (!canTab(tn)) {
        var tb = $('tab-btn-' + tn);
        if (tb) tb.style.display = 'none';
        var cb = $('choice-' + tn);
        if (cb) cb.style.display = 'none';
      }
    }
  }
  applyPermissions();

  // ── Keyboard shortcuts: Alt+1-0 ────────────────────────────────────────────
  // Order: 1=Feed,2=Schedule,3=Clients,4=Funnel,5=Cashier,6=Tasks,7=Kviz,8=Measure,9=Reports,0=Settings
  document.addEventListener('keydown', function (e) {
    if (!e.altKey) return;
    if (e.key === '1' || e.code === 'Digit1') { e.preventDefault(); showTab('feed'); }
    if (e.key === '2' || e.code === 'Digit2') { e.preventDefault(); showTab('schedule'); }
    if (e.key === '3' || e.code === 'Digit3') { e.preventDefault(); showTab('clients'); }
    if (e.key === '4' || e.code === 'Digit4') { e.preventDefault(); showTab('funnel'); }
    if (e.key === '5' || e.code === 'Digit5') { e.preventDefault(); showTab('cashier'); }
    if (e.key === '6' || e.code === 'Digit6') { e.preventDefault(); showTab('tasks'); }
    if (e.key === '7' || e.code === 'Digit7') { e.preventDefault(); showTab('kviz'); }
    if (e.key === '8' || e.code === 'Digit8') { e.preventDefault(); showTab('measure'); }
    if (e.key === '9' || e.code === 'Digit9') { e.preventDefault(); showTab('reports'); }
    if ((e.key === '0' || e.code === 'Digit0') && $('settings-pane')) { e.preventDefault(); showTab('settings'); }
  });

  // ── Hash navigation ─────────────────────────────────────────────────────────
  window.addEventListener('hashchange', function () {
    if (currentTab === null) return;
    var h = location.hash.slice(1);
    // old manager/agent hashes → Лента
    if (h === 'manager' || h === 'agent') { showTab('feed'); return; }
    var valid = ['feed','kviz','measure','reports','dashboards','schedule','clients','funnel','chats','cashier','tasks','bp','sklad','settings','ideas'];
    for (var i = 0; i < valid.length; i++) {
      if (h === valid[i] && currentTab !== valid[i] && canTab(valid[i])) { showTab(valid[i]); return; }
    }
  });

  // ── openEntity: open a tab and send sw-open to its iframe ───────────────────
  var _swOpenQueues = {}; // tabName → [{kind,id}] — pending while frame not ready
  var _swPending    = {}; // tabName → {kind,id}   — sent but not yet sw-opened
  var _swNavQueue   = {}; // tabName → pending sw-nav/sw-navigate message
  var KIND_TAB = { client: 'clients', lead: 'funnel', sale: 'reports', task: 'tasks', bp: 'bp', booking: 'schedule', employee: 'settings', fin_doc: 'cashier', sklad_doc: 'sklad', refund: 'bp', rko: 'cashier', pko: 'cashier', measure: 'measure' };

  function openEntity(kind, id) {
    var tabName = KIND_TAB[kind] || kind;
    if (!canTab(tabName)) return;
    showTab(tabName);
    var frameId = tabName + '-iframe';
    var fr = $(frameId);
    if (!fr) {
      var home = TAB_HOME[tabName] || ('/kviz/crm/' + tabName);
      lazyIframe(tabName + '-pane', frameId, home);
    }
    var f = $(frameId);
    if (f && f.dataset.swReady === '1') {
      // Frame ready — send immediately and track as pending until sw-opened
      _swPending[tabName] = { kind: kind, id: id };
      try { f.contentWindow.postMessage({ type: 'sw-open', kind: kind, id: id }, origin); } catch (e) {}
    } else {
      // Frame not ready yet — queue
      if (!_swOpenQueues[tabName]) _swOpenQueues[tabName] = [];
      _swOpenQueues[tabName].push({ kind: kind, id: id });
    }
  }
  window.openEntity = openEntity;

  // ── URL ?open=kind:id on initial load ──────────────────────────────────────
  (function () {
    var sp = new URLSearchParams(location.search);
    var openParam = sp.get('open');
    if (!openParam) return;
    var parts = openParam.split(':');
    var okind = parts[0]; var oid = parts[1];
    if (!okind || !oid || !/^[0-9a-f-]{36}$/.test(oid)) return;
    // defer so the shell is fully initialised
    setTimeout(function () { openEntity(okind, oid); }, 600);
    // clean up URL without reload
    try { history.replaceState({}, '', location.pathname); } catch (e) {}
  })();

  // ── postMessage from iframes ────────────────────────────────────────────────
  window.addEventListener('message', function (e) {
    if (e.origin !== origin) return;
    var d = e.data;
    if (!d || !d.type) return;

    if (d.type === 'sw-ready') {
      // Find which iframe sent this
      var frames = document.querySelectorAll('iframe.frame');
      for (var rfi = 0; rfi < frames.length; rfi++) {
        try {
          if (frames[rfi].contentWindow === e.source) {
            frames[rfi].dataset.swReady = '1';
            var tabId = frames[rfi].id.replace('-iframe', '');
            // Flush queued items
            var q = _swOpenQueues[tabId];
            if (q && q.length) {
              _swOpenQueues[tabId] = [];
              for (var qi = 0; qi < q.length; qi++) {
                _swPending[tabId] = q[qi];
                try { frames[rfi].contentWindow.postMessage({ type: 'sw-open', kind: q[qi].kind, id: q[qi].id }, origin); } catch (ee) {}
              }
            }
            // Re-send any still-pending item (page re-mounted before sw-opened)
            if (_swPending[tabId]) {
              var pnd = _swPending[tabId];
              try { frames[rfi].contentWindow.postMessage({ type: 'sw-open', kind: pnd.kind, id: pnd.id }, origin); } catch (ee) {}
            }
            // Flush pending sw-nav message (e.g. section navigation queued before frame was ready)
            if (_swNavQueue[tabId]) {
              var navMsg = _swNavQueue[tabId];
              delete _swNavQueue[tabId];
              try { frames[rfi].contentWindow.postMessage(navMsg, origin); } catch (ee2) {}
            }
            // Send current nav mode so iframe can apply its styles
            var nm = window._swCurrentNavMode || (window.SW_NAV_PREFS && window.SW_NAV_PREFS.nav_mode) || 'panel';
            try { frames[rfi].contentWindow.postMessage({ type: 'sw-nav-mode', nav_mode: nm }, origin); } catch (ee3) {}
            break;
          }
        } catch (e2) {}
      }
    }
    if (d.type === 'sw-opened') {
      // Page confirmed it opened the entity — clear pending
      var frames2 = document.querySelectorAll('iframe.frame');
      for (var rfi2 = 0; rfi2 < frames2.length; rfi2++) {
        try {
          if (frames2[rfi2].contentWindow === e.source) {
            var tabId2 = frames2[rfi2].id.replace('-iframe', '');
            if (_swPending[tabId2] && _swPending[tabId2].id === d.id) delete _swPending[tabId2];
            break;
          }
        } catch (e3) {}
      }
    }
    if (d.type === 'open-entity') {
      var okKinds = Object.keys(KIND_TAB);
      if (!d.kind || !d.id || !okKinds.includes(String(d.kind))) return;
      var etTab = KIND_TAB[d.kind];
      if (!canTab(etTab)) { showToast('Нет доступа к разделу'); return; }
      openEntity(String(d.kind), String(d.id));
    }
    if (d.type === 'sw-chat-open') {
      window.openTeamChat(d.partner_id || null);
    }
    if (d.type === 'sw-team-chat-close') {
      var tcOv = document.getElementById('team-chat-overlay');
      if (tcOv) tcOv.style.display = 'none';
    }

    if (d.type === 'agent:alerts') {
      agentAlertCount = typeof d.count === 'number' ? d.count : agentAlertCount;
      updateBadges();
    }
    if (d.type === 'manager:overdue') {
      managerOverdueCount = typeof d.count === 'number' ? d.count : managerOverdueCount;
      updateBadges();
    }
    if (d.type === 'sw-photo-update') {
      var uaBtnEl = $('ua-btn');
      if (uaBtnEl) {
        if (d.photo_url) {
          uaBtnEl.innerHTML = '<img src="' + d.photo_url + '" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:50%">';
        } else {
          // Restore initials (keep existing text if img was there)
          var initText = uaBtnEl.getAttribute('data-initial') || '?';
          uaBtnEl.innerHTML = initText;
        }
      }
    }
    if (d.type === 'kviz:title') {
      var lbl = $('kviz-tab-text');
      if (lbl) lbl.textContent = d.text ? 'Квалификация · ' + d.text : 'Квалификация';
    }
    if (d.type === 'kviz:done') {
      var map = { hot: '🔥 Горячий', warm: '🌤 Тёплый', cold: '❄️ Холодный', stop: '🚫 Стоп', postpone: '⏸ Отложен' };
      showToast('Квалификация сохранена: ' + (map[d.temperature] || d.temperature || ''));
    }
    if (d.type === 'open-kviz') {
      if (!$('kviz-pane')) return;
      showTab('kviz');
      if (d.path) {
        var frame = $('kviz-iframe');
        if (frame) {
          frame.src = d.path;
        } else {
          lazyIframe('kviz-pane', 'kviz-iframe', d.path);
          kvizCreated = true;
        }
      }
    }
    if (d.type === 'open-chats') {
      if (!$('chats-pane')) return;
      showTab('chats');
      if (d.path) {
        var fch = $('chats-iframe');
        if (fch) {
          fch.src = d.path;
        } else {
          lazyIframe('chats-pane', 'chats-iframe', d.path);
          chatsCreated = true;
        }
      }
    }
    if (d.type === 'open-measure') {
      showTab('measure');
      if (d.path) {
        var fm2 = $('measure-iframe');
        if (fm2) fm2.src = d.path;
      }
    }
    if (d.type === 'open-clients') {
      if (d.client_id) { openEntity('client', d.client_id); }
      else { showTab('clients'); }
    }
    if (d.type === 'open-funnel') {
      var fp2 = $('funnel-pane');
      if (!fp2) return;
      showTab('funnel');
      if (d.path) {
        var ffn = $('funnel-iframe');
        if (ffn) {
          ffn.src = d.path;
        } else {
          lazyIframe('funnel-pane', 'funnel-iframe', d.path);
          funnelCreated = true;
        }
      }
    }
    if (d.type === 'open-reports') {
      var rp2 = $('reports-pane');
      if (!rp2) return;
      showTab('reports');
      if (d.path) {
        var frep2 = $('reports-iframe');
        if (frep2) {
          frep2.src = d.path;
        } else {
          lazyIframe('reports-pane', 'reports-iframe', d.path);
          reportsCreated = true;
        }
      }
    }
    if (d.type === 'open-cashier') {
      showTab('cashier');
    }
    if (d.type === 'open-tasks') {
      if (!$('tasks-pane')) return;
      showTab('tasks');
      if (d.path) {
        var ftk = $('tasks-iframe');
        if (ftk) ftk.src = d.path;
        else { lazyIframe('tasks-pane', 'tasks-iframe', d.path); tasksCreated = true; }
      }
    }
    if (d.type === 'open-bp') {
      showTab('bp');
    }
    if (d.type === 'open-schedule') {
      showTab('schedule');
    }
    if (d.type === 'sw-theme') {
      applyTheme(d.theme, { save: false });
    }
    if (d.type === 'sw-app-bg') {
      var bgEl = document.getElementById('app-bg');
      if (bgEl) { var newBg = d.app_bg || 'lagoon'; bgEl.className = newBg === 'default' ? '' : 'bg-' + newBg; }
    }
    if (d.type === 'sw-activity') {
      if (window.resetIdle) window.resetIdle();
    }
    if (d.type === 'auth-required') {
      location.href = '/login';
    }
    if (d.type === 'open-profile') {
      var pid = String(d.id || '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(pid)) return;
      openProfileOverlay('/kviz/crm/profile/' + pid, d.name || null);
    }
    if (d.type === 'sw-tab') {
      var tabName = String(d.tab || '');
      if (!canTab(tabName)) { showToast('Нет доступа к разделу'); return; }
      showTab(tabName);
      return;
    }
    if (d.type === 'logout') {
      try { sessionStorage.removeItem('sw-session'); } catch (e) {}
      location.href = '/login';
    }
  });

  // ── Toast ───────────────────────────────────────────────────────────────────
  var toastEl = $('shell-toast');
  var toastTimer = null;
  function showToast(text) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 3500);
  }

  // ── Server retry state (for 502/503/504 / network errors) ──────────────────
  var _svrDown = false;
  var _svrRetryN = 0;
  var _SRD = [5000, 15000, 30000, 60000];
  var _svrTimer = null;
  var _svrPolls = [];

  function _svrBanner(show) {
    var b = $('server-banner');
    if (b) { if (show) b.classList.add('show'); else b.classList.remove('show'); }
  }
  function _svrOk() {
    if (_svrDown) { _svrDown = false; _svrRetryN = 0; _svrBanner(false); }
  }
  function _svrFail() {
    if (!_svrDown) { _svrDown = true; _svrBanner(true); }
    clearTimeout(_svrTimer);
    var delay = _SRD[Math.min(_svrRetryN, _SRD.length - 1)];
    if (_svrRetryN < _SRD.length - 1) _svrRetryN++;
    _svrTimer = setTimeout(function () { _svrPolls.forEach(function (fn) { fn(); }); }, delay);
  }
  function _isServerErr(status) { return status === 502 || status === 503 || status === 504; }

  // ── Poll kviz draft count ───────────────────────────────────────────────────
  function pollDrafts() {
    if (_svrDown) return;
    fetch('/kviz/api/sessions?status=draft', { credentials: 'include' })
      .then(function (r) {
        if (_isServerErr(r.status)) { _svrFail(); return null; }
        _svrOk();
        return r.ok ? r.json() : [];
      })
      .then(function (data) {
        if (data === null) return;
        kvizDraftCount = Array.isArray(data) ? data.length : 0;
        updateBadges();
      })
      .catch(function () { _svrFail(); });
  }
  _svrPolls.push(pollDrafts);
  pollDrafts();
  setInterval(pollDrafts, 30000);

  // ── Service worker registration (scope /) ───────────────────────────────────
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
  }

  function applySw(enabled) {
    if (!('serviceWorker' in navigator)) return;
    if (enabled) {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
    } else {
      navigator.serviceWorker.getRegistrations().then(function (regs) {
        regs.forEach(function (r) { if (r.scope === location.origin + '/') r.unregister(); });
      });
    }
  }

  // ── Poll all badge counts in one request ─────────────────────────────────────
  function pollBadges() {
    if (document.hidden || _svrDown) return;
    fetch('/kviz/api/badges', { credentials: 'include' })
      .then(function (r) {
        if (_isServerErr(r.status)) { _svrFail(); return null; }
        _svrOk();
        return r.ok ? r.json() : {};
      })
      .then(function (data) {
        if (data === null) return;
        chatsUnreadCount = typeof data.chats === 'number' ? data.chats : 0;
        bpNewCount = typeof data.refunds === 'number' ? data.refunds : 0;
        tasksBadgeCount = typeof data.tasks === 'number' ? data.tasks : 0;
        serviceAlertCount = typeof data.service_alert === 'number' ? data.service_alert : 0;
        setBellBadge(typeof data.notifications === 'number' ? data.notifications : 0);
        setSummaryAlertsBadge(typeof data.summary_alerts === 'number' ? data.summary_alerts : 0);
        teamChatUnreadCount = typeof data.team_chat_unread === 'number' ? data.team_chat_unread : 0;
        var chatBtn = $('rail-btn-team-chat');
        if (chatBtn) chatBtn.style.display = data.team_chat_available ? '' : 'none';
        updateBadges();
        if (typeof data.sw_enabled === 'boolean') applySw(data.sw_enabled);
      })
      .catch(function () { _svrFail(); });
  }
  _svrPolls.push(pollBadges);
  pollBadges();
  setInterval(pollBadges, 60000);

  updateBadges();

  // ── SSE live relay ─────────────────────────────────────────────────────────
  (function () {
    var hiddenAt = 0;
    var es = null;

    function broadcastLive(msg) {
      var iframes = document.querySelectorAll('iframe.frame');
      for (var i = 0; i < iframes.length; i++) {
        try { iframes[i].contentWindow.postMessage(msg, origin); } catch (e) {}
      }
    }

    function connect() {
      if (es) { try { es.close(); } catch (e) {} }
      es = new EventSource('/kviz/api/live', { withCredentials: true });
      es.addEventListener('live', function (ev) {
        try {
          var d = JSON.parse(ev.data);
          broadcastLive({ type: 'live', topic: d.topic, id: d.id, action: d.action, by: d.by, date: d.date, sound: d.sound, data: d.data });
          if (d.topic === 'announcement.changed') loadAnnouncement();
          if (d.topic === 'chats' || d.topic === 'tasks' || d.topic === 'service' || d.topic === 'team-chat') pollBadges();
          if (d.topic === 'team-chat' && d.action === 'message' && d.data && d.by !== window.SW_USER_ID) {
            var tcOv2 = document.getElementById('team-chat-overlay');
            var tcVisible = tcOv2 && tcOv2.style.display !== 'none';
            if (!tcVisible && !d.data.is_silent) {
              showTeamChatNotif(d.id, String(d.data.sender_name || ''), String(d.data.body || d.data.file_name || ''));
              if (window.ui && window.ui.playSound) window.ui.playSound('message');
            }
          }
          if (d.topic === 'important' && window._impLoad) window._impLoad();
          if (d.topic === 'sound' && d.sound && window.ui && window.ui.playSound) window.ui.playSound(d.sound);
          if (d.topic === 'sound.policy') {
            fetch('/kviz/api/me/prefs/sounds', { credentials: 'include' })
              .then(function(r) { return r.ok ? r.json() : {}; })
              .then(function(sp) { if (window.ui && window.ui.updateSoundPrefs) window.ui.updateSoundPrefs(sp.effective || null, sp.policy || null); })
              .catch(function() {});
          }
        } catch (e) {}
      });
      es.onerror = function () {
        // browser will auto-retry per retry: 3000 sent by server
      };
    }

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        hiddenAt = Date.now();
      } else {
        if (hiddenAt && Date.now() - hiddenAt > 60000) {
          broadcastLive({ type: 'live', topic: '*' });
        }
        hiddenAt = 0;
        pollBadges();
      }
    });

    connect();
  }());

  // ── Announcement bar ──────────────────────────────────────────────────────────
  var _annUntil = null;
  function loadAnnouncement() {
    fetch('/kviz/api/announcement', { credentials: 'include' })
      .then(function(r) { return r.ok ? r.json() : null; })
      .then(function(d) { showAnnouncement(d); })
      .catch(function() {});
  }
  function showAnnouncement(d) {
    var bar = document.getElementById('ann-bar');
    if (!bar) return;
    if (_annUntil) { clearTimeout(_annUntil); _annUntil = null; }
    if (!d || !d.on) {
      bar.style.display = 'none';
      document.documentElement.style.setProperty('--ann-h', '0px');
      return;
    }
    bar.className = 'ann-' + (d.tone || 'info');
    bar.style.display = 'flex';
    bar.textContent = d.text || '';
    var h = window.innerWidth <= 640 ? 32 : 28;
    document.documentElement.style.setProperty('--ann-h', h + 'px');
    // Auto-hide when until expires
    if (d.until) {
      var ms = new Date(d.until).getTime() - Date.now();
      if (ms > 0 && ms < 86400000 * 7) {
        _annUntil = setTimeout(function() { showAnnouncement(null); }, ms);
      }
    }
  }
  document.getElementById('ann-bar') && document.getElementById('ann-bar').addEventListener('click', function() {
    var bar = document.getElementById('ann-bar');
    if (!bar) return;
    bar.classList.toggle('ann-expanded');
    var h = bar.offsetHeight;
    document.documentElement.style.setProperty('--ann-h', h + 'px');
  });
  loadAnnouncement();
  window.loadAnnouncement = loadAnnouncement;

  // ── Footer clock (UTC+5) ────────────────────────────────────────────────────
  (function () {
    var clk = $('sf-clock');
    if (!clk) return;
    var DAYS = ['вс','пн','вт','ср','чт','пт','сб'];
    var MONTHS = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
    function tick() {
      var now = new Date(Date.now() + 5 * 3600000); // UTC+5
      var d = new Date(now.toISOString());
      var dayName = DAYS[d.getUTCDay()];
      var day = d.getUTCDate();
      var month = MONTHS[d.getUTCMonth()];
      var hh = String(d.getUTCHours()).padStart(2, '0');
      var mm = String(d.getUTCMinutes()).padStart(2, '0');
      clk.textContent = dayName + ', ' + day + ' ' + month + ' · ' + hh + ':' + mm;
    }
    tick();
    setInterval(tick, 30000);
  }());

  // ── Idle screen ──────────────────────────────────────────────────────────────
  (function () {
    var IDLE_MINUTES = 5;
    var idleEl = $('idle-screen');
    if (!idleEl) return;
    var idleTimer = null;
    var idleActive = false;

    function showIdle() {
      if (idleActive) return;
      idleActive = true;
      idleEl.classList.add('active');
    }
    function hideIdle() {
      if (!idleActive) return;
      idleActive = false;
      idleEl.classList.remove('active');
    }
    function resetIdle() {
      if (window.__swBusy) return;
      clearTimeout(idleTimer);
      if (idleActive) hideIdle();
      idleTimer = setTimeout(showIdle, IDLE_MINUTES * 60000);
    }

    // Expose for iframe sw-activity messages
    window.resetIdle = resetIdle;

    ['mousemove','mousedown','keydown','wheel','touchstart','scroll'].forEach(function(ev) {
      document.addEventListener(ev, resetIdle, { passive: true });
    });

    idleEl.addEventListener('click', hideIdle);
    idleEl.addEventListener('keydown', function(e) { if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') hideIdle(); });

    var sfIdleBtn = $('sf-idle-btn');
    if (sfIdleBtn) sfIdleBtn.onclick = function() { showIdle(); };

    resetIdle();
  }());

  // ── Tab names map (for tab label) ──────────────────────────────────────────
  var TAB_LABEL = {
    feed: 'Лента', ideas: 'Идеи',
    schedule: 'Расписание',
    clients: 'Клиенты', funnel: 'Воронка', chats: 'Чаты', cashier: 'Касса', tasks: 'Задачи',
    bp: 'Бизнес-процессы', sklad: 'Склад', kviz: 'Квалификация', measure: 'Замеры', service: 'Сервис', reports: 'Отчёты', settings: 'Настройки',
  };
  // ── Rail IIFE ───────────────────────────────────────────────────────────────
  (function () {
    var railPanel = $('rail-panel');
    if (!railPanel) return;
    var rpTitle = $('rp-title');
    var rpClose = $('rp-close');
    var rpBack  = $('rp-back');
    var currentId = null;
    var SECTION_TITLES = {
      'rp-important': 'Важное', 'rp-summary': 'Сводка', 'rp-bell': 'Уведомления',
      'rp-kb': 'База знаний', 'rp-ideas': 'Идеи', 'rp-people': 'Онлайн сейчас',
    };
    var SECTION_BTNS = {
      'rp-important': 'rail-btn-important', 'rp-summary': 'rail-btn-summary',
      'rp-bell': 'bell-btn', 'rp-kb': 'rail-btn-kb',
      'rp-ideas': 'rail-btn-ideas', 'rp-people': null,
    };

    function setExpanded(id, val) {
      for (var sid in SECTION_BTNS) {
        var btnId = SECTION_BTNS[sid];
        if (btnId) { var b = $(btnId); if (b) b.setAttribute('aria-expanded', (sid === id && val) ? 'true' : 'false'); }
      }
    }

    function closeRail() {
      if (!railPanel.classList.contains('open')) return;
      railPanel.classList.remove('open');
      var secs = railPanel.querySelectorAll('.rp-section');
      for (var i = 0; i < secs.length; i++) secs[i].classList.remove('rp-active');
      setExpanded(null, false);
      currentId = null;
    }

    window.openRailPanel = function (id) {
      if (currentId === id) { closeRail(); return; }
      var secs = railPanel.querySelectorAll('.rp-section');
      for (var i = 0; i < secs.length; i++) secs[i].classList.remove('rp-active');
      var target = $(id);
      if (target) target.classList.add('rp-active');
      if (rpTitle) rpTitle.textContent = SECTION_TITLES[id] || '';
      setExpanded(id, true);
      railPanel.classList.add('open');
      currentId = id;
      // On mobile, push history so device back button closes the panel
      if (window.innerWidth <= 1023) history.pushState({ railPanel: id }, '');
      if (window._onRailOpen && window._onRailOpen[id]) window._onRailOpen[id]();
    };
    window.closeRailPanel = closeRail;

    if (rpClose) rpClose.addEventListener('click', closeRail);
    if (rpBack)  rpBack.addEventListener('click', function () { history.back(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && currentId) closeRail(); });
    window.addEventListener('popstate', function (e) { if (currentId) closeRail(); });

    // Keyboard navigation: up/down arrows cycle through visible rail buttons
    var RAIL_BTN_ORDER = ['bell-btn', 'rail-btn-summary', 'rail-btn-kb', 'rail-btn-ideas', 'rail-btn-important'];
    document.addEventListener('keydown', function (e) {
      if (!currentId) return;
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      if (document.activeElement && railPanel.contains(document.activeElement)) return;
      var visible = RAIL_BTN_ORDER.map(function (id) { return $(id); }).filter(function (b) { return b && b.offsetParent !== null; });
      if (!visible.length) return;
      var focusedIdx = visible.indexOf(document.activeElement);
      var next = e.key === 'ArrowDown' ? (focusedIdx + 1) % visible.length : (focusedIdx - 1 + visible.length) % visible.length;
      visible[next].focus(); e.preventDefault();
    });

    for (var secId in SECTION_BTNS) {
      (function (id) {
        var btnId = SECTION_BTNS[id];
        if (!btnId) return;
        var btn = $(btnId);
        if (!btn) return;
        btn.addEventListener('click', function (e) { e.stopPropagation(); window.openRailPanel(id); });
      })(secId);
    }

    // Show conditional buttons
    if (window.SW_HAS_IMPORTANT) { var ib = $('rail-btn-important'); if (ib) ib.style.display = ''; }
    if (window.SW_HAS_SUMMARY)   { var sb = $('rail-btn-summary');   if (sb) sb.style.display = ''; }
    if (window.SW_HAS_IDEAS)     { var idb = $('rail-btn-ideas');    if (idb) idb.style.display = ''; }

    // Ideas button — opens full popup overlay with iframe (not rail section)
    window.openIdeasPopup = function () {
      var existing = document.getElementById('ideas-popup-overlay');
      if (existing) { existing.style.display = 'flex'; return; }
      var ov = document.createElement('div');
      ov.id = 'ideas-popup-overlay';
      ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;z-index:9100';
      var box = document.createElement('div');
      box.style.cssText = 'position:relative;width:95vw;height:95dvh;border-radius:16px;overflow:hidden;background:var(--surface);box-shadow:var(--shadow-modal,0 8px 48px rgba(0,0,0,.35))';
      var closeBtn = document.createElement('button');
      closeBtn.textContent = '✕';
      closeBtn.style.cssText = 'position:absolute;top:10px;right:12px;z-index:1;background:none;border:none;cursor:pointer;font-size:18px;color:var(--text-2);line-height:1';
      closeBtn.onclick = function () { ov.style.display = 'none'; };
      var fr = document.createElement('iframe');
      fr.src = '/kviz/crm/ideas';
      fr.style.cssText = 'width:100%;height:100%;border:none';
      fr.setAttribute('allow', 'clipboard-write');
      box.appendChild(closeBtn); box.appendChild(fr);
      ov.appendChild(box);
      ov.addEventListener('click', function (e) { if (e.target === ov) ov.style.display = 'none'; });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape') ov.style.display = 'none'; });
      document.body.appendChild(ov);
    };
    var ideasBtn = $('rail-btn-ideas');
    if (ideasBtn) {
      ideasBtn.addEventListener('click', function (e) { e.stopPropagation(); window.openIdeasPopup(); }, true);
    }

    // Team chat notification card (bottom-right, 5s, click opens chat)
    function showTeamChatNotif(chatId, senderName, body) {
      var card = document.createElement('div');
      card.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:9200;max-width:300px;min-width:200px;background:var(--surface-2,#fff);border:1px solid var(--border,#ddd);border-radius:12px;padding:12px 16px;box-shadow:0 4px 24px rgba(0,0,0,.18);cursor:pointer;animation:fadeIn .2s';
      card.innerHTML = '<div style="font-weight:600;font-size:14px;margin-bottom:3px;color:var(--text,#111);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + senderName + '</div><div style="font-size:13px;color:var(--text-2,#666);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + body + '</div>';
      card.onclick = function () { clearTimeout(timer); if (card.parentNode) document.body.removeChild(card); window.openTeamChat(null, { chatId: chatId }); };
      document.body.appendChild(card);
      var timer = setTimeout(function () { if (card.parentNode) document.body.removeChild(card); }, 5000);
    }

    // Team chat overlay — persistent iframe at /kviz/team-chat
    window.openTeamChat = function (partnerId, opts) {
      var ov = document.getElementById('team-chat-overlay');
      if (ov) {
        ov.style.display = 'flex';
        var fr2 = document.getElementById('team-chat-iframe');
        if (fr2 && fr2.contentWindow) {
          try { fr2.contentWindow.postMessage({ type: 'sw-chat-visible', visible: true }, origin); } catch (ee) {}
          if (partnerId) try { fr2.contentWindow.postMessage({ type: 'sw-chat-open', partner_id: partnerId }, origin); } catch (ee) {}
          else if (opts && opts.chatId) try { fr2.contentWindow.postMessage({ type: 'sw-chat-open', chat_id: opts.chatId }, origin); } catch (ee) {}
        }
        return;
      }
      ov = document.createElement('div');
      ov.id = 'team-chat-overlay';
      // backdrop — click to close; on mobile (≤700px) fill full screen
      var isMob = window.innerWidth <= 700;
      var isNarrow = !isMob && window.innerWidth <= 1180;
      ov.style.cssText = 'position:fixed;inset:0;z-index:9100;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45)';
      ov.addEventListener('click', function (e) {
        if (e.target === ov) {
          ov.style.display = 'none';
          var fr3 = document.getElementById('team-chat-iframe');
          if (fr3 && fr3.contentWindow) try { fr3.contentWindow.postMessage({ type: 'sw-chat-visible', visible: false }, origin); } catch (ee) {}
        }
      });
      // Esc closes from shell level
      var escHandler = function (e) {
        if (e.key === 'Escape' && ov.style.display !== 'none') {
          ov.style.display = 'none';
          var fr4 = document.getElementById('team-chat-iframe');
          if (fr4 && fr4.contentWindow) try { fr4.contentWindow.postMessage({ type: 'sw-chat-visible', visible: false }, origin); } catch (ee) {}
        }
      };
      document.addEventListener('keydown', escHandler);
      var fr = document.createElement('iframe');
      fr.id = 'team-chat-iframe';
      fr.src = '/kviz/team-chat';
      fr.style.cssText = isMob
        ? 'width:100%;height:100%;border:none;border-radius:0'
        : isNarrow
          ? 'width:96vw;height:94%;border:none;border-radius:18px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.35)'
          : 'width:min(1640px,86vw);height:94%;border:none;border-radius:18px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.35)';
      fr.setAttribute('allow', 'clipboard-write; microphone');
      fr.className = 'frame';
      ov.appendChild(fr);
      document.body.appendChild(ov);
      // Fallback: if nothing rendered in 10s, show error
      var fallbackTimer = setTimeout(function () {
        try {
          var doc = fr.contentDocument;
          if (!doc || doc.body.children.length === 0) {
            var msg = document.createElement('div');
            msg.style.cssText = 'position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;color:var(--text-2);font-size:15px';
            msg.innerHTML = '<span>Чат не загрузился</span><button onclick="document.getElementById(\'team-chat-iframe\').src=\'/kviz/team-chat\'" style="padding:8px 20px;border-radius:8px;border:1px solid var(--border);background:var(--surface-2);cursor:pointer;color:var(--text)">Обновить</button>';
            ov.appendChild(msg);
          }
        } catch (ee) {}
      }, 10000);
      fr.addEventListener('load', function () {
        clearTimeout(fallbackTimer);
        setTimeout(function () {
          try { fr.contentWindow.postMessage({ type: 'sw-chat-visible', visible: true }, origin); } catch (ee) {}
          if (partnerId) try { fr.contentWindow.postMessage({ type: 'sw-chat-open', partner_id: partnerId }, origin); } catch (ee) {}
        }, 100);
      });
    };

    // Team chat button
    var tcBtn = $('rail-btn-team-chat');
    if (tcBtn) {
      tcBtn.addEventListener('click', function (e) { e.stopPropagation(); window.openTeamChat(null); });
    }

    // Tips for rail buttons
    if (window.ui && window.ui.tip) {
      var RAIL_TIPS = {
        'rail-btn-important': 'Важное — срочные дела и напоминания',
        'rail-btn-summary': 'Сводка — итоги дня',
        'bell-btn': 'Уведомления',
        'rail-btn-kb': 'База знаний',
        'rail-btn-ideas': 'Идеи',
        'rail-btn-team-chat': 'Чат сотрудников',
      };
      for (var rtId in RAIL_TIPS) {
        var rtEl = $(rtId);
        if (rtEl) window.ui.tip(rtEl, RAIL_TIPS[rtId]);
      }
    }

    // Online people avatars
    window._onRailOpen = window._onRailOpen || {};
    function loadRailPeople(full) {
      fetch('/kviz/api/presence/people', { credentials: 'include' })
        .then(function (r) { return r.ok ? r.json() : []; })
        .then(function (people) {
          // Rail strip avatars
          var strip = $('rail-people-list');
          if (strip) {
            strip.innerHTML = '';
            var MAX = 5;
            var shown = people.slice(0, MAX);
            shown.forEach(function (p) {
              var av = document.createElement('div');
              av.className = 'rail-av';
              av.title = p.name + (p.position ? ' · ' + p.position : '');
              if (p.photo_url) { av.style.backgroundImage = 'url(' + p.photo_url + ')'; av.style.backgroundSize = 'cover'; }
              else av.textContent = (p.name || '?')[0].toUpperCase();
              (function (person) { av.addEventListener('click', function () { openStaffCard(person); }); }(p));
              strip.appendChild(av);
            });
            if (people.length > MAX) {
              var more = document.createElement('div');
              more.className = 'rail-av rail-av-more';
              more.textContent = '+' + (people.length - MAX);
              more.addEventListener('click', function () { window.openRailPanel('rp-people'); });
              strip.appendChild(more);
            }
            var label = $('rail-online-label');
            if (label) label.textContent = people.length ? 'ОНЛАЙН' : '';
          }
          // Panel section full list
          if (full) {
            var plist = $('rp-people-list');
            if (!plist) return;
            plist.innerHTML = '';
            if (!people.length) {
              plist.innerHTML = '<div style="padding:16px;text-align:center;color:var(--text-2);font-size:13px">Никого нет онлайн</div>';
              return;
            }
            people.forEach(function (p) {
              var row = document.createElement('div');
              row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:8px 4px;border-bottom:1px solid var(--border)';
              var av = document.createElement('div');
              av.className = 'rail-av';
              av.style.cssText = 'width:40px;height:40px;font-size:16px;flex-shrink:0';
              if (p.photo_url) { av.style.backgroundImage = 'url(' + p.photo_url + ')'; av.style.backgroundSize = 'cover'; }
              else av.textContent = (p.name || '?')[0].toUpperCase();
              var info = document.createElement('div');
              info.style.flex = '1';
              var nm = document.createElement('div');
              nm.style.cssText = 'font-size:13px;font-weight:600;color:var(--text)';
              nm.textContent = p.name;
              info.appendChild(nm);
              if (p.position || p.branch) {
                var sub = document.createElement('div');
                sub.style.cssText = 'font-size:11px;color:var(--text-2)';
                sub.textContent = [p.position, p.branch].filter(Boolean).join(' · ');
                info.appendChild(sub);
              }
              row.appendChild(av); row.appendChild(info);
              plist.appendChild(row);
            });
          }
        })
        .catch(function () {});
    }

    loadRailPeople(false);
    setInterval(function () { loadRailPeople(false); }, 60000);
    window._onRailOpen['rp-people'] = function () { loadRailPeople(true); };
  }());

  // ── Карточка сотрудника из правой панели ─────────────────────────────────────
  function openStaffCard(person) {
    var existing = document.getElementById('staff-card-popup');
    if (existing) document.body.removeChild(existing);
    var ov = document.createElement('div');
    ov.id = 'staff-card-popup';
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:9500';
    ov.onclick = function (e) { if (e.target === ov) document.body.removeChild(ov); };
    var card = document.createElement('div');
    card.style.cssText = 'background:var(--surface);border-radius:16px;padding:24px;width:min(340px,92vw);box-shadow:0 8px 40px rgba(0,0,0,.3);font-family:var(--font,Manrope,sans-serif)';
    var closeBtn = document.createElement('button');
    closeBtn.textContent = '✕';
    closeBtn.style.cssText = 'position:absolute;top:14px;right:14px;background:none;border:none;cursor:pointer;font-size:18px;color:var(--text-2);line-height:1';
    closeBtn.onclick = function () { document.body.removeChild(ov); };
    card.style.position = 'relative';
    card.appendChild(closeBtn);
    var photoDiv = document.createElement('div');
    photoDiv.style.cssText = 'width:72px;height:72px;border-radius:50%;margin:0 auto 12px;background:var(--surface-2);display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:700;color:var(--text);overflow:hidden;flex-shrink:0';
    if (person.photo_url) { photoDiv.style.backgroundImage = 'url(' + person.photo_url + ')'; photoDiv.style.backgroundSize = 'cover'; }
    else photoDiv.textContent = (person.name || '?')[0].toUpperCase();
    card.appendChild(photoDiv);
    var nameDiv = document.createElement('div');
    nameDiv.style.cssText = 'font-size:17px;font-weight:700;color:var(--text);text-align:center;margin-bottom:4px';
    nameDiv.textContent = person.name || '';
    card.appendChild(nameDiv);
    if (person.position || person.branch) {
      var subDiv = document.createElement('div');
      subDiv.style.cssText = 'font-size:13px;color:var(--text-2);text-align:center;margin-bottom:12px';
      subDiv.textContent = [person.position, person.branch].filter(Boolean).join(' · ');
      card.appendChild(subDiv);
    }
    var statusDiv = document.createElement('div');
    statusDiv.style.cssText = 'font-size:13px;color:var(--success);text-align:center;font-weight:600;margin-bottom:16px';
    statusDiv.textContent = '● На смене';
    card.appendChild(statusDiv);
    var btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:8px;justify-content:center';
    var profileBtn = document.createElement('button');
    profileBtn.textContent = 'Профиль';
    profileBtn.style.cssText = 'flex:1;padding:9px 0;border-radius:9px;border:none;background:var(--primary);color:#fff;font-weight:700;font-size:13px;cursor:pointer;font-family:inherit';
    profileBtn.onclick = function () {
      document.body.removeChild(ov);
      if (person.id) openProfileOverlay('/kviz/crm/profile/' + person.id, person.name || null);
    };
    // «Написать» — не показываем себе самому
    if (person.id && person.id !== window.SW_USER_ID) {
      var chatBtn = document.createElement('button');
      chatBtn.textContent = 'Написать';
      chatBtn.style.cssText = 'flex:1;padding:9px 0;border-radius:9px;border:none;background:var(--surface-2);color:var(--text);font-weight:600;font-size:13px;cursor:pointer;font-family:inherit;border:1px solid var(--border)';
      window.ui && window.ui.tip && window.ui.tip(chatBtn, 'Открыть личный чат с этим сотрудником.');
      chatBtn.onclick = function () {
        document.body.removeChild(ov);
        window.openTeamChat(person.id);
      };
      btns.appendChild(profileBtn); btns.appendChild(chatBtn);
    } else {
      btns.appendChild(profileBtn);
    }
    card.appendChild(btns);
    ov.appendChild(card);
    document.body.appendChild(ov);
  }

  // ── Калькулятор ──────────────────────────────────────────────────────────────
  (function () {
    var calcBtn = $('rail-btn-calc');
    if (!calcBtn) return;
    var calcWin = null;
    var calcExpr = '';
    var calcDrag = null;
    var calcPos = null;
    try { calcPos = JSON.parse(localStorage.getItem('sw-calc-pos') || 'null'); } catch (e) {}

    function evalCalc(expr) {
      // safe eval without Function(): tokenize and compute with standard shunting-yard
      var tokens = [], i = 0, s = expr.replace(/\s/g,'');
      while (i < s.length) {
        if (/[\d.]/.test(s[i])) {
          var n = ''; while (i < s.length && /[\d.]/.test(s[i])) n += s[i++];
          tokens.push({ t: 'num', v: parseFloat(n) });
        } else if (['+','-','*','/'].indexOf(s[i]) >= 0) {
          tokens.push({ t: 'op', v: s[i++] });
        } else { i++; }
      }
      // Simple left-to-right with precedence (*/  before +-)
      var out = [], ops = [];
      var prec = { '+': 1, '-': 1, '*': 2, '/': 2 };
      function applyOp() {
        var op = ops.pop(), b = out.pop(), a = out.pop();
        if (op === '+') out.push(a + b);
        else if (op === '-') out.push(a - b);
        else if (op === '*') out.push(a * b);
        else if (op === '/') out.push(a / b);
      }
      for (var ti = 0; ti < tokens.length; ti++) {
        var tok = tokens[ti];
        if (tok.t === 'num') { out.push(tok.v); }
        else if (tok.t === 'op') {
          while (ops.length && prec[ops[ops.length-1]] >= prec[tok.v]) applyOp();
          ops.push(tok.v);
        }
      }
      while (ops.length) applyOp();
      return out.length === 1 ? out[0] : NaN;
    }

    function calcPress(key, display) {
      if (key === 'C') { calcExpr = ''; display.textContent = '0'; }
      else if (key === '=') {
        try {
          var expr = calcExpr.replace(/÷/g,'/').replace(/×/g,'*').replace(/−/g,'-');
          var result = evalCalc(expr);
          display.textContent = isFinite(result) ? (+result.toFixed(10)).toString() : 'Ошибка';
          calcExpr = isFinite(result) ? result.toString() : '';
        } catch (e) { display.textContent = 'Ошибка'; calcExpr = ''; }
      } else if (key === '±') {
        if (calcExpr) { var neg = evalCalc(calcExpr.replace(/÷/g,'/').replace(/×/g,'*').replace(/−/g,'-')); if (isFinite(neg)) { calcExpr = String(-neg); display.textContent = calcExpr; } }
      } else if (key === '%') {
        if (calcExpr) { var pct = evalCalc(calcExpr.replace(/÷/g,'/').replace(/×/g,'*').replace(/−/g,'-')); if (isFinite(pct)) { calcExpr = String(pct / 100); display.textContent = calcExpr; } }
      } else {
        calcExpr += key; display.textContent = calcExpr || '0';
      }
    }

    function calcKeydown(e, display) {
      if (!calcWin || calcWin.style.display === 'none') return;
      var tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      var k = e.key;
      if (k === 'Escape') { calcWin.style.display = 'none'; e.preventDefault(); return; }
      if (k === 'Delete') { calcPress('C', display); e.preventDefault(); return; }
      if (k === 'Backspace') {
        if (calcExpr.length > 0) { calcExpr = calcExpr.slice(0,-1); display.textContent = calcExpr || '0'; }
        e.preventDefault(); return;
      }
      if (k === 'Enter' || k === '=') { calcPress('=', display); e.preventDefault(); return; }
      if (/^[0-9]$/.test(k)) { calcPress(k, display); e.preventDefault(); return; }
      if (k === '.' || k === ',') { calcPress('.', display); e.preventDefault(); return; }
      if (k === '+') { calcPress('+', display); e.preventDefault(); return; }
      if (k === '-') { calcPress('−', display); e.preventDefault(); return; }
      if (k === '*') { calcPress('×', display); e.preventDefault(); return; }
      if (k === '/') { calcPress('÷', display); e.preventDefault(); return; }
      if (k === '%') { calcPress('%', display); e.preventDefault(); return; }
    }

    function buildCalc() {
      if (calcWin) { calcWin.style.display = calcWin.style.display === 'none' ? 'flex' : 'none'; calcWin.focus(); return; }
      var win = document.createElement('div');
      win.id = 'calc-win';
      win.tabIndex = -1;
      win.style.cssText = 'position:fixed;bottom:60px;right:68px;width:230px;background:var(--surface);border-radius:14px;box-shadow:0 8px 32px rgba(0,0,0,.3);z-index:9200;display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--border);font-family:var(--font,Manrope,sans-serif);cursor:default;outline:none';
      if (calcPos) { win.style.left = calcPos.x + 'px'; win.style.top = calcPos.y + 'px'; win.style.right = 'auto'; win.style.bottom = 'auto'; }
      var hdr = document.createElement('div');
      hdr.style.cssText = 'background:var(--bar);color:var(--on-app);padding:8px 12px;font-weight:700;font-size:13px;cursor:move;user-select:none;display:flex;justify-content:space-between;align-items:center';
      hdr.textContent = 'Калькулятор';
      var closeX = document.createElement('button');
      closeX.textContent = '✕';
      closeX.style.cssText = 'background:none;border:none;cursor:pointer;color:inherit;font-size:16px;line-height:1;padding:0 2px';
      closeX.onclick = function () { win.style.display = 'none'; };
      hdr.appendChild(closeX);
      var display = document.createElement('div');
      display.id = 'calc-display';
      display.style.cssText = 'padding:12px 14px;text-align:right;font-size:22px;font-weight:700;color:var(--text);background:var(--surface-2);min-height:48px;word-break:break-all;cursor:text';
      display.textContent = '0';
      display.title = 'Нажмите для копирования';
      display.onclick = function () { try { navigator.clipboard.writeText(display.textContent || '0'); showToast('Скопировано'); } catch (e) {} };
      var grid = document.createElement('div');
      grid.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:var(--border)';
      var rows = [['C','±','%','÷'],['7','8','9','×'],['4','5','6','−'],['1','2','3','+'],['0','.',null,'=']];
      rows.forEach(function (row) {
        row.forEach(function (key, ci) {
          if (key === null) { var sp = document.createElement('div'); sp.style.background = 'var(--surface)'; grid.appendChild(sp); return; }
          var b = document.createElement('button');
          b.textContent = key;
          var isFn = ['C','±','%'].indexOf(key) >= 0;
          var isOp = ['÷','×','−','+','='].indexOf(key) >= 0;
          var isZero = key === '0';
          if (isZero) { b.style.cssText = 'grid-column:span 2;padding:14px;border:none;cursor:pointer;font-size:16px;font-weight:700;background:var(--surface);color:var(--text);font-family:inherit;text-align:left;padding-left:18px'; }
          else { b.style.cssText = 'padding:14px;border:none;cursor:pointer;font-size:16px;font-weight:700;font-family:inherit;'; }
          if (isOp) { b.style.background = 'var(--primary)'; b.style.color = '#fff'; }
          else if (isFn) { b.style.background = 'var(--surface-3)'; b.style.color = 'var(--text)'; }
          else { b.style.background = 'var(--surface)'; b.style.color = 'var(--text)'; }
          b.onmouseenter = function () { this.style.opacity = '0.8'; }; b.onmouseleave = function () { this.style.opacity = '1'; };
          b.onclick = function () { calcPress(key, display); };
          if (ci === 3 && rows.indexOf(row) === 4) b.style.gridRow = 'span 2';
          grid.appendChild(b);
        });
      });
      win.appendChild(hdr); win.appendChild(display); win.appendChild(grid);
      document.body.appendChild(win);
      calcWin = win;
      win.focus();
      // Keyboard
      document.addEventListener('keydown', function(e) { calcKeydown(e, display); });
      // Drag
      hdr.addEventListener('mousedown', function (e) {
        if (e.target === closeX) return;
        var r = win.getBoundingClientRect();
        calcDrag = { ox: e.clientX - r.left, oy: e.clientY - r.top };
      });
      document.addEventListener('mousemove', function (e) {
        if (!calcDrag) return;
        win.style.left = (e.clientX - calcDrag.ox) + 'px'; win.style.top = (e.clientY - calcDrag.oy) + 'px';
        win.style.right = 'auto'; win.style.bottom = 'auto';
      });
      document.addEventListener('mouseup', function () {
        if (!calcDrag) return; calcDrag = null;
        try { localStorage.setItem('sw-calc-pos', JSON.stringify({ x: parseInt(win.style.left), y: parseInt(win.style.top) })); } catch (e) {}
      });
    }

    calcBtn.addEventListener('click', buildCalc);
  }());

  // ── Комната агента (agent room overlay) ──────────────────────────────────────
  (function () {
    var agentRoomBtn = $('sf-agent-room-btn');
    if (!agentRoomBtn) return;
    // Show by agent permission
    if (window.SW_PERMS && window.SW_PERMS['agent.window']) agentRoomBtn.style.display = '';
    var agentRoomOverlay = null;

    agentRoomBtn.addEventListener('click', function () {
      if (agentRoomOverlay) { document.body.removeChild(agentRoomOverlay); agentRoomOverlay = null; return; }
      var ov = document.createElement('div');
      ov.style.cssText = 'position:fixed;bottom:52px;right:68px;width:380px;height:min(600px,80dvh);background:var(--surface);border-radius:14px;box-shadow:0 8px 32px rgba(0,0,0,.3);z-index:9200;overflow:hidden;border:1px solid var(--border);display:flex;flex-direction:column;';
      var hdr = document.createElement('div');
      hdr.style.cssText = 'background:var(--bar);color:var(--on-app);padding:8px 12px;font-weight:700;font-size:13px;display:flex;justify-content:space-between;align-items:center;flex-shrink:0';
      hdr.textContent = 'Комната агента';
      var closeX = document.createElement('button');
      closeX.textContent = '✕';
      closeX.style.cssText = 'background:none;border:none;cursor:pointer;color:inherit;font-size:16px;line-height:1;padding:0 2px';
      closeX.onclick = function () { if (document.body.contains(ov)) { document.body.removeChild(ov); agentRoomOverlay = null; } };
      hdr.appendChild(closeX);
      var fr = document.createElement('iframe');
      fr.src = '/window?room=1';
      fr.style.cssText = 'flex:1;border:none';
      ov.appendChild(hdr); ov.appendChild(fr);
      document.body.appendChild(ov);
      agentRoomOverlay = ov;
    });
  }());

  // ── О программе ─────────────────────────────────────────────────────────────
  (function () {
    var aboutBtn     = $('sf-about-btn');
    var aboutOverlay = $('about-overlay');
    if (!aboutBtn || !aboutOverlay) return;

    function closeAbout() {
      aboutOverlay.style.display = 'none';
      document.removeEventListener('keydown', onKey);
    }
    function onKey(e) { if (e.key === 'Escape') closeAbout(); }

    aboutOverlay.addEventListener('click', function (e) {
      if (e.target === aboutOverlay) closeAbout();
    });

    function esc(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

    function buildContent(about, status) {
      var version  = (status && status.version)  || '—';
      var builtAt  = (status && status.built_at) ? new Date(status.built_at).toLocaleDateString('ru-RU') : '—';
      var author   = about.author  || '';
      var owner    = about.owner   || 'SlimWay';
      var support  = about.support || '';

      var html = '<div style="max-width:720px;margin:0 auto;padding:8px 0 48px">'
        + '<div style="display:flex;justify-content:flex-end;margin-bottom:8px">'
        + '<button id="about-close-btn" style="background:var(--surface);border:1px solid var(--border);border-radius:var(--r-sm);cursor:pointer;font-size:20px;line-height:1;padding:4px 10px;color:var(--text-2)">✕</button></div>'
        + '<div style="text-align:center;padding:32px 16px 24px">'
        + '<img src="/img/logonev.png" alt="SlimWay" style="height:52px;margin-bottom:16px;object-fit:contain">'
        + '<h1 style="font-size:28px;font-weight:800;color:var(--primary);margin:0 0 4px">SlimWay</h1>'
        + '<p style="font-size:14px;color:var(--text-2);margin:0 0 8px">Единая система управления студией</p>'
        + '<p style="font-size:12px;color:var(--text-3);margin:0">Версия&nbsp;' + esc(version) + ' · Сборка&nbsp;' + esc(builtAt) + '</p>'
        + '</div>';

      function card(title, body) {
        return '<div style="background:var(--card-glass,var(--surface));border:1px solid var(--card-edge,var(--border));border-radius:var(--r-card,12px);padding:20px 24px;margin-bottom:12px">'
          + (title ? '<h2 style="font-size:16px;font-weight:700;margin:0 0 12px;color:var(--primary)">' + title + '</h2>' : '')
          + '<div style="font-size:13px;line-height:1.65;color:var(--text)">' + body + '</div>'
          + '</div>';
      }

      html += card('SlimWay',
        '<p style="font-weight:600;margin:0 0 10px">Всё, чем живёт студия, — в одной системе.</p>'
        + '<p style="margin:0 0 10px">SlimWay — единая цифровая платформа для управления всеми ключевыми процессами студии: от первого обращения клиента до продажи абонемента, от записи на процедуру до закрытия кассовой смены, от ежедневных задач сотрудников до анализа результатов работы.</p>'
        + '<p style="margin:0 0 10px">Клиенты, расписание, оборудование, финансы, склад, документы, замеры, коммуникации и команда объединены в едином рабочем пространстве.</p>'
        + '<p style="margin:0">Мы стремимся к тому, чтобы сотрудники тратили меньше времени на рутинные операции, руководители получали полную картину происходящего, а внимание команды оставалось сосредоточено на главном — качестве обслуживания и результате для клиента.</p>'
      );

      html += card('О системе',
        '<h3 style="font-size:14px;font-weight:700;margin:0 0 10px">Создана на основе реальной работы студии</h3>'
        + '<p style="margin:0 0 10px">SlimWay — собственная система управления, разработанная непосредственно внутри студии с учётом её реальных потребностей, рабочих процессов и особенностей бизнеса.</p>'
        + '<p style="margin:0 0 10px">Каждый раздел системы появился не случайно. За ним стоит конкретная задача из повседневной практики: необходимость быстрее находить информацию о клиенте, контролировать записи, учитывать продажи, следить за состоянием оборудования, распределять обязанности и получать достоверную информацию о работе филиалов.</p>'
        + '<p style="margin:0 0 10px">Вместо использования множества разрозненных сервисов мы объединили необходимые инструменты в единую экосистему.</p>'
        + '<p style="margin:0;font-weight:600">Наш принцип — автоматизировать процессы, упрощать работу сотрудников и обеспечивать прозрачность управления.</p>'
      );

      var features = [
        ['01. Клиенты и абонементы', 'Единая база клиентов с историей взаимодействия и обслуживания.'],
        ['02. Расписание и сервис аппаратов', 'Управление записями, загрузкой студии и доступностью оборудования.'],
        ['03. Касса и финансы', 'Централизованный учёт финансовых операций и денежных потоков.'],
        ['04. Склад и документы', 'Учёт материальных ресурсов и внутреннего документооборота.'],
        ['05. Замеры и результаты', 'Инструменты для контроля динамики и отслеживания изменений показателей клиентов.'],
        ['06. Воронка продаж и коммуникации', 'Единое пространство для работы с обращениями и потенциальными клиентами.'],
        ['07. Задачи и команда', 'Организация внутренней работы и распределение ответственности.'],
        ['08. Отчёты и аналитика', 'Инструменты для оценки эффективности работы студии и принятия управленческих решений.'],
      ];
      var featHtml = features.map(function(f) {
        return '<p style="margin:0 0 8px"><span style="font-weight:600">' + esc(f[0]) + '</span> — ' + esc(f[1]) + '</p>';
      }).join('');
      html += card('Возможности системы', featHtml);

      html += card('Единое рабочее пространство',
        '<p style="margin:0 0 10px">SlimWay объединяет повседневные операции сотрудников и управленческие инструменты руководителей.</p>'
        + '<p style="margin:0 0 10px">Каждый пользователь получает доступ к функциям в соответствии со своей ролью и рабочими обязанностями.</p>'
        + '<p style="margin:0">Система предусматривает разграничение полномочий, чтобы сотрудники могли работать с необходимой информацией, не получая избыточного доступа к другим разделам.</p>'
      );

      html += card('Развитие платформы',
        '<p style="margin:0 0 10px">SlimWay не является статичным программным продуктом. Это развивающаяся платформа, архитектура и функциональность которой совершенствуются по мере роста компании.</p>'
        + '<p style="margin:0">Основная цель развития — построение полноценной цифровой инфраструктуры управления студией, в которой все подразделения и бизнес-процессы связаны между собой.</p>'
      );

      var teamBody = '';
      if (author) teamBody += '<p style="margin:0 0 8px"><span style="font-weight:600">Идея, концепция и развитие</span><br>' + esc(author) + '</p>';
      teamBody += '<p style="margin:0"><span style="font-weight:600">Разработка и техническая реализация</span><br>Команда SlimWay</p>';
      html += card('Команда проекта', teamBody);

      if (support) {
        html += card('Поддержка и обратная связь',
          '<p style="margin:0 0 10px">По вопросам работы системы, технических неисправностей и предложений по улучшению обращайтесь в службу поддержки.</p>'
          + '<p style="margin:0"><span style="font-weight:600">Контакт:</span> ' + esc(support) + '</p>'
        );
      }

      html += card('Правовая информация',
        '<p style="margin:0 0 6px"><span style="font-weight:600">Правообладатель:</span> ТОО «' + esc(owner) + '»</p>'
        + '<p style="margin:0 0 6px"><span style="font-weight:600">Программный продукт:</span> SlimWay — система управления студией</p>'
        + '<p style="margin:0">© ' + new Date().getFullYear() + ' ТОО «' + esc(owner) + '». Все права защищены.</p>'
      );

      // Copy svedenia button
      html += '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">';
      html += '<button id="about-copy-btn" style="font-size:13px;padding:8px 18px;border:1px solid var(--border);border-radius:var(--r-sm);background:none;cursor:pointer;color:var(--text);font-family:inherit">Скопировать сведения</button>';
      html += '</div>';

      // Admin edit form
      if (window.SW_IS_ADMIN) {
        html += '<details style="margin-top:16px"><summary style="cursor:pointer;font-size:13px;color:var(--text-3);user-select:none">Редактировать (администратор)</summary>'
          + '<div style="padding:12px 0;display:flex;flex-direction:column;gap:8px;max-width:400px">'
          + '<label style="font-size:12px;color:var(--text-2)">Автор / идея<input id="about-edit-author" type="text" value="' + esc(author) + '" style="display:block;width:100%;margin-top:4px;font-size:13px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--input-bg,var(--surface));color:var(--text);font-family:inherit"></label>'
          + '<label style="font-size:12px;color:var(--text-2)">Правообладатель<input id="about-edit-owner" type="text" value="' + esc(owner === 'SlimWay' && !about.owner ? '' : owner) + '" placeholder="SlimWay" style="display:block;width:100%;margin-top:4px;font-size:13px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--input-bg,var(--surface));color:var(--text);font-family:inherit"></label>'
          + '<label style="font-size:12px;color:var(--text-2)">Контакт поддержки<input id="about-edit-support" type="text" value="' + esc(support) + '" style="display:block;width:100%;margin-top:4px;font-size:13px;padding:6px 10px;border:1px solid var(--border);border-radius:6px;background:var(--input-bg,var(--surface));color:var(--text);font-family:inherit"></label>'
          + '<button id="about-save-btn" style="align-self:flex-start;font-size:13px;padding:7px 18px;border:none;border-radius:var(--r-sm);background:var(--primary);color:#fff;cursor:pointer;font-family:inherit;font-weight:600">Сохранить</button>'
          + '<span id="about-save-msg" style="font-size:12px;color:var(--success,#16a34a);display:none">Сохранено</span>'
          + '</div></details>';
      }

      html += '</div>';
      return html;
    }

    function open() {
      aboutOverlay.style.display = 'block';
      aboutOverlay.innerHTML = '<div style="max-width:720px;margin:0 auto;text-align:center;padding:48px 16px;color:var(--text-3)">Загрузка…</div>';
      document.addEventListener('keydown', onKey);

      Promise.all([
        fetch('/kviz/api/settings/about', { credentials: 'include' }).then(function(r){ return r.ok ? r.json() : {}; }).catch(function(){ return {}; }),
        fetch('/kviz/api/status', { credentials: 'include' }).then(function(r){ return r.ok ? r.json() : null; }).catch(function(){ return null; }),
      ]).then(function (results) {
        var about  = results[0] || {};
        var status = results[1];
        aboutOverlay.innerHTML = buildContent(about, status);

        var closeBtn = document.getElementById('about-close-btn');
        if (closeBtn) closeBtn.onclick = closeAbout;

        var copyBtn = document.getElementById('about-copy-btn');
        if (copyBtn) copyBtn.onclick = function () {
          var text = 'SlimWay\n'
            + 'Версия: ' + ((status && status.version) || '—') + '\n'
            + 'Сборка: ' + ((status && status.built_at) ? new Date(status.built_at).toLocaleString('ru-RU') : '—') + '\n'
            + 'Браузер: ' + navigator.userAgent + '\n'
            + 'Экран: ' + screen.width + '×' + screen.height + ' ' + (window.devicePixelRatio || 1) + 'x';
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function () { copyBtn.textContent = '✓ Скопировано'; setTimeout(function(){ copyBtn.textContent = 'Скопировать сведения'; }, 2000); });
          }
        };

        var saveBtn  = document.getElementById('about-save-btn');
        var saveMsg  = document.getElementById('about-save-msg');
        if (saveBtn) saveBtn.onclick = function () {
          var body = {
            author:  (document.getElementById('about-edit-author') || {}).value || '',
            owner:   (document.getElementById('about-edit-owner')  || {}).value || '',
            support: (document.getElementById('about-edit-support') || {}).value || '',
          };
          saveBtn.disabled = true;
          fetch('/kviz/api/settings/about', { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
            .then(function(r){ return r.json(); })
            .then(function(d){
              saveBtn.disabled = false;
              if (d.ok && saveMsg) { saveMsg.style.display = ''; setTimeout(function(){ saveMsg.style.display = 'none'; }, 3000); }
              else if (window.ui && window.ui.toast) window.ui.toast(d.error || 'Ошибка', 'error');
            })
            .catch(function(){ saveBtn.disabled = false; });
        };
      });
    }

    aboutBtn.addEventListener('click', open);
  }());

  var _S = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"';
  var TAB_ICON = {
    feed:    '<svg ' + _S + '><path d="M4 3h16a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M8 9h8"/><path d="M8 13h8"/><path d="M8 17h4"/></svg>',
    ideas:   '<svg ' + _S + '><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/></svg>',
    manager:  '<svg ' + _S + '><rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/></svg>',
    agent:    '<svg ' + _S + '><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>',
    schedule: '<svg ' + _S + '><rect width="18" height="18" x="3" y="4" rx="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/></svg>',
    clients:  '<svg ' + _S + '><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    funnel:   '<svg ' + _S + '><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>',
    cashier:  '<svg ' + _S + '><path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/><path d="M3 5v14a2 2 0 0 0 2 2h16v-5"/><path d="M18 12a2 2 0 0 0 0 4h4v-4Z"/></svg>',
    tasks:    '<svg ' + _S + '><rect width="8" height="8" x="3" y="3" rx="1"/><rect width="8" height="8" x="13" y="3" rx="1"/><rect width="8" height="8" x="3" y="13" rx="1"/><path d="m13 17 2 2 4-4"/></svg>',
    bp:       '<svg ' + _S + '><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/><path d="M9 3v18"/><path d="M15 3v18"/></svg>',
    kviz:     '<svg ' + _S + '><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>',
    measure:  '<svg ' + _S + '><path d="M21.3 8.7 8.7 21.3c-1 1-2.5 1-3.4 0l-2.6-2.6c-1-1-1-2.5 0-3.4L15.3 2.7c1-1 2.5-1 3.4 0l2.6 2.6c1 1 1 2.5 0 3.4Z"/><path d="m7.5 10.5 2 2"/><path d="m10.5 7.5 2 2"/><path d="m13.5 4.5 2 2"/><path d="m4.5 13.5 2 2"/></svg>',
    reports:  '<svg ' + _S + '><path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/></svg>',
    settings: '<svg ' + _S + '><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>',
    chats:    '<svg ' + _S + '><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    sklad:    '<svg ' + _S + '><path d="M16.5 9.4 7.55 4.24"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 2 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.29 7 12 12 20.71 7"/><line x1="12" x2="12" y1="22" y2="12"/></svg>',
  };

  // ── Drawer ──────────────────────────────────────────────────────────────────
  var drawerBackdrop = $('drawer-backdrop');
  var drawerEl = $('drawer');
  var drawerItems = $('drawer-items');

  function openDrawer() {
    if (drawerEl) drawerEl.classList.add('open');
    if (drawerBackdrop) drawerBackdrop.classList.add('open');
    document.body.style.overflow = 'hidden';
  }
  function closeDrawer() {
    if (drawerEl) drawerEl.classList.remove('open');
    if (drawerBackdrop) drawerBackdrop.classList.remove('open');
    document.body.style.overflow = '';
  }

  // Build drawer from existing tab buttons
  function buildDrawer() {
    if (!drawerItems) return;
    var tabNames = ['feed','schedule','clients','funnel','chats','cashier','tasks','bp','sklad','kviz','measure','reports','settings','ideas'];
    for (var i = 0; i < tabNames.length; i++) {
      var n = tabNames[i];
      if (!$(n + '-pane')) continue;
      if (!canTab(n)) continue;
      var item = document.createElement('button');
      item.className = 'drawer-item'; item.id = 'di-' + n; item.dataset.tab = n;
      var badge = document.createElement('span');
      badge.className = 'drawer-ibadge'; badge.id = 'dibadge-' + n;
      item.innerHTML = (TAB_ICON[n] ? '<span class="di-icon">' + TAB_ICON[n] + '</span>' : '') + '<span>' + (TAB_LABEL[n] || n) + '</span>';
      item.appendChild(badge);
      (function(tabName){ item.onclick = function(){ showTab(tabName); closeDrawer(); }; })(n);
      drawerItems.appendChild(item);
    }
    // On tablet/mobile (≤1023px, rail hidden), add panel shortcuts in drawer
    var DRAWER_EXTRAS = [
      { id: 'drawer-imp-extra',    label: 'Важное',          badgeId: 'important', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>', action: function(){ window.openRailPanel && window.openRailPanel('rp-important'); closeDrawer(); }, show: !!window.SW_HAS_IMPORTANT },
      { id: 'drawer-bell-extra',   label: 'Уведомления',     badgeId: 'bell',      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>', action: function(){ window.openRailPanel && window.openRailPanel('rp-bell'); closeDrawer(); }, show: true },
      { id: 'drawer-kb-extra',     label: 'База знаний',                           icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>', action: function(){ window.openRailPanel && window.openRailPanel('rp-kb'); closeDrawer(); }, show: true },
      { id: 'drawer-sum-extra',    label: 'Итоги дня',                             icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>', action: function(){ window.openRailPanel && window.openRailPanel('rp-summary'); closeDrawer(); }, show: !!window.SW_HAS_SUMMARY },
      { id: 'drawer-ideas-extra',  label: 'Идеи',            badgeId: 'ideas',     icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a7 7 0 0 1 7 7c0 2.6-1.4 4.9-3.5 6.2V17a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-1.8C6.4 13.9 5 11.6 5 9a7 7 0 0 1 7-7z"/><path d="M9 21h6"/><path d="M9 18h6"/></svg>', action: function(){ window.openIdeasPopup && window.openIdeasPopup(); closeDrawer(); }, show: !!window.SW_HAS_IDEAS },
      { id: 'drawer-people-extra', label: 'Коллеги в сети',                        icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>', action: function(){ window.openRailPanel && window.openRailPanel('rp-people'); closeDrawer(); }, show: true },
      { id: 'drawer-chat-extra',   label: 'Чат сотрудников', badgeId: 'team-chat', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>', action: function(){ window.openTeamChat && window.openTeamChat(null); closeDrawer(); }, show: true },
      { id: 'drawer-about-extra',  label: 'О программе',                           icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>', action: function(){ var ab = $('sf-about-btn'); if (ab) ab.click(); closeDrawer(); }, show: true },
    ];
    var sep = document.createElement('div');
    sep.className = 'drawer-sep drawer-extra-only';
    drawerItems.appendChild(sep);
    for (var ei = 0; ei < DRAWER_EXTRAS.length; ei++) {
      (function(ex) {
        if (ex.show === false) return;
        var exItem = document.createElement('button');
        exItem.className = 'drawer-item drawer-extra-only'; exItem.id = ex.id;
        var badgeHtml = ex.badgeId ? '<span class="drawer-ibadge" id="dibadge-extra-' + ex.badgeId + '" style="display:none"></span>' : '';
        exItem.innerHTML = '<span class="di-icon">' + ex.icon + '</span><span>' + ex.label + '</span>' + badgeHtml;
        exItem.onclick = ex.action;
        drawerItems.appendChild(exItem);
      })(DRAWER_EXTRAS[ei]);
    }
  }
  buildDrawer();

  // Set drawer user name from ua-menu
  var uaMenuNameEl = document.querySelector('.ua-menu-name');
  var drawerUserEl = $('drawer-user-name');
  var choiceGreetingEl = $('choice-greeting');
  if (uaMenuNameEl) {
    var dname = uaMenuNameEl.textContent || '';
    if (drawerUserEl) drawerUserEl.textContent = dname;
    if (choiceGreetingEl) choiceGreetingEl.textContent = 'Привет, ' + dname + ' 👋';
  }

  // Ham button
  var hamBtn = $('ham-btn');
  if (hamBtn) hamBtn.onclick = function(e) { e.stopPropagation(); openDrawer(); };
  if (drawerBackdrop) drawerBackdrop.onclick = closeDrawer;
  var drawerExitBtn = $('drawer-exit');
  if (drawerExitBtn) drawerExitBtn.onclick = function() {
    try { sessionStorage.removeItem('sw-session'); } catch(e){}
    fetch('/api/logout', { method: 'POST' }).finally(function(){ location.href = '/login'; });
  };

  // Swipe left on drawer to close
  var touchStartX = 0;
  if (drawerEl) {
    drawerEl.addEventListener('touchstart', function(e){ touchStartX = e.touches[0].clientX; }, { passive: true });
    drawerEl.addEventListener('touchend', function(e){
      if (touchStartX - e.changedTouches[0].clientX > 60) closeDrawer();
    }, { passive: true });
  }

  document.addEventListener('keydown', function(e){
    if (e.key === 'Escape') {
      closeDrawer();
      if (uaMenu) uaMenu.classList.remove('open');
    }
  });

  // Update drawer active item and tab label
  function updateDrawerState(name) {
    var tabLabel = $('tab-label');
    if (tabLabel) tabLabel.textContent = TAB_LABEL[name] || name;
    var items = document.querySelectorAll('.drawer-item');
    for (var i = 0; i < items.length; i++) {
      items[i].classList.toggle('active', items[i].dataset.tab === name);
    }
  }

  // Update drawer badges
  function updateDrawerBadges() {
    function setDB(tab, n) {
      var el = $('dibadge-' + tab);
      if (!el) return;
      if (n > 0) { el.textContent = String(n); el.style.display = 'inline-flex'; }
      else el.style.display = 'none';
    }
    setDB('kviz', kvizDraftCount);
    setDB('chats', (currentTab === 'chats') ? 0 : chatsUnreadCount);
    setDB('bp', (currentTab === 'bp') ? 0 : bpNewCount);
    setDB('tasks', (currentTab === 'tasks') ? 0 : tasksBadgeCount);
    // Sync rail badges to drawer extras
    function setDEx(key, n) {
      var el = $('dibadge-extra-' + key);
      if (!el) return;
      if (n > 0) { el.textContent = String(n > 99 ? '99+' : n); el.style.display = 'inline-flex'; }
      else el.style.display = 'none';
    }
    setDEx('bell', bellUnreadCount);
    var impBadgeEl = $('rail-badge-important'); var impN = impBadgeEl && impBadgeEl.style.display !== 'none' ? (parseInt(impBadgeEl.textContent, 10) || 0) : 0;
    var ideaBadgeEl = $('rail-badge-ideas');   var ideaN = ideaBadgeEl && ideaBadgeEl.style.display !== 'none' ? (parseInt(ideaBadgeEl.textContent, 10) || 0) : 0;
    setDEx('important', impN);
    setDEx('ideas', ideaN);
    setDEx('team-chat', teamChatUnreadCount);
    // Ham dot: show if any badge
    var hamDot = $('ham-dot');
    if (hamDot) hamDot.style.display = (kvizDraftCount + chatsUnreadCount + bpNewCount + tasksBadgeCount + bellUnreadCount + impN + ideaN + teamChatUnreadCount > 0) ? 'block' : 'none';
  }

  // ── Mobile user avatar button ───────────────────────────────────────────────
  var uaBtn = $('ua-btn');
  var uaMenu = $('ua-menu');
  var uaExit = $('ua-menu-exit');
  if (uaBtn && uaMenu) {
    uaBtn.onclick = function (e) {
      e.stopPropagation();
      uaMenu.classList.toggle('open');
    };
    // Stop clicks inside menu (theme toggle) from bubbling to document and closing it
    uaMenu.addEventListener('click', function (e) { e.stopPropagation(); });
    document.addEventListener('click', function () { uaMenu.classList.remove('open'); });
    // Iframe focus steals click events — close menu on window blur
    window.addEventListener('blur', function () { uaMenu.classList.remove('open'); });
  }
  if (uaExit) {
    uaExit.onclick = function () {
      try { sessionStorage.removeItem('sw-session'); } catch (e) {}
      fetch('/api/logout', { method: 'POST' }).finally(function () { location.href = '/login'; });
    };
  }

  renderBranchLine();

  // ── ua-menu: cache info ────────────────────────────────────────────────────
  (function () {
    var sizeEl = $('ua-cache-size');
    var clearBtn = $('ua-cache-clear');
    if (!sizeEl || !clearBtn) return;

    function estimateCacheSize(cb) {
      if (navigator.storage && navigator.storage.estimate) {
        navigator.storage.estimate().then(function (est) {
          cb((est.usage || 0) / 1024 / 1024);
        }).catch(function () { cb(0); });
      } else { cb(0); }
    }

    function updateCacheSize() {
      estimateCacheSize(function (mb) {
        sizeEl.textContent = mb > 0 ? 'Кэш: ' + mb.toFixed(1) + ' МБ' : 'Кэш данных';
      });
    }

    function clearIDB(cb) {
      var DB = 'sw-data-cache';
      var req = indexedDB.deleteDatabase(DB);
      req.onsuccess = req.onerror = function () {
        // Also clear caches API
        if ('caches' in window) {
          caches.keys().then(function (ks) {
            return Promise.all(ks.map(function (k) { return caches.delete(k); }));
          }).then(cb).catch(cb);
        } else { cb(); }
      };
    }

    // Load size when menu opens
    if (uaBtn) {
      uaBtn.addEventListener('click', function () { updateCacheSize(); });
    }
    updateCacheSize();

    clearBtn.addEventListener('click', function () {
      clearBtn.disabled = true;
      clearBtn.textContent = 'Очистка…';
      clearIDB(function () {
        clearBtn.textContent = 'Очищено';
        setTimeout(function () { clearBtn.disabled = false; clearBtn.textContent = 'Очистить'; updateCacheSize(); }, 1500);
        if (window.ui && window.ui.toast) window.ui.toast('Сохранённые данные очищены', 'success');
      });
    });
  }());

  // ── Theme toggle ────────────────────────────────────────────────────────────
  function applyTheme(val, opts) {
    var save = !opts || opts.save !== false;
    var root = document.documentElement;
    if (val === 'dark') root.setAttribute('data-theme', 'dark');
    else root.removeAttribute('data-theme');
    try { localStorage.setItem('sw-theme', val); } catch (e) {}
    // Update active state on all theme buttons
    var btns = document.querySelectorAll('[data-theme-val]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', btns[i].getAttribute('data-theme-val') === val);
    }
    // Broadcast to all iframes
    var iframes2 = document.querySelectorAll('iframe.frame');
    for (var j = 0; j < iframes2.length; j++) {
      try { iframes2[j].contentWindow.postMessage({ type: 'sw-theme', theme: val }, origin); } catch (e) {}
    }
    if (save) {
      fetch('/kviz/api/me/theme', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ui_theme: val }), credentials: 'include' })
        .catch(function () {});
    }
  }

  // Read initial theme from server-rendered DOM (always correct), sync cache
  var initThemeVal = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  try { localStorage.setItem('sw-theme', initThemeVal); } catch (e) {}

  var allThemeBtns = document.querySelectorAll('[data-theme-val]');
  for (var ti = 0; ti < allThemeBtns.length; ti++) {
    (function (btn) {
      btn.addEventListener('click', function () { applyTheme(btn.getAttribute('data-theme-val')); });
      btn.classList.toggle('active', btn.getAttribute('data-theme-val') === initThemeVal);
    }(allThemeBtns[ti]));
  }

  // Header theme toggle button (quick light/dark switch)
  var hdrThemeBtn = $('hdr-theme-btn');
  if (hdrThemeBtn) {
    hdrThemeBtn.addEventListener('click', function () {
      var cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      applyTheme(cur === 'dark' ? 'light' : 'dark');
    });
  }

  // Broadcast initial theme to iframes when they load
  var allFrames = document.querySelectorAll('iframe.frame');
  for (var fi = 0; fi < allFrames.length; fi++) {
    (function (f) {
      f.addEventListener('load', function () {
        try { f.contentWindow.postMessage({ type: 'sw-theme', theme: initThemeVal }, origin); } catch (e) {}
      });
    }(allFrames[fi]));
  }

  // ── "Мой профиль" — открывается поверх текущей вкладки ─────────────────────
  var uaMyProfile = $('ua-my-profile');
  if (uaMyProfile) {
    uaMyProfile.onclick = function () {
      if (uaMenu) uaMenu.classList.remove('open');
      var uid = window.SW_USER_ID || '';
      if (!uid) return;
      openProfileOverlay('/kviz/crm/profile/' + uid);
    };
  }

  // ── "Отметка на смене" — постит в активный iframe ───────────────────────────
  var uaCheckinBtn = $('ua-checkin-btn');
  if (uaCheckinBtn) {
    uaCheckinBtn.onclick = function () {
      if (uaMenu) uaMenu.classList.remove('open');
      var active = document.querySelector('.pane:not(.hidden) iframe.frame');
      if (active && active.contentWindow) {
        try { active.contentWindow.postMessage({ type: 'sw-checkin-open' }, origin); } catch (e) {}
      }
    };
  }

  function openProfileOverlay(url, name) {
    var existing = document.getElementById('profile-overlay');
    if (existing) { document.body.removeChild(existing); }
    var ov = document.createElement('div');
    ov.id = 'profile-overlay';
    ov.style.cssText = 'position:fixed;inset:0;z-index:10000;background:var(--overlay,rgba(15,31,51,.38));display:flex;align-items:stretch;justify-content:flex-end';
    var box = document.createElement('div');
    var isMobile = window.innerWidth <= 640;
    box.style.cssText = 'position:relative;width:100%;max-width:1040px;display:flex;flex-direction:column;background:var(--profile-bg,#cfdcea);border-radius:' + (isMobile ? '0' : '22px 0 0 22px') + ';box-shadow:var(--shadow-panel,-20px 0 60px rgba(0,0,0,.3));overflow:hidden';
    var bar = document.createElement('div');
    bar.style.cssText = 'flex-shrink:0;height:48px;display:flex;align-items:center;padding:0 16px;border-bottom:1px solid var(--border,#e5e8ec)';
    var title = document.createElement('span');
    title.style.cssText = 'flex:1;font-size:14px;font-weight:600;color:var(--text,#1e293b)';
    title.textContent = name || 'Мой профиль';
    var closeBtn = document.createElement('button');
    closeBtn.textContent = '✕';
    closeBtn.style.cssText = 'width:36px;height:36px;border-radius:8px;background:none;border:none;cursor:pointer;font-size:18px;color:var(--text-2,#64748b);display:flex;align-items:center;justify-content:center';
    var frame = document.createElement('iframe');
    frame.src = url;
    frame.style.cssText = 'flex:1;border:none;background:var(--surface,#fff)';
    frame.setAttribute('allow', 'camera; clipboard-write');
    function closeOv() { if (document.body.contains(ov)) document.body.removeChild(ov); document.removeEventListener('keydown', escFn); }
    closeBtn.onclick = closeOv;
    ov.onclick = function(e) { if (e.target === ov) closeOv(); };
    var escFn = function(e) { if (e.key === 'Escape') closeOv(); };
    document.addEventListener('keydown', escFn);
    bar.appendChild(title); bar.appendChild(closeBtn);
    box.appendChild(bar); box.appendChild(frame);
    ov.appendChild(box);
    document.body.appendChild(ov);
  }

  // ── Restore last tab on reload ──────────────────────────────────────────────
  try {
    var inSession = sessionStorage.getItem('sw-session');
    var lastTab   = localStorage.getItem('sw-last-tab');
    // old manager/agent tabs → redirect to Лента
    if (lastTab === 'manager' || lastTab === 'agent') { lastTab = 'feed'; try { localStorage.setItem('sw-last-tab', 'feed'); } catch (e) {} }
    var valid     = ['feed', 'kviz', 'measure', 'reports', 'schedule', 'clients', 'funnel', 'chats', 'cashier', 'tasks', 'bp', 'settings', 'ideas'];
    if (inSession && lastTab && valid.indexOf(lastTab) >= 0) {
      if (canTab(lastTab)) {
        showTab(lastTab);
      } else {
        // saved tab now inaccessible — go to first accessible
        for (var ri = 0; ri < valid.length; ri++) {
          if (canTab(valid[ri]) && $(valid[ri] + '-pane')) { showTab(valid[ri]); break; }
        }
      }
    }
  } catch (e) {}

  // ── Daily shift reminder (не чаще раза в день) ──────────────────────────────
  (function () {
    var today = new Date().toISOString().slice(0, 10);
    try { if (localStorage.getItem('sw-shift-reminder-date') === today) return; } catch (e) { return; }
    fetch('/kviz/api/shifts/current', { credentials: 'include' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || d.id) return; // already open — no reminder
        try { localStorage.setItem('sw-shift-reminder-date', today); } catch (e) {}
        showToast('Смена не открыта — нажмите «Отметка на смене» в меню профиля.');
      })
      .catch(function () {});
  })();

  // ── База знаний ─────────────────────────────────────────────────────────────
  var kbBtn       = $('rail-btn-kb');
  var kbOverlay   = $('kb-overlay');
  var kbPopup     = $('kb-popup');
  var kbClose     = $('kb-close');
  var kbSearch    = $('kb-search');
  var kbNav       = $('kb-nav');
  var kbContent   = $('kb-content');
  var kbAddSecBtn = $('kb-add-sec-btn');
  var kbCanEdit   = !!(window.SW_PERMS && window.SW_PERMS['kb.edit'] && window.SW_PERMS['kb.edit'].level === 'edit');
  var kbTabsBar   = $('kb-tabs-bar');
  var kbNavSel    = $('kb-nav-select');

  var KB_TABS = [
    { id: 'crm',       label: 'СРМ' },
    { id: 'equipment', label: 'Оборудование' },
    { id: 'scripts',   label: 'Скрипты' },
    { id: 'learning',  label: 'Обучение' },
    { id: 'sop',       label: 'Регламенты' }
  ];
  var KB_KIND_ICONS = {
    article:  '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
    lesson:   '<path d="M22 10v6"/><path d="M2 10l10-5 10 5-10 5z"/><path d="M6 12v5c0 0 3 3 6 3s6-3 6-3v-5"/>',
    practice: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    script:   '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    doc:      '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><polyline points="9 15 12 18 15 15"/>'
  };
  var KB_KIND_LABELS = { article: 'Статья', lesson: 'Урок', practice: 'Практика с наставником', script: 'Скрипт', doc: 'Документ' };

  function kbKindSvg(kind, size) {
    var paths = KB_KIND_ICONS[kind] || KB_KIND_ICONS.article;
    var s = size || 14;
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" width="' + s + '" height="' + s + '" style="flex-shrink:0;vertical-align:middle">' + paths + '</svg>';
  }

  var kbAllSections = [];
  var kbActiveTab = 'crm';
  try { kbActiveTab = localStorage.getItem('kbTab') || 'crm'; } catch(e) {}

  if (kbCanEdit && kbAddSecBtn) kbAddSecBtn.style.display = '';

  function kbClose_() {
    if (kbOverlay) kbOverlay.style.display = 'none';
    if (kbPopup)   kbPopup.style.display   = 'none';
  }
  // Rail IIFE handles rail-btn-kb click; _onRailOpen fires then opens full KB popup
  window._onRailOpen = window._onRailOpen || {};
  window._onRailOpen['rp-kb'] = function () {
    if (window.closeRailPanel) window.closeRailPanel();
    if (kbOverlay) kbOverlay.style.display = 'block';
    if (kbPopup)   { kbPopup.style.display = 'flex'; if (!kbPopup.dataset.loaded) loadKbSections(); }
  };
  if (kbClose) kbClose.onclick = kbClose_;
  if (kbOverlay) kbOverlay.onclick = kbClose_;
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && kbPopup && kbPopup.style.display === 'flex') kbClose_(); });

  function kbMiniModal(title, placeholder, onSave) {
    var ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;z-index:502;background:rgba(0,0,0,0.4);display:flex;align-items:center;justify-content:center;padding:16px';
    ov.innerHTML = '<div style="background:var(--surface);border-radius:12px;padding:20px 24px;width:min(360px,90vw);display:flex;flex-direction:column;gap:12px">' +
      '<div style="font-size:15px;font-weight:700;color:var(--text)">' + title + '</div>' +
      '<input id="kb-mini-inp" placeholder="' + placeholder + '" style="padding:9px 12px;border:1.5px solid var(--input-border,var(--border));border-radius:8px;font-size:14px;font-family:inherit;background:var(--input-bg);color:var(--text);outline:none" />' +
      '<div style="display:flex;gap:8px;justify-content:flex-end">' +
      '<button id="kb-mini-cancel" style="padding:7px 14px;background:none;border:1px solid var(--border);border-radius:8px;font-size:13px;cursor:pointer;font-family:inherit;color:var(--text-2)">Отмена</button>' +
      '<button id="kb-mini-ok" style="padding:7px 14px;background:var(--primary);color:#fff;border:none;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;font-family:inherit">Создать</button>' +
      '</div></div>';
    document.body.appendChild(ov);
    var inp = ov.querySelector('#kb-mini-inp');
    inp.focus();
    function close() { document.body.removeChild(ov); }
    ov.querySelector('#kb-mini-cancel').onclick = close;
    ov.addEventListener('click', function(e) { if (e.target === ov) close(); });
    ov.querySelector('#kb-mini-ok').onclick = function() {
      var val = inp.value.trim();
      if (!val) return;
      close();
      onSave(val);
    };
    inp.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') { var val = inp.value.trim(); if (val) { close(); onSave(val); } }
      if (e.key === 'Escape') close();
    });
  }

  if (kbAddSecBtn) {
    kbAddSecBtn.onclick = function() {
      kbMiniModal('Новый раздел', 'Название раздела', function(title) {
        fetch('/kviz/api/kb/sections', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: title, tab: kbActiveTab }) })
          .then(function(r) { return r.json(); }).then(function(d) {
            if (d.error) { window.ui && window.ui.toast({ type: 'error', text: d.error }); return; }
            kbPopup.dataset.loaded = '';
            loadKbSections();
          });
      });
    };
  }

  function kbShowEditForm(a) {
    kbContent.innerHTML = '';
    var wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:12px';
    var inpStyle = 'padding:9px 12px;border:1.5px solid var(--input-border,var(--border));border-radius:8px;font-size:14px;font-family:inherit;background:var(--input-bg);color:var(--text);outline:none';
    function lbl(text) { var d = document.createElement('div'); d.style.cssText = 'font-size:12px;font-weight:700;color:var(--text-2)'; d.textContent = text; return d; }
    var titleInp = document.createElement('input');
    titleInp.value = a.title || '';
    titleInp.style.cssText = inpStyle;
    var kindSel = document.createElement('select');
    kindSel.style.cssText = inpStyle;
    [['article','Статья'],['lesson','Урок'],['practice','Практика с наставником'],['script','Скрипт'],['doc','Документ']].forEach(function(pair) {
      var opt = document.createElement('option');
      opt.value = pair[0]; opt.textContent = pair[1];
      if ((a.kind || 'article') === pair[0]) opt.selected = true;
      kindSel.appendChild(opt);
    });
    var secSel = document.createElement('select');
    secSel.style.cssText = inpStyle;
    kbAllSections.forEach(function(s) {
      var tabLabel = '';
      KB_TABS.forEach(function(t) { if (t.id === s.tab) tabLabel = t.label; });
      var grp = document.createElement('optgroup');
      grp.label = tabLabel;
      var opt = document.createElement('option');
      opt.value = String(s.id); opt.textContent = s.title;
      if (String(s.id) === String(a.section_id)) opt.selected = true;
      grp.appendChild(opt);
      secSel.appendChild(grp);
    });
    var bodyInp = document.createElement('textarea');
    bodyInp.value = a.body || '';
    bodyInp.rows = 18;
    bodyInp.style.cssText = 'padding:9px 12px;border:1.5px solid var(--input-border,var(--border));border-radius:8px;font-size:13px;font-family:monospace;background:var(--input-bg);color:var(--text);outline:none;resize:vertical;width:100%;box-sizing:border-box';
    var btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:8px';
    var saveBtn = document.createElement('button');
    saveBtn.textContent = 'Сохранить';
    saveBtn.style.cssText = 'padding:9px 20px;background:var(--primary);color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit';
    var cancelBtn = document.createElement('button');
    cancelBtn.textContent = 'Отмена';
    cancelBtn.style.cssText = 'padding:9px 16px;background:none;border:1px solid var(--border);border-radius:8px;font-size:14px;cursor:pointer;font-family:inherit;color:var(--text-2)';
    saveBtn.onclick = function() {
      saveBtn.disabled = true; saveBtn.textContent = '…';
      fetch('/kviz/api/kb/articles/' + a.id, { method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: titleInp.value.trim(), body: bodyInp.value, kind: kindSel.value, section_id: secSel.value }) })
        .then(function(r) { return r.json(); }).then(function(d) {
          if (d.ok) {
            kbPopup.dataset.loaded = '';
            loadKbSections();
            loadKbArticle(a.id);
          } else {
            window.ui && window.ui.toast({ type: 'error', text: d.error || 'Ошибка' });
            saveBtn.disabled = false; saveBtn.textContent = 'Сохранить';
          }
        }).catch(function() { saveBtn.disabled = false; saveBtn.textContent = 'Сохранить'; });
    };
    cancelBtn.onclick = function() { loadKbArticle(a.id); };
    btns.appendChild(saveBtn);
    btns.appendChild(cancelBtn);
    wrap.appendChild(lbl('Заголовок')); wrap.appendChild(titleInp);
    wrap.appendChild(lbl('Тип статьи')); wrap.appendChild(kindSel);
    wrap.appendChild(lbl('Раздел')); wrap.appendChild(secSel);
    wrap.appendChild(lbl('Текст (Markdown)')); wrap.appendChild(bodyInp);
    wrap.appendChild(btns);
    kbContent.appendChild(wrap);
    titleInp.focus();
  }

  function kbArchiveItem(type, id, name) {
    var msg = type === 'article' ? 'Архивировать статью «' + name + '»?' : 'Архивировать раздел «' + name + '»?';
    var url = type === 'article' ? '/kviz/api/kb/articles/' + id : '/kviz/api/kb/sections/' + id;
    window.ui.confirm(msg).then(function(ok) {
      if (!ok) return;
      fetch(url, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ is_archived: true }) })
        .then(function(r) { return r.json(); }).then(function(d) {
          if (!d.ok) { window.ui && window.ui.toast({ type: 'error', text: d.error || 'Ошибка' }); return; }
          kbPopup.dataset.loaded = '';
          if (type === 'article') {
            kbContent.innerHTML = '<p style="color:var(--text-2)">Статья архивирована</p>';
          }
          loadKbSections();
        });
    });
  }

  // ── KB fullscreen image viewer ────────────────────────────────────────────────
  var kbViewerImages = [];
  var kbViewerIdx = 0;
  var kbViewerEl = null;
  var kbViewerKeyFn = null;

  function kbOpenViewer(images, startIdx) {
    kbViewerImages = images;
    kbViewerIdx = startIdx || 0;
    if (!kbViewerEl) {
      kbViewerEl = document.createElement('div');
      kbViewerEl.style.cssText = 'position:fixed;inset:0;z-index:1000;background:rgba(0,0,0,0.92);display:flex;align-items:center;justify-content:center;cursor:zoom-out';
      kbViewerEl.addEventListener('click', function(e) { if (e.target === kbViewerEl) kbCloseViewer(); });
      var prevBtn = document.createElement('button');
      prevBtn.id = 'kbv-prev';
      prevBtn.innerHTML = '&#8249;';
      prevBtn.style.cssText = 'position:absolute;left:12px;background:rgba(255,255,255,0.15);border:none;border-radius:50%;width:48px;height:48px;font-size:30px;color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;z-index:2;line-height:1';
      prevBtn.onclick = function(e) { e.stopPropagation(); kbViewerPrev(); };
      var nextBtn = document.createElement('button');
      nextBtn.id = 'kbv-next';
      nextBtn.innerHTML = '&#8250;';
      nextBtn.style.cssText = 'position:absolute;right:12px;background:rgba(255,255,255,0.15);border:none;border-radius:50%;width:48px;height:48px;font-size:30px;color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;z-index:2;line-height:1';
      nextBtn.onclick = function(e) { e.stopPropagation(); kbViewerNext(); };
      var closeBtn = document.createElement('button');
      closeBtn.innerHTML = '&#x2715;';
      closeBtn.style.cssText = 'position:absolute;top:14px;right:14px;background:rgba(255,255,255,0.18);border:none;border-radius:50%;width:40px;height:40px;font-size:18px;color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;z-index:2';
      closeBtn.onclick = kbCloseViewer;
      var img = document.createElement('img');
      img.id = 'kbv-img';
      img.style.cssText = 'max-width:92vw;max-height:88vh;object-fit:contain;border-radius:4px;user-select:none;cursor:default';
      img.onclick = function(e) { e.stopPropagation(); };
      var counter = document.createElement('div');
      counter.id = 'kbv-counter';
      counter.style.cssText = 'position:absolute;bottom:18px;left:50%;transform:translateX(-50%);color:rgba(255,255,255,0.55);font-size:13px;font-family:inherit';
      kbViewerEl.appendChild(prevBtn); kbViewerEl.appendChild(nextBtn);
      kbViewerEl.appendChild(closeBtn); kbViewerEl.appendChild(img); kbViewerEl.appendChild(counter);
      document.body.appendChild(kbViewerEl);
    }
    kbViewerKeyFn = function(e) {
      if (e.key === 'Escape') kbCloseViewer();
      if (e.key === 'ArrowLeft') kbViewerPrev();
      if (e.key === 'ArrowRight') kbViewerNext();
    };
    document.addEventListener('keydown', kbViewerKeyFn);
    kbViewerRefresh();
    kbViewerEl.style.display = 'flex';
  }

  function kbCloseViewer() {
    if (kbViewerEl) kbViewerEl.style.display = 'none';
    if (kbViewerKeyFn) { document.removeEventListener('keydown', kbViewerKeyFn); kbViewerKeyFn = null; }
  }

  function kbViewerRefresh() {
    var img = document.getElementById('kbv-img');
    var counter = document.getElementById('kbv-counter');
    var prev = document.getElementById('kbv-prev');
    var next = document.getElementById('kbv-next');
    if (img) img.src = kbViewerImages[kbViewerIdx] || '';
    if (counter) counter.textContent = kbViewerImages.length > 1 ? (kbViewerIdx + 1) + ' / ' + kbViewerImages.length : '';
    var multi = kbViewerImages.length > 1;
    if (prev) prev.style.display = multi ? 'flex' : 'none';
    if (next) next.style.display = multi ? 'flex' : 'none';
  }

  function kbViewerPrev() { kbViewerIdx = (kbViewerIdx + kbViewerImages.length - 1) % kbViewerImages.length; kbViewerRefresh(); }
  function kbViewerNext() { kbViewerIdx = (kbViewerIdx + 1) % kbViewerImages.length; kbViewerRefresh(); }

  function kbShowPdfModal(url, name) {
    var ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;z-index:1000;background:rgba(0,0,0,0.75);display:flex;flex-direction:column;align-items:stretch';
    var bar = document.createElement('div');
    bar.style.cssText = 'height:48px;flex-shrink:0;display:flex;align-items:center;gap:10px;padding:0 16px;background:var(--surface);border-bottom:1px solid var(--border)';
    var title = document.createElement('div');
    title.style.cssText = 'flex:1;font-size:14px;font-weight:600;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    title.textContent = name || 'PDF';
    var closeBtn = document.createElement('button');
    closeBtn.textContent = '✕';
    closeBtn.style.cssText = 'width:36px;height:36px;border-radius:8px;background:none;border:none;cursor:pointer;font-size:18px;color:var(--text-2);display:flex;align-items:center;justify-content:center';
    closeBtn.onclick = function() { document.body.removeChild(ov); };
    bar.appendChild(title); bar.appendChild(closeBtn);
    var frame = document.createElement('iframe');
    frame.src = url;
    frame.style.cssText = 'flex:1;border:none;background:#fff';
    ov.appendChild(bar); ov.appendChild(frame);
    document.body.appendChild(ov);
    ov.addEventListener('keydown', function(e) { if (e.key === 'Escape') document.body.removeChild(ov); });
  }

  // ── mdToHtml — Markdown + safe HTML to HTML ───────────────────────────────────
  function mdToHtml(md) {
    if (!md) return '';
    var ph = {}, pi = 0;
    function placeholder(html) { var k = '\x00P' + (pi++) + '\x00'; ph[k] = html; return k; }

    // Extract gallery blocks
    md = md.replace(/```gallery\n([\s\S]*?)```/g, function(_, urls) {
      var list = urls.trim().split('\n').map(function(u) { return u.trim(); }).filter(Boolean);
      if (!list.length) return '';
      var html = '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px;margin:12px 0">';
      list.forEach(function(url, i) {
        html += '<img src="' + url + '" alt="" style="width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:8px;cursor:zoom-in;display:block" data-kb-img="' + i + '" data-kb-src="' + url + '">';
      });
      html += '</div>';
      return placeholder(html);
    });

    // Extract and sanitize HTML tables
    md = md.replace(/<table[\s\S]*?<\/table>/gi, function(match) {
      var safe = match.replace(/<(\/?)(\w+)([^>]*)>/g, function(_, sl, tag, attrs) {
        var t = tag.toLowerCase();
        if (!['table','thead','tbody','tfoot','tr','th','td'].includes(t)) return '';
        var a = '';
        var cm = attrs.match(/colspan=["']?(\d+)/i); if (cm) a += ' colspan="' + cm[1] + '"';
        var rm = attrs.match(/rowspan=["']?(\d+)/i); if (rm) a += ' rowspan="' + rm[1] + '"';
        if (t === 'table') a += ' style="width:100%;border-collapse:collapse;font-size:13px"';
        if (t === 'th') a += ' style="text-align:left;padding:7px 10px;background:var(--surface);border:1px solid var(--border);font-weight:700"';
        if (t === 'td') a += ' style="padding:7px 10px;border:1px solid var(--border);vertical-align:top"';
        return '<' + (sl || '') + t + a + '>';
      });
      return placeholder('<div style="overflow-x:auto;margin:12px 0;-webkit-overflow-scrolling:touch">' + safe + '</div>');
    });

    // Extract markdown images before escaping
    md = md.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, function(_, alt, url) {
      return placeholder('<img src="' + url + '" alt="' + alt.replace(/"/g,'&quot;') + '" style="width:100%;border-radius:8px;margin:8px 0;cursor:zoom-in;display:block" data-kb-img="inline" data-kb-src="' + url + '">');
    });

    // Escape the remaining text (not placeholders)
    var parts = md.split(/(\x00P\d+\x00)/);
    md = parts.map(function(p) {
      return /^\x00P\d+\x00$/.test(p) ? p : p.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    }).join('');

    // Markdown formatting
    md = md
      .replace(/^### (.+)$/gm,'<h3 style="margin:16px 0 6px;font-size:15px;font-weight:700">$1</h3>')
      .replace(/^## (.+)$/gm,'<h2 style="margin:20px 0 8px;font-size:17px;font-weight:700">$1</h2>')
      .replace(/^# (.+)$/gm,'<h1 style="margin:20px 0 8px;font-size:19px;font-weight:700">$1</h1>')
      .replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>')
      .replace(/\*(.+?)\*/g,'<em>$1</em>')
      .replace(/^- (.+)$/gm,'<li style="margin:3px 0 3px 20px;list-style:disc">$1</li>')
      .replace(/^(\d+)\. (.+)$/gm,'<li style="margin:3px 0 3px 20px;list-style:decimal">$2</li>')
      .replace(/\n\n/g,'<br><br>').replace(/\n/g,'<br>');

    // Restore placeholders
    md = md.replace(/\x00P\d+\x00/g, function(k) { return ph[k] || ''; });
    return md;
  }

  function kbAttachImages(container) {
    var imgs = container.querySelectorAll('img[data-kb-src]');
    var allSrcs = [];
    for (var i = 0; i < imgs.length; i++) allSrcs.push(imgs[i].getAttribute('data-kb-src'));
    for (var j = 0; j < imgs.length; j++) {
      (function(img, idx) {
        img.onclick = function() { kbOpenViewer(allSrcs, idx); };
      })(imgs[j], j);
    }
  }

  function loadKbArticle(id) {
    if (!kbContent) return;
    kbContent.innerHTML = '<p style="color:var(--text-2)">Загрузка…</p>';
    fetch('/kviz/api/kb/articles/' + id, { credentials: 'include' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (a) {
        if (!a) { kbContent.innerHTML = '<p style="color:var(--red)">Статья не найдена</p>'; return; }
        kbContent.innerHTML = '';
        var header = document.createElement('div');
        header.style.cssText = 'display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:16px';
        var titleWrap = document.createElement('div');
        titleWrap.style.cssText = 'flex:1;min-width:0';
        var titleEl = document.createElement('h2');
        titleEl.style.cssText = 'font-size:20px;font-weight:700;margin:0';
        titleEl.textContent = a.title || '';
        var kindBadge = document.createElement('div');
        kindBadge.style.cssText = 'display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--text-2);margin-top:5px';
        kindBadge.innerHTML = kbKindSvg(a.kind, 13) + ' ' + (KB_KIND_LABELS[a.kind] || 'Статья');
        titleWrap.appendChild(titleEl);
        titleWrap.appendChild(kindBadge);
        header.appendChild(titleWrap);
        if (kbCanEdit) {
          var actions = document.createElement('div');
          actions.style.cssText = 'display:flex;gap:6px;flex-shrink:0;padding-top:4px';
          var editBtn = document.createElement('button');
          editBtn.textContent = '✎ Редактировать';
          editBtn.style.cssText = 'padding:5px 12px;background:var(--primary);color:#fff;border:none;border-radius:7px;font-size:12px;cursor:pointer;font-family:inherit';
          editBtn.onclick = function() { kbShowEditForm(a); };
          var archBtn = document.createElement('button');
          archBtn.textContent = 'Архивировать';
          archBtn.style.cssText = 'padding:5px 12px;background:none;color:var(--text-2);border:1px solid var(--border);border-radius:7px;font-size:12px;cursor:pointer;font-family:inherit';
          archBtn.onclick = function() { kbArchiveItem('article', a.id, a.title); };
          actions.appendChild(editBtn); actions.appendChild(archBtn);
          header.appendChild(actions);
        }
        kbContent.appendChild(header);
        var body = document.createElement('div');
        body.innerHTML = mdToHtml(a.body);
        kbAttachImages(body);
        kbContent.appendChild(body);
        // Attachments block
        var atts = a.attachments || [];
        if (atts.length) {
          var attBlock = document.createElement('div');
          attBlock.style.cssText = 'margin-top:24px;padding-top:16px;border-top:1px solid var(--border)';
          var attTitle = document.createElement('div');
          attTitle.style.cssText = 'font-size:12px;font-weight:700;color:var(--text-2);letter-spacing:.05em;text-transform:uppercase;margin-bottom:10px';
          attTitle.textContent = 'Файлы';
          attBlock.appendChild(attTitle);
          atts.forEach(function(att, idx) {
            var row = document.createElement('div');
            row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--border)';
            var nameEl = document.createElement('div');
            nameEl.style.cssText = 'flex:1;min-width:0;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
            nameEl.textContent = att.name;
            var sizeEl = document.createElement('div');
            sizeEl.style.cssText = 'font-size:12px;color:var(--text-2);flex-shrink:0';
            sizeEl.textContent = att.size ? (att.size > 1048576 ? (att.size/1048576).toFixed(1) + ' МБ' : Math.round(att.size/1024) + ' КБ') : '';
            var dlBtn = document.createElement('a');
            dlBtn.href = att.url;
            dlBtn.download = att.name;
            dlBtn.textContent = 'Скачать';
            dlBtn.style.cssText = 'padding:4px 10px;background:none;border:1px solid var(--border);border-radius:6px;font-size:12px;color:var(--text);text-decoration:none;flex-shrink:0;cursor:pointer';
            row.appendChild(nameEl); row.appendChild(sizeEl); row.appendChild(dlBtn);
            if (att.mime === 'application/pdf' || (att.name && att.name.endsWith('.pdf'))) {
              var viewBtn = document.createElement('button');
              viewBtn.textContent = 'Открыть';
              viewBtn.style.cssText = 'padding:4px 10px;background:var(--primary);color:#fff;border:none;border-radius:6px;font-size:12px;cursor:pointer;font-family:inherit;flex-shrink:0';
              viewBtn.onclick = function() { kbShowPdfModal(att.url, att.name); };
              row.appendChild(viewBtn);
            }
            if (kbCanEdit) {
              var delBtn = document.createElement('button');
              delBtn.textContent = '✕';
              delBtn.style.cssText = 'background:none;border:none;cursor:pointer;color:var(--text-2);font-size:14px;flex-shrink:0;padding:0 4px';
              delBtn.title = 'Удалить файл';
              delBtn.onclick = (function(artId, i) { return function() {
                window.ui.confirm('Удалить файл «' + att.name + '»?').then(function(ok) {
                  if (!ok) return;
                  fetch('/kviz/api/kb/articles/' + artId + '/files/' + i, { method: 'DELETE', credentials: 'include' })
                    .then(function(r) { return r.json(); }).then(function(d) {
                      if (!d.ok) { window.ui && window.ui.toast({ type: 'error', text: d.error || 'Ошибка' }); return; }
                      loadKbArticle(artId);
                    });
                });
              }; })(a.id, idx);
              row.appendChild(delBtn);
            }
            attBlock.appendChild(row);
          });
          if (kbCanEdit) {
            var addFileRow = document.createElement('div');
            addFileRow.style.cssText = 'padding-top:10px';
            var fileInp = document.createElement('input');
            fileInp.type = 'file';
            fileInp.accept = '.pdf,.docx,.xlsx,.png,.jpg,.webp';
            fileInp.style.cssText = 'display:none';
            var addFileBtn = document.createElement('button');
            addFileBtn.textContent = '+ Файл';
            addFileBtn.style.cssText = 'padding:5px 12px;background:none;border:1px solid var(--border);border-radius:6px;font-size:12px;cursor:pointer;color:var(--primary);font-family:inherit';
            addFileBtn.onclick = function() { fileInp.click(); };
            fileInp.onchange = function() {
              if (!fileInp.files || !fileInp.files[0]) return;
              var fd = new FormData();
              fd.append('file', fileInp.files[0]);
              addFileBtn.disabled = true; addFileBtn.textContent = 'Загрузка…';
              fetch('/kviz/api/kb/articles/' + a.id + '/files', { method: 'POST', credentials: 'include', body: fd })
                .then(function(r) { return r.json(); }).then(function(d) {
                  if (d.error) { window.ui && window.ui.toast({ type: 'error', text: d.error }); addFileBtn.disabled = false; addFileBtn.textContent = '+ Файл'; return; }
                  loadKbArticle(a.id);
                }).catch(function() { addFileBtn.disabled = false; addFileBtn.textContent = '+ Файл'; });
            };
            addFileRow.appendChild(fileInp); addFileRow.appendChild(addFileBtn);
            attBlock.appendChild(addFileRow);
          }
          kbContent.appendChild(attBlock);
        } else if (kbCanEdit) {
          var addFileRow2 = document.createElement('div');
          addFileRow2.style.cssText = 'margin-top:16px;padding-top:12px;border-top:1px solid var(--border)';
          var fileInp2 = document.createElement('input');
          fileInp2.type = 'file';
          fileInp2.accept = '.pdf,.docx,.xlsx,.png,.jpg,.webp';
          fileInp2.style.cssText = 'display:none';
          var addFileBtn2 = document.createElement('button');
          addFileBtn2.textContent = '+ Файл';
          addFileBtn2.style.cssText = 'padding:5px 12px;background:none;border:1px solid var(--border);border-radius:6px;font-size:12px;cursor:pointer;color:var(--primary);font-family:inherit';
          addFileBtn2.onclick = function() { fileInp2.click(); };
          fileInp2.onchange = function() {
            if (!fileInp2.files || !fileInp2.files[0]) return;
            var fd = new FormData();
            fd.append('file', fileInp2.files[0]);
            addFileBtn2.disabled = true; addFileBtn2.textContent = 'Загрузка…';
            fetch('/kviz/api/kb/articles/' + a.id + '/files', { method: 'POST', credentials: 'include', body: fd })
              .then(function(r) { return r.json(); }).then(function(d) {
                if (d.error) { window.ui && window.ui.toast({ type: 'error', text: d.error }); addFileBtn2.disabled = false; addFileBtn2.textContent = '+ Файл'; return; }
                loadKbArticle(a.id);
              }).catch(function() { addFileBtn2.disabled = false; addFileBtn2.textContent = '+ Файл'; });
          };
          addFileRow2.appendChild(fileInp2); addFileRow2.appendChild(addFileBtn2);
          kbContent.appendChild(addFileRow2);
        }
        // highlight active nav item
        if (kbNav) {
          var btns = kbNav.querySelectorAll('button[data-id]');
          for (var i = 0; i < btns.length; i++) {
            btns[i].style.background = btns[i].getAttribute('data-id') === String(id) ? 'var(--primary-soft)' : '';
          }
        }
      })
      .catch(function () { kbContent.innerHTML = '<p style="color:var(--red)">Ошибка загрузки</p>'; });
  }

  function kbRenderTabs() {
    if (!kbTabsBar) return;
    kbTabsBar.innerHTML = '';
    KB_TABS.forEach(function(t) {
      var btn = document.createElement('button');
      btn.textContent = t.label;
      var active = t.id === kbActiveTab;
      btn.style.cssText = 'padding:9px 16px;border:none;border-bottom:2px solid ' + (active ? 'var(--primary)' : 'transparent') + ';background:none;cursor:pointer;font-size:14px;font-weight:' + (active ? '700' : '500') + ';font-family:inherit;color:' + (active ? 'var(--primary)' : 'var(--text-2)') + ';flex-shrink:0;white-space:nowrap;transition:color .15s';
      btn.onclick = function() { kbSwitchTab(t.id); };
      kbTabsBar.appendChild(btn);
    });
  }

  function kbRenderNav() {
    if (!kbNav) return;
    kbNav.innerHTML = '';
    var filtered = kbAllSections.filter(function(s) { return (s.tab || 'crm') === kbActiveTab; });
    if (kbNavSel) {
      kbNavSel.innerHTML = '<option value="">Выберите статью…</option>';
      filtered.forEach(function(s) {
        var grp = document.createElement('optgroup');
        grp.label = s.title;
        (s.articles || []).forEach(function(a) {
          var opt = document.createElement('option');
          opt.value = String(a.id);
          opt.textContent = a.title;
          grp.appendChild(opt);
        });
        kbNavSel.appendChild(grp);
      });
    }
    filtered.forEach(function(s) {
      var sec = document.createElement('div');
      sec.style.cssText = 'padding:0 8px 4px';
      var secHead = document.createElement('div');
      secHead.style.cssText = 'display:flex;align-items:center;gap:4px;padding:8px 12px 4px';
      var secTitle = document.createElement('div');
      secTitle.style.cssText = 'flex:1;font-size:11px;font-weight:700;color:var(--text-2);letter-spacing:.05em;text-transform:uppercase';
      secTitle.textContent = s.title;
      secHead.appendChild(secTitle);
      if (kbCanEdit) {
        var archSecBtn = document.createElement('button');
        archSecBtn.title = 'Архивировать раздел';
        archSecBtn.textContent = '✕';
        archSecBtn.style.cssText = 'background:none;border:none;cursor:pointer;font-size:11px;color:var(--text-2);padding:0 2px;line-height:1';
        archSecBtn.onclick = (function(sId, sTitle) { return function() { kbArchiveItem('section', sId, sTitle); }; })(s.id, s.title);
        secHead.appendChild(archSecBtn);
      }
      sec.appendChild(secHead);
      (s.articles || []).forEach(function(a) {
        var btn = document.createElement('button');
        btn.setAttribute('data-id', String(a.id));
        btn.style.cssText = 'width:100%;text-align:left;padding:7px 12px;border:none;background:none;cursor:pointer;font-size:14px;font-family:inherit;border-radius:8px;color:var(--text);transition:background .12s;display:flex;align-items:center;gap:6px';
        var iconSpan = document.createElement('span');
        iconSpan.innerHTML = kbKindSvg(a.kind, 13);
        iconSpan.style.cssText = 'color:var(--text-2);display:flex;align-items:center;flex-shrink:0';
        var titleSpan = document.createElement('span');
        titleSpan.textContent = a.title;
        btn.appendChild(iconSpan); btn.appendChild(titleSpan);
        btn.onmouseenter = function() { if (!btn.style.background) btn.style.background = 'var(--row-hover)'; };
        btn.onmouseleave = function() { if (btn.style.background === 'var(--row-hover)') btn.style.background = ''; };
        btn.onclick = function() { loadKbArticle(a.id); };
        sec.appendChild(btn);
      });
      if (kbCanEdit) {
        var addArtBtn = document.createElement('button');
        addArtBtn.textContent = '+ Статья';
        addArtBtn.style.cssText = 'width:100%;text-align:left;padding:5px 12px;border:none;background:none;cursor:pointer;font-size:12px;font-family:inherit;border-radius:6px;color:var(--primary)';
        addArtBtn.onclick = (function(sId) { return function() {
          kbMiniModal('Новая статья', 'Заголовок статьи', function(title) {
            fetch('/kviz/api/kb/articles', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ section_id: sId, title: title, body: '' }) })
              .then(function(r) { return r.json(); }).then(function(d) {
                if (d.error) { window.ui && window.ui.toast({ type: 'error', text: d.error }); return; }
                kbPopup.dataset.loaded = '';
                loadKbSections();
                if (d.id) setTimeout(function() { loadKbArticle(d.id); }, 300);
              });
          });
        }; })(s.id);
        sec.appendChild(addArtBtn);
      }
      kbNav.appendChild(sec);
    });
  }

  function kbSwitchTab(id) {
    kbActiveTab = id;
    try { localStorage.setItem('kbTab', id); } catch(e) {}
    kbRenderTabs();
    kbRenderNav();
    if (kbContent) kbContent.innerHTML = '<p style="color:var(--text-2)">Выберите тему слева</p>';
  }

  function loadKbSections() {
    if (!kbNav) return;
    kbNav.innerHTML = '<p style="padding:16px;color:var(--text-2);font-size:13px">Загрузка…</p>';
    fetch('/kviz/api/kb', { credentials: 'include' })
      .then(function(r) { return r.ok ? r.json() : []; })
      .then(function(sections) {
        kbAllSections = sections;
        kbRenderTabs();
        kbRenderNav();
        kbPopup.dataset.loaded = '1';
        // auto-load first article of active tab
        var filtered = kbAllSections.filter(function(s) { return (s.tab || 'crm') === kbActiveTab; });
        if (filtered.length && filtered[0].articles && filtered[0].articles.length) {
          loadKbArticle(filtered[0].articles[0].id);
        }
      })
      .catch(function() { kbNav.innerHTML = '<p style="padding:16px;color:var(--red);font-size:13px">Ошибка загрузки</p>'; });
  }

  if (kbNavSel) {
    kbNavSel.onchange = function() {
      var id = kbNavSel.value;
      if (id) loadKbArticle(Number(id));
    };
  }

  if (kbSearch) {
    kbSearch.oninput = function() {
      var q = kbSearch.value.trim().toLowerCase();
      if (!q) { kbRenderNav(); return; }
      if (!kbNav) return;
      kbNav.innerHTML = '';
      var results = [];
      kbAllSections.forEach(function(s) {
        var tabLabel = '';
        KB_TABS.forEach(function(t) { if (t.id === s.tab) tabLabel = t.label; });
        (s.articles || []).forEach(function(a) {
          if (a.title.toLowerCase().indexOf(q) !== -1) {
            results.push({ a: a, sTitle: s.title, tabLabel: tabLabel, tabId: s.tab || 'crm' });
          }
        });
      });
      if (!results.length) {
        kbNav.innerHTML = '<p style="padding:16px;color:var(--text-2);font-size:13px">Не найдено</p>';
        return;
      }
      results.forEach(function(r) {
        var btn = document.createElement('button');
        btn.setAttribute('data-id', String(r.a.id));
        btn.style.cssText = 'width:100%;text-align:left;padding:7px 12px 5px;border:none;background:none;cursor:pointer;font-size:14px;font-family:inherit;border-radius:8px;color:var(--text);transition:background .12s';
        var nameEl = document.createElement('div');
        nameEl.textContent = r.a.title;
        var tagEl = document.createElement('div');
        tagEl.style.cssText = 'font-size:11px;color:var(--text-2);margin-top:2px';
        tagEl.textContent = r.tabLabel + ' · ' + r.sTitle;
        btn.appendChild(nameEl); btn.appendChild(tagEl);
        btn.onmouseenter = function() { if (!btn.style.background) btn.style.background = 'var(--row-hover)'; };
        btn.onmouseleave = function() { if (btn.style.background === 'var(--row-hover)') btn.style.background = ''; };
        btn.onclick = function() {
          kbSearch.value = '';
          if (r.tabId !== kbActiveTab) kbSwitchTab(r.tabId);
          else kbRenderNav();
          loadKbArticle(r.a.id);
        };
        kbNav.appendChild(btn);
      });
    };
  }

  // ── Идеи — кнопка ─────────────────────────────────────────────────────────────
  var ideasBtn2 = $('ideas-btn');
  if (ideasBtn2) {
    ideasBtn2.addEventListener('click', function (e) {
      e.stopPropagation();
      showTab('ideas');
    });
  }

  // ── Колокольчик — уведомления ─────────────────────────────────────────────────
  var bellBtn      = $('bell-btn');
  var bellPanel    = $('bell-panel');
  var bellBadge    = $('bell-badge');
  var bellList     = $('bell-list');
  var bellReadAll  = $('bell-read-all');
  var bellClearAll = $('bell-clear-all');
  var bellHistBtn  = $('bell-history-btn');
  var bellHistBackdrop = $('bell-hist-backdrop');
  var bellHistModal    = $('bell-hist-modal');
  var bellHistList     = $('bell-hist-list');
  var bellHistMore     = $('bell-hist-more');
  var bellHistKind     = $('bell-hist-kind');
  var bellHistBefore   = null;

  function setBellBadge(n) {
    bellUnreadCount = n;
    if (!bellBadge) return;
    if (n > 0) { bellBadge.textContent = String(n > 99 ? '99+' : n); bellBadge.style.display = 'inline-flex'; }
    else bellBadge.style.display = 'none';
    updateDrawerBadges();
  }

  function setSummaryAlertsBadge(n) {
    var el = $('rail-badge-summary');
    if (!el) return;
    if (n > 0) { el.textContent = String(n > 99 ? '99+' : n); el.style.display = 'inline-flex'; }
    else el.style.display = 'none';
  }

  function renderNotification(n) {
    var el = document.createElement('div');
    el.style.cssText = 'position:relative;padding:10px 36px 10px 16px;cursor:pointer;transition:background .12s;border-bottom:1px solid var(--border)';
    if (!n.read_at) el.style.background = 'var(--primary-soft)';
    el.onmouseenter = function () { el.style.background = 'var(--row-hover)'; hideBtn.style.opacity='1'; };
    el.onmouseleave = function () { el.style.background = n.read_at ? '' : 'var(--primary-soft)'; hideBtn.style.opacity='0'; };
    var title = document.createElement('div');
    title.style.cssText = 'font-size:13px;font-weight:' + (n.read_at ? '500' : '700') + ';color:var(--text);line-height:1.4';
    title.textContent = n.title || '';
    el.appendChild(title);
    if (n.body) {
      var body = document.createElement('div');
      body.style.cssText = 'font-size:12px;color:var(--text-2);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
      body.textContent = n.body;
      el.appendChild(body);
    }
    var ts = document.createElement('div');
    ts.style.cssText = 'font-size:11px;color:var(--text-2);margin-top:3px';
    if (n.created_at) {
      var d = new Date(n.created_at);
      ts.textContent = d.toLocaleDateString('ru', { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
    }
    el.appendChild(ts);
    // Hide (X) button
    var hideBtn = document.createElement('button');
    hideBtn.style.cssText = 'position:absolute;top:8px;right:8px;background:none;border:none;cursor:pointer;font-size:14px;color:var(--text-2);opacity:0;transition:opacity .12s;padding:2px 4px';
    hideBtn.title = 'Скрыть'; hideBtn.textContent = '✕';
    hideBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      fetch('/kviz/api/notifications/' + n.id + '/clear', { method: 'POST', credentials: 'include' }).catch(function(){});
      el.remove();
    });
    el.appendChild(hideBtn);
    el.onclick = function () {
      if (!n.read_at) {
        fetch('/kviz/api/notifications/' + n.id + '/read', { method: 'POST', credentials: 'include' }).catch(function () {});
        n.read_at = new Date().toISOString();
        el.style.background = '';
        title.style.fontWeight = '500';
        setBellBadge(Math.max(0, bellUnreadCount - 1));
      }
      if (n.link) {
        var h = n.link.replace(/^#/, '');
        var seg = h.split('/')[0];
        if (seg === 'ideas') {
          closeBellPanel();
          window.openIdeasPopup && window.openIdeasPopup();
        } else if (h && ['feed','manager','agent','schedule','clients','funnel','chats','cashier','bp','sklad','measure','reports','settings'].indexOf(seg) >= 0) {
          showTab(seg);
        }
      }
      closeBellPanel();
    };
    return el;
  }

  function loadBellNotifications() {
    if (!bellList) return;
    bellList.innerHTML = '<div style="padding:16px;text-align:center;color:var(--text-2);font-size:13px">Загрузка…</div>';
    fetch('/kviz/api/notifications?limit=50', { credentials: 'include' })
      .then(function (r) { return r.ok ? r.json() : []; })
      .then(function (data) {
        bellList.innerHTML = '';
        if (!data.length) {
          bellList.innerHTML = '<div style="padding:16px;text-align:center;color:var(--text-2);font-size:13px">Нет уведомлений</div>';
          return;
        }
        for (var i = 0; i < data.length; i++) bellList.appendChild(renderNotification(data[i]));
      })
      .catch(function () { if (bellList) bellList.innerHTML = '<div style="padding:16px;color:var(--red);font-size:13px">Ошибка загрузки</div>'; });
  }

  function openBellPanel() { window.openRailPanel && window.openRailPanel('rp-bell'); }
  function closeBellPanel() { window.closeRailPanel && window.closeRailPanel(); }
  window._onRailOpen = window._onRailOpen || {};
  window._onRailOpen['rp-bell'] = loadBellNotifications;

  if (bellReadAll) {
    bellReadAll.addEventListener('click', function () {
      fetch('/kviz/api/notifications/read-all', { method: 'POST', credentials: 'include' })
        .then(function (r) { return r.ok ? r.json() : {}; })
        .then(function () { setBellBadge(0); loadBellNotifications(); })
        .catch(function () {});
    });
  }

  if (bellClearAll) {
    bellClearAll.addEventListener('click', function () {
      fetch('/kviz/api/notifications/clear', { method: 'POST', credentials: 'include' })
        .then(function (r) { return r.ok ? r.json() : {}; })
        .then(function () { setBellBadge(0); loadBellNotifications(); })
        .catch(function () {});
    });
  }

  // ── History modal ─────────────────────────────────────────────────────────

  function fmtNotifDate(iso) {
    var d = new Date(iso);
    var today = new Date(); today.setHours(0,0,0,0);
    var yest  = new Date(today); yest.setDate(yest.getDate()-1);
    var dn    = new Date(d); dn.setHours(0,0,0,0);
    var time  = d.toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
    if (dn.getTime() === today.getTime()) return 'Сегодня, ' + time;
    if (dn.getTime() === yest.getTime())  return 'Вчера, '   + time;
    return d.toLocaleDateString('ru', { day: 'numeric', month: 'short' }) + ', ' + time;
  }

  function renderHistItem(n) {
    var el = document.createElement('div');
    el.style.cssText = 'padding:10px 16px;border-bottom:1px solid var(--border);' + (n.cleared_at ? 'opacity:.55' : '');
    var title = document.createElement('div');
    title.style.cssText = 'font-size:13px;font-weight:' + (n.read_at ? '500' : '700') + ';color:var(--text)';
    title.textContent = n.title || '';
    el.appendChild(title);
    if (n.body) {
      var body = document.createElement('div');
      body.style.cssText = 'font-size:12px;color:var(--text-2);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
      body.textContent = n.body;
      el.appendChild(body);
    }
    var row = document.createElement('div');
    row.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-top:4px';
    var ts = document.createElement('span');
    ts.style.cssText = 'font-size:11px;color:var(--text-3)';
    ts.textContent = n.created_at ? fmtNotifDate(n.created_at) : '';
    row.appendChild(ts);
    if (n.link) {
      var go = document.createElement('button');
      go.style.cssText = 'background:none;border:none;font-size:11px;color:var(--brand);cursor:pointer;font-family:inherit';
      go.textContent = 'Перейти →';
      go.addEventListener('click', function() {
        closeHistModal();
        var h = n.link.replace(/^#/, '');
        if (h) showTab(h.split('/')[0]);
      });
      row.appendChild(go);
    }
    el.appendChild(row);
    return el;
  }

  function loadHistPage(reset) {
    if (reset) { bellHistBefore = null; if (bellHistList) bellHistList.innerHTML = ''; }
    var url = '/kviz/api/notifications/history?limit=50';
    if (bellHistBefore) url += '&before=' + encodeURIComponent(bellHistBefore);
    var kind = bellHistKind && bellHistKind.value;
    if (kind) url += '&kind=' + encodeURIComponent(kind);
    fetch(url, { credentials: 'include' })
      .then(function(r) { return r.ok ? r.json() : []; })
      .then(function(data) {
        if (!bellHistList) return;
        if (!data.length && !bellHistBefore) {
          bellHistList.innerHTML = '<div style="padding:32px;text-align:center;color:var(--text-2);font-size:14px">Уведомлений нет</div>';
        } else {
          for (var i=0; i<data.length; i++) bellHistList.appendChild(renderHistItem(data[i]));
        }
        if (bellHistMore) {
          if (data.length >= 50) {
            bellHistBefore = data[data.length-1].created_at;
            bellHistMore.style.display = 'inline-block';
          } else {
            bellHistMore.style.display = 'none';
          }
        }
      })
      .catch(function() {
        if (bellHistList) bellHistList.innerHTML = '<div style="padding:16px;color:var(--red)">Ошибка загрузки</div>';
      });
  }

  function openHistModal() {
    if (!bellHistModal || !bellHistBackdrop) return;
    closeBellPanel();
    bellHistBackdrop.style.display = 'block';
    bellHistModal.style.display = 'flex';
    loadHistPage(true);
  }
  function closeHistModal() {
    if (!bellHistModal || !bellHistBackdrop) return;
    bellHistBackdrop.style.display = 'none';
    bellHistModal.style.display = 'none';
  }

  if (bellHistBtn) bellHistBtn.addEventListener('click', openHistModal);
  if (bellHistBackdrop) bellHistBackdrop.addEventListener('click', closeHistModal);
  if ($('bell-hist-close')) $('bell-hist-close').addEventListener('click', closeHistModal);
  if (bellHistMore) bellHistMore.addEventListener('click', function() { loadHistPage(false); });
  if (bellHistKind) bellHistKind.addEventListener('change', function() { loadHistPage(true); });

  // notifications updated by pollBadges every 60s


  // Listen for live events forwarded from SSE relay (also catches 'notify')
  window.addEventListener('message', function (e) {
    if (!e.data || e.data.type !== 'live') return;
    if (e.data.topic === 'notify') pollBadges();
  });

  // ── Dropdown menus for BP, Склад, Замеры ────────────────────────────────────
  (function () {
    var BP_ITEMS = [
      { label: 'Отметки на смене',   path: '/kviz/crm/bp/checkin',          perm: 'bp.checkin' },
      { label: 'Z-отчёты',           path: '/kviz/crm/bp/z_report',         perm: 'bp.z_report' },
      { label: 'Приём смены',        path: '/kviz/crm/bp/shift_accept',     perm: 'bp.shift_accept' },
      { label: 'ЗРС',                path: '/kviz/crm/bp/expense',          perm: 'bp.expense' },
      { label: 'Заявления клиентов', path: '/kviz/crm/bp/client_statement', perm: 'bp.client_statement' },
      { label: 'Возвраты',           path: '/kviz/crm/bp/refunds',          perm: 'bp.refunds' },
    ];
    var SKLAD_ITEMS = [
      { label: 'Поступление',     path: '/kviz/crm/sklad/receipt',         perm: 'sklad.main' },
      { label: 'Перемещение',     path: '/kviz/crm/sklad/transfer',        perm: 'sklad.main' },
      { label: 'Списание',        path: '/kviz/crm/sklad/writeoff',        perm: 'sklad.main' },
      { label: 'Переоценка',      path: '/kviz/crm/sklad/reprice',         perm: 'sklad.main' },
    ];
    var MEASURE_ITEMS = [
      { label: 'Новый замер',     path: '/kviz/measure/new',           perm: 'measure' },
      { label: 'InBody скан',     path: '/kviz/measure/inbody',        perm: 'measure' },
      { label: 'InBody импорт',   path: '/kviz/measure/inbody-import', perm: 'measure' },
      { label: 'Поиск клиента',   path: '/kviz/measure',               perm: 'measure' },
    ];

    // Inject CSS once — menu is in body, position:fixed
    var ddStyle = document.createElement('style');
    ddStyle.textContent = '.tab-dd-menu{display:none;position:fixed;z-index:9000;min-width:200px;background:var(--surface,#fff);border:1px solid var(--border,#e5e7eb);border-radius:10px;box-shadow:0 4px 20px rgba(0,0,0,.18);padding:4px 0}.tab-dd-menu.open{display:block}.tab-dd-item{width:100%;text-align:left;border:none;background:none;padding:9px 16px;font-size:13px;font-weight:600;cursor:pointer;color:var(--text,#111);font-family:inherit;white-space:nowrap;display:block}.tab-dd-item:hover,.tab-dd-item.active{background:var(--primary-soft);color:var(--primary)}';
    document.head.appendChild(ddStyle);

    function navToSection(tabName, path) {
      showTab(tabName);
      var frameId = tabName + '-iframe';
      var frame = document.getElementById(frameId);
      if (frame && frame.contentWindow) {
        try { frame.contentWindow.postMessage({ type: 'sw-navigate', path: path }, origin); } catch (e2) {}
      }
    }

    function setupDropdown(btnId, tabName, items) {
      var btn = document.getElementById(btnId);
      if (!btn) return;

      // Filter by permission: show if user has at least one related perm
      var perms = window.SW_PERMS || {};
      var visItems = items.filter(function (it) { return !it.perm || !!perms[it.perm]; });
      if (visItems.length === 0) return; // no access — no dropdown

      // Track last active path for this tab
      var lastPath = visItems[0] ? visItems[0].path : null;

      // Build menu once, attach to body (avoids overflow:hidden clipping)
      var menu = document.createElement('div');
      menu.className = 'tab-dd-menu';
      visItems.forEach(function (item) {
        var el = document.createElement('button');
        el.className = 'tab-dd-item';
        el.textContent = item.label;
        el.setAttribute('data-path', item.path);
        el.setAttribute('data-tab', tabName);
        menu.appendChild(el);
      });
      document.body.appendChild(menu);

      function positionMenu() {
        var r = btn.getBoundingClientRect();
        menu.style.top  = (r.bottom + 4) + 'px';
        // Centre under button, stay within viewport
        var ml = r.left + r.width / 2 - 100; // half of min-width=200
        ml = Math.max(4, Math.min(ml, window.innerWidth - 204));
        menu.style.left = ml + 'px';
      }

      function openMenu() {
        // Mark active item
        menu.querySelectorAll('.tab-dd-item').forEach(function (el) {
          el.classList.toggle('active', el.getAttribute('data-path') === lastPath);
        });
        positionMenu();
        menu.classList.add('open');
      }
      function closeMenu() { menu.classList.remove('open'); }

      // Hover on desktop (>640 or landscape tablet)
      var oTimer = null, cTimer = null;
      function scheduleOpen()  { clearTimeout(cTimer); oTimer = setTimeout(openMenu, 80); }
      function scheduleClose() { clearTimeout(oTimer); cTimer = setTimeout(closeMenu, 250); }

      btn.addEventListener('mouseenter', function () { if (window.innerWidth > 640) scheduleOpen(); });
      btn.addEventListener('mouseleave', function () { if (window.innerWidth > 640) scheduleClose(); });
      menu.addEventListener('mouseenter', function () { if (window.innerWidth > 640) clearTimeout(cTimer); });
      menu.addEventListener('mouseleave', function () { if (window.innerWidth > 640) scheduleClose(); });

      // Click on menu items
      menu.addEventListener('click', function (e) {
        var el2 = e.target;
        while (el2 && !el2.getAttribute('data-path')) el2 = el2.parentElement;
        if (!el2) return;
        e.stopPropagation();
        lastPath = el2.getAttribute('data-path');
        closeMenu();
        navToSection(tabName, lastPath);
      });

      // Click on tab button
      var mobileOpen = false;
      btn.addEventListener('click', function (e) {
        clearTimeout(oTimer); clearTimeout(cTimer);
        if (window.innerWidth > 640) {
          if (menu.classList.contains('open')) { closeMenu(); }
          else { openMenu(); }
        } else {
          e.stopPropagation();
          if (!mobileOpen) {
            mobileOpen = true;
            openMenu();
          } else {
            mobileOpen = false;
            closeMenu();
            if (lastPath) showTab(tabName);
          }
        }
      });

      document.addEventListener('click', function () {
        mobileOpen = false;
        closeMenu();
      });

      // Reposition on scroll/resize
      window.addEventListener('resize', function () { if (menu.classList.contains('open')) positionMenu(); });
      var tabsEl = document.querySelector('.tabs');
      if (tabsEl) tabsEl.addEventListener('scroll', function () { if (menu.classList.contains('open')) positionMenu(); });
    }

    // Expose for panel/groups menu
    window.SW_TAB_ITEMS = { bp: BP_ITEMS, sklad: SKLAD_ITEMS, measure: MEASURE_ITEMS };

    setupDropdown('tab-btn-bp', 'bp', BP_ITEMS);
    setupDropdown('tab-btn-sklad', 'sklad', SKLAD_ITEMS);
    setupDropdown('tab-btn-measure', 'measure', MEASURE_ITEMS);
  }());

  // ── Collapsed tabs ────────────────────────────────────────────────────────────
  (function () {
    var tabsRow = $('tabs-row');
    var collapseBtn = $('tabs-collapse-btn');
    var COLLAPSE_KEY = 'sw-tabs-collapsed';
    var ICON_IN  = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" width="16" height="16"><path d="M11 17l-5-5 5-5"/><path d="M18 17l-5-5 5-5"/></svg>';
    var ICON_OUT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" width="16" height="16"><path d="M13 17l5-5-5-5"/><path d="M6 17l5-5-5-5"/></svg>';

    if (!tabsRow || !collapseBtn) return;

    // Apply initial state from server-injected window.SW_TABS_COLLAPSED
    var collapsed = !!window.SW_TABS_COLLAPSED;
    // localStorage takes precedence (immediate local override before server syncs)
    try { var ls = localStorage.getItem(COLLAPSE_KEY); if (ls !== null) collapsed = ls === 'true'; } catch (e) {}
    function applyCollapsed(val) {
      collapsed = val;
      if (val) tabsRow.classList.add('collapsed'); else tabsRow.classList.remove('collapsed');
      collapseBtn.innerHTML = val ? ICON_OUT : ICON_IN;
      // Attach/remove tips on tab buttons when collapsed
      var tabBtns = tabsRow.querySelectorAll('.tab-btn:not(.tab-collapse-btn)');
      var tabLabel = { manager: 'Менеджер', agent: 'Агент', schedule: 'Расписание', clients: 'Клиенты', funnel: 'Воронка', chats: 'Чаты', cashier: 'Касса', bp: 'Бизнес-процессы', sklad: 'Склад', kviz: 'Квалификация', measure: 'Замеры', reports: 'Отчёты', settings: 'Настройки', feed: 'Лента', ideas: 'Идеи' };
      for (var i = 0; i < tabBtns.length; i++) {
        var btn = tabBtns[i];
        var id = btn.id.replace('tab-btn-', '');
        if (val && window.ui && window.ui.tip) window.ui.tip(btn, tabLabel[id] || id);
        else if (!val) window.ui && window.ui.removeTip && window.ui.removeTip(btn);
      }
    }
    applyCollapsed(collapsed);

    collapseBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var next = !collapsed;
      applyCollapsed(next);
      try { localStorage.setItem(COLLAPSE_KEY, String(next)); } catch (e2) {}
      // Save to server (fire-and-forget)
      fetch('/kviz/api/me/ui', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ui_tabs_collapsed: next }), credentials: 'include' }).catch(function () {});
    });
  }());

  // ── Tab wheel scroll ─────────────────────────────────────────────────────────
  (function () {
    var tabsRow = $('tabs-row');
    if (!tabsRow) return;
    tabsRow.addEventListener('wheel', function (e) {
      if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      e.preventDefault();
      tabsRow.scrollLeft += e.deltaY;
    }, { passive: false });
    // Edge auto-scroll: when mouse near edge, scroll
    var edgeTimer = null;
    tabsRow.addEventListener('mousemove', function (e) {
      clearInterval(edgeTimer);
      var rect = tabsRow.getBoundingClientRect();
      var zone = 40;
      var speed = 4;
      if (e.clientX - rect.left < zone) {
        edgeTimer = setInterval(function () { tabsRow.scrollLeft -= speed; }, 16);
      } else if (rect.right - e.clientX < zone) {
        edgeTimer = setInterval(function () { tabsRow.scrollLeft += speed; }, 16);
      }
    });
    tabsRow.addEventListener('mouseleave', function () { clearInterval(edgeTimer); });
  }());

  // ── Open Windows (like 1С 8) ─────────────────────────────────────────────────
  (function () {
    var winBar = $('win-bar');
    if (!winBar) return;
    var userId = window.SW_USER_ID || 'anon';
    var LS_KEY = 'sw-wins-' + userId;
    var MAX_WINS = 12;

    // Window: { id, section, kind, title, subtitle, icon, payload }
    var wins = [];
    var activeWinId = null;

    function loadWins() {
      try { wins = JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch (e) { wins = []; }
    }
    function saveWins() {
      try { localStorage.setItem(LS_KEY, JSON.stringify(wins)); } catch (e) {}
    }
    loadWins();

    function renderWinBar() {
      // Show bar if >1 windows or any non-section kind
      var showBar = wins.length > 1 || (wins.length === 1 && wins[0].kind !== 'section');
      winBar.style.display = showBar ? 'flex' : 'none';
      winBar.innerHTML = '';
      for (var i = 0; i < wins.length; i++) {
        (function (win) {
          var chip = document.createElement('button');
          chip.className = 'wb-chip' + (win.id === activeWinId ? ' active' : '');
          if (window.ui && window.ui.tip) window.ui.tip(chip, 'Открытое окно: ' + (win.title || ''));
          chip.title = win.subtitle ? win.title + ' — ' + win.subtitle : win.title;
          var txt = document.createElement('span');
          txt.textContent = win.title;
          txt.style.maxWidth = '160px';
          txt.style.overflow = 'hidden';
          txt.style.textOverflow = 'ellipsis';
          var close = document.createElement('button');
          close.className = 'wb-chip-close';
          close.textContent = '×';
          close.title = 'Закрыть';
          close.addEventListener('click', function (e) {
            e.stopPropagation();
            closeWin(win.id);
          });
          chip.appendChild(txt);
          chip.appendChild(close);
          chip.addEventListener('click', function () { activateWin(win.id); });
          // Middle mouse = close
          chip.addEventListener('auxclick', function (e) { if (e.button === 1) { e.preventDefault(); closeWin(win.id); } });
          winBar.appendChild(chip);
        })(wins[i]);
      }
      // Close-all button
      if (wins.length > 1) {
        var closeAll = document.createElement('button');
        closeAll.className = 'wb-close-all';
        closeAll.textContent = 'Закрыть все';
        if (window.ui && window.ui.tip) window.ui.tip(closeAll, 'Закрыть все открытые окна (кроме несохранённых)');
        closeAll.addEventListener('click', function () {
          var toClose = wins.filter(function (w) { return w.id !== activeWinId; });
          if (!toClose.length) return;
          // Check for unsaved
          var unsavedCount = 0;
          for (var ci = 0; ci < toClose.length; ci++) {
            var frameId = (toClose[ci].section || 'unknown') + '-iframe';
            var fr = document.getElementById(frameId);
            if (fr && fr.dataset && fr.dataset.hasUnsaved === '1') unsavedCount++;
          }
          function doCloseAll() {
            var ids = toClose.map(function (w) { return w.id; });
            ids.forEach(function (id) { closeWin(id); });
          }
          if (unsavedCount > 0) {
            if (window.ui && window.ui.confirm) {
              window.ui.confirm('Есть окна с несохранёнными данными (' + unsavedCount + '). Закрыть всё равно?').then(function (ok) { if (ok) doCloseAll(); });
            } else if (confirm('Есть несохранённые данные. Закрыть всё?')) {
              doCloseAll();
            }
          } else {
            doCloseAll();
          }
        });
        winBar.appendChild(closeAll);
      }
    }

    function findWin(id) {
      for (var i = 0; i < wins.length; i++) if (wins[i].id === id) return i;
      return -1;
    }

    function openWin(w) {
      var idx = findWin(w.id);
      if (idx >= 0) {
        // Update title/subtitle/payload if changed
        wins[idx].title = w.title || wins[idx].title;
        if (w.subtitle !== undefined) wins[idx].subtitle = w.subtitle;
        if (w.payload !== undefined) wins[idx].payload = w.payload;
        activateWin(w.id);
        return;
      }
      // Enforce max: remove oldest non-active section or non-active window
      if (wins.length >= MAX_WINS) {
        for (var i = 0; i < wins.length; i++) {
          if (wins[i].id !== activeWinId) { wins.splice(i, 1); break; }
        }
      }
      wins.push({ id: w.id, section: w.section, kind: w.kind || 'doc', title: w.title, subtitle: w.subtitle || '', payload: w.payload || null });
      saveWins();
      activateWin(w.id);
    }

    function activateWin(id) {
      activeWinId = id;
      var idx = findWin(id);
      if (idx < 0) return;
      var win = wins[idx];
      // Switch to section tab
      if (win.section && win.section !== currentTab) showTab(win.section);
      // Notify iframe
      var frameId = (win.section || 'unknown') + '-iframe';
      var frame = document.getElementById(frameId);
      if (frame && frame.contentWindow) {
        try { frame.contentWindow.postMessage({ type: 'win:activate', id: win.id, payload: win.payload }, origin); } catch (e) {}
      }
      renderWinBar();
    }

    function closeWin(id) {
      var idx = findWin(id);
      if (idx < 0) return;
      var win = wins[idx];
      // Send close to iframe
      var frameId = (win.section || 'unknown') + '-iframe';
      var frame = document.getElementById(frameId);
      if (frame && frame.contentWindow) {
        try { frame.contentWindow.postMessage({ type: 'win:close', id: id }, origin); } catch (e) {}
      }
      wins.splice(idx, 1);
      if (activeWinId === id) activeWinId = wins.length ? wins[wins.length - 1].id : null;
      saveWins();
      renderWinBar();
    }

    // Add section window when tab is switched
    window._winAddSection = function (tabName) {
      var title = TAB_LABEL[tabName] || tabName;
      var idx = findWin('section:' + tabName);
      if (idx >= 0) { activeWinId = 'section:' + tabName; renderWinBar(); return; }
      openWin({ id: 'section:' + tabName, section: tabName, kind: 'section', title: title });
    };

    // Handle win:open/win:close/win:update from iframes
    window.addEventListener('message', function (e) {
      if (e.origin !== origin) return;
      var d = e.data;
      if (!d || !d.type) return;
      if (d.type === 'win:open')   openWin(d);
      if (d.type === 'win:close')  closeWin(d.id);
      if (d.type === 'win:update') {
        var idx = findWin(d.id);
        if (idx >= 0) { wins[idx].title = d.title || wins[idx].title; if (d.subtitle !== undefined) wins[idx].subtitle = d.subtitle; saveWins(); renderWinBar(); }
      }
    });

    // Drawer open windows section (mobile)
    function renderDrawerWins() {
      var container = document.getElementById('drawer-wins-list');
      if (!container) return;
      container.innerHTML = '';
      var nonSection = wins.filter(function (w) { return w.kind !== 'section'; });
      var drawerWins = document.getElementById('drawer-wins');
      if (drawerWins) drawerWins.style.display = nonSection.length ? '' : 'none';
      for (var i = 0; i < nonSection.length; i++) {
        (function (win) {
          var item = document.createElement('button');
          item.className = 'drawer-item';
          item.textContent = win.title;
          item.onclick = function () { activateWin(win.id); closeDrawer(); };
          container.appendChild(item);
        })(nonSection[i]);
      }
    }

    // Patch showTab to track section windows
    var _origShowTab = window._showTabOrig || null;
    // We hook into the existing updateBadges call chain via a postMessage trick
    // Actually we patch by wrapping the tab click handlers
    // Simpler: listen to hashchange and currentTab changes
    var _prevTab = null;
    setInterval(function () {
      if (currentTab && currentTab !== _prevTab) {
        _prevTab = currentTab;
        window._winAddSection(currentTab);
        renderWinBar();
        renderDrawerWins();
      }
    }, 200);

    renderWinBar();
  }());

  // Add drawer wins section HTML dynamically
  (function () {
    var drawerItems = $('drawer-items');
    if (!drawerItems) return;
    var winsSection = document.createElement('div');
    winsSection.id = 'drawer-wins';
    winsSection.style.display = 'none';
    winsSection.innerHTML = '<div style="padding:8px 18px 4px;font-size:11px;font-weight:700;color:var(--text-2);letter-spacing:.05em;text-transform:uppercase">Открытые окна</div><div id="drawer-wins-list"></div><div style="margin:4px 18px 4px;border-top:1px solid var(--border)"></div>';
    drawerItems.parentNode.insertBefore(winsSection, drawerItems.nextSibling);
  }());

  // ── Footer status strip ───────────────────────────────────────────────────────
  (function () {
    var sfVersion   = $('sf-version');
    var sfDot       = $('sf-dot');
    var sfTooltip   = $('sf-tooltip');
    var sfVersionDr = $('sf-version-drawer');
    var sfDotDr     = $('sf-dot-drawer');
    var sfStatusDr  = $('sf-status-drawer');

    function setDot(el, state, label) {
      if (!el) return;
      el.className = 'sf-dot ' + state;
      el.title = label || '';
    }

    function formatUptime(s) {
      if (!s || s < 0) return null;
      var h = Math.floor(s / 3600);
      var m = Math.floor((s % 3600) / 60);
      if (h >= 24) return Math.floor(h / 24) + ' д ' + (h % 24) + ' ч';
      if (h > 0)   return h + ' ч ' + m + ' мин';
      return m + ' мин';
    }

    function fmtDate(iso) {
      if (!iso) return null;
      var d = new Date(iso);
      return String(d.getDate()).padStart(2,'0') + '.' + String(d.getMonth()+1).padStart(2,'0') + '.' + d.getFullYear() + ' ' + String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0');
    }

    function updateStatus(data) {
      var ver = (data && data.version) || '—';
      if (sfVersion) sfVersion.textContent = ver;
      if (sfVersionDr) sfVersionDr.textContent = ver;

      if (!data || !data.ok) {
        setDot(sfDot, 'red', 'Нет ответа от сервера');
        setDot(sfDotDr, 'red');
        if (sfStatusDr) sfStatusDr.textContent = 'Нет ответа';
        if (sfTooltip)  sfTooltip.textContent = 'Нет ответа от сервера';
        return;
      }
      var state = (data.db_ms === null || !data.ok) ? 'red' : (data.db_ms >= 1500 ? 'yellow' : 'green');
      var uptime = formatUptime(data.uptime_s);
      var lastCrash = data.last_crash_at ? fmtDate(data.last_crash_at) : 'сбоев не было';
      var tooltipText = 'Сервер работает. Отклик: ' + (data.db_ms !== null ? data.db_ms + ' мс' : '—') + '\nБез перезапуска: ' + (uptime || '—') + '\nПоследний сбой: ' + lastCrash;
      setDot(sfDot, state, tooltipText);
      setDot(sfDotDr, state);
      if (sfStatusDr) sfStatusDr.textContent = data.db_ms !== null ? data.db_ms + ' мс' : 'ок';
      if (sfTooltip)  sfTooltip.textContent = tooltipText;
    }

    function pollStatus() {
      if (!navigator.onLine || _svrDown) { updateStatus(null); return; }
      var t = Date.now();
      fetch('/kviz/api/status', { credentials: 'include' })
        .then(function (r) {
          if (_isServerErr(r.status)) { _svrFail(); updateStatus(null); return null; }
          _svrOk();
          return r.ok ? r.json() : null;
        })
        .then(function (d) {
          if (d === undefined) return;
          var elapsed = Date.now() - t;
          if (d && elapsed > 3000) d.db_ms = elapsed;
          updateStatus(d);
        })
        .catch(function () { updateStatus(null); _svrFail(); });
    }
    _svrPolls.push(pollStatus);

    // Tooltip hover/tap on dot
    if (sfDot && sfTooltip) {
      sfDot.addEventListener('mouseenter', function () { sfTooltip.style.display = 'block'; });
      sfDot.addEventListener('mouseleave', function () { sfTooltip.style.display = 'none'; });
      sfDot.addEventListener('click', function () {
        sfTooltip.style.display = sfTooltip.style.display === 'block' ? 'none' : 'block';
      });
      document.addEventListener('click', function (e) {
        if (e.target !== sfDot) sfTooltip.style.display = 'none';
      });
    }

    pollStatus();
    setInterval(pollStatus, 30000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) pollStatus(); });
    window.addEventListener('online',  function () { updateStatus(null); setTimeout(pollStatus, 500); });
    window.addEventListener('offline', function () { updateStatus(null); });
  }());

  // ── Important FAB + panel ─────────────────────────────────────────────────────
  (function () {
    if (!window.SW_HAS_IMPORTANT) return;
    var fab  = $('imp-fab');
    var list = $('imp-list');
    if (!fab) return;
    fab.style.display = 'inline-flex';

    var impData = null;
    var impFilter = '';
    var impLoading = false;
    var impInterval = null;
    var KIND_LABEL = {
      lead: 'Лид', touch: 'Касание', task: 'Задача', booking: 'Запись',
      no_show: 'Неявка', plan_ending: 'Абонемент', bp_waiting: 'БП', refund_waiting: 'Возврат',
      device_blocked: 'Аппарат', watch_alert: 'Тревога',
    };

    function setFabBadge(n) {
      var badge = $('imp-fab-badge');
      if (!badge) return;
      if (n > 0) { badge.textContent = n > 99 ? '99+' : String(n); badge.style.display = 'inline-flex'; }
      else badge.style.display = 'none';
    }

    var chipsEl = $('imp-chips');

    function rebuildChips(availKinds, counts) {
      if (!chipsEl) return;
      chipsEl.innerHTML = '';
      var allBtn = document.createElement('button');
      allBtn.className = 'imp-chip' + (impFilter === '' ? ' active' : '');
      allBtn.setAttribute('data-kind', '');
      allBtn.textContent = 'Все'; if (counts.total) allBtn.textContent += ' (' + counts.total + ')';
      allBtn.addEventListener('click', function() { impFilter = ''; rebuildChips(availKinds, counts); if (impData) renderItems(impData); });
      chipsEl.appendChild(allBtn);
      (availKinds || []).forEach(function(kind) {
        var btn = document.createElement('button');
        btn.className = 'imp-chip' + (impFilter === kind ? ' active' : '');
        btn.setAttribute('data-kind', kind);
        var n = counts[kind] || 0;
        btn.textContent = (KIND_LABEL[kind] || kind) + (n > 0 ? ' (' + n + ')' : '');
        btn.addEventListener('click', function() { impFilter = kind; rebuildChips(availKinds, counts); if (impData) renderItems(impData); });
        chipsEl.appendChild(btn);
      });
    }

    function renderItems(data) {
      if (!list) return;
      var items = (data.items || []).slice();
      if (impFilter) items = items.filter(function(i) { return i.kind === impFilter; });
      list.innerHTML = '';
      if (!items.length) { list.innerHTML = '<div class="imp-empty">🎉 Всё сделано!<br>Нет активных дел</div>'; return; }
      for (var i = 0; i < items.length; i++) {
        (function(item) {
          var el = document.createElement('div');
          el.className = 'imp-item' + (item.overdue ? ' overdue' : '');
          var top = document.createElement('div'); top.className = 'imp-item-top';
          var title = document.createElement('div'); title.className = 'imp-item-title'; title.textContent = item.title;
          var kindEl = document.createElement('span'); kindEl.className = 'imp-item-kind ' + item.kind; kindEl.textContent = KIND_LABEL[item.kind] || item.kind;
          top.appendChild(title); top.appendChild(kindEl);
          var sub = document.createElement('div'); sub.className = 'imp-item-sub'; sub.textContent = item.subtitle;
          var go = document.createElement('button'); go.className = 'imp-go'; go.textContent = 'Перейти →';
          go.addEventListener('click', function() {
            closePanel();
            if (item.link && item.link.section) {
              showTab(item.link.section);
              var frame = document.getElementById(item.link.section + '-iframe');
              if (frame && frame.contentWindow && item.link.params) {
                try { frame.contentWindow.postMessage({ type: 'sw-navigate', params: item.link.params }, origin); } catch(e2) {}
              }
            }
          });
          el.appendChild(top); el.appendChild(sub); el.appendChild(go);
          if (item.actions && item.actions.length) {
            var actRow = document.createElement('div');
            actRow.style.cssText = 'display:flex;gap:6px;margin-top:4px;flex-wrap:wrap';
            item.actions.forEach(function(act) {
              var btn = document.createElement('button');
              btn.className = 'imp-go';
              btn.style.cssText = 'background:var(--primary);color:#fff;border-color:var(--primary)';
              btn.textContent = act.label;
              btn.setAttribute('data-tip-id', 'important.watch_alert.ack');
              btn.addEventListener('click', function() {
                btn.disabled = true;
                fetch(act.api, { method: 'POST', credentials: 'include' })
                  .then(function(r) { return r.json(); })
                  .then(function() { el.style.opacity = '0.4'; impData = null; setTimeout(loadImportant, 500); })
                  .catch(function() { btn.disabled = false; });
              });
              actRow.appendChild(btn);
            });
            el.appendChild(actRow);
          }
          list.appendChild(el);
        })(items[i]);
      }
    }

    function renderList(data) {
      if (!list) return;
      var cnt = data.counts || {};
      setFabBadge(cnt.total || 0);
      rebuildChips(data.available_kinds || [], cnt);
      renderItems(data);
    }

    // Key tracking for sound detection on new important items
    var IMP_KEYS_SK   = 'sw.imp.keys';
    var IMP_KEYS_DATE = 'sw.imp.keys.d';
    var _impFirstLoad = true;
    var KIND_TO_SND   = { lead: 'new_lead', touch: 'touch_due', task: 'task_due', booking: 'booking_missed', no_show: 'booking_missed' };
    var SND_PRIORITY  = ['booking_missed', 'new_lead', 'task_due', 'touch_due'];

    function loadImpKeys() {
      try {
        var today = new Date(Date.now() + 5*3600000).toISOString().slice(0,10);
        if (localStorage.getItem(IMP_KEYS_DATE) !== today) return null;
        var raw = localStorage.getItem(IMP_KEYS_SK);
        return raw ? JSON.parse(raw) : null;
      } catch (e) { return null; }
    }
    function saveImpKeys(keys) {
      try {
        var today = new Date(Date.now() + 5*3600000).toISOString().slice(0,10);
        localStorage.setItem(IMP_KEYS_SK, JSON.stringify(keys));
        localStorage.setItem(IMP_KEYS_DATE, today);
      } catch (e) {}
    }

    function detectAndPlayImpSound(d) {
      var newKeys = d.keys || (d.items || []).map(function(i){ return i.id; });
      var oldKeys = loadImpKeys();
      saveImpKeys(newKeys);
      if (!oldKeys) return; // first load — store silently
      var oldSet = {};
      for (var i = 0; i < oldKeys.length; i++) oldSet[oldKeys[i]] = true;
      var newKinds = {};
      (d.items || []).forEach(function(item) { if (!oldSet[item.id]) newKinds[item.kind] = true; });
      if (!Object.keys(newKinds).length) return;
      for (var p = 0; p < SND_PRIORITY.length; p++) {
        var evt = SND_PRIORITY[p];
        for (var kind in KIND_TO_SND) {
          if (KIND_TO_SND[kind] === evt && newKinds[kind]) {
            if (window.ui && window.ui.playSound) window.ui.playSound(evt);
            return;
          }
        }
      }
    }

    function loadImportant() {
      if (impLoading) return;
      impLoading = true;
      fetch('/kviz/api/important', { credentials: 'include' })
        .then(function(r) { return r.ok ? r.json() : null; })
        .then(function(d) {
          impLoading = false;
          if (!d) return;
          if (!_impFirstLoad) detectAndPlayImpSound(d);
          _impFirstLoad = false;
          impData = d;
          setFabBadge(d.counts ? d.counts.total : 0);
          var rpImp = $('rp-important');
          if (rpImp && rpImp.classList.contains('rp-active')) renderList(d);
        })
        .catch(function() { impLoading = false; });
    }

    window._impLoad = loadImportant;

    function openPanel() {
      window.openRailPanel && window.openRailPanel('rp-important');
    }
    function closePanel() {
      window.closeRailPanel && window.closeRailPanel();
    }

    window._onRailOpen = window._onRailOpen || {};
    window._onRailOpen['rp-important'] = function () {
      if (impData) renderList(impData);
      else { if (list) list.innerHTML = '<div class="imp-empty">Загрузка…</div>'; loadImportant(); }
    };

    fab.addEventListener('click', function(e) { e.stopPropagation(); openPanel(); });

    loadImportant();
    impInterval = setInterval(loadImportant, 60000); // один таймер для звука и панели
  }());

  // ── Summary panel ─────────────────────────────────────────────────────────────
  (function () {
    if (!window.SW_HAS_SUMMARY) return;
    var sumBody = $('sum-body');
    if (!sumBody) return;

    var _sumAbort = null; // AbortController for in-flight request

    var BLOCK_LABEL = {
      my_bookings: 'Расписание', my_tasks: 'Мои задачи', my_sales_shift: 'Мои продажи',
      branch_plan: 'Продажи филиала', new_leads: 'Новые заявки', birthdays: 'Дни рождения',
      plans_ending: 'Абонементы заканчиваются', next_shift: 'Следующая смена',
      cash_not_closed: 'Касса не закрыта', shift_not_accepted: 'Смена не принята', cash_diff: 'Расхождение кассы',
    };
    var BLOCK_SECTION = {
      my_bookings: 'schedule', my_tasks: 'tasks', my_sales_shift: 'cashier',
      branch_plan: 'reports', new_leads: 'funnel', birthdays: 'feed',
      plans_ending: 'clients', next_shift: null,
      cash_not_closed: 'cashier', shift_not_accepted: 'bp', cash_diff: 'cashier',
    };

    function renderSummary(d) {
      if (!sumBody) return;
      sumBody.innerHTML = '';
      // Header: greeting + date + weather
      var header = document.createElement('div');
      header.style.cssText = 'display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:16px';
      var greetWrap = document.createElement('div');
      var greetEl = document.createElement('div');
      greetEl.className = 'sum-greeting';
      greetEl.textContent = (d.greeting || 'Добро пожаловать') + (d.greeting_name ? ', ' + d.greeting_name + '!' : '!');
      greetWrap.appendChild(greetEl);
      if (d.date) {
        var dateEl = document.createElement('div');
        dateEl.style.cssText = 'font-size:13px;color:var(--text-2);margin-top:4px';
        dateEl.textContent = d.date;
        greetWrap.appendChild(dateEl);
      }
      header.appendChild(greetWrap);
      if (d.weather) {
        var w = d.weather;
        var wEl = document.createElement('div');
        wEl.className = 'sum-weather';
        var wIcon = document.createElement('div'); wIcon.className = 'sum-w-icon'; wIcon.textContent = w.icon || '🌤️';
        var wInfo = document.createElement('div');
        var wTemp = document.createElement('div'); wTemp.className = 'sum-w-temp'; wTemp.textContent = w.temp + '°C';
        var wDesc = document.createElement('div'); wDesc.className = 'sum-w-desc'; wDesc.textContent = w.description || '';
        wInfo.appendChild(wTemp); wInfo.appendChild(wDesc);
        wEl.appendChild(wIcon); wEl.appendChild(wInfo);
        header.appendChild(wEl);
      }
      sumBody.appendChild(header);
      // Blocks
      if (d.blocks) {
        var grid = document.createElement('div');
        grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px';
        Object.keys(d.blocks).forEach(function(code) {
          if (code === '_no_schedule') return; // rendered separately below
          if (!BLOCK_LABEL[code]) return; // skip unknown codes
          var bdata = d.blocks[code];
          var card = document.createElement('div');
          card.style.cssText = 'background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:12px 14px;cursor:pointer;transition:background .12s';
          card.onmouseenter = function(){ card.style.background='var(--surface-2)'; };
          card.onmouseleave = function(){ card.style.background='var(--surface)'; };
          var lbl = document.createElement('div');
          lbl.style.cssText = 'font-size:11px;font-weight:700;color:var(--text-3);text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px';
          lbl.textContent = BLOCK_LABEL[code];
          card.appendChild(lbl);
          var content = document.createElement('div');
          content.style.cssText = 'font-size:13px;color:var(--text)';
          if (!bdata || bdata.error) {
            content.textContent = bdata && bdata.error ? 'Не загрузилось' : 'Нет данных'; content.style.color = 'var(--text-3)';
          } else if (code === 'my_bookings') {
            content.innerHTML = '<b style="font-size:20px">' + (bdata.count||0) + '</b> записей<br><span style="color:var(--text-2);font-size:12px">предстоит ' + (bdata.upcoming||0) + '</span>';
          } else if (code === 'my_tasks') {
            content.innerHTML = '<b style="font-size:20px">' + (bdata.count||0) + '</b> задач<br><span style="color:var(--red);font-size:12px">просроч. ' + (bdata.overdue||0) + '</span>';
          } else if (code === 'my_sales_shift' || code === 'branch_plan') {
            content.innerHTML = '<b style="font-size:20px">' + (bdata.count||0) + '</b> продаж<br><span style="color:var(--text-2);font-size:12px">' + (bdata.total ? Number(bdata.total).toLocaleString('ru') + ' ₸' : '0 ₸') + '</span>';
          } else if (code === 'new_leads') {
            content.innerHTML = '<b style="font-size:20px">' + (bdata.count||0) + '</b> в очереди';
          } else if (code === 'birthdays') {
            var names = (bdata.items||[]).map(function(x){return x.name;}).join(', ');
            var bdEl = document.createElement('span');
            if (names) { bdEl.style.cssText = 'font-size:13px'; bdEl.textContent = names; }
            else { bdEl.style.color = 'var(--text-3)'; bdEl.textContent = 'Нет сегодня'; }
            content.appendChild(bdEl);
          } else if (code === 'plans_ending') {
            content.innerHTML = '<b style="font-size:20px">' + (bdata.count||0) + '</b> истекают скоро';
          } else if (code === 'cash_not_closed') {
            var nc = (bdata.items||[]).length;
            content.innerHTML = nc > 0
              ? '<b style="font-size:20px;color:var(--red)">' + nc + '</b> <span style="color:var(--red)">не закрыт' + (nc===1?'а':'ы') + '</span>'
              : '<span style="color:var(--text-3)">Всё в порядке</span>';
          } else if (code === 'shift_not_accepted') {
            var ns = (bdata.items||[]).length;
            content.innerHTML = ns > 0
              ? '<b style="font-size:20px;color:var(--orange,"#f97316")">' + ns + '</b> <span style="color:var(--orange,"#f97316")">не принят' + (ns===1?'а':'ы') + '</span>'
              : '<span style="color:var(--text-3)">Всё принято</span>';
          } else if (code === 'cash_diff') {
            var nd = (bdata.items||[]).length;
            content.innerHTML = nd > 0
              ? '<b style="font-size:20px;color:var(--red)">' + nd + '</b> <span style="color:var(--red)">расхождени' + (nd===1?'е':'я') + '</span>'
              : '<span style="color:var(--text-3)">Нет расхождений</span>';
          } else if (code === 'next_shift') {
            if (bdata && bdata.date) {
              var nsDate = document.createElement('b'); nsDate.textContent = String(bdata.date);
              var nsTime = document.createElement('span');
              nsTime.style.cssText = 'color:var(--text-2);font-size:12px;display:block';
              nsTime.textContent = (bdata.time_from||'') + (bdata.time_to ? ' – ' + bdata.time_to : '');
              content.appendChild(nsDate); content.appendChild(document.createElement('br')); content.appendChild(nsTime);
            } else {
              content.textContent = 'Не задано'; content.style.color = 'var(--text-3)';
            }
          }
          card.appendChild(content);
          var sec = BLOCK_SECTION[code];
          if (sec) {
            card.addEventListener('click', function() {
              closeSummary(); showTab(sec);
            });
          }
          grid.appendChild(card);
        });
        sumBody.appendChild(grid);
        // _no_schedule: show as footer line, not a card
        if (d.blocks._no_schedule && d.blocks._no_schedule.length) {
          var nsLine = document.createElement('div');
          nsLine.style.cssText = 'font-size:12px;color:var(--text-3);margin-top:4px';
          var canSettings = window.SW_PERMS && window.SW_PERMS['settings.branches'];
          if (canSettings) {
            var nsLink = document.createElement('a');
            nsLink.href = '#';
            nsLink.style.cssText = 'color:var(--primary);text-decoration:none';
            nsLink.textContent = 'Не задан график филиала';
            nsLink.onclick = function(e) { e.preventDefault(); closeSummary(); showTab('settings'); };
            nsLine.appendChild(nsLink);
          } else {
            nsLine.textContent = 'Не задан график филиала';
          }
          sumBody.appendChild(nsLine);
        }
      }
    }

    function openSummary() {
      window.openRailPanel && window.openRailPanel('rp-summary');
    }
    function closeSummary() {
      window.closeRailPanel && window.closeRailPanel();
    }

    function showSumError(is401) {
      if (!sumBody) return;
      sumBody.innerHTML = '';
      var errEl = document.createElement('div');
      errEl.style.cssText = 'padding:32px;text-align:center;color:var(--text-2);font-size:14px;display:flex;flex-direction:column;align-items:center;gap:12px';
      var msg = document.createElement('div');
      msg.textContent = is401 ? 'Сессия закончилась, войдите заново' : 'Не загрузилось';
      errEl.appendChild(msg);
      if (is401) {
        var loginBtn = document.createElement('button');
        loginBtn.style.cssText = 'padding:10px 20px;background:var(--primary);color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer;min-height:44px;font-family:inherit';
        loginBtn.textContent = 'Войти';
        loginBtn.onclick = function() { window.location.href = '/login'; };
        errEl.appendChild(loginBtn);
      } else {
        var retry = document.createElement('button');
        retry.style.cssText = 'padding:10px 20px;background:none;border:1px solid var(--border);border-radius:8px;font-size:14px;cursor:pointer;min-height:44px;font-family:inherit;color:var(--text-2)';
        retry.textContent = 'Повторить';
        if (window.ui && window.ui.tip) window.ui.tip(retry, 'Загрузить сводку ещё раз');
        retry.onclick = loadSummary;
        errEl.appendChild(retry);
      }
      sumBody.appendChild(errEl);
    }

    function loadSummary() {
      if (!sumBody) return;
      // Cancel previous in-flight request
      if (_sumAbort) { try { _sumAbort.abort(); } catch(e) {} }
      var ctrl = new AbortController();
      _sumAbort = ctrl;
      var timer = setTimeout(function() { try { ctrl.abort(); } catch(e) {} }, 15000);
      sumBody.innerHTML = '<div style="padding:32px;text-align:center;color:var(--text-2);font-size:14px">Загрузка…</div>';
      fetch('/kviz/api/summary', { credentials: 'include', signal: ctrl.signal })
        .then(function(r) {
          if (r.status === 401) return Promise.reject({ is401: true });
          if (!r.ok) return Promise.reject(new Error('HTTP ' + r.status));
          return r.json();
        })
        .then(function(d) {
          clearTimeout(timer);
          if (_sumAbort !== ctrl) return; // superseded by newer request
          _sumAbort = null;
          renderSummary(d);
        })
        .catch(function(e) {
          clearTimeout(timer);
          if (_sumAbort !== ctrl) return; // superseded by a newer loadSummary call
          _sumAbort = null;
          showSumError(!!(e && e.is401));
        });
    }

    window._onRailOpen = window._onRailOpen || {};
    window._onRailOpen['rp-summary'] = function () {
      if (window.ui && window.ui.playSound) window.ui.playSound('summary_open');
      loadSummary();
    };

    // Auto-open once per day
    fetch('/kviz/api/me/prefs/summary', { credentials: 'include' })
      .then(function(r) { return r.ok ? r.json() : {}; })
      .then(function(prefs) {
        if (prefs.enabled === false) return;
        if (prefs.auto_open === false) return;
        var tzMs = Date.now() + 5 * 3600000;
        var d = new Date(tzMs);
        var todayStr = d.getUTCFullYear() + '-'
          + String(d.getUTCMonth() + 1).padStart(2, '0') + '-'
          + String(d.getUTCDate()).padStart(2, '0');
        if (prefs.last_auto_date === todayStr) return;
        setTimeout(function() {
          openSummary();
          fetch('/kviz/api/me/prefs/summary', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ last_auto_date: todayStr }), credentials: 'include' }).catch(function() {});
        }, 1000);
      })
      .catch(function() {});
  }());

  // ── Search palette ────────────────────────────────────────────────────────────
  (function () {
    var backdrop = $('sp-backdrop');
    var box      = $('sp-box');
    var input    = $('sp-input');
    var results  = $('sp-results');
    var closeBtn = $('sp-close');
    var srchField = $('srch-field');
    var srchMob   = $('srch-mob-btn');
    if (!backdrop || !box || !input) return;

    var IS_MAC = /Mac/.test(navigator.platform || '');
    // Update placeholder with correct shortcut
    if (srchField) srchField.placeholder = 'Поиск  ' + (IS_MAC ? '⌘K' : 'Ctrl+K');

    var activeType = '';     // current chip filter
    var debounceTimer = null;
    var currentAbort = null; // AbortController
    var focusedIdx = -1;     // keyboard navigation index

    // ── Type icons SVG (inline, 13×13) ───────────────────────────────────────
    var TYPE_ICONS = {
      clients: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
      leads:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
      docs:    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
      tasks:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
      staff:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>',
      settings:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.07 4.93l-1.41 1.41M4.93 4.93l1.41 1.41M19.07 19.07l-1.41-1.41M4.93 19.07l1.41-1.41M22 12h-2M4 12H2M12 2v2M12 20v2"/></svg>',
      kb:      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>',
    };

    var spPreview = $('sp-preview');

    // ── Transliteration: EN QWERTY ↔ RU layout ───────────────────────────────
    var EN_TO_RU = {q:'й',w:'ц',e:'у',r:'к',t:'е',y:'н',u:'г',i:'ш',o:'щ',p:'з','[':'х',']':'ъ',a:'ф',s:'ы',d:'в',f:'а',g:'п',h:'р',j:'о',k:'л',l:'д',';':'ж',"'":'э',z:'я',x:'ч',c:'с',v:'м',b:'и',n:'т',m:'ь'};
    function tryTranslit(q) {
      var lower = q.toLowerCase();
      if (/[a-z]/.test(lower) && !/[а-яёА-ЯЁ]/.test(q)) {
        var t = lower.split('').map(function(c) { return EN_TO_RU[c] || c; }).join('');
        return t !== lower ? t : null;
      }
      return null;
    }

    // ── Calculator (no eval) ─────────────────────────────────────────────────
    TYPE_ICONS.actions = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
    TYPE_ICONS.calc    = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="8" y1="6" x2="16" y2="6"/><line x1="8" y1="10" x2="16" y2="10"/><line x1="8" y1="14" x2="12" y2="14"/></svg>';

    function tryCalc(raw) {
      var s = raw.trim().replace(/,/g, '.').replace(/\s/g, '');
      if (!/[+\-*/]/.test(s) || !/\d/.test(s) || /[^0-9.+\-*/()\s]/.test(s)) return null;
      if (/^-?\d*\.?\d+$/.test(s)) return null; // bare number, skip
      try {
        var i = 0;
        function num() {
          var neg = s[i] === '-' ? (i++, -1) : 1;
          var start = i;
          while (i < s.length && /[\d.]/.test(s[i])) i++;
          if (i === start) throw new Error();
          return neg * parseFloat(s.slice(start, i));
        }
        function factor() {
          if (s[i] === '(') { i++; var v = addSub(); if (s[i] === ')') i++; return v; }
          if (s[i] === '-' || s[i] === '+') return num();
          return num();
        }
        function mulDiv() {
          var v = factor();
          while (i < s.length && (s[i] === '*' || s[i] === '/')) { var op = s[i++]; var r = factor(); v = op === '*' ? v * r : v / r; }
          return v;
        }
        function addSub() {
          var v = mulDiv();
          while (i < s.length && (s[i] === '+' || s[i] === '-')) { var op = s[i++]; var r = mulDiv(); v = op === '+' ? v + r : v - r; }
          return v;
        }
        var result = addSub();
        if (i < s.length) return null;
        return isFinite(result) ? result : null;
      } catch(e2) { return null; }
    }

    // ── Actions ──────────────────────────────────────────────────────────────
    var ACTIONS = [
      { id:'new-rko',     title:'Создать РКО',       subtitle:'Новый расходный ордер',     right:'finance.rko' },
      { id:'new-pko',     title:'Создать ПКО',       subtitle:'Новый приходный ордер',     right:'finance.pko' },
      { id:'new-client',  title:'Новый клиент',       subtitle:'Добавить клиента в CRM',    right:'clients.list' },
      { id:'new-task',    title:'Новая задача',        subtitle:'Создать задачу в канбан',   right:'tasks.cards' },
      { id:'book-client', title:'Записать клиента',  subtitle:'Новая запись в расписание', right:'schedule.view' },
    ];
    function searchActions(q) {
      var ql = q.toLowerCase();
      return ACTIONS.filter(function(a) {
        if (a.right && !(window.SW_PERMS && window.SW_PERMS[a.right])) return false;
        return a.title.toLowerCase().indexOf(ql) >= 0 || a.subtitle.toLowerCase().indexOf(ql) >= 0;
      }).map(function(a) {
        return { id: a.id, title: a.title, subtitle: a.subtitle, open: { kind: 'action', id: a.id } };
      });
    }

    // ── Recent items (localStorage) ──────────────────────────────────────────
    var RECENT_KEY = 'sw.search.recent';
    function loadRecent() {
      try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; }
    }
    function saveRecent(item) {
      var list = loadRecent().filter(function(x) { return !(x.id === item.id && x.kind === item.kind); });
      list.unshift({ id: item.id, kind: item.kind, title: item.title, type: item.type });
      list = list.slice(0, 8);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch {}
    }

    // ── Highlight query in text (safe) ───────────────────────────────────────
    function hlText(text, q) {
      if (!q) return escHtml(text);
      var idx = text.toLowerCase().indexOf(q.toLowerCase());
      if (idx < 0) return escHtml(text);
      return escHtml(text.slice(0, idx))
        + '<mark>' + escHtml(text.slice(idx, idx + q.length)) + '</mark>'
        + escHtml(text.slice(idx + q.length));
    }

    // ── Settings sections search (client-side) ───────────────────────────────
    var SECTIONS = window.SW_SETTINGS_SECTIONS || [];
    var SETTINGS_SYNONYMS = [
      ['профиль','appearance'],['выйти','appearance'],['inbody','service'],['пароль','staff'],
      ['логин','staff'],['easychat','scriptolog'],['скрипт','scriptolog'],['звонки','pbx'],
      ['телефония','pbx'],['тема','appearance'],['тёмная','appearance'],['темная','appearance'],
      ['fitbase','fb-users'],['смены','control-schedule'],['занятия','classes'],
      ['расписание','classes'],['филиал','branch'],['метки','client-tags'],['ярлыки','client-tags'],
      ['автоматизация','automation'],['правила','automation'],['сейф','vault'],
      ['безопасность','security'],['структура','org'],['документы','docs'],
      ['договор','docs'],['анкета','docs'],['звуки','sounds'],['сводка','summary'],
    ];
    function searchSettings(q) {
      var ql = q.toLowerCase();
      var matched = SECTIONS.filter(function(s) {
        if (s.label.toLowerCase().indexOf(ql) >= 0) return true;
        return SETTINGS_SYNONYMS.some(function(pair) { return pair[1] === s.id && pair[0].indexOf(ql) >= 0; });
      }).slice(0, 6);
      return matched.map(function(s) { return { id: s.id, title: s.label, subtitle: s.groupLabel, open: { kind: 'settings', id: s.id } }; });
    }

    // ── Preview panel ────────────────────────────────────────────────────────
    var TYPE_LABEL = { clients:'Клиент', leads:'Заявка', docs:'Документ', tasks:'Задача', staff:'Сотрудник', settings:'Настройки', kb:'База знаний', actions:'Действие', calc:'Калькулятор' };
    function updatePreview(item) {
      if (!spPreview) return;
      if (!item || window.innerWidth <= 640) { spPreview.classList.remove('has-content'); spPreview.innerHTML = ''; return; }
      var kind = item.open ? item.open.kind : '';
      var label = TYPE_LABEL[kind] || '';
      var html = '';
      if (label) html += '<div class="sp-pv-type">' + escHtml(label) + '</div>';
      html += '<div class="sp-pv-title">' + escHtml(item.title || '') + '</div>';
      if (item.subtitle) {
        // Format subtitle lines for readability
        var parts = String(item.subtitle).split(' · ');
        html += '<div class="sp-pv-sub">' + parts.map(function(p) { return escHtml(p); }).join('<br>') + '</div>';
      }
      spPreview.innerHTML = html;
      spPreview.classList.add('has-content');
    }

    // ── Render results ───────────────────────────────────────────────────────
    var currentItems = []; // flat list for keyboard nav

    function renderGroups(groups, q, partial) {
      if (!groups.length) {
        results.innerHTML = '<div id="sp-status">Ничего не найдено</div>';
        currentItems = [];
        focusedIdx = -1;
        if (spPreview) { spPreview.classList.remove('has-content'); spPreview.innerHTML = ''; }
        return;
      }
      var html = '';
      var items = [];
      for (var gi = 0; gi < groups.length; gi++) {
        var g = groups[gi];
        html += '<div class="sp-group-hd">' + escHtml(g.label) + '</div>';
        for (var ii = 0; ii < g.items.length; ii++) {
          var item = g.items[ii];
          var idx = items.length;
          items.push({ open: item.open, title: item.title, subtitle: item.subtitle, _groupIdx: gi });
          var icon = TYPE_ICONS[g.type] || TYPE_ICONS.docs;
          html += '<div class="sp-row" data-idx="' + idx + '">'
            + '<div class="sp-icon">' + icon + '</div>'
            + '<div class="sp-body">'
            + '<div class="sp-title">' + hlText(item.title, q) + '</div>'
            + (item.subtitle ? '<div class="sp-sub">' + escHtml(item.subtitle) + '</div>' : '')
            + '</div></div>';
        }
      }
      if (partial) html += '<div id="sp-partial">Показаны не все результаты (сервер не успел)</div>';
      results.innerHTML = html;
      currentItems = items;
      focusedIdx = -1;
      if (spPreview) { spPreview.classList.remove('has-content'); spPreview.innerHTML = ''; }

      // Attach click + hover handlers
      var rows = results.querySelectorAll('.sp-row');
      for (var ri = 0; ri < rows.length; ri++) {
        (function(row, i) {
          row.addEventListener('click', function() { openItem(currentItems[i]); });
          row.addEventListener('mouseenter', function() { updatePreview(currentItems[i]); });
        })(rows[ri], parseInt(rows[ri].getAttribute('data-idx'), 10));
      }
    }

    function renderRecent() {
      var recent = loadRecent();
      if (!recent.length) { results.innerHTML = '<div id="sp-status">Начните вводить запрос</div>'; currentItems = []; return; }
      var groups = [{ type: 'clients', label: 'Недавние', items: recent.map(function(r) { return { id: r.id, title: r.title, open: { kind: r.kind, id: r.id } }; }) }];
      renderGroups(groups, '', false);
    }

    function renderSearching() {
      results.innerHTML = '<div id="sp-status">Ищу…</div>';
    }

    // ── Open result ──────────────────────────────────────────────────────────
    function openItem(item) {
      if (!item) return;
      var kind = item.open.kind, id = item.open.id;
      if (kind !== 'action' && kind !== 'calc') {
        saveRecent({ id: id, kind: kind, title: item.title, type: kind });
      }
      closeSearch();
      if (kind === 'client')       { showTab('clients'); setTimeout(function() { postToFrame('clients', { type: 'open-client', id: id }); }, 150); }
      else if (kind === 'lead')    { showTab('funnel');  setTimeout(function() { postToFrame('funnel',  { type: 'open-lead', id: id }); }, 150); }
      else if (kind === 'task')    { showTab('tasks');   setTimeout(function() { postToFrame('tasks',   { type: 'open-card', id: id }); }, 150); }
      else if (kind === 'staff')   { window.swNavigate && window.swNavigate('/kviz/settings/staff/' + id); }
      else if (kind === 'settings'){ showTab('settings'); _activeSettingsSection = id; sendOrQueueNav('settings', { type: 'sw-nav', section: id }); }
      else if (kind === 'kb')      { openKb && openKb(id); }
      else if (kind === 'sale')    { openEntity('sale', id); }
      else if (kind === 'finance_doc') { showTab('cashier'); setTimeout(function() { postToFrame('cashier', { type: 'win:finance_doc', id: id }); }, 150); }
      else if (kind === 'sklad_doc')   { showTab('sklad');   setTimeout(function() { postToFrame('sklad',   { type: 'win:sklad_doc', id: id }); }, 150); }
      else if (kind === 'refund')      { showTab('bp');       setTimeout(function() { postToFrame('bp',      { type: 'win:refund', id: id }); }, 150); }
      else if (kind === 'action') {
        if (id === 'new-rko')     { showTab('cashier');  setTimeout(function() { postToFrame('cashier',  { type: 'win:new-rko' }); }, 150); }
        else if (id === 'new-pko')     { showTab('cashier');  setTimeout(function() { postToFrame('cashier',  { type: 'win:new-pko' }); }, 150); }
        else if (id === 'new-client')  { showTab('clients');  setTimeout(function() { postToFrame('clients',  { type: 'new-client' }); }, 150); }
        else if (id === 'new-task')    { showTab('tasks');    setTimeout(function() { postToFrame('tasks',    { type: 'new-card' }); }, 150); }
        else if (id === 'book-client') { showTab('schedule'); setTimeout(function() { postToFrame('schedule', { type: 'new-booking' }); }, 150); }
      }
      // calc: nothing to open, result was shown
    }

    function postToFrame(tabName, msg) {
      var pane = $(tabName + '-pane');
      if (!pane) return;
      var fr = pane.querySelector('iframe');
      if (fr && fr.contentWindow) fr.contentWindow.postMessage(msg, origin);
    }

    function sendOrQueueNav(tabName, msg) {
      var pane = $(tabName + '-pane');
      if (!pane) return;
      var fr = pane.querySelector('iframe');
      if (fr && fr.dataset.swReady === '1' && fr.contentWindow) {
        try { fr.contentWindow.postMessage(msg, origin); } catch(e2) {}
      } else {
        _swNavQueue[tabName] = msg;
      }
    }

    // ── Keyboard navigation ──────────────────────────────────────────────────
    function moveFocus(dir) {
      var rows = results.querySelectorAll('.sp-row');
      if (!rows.length) return;
      if (focusedIdx >= 0) rows[focusedIdx]?.classList.remove('focused');
      focusedIdx = Math.max(0, Math.min(rows.length - 1, (focusedIdx < 0 ? (dir > 0 ? -1 : rows.length) : focusedIdx) + dir));
      rows[focusedIdx].classList.add('focused');
      rows[focusedIdx].scrollIntoView({ block: 'nearest' });
      updatePreview(currentItems[focusedIdx]);
    }

    function moveToGroup(dir) {
      if (!currentItems.length) return;
      var maxG = 0;
      currentItems.forEach(function(x) { if ((x._groupIdx || 0) > maxG) maxG = x._groupIdx || 0; });
      if (maxG === 0) { moveFocus(dir); return; }
      var curG = focusedIdx >= 0 && currentItems[focusedIdx] ? (currentItems[focusedIdx]._groupIdx || 0) : -1;
      var nextG = dir > 0 ? (curG < maxG ? curG + 1 : 0) : (curG > 0 ? curG - 1 : maxG);
      for (var ii = 0; ii < currentItems.length; ii++) {
        if ((currentItems[ii]._groupIdx || 0) === nextG) {
          var rows = results.querySelectorAll('.sp-row');
          if (focusedIdx >= 0) rows[focusedIdx]?.classList.remove('focused');
          focusedIdx = ii;
          if (rows[ii]) { rows[ii].classList.add('focused'); rows[ii].scrollIntoView({ block: 'start' }); }
          updatePreview(currentItems[ii]);
          return;
        }
      }
    }

    // ── Fetch and show ───────────────────────────────────────────────────────
    function doSearch(q) {
      if (currentAbort) { try { currentAbort.abort(); } catch {} }
      if (!q || q.length < 2) { renderRecent(); return; }

      // Calculator: show result immediately, skip server
      var calcResult = tryCalc(q);
      if (calcResult !== null) {
        var formatted = Number(calcResult.toFixed(10)).toString().replace(/\.?0+$/, '').replace('.', ',');
        formatted = Number(formatted.replace(',', '.')).toLocaleString('ru', { maximumFractionDigits: 6 });
        renderGroups([{ type: 'calc', label: 'Результат', items: [{ id: 'calc', title: formatted, subtitle: q.replace(/,/g, '.') + ' =', open: { kind: 'calc', id: formatted } }] }], q, false);
        return;
      }

      renderSearching();
      currentAbort = new AbortController();

      // Client-side: settings + actions (no server needed)
      var settingsItems = (activeType === '' || activeType === 'settings') ? searchSettings(q) : [];
      var actionItems   = (activeType === '' || activeType === 'actions')  ? searchActions(q)  : [];

      // Apply transliteration: pure Latin → Cyrillic
      var searchQ = q;
      var translit = tryTranslit(q);
      if (translit) searchQ = translit;

      var url = '/kviz/api/search?q=' + encodeURIComponent(searchQ) + (activeType && activeType !== 'settings' && activeType !== 'actions' ? '&types=' + activeType : '');
      var abortRef = currentAbort;
      fetch(url, { credentials: 'include', signal: currentAbort.signal })
        .then(function(r) { return r.ok ? r.json() : { groups: [], partial: false }; })
        .then(function(d) {
          if (abortRef.signal.aborted) return;
          var groups = d.groups || [];
          if (actionItems.length && (activeType === '' || activeType === 'actions')) {
            groups = [{ type: 'actions', label: 'Действия', items: actionItems }].concat(groups);
          }
          if (settingsItems.length && (activeType === '' || activeType === 'settings')) {
            groups = groups.concat([{ type: 'settings', label: 'Настройки', items: settingsItems }]);
          }
          renderGroups(groups, translit ? translit : q, d.partial);
        })
        .catch(function(e) { if (e && e.name === 'AbortError') return; results.innerHTML = '<div id="sp-status">Ошибка поиска</div>'; });
    }

    // ── Open / close ─────────────────────────────────────────────────────────
    function openSearch(prefill) {
      backdrop.classList.add('open'); box.classList.add('open');
      if (prefill) { input.value = prefill; }
      input.focus();
      input.select();
      if (input.value.trim().length >= 2) doSearch(input.value.trim());
      else renderRecent();
    }

    function closeSearch() {
      backdrop.classList.remove('open'); box.classList.remove('open');
      if (currentAbort) { try { currentAbort.abort(); } catch {} currentAbort = null; }
      if (spPreview) { spPreview.classList.remove('has-content'); spPreview.innerHTML = ''; }
    }

    // ── Event handlers ───────────────────────────────────────────────────────
    input.addEventListener('input', function() {
      var q = input.value.trim();
      if (srchField) srchField.value = q;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(function() { doSearch(q); }, 250);
    });

    input.addEventListener('keydown', function(e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); moveFocus(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); moveFocus(-1); }
      else if (e.key === 'Tab') {
        e.preventDefault();
        moveToGroup(e.shiftKey ? -1 : 1);
      }
      else if (e.key === 'Enter') {
        e.preventDefault();
        var target = focusedIdx >= 0 ? currentItems[focusedIdx] : currentItems[0];
        if (target) openItem(target);
      }
      else if (e.key === 'Escape') closeSearch();
    });

    if (closeBtn) closeBtn.addEventListener('click', closeSearch);
    backdrop.addEventListener('click', closeSearch);

    // Chips filter
    var chips = document.querySelectorAll('.sp-chip');
    for (var ci = 0; ci < chips.length; ci++) {
      (function(chip) {
        chip.addEventListener('click', function() {
          chips.forEach(function(c) { c.classList.remove('active'); });
          chip.classList.add('active');
          activeType = chip.getAttribute('data-type') || '';
          var q = input.value.trim();
          if (q.length >= 2) doSearch(q);
        });
      })(chips[ci]);
    }

    // Header field opens palette
    if (srchField) {
      srchField.addEventListener('focus', function() { openSearch(srchField.value); });
      srchField.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') { openSearch(srchField.value); }
      });
    }
    if (srchMob) srchMob.addEventListener('click', function() { openSearch(''); });

    // Ctrl+K / ⌘K — open from shell
    document.addEventListener('keydown', function(e) {
      var isK = e.key === 'k' || e.key === 'к'; // latin + cyrillic
      var mod = IS_MAC ? e.metaKey : e.ctrlKey;
      if (mod && isK && !e.shiftKey) {
        e.preventDefault();
        if (box.classList.contains('open')) closeSearch();
        else openSearch('');
      }
    });

    // sw-search-open from iframes
    window.addEventListener('message', function(e) {
      if (e.data && e.data.type === 'sw-search-open') openSearch('');
    });

    // Also listen from iframes for Ctrl+K
    window.addEventListener('message', function(e) {
      if (e.data && e.data.type === 'sw-ctrlk') {
        if (box.classList.contains('open')) closeSearch();
        else openSearch('');
      }
    });
  }());

  // ── Navigation mode system (panel / groups / tabs) ────────────────────────────
  (function () {
    var NAV = window.SW_NAV_PREFS || {};
    var mode = NAV.nav_mode || 'panel';
    var mini = !!NAV.nav_mini;
    var sideBtn = !!NAV.side_buttons;

    // Sections: id, label, tabs (in display order)
    // Settings is bottom-pinned
    var SECTS = [
      { id:'feed',     label:'Лента',      tabs:['feed'] },
      { id:'schedule', label:'Расписание', tabs:['schedule'] },
      { id:'crm',      label:'CRM',        tabs:['funnel','clients','chats'] },
      { id:'kassa',    label:'Касса',       tabs:['cashier'] },
      { id:'ops',      label:'Операции',   tabs:['measure','sklad','service'] },
      { id:'work',     label:'Работа',     tabs:['tasks','bp','manager','agent'] },
      { id:'reports',  label:'Отчёты',     tabs:['reports'] },
    ];
    var SECTS_BOTTOM = [
      { id:'settings', label:'Настройки',  tabs:['settings'] },
    ];
    var TAB_LABEL_NAV = {
      feed:'Лента', schedule:'Расписание', funnel:'Воронка', clients:'Клиенты', chats:'Чаты',
      cashier:'Касса', measure:'Замеры', sklad:'Склад', service:'Сервис',
      tasks:'Задачи', bp:'Бизнес-процессы', manager:'Менеджер', agent:'Агент',
      reports:'Отчёты', settings:'Настройки', kviz:'Квалификация',
    };
    var TAB_TO_SECT = {};
    SECTS.concat(SECTS_BOTTOM).forEach(function(s) {
      s.tabs.forEach(function(t) { TAB_TO_SECT[t] = s.id; });
    });

    var sectionLastTab = {};
    var openSects = {}; // groups mode: sectionId → expanded
    var openTabs  = {}; // groups mode: tabName → 3rd-level expanded (bp/sklad/measure)

    try {
      var savedOpen = JSON.parse(localStorage.getItem('sw-nav-open') || '[]');
      savedOpen.forEach(function(id) { openSects[id] = true; });
    } catch(e) {}

    function saveOpenSects() {
      var open = Object.keys(openSects).filter(function(k) { return openSects[k]; });
      try { localStorage.setItem('sw-nav-open', JSON.stringify(open)); } catch(e2) {}
      fetch('/kviz/api/me/ui-prefs', {
        method:'PUT', credentials:'include',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ nav_open: open }),
      }).catch(function() {});
    }

    function getAvailTabs(sect) {
      return sect.tabs.filter(function(t) {
        var btn = document.getElementById('tab-btn-' + t);
        return btn && btn.style.display !== 'none';
      });
    }

    function getTabSvg(tabName) {
      var btn = document.getElementById('tab-btn-' + tabName);
      if (!btn) return '';
      var svg = btn.querySelector('svg');
      return svg ? svg.cloneNode(true).outerHTML : '';
    }

    function getSectionBadgeCount(sect) {
      var n = 0;
      sect.tabs.forEach(function(t) {
        var b = document.getElementById('badge-tab-' + t);
        if (b && b.style.display !== 'none') n += parseInt(b.textContent || '0', 10) || 0;
      });
      return n;
    }

    function activeSectId() {
      return currentTab ? (TAB_TO_SECT[currentTab] || null) : null;
    }

    // ── Apply body classes ───────────────────────────────────────────────────
    function applyMode() {
      var body = document.body;
      body.classList.remove('nav-tabs','nav-panel','nav-groups');
      body.classList.add('nav-' + mode);
      if (mini) body.classList.add('lp-mini'); else body.classList.remove('lp-mini');
      if (sideBtn && window.innerWidth > 1024) body.classList.add('sw-side-buttons');
      else body.classList.remove('sw-side-buttons');
      window._swCurrentNavMode = mode;
    }

    // ── Render left panel ────────────────────────────────────────────────────
    function renderLP() {
      var container = document.getElementById('lp-items');
      if (!container) return;
      container.innerHTML = '';
      var asSectId = activeSectId();

      function makeItem(sect, avail, bottom) {
        var isActive = sect.id === asSectId;
        var badge = getSectionBadgeCount(sect);
        var btn = document.createElement('button');
        btn.className = 'lp-item' + (isActive ? ' active' : '');
        btn.setAttribute('data-lp-sect', sect.id);
        var iconSvg = getTabSvg(avail[0]) || '';
        var badgeHtml = badge > 0 ? '<span class="lp-badge" style="display:inline-flex">' + badge + '</span>' : '<span class="lp-badge"></span>';
        var expandHtml = (mode === 'groups' && avail.length > 1) ? '<span class="lp-expand">' + (openSects[sect.id] ? '▴' : '▾') + '</span>' : '';
        btn.innerHTML = iconSvg + '<span class="lp-item-label">' + sect.label + '</span>' + badgeHtml + expandHtml;
        if (window.ui && window.ui.tip) window.ui.tip(btn, sect.label);

        btn.addEventListener('click', function() {
          if (mode === 'groups' && avail.length > 1) {
            openSects[sect.id] = !openSects[sect.id];
            saveOpenSects();
            renderLP();
            return;
          }
          var target = (sectionLastTab[sect.id] && avail.indexOf(sectionLastTab[sect.id]) >= 0)
            ? sectionLastTab[sect.id] : avail[0];
          showTab(target);
          closeMobileDrawerIfOpen();
        });

        // Mini hover popover
        if (avail.length > 1) {
          btn.addEventListener('mouseenter', function(e) { showHoverPop(sect, avail, btn); });
          btn.addEventListener('mouseleave', function() { scheduleHidePop(); });
        }
        return btn;
      }

      function getTabSubItems(tabName) {
        // Returns visible sub-items for tabs that have 3rd-level nav (bp/sklad/measure)
        var its = window.SW_TAB_ITEMS && window.SW_TAB_ITEMS[tabName];
        if (!its) return [];
        var perms = window.SW_PERMS || {};
        return its.filter(function(it) { return !it.perm || !!perms[it.perm]; });
      }

      function appendSubList(container2, avail) {
        var subList = document.createElement('div');
        subList.className = 'lp-sublist';
        avail.forEach(function(tabName) {
          var tabItems = getTabSubItems(tabName);
          var hasItems = tabItems.length > 0;
          var sub = document.createElement('button');
          sub.className = 'lp-sub' + (currentTab === tabName ? ' active' : '');
          sub.setAttribute('data-lp-tab', tabName);
          if (hasItems) {
            var labelEl = document.createElement('span');
            labelEl.textContent = TAB_LABEL_NAV[tabName] || tabName;
            labelEl.style.flex = '1';
            var arrowEl = document.createElement('span');
            arrowEl.className = 'lp-expand';
            arrowEl.textContent = openTabs[tabName] ? '▴' : '▾';
            sub.appendChild(labelEl);
            sub.appendChild(arrowEl);
            if (window.ui && window.ui.tip) window.ui.tip(arrowEl, 'Показать / скрыть пункты');
            arrowEl.addEventListener('click', function(ev) {
              ev.stopPropagation();
              openTabs[tabName] = !openTabs[tabName];
              renderLP();
            });
            sub.addEventListener('click', function(ev) {
              if (ev.target === arrowEl) return;
              showTab(tabName); closeMobileDrawerIfOpen();
            });
          } else {
            sub.textContent = TAB_LABEL_NAV[tabName] || tabName;
            sub.addEventListener('click', function() { showTab(tabName); closeMobileDrawerIfOpen(); });
          }
          subList.appendChild(sub);
          if (hasItems && openTabs[tabName]) {
            tabItems.forEach(function(item) {
              var sub2 = document.createElement('button');
              sub2.className = 'lp-sub2';
              sub2.textContent = item.label;
              sub2.addEventListener('click', function() {
                showTab(tabName);
                sendOrQueueNav(tabName, { type: 'sw-navigate', path: item.path });
                closeMobileDrawerIfOpen();
              });
              subList.appendChild(sub2);
            });
          }
        });
        container2.appendChild(subList);
      }

      SECTS.forEach(function(sect) {
        var avail = getAvailTabs(sect);
        if (!avail.length) return;
        var btn = makeItem(sect, avail, false);
        container.appendChild(btn);
        if (mode === 'groups' && openSects[sect.id]) appendSubList(container, avail);
      });

      var spacer = document.createElement('div');
      spacer.className = 'lp-spacer';
      container.appendChild(spacer);

      SECTS_BOTTOM.forEach(function(sect) {
        var avail = getAvailTabs(sect);
        if (!avail.length) return;
        var btn = makeItem(sect, avail, true);
        container.appendChild(btn);
        if (mode === 'groups' && openSects[sect.id]) appendSubList(container, avail);
      });
    }

    function closeMobileDrawerIfOpen() {
      var dr = document.getElementById('drawer');
      if (dr) dr.classList.remove('open');
      var bd = document.getElementById('drawer-backdrop');
      if (bd) bd.classList.remove('open');
    }

    // ── Mini hover popover ───────────────────────────────────────────────────
    var popEl = document.getElementById('lp-hover-pop');
    var popHideTimer = null;

    function showHoverPop(sect, avail, refBtn) {
      if (!mini || !popEl) return;
      clearTimeout(popHideTimer);
      var rect = refBtn.getBoundingClientRect();
      popEl.style.top = rect.top + 'px';
      popEl.innerHTML = '<div style="font-size:11px;font-weight:700;color:var(--text-3);padding:4px 12px 2px;text-transform:uppercase;letter-spacing:.05em">' + sect.label + '</div>';
      avail.forEach(function(tabName) {
        var item = document.createElement('button');
        item.className = 'lp-hover-item' + (currentTab === tabName ? ' active' : '');
        item.textContent = TAB_LABEL_NAV[tabName] || tabName;
        item.addEventListener('click', function() { showTab(tabName); hidePop(); });
        popEl.appendChild(item);
      });
      popEl.classList.add('open');
      popEl.addEventListener('mouseenter', function() { clearTimeout(popHideTimer); });
      popEl.addEventListener('mouseleave', function() { scheduleHidePop(); });
    }

    function scheduleHidePop() {
      popHideTimer = setTimeout(hidePop, 300);
    }

    function hidePop() {
      clearTimeout(popHideTimer);
      if (popEl) popEl.classList.remove('open');
    }

    // ── Render section bar (panel mode pages) ────────────────────────────────
    var sbMenuBox = document.getElementById('sb-menu-box');
    var sbMenuTimeout = null;
    var sbMenuOpen = false;
    var sbMenuForTab = null;
    var _activeSettingsSection = null;

    // Tabs with sub-page dropdowns
    var DROPDOWN_TABS = { bp:true, sklad:true, measure:true, reports:true, settings:true };

    function renderSectionBar() {
      var bar = document.getElementById('section-bar');
      if (!bar) return;
      bar.innerHTML = '';
      if (mode !== 'panel' && mode !== 'groups') return;
      if (mode === 'groups') {
        // Show current section name in top-bar
        var gSectId = activeSectId();
        if (gSectId) {
          var gAllS = SECTS.concat(SECTS_BOTTOM);
          for (var gsi = 0; gsi < gAllS.length; gsi++) {
            if (gAllS[gsi].id === gSectId) {
              var nm2 = document.createElement('span');
              nm2.className = 'sb-section-name';
              nm2.textContent = gAllS[gsi].label;
              bar.appendChild(nm2);
              break;
            }
          }
        }
        return;
      }
      var asSectId = activeSectId();
      if (!asSectId) return;
      var allSects = SECTS.concat(SECTS_BOTTOM);
      var sect = null;
      for (var si = 0; si < allSects.length; si++) {
        if (allSects[si].id === asSectId) { sect = allSects[si]; break; }
      }
      if (!sect) return;
      var avail = getAvailTabs(sect);
      avail.forEach(function(tabName) {
        var chip = document.createElement('button');
        var isActive = currentTab === tabName;
        chip.className = 'sb-chip' + (isActive ? ' active' : '');
        chip.setAttribute('data-sb-tab', tabName);
        var iconSvg = getTabSvg(tabName);
        var label = TAB_LABEL_NAV[tabName] || tabName;
        var badge = document.getElementById('badge-tab-' + tabName);
        var badgeN = badge && badge.style.display !== 'none' ? (parseInt(badge.textContent || '0',10)||0) : 0;
        var arrHtml = DROPDOWN_TABS[tabName] ? '<span class="sb-arr">▾</span>' : '';
        chip.innerHTML = iconSvg + '<span>' + label + '</span>' +
          (badgeN > 0 ? '<span class="tbadge" style="display:inline-flex;margin-left:3px">' + badgeN + '</span>' : '') + arrHtml;

        chip.addEventListener('click', function() {
          if (DROPDOWN_TABS[tabName]) { openSbMenu(chip, tabName); return; }
          showTab(tabName);
        });
        chip.addEventListener('mouseenter', function() {
          if (!DROPDOWN_TABS[tabName]) return;
          clearTimeout(sbMenuTimeout);
          sbMenuTimeout = setTimeout(function() { openSbMenu(chip, tabName); }, 140);
        });
        chip.addEventListener('mouseleave', function() { clearTimeout(sbMenuTimeout); });
        bar.appendChild(chip);
      });
    }

    function openSbMenu(chip, tabName) {
      if (!sbMenuBox) return;
      // If same menu already open, close it
      if (sbMenuOpen && sbMenuForTab === tabName) { closeSbMenu(); return; }
      var items = getSbMenuItems(tabName);
      if (!items || !items.length) { showTab(tabName); return; }
      sbMenuOpen = true;
      sbMenuForTab = tabName;
      sbMenuBox.innerHTML = '';
      items.forEach(function(group) {
        if (group.label) {
          var hd = document.createElement('div');
          hd.className = 'sb-menu-hd';
          hd.textContent = group.label;
          sbMenuBox.appendChild(hd);
        }
        (group.items || [group]).forEach(function(item) {
          if (item.label === undefined) return; // skip group wrappers
          var mi = document.createElement('button');
          var isActive = (item.path && location.hash === '#' + tabName && item.path.indexOf(location.hash) >= 0) ||
            (item.section && item.section === _activeSettingsSection);
          mi.className = 'sb-menu-item' + (isActive ? ' active' : '');
          mi.textContent = item.label;
          mi.addEventListener('click', function() {
            closeSbMenu();
            if (item.path) {
              showTab(tabName);
              var fr = document.getElementById(tabName + '-iframe');
              if (fr && fr.contentWindow) {
                try { fr.contentWindow.postMessage({ type: 'sw-navigate', path: item.path }, origin); } catch(e2) {}
              }
            } else if (item.section) {
              showTab(tabName);
              _activeSettingsSection = item.section;
              sendOrQueueNav(tabName, { type: 'sw-nav', section: item.section });
            } else {
              showTab(tabName);
            }
          });
          sbMenuBox.appendChild(mi);
        });
      });
      var rect = chip.getBoundingClientRect();
      sbMenuBox.style.left = rect.left + 'px';
      sbMenuBox.style.top = (rect.bottom + 4) + 'px';
      // Flip left if near right edge
      sbMenuBox.style.visibility = 'hidden';
      sbMenuBox.classList.add('open');
      requestAnimationFrame(function() {
        var mw = sbMenuBox.offsetWidth;
        if (rect.left + mw > window.innerWidth - 8) {
          sbMenuBox.style.left = Math.max(4, window.innerWidth - mw - 8) + 'px';
        }
        sbMenuBox.style.visibility = '';
      });
    }

    function closeSbMenu() {
      sbMenuOpen = false;
      sbMenuForTab = null;
      if (sbMenuBox) sbMenuBox.classList.remove('open');
    }

    function getSbMenuItems(tabName) {
      if (tabName === 'bp' || tabName === 'sklad' || tabName === 'measure') {
        var its = window.SW_TAB_ITEMS && window.SW_TAB_ITEMS[tabName];
        if (!its) return null;
        var perms = window.SW_PERMS || {};
        var vis = its.filter(function(it) { return !it.perm || !!perms[it.perm]; });
        return vis.length ? [{ items: vis }] : null;
      }
      if (tabName === 'reports') {
        return [
          { label: '', items: [
            { label: 'Все отчёты', path: '/kviz/reports' },
          ]},
        ];
      }
      if (tabName === 'settings') {
        // Build groups from SW_SETTINGS_SECTIONS
        var secs = window.SW_SETTINGS_SECTIONS || [];
        if (!secs.length) return null;
        var groups = {};
        var order = [];
        secs.forEach(function(s) {
          if (!groups[s.group]) { groups[s.group] = { label: s.groupLabel, items: [] }; order.push(s.group); }
          groups[s.group].items.push({ label: s.label, path: null, section: s.id });
        });
        return order.map(function(gid) { return groups[gid]; });
      }
      return null;
    }

    // Close menu on outside click / Esc
    document.addEventListener('click', function(e) {
      if (sbMenuOpen && sbMenuBox && !sbMenuBox.contains(e.target)) closeSbMenu();
      hidePop();
    });
    document.addEventListener('keydown', function(e) { if (e.key === 'Escape') { closeSbMenu(); hidePop(); } });
    // Also close sb-menu on mouseleave (delayed)
    if (sbMenuBox) {
      sbMenuBox.addEventListener('mouseleave', function() {
        sbMenuTimeout = setTimeout(closeSbMenu, 300);
      });
      sbMenuBox.addEventListener('mouseenter', function() { clearTimeout(sbMenuTimeout); });
      sbMenuBox.addEventListener('click', function(e) { e.stopPropagation(); });
    }

    // Settings menu items click handler (navigate inside settings iframe)
    window.addEventListener('message', function(e) {
      // iframe sends scroll direction for top-bar scroll-hide
      if (e.origin !== origin) return;
      var d = e.data;
      if (!d || !d.type) return;
      if (d.type === 'scroll-dir') {
        var topBar = document.getElementById('top-bar');
        if (!topBar) return;
        // Don't hide on feed/schedule tabs
        if (currentTab === 'feed' || currentTab === 'schedule') return;
        if (d.dir === 'down') topBar.classList.add('bar-hidden');
        else topBar.classList.remove('bar-hidden');
      }
      // Nav mode change from settings page
      if (d.type === 'sw-nav-mode') {
        if (d.nav_mode) { mode = d.nav_mode; applyMode(); renderLP(); renderSectionBar(); }
        if (d.nav_mini !== undefined) { mini = !!d.nav_mini; applyMode(); renderLP(); }
        if (d.side_buttons !== undefined) { sideBtn = !!d.side_buttons; applyMode(); }
      }
      // iframe menu click closes sb-menu
      if (d.type === 'sb-menu-close') closeSbMenu();
    });

    // ── Left panel toggle (mini ↔ full) ─────────────────────────────────────
    var lpToggle = document.getElementById('lp-toggle');
    if (lpToggle) {
      if (window.ui && window.ui.tip) window.ui.tip(lpToggle, 'Свернуть / развернуть панель');
      lpToggle.addEventListener('click', function() {
        mini = !mini;
        applyMode();
        renderLP();
        // Save
        fetch('/kviz/api/me/ui-prefs', {
          method:'PUT', credentials:'include',
          headers:{'Content-Type':'application/json'},
          body: JSON.stringify({ nav_mini: mini }),
        }).catch(function() {});
      });
    }

    // ── Update active highlights when tab changes ─────────────────────────────
    var _navPrevTab = null;
    var _navPrevSect = null;
    setInterval(function() {
      if (currentTab === _navPrevTab) return;
      _navPrevTab = currentTab;
      if (!currentTab) return;

      var sectId = TAB_TO_SECT[currentTab] || null;
      if (sectId) sectionLastTab[sectId] = currentTab;

      // LP items
      var items = document.querySelectorAll('[data-lp-sect]');
      for (var i = 0; i < items.length; i++) {
        items[i].classList.toggle('active', items[i].getAttribute('data-lp-sect') === sectId);
      }
      var subs = document.querySelectorAll('[data-lp-tab]');
      for (var j = 0; j < subs.length; j++) {
        subs[j].classList.toggle('active', subs[j].getAttribute('data-lp-tab') === currentTab);
      }

      // Section bar: re-render when section changes
      if (sectId !== _navPrevSect) {
        _navPrevSect = sectId;
        if (mode === 'panel' || mode === 'groups') renderSectionBar();
      } else {
        // Update chip active state
        var chips = document.querySelectorAll('[data-sb-tab]');
        for (var k = 0; k < chips.length; k++) {
          chips[k].classList.toggle('active', chips[k].getAttribute('data-sb-tab') === currentTab);
        }
      }

      // Always remove bar-hidden on tab switch
      var topBar = document.getElementById('top-bar');
      if (topBar) topBar.classList.remove('bar-hidden');
    }, 150);

    // ── Badge refresh for LP ─────────────────────────────────────────────────
    setInterval(function() {
      var items = document.querySelectorAll('[data-lp-sect]');
      for (var i = 0; i < items.length; i++) {
        var sId = items[i].getAttribute('data-lp-sect');
        var allS = SECTS.concat(SECTS_BOTTOM);
        var found = null;
        for (var si = 0; si < allS.length; si++) { if (allS[si].id === sId) { found = allS[si]; break; } }
        if (!found) continue;
        var n = getSectionBadgeCount(found);
        var badge = items[i].querySelector('.lp-badge');
        if (badge) {
          if (n > 0) { badge.textContent = n; badge.style.display = 'inline-flex'; }
          else { badge.style.display = 'none'; }
        }
      }
    }, 2000);

    // ── Resize: update side buttons ──────────────────────────────────────────
    window.addEventListener('resize', function() {
      if (sideBtn && window.innerWidth > 1024) document.body.classList.add('sw-side-buttons');
      else document.body.classList.remove('sw-side-buttons');
    });

    // ── Init ─────────────────────────────────────────────────────────────────
    applyMode();
    renderLP();
    // renderSectionBar() will be triggered by the setInterval above on first tab show
  }());

  // ── Client-side error reporting ───────────────────────────────────────────
  (function () {
    var _errPerMin = 0; var _errMinTs = Date.now();
    var _sentFps = {};
    function sanitize(s) {
      if (typeof s !== 'string') return '';
      return s.replace(/[?&][^=&\s]*=([^&\s]+)/g, function (m, v) { return m.replace(v, '***'); })
              .replace(/\b7\d{10}\b/g, '***phone***')
              .replace(/[\w.+-]+@[\w-]+\.\w+/g, '***email***')
              .slice(0, 2000);
    }
    function sendErr(message, stack) {
      var now = Date.now();
      if (now - _errMinTs > 60000) { _errPerMin = 0; _errMinTs = now; }
      if (_errPerMin >= 10) return;
      var fp = (message || '').slice(0, 100) + '|' + (stack || '').slice(0, 60);
      if (_sentFps[fp] && now - _sentFps[fp] < 60000) return;
      _sentFps[fp] = now;
      _errPerMin++;
      var body = JSON.stringify({ fingerprint: fp, message: sanitize(message), stack: sanitize(stack), page: sanitize(location.pathname), user_agent: navigator.userAgent.slice(0, 300) });
      fetch('/kviz/api/monitor/client-error', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: body }).catch(function () {});
    }
    window.addEventListener('error', function (e) { sendErr(e.message || 'Unknown error', e.error && e.error.stack ? e.error.stack : (e.filename + ':' + e.lineno)); });
    window.addEventListener('unhandledrejection', function (e) { var r = e.reason; var msg = r instanceof Error ? r.message : String(r || 'Unhandled rejection'); var stk = r instanceof Error && r.stack ? r.stack : ''; sendErr(msg, stk); });
  }());

})();
