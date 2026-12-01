import type { ProfileDestination } from './profile-destinations.js';

/** Disambiguate equal titles using the display names the user sees in the catalogue. */
export function destinationLabels(rows: readonly ProfileDestination[]): Map<string, string> {
  const key = (label: string) => label.trim().normalize('NFKC').toLowerCase();
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(key(row.label), (counts.get(key(row.label)) ?? 0) + 1);
  return new Map(rows.map(row => {
    const source = row.group || row.owner?.panel.title;
    return [row.id, counts.get(key(row.label))! > 1 && source ? row.label + ' (' + source + ')' : row.label];
  }));
}
