import Image from 'next/image';
import styles from './roadmap.module.css';

function SharedViewExample() {
  return (
    <figure className={styles.viewDemo} aria-label="You share the Engineering View with Maya and Sam">
      <figcaption>Engineering View</figcaption>
      {['Maya', 'You', 'Sam'].map(name => (
        <div key={name} className={name === 'You' ? styles.sender : styles.recipient}>
          <svg viewBox="0 0 116 86" aria-hidden="true" fill="var(--border-strong)">
            <rect x="1" y="1" width="114" height="84" rx="9" stroke="currentColor" fill="var(--bg-input)" />
            <path d="M2 16h112M35 16v68" stroke="var(--border)" />
            <circle cx="10" cy="9" r="2" /><circle cx="17" cy="9" r="2" /><circle cx="24" cy="9" r="2" />
            <g className={styles.layout}>
              <path d="M17 28h11M17 40h11M17 52h11" stroke="var(--muted)" strokeWidth="3" strokeLinecap="round" />
              <circle cx="10" cy="28" r="3" fill="var(--accent-blue)" />
              <rect x="7" y="37" width="6" height="6" rx="1" fill="var(--accent-gold)" />
              <path d="m10 48 4 4-4 4-4-4z" fill="var(--accent-lavender)" />
              <rect x="42" y="23" width="66" height="19" rx="4" fill="var(--accent-blue)" opacity=".4" />
              <rect x="42" y="48" width="31" height="29" rx="4" fill="var(--accent-lavender)" opacity=".5" />
              <rect x="78" y="48" width="30" height="29" rx="4" fill="var(--accent-gold)" opacity=".5" />
              <path d="M48 33h26M48 56h16M84 56h16" stroke="var(--text)" strokeWidth="3" strokeLinecap="round" />
            </g>
          </svg>
          {name}
        </div>
      ))}
    </figure>
  );
}

function WorkerExample() {
  return (
    <figure className={styles.worker} aria-label="Two tasks run on the team’s remote worker overnight">
      <figcaption>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
          <rect x="2" y="3" width="20" height="8" rx="2" />
          <rect x="2" y="13" width="20" height="8" rx="2" />
          <path d="M6 7h3M6 17h3" />
        </svg>
        Team worker
        <span>Online</span>
      </figcaption>
      <div>You · Build dark mode<i /></div>
      <div>Maya · Test contrast<i /></div>
    </figure>
  );
}

function BotExample() {
  return (
    <figure className={styles.bot} aria-label="The team bot drafts a reply to a customer email for Maya to review">
      <div>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="2" y="4" width="20" height="16" rx="3" />
          <path d="m3 6 9 7 9-7" />
        </svg>
        Team inbox
      </div>
      <i />
      <div>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="6" width="18" height="15" rx="5" />
          <path d="M12 6V2M10 2h4M9 12v2m6-2v2" />
        </svg>
        Team bot
      </div>
      <i />
      <div>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m14 5 5 5M4 20l5-1L21 7l-5-5L4 14z" />
        </svg>
        Maya reviews
      </div>
    </figure>
  );
}

function ThreadExample() {
  return (
    <figure className={styles.thread} aria-label="You, Maya and Sam work with Claude in one thread">
      <div><b>You</b> Claude, add dark mode.</div>
      <div><b>Maya</b> Use brighter links.</div>
      <div><b>Sam</b> I’ll take it from here.</div>
    </figure>
  );
}

function MemoryExample() {
  return (
    <figure className={styles.memory} aria-label="Codex, Claude Code and Cursor use the same saved design decision">
      <figcaption>Use brighter links in dark mode.</figcaption>
      <svg viewBox="0 0 300 34" preserveAspectRatio="none" aria-hidden="true">
        {['M150 0V7Q150 15 142 15H58Q50 15 50 23V34', 'M150 0V34',
          'M150 0V7Q150 15 158 15H242Q250 15 250 23V34'].map(d => (
          <g key={d}>
            <path d={d} />
            <path className={styles.signal} d={d} pathLength="100" />
          </g>
        ))}
      </svg>
      <div>
        {['Codex', 'Claude Code', 'Cursor'].map(name => (
          <span key={name}>
            <Image src={`/walkthrough/icons/${name.toLowerCase().replace(' ', '-')}.svg`} alt="" width={21} height={21} />
            {name}
          </span>
        ))}
      </div>
    </figure>
  );
}

const features = [
  {
    title: 'Shareable Views',
    description: 'Give everyone the same sidebar layout, panels, and plugins with one shared View.',
    Demo: SharedViewExample
  },
  {
    title: 'Shared Remote Workers',
    description: 'Share a remote worker with your team so agents keep working when you close your laptop.',
    Demo: WorkerExample
  },
  {
    title: 'Team Bots',
    description: 'Build a bot that watches your team’s inbox and drafts replies for a teammate to review.',
    Demo: BotExample
  },
  {
    title: 'Multiplayer Threads',
    description: 'Invite a teammate into a running conversation. They can add a request or take over where you left off.',
    Demo: ThreadExample
  },
  {
    title: 'Shared Memory',
    description: 'Save a team decision once so every agent on the Project can use it in future conversations.',
    Demo: MemoryExample
  }
];

export function Roadmap() {
  return (
    <aside id="roadmap" className={styles.roadmap} aria-labelledby="roadmap-label">
      <header>
        <p id="roadmap-label" className="fairy-kicker lavender">On the roadmap</p>
        <h2>AI becomes <span>a team sport.</span></h2>
      </header>
      {features.map(({ title, description, Demo }) => (
        <article key={title}>
          <div className={styles.scene}><Demo /></div>
          <h3>{title}</h3>
          <p>{description}</p>
        </article>
      ))}
    </aside>
  );
}
