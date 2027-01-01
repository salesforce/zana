import { placePopoverMenu, PopoverPicklist, useExclusivePopover } from '@zana-ai/zcc-ui/popover-picklist';
import { ArrowUpRight, Check, ChevronDown, ChevronRight, ListFilter, MoreHorizontal, Pin, Plus, RefreshCw } from 'lucide-react';
import { profileDirectory } from './src/profile-directory.js';
import { botConversationThreads, profileBotId, profileTemplate, PROFILE_TEMPLATES, recordTypes, profileBot } from './src/profile-templates.js';
import { VaultPanel } from './src/vault/VaultPanel.js';
import { Section, botSectionCss } from './src/BotSection.js';
import { BotMemory, type MemoryDraft } from './src/BotMemory.js';
import { HelperLibrary } from './src/helper/HelperLibrary.js';
import { BotFiles } from './src/BotFiles.js';
import { MachinesPanel, continuityCss, useContinuity, type Continuity } from './src/ContinuityPanel.js';
import { ContinuityWork } from './src/ContinuityWork.js';
import { BotMonitor, monitorCss } from './src/BotMonitor.js';
import { ServicePanel, useAutonomy, type Autonomy, type AutonomyLink } from './src/BotAutonomy.js';
import { useWebhooks, WebhookForm, WebhookRow } from './src/WebhooksPanel.js';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { definePluginApp, experimental_MachineSetup as MachineSetup, Markdown, useRealtime, useRpc, useZccDeepLinks, useZccNavigate, type BasicSidebarSectionProps, type PluginActivityPanelProps, type PluginOwnedThreadIconProps, type PluginOwnedThreadTitleProps, type PluginSidebarSectionProps, type PluginThreadPanelProps } from '@zana-ai/zcc-plugin-sdk/app';
import { BOT_COLORS, DIRECT_INTERVAL_MINUTES, MIN_ROUTINE_INTERVAL_MINUTES, ROUTINE_KINDS, type RoutineKind, defaultBotColor, defaultBotShape, describeCron, type BotRoutine, type BotShape } from './src/model.js';
import type { BotActivity, BotActivityRow } from './src/activity.js';
import { GMAIL_CONNECTOR, GMAIL_ROUTE, type GmailConnection } from './src/gmail-connection.js';
import type { BotJobView, BotView } from './src/service.js';
import type { BotHostProject as BotProject } from './src/bot-hosts.js';
import type { PluginSdkProjectMachine } from '@zana-ai/zcc-plugin-sdk/server';

const CHANNEL = 'bots:changed';
type BotState = 'new' | 'working' | 'asleep' | 'missing' | 'unknown';

const muted: CSSProperties = { color: 'var(--text-muted)' };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function botState(bot: BotView): BotState {
  if (bot.hasActiveWork || bot.activeJobs > 0) return 'working';
  if (!bot.mainThreadId) return 'new';
  if (!bot.mainThreadStatus) return 'missing';
  if (bot.mainThreadStatus === 'unknown') return 'unknown';
  if (bot.mainThreadStatus === 'active' || bot.mainThreadStatus === 'starting' || bot.mainThreadStatus === 'stopping') return 'working';
  return 'asleep';
}

const STATE_LABEL: Record<BotState, string> = { new: 'Not started', working: 'Working', asleep: 'Asleep', missing: 'Thread missing', unknown: 'Status unavailable' };
const COLOR_NAMES = ['Blue', 'Orange', 'Green', 'Purple', 'Red', 'Yellow', 'Pink', 'Teal'];
const NOTICE_MS = 4_000;

/** Panel layout and bot identity. Form controls inherit Zana’s settings-field styles. */
const connectionCss = `
.bt-gmail{display:inline-flex;align-items:center;vertical-align:middle;gap:5px;padding:4px 8px;border-radius:999px;white-space:nowrap;
  --bt-warm:color-mix(in srgb,var(--accent-gold,#d68a10) 56%,var(--text-primary));color:var(--bt-warm);
  background:color-mix(in srgb,var(--bt-warm) 8%,transparent);border:1px solid color-mix(in srgb,var(--bt-warm) 30%,transparent);
  font-family:inherit;font-size:12px;font-weight:600;line-height:16px;cursor:pointer;-webkit-app-region:no-drag}
.bt-gmail::before{content:"";border-radius:50%;width:6px;height:6px;background:currentColor}
.bt-gmail:hover{background:color-mix(in srgb,var(--bt-warm) 16%,transparent)}
.bt-gmail:focus-visible{outline:2px solid var(--accent-blue);outline-offset:2px}
.bt-gmail-note{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:6px 0;font-size:12px;color:var(--text-muted)}
`;

const CSS = connectionCss + `
.bt-root{container-type:inline-size;line-height:1.5;background:var(--bg-panel);display:flex;height:100%;min-height:0;font-size:13px;color:var(--text-primary)}
.bt-layout{display:grid;width:100%;min-height:0;grid-template-columns:170px minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
.bt-root :where(button){font:inherit;color:inherit}
.bt-root :focus-visible{outline:2px solid var(--accent-blue);outline-offset:2px}
.bt-list{min-width:0;background:var(--bg-base);border-right:1px solid var(--border);padding:8px;overflow:auto;display:flex;flex-direction:column;gap:2px}
.bt-list-head{display:flex;align-items:center;justify-content:space-between;padding:4px 4px 8px}
.bt-list-head h1{font-size:13px;font-weight:600;margin:0}
.bt-item{width:100%;display:flex;gap:10px;align-items:center;text-align:left;padding:7px 8px;border:0;background:transparent;border-radius:8px;cursor:pointer}
.bt-item:hover{background:var(--bg-hover)}
.bt-item[aria-current="true"]{background:var(--bg-elevated)}
.bt-item .bt-name{display:block;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-item small{color:var(--text-muted);font-size:11px}
.bt-dot{width:7px;height:7px;border-radius:50%;display:inline-block;margin-right:5px;vertical-align:1px;background:var(--text-dim,#6e7681)}
.bt-dot[data-state="working"]{background:var(--success,#3fb950);box-shadow:0 0 0 3px color-mix(in srgb,var(--success,#3fb950) 20%,transparent)}
.bt-dot[data-state="missing"],.bt-dot[data-state="unknown"]{background:var(--accent-gold,#d4a017)}
.bt-main{min-height:0;flex:1;min-width:0;overflow:auto;scrollbar-gutter:stable both-edges}
.bt-page{container:bot-page / inline-size;box-sizing:content-box;max-width:880px;margin-inline:auto;padding:0 clamp(12px,3%,32px) 48px}
.bt-page>.bt-hero{padding-top:22px}
.bt-hero{display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.bt-hero-text{flex:1;min-width:180px}
.bt-hero h2{margin:0;font-size:23px;letter-spacing:-.035em;font-weight:600}
.bt-hero-text > p{margin:2px 0 0;color:var(--text-muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.bt-actions{display:flex;gap:6px}
.bt-chips{display:flex;gap:6px;margin-top:10px;flex-wrap:wrap}
.bt-chip{font-size:11px;padding:2px 8px;border-radius:999px;background:var(--bg-elevated);color:var(--text-muted);border:1px solid var(--border)}
.bt-chip.is-warn{color:var(--warning,var(--text-muted));background:transparent;border:0;padding:0}
.bt-tabs{display:flex;flex-wrap:wrap;gap:0 clamp(9px,3cqi,16px);margin-top:18px;border-bottom:1px solid var(--border)}
.bt-tabs button{border:0;background:transparent;padding:8px 0;cursor:pointer;color:var(--text-muted);border-bottom:2px solid transparent;margin-bottom:-1px}
.bt-tabs button[aria-selected="true"]{color:var(--text-primary);border-bottom-color:var(--accent-blue);font-weight:500}
.bt-grow{flex:1;min-width:0}
.bt-conversation{display:flex;align-items:center;gap:10px;width:100%;text-align:left;border:0;border-bottom:1px solid var(--border);padding:10px 16px;background:transparent;color:var(--text-primary);cursor:pointer}
.bt-conversation:last-child{border-bottom:0}.bt-conversation:hover{background:var(--bg-hover)}
.bt-conversation .bt-grow{overflow-wrap:anywhere}
.bt-routine-actions{display:flex;align-items:center;gap:12px;max-width:100%}
.bt-record-options{display:flex;flex-wrap:wrap;justify-content:flex-start;align-items:center;gap:4px 18px;padding:6px 16px}
.bt-record-options label.bt-record-option{display:inline-flex;flex:0 0 auto;flex-direction:row;align-items:center;justify-content:flex-start;gap:8px;min-height:32px;margin:0;padding:0;cursor:pointer}
.bt-record-options .bt-record-option input[type=checkbox]{width:16px;height:16px;min-width:0;flex:none;margin:0;accent-color:var(--accent-blue)}
.bt-rowacts{display:flex;align-items:center;gap:4px;flex-wrap:wrap;min-width:0}
.bt-row.is-routine{flex-wrap:wrap}
.bt-when{text-align:right;font-size:12px;color:var(--text-muted)}
.bt-row.is-routine .bt-grow{flex:1 1 130px}
.bt-sw{width:30px;height:18px;border-radius:999px;border:0;background:var(--border-strong,#4a4c57);position:relative;cursor:pointer;flex:none;padding:0}
.bt-sw::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;transition:left .15s;box-shadow:0 1px 2px rgba(0,0,0,.25)}
.bt-sw[aria-checked="true"]{background:var(--accent-blue)}
.bt-sw[aria-checked="true"]::after{left:14px}
.bt-sw:disabled{cursor:progress;opacity:.7}
.bt-personality-field.bt-field{display:grid;gap:8px;grid-template-columns:minmax(0,1fr)}
.bt-field{display:block;margin-top:10px;color:var(--text-muted);font-size:12px}
.bt-field > :is(input,textarea){display:block;width:100%;margin-top:4px;font-size:13px}
.bt-field > .bt-picker{margin-top:4px;width:100%;min-width:0}
.bt-target{overflow-wrap:anywhere}
.bt-host-help summary{cursor:pointer;color:var(--text-primary);font-size:13px;font-weight:500}
.bt-host-help p{margin:8px 0 0}
.bt-host-help[open] summary{margin-bottom:6px}
.bt-create .bt-target{margin-top:10px;background:var(--bg-base)}
.bt-target-head{display:flex;align-items:center;gap:6px 12px;justify-content:space-between;flex-wrap:wrap;margin-bottom:4px}
.bt-target-head strong{color:var(--text-primary);font-weight:500;font-size:13px}
.bt-target-head .is-online{color:var(--success,var(--text-muted))}
.bt-target-head .is-offline{color:var(--warning,var(--text-muted))}
.bt-colors{display:flex;gap:6px}
.bt-colors button{width:16px;height:16px;border-radius:50%;border:0;cursor:pointer;padding:0}
.bt-colors button[aria-checked="true"]{box-shadow:0 0 0 2px var(--bg-panel),0 0 0 3.5px var(--text-primary)}
.bt-colors.is-lg button{width:20px;height:20px}
.bt-note{font-size:12px;color:var(--text-muted);margin:6px 0 0}
.bt-alert{font-size:12px;color:var(--danger,#f85149);margin:6px 0 0}
.bt-create{max-width:520px;margin:0 auto;padding:28px 20px}
.bt-empty{padding:24px;color:var(--text-muted)}
.bt-av{position:relative;display:inline-block;flex:none}
.bt-av svg{display:block;overflow:visible}
.bt-av g{transform-box:view-box}
.bt-av .bt-body{transform-origin:50px 86px}
.bt-av .bt-blink{transform-origin:50px 46px}
.bt-av.is-live .bt-body,.bt-item:is(:hover,:focus-visible) .bt-av .bt-body{animation:bt-wobble 2.6s ease-in-out infinite}
.bt-av.is-live[data-state="working"] .bt-body,.bt-item:is(:hover,:focus-visible) .bt-av[data-state="working"] .bt-body{animation:bt-hop .9s ease-in-out infinite}
.bt-av.is-live[data-state="asleep"] .bt-body,.bt-item:is(:hover,:focus-visible) .bt-av[data-state="asleep"] .bt-body{animation:bt-breathe 3s ease-in-out infinite}
.bt-av.is-live .bt-look,.bt-item:is(:hover,:focus-visible) .bt-av .bt-look{animation:bt-look 5s ease-in-out infinite}
.bt-av.is-live .bt-blink,.bt-item:is(:hover,:focus-visible) .bt-av .bt-blink{animation:bt-blink 3.8s infinite}
@keyframes bt-wobble{0%,100%{transform:rotate(0)}25%{transform:translateX(-3px) rotate(-7deg)}50%{transform:translateY(-3px)}75%{transform:translateX(3px) rotate(7deg)}}
@keyframes bt-hop{0%,100%{transform:translateY(0) scale(1)}45%{transform:translateY(-7px) scale(.98,1.03)}80%{transform:translateY(0) scale(1.04,.96)}}
@keyframes bt-breathe{0%,100%{transform:scale(1)}50%{transform:scale(1.045,.92)}}
@keyframes bt-look{0%,22%,100%{transform:translate(0,0)}30%,48%{transform:translate(6px,-1px)}56%,74%{transform:translate(-5px,1px)}}
@keyframes bt-blink{0%,90%,100%{transform:scaleY(1)}94%{transform:scaleY(.1)}}
@media (prefers-reduced-motion:reduce){.bt-av *{animation:none!important}}
.bt-topline,.bt-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.bt-topline{border-bottom:1px solid var(--border);padding-block:9px;color:var(--text-muted);font-size:12px;overflow-wrap:anywhere}
.bt-meta{font-size:12px;color:var(--text-muted)}
.bt-settings-panel fieldset{border:0;min-width:0;padding:0;margin:0}
.bt-savebar{position:sticky;bottom:0;z-index:2;display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;
  margin-top:16px;padding:10px 12px;border:1px solid var(--border);border-radius:9px;background:var(--bg-panel);box-shadow:0 2px 12px rgb(0 0 0 / .12)}
.bt-savebar .bt-note,.bt-savebar .bt-alert{margin:0}
.bt-savebar-message{flex:1 1 120px;min-width:0;font-size:12px;color:var(--text-muted)}
.bt-savebar-actions{display:flex;gap:6px}
.bt-root .bt-field :is(input,select,textarea){box-sizing:border-box}
.bt-memory summary{display:flex;align-items:center;justify-content:space-between;gap:12px;cursor:pointer}
.bt-memory summary::-webkit-details-marker{display:none}
.bt-memory summary::after{content:"";width:6px;height:6px;flex:none;border-right:1.5px solid var(--text-muted);border-bottom:1.5px solid var(--text-muted);transform:rotate(-45deg);margin-right:3px}
.bt-memory[open]>summary::after{transform:rotate(45deg)}
.bt-memory p{white-space:pre-wrap;overflow-wrap:anywhere}
.bt-library{display:grid;gap:10px}
.bt-library>.bt-sec{margin-top:0}
.bt-library-disclosure{padding:0}
.bt-library-disclosure>summary,.bt-library-jobs>header{padding:10px 16px}
.bt-library-jobs h3{margin:0;font-size:inherit;font-weight:500}
.bt-grow,.bt-hero-text,.bt-memory{overflow-wrap:anywhere}
.bt-root .settings-field{margin-bottom:0}
@container (max-width:700px){.bt-layout{grid-template-columns:135px minmax(0,1fr)}.bt-list-head{flex-wrap:wrap}.bt-when{text-align:left}.bt-row.is-routine .bt-grow{flex-basis:55%}}
@container (max-width:520px){.bt-layout{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}.bt-root .bt-list{max-height:110px;flex-direction:row;align-items:center;overflow:auto;border-right:0;border-bottom:1px solid var(--border)}.bt-list .bt-item{width:auto;flex:none}.bt-list-head{flex:none;gap:4px}.bt-page{padding-bottom:32px}.bt-page>.bt-hero{padding-top:16px}.bt-row{flex-wrap:wrap}.bt-colors{flex-wrap:wrap}}
.bt-root code{font-size:12px}
@container bot-page (max-width:540px){
  .bt-row.is-routine{display:grid;grid-template-columns:minmax(0,1fr);gap:8px}
  .bt-routine-actions{justify-content:space-between}
}
${botSectionCss}
${monitorCss}
${continuityCss}
`;

