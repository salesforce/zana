import { ArrowUp } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';

export type BotReplySource = { sourceSeq: number; text?: string; question?: string };
export type BotReplyDraftSource = BotReplySource & { text: string };

export function BotReplyDraft({ source, text, onChange, onSend, onCreated, onSource }: {
  source: BotReplyDraftSource;
  text: string;
  onChange: (text: string) => void;
  onSend: (text: string) => Promise<string>;
  onCreated: (id: string) => void;
  onSource: () => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const pending = useRef(false);
  useEffect(() => { input.current?.focus(); }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = text.trim();
    if (!message || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      onCreated(await onSend(message));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <section className="bot-reply-draft" aria-label="Thread draft">
    <div className="bot-reply-source">
      <button type="button" onClick={onSource}>Jump to source message</button>
      {source.question && <p className="bot-reply-question">You asked “{source.question}”</p>}
      <blockquote>{source.text}</blockquote>
    </div>
    <form onSubmit={event => void submit(event)} className="bot-reply-composer">
      {error && <p role="alert">{error}</p>}
      <div className="bot-reply-field">
        <textarea ref={input} aria-label="Reply in thread" placeholder="Reply in thread" rows={2}
          value={text} disabled={busy} onChange={event => onChange(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} />
        <button type="submit" aria-label="Send to thread" disabled={busy || !text.trim()}>
          <ArrowUp size={17} aria-hidden="true" />
        </button>
      </div>
    </form>
  </section>;
}
