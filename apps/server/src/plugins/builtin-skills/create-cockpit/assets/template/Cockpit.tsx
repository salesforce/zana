import { CalendarDays } from 'lucide-react';
import { useState } from 'react';
import { CalendarAgenda, calendarAgendaPresentation, type CalendarAgendaClient } from '@zana-ai/zcc-ui/calendar-agenda';
import { CockpitCanvas, CockpitStencil, type CanvasLayout } from '@zana-ai/zcc-ui/cockpit-canvas';
import { cockpitId, cockpitName } from './config.js';

const calendar: CalendarAgendaClient = {
  listSources: () => [
    { id: 'team', label: 'Team calendar' },
    { id: 'release', label: 'Release calendar' },
  ],
  async readAgenda(source, { start }) {
    const at = (hour: number, minute = 0) => {
      const date = new Date(start);
      date.setHours(hour, minute, 0, 0);
      return date.toISOString();
    };
    if (source === 'release') return { state: 'connected', items: [
      { id: 'release-review', title: 'Release readiness review', when: at(14), until: at(15), allDay: false,
        location: 'Room 3', description: 'Review open release blockers.' },
    ] };
    return { state: 'connected', items: [
      { id: 'focus', title: 'Release preparation', when: at(0), allDay: true },
      { id: 'handoff', title: 'Release handoff', when: at(9), until: at(9, 30), allDay: false,
        description: 'Confirm rollout owners and review the handoff checklist.',
        meetingHref: 'https://example.com/meeting', href: 'https://example.com/calendar' },
      { id: 'team-sync', title: 'Team sync', when: at(10), until: at(11), allDay: false, location: 'Room 3' },
    ] };
  },
};

const pendingCalendar: CalendarAgendaClient = { ...calendar, readAgenda: () => new Promise(() => undefined) };

const work = [
  { title: 'Review staging rollout', owner: 'Mira Chen', status: 'In progress' },
  { title: 'Confirm data export sign-off', owner: 'Eli Grant', status: 'Blocked' },
  { title: 'Update the handoff checklist', owner: 'Alex Morgan', status: 'In progress' },
  { title: 'Publish the support guide', owner: 'Sam Patel', status: 'Ready' },
  { title: 'Approve rollback instructions', owner: 'Eli Grant', status: 'In progress' },
  { title: 'Check dashboard alerts', owner: 'Alex Morgan', status: 'Ready' },
  { title: 'Confirm the release owner', owner: 'Mira Chen', status: 'Blocked' },
  { title: 'Update the service directory', owner: 'Sam Patel', status: 'Ready' },
];

const defaultLayout: CanvasLayout = (viewportWidth, size) => {
  const width = Math.min(1260, Math.max(260, viewportWidth - 24));
  const left = Math.round((width - 14) * .58);
  if (size === 'narrow') return [
    { id: 'summary', x: 0, y: 0, width, height: 150 },
    { id: 'agenda', x: 0, y: 164, width, height: 368 },
    { id: 'work', x: 0, y: 546, width, height: 310 },
    { id: 'milestones', x: 0, y: 870, width, height: 190 },
  ];
  return [
    { id: 'summary', x: 0, y: 0, width, height: 169 },
    { id: 'work', x: 0, y: 183, width: left, height: 310 },
    { id: 'agenda', x: left + 14, y: 183, width: width - left - 14, height: 525 },
    { id: 'milestones', x: 0, y: 507, width: left, height: 190 },
  ];
};

