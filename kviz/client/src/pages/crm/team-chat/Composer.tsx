import { useState, useRef, useCallback } from 'react';
import { showConfirm } from '../../../lib/confirm';
import { Tip } from '../../../components/Tip';
import type { Message } from './helpers';

function useVoiceRecorder(onDone: (blob: Blob) => void) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const mrRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval>>();

  const stopRec = useCallback(() => {
    clearInterval(timerRef.current);
    if (mrRef.current && mrRef.current.state !== 'inactive') mrRef.current.stop();
    setRecording(false);
  }, []);

  const start = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const supported = MediaRecorder.isTypeSupported('audio/webm;codecs=opus');
      const mr = new MediaRecorder(stream, supported ? { mimeType: 'audio/webm;codecs=opus' } : {});
      chunksRef.current = [];
      mr.ondataavailable = e => { if (e.data.size > 0) chunksRef.current.push(e.data); };
      mr.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        onDone(new Blob(chunksRef.current, { type: mr.mimeType || 'audio/webm' }));
      };
      mr.start(200); mrRef.current = mr; startRef.current = Date.now();
      setRecording(true); setSeconds(0);
      timerRef.current = setInterval(() => {
        const s = Math.round((Date.now() - startRef.current) / 1000);
        setSeconds(s); if (s >= 180) stopRec();
      }, 1000);
    } catch { void showConfirm('Нет доступа к микрофону', { okText: 'ОК' }); }
  }, [onDone, stopRec]);

  const cancel = useCallback(() => {
    clearInterval(timerRef.current);
    if (mrRef.current && mrRef.current.state !== 'inactive') {
      mrRef.current.ondataavailable = null; mrRef.current.onstop = null; mrRef.current.stop();
    }
    setRecording(false);
  }, []);

  return { recording, seconds, start, stop: stopRec, cancel };
}

interface Props {
  inputText: string;
  replyTo: Message | null;
  editMsg: Message | null;
  pendingVoiceUrl: string | null;
  sending: boolean;
  textareaRef: React.RefObject<HTMLTextAreaElement>;
  fileInputRef: React.RefObject<HTMLInputElement>;
  isPhone: boolean;
  onChange(val: string): void;
  onSend(): void;
  onSendSilent?(): void;
  onSchedule?(): void;
  onFiles(files: FileList | null): void;
  onPaste(e: React.ClipboardEvent): void;
  onDrop(e: React.DragEvent): void;
  onCancelReply(): void;
  onCancelEdit(): void;
  onVoiceDone(blob: Blob): void;
  onCancelVoice(): void;
  onCreatePoll?(): void;
}

