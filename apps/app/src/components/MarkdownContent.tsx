import { Children, createContext, isValidElement, memo, useCallback, useContext, useMemo, useState, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type ExtraProps } from 'react-markdown';
import type { ProjectFileScope } from '@zana-ai/zcc-desktop-contract';
import { DEEP_LINK_KNOWN_SCHEMES, parseDeepLink } from '@zana-ai/zcc-desktop-contract';
import { openDeepLink } from '../plugins/plugin-deep-links.js';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { remarkMathWithPrices } from './markdown/remark-math.js';
import rehypeKatex from 'rehype-katex';
import 'highlight.js/styles/github-dark.css';
import 'katex/dist/katex.min.css';
import { MermaidDiagram } from './MermaidDiagram.js';
import { DocumentImage } from './DocumentImage.js';
import { extractMermaid } from './markdown-mermaid.js';
import { unwrapBareFence } from '../lib/markdown.js';
import { parseFrontMatter, type ParsedFrontMatter } from '@zana-ai/zcc-extension-sdk/helpers';
import { highlightForPath } from '../lib/highlightCode.js';
import { useBooleanPreference } from '../lib/use-boolean-preference.js';
import {
  REWRITE_LOCALHOST_LINKS_DEFAULT,
  REWRITE_LOCALHOST_LINKS_STORAGE_KEY,
  rewriteLocalhostLinkHref
} from '../lib/localhost-link-rewrite-preference.js';
import { handleHttpLinkClick } from '../lib/in-app-browser-link-preference.js';
import { parseInlineFileCodePath, resolveThreadFilePreviewPath } from './markdown-local-file.js';
import { encodeDriveLinkDestinations } from './markdown-drive-links.js';
import { classifyMarkdownFileTarget } from './markdown-file-target.js';
import { MarkdownFileLink, UnavailableMarkdownFileLink } from './MarkdownFileLink.js';
import { parseThreadMentionHref, remarkThreadMentions } from './markdown-thread-mentions.js';
import { getThreadRoutePath } from '../lib/route-paths.js';
import { conversationImageSrc } from '../lib/prompt-attachments.js';
import { ThreadDisplayedImage } from './thread/timeline/ThreadDisplayedImage.js';
import {
  collectMarkdownLightboxItems,
  transformMarkdownMediaUrl
} from './thread/timeline/thread-inline-images.js';
import { ThreadImageLightbox } from './thread/timeline/ThreadImageLightbox.js';
import { mergeLightboxItems } from './thread/timeline/thread-image-lightbox.js';
import {
  highlightMarkdownCode,
  languageFromMarkdownClassName
} from './markdown-code-highlight.js';
import { isOversizedText, LargeTextPreview } from './LargeTextPreview.js';
import { CodeBlockWithCopy, fencedCodeText } from './FencedCodeBlock.js';

// Stable component types keep asynchronous link resolution and folder selection
// alive when streaming text, timeline hints, or display preferences change.
const MarkdownLinkScope = createContext<{
  threadId?: string;
  projectId?: string | null;
  filePathHints?: readonly string[];
  exportable: boolean;
  hostname?: string;
  rewriteLocalhost: boolean;
  documentLinks?: boolean;
  fileLinksAsAnchors?: boolean;
  onTaskChange?: (bodyOffset: number, checked: boolean) => void;
}>({ exportable: false, rewriteLocalhost: REWRITE_LOCALHOST_LINKS_DEFAULT });

const isPluginLink = (href: string | undefined) =>
  parseDeepLink(href, { acceptSchemes: DEEP_LINK_KNOWN_SCHEMES }).ok;

function PluginLink({ href, children, title }: { href: string; children: ReactNode; title?: string }) {
  const [unavailable, setUnavailable] = useState(false);
  return <>
    <a href={href} title={title} onClick={(event) => {
      event.preventDefault();
      void openDeepLink(href).then(result => setUnavailable(!result.ok));
    }}>{children}</a>
    {unavailable && <span role="status"> This plugin link is unavailable here.</span>}
  </>;
}

