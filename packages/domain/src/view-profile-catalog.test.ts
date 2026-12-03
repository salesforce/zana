import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { profileBotSuggestionsSchema, viewProfileCatalogSchema, viewProfileListingSchema } from './view-profile-catalog.js';

const layout = { id: 'desk', version: '2.0.0', provider: 'cases/desk', name: 'Desk', description: 'Case triage', home: 'queue',
  destinations: [{ id: 'queue', label: 'My queue', visible: true }], showContext: true, requires: [{ pluginId: 'cases', name: 'Cases' }] };

describe('portable profile manifests', () => {
  it('round trips a declarative layout, independently of the installed provider', () => {
    expect(viewProfileListingSchema.parse(layout)).toEqual(layout);
    expect(viewProfileListingSchema.parse({ ...layout, provider: 'engineering', requires: [] }).provider).toEqual('engineering');
    const cockpit = { ...layout, destinations: layout.destinations.map(row => ({ ...row, basic: row.id === layout.home })) };
    expect(viewProfileListingSchema.parse(cockpit)).toEqual(cockpit);
  });
  it('round trips a Basic-only home across older and newer portable dependency lists', () => {
    const basicHome = 'panel:notes/main';
    const cockpit = { ...layout, basicHome, destinations: [...layout.destinations, { id: basicHome, visible: false, basic: true }] };
    expect(viewProfileListingSchema.parse(cockpit)).toEqual(cockpit);
    expect(viewProfileListingSchema.parse({ ...cockpit, requires: [...layout.requires, { pluginId: 'notes', name: 'Notes' }] }).basicHome).toBe(basicHome);
    expect(viewProfileListingSchema.safeParse({ ...cockpit, basicHome: layout.home }).success).toBe(false);
  });
  it('declares each visible contributor once, including foreign pages and provider sidebars', () => {
    const borrowed = { ...layout, home:'mode:reports/Manager/Daily', destinations:[
      { id:'mode:reports/Manager/Daily', visible:true }, { id:'section:logs/Team', visible:true },
      { id:'mode:optional/tools/overview', visible:false }, { id:'collection:bots', visible:true }],
      requires:[...layout.requires, {pluginId:'reports', name:'Reports'}, {pluginId:'logs', name:'Logs'}] };
    expect(viewProfileListingSchema.parse(borrowed)).toEqual(borrowed);
    for (const change of [{requires:borrowed.requires.slice(0,2)}, {requires:borrowed.requires.slice(2)},
      {home:'section:logs/Team'}, {home:'collection:bots'}, {providerSettings:{}}]) {
      expect(viewProfileListingSchema.safeParse({ ...borrowed, ...change }).success).toBe(false);
    }
    for (const id of ['mode:reports/Manager', 'mode:reports/../page', 'section:logs/Team/extra', 'section:no-panel']) {
      expect(viewProfileListingSchema.safeParse({ ...borrowed, destinations:[...borrowed.destinations, {id,visible:false}] }).success).toBe(false);
    }
  });
  it.each([
    { connectionId: 'private' }, { route: '/private' }, { records: [] }, { script: '...' }, { version: '1b2' }, { id: '../desk' },
    { home: 'missing' }, { destinations: [{ id: 'queue', visible: false }] }, { destinations: [...layout.destinations, ...layout.destinations] },
    { home: 'collection:projects', destinations: [{ id: 'collection:projects', visible: true }] },
    { destinations: [...layout.destinations, { id: 'panel:new-tools/overview', visible: true }] },
    { requires: [] }, { requires: [...layout.requires, ...layout.requires] }, { destinations: [{ ...layout.destinations[0], recordId: 'private' }] }
  ])('refuses invalid or local-only fields %j', change => {
    expect(viewProfileListingSchema.safeParse({ ...layout, ...change }).success).toBe(false);
  });
  it('rejects unsupported, overfull and duplicate catalogs', () => {
    expect(viewProfileCatalogSchema.safeParse({ schemaVersion: 2, profiles: [] }).success).toBe(false);
    expect(viewProfileCatalogSchema.safeParse({ schemaVersion: 1, profiles: [layout, layout] }).success).toBe(false);
    expect(viewProfileCatalogSchema.safeParse({ schemaVersion: 1, profiles: Array.from({ length: 33 }, (_, i) => ({ ...layout, id: 'desk-' + i })) }).success).toBe(false);
  });
  it('validates the shipped templates and standalone website copy', () => {
    const read = (name: string) => JSON.parse(readFileSync(new URL('../../../' + name, import.meta.url), 'utf8'));
    const bundled = viewProfileCatalogSchema.parse(read('marketplace/view-profiles.json'));
    expect(bundled.profiles.map(p => p.id)).toEqual(['forecast-review', 'escalation-desk', 'release-desk']);
    const starters = viewProfileCatalogSchema.parse(read('marketplace/starter-profiles.json')).profiles;
    expect(starters.map(p => p.id)).toEqual(['sales', 'support', 'fde']);
    expect(starters.find(p => p.id === 'fde')).toMatchObject({
      provider: 'salesforce/fde', home: 'overview', requires: [{ pluginId: 'salesforce', name: 'Salesforce' }],
    });
    expect(read('website/public/marketplace/v1/view-profiles.json')).toEqual(bundled);
  });
});

describe('portable bot suggestions', () => {
  const bot = { contributorId: 'assistants', templateKey: 'triage', label: 'Triage' };
  const row = { id: 'desk', version: '1.0.0', bots: [bot] };
  const parse = (profiles: unknown[]) => profileBotSuggestionsSchema.safeParse({ schemaVersion: 1, profiles }).success;
  it('accepts ordered suggestions from different contributors for a specific layout version', () => {
    expect(parse([row, { ...row, version: '2.0.0', bots: [bot, { ...bot, contributorId: 'company' }] }])).toBe(true);
    expect(viewProfileListingSchema.safeParse({ ...layout, bots: [bot] }).success).toBe(false);
  });
  it.each([
    [row, row], [{ ...row, bots: [bot, bot] }], [{ ...row, version: 'latest' }],
    [{ ...row, bots: [{ ...bot, botId: 'machine-local-id' }] }],
    [{ ...row, bots: [{ ...bot, prompt: 'Run now' }] }],
    [{ ...row, bots: Array.from({ length: 13 }, (_, i) => ({ ...bot, templateKey: 'bot-' + i })) }]
  ])('rejects duplicates, nonportable data and overlong lists', (...profiles) => {
    expect(parse(profiles)).toBe(false);
  });
  it('ships matching companions in the app and website for every bundled listing', () => {
    const read = (name: string) => JSON.parse(readFileSync(new URL('../../../' + name, import.meta.url), 'utf8'));
    const data = profileBotSuggestionsSchema.parse(read('marketplace/profile-bot-suggestions.json'));
    const listings = viewProfileCatalogSchema.parse(read('marketplace/view-profiles.json'));
    expect(data.profiles.map(({ id, version }) => [id, version])).toEqual(listings.profiles.map(({ id, version }) => [id, version]));
    expect(read('website/public/marketplace/v1/profile-bot-suggestions.json')).toEqual(data);
  });
});
