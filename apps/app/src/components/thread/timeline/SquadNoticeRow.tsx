import { Inbox, MessageCircleQuestion, TriangleAlert } from 'lucide-react';
import type { SquadNotice } from '@zana-ai/zcc-domain/thread-runtime';
import { describeSquadNotice } from './squad-notice.js';

const icons = { 'coordinator-question': MessageCircleQuestion, 'delivery-failed': TriangleAlert, 'human-input': Inbox };

export function SquadNoticeRow({ id, notice, original }: { id: string; notice: SquadNotice; original: string }) {
  const { badge, title, detail } = describeSquadNotice(notice);
  const Icon = icons[notice.kind];
  return (
    <article className="thread-timeline-row thread-squad-report thread-squad-notice" data-row-id={id}
      data-testid="thread-squad-notice" aria-label={`Squad · ${badge}`}>
      <span className="thread-squad-icon"><Icon size={17} aria-hidden="true" /></span>
      <div className="thread-squad-body">
        <div className="thread-squad-meta">
          Squad <span className="thread-squad-state" data-state={badge}>{badge}</span>
        </div>
        <strong data-thread-search-content="">{title}</strong>
        <div className="thread-squad-detail" data-thread-search-content="">{detail}</div>
        <details><summary>Original message</summary><pre>{original}</pre></details>
      </div>
    </article>
  );
}
