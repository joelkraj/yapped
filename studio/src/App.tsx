import { useCallback, useEffect, useRef, useState } from 'react';
import type { CaptureReport } from '@yapped/shared';
import { startCapture, type CaptureHandle } from './capture';

type Status = 'starting' | 'ready' | 'recording' | 'finishing' | 'done' | 'error';

function formatClock(totalSec: number) {
  const m = Math.floor(totalSec / 60);
  const s = Math.floor(totalSec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const captureRef = useRef<CaptureHandle | null>(null);
  const [status, setStatus] = useState<Status>('starting');
  const [error, setError] = useState('');
  const [devices, setDevices] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [report, setReport] = useState<CaptureReport | null>(null);

  const fail = useCallback((err: unknown) => {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'NotAllowedError') {
      setError('Camera and microphone access was blocked. Allow both for this page in Chrome, then reload.');
    } else if (name === 'NotFoundError') {
      setError('No camera or microphone was found. Plug one in, then reload.');
    } else {
      setError(err instanceof Error ? err.message : String(err));
    }
    setStatus('error');
  }, []);

  const start = useCallback(async () => {
    if (!streamRef.current) return;
    setReport(null);
    setElapsed(0);
    try {
      captureRef.current = await startCapture(streamRef.current);
      setStatus('recording');
    } catch (err) {
      fail(err);
    }
  }, [fail]);

  const stop = useCallback(async () => {
    if (!captureRef.current) return;
    setStatus('finishing');
    try {
      setReport(await captureRef.current.stop());
      setStatus('done');
    } catch (err) {
      fail(err);
    } finally {
      captureRef.current = null;
    }
  }, [fail]);

  // Open the camera and mic once. Processing is off so the mic track is the
  // raw signal; headphones are assumed for now.
  useEffect(() => {
    let cancelled = false;
    navigator.mediaDevices
      .getUserMedia({
        video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) videoRef.current.srcObject = stream;
        const cam = stream.getVideoTracks()[0];
        const mic = stream.getAudioTracks()[0];
        const size = cam?.getSettings();
        setDevices(`${cam?.label ?? 'camera'} (${size?.width}×${size?.height}) · ${mic?.label ?? 'microphone'}`);
        setStatus('ready');
      })
      .catch(fail);
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [fail]);

  useEffect(() => {
    if (status !== 'recording') return;
    const began = performance.now();
    const timer = setInterval(() => setElapsed((performance.now() - began) / 1000), 250);
    return () => clearInterval(timer);
  }, [status]);

  // ?autostart=SECONDS records for that long with no clicks, for the automated test.
  const autostart = Number(new URLSearchParams(location.search).get('autostart')) || 0;
  const autoRan = useRef(false);
  useEffect(() => {
    if (!autostart || autoRan.current || status !== 'ready') return;
    autoRan.current = true;
    void start().then(() => setTimeout(() => void stop(), autostart * 1000));
  }, [autostart, status, start, stop]);

  return (
    <>
      <section className="stage">
        <video ref={videoRef} autoPlay muted playsInline />
        {status === 'recording' && <span className="badge">● REC {formatClock(elapsed)}</span>}
      </section>

      <section className="controls">
        {status === 'recording' ? (
          <button className="stop" onClick={() => void stop()}>Stop recording</button>
        ) : (
          <button onClick={() => void start()} disabled={status !== 'ready' && status !== 'done'}>
            {status === 'finishing' ? 'Checking the recording…' : 'Start recording'}
          </button>
        )}
        <span className="devices">{status === 'starting' ? 'Waiting for camera and mic…' : devices}</span>
      </section>

      {status === 'error' && <p className="error">{error}</p>}

      {report && (
        <section className="report">
          <h2 className={report.pass ? 'pass' : 'fail'}>{report.pass ? 'Capture test passed' : 'Capture test failed'}</h2>
          <ul>
            {report.checks.map((check) => (
              <li key={check.name} className={check.pass ? 'pass' : 'fail'}>
                <strong>{check.pass ? '✓' : '✗'} {check.name}</strong>
                <span>{check.detail}</span>
              </li>
            ))}
          </ul>
          <p className="meta">
            {report.cam.width}×{report.cam.height} at {report.cam.fps.toFixed(1)} fps ({report.cam.codec}) · mic{' '}
            {report.mic.sampleRate} Hz · saved to <code>{report.projectDir}</code>
          </p>
        </section>
      )}
    </>
  );
}
