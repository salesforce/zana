'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import windowStyles from './WorkflowAnimation.module.css';
import styles from './SquadFlowDemo.module.css';

const AGENTS = [
  {
    id: 'orchestrator', title: 'Orchestrator', task: 'Split the brief',
    icon: 'M9 3h6v5H9zM3 16h5v5H3zM16 16h5v5h-5zM12 8v4H5.5v4M12 12h6.5v4',
    detail: 'Splits one brief into two tasks and coordinates the handoff to review.'
  },
  {
    id: 'build', title: 'App builder', task: 'Build the trip finder',
    icon: 'M9 2.5h6a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2ZM10 5h4m-3 13.5h2',
    detail: 'Builds the mobile trip finder and connects the destination screen to the saved itinerary.'
  },
  {
    id: 'research', title: 'Travel researcher', task: 'Draft the Lisbon guide',
    icon: 'M20 10c0 5.5-8 10.5-8 10.5S4 15.5 4 10a8 8 0 1 1 16 0ZM14.5 10a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0Z',
    detail: 'Curates a two-day Lisbon guide with stops in Alfama and around the city’s viewpoints.'
  },
  {
    id: 'review', title: 'Reviewer', task: 'Test the mobile experience',
    icon: 'M9 4H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1h-3M9 3h6v3H9zm0 10 2 2 4-4',
    detail: 'Tests finding a trip and saving the Lisbon itinerary on a mobile viewport.'
  }
] as const;

const PHASES = [
  { at: 0, status: 'Planning', active: [0], done: [], labels: ['Planning', 'Queued', 'Queued', 'Waiting for drafts'] },
  { at: 2.25, status: 'Assigning work', active: [0], done: [], labels: ['Assigning work', 'Queued', 'Queued', 'Waiting for drafts'] },
  { at: 5.5, status: '2 agents working', active: [1, 2], done: [], labels: ['Coordinating', 'Building', 'Researching', 'Waiting for drafts'] },
  { at: 14, status: 'In review', active: [3], done: [1, 2], labels: ['Coordinating', 'Draft delivered', 'Guide delivered', 'Checking on mobile'] },
  { at: 23, status: 'Preview ready', active: [], done: [0, 1, 2, 3], labels: ['Ready to share', 'Draft delivered', 'Guide delivered', 'Review complete'] }
];

const HANDOFFS = [
  { path: 'M461 124 V132 Q461 144 445 144 H286 Q270 144 270 157 V164', to: [270, 164], from: 1, until: 3 },
  { path: 'M539 124 V132 Q539 144 555 144 H714 Q730 144 730 157 V164', to: [730, 164], from: 1, until: 3 },
  { path: 'M270 260 V269 Q270 280 286 280 H445 Q461 280 461 293 V300', to: [461, 300], from: 3, until: 4 },
  { path: 'M730 260 V269 Q730 280 714 280 H555 Q539 280 539 293 V300', to: [539, 300], from: 3, until: 4 }
] as const;

const LOOP_POINTS = [[500, 28], [270, 164], [730, 164], [500, 300]] as const;
const DURATION = 29;

function MovingArrow({ path, seconds }: { path: string; seconds: number }) {
  return (
    <path d="M-6 -3 3 0-6 3-3 0Z" className={styles.packet}>
      <animateMotion path={path} dur={`${seconds}s`} rotate="auto" repeatCount="indefinite" />
    </path>
  );
}