const BODY: Record<BotShape, ReactNode> = {
  blob: <path d="M50 14c20 0 34 14 34 34 0 6 2 10 2 16 0 14-14 22-36 22S14 78 14 64c0-6 2-10 2-16 0-20 14-34 34-34z" />,
  cloud: (
    <>
      <circle cx={38} cy={50} r={20} /><circle cx={61} cy={43} r={22} /><circle cx={73} cy={62} r={15} />
      <circle cx={28} cy={64} r={15} /><rect x={28} y={54} width={46} height={26} rx={13} />
    </>
  ),
  hexagon: <polygon points="50,17 79,34 79,66 50,83 21,66 21,34" strokeWidth={14} strokeLinejoin="round" />,
  round: <circle cx={50} cy={52} r={34} />,
};

/**
 * Grok-style avatar: a colored body (shape picked per bot), eyes that blink and look around,
 * closed while the bot sleeps. `live` animates it always; otherwise it animates on list-row hover.
 */
type BotIdentity = Pick<BotView, 'id' | 'name' | 'color' | 'isPrimaryAssistant' | 'gmailConnection'> & { topicTitle?: string };

export function BotAvatar({ bot, size = 40, live = false }: { bot: BotIdentity | BotView; size?: number; live?: boolean }) {
  const state = 'mainThreadStatus' in bot ? botState(bot) : undefined;
  const color = bot.color ?? defaultBotColor(bot.id);
  const shape = defaultBotShape(bot.id);
  const asleep = state === 'asleep';
  const eye = state === 'working' ? 16 : 14;
  if (bot.isPrimaryAssistant) return <span className="bt-av zcc-product-avatar" style={{ width: size, height: size }} aria-hidden="true" />;
  return (
    <span className={`bt-av${live ? ' is-live' : ''}`} style={{ width: size, height: size }} data-state={state} data-shape={shape} aria-hidden="true">
      <svg width={size} height={size} viewBox="0 0 100 100">
        <g className="bt-body">
          <g style={{ fill: color, stroke: color }} strokeWidth={0}>{BODY[shape]}</g>
          {asleep ? (
            <path d="M36 52q5 4 10 0M56 52q5 4 10 0" stroke="#fff" strokeWidth={4} fill="none" strokeLinecap="round" />
          ) : (
            <g className="bt-look">
              <g className="bt-blink">
                <rect x={38} y={38} width={7} height={eye} rx={3.5} fill="#fff" transform="rotate(-8 41 45)" />
                <rect x={55} y={38} width={7} height={eye} rx={3.5} fill="#fff" transform="rotate(-8 58 45)" />
              </g>
            </g>
          )}
        </g>
      </svg>
    </span>
  );
}

function BotListIdentity({ bot, live, statusId, caption, children }: {
  bot: BotView; live: boolean; statusId?: string; caption?: ReactNode; children?: ReactNode;
}) {
  const state = botState(bot);
  return <>
    <BotAvatar bot={bot} size={30} live={live} />
    <span style={{ minWidth: 0 }}>
      <span className="bt-name">{bot.name}</span>
      {caption}
      <small id={statusId}><span className="bt-dot" data-state={state} />{bot.isPrimaryAssistant && bot.continuity ? 'Shared assistant' : STATE_LABEL[state]}{children}</small>
    </span>
  </>;
}

function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange(next: boolean): void }) {
  return <button type="button" className="bt-sw" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} />;
}

/** Arrow keys move between sibling items (tabs, radios) and select the focused one. */
function arrowNav(event: KeyboardEvent<HTMLElement>, count: number, index: number, pick: (next: number) => void): void {
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : step ? (index + step + count) % count : -1;
  if (next < 0) return;
  event.preventDefault();
  pick(next);
  const items = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="tab"],[role="radio"]');
  items?.[next]?.focus();
}

/** One RPC action with its own busy flag and feedback, shown next to the control that ran it. */
function useAction(botId: string) {
  const rpc = useRpc();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const running = useRef(false);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  const run = useCallback(async (method: string, args: Record<string, unknown>, done?: string) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await rpc.call(method, { bot: botId, ...args });
      if (done) setNotice(done);
      return true;
    } catch (err) {
      setError(message(err));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, [rpc, botId]);
  const feedback = (error || notice) ? (
    <>
      {error && <span role="alert" className="bt-alert" style={{ display: 'block' }}>{error}</span>}
      {notice && <span role="status" className="bt-note" style={{ display: 'block' }}>{notice}</span>}
    </>
  ) : null;
  return { run, busy, feedback, clearFeedback: () => { setError(''); setNotice(''); } };
}

function useBotList() {
  const rpc = useRpc();
  const [bots, setBots] = useState<BotView[]>([]);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const seq = useRef(0);
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const pending = useRef(false);
  const refresh = useCallback(async (changedId?: string) => {
    // A second change while another bot is loading supersedes the first
    // request. Read the whole list then so neither update can get lost.
    const botId = pending.current ? undefined : changedId;
    pending.current = true;
    clearTimeout(retry.current);
    const mine = ++seq.current;
    async function load(attempt: number): Promise<void> {
      try {
        const rows = (await (botId ? rpc.call('list', { botId }) : rpc.call('list'))) as BotView[];
        if (mine !== seq.current) return;
        if (botId && rows.length <= 1 && (!rows.length || rows[0]?.id === botId)) {
          setBots(current => rows.length
            ? current.map(bot => bot.id === botId ? rows[0]! : bot)
            : current.filter(bot => bot.id !== botId));
        } else {
          setBots(rows);
        }
        setError('');
      } catch (err) {
        if (mine !== seq.current) return;
        const detail = message(err);
        if (detail.includes('Plugin update in progress') && attempt < 8) {
          retry.current = setTimeout(() => { void load(attempt + 1); }, Math.min(250 * 2 ** attempt, 4000));
          return;
        }
        setError(detail);
      }
      pending.current = false;
      setLoaded(true);
    }
    await load(0);
  }, [rpc]);

  useEffect(() => {
    void refresh();
    return () => { seq.current++; clearTimeout(retry.current); };
  }, [refresh]);
  const lastChange = useRef<{ generation: string; revision: number } | undefined>(undefined);
  useRealtime(CHANNEL, payload => {
    const { botId, generation, revision } = (payload ?? {}) as Record<string, unknown>;
    // A socket gap may have hidden another bot's deletion. Only patch one
    // row when the worker generation and signal sequence are continuous.
    const previous = lastChange.current;
    const current = typeof generation === 'string' && typeof revision === 'number'
      && Number.isSafeInteger(revision) && revision > 0 ? { generation, revision } : undefined;
    lastChange.current = current;
    const consecutive = current && (previous
      ? current.generation === previous.generation && current.revision === previous.revision + 1
      : current.revision === 1);
    void refresh(consecutive && !error && typeof botId === 'string' && bots.some(bot => bot.id === botId)
      ? botId : undefined);
  });

  return { bots, loaded, error, refresh };
}

const activityCss = `
.bt-activity-panel .bt-av{flex:none}
.bt-activity-working{flex:none;margin-top:2px;font-size:11px;line-height:1.4;color:var(--success,var(--text-primary))}
.bt-activity-message{margin:0;padding:8px;font-size:12px;color:var(--text-muted)}
`;

const activityStatus: Record<BotActivityRow['state'], string> = {
  working: 'Working',
  finished: 'Finished',
  posted: 'Posted to chat',
  failed: 'Failed'
};

