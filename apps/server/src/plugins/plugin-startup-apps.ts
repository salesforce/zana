/**
 * Let ready panels appear during a slow startup. Coalesce close completions
 * and keep a single publication in flight. The owner still sends its final
 * authoritative snapshot after the dependency and capability checks.
 */
export function createStartupAppPublisher(publish: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void> | undefined;
  let dirty = false;
  let closed = false;

  function changed() {
    if (closed) return;
    dirty = true;
    if (timer || active) return;
    timer = setTimeout(() => {
      timer = undefined;
      dirty = false;
      active = publish().finally(() => {
        active = undefined;
        if (dirty) changed();
      });
    }, 250);
    timer.unref();
  }

  return {
    changed,
    close() {
      closed = true;
      clearTimeout(timer);
      return active;
    }
  };
}
