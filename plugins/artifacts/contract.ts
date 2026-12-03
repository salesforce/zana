export const MAX_ARTIFACT_BYTES = 1024 * 1024;
export const SUPPORTED_EXTENSIONS = ['html', 'htm', 'md', 'markdown'];

export type ArtifactFormat = 'html' | 'md';

export interface ArtifactSummary {
  id: string;
  title: string;
  format: ArtifactFormat;
  latestVersion: number;
  updatedAt: number;
}

export interface ArtifactContent extends ArtifactSummary {
  version: number;
  content: string;
}

export function artifactFormat(path: string): ArtifactFormat {
  if (/\.html?$/i.test(path)) return 'html';
  if (/\.(?:md|markdown)$/i.test(path)) return 'md';
  throw new Error('Choose an HTML or Markdown file');
}

export function artifactTitle(path: string): string {
  return (path.split(/[\\/]/).at(-1) ?? '').replace(/\.[^.]+$/, '').trim().slice(0, 160) || 'Untitled artifact';
}
