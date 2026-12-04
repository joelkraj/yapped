import fsp from 'node:fs/promises';

/**
 * Hand ffmpeg a filter graph through a file instead of on its command line.
 *
 * A graph has a few lines for every cut, and a long session's whole-game Short has dozens of cuts: on
 * Windows the command line stops at 32,767 characters, and three sessions on 21 Nov failed to render with
 * "spawn ENAMETOOLONG" before ffmpeg even started. `-/filter_complex <file>` reads the same graph from the
 * file (ffmpeg 7 and later), so its length no longer matters. The file is kept beside the output, which
 * also makes a failed render easy to look into.
 */
export async function graphFromFile(graph: string[] | string, file: string): Promise<string[]> {
  await fsp.writeFile(file, typeof graph === 'string' ? graph : graph.join(';\n'));
  return ['-/filter_complex', file];
}
