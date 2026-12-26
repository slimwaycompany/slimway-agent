import express, { Application } from 'express';
import crypto from 'crypto';
import bcryptjs from 'bcryptjs';
import nodemailer from 'nodemailer';
import { env } from '../config';
import { supabase, activateAz5, restoreSupabase } from '../db/supabase';
import { invalidateUserCache } from './auth';
import { checkSql224A, createResetToken, markCodeSent, maskEmail } from '../core/authCodes';
import { sendAuthMail } from '../core/mail';
import { parseUserAgent, escapeHtml } from '../core/parseUserAgent';
import { online } from '../core/presence';

// ── System mode flags — source of truth is app_system_flags table ───────────
// Safe defaults: start with everything off; DB poll fills actual state within seconds.

let _maintenance = false;
let _az5 = env.SYS_AZ5;         // AZ5 stays on env — it cuts DB access, can't use DB
let _pz1 = false;
let _pz1Salt = crypto.randomBytes(16).toString('hex');
let _flagsLastRead: Date | null = null;

// Detect stale env vars (SYS_MAINTENANCE / SYS_PZ1 are now in DB; warn once at startup)
const _staleEnvs: string[] = [];
if (process.env.SYS_MAINTENANCE !== undefined) {
  _staleEnvs.push('SYS_MAINTENANCE');
  console.warn('[vault-flags] Устаревшая переменная SYS_MAINTENANCE — удалите на Render, флаг теперь в базе');
}
if (process.env.SYS_PZ1 !== undefined) {
  _staleEnvs.push('SYS_PZ1');
  console.warn('[vault-flags] Устаревшая переменная SYS_PZ1 — удалите на Render, флаг теперь в базе');
}

async function loadFlagsFromDb(): Promise<void> {
  try {
    const { data, error } = await supabase
      .from('app_system_flags')
      .select('key,enabled');
    if (error) throw error;
    for (const row of (data || []) as Array<{ key: string; enabled: boolean }>) {
      if (row.key === 'maintenance') _maintenance = row.enabled;
      if (row.key === 'pz1') {
        const wasActive = _pz1;
        _pz1 = row.enabled;
        // fresh mask salt each time PZ1 activates
        if (!wasActive && row.enabled) _pz1Salt = crypto.randomBytes(16).toString('hex');
      }
    }
    _flagsLastRead = new Date();
  } catch (e) {
    console.warn('[vault-flags] Ошибка чтения флагов из базы, используется последнее известное состояние:', e);
  }
}

async function setFlagInDb(key: 'maintenance' | 'pz1', enabled: boolean, actor = 'vault'): Promise<string | null> {
  const { error } = await supabase.from('app_system_flags')
    .update({ enabled, changed_by: actor, changed_at: new Date().toISOString() })
    .eq('key', key);
  return error ? error.message : null;
}

export function isMaintenance(): boolean { return _maintenance; }
export function isAz5Mode(): boolean { return _az5; }
export function isPz1(): boolean { return _pz1; }

// ── Vault token system (in-memory, 15-min TTL) ───────────────────────────────

const VAULT_TTL_MS = 15 * 60 * 1000;
const vaultTokens = new Map<string, number>(); // token → expiry

function issueVaultToken(): string {
  const now = Date.now();
  for (const [t, exp] of vaultTokens) if (now > exp) vaultTokens.delete(t);
  const token = crypto.randomBytes(32).toString('hex');
  vaultTokens.set(token, now + VAULT_TTL_MS);
  return token;
}

function checkVaultToken(req: express.Request): boolean {
  const h = (req.headers['x-vault-token'] as string | undefined) || '';
  const exp = vaultTokens.get(h);
  if (!exp) return false;
  if (Date.now() > exp) { vaultTokens.delete(h); return false; }
  return true;
}

function requireVaultToken(req: express.Request, res: express.Response): boolean {
  if (checkVaultToken(req)) return true;
  res.status(401).json({ error: 'Требуется авторизация в сейфе' });
  return false;
}

// ── Vault lockout (5 fails → 30 min) ────────────────────────────────────────

const MAX_VAULT_FAILS = 5;
const VAULT_LOCKOUT_MS = 30 * 60 * 1000;
const vaultFailMap = new Map<string, { count: number; lockedUntil?: number }>();

function checkVaultLockout(ip: string): { locked: boolean; waitMin: number } {
  const e = vaultFailMap.get(ip);
  if (!e?.lockedUntil || Date.now() >= e.lockedUntil) return { locked: false, waitMin: 0 };
  return { locked: true, waitMin: Math.ceil((e.lockedUntil - Date.now()) / 60000) };
}

function recordVaultFail(ip: string): boolean {
  const e = vaultFailMap.get(ip) ?? { count: 0 };
  e.count += 1;
  vaultFailMap.set(ip, e);
  if (e.count >= MAX_VAULT_FAILS) {
    e.lockedUntil = Date.now() + VAULT_LOCKOUT_MS;
    e.count = 0;
    return true; // just locked
  }
  return false;
}

async function sendVaultLockoutAlert(ip: string): Promise<void> {
  if (!env.SMTP_USER || !env.SMTP_PASS || !env.ALERT_EMAIL) return;
  try {
    const t = nodemailer.createTransport({ service: 'gmail', auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } });
    await t.sendMail({
      from: env.SMTP_USER, to: env.ALERT_EMAIL,
      subject: '[SlimWay] Блокировка сейфа',
      text: `Заблокирован доступ к сейфу с IP ${ip} после ${MAX_VAULT_FAILS} неверных попыток. Блок на 30 мин.`,
    });
  } catch {}
}

