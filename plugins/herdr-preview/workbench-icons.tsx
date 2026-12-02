const icons = {
  terminal: 'M3.5 4.5h17v15h-17z M7 9l3 3-3 3 M12.5 15H17', arrow: 'M5 12h14 M14 7l5 5-5 5',
  right: 'M3.5 4.5h17v15h-17z M12 5v14 M15.5 9.5l2.5 2.5-2.5 2.5', below: 'M3.5 4.5h17v15h-17z M4 12h16 M10 15l2 2 2-2',
  zoom: 'M9 4H4v5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5', restore: 'M4 9h5V4 M20 9h-5V4 M15 20v-5h5 M9 20v-5H4',
  chat: 'M4 4.5h16v12H9l-5 4z', follow: 'M2.5 12s3.8-6.2 9.5-6.2 9.5 6.2 9.5 6.2-3.8 6.2-9.5 6.2S2.5 12 2.5 12z M14.5 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0',
  refresh: 'M19 8a7.5 7.5 0 1 0 .3 7 M19 4v4.5h-4.5', search: 'M15.5 15.5l4.5 4.5 M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0',
  palette: 'M12 3a9 9 0 1 0 .8 18c1.2-.1 1.7-1.4.9-2.3l-.8-.9c-.9-1.1-.2-2.8 1.3-2.8h2.1A4.7 4.7 0 0 0 21 10.3C21 6.2 17 3 12 3Z M7.5 10h.35 M10 7h.35 M14 6.8h.35 M17.2 9.5h.35',
  filter: 'M3 7h11 M18 7h3 M14 4.5v5 M3 17h4 M11 17h10 M7 14.5v5',
};
export function Glyph({ name }: { name: keyof typeof icons }) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"
      strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>;
}
