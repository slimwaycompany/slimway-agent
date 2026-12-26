import fs   from 'fs';
import path  from 'path';
import crypto from 'crypto';
import express, { Application } from 'express';
import { supabase } from '../db/supabase';
import { makeToken, getSession, getSessionWithPerms, can, canDo, COOKIE_NAME, COOKIE_MAX_S, checkLoginRate, writeLoginLog } from './auth';
import { PERM_CATALOG, ACCESS_CATALOG } from '../core/permissions';
import { KVIZ_TAB_VISIBLE } from '../core/featureFlags';
import { getActiveBranchId, getAllowedBranches } from '../core/branch';
import { encryptTotp, decryptTotp } from './vault';
import { isStaging } from '../core/appEnv';
import { getShellPhotoUrl } from './profile';
import { emitLive } from '../core/liveBus';
import { writeAuditLog } from '../core/audit';
import { env } from '../config';
import {
  checkSql224A, createEmailVerifyCode, verifyEmailCode,
  createResetToken, checkResetToken, redeemResetToken,
  markCodeSent, maskEmail, checkIpRL, checkStaffRL,
} from '../core/authCodes';
import { sendAuthMail } from '../core/mail';

const SHELL_APP_JS = fs.readFileSync(
  path.join(__dirname, '../../public/shell-app.js'),
  'utf8',
);

let _buildNum = '0';
try { _buildNum = String(JSON.parse(fs.readFileSync(path.join(__dirname, '../build-info.json'), 'utf8')).commit ?? 0); } catch {}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── Login page HTML ──────────────────────────────────────────────────────────

const LOGIN_HTML = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<title>SlimWay — Вход</title>
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/ui/tokens.css">
<style>
*{box-sizing:border-box;margin:0;padding:0;scrollbar-width:none;-ms-overflow-style:none}
*::-webkit-scrollbar{display:none}
html{height:100%}
body{height:100%;display:flex;align-items:center;justify-content:center;padding:16px;
  font-family:'Manrope',system-ui,sans-serif;background:var(--app-bg)}
.card{position:relative;z-index:1;width:min(320px,100%);padding:40px 36px;
  background:var(--card-glass);backdrop-filter:blur(8px) saturate(140%);
  -webkit-backdrop-filter:blur(8px) saturate(140%);
  border:1px solid var(--card-edge);border-radius:22px;
  box-shadow:0 4px 32px rgba(2,49,100,0.12);text-align:center}
.logo{width:48px;height:48px;margin:0 auto 14px;border-radius:14px;
  background:linear-gradient(135deg,var(--brand),var(--accent));
  display:flex;align-items:center;justify-content:center;
  color:var(--on-primary);font-weight:700;font-size:18px}
h1{font-size:22px;font-weight:700;margin-bottom:5px;color:var(--text)}
.sub{font-size:13px;color:var(--text-2);margin-bottom:28px}
input[type=text],input[type=password]{width:100%;padding:12px 14px;margin-bottom:14px;
  border:1.5px solid var(--border);border-radius:10px;
  background:var(--input-bg);font-size:16px;font-family:inherit;
  outline:none;color:var(--text);transition:border-color .15s}
input:focus{border-color:var(--primary)}
.btn{width:100%;padding:12px;border:none;border-radius:10px;
  background:var(--primary);
  color:var(--on-primary);font-size:15px;font-weight:600;font-family:inherit;
  cursor:pointer;transition:opacity .15s,transform .1s}
.btn:hover{opacity:.9}
.btn:active{transform:scale(.98)}
.btn:disabled{opacity:.6;cursor:not-allowed}
.err{margin-top:12px;font-size:13px;color:var(--red);min-height:20px}
</style>
</head>
<body>
<div class="card">
  <div class="logo">SW</div>
  <h1>SlimWay</h1>
  <p class="sub">Помощник администратора</p>
  <div id="login-step">
    <input type="text" id="login" placeholder="Логин" autocomplete="username" autocapitalize="none" spellcheck="false">
    <input type="password" id="pw" placeholder="Пароль" autocomplete="current-password">
  </div>
  <div id="totp-step" style="display:none">
    <p style="font-size:14px;color:var(--text-2);margin-bottom:16px;text-align:center">Введите код из Google Authenticator</p>
    <input type="text" id="totp-code" placeholder="000000" autocomplete="one-time-code" inputmode="numeric" maxlength="6" style="letter-spacing:4px;text-align:center">
  </div>
  <button class="btn" id="btn">Войти</button>
  <div class="err" id="err"></div>
  <div id="login-step-extra" style="margin-top:10px;text-align:center">
    <a href="/reset" style="font-size:12px;color:var(--text-2);text-decoration:none">Забыли пароль?</a>
  </div>
</div>
<script>
var login=document.getElementById('login'),pw=document.getElementById('pw'),btn=document.getElementById('btn'),err=document.getElementById('err');
var totpStep=document.getElementById('totp-step'),loginStep=document.getElementById('login-step'),totpCode=document.getElementById('totp-code');
var totpToken='';
function redirect(){var rt=new URLSearchParams(location.search).get('returnTo');location.href=(rt&&rt.startsWith('/')&&!rt.startsWith('//'))?rt:'/';}
function doLogin(){
  err.textContent='';btn.disabled=true;
  fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({login:login.value.trim(),password:pw.value})})
    .then(function(r){return r.json().then(function(d){return{ok:r.ok,status:r.status,d:d}});})
    .then(function(v){
      if(v.ok){
        if(v.d.needs_2fa){totpToken=v.d.totp_token;loginStep.style.display='none';totpStep.style.display='block';btn.textContent='Подтвердить';btn.onclick=doTotp;btn.disabled=false;totpCode.focus();return;}
        redirect();
      }else{
        err.textContent=v.status===429?'Слишком много попыток, попробуйте через '+(v.d&&v.d.wait_min||'?')+' мин':'Неверный логин или пароль';
        btn.disabled=false;pw.value='';pw.focus();
      }
    })
    .catch(function(){err.textContent='Нет связи с сервером';btn.disabled=false;});
}
function doTotp(){
  err.textContent='';btn.disabled=true;
  fetch('/api/login/2fa',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({totp_token:totpToken,code:totpCode.value.trim()})})
    .then(function(r){return r.json().then(function(d){return{ok:r.ok,status:r.status,d:d}});})
    .then(function(v){
      if(v.ok){redirect();}
      else{err.textContent=v.status===429?'Слишком много попыток':'Неверный код';btn.disabled=false;totpCode.value='';totpCode.focus();}
    })
    .catch(function(){err.textContent='Нет связи с сервером';btn.disabled=false;});
}
btn.addEventListener('click',doLogin);
pw.addEventListener('keydown',function(e){if(e.key==='Enter')doLogin();});
login.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();pw.focus();}});
totpCode.addEventListener('keydown',function(e){if(e.key==='Enter')doTotp();});
login.focus();
</script>
</body>
</html>`;

// ── Reset password page ──────────────────────────────────────────────────────

const RESET_HTML = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<title>SlimWay — Новый пароль</title>
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/ui/tokens.css">
<style>
*{box-sizing:border-box;margin:0;padding:0;scrollbar-width:none}
html{height:100%}
body{height:100%;display:flex;align-items:center;justify-content:center;padding:16px;
  font-family:'Manrope',system-ui,sans-serif;background:var(--app-bg)}
.card{position:relative;z-index:1;width:min(320px,100%);padding:40px 36px;
  background:var(--card-glass);backdrop-filter:blur(8px) saturate(140%);
  -webkit-backdrop-filter:blur(8px) saturate(140%);
  border:1px solid var(--card-edge);border-radius:22px;
  box-shadow:0 4px 32px rgba(2,49,100,0.12);text-align:center}
.logo{width:48px;height:48px;margin:0 auto 14px;border-radius:14px;
  background:linear-gradient(135deg,var(--brand),var(--accent));
  display:flex;align-items:center;justify-content:center;
  color:var(--on-primary);font-weight:700;font-size:18px}
h1{font-size:22px;font-weight:700;margin-bottom:5px;color:var(--text)}
.sub{font-size:13px;color:var(--text-2);margin-bottom:28px}
input[type=password]{width:100%;padding:12px 14px;margin-bottom:14px;
  border:1.5px solid var(--border);border-radius:10px;
  background:var(--input-bg);font-size:16px;font-family:inherit;
  outline:none;color:var(--text);transition:border-color .15s}
input:focus{border-color:var(--primary)}
.btn{width:100%;padding:12px;border:none;border-radius:10px;
  background:var(--primary);color:var(--on-primary);font-size:15px;font-weight:600;
  font-family:inherit;cursor:pointer;transition:opacity .15s,transform .1s}
.btn:hover{opacity:.9}.btn:active{transform:scale(.98)}.btn:disabled{opacity:.6;cursor:not-allowed}
.err{margin-top:12px;font-size:13px;color:var(--red);min-height:20px}
.ok{margin-top:12px;font-size:13px;color:var(--green,#16a34a);min-height:20px}
#loading{color:var(--text-2);font-size:14px;padding:20px 0}
#main{display:none}
</style>
</head>
<body>
<div class="card">
  <div class="logo">SW</div>
  <h1>SlimWay</h1>
  <p class="sub">Новый пароль</p>
  <div id="loading">Проверяем ссылку…</div>
  <div id="main">
    <p id="hint" style="font-size:13px;color:var(--text-2);margin-bottom:16px;text-align:left"></p>
    <input type="password" id="pw1" placeholder="Новый пароль (мин. 8 символов)" autocomplete="new-password">
    <input type="password" id="pw2" placeholder="Повторите пароль" autocomplete="new-password">
    <button class="btn" id="btn">Задать пароль</button>
    <div class="err" id="err"></div>
    <div class="ok" id="ok"></div>
  </div>
  <div id="done" style="display:none">
    <div style="font-size:14px;color:var(--text-2);margin-bottom:16px">Пароль изменён. Войдите с новым паролем.</div>
    <a href="/login" style="display:block;padding:12px;border-radius:10px;background:var(--primary);color:var(--on-primary);font-size:15px;font-weight:600;text-decoration:none">Войти</a>
  </div>
  <div id="invalid" style="display:none">
    <div style="font-size:14px;color:var(--text-2)"></div>
    <div style="margin-top:16px"><a href="/login" style="font-size:13px;color:var(--text-2)">← Войти</a></div>
  </div>
</div>
<script>
var token=location.hash.slice(1);
var loading=document.getElementById('loading'),main=document.getElementById('main');
var done=document.getElementById('done'),invalid=document.getElementById('invalid');
var pw1=document.getElementById('pw1'),pw2=document.getElementById('pw2');
var btn=document.getElementById('btn'),err=document.getElementById('err');
var hint=document.getElementById('hint');
if(!token){loading.style.display='none';invalid.style.display='block';invalid.querySelector('div').textContent='Ссылка не содержит токен.';}
else{
  fetch('/api/reset/check',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:token})})
    .then(function(r){return r.json().then(function(d){return{ok:r.ok,d:d};});})
    .then(function(v){
      loading.style.display='none';
      if(!v.ok){invalid.style.display='block';invalid.querySelector('div').textContent=v.d.error||'Ссылка недействительна';}
      else{hint.textContent='Логин: '+v.d.login;main.style.display='block';pw1.focus();}
    })
    .catch(function(){loading.style.display='none';invalid.style.display='block';invalid.querySelector('div').textContent='Нет связи с сервером.';});
}
btn.addEventListener('click',function(){
  err.textContent='';
  if(pw1.value.length<8){err.textContent='Минимум 8 символов';return;}
  if(pw1.value!==pw2.value){err.textContent='Пароли не совпадают';return;}
  btn.disabled=true;
  fetch('/api/reset',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:token,password:pw1.value})})
    .then(function(r){return r.json().then(function(d){return{ok:r.ok,d:d};});})
    .then(function(v){
      btn.disabled=false;
      if(v.ok){main.style.display='none';done.style.display='block';}
      else{err.textContent=v.d.error||'Ошибка';}
    })
    .catch(function(){btn.disabled=false;err.textContent='Нет связи с сервером';});
});
pw2.addEventListener('keydown',function(e){if(e.key==='Enter')btn.click();});
</script>
</body>
</html>`;

// ── IP rate limiters for unauthenticated endpoints ───────────────────────────

type RLBucket2 = { count: number; resetAt: number };
const _forgotIpRL = new Map<string, RLBucket2>();
const _resetIpRL  = new Map<string, RLBucket2>();
function _consumeRL(map: Map<string, RLBucket2>, key: string, limit: number): boolean {
  const now = Date.now();
  let b = map.get(key);
  if (!b || b.resetAt < now) { b = { count: 0, resetAt: now + 3_600_000 }; map.set(key, b); }
  if (b.count >= limit) return false;
  b.count++; return true;
}

// ── SVG tab icons (Lucide 24×24, stroke 1.75) ───────────────────────────────

const _S = `viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"`;
const ICONS: Record<string, string> = {
  manager:  `<svg ${_S}><rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/></svg>`,
  agent:    `<svg ${_S}><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>`,
  schedule: `<svg ${_S}><rect width="18" height="18" x="3" y="4" rx="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/></svg>`,
  clients:  `<svg ${_S}><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
  funnel:   `<svg ${_S}><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>`,
  cashier:  `<svg ${_S}><path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/><path d="M3 5v14a2 2 0 0 0 2 2h16v-5"/><path d="M18 12a2 2 0 0 0 0 4h4v-4Z"/></svg>`,
  bp:       `<svg ${_S}><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/><path d="M9 3v18"/><path d="M15 3v18"/></svg>`,
  kviz:     `<svg ${_S}><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>`,
  measure:  `<svg ${_S}><path d="M21.3 8.7 8.7 21.3c-1 1-2.5 1-3.4 0l-2.6-2.6c-1-1-1-2.5 0-3.4L15.3 2.7c1-1 2.5-1 3.4 0l2.6 2.6c1 1 1 2.5 0 3.4Z"/><path d="m7.5 10.5 2 2"/><path d="m10.5 7.5 2 2"/><path d="m13.5 4.5 2 2"/><path d="m4.5 13.5 2 2"/></svg>`,
  reports:    `<svg ${_S}><path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/></svg>`,
  dashboards: `<svg ${_S}><rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/></svg>`,
  settings: `<svg ${_S}><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>`,
  chats:    `<svg ${_S}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
  warehouse: `<svg ${_S}><path d="M16.5 9.4 7.55 4.24"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 2 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.29 7 12 12 20.71 7"/><line x1="12" x2="12" y1="22" y2="12"/></svg>`,
  service:   `<svg ${_S}><circle cx="12" cy="12" r="3"/><path d="M19.07 4.93 17.66 6.34"/><path d="M20.49 9H19"/><path d="M4.51 15H3"/><path d="M6.34 17.66 4.93 19.07"/><path d="M9 20.49V19"/><path d="M15 20.49V19"/><path d="M17.66 17.66l1.41 1.41"/><path d="M19 9h1.49"/><path d="M6.34 6.34 4.93 4.93"/><path d="M3 15h1.51"/><path d="M15 3.51V5"/><path d="M9 3.51V5"/></svg>`,
  feed:      `<svg ${_S}><path d="M4 3h16a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M8 9h8"/><path d="M8 13h8"/><path d="M8 17h4"/></svg>`,
  tasks:     `<svg ${_S}><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>`,
  ideas:     `<svg ${_S}><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/></svg>`,
  bell:      `<svg ${_S}><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>`,
  important: `<svg ${_S}><circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>`,
  summary:   `<svg ${_S}><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>`,
};

// ── Shell page HTML ──────────────────────────────────────────────────────────

