import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DOCS } from '../../../../website/scripts/sync-docs.mjs';
import {
  CATALOG_SCHEMA_VERSION, GUIDE_REPOSITORY, MAX_CATALOG_BYTES, MAX_GUIDE_SECTIONS, MAX_SECTION_CHARS
} from './catalog-limits.mjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const bundledPath = fileURLToPath(new URL('./catalog.generated.json', import.meta.url));
const helpDirectory = 'docs/help';
const publicGuides = [
  { slug: 'history', title: 'Conversation history', source: 'docs/conversation-history.md' },
  { slug: 'bots', title: 'Bots', source: 'plugins/bots/PLUGIN_OVERVIEW.md' },
  { slug: 'slack', title: 'Using Zana in Slack', source: 'docs/slack-user-guide.md', plugin: 'slack-bridge-2ff2' },
  ...DOCS.map(doc => ({ ...doc, source: doc.source ?? `website/content/docs/${doc.slug}.md` }))
];

function sources(repoRoot) {
  const directory = join(repoRoot, helpDirectory);
  const discovered = existsSync(directory)
    ? readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isFile() && /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(entry.name))
      .map(entry => entry.name).sort()
      .map(name => ({ slug: `help-${basename(name, '.md')}`, source: `${helpDirectory}/${name}` }))
    : [];
  return [...publicGuides, ...discovered];
}

function readGuide(repoRoot, source) {
  const path = realpathSync(join(repoRoot, source));
  const confined = relative(realpathSync(repoRoot), path);
  if (isAbsolute(confined) || confined.split(/[/\\]/).includes('..')) {
    throw new Error(`Guide source is outside the repository: ${source}`);
  }
  return readFileSync(path, 'utf8').trim();
}

/** Keep headings inside fenced examples as body text. */
function sections(doc, fallback) {
  const result = [];
  const anchors = new Set();
  let section = { title: fallback, body: [] };
  let fence;
  for (const line of doc.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker && !fence) fence = marker[1];
    else if (marker && fence && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
      fence = undefined;
      section.body.push(line);
      continue;
    }
    const heading = !fence && /^ {0,3}(#{1,6}) +(.+?) *#* *$/.exec(line);
    if (!heading) {
      section.body.push(line);
      continue;
    }
    if (section.body.join('\n').trim()) result.push(section);
    const title = heading[2];
    // Drop inline tags and allow only fragment characters in each text segment.
    const slug = title.toLowerCase().split(/<[^<>]+>/)
      .map(part => part.replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, ''))
      .join('').replace(/ /g, '-');
    let anchor = slug;
    for (let suffix = 1; anchors.has(anchor); suffix++) anchor = `${slug}-${suffix}`;
    anchors.add(anchor);
    section = { title, anchor: heading[1] === '#' && result.length === 0 ? undefined : anchor, body: [] };
  }
  if (section.body.join('\n').trim()) result.push(section);
  return result;
}

function entriesFor(repoRoot, guide, ref) {
  const doc = readGuide(repoRoot, guide.source);
  const title = guide.title ?? /^# (.+)$/m.exec(doc)?.[1]?.trim();
  if (!title) throw new Error(`Add a Markdown title to ${guide.source}.`);
  const url = `${GUIDE_REPOSITORY}${ref}/${guide.source}`;
  const entries = [];
  for (const section of sections(doc, title)) {
    if (guide.plugin === 'slack-bridge-2ff2' && section.title === 'Try it now in the sandbox') continue;
    const text = section.body.join('\n').trim();
    for (let start = 0; start < text.length; start += MAX_SECTION_CHARS) {
      const sectionTitle = start ? `${section.title} (continued)` : section.title;
      const entry = {
        id: `${guide.slug}-${entries.length + 1}`,
        guide: title,
        title: sectionTitle,
        text: text.slice(start, start + MAX_SECTION_CHARS),
        url: section.anchor ? `${url}#${encodeURIComponent(section.anchor)}` : url,
        ...(guide.plugin ? { plugin: guide.plugin } : {})
      };
      if ([entry.id, entry.guide, entry.title].some(value => value.length > 160) || entry.url.length > 500) {
        throw new Error(`Guide section title or link is too long in ${guide.source}: ${section.title}`);
      }
      entries.push(entry);
    }
  }
  return entries;
}

export function buildCatalog({ repoRoot = root, sourceRef } = {}) {
  const { version } = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  if (sourceRef && !/^[a-f0-9]{40}$/.test(sourceRef)) throw new Error('A published catalog needs a full source commit SHA.');
  const guides = sources(repoRoot);
  const entries = guides.flatMap(guide => entriesFor(repoRoot, guide, sourceRef ?? `v${version}`));
  if (!entries.length || entries.length > MAX_GUIDE_SECTIONS || new Set(entries.map(entry => entry.id)).size !== entries.length) {
    throw new Error('Invalid guide catalog section count or duplicate IDs.');
  }
  const serialized = JSON.stringify({
    schemaVersion: CATALOG_SCHEMA_VERSION, version, ...(sourceRef ? { sourceRef } : {}), entries
  }, null, 2) + '\n';
  if (Buffer.byteLength(serialized) > MAX_CATALOG_BYTES) throw new Error('Guide catalog exceeds its size limit.');
  return serialized;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: {
    check: { type: 'boolean' },
    output: { type: 'string' },
    'source-ref': { type: 'string' }
  } });
  const serialized = buildCatalog({ sourceRef: values['source-ref'] });
  if (!values.check) writeFileSync(values.output ?? bundledPath, serialized);
}
