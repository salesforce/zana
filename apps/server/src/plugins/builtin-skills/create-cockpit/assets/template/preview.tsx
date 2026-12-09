import { createRoot } from 'react-dom/client';
import { DemoCockpit } from './Cockpit.js';
import { cockpitName } from './config.js';

document.title = cockpitName;
createRoot(document.getElementById('root')!).render(<DemoCockpit />);
