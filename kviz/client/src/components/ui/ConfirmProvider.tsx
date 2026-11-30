import { useState, useEffect } from 'react';
import { _registerConfirmHandler, type ConfirmOpts } from '../../lib/confirm';
import { ConfirmDialog } from './ConfirmDialog';

interface State { msg: string; opts?: ConfirmOpts; resolve: (v: boolean) => void; }

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<State | null>(null);

  useEffect(() => {
    _registerConfirmHandler((msg: string, opts?: ConfirmOpts) =>
      new Promise<boolean>(res => setState({ msg, opts, resolve: res })));
  }, []);

  return (
    <>
      {children}
      {state && (
        <ConfirmDialog
          message={state.msg}
          confirmLabel={state.opts?.okText}
          danger={state.opts?.danger}
          onConfirm={() => { state.resolve(true); setState(null); }}
          onClose={() => { state.resolve(false); setState(null); }}
        />
      )}
    </>
  );
}
