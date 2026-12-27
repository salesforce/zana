import { definePluginApp } from '@zana-ai/zcc-plugin-sdk/app';
import { CommentsTool, HistoryTool } from './src/app/ReviewTools.js';
import { DOC_PANEL_ACTION } from './src/app/Agents.js';
import { DirectiveCard, NAV_PATH, NavPanel, ProjectTab, ThreadPanel, saveMessageAsDoc } from './src/app/slots.js';
import projectMarkerCss from '@zana-ai/zcc-ui/project-marker.css';
import { DESIGN_DOCS_STYLES } from './src/app/styles.js';

const STYLES = `${projectMarkerCss}\n${DESIGN_DOCS_STYLES}`;

const STYLE_TAG_ID = 'design-docs-plugin-styles';

export function injectStyles(): void {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById(STYLE_TAG_ID);
  if (existing instanceof HTMLStyleElement) {
    existing.textContent = STYLES;
    return;
  }
  const tag = document.createElement('style');
  tag.id = STYLE_TAG_ID;
  tag.textContent = STYLES;
  document.head.appendChild(tag);
}

injectStyles();

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: 'design-docs',
    title: 'Design Docs',
    icon: 'DraftingCompass',
    path: NAV_PATH,
    component: NavPanel
  });
  // The Design tab can run in its own window; the host card stands in for it meanwhile.
  app.slots.projectTab({
    id: 'design',
    label: 'Design',
    icon: 'DraftingCompass',
    header: 'custom',
    component: ProjectTab,
    detachable: true
  });
  app.slots.messageDirective({
    id: 'design-doc',
    hideInAssistant: true,
    component: DirectiveCard
  });
  app.slots.threadPanelAction({
    id: DOC_PANEL_ACTION,
    title: 'Design doc',
    icon: 'DraftingCompass',
    layout: 'flush',
    scopes: ['thread', 'agent-session'],
    component: ThreadPanel
  });
  app.slots.threadPanelAction({
    id: 'doc-comments', title: 'Comments', icon: 'MessageSquare', layout: 'flush',
    scopes: ['plugin-page'], pages: [NAV_PATH, 'design'], component: CommentsTool
  });
  app.slots.threadPanelAction({
    id: 'doc-history', title: 'History', icon: 'History', layout: 'flush',
    scopes: ['plugin-page'], pages: [NAV_PATH, 'design'], component: HistoryTool
  });
  app.slots.messageAction({
    id: 'save-design-doc',
    title: 'Save as design doc',
    icon: 'FilePlus',
    run: saveMessageAsDoc
  });
});
