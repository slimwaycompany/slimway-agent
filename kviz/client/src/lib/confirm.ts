export interface ConfirmOpts { okText?: string; danger?: boolean }
export interface ConfirmMsgObj { title?: string; message?: string; okText?: string; confirmText?: string; danger?: boolean }

type ConfirmHandler = (msg: string, opts?: ConfirmOpts) => Promise<boolean>;

let _handler: ConfirmHandler | null = null;

export function _registerConfirmHandler(h: ConfirmHandler) { _handler = h; }

export function showConfirm(msg: string | ConfirmMsgObj, opts?: ConfirmOpts): Promise<boolean> {
  if (typeof msg !== 'string') {
    const text = [msg.title, msg.message].filter(Boolean).join('\n') || '';
    return showConfirm(text, { okText: msg.confirmText ?? msg.okText, danger: msg.danger });
  }
  if (_handler) return _handler(msg, opts);
  return Promise.resolve(window.confirm(msg));
}
