import { ModelAccounts } from './src/ModelAccounts.js';
import { definePluginApp } from '@zana-ai/zcc-plugin-sdk/app';

function HarnessIcon({ className, size = 14 }: { className?: string; size?: number }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <title>Zana Harness</title>
      <path d="M5 5h14L5 19h14M3 10v4m18-4v4" />
    </svg>
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({ id: 'model-accounts', title: 'Model accounts', component: ModelAccounts });
  app.slots.experimental_providerIcon({ providerId: 'zana-harness', icon: HarnessIcon });
});