export function BotActivityPanel({ projectId, onNavigate, onWorkingCountChange }: PluginActivityPanelProps) {
  const rpc = useRpc();
  const navigate = useZccNavigate();
  const refresh = useRef<() => void>(undefined);
  const [activity, setActivity] = useState<BotActivity>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let disposed = false;
    let fetching = false;
    let queued = false;
    async function load() {
      if (fetching) {
        queued = true;
        return;
      }
      fetching = true;
      try {
        const result = await rpc.call('activity', { projectId }) as BotActivity;
        if (!disposed) {
          setActivity(result);
          setFailed(false);
        }
      } catch {
        if (!disposed) setFailed(true);
      } finally {
        fetching = false;
        if (queued && !disposed) {
          queued = false;
          void load();
        }
      }
    }
    refresh.current = () => void load();
    refresh.current();
    return () => { disposed = true; refresh.current = undefined; };
  }, [rpc, projectId]);
  useRealtime(CHANNEL, () => refresh.current?.());

  const workingCount = failed ? 0 : activity?.workingCount ?? 0;
  useEffect(() => onWorkingCountChange(workingCount), [workingCount, onWorkingCountChange]);

  const open = (row?: BotActivityRow) => {
    if (row?.threadId) navigate.toThread(row.threadId);
    else navigate.toPluginPanel('bots', row ? { subPath: row.bot.id } : undefined);
    onNavigate();
  };

  const groups = [
    { title: 'Working now', rows: activity?.working ?? [] },
    { title: 'Recent activity', rows: activity?.recent ?? [] }
  ].filter(group => group.rows.length > 0);
  return <div className="quick-access-list bt-activity-panel">
    <style>{activityCss}</style>
    {failed ? (
      <p role="status" className="bt-activity-message">Bot activity is unavailable.</p>
    ) : !activity ? (
      <p role="status" className="bt-activity-message">Loading bot activity…</p>
    ) : (
      <>
        {groups.length === 0 && (
          <p className="bt-activity-message">{activity.hasBots ? 'No recent bot activity.' : 'No bots in this scope.'}</p>
        )}
        {groups.map(group => (
          <section className="quick-access-section" key={group.title} aria-label={group.title}>
            <h3 className="quick-access-section-heading">{group.title}</h3>
            {group.rows.map(row => (
              <button type="button" className="quick-access-row" key={row.id} onClick={() => open(row)}>
                <BotAvatar bot={row.bot} size={22} />
                <span className="quick-access-row-text">
                  <span className="quick-access-row-title">{row.state === 'working' ? row.bot.name : row.title}</span>
                  {row.state === 'working' ? <span className="quick-access-row-preview">{row.title}</span> : (
                    <span className="quick-access-row-meta">
                      <span className="quick-access-row-project">{row.bot.name} · {activityStatus[row.state]}</span>
                      <time dateTime={new Date(row.at).toISOString()} title={new Date(row.at).toLocaleString()}>
                        {new Date(row.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                      </time>
                    </span>
                  )}
                </span>
                {row.state === 'working' && <span className="bt-activity-working">Working</span>}
              </button>
            ))}
          </section>
        ))}
      </>
    )}
    <button type="button" className="quick-access-row" onClick={() => open()}>
      <span className="quick-access-row-preview">View all bots →</span>
    </button>
  </div>;
}

const basicListCss = `
.bt-basic { margin-bottom: 18px; font-size: 13px; line-height: 1.5; color: var(--text-primary); }
.bt-basic-body { position: relative; }
.bt-basic .bt-list-head h2 { margin: 0; font-size: 13px; font-weight: 600; color: inherit; }
.bt-basic .bt-list-head button { color: inherit; font-family: inherit; }
.bt-basic-toggle { display: flex; align-items: center; gap: 5px; padding: 3px 0; border: 0; background: transparent; cursor: pointer; }
.bt-basic .bt-list-head h2:has(> .bt-basic-toggle[aria-roledescription="sortable"]) { flex: 1; }
.bt-basic-toggle[aria-roledescription="sortable"] { width: 100%; cursor: grab; touch-action: none; }
.bt-basic-toggle[aria-roledescription="sortable"]:active { cursor: grabbing; }
.bt-basic-toggle:disabled { cursor: default; }
.bt-basic-toggle[aria-expanded="false"] svg { transform: rotate(-90deg); }
.bt-basic-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; max-height: min(45vh, 440px); overflow-y: auto; overscroll-behavior: contain; }
.bt-basic-item { display: flex; min-width: 0; align-items: center; border-radius: 8px; }
.bt-basic-item:is(:hover, :has(:focus-visible, [aria-expanded="true"])) { background: var(--sidebar-hover); }
.bt-basic-item:has([aria-current="page"]) { background: color-mix(in srgb, var(--accent-blue) 12%, var(--bg-panel)); }
.bt-basic-row[aria-current="page"] .bt-name { font-weight: 650; }
.bt-basic-row time { flex: none; align-self: flex-start; margin-left: auto; font-size: 10px; font-weight: 400; white-space: nowrap; color: var(--text-muted); }
.bt-basic-caption { display: block; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; color: var(--text-muted); font-size: 11px; line-height: 14px; }
.bt-basic-row .bt-basic-caption + small:has(.bt-dot:is([data-state="new"], [data-state="asleep"])) {
  position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;
}
.bt-basic-pinned { flex: none; color: var(--text-muted); transform: rotate(35deg); }
.bt-basic-actions { display: grid; place-items: center; flex: none; width: 28px; height: 28px; border-radius: 5px;
  padding: 0; margin-right: 4px; background: transparent; border: 0; color: var(--text-muted); cursor: pointer; }
.bt-basic-actions:is(:hover, [aria-expanded="true"]) { color: var(--text-primary); background: var(--sidebar-hover); }
.bt-basic .bt-basic-actions:focus-visible, .bt-basic .bt-basic-row:focus-visible { outline-offset: -2px; }
@media (hover: hover) and (pointer: fine) {
  .bt-basic-actions { opacity: 0; pointer-events: none; }
  .bt-basic-item:is(:hover, :has(:focus-visible)) .bt-basic-actions,
  .bt-basic-actions[aria-expanded="true"] { opacity: 1; pointer-events: auto; }
}
@media (pointer: coarse) { .bt-basic-actions { width: 44px; height: 44px; } }
.bt-basic .bt-basic-menu { inset: auto; min-width: 0; box-sizing: border-box; overflow-y: auto; overscroll-behavior: contain; }
.bt-basic-menu button { border: 0; background: transparent; cursor: pointer; }
.bt-basic-menu button:disabled { opacity: .5; cursor: default; }
.bt-basic .bt-basic-row { flex: 1; min-width: 0; font: inherit; color: inherit; background: transparent; }
[data-mobile='false'] .bt-basic { margin-bottom: 5px; padding-bottom: 4px; border-bottom: 1px solid var(--border); }
[data-mobile='false'] .bt-basic .bt-list-head { min-height: 24px; padding: 0 6px; }
[data-mobile='false'] .bt-basic .bt-list-head h2 { font-size: 11px; color: var(--text-muted); }
[data-mobile='false'] .bt-basic .bt-list-head .bt-btn { min-height: 24px; width: 24px; padding: 0; color: var(--text-muted); }
[data-mobile='false'] .bt-basic .bt-list-head .bt-btn span { display: none; }
[data-mobile='false'] .bt-basic-list { gap: 0; }
[data-mobile='false'] .bt-basic .bt-basic-row { min-height: 48px; padding: 6px 7px; gap: 9px; font-size: 13px; line-height: 18px; }
[data-mobile='false'] .bt-basic-row .bt-av svg { width: 30px; height: 30px; }
[data-mobile='false'] .bt-basic-row small { display: block; font-size: 10px; line-height: 14px; }
[data-mobile='false'] .bt-basic-row small:has(.bt-dot[data-state="asleep"]) {
  position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;
}
[data-mobile='true'] .bt-basic { margin-bottom: 4px; border-bottom: 1px solid var(--border); }
[data-mobile='true'] .bt-basic .bt-list-head { padding: 0 0 0 6px; }
[data-mobile='true'] .bt-basic .bt-list-head h2 { flex: 1; font-size: 14px; }
[data-mobile='true'] .bt-basic-toggle { width: 100%; }
[data-mobile='true'] .bt-basic-toggle svg { width: 14px; height: 14px; }
[data-mobile='true'] .bt-basic :is(.bt-basic-toggle, .bt-basic-row, .bt-list-head .bt-btn) { min-height: 44px; }
[data-mobile='true'] .bt-basic .bt-basic-row { padding: 4px 8px; gap: 8px; }
[data-mobile='true'] .bt-basic-row .bt-av svg { width: 24px; height: 24px; }
[data-mobile='true'] .bt-basic-row .bt-av + span { display: flex; align-items: baseline; gap: 8px; }
[data-mobile='true'] .bt-basic-row .bt-av + span:has(.bt-basic-caption) { display: block; }
[data-mobile='true'] .bt-basic-row small { flex: none; }
[data-mobile='true'] .bt-basic-actions { width: 44px; height: 44px; opacity: 1; pointer-events: auto; }
.bt-basic-dialog { box-sizing: border-box; width: min(500px, calc(100vw - 32px)); max-height: calc(100dvh - 32px);
  padding: 0; margin: auto; border: 1px solid var(--border); border-radius: 12px; background: var(--bg-panel); }
.bt-basic-dialog::backdrop { background: rgb(0 0 0 / 45%); }
.bt-basic-dialog .bt-root { height: auto; }
.bt-basic-dialog .bt-create { min-width: 0; }
.bt-basic .bt-note, .bt-basic [role="alert"] { color: var(--text-muted); font-size: 11px; }
`;

function botPinRank(viewPins: PluginSidebarSectionProps['viewPins']) {
  const pinOrder = new Map(viewPins?.ids.map((id, index) => [id, viewPins.ids.length - index]));
  return (bot: BotView) => viewPins ? pinOrder.get(profileBotId(bot)) ?? -1 : bot.pinnedAt ?? -1;
}

function BasicBotRow({ bot, viewPins, pinned, activeThreadId, opening, onOpen, onUpdate, conversationPreviews }: {
  conversationPreviews?: BasicSidebarSectionProps['conversationPreviews'];
  bot: BotView; viewPins?: BasicSidebarSectionProps['viewPins']; pinned: boolean; activeThreadId: string | null; opening: boolean; onOpen(): void; onUpdate(): Promise<void>;
}) {
  const current = Boolean(activeThreadId && bot.mainThreadId === activeThreadId);
  const statusId = useId();
  const latest = botConversationThreads(bot).map(id => conversationPreviews?.get(id))
    .filter(row => row != null).sort((a, b) => b.at - a.at)[0];
  const caption = botState(bot) === 'asleep' && latest ? latest.text : bot.isHelper ? 'Help using the app' : '';
  const captionId = caption ? statusId + '-caption' : undefined;
  const { busy, feedback, run } = useAction(bot.id);
  const { open, setOpen, close, menuId, trigger, menu } = useBotSidebarMenu();
  const label = `Actions for ${bot.name}`;

  async function togglePinned() {
    close();
    if (viewPins) viewPins.set(profileBotId(bot), !pinned);
    else if (await run('update', { patch: { pinned: !pinned } })) await onUpdate();
  }

  return <>
    <div className="bt-basic-item" onContextMenu={event => {
      event.preventDefault();
      event.stopPropagation();
      setOpen(true);
    }}>
      <button type="button" className="bt-item bt-basic-row" title={bot.name} aria-label={bot.name}
        aria-describedby={captionId ? `${captionId} ${statusId}` : statusId}
        aria-current={current ? 'page' : undefined}
        aria-busy={opening} disabled={opening} onClick={onOpen}>
        <BotListIdentity bot={bot} live={current} statusId={statusId}
          caption={captionId && <span className="bt-basic-caption" id={captionId} title={caption}>{caption}</span>} />
        {latest && <time title={new Date(latest.at).toLocaleString()}>{new Date(latest.at).toDateString() === new Date().toDateString()
          ? new Date(latest.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
          : new Date(latest.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</time>}
        {pinned && <Pin className="bt-basic-pinned" size={12} aria-hidden="true" />}
      </button>
      <button ref={trigger} type="button" className="bt-basic-actions" aria-label={label} title={label}
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(value => !value)}>
        <MoreHorizontal size={16} aria-hidden="true" />
      </button>
      {open && <div id={menuId} ref={menu} className="sidebar-projects-organize-menu bt-basic-menu"
        role="dialog" aria-label={label} onKeyDown={event => {
          if (event.key === 'Escape') { event.stopPropagation(); close(); }
        }}>
        <button type="button" disabled={opening} onClick={() => { close(); onOpen(); }}>Open chat</button>
        <button type="button" disabled={busy || !!viewPins && !pinned && !viewPins.canAdd} onClick={() => void togglePinned()}>{pinned ? 'Unpin bot' : 'Pin bot'}</button>
      </div>}
    </div>
    {feedback}
  </>;
}

function useOpenBotThread(activeThreadId: string | null, openThread: (threadId: string) => void) {
  const rpc = useRpc();
  const [opening, setOpening] = useState<string | null>(null);
  const [openError, setOpenError] = useState('');
  const attempt = useRef(0);
  useEffect(() => {
    setOpening(null);
    setOpenError('');
    return () => { attempt.current++; };
  }, [activeThreadId]);
  async function openBot(botId: string) {
    const current = ++attempt.current;
    setOpening(botId);
    setOpenError('');
    try {
      const { threadId } = await rpc.call('openThread', { bot: botId }) as { threadId: string };
      if (current === attempt.current) openThread(threadId);
    } catch (err) {
      if (current === attempt.current) setOpenError(message(err));
    } finally {
      if (current === attempt.current) setOpening(null);
    }
  }
  return { openBot, opening, openError };
}

export function BasicBots({ viewPins, conversationPreviews, searchQuery, compact = false, activeThreadId, projectIds, openThread, registerThreads, dragHandle, onNavigate }: BasicSidebarSectionProps) {
  const { bots, loaded, error, refresh } = useBotList();
  const [creating, setCreating] = useState(false);
  const [collapseOverride, setCollapsed] = useState<boolean>();
  const collapsed = collapseOverride ?? compact;
  const listId = useId();
  const { openBot, opening, openError } = useOpenBotThread(activeThreadId, openThread);
  const eligible = useMemo(() => bots.filter(bot => !bot.isPrimaryAssistant && projectIds.includes(bot.projectId)), [bots, projectIds]);
  useEffect(() => {
    const ids = eligible.flatMap(bot => bot.mainThreadId ? [bot.mainThreadId] : []);
    if (ids.length) return registerThreads(ids);
  }, [eligible, registerThreads]);
  const query = searchQuery.trim().toLocaleLowerCase();
  const pinRank = botPinRank(viewPins);
  const matches = eligible.filter(bot => bot.name.toLocaleLowerCase().includes(query))
    .sort((a, b) => pinRank(b) - pinRank(a));
  const expanded = Boolean(query) || !collapsed;
  if (!matches.length && !error && (!loaded || query || !projectIds.length)) return null;
  return <section className="bt-basic" aria-label="Bots">
    <style>{CSS + basicListCss}</style>
    <div className="bt-list-head">
      <h2><button {...dragHandle} type="button" className="bt-basic-toggle" aria-expanded={expanded} aria-controls={listId}
        disabled={Boolean(query)} onClick={event => {
          onNavigate?.(event);
          if (!event.defaultPrevented) setCollapsed(!collapsed);
        }}><ChevronDown size={12} aria-hidden="true" />Bots</button></h2>
      <button type="button" className="bt-btn is-ghost is-sm" aria-label="New bot" title="New bot" aria-haspopup="dialog"
        onClick={() => setCreating(true)}><Plus size={14} aria-hidden="true" /><span>New bot</span></button>
    </div>
    {creating && <CreateBotDialog allowedProjectIds={projectIds} projectId={projectIds.length === 1 ? projectIds[0] : undefined}
      onCancel={() => setCreating(false)} onCreated={id => {
        setCreating(false);
        setCollapsed(false);
        void openBot(id);
        void refresh();
      }} />}
    {error && <p role="alert">Couldn’t load bots. <button type="button" onClick={() => void refresh()}>Retry</button></p>}
    {openError && <p role="alert" className="bt-alert">{openError}</p>}
    <div id={listId} className="bt-basic-body" data-sidebar-collection-body hidden={!expanded}>
      <div className="bt-basic-list" data-sidebar-collection-content>
        {expanded && matches.map(bot => <BasicBotRow key={bot.id} bot={bot} conversationPreviews={conversationPreviews} pinned={pinRank(bot) >= 0} viewPins={viewPins} activeThreadId={activeThreadId} opening={opening === bot.id}
          onOpen={() => void openBot(bot.id)} onUpdate={refresh} />)}
      </div>
    </div>
  </section>;
}

const railListCss = `
.bt-rail { padding-bottom: 4px; }
.bt-rail .list-header-actions .icon-btn { width: 22px; height: 22px; padding: 0; border: 0; border-radius: 7px; }
.bt-rail .list-header-actions .icon-btn:is(:hover, .on) { background: var(--sidebar-hover); color: var(--text-primary); }
.bt-rail .bt-rail-organize { inset: auto; overflow-y: auto; overscroll-behavior: contain; }
.bt-rail .project-terminal-more[aria-expanded='true'] { opacity: 1; }
.bt-rail-organize-link a { display: flex; align-items: center; min-height: 29px; padding: 5px 7px;
  border-radius: 6px; color: var(--text-muted); font-size: 12px; text-decoration: none; }
.bt-rail-organize-link a:hover { background: var(--sidebar-hover); color: var(--text-primary); }
.bt-rail .project-terminals { margin: 0 5px 0 11px; padding-left: 6px; border-left: 1px solid color-mix(in srgb, var(--border) 75%, transparent); }
.bt-rail .project-terminals[hidden] { display: none; }
.bt-rail-list { display: grid; gap: 2px; max-height: min(45vh, 440px); overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
.bt-rail-note { padding: 4px 8px; margin: 0; color: var(--text-muted); font-size: 11px; }
`;

const botSorts = [
  ['pinned', 'Pinned first'], ['updated', 'Recently updated'], ['name', 'Alphabetical']
] as const;
type BotRailSort = typeof botSorts[number][0];


function useBotSidebarMenu() {
  const [open, setOpen] = useExclusivePopover();
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useCallback(() => { setOpen(false); trigger.current?.focus(); }, [setOpen]);
  useLayoutEffect(() => {
    const element = menu.current;
    const button = trigger.current;
    if (!open || !element || !button) return;
    const position = () => {
      const { left, width, maxHeight, top, bottom } = placePopoverMenu(button.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight }, 180);
      Object.assign(element.style, { left: left + 'px', width: width + 'px', maxHeight: maxHeight + 'px',
        top: top === undefined ? 'auto' : top + 'px', bottom: bottom === undefined ? 'auto' : bottom + 'px' });
    };
    position();
    (element.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ??
      element.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus();
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !element.contains(event.target) && !button.contains(event.target)) setOpen(false);
    };
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    document.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      document.removeEventListener('pointerdown', outside);
    };
  }, [open, setOpen]);

  return { open, setOpen, close, menuId, trigger, menu };
}

