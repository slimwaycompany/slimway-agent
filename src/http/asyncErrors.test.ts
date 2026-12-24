import express from 'express';
import http from 'http';
import { patchExpressAsync } from '../lib/expressAsync';

patchExpressAsync();

function makeReq(app: express.Application, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, () => {
      const port = (server.address() as { port: number }).port;
      http.get(`http://127.0.0.1:${port}${path}`, (res) => {
        let body = '';
        res.on('data', (c: Buffer) => { body += c.toString(); });
        res.on('end', () => { server.close(() => resolve({ status: res.statusCode!, body })); });
      }).on('error', reject);
    });
  });
}

function errHandler(err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) {
  if (!res.headersSent) res.status(500).json({ error: err.message });
}

async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}:`, e); process.exit(1); }
}

async function run() {
  console.log('asyncErrors tests:');

  await test('async route error → 500 (direct app)', async () => {
    const app = express();
    app.get('/fail', async () => { throw new Error('test error'); });
    app.use(errHandler);
    const r = await makeReq(app, '/fail');
    if (r.status !== 500) throw new Error(`Expected 500, got ${r.status}`);
  });

  await test('sync route → 200', async () => {
    const app = express();
    app.get('/ok', (_req, res) => { res.json({ ok: true }); });
    const r = await makeReq(app, '/ok');
    if (r.status !== 200) throw new Error(`Expected 200, got ${r.status}`);
  });

  await test('async route error → 500 (Router)', async () => {
    const app = express();
    const router = express.Router();
    router.get('/fail', async () => { throw new Error('router error'); });
    app.use(router);
    app.use(errHandler);
    const r = await makeReq(app, '/fail');
    if (r.status !== 500) throw new Error(`Expected 500, got ${r.status}`);
  });

  await test('error after response sent → no crash, 200 returned', async () => {
    const app = express();
    app.get('/partial', async (_req, res) => {
      res.json({ ok: true });
      throw new Error('post-response error');
    });
    app.use(errHandler);
    const r = await makeReq(app, '/partial');
    if (r.status !== 200) throw new Error(`Expected 200, got ${r.status}`);
  });

  console.log('All asyncErrors tests passed.');
}

run().catch((e) => { console.error(e); process.exit(1); });
