import { PopoverPicklist } from '../ui/PopoverPicklist.js';
import { useEffect, useId, useRef, useState } from 'react';
import { House, PanelsTopLeft, Sparkles } from 'lucide-react';
import { DEFAULT_VIEW_ID, isPersonalViewId, type ProfileBotRef } from '@zana-ai/zcc-domain';
import { resolveProfileBotPins, type ProfileBotDirectory } from '../../lib/profile-bots.js';
import type { PageBuilder } from './use-view-page-build.js';
import { ViewAiCustomization, VIEW_AI_TAB_TITLE } from './ViewAiCustomization.js';
import { useCompactLayout } from '../../hooks/useCompactLayout.js';
import { activeClosableTab } from '../thread/secondary-panel/threadSecondaryPanelState.js';
import { useSecondaryPanel } from '../thread/secondary-panel/useThreadSecondaryPanel.js';
import { ProfileBotPicker } from './ProfileBots.js';
import { ProfileConnectionPicker } from './ProfileConnectionPicker.js';
import { BasicProfileSidebar, ProfileDestinationPicker } from './ProfileDestinationPicker.js';
import { basicAssistantId, basicConversationsSection, basicTeamActions } from '../../lib/basic-sidebar-layout.js';
import { destinationLabels } from '../../lib/profile-destination-labels.js';
import { profileRevision, type ViewProfile } from '../../lib/view-profiles.js';
import { layoutDestinations, type ProfileDestination } from '../../lib/profile-destinations.js';
import type { PluginWorkMode } from '../../lib/work-mode.js';

const interfaceTabs = ['Basic', 'Advanced'] as const;

export interface ProfileLayoutDraft {
  basicHome?: string;
  basicSidebarOrder?: string[];
  home: string;
  rows: ProfileDestination[];
  pins: ProfileBotRef[] | undefined;
  context: boolean;
  connectionId?: string;
  providerSettings?: ViewProfile['providerSettings'];
}

