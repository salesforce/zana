import { GripHorizontal, Hand, Minus, MousePointer2, Plus, RotateCcw, Scan, Undo2 } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type ReactNode } from 'react';
import {
  changeCanvasCard, initialCamera, replaceCanvasCard, sameCanvasRect, zoomBounds, zoomCanvas,
  type CanvasCard, type CanvasCardLimits, type CanvasGesture, type CanvasLayout,
} from './cockpit-canvas-model.js';
import { cockpitCanvasStyles } from './cockpit-canvas-styles.js';
import { useCockpitCanvas } from './use-cockpit-canvas.js';

export type { CanvasCard, CanvasLayout, CanvasSize } from './cockpit-canvas-model.js';
export { createCockpitLayout } from './cockpit-canvas-model.js';

export interface CockpitCard extends CanvasCardLimits {
  id: string;
  title: string;
  hidden?: boolean;
  render(size: Pick<CanvasCard, 'width' | 'height'>): ReactNode;
}

export interface CockpitCanvasProps {
  label: string;
  /** Stable namespaced key for this View. The canvas adds a suffix for each viewport size. */
  storageKey: string;
  cards: readonly CockpitCard[];
  /** Supply a rectangle for each card at both sizes, including temporarily hidden cards. */
  defaultLayout: CanvasLayout;
  /** Optional migration layout used once when there is no saved canvas. */
  initialLayout?: CanvasLayout;
  /** Pane width in CSS pixels below which the canvas uses its narrow layout. Defaults to 700. */
  stackBelow?: number;
  className?: string;
}

const handles = [
  { kind: 'move', label: 'Move ' },
  { kind: 'resize-top', label: 'Resize from top ' },
  { kind: 'resize-bottom', label: 'Resize from bottom ' },
  { kind: 'resize-left', label: 'Resize from left ' },
  { kind: 'resize-right', label: 'Resize ' },
] as const;

const controls = [
  { label: 'Left', kind: 'move', x: -16, y: 0 },
  { label: 'Right', kind: 'move', x: 16, y: 0 },
  { label: 'Up', kind: 'move', x: 0, y: -16 },
  { label: 'Down', kind: 'move', x: 0, y: 16 },
  { label: 'Narrower', kind: 'resize-right', x: -16, y: 0 },
  { label: 'Wider', kind: 'resize-right', x: 16, y: 0 },
  { label: 'Shorter', kind: 'resize-right', x: 0, y: -16 },
  { label: 'Taller', kind: 'resize-right', x: 0, y: 16 },
] satisfies { label: string; kind: CanvasGesture; x: number; y: number }[];

