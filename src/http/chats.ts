/**
 * Wazzup aggregator: webhook receiver, chats API, aggregator settings.
 * Webhook: POST /hooks/wazzup?secret=<WAZZUP_WEBHOOK_SECRET> (outside auth middleware)
 * API: /kviz/api/chats/*, /kviz/api/crm/aggregator/*
 */
import path from 'path';
import os from 'os';
import fs from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import express, { Router } from 'express';
import type { Request, Response } from 'express';
import multer from 'multer';
import ffmpegPath from 'ffmpeg-static';
import { supabase } from '../db/supabase';
import { getSession, getSessionWithPerms, requirePerm, can } from './auth';
import { emitLive } from '../core/liveBus';
import { normalizePhoneKz } from '../core/phone';
import { getChannels, setWebhook, sendMessage, getWebhook } from '../core/wazzup/api';
import { FIRST_BRANCH_ID } from '../core/branch';

const BRANCH_ID = FIRST_BRANCH_ID; // ASTANA-ONLY: Wazzup integration is Astana-only
const TZ = 'Asia/Yekaterinburg';
const execFileP = promisify(execFile);

// Diagnostic: log first 20 webhook bodies after server start (remove after verified in prod)
let _webhookLogCount = 0;
function maskPhones(s: string): string { return s.replace(/\b7\d{7}(\d{4})\b/g, '7xxx$1'); }

async function cleanupEmptyWazzupIds(): Promise<void> {
  try {
    const { error } = await supabase.from('crm_chat_messages').update({ wazzup_message_id: null }).eq('wazzup_message_id', '');
    if (error) console.error('[wazzup] cleanupEmptyWazzupIds error', error.message);
  } catch (e) { console.error('[wazzup] cleanupEmptyWazzupIds error', e); }
}

// ── In-process lock for new chat + lead creation (prevent race on simultaneous messages) ──
const chatLocks = new Set<string>();

// ── Multer: memory storage, limit 16 MB ──────────────────────────────────────
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 16 * 1024 * 1024 } });

// ── Date helpers (UTC+5) ─────────────────────────────────────────────────────
function yektNow(): Date {
  return new Date(new Date().toLocaleString('en-US', { timeZone: TZ }));
}

function yektDateStr(): string {
  const d = yektNow();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function todayStartInChat(lastAt: string | null): boolean {
  if (!lastAt) return false;
  const last = new Date(new Date(lastAt).toLocaleString('en-US', { timeZone: TZ }));
  const now  = yektNow();
  return last.toDateString() === now.toDateString();
}

// ── Download remote file (for media from Wazzup) ─────────────────────────────
function downloadUrl(url: string, timeoutMs = 30_000): Promise<{ buf: Buffer; mime: string }> {
  return new Promise((resolve, reject) => {
    const protocol = url.startsWith('https') ? require('https') : require('http');
    const timer = setTimeout(() => reject(new Error('download timeout')), timeoutMs);
    protocol.get(url, (res: import('http').IncomingMessage) => {
      if (res.statusCode && res.statusCode >= 300) { clearTimeout(timer); reject(new Error(`HTTP ${res.statusCode}`)); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > 20 * 1024 * 1024) { clearTimeout(timer); reject(new Error('file too large')); return; }
        chunks.push(c);
      });
      res.on('end', () => { clearTimeout(timer); resolve({ buf: Buffer.concat(chunks), mime: String(res.headers['content-type'] || '') }); });
      res.on('error', (e: Error) => { clearTimeout(timer); reject(e); });
    }).on('error', (e: Error) => { clearTimeout(timer); reject(e); });
  });
}

// ── Convert audio buffer to ogg/opus via ffmpeg ─────────────────────────────
async function toOggOpus(input: Buffer, inExt: string): Promise<Buffer | null> {
  if (!ffmpegPath) return null;
  const tmp = path.join(os.tmpdir(), `wz_${Date.now()}`);
  const inPath  = `${tmp}.${inExt}`;
  const outPath = `${tmp}.ogg`;
  try {
    fs.writeFileSync(inPath, input);
    await execFileP(ffmpegPath, ['-y', '-i', inPath, '-c:a', 'libopus', '-b:a', '32k', outPath]);
    return fs.readFileSync(outPath);
  } catch (e) {
    console.error('[wazzup] ffmpeg conversion error', e);
    return null;
  } finally {
    try { fs.unlinkSync(inPath); } catch {}
    try { fs.unlinkSync(outPath); } catch {}
  }
}

// ── Determine whether the studio is currently open (UTC+5) ──────────────────
async function isCenterOpen(): Promise<boolean> {
  const dateStr = yektDateStr();
  const { data: dh } = await supabase.rpc('crm_day_hours', { p_date: dateStr });
  const row = Array.isArray(dh) ? dh[0] : dh;
  if (!row) return true; // no config = open
  if (!row.is_open) return false;
  const now = yektNow();
  const [oh, om] = String(row.open_time  || '07:00').split(':').map(Number);
  const [ch, cm] = String(row.close_time || '22:00').split(':').map(Number);
  const mins = now.getHours() * 60 + now.getMinutes();
  return mins >= oh * 60 + om && mins < ch * 60 + cm;
}

// ── Preview text for a message ───────────────────────────────────────────────
function previewFor(type: string, text: string | null): string {
  if (text) return text.slice(0, 100);
  if (type === 'image')    return '📷 Фото';
  if (type === 'audio')    return '🎤 Голосовое';
  if (type === 'video')    return '🎬 Видео';
  if (type === 'sticker')  return '🎤 Стикер';
  if (type === 'document') return '📎 Файл';
  return '📎 Файл';
}

