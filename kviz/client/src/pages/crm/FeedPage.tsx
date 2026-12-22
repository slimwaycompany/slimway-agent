import { useState, useEffect, useRef, useCallback, useContext } from 'react';
import { useLive } from '../../lib/live';
import { usePerm } from '../../lib/permContext';
import { PermContext } from '../../lib/permContext';
import { useBreakpoint } from '../../lib/useBreakpoint';
import { toast } from '../../lib/toast';
import { Composer } from './feed/Composer';
import { PostCard, type FeedPost } from './feed/PostCard';
import { Widgets } from './feed/Widgets';
import { MyDay } from './feed/MyDay';

// ── Filter popover ────────────────────────────────────────────────────────────

type FilterState = { q: string; kind: string; important: boolean; mine: boolean; pinned: boolean };

function FeedFilter({ filter, onChange }: { filter: FilterState; onChange: (f: FilterState) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState(filter.q);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);

  const hasActive = filter.q || filter.kind || filter.important || filter.mine || filter.pinned;

  function apply(partial: Partial<FilterState>) { onChange({ ...filter, ...partial }); }

  return (
    <div ref={ref} style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 6 }}>
      <div style={{ position: 'relative' }}>
        <input value={q} onChange={e => { setQ(e.target.value); apply({ q: e.target.value }); }}
          placeholder="Поиск в ленте…"
          style={{ padding: '7px 32px 7px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', width: 180 }} />
        <span style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', fontSize: 14, color: 'var(--text-2)', pointerEvents: 'none' }}>🔍</span>
      </div>
      <button onClick={() => setOpen(o => !o)}
        style={{ padding: '7px 10px', borderRadius: 'var(--r-sm)', border: `1px solid ${hasActive ? 'var(--primary)' : 'var(--border)'}`, background: hasActive ? 'var(--primary-soft)' : 'var(--bg)', color: hasActive ? 'var(--primary)' : 'var(--text-2)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', fontWeight: hasActive ? 700 : 400 }}>
        ⚙
      </button>
      {open && (
        <div style={{ position: 'absolute', top: '100%', right: 0, zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: 12, width: 240, boxShadow: 'var(--sh-2)', marginTop: 4 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Фильтр</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <select value={filter.kind} onChange={e => apply({ kind: e.target.value })}
              style={{ padding: '7px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }}>
              <option value="">Все типы</option>
              <option value="post">Сообщения</option>
              <option value="poll">Опросы</option>
              <option value="thanks">Благодарности</option>
              <option value="event">События</option>
              <option value="birthday">Дни рождения</option>
              <option value="anniversary">Годовщины</option>
            </select>
            {(['important', 'mine', 'pinned'] as const).map(k => (
              <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text)', cursor: 'pointer' }}>
                <input type="checkbox" checked={filter[k]} onChange={e => apply({ [k]: e.target.checked })}
                  style={{ accentColor: 'var(--primary)', width: 15, height: 15 }} />
                {k === 'important' ? 'Только важные' : k === 'mine' ? 'Только мои' : 'Закреплённые'}
              </label>
            ))}
            {hasActive && (
              <button onClick={() => { onChange({ q: '', kind: '', important: false, mine: false, pinned: false }); setQ(''); setOpen(false); }}
                style={{ padding: '6px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', cursor: 'pointer', fontSize: 13, color: 'var(--text-2)', fontFamily: 'inherit' }}>
                Сбросить фильтр
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main feed page ────────────────────────────────────────────────────────────

const LS_SIDES = 'feed.sides';

export default function FeedPage() {
  const canView  = usePerm('feed.main', 'view');
  const canEdit  = usePerm('feed.main', 'edit');
  const isMod    = usePerm('feed.moderate', 'edit');
  const canEvent = usePerm('feed.event_create', 'edit');
  const { display_name } = useContext(PermContext);
  const bp = useBreakpoint();

  const [myId,   setMyId]   = useState<string | null>(null);
  const [posts,  setPosts]  = useState<FeedPost[]>([]);
  const [loading,     setLoading]     = useState(true);
  const [hasMore,     setHasMore]     = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [filter, setFilter] = useState<FilterState>({ q: '', kind: '', important: false, mine: false, pinned: false });

  // Desktop: show/hide both side columns (remembered in localStorage)
  const [showSides, setShowSides] = useState(() => {
    try { return localStorage.getItem(LS_SIDES) !== 'false'; } catch { return true; }
  });

  // Mobile/tablet panel state
  const [mobilePanelTab, setMobilePanelTab] = useState<'myday' | 'widgets' | null>(null);

  const viewedPosts = useRef(new Set<string>());
  const postRefs    = useRef<Record<string, HTMLDivElement | null>>({});

  function toggleSides() {
    setShowSides(v => {
      try { localStorage.setItem(LS_SIDES, String(!v)); } catch {}
      return !v;
    });
  }

  function buildUrl(before?: string) {
    const p = new URLSearchParams();
    p.set('limit', '20');
    if (before) p.set('before', before);
    if (filter.q) p.set('q', filter.q);
    if (filter.kind) p.set('kind', filter.kind);
    if (filter.important) p.set('important', '1');
    if (filter.mine) p.set('mine', '1');
    if (filter.pinned) p.set('pinned', '1');
    return `/kviz/api/feed/posts?${p}`;
  }

  const fetchPosts = useCallback(async (before?: string): Promise<FeedPost[]> => {
    const r = await fetch(buildUrl(before), { credentials: 'include' });
    if (!r.ok) return [];
    return (await r.json()) as FeedPost[];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter]);

  const load = useCallback(async () => {
    setLoading(true);
    const data = await fetchPosts();
    setPosts(data);
    setHasMore(data.length === 20);
    setLoading(false);
  }, [fetchPosts]);

  const loadMore = async () => {
    if (!posts.length || loadingMore) return;
    setLoadingMore(true);
    const last = posts[posts.length - 1].created_at;
    const data = await fetchPosts(last);
    setPosts(ps => [...ps, ...data]);
    setHasMore(data.length === 20);
    setLoadingMore(false);
  };

  useEffect(() => {
    if (!myId) {
      fetch('/kviz/api/me', { credentials: 'include' }).then(r => r.json())
        .then((d: { id?: string }) => d.id && setMyId(d.id)).catch(() => {});
    }
    load();
  }, []);

  useEffect(() => { load(); }, [filter]);

  useLive(['feed.changed'], () => load());

  const handleReact = async (id: string, emoji: string) => {
    await fetch(`/kviz/api/feed/posts/${id}/reactions`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ emoji }) });
    setPosts(ps => ps.map(p => {
      if (p.id !== id) return p;
      const r = { ...p.reactions };
      if (!r[emoji]) r[emoji] = { count: 0, me: false };
      if (r[emoji].me) { r[emoji] = { count: r[emoji].count - 1, me: false }; }
      else { r[emoji] = { count: r[emoji].count + 1, me: true }; }
      return { ...p, reactions: r, my_reaction: r[emoji].me ? emoji : Object.entries(r).find(([,v]) => v.me)?.[0] || null };
    }));
  };

  const handleRead = async (id: string) => {
    await fetch(`/kviz/api/feed/posts/${id}/read`, { method: 'POST', credentials: 'include' });
    setPosts(ps => ps.map(p => p.id === id ? { ...p, read_by_me: true } : p));
  };

  const handleVote = async (id: string, indexes: number[]) => {
    const r = await fetch(`/kviz/api/feed/posts/${id}/vote`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ options: indexes }) });
    const d = await r.json();
    if (!r.ok) { toast.error(d.error || 'Ошибка'); return; }
    load();
  };

  const handleDelete = async (id: string) => {
    const r = await fetch(`/kviz/api/feed/posts/${id}`, { method: 'DELETE', credentials: 'include' });
    if (r.ok) setPosts(ps => ps.filter(p => p.id !== id));
    else toast.error('Ошибка удаления');
  };

  const handleMuteToggle = (id: string, muted: boolean) => {
    setPosts(ps => ps.map(p => p.id === id ? { ...p, muted } : p));
  };

  const handleScrolledIntoView = useCallback(async (id: string) => {
    if (viewedPosts.current.has(id)) return;
    viewedPosts.current.add(id);
    await fetch(`/kviz/api/feed/posts/${id}/view`, { method: 'POST', credentials: 'include' });
    setPosts(ps => ps.map(p => p.id === id ? { ...p, view_count: (p.view_count || 0) + 1 } : p));
  }, []);

  const handleScrollToPost = (postId: string) => {
    postRefs.current[postId]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  if (!canView) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100dvh', fontFamily: "'Manrope',system-ui,sans-serif", color: 'var(--text-2)' }}>
      Нет доступа к ленте
    </div>
  );

  const isPhone   = bp === 'phone';
  const isTablet  = bp === 'tablet';
  const isDesktop = bp === 'desktop';

  const feedCenterStyle: React.CSSProperties = { flex: 1, minWidth: 0 };
  // Max readable text width inside center column
  const textMaxWidth = 760;

  const PostsList = (
    <>
      {loading ? (
        <div style={{ textAlign: 'center', color: 'var(--text-2)', padding: 40, fontSize: 14 }}>Загрузка…</div>
      ) : posts.length === 0 ? (
        <div style={{ textAlign: 'center', color: 'var(--text-2)', padding: 40, fontSize: 14 }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>📰</div>
          <div>{filter.q || filter.kind || filter.important || filter.mine || filter.pinned ? 'Ничего не найдено по фильтру' : 'Лента пуста. Напишите первым!'}</div>
        </div>
      ) : (
        <>
          {posts.map(p => (
            <div key={p.id} ref={el => { postRefs.current[p.id] = el; }}
              style={{ maxWidth: textMaxWidth }}>
              <PostCard post={p} canEdit={canEdit} isMod={isMod}
                myName={display_name} myId={myId}
                onReact={handleReact} onRead={handleRead} onVote={handleVote}
                onDelete={handleDelete} onMuteToggle={handleMuteToggle}
                onScrolledIntoView={handleScrolledIntoView} />
            </div>
          ))}
          {hasMore && (
            <div style={{ textAlign: 'center', marginTop: 8, marginBottom: 20 }}>
              <button onClick={loadMore} disabled={loadingMore}
                style={{ padding: '10px 24px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', cursor: 'pointer', fontSize: 14, fontFamily: 'inherit', color: 'var(--text)', fontWeight: 600 }}>
                {loadingMore ? 'Загрузка…' : 'Показать ещё'}
              </button>
            </div>
          )}
        </>
      )}
    </>
  );

  const FeedHeader = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
      <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--text)', flex: 1 }}>Лента</div>
      <FeedFilter filter={filter} onChange={setFilter} />
      {isDesktop && (
        <button onClick={toggleSides} title={showSides ? 'Скрыть панели' : 'Показать панели'}
          style={{ padding: '7px 10px', borderRadius: 'var(--r-sm)', border: `1px solid ${showSides ? 'var(--primary)' : 'var(--border)'}`, background: showSides ? 'var(--primary-soft)' : 'var(--bg)', color: showSides ? 'var(--primary)' : 'var(--text-2)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
          •••
        </button>
      )}
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100dvh', fontFamily: "'Manrope',system-ui,sans-serif", background: 'var(--bg)', color: 'var(--text)' }}>

      {/* ── Desktop: 20 / 60 / 20 grid ── */}
      {isDesktop && (
        <div style={{ flex: 1, overflow: 'hidden', display: 'grid', gap: 16, padding: '14px 16px',
          gridTemplateColumns: showSides ? 'minmax(220px,20%) minmax(0,1fr) minmax(240px,20%)' : '1fr' }}>

          {/* Left — My Day (sticky, own scroll) */}
          {showSides && (
            <div style={{ position: 'sticky', top: 0, maxHeight: '100dvh', overflowY: 'auto', scrollbarWidth: 'thin', paddingBottom: 16 }}>
              <MyDay filter={filter} onFilterChange={setFilter} />
            </div>
          )}

          {/* Center — Composer + feed */}
          <div style={{ overflowY: 'auto', ...feedCenterStyle }}>
            {canEdit && <Composer onCreated={load} isMod={isMod} canEvent={canEvent} />}
            {FeedHeader}
            {PostsList}
          </div>

          {/* Right — Widgets (sticky, own scroll) */}
          {showSides && (
            <div style={{ position: 'sticky', top: 0, maxHeight: '100dvh', overflowY: 'auto', scrollbarWidth: 'thin', paddingBottom: 16 }}>
              <Widgets onScrollToPost={handleScrollToPost} onReload={load} />
            </div>
          )}
        </div>
      )}

      {/* ── Tablet: center + right, MyDay above as horizontal strip ── */}
      {isTablet && (
        <div style={{ flex: 1, overflow: 'hidden', display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 280px', gap: 12, padding: '12px 14px' }}>
          <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
            {/* MyDay horizontal strip */}
            <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 8, marginBottom: 8, scrollSnapType: 'x mandatory', WebkitOverflowScrolling: 'touch' }}>
              <div style={{ minWidth: 220, maxWidth: 260, scrollSnapAlign: 'start', flexShrink: 0 }}>
                <MyDay filter={filter} onFilterChange={setFilter} />
              </div>
            </div>
            {canEdit && <Composer onCreated={load} isMod={isMod} canEvent={canEvent} />}
            {FeedHeader}
            {PostsList}
          </div>
          <div style={{ overflowY: 'auto', scrollbarWidth: 'thin' }}>
            <Widgets onScrollToPost={handleScrollToPost} onReload={load} />
          </div>
        </div>
      )}

      {/* ── Phone: single column with panel tabs ── */}
      {isPhone && (
        <div style={{ flex: 1, overflowY: 'auto', padding: '10px' }}>
          {/* Panel tabs */}
          <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
            {(['myday', 'widgets'] as const).map(tab => (
              <button key={tab} onClick={() => setMobilePanelTab(mobilePanelTab === tab ? null : tab)}
                style={{ flex: 1, padding: '9px 10px', background: mobilePanelTab === tab ? 'var(--primary-soft)' : 'var(--surface)', border: `1px solid ${mobilePanelTab === tab ? 'var(--primary)' : 'var(--border)'}`, borderRadius: 'var(--r-md)', cursor: 'pointer', fontSize: 13, fontWeight: 600, color: mobilePanelTab === tab ? 'var(--primary)' : 'var(--text)', fontFamily: 'inherit' }}>
                {tab === 'myday' ? 'Мой день' : 'Виджеты'}
              </button>
            ))}
          </div>
          {mobilePanelTab === 'myday'    && <div style={{ marginBottom: 12 }}><MyDay filter={filter} onFilterChange={setFilter} /></div>}
          {mobilePanelTab === 'widgets'  && <div style={{ marginBottom: 12 }}><Widgets onScrollToPost={handleScrollToPost} onReload={load} /></div>}
          {canEdit && <Composer onCreated={load} isMod={isMod} canEvent={canEvent} />}
          {FeedHeader}
          {PostsList}
        </div>
      )}

      <style>{`
        @media (max-width: 640px) { input, textarea, select { font-size: 16px !important; } }
      `}</style>
    </div>
  );
}