// ── Render API helpers ────────────────────────────────────────────────────────

async function renderSetEnv(key: string, value: string): Promise<boolean> {
  if (!env.RENDER_API_KEY || !env.RENDER_SERVICE_ID) return false;
  try {
    const r = await fetch(`https://api.render.com/v1/services/${env.RENDER_SERVICE_ID}/env-vars/${key}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${env.RENDER_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ value }),
    });
    return r.ok;
  } catch { return false; }
}

async function renderDeleteEnv(key: string): Promise<boolean> {
  if (!env.RENDER_API_KEY || !env.RENDER_SERVICE_ID) return false;
  try {
    const r = await fetch(`https://api.render.com/v1/services/${env.RENDER_SERVICE_ID}/env-vars/${key}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${env.RENDER_API_KEY}` },
    });
    return r.ok;
  } catch { return false; }
}

// ── AES-256-GCM for SB_VAULT (scrypt key derivation from vault password) ─────

export function encryptSbVault(url: string, key: string, password: string): string {
  const salt = crypto.randomBytes(16);
  const aesKey = crypto.scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify({ url, key }), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([salt, iv, tag, enc]).toString('base64');
}

export function decryptSbVault(vaultEnv: string, password: string): { url: string; key: string } | null {
  try {
    const buf = Buffer.from(vaultEnv, 'base64');
    const salt = buf.subarray(0, 16);
    const iv = buf.subarray(16, 28);
    const tag = buf.subarray(28, 44);
    const enc = buf.subarray(44);
    const aesKey = crypto.scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
    const d = crypto.createDecipheriv('aes-256-gcm', aesKey, iv);
    d.setAuthTag(tag);
    const plain = d.update(enc, undefined, 'utf8') + d.final('utf8');
    return JSON.parse(plain) as { url: string; key: string };
  } catch { return null; }
}

// ── TOTP encryption (AES-256-GCM, key from TOTP_ENC_KEY env) ─────────────────

