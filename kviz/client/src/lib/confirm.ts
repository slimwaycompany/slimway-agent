export interface ConfirmOpts { okText?: string; danger?: boolean }

type ConfirmHandler = (msg: string, opts?: ConfirmOpts) => Promise<boolean>;

let _handler: ConfirmHandler | null = null;

export function _registerConfirmHandler(h: ConfirmHandler) { _handler = h; }

export function showConfirm(msg: string, opts?: ConfirmOpts): Promise<boolean> {
  if (_handler) return _handler(msg, opts);
  return Promise.resolve(window.confirm(msg));
}