function BotRailOrganize({ pinnedOnly, sort, onShow, onSort, panelLink }: {
  pinnedOnly: boolean; sort: BotRailSort;
  onShow(value: boolean): void; onSort(value: BotRailSort): void; panelLink: ReactNode;
}) {
  const { open, setOpen, close, menuId, trigger, menu } = useBotSidebarMenu();

  return <>
    <button ref={trigger} type="button" className={`icon-btn${pinnedOnly || sort !== 'pinned' ? ' on' : ''}`}
      aria-label="Organize bots" title="Organize bots" aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? menuId : undefined} onClick={() => setOpen(current => !current)}>
      <ListFilter size={14} aria-hidden="true" />
    </button>
    {open && <div id={menuId} ref={menu} className="sidebar-projects-organize-menu bt-rail-organize"
      role="dialog" aria-label="Organize bots" onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); close(); }
      }}>
      <span className="sidebar-projects-menu-label">Show</span>
      {([false, true] as const).map(pinned => <button key={String(pinned)} type="button" aria-pressed={pinnedOnly === pinned}
        onClick={() => { onShow(pinned); close(); }}>
        {pinned ? 'Pinned only' : 'All bots'}{pinnedOnly === pinned && <Check size={14} aria-hidden="true" />}
      </button>)}
      <span className="sidebar-projects-menu-label">Sort by</span>
      {botSorts.map(([value, label]) => <button key={value} type="button" aria-pressed={sort === value}
        onClick={() => { onSort(value); close(); }}>
        {label}{sort === value && <Check size={14} aria-hidden="true" />}
      </button>)}
      {panelLink && <div className="bt-rail-organize-link" onClick={() => setOpen(false)}>{panelLink}</div>}
    </div>}
  </>;
}

function AdvancedBotRow({ bot, viewPins, pinned, current, opening, onOpen, onUpdate }: {
  bot: BotView; viewPins?: PluginSidebarSectionProps['viewPins']; pinned: boolean; current: boolean; opening: boolean; onOpen(): void; onUpdate(): Promise<void>;
}) {
  const navigate = useZccNavigate();
  const { open, setOpen, close, menuId, trigger, menu } = useBotSidebarMenu();
  const { busy, feedback, run } = useAction(bot.id);
  const state = botState(bot);
  const label = `Actions for ${bot.name}`;

  async function togglePinned() {
    close();
    if (viewPins) viewPins.set(profileBotId(bot), !pinned);
    else if (await run('update', { patch: { pinned: !pinned } })) await onUpdate();
  }

  return <div>
    <div className="project-thread-row-wrap" onContextMenu={event => {
      event.preventDefault();
      event.stopPropagation();
      setOpen(true);
    }}>
      <button type="button" className={`project-terminal-row is-thread${current ? ' active' : ''}`}
        aria-description={pinned ? 'Pinned' : undefined} aria-current={current ? 'true' : undefined} title={bot.name} disabled={opening} onClick={onOpen}>
        <BotAvatar bot={bot} size={24} live={current || state === 'working'} />
        <span className="project-terminal-text">
          <span className="project-terminal-name">{bot.name} {pinned && <Pin size={12} aria-hidden="true" />}</span>
          <span className="project-terminal-detail">{state === 'asleep' ? 'Idle' : STATE_LABEL[state]} · Thread</span>
        </span>
      </button>
      <button ref={trigger} type="button" className="project-terminal-more" aria-label={label} title={label}
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(value => !value)}>
        <MoreHorizontal size={13} aria-hidden="true" />
      </button>
      {open && <div id={menuId} ref={menu} className="sidebar-projects-organize-menu bt-rail-organize"
        role="dialog" aria-label={label} onKeyDown={event => {
          if (event.key === 'Escape') { event.stopPropagation(); close(); }
        }}>
        <button type="button" disabled={opening} onClick={() => { close(); onOpen(); }}>Open chat</button>
        <button type="button" onClick={() => { close(); navigate.toPluginPanel('bots', { subPath: bot.id }); }}>Open bot profile</button>
        <button type="button" disabled={busy || !!viewPins && !pinned && !viewPins.canAdd} onClick={() => void togglePinned()}>{pinned ? 'Unpin bot' : 'Pin bot'}</button>
      </div>}
    </div>
    {feedback}
  </div>;
}

export function AdvancedBots({ viewPins, activeThreadId, openThread, panelLink, dragHandle, onNavigate }: PluginSidebarSectionProps) {
  const { bots, loaded, error, refresh } = useBotList();
  const { openBot, opening, openError } = useOpenBotThread(activeThreadId, openThread);
  const [expanded, setExpanded] = useState(true);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [sort, setSort] = useState<BotRailSort>('pinned');
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const branchId = useId();
  const pinRank = botPinRank(viewPins);
  const matches = bots.filter(bot => !pinnedOnly || pinRank(bot) >= 0).sort((a, b) => {
    if ((pinRank(a) >= 0) !== (pinRank(b) >= 0)) return pinRank(b) - pinRank(a);
    if (sort === 'name') return a.name.localeCompare(b.name);
    if (sort === 'updated') return b.updatedAt - a.updatedAt;
    return pinRank(b) - pinRank(a);
  });
  async function reload() {
    setRefreshing(true);
    try { await refresh(); }
    finally { setRefreshing(false); }
  }

  return <section className="bt-rail" aria-label="Bots">
    <style>{CSS + basicListCss + railListCss}</style>
    <header className="sidebar-projects-header">
      <button {...dragHandle} type="button" className="sidebar-projects-heading"
        aria-controls={branchId}
        aria-expanded={expanded} onClick={event => {
          onNavigate?.(event);
          if (!event.defaultPrevented) setExpanded(value => !value);
        }}>
        Bots<ChevronRight className={`sidebar-projects-chevron${expanded ? ' open' : ''}`} size={14} aria-hidden="true" />
      </button>
      <div className="list-header-actions">
        <BotRailOrganize pinnedOnly={pinnedOnly} sort={sort} panelLink={<>{viewPins && <button type="button" onClick={viewPins.edit}>Edit pinned bots</button>}{panelLink}</>}
          onShow={value => { setPinnedOnly(value); setExpanded(true); }}
          onSort={value => { setSort(value); setExpanded(true); }} />
        <button type="button" className="icon-btn" aria-label="Reload bot list" title="Refresh bots"
          disabled={refreshing} onClick={() => void reload()}>
          <RefreshCw size={14} className={refreshing ? 'spin' : undefined} aria-hidden="true" />
        </button>
        <button type="button" className="icon-btn" aria-label="New bot" title="New bot" aria-haspopup="dialog"
          onClick={() => setCreating(true)}>
          <Plus size={14} aria-hidden="true" />
        </button>
      </div>
    </header>
    {creating && <CreateBotDialog onCancel={() => setCreating(false)} onCreated={() => {
      setCreating(false);
      setExpanded(true);
      setPinnedOnly(false);
      void refresh();
    }} />}
    <div id={branchId} className="project-terminals bt-rail-body" data-sidebar-collection-body hidden={!expanded}>
      {error && <p className="bt-rail-note" role="alert">Couldn’t load bots. <button type="button" onClick={() => void refresh()}>Retry</button></p>}
      {openError && <p className="bt-rail-note" role="alert">{openError}</p>}
      {!error && !matches.length && <p className="bt-rail-note">{!loaded ? 'Loading bots…' : pinnedOnly ? 'No pinned bots.' : 'No bots yet.'}</p>}
      <div className="bt-rail-list" data-sidebar-collection-content>
        {expanded && matches.map(bot => <AdvancedBotRow key={bot.id} bot={bot} pinned={pinRank(bot) >= 0} viewPins={viewPins}
          current={!!activeThreadId && activeThreadId === bot.mainThreadId} opening={opening === bot.id}
          onOpen={() => void openBot(bot.id)} onUpdate={refresh} />)}
      </div>
    </div>
  </section>;
}

export function BotsPanel({ subPath = '' }: { subPath?: string } = {}) {
  return <BotsPanelView key={subPath} initialBotId={subPath || null} />;
}

function BotsPanelView({ initialBotId }: { initialBotId: string | null }) {
  const { bots, loaded, error, refresh } = useBotList();
  const [selected, setSelected] = useState(initialBotId);
  const [creating, setCreating] = useState(false);
  const bot = bots.find((row) => row.id === selected) ?? bots[0] ?? null;
  const showCreate = creating || (loaded && bots.length === 0);

  return (
    <div className="bt-root">
      <style>{CSS}</style>
      <div className="bt-layout">
        <nav className="bt-list" aria-label="Bots">
          <div className="bt-list-head">
            <h1>Bots</h1>
            <button type="button" className="bt-btn is-ghost is-sm" onClick={() => setCreating(true)}>＋ New bot</button>
          </div>
          {error && <p role="alert" className="bt-alert">{error}</p>}
          {bots.map((row) => {
            const active = row.id === bot?.id && !showCreate;
            const routines = row.routines.filter((r) => r.enabled).length;
            return (
              <button key={row.id} type="button" className="bt-item" aria-current={active ? 'true' : undefined}
                onClick={() => { setSelected(row.id); setCreating(false); }}>
                <BotListIdentity bot={row} live={active}>
                  {routines ? ` · ${routines} routine${routines === 1 ? '' : 's'}` : ''}
                  {row.activeJobs ? ` · ${row.activeJobs} job${row.activeJobs === 1 ? '' : 's'}` : ''}
                </BotListIdentity>
              </button>
            );
          })}
        </nav>
        <main className="bt-main">
          {showCreate ? (
            <CreateBot
              canCancel={bots.length > 0}
              onCancel={() => setCreating(false)}
              onCreated={(id) => { setCreating(false); setSelected(id); void refresh(); }}
            />
          ) : bot ? (
            <BotPage key={profileBotId(bot)} bot={bot} onDeleted={() => { setSelected(null); void refresh(); }} />
          ) : (
            <p role="status" className="bt-empty">{loaded ? '' : 'Loading bots…'}</p>
          )}
        </main>
      </div>
    </div>
  );
}

interface CreateBotProps { projectId?: string; allowedProjectIds?: readonly string[]; onCancel(): void; onCreated(id: string): void }

function CreateBotDialog(props: CreateBotProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    dialog.showModal();
    nameField.current?.focus();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return <dialog ref={ref} className="bt-basic-dialog" aria-label="New bot"
    onCancel={event => { event.preventDefault(); props.onCancel(); }}>
    <div className="bt-root"><CreateBot {...props} nameField={nameField} canCancel /></div>
  </dialog>;
}

function PersonalityEditor({ value, onChange, disabled }: {
  value: string; onChange(value: string): void; disabled: boolean;
}) {
  return <Markdown content={value} editor={{ label: 'Personality and role', onChange, disabled,
    placeholder: 'Describe this bot’s role and how it should work.' }} />;
}

