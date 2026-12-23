import { ownerAuthority, ownerCheckUrl } from './owner-authority.js';
import { MachineOfflineError } from './execution-target.js';
import type { Bot } from './model.js';

/** No desktop or tunnel is involved. The supervisor checks the actual inode and registered identity again. */
export async function checkOwnerTurn(bot: Bot, url = ownerCheckUrl, authority = ownerAuthority): Promise<void> {
  if (!bot.resident) return;
  if (bot.resident.active && authority && url && /^http:\/\/127\.0\.0\.1:\d{1,5}\/turn$/.test(url)) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ authority, projectId: bot.projectId, hostId: bot.hostId })
    }).catch(() => undefined);
    if (response?.status === 204) return;
  }
  throw new MachineOfflineError(
    'The remote service could not confirm its original Project. Check the service and checkout.'
  );
}
