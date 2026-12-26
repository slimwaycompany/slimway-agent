#!/usr/bin/env node
// Runs tsc --noEmit on the client and fails only on TS2304/TS2552 (undeclared names).
// Other type errors are counted and printed but do not stop the build.
const { execSync } = require('child_process');

let out = '';
try {
  execSync('npx tsc --noEmit', { cwd: 'kviz/client', encoding: 'utf8' });
  console.log('check:names — OK');
  process.exit(0);
} catch (e) {
  out = e.stdout || '';
}

const lines = out.split('\n');
const fatal = lines.filter(l => /TS(2304|2448|2449|2454|2552)/.test(l));
const other = lines.filter(l => /error TS\d+/.test(l) && !/TS(2304|2448|2449|2454|2552)/.test(l));

if (other.length) console.log(`check:names — ${other.length} type error(s) ignored (not fatal name/init codes)`);

if (fatal.length) {
  console.error('check:names — FAIL: undeclared names found:');
  fatal.forEach(l => console.error(l));
  process.exit(1);
}

console.log('check:names — OK');
