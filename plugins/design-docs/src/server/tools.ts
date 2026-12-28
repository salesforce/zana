import type { PluginAgentToolContext, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { DOC_STATUSES, type DocActor } from '../shared/contract.js';
import {
  addFromTemplate,
  commentDoc,
  createDoc,
  listDocs,
  readDoc,
  readTemplate,
  updateDoc,
  writeDoc,
  type OperationContext
} from './operations.js';
import type { KitReader } from './pages.js';
import type { ProjectLister } from './project-guard.js';
import type { ProjectNames } from './project-names.js';
import type { RenderReports } from './render-reports.js';
import { AGENT_FALLBACK_LABEL, CLI_AGENT_LABEL, type DesignDocStore } from './store.js';

const docRef = {
  type: 'string',
  description: 'Design doc id (dd_…) or slug, as shown by design_doc_list or the instructions catalog.'
} as const;

export const TOOL_NAMES = [
  'design_doc_templates_list',
  'design_doc_template_read',
  'design_doc_add_from_template',
  'design_doc_list',
  'design_doc_read',
  'design_doc_create',
  'design_doc_write',
  'design_doc_update',
  'design_doc_comment'
] as const;

export interface ToolDeps {
  store: DesignDocStore;
  changed(docId: string): void;
  actorFor(threadId: string): Promise<DocActor>;
  turnEvents?: ZccPluginApi['sdk']['threads']['events'];
  projects?: ProjectNames;
  /** Registered projects; a named projectId is verified against it (fail closed). */
  listProjects?: ProjectLister;
  kit?: KitReader;
  reports?: RenderReports;
}

/**
 * Thread titles are fetched once a thread has one. Until then (and when the
 * lookup fails) the label is "Agent", which is never cached or stored over a
 * real title. An id with no thread row is a terminal session: no link.
 */
export function createActorResolver(
  getThread: (threadId: string) => Promise<{ title?: string | null; titleFallback?: string | null } | null>,
  maxEntries = 200
): (threadId: string) => Promise<DocActor> {
  const cache = new Map<string, string>();
  return async (threadId) => {
    const cached = cache.get(threadId);
    if (cached) return { kind: 'agent', label: cached, threadId };
    let thread;
    try {
      thread = await getThread(threadId);
    } catch {
      return { kind: 'agent', label: AGENT_FALLBACK_LABEL, threadId };
    }
    if (!thread) return { kind: 'agent', label: CLI_AGENT_LABEL, threadId: null };
    const title = (thread.title || thread.titleFallback || '').trim();
    if (!title) return { kind: 'agent', label: AGENT_FALLBACK_LABEL, threadId };
    if (cache.size >= maxEntries) cache.delete(cache.keys().next().value as string);
    cache.set(threadId, title);
    return { kind: 'agent', label: title, threadId };
  };
}

// Never infer a turn from a time window or a thread title. Older providers
// with no start event keep their individual revision history.
export async function currentTurn(events: ToolDeps['turnEvents'], threadId: string) {
  if (!events || !threadId) return;
  try {
    const [event] = await events.list({ threadId, types: ['turn/started','turn/completed','turn/failed','system/thread/interrupted'], order: 'desc', limit: 1 });
    if (event?.type !== 'turn/started' || !Number.isSafeInteger(event.seq)) return;
    return JSON.stringify([threadId, event.seq]);
  } catch { return; }
}

export function registerDesignDocTools(zcc: Pick<ZccPluginApi, 'agents'>, deps: ToolDeps): void {
  const context = async (ctx: PluginAgentToolContext): Promise<OperationContext> => {
    await deps.projects?.refresh();
    return {
      store: deps.store,
      changed: deps.changed,
      projectId: ctx.projectId || null,
      listProjects: deps.listProjects,
      projectName: (projectId) => deps.projects?.name(projectId) ?? null,
      kit: deps.kit,
      reports: deps.reports
    };
  };

  zcc.agents.registerTool({
    name: 'design_doc_templates_list',
    description: 'List available personal Design Docs templates. Call before design_doc_create when choosing a template.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    presentation: { label: { pending: 'Listing templates', completed: 'Listed templates' }, icon: { glyph: 'Files' } },
    execute: async () => deps.store.listTemplates().map(({ id, label, description, files, entryPath }) => ({ key: id, label, description, files: files.map((file) => file.path), entryPath }))
  });

  zcc.agents.registerTool({
    name: 'design_doc_template_read',
    description: 'Read a template\'s full files by key from design_doc_templates_list. base64 files are marked encoding "base64".',
    parameters: { type: 'object', properties: { key: { type: 'string', description: 'Template key.' } }, required: ['key'], additionalProperties: false },
    presentation: { label: { pending: 'Reading template', completed: 'Read template' }, icon: { glyph: 'Files' } },
    execute: async (input, ctx) => readTemplate(await context(ctx), input)
  });

  zcc.agents.registerTool({
    name: 'design_doc_add_from_template',
    description:
      'Add a template\'s files to an EXISTING design doc ({{title}} and {{summary}} are filled in; they default to the doc\'s own). ' +
      'Never overwrites: a file whose path already exists is added under a numbered name (README-2.md) and links between the added files are updated. Returns the added paths.',
    parameters: {
      type: 'object',
      properties: {
        docId: docRef,
        templateKey: { type: 'string', description: 'Template key returned by design_doc_templates_list.' },
        title: { type: 'string', description: 'Value for {{title}}; defaults to the doc title.' },
        summary: { type: 'string', description: 'Value for {{summary}}; defaults to the doc summary.' }
      },
      required: ['docId', 'templateKey'],
      additionalProperties: false
    },
    presentation: { label: { pending: 'Adding template files', completed: 'Added template files' }, icon: { glyph: 'File' } },
    execute: async (input, ctx) => addFromTemplate(await context(ctx), input, await deps.actorFor(ctx.threadId))
  });

  zcc.agents.registerTool({
    name: 'design_doc_list',
    description:
      'List design documents (specs, RFCs, ADRs, product docs) that the user keeps in the Design Docs plugin. ' +
      'Defaults to active docs of the current project plus global docs. Use query to search titles, summaries, tags and file contents.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Free-text search.' },
        status: {
          type: 'string',
          enum: ['active', 'all', ...DOC_STATUSES],
          description: 'active (default) hides archived docs.'
        },
        scope: { type: 'string', enum: ['project', 'all'], description: 'project (default) or every project.' },
        limit: { type: 'integer', minimum: 1, maximum: 200 }
      },
      additionalProperties: false
    },
    presentation: { label: { pending: 'Listing design docs', completed: 'Listed design docs' }, icon: { glyph: 'Search' } },
    execute: async (input, ctx) => listDocs(await context(ctx), input)
  });

  zcc.agents.registerTool({
    name: 'design_doc_read',
    description:
      'Read a design doc. A design doc is a small project of files (markdown, mermaid .mmd diagrams, HTML mockups, code, images). ' +
      'Without path: returns the manifest (files with revisions, open review comments), the doc\'s AGENTS.md when it has one (instructions for working on this doc: follow them), and the entry file. ' +
      'With path: returns that file and its revision. includeAll=true returns every text file at once. ' +
      'For an HTML page it also says which files the page uses that the doc lacks, what previews block, and, ' +
      'from the last time the panel ran it, script errors and comments whose quote the page no longer shows. ' +
      'Always read before editing, and treat open comments as review feedback to address.',
    parameters: {
      type: 'object',
      properties: {
        doc: docRef,
        path: { type: 'string', description: 'File path inside the doc, e.g. README.md or diagrams/flow.mmd.' },
        includeAll: { type: 'boolean', description: 'Return all text files (bounded) instead of just the entry file.' }
      },
      required: ['doc'],
      additionalProperties: false
    },
    presentation: { label: { pending: 'Reading design doc', completed: 'Read design doc' }, icon: { glyph: 'FileText' } },
    execute: async (input, ctx) => readDoc(await context(ctx), input)
  });

  zcc.agents.registerTool({
    name: 'design_doc_create',
    description:
      'Create a new design doc the user can review in the Design Docs panel. Pass files to write your own content, ' +
      'or a template returned by design_doc_templates_list. The doc belongs to the current project unless global=true or projectId names another registered project (give the id; a wrong id returns the valid ones). ' +
      'Write rich GitHub-flavoured markdown: headings, tables, task lists, ```mermaid diagrams and $math$ all render. ' +
      'Put larger diagrams in .mmd files and UI mockups in self-contained .html files (inline CSS and JS; nothing loads from a CDN). ' +
      'For a web page or site that will publish to GitHub Pages, start from the report or html-design template, or link zcc-kit/site.css and zcc-kit/site.js (see the design-docs skill).',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Human title, e.g. "Offline sync for mobile".' },
        summary: { type: 'string', description: 'One or two sentences shown in lists.' },
        template: { type: 'string', description: 'Template key returned by design_doc_templates_list; starter files when files is omitted.' },
        tags: { type: 'array', items: { type: 'string' } },
        status: { type: 'string', enum: [...DOC_STATUSES] },
        global: { type: 'boolean', description: 'Make the doc visible to every project. Not with projectId.' },
        projectId: { type: 'string', description: 'Create the doc in this registered project instead of the current one. Not with global.' },
        files: {
          type: 'array',
          description: 'Initial files. Include a README.md (a written doc) or an index.html (a site) as the entry point.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
              encoding: { type: 'string', enum: ['utf8', 'base64'], description: 'base64 only for images and fonts.' }
            },
            required: ['path', 'content'],
            additionalProperties: false
          }
        },
        entryPath: { type: 'string', description: 'File shown first when the doc opens; defaults to README.md, else index.html.' }
      },
      required: ['title'],
      additionalProperties: false
    },
    presentation: { label: { pending: 'Creating design doc', completed: 'Created design doc' }, icon: { glyph: 'File' } },
    execute: async (input, ctx) => createDoc(await context(ctx), input, await deps.actorFor(ctx.threadId))
  });

  zcc.agents.registerTool({
    name: 'design_doc_write',
    description:
      'Change one file in a design doc. Pass exactly one of: edits (exact-match find/replace, preferred for changes), ' +
      'content (whole file; creates the file if it does not exist), delete=true, or renameTo. ' +
      'Pass baseRevision and baseFileId (the revision and identity you last read) so you never overwrite a concurrent edit or replacement by the user; ' +
      'on a conflict, re-read the file and reapply. Every write is kept in history and appears live in the panel. ' +
      'Writing an HTML page returns a page check: missing files and blocked resources to fix.',
    parameters: {
      type: 'object',
      properties: {
        doc: docRef,
        path: { type: 'string', description: 'File path inside the doc. New folders are created implicitly.' },
        edits: {
          type: 'array',
          description: 'Applied in order. oldText must match exactly once unless replaceAll is set.',
          items: {
            type: 'object',
            properties: {
              oldText: { type: 'string' },
              newText: { type: 'string' },
              replaceAll: { type: 'boolean' }
            },
            required: ['oldText', 'newText'],
            additionalProperties: false
          }
        },
        content: { type: 'string', description: 'Full new file content.' },
        encoding: { type: 'string', enum: ['utf8', 'base64'], description: 'base64 only for images and fonts.' },
        delete: { type: 'boolean' },
        renameTo: { type: 'string' },
        baseRevision: { type: 'integer', minimum: 0, description: 'Revision you read; 0 asserts the file is new.' },
        baseFileId: { type: ['string', 'null'], description: 'File identity you read; null asserts the file is absent. Use with baseRevision.' },
        note: { type: 'string', description: 'Short change note shown in history.' }
      },
      required: ['doc', 'path'],
      additionalProperties: false
    },
    presentation: { label: { pending: 'Editing design doc', completed: 'Edited design doc' }, icon: { glyph: 'EditFile' } },
    execute: async (input, ctx) => {
      const [op, actor, turn] = await Promise.all([context(ctx), deps.actorFor(ctx.threadId), currentTurn(deps.turnEvents, ctx.threadId)]);
      return deps.store.withTurn(turn, () => writeDoc(op, input, actor));
    }
  });

  zcc.agents.registerTool({
    name: 'design_doc_update',
    description:
      'Update design doc metadata: title, summary, status (draft → review → approved → implemented, or archived), tags, the entry file, ' +
      'alternativeTo (the doc this one is a competing proposal to, so it nests under it in the doc list), ' +
      'or move it: projectId (a registered project) or global=true (visible to every project), never both. ' +
      'When paired, pass expectedHead from design_doc_read. On conflict, re-read and review the replacement before updating.',
    parameters: {
      type: 'object',
      properties: {
        doc: docRef,
        title: { type: 'string' },
        summary: { type: 'string' },
        status: { type: 'string', enum: [...DOC_STATUSES] },
        tags: { type: 'array', items: { type: 'string' }, description: 'Replaces the tag list.' },
        entryPath: { type: 'string', description: 'File shown first when the doc opens.' },
        alternativeTo: {
          type: 'string',
          description: 'Id or slug of the doc this one is an alternative to. Empty string detaches it. One level deep: point at the original doc, not another alternative.'
        },
        projectId: { type: 'string', description: 'Move the doc to this registered project. Not with global.' },
        global: { type: 'boolean', description: 'Move the doc to global (every project). Not with projectId.' },
        expectedHead: { type: ['string', 'null'], description: 'Head observed by design_doc_read; null asserts no head exists. Required when paired.' }
      },
      required: ['doc'],
      additionalProperties: false
    },
    presentation: { label: { pending: 'Updating design doc', completed: 'Updated design doc' }, icon: { glyph: 'EditFile' } },
    execute: async (input, ctx) => updateDoc(await context(ctx), input, await deps.actorFor(ctx.threadId))
  });

  zcc.agents.registerTool({
    name: 'design_doc_comment',
    description:
      'Leave a review comment on a design doc (optionally anchored to a file and an exact quoted passage), ' +
      'reply in an existing comment\'s thread (replyTo), or resolve / reopen one by id. Pass at most one of ' +
      'replyTo, resolve or reopen. Once your edits address a comment, resolve it with body saying what changed.',
    parameters: {
      type: 'object',
      properties: {
        doc: docRef,
        body: {
          type: 'string',
          description: 'Comment text (markdown). For a proposed edit, anchor a unique source quote and end the body with a fenced suggestion block containing its replacement. Required for a new comment or replyTo; with resolve or reopen, posted as a reply.'
        },
        path: { type: 'string', description: 'File a new comment is about.' },
        quote: {
          type: 'string',
          description: 'Exact passage of that file a new comment refers to; the panel highlights it. For an HTML page, quote the text as the page shows it, not its markup.'
        },
        replyTo: { type: 'string', description: 'Comment id to reply to (keeps its status).' },
        resolve: { type: 'string', description: 'Comment id to mark resolved.' },
        reopen: { type: 'string', description: 'Comment id to reopen.' }
      },
      required: ['doc'],
      additionalProperties: false
    },
    presentation: {
      label: { pending: 'Commenting on design doc', completed: 'Commented on design doc' },
      icon: { glyph: 'ListTodo' }
    },
    execute: async (input, ctx) => commentDoc(await context(ctx), input, await deps.actorFor(ctx.threadId))
  });
}