const styles = `
.demo-cockpit-host {
  display: flex; height: 100%; min-height: 0; min-width: 0;
  background: var(--bg-base, #f0f3f6); color: var(--text-primary, #172333);
  font: 13px/1.45 system-ui, sans-serif;
}
.demo-cockpit-host :is(h1, h2, p) { margin: 0; }
.demo-cockpit-host .demo-hero {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  border-radius: 16px; padding: clamp(12px, 3cqi, 28px); color: #fcf9ff;
  background:
    linear-gradient(#b8abed16 1px, transparent 1px) 0 0 / 30px 30px,
    linear-gradient(90deg, #b8abed16 1px, transparent 1px) 0 0 / 30px 30px,
    linear-gradient(115deg, #181528, #42336f);
}
.demo-hero h1 { font-size: clamp(23px, 5cqi, 45px); line-height: 1.08; letter-spacing: -.04em; overflow-wrap: anywhere; }
.demo-hero p { color: #dccff5; font-size: 12px; }
.demo-metrics { min-width: 92px; padding: 9px 12px; border: 1px solid #c4b3ed55; border-radius: 10px; background: #b89de225; }
.demo-metrics strong { font-size: 27px; line-height: 1; }
.demo-card {
  display: flex; flex-direction: column;
  border: 1px solid var(--border, #d5deea); border-radius: 16px;
  background: var(--bg-panel, white); box-shadow: 0 1px 3px #16263e15;
}
.demo-card > :not(.zcc-cockpit-scroll) { flex-shrink: 0; }
.demo-card h2 { font-size: 16px; margin: 0 0 3px; }
.demo-card header { padding: 14px 13px 10px; }
.demo-card p, .demo-row span { color: var(--text-muted, #536476); }
.demo-card nav { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 13px 10px; }
.demo-card nav button {
  font: inherit; color: inherit; cursor: pointer; background: var(--bg-panel, #fff);
  border: 1px solid var(--border, #d5deea); border-radius: 7px; padding: 3px 7px;
}
.demo-card nav button[aria-pressed="true"] { color: var(--accent, #075cb9); border-color: currentColor; }
.demo-card ul { list-style: none; margin: 0; padding: 0; }
.demo-loading { padding-inline: 13px; }
.demo-row {
  display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 2px 8px;
  border-top: 1px solid var(--border, #d5deea); padding: 9px 13px;
}
.demo-row strong { overflow-wrap: anywhere; }
@container cockpit-card (max-width: 360px) {
  .demo-hero { flex-wrap: wrap; align-content: center; gap: 8px; }
  .demo-card nav { padding-inline: 8px; }
  .demo-row { padding: 7px 8px; }
}
`;

export function DemoCockpit({ viewId = 'demo', loading = false }: { viewId?: string; loading?: boolean }) {
  const [filter, setFilter] = useState('All');
  return <main className="demo-cockpit-host">
    <style>{styles}</style>
    <CockpitCanvas label="Delivery canvas" storageKey={cockpitId + ':canvas:v1:' + viewId}
      defaultLayout={defaultLayout} cards={[
        { id: 'summary', title: 'Delivery summary', minWidth: 230, minHeight: 128, render: () =>
          <header className="demo-hero zcc-cockpit-panel">
            <div><p>Sample data</p><h1>{cockpitName}</h1></div>
            <div className="demo-metrics">
              {loading ? <CockpitStencil label="Loading open work count" variant="metric" /> : <strong>{work.length}</strong>}
              <p>Open work items</p>
            </div>
          </header> },
        { id: 'work', title: 'Work queue', minWidth: 250, minHeight: 210, render: () =>
          <section className="demo-card zcc-cockpit-panel" aria-label="Work queue">
            <header><h2>Work queue</h2><p>Tasks for the next release</p></header>
            <nav aria-label="Work status">
              {['All', 'In progress', 'Blocked'].map(status => <button key={status} type="button"
                aria-pressed={status === filter} onClick={() => setFilter(status)}>{status}</button>)}
            </nav>
            {loading ? <CockpitStencil label="Loading work queue" className="demo-loading" rows={4} /> :
              <ul className="zcc-cockpit-scroll" aria-label="Work queue items" tabIndex={0}>{work.filter(item => filter === 'All' || item.status === filter).map(item =>
              <li key={item.title} className="demo-row">
                <div><strong>{item.title}</strong><br /><span>{item.owner}</span></div><span>{item.status}</span>
              </li>)}</ul>}
          </section> },
        { id: 'agenda', title: 'Agenda', minWidth: 235, minHeight: 310, render: size =>
          <CalendarAgenda client={loading ? pendingCalendar : calendar} serviceName="Demo calendar" defaultSourceId="team"
            icon={<CalendarDays size={18} aria-hidden="true" />} presentation={calendarAgendaPresentation(size)} /> },
        { id: 'milestones', title: 'Milestones', minWidth: 225, minHeight: 125, render: () =>
          <section className="demo-card zcc-cockpit-panel" aria-label="Milestones">
            <header><h2>Milestones</h2><p>Next 7 days</p></header>
            <ul className="zcc-cockpit-scroll" aria-label="Milestone items" tabIndex={0}>
              <li className="demo-row"><strong>Release readiness review</strong><span>Thursday</span></li>
              <li className="demo-row"><strong>Support handoff</strong><span>Friday</span></li>
            </ul>
          </section> },
      ]} />
  </main>;
}
