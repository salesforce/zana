/**
 * Per-thread serial chain. Tasks for one thread run strictly in arrival order
 * (a failed task never blocks the next); different threads run independently.
 *
 * The chain also owns the two pieces of per-thread settings state that must
 * die with the thread (Rule 3): the stop epoch and the last settings result
 * used for `(threadId, revision)` idempotency. {@link release} drops them;
 * the chain entry itself removes itself as soon as its tail settles.
 */
export class ThreadSerialChain {
  private readonly tails = new Map<string, Promise<unknown>>();
  private readonly stopEpochs = new Map<string, number>();
  private readonly lastResults = new Map<string, { revision: number; result: unknown }>();

  run<T>(threadId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(threadId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const tail = run.catch(() => undefined);
    this.tails.set(threadId, tail);
    void tail.then(() => {
      if (this.tails.get(threadId) === tail) this.tails.delete(threadId);
    });
    return run;
  }

  /** True while a task for the thread is queued or running. */
  isBusy(threadId: string): boolean {
    return this.tails.has(threadId);
  }

  /** Records a stop request immediately, before the stop task is queued. */
  markStop(threadId: string): void {
    this.stopEpochs.set(threadId, (this.stopEpochs.get(threadId) ?? 0) + 1);
  }

  stopEpoch(threadId: string): number {
    return this.stopEpochs.get(threadId) ?? 0;
  }

  getLastResult<T>(threadId: string, revision: number): T | undefined {
    const stored = this.lastResults.get(threadId);
    return stored !== undefined && stored.revision === revision ? (stored.result as T) : undefined;
  }

  setLastResult(threadId: string, revision: number, result: unknown): void {
    this.lastResults.set(threadId, { revision, result });
  }

  /** Thread detached: drop its settings state. A still-running tail removes itself. */
  release(threadId: string): void {
    this.stopEpochs.delete(threadId);
    this.lastResults.delete(threadId);
  }

  /** Host shutdown: drop everything. */
  clear(): void {
    this.tails.clear();
    this.stopEpochs.clear();
    this.lastResults.clear();
  }

  get size(): number {
    return this.tails.size + this.stopEpochs.size + this.lastResults.size;
  }
}
