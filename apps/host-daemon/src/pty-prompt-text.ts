/**
 * Pure byte rules for text written into a CLI agent's prompt (#861). The
 * implementation lives in the plugin SDK so the SDK test harness runs the very
 * same validator as production; this module keeps the host-daemon import path.
 */
export * from '@zana-ai/zcc-plugin-sdk/internal/prompt-text';
