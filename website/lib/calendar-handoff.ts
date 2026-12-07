import { buildSessionCookieValue, verifySessionCookie } from './auth';

// The browser must independently sign in to the Zana account that requested the connector.
// The URL carries a short-lived signature, never a Zana credential or a Google grant.
export const calendarTicketPattern = /^\d{13}\.[\w-]{43}$/;

export function makeCalendarTicket(userId: string) {
  const expires = Date.now() + 10 * 60_000;
  const signed = buildSessionCookieValue('calendar-handoff:' + userId + ':' + expires);
  return expires + signed.slice(signed.lastIndexOf('.'));
}

export function matchesCalendarTicket(ticket: string, userId: string) {
  if (!calendarTicketPattern.test(ticket)) return false;
  const [expires, signature] = ticket.split('.');
  if (Number(expires) <= Date.now()) return false;
  const message = 'calendar-handoff:' + userId + ':' + expires;
  return verifySessionCookie(message + '.' + signature) === message;
}
