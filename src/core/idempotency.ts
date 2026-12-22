import { supabase } from '../db/supabase';
import { getSession } from '../http/auth';
import type { Request, Response, NextFunction } from 'express';

const warnedRoutes = new Set<string>();

/** Express middleware factory. Add `idempotent('tag')` before any money/document handler.
 *  Requires SQL-177: table app_idempotency_keys. */
export function idempotent(routeTag: string) {
  return async function idempotentMiddleware(req: Request, res: Response, next: NextFunction) {
    const key = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;

    if (!key) {
      if (!warnedRoutes.has(routeTag)) {
        warnedRoutes.add(routeTag);
        console.warn(`[idempotency] route ${routeTag} called without Idempotency-Key`);
      }
      return next();
    }

    if (key.length < 8 || key.length > 64) {
      return res.status(400).json({ error: 'Ключ операции должен быть 8–64 символа' });
    }

    const session = getSession(req);
    if (!session) return res.status(401).json({ error: 'auth' });

    const { error: insertErr } = await supabase.from('app_idempotency_keys').insert({
      key, user_id: session.id, route: routeTag, status: 'pending',
    });

    if (insertErr) {
      if (insertErr.code === '23505') {
        // Key already exists — check status
        const { data: existing } = await supabase.from('app_idempotency_keys')
          .select('status, http_status, response, user_id, route')
          .eq('key', key).maybeSingle();

        if (!existing) return res.status(503).json({ error: 'Ошибка проверки ключа операции' });
        if (existing.user_id !== session.id || existing.route !== routeTag) {
          return res.status(422).json({ error: 'Ключ операции уже использован' });
        }
        if ((existing.status as string) === 'done') {
          res.setHeader('Idempotent-Replay', '1');
          return res.status(existing.http_status as number).json(existing.response);
        }
        return res.status(409).json({ error: 'Операция уже выполняется, подождите' });
      }
      // Other DB error — degrade gracefully (don't block the request)
      console.error('[idempotency] insert error:', insertErr);
      return next();
    }

    // Intercept res.json to capture final response
    const origJson = res.json.bind(res);
    res.json = function (body: unknown) {
      const status = res.statusCode;
      if (status >= 500) {
        // Don't cache errors — allow retry
        supabase.from('app_idempotency_keys').delete().eq('key', key).then(() => {});
      } else {
        supabase.from('app_idempotency_keys')
          .update({ status: 'done', http_status: status, response: body })
          .eq('key', key)
          .then(() => {});
      }
      return origJson(body);
    };

    next();
  };
}
