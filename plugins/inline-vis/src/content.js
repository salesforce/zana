import { inlineLocalAssets } from './assets.js';
import { MAX_HTML_CHARS, previewContentUrl, previewKindForFile } from './preview.js';

const encoder = new TextEncoder();
const media = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|mp[34]|webm|ogg|wav|woff2?|ttf|css|m?js)$/i;

export async function loadPreview(thread, file, source, signal) {
  async function read(path) {
    const response = await fetch(previewContentUrl(thread, path, source), { credentials: 'same-origin', signal });
    if (!response.ok) {
      const error = new Error(response.status === 404 ? 'File not found' : 'HTTP ' + response.status);
      error.status = response.status;
      throw error;
    }
    const body = await response.json();
    if (typeof body.content !== 'string' || body.truncated) throw new Error('Incomplete file');
    return body;
  }
  const body = await read(file);
  if (body.encoding && body.encoding !== 'utf8') throw new Error('Expected UTF-8 text');
  if (!body.content.trim()) throw new Error('File is empty');
  if (encoder.encode(body.content).length > MAX_HTML_CHARS) throw new Error('File is larger than 5 MiB');
  if (previewKindForFile(file) === 'markdown') return { content: body.content, raw: body.content };
  // Keep the sandbox away from authenticated routes. Only include presentation
  // assets, never arbitrary files named by a page (e.g. .env or source maps).
  const content = await inlineLocalAssets(body.content, {
    file,
    async read(path) {
      if (signal.aborted || !media.test(path) || path.split('/').some(part => part.startsWith('.'))) return null;
      const asset = await read(path);
      const bytes = asset.encoding === 'base64'
        ? Uint8Array.from(atob(asset.content), char => char.charCodeAt(0))
        : encoder.encode(asset.content);
      return { bytes, mimeType: asset.contentType ?? (/\.svg$/i.test(path) ? 'image/svg+xml' : null) };
    }
  });
  return { content, raw: body.content };
}
