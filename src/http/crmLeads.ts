import { Router } from 'express';
import { supabase } from '../db/supabase';
import { getSession, requireAuth, requireAdmin, getSessionWithPerms, can, canDo } from './auth';
import { createCrmClient } from './crm';
import { runCrmLeadsSync, isFitbaseSyncEnabled, BRANCH_ID as SYNC_BRANCH_ID, SKIP_FUNNEL_FB_IDS as SYNC_SKIP, buildFbLeadRow, type FbLeadMaps } from '../jobs/crmLeadsSync';
import ExcelJS from 'exceljs';
import { previewFitbaseLeadsImport, runFitbaseLeadsImportBg, importRunStatus } from '../jobs/fitbaseLeadsImport';
import { acquireLock, releaseLock } from '../core/lock';
import { rawGet, paginateGet } from './fitbase';
import { runLeadRules } from '../core/leadRules';
import { STAGE_CONTENT } from '../core/leadStageContent';
import { answerRowsToAnswers, computeResult, CONTRAINDICATIONS, HINTS, type AnswerRow } from '../core/qualifyCatalog';
import { evalShowIf, type ShowIfCond } from '../core/checklistRules';
import { emitLive } from '../core/liveBus';
import type { Request, Response } from 'express';
import { cacheGet, cacheSet, cacheInvalidate } from '../lib/refCache';
import { getActiveBranchId } from '../core/branch';

async function writeAudit(entity_type: string, entity_id: string, action: string, actor: string, details?: Record<string, unknown>) {
  try { await supabase.from('crm_audit_log').insert({ entity_type, entity_id, action, actor, details: details ?? {} }); } catch {}
}

const JOB = 'crm-leads-sync';

function todayUtc5(): string {
  return new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
}

async function batchIn<T>(
  ids: string[],
  make: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: unknown }>
): Promise<T[]> {
  if (!ids.length) return [];
  const all: T[] = [];
  for (let i = 0; i < ids.length; i += 1000) {
    const { data } = await make(ids.slice(i, i + 1000));
    if (data) all.push(...data);
  }
  return all;
}

function normPhone(raw: unknown): string | null {
  if (!raw) return null;
  let d = String(raw).replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 11 && d[0] === '7') return d;
  if (d.length === 10) return '7' + d;
  return null;
}

async function writeActivity(leadId: string, branchId: string, kind: string, text: string, author: string, meta?: Record<string, unknown>) {
  await supabase.from('crm_lead_activity').insert({ branch_id: branchId, lead_id: leadId, kind, text, author, meta: meta ?? {} });
}

// In-memory sync status
let syncStatus: { status: string; result?: Record<string, unknown>; error?: string; started_at?: string; finished_at?: string } = { status: 'idle' };

async function runSyncBg(): Promise<void> {
  const locked = await acquireLock(JOB, 10 * 60);
  if (!locked) { syncStatus = { ...syncStatus, status: 'already_running' }; return; }
  syncStatus = { status: 'running', started_at: new Date().toISOString() };
  try {
    const result = await runCrmLeadsSync();
    syncStatus = { status: 'done', result, started_at: syncStatus.started_at, finished_at: new Date().toISOString() };
  } catch (e) {
    syncStatus = { status: 'error', error: String(e), started_at: syncStatus.started_at, finished_at: new Date().toISOString() };
    console.error('[crm-leads-sync] error:', e);
  } finally {
    await releaseLock(JOB);
  }
}

