import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk';
import { clearPluginSlots, interpretPluginApp } from '../../../plugins/plugin-slots.js';
import { WorkRowBody } from './WorkRowBody.js';
import { ThreadGoalBanner, ThreadWorkingIndicator } from './ThreadBanners.js';
import { ConversationRow } from './ConversationRow.js';
import { TimelineTitleView, stopTitleEvent } from './TimelineTitleView.js';
import { mentionPillLabel } from './mention-pills.js';
import { imageContentTypeFromPath, imagePreviewSrc, resolveQuestionAnswer } from './work-row-helpers.js';
import { decorationText, isPastWorkRow, titleSegmentClass } from './timeline-title.js';
import { firstUnreadRowId, isNearBottom, pinScrollToBottom, shouldStickToBottom } from './timeline-scroll.js';

const workBase = {
  threadId: 't1',
  turnId: 'turn-1',
  sourceSeqStart: 1,
  sourceSeqEnd: 1,
  startedAt: 1,
  createdAt: 1,
  kind: 'work' as const,
  callId: 'c1'
};

describe('timeline title helpers', () => {
  it('formats decorations and CSS classes', () => {
    expect(decorationText({ kind: 'diff-stats', added: 1, removed: 0 }, 0)).toBe('+1 −0');
    expect(decorationText({ kind: 'diff-stats', added: 0, removed: 0 }, 0)).toBeNull();
    expect(decorationText({ kind: 'status', status: 'error', durationMs: null, emphasis: false }, 0)).toBe('error');
    expect(decorationText({
      kind: 'summary-status',
      errorCount: 1,
      interruptedCount: 2
    }, 0)).toBe('1 error, 2 interrupted');
    expect(decorationText({
      kind: 'summary-status',
      errorCount: 2,
      interruptedCount: 0
    }, 0)).toBe('2 errors');
    expect(decorationText({ kind: 'duration', startedAt: 0, completedAt: 1000, em: false }, 0)).toEqual(expect.any(String));
    expect(titleSegmentClass({ em: true, accent: 'file', truncate: true, shimmer: true }))
      .toBe('is-em is-shimmer is-truncate accent-file');
    expect(isPastWorkRow({ kind: 'work', status: 'completed' })).toBe(true);
    expect(isPastWorkRow({ kind: 'system', status: 'error' })).toBe(false);
    expect(isPastWorkRow({ kind: 'conversation' })).toBe(false);
  });
});

