import { useState, useEffect, useCallback } from 'react';

export interface FileEntry {
  name: string;
  url: string;
  download_url?: string;
  type?: string;
  kind?: string;
  size?: number;
}

const KIND_LABELS: Record<string, string> = {
  z_report: 'Z-отчёт', terminal: 'Терминал', checkin_in: 'Фото отметки',
};

function isImage(f: FileEntry): boolean {
  if (f.type) return f.type.startsWith('image/');
  const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
  return ['jpg','jpeg','png','webp','gif','heic'].includes(ext);
}

function isPdf(f: FileEntry): boolean {
  if (f.type === 'application/pdf') return true;
  return f.name.toLowerCase().endsWith('.pdf');
}

export default function FileThumbs({ files, canDelete, onDelete }: {
  files: FileEntry[];
  canDelete?: boolean;
  onDelete?: (idx: number) => void;
}) {
  const [lightbox, setLightbox] = useState<number | null>(null);

  const close = useCallback(() => setLightbox(null), []);

  useEffect(() => {
    if (lightbox === null) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowRight') setLightbox(i => i !== null ? Math.min(i + 1, files.length - 1) : null);
      if (e.key === 'ArrowLeft')  setLightbox(i => i !== null ? Math.max(i - 1, 0) : null);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [lightbox, files.length, close]);

  if (!files.length) return null;

  const thumb: React.CSSProperties = {
    position: 'relative', cursor: 'pointer', borderRadius: 8,
    boxShadow: 'var(--shadow, 0 2px 8px rgba(0,0,0,.12))',
    overflow: 'hidden', background: 'var(--bg)',
    border: '1px solid var(--border)',
    display: 'flex', flexDirection: 'column', alignItems: 'center',
  };

  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 10 }}
        className="file-thumbs-grid">
        {files.map((f, i) => (
          <div key={i} style={thumb} onClick={() => setLightbox(i)} title={f.name}>
            {isImage(f) ? (
              <img src={f.url} alt={f.name}
                style={{ width: '100%', maxHeight: 180, objectFit: 'contain', display: 'block' }} />
            ) : (
              <div style={{ width: '100%', height: 120, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 32, background: 'var(--bg)' }}>
                {isPdf(f) ? '📄' : '📎'}
              </div>
            )}
            <div style={{ padding: '4px 6px', fontSize: 11, color: 'var(--text-2)', textAlign: 'center', wordBreak: 'break-word', maxWidth: '100%' }}>
              {f.name}
            </div>
            {f.kind && KIND_LABELS[f.kind] && (
              <div style={{ position: 'absolute', top: 4, left: 4, background: 'rgba(2,189,182,.85)', color: '#fff', fontSize: 10, fontWeight: 700, borderRadius: 4, padding: '2px 5px' }}>
                {KIND_LABELS[f.kind]}
              </div>
            )}
          </div>
        ))}
      </div>

      {lightbox !== null && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.85)', zIndex: 2000, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}
          onClick={e => { if (e.target === e.currentTarget) close(); }}>
          <div style={{ position: 'absolute', top: 12, right: 12, display: 'flex', gap: 8 }}>
            {files[lightbox]?.download_url && (
              <a href={files[lightbox].download_url} download={files[lightbox].name}
                style={{ background: 'rgba(255,255,255,.15)', color: '#fff', border: 'none', borderRadius: 8, padding: '6px 14px', fontSize: 13, fontWeight: 600, cursor: 'pointer', textDecoration: 'none', fontFamily: 'inherit' }}
                onClick={e => e.stopPropagation()}>
                Скачать
              </a>
            )}
            {canDelete && onDelete && (
              <button onClick={e => { e.stopPropagation(); onDelete(lightbox); close(); }}
                style={{ background: 'rgba(239,68,68,.8)', color: '#fff', border: 'none', borderRadius: 8, padding: '6px 14px', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
                Удалить
              </button>
            )}
            <button onClick={close}
              style={{ background: 'rgba(255,255,255,.15)', color: '#fff', border: 'none', borderRadius: 8, padding: '6px 14px', fontSize: 20, cursor: 'pointer', lineHeight: 1 }}>
              ×
            </button>
          </div>

          {/* Nav arrows */}
          {lightbox > 0 && (
            <button onClick={e => { e.stopPropagation(); setLightbox(lightbox - 1); }}
              style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', background: 'rgba(255,255,255,.15)', color: '#fff', border: 'none', borderRadius: 8, padding: '10px 14px', fontSize: 20, cursor: 'pointer' }}>
              ‹
            </button>
          )}
          {lightbox < files.length - 1 && (
            <button onClick={e => { e.stopPropagation(); setLightbox(lightbox + 1); }}
              style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', background: 'rgba(255,255,255,.15)', color: '#fff', border: 'none', borderRadius: 8, padding: '10px 14px', fontSize: 20, cursor: 'pointer' }}>
              ›
            </button>
          )}

          <div style={{ maxWidth: '90vw', maxHeight: '80vh', textAlign: 'center' }} onClick={e => e.stopPropagation()}>
            {isImage(files[lightbox]) ? (
              <img src={files[lightbox].url} alt={files[lightbox].name}
                style={{ maxWidth: '90vw', maxHeight: '75vh', objectFit: 'contain', borderRadius: 8 }} />
            ) : isPdf(files[lightbox]) ? (
              <iframe src={files[lightbox].url} style={{ width: '80vw', height: '75vh', border: 'none', borderRadius: 8 }} title={files[lightbox].name} />
            ) : (
              <div style={{ color: '#fff', fontSize: 48 }}>📎</div>
            )}
            <div style={{ color: 'rgba(255,255,255,.75)', fontSize: 12, marginTop: 8 }}>{files[lightbox].name}</div>
          </div>
        </div>
      )}

      <style>{`
        @media (max-width: 640px) {
          .file-thumbs-grid { grid-template-columns: 1fr !important; }
        }
      `}</style>
    </>
  );
}
