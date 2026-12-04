import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { RawData, WebSocketServer } from 'ws';
import type { openTrack } from './project.js';

type Track = ReturnType<typeof openTrack>;

/**
 * Finish the upgrade of a /ws/track request whose track file is already open, and feed the socket's
 * binary messages into it.
 *
 * The track holds the studio from the moment its file opens (renders and transcription wait for it),
 * and only the file closing lets go. ws does not call back when a handshake fails: a bad key or
 * version, a device that went away before the answer, a server shutting down. Without this, such a
 * track stayed open for the rest of the engine's life, and every cut after it waited for the studio.
 * So if the socket closes before the upgrade completes, the track is abandoned.
 */
export function acceptTrackSocket(wss: WebSocketServer, req: IncomingMessage, socket: Duplex, head: Buffer, track: Track): void {
  let upgraded = false;
  const neverConnected = () => {
    if (!upgraded) track.abandon();
  };
  if (socket.destroyed) return void track.abandon();
  socket.once('close', neverConnected);
  wss.handleUpgrade(req, socket, head, (ws) => {
    upgraded = true;
    socket.off('close', neverConnected);
    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (!isBinary) return;
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      track.append(buf);
    });
    ws.on('close', () => track.close());
    ws.on('error', () => track.close());
  });
}
