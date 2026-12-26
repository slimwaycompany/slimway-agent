import { useState, useEffect } from 'react';
import { nameToColor, nameInitials, getSignedUrl } from './helpers';

export function ChatAvatar({ name, size = 36, className, online = false }: {
  name: string; size?: number; className?: string; online?: boolean;
}) {
  if (className) {
    return (
      <span className={online ? `${className} tc-on` : className}
        style={{ width: size, height: size, background: nameToColor(name), fontSize: size * 0.36 }}>
        {nameInitials(name)}
      </span>
    );
  }
  return (
    <div style={{ width: size, height: size, borderRadius: '50%', background: nameToColor(name),
      flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontSize: size * 0.38, fontWeight: 700, color: '#fff', userSelect: 'none' }}>
      {nameInitials(name)}
    </div>
  );
}

export function SignedMedia({ chatId, filePath, mime, fileName, onImageClick }: {
  chatId: string; filePath: string; mime: string | null;
  fileName: string | null; onImageClick?: (url: string) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState(false);
  const isImg = mime?.startsWith('image/') ?? false;
  const isAudio = mime?.startsWith('audio/') ?? false;

  useEffect(() => {
    getSignedUrl(chatId, filePath).then(u => { if (u) setUrl(u); else setErr(true); });
  }, [chatId, filePath]);

  if (err) return <span style={{ color: 'var(--ink2)', fontSize: 13 }}>Файл недоступен</span>;
  if (!url) return <span style={{ color: 'var(--ink2)', fontSize: 12 }}>Загрузка…</span>;
  if (isAudio) return <audio controls src={url} style={{ display: 'block', maxWidth: 260, marginTop: 4 }} />;
  if (isImg) return (
    <img src={url} alt={fileName ?? 'фото'}
      style={{ maxWidth: '100%', maxHeight: 300, borderRadius: 8, cursor: 'zoom-in', display: 'block', marginTop: 4 }}
      onClick={() => onImageClick?.(url)} />
  );
  const ext = (fileName?.split('.').pop() ?? 'FILE').toUpperCase().slice(0, 4);
  return (
    <a href={url} download={fileName ?? ''} target="_blank" rel="noreferrer" className="tc-file" style={{ textDecoration: 'none', color: 'inherit', marginTop: 4 }}>
      <i>{ext}</i>
      <div>
        <b style={{ display: 'block', fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{fileName ?? 'Файл'}</b>
        <small>Скачать</small>
      </div>
    </a>
  );
}
