import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App as CaptureTest } from './App';
import { Lab } from './Lab';
import { Live } from './Live';
import './styles.css';

type Tab = 'live' | 'lab' | 'capture';
const TABS: { id: Tab; label: string; blurb: string }[] = [
  { id: 'live', label: 'Live session', blurb: 'Talk with the cohost out loud, in real time.' },
  { id: 'lab', label: 'Personality lab', blurb: 'Run the cohost through scripted moments and score the results blind.' },
  { id: 'capture', label: 'Capture test', blurb: 'Record your camera and mic as separate tracks and check they stay in sync.' },
];

function Shell() {
  const [tab, setTab] = useState<Tab>(
    location.hash === '#capture' || location.search.includes('autostart') ? 'capture' : location.hash === '#lab' ? 'lab' : 'live',
  );
  const current = TABS.find((t) => t.id === tab)!;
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
      {tab === 'live' ? <Live /> : tab === 'lab' ? <Lab /> : <CaptureTest />}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Shell />);
