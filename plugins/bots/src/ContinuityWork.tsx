import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { Section } from './BotSection.js';
import { ConfirmChange, machineName, stamp, type Continuity } from './ContinuityPanel.js';
import type { ContinuityView } from './continuity-types.js';

type Item = ContinuityView['items'][number];
type Request = NonNullable<ContinuityView['pending']>;
const kinds = { message: 'Message', assignment: 'Read-only assignment', reminder: 'Reminder' };
const statuses = { queued: 'Queued', claimed: 'Starting', dispatched: 'In progress', completed: 'Completed',
  review: 'Needs review', cancelled: 'Cancelled' };
const activity = {
  activated: 'Failover activated', paused: 'Automation paused', resumed: 'Automation resumed',
  transfer_requested: 'Transfer requested', transfer_cancelled: 'Transfer cancelled', released: 'Ownership released',
  acquired: 'Ownership acquired', revoked: 'Device revoked', retired: 'Returned to laptop only',
  policy_changed: 'Return policy changed', return_requested: 'Automatic return requested',
  profile_updated: 'Profile updated', hold: 'Work held for review', resolve: 'Work verified', cancel: 'Request cancelled'
};
const eventName = (kind: string) => Object.hasOwn(activity, kind) ? activity[kind as keyof typeof activity] : kind.replace(/[-_]/g, ' ');

function Pending({ request, state, enabled }: { request: Request; state: Continuity; enabled: boolean }) {
  const { requestId, message, kind, topicId, path, runAt } = request;
  return <div className="bt-inset">
    <strong>Delivery unconfirmed</strong>
    <p>Check the work history before retrying. Zana reuses this request ID so the same work cannot start twice.</p>
    <p className="bt-sub">{kinds[kind]} · {topicId ? 'Original topic' : 'Home'}{runAt && <> · {stamp(runAt)}</>}</p>
    <p className="bt-c-copy">{message}</p>
    {path && <p><code>{path}</code></p>}
    <div className="bt-c-actions">
      <button type="button" className="bt-btn is-primary" disabled={!enabled} onClick={() => void state.control({
        action: 'submit', requestId, kind, message, ...(topicId && { topicId }), ...(path && { path }), ...(runAt && { runAt })
      })}>Retry same request</button>
      {state.view?.pending ? <ConfirmChange state={state} command={{ action: 'clearPending' }}
        label="Review unconfirmed request" confirm="Clear reviewed request">
        <p>Clearing the request does not stop existing work. Sending it as a new request could repeat it.</p>
      </ConfirmChange> : <button type="button" className="bt-btn is-sm" disabled={!state.canChange}
        onClick={state.discardRetry}>Dismiss local retry</button>}
    </div>
  </div>;
}

