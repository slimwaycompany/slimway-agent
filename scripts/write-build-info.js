#!/usr/bin/env node
'use strict';
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function run(cmd) {
  try { return execSync(cmd, { encoding: 'utf8', stdio: ['pipe','pipe','pipe'] }).trim(); } catch { return null; }
}

const commit = process.env.RENDER_GIT_COMMIT
  ? process.env.RENDER_GIT_COMMIT.slice(0, 7)
  : (run('git rev-parse --short HEAD') || 'dev');

const built_at = new Date().toISOString();
const countRaw = run('git rev-list --count HEAD');
const number = countRaw ? parseInt(countRaw, 10) : Number(built_at.replace(/\D/g, '').slice(0, 12));

const info = { commit, built_at, number };

const root = path.join(__dirname, '..');
fs.mkdirSync(path.join(root, 'src'), { recursive: true });
fs.writeFileSync(path.join(root, 'src', 'buildInfo.json'), JSON.stringify(info));
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist', 'build-info.json'), JSON.stringify(info));

console.log(`[build] №${number} · ${built_at.slice(0, 10)} · ${commit}`);
