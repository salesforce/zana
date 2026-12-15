import type { AppConfig } from '@zana-ai/zcc-domain/product';
import type { SettingsSearchEntry, SettingsValueSnapshot } from '../types';

const onOff = (read: (c: AppConfig) => boolean | undefined, fallback = false) =>
  (s: SettingsValueSnapshot) => ((read(s.config) ?? fallback) ? 'On' : 'Off');

const VOICE_MODELS = ['gpt-transcribe (Codex)', 'whisper-1', 'gpt-4o-transcribe', 'gpt-4o-mini-transcribe'] as const;

export const entries: readonly SettingsSearchEntry[] = [
  {
    id: 'experimental.thread-communication-section', section: 'experimental', anchor: 'thread-communication',
    label: 'Thread communication', kind: 'subsection', help: 'Threads can exchange messages with threads and CLI Agents in the same project. Every message waits for your review before delivery. Existing CLI-to-CLI messaging keeps its current behavior.',
    keywords: ['peer', 'messaging', 'collaboration', 'agent_send']
  },
  {
    id: 'experimental.thread-communication', section: 'experimental', anchor: 'thread-communication',
    label: 'Enable thread communication', kind: 'setting', value: onOff(c => c.threadCommunicationEnabled, true), help: 'Enabled by default. Review a message in the thread and choose Review and deliver or Discard. Delivery can start work using the recipient’s existing tools and permissions. Turning this off blocks new sends and pending delivery; turning it on again requires fresh review.',
    keywords: ['peer', 'messaging', 'review', 'deliver', 'discard']
  },
  {
    id: 'experimental.provider-service-tiers',
    section: 'experimental',
    anchor: 'provider-service-tiers',
    label: 'Provider service tiers',
    help: 'Control whether providers offer non-default tiers.',
    keywords: ['fast mode', 'priority tier', 'flex'],
    kind: 'subsection'
  },
  {
    id: 'experimental.disable-service-tiers',
    section: 'experimental',
    anchor: 'provider-service-tiers',
    label: 'Disable non-default service tiers',
    help: 'Hide tier choices and reject non-default tier requests on this instance.',
    keywords: ['service tier', 'fast', 'priority', 'provider'],
    kind: 'setting',
    value: onOff((c) => c.providerServiceTiersDisabled)
  },
  {
    id: 'experimental.experimental-features',
    section: 'experimental',
    anchor: 'experimental-features',
    label: 'Experimental features',
    help: 'Features under active evaluation. Defaults vary by feature; you can switch any experiment off. They may change or be removed.',
    keywords: ['labs', 'beta', 'opt-in'],
    kind: 'subsection'
  },
  {
    id: 'experimental.glass-mode',
    section: 'experimental',
    anchor: 'experimental-features',
    label: 'Glass Mode',
    help: 'Use translucent window chrome and floating panes in the macOS desktop app.',
    keywords: ['macOS', 'vibrancy', 'transparency', 'sidebar', 'floating', 'appearance'],
    kind: 'setting',
    value: onOff((c) => c.glassModeEnabled)
  },
  {
    id: 'experimental.dockable-thread-tools',
    section: 'experimental',
    anchor: 'experimental-features',
    label: 'Dockable thread tools',
    help: 'Enabled by default on desktop. Drag tool tabs between the right panel and a resizable bottom panel. Each thread remembers its arrangement. Moving a terminal keeps its session running. Turn off to show all tools in the right panel.',
    keywords: ['dock', 'terminal', 'bottom', 'side panel', 'drag', 'resize', 'tools'],
    kind: 'setting',
    value: onOff((c) => c.dockableThreadToolsEnabled, true)
  },
  {
    id: 'experimental.thread-tabs',
    section: 'experimental',
    anchor: 'experimental-features',
    label: 'Thread tabs',
    help: 'Enabled by default on desktop. Keep threads alongside setup pages in the tab bar, with project names and live status. Closing a thread tab keeps it running. Turn off to restore inspector navigation for threads (unless Classic session view is enabled); setup tabs remain available.',
    keywords: ['navigation', 'title bar', 'open threads', 'switch threads', 'project tabs'],
    kind: 'setting',
    value: onOff((c) => c.threadTabsEnabled, true)
  },
  {
    id: 'experimental.goals',
    section: 'experimental',
    anchor: 'experimental-features',
    label: 'Goals',
    help: 'Show the Goals tab in a project — persistent objectives with falsifiable success criteria that spawn worker sessions and self-evaluate until met. An experiment under active evaluation. Off ⇒ the Goals project tab is removed.',
    keywords: ['objectives', 'success criteria', 'autopilot'],
    kind: 'setting',
    value: onOff((c) => c.goalsEnabled)
  },
  {
    id: 'experimental.catch-up-summary',
    section: 'experimental',
    anchor: 'experimental-features',
    label: 'Catch-up summary',
    help: "Experimental — when an agent sits idle or is waiting on a choice, precompute a quick catch-up summary under the terminal using the fastest model. Also shows the manual 'Summarize to inbox' button in the agent modal. Off ⇒ both are hidden.",
    keywords: ['recap', 'idle', 'summarise', 'summarize to inbox'],
    kind: 'setting',
    value: onOff((c) => c.catchUpSummaryEnabled)
  },
  {
    id: 'experimental.close-wrap-up',
    section: 'experimental',
    anchor: 'experimental-features',
    label: 'Wrap up before closing',
    help: 'Close with follow-up, and Close idle with follow-ups, first ask each agent to save what it learnt and tidy up. Each agent is then closed with the same summary as Summarize to inbox, and a follow-up if work is left. When off, they close straight away with a short note.',
    keywords: ['wrap up', 'self-learn', 'close with follow-up', 'summary'],
    kind: 'setting',
    value: onOff((c) => c.closeWrapUpEnabled)
  },
  {
    id: 'experimental.close-wrap-up-instructions',
    section: 'experimental',
    anchor: 'experimental-features',
    label: 'Instructions sent to the agent',
    help: 'Typed into the agent when you choose Close with follow-up.',
    keywords: ['wrap up', 'self-learn', 'close with follow-up', 'instructions'],
    kind: 'setting',
    dependsOn: 'experimental.close-wrap-up'
  },
  {
    id: 'experimental.classic-session-view',
    section: 'experimental',
    anchor: 'experimental-features',
    label: 'Classic session view',
    help: 'Skip the inspector overlay. Opening a CLI agent or thread — from the Agents canvas, favorites, a launch peek, or the menu bar — goes to the full session or thread page. Off by default. With Thread tabs enabled, threads already open in the main view; this option also applies to CLI agents.',
    keywords: ['inspector', 'peek', 'full page'],
    kind: 'setting',
    value: onOff((c) => c.classicSessionViewEnabled)
  },
  {
    id: 'experimental.feed-noise-classifier',
    section: 'experimental',
    anchor: 'experimental-features',
    label: 'Feed-noise classifier',
    help: "Experimental — a fast-model micro-call that DEMOTES routine 'task done' reports (comment-only, no docs/question/goal) into a folded 'Routine' section of the inbox feed, so high-value reports stay inline. Advisory only: it never hides a report with docs, an idea, a question, or a goal outcome, and a missing verdict just leaves everything inline. Off by default — each inbox change may trigger a background call on your own key.",
    keywords: ['inbox', 'routine', 'noise', 'reports'],
    kind: 'setting',
    value: onOff((c) => c.feedNoiseClassifierEnabled)
  },
  {
    id: 'experimental.in-app-terminals',
    section: 'experimental',
    anchor: 'experimental-features',
    label: 'Keep agent terminals in ZCC',
    help: 'When an agent would open Terminal.app, iTerm, or another standalone terminal, open a ZCC shell in this thread’s side panel instead. Off by default. Applies to new sessions only.',
    keywords: ['terminal.app', 'iterm', 'side panel', 'shell'],
    kind: 'setting',
    value: onOff((c) => c.inAppAgentTerminalsEnabled)
  },
  {
    id: 'experimental.extension-llm',
    section: 'experimental',
    anchor: 'extension-llm',
    label: 'Extension LLM calls',
    help: "Master switch for the brokered ctx.llm capability extensions can request. Off by default — a net-new egress + cost surface. When off, every ctx.llm call from any extension resolves to a degraded failure regardless of that extension's own permission grant.",
    keywords: ['plugins', 'extensions', 'ctx.llm', 'egress'],
    kind: 'subsection'
  },
  {
    id: 'experimental.allow-extension-llm',
    section: 'experimental',
    anchor: 'extension-llm',
    label: 'Allow extensions to make LLM calls',
    help: 'When enabled, extensions granted the llm permission can invoke ctx.llm. When disabled, all such calls fail closed, even for extensions with the permission granted.',
    keywords: ['plugins', 'extensions', 'ctx.llm', 'permission'],
    kind: 'setting',
    value: onOff((c) => c.extensionLlmEnabled)
  },
  {
    id: 'experimental.microvm-isolation',
    section: 'experimental',
    anchor: 'harness-microvm',
    label: 'microVM isolation (experimental)',
    help: 'Offer the microVM execution environment in the New Chat modal — an agent runs inside a hardware-isolated microVM (microsandbox / libkrun) instead of under the OS kernel sandbox. Off by default while the runtime bakes. Requires Apple Silicon / KVM / WHP; on unsupported hardware the launcher shows it disabled. When a launch requests it but the runtime is unavailable, it fails closed with a visible notice — never a silent downgrade.',
    keywords: ['sandbox', 'libkrun', 'microsandbox', 'vm', 'isolation'],
    kind: 'subsection'
  },
  {
    id: 'experimental.microvm',
    section: 'experimental',
    anchor: 'harness-microvm',
    label: 'Offer the microVM environment',
    help: "When enabled, the New Chat modal's isolation picker gains a ‘microVM’ option alongside Off.",
    keywords: ['sandbox', 'libkrun', 'vm', 'isolation'],
    kind: 'setting',
    value: onOff((c) => c.microVmEnabled)
  },
  {
    id: 'experimental.voice-input',
    section: 'experimental',
    anchor: 'voice-input',
    label: 'Voice input (dictation)',
    help: 'Push-to-talk dictation. Audio is transcribed through the Codex ChatGPT login on the connected computer (`codex login`). An OPENAI_API_KEY set on that computer is only an optional fallback.',
    keywords: ['microphone', 'speech', 'dictate', 'push-to-talk', 'transcription'],
    kind: 'subsection'
  },
  {
    id: 'experimental.voice-input-enabled',
    section: 'experimental',
    anchor: 'voice-input',
    label: 'Enable voice input (dictation)',
    help: 'Shows the mic button in every composer so you can dictate instead of type. It stays disabled, with the reason on hover, until the connected computer has a Codex login or OPENAI_API_KEY.',
    keywords: ['microphone', 'speech', 'mic', 'dictate'],
    kind: 'setting',
    value: onOff((c) => c.voiceInputEnabled)
  },
  {
    id: 'experimental.voice-model',
    section: 'experimental',
    anchor: 'voice-input',
    label: 'Fallback transcription model',
    options: VOICE_MODELS,
    keywords: ['whisper', 'speech to text'],
    kind: 'setting',
    dependsOn: 'experimental.voice-input-enabled',
    value: (s) => s.config.voiceModel ?? 'gpt-transcribe'
  },
  {
    id: 'experimental.voice-language',
    section: 'experimental',
    anchor: 'voice-input',
    label: 'Language',
    help: "ISO-639-1 code (e.g. 'en', 'fr'). Leave empty for auto-detect.",
    keywords: ['locale', 'dictation language'],
    kind: 'setting',
    dependsOn: 'experimental.voice-input-enabled',
    value: (s) => s.config.voiceLanguage || undefined
  },
  {
    id: 'experimental.menubar-popover-section',
    section: 'experimental',
    anchor: 'menubar-popover',
    label: 'Menu-bar popover (macOS)',
    help: "Replace the plain menu-bar dropdown with a clean popover card: a glanceable, cross-project view of every agent — who needs you, who's working, today's spend — with footer nav. macOS only; takes effect on the next menu-bar click. On by default; off falls straight back to the native menu.",
    keywords: ['menubar', 'tray', 'status bar'],
    kind: 'subsection'
  },
  {
    id: 'experimental.menubar-popover',
    section: 'experimental',
    anchor: 'menubar-popover',
    label: 'Use the menu-bar popover',
    help: 'When enabled, clicking the menu-bar icon opens the popover card instead of the native dropdown menu.',
    keywords: ['menubar', 'tray', 'dropdown'],
    kind: 'setting',
    value: onOff((c) => c.menubarPopoverEnabled, true)
  },
  {
    id: 'experimental.command-center-section',
    section: 'experimental',
    anchor: 'command-center',
    label: 'Command Center (macOS)',
    help: "Adds “Minimize to Command Center” (⌘M) to the Window menu, the menu-bar icon and the sidebar. Instead of minimizing to the Dock, the window collapses to a slim floating rail on the screen edge that shows who needs you, what's working and your schedules — and lets you answer agent questions without reopening the app. Off by default.",
    keywords: ['companion', 'rail', 'minimize', 'floating', 'side bar'],
    kind: 'subsection'
  },
  {
    id: 'experimental.command-center',
    section: 'experimental',
    anchor: 'command-center',
    label: 'Enable Command Center mode',
    help: 'When disabled, the entry points are hidden and an open rail is closed (the main window comes back).',
    keywords: ['companion', 'rail', 'minimize to command center'],
    kind: 'setting',
    value: onOff((c) => c.companionEnabled, false)
  },
  {
    id: 'experimental.plugin-install-section', section: 'experimental', anchor: 'plugin-install',
    label: 'Plugin installs', kind: 'subsection', help: 'Zana installs only built-in plugins and plugins from approved catalogs unless you opt in here.',
    keywords: ['plugin policy', 'install source']
  },
  {
    id: 'experimental.plugin-folder-install', section: 'experimental', anchor: 'plugin-install',
    label: 'Install plugins from a local folder', kind: 'setting', value: onOff(c => c.pluginFolderInstallEnabled, false), help: 'Plugins run with full access to your account. By default Zana installs only built-in plugins and plugins from approved catalogs. Turn this on to also install a plugin from a folder on this computer. Git, npm, archive and custom catalog installs stay blocked.',
    keywords: ['local plugin', 'folder install', 'unlock plugins', 'plugin policy']
  },
  {
    id: 'experimental.plugin-environment',
    section: 'experimental',
    anchor: 'plugin-environment',
    label: 'Plugin environment',
    help: 'Control which environment variables plugins receive.',
    keywords: ['plugin', 'environment', 'variables'],
    kind: 'subsection'
  },
  {
    id: 'experimental.plugin-legacy-environment',
    section: 'experimental',
    anchor: 'plugin-environment',
    label: 'Give plugins the full environment',
    help: "Temporary. Plugins now receive only a short list of environment variables. If a plugin stopped working after updating Zana, turn this on to give installed plugins the full environment again, minus Zana's own credentials. Plugins restart when you change it. Turn it off once the plugin is updated.",
    keywords: ['plugin', 'environment', 'env', 'variables', 'broke', 'stopped working', 'allowlist', 'legacy'],
    kind: 'setting',
    value: onOff((c) => c.pluginLegacyEnv)
  }
];

export default entries;
