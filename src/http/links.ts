import { Application } from 'express';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can } from './auth';
import { getActiveBranchId } from '../core/branch';
import { canSeeCard } from '../core/tasks';

type Row = Record<string, unknown>;

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso as string);
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', timeZone: 'Asia/Yekaterinburg' });
}

const SKLAD_KIND_LABELS: Record<string, string> = {
  receipt: 'Поступление',
  transfer: 'Перемещение',
  writeoff: 'Списание',
  reprice: 'Переоценка',
};

const NO_ACCESS = 'Нет доступа';

export function mountLinksRoutes(app: Application): void {
  // GET /kviz/api/links/resolve?items=kind:id,kind:id (max 20)
  app.get('/kviz/api/links/resolve', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Не авторизован' }); return; }

    const branchId = getActiveBranchId(session);
    const raw = String(req.query.items ?? '');
    const pairs = raw.split(',').slice(0, 20).map(s => {
      const [kind, id] = s.split(':');
      return { kind: kind?.trim(), id: id?.trim() };
    }).filter(p => p.kind && p.id && /^[0-9a-f-]{36}$/.test(p.id));

    const result: { kind: string; id: string; label: string | null }[] = [];

    for (const { kind, id } of pairs) {
      let label: string | null = null;
      try {
        if (kind === 'task') {
          // Load card and check canSeeCard for proper participation check
          const { data: card } = await supabase.from('staff_cards')
            .select('title,created_by,assignee_ids,watcher_ids,column_id')
            .eq('id', id).eq('branch_id', branchId).maybeSingle();
          if (card) {
            const c = card as Row;
            const { data: col } = await supabase.from('staff_board_columns').select('board_id').eq('id', c.column_id as string).maybeSingle();
            const boardId = (col as Row | null)?.board_id as string | null;
            let boardMemberIds: string[] | undefined;
            if (boardId) {
              const { data: brd } = await supabase.from('staff_boards').select('member_ids').eq('id', boardId).maybeSingle();
              boardMemberIds = (brd as Row | null)?.member_ids as string[] | undefined;
            }
            if (canSeeCard(session, c as any, boardMemberIds)) {
              label = `Задача: ${String(c.title ?? '').slice(0, 40)}`;
            } else {
              label = NO_ACCESS;
            }
          }
        } else if (kind === 'bp') {
          if (session.role === 'admin' || can(session, 'bp.client_statement', 'view') || can(session, 'bp.expense', 'view')) {
            const { data } = await supabase.from('bp_cards').select('title,number,created_at').eq('id', id).eq('branch_id', branchId).maybeSingle();
            if (data) {
              const r = data as Row;
              label = r.number ? `БП № ${r.number} от ${fmtDate(r.created_at as string)}` : `БП: ${String(r.title ?? '').slice(0, 40)}`;
            } else {
              label = NO_ACCESS;
            }
          } else {
            label = NO_ACCESS;
          }
        } else if (kind === 'lead') {
          if (session.role === 'admin' || can(session, 'funnel.leads', 'view')) {
            const { data } = await supabase.from('crm_leads').select('name,title,created_at').eq('id', id).eq('branch_id', branchId).maybeSingle();
            if (data) {
              const r = data as Row;
              const name = (r.name || r.title || 'Заявка') as string;
              label = `Заявка: ${String(name).slice(0, 40)}`;
            } else {
              label = NO_ACCESS;
            }
          } else {
            label = NO_ACCESS;
          }
        } else if (kind === 'client') {
          if (session.role === 'admin' || can(session, 'clients.list', 'view')) {
            const { data } = await supabase.from('crm_clients').select('full_name').eq('id', id).eq('branch_id', branchId).maybeSingle();
            if (data) label = `Клиент: ${String((data as Row).full_name ?? '').slice(0, 40)}`;
            else label = NO_ACCESS;
          } else {
            label = NO_ACCESS;
          }
        } else if (kind === 'sklad_doc') {
          if (session.role === 'admin' || can(session, 'sklad.main', 'view')) {
            const { data } = await supabase.from('sklad_docs').select('kind,number,doc_date').eq('id', id).eq('branch_id', branchId).maybeSingle();
            if (data) {
              const r = data as Row;
              const kindLabel = SKLAD_KIND_LABELS[r.kind as string] ?? 'Документ';
              label = `${kindLabel} № ${String(r.number ?? '').padStart(6, '0')} от ${fmtDate(r.doc_date as string)}`;
            } else {
              label = NO_ACCESS;
            }
          } else {
            label = NO_ACCESS;
          }
        } else if (kind === 'rko' || kind === 'pko') {
          const permKey = kind === 'pko' ? 'finance.pko' : 'finance.rko';
          if (session.role === 'admin' || can(session, permKey, 'view')) {
            const { data } = await supabase.from('finance_cash_docs').select('kind,number,created_at').eq('id', id).eq('branch_id', branchId).maybeSingle();
            if (data) {
              const r = data as Row;
              const dk = String(r.kind ?? kind).toUpperCase();
              label = `${dk} № ${String(r.number ?? '').padStart(6, '0')} от ${fmtDate(r.created_at as string)}`;
            } else {
              label = NO_ACCESS;
            }
          } else {
            label = NO_ACCESS;
          }
        } else if (kind === 'sale') {
          if (session.role === 'admin' || can(session, 'kassa.window', 'view') || can(session, 'reports.sales', 'view')) {
            const { data } = await supabase.from('crm_sales').select('number,created_at').eq('id', id).eq('branch_id', branchId).maybeSingle();
            if (data) {
              const r = data as Row;
              label = `Продажа № ${String(r.number ?? '').padStart(6, '0')} от ${fmtDate(r.created_at as string)}`;
            } else {
              label = NO_ACCESS;
            }
          } else {
            label = NO_ACCESS;
          }
        } else if (kind === 'refund') {
          if (session.role === 'admin' || can(session, 'kassa.refunds', 'view') || can(session, 'reports.refunds', 'view')) {
            const { data } = await supabase.from('crm_refunds').select('id,created_at').eq('id', id).eq('branch_id', branchId).maybeSingle();
            if (data) label = `Возврат от ${fmtDate((data as Row).created_at as string)}`;
            else label = NO_ACCESS;
          } else {
            label = NO_ACCESS;
          }
        } else if (kind === 'measure') {
          if (session.role === 'admin' || can(session, 'measures.view', 'view')) {
            const { data } = await supabase.from('body_measurements').select('measure_no,created_at').eq('id', id).eq('branch_id', branchId).maybeSingle();
            if (data) {
              const r = data as Row;
              label = `Замер № ${r.measure_no ?? ''} от ${fmtDate(r.created_at as string)}`;
            } else {
              label = NO_ACCESS;
            }
          } else {
            label = NO_ACCESS;
          }
        } else if (kind === 'booking') {
          if (session.role === 'admin' || can(session, 'schedule.main', 'view')) {
            const { data } = await supabase.from('crm_bookings').select('id,starts_at').eq('id', id).eq('branch_id', branchId).maybeSingle();
            if (data) label = `Запись ${fmtDate((data as Row).starts_at as string)}`;
            else label = `Запись`;
          } else {
            label = NO_ACCESS;
          }
        }
      } catch (e) {
        console.error('[links/resolve]', kind, id, (e as Error).message);
      }
      result.push({ kind, id, label });
    }

    res.json({ items: result });
  });
}
