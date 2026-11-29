import { createRoot, type Root } from 'react-dom/client';
import { SquadFlowDemo } from '../../app/components/SquadFlowDemo';

let root: Root | undefined;

// Slides occupy the same viewport even when hidden. Mount on entry so the
// homepage demo's timeline starts when the presenter reaches this slide.
export function show(visible: boolean) {
  if (visible && !root) {
    root = createRoot(document.getElementById('squad-demo')!);
    root.render(<SquadFlowDemo />);
  } else if (!visible && root) {
    root.unmount();
    root = undefined;
  }
}
