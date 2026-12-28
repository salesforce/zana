import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { browseGuides, GUIDE_REPOSITORY, guideMarkdown, type HelperGuide } from './catalog.js';
import { helpCatalog } from './bundled-catalog.js';
import { buildCatalog } from './generate-catalog.mjs';

it('builds an offline catalog from the existing published guides', () => {
  const catalog = JSON.parse(buildCatalog());
  expect(catalog.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ guide: 'Using Zana Command Center' }),
    expect.objectContaining({ guide: 'Start using Squads' }),
    expect.objectContaining({ guide: 'Using Zana on multiple machines' })
  ]));
});

it('automatically discovers a new help guide and cites the exact published source', () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'zana-helper-guides-'));
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const prefix = `${GUIDE_REPOSITORY}v${helpCatalog.version}/`;
  try {
    const paths = new Set(helpCatalog.entries.map(entry => entry.url.slice(prefix.length).split('#')[0]!));
    for (const path of ['package.json', ...paths]) {
      const destination = join(repoRoot, path);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(join(root, path), destination);
    }
    const path = 'docs/help/example-feature.md';
    mkdirSync(join(repoRoot, 'docs/help'), { recursive: true });
    writeFileSync(join(repoRoot, path), '# Example feature\n\n## Configure <em>it</em>\n\nOpen chartreuseflux.\n\n```sh\n## Inside a command\n```\n');
    writeFileSync(join(repoRoot, 'docs/private-audit.md'), '# Private audit\n\nChartreuseflux audit details.');
    const sourceRef = 'a'.repeat(40);
    const catalog = JSON.parse(buildCatalog({ repoRoot, sourceRef })) as { entries: HelperGuide[] };
    const results = browseGuides(catalog.entries, 'chartreuseflux');
    expect(results).toEqual([
      expect.objectContaining({ guide: 'Example feature', title: 'Configure <em>it</em>', url: `${GUIDE_REPOSITORY}${sourceRef}/${path}#configure-it` })
    ]);
    expect(results[0]?.text).toContain('## Inside a command');
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

it('finds help for the supported first-run, scheduling, and provider questions', () => {
  expect(browseGuides(helpCatalog.entries, 'How do I add a project?').slice(0, 4))
    .toEqual(expect.arrayContaining([expect.objectContaining({ guide: 'Getting started', title: '2. Add a project' })]));
  expect(browseGuides(helpCatalog.entries, 'How do I schedule a task?').slice(0, 4))
    .toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Scheduler' })]));
  expect(browseGuides(helpCatalog.entries, 'Which provider does my bot use?').slice(0, 4))
    .toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Choose a bot provider' })]));
  expect(browseGuides(helpCatalog.entries, 'notarealfeature')).toEqual([]);
  expect(browseGuides(helpCatalog.entries, '')).toHaveLength(helpCatalog.entries.length);
  expect(new Set(helpCatalog.entries.map(row => row.id)).size).toBe(helpCatalog.entries.length);
});

it('resolves inline guide links at the matching ref and keeps public site and external URLs', () => {
  const ref = `v${helpCatalog.version}`;
  const prefix = `${GUIDE_REPOSITORY}${ref}/docs/`;
  const guide = helpCatalog.entries.find(entry => entry.text.includes('(remote-conversation-presentation.md)'))!;
  expect(guideMarkdown(guide.text, guide.url)).toContain(`[remote presentation support](${prefix}remote-conversation-presentation.md)`);
  const source = `${prefix}slack-user-guide.md#old-heading`;
  expect(guideMarkdown([
    '[Another file](./slackbot-app.md#setup "Slack setup")',
    '[Same file](#another-heading)',
    '[Install](/download)',
    '[GitHub](https://github.com/salesforce/zana)',
    '[Network link](//example.test/help)',
    '[Escaped path](folder\\help.md)'
  ].join('\n'), source)).toBe([
    `[Another file](${prefix}slackbot-app.md#setup "Slack setup")`,
    `[Same file](${prefix}slack-user-guide.md#another-heading)`,
    '[Install](https://zana-ide.com/download)',
    '[GitHub](https://github.com/salesforce/zana)',
    '[Network link](//example.test/help)',
    '[Escaped path](folder\\help.md)'
  ].join('\n'));
});

it('is generated first on install', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'));
  // cmd.exe skips everything after `||` once the left side succeeds, so the generator cannot follow `|| true`.
  expect(scripts.prepare).toMatch(/^node plugins\/bots\/src\/helper\/generate-catalog\.mjs && /);
});