function Composer({ state, topicId, overview, visible }: { state: Continuity; topicId?: string; overview: boolean; visible: boolean }) {
  const [kind, setKind] = useState<Request['kind']>(overview ? 'message' : 'assignment');
  const [text, setText] = useState('');
  const [file, setFile] = useState('');
  const [time, setTime] = useState('');
  const [error, setError] = useState('');
  const writing = useRef(false);
  const submitted = useRef<string | undefined>(undefined);
  const view = state.view;
  const enabled = visible && state.canChange && !!view?.activated && !view.paused && !view.drainingTo && view.phase === 'active';
  const update = () => { setError(''); state.setFeedback(''); };
  const reset = () => { setText(''); setFile(''); setTime(''); };
  // An uncertain request has its own saved payload. Never leave its original
  // text in the editor where it could be submitted again with a fresh ID.
  useEffect(() => {
    if (state.retry && state.retry.requestId === submitted.current) reset();
  }, [state.retry?.requestId]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!enabled || !text.trim() || writing.current || state.retry) return;
    const path = kind === 'assignment' ? file.trim() : '';
    const runAt = time && kind !== 'message' ? new Date(time).getTime() : undefined;
    if (path && (!/^([\w-][\w .-]*\/)*[\w-][\w .-]*\.(txt|md|log|json)$/i.test(path)
      || /(?:^|[\W_])(?:secrets?|credentials?|auth|passwords?|passwd|tokens?|vault|keys?|config|keychain|private|env|session|cookies?|identity|id_rsa|id_ed25519)(?:$|[\W_])/i.test(path))) {
      setError('Choose a relative path to an approved .txt, .md, .json or .log file in the Project.');
      return;
    }
    if ((kind === 'reminder' || runAt !== undefined) && (!runAt || runAt <= Date.now())) {
      setError('Choose a date and time in the future.');
      return;
    }
    writing.current = true;
    submitted.current = crypto.randomUUID();
    try {
      const accepted = await state.control({ action: 'submit', kind, message: text.trim(), requestId: submitted.current,
        ...(runAt && { runAt }), ...(path && { path }), ...(topicId && { topicId }) });
      if (accepted) reset();
    } finally { writing.current = false; }
  }
  if (!visible && state.retry) return null;
  const label = overview ? 'Ask Zana' : 'New shared request';
  return <Section label={label}>
    {state.retry ? <Pending key={state.retry.requestId} state={state} enabled={enabled} request={state.retry} /> :
      <form className="bt-form settings-field" aria-label={label} onSubmit={event => void submit(event)}>
        {!overview && <div className="bt-form-row"><span>Request type</span>
          <PopoverPicklist ariaLabel="Request type" className="bt-picker" value={kind} disabled={state.busy}
            options={(Object.keys(kinds) as Request['kind'][]).map(value => ({ value, label: kinds[value] }))}
            onChange={value => { setKind(value); update(); }} />
        </div>}
        <div className="bt-inset">
          <label>{kind === 'reminder' ? 'Reminder text' : kind === 'assignment' ? 'Assignment' : 'Message'}
            <textarea className="bt-c-text bt-c-message" rows={3} maxLength={4000} value={text} disabled={state.busy}
              onChange={event => { setText(event.target.value); update(); }}
              placeholder={kind === 'reminder' ? 'Review the release report' : 'What should Zana check?'} />
          </label>
          <p className="bt-sub">{topicId ? 'This topic' : 'Home'} · {kind === 'reminder' ? 'Display-only reminder. No model call.'
            : 'Text only. No agent tools, shell commands or external actions.'}</p>
        </div>
        {kind === 'assignment' && <label className="bt-form-row">
          <span>Project file <span className="bt-sub">Optional · One approved text file up to 16 KiB, read only</span></span>
          <input type="text" aria-label="Project file" maxLength={512} placeholder="reports/status.txt" value={file}
            disabled={state.busy} onChange={event => { setFile(event.target.value); update(); }} />
        </label>}
        {kind !== 'message' && <label className="bt-form-row">
          <span>Run at<span className="bt-sub">{kind === 'assignment' && 'Optional · '}{Intl.DateTimeFormat().resolvedOptions().timeZone}</span></span>
          <input type="datetime-local" aria-label="Run at" value={time} disabled={state.busy} required={kind === 'reminder'}
            onChange={event => { setTime(event.target.value); update(); }} />
        </label>}
        {error && <p role="alert">{error}</p>}
        <div className="bt-form-footer">
          {!enabled && !state.busy && <span className="bt-sub bt-c-submit">Your draft stays here. {view?.paused
            ? 'Resume automation to submit it.' : 'Wait for a verified connection before submitting.'}</span>}
          <button type="submit" className="bt-btn is-primary" disabled={!enabled || !text.trim() || (kind === 'reminder' && !time)}>
            {kind === 'message' ? 'Send message' : kind === 'reminder' ? 'Schedule reminder' : time ? 'Schedule assignment' : 'Send assignment'}
          </button>
        </div>
      </form>}
  </Section>;
}

