import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorkspaceFileStatus } from '@zana-ai/zcc-domain';
import {
  ThreadWorkspaceBanner,
  ThreadWorkspaceBannerView,
  untrackedScanNote,
  workspaceFileCountLabel,
  workspaceFileStatText
} from './ThreadWorkspaceBanner.js';
import {
  hunkForPath,
  diffPanelPhase,
  changeKindLetter,
  DIFF_AUTO_COLLAPSE_FILE_THRESHOLD,
  DIFF_SELECTION_OPTIONS,
  areAllDiffCardsCollapsed,
  collapseAllDiffCards,
  diffCardHeaderStats,
  diffTargetForSelection,
  filterDiffFiles,
  formatDiffCardLabel,
  formatDiffFilesLabel,
  isDiffCardInitiallyCollapsed,
  resolveDiffCardBodyKind,
  resolveDiffCardCollapsed,
  pairSplitDiffRows,
  parseUnifiedPatch,
  unmodifiedLineCountBefore,
  unmodifiedLineCountBetween,
  shouldAutoLoadPatch,
  summarizeDiffFiles
} from './thread-diff.js';
import { ThreadDiffCardBody, ThreadDiffSkeleton } from './ThreadDiffPanel.js';
import { ThreadDiffHunkView } from './ThreadDiffHunkView.js';
import { ExpandableTimelineRow } from './timeline/ExpandableTimelineRow.js';
import {
  ThreadDetailHeading,
  ThreadWorkflowChips,
  ThreadPromptModeCard,
  ThreadTodoCard,
  ThreadStatusBadge
} from './timeline/ThreadBanners.js';
import { BackgroundCommandsCard } from './timeline/ComposerStackCards.js';
import { readSourceText } from '../../__tests__/helpers/source-text.js';
import { ThreadDetailContext } from './ThreadDetailContext.js';

function file(overrides: Partial<WorkspaceFileStatus> & Pick<WorkspaceFileStatus, 'path'>): WorkspaceFileStatus {
  return {
    kind: 'modified',
    staged: false,
    additions: null,
    deletions: null,
    ...overrides
  };
}

