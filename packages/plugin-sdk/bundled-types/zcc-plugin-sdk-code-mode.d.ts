export interface CodeModeTool {
    name: string;
    namespace?: string;
    description?: string;
    inputSchema?: unknown;
    outputSchema?: unknown;
}
export interface ProgramLimits {
    timeoutMs: number;
    /** Maximum uninterrupted VM burst, in elapsed milliseconds. Defaults to 150, hard cap 400. */
    cpuBurstMs?: number;
    maxCalls: number;
    maxConcurrent: number;
    maxOutputBytes: number;
    maxInputBytes: number;
    maxStoreBytes: number;
    memoryBytes: number;
}
export interface ProgramOptions {
    /** Isolated, host-admitted jobs only. CPU and call limits do not change. */
    durable?: boolean;
  /** Enable the two conversation-local control messages for a managed program. */
  jobControls?: boolean;
    code: string;
    tools: readonly CodeModeTool[];
    /** The caller is responsible for authorizing and validating every live request. */
    call?: (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
    /** When defined, even an empty fixture table disables every live callback. */
    fixtures?: Readonly<Record<string, unknown>>;
    store?: Readonly<Record<string, unknown>>;
    signal?: AbortSignal;
    limits?: Partial<ProgramLimits>;
}
export interface ProgramResult {
    value: unknown;
    store: Record<string, unknown>;
    calls: number;
}
export declare function runProgram(options: ProgramOptions): Promise<ProgramResult>;