// ── Type mapping ─────────────────────────────────────────────────────────────
const KNOWN_TYPES = new Set(['text','image','audio','video','document','vcard','geo','sticker','missing_call','unsupported']);
function mapType(raw: string): string {
  return KNOWN_TYPES.has(raw) ? raw : 'unknown';
}

// ── Upload buffer to Supabase Storage ────────────────────────────────────────
async function uploadToStorage(chatUuid: string, messageId: string, buf: Buffer, mime: string, fileName: string): Promise<string | null> {
  const ym = yektDateStr().slice(0, 7); // YYYY-MM
  const ext = fileName.split('.').pop() || 'bin';
  const storagePath = `${chatUuid}/${ym}/${messageId}.${ext}`;
  const { error } = await supabase.storage.from('crm-chat-media').upload(storagePath, buf, { contentType: mime, upsert: true });
  if (error) { console.error('[wazzup] storage upload error', error.message); return null; }
  return storagePath;
}

// ── Find or create crm_chats row ─────────────────────────────────────────────
async function findOrCreateChat(channelId: string, chatType: string, chatId: string, contactName: string | null, avatarUrl: string | null): Promise<Record<string, unknown> | null> {
  const phone = normalizePhoneKz(chatId);
  const { data: existing } = await supabase
    .from('crm_chats')
    .select('*')
    .eq('branch_id', BRANCH_ID)
    .eq('channel_id', channelId)
    .eq('chat_type', chatType)
    .eq('chat_id', chatId)
    .maybeSingle();

  if (existing) {
    // Update contact info if provided
    const upd: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (contactName && contactName !== existing.contact_name) upd.contact_name = contactName;
    if (avatarUrl && avatarUrl !== existing.avatar_url) upd.avatar_url = avatarUrl;
    if (Object.keys(upd).length > 1) {
      await supabase.from('crm_chats').update(upd).eq('id', existing.id);
      return { ...existing, ...upd };
    }
    return existing;
  }

  // Create new chat
  const { data: created, error } = await supabase
    .from('crm_chats')
    .insert({
      branch_id: BRANCH_ID,
      channel_id: channelId,
      chat_type: chatType,
      chat_id: chatId,
      phone,
      contact_name: contactName,
      avatar_url: avatarUrl,
      unread_count: 0,
    })
    .select()
    .single();

  if (error) { console.error('[wazzup] create chat error', error.message); return null; }
  return created;
}

// ── Link chat to client by phone ─────────────────────────────────────────────
async function linkChatToClient(chat: Record<string, unknown>): Promise<string | null> {
  if (chat.client_id) return chat.client_id as string;
  const phone = chat.phone as string | null;
  if (!phone) return null;

  const { data: clients } = await supabase
    .from('crm_clients')
    .select('id')
    .eq('branch_id', BRANCH_ID)
    .eq('phone', phone)
    .eq('is_deleted', false)
    .limit(2);

  if (!clients || clients.length !== 1) return null;
  const clientId = clients[0].id as string;
  await supabase.from('crm_chats').update({ client_id: clientId, updated_at: new Date().toISOString() }).eq('id', chat.id);
  return clientId;
}

// ── Normalize phone last 10 digits for loose search ─────────────────────────
function last10(phone: string): string { return phone.slice(-10); }

