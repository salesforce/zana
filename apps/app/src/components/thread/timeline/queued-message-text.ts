import type { SquadNotice } from '@zana-ai/zcc-domain/thread-runtime';
import { describeSquadNotice } from './squad-notice.js';
import { parseSquadReport } from './squad-report.js';
import { queuedPeerPreview } from './peer-message.js';

function textPartsFromUnknown(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value] : [];
  if (!Array.isArray(value)) return [];
  return value.flatMap((part) => {
    if (!part || typeof part !== 'object') return [];
    if ((part as { type?: unknown }).type === 'text' && typeof (part as { text?: unknown }).text === 'string') {
      return [(part as { text: string }).text];
    }
    return [];
  });
}

export function queuedMessageTextFromUnknown(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const record = value as { content?: unknown; input?: unknown };
  const fromContent = textPartsFromUnknown(record.content);
  if (fromContent.length > 0) return fromContent.join('\n').trim();
  return textPartsFromUnknown(record.input).join('\n').trim();
}

export function nextTurnItemText(row: { payload?: string; input?: unknown }): string {
  if (typeof row.payload === 'string') {
    try {
      return queuedMessageTextFromUnknown(JSON.parse(row.payload) as unknown);
    } catch {
      return '';
    }
  }
  return queuedMessageTextFromUnknown({ input: row.input });
}

function flatten(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function queuedMessagePreview(text: string, senderThreadId: string | null = null, notice?: SquadNotice): string {
  if (senderThreadId) return queuedPeerPreview(text, senderThreadId, flatten) ?? flatten(text);
  if (notice) {
    const { badge, title, detail } = describeSquadNotice(notice);
    return flatten(`Squad · ${badge} · ${notice.kind === 'human-input' ? detail : title}`);
  }
  const report = parseSquadReport(text);
  if (report) return ['Squad report', report.status, report.title, report.duration ?? report.question].filter(Boolean).join(' · ');
  return flatten(text);
}
