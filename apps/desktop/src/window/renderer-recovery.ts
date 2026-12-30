import type { WebContents } from 'electron';

const delays = [500, 2000, 8000] as const;

export function watchRendererRecovery(
  contents: WebContents, canRecover: () => boolean, askReload: () => Promise<boolean>,
  onError: (error: unknown) => void
): void {
  let crashes: number[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  function cancel() {
    generation++;
    clearTimeout(timer);
  }
  contents.once('destroyed', cancel);
  contents.on('did-start-navigation', (_event, _url, _inPlace, mainFrame) => {
    if (mainFrame) cancel();
  });
  contents.on('render-process-gone', (_event, { reason }) => {
    cancel();
    if (reason === 'clean-exit' || reason === 'launch-failed' || reason === 'integrity-failure' || !canRecover()) return;
    const current = generation;
    const now = Date.now();
    crashes = crashes.filter(time => now - time < 300_000);
    const delay = delays[crashes.length];
    const reload = () => {
      if (current !== generation || contents.isDestroyed() || !canRecover() || !contents.isCrashed()) return;
      contents.reload();
    };
    if (delay === undefined) {
      void askReload().then(accepted => {
        if (!accepted || current !== generation) return;
        crashes = [];
        reload();
      }).catch(onError);
      return;
    }
    crashes.push(now);
    timer = setTimeout(() => {
      try { reload(); } catch (error) { onError(error); }
    }, delay);
  });
}