const SHELL_HTML = `<!DOCTYPE html>
<html lang="ru"<!--SHELL_THEME-->>
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="<!--META_COLOR-->">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icon-192.png">
<title>SlimWay</title>
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/ui/tokens.css">
<script src="/ui/ui.js"></script>
<script src="/ui/tips.js"></script>
<script src="/ui/sounds.js"></script>
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;overflow:hidden;font-family:'Manrope',system-ui,sans-serif;color:var(--text)}
html.embed,html.embed body{background:transparent!important}
#app-bg{position:fixed;inset:0;z-index:0;background:var(--app-bg)}
#app-bg-veil{position:fixed;inset:0;z-index:1;background:var(--veil);pointer-events:none}
[data-theme="dark"] #app-bg.bg-lagoon{background:radial-gradient(ellipse 100% 60% at 10% 100%,rgba(2,189,182,.4) 0,transparent 60%),radial-gradient(ellipse 60% 80% at 95% 5%,rgba(38,60,217,.5) 0,transparent 60%),linear-gradient(160deg,#0d4f6e 0%,#0c2340 60%,#071529 100%)}
[data-theme="dark"] #app-bg.bg-wave{background:radial-gradient(ellipse 120% 30% at 50% 80%,rgba(2,189,182,.35) 0,transparent 55%),radial-gradient(ellipse 80% 50% at 0% 50%,rgba(38,60,217,.4) 0,transparent 60%),linear-gradient(170deg,#1e3a5f 0%,#0f1f33 100%)}
[data-theme="dark"] #app-bg.bg-dusk{background:radial-gradient(ellipse 80% 60% at 80% 10%,rgba(150,100,230,.5) 0,transparent 60%),radial-gradient(ellipse 60% 80% at 10% 90%,rgba(38,60,217,.4) 0,transparent 60%),linear-gradient(160deg,#2d1b4e 0%,#1a1030 60%,#0a0a1f 100%)}

/* Announcement bar */
:root{--ann-h:0px}
#ann-bar{display:none;height:28px;flex-shrink:0;align-items:center;justify-content:center;
  gap:8px;padding:0 12px;font-size:13px;font-weight:600;cursor:pointer;
  position:relative;z-index:300;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ann-bar.ann-info{background:var(--info-bg,#e8f4fd);color:var(--info,#0369a1)}
#ann-bar.ann-warn{background:var(--warn-bg,#fef9c3);color:var(--warn,#92400e)}
#ann-bar.ann-urgent{background:var(--danger-soft,#fee2e2);color:var(--danger,#dc2626)}
#ann-bar.ann-expanded{white-space:normal;height:auto;min-height:28px;align-items:flex-start;padding:4px 12px}
@media(max-width:640px){#ann-bar{height:32px;font-size:12px;padding-top:env(safe-area-inset-top)}}
/* Work area */
:root{--ann-h:0px}
#work-area{display:flex;flex-direction:column;height:calc(100vh - var(--ann-h));height:calc(100dvh - var(--ann-h));position:relative;z-index:1}
#top-bar{height:56px;flex-shrink:0;display:none;align-items:center;justify-content:space-between;
  padding:0 8px;background:var(--bar);backdrop-filter:blur(18px) saturate(140%);
  -webkit-backdrop-filter:blur(18px) saturate(140%);border-bottom:1px solid var(--line);
  box-shadow:var(--shadow-sm);gap:6px;position:relative;z-index:200;color:var(--on-app)}
.tabs{display:flex;gap:2px;flex:1;min-width:0;overflow-x:auto;-webkit-overflow-scrolling:touch;
  scrollbar-width:none;-ms-overflow-style:none;padding-bottom:1px}
.tabs::-webkit-scrollbar{display:none}
.tab-btn{background:none;border:none;cursor:pointer;padding:7px 12px;border-radius:8px;
  font-size:13px;font-weight:600;font-family:inherit;color:var(--bar-text-2);
  display:inline-flex;align-items:center;gap:5px;transition:background .15s,color .15s;
  flex-shrink:0;min-height:36px;white-space:nowrap}
.tab-btn:hover{background:var(--bar-hover);color:var(--bar-text)}
.tab-btn.active{background:var(--bar-active-bg);color:var(--bar-active-text);font-weight:700}
.tab-btn svg{width:16px;height:16px;flex-shrink:0}
.tbadge{min-width:18px;height:18px;border-radius:9px;background:var(--red);color:#fff;
  font-size:11px;font-weight:700;display:none;align-items:center;justify-content:center;
  padding:0 4px;font-family:inherit}
/* Uniform header icon buttons (34×34, hover via CSS) */
.hdr-icon-btn{width:34px;height:34px;border-radius:8px;background:none;border:none;cursor:pointer;
  display:flex;align-items:center;justify-content:center;color:var(--on-app);flex-shrink:0;
  transition:background .15s,color .15s;position:relative;opacity:.85}
.hdr-icon-btn:hover{background:var(--bar-hover);opacity:1}
.hdr-icon-btn svg{width:20px;height:20px}
#hdr-theme-btn .ti-dark{display:none}
[data-theme="dark"] #hdr-theme-btn .ti-light{display:none}
[data-theme="dark"] #hdr-theme-btn .ti-dark{display:block}
.rp-bell-head{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid var(--border);flex-shrink:0}

/* User avatar button (all breakpoints) */
.ua-wrap{position:relative;flex-shrink:0;display:block;z-index:50}
.ua-btn{width:34px;height:34px;border-radius:50%;background:linear-gradient(135deg,var(--brand),var(--accent));
  color:var(--on-primary);border:none;cursor:pointer;font-size:14px;font-weight:700;
  display:flex;align-items:center;justify-content:center;font-family:inherit}
.ua-menu{position:absolute;right:0;top:calc(100% + 6px);background:var(--surface);border:1px solid var(--border);
  border-radius:14px;box-shadow:0 6px 24px rgba(2,49,100,.14);padding:14px 16px;min-width:180px;z-index:300;
  display:none}
.ua-menu.open{display:block}
.ua-menu-name{font-size:13px;font-weight:600;color:var(--text);padding-bottom:10px;
  border-bottom:1px solid var(--border);margin-bottom:8px}
.ua-menu-exit{width:100%;background:var(--danger-soft);border:1px solid var(--danger);border-radius:8px;
  padding:9px 12px;font-size:14px;cursor:pointer;color:var(--danger);font-weight:600;font-family:inherit}


/* Layout row: panes + rail-panel + rail */
#main-row{flex:1;display:flex;overflow:hidden;position:relative}

/* Panes */
#panes{flex:1;overflow:hidden;position:relative;min-width:0}
.pane{position:absolute;inset:0;display:flex;flex-direction:row}
.pane.hidden{display:none}
iframe.frame{flex:1;border:none;min-width:0;height:100%;display:block}

/* Rail (right 60px strip) */
#rail{width:60px;flex-shrink:0;display:flex;flex-direction:column;align-items:center;
  padding:8px 0;gap:4px;background:var(--bar);backdrop-filter:blur(18px) saturate(140%);
  -webkit-backdrop-filter:blur(18px) saturate(140%);
  border-left:1px solid var(--line);z-index:var(--z-rail)}
@media(max-width:1023px){#rail{display:none!important}}
.rail-btn{width:48px;height:48px;border-radius:12px;background:none;border:none;cursor:pointer;
  display:flex;flex-direction:column;align-items:center;justify-content:center;color:var(--bar-text);
  position:relative;transition:background .15s;flex-shrink:0}
.rail-btn:hover{background:var(--bar-hover)}
.rail-btn[aria-expanded="true"]{background:var(--bar-hover)}
.rail-btn svg{width:22px;height:22px;stroke-width:1.75}
.rail-badge{position:absolute;top:4px;right:4px;min-width:18px;height:18px;border-radius:9px;
  background:var(--badge);color:#fff;font-size:10px;font-weight:700;
  display:none;align-items:center;justify-content:center;padding:0 3px;border:1.5px solid transparent}
.rail-sep{width:32px;height:1px;background:var(--line);margin:4px 0;flex-shrink:0}
#rail-online{display:flex;flex-direction:column;align-items:center;gap:4px;flex:1;overflow:hidden;padding:2px 0}
#rail-people-list{display:flex;flex-direction:column;align-items:center;gap:10px;overflow:hidden}
.rail-av{width:34px;height:34px;border-radius:50%;background:var(--surface-2);
  display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;
  color:var(--text);cursor:pointer;flex-shrink:0;overflow:visible;position:relative}
.rail-av::after{content:'';position:absolute;bottom:1px;right:1px;width:9px;height:9px;
  border-radius:50%;background:var(--online);border:2px solid var(--bar)}
.rail-av-more{background:var(--surface-muted);color:var(--bar-text-2);font-size:11px}
.rail-online-label{font-size:9px;font-weight:700;color:var(--bar-text-2);letter-spacing:.05em;
  text-transform:uppercase;padding-bottom:8px;flex-shrink:0}

/* Rail panel (slides in from right, overlaps panes) */
#rail-panel{position:absolute;top:0;bottom:0;right:60px;width:400px;z-index:var(--z-rail-panel);
  display:flex;flex-direction:column;background:var(--surface);
  border-left:1px solid var(--border);box-shadow:-4px 0 32px rgba(4,16,34,.22);
  transform:translateX(calc(100% + 60px));transition:transform var(--dur) var(--ease);overflow:hidden}
#rail-panel.open{transform:translateX(0)}
@media(prefers-reduced-motion:reduce){#rail-panel{transition:none}}
#rp-head{display:flex;align-items:center;gap:8px;padding:14px 16px;
  border-bottom:1px solid var(--border);flex-shrink:0}
#rp-title{font-size:15px;font-weight:700;color:var(--text);flex:1}
.rp-close-btn{width:30px;height:30px;border-radius:8px;background:none;border:none;
  cursor:pointer;font-size:18px;color:var(--text-2);display:flex;align-items:center;
  justify-content:center;font-family:inherit;transition:background .12s}
.rp-close-btn:hover{background:var(--surface-2)}
.rp-back-btn{display:none;align-items:center;gap:5px;height:30px;padding:0 10px 0 6px;
  border-radius:8px;background:none;border:none;cursor:pointer;font-size:13px;font-weight:600;
  color:var(--text-2);font-family:inherit;transition:background .12s;white-space:nowrap}
.rp-back-btn:hover{background:var(--surface-2)}
.rp-section{flex:1;display:none;flex-direction:column;overflow:hidden;min-height:0}
.rp-section.rp-active{display:flex}
@media(max-width:1023px){
  #rail-panel{position:fixed;inset:0;width:100%;right:0;border-left:none;
    transform:translateX(100%);box-shadow:none}
  #rail-panel.open{transform:translateX(0)}
  .rp-back-btn{display:flex!important}
  .rp-close-btn{display:none!important}
}
@media(max-width:640px){
  #top-bar{backdrop-filter:blur(8px) saturate(140%)!important;-webkit-backdrop-filter:blur(8px) saturate(140%)!important}
}

/* Choice screen overlay */
#choice-screen{position:fixed;inset:0;z-index:100;display:flex;align-items:center;justify-content:center;
  background:rgba(0,0,0,.35);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}
.choice-card{background:var(--card-glass);backdrop-filter:blur(8px) saturate(140%);
  -webkit-backdrop-filter:blur(8px) saturate(140%);border:1px solid var(--card-edge);
  border-radius:24px;box-shadow:0 4px 32px rgba(2,49,100,0.14);
  padding:40px 36px 36px;text-align:center;position:relative;z-index:1}
.choice-logo{width:50px;height:50px;margin:0 auto 14px;border-radius:14px;
  background:linear-gradient(135deg,var(--brand),var(--accent));
  display:flex;align-items:center;justify-content:center;
  color:var(--on-primary);font-weight:700;font-size:19px}
.choice-title{font-size:22px;font-weight:700;margin-bottom:5px}
.choice-sub{font-size:13px;color:var(--text-2);margin-bottom:28px}
.choice-btns{display:grid;grid-template-columns:repeat(4,1fr);gap:16px}
.choice-btn{width:152px;height:100px;background:var(--surface-2);
  border:1px solid var(--border);border-radius:var(--r-card);
  cursor:pointer;display:flex;flex-direction:column;align-items:center;
  justify-content:center;gap:7px;font-family:inherit;position:relative;
  transition:background .15s,border-color .15s,box-shadow .15s}
.choice-btn:hover{background:var(--primary-soft);border-color:var(--primary);
  box-shadow:0 0 0 3px var(--focus-ring)}
.choice-icon{line-height:1;display:flex;align-items:center;justify-content:center}
.choice-icon svg{width:28px;height:28px}
.choice-label{font-size:14px;font-weight:600;color:var(--text)}
.cbadge{position:absolute;top:8px;right:8px;min-width:20px;height:20px;border-radius:10px;
  background:var(--red);color:#fff;font-size:12px;font-weight:700;
  display:none;align-items:center;justify-content:center;padding:0 5px}

/* Server retry banner */
#server-banner{position:fixed;bottom:0;left:0;right:0;z-index:198;padding:7px 16px;
  background:var(--warning,#f59e0b);color:#fff;font-size:13px;font-weight:600;text-align:center;
  display:none;pointer-events:none}
#server-banner.show{display:block}

/* Toast */
#shell-toast{position:fixed;bottom:24px;left:50%;transform:translateX(-50%) translateY(16px);
  background:var(--surface);border:1px solid var(--border);
  border-radius:12px;padding:10px 20px;font-size:14px;font-weight:600;z-index:200;
  opacity:0;transition:opacity .25s,transform .25s;pointer-events:none;
  box-shadow:0 4px 24px rgba(4,16,34,.22);white-space:nowrap;color:var(--text)}
#shell-toast.show{opacity:1;transform:translateX(-50%) translateY(0)}

/* Hamburger button */
#ham-btn{display:none;position:relative;width:40px;height:40px;border-radius:10px;
  background:none;border:none;cursor:pointer;font-size:22px;line-height:1;
  align-items:center;justify-content:center;flex-shrink:0;color:var(--on-app)}
#ham-btn:active{background:var(--bar-hover)}
.ham-dot{position:absolute;top:5px;right:5px;width:9px;height:9px;border-radius:50%;
  background:var(--red);display:none}
/* Tab label centre (mobile) */
#tab-label{display:none;flex:1;text-align:center;font-size:14px;font-weight:600;
  color:var(--on-app);overflow:hidden;white-space:nowrap;text-overflow:ellipsis;padding:0 4px}
/* Drawer backdrop */
#drawer-backdrop{position:fixed;inset:0;z-index:200;background:var(--overlay);
  opacity:0;visibility:hidden;transition:opacity .25s,visibility .25s}
#drawer-backdrop.open{opacity:1;visibility:visible}
/* Drawer panel */
#drawer{position:fixed;top:0;left:0;bottom:0;z-index:201;width:min(80vw,320px);
  display:flex;flex-direction:column;
  background:var(--surface);border-right:1px solid var(--border);
  box-shadow:4px 0 24px rgba(4,16,34,.22);
  transform:translateX(-105%);transition:transform .25s ease;overscroll-behavior:contain}
#drawer.open{transform:translateX(0)}
.drawer-head{padding:20px 18px 14px;display:flex;flex-direction:column;gap:8px;
  border-bottom:1px solid var(--border)}
.drawer-logo{width:36px;height:36px;border-radius:10px;
  background:linear-gradient(135deg,var(--brand),var(--accent));
  display:flex;align-items:center;justify-content:center;
  color:var(--on-primary);font-weight:700;font-size:14px}
.drawer-user{font-size:13px;font-weight:600;color:var(--text)}
.drawer-items{flex:1;overflow-y:auto;padding:6px 0}
.drawer-item{width:100%;background:none;border:none;cursor:pointer;font-family:inherit;
  display:flex;align-items:center;gap:12px;padding:11px 18px;
  font-size:14px;font-weight:600;color:var(--text);text-align:left;
  transition:background .12s;position:relative}
.drawer-item:hover{background:var(--row-hover)}
.drawer-item.active{background:var(--primary-soft);color:var(--primary)}
.drawer-item svg{width:18px;height:18px;flex-shrink:0;opacity:.65}
.drawer-item.active svg,.drawer-item:hover svg{opacity:1}
.drawer-ibadge{margin-left:auto;min-width:18px;height:18px;border-radius:9px;
  background:var(--red);color:#fff;font-size:11px;font-weight:700;
  display:none;align-items:center;justify-content:center;padding:0 4px;flex-shrink:0}
.drawer-sep{height:1px;background:var(--border);margin:4px 18px}
.drawer-extra-only{display:none!important}
@media(max-width:1023px){.drawer-extra-only{display:flex!important}}
.drawer-foot{padding:12px 18px;border-top:1px solid var(--border)}
.drawer-exit-btn{width:100%;padding:10px;background:var(--danger-soft);border:1px solid var(--danger);
  border-radius:8px;font-size:14px;font-weight:600;color:var(--danger);
  cursor:pointer;font-family:inherit}

@media(max-width:1024px){
  #ham-btn{display:flex}
  .tabs{display:none!important}
  #tab-label{display:block}
}

/* Choice screen: 2-column tiles + greeting on mobile */
.choice-greeting{display:none;font-size:17px;font-weight:700;margin-bottom:20px;color:var(--text)}
@media(max-width:640px){
  .choice-card{padding:28px 16px 24px;width:calc(100vw - 24px);max-height:92dvh;overflow-y:auto}
  .choice-title{display:none}
  .choice-sub{display:none}
  .choice-greeting{display:block}
  .choice-btns{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  .choice-btn{width:100%;height:88px;flex-direction:column;justify-content:center;
    gap:6px;padding:0 8px;border-radius:14px}
  .choice-icon{font-size:26px}
  .choice-label{font-size:13px}
}
@media(min-width:641px) and (max-width:1023px){
  .choice-btns{grid-template-columns:repeat(3,1fr);gap:12px}
  .choice-btn{width:100%;height:90px}
}
@media(min-width:1024px){
  .choice-btn{width:100%;height:100px}
}
/* KB popup responsive */
#kb-tabs-bar{overflow-x:auto;scrollbar-width:none;-ms-overflow-style:none}
#kb-tabs-bar::-webkit-scrollbar{display:none}
#kb-mobile-nav{display:none}
@media(max-width:640px){
  #kb-nav{display:none!important}
  #kb-mobile-nav{display:block!important}
}
/* Theme toggle */
.ua-theme{display:flex;gap:4px;margin:8px 0}
.ua-theme-btn{flex:1;padding:6px 4px;border-radius:6px;border:1.5px solid var(--border);
  background:none;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;color:var(--text-2);
  transition:border-color var(--dur-fast),background var(--dur-fast)}
.ua-theme-btn.active{border-color:var(--primary);background:var(--primary-soft);color:var(--primary)}
/* Minimal dark shell text color */
html[data-theme="dark"],html[data-theme="dark"] body{color:var(--text)}

/* Open Windows bar */
#win-bar{height:30px;flex-shrink:0;display:none;align-items:center;gap:4px;
  padding:0 8px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;
  background:var(--bar);backdrop-filter:blur(18px) saturate(140%);
  -webkit-backdrop-filter:blur(18px) saturate(140%);
  border-bottom:1px solid var(--line)}
#win-bar::-webkit-scrollbar{display:none}
.wb-chip{height:24px;padding:0 10px;border-radius:12px;border:1px solid var(--line);
  background:var(--surface-muted);font-size:12px;font-weight:600;cursor:pointer;
  font-family:inherit;color:var(--bar-text-2);display:inline-flex;align-items:center;gap:5px;
  flex-shrink:0;white-space:nowrap;transition:background .12s,border-color .12s}
.wb-chip:hover{background:var(--bar-hover)}
.wb-chip.active{background:var(--bar-active-bg);border-color:transparent;color:var(--bar-active-text)}
.wb-chip-close{opacity:.5;font-size:10px;padding:0 2px;margin-left:1px;line-height:1;
  background:none;border:none;cursor:pointer;color:inherit;font-family:inherit}
.wb-chip-close:hover{opacity:1}
@media(max-width:1024px){#win-bar{display:none!important}}

/* Footer strip */
#shell-footer{height:26px;flex-shrink:0;display:flex;align-items:center;gap:6px;
  padding:0 12px;background:var(--bar);backdrop-filter:blur(18px) saturate(140%);
  -webkit-backdrop-filter:blur(18px) saturate(140%);
  border-top:1px solid var(--line);
  font-size:11px;color:var(--bar-text-2);position:relative;user-select:none}
@media(max-width:1024px){#shell-footer{display:none!important}}
.sf-dot{cursor:pointer;font-size:13px;line-height:1}
.sf-dot.green{color:#22c55e}.sf-dot.yellow{color:#f59e0b}
.sf-dot.red{color:var(--red)}.sf-dot.gray{color:var(--border)}
.sf-sep{color:var(--text-3);margin:0 2px}
.sf-tt{position:absolute;bottom:calc(100% + 6px);left:12px;
  background:rgba(15,23,42,0.92);color:#fff;padding:7px 11px;
  border-radius:8px;font-size:12px;line-height:1.5;white-space:pre;
  pointer-events:none;display:none;z-index:400;min-width:200px;max-width:360px}
#sf-clock{position:absolute;left:50%;transform:translateX(-50%);font-size:11px;font-weight:500;color:var(--bar-text-2);pointer-events:none}
.sf-topbar-btn{height:22px;padding:0 7px;border-radius:5px;border:none;background:none;
  cursor:pointer;font-size:11px;color:var(--bar-text-2);display:flex;align-items:center;gap:4px;
  font-family:inherit;transition:background .15s,color .15s}
.sf-topbar-btn:hover{background:var(--bar-hover);color:var(--bar-text)}
.sf-topbar-btn svg{width:12px;height:12px}
#sf-idle-btn{margin-left:auto}

/* Idle screen overlay */
#idle-screen{position:fixed;inset:0;z-index:10100;display:none;flex-direction:column;
  align-items:center;justify-content:center;gap:14px;cursor:pointer;
  background:linear-gradient(135deg,var(--primary-soft) 0%,var(--bg) 50%,var(--accent-soft) 100%);
  background-size:400% 400%;animation:idle-grad 25s ease infinite}
[data-theme=dark] #idle-screen{
  background:linear-gradient(135deg,var(--primary-soft) 0%,var(--bg) 50%,var(--accent-soft) 100%);
  background-size:400% 400%}
#idle-screen::before{content:'';position:absolute;inset:0;backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);z-index:0}
#idle-screen.active{display:flex}
@keyframes idle-grad{0%,100%{background-position:0% 50%}50%{background-position:100% 50%}}
@media(prefers-reduced-motion:reduce){#idle-screen,#idle-screen.active{animation:none}}
#idle-logo{max-width:min(880px,90vw);max-height:50vh;width:auto;height:auto;opacity:.85;position:relative;z-index:1}
#idle-tagline{font-size:clamp(18px,5vw,63px);font-weight:600;color:var(--text-2);letter-spacing:.02em;
  opacity:.85;font-family:'Manrope',system-ui,sans-serif;position:relative;z-index:1;
  max-width:90vw;text-align:center}

/* Collapsed tabs */
.side-btn{display:none!important}
.tab-collapse-btn{color:var(--on-app);padding:7px 8px!important;flex-shrink:0;opacity:.7}
.tab-collapse-btn:hover{opacity:1}
.tabs.collapsed .tab-btn .tab-label{display:none}
.tabs.collapsed .tab-btn{padding:7px 8px}

/* Tooltip component */
.sw-tip-wrap{display:inline-flex;align-items:center;vertical-align:middle}
.sw-tip-bubble{position:fixed;z-index:9999;background:rgba(15,23,42,0.92);color:#fff;
  padding:5px 9px;border-radius:7px;font-size:12px;max-width:240px;
  line-height:1.4;pointer-events:none;white-space:pre-wrap}

/* Important FAB (mobile only — hidden on desktop by rail button) */
#imp-fab{position:fixed;bottom:24px;right:24px;z-index:150;width:48px;height:48px;border-radius:50%;
  background:linear-gradient(135deg,var(--brand),var(--accent));border:none;cursor:pointer;
  box-shadow:0 4px 16px rgba(2,49,100,.22);display:none;align-items:center;justify-content:center;
  color:var(--on-primary);transition:transform .15s,box-shadow .15s}
#imp-fab:hover{transform:scale(1.08);box-shadow:0 6px 22px rgba(2,49,100,.32)}
@media(min-width:1024px){#imp-fab{display:none!important}}
#imp-fab-badge{position:absolute;top:-4px;right:-4px;min-width:20px;height:20px;border-radius:10px;
  background:var(--badge);color:#fff;font-size:11px;font-weight:700;display:none;
  align-items:center;justify-content:center;padding:0 4px;border:2px solid var(--bg);font-family:inherit}
.imp-chips{display:flex;gap:6px;padding:10px 12px;overflow-x:auto;
  scrollbar-width:none;flex-shrink:0;border-bottom:1px solid var(--border)}
.imp-chips::-webkit-scrollbar{display:none}
.imp-chip{padding:5px 12px;border-radius:16px;border:1.5px solid var(--border);
  background:var(--surface);font-size:12px;font-weight:600;cursor:pointer;
  font-family:inherit;color:var(--text-2);white-space:nowrap;transition:all .12s;flex-shrink:0}
.imp-chip.active{border-color:var(--primary);color:var(--primary);background:var(--primary-soft)}
.imp-list{flex:1;overflow-y:auto;padding:8px 12px;display:flex;flex-direction:column;gap:8px}
.imp-item{background:var(--glass);border:1px solid var(--border);border-radius:12px;
  padding:11px 13px;display:flex;flex-direction:column;gap:4px}
.imp-item.overdue{border-color:rgba(239,68,68,.3);background:rgba(239,68,68,.04)}
.imp-item-top{display:flex;align-items:center;gap:6px}
.imp-item-title{font-size:13px;font-weight:700;color:var(--text);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.imp-item-kind{font-size:10px;font-weight:700;padding:2px 6px;border-radius:6px;flex-shrink:0;text-transform:uppercase}
.imp-item-kind.lead{background:rgba(99,102,241,.12);color:#6366f1}
.imp-item-kind.touch{background:rgba(234,179,8,.12);color:#ca8a04}
.imp-item-kind.task{background:var(--primary-soft);color:var(--primary)}
.imp-item-kind.booking{background:rgba(239,68,68,.12);color:var(--red)}
.imp-item-sub{font-size:12px;color:var(--text-2)}
.imp-item.overdue .imp-item-sub{color:var(--red)}
.imp-go{align-self:flex-end;padding:4px 12px;border-radius:8px;border:none;
  background:var(--primary-soft);color:var(--primary);font-size:12px;font-weight:700;
  cursor:pointer;font-family:inherit;margin-top:2px;transition:background .12s}
.imp-go:hover{background:rgba(8,112,120,.18)}
.imp-empty{text-align:center;padding:40px 20px;color:var(--text-2);font-size:14px;line-height:1.6}
@media(max-width:640px){
  #imp-fab{bottom:70px}
  #imp-panel{width:100%;top:auto;bottom:0;height:85dvh;border-radius:20px 20px 0 0;
    border-left:none;border-top:1px solid var(--border);
    transform:translateY(102%);transition:transform .24s cubic-bezier(.2,.8,.2,1)}
  #imp-panel.open{transform:translateY(0)}
}

.sum-body{padding:18px;display:flex;flex-direction:column;gap:14px}
.sum-greeting{font-size:20px;font-weight:700;color:var(--text)}
.sum-weather{display:flex;align-items:center;gap:12px;padding:12px 14px;
  background:var(--primary-soft);border-radius:12px}
.sum-w-icon{font-size:30px;line-height:1}
.sum-w-temp{font-size:20px;font-weight:700;color:var(--text)}
.sum-w-desc{font-size:13px;color:var(--text-2);margin-top:2px}

/* Search field + palette */
.srch-rel{position:relative;display:flex;align-items:center;flex-shrink:0;margin:0 4px}
#srch-field{height:32px;width:220px;padding:0 10px 0 32px;
  border:1.5px solid var(--border);border-radius:8px;
  background:var(--surface-muted);font-size:13px;
  font-family:inherit;color:var(--bar-text);outline:none;transition:border-color .15s,width .2s;
  caret-color:var(--bar-text)}
#srch-field::placeholder{color:var(--text-3)}
#srch-field:focus{border-color:var(--primary);width:280px}
#srch-lupe{position:absolute;left:7px;top:50%;transform:translateY(-50%);
  pointer-events:none;color:var(--text-3);display:flex}
#srch-lupe svg{width:14px;height:14px}
#srch-mob-btn{display:none;width:34px;height:34px;border-radius:8px;background:none;border:none;
  cursor:pointer;align-items:center;justify-content:center;color:var(--on-app);flex-shrink:0;
  transition:background .15s;opacity:.85}
#srch-mob-btn:hover{background:var(--bar-hover);opacity:1}
#srch-mob-btn svg{width:20px;height:20px}
@media(max-width:1024px){
  .srch-rel{display:none!important}
  #srch-mob-btn{display:flex!important}
}
/* Search palette */
#sp-backdrop{position:fixed;inset:0;z-index:var(--z-modal,9000);background:var(--overlay);display:none}
#sp-backdrop.open{display:block}
#sp-box{position:fixed;top:12vh;left:50%;transform:translateX(-50%);z-index:calc(var(--z-modal,9000) + 1);
  width:min(640px,90vw);max-height:72vh;background:var(--surface);border:1px solid var(--border);
  border-radius:16px;box-shadow:0 24px 70px rgba(4,16,34,.4);display:none;flex-direction:column;overflow:hidden}
#sp-box.open{display:flex}
#sp-head{padding:10px 12px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:8px;flex-shrink:0}
#sp-input{flex:1;height:36px;padding:0 12px;border:1.5px solid var(--border);border-radius:8px;
  background:var(--input-bg,rgba(255,255,255,.8));font-size:14px;font-family:inherit;
  color:var(--text);outline:none;caret-color:var(--brand)}
#sp-input:focus{border-color:var(--brand)}
#sp-close{width:28px;height:28px;border-radius:7px;border:none;background:none;cursor:pointer;
  font-size:18px;color:var(--text-2);font-family:inherit;line-height:28px;text-align:center;flex-shrink:0}
#sp-chips{padding:5px 12px;display:flex;gap:5px;overflow-x:auto;scrollbar-width:none;flex-shrink:0;border-bottom:1px solid var(--border)}
#sp-chips::-webkit-scrollbar{display:none}
.sp-chip{height:24px;padding:0 10px;border-radius:12px;border:1.5px solid var(--border);
  background:none;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;
  color:var(--text-2);white-space:nowrap;flex-shrink:0;transition:border-color .12s,background .12s,color .12s}
.sp-chip.active{border-color:var(--primary);background:var(--primary-soft);color:var(--primary)}
#sp-main{flex:1;display:flex;overflow:hidden;min-height:0}
#sp-results{flex:1;overflow-y:auto;padding:2px 0;min-width:0}
#sp-preview{width:260px;border-left:1px solid var(--border);overflow-y:auto;padding:14px 12px;display:none;flex-shrink:0;font-size:13px}
#sp-preview.has-content{display:block}
.sp-pv-type{font-size:11px;font-weight:700;color:var(--text-3);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px}
.sp-pv-title{font-size:14px;font-weight:700;color:var(--text);line-height:1.4;word-break:break-word;margin-bottom:4px}
.sp-pv-sub{font-size:12px;color:var(--text-2);line-height:1.6;word-break:break-word}
.sp-group-hd{font-size:11px;font-weight:700;color:var(--text-2);letter-spacing:.05em;
  padding:8px 14px 2px;text-transform:uppercase;user-select:none}
.sp-row{display:flex;align-items:center;gap:9px;padding:7px 14px;cursor:pointer;transition:background .1s}
.sp-row:hover,.sp-row.focused{background:var(--row-hover)}
.sp-icon{width:26px;height:26px;border-radius:6px;background:var(--surface);border:1px solid var(--border);
  display:flex;align-items:center;justify-content:center;flex-shrink:0;color:var(--text-2)}
.sp-icon svg{width:13px;height:13px}
.sp-body{flex:1;min-width:0}
.sp-title{font-size:13px;font-weight:600;color:var(--text);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.sp-title mark{background:var(--primary-soft);color:var(--brand);border-radius:2px;padding:0 1px;font-style:normal}
.sp-sub{font-size:12px;color:var(--text-2);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
#sp-status{padding:14px;font-size:13px;color:var(--text-2);text-align:center}
#sp-partial{padding:3px 14px 8px;font-size:12px;color:var(--text-3);text-align:center}
@media(min-width:641px){#sp-box{width:min(860px,90vw)}}
@media(max-width:640px){
  #sp-box{top:0;left:0;right:0;transform:none;width:100%;max-height:100dvh;
    border-radius:0;border-left:none;border-right:none}
  #sp-preview{display:none!important}
  .sp-row{padding:10px 14px}
  .sp-title{font-size:14px}
}
/* Lite mode (body.sw-lite): no blur, flat background, opaque bars */
body.sw-lite #app-bg{background:var(--app-bg-flat)}
body.sw-lite #top-bar,body.sw-lite #shell-footer,body.sw-lite #win-bar{backdrop-filter:none;-webkit-backdrop-filter:none;background:var(--surface-2)}
body.sw-lite #rail-panel{backdrop-filter:none;-webkit-backdrop-filter:none}
body.sw-lite .choice-card{backdrop-filter:none;-webkit-backdrop-filter:none;background:var(--surface)}
body.sw-lite #idle-screen::before{backdrop-filter:none;-webkit-backdrop-filter:none}

/* Left panel (panel / groups nav modes) */
#left-panel{width:236px;flex-shrink:0;background:var(--bar);backdrop-filter:blur(18px) saturate(140%);
  -webkit-backdrop-filter:blur(18px) saturate(140%);border-right:1px solid var(--line);
  display:none;flex-direction:column;overflow:hidden;z-index:10;transition:width .18s ease}
.nav-panel #left-panel,.nav-groups #left-panel{display:flex}
@media(max-width:1024px){.nav-panel #left-panel,.nav-groups #left-panel{display:none!important}}
/* Full-height panel: grid layout so left panel spans topbar+winbar+mainrow */
@media(min-width:1025px){
  .nav-panel #work-area,.nav-groups #work-area{
    display:grid;grid-template-columns:auto 1fr;
    grid-template-rows:auto auto 1fr auto;
    grid-template-areas:"lp topbar" "lp winbar" "lp mainrow" "footer footer"
  }
  .nav-panel #top-bar,.nav-groups #top-bar{grid-area:topbar}
  .nav-panel #win-bar,.nav-groups #win-bar{grid-area:winbar}
  .nav-panel #left-panel,.nav-groups #left-panel{grid-area:lp}
  .nav-panel #main-row,.nav-groups #main-row{grid-area:mainrow;overflow:hidden}
  .nav-panel #shell-footer,.nav-groups #shell-footer{grid-area:footer}
}
.lp-head{height:56px;display:flex;align-items:center;gap:8px;padding:0 10px 0 14px;flex-shrink:0;
  border-bottom:1px solid var(--line)}
.lp-logo{width:28px;height:28px;border-radius:8px;background:linear-gradient(135deg,var(--brand),var(--accent));
  display:flex;align-items:center;justify-content:center;color:var(--on-primary);font-weight:700;font-size:12px;flex-shrink:0}
#lp-toggle{background:none;border:none;cursor:pointer;width:32px;height:32px;border-radius:8px;
  display:flex;align-items:center;justify-content:center;color:var(--bar-text);opacity:.7;
  flex-shrink:0;margin-left:auto;transition:background .15s,opacity .15s}
#lp-toggle:hover{background:var(--bar-hover);opacity:1}
#lp-toggle svg{width:18px;height:18px}
.lp-items{flex:1;overflow-y:auto;padding:6px 8px;scrollbar-width:none;display:flex;flex-direction:column}
.lp-items::-webkit-scrollbar{display:none}
.lp-item{min-height:44px;border-radius:11px;display:flex;align-items:center;gap:10px;padding:0 12px;
  cursor:pointer;border:none;background:none;width:100%;font-family:inherit;font-size:14px;
  font-weight:600;color:var(--bar-text-2);transition:background .12s,color .12s;text-align:left}
.lp-item:hover{background:var(--bar-hover);color:var(--bar-text)}
.lp-item.active{background:var(--bar-active-bg);color:var(--bar-active-text)}
.lp-item svg{width:18px;height:18px;flex-shrink:0;opacity:.8;stroke-width:1.75}
.lp-item.active svg{opacity:1}
.lp-item-label{flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.lp-badge{min-width:18px;height:18px;border-radius:9px;background:var(--red);color:#fff;
  font-size:11px;font-weight:700;display:none;align-items:center;justify-content:center;padding:0 4px;flex-shrink:0}
.lp-spacer{flex:1}
.lp-mini #left-panel{width:64px}
.lp-mini .lp-item{justify-content:center;padding:0 12px}
.lp-mini .lp-item-label,.lp-mini .lp-badge,.lp-mini .lp-expand,.lp-mini .lp-logo-text{display:none}
.lp-mini .lp-sublist{display:none}
/* Groups sub-items */
.lp-sublist{padding:4px 0 4px 4px}
.lp-sub{min-height:38px;border-radius:9px;display:flex;align-items:center;padding:0 12px 0 32px;
  cursor:pointer;border:none;background:none;width:100%;font-family:inherit;font-size:13px;
  font-weight:600;color:var(--bar-text-2);transition:background .12s,color .12s;text-align:left}
.lp-sub:hover{background:var(--bar-hover);color:var(--bar-text)}
.lp-sub.active{color:var(--bar-active-text);font-weight:700}
.lp-expand{margin-left:auto;opacity:.5;font-size:10px;flex-shrink:0;transition:transform .15s}
/* Groups 3rd-level (tab sub-items for bp/sklad/measure) */
.lp-sub2{min-height:34px;border-radius:8px;display:flex;align-items:center;padding:0 12px 0 48px;
  cursor:pointer;border:none;background:none;width:100%;font-family:inherit;font-size:12px;
  font-weight:600;color:var(--text-3);transition:background .12s,color .12s;text-align:left;white-space:nowrap}
.lp-sub2:hover{background:var(--bar-hover);color:var(--bar-text)}
.lp-sub2.active{color:var(--bar-active-text)}
/* Mini hover popover */
.lp-hover-pop{position:fixed;left:72px;background:var(--surface);border:1px solid var(--border);
  border-radius:12px;padding:6px;min-width:180px;z-index:5100;box-shadow:0 4px 20px rgba(4,16,34,.2);
  display:none}
.lp-hover-pop.open{display:block}
.lp-hover-item{width:100%;background:none;border:none;cursor:pointer;font-family:inherit;
  font-size:13px;font-weight:600;color:var(--text);padding:0 12px;height:38px;border-radius:8px;
  display:flex;align-items:center;text-align:left;transition:background .1s;white-space:nowrap}
.lp-hover-item:hover{background:var(--row-hover)}
.lp-hover-item.active{color:var(--primary)}

/* Section bar in top-bar (panel mode) */
#section-bar{display:none;align-items:center;gap:2px;flex:1;min-width:0;overflow-x:auto;
  scrollbar-width:none;padding-bottom:1px}
#section-bar::-webkit-scrollbar{display:none}
.nav-panel .tabs{display:none!important}
.nav-groups .tabs{display:none!important}
.nav-panel #section-bar,.nav-groups #section-bar{display:flex!important}
.nav-groups .sb-section-name{font-size:14px;font-weight:700;color:var(--bar-text);padding:0 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex-shrink:0}
.sb-chip{background:none;border:none;cursor:pointer;padding:7px 12px;border-radius:8px;
  font-size:13px;font-weight:600;font-family:inherit;color:var(--bar-text-2);
  display:inline-flex;align-items:center;gap:5px;transition:background .15s,color .15s;
  flex-shrink:0;min-height:36px;white-space:nowrap;position:relative}
.sb-chip:hover{background:var(--bar-hover);color:var(--bar-text)}
.sb-chip.active{background:var(--bar-active-bg);color:var(--bar-active-text);font-weight:700}
.sb-chip svg{width:15px;height:15px;flex-shrink:0}
.sb-chip .sb-arr{font-size:10px;opacity:.6;margin-left:1px}
/* Dropdown menu */
.sb-menu{position:fixed;background:var(--surface);border:1px solid var(--border);
  border-radius:16px;box-shadow:0 8px 32px rgba(4,16,34,.22);min-width:212px;z-index:5000;
  padding:6px;display:none}
.sb-menu.open{display:block}
.sb-menu-hd{font-size:11px;font-weight:700;color:var(--text-3);padding:8px 12px 2px;
  text-transform:uppercase;letter-spacing:.05em}
.sb-menu-item{width:100%;background:none;border:none;cursor:pointer;font-family:inherit;
  font-size:13px;font-weight:600;color:var(--text);padding:0 12px;height:40px;border-radius:9px;
  display:flex;align-items:center;gap:10px;text-align:left;transition:background .1s;white-space:nowrap}
.sb-menu-item:hover{background:var(--row-hover)}
.sb-menu-item.active{color:var(--primary)}

/* Scroll-hide top bar */
#top-bar{transition:transform .18s ease,opacity .18s ease}
#top-bar.bar-hidden{transform:translateY(-100%);opacity:0;pointer-events:none}

/* Side buttons: visible only when sw-side-buttons class set AND ≥1025px */
.side-btn{display:none}
@media(max-width:1024px){.side-btn{display:none!important}}
@media(min-width:1025px){body.sw-side-buttons .side-btn{display:flex!important}}

/* Win-bar: close-all button */
#win-bar{position:relative}
.wb-close-all{margin-left:auto;height:22px;padding:0 10px;border-radius:11px;
  background:var(--border);border:1px solid var(--border);font-size:11px;
  font-weight:700;color:var(--bar-text-2);cursor:pointer;font-family:inherit;flex-shrink:0;
  white-space:nowrap;transition:background .12s,color .12s}
.wb-close-all:hover{background:var(--bar-active-bg);color:var(--on-app)}
</style>
</head>
<body>
<script>if(localStorage.getItem('sw-lite')==='1')document.body.classList.add('sw-lite');</script>
<div id="app-bg"></div>
<div id="app-bg-veil"></div>
<script>(function(){var bg=window.SW_APP_BG||'lagoon';var el=document.getElementById('app-bg');if(el&&bg&&bg!=='default')el.className='bg-'+bg;})();</script>

<div id="ann-bar" role="status" aria-live="polite"></div>

<div id="work-area">
  <div id="top-bar">
    <button id="ham-btn" aria-label="Меню">☰<span class="ham-dot" id="ham-dot"></span></button>
    <span id="tab-label"></span>
    <div class="tabs<!--TABS_COLLAPSED_CLASS-->" id="tabs-row">
      <!--TABS_COLLAPSE_BTN-->
      <!--FEED_TAB_BTN-->
      <button class="tab-btn" id="tab-btn-schedule">${ICONS.schedule}<span class="tab-label"> Расписание</span></button>
      <button class="tab-btn" id="tab-btn-clients">${ICONS.clients}<span class="tab-label"> Клиенты</span></button>
      <button class="tab-btn" id="tab-btn-funnel">${ICONS.funnel}<span class="tab-label"> Воронка</span></button>
      <!--CHATS_TAB_BTN-->
      <!--CASHIER_TAB_BTN-->
      <!--TASKS_TAB_BTN-->
      <!--BP_TAB_BTN-->
      <!--SKLAD_TAB_BTN-->
      <!--SERVICE_TAB_BTN-->
      <!--KVIZ_TAB_BTN-->
      <button class="tab-btn" id="tab-btn-measure">${ICONS.measure}<span class="tab-label"> Замеры</span></button>
      <!--REPORTS_TAB_BTN-->
      <!--DASHBOARDS_TAB_BTN-->
      <!--METRICS_TAB_BTN-->
      <!--SETTINGS_TAB_BTN-->
    </div>
    <div id="section-bar"></div>
    <div class="srch-rel" id="srch-wrap">
      <span id="srch-lupe"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg></span>
      <input type="search" id="srch-field" placeholder="Поиск  Ctrl+K" autocomplete="off" spellcheck="false" aria-label="Поиск">
    </div>
    <button id="srch-mob-btn" class="hdr-icon-btn" aria-label="Поиск"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg></button>
    <button id="hdr-theme-btn" class="hdr-icon-btn" aria-label="Переключить тему"><svg class="ti-light" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/></svg><svg class="ti-dark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg></button>
    <div class="ua-wrap" id="ua-wrap">
      <button class="ua-btn" id="ua-btn" aria-label="Меню пользователя" data-initial="<!--UA_INITIAL-->"><!--INITIAL--></button>
      <div class="ua-menu" id="ua-menu">
        <div class="ua-menu-name"><!--DNAME--></div>
        <div id="ua-branch"></div>
        <button id="ua-my-profile" style="width:100%;background:none;border:none;text-align:left;padding:7px 0;font-size:13px;font-weight:600;color:var(--primary);cursor:pointer;font-family:inherit;border-bottom:1px solid var(--border)">Мой профиль</button>
        <button id="ua-checkin-btn" style="width:100%;background:none;border:none;text-align:left;padding:7px 0;font-size:13px;font-weight:600;color:var(--primary);cursor:pointer;font-family:inherit;margin-bottom:4px;border-bottom:1px solid var(--border)">Отметка на смене</button>
        <div id="ua-cache-row" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 0;font-size:12px;color:var(--text-2);border-bottom:1px solid var(--border);margin-bottom:6px"><span id="ua-cache-size">Кэш данных</span><button id="ua-cache-clear" style="padding:3px 9px;border-radius:6px;border:1px solid var(--border);background:var(--surface-2);color:var(--text);font-size:12px;cursor:pointer;font-family:inherit">Очистить</button></div>
        <button class="ua-menu-exit" id="ua-menu-exit">Выйти</button>
      </div>
    </div>
  </div>
  <div id="win-bar"></div>
  <div id="left-panel">
    <div class="lp-head">
      <div class="lp-logo lp-logo-text">SW</div>
      <button id="lp-toggle" aria-label="Свернуть меню" title="Свернуть меню"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="18" x2="21" y2="18"/></svg></button>
    </div>
    <div class="lp-items" id="lp-items"></div>
  </div>
  <div id="main-row">
    <div id="lp-hover-pop" class="lp-hover-pop"></div>
    <div id="sb-menu-box" class="sb-menu"></div>
    <div id="panes">
      <!--FEED_PANE-->
      <div class="pane hidden" id="schedule-pane"></div>
      <div class="pane hidden" id="clients-pane"></div>
      <div class="pane hidden" id="funnel-pane"></div>
      <!--CHATS_PANE-->
      <!--CASHIER_PANE-->
      <!--TASKS_PANE-->
      <!--BP_PANE-->
      <!--SKLAD_PANE-->
      <!--SERVICE_PANE-->
      <!--KVIZ_PANE-->
      <div class="pane hidden" id="measure-pane"></div>
      <!--REPORTS_PANE-->
      <!--DASHBOARDS_PANE-->
      <!--METRICS_PANE-->
      <!--SETTINGS_PANE-->
      <!--IDEAS_PANE-->
    </div>
    <section id="rail-panel">
      <div id="rp-head">
        <button class="rp-back-btn" id="rp-back" aria-label="Назад">← Назад</button>
        <span id="rp-title"></span>
        <button class="rp-close-btn" id="rp-close" aria-label="Закрыть">✕</button>
      </div>
      <div class="rp-section" id="rp-important">
        <div class="imp-chips" id="imp-chips"></div>
        <div id="imp-list" class="imp-list"></div>
      </div>
      <div class="rp-section" id="rp-summary">
        <div class="sum-body" id="sum-body"></div>
      </div>
      <div class="rp-section" id="rp-bell">
        <div class="rp-bell-head">
          <span style="font-size:14px;font-weight:700;color:var(--text)">Уведомления</span>
          <div style="display:flex;gap:8px">
            <button id="bell-read-all" style="background:none;border:none;font-size:12px;color:var(--brand);cursor:pointer;font-family:inherit;font-weight:600">Прочитать все</button>
            <button id="bell-clear-all" style="background:none;border:none;font-size:12px;color:var(--text-2);cursor:pointer;font-family:inherit">Очистить</button>
            <button id="bell-history-btn" style="background:none;border:none;font-size:12px;color:var(--text-2);cursor:pointer;font-family:inherit">История</button>
          </div>
        </div>
        <div id="bell-list" style="flex:1;overflow-y:auto;padding:4px 0"></div>
      </div>
      <div class="rp-section" id="rp-kb">
        <div id="rp-kb-body" style="flex:1;overflow-y:auto;padding:4px 0"></div>
      </div>
      <div class="rp-section" id="rp-ideas">
        <div id="rp-ideas-frame" style="flex:1;overflow:hidden"></div>
      </div>
      <div class="rp-section" id="rp-people">
        <div id="rp-people-list" style="flex:1;overflow-y:auto;padding:8px"></div>
      </div>
    </section>
    <aside id="rail">
      <button class="rail-btn" id="bell-btn" aria-label="Уведомления">${ICONS.bell}<span class="rail-badge" id="bell-badge" style="display:none">0</span></button>
      <button class="rail-btn" id="rail-btn-summary" aria-label="Сводка" style="display:none">${ICONS.summary}<span class="rail-badge" id="rail-badge-summary" style="display:none"></span></button>
      <button class="rail-btn" id="rail-btn-kb" aria-label="База знаний"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" width="20" height="20"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg></button>
      <button class="rail-btn" id="rail-btn-ideas" aria-label="Идеи" style="display:none">${ICONS.ideas}<span class="rail-badge" id="rail-badge-ideas" style="display:none"></span></button>
      <button class="rail-btn" id="rail-btn-important" aria-label="Важное" style="display:none">${ICONS.important}<span class="rail-badge" id="rail-badge-important" style="display:none"></span></button>
      <div class="rail-sep"></div>
      <div id="rail-online">
        <div id="rail-people-list"></div>
        <div class="rail-online-label" id="rail-online-label"></div>
      </div>
      <div class="rail-sep"></div>
      <button class="rail-btn" id="rail-btn-team-chat" aria-label="Чат" style="display:none"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" width="20" height="20"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg><span class="rail-badge" id="rail-badge-team-chat" style="display:none"></span></button>
      <button class="rail-btn" id="rail-btn-calc" aria-label="Калькулятор" title="Калькулятор"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" width="20" height="20"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="8" y1="6" x2="16" y2="6"/><line x1="8" y1="10" x2="10" y2="10"/><line x1="14" y1="10" x2="16" y2="10"/><line x1="8" y1="14" x2="10" y2="14"/><line x1="14" y1="14" x2="16" y2="14"/><line x1="8" y1="18" x2="10" y2="18"/><line x1="14" y1="18" x2="16" y2="18"/></svg></button>
    </aside>
  </div>
  <div id="shell-footer">
    <span id="sf-version"></span>
    <span class="sf-sep">·</span>
    <span class="sf-dot gray" id="sf-dot" title="">●</span>
    <div id="sf-tooltip" class="sf-tt" role="tooltip" aria-hidden="true"></div>
    <span id="sf-clock"></span>
    <button id="sf-idle-btn" class="sf-topbar-btn" title="Скрыть экран. Вернуться — любое действие"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/></svg>Режим ожидания</button>
    <button id="sf-agent-room-btn" class="sf-topbar-btn" title="Комната агента" style="display:none"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" width="16" height="16"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>Комната агента</button>
    <button id="sf-about-btn" class="sf-topbar-btn" title="О программе" aria-label="О программе"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" width="16" height="16"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg></button>
  </div>
</div>
<div id="about-overlay" role="dialog" aria-modal="true" aria-label="О программе" style="display:none;position:fixed;inset:0;z-index:9500;background:rgba(0,0,0,.55);overflow-y:auto;padding:24px 16px"></div>

<div id="drawer-backdrop"></div>
<div id="drawer">
  <div class="drawer-head">
    <div class="drawer-logo">SW</div>
    <div class="drawer-user" id="drawer-user-name"></div>
  </div>
  <div class="drawer-items" id="drawer-items"></div>
  <div class="drawer-foot">
    <div id="drawer-status" style="font-size:11px;color:var(--text-2);margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid var(--border)">
      <div id="sf-version-drawer" style="margin-bottom:3px"></div>
      <div>Сервер: <span class="sf-dot gray" id="sf-dot-drawer">●</span> <span id="sf-status-drawer">—</span></div>
    </div>
    <button class="drawer-exit-btn" id="drawer-exit">Выйти</button>
  </div>
</div>

<div id="choice-screen">
  <div class="choice-card">
    <div class="choice-logo">SW</div>
    <h1 class="choice-title">SlimWay</h1>
    <p class="choice-sub">Выберите раздел</p>
    <p class="choice-greeting" id="choice-greeting">Выберите раздел</p>
    <div class="choice-btns">
      <!--FEED_CHOICE_BTN-->
      <button class="choice-btn" id="choice-schedule">
        <span class="choice-icon">${ICONS.schedule}</span>
        <span class="choice-label">Расписание</span>
      </button>
      <button class="choice-btn" id="choice-clients">
        <span class="choice-icon">${ICONS.clients}</span>
        <span class="choice-label">Клиенты</span>
      </button>
      <button class="choice-btn" id="choice-funnel">
        <span class="choice-icon">${ICONS.funnel}</span>
        <span class="choice-label">Воронка</span>
      </button>
      <!--CHATS_CHOICE_BTN-->
      <!--CASHIER_CHOICE_BTN-->
      <!--TASKS_CHOICE_BTN-->
      <!--BP_CHOICE_BTN-->
      <!--SKLAD_CHOICE_BTN-->
      <!--SERVICE_CHOICE_BTN-->
      <!--KVIZ_CHOICE_BTN-->
      <button class="choice-btn" id="choice-measure">
        <span class="choice-icon">${ICONS.measure}</span>
        <span class="choice-label">Замеры</span>
      </button>
      <!--REPORTS_CHOICE_BTN-->
      <!--DASHBOARDS_CHOICE_BTN-->
      <!--METRICS_CHOICE_BTN-->
      <!--SETTINGS_CHOICE_BTN-->
    </div>
  </div>
</div>

<div id="idle-screen" aria-hidden="true">
  <img id="idle-logo" src="/img/logonev.png" alt="SlimWay">
  <div id="idle-tagline">Делаем мир стройнее</div>
</div>

<div id="server-banner">Сервер перезапускается, подключаемся…</div>
<div id="shell-toast"></div>

<!-- Important FAB + panel -->
<button id="imp-fab" aria-label="Важное" title="Важное">
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" width="22" height="22"><circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>
  <span id="imp-fab-badge"></span>
</button>

<!-- Bell history modal -->
<div id="bell-hist-backdrop" style="display:none;position:fixed;inset:0;z-index:350;background:rgba(26,32,44,.4);backdrop-filter:blur(2px)"></div>
<div id="bell-hist-modal" style="display:none;position:fixed;inset:0;z-index:351;flex-direction:column;background:var(--bg);font-family:'Manrope',system-ui,sans-serif">
  <div style="height:52px;flex-shrink:0;display:flex;align-items:center;gap:10px;padding:0 16px;background:var(--surface);border-bottom:1px solid var(--border)">
    <span style="font-size:15px;font-weight:700;color:var(--text);flex:1">История уведомлений (30 дней)</span>
    <select id="bell-hist-kind" style="padding:5px 10px;border:1.5px solid var(--border);border-radius:8px;font-size:13px;font-family:inherit;background:var(--input-bg);color:var(--text);outline:none">
      <option value="">Все типы</option>
      <option value="refund_new">Возврат (новый)</option>
      <option value="refund_decided">Возврат (решение)</option>
      <option value="idea_status">Идея</option>
      <option value="post_important">Важное</option>
      <option value="post_comment">Комментарий</option>
      <option value="thanks">Благодарность</option>
      <option value="birthday">День рождения</option>
      <option value="system">Системное</option>
    </select>
    <button id="bell-hist-close" style="width:36px;height:36px;border-radius:8px;background:none;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;color:var(--text-2);font-size:20px" aria-label="Закрыть">✕</button>
  </div>
  <div id="bell-hist-list" style="flex:1;overflow-y:auto;padding:8px 0;max-width:720px;width:100%;margin:0 auto"></div>
  <div style="padding:12px 16px;text-align:center;flex-shrink:0">
    <button id="bell-hist-more" style="display:none;padding:8px 20px;border:1.5px solid var(--border);border-radius:8px;background:none;font-size:13px;cursor:pointer;font-family:inherit;color:var(--text)">Загрузить ещё</button>
  </div>
</div>

<!-- Search palette -->
<div id="sp-backdrop"></div>
<div id="sp-box" role="dialog" aria-label="Поиск">
  <div id="sp-head">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18" style="flex-shrink:0;color:var(--text-2)"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
    <input id="sp-input" type="search" placeholder="Поиск…" autocomplete="off" spellcheck="false">
    <button id="sp-close" aria-label="Закрыть">✕</button>
  </div>
  <div id="sp-chips">
    <button class="sp-chip active" data-type="">Все</button>
    <button class="sp-chip" data-type="clients">Клиенты</button>
    <button class="sp-chip" data-type="leads">Заявки</button>
    <button class="sp-chip" data-type="docs">Документы</button>
    <button class="sp-chip" data-type="tasks">Задачи</button>
    <button class="sp-chip" data-type="staff">Сотрудники</button>
    <button class="sp-chip" data-type="settings">Настройки</button>
    <button class="sp-chip" data-type="kb">База знаний</button>
  </div>
  <div id="sp-main">
    <div id="sp-results"></div>
    <div id="sp-preview"></div>
  </div>
</div>

<!-- База знаний -->
<div id="kb-overlay" style="display:none;position:fixed;inset:0;z-index:500;background:var(--overlay)"></div>
<div id="kb-popup" style="display:none;position:fixed;inset:0;z-index:501;display:none;flex-direction:column;background:var(--bg);font-family:'Manrope',system-ui,sans-serif">
  <div style="height:52px;flex-shrink:0;display:flex;align-items:center;gap:8px;padding:0 16px;background:var(--surface);border-bottom:1px solid var(--border)">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" width="20" height="20" style="color:var(--primary);flex-shrink:0"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
    <span style="font-size:16px;font-weight:700;color:var(--text);flex:1">База знаний</span>
    <input id="kb-search" type="search" placeholder="Поиск…" style="width:min(260px,40vw);padding:7px 12px;border:1.5px solid var(--border);border-radius:8px;font-size:14px;font-family:inherit;background:var(--input-bg);color:var(--text);outline:none" />
    <button id="kb-add-sec-btn" style="display:none;padding:5px 10px;background:none;border:1px solid var(--border);border-radius:7px;font-size:12px;cursor:pointer;color:var(--text);font-family:inherit;white-space:nowrap">+ Раздел</button>
    <button id="kb-close" style="width:36px;height:36px;border-radius:8px;background:none;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;color:var(--text-2);font-size:20px" aria-label="Закрыть">✕</button>
  </div>
  <div id="kb-tabs-bar" style="display:flex;flex-shrink:0;border-bottom:1px solid var(--border);padding:0 8px"></div>
  <div style="flex:1;display:flex;overflow:hidden">
    <div id="kb-nav" style="width:260px;flex-shrink:0;overflow-y:auto;border-right:1px solid var(--border);padding:8px 0"></div>
    <div style="flex:1;display:flex;flex-direction:column;overflow:hidden;min-width:0">
      <div id="kb-mobile-nav" style="padding:8px 12px;border-bottom:1px solid var(--border);flex-shrink:0">
        <select id="kb-nav-select" style="width:100%;padding:8px 12px;border:1.5px solid var(--border);border-radius:8px;font-size:16px;font-family:inherit;background:var(--input-bg);color:var(--text);outline:none"></select>
      </div>
      <div id="kb-content" style="flex:1;overflow-y:auto;padding:24px;max-width:800px;line-height:1.7;color:var(--text)"><p style="color:var(--text-2)">Выберите тему слева</p></div>
    </div>
  </div>
</div>

<script src="/shell-app.js"></script>
</body>
</html>`;

