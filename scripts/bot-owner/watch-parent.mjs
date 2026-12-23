// Both children are dedicated to the private owner. Avoid leaving an orphan
// server holding the scheduler if the supervisor is forcibly terminated.
export function watchParent(child) {
  if (!child.send) return;
  child.once('disconnect', () => {
    const kill = setTimeout(() => child.exit(1), 10000);
    kill.unref();
    child.kill(child.pid, 'SIGTERM');
  });
}
if (process.env.ZCC_BOT_OWNER_CHILD === '1') {
  delete process.env.ZCC_BOT_OWNER_CHILD;
  watchParent(process);
}
