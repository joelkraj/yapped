import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const repoRoot = path.resolve(here, '..', '..');
export const projectsDir = process.env.YAPPED_PROJECTS ?? path.join(repoRoot, 'projects');
export const studioDist = path.join(repoRoot, 'studio', 'dist');
export const defaultPort = Number(process.env.YAPPED_PORT ?? 4747);
