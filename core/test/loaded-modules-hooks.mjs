// Module hooks: write down every URL a module request resolves to, then resolve it as before.
import fs from 'node:fs';

let out = '';

export function initialize(data) {
  out = data?.out ?? '';
}

export async function resolve(specifier, context, nextResolve) {
  const resolved = await nextResolve(specifier, context);
  if (out) fs.appendFileSync(out, `${resolved.url}\n`);
  return resolved;
}
