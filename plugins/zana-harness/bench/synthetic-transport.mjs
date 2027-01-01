// Offline protocol fixture. Only prepended to a private copy of the child by native.mjs.
globalThis.fetch = async (url, init) => {
  const b = JSON.parse(init.body);
  if (String(url) !== 'https://api.openai.com/v1/responses') throw Error('unexpected network destination');
  if (!b.stream) {
    if (b.tools[0]?.type !== 'web_search' || !b.input.includes('HTML')) throw Error('wrong fixture search');
    return Response.json({
      status: 'completed',
      usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
      output: [
        { type: 'web_search_call', status: 'completed' },
        {
          type: 'message',
          role: 'assistant',
          content: [
            {
              type: 'output_text',
              text: 'Fixture HTML',
              annotations: [
                { type: 'url_citation', url: 'https://html.spec.whatwg.org/', title: 'HTML standard' },
              ],
            },
          ],
        },
      ],
    });
  }
  const last = b.input.at(-1);
  const data = JSON.stringify(last);

  let responseText, call;
  if (last.type === 'function_call_output') {
    if (data.includes('HTML standard')) responseText = 'https://html.spec.whatwg.org/';
    else responseText = data.match(/\b[a-f0-9]{8}\b/)?.[0] ?? 'missing-result';
  } else if (data.includes('single tag only'))
    call = ['zana_program', { code: 'return (await tools.library_list({}))[0].tags[0]' }];
  else if (data.includes('Repeat the prior'))
    responseText =
      b.input.filter((i) => i.role === 'assistant').at(-1)?.content[0]?.text ?? 'missing-prior-text';
  else if (data.includes('primary color'))
    responseText = data.includes('data:image/png;base64,') ? 'green' : 'missing-image';
  else if (data.includes('web_search')) call = ['web_search', { query: 'W3C HTML standard' }];
  else if (data.includes('alphabet'))
    return new Promise((_, reject) =>
      init.signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }),
    );
  else responseText = 'unexpected-context';
  const id = 'fxt_' + Math.random().toString(36).slice(2);
  const item = call
    ? {
        type: 'function_call',
        id,
        call_id: 'call_' + id,
        name: call[0],
        arguments: JSON.stringify(call[1]),
        status: 'completed',
      }
    : {
        type: 'message',
        id,
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: responseText, annotations: [] }],
      };
  const response = {
    id: 'resp_' + id,
    model: b.model,
    status: 'completed',
    output: [item],
    usage: { input_tokens: 18, output_tokens: 5, total_tokens: 23 },
  };
  return new Response(
    [
      { type: 'response.created', response: { id: response.id } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response },
    ]
      .map((row) => 'data: ' + JSON.stringify(row) + '\n\n')
      .join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );
};
