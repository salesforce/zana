import type { SquadNotice } from '@zana-ai/zcc-domain/thread-runtime';

export function describeSquadNotice(notice: SquadNotice) {
  switch (notice.kind) {
    case 'coordinator-question':
      return { badge: 'For coordinator', title: notice.question, detail: `Worker question · ${notice.workUnitId}` };
    case 'delivery-failed':
      return {
        badge: 'Delivery failed',
        title: `${notice.count === 1 ? 'One assignment' : `${notice.count} assignments`} couldn’t reach a worker`,
        detail: notice.count === 1 ? 'The assignment is ready to try again.' : 'The assignments are ready to try again.'
      };
    case 'human-input':
      return { badge: 'Needs you', title: 'A worker needs your input', detail: `Check your Inbox for the question about ${notice.workUnitId}.` };
  }
}
