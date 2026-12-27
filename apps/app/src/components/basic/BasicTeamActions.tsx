import { useEffect, useRef, useState } from 'react';
import { Bot, Repeat2, Users, X } from 'lucide-react';
import { botRef, botRefKey, useProfileBotDirectory } from '../../lib/profile-bots.js';
import { getScopedProjectId } from '../../lib/windowScope.js';

/** Human-editable suggestions. Only the normal composer can submit them. */
export function BasicTeamActions({ owner, name, insert }: { owner: string; name: string; insert(text: string): void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const choices = useRef<HTMLDivElement>(null);
  const { bots } = useProfileBotDirectory();
  const scope = getScopedProjectId();
  const others = bots.filter(bot => bot.contributorId === owner && bot.name !== name && (!scope || bot.projectId === scope));
  const choosing = open && others.length > 0;
  useEffect(() => {
    if (choosing) choices.current?.querySelector('button')?.focus();
  }, [choosing]);
  function cancel() {
    setOpen(false);
    trigger.current?.focus();
  }
  return <div className="basic-team-suggestions" onKeyDown={event => {
    if (choosing && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  }}>
    <button type="button" onClick={() => insert('Create a weekly routine for the following task. Confirm the schedule with me before saving it.\n\n')}>
      <Repeat2 size={14} aria-hidden />Make recurring
    </button>
    {!!others.length && <button type="button" ref={trigger} aria-expanded={choosing} onClick={() => setOpen(!choosing)}>
      <Users size={14} aria-hidden />Ask a teammate
    </button>}
    {choosing && <div className="basic-team-choices" ref={choices} role="group" aria-label="Ask a teammate">
      <span>Choose a bot to draft a separate message.</span>
      <div>
        {others.map(bot => <button key={botRefKey(botRef(bot))} type="button" onClick={() => {
          setOpen(false);
          insert('Ask ' + bot.name + ' for input and bring their reply back here. Share only the following request:\n\n');
        }}><Bot size={15} aria-hidden />{bot.name}</button>)}
      </div>
      <button type="button" className="basic-team-cancel" aria-label="Cancel teammate selection" onClick={cancel}>
        <X size={15} aria-hidden />
      </button>
    </div>}
  </div>;
}
