import { fixture, session, schemaVersion, revision } from './fixture.mjs';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
export async function trial(arm, n, seed) {
  const dir = mkdtempSync(join(tmpdir(), 'zh-offline-')),
    events = [];
  let s;
  try {
    s = await session(dir, arm, seed, (e) => events.push(e), n);
    const code =
      'const result=await tools.library_list({}); const rows=typeof result==="string"?JSON.parse(result):result;return rows.reduce((sum,r)=>sum+Number(["review","performance"].every(t=>r.tags.includes(t))),0)';
    const started = performance.now();
    const answer = await s.call({
      tool: arm.startsWith('bb') ? 'codemode' : arm === 'direct' ? 'library_list' : 'zana_program',
      arguments: arm === 'direct' ? {} : { code, description: 'Count documents' },
      callId: 'initial',
    });
    const raw = answer.contentItems[0].text;
    const ms = performance.now() - started;
    let inline = false,
      recovered = false,
      pages = 0;
    if (arm === 'direct') {
      const parsed = JSON.parse(raw);
      inline = Array.isArray(parsed) && raw === JSON.stringify(s.docs);
      if (parsed.outputId) {
        let offset = 0,
          text = '';
        do {
          const p = await s.call({
            tool: 'script_output',
            arguments: { id: parsed.outputId, offset, max_bytes: 32768 },
            callId: 'p' + pages++,
          });
          const page = JSON.parse(p.contentItems[0].text);
          assert.ok(page.text.length > 0);
          text += page.text;
          offset = page.nextOffset;
        } while (offset != null && pages < 100);
        recovered = text === JSON.stringify(s.docs);
      }
    } else inline = answer.success && raw.trim().split('Output:\n').at(-1).trim() === s.expected.intersect;
    const reads = events.flatMap((e) => e.reads).length;
    assert.equal(reads, 1);
    return {
      schemaVersion,
      arm,
      n,
      seed,
      expected: s.expected.intersect,
      inline,
      recovered,
      pages,
      reads,
      ms,
      bytes: events[0].bytes,
    };
  } finally {
    await s?.resource.close();
    rmSync(dir, { force: true, recursive: true });
  }
}
if (process.argv.includes('--oracle'))
  console.log(JSON.stringify([fixture(0).expected, fixture(1).expected]));
else {
  const bb = process.env.ZANA_BB_BUNDLE;
  console.log(
    JSON.stringify({
      schemaVersion,
      revision,
      node: process.version,
      dependencies: JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
        .dependencies,
      bbDigest: bb ? createHash('sha256').update(readFileSync(bb)).digest('hex') : null,
      bb: bb ? 'local adapter' : 'SKIP missing ZANA_BB_BUNDLE',
    }),
  );
  for (let seed = 0; seed < 2; seed++)
    for (const n of [190, 500, 1873, 3500])
      for (const arm of ['direct', 'code-only', 'reduced', ...(bb ? ['bb-text', 'bb-structured'] : [])]) {
        const row = await trial(arm, n, seed);
        console.log(JSON.stringify(row));
        if (!row.inline && !row.recovered && arm !== 'bb-text') process.exitCode = 1;
      }
}
