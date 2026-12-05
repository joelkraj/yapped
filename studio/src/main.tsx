import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App as CaptureTest } from './App';
import { engineAccess, pairDevice } from './engine';
import { usePhone } from './Phone';
import { Lab } from './Lab';
import { Live } from './Live';
import { Publish } from './Publish';
import { Review } from './review/Review';
import { Today } from './today/Today';
import { startTab } from './today/view';
import { Learning } from './learning/Learning';
import './styles.css';

type Tab = 'live' | 'today' | 'publish' | 'review' | 'learning' | 'lab' | 'capture';
const TABS: { id: Tab; label: string; blurb: string }[] = [
  { id: 'live', label: 'Live session', blurb: 'Talk with the cohost out loud, in real time.' },
  { id: 'today', label: 'Today', blurb: "Today's recording plan, what is waiting on you, and what there is to work with." },
  { id: 'publish', label: 'Publishing', blurb: 'Your profiles, their connected accounts, what is waiting for review and what is going out.' },
  { id: 'review', label: 'Review', blurb: 'The long shows: their segments and chapters, the Shorts and segment videos suggested from them, your own trims as revisions, and one batch approval.' },
  { id: 'learning', label: 'Learning', blurb: 'What the published Shorts and your own review say. Read only; a number is shown only when it was measured.' },
  { id: 'lab', label: 'Personality lab', blurb: 'Run the cohost through scripted moments and score the results blind.' },
  { id: 'capture', label: 'Capture test', blurb: 'Record your camera and mic as separate tracks and check they stay in sync.' },
];

/** Shown on a phone the first time it opens the studio: the engine wants a code before it will talk. */
function Pair({ onPaired }: { onPaired: () => void }) {
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <main>
      <header>
        <h1>Yapped Studio</h1>
        <p>Pair this device with your engine. The code is printed in the window where the engine is running, on the line that starts "phone:".</p>
      </header>
      <form
        className="panel"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          const failed = await pairDevice(code);
          setBusy(false);
          if (failed) setProblem(failed);
          else onPaired();
        }}
      >
        <label className="field">
          Pairing code
          <input value={code} onChange={(event) => setCode(event.target.value)} placeholder="ABCDE-12345" autoCapitalize="characters" autoCorrect="off" spellCheck={false} />
        </label>
        <div className="row">
          <button type="submit" disabled={busy || code.trim().length < 10}>
            Pair
          </button>
          {problem && <span className="error">{problem}</span>}
        </div>
      </form>
    </main>
  );
}

function Shell() {
  const [access, setAccess] = useState<'checking' | 'ok' | 'pair' | 'unreachable'>('checking');
  useEffect(() => {
    void engineAccess().then(setAccess);
  }, []);
  const [phone] = usePhone();
  const [tab, setTab] = useState<Tab>(() => (location.hash === '#review' ? 'review' : startTab(location.hash, location.search, phone)));
  const go = (next: Tab) => {
    setTab(next);
    history.replaceState(null, '', `#${next}`);
  };
  const current = TABS.find((t) => t.id === tab)!;
  if (access === 'pair') return <Pair onPaired={() => setAccess('ok')} />;
  // On a phone the live screen is the whole app: the camera, edge to edge.
  if (phone && tab === 'live') return <Live />;
  return (
    <main>
      <header>
        <h1>Yapped Studio</h1>
        <nav>
          {TABS.map((t) => (
            <button
              key={t.id}
              className={t.id === tab ? 'tab on' : 'tab'}
              onClick={() => {
                setTab(t.id);
                history.replaceState(null, '', `#${t.id}`);
              }}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <p>{current.blurb}</p>
      </header>
      {/* Live and capture open the mic or camera, so each only mounts when its tab is showing. */}
      {tab === 'live' ? <Live /> : tab === 'today' ? <Today go={go} /> : tab === 'publish' ? <Publish /> : tab === 'review' ? <Review /> : tab === 'learning' ? <Learning /> : tab === 'lab' ? <Lab /> : <CaptureTest />}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Shell />);
