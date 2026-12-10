import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DemoCockpit } from './Cockpit.js';
import { cockpitName } from './config.js';

document.title = cockpitName;

function Preview() {
  const [loading, setLoading] = useState(() => new URLSearchParams(location.search).has('loading'));
  return <div style={{ display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr)', height: '100%' }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', font: '13px system-ui' }}>
      <span>Sample data</span>
      <button type="button" onClick={() => setLoading(current => !current)}>
        {loading ? 'Show loaded view' : 'Show loading view'}
      </button>
    </div>
    <DemoCockpit loading={loading} />
  </div>;
}

createRoot(document.getElementById('root')!).render(<Preview />);