// ── 2FA pending tokens (in-memory, 5 min TTL) ────────────────────────────────

interface TotpPendingEntry {
  exp: number; userId: string; login: string; displayName: string;
  role: string; authVersion: number; secretEnc: string; ip: string; ua: string;
}
const totpPending = new Map<string, TotpPendingEntry>();

// Helper: create app_sessions row + makeToken + set cookie
async function _finishLogin(
  res: express.Response,
  userId: string,
  user: Record<string, unknown>,
  ip: string,
  ua: string,
): Promise<void> {
  await writeLoginLog(userId, String(user.login), true, null, ip, ua);
  await supabase.from('app_users').update({ last_login_at: new Date().toISOString() }).eq('id', userId);

  let sid: string | undefined;
  try {
    const { data: sess, error: sessErr } = await supabase.from('app_sessions')
      .insert({ user_id: userId, ip, user_agent: ua })
      .select('id').single();
    if (sessErr) console.error('app_sessions insert error:', sessErr.message);
    sid = (sess as Record<string, unknown>)?.id as string | undefined;
  } catch (e) { console.error('app_sessions insert exception:', e); }

  const token = makeToken({
    id:           userId,
    login:        String(user.login),
    display_name: String(user.display_name),
    role:         String(user.role),
    v:            Number(user.auth_version ?? 1),
    ...(sid ? { sid } : {}),
  });
  res.setHeader('Set-Cookie',
    `${COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_MAX_S}; Path=/`,
  );
  res.json({ ok: true, display_name: String(user.display_name) });
}

