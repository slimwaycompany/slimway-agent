import { useState, useEffect, useRef, useCallback } from 'react';
import { compressImage } from '../../../lib/compressImage';

interface ShiftStatus {
  my_shift: { id: string; status: string; started_at: string } | null;
  on_shift: { name: string; started_at: string }[];
}

function fmtHHMM(iso: string) {
  const d = new Date(new Date(iso).getTime() + 5 * 3600_000);
  return `${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`;
}
function fmtDuration(startIso: string) {
  const ms = Date.now() - new Date(startIso).getTime();
  const h = Math.floor(ms / 3600_000);
  const m = Math.floor((ms % 3600_000) / 60_000);
  return h > 0 ? `${h} ч ${m} мин` : `${m} мин`;
}

export default function CheckinShiftBar({ onRefresh, embedded }: { onRefresh: () => void; embedded?: boolean }) {
  const [shiftData, setShiftData] = useState<ShiftStatus | null>(null);
  const [trusted, setTrusted] = useState(false);
  const [shiftUsers, setShiftUsers] = useState<{ id: string; display_name: string }[]>([]);
  const [replacing, setReplacing] = useState('');
  const [comment, setComment] = useState('');
  const [commentEnd, setCommentEnd] = useState('');
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const [positions, setPositions] = useState<{id:string; name:string}[]>([]);

  // Camera modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  const [role, setRole] = useState('');
  const [requireRole, setRequireRole] = useState(false);
  const [cameraErr, setCameraErr] = useState('');
  const [cameraOk, setCameraOk] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const loadShift = useCallback(async () => {
    const r = await fetch('/kviz/api/shifts/current', { credentials: 'include' });
    if (r.ok) setShiftData(await r.json());
  }, []);

  useEffect(() => {
    loadShift();
    fetch('/kviz/api/shifts/users', { credentials: 'include' })
      .then(r => r.ok ? r.json() : [])
      .then((d: unknown) => setShiftUsers(Array.isArray(d) ? d as typeof shiftUsers : []))
      .catch(() => {});
    fetch('/kviz/api/checkin/device-status', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(d => setTrusted(d?.trusted ?? false))
      .catch(() => {});
    fetch('/kviz/api/bp/positions', { credentials: 'include' })
      .then(r => r.ok ? r.json() : [])
      .then((d: unknown) => setPositions(Array.isArray(d) ? d as typeof positions : []))
      .catch(() => {});
    const t = setInterval(() => { setTick(n => n + 1); }, 60_000);
    return () => clearInterval(t);
  }, [loadShift]);

  const startCamera = useCallback(async () => {
    setCameraErr('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
      streamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; void videoRef.current.play(); }
    } catch { setCameraErr('Нет доступа к камере'); }
  }, []);

  function stopStream() {
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
  }

  async function capturePhoto() {
    if (!videoRef.current) return;
    const cv = document.createElement('canvas');
    cv.width = videoRef.current.videoWidth || 320;
    cv.height = videoRef.current.videoHeight || 240;
    cv.getContext('2d')?.drawImage(videoRef.current, 0, 0, cv.width, cv.height);
    stopStream();
    const dataUrl = cv.toDataURL('image/jpeg', 0.9);
    const compressed = await compressImage(dataUrl, 'photo');
    // read compressed back as dataURL
    const reader = new FileReader();
    reader.onload = () => setPhoto(reader.result as string);
    reader.readAsDataURL(compressed);
  }

  function openModal() {
    setModalOpen(true); setPhoto(null); setRole(''); setRequireRole(false); setCameraErr(''); setCameraOk(false);
  }
  function closeModal() {
    setModalOpen(false); stopStream(); setPhoto(null); setRole(''); setRequireRole(false); setCameraErr(''); setCameraOk(false);
  }

  useEffect(() => {
    if (modalOpen && !photo) void startCamera();
    return () => { if (!modalOpen) stopStream(); };
  }, [modalOpen, photo, startCamera]);

  async function submitStart(photoOverride?: string | null) {
    const p = photoOverride !== undefined ? photoOverride : photo;
    if (!p) return;
    setBusy(true); setErr(null); setCameraErr('');
    const photoStripped = p.replace(/^data:image\/\w+;base64,/, '');
    const r = await fetch('/kviz/api/shifts/start', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photo: photoStripped, role: role || undefined, replacing: replacing || undefined, comment: comment || undefined }),
    });
    const d = await r.json();
    setBusy(false);
    if (r.status === 400 && d.require_role) { setRequireRole(true); return; }
    if (!r.ok) { setCameraErr(d.error || 'Ошибка'); return; }
    setCameraOk(true);
    setComment(''); setReplacing('');
    setTimeout(() => { closeModal(); loadShift(); onRefresh(); }, 1500);
  }

  async function endShift() {
    setBusy(true); setErr(null);
    const r = await fetch('/kviz/api/shifts/end', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ comment: commentEnd || undefined }),
    });
    const d = await r.json();
    setBusy(false);
    if (!r.ok) { setErr(d.error || 'Ошибка'); return; }
    setConfirmEnd(false); setCommentEnd('');
    await loadShift(); onRefresh();
  }

  const inp: React.CSSProperties = { padding: '7px 10px', border: '1.5px solid var(--border)', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', background: 'var(--surface)', color: 'var(--text)', outline: 'none', width: '100%', boxSizing: 'border-box' };
  const btn = (bg: string): React.CSSProperties => ({ padding: '8px 16px', background: bg, color: '#fff', border: 'none', borderRadius: 8, fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' });

  const onShift = shiftData?.my_shift?.status === 'open';

  return (
    <div style={embedded ? { padding: '12px 16px' } : { background: 'var(--surface)', borderBottom: '1px solid var(--border)', padding: '12px 16px' }}>
      {onShift ? (
        <>
          <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--primary)', marginBottom: 8 }}>
            На смене с {fmtHHMM(shiftData!.my_shift!.started_at)} · {fmtDuration(shiftData!.my_shift!.started_at)}
          </div>
          {!confirmEnd ? (
            <button style={btn('var(--danger)')} onClick={() => setConfirmEnd(true)}>Закончить смену</button>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <input style={inp} placeholder="Комментарий к закрытию" value={commentEnd} onChange={e => setCommentEnd(e.target.value)} />
              <div style={{ display: 'flex', gap: 8 }}>
                <button style={btn('var(--danger)')} disabled={busy} onClick={endShift}>{busy ? '…' : 'Подтвердить'}</button>
                <button style={{ ...btn('none'), color: 'var(--text-2)', border: '1px solid var(--border)' } as React.CSSProperties} onClick={() => { setConfirmEnd(false); setCommentEnd(''); }}>Отмена</button>
              </div>
            </div>
          )}
        </>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>Вы не на смене</div>
          {shiftUsers.length > 0 && (
            <select style={{ ...inp, background: 'var(--surface)' }} value={replacing} onChange={e => setReplacing(e.target.value)}>
              <option value="">Замена (необязательно)</option>
              {shiftUsers.map(u => <option key={u.id} value={u.display_name}>{u.display_name}</option>)}
            </select>
          )}
          <input style={inp} placeholder="Комментарий (необязательно)" value={comment} onChange={e => setComment(e.target.value)} />
          {trusted ? (
            <button style={btn('var(--primary)')} onClick={openModal}>Начать смену</button>
          ) : (
            <button style={{ ...btn('var(--border)'), color: 'var(--text-3)', cursor: 'default' } as React.CSSProperties} disabled title="Смену можно начать только с компьютера студии">
              Начать смену (только с компьютера студии)
            </button>
          )}
        </div>
      )}
      {err && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 4 }}>{err}</div>}
      {shiftData?.on_shift && shiftData.on_shift.length > 0 && (
        <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 8 }}>
          Сейчас на смене: {shiftData.on_shift.map(w => `${w.name} (с ${fmtHHMM(w.started_at)})`).join(', ')}
        </div>
      )}

      {/* Camera modal */}
      {modalOpen && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1500 }}
          onClick={e => { if (e.target === e.currentTarget) closeModal(); }}>
          <div style={{ background: 'var(--surface)', borderRadius: 16, padding: 24, width: 'min(400px,95vw)', maxHeight: '90dvh', overflow: 'auto', boxShadow: '0 8px 40px rgba(0,0,0,.25)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <div style={{ fontSize: 16, fontWeight: 700 }}>📸 Начать смену</div>
              <button onClick={closeModal} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: 'var(--text-2)' }}>✕</button>
            </div>
            {cameraOk ? (
              <div style={{ textAlign: 'center', color: 'var(--success)', fontSize: 15, fontWeight: 700, padding: '20px 0' }}>✓ Смена начата</div>
            ) : !photo ? (
              <>
                {cameraErr && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 8 }}>{cameraErr}</div>}
                <video ref={videoRef} autoPlay playsInline muted style={{ width: '100%', borderRadius: 8, background: '#000', display: 'block' }} />
                <div style={{ display: 'flex', gap: 8, marginTop: 12, justifyContent: 'flex-end' }}>
                  <button style={{ ...btn('none'), color: 'var(--text-2)', border: '1px solid var(--border)' } as React.CSSProperties} onClick={closeModal}>Отмена</button>
                  <button style={btn('var(--primary)')} onClick={capturePhoto}>Сделать фото</button>
                </div>
              </>
            ) : (
              <>
                <img src={photo} alt="" style={{ width: '100%', borderRadius: 8, display: 'block' }} />
                {requireRole && (
                  <div style={{ marginTop: 12 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Укажите должность:</div>
                    <select style={inp} value={role} onChange={e => setRole(e.target.value)}>
                      <option value="">— выберите —</option>
                      {positions.map(p => <option key={p.id} value={p.name}>{p.name}</option>)}
                    </select>
                  </div>
                )}
                {cameraErr && <div style={{ color: 'var(--danger)', fontSize: 13, marginTop: 8 }}>{cameraErr}</div>}
                <div style={{ display: 'flex', gap: 8, marginTop: 12, justifyContent: 'flex-end' }}>
                  <button style={{ ...btn('none'), color: 'var(--text-2)', border: '1px solid var(--border)' } as React.CSSProperties}
                    onClick={() => { setPhoto(null); setCameraErr(''); setRequireRole(false); void startCamera(); }}>Переснять</button>
                  <button style={btn('var(--primary)')} disabled={busy || (requireRole && !role)} onClick={() => void submitStart()}>
                    {busy ? '…' : 'Отправить'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
