import express from 'express';

// Patches Express Layer so async route handlers auto-forward rejections to next(err).
// Must be called before any Router or app is created — the prototype is shared.
export function patchExpressAsync(): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Layer = require('express/lib/router/layer');
  Layer.prototype.handle_request = function (
    req: express.Request, res: express.Response, next: express.NextFunction,
  ) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    const fn: ((...args: unknown[]) => unknown) | undefined = this.handle;
    if (!fn) { next(); return; }
    // Error handlers (4+ args) are dispatched separately via handle_error — skip here
    if (fn.length > 3) { next(); return; }
    try {
      const ret: unknown = fn.call(this, req, res, next);
      if (ret && typeof (ret as Promise<unknown>).catch === 'function') {
        (ret as Promise<unknown>).catch((err: unknown) => {
          if (res.headersSent) {
            console.error('[asyncWrap] error after response sent:', err);
            try { res.end(); } catch { /* ignore */ }
            return;
          }
          next(err || new Error('async handler failed'));
        });
      }
    } catch (err) {
      if (res.headersSent) {
        console.error('[asyncWrap] sync error after response sent:', err);
        try { res.end(); } catch { /* ignore */ }
        return;
      }
      next(err);
    }
  };
}
