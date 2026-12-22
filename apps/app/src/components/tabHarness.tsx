import type { ReactNode } from 'react';
import type { HarnessAdapterDescriptor } from '@zana-ai/zcc-domain/harness-adapter';
import {
  harnessFamilyOf,
  parseProfile,
  profilePosture,
  threadProviderIdForHarnessFamily
} from '@zana-ai/zcc-domain/launch-provider';
import { shownProfileId } from '../lib/harness-pickable.js';
import { profileIcon } from '../lib/profileIcon.js';
import { cliHarnessLabel, threadHarnessLabel } from './fleet-item.js';
import { ProviderIcon } from './thread/pickers/ProviderIcon.js';

const MARK_SIZE = 12;

export interface HarnessTabInput {
  /** CLI launch profile (agent tabs). Preferred over `providerId`. */
  profile?: string;
  /** Thread provider id (thread tabs). */
  providerId?: string;
  descriptors?: readonly HarnessAdapterDescriptor[] | null;
}

export interface HarnessTabParts {
  /** Harness mark for the tab, or undefined when there is nothing to show. */
  mark: ReactNode;
  /** Harness name, with posture suffix: `Claude Code (YOLO)`. Empty when unknown. */
  label: string;
  /** Harness name without posture suffix, for filtering. */
  name: string;
  yolo: boolean;
}

const EMPTY: HarnessTabParts = { mark: undefined, label: '', name: '', yolo: false };

function wrapMark(node: ReactNode, yolo: boolean, key: string): ReactNode {
  return (
    <span
      className={`application-tab-harness${yolo ? ' application-tab-harness--yolo' : ''}`}
      data-harness={key}
      aria-hidden="true"
    >
      {node}
    </span>
  );
}

/** Mark + label for the harness behind an agent or thread tab. Pure data in, element out. */
export function harnessTabParts(input: HarnessTabInput): HarnessTabParts {
  const { profile, providerId, descriptors } = input;
  if (profile) {
    const parsed = parseProfile(profile);
    const name = cliHarnessLabel(profile, descriptors);
    if (!name) return EMPTY;
    const posture = parsed ? profilePosture(parsed) : null;
    const suffix = posture === 'yolo' ? ' (YOLO)' : posture === 'resume' ? ' (Resume)' : '';
    const family = parsed ? harnessFamilyOf(parsed) : null;
    let mark: ReactNode;
    let key = profile;
    if (parsed && family) {
      // Present the same family the label names (Cursor shown as Grok Build).
      const shown = descriptors?.length ? shownProfileId(parsed, descriptors) : parsed;
      const shownFamily = harnessFamilyOf(shown) ?? family;
      const provider = threadProviderIdForHarnessFamily(shownFamily);
      key = shownFamily;
      mark = provider ? <ProviderIcon providerId={provider} size={MARK_SIZE} /> : profileIcon(parsed, MARK_SIZE);
    } else {
      mark = parsed ? profileIcon(parsed, MARK_SIZE) : undefined;
      if (parsed) key = parsed;
    }
    if (mark === undefined || mark === null) return { ...EMPTY, label: `${name}${suffix}`, name };
    const yolo = posture === 'yolo';
    return { mark: wrapMark(mark, yolo, key), label: `${name}${suffix}`, name, yolo };
  }
  if (providerId) {
    const name = threadHarnessLabel(providerId);
    return {
      mark: wrapMark(<ProviderIcon providerId={providerId} size={MARK_SIZE} />, false, providerId),
      label: name,
      name,
      yolo: false
    };
  }
  return EMPTY;
}
