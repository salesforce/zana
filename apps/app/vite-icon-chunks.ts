// Every Lucide icon is a dynamic entry for plugin-provided names. Keep the
// bootstrap icons separate, then group icons also imported by application
// code. The rest stay lazy in small batches instead of one file per glyph.
const icons = {
  test: /[\\/]lucide-react[\\/]dist[\\/]esm[\\/]icons[\\/][^\\/]+\.mjs$/,
  includeDependenciesRecursively: false
};

export const iconChunks = {
  groups: [
    { ...icons, name: 'icons-entry', tags: ['$initial' as const] },
    { ...icons, name: 'icons-shared', minShareCount: 2 },
    { ...icons, name: 'icons-lazy', maxSize: 32 * 1024 }
  ]
};
