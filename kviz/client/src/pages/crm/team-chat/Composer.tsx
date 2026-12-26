import { useState, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { showConfirm } from '../../../lib/confirm';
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

interface MemberHint { user_id: string; display_name: string; }

interface Props {
  inputText: string;
  replyTo: Message | null;
  editMsg: Message | null;
  pendingVoiceUrl: string | null;
  sending: boolean;
  textareaRef: React.RefObject<HTMLTextAreaElement>;
  fileInputRef: React.RefObject<HTMLInputElement>;
  isPhone: boolean;
  members?: MemberHint[];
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

const EMOJI_GRID = ['😀','😂','🥰','😎','🤔','😢','😡','🥳','🤯','😴','👍','👎','❤️','🔥','🎉','👏','🙏','✅','❌','💯','🚀','⭐','💪','🫡','🤝','👀','💬','😁','🫶','🙌'];

const IcClose = () => <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>;
const IcClip = () => <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66L9.41 17.41a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>;
const IcMic = () => <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="M12 2a3 3 0 0 1 3 3v7a3 3 0 0 1-6 0V5a3 3 0 0 1 3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>;
const IcSend = () => <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>;
const IcCheck = () => <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>;
const IcPoll = () => <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>;

export function Composer({
  inputText, replyTo, editMsg, pendingVoiceUrl, sending,
  textareaRef, fileInputRef, isPhone, members, onChange, onSend, onSendSilent, onSchedule, onFiles,
  onPaste, onDrop, onCancelReply, onCancelEdit, onVoiceDone, onCancelVoice, onCreatePoll,
}: Props) {
  const voiceRecorder = useVoiceRecorder(onVoiceDone);
  const [showClipMenu, setShowClipMenu] = useState(false);
  const [showEmoji, setShowEmoji] = useState(false);
  const [mentionQ, setMentionQ] = useState<string | null>(null);
  const clipBtnRef = useRef<HTMLButtonElement>(null);
  const emojiRef = useRef<HTMLButtonElement>(null);

  const hasContent = inputText.trim() || !!pendingVoiceUrl;
  const isEdit = !!editMsg;

  return (
    <div className="tc-comp" onDrop={onDrop} onDragOver={e => e.preventDefault()}>
      <input ref={fileInputRef} type="file" multiple style={{ display: 'none' }}
        accept="image/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.zip,.rar"
        onChange={e => { onFiles(e.target.files); e.target.value = ''; }} />

      {(replyTo && !editMsg) && (
        <div className="tc-rep">
          <div className="tc-q">
            <b>{replyTo.sender_name}</b>
            <span>{replyTo.body ?? '(файл)'}</span>
          </div>
          <button className="tc-ic" aria-label="Отмена" onClick={onCancelReply}><IcClose /></button>
        </div>
      )}
      {editMsg && (
        <div className="tc-rep">
          <div className="tc-q">
            <b>Редактирование</b>
            <span>{editMsg.body ?? ''}</span>
          </div>
          <button className="tc-ic" aria-label="Отмена" onClick={onCancelEdit}><IcClose /></button>
        </div>
      )}
      {pendingVoiceUrl && (
        <div className="tc-rep">
          <audio controls src={pendingVoiceUrl} style={{ flex: 1, maxHeight: 32 }} />
          <button className="tc-ic" aria-label="Удалить" onClick={onCancelVoice}><IcClose /></button>
        </div>
      )}

      {mentionQ !== null && members && members.length > 0 && (() => {
        const hits = members.filter(m => m.display_name.toLowerCase().includes(mentionQ));
        return hits.length > 0 ? (
          <div className="tc tc-menu" style={{ marginBottom: 4, maxHeight: 160, overflowY: 'auto' }}>
            {hits.map(m => (
              <button key={m.user_id} className="tc-i" onClick={() => {
                const atIdx = inputText.lastIndexOf('@');
                onChange(inputText.slice(0, atIdx) + '@' + m.display_name + ' ');
                setMentionQ(null);
                textareaRef.current?.focus();
              }}>{m.display_name}</button>
            ))}
          </div>
        ) : null;
      })()}

      <div className="tc-in">
        <button ref={clipBtnRef} className="tc-ic" aria-label="Прикрепить"
          onClick={() => setShowClipMenu(v => !v)}>
          <IcClip />
        </button>

        {voiceRecorder.recording ? (
          <button className="tc-ic" style={{ color: 'var(--bad, #ef4444)' }}
            onClick={voiceRecorder.stop} aria-label={`Стоп ${voiceRecorder.seconds}с`}>
            <svg viewBox="0 0 24 24" width={20} height={20} fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>
          </button>
        ) : null}

        <textarea ref={textareaRef} value={inputText} onChange={e => {
          const val = e.target.value;
          onChange(val);
          // detect @mention trigger: last word starts with @
          const atIdx = val.lastIndexOf('@');
          if (atIdx >= 0 && !val.slice(atIdx).includes(' ')) {
            setMentionQ(val.slice(atIdx + 1).toLowerCase());
          } else {
            setMentionQ(null);
          }
        }} onPaste={onPaste}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSend(); } if (e.key === 'Escape') setMentionQ(null); }}
          placeholder={voiceRecorder.recording ? `${voiceRecorder.seconds} сек…` : 'Сообщение'}
          rows={1} style={{ fontSize: isPhone ? '16px' : undefined }}
          onInput={e => {
            const t = e.currentTarget; t.style.height = 'auto';
            t.style.height = Math.min(t.scrollHeight, 168) + 'px';
          }} />

        <button ref={emojiRef} className={`tc-ic${showEmoji ? ' tc-on' : ''}`} aria-label="Эмодзи"
          onClick={() => setShowEmoji(v => !v)}>
          <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>
        </button>

        {hasContent || isEdit ? (
          <button className={`tc-ic tc-p`} id="send" aria-label={isEdit ? 'Сохранить' : 'Отправить'}
            disabled={sending || !hasContent && !isEdit}
            onClick={onSend}>
            {isEdit ? <IcCheck /> : <IcSend />}
          </button>
        ) : (
          <button className="tc-ic" aria-label="Голосовое сообщение"
            disabled={!!pendingVoiceUrl}
            onClick={voiceRecorder.recording ? voiceRecorder.stop : voiceRecorder.start}>
            <IcMic />
          </button>
        )}
      </div>

      {showClipMenu && createPortal(
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 9998 }} onClick={() => setShowClipMenu(false)} />
          <ClipMenu
            anchorRef={clipBtnRef}
            onFile={() => { setShowClipMenu(false); fileInputRef.current?.click(); }}
            onPoll={onCreatePoll && !editMsg ? () => { setShowClipMenu(false); onCreatePoll!(); } : null}
            onSchedule={onSchedule && !editMsg && hasContent ? () => { setShowClipMenu(false); onSchedule!(); } : null}
            onSilent={onSendSilent && !editMsg && hasContent ? () => { setShowClipMenu(false); onSendSilent!(); } : null}
          />
        </>,
        document.body,
      )}
      {showEmoji && createPortal(
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 9998 }} onClick={() => setShowEmoji(false)} />
          <EmojiPicker anchorRef={emojiRef} onPick={e => {
            onChange(inputText + e);
            textareaRef.current?.focus();
          }} />
        </>,
        document.body,
      )}
    </div>
  );
}