export function Composer({
  inputText, replyTo, editMsg, pendingVoiceUrl, sending,
  textareaRef, fileInputRef, isPhone, onChange, onSend, onSendSilent, onSchedule, onFiles,
  onPaste, onDrop, onCancelReply, onCancelEdit, onVoiceDone, onCancelVoice, onCreatePoll,
}: Props) {
  const voiceRecorder = useVoiceRecorder(onVoiceDone);
  const [showSendMenu, setShowSendMenu] = useState(false);

  return (
    <div style={{ flexShrink: 0, borderTop: '1px solid var(--border)' }} onDrop={onDrop} onDragOver={e => e.preventDefault()}>
      {replyTo && !editMsg && (
        <div style={{ background: 'color-mix(in srgb, var(--accent) 10%, transparent)',
          borderLeft: '3px solid var(--accent)', padding: '6px 12px 6px 10px',
          display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ flex: 1, fontSize: 13, color: 'var(--text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            ↩ {replyTo.sender_name}: {replyTo.body ?? '(файл)'}
          </div>
          <button onClick={onCancelReply} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 16 }}>✕</button>
        </div>
      )}
      {editMsg && (
        <div style={{ background: 'color-mix(in srgb, var(--accent) 10%, transparent)',
          borderLeft: '3px solid var(--accent)', padding: '6px 12px 6px 10px',
          display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ flex: 1, fontSize: 13, color: 'var(--text-2)' }}>Редактирование</span>
          <button onClick={onCancelEdit} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 16 }}>✕</button>
        </div>
      )}
      {pendingVoiceUrl && (
        <div style={{ padding: '6px 12px', display: 'flex', alignItems: 'center', gap: 8 }}>
          <audio controls src={pendingVoiceUrl} style={{ flex: 1, maxHeight: 36 }} />
          <button onClick={onCancelVoice} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 16 }}>✕</button>
        </div>
      )}
      <div style={{ padding: '8px 10px', display: 'flex', alignItems: 'flex-end', gap: 6 }}>
        <input ref={fileInputRef} type="file" multiple style={{ display: 'none' }}
          accept="image/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.zip,.rar"
          onChange={e => { onFiles(e.target.files); e.target.value = ''; }} />
        <button onClick={() => fileInputRef.current?.click()} title="Прикрепить файл"
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', padding: '6px 4px', flexShrink: 0, display: 'flex', alignItems: 'center' }}>
          <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66L9.41 17.41a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg>
        </button>
        {onCreatePoll && !editMsg && (
          <button onClick={onCreatePoll} title="Создать опрос"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', padding: '6px 4px', flexShrink: 0, display: 'flex', alignItems: 'center' }}>
            <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
          </button>
        )}
        <Tip id="team-chat.voice">
          {voiceRecorder.recording ? (
            <button onClick={voiceRecorder.stop}
              style={{ background: 'var(--error, #ef4444)', border: 'none', borderRadius: 8,
                padding: '6px 10px', cursor: 'pointer', color: '#fff', fontSize: 13, flexShrink: 0 }}>
              ⏹ {voiceRecorder.seconds}с
            </button>
          ) : (
            <button onClick={voiceRecorder.start} disabled={!!pendingVoiceUrl} title="Голосовое сообщение"
              style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center',
                color: 'var(--text-2)', padding: '6px 4px', flexShrink: 0, opacity: pendingVoiceUrl ? .4 : 1 }}>
              <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="M12 2a3 3 0 0 1 3 3v7a3 3 0 0 1-6 0V5a3 3 0 0 1 3-3Z" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><line x1="12" y1="19" x2="12" y2="22" /></svg>
            </button>
          )}
        </Tip>
        <textarea ref={textareaRef} value={inputText} onChange={e => onChange(e.target.value)} onPaste={onPaste}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSend(); } }}
          placeholder="Сообщение…" rows={1}
          style={{ flex: 1, resize: 'none', padding: '9px 14px', borderRadius: 20,
            border: '1.5px solid var(--border)', background: 'var(--surface)',
            color: 'var(--text)', fontSize: isPhone ? '16px' : '14px', outline: 'none',
            fontFamily: 'inherit', lineHeight: 1.5, maxHeight: 168, overflowY: 'auto' }}
          onInput={e => {
            const t = e.currentTarget; t.style.height = 'auto';
            t.style.height = Math.min(t.scrollHeight, 168) + 'px';
          }} />
        <div style={{ position: 'relative', flexShrink: 0, display: 'flex' }}>
          <button onClick={onSend} disabled={sending || (!inputText.trim() && !pendingVoiceUrl)}
            title={editMsg ? 'Сохранить' : 'Отправить'}
            style={{ background: 'var(--accent)', color: '#fff', border: 'none',
              borderRadius: (onSchedule && !editMsg) ? '50% 0 0 50%' : '50%',
              width: 38, height: 38, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
              opacity: (sending || (!inputText.trim() && !pendingVoiceUrl)) ? .4 : 1, transition: 'opacity .15s' }}>
            {editMsg
              ? <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
              : <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
            }
          </button>
          {!editMsg && onSchedule && (
            <button onClick={() => setShowSendMenu(v => !v)} disabled={!inputText.trim() && !pendingVoiceUrl}
              style={{ background: 'var(--accent)', color: '#fff', border: 'none', borderLeft: '1px solid rgba(255,255,255,.3)',
                borderRadius: '0 50% 50% 0', width: 20, height: 38, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                opacity: (!inputText.trim() && !pendingVoiceUrl) ? .4 : 1, fontSize: 10 }}>
              ▾
            </button>
          )}
          {showSendMenu && (
            <div style={{ position: 'absolute', bottom: '100%', right: 0, marginBottom: 6,
              background: 'var(--surface)', borderRadius: 10, boxShadow: '0 4px 20px rgba(0,0,0,.18)',
              border: '1px solid var(--border)', minWidth: 180, zIndex: 10 }}
              onMouseLeave={() => setShowSendMenu(false)}>
              {onSendSilent && (
                <button onClick={() => { setShowSendMenu(false); onSendSilent(); }}
                  style={{ width: '100%', padding: '10px 14px', background: 'none', border: 'none', textAlign: 'left',
                    cursor: 'pointer', fontSize: 14, color: 'var(--text)', display: 'flex', alignItems: 'center', gap: 8 }}>
                  🔇 Без звука
                </button>
              )}
              <button onClick={() => { setShowSendMenu(false); onSchedule!(); }}
                style={{ width: '100%', padding: '10px 14px', background: 'none', border: 'none', textAlign: 'left',
                  cursor: 'pointer', fontSize: 14, color: 'var(--text)', display: 'flex', alignItems: 'center', gap: 8 }}>
                ⏰ Отложить…
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