function CreateBot(props: CreateBotProps & { canCancel: boolean; nameField?: RefObject<HTMLInputElement | null> }) {
  const rpc = useRpc();
  const catalog = useCatalog('');
  const [projectId, setProjectId] = useState(props.projectId);
  const [hostId, setHostId] = useState('');
  const projects = (catalog.data?.projects ?? []).filter(project => !props.allowedProjectIds || props.allowedProjectIds.includes(project.id));
  const selectedProjectId = projectId ?? (projects.find(project => project.quickAgent) ?? projects[0])?.id ?? '';
  const outsideScope = props.allowedProjectIds !== undefined && !props.allowedProjectIds.includes(selectedProjectId);
  const machines = useMachines(selectedProjectId, true);
  const [templateKey, setTemplateKey] = useState('');
  const [name, setName] = useState('');
  const [color, setColor] = useState<string>(BOT_COLORS[0]);
  const [personality, setPersonality] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const edit = (setter: (value: string) => void) => (e: { target: { value: string } }) => { setter(e.target.value); setError(''); };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || outsideScope) return;
    setBusy(true);
    try {
      const targetId = props.allowedProjectIds ? selectedProjectId : projectId;
      const bot = (await rpc.call('create', {
        name, color, personality, ...(templateKey && { templateKey }),
        ...(targetId && { projectId: targetId }), ...(hostId && { hostId })
      })) as { id: string };
      props.onCreated(bot.id);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  const preview = { id: 'preview', name: name || 'New bot', color, routines: [], activeJobs: 0, mainThreadStatus: null } as unknown as BotView;
  return (
    <form className="bt-create" onSubmit={(event) => void submit(event)} aria-label="Create a bot">
      <div className="bt-hero">
        <BotAvatar bot={preview} size={64} live />
        <div className="bt-hero-text">
          <h2>Create a bot</h2>
          <p>Give your bot a role and choose where it works.</p>
        </div>
      </div>
      <div className="bt-chips"><span className="bt-chip is-warn" title="Home and its background work use full access. Topic chats follow provider permissions.">Full access in Home</span></div>
      <div className="bt-field settings-field">Start from template
        <PopoverPicklist ariaLabel="Start from template" className="bt-picker" value={templateKey}
          searchPlaceholder="Search templates" options={[
            { value: '', label: 'Custom bot' },
            ...Object.entries(PROFILE_TEMPLATES).map(([value, template]) => ({ value, label: template.name }))
          ]} onChange={key => {
            const template = profileTemplate(key);
            const previousTemplate = profileTemplate(templateKey);
            if (!name.trim() || name === previousTemplate?.name) setName(template?.name ?? '');
            setTemplateKey(key);
            setPersonality(template?.personality ?? '');
            setColor(template?.color ?? BOT_COLORS[0]);
            setError('');
          }} />
      </div>
      <label className="bt-field settings-field">Name<input ref={props.nameField} value={name} onChange={edit(setName)} placeholder="Release Scout" /></label>
      <div className="bt-field settings-field">Color<div style={{ marginTop: 6 }}><ColorPicker value={color} onChange={setColor} large /></div></div>
      <div className="bt-field bt-personality-field">
        <span>Personality and role</span>
        <PersonalityEditor value={personality} disabled={busy} onChange={value => { setPersonality(value); setError(''); }} />
      </div>
      <TargetFields creating onRefresh={catalog.refresh} projects={projects} projectId={selectedProjectId} hostId={hostId} machines={machines}
        onChange={(project, host) => { setProjectId(project); setHostId(host); setError(''); }} />
      {catalog.error && <p className="bt-note">Couldn’t load Projects. {catalog.error}</p>}
      {error && <p role="alert" className="bt-alert">{error}</p>}
      <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
        <button type="submit" className="bt-btn is-primary" disabled={busy || outsideScope || !name.trim()}>{busy ? 'Creating…' : 'Create bot'}</button>
        {props.canCancel && <button type="button" className="bt-btn" onClick={props.onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

function ColorPicker({ value, disabled, large, savedColor, onChange }: {
  value: string; disabled?: boolean; large?: boolean; savedColor?: string; onChange(color: string): void;
}) {
  const colors: readonly string[] = savedColor && !BOT_COLORS.some(color => color === savedColor)
    ? [...BOT_COLORS, savedColor] : BOT_COLORS;
  const current = colors.indexOf(value);
  return (
    <div role="radiogroup" aria-label="Color" className={large ? 'bt-colors is-lg' : 'bt-colors'}>
      {colors.map((color, index) => {
        const checked = color === value;
        return (
          <button key={color} type="button" role="radio" aria-checked={checked} aria-label={COLOR_NAMES[index] ?? `Saved color ${color}`} disabled={disabled}
            tabIndex={checked || (current < 0 && index === 0) ? 0 : -1}
            onClick={() => onChange(color)}
            onKeyDown={(event) => arrowNav(event, colors.length, index, (next) => onChange(colors[next]!))}
            style={{ background: color }} />
        );
      })}
    </div>
  );
}

/**
 * Show the bot's main thread in the host side panel; on hosts without one
 * (older hosts, nested tools) open the thread page instead.
 */
function useOpenChat() {
  const navigate = useZccNavigate();
  return useCallback((bot: Pick<BotView, 'name'>, threadId: string) => {
    if (navigate.openPanelAgent?.({ threadId, title: bot.name })) return;
    navigate.toThread(threadId);
  }, [navigate]);
}

const TABS = [['details', 'Overview'], ['monitor', 'Monitor'], ['library', 'Library'], ['vault', 'Vault'], ['settings', 'Settings']] as const;
const TEAM_TABS = [['details', 'Activity'], ['files', 'Files'], ['library', 'Memory'], ['monitor', 'Monitor'], ['vault', 'Vault'], ['settings', 'Settings']] as const;
type Tab = (typeof TEAM_TABS)[number][0];
const WAKE_MESSAGE = 'Check in: anything new since your last run? Reply in a few lines.';

type ThreadBotResult<T> = { bot: T | null | undefined; error: string; refresh(): Promise<void> };

function useThreadBot(threadId: string, profile: true, active: boolean): ThreadBotResult<BotView>;
function useThreadBot(threadId: string, profile: false): ThreadBotResult<BotIdentity>;
function useThreadBot(threadId: string, profile: boolean, active = true): ThreadBotResult<BotIdentity | BotView> {
  const rpc = useRpc();
  const [loaded, setLoaded] = useState<{ threadId: string; bot: BotIdentity | BotView | null }>();
  const bot = loaded?.threadId === threadId ? loaded.bot : undefined;
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    if (!active) return;
    const request = ++sequence.current;
    try {
      const result = await rpc.call('threadBot', { threadId, profile }) as BotIdentity | BotView | null;
      if (request !== sequence.current) return;
      setLoaded({ threadId, bot: result });
      setError('');
    } catch (err) {
      if (request === sequence.current) setError(message(err));
    }
  }, [active, rpc, threadId, profile]);
  useEffect(() => {
    void refresh();
    return () => { sequence.current++; };
  }, [refresh]);
  useRealtime(CHANNEL, payload => {
    const id = (payload as { botId?: string } | null)?.botId;
    if (!id || !bot || id === bot.id) void refresh();
  });
  return { bot, error, refresh };
}

function GmailRecovery({ connection, home = false }: { connection: GmailConnection; home?: boolean }) {
  const links = useZccDeepLinks();
  const [failed, setFailed] = useState(false);
  const base = links.base();
  if (connection.state === 'unavailable') return home ? null : <span className="bt-gmail-note">
    Gmail checks need a compatible Google Workspace connector. Check your installed plugins or pause this routine.
  </span>;
  if (!base && home) return null;
  const open = async () => {
    try {
      const result = await links.open(`${base}plugin/${GMAIL_CONNECTOR}/${GMAIL_ROUTE}`);
      setFailed(!result.ok);
    } catch { setFailed(true); }
  };
  const button = base && <button type="button" className="bt-gmail" onPointerDown={event => event.stopPropagation()}
    onClick={() => void open()}>Reconnect Gmail <ArrowUpRight size={13} aria-hidden="true" /></button>;
  const fallback = <span role="status">Open Google Workspace in your connector plugin.</span>;
  if (home) return <>{button}{failed && fallback}</>;
  return <span className="bt-gmail-note">{button}{(!base || failed) && fallback}
    <span>After connecting, choose Run now to resume Gmail checks.</span></span>;
}

const profileCss = connectionCss + `
.bt-thread-title{display:inline-flex;align-items:center;vertical-align:middle;gap:7px;max-width:100%;min-width:0;
  padding:3px 9px 3px 5px;border:1px solid var(--border);border-radius:999px;background:var(--bg-panel);
  color:var(--text-primary);font:inherit;cursor:pointer;-webkit-app-region:no-drag}
.bt-thread-title:hover{background:var(--bg-hover);border-color:var(--text-dim)}
.bt-thread-title:focus-visible{outline:2px solid var(--accent-blue);outline-offset:-2px}
.bt-thread-title>span:not(.bt-av){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-thread-title>svg{flex:none;color:var(--text-muted)}
.bt-profile .bt-page{padding-bottom:36px}
.basic-ui .bt-profile .bt-hero{justify-content:center;text-align:center;flex-direction:column;gap:8px}
.basic-ui .bt-profile .bt-title,.basic-ui .bt-profile .bt-meta{justify-content:center}
.basic-ui .bt-profile .bt-tabs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:1px 6px}
.basic-ui .bt-profile .bt-tabs button{font-size:12px}
.basic-ui .bt-profile .bt-tabs button[aria-selected=true]{color:var(--accent-blue)}
.basic-ui .bt-profile .bt-tabs button:nth-child(n+4){font-size:11px;padding:5px 0}
.basic-ui .bt-profile .bt-hero-text{max-width:100%}
.bt-profile .bt-hero-text{min-width:0}
.bt-profile .bt-personality{overflow-wrap:anywhere}
.bt-profile .bt-personality :is(ul,ol,blockquote,pre){text-align:start}
`;

export function BotThreadIcon({ threadId, size, fallback }: PluginOwnedThreadIconProps) {
  const { bot, error } = useThreadBot(threadId, false);
  if (bot === undefined && !error) return null;
  return bot ? <BotAvatar bot={bot} size={size} /> : <>{fallback}</>;
}

export function BotThreadTitle({ threadId, title, openPanel }: PluginOwnedThreadTitleProps) {
  const { bot, error } = useThreadBot(threadId, false);
  if (bot === undefined && !error) return null;
  if (!bot) return <>{title}</>;
  return <><style>{profileCss}</style><span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, maxWidth: '100%' }}>
    <button type="button" className="bt-thread-title" aria-label={`Open ${bot.name} profile`}
      title={`Open ${bot.name} profile`} onPointerDown={event => event.stopPropagation()} onClick={openPanel}>
      <BotAvatar bot={bot} size={22} /><span>{bot.name}{bot.topicTitle && ` · ${bot.topicTitle}`}</span><ChevronDown size={13} aria-hidden="true" />
    </button>
    {bot.gmailConnection && <GmailRecovery connection={bot.gmailConnection} home />}
  </span></>;
}

export function BotThreadProfile({ threadId, active, params, basic }: PluginThreadPanelProps) {
  const draft = params && typeof params === 'object' && !Array.isArray(params) && params.kind === 'memory'
    && typeof params.details === 'string' && typeof params.sourceSeq === 'number' && params.details.trim()
    ? { details: params.details.slice(0, 16000), sourceThreadId: threadId, sourceSeq: params.sourceSeq } : undefined;
  return <ThreadProfile key={threadId + (draft ? '/memory/' + draft.sourceSeq : '')} threadId={threadId} active={active} memoryDraft={draft} basic={basic} />;
}

function ThreadProfile({ threadId, active = true, memoryDraft, basic }: { basic?: boolean; threadId: string; active?: boolean; memoryDraft?: MemoryDraft }) {
  const { bot, error, refresh } = useThreadBot(threadId, true, active);
  return <div className="bt-root bt-profile"><style>{CSS + profileCss}</style><div className="bt-main">
    {error && <p role="alert" className="bt-empty-line">Couldn’t load the bot profile. <button type="button" className="bt-btn" onClick={() => void refresh()}>Retry</button></p>}
    {bot ? <BotPage key={profileBotId(bot)} bot={bot} basic={basic} profile topicThreadId={bot.topics?.some(t => t.threadId === threadId) ? threadId : undefined} active={active} memoryDraft={memoryDraft} onDeleted={() => void refresh()} />
      : !error && <p role="status" className="bt-empty-line">{bot === undefined ? 'Loading profile…' : 'This conversation no longer belongs to a bot.'}</p>}
  </div></div>;
}

function BotPage({ bot, onDeleted, profile = false, basic = false, active = true, topicThreadId, memoryDraft: initialMemoryDraft }: {
  bot: BotView & { autonomy?: AutonomyLink }; onDeleted(): void; profile?: boolean; basic?: boolean; active?: boolean; topicThreadId?: string; memoryDraft?: MemoryDraft;
}) {
  const tabsId = useId();
  const tabs = basic ? TEAM_TABS : TABS;
  const [selectedTab, setTab] = useState<Tab>(initialMemoryDraft ? 'library' : 'details');
  const tab = !basic && selectedTab === 'files' ? 'library' : selectedTab;
  const [memoryDraft, setMemoryDraft] = useState(initialMemoryDraft);
  const openChat = useOpenChat();
  const rpc = useRpc();
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState('');
  const wake = useAction(bot.id);
  const catalog = useCatalog('');
  const machines = useMachines(bot.projectId, active);
  const project = catalog.data?.projects.find(row => row.id === bot.projectId);
  const target = targetSummary(project, bot.hostId, machines);
  const registered = (machines ?? project?.executionMachines)?.find(row => bot.hostId ? row.id === bot.hostId : row.isDefault);
  const remote = project?.local === false || registered?.isDefault === false;
  const route = JSON.stringify([bot.projectId, bot.hostId, bot.providerId, bot.model,
    bot.autonomy?.ownerId, bot.autonomy?.generation, bot.autonomy?.revision, bot.autonomy?.phase]);
  const autonomy = useAutonomy(bot.id, bot.autonomy, remote && !bot.isPrimaryAssistant,
    active && !bot.isPrimaryAssistant && (tab === 'settings' || tab === 'monitor'), route);
  const continuity = useContinuity(bot.id, !!bot.isPrimaryAssistant && active && (tab === 'monitor' || tab === 'settings' || tab === 'details'),
    !!bot.continuity, JSON.stringify([route, bot.instanceId, bot.continuity?.assistantId, bot.continuity?.deviceId]));
  const shared = bot.isPrimaryAssistant && continuity.managed;
  const jobs = useJobs(bot.id, active);
  const state = botState(bot);
  const hasThread = Boolean(bot.mainThreadId) && (state === 'working' || state === 'asleep');
  const projectName = project?.name ?? (catalog.data || catalog.error ? bot.projectId : '…');

  async function chat() {
    if (hasThread) {
      openChat(bot, bot.mainThreadId!);
      return;
    }
    setOpening(true);
    setOpenError('');
    try {
      const { threadId } = await rpc.call('openThread', { bot: bot.id }) as { threadId: string };
      openChat(bot, threadId);
    } catch (error) {
      setOpenError(message(error));
    } finally {
      setOpening(false);
    }
  }

  return (
    <div className="bt-page">
      {!profile && <div className="bt-topline">Bots <span aria-hidden="true">/</span> {bot.name}</div>}
      <header className="bt-hero">
        <BotAvatar bot={bot} size={44} live={active} />
        <div className="bt-hero-text">
          <div className="bt-title"><h2>{bot.name}</h2>
            {shared ? <span className="bt-chip">Shared assistant</span> :
              <span className="bt-chip"><span className="bt-dot" data-state={state} />{STATE_LABEL[state]}
              {bot.activeJobs ? ` · ${bot.activeJobs} background job${bot.activeJobs === 1 ? '' : 's'}` : ''}</span>}
          </div>
          {shared ? <span className="bt-meta">One history across machines · Text only</span> :
          <span className="bt-meta">{projectName}{target && ` · ${target.name}${target.status ? ' · ' + target.status : ''}`} · <span className="bt-chip is-warn" title="Home and its background work use full access. Topic chats follow provider permissions.">{topicThreadId ? 'Topic permissions' : 'Full access in Home'}</span></span>}
          {!shared && target?.warning && tab !== 'settings' && <span className="bt-sub">{target.warning}</span>}
          {autonomy.phase && tab !== 'settings' && tab !== 'monitor' && <span className="bt-sub">
            {autonomy.phase === 'active' ? 'Autonomous scheduling' : 'Scheduling change pending'} · See Monitor for service status
          </span>}
        </div>
        {!profile && (!shared || hasThread) && <div className="bt-actions">
          <button type="button" className="bt-btn is-primary" disabled={opening || state === 'unknown'}
            onClick={() => void chat()}>{opening ? 'Opening…' : shared ? 'Open Home' : 'Chat'}</button>
          {!shared && state === 'asleep' && (
            <button type="button" className="bt-btn" disabled={wake.busy}
              onClick={() => void wake.run('send', { message: WAKE_MESSAGE }, `${bot.name} is waking up`)}>Wake</button>
          )}
        </div>}
      </header>
      {wake.feedback}
      {autonomy.undelivered > 0 && <p className="bt-alert" role="alert">{autonomy.undelivered === 1
        ? '1 result could not be delivered to its original chat. Review it in Monitor.'
        : `${autonomy.undelivered} results could not be delivered to their original chat. Review them in Monitor.`}</p>}
      {openError && <p role="alert" className="bt-alert">{openError}</p>}
      <div role="tablist" aria-label={`${bot.name} sections`} className="bt-tabs">
        {tabs.map(([id, label], index) => (
          <button key={id} id={`${tabsId}-tab-${id}`} type="button" role="tab" aria-selected={tab === id} aria-controls={`${tabsId}-panel-${id}`}
            tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}
            onKeyDown={(event) => arrowNav(event, tabs.length, index, (next) => setTab(tabs[next]![0]))}>
            {label}
          </button>
        ))}
      </div>
      {/* Every panel stays mounted so unsaved edits and scroll survive a tab switch. */}
      <div role="tabpanel" id={`${tabsId}-panel-details`} aria-labelledby={`${tabsId}-tab-details`} hidden={tab !== 'details'}>
        {shared ? <>
          {active && tab === 'details' && <MachinesPanel state={continuity} overview openMonitor={() => setTab('monitor')} />}
          <ContinuityWork state={continuity} topicId={topicThreadId} overview visible={active && tab === 'details'} />
          <Section label="Routines">
            <p className="bt-empty-line">Schedules are managed across machines. Check Monitor for results and blocked work.</p>
            {bot.routines.map(routine => <div className="bt-row" key={routine.id}>
              <span className="bt-grow">{routine.name}</span>
              <span className="bt-sub">{routine.enabled ? 'Configured' : 'Off'}</span>
            </div>)}
          </Section>
        </> : <>
          {!profile && !hasThread && <StartConversation bot={bot} state={state} onStarted={(threadId) => openChat(bot, threadId)} />}
          <Details basic={basic} bot={bot} jobs={jobs} topicThreadId={topicThreadId} openLibrary={() => setTab(basic ? 'files' : 'library')} visible={active && tab === 'details'} />
        </>}
        {profile && bot.personality && <Section label="Personality and role"><Markdown className="bt-inset bt-personality" content={bot.personality} /></Section>}
      </div>
      <div role="tabpanel" id={`${tabsId}-panel-monitor`} aria-labelledby={`${tabsId}-tab-monitor`} hidden={tab !== 'monitor'}>
        {bot.isPrimaryAssistant && active && tab === 'monitor' && <MachinesPanel state={continuity} />}
        {shared && <ContinuityWork state={continuity} topicId={topicThreadId} visible={active && tab === 'monitor'} />}
        <BotMonitor key={route} bot={bot.id} state={autonomy} visible={active && tab === 'monitor'} machine={registered?.name} />
      </div>
      {basic && <div role="tabpanel" id={`${tabsId}-panel-files`} aria-labelledby={`${tabsId}-tab-files`} hidden={tab !== 'files'}>
        {active && tab === 'files' && <BotFiles key={bot.id} botId={bot.id} />}
      </div>}
      <div role="tabpanel" id={`${tabsId}-panel-library`} aria-labelledby={`${tabsId}-tab-library`} hidden={tab !== 'library'}>
        <Library basic={basic} bot={bot} jobsState={jobs} visible={active && tab === 'library'} memoryDraft={memoryDraft}
          onDismissDraft={() => setMemoryDraft(undefined)} />
      </div>
      <div role="tabpanel" id={`${tabsId}-panel-vault`} aria-labelledby={`${tabsId}-tab-vault`} hidden={tab !== 'vault'}>
        {active && tab === 'vault' && <VaultPanel bot={bot} />}
      </div>
      <div role="tabpanel" id={`${tabsId}-panel-settings`} aria-labelledby={`${tabsId}-tab-settings`} className="bt-settings-panel" hidden={tab !== 'settings'}>
        <Settings bot={bot} onDeleted={onDeleted} visible={active && tab === 'settings'} currentMachines={machines}
          autonomy={autonomy} machine={registered?.name} continuity={bot.isPrimaryAssistant ? continuity : undefined} />
      </div>
    </div>
  );
}