export function SquadFlowDemo() {
  const canvas = useRef<HTMLDivElement>(null);
  const flow = useRef<SVGSVGElement>(null);
  const elapsed = useRef(0);
  const [phase, setPhase] = useState(0);
  const [inView, setInView] = useState(false);
  const [reduceMotion, setReduceMotion] = useState<boolean | null>(null);
  const [playback, setPlayback] = useState<'automatic' | 'playing' | 'paused' | 'ended'>('automatic');
  const [inspected, setInspected] = useState<number | null>(null);
  const detailId = useId();
  const canvasId = useId();
  const current = PHASES[phase]!;
  const selection = inspected === null ? null : AGENTS[inspected];
  const canPlay = playback === 'playing' || (playback === 'automatic' && reduceMotion === false);
  const running = inView && canPlay;

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduceMotion(preference.matches);
    update();
    preference.addEventListener('change', update);
    return () => preference.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      setInView(Boolean(entry?.isIntersecting && entry.intersectionRatio >= 0.35));
    }, { threshold: 0.35 });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const graph = flow.current;
    if (running && reduceMotion === false) graph?.unpauseAnimations?.();
    else graph?.pauseAnimations?.();
    if (!running) return;

    let previous = performance.now();
    let visiblePhase = -1;
    let frame: number;
    const tick = (now: number) => {
      const delta = Math.min(90, Math.max(0, now - previous));
      previous = now;
      elapsed.current = Math.min(DURATION, elapsed.current + delta / 1000);
      const nextPhase = PHASES.reduce((current, entry, index) => elapsed.current >= entry.at ? index : current, 0);
      if (nextPhase !== visiblePhase) {
        visiblePhase = nextPhase;
        setPhase(nextPhase);
      }
      if (elapsed.current >= DURATION) setPlayback('ended');
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [running, reduceMotion]);

  function togglePlayback() {
    if (playback === 'ended') {
      elapsed.current = 0;
      flow.current?.setCurrentTime?.(0);
      setPhase(0);
    }
    setPlayback(canPlay ? 'paused' : 'playing');
  }

  function dismissDetails(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') setInspected(null);
  }

  return (
    <section className={`${windowStyles.stage} ${styles.demo}`} data-visual-side="left" id="squad-flow" aria-labelledby="squad-flow-heading">
      <header className={`${windowStyles.copy} ${styles.heading}`}>
        <h3 id="squad-flow-heading">See a Squad <span>at work.</span></h3>
        <p>Follow the orchestrator as it hands out the Atlas Weekends brief and brings both drafts together for review.</p>
      </header>
      <div className={`${windowStyles.visual} ${styles.visual}`}>
        <div className={`${windowStyles.appWindow} ${styles.app}`} onKeyDown={dismissDetails}>
          <div className={styles.titlebar} aria-hidden="true">
            <span className={`${windowStyles.windowLights} ${styles.windowLights}`}><i /><i /><i /></span>
          </div>
          <div className={styles.sidebar} aria-hidden="true" />
          <div className={styles.workspace}>
            <div className={styles.appbar}>
              <span className={styles.project}>Atlas Weekends <small>/ Travel Squad</small></span>
              <span className={styles.status} data-complete={phase === PHASES.length - 1}>{current.status}</span>
            </div>
            <div id={canvasId} className={styles.canvas} ref={canvas}>
              <div className={styles.graph}>
                <svg ref={flow} className={styles.edges} viewBox="0 0 1000 424" preserveAspectRatio="none" aria-hidden="true">
                  {HANDOFFS.map(({ path, to, from, until }) => {
                    const active = phase >= from && phase < until;
                    return (
                      <g key={path} className={styles.handoff} data-active={active} data-complete={phase >= until}>
                        <path d={path} className={styles.rail} />
                        <path d="M-5-6 0 0 5-6Z" transform={`translate(${to.join(' ')})`} className={styles.arrowhead} />
                        {active && reduceMotion === false && <MovingArrow path={path} seconds={2.6} />}
                      </g>
                    );
                  })}
                  {LOOP_POINTS.map(([x, y], i) => {
                    if (!current.active.includes(i)) return null;
                    const path = `M${x + 43},${y} C${x + 25},${y - 25} ${x + 86},${y - 25} ${x + 68},${y}`;
                    return (
                      <g key={i} className={styles.loop}>
                        <path d={path} className={styles.rail} />
                        {reduceMotion === false && <MovingArrow path={path} seconds={1.8} />}
                      </g>
                    );
                  })}
                </svg>
                {AGENTS.map((agent, i) => (
                  <button
                    key={agent.id}
                    type="button"
                    className={styles.agent}
                    data-role={agent.id}
                    data-status={current.active.includes(i) ? 'active' : current.done.includes(i) ? 'complete' : 'waiting'}
                    aria-controls={detailId}
                    aria-expanded={inspected === i}
                    onClick={() => setInspected(inspected === i ? null : i)}
                  >
                    <span className={styles.icon}>
                      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                        <path d={agent.icon} strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" />
                      </svg>
                    </span>
                    <span><strong>{agent.title}</strong><span className={styles.task}>{agent.task}</span></span>
                    <span className={styles.agentStatus}>{current.labels[i]}</span>
                  </button>
                ))}
              </div>
            </div>
            <p className={styles.detail} id={detailId} hidden={!selection}>
              {selection && <><strong>{selection.title}.</strong> {selection.detail}</>}
            </p>
          </div>
        </div>
      </div>
      <button type="button" className={windowStyles.playback} aria-controls={canvasId} onClick={togglePlayback}>
        {playback === 'ended' ? 'Replay' : canPlay ? 'Pause' : playback === 'paused' ? 'Resume' : 'Play'}
      </button>
    </section>
  );
}
