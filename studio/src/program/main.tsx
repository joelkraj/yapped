import { createRoot } from 'react-dom/client';
import { Program } from './Program';
import './program.css';

// The program page has nothing of the studio in it: no engine token, no controls, no sound.
createRoot(document.getElementById('program')!).render(<Program />);
