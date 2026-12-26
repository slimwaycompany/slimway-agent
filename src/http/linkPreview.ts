import { Router } from 'express';
import { createHash } from 'crypto';
import { promises as dns } from 'dns';
import { getSessionWithPerms } from './auth';
import { supabase } from '../db/supabase';

// In-memory rate limiter: 30 req/min per user
const rateMap = new Map<string, { count: number; resetAt: number }>();
function rateLimitOk(userId: string): boolean {
  const now = Date.now();
  let e = rateMap.get(userId);
  if (!e || e.resetAt < now) { e = { count: 0, resetAt: now + 60_000 }; rateMap.set(userId, e); }
  return ++e.count <= 30;
}

function isPrivateIp(ip: string): boolean {
  if (ip === '::1') return true;
  if (ip.startsWith('::ffff:')) return isPrivateIp(ip.slice(7));
  const p = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (p) {
    const [a, b] = [+p[1], +p[2]];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  const lo = ip.toLowerCase();
  if (lo.startsWith('fc') || lo.startsWith('fd') || lo.startsWith('fe80')) return true;
  return false;
}

function decodeHtml(s: string): string {
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function parseOg(html: string) {
  const og: Record<string, string> = {};
  const metaRe = /<meta[^>]+>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRe.exec(html)) !== null) {
    const tag = m[0];
    const prop = tag.match(/property=["']og:(\w+)["']/i);
    const cont = tag.match(/content=["']([^"']*)["']/i);
    if (prop && cont) og[prop[1]] = cont[1];
  }
  if (!og.title) {
    const t = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (t) og.title = t[1];
  }
  if (!og.description) {
    const dm = html.match(/<meta\s[^>]*name=["']description["'][^>]*content=["']([^"']*)["']/i)
      || html.match(/<meta\s[^>]*content=["']([^"']*)["'][^>]*name=["']description["']/i);
    if (dm) og.description = dm[1];
  }
  return {
    title:       og.title       ? decodeHtml(og.title).trim().slice(0, 200)       : undefined,
    description: og.description ? decodeHtml(og.description).trim().slice(0, 500) : undefined,
    image_url:   og.image?.startsWith('https://') ? og.image : undefined,
    site_name:   og.site_name   ? decodeHtml(og.site_name).trim().slice(0, 100)   : undefined,
  };
}

async function fetchPage(startUrl: string): Promise<string | null> {
  let url = startUrl;
  for (let hop = 0; hop <= 3; hop++) {
    let parsed: URL;
    try { parsed = new URL(url); } catch { return null; }
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    if (parsed.port && !['', '80', '443'].includes(parsed.port)) return null;
    if (parsed.username || parsed.password) return null;

    let ip: string;
    try { ip = (await dns.lookup(parsed.hostname)).address; } catch { return null; }
    if (isPrivateIp(ip)) return null;

    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 5000);
    let resp: Response;
    try {
      resp = await fetch(url, {
        signal: ctrl.signal, redirect: 'manual',
        headers: { Accept: 'text/html,*/*;q=0.9', 'User-Agent': 'SlimWayBot/1.0' },
      });
    } catch { clearTimeout(to); return null; }
    clearTimeout(to);

    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      if (!loc || hop >= 3) return null;
      try { url = new URL(loc, url).href; } catch { return null; }
      continue;
    }

    if (!(resp.headers.get('content-type') ?? '').includes('text/html')) return null;

    const reader = resp.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (total < 512 * 1024) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) { chunks.push(value); total += value.length; }
      }
    } catch { return null; }
    return Buffer.concat(chunks.map(c => Buffer.from(c))).toString('utf-8');
  }
  return null;
}

const CACHE_OK_MS  = 7 * 86400_000;
const CACHE_ERR_MS = 3600_000;

export function buildLinkPreviewRouter(): Router {
  const router = Router();

  router.get('/kviz/api/link-preview', async (req, res) => {
    const session = await getSessionWithPerms(req);
    if (!session) return res.status(401).json({ error: 'Unauthorized' });
    if (!rateLimitOk(session.id)) return res.status(429).json({ error: 'Слишком много запросов' });

    const rawUrl = String(req.query.url ?? '').trim();
    if (!rawUrl) return res.status(400).json({ error: 'url required' });

    // Skip own-app links
    const appHost = (() => { try { return new URL(process.env.PUBLIC_BASE_URL || 'https://slimway-agent.onrender.com').hostname; } catch { return 'slimway-agent.onrender.com'; } })();
    try {
      const h = new URL(rawUrl).hostname;
      if (h === appHost || h.endsWith('.' + appHost)) return res.json({ status: 'skip' });
    } catch { return res.status(400).json({ error: 'invalid url' }); }

    const urlHash = createHash('sha256').update(rawUrl).digest('hex');

    // Cache lookup
    try {
      const { data: row, error: dbErr } = await supabase.from('app_link_previews')
        .select('title,description,image_url,site_name,status,fetched_at')
        .eq('url_hash', urlHash).maybeSingle();
      if (dbErr?.code === '42P01') return res.json({ status: 'empty' });
      if (row) {
        const age = Date.now() - new Date(row.fetched_at as string).getTime();
        if (age < (row.status === 'ok' ? CACHE_OK_MS : CACHE_ERR_MS)) {
          return res.json({ status: row.status, title: row.title, description: row.description, image_url: row.image_url, site_name: row.site_name });
        }
      }
    } catch (e) { console.error('[link-preview] cache read', e); }

    // Fetch
    const html = await fetchPage(rawUrl);
    const ogData = html ? parseOg(html) : { title: undefined, description: undefined, image_url: undefined, site_name: undefined };
    const status: 'ok' | 'empty' | 'error' = html ? (ogData.title ? 'ok' : 'empty') : 'error';

    try {
      await supabase.from('app_link_previews').upsert({
        url_hash: urlHash, url: rawUrl,
        title: ogData.title ?? null, description: ogData.description ?? null,
        image_url: ogData.image_url ?? null, site_name: ogData.site_name ?? null,
        status, fetched_at: new Date().toISOString(),
      }, { onConflict: 'url_hash' });
    } catch (e: unknown) {
      if ((e as Record<string, unknown>)?.code !== '42P01') console.error('[link-preview] cache write', e);
    }

    res.json({ status, ...ogData });
  });

  return router;
}