function MarkdownAnchor({ node: _node, ...props }: ComponentPropsWithoutRef<'a'> & { node?: unknown }) {
  const { threadId, projectId, filePathHints, hostname, rewriteLocalhost, documentLinks, fileLinksAsAnchors } = useContext(MarkdownLinkScope);
  if (props.href && isPluginLink(props.href)) return <PluginLink href={props.href} title={props.title}>{props.children}</PluginLink>;
  if (documentLinks) return <a {...props} />;
  const mentionId = parseThreadMentionHref(props.href);
  if (mentionId) {
    return <a className="thread-mention-pill" href={getThreadRoutePath(mentionId, projectId ?? undefined)}>{props.children}</a>;
  }
  const localTarget = classifyMarkdownFileTarget(props.href);
  if (localTarget?.kind === 'file' && fileLinksAsAnchors && !threadId) return <a {...props} />;
  if (localTarget) {
    if (localTarget.kind === 'file' && threadId) {
      return (
        <MarkdownFileLink token={localTarget.path} lineNumber={localTarget.lineNumber} href={props.href} title={props.title ?? localTarget.path} threadId={threadId} projectId={projectId} hints={filePathHints} link>
          {props.children}
        </MarkdownFileLink>
      );
    }
    return (
      <UnavailableMarkdownFileLink message={localTarget.kind === 'invalid'
        ? localTarget.message : 'Open this file link from a thread to preview it.'}>
        {props.children}
      </UnavailableMarkdownFileLink>
    );
  }
  const href = rewriteLocalhostLinkHref({ currentHostname: hostname, enabled: rewriteLocalhost, href: props.href });
  return <a {...props} href={href} target="_blank" rel="noreferrer" onClick={(event) => {
    if (!href || event.shiftKey || event.altKey) return;
    if (handleHttpLinkClick(href, { event, ownerId: threadId })) event.preventDefault();
  }} />;
}

function MarkdownInlineCode(props: ComponentPropsWithoutRef<'code'>) {
  const { threadId, projectId, filePathHints, exportable } = useContext(MarkdownLinkScope);
  const className = typeof props.className === 'string' ? props.className : '';
  const fenced = /(^|\s)language-/.test(className) || /(^|\s)hljs(\s|$)/.test(className);
  const token = inlineCodeText(props.children);
  const rawPath = !fenced && !exportable && threadId ? parseInlineFileCodePath(token) : null;
  if (rawPath && threadId) {
    const previewPath = resolveThreadFilePreviewPath(token, filePathHints);
    return <MarkdownFileLink token={rawPath} title={previewPath ?? rawPath} threadId={threadId} projectId={projectId} hints={filePathHints}>
      {props.children}
    </MarkdownFileLink>;
  }
  return <code className={className || undefined}>{props.children}</code>;
}

function MarkdownListItem({ node, ...props }: ComponentPropsWithoutRef<'li'> & ExtraProps) {
  return <li {...props} data-task-start={node?.position?.start.offset} />;
}

function MarkdownTaskInput({ node: _node, ...props }: ComponentPropsWithoutRef<'input'> & ExtraProps) {
  const { onTaskChange } = useContext(MarkdownLinkScope);
  return <input {...props}
    disabled={!onTaskChange || props.type !== 'checkbox'}
    aria-label={props.type === 'checkbox' ? 'Toggle checklist item' : undefined}
    onChange={event => {
      const start = event.currentTarget.closest('li[data-task-start]')?.getAttribute('data-task-start');
      if (start !== null && start !== undefined) onTaskChange?.(Number(start), event.currentTarget.checked);
    }} />;
}

/**
 * Shared markdown / doc rendering for the inbox.
 *
 * Extracted so the live detail pane and the PDF export render through the
 * *same* pipeline — react-markdown + remark-gfm + highlight.js (LRU-cached), with
 * ```mermaid fences promoted to diagrams and recognized source files syntax
 * highlighted. Keeping one renderer is the whole point: a second markdown
 * path would drift from what the user sees on screen.
 */

/**
 * @param mermaidTheme  Forwarded to embedded mermaid diagrams. The PDF export
 *   passes 'default' (light) so diagrams print light regardless of app theme;
 *   the live panel omits it and follows the app theme.
 * @param exportable  Mount the per-diagram export/copy toolbar. The live panel
 *   passes true; the PDF-export path leaves it off so the headless snapshot
 *   (which counts `data-mermaid-state` nodes) is unchanged.
 * @param copyableCode  Pin a "Copy code" button to fenced code blocks. On by
 *   default; the PDF export turns it off so the button isn't printed.
 */
type MdNode = { type: string; value?: string; children?: MdNode[] };