export function buildCrmLeadsRouter(): Router {
  const r = Router();

  // Invalidate funnels cache on any funnel/stage mutation
  r.use(/\/kviz\/api\/crm\/(funnels|funnel-stages)/, (req, _res, next) => {
    if (req.method !== 'GET') cacheInvalidate('funnels');
    next();
  });

  // ── Sync ─────────────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/leads-sync', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const enabled = await isFitbaseSyncEnabled().catch(() => false);
    res.json({ ...syncStatus, enabled });
  });

  r.post('/kviz/api/crm/leads-sync', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const enabled = await isFitbaseSyncEnabled().catch(() => false);
    if (!enabled) { res.status(403).json({ error: 'sync_disabled' }); return; }
    runSyncBg().catch(console.error);
    res.json({ ok: true, status: syncStatus.status });
  });

  // Canonical aliases (must be before /:id routes)
  r.get('/kviz/api/crm/leads/sync/status', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const enabled = await isFitbaseSyncEnabled().catch(() => false);
    res.json({ ...syncStatus, enabled });
  });

  r.post('/kviz/api/crm/leads/sync', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const enabled = await isFitbaseSyncEnabled().catch(() => false);
    if (!enabled) { res.status(403).json({ error: 'sync_disabled' }); return; }
    if (syncStatus.status === 'running') { res.status(409).json({ error: 'Синхронизация уже идёт' }); return; }
    runSyncBg().catch(console.error);
    res.json({ ok: true, status: 'running' });
  });

  // Sync settings (admin): toggle fitbase sync flag
  r.patch('/kviz/api/crm/settings/sync', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const enabled = Boolean((req.body as Record<string, unknown>).enabled);
      if (enabled) { res.status(409).json({ error: 'Включение синхронизации отключено — воронки ведутся в своей CRM' }); return; }
      const branchId = getActiveBranchId(await getSessionWithPerms(req));
      await supabase.from('crm_settings')
        .upsert({ branch_id: branchId, key: 'leads.fitbase_sync_enabled', value: false }, { onConflict: 'branch_id,key' });
      res.json({ ok: true, enabled: false });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Funnel settings (show_stage_helper)
  r.get('/kviz/api/crm/settings/funnels', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { data } = await supabase.from('crm_settings').select('key,value').eq('branch_id', branchId)
        .in('key', ['funnels.show_stage_helper']);
      const map: Record<string, unknown> = {};
      for (const row of data ?? []) map[(row as Record<string,unknown>).key as string] = (row as Record<string,unknown>).value;
      res.json({ show_stage_helper: Boolean(map['funnels.show_stage_helper'] ?? false) });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.put('/kviz/api/crm/settings/funnels', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Нет доступа' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      await supabase.from('crm_settings').upsert({ branch_id: branchId, key: 'funnels.show_stage_helper', value: Boolean(b.show_stage_helper) }, { onConflict: 'branch_id,key' });
      await writeAudit('crm_settings', branchId, 'funnels.settings.update', session.display_name);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Fitbase leads one-time import ─────────────────────────────────────────────

  r.post('/kviz/api/crm/fitbase-leads-import/preview', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const groups = await previewFitbaseLeadsImport();
      res.json(groups);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/fitbase-leads-import/run', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    if (importRunStatus.status === 'running') { res.status(409).json({ error: 'Импорт уже запущен' }); return; }
    const mapping = (req.body as Record<string, unknown>).mapping as Record<string, string> | undefined;
    if (!mapping || typeof mapping !== 'object') { res.status(400).json({ error: 'mapping required' }); return; }
    runFitbaseLeadsImportBg(mapping).catch(console.error);
    res.json({ ok: true });
  });

  r.get('/kviz/api/crm/fitbase-leads-import/status', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    res.json(importRunStatus);
  });

  // ── Funnels ───────────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/funnels', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const cached = cacheGet<unknown[]>('funnels');
      if (cached) { res.json(cached); return; }
      const [{ data: funnels, error }, { data: stages }, { data: leadRows }] = await Promise.all([
        supabase.from('crm_funnels').select('*').eq('branch_id', branchId).order('sort').order('name'),
        supabase.from('crm_funnel_stages').select('*').eq('branch_id', branchId).order('sort').order('name'),
        supabase.from('crm_leads').select('stage_id').eq('branch_id', branchId).eq('is_archived', false),
      ]);
      if (error) { res.status(500).json({ error: error.message }); return; }

      const countByStage = new Map<string, number>();
      for (const l of leadRows || []) {
        const sid = (l as Record<string, unknown>).stage_id as string;
        if (sid) countByStage.set(sid, (countByStage.get(sid) ?? 0) + 1);
      }

      const stagesByFunnel = new Map<string, unknown[]>();
      const systemStages: unknown[] = [];
      for (const s of stages || []) {
        const st = s as Record<string, unknown>;
        const fid = st.funnel_id as string | null;
        const withCount = { ...st, leads_count: countByStage.get(st.id as string) ?? 0 };
        if (fid) {
          if (!stagesByFunnel.has(fid)) stagesByFunnel.set(fid, []);
          stagesByFunnel.get(fid)!.push(withCount);
        } else {
          systemStages.push(withCount);
        }
      }

      // system stages (funnel_id IS NULL: inbox/success/fail) are included in every active funnel
      const result = (funnels || []).map(f => ({
        ...f,
        stages: [...systemStages, ...(stagesByFunnel.get((f as Record<string, unknown>).id as string) ?? [])],
      }));
      cacheSet('funnels', result);
      res.json(result);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/funnels', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.name) { res.status(400).json({ error: 'Укажите название воронки' }); return; }
      const { data, error } = await supabase.from('crm_funnels').insert({
        branch_id: branchId, name: String(b.name).trim(), sort: Number(b.sort ?? 0), is_active: true,
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Reorder endpoints — must be before /:id to avoid route conflict
  r.patch('/kviz/api/crm/funnels/reorder', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const order = (req.body as Record<string, unknown>).order as string[];
      if (!Array.isArray(order)) { res.status(400).json({ error: 'order: array of ids' }); return; }
      for (let i = 0; i < order.length; i++) {
        await supabase.from('crm_funnels').update({ sort: i }).eq('id', order[i]).eq('branch_id', branchId);
      }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/funnel-stages/reorder', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const order = (req.body as Record<string, unknown>).order as string[];
      if (!Array.isArray(order)) { res.status(400).json({ error: 'order: array of ids' }); return; }
      for (let i = 0; i < order.length; i++) {
        await supabase.from('crm_funnel_stages').update({ sort: i }).eq('id', order[i]).eq('branch_id', branchId);
      }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/funnels/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if (b.name      !== undefined) upd.name      = String(b.name).trim();
      if (b.sort      !== undefined) upd.sort      = Number(b.sort);
      if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
      if (b.hidden_system_kinds !== undefined) {
        const v = b.hidden_system_kinds as string[];
        const VALID = ['inbox', 'success', 'fail'];
        if (!Array.isArray(v) || !v.every(k => VALID.includes(k))) {
          res.status(400).json({ error: 'hidden_system_kinds: допустимые значения inbox, success, fail' }); return;
        }
        upd.hidden_system_kinds = v;
      }
      const { data, error } = await supabase.from('crm_funnels')
        .update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Reset stage content from STAGE_CONTENT table (admin)
  r.post('/kviz/api/crm/funnels/:id/reset-content', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { data: stages } = await supabase.from('crm_funnel_stages')
        .select('id,name,kind,funnel_id').eq('branch_id', branchId)
        .or(`funnel_id.eq.${req.params.id},funnel_id.is.null`);
      const updated: string[] = [];
      for (const s of (stages || [])) {
        const st = s as Record<string, unknown>;
        const content = STAGE_CONTENT.find(c =>
          st.kind === 'inbox'   ? c.scope === 'inbox' :
          st.kind === 'fail'    ? c.scope === 'fail' :
          st.kind === 'success' ? c.scope === 'success' :
          c.name.toLowerCase() === (st.name as string).toLowerCase()
        );
        if (!content) continue;
        await supabase.from('crm_funnel_stages').update({
          helper: content.helper,
          require_comment: content.require_comment,
          checklist: content.items,
        }).eq('id', st.id).eq('branch_id', branchId);
        updated.push(st.name as string);
      }
      res.json({ ok: true, updated });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/funnels/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { count } = await supabase.from('crm_leads')
        .select('id', { count: 'exact', head: true })
        .eq('funnel_id', req.params.id).eq('is_archived', false).eq('branch_id', branchId);

      const move_funnel_id = (req.body as Record<string, unknown>)?.move_funnel_id as string | undefined;
      if (count && count > 0) {
        if (!move_funnel_id) {
          res.status(409).json({ error: `В воронке ${count} активных заявок — укажите move_funnel_id для переноса` }); return;
        }
        const { data: inboxStage } = await supabase.from('crm_funnel_stages')
          .select('id').eq('branch_id', branchId).eq('kind', 'inbox').is('funnel_id', null).maybeSingle();
        if (!inboxStage) { res.status(422).json({ error: 'inbox_stage_not_found' }); return; }
        await supabase.from('crm_leads')
          .update({ funnel_id: move_funnel_id, stage_id: (inboxStage as Record<string, unknown>).id })
          .eq('funnel_id', req.params.id).eq('is_archived', false).eq('branch_id', branchId);
      }

      await supabase.from('crm_funnel_stages').delete().eq('funnel_id', req.params.id).eq('branch_id', branchId);
      const { error } = await supabase.from('crm_funnels').delete().eq('id', req.params.id).eq('branch_id', branchId);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Get single stage (full data including checklist)
  r.get('/kviz/api/crm/funnel-stages/:id', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { data, error } = await supabase.from('crm_funnel_stages').select('*')
        .eq('id', req.params.id).eq('branch_id', branchId).single();
      if (error) { res.status(404).json({ error: 'Этап не найден' }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Reset single stage content from STAGE_CONTENT (admin)
  r.post('/kviz/api/crm/funnel-stages/:id/reset-content', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { data: st } = await supabase.from('crm_funnel_stages').select('id,name,kind')
        .eq('id', req.params.id).eq('branch_id', branchId).single();
      if (!st) { res.status(404).json({ error: 'Этап не найден' }); return; }
      const s = st as Record<string, unknown>;
      const content = STAGE_CONTENT.find(c =>
        s.kind === 'inbox'   ? c.scope === 'inbox' :
        s.kind === 'fail'    ? c.scope === 'fail' :
        s.kind === 'success' ? c.scope === 'success' :
        c.name.toLowerCase() === (s.name as string).toLowerCase()
      );
      if (!content) { res.status(404).json({ error: 'Шаблон для этого этапа не найден' }); return; }
      await supabase.from('crm_funnel_stages').update({
        helper: content.helper, require_comment: content.require_comment, checklist: content.items,
      }).eq('id', req.params.id).eq('branch_id', branchId);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Funnel stages PATCH/POST/DELETE (admin)
  r.post('/kviz/api/crm/funnel-stages', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.name || !b.funnel_id) { res.status(400).json({ error: 'Укажите название и воронку' }); return; }
      const { data, error } = await supabase.from('crm_funnel_stages').insert({
        branch_id: branchId, funnel_id: b.funnel_id, name: String(b.name).trim(),
        kind: 'normal', sort: Number(b.sort ?? 0), is_archived: false, is_personal: false,
        color: (b.color as string | null) ?? null, background_color: (b.background_color as string | null) ?? null,
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/funnel-stages/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if (b.name             !== undefined) upd.name             = String(b.name).trim();
      if (b.sort             !== undefined) upd.sort             = Number(b.sort);
      if (b.is_archived      !== undefined) upd.is_archived      = Boolean(b.is_archived);
      if (b.color            !== undefined) upd.color            = b.color ?? null;
      if (b.background_color !== undefined) upd.background_color = b.background_color ?? null;
      if (b.memo             !== undefined) {
        const m = b.memo ? String(b.memo) : null;
        if (m && m.length > 1000) { res.status(400).json({ error: 'memo не более 1000 символов' }); return; }
        upd.memo = m;
      }
      if (b.action_label !== undefined) {
        const al = String(b.action_label ?? '').trim();
        if (!al || al.length > 30) { res.status(400).json({ error: 'action_label: 1–30 символов' }); return; }
        upd.action_label = al;
      }
      if (b.helper !== undefined) {
        const h = b.helper as Record<string, unknown>;
        for (const k of ['manager', 'transition', 'important', 'agent']) {
          if (h[k] !== undefined && h[k] !== null && String(h[k]).length > 4000) {
            res.status(400).json({ error: `helper.${k} не более 4000 символов` }); return;
          }
        }
        upd.helper = { manager: h.manager ?? null, transition: h.transition ?? null, important: h.important ?? null, agent: h.agent ?? null };
      }
      if (b.require_comment !== undefined) upd.require_comment = Boolean(b.require_comment);
      if (b.checklist !== undefined) {
        if (!Array.isArray(b.checklist)) { res.status(400).json({ error: 'checklist должен быть массивом' }); return; }
        if (b.checklist.length > 40) { res.status(400).json({ error: 'checklist не более 40 пунктов' }); return; }
        const VALID_TYPES = ['question', 'check', 'text', 'comment', 'multi', 'number', 'date', 'select', 'yesno', 'rating', 'heading', 'info'];
        const TYPES_WITH_OPTIONS = ['question', 'multi', 'select'];
        const TYPES_NO_ANSWER    = ['heading', 'info'];
        const keys = new Set<string>();
        for (const item of b.checklist) {
          const it = item as Record<string, unknown>;
          if (!it.key || String(it.key).length > 50) { res.status(400).json({ error: 'key: 1–50 символов' }); return; }
          if (keys.has(it.key as string)) { res.status(400).json({ error: `key «${it.key}» повторяется` }); return; }
          keys.add(it.key as string);
          if (!VALID_TYPES.includes(it.type as string)) { res.status(400).json({ error: `type: ${VALID_TYPES.join('|')}` }); return; }
          if (!it.label || String(it.label).length > 200) { res.status(400).json({ error: 'label: 1–200 символов' }); return; }
          if (it.hint !== undefined && it.hint !== null && String(it.hint).length > 500) { res.status(400).json({ error: 'hint: до 500 символов' }); return; }
          if (it.who !== 'human' && it.who !== 'auto') { res.status(400).json({ error: 'who: human или auto' }); return; }
          if (TYPES_WITH_OPTIONS.includes(it.type as string)) {
            if (!Array.isArray(it.options) || (it.options as unknown[]).length > 25) {
              res.status(400).json({ error: `options: массив до 25 вариантов для ${it.type}` }); return;
            }
          }
          if (it.type === 'multi' && it.none_option != null) {
            const opts = it.options as unknown[] ?? [];
            const optIds = opts.map(o => typeof o === 'string' ? o : (o as Record<string,unknown>).id);
            if (!optIds.includes(it.none_option)) {
              res.status(400).json({ error: `none_option «${it.none_option}» не найден в options` }); return;
            }
          }
          if (it.show_if) {
            const sf = it.show_if as Record<string, unknown>;
            const VALID_OPS = ['eq','neq','contains','not_contains','not_none','in','gte','lte'];
            if (!sf.key || !VALID_OPS.includes(sf.op as string)) {
              res.status(400).json({ error: 'show_if: нужны key и op' }); return;
            }
          }
        }
        const beforeCount = (b.checklist as unknown[]).length; // already validated
        upd.checklist = (b.checklist as Record<string, unknown>[]).map(it => {
          const noAnswer = TYPES_NO_ANSWER.includes(it.type as string);
          const mapped: Record<string, unknown> = {
            key: it.key, block: it.block ?? '', type: it.type, label: it.label,
            required: noAnswer ? false : Boolean(it.required), who: it.who,
          };
          if (it.hint) mapped.hint = it.hint;
          if (TYPES_WITH_OPTIONS.includes(it.type as string)) mapped.options = it.options ?? [];
          if (it.who === 'auto' && it.rule) mapped.rule = it.rule;
          if (it.show_if) mapped.show_if = it.show_if;
          if (it.none_option != null) mapped.none_option = it.none_option;
          if (it.min != null) mapped.min = Number(it.min);
          if (it.max != null) mapped.max = Number(it.max);
          if (it.allow_other) mapped.allow_other = true;
          return mapped;
        });
        void beforeCount;
      }
      const { data: before } = await supabase.from('crm_funnel_stages').select('checklist')
        .eq('id', req.params.id).eq('branch_id', branchId).maybeSingle();
      const beforeLen = (((before as Record<string,unknown> | null)?.checklist as unknown[] | null)?.length ?? 0);
      const { data, error } = await supabase.from('crm_funnel_stages')
        .update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      emitLive({ topic: 'funnels', action: 'PATCH' });
      if (session && upd.checklist !== undefined) {
        const afterLen = ((upd.checklist as unknown[]).length);
        await writeAudit('funnel_stage', req.params.id, 'checklist.update', session.display_name, { before: beforeLen, after: afterLen });
      }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/funnel-stages/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { data: stage } = await supabase.from('crm_funnel_stages')
        .select('kind').eq('id', req.params.id).eq('branch_id', branchId).maybeSingle();
      if (!stage) { res.status(404).json({ error: 'Этап не найден' }); return; }
      if ((stage as Record<string, unknown>).kind !== 'normal') {
        res.status(409).json({ error: 'Системный этап нельзя удалить — его можно скрыть в настройках воронки' }); return;
      }

      const { count } = await supabase.from('crm_leads')
        .select('id', { count: 'exact', head: true }).eq('stage_id', req.params.id).eq('branch_id', branchId);
      const move_to = (req.body as Record<string, unknown>)?.move_to as string | undefined;
      if (count && count > 0) {
        if (!move_to) {
          res.status(409).json({ error: `Этап используется в ${count} заявках — укажите move_to для переноса`, leads_count: count }); return;
        }
        await supabase.from('crm_leads').update({ stage_id: move_to })
          .eq('stage_id', req.params.id).eq('branch_id', branchId);
      }

      const { error } = await supabase.from('crm_funnel_stages')
        .delete().eq('id', req.params.id).eq('branch_id', branchId);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Hints catalog ────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/hints', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const stage = req.query.stage as string | undefined;
    if (!stage) { res.json([]); return; }
    res.json(HINTS.filter(h => h.stage === stage));
  });

  // ── Leads ─────────────────────────────────────────────────────────────────────

  r.post('/kviz/api/crm/leads/bulk-move', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const lead_ids = b.lead_ids as string[];
      const stage_id = b.stage_id as string;
      const funnel_id = b.funnel_id as string;
      if (!Array.isArray(lead_ids) || !lead_ids.length || !stage_id || !funnel_id) {
        res.status(400).json({ error: 'Нужны lead_ids, stage_id, funnel_id' }); return;
      }
      for (let i = 0; i < lead_ids.length; i += 100) {
        await supabase.from('crm_leads')
          .update({ stage_id, funnel_id })
          .in('id', lead_ids.slice(i, i + 100)).eq('branch_id', branchId);
      }
      res.json({ ok: true, moved: lead_ids.length });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/leads', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      let q = supabase.from('crm_leads').select('*').eq('branch_id', branchId);
      if (req.query.funnel_id)        q = q.eq('funnel_id',        req.query.funnel_id        as string);
      if (req.query.stage_id)         q = q.eq('stage_id',         req.query.stage_id         as string);
      if (!req.query.is_archived || req.query.is_archived === '0') q = q.eq('is_archived', false);
      if (req.query.manager_user_id)  q = q.eq('manager_user_id',  req.query.manager_user_id  as string);
      if (req.query.ad_source_id)     q = q.eq('ad_source_id',     req.query.ad_source_id     as string);
      if (req.query.tag)              q = q.contains('tags', [req.query.tag as string]);
      // List-mode: touch period OR created period (Asia/Yekaterinburg UTC+5)
      const touchFrom = req.query.touch_from as string | undefined;
      const touchTo   = req.query.touch_to   as string | undefined;
      const incOverdue = req.query.include_overdue === '1';
      if (touchFrom && touchTo) {
        const todayUtc5 = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
        const parts: string[] = [
          `and(fb_created_at.gte.${touchFrom},fb_created_at.lte.${touchTo}T23:59:59Z)`,
          `and(next_touch_at.gte.${touchFrom},next_touch_at.lte.${touchTo})`,
        ];
        if (incOverdue) parts.push(`and(next_touch_at.lte.${todayUtc5},next_touch_at.not.is.null)`);
        q = q.or(parts.join(','));
      } else if (incOverdue) {
        const todayUtc5 = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
        q = q.lte('next_touch_at', todayUtc5).not('next_touch_at', 'is', null);
      } else {
        if (req.query.created_from) q = q.gte('fb_created_at', req.query.created_from as string);
        if (req.query.created_to)   q = q.lte('fb_created_at', (req.query.created_to as string) + 'T23:59:59Z');
      }
      if (req.query.search) {
        const s = `%${req.query.search}%`;
        q = q.or(`name.ilike.${s},surname.ilike.${s},phone.ilike.${s},title.ilike.${s}`);
      }

      // Exclude leads of archived clients (but keep leads with no client)
      const { data: deletedClients } = await supabase.from('crm_clients')
        .select('id').eq('branch_id', branchId).eq('is_deleted', true);
      const deletedIds = ((deletedClients ?? []) as Record<string,unknown>[]).map(c => c.id as string).filter(Boolean);
      if (deletedIds.length > 0) {
        q = q.or(`client_id.is.null,client_id.not.in.(${deletedIds.join(',')})`);
      }

      // Hide "fail" stages from users without funnel.lost permission
      if (!can(session, 'funnel.lost', 'view')) {
        const { data: failStages } = await supabase.from('crm_funnel_stages')
          .select('id').eq('branch_id', branchId).eq('kind', 'fail');
        const failIds = ((failStages ?? []) as Record<string,unknown>[]).map(s => s.id as string).filter(Boolean);
        if (failIds.length > 0) q = q.not('stage_id', 'in', `(${failIds.join(',')})`);
      }

      const orderedQ = q.order('fb_created_at', { ascending: false, nullsFirst: false });
      const allLeads: Record<string, unknown>[] = [];
      {
        let pg = 0;
        while (true) {
          const { data: pageData, error: pgErr } = await orderedQ.range(pg * 1000, pg * 1000 + 999);
          if (pgErr) { res.status(500).json({ error: pgErr.message }); return; }
          if (!pageData?.length) break;
          allLeads.push(...pageData as Record<string, unknown>[]);
          if (pageData.length < 1000) break;
          pg++;
        }
      }
      const leads = allLeads;

      // Compute is_duplicate: phone that appears in >1 non-archived leads in this funnel
      let dupPhones = new Set<string>();
      {
        let dupQ = supabase.from('crm_leads').select('phone').eq('branch_id', branchId).eq('is_archived', false).not('phone', 'is', null);
        if (req.query.funnel_id) dupQ = dupQ.eq('funnel_id', req.query.funnel_id as string);
        const allPhoneRows: Record<string, unknown>[] = [];
        let dupPg = 0;
        while (true) {
          const { data: ph } = await dupQ.range(dupPg * 1000, dupPg * 1000 + 999);
          if (!ph?.length) break;
          allPhoneRows.push(...ph as Record<string, unknown>[]);
          if (ph.length < 1000) break;
          dupPg++;
        }
        const phoneCount = new Map<string, number>();
        for (const l of allPhoneRows) {
          const p = l.phone as string | null;
          if (p) phoneCount.set(p, (phoneCount.get(p) ?? 0) + 1);
        }
        for (const [p, c] of phoneCount) { if (c > 1) dupPhones.add(p); }
      }

      let filteredLeads = leads;
      if (req.query.only_duplicates === '1') {
        filteredLeads = filteredLeads.filter(l => {
          const p = l.phone as string | null;
          return p && dupPhones.has(p);
        });
      }

      // Compute is_overdue, qualify_temperature, open_tasks_count
      const ids = filteredLeads.map(l => l.id as string);
      let overdueSet = new Set<string>();
      const tempMap = new Map<string, string>();
      const openTasksMap = new Map<string, number>();
      if (ids.length) {
        const [overdueRows, allAnswers, kanbanTaskRows, legacyTaskRows] = await Promise.all([
          batchIn<Record<string, unknown>>(ids, chunk =>
            supabase.from('crm_lead_tasks').select('lead_id').in('lead_id', chunk).eq('status', 'open').eq('is_overdue', true)
          ),
          batchIn<Record<string, unknown>>(ids, chunk =>
            supabase.from('crm_lead_answers').select('lead_id,item_key,kind,answer_option,answer_text').in('lead_id', chunk).eq('branch_id', branchId)
          ),
          batchIn<Record<string, unknown>>(ids, chunk =>
            supabase.from('staff_cards').select('lead_id').in('lead_id', chunk).eq('is_done', false).eq('is_archived', false)
          ),
          batchIn<Record<string, unknown>>(ids, chunk =>
            supabase.from('crm_lead_tasks').select('lead_id').in('lead_id', chunk).eq('status', 'open')
          ),
        ]);
        overdueSet = new Set(overdueRows.map(t => t.lead_id as string));
        const answersByLead = new Map<string, AnswerRow[]>();
        for (const a of allAnswers) {
          const lid = a.lead_id as string;
          if (!answersByLead.has(lid)) answersByLead.set(lid, []);
          answersByLead.get(lid)!.push(a as unknown as AnswerRow);
        }
        for (const [lid, rows] of answersByLead) {
          const qa = answerRowsToAnswers(rows);
          tempMap.set(lid, computeResult(qa).temperature);
        }
        for (const r of [...kanbanTaskRows, ...legacyTaskRows]) {
          const lid = r.lead_id as string;
          openTasksMap.set(lid, (openTasksMap.get(lid) ?? 0) + 1);
        }
      }

      // Batch-load client names for board icons
      const clientIds = [...new Set(leads
        .map(l => l.client_id as string | null)
        .filter((id): id is string => !!id))];
      const clientNameMap = new Map<string, string>();
      if (clientIds.length) {
        const clientRows = await batchIn<Record<string, unknown>>(clientIds, chunk =>
          supabase.from('crm_clients').select('id,full_name').in('id', chunk)
        );
        for (const c of clientRows) {
          clientNameMap.set(c.id as string, c.full_name as string);
        }
      }

      res.json(filteredLeads.map(l => ({
        ...l,
        is_overdue: overdueSet.has(l.id as string),
        qualify_temperature: tempMap.get(l.id as string) ?? null,
        client_name: clientNameMap.get((l.client_id as string) ?? '') ?? null,
        is_duplicate: dupPhones.has((l.phone as string) ?? ''),
        open_tasks_count: openTasksMap.get(l.id as string) ?? 0,
      })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Backfill: archive leads whose clients are archived (admin only)
  r.post('/kviz/api/crm/leads/backfill-archived-clients', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Нет доступа' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const execute = (req.body as Record<string,unknown>).execute === true;
      const { data: deletedClients } = await supabase.from('crm_clients')
        .select('id').eq('branch_id', branchId).eq('is_deleted', true);
      const deletedIds = ((deletedClients ?? []) as Record<string,unknown>[]).map(c => c.id as string).filter(Boolean);
      if (deletedIds.length === 0) { res.json({ found: 0 }); return; }
      const { data: activeLeads } = await supabase.from('crm_leads')
        .select('id,client_id').eq('branch_id', branchId).eq('is_archived', false).in('client_id', deletedIds);
      const leads = (activeLeads ?? []) as Record<string,unknown>[];
      if (!execute) { res.json({ found: leads.length }); return; }
      if (leads.length > 0) {
        const leadIds = leads.map(l => l.id as string);
        await supabase.from('crm_leads').update({ is_archived: true }).in('id', leadIds).eq('branch_id', branchId);
        const actRows = leadIds.map(lid => ({
          branch_id: branchId, lead_id: lid, kind: 'archive',
          text: 'Клиент в архиве — заявка архивирована (пакетно)', author: session.display_name, meta: {},
        }));
        await supabase.from('crm_lead_activity').insert(actRows);
        await writeAudit('crm_leads_backfill', branchId, 'archive_deleted_clients', session.display_name, { count: leadIds.length });
      }
      res.json({ ok: true, archived: leads.length });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/leads', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Нет доступа' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const clientId = b.client_id ? String(b.client_id) : null;

      let name: string, phone: string, surname: string;
      if (clientId) {
        // Get name/phone from crm_clients
        const { data: cl } = await supabase.from('crm_clients')
          .select('full_name,phone').eq('id', clientId).eq('branch_id', branchId).maybeSingle();
        if (!cl) { res.status(400).json({ error: 'Клиент не найден' }); return; }
        const parts = ((cl as Record<string,unknown>).full_name as string ?? '').trim().split(/\s+/);
        name = parts[0] ?? '—';
        surname = parts.slice(1).join(' ');
        phone = normPhone((cl as Record<string,unknown>).phone) ?? '';
      } else {
        name = String(b.name ?? '').trim();
        if (!name) { res.status(400).json({ error: 'Укажите имя' }); return; }
        phone = normPhone(b.phone) ?? '';
        if (!phone) { res.status(400).json({ error: 'Укажите корректный номер телефона' }); return; }
        surname = String(b.surname ?? '').trim();
      }

      // Find funnel: by funnel_id param or first active funnel named "Новые заявки"
      const { data: funnels } = await supabase.from('crm_funnels')
        .select('id,name').eq('branch_id', branchId).eq('is_active', true);
      const funnelList = (funnels || []) as Record<string, unknown>[];
      let funnel: Record<string, unknown> | undefined;
      if (b.funnel_id) {
        funnel = funnelList.find(f => f.id === b.funnel_id);
      } else {
        funnel = funnelList.find(f => (f.name as string ?? '').toLowerCase().includes('новые заявки')) ?? funnelList[0];
      }
      if (!funnel) { res.status(422).json({ error: 'funnel_not_found' }); return; }

      // Find system inbox stage
      const { data: inboxStage } = await supabase.from('crm_funnel_stages')
        .select('id').eq('branch_id', branchId).eq('kind', 'inbox').is('funnel_id', null).maybeSingle();
      if (!inboxStage) { res.status(422).json({ error: 'inbox_stage_not_found' }); return; }

      // Duplicate check
      if (!b.force) {
        const dupQ = supabase.from('crm_leads').select('id').eq('branch_id', branchId).eq('is_archived', false);
        const { data: dup } = clientId
          ? await dupQ.eq('client_id', clientId).maybeSingle()
          : await dupQ.eq('phone', phone).maybeSingle();
        if (dup) { res.status(409).json({ error: 'duplicate', lead_id: (dup as Record<string, unknown>).id }); return; }
      }

      const title = [name, surname].filter(Boolean).join(' ');
      const funnelId = funnel.id as string;
      const stageId = (inboxStage as Record<string, unknown>).id as string;

      const { data, error } = await supabase.from('crm_leads').insert({
        branch_id: branchId, origin: 'manual', fitbase_id: null,
        title, name, surname: surname || null, phone,
        funnel_id: funnelId, stage_id: stageId,
        ...(clientId ? { client_id: clientId } : {}),
        budget: '0', tags: [], custom_fields: {},
        fb_created_at: new Date().toISOString(),
        synced_at: new Date().toISOString(),
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      const leadId = (data as Record<string, unknown>).id as string;
      await writeActivity(leadId, branchId, 'created', 'Заявка создана вручную', session.display_name);
      runLeadRules({ type: 'lead_created', leadId }).catch(console.error);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Check phone duplicates (before /:id to avoid route conflict) ───────────────
  r.get('/kviz/api/crm/leads/check-phone', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    const phone = normPhone(String(req.query.phone ?? ''));
    if (!phone) { res.json({ leads: [], clients: [] }); return; }
    try {
      const [leadsRes, clientsRes] = await Promise.all([
        supabase.from('crm_leads')
          .select('id,title,name,surname,stage_id,funnel_id,manager_user_id,fitbase_manager_name')
          .eq('branch_id', branchId).eq('phone', phone).eq('is_archived', false).limit(5),
        supabase.from('crm_clients')
          .select('id,full_name,phone').eq('branch_id', branchId).eq('phone', phone).eq('is_deleted', false).limit(5),
      ]);
      if (leadsRes.error) console.error('[check-phone] leads:', leadsRes.error.message);
      if (clientsRes.error) console.error('[check-phone] clients:', clientsRes.error.message);
      res.json({ leads: leadsRes.data || [], clients: clientsRes.data || [] });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/leads/:id', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const [{ data, error }, { data: ansRows }] = await Promise.all([
        supabase.from('crm_leads').select('*').eq('id', req.params.id).eq('branch_id', branchId).single(),
        supabase.from('crm_lead_answers').select('item_key,kind,answer_option,answer_text')
          .eq('branch_id', branchId).eq('lead_id', req.params.id),
      ]);
      if (error || !data) { res.status(404).json({ error: 'Не найдено' }); return; }
      let qualify = null;
      if (ansRows && ansRows.length > 0) {
        const qa = answerRowsToAnswers(ansRows as unknown as AnswerRow[]);
        const qr = computeResult(qa);
        qualify = { score: qr.score, temperature: qr.temperature, warnings: qr.warnings, flags: qr.flags };
      }
      const clientId = (data as Record<string, unknown>).client_id as string | null;
      let client: Record<string, unknown> | null = null;
      if (clientId) {
        const { data: cl } = await supabase.from('crm_clients')
          .select('id,full_name,phone,status').eq('id', clientId).maybeSingle();
        if (cl) client = cl as Record<string, unknown>;
      }
      res.json({ ...data, qualify, client });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/leads/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = { updated_at: new Date().toISOString() };
      const stringFields = ['title', 'name', 'surname', 'patronymic', 'email', 'instagram', 'telegram', 'description', 'budget', 'utm_campaign', 'utm_source', 'utm_medium', 'utm_term', 'utm_content', 'lost_comment'];
      for (const f of stringFields) if (b[f] !== undefined) upd[f] = b[f] ?? null;
      if (b.phone       !== undefined) {
        const p = b.phone as string | null;
        if (p) { let d = p.replace(/\D/g, ''); if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1); upd.phone = d.length === 11 && d[0] === '7' ? d : d.length === 10 ? '7' + d : null; }
        else upd.phone = null;
      }
      if (b.funnel_id       !== undefined) upd.funnel_id       = b.funnel_id ?? null;
      if (b.stage_id        !== undefined) upd.stage_id        = b.stage_id  ?? null;
      if (b.stage_id        !== undefined) upd.stage_changed_at = new Date().toISOString();
      if (b.ad_source_id    !== undefined) upd.ad_source_id    = b.ad_source_id ?? null;
      if (b.manager_user_id !== undefined) {
        if (!canDo(session, 'funnel.assign', 'edit') && !can(session, 'funnel.leads', 'edit') && session.role !== 'admin') {
          res.status(403).json({ error: 'Нет доступа: assign — funnel.leads' }); return;
        }
        upd.manager_user_id = b.manager_user_id ?? null;
      }
      if (b.client_id       !== undefined) upd.client_id       = b.client_id ?? null;
      if (b.lost_reason_id  !== undefined) upd.lost_reason_id  = b.lost_reason_id ?? null;
      if (b.is_archived     !== undefined) upd.is_archived     = Boolean(b.is_archived);
      if (b.is_archived === true)          upd.archived_at     = new Date().toISOString();
      if (b.tags            !== undefined) upd.tags            = Array.isArray(b.tags) ? b.tags : [];
      if (b.is_duplicate    !== undefined) upd.is_duplicate    = Boolean(b.is_duplicate);
      if (b.notes           !== undefined) {
        upd.notes = b.notes ?? null;
        upd.notes_updated_at = new Date().toISOString();
        upd.notes_updated_by = session.display_name;
      }
      if (b.next_touch_at   !== undefined) upd.next_touch_at   = b.next_touch_at ?? null;

      const { data, error } = await supabase.from('crm_leads')
        .update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }

      // Record stage change in activity
      if (b.stage_id !== undefined) {
        const { data: stage } = await supabase.from('crm_funnel_stages').select('name').eq('id', b.stage_id as string).single();
        await writeActivity(req.params.id, branchId, 'stage_change', `Этап → ${stage?.name ?? 'Unknown'}`, session.display_name);
      }
      if (b.notes !== undefined) {
        await writeAudit('crm_lead', req.params.id, 'notes_updated', session.display_name, { text: String(b.notes ?? '').slice(0, 100) });
      }
      if (b.client_id !== undefined) {
        if (b.client_id) {
          const { data: cl } = await supabase.from('crm_clients').select('full_name').eq('id', b.client_id as string).maybeSingle();
          await writeActivity(req.params.id, branchId, 'system', `Связана с карточкой клиента: ${(cl as Record<string,unknown> | null)?.full_name ?? 'Клиент'}`, session.display_name);
        } else {
          await writeActivity(req.params.id, branchId, 'system', 'Отвязана от карточки клиента', session.display_name);
        }
      }

      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/leads/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { error } = await supabase.from('crm_leads')
        .delete().eq('id', req.params.id).eq('branch_id', branchId);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Lead client link/unlink/create ────────────────────────────────────────────

  function maskLeadPhone(p: string): string { return `+7 7•• ••• •• ${p.slice(-2)}`; }

  r.post('/kviz/api/crm/leads/:id/link-client', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'funnel.leads', 'edit') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет права изменять заявки' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const clientId = b.client_id ? String(b.client_id) : null;
      if (!clientId) { res.status(400).json({ error: 'client_id обязателен' }); return; }
      const { data: cl } = await supabase.from('crm_clients')
        .select('id,full_name,phone,status').eq('id', clientId).eq('branch_id', branchId).eq('is_deleted', false).maybeSingle();
      if (!cl) { res.status(400).json({ error: 'Клиент не найден' }); return; }
      const clRow = cl as Record<string, unknown>;
      // Check if client already has another active lead (unless force)
      if (!b.force) {
        const { data: existing } = await supabase.from('crm_leads')
          .select('id,title,name,surname,stage_id').eq('branch_id', branchId)
          .eq('client_id', clientId).eq('is_archived', false)
          .neq('id', req.params.id).maybeSingle();
        if (existing) {
          const el = existing as Record<string, unknown>;
          const { data: stage } = await supabase.from('crm_funnel_stages').select('name').eq('id', el.stage_id as string).maybeSingle();
          const title = (el.title ?? [el.name, el.surname].filter(Boolean).join(' ') ?? 'Заявка') as string;
          res.status(409).json({ error: 'client_has_lead', lead_id: el.id, title, stage_name: (stage as Record<string, unknown> | null)?.name ?? null });
          return;
        }
      }
      const upd: Record<string, unknown> = { client_id: clientId };
      // Copy phone from client if lead has none
      const { data: lead } = await supabase.from('crm_leads').select('phone').eq('id', req.params.id).eq('branch_id', branchId).single();
      if (lead && !(lead as Record<string, unknown>).phone && clRow.phone) upd.phone = clRow.phone;
      const { data: updated, error } = await supabase.from('crm_leads')
        .update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeActivity(req.params.id, branchId, 'system', `Связана с карточкой клиента: ${clRow.full_name}`, session.display_name);
      await writeAudit('crm_lead', req.params.id, 'client_linked', session.display_name, { client_id: clientId });
      const showPhone = can(session, 'clients.phone', 'view');
      const clientInfo = { id: clRow.id, full_name: clRow.full_name, phone: clRow.phone ? (showPhone ? clRow.phone : maskLeadPhone(clRow.phone as string)) : null, status: clRow.status };
      res.json({ ...updated, client: clientInfo });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/leads/:id/unlink-client', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'funnel.leads', 'edit') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет права изменять заявки' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const { data: lead } = await supabase.from('crm_leads').select('client_id').eq('id', req.params.id).eq('branch_id', branchId).single();
      const prevClientId = (lead as Record<string, unknown> | null)?.client_id as string | null;
      let prevName = 'Клиент';
      if (prevClientId) {
        const { data: cl } = await supabase.from('crm_clients').select('full_name').eq('id', prevClientId).maybeSingle();
        if (cl) prevName = (cl as Record<string, unknown>).full_name as string;
      }
      const { data: updated, error } = await supabase.from('crm_leads')
        .update({ client_id: null }).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeActivity(req.params.id, branchId, 'system', `Отвязана от карточки клиента: ${prevName}`, session.display_name);
      await writeAudit('crm_lead', req.params.id, 'client_unlinked', session.display_name);
      res.json({ ...updated, client: null });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/leads/:id/create-client', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'funnel.leads', 'edit') && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет права изменять заявки' }); return;
    }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      // Defaults from lead
      const { data: lead } = await supabase.from('crm_leads')
        .select('name,surname,phone,ad_source_id,manager_user_id').eq('id', req.params.id).eq('branch_id', branchId).single();
      if (!lead) { res.status(404).json({ error: 'Заявка не найдена' }); return; }
      const lr = lead as Record<string, unknown>;
      const full_name = b.full_name ?? ([lr.name, lr.surname].filter(Boolean).join(' ') || null);
      if (!full_name) { res.status(400).json({ error: 'Укажите ФИО клиента' }); return; }
      const phone = b.phone ?? normPhone(lr.phone);
      const ad_source_id = b.ad_source_id ?? lr.ad_source_id;
      const manager_user_id = (lr.manager_user_id as string | null) ?? session.id;
      const result = await createCrmClient({ full_name, phone, gender: b.gender ?? 'female', ad_source_id, manager_user_id }, session);
      if (!result.ok) {
        if (result.error === 'client_exists') {
          res.status(409).json({ error: 'client_exists', client_id: result.client_id, full_name: result.client_full_name });
          return;
        }
        res.status(result.status).json({ error: result.error });
        return;
      }
      const newClientId = result.data.id as string;
      const { data: updated, error } = await supabase.from('crm_leads')
        .update({ client_id: newClientId }).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeActivity(req.params.id, branchId, 'system', `Создана карточка клиента: ${result.data.full_name}`, session.display_name);
      await writeAudit('crm_lead', req.params.id, 'client_created_linked', session.display_name, { client_id: newClientId });
      const showPhone = can(session, 'clients.phone', 'view');
      const phone2 = result.data.phone as string | null;
      const clientInfo = { id: newClientId, full_name: result.data.full_name, phone: phone2 ? (showPhone ? phone2 : maskLeadPhone(phone2)) : null, status: 'active' };
      res.json({ ...updated, client: clientInfo });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Lead activity ─────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/leads/:id/activity', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const [{ data: acts, error }, { data: ans }] = await Promise.all([
        supabase.from('crm_lead_activity').select('*').eq('branch_id', branchId).eq('lead_id', req.params.id)
          .order('created_at', { ascending: false }).limit(100),
        supabase.from('crm_lead_answers').select('*').eq('branch_id', branchId).eq('lead_id', req.params.id)
          .order('created_at', { ascending: false }).limit(500),
      ]);
      if (error) { res.status(500).json({ error: error.message }); return; }
      // group answers by move_activity_id, expose as kind='answer'
      const answersByMove = new Map<string, unknown[]>();
      for (const a of (ans || [])) {
        const r2 = a as Record<string, unknown>;
        const mid = (r2.move_activity_id ?? 'standalone') as string;
        if (!answersByMove.has(mid)) answersByMove.set(mid, []);
        answersByMove.get(mid)!.push(a);
      }
      const result: unknown[] = [...(acts || [])];
      for (const [mid, items] of answersByMove) {
        if (mid === 'standalone') {
          result.push({ id: `ans-standalone`, kind: 'answer', created_at: (items[0] as Record<string,unknown>).created_at, items });
        }
      }
      result.sort((a, b) => {
        const ta = (a as Record<string,unknown>).created_at as string;
        const tb = (b as Record<string,unknown>).created_at as string;
        return tb.localeCompare(ta);
      });
      res.json(result);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/leads/:id/activity', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Нет доступа' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.text) { res.status(400).json({ error: 'Укажите текст' }); return; }
      const { data, error } = await supabase.from('crm_lead_activity').insert({
        branch_id: branchId, lead_id: req.params.id,
        kind: 'comment', text: String(b.text), author: session.display_name, meta: {},
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Lead move (stage change with optional lost reason) ────────────────────────

  r.post('/kviz/api/crm/leads/:id/move', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Нет доступа' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.stage_id) { res.status(400).json({ error: 'Укажите этап' }); return; }

      const { data: stage } = await supabase.from('crm_funnel_stages')
        .select('id,name,kind,funnel_id,checklist,require_comment').eq('id', b.stage_id as string).single();
      if (!stage) { res.status(400).json({ error: 'Этап не найден' }); return; }

      const st = stage as Record<string, unknown>;
      if (st.kind === 'fail' && !b.lost_reason_id) {
        res.status(400).json({ error: 'Укажите причину отказа' }); return;
      }

      // Build answer lookups for show_if evaluation and validation
      const checklist = (st.checklist as null | Record<string, unknown>[]) ?? [];
      const answers   = Array.isArray(b.answers) ? (b.answers as Record<string, unknown>[]) : [];
      const answerByKey  = new Map<string, { option: string; text: string }>();
      const multiByKey   = new Map<string, Set<string>>();
      for (const a of answers) {
        const key  = String(a.item_key ?? '');
        const kind = String(a.kind ?? '');
        if (kind === 'multi') {
          if (!multiByKey.has(key)) multiByKey.set(key, new Set());
          if (a.answer_option) multiByKey.get(key)!.add(String(a.answer_option));
        } else {
          answerByKey.set(key, { option: String(a.answer_option ?? ''), text: String(a.answer_text ?? '') });
        }
      }
      // Build none_option map for not_none evaluation
      const noneByKey = new Map<string, string | null>();
      for (const it of checklist) {
        const val = it.none_option;
        if (!val) continue;
        noneByKey.set(it.key as string, typeof val === 'boolean' ? '__none__' : String(val));
      }

      // Validate required items (only visible ones — respecting show_if)
      const answeredKeys = new Set([...answerByKey.keys(), ...multiByKey.keys()]);
      const missing = checklist.filter(it => {
        if (!it.required || it.who === 'auto') return false;
        if (it.show_if && !evalShowIf(it.show_if as ShowIfCond, answerByKey, multiByKey, noneByKey)) return false;
        if (it.type === 'multi') return (multiByKey.get(it.key as string)?.size ?? 0) === 0;
        return !answeredKeys.has(it.key as string);
      }).map(it => it.key as string);
      if (missing.length) {
        res.status(400).json({ error: 'required_missing', missing }); return;
      }
      if (st.require_comment && !String(b.comment ?? '').trim()) {
        res.status(400).json({ error: 'comment_required' }); return;
      }

      // Check stop contraindications — require bant_contra_warned acknowledgment
      const stopIds = new Set(CONTRAINDICATIONS.stop.map(c => c.id));
      const contraSelected = Array.from(multiByKey.get('bant_contra') ?? []);
      if (contraSelected.some(id => stopIds.has(id)) && !b.bant_contra_warned) {
        res.status(400).json({ error: 'contra_stop', items: contraSelected.filter(id => stopIds.has(id)) }); return;
      }

      // Validate number item ranges
      for (const a of answers) {
        const key = String(a.item_key ?? '');
        if (!a.answer_text) continue;
        const item = checklist.find(it => it.key === key) as Record<string, unknown> | undefined;
        if (!item || item.type !== 'number') continue;
        const val = Number(a.answer_text);
        if (isNaN(val)) { res.status(400).json({ error: `${item.label}: введите число` }); return; }
        if (item.min != null && val < (item.min as number)) { res.status(400).json({ error: `${item.label}: минимум ${item.min}` }); return; }
        if (item.max != null && val > (item.max as number)) { res.status(400).json({ error: `${item.label}: максимум ${item.max}` }); return; }
      }

      const upd: Record<string, unknown> = {
        stage_id: b.stage_id,
        funnel_id: st.funnel_id ?? null,
        stage_changed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      if (b.lost_reason_id !== undefined) upd.lost_reason_id = b.lost_reason_id ?? null;
      if (b.lost_comment   !== undefined) upd.lost_comment   = b.lost_comment   ?? null;

      const { data, error } = await supabase.from('crm_leads')
        .update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }

      const stageName = st.name as string;
      const { data: actRow } = await supabase.from('crm_lead_activity').insert({
        branch_id: branchId, lead_id: req.params.id,
        kind: 'stage_change', text: `Этап → ${stageName}`, author: session.display_name, meta: {},
      }).select('id').single();

      if (b.comment && String(b.comment).trim()) {
        await writeActivity(req.params.id, branchId, 'comment', String(b.comment).trim(), session.display_name);
      }

      // Write answers
      if (answers.length) {
        const moveActId = (actRow as Record<string, unknown> | null)?.id as string | null;
        const rows = answers.map(a => ({
          branch_id: branchId, lead_id: req.params.id, stage_id: b.stage_id as string,
          move_activity_id: moveActId ?? null,
          item_key: String(a.item_key ?? ''), kind: String(a.kind ?? ''),
          answer_option: (a.answer_option as string | null) ?? null,
          answer_text:   (a.answer_text   as string | null) ?? null,
          author: session.display_name,
        }));
        await supabase.from('crm_lead_answers').insert(rows);
      }

      // Auto-move: "Не удобно говорить" in inbox → "Отложенное решение" + "Перезвонить" task
      const notConvenient = answers.find(
        a => a.item_key === 'inbox_contact_result' && a.answer_option === 'not_convenient',
      );
      if (notConvenient && st.kind === 'inbox') {
        try {
          const { data: delayStage } = await supabase.from('crm_funnel_stages')
            .select('id,name,funnel_id').eq('branch_id', branchId)
            .ilike('name', '%отложен%').maybeSingle();
          if (delayStage) {
            const ds = delayStage as Record<string, unknown>;
            await supabase.from('crm_leads').update({
              stage_id: ds.id, funnel_id: ds.funnel_id ?? (st.funnel_id ?? null),
              stage_changed_at: new Date().toISOString(),
            }).eq('id', req.params.id).eq('branch_id', branchId);
            await writeActivity(req.params.id, branchId, 'stage_change',
              `Этап → ${ds.name} [авто: не удобно говорить]`, 'Автоматика');
            const { data: leadRow } = await supabase.from('crm_leads')
              .select('manager_user_id').eq('id', req.params.id).single();
            const { data: callType } = await supabase.from('crm_task_types')
              .select('id').eq('branch_id', branchId).ilike('name', '%Звонок%').limit(1).maybeSingle();
            const tomorrow = new Date(Date.now() + 5 * 3600_000);
            tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
            tomorrow.setUTCHours(5, 0, 0, 0); // 10:00 UTC+5
            await supabase.from('crm_lead_tasks').insert({
              branch_id: branchId, lead_id: req.params.id,
              type_id: (callType as Record<string, unknown> | null)?.id ?? null,
              description: '[АВТО] Перезвонить (не удобно говорить)',
              due_at: tomorrow.toISOString(), status: 'open',
              created_by: null,
              responsible_user_id: (leadRow as Record<string, unknown> | null)?.manager_user_id ?? null,
              fitbase_responsible: [],
            });
            await writeActivity(req.params.id, branchId, 'task', '[АВТО] Перезвонить (не удобно говорить)', 'Автоматика');
          }
        } catch (e) { console.error('[move] not_convenient auto-move:', e); }
      }

      runLeadRules({ type: 'stage_enter', leadId: req.params.id, stageId: b.stage_id as string }).catch(console.error);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Lead answers ──────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/leads/:id/answers', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      let q = supabase.from('crm_lead_answers').select('*')
        .eq('branch_id', branchId).eq('lead_id', req.params.id)
        .order('created_at', { ascending: false }).limit(500);
      if (req.query.stage_id) q = q.eq('stage_id', req.query.stage_id as string);
      const { data, error } = await q;
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data || []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/leads/:id/answers', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Нет доступа' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const answers = Array.isArray(b.answers) ? (b.answers as Record<string, unknown>[]) : [];
      if (!answers.length) { res.status(400).json({ error: 'Нет ответов' }); return; }
      const stageId = b.stage_id as string | null ?? null;
      const rows = answers.map(a => ({
        branch_id: branchId, lead_id: req.params.id, stage_id: stageId,
        move_activity_id: null, item_key: String(a.item_key ?? ''), kind: String(a.kind ?? ''),
        answer_option: (a.answer_option as string | null) ?? null,
        answer_text:   (a.answer_text   as string | null) ?? null,
        author: session.display_name,
      }));
      const { data, error } = await supabase.from('crm_lead_answers').insert(rows).select();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Lead Fitbase notes ────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/leads/:id/notes', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { data: lead } = await supabase.from('crm_leads')
        .select('fitbase_client_id').eq('id', req.params.id).eq('branch_id', branchId).single();
      if (!lead || !(lead as Record<string, unknown>).fitbase_client_id) { res.json([]); return; }
      const clientId = Number((lead as Record<string, unknown>).fitbase_client_id);
      const notes = await paginateGet(`/note`, { client_id: clientId, page_size: 100 }, 'crm-lead-notes');
      res.json(notes);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Lead tasks ────────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/lead-tasks', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      let q = supabase.from('crm_lead_tasks').select(`
        *,
        crm_leads(id, title, name, surname, funnel_id, stage_id,
          crm_funnels(name),
          crm_funnel_stages(name)
        ),
        crm_task_types(id, name)
      `).eq('branch_id', branchId);

      if (req.query.lead_id)              q = q.eq('lead_id', req.query.lead_id as string);
      if (req.query.status)               q = q.eq('status', req.query.status as string);
      if (req.query.responsible_user_id)  q = q.eq('responsible_user_id', req.query.responsible_user_id as string);
      if (req.query.today === '1' || req.query.today === 'true') {
        const today = todayUtc5();
        q = q.lte('due_at', today + 'T23:59:59Z').eq('status', 'open');
      }
      const { data, error } = await q.order('due_at').limit(500);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data || []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/lead-tasks', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Нет доступа' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.lead_id && !b.client_id) { res.status(400).json({ error: 'Нужен lead_id или client_id' }); return; }
      if (!b.description) { res.status(400).json({ error: 'Укажите описание задачи' }); return; }
      const { data, error } = await supabase.from('crm_lead_tasks').insert({
        branch_id:  branchId,
        lead_id:    (b.lead_id    as string | null) ?? null,
        client_id:  (b.client_id  as string | null) ?? null,
        type_id:    (b.type_id    as string | null) ?? null,
        description: String(b.description),
        due_at:      (b.due_at    as string | null) ?? null,
        is_allday:   Boolean(b.is_allday),
        status:      'open',
        created_by:  session.display_name,
        responsible_user_id: (b.responsible_user_id as string | null) ?? null,
        fitbase_responsible: [],
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      if (b.lead_id) await writeActivity(b.lead_id as string, branchId, 'task', `Задача: ${b.description}`, session.display_name);
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/lead-tasks/:id', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Нет доступа' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if (b.description !== undefined) upd.description = String(b.description);
      if (b.result      !== undefined) upd.result      = b.result ?? null;
      if (b.due_at      !== undefined) upd.due_at      = b.due_at ?? null;
      if (b.is_allday   !== undefined) upd.is_allday   = Boolean(b.is_allday);
      if (b.type_id     !== undefined) upd.type_id     = b.type_id ?? null;
      if (b.responsible_user_id !== undefined) upd.responsible_user_id = b.responsible_user_id ?? null;
      if (b.status !== undefined) {
        upd.status = b.status;
        if (b.status === 'done') { upd.closed_at = new Date().toISOString(); upd.closed_by = session.display_name; }
      }
      const { data, error } = await supabase.from('crm_lead_tasks')
        .update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/lead-tasks/:id', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { error } = await supabase.from('crm_lead_tasks')
        .delete().eq('id', req.params.id).eq('branch_id', branchId);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Lead tags ─────────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/lead-tags', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const cached = cacheGet<unknown[]>('lead-tags');
      if (cached) { res.json(cached); return; }
      const { data, error } = await supabase.from('crm_lead_tags')
        .select('*').eq('branch_id', branchId).order('sort').order('name');
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheSet('lead-tags', data || []); res.json(data || []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/lead-tags', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.name) { res.status(400).json({ error: 'Укажите название тега' }); return; }
      const { data, error } = await supabase.from('crm_lead_tags').insert({
        branch_id: branchId, name: String(b.name).trim(),
        color: (b.color as string | null) ?? null, is_system: false, is_active: true, sort: Number(b.sort ?? 0),
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheInvalidate('lead-tags'); res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/lead-tags/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if (b.name      !== undefined) upd.name      = String(b.name).trim();
      if (b.color     !== undefined) upd.color     = b.color ?? null;
      if (b.sort      !== undefined) upd.sort      = Number(b.sort);
      if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
      const { data, error } = await supabase.from('crm_lead_tags')
        .update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheInvalidate('lead-tags'); res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/lead-tags/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { data: tag } = await supabase.from('crm_lead_tags').select('is_system,name').eq('id', req.params.id).single();
      if (tag?.is_system) { res.status(409).json({ error: `Системный тег «${tag.name}» нельзя удалять` }); return; }
      const { error } = await supabase.from('crm_lead_tags').delete().eq('id', req.params.id).eq('branch_id', branchId);
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheInvalidate('lead-tags'); res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Task types ────────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/task-types', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { data, error } = await supabase.from('crm_task_types')
        .select('*').eq('branch_id', branchId).order('sort').order('name');
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data || []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/task-types', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.name) { res.status(400).json({ error: 'Укажите название' }); return; }
      const { data, error } = await supabase.from('crm_task_types').insert({
        branch_id: branchId, name: String(b.name).trim(), is_active: true, sort: Number(b.sort ?? 0),
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/task-types/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if (b.name      !== undefined) upd.name      = String(b.name).trim();
      if (b.sort      !== undefined) upd.sort      = Number(b.sort);
      if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
      const { data, error } = await supabase.from('crm_task_types')
        .update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/task-types/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { count } = await supabase.from('crm_lead_tasks')
        .select('id', { count: 'exact', head: true }).eq('type_id', req.params.id);
      if (count && count > 0) { res.status(409).json({ error: `Тип используется в ${count} задачах` }); return; }
      const { error } = await supabase.from('crm_task_types').delete().eq('id', req.params.id).eq('branch_id', branchId);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Lost reasons ──────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/lost-reasons', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const cached = cacheGet<unknown[]>('lost-reasons');
      if (cached) { res.json(cached); return; }
      const { data, error } = await supabase.from('crm_lead_lost_reasons')
        .select('*').eq('branch_id', branchId).order('sort').order('name');
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheSet('lost-reasons', data || []); res.json(data || []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/lost-reasons', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.name) { res.status(400).json({ error: 'Укажите причину' }); return; }
      const { data, error } = await supabase.from('crm_lead_lost_reasons').insert({
        branch_id: branchId, name: String(b.name).trim(), is_active: true, sort: Number(b.sort ?? 0),
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheInvalidate('lost-reasons'); res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/lost-reasons/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if (b.name      !== undefined) upd.name      = String(b.name).trim();
      if (b.sort      !== undefined) upd.sort      = Number(b.sort);
      if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
      const { data, error } = await supabase.from('crm_lead_lost_reasons')
        .update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheInvalidate('lost-reasons'); res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/lost-reasons/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { error } = await supabase.from('crm_lead_lost_reasons')
        .delete().eq('id', req.params.id).eq('branch_id', branchId);
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheInvalidate('lost-reasons'); res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Fitbase user map ──────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/fitbase-users', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { data } = await supabase.from('crm_leads')
        .select('fitbase_manager_name,fitbase_manager_id')
        .eq('branch_id', branchId)
        .not('fitbase_manager_name', 'is', null);
      const seen = new Map<string, number>();
      for (const row of data || []) {
        const name = (row as Record<string, unknown>).fitbase_manager_name as string;
        const fbId = (row as Record<string, unknown>).fitbase_manager_id as number | null;
        if (name && !seen.has(name)) seen.set(name, fbId ?? 0);
      }
      res.json([...seen.entries()].map(([name, id]) => ({ fitbase_full_name: name, fitbase_user_id: id })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.get('/kviz/api/crm/fitbase-user-map', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const { data, error } = await supabase.from('crm_fitbase_user_map').select('*');
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data || []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/fitbase-user-map', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const b = req.body as Record<string, unknown>;
      if (!b.fitbase_full_name || !b.user_id) { res.status(400).json({ error: 'Укажите имя Fitbase и пользователя' }); return; }
      const { data, error } = await supabase.from('crm_fitbase_user_map').insert({
        fitbase_full_name: String(b.fitbase_full_name).trim(),
        fitbase_user_id:   b.fitbase_user_id != null ? Number(b.fitbase_user_id) : null,
        user_id:           b.user_id,
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/fitbase-user-map/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if (b.user_id !== undefined) upd.user_id = b.user_id ?? null;
      if (b.fitbase_full_name !== undefined) upd.fitbase_full_name = b.fitbase_full_name ?? null;
      const { data, error } = await supabase.from('crm_fitbase_user_map')
        .update(upd).eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.delete('/kviz/api/crm/fitbase-user-map/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    try {
      const { error } = await supabase.from('crm_fitbase_user_map').delete().eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Recalculate manager_user_id in leads and responsible_user_id in tasks after map changes
  r.post('/kviz/api/crm/fitbase-user-map/recalculate', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { data: map } = await supabase.from('crm_fitbase_user_map').select('fitbase_user_id,fitbase_full_name,user_id');
      const userByFbId  = new Map<number, string>();
      const userByName  = new Map<string, string>();
      for (const u of map || []) {
        const uid = (u as Record<string, unknown>).user_id as string | null;
        if (uid && u.fitbase_user_id != null) userByFbId.set(Number(u.fitbase_user_id), uid);
        if (uid && u.fitbase_full_name) userByName.set(String(u.fitbase_full_name).trim(), uid);
      }

      const { data: leads } = await supabase.from('crm_leads')
        .select('id,fitbase_manager_id,fitbase_manager_name').eq('branch_id', branchId).eq('origin', 'fitbase');
      let leadsUpdated = 0;
      for (const l of leads || []) {
        const lb = l as Record<string, unknown>;
        const uid = (lb.fitbase_manager_id != null ? userByFbId.get(Number(lb.fitbase_manager_id)) : null)
          ?? (lb.fitbase_manager_name ? userByName.get(String(lb.fitbase_manager_name).trim()) : null) ?? null;
        await supabase.from('crm_leads').update({ manager_user_id: uid }).eq('id', lb.id as string);
        leadsUpdated++;
      }

      const { data: tasks } = await supabase.from('crm_lead_tasks')
        .select('id,fitbase_responsible').eq('branch_id', branchId);
      let tasksUpdated = 0;
      for (const t of tasks || []) {
        const tb = t as Record<string, unknown>;
        const responsible = Array.isArray(tb.fitbase_responsible) ? tb.fitbase_responsible : [];
        const firstResp = responsible[0] as Record<string, unknown> | undefined;
        const respFbId = firstResp?.id != null ? Number(firstResp.id) : null;
        const uid = respFbId != null ? userByFbId.get(respFbId) ?? null : null;
        await supabase.from('crm_lead_tasks').update({ responsible_user_id: uid }).eq('id', tb.id as string);
        tasksUpdated++;
      }

      res.json({ ok: true, leadsUpdated, tasksUpdated });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Lead rules ────────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/lead-rules', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const { data, error } = await supabase.from('crm_lead_rules')
        .select('*').eq('branch_id', branchId).order('code');
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data || []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/lead-rules/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    try {
      const b = req.body as Record<string, unknown>;
      const upd: Record<string, unknown> = {};
      if (b.is_enabled !== undefined) upd.is_enabled = Boolean(b.is_enabled);
      if (b.params     !== undefined) upd.params     = b.params ?? {};
      const { data, error } = await supabase.from('crm_lead_rules')
        .update(upd).eq('id', req.params.id).eq('branch_id', branchId).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── App users ─────────────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/app-users', async (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const cached = cacheGet<unknown[]>('app-users');
      if (cached) { res.json(cached); return; }
      const { data, error } = await supabase.from('app_users')
        .select('id,display_name,role').order('display_name');
      if (error) { res.status(500).json({ error: error.message }); return; }
      cacheSet('app-users', data || []); res.json(data || []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── SQL-212: custom field defs guard ──────────────────────────────────────────

  async function checkSql212(): Promise<boolean> {
    try { const { error } = await supabase.from('crm_custom_field_defs').select('id').limit(1); return !error; } catch { return false; }
  }

  // ── Custom field defs ─────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/custom-field-defs', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    if (!await checkSql212()) { res.json([]); return; }
    try {
      const { data, error } = await supabase.from('crm_custom_field_defs')
        .select('*').eq('branch_id', branchId).eq('entity', 'lead')
        .order('sort').order('created_at');
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data || []);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/custom-field-defs', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    const branchId = getActiveBranchId(session);
    if (!await checkSql212()) { res.status(503).json({ error: 'SQL-212 не выполнен' }); return; }
    const { name, kind, options, sort } = req.body;
    if (!String(name ?? '').trim()) { res.status(400).json({ error: 'Укажите название поля' }); return; }
    const VALID_KINDS = ['text', 'number', 'date', 'select', 'checkbox'];
    if (!VALID_KINDS.includes(kind)) { res.status(400).json({ error: 'Недопустимый тип поля' }); return; }
    try {
      const { data, error } = await supabase.from('crm_custom_field_defs').insert({
        branch_id: branchId, entity: 'lead',
        name: String(name).trim(), kind,
        options: Array.isArray(options) ? options : [],
        sort: Number(sort ?? 0),
      }).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.patch('/kviz/api/crm/custom-field-defs/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    if (!await checkSql212()) { res.status(503).json({ error: 'SQL-212 не выполнен' }); return; }
    const { name, kind, options, sort, is_archived } = req.body;
    const patch: Record<string, unknown> = {};
    if (name !== undefined) patch.name = String(name).trim();
    if (kind !== undefined) {
      const VALID_KINDS = ['text', 'number', 'date', 'select', 'checkbox'];
      if (!VALID_KINDS.includes(kind)) { res.status(400).json({ error: 'Недопустимый тип' }); return; }
      patch.kind = kind;
    }
    if (options !== undefined) patch.options = Array.isArray(options) ? options : [];
    if (sort !== undefined) patch.sort = Number(sort);
    if (is_archived !== undefined) patch.is_archived = Boolean(is_archived);
    if (!Object.keys(patch).length) { res.status(400).json({ error: 'Нечего менять' }); return; }
    try {
      const { data, error } = await supabase.from('crm_custom_field_defs')
        .update(patch).eq('id', req.params.id).select().single();
      if (error) { res.status(500).json({ error: error.message }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // Save custom field values on a lead
  r.patch('/kviz/api/crm/leads/:id/custom-fields', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const session = getSession(req)!;
    const { fields } = req.body;
    if (!Array.isArray(fields)) { res.status(400).json({ error: 'fields: массив' }); return; }
    try {
      const { error } = await supabase.from('crm_leads').update({ custom_fields: fields }).eq('id', req.params.id);
      if (error) { res.status(500).json({ error: error.message }); return; }
      await writeAudit('lead', req.params.id, 'custom_fields_update', session.display_name);
      emitLive({ topic: 'leads' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Reconcile ─────────────────────────────────────────────────────────────────
  // Groups: a=closed in FB/open in ours, b=not in FB/open in ours, c=in FB not in ours,
  //         d=а or б but have human activity — shown with per-lead checkboxes

  type ReconcileGroup = 'a' | 'b' | 'c' | 'd';

  interface RecLeadInfo { id: string; name: string; phone: string | null; fitbase_id: number | null; stage_id: string | null; group: ReconcileGroup; fb_stage_name?: string; target_stage_id?: string | null; target_kind?: string; fb_funnel_name?: string; activity_count?: number; d_original?: 'a' | 'b' }
  interface ReconcilePreview { a: RecLeadInfo[]; b: RecLeadInfo[]; c: RecLeadInfo[]; d: RecLeadInfo[]; fetch_ok: boolean; error?: string }

  async function buildReconcilePreview(): Promise<ReconcilePreview> {
    if (!SYNC_BRANCH_ID) return { a: [], b: [], c: [], d: [], fetch_ok: false, error: 'BRANCH_ID не задан' };

    // Load FB leads — throws on fetch error (paginateGet behaviour)
    const fbLeads = await paginateGet('/lead', { page_size: 100 }, 'reconcile-preview');
    const fbFunnels = await paginateGet('/purchase-funnel', { page_size: 100 }, 'reconcile-prev-funnels');

    const fbFunnelNames = new Map<number, string>();
    for (const f of fbFunnels) {
      const fb = f as Record<string, unknown>;
      fbFunnelNames.set(Number(fb.id), String(fb.name ?? ''));
    }

    // Build stage info from our DB (fitbase_id → kind, name, our_id)
    const { data: ourStages } = await supabase.from('crm_funnel_stages')
      .select('id,fitbase_id,kind,name').eq('branch_id', SYNC_BRANCH_ID);
    const fbStageInfo = new Map<number, { kind: string; our_id: string; name: string }>();
    for (const s of ourStages || []) {
      if (s.fitbase_id != null) fbStageInfo.set(Number(s.fitbase_id), { kind: s.kind as string, our_id: s.id as string, name: s.name as string });
    }

    // System terminal stages
    const { data: sysSt } = await supabase.from('crm_funnel_stages')
      .select('id,kind').eq('branch_id', SYNC_BRANCH_ID).is('funnel_id', null);
    const successStageId = (sysSt || []).find(s => s.kind === 'success')?.id ?? null;
    const failStageId    = (sysSt || []).find(s => s.kind === 'fail')?.id ?? null;

    // Parse FB leads — skip test funnels
    type FbLead = { fbId: number; fbStageId: number | null; fbFunnelId: number | null; name: string; phone: string | null; fbStageName: string };
    const fbLeadMap = new Map<number, FbLead>();
    for (const lead of fbLeads) {
      const l = lead as Record<string, unknown>;
      const fbId = Number(l.id);
      const step = l.funnel_step as Record<string, unknown> | null;
      const fbStageId = step?.id != null ? Number(step.id) : null;
      const pf = step ? (step.purchase_funnel as Record<string, unknown> | null) : null;
      const pfId = pf?.id != null ? Number(pf.id) : null;
      if (pfId != null && SYNC_SKIP.has(pfId)) continue;
      const name = [`${l.name ?? ''}`, `${l.surname ?? ''}`].filter(Boolean).join(' ') || String(l.title ?? '') || `#${fbId}`;
      const phone = normPhone(l.phone);
      const fbStName = fbStageId != null ? (fbStageInfo.get(fbStageId)?.name ?? String(fbStageId)) : '—';
      fbLeadMap.set(fbId, { fbId, fbStageId, fbFunnelId: pfId, name, phone, fbStageName: fbStName });
    }

    // Load our open leads with origin=fitbase
    const { data: ourLeads } = await supabase.from('crm_leads')
      .select('id,fitbase_id,name,surname,title,phone,stage_id,is_archived,origin').eq('branch_id', SYNC_BRANCH_ID).eq('is_archived', false).eq('origin', 'fitbase').not('fitbase_id', 'is', null);

    const ourLeadByFbId = new Map<number, Record<string, unknown>>();
    for (const l of ourLeads || []) ourLeadByFbId.set(Number(l.fitbase_id), l as Record<string, unknown>);

    // Group a: closed in FB, open in ours
    const rawA: RecLeadInfo[] = [];
    for (const [fbId, fl] of fbLeadMap) {
      const stageInfo = fl.fbStageId != null ? fbStageInfo.get(fl.fbStageId) : null;
      if (!stageInfo || (stageInfo.kind !== 'success' && stageInfo.kind !== 'fail')) continue;
      const ours = ourLeadByFbId.get(fbId);
      if (!ours) continue;
      const targetStageId = stageInfo.kind === 'success' ? successStageId : failStageId;
      const lname = [`${ours.name ?? ''}`, `${ours.surname ?? ''}`].filter(Boolean).join(' ') || String(ours.title ?? '') || `#${fbId}`;
      rawA.push({ id: ours.id as string, name: lname, phone: ours.phone as string | null, fitbase_id: fbId, stage_id: ours.stage_id as string | null, group: 'a', fb_stage_name: fl.fbStageName, target_stage_id: targetStageId, target_kind: stageInfo.kind });
    }

    // Group b: not in FB, our open with origin=fitbase
    const rawB: RecLeadInfo[] = [];
    for (const [fbId, ours] of ourLeadByFbId) {
      if (fbLeadMap.has(fbId)) continue; // still in FB
      // Skip if already in group a (would be caught above, but double-check)
      const lname = [`${ours.name ?? ''}`, `${ours.surname ?? ''}`].filter(Boolean).join(' ') || String(ours.title ?? '') || `#${fbId}`;
      rawB.push({ id: ours.id as string, name: lname, phone: ours.phone as string | null, fitbase_id: fbId, stage_id: ours.stage_id as string | null, group: 'b' });
    }

    // Group c: in FB, not in ours
    const { data: allOurFbLeads } = await supabase.from('crm_leads')
      .select('fitbase_id').eq('branch_id', SYNC_BRANCH_ID).not('fitbase_id', 'is', null);
    const allOurFbIds = new Set((allOurFbLeads || []).map(l => Number(l.fitbase_id)));
    const groupC: RecLeadInfo[] = [];
    for (const [fbId, fl] of fbLeadMap) {
      if (allOurFbIds.has(fbId)) continue;
      const funnelName = fl.fbFunnelId != null ? (fbFunnelNames.get(fl.fbFunnelId) ?? '') : '';
      groupC.push({ id: '', name: fl.name, phone: fl.phone, fitbase_id: fbId, stage_id: null, group: 'c', fb_stage_name: fl.fbStageName, fb_funnel_name: funnelName });
    }

    // Detect "touched" leads from a & b (group d)
    const abIds = [...rawA, ...rawB].map(l => l.id);
    let touchedIds = new Set<string>();
    if (abIds.length) {
      // Activity by humans (not Fitbase/Система)
      const actChunks = await batchIn<{ lead_id: string }>(abIds, chunk =>
        supabase.from('crm_lead_activity').select('lead_id').in('lead_id', chunk).not('author', 'in', '("Fitbase","Система")')
      );
      for (const a of actChunks) touchedIds.add(a.lead_id);
      // Any tasks
      const taskChunks = await batchIn<{ lead_id: string }>(abIds, chunk =>
        supabase.from('crm_lead_tasks').select('lead_id').in('lead_id', chunk)
      );
      for (const t of taskChunks) touchedIds.add(t.lead_id);
    }

    const groupD: RecLeadInfo[] = [];
    const groupA: RecLeadInfo[] = [];
    const groupB: RecLeadInfo[] = [];

    for (const l of rawA) {
      if (touchedIds.has(l.id)) groupD.push({ ...l, group: 'd', d_original: 'a' });
      else groupA.push(l);
    }
    for (const l of rawB) {
      if (touchedIds.has(l.id)) groupD.push({ ...l, group: 'd', d_original: 'b' });
      else groupB.push(l);
    }

    return { a: groupA, b: groupB, c: groupC, d: groupD, fetch_ok: true };
  }

  r.post('/kviz/api/crm/leads/reconcile/preview', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    if (!SYNC_BRANCH_ID) { res.status(500).json({ error: 'BRANCH_ID не задан' }); return; }
    try {
      const preview = await buildReconcilePreview();
      res.json(preview);
    } catch (e) {
      res.status(500).json({ error: `Ошибка загрузки Fitbase: ${String(e)}` });
    }
  });

  r.post('/kviz/api/crm/leads/reconcile/apply', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    if (!SYNC_BRANCH_ID) { res.status(500).json({ error: 'BRANCH_ID не задан' }); return; }
    const session = getSession(req)!;
    const { apply_a, apply_b, apply_c, apply_d_ids } = req.body as { apply_a?: boolean; apply_b?: boolean; apply_c?: boolean; apply_d_ids?: string[] };
    const dIds = new Set<string>(Array.isArray(apply_d_ids) ? apply_d_ids : []);

    try {
      const preview = await buildReconcilePreview();
      if (!preview.fetch_ok) { res.status(500).json({ error: preview.error || 'Ошибка Fitbase' }); return; }

      const now = new Date().toISOString();
      const undoActions: Record<string, unknown>[] = [];

      // Group a: move to success/fail stage
      const toA = apply_a ? preview.a : preview.d.filter(l => dIds.has(l.id) && l.d_original === 'a');
      for (const l of toA) {
        if (!l.target_stage_id) continue;
        const { data: prev } = await supabase.from('crm_leads').select('stage_id').eq('id', l.id).single();
        await supabase.from('crm_leads').update({ stage_id: l.target_stage_id, stage_changed_at: now }).eq('id', l.id);
        await writeActivity(l.id, SYNC_BRANCH_ID, 'stage_change', `Сверка с Fitbase: закрыта (${l.target_kind === 'success' ? 'успех' : 'отказ'})`, session.display_name);
        undoActions.push({ type: 'stage_change', lead_id: l.id, prev_stage_id: (prev as Record<string, unknown> | null)?.stage_id ?? null });
      }

      // Group b: archive
      const toB = apply_b ? preview.b : [];
      const dBLeads = preview.d.filter(l => dIds.has(l.id) && l.d_original === 'b');
      for (const l of [...toB, ...dBLeads]) {
        await supabase.from('crm_leads').update({ is_archived: true, archived_at: now }).eq('id', l.id);
        await writeActivity(l.id, SYNC_BRANCH_ID, 'system', 'Сверка с Fitbase: заявка убрана в архив (нет в FB)', session.display_name);
        undoActions.push({ type: 'archive', lead_id: l.id });
      }

      // Group c: add new leads
      let addedCount = 0;
      if (apply_c && preview.c.length > 0) {
        const [fbLeads, { data: stagesData }, { data: adSrcs }, { data: userMap }, { data: clients }] = await Promise.all([
          paginateGet('/lead', { page_size: 100 }, 'reconcile-apply-c'),
          supabase.from('crm_funnel_stages').select('id,fitbase_id,funnel_id,kind').eq('branch_id', SYNC_BRANCH_ID),
          supabase.from('crm_ad_sources').select('id,fitbase_id'),
          supabase.from('crm_fitbase_user_map').select('fitbase_user_id,fitbase_full_name,user_id'),
          supabase.from('crm_clients').select('id,fitbase_client_id').not('fitbase_client_id', 'is', null),
        ]);
        const { data: defFunnel } = await supabase.from('crm_funnels').select('id').eq('branch_id', SYNC_BRANCH_ID).ilike('name', '%новые заявки%').limit(1).maybeSingle();
        const defaultFunnelId: string | null = (defFunnel as { id?: string } | null)?.id ?? null;

        const stageMap = new Map<number, { id: string; funnel_id: string | null }>();
        for (const s of stagesData || []) stageMap.set(Number(s.fitbase_id), { id: s.id as string, funnel_id: s.funnel_id as string | null });

        const adMap = new Map<number, string>();
        for (const a of adSrcs || []) if (a.fitbase_id != null) adMap.set(Number(a.fitbase_id), a.id as string);
        const userByFbId = new Map<number, string>(); const userByName = new Map<string, string>();
        for (const u of userMap || []) {
          const uid = (u as Record<string, unknown>).user_id as string | null;
          if (uid && u.fitbase_user_id != null) userByFbId.set(Number(u.fitbase_user_id), uid);
          if (uid && u.fitbase_full_name) userByName.set(String(u.fitbase_full_name).trim(), uid);
        }
        const clientMap = new Map<number, string>();
        for (const c of clients || []) if (c.fitbase_client_id != null) clientMap.set(Number(c.fitbase_client_id), c.id as string);

        const maps = { adMap, userByFbId, userByName, clientMap };
        const cFbIds = new Set(preview.c.map(l => l.fitbase_id));
        const addRows: Record<string, unknown>[] = [];

        for (const lead of fbLeads) {
          const l = lead as Record<string, unknown>;
          const fbId = Number(l.id);
          if (!cFbIds.has(fbId)) continue;
          const step = l.funnel_step as Record<string, unknown> | null;
          const fbStageId = step?.id != null ? Number(step.id) : null;
          const pf = step ? (step.purchase_funnel as Record<string, unknown> | null) : null;
          const pfId = pf?.id != null ? Number(pf.id) : null;
          if (pfId != null && SYNC_SKIP.has(pfId)) continue;
          if (fbStageId == null) continue;
          const stageInfo = stageMap.get(fbStageId) ?? null;
          if (!stageInfo) continue;
          const funnelId = stageInfo.funnel_id ?? defaultFunnelId;
          const row = buildFbLeadRow(l, stageInfo.id, funnelId, fbStageId, maps as FbLeadMaps, null, now);
          addRows.push(row);
        }

        for (let i = 0; i < addRows.length; i += 100) {
          const { data: inserted } = await supabase.from('crm_leads')
            .upsert(addRows.slice(i, i + 100), { onConflict: 'fitbase_id' }).select('id');
          addedCount += (inserted || []).length;
          for (const r2 of inserted || []) {
            undoActions.push({ type: 'added', lead_id: (r2 as Record<string, unknown>).id as string });
          }
        }
      }

      // Store undo record
      if (undoActions.length > 0) {
        await supabase.from('crm_lead_reconcile').insert({
          branch_id: SYNC_BRANCH_ID, created_by: session.display_name, actions: undoActions,
        });
      }

      emitLive({ topic: 'leads' });
      res.json({ ok: true, changed_a: toA.length, changed_b: toB.length + dBLeads.length, added_c: addedCount });
    } catch (e) {
      res.status(500).json({ error: `Ошибка при применении: ${String(e)}` });
    }
  });

  r.post('/kviz/api/crm/leads/reconcile/undo', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    if (!SYNC_BRANCH_ID) { res.status(500).json({ error: 'BRANCH_ID не задан' }); return; }
    const session = getSession(req)!;
    try {
      const { data: last } = await supabase.from('crm_lead_reconcile')
        .select('*').eq('branch_id', SYNC_BRANCH_ID).is('undone_at', null).order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (!last) { res.status(404).json({ error: 'Нет сверки для отмены' }); return; }
      const rec = last as Record<string, unknown>;
      const actions = Array.isArray(rec.actions) ? rec.actions as Record<string, unknown>[] : [];

      for (const act of actions) {
        if (act.type === 'stage_change') {
          await supabase.from('crm_leads').update({ stage_id: act.prev_stage_id ?? null, stage_changed_at: null }).eq('id', act.lead_id);
        } else if (act.type === 'archive') {
          await supabase.from('crm_leads').update({ is_archived: false, archived_at: null }).eq('id', act.lead_id);
        } else if (act.type === 'added') {
          await supabase.from('crm_leads').update({ is_archived: true }).eq('id', act.lead_id);
        }
      }

      await supabase.from('crm_lead_reconcile').update({ undone_at: new Date().toISOString(), undone_by: session.display_name }).eq('id', rec.id as string);
      emitLive({ topic: 'leads' });
      res.json({ ok: true, reversed: actions.length });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/leads/reconcile/export.xlsx', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { a = [], b = [], c = [], d = [] } = req.body as { a?: RecLeadInfo[]; b?: RecLeadInfo[]; c?: RecLeadInfo[]; d?: RecLeadInfo[] };
    try {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Сверка заявок');
      ws.columns = [
        { header: 'Группа', key: 'group', width: 10 },
        { header: 'Имя', key: 'name', width: 28 },
        { header: 'Телефон', key: 'phone', width: 16 },
        { header: 'Fitbase ID', key: 'fb_id', width: 14 },
        { header: 'Этап Fitbase', key: 'fb_stage', width: 22 },
        { header: 'Воронка Fitbase', key: 'fb_funnel', width: 22 },
        { header: 'Действие', key: 'action', width: 32 },
      ];
      const GROUP_LABELS: Record<string, string> = {
        a: 'А — закрыть', b: 'Б — в архив', c: 'В — добавить', d: 'Г — наши правки',
      };
      const ACTION_LABELS: Record<string, string> = {
        a: 'Перевести в закрытый этап', b: 'Убрать в архив', c: 'Добавить в нашу воронку', d: 'Показано с выбором',
      };
      ws.getRow(1).font = { bold: true };
      for (const [grp, items] of [['a', a], ['b', b], ['c', c], ['d', d]] as [string, RecLeadInfo[]][]) {
        for (const l of items) {
          ws.addRow({ group: GROUP_LABELS[grp], name: l.name, phone: l.phone ?? '', fb_id: l.fitbase_id ?? '', fb_stage: l.fb_stage_name ?? '', fb_funnel: l.fb_funnel_name ?? '', action: ACTION_LABELS[grp] });
        }
      }
      const buf = await wb.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="reconcile.xlsx"');
      res.send(Buffer.from(buf));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Phone duplicates ──────────────────────────────────────────────────────────

  r.get('/kviz/api/crm/leads/phone-duplicates', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Не авторизован' }); return; }
    const branchId = getActiveBranchId(session);
    try {
      const { data: leads } = await supabase.from('crm_leads')
        .select('id,name,surname,title,phone,origin,stage_id,updated_at,is_archived').eq('branch_id', branchId).eq('is_archived', false).not('phone', 'is', null);
      if (!leads) { res.json([]); return; }

      const phoneGroups = new Map<string, typeof leads>();
      for (const l of leads) {
        const p = String(l.phone ?? '');
        if (!p) continue;
        if (!phoneGroups.has(p)) phoneGroups.set(p, []);
        phoneGroups.get(p)!.push(l);
      }
      const groups = [];
      for (const [phone, group] of phoneGroups) {
        if (group.length < 2) continue;
        // Sort: manual first, then by updated_at desc — default "keep" = last updated
        const sorted = [...group].sort((a, b) => {
          if (a.origin === 'manual' && b.origin !== 'manual') return -1;
          if (a.origin !== 'manual' && b.origin === 'manual') return 1;
          return new Date(b.updated_at as string).getTime() - new Date(a.updated_at as string).getTime();
        });
        groups.push({ phone, leads: sorted.map(l => ({ ...l, display_name: [`${l.name ?? ''}`, `${l.surname ?? ''}`].filter(Boolean).join(' ') || String(l.title ?? '') || l.id })) });
      }
      res.json(groups);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  r.post('/kviz/api/crm/leads/phone-duplicates/merge', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Не авторизован' }); return; }
    const branchId = getActiveBranchId(session);
    const { keep_id, archive_ids } = req.body as { keep_id: string; archive_ids: string[] };
    if (!keep_id || !Array.isArray(archive_ids) || !archive_ids.length) {
      res.status(400).json({ error: 'keep_id и archive_ids обязательны' }); return;
    }
    try {
      const now = new Date().toISOString();
      // Move tasks and activity from archived leads to kept lead, then archive them
      for (let i = 0; i < archive_ids.length; i += 100) {
        const chunk = archive_ids.slice(i, i + 100);
        await supabase.from('crm_lead_tasks').update({ lead_id: keep_id }).in('lead_id', chunk);
        await supabase.from('crm_lead_activity').update({ lead_id: keep_id }).in('lead_id', chunk);
        await supabase.from('crm_leads').update({ is_archived: true, archived_at: now }).in('id', chunk);
      }
      // Activity on kept lead
      await writeActivity(keep_id, branchId, 'system', `Объединено дублей: ${archive_ids.length} заявка(и) переведены в архив`, session.display_name);
      await writeAudit('lead', keep_id, 'duplicate_merge', session.display_name, { archived: archive_ids });
      emitLive({ topic: 'leads' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return r;
}
