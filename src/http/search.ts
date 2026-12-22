import { Router } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can, canDo, scopeOfAction } from './auth';
import { getActiveBranchId, getAllowedBranches } from '../core/branch';

type Session = NonNullable<Awaited<ReturnType<typeof getSessionWithPerms>>>;

/** Escape PostgREST special chars in ilike/or strings. */
function esc(s: string): string {
  return s.replace(/[%_,()]/g, c => '\\' + c);
}

/** Normalize raw query: trim, ё→е, collapse spaces, detect phone. */
function normalizeQ(raw: string): { q: string; phone: string | null } {
  const q = raw.trim().replace(/ё/g, 'е').replace(/\s+/g, ' ');
  const digits = q.replace(/\D/g, '');
  const phone = digits.length >= 7 ? digits.slice(-10) : null;
  return { q, phone };
}

/** True if query looks like a document number (pure digits or prefixed). */
function isDocNum(q: string): boolean {
  return /^(РКО|ПКО|П|ВЗ|ПТ)?\d+$/.test(q.trim());
}

/** Extract plain digits from a doc-number query. */
function docNumDigits(q: string): string {
  return q.replace(/\D/g, '');
}

/** Snippet of KB body around first match, HTML tags stripped. */
function snippet(body: string, q: string, len = 80): string {
  const plain = body.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  const idx = plain.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return plain.slice(0, len);
  const start = Math.max(0, idx - 20);
  return (start > 0 ? '…' : '') + plain.slice(start, start + len) + (start + len < plain.length ? '…' : '');
}

// ── Source functions ──────────────────────────────────────────────────────────

async function searchClients(session: Session, q: string, phone: string | null, limit: number) {
  const isAdmin = session.role === 'admin';
  const hasView = isAdmin || can(session, 'clients.list', 'view');
  if (!hasView) return [];

  const hasPhone = isAdmin || can(session, 'clients.phone', 'view');
  const hasIin   = isAdmin || can(session, 'clients.documents', 'view');

  const scope = isAdmin ? 'network' : scopeOfAction(session, 'clients.list', 'view');
  const allowedBranchIds = getAllowedBranches(session);
  const activeBranchId   = getActiveBranchId(session);

  let query = supabase.from('crm_clients')
    .select('id,full_name,phone,iin,branch_id,crm_client_plans(plan_name,status)')
    .eq('is_deleted', false)
    .limit(limit);

  // Scope filter: own branch unless city/network
  if (!isAdmin && scope !== 'network' && scope !== 'city') {
    if (allowedBranchIds !== 'all') {
      query = query.in('branch_id', allowedBranchIds as string[]);
    } else {
      query = query.eq('branch_id', activeBranchId);
    }
  }

  // Build search condition
  if (phone) {
    query = query.ilike('phone', `%${phone}`);
  } else if (hasIin && /^\d{12}$/.test(q)) {
    query = query.ilike('iin', `%${esc(q)}%`);
  } else {
    query = query.ilike('full_name', `%${esc(q)}%`);
  }

  const { data } = await query;
  if (!data?.length) return [];

  return data.map((r: Record<string, unknown>) => {
    const phone = r.phone as string | null;
    const displayPhone = hasPhone ? (phone ?? '') : (phone ? phone.slice(-2).padStart(phone.length, '*').replace(/\*/g, '').padStart(0, '') + `***-**-${phone.slice(-2)}` : '');
    const plans = (r.crm_client_plans as { plan_name: string; status: string }[] | null) ?? [];
    const activePlan = plans.find(p => p.status === 'active');
    const sub = [displayPhone || null, activePlan?.plan_name ?? null].filter(Boolean).join(' · ');
    return {
      id: String(r.id),
      title: String(r.full_name ?? ''),
      subtitle: sub || undefined,
      open: { kind: 'client', id: String(r.id) },
    };
  });
}

async function searchLeads(session: Session, q: string, phone: string | null, limit: number) {
  const isAdmin = session.role === 'admin';
  const hasView = isAdmin || can(session, 'funnel.leads', 'view');
  if (!hasView) return [];

  const seeAll = isAdmin || !!(session.perms?.['funnel.leads']?.see_all);
  const hasLost = isAdmin || can(session, 'funnel.lost', 'view');

  let query = supabase.from('crm_leads')
    .select('id,name,phone,source,stage,responsible_name,status')
    .eq('is_archived', false)
    .limit(limit);

  if (!seeAll) query = query.eq('responsible_id', session.id);

  if (phone) {
    query = query.ilike('phone', `%${phone}`);
  } else {
    const eq = esc(q);
    query = query.or(`name.ilike.%${eq}%,source.ilike.%${eq}%`);
  }

  const { data } = await query;
  if (!data?.length) return [];

  return (data as Record<string, unknown>[])
    .filter((r) => hasLost || r.status !== 'lost')
    .map((r) => ({
      id: String(r.id),
      title: String(r.name ?? ''),
      subtitle: [r.stage, r.responsible_name].filter(Boolean).join(' · ') || undefined,
      open: { kind: 'lead', id: String(r.id) },
    }));
}

