import https from 'https';

const BASE = 'https://api.wazzup24.com/v3';

function key(): string { return process.env.WAZZUP_API_KEY ?? ''; }

export interface WazzupChannel {
  channelId: string;
  transport: string;
  plainId: string;
  state: string;
}

export interface WazzupSendOpts {
  channelId: string;
  chatType: string;
  chatId: string;
  text?: string;
  contentUri?: string;
  crmMessageId?: string;
}

function request<T>(method: string, path: string, body?: unknown, attempt = 0): Promise<T> {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const opts: https.RequestOptions = {
      method,
      hostname: 'api.wazzup24.com',
      path: `/v3${path}`,
      headers: {
        'Authorization': `Bearer ${key()}`,
        'Content-Type': 'application/json',
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
      },
      timeout: 20_000,
    };
    const req = https.request(opts, res => {
      let raw = '';
      res.on('data', c => { raw += c; });
      res.on('end', () => {
        const status = res.statusCode ?? 0;
        let parsed: unknown;
        try { parsed = JSON.parse(raw); } catch { parsed = raw; }
        if (status >= 200 && status < 300) { resolve(parsed as T); return; }
        if (status >= 400 && status < 500) { reject(new Error(`Wazzup ${status}: ${raw.slice(0, 200)}`)); return; }
        // 5xx or network — retry up to 2 times
        if (attempt < 2) {
          setTimeout(() => request<T>(method, path, body, attempt + 1).then(resolve, reject), 1000);
        } else {
          reject(new Error(`Wazzup ${status}: ${raw.slice(0, 200)}`));
        }
      });
    });
    req.on('error', err => {
      if (attempt < 2) {
        setTimeout(() => request<T>(method, path, body, attempt + 1).then(resolve, reject), 1000);
      } else {
        reject(err);
      }
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Wazzup timeout')); });
    if (payload) req.write(payload);
    req.end();
  });
}

export async function getChannels(): Promise<WazzupChannel[]> {
  const data = await request<WazzupChannel[] | { channels?: WazzupChannel[] }>('GET', '/channels');
  if (Array.isArray(data)) return data;
  return (data as { channels?: WazzupChannel[] }).channels ?? [];
}

export async function getWebhook(): Promise<{ webhooksUri?: string } | null> {
  try {
    return await request<{ webhooksUri?: string }>('GET', '/webhooks');
  } catch { return null; }
}

export async function setWebhook(url: string): Promise<void> {
  await request('PATCH', '/webhooks', {
    webhooksUri: url,
    subscriptions: { messagesAndStatuses: true, contactsAndDealsCreation: false },
  });
}

export async function sendMessage(opts: WazzupSendOpts): Promise<string | null> {
  const body: Record<string, unknown> = {
    channelId: opts.channelId,
    chatType: opts.chatType,
    chatId: opts.chatId,
  };
  if (opts.text) body.text = opts.text;
  if (opts.contentUri) body.contentUri = opts.contentUri;
  if (opts.crmMessageId) body.crmMessageId = opts.crmMessageId;

  const data = await request<{ messageId?: string }>('POST', '/message', body);
  return data.messageId ?? null;
}
