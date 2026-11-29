import { readFileSync } from 'node:fs';

function read(name) {
  return readFileSync(new URL(name, import.meta.url), 'utf8');
}

function asset(name, type) {
  const bytes = readFileSync(new URL(`./assets/${name}`, import.meta.url));
  return `data:${type};base64,${bytes.toString('base64')}`;
}

const DESTINATIONS = [
  {
    id: 'lisbon',
    name: 'Lisbon',
    country: 'Portugal',
    days: 3,
    title: 'Three days, slowly.',
    summary: 'Tile-lined streets, tiny coffee counters, and long evenings above the Tagus.'
  },
  {
    id: 'porto',
    name: 'Porto',
    country: 'Portugal',
    days: 2,
    title: 'Follow the river.',
    summary: 'Spend a weekend between the painted houses of Ribeira and the riverbanks of Gaia.'
  },
  {
    id: 'seville',
    name: 'Seville',
    country: 'Spain',
    days: 3,
    title: 'Into the warm light.',
    summary: 'Start in the tiled courtyards and stay out a little later for tapas.'
  }
];

const LISBON_ITINERARY = [
  { title: 'Get lost in Alfama', note: 'Coffee, tiled lanes, and sunset above the rooftops.' },
  { title: 'Follow the Tagus', note: 'Head west to Belém for the waterfront and a pastéis stop.' },
  { title: 'A slower Sunday', note: 'Browse small shops in Príncipe Real before a long lunch.' }
];

/** Package the working app as one portable document for an opaque-origin Zana Preview. */
export function renderAtlasWeekends({ includeItinerary = true } = {}) {
  const trips = DESTINATIONS.map((trip) => ({
    ...trip,
    image: asset(`${trip.id}.webp`, 'image/webp')
  }));
  const data = { trips, itinerary: includeItinerary ? LISBON_ITINERARY : null };
  const styles = read('./styles.css').replace('__SANS__', () => asset('dm-sans.woff2', 'font/woff2'));
  return read('./index.html')
    .replace('/* ATLAS_STYLES */', () => styles)
    .replace('/* ATLAS_DATA */', () => `globalThis.atlasData = ${JSON.stringify(data)};`)
    .replace('/* ATLAS_CREDITS */', () => [
      read('./README.md'),
      read('./assets/dm-sans-OFL.txt')
    ].join('\n\n'))
    .replace('/* ATLAS_APP */', () => read('./app.js'));
}