export function ProfileEditor({ initial, destinations, mode, modes = [], layoutSources = [], copyLayout, pageBuilder, routePageId, basic = false, basicSections = [], duplicate, directory, focusPins, defaultId, fromManager = false, onCancel, onDelete, onSave }: {
  basic?: boolean;
  fromManager?: boolean;
  basicSections?: readonly { id: string; label: string }[];
  pageBuilder?: PageBuilder;
  routePageId?: string;
  modes?: readonly PluginWorkMode[];
  layoutSources?: readonly { id: string; name: string }[];
  copyLayout?(id: string): ProfileLayoutDraft;
  initial: ViewProfile; destinations: readonly ProfileDestination[]; mode?: PluginWorkMode; duplicate: boolean;
  directory: ProfileBotDirectory; focusPins: boolean; defaultId: string; onCancel(): void; onDelete?(): void; onSave(value: ViewProfile, makeDefault: boolean): void;
}) {
  const titleId = useId();
  const tabsId = useId();
  const editorRef = useRef<HTMLElement>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const aiButtonRef = useRef<HTMLButtonElement>(null);
  const compact = useCompactLayout();
  const panelOwner = JSON.stringify(['view-editor', initial.id, duplicate]);
  const aiPanel = useSecondaryPanel(panelOwner, { getContainerWidthPx: () => layoutRef.current?.clientWidth || 1200 });
  const { state: aiPanelState, activateTab, close } = aiPanel;
  const aiOpen = aiPanelState.isOpen;
  const activeAiTab = activeClosableTab(aiPanelState);
  const latestAiTab = aiPanelState.tabs.findLast(tab => tab.kind === 'agent');
  useEffect(() => {
    if (!aiOpen || activeAiTab?.kind === 'agent') return;
    if (latestAiTab) activateTab(latestAiTab.id);
    else {
      close();
      aiButtonRef.current?.focus();
    }
  }, [aiOpen, activeAiTab, latestAiTab, activateTab, close]);
  const [activeTab, setActiveTab] = useState<(typeof interfaceTabs)[number]>(basic && !focusPins ? 'Basic' : 'Advanced');
  const [base] = useState(() => profileRevision(initial.id));
  const [pins, setPins] = useState<ProfileBotRef[] | undefined>(initial.pinnedBots);
  const [remove, setRemove] = useState(false);
  const [name, setName] = useState(duplicate ? initial.name.slice(0, 72) + ' copy' : initial.name);
  const [basicHome, setBasicHome] = useState(initial.basicHome);
  const primaryAssistant = directory.bots.find(bot => bot.primaryInBasic);
  const [basicSidebarOrder, setBasicSidebarOrder] = useState(initial.basicSidebarOrder);
  const [home, setHome] = useState(initial.home);
  const [connection, setConnection] = useState(initial.connectionId ?? '');
  const [context, setContext] = useState(initial.showContext);
  const [rows, setRows] = useState([...destinations]);
  useEffect(() => {
    // Keep manual order and visibility while installed destinations change during an edit.
    setRows(edited => {
      const available = new Map(destinations.map(row => [row.id, row]));
      const merged = edited.map(row => {
        const updated = available.get(row.id);
        if (!updated) return row.available ? { ...row, available: false, href: undefined } : row;
        available.delete(row.id);
        return updated === row ? row : { ...updated, visible: row.visible, basic: row.basic };
      });
      if (!available.size && merged.every((row, index) => row === edited[index])) return edited;
      return [...merged, ...available.values()];
    });
  }, [destinations]);
  const [makeDefault, setMakeDefault] = useState(!duplicate && initial.id === defaultId);
  const [saveError, setSaveError] = useState('');
  const [settings, setSettings] = useState(initial.providerSettings);
  const [copiedFrom, setCopiedFrom] = useState('');
  const [copyRevision, setCopyRevision] = useState(0);
  useEffect(() => {
    const opener = document.activeElement;
    const editor = editorRef.current;
    if (!focusPins) headingRef.current?.focus();
    return () => {
      const active = document.activeElement;
      if (opener instanceof HTMLElement && opener.isConnected &&
        (active === document.body || editor?.contains(active))) {
        opener.focus();
      }
    };
  }, [focusPins]);
  const effectiveBasicHome = rows.find(row => row.id === basicHome && row.visible && row.basic)?.id;
  const labels = destinationLabels(rows);
  const visibleOwners = new Set(rows.filter(row => row.visible || row.id === home).map(row => row.owner?.key));
  // Rows without an owner occur for host items and views saved before contributors were available.
  const primaryUsed = visibleOwners.has(initial.provider) || (!rows.some(row => row.owner) && !!mode);
  const foreignModes = modes.filter(item => item.key !== initial.provider && visibleOwners.has(item.key));
  const recordModes = [...(primaryUsed && mode ? [mode] : []), ...foreignModes]
    .filter(item => item.panel.experimental_workMode?.supportsRecordContext !== false);
  // A generic AI request to change record context needs an unambiguous contributor.
  const aiContextMode = recordModes.length === 1 ? recordModes[0] : undefined;
  const aiContext = aiContextMode && aiContextMode.key !== initial.provider
    ? (settings?.[aiContextMode.key]?.showContext ?? true) : context;

  function updateSettings(key: string, change: { connectionId?: string; showContext?: boolean }) {
    setSettings(current => ({ ...current, [key]: { ...current?.[key], ...change } }));
  }
  function applyCopy(source: string) {
    if (!copyLayout) return;
    try {
      const layout = copyLayout(source);
      setCopyRevision(value => value + 1);
      setBasicHome(layout.basicHome); setHome(layout.home); setRows(layout.rows); setPins(layout.pins);
      setBasicSidebarOrder(layout.basicSidebarOrder);
      setContext(layout.context); setSettings(layout.providerSettings); setConnection(layout.connectionId ?? '');
      setCopiedFrom(layoutSources.find(row => row.id === source)?.name ?? '');
      setSaveError('');
    } catch (error) { setSaveError(error instanceof Error ? error.message : 'Could not copy the layout.'); }
  }
  const title = duplicate ? 'Duplicate view' : 'Customize view';
  function closeAi() {
    close();
    aiButtonRef.current?.focus();
  }
  function toggleAi() {
    if (aiOpen) closeAi();
    else if (activeAiTab?.kind === 'agent') aiPanel.open();
    else if (latestAiTab) activateTab(latestAiTab.id);
    else aiPanel.addTab({ kind: 'agent', title: VIEW_AI_TAB_TITLE });
  }
  function save() {
    try {
      if (!duplicate && profileRevision(initial.id) !== base) throw new Error('This view changed in another window. Close the editor and reopen it to use the latest settings.');
      onSave({ ...initial, pinnedBots: duplicate ? resolveProfileBotPins({ ...initial, pinnedBots: pins }, directory) : pins, name: name.trim(), home, basicHome: effectiveBasicHome, connectionId: connection || undefined,
        destinations: layoutDestinations(rows, home), basicSidebarOrder, showContext: context, providerSettings: settings }, makeDefault);
    } catch (error) { setSaveError(error instanceof Error ? error.message : 'Could not save the view.'); }
  }
  return <section ref={editorRef} className="profile-editor" aria-labelledby={titleId} onKeyDown={event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.stopPropagation();
    if (aiOpen) closeAi();
    else onCancel();
  }}>
    <header className="profile-editor-header profile-customize-header">
      <div>
        <h1 ref={headingRef} tabIndex={-1} id={titleId}><PanelsTopLeft size={18} aria-hidden="true" />{title}</h1>
        {fromManager && <small className="profile-editor-view-name">{initial.name}</small>}
      </div>
      <button ref={aiButtonRef} className="btn" type="button" aria-expanded={aiOpen} onClick={toggleAi}>
        <Sparkles size={15} aria-hidden="true" /> Customize with AI
      </button>
    </header>
    <div ref={layoutRef}
      className={`profile-editor-layout plugin-panel-host-layout${aiOpen ? ' is-secondary-open' : ''}${aiOpen && aiPanelState.isMaximized ? ' is-secondary-maximized' : ''}${compact ? ' is-compact' : ''}`}
      style={aiOpen ? { ['--thread-secondary-width' as string]: `${aiPanelState.widthPx}px` } : undefined}>
      <div className="profile-editor-pane split-plugin-main">
        <div className="profile-editor-fields">
          <div className="profile-editor-form">
            <div className="profile-fields profile-layout-fields">
              <label>Name<input value={name} maxLength={80} readOnly={!duplicate && initial.id === DEFAULT_VIEW_ID}
                onChange={event => setName(event.target.value)} /></label>
              {copyLayout && layoutSources.length > 0 && <label>Copy layout from
                <PopoverPicklist ariaLabel="Copy layout from" value="" placeholder="Choose a view…" searchable={layoutSources.length > 8}
                  onChange={applyCopy} options={layoutSources.map(row => ({ value: row.id, label: row.name }))} />
              </label>}
              {copiedFrom && <p className="profile-copy-status" role="status">Copied the layout from {copiedFrom}.</p>}
            </div>
            <div className="profile-editor-tabs" role="tablist" aria-label="Interface settings" onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === 'Home' ? 'Basic' : event.key === 'End' ? 'Advanced' : activeTab === 'Basic' ? 'Advanced' : 'Basic';
              setActiveTab(next);
              document.getElementById(tabsId + '-tab-' + next)?.focus();
            }}>
              {interfaceTabs.map(tab => <button key={tab} type="button" role="tab" id={tabsId + '-tab-' + tab}
                aria-controls={tabsId + '-panel-' + tab} aria-selected={activeTab === tab} tabIndex={activeTab === tab ? 0 : -1}
                onClick={() => setActiveTab(tab)}>{tab}</button>)}
            </div>
            <div className="profile-editor-tabpanel" role="tabpanel" id={tabsId + '-panel-Advanced'} aria-labelledby={tabsId + '-tab-Advanced'}
              hidden={activeTab !== 'Advanced'} tabIndex={0}>
              <label className="profile-editor-home"><House size={14} aria-hidden="true" />Home
                <PopoverPicklist ariaLabel="Home" value={home} onChange={setHome} searchable={rows.length > 12}
                  options={rows.filter(row => row.href && (row.available || row.id === home))
                    .map(row => ({ value: row.id, label: labels.get(row.id)! }))} />
              </label>
              <ProfileDestinationPicker key={copyRevision} rows={rows} home={home} labels={labels} onChange={setRows}
                botPins={directory.providers.length || pins !== undefined ? {
                  count: resolveProfileBotPins({ provider: initial.provider, pinnedBots: pins }, directory).length,
                  focus: focusPins,
                  editor: <ProfileBotPicker profile={initial} directory={directory} pins={pins} onChange={setPins} focus={focusPins} />,
                } : undefined} />
              {(primaryUsed || connection) && <div className="profile-fields">
                <ProfileConnectionPicker mode={mode} value={connection} label="Connection" onChange={setConnection} />
              </div>}
              {recordModes.some(item => item.key === initial.provider) &&
                <label className="profile-toggle"><input type="checkbox" checked={context} onChange={event => setContext(event.target.checked)} />Show record context</label>}
              {foreignModes.filter(item => item.panel.experimental_workMode?.listConnections || item.panel.experimental_workMode?.supportsRecordContext !== false)
                .map(item => <fieldset key={item.key} className="profile-provider-settings">
                  <legend>{item.panel.title}</legend>
                  <div className="profile-fields">
                    <ProfileConnectionPicker mode={item} value={settings?.[item.key]?.connectionId ?? ''} label={item.panel.title + ' connection'}
                      onChange={id => updateSettings(item.key, { connectionId: id || undefined })} />
                  </div>
                  {item.panel.experimental_workMode?.supportsRecordContext !== false && <label className="profile-toggle">
                    <input type="checkbox" checked={settings?.[item.key]?.showContext ?? true}
                      onChange={event => updateSettings(item.key, { showContext: event.target.checked })} />
                    Show {item.panel.title} record context
                  </label>}
                </fieldset>)}
            </div>
            <div className="profile-editor-tabpanel" role="tabpanel" id={tabsId + '-panel-Basic'} aria-labelledby={tabsId + '-tab-Basic'}
              hidden={activeTab !== 'Basic'} tabIndex={0}>
              <BasicProfileSidebar rows={rows} home={home} labels={labels} onChange={setRows} basicHome={effectiveBasicHome} onBasicHome={setBasicHome}
                actions={[...Object.values(basicTeamActions), ...(primaryAssistant ? [{ id: basicAssistantId, label: primaryAssistant.name }] : [])]}
                sections={[...basicSections, basicConversationsSection]} order={basicSidebarOrder} onOrder={setBasicSidebarOrder} />
            </div>
            <label className="profile-toggle"><input type="checkbox" checked={makeDefault}
              disabled={!duplicate && initial.id === defaultId} onChange={event => setMakeDefault(event.target.checked)} />Default for new windows</label>
            {!duplicate && onDelete && isPersonalViewId(initial.id) && <div className="profile-delete">
              {remove ? <><p>Delete this view? Your threads and records will stay available.</p>
                <button className="btn danger" onClick={() => {
                  if (profileRevision(initial.id) !== base) { setSaveError('This view changed. Reopen the editor before deleting it.'); return; }
                  try { onDelete(); } catch { setSaveError('The view could not be deleted.'); }
                }}>Confirm delete</button>
                <button className="btn" onClick={() => setRemove(false)}>Keep view</button></>
                : <button className="btn" onClick={() => setRemove(true)}>Delete view</button>}
            </div>}
          </div>
        </div>
        <footer className="profile-editor-footer">
          {saveError && <p role="alert">{saveError}</p>}
          <button type="button" className="btn" onClick={onCancel}>{fromManager ? 'Back to Views' : 'Cancel'}</button>
          <button type="button" className="btn primary" disabled={!name.trim() || (duplicate && pins === undefined && directory.loading)} onClick={save}>
            {duplicate ? 'Create view' : 'Save view'}
          </button>
        </footer>
      </div>
      <ViewAiCustomization key={copyRevision} ownerId={panelOwner} panel={aiPanel} onClose={closeAi}
        authoring={pageBuilder && { id: (duplicate ? 'copy/' : '') + initial.id, api: pageBuilder, routePageId, basic: activeTab === 'Basic', basicHome: effectiveBasicHome,
          place(id, makeHome) {
            setRows(items => items.map(row => row.id === id ? { ...row, visible: true, basic: makeHome || activeTab === 'Basic' || row.basic } : row));
            if (makeHome) setBasicHome(id);
          },
        }} draft={{ name, home, rows, pins, context: aiContext, contextProvider: aiContextMode?.key }} options={{ provider: initial.provider, directory, supportsRecordContext: !!aiContextMode }}
        onApply={draft => {
          setName(draft.name); setHome(draft.home); setRows(draft.rows); setPins(draft.pins); setSaveError('');
          if (draft.contextProvider === initial.provider) setContext(draft.context);
          else if (draft.contextProvider && draft.context !== (settings?.[draft.contextProvider]?.showContext ?? true))
            updateSettings(draft.contextProvider, { showContext: draft.context });
        }} />
    </div>
  </section>;
}