function StartConversation({ bot, state, onStarted }: { bot: BotView; state: BotState; onStarted(threadId: string): void }) {
  const rpc = useRpc();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (state === 'unknown') {
    return <Section label="Conversation"><p role="status" className="bt-empty-line">Can&apos;t reach {bot.name}&apos;s thread right now. It will reappear when the host responds.</p></Section>;
  }
  const start = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const result = (await rpc.call('send', { bot: bot.id, message: text })) as { threadId?: string } | null;
      setText('');
      if (result?.threadId) onStarted(result.threadId);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section label="Conversation">
      <form className="bt-form settings-field" aria-label={`Start ${bot.name}`} onSubmit={(event) => void start(event)}>
        <p className="bt-empty-line">{state === 'missing'
          ? `${bot.name}'s main thread was deleted. Your next message starts a fresh main thread; routines and memory are kept.`
          : `${bot.name} has no thread yet. The first message wakes it up and opens the chat beside this page.`}</p>
        <label className="bt-form-row">Message
          <textarea aria-label={`Message ${bot.name}`} value={text} rows={3}
            onChange={(e) => { setText(e.target.value); setError(''); }} placeholder="Introduce yourself and tell me what you can do." />
        </label>
        {error && <p role="alert" className="bt-empty-line bt-alert">{error}</p>}
        <div className="bt-form-footer"><button type="submit" className="bt-btn is-primary" disabled={busy || !text.trim()}>{busy ? 'Starting…' : 'Start conversation'}</button></div>
      </form>
    </Section>
  );
}

function Details({ bot, jobs, openLibrary, visible, topicThreadId, basic }: {
  basic?: boolean;
  bot: BotView; jobs: ReturnType<typeof useJobs>; openLibrary(): void; visible: boolean; topicThreadId?: string;
}) {
  const [adding, setAdding] = useState(false);
  const webhooks = useWebhooks(bot.id, visible && !topicThreadId);
  const [nextRuns, setNextRuns] = useState<Record<string, number | null>>({});
  const rpc = useRpc();
  const scheduleKey = JSON.stringify(bot.routines.map(r => [r.id, r.enabled, r.cron, r.timezone, r.runAt, r.waitingForMachineAt]));
  useEffect(() => {
    if (!visible || !bot.routines.length) return;
    let seq = 0;
    const refresh = async () => {
      const request = ++seq;
      try {
        const forecast = await rpc.call('nextRuns', { bot: bot.id });
        if (request === seq) setNextRuns(forecast as Record<string, number | null>);
      } catch { if (request === seq) setNextRuns({}); }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 60_000);
    return () => { seq++; clearInterval(timer); };
  }, [rpc, bot.id, scheduleKey, visible]);
  const openChat = useOpenChat();
  const activity = [
    ...(basic ? (bot.topics ?? []).filter(topic => topic.threadId && topic.root).map(topic => ({
      key: 'topic-' + topic.threadId, name: topic.title, at: topic.createdAt,
      detail: 'Conversation started', threadId: topic.threadId, title: topic.title
    })) : []),
    ...bot.routines.filter(r => r.lastRunAt).map(r => ({ key: 'routine-' + r.id, name: r.name, at: r.lastRunAt!, detail: routineActivity(r.runs?.[0]?.status), threadId: r.topicThreadId ?? bot.mainThreadId, title: bot.name })),
    ...(jobs.jobs ?? []).map(j => ({ key: 'job-' + j.threadId, name: j.title, at: j.startedAt, detail: j.archived ? 'Archived job' : 'Job · ' + j.status, threadId: j.threadId, title: j.title }))
  ].sort((a, b) => b.at - a.at).slice(0, 5);
  return <>
    <Section label="Routines" action={!adding && <button className="bt-btn is-sm" onClick={() => setAdding(true)}><Plus size={14} aria-hidden="true" />Add routine</button>}>
      {bot.routines.map(routine => <RoutineRow key={routine.id} bot={bot} routine={routine} nextRun={nextRuns[routine.id]} />)}
      {webhooks.rows.map(webhook => <WebhookRow key={webhook.id} bot={bot.id} webhook={webhook} onChange={webhooks.refresh} />)}
      {webhooks.error && <p className="bt-alert" role="alert">{webhooks.error}</p>}
      {!adding && !bot.routines.length && !webhooks.rows.length && <p className="bt-empty-line">No routines scheduled.</p>}
      {adding && <RoutineForm bot={bot} topicThreadId={topicThreadId} onDone={() => setAdding(false)} onWebhookSaved={webhooks.refresh} />}
    </Section>
    <Section label="Recent activity" action={<button className="bt-btn is-ghost is-sm" onClick={openLibrary}>{basic ? 'View files →' : 'Open library →'}</button>}>
      {jobs.error && <p className="bt-empty-line">Couldn’t load job activity. {jobs.error}</p>}
      {!activity.length && !jobs.error && <p className="bt-empty-line">{jobs.jobs ? 'No recent activity.' : 'Loading activity…'}</p>}
      {visible && activity.map(row => <button className="bt-row" key={row.key} disabled={!row.threadId}
        onClick={() => row.threadId && openChat({ name: row.title }, row.threadId)}>
        <span className="bt-grow"><span className="bt-row-title">{row.name}</span><span className="bt-sub">{row.detail}</span></span>
        <time className="bt-sub" dateTime={new Date(row.at).toISOString()}>{new Date(row.at).toLocaleString()}</time>
      </button>)}
    </Section>
  </>;
}

const RUN_STATUS_LABELS = {
  unconfirmed: 'Launch unconfirmed · check the conversation before retrying',
  posted: 'Posted to conversation',
  quiet: 'Nothing new · not posted',
  running: 'Running',
  sent: 'AI prompt delivered',
  failed: 'Failed'
} as const;

function routineActivity(status: keyof typeof RUN_STATUS_LABELS | undefined): string {
  if (status === 'failed') return 'Routine failed';
  if (status === 'posted' || status === 'quiet' || status === 'running' || status === 'unconfirmed') return RUN_STATUS_LABELS[status];
  return 'Routine ran';
}

function RoutineRow({ bot, routine, nextRun }: { bot: BotView; routine: BotRoutine; nextRun?: number | null }) {
  const action = useAction(bot.id);
  const [enabled, setEnabled] = useState(routine.enabled);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => setEnabled(routine.enabled), [routine.enabled]);
  const labelId = `routine-${bot.id}-${routine.id}`;
  const toggle = async (next: boolean) => {
    setEnabled(next);
    if (!(await action.run('updateRoutine', { routineId: routine.id, patch: { enabled: next } }))) setEnabled(!next);
  };
  if (editing) return <RoutineForm bot={bot} routine={routine} onDone={() => { setEditing(false); setConfirming(false); }} />;
  return (
    <div role="group" aria-labelledby={labelId} className="bt-row is-routine">
      <span className="bt-grow">
        <span className="bt-row-title" id={labelId}>{routine.name}</span>
        <span className="bt-sub">{ROUTINE_KINDS[routine.kind ?? 'agent']} · {routine.kind === 'program' ? (routine.prompt ? 'AI on wake' : 'No AI') : routine.kind && routine.kind !== 'agent' ? 'No AI' : 'Uses AI each run'}</span>
        <span className="bt-sub">
          {routine.runAt !== undefined ? 'Once · ' + new Date(routine.runAt).toLocaleString() : describeCron(routine.cron)}{routine.timezone && ' · ' + routine.timezone} · {routine.lastRunAt ? `last ${new Date(routine.lastRunAt).toLocaleString()}` : 'never run'}
        </span>
        {enabled && bot.gmailConnection?.routineId === routine.id && <GmailRecovery connection={bot.gmailConnection} />}
        {!!routine.runs?.length && <details className="bt-sub"><summary>Recent runs</summary>
          {routine.runs.map((run, index) => <div key={index}><time>{new Date(run.at).toLocaleString()}</time> · {
            run.status === 'failed' ? `Failed · ${run.error}` : RUN_STATUS_LABELS[run.status]
          }</div>)}
        </details>}
        {action.feedback}
      </span>
      {enabled && (routine.waitingForMachineAt !== undefined
        ? <span className="bt-when">Waiting for machine to reconnect</span>
        : nextRun && <span className="bt-when">Next run<span className="bt-sub">{new Date(nextRun).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span></span>)}
      <div className="bt-routine-actions">
        <span className="bt-rowacts">
          {confirming ? (
            <>
              <button type="button" className="bt-btn is-sm" disabled={action.busy} onClick={() => setEditing(true)}>Edit routine</button>
              <button type="button" className="bt-btn is-sm is-danger" disabled={action.busy}
                onClick={() => void action.run('removeRoutine', { routineId: routine.id })}>Delete {routine.name}</button>
              <button type="button" className="bt-btn is-ghost is-sm" onClick={() => setConfirming(false)}>Keep</button>
            </>
          ) : (
            <>
              <button type="button" className="bt-btn is-sm" disabled={action.busy}
                onClick={() => void action.run('runRoutine', { routineId: routine.id }, `Ran ${routine.name}`)}>Run now</button>
              <button type="button" className="bt-btn is-ghost is-sm" aria-label={`More actions for ${routine.name}`} aria-expanded={false} onClick={() => setConfirming(true)}>•••</button>
            </>
          )}
        </span>
        <Switch on={enabled} label={`Enable ${routine.name}`} disabled={action.busy} onChange={(next) => void toggle(next)} />
      </div>
    </div>
  );
}

type Frequency = 'once' | 'ten' | 'weekdays' | 'daily' | 'weekly' | 'hourly' | 'custom';
const FREQUENCIES: Array<[Frequency, string]> = [['once', 'Once'], ['ten', 'Every 10 minutes'], ['weekdays', 'Weekdays'], ['daily', 'Every day'], ['weekly', 'Weekly'], ['hourly', 'Hourly'], ['custom', 'Custom cron']];

export function cronFor(freq: Frequency, time: string, day: string, custom: string, minuteOfHour = '0'): string {
  const [hour, minute] = /^\d{1,2}:\d{2}$/.test(time) ? time.split(':').map(Number) as [number, number] : [9, 0];
  if (freq === 'ten') return '*/10 * * * *';
  if (freq === 'weekdays') return `${minute} ${hour} * * 1-5`;
  if (freq === 'daily') return `${minute} ${hour} * * *`;
  if (freq === 'weekly') return `${minute} ${hour} * * ${day}`;
  if (freq === 'hourly') {
    const at = Number(minuteOfHour);
    return `${Number.isInteger(at) && at >= 0 && at <= 59 ? at : 0} * * * *`;
  }
  return custom.trim();
}

