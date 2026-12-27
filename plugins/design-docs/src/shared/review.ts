// Suggestions travel as ordinary anchored Markdown comments, including on
// older peers. Only an explicit reviewer action can change the source.
export function replacement(body: string): string | null {
  const match = /(?:^|\n)```suggestion\r?\n([\s\S]*?)\r?\n```\s*$/.exec(body);
  return match && !match[1].includes('```') ? match[1] : null;
}

export interface Checkpoint {
  id: number;
  title: string;
  createdAt: number;
  revision: number;
  files: number;
}

export interface ReviewInfo {
  checkpoints: Checkpoint[];
  approval: { revision: number; current: boolean } | null;
}
