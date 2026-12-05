/**
 * One-time script: upload KB PDFs and docx files to Supabase Storage bucket `kb`.
 * Run locally: npx tsx scripts/kb-upload-pdf.ts
 * Idempotent — skips if file already exists in attachments.
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const BASE = path.resolve(__dirname, '../templates/База знаний');

interface FileTask {
  localPath: string;
  storagePath: string;
  mime: string;
  articleSeedKey: string;
}

const TASKS: FileTask[] = [
  // Equipment PDFs → articles in kb/equipment/01-apparaty/
  {
    localPath: path.join(BASE, 'vacu activ/Manual Vaсu User.pdf'),
    storagePath: 'equipment/manual-vacu-activ.pdf',
    mime: 'application/pdf',
    articleSeedKey: 'equipment/apparaty/vacu-activ',
  },
  {
    localPath: path.join(BASE, 'vacu activ/Manual Infrashape User.pdf'),
    storagePath: 'equipment/manual-infrashape.pdf',
    mime: 'application/pdf',
    articleSeedKey: 'equipment/apparaty/infrashape',
  },
  {
    localPath: path.join(BASE, 'vacu activ/Manual Infrastep User.pdf'),
    storagePath: 'equipment/manual-infrastep.pdf',
    mime: 'application/pdf',
    articleSeedKey: 'equipment/apparaty/infrastep',
  },
  {
    localPath: path.join(BASE, 'vacu activ/Manual Rollshape User.pdf'),
    storagePath: 'equipment/manual-rollshape.pdf',
    mime: 'application/pdf',
    articleSeedKey: 'equipment/apparaty/rollshape',
  },
];

async function getPublicUrl(storagePath: string): Promise<string> {
  const { data } = supabase.storage.from('kb').getPublicUrl(storagePath);
  return data.publicUrl;
}

async function run() {
  for (const task of TASKS) {
    if (!fs.existsSync(task.localPath)) {
      console.log(`SKIP (file not found): ${task.localPath}`);
      continue;
    }

    // Find article by seed_key
    const { data: art } = await supabase.from('kb_articles')
      .select('id, attachments').eq('seed_key', task.articleSeedKey).maybeSingle();

    if (!art) {
      console.log(`SKIP (article not found for seed_key=${task.articleSeedKey})`);
      continue;
    }

    const attachments: any[] = (art as any).attachments ?? [];
    const alreadyUploaded = attachments.some((a: any) => a.url?.includes(task.storagePath));
    if (alreadyUploaded) {
      console.log(`SKIP (already attached): ${task.storagePath}`);
      continue;
    }

    // Check if file already exists in Storage
    const { data: existing } = await supabase.storage.from('kb').list(path.dirname(task.storagePath), {
      search: path.basename(task.storagePath),
    });
    if (!existing || !existing.some(f => f.name === path.basename(task.storagePath))) {
      const buffer = fs.readFileSync(task.localPath);
      const { error } = await supabase.storage.from('kb').upload(task.storagePath, buffer, {
        contentType: task.mime,
        upsert: false,
      });
      if (error && !error.message.includes('already exists')) {
        console.error(`UPLOAD ERROR ${task.storagePath}:`, error.message);
        continue;
      }
      console.log(`Uploaded: ${task.storagePath}`);
    } else {
      console.log(`Storage exists: ${task.storagePath}`);
    }

    const url = await getPublicUrl(task.storagePath);
    const name = path.basename(task.localPath);
    const size = fs.statSync(task.localPath).size;
    const newEntry = { name, url, size, mime: task.mime };
    const updatedAttachments = [...attachments, newEntry];

    const { error: upd } = await supabase.from('kb_articles')
      .update({ attachments: updatedAttachments })
      .eq('id', (art as any).id);

    if (upd) console.error(`UPDATE ERROR for ${task.articleSeedKey}:`, upd.message);
    else console.log(`Attached to article ${task.articleSeedKey}: ${name}`);
  }
  console.log('Done.');
}

run().catch(console.error);
