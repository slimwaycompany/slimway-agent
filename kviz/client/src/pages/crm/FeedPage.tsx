import { useState, useEffect, useRef, useCallback, useContext } from 'react';
import { useLive } from '../../lib/live';
import { usePerm, useUserId } from '../../lib/permContext';
import { PermContext } from '../../lib/permContext';
import { useBreakpoint } from '../../lib/useBreakpoint';
import { toast } from '../../lib/toast';
import { Composer } from './feed/Composer';
import { PostCard, type FeedPost } from './feed/PostCard';
import { Widgets } from './feed/Widgets';
import { MyDay } from './feed/MyDay';
import { Tip } from '../../components/Tip';

export type FilterState = { q: string; kind: string; important: boolean; mine: boolean; pinned: boolean; me: boolean };

const LS_SIDES = 'feed.sides';

const QUICK_BTNS: { label: string; apply: Partial<FilterState> }[] = [
  { label: 'Все',       apply: { kind: '', important: false, me: false } },
  { label: 'Важные',    apply: { kind: '', important: true,  me: false } },
  { label: 'Мне',       apply: { kind: '', important: false, me: true  } },
  { label: 'События',   apply: { kind: 'event', important: false, me: false } },
  { label: 'Опросы',    apply: { kind: 'poll',  important: false, me: false } },
];

const QUICK_TIP_IDS = ['feed.filter.all', 'feed.filter.important', 'feed.filter.me', 'feed.filter.events', 'feed.filter.polls'];

function quickActive(f: FilterState, btn: { apply: Partial<FilterState> }): boolean {
  if (btn.apply.kind !== undefined && f.kind !== btn.apply.kind) return false;
  if (btn.apply.important !== undefined && f.important !== btn.apply.important) return false;
  if (btn.apply.me !== undefined && f.me !== btn.apply.me) return false;
  return true;
}