describe('workspace banner', () => {
  it('renders nothing until environment status arrives', () => {
    expect(renderToStaticMarkup(
      <ThreadWorkspaceBanner status={null} onOpenDiff={() => undefined} />
    )).toBe('');
  });

  it('collapses dirty files into a count plus Review, listing basenames inside', () => {
    const html = renderToStaticMarkup(
      <ThreadWorkspaceBannerView
        files={[
          file({ path: 'apps/app/src/components/AgentBoard.tsx', additions: 84, deletions: 22 }),
          file({ path: 'apps/app/src/styles/global.css', kind: 'added', additions: 52, deletions: 0 }),
          file({ path: 'gone.ts', kind: 'deleted', additions: 0, deletions: 9 }),
          file({ path: 'notes.md', kind: 'modified' }),
          file({ path: 'README.md', kind: 'untracked' })
        ]}
        onOpenDiff={() => undefined}
      />
    );
    expect(html).toContain('data-testid="thread-workspace-banner"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('5 Files');
    expect(html).toContain('data-testid="thread-workspace-review"');
    expect(html).toContain('Review');
    expect(html).toContain('AgentBoard.tsx');
    expect(html).toContain('global.css');
    expect(html).toContain('gone.ts');
    expect(html).toContain('notes.md');
    expect(html).toContain('README.md');
    expect(html).toContain('+84');
    expect(html).toContain('-22');
    expect(html).toContain('+52');
    expect(html).toContain('-9');
    expect(html).toContain('title="apps/app/src/components/AgentBoard.tsx"');
    expect(html).not.toContain('Workspace changed');
    expect(html).not.toContain('View all');
  });

  it('notes when a large repository has not scanned new files recently', () => {
    const scan = (state: 'fresh' | 'stale' | 'pending' | 'unavailable', scannedAt: number | null = null) =>
      ({ state, scannedAt, durationMs: 40_000, slow: true });
    expect(untrackedScanNote(undefined)).toBeNull();
    expect(untrackedScanNote(scan('fresh'))).toBeNull();
    expect(untrackedScanNote(scan('stale', 100_000), 130_000)).toBeNull();
    expect(untrackedScanNote(scan('stale', 0), 5 * 60_000)).toBe('New files as of 5 min ago (large repository)');
    expect(untrackedScanNote(scan('pending'))).toBe('Scanning for new files… (large repository)');
    expect(untrackedScanNote(scan('stale'))).toBe('Scanning for new files… (large repository)');
    expect(untrackedScanNote(scan('unavailable'))).toBe('New files not shown: scan timed out (large repository)');

    const html = renderToStaticMarkup(
      <ThreadWorkspaceBannerView files={[file({ path: 'a.ts' })]} untrackedNote="Scanning for new files… (large repository)" onOpenDiff={() => undefined} />
    );
    expect(html).toContain('data-testid="thread-workspace-untracked-note"');
    expect(renderToStaticMarkup(
      <ThreadWorkspaceBannerView files={[file({ path: 'a.ts' })]} onOpenDiff={() => undefined} />
    )).not.toContain('thread-workspace-untracked-note');
  });

  it('sits inside the composer dock as the top of the same rounded box', () => {
    const detail = readSourceText(fileURLToPath(new URL('../../views/threads/ThreadDetailView.tsx', import.meta.url)));
    const dockAt = detail.indexOf('className="thread-composer-dock"');
    const bannerAt = detail.indexOf('<ThreadWorkspaceBanner');
    const composerAt = detail.indexOf('<ThreadCommandComposer');
    expect(dockAt).toBeGreaterThan(-1);
    expect(bannerAt).toBeGreaterThan(dockAt);
    expect(composerAt).toBeGreaterThan(bannerAt);

    const css = readSourceText(fileURLToPath(new URL('../../styles/global.css', import.meta.url)));
    const linked = css.slice(
      css.indexOf('.thread-composer-dock > .thread-workspace-banner {'),
      css.indexOf('.thread-workspace-banner.is-open {')
    );
    expect(linked).toContain('border: 1px solid var(--border);');
    expect(linked).toContain('border-bottom: 0;');
    expect(linked).toContain('border-radius: 12px 12px 0 0;');
    const stack = css.slice(
      css.indexOf('.thread-composer-dock:has(.thread-composer-stack-card) .thread-composer-stack-card {'),
      css.indexOf('.thread-composer-dock:has(.thread-composer-stack-card) .thread-composer-stack-card:first-child {')
    );
    expect(stack).toContain('width: 100%;');
    expect(stack).toContain('box-sizing: border-box;');
    expect(css).toContain('.thread-composer-dock:has(> .thread-workspace-banner) .thread-command-composer .ui-command-composer');
    const flatten = css.slice(
      css.indexOf('.thread-composer-dock:has(> .thread-workspace-banner) .thread-command-composer .ui-command-composer {'),
      css.indexOf('.thread-prompt-mode-card,')
    );
    expect(flatten).toContain('box-shadow: none;');
    expect(css).not.toContain('.thread-detail-column > .thread-workspace-banner');
    const bannerPad = css.slice(
      css.indexOf('.thread-workspace-banner {'),
      css.indexOf('.thread-composer-dock > .thread-workspace-banner {')
    );
    expect(bannerPad).toContain('margin: 0;');
    expect(bannerPad).toContain('width: 100%;');
    expect(bannerPad).toContain('box-sizing: border-box;');
    expect(bannerPad).toContain('padding: 6px 12px 4px;');
    expect(bannerPad).not.toContain('margin-left: 1rem;');
    expect(bannerPad).not.toContain('calc(100% - 2rem)');
    const openPad = css.slice(
      css.indexOf('.thread-workspace-banner.is-open {'),
      css.indexOf('.thread-workspace-banner-summary {')
    );
    expect(openPad).toContain('padding: 8px 12px 6px;');
    const filesPad = css.slice(
      css.indexOf('.thread-workspace-files {'),
      css.indexOf('.thread-workspace-files[hidden] {')
    );
    expect(filesPad).toContain('padding: 0 4px 6px 16px;');
  });

  it('marks a truncated list as a lower bound and keeps the more-changes hint', () => {
    const html = renderToStaticMarkup(
      <ThreadWorkspaceBannerView
        files={[file({ path: 'src/a.ts' })]}
        filesTruncated
        onOpenDiff={() => undefined}
      />
    );
    expect(html).toContain('1+ Files');
    expect(html).toContain('More changes…');
  });

  it('renders nothing when there are no files', () => {
    expect(renderToStaticMarkup(
      <ThreadWorkspaceBannerView files={[]} onOpenDiff={() => undefined} />
    )).toBe('');
  });
});

describe('workspace file presentation', () => {
  it('pluralizes the collapsed count and marks truncated totals', () => {
    expect(workspaceFileCountLabel(1)).toBe('1 File');
    expect(workspaceFileCountLabel(27)).toBe('27 Files');
    expect(workspaceFileCountLabel(8, true)).toBe('8+ Files');
  });

  it('prefers diff stats and falls back to the git kind letter', () => {
    expect(workspaceFileStatText(file({
      path: 'a.ts',
      additions: 66,
      deletions: 24
    }))).toBe('+66 -24');
    expect(workspaceFileStatText(file({
      path: 'b.ts',
      kind: 'added',
      additions: 12,
      deletions: 0
    }))).toBe('+12');
    expect(workspaceFileStatText(file({
      path: 'c.ts',
      kind: 'deleted',
      additions: 0,
      deletions: 0
    }))).toBe('D');
    expect(workspaceFileStatText(file({ path: 'd.ts', kind: 'modified' }))).toBe('M');
  });
});

describe('diff hunk helper', () => {
  it('returns the matching git block for a path', () => {
    const diff = 'diff --git a/src/a.ts b/src/a.ts\n+one\ndiff --git a/README.md b/README.md\n+two\n';
    expect(hunkForPath(diff, 'README.md').modified).toContain('+two');
    expect(hunkForPath(diff, '').modified).toBe(diff);
    expect(hunkForPath(diff, 'missing.ts').modified).toBe(diff);
  });

  it('parses unified hunks and omits unmodified gaps the way BB does', () => {
    const patch = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -88,4 +88,5 @@',
      ' context',
      '-old',
      '+new',
      ' keep',
      '@@ -200,2 +201,2 @@',
      ' later',
      '-gone',
      '+here'
    ].join('\n');
    const hunks = parseUnifiedPatch(patch);
    expect(hunks).toHaveLength(2);
    expect(hunks[0]!.oldStart).toBe(88);
    expect(unmodifiedLineCountBefore(hunks[0]!)).toBe(87);
    expect(unmodifiedLineCountBetween(hunks[0]!, hunks[1]!)).toBe(108);
    expect(hunks[0]!.lines.map((line) => line.kind)).toEqual(['context', 'del', 'add', 'context']);
    expect(unmodifiedLineCountBefore({
      header: '@@ -0,0 +1,2 @@',
      oldStart: 0,
      oldCount: 0,
      newStart: 1,
      newCount: 2,
      lines: []
    })).toBe(0);
    expect(parseUnifiedPatch('@@ -1 +1 @@\n-old\n+new\n\\ No newline at end of file\n')[0]!.oldCount).toBe(1);
    expect(pairSplitDiffRows([
      { kind: 'del', text: 'a', oldNo: 1, newNo: null },
      { kind: 'del', text: 'b', oldNo: 2, newNo: null },
      { kind: 'add', text: 'c', oldNo: null, newNo: 1 }
    ])).toHaveLength(2);
    const html = renderToStaticMarkup(
      <ThreadDiffHunkView path="src/a.ts" patch={patch} />
    );
    expect(html).toContain('87 unmodified lines');
    expect(html).toContain('thread-diff-hunk-line is-add');
    expect(html).toContain('thread-diff-hunk-line is-del');
    expect(renderToStaticMarkup(
      <ThreadDiffHunkView path="src/a.ts" patch={patch} splitView />
    )).toContain('is-split');
    expect(renderToStaticMarkup(
      <ThreadDiffHunkView path="src/a.ts" patch={'diff --git a/src/a.ts b/src/a.ts\n'} />
    )).toContain('No renderable diff');
  });

  it('shows an error instead of loading when the diff request fails', () => {
    expect(diffPanelPhase('git output exceeded the buffer cap', false)).toBe('error');
    expect(diffPanelPhase(null, false)).toBe('loading');
    expect(diffPanelPhase(null, true)).toBe('ready');
  });

  it('loads a file TOC and stacked per-file cards instead of one workspace diff blob', () => {
    const source = readSourceText(fileURLToPath(new URL('./ThreadDiffPanel.tsx', import.meta.url)));
    expect(source).toContain('diffFiles');
    expect(source).toContain('diffPatch');
    expect(source).toContain('thread-diff-cards');
    expect(source).toContain('ThreadDiffHunkView');
    expect(source).not.toContain('from \'../DiffViewer.js\'');
    expect(source).toContain('Expand all files');
    expect(source).toContain('ThreadDiffFileNavigator');
    expect(source).toContain('Wrap diff lines');
    expect(source).toContain('Split diff view');
    expect(source).toContain('title={label}');
    expect(source).toContain('DiffToolbarButton');
    expect(source).toContain('Diff scope');
    expect(source).toContain('setInterval');
    expect(source).not.toContain('Show {hiddenCount} more');
    expect(source).not.toMatch(/environments\.diff\(/);
    const css = readSourceText(fileURLToPath(new URL('../../styles/global.css', import.meta.url)));
    expect(css).toContain('.thread-diff-card {');
    expect(css).toContain('.thread-diff-cards {');
    expect(css).toContain('.thread-diff-skeleton');
    expect(css).toContain('.thread-diff-skel');
    expect(css).toContain('.thread-diff-hunk-code code.hljs {');
    expect(css).toContain("color: var(--text-primary);");
    expect(css).toContain(":root[data-theme='light'] .thread-diff-hunks .hljs-keyword");
    expect(css).toContain(":root[data-theme='light'] .thread-diff-hunk-line.is-add");
    expect(css).toContain('background: #dafbe1;');
    expect(css).toContain('background: #ffebe9;');
    expect(css).not.toContain('.thread-diff-list-pane');
    expect(css).not.toContain('.thread-diff-list-search');
    expect(changeKindLetter('added')).toBe('A');
    expect(changeKindLetter('type_changed')).toBe('T');
  });

  it('collapses many-file diffs and stacks cards the way BB does', () => {
    const many = Array.from({ length: DIFF_AUTO_COLLAPSE_FILE_THRESHOLD + 1 }, (_, index) => ({
      path: `src/f${index}.ts`,
      changeKind: 'modified' as const,
      additions: 2,
      deletions: 1
    }));
    expect(isDiffCardInitiallyCollapsed(many[0]!, many.length)).toBe(true);
    expect(isDiffCardInitiallyCollapsed({ changeKind: 'deleted' }, 3)).toBe(true);
    expect(isDiffCardInitiallyCollapsed({ changeKind: 'modified' }, 3)).toBe(false);
    expect(resolveDiffCardCollapsed(true, many[0]!, many.length)).toBe(true);
    expect(resolveDiffCardCollapsed(false, many[0]!, many.length)).toBe(false);
    expect(areAllDiffCardsCollapsed(many, {})).toBe(true);
    expect(areAllDiffCardsCollapsed(many, { 'src/f0.ts': false })).toBe(false);
    expect(Object.values(collapseAllDiffCards(many, true)).every(Boolean)).toBe(true);
    expect(filterDiffFiles(many, 'f0.ts').map((file) => file.path)).toEqual(['src/f0.ts']);
    expect(filterDiffFiles(many, '  ').map((file) => file.path)).toHaveLength(many.length);
    expect(filterDiffFiles([
      { path: 'src/new.ts', previousPath: 'src/old.ts' }
    ], 'old.ts').map((file) => file.path)).toEqual(['src/new.ts']);
    expect(diffTargetForSelection('uncommitted')).toEqual({ type: 'uncommitted' });
    expect(diffTargetForSelection('all')).toBeUndefined();
    expect(DIFF_SELECTION_OPTIONS.map((option) => option.label)).toEqual([
      'Uncommitted changes',
      'All changes'
    ]);
    expect(summarizeDiffFiles(many)).toEqual({
      filesCount: DIFF_AUTO_COLLAPSE_FILE_THRESHOLD + 1,
      insertions: 22,
      deletions: 11
    });
    expect(formatDiffFilesLabel(400, true)).toBe('400+ files');
    expect(formatDiffFilesLabel(1)).toBe('1 file');
    expect(formatDiffFilesLabel(1, true)).toBe('1+ file');
    expect(formatDiffCardLabel({
      path: 'src/new.ts',
      previousPath: 'src/old.ts',
      changeKind: 'copied'
    })).toBe('src/old.ts -> src/new.ts');
    expect(areAllDiffCardsCollapsed([], {})).toBe(true);
    expect(changeKindLetter('modified')).toBe('M');
    expect(changeKindLetter('deleted')).toBe('D');
    expect(changeKindLetter('renamed')).toBe('R');
    expect(changeKindLetter('copied')).toBe('C');
    expect(shouldAutoLoadPatch({
      collapsed: true,
      visible: true,
      binary: false,
      loadMode: 'auto',
      patchStatus: 'idle'
    })).toBe(false);
    expect(shouldAutoLoadPatch({
      collapsed: false,
      visible: false,
      binary: false,
      loadMode: 'auto',
      patchStatus: 'idle'
    })).toBe(false);
    expect(shouldAutoLoadPatch({
      collapsed: false,
      visible: true,
      binary: true,
      loadMode: 'auto',
      patchStatus: 'idle'
    })).toBe(false);
    expect(resolveDiffCardBodyKind({
      collapsed: false,
      binary: false,
      loadMode: 'auto',
      patchStatus: 'idle'
    })).toBe('loading');
    expect(diffCardHeaderStats({ changeKind: 'modified', additions: 4, deletions: 9 })).toEqual({
      insertions: 4,
      deletions: 9,
      hideZero: false
    });
    expect(formatDiffCardLabel({
      path: 'src/new.ts',
      previousPath: 'src/old.ts',
      changeKind: 'renamed'
    })).toBe('src/old.ts -> src/new.ts');
    expect(formatDiffCardLabel({
      path: 'src/a.ts',
      previousPath: 'src/a.ts',
      changeKind: 'renamed'
    })).toBe('src/a.ts');
    expect(diffCardHeaderStats({ changeKind: 'added', additions: 4, deletions: 9 })).toEqual({
      insertions: 4,
      deletions: 0,
      hideZero: true
    });
    expect(diffCardHeaderStats({ changeKind: 'deleted', additions: 4, deletions: 9 })).toEqual({
      insertions: 0,
      deletions: 9,
      hideZero: true
    });
    expect(shouldAutoLoadPatch({
      collapsed: false,
      visible: true,
      binary: false,
      loadMode: 'auto',
      patchStatus: 'idle'
    })).toBe(true);
    expect(shouldAutoLoadPatch({
      collapsed: false,
      visible: true,
      binary: false,
      loadMode: 'on_demand',
      patchStatus: 'idle'
    })).toBe(false);
    expect(resolveDiffCardBodyKind({
      collapsed: true,
      binary: false,
      loadMode: 'auto',
      patchStatus: 'idle'
    })).toBe('hidden');
    expect(resolveDiffCardBodyKind({
      collapsed: false,
      binary: true,
      loadMode: 'auto',
      patchStatus: 'idle'
    })).toBe('binary');
    expect(resolveDiffCardBodyKind({
      collapsed: false,
      binary: false,
      loadMode: 'too_large',
      patchStatus: 'idle'
    })).toBe('too_large');
    expect(resolveDiffCardBodyKind({
      collapsed: false,
      binary: false,
      loadMode: 'on_demand',
      patchStatus: 'idle'
    })).toBe('load_cta');
    expect(resolveDiffCardBodyKind({
      collapsed: false,
      binary: false,
      loadMode: 'auto',
      patchStatus: 'error'
    })).toBe('error');
    expect(resolveDiffCardBodyKind({
      collapsed: false,
      binary: false,
      loadMode: 'auto',
      patchStatus: 'loading'
    })).toBe('loading');
    expect(resolveDiffCardBodyKind({
      collapsed: false,
      binary: false,
      loadMode: 'auto',
      patchStatus: 'ready',
      patchEmpty: true
    })).toBe('empty');
    expect(resolveDiffCardBodyKind({
      collapsed: false,
      binary: false,
      loadMode: 'auto',
      patchStatus: 'ready'
    })).toBe('patch');
  });

  it('renders stacked-card notices for binary, large, and on-demand files', () => {
    const file = { path: 'src/a.ts', additions: 12, deletions: 0 };
    expect(renderToStaticMarkup(
      <ThreadDiffCardBody bodyKind="binary" file={file} patch={undefined} onLoadPatch={() => {}} />
    )).toContain('Binary file');
    expect(renderToStaticMarkup(
      <ThreadDiffCardBody bodyKind="too_large" file={file} patch={undefined} onLoadPatch={() => {}} />
    )).toContain('Too large to display');
    expect(renderToStaticMarkup(
      <ThreadDiffCardBody bodyKind="load_cta" file={file} patch={undefined} onLoadPatch={() => {}} />
    )).toContain('Load diff');
    expect(renderToStaticMarkup(
      <ThreadDiffCardBody bodyKind="load_cta" file={file} patch={undefined} onLoadPatch={() => {}} />
    )).toContain('+12');
    expect(renderToStaticMarkup(
      <ThreadDiffCardBody
        bodyKind="error"
        file={file}
        patch={{ status: 'error', error: 'offline' }}
        onLoadPatch={() => {}}
      />
    )).toContain('Retry');
    expect(renderToStaticMarkup(
      <ThreadDiffCardBody bodyKind="empty" file={file} patch={{ status: 'ready', patch: '', truncated: false }} onLoadPatch={() => {}} />
    )).toContain('No renderable diff');
    expect(renderToStaticMarkup(
      <ThreadDiffCardBody bodyKind="load_cta" file={{ path: 'src/a.ts', additions: 0, deletions: 0 }} patch={undefined} onLoadPatch={() => {}} />
    )).toContain('Changed file.');
    expect(renderToStaticMarkup(
      <ThreadDiffCardBody bodyKind="hidden" file={file} patch={undefined} onLoadPatch={() => {}} />
    )).toBe('');
    expect(renderToStaticMarkup(
      <ThreadDiffCardBody bodyKind="loading" file={file} patch={{ status: 'loading' }} onLoadPatch={() => {}} />
    )).toContain('thread-diff-skel');
    expect(renderToStaticMarkup(<ThreadDiffSkeleton />)).toContain('thread-diff-skeleton');
    expect(renderToStaticMarkup(<ThreadDiffSkeleton />)).toContain('Loading diff');
    expect(renderToStaticMarkup(<ThreadDiffSkeleton count={2} />).split('is-skeleton').length - 1).toBe(2);
    expect(renderToStaticMarkup(
      <ThreadDiffCardBody
        bodyKind="patch"
        file={file}
        patch={{ status: 'ready', patch: 'diff --git a/src/a.ts b/src/a.ts\n', truncated: true }}
        onLoadPatch={() => {}}
      />
    )).toContain('Patch truncated');
  });
});

describe('expandable row and chips', () => {
  it('renders a non-expandable header and workflow chips', () => {
    expect(renderToStaticMarkup(
      <ExpandableTimelineRow summary="Explored" testId="thread-work-row" dim />
    )).toContain('Explored');
    expect(renderToStaticMarkup(
      <ExpandableTimelineRow summary="Cmd" expandable open>
        <pre>out</pre>
      </ExpandableTimelineRow>
    )).toContain('out');
    expect(renderToStaticMarkup(
      <ThreadPromptModeCard
        mode={{ mode: 'plan', prompt: 'Write a plan' }}
        onOpenPlan={() => undefined}
        onExitPlanMode={() => undefined}
      />
    )).toContain('data-testid="thread-open-plan"');
    expect(renderToStaticMarkup(
      <ThreadPromptModeCard
        mode={{ mode: 'plan', prompt: 'Write a plan' }}
        onOpenPlan={() => undefined}
        onExitPlanMode={() => undefined}
      />
    )).not.toContain('Write a plan');
    expect(renderToStaticMarkup(
      <ThreadPromptModeCard
        mode={{ mode: 'plan', prompt: '' }}
        onOpenPlan={() => undefined}
      />
    )).not.toContain('No prompt text.');
    expect(renderToStaticMarkup(
      <ThreadPromptModeCard
        mode={{ mode: 'plan', prompt: '' }}
        onOpenPlan={() => undefined}
      />
    )).not.toContain('thread-prompt-mode-card-body');
    expect(renderToStaticMarkup(
      <ThreadPromptModeCard
        mode={{ mode: 'plan' }}
        onOpenPlan={() => undefined}
        onExitPlanMode={() => undefined}
      />
    )).toContain('data-testid="thread-exit-plan"');
    expect(renderToStaticMarkup(
      <ThreadTodoCard
        todos={{
          sourceSeq: 1,
          updatedAt: 1,
          items: [
            { id: '1', text: 'Ship it', status: 'completed' },
            { id: '2', text: 'Still open', status: 'pending' }
          ]
        }}
        isExpanded={false}
        onToggle={() => undefined}
      />
    )).toContain('1/2 complete');
    const allComplete = renderToStaticMarkup(
      <ThreadTodoCard
        todos={{
          sourceSeq: 1,
          updatedAt: 1,
          items: [{ id: '1', text: 'Ship it', status: 'completed' }]
        }}
        isExpanded
        onToggle={() => undefined}
      />
    );
    expect(allComplete).toContain('1/1 complete');
    expect(allComplete).toContain('Ship it');
    expect(allComplete).toContain('class="thread-todo-checklist"');
    expect(allComplete).toContain('data-status="completed"');
    expect(renderToStaticMarkup(
      <ThreadWorkflowChips workflows={[{
        id: 'wf',
        threadId: 't',
        turnId: 'turn',
        sourceSeqStart: 1,
        sourceSeqEnd: 1,
        startedAt: 1,
        createdAt: 1,
        kind: 'work',
        workKind: 'workflow',
        status: 'pending',
        itemId: 'i',
        taskType: 'local_workflow',
        workflowName: 'Build',
        description: 'Ship',
        model: null,
        taskStatus: 'running',
        workflow: null,
        usage: null,
        summary: null,
        error: null,
        completedAt: null
      }]} />
    )).toContain('Build');
    expect(renderToStaticMarkup(<ThreadStatusBadge status="active" />)).toContain('Working');
    expect(renderToStaticMarkup(<ThreadStatusBadge status="active" />)).toContain('thread-status-badge is-working');
    expect(renderToStaticMarkup(
      <ThreadStatusBadge status="active" thinking={{ id: 'th', text: '', startedAt: 1, updatedAt: 1 }} />
    )).toContain('Thinking');
    expect(renderToStaticMarkup(
      <ThreadStatusBadge status="active" thinking={{ id: 'th', text: '', startedAt: 1, updatedAt: 1 }} />
    )).toContain('thread-status-badge is-working');
    expect(renderToStaticMarkup(<ThreadStatusBadge status="idle" />)).toBe('');
    expect(renderToStaticMarkup(<ThreadStatusBadge status="idle" waitingOnUser />)).toContain('Needs you');
    expect(renderToStaticMarkup(<ThreadStatusBadge status="error" />)).toContain('is-error');
    expect(renderToStaticMarkup(<ThreadStatusBadge status="error" />)).not.toContain('is-blocked');
    expect(renderToStaticMarkup(<ThreadStatusBadge status="error" />)).not.toContain('Needs you');
    expect(renderToStaticMarkup(<ThreadStatusBadge status="error" />)).toContain('Error');
    expect(renderToStaticMarkup(<ThreadStatusBadge status="error" waitingOnUser />)).toContain('Error');
    expect(renderToStaticMarkup(<ThreadStatusBadge status="error" waitingOnUser />)).not.toContain('Needs you');
    expect(renderToStaticMarkup(<ThreadStatusBadge status="" />)).toBe('');
    expect(renderToStaticMarkup(<ThreadStatusBadge status="active" waitingOnUser />)).toContain('Needs you');
    expect(renderToStaticMarkup(<ThreadStatusBadge status="active" waitingOnUser />)).toContain('is-blocked');
    expect(renderToStaticMarkup(
      <ThreadStatusBadge
        status="active"
        waitingOnUser
        thinking={{ id: 'th', text: 'plan', startedAt: 1, updatedAt: 1 }}
      />
    )).toContain('Needs you');
    expect(renderToStaticMarkup(<BackgroundCommandsCard commands={[]} workflows={[]} />)).toBe('');
    const backgroundHtml = renderToStaticMarkup(
      <BackgroundCommandsCard
        workflows={[{
          id: 'wf',
          threadId: 't',
          turnId: 'turn',
          sourceSeqStart: 1,
          sourceSeqEnd: 1,
          startedAt: 1,
          createdAt: 1,
          kind: 'work',
          workKind: 'workflow',
          status: 'pending',
          itemId: 'wf',
          taskType: 'local_workflow',
          workflowName: 'Build plugin',
          description: 'Ship',
          model: null,
          taskStatus: 'running',
          workflow: null,
          usage: null,
          summary: null,
          error: null,
          completedAt: null
        }]}
        commands={[{
          id: 'bash',
          threadId: 't',
          turnId: 'turn',
          sourceSeqStart: 1,
          sourceSeqEnd: 1,
          startedAt: 1,
          createdAt: 1,
          kind: 'work',
          workKind: 'workflow',
          status: 'pending',
          itemId: 'bash',
          taskType: 'local_bash',
          workflowName: null,
          description: 'zcc plugin dev',
          model: null,
          taskStatus: 'running',
          workflow: null,
          usage: null,
          summary: null,
          error: null,
          completedAt: null
        }]}
      />
    );
    expect(backgroundHtml).toContain('data-testid="thread-background-commands"');
    expect(backgroundHtml).toContain('Background activity');
    expect(backgroundHtml).toContain('Build plugin');
    expect(backgroundHtml).toContain('zcc plugin dev');
  });

  it('keeps status beside the balanced title, with quiet metadata below', () => {
    const html = renderToStaticMarkup(
      <ThreadDetailHeading
        title="Hello"
        status={<ThreadStatusBadge status="active" thinking={{ id: 'th', text: '', startedAt: 1, updatedAt: 1 }} />}
        metadata={<ThreadDetailContext agent={{ providerId: 'codex', model: null, projectName: 'zcc', branchName: 'fix/header' }} />}
        overflow={<button type="button" data-testid="thread-overflow-trigger">…</button>}
      />
    );
    expect(html).toContain('<h1 title="Hello">Hello</h1>');
    expect(html).toContain('data-testid="thread-overflow-trigger"');
    expect(html).toContain('data-testid="thread-detail-status"');
    expect(html).not.toContain('data-testid="thread-detail-search"');
    expect(html).not.toContain('data-testid="thread-agents-crumb"');

    const css = readSourceText(fileURLToPath(new URL('../../styles/global.css', import.meta.url)));
    const header = css.slice(
      css.indexOf('.thread-detail-header {'),
      css.indexOf('.thread-status-badge .tab-agent-dot {')
    );
    expect(header).toContain('align-items: center;');
    expect(header).toContain('flex: 1 1 auto;');
    expect(header).toContain('font-weight: 600;');
    expect(header).not.toContain('.thread-detail-avatar');
    expect(header).toContain('.thread-context-trigger {');
    expect(header).toContain('@container thread-header (max-width: 480px)');
    expect(header).toContain('.thread-detail-search:focus-within input,');
    expect(header).toContain('.thread-detail-overflow-btn {');
    expect(header).toContain('.thread-detail-overflow-menu {');
    expect(header).toContain('z-index: 110;');
    expect(header).not.toContain('position: absolute;');
  });

  it('keeps bot context available without repeating technical metadata beside the title', () => {
    const html = renderToStaticMarkup(
      <ThreadDetailContext iconOnly agent={{ providerId: 'codex', model: null, projectName: 'Studio', branchName: 'release' }} />
    );
    expect(html).toContain('aria-label="Thread context"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain('thread-context-summary');
    expect(html).not.toContain('thread-context-identity');
  });

  it('shows agent, project, and branch as quiet metadata while keeping full context in a popover', () => {
    const html = renderToStaticMarkup(
      <ThreadDetailContext
        agent={{ providerId: 'claude-code', model: 'claude-opus-5[1m]', projectName: 'zcc', branchName: 'fix/header' }}
      />
    );
    expect(html).toContain('Claude Code · Opus 5 (1M)');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('fix/header');
    expect(html).toContain('Project: zcc');
    expect(html).toContain('data-testid="thread-header-meta"');
  });

  it('omits empty identity', () => {
    const html = renderToStaticMarkup(
      <ThreadDetailContext
        agent={{ providerId: null, model: null, projectName: null, branchName: null }}
      />
    );
    expect(html).toBe('');
  });

  it('keeps a context trigger when only the execution location is available', () => {
    for (const machineRemote of [true, false]) {
      const html = renderToStaticMarkup(<ThreadDetailContext agent={{
        providerId: null, model: null, projectName: 'Default Project', branchName: null,
        machineName: 'Devbox', machineRemote
      }} />);
      expect(html).toContain('aria-label="Thread context"');
      expect(html).toContain('Default Project');
    }
    const html = renderToStaticMarkup(<ThreadDetailContext agent={{
      providerId: null, model: null, projectName: null, branchName: null, machineName: 'Unavailable machine'
    }} />);
    expect(html).toContain('aria-label="Thread context"');
  });

  it('keeps the context trigger when only a project is known', () => {
    const chipsOnly = renderToStaticMarkup(
      <ThreadDetailContext
        agent={{ providerId: null, model: null, projectName: 'zcc', branchName: null }}
      />
    );
    expect(chipsOnly).toContain('data-testid="thread-context-trigger"');
    expect(chipsOnly).not.toContain('data-testid="thread-detail-meta"');
    expect(chipsOnly).not.toContain('Branch:');

  });

  it('passes waitingOnUser through the status badge', () => {
    const html = renderToStaticMarkup(
      <ThreadStatusBadge status="active" waitingOnUser />
    );
    expect(html).toContain('Needs you');
    expect(html).toContain('is-blocked');
  });

  it('passes thinking through the status badge', () => {
    const html = renderToStaticMarkup(
      <ThreadStatusBadge
        status="active"
        thinking={{ id: 'th', text: 'plan', startedAt: 1, updatedAt: 1 }}
      />
    );
    expect(html).toContain('Thinking');
    expect(html).toContain('is-working');
    expect(html).not.toContain('Planning next move');
  });

  it('opens the secondary panel Diff pin from Review', () => {
    const source = readSourceText(fileURLToPath(new URL('../../views/threads/ThreadDetailView.tsx', import.meta.url)));
    expect(source).toContain("selectPin('diff')");
    expect(source).toContain("onOpenPlan={() => activateTool('plan')}");
    expect(source).toContain('<ThreadPlanPanel');
    expect(source).not.toContain('shouldAutoOpenThreadPlanPanel');
    expect(source).toContain('showPlanPin');
    expect(source).toContain('<ThreadExplorerTab');
    expect(source).toContain('<ThreadInboxTab');
    expect(source).toContain('thread-secondary-show');
    expect(source).toContain('<ThreadDetailHeading');
    expect(source).toContain('<ThreadDetailSearch');
    expect(source).toContain('<ThreadStatusBadge');
    expect(source).toContain('thinking={thinking}');
    expect(source).toContain('<ThreadDetailOverflow');
    expect(source).toContain('createCoalescedRunner');
    expect(source).toContain('<ThreadDetail key={threadId} threadId={threadId} />');
    expect(source).toContain('resolveTimelinePollRows');
    expect(source).toContain('loadThreadDetailProgressively');
    expect(source).not.toContain('/* keep last */');
    const load = readSourceText(fileURLToPath(new URL('../../views/threads/thread-detail-load.ts', import.meta.url)));
    expect(load).toContain('applyTimelineDelta');
    expect(load).toContain('retainLatestTimelineWindow');
    expect(source).toContain('afterSequence');
    expect(source).toContain("if ((payload as { id: unknown }).id === threadId) scheduleDelta()");
    expect(source).not.toContain('setInterval');
    expect(source).not.toContain('if (cancelled || my !== gen) return;');
  });

  it('keeps the secondary panel a sibling of the main column', () => {
    const source = readSourceText(fileURLToPath(new URL('../../views/threads/ThreadDetailView.tsx', import.meta.url)));
    expect(source).toContain('thread-detail-main');
    expect(source).toContain('thread-detail-split');
    expect(source).toContain('<ThreadSecondaryPanel');
    const mountAt = source.indexOf('{hostedSecondary || !showSecondaryPanel ? null : secondaryPanelNode}');
    const splitAt = source.indexOf('className="thread-detail-split"');
    const mainAt = source.indexOf('ref={mainRef}');
    const bodyAt = source.indexOf('className="thread-detail-body"');
    expect(mountAt).toBeGreaterThan(-1);
    expect(splitAt).toBeGreaterThan(-1);
    expect(mainAt).toBeGreaterThan(splitAt);
    expect(bodyAt).toBeGreaterThan(mainAt);
    expect(mountAt).toBeGreaterThan(bodyAt);
  });

  it('keeps the thread-detail-header in the left column of the split', () => {
    const source = readSourceText(fileURLToPath(new URL('../../views/threads/ThreadDetailView.tsx', import.meta.url)));
    const splitAt = source.indexOf('className="thread-detail-split"');
    const mainAt = source.indexOf('ref={mainRef}');
    const headerAt = source.indexOf('className="thread-detail-header thread-detail-header--balanced"');
    const bodyAt = source.indexOf('className="thread-detail-body"');
    expect(splitAt).toBeGreaterThan(-1);
    expect(mainAt).toBeGreaterThan(splitAt);
    expect(headerAt).toBeGreaterThan(mainAt);
    expect(bodyAt).toBeGreaterThan(headerAt);

    const css = readSourceText(fileURLToPath(new URL('../../styles/global.css', import.meta.url)));
    expect(css).toContain('.thread-detail-split {');
    expect(css).toContain('.thread-detail-view.is-secondary-maximized > .thread-detail-split > :is(.thread-tool-main, .thread-tool-main--legacy) > .thread-detail-main {\n  display: none;');
    expect(css).toContain('.thread-detail-view.is-secondary-open:not(.is-secondary-maximized) .thread-detail-split');
    expect(css).toContain('.agent-terminal-modal > .modal-header');
  });

  it('keeps the transcript, workspace banner, and composer in one column', () => {
    const source = readSourceText(fileURLToPath(new URL('../../views/threads/ThreadDetailView.tsx', import.meta.url)));
    const columnAt = source.indexOf('className="thread-detail-column"');
    expect(columnAt).toBeGreaterThan(-1);
    expect(source).not.toContain('ThreadTableOfContents');
    expect(source).not.toContain('thread-toc');
    expect(source).not.toContain('useThreadGitActions');
    expect(source).not.toContain('Rewind');
    expect(source).not.toContain('side-chat');
    expect(source).not.toContain('ThreadConversationToc');
    expect(source).toContain('TIMELINE_SEGMENT_LIMIT = 20');
    expect(source).toContain('onLoadOlder');
    expect(source).not.toContain('thread-load-older');
    const column = source.slice(columnAt);
    expect(column).toContain('<ThreadTimeline');
    expect(column).toContain('loadError={loadError}');
    expect(column).toContain('planExecution={timelinePlanExecution(threadId, durablePlan)}');
    expect(column).toContain('<ThreadWorkspaceBanner');
    expect(column).toContain('<ThreadCommandComposer');
    expect(source).toContain('executionModeRequested={executionModeRequested}');
    expect(source).toContain('inFlightRetry={inFlightRetry}');
    expect(source).toContain('autoFocus={autoFocusComposer && !embedded && pane?.isFocused !== false && pendingInteractions.length === 0}');
    expect(column).toContain('thread-composer-dock');
    const dockAt = column.indexOf('thread-composer-dock');
    const bannerAt = column.indexOf('<ThreadWorkspaceBanner');
    const composerAt = column.indexOf('<ThreadCommandComposer');
    expect(bannerAt).toBeGreaterThan(dockAt);
    expect(composerAt).toBeGreaterThan(bannerAt);
    expect(column).toContain('<ThreadPromptModeCard');
    expect(column).toContain('<ThreadTodoCard');
    expect(column).toContain('composerVisibleTodos(todos, durablePlan?.tasks.length');
    expect(source).toContain('product.threads.cancelPlan');
    expect(source).toContain('livePlan={livePlan}');
    expect(source).toContain('isLivePlanFilePath');
    expect(source).not.toContain('ThreadPromptModeChip');

    const css = readSourceText(fileURLToPath(new URL('../../styles/global.css', import.meta.url)));
    const mainCss = css.match(/^\.thread-detail-main \{[^}]*\}/m)?.[0];
    expect(mainCss).toContain('padding: 16px 20px 6px;');
    const columnCss = css.slice(
      css.indexOf('.thread-detail-column {'),
      css.indexOf('.thread-detail-column > .thread-composer-dock')
    );
    expect(columnCss).toContain('height: 100%;');
    expect(columnCss).toContain('overflow: hidden;');
    expect(css).toContain('.thread-composer-dock {');
    expect(css).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(css).toContain('.thread-composer-stack-card');
    expect(css).toContain('.thread-prompt-mode-card');
    expect(css).toContain('.thread-pending-banner-plan');
    expect(css).toContain('.thread-plan-panel');
    expect(css).toContain('.thread-timeline-load-error');
    expect(css).toContain('.thread-timeline-load-retry');
    expect(css).toContain('.thread-plan-status');
    expect(css).toContain('.thread-plan-execution');
    expect(css).toContain('.thread-todo-checklist');
    const workingIndicator = css.slice(
      css.indexOf('.thread-working-indicator {'),
      css.indexOf('.thread-working-indicator > summary.thread-working-indicator-header {')
    );
    expect(workingIndicator).toContain('padding: 8px 0;');
    expect(workingIndicator).not.toContain('.thread-working-indicator-gutter');
    const thinkingDetails = css.slice(
      css.indexOf('.thread-thinking-details {'),
      css.indexOf('.thread-file-hunk,')
    );
    expect(thinkingDetails).toContain('border-left: 1px solid var(--border);');
    const mentionPopover = css.slice(
      css.indexOf('.thread-detail-view .mention-popover,'),
      css.indexOf('.composer-typeahead-section + .composer-typeahead-section {')
    );
    expect(mentionPopover).toContain('top: auto;');
    expect(mentionPopover).toContain('bottom: calc(100% + 8px);');
    expect(mentionPopover).toContain('.launch-modal .mention-popover');
    expect(css).toContain('.composer-typeahead-heading {');
    expect(css).toContain('.composer-typeahead-rows {');
    expect(css).toContain('flex-shrink: 9999;');
    const assistantActions = css.slice(
      css.indexOf('.thread-timeline-row.is-assistant .thread-message-actions {'),
      css.indexOf('.thread-timeline-row:hover .thread-message-actions')
    );
    // Assistant bars stay in flow so they never paint over the next prompt.
    expect(assistantActions).toContain('position: relative;');
    expect(assistantActions).not.toContain('position: absolute;');
    expect(assistantActions).not.toContain('top: 100%;');
    expect(assistantActions).toContain('justify-content: flex-end;');
    const userActions = css.slice(
      css.indexOf('.thread-timeline-row.is-user .thread-message-actions {'),
      css.indexOf('.thread-timeline-row.is-assistant .thread-message-actions {')
    );
    expect(userActions).toContain('position: absolute;');
    expect(userActions).toContain('right: 0;');
    expect(userActions).not.toContain('left: 0;');
    expect(userActions).toContain('top: 100%;');
    expect(userActions).toContain('padding: 6px 0 4px;');
    const hiddenActions = css.slice(
      css.indexOf('.thread-message-actions {'),
      css.indexOf('.thread-timeline-row.is-user .thread-message-actions {')
    );
    expect(hiddenActions).toContain('pointer-events: none;');
    const hoverActions = css.slice(
      css.indexOf('.thread-timeline-row:hover .thread-message-actions,'),
      css.indexOf('.thread-message-request-label {')
    );
    expect(hoverActions).toContain('pointer-events: auto;');
    const actionBtn = css.slice(
      css.indexOf('.thread-message-action {'),
      css.indexOf('.thread-unread-divider {')
    );
    expect(actionBtn).toContain('padding: 4px;');
    expect(css).toContain('.thread-timeline-item.is-user,\n.thread-timeline-item.is-assistant {\n  align-items: flex-start;');
    const assistantRow = css.slice(
      css.indexOf('.thread-timeline-row.is-assistant {'),
      css.indexOf('.thread-timeline-row.is-user {')
    );
    expect(assistantRow).toContain('width: fit-content;');
    expect(assistantRow).toContain('max-width: 100%;');
    expect(css).toContain('.thread-timeline-row.is-user {\n  position: relative;\n  width: 100%;\n  max-width: 100%;');
    const timelinePane = css.slice(
      css.indexOf('.thread-detail-timeline {\n  flex: 1 1 auto;'),
      css.indexOf('.thread-detail-timeline > * + * {')
    );
    expect(timelinePane).toContain('display: block;');
    expect(timelinePane).toContain('overflow-x: clip;');
    expect(timelinePane).toContain('overflow-y: auto;');
    expect(timelinePane).not.toContain('display: flex;');
    const stickyUser = css.slice(
      css.indexOf('.thread-timeline-current-turn > .thread-timeline-item.is-user {'),
      css.indexOf('.thread-timeline-row {')
    );
    expect(stickyUser).toContain('position: sticky;');
    expect(stickyUser).toContain('top: 0;');
    expect(stickyUser).toContain('z-index: 4;');
    expect(stickyUser).toContain('background: var(--bg-base);');
    expect(stickyUser).toContain('.app-shell.shell-inset .thread-timeline-current-turn > .thread-timeline-item.is-user,');
    expect(stickyUser).toContain('background: var(--bg-panel);');
    expect(stickyUser).toContain('.thread-timeline-current-turn > .thread-timeline-item.is-user[data-sticky-prompt] {\n  position: sticky;');
    expect(stickyUser.split('}')[0]).not.toContain('position: sticky;');
    const assistantBubble = css.slice(
      css.indexOf('.thread-timeline-row.is-assistant .thread-timeline-bubble {'),
      css.indexOf('.thread-timeline-row.is-user .thread-timeline-bubble {')
    );
    expect(assistantBubble).toContain('border-radius: 16px;');
    expect(assistantBubble).not.toContain('border: 1px solid var(--border);');
    const userBubble = css.slice(
      css.indexOf('.thread-timeline-row.is-user .thread-timeline-bubble {'),
      css.indexOf('.thread-timeline-row .inbox-md,')
    );
    expect(userBubble).toContain('border: 1px solid var(--border);');
    expect(userBubble).toContain('background: var(--bg-elevated, var(--bg-background));');
    expect(userBubble).toContain('border-radius: 12px;');
    expect(css).not.toMatch(/\.thread-timeline-item:(?:hover|focus-within)[^{]*\{[^}]*z-index/);
    const bubbleLayer = css.slice(css.indexOf('.thread-timeline-bubble {'), css.indexOf('.thread-timeline-row.is-assistant .thread-timeline-bubble {'));
    expect(bubbleLayer).toContain('isolation: isolate;');
    const actions = css.match(/\.thread-message-actions\s*\{[^}]*z-index:\s*(\d+)/)?.[1];
    const sticky = css.match(/\.thread-timeline-current-turn > \.thread-timeline-item\.is-user\[data-sticky-prompt\]\s*\{[^}]*z-index:\s*(\d+)/)?.[1];
    expect(Number(actions)).toBeGreaterThan(Number(sticky));
    expect(css).toContain('.thread-detail-timeline {\n  user-select: text;');
    expect(css).not.toContain('.thread-toc');
  });

  it('gives mermaid diagrams a definite thread-bubble width so they cannot resize-loop', () => {
    const mermaid = readSourceText(fileURLToPath(new URL('../MermaidDiagram.tsx', import.meta.url)));
    expect(mermaid).toContain('mermaidSvgLayout');
    expect(mermaid).toContain('inbox-mermaid-frame');
    expect(mermaid).toContain('flowchart: { useMaxWidth: false }');
    expect(mermaid).toContain('loadMermaidSvg');
    expect(mermaid).toContain('readMermaidSvgCache');
    expect(mermaid).not.toMatch(/setSvg\(null\)/);

    const markdown = readSourceText(fileURLToPath(new URL('../MarkdownContent.tsx', import.meta.url)));
    expect(markdown).toContain('renderFencedPre');
    expect(markdown).toContain('useCallback');

    const css = readSourceText(fileURLToPath(new URL('../../styles/global.css', import.meta.url)));
    const mermaidRow = css.slice(
      css.indexOf('.thread-timeline-row:has(.inbox-mermaid)'),
      css.indexOf('.thread-timeline-row .inbox-mermaid,')
    );
    expect(mermaidRow).toContain('width: 100%;');
    expect(mermaidRow).toContain('max-width: 100%;');
    expect(css).toContain('.inbox-mermaid-frame.is-sized svg');
    expect(css).toContain('position: absolute;');
    const fencedPre = css.slice(
      css.indexOf('.inbox-md pre {'),
      css.indexOf('.inbox-md pre code,')
    );
    expect(fencedPre).toContain('color: #e6edf3;');
    expect(css).toContain('.inbox-mermaid-source {\n  text-align: left;\n  margin: 0;\n  color: #e6edf3;');
  });

  it('keeps the transcript scrollbar invisible at rest and paints it only while scrolling', () => {
    const source = readSourceText(fileURLToPath(new URL('./ThreadTimeline.tsx', import.meta.url)));
    expect(source).toContain('thread-detail-timeline thread-scrollbar');
    expect(source).toContain('markTransientScrollbarScrolling');
    expect(source).toContain('clearTransientScrollbarScrolling');
    expect(source).toContain('!searchHitRowId && shouldStickToBottom');
    expect(source).toContain('initialOpen');
    expect(source).toContain('useLayoutEffect');
    expect(source).toContain('pinScrollToBottom');
    expect(source).toContain('new ResizeObserver(pin)');

    const css = readSourceText(fileURLToPath(new URL('../../styles/global.css', import.meta.url)));
    const scrollbar = css.slice(
      css.indexOf('.thread-scrollbar {'),
      css.indexOf('.thread-timeline-turn {')
    );
    expect(scrollbar).toContain('scrollbar-color: transparent transparent;');
    expect(scrollbar).toContain('.thread-scrollbar[data-scrollbar-scrolling="true"]');
    expect(scrollbar).toContain('color-mix(in oklab, var(--text-primary) 20%, transparent)');
    expect(scrollbar).not.toContain('scrollbar-width: none;');
  });

  it('can render the same thread surface embedded in the Agents list monitor', () => {
    const source = readSourceText(fileURLToPath(new URL('../../views/threads/ThreadDetailView.tsx', import.meta.url)));
    expect(source).toContain('export function ThreadDetail(');
    expect(source).toContain('embedded = false');
    expect(source).toContain('thread-detail-view--embedded');
    expect(source).toContain('thread-detail-view--modal');
    expect(source).toContain('modal = false');
    expect(source).not.toContain('data-testid="thread-modal-close"');
    expect(source).not.toContain('data-testid="thread-modal-fullscreen"');
    expect(source).toContain("data-embedded={embedded ? 'true' : undefined}");
    expect(source).toContain('void copyText(text)');
    expect(source).not.toContain('navigator.clipboard');
    expect(source).toContain('route.isProjectFocused ? route.focusedProjectId');
    expect(source).toContain('pendingChildThreads(threads, threadId)');
    expect(source).not.toContain('useThreads((s) => s.threads.filter');
    expect(source).toContain('lastReadSeq: typeof timeline?.lastReadSeq === \'number\' ? timeline.lastReadSeq : existing?.lastReadSeq ?? null');
    expect(source).toContain('useThreads.getState().upsert({ ...existing, lastReadSeq: seq })');
    const css = readSourceText(fileURLToPath(new URL('../../styles/global.css', import.meta.url)));
    expect(css).toContain('.thread-detail-view--embedded');
    expect(css).toContain('.thread-detail-view--modal');
    expect(css).toContain('.thread-detail-view--modal .thread-timeline-current-turn > .thread-timeline-item.is-user {\n  background: var(--bg-panel);\n}');
    expect(css).toContain('.agent-monitor.is-thread');
    expect(css).toContain('.agent-monitor.is-agent-session');
    expect(css).toContain('.agent-monitor-terminal.is-thread');
    expect(css).toContain('.agent-monitor-terminal.is-agent-session');
  });
});