type HastNode = {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

const AUTO_DIRECTION_TAGS = new Set(['p', 'li', 'blockquote', 'th', 'td', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

function hasProse(node: HastNode): boolean {
  if (node.type === 'text') return Boolean(node.value?.trim());
  return node.tagName !== 'pre' && (node.children?.some(hasProse) ?? false);
}

function rehypeThreadDirection() {
  function applyDirection(node: HastNode, inheritDirection = false): void {
    const tag = node.tagName ?? '';
    if (tag === 'pre') return;
    if (AUTO_DIRECTION_TAGS.has(tag) && !inheritDirection) {
      node.properties = { ...node.properties, dir: 'auto' };
    }
    // The browser skips descendants with their own dir when detecting direction.
    // Let a quote or loose list item share its first prose block's direction so
    // its border or marker stays on the same side as the first line.
    const sharesLeadingDirection = tag === 'blockquote' || tag === 'li'
      || (inheritDirection && (tag === 'ol' || tag === 'ul'));
    const leading = sharesLeadingDirection ? node.children?.find(hasProse) : undefined;
    node.children?.forEach(child => applyDirection(child, child === leading));
  }
  return (tree: HastNode) => applyDirection(tree);
}

function hastText(node: HastNode): string {
  return node.type === 'text' ? (node.value ?? '') : (node.children ?? []).map(hastText).join('');
}

/** True when a table's `thead` has no visible text in any cell (`| | |`). */
function isEmptyHeader(node: HastNode | undefined): boolean {
  return Boolean(node) && hastText(node as HastNode).trim() === '';
}

/** An HTML comment is a note for tools (such as `<!-- executable-step -->`), never text for the reader. Code blocks are untouched. */
function remarkDropHtmlComments() {
  const prune = (node: MdNode): void => {
    if (!node.children) return;
    node.children = node.children.filter((child) => !(child.type === 'html' && /^\s*<!--[\s\S]*-->\s*$/u.test(child.value ?? '')));
    node.children.forEach(prune);
  };
  return (tree: MdNode) => prune(tree);
}

export function DocContent({
  path,
  content,
  mermaidTheme,
  exportable = false,
  threadId,
  projectId,
  storage = false,
  copyableCode = true
}: {
  path: string;
  content: string;
  mermaidTheme?: 'dark' | 'default';
  exportable?: boolean;
  threadId?: string;
  projectId?: string | null;
  storage?: boolean;
  copyableCode?: boolean;
}) {
  const oversizedContent = useMemo(() => isOversizedText(content), [content]);
  if (oversizedContent) return <LargeTextPreview text={content} ignoreDataUrls />;
  const lower = path.toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.mdx')) {
    // Library docs carry a `---`…`---` metadata header. react-markdown has no
    // notion of front-matter and would render it as a mangled bold blob, so
    // peel it off and surface the useful fields as a clean chip header above
    // the body. Non-front-matter docs render exactly as before.
    const parsed = parseFrontMatter(content);
    const markdown = parsed ? parsed.body : content;
    return (
      <>
        {parsed ? <DocFrontMatter meta={parsed.meta} /> : null}
        <MarkdownContent
          text={markdown}
          mermaidTheme={mermaidTheme}
          exportable={exportable}
          threadId={threadId}
          projectId={projectId}
          documentPath={path}
          storage={storage}
          copyableCode={copyableCode}
        />
      </>
    );
  }
  // Syntax-highlight recognized source files (.ts/.tsx/.py/…) the same way the
  // markdown path highlights fenced code. Unknown/extensionless files fall back
  // to plain monospace text. The highlighted HTML is escaped by highlight.js.
  const highlighted = highlightForPath(path, content);
  if (highlighted) {
    return (
      <pre className="inbox-doc-pre hljs">
        <code
          className={`hljs language-${highlighted.language}`}
          dangerouslySetInnerHTML={{ __html: highlighted.html }}
        />
      </pre>
    );
  }
  return <pre className="inbox-doc-pre">{content}</pre>;
}

/**
 * Render a library doc's front-matter as a compact metadata header: the
 * summary as a muted deck and the tags as pills, with the created date on the
 * right. `id`/`source` are machine-only and intentionally hidden. `title` is
 * omitted too — these docs open with their own `# H1`, so repeating it here
 * would double the heading. Renders nothing if there's no user-facing field.
 */
function DocFrontMatter({ meta }: { meta: ParsedFrontMatter['meta'] }) {
  const summary = meta.summary?.trim();
  const tags = meta.tags?.filter((t) => t.trim().length > 0) ?? [];
  const created = formatCreatedAt(meta.createdAt);
  if (!summary && tags.length === 0 && !created) return null;
  return (
    <div className="inbox-doc-meta">
      {(summary || created) && (
        <div className="inbox-doc-meta-top">
          {summary && <p className="inbox-doc-meta-summary">{summary}</p>}
          {created && <span className="inbox-doc-meta-date">{created}</span>}
        </div>
      )}
      {tags.length > 0 && (
        <div className="inbox-doc-meta-tags">
          {tags.map((t) => (
            <span key={t} className="inbox-doc-meta-tag">
              {t}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Epoch-ms → short readable date. Returns '' for missing/invalid input. */
function formatCreatedAt(ms: number | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export const MarkdownContent = memo(function MarkdownContent({
  text,
  mermaidTheme,
  exportable = false,
  breaks = false,
  threadMentions = false,
  threadId,
  projectId,
  documentPath,
  storage = false,
  filePathHints,
  lightboxItems: providedLightboxItems,
  copyableCode = true,
  fileLinksAsAnchors = false,
  onTaskChange,
  documentLinks = false,
  localDocumentImages = true,
  fileScope
}: {
  text: string;
  mermaidTheme?: 'dark' | 'default';
  exportable?: boolean;
  breaks?: boolean;
  threadMentions?: boolean;
  threadId?: string;
  projectId?: string | null;
  documentPath?: string;
  storage?: boolean;
  filePathHints?: readonly string[];
  lightboxItems?: readonly { src: string; alt: string }[];
  copyableCode?: boolean;
  /** Leave file-like hrefs as plain anchors for a host (e.g. a plugin) that resolves them in its own click handler. */
  fileLinksAsAnchors?: boolean;
  /** Only document editors supply this. Conversation checklists stay read-only. */
  onTaskChange?: (bodyOffset: number, checked: boolean) => void;
  documentLinks?: boolean;
  /** Legacy remote previews must never resolve relative images on this desktop. */
  localDocumentImages?: boolean;
  fileScope?: ProjectFileScope;
}) {
  const oversized = useMemo(() => isOversizedText(text), [text]);
  const autoDirection = threadId !== undefined && documentPath === undefined;
  const body = useMemo(() => {
    if (oversized) return '';
    const source = documentPath !== undefined ? text : unwrapBareFence(text);
    // The rewrite shifts offsets, which editable task lists map back to the source.
    return onTaskChange ? source : encodeDriveLinkDestinations(source);
  }, [oversized, text, documentPath, onTaskChange]);
  const [rewriteLocalhost] = useBooleanPreference(
    REWRITE_LOCALHOST_LINKS_STORAGE_KEY,
    REWRITE_LOCALHOST_LINKS_DEFAULT
  );
  const hostname = typeof window !== 'undefined' ? window.location.hostname : undefined;
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  const collectedLightboxItems = useMemo(
    () => collectMarkdownLightboxItems(body, projectId, threadId),
    [body, projectId, threadId]
  );
  const lightboxItems = providedLightboxItems ?? collectedLightboxItems;
  const remarkPlugins = useMemo(
    () => [
      remarkGfm,
      remarkMathWithPrices,
      remarkDropHtmlComments,
      ...(breaks ? [remarkBreaks] : []),
      ...(threadMentions ? [remarkThreadMentions] : [])
    ],
    [breaks, threadMentions]
  );
  // Keep the mermaid `pre` renderer identity stable. An inline `components.pre`
  // is a new component type every pass, which remounts MermaidDiagram and
  // flashes "Rendering diagram…" while mermaid.render is cancelled.
  const renderFencedPre = useCallback(
    ({ node: _node, ...props }: { children?: ReactNode; node?: unknown }) => {
      const mermaid = extractMermaid(props.children);
      if (mermaid !== null) {
        return <MermaidDiagram code={mermaid} theme={mermaidTheme} exportable={exportable || Boolean(threadId)} />;
      }
      const highlighted = highlightFencedPre(props.children);
      if (highlighted) {
        return withCodeCopy(copyableCode, props.children, (
          <pre dir="ltr">
            <code
              className={highlighted.className}
              dangerouslySetInnerHTML={highlighted.html}
            />
          </pre>
        ));
      }
      return withCodeCopy(copyableCode, props.children, <pre {...props} dir="ltr" />);
    },
    [copyableCode, exportable, mermaidTheme, threadId]
  );
  const renderImage = useCallback((props: { src?: string | Blob; alt?: string; title?: string }) => {
    const raw = typeof props.src === 'string' ? props.src : '';
    const alt = props.alt || 'Image';
    if (documentPath !== undefined && !/^(https:|data:image\/|blob:)/iu.test(raw)) {
      if (/^(http:|\/\/)/iu.test(raw) || !localDocumentImages) return <span title={raw}>{alt}</span>;
      return <DocumentImage documentPath={documentPath} src={raw} alt={alt} title={props.title} threadId={threadId} storage={storage} fileScope={fileScope} />;
    }
    const src = threadId ? raw : conversationImageSrc(projectId, raw);
    if (!src) return null;
    return (
      <ThreadDisplayedImage path={src} threadId={threadId} alt={alt} title={props.title} variant="markdown"
        onOpen={exportable ? undefined : () => setLightbox({ src, alt })} />
    );
  }, [documentPath, threadId, storage, projectId, exportable, localDocumentImages, fileScope]);
  if (oversized) return <LargeTextPreview text={text} ignoreDataUrls />;
  return (
    <>
      <MarkdownLinkScope.Provider value={{ threadId, projectId, filePathHints, exportable, hostname, rewriteLocalhost, documentLinks, fileLinksAsAnchors, onTaskChange }}>
      <div className="inbox-md" data-auto-direction={autoDirection || undefined}>
        <ReactMarkdown
        remarkPlugins={remarkPlugins}
        urlTransform={(url, key) => key === 'href' && (isPluginLink(url) || classifyMarkdownFileTarget(url))
          ? url : transformMarkdownMediaUrl(url, defaultUrlTransform)}
        rehypePlugins={[
          ...(autoDirection ? [rehypeThreadDirection] : []),
          // html-only avoids KaTeX's sibling MathML+HTML trees, which React
          // warns about as an unkeyed list.
          [rehypeKatex, { throwOnError: false, output: 'html' }]
        ]}
        components={{
          a: MarkdownAnchor,
          li: MarkdownListItem,
          input: MarkdownTaskInput,
          // GFM tables get a wrapper so horizontal overflow scrolls within
          // the comments block instead of stretching the whole panel.
          table: ({ node: _node, children, ...props }) => (
            <div className="inbox-md-table-wrap">
              <table {...props}>{Children.toArray(children)}</table>
            </div>
          ),
          // A header row whose cells are all empty (`| | |`) is only an empty
          // shaded bar: leave it out of the DOM.
          thead: ({ node, children, ...props }) =>
            isEmptyHeader(node) ? null : <thead {...props}>{children}</thead>,
          // Intercept ```mermaid fences and render them as diagrams. A
          // non-mermaid fence falls through to the default <pre>. We hook
          // `pre` (not `code`) so the rendered SVG isn't nested inside a
          // monospace code block.
          pre: renderFencedPre,
          code: MarkdownInlineCode,
          img: renderImage
        }}
      >
        {body}
      </ReactMarkdown>
      </div>
      </MarkdownLinkScope.Provider>
      {lightbox ? (
        <ThreadImageLightbox
          src={lightbox.src}
          alt={lightbox.alt}
          threadId={threadId}
          items={mergeLightboxItems(lightboxItems, lightbox)}
          onClose={() => setLightbox(null)}
        />
      ) : null}
    </>
  );
});

function inlineCodeText(children: ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(inlineCodeText).join('');
  return '';
}

function withCodeCopy(copyable: boolean, children: ReactNode, pre: ReactNode): ReactNode {
  if (!copyable) return pre;
  return <CodeBlockWithCopy code={fencedCodeText(children)}>{pre}</CodeBlockWithCopy>;
}

/** Re-exported for existing importers; it lives with the shared `pre` helper. */
export { fencedCodeText };

function highlightFencedPre(children: ReactNode): {
  className: string;
  html: { __html: string };
} | null {
  if (!isValidElement(children)) return null;
  const props = children.props as { className?: string; children?: ReactNode };
  const source = typeof props.children === 'string' ? props.children.replace(/\n$/, '') : null;
  if (source === null) return null;
  const language = languageFromMarkdownClassName(props.className);
  const className = ['hljs', props.className].filter(Boolean).join(' ');
  return {
    className,
    html: highlightMarkdownCode({ code: source, language })
  };
}