describe('WorkRowBody', () => {
  it('renders command output as a terminal block', () => {
    const html = renderToStaticMarkup(
      <WorkRowBody row={{
        ...workBase,
        id: 'c1',
        workKind: 'command',
        status: 'pending',
        command: 'ls -la',
        cwd: null,
        source: 'user',
        output: 'README.md',
        exitCode: null,
        completedAt: null,
        approvalStatus: null,
        activityIntents: []
      }} />
    );
    expect(html).toContain('$ ls -la');
    expect(html).toContain('README.md');
    expect(html).toContain('source: user');
    expect(html).toContain('thread-code-card');
    expect(html).toContain('thread-expandable-line');
    expect(html).toContain('thread-timeline-work-body');
  });

  it('keeps a long bash one-liner in an expandable code card', () => {
    const command = 'for d in */; do name="${d%/}"; echo "$name"; git -C "$d" status -sb; done';
    const html = renderToStaticMarkup(
      <WorkRowBody row={{
        ...workBase,
        id: 'c-long',
        workKind: 'command',
        status: 'pending',
        command,
        cwd: null,
        source: null,
        output: '',
        exitCode: null,
        completedAt: null,
        approvalStatus: null,
        activityIntents: []
      }} />
    );
    expect(html).toContain('thread-code-card thread-terminal-output');
    expect(html).toContain('thread-expandable-line');
    expect(html).toContain('$ for d in */');
    expect(html).toContain('git -C');
    expect(html).not.toContain('thread-terminal-cmd');
  });

  it('renders exit codes and string tool args in a code card', () => {
    const command = renderToStaticMarkup(
      <WorkRowBody row={{
        ...workBase,
        id: 'c-exit',
        workKind: 'command',
        status: 'completed',
        command: '',
        cwd: null,
        source: null,
        output: 'ok',
        exitCode: 0,
        completedAt: 2,
        approvalStatus: null,
        activityIntents: []
      }} />
    );
    expect(command).toContain('thread-code-card');
    expect(command).toContain('exit 0');
    expect(command).not.toContain('thread-expandable-line');
    const tool = renderToStaticMarkup(
      <WorkRowBody row={{
        ...workBase,
        id: 'tool-str',
        workKind: 'tool',
        status: 'completed',
        toolName: 'Bash',
        toolArgs: { command: 'echo hi' },
        output: 'hi',
        completedAt: 2,
        approvalStatus: null,
        activityIntents: []
      }} />
    );
    expect(tool).toContain('thread-code-card thread-tool-detail');
    expect(tool).toContain('echo hi');
    expect(renderToStaticMarkup(
      <WorkRowBody row={{
        ...workBase,
        id: 'tool-empty',
        workKind: 'tool',
        status: 'completed',
        toolName: 'Nop',
        toolArgs: null,
        output: '',
        completedAt: 2,
        approvalStatus: null,
        activityIntents: []
      }} />
    )).toContain('Nop');
  });

  it('renders file-change hunks and stats', () => {
    const html = renderToStaticMarkup(
      <WorkRowBody row={{
        ...workBase,
        id: 'fc1',
        workKind: 'file-change',
        status: 'completed',
        change: {
          path: 'README.md',
          kind: 'update',
          movePath: null,
          diff: '@@',
          diffStats: { added: 1, removed: 0 }
        },
        stdout: null,
        stderr: null,
        approvalStatus: null
      }} />
    );
    expect(html).toContain('README.md');
    expect(html).toContain('+1');
    expect(html).toContain('thread-inline-diff');
  });

  it('renders background-task workflow bodies', () => {
    const html = renderToStaticMarkup(
      <WorkRowBody row={{
        ...workBase,
        id: 'bg1',
        workKind: 'workflow',
        status: 'pending',
        itemId: 'bg-item',
        taskType: 'local_bash',
        workflowName: null,
        description: 'npm test',
        model: null,
        taskStatus: 'running',
        workflow: null,
        usage: null,
        summary: null,
        error: null,
        completedAt: null
      }} />
    );
    expect(html).toContain('thread-background-task-body');
    expect(html).toContain('npm test');
  });

  it('renders workflow progress and image stubs', () => {
    const workflow = renderToStaticMarkup(
      <WorkRowBody row={{
        ...workBase,
        id: 'wf1',
        workKind: 'workflow',
        status: 'pending',
        itemId: 'item-1',
        taskType: 'local_workflow',
        workflowName: 'Build',
        description: 'Ship it',
        model: null,
        taskStatus: 'running',
        workflow: {
          phases: [{ index: 1, title: 'Explore' }],
          agents: [{
            index: 1,
            label: 'Coder',
            state: 'running',
            model: 'default',
            attempt: 1,
            cached: false,
            lastProgressAt: 1
          }]
        },
        usage: null,
        summary: null,
        error: null,
        completedAt: null
      }} />
    );
    expect(workflow).toContain('Explore');
    expect(workflow).toContain('Coder');
    const image = renderToStaticMarkup(
      <WorkRowBody row={{
        ...workBase,
        id: 'img1',
        workKind: 'image-view',
        status: 'completed',
        path: 'shot.png',
        completedAt: 2
      }} />
    );
    expect(image).toContain('shot.png');
    expect(image).toContain('thread-image-stub');
  });

  it('renders pending questions and waiting approvals', () => {
    const question = renderToStaticMarkup(
      <WorkRowBody
        row={{
          ...workBase,
          id: 'q1',
          workKind: 'question',
          status: 'pending',
          interactionId: 'pi_1',
          lifecycle: 'pending',
          questions: [{
            id: 'q',
            prompt: 'Continue?',
            multiSelect: false,
            allowFreeText: true
          }],
          answers: null,
          statusReason: null
        }}
      />
    );
    expect(question).toBe('');
    expect(question).not.toContain('thread-question-input');
    const answered = renderToStaticMarkup(
      <WorkRowBody
        row={{
          ...workBase,
          id: 'q2',
          workKind: 'question',
          status: 'completed',
          interactionId: 'pi_1',
          lifecycle: 'answered',
          questions: [{
            id: 'q',
            prompt: 'Continue?',
            multiSelect: false,
            allowFreeText: true,
            options: [{ value: 'yes', label: 'Yes, ship it' }]
          }],
          answers: { q: { selected: ['yes'], freeText: 'ship it' } },
          statusReason: null
        }}
      />
    );
    expect(answered).toContain('Continue?');
    expect(answered).toContain('Yes, ship it');
    expect(answered).toContain('ship it');
    const approval = renderToStaticMarkup(
      <WorkRowBody row={{
        ...workBase,
        id: 'a1',
        workKind: 'approval',
        status: 'pending',
        interactionId: 'pi_2',
        approvalKind: 'file-edit',
        lifecycle: 'waiting',
        target: { itemId: 'item', toolName: 'Edit' }
      }} />
    );
    expect(approval).toBe('');
  });

  it('renders tool args and denied approvals without a fake approve control', () => {
    const tool = renderToStaticMarkup(
      <WorkRowBody row={{
        ...workBase,
        id: 'tool-1',
        workKind: 'tool',
        status: 'completed',
        toolName: 'Read',
        toolArgs: { path: 'README.md' },
        output: 'ok',
        completedAt: 2,
        approvalStatus: null,
        activityIntents: []
      }} />
    );
    expect(tool).toContain('Read');
    expect(tool).toContain('README.md');
    const denied = renderToStaticMarkup(
      <WorkRowBody row={{
        ...workBase,
        id: 'a2',
        workKind: 'approval',
        status: 'completed',
        interactionId: 'pi_3',
        approvalKind: 'file-edit',
        lifecycle: 'denied',
        target: { itemId: 'item', toolName: null }
      }} />
    );
    expect(denied).toBe('');
    expect(denied).not.toContain('Approve');
  });

  it('renders file-change stderr, workflow errors, and title-only web rows', () => {
    const file = renderToStaticMarkup(
      <WorkRowBody
        onOpenDiff={() => undefined}
        row={{
          ...workBase,
          id: 'fc2',
          workKind: 'file-change',
          status: 'completed',
          change: {
            path: 'a.ts',
            kind: 'update',
            movePath: null,
            diff: null,
            diffStats: { added: 0, removed: 1 }
          },
          stdout: null,
          stderr: 'conflict',
          approvalStatus: null
        }}
      />
    );
    expect(file).toContain('a.ts');
    expect(file).toContain('conflict');
    expect(file).toContain('thread-file-change-path');
    const workflow = renderToStaticMarkup(
      <WorkRowBody row={{
        ...workBase,
        id: 'wf2',
        workKind: 'workflow',
        status: 'completed',
        itemId: 'item-2',
        taskType: 'local_workflow',
        workflowName: null,
        description: '',
        model: null,
        taskStatus: 'failed',
        workflow: null,
        usage: null,
        summary: 'failed run',
        error: 'boom',
        completedAt: 3
      }} />
    );
    expect(workflow).toContain('failed run');
    expect(workflow).toContain('boom');
    expect(renderToStaticMarkup(
      <WorkRowBody row={{
        ...workBase,
        id: 'ws',
        workKind: 'web-search',
        status: 'completed',
        queries: ['q'],
        completedAt: 2
      }} />
    )).toBe('');
  });
});

