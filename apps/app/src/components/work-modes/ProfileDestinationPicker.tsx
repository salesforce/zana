import { ArrowDown, ArrowUp, PanelLeft, PanelsTopLeft, Search } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ProfileDestination } from '../../lib/profile-destinations.js';
import { PopoverPicklist } from '../ui/PopoverPicklist.js';
import { canShowInBasic } from '../../lib/basic-view-page.js';
import { resolveIcon } from '../../lib/resolveIcon.js';

export function ProfileDestinationPicker({ rows, home, labels, onChange, basicHome, onBasicHome }: {
  basicHome?: string; onBasicHome?(id: string | undefined): void;
  rows: ProfileDestination[];
  home: string;
  labels: ReadonlyMap<string, string>;
  onChange(rows: ProfileDestination[]): void;
}) {
  const [query, setQuery] = useState('');
  const [announcement, announce] = useState('');
  const fieldset = useRef<HTMLFieldSetElement>(null);
  const focusAfterToggle = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (focusAfterToggle.current !== null) {
      const checkbox = Array.from(fieldset.current?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [])
        .find(element => element.value === focusAfterToggle.current);
      (checkbox ?? fieldset.current?.querySelector<HTMLInputElement>('input[type="search"]'))?.focus();
      focusAfterToggle.current = null;
    }
  }, [rows]);
  const visible = (row: ProfileDestination) => row.visible || row.id === home || !!row.fixedVisible;
  const selected = rows.filter(visible);
  const groups = new Map<string, ProfileDestination[]>();
  const filter = query.trim().toLowerCase();
  for (const row of rows) {
    if (visible(row)) continue;
    const group = row.group || row.owner?.panel.title || 'App';
    if (!(row.label + ' ' + group).toLowerCase().includes(filter)) continue;
    const items = groups.get(group);
    if (items) items.push(row);
    else groups.set(group, [row]);
  }
  function toggle(row: ProfileDestination) {
    const show = !visible(row);
    focusAfterToggle.current = row.id;
    onChange(rows.map(item => item.id === row.id ? { ...item, visible: show } : item));
    announce(labels.get(row.id) + (show ? ' added to the sidebar.' : ' removed from the sidebar.'));
  }
  function move(from: number, to: number) {
    const next = [...rows];
    const left = rows.indexOf(selected[from]!);
    const right = rows.indexOf(selected[to]!);
    [next[left], next[right]] = [rows[right]!, rows[left]!];
    onChange(next);
    announce(labels.get(selected[from]!.id) + ' moved to position ' + (to + 1) + ' of ' + selected.length + '.');
  }
  const choice = (row: ProfileDestination, checked: boolean) => {
    const Icon = resolveIcon(row.icon);
    const label = labels.get(row.id);
    return <label>
      <input type="checkbox" aria-label={`Show ${label} in sidebar`} value={row.id} checked={checked}
        disabled={row.id === home || row.fixedVisible || (!checked && !row.available)}
        onChange={() => toggle(row)} />
      <Icon className="profile-destination-icon" size={15} aria-hidden="true" />
      <span className="profile-destination-name">{label}</span>
      {row.id === home && <small className="profile-home-label">Home</small>}
      {!row.available && <small className="profile-unavailable-label">Unavailable</small>}
    </label>;
  };
  const basicChoices = rows.filter(canShowInBasic);
  const basicHomeOptions = basicChoices.filter(row => row.basic)
    .map(row => ({ value: row.id, label: labels.get(row.id)! }));
  return <div className="profile-layout-columns">
    <fieldset className="profile-destinations profile-layout-section">
      <legend><span className="profile-section-title"><PanelLeft size={15} aria-hidden="true" />Advanced sidebar</span></legend>
      <span className="sr-only" aria-live="polite">{announcement}</span>
      <div className="profile-composer-panes">
        <div className="profile-composer-pane">
          <h4>On sidebar</h4>
          <div className="profile-composer-items" role="group" aria-label="On sidebar">
            {selected.map((row, index) => <div key={row.id} className="profile-destination">
              {choice(row, true)}
              <button type="button" className="icon-btn" aria-label={`Move ${labels.get(row.id)} up`}
                disabled={index === 0} onClick={() => move(index, index - 1)}><ArrowUp size={14} /></button>
              <button type="button" className="icon-btn" aria-label={`Move ${labels.get(row.id)} down`}
                disabled={index === selected.length - 1} onClick={() => move(index, index + 1)}><ArrowDown size={14} /></button>
            </div>)}
          </div>
        </div>
        <div className="profile-composer-pane">
          <h4>Available to add</h4>
          <label className="profile-catalog-search"><Search size={14} aria-hidden="true" />
            <input type="search" aria-label="Search available items" placeholder="Search items or sources" value={query} onChange={e => setQuery(e.target.value)} />
          </label>
          <div className="profile-composer-items" role="group" aria-label="Available to add">
            {Array.from(groups, ([group, items]) => <div key={group}>
              <h5>{group}</h5>
              {items.map(row => <div key={row.id} className="profile-destination">{choice(row, false)}</div>)}
            </div>)}
            {!groups.size && <p className="profile-bot-note" role="status">{query.trim() ? 'No matching items.' : 'All items are on the sidebar.'}</p>}
          </div>
        </div>
      </div>
    </fieldset>
    <fieldset className="profile-destinations profile-layout-section">
      <legend><span className="profile-section-title"><PanelsTopLeft size={15} aria-hidden="true" />Available in Basic</span></legend>
      <div className="profile-composer-pane profile-basic-choices">
        <p className="profile-bot-note">Choose the pages shown in Basic’s View shortcuts.</p>
        {onBasicHome && basicHomeOptions.length > 0 && <label className="profile-basic-home">Basic home
          <PopoverPicklist ariaLabel="Basic home" value={basicHome ?? ''} searchable={basicHomeOptions.length + 1 > 8}
            options={[{ value: '', label: 'First shortcut' }, ...basicHomeOptions]}
            onChange={id => onBasicHome(id || undefined)}/>
        </label>}
        <div className="profile-basic-grid">
          {basicChoices.map(row => <label className="profile-toggle" key={row.id}>
            <input type="checkbox" aria-label={`Show ${labels.get(row.id)} in Basic`} checked={row.basic === true}
              onChange={event => onChange(rows.map(item => item.id === row.id ? { ...item, basic: event.target.checked } : item))} />
            {labels.get(row.id)}
          </label>)}
          {!basicChoices.length && <p className="profile-bot-note">No pages are available for Basic shortcuts.</p>}
        </div>
      </div>
    </fieldset>
  </div>;
}
