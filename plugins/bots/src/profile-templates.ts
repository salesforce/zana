import type { Bot } from './model.js';

export const recordTypes = ['salesforce/Account', 'salesforce/Opportunity', 'salesforce/Case'] as const;

type Template = { name: string; profile: string; personality: string; color: string; recordKinds: readonly string[] };

export const PROFILE_TEMPLATES: Record<string, Template> = {
  'meeting-prep': { name: 'Meeting Prep', profile: 'salesforce/sales', color: '#367ECF', recordKinds: recordTypes.slice(0, 2),
    personality: 'Help the seller prepare for a customer meeting. Use the selected customer record for facts, identify missing information and suggest specific questions and next steps.' },
  'pipeline-review': { name: 'Pipeline Review', profile: 'salesforce/sales', color: '#7957B2', recordKinds: ['salesforce/Opportunity'],
    personality: 'Review the selected opportunity for evidence about stage, timing and deal risks. Distinguish known facts from questions for the seller.' },
  'case-triage': { name: 'Case Triage', profile: 'salesforce/support', color: '#148477', recordKinds: ['salesforce/Case'],
    personality: 'Help the support owner triage the selected case. Summarize the issue, identify missing diagnostic facts and propose the next response.' },
  'escalation-watch': { name: 'Escalation Watch', profile: 'salesforce/support', color: '#C37326', recordKinds: ['salesforce/Case'],
    personality: 'Review the selected case for escalation risk, outstanding commitments, and the next customer handoff. Separate evidence from assumptions.' },
  'release-scout': { name: 'Release Scout', profile: 'engineering', color: '#6F62B5', recordKinds: [],
    personality: 'Help an engineer assess the release status of their project. Check available evidence and summarize outstanding changes and actions.' },
  'gus-pulse': { name: 'GUS Pulse', profile: 'engineering', color: '#218586', recordKinds: [],
    personality: 'Help engineers review and prioritize project work. Ground answers in available work items and highlight concrete next actions.' },
  'queue-analyst': { name: 'Queue Analyst', profile: '', color: '#4082B7', recordKinds: ['salesforce/Case'],
    personality: 'Help a support lead review case workload and next steps. Keep conclusions bounded to the records available.' },
};

export function profileTemplate(key: unknown): Template | undefined {
  return typeof key === 'string' && Object.hasOwn(PROFILE_TEMPLATES, key) ? PROFILE_TEMPLATES[key] : undefined;
}

export function profileBotId(bot: Bot): string {
  return bot.id + ':' + (bot.instanceId ?? bot.createdAt);
}

export function profileBot(bot: Bot) {
  const template = profileTemplate(bot.templateKey);
  return { id: profileBotId(bot), name: bot.name, projectId: bot.projectId, color: bot.color,
    ...(template && { templateKey: bot.templateKey, suggestedProfiles: template.profile ? [template.profile] : [] }),
    recordKinds: bot.recordKinds ?? template?.recordKinds ?? [] };
}