describe('conversation and banners', () => {
  it('shows reply actions only on a finished reply in the contributing plugin’s thread', () => {
    const owner = 'reply-test';
    interpretPluginApp(owner, definePluginApp(app => {
      app.slots.messageAction({ id: 'save', title: 'Save reply', scope: 'owned-replies', run: () => {} });
      app.slots.messageAction({ id: 'common', title: 'Common action', run: () => {} });
    }));
    const row = { ...workBase, id: 'reply', kind: 'conversation' as const, role: 'assistant' as const,
      text: 'A reply', attachments: null, turnRequest: null, systemMessageKind: 'unlabeled' as const };
    const render = (originPluginId: string, streaming = false, reply: React.ComponentProps<typeof ConversationRow>['row'] = row, threadId = 't1') => renderToStaticMarkup(
      <ConversationRow threadId={threadId || undefined} originPluginId={originPluginId} streaming={streaming} row={reply} />
    );
    try {
      expect(render(owner)).toContain('Save reply');
      expect(render('another-plugin')).not.toContain('Save reply');
      expect(render('another-plugin')).toContain('Common action');
      expect(render(owner, true)).not.toContain('Save reply');
      expect(render(owner, false, {
        ...row, role: 'user', initiator: 'user', mentions: [], senderThreadId: null, systemMessageSubject: null,
        turnRequest: { kind: 'message', status: 'accepted', isGrouped: false }
      })).not.toContain('Save reply');
      expect(render(owner, false, row, '')).not.toContain('Save reply');
      expect(render(owner, false, { ...row, text: '' })).not.toContain('Save reply');
      expect(render(owner, false, { ...row, sourceSeqEnd: 0 })).not.toContain('Save reply');
    } finally {
      clearPluginSlots(owner);
    }
  });

  it('offers Preview without collapsing an assistant dump that starts with a file path', () => {
    const dump = `docs/architecture/high-level-architecture.md\n\n# Title\n${'x'.repeat(2100)}`;
    const html = renderToStaticMarkup(
      <ConversationRow
        threadId="t1"
        row={{
          ...workBase,
          id: 'a-preview',
          kind: 'conversation',
          role: 'assistant',
          text: dump,
          attachments: null,
          turnRequest: null
        }}
      />
    );
    expect(html).toContain('thread-open-file-preview');
    expect(html).toContain('Preview');
    expect(html).not.toContain('data-testid="thread-message-overflow"');
    expect(html).not.toContain('Show more');
  });

  it('turns assistant inline filenames into file-preview chips', () => {
    const html = renderToStaticMarkup(
      <ConversationRow
        threadId="t1"
        filePathHints={['docs/student-to-software-engineer.md']}
        row={{
          ...workBase,
          id: 'a-chip',
          kind: 'conversation',
          role: 'assistant',
          text: 'Wrote `student-to-software-engineer.md` with the 5 steps.',
          attachments: null,
          turnRequest: null
        }}
      />
    );
    expect(html).toContain('inbox-md-file-chip');
    expect(html).toContain('title="docs/student-to-software-engineer.md"');
  });

  it('does not offer Preview without a thread id or a leading file path', () => {
    const dump = `docs/architecture/high-level-architecture.md\n\n# Title\n${'x'.repeat(2100)}`;
    const noThread = renderToStaticMarkup(
      <ConversationRow
        row={{
          ...workBase,
          id: 'a-no-thread',
          kind: 'conversation',
          role: 'assistant',
          text: dump,
          attachments: null,
          turnRequest: null
        }}
      />
    );
    expect(noThread).not.toContain('thread-open-file-preview');
    expect(noThread).not.toContain('Show more');
    const prose = renderToStaticMarkup(
      <ConversationRow
        threadId="t1"
        row={{
          ...workBase,
          id: 'a-prose',
          kind: 'conversation',
          role: 'assistant',
          text: 'Done.',
          attachments: null,
          turnRequest: null
        }}
      />
    );
    expect(prose).not.toContain('thread-open-file-preview');
  });

  it('renders mention pills and copy chrome', () => {
    const html = renderToStaticMarkup(
      <ConversationRow
        onCopy={() => undefined}
        row={{
          ...workBase,
          id: 'u1',
          kind: 'conversation',
          role: 'user',
          text: 'Read README.md',
          attachments: null,
          initiator: 'user',
          senderThreadId: null,
          systemMessageKind: 'unlabeled',
          systemMessageSubject: null,
          turnRequest: { isGrouped: false, kind: 'message', status: 'accepted' },
          mentions: [{
            start: 5,
            end: 14,
            resource: { kind: 'path', source: 'workspace', entryKind: 'file', path: 'README.md', label: 'README.md' }
          }]
        }}
      />
    );
    expect(html).toContain('README.md');
    expect(html).toContain('thread-copy-message');
    expect(html).toContain('thread-timeline-row is-user');
    expect(html).toContain('thread-timeline-bubble');
  });

  it('renders compact image thumbs on a user message', () => {
    const html = renderToStaticMarkup(
      <ConversationRow
        projectId="proj-1"
        row={{
          ...workBase,
          id: 'u-img',
          kind: 'conversation',
          role: 'user',
          text: '',
          attachments: {
            webImages: 0,
            localImages: 1,
            localFiles: 0,
            imageUrls: [],
            localImagePaths: ['shot-1.png'],
            localFilePaths: []
          },
          initiator: 'user',
          senderThreadId: null,
          systemMessageKind: 'unlabeled',
          systemMessageSubject: null,
          turnRequest: { isGrouped: false, kind: 'message', status: 'accepted' },
          mentions: []
        }}
      />
    );
    expect(html).toContain('composer-image-thumbs');
    expect(html).toContain('/api/v1/projects/proj-1/attachments/content?path=shot-1.png');
  });

  it('lifts a dumped data-URL in the message body into a thumb', () => {
    const html = renderToStaticMarkup(
      <ConversationRow
        projectId="proj-1"
        row={{
          ...workBase,
          id: 'u-img-data',
          kind: 'conversation',
          role: 'user',
          text: 'see this\ndata:image/png;base64,iVBORw0KGgo=',
          attachments: null,
          initiator: 'user',
          senderThreadId: null,
          systemMessageKind: 'unlabeled',
          systemMessageSubject: null,
          turnRequest: { isGrouped: false, kind: 'message', status: 'accepted' },
          mentions: []
        }}
      />
    );
    expect(html).toContain('composer-image-thumbs');
    expect(html).toContain('data:image/png;base64,iVBORw0KGgo=');
    expect(html).toContain('see this');
    expect(html).not.toContain('>data:image/png;base64,iVBORw0KGgo=</');
  });

  it('groups actions on user messages and keeps inline actions on assistant child threads', () => {
    const user = renderToStaticMarkup(
      <ConversationRow
        threadId="t1"
        threadIdle
        onCopy={() => undefined}
        row={{
          ...workBase,
          id: 'u-edit',
          kind: 'conversation',
          role: 'user',
          text: 'Fix it',
          attachments: null,
          initiator: 'user',
          senderThreadId: null,
          systemMessageKind: 'unlabeled',
          systemMessageSubject: null,
          turnRequest: { isGrouped: false, kind: 'message', status: 'accepted' },
          mentions: []
        }}
      />
    );
    expect(user).toContain('aria-label="More message actions"');
    expect(user).toContain('aria-label="Copy message"');
    expect(user).not.toContain('aria-label="Reply in thread"');
    expect(user).not.toContain('thread-fork-message');
    const assistant = renderToStaticMarkup(
      <ConversationRow
        threadId="t1"
        parentThreadId="parent"
        onCopy={() => undefined}
        row={{
          ...workBase,
          id: 'a-fork',
          kind: 'conversation',
          role: 'assistant',
          text: 'Done.',
          attachments: null,
          turnRequest: null
        }}
      />
    );
    expect(assistant).toContain('thread-fork-message');
    expect(assistant).toContain('thread-send-to-main');
    expect(assistant).not.toContain('thread-add-to-chat');
    expect(assistant).toContain('thread-copy-message');
    expect(assistant).toContain('thread-timeline-bubble');
    expect(assistant).toContain('thread-timeline-row is-assistant');
  });

  it('renders host-backed thumbs for absolute local image paths instead of dumping the path', () => {
    const html = renderToStaticMarkup(
      <ConversationRow
        projectId="proj-1"
        threadId="t1"
        row={{
          ...workBase,
          id: 'u-img-abs',
          kind: 'conversation',
          role: 'user',
          text: 'see this',
          attachments: {
            webImages: 0,
            localImages: 1,
            localFiles: 0,
            imageUrls: [],
            localImagePaths: ['/tmp/shot.png'],
            localFilePaths: []
          },
          initiator: 'user',
          senderThreadId: null,
          systemMessageKind: 'unlabeled',
          systemMessageSubject: null,
          turnRequest: { isGrouped: false, kind: 'message', status: 'accepted' },
          mentions: []
        }}
      />
    );
    expect(html).toContain('composer-image-thumbs');
    expect(html).toContain('see this');
    expect(html).toContain('thread-image-stub');
    expect(html).not.toContain('/tmp/shot.png');
  });

  it('labels mentions from resource fields', () => {
    expect(mentionPillLabel({ resource: { kind: 'path', label: 'src' } })).toBe('src');
    expect(mentionPillLabel({ resource: { kind: 'path', path: 'a.ts' } })).toBe('a.ts');
    expect(mentionPillLabel({ resource: { kind: 'command', name: 'help' } })).toBe('help');
    expect(mentionPillLabel({ resource: { kind: 'thread', label: 'Hello' } })).toBe('Agent: Hello');
    expect(mentionPillLabel({})).toBe('');
  });

  it('builds image data URLs and question answers', () => {
    expect(imagePreviewSrc({ contentType: 'image/svg+xml', content: '<svg />' })).toContain('data:image/svg+xml');
    expect(imagePreviewSrc({ contentType: 'image/png', content: 'x' })).toBeNull();
    expect(imagePreviewSrc({ contentType: 'image/png', content: 'data:image/png;base64,abc' }))
      .toBe('data:image/png;base64,abc');
    expect(imagePreviewSrc({ contentType: 'image/png', content: 'abc', encoding: 'base64' }))
      .toBe('data:image/png;base64,abc');
    expect(imagePreviewSrc({ contentType: 'image/jpeg', content: 'abc', encoding: 'base64' }))
      .toBe('data:image/jpeg;base64,abc');
    expect(imagePreviewSrc({ contentType: 'image/svg+xml', content: 'PHN2Zy8+', encoding: 'base64' }))
      .toBe('data:image/svg+xml;base64,PHN2Zy8+');
    expect(imagePreviewSrc({ contentType: 'text/plain', content: 'x', encoding: 'base64' })).toBeNull();
    expect(imagePreviewSrc({ contentType: 'image/png', content: '', encoding: 'base64' })).toBeNull();
    expect(imageContentTypeFromPath('shot.PNG')).toBe('image/png');
    for (const [path, contentType] of [['photo.bmp', 'image/bmp'], ['photo.AVIF', 'image/avif']]) {
      expect(imageContentTypeFromPath(path)).toBe(contentType);
      expect(imagePreviewSrc({ contentType, content: 'YWJj', encoding: 'base64' }))
        .toBe(`data:${contentType};base64,YWJj`);
    }
    expect(imageContentTypeFromPath('docs/logo.svg')).toBe('image/svg+xml');
    expect(imageContentTypeFromPath('a.ts')).toBeNull();
    expect(resolveQuestionAnswer(' yes ', ['Continue?'])).toBe('yes');
    expect(resolveQuestionAnswer('  ', ['Continue?'])).toBe('Continue?');
  });

  it('shows thinking and goal chips', () => {
    const withText = renderToStaticMarkup(
      <ThreadWorkingIndicator status="active" thinking={{ id: 'th', text: 'Planning', startedAt: 1, updatedAt: 1 }} />
    );
    expect(withText).toContain('Thinking…');
    expect(withText).toContain('Planning');
    expect(withText).toContain('<details');
    expect(withText).toContain('thread-timeline-work-chevron');
    expect(withText).toContain('thread-thinking-details');
    expect(renderToStaticMarkup(
      <ThreadWorkingIndicator
        status="active"
        thinking={{ id: 'th', text: 'Planning', startedAt: 1, updatedAt: 1 }}
        waitingOnUser
      />
    )).toBe('');
    expect(renderToStaticMarkup(
      <ThreadWorkingIndicator status="active" thinking={{ id: 'th', text: '  ', startedAt: 1, updatedAt: 1 }} />
    )).toContain('Thinking…');
    expect(renderToStaticMarkup(
      <ThreadWorkingIndicator status="starting" thinking={{ id: 'th', text: 'Plan first.', startedAt: 1, updatedAt: 1 }} />
    )).toContain('Thinking…');
    const plainThinking = renderToStaticMarkup(
      <ThreadWorkingIndicator status="active" thinking={null} />
    );
    expect(plainThinking).toContain('Planning next move…');
    expect(plainThinking).toContain('thread-activity-spark');
    expect(plainThinking).not.toContain('thread-thinking-peek');
    expect(withText).toContain('thread-thinking-peek');
    expect(plainThinking).not.toContain('thread-timeline-work-chevron');
    expect(withText).toContain('thread-activity-label');
    expect(renderToStaticMarkup(
      <ThreadGoalBanner goal={{
        sourceSeq: 1,
        updatedAt: 1,
        objective: 'Ship the UI',
        status: 'active',
        tokenBudget: null,
        tokensUsed: 0,
        timeUsedSeconds: 0
      }} />
    )).toContain('Ship the UI');
  });
});

