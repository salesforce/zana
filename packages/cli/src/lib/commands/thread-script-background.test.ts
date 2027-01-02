import { expect, it } from 'vitest';
import { runCli } from '../run-cli.js';

it('lists and stops only a selected program by its stable job ID', async () => {
  const itemId = 'job:efe7b96b-fc47-42d9-bf22-6fb192ddf785';
  let running = [{ itemId, taskType: 'local_script', description: 'Collect project results' }];
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push(url.pathname);
    if (url.pathname.endsWith('/timeline')) {
      expect(url.searchParams.get('summaryOnly')).toBe('true');
      return Response.json({ activeBackgroundCommands: running });
    }
    expect(url.pathname).toBe('/api/v1/threads/thread-a/background/stop');
    expect(JSON.parse(String(init?.body))).toEqual({ itemIds: [itemId] });
    running = [];
    return Response.json({ ok: true, stopped: [itemId], requested: [] });
  };
  const cmd = ['node', 'zcc', 'thread', 'background'];
  const listed = await runCli([...cmd, 'list', 'thread-a'], { fetchImpl });
  expect(listed.stdout).toContain(`${itemId}\tlocal_script\tCollect project results`);
  const stopped = await runCli([...cmd, 'stop', 'thread-a', itemId], { fetchImpl });
  expect(stopped.exitCode).toBe(0);
  expect(requests.filter((x) => x.endsWith('/stop'))).toEqual(['/api/v1/threads/thread-a/background/stop']);
});

it('marks forced background stop explicitly and refuses to widen an item-targeted request', async () => {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push(`${init?.method} ${url.pathname}${url.search}`);
    return Response.json({ ok: true });
  };
  const cmd = ['node', 'zcc', 'thread', 'background', 'stop', 'thread-a'];
  expect((await runCli([...cmd, '--force'], { fetchImpl })).exitCode).toBe(0);
  expect((await runCli([...cmd, 'job:abc', '--force'], { fetchImpl })).exitCode).toBe(2);
  expect(requests).toEqual(['POST /api/v1/threads/thread-a/stop?includeBackground=1']);
});
