import { createRoot } from 'react-dom/client';
import { Watch } from './Watch';
import './watch.css';

// The watch window has nothing of the studio in it: no controls, no engine, only what viewers may see.
createRoot(document.getElementById('watch')!).render(<Watch />);
