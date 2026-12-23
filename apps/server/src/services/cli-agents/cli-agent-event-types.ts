import type { CliAgentEvent } from '@zana-ai/zcc-plugin-sdk/server';

/** A plugin event before the fan-out stamps `seq` at delivery. */
export type CliAgentEventDraft = Omit<CliAgentEvent, 'seq'>;