function RoutineForm({ bot, routine, onDone, topicThreadId, onWebhookSaved }: { bot: BotView; routine?: BotRoutine; onDone(): void; topicThreadId?: string; onWebhookSaved?(): void }) {
  const action = useAction(bot.id);
  const [webhook, setWebhook] = useState(false);
  const [name, setName] = useState(routine?.name ?? '');
  const [kind, setKind] = useState<RoutineKind>(routine?.kind ?? 'agent');
  const [asset, setAsset] = useState(routine?.asset ?? 'BTC');
  const [currencies, setCurrencies] = useState(routine?.currencies?.join(', ') ?? 'USD, CHF');
  const [prompt, setPrompt] = useState(routine?.prompt ?? '');
  const [code, setCode] = useState(routine?.code ?? '');
  const [wakePrompt, setWakePrompt] = useState(routine?.kind === 'program' ? routine.prompt : '');
  const [freq, setFreq] = useState<Frequency>(routine?.runAt !== undefined ? 'once' : routine ? 'custom' : 'weekdays');
  const [timezone, setTimezone] = useState(routine?.timezone ?? '');
  const [savedLocalTime] = useState(() => {
    if (!routine?.runAt) return '';
    const date = new Date(routine.runAt);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  });
  const [once, setOnce] = useState(savedLocalTime);
  const [time, setTime] = useState('08:00');
  const [minute, setMinute] = useState('0');
  const [day, setDay] = useState('1');
  const [custom, setCustom] = useState(routine?.cron ?? '0 9 * * 1-5');
  const cron = cronFor(freq, time, day, custom, minute);
  const edit = (setter: (value: string) => void) => (e: { target: { value: string } }) => { setter(e.target.value); action.clearFeedback(); };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const schedule = freq === 'once' ? { runAt: new Date(routine?.runAt !== undefined && once === savedLocalTime ? routine.runAt : once).toISOString(), ...(routine?.timezone && { timezone: '' }) }
      : { cron, ...(timezone || routine?.timezone ? { timezone: timezone.trim() } : {}) };
    const fields = kind === 'price' ? { kind, name, ...schedule, asset, currencies: currencies.split(',').map(s => s.trim()) }
      : kind === 'program' ? { kind, name, ...schedule, code, prompt: wakePrompt.trim() }
      : { name, ...schedule, prompt, ...(routine || kind !== 'agent' ? { kind } : {}) };
    const saved = routine ? await action.run('updateRoutine', { routineId: routine.id, patch: fields })
      : await action.run('addRoutine', { routine: fields, ...(topicThreadId && { topicThreadId }) });
    if (saved) onDone();
  };

  if (webhook && onWebhookSaved) return <WebhookForm bot={bot.id} initialName={name}
    onSchedule={nextName => { setName(nextName); setWebhook(false); }} onDone={onDone} onSaved={onWebhookSaved} />;

  return (
    <form aria-label={routine ? "Edit routine" : "Add routine"} onSubmit={(event) => void submit(event)} className="bt-form settings-field">
      <label className="bt-form-row">Name<input value={name} onChange={edit(setName)} placeholder="Morning digest" /></label>
      <div className="bt-form-row">Action
        <PopoverPicklist ariaLabel="Action" className="bt-picker" value={kind}
          options={(Object.keys(ROUTINE_KINDS) as RoutineKind[]).filter(value => value !== 'program' || !bot.autonomy).map(value => ({ value, label: ROUTINE_KINDS[value] }))}
          onChange={next => {
            setKind(next);
            if ((next === 'agent' || next === 'program') && freq === 'ten') { setFreq('custom'); setCustom(cron); }
            action.clearFeedback();
          }} searchPlaceholder="Search actions" />
      </div>
      <div className="bt-form-row">When
        <PopoverPicklist<Frequency | 'webhook'> ariaLabel="When" className="bt-picker" value={freq}
          options={[
            ...FREQUENCIES.filter(([value]) => value !== 'ten' || (kind !== 'agent' && kind !== 'program')).map(([value, label]) => ({ value, label })),
            ...(!routine && !topicThreadId && onWebhookSaved ? [{ value: 'webhook' as const, label: 'Webhook' }] : [])
          ]}
          onChange={next => { if (next === 'webhook') setWebhook(true); else setFreq(next); }} searchPlaceholder="Search frequencies" />
      </div>
      {freq === 'hourly' && (
        <label className="bt-form-row">Minute past the hour<input type="number" min={0} max={59} value={minute} onChange={edit(setMinute)} /></label>
      )}
      {freq === 'once' ? <label className="bt-form-row">Date and time ({Intl.DateTimeFormat().resolvedOptions().timeZone})<input type="datetime-local" required value={once} onChange={edit(setOnce)} /></label>
        : <label className="bt-form-row">Time zone<input value={timezone} placeholder="Host local time" onChange={edit(setTimezone)} /></label>}
      {freq !== 'once' && freq !== 'ten' && freq !== 'custom' && freq !== 'hourly' && (
        <label className="bt-form-row">Around<input type="time" value={time} onChange={edit(setTime)} /></label>
      )}
      {freq === 'weekly' && (
        <div className="bt-form-row">Day
          <PopoverPicklist ariaLabel="Day" className="bt-picker" value={day}
            options={['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((label, index) => ({ value: String(index), label }))}
            onChange={setDay} searchPlaceholder="Search days" />
        </div>
      )}
      {freq === 'custom' && (
        <label className="bt-form-row">Cron (minute hour day month weekday)<input value={custom} onChange={edit(setCustom)} /></label>
      )}
      {kind === 'program' ? <>
        <label className="bt-form-row">JavaScript<textarea rows={7} spellCheck={false} maxLength={8000} value={code} onChange={edit(setCode)}
          placeholder={'const rows = await tools.routines({})\nif (rows.some(r => r.status === "failed")) return { post: "A routine failed." }'} /></label>
        <p className="bt-empty-line">Read other routines here with <code>await tools.routines({'{}'})</code>. Save values with <code>store(key, value)</code> and <code>load(key)</code>. Return <code>{'{ post: "Update" }'}</code> to post directly or <code>{'{ complete: true }'}</code> to stop repeating.</p>
        <label className="bt-form-row">Instructions when woken<textarea rows={3} value={wakePrompt} onChange={edit(setWakePrompt)}
          placeholder="Optional. Review failed routines and summarize what needs attention." /></label>
      </> : kind === 'price' ? <>
        <label className="bt-form-row">Asset<input value={asset} onChange={edit(setAsset)} placeholder="BTC" /></label>
        <label className="bt-form-row">Quote currencies<input value={currencies} onChange={edit(setCurrencies)} placeholder="USD, CHF" /></label>
        <p className="bt-empty-line">Coinbase rates. Percentages compare with the previous successful update.</p>
      </> : <label className="bt-form-row">
        {kind === 'agent' ? 'What should it do?' : 'Message to post'}
        <textarea rows={3} value={prompt} onChange={edit(setPrompt)}
          placeholder={kind === 'agent' ? 'Summarize what changed since yesterday.' : 'Time for a break.'} />
      </label>}
      <p className="bt-empty-line">{freq === 'once' ? 'Runs once.' : describeCron(cron) + ' (' + (timezone.trim() || 'host local time') + ').'} {kind === 'program'
        ? <>Runs without AI until your code returns <code>{'{ wake: true }'}</code> with saved instructions.{freq !== 'once' && ` Minimum interval ${MIN_ROUTINE_INTERVAL_MINUTES} minutes.`}</>
        : kind === 'agent'
        ? (freq === 'once' ? 'Uses AI for this run.' : `Uses AI each run. Minimum interval ${MIN_ROUTINE_INTERVAL_MINUTES} minutes.`)
        : `Posts directly to ${topicThreadId || routine?.topicThreadId ? 'this topic' : 'main chat'} · No AI.`}{kind !== 'agent' && kind !== 'program' && freq !== 'once' && ` Minimum interval ${DIRECT_INTERVAL_MINUTES} minutes.`}</p>
      {action.feedback}
      <div className="bt-form-footer">
        <button type="button" className="bt-btn is-ghost" onClick={onDone}>Cancel</button>
        <button type="submit" className="bt-btn is-primary" disabled={action.busy || !name.trim() || (freq === 'once' && !Number.isFinite(Date.parse(once))) || (kind === 'program' ? !code.trim() : kind === 'price' ? !asset.trim() || !currencies.trim() : !prompt.trim())}>{action.busy ? 'Saving…' : routine ? 'Save routine' : 'Add routine'}</button>
      </div>
    </form>
  );
}

interface Catalog {
  projects: BotProject[];
  providers: Array<{ id: string; name: string }>;
  models: string[];
  modelError: string | null;
}

/** Host projects, providers and the provider's models; reloaded when the provider changes. */
function useCatalog(providerId: string, projectId?: string, hostId?: string) {
  const rpc = useRpc();
  const [data, setData] = useState<Catalog | null>(null);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setData((current) => (current ? { ...current, models: [], modelError: null } : current));
    rpc.call('catalog', { providerId, projectId, hostId })
      .then((next) => { if (live) { setData(next as Catalog); setError(''); } })
      .catch((err: unknown) => { if (live) { setData(null); setError(message(err)); } });
    return () => { live = false; };
  }, [rpc, providerId, projectId, hostId, revision]);
  return { data, error, refresh: () => setRevision(value => value + 1) };
}

// A failed status refresh must not leave a stale Connected badge on the bot.
type MachineStatus = PluginSdkProjectMachine[] | null | undefined;

function useMachines(projectId: string, active: boolean): MachineStatus {
  const rpc = useRpc();
  const [snapshot, setSnapshot] = useState<{ projectId: string; rows: MachineStatus }>();
  useEffect(() => {
    if (!active || !projectId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const rows = await rpc.call('machines', { projectId }) as PluginSdkProjectMachine[];
        if (live) setSnapshot({ projectId, rows });
      } catch {
        if (live) setSnapshot({ projectId, rows: null });
      } finally {
        if (live) timer = setTimeout(refresh, 5000);
      }
    };
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [rpc, projectId, active]);
  return snapshot?.projectId === projectId ? snapshot.rows : undefined;
}

function targetSummary(project: BotProject | undefined, hostId: string | undefined, machines: MachineStatus) {
  const rows = machines ?? project?.executionMachines;
  const machine = rows?.find(row => hostId ? row.id === hostId : row.isDefault);
  if (!machine && !hostId && project?.local !== false) return null;
  if (machines === null) {
    return { name: machine?.name ?? 'Machine', status: 'Status unavailable', warning: 'Zana will check this machine again before starting work.' };
  }
  if (!machine) {
    if (!rows) return { name: 'Checking machine…' };
    return { name: 'Machine unavailable', warning: 'Check the Project’s machine connection. Work won’t switch to another machine.' };
  }
  return {
    name: machine.name,
    status: machine.connected ? 'Connected' : 'Offline',
    warning: machine.connected ? undefined : 'Reconnect this machine to run work. Zana won’t switch to another machine.'
  };
}

/** One location editor for the sidebar dialog, the Bots panel and the thread profile. */
function TargetFields({ creating, projects, projectId, hostId, machines, onChange, onRefresh, linked, disabled }: {
  creating?: boolean; projects: BotProject[]; projectId: string; hostId: string; machines: MachineStatus;
  linked?: boolean; disabled?: boolean;
  onChange(projectId: string, hostId: string): void;
  onRefresh(): void;
}) {
  const [expanded, setExpanded] = useState(false);
  const project = projects.find(row => row.id === projectId);
  const rows = machines ?? project?.executionMachines ?? [];
  const defaultMachine = rows.find(row => row.isDefault);
  const target = targetSummary(project, hostId, machines);
  // A host can have several Projects, and a Project can have several checkouts.
  // Show each pair explicitly so a host choice never guesses which checkout to use.
  const currentId = hostId || defaultMachine?.id;
  const choices = projects.flatMap(p => {
    const current = p.id === projectId;
    const checkouts = current ? rows : p.executionMachines ?? [];
    return checkouts.map(machine => {
      const hosting = p.executionMachines?.find(m => m.id === machine.id)?.hosting;
      const status = current && machines === null ? 'Status unavailable' : machine.connected ? 'Connected' : 'Offline';
      const local = p.local && machine.isDefault;
      return {
        value: encodeURIComponent(p.id) + '/' + encodeURIComponent(machine.id),
        label: machine.name,
        description: [hosting?.label ?? (local ? 'Local' : undefined), p.name, status].filter(Boolean).join(' · '),
        projectId: p.id,
        hostId: local ? '' : machine.id,
        hosting,
        selected: current && currentId === machine.id
      };
    });
  });
  const selected = choices.find(choice => choice.selected);
  const projectOptions = projects.map(row => {
    const machine = row.executionMachines?.find(candidate => candidate.isDefault);
    return { value: row.id, label: row.name, description: row.local === false ? machine?.name ?? 'Machine unavailable' : undefined };
  });
  if (projectId && !project) projectOptions.push({ value: projectId, label: `${projectId} (unavailable)`, description: undefined });
  const field = creating ? 'bt-field settings-field' : 'bt-form-row';
  return <>
    {(choices.length > 0 || hostId) && <div className={field}>
      <span className="bt-grow">Bot host</span>
      <PopoverPicklist ariaLabel="Bot host" className="bt-picker" value={selected?.value ?? ''} disabled={disabled || !choices.length}
        options={choices} placeholder={hostId ? hostId + ' (unavailable)' : 'Choose a host'}
        searchable searchPlaceholder="Search hosts or projects" emptyHint="No matching bot hosts"
        onChange={value => {
          const choice = choices.find(item => item.value === value);
          if (choice) onChange(choice.projectId, choice.hostId);
        }} />
    </div>}
    <div className={field}>
      <span className="bt-grow">Project</span>
      <PopoverPicklist ariaLabel="Project" className="bt-picker" value={projectId} options={projectOptions} disabled={disabled}
        onChange={id => { if (id !== projectId) onChange(id, ''); }} placeholder="Default Project"
        searchable searchPlaceholder="Search projects" emptyHint="No matching projects" />
    </div>
    {target && <div className={`bt-target bt-empty-line${creating ? ' bt-card' : ''}`} aria-live="polite">
      <div className="bt-target-head"><strong>{selected?.hosting?.label ?? (selected ? 'Connection' : target.name)}</strong>
        {target.status && <span className={target.warning ? 'is-offline' : 'is-online'}>{target.status}</span>}
      </div>
      {target.warning ?? (target.status && (linked ? 'Chat and background work run here. Check Monitor for scheduling status.'
        : 'Chat, background jobs and AI routines run here. Zana’s server starts scheduled runs.'))}
    </div>}
    {!disabled && <details className="bt-empty-line bt-host-help" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Add a bot host</summary>
      {expanded && <>
        <MachineSetup onClose={onRefresh} />
        <p>After connecting, choose the machine and Project in Bot host above. {creating ? 'Create the bot when ready.' : 'Save to move the bot.'}</p>
      </>}
    </details>}
  </>;
}

