import type { ReactNode } from 'react';
import { ZanaIcon } from './icons/ZanaIcon.js';
import './conversation-welcome.css';

export function ConversationWelcome({ heading: Heading, icon }: { heading: 'h1' | 'h2'; icon?: ReactNode }) {
  return (
    <div className="conversation-welcome">
      {icon == null ? <ZanaIcon size={48} /> : <div className="conversation-welcome-icon" aria-hidden="true">{icon}</div>}
      <Heading>What shall we work on today?</Heading>
      <p>Bring a question, a rough idea, or something to get done.</p>
    </div>
  );
}
