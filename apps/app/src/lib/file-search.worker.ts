import { createFuzzyPathIndex } from '@zana-ai/zcc-fuzzy-match';

export interface FileSearchRequest {
  id: number;
  paths?: string[];
  query: string;
  limit: number;
}
export interface FileSearchReply {
  id: number;
  hits: { item: number; positions: number[] }[];
}

// Only relative names need to cross this boundary. The renderer resolves each
// returned index against exactly the snapshot associated with its request.
let index: ReturnType<typeof createFuzzyPathIndex<number>>;
self.onmessage = ({ data }: MessageEvent<FileSearchRequest>) => {
  const { paths, id, query, limit } = data;
  if (paths) {
    index = createFuzzyPathIndex(paths.map((_, i) => i), (i) => paths[i]);
  }
  self.postMessage({ id, hits: index.find(query, limit) } satisfies FileSearchReply);
};
