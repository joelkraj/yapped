import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { ContentKind, MediaAsset } from '@yapped/shared';
import type { Probe } from '../ffmpeg.js';
import type { JsonStore } from './store.js';

/**
 * The exact file that was approved. A render can be redone in place (same edit, same file name, new
 * bytes), so an approval names the content hash, not the file name: the file is hashed again just
 * before it is sent, and a file that changed since is held instead of sent.
 */

export async function fingerprint(file: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of fs.createReadStream(file)) {
    hash.update(chunk as Buffer);
    bytes += (chunk as Buffer).byteLength;
  }
  return { sha256: hash.digest('hex'), bytes };
}

export interface AssetInput {
  file: string;
  projectsDir: string;
  sessionId: string;
  editId: string;
  layout: string;
  kind: ContentKind;
  lineage?: MediaAsset['lineage'];
  showId?: string;
  segmentId?: string;
}

/** Describe a rendered file and keep the description. The same bytes are the same asset. `probe` is optional: without it, size and sound are left unset rather than guessed. */
export async function recordAsset(store: JsonStore, input: AssetInput, probe?: (file: string) => Promise<Probe>, now = Date.now()): Promise<MediaAsset> {
  const [{ sha256, bytes }, stat] = await Promise.all([fingerprint(input.file), fsp.stat(input.file)]);
  const id = `ma-${sha256.slice(0, 24)}`;
  const known = await store.read<MediaAsset>(`assets/${id}.json`);
  if (known) return known;
  let shape: Pick<MediaAsset, 'width' | 'height' | 'durationSec' | 'audio'> = {};
  if (probe) {
    try {
      const got = await probe(input.file);
      const video = got.streams.find((s) => s.codec_type === 'video');
      const audio = got.streams.find((s) => s.codec_type === 'audio');
      shape = {
        ...(video?.width ? { width: video.width } : {}),
        ...(video?.height ? { height: video.height } : {}),
        ...(got.durationSec > 0 ? { durationSec: Math.round(got.durationSec * 100) / 100 } : {}),
        audio: audio ? { codec: audio.codec_name, ...(audio.sample_rate ? { sampleRate: Number(audio.sample_rate) } : {}) } : null,
      };
    } catch {
      // A file ffprobe cannot read is still the file that was approved; its shape stays unknown.
    }
  }
  const asset: MediaAsset = {
    v: 1,
    id,
    source: { sessionId: input.sessionId, editId: input.editId, ...(input.showId ? { showId: input.showId } : {}), ...(input.segmentId ? { segmentId: input.segmentId } : {}) },
    revision: { layout: input.layout, path: path.relative(input.projectsDir, input.file).split(path.sep).join('/'), mtime: stat.mtime.toISOString() },
    sha256,
    bytes,
    ...shape,
    kind: input.kind,
    lineage: input.lineage ?? {},
    createdAt: new Date(now).toISOString(),
  };
  await store.update<MediaAsset>(`assets/${id}.json`, (current) => (current ? undefined : asset));
  return asset;
}
