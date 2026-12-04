import express, { Application } from 'express';
import multer from 'multer';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, requireAuth, can } from './auth';
import { almatyNow } from '../core/almatyNow';
import { emitLive } from '../core/liveBus';
import { notify } from '../lib/notify';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

function esc(s: string) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

type Row = Record<string, unknown>;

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

  // ── Feed posts ───────────────────────────────────────────────────────────────

  app.get('/kviz/api/feed/posts', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'feed.main', 'view')) { res.status(403).json({ error: 'Нет прав' }); return; }

    const limit = Math.min(Number(req.query.limit) || 20, 50);
    const before = String(req.query.before || '');
    const userId = session.id;

    let q = supabase
      .from('staff_feed_posts')
      .select('id, author_id, author_name, kind, text, links, files, thanks_to, poll, is_important, is_pinned, auto_key, created_at, edited_at')
      .is('deleted_at', null)
      .order('is_pinned', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(limit);
    if (before) q = q.lt('created_at', before);

    const { data: posts, error } = await q;
    if (error) { res.status(500).json({ error: error.message }); return; }

    const ids = (posts || []).map((p: Row) => p.id as string);
    if (!ids.length) { res.json([]); return; }

    // Reactions counts
    const { data: reactions } = await supabase
      .from('staff_feed_reactions')
      .select('post_id, emoji, user_id')
      .in('post_id', ids);

    // Comment counts
    const { data: commentCounts } = await supabase
      .from('staff_feed_comments')
      .select('post_id')
      .in('post_id', ids)
      .is('deleted_at', null);

    // Read status for important posts
    const { data: reads } = await supabase
      .from('staff_feed_reads')
      .select('post_id')
      .in('post_id', ids)
      .eq('user_id', userId);

    // Poll votes for current user
    const { data: myVotes } = await supabase
      .from('staff_feed_poll_votes')
      .select('post_id, option_idx')
      .in('post_id', ids)
      .eq('user_id', userId);

    // Poll vote totals
    const { data: allVotes } = await supabase
      .from('staff_feed_poll_votes')
      .select('post_id, option_idx, user_id')
      .in('post_id', ids);

    const reactionMap: Record<string, Record<string, { count: number; me: boolean }>> = {};
    for (const r of (reactions || []) as Row[]) {
      const pid = r.post_id as string;
      const emoji = r.emoji as string;
      if (!reactionMap[pid]) reactionMap[pid] = {};
      if (!reactionMap[pid][emoji]) reactionMap[pid][emoji] = { count: 0, me: false };
      reactionMap[pid][emoji].count++;
      if (r.user_id === userId) reactionMap[pid][emoji].me = true;
    }

    const commentMap: Record<string, number> = {};
    for (const c of (commentCounts || []) as Row[]) {
      const pid = c.post_id as string;
      commentMap[pid] = (commentMap[pid] || 0) + 1;
    }

    const readSet = new Set((reads || []).map((r: Row) => r.post_id as string));

    const myVoteMap: Record<string, number[]> = {};
    for (const v of (myVotes || []) as Row[]) {
      const pid = v.post_id as string;
      if (!myVoteMap[pid]) myVoteMap[pid] = [];
      myVoteMap[pid].push(v.option_idx as number);
    }

    const pollTotalMap: Record<string, Record<number, number>> = {};
    for (const v of (allVotes || []) as Row[]) {
      const pid = v.post_id as string;
      const idx = v.option_idx as number;
      if (!pollTotalMap[pid]) pollTotalMap[pid] = {};
      pollTotalMap[pid][idx] = (pollTotalMap[pid][idx] || 0) + 1;
    }

    const enriched = (posts || []).map((p: Row) => {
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
          voted: myIdxs.length > 0,
          my_votes: myIdxs,
          options: opts.map((o: string, i: number) => ({
            text: o,
            count: totals[i] || 0,
            pct: total > 0 ? Math.round(((totals[i] || 0) / total) * 100) : 0,
          })),
          total_votes: total,
        };
      }
      return {
        ...p,
        reactions: reactionMap[pid] || {},
        comments_count: commentMap[pid] || 0,
        read_by_me: readSet.has(pid),
        poll: pollResult,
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
    if (!['post', 'thanks', 'poll'].includes(kind)) { res.status(400).json({ error: 'Недопустимый тип' }); return; }

    const isImportant = Boolean(body.is_important) && can(session, 'feed.moderate', 'edit');
    const isPinned    = Boolean(body.is_pinned)    && can(session, 'feed.moderate', 'edit');

    const text  = esc(String(body.text || '')).trim();
    const links = Array.isArray(body.links) ? (body.links as Row[]).map(l => ({ url: String(l.url || ''), title: String(l.title || '') })) : [];
    const files = Array.isArray(body.files) ? (body.files as Row[]).map(f => ({ path: String(f.path || ''), name: String(f.name || ''), type: String(f.type || ''), size: Number(f.size || 0) })) : [];

    const insert: Row = {
      branch_id: '00000000-0000-0000-0000-000000000001',
      author_id: session.id,
      author_name: session.display_name,
      kind, text, links, files,
      is_important: isImportant,
      is_pinned: isPinned,
    };

    if (kind === 'thanks') {
      if (!body.thanks_to) { res.status(400).json({ error: 'Укажите получателя' }); return; }
      insert.thanks_to = String(body.thanks_to);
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
    if (error) { res.status(500).json({ error: error.message }); return; }

    emitLive({ topic: 'feed.changed' });

    // Notify all active users about important post
    if (isImportant) {
      const { data: users } = await supabase.from('app_users').select('id').eq('is_active', true).is('fired_at', null).neq('id', session.id);
      const ids = (users || []).map((u: Row) => u.id as string);
      await notify(ids, {
        kind: 'post_important',
        title: 'Важный пост',
        body: text.slice(0, 100) || undefined,
        link: `#feed/${(data as Row).id}`,
        entity_type: 'feed_post',
        entity_id: (data as Row).id as string,
      });
    }

    // Notify thanks recipient
    if (kind === 'thanks' && insert.thanks_to) {
      const { data: recipient } = await supabase.from('app_users').select('id, display_name').eq('id', insert.thanks_to).maybeSingle();
      if (recipient) {
        await notify([String((recipient as Row).id)], {
          kind: 'thanks',
          title: `${session.display_name} говорит «Спасибо»`,
          body: text.slice(0, 100) || undefined,
          link: `#feed/${(data as Row).id}`,
          entity_type: 'feed_post',
          entity_id: (data as Row).id as string,
        });
      }
    }

    res.json({ ok: true, id: (data as Row).id });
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
    if (error) { res.status(500).json({ error: error.message }); return; }
    emitLive({ topic: 'feed.changed' });
    res.json({ ok: true });
  });

  app.delete('/kviz/api/feed/posts/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const { id } = req.params;
    const { data: post } = await supabase.from('staff_feed_posts').select('author_id, files, deleted_at').eq('id', id).maybeSingle();
    if (!post || (post as Row).deleted_at) { res.status(404).json({ error: 'Пост не найден' }); return; }

    const isAuthor = (post as Row).author_id === session.id;
    const isMod = can(session, 'feed.moderate', 'edit');
    if (!isAuthor && !isMod) { res.status(403).json({ error: 'Нет прав' }); return; }

    // Delete files from storage
    const files = ((post as Row).files as Row[]) || [];
    if (files.length) {
      await supabase.storage.from('staff-feed').remove(files.map((f: Row) => f.path as string));
    }

    await supabase.from('staff_feed_posts').update({ deleted_at: new Date().toISOString() }).eq('id', id);
    emitLive({ topic: 'feed.changed' });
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
    res.json(data || []);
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

    // Notify post author
    const { data: post } = await supabase.from('staff_feed_posts').select('author_id, text').eq('id', req.params.id).maybeSingle();
    if (post && (post as Row).author_id && (post as Row).author_id !== session.id) {
      await notify([String((post as Row).author_id)], {
        kind: 'post_comment',
        title: `${session.display_name} прокомментировал пост`,
        body: text.slice(0, 80),
        link: `#feed/${req.params.id}`,
        entity_type: 'feed_post', entity_id: req.params.id,
      });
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
      .select('user_id, read_at')
      .eq('post_id', req.params.id);

    // Count total active users for "N of M"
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

    // Remove existing votes
    await supabase.from('staff_feed_poll_votes').delete().eq('post_id', req.params.id).eq('user_id', session.id);
    // Insert new
    await supabase.from('staff_feed_poll_votes').insert(indexes.map(i => ({ post_id: req.params.id, user_id: session.id, option_idx: i })));
    emitLive({ topic: 'feed.changed' });
    res.json({ ok: true });
  });

  // ── Staff list (for thanks recipient picker) ─────────────────────────────────

  app.get('/kviz/api/feed/staff', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    const { data } = await supabase.from('app_users').select('id, display_name').eq('is_active', true).is('fired_at', null).order('display_name');
    res.json(data || []);
  });

  // ── Notifications ─────────────────────────────────────────────────────────────

  app.get('/kviz/api/notifications', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }

    const limit = Math.min(Number(req.query.limit) || 50, 100);
    const { data, error } = await supabase.from('app_notifications')
      .select('id, kind, title, body, link, entity_type, entity_id, created_at, read_at')
      .eq('user_id', session.id)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) { res.status(500).json({ error: error.message }); return; }
    res.json(data || []);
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

    // Notify author (if not anonymous)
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

    // Autopost on implemented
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

  // Fetch active users with dates matching today
  const { data: users } = await supabase.from('app_users')
    .select('id, display_name, birth_date, hired_on')
    .eq('is_active', true)
    .is('fired_at', null);

  let created = 0, skipped = 0;

  for (const u of (users || []) as Row[]) {
    const uid  = u.id as string;
    const name = u.display_name as string;

    // Birthday
    if (u.birth_date) {
      const bd = String(u.birth_date).slice(5); // MM-DD
      if (bd === `${mm}-${dd}`) {
        const key = `birthday:${uid}:${yyyy}`;
        const { data: ex } = await supabase.from('staff_feed_posts').select('id').eq('auto_key', key).maybeSingle();
        if (!ex) {
          await supabase.from('staff_feed_posts').insert({
            branch_id: '00000000-0000-0000-0000-000000000001',
            kind: 'birthday', text: `🎂 С днём рождения, ${name}! Поздравляем!`,
            links: [], files: [], is_important: false, is_pinned: false, auto_key: key,
          });
          // Notify all active users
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

    // Anniversary
    if (u.hired_on) {
      const hd = String(u.hired_on).slice(5);
      if (hd === `${mm}-${dd}`) {
        const start  = new Date(String(u.hired_on));
        const years  = yyyy - start.getFullYear();
        if (years <= 0) continue;
        const key = `anniversary:${uid}:${yyyy}`;
        const { data: ex } = await supabase.from('staff_feed_posts').select('id').eq('auto_key', key).maybeSingle();
        if (!ex) {
          const label = years === 1 ? '1 год' : `${years} ${years < 5 ? 'года' : 'лет'}`;
          await supabase.from('staff_feed_posts').insert({
            branch_id: '00000000-0000-0000-0000-000000000001',
            kind: 'anniversary', text: `🎉 ${name} с нами уже ${label}! Спасибо за работу!`,
            links: [], files: [], is_important: false, is_pinned: false, auto_key: key,
          });
          created++;
          emitLive({ topic: 'feed.changed' });
        } else { skipped++; }
      }
    }
  }

  return { created, skipped };
}
