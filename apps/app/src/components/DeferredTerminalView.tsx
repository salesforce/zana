import { lazy, Suspense, type ComponentProps } from 'react';

const LocalTerminal = lazy(() =>
  import('./TerminalView.js').then(({ TerminalView }) => ({ default: TerminalView }))
);

/** Keep the permanent portal mounted while xterm and its addons load on first use. */
export function TerminalView(props: ComponentProps<typeof LocalTerminal>) {
  return <Suspense fallback={null}><LocalTerminal {...props} /></Suspense>;
}
