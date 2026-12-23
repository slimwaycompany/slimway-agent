import { Router } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can } from './auth';
import { REPORT_PERM } from '../core/reportFilter';

type Row = Record<string, unknown>;

export function buildReportVariantsRouter(): Router {
  const r = Router();

  // GET /kviz/api/reports/variants?report=X — own + shared variants
  r.get('/kviz/api/reports/variants', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const report = String(req.query.report || '');
    if (!REPORT_PERM[report]) { res.status(400).json({ error: 'Неизвестный отчёт' }); return; }

    const { data, error } = await supabase.from('report_variants')
      .select('id, report, name, owner_id, owner_name, is_shared, settings, created_at, updated_at')
      .eq('report', report)
      .or(`owner_id.eq.${session.id},is_shared.eq.true`)
      .order('created_at', { ascending: false });
    if (error) { res.status(500).json({ error: error.message }); return; }
    // Annotate is_own for client
    res.json((data ?? []).map((v: Row) => ({ ...v, is_own: v.owner_id === session.id })));
  });

  // POST /kviz/api/reports/variants
  r.post('/kviz/api/reports/variants', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { report, name, is_shared, settings } = req.body as Row;

    const reportKey = String(report ?? '');
    if (!REPORT_PERM[reportKey]) { res.status(400).json({ error: 'Неизвестный отчёт' }); return; }
    const trimmedName = String(name ?? '').trim();
    if (!trimmedName) { res.status(400).json({ error: 'Укажите название' }); return; }
    if (trimmedName.length > 80) { res.status(400).json({ error: 'Название до 80 символов' }); return; }
    if (is_shared && session.role !== 'admin' && !can(session, 'reports.variants_shared', 'edit')) {
      res.status(403).json({ error: 'Нет прав на общие варианты' }); return;
    }

    // Check duplicate name for this owner+report
    const { data: dup } = await supabase.from('report_variants')
      .select('id').eq('owner_id', session.id).eq('report', reportKey).eq('name', trimmedName).maybeSingle();
    if (dup) { res.status(409).json({ error: `Вариант «${trimmedName}» уже существует`, exists: true }); return; }

    const settingsObj = (typeof settings === 'object' && settings !== null) ? settings as Record<string, unknown> : {};

    // If is_default, unset from other owner's variants of same report
    if (settingsObj.is_default) {
      const { data: others } = await supabase.from('report_variants')
        .select('id, settings').eq('owner_id', session.id).eq('report', reportKey);
      for (const other of (others ?? []) as Row[]) {
        const s = other.settings as Record<string, unknown> | null;
        if (s?.is_default) {
          const { is_default: _, ...rest } = s;
          await supabase.from('report_variants').update({ settings: rest }).eq('id', other.id);
        }
      }
    }

    const { data: row, error } = await supabase.from('report_variants').insert({
      report: reportKey, name: trimmedName,
      owner_id: session.id, owner_name: String(session.display_name ?? ''),
      is_shared: Boolean(is_shared), settings: settingsObj,
    }).select().single();
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ ...row, is_own: true });
  });

  // PATCH /kviz/api/reports/variants/:id
  r.patch('/kviz/api/reports/variants/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const { data: existing, error: fetchErr } = await supabase.from('report_variants')
      .select('*').eq('id', req.params.id).maybeSingle();
    if (fetchErr) { res.status(500).json({ error: fetchErr.message }); return; }
    if (!existing) { res.status(404).json({ error: 'Вариант не найден' }); return; }

    const v = existing as Row;
    const isOwner = v.owner_id === session.id;
    const isAdmin = session.role === 'admin';
    if (!isOwner && !(isAdmin && v.is_shared)) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    if (req.body.is_shared !== undefined && !isAdmin && !can(session, 'reports.variants_shared', 'edit')) {
      res.status(403).json({ error: 'Нет прав на общие варианты' }); return;
    }

    const upd: Row = { updated_at: new Date().toISOString() };
    if (req.body.name !== undefined) {
      const nm = String(req.body.name ?? '').trim();
      if (!nm || nm.length > 80) { res.status(400).json({ error: 'Название 1–80 символов' }); return; }
      if (nm !== v.name) {
        const { data: dup } = await supabase.from('report_variants')
          .select('id').eq('owner_id', v.owner_id).eq('report', v.report).eq('name', nm).neq('id', req.params.id).maybeSingle();
        if (dup) { res.status(409).json({ error: `Вариант «${nm}» уже существует`, exists: true }); return; }
      }
      upd.name = nm;
    }
    if (req.body.is_shared !== undefined) upd.is_shared = Boolean(req.body.is_shared);
    if (req.body.settings !== undefined) {
      const settingsObj = (typeof req.body.settings === 'object' && req.body.settings !== null) ? req.body.settings as Record<string, unknown> : {};
      if (settingsObj.is_default) {
        const { data: others } = await supabase.from('report_variants')
          .select('id, settings').eq('owner_id', v.owner_id as string).eq('report', v.report as string).neq('id', req.params.id);
        for (const other of (others ?? []) as Row[]) {
          const s = other.settings as Record<string, unknown> | null;
          if (s?.is_default) {
            const { is_default: _, ...rest } = s;
            await supabase.from('report_variants').update({ settings: rest }).eq('id', other.id);
          }
        }
      }
      upd.settings = settingsObj;
    }

    const { data: row, error } = await supabase.from('report_variants')
      .update(upd).eq('id', req.params.id).select().single();
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ ...row, is_own: (row as Row).owner_id === session.id });
  });

  // DELETE /kviz/api/reports/variants/:id
  r.delete('/kviz/api/reports/variants/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const { data: existing } = await supabase.from('report_variants')
      .select('owner_id, is_shared').eq('id', req.params.id).maybeSingle();
    if (!existing) { res.status(404).json({ error: 'Вариант не найден' }); return; }

    const v = existing as Row;
    if (v.owner_id !== session.id && session.role !== 'admin') {
      res.status(403).json({ error: 'Нет прав' }); return;
    }

    const { error } = await supabase.from('report_variants').delete().eq('id', req.params.id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ ok: true });
  });

  return r;
}
