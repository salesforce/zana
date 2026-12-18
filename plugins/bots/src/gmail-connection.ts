// The destination belongs to the connector. Never take a URL or plugin ID from a routine answer.
export const GMAIL_CONNECTOR = 'enterprise-integrations';
export const GMAIL_ROUTE = 'google-workspace';

export type GmailConnection = { routineId: string; state: 'unavailable' | 'reconnect' };
