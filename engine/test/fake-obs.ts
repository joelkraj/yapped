import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { obsAuth } from '../src/show/obs.js';

/**
 * A stand-in for obs-websocket 5 (OBS 33's) on a free port, for tests: the real handshake (Hello,
 * Identify with the sha256 challenge, Identified, or close 4009 on a wrong password), requests and their
 * answers with OBS's status codes, and the events OBS sends when its scene or recording changes. It can
 * drop every connection, refuse new ones (OBS closed), and be changed "by hand" as Joel would in OBS.
 */

export const PASSWORD = 'not-the-real-password-8c1f';
export const SCENES = ['Yapped Challenge', 'Yapped Conversation', 'Yapped Chat', 'Yapped React', 'Yapped Break', 'Yapped Ending'];
export const ALL = ['GetVersion', 'GetCurrentProgramScene', 'SetCurrentProgramScene', 'GetSceneList', 'StartRecord', 'StopRecord', 'GetRecordStatus', 'GetStreamStatus', 'GetStats', 'StartStream', 'StopStream', 'GetInputList', 'GetStreamServiceSettings'];

export interface Received { type: string; data?: Record<string, unknown>; connection: number }

export class FakeObs {
  wss!: WebSocketServer;
  port = 0;
  scene = 'Yapped Challenge';
  recording = false;
  streaming = false;
  /** OBS's stream settings. A made-up key: the fake never streams anywhere. */
  streamSettings: Record<string, unknown> = { server: 'rtmp://live.restream.example/live/secret-path', key: 'FAKE-STREAM-KEY' };
  available = [...ALL];
  /** Every request, in order, with the connection it came on. */
  received: Received[] = [];
  identifies: Record<string, unknown>[] = [];
  connections = 0;
  accepting = true;
  /** A request of this type is carried out but never answered (the answer is lost with the connection). */
  swallow: string | null = null;
  private clients = new Set<WebSocket>();

  constructor(private password: string | null = PASSWORD) {}

  async listen() {
    this.wss = new WebSocketServer({ port: 0, host: '127.0.0.1', handleProtocols: (protocols) => (protocols.has('obswebsocket.json') ? 'obswebsocket.json' : false) });
    await new Promise<void>((resolve) => this.wss.once('listening', () => resolve()));
    this.port = (this.wss.address() as AddressInfo).port;
    this.wss.on('connection', (ws) => this.accept(ws));
    return this;
  }

  get url() {
    return `ws://127.0.0.1:${this.port}`;
  }

  private accept(ws: WebSocket) {
    if (!this.accepting) return void ws.terminate();
    const connection = ++this.connections;
    this.clients.add(ws);
    ws.on('close', () => this.clients.delete(ws));
    const salt = randomBytes(8).toString('base64');
    const challenge = randomBytes(8).toString('base64');
    ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: '5.7.6', rpcVersion: 1, ...(this.password ? { authentication: { salt, challenge } } : {}) } }));
    let identified = false;
    ws.on('message', (raw) => {
      const { op, d } = JSON.parse(String(raw)) as { op: number; d: Record<string, unknown> };
      if (op === 1) {
        this.identifies.push(d);
        if (this.password && d.authentication !== obsAuth(this.password, salt, challenge)) return void ws.close(4009, 'Authentication failed.');
        identified = true;
        return void ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
      }
      if (op !== 6 || !identified) return void ws.close(4007, 'Not identified.');
      const type = String(d.requestType);
      const data = d.requestData as Record<string, unknown> | undefined;
      this.received.push({ type, data, connection });
      const answer = (ok: boolean, responseData?: Record<string, unknown>, code = ok ? 100 : 600, comment?: string) => {
        if (this.swallow === type) return;
        ws.send(JSON.stringify({ op: 7, d: { requestType: type, requestId: d.requestId, requestStatus: { result: ok, code, ...(comment ? { comment } : {}) }, ...(responseData ? { responseData } : {}) } }));
      };
      if (!this.available.includes(type)) return answer(false, undefined, 204, 'Unknown request type.');
      switch (type) {
        case 'GetVersion':
          return answer(true, { obsVersion: '33.0.1', obsWebSocketVersion: '5.7.6', rpcVersion: 1, availableRequests: this.available, platform: 'windows' });
        case 'GetCurrentProgramScene':
          return answer(true, { sceneName: this.scene, sceneUuid: 'u', currentProgramSceneName: this.scene });
        case 'SetCurrentProgramScene':
          if (!SCENES.includes(String(data?.sceneName))) return answer(false, undefined, 600, 'No source was found by the name.');
          this.setScene(String(data?.sceneName));
          return answer(true);
        case 'GetSceneList':
          return answer(true, { currentProgramSceneName: this.scene, scenes: SCENES.map((sceneName, i) => ({ sceneName, sceneIndex: i })) });
        case 'StartRecord':
          if (this.recording) return answer(false, undefined, 500, 'Output is already running.');
          this.setRecording(true);
          return answer(true);
        case 'StopRecord':
          if (!this.recording) return answer(false, undefined, 501, 'Output is not running.');
          this.setRecording(false);
          return answer(true, { outputPath: 'E:/Yapped/2026-12-04 20-00-00.mp4' });
        case 'GetRecordStatus':
          return answer(true, { outputActive: this.recording, outputPaused: false, outputTimecode: '00:01:02.000', outputDuration: 62000, outputBytes: 1234 });
        case 'GetStreamStatus':
          return answer(true, { outputActive: this.streaming, outputReconnecting: false, outputTimecode: '00:00:00.000', outputCongestion: 0, outputSkippedFrames: 0, outputTotalFrames: 0 });
        case 'GetStats':
          return answer(true, { cpuUsage: 3.5, memoryUsage: 512, availableDiskSpace: 900_000, activeFps: 30, renderSkippedFrames: 0, renderTotalFrames: 100, outputSkippedFrames: 1, outputTotalFrames: 99 });
        case 'GetStreamServiceSettings':
          return answer(true, { streamServiceType: 'rtmp_custom', streamServiceSettings: this.streamSettings });
        case 'StartStream':
          this.streaming = true;
          return answer(true);
        default:
          return answer(true);
      }
    });
  }

  /** As if someone clicked a scene in OBS itself. */
  setScene(name: string) {
    this.scene = name;
    this.broadcast('CurrentProgramSceneChanged', { sceneName: name, sceneUuid: 'u' });
  }

  setRecording(on: boolean) {
    this.recording = on;
    this.broadcast('RecordStateChanged', { outputActive: on, outputState: on ? 'OBS_WEBSOCKET_OUTPUT_STARTED' : 'OBS_WEBSOCKET_OUTPUT_STOPPED' });
  }

  private broadcast(eventType: string, eventData: Record<string, unknown>) {
    for (const ws of this.clients) ws.send(JSON.stringify({ op: 5, d: { eventType, eventIntent: 4, eventData } }));
  }

  /** The connection drops (OBS crashed, or its websocket server restarted). */
  drop() {
    for (const ws of this.clients) ws.terminate();
  }

  typesOn(connection: number) {
    return this.received.filter((r) => r.connection === connection).map((r) => r.type);
  }

  close() {
    this.drop();
    return new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}