async function searchStaff(session: Session, q: string, limit: number) {
  // Visible to all authenticated users per ТЗ 171 (staff.profile_view right, or fallback to all)
  const qe = esc(q);
  const { data } = await supabase.from('app_users')
    .select('id,display_name,full_name,position,login')
    .eq('is_active', true)
    .is('fired_at', null)
    .or(`display_name.ilike.%${qe}%,full_name.ilike.%${qe}%,position.ilike.%${qe}%,login.ilike.%${qe}%`)
    .limit(limit);
  if (!data?.length) return [];
  return (data as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    title: String(r.display_name ?? r.full_name ?? r.login ?? ''),
    subtitle: r.position ? String(r.position) : undefined,
    open: { kind: 'staff', id: String(r.id) },
  }));
}

async function searchKb(session: Session, q: string, limit: number) {
  // KB visible to all logged-in users
  const qe = esc(q);
  const { data } = await supabase.from('kb_articles')
    .select('id,title,body,section_id')
    .eq('is_archived', false)
    .or(`title.ilike.%${qe}%,body.ilike.%${qe}%`)
    .limit(limit);
  if (!data?.length) return [];
  return (data as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    title: String(r.title ?? ''),
    subtitle: r.body ? snippet(String(r.body), q) : undefined,
    open: { kind: 'kb', id: String(r.id) },
  }));
}

/** Search documents by number. Only run when query looks like a doc number. */
async function searchDocs(session: Session, q: string, limit: number) {
  const isAdmin = session.role === 'admin';
  const num = docNumDigits(q);
  if (!num) return [];
  const numInt = parseInt(num, 10);
  if (isNaN(numInt)) return [];

  const results: SearchItem[] = [];
  const branchId = getActiveBranchId(session);

  // Sales
  if (isAdmin || can(session, 'reports.sales', 'view') || can(session, 'clients.sales', 'view')) {
    const { data } = await supabase.from('crm_sales')
      .select('id,number,client_name,paid_at,total,branch_id')
      .eq('number', numInt)
      .is('is_deleted', null)
      .limit(limit);
    if (data?.length) {
      for (const r of data as Record<string, unknown>[]) {
        const sub = [r.paid_at ? String(r.paid_at).slice(0, 10) : null, r.total ? `${Number(r.total).toLocaleString('ru')} ₸` : null].filter(Boolean).join(' · ');
        results.push({ id: String(r.id), title: `Продажа №${r.number}`, subtitle: (r.client_name ? String(r.client_name) + (sub ? ' · ' + sub : '') : sub) || undefined, open: { kind: 'sale', id: String(r.id) } });
      }
    }
  }

  // Finance docs (RKO/PKO)
  const hasRko = isAdmin || canDo(session, 'finance.rko', 'view');
  const hasPko = isAdmin || canDo(session, 'finance.pko', 'view');
  if (hasRko || hasPko) {
    let fq = supabase.from('finance_cash_docs')
      .select('id,number,kind,amount,doc_date,branch_id,is_deleted')
      .eq('number', numInt)
      .eq('is_deleted', false)
      .limit(limit);
    if (!isAdmin) {
      const kinds: string[] = [];
      if (hasRko) kinds.push('rko');
      if (hasPko) kinds.push('pko');
      fq = fq.in('kind', kinds);
    }
    const { data: fd } = await fq;
    if (fd?.length) {
      for (const r of fd as Record<string, unknown>[]) {
        const lbl = r.kind === 'rko' ? 'РКО' : 'ПКО';
        const sub = [r.doc_date ? String(r.doc_date).slice(0, 10) : null, r.amount ? `${Number(r.amount).toLocaleString('ru')} ₸` : null].filter(Boolean).join(' · ');
        results.push({ id: String(r.id), title: `${lbl} №${r.number}`, subtitle: sub || undefined, open: { kind: 'finance_doc', id: String(r.id) } });
      }
    }
  }

  // Sklad docs
  if (isAdmin || canDo(session, 'sklad.main', 'view')) {
    const { data: sd } = await supabase.from('sklad_docs')
      .select('id,number,kind,status,doc_date,branch_id')
      .eq('number', numInt)
      .eq('branch_id', branchId)
      .limit(limit);
    if (sd?.length) {
      for (const r of sd as Record<string, unknown>[]) {
        const sub = [r.doc_date ? String(r.doc_date).slice(0, 10) : null, r.status].filter(Boolean).join(' · ');
        results.push({ id: String(r.id), title: `Склад №${r.number}`, subtitle: sub || undefined, open: { kind: 'sklad_doc', id: String(r.id) } });
      }
    }
  }

  // Refund requests
  if (isAdmin || can(session, 'bp.refunds', 'view')) {
    const { data: rr } = await supabase.from('crm_refund_requests')
      .select('id,number,amount,status,created_at')
      .eq('number', numInt)
      .limit(limit);
    if (rr?.length) {
      for (const r of rr as Record<string, unknown>[]) {
        const sub = [r.created_at ? String(r.created_at).slice(0, 10) : null, r.amount ? `${Number(r.amount).toLocaleString('ru')} ₸` : null, r.status].filter(Boolean).join(' · ');
        results.push({ id: String(r.id), title: `Возврат №${r.number}`, subtitle: sub || undefined, open: { kind: 'refund', id: String(r.id) } });
      }
    }
  }

  return results;
}

