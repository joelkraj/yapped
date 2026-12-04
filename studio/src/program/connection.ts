import type { ProgramEvent, ProgramSnapshot } from '@yapped/shared';

/**
 * The program page's line to the engine: one socket that only ever brings snapshots, opened again
 * whenever it drops. Plain logic with no page in it, so it is tested against the real program server
 * (engine/test/program-server.test.ts) with Node's own socket in place of the browser's.
 *
 * - connecting: not yet heard from the engine.
 * - open: snapshots are arriving.
 * - lost: it was open and dropped; trying again.
 * - refused: the engine answers, and says the key in the address is wrong.
 */
export type LinkState = 'connecting' | 'open' | 'lost' | 'refused';

export interface Link {
  state: LinkState;
  /** Epoch ms it came to this state. */
  since: number;
}

/** What the page needs of a socket: the browser's WebSocket, or Node's in a test. */
export interface SocketLike {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  close(): void;
}

/** A snapshot from the program socket, or null for anything that is not one. */
export function readProgramEvent(data: unknown): ProgramSnapshot | null {
  if (typeof data !== 'string') return null;
  try {
    const event = JSON.parse(data) as ProgramEvent;
    if (event?.type === 'snapshot' && event.snapshot?.v === 1) return event.snapshot;
  } catch {
    // Not a snapshot.
  }
  return null;
}

/** How long to wait before trying again: quickly at first, then every five seconds; every ten while the key is wrong. */
export const retryAfterMs = (tries: number, refused = false) => (refused ? 10_000 : Math.min(5000, 500 * 2 ** Math.max(0, tries - 1)));

export interface ProgramConnectionOptions {
  /** The program socket's address, key and all. */
  url: string;
  open: (url: string) => SocketLike;
  /** Asked when the socket would not open: is the key right, wrong, or is nothing answering? */
  check: () => Promise<'ok' | 'refused' | 'down'>;
  onSnapshot: (snapshot: ProgramSnapshot) => void;
  onLink: (link: Link) => void;
  now?: () => number;
  later?: (ms: number, run: () => void) => () => void;
}

export function connectProgram(options: ProgramConnectionOptions): { stop(): void } {
  const now = options.now ?? (() => Date.now());
  const later =
    options.later ??
    ((ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    });
  let stopped = false;
  let socket: SocketLike | null = null;
  let cancel: (() => void) | null = null;
  let tries = 0;
  let everOpen = false;
  let link: Link = { state: 'connecting', since: now() };
  const become = (state: LinkState) => {
    if (link.state === state) return;
    link = { state, since: now() };
    options.onLink({ ...link });
  };

  const attempt = () => {
    if (stopped) return;
    let opened = false;
    const ws = options.open(options.url);
    socket = ws;
    ws.onopen = () => {
      opened = true;
      everOpen = true;
      tries = 0;
      become('open');
    };
    ws.onmessage = (event) => {
      const snapshot = readProgramEvent(event.data);
      if (snapshot) options.onSnapshot(snapshot);
    };
    ws.onerror = () => undefined;
    ws.onclose = () => {
      if (socket !== ws || stopped) return;
      socket = null;
      tries += 1;
      if (opened) {
        become('lost');
        cancel = later(retryAfterMs(tries), attempt);
        return;
      }
      // It never opened: the engine may be down, or the key in the address may be wrong.
      void options.check().then(
        (answer) => {
          if (stopped) return;
          if (answer === 'refused') become('refused');
          else if (link.state === 'refused') become(everOpen ? 'lost' : 'connecting');
          cancel = later(retryAfterMs(tries, answer === 'refused'), attempt);
        },
        () => {
          if (!stopped) cancel = later(retryAfterMs(tries), attempt);
        },
      );
    };
  };

  options.onLink({ ...link });
  attempt();
  return {
    stop() {
      stopped = true;
      cancel?.();
      const open = socket;
      socket = null;
      open?.close();
    },
  };
}