/** Keep the current value selectable even when the host no longer lists it. */
function withCurrent(options: Array<{ id: string; name: string }>, current: string) {
  return current && !options.some((row) => row.id === current) ? [...options, { id: current, name: `${current} (unavailable)` }] : options;
}

type SettingsForm = { recordKinds: string; color: string; name: string; personality: string; projectId: string; hostId: string; providerId: string; model: string };

function settingsOf(bot: BotView): SettingsForm {
  return { recordKinds: profileBot(bot).recordKinds.join(','), color: bot.color ?? defaultBotColor(bot.id), name: bot.name, personality: bot.personality, projectId: bot.projectId, hostId: bot.hostId ?? '', providerId: bot.providerId ?? '', model: bot.model ?? '' };
}

function Settings({ bot, onDeleted, visible, currentMachines, autonomy, machine, continuity }: {
  bot: BotView; onDeleted(): void; visible: boolean; currentMachines: MachineStatus;
  autonomy: Autonomy; machine?: string; continuity?: Continuity;
}) {
  const action = useAction(bot.id);
  const formId = useId();
  const saved = settingsOf(bot);
  const [form, setForm] = useState<SettingsForm>(saved);
  const [dirty, setDirty] = useState<ReadonlySet<keyof SettingsForm>>(new Set());
  const catalog = useCatalog(form.providerId, form.projectId, form.hostId);
  const pendingMachines = useMachines(form.projectId, visible && form.projectId !== bot.projectId);
  const machines = form.projectId === bot.projectId ? currentMachines : pendingMachines;
  const defaultHost = (machines ?? catalog.data?.projects.find(row => row.id === form.projectId)?.executionMachines)
    ?.find(row => row.isDefault)?.id;
  const targetChanged = form.projectId !== saved.projectId || (form.hostId || defaultHost) !== (saved.hostId || defaultHost);
  const [editingModel, setEditingModel] = useState(false);

  // A change saved elsewhere (CLI, another agent, a realtime refresh) re-seeds every field the user has not touched.
  const savedKey = JSON.stringify(saved);
  useEffect(() => {
    const next = JSON.parse(savedKey) as SettingsForm;
    setForm((current) => {
      const merged = { ...next };
      for (const key of dirty) merged[key] = current[key];
      return merged;
    });
  }, [savedKey]);

  const update = (patch: Partial<SettingsForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setDirty((current) => {
      const next = new Set(current);
      for (const key of Object.keys(patch) as Array<keyof SettingsForm>) {
        if (patch[key] === saved[key]) next.delete(key);
        else next.add(key);
      }
      return next;
    });
    action.clearFeedback();
  };
  const set = (key: keyof SettingsForm) => (e: { target: { value: string } }) => update({ [key]: e.target.value });
  const changed = [...dirty].filter((key) => form[key] !== saved[key]);

  const cancel = () => {
    setForm(saved);
    setDirty(new Set());
    setEditingModel(false);
    action.clearFeedback();
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (action.busy || continuity?.busy || continuity?.managed || changed.length === 0 || !form.name.trim()) return;
    const patch = Object.fromEntries(changed.map((key) => [key, key === 'recordKinds' ? form.recordKinds.split(',').filter(Boolean) : form[key]]));
    // A Project change normally clears the pin. Preserve an explicit choice
    // even when the new checkout uses the same host as the old Project.
    if (changed.includes('projectId') && form.hostId) patch.hostId = form.hostId;
    const runtime = changed.some((key) => key === 'providerId' || key === 'model');
    const done = targetChanged ? 'Saved. Your next chat will open in a new Home.' : runtime
      ? 'Saved. Runtime settings apply when a new main thread is created.'
      : changed.includes('personality') ? 'Saved. Applies from the next turn.' : 'Changes saved.';
    if (await action.run('update', { patch }, done)) setDirty(new Set());
  };

  const data = catalog.data;
  const providers = withCurrent(data?.providers ?? [], form.providerId);
  const models = withCurrent((data?.models ?? []).map((id) => ({ id, name: id })), form.model);
  return (
    <>
      {visible && continuity && <MachinesPanel settings state={continuity} dirty={changed.length > 0 || action.busy} />}
      {continuity?.managed && <p className="bt-empty-line">Return to laptop only before editing Zana’s profile, provider or Project.</p>}
      <form id={formId} className="settings-field" onSubmit={(event) => void save(event)} aria-label="Bot settings">
        <fieldset disabled={action.busy || continuity?.busy || continuity?.managed}>
          <Section label="Identity">
            {!bot.isPrimaryAssistant && <div className="bt-form-row">
              <span className="bt-grow">Color</span>
              <ColorPicker value={form.color} savedColor={saved.color} onChange={color => update({ color })} />
            </div>}
            <div className="bt-form-row">
              <span className="bt-grow">Name</span>
              <input aria-label="Name" value={form.name} onChange={set('name')} readOnly={bot.isPrimaryAssistant} />
            </div>
            <div className="bt-form-row bt-personality-field">
              <span>Personality and role<span className="bt-sub">Applies from the next turn</span></span>
              {visible && <PersonalityEditor value={form.personality} disabled={action.busy || !!continuity?.busy || !!continuity?.managed} onChange={personality => update({ personality })} />}
            </div>
          </Section>
          <Section label="Show this bot on Salesforce records">
            <div className="bt-record-options">
              {recordTypes.map(kind => (
                <label className="bt-record-option" key={kind}>
                  <input type="checkbox" checked={form.recordKinds.split(',').includes(kind)}
                    onChange={event => update({ recordKinds: recordTypes.filter(k => k === kind ? event.target.checked : form.recordKinds.split(',').includes(k)).join(',') })} />
                  <span>{kind.split('/')[1]}</span>
                </label>
              ))}
            </div>
          </Section>
          <Section label="Provider and model">
            {catalog.error && <p role="alert" className="bt-empty-line bt-alert">Couldn&apos;t load providers: {catalog.error}</p>}
            <div className="bt-form-row">
              <span className="bt-grow">Provider<span className="bt-sub">Applies when a new main thread starts</span></span>
              <PopoverPicklist ariaLabel="Provider" className="bt-picker" value={form.providerId}
                options={[{ value: '', label: 'Project default' }, ...providers.map(row => ({ value: row.id, label: row.name }))]}
                onChange={providerId => { setEditingModel(false); update({ providerId, model: '' }); }}
                searchPlaceholder="Search providers" />
            </div>
            <div className="bt-form-row">
              <span className="bt-grow">
                Model
                {data?.modelError && <span className="bt-sub">Models unavailable: {data.modelError}</span>}
              </span>
              <PopoverPicklist ariaLabel="Model" className="bt-picker" value={editingModel ? 'custom' : form.model ? 'model:' + form.model : ''}
                options={[{ value: '', label: 'Default' }, ...models.map(row => ({ value: 'model:' + row.id, label: row.name })),
                  { value: 'custom', label: 'Custom model…' }]}
                onChange={choice => {
                  setEditingModel(choice === 'custom');
                  if (choice !== 'custom') update({ model: choice.slice('model:'.length) });
                }}
                searchPlaceholder="Search models" />
            </div>
            {editingModel && <div className="bt-form-row">
              <span className="bt-grow">Model ID</span>
              <input aria-label="Model ID" value={form.model} onChange={set('model')} autoFocus />
            </div>}
          </Section>
          <Section label="Project and access">
            <TargetFields onRefresh={catalog.refresh} projects={data?.projects ?? []} projectId={form.projectId} hostId={form.hostId} machines={machines}
              linked={!!autonomy.phase} disabled={!!autonomy.phase || !!autonomy.busy}
              onChange={(projectId, hostId) => update({ projectId, hostId })} />
            {bot.mainThreadId && targetChanged && <p className="bt-empty-line">
              Saving starts a new Home. Your previous chat stays in history.
            </p>}
            <div className="bt-form-row"><span className="bt-grow">Access</span><span className="bt-chip is-warn">{continuity?.managed ? 'Text only · no agent tools' : 'Full · runs without asking'}</span></div>
          </Section>
        </fieldset>
      </form>
      {visible && !continuity && <ServicePanel settings state={autonomy} machine={machine} dirty={changed.length > 0 || action.busy} />}
      {!bot.isPrimaryAssistant && !autonomy.phase && !autonomy.busy && <DeleteBot bot={bot} onDeleted={onDeleted} />}
      {(changed.length > 0 || action.busy || action.feedback) && (
        <div className="bt-savebar">
          <div className="bt-savebar-message">{action.feedback ?? (action.busy ? 'Saving changes…' : 'Unsaved changes')}</div>
          {(changed.length > 0 || action.busy) && <div className="bt-savebar-actions">
            <button type="button" className="bt-btn is-ghost" disabled={action.busy} onClick={cancel}>Cancel</button>
            <button type="submit" form={formId} className="bt-btn is-primary" disabled={action.busy || continuity?.busy || continuity?.managed || !form.name.trim()}>Save</button>
          </div>}
        </div>
      )}
    </>
  );
}

function DeleteBot({ bot, onDeleted }: { bot: BotView; onDeleted(): void }) {
  const action = useAction(bot.id);
  const [confirming, setConfirming] = useState(false);
  const remove = async (archiveThreads: boolean) => {
    if (await action.run('remove', { archiveThreads })) onDeleted();
  };
  if (!confirming) {
    return (
      <Section label="Danger zone">
        <div className="bt-form-row">
          <span className="bt-grow">Delete {bot.name}<span className="bt-sub">Its routines stop immediately.</span></span>
          <button type="button" className="bt-btn is-danger" onClick={() => setConfirming(true)}>Delete bot…</button>
        </div>
      </Section>
    );
  }
  return (
    <Section label="Danger zone">
      <div role="group" aria-label="Confirm delete" className="bt-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
        <span>Delete {bot.name}? Its routines stop immediately.</span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button type="button" className="bt-btn is-danger" disabled={action.busy} onClick={() => void remove(true)}>Delete and archive its threads</button>
          <button type="button" className="bt-btn is-danger" disabled={action.busy} onClick={() => void remove(false)}>Delete, keep threads</button>
          <button type="button" className="bt-btn is-ghost" onClick={() => setConfirming(false)}>Cancel</button>
        </div>
        {action.feedback}
      </div>
    </Section>
  );
}

function useJobs(botId: string, active = true) {
  const rpc = useRpc();
  const [jobs, setJobs] = useState<BotJobView[] | null>(null);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!active) return;
    const mine = ++seq.current;
    try {
      const rows = (await rpc.call('jobs', { bot: botId })) as BotJobView[];
      if (mine !== seq.current) return;
      setJobs(rows);
      setError('');
    } catch (err) {
      if (mine === seq.current) setError(message(err));
    }
  }, [rpc, botId, active]);
  useEffect(() => { void load(); return () => { seq.current++; }; }, [load]);
  useRealtime(CHANNEL, (payload) => {
    const id = (payload as { botId?: unknown } | null)?.botId;
    if (!id || id === botId) void load();
  });
  return { jobs, error };
}

function Library({ bot, visible, jobsState, memoryDraft, onDismissDraft, basic }: {
  basic?: boolean;
  bot: BotView; visible: boolean; jobsState: ReturnType<typeof useJobs>; memoryDraft?: MemoryDraft; onDismissDraft(): void;
}) {
  const openChat = useOpenChat();
  const { jobs, error } = jobsState;
  const jobPriority = (job: BotJobView) => !job.archived && ['starting', 'active', 'failed'].includes(job.status);
  const orderedJobs = jobs?.slice().sort((a, b) => Number(jobPriority(b)) - Number(jobPriority(a)));
  return (
    <div className="bt-sec bt-library">
      {visible && <BotMemory key={'memory/' + bot.id + bot.createdAt} botId={bot.id} draft={memoryDraft} onDismissDraft={onDismissDraft} />}
      {!basic && <section className="bt-card bt-library-jobs" aria-label="Background jobs">
        <header className="bt-row">
          <h3 className="bt-grow">Background jobs</h3>
          {jobs === null && !error && <span role="status" className="bt-sub">Loading jobs…</span>}
          {jobs?.length === 0 && !error && <span role="status" className="bt-sub">No jobs yet</span>}
        </header>
        {error && <p role="alert" className="bt-empty-line bt-alert">{error}</p>}
        {orderedJobs?.map((job) => (
          <button key={job.threadId} type="button" className="bt-row" onClick={() => openChat({ name: job.title }, job.threadId)}>
            <span className="bt-grow">
              <span className="bt-row-title">{job.title}</span>
              <span className="bt-sub">{job.archived ? 'archived' : job.status} · {new Date(job.startedAt).toLocaleString()}</span>
            </span>
            <span style={muted} aria-hidden="true">›</span>
          </button>
        ))}
      </section>}
      {visible && !basic && <BotFiles key={'files/' + bot.id + bot.createdAt} botId={bot.id} />}
      {visible && bot.isHelper && <HelperLibrary />}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({ id: 'vault', title: 'Vault', component: () => <VaultPanel /> });
  app.slots.threadPanelAction({
    id: 'profile', title: 'Bot profile', icon: 'Bot', layout: 'flush',
    experimental_ownedThreadTitle: BotThreadTitle, experimental_ownedThreadIcon: BotThreadIcon, component: BotThreadProfile
  });
  app.slots.messageAction({
    id: 'save-reply-memory', title: 'Save to memory', icon: 'Bookmark', scope: 'owned-replies',
    run: ({ message, openPanel }) => {
      openPanel({ actionId: 'profile', title: 'Save to memory', params: {
        kind: 'memory', details: message.text.slice(0, 16000), sourceSeq: message.sourceSeqEnd, draftId: crypto.randomUUID()
      } });
    }
  });
  app.slots.experimental_agentsBoardThreadToggle({ id: 'threads', title: 'Bots', icon: 'Bot' });
  app.slots.navPanel({ id: 'bots', title: 'Bots', icon: 'Bot', component: BotsPanel, experimental_basicSidebarSection: BasicBots, experimental_sidebarSection: AdvancedBots, experimental_activityPanel: BotActivityPanel, experimental_profileBots: profileDirectory });
});
