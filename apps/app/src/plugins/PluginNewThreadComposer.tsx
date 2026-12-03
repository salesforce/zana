import type { NewThreadComposerProps } from '@zana-ai/zcc-plugin-sdk/app';
import { ThreadCommandComposer } from '../components/ThreadCommandComposer.js';
import { ComposerDraftProvider } from '../components/composer/ComposerDraft.js';
import { useData } from '../store.js';
import { usePluginRuntimeContext } from './PluginSlotBoundary.js';

export function PluginNewThreadComposer({
  defaultProjectId, defaultHostId, defaultProviderId, defaultModel, defaultPermissionMode,
  initialPrompt, placeholder, className, draftKey, onSubmit
}: NewThreadComposerProps) {
  const { pluginId } = usePluginRuntimeContext();
  const project = useData(state => state.projects.find(row => row.id === defaultProjectId));
  const sessionKey = draftKey ? JSON.stringify(['plugin-thread-composer', pluginId, draftKey]) : undefined;
  if (!project) return <p role="status">The configured project is unavailable.</p>;
  return <div className={className}>
    <ComposerDraftProvider key={sessionKey} sessionKey={sessionKey}>
      <ThreadCommandComposer
        project={project}
        initialHostId={defaultHostId}
        providerId={defaultProviderId}
        model={defaultModel}
        permissionMode={defaultPermissionMode}
        initialText={initialPrompt}
        promptPlaceholder={placeholder}
        navigateOnCreate={false}
        pluginPanel={{ pluginId, panel: 'new-thread-composer' }}
        onSubmitNewThread={({ projectId, providerId, input, model, reasoningLevel, permissionMode, serviceTier, acpMode }) =>
          onSubmit({ projectId, providerId, input, execution: { model, reasoningLevel, permissionMode, serviceTier, acpMode } })}
      />
    </ComposerDraftProvider>
  </div>;
}
