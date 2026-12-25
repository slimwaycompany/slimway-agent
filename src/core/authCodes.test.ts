import assert from 'assert/strict';
import { hashCode, maskEmail } from './authCodes';

// maskEmail
assert.equal(maskEmail('a@b.com'), 'a@b.com'.replace('a', '*'));
assert.equal(maskEmail('vera@example.com'), 'v***a@example.com');
assert.equal(maskEmail('v@example.com'), '*@example.com');
assert.equal(maskEmail('noemail'), '***');

// hashCode — same input → same hash
const h1 = hashCode('id-1', '123456');
const h2 = hashCode('id-1', '123456');
assert.equal(h1, h2);

// hashCode — different code → different hash
const h3 = hashCode('id-1', '654321');
assert.notEqual(h1, h3);

// hashCode — different id → different hash
const h4 = hashCode('id-2', '123456');
assert.notEqual(h1, h4);

console.log('authCodes unit tests passed');