function WorkRow({ item, view, state }: { item: Item; view: ContinuityView; state: Continuity }) {
  const [evidence, setEvidence] = useState('');
  const review = item.status === 'review';
  const pending = item.status === 'queued' || item.status === 'claimed' || item.status === 'dispatched';
  return <details className="bt-c-ledger">
    <summary className="bt-row">
      <span className="bt-grow"><span className="bt-row-title">{item.title}</span>
        <span className="bt-sub">{item.deviceId && machineName(view, item.deviceId) + ' · '}
          {item.runAt && item.status === 'queued' ? <>Due {stamp(item.runAt)}</> : stamp(item.updatedAt)}</span>
        {pending && item.reason && <span className="bt-sub">{item.reason}</span>}
      </span>
      <span className="bt-chip" data-tone={review || pending && item.reason ? 'attention' : item.status === 'completed' ? 'live' : undefined}>
        {statuses[item.status]}
      </span>
      <ChevronRight className="bt-c-arrow" aria-hidden="true" size={15} />
    </summary>
    <div className="bt-inset">
      {item.message && <p className="bt-c-copy">{item.message}</p>}
      {item.result && <p className="bt-c-copy"><strong>Result</strong><br />{item.result}</p>}
      {!pending && item.reason && <p>{item.reason}</p>}
      {review && <p>Check the original work and its destination. Zana won’t run it again automatically.</p>}
      {view.role === 'controller' && (review || item.status === 'queued') && <>
        {review && <label className="bt-c-evidence">How did you verify completion?
          <textarea className="bt-c-text" rows={2} maxLength={500} value={evidence} disabled={state.busy}
            onChange={event => setEvidence(event.target.value)} />
        </label>}
        <div className="bt-c-actions">
          {review && <ConfirmChange state={state} disabled={!evidence.trim()}
            command={{ action: 'resolve', workId: item.id, evidence: evidence.trim() }}
            label="Mark as verified" confirm="Confirm completion">
            <p>Record this outcome as complete without running the work again.</p>
          </ConfirmChange>}
          <ConfirmChange state={state} danger command={{ action: 'cancel', workId: item.id }}
            label="Cancel request" confirm="Confirm cancellation">
            <p>Remove this request from queued work. This cannot undo an action that may already have completed.</p>
          </ConfirmChange>
        </div>
      </>}
    </div>
  </details>;
}

type Filter = 'all' | 'open' | 'review' | 'done';

export function ContinuityWork({ state, topicId, overview = false, visible }: { state: Continuity; topicId?: string; overview?: boolean; visible: boolean }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [limit, setLimit] = useState(8);
  const view = state.view;
  if (!view || !state.managed || view.retired) return null;
  const items = view.items.filter(item => {
    if (filter === 'all') return true;
    if (filter === 'review') return item.status === 'review';
    const done = item.status === 'completed' || item.status === 'cancelled';
    return filter === 'done' ? done : !done;
  });
  const reviewCount = view.items.filter(item => item.status === 'review').length;
  return <div className="bt-continuity">
    {view.role === 'controller' && <Composer state={state} topicId={topicId} overview={overview} visible={visible} />}
    {!overview && visible && <>
      <Section label="Work across machines" action={
        <PopoverPicklist ariaLabel="Work status" value={filter} options={[
          { value: 'all', label: 'All work' }, { value: 'open', label: 'Outstanding' },
          { value: 'review', label: 'Needs review (' + reviewCount + ')' }, { value: 'done', label: 'Closed' }
        ]} onChange={value => { setFilter(value); setLimit(8); }} />
      }>
        {reviewCount > 0 && filter !== 'review' && <div className="bt-row">
          <span className="bt-grow">{reviewCount} {reviewCount === 1 ? 'request needs' : 'requests need'} review.</span>
          <button type="button" className="bt-btn is-sm" onClick={() => setFilter('review')}>Review work</button>
        </div>}
        {!items.length && <p className="bt-empty-line">{view.items.length ? 'No work matches this filter.' : 'No shared work yet.'}</p>}
        {items.slice(0, limit).map(item => <WorkRow key={item.id} item={item} view={view} state={state} />)}
        {items.length > limit && <button className="bt-row" type="button" onClick={() => setLimit(n => n + 8)}>Show more work</button>}
      </Section>
      <Section label="Ownership history">
        {!view.events.length && <p className="bt-empty-line">No ownership changes yet.</p>}
        {view.events.map((event, i) => <div className="bt-row" key={i}>
          <span className="bt-grow">{eventName(event.kind)}{event.deviceId && ' · ' + machineName(view, event.deviceId)}</span>
          <span className="bt-sub">{stamp(event.at)}</span>
        </div>)}
      </Section>
    </>}
  </div>;
}
