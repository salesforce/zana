import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const endpoint = 'https://api.openai.com/v1/responses';
const send = (body, signal) => fetch(endpoint, { body: JSON.stringify(body), signal });
beforeAll(async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw Error('No network');
    }),
  );
  await import('./synthetic-transport.mjs');
});
afterAll(() => vi.unstubAllGlobals());

it('refuses other destinations and requires the HTML search fixture', async () => {
  await expect(fetch('https://invalid.example', { body: '{}' })).rejects.toThrow('unexpected network');
  await expect(send({ tools: [], input: 'HTML' })).rejects.toThrow('wrong fixture search');
  const tools = [{ type: 'web_search' }];
  await expect(send({ tools, input: 'CSS' })).rejects.toThrow('wrong fixture search');
  const result = await (await send({ tools, input: 'HTML' })).json();
  expect(result.output[0]).toEqual({ type: 'web_search_call', status: 'completed' });
  expect(result.output[1].content[0].annotations[0]).toMatchObject({
    title: 'HTML standard',
    url: 'https://html.spec.whatwg.org/',
  });
});

async function stream(...input) {
  const response = await send({ stream: true, input, model: 'fixture' });
  expect(response.headers.get('content-type')).toBe('text/event-stream');
  const messages = (await response.text()).trim().split('\n\n');
  expect(messages.pop()).toBe('data: [DONE]');
  const events = messages.map((line) => JSON.parse(line.slice('data: '.length)));
  expect(events.map((event) => event.type)).toEqual([
    'response.created',
    'response.output_item.added',
    'response.output_item.done',
    'response.completed',
  ]);
  expect(events[1].item).toEqual(events[2].item);
  expect(events[3].response).toMatchObject({
    id: events[0].response.id,
    model: 'fixture',
    output: [events[2].item],
    usage: { total_tokens: 23 },
  });
  return events[2].item;
}

it('requests a single program or search and extracts its result', async () => {
  const program = await stream({ text: 'single tag only' });
  expect(program.name).toBe('zana_program');
  expect(JSON.parse(program.arguments).code).toContain('tools.library_list');
  const search = await stream({ text: 'web_search' });
  expect(search.name).toBe('web_search');
  expect(JSON.parse(search.arguments)).toEqual({ query: 'W3C HTML standard' });
  for (const [output, expected] of [
    ['HTML standard', 'https://html.spec.whatwg.org/'],
    ['code deadbeef', 'deadbeef'],
    ['', 'missing-result'],
  ]) {
    const message = await stream({ type: 'function_call_output', output });
    expect(message.content[0].text).toBe(expected);
  }
});

it('distinguishes missing history and missing image data from successful transport', async () => {
  const repeat = { text: 'Repeat the prior' };
  const prior = { role: 'assistant', content: [{ text: 'earlier' }] };
  expect((await stream(prior, repeat)).content[0].text).toBe('earlier');
  expect((await stream(repeat)).content[0].text).toBe('missing-prior-text');
  expect((await stream({ text: 'primary color' })).content[0].text).toBe('missing-image');
  expect((await stream({ text: 'primary color', url: 'data:image/png;base64,AA' })).content[0].text).toBe(
    'green',
  );
  expect((await stream({ text: 'unknown' })).content[0].text).toBe('unexpected-context');
});

it('holds the cancellation probe until aborted', async () => {
  const controller = new AbortController();
  const pending = send({ stream: true, input: [{ text: 'alphabet' }] }, controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow('aborted');
});
