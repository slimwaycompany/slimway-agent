import { useState, useRef, useEffect, useContext } from 'react';
import { toast } from '../../../lib/toast';
import { compressImage } from '../../../lib/compressImage';
import { Tip } from '../../../components/Tip';
import { EventForm } from './EventModal';
import { Avatar } from '../../../components/ui/Avatar';
import { PermContext } from '../../../lib/permContext';

type StaffUser = { id: string; display_name: string };
type OrgUnit   = { id: string; name: string };

type AudienceKind = 'all' | 'units' | 'users';

interface AudienceValue {
  kind: AudienceKind;
  unit_ids: string[];
  user_ids: string[];
}

function AudiencePicker({ value, onChange, staff, units }: {
  value: AudienceValue;
  onChange: (v: AudienceValue) => void;
  staff: StaffUser[];
  units: OrgUnit[];
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);

  function label() {
    if (value.kind === 'all') return 'Всем сотрудникам';
    if (value.kind === 'units') {
      if (!value.unit_ids.length) return 'Выберите отделы';
      const names = value.unit_ids.map(id => units.find(u => u.id === id)?.name || id).join(', ');
      return names.length > 30 ? names.slice(0, 30) + '…' : names;
    }
    if (value.kind === 'users') {
      if (!value.user_ids.length) return 'Выберите сотрудников';
      const names = value.user_ids.map(id => staff.find(s => s.id === id)?.display_name || id).join(', ');
      return names.length > 30 ? names.slice(0, 30) + '…' : names;
    }
    return 'Всем сотрудникам';
  }

  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-block' }}>
      <button type="button" onClick={() => setOpen(o => !o)}
        style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>
        {label()} ▾
      </button>
      {open && (
        <div style={{ position: 'absolute', top: '100%', left: 0, zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: 8, width: 280, boxShadow: 'var(--sh-2)', marginTop: 4 }}>
          {/* Kind selector */}
          <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
            {(['all', 'units', 'users'] as AudienceKind[]).map(k => (
              <button key={k} type="button" onClick={() => onChange({ ...value, kind: k })}
                style={{ flex: 1, padding: '5px 4px', borderRadius: 'var(--r-sm)', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, fontWeight: 600,
                  background: value.kind === k ? 'var(--primary)' : 'var(--bg)', color: value.kind === k ? 'var(--on-primary)' : 'var(--text-2)' }}>
                {k === 'all' ? 'Всем' : k === 'units' ? 'Отделы' : 'Сотрудники'}
              </button>
            ))}
          </div>
          {/* Units multi-select */}
          {value.kind === 'units' && (
            <div style={{ maxHeight: 200, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
              {units.map(u => (
                <label key={u.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 6px', cursor: 'pointer', borderRadius: 'var(--r-sm)', background: value.unit_ids.includes(u.id) ? 'var(--primary-soft)' : 'transparent' }}>
                  <input type="checkbox" checked={value.unit_ids.includes(u.id)}
                    onChange={e => onChange({ ...value, unit_ids: e.target.checked ? [...value.unit_ids, u.id] : value.unit_ids.filter(id => id !== u.id) })}
                    style={{ accentColor: 'var(--primary)', width: 14, height: 14 }} />
                  <span style={{ fontSize: 13, color: 'var(--text)' }}>{u.name}</span>
                </label>
              ))}
              {!units.length && <div style={{ fontSize: 12, color: 'var(--text-2)', padding: 4 }}>Нет отделов</div>}
            </div>
          )}
          {/* Users multi-select */}
          {value.kind === 'users' && (
            <div style={{ maxHeight: 200, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
              {staff.map(s => (
                <label key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 6px', cursor: 'pointer', borderRadius: 'var(--r-sm)', background: value.user_ids.includes(s.id) ? 'var(--primary-soft)' : 'transparent' }}>
                  <input type="checkbox" checked={value.user_ids.includes(s.id)}
                    onChange={e => onChange({ ...value, user_ids: e.target.checked ? [...value.user_ids, s.id] : value.user_ids.filter(id => id !== s.id) })}
                    style={{ accentColor: 'var(--primary)', width: 14, height: 14 }} />
                  <span style={{ fontSize: 13, color: 'var(--text)' }}>{s.display_name}</span>
                </label>
              ))}
            </div>
          )}
          {value.kind !== 'all' && (
            <button type="button" onClick={() => setOpen(false)}
              style={{ marginTop: 8, width: '100%', padding: '6px', background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', borderRadius: 'var(--r-sm)', cursor: 'pointer', fontSize: 13, fontWeight: 600, fontFamily: 'inherit' }}>
              Готово
            </button>
          )}
        </div>
      )}
    </div>
  );
}

type ComposerTab = 'post' | 'task' | 'event' | 'poll' | 'thanks' | 'important' | 'achievement';

interface Props {
  onCreated: () => void;
  isMod: boolean;
  canEvent: boolean;
  canBp?: boolean;
}

export function Composer({ onCreated, isMod, canEvent, canBp = false }: Props) {
  const { display_name } = useContext(PermContext);
  const [tab, setTab] = useState<ComposerTab>('post');
  const [expanded, setExpanded] = useState(false);
  const [sending, setSending] = useState(false);

  // Common state
  const [text, setText] = useState('');
  const [files, setFiles] = useState<{ path: string; name: string; type: string; size: number }[]>([]);
  const [links, setLinks] = useState<{ url: string; title: string }[]>([]);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkPreviews, setLinkPreviews] = useState<Record<string, { status: string; title?: string; description?: string; image_url?: string; site_name?: string }>>({});
  const [dismissedPreviews, setDismissedPreviews] = useState<Set<string>>(new Set());
  const [uploading, setUploading] = useState(false);
  const [isImportant, setIsImportant] = useState(false);
  const [audience, setAudience] = useState<AudienceValue>({ kind: 'all', unit_ids: [], user_ids: [] });

  // Staff + units (lazy load)
  const [staff, setStaff] = useState<StaffUser[]>([]);
  const [units, setUnits] = useState<OrgUnit[]>([]);
  const [staffLoaded, setStaffLoaded] = useState(false);

  // Thanks
  const [thanksTo, setThanksTo] = useState('');

  // Achievement
  const [achId, setAchId] = useState('');
  const [achRecipients, setAchRecipients] = useState<string[]>([]);
  const [achievements, setAchievements] = useState<{ id: string; name: string; emoji: string }[]>([]);

  // Poll
  const [pollQ, setPollQ] = useState('');
  const [pollOpts, setPollOpts] = useState(['', '']);
  const [pollMulti, setPollMulti] = useState(false);

  // Event
  const [evTitle, setEvTitle] = useState('');
  const [evPlace, setEvPlace] = useState('');
  const [evDesc, setEvDesc] = useState('');
  const [evStartsAt, setEvStartsAt] = useState('');
  const [evEndsAt, setEvEndsAt] = useState('');

  // "Ещё" dropdown
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const h = (e: MouseEvent) => { if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [moreOpen]);

  const fileRef = useRef<HTMLInputElement>(null);

  function loadStaff() {
    if (staffLoaded) return;
    setStaffLoaded(true);
    fetch('/kviz/api/feed/staff', { credentials: 'include' })
      .then(r => r.json())
      .then((d: { staff: StaffUser[]; units: OrgUnit[] }) => {
        setStaff(d.staff || []);
        setUnits(d.units || []);
      })
      .catch(() => {});
  }

  function handleTabClick(t: ComposerTab) {
    setTab(t);
    setExpanded(true);
    if (t === 'thanks' || t === 'achievement' || t !== 'post') loadStaff();
    if (t === 'achievement' && !achievements.length) {
      fetch('/kviz/api/achievements', { credentials: 'include' })
        .then(r => r.json()).then(d => { if (Array.isArray(d)) setAchievements(d.filter((a: { is_active: boolean }) => a.is_active)); }).catch(() => {});
    }
    setMoreOpen(false);
  }

  const uploadFiles = async (fileList: FileList) => {
    if (!expanded) { setExpanded(true); setTab('post'); }
    setUploading(true);
    for (const f of Array.from(fileList)) {
      const compressed = await compressImage(f, 'photo');
      const fd = new FormData();
      fd.append('file', compressed);
      const r = await fetch('/kviz/api/feed/upload', { method: 'POST', credentials: 'include', body: fd });
      const d = await r.json();
      if (r.ok) setFiles(fs => [...fs, { path: d.path, name: d.name, type: d.type, size: d.size }]);
      else toast.error(`Ошибка загрузки ${f.name}`);
    }
    setUploading(false);
  };

  function addLink(raw: string) {
    const url = /^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`;
    setLinks(ls => [...ls, { url, title: url }]);
    setLinkPreviews(p => ({ ...p, [url]: { status: 'loading' } }));
    fetch(`/kviz/api/link-preview?url=${encodeURIComponent(url)}`, { credentials: 'include' })
      .then(r => r.ok ? r.json() : { status: 'error' })
      .then(d => setLinkPreviews(p => ({ ...p, [url]: d })))
      .catch(() => setLinkPreviews(p => ({ ...p, [url]: { status: 'error' } })));
  }

  function reset() {
    setText(''); setFiles([]); setLinks([]); setLinkUrl(''); setIsImportant(false);
    setLinkPreviews({}); setDismissedPreviews(new Set());
    setThanksTo(''); setPollQ(''); setPollOpts(['', '']); setPollMulti(false);
    setEvTitle(''); setEvPlace(''); setEvDesc(''); setEvStartsAt(''); setEvEndsAt('');
    setAchId(''); setAchRecipients([]);
    setAudience({ kind: 'all', unit_ids: [], user_ids: [] });
    setTab('post'); setExpanded(false);
  }

  async function submit() {
    if (tab === 'task') return;

    if (tab === 'post' || tab === 'important') {
      if (!text.trim() && !files.length) { toast.error('Введите текст или прикрепите файл'); return; }
    }
    if (tab === 'thanks' && !thanksTo) { toast.error('Выберите получателя'); return; }
    if (tab === 'achievement' && (!achId || !achRecipients.length)) { toast.error('Выберите достижение и получателей'); return; }
    if (tab === 'poll' && (!pollQ.trim() || pollOpts.filter(o => o.trim()).length < 2)) {
      toast.error('Введите вопрос и минимум 2 варианта'); return;
    }
    if (tab === 'event') {
      if (!evTitle.trim()) { toast.error('Укажите название события'); return; }
      if (!canEvent) { toast.error('Нет права создавать события'); return; }
    }

    setSending(true);

    // flush any unsaved link from the input field
    const finalLinks = [...links];
    if (linkUrl.trim()) {
      const url = /^https?:\/\//i.test(linkUrl.trim()) ? linkUrl.trim() : `https://${linkUrl.trim()}`;
      finalLinks.push({ url, title: url });
      setLinkUrl('');
    }

    const bodyKind = tab === 'thanks' ? 'thanks' : tab === 'poll' ? 'poll' : tab === 'event' ? 'event' : tab === 'achievement' ? 'achievement' : 'post';
    const body: Record<string, unknown> = {
      kind: bodyKind,
      text: tab === 'event' ? evTitle : text,
      links: finalLinks, files,
      is_important: tab === 'important' || isImportant,
      audience_kind: audience.kind,
      audience_unit_ids: audience.unit_ids,
      audience_user_ids: audience.user_ids,
    };

    if (tab === 'thanks') body.thanks_to = thanksTo;
    if (tab === 'achievement') { body.achievement_id = achId; body.recipients = achRecipients; }
    if (tab === 'poll') body.poll = { question: pollQ, options: pollOpts.filter(o => o.trim()), multi: pollMulti };
    if (tab === 'event') {
      body.event_title = evTitle;
      body.event_place = evPlace;
      body.event_description = evDesc;
      body.starts_at = evStartsAt || null;
      body.ends_at = evEndsAt || null;
    }

    const r = await fetch('/kviz/api/feed/posts', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = await r.json();
    if (!r.ok) { toast.error(d.error || 'Ошибка'); setSending(false); return; }
    reset();
    setSending(false);
    onCreated();
    toast.success('Опубликовано');
  }

  const tabStyle = (active: boolean, disabled = false): React.CSSProperties => ({
    padding: '6px 14px', borderRadius: 'var(--r-full)', border: 'none', cursor: disabled ? 'default' : 'pointer',
    fontFamily: 'inherit', fontSize: 12, fontWeight: 700, letterSpacing: '0.03em', textTransform: 'uppercase' as const,
    background: active ? 'var(--primary)' : 'var(--bg)',
    color: disabled ? 'var(--text-3)' : active ? 'var(--on-primary)' : 'var(--text-2)',
    opacity: disabled ? 0.5 : 1,
  });

  const collapsedBtnStyle: React.CSSProperties = {
    padding: '5px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)',
    background: 'var(--bg)', color: 'var(--text-2)', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit',
  };

  // File input always rendered (used both in collapsed Файл button and expanded 📎 button)
  const fileInput = <input ref={fileRef} type="file" multiple style={{ display: 'none' }} onChange={e => e.target.files && uploadFiles(e.target.files)} />;

  if (!expanded) {
    return (
      <div style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', padding: '12px 14px', marginBottom: 12,
        border: '1px solid var(--border)', boxShadow: 'var(--sh-1)' }}>
        {fileInput}
        {/* Row 1: avatar + placeholder */}
        <div onClick={() => { setExpanded(true); setTab('post'); }}
          style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'text', marginBottom: 10 }}>
          <Avatar name={display_name || ''} size={36} />
          <div style={{ flex: 1, fontSize: 14, color: 'var(--text-2)' }}>Написать сообщение…</div>
        </div>
        {/* Row 2: action buttons */}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button onClick={() => { setExpanded(true); setTab('post'); }} style={collapsedBtnStyle}>Сообщение</button>
          <button onClick={() => fileRef.current?.click()} style={collapsedBtnStyle}>Файл</button>
          {canEvent && (
            <button onClick={() => { setExpanded(true); handleTabClick('event'); }} style={collapsedBtnStyle}>Событие</button>
          )}
          <button onClick={() => { setExpanded(true); handleTabClick('poll'); }} style={collapsedBtnStyle}>Опрос</button>
          <Tip id="feed.composer.task">
            <button disabled style={{ ...collapsedBtnStyle, opacity: 0.5, cursor: 'default' }}>Задача</button>
          </Tip>
          {canBp && (
            <button onClick={() => window.parent?.postMessage({ type: 'sw-tab', tab: 'bp' }, '*')} style={collapsedBtnStyle}>Процесс</button>
          )}
          {/* Ещё ▾ */}
          <div ref={moreRef} style={{ position: 'relative' }}>
            <button style={collapsedBtnStyle} onClick={() => setMoreOpen(o => !o)}>Ещё ▾</button>
            {moreOpen && (
              <div style={{ position: 'absolute', top: '100%', left: 0, zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border)',
                borderRadius: 'var(--r-md)', padding: 4, minWidth: 180, boxShadow: 'var(--sh-2)', marginTop: 4 }}>
                <button type="button" onClick={() => { setExpanded(true); handleTabClick('thanks'); setMoreOpen(false); }}
                  style={{ display: 'block', width: '100%', padding: '8px 12px', background: 'none', border: 'none', textAlign: 'left', cursor: 'pointer', fontSize: 13, color: 'var(--text)', fontFamily: 'inherit', borderRadius: 'var(--r-sm)' }}>
                  🙏 Спасибо коллеге
                </button>
                <Tip id="feed.achievement">
                  <button type="button" onClick={() => { setExpanded(true); handleTabClick('achievement'); setMoreOpen(false); }}
                    style={{ display: 'block', width: '100%', padding: '8px 12px', background: 'none', border: 'none', textAlign: 'left', cursor: 'pointer', fontSize: 13, color: 'var(--text)', fontFamily: 'inherit', borderRadius: 'var(--r-sm)' }}>
                    🏆 Поздравить с достижением
                  </button>
                </Tip>
                {isMod && (
                  <button type="button" onClick={() => { setExpanded(true); handleTabClick('important'); setIsImportant(true); setMoreOpen(false); }}
                    style={{ display: 'block', width: '100%', padding: '8px 12px', background: 'none', border: 'none', textAlign: 'left', cursor: 'pointer', fontSize: 13, color: 'var(--text)', fontFamily: 'inherit', borderRadius: 'var(--r-sm)' }}>
                    ❗ Важное сообщение
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ background: 'var(--surface)', borderRadius: 'var(--r-lg)', padding: '14px 16px', marginBottom: 12,
      border: '1px solid var(--border)', boxShadow: 'var(--sh-1)' }}>
      {fileInput}
      {/* Tabs */}
      <div style={{ display: 'flex', gap: 6, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" style={tabStyle(tab === 'post')} onClick={() => setTab('post')}>Сообщение</button>
        <Tip id="feed.composer.task">
          <button type="button" style={tabStyle(false, true)} title="Скоро: появится вместе с канбаном задач">Задача</button>
        </Tip>
        {canEvent && (
          <button type="button" style={tabStyle(tab === 'event')} onClick={() => handleTabClick('event')}>Событие</button>
        )}
        <button type="button" style={tabStyle(tab === 'poll')} onClick={() => handleTabClick('poll')}>Опрос</button>
        {/* More dropdown */}
        <div ref={moreRef} style={{ position: 'relative' }}>
          <button type="button" style={tabStyle(false)} onClick={() => setMoreOpen(o => !o)}>Ещё ▾</button>
          {moreOpen && (
            <div style={{ position: 'absolute', top: '100%', left: 0, zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border)',
              borderRadius: 'var(--r-md)', padding: 4, minWidth: 180, boxShadow: 'var(--sh-2)', marginTop: 4 }}>
              <button type="button" onClick={() => handleTabClick('thanks')}
                style={{ display: 'block', width: '100%', padding: '8px 12px', background: 'none', border: 'none', textAlign: 'left', cursor: 'pointer', fontSize: 13, color: 'var(--text)', fontFamily: 'inherit', borderRadius: 'var(--r-sm)' }}>
                🙏 Спасибо коллеге
              </button>
              <Tip id="feed.achievement">
                <button type="button" onClick={() => handleTabClick('achievement')}
                  style={{ display: 'block', width: '100%', padding: '8px 12px', background: 'none', border: 'none', textAlign: 'left', cursor: 'pointer', fontSize: 13, color: 'var(--text)', fontFamily: 'inherit', borderRadius: 'var(--r-sm)' }}>
                  🏆 Поздравить с достижением
                </button>
              </Tip>
              {isMod && (
                <button type="button" onClick={() => { handleTabClick('important'); setIsImportant(true); }}
                  style={{ display: 'block', width: '100%', padding: '8px 12px', background: 'none', border: 'none', textAlign: 'left', cursor: 'pointer', fontSize: 13, color: 'var(--text)', fontFamily: 'inherit', borderRadius: 'var(--r-sm)' }}>
                  ❗ Важное сообщение
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Post / Important body */}
      {(tab === 'post' || tab === 'important') && (
        <>
          <textarea value={text} onChange={e => setText(e.target.value)}
            placeholder="Что хотите сообщить коллегам?"
            rows={3}
            style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)',
              background: 'var(--input-bg)', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', resize: 'vertical', boxSizing: 'border-box' }} />
          {tab === 'important' && (
            <div style={{ marginTop: 6, fontSize: 12, color: 'var(--warning)', fontWeight: 600 }}>❗ Пост будет отмечен как важный</div>
          )}
        </>
      )}

      {/* Thanks body */}
      {tab === 'thanks' && (
        <>
          <select value={thanksTo} onChange={e => setThanksTo(e.target.value)}
            style={{ width: '100%', padding: '9px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--input-bg)', color: thanksTo ? 'var(--text)' : 'var(--text-2)', fontSize: 14, fontFamily: 'inherit' }}>
            <option value="">Кому говорим спасибо…</option>
            {staff.map(s => <option key={s.id} value={s.id}>{s.display_name}</option>)}
          </select>
          <textarea value={text} onChange={e => setText(e.target.value)} placeholder="Слова благодарности…"
            rows={2} style={{ width: '100%', marginTop: 8, padding: '10px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', resize: 'vertical', boxSizing: 'border-box' }} />
        </>
      )}

      {/* Achievement body */}
      {tab === 'achievement' && (
        <div>
          <div style={{ marginBottom: 8 }}>
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>Достижение</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {achievements.map(a => (
                <button key={a.id} type="button" onClick={() => setAchId(a.id)}
                  style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '5px 10px', borderRadius: 20, cursor: 'pointer',
                    border: `2px solid ${achId === a.id ? 'var(--primary)' : 'var(--border)'}`,
                    background: achId === a.id ? 'var(--primary-soft)' : 'var(--bg)',
                    fontFamily: 'inherit', fontSize: 13 }}>
                  <span style={{ fontSize: 16 }}>{a.emoji}</span>
                  <span>{a.name}</span>
                </button>
              ))}
              {!achievements.length && <div style={{ fontSize: 13, color: 'var(--text-3)' }}>Загрузка…</div>}
            </div>
          </div>
          <div style={{ marginBottom: 8 }}>
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>Кому (можно нескольким)</div>
            <div style={{ maxHeight: 160, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
              {staff.map(s => (
                <label key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 6px', cursor: 'pointer',
                  borderRadius: 'var(--r-sm)', background: achRecipients.includes(s.id) ? 'var(--primary-soft)' : 'transparent' }}>
                  <input type="checkbox" checked={achRecipients.includes(s.id)}
                    onChange={e => setAchRecipients(r => e.target.checked ? [...r, s.id] : r.filter(id => id !== s.id))}
                    style={{ accentColor: 'var(--primary)', width: 14, height: 14 }} />
                  <span style={{ fontSize: 13, color: 'var(--text)' }}>{s.display_name}</span>
                </label>
              ))}
            </div>
          </div>
          <textarea value={text} onChange={e => setText(e.target.value)} placeholder="Текст поздравления…"
            rows={2} style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)',
              background: 'var(--input-bg)', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', resize: 'vertical', boxSizing: 'border-box' }} />
        </div>
      )}

      {/* Poll body */}
      {tab === 'poll' && (
        <div>
          <input value={pollQ} onChange={e => setPollQ(e.target.value)} placeholder="Вопрос опроса"
            style={{ width: '100%', padding: '9px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', boxSizing: 'border-box', marginBottom: 8 }} />
          {pollOpts.map((o, i) => (
            <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
              <input value={o} onChange={e => { const a = [...pollOpts]; a[i] = e.target.value; setPollOpts(a); }}
                placeholder={`Вариант ${i + 1}`}
                style={{ flex: 1, padding: '7px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }} />
              {pollOpts.length > 2 && (
                <button type="button" onClick={() => setPollOpts(ps => ps.filter((_, j) => j !== i))}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 18 }}>×</button>
              )}
            </div>
          ))}
          {pollOpts.length < 10 && (
            <button type="button" onClick={() => setPollOpts(ps => [...ps, ''])}
              style={{ marginBottom: 8, background: 'none', border: '1px dashed var(--border)', borderRadius: 'var(--r-sm)', padding: '5px 12px', cursor: 'pointer', color: 'var(--text-2)', fontSize: 13, fontFamily: 'inherit' }}>
              + Добавить вариант
            </button>
          )}
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text)', cursor: 'pointer' }}>
            <input type="checkbox" checked={pollMulti} onChange={e => setPollMulti(e.target.checked)} style={{ accentColor: 'var(--primary)', width: 15, height: 15 }} />
            Несколько вариантов
          </label>
        </div>
      )}

      {/* Event body — shared form, handles its own submit */}
      {tab === 'event' && (
        <EventForm onCreated={() => { reset(); onCreated(); }} onClose={reset} />
      )}

      {/* File attachments (for post/important/thanks) */}
      {(tab === 'post' || tab === 'important' || tab === 'thanks') && (
        <div style={{ marginTop: 10 }}>
          {files.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              {files.map((f, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '3px 8px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', fontSize: 12, color: 'var(--text)' }}>
                  {f.name}
                  <button type="button" onClick={() => setFiles(fs => fs.filter((_, j) => j !== i))}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 14, padding: 0 }}>×</button>
                </div>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <input value={linkUrl} onChange={e => setLinkUrl(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (linkUrl.trim()) { addLink(linkUrl.trim()); setLinkUrl(''); } } }}
              onBlur={() => { if (linkUrl.trim()) { addLink(linkUrl.trim()); setLinkUrl(''); } }}
              placeholder="Ссылка (Enter для добавления)"
              style={{ flex: 1, minWidth: 160, padding: '6px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text)', fontSize: 13, fontFamily: 'inherit' }} />
            <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading}
              style={{ padding: '6px 12px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', cursor: 'pointer', fontSize: 13, color: 'var(--text)', fontFamily: 'inherit' }}>
              {uploading ? '…' : '📎'}
            </button>
          </div>
          {links.map((l, i) => {
            const p = linkPreviews[l.url];
            const dismissed = dismissedPreviews.has(l.url);
            return (
              <div key={i} style={{ marginTop: 6 }}>
                {(!dismissed && p && p.status === 'ok' && p.title) ? (
                  <a href={l.url} target="_blank" rel="noopener noreferrer"
                    style={{ display: 'flex', gap: 10, padding: '8px 10px', background: 'var(--bg)', borderRadius: 'var(--r-sm)', border: '1px solid var(--border)', textDecoration: 'none', color: 'var(--text)', position: 'relative' }}>
                    {p.image_url && <img src={p.image_url} alt="" referrerPolicy="no-referrer" style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 4, flexShrink: 0 }} onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      {p.site_name && <div style={{ fontSize: 10, color: 'var(--text-2)' }}>{p.site_name}</div>}
                      <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>{p.title}</div>
                    </div>
                    <button type="button" onClick={e => { e.preventDefault(); e.stopPropagation(); setDismissedPreviews(s => new Set([...s, l.url])); }}
                      style={{ position: 'absolute', top: 4, right: 4, background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 14, width: 20, height: 20, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>×</button>
                  </a>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--primary)' }}>
                    🔗 {l.url}
                    <button type="button" onClick={() => setLinks(ls => ls.filter((_, j) => j !== i))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 14 }}>×</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Footer: audience + actions (hidden when EventForm handles its own submit) */}
      {tab !== 'event' && <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
        <div style={{ flex: 1 }}>
          <Tip id="feed.composer.audience">
            <AudiencePicker value={audience} onChange={setAudience} staff={staff} units={units} />
          </Tip>
        </div>
        <button type="button" onClick={reset}
          style={{ padding: '7px 14px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', cursor: 'pointer', fontSize: 13, color: 'var(--text)', fontFamily: 'inherit' }}>
          Отмена
        </button>
        <button type="button" onClick={submit} disabled={sending || tab === 'task'}
          style={{ padding: '7px 18px', background: 'var(--primary)', color: 'var(--on-primary)', border: 'none', borderRadius: 'var(--r-sm)', cursor: 'pointer', fontSize: 14, fontWeight: 700, fontFamily: 'inherit', opacity: sending || tab === 'task' ? 0.6 : 1 }}>
          {sending ? '…' : 'Опубликовать'}
        </button>
      </div>}

      <style>{`
        @media (max-width: 640px) {
          input[type="text"], input[type="datetime-local"], textarea, select { font-size: 16px !important; }
        }
      `}</style>
    </div>
  );
}