function ArrangeCard({ card, definition, cards, onChange, onClose }: {
  card: CanvasCard; definition: CockpitCard; cards: CanvasCard[];
  onChange(next: CanvasCard[]): void; onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  function actions(kind: CanvasGesture) {
    return controls.filter(control => control.kind === kind).map(({ label, x, y }) => {
      const next = changeCanvasCard(card, kind, x, y, definition);
      return <button type="button" key={label} disabled={sameCanvasRect(card, next)}
        onClick={() => onChange(replaceCanvasCard(cards, next))}>{label}</button>;
    });
  }
  return <dialog className="zcc-canvas-arrange" ref={dialog} aria-modal="true" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <h2 id={title}>Arrange {definition.title}</h2>
    <p aria-live="polite">{Math.round(card.width)} × {Math.round(card.height)} px</p>
    <fieldset><legend>Move</legend>{actions('move')}</fieldset>
    <fieldset><legend>Resize</legend>{actions('resize-right')}</fieldset>
    <fieldset><legend>Layer</legend>
      <button type="button" disabled={cards.at(-1)?.id === card.id}
        onClick={() => onChange(replaceCanvasCard(cards, card, 'front'))}>Bring to front</button>
      <button type="button" disabled={cards[0]?.id === card.id}
        onClick={() => onChange(replaceCanvasCard(cards, card, 'back'))}>Send to back</button>
    </fieldset>
    <footer><button type="button" onClick={onClose}>Done</button></footer>
  </dialog>;
}

export function CockpitCanvas(props: CockpitCanvasProps) {
  return <Canvas key={props.storageKey} {...props} />;
}

function Canvas({ label, storageKey, cards, defaultLayout, initialLayout, stackBelow, className }: CockpitCanvasProps) {
  const definitions = new Map(cards.map(card => [card.id, card]));
  const canvas = useCockpitCanvas(storageKey, definitions, defaultLayout, initialLayout, stackBelow);
  const canArrange = canvas.tool === 'hand';
  const hintId = useId();
  const [arranging, setArranging] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  const active = canvas.preview?.card;
  const view = canvas.camera;
  const arranged = canArrange && canvas.visibleCards.find(card => card.id === arranging);
  const renderOrder = [...canvas.visibleCards].sort((a, b) => a.y - b.y || a.x - b.x);
  const gridStyle = {
    '--zcc-canvas-grid-size': 24 * view.scale + 'px',
    '--zcc-canvas-grid-position': view.x + 'px ' + view.y + 'px',
  } as CSSProperties;
  const zoom = (factor: number) => canvas.setCamera(zoomCanvas(view, view.scale * factor, {
    x: canvas.bounds.width / 2, y: canvas.bounds.height / 2,
  }));
  function ensureFocusedControlVisible(event: FocusEvent<HTMLDivElement>) {
    if (canvas.fit || canvas.preview || !(event.target instanceof HTMLElement) ||
      !event.target.closest('.zcc-canvas-card') || !event.target.matches(':focus-visible')) return;
    const frame = event.currentTarget.getBoundingClientRect();
    const target = event.target.getBoundingClientRect();
    const x = target.left < frame.left + 6 ? frame.left + 6 - target.left : Math.min(0, frame.right - 6 - target.right);
    const y = target.top < frame.top + 6 ? frame.top + 6 - target.top : Math.min(0, frame.bottom - 6 - target.bottom);
    if (x || y) canvas.setCamera({ ...view, x: view.x + x, y: view.y + y });
  }

  return <div className={className ? 'zcc-cockpit ' + className : 'zcc-cockpit'} style={gridStyle}>
    <style>{cockpitCanvasStyles}</style>
    <div className="zcc-canvas-actions" role="group" aria-label="Canvas controls">
      <div className="zcc-canvas-tools" role="group" aria-label="Canvas tool">
        <button type="button" className="zcc-canvas-button" aria-label="Select tool" title="Interact with cards. Cmd/Ctrl + drag to pan."
          aria-pressed={canvas.tool === 'select'} onClick={() => canvas.setTool('select')}><MousePointer2 size={14} /></button>
        <button type="button" className="zcc-canvas-button" aria-label="Hand tool" title="Move and resize cards. Cmd/Ctrl + drag to pan."
          aria-pressed={canArrange} onClick={() => canvas.setTool('hand')}><Hand size={14} /></button>
      </div>
      <button type="button" className="zcc-canvas-button" onClick={canvas.undo} disabled={!canvas.canUndo} title="Undo layout change">
        <Undo2 size={14} aria-hidden="true" /> Undo
      </button>
      <div className="zcc-canvas-zoom" role="group" aria-label="Canvas zoom">
        <button type="button" className="zcc-canvas-button" aria-label="Zoom out"
          disabled={view.scale <= zoomBounds.min} onClick={() => zoom(1 / 1.2)}><Minus size={14} /></button>
        <output>{Math.round(view.scale * 100)}%</output>
        <button type="button" className="zcc-canvas-button" aria-label="Zoom in"
          disabled={view.scale >= zoomBounds.max} onClick={() => zoom(1.2)}><Plus size={14} /></button>
        <button type="button" className="zcc-canvas-button" aria-pressed={canvas.fit}
          onClick={canvas.fitAll} aria-label="Fit all cards"><Scan size={14} /> Fit</button>
      </div>
      <button type="button" className="zcc-canvas-button" onClick={() => canvas.commitCards(undefined, initialCamera)}>
        <RotateCcw size={13} aria-hidden="true" /> Reset layout
      </button>
    </div>
    <span className="zcc-canvas-screen-reader" id={hintId}>Switch to Hand to move or resize cards. Hold Command or Control while dragging to pan the canvas. Open a card’s move or resize control to arrange it by keyboard.</span>
    <div className="zcc-canvas" role="region" aria-label={label} aria-describedby={hintId} tabIndex={0}
      ref={canvas.viewport} data-panning={Boolean(canvas.preview?.panning)}
      data-dragging={Boolean(active)} onFocusCapture={ensureFocusedControlVisible}
      onKeyDown={canvas.keyDown} {...canvas.viewportHandlers}>
      <div className="zcc-canvas-plane"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
        {renderOrder.map(saved => {
          const moving = active?.id === saved.id;
          const card = moving ? active : saved;
          const id = card.id;
          const definition = definitions.get(id)!;
          const style: CSSProperties = {
            width: card.width, height: card.height, transform: `translate(${card.x}px, ${card.y}px)`,
            zIndex: moving ? canvas.cards.length + 1 : canvas.cards.indexOf(saved) + 1,
          };
          return <div key={id} className="zcc-canvas-card" data-block={id} data-active={moving} style={style}>
            <div className="zcc-canvas-body">
              {definition.render({ width: card.width, height: card.height })}
            </div>
            {canArrange && handles.map(({ kind, label }) => <button type="button" key={kind} className="zcc-canvas-grip"
              data-direction={kind} title={label + definition.title} aria-label={label + definition.title}
              aria-haspopup="dialog" onPointerDown={event => canvas.armCard(event, saved, kind)}
              onClick={event => {
                opener.current = event.currentTarget;
                setArranging(id);
              }}>{kind === 'move' && <GripHorizontal size={15} aria-hidden="true" />}</button>)}
            {moving && <span className="zcc-canvas-dimensions" aria-hidden="true">{Math.round(card.width)} × {Math.round(card.height)}</span>}
          </div>;
        })}
      </div>
    </div>
    {arranged && <ArrangeCard card={arranged} definition={definitions.get(arranged.id)!} cards={canvas.cards}
      onChange={cards => canvas.commitCards(cards)}
      onClose={() => { setArranging(undefined); requestAnimationFrame(() => opener.current?.focus({ preventScroll: true })); }} />}
  </div>;
}
