import express, { Application } from 'express';
import multer from 'multer';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, requireAuth, can } from './auth';
import { almatyNow } from '../core/almatyNow';
import { emitLive } from '../core/liveBus';
import { notify } from '../lib/notify';
import { onlineIds } from '../core/presence';
import { getActiveBranchId, FIRST_BRANCH_ID } from '../core/branch';
import { effectiveDay } from '../core/staffSchedule';
import { studioToday } from '../core/studioToday';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

function esc(s: string) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

type Row = Record<string, unknown>;

interface HolidayEntry { code: string; name: string; text: string; date: string; yearly: boolean; enabled: boolean }

const DEFAULT_HOLIDAYS: HolidayEntry[] = [
  { code: 'new_year',     name: 'Новый год',                            text: '🎉 С Новым годом! Пусть год принесёт здоровье и успех!',       date: '01-01', yearly: true,  enabled: true },
  { code: 'christmas',    name: 'Рождество',                           text: '🎄 С Рождеством Христовым!',                                    date: '01-07', yearly: true,  enabled: true },
  { code: 'womens_day',   name: 'Международный женский день',          text: '🌷 С 8 Марта! Красоты и счастья нашим девочкам!',               date: '03-08', yearly: true,  enabled: true },
  { code: 'constitution', name: 'День Конституции',                    text: '🇰🇿 С Днём Конституции!',                                        date: '03-15', yearly: true,  enabled: true },
  { code: 'nauryz',       name: 'Наурыз',                              text: '🌸 С Наурызом! Пусть весна принесёт обновление и радость!',     date: '03-21', yearly: true,  enabled: true },
  { code: 'unity',        name: 'Праздник единства народа Казахстана', text: '🤝 С Праздником единства народа!',                              date: '05-01', yearly: true,  enabled: true },
  { code: 'defender',     name: 'День защитника Отечества',            text: '🎖 С Днём защитника!',                                          date: '05-07', yearly: true,  enabled: true },
  { code: 'victory',      name: 'День Победы',                        text: '🕊 С Днём Победы!',                                             date: '05-09', yearly: true,  enabled: true },
  { code: 'capital',      name: 'День столицы',                       text: '🏙 С Днём столицы!',                                            date: '07-06', yearly: true,  enabled: true },
  { code: 'republic',     name: 'День Республики',                    text: '🇰🇿 С Днём Республики!',                                         date: '10-25', yearly: true,  enabled: true },
  { code: 'independence', name: 'День Независимости',                 text: '🎉 С Днём Независимости!',                                      date: '12-16', yearly: true,  enabled: true },
  { code: 'oraza_2027',   name: 'Ораза айт',                          text: '🌙 Ораза мейрамы! Мейрамдарыңыз құтты болсын!',                 date: '2027-03-09', yearly: false, enabled: true },
  { code: 'kurban_2027',  name: 'Құрбан айт',                         text: '🕊 Құрбан айт мейрамы! Мейрамдарыңыз құтты болсын!',            date: '2027-05-16', yearly: false, enabled: true },
];

async function getHolidays(branchId: string): Promise<HolidayEntry[]> {
  const { data } = await supabase.from('crm_settings')
    .select('value').eq('branch_id', branchId).eq('key', 'feed.holidays').maybeSingle();
  if (!data) return DEFAULT_HOLIDAYS;
  try { return (data as Row).value as HolidayEntry[]; } catch { return DEFAULT_HOLIDAYS; }
}

function holidaysInRange(holidays: HolidayEntry[], todayMs: number, rangeDays: number, yyyy: number): { code: string; name: string; text: string; date: string; date_in_days: number }[] {
  const result: { code: string; name: string; text: string; date: string; date_in_days: number }[] = [];
  for (const h of holidays) {
    if (!h.enabled) continue;
    if (h.yearly) {
      const [hm, hd] = h.date.split('-').map(Number);
      let ms = Date.UTC(yyyy, hm - 1, hd);
      let yr = yyyy;
      let diff = Math.round((ms - todayMs) / 86400000);
      if (diff < 0) { yr = yyyy + 1; ms = Date.UTC(yr, hm - 1, hd); diff = Math.round((ms - todayMs) / 86400000); }
      if (diff >= 0 && diff <= rangeDays) {
        const dateStr = `${yr}-${String(hm).padStart(2,'0')}-${String(hd).padStart(2,'0')}`;
        result.push({ code: h.code, name: h.name, text: h.text, date: dateStr, date_in_days: diff });
      }
    } else {
      const [hy, hmo, hdd] = h.date.split('-').map(Number);
      const ms = Date.UTC(hy, hmo - 1, hdd);
      const diff = Math.round((ms - todayMs) / 86400000);
      if (diff >= 0 && diff <= rangeDays) result.push({ code: h.code, name: h.name, text: h.text, date: h.date, date_in_days: diff });
    }
  }
  return result;
}

// 30-second widget cache per user
const widgetCache = new Map<string, { ts: number; data: unknown }>();
// 20-second my-day cache keyed userId:branchId
const myDayCache = new Map<string, { ts: number; data: unknown }>();

