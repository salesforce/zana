import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronRight, RotateCw, Search, X } from 'lucide-react';
import { useCompactLayout } from '../../../hooks/useCompactLayout.js';
import { useDialogFocusTrap } from '../../../hooks/useDialogFocusTrap.js';
import { placePopoverMenu, useExclusivePopover } from '../../ui/PopoverPicklist.js';
import { stripModelBrandPrefix } from './model-brand-prefix.js';
import type { ModelPickerOption, PickerOption } from './model-picker-option.js';
import {
  buildModelNavRows,
  fuzzyFilter,
  modelSearchText,
  pinSelectedMoreModels,
  splitModelLabelTag
} from './model-picker-search.js';
import { providerIconForId } from './provider-icon.js';
import { emptyModelsHint } from './harness-login.js';
import { Skeleton } from '../../ui/Skeleton.js';
import '../../../styles/mobile-model-picker.css';

const MODEL_SEARCH_MIN_OPTIONS = 5;
const MENU_MIN_WIDTH = 208;
const MODEL_LOADING_ROW_WIDTHS = ['80px', '112px', '96px', '128px'] as const;

function ProviderMark({
  providerId,
  label,
  size
}: {
  providerId: string;
  label: string;
  size: number;
}) {
  const Icon = providerIconForId(providerId);
  if (Icon) return <Icon size={size} />;
  return <>{label.charAt(0)}</>;
}

export function showHarnessTabs(
  onSelectedProviderChange: ((value: string) => void) | undefined,
  providerCount: number
): boolean {
  return Boolean(onSelectedProviderChange) && providerCount >= 1;
}

export interface ModelReasoningPickerProps {
  providerOptions: readonly PickerOption<string>[];
  selectedProviderId: string;
  /** Omit to lock the harness (tabs hidden). */
  onSelectedProviderChange?: (value: string) => void;
  onUseDefaultProvider?: () => void;
  modelValue: string;
  modelOptions: readonly ModelPickerOption[];
  moreModelOptions?: readonly ModelPickerOption[];
  modelIsLoading?: boolean;
  modelLoadError?: string | null;
  modelLoadErrorDetail?: string | null;
  onOpen?: () => void;
  onReloadModels?: () => Promise<void> | void;
  /** Hide the model list (OpenCode native role pins its own model). */
  modelLockedLabel?: string;
  onModelChange: (value: string) => void;
  disabled?: boolean;
}

