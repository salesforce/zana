type CockpitStencilVariant = 'rows' | 'metric' | 'tiles' | 'timeline';

const widths = ['72%', '88%', '59%', '79%'];

const styles = `
.zcc-cockpit-stencil { flex: 1 1 auto; min-height: 0; min-width: 0; overflow: clip; }
.zcc-cockpit-stencil-shapes { display: grid; gap: 4px; }
.zcc-cockpit-stencil-row {
  display: grid; grid-template-columns: minmax(0, 1fr) minmax(24px, 18%); align-items: center;
  gap: 12px; min-height: 38px; padding: 6px 0;
}
.zcc-cockpit-stencil-copy { display: grid; gap: 6px; min-width: 0; }
.zcc-cockpit-stencil-bar {
  display: block; height: 10px; max-width: 100%; border-radius: 4px;
  background: color-mix(in srgb, var(--text-muted, #748194) 24%, transparent);
  animation: zcc-cockpit-stencil-pulse 1.2s ease-in-out infinite;
}
.zcc-cockpit-stencil-bar.secondary { height: 7px; }
.zcc-cockpit-stencil[data-variant="metric"] { flex: none; padding-block: 3px; }
.zcc-cockpit-stencil[data-variant="metric"] .zcc-cockpit-stencil-bar { height: 16px; }
.zcc-cockpit-stencil[data-variant="metric"] .zcc-cockpit-stencil-row { display: block; min-height: 0; padding: 0; }
.zcc-cockpit-stencil[data-variant="tiles"] .zcc-cockpit-stencil-shapes {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr)); gap: 8px;
}
.zcc-cockpit-stencil[data-variant="tiles"] .zcc-cockpit-stencil-row {
  min-height: 66px; padding: 10px; border: 1px solid var(--border, #8995a54d); border-radius: 8px;
}
.zcc-cockpit-stencil[data-variant="timeline"] .zcc-cockpit-stencil-shapes {
  padding-inline-start: 24px; border-inline-start: 1px solid var(--border, #8995a54d); gap: 12px;
}
.zcc-cockpit-stencil[data-variant="timeline"] .zcc-cockpit-stencil-row {
  min-height: 33px; padding: 7px; border-radius: 6px;
  background: color-mix(in srgb, var(--accent, #377fca) 8%, transparent);
}
.zcc-cockpit-stencil[data-variant="timeline"] .zcc-cockpit-stencil-row:nth-child(even) { width: 78%; }
.zcc-cockpit-stencil-label {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden;
  clip-path: inset(50%); white-space: nowrap;
}
@keyframes zcc-cockpit-stencil-pulse {
  0%, 100% { opacity: .5; }
  50% { opacity: .9; }
}
@media (prefers-reduced-motion: reduce) {
  .zcc-cockpit-stencil-bar { animation: none; }
}
`;

/** A content-shaped placeholder for a section with no data to display yet. */
export function CockpitStencil({ label, variant = 'rows', rows = 3, className }: {
  label: string;
  variant?: CockpitStencilVariant;
  rows?: number;
  className?: string;
}) {
  return <div role="status" className={['zcc-cockpit-stencil', className].filter(Boolean).join(' ')} data-variant={variant}>
    <style>{styles}</style>
    <span className="zcc-cockpit-stencil-label">{label}</span>
    <div className="zcc-cockpit-stencil-shapes" aria-hidden="true">
      {variant === 'metric'
        ? <div className="zcc-cockpit-stencil-row"><span className="zcc-cockpit-stencil-bar" style={{ width: '5ch' }} /></div>
        : Array.from({ length: rows }, (_, index) => <div className="zcc-cockpit-stencil-row" key={index}>
          <span className="zcc-cockpit-stencil-copy">
            <span className="zcc-cockpit-stencil-bar" style={{ width: widths[index % widths.length] }} />
            <span className="zcc-cockpit-stencil-bar secondary" style={{ width: '42%' }} />
          </span>
          <span className="zcc-cockpit-stencil-bar secondary" />
        </div>)}
    </div>
  </div>;
}