// ── Find or create lead for chat ──────────────────────────────────────────────
async function findOrCreateLead(chat: Record<string, unknown>, clientId: string | null): Promise<void> {
  const { data: settings } = await supabase
    .from('crm_aggregator_settings')
    .select('*')
    .eq('branch_id', BRANCH_ID)
    .maybeSingle();

  if (!settings?.create_leads) return;

  const chatId = chat.id as string;
  const phone  = chat.phone as string | null;

  // Find existing open lead by client_id or phone
  let existingLead: Record<string, unknown> | null = null;

  if (clientId) {
    const { data: lead } = await supabase
      .from('crm_leads')
      .select('id, client_id, stage_kind:crm_funnel_stages!stage_id(kind)')
      .eq('branch_id', BRANCH_ID)
      .eq('client_id', clientId)
      .eq('is_archived', false)
      .order('created_at', { ascending: false })
      .limit(10);

    // Pick first non-success/fail
    for (const l of lead || []) {
      const kind = (l.stage_kind as unknown as Record<string, unknown>)?.kind as string | undefined;
      if (kind !== 'success' && kind !== 'fail') { existingLead = l; break; }
    }
  }

  if (!existingLead && phone) {
    const p10 = last10(phone);
    const { data: leads } = await supabase
      .from('crm_leads')
      .select('id, client_id, phone, stage_kind:crm_funnel_stages!stage_id(kind)')
      .eq('branch_id', BRANCH_ID)
      .eq('is_archived', false)
      .order('created_at', { ascending: false })
      .limit(50);

    for (const l of leads || []) {
      const lp = l.phone as string | null;
      if (!lp) continue;
      const kind = (l.stage_kind as unknown as Record<string, unknown>)?.kind as string | undefined;
      if (kind === 'success' || kind === 'fail') continue;
      if (lp === phone || last10(lp) === p10) { existingLead = l; break; }
    }
  }

  if (existingLead) {
    // Attach chat to existing lead
    const upd: Record<string, unknown> = { lead_id: existingLead.id, updated_at: new Date().toISOString() };
    if (clientId && !existingLead.client_id) upd.client_id = clientId;
    await supabase.from('crm_chats').update(upd).eq('id', chatId);

    // If lead has no client_id, attach
    if (clientId && !existingLead.client_id) {
      await supabase.from('crm_leads').update({ client_id: clientId }).eq('id', existingLead.id);
    }
    // Write "connected" activity only once (check if already written)
    const { data: acts } = await supabase
      .from('crm_lead_activity')
      .select('id')
      .eq('lead_id', existingLead.id)
      .eq('kind', 'system')
      .ilike('text', '%WhatsApp%')
      .limit(1);

    if (!acts || acts.length === 0) {
      await supabase.from('crm_lead_activity').insert({
        branch_id: BRANCH_ID, lead_id: existingLead.id, kind: 'system',
        text: 'Клиент написал в WhatsApp', author: 'Система',
      });
    }
    return;
  }

  // No open lead found — create new
  // Acquire in-process lock to prevent duplicate creation from rapid messages
  const lockKey = `lead:${chatId}`;
  if (chatLocks.has(lockKey)) return;
  chatLocks.add(lockKey);
  try {
    // Double-check after lock
    const { data: recheckChat } = await supabase.from('crm_chats').select('lead_id').eq('id', chatId).maybeSingle();
    if (recheckChat?.lead_id) return;

    // Find the inbox stage
    const funnelId  = settings.lead_funnel_id as string | null;
    const stageId   = settings.lead_stage_id  as string | null;
    const adSourceId = settings.lead_ad_source_id as string | null;

    const contactName = chat.contact_name as string | null;
    const title = contactName || (phone ? phone : 'WhatsApp');

    const leadRow: Record<string, unknown> = {
      branch_id: BRANCH_ID,
      origin: 'wazzup',
      title,
      phone: phone ?? '',
      tags: [],
      budget: 0,
      funnel_id: funnelId,
      stage_id: stageId,
    };
    if (adSourceId) leadRow.ad_source_id = adSourceId;
    if (clientId)   leadRow.client_id    = clientId;

    const { data: newLead, error: leadErr } = await supabase
      .from('crm_leads')
      .insert(leadRow)
      .select('id')
      .single();

    if (leadErr || !newLead) { console.error('[wazzup] create lead error', leadErr?.message); return; }

    await supabase.from('crm_lead_activity').insert({
      branch_id: BRANCH_ID, lead_id: newLead.id, kind: 'created',
      text: 'Заявка создана из WhatsApp (Wazzup)', author: 'Система',
    });

    await supabase.from('crm_chats').update({
      lead_id: newLead.id, updated_at: new Date().toISOString(),
    }).eq('id', chatId);

    emitLive({ topic: 'leads', action: 'POST' });
  } finally {
    chatLocks.delete(lockKey);
  }
}