function EmojiPicker({ anchorRef, onPick }: { anchorRef: React.RefObject<HTMLButtonElement>; onPick(e: string): void }) {
  const rect = anchorRef.current?.getBoundingClientRect();
  const bottom = rect ? window.innerHeight - rect.top + 4 : 60;
  const left = rect ? Math.max(4, rect.left - 100) : 4;
  return (
    <div className="tc tc-menu" style={{ position: 'fixed', bottom, left, zIndex: 9999,
      display: 'grid', gridTemplateColumns: 'repeat(6,1fr)', padding: 6, gap: 2 }}>
      {EMOJI_GRID.map(e => (
        <button key={e} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', padding: 4,
          borderRadius: 6, lineHeight: 1 }}
          onClick={() => onPick(e)}>{e}</button>
      ))}
    </div>
  );
}

function ClipMenu({ anchorRef, onFile, onPoll, onSchedule, onSilent }: {
  anchorRef: React.RefObject<HTMLButtonElement>;
  onFile(): void; onPoll: (() => void) | null;
  onSchedule: (() => void) | null; onSilent: (() => void) | null;
}) {
  const rect = anchorRef.current?.getBoundingClientRect();
  const top = rect ? rect.top - 8 : 100;
  const left = rect ? rect.left : 20;
  return (
    <div className="tc tc-menu" role="menu"
      style={{ position: 'fixed', top, left, transform: 'translateY(-100%)', zIndex: 9999 }}>
      <button className="tc-i" onClick={onFile}>
        <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66L9.41 17.41a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
        Файл или фото
      </button>
      {onPoll && (
        <button className="tc-i" onClick={onPoll}>
          <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
          Создать опрос
        </button>
      )}
      {onSilent && (
        <button className="tc-i" onClick={onSilent}>
          <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>
          Без звука
        </button>
      )}
      {onSchedule && (
        <button className="tc-i" onClick={onSchedule}>
          <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
          Отложить…
        </button>
      )}
    </div>
  );
}