export function ModelReasoningPicker({
  providerOptions,
  selectedProviderId,
  onSelectedProviderChange,
  onUseDefaultProvider,
  modelValue,
  modelOptions,
  moreModelOptions = [],
  modelIsLoading = false,
  modelLoadError = null,
  modelLoadErrorDetail = null,
  onOpen,
  onReloadModels,
  modelLockedLabel,
  onModelChange,
  disabled
}: ModelReasoningPickerProps) {
  const [open, setOpen] = useExclusivePopover();
  const compact = useCompactLayout();
  const [query, setQuery] = useState('');
  const [showMoreModels, setShowMoreModels] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const moreToggleRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const sectionRef = useRef<HTMLDivElement>(null);
  const navId = useId();
  const canSwitchProviders = showHarnessTabs(onSelectedProviderChange, providerOptions.length);
  const selectedProvider = providerOptions.find((row) => row.value === selectedProviderId);
  const displayed = useMemo(
    () => pinSelectedMoreModels(modelOptions, moreModelOptions, modelValue),
    [modelOptions, moreModelOptions, modelValue]
  );
  const selectedModel = displayed.modelOptions.concat(displayed.moreModelOptions).find((row) => row.value === modelValue);
  const hasNoModels = displayed.modelOptions.length + displayed.moreModelOptions.length === 0;
  const triggerModelLabel = modelIsLoading
    ? 'Loading models...'
    : modelLockedLabel
      ? modelLockedLabel
      : stripModelBrandPrefix(
        selectedModel?.label
          ?? (modelValue
            || (hasNoModels ? emptyModelsHint(selectedProviderId, modelLoadError, modelLoadErrorDetail) : 'Select model')),
        selectedProviderId
      );
  const { base: triggerModelBase, tag: triggerModelTag } = splitModelLabelTag(triggerModelLabel);
  const triggerTitle = `${selectedProvider?.label ?? selectedProviderId}: ${triggerModelLabel}`;

  const normalizedQuery = query.trim().toLowerCase();
  const isSearching = normalizedQuery.length > 0;
  const filteredModels = useMemo(
    () => fuzzyFilter(displayed.modelOptions, normalizedQuery, (option) => modelSearchText(option, selectedProviderId)),
    [displayed.modelOptions, normalizedQuery, selectedProviderId]
  );
  const filteredMore = useMemo(
    () => fuzzyFilter(displayed.moreModelOptions, normalizedQuery, (option) => modelSearchText(option, selectedProviderId)),
    [displayed.moreModelOptions, normalizedQuery, selectedProviderId]
  );
  const navRows = useMemo(
    () => buildModelNavRows({
      modelOptions: filteredModels,
      moreModelOptions: filteredMore,
      isSearching: isSearching || (compact && showMoreModels)
    }),
    [filteredModels, filteredMore, isSearching, compact, showMoreModels]
  );
  const showSearch = !modelLockedLabel
    && !modelIsLoading
    && displayed.modelOptions.length + displayed.moreModelOptions.length > MODEL_SEARCH_MIN_OPTIONS;
  const showMorePanel = open && !compact && showMoreModels && !isSearching && filteredMore.length > 0;

  useDialogFocusTrap(menuRef, () => setOpen(false), open && compact);

  useEffect(() => {
    if (open && compact) closeRef.current?.focus();
  }, [open, compact]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setShowMoreModels(false);
      setActiveIndex(-1);
    } else if (showSearch && !compact) {
      searchRef.current?.focus();
    }
  }, [open, showSearch, compact]);

  useEffect(() => {
    if (isSearching) setShowMoreModels(false);
  }, [isSearching]);

  useEffect(() => {
    if (!open || !compact || !showMoreModels || isSearching || document.activeElement === searchRef.current) return;
    // More models becomes inline rows on mobile; hand focus off before the
    // removed disclosure can leave the keyboard outside the modal.
    menuRef.current?.querySelectorAll<HTMLButtonElement>('.model-reasoning-picker-row')[filteredModels.length]?.focus();
  }, [open, compact, showMoreModels, isSearching, filteredModels.length]);

  useEffect(() => {
    sectionRef.current?.scrollTo(0, 0);
  }, [normalizedQuery]);

  useEffect(() => {
    if (!open || compact || !triggerRef.current || !menuRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    // Give the 28px harness buttons room; longer rosters wrap inside the cap.
    const preferredWidth = canSwitchProviders
      ? Math.max(MENU_MIN_WIDTH, Math.min(320, providerOptions.length * 30 + 16))
      : MENU_MIN_WIDTH;
    const position = placePopoverMenu(rect, { width: window.innerWidth, height: window.innerHeight }, preferredWidth);
    const menu = menuRef.current;
    menu.style.left = `${position.left}px`;
    menu.style.width = `${Math.max(position.width, MENU_MIN_WIDTH)}px`;
    menu.style.maxHeight = `${position.maxHeight}px`;
    if (position.bottom != null) {
      menu.style.bottom = `${position.bottom}px`;
      menu.style.top = 'auto';
    } else {
      menu.style.top = `${position.top}px`;
      menu.style.bottom = 'auto';
    }
  }, [open, compact, navRows.length, canSwitchProviders, providerOptions.length]);

  useEffect(() => {
    if (!open || !compact || !menuRef.current) return;
    const menu = menuRef.current;
    const viewport = window.visualViewport;
    const resize = () => {
      // The visual viewport shrinks when the phone keyboard opens. Keep the
      // header and model results inside it rather than behind the keyboard.
      menu.style.top = `${viewport?.offsetTop ?? 0}px`;
      menu.style.height = `${viewport?.height ?? window.innerHeight}px`;
    };
    menu.removeAttribute('style');
    resize();
    viewport?.addEventListener('resize', resize);
    viewport?.addEventListener('scroll', resize);
    window.addEventListener('resize', resize);
    return () => {
      viewport?.removeEventListener('resize', resize);
      viewport?.removeEventListener('scroll', resize);
      window.removeEventListener('resize', resize);
      menu.removeAttribute('style');
    };
  }, [open, compact]);

  useEffect(() => {
    if (!showMorePanel || !menuRef.current || !moreMenuRef.current) return;
    const menuRect = menuRef.current.getBoundingClientRect();
    const panel = moreMenuRef.current;
    const width = Math.max(menuRect.width, MENU_MIN_WIDTH);
    const gap = 6;
    let left = menuRect.right + gap;
    if (left + width > window.innerWidth - 8) {
      left = Math.max(8, menuRect.left - width - gap);
    }
    const top = moreToggleRef.current?.getBoundingClientRect().top ?? menuRect.top;
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    panel.style.width = `${width}px`;
    panel.style.maxHeight = `${Math.max(120, window.innerHeight - top - 8)}px`;
  }, [showMorePanel, filteredMore.length]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        triggerRef.current?.contains(target)
        || menuRef.current?.contains(target)
        || moreMenuRef.current?.contains(target)
      ) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', close, true);
    return () => document.removeEventListener('mousedown', close, true);
  }, [open, setOpen]);

  const selectModel = (value: string) => {
    onModelChange(value);
    setOpen(false);
  };

  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (navRows.length === 0) return;
      setActiveIndex((current) => (current >= navRows.length - 1 ? 0 : current + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (navRows.length === 0) return;
      setActiveIndex((current) => (current <= 0 ? navRows.length - 1 : current - 1));
    } else if (event.key === 'Enter') {
      const row = navRows[activeIndex];
      if (!row) return;
      event.preventDefault();
      if (row.kind === 'model') selectModel(row.option.value);
      else setShowMoreModels((current) => !current);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
    }
  };

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      className="model-reasoning-picker-trigger"
      aria-label="Provider and model"
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={disabled}
      title={triggerTitle}
      data-testid="model-reasoning-picker-trigger"
      onClick={() => {
        // Safari does not focus a tapped button; make it the dialog's return
        // target instead of reopening the composer's keyboard on dismissal.
        if (compact) triggerRef.current?.focus();
        if (!open) onOpen?.();
        setOpen((current) => !current);
      }}
    >
      <span className="model-reasoning-picker-trigger-icon" aria-hidden="true">
        <ProviderMark
          providerId={selectedProviderId}
          label={selectedProvider?.label ?? selectedProviderId}
          size={14}
        />
      </span>
      {modelIsLoading ? (
        <>
          <span className="sr-only">Loading models</span>
          <Skeleton
            data-model-loading-placeholder="trigger-model"
            className="model-reasoning-picker-trigger-skel"
            width="40px"
          />
          <Skeleton
            data-model-loading-placeholder="trigger-reasoning"
            className="model-reasoning-picker-trigger-skel"
            width="32px"
          />
        </>
      ) : (
        <>
          <span className="model-reasoning-picker-trigger-model">{triggerModelBase}</span>
          {triggerModelTag ? (
            <span className="model-reasoning-picker-trigger-tag">{triggerModelTag}</span>
          ) : null}
        </>
      )}
      {disabled ? null : <ChevronDown size={14} aria-hidden="true" />}
    </button>
  );

  if (disabled) return trigger;

  return (
    <>
      {trigger}
      {open && createPortal(
        <div
          ref={menuRef}
          className={`model-reasoning-picker-menu model-reasoning-picker-menu--models${compact ? ' model-reasoning-picker-menu--mobile' : ''}`}
          role="dialog"
          aria-modal={compact || undefined}
          aria-label="Provider and model"
          data-testid="model-reasoning-picker-menu"
          onKeyDown={(event) => {
            if (compact && event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
            }
          }}
        >
          {compact && <header className="mobile-model-picker-header">
            <h2>{canSwitchProviders ? 'Harness & model' : 'Choose model'}</h2>
            <button ref={closeRef} type="button" aria-label="Close model picker" onClick={() => setOpen(false)}>
              <X size={22} aria-hidden="true" />
            </button>
          </header>}
          {canSwitchProviders ? (
            <>
              <div className="model-reasoning-picker-section-label model-reasoning-picker-model-header">
                <span>Harness</span>
                {onUseDefaultProvider && <button className="settings-btn" type="button" onClick={() => {
                  onUseDefaultProvider();
                  setOpen(false);
                  triggerRef.current?.focus();
                }}>Use default</button>}
              </div>
              <div className="model-reasoning-picker-tabs" role="tablist" aria-label="Harness">
              {providerOptions.map((provider) => {
                const active = provider.value === selectedProviderId;
                return (
                  <button
                    key={provider.value}
                    type="button"
                    role="tab"
                    aria-label={provider.label}
                    aria-selected={active}
                    className={`model-reasoning-picker-tab${active ? ' is-active' : ''}`}
                    data-testid={`model-reasoning-provider-${provider.value}`}
                    onClick={(event) => {
                      if (compact) {
                        event.currentTarget.focus();
                        setQuery('');
                        setShowMoreModels(false);
                        setActiveIndex(-1);
                        sectionRef.current?.scrollTo(0, 0);
                      }
                      if (provider.value !== selectedProviderId) onSelectedProviderChange?.(provider.value);
                    }}
                  >
                    <ProviderMark providerId={provider.value} label={provider.label} size={compact ? 22 : 14} />
                    {compact && <span>{provider.label}</span>}
                  </button>
                );
              })}
              </div>
            </>
          ) : null}
          {showSearch ? (
            <div className="model-reasoning-picker-search">
              <Search size={13} aria-hidden="true" />
              <input
                ref={searchRef}
                value={query}
                placeholder="Search models"
                aria-label="Search models"
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(-1);
                }}
                onKeyDown={onSearchKeyDown}
              />
            </div>
          ) : null}
          <div ref={sectionRef} className="model-reasoning-picker-section">
            <ModelPickerHeader
              key={selectedProviderId}
              onReload={modelLockedLabel ? undefined : onReloadModels}
              loading={modelIsLoading}
            />
            {modelLoadError && !hasNoModels && !modelLockedLabel ? (
              <div role="status" className="model-reasoning-picker-hint">
                Showing previously loaded models. {emptyModelsHint(selectedProviderId, modelLoadError, modelLoadErrorDetail)}
              </div>
            ) : null}
            {modelLockedLabel ? (
              <div className="model-reasoning-picker-hint" data-testid="model-reasoning-locked">
                {modelLockedLabel}
              </div>
            ) : modelIsLoading ? (
              <ModelPickerLoadingRows />
            ) : navRows.length === 0 ? (
              <div className="model-reasoning-picker-hint">
                {isSearching ? 'No matching models' : emptyModelsHint(selectedProviderId, modelLoadError, modelLoadErrorDetail)}
              </div>
            ) : navRows.map((row, index) => {
              if (row.kind === 'more-toggle') {
                return (
                  <button
                    key="more-toggle"
                    ref={moreToggleRef}
                    type="button"
                    id={`${navId}-opt-${index}`}
                    className={`model-reasoning-picker-row${showMoreModels || activeIndex === index ? ' is-active' : ''}`}
                    aria-expanded={showMoreModels}
                    data-testid="model-reasoning-more-toggle"
                    onClick={() => setShowMoreModels((current) => !current)}
                  >
                    <span>More models</span>
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                );
              }
              const selected = row.option.value === modelValue;
              return (
                <button
                  key={row.option.value}
                  type="button"
                  id={`${navId}-opt-${index}`}
                  className={`model-reasoning-picker-row${selected ? ' is-selected' : ''}${activeIndex === index ? ' is-active' : ''}`}
                  data-testid={`model-reasoning-model-${row.option.value}`}
                  onClick={() => selectModel(row.option.value)}
                >
                  <span>{stripModelBrandPrefix(row.option.label, selectedProviderId)}</span>
                  {selected ? <Check size={14} aria-hidden="true" /> : null}
                </button>
              );
            })}
          </div>
        </div>,
        document.body
      )}
      {showMorePanel && createPortal(
        <div
          ref={moreMenuRef}
          className="model-reasoning-picker-more"
          role="listbox"
          aria-label="More models"
          data-testid="model-reasoning-more-menu"
        >
          {filteredMore.map((option) => {
            const selected = option.value === modelValue;
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={selected}
                className={`model-reasoning-picker-row${selected ? ' is-selected' : ''}`}
                data-testid={`model-reasoning-more-${option.value}`}
                onClick={() => selectModel(option.value)}
              >
                <span>{stripModelBrandPrefix(option.label, selectedProviderId)}</span>
                {selected ? <Check size={14} aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>,
        document.body
      )}
    </>
  );
}

function ModelPickerHeader({ onReload, loading }: {
  onReload?: () => Promise<void> | void;
  loading: boolean;
}) {
  const [reloading, setReloading] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const reload = async () => {
    if (!onReload || pending.current || loading) return;
    pending.current = true;
    setReloading(true);
    setFailed(false);
    try {
      await onReload();
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setReloading(false);
    }
  };
  return <>
    <div className="model-reasoning-picker-section-label model-reasoning-picker-model-header">
      <span>Model</span>
      {onReload ? <button
        type="button"
        className={`model-reasoning-picker-reload${reloading ? ' is-reloading' : ''}`}
        title={reloading ? 'Reloading models…' : 'Reload models'}
        aria-label={reloading ? 'Reloading models' : 'Reload models'}
        aria-busy={reloading}
        disabled={loading || reloading}
        onClick={() => { void reload(); }}
      >
        <RotateCw size={13} aria-hidden="true" />
      </button> : null}
    </div>
    {failed ? <div role="status" className="model-reasoning-picker-hint">
      Could not reload models. Try again.
    </div> : null}
  </>;
}

function ModelPickerLoadingRows() {
  return (
    <div role="status" aria-label="Loading models" className="model-reasoning-picker-loading">
      <span className="sr-only">Loading models</span>
      {MODEL_LOADING_ROW_WIDTHS.map((width) => (
        <div
          key={width}
          data-model-loading-row=""
          aria-hidden
          className="model-reasoning-picker-loading-row"
        >
          <Skeleton width={width} />
        </div>
      ))}
    </div>
  );
}
