import type { Notify } from '../contracts.js';

export function slack(url: string, transport = fetch): Notify {
  if (!/^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(url)) throw new Error('Invalid notification destination');
  return async (id, state) => {
    const response = await transport(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: `Zana remote work ${id}: ${state}. Open your private console for details.` })
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error('Delivery unconfirmed');
  };
}
