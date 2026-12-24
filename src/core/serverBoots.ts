import os from 'os';
import path from 'path';
import fs from 'fs';
import { supabase } from '../db/supabase';

let currentBootId: string | null = null;
let bootStartedAt: string | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

interface BuildInfo { number: number; commit: string; built_at: string }

function readBuildInfo(): BuildInfo | null {
  try {
    const p = path.join(__dirname, '../build-info.json');
    return JSON.parse(fs.readFileSync(p, 'utf8')) as BuildInfo;
  } catch { return null; }
}

export function getBuildVersion(): string {
  const info = readBuildInfo();
  if (!info) return 'dev';
  const date = info.built_at.slice(0, 10).split('-').reverse().join('.');
  return `№${info.number} · ${date} · ${info.commit}`;
}

export function getBuildInfo(): { version: string; commit: string; built_at: string } {
  const info = readBuildInfo();
  if (!info) return { version: 'dev', commit: 'dev', built_at: '' };
  const date = info.built_at.slice(0, 10).split('-').reverse().join('.');
  return { version: `№${info.number} · ${date} · ${info.commit}`, commit: info.commit, built_at: info.built_at };
}

export function getStartedAt(): string | null { return bootStartedAt; }

export async function initServerBoots(): Promise<void> {
  const { version } = getBuildInfo();
  const instance = process.env.RENDER_INSTANCE_ID || os.hostname();

  // Mark previous unfinished boots as crashed
  const { error: markErr } = await supabase
    .from('server_boots')
    .update({ ended_at: new Date().toISOString(), ended_clean: false })
    .is('ended_at', null);
  if (markErr) console.error('[serverBoots] mark crashed:', markErr.message);

  bootStartedAt = new Date().toISOString();
  const { data: boot, error: insertErr } = await supabase
    .from('server_boots')
    .insert({ version, instance, started_at: bootStartedAt, last_seen_at: bootStartedAt })
    .select('id').single();

  if (insertErr || !boot) {
    console.error('[serverBoots] insert:', insertErr?.message);
    return;
  }
  currentBootId = (boot as { id: string }).id;
  console.log(`[serverBoots] id=${currentBootId} ver=${version}`);

  heartbeatTimer = setInterval(async () => {
    if (!currentBootId) return;
    const { error } = await supabase
      .from('server_boots')
      .update({ last_seen_at: new Date().toISOString() })
      .eq('id', currentBootId);
    if (error) console.error('[serverBoots] heartbeat:', error.message);
  }, 60_000);
}

export async function markCleanShutdown(): Promise<void> {
  if (!currentBootId) return;
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  try {
    await supabase
      .from('server_boots')
      .update({ ended_at: new Date().toISOString(), ended_clean: true })
      .eq('id', currentBootId);
  } catch (e) { console.error('[serverBoots] markCleanShutdown:', (e as Error).message); }
}

export async function markUncleanShutdown(): Promise<void> {
  if (!currentBootId) return;
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  try {
    await supabase
      .from('server_boots')
      .update({ ended_at: new Date().toISOString(), ended_clean: false })
      .eq('id', currentBootId);
  } catch (e) { console.error('[serverBoots] markUncleanShutdown:', (e as Error).message); }
}
