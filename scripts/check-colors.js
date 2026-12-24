#!/usr/bin/env node
/**
 * Color token compliance check.
 * Scans for hardcoded hex colors and rgba() values in screen files.
 * Run: npm run check:colors
 */
'use strict';

const fs   = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// Files to scan (relative to ROOT)
const SCAN = [
  'src/http/shell.ts',
  'public/shell-app.js',
  ...glob('kviz/client/src/pages/**/*.tsx'),
  ...glob('kviz/client/src/components/**/*.tsx'),
];

// Patterns that are allowed (SVG values, test data, etc.)
const ALLOW = [
  /#22c55e|#f59e0b/,          // sf-dot status colors (no semantic token)
  /rgba\(15,23,42,/,           // sf-tt tooltip dark bg (intentional dark)
  /rgba\(0,0,0,0\.85\)/,       // lightbox backdrop
  /#1a1a2e|#ffffff/,           // textColorForBg return values (computed)
  /fill=|stroke=|gradientColors|stopColor/, // SVG attributes
  /\/\/ ok-color/,             // explicit allowance marker
  /console\.|\/\*|@media/,     // not actually in style values
];

// Max allowed violations per file (0 = clean)
const FILE_LIMITS = {
  'src/http/shell.ts': 0,
  'public/shell-app.js': 2,  // sf-tt tooltip and lightbox are intentional
};

function glob(pattern) {
  const base = path.join(ROOT, pattern.split('**')[0]);
  const ext  = pattern.split('.').pop();
  if (!fs.existsSync(base)) return [];
  const result = [];
  walk(base, f => { if (f.endsWith('.' + ext)) result.push(path.relative(ROOT, f)); });
  return result;
}

function walk(dir, cb) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) walk(full, cb);
    else cb(full);
  }
}

// Match hex colors (#xxx or #xxxxxx) and rgba() with literal values
const HEX_RE  = /#([0-9a-fA-F]{3,8})\b/g;
const RGBA_RE = /rgba?\(\s*\d/g;

let totalViolations = 0;
let hasError = false;

for (const rel of SCAN) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) continue;
  const lines = fs.readFileSync(full, 'utf8').split('\n');
  const violations = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (ALLOW.some(re => re.test(line))) continue;
    // Skip CSS variable definitions (tokens.css itself)
    if (line.includes('--') && line.includes(':')) continue;
    const hasHex  = HEX_RE.test(line);
    const hasRgba = RGBA_RE.test(line);
    HEX_RE.lastIndex = 0; RGBA_RE.lastIndex = 0;
    if (hasHex || hasRgba) {
      violations.push(`  line ${i + 1}: ${line.trim().slice(0, 120)}`);
    }
  }
  if (violations.length > 0) {
    const limit = FILE_LIMITS[rel] ?? 0;
    const over  = violations.length > limit;
    const mark  = over ? '✗' : '~';
    console.log(`\n${mark} ${rel} (${violations.length} violation${violations.length !== 1 ? 's' : ''}${limit > 0 ? `, limit ${limit}` : ''})`);
    for (const v of violations) console.log(v);
    totalViolations += violations.length;
    if (over) hasError = true;
  }
}

if (totalViolations === 0) {
  console.log('✓ No hardcoded colors found.');
} else {
  console.log(`\nTotal: ${totalViolations} violation(s).`);
}

if (hasError) {
  console.error('\n✗ Color check FAILED — replace hardcoded values with var(--token).');
  process.exit(1);
}