export function mountFeedRoutes(app: Application): void {

  // ── File upload ──────────────────────────────────────────────────────────────

  app.post('/kviz/api/feed/upload', upload.single('file'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.main', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    if (!req.file) { res.status(400).json({ error: 'Файл не прикреплён' }); return; }
    const { originalname, mimetype, buffer } = req.file;
    const ext = originalname.split('.').pop()?.toLowerCase() || 'bin';
    const path = `${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`;
    const { error } = await supabase.storage.from('staff-feed').upload(path, buffer, { contentType: mimetype });
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ path, name: esc(originalname), type: mimetype, size: buffer.length });
  });

  // Helper: get signed URL for a file path
  async function signedUrl(path: string): Promise<string> {
    const { data } = await supabase.storage.from('staff-feed').createSignedUrl(path, 3600);
    return data?.signedUrl ?? '';
  }

  // Helper: sign all files in a posts array
  async function signPosts(posts: Row[]): Promise<Row[]> {
    return Promise.all(posts.map(async (p) => {
      const files = (p.files as Row[]) || [];
      const signed = await Promise.all(files.map(async (f) => ({ ...f, url: await signedUrl(f.path as string) })));
      return { ...p, files: signed };
    }));
  }

  // Helper: audience label
  function audienceLabel(post: Row, unitNames: Map<string, string>): string {
    const kind = post.audience_kind as string || 'all';
    if (kind === 'all') return 'Всем сотрудникам';
    if (kind === 'users') {
      const ids = (post.audience_user_ids as string[]) || [];
      return `${ids.length} ${ids.length === 1 ? 'сотруднику' : ids.length < 5 ? 'сотрудникам' : 'сотрудникам'}`;
    }
    if (kind === 'units') {
      const ids = (post.audience_unit_ids as string[]) || [];
      if (ids.length === 1 && unitNames.has(ids[0])) return `Отдел: ${unitNames.get(ids[0])}`;
      return `${ids.length} ${ids.length === 1 ? 'отдел' : ids.length < 5 ? 'отдела' : 'отделов'}`;
    }
    return 'Всем сотрудникам';
  }

  // ── Feed posts ───────────────────────────────────────────────────────────────

  app.get('/kviz/api/feed/posts', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.main', 'view')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const userId = session.id;
    const isMod = can(session, 'feed.moderate', 'edit');
    const limit = Math.min(Number(req.query.limit) || 20, 50);
    const before    = String(req.query.before    || '');
    const before_id = String(req.query.before_id || '');
    const section   = String(req.query.section   || '');
    const q_search    = String(req.query.q || '').trim();
    const q_author    = String(req.query.author || '').trim();
    const q_kind      = String(req.query.kind || '').trim();
    const q_important = req.query.important === '1';
    const q_mine      = req.query.mine === '1';
    const q_pinned    = req.query.pinned === '1';
    const q_me        = req.query.me === '1';  // addressed to me personally (not all)

    const hasFilter = q_search || q_author || q_kind || q_important || q_mine || q_pinned || q_me;

    const isSection = (section === 'top' || section === 'list') && !hasFilter;
    // Parallel: org units (needed for audience filter) + read set (needed for section filtering)
    const [{ data: myUnits }, readSetData] = await Promise.all([
      supabase.from('app_org_unit_members').select('unit_id').eq('user_id', userId),
      isSection ? supabase.from('staff_feed_reads').select('post_id').eq('user_id', userId) : Promise.resolve({ data: [] as Row[] }),
    ]);
    const myUnitIds = (myUnits || []).map((u: Row) => u.unit_id as string);
    const audienceParts = [`audience_kind.eq.all`, `author_id.eq.${userId}`, `audience_user_ids.cs.{${userId}}`];
    if (myUnitIds.length) audienceParts.push(`audience_unit_ids.ov.{${myUnitIds.join(',')}}`);

    // Build read set from pre-fetched data (section mode only)
    let readSet = new Set<string>();
    if (isSection) {
      readSet = new Set(((readSetData as { data: Row[] }).data || []).map((r: Row) => r.post_id as string));
    }

    const SEL = 'id, author_id, author_name, kind, text, links, files, thanks_to, poll, is_important, is_pinned, auto_key, created_at, edited_at, audience_kind, audience_unit_ids, audience_user_ids, view_count';
    let q = supabase.from('staff_feed_posts').select(SEL).is('deleted_at', null);

    if (section === 'top' && !hasFilter) {
      // section=top: pinned + all important (filter unread in memory below)
      q = q.or('is_pinned.eq.true,is_important.eq.true')
           .order('is_pinned', { ascending: false })
           .order('created_at', { ascending: false })
           .limit(50);
      if (!isMod) q = q.or(audienceParts.join(','));
    } else {
      if (section === 'list' && !hasFilter) {
        q = q.eq('is_pinned', false)
             .order('created_at', { ascending: false }).order('id', { ascending: false })
             .limit(limit + 20); // extra to filter out unread-important in memory
      } else {
        if (!section) q = q.order('is_pinned', { ascending: false }); // legacy: pinned first
        q = q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit);
      }
      // Compound cursor: (created_at, id)
      if (before && before_id) {
        q = q.or(`created_at.lt.${before},and(created_at.eq.${before},id.lt.${before_id})`);
      } else if (before) {
        q = q.lt('created_at', before);
      }
      if (q_search) { const s = q_search.replace(/%/g,'\\%').replace(/_/g,'\\_'); q = q.or(`text.ilike.%${s}%,author_name.ilike.%${s}%`); }
      if (q_author)    q = q.eq('author_id', q_author);
      if (q_kind)      q = q.eq('kind', q_kind);
      if (q_important) q = q.eq('is_important', true);
      if (q_mine)      q = q.eq('author_id', userId);
      if (q_pinned)    q = q.eq('is_pinned', true);
      if (q_me) {
        const mp = [`audience_user_ids.cs.{${userId}}`, `thanks_to.eq.${userId}`];
        if (myUnitIds.length) mp.push(`audience_unit_ids.ov.{${myUnitIds.join(',')}}`);
        q = q.or(mp.join(','));
      }
      if (!isMod) q = q.or(audienceParts.join(','));
    }

    const { data: rawPosts, error } = await q;
    if (error) { console.error('feed/posts', error); res.status(500).json({ error: error.message }); return; }

    // Memory filtering for section mode
    let postRows: Row[];
    if (section === 'top' && !hasFilter) {
      postRows = (rawPosts || []).filter((p: Row) => p.is_pinned || !readSet.has(p.id as string));
    } else if (section === 'list' && !hasFilter) {
      postRows = (rawPosts || []).filter((p: Row) => !(p.is_important && !readSet.has(p.id as string))).slice(0, limit);
    } else {
      postRows = rawPosts || [];
    }

    const ids = postRows.map((p: Row) => p.id as string);
    if (!ids.length) { res.json([]); return; }

    const [
      { data: reactions },
      { data: commentCounts },
      { data: reads },
      { data: myVotes },
      { data: allVotes },
      { data: mutes },
    ] = await Promise.all([
      supabase.from('staff_feed_reactions').select('post_id, emoji, user_id').in('post_id', ids),
      supabase.from('staff_feed_comments').select('post_id').in('post_id', ids).is('deleted_at', null),
      supabase.from('staff_feed_reads').select('post_id').in('post_id', ids).eq('user_id', userId),
      supabase.from('staff_feed_poll_votes').select('post_id, option_idx').in('post_id', ids).eq('user_id', userId),
      supabase.from('staff_feed_poll_votes').select('post_id, option_idx, user_id').in('post_id', ids),
      supabase.from('staff_feed_mutes').select('post_id').in('post_id', ids).eq('user_id', userId),
    ]);

    const allUnitIds: string[] = [];
    for (const p of postRows) { const uids = (p.audience_unit_ids as string[]) || []; allUnitIds.push(...uids); }
    const unitNames = new Map<string, string>();
    if (allUnitIds.length) {
      const { data: units } = await supabase.from('app_org_units').select('id, name').in('id', [...new Set(allUnitIds)]);
      for (const u of (units || []) as Row[]) unitNames.set(u.id as string, u.name as string);
    }

    // Batch author photos
    const authorIds = [...new Set(postRows.map((p: Row) => p.author_id as string).filter(Boolean))];
    const photoMap = new Map<string, string | null>();
    if (authorIds.length) {
      const { data: aRows } = await supabase.from('app_users').select('id, photo_path').in('id', authorIds);
      if (aRows?.length) {
        try {
          const { getPhotoUrl } = await import('./profile') as typeof import('./profile');
          await Promise.all((aRows as Row[]).map(async u => {
            photoMap.set(u.id as string, u.photo_path ? await getPhotoUrl(u.photo_path as string) : null);
          }));
        } catch { /* non-fatal */ }
      }
    }

    const reactionMap: Record<string, Record<string, { count: number; me: boolean }>> = {};
    for (const r of (reactions || []) as Row[]) {
      const pid = r.post_id as string; const emoji = r.emoji as string;
      if (!reactionMap[pid]) reactionMap[pid] = {};
      if (!reactionMap[pid][emoji]) reactionMap[pid][emoji] = { count: 0, me: false };
      reactionMap[pid][emoji].count++;
      if (r.user_id === userId) reactionMap[pid][emoji].me = true;
    }
    const commentMap: Record<string, number> = {};
    for (const c of (commentCounts || []) as Row[]) { const pid = c.post_id as string; commentMap[pid] = (commentMap[pid] || 0) + 1; }
    const readSetPage = new Set((reads || []).map((r: Row) => r.post_id as string));
    const muteSet = new Set((mutes || []).map((r: Row) => r.post_id as string));
    const myVoteMap: Record<string, number[]> = {};
    for (const v of (myVotes || []) as Row[]) { const pid = v.post_id as string; if (!myVoteMap[pid]) myVoteMap[pid] = []; myVoteMap[pid].push(v.option_idx as number); }
    const pollTotalMap: Record<string, Record<number, number>> = {};
    for (const v of (allVotes || []) as Row[]) { const pid = v.post_id as string; const idx = v.option_idx as number; if (!pollTotalMap[pid]) pollTotalMap[pid] = {}; pollTotalMap[pid][idx] = (pollTotalMap[pid][idx] || 0) + 1; }

    function myReaction(pid: string): string | null {
      const rm = reactionMap[pid] || {};
      for (const [emoji, info] of Object.entries(rm)) { if (info.me) return emoji; }
      return null;
    }

    const enriched = postRows.map((p: Row) => {
      const pid = p.id as string;
      const poll = p.poll as Row | null;
      let pollResult = null;
      if (poll) {
        const opts = (poll.options as string[]) || [];
        const myIdxs = myVoteMap[pid] || [];
        const totals = pollTotalMap[pid] || {};
        const total = Object.values(totals).reduce((a: number, b) => a + (b as number), 0);
        pollResult = {
          ...poll,
          voted: myIdxs.length > 0, my_votes: myIdxs,
          options: opts.map((o: string, i: number) => ({ text: o, count: totals[i] || 0, pct: total > 0 ? Math.round(((totals[i] || 0) / total) * 100) : 0 })),
          total_votes: total,
        };
      }
      return {
        ...p,
        reactions: reactionMap[pid] || {},
        comments_count: commentMap[pid] || 0,
        read_by_me: readSetPage.has(pid),
        muted: muteSet.has(pid),
        my_reaction: myReaction(pid),
        audience_label: audienceLabel(p, unitNames),
        poll: pollResult,
        author_photo_url: photoMap.get(p.author_id as string) ?? null,
      };
    });

    const signed = await signPosts(enriched);
    res.json(signed);
  });

  app.post('/kviz/api/feed/posts', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.main', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const body = req.body as Row;
    const kind = String(body.kind || 'post');
    const allowedKinds = ['post', 'thanks', 'poll', 'event', 'achievement'];
    if (!allowedKinds.includes(kind)) { res.status(400).json({ error: 'Недопустимый тип' }); return; }
    if (kind === 'event' && !can(session, 'feed.event_create', 'edit')) {
      res.status(403).json({ error: 'Нет права создавать события' }); return;
    }

    const isImportant = Boolean(body.is_important) && can(session, 'feed.moderate', 'edit');
    const isPinned    = Boolean(body.is_pinned)    && can(session, 'feed.moderate', 'edit');

    const text  = esc(String(body.text || '')).trim();
    const links = Array.isArray(body.links) ? (body.links as Row[]).map(l => ({ url: String(l.url || ''), title: String(l.title || '') })) : [];
    const files = Array.isArray(body.files) ? (body.files as Row[]).map(f => ({ path: String(f.path || ''), name: String(f.name || ''), type: String(f.type || ''), size: Number(f.size || 0) })) : [];

    // Audience
    const audienceKind = ['all','units','users'].includes(String(body.audience_kind)) ? String(body.audience_kind) : 'all';
    const audienceUnitIds = audienceKind === 'units' && Array.isArray(body.audience_unit_ids) ? (body.audience_unit_ids as string[]) : [];
    const audienceUserIds = audienceKind === 'users' && Array.isArray(body.audience_user_ids) ? (body.audience_user_ids as string[]) : [];

    const insert: Row = {
      branch_id: '00000000-0000-0000-0000-000000000001',
      author_id: session.id,
      author_name: session.display_name,
      kind, text, links, files,
      is_important: isImportant,
      is_pinned: isPinned,
      audience_kind: audienceKind,
      audience_unit_ids: audienceUnitIds,
      audience_user_ids: audienceUserIds,
    };

    if (kind === 'thanks') {
      if (!body.thanks_to) { res.status(400).json({ error: 'Укажите получателя' }); return; }
      insert.thanks_to = String(body.thanks_to);
    }

    if (kind === 'achievement') {
      if (!body.achievement_id) { res.status(400).json({ error: 'Укажите вид достижения' }); return; }
      const recipients = Array.isArray(body.recipients) ? (body.recipients as string[]).filter(id => id !== session.id) : [];
      if (!recipients.length) { res.status(400).json({ error: 'Укажите получателей (себе нельзя)' }); return; }
      insert.achievement_id = String(body.achievement_id);
      insert.audience_kind = 'all'; // achievement posts visible to all
      // Verify achievement exists
      const { data: achRow } = await supabase.from('app_achievements').select('id').eq('id', insert.achievement_id).eq('is_active', true).maybeSingle();
      if (!achRow) { res.status(400).json({ error: 'Достижение не найдено или отключено' }); return; }
      // Will insert user_achievements after post is created (see below)
    }

    if (kind === 'poll') {
      const pollBody = body.poll as Row | null;
      if (!pollBody?.question || !Array.isArray(pollBody.options) || (pollBody.options as string[]).length < 2) {
        res.status(400).json({ error: 'Опрос требует вопрос и минимум 2 варианта' }); return;
      }
      const opts = (pollBody.options as string[]).slice(0, 10).map((o: string) => esc(String(o)));
      const closes = pollBody.closes_at ? new Date(String(pollBody.closes_at)).toISOString() : null;
      insert.poll = { question: esc(String(pollBody.question)), options: opts, multi: Boolean(pollBody.multi), closes_at: closes };
    }

    const { data, error } = await supabase.from('staff_feed_posts').insert(insert).select('id').single();
    if (error) { console.error('feed/posts POST', error); res.status(500).json({ error: error.message }); return; }
    const postId = (data as Row).id as string;

    // If event kind: also create staff_events record
    if (kind === 'event' && body.event_title) {
      const startsAt = body.starts_at ? new Date(String(body.starts_at)).toISOString() : null;
      const endsAt   = body.ends_at   ? new Date(String(body.ends_at)).toISOString()   : null;
      await supabase.from('staff_events').insert({
        branch_id: '00000000-0000-0000-0000-000000000001',
        title: esc(String(body.event_title)),
        description: esc(String(body.event_description || '')),
        place: esc(String(body.event_place || '')),
        starts_at: startsAt,
        ends_at: endsAt,
        post_id: postId,
        created_by: session.id,
        created_by_name: session.display_name,
        is_deleted: false,
      });
    }

    // Insert user_achievements for each recipient
    if (kind === 'achievement') {
      const recipients = Array.isArray((req.body as Row).recipients) ? ((req.body as Row).recipients as string[]).filter(id => id !== session.id) : [];
      if (recipients.length) {
        const achInserts = recipients.map(uid => ({
          user_id: uid,
          achievement_id: String((req.body as Row).achievement_id),
          post_id: postId,
          comment: esc(String((req.body as Row).text || '')).slice(0, 500) || null,
          given_by: session.id,
          given_by_name: session.display_name,
        }));
        await supabase.from('app_user_achievements').insert(achInserts);
        // Notify each recipient
        await notify(recipients, {
          kind: 'achievement',
          title: `${session.display_name} выдал(а) вам достижение`,
          body: esc(String((req.body as Row).text || '')).slice(0, 100) || undefined,
          link: `#feed/${postId}`,
          entity_type: 'feed_post',
          entity_id: postId,
        });
      }
    }

    emitLive({ topic: 'feed.changed' });

    // Determine who to notify
    let notifyIds: string[] = [];
    if (audienceKind === 'all') {
      const { data: users } = await supabase.from('app_users').select('id').eq('is_active', true).is('fired_at', null).neq('id', session.id);
      notifyIds = (users || []).map((u: Row) => u.id as string);
    } else if (audienceKind === 'users') {
      notifyIds = audienceUserIds.filter(id => id !== session.id);
    } else if (audienceKind === 'units' && audienceUnitIds.length) {
      const { data: members } = await supabase.from('app_org_unit_members').select('user_id').in('unit_id', audienceUnitIds);
      notifyIds = [...new Set((members || []).map((m: Row) => m.user_id as string).filter(id => id !== session.id))];
    }

    if (isImportant && notifyIds.length) {
      await notify(notifyIds, {
        kind: 'post_important',
        title: 'Важный пост',
        body: text.slice(0, 100) || undefined,
        link: `#feed/${postId}`,
        entity_type: 'feed_post',
        entity_id: postId,
      });
    }

    if (kind === 'thanks' && insert.thanks_to) {
      const { data: recipient } = await supabase.from('app_users').select('id, display_name').eq('id', insert.thanks_to).maybeSingle();
      if (recipient) {
        await notify([String((recipient as Row).id)], {
          kind: 'thanks',
          title: `${session.display_name} говорит «Спасибо»`,
          body: text.slice(0, 100) || undefined,
          link: `#feed/${postId}`,
          entity_type: 'feed_post',
          entity_id: postId,
        });
      }
    }

    res.json({ ok: true, id: postId });
  });

  app.patch('/kviz/api/feed/posts/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.main', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const { id } = req.params;
    const { data: post } = await supabase.from('staff_feed_posts').select('author_id, created_at, deleted_at').eq('id', id).maybeSingle();
    if (!post || (post as Row).deleted_at) { res.status(404).json({ error: 'Пост не найден' }); return; }

    const isAuthor = (post as Row).author_id === session.id;
    const isMod = can(session, 'feed.moderate', 'edit');
    const ageH  = (Date.now() - new Date(String((post as Row).created_at)).getTime()) / 3600000;
    const canEdit = isAuthor && ageH < 24;

    const body = req.body as Row;
    const patch: Row = {};

    if (canEdit || isMod) {
      if (body.text !== undefined) patch.text = esc(String(body.text));
      if (body.links !== undefined) patch.links = body.links;
      if (body.files !== undefined) patch.files = body.files;
    }
    if (isMod) {
      if (body.is_pinned  !== undefined) patch.is_pinned  = Boolean(body.is_pinned);
      if (body.is_important !== undefined) patch.is_important = Boolean(body.is_important);
    }
    if (!Object.keys(patch).length) { res.status(400).json({ error: 'Нечего менять' }); return; }
    patch.edited_at = new Date().toISOString();

    const { error } = await supabase.from('staff_feed_posts').update(patch).eq('id', id);
    if (error) { console.error('feed/posts PATCH', error); res.status(500).json({ error: error.message }); return; }
    emitLive({ topic: 'feed.changed' });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/feed/posts/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const { id } = req.params;
    const { data: post } = await supabase.from('staff_feed_posts').select('author_id, files, deleted_at, kind').eq('id', id).maybeSingle();
    if (!post || (post as Row).deleted_at) { res.status(404).json({ error: 'Пост не найден' }); return; }

    const isAuthor = (post as Row).author_id === session.id;
    const isMod = can(session, 'feed.moderate', 'edit');
    if (!isAuthor && !isMod) { res.status(403).json({ error: 'Нет прав' }); return; }

    const files = ((post as Row).files as Row[]) || [];
    if (files.length) {
      await supabase.storage.from('staff-feed').remove(files.map((f: Row) => f.path as string));
    }

    await supabase.from('staff_feed_posts').update({ deleted_at: new Date().toISOString() }).eq('id', id);

    // Revoke achievements when achievement post is deleted
    if ((post as Row).kind === 'achievement') {
      await supabase.from('app_user_achievements')
        .update({ revoked_at: new Date().toISOString(), revoked_by_name: session.display_name })
        .eq('post_id', id).is('revoked_at', null);
    }

    emitLive({ topic: 'feed.changed' });
    res.json({ ok: true });
  });

  // ── Post view tracking ───────────────────────────────────────────────────────

  app.post('/kviz/api/feed/posts/:id/view', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const { id } = req.params;
    // Insert is idempotent via PK constraint
    const { error: ie } = await supabase.from('staff_feed_views')
      .insert({ post_id: id, user_id: session.id })
      .select().maybeSingle();
    if (ie && !ie.message.includes('duplicate') && !ie.message.includes('unique')) {
      console.error('feed/view', ie);
    }
    // Update view_count
    const { error: rpcErr } = await supabase.rpc('increment_feed_view_count', { p_post_id: id });
    if (rpcErr) {
      // Fallback: count rows and update
      const { count } = await supabase.from('staff_feed_views').select('post_id', { count: 'exact', head: true }).eq('post_id', id);
      if (count !== null) await supabase.from('staff_feed_posts').update({ view_count: count }).eq('id', id);
    }
    res.json({ ok: true });
  });

  // ── Post mute ────────────────────────────────────────────────────────────────

  app.post('/kviz/api/feed/posts/:id/mute', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    await supabase.from('staff_feed_mutes').upsert({ post_id: req.params.id, user_id: session.id }, { onConflict: 'post_id,user_id' });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/feed/posts/:id/mute', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    await supabase.from('staff_feed_mutes').delete().eq('post_id', req.params.id).eq('user_id', session.id);
    res.json({ ok: true });
  });

  // ── Reactions ────────────────────────────────────────────────────────────────

  app.post('/kviz/api/feed/posts/:id/reactions', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.main', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const emoji = String((req.body as Row).emoji || '');
    if (!['👍','❤️','🎉','😂','🔥'].includes(emoji)) { res.status(400).json({ error: 'Недопустимый эмодзи' }); return; }

    const { data: existing } = await supabase.from('staff_feed_reactions')
      .select('post_id').eq('post_id', req.params.id).eq('user_id', session.id).eq('emoji', emoji).maybeSingle();

    if (existing) {
      await supabase.from('staff_feed_reactions').delete().eq('post_id', req.params.id).eq('user_id', session.id).eq('emoji', emoji);
      res.json({ ok: true, action: 'removed' });
    } else {
      await supabase.from('staff_feed_reactions').insert({ post_id: req.params.id, user_id: session.id, emoji });
      res.json({ ok: true, action: 'added' });
    }
    emitLive({ topic: 'feed.changed' });
  });

  // ── Comments ─────────────────────────────────────────────────────────────────

  app.get('/kviz/api/feed/posts/:id/comments', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.main', 'view')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const { data, error } = await supabase.from('staff_feed_comments')
      .select('id, user_id, user_name, text, created_at')
      .eq('post_id', req.params.id)
      .is('deleted_at', null)
      .order('created_at', { ascending: true });
    if (error) { res.status(500).json({ error: error.message }); return; }

    const rows = (data || []) as Row[];
    const uids = [...new Set(rows.map(c => c.user_id as string).filter(Boolean))];
    const photoMap = new Map<string, string | null>();
    if (uids.length) {
      const { data: uRows } = await supabase.from('app_users').select('id, photo_path').in('id', uids);
      if (uRows?.length) {
        const { getPhotoUrl } = await import('./profile') as typeof import('./profile');
        await Promise.all((uRows as Row[]).map(async u => {
          photoMap.set(u.id as string, u.photo_path ? await getPhotoUrl(u.photo_path as string) : null);
        }));
      }
    }
    res.json(rows.map(c => ({ ...c, user_photo_url: photoMap.get(c.user_id as string) ?? null })));
  });

  app.post('/kviz/api/feed/posts/:id/comments', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.main', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const text = esc(String((req.body as Row).text || '')).trim();
    if (!text) { res.status(400).json({ error: 'Текст комментария обязателен' }); return; }

    const { data, error } = await supabase.from('staff_feed_comments').insert({
      post_id: req.params.id, user_id: session.id, user_name: session.display_name, text,
    }).select('id').single();
    if (error) { res.status(500).json({ error: error.message }); return; }

    // Notify post author (unless they muted the post)
    const { data: post } = await supabase.from('staff_feed_posts').select('author_id, text').eq('id', req.params.id).maybeSingle();
    if (post && (post as Row).author_id && (post as Row).author_id !== session.id) {
      const authorId = String((post as Row).author_id);
      const { data: muted } = await supabase.from('staff_feed_mutes')
        .select('post_id').eq('post_id', req.params.id).eq('user_id', authorId).maybeSingle();
      if (!muted) {
        await notify([authorId], {
          kind: 'post_comment',
          title: `${session.display_name} прокомментировал пост`,
          body: text.slice(0, 80),
          link: `#feed/${req.params.id}`,
          entity_type: 'feed_post', entity_id: req.params.id,
        });
      }
    }

    emitLive({ topic: 'feed.changed' });
    res.json({ ok: true, id: (data as Row).id });
  });

  app.delete('/kviz/api/feed/comments/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const { data: c } = await supabase.from('staff_feed_comments').select('user_id').eq('id', req.params.id).maybeSingle();
    if (!c) { res.status(404).json({ error: 'Комментарий не найден' }); return; }
    if ((c as Row).user_id !== session.id && !can(session, 'feed.moderate', 'edit')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }
    await supabase.from('staff_feed_comments').update({ deleted_at: new Date().toISOString() }).eq('id', req.params.id);
    emitLive({ topic: 'feed.changed' });
    res.json({ ok: true });
  });

  // ── Important post reads ──────────────────────────────────────────────────────

  app.post('/kviz/api/feed/posts/:id/read', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const { error } = await supabase.from('staff_feed_reads')
      .upsert({ post_id: req.params.id, user_id: session.id }, { onConflict: 'post_id,user_id' });
    if (error) { res.status(500).json({ error: error.message }); return; }
    emitLive({ topic: 'feed.changed' });
    res.json({ ok: true });
  });

  app.get('/kviz/api/feed/posts/:id/reads', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.moderate', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const { data: reads } = await supabase.from('staff_feed_reads')
      .select('user_id, read_at').eq('post_id', req.params.id);

    const { count: total } = await supabase.from('app_users').select('id', { count: 'exact', head: true }).eq('is_active', true).is('fired_at', null);

    const userIds = ((reads || []) as Row[]).map(r => r.user_id as string);
    const { data: users } = userIds.length
      ? await supabase.from('app_users').select('id, display_name').in('id', userIds)
      : { data: [] };

    const nameMap: Record<string, string> = {};
    for (const u of (users || []) as Row[]) nameMap[u.id as string] = u.display_name as string;

    res.json({
      reads: ((reads || []) as Row[]).map(r => ({ user_id: r.user_id, name: nameMap[r.user_id as string] || '', read_at: r.read_at })),
      total_users: total || 0,
    });
  });

  // ── Poll vote ────────────────────────────────────────────────────────────────

  app.post('/kviz/api/feed/posts/:id/vote', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.main', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const { data: post } = await supabase.from('staff_feed_posts').select('poll').eq('id', req.params.id).maybeSingle();
    if (!post) { res.status(404).json({ error: 'Пост не найден' }); return; }
    const poll = (post as Row).poll as Row | null;
    if (!poll) { res.status(400).json({ error: 'Это не опрос' }); return; }
    if (poll.closes_at && new Date(String(poll.closes_at)) < new Date()) {
      res.status(400).json({ error: 'Опрос завершён' }); return;
    }

    const indexes: number[] = Array.isArray((req.body as Row).options)
      ? ((req.body as Row).options as number[]).map(Number)
      : [Number((req.body as Row).option_idx ?? -1)];
    const opts = (poll.options as string[]) || [];
    if (indexes.some(i => i < 0 || i >= opts.length)) { res.status(400).json({ error: 'Неверный вариант' }); return; }
    if (!poll.multi && indexes.length > 1) { res.status(400).json({ error: 'Только один вариант' }); return; }

    await supabase.from('staff_feed_poll_votes').delete().eq('post_id', req.params.id).eq('user_id', session.id);
    await supabase.from('staff_feed_poll_votes').insert(indexes.map(i => ({ post_id: req.params.id, user_id: session.id, option_idx: i })));
    emitLive({ topic: 'feed.changed' });
    res.json({ ok: true });
  });

  // ── Events CRUD ──────────────────────────────────────────────────────────────

  app.get('/kviz/api/feed/events', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.main', 'view')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const { data, error } = await supabase.from('staff_events')
      .select('id, title, description, place, starts_at, ends_at, post_id, created_by, created_by_name, created_at')
      .eq('is_deleted', false)
      .order('starts_at', { ascending: true })
      .limit(50);
    if (error) { console.error('feed/events GET', error); res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
  });

  app.post('/kviz/api/feed/events', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.event_create', 'edit')) { res.status(403).json({ error: 'Нет права создавать события' }); return; }

    const body = req.body as Row;
    const title = esc(String(body.title || '')).trim();
    if (!title) { res.status(400).json({ error: 'Название обязательно' }); return; }

    const startsAt = body.starts_at ? new Date(String(body.starts_at)).toISOString() : null;
    const endsAt   = body.ends_at   ? new Date(String(body.ends_at)).toISOString()   : null;

    // Create linked post first
    const { data: postData, error: pe } = await supabase.from('staff_feed_posts').insert({
      branch_id: '00000000-0000-0000-0000-000000000001',
      author_id: session.id,
      author_name: session.display_name,
      kind: 'event',
      text: `📅 ${title}${body.event_place ? ` · ${esc(String(body.event_place))}` : ''}`,
      links: [], files: [],
      is_important: false, is_pinned: false,
      audience_kind: 'all', audience_unit_ids: [], audience_user_ids: [],
    }).select('id').single();
    if (pe) { console.error('feed/events post', pe); res.status(500).json({ error: pe.message }); return; }

    const { data, error } = await supabase.from('staff_events').insert({
      branch_id: '00000000-0000-0000-0000-000000000001',
      title,
      description: esc(String(body.description || '')),
      place: esc(String(body.place || '')),
      starts_at: startsAt,
      ends_at: endsAt,
      post_id: (postData as Row).id,
      created_by: session.id,
      created_by_name: session.display_name,
      is_deleted: false,
    }).select('id').single();
    if (error) { console.error('feed/events insert', error); res.status(500).json({ error: error.message }); return; }

    emitLive({ topic: 'feed.changed' });
    res.json({ ok: true, id: (data as Row).id });
  });

  app.patch('/kviz/api/feed/events/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.event_create', 'edit') && !can(session, 'feed.moderate', 'edit')) {
      res.status(403).json({ error: 'Нет прав' }); return;
    }

    const body = req.body as Row;
    const patch: Row = {};
    if (body.title !== undefined) patch.title = esc(String(body.title));
    if (body.description !== undefined) patch.description = esc(String(body.description));
    if (body.place !== undefined) patch.place = esc(String(body.place));
    if (body.starts_at !== undefined) patch.starts_at = body.starts_at ? new Date(String(body.starts_at)).toISOString() : null;
    if (body.ends_at !== undefined) patch.ends_at = body.ends_at ? new Date(String(body.ends_at)).toISOString() : null;

    if (!Object.keys(patch).length) { res.status(400).json({ error: 'Нечего менять' }); return; }
    const { error } = await supabase.from('staff_events').update(patch).eq('id', req.params.id);
    if (error) { res.status(500).json({ error: error.message }); return; }
    emitLive({ topic: 'feed.changed' });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/feed/events/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const { data: ev } = await supabase.from('staff_events').select('created_by').eq('id', req.params.id).maybeSingle();
    if (!ev) { res.status(404).json({ error: 'Событие не найдено' }); return; }

    const isOwner = (ev as Row).created_by === session.id;
    const isMod   = can(session, 'feed.moderate', 'edit');
    if (!isOwner && !isMod) { res.status(403).json({ error: 'Нет прав' }); return; }

    await supabase.from('staff_events').update({ is_deleted: true }).eq('id', req.params.id);
    emitLive({ topic: 'feed.changed' });
    res.json({ ok: true });
  });

  // ── My Day ───────────────────────────────────────────────────────────────────

  app.get('/kviz/api/feed/my-day', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.main', 'view')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const userId   = session.id;
    const branchId = getActiveBranchId(session);
    const cacheKey = `${userId}:${branchId}`;
    const hit = myDayCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < 20_000) { res.json(hit.data); return; }

    const now = almatyNow();
    const p2  = (n: number) => String(n).padStart(2, '0');
    const yyyy = now.getUTCFullYear();
    const mm   = p2(now.getUTCMonth() + 1);
    const dd   = p2(now.getUTCDate());
    const todayStr   = `${yyyy}-${mm}-${dd}`;
    const todayStart = new Date(`${todayStr}T00:00:00+05:00`).toISOString();
    const todayEnd   = new Date(`${todayStr}T23:59:59+05:00`).toISOString();
    // Open shifts from yesterday start (catch overnight shifts)
    const yestStr   = new Date(Date.now() + 5 * 3600_000 - 86_400_000).toISOString().slice(0, 10);
    const yestStart = new Date(`${yestStr}T00:00:00+05:00`).toISOString();

    const canSchedule = can(session, 'schedule.main', 'view');
    const canLeads    = can(session, 'funnel.leads', 'view');
    const canTasks    = can(session, 'tasks.cards');

    // Fetch user photo
    const { data: userRow } = await supabase.from('app_users')
      .select('photo_path').eq('id', userId).maybeSingle();
    const photoPath = (userRow as Row | null)?.photo_path as string | null;
    let photoUrl: string | null = null;
    if (photoPath) {
      try { const { getPhotoUrl } = await import('./profile') as typeof import('./profile'); photoUrl = await getPhotoUrl(photoPath); } catch { /* non-fatal */ }
    }

    const [shiftR, effDayR, bookingsR, tasksR, touchesR] = await Promise.allSettled([
      supabase.from('staff_shifts').select('status, started_at')
        .eq('user_id', userId).gte('started_at', yestStart).eq('status', 'open')
        .order('started_at', { ascending: false }).limit(1),

      effectiveDay(userId, todayStr),

      canSchedule
        ? supabase.from('crm_bookings')
            .select('id, group_id, starts_at, ends_at, client_id, trainer, status, kind')
            .eq('branch_id', branchId)
            .gte('starts_at', todayStart).lte('starts_at', todayEnd)
            .in('status', ['booked', 'confirmed'])
            .order('starts_at', { ascending: true }).limit(200)
        : Promise.resolve({ data: null, error: null } as { data: null; error: null }),

      canTasks
        ? supabase.from('staff_cards').select('id, title, due_at, created_by')
            .eq('is_archived', false).eq('is_done', false).neq('is_template', true)
            .contains('assignee_ids', [userId])
            .or(`due_at.lte.${todayStr}T23:59:59,due_at.is.null`)
            .order('due_at', { ascending: true }).limit(1000)
        : Promise.resolve({ data: null, error: null } as { data: null; error: null }),

      canLeads
        ? supabase.from('crm_leads').select('id, name, surname, next_touch_at')
            .lte('next_touch_at', todayEnd).eq('manager_user_id', userId).eq('is_archived', false)
            .order('next_touch_at', { ascending: true }).limit(1000)
        : Promise.resolve({ data: null, error: null } as { data: null; error: null }),
    ]);

    // Shift
    const shiftRows = shiftR.status === 'fulfilled' ? (shiftR.value.data as Row[] | null ?? []) : [];
    const shiftOn   = shiftRows.length > 0;
    const eff       = effDayR.status === 'fulfilled' ? effDayR.value : null;
    const shiftBlock = {
      status: (shiftOn ? 'on' : 'off') as 'on' | 'off',
      ...(shiftOn ? { since: shiftRows[0].started_at as string } : {}),
      plan_from: eff?.time_from ?? null,
      plan_to:   eff?.time_to   ?? null,
      is_day_off: eff?.is_day_off ?? false,
    };

    const errors: string[] = [];
    type PlanItem = { kind: string; id: string; client_id: string | null; at: string | null; title: string; subtitle: string; overdue: boolean };
    const plan: PlanItem[] = [];
    const nowIso = new Date().toISOString();

    // Bookings → group by group_id, take earliest per group
    if (bookingsR.status === 'fulfilled' && bookingsR.value.data) {
      const rawB = bookingsR.value.data as Row[];
      // Filter: mine (trainer = display_name) OR no trainer when on shift
      const myBookings = rawB.filter(b =>
        b.trainer ? b.trainer === session.display_name : shiftOn,
      );
      // Client names
      const cids = [...new Set(myBookings.map(b => b.client_id as string).filter(Boolean))];
      const cmap = new Map<string, { name: string; device: string }>();
      if (cids.length) {
        const { data: cl } = await supabase.from('crm_clients').select('id, full_name, device_name').in('id', cids);
        for (const c of (cl ?? []) as Row[]) cmap.set(c.id as string, { name: (c.full_name as string) || '', device: (c.device_name as string) || '' });
      }
      // Group by group_id, take earliest
      const grp = new Map<string, Row>();
      for (const b of myBookings) {
        const gid = (b.group_id as string) || (b.id as string);
        const ex = grp.get(gid);
        if (!ex || new Date(b.starts_at as string) < new Date(ex.starts_at as string)) grp.set(gid, b);
      }
      for (const b of grp.values()) {
        const ci = cmap.get(b.client_id as string);
        const title = [ci?.name, ci?.device].filter(Boolean).join(', ') || 'Запись';
        const subtitle = b.kind === 'free' ? 'Пробное' : 'Запись';
        const overdue = new Date(b.starts_at as string) < new Date(nowIso);
        plan.push({ kind: 'booking', id: b.id as string, client_id: (b.client_id as string) || null, at: b.starts_at as string, title, subtitle, overdue });
      }
    } else if (bookingsR.status === 'rejected') errors.push('bookings');

    // Tasks
    if (tasksR.status === 'fulfilled' && tasksR.value.data) {
      const rawT = tasksR.value.data as Row[];
      // Batch fetch creator names
      const creatorIds = [...new Set(rawT.map(t => t.created_by as string).filter(Boolean))];
      const cNames = new Map<string, string>();
      if (creatorIds.length) {
        const { data: cu } = await supabase.from('app_users').select('id, display_name').in('id', creatorIds);
        for (const u of (cu ?? []) as Row[]) cNames.set(u.id as string, u.display_name as string || '');
      }
      for (const t of rawT) {
        const dueAt = t.due_at as string | null;
        const at = dueAt && dueAt.includes('T') ? dueAt : null;
        const overdue = dueAt
          ? new Date(dueAt + (dueAt.includes('T') ? '' : 'T23:59:59+05:00')) < new Date()
          : false;
        const creatorName = cNames.get(t.created_by as string) || '';
        const subtitle = creatorName ? `Задача от ${creatorName}` : 'Задача';
        plan.push({ kind: 'task', id: t.id as string, client_id: null, at, title: (t.title as string) || 'Задача', subtitle, overdue });
      }
    } else if (tasksR.status === 'rejected') errors.push('tasks');

    // Touches
    if (touchesR.status === 'fulfilled' && touchesR.value.data) {
      const rawTch = touchesR.value.data as Row[];
      for (const t of rawTch) {
        const at = t.next_touch_at as string;
        const overdue = new Date(at) < new Date(nowIso);
        const clientName = [t.name, t.surname].filter(Boolean).join(' ') || null;
        plan.push({ kind: 'touch', id: t.id as string, client_id: t.id as string, at, title: clientName ? `Позвонить: ${clientName}` : 'Касание', subtitle: 'Касание', overdue });
      }
    } else if (touchesR.status === 'rejected') errors.push('touches');

    // Sort: overdue → by time → no-time
    plan.sort((a, b) => {
      if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
      if (a.at && b.at) return a.at < b.at ? -1 : a.at > b.at ? 1 : 0;
      if (a.at) return -1;
      if (b.at) return 1;
      return 0;
    });

    const plan_total    = plan.length;
    const overdue_total = plan.filter(p => p.overdue).length;
    const no_time_total = plan.filter(p => !p.at).length;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const branches = (session as any).branches as Array<{ name: string }> | undefined;
    const data = {
      profile: { id: userId, name: session.display_name, photo_url: photoUrl, branch: branches?.[0]?.name ?? null, shift: shiftBlock },
      plan: plan.slice(0, 50),
      plan_total, overdue_total, no_time_total,
      ...(errors.length ? { errors } : {}),
    };
    myDayCache.set(cacheKey, { ts: Date.now(), data });
    res.json(data);
  });

  // ── Studio Today ──────────────────────────────────────────────────────────────

  app.get('/kviz/api/feed/studio-today', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.main', 'view')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const canSales    = can(session, 'reports.sales');
    const canSchedule = can(session, 'schedule.main');
    if (!canSales && !canSchedule) { res.json({}); return; }
    const branchId = getActiveBranchId(session);
    const now = almatyNow();
    const p2  = (n: number) => String(n).padStart(2, '0');
    const todayStr = `${now.getUTCFullYear()}-${p2(now.getUTCMonth() + 1)}-${p2(now.getUTCDate())}`;
    try {
      const result = await studioToday(branchId, todayStr, { canSales, canSchedule });
      res.json(result);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // ── Widgets ──────────────────────────────────────────────────────────────────

  app.get('/kviz/api/feed/widgets', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.main', 'view')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const cacheKey = session.id;
    const cached = widgetCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 30000) {
      res.json(cached.data); return;
    }

    const now = almatyNow();
    const yyyy = now.getUTCFullYear();
    const mm   = String(now.getUTCMonth() + 1).padStart(2, '0');
    const dd   = String(now.getUTCDate()).padStart(2, '0');
    const todayStart = new Date(`${yyyy}-${mm}-${dd}T00:00:00+05:00`).toISOString();
    const todayEnd   = new Date(`${yyyy}-${mm}-${dd}T23:59:59+05:00`).toISOString();

    const activeBranchId = (session as unknown as Record<string, unknown>).active_branch_id as string | null
      || (session as unknown as Record<string, unknown>).branch_id as string | null
      || '00000000-0000-0000-0000-000000000001';

    const isMod = can(session, 'feed.moderate', 'edit');
    const userId = session.id;
    let myUnitIds: string[] = [];
    if (!isMod) {
      const { data: unitRows } = await supabase.from('app_org_unit_members').select('unit_id').eq('user_id', userId);
      myUnitIds = (unitRows || []).map((r: Row) => r.unit_id as string);
    }

    // On shift
    let onShift: { working: number; finished: number; people: { id: string; name: string; photo_url: string | null }[] } = { working: 0, finished: 0, people: [] };
    try {
      const { data: shifts } = await supabase.from('staff_shifts')
        .select('id, user_id, user_name, status, started_at')
        .or(`branch_id.eq.${activeBranchId},branch_id.is.null`)
        .gte('started_at', todayStart);
      const working: { id: string; name: string; photo_url: string | null }[] = [];
      let finished = 0;
      for (const s of (shifts || []) as Row[]) {
        if ((s as Row).status === 'open') working.push({ id: (s as Row).user_id as string, name: (s as Row).user_name as string, photo_url: null });
        else finished++;
      }
      if (working.length) {
        const { data: sU } = await supabase.from('app_users').select('id, photo_path').in('id', working.map(p => p.id));
        if (sU) {
          const { getPhotoUrl } = await import('./profile') as typeof import('./profile');
          const pmap = new Map<string, string | null>();
          await Promise.all((sU as Row[]).map(async u => { pmap.set(u.id as string, u.photo_path ? await getPhotoUrl(u.photo_path as string) : null); }));
          working.forEach(p => { p.photo_url = pmap.get(p.id) ?? null; });
        }
      }
      onShift = { working: working.length, finished, people: working };
    } catch {}

    // Upcoming events (next 90 days)
    const ninetyDaysEnd = new Date(Date.now() + 90 * 86400000).toISOString();
    const { data: events } = await supabase.from('staff_events')
      .select('id, title, description, place, starts_at, ends_at, post_id, created_by, created_by_name')
      .eq('is_deleted', false)
      .gte('starts_at', todayStart)
      .lte('starts_at', ninetyDaysEnd)
      .order('starts_at', { ascending: true })
      .limit(50);

    // Birthdays + anniversaries next 90 days
    const bdNow = almatyNow();
    const bdYear = bdNow.getUTCFullYear(), bdMon = bdNow.getUTCMonth() + 1, bdD = bdNow.getUTCDate();
    const todayMs = Date.UTC(bdYear, bdMon - 1, bdD);
    const isLeapYear = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const { data: bdRows } = await supabase.from('app_users').select('id, display_name, birth_date, hired_on').eq('is_active', true).is('fired_at', null);
    const widgetBirthdays: { id: string; name: string; date_in_days: number; date: string }[] = [];
    const widgetAnniversaries: { id: string; name: string; date_in_days: number; years: number; date: string }[] = [];
    for (const u of (bdRows || []) as Row[]) {
      if (u.birth_date) {
        const bd = u.birth_date as string;
        if (bd.length >= 10) {
          const bm = Number(bd.slice(5, 7)), bda = Number(bd.slice(8, 10));
          const effD = (bm === 2 && bda === 29 && !isLeapYear(bdYear)) ? 28 : bda;
          let ms = Date.UTC(bdYear, bm - 1, effD);
          let diff = Math.round((ms - todayMs) / 86400000);
          if (diff < 0) {
            const ny = bdYear + 1;
            const effD2 = (bm === 2 && bda === 29 && !isLeapYear(ny)) ? 28 : bda;
            ms = Date.UTC(ny, bm - 1, effD2);
            diff = Math.round((ms - todayMs) / 86400000);
          }
          if (diff >= 0 && diff <= 90) {
            const yr2 = diff < 0 ? bdYear + 1 : bdYear;
            const dateStr = `${yr2}-${String(bm).padStart(2,'0')}-${String(effD).padStart(2,'0')}`;
            widgetBirthdays.push({ id: u.id as string, name: (u.display_name as string) || '', date_in_days: diff, date: dateStr });
          }
        }
      }
      if (u.hired_on) {
        const hd = u.hired_on as string;
        if (hd.length >= 10) {
          const hm = Number(hd.slice(5, 7)), hdd = Number(hd.slice(8, 10));
          const hYear = Number(hd.slice(0, 4));
          let annYear = bdYear;
          const effD = (hm === 2 && hdd === 29 && !isLeapYear(bdYear)) ? 28 : hdd;
          let ms = Date.UTC(bdYear, hm - 1, effD);
          let diff = Math.round((ms - todayMs) / 86400000);
          if (diff < 0) {
            annYear = bdYear + 1;
            const effD2 = (hm === 2 && hdd === 29 && !isLeapYear(annYear)) ? 28 : hdd;
            ms = Date.UTC(annYear, hm - 1, effD2);
            diff = Math.round((ms - todayMs) / 86400000);
          }
          const years = annYear - hYear;
          if (diff >= 0 && diff <= 90 && years > 0) {
            const annDateStr = `${annYear}-${String(hm).padStart(2,'0')}-${String(effD).padStart(2,'0')}`;
            widgetAnniversaries.push({ id: u.id as string, name: (u.display_name as string) || '', date_in_days: diff, years, date: annDateStr });
          }
        }
      }
    }
    widgetBirthdays.sort((a, b) => a.date_in_days - b.date_in_days);
    widgetAnniversaries.sort((a, b) => a.date_in_days - b.date_in_days);

    // Holidays next 90 days
    const holidays = await getHolidays(activeBranchId);
    let widgetHolidays = holidaysInRange(holidays, todayMs, 90, bdYear);

    // Dedup: merge event into holiday if same UTC+5 day and names match after normalization
    function normName(s: string) {
      return s.toLowerCase()
        .replace(/\b(день|мейрамы|праздник|православное|международный|международного|международная)\b/g, '')
        .replace(/[^a-zа-яё0-9\s]/g, '').replace(/\s+/g, ' ').trim();
    }
    const TZ5 = 5 * 3600_000;
    const dedupedEvents: typeof events = [];
    for (const ev of (events ?? []) as Row[]) {
      const evDate = new Date(new Date(ev.starts_at as string).getTime() + TZ5).toISOString().slice(0, 10);
      const evNorm = normName(ev.title as string);
      let merged = false;
      widgetHolidays = widgetHolidays.map(h => {
        if (h.date === evDate) {
          const hNorm = normName(h.name);
          if (hNorm.includes(evNorm) || evNorm.includes(hNorm)) {
            merged = true;
            return { ...h, event_id: ev.id, description: ev.description, place: ev.place, post_id: ev.post_id, created_by: ev.created_by, created_by_name: ev.created_by_name, all_day: true } as any;
          }
        }
        return h;
      });
      if (!merged) (dedupedEvents as any[]).push(ev);
    }
    const finalEvents = dedupedEvents;

    // BP: waiting (I'm approver) + mine (open cards I created)
    let bp: { waiting: number; mine: number } | null = null;
    if (can(session, 'bp.refunds', 'view') || can(session, 'bp.checkin', 'view') || can(session, 'bp.z_report', 'view') || can(session, 'bp.shift_accept', 'view') || can(session, 'bp.expense', 'view') || can(session, 'bp.client_statement', 'view')) {
      try {
        const approveProcesses: string[] = [];
        if (can(session, 'bp.refunds_approve', 'edit')) approveProcesses.push('refund');
        if (can(session, 'bp.checkin_approve', 'edit')) approveProcesses.push('checkin');
        if (can(session, 'bp.z_report_approve', 'edit')) approveProcesses.push('z_report');
        if (can(session, 'bp.shift_accept_approve', 'edit')) approveProcesses.push('shift_accept');
        if (can(session, 'bp.expense_approve', 'edit')) approveProcesses.push('expense');
        if (can(session, 'bp.client_statement_approve', 'edit')) approveProcesses.push('client_statement');

        let waiting = 0;
        if (approveProcesses.length) {
          const { count } = await supabase.from('bp_cards')
            .select('id', { count: 'exact', head: true })
            .in('process', approveProcesses)
            .eq('is_deleted', false)
            .not('stage', 'in', '(success,rejected)')
            .is('decided_at', null);
          waiting = count || 0;
        }

        const { count: mine } = await supabase.from('bp_cards')
          .select('id', { count: 'exact', head: true })
          .eq('author_user_id', session.id)
          .eq('is_deleted', false)
          .not('stage', 'in', '(success,rejected)');

        bp = { waiting, mine: mine || 0 };
      } catch {}
    }

    // Popular: top 3 posts over 7 days with score = reactions + comments + view_count, audience-filtered
    const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString();
    let popularQ = supabase.from('staff_feed_posts')
      .select('id, author_name, text, is_important')
      .is('deleted_at', null)
      .gte('created_at', sevenDaysAgo)
      .limit(50);
    if (!isMod) {
      const ap = ['audience_kind.eq.all', `audience_user_ids.cs.{${userId}}`, `author_id.eq.${userId}`, ...myUnitIds.length ? [`audience_unit_ids.ov.{${myUnitIds.join(',')}}`] : []];
      popularQ = popularQ.or(ap.join(','));
    }
    const { data: popularPosts } = await popularQ;

    let popular: { post_id: string; author_name: string; title: string; score: number }[] = [];
    if ((popularPosts || []).length > 0) {
      const popIds = (popularPosts || []).map((p: Row) => p.id as string);
      const [{ data: rcts }, { data: cmts }] = await Promise.all([
        supabase.from('staff_feed_reactions').select('post_id').in('post_id', popIds),
        supabase.from('staff_feed_comments').select('post_id').in('post_id', popIds).is('deleted_at', null),
      ]);
      const rmap: Record<string, number> = {};
      const cmap: Record<string, number> = {};
      for (const r of (rcts || []) as Row[]) rmap[r.post_id as string] = (rmap[r.post_id as string] || 0) + 1;
      for (const c of (cmts || []) as Row[]) cmap[c.post_id as string] = (cmap[c.post_id as string] || 0) + 1;

      popular = (popularPosts || []).map((p: Row) => ({
        post_id: p.id as string,
        author_name: p.author_name as string || 'Система',
        title: ((p.text as string) || '').slice(0, 60),
        score: (rmap[p.id as string] || 0) + (cmap[p.id as string] || 0) + ((p.view_count as number) || 0),
      })).filter(p => p.score > 0).sort((a, b) => b.score - a.score).slice(0, 3);
    }

    // Online users with names and photos
    const onlineUserIds = onlineIds();
    let onlineUsers: { id: string; name: string; photo_url: string | null }[] = [];
    if (onlineUserIds.length > 0) {
      const { data: oUsers } = await supabase.from('app_users')
        .select('id, display_name, photo_path').in('id', onlineUserIds).eq('is_active', true);
      if (oUsers) {
        const { getPhotoUrl } = await import('./profile') as typeof import('./profile');
        onlineUsers = await Promise.all((oUsers as Row[]).map(async u => ({
          id: u.id as string,
          name: u.display_name as string || '',
          photo_url: u.photo_path ? await getPhotoUrl(u.photo_path as string) : null,
        })));
      }
    }

    const result = {
      on_shift: onShift,
      online: { count: onlineUserIds.length, people: onlineUsers },
      events: finalEvents || [],
      birthdays: widgetBirthdays,
      anniversaries: widgetAnniversaries,
      holidays: widgetHolidays,
      bp,
      tasks: { doing: 0, helping: 0, assigned: 0, watching: 0, stub: true },
      popular,
    };

    widgetCache.set(cacheKey, { ts: Date.now(), data: result });
    res.json(result);
  });

  // ── Holidays settings ────────────────────────────────────────────────────────

  app.get('/kviz/api/settings/holidays', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.moderate', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const branchId = getActiveBranchId(session);
    const hols = await getHolidays(branchId);
    res.json(hols);
  });

  app.put('/kviz/api/settings/holidays', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.moderate', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }
    const branchId = getActiveBranchId(session);
    const body = req.body;
    if (!Array.isArray(body)) { res.status(400).json({ error: 'Ожидается массив' }); return; }
    const hols: HolidayEntry[] = (body as HolidayEntry[]).map(h => ({
      code:    String(h.code    || '').slice(0, 100),
      name:    esc(String(h.name    || '')).slice(0, 200),
      text:    esc(String(h.text    || '')).slice(0, 500),
      date:    String(h.date    || '').slice(0, 10),
      yearly:  Boolean(h.yearly),
      enabled: Boolean(h.enabled),
    }));
    await supabase.from('crm_settings').upsert({ branch_id: branchId, key: 'feed.holidays', value: hols }, { onConflict: 'branch_id,key' });
    // Invalidate widget cache for all users of this branch
    widgetCache.clear();
    res.json({ ok: true });
  });

  // ── Staff list (for audience picker and thanks) ───────────────────────────────

  app.get('/kviz/api/feed/staff', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const [{ data: staff }, { data: units }] = await Promise.all([
      supabase.from('app_users').select('id, display_name').eq('is_active', true).is('fired_at', null).order('display_name'),
      supabase.from('app_org_units').select('id, name').eq('is_archived', false).order('name'),
    ]);

    res.json({ staff: staff || [], units: units || [] });
  });

  // ── Notifications ─────────────────────────────────────────────────────────────

  app.get('/kviz/api/notifications', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const limit = Math.min(Number(req.query.limit) || 50, 100);
    const { data, error } = await supabase.from('app_notifications')
      .select('id, kind, title, body, link, entity_type, entity_id, created_at, read_at')
      .eq('user_id', session.id)
      .is('cleared_at', null)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
  });

  app.get('/kviz/api/notifications/history', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const limit = Math.min(Number(req.query.limit) || 50, 100);
    const before = req.query.before as string | undefined;
    const kind   = req.query.kind   as string | undefined;
    const cutoff = new Date(Date.now() - 30 * 24 * 3600_000).toISOString();

    let q = supabase.from('app_notifications')
      .select('id, kind, title, body, link, entity_type, entity_id, created_at, read_at, cleared_at')
      .eq('user_id', session.id)
      .gte('created_at', cutoff)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (before) q = q.lt('created_at', before);
    if (kind)   q = q.eq('kind', kind);

    const { data, error } = await q;
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
  });

  app.post('/kviz/api/notifications/clear', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const now = new Date().toISOString();
    await supabase.from('app_notifications')
      .update({ cleared_at: now, read_at: now })
      .eq('user_id', session.id)
      .is('cleared_at', null);
    res.json({ ok: true });
  });

  app.post('/kviz/api/notifications/:id/clear', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const now = new Date().toISOString();
    await supabase.from('app_notifications')
      .update({ cleared_at: now, read_at: now })
      .eq('id', req.params.id)
      .eq('user_id', session.id)
      .is('cleared_at', null);
    res.json({ ok: true });
  });

  app.get('/kviz/api/notifications/unread-count', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { count, error } = await supabase.from('app_notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', session.id)
      .is('read_at', null);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ count: count || 0 });
  });

  app.post('/kviz/api/notifications/:id/read', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    await supabase.from('app_notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .eq('user_id', session.id)
      .is('read_at', null);
    res.json({ ok: true });
  });

  app.post('/kviz/api/notifications/read-all', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    await supabase.from('app_notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('user_id', session.id)
      .is('read_at', null);
    res.json({ ok: true });
  });

  // ── Ideas ─────────────────────────────────────────────────────────────────────

  app.get('/kviz/api/ideas', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'ideas.main', 'view')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const sort   = req.query.sort === 'popular' ? 'popular' : 'new';
    const status = String(req.query.status || '');

    let q = supabase.from('staff_ideas')
      .select('id, author_id, author_name, is_anonymous, title, text, status, status_comment, reward, status_changed_at, created_at')
      .is('deleted_at', null);
    if (status && status !== 'all') q = q.eq('status', status);
    q = q.order('created_at', { ascending: false }).limit(100);

    const { data: ideas, error } = await q;
    if (error) { res.status(500).json({ error: error.message }); return; }

    const ids = (ideas || []).map((i: Row) => i.id as string);
    if (!ids.length) { res.json([]); return; }

    const { data: likes } = await supabase.from('staff_idea_likes')
      .select('idea_id, user_id').in('idea_id', ids);

    const likeMap: Record<string, { count: number; me: boolean }> = {};
    for (const l of (likes || []) as Row[]) {
      const iid = l.idea_id as string;
      if (!likeMap[iid]) likeMap[iid] = { count: 0, me: false };
      likeMap[iid].count++;
      if (l.user_id === session.id) likeMap[iid].me = true;
    }

    let result = (ideas || []).map((i: Row) => ({
      ...i,
      author_name: i.is_anonymous ? null : i.author_name,
      author_id:   i.is_anonymous ? null : i.author_id,
      likes: likeMap[i.id as string]?.count || 0,
      liked_by_me: likeMap[i.id as string]?.me || false,
      is_mine: !i.is_anonymous && i.author_id === session.id,
    }));

    if (sort === 'popular') {
      result = result.sort((a, b) => (b.likes as number) - (a.likes as number));
    }

    res.json(result);
  });

  app.post('/kviz/api/ideas', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'ideas.main', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const body = req.body as Row;
    const title = esc(String(body.title || '')).trim();
    const text  = esc(String(body.text  || '')).trim();
    const isAnon = Boolean(body.is_anonymous);
    if (!title) { res.status(400).json({ error: 'Суть идеи обязательна' }); return; }

    const { data, error } = await supabase.from('staff_ideas').insert({
      branch_id: '00000000-0000-0000-0000-000000000001',
      author_id:   isAnon ? null : session.id,
      author_name: isAnon ? null : session.display_name,
      is_anonymous: isAnon, title, text,
    }).select('id').single();
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json({ ok: true, id: (data as Row).id });
  });

  app.delete('/kviz/api/ideas/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const { data: idea } = await supabase.from('staff_ideas').select('author_id, status').eq('id', req.params.id).maybeSingle();
    if (!idea) { res.status(404).json({ error: 'Идея не найдена' }); return; }
    if ((idea as Row).author_id !== session.id) { res.status(403).json({ error: 'Нет прав' }); return; }
    if ((idea as Row).status !== 'new') { res.status(400).json({ error: 'Можно удалить только новую идею' }); return; }

    await supabase.from('staff_ideas').update({ deleted_at: new Date().toISOString() }).eq('id', req.params.id);
    res.json({ ok: true });
  });

  app.patch('/kviz/api/ideas/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'ideas.manage', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const body = req.body as Row;
    const VALID = ['new','accepted','in_progress','implemented','rejected'];
    if (!VALID.includes(String(body.status || ''))) { res.status(400).json({ error: 'Недопустимый статус' }); return; }

    const { data: idea } = await supabase.from('staff_ideas').select('author_id, is_anonymous, title').eq('id', req.params.id).maybeSingle();
    if (!idea) { res.status(404).json({ error: 'Идея не найдена' }); return; }

    const patch: Row = {
      status: body.status,
      status_comment: esc(String(body.status_comment || '')),
      status_changed_by: session.display_name,
      status_changed_at: new Date().toISOString(),
    };
    if (body.status === 'implemented' && body.reward) {
      patch.reward = esc(String(body.reward));
    }

    const { error } = await supabase.from('staff_ideas').update(patch).eq('id', req.params.id);
    if (error) { res.status(500).json({ error: error.message }); return; }

    const authorId = (idea as Row).author_id as string | null;
    if (authorId && !(idea as Row).is_anonymous) {
      const statusLabels: Record<string, string> = {
        accepted: 'принята', in_progress: 'в работе', implemented: 'внедрена', rejected: 'отклонена', new: 'новая',
      };
      await notify([authorId], {
        kind: 'idea_status',
        title: `Статус идеи изменён: «${statusLabels[String(body.status)] || body.status}»`,
        body: (idea as Row).title as string,
        link: `#ideas/${req.params.id}`,
        entity_type: 'idea', entity_id: req.params.id,
      });
    }

    if (body.status === 'implemented') {
      const authorName = (idea as Row).is_anonymous ? 'Аноним' : (
        authorId ? (await supabase.from('app_users').select('display_name').eq('id', authorId).maybeSingle()).data?.display_name as string || 'коллега' : 'коллега'
      );
      const title = (idea as Row).title as string;
      await supabase.from('staff_feed_posts').insert({
        branch_id: '00000000-0000-0000-0000-000000000001',
        kind: 'post',
        text: `🚀 Идея «${title}» внедрена! Спасибо, ${authorName}!`,
        links: [], files: [], is_important: false, is_pinned: false,
        auto_key: `idea_implemented:${req.params.id}`,
        audience_kind: 'all', audience_unit_ids: [], audience_user_ids: [],
      });
      emitLive({ topic: 'feed.changed' });
    }

    res.json({ ok: true });
  });

  app.post('/kviz/api/ideas/:id/like', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'ideas.main', 'edit')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const { data: existing } = await supabase.from('staff_idea_likes')
      .select('idea_id').eq('idea_id', req.params.id).eq('user_id', session.id).maybeSingle();

    if (existing) {
      await supabase.from('staff_idea_likes').delete().eq('idea_id', req.params.id).eq('user_id', session.id);
      res.json({ ok: true, action: 'removed' });
    } else {
      await supabase.from('staff_idea_likes').insert({ idea_id: req.params.id, user_id: session.id });
      res.json({ ok: true, action: 'added' });
    }
  });
}