export function encryptTotp(secret: string): string {
  if (!env.TOTP_ENC_KEY) throw new Error('TOTP_ENC_KEY не задан');
  const key = Buffer.from(env.TOTP_ENC_KEY, 'hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

export function decryptTotp(enc: string): string | null {
  if (!env.TOTP_ENC_KEY) return null;
  try {
    const buf = Buffer.from(enc, 'base64');
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const data = buf.subarray(28);
    const key = Buffer.from(env.TOTP_ENC_KEY, 'hex');
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
    d.setAuthTag(tag);
    return d.update(data, undefined, 'utf8') + d.final('utf8');
  } catch { return null; }
}

// ── PZ1 masking middleware ────────────────────────────────────────────────────

const FAKE_NAMES = ['Аружан','Гульнара','Дильнар','Айгерим','Алтынай','Мадина','Динара','Зарина','Акмарал','Айнур','Асель','Бибигуль'];
const FAKE_SURNAMES = ['Сейткали','Аханов','Нурланова','Бекова','Алтынбекова','Жаксыбекова','Мусаева','Смагулова','Касымова','Дюсенова'];

function hashForMask(value: string, salt: string): number {
  return crypto.createHash('sha256').update(value + salt).digest().readUInt32BE(0);
}
function maskName(v: string, s: string): string {
  if (!v) return v;
  const h = hashForMask(v, s);
  return FAKE_NAMES[h % FAKE_NAMES.length] + ' ' + FAKE_SURNAMES[(h >>> 8) % FAKE_SURNAMES.length];
}
function maskPhone(v: string, s: string): string {
  if (!v) return v;
  const h = hashForMask(v, s);
  const d = String(h % 10000000).padStart(7, '0');
  if (v.startsWith('+7')) return '+7700' + d;
  return '7700' + d;
}
function maskNumber(v: number, s: string): number {
  const h = hashForMask(String(Math.round(v)), s);
  return Math.round(v * (0.7 + (h % 60) / 100));
}
function maskText(_v: string, _s: string): string { return '***'; }

const NAME_FIELDS    = new Set(['full_name','first_name','last_name','surname']);
const PHONE_FIELDS   = new Set(['phone','phone_digits']);
const PERSONAL_FIELDS = new Set(['iin','email','address','instagram','tiktok']);
const TEXT_FIELDS    = new Set(['note','comment','important_note']);
const MONEY_FIELDS   = new Set(['amount','total','price','budget','paid_cash','paid_cashless','paid_bonus','paid_deposit','opening_cash','counted_cash']);
const BODY_FIELDS    = new Set(['weight','height','bmi','fat_pct','muscle_mass','water_pct','visceral_fat','bone_mass']);
// Fields whose value is data about an employee/system, not a client — do NOT mask
const NO_MASK        = new Set(['display_name','created_by','actor','cashier','responsible','author','login','role','revoked_by']);

function maskValue(key: string, value: unknown, salt: string): unknown {
  if (value === null || value === undefined || NO_MASK.has(key)) return value;
  if (NAME_FIELDS.has(key) && typeof value === 'string') return maskName(value, salt);
  if (key === 'name' && typeof value === 'string' && /[а-яёА-ЯЁ]{2,}/.test(value) && value.includes(' ')) return maskName(value, salt);
  if (PHONE_FIELDS.has(key) && typeof value === 'string') return maskPhone(value, salt);
  if (PERSONAL_FIELDS.has(key) && typeof value === 'string') return key === 'email' ? 'masked@example.com' : maskText(value, salt);
  if (TEXT_FIELDS.has(key) && typeof value === 'string') return maskText(value, salt);
  if (MONEY_FIELDS.has(key) && typeof value === 'number') return maskNumber(value, salt);
  if (BODY_FIELDS.has(key) && typeof value === 'number') return maskNumber(value, salt);
  return value;
}

function maskObject(obj: unknown, salt: string): unknown {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(i => maskObject(i, salt));
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    result[k] = typeof v === 'object' && v !== null ? maskObject(v, salt) : maskValue(k, v, salt);
  }
  return result;
}

export function buildPz1Middleware(): express.RequestHandler {
  return (req, res, next) => {
    if (!_pz1) return next();
    const p = req.path;
    const isVault = p.startsWith('/kviz/api/vault');
    const isAuth = p === '/api/login' || p === '/api/logout' || p === '/kviz/api/logout' || p === '/api/login/2fa';
    // Block writes (except vault, auth)
    if (!isVault && !isAuth && ['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      res.status(423).json({ error: 'Режим только чтения (ПЗ1)' }); return;
    }
    // Wrap res.json for reads
    if (!isVault) {
      const orig = res.json.bind(res) as (body?: unknown) => express.Response;
      (res as unknown as Record<string, unknown>).json = (body: unknown) => orig(maskObject(body, _pz1Salt));
    }
    next();
  };
}

export function buildMaintenanceMiddleware(): express.RequestHandler {
  return (req, res, next) => {
    if (!_maintenance) return next();
    const p = req.path;
    if (p === '/health' || p === '/health/deep') return next();
    if (env.VAULT_PATH && p === `/${env.VAULT_PATH}`) return next();
    if (p.startsWith('/kviz/api/vault')) return next();
    if (p.startsWith('/run/')) { res.json({ status: 'skipped', skipped: 'maintenance' }); return; }
    if (p === '/api/login' || p === '/api/logout' || p === '/kviz/api/logout') return next();
    res.status(503).json({ error: 'Сервер недоступен. Ведутся технические работы.' });
  };
}

// ── Vault audit log ───────────────────────────────────────────────────────────

async function vaultLog(action: string, details: Record<string, unknown> = {}): Promise<void> {
  console.log(`[vault] ${action}`, details);
  try {
    await supabase.from('crm_audit_log').insert({ entity_type: 'vault', entity_id: 'vault', action, actor: 'vault', details });
  } catch {}
}

// ── Helper: bump auth_version for a user ─────────────────────────────────────

async function bumpAuthVersion(userId: string): Promise<void> {
  const { data } = await supabase.from('app_users').select('auth_version').eq('id', userId).maybeSingle();
  const v = ((data?.auth_version as number) || 1) + 1;
  await supabase.from('app_users').update({ auth_version: v }).eq('id', userId);
  invalidateUserCache(userId);
}

// ── Vault HTML page (live link) ───────────────────────────────────────────────

const VAULT_PAGE_HTML = `<!DOCTYPE html>
<html lang="ru">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Сейф — SlimWay</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Manrope',system-ui,sans-serif;background:#0f1117;color:#e8eaf6;min-height:100dvh;padding:16px}
.card{max-width:520px;margin:40px auto;background:#1a1d2e;border-radius:16px;padding:28px;border:1px solid rgba(255,255,255,.08)}
h1{font-size:20px;font-weight:700;margin-bottom:4px}
.sub{font-size:13px;color:#9095a0;margin-bottom:24px}
input{width:100%;padding:11px 14px;background:rgba(255,255,255,.07);border:1.5px solid rgba(255,255,255,.12);border-radius:10px;color:#e8eaf6;font-size:16px;font-family:inherit;outline:none;margin-bottom:12px}
input:focus{border-color:#02BDB6}
.btn{padding:11px 20px;border:none;border-radius:10px;background:#02BDB6;color:#fff;font-size:14px;font-weight:600;font-family:inherit;cursor:pointer;width:100%}
.btn:disabled{opacity:.5;cursor:not-allowed}
.btn-sm{width:auto;font-size:13px;padding:7px 14px;margin-right:8px}
.btn-danger{background:#e53e3e}
.btn-warn{background:#d97706}
.err{color:#fc8181;font-size:13px;margin-top:8px}
.ok{color:#68d391;font-size:13px;margin-top:8px}
.section{margin-top:20px;border-top:1px solid rgba(255,255,255,.06);padding-top:20px}
.row{display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.04)}
.badge{padding:2px 8px;border-radius:6px;font-size:12px;font-weight:600}
.badge-on{background:#2d6a4f;color:#74c69d}
.badge-off{background:#3d2d2d;color:#fc8181}
.tabs{display:flex;gap:8px;margin-bottom:20px;flex-wrap:wrap}
.tab{padding:7px 14px;border:1px solid rgba(255,255,255,.12);border-radius:8px;background:none;color:#9095a0;font-size:13px;font-weight:600;font-family:inherit;cursor:pointer}
.tab.active{background:#02BDB6;border-color:#02BDB6;color:#fff}
#msg{font-size:13px;margin-top:12px}
table{width:100%;border-collapse:collapse;font-size:12px;margin-top:8px}
th{text-align:left;color:#9095a0;padding:4px 8px;border-bottom:1px solid rgba(255,255,255,.08)}
td{padding:5px 8px;border-bottom:1px solid rgba(255,255,255,.04);vertical-align:top}
</style></head>
<body>
<div class="card">
  <h1>🔒 Сейф</h1>
  <p class="sub">SlimWay — Экстренный доступ</p>
  <div id="auth-block">
    <input type="password" id="vpw" placeholder="Пароль сейфа" autocomplete="current-password">
    <button class="btn" id="auth-btn">Войти</button>
    <div class="err" id="auth-err"></div>
  </div>
  <div id="vault-ui" style="display:none">
    <div class="tabs">
      <button class="tab active" onclick="showTab('status')">Статус</button>
      <button class="tab" onclick="showTab('sessions')">Сессии</button>
      <button class="tab" onclick="showTab('actions')">Действия</button>
    </div>
    <div id="tab-status">
      <div id="status-block"></div>
    </div>
    <div id="tab-sessions" style="display:none">
      <div id="sessions-block"></div>
    </div>
    <div id="tab-actions" style="display:none">
      <div class="section">
        <b>Разлогинить всех</b>
        <p style="font-size:12px;color:#9095a0;margin:6px 0 10px">Завершает все сессии и сбрасывает токены.</p>
        <button class="btn btn-sm btn-warn" onclick="logoutAll()">Разлогинить всех</button>
      </div>
    </div>
    <div class="err" id="msg"></div>
  </div>
</div>
<script>
var vaultToken='';
function api(method,path,body){
  return fetch('/kviz/api/vault/'+path,{method:method,headers:{'Content-Type':'application/json','x-vault-token':vaultToken},body:body?JSON.stringify(body):undefined})
    .then(function(r){return r.json().then(function(d){return{ok:r.ok,d:d}})});
}
document.getElementById('auth-btn').onclick=function(){
  var pw=document.getElementById('vpw').value;
  document.getElementById('auth-err').textContent='';
  document.getElementById('auth-btn').disabled=true;
  fetch('/kviz/api/vault/auth',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:pw})})
    .then(function(r){return r.json().then(function(d){return{ok:r.ok,d:d}})})
    .then(function(v){
      if(v.ok){vaultToken=v.d.token;document.getElementById('auth-block').style.display='none';document.getElementById('vault-ui').style.display='block';loadStatus();}
      else{document.getElementById('auth-err').textContent=v.d.error||'Ошибка';document.getElementById('auth-btn').disabled=false;}
    }).catch(function(){document.getElementById('auth-err').textContent='Нет связи';document.getElementById('auth-btn').disabled=false;});
};
document.getElementById('vpw').addEventListener('keydown',function(e){if(e.key==='Enter')document.getElementById('auth-btn').click();});
function showTab(t){
  ['status','sessions','actions'].forEach(function(id){
    document.getElementById('tab-'+id).style.display=id===t?'block':'none';
  });
  document.querySelectorAll('.tab').forEach(function(el,i){
    el.classList.toggle('active',['status','sessions','actions'][i]===t);
  });
  if(t==='sessions')loadSessions();
}
function loadStatus(){
  api('GET','status').then(function(v){
    if(!v.ok){document.getElementById('status-block').innerHTML='<p class="err">'+v.d.error+'</p>';return;}
    var s=v.d;
    document.getElementById('status-block').innerHTML=
      '<div class="row"><span>Обслуживание</span><span class="badge '+(s.maintenance?'badge-on':'badge-off')+'">'+(s.maintenance?'ВКЛ':'ВЫКЛ')+'</span></div>'+
      '<div class="row"><span>АЗ5</span><span class="badge '+(s.az5?'badge-on':'badge-off')+'">'+(s.az5?'АКТИВЕН':'ВЫКЛ')+'</span></div>'+
      '<div class="row"><span>ПЗ1</span><span class="badge '+(s.pz1?'badge-on':'badge-off')+'">'+(s.pz1?'ВКЛ':'ВЫКЛ')+'</span></div>'+
      '<div class="row"><span>Render API (АЗ5)</span><span class="badge '+(s.has_render_api?'badge-on':'badge-off')+'">'+(s.has_render_api?'настроен':'не настроен')+'</span></div>'+
      (s.flags_last_read?'<div class="row"><span>Флаги из базы</span><span style="font-size:12px;color:#9095a0">'+new Date(s.flags_last_read).toLocaleTimeString('ru-RU')+'</span></div>':'')+
      (s.stale_envs&&s.stale_envs.length?'<div style="margin-top:8px;padding:8px;background:rgba(251,211,141,.1);border-radius:8px;font-size:12px;color:#fbd38d">⚠️ Удалите на Render: '+s.stale_envs.join(', ')+'</div>':'')+
      '<div style="margin-top:16px;display:flex;flex-wrap:wrap;gap:8px">'+
      '<button class="btn btn-sm '+(s.maintenance?'btn-danger':'btn-warn')+'" onclick="toggleMode(\'maintenance\','+(s.maintenance?'false':'true')+')">'+(s.maintenance?'Запустить сервер':'Остановить сервер')+'</button>'+
      (s.az5?'<button class="btn btn-sm" onclick="showAz5Restore()">Восстановить АЗ5</button>':'<button class="btn btn-sm btn-danger" onclick="showAz5Enable()">АЗ5</button>')+
      '<button class="btn btn-sm '+(s.pz1?'btn-danger':'btn-warn')+'" onclick="toggleMode(\'pz1\','+(s.pz1?'false':'true')+')">'+(s.pz1?'Снять ПЗ1':'Включить ПЗ1')+'</button>'+
      '</div>'+
      (s.az5?'<div id="az5-restore-block" style="display:none;margin-top:16px"><p style="font-size:13px;color:#fbd38d;margin-bottom:8px">Введите пароль сейфа для расшифровки и восстановления базы данных.</p><input type="password" id="az5-vault-pw" placeholder="Пароль сейфа" style="max-width:280px"><button class="btn btn-sm" onclick="doAz5Restore()">Восстановить</button></div>':'');
  });
}
function toggleMode(mode,enable){
  var path=mode+'/'+(enable?'enable':'disable');
  api('POST',path).then(function(v){
    if(v.ok){loadStatus();}else{document.getElementById('msg').textContent=v.d.error||'Ошибка';}
  });
}
function showAz5Enable(){
  var c=prompt('Введите АЗ5 для подтверждения');if(c!=='АЗ5')return;
  var pw=prompt('Введите пароль сейфа (для шифрования ключей базы)');if(!pw)return;
  api('POST','az5/enable',{confirm_word:'АЗ5',vault_password:pw}).then(function(v){
    if(v.ok){
      var m=document.getElementById('msg');
      if(v.d.warning){m.className='err';m.textContent=v.d.warning;}else{m.className='ok';m.textContent='АЗ5 активирован';}
      loadStatus();
    }else{document.getElementById('msg').textContent=v.d.error||'Ошибка';}
  });
}
function showAz5Restore(){document.getElementById('az5-restore-block').style.display='block';}
function doAz5Restore(){
  var pw=document.getElementById('az5-vault-pw').value;
  api('POST','az5/restore',{vault_password:pw}).then(function(v){
    var m=document.getElementById('msg');
    if(v.ok){
      m.className=v.d.warning?'err':'ok';
      m.textContent=v.d.warning||'Связь восстановлена';
      loadStatus();
    }else{m.className='err';m.textContent=v.d.error||'Ошибка';}
  });
}
function loadSessions(){
  api('GET','sessions').then(function(v){
    if(!v.ok){document.getElementById('sessions-block').innerHTML='<p class="err">'+v.d.error+'</p>';return;}
    var rows=(v.d||[]);
    if(!rows.length){document.getElementById('sessions-block').innerHTML='<p style="color:#9095a0;font-size:13px;margin-top:8px">Нет активных сессий за 30 дней</p>';return;}
    // group by user_id; online users first
    var byUser={};
    rows.forEach(function(s){var uid=s.user_id;if(!byUser[uid])byUser[uid]={user:s.app_users||{},online:s.online,sessions:[]};byUser[uid].sessions.push(s);});
    var groups=Object.values(byUser).sort(function(a,b){return (b.online?1:0)-(a.online?1:0)||(a.user.display_name||a.user.login||'').localeCompare(b.user.display_name||b.user.login||'');});
    var html='';
    groups.forEach(function(g){
      var uid=g.sessions[0].user_id;
      var name=g.user.display_name||g.user.login||'—';
      var dot=g.online?'<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#22c55e;margin-right:5px"></span>':'';
      html+='<div style="margin-bottom:14px"><div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px"><strong>'+dot+name+'</strong><button class="btn btn-sm btn-danger" style="padding:2px 8px;font-size:11px" onclick="revokeUser(\''+uid+'\')">Завершить все</button></div>';
      html+='<table style="width:100%"><tr><th>Устройство</th><th>Вход</th><th>Был</th><th>IP</th><th></th></tr>';
      g.sessions.forEach(function(s){
        html+='<tr><td>'+s.device+'</td><td>'+new Date(s.created_at).toLocaleDateString('ru-RU')+'</td><td>'+new Date(s.last_seen_at).toLocaleString('ru-RU')+'</td><td>'+(s.ip||'—')+'</td><td><button class="btn btn-sm btn-danger" style="padding:2px 6px;font-size:11px" onclick="revokeSession(\''+s.id+'\')">×</button></td></tr>';
      });
      html+='</table></div>';
    });
    document.getElementById('sessions-block').innerHTML=html;
  });
}
function revokeSession(id){
  api('DELETE','sessions/'+id).then(function(v){if(v.ok)loadSessions();else alert(v.d.error);});
}
function revokeUser(uid){
  api('POST','sessions/revoke-user/'+uid,{}).then(function(v){if(v.ok)loadSessions();else alert(v.d.error);});
}
function logoutAll(){
  if(!confirm('Разлогинить всех сотрудников?'))return;
  api('POST','logout-all',{except_me:false}).then(function(v){
    document.getElementById('msg').className=v.ok?'ok':'err';
    document.getElementById('msg').textContent=v.ok?'Выполнено':(v.d.error||'Ошибка');
  });
}
</script>
</body>
</html>`;

// ── Mount vault routes ────────────────────────────────────────────────────────

export function mountVaultRoutes(app: Application): void {
  // body parser for all vault API routes — mounted here because vault routes are
  // registered before the global express.json() in index.ts
  app.use('/kviz/api/vault', express.json({ limit: '100kb' }));

  // helper: wraps async handlers so uncaught errors always produce a JSON response
  const wrap = (fn: (req: express.Request, res: express.Response) => Promise<void>): express.RequestHandler =>
    async (req, res) => {
      try { await fn(req, res); }
      catch (e) { console.error('[vault]', e); if (!res.headersSent) res.status(500).json({ error: 'Ошибка сервера сейфа' }); }
    };

  // Load flags from DB at startup and poll every 10 s so all replicas stay in sync
  loadFlagsFromDb().catch(() => {});
  setInterval(() => loadFlagsFromDb().catch(() => {}), 10_000);

  // Live link vault page — works always, including maintenance and AZ5
  if (env.VAULT_PATH) {
    app.get(`/${env.VAULT_PATH}`, (_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(VAULT_PAGE_HTML);
    });
  } else {
    console.warn('[vault] VAULT_PATH не задан — живая ссылка сейфа недоступна');
  }

  if (!env.ADMIN_VAULT_PASSWORD_HASH) {
    console.warn('[vault] ADMIN_VAULT_PASSWORD_HASH не задан — сейф недоступен');
  }

  // POST /kviz/api/vault/auth
  app.post('/kviz/api/vault/auth', wrap(async (req, res) => {
    if (!env.ADMIN_VAULT_PASSWORD_HASH) {
      res.status(503).json({ error: 'Сейф не настроен (нет ADMIN_VAULT_PASSWORD_HASH)' }); return;
    }
    const ip = String(req.ip || req.socket.remoteAddress || '');
    const lock = checkVaultLockout(ip);
    if (lock.locked) {
      res.status(429).json({ error: `Слишком много попыток. Подождите ${lock.waitMin} мин.` }); return;
    }
    const { password } = req.body as Record<string, unknown>;
    if (!password || typeof password !== 'string') {
      res.status(400).json({ error: 'Пароль обязателен' }); return;
    }
    const ok = await bcryptjs.compare(password, env.ADMIN_VAULT_PASSWORD_HASH);
    if (!ok) {
      const justLocked = recordVaultFail(ip);
      if (justLocked) { sendVaultLockoutAlert(ip).catch(() => {}); res.status(429).json({ error: 'Доступ заблокирован на 30 минут' }); return; }
      res.status(401).json({ error: 'Неверный пароль' }); return;
    }
    vaultFailMap.delete(ip);
    const token = issueVaultToken();
    await vaultLog('vault_auth', { ip });
    res.json({ token });
  }));

  // GET /kviz/api/vault/status
  app.get('/kviz/api/vault/status', (req, res) => {
    if (!requireVaultToken(req, res)) return;
    res.json({
      maintenance: _maintenance, az5: _az5, pz1: _pz1,
      has_render_api: Boolean(env.RENDER_API_KEY && env.RENDER_SERVICE_ID),
      has_totp: Boolean(env.TOTP_ENC_KEY),
      flags_source: 'db',
      flags_last_read: _flagsLastRead?.toISOString() ?? null,
      stale_envs: _staleEnvs,
    });
  });

  // ── Sessions ──────────────────────────────────────────────────────────────

  app.get('/kviz/api/vault/sessions', wrap(async (req, res) => {
    if (!requireVaultToken(req, res)) return;
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const { data: sessions, error: se } = await supabase
      .from('app_sessions')
      .select('id,user_id,created_at,last_seen_at,ip,user_agent,revoked_at,revoked_by')
      .gte('last_seen_at', since)
      .is('revoked_at', null)
      .order('last_seen_at', { ascending: false })
      .limit(200);
    if (se) { res.status(500).json({ error: se.message }); return; }
    if (!sessions || sessions.length === 0) { res.json([]); return; }
    // Fetch user details separately (no FK between app_sessions.user_id and app_users)
    const userIds = [...new Set((sessions as { user_id: string }[]).map(s => s.user_id))];
    const { data: users, error: ue } = await supabase
      .from('app_users')
      .select('id,login,display_name,role')
      .in('id', userIds);
    if (ue) { res.status(500).json({ error: ue.message }); return; }
    const userMap = Object.fromEntries((users || []).map((u: Record<string, unknown>) => [u.id as string, u]));
    // Merge: expose no session token; user fields attached as app_users
    const result = (sessions as Record<string, unknown>[]).map(s => ({
      ...s,
      app_users: userMap[s.user_id as string] ?? null,
      online: online(s.user_id as string),
      device: parseUserAgent(String(s.user_agent ?? '')),
    }));
    res.json(result);
  }));

  app.delete('/kviz/api/vault/sessions/:id', wrap(async (req, res) => {
    if (!requireVaultToken(req, res)) return;
    const { id } = req.params;
    const { error } = await supabase.from('app_sessions')
      .update({ revoked_at: new Date().toISOString(), revoked_by: 'vault', revoke_reason: 'manual' })
      .eq('id', id).is('revoked_at', null);
    if (error) { res.status(500).json({ error: error.message }); return; }
    await vaultLog('revoke_session', { session_id: id });
    res.json({ ok: true });
  }));

  app.post('/kviz/api/vault/sessions/revoke-user/:userId', wrap(async (req, res) => {
    if (!requireVaultToken(req, res)) return;
    const { userId } = req.params;
    await supabase.from('app_sessions')
      .update({ revoked_at: new Date().toISOString(), revoked_by: 'vault', revoke_reason: 'manual' })
      .eq('user_id', userId).is('revoked_at', null);
    await bumpAuthVersion(userId);
    await vaultLog('revoke_user_sessions', { user_id: userId });
    res.json({ ok: true });
  }));

  // ── Logout all ────────────────────────────────────────────────────────────

  app.post('/kviz/api/vault/logout-all', wrap(async (req, res) => {
    if (!requireVaultToken(req, res)) return;
    const { except_me, actor_id } = req.body as Record<string, unknown>;
    const now = new Date().toISOString();
    const { data: users } = await supabase.from('app_users').select('id').eq('is_active', true);
    for (const u of users || []) {
      if (except_me && u.id === actor_id) continue;
      await supabase.from('app_sessions')
        .update({ revoked_at: now, revoked_by: 'vault', revoke_reason: 'logout_all' })
        .eq('user_id', u.id as string).is('revoked_at', null);
      await bumpAuthVersion(u.id as string);
    }
    await vaultLog('logout_all', { except_me: Boolean(except_me) });
    res.json({ ok: true });
  }));

  // ── Mass invite links (replaces mass password reset) ─────────────────────

  app.post('/kviz/api/vault/mass-invite', wrap(async (req, res) => {
    if (!requireVaultToken(req, res)) return;
    if (!await checkSql224A()) { res.status(503).json({ error: 'Выполните SQL-224-A' }); return; }
    const { confirm, actor_id, actor_name } = req.body as Record<string, unknown>;
    if (confirm !== 'ПРИГЛАСИТЬ') {
      res.status(400).json({ error: 'Введите слово ПРИГЛАСИТЬ для подтверждения' }); return;
    }
    const { data: users, error: ue } = await supabase
      .from('app_users').select('id, login, display_name, email, email_verified_at').eq('is_active', true).is('fired_at', null);
    if (ue) { res.status(500).json({ error: ue.message }); return; }

    const actorName = String(actor_name || actor_id || 'vault');
    const sent: string[] = [];
    const failed: { login: string; error: string }[] = [];
    for (const u of users || []) {
      if (!u.email_verified_at || !u.email) continue;
      const result = await createResetToken(u.id as string, u.email as string, 'password_reset', String(actor_id || ''), actorName, 'vault');
      if ('error' in result) { failed.push({ login: u.login as string, error: result.error }); continue; }
      const link = `${env.PUBLIC_BASE_URL}/reset#${result.token}`;
      const mailResult = await sendAuthMail(u.email as string, 'Ссылка для входа — SlimWay',
        `<p>${actorName} отправил вам новую ссылку для входа в SlimWay.</p><p><a href="${link}">Задать пароль</a></p><p>Ссылка действует 30 минут.</p>`,
        `${actorName} отправил вам новую ссылку для входа. Перейдите для установки пароля. Ссылка действует 30 минут.`);
      await markCodeSent(result.id, 'ok' in mailResult, 'error' in mailResult ? mailResult.error : undefined);
      if ('ok' in mailResult) sent.push(maskEmail(u.email as string));
      else failed.push({ login: u.login as string, error: 'error' in mailResult ? mailResult.error : 'unknown' });
    }
    await vaultLog('mass_invite', { sent: sent.length, failed: failed.length });
    res.json({ ok: true, sent: sent.length, failed });
  }));

  // ── Password snapshots ────────────────────────────────────────────────────

  app.get('/kviz/api/vault/password-snapshots', wrap(async (req, res) => {
    if (!requireVaultToken(req, res)) return;
    const { data, error } = await supabase.from('app_password_snapshots')
      .select('id,created_at,created_by,reason,restored_at,restored_by,data')
      .order('created_at', { ascending: false }).limit(50);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json((data || []).map(s => ({
      id: s.id, created_at: s.created_at, created_by: s.created_by, reason: s.reason,
      restored_at: s.restored_at, restored_by: s.restored_by,
      count: Array.isArray(s.data) ? (s.data as unknown[]).length : 0,
    })));
  }));

  app.post('/kviz/api/vault/password-snapshots/:id/restore', wrap(async (req, res) => {
    if (!requireVaultToken(req, res)) return;
    const { id } = req.params;
    const { actor_name } = req.body as Record<string, unknown>;
    const { data: snap, error: se } = await supabase.from('app_password_snapshots')
      .select('data').eq('id', id).single();
    if (se || !snap) { res.status(404).json({ error: 'Снимок не найден' }); return; }
    const entries = (snap.data as Array<{ user_id: string; hash: string }>) || [];
    const errors: { user_id: string; error: string }[] = [];
    for (const e of entries) {
      const { error: ue } = await supabase.from('app_users').update({ password_hash: e.hash }).eq('id', e.user_id);
      if (ue) { errors.push({ user_id: e.user_id, error: ue.message }); continue; }
      await bumpAuthVersion(e.user_id);
    }
    await supabase.from('app_password_snapshots')
      .update({ restored_at: new Date().toISOString(), restored_by: String(actor_name || 'vault') }).eq('id', id);
    await vaultLog('restore_passwords', { snapshot_id: id, errors: errors.length });
    res.json({ ok: true, errors });
  }));

  // ── Maintenance mode ──────────────────────────────────────────────────────

  app.post('/kviz/api/vault/maintenance/enable', wrap(async (req, res) => {
    if (!requireVaultToken(req, res)) return;
    const dbErr = await setFlagInDb('maintenance', true);
    if (dbErr) { res.status(500).json({ error: 'Не удалось включить режим обслуживания: ' + dbErr }); return; }
    _maintenance = true;                // apply immediately in this process
    await loadFlagsFromDb();            // confirm actual DB state
    await vaultLog('maintenance_enable', {});
    res.json({ ok: true, maintenance: _maintenance });
  }));

  app.post('/kviz/api/vault/maintenance/disable', wrap(async (req, res) => {
    if (!requireVaultToken(req, res)) return;
    const dbErr = await setFlagInDb('maintenance', false);
    if (dbErr) { res.status(500).json({ error: 'Не удалось выключить режим обслуживания: ' + dbErr }); return; }
    _maintenance = false;
    await loadFlagsFromDb();
    await vaultLog('maintenance_disable', {});
    res.json({ ok: true, maintenance: _maintenance });
  }));

  // ── AZ5 ───────────────────────────────────────────────────────────────────

  app.post('/kviz/api/vault/az5/enable', wrap(async (req, res) => {
    if (!requireVaultToken(req, res)) return;
    const { confirm_word, vault_password } = req.body as Record<string, unknown>;
    if (confirm_word !== 'АЗ5') { res.status(400).json({ error: 'Введите АЗ5 для подтверждения' }); return; }
    if (!vault_password || typeof vault_password !== 'string') {
      res.status(400).json({ error: 'Требуется пароль сейфа для шифрования' }); return;
    }
    if (!env.ADMIN_VAULT_PASSWORD_HASH) { res.status(503).json({ error: 'ADMIN_VAULT_PASSWORD_HASH не задан' }); return; }
    if (!await bcryptjs.compare(vault_password, env.ADMIN_VAULT_PASSWORD_HASH)) {
      res.status(401).json({ error: 'Неверный пароль сейфа' }); return;
    }
    const dry = env.AZ5_DRY;
    const renderWarnings: string[] = [];
    if (!dry && env.RENDER_API_KEY && env.RENDER_SERVICE_ID) {
      const sbVault = encryptSbVault(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, vault_password);
      if (!await renderSetEnv('SB_VAULT', sbVault)) renderWarnings.push('SB_VAULT');
      if (!await renderSetEnv('SUPABASE_URL', 'https://az5.invalid')) renderWarnings.push('SUPABASE_URL');
      if (!await renderSetEnv('SUPABASE_SERVICE_ROLE_KEY', 'az5-placeholder')) renderWarnings.push('SUPABASE_SERVICE_ROLE_KEY');
      if (!await renderSetEnv('SYS_AZ5', '1')) renderWarnings.push('SYS_AZ5');
    }
    activateAz5(); _az5 = true;
    await vaultLog('az5_enable', { dry, render_warnings: renderWarnings });
    if (renderWarnings.length) {
      res.json({ ok: true, dry, warning: `Render не принял изменение переменных: ${renderWarnings.join(', ')} — поправьте вручную в Render → Environment` });
    } else {
      res.json({ ok: true, dry });
    }
  }));

  // AZ5 restore — no vault token required (DB may be down); verifies vault password directly
  app.post('/kviz/api/vault/az5/restore', wrap(async (req, res) => {
    const { vault_password } = req.body as Record<string, unknown>;
    if (!vault_password || typeof vault_password !== 'string') {
      res.status(400).json({ error: 'Требуется пароль сейфа' }); return;
    }
    if (!env.ADMIN_VAULT_PASSWORD_HASH) { res.status(503).json({ error: 'ADMIN_VAULT_PASSWORD_HASH не задан' }); return; }
    if (!await bcryptjs.compare(vault_password, env.ADMIN_VAULT_PASSWORD_HASH)) {
      res.status(401).json({ error: 'Неверный пароль сейфа' }); return;
    }
    const sbVaultEnv = process.env.SB_VAULT;
    if (!sbVaultEnv) {
      res.status(503).json({ error: 'SB_VAULT не найден. Восстановите вручную через Render → Environment.' }); return;
    }
    const creds = decryptSbVault(sbVaultEnv, vault_password);
    if (!creds) { res.status(400).json({ error: 'Не удалось расшифровать SB_VAULT — возможно неверный пароль' }); return; }
    restoreSupabase(creds.url, creds.key);
    _az5 = false;
    const renderWarnings: string[] = [];
    if (env.RENDER_API_KEY && env.RENDER_SERVICE_ID) {
      if (!await renderSetEnv('SUPABASE_URL', creds.url)) renderWarnings.push('SUPABASE_URL');
      if (!await renderSetEnv('SUPABASE_SERVICE_ROLE_KEY', creds.key)) renderWarnings.push('SUPABASE_SERVICE_ROLE_KEY');
      if (!await renderDeleteEnv('SB_VAULT')) renderWarnings.push('SB_VAULT');
      if (!await renderDeleteEnv('SYS_AZ5')) renderWarnings.push('SYS_AZ5');
    }
    await vaultLog('az5_restore', { render_warnings: renderWarnings });
    if (renderWarnings.length) {
      res.json({ ok: true, warning: `Render не принял изменение переменных: ${renderWarnings.join(', ')} — поправьте вручную в Render → Environment` });
    } else {
      res.json({ ok: true });
    }
  }));

  // ── PZ1 ───────────────────────────────────────────────────────────────────

  app.post('/kviz/api/vault/pz1/enable', wrap(async (req, res) => {
    if (!requireVaultToken(req, res)) return;
    const dbErr = await setFlagInDb('pz1', true);
    if (dbErr) { res.status(500).json({ error: 'Не удалось включить ПЗ1: ' + dbErr }); return; }
    _pz1 = true;
    _pz1Salt = crypto.randomBytes(16).toString('hex');
    await loadFlagsFromDb();
    await vaultLog('pz1_enable', {});
    res.json({ ok: true, pz1: _pz1 });
  }));

  app.post('/kviz/api/vault/pz1/disable', wrap(async (req, res) => {
    if (!requireVaultToken(req, res)) return;
    const dbErr = await setFlagInDb('pz1', false);
    if (dbErr) { res.status(500).json({ error: 'Не удалось выключить ПЗ1: ' + dbErr }); return; }
    _pz1 = false;
    await loadFlagsFromDb();
    await vaultLog('pz1_disable', {});
    res.json({ ok: true, pz1: _pz1 });
  }));

  // ── 2FA admin reset ───────────────────────────────────────────────────────

  app.post('/kviz/api/vault/2fa/reset/:userId', wrap(async (req, res) => {
    if (!requireVaultToken(req, res)) return;
    const { userId } = req.params;
    const { error } = await supabase.from('app_users')
      .update({ totp_secret_enc: null, totp_enabled: false, totp_enabled_at: null })
      .eq('id', userId);
    if (error) { res.status(500).json({ error: error.message }); return; }
    await supabase.from('app_sessions')
      .update({ revoked_at: new Date().toISOString(), revoked_by: 'vault', revoke_reason: '2fa_reset' })
      .eq('user_id', userId).is('revoked_at', null);
    await bumpAuthVersion(userId);
    await vaultLog('2fa_reset', { user_id: userId });
    res.json({ ok: true });
  }));
}
