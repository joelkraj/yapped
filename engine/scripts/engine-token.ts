// The test scripts talk to a running engine the same way the studio does:
// they ask it for its token first.
export async function engineToken(port: number): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/api/token`).catch(() => null);
  if (!res?.ok) throw new Error(`No engine answering on port ${port}. Start it with "pnpm dev" first.`);
  return ((await res.json()) as { token: string }).token;
}