function GearDropdown({ filter, onChange }: { filter: FilterState; onChange: (f: FilterState) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);

  const hasExtra = filter.mine || filter.pinned || (filter.kind === 'thanks' || filter.kind === 'birthday' || filter.kind === 'anniversary');
  function apply(p: Partial<FilterState>) { onChange({ ...filter, ...p }); }

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button onClick={() => setOpen(o => !o)}
        style={{ padding: '7px 10px', borderRadius: 'var(--r-sm)', border: `1px solid ${hasExtra ? 'var(--primary)' : 'var(--border)'}`, background: hasExtra ? 'var(--primary-soft)' : 'var(--bg)', color: hasExtra ? 'var(--primary)' : 'var(--text-2)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', fontWeight: hasExtra ? 700 : 400 }}>
        ⚙
      </button>
      {open && (
        <div style={{ position: 'absolute', top: '100%', right: 0, zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: 12, width: 220, boxShadow: 'var(--sh-2)', marginTop: 4 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-2)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Дополнительно</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {(['mine', 'pinned'] as const).map(k => (
              <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text)', cursor: 'pointer' }}>
                <input type="checkbox" checked={filter[k]} onChange={e => apply({ [k]: e.target.checked })}
                  style={{ accentColor: 'var(--primary)', width: 15, height: 15 }} />
                {k === 'mine' ? 'Только мои' : 'Закреплённые'}
              </label>
            ))}
            <select value={filter.kind === 'thanks' || filter.kind === 'birthday' || filter.kind === 'anniversary' ? filter.kind : ''}
              onChange={e => apply({ kind: e.target.value, important: false, me: false })}
              style={{ padding: '7px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }}>
              <option value="">Любой тип</option>
              <option value="thanks">Благодарности</option>
              <option value="birthday">Дни рождения</option>
              <option value="anniversary">Годовщины</option>
            </select>
            {hasExtra && (
              <button onClick={() => { onChange({ ...filter, mine: false, pinned: false, kind: filter.kind === 'thanks' || filter.kind === 'birthday' || filter.kind === 'anniversary' ? '' : filter.kind }); setOpen(false); }}
                style={{ padding: '6px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', cursor: 'pointer', fontSize: 13, color: 'var(--text-2)', fontFamily: 'inherit' }}>
                Сбросить
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function FeedPage() {
  const canView  = usePerm('feed.main', 'view');
  const canEdit  = usePerm('feed.main', 'edit');
  const isMod    = usePerm('feed.moderate', 'edit');
  const canEvent = usePerm('feed.event_create', 'edit');
  const canBp    = usePerm('bp.refunds', 'view') || usePerm('bp.checkin', 'view') || usePerm('bp.z_report', 'view');
  const { display_name } = useContext(PermContext);
  const bp = useBreakpoint();
  const myId = useUserId();

  const [topPosts,  setTopPosts]  = useState<FeedPost[]>([]);
  const [listPosts, setListPosts] = useState<FeedPost[]>([]);
  const [loading,     setLoading]     = useState(true);
  const [hasMore,     setHasMore]     = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [newFromOthers, setNewFromOthers] = useState(0);
  const [importantExpanded, setImportantExpanded] = useState(false);

  const [filter, setFilter] = useState<FilterState>({ q: '', kind: '', important: false, mine: false, pinned: false, me: false });
  const [rawQ, setRawQ] = useState('');
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [showSides, setShowSides] = useState(() => {
    try { return localStorage.getItem(LS_SIDES) !== 'false'; } catch { return true; }
  });
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);

  const viewedPosts = useRef(new Set<string>());
  const postRefs    = useRef<Record<string, HTMLDivElement | null>>({});
  const knownIds    = useRef(new Set<string>());

  function toggleSides() {
    setShowSides(v => {
      try { localStorage.setItem(LS_SIDES, String(!v)); } catch {}
      return !v;
    });
  }

  const hasFilter = filter.q || filter.kind || filter.important || filter.mine || filter.pinned || filter.me;

  function buildUrl(section?: string, before?: string, before_id?: string): string {
    const p = new URLSearchParams();
    p.set('limit', '20');
    if (section) p.set('section', section);
    if (before)    p.set('before', before);
    if (before_id) p.set('before_id', before_id);
    if (filter.q)         p.set('q', filter.q);
    if (filter.kind)      p.set('kind', filter.kind);
    if (filter.important) p.set('important', '1');
    if (filter.mine)      p.set('mine', '1');
    if (filter.pinned)    p.set('pinned', '1');
    if (filter.me)        p.set('me', '1');
    return `/kviz/api/feed/posts?${p}`;
  }

  const load = useCallback(async () => {
    setLoading(true);
    if (!hasFilter) {
      const [topData, listData] = await Promise.all([
        fetch(buildUrl('top'), { credentials: 'include' }).then(r => r.ok ? r.json() : [] as FeedPost[]),
        fetch(buildUrl('list'), { credentials: 'include' }).then(r => r.ok ? r.json() : [] as FeedPost[]),
      ]);
      setTopPosts(topData);
      setListPosts(listData);
      setHasMore((listData as FeedPost[]).length === 20);
      knownIds.current = new Set([...(topData as FeedPost[]).map(p => p.id), ...(listData as FeedPost[]).map(p => p.id)]);
    } else {
      const listData: FeedPost[] = await fetch(buildUrl(), { credentials: 'include' }).then(r => r.ok ? r.json() : []);
      setTopPosts([]);
      setListPosts(listData);
      setHasMore(listData.length === 20);
    }
    setNewFromOthers(0);
    setLoading(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter]);

  const handleOwnPost = useCallback(() => { load(); }, [load]);

  const loadMore = async () => {
    if (!listPosts.length || loadingMore) return;
    const last = listPosts[listPosts.length - 1];
    setLoadingMore(true);
    const data: FeedPost[] = await fetch(buildUrl(hasFilter ? undefined : 'list', last.created_at, last.id), { credentials: 'include' }).then(r => r.ok ? r.json() : []);
    data.forEach(p => knownIds.current.add(p.id));
    setListPosts(ps => {
      const newPosts = data.filter(p => !ps.some(e => e.id === p.id));
      return [...ps, ...newPosts];
    });
    setHasMore(data.length === 20);
    setLoadingMore(false);
  };

  // On live update: refresh top, check for new from others, update in-place
  const checkNew = useCallback(async () => {
    if (!canView) return;
    const topData: FeedPost[] = await fetch(buildUrl('top'), { credentials: 'include' }).then(r => r.ok ? r.json() : []);
    setTopPosts(topData);
    if (hasFilter) return;
    const listData: FeedPost[] = await fetch(buildUrl('list'), { credentials: 'include' }).then(r => r.ok ? r.json() : []);
    const newOthers = listData.filter(p => !knownIds.current.has(p.id) && p.author_id !== myId);
    if (newOthers.length > 0) {
      setNewFromOthers(n => n + newOthers.length);
      newOthers.forEach(p => knownIds.current.add(p.id));
    } else {
      // Update existing posts in-place (reactions, comments, read status)
      setListPosts(ps => ps.map(p => {
        const updated = listData.find(d => d.id === p.id);
        return updated || p;
      }));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, myId, canView, hasFilter]);

  useEffect(() => { load(); }, [load]);
  useLive(['feed.changed'], () => checkNew());

  function handleSearchChange(value: string) {
    setRawQ(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => { setFilter(f => ({ ...f, q: value })); }, 300);
  }

  function applyQuick(btn: { apply: Partial<FilterState> }) {
    setFilter(f => ({ ...f, ...btn.apply }));
  }

  const handleReact = async (id: string, emoji: string) => {
    await fetch(`/kviz/api/feed/posts/${id}/reactions`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ emoji }) });
    const patch = (ps: FeedPost[]) => ps.map(p => {
      if (p.id !== id) return p;
      const r = { ...p.reactions };
      if (!r[emoji]) r[emoji] = { count: 0, me: false };
      if (r[emoji].me) { r[emoji] = { count: r[emoji].count - 1, me: false }; }
      else             { r[emoji] = { count: r[emoji].count + 1, me: true  }; }
      return { ...p, reactions: r, my_reaction: r[emoji].me ? emoji : Object.entries(r).find(([,v]) => v.me)?.[0] || null };
    });
    setTopPosts(patch); setListPosts(patch);
  };

  const handleRead = async (id: string) => {
    const r = await fetch(`/kviz/api/feed/posts/${id}/read`, { method: 'POST', credentials: 'include' });
    if (!r.ok) { toast.error('Не удалось отметить'); return; }
    setTopPosts(ps => ps.map(p => p.id === id ? { ...p, read_by_me: true } : p));
    setListPosts(ps => ps.map(p => p.id === id ? { ...p, read_by_me: true } : p));
    // Move to list: reload list page 1 to pick it up in the right position
    const listData: FeedPost[] = await fetch(buildUrl('list'), { credentials: 'include' }).then(r2 => r2.ok ? r2.json() : []);
    setListPosts(ps => {
      const merged = [...listData, ...ps.filter(p => !listData.some(d => d.id === p.id))];
      return merged;
    });
  };

  const handleVote = async (id: string, indexes: number[]) => {
    const r = await fetch(`/kviz/api/feed/posts/${id}/vote`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ options: indexes }) });
    const d = await r.json();
    if (!r.ok) { toast.error(d.error || 'Ошибка'); return; }
    load();
  };

  const handleDelete = async (id: string) => {
    const r = await fetch(`/kviz/api/feed/posts/${id}`, { method: 'DELETE', credentials: 'include' });
    if (r.ok) { setTopPosts(ps => ps.filter(p => p.id !== id)); setListPosts(ps => ps.filter(p => p.id !== id)); }
    else toast.error('Ошибка удаления');
  };

  const handleMuteToggle = (id: string, muted: boolean) => {
    const patch = (ps: FeedPost[]) => ps.map(p => p.id === id ? { ...p, muted } : p);
    setTopPosts(patch); setListPosts(patch);
  };

  const handleScrolledIntoView = useCallback(async (id: string) => {
    if (viewedPosts.current.has(id)) return;
    viewedPosts.current.add(id);
    await fetch(`/kviz/api/feed/posts/${id}/view`, { method: 'POST', credentials: 'include' });
    const patch = (ps: FeedPost[]) => ps.map(p => p.id === id ? { ...p, view_count: (p.view_count || 0) + 1 } : p);
    setTopPosts(patch); setListPosts(patch);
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

  // Important block: unread important posts from topPosts
  const unreadImportant = topPosts.filter(p => p.is_important && !p.read_by_me);
  const shownImportant  = importantExpanded ? unreadImportant : unreadImportant.slice(0, 2);
  const hiddenImportant = unreadImportant.length - 2;

  // Main feed list: pinned from top + list posts (deduped)
  const pinnedPosts = topPosts.filter(p => p.is_pinned);
  const allListPosts = [...pinnedPosts, ...listPosts.filter(p => !pinnedPosts.some(pin => pin.id === p.id))];

  function renderPost(p: FeedPost) {
    return (
      <div key={p.id} ref={el => { postRefs.current[p.id] = el; }}>
        <PostCard post={p} canEdit={canEdit} isMod={isMod}
          myName={display_name} myId={myId}
          onReact={handleReact} onRead={handleRead} onVote={handleVote}
          onDelete={handleDelete} onMuteToggle={handleMuteToggle}
          onScrolledIntoView={handleScrolledIntoView} />
      </div>
    );
  }

  const FilterRow = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
      {/* Quick buttons */}
      {QUICK_BTNS.map((btn, i) => {
        const active = quickActive(filter, btn);
        return (
          <Tip key={btn.label} id={QUICK_TIP_IDS[i]}>
            <button onClick={() => applyQuick(btn)}
              style={{ padding: '6px 14px', borderRadius: 'var(--r-full)', border: `1px solid ${active ? 'var(--primary)' : 'var(--border)'}`, background: active ? 'var(--primary-soft)' : 'var(--bg)', color: active ? 'var(--primary)' : 'var(--text-2)', cursor: 'pointer', fontSize: 13, fontWeight: active ? 700 : 400, fontFamily: 'inherit', flexShrink: 0 }}>
              {btn.label}
            </button>
          </Tip>
        );
      })}
      {/* Search */}
      <div style={{ flex: 1, minWidth: 120, position: 'relative' }}>
        <input value={rawQ} onChange={e => handleSearchChange(e.target.value)}
          placeholder="Поиск…"
          style={{ width: '100%', padding: '6px 32px 6px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit', boxSizing: 'border-box' }} />
        <span style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', fontSize: 13, color: 'var(--text-2)', pointerEvents: 'none' }}>🔍</span>
      </div>
      {/* Gear */}
      <GearDropdown filter={filter} onChange={setFilter} />
      {/* Desktop column toggle */}
      {isDesktop && (
        <button onClick={toggleSides} title={showSides ? 'Скрыть панели' : 'Показать панели'}
          style={{ padding: '7px 10px', borderRadius: 'var(--r-sm)', border: `1px solid ${showSides ? 'var(--primary)' : 'var(--border)'}`, background: showSides ? 'var(--primary-soft)' : 'var(--bg)', color: showSides ? 'var(--primary)' : 'var(--text-2)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', flexShrink: 0 }}>
          •••
        </button>
      )}
    </div>
  );

  const ImportantBlock = unreadImportant.length > 0 ? (
    <div style={{ marginBottom: 12 }}>
      {shownImportant.map(p => (
        <div key={p.id} style={{ background: 'var(--pin, var(--warning-soft))', borderRadius: 'var(--r-lg)', padding: '12px 14px', marginBottom: 8, border: '1px solid var(--warning)', color: 'var(--on-pin, var(--text))' }}>
          <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 4, color: 'var(--warning)' }}>❗ Важное сообщение</div>
          <div style={{ fontSize: 13, color: 'var(--text)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: 8 }}>
            {p.text?.slice(0, 200)}{p.text && p.text.length > 200 ? '…' : ''}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Tip id="feed.important.read">
              <button onClick={() => handleRead(p.id)}
                style={{ padding: '6px 14px', background: 'var(--warning)', color: '#fff', border: 'none', borderRadius: 'var(--r-sm)', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' }}>
                ✓ Прочитано
              </button>
            </Tip>
          </div>
        </div>
      ))}
      {!importantExpanded && hiddenImportant > 0 && (
        <button onClick={() => setImportantExpanded(true)}
          style={{ width: '100%', padding: '7px', background: 'var(--warning-soft, var(--primary-soft))', border: '1px solid var(--warning)', borderRadius: 'var(--r-lg)', cursor: 'pointer', fontSize: 13, color: 'var(--warning)', fontFamily: 'inherit', fontWeight: 600 }}>
          Ещё {hiddenImportant} важных
        </button>
      )}
    </div>
  ) : null;

  const NewBanner = newFromOthers > 0 ? (
    <div style={{ marginBottom: 10 }}>
      <Tip id="feed.new_messages">
        <button onClick={() => { load(); setNewFromOthers(0); }}
          style={{ width: '100%', padding: '10px', background: 'var(--primary-soft)', border: '1px solid var(--primary)', borderRadius: 'var(--r-lg)', cursor: 'pointer', fontSize: 13, fontWeight: 700, color: 'var(--primary)', fontFamily: 'inherit' }}>
          Новых сообщений: {newFromOthers} ↑
        </button>
      </Tip>
    </div>
  ) : null;

  const PostsList = (
    <>
      {loading ? (
        <div style={{ textAlign: 'center', color: 'var(--text-2)', padding: 40, fontSize: 14 }}>Загрузка…</div>
      ) : allListPosts.length === 0 && !unreadImportant.length ? (
        <div style={{ textAlign: 'center', color: 'var(--text-2)', padding: 40, fontSize: 14 }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>📰</div>
          <div>{hasFilter ? 'Ничего не найдено по фильтру' : 'Лента пуста. Напишите первым!'}</div>
        </div>
      ) : (
        <>
          {allListPosts.map(p => renderPost(p))}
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

  const CenterContent = (
    <>
      {canEdit && <Composer onCreated={handleOwnPost} isMod={isMod} canEvent={canEvent} canBp={canBp} />}
      {NewBanner}
      {FilterRow}
      {ImportantBlock}
      {PostsList}
    </>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100dvh', fontFamily: "'Manrope',system-ui,sans-serif", color: 'var(--text)', background: 'var(--bg)' }}>

      {/* ── Desktop ── */}
      {isDesktop && (
        <div style={{ flex: 1, overflowY: 'auto', display: 'grid', gap: 16, padding: '14px 16px',
          gridTemplateColumns: showSides ? 'minmax(250px,1fr) minmax(0,3fr) minmax(250px,1fr)' : '1fr',
          alignItems: 'start' }}>
          {showSides && (
            <div style={{ position: 'sticky', top: 0, maxHeight: '100dvh', overflowY: 'auto', scrollbarWidth: 'thin', paddingBottom: 16 }}>
              <MyDay />
            </div>
          )}
          <div>
            {CenterContent}
          </div>
          {showSides && (
            <div style={{ position: 'sticky', top: 0, maxHeight: '100dvh', overflowY: 'auto', scrollbarWidth: 'thin', paddingBottom: 16 }}>
              <Widgets onScrollToPost={handleScrollToPost} onReload={load} />
            </div>
          )}
        </div>
      )}

      {/* ── Tablet: MyDay strip above, center + right ── */}
      {isTablet && (
        <div style={{ flex: 1, overflowY: 'auto', display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 280px', gap: 12, padding: '12px 14px', alignItems: 'start' }}>
          <div>
            {/* MyDay horizontal strip */}
            <div style={{ marginBottom: 10 }}><MyDay /></div>
            {CenterContent}
          </div>
          <div style={{ position: 'sticky', top: 0, maxHeight: '100dvh', overflowY: 'auto', scrollbarWidth: 'thin', paddingBottom: 16 }}>
            <Widgets onScrollToPost={handleScrollToPost} onReload={load} />
          </div>
        </div>
      )}

      {/* ── Phone ── */}
      {isPhone && (
        <div style={{ flex: 1, overflowY: 'auto', padding: 10 }}>
          <div style={{ marginBottom: 10 }}><MyDay /></div>
          {canEdit && <Composer onCreated={handleOwnPost} isMod={isMod} canEvent={canEvent} canBp={canBp} />}
          {NewBanner}
          {FilterRow}
          {ImportantBlock}
          {PostsList}
          {/* Widgets toggle */}
          <div style={{ marginTop: 10 }}>
            <button onClick={() => setMobilePanelOpen(o => !o)}
              style={{ width: '100%', padding: '10px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-lg)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', color: 'var(--text)', fontWeight: 600 }}>
              {mobilePanelOpen ? '↑ Скрыть' : '↓ Кто на смене и события'}
            </button>
            {mobilePanelOpen && <div style={{ marginTop: 10 }}><Widgets onScrollToPost={handleScrollToPost} onReload={load} /></div>}
          </div>
        </div>
      )}

      <style>{`
        @media (max-width: 640px) { input, textarea, select { font-size: 16px !important; } }
      `}</style>
    </div>
  );
}
