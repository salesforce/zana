import { DEFAULT_CLOSE_WRAP_UP_INSTRUCTIONS } from '@zana-ai/zcc-domain/product';
import type { AppConfig } from '@zana-ai/zcc-domain/product';
import { Section, Field, CheckboxField } from '@/components/settings/FormFields';
import { ExperimentalPluginToggles } from './ExperimentalPluginToggles';
import { PopoverPicklist } from '@/components/ui/PopoverPicklist';
import { getAppSurface } from '@/lib/app-surface';
import { shellPlatform } from '@/lib/shellChrome';

/**
 * Experimental settings — features still under evaluation. Each declares its
 * default here and lives outside Global while its behavior is being evaluated.
 * Add a feature's master toggle AND its dependent settings to this tab so the
 * whole experiment is configured in one place.
 */
export function ExperimentalView({
  config,
  onConfigDraft,
  onUpdate
}: {
  config: AppConfig;
  onConfigDraft: (config: AppConfig) => void;
  onUpdate: (patch: Partial<AppConfig>) => void;
}) {
  return (
    <>
      <Section searchId="experimental.provider-service-tiers" anchorId="provider-service-tiers" title="Provider service tiers" help="Control whether providers offer non-default tiers.">
        <CheckboxField searchId="experimental.disable-service-tiers" label="Disable non-default service tiers" checked={config.providerServiceTiersDisabled ?? false}
          help="Hide tier choices and reject non-default tier requests on this instance." onChange={v => onUpdate({providerServiceTiersDisabled:v})} />
      </Section>
      <Section
        searchId="experimental.experimental-features"
        anchorId="experimental-features"
        title="Experimental features"
        help="Features under active evaluation. Defaults vary by feature; you can switch any experiment off. They may change or be removed."
      >
        <ExperimentalPluginToggles />
        <CheckboxField
          searchId="experimental.glass-mode"
          label="Glass Mode"
          help="Use translucent window chrome and floating panes in the macOS desktop app."
          checked={config.glassModeEnabled === true}
          disabled={getAppSurface() !== 'desktop' || shellPlatform() !== 'macos'}
          onChange={(v) => onUpdate({ glassModeEnabled: v })}
        />
        <CheckboxField
          searchId="experimental.dockable-thread-tools"
          label="Dockable thread tools"
          help="Enabled by default on desktop. Drag tool tabs between the right panel and a resizable bottom panel. Each thread remembers its arrangement. Moving a terminal keeps its session running. Turn off to show all tools in the right panel."
          checked={config.dockableThreadToolsEnabled ?? true}
          onChange={(v) => onUpdate({ dockableThreadToolsEnabled: v })}
        />
        <CheckboxField
          searchId="experimental.thread-tabs"
          label="Thread tabs"
          help="Enabled by default on desktop. Keep threads alongside setup pages in the tab bar, with project names and live status. Closing a thread tab keeps it running. Turn off to restore inspector navigation for threads (unless Classic session view is enabled); setup tabs remain available."
          checked={config.threadTabsEnabled ?? true}
          onChange={(v) => onUpdate({ threadTabsEnabled: v })}
        />
        <CheckboxField
          searchId="experimental.goals"
          label="Goals"
          help="Show the Goals tab in a project — persistent objectives with falsifiable success criteria that spawn worker sessions and self-evaluate until met. An experiment under active evaluation. Off ⇒ the Goals project tab is removed."
          checked={config.goalsEnabled ?? false}
          onChange={(v) => onUpdate({ goalsEnabled: v })}
        />
        <CheckboxField
          searchId="experimental.catch-up-summary"
          label="Catch-up summary"
          help="Experimental — when an agent sits idle or is waiting on a choice, precompute a quick catch-up summary under the terminal using the fastest model. Also shows the manual 'Summarize to inbox' button in the agent modal. Off ⇒ both are hidden."
          checked={config.catchUpSummaryEnabled ?? false}
          onChange={(v) => onUpdate({ catchUpSummaryEnabled: v })}
        />
        <CheckboxField
          searchId="experimental.close-wrap-up"
          label="Wrap up before closing"
          help="Close with follow-up, and Close idle with follow-ups, first ask each agent to save what it learnt and tidy up. Each agent is then closed with the same summary as Summarize to inbox, and a follow-up if work is left. When off, they close straight away with a short note."
          checked={config.closeWrapUpEnabled ?? false}
          onChange={(v) => onUpdate({ closeWrapUpEnabled: v })}
        />
        {config.closeWrapUpEnabled ? (
          <>
          <Field
            searchId="experimental.close-wrap-up-instructions"
            label="Instructions sent to the agent"
            help="Typed into the agent when you choose Close with follow-up."
          >
            <textarea
              className="settings-textarea"
              rows={8}
              value={config.closeWrapUpInstructions ?? DEFAULT_CLOSE_WRAP_UP_INSTRUCTIONS}
              onChange={(event) => onConfigDraft({ ...config, closeWrapUpInstructions: event.target.value })}
              onBlur={(event) => {
                const text = event.target.value.trim();
                onUpdate({
                  closeWrapUpInstructions: text && text !== DEFAULT_CLOSE_WRAP_UP_INSTRUCTIONS ? text : undefined
                });
              }}
            />
          </Field>
          <button type="button" className="settings-btn" onClick={() => onUpdate({ closeWrapUpInstructions: undefined })}>
            Reset to default
          </button>
          </>
        ) : null}
        <CheckboxField
          searchId="experimental.classic-session-view"
          label="Classic session view"
          help="Skip the inspector overlay. Opening a CLI agent or thread — from the Agents canvas, favorites, a launch peek, or the menu bar — goes to the full session or thread page. Off by default. With Thread tabs enabled, threads already open in the main view; this option also applies to CLI agents."
          checked={config.classicSessionViewEnabled ?? false}
          onChange={(v) => onUpdate({ classicSessionViewEnabled: v })}
        />
        <CheckboxField
          searchId="experimental.feed-noise-classifier"
          label="Feed-noise classifier"
          help="Experimental — a fast-model micro-call that DEMOTES routine 'task done' reports (comment-only, no docs/question/goal) into a folded 'Routine' section of the inbox feed, so high-value reports stay inline. Advisory only: it never hides a report with docs, an idea, a question, or a goal outcome, and a missing verdict just leaves everything inline. Off by default — each inbox change may trigger a background call on your own key."
          checked={config.feedNoiseClassifierEnabled ?? false}
          onChange={(v) => onUpdate({ feedNoiseClassifierEnabled: v })}
        />
        <CheckboxField
          searchId="experimental.in-app-terminals"
          label="Keep agent terminals in ZCC"
          help="When an agent would open Terminal.app, iTerm, or another standalone terminal, open a ZCC shell in this thread’s side panel instead. Off by default. Applies to new sessions only."
          checked={config.inAppAgentTerminalsEnabled ?? false}
          onChange={(v) => onUpdate({ inAppAgentTerminalsEnabled: v })}
        />
      </Section>

      <Section searchId="experimental.plugin-install-section" anchorId="plugin-install" title="Plugin installs"
        help="Zana installs only built-in plugins and plugins from approved catalogs unless you opt in here.">
        <CheckboxField searchId="experimental.plugin-folder-install" label="Install plugins from a local folder"
          help="Plugins run with full access to your account. By default Zana installs only built-in plugins and plugins from approved catalogs. Turn this on to also install a plugin from a folder on this computer. Git, npm, archive and custom catalog installs stay blocked."
          checked={config.pluginFolderInstallEnabled ?? false} onChange={v => onUpdate({ pluginFolderInstallEnabled: v })} />
      </Section>

      <Section searchId="experimental.thread-communication-section" anchorId="thread-communication" title="Thread communication"
        help="Threads can exchange messages with threads and CLI Agents in the same project. Every message waits for your review before delivery. Existing CLI-to-CLI messaging keeps its current behavior.">
        <CheckboxField searchId="experimental.thread-communication" label="Enable thread communication"
          checked={config.threadCommunicationEnabled ?? true}
          help="Enabled by default. Review a message in the thread and choose Review and deliver or Discard. Delivery can start work using the recipient’s existing tools and permissions. Turning this off blocks new sends and pending delivery; turning it on again requires fresh review."
          onChange={threadCommunicationEnabled => onUpdate({ threadCommunicationEnabled })} />
      </Section>
      <Section
        searchId="experimental.extension-llm"
        anchorId="extension-llm"
        title="Extension LLM calls"
        help="Master switch for the brokered ctx.llm capability extensions can request. Off by default — a net-new egress + cost surface. When off, every ctx.llm call from any extension resolves to a degraded failure regardless of that extension's own permission grant."
      >
        <CheckboxField
          searchId="experimental.allow-extension-llm"
          label="Allow extensions to make LLM calls"
          help="When enabled, extensions granted the llm permission can invoke ctx.llm. When disabled, all such calls fail closed, even for extensions with the permission granted."
          checked={config.extensionLlmEnabled ?? false}
          onChange={(v) => onUpdate({ extensionLlmEnabled: v })}
        />
      </Section>

      <Section
        searchId="experimental.microvm-isolation"
        anchorId="harness-microvm"
        title="microVM isolation (experimental)"
        help="Offer the microVM execution environment in the New Chat modal — an agent runs inside a hardware-isolated microVM (microsandbox / libkrun) instead of under the OS kernel sandbox. Off by default while the runtime bakes. Requires Apple Silicon / KVM / WHP; on unsupported hardware the launcher shows it disabled. When a launch requests it but the runtime is unavailable, it fails closed with a visible notice — never a silent downgrade."
      >
        <CheckboxField
          searchId="experimental.microvm"
          label="Offer the microVM environment"
          help="When enabled, the New Chat modal's isolation picker gains a ‘microVM’ option alongside Off."
          checked={config.microVmEnabled ?? false}
          onChange={(v) => onUpdate({ microVmEnabled: v })}
        />
      </Section>

      <Section
        searchId="experimental.voice-input"
        anchorId="voice-input"
        title="Voice input (dictation)"
        help="Push-to-talk dictation. Audio is transcribed through the Codex ChatGPT login on the connected computer (`codex login`). An OPENAI_API_KEY set on that computer is only an optional fallback."
      >
        <CheckboxField
          searchId="experimental.voice-input-enabled"
          label="Enable voice input (dictation)"
          help="Shows the mic button in every composer so you can dictate instead of type. It stays disabled, with the reason on hover, until the connected computer has a Codex login or OPENAI_API_KEY."
          checked={config.voiceInputEnabled ?? false}
          onChange={(v) => onUpdate({ voiceInputEnabled: v })}
        />
        {config.voiceInputEnabled && (
          <>
            <p className="settings-note">
              Voice uses Codex credentials from <strong>~/.codex/auth.json</strong> on the connected computer when present.
              If Codex is not signed in there, it can fall back to an <strong>OPENAI_API_KEY</strong> in that
              computer&apos;s environment.
            </p>
            <Field searchId="experimental.voice-model" label="Fallback transcription model">
              <PopoverPicklist
                value={config.voiceModel ?? 'gpt-transcribe'}
                ariaLabel="Transcription model"
                searchable={false}
                onChange={(voiceModel) => onUpdate({ voiceModel })}
                options={[
                  { value: 'gpt-transcribe', label: 'gpt-transcribe (Codex)' },
                  { value: 'whisper-1', label: 'whisper-1' },
                  { value: 'gpt-4o-transcribe', label: 'gpt-4o-transcribe' },
                  { value: 'gpt-4o-mini-transcribe', label: 'gpt-4o-mini-transcribe' }
                ]}
              />
            </Field>
            <Field searchId="experimental.voice-language" label="Language" help="ISO-639-1 code (e.g. 'en', 'fr'). Leave empty for auto-detect.">
              <input
                type="text"
                placeholder="auto-detect"
                value={config.voiceLanguage ?? ''}
                onChange={(e) => onConfigDraft({ ...config, voiceLanguage: e.target.value })}
                onBlur={(e) => onUpdate({ voiceLanguage: e.target.value.trim() })}
              />
            </Field>
          </>
        )}
      </Section>

      <Section
        searchId="experimental.menubar-popover-section"
        anchorId="menubar-popover"
        title="Menu-bar popover (macOS)"
        help="Replace the plain menu-bar dropdown with a clean popover card: a glanceable, cross-project view of every agent — who needs you, who's working, today's spend — with footer nav. macOS only; takes effect on the next menu-bar click. On by default; off falls straight back to the native menu."
      >
        <CheckboxField
          searchId="experimental.menubar-popover"
          label="Use the menu-bar popover"
          help="When enabled, clicking the menu-bar icon opens the popover card instead of the native dropdown menu."
          checked={config.menubarPopoverEnabled ?? true}
          onChange={(v) => onUpdate({ menubarPopoverEnabled: v })}
        />
      </Section>

      <Section
        searchId="experimental.command-center-section"
        anchorId="command-center"
        title="Command Center (macOS)"
        help="Adds “Minimize to Command Center” (⌘M) to the Window menu, the menu-bar icon and the sidebar. Instead of minimizing to the Dock, the window collapses to a slim floating rail on the screen edge that shows who needs you, what's working and your schedules — and lets you answer agent questions without reopening the app. Off by default."
      >
        <CheckboxField
          searchId="experimental.command-center"
          label="Enable Command Center mode"
          help="When disabled, the entry points are hidden and an open rail is closed (the main window comes back)."
          checked={config.companionEnabled === true}
          onChange={(v) => onUpdate({ companionEnabled: v })}
        />
      </Section>
      <Section searchId="experimental.plugin-environment" anchorId="plugin-environment" title="Plugin environment" help="Control which environment variables plugins receive.">
        <CheckboxField searchId="experimental.plugin-legacy-environment" label="Give plugins the full environment"
          checked={config.pluginLegacyEnv ?? false}
          help="Temporary. Plugins now receive only a short list of environment variables. If a plugin stopped working after updating Zana, turn this on to give installed plugins the full environment again, minus Zana's own credentials. Plugins restart when you change it. Turn it off once the plugin is updated."
          onChange={v => onUpdate({ pluginLegacyEnv: v })} />
      </Section>
    </>
  );
}

export { ExperimentalView as ExperimentalTab };
