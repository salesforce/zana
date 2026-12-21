import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { Roadmap } from './Roadmap';
import { WorkflowDemo } from './WorkflowDemo';
import styles from './why-zana.module.css';

const title = 'Why Zana? Build agentic tools for your team';
const description =
  'Zana is an agentic platform for building and sharing team tools. Reuse existing integrations and run Claude Code, Codex, and Cursor in parallel.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/why-zana/' },
  openGraph: { title, description, url: '/why-zana/', type: 'website', images: ['/opengraph-image'] },
  twitter: { card: 'summary_large_image', title, description, images: ['/opengraph-image'] }
};

const tasks = [
  { name: 'Codex', icon: 'codex', task: 'Build dark mode' },
  { name: 'Claude Code', icon: 'claude-code', task: 'Check contrast' },
  { name: 'Cursor', icon: 'cursor', task: 'Update the guide' }
];

function CustomerExample() {
  return (
    <figure className={styles.example}>
      <figcaption>
        <Image src="/zana-mark.svg" alt="" width={28} height={28} />
        Your request board
        <span>Example</span>
      </figcaption>
      <div className={styles.email}>
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
          <rect x="2" y="4" width="20" height="16" rx="3" />
          <path d="m3 6 9 7 9-7" />
        </svg>
        <div>
          <strong>Your bot flags a customer email</strong>
          <p>“Could you add dark mode?”</p>
        </div>
      </div>
      <p className={styles.parallel}>You start three agents in parallel</p>
      <ul className={styles.agents}>
        {tasks.map(({ name, icon, task }) => (
          <li key={icon}>
            <Image src={`/walkthrough/icons/${icon}.svg`} alt="" width={26} height={26}
              className={icon === 'claude-code' ? undefined : styles.mono} />
            <strong>{name}</strong>
            {task}
          </li>
        ))}
      </ul>
      <svg className={styles.branches} viewBox="0 0 300 32" preserveAspectRatio="none" aria-hidden="true">
        <path d="M50 0v5q0 11 12 11h176q12 0 12-11V0M150 0v32" />
        <circle cx="150" cy="16" r="3" />
      </svg>
      <div className={styles.review}>
        <p>Shared Project · Team review</p>
        <details>
          <summary>
            <strong>dark-mode.png</strong> v2
            <span>1 comment</span>
          </summary>
          <p><strong>Maya · Design</strong> The new theme looks good. Can we make the links a little brighter?</p>
        </details>
      </div>
    </figure>
  );
}

export default function WhyZana() {
  return (
    <div className={`wrap ${styles.page}`}>
      <header className={styles.hero}>
        <div>
          <p className="fairy-kicker"><span aria-hidden="true">✦</span> Why Zana?</p>
          <h1>Build once.<br /><span>Choose your agent.</span></h1>
          <p className={styles.lede}>
            Zana is an agentic platform anyone can build on. Turn a workflow
            into a tool your team can share without rebuilding the integrations
            for each agent.
          </p>
          <p className={styles.lede}>
            Run Claude Code, Codex, and Cursor in parallel. Switch between
            supported harnesses and models and keep using the same tools.
          </p>
          <div className={`zcc-actions ${styles.actions}`}>
            <Link className="zcc-btn zcc-btn-primary zcc-btn-lg" href="/download/">Download Zana</Link>
            <Link className="text-link" href="/walkthrough/">Take the tour <span aria-hidden="true">→</span></Link>
          </div>
          <p className={styles.note}>Free and open source · macOS and Windows</p>
        </div>
        <CustomerExample />
      </header>

      <section id="plugins" aria-labelledby="plugins-heading" className={styles.story}>
        <div>
          <p className="fairy-kicker lavender">Plugins</p>
          <h2 id="plugins-heading">Build a plugin. Share it with your team.</h2>
          <p>
            Say customer requests arrive in Gmail and your team discusses them
            in Slack. Reuse those connections in Zana and build a request board
            that brings each email and its discussion together.
          </p>
          <p>
            Publish the board to your team’s marketplace. You can ask Codex to
            add a request, and Maya can ask Claude Code to update it. You both
            use the same plugin.
          </p>
          <Link className="text-link" href="/extensions/getting-started/">Build your first plugin <span aria-hidden="true">→</span></Link>
        </div>
        <WorkflowDemo kind="plugin" />
      </section>

      <section id="bots" aria-labelledby="bots-heading" className={`${styles.story} ${styles.reverse}`}>
        <div>
          <p className="fairy-kicker">Long-running bots</p>
          <h2 id="bots-heading">Give your bot a routine</h2>
          <p>
            Connect Gmail, Slack, or your calendar. Ask a bot to check for
            customer emails every 15 minutes, find the related Slack discussion,
            and draft a reply for you to review.
          </p>
          <details className={styles.prompt}>
            <summary>See a sample prompt</summary>
            <p>“Every weekday at 9 am, check my calendar and use recent emails
              and Slack messages to brief me on my first customer call.”</p>
          </details>
        </div>
        <WorkflowDemo kind="bot" />
      </section>

      <section className={styles.choice} aria-labelledby="sharing-heading">
        <div>
          <p className="fairy-kicker gold">Shared Projects</p>
          <h2 id="sharing-heading">Review the same version</h2>
          <p>
            Publish a design or report to a shared Project in Zana Connect.
            Your team can review it while your laptop is offline. Comments stay
            with each version. Your terminal and threads keep separate permissions.
          </p>
        </div>
        <Link className="text-link" href="/docs/shared-projects/">Share a Project <span aria-hidden="true">→</span></Link>
      </section>

      <Roadmap />

      <section className={styles.choice}>
        <div>
          <h2>Already using Claude?</h2>
          <p>
            <a href="https://claude.com/changelog/claude-code-mods">Claude Code mods</a> let
            you customize Claude Code. Think of the request board in Zana as a
            supercharged Artifact. Your team can edit it directly, and agents
            like Claude Code, Codex, and Cursor can update it through the same plugin.
          </p>
        </div>
        <Link className="zcc-btn zcc-btn-ghost zcc-btn-lg" href="/docs/getting-started/">
          Set up your first Project <span aria-hidden="true">→</span>
        </Link>
      </section>
    </div>
  );
}
