import styles from './workflow-demo.module.css';

const messages = [
  { source: 'Gmail', label: 'Customer email', text: 'Could you add dark mode? I work late most nights.',
    icon: 'M3 5h18v14H3z M3 6l9 7 9-7' },
  { source: 'Slack', label: '#product', text: 'We’re testing dark mode this week. We can invite a few more people.',
    icon: 'M10 3 6 21M18 3l-4 18M4 9h17M3 15h17' },
  { source: 'Draft reply', label: 'For your review', text: 'We’re testing dark mode this week. Would you like an invite?',
    icon: 'm14 5 5 5M4 20l5-1L21 7l-5-5L4 14z' }
];

function Inbox() {
  return (
    <ol className={styles.messages}>
      {messages.map(({ source, label, text, icon }) => (
        <li key={source}>
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
            <path d={icon} />
          </svg>
          <div>
            <b>{source}</b> <small>{label}</small>
            <p>{text}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

const stages = [
  { title: 'Build', status: 'Local draft', update: 'You build a plugin to track requests like “Add dark mode”.' },
  { title: 'Share', status: 'Team catalog', update: 'You publish the plugin to your team’s marketplace.' },
  { title: 'Install', status: 'Installed', update: 'Maya installs your plugin and asks Claude Code to update the dark mode request.' }
];

function PluginSharing() {
  return (
    <div className={styles.board}>
      <div className={styles.columns}>
        {stages.map(({ title }, index) => (
          <span key={title} style={{ gridColumn: index + 1 }}>{title}</span>
        ))}
        <div className={styles.pluginCard}>
          <div>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 5h6a3 3 0 1 1 6 0h5v6a3 3 0 1 1 0 6v4h-6a3 3 0 1 0-6 0H3v-6a3 3 0 1 0 0-6z" />
            </svg>
            <b>Request board</b>
            <div className={styles.sequence} aria-hidden="true">
              {stages.map(({ status }) => <span key={status}>{status}</span>)}
            </div>
          </div>
        </div>
      </div>
      <div className={styles.sequence}>
        {stages.map(({ update }) => <p key={update}>{update}</p>)}
      </div>
    </div>
  );
}

export function WorkflowDemo({ kind }: { kind: 'bot' | 'plugin' }) {
  const bot = kind === 'bot';
  const title = bot ? 'Inbox bot' : 'Your plugin';
  return (
    <figure className={styles.demo} data-kind={kind} aria-label={`${title} example`}>
      <figcaption>
        <b>{title}</b>
        <span>{bot ? 'Every 15 min' : 'Team sharing'}</span>
        <small>Example</small>
      </figcaption>
      {bot ? <Inbox /> : <PluginSharing />}
    </figure>
  );
}
