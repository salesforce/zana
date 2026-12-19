import { ArrowUp } from 'lucide-react';
import { useState } from 'react';

const dismissedKey = 'bot-home.dismissed-reply-options';

function dismissedPosts(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(dismissedKey) ?? '[]');
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string').slice(-500) : [];
  } catch { return []; }
}

export function BotReplyOptions({ postId, options, submit }: {
  postId: string;
  options: string[];
  submit: (instruction: string) => Promise<void>;
}) {
  const [dismissed, setDismissed] = useState(() => dismissedPosts().includes(postId));
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<'ready' | 'busy' | 'sent'>('ready');
  const [error, setError] = useState('');
  const drafts = options.every(label => label.startsWith('Draft '));

  function dismiss(value: boolean) {
    const ids = dismissedPosts().filter(id => id !== postId);
    if (value) ids.push(postId);
    try { localStorage.setItem(dismissedKey, JSON.stringify(ids.slice(-500))); }
    catch { /* Storage can be unavailable. Keep the current view usable. */ }
    setDismissed(value);
  }

  async function ask(instruction: string) {
    if (status !== 'ready' || !instruction.trim()) return;
    setStatus('busy');
    setError('');
    try {
      await submit(instruction.trim());
      setStatus('sent');
    } catch (cause) {
      setStatus('ready');
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  if (status === 'sent') return null;
  if (dismissed) return <div className="bot-reply-options">
    <span role="status">Dismissed · No reply sent</span>
    <button type="button" className="is-quiet" onClick={() => dismiss(false)}>Undo</button>
  </div>;
  const busy = status === 'busy';
  return <div className="bot-reply-options" role="group" aria-label="Reply options">
    <div className="bot-reply-buttons">
      {options.map(label => <button key={label} type="button" disabled={busy} onClick={() => void ask(label)}>{label}</button>)}
      <button type="button" disabled={busy} className="is-quiet" onClick={() => dismiss(true)}>Dismiss</button>
    </div>
    <form onSubmit={event => { event.preventDefault(); void ask(message); }}>
      <input aria-label="Custom instruction for this update" disabled={busy} value={message}
        placeholder={drafts ? 'Tell me what to draft…' : 'Give another instruction…'}
        onChange={event => setMessage(event.target.value)} />
      <button type="submit" aria-label="Ask in thread" disabled={busy || !message.trim()}><ArrowUp size={17} /></button>
    </form>
    <span role="status">{busy ? 'Opening reply thread…' : drafts
      ? 'Review the draft in the thread before sending.' : 'The answer will appear in this thread.'}</span>
    {error && <span role="alert">{error}</span>}
  </div>;
}
