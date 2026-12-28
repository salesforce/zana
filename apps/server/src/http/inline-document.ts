import type { ServerResponse } from 'node:http';

// srcdoc inherits the renderer's script policy. Give previews a separate,
// opaque document instead. No generated content goes through the HTTP server.
// A transferred port belongs to this document, unlike a WindowProxy that
// survives navigation. Only the embedding parent receives the other end.
export const INLINE_DOCUMENT = `<!doctype html><meta charset="utf-8">
<script>
if (parent !== window) {
  const channel = new MessageChannel();
  channel.port1.onmessage = ({data}) => {
    channel.port1.close();
    if (typeof data !== 'string') return;
    document.open();
    document.write(data);
    document.close();
  };
  parent.postMessage({type:'preview-document-ready', token:location.hash.slice(1)}, '*', [channel.port2]);
}
</script>`;

export function sendInlineDocument(response: ServerResponse, head: boolean): void {
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "sandbox allow-scripts allow-forms; frame-ancestors 'self'; default-src 'none'; script-src 'unsafe-inline' data: blob: https:; style-src 'unsafe-inline' data: https:; img-src data: blob: https:; media-src data: blob: https:; font-src data: https:; connect-src https: wss:; form-action 'none'",
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin'
  });
  response.end(head ? undefined : INLINE_DOCUMENT);
}
