export type WebhookSender = 'bearer' | 'github';

export type WebhookStatus = 'test' | 'queued' | 'running' | 'posting' | 'completed' | 'failed' | 'cancelled' | 'expired' | 'uncertain';

export interface WebhookReceipt {
  id: string;
  eventId: string;
  at: number;
  status: WebhookStatus;
}

export interface WebhookView {
  id: string;
  name: string;
  prompt: string;
  sender: WebhookSender;
  fields: string[];
  event: string | null;
  enabled: boolean;
  url: string;
  receipts: WebhookReceipt[];
}

export interface WebhookCreated {
  id: string;
  url: string;
  secret: string;
}
