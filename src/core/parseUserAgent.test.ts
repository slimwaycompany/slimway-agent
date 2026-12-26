import assert from 'assert';
import { parseUserAgent, escapeHtml } from './parseUserAgent.js';

// parseUserAgent
assert.strictEqual(parseUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'), 'Windows, Chrome');
assert.strictEqual(parseUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'), 'iOS, Safari');
assert.strictEqual(parseUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0'), 'Windows, Edge');
assert.strictEqual(parseUserAgent('Mozilla/5.0 (Android 14; Mobile) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36'), 'Android, Chrome');
assert.strictEqual(parseUserAgent(''), 'Неизвестно');

// escapeHtml
assert.strictEqual(escapeHtml('<script>alert("xss")</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
assert.strictEqual(escapeHtml('a & b'), 'a &amp; b');
assert.strictEqual(escapeHtml('no special'), 'no special');

console.log('parseUserAgent: OK');
