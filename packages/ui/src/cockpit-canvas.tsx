import { GripHorizontal, Hand, Layers, Minus, MousePointer2, Plus, RotateCcw, Scan, Settings, Undo2 } from 'lucide-react';
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type ReactNode } from 'react';
import {
  changeCanvasCard, initialCamera, readHiddenCanvasCards, replaceCanvasCard, sameCanvasRect, writeHiddenCanvasCards, zoomBounds,
  type CanvasCard, type CanvasCardLimits, type CanvasGesture, type CanvasLayout,
} from './cockpit-canvas-model.js';
import { cockpitCanvasStyles } from './cockpit-canvas-styles.js';
import { useCockpitCanvas } from './use-cockpit-canvas.js';
export { CockpitStencil } from './cockpit-stencil.js';

export type { CanvasCard, CanvasLayout, CanvasSize } from './cockpit-canvas-model.js';
export { createCockpitLayout } from './cockpit-canvas-model.js';

export interface CockpitCard extends CanvasCardLimits {
  id: string;
  title: string;
  /** Omit an unavailable card from the canvas and Cards menu while keeping its layout. */
  hidden?: boolean;
  render(size: Pick<CanvasCard, 'width' | 'height'>): ReactNode;
}

export interface CockpitCanvasProps {
  label: string;
  /** Stable namespaced key for this View. The canvas adds a suffix for each viewport size. */
  storageKey: string;
  cards: readonly CockpitCard[];
  /** Content above the cards that shares their zoom and pan. */
  header?: ReactNode;
  /** Additional cockpit actions shown when the Canvas controls gear is open. */
  toolbarActions?: ReactNode;
  /** Card IDs to hide until the user saves a visibility preference for this View. */
  defaultHiddenCardIds?: readonly string[];
  /** Supply a rectangle for each card at both sizes, including temporarily hidden cards. */
  defaultLayout: CanvasLayout;
  /** Optional migration layout used once when there is no saved canvas. */
  initialLayout?: CanvasLayout;
  /** Pane width in CSS pixels below which the canvas uses its narrow layout. Defaults to 700. */
  stackBelow?: number;
  /** Stretch the saved arrangement horizontally to fill a wider pane at render time. Stored geometry is unchanged. */
  fillWidth?: boolean;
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

// Geometry and controls change on every gesture. Only invalidate the body
// when its definition (including the render callback) or displayed size changes.
const CardBody = memo(function CardBody({ definition, width, height }: {
  definition: CockpitCard; width: number; height: number;
}) {
  return <div className="zcc-canvas-body">{definition.render({ width, height })}</div>;
});

export function CockpitCanvas(props: CockpitCanvasProps) {
  return <Canvas key={props.storageKey} {...props} />;
}

function Canvas({ label, storageKey, cards, header, toolbarActions, defaultHiddenCardIds, defaultLayout, initialLayout, stackBelow, fillWidth = false, className }: CockpitCanvasProps) {
  const [hiddenCards, setHiddenCards] = useState(() => readHiddenCanvasCards(storageKey, defaultHiddenCardIds));
  const definitions = useMemo(() => new Map(cards.map(card => [
    card.id, hiddenCards.has(card.id) ? { ...card, hidden: true } : card,
  ])), [cards, hiddenCards]);
  const canvas = useCockpitCanvas(storageKey, definitions, defaultLayout, initialLayout, stackBelow, fillWidth, Boolean(header));
  const availableCards = cards.filter(card => !card.hidden);
  const hiddenCount = availableCards.filter(card => hiddenCards.has(card.id)).length;
  const visibleCount = canvas.visibleCards.length;
  const allHidden = availableCards.length > 0 && visibleCount === 0;
  const canArrange = canvas.tool === 'hand';
  const hintId = useId();
  const controlsId = useId();
  const cardsId = useId();
  const cardsTitleId = useId();
  const [cardsOpen, setCardsOpen] = useState(false);
  const cardsToggle = useRef<HTMLButtonElement>(null);
  const cardsOpener = useRef<HTMLButtonElement>(null);
  const cardsPanel = useRef<HTMLElement>(null);
  const [controlsOpen, setControlsOpen] = useState(false);
  const controlsToggle = useRef<HTMLButtonElement>(null);
  const [arranging, setArranging] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  const active = canvas.preview?.card;
  const view = canvas.camera;
  const arranged = canArrange && canvas.visibleCards.find(card => card.id === arranging);
  const { layers, renderOrder } = useMemo(() => ({
    layers: new Map(canvas.cards.map((card, index) => [card, index + 1])),
    renderOrder: [...canvas.visibleCards].sort((a, b) => a.y - b.y || a.x - b.x),
  }), [canvas.cards, canvas.visibleCards]);
  const gridStyle = {
    '--zcc-canvas-grid-size': 24 * view.scale + 'px',
    '--zcc-canvas-grid-position': view.x + 'px ' + view.y + 'px',
  } as CSSProperties;
  const { zoom, headerBounds } = canvas;
  const compactZoom = !controlsOpen && canvas.showZoom && visibleCount > 0;

  useLayoutEffect(() => {
    if (cardsOpen) cardsPanel.current?.querySelector('input')?.focus();
  }, [cardsOpen]);
  useEffect(() => {
    if (!cardsOpen) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!cardsPanel.current?.contains(target) && !cardsToggle.current?.contains(target)) setCardsOpen(false);
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [cardsOpen]);

  function saveVisibility(next: Set<string>) {
    setHiddenCards(next);
    writeHiddenCanvasCards(storageKey, next);
  }

  function openCards(trigger: HTMLButtonElement) {
    setControlsOpen(true);
    cardsOpener.current = trigger;
    setCardsOpen(true);
  }

  function closeCards() {
    setCardsOpen(false);
    (cardsOpener.current?.isConnected ? cardsOpener.current : cardsToggle.current)?.focus();
  }

  function ensureFocusedControlVisible(event: FocusEvent<HTMLDivElement>) {
    if (canvas.fit || canvas.preview || !(event.target instanceof HTMLElement) ||
      !event.target.closest('.zcc-canvas-card, .zcc-canvas-header') || !event.target.matches(':focus-visible')) return;
    const frame = event.currentTarget.getBoundingClientRect();
    const target = event.target.getBoundingClientRect();
    const x = target.left < frame.left + 6 ? frame.left + 6 - target.left : Math.min(0, frame.right - 6 - target.right);
    const y = target.top < frame.top + 6 ? frame.top + 6 - target.top : Math.min(0, frame.bottom - 6 - target.bottom);
    if (x || y) canvas.setCamera({ ...view, x: view.x + x, y: view.y + y });
  }

  function closeControls() {
    setCardsOpen(false);
    setControlsOpen(false);
    controlsToggle.current?.focus();
  }

  return <div className={className ? 'zcc-cockpit ' + className : 'zcc-cockpit'} data-tool={canvas.tool} data-header={Boolean(header)} style={gridStyle}>
    <style>{cockpitCanvasStyles}</style>
    <div className="zcc-canvas-toolbar" onBlur={event => {
      if (cardsOpen && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setCardsOpen(false);
    }} onKeyDown={event => {
      if (event.key !== 'Escape' || (!cardsOpen && !controlsOpen)) return;
      event.stopPropagation();
      if (cardsOpen) closeCards();
      else closeControls();
    }}>
      <div className="zcc-canvas-quick-actions">
        <div className="zcc-canvas-tools" role="group" aria-label="Canvas tool">
          <button type="button" className="zcc-canvas-button" aria-label="Select tool" title="Interact with cards. Drag the background or swipe sideways to pan."
            aria-pressed={canvas.tool === 'select'} onClick={() => canvas.setTool('select')}><MousePointer2 size={14} aria-hidden="true" /></button>
          <button type="button" className="zcc-canvas-button" aria-label="Hand tool" title="Drag to pan. Use the grips to move and resize cards."
            aria-pressed={canArrange} onClick={() => canvas.setTool('hand')}><Hand size={14} aria-hidden="true" /></button>
        </div>
        <button type="button" className="zcc-canvas-button" ref={controlsToggle}
          aria-label="Canvas controls" title={controlsOpen ? 'Hide canvas controls' : 'Show canvas controls'}
          aria-expanded={controlsOpen} aria-controls={controlsId}
          onClick={() => controlsOpen ? closeControls() : setControlsOpen(true)}>
          <Settings size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="zcc-canvas-actions" id={controlsId} hidden={!controlsOpen && !compactZoom}
        role="group" aria-label={compactZoom ? 'Zoom controls' : 'Canvas controls'}>
        {controlsOpen && <button type="button" className="zcc-canvas-button" onClick={canvas.undo} disabled={!canvas.canUndo} title="Undo layout change">
          <Undo2 size={14} aria-hidden="true" /> Undo
        </button>}
        <div className="zcc-canvas-zoom" role="group" aria-label="Canvas zoom">
          <button type="button" className="zcc-canvas-button" aria-label="Zoom out"
            disabled={view.scale <= zoomBounds.min} onClick={() => zoom(view.scale / 1.2)}><Minus size={14} /></button>
          <button type="button" className="zcc-canvas-button zcc-canvas-percent" title="Reset zoom to 100%"
            aria-label={`Zoom ${Math.round(view.scale * 100)}%, reset to 100%`} onClick={() => zoom(1)}>
            {Math.round(view.scale * 100)}%
          </button>
          <button type="button" className="zcc-canvas-button" aria-label="Zoom in"
            disabled={view.scale >= zoomBounds.max} onClick={() => zoom(view.scale * 1.2)}><Plus size={14} /></button>
        </div>
        <button type="button" className="zcc-canvas-button" aria-pressed={canvas.fit} disabled={!visibleCount}
          onClick={() => {
            if (compactZoom) controlsToggle.current?.focus({ preventScroll: true });
            canvas.toggleFit();
          }} aria-label="Fit visible cards"><Scan size={14} aria-hidden="true" /> Fit</button>
        {controlsOpen && availableCards.length > 0 && <button type="button" className="zcc-canvas-button" ref={cardsToggle}
          aria-expanded={cardsOpen} aria-controls={cardsId}
          onClick={event => cardsOpen ? closeCards() : openCards(event.currentTarget)}>
          <Layers size={14} aria-hidden="true" /> Cards
          {hiddenCount > 0 && <span className="zcc-canvas-hidden-count" aria-hidden="true">· {hiddenCount} hidden</span>}
        </button>}
        {cardsOpen && <section className="zcc-canvas-visibility" ref={cardsPanel} id={cardsId} aria-labelledby={cardsTitleId}>
          <header><strong id={cardsTitleId}>Cards</strong><span aria-live="polite">{visibleCount} of {availableCards.length} visible</span></header>
          <div className="zcc-canvas-card-options" role="group" aria-label="Visible cards" tabIndex={0}>
            {availableCards.map(({ id, title }) => <label key={id}>
              <input type="checkbox" checked={!hiddenCards.has(id)} onChange={event => {
                const next = new Set(hiddenCards);
                if (event.currentTarget.checked) next.delete(id);
                else next.add(id);
                saveVisibility(next);
              }} />
              <span>{title}</span>
            </label>)}
          </div>
          <footer><span>Saved for this View</span>
            <button type="button" className="zcc-canvas-button" disabled={hiddenCount === 0}
              onClick={() => { cardsPanel.current?.querySelector('input')?.focus(); saveVisibility(new Set()); }}>Show all cards</button>
          </footer>
        </section>}
        {controlsOpen && toolbarActions}
        {controlsOpen && <button type="button" className="zcc-canvas-button" onClick={() => canvas.commitCards(undefined, initialCamera)}>
          <RotateCcw size={13} aria-hidden="true" /> Reset layout
        </button>}
      </div>
    </div>
    {header && !headerBounds && <div className="zcc-canvas-empty-header">{header}</div>}
    <span className="zcc-canvas-screen-reader" id={hintId}>Switch to Hand to move or resize cards. Open Canvas controls to choose visible cards. Drag the background, swipe sideways, or focus the canvas and use the arrow keys to pan. Hold Command or Control to pan over cards. Open a card’s move or resize control to arrange it by keyboard.</span>
    <div className="zcc-canvas" role="region" aria-label={label} aria-describedby={hintId} tabIndex={0}
      ref={canvas.viewport} data-panning={Boolean(canvas.preview?.panning)}
      data-dragging={Boolean(active)} onFocusCapture={ensureFocusedControlVisible}
      onKeyDown={canvas.keyDown} {...canvas.viewportHandlers}>
      {allHidden && <div className="zcc-canvas-empty">
        <strong>All cards are hidden</strong>
        <button type="button" className="zcc-canvas-button" aria-controls={cardsId} aria-expanded={cardsOpen}
          onClick={event => openCards(event.currentTarget)}>Choose cards</button>
      </div>}
      <div className="zcc-canvas-plane"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
        {headerBounds && <div className="zcc-canvas-header" ref={canvas.header}
          style={{ left: headerBounds.left, top: headerBounds.top, width: headerBounds.width }}>{header}</div>}
        {renderOrder.map(saved => {
          const moving = active?.id === saved.id;
          const card = canvas.stretch(moving ? active : saved);
          const id = card.id;
          const definition = definitions.get(id)!;
          const style: CSSProperties = {
            width: card.width, height: card.height, transform: `translate(${card.x}px, ${card.y + canvas.headerSpace}px)`,
            zIndex: moving ? canvas.cards.length + 1 : layers.get(saved),
          };
          return <div key={id} className="zcc-canvas-card" data-block={id} data-active={moving} style={style}>
            <CardBody definition={definition} width={card.width} height={card.height} />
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
