import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { Router } from 'express';
import multer from 'multer';
import { supabase } from '../db/supabase';
import { getSessionWithPerms, can } from './auth';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

const KB_DIR = path.resolve(process.cwd(), 'kb');

interface KbFrontmatter { seed_key?: string; title?: string; section?: string; sort?: number; kind?: string; tab?: string }

function parseFrontmatter(content: string): { fm: KbFrontmatter; body: string } {
  if (!content.startsWith('---')) return { fm: {}, body: content };
  const end = content.indexOf('\n---', 3);
  if (end === -1) return { fm: {}, body: content };
  const fmText = content.slice(4, end);
  const body = content.slice(end + 4).trim();
  const fm: KbFrontmatter = {};
  for (const line of fmText.split('\n')) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const k = line.slice(0, colon).trim() as keyof KbFrontmatter;
    const v = line.slice(colon + 1).trim().replace(/^['"]|['"]$/g, '');
    if (k === 'sort') (fm as any)[k] = Number(v);
    else (fm as any)[k] = v;
  }
  return { fm, body };
}

async function seedSection(secPath: string, tab: string): Promise<void> {
  const secReadme = path.join(secPath, '_section.md');
  const secDir = path.basename(secPath);
  let secTitle = secDir.replace(/^\d+-/, '').replace(/-/g, ' ');
  let secSeedKey = secDir;
  let secSort = parseInt(secDir) || 0;

  if (fs.existsSync(secReadme)) {
    const { fm } = parseFrontmatter(fs.readFileSync(secReadme, 'utf8'));
    if (fm.title) secTitle = fm.title;
    if (fm.seed_key) secSeedKey = fm.seed_key;
    if (fm.sort !== undefined) secSort = fm.sort;
  }

  const { data: existing } = await supabase.from('kb_sections').select('id,edited_by_admin').eq('seed_key', secSeedKey).maybeSingle();
  let sectionId: string;
  if (!existing) {
    const { data: ins } = await supabase.from('kb_sections').insert({ title: secTitle, sort: secSort, seed_key: secSeedKey, tab }).select('id').single();
    sectionId = (ins as any).id;
  } else {
    sectionId = (existing as any).id;
    if (!(existing as any).edited_by_admin) {
      await supabase.from('kb_sections').update({ title: secTitle, sort: secSort, tab }).eq('id', sectionId);
    }
  }

  const articleFiles = fs.readdirSync(secPath)
    .filter(f => f.endsWith('.md') && f !== '_section.md' && /^\d+-/.test(f))
    .sort();

  for (const artFile of articleFiles) {
    const content = fs.readFileSync(path.join(secPath, artFile), 'utf8');
    const { fm, body } = parseFrontmatter(content);
    const artTitle = fm.title || artFile.replace(/^\d+-/, '').replace(/\.md$/, '').replace(/-/g, ' ');
    const artSeedKey = fm.seed_key || `${secSeedKey}/${artFile.replace(/\.md$/, '')}`;
    const artSort = fm.sort ?? (parseInt(artFile) || 0);
    const artKind = fm.kind || 'article';

    // Check for quiz sidecar
    const quizPath = path.join(secPath, artFile.replace(/\.md$/, '.quiz.json'));
    let quizData: unknown = undefined;
    if (fs.existsSync(quizPath)) {
      try { quizData = JSON.parse(fs.readFileSync(quizPath, 'utf8')); } catch {}
    }

    const { data: existingArt } = await supabase.from('kb_articles').select('id,edited_by_admin').eq('seed_key', artSeedKey).maybeSingle();
    if (!existingArt) {
      const ins: Record<string, unknown> = { section_id: sectionId, title: artTitle, body, sort: artSort, seed_key: artSeedKey, kind: artKind };
      if (quizData !== undefined) {
        // Write quiz only if column exists; ignore error if not
        try { ins.quiz = quizData; } catch {}
      }
      await supabase.from('kb_articles').insert(ins);
    } else if (!(existingArt as any).edited_by_admin) {
      const upd: Record<string, unknown> = { title: artTitle, body, sort: artSort, kind: artKind };
      if (quizData !== undefined) {
        try { upd.quiz = quizData; } catch {}
      }
      await supabase.from('kb_articles').update(upd).eq('id', (existingArt as any).id);
    }
  }
}

export async function seedKb(): Promise<void> {
  if (!fs.existsSync(KB_DIR)) return;

  // New structure: kb/<tab>/NN-section/
  const tabDirs = fs.readdirSync(KB_DIR)
    .filter(d => !d.startsWith('.') && fs.statSync(path.join(KB_DIR, d)).isDirectory())
    .sort();

  for (const tabDir of tabDirs) {
    const tabPath = path.join(KB_DIR, tabDir);
    const sectionDirs = fs.readdirSync(tabPath)
      .filter(d => /^\d+-/.test(d) && fs.statSync(path.join(tabPath, d)).isDirectory())
      .sort();
    for (const secDir of sectionDirs) {
      await seedSection(path.join(tabPath, secDir), tabDir);
    }
  }

  console.log('[kb] seed complete');
}

export function buildKbRouter(): Router {
  const r = Router();

  // GET /kviz/api/kb — sections with their articles (nav tree)
  r.get('/kviz/api/kb', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data: sections } = await supabase.from('kb_sections')
        .select('id,title,sort,tab').eq('is_archived', false).order('sort');
      if (!sections?.length) { res.json([]); return; }
      const { data: articles } = await supabase.from('kb_articles')
        .select('id,section_id,title,sort,kind,attachments').eq('is_archived', false).order('sort');
      const artBySec = new Map<string, unknown[]>();
      for (const a of articles ?? []) {
        const sid = String((a as any).section_id);
        if (!artBySec.has(sid)) artBySec.set(sid, []);
        artBySec.get(sid)!.push(a);
      }
      res.json(sections.map(s => ({ ...(s as object), articles: artBySec.get(String((s as any).id)) ?? [] })));
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // GET /kviz/api/kb/articles/:id
  r.get('/kviz/api/kb/articles/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    try {
      const { data, error } = await supabase.from('kb_articles').select('*').eq('id', req.params.id).single();
      if (error || !data) { res.status(404).json({ error: 'Статья не найдена' }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // PUT /kviz/api/kb/articles/:id — edit (kb.edit)
  r.put('/kviz/api/kb/articles/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'kb.edit', 'edit') && session.role !== 'admin') { res.status(403).json({ error: 'Нет права редактирования базы знаний' }); return; }
    try {
      const { title, body, kind, section_id } = req.body as Record<string, string>;
      const upd: Record<string, unknown> = { title, body, edited_by_admin: true, updated_by_name: session.display_name, updated_at: new Date().toISOString() };
      if (kind) upd.kind = kind;
      if (section_id) upd.section_id = section_id;
      const { error } = await supabase.from('kb_articles').update(upd).eq('id', req.params.id);
      if (error) { res.status(500).json({ error: 'Ошибка сохранения' }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // PATCH /kviz/api/kb/articles/:id — archive
  r.patch('/kviz/api/kb/articles/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'kb.edit', 'edit') && session.role !== 'admin') { res.status(403).json({ error: 'Нет права' }); return; }
    try {
      const { is_archived } = req.body as Record<string, unknown>;
      const { error } = await supabase.from('kb_articles').update({ is_archived: Boolean(is_archived), updated_by_name: session.display_name, updated_at: new Date().toISOString() }).eq('id', req.params.id);
      if (error) { res.status(500).json({ error: 'Ошибка' }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // POST /kviz/api/kb/articles — create
  r.post('/kviz/api/kb/articles', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'kb.edit', 'edit') && session.role !== 'admin') { res.status(403).json({ error: 'Нет права' }); return; }
    try {
      const { section_id, title, body = '' } = req.body as Record<string, string>;
      if (!section_id || !title?.trim()) { res.status(400).json({ error: 'section_id и title обязательны' }); return; }
      const { data: maxRow } = await supabase.from('kb_articles').select('sort').eq('section_id', section_id).order('sort', { ascending: false }).limit(1).maybeSingle();
      const sort = maxRow ? Number((maxRow as any).sort ?? 0) + 10 : 10;
      const { data, error } = await supabase.from('kb_articles').insert({ section_id, title: title.trim(), body: body ?? '', sort, is_archived: false, edited_by_admin: true, updated_by_name: session.display_name, updated_at: new Date().toISOString() }).select().single();
      if (error) { res.status(500).json({ error: 'Ошибка создания статьи' }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // POST /kviz/api/kb/sections — create
  r.post('/kviz/api/kb/sections', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'kb.edit', 'edit') && session.role !== 'admin') { res.status(403).json({ error: 'Нет права' }); return; }
    try {
      const { title, tab = 'crm' } = req.body as Record<string, string>;
      if (!title?.trim()) { res.status(400).json({ error: 'title обязателен' }); return; }
      const { data: maxRow } = await supabase.from('kb_sections').select('sort').order('sort', { ascending: false }).limit(1).maybeSingle();
      const sort = maxRow ? Number((maxRow as any).sort ?? 0) + 10 : 10;
      const { data, error } = await supabase.from('kb_sections').insert({ title: title.trim(), sort, is_archived: false, edited_by_admin: true, tab }).select().single();
      if (error) { res.status(500).json({ error: 'Ошибка создания раздела' }); return; }
      res.json(data);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // PATCH /kviz/api/kb/sections/:id — archive
  r.patch('/kviz/api/kb/sections/:id', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'kb.edit', 'edit') && session.role !== 'admin') { res.status(403).json({ error: 'Нет права' }); return; }
    try {
      const { is_archived } = req.body as Record<string, unknown>;
      const { error } = await supabase.from('kb_sections').update({ is_archived: Boolean(is_archived), edited_by_admin: true }).eq('id', req.params.id);
      if (error) { res.status(500).json({ error: 'Ошибка' }); return; }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // POST /kviz/api/kb/articles/:id/files — upload to Storage bucket kb
  r.post('/kviz/api/kb/articles/:id/files', upload.single('file'), async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'kb.edit', 'edit') && session.role !== 'admin') { res.status(403).json({ error: 'Нет права' }); return; }
    if (!req.file) { res.status(400).json({ error: 'Файл не прикреплён' }); return; }
    try {
      const { data: art } = await supabase.from('kb_articles').select('attachments').eq('id', req.params.id).single();
      if (!art) { res.status(404).json({ error: 'Статья не найдена' }); return; }
      const { originalname, mimetype, buffer } = req.file;
      const ext = (originalname.split('.').pop() || 'bin').toLowerCase();
      const allowed = ['pdf', 'docx', 'xlsx', 'png', 'jpg', 'jpeg', 'webp'];
      if (!allowed.includes(ext)) { res.status(400).json({ error: 'Поддерживаются pdf/docx/xlsx/png/jpg/webp' }); return; }
      const storagePath = `articles/${req.params.id}/${randomUUID()}.${ext}`;
      const { error: upErr } = await supabase.storage.from('kb').upload(storagePath, buffer, { contentType: mimetype });
      if (upErr) {
        const msg = upErr.message.includes('bucket') || upErr.message.includes('not found')
          ? 'Создайте bucket kb в Supabase Storage (public)' : upErr.message;
        res.status(500).json({ error: msg }); return;
      }
      const { data: pub } = supabase.storage.from('kb').getPublicUrl(storagePath);
      const entry = { name: originalname, url: pub.publicUrl, size: buffer.length, mime: mimetype };
      const attachments = [...((art as any).attachments ?? []), entry];
      await supabase.from('kb_articles').update({ attachments, edited_by_admin: true, updated_by_name: session.display_name, updated_at: new Date().toISOString() }).eq('id', req.params.id);
      res.json(entry);
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  // DELETE /kviz/api/kb/articles/:id/files/:idx — remove attachment by index
  r.delete('/kviz/api/kb/articles/:id/files/:idx', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) { res.status(401).json({ error: 'Unauthorized' }); return; }
    if (!can(session, 'kb.edit', 'edit') && session.role !== 'admin') { res.status(403).json({ error: 'Нет права' }); return; }
    try {
      const { data: art } = await supabase.from('kb_articles').select('attachments').eq('id', req.params.id).single();
      if (!art) { res.status(404).json({ error: 'Статья не найдена' }); return; }
      const idx = Number(req.params.idx);
      const attachments: any[] = [...((art as any).attachments ?? [])];
      if (idx < 0 || idx >= attachments.length) { res.status(400).json({ error: 'Индекс не найден' }); return; }
      const removed = attachments.splice(idx, 1)[0];
      // Extract Storage path from URL
      const url: string = removed.url || '';
      const storagePathMatch = url.match(/\/storage\/v1\/object\/public\/kb\/(.+)$/);
      if (storagePathMatch) await supabase.storage.from('kb').remove([storagePathMatch[1]]);
      await supabase.from('kb_articles').update({ attachments, edited_by_admin: true, updated_by_name: session.display_name, updated_at: new Date().toISOString() }).eq('id', req.params.id);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: String(e) }); }
  });

  return r;
}
