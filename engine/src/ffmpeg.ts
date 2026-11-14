import { spawn } from 'node:child_process';

export interface RunResult {
  stdout: Buffer;
  stderr: string;
}

/** Run a binary to completion; rejects with the tail of stderr on failure. */
export function run(bin: string, args: string[], opts: { cwd?: string } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: opts.cwd, windowsHide: true });
    const out: Buffer[] = [];
    let err = '';
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => {
      err = (err + d.toString()).slice(-8000);
    });
    child.on('error', (e) => reject(new Error(`${bin} could not start: ${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr: err });
      else reject(new Error(`${bin} exited with code ${code}\n${err.slice(-2000)}`));
    });
  });
}

export const ffmpeg = (args: string[], opts?: { cwd?: string }) =>
  run('ffmpeg', ['-hide_banner', '-y', ...args], opts);

export interface ProbeStream {
  codec_type: string;
  codec_name: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  sample_rate?: string;
  duration?: string;
}

export interface Probe {
  durationSec: number;
  streams: ProbeStream[];
}

export async function probe(file: string): Promise<Probe> {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file,
  ]);
  const json = JSON.parse(stdout.toString()) as {
    format?: { duration?: string };
    streams?: ProbeStream[];
  };
  return {
    durationSec: Number(json.format?.duration ?? 0),
    streams: json.streams ?? [],
  };
}

export function parseRate(rate: string | undefined): number {
  if (!rate) return 0;
  const [n, d] = rate.split('/').map(Number);
  if (!n || !d) return 0;
  return n / d;
}