// ── Auto-reply logic ─────────────────────────────────────────────────────────
async function sendAutoReply(chat: Record<string, unknown>, settings: Record<string, unknown>): Promise<void> {
  const channelId = settings.channel_id as string | null;
  if (!channelId) return;

  const open = await isCenterOpen();
  const kind: 'greeting' | 'offhours' = open ? 'greeting' : 'offhours';
  const enabled = kind === 'greeting' ? Boolean(settings.greeting_enabled) : Boolean(settings.offhours_enabled);
  const text = kind === 'greeting' ? (settings.greeting_text as string) : (settings.offhours_text as string);

  if (!enabled || !text?.trim()) return;

  // Repeat rule: not more than once today OR if gap > repeat_gap_hours since last message in chat
  const lastField: keyof typeof chat = kind === 'greeting' ? 'last_greeting_at' : 'last_offhours_at';
  const lastAt = chat[lastField] as string | null;
  const repeatGapH = (settings.repeat_gap_hours as number) ?? 5;

  const sentToday = lastAt ? todayStartInChat(lastAt) : false;

  // Check gap from last message in chat (any direction, before current)
  const { data: prevMsg } = await supabase
    .from('crm_chat_messages')
    .select('sent_at')
    .eq('chat_uuid', chat.id)
    .order('sent_at', { ascending: false })
    .limit(2); // first is current, second is previous

  let gapExceeded = true;
  const msgs = (prevMsg || []) as Array<{ sent_at: string }>;
  if (msgs.length >= 2) {
    const prevTime = new Date(msgs[1].sent_at).getTime();
    const nowTime = Date.now();
    gapExceeded = (nowTime - prevTime) > repeatGapH * 3_600_000;
  }

  if (sentToday && !gapExceeded) return;

  // Send the message
  const chatId = chat.chat_id as string;
  const chatType = chat.chat_type as string;

  const { data: msgRow, error: msgErr } = await supabase
    .from('crm_chat_messages')
    .insert({
      branch_id: BRANCH_ID,
      chat_uuid: chat.id,
      direction: 'out',
      type: 'text',
      text,
      status: 'pending',
      is_auto: true,
      is_echo: false,
      author_name: 'Бот',
    })
    .select('id')
    .single();

  if (msgErr || !msgRow) { console.error('[wazzup] auto-reply insert error', msgErr?.message); return; }

  try {
    const wzMsgId = await sendMessage({ channelId, chatType, chatId, text, crmMessageId: msgRow.id });
    await supabase.from('crm_chat_messages').update({
      wazzup_message_id: wzMsgId, status: 'sent',
    }).eq('id', msgRow.id);
  } catch (e) {
    console.error('[wazzup] auto-reply send error', String(e));
    await supabase.from('crm_chat_messages').update({ status: 'error', error_text: String(e) }).eq('id', msgRow.id);
  }

  // Update last_*_at on chat (excluding auto-reply from unread)
  const tsField = kind === 'greeting' ? 'last_greeting_at' : 'last_offhours_at';
  await supabase.from('crm_chats').update({
    [tsField]: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq('id', chat.id);
}

// ── Process incoming webhook message ─────────────────────────────────────────
async function processMessage(msg: Record<string, unknown>): Promise<void> {
  const chatType = String(msg.chatType ?? '');
  if (chatType !== 'whatsapp') { console.log('[wazzup] skip non-whatsapp chatType:', chatType); return; }

  // Skip group chats (chatId for groups is typically not a phone number)
  const chatIdRaw = String(msg.chatId ?? '');
  if (chatIdRaw.includes('-') || chatIdRaw.includes('@g.us')) return; // WA group format

  const channelId  = String(msg.channelId ?? '');
  const isEcho     = Boolean(msg.isEcho);
  const wazMsgId   = msg.messageId ? String(msg.messageId) : null;
  const dateTime   = String(msg.dateTime ?? new Date().toISOString());
  const msgType    = mapType(String(msg.type ?? 'unknown'));
  const textContent = msg.text ? String(msg.text) : null;
  const contentUri = msg.contentUri ? String(msg.contentUri) : null;
  const contact    = msg.contact as Record<string, unknown> | null;
  const contactName = contact?.name ? String(contact.name) : null;
  const avatarUrl  = contact?.avatarUri ? String(contact.avatarUri) : null;
  const authorName = msg.authorName ? String(msg.authorName) : (isEcho ? 'WhatsApp (телефон)' : null);
  const fileName   = msg.fileName  ? String(msg.fileName) : (msgType + '.' + (msgType === 'audio' ? 'ogg' : msgType === 'image' ? 'jpg' : 'bin'));

  // Find or create chat
  const chat = await findOrCreateChat(channelId, chatType, chatIdRaw, contactName, avatarUrl);
  if (!chat) return;

  // Check idempotency by wazzup_message_id (only if non-empty)
  if (wazMsgId) {
    const { data: existing } = await supabase
      .from('crm_chat_messages')
      .select('id')
      .eq('wazzup_message_id', wazMsgId)
      .maybeSingle();
    if (existing) return;
  }

  // Echo with crmMessageId: our own sent message is coming back — update wazzup_message_id, skip insert
  if (isEcho && msg.crmMessageId) {
    const crmId = String(msg.crmMessageId);
    const { data: ownMsg } = await supabase
      .from('crm_chat_messages')
      .select('id, wazzup_message_id')
      .eq('id', crmId)
      .maybeSingle();
    if (ownMsg) {
      if (!ownMsg.wazzup_message_id && wazMsgId) {
        await supabase.from('crm_chat_messages').update({ wazzup_message_id: wazMsgId, status: 'sent' }).eq('id', crmId);
      }
      return;
    }
  }

  // Handle media: download and store (image, audio, sticker, document) — not video
  let storagePath: string | null = null;
  let finalMime = '';
  let finalFileName = fileName;

  if (['image', 'audio', 'sticker', 'document'].includes(msgType) && contentUri) {
    try {
      const { buf, mime } = await downloadUrl(contentUri, 30_000);
      finalMime = mime;
      let uploadBuf = buf;

      const uploadId = wazMsgId || `msg_${Date.now()}`;
      if (msgType === 'audio') {
        // Convert to ogg/opus for WhatsApp compatibility in playback
        const inExt = fileName.split('.').pop() || 'webm';
        const ogg = await toOggOpus(buf, inExt);
        if (ogg) { uploadBuf = ogg; finalMime = 'audio/ogg'; finalFileName = uploadId + '.ogg'; }
        else finalFileName = uploadId + '.' + (inExt);
      } else {
        const ext = mime.split('/').pop()?.split(';')[0] || 'bin';
        finalFileName = uploadId + '.' + ext;
      }

      storagePath = await uploadToStorage(chat.id as string, uploadId, uploadBuf, finalMime || mime, finalFileName);
    } catch (e) {
      console.error('[wazzup] media download error', String(e));
    }
  }

  const direction = isEcho ? 'out' : 'in';
  const status    = isEcho ? 'sent' : 'inbound';
  const preview   = previewFor(msgType, textContent);

  const { error: insertErr } = await supabase.from('crm_chat_messages').insert({
    branch_id: BRANCH_ID,
    chat_uuid: chat.id,
    wazzup_message_id: wazMsgId ?? null,
    direction,
    type: msgType,
    text: textContent,
    content_url: contentUri,
    storage_path: storagePath,
    mime_type: finalMime || null,
    file_name: finalFileName || null,
    status,
    is_echo: isEcho,
    is_auto: false,
    author_name: isEcho ? authorName : null,
    sent_at: dateTime,
    raw: msg,
  });

  if (insertErr) { console.error('[wazzup] insert message error', insertErr.message); return; }

  // Update chat aggregated fields
  const chatUpd: Record<string, unknown> = {
    last_message_at: dateTime,
    last_message_preview: preview,
    last_direction: direction,
    updated_at: new Date().toISOString(),
  };
  if (!isEcho) {
    chatUpd.last_inbound_at = dateTime;
    chatUpd.unread_count = ((chat.unread_count as number) ?? 0) + 1;
  }
  await supabase.from('crm_chats').update(chatUpd).eq('id', chat.id);

  if (!isEcho) {
    // Link to client + create/attach lead
    const clientId = await linkChatToClient({ ...chat, ...chatUpd });
    const refreshedChat = { ...chat, ...chatUpd, client_id: clientId };
    await findOrCreateLead(refreshedChat, clientId);

    // Auto-replies
    const { data: aggrSettings } = await supabase
      .from('crm_aggregator_settings')
      .select('*')
      .eq('branch_id', BRANCH_ID)
      .maybeSingle();

    if (aggrSettings) {
      // Auto-save channelId to settings if not set yet
      if (!aggrSettings.channel_id && channelId) {
        void supabase.from('crm_aggregator_settings').update({ channel_id: channelId }).eq('branch_id', BRANCH_ID);
      }
      await sendAutoReply({ ...refreshedChat, ...chatUpd }, aggrSettings as unknown as Record<string, unknown>);
    }
  }

  emitLive({ topic: 'chats', id: chat.id as string, action: 'message' });
}

// ── Process webhook status update ─────────────────────────────────────────────
async function processStatus(st: Record<string, unknown>): Promise<void> {
  const wazMsgId = st.messageId ? String(st.messageId) : null;
  if (!wazMsgId) return;
  const rawStatus = String(st.status ?? '');
  const statusMap: Record<string, string> = { sent: 'sent', delivered: 'delivered', read: 'read', failed: 'error', error: 'error' };
  const status = statusMap[rawStatus];
  if (!status) return;

  const upd: Record<string, unknown> = { status };
  if (status === 'error') {
    const errObj = st.error as Record<string, unknown> | null;
    upd.error_text = errObj?.description ? String(errObj.description) : (errObj?.error ? String(errObj.error) : 'Ошибка отправки');
  }

  const { data } = await supabase
    .from('crm_chat_messages')
    .update(upd)
    .eq('wazzup_message_id', wazMsgId)
    .select('chat_uuid')
    .maybeSingle();

  if (data?.chat_uuid) emitLive({ topic: 'chats', action: 'status' });
}

// ── Webhook route (outside auth) ──────────────────────────────────────────────
export function buildWebhookRoute(app: import('express').Application): void {
  app.use('/hooks/wazzup', (req: Request, res: Response, next: import('express').NextFunction) => {
    // Set body limit to 2 MB
    if (parseInt(req.headers['content-length'] || '0') > 2 * 1024 * 1024) {
      res.status(413).end(); return;
    }
    next();
  });

  app.post('/hooks/wazzup', express.json({ limit: '2mb' }), async (req: Request, res: Response) => {
    const secret = process.env.WAZZUP_WEBHOOK_SECRET;
    const incoming = req.query.secret as string | undefined;

    if (!secret || incoming !== secret) {
      console.warn('[wazzup] webhook 401: bad secret from', req.ip);
      res.status(401).end(); return;
    }

    const body = req.body as Record<string, unknown>;

    // Wazzup test ping
    if (body.test) { res.status(200).json({ ok: true }); return; }

    // Diagnostic: log first 20 webhook bodies after server start (remove after verified in prod)
    if (_webhookLogCount < 20) {
      _webhookLogCount++;
      console.log('[wazzup] webhook body', maskPhones(JSON.stringify(body).slice(0, 2000)));
    }

    // Respond immediately, process in background
    res.status(200).end();

    setImmediate(async () => {
      try {
        const messages = Array.isArray(body.messages) ? body.messages as Record<string, unknown>[] : [];
        const statuses = Array.isArray(body.statuses) ? body.statuses as Record<string, unknown>[] : [];

        for (const msg of messages) {
          try { await processMessage(msg); } catch (e) { console.error('[wazzup] processMessage error', e); }
        }
        for (const st of statuses) {
          try { await processStatus(st); } catch (e) { console.error('[wazzup] processStatus error', e); }
        }
      } catch (e) { console.error('[wazzup] webhook error', e); }
    });
  });
}

// ── Chats + aggregator API router ─────────────────────────────────────────────
export function buildChatsRouter(): Router {
  const r = Router();

  // ── GET /chats — list chats ────────────────────────────────────────────────
  r.get('/kviz/api/chats', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'chats.main', 'view', session)) return;

    try {
      const { search, filter, before } = req.query as Record<string, string>;
      let q = supabase
        .from('crm_chats')
        .select(`
          id, contact_name, phone, avatar_url, unread_count,
          last_message_preview, last_message_at, last_direction,
          client_id, lead_id,
          client:crm_clients!client_id(id, full_name, phone),
          lead:crm_leads!lead_id(id, stage_id, funnel_id, crm_funnel_stages!stage_id(name))
        `)
        .eq('branch_id', BRANCH_ID)
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .limit(50);

      if (before) q = q.lt('last_message_at', before);

      if (filter === 'unread')    q = q.gt('unread_count', 0);
      if (filter === 'no_client') q = q.is('client_id', null);

      if (search) {
        const s = search.trim();
        const digits = s.replace(/\D/g, '');

        // Find client IDs matching by name first
        let clientIds: string[] = [];
        const { data: matchClients } = await supabase
          .from('crm_clients')
          .select('id')
          .eq('branch_id', BRANCH_ID)
          .ilike('full_name', `%${s}%`)
          .limit(50);
        clientIds = (matchClients || []).map(c => c.id as string);

        const orParts = [`contact_name.ilike.%${s}%`];
        if (digits.length >= 4) orParts.push(`phone.ilike.%${digits}%`);
        if (clientIds.length > 0) orParts.push(`client_id.in.(${clientIds.join(',')})`);
        q = (q as typeof q & { or: (s: string) => typeof q }).or(orParts.join(','));
      }

      const { data, error } = await q;
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /chats/unread-count ────────────────────────────────────────────────
  r.get('/kviz/api/chats/unread-count', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'chats.main', 'view', session)) return;

    try {
      const { count } = await supabase
        .from('crm_chats')
        .select('id', { count: 'exact', head: true })
        .eq('branch_id', BRANCH_ID)
        .gt('unread_count', 0);
      res.json({ chats: count ?? 0 });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /chats/by-phone ────────────────────────────────────────────────────
  r.get('/kviz/api/chats/by-phone', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'chats.main', 'view', session)) return;

    try {
      const phone = normalizePhoneKz(String(req.query.phone || ''));
      if (!phone) { res.json({ chat: null, phone: null }); return; }

      const { data } = await supabase
        .from('crm_chats')
        .select('id, contact_name, phone, unread_count')
        .eq('branch_id', BRANCH_ID)
        .eq('phone', phone)
        .maybeSingle();

      res.json({ chat: data ?? null, phone });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /chats/:id/messages ────────────────────────────────────────────────
  r.get('/kviz/api/chats/:id/messages', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'chats.main', 'view', session)) return;

    try {
      const { before, after, limit } = req.query as Record<string, string>;
      const lim = Math.min(Number(limit) || 50, 100);

      let q = supabase
        .from('crm_chat_messages')
        .select('id, direction, type, text, content_url, storage_path, mime_type, file_name, status, error_text, is_auto, author_name, author_user_id, sent_at, is_echo')
        .eq('chat_uuid', req.params.id)
        .limit(lim);

      if (after) {
        q = q.gt('sent_at', after).order('sent_at', { ascending: true });
      } else {
        q = q.order('sent_at', { ascending: false });
        if (before) q = q.lt('sent_at', before);
      }

      const { data, error } = await q;
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /chats/:id/read ───────────────────────────────────────────────────
  r.post('/kviz/api/chats/:id/read', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'chats.main', 'view', session)) return;

    try {
      await supabase.from('crm_chats').update({ unread_count: 0, updated_at: new Date().toISOString() }).eq('id', req.params.id);
      emitLive({ topic: 'chats', action: 'read' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /chats/:id/link-client ────────────────────────────────────────────
  r.post('/kviz/api/chats/:id/link-client', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'chats.main', 'edit', session)) return;

    try {
      const { client_id } = req.body as { client_id: string | null };
      await supabase.from('crm_chats').update({
        client_id: client_id ?? null,
        updated_at: new Date().toISOString(),
      }).eq('id', req.params.id);

      await supabase.from('crm_audit_log').insert({
        branch_id: BRANCH_ID, entity_type: 'chat', entity_id: req.params.id,
        action: client_id ? 'link_client' : 'unlink_client',
        actor: session!.display_name, meta: { client_id },
      });
      emitLive({ topic: 'chats', action: 'update' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /chats/send — send text message ───────────────────────────────────
  r.post('/kviz/api/chats/send', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'chats.main', 'edit', session)) return;

    try {
      const { chat_id, phone, text } = req.body as { chat_id?: string; phone?: string; text: string };
      if (!text || text.length < 1 || text.length > 4000) {
        res.status(400).json({ error: 'Текст сообщения: 1–4000 символов' }); return;
      }

      const { data: aggr } = await supabase
        .from('crm_aggregator_settings')
        .select('channel_id')
        .eq('branch_id', BRANCH_ID)
        .maybeSingle();

      if (!process.env.WAZZUP_API_KEY) { res.status(400).json({ error: 'Ключ Wazzup не задан' }); return; }

      let chatRow: Record<string, unknown> | null = null;

      if (chat_id) {
        const { data } = await supabase.from('crm_chats').select('*').eq('id', chat_id).maybeSingle();
        chatRow = data;
      } else if (phone) {
        const normPhone = normalizePhoneKz(phone);
        if (!normPhone) { res.status(400).json({ error: 'Неверный формат телефона' }); return; }
        const { data: existing } = await supabase
          .from('crm_chats')
          .select('*')
          .eq('branch_id', BRANCH_ID)
          .eq('phone', normPhone)
          .maybeSingle();

        if (existing) {
          chatRow = existing;
        } else {
          if (!aggr?.channel_id) { res.status(400).json({ error: 'Канал Wazzup не настроен' }); return; }
          // Create new chat
          const { data: created } = await supabase
            .from('crm_chats')
            .insert({ branch_id: BRANCH_ID, channel_id: aggr.channel_id, chat_type: 'whatsapp', chat_id: normPhone, phone: normPhone, unread_count: 0 })
            .select()
            .single();
          chatRow = created;
        }
      }

      if (!chatRow) { res.status(404).json({ error: 'Чат не найден' }); return; }

      // Use chat's own channel_id, fall back to settings
      const effectiveChannelId = (chatRow.channel_id as string | null) || (aggr?.channel_id ?? null);
      if (!effectiveChannelId) { res.status(400).json({ error: 'Канал Wazzup не настроен' }); return; }

      // Insert pending message
      const { data: msgRow, error: msgErr } = await supabase
        .from('crm_chat_messages')
        .insert({
          branch_id: BRANCH_ID, chat_uuid: chatRow.id,
          direction: 'out', type: 'text', text, status: 'pending',
          is_echo: false, is_auto: false,
          author_user_id: session!.id, author_name: session!.display_name,
        })
        .select('id')
        .single();

      if (msgErr || !msgRow) { res.status(500).json({ error: 'Ошибка создания сообщения' }); return; }

      // Send via Wazzup
      let wazId: string | null = null;
      let finalStatus = 'error';
      let errorText: string | null = null;

      try {
        wazId = await sendMessage({
          channelId: effectiveChannelId,
          chatType: chatRow.chat_type as string,
          chatId: chatRow.chat_id as string,
          text,
          crmMessageId: msgRow.id,
        });
        finalStatus = 'sent';
      } catch (e) {
        errorText = String(e);
        console.error('[wazzup] send error', e);
      }

      await supabase.from('crm_chat_messages').update({
        wazzup_message_id: wazId,
        status: finalStatus,
        error_text: errorText,
      }).eq('id', msgRow.id);

      // Update chat
      await supabase.from('crm_chats').update({
        last_message_at: new Date().toISOString(),
        last_message_preview: text.slice(0, 100),
        last_direction: 'out',
        updated_at: new Date().toISOString(),
      }).eq('id', chatRow.id);

      emitLive({ topic: 'chats', action: 'message' });
      res.json({ ok: true, id: msgRow.id, chat_id: chatRow.id, status: finalStatus });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── POST /chats/send-media — send image or audio ───────────────────────────
  r.post('/kviz/api/chats/send-media', upload.single('file'), async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'chats.main', 'edit', session)) return;

    try {
      const { chat_id, caption } = req.body as { chat_id: string; caption?: string };
      const file = (req as Request & { file?: Express.Multer.File }).file;

      if (!file) { res.status(400).json({ error: 'Файл не передан' }); return; }
      if (!chat_id) { res.status(400).json({ error: 'chat_id обязателен' }); return; }

      const { data: aggr } = await supabase
        .from('crm_aggregator_settings')
        .select('channel_id')
        .eq('branch_id', BRANCH_ID)
        .maybeSingle();

      if (!process.env.WAZZUP_API_KEY) { res.status(400).json({ error: 'Ключ Wazzup не задан' }); return; }

      const { data: chatRow } = await supabase.from('crm_chats').select('*').eq('id', chat_id).maybeSingle();
      if (!chatRow) { res.status(404).json({ error: 'Чат не найден' }); return; }

      const effectiveChannelId = (chatRow.channel_id as string | null) || (aggr?.channel_id ?? null);
      if (!effectiveChannelId) { res.status(400).json({ error: 'Канал Wazzup не настроен' }); return; }

      let buf = file.buffer;
      let mime = file.mimetype;
      let fileName = file.originalname || 'file';
      const msgType = mime.startsWith('image/') ? 'image' : mime.startsWith('audio/') ? 'audio' : 'document';

      // Convert audio to ogg/opus
      if (msgType === 'audio') {
        const inExt = fileName.split('.').pop() || 'webm';
        const ogg = await toOggOpus(buf, inExt);
        if (ogg) { buf = ogg; mime = 'audio/ogg'; fileName = Date.now() + '.ogg'; }
        else { fileName = Date.now() + '.' + inExt; }
      }

      // Upload to storage
      const tmpMsgId = `out_${Date.now()}`;
      const storagePath = await uploadToStorage(chat_id, tmpMsgId, buf, mime, fileName);
      if (!storagePath) { res.status(500).json({ error: 'Ошибка загрузки файла' }); return; }

      // Create signed URL for Wazzup (24h)
      const { data: signedData } = await supabase.storage.from('crm-chat-media').createSignedUrl(storagePath, 86400);
      const contentUri = signedData?.signedUrl;
      if (!contentUri) { res.status(500).json({ error: 'Не удалось создать ссылку на файл' }); return; }

      // Insert pending message
      const { data: msgRow, error: msgErr } = await supabase
        .from('crm_chat_messages')
        .insert({
          branch_id: BRANCH_ID, chat_uuid: chat_id,
          direction: 'out', type: msgType, status: 'pending',
          content_url: contentUri, storage_path: storagePath,
          mime_type: mime, file_name: fileName,
          is_echo: false, is_auto: false,
          author_user_id: session!.id, author_name: session!.display_name,
        })
        .select('id')
        .single();

      if (msgErr || !msgRow) { res.status(500).json({ error: 'Ошибка создания записи' }); return; }

      // Send media via Wazzup
      let wazId: string | null = null;
      let finalStatus = 'error';
      let errorText: string | null = null;

      try {
        wazId = await sendMessage({
          channelId: effectiveChannelId,
          chatType: chatRow.chat_type as string,
          chatId: chatRow.chat_id as string,
          contentUri,
          crmMessageId: msgRow.id,
        });
        finalStatus = 'sent';
      } catch (e) {
        errorText = String(e);
        console.error('[wazzup] send-media error', e);
      }

      await supabase.from('crm_chat_messages').update({ wazzup_message_id: wazId, status: finalStatus, error_text: errorText }).eq('id', msgRow.id);

      // If caption provided, send as separate text message
      if (caption?.trim() && finalStatus === 'sent') {
        try {
          const captionWazId = await sendMessage({
            channelId: effectiveChannelId,
            chatType: chatRow.chat_type as string,
            chatId: chatRow.chat_id as string,
            text: caption.trim(),
          });
          await supabase.from('crm_chat_messages').insert({
            branch_id: BRANCH_ID, chat_uuid: chat_id,
            direction: 'out', type: 'text', text: caption.trim(),
            status: 'sent', wazzup_message_id: captionWazId,
            is_echo: false, is_auto: false,
            author_user_id: session!.id, author_name: session!.display_name,
          });
        } catch {}
      }

      // Update chat preview
      await supabase.from('crm_chats').update({
        last_message_at: new Date().toISOString(),
        last_message_preview: previewFor(msgType, null),
        last_direction: 'out',
        updated_at: new Date().toISOString(),
      }).eq('id', chat_id);

      emitLive({ topic: 'chats', action: 'message' });
      res.json({ ok: true, id: msgRow.id, status: finalStatus });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── GET /chats/media/:messageId — serve media ──────────────────────────────
  r.get('/kviz/api/chats/media/:messageId', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'chats.main', 'view', session)) return;

    try {
      const { data: msg } = await supabase
        .from('crm_chat_messages')
        .select('type, storage_path, content_url')
        .eq('id', req.params.messageId)
        .maybeSingle();

      if (!msg) { res.status(404).json({ error: 'Сообщение не найдено' }); return; }

      // Video: always from content_url (not stored)
      if (msg.type === 'video') {
        if (msg.content_url) { res.redirect(302, msg.content_url as string); return; }
        res.status(404).json({ error: 'Видео недоступно в Wazzup' }); return;
      }

      if (msg.storage_path) {
        const { data: signed } = await supabase.storage.from('crm-chat-media').createSignedUrl(msg.storage_path as string, 3600);
        if (signed?.signedUrl) { res.redirect(302, signed.signedUrl); return; }
      }

      if (msg.content_url) { res.redirect(302, msg.content_url as string); return; }
      res.status(404).json({ error: 'Медиафайл не найден' });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Aggregator settings ────────────────────────────────────────────────────

  r.get('/kviz/api/crm/aggregator/settings', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.aggregator', 'view', session)) return;

    try {
      const { data } = await supabase.from('crm_aggregator_settings').select('*').eq('branch_id', BRANCH_ID).maybeSingle();
      const hasKey = Boolean(process.env.WAZZUP_API_KEY);
      res.json({ ...data, has_key: hasKey });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.put('/kviz/api/crm/aggregator/settings', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.aggregator', 'edit', session)) return;

    try {
      const body = req.body as Record<string, unknown>;
      const allowed = ['channel_id','create_leads','lead_funnel_id','lead_stage_id','lead_ad_source_id','greeting_enabled','greeting_text','offhours_enabled','offhours_text','repeat_gap_hours'];
      const upd: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: session!.id };

      for (const k of allowed) if (k in body) upd[k] = body[k];

      if (upd.repeat_gap_hours !== undefined) {
        const v = Number(upd.repeat_gap_hours);
        if (v < 1 || v > 48) { res.status(400).json({ error: 'repeat_gap_hours: 1–48' }); return; }
      }
      if (upd.greeting_text && String(upd.greeting_text).length > 1000) {
        res.status(400).json({ error: 'greeting_text: не более 1000 символов' }); return;
      }
      if (upd.offhours_text && String(upd.offhours_text).length > 1000) {
        res.status(400).json({ error: 'offhours_text: не более 1000 символов' }); return;
      }

      const { error } = await supabase.from('crm_aggregator_settings').update(upd).eq('branch_id', BRANCH_ID);
      if (error) { res.status(500).json({ error: error.message }); return; }

      await supabase.from('crm_audit_log').insert({
        branch_id: BRANCH_ID, entity_type: 'aggregator_settings', entity_id: BRANCH_ID,
        action: 'update', actor: session!.display_name, meta: upd,
      });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/aggregator/channels', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.aggregator', 'view', session)) return;

    if (!process.env.WAZZUP_API_KEY) { res.json({ channels: [], has_key: false }); return; }

    try {
      const channels = await getChannels();
      res.json({ channels, has_key: true });
    } catch (e) { res.status(500).json({ error: `Ошибка Wazzup: ${String(e)}` }); }
  });

  r.post('/kviz/api/crm/aggregator/webhook', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.aggregator', 'edit', session)) return;

    if (!process.env.WAZZUP_API_KEY) { res.status(400).json({ error: 'Ключ Wazzup не задан в Render' }); return; }
    if (!process.env.WAZZUP_WEBHOOK_SECRET) { res.status(400).json({ error: 'WAZZUP_WEBHOOK_SECRET не задан в Render' }); return; }

    const base = process.env.PUBLIC_BASE_URL || 'https://slimway-agent.onrender.com';
    const url = `${base}/hooks/wazzup?secret=${encodeURIComponent(process.env.WAZZUP_WEBHOOK_SECRET)}`;

    try {
      await setWebhook(url);
      const { error: whUpd } = await supabase.from('crm_aggregator_settings').update({
        webhook_set_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        updated_by: session!.id,
      }).eq('branch_id', BRANCH_ID);
      if (whUpd) console.error('[wazzup] webhook_set_at update error', whUpd.message);

      // Read back webhook URL to confirm (strip secret from display)
      const whData = await getWebhook();
      let urlDisplay: string | null = null;
      if (whData?.webhooksUri) {
        try { const p = new URL(whData.webhooksUri); urlDisplay = p.hostname + p.pathname; } catch {}
      }
      res.json({ ok: true, url_display: urlDisplay });
    } catch (e) { res.status(500).json({ error: `Ошибка Wazzup: ${String(e)}` }); }
  });

  r.get('/kviz/api/crm/aggregator/webhook-status', async (req: Request, res: Response) => {
    const session = await getSessionWithPerms(req);
    if (!requirePerm(req, res, 'settings.aggregator', 'view', session)) return;

    if (!process.env.WAZZUP_API_KEY) { res.json({ has_key: false }); return; }

    try {
      const whData = await getWebhook();
      let url_display: string | null = null;
      let matches = false;

      if (whData?.webhooksUri) {
        try {
          const p = new URL(whData.webhooksUri);
          url_display = p.hostname + p.pathname;
          const base = process.env.PUBLIC_BASE_URL || 'https://slimway-agent.onrender.com';
          const ourPath = new URL(base + '/hooks/wazzup').pathname;
          matches = p.pathname === ourPath;
        } catch {}
      }

      const { data: lastMsg } = await supabase
        .from('crm_chat_messages')
        .select('sent_at')
        .eq('branch_id', BRANCH_ID)
        .eq('direction', 'in')
        .order('sent_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      res.json({ has_key: true, url_display, matches, last_inbound_at: lastMsg?.sent_at ?? null });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Clean up any empty-string wazzup_message_id rows left by earlier bug
  void cleanupEmptyWazzupIds();

  return r;
}