// ── Routes ───────────────────────────────────────────────────────────────────

export function mountShellRoutes(app: Application): void {

  app.get('/shell-app.js', (_req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(SHELL_APP_JS);
  });

  // Login page: redirect to / if already authed
  app.get('/login', (req, res) => {
    if (getSession(req)) { res.redirect(302, '/'); return; }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(LOGIN_HTML);
  });

  // Shell page: redirect to /login if not authed; inject display_name + permissions (SW_PERMS)
  app.get('/', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.redirect(302, '/login'); return; }
    const isAdmin = session.role === 'admin';

    // Fetch user theme + profile for ua-menu
    const { data: themeRow } = await supabase.from('app_users').select('ui_theme, full_name, position_id, ui_tabs_collapsed, ui_tips_enabled, photo_path, ui_prefs').eq('id', session.id).maybeSingle();
    const userTheme = (themeRow?.ui_theme as string) || 'light';
    // Build ua-menu identity block
    let positionName = '';
    if (themeRow?.position_id) {
      const { data: posRow } = await supabase.from('app_positions').select('name').eq('id', themeRow.position_id as string).maybeSingle();
      positionName = (posRow?.name as string) || '';
    }
    const displayFio = escapeHtml((themeRow?.full_name || session.display_name) as string);
    const roleLabel = isAdmin ? 'Разработчик' : (positionName || 'Сотрудник');
    const deptCodes = session.departments || [];
    const uaMenuName = `<div style="font-weight:700">${displayFio}</div><div style="font-size:11px;color:var(--text-2);margin-top:2px">${escapeHtml(roleLabel)}</div>${deptCodes.length > 0 ? `<div style="font-size:11px;color:var(--text-3);margin-top:2px">${escapeHtml(deptCodes.join(', ').toUpperCase())}</div>` : ''}`;
    const themeAttr  = userTheme === 'dark' ? ' data-theme="dark"' : '';
    const metaColor  = userTheme === 'dark' ? '#0a1a2e' : '#14699b';
    const initial    = escapeHtml((session.display_name || '?')[0].toUpperCase());
    const photoPath  = (themeRow as any)?.photo_path as string | null | undefined;
    const photoUrl   = photoPath ? await getShellPhotoUrl(session.id, photoPath) : null;
    const uaBtnInner = photoUrl
      ? `<img src="${escapeHtml(photoUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:50%">`
      : initial;

    // Build SW_PERMS: for admin — all keys edit/see_all; for others — their resolved perm map
    let swPerms: string;
    if (isAdmin) {
      const all: Record<string, { level: string; see_all: boolean }> = {};
      for (const block of PERM_CATALOG) {
        for (const row of block.rows) all[row.key] = { level: 'edit', see_all: Boolean(row.hasSeeAll) };
      }
      swPerms = JSON.stringify(all);
    } else {
      const out: Record<string, { level: string; see_all: boolean }> = {};
      for (const [k, pv] of Object.entries(session.perms)) out[k] = { level: pv.level, see_all: pv.see_all };
      swPerms = JSON.stringify(out);
    }

    // Build SW_ACCESS: v3 access map for client-side permission checks
    const swAccessMap: Record<string, Record<string, { scope: string }>> = {};
    if (isAdmin) {
      for (const [key, def] of Object.entries(ACCESS_CATALOG)) {
        swAccessMap[key] = {};
        for (const action of Object.keys(def.actions)) swAccessMap[key][action] = { scope: 'network' };
      }
    } else {
      for (const [item, actions] of Object.entries(session.access)) {
        swAccessMap[item] = {};
        for (const [action, val] of Object.entries(actions)) swAccessMap[item][action] = { scope: val.scope };
      }
    }
    const swAccess = JSON.stringify(swAccessMap);

    // Settings tab is visible to ALL users; inside the page, users without settings.* see only "Оформление"
    const reportsPane    = `<div class="pane hidden" id="reports-pane"></div>`;
    const settingsBtn    = `<button class="tab-btn" id="tab-btn-settings">${ICONS.settings}<span class="tab-label"> Настройки</span></button>`;
    const settingsPane   = '<div class="pane hidden" id="settings-pane"></div>';
    const settingsCh     = `<button class="choice-btn" id="choice-settings"><span class="choice-icon">${ICONS.settings}</span><span class="choice-label">Настройки</span></button>`;
    const tabsCollapsed  = !!(themeRow?.ui_tabs_collapsed);
    const tipsEnabled    = themeRow?.ui_tips_enabled !== false;
    const uiPrefs        = (themeRow?.ui_prefs as Record<string, unknown>) ?? {};
    const navMode        = (['tabs','panel','groups'].includes(uiPrefs.nav_mode as string) ? uiPrefs.nav_mode : 'panel') as string;
    const navMini        = !!(uiPrefs.nav_mini);
    const sideButtons    = !!(uiPrefs.side_buttons);
    const swNavPrefs     = JSON.stringify({ nav_mode: navMode, nav_mini: navMini, side_buttons: sideButtons });
    const appBg          = (['wave','dusk','lagoon'].includes(uiPrefs.app_bg as string) ? uiPrefs.app_bg : 'lagoon') as string;
    const collapseIcon   = tabsCollapsed
      ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" width="16" height="16"><path d="M11 17l-5-5 5-5"/><path d="M18 17l-5-5 5-5"/></svg>`
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" width="16" height="16"><path d="M13 17l5-5-5-5"/><path d="M6 17l5-5-5-5"/></svg>`;
    const collapseBtn    = `<button class="tab-btn tab-collapse-btn" id="tabs-collapse-btn" title="Свернуть / развернуть вкладки">${collapseIcon}</button>`;
    const hasImportant = isAdmin || can(session, 'shell.important', 'view');
    const hasSummary   = isAdmin || can(session, 'shell.summary', 'view');
    // Load branches for this user
    const activeBranchId = getActiveBranchId(session);
    const allowedBranchIds = getAllowedBranches(session);
    const { data: allBranchRows } = await (supabase.from('crm_branches') as any)
      .select('id, short_code, name, city, sort, is_active')
      .order('sort');
    const userBranches = ((allBranchRows || []) as any[])
      .filter((b: any) => {
        if (b.is_active === false) return false;
        if (allowedBranchIds === 'all') return true;
        return (allowedBranchIds as string[]).includes(b.id as string);
      })
      .map((b: any) => ({
        id: b.id as string,
        short_code: (b.short_code as string) ?? '',
        name: (b.name as string) ?? '',
        city: (b.city as string) ?? null,
        active: b.id === activeBranchId,
      }));
    const activeBranch = userBranches.find(b => b.active) ?? userBranches[0] ?? null;
    const swBranch = JSON.stringify({ active: activeBranch, branches: userBranches });

    // Settings sections visible to this user (filtered by permKey)
    const ALL_SETTINGS_SECTIONS = [
      { id: 'appearance', label: 'Оформление',        group: 'mine',     groupLabel: 'Моё' },
      { id: 'sounds',     label: 'Звуки',             group: 'mine',     groupLabel: 'Моё' },
      { id: 'summary',    label: 'Сводка',            group: 'mine',     groupLabel: 'Моё' },
      { id: 'security',   label: 'Безопасность',      group: 'mine',     groupLabel: 'Моё' },
      { id: 'vault',      label: 'Сейф',              group: 'mine',     groupLabel: 'Моё',    permKey: 'settings.vault' },
      { id: 'branch',     label: 'Филиал',            group: 'studio',   groupLabel: 'Студия', permKey: 'settings.branch' },
      { id: 'branches',   label: 'Филиалы (сеть)',    group: 'studio',   groupLabel: 'Студия', permKey: 'settings.branches' },
      { id: 'cities',     label: 'Города',            group: 'studio',   groupLabel: 'Студия', permKey: 'settings.cities' },
      { id: 'devices',    label: 'Аппараты',          group: 'studio',   groupLabel: 'Студия', permKey: 'settings.devices' },
      { id: 'classes',    label: 'Занятия и расписание', group: 'studio', groupLabel: 'Студия', permKey: 'settings.classes' },
      { id: 'tv',         label: 'ТВ-экран',          group: 'studio',   groupLabel: 'Студия', permKey: 'settings.tv' },
      { id: 'docs',       label: 'Документы',         group: 'studio',   groupLabel: 'Студия', permKey: 'settings.docs' },
      { id: 'abonements', label: 'Абонементы',        group: 'sell',     groupLabel: 'Что продаём', permKey: 'settings.abonements' },
      { id: 'services',   label: 'Услуги',            group: 'sell',     groupLabel: 'Что продаём', permKey: 'settings.services' },
      { id: 'promos',     label: 'Промокоды',         group: 'sell',     groupLabel: 'Что продаём', permKey: 'settings.promos' },
      { id: 'products',   label: 'Товары',            group: 'sell',     groupLabel: 'Что продаём', permKey: 'settings.products' },
      { id: 'expense-items', label: 'Статьи РКО и ПКО', group: 'sell',  groupLabel: 'Что продаём', permKey: 'settings.expense_items' },
      { id: 'suppliers',  label: 'Поставщики',        group: 'sell',     groupLabel: 'Что продаём', permKey: 'settings.suppliers' },
      { id: 'warehouses', label: 'Склады',            group: 'sell',     groupLabel: 'Что продаём', permKey: 'settings.sklad_warehouses' },
      { id: 'payments',   label: 'Виды оплаты',       group: 'money',    groupLabel: 'Деньги', permKey: 'settings.payments' },
      { id: 'finance',    label: 'Финансы',           group: 'money',    groupLabel: 'Деньги', permKey: 'settings.finance' },
      { id: 'kassa-passwords', label: 'Пароли кассы', group: 'money',    groupLabel: 'Деньги', permKey: 'settings.kassa_passwords' },
      { id: 'funnels',    label: 'Воронки CRM',       group: 'leads',    groupLabel: 'Заявки', permKey: 'settings.funnels' },
      { id: 'sources',    label: 'Рекламные источники', group: 'leads',  groupLabel: 'Заявки', permKey: 'settings.sources' },
      { id: 'lost-reasons', label: 'Причины отказа',  group: 'leads',    groupLabel: 'Заявки', permKey: 'settings.lost_reasons' },
      { id: 'lead-tags',  label: 'Теги заявок',       group: 'leads',    groupLabel: 'Заявки', permKey: 'settings.lead_tags' },
      { id: 'client-tags', label: 'Метки',            group: 'leads',    groupLabel: 'Заявки', permKey: 'settings.client_tags' },
      { id: 'task-types', label: 'Типы задач',        group: 'leads',    groupLabel: 'Заявки', permKey: 'settings.task_types' },
      { id: 'tasks',      label: 'Задачи (Канбан)',   group: 'leads',    groupLabel: 'Заявки', permKey: 'settings.tasks' },
      { id: 'lead-rules', label: 'Задачи по заявкам', group: 'leads',   groupLabel: 'Заявки', permKey: 'settings.funnels' },
      { id: 'scriptolog', label: 'Скриптолог',        group: 'leads',    groupLabel: 'Заявки', permKey: 'settings.scriptolog' },
      { id: 'automation', label: 'Правила воронок',   group: 'automate', groupLabel: 'Автоматизация', permKey: 'settings.automation' },
      { id: 'important',  label: 'Важное по отделам', group: 'automate', groupLabel: 'Автоматизация', permKey: 'settings.important' },
      { id: 'staff',      label: 'Сотрудники',        group: 'team',     groupLabel: 'Команда', permKey: 'settings.staff' },
      { id: 'org',        label: 'Структура компании', group: 'team',    groupLabel: 'Команда', permKey: 'settings.org' },
      { id: 'control-schedule', label: 'График смен', group: 'team',     groupLabel: 'Команда', permKey: 'settings.control_schedule' },
      { id: 'control',    label: 'Контроль менеджеров', group: 'team',   groupLabel: 'Команда', permKey: 'settings.control' },
      { id: 'control-lines', label: 'Линейки ролей',  group: 'team',     groupLabel: 'Команда', permKey: 'settings.control' },
      { id: 'control-devices', label: 'Дов. компьютеры', group: 'team',  groupLabel: 'Команда', permKey: 'settings.control_devices' },
      { id: 'fb-users',   label: 'Сопоставление FB',  group: 'data',     groupLabel: 'Связи и данные', permKey: 'settings.fb_users' },
      { id: 'fb-sync',    label: 'Синк с Fitbase',    group: 'data',     groupLabel: 'Связи и данные', permKey: 'settings.fb_sync' },
      { id: 'pbx',        label: 'АТС',               group: 'data',     groupLabel: 'Связи и данные', permKey: 'settings.pbx' },
      { id: 'service',    label: 'Данные InBody',      group: 'data',     groupLabel: 'Связи и данные', permKey: 'settings.service' },
      { id: 'aggregator', label: 'Агрегатор WhatsApp', group: 'data',    groupLabel: 'Связи и данные', permKey: 'settings.aggregator' },
      { id: 'bp-tools',   label: 'Инструменты БП',    group: 'data',     groupLabel: 'Связи и данные', permKey: 'settings.fb_sync' },
    ] as { id: string; label: string; group: string; groupLabel: string; permKey?: string }[];
    const visibleSections = ALL_SETTINGS_SECTIONS.filter(s => {
      if (!s.permKey) return true;
      if (isAdmin) return true;
      return !!(session.perms?.[s.permKey]);
    }).map(s => ({ id: s.id, label: s.label, group: s.group, groupLabel: s.groupLabel }));
    const swSections = JSON.stringify(visibleSections);

    const hasFeed  = isAdmin || can(session, 'feed.main', 'view');
    const hasIdeas = isAdmin || can(session, 'ideas.main', 'view');
    const permsScript    = `<script>window.SW_PERMS=${swPerms};window.SW_ACCESS=${swAccess};window.SW_USER_ID=${JSON.stringify(session.id)};window.SW_TABS_COLLAPSED=${tabsCollapsed};window.SW_TIPS_ENABLED=${tipsEnabled};window.SW_HAS_IMPORTANT=${hasImportant};window.SW_HAS_SUMMARY=${hasSummary};window.SW_HAS_IDEAS=${hasIdeas};window.SW_BRANCH=${swBranch};window.SW_SETTINGS_SECTIONS=${swSections};window.SW_NAV_PREFS=${swNavPrefs};window.SW_APP_BG=${JSON.stringify(appBg)};window.SW_IS_ADMIN=${isAdmin};</script>`;
    const hasCash  = isAdmin || canDo(session, 'kassa.window', 'view');

    const feedTabBtn    = hasFeed ? `<button class="tab-btn" id="tab-btn-feed">${ICONS.feed}<span class="tab-label"> Лента</span></button>` : '';
    const feedPane      = hasFeed ? `<div class="pane hidden" id="feed-pane"></div>` : '';
    const feedChoiceBtn = hasFeed ? `<button class="choice-btn" id="choice-feed"><span class="choice-icon">${ICONS.feed}</span><span class="choice-label">Лента</span></button>` : '';
    const ideasBtn  = hasIdeas  ? `<button id="ideas-btn" class="hdr-icon-btn" aria-label="Идеи" title="Идеи">${ICONS.ideas}</button>` : '';
    const summaryBtn = hasSummary ? `<button id="sum-btn" class="hdr-icon-btn" aria-label="Сводка" title="Сводка">${ICONS.summary}</button>` : '';
    const ideasPane = hasIdeas ? `<div class="pane hidden" id="ideas-pane"></div>` : '';
    const cashierTabBtn    = hasCash ? `<button class="tab-btn" id="tab-btn-cashier">${ICONS.cashier}<span class="tab-label"> Касса</span></button>` : '';
    const cashierPane      = hasCash ? `<div class="pane hidden" id="cashier-pane"></div>` : '';
    const cashierChoiceBtn = hasCash ? `<button class="choice-btn" id="choice-cashier"><span class="choice-icon">${ICONS.cashier}</span><span class="choice-label">Касса</span></button>` : '';
    const hasTasks = isAdmin || can(session, 'tasks.cards', 'view');
    const tasksTabBtn      = hasTasks ? `<button class="tab-btn" id="tab-btn-tasks">${ICONS.tasks}<span class="tab-label"> Задачи</span><span class="tbadge" id="badge-tab-tasks">0</span></button>` : '';
    const tasksPane        = hasTasks ? `<div class="pane hidden" id="tasks-pane"></div>` : '';
    const tasksChoiceBtn   = hasTasks ? `<button class="choice-btn" id="choice-tasks"><span class="cbadge" id="badge-choice-tasks">0</span><span class="choice-icon">${ICONS.tasks}</span><span class="choice-label">Задачи</span></button>` : '';

    const hasBp = isAdmin || can(session, 'bp.refunds', 'view') || can(session, 'bp.refunds_approve', 'view')
      || Object.keys(session.access).some(k => k.startsWith('bp.') && Object.values(session.access[k]).some(v => v.scope !== 'none'));
    const hasSklad = isAdmin || can(session, 'sklad.main', 'view')
      || Object.keys(session.access).some(k => k.startsWith('sklad.') && Object.values(session.access[k]).some(v => v.scope !== 'none'));
    const hasService = isAdmin || can(session, 'service.labels', 'view') || can(session, 'service.passport', 'view')
      || Object.keys(session.access).some(k => k.startsWith('service.') && Object.values(session.access[k]).some(v => v.scope !== 'none'));
    const bpTabBtn    = hasBp ? `<button class="tab-btn" id="tab-btn-bp">${ICONS.bp}<span class="tab-label"> Бизнес-процессы</span><span class="tbadge" id="badge-tab-bp">0</span></button>` : '';
    const bpPane      = hasBp ? `<div class="pane hidden" id="bp-pane"></div>` : '';
    const bpChoiceBtn = hasBp
      ? `<button class="choice-btn" id="choice-bp"><span class="cbadge" id="badge-choice-bp">0</span><span class="choice-icon">${ICONS.bp}</span><span class="choice-label">Бизнес-процессы</span></button>`
      : '';
    const skladTabBtn    = hasSklad ? `<button class="tab-btn" id="tab-btn-sklad">${ICONS.warehouse}<span class="tab-label"> Склад</span></button>` : '';
    const skladPane      = hasSklad ? `<div class="pane hidden" id="sklad-pane"></div>` : '';
    const skladChoiceBtn = hasSklad ? `<button class="choice-btn" id="choice-sklad"><span class="choice-icon">${ICONS.warehouse}</span><span class="choice-label">Склад</span></button>` : '';

    const serviceTabBtn    = hasService ? `<button class="tab-btn" id="tab-btn-service">${ICONS.service}<span class="tab-label"> Сервис</span><span class="tbadge" id="badge-tab-service">0</span></button>` : '';
    const servicePane      = hasService ? `<div class="pane hidden" id="service-pane"></div>` : '';
    const serviceChoiceBtn = hasService ? `<button class="choice-btn" id="choice-service"><span class="cbadge" id="badge-choice-service">0</span><span class="choice-icon">${ICONS.service}</span><span class="choice-label">Сервис</span></button>` : '';

    const kvizTabBtn     = KVIZ_TAB_VISIBLE ? `<button class="tab-btn" id="tab-btn-kviz">${ICONS.kviz}<span class="tab-label"> <span id="kviz-tab-text">Квалификация</span></span><span class="tbadge" id="badge-tab-kviz">0</span></button>` : '';
    const kvizPane       = KVIZ_TAB_VISIBLE ? `<div class="pane hidden" id="kviz-pane"></div>` : '';
    const kvizChoiceBtn  = KVIZ_TAB_VISIBLE ? `<button class="choice-btn" id="choice-kviz"><span class="cbadge" id="badge-choice-kviz">0</span><span class="choice-icon">${ICONS.kviz}</span><span class="choice-label">Квалификация</span></button>` : '';

    const hasDashboards = isAdmin || canDo(session, 'dashboards.main', 'view');
    const dashboardsTabBtn    = hasDashboards ? `<button class="tab-btn" id="tab-btn-dashboards">${ICONS.dashboards}<span class="tab-label"> Дашборды</span></button>` : '';
    const dashboardsPane      = hasDashboards ? `<div class="pane hidden" id="dashboards-pane"></div>` : '';
    const dashboardsChoiceBtn = hasDashboards ? `<button class="choice-btn" id="choice-dashboards"><span class="choice-icon">${ICONS.dashboards}</span><span class="choice-label">Дашборды</span></button>` : '';

    const hasChats    = isAdmin || can(session, 'chats.main', 'view');
    const chatsTabBtn    = hasChats ? `<button class="tab-btn" id="tab-btn-chats">${ICONS.chats}<span class="tab-label"> Чаты</span><span class="tbadge" id="badge-tab-chats">0</span></button>` : '';
    const chatsPane      = hasChats ? `<div class="pane hidden" id="chats-pane"></div>` : '';
    const chatsChoiceBtn = hasChats
      ? `<button class="choice-btn" id="choice-chats"><span class="cbadge" id="badge-choice-chats">0</span><span class="choice-icon">${ICONS.chats}</span><span class="choice-label">Чаты</span></button>`
      : '';

    const html = SHELL_HTML
      .replace('<!--SHELL_THEME-->', themeAttr)
      .replace('<!--META_COLOR-->', metaColor)
      .replace('<!--UA_INITIAL-->', initial)
      .replace('<!--INITIAL-->', uaBtnInner)
      .replace('<!--DNAME-->', uaMenuName)
      .replace('<!--REPORTS_TAB_BTN-->', `<button class="tab-btn" id="tab-btn-reports">${ICONS.reports}<span class="tab-label"> Отчёты</span></button>`)
      .replace('<!--REPORTS_PANE-->', reportsPane)
      .replace('<!--REPORTS_CHOICE_BTN-->', `<button class="choice-btn" id="choice-reports"><span class="choice-icon">${ICONS.reports}</span><span class="choice-label">Отчёты</span></button>`)
      .replace('<!--DASHBOARDS_TAB_BTN-->', dashboardsTabBtn)
      .replace('<!--DASHBOARDS_PANE-->', dashboardsPane)
      .replace('<!--DASHBOARDS_CHOICE_BTN-->', dashboardsChoiceBtn)
      .replace('<!--FEED_TAB_BTN-->',       feedTabBtn)
      .replace('<!--FEED_PANE-->',          feedPane)
      .replace('<!--FEED_CHOICE_BTN-->',   feedChoiceBtn)
      .replace('<!--IDEAS_BTN-->',          ideasBtn)
      .replace('<!--SUMMARY_BTN-->',        summaryBtn)
      .replace('<!--IDEAS_PANE-->',         ideasPane)
      .replace('<!--METRICS_TAB_BTN-->', '')
      .replace('<!--METRICS_PANE-->', '')
      .replace('<!--METRICS_CHOICE_BTN-->', '')
      .replace('<!--CHATS_TAB_BTN-->',     chatsTabBtn)
      .replace('<!--CHATS_PANE-->',        chatsPane)
      .replace('<!--CASHIER_TAB_BTN-->',   cashierTabBtn)
      .replace('<!--CASHIER_PANE-->',      cashierPane)
      .replace('<!--CASHIER_CHOICE_BTN-->', cashierChoiceBtn)
      .replace('<!--CHATS_CHOICE_BTN-->',  chatsChoiceBtn)
      .replace('<!--TASKS_TAB_BTN-->',     tasksTabBtn)
      .replace('<!--TASKS_PANE-->',        tasksPane)
      .replace('<!--TASKS_CHOICE_BTN-->',  tasksChoiceBtn)
      .replace('<!--BP_TAB_BTN-->',        bpTabBtn)
      .replace('<!--BP_PANE-->',           bpPane)
      .replace('<!--BP_CHOICE_BTN-->',     bpChoiceBtn)
      .replace('<!--SKLAD_TAB_BTN-->',     skladTabBtn)
      .replace('<!--SKLAD_PANE-->',        skladPane)
      .replace('<!--SKLAD_CHOICE_BTN-->',  skladChoiceBtn)
      .replace('<!--SERVICE_TAB_BTN-->',   serviceTabBtn)
      .replace('<!--SERVICE_PANE-->',      servicePane)
      .replace('<!--SERVICE_CHOICE_BTN-->', serviceChoiceBtn)
      .replace('<!--KVIZ_TAB_BTN-->',      kvizTabBtn)
      .replace('<!--KVIZ_PANE-->',         kvizPane)
      .replace('<!--KVIZ_CHOICE_BTN-->',   kvizChoiceBtn)
      .replace('<!--SETTINGS_TAB_BTN-->', settingsBtn)
      .replace('<!--SETTINGS_PANE-->', settingsPane)
      .replace('<!--SETTINGS_CHOICE_BTN-->', settingsCh)
      .replace('<!--TABS_COLLAPSE_BTN-->', collapseBtn)
      .replace('<!--TABS_COLLAPSED_CLASS-->', tabsCollapsed ? ' collapsed' : '')
      .replace('<script src="/shell-app.js"></script>', `${permsScript}<script src="/shell-app.js?v=${_buildNum}"></script>`)
      .replace('href="/ui/tokens.css"', `href="/ui/tokens.css?v=${_buildNum}"`)
      .replace('src="/ui/ui.js"', `src="/ui/ui.js?v=${_buildNum}"`)
      .replace('src="/ui/tips.js"', `src="/ui/tips.js?v=${_buildNum}"`)
      .replace('src="/ui/sounds.js"', `src="/ui/sounds.js?v=${_buildNum}"`);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.send(html);
  });

  // GET /api/me
  app.get('/api/me', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    res.json({
      login: session.login,
      display_name: session.display_name,
      role: session.role,
      perms: session.perms,
      departments: session.departments,
      head_of: session.head_of,
      branches: session.branches,
      units: session.units ?? [],
    });
  });

  // POST /api/login
  app.post('/api/login', async (req, res) => {
    const ip    = String(req.ip || req.socket.remoteAddress || '');
    const ua    = String(req.headers['user-agent'] || '');
    const login = String((req.body as Record<string, unknown>)?.login || '').trim().toLowerCase();
    const pw    = String((req.body as Record<string, unknown>)?.password || '');

    if (!login) { res.status(400).json({ error: 'Login required' }); return; }

    const rate = await checkLoginRate(login, ip);
    if (!rate.ok) { res.status(429).json({ error: 'Too many attempts', wait_min: rate.waitMin }); return; }

    try {
      const { data, error } = await supabase.rpc('app_check_login', { p_login: login, p_password: pw });
      const user = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
      if (error || !user?.id) {
        await writeLoginLog(null, login, false, error?.message || 'invalid credentials', ip, ua);
        res.status(401).json({ error: 'Invalid credentials' }); return;
      }
      const userId = String(user.id);
      const { data: profile } = await supabase
        .from('app_users')
        .select('is_active, fired_at, totp_enabled, totp_secret_enc')
        .eq('id', userId)
        .maybeSingle();
      if (!profile?.is_active) {
        await writeLoginLog(userId, login, false, 'account inactive', ip, ua);
        res.status(401).json({ error: 'Вход закрыт: обратитесь к руководителю' }); return;
      }
      if (profile?.fired_at) {
        await writeLoginLog(userId, login, false, 'account fired', ip, ua);
        res.status(401).json({ error: 'Invalid credentials' }); return;
      }

      // 2FA check
      if (profile?.totp_enabled && profile?.totp_secret_enc) {
        const pendingToken = crypto.randomBytes(16).toString('hex');
        totpPending.set(pendingToken, {
          exp: Date.now() + 5 * 60 * 1000,
          userId, login: String(user.login), displayName: String(user.display_name),
          role: String(user.role), authVersion: Number(user.auth_version ?? 1),
          secretEnc: String(profile.totp_secret_enc), ip, ua,
        });
        await writeLoginLog(userId, login, true, null, ip, ua);
        res.json({ needs_2fa: true, totp_token: pendingToken });
        return;
      }

      await _finishLogin(res, userId, user, ip, ua);
    } catch (e) {
      await writeLoginLog(null, login, false, String(e), ip, ua);
      res.status(500).json({ error: String(e) });
    }
  });

  // POST /api/login/2fa — second step when totp_enabled
  app.post('/api/login/2fa', async (req, res) => {
    const { totp_token, code } = req.body as Record<string, unknown>;
    const pending = totpPending.get(String(totp_token || ''));
    if (!pending || Date.now() > pending.exp) {
      totpPending.delete(String(totp_token || ''));
      res.status(401).json({ error: 'Код устарел, войдите снова' }); return;
    }
    const rate = await checkLoginRate(pending.login, pending.ip);
    if (!rate.ok) { res.status(429).json({ error: 'Too many attempts', wait_min: rate.waitMin }); return; }

    const secret = decryptTotp(pending.secretEnc);
    if (!secret) { res.status(500).json({ error: 'Ошибка конфигурации 2FA' }); return; }

    // Dynamic import so server starts even if otplib is not yet installed
    let isValid = false;
    try {
      const otplib = await import('otplib');
      const result = otplib.verifySync({ token: String(code || ''), secret, strategy: 'totp', epochTolerance: 30 });
      isValid = (result as { valid?: boolean })?.valid === true;
    } catch {
      res.status(500).json({ error: 'otplib не установлен — выполните npm install otplib' }); return;
    }

    if (!isValid) {
      await writeLoginLog(pending.userId, pending.login, false, '2fa_wrong_code', pending.ip, pending.ua);
      res.status(401).json({ error: 'Неверный код' }); return;
    }
    totpPending.delete(String(totp_token));
    await _finishLogin(res, pending.userId, {
      login: pending.login, display_name: pending.displayName,
      role: pending.role, auth_version: pending.authVersion,
    }, pending.ip, pending.ua);
  });

  // ── Password reset / invite page ─────────────────────────────────────────

  app.get('/reset', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.send(RESET_HTML);
  });

  // POST /api/reset/check { token } — verify link before showing form
  app.post('/api/reset/check', async (req, res) => {
    const ip = String(req.ip || req.socket?.remoteAddress || '');
    if (!_consumeRL(_resetIpRL, ip, 20)) { res.status(429).json({ error: 'Слишком много запросов' }); return; }
    const { token } = req.body as Record<string, string>;
    if (!token) { res.status(400).json({ error: 'Токен обязателен' }); return; }
    const result = await checkResetToken(token);
    if ('error' in result) { res.status(400).json({ error: result.error }); return; }
    res.json({ ok: true, login: result.login });
  });

  // POST /api/reset { token, password } — set new password
  app.post('/api/reset', async (req, res) => {
    const ip = String(req.ip || req.socket?.remoteAddress || '');
    if (!_consumeRL(_resetIpRL, ip, 20)) { res.status(429).json({ error: 'Слишком много запросов' }); return; }
    const { token, password } = req.body as Record<string, string>;
    if (!token || !password) { res.status(400).json({ error: 'Токен и пароль обязательны' }); return; }
    if (password.length < 8) { res.status(400).json({ error: 'Пароль минимум 8 символов' }); return; }

    // Verify token is valid before redeeming (to get login for password check)
    const check = await checkResetToken(token);
    if ('error' in check) { res.status(400).json({ error: check.error }); return; }
    if (password === check.login) { res.status(400).json({ error: 'Пароль не должен совпадать с логином' }); return; }

    // Atomic redeem
    const redeem = await redeemResetToken(token);
    if ('error' in redeem) { res.status(400).json({ error: redeem.error }); return; }

    // Set password via RPC
    const { error: pwErr } = await supabase.rpc('app_set_password', { p_user_id: redeem.userId, p_password: password });
    if (pwErr) {
      // Undo redeem
      await supabase.from('app_auth_codes').update({ used_at: null }).eq('id', redeem.codeId);
      if (pwErr.message.includes('password_too_short')) { res.status(400).json({ error: 'Пароль минимум 6 символов' }); return; }
      res.status(500).json({ error: 'Не удалось установить пароль' }); return;
    }

    // Revoke all sessions
    const now = new Date().toISOString();
    await supabase.from('app_sessions')
      .update({ revoked_at: now, revoked_by: 'password_reset', revoke_reason: 'password_reset' })
      .eq('user_id', redeem.userId).is('revoked_at', null);
    const { data: uv } = await supabase.from('app_users').select('auth_version').eq('id', redeem.userId).maybeSingle();
    await supabase.from('app_users').update({ auth_version: ((uv?.auth_version as number) || 1) + 1 }).eq('id', redeem.userId);
    const { invalidateUserCache } = await import('./auth');
    invalidateUserCache(redeem.userId);

    await writeAuditLog({ entity_type: 'app_users', entity_id: redeem.userId, action: 'password_set_via_link', actor: 'self', details: { ip } });
    res.json({ ok: true });
  });

  // POST /api/forgot-password { login_or_email } — always same response
  app.post('/api/forgot-password', async (req, res) => {
    const ip = String(req.ip || req.socket?.remoteAddress || '');
    if (!_consumeRL(_forgotIpRL, ip, 10)) { res.status(429).json({ error: 'Слишком много запросов' }); return; }
    const { login_or_email } = req.body as Record<string, string>;
    // Always same response, send email async after responding
    res.json({ ok: true, message: 'Если такой сотрудник есть и почта подтверждена, мы отправили письмо' });
    if (!login_or_email?.trim()) return;
    if (!await checkSql224A()) return;
    const q = login_or_email.trim().toLowerCase();
    const { data: user } = await supabase.from('app_users')
      .select('id, login, display_name, email, email_verified_at, is_active, fired_at')
      .or(`login.eq.${q},email.ilike.${q}`)
      .maybeSingle();
    if (!user || !user.email_verified_at || !user.is_active || user.fired_at) return;
    if (!checkStaffRL(user.id as string, 5)) return;
    if (!checkIpRL(ip, 10)) return;
    const result = await createResetToken(user.id as string, user.email as string, 'password_reset', user.id as string, (user.display_name || user.login) as string, ip);
    if ('error' in result) return;
    const link = `${env.PUBLIC_BASE_URL}/reset#${result.token}`;
    const mailResult = await sendAuthMail(
      user.email as string,
      'Сброс пароля — SlimWay',
      `<p>Поступил запрос на сброс пароля для аккаунта <b>${user.login}</b>.</p><p><a href="${link}">Задать новый пароль</a></p><p>Ссылка действует 30 минут. Если это не вы, сообщите руководителю.</p>`,
      `Поступил запрос на сброс пароля для аккаунта ${user.login}. Перейдите по ссылке для изменения пароля. Ссылка действует 30 минут. Если это не вы — сообщите руководителю.`,
    );
    await markCodeSent(result.id, 'ok' in mailResult);
    await writeAuditLog({ entity_type: 'app_users', entity_id: user.id as string, action: 'password_reset_sent', actor: 'forgot-password', details: { email: maskEmail(user.email as string), ip, sent: 'ok' in mailResult } });
  });

  // POST /kviz/api/me/email { email } — request email verification
  app.post('/kviz/api/me/email', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!await checkSql224A()) { res.status(503).json({ error: 'Выполните SQL-224-A' }); return; }
    const { email } = req.body as Record<string, string>;
    if (!email?.trim()) { res.status(400).json({ error: 'Укажите почту' }); return; }
    const e = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) { res.status(400).json({ error: 'Неверный формат почты' }); return; }
    // Check uniqueness (verified emails only)
    const { data: dup } = await supabase.from('app_users')
      .select('id').neq('id', session.id)
      .ilike('email', e).not('email_verified_at', 'is', null).maybeSingle();
    if (dup) { res.status(409).json({ error: 'Эта почта уже подтверждена у другого сотрудника' }); return; }
    const result = await createEmailVerifyCode(session.id, e, session.display_name, String(req.ip || ''));
    if ('error' in result) { res.status(400).json({ error: result.error }); return; }
    // Save unconfirmed email to user record
    await supabase.from('app_users').update({ email: e }).eq('id', session.id);
    const mailResult = await sendAuthMail(
      e,
      'Код подтверждения почты — SlimWay',
      `<p>Ваш код подтверждения: <b>${result.code}</b></p><p>Действует 15 минут.</p>`,
      `Ваш код подтверждения: ${result.code}. Действует 15 минут.`,
    );
    await markCodeSent(result.id, 'ok' in mailResult, 'error' in mailResult ? mailResult.error : undefined);
    if (!('ok' in mailResult)) { res.status(500).json({ error: `Не удалось отправить письмо: ${mailResult.error}` }); return; }
    await writeAuditLog({ entity_type: 'app_users', entity_id: session.id, action: 'email_verify_requested', actor: session.display_name, details: { email: maskEmail(e) } });
    res.json({ ok: true });
  });

  // POST /kviz/api/me/email/confirm { code } — confirm email code
  app.post('/kviz/api/me/email/confirm', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!await checkSql224A()) { res.status(503).json({ error: 'Выполните SQL-224-A' }); return; }
    const { code } = req.body as Record<string, string>;
    if (!code?.trim()) { res.status(400).json({ error: 'Введите код' }); return; }
    const result = await verifyEmailCode(session.id, code.trim());
    if ('error' in result) { res.status(400).json({ error: result.error }); return; }
    // Check if old verified email existed — notify it
    const { data: oldUser } = await supabase.from('app_users').select('email, email_verified_at').eq('id', session.id).maybeSingle();
    const oldEmail = oldUser?.email_verified_at ? oldUser.email as string | null : null;
    // Set confirmed
    await supabase.from('app_users').update({ email: result.email, email_verified_at: new Date().toISOString() }).eq('id', session.id);
    if (oldEmail && oldEmail !== result.email) {
      await sendAuthMail(oldEmail, 'Почта для входа изменена — SlimWay',
        `<p>Почта для входа в SlimWay была изменена. Если это не вы, сообщите руководителю.</p>`,
        'Почта для входа в SlimWay была изменена. Если это не вы, сообщите руководителю.');
    }
    await writeAuditLog({ entity_type: 'app_users', entity_id: session.id, action: 'email_verified', actor: session.display_name, details: { email: maskEmail(result.email) } });
    res.json({ ok: true, email: result.email });
  });

  // GET /kviz/api/me/email — get current email info
  app.get('/kviz/api/me/email', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { data: user } = await supabase.from('app_users').select('email, email_verified_at').eq('id', session.id).maybeSingle();
    res.json({ email: user?.email ?? null, email_verified_at: user?.email_verified_at ?? null });
  });

  // POST /kviz/api/vault/mail-test — admin: test email sending
  app.post('/kviz/api/vault/mail-test', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session || session.role !== 'admin') { res.status(403).json({ error: 'Только для Разработчика' }); return; }
    const { data: me } = await supabase.from('app_users').select('email, email_verified_at').eq('id', session.id).maybeSingle();
    const to = (me?.email_verified_at && me?.email) ? me.email as string : env.ALERT_EMAIL;
    const result = await sendAuthMail(to, 'Тест почты — SlimWay', '<p>Это тестовое письмо. Почта работает.</p>', 'Это тестовое письмо. Почта работает.');
    if ('ok' in result) {
      res.json({ ok: true, via: (env.MAIL_RELAY_URL ? 'проверено' : 'smtp'), to });
    } else {
      res.status(500).json({ error: result.error, via: 'failed' });
    }
  });

  // ── TOTP setup (personal, all users) ─────────────────────────────────────

  // GET /kviz/api/me/totp/setup — generate QR (not saved yet)
  app.get('/kviz/api/me/totp/setup', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { env: cfgEnv } = await import('../config');
    if (!cfgEnv.TOTP_ENC_KEY) { res.status(503).json({ error: 'TOTP_ENC_KEY не задан — 2FA недоступна' }); return; }
    try {
      const otplib = await import('otplib');
      const secret = otplib.generateSecret();
      const otpauthUrl = otplib.generateURI({ label: session.login, issuer: 'SlimWay', secret, strategy: 'totp' });
      const QRCode = await import('qrcode');
      const qrDataUrl = await QRCode.default.toDataURL(otpauthUrl);
      res.json({ secret, qrDataUrl, otpauthUrl });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // POST /kviz/api/me/totp/enable — verify code and save secret
  app.post('/kviz/api/me/totp/enable', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { secret, code } = req.body as Record<string, unknown>;
    if (!secret || !code) { res.status(400).json({ error: 'secret и code обязательны' }); return; }
    try {
      const otplib = await import('otplib');
      const result = otplib.verifySync({ token: String(code), secret: String(secret), strategy: 'totp', epochTolerance: 30 });
      if (!(result as { valid?: boolean })?.valid) {
        res.status(400).json({ error: 'Неверный код — проверьте время на устройстве' }); return;
      }
      const secretEnc = encryptTotp(String(secret));
      await supabase.from('app_users').update({ totp_secret_enc: secretEnc, totp_enabled: true, totp_enabled_at: new Date().toISOString() }).eq('id', session.id);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // POST /kviz/api/me/totp/disable — verify current code and clear
  app.post('/kviz/api/me/totp/disable', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { code } = req.body as Record<string, unknown>;
    if (!code) { res.status(400).json({ error: 'code обязателен' }); return; }
    const { data: u } = await supabase.from('app_users').select('totp_secret_enc,totp_enabled').eq('id', session.id).maybeSingle();
    if (!u?.totp_enabled || !u?.totp_secret_enc) { res.status(400).json({ error: '2FA не включена' }); return; }
    const secret = decryptTotp(String(u.totp_secret_enc));
    if (!secret) { res.status(500).json({ error: 'Ошибка расшифровки секрета' }); return; }
    try {
      const otplib = await import('otplib');
      const result = otplib.verifySync({ token: String(code), secret, strategy: 'totp', epochTolerance: 30 });
      if (!(result as { valid?: boolean })?.valid) {
        res.status(400).json({ error: 'Неверный код' }); return;
      }
    } catch (e) { res.status(500).json({ error: String(e) }); return; }
    await supabase.from('app_users').update({ totp_secret_enc: null, totp_enabled: false, totp_enabled_at: null }).eq('id', session.id);
    res.json({ ok: true });
  });

  // GET /kviz/api/me/totp/status — is 2FA enabled for current user
  app.get('/kviz/api/me/totp/status', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { data: u } = await supabase.from('app_users').select('totp_enabled,totp_enabled_at').eq('id', session.id).maybeSingle();
    res.json({ totp_enabled: Boolean(u?.totp_enabled), totp_enabled_at: u?.totp_enabled_at ?? null, has_key: Boolean((await import('../config')).env.TOTP_ENC_KEY) });
  });

  // Admin 2FA reset for any user (staff settings)
  app.post('/kviz/api/staff/:id/2fa/reset', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session || session.role !== 'admin') { res.status(403).json({ error: 'Только для администратора' }); return; }
    const { id } = req.params;
    await supabase.from('app_users').update({ totp_secret_enc: null, totp_enabled: false, totp_enabled_at: null }).eq('id', id);
    await supabase.from('app_sessions').update({ revoked_at: new Date().toISOString(), revoked_by: session.login, revoke_reason: '2fa_reset' }).eq('user_id', id).is('revoked_at', null);
    const { data: u } = await supabase.from('app_users').select('auth_version').eq('id', id).maybeSingle();
    if (u) await supabase.from('app_users').update({ auth_version: ((u.auth_version as number) || 1) + 1 }).eq('id', id);
    const { invalidateUserCache } = await import('./auth');
    invalidateUserCache(id);
    res.json({ ok: true });
  });

  // POST /api/logout
  app.post('/api/logout', async (req, res) => {
    const base = getSession(req);
    if (base?.sid) {
      try {
        await supabase.from('app_sessions')
          .update({ revoked_at: new Date().toISOString(), revoked_by: base.login, revoke_reason: 'logout' })
          .eq('id', base.sid);
      } catch {}
    }
    res.setHeader('Set-Cookie', [
      `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Path=/`,
      `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Max-Age=0; Path=/`,
      `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Path=/window`,
      `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Path=/kviz`,
    ]);
    res.json({ ok: true });
  });

  // POST /kviz/api/logout — React app logout (same cookie clearing + session revoke)
  app.post('/kviz/api/logout', async (req, res) => {
    const base = getSession(req);
    if (base?.sid) {
      try {
        await supabase.from('app_sessions')
          .update({ revoked_at: new Date().toISOString(), revoked_by: base.login, revoke_reason: 'logout' })
          .eq('id', base.sid);
      } catch {}
    }
    res.setHeader('Set-Cookie', [
      `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Path=/`,
      `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Max-Age=0; Path=/`,
      `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Path=/window`,
      `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Path=/kviz`,
    ]);
    res.json({ ok: true });
  });

  // ── Announcement ─────────────────────────────────────────────────────────────

  interface AnnouncementData {
    on: boolean; text: string; tone: 'info' | 'warn' | 'urgent';
    until: string | null; updated_by: string; updated_at: string;
  }

  function announcementActive(d: AnnouncementData): boolean {
    if (!d.on) return false;
    if (d.until && new Date(d.until) < new Date()) return false;
    return true;
  }

  app.get('/kviz/api/announcement', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (isStaging) {
      res.json({ on: true, text: 'ТЕСТОВЫЙ СЕРВЕР — данные не настоящие', tone: 'warn', until: null });
      return;
    }
    const { data } = await supabase.from('app_system_flags')
      .select('value').eq('key', 'ui.announcement').maybeSingle();
    if (!data) { res.json(null); return; }
    try {
      const d = JSON.parse(String((data as any).value)) as AnnouncementData;
      res.json(announcementActive(d) ? d : null);
    } catch { res.json(null); }
  });

  app.put('/kviz/api/announcement', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (session.role !== 'admin') { res.status(403).json({ error: 'Только для администратора' }); return; }
    const b = req.body as Record<string, unknown>;
    const on   = Boolean(b.on);
    const text = String(b.text ?? '').trim().slice(0, 500);
    const tone = ['info', 'warn', 'urgent'].includes(String(b.tone)) ? String(b.tone) as AnnouncementData['tone'] : 'info';
    const until = b.until ? String(b.until) : null;
    if (on && !text) { res.status(400).json({ error: 'Текст объявления обязателен' }); return; }

    // Read previous value for audit
    const { data: prev } = await supabase.from('app_system_flags').select('value').eq('key', 'ui.announcement').maybeSingle();
    const prevText = prev ? (() => { try { return JSON.parse(String((prev as any).value)).text; } catch { return ''; } })() : '';

    const payload: AnnouncementData = { on, text, tone, until, updated_by: session.display_name, updated_at: new Date().toISOString() };
    await supabase.from('app_system_flags').upsert({ key: 'ui.announcement', value: JSON.stringify(payload) }, { onConflict: 'key' });
    await writeAuditLog({ entity_type: 'announcement', entity_id: 'ui.announcement', action: on ? 'enable' : 'disable', actor: session.display_name, details: { prev_text: prevText, new_text: text } });
    emitLive({ topic: 'announcement.changed' });
    res.json({ ok: true });
  });
}
