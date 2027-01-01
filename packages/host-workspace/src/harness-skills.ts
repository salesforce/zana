import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { readdir, realpath } from 'node:fs/promises';
import { openContainedFile } from '@zana-ai/zcc-path-confine';
export type SkillQuery = { id?: string; query?: string; resource?: string; offset?: number };
export type SkillSource = {
  root: string;
  origin: string;
  only?: string;
  allow?: (name: string) => boolean;
};
const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/;
const digest = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32);
const max = 256 * 1024;
async function content(dir: string, file: string) {
  if (
    !file.split('/').every((p) => /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(p)) ||
    !/[.](md|txt|json|ya?ml|rst)$/i.test(file) ||
    /secret|password|credential|private[-_]?key|token/i.test(file)
  )
    throw Error();
  const opened = await openContainedFile(dir, file, { expectedRoot: dir });
  if (!opened) throw Error();
  try {
    const before = await opened.handle.stat();
    if (opened.real !== resolve(dir, file) || before.nlink !== 1 || before.size > max) throw Error();
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = await opened.handle.read(bytes, offset, bytes.length - offset, offset);
      if (!n.bytesRead) throw Error();
      offset += n.bytesRead;
    }
    const after = await opened.handle.stat();
    if (after.size !== before.size || after.ctimeMs !== before.ctimeMs || bytes.includes(0)) throw Error();
    return new TextDecoder('utf8', { fatal: true }).decode(bytes);
  } finally {
    await opened.handle.close();
  }
}
export async function skillPage(sources: SkillSource[], q: SkillQuery) {
  const offset = q.offset ?? 0;
  const rows: { id: string; name: string; origin: string; description: string; version: string }[] = [];
  const seen = new Set<string>();
  let scanned = 0,
    matched = 0;
  for (const source of sources.slice(0, 512)) {
    if ((await realpath(source.root).catch(() => null)) !== source.root) continue;
    const names = source.only
      ? [source.only]
      : (await readdir(source.root).catch(() => [] as string[])).sort();
    for (const name of names) {
      if (!namePattern.test(name) || (source.allow && !source.allow(name))) continue;
      if (++scanned > 512) break;
      const dir = join(source.root, name);
      try {
        const body = await content(dir, 'SKILL.md');
        const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body)?.[1];
        if (!header || /^\s*disable-model-invocation\s*:\s*["']?(true|yes|on|1)/im.test(header)) continue;
        const description =
          header
            .match(/^description:\s*(.*)$/m)?.[1]
            ?.trim()
            .slice(0, 240) ?? '';
        const version = digest(body);
        const id = digest(JSON.stringify([dir, source.origin, version]));
        if (seen.has(id)) continue;
        seen.add(id);
        if (q.id) {
          if (id !== q.id) continue;
          const text = q.resource ? await content(dir, q.resource) : body;
          if (offset > text.length || (offset && /^[\uDC00-\uDFFF]/.test(text.slice(offset))))
            throw Error();
          let end = Math.min(offset + 8192, text.length);
          if (end < text.length && /^[\uDC00-\uDFFF]/.test(text.slice(end))) end--;
          return {
            id,
            name,
            origin: source.origin,
            version: digest(text),
            content: text.slice(offset, end),
            nextOffset: end < text.length ? end : null,
          };
        }
        if (
          q.query &&
          !name.toLowerCase().includes(q.query.toLowerCase()) &&
          !description.toLowerCase().includes(q.query.toLowerCase())
        )
          continue;
        if (matched++ < offset) continue;
        if (rows.length >= 20) return { rows, nextOffset: offset + rows.length };
        rows.push({ id, name, origin: source.origin, version, description });
      } catch {
        continue;
      }
    }
    if (scanned > 512) break;
  }
  if (q.id) throw Error('Skill unavailable or changed');
  return { rows, nextOffset: null, truncated: scanned > 512 || sources.length > 512 };
}