describe('title view and scroll helpers', () => {
  it('renders file accents and duration decorations', () => {
    const html = renderToStaticMarkup(
      <TimelineTitleView
        now={2000}
        title={{
          segments: [{ text: 'Edited ', em: false, shimmer: false, truncate: false }, {
            text: 'README.md',
            em: true,
            shimmer: false,
            truncate: true,
            accent: 'file'
          }],
          decorations: [{ kind: 'diff-stats', added: 1, removed: 0 }],
          tone: 'default',
          action: { kind: 'open-file-diff', path: 'README.md' },
          plain: 'Edited README.md'
        }}
        onAction={() => undefined}
      />
    );
    expect(html).toContain('accent-file');
    expect(html).toContain('README.md');
    expect(html).toContain('+1 −0');
    const preview = renderToStaticMarkup(
      <TimelineTitleView
        now={0}
        title={{
          segments: [
            { text: 'Read ', em: false, shimmer: false, truncate: false },
            { text: 'src/a.ts', em: true, shimmer: false, truncate: true, accent: 'file' }
          ],
          decorations: [],
          tone: 'default',
          action: { kind: 'open-file-preview', path: 'src/a.ts' },
          plain: 'Read src/a.ts'
        }}
        onAction={() => undefined}
      />
    );
    expect(preview).toContain('thread-open-file-preview');
    expect(preview).toContain('Preview');
    expect(preview).toContain('src/a.ts');
    const linked = renderToStaticMarkup(
      <TimelineTitleView
        now={0}
        title={{
          segments: [{
            text: 'parent',
            em: false,
            shimmer: false,
            truncate: false,
            link: { kind: 'thread', threadId: 't2' }
          }],
          decorations: [],
          tone: 'default',
          action: null,
          plain: 'parent'
        }}
        onLink={() => undefined}
      />
    );
    expect(linked).toContain('thread-timeline-title-link');
  });

  it('detects sticky-bottom and unread boundaries', () => {
    expect(isNearBottom({ scrollTop: 100, scrollHeight: 140, clientHeight: 40 })).toBe(true);
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 400, clientHeight: 40 })).toBe(false);
    expect(shouldStickToBottom({ isBusy: true, userPinnedAway: false })).toBe(true);
    expect(shouldStickToBottom({ isBusy: true, userPinnedAway: true })).toBe(false);
    expect(shouldStickToBottom({ isBusy: false, userPinnedAway: false })).toBe(false);
    expect(shouldStickToBottom({ isBusy: false, userPinnedAway: false, initialOpen: true })).toBe(true);
    expect(shouldStickToBottom({ isBusy: false, userPinnedAway: true, initialOpen: true })).toBe(false);
    expect(shouldStickToBottom({ isBusy: false, streaming: true, userPinnedAway: false })).toBe(true);
    const pane = { scrollTop: 0, scrollHeight: 400, clientHeight: 40 };
    pinScrollToBottom(pane);
    expect(pane.scrollTop).toBe(360);
    pinScrollToBottom(pane);
    expect(pane.scrollTop).toBe(360);
    const short = { scrollTop: 0, scrollHeight: 20, clientHeight: 40 };
    pinScrollToBottom(short);
    expect(short.scrollTop).toBe(0);
    expect(firstUnreadRowId([{ id: 'a', sourceSeqStart: 1 }, { id: 'b', sourceSeqStart: 5 }], 3)).toBe('b');
    expect(firstUnreadRowId([{ id: 'a', sourceSeqStart: 1 }], 0)).toBeNull();
    const prevented = { preventDefault() { this.ok = true; }, stopPropagation() { this.stopped = true; }, ok: false, stopped: false };
    stopTitleEvent(prevented);
    expect(prevented.ok).toBe(true);
    expect(prevented.stopped).toBe(true);
  });
});