async function searchTasks(session: Session, q: string, limit: number) {
  const isAdmin = session.role === 'admin';
  const hasView = isAdmin || can(session, 'tasks.cards', 'view');
  if (!hasView) return [];

  const seeAll = isAdmin || !!(session.perms?.['tasks.cards']?.see_all);
  const qe = esc(q);

  let query = supabase.from('staff_cards')
    .select('id,title,column_id,due_at,assignee_ids,created_by')
    .eq('is_archived', false)
    .ilike('title', `%${qe}%`)
    .limit(limit);

  if (!seeAll) {
    const uid = session.id;
    query = query.or(`assignee_ids.cs.{"${uid}"},watcher_ids.cs.{"${uid}"},created_by.eq.${uid}`);
  }

  const { data } = await query;
  if (!data?.length) return [];
  return (data as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    title: String(r.title ?? ''),
    subtitle: r.due_at ? `Срок: ${String(r.due_at).slice(0, 10)}` : undefined,
    open: { kind: 'task', id: String(r.id) },
  }));
}

// ── Router ────────────────────────────────────────────────────────────────────

interface SearchItem {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  open: { kind: string; id: string; tab?: string };
}

interface SearchGroup {
  type: string;
  label: string;
  items: SearchItem[];
}

export function buildSearchRouter(): import('express').Router {
  const router = Router();

  router.get('/kviz/api/search', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'Unauthorized' });

    const rawQ = String(req.query.q ?? '').slice(0, 100);
    const typesParam = String(req.query.types ?? '');
    const types = typesParam ? typesParam.split(',').map(s => s.trim()).filter(Boolean) : [];

    const { q, phone } = normalizeQ(rawQ);

    // Minimum length: 2 for text, 3 for digit-only
    const isDigitOnly = /^\d+$/.test(q);
    if (!q || (isDigitOnly ? q.length < 3 : q.length < 2)) {
      return res.json({ groups: [], partial: false });
    }

    const single = types.length === 1;
    const lim6 = 6, lim30 = 30;

    const docFirst = isDocNum(q);

    const wanted = (t: string) => types.length === 0 || types.includes(t);

    // Start timing
    const t0 = Date.now();

    const promises: { key: string; label: string; fn: Promise<SearchItem[]> }[] = [];

    if (docFirst && wanted('docs')) {
      promises.push({ key: 'docs', label: 'Документы', fn: searchDocs(session, q, single ? lim30 : lim6) });
    }
    if (wanted('clients')) {
      promises.push({ key: 'clients', label: 'Клиенты', fn: searchClients(session, q, phone, single ? lim30 : lim6) });
    }
    if (wanted('leads')) {
      promises.push({ key: 'leads', label: 'Заявки', fn: searchLeads(session, q, phone, single ? lim30 : lim6) });
    }
    if (wanted('tasks')) {
      promises.push({ key: 'tasks', label: 'Задачи', fn: searchTasks(session, q, single ? lim30 : lim6) });
    }
    if (wanted('staff')) {
      promises.push({ key: 'staff', label: 'Сотрудники', fn: searchStaff(session, q, single ? lim30 : lim6) });
    }
    if (wanted('kb')) {
      promises.push({ key: 'kb', label: 'База знаний', fn: searchKb(session, q, single ? lim30 : lim6) });
    }
    if (!docFirst && wanted('docs')) {
      promises.push({ key: 'docs', label: 'Документы', fn: searchDocs(session, q, single ? lim30 : lim6) });
    }

    // 2500 ms timeout: sources that miss don't appear, partial=true
    const TIMEOUT = 2500;
    const timer = new Promise<'timeout'>(r => setTimeout(() => r('timeout'), TIMEOUT));

    const settled = await Promise.all(
      promises.map(async (p) => {
        const st = Date.now();
        const result = await Promise.race([p.fn, timer]);
        const elapsed = Date.now() - st;
        if (elapsed > 500) console.log(`[search] slow source '${p.key}': ${elapsed}ms`);
        if (result === 'timeout') return { key: p.key, label: p.label, items: null };
        return { key: p.key, label: p.label, items: result as SearchItem[] };
      }),
    );

    let partial = false;
    const groups: SearchGroup[] = [];
    for (const s of settled) {
      if (s.items === null) { partial = true; continue; }
      if (s.items.length > 0) groups.push({ type: s.key, label: s.label, items: s.items });
    }

    const total = Date.now() - t0;
    if (total > 1000) console.log(`[search] total ${total}ms q="${q}"`);

    res.json({ groups, partial });
  });

  return router;
}
