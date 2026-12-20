import { useState } from 'react';
import { Crown, List, Minus, Plus, TriangleAlert, Workflow } from 'lucide-react';
import { effectiveRoles, TEAM_LIMIT_BOUNDS, type Persona, type TeamSlot } from '@zana-ai/zcc-domain/product';
import { personaIcon } from '../lib/profileIcon.js';
import './SquadConfigurationMap.css';

export const TEAM_SLOT_MAX = 16;

export function SquadConfigurationSwitch({ map, onChange }: { map: boolean; onChange: (map: boolean) => void }) {
  return (
    <div className="squad-config-switch" role="group" aria-label="Squad configuration">
      <button type="button" aria-pressed={!map} onClick={() => onChange(false)}><List size={14} /> Roster</button>
      <button type="button" aria-pressed={map} onClick={() => onChange(true)}><Workflow size={14} /> Map</button>
    </div>
  );
}

type WorkerOptions = Pick<TeamSlot, 'quantity' | 'startOnDemand' | 'freshContextPerUnit'>;

interface Props {
  slots: TeamSlot[];
  orchestratorId?: string;
  personas: ReadonlyMap<string, Persona>;
  planOptions: boolean;
  limit?: number;
  onUpdate?: (index: number, patch: WorkerOptions) => void;
  onRoster: () => void;
}

/** Keep original draft indices even when the coordinator is listed last or workers share a persona. */
export function SquadConfigurationMap({ slots, orchestratorId, personas, planOptions, limit, onUpdate, onRoster }: Props) {
  const [selection, setSelection] = useState<number>();
  const members = slots.map((slot, index) => {
    const persona = personas.get(slot.personaId);
    const coordinator = !!orchestratorId && slot.personaId === orchestratorId;
    return {
      index, slot, persona, coordinator,
      name: slot.label?.trim() || persona?.name || slot.personaId,
      roles: effectiveRoles(slot, persona) ?? [],
      quantity: coordinator ? 1 : Math.max(1, Math.min(TEAM_SLOT_MAX, slot.quantity ?? 1)),
      delayed: !coordinator && planOptions && !!slot.startOnDemand,
      fresh: !coordinator && planOptions && !!slot.freshContextPerUnit
    };
  });
  // As in expandTeamSlots, every occurrence of the orchestrator persona represents a single seat.
  const coordinator = members.find(m => m.coordinator);
  const workers = members.filter(m => !m.coordinator);
  const selected = workers.find(m => m.index === selection) ??
    (coordinator && selection === coordinator.index ? coordinator : workers[0] ?? coordinator);
  if (!selected) return (
    <div className="squad-config-empty">
      <p>Add a persona to start mapping this Squad.</p>
      <button type="button" className="settings-btn" onClick={onRoster}>Open roster</button>
    </div>
  );
  const total = workers.reduce((sum, w) => sum + w.quantity, coordinator ? 1 : 0);
  const delayed = workers.reduce((sum, w) => sum + (w.delayed ? w.quantity : 0), 0);
  const max = limit ?? TEAM_LIMIT_BOUNDS.maxConcurrent.max;
  const { persona, index, quantity } = selected;
  const card = (member: typeof selected) => (
    <button key={member.index} type="button" className="squad-config-node"
      aria-pressed={index === member.index} onClick={() => setSelection(member.index)}>
      <span className="squad-config-identity">
        <span className="squad-config-icon" aria-hidden>
          {member.coordinator ? <Crown size={17} /> : member.persona ? personaIcon(member.persona, 17) : <TriangleAlert size={16} />}
        </span>
        <span>
          <strong>{member.name}</strong>
          <small>{member.coordinator ? 'Coordinator' : member.roles.join(' · ') || member.persona?.name || 'Worker'}</small>
        </span>
        {!member.coordinator && <b>× {member.quantity}</b>}
      </span>
      <span className="squad-config-meta">
        <span>{!member.persona ? 'Unknown persona' : member.persona.modelLevel ? member.persona.modelLevel + ' tier' : 'Default tier'}</span>
        <span>{member.coordinator ? 'Starts first' : member.delayed ? 'On demand' : 'At launch'}</span>
        {member.fresh && <span>Fresh session per unit</span>}
      </span>
    </button>
  );

  return (
    <section className="squad-config-map" aria-label="Squad configuration map">
      <div className="squad-config-summary" aria-live="polite">
        <strong>{total} {total === 1 ? 'agent' : 'agents'} · {coordinator ? '1 coordinator' : 'No coordinator'}</strong>
        <span>{total - delayed} at launch{planOptions && <> · {delayed} on demand</>}</span>
        {total > max && <span className="squad-config-warning">This roster exceeds the limit of {max} agents.</span>}
      </div>
      <div className="squad-config-canvas">
        {coordinator && <div className="squad-config-lead">{card(coordinator)}</div>}
        {workers.length > 0 && (
          <div className="squad-config-workers" data-count={workers.length}>{workers.map(card)}</div>
        )}
        {coordinator && workers.length > 0 && <p>Lines show coordination. The plan determines task order.</p>}
        {!coordinator && <p>Choose a crown in the roster to assign an orchestrator.</p>}
      </div>
      <div className="squad-config-inspector" role="group" aria-label="Selected member">
        <div className="squad-config-heading">
          <strong>{selected.name}</strong>
          {onUpdate && !selected.coordinator && (
            <div className="squad-config-count">
              Workers
              <button type="button" aria-label="Remove one worker" disabled={quantity <= 1}
                onClick={() => onUpdate(index, { quantity: quantity - 1 })}><Minus size={14} /></button>
              <b>{quantity}</b>
              <button type="button" aria-label="Add one worker" disabled={quantity >= TEAM_SLOT_MAX}
                onClick={() => onUpdate(index, { quantity: quantity + 1 })}><Plus size={14} /></button>
            </div>
          )}
        </div>
        {!persona && <p className="squad-config-warning">Unknown persona · {selected.slot.personaId}</p>}
        {persona && persona.name !== selected.name && <small>{persona.name}</small>}
        {persona?.description && <p>{persona.description}</p>}
        {onUpdate && !selected.coordinator && planOptions && (
          <div className="squad-config-options">
            <label><input type="checkbox" checked={selected.delayed}
              onChange={e => onUpdate(index, { startOnDemand: e.target.checked })} /> Start when needed</label>
            <label><input type="checkbox" checked={selected.fresh}
              onChange={e => onUpdate(index, { freshContextPerUnit: e.target.checked })} /> Fresh session per unit</label>
            <small>These options apply to plan-driven CLI Squads.</small>
          </div>
        )}
        {persona && (
          <details>
            <summary>Persona settings</summary>
            <dl>
              <dt>Model</dt><dd>{persona.model || 'Default'}</dd>
              <dt>Reasoning</dt><dd>{persona.reasoningLevel || 'Default'}</dd>
              <dt>Routing roles</dt><dd>{selected.roles.join(', ') || 'None'}</dd>
              <dt>Skills allowlist</dt><dd>{persona.skills?.join(', ') ?? 'Unrestricted'}{persona.skills?.length === 0 && 'Always-allowed only'}</dd>
              <dt>MCP allowlist</dt><dd>{persona.mcpServers?.join(', ') ?? 'Unrestricted'}{persona.mcpServers?.length === 0 && 'Always-allowed only'}</dd>
            </dl>
          </details>
        )}
      </div>
    </section>
  );
}