// ── Auto-posts cron (birthdays + anniversaries) ──────────────────────────────

export async function runFeedAuto(): Promise<{ created: number; skipped: number }> {
  const now = almatyNow();
  const yyyy = now.getUTCFullYear();
  const mm   = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd   = String(now.getUTCDate()).padStart(2, '0');
  const todayStr = `${yyyy}-${mm}-${dd}`;
  const todayMs  = Date.UTC(yyyy, now.getUTCMonth(), now.getUTCDate());

  const { data: users } = await supabase.from('app_users')
    .select('id, display_name, birth_date, hired_on, position_id, branch_id')
    .eq('is_active', true)
    .is('fired_at', null);

  let created = 0, skipped = 0;

  for (const u of (users || []) as Row[]) {
    const uid  = u.id as string;
    const name = u.display_name as string;

    // ── Birthday
    if (u.birth_date) {
      const bd = String(u.birth_date).slice(5);
      if (bd === `${mm}-${dd}`) {
        const key = `birthday:${uid}:${yyyy}`;
        const { data: ex } = await supabase.from('staff_feed_posts').select('id').eq('auto_key', key).maybeSingle();
        if (!ex) {
          await supabase.from('staff_feed_posts').insert({
            branch_id: FIRST_BRANCH_ID,
            kind: 'birthday', text: `🎂 С днём рождения, ${name}! Поздравляем!`,
            links: [], files: [], is_important: false, is_pinned: false, auto_key: key,
            audience_kind: 'all', audience_unit_ids: [], audience_user_ids: [],
          });
          const { data: others } = await supabase.from('app_users').select('id').eq('is_active', true).is('fired_at', null).neq('id', uid);
          await notify((others || []).map((o: Row) => o.id as string), {
            kind: 'birthday', title: `День рождения у ${name}! 🎂`,
            body: 'Не забудьте поздравить коллегу', link: '#feed',
          });
          created++;
          emitLive({ topic: 'feed.changed' });
        } else { skipped++; }
      }
    }

    // ── Anniversary
    if (u.hired_on) {
      const hd = String(u.hired_on).slice(5);
      if (hd === `${mm}-${dd}`) {
        const start  = new Date(String(u.hired_on));
        const years  = yyyy - start.getFullYear();
        if (years > 0) {
          const key = `anniversary:${uid}:${yyyy}`;
          const { data: ex } = await supabase.from('staff_feed_posts').select('id').eq('auto_key', key).maybeSingle();
          if (!ex) {
            const label = years === 1 ? '1 год' : `${years} ${years < 5 ? 'года' : 'лет'}`;
            await supabase.from('staff_feed_posts').insert({
              branch_id: FIRST_BRANCH_ID,
              kind: 'anniversary', text: `🎉 ${name} с нами уже ${label}! Спасибо за работу!`,
              links: [], files: [], is_important: false, is_pinned: false, auto_key: key,
              audience_kind: 'all', audience_unit_ids: [], audience_user_ids: [],
            });
            created++;
            emitLive({ topic: 'feed.changed' });
          } else { skipped++; }
        }
      }
    }
  }

  // ── Newcomers (hired within last 7 days, no post yet)
  const posIds = [...new Set((users || []).map(u => (u as Row).position_id as string | null).filter(Boolean) as string[])];
  const brIds  = [...new Set((users || []).map(u => (u as Row).branch_id  as string | null).filter(Boolean) as string[])];
  const [posRes, brRes] = await Promise.all([
    posIds.length ? supabase.from('app_positions').select('id, name').in('id', posIds) : Promise.resolve({ data: [] as Row[] }),
    brIds.length  ? supabase.from('crm_branches').select('id, name').in('id', brIds)   : Promise.resolve({ data: [] as Row[] }),
  ]);
  const posMap = new Map<string, string>(); for (const p of ((posRes as { data: Row[] }).data || []) as Row[]) posMap.set(p.id as string, p.name as string);
  const brMap  = new Map<string, string>(); for (const b of ((brRes  as { data: Row[] }).data || []) as Row[]) brMap.set(b.id  as string, b.name as string);

  for (const u of (users || []) as Row[]) {
    if (!u.hired_on) continue;
    const hiredStr = String(u.hired_on).slice(0, 10);
    const hiredMs  = Date.UTC(Number(hiredStr.slice(0,4)), Number(hiredStr.slice(5,7))-1, Number(hiredStr.slice(8,10)));
    const daysSince = Math.round((todayMs - hiredMs) / 86400000);
    if (daysSince < 0 || daysSince >= 7) continue;
    const key = `newcomer:${u.id as string}`;
    const { data: ex } = await supabase.from('staff_feed_posts').select('id').eq('auto_key', key).maybeSingle();
    if (!ex) {
      const posName = u.position_id ? posMap.get(u.position_id as string) || '' : '';
      const brName  = u.branch_id   ? brMap.get(u.branch_id   as string) || '' : '';
      const parts   = [u.display_name as string, posName, brName].filter(Boolean);
      await supabase.from('staff_feed_posts').insert({
        branch_id: FIRST_BRANCH_ID,
        kind: 'post', text: `👋 Встречаем: ${parts.join(', ')}!`,
        links: [], files: [], is_important: false, is_pinned: false, auto_key: key,
        audience_kind: 'all', audience_unit_ids: [], audience_user_ids: [],
      });
      const { data: others } = await supabase.from('app_users').select('id').eq('is_active', true).is('fired_at', null).neq('id', u.id as string);
      await notify((others || []).map((o: Row) => o.id as string), {
        kind: 'system', title: `Новый сотрудник: ${u.display_name as string}`,
        body: posName || undefined, link: '#feed',
      });
      created++;
      emitLive({ topic: 'feed.changed' });
    } else { skipped++; }
  }

  // ── Holidays
  const hols = await getHolidays(FIRST_BRANCH_ID);
  for (const h of hols) {
    if (!h.enabled) continue;
    let matches = false;
    if (h.yearly) {
      matches = h.date === `${mm}-${dd}`;
    } else {
      matches = h.date === todayStr;
    }
    if (!matches) continue;
    const key = `holiday:${todayStr}:${h.code}`;
    const { data: ex } = await supabase.from('staff_feed_posts').select('id').eq('auto_key', key).maybeSingle();
    if (!ex) {
      await supabase.from('staff_feed_posts').insert({
        branch_id: FIRST_BRANCH_ID,
        kind: 'post', text: h.text,
        links: [], files: [], is_important: false, is_pinned: false, auto_key: key,
        audience_kind: 'all', audience_unit_ids: [], audience_user_ids: [],
      });
      created++;
      emitLive({ topic: 'feed.changed' });
    } else { skipped++; }
  }

  // Cleanup notifications older than 30 days
  await supabase.from('app_notifications')
    .delete()
    .lt('created_at', new Date(Date.now() - 30 * 24 * 3600_000).toISOString());

  return { created, skipped };
}
