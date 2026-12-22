import { Fzf } from "fzf";
import type { FzfResultItem, Selector, Tiebreaker } from "fzf";

type FuzzyPathGetter<T> = (item: T) => string;
type FuzzyTextGetter<T> = (item: T) => string;
type FuzzyTextAliasesGetter<T> = (item: T) => readonly string[];

interface FuzzyMatch<T> {
  item: T;
  score: number;
  positions: number[];
}

interface FuzzyMatchPathsArgs<T> {
  items: readonly T[];
  query: string;
  getPath: FuzzyPathGetter<T>;
  limit: number;
}

interface FuzzyMatchTextArgs<T> {
  items: readonly T[];
  query: string;
  getText: FuzzyTextGetter<T>;
  getAliases?: FuzzyTextAliasesGetter<T>;
  limit: number;
}

interface RankedPathMatch<T> {
  item: T;
  path: string;
  positions: number[];
  score: number;
  start: number;
}

interface NormalizedPathItem<T> {
  item: T;
  path: string;
  segments: PathSegment[];
}

interface NormalizedTextCandidate<T> {
  item: T;
  itemIndex: number;
  text: string;
  textIndex: number;
  isAlias: boolean;
}

interface RankedTextMatch<T> {
  item: T;
  itemIndex: number;
  text: string;
  textIndex: number;
  positions: number[];
  score: number;
  start: number;
}

interface PathQueryParts {
  directoryPrefix: string;
  leafQuery: string;
}

interface PathSegment {
  text: string;
  start: number;
  isFileName: boolean;
}

interface PathSegmentCandidate {
  segment: PathSegment;
  segmentIndex: number;
}

interface PathSegmentMatch extends PathSegmentCandidate {
  positions: number[];
  score: number;
  start: number;
}

interface ComparableValues {
  query: string;
  value: string;
}

export const FUZZY_MATCH_QUERY_MAX_LENGTH = 256;

const STRUCTURED_QUERY_SEGMENT_MAX_COUNT = 8;
const IMPLICIT_DIRECTORY_QUERY_MIN_LENGTH = 2;

enum PathIntentRank {
  PlainFzf = 0,
  DirectorySegmentPrefix = 1,
  StructuredPath = 2,
  ExactDirectoryPrefix = 3,
}

const PATH_INTENT_SCORE = {
  rankUnit: 1_000_000,
  directorySegmentExact: 30_000,
  directorySegmentPrefix: 25_000,
  rootDirectorySegment: 5_000,
  consecutiveSegment: 5_000,
  leafSegment: 50_000,
};

const PATH_RELEVANCE_SCORE = {
  baseNameContains: 10_000,
  baseNameSubsequence: 5_000,
  pathContains: 1_000,
  repeatedPathHit: 500,
};

const TEXT_RELEVANCE_SCORE = {
  exact: 20_000,
  prefix: 15_000,
  contains: 10_000,
  subsequence: 5_000,
};

const PRIMARY_TEXT_SCORE = 1_000_000;

function byPathStartAsc<T>(
  left: FzfResultItem<T>,
  right: FzfResultItem<T>,
): number {
  return left.start - right.start;
}

function byPathLengthAsc<T>(
  left: FzfResultItem<T>,
  right: FzfResultItem<T>,
  selector: Selector<T>,
): number {
  return selector(left.item).length - selector(right.item).length;
}

function isPresent<T>(value: T | null): value is T {
  return value !== null;
}

function getBaseName(path: string): string {
  const separatorIndex = path.lastIndexOf("/");
  if (separatorIndex === -1) {
    return path;
  }
  return path.slice(separatorIndex + 1);
}

function getPathQueryParts(query: string): PathQueryParts {
  const lastSlashIndex = query.lastIndexOf("/");
  return {
    directoryPrefix: query.slice(0, lastSlashIndex + 1),
    leafQuery: query.slice(lastSlashIndex + 1),
  };
}

function getComparableValues(query: string, value: string): ComparableValues {
  if (query !== query.toLowerCase()) {
    return { query, value };
  }
  return { query, value: value.toLowerCase() };
}

function getCaseInsensitiveComparableValues(
  query: string,
  value: string,
): ComparableValues {
  return {
    query: query.toLowerCase(),
    value: value.toLowerCase(),
  };
}

function startsWithQueryCase(value: string, query: string): boolean {
  const comparable = getComparableValues(query, value);
  return comparable.value.startsWith(comparable.query);
}

function isSubsequence(query: string, value: string): boolean {
  let queryIndex = 0;
  for (const char of value) {
    if (char === query[queryIndex]) {
      queryIndex += 1;
    }
    if (queryIndex === query.length) {
      return true;
    }
  }
  return query.length === 0;
}

function countOccurrences(value: string, query: string): number {
  if (!query) {
    return 0;
  }

  let count = 0;
  let startIndex = 0;
  for (;;) {
    const foundIndex = value.indexOf(query, startIndex);
    if (foundIndex === -1) {
      return count;
    }
    count += 1;
    startIndex = foundIndex + query.length;
  }
}

function getPathRelevanceBonus(path: string, query: string): number {
  const comparable = getComparableValues(query, path);
  const baseName = getBaseName(comparable.value);

  let bonus = 0;
  if (baseName.includes(comparable.query)) {
    bonus += PATH_RELEVANCE_SCORE.baseNameContains;
  }
  if (isSubsequence(comparable.query, baseName)) {
    bonus += PATH_RELEVANCE_SCORE.baseNameSubsequence;
  }
  if (comparable.value.includes(comparable.query)) {
    bonus += PATH_RELEVANCE_SCORE.pathContains;
  }

  return (
    bonus +
    countOccurrences(comparable.value, comparable.query) *
      PATH_RELEVANCE_SCORE.repeatedPathHit
  );
}

function getRankedScore(rank: PathIntentRank, score: number): number {
  return rank * PATH_INTENT_SCORE.rankUnit + score;
}

function compareRankedMatches<T>(
  left: RankedPathMatch<T>,
  right: RankedPathMatch<T>,
): number {
  if (left.score !== right.score) {
    return right.score - left.score;
  }
  if (left.start !== right.start) {
    return left.start - right.start;
  }
  if (left.path.length !== right.path.length) {
    return left.path.length - right.path.length;
  }
  if (left.path < right.path) {
    return -1;
  }
  if (left.path > right.path) {
    return 1;
  }
  return 0;
}

function splitPathSegments(path: string): PathSegment[] {
  const segmentNames = path.split("/");
  let start = 0;
  return segmentNames.map((text, index) => {
    const segment = {
      text,
      start,
      isFileName: index === segmentNames.length - 1,
    };
    start += text.length + 1;
    return segment;
  });
}

function getPrefixPositions(length: number): number[] {
  return Array.from({ length }, (_, index) => index);
}

function mergePositions(left: number[], right: number[]): number[] {
  return [...new Set([...left, ...right])].sort((a, b) => a - b);
}

type SegmentScores = Map<string, FzfResultItem<string>>;

// A segment's Fzf score is independent of the path containing it. A query
// scores each distinct segment once, even in a tree with thousands of siblings.
function getPathSegmentMatch(
  scores: SegmentScores,
  parts: readonly PathSegment[],
  first: number,
  skipFileName: boolean,
): PathSegmentMatch | null {
  let best: FzfResultItem<string> | undefined;
  let segmentIndex = -1;
  for (let i = first; i < parts.length; i += 1) {
    const part = parts[i];
    if (skipFileName && part.isFileName) continue;
    const hit = scores.get(part.text);
    // Same tie-breakers as the path-local matcher: start, length, input order.
    if (hit && (!best || hit.score > best.score ||
      (hit.score === best.score && (hit.start < best.start ||
        (hit.start === best.start && hit.item.length < best.item.length))))) {
      best = hit;
      segmentIndex = i;
    }
  }
  if (!best) return null;
  const segment = parts[segmentIndex];
  return {
    segment, segmentIndex,
    positions: [...best.positions].map((position) => segment.start + position),
    score: best.score,
    start: segment.start + best.start,
  };
}

function getDirectorySegmentPrefixPathMatch<T>(
  item: NormalizedPathItem<T>,
  query: string,
): RankedPathMatch<T> | null {
  if (query.length < IMPLICIT_DIRECTORY_QUERY_MIN_LENGTH) {
    return null;
  }

  let bestMatch: PathSegmentMatch | null = null;
  for (const [segmentIndex, segment] of item.segments.entries()) {
    if (segment.isFileName) {
      continue;
    }
    const comparable = getComparableValues(query, segment.text);
    let score: number;
    if (comparable.value === comparable.query) {
      score = PATH_INTENT_SCORE.directorySegmentExact;
    } else if (comparable.value.startsWith(comparable.query)) {
      score =
        PATH_INTENT_SCORE.directorySegmentPrefix -
        Math.max(segment.text.length - query.length, 0);
    } else {
      continue;
    }

    if (segment.start === 0) {
      score += PATH_INTENT_SCORE.rootDirectorySegment;
    }

    const match: PathSegmentMatch = {
      segment,
      segmentIndex,
      positions: Array.from(
        { length: query.length },
        (_, index) => segment.start + index,
      ),
      score,
      start: segment.start,
    };
    if (!bestMatch || comparePathSegmentMatches(match, bestMatch) < 0) {
      bestMatch = match;
    }
  }

  if (!bestMatch) {
    return null;
  }

  return {
    item: item.item,
    path: item.path,
    positions: bestMatch.positions,
    score: getRankedScore(
      PathIntentRank.DirectorySegmentPrefix,
      bestMatch.score,
    ),
    start: bestMatch.start,
  };
}

function comparePathSegmentMatches(
  left: PathSegmentMatch,
  right: PathSegmentMatch,
): number {
  if (left.score !== right.score) {
    return right.score - left.score;
  }
  return left.start - right.start;
}

function getExactDirectoryPrefixPathMatch<T>(
  item: NormalizedPathItem<T>,
  queryParts: PathQueryParts,
): RankedPathMatch<T> | null {
  if (
    !queryParts.directoryPrefix ||
    !startsWithQueryCase(item.path, queryParts.directoryPrefix)
  ) {
    return null;
  }

  const prefixPositions = getPrefixPositions(queryParts.directoryPrefix.length);
  if (!queryParts.leafQuery) {
    return {
      item: item.item,
      path: item.path,
      positions: prefixPositions,
      score: getRankedScore(PathIntentRank.ExactDirectoryPrefix, 0),
      start: 0,
    };
  }

  const tail = item.path.slice(queryParts.directoryPrefix.length);
  const matcher = new Fzf([tail], {
    casing: "smart-case",
    forward: true,
    tiebreakers: [byPathStartAsc, byPathLengthAsc],
  });
  const tailMatches: FzfResultItem<string>[] = matcher.find(
    queryParts.leafQuery,
  );
  const tailMatch = tailMatches[0];
  if (!tailMatch) {
    return null;
  }

  return {
    item: item.item,
    path: item.path,
    positions: mergePositions(
      prefixPositions,
      [...tailMatch.positions].map(
        (position) => queryParts.directoryPrefix.length + position,
      ),
    ),
    score: getRankedScore(
      PathIntentRank.ExactDirectoryPrefix,
      tailMatch.score + getPathRelevanceBonus(tail, queryParts.leafQuery),
    ),
    start: 0,
  };
}

function getStructuredPathMatch<T>(
  item: NormalizedPathItem<T>,
  scores: readonly SegmentScores[],
  trailingSlash: boolean,
  leafQuery: string,
): RankedPathMatch<T> | null {
  const pathSegments = item.segments;

  const positions: number[] = [];
  let score = 0;
  let firstMatchStart: number | null = null;
  let nextSegmentIndex = 0;

  for (
    let querySegmentIndex = 0;
    querySegmentIndex < scores.length;
    querySegmentIndex += 1
  ) {
    const segmentMatch = getPathSegmentMatch(
      scores[querySegmentIndex],
      pathSegments,
      nextSegmentIndex,
      trailingSlash && querySegmentIndex === scores.length - 1,
    );
    if (!segmentMatch) {
      return null;
    }

    positions.push(...segmentMatch.positions);
    firstMatchStart =
      firstMatchStart === null
        ? segmentMatch.start
        : Math.min(firstMatchStart, segmentMatch.start);
    score += segmentMatch.score;
    if (segmentMatch.segmentIndex === nextSegmentIndex) {
      score += PATH_INTENT_SCORE.consecutiveSegment;
    }
    nextSegmentIndex = segmentMatch.segmentIndex + 1;
  }

  const leafSegment = pathSegments[pathSegments.length - 1];
  const leafMatch = scores[scores.length - 1].get(leafSegment.text);
  if (leafMatch) {
    score +=
      PATH_INTENT_SCORE.leafSegment +
      leafMatch.score -
      Math.max(leafSegment.text.length - leafQuery.length, 0);
  }

  return {
    item: item.item,
    path: item.path,
    positions: [...new Set(positions)].sort((left, right) => left - right),
    score: getRankedScore(PathIntentRank.StructuredPath, score),
    start: firstMatchStart ?? 0,
  };
}

function getExactDirectoryPrefixPathMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  query: string,
): RankedPathMatch<T>[] {
  const queryParts = getPathQueryParts(query);
  return items
    .map((item) => getExactDirectoryPrefixPathMatch(item, queryParts))
    .filter(isPresent);
}

function getStructuredPathMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  query: string,
  matcher: Fzf<string[]>,
): RankedPathMatch<T>[] {
  const parts = query.split("/").filter(Boolean);
  if (!parts.length || parts.length > STRUCTURED_QUERY_SEGMENT_MAX_COUNT) return [];

  const tables = new Map<string, SegmentScores>();
  const scores = parts.map((part) => {
    let table = tables.get(part);
    if (!table) {
      table = new Map(matcher.find(part).map((hit: FzfResultItem<string>) => [hit.item, hit]));
      tables.set(part, table);
    }
    return table;
  });
  const trailingSlash = query.endsWith("/");
  const leafQuery = parts[parts.length - 1];
  return items
    .map((item) => getStructuredPathMatch(item, scores, trailingSlash, leafQuery))
    .filter(isPresent);
}

function getDirectorySegmentPrefixPathMatches<T>(
  items: readonly NormalizedPathItem<T>[],
  query: string,
): RankedPathMatch<T>[] {
  return items
    .map((item) => getDirectorySegmentPrefixPathMatch(item, query))
    .filter(isPresent);
}

function isOnlyPathSeparators(query: string): boolean {
  return query.length > 0 && query.split("/").every((segment) => !segment);
}

function rankPlainQueryMatches<T>(
  matcher: Fzf<NormalizedPathItem<T>[]>,
  query: string,
): RankedPathMatch<T>[] {
  const matches: FzfResultItem<NormalizedPathItem<T>>[] = matcher.find(query);

  return matches
    .map((match) => ({
      item: match.item.item,
      path: match.item.path,
      positions: [...match.positions].sort((left, right) => left - right),
      score:
        getRankedScore(PathIntentRank.PlainFzf, match.score) +
        getPathRelevanceBonus(match.item.path, query),
      start: match.start,
    }));
}

/** Prepare one immutable file listing for successive keystrokes. */
export function createFuzzyPathIndex<T>(
  files: readonly T[],
  getPath: FuzzyPathGetter<T>,
): { find(query: string, limit: number): FuzzyMatch<T>[] } {
  const unique = new Set<string>();
  const items: NormalizedPathItem<T>[] = [];
  const names = new Set<string>();
  let boundedPaths = true;
  for (const item of files) {
    const path = getPath(item).replaceAll("\\", "/");
    // mergeRankedMatches keeps the first item for identical normalized paths.
    if (unique.has(path)) continue;
    unique.add(path);
    const segments = splitPathSegments(path);
    items.push({ item, path, segments });
    for (const segment of segments) names.add(segment.text);
    if (path.length > 1024 || path.toLowerCase().length > 1024) boundedPaths = false;
  }

  // Sorting is done once after combining the intent ranks. Fzf's per-segment
  // tiebreakers are applied locally by getPathSegmentMatch.
  let plain: Fzf<NormalizedPathItem<T>[]> | undefined;
  let segmentMatcher: Fzf<string[]> | undefined;
  function rank(query: string, limit: number): RankedPathMatch<T>[] {
    const slash = query.includes("/");
    const exact = slash ? getExactDirectoryPrefixPathMatches(items, query) : [];
    // Structured scores cannot catch an exact prefix: at most eight
    // consecutive bonuses, one leaf bonus and two passes over <= 256 query
    // characters. The gap between intent ranks is one million points.
    if (exact.length && (query.endsWith("/") || exact.length >= limit)) {
      return exact.sort(compareRankedMatches);
    }

    const preferred = slash
      ? getStructuredPathMatches(items, query, segmentMatcher ??= new Fzf([...names], { sort: false }))
      : getDirectorySegmentPrefixPathMatches(items, query);
    if (exact.length) return mergeRankedMatches(exact.concat(preferred));

    // A plain match on <= 1024 code units cannot reach rank 1, even
    // with one 500-point bonus per code unit and 32 per query character.
    // Long inputs can cross this boundary, so still compare both ranks there.
    if (boundedPaths && preferred.length >= limit &&
        preferred.every((hit) => hit.score >= PATH_INTENT_SCORE.rankUnit)) {
      return preferred.sort(compareRankedMatches);
    }
    plain ??= new Fzf(items, {
      selector: (item: NormalizedPathItem<T>) => item.path,
      sort: false,
    });
    return mergeRankedMatches(rankPlainQueryMatches(plain, query).concat(preferred));
  }

  return {
    find(query, limit) {
      if (limit <= 0 || query.length > FUZZY_MATCH_QUERY_MAX_LENGTH) return [];
      if (!query) return files.slice(0, limit).map((item) => ({ item, score: 0, positions: [] }));
      const normalized = query.replaceAll("\\", "/");
      if (isOnlyPathSeparators(normalized)) return [];
      return rankedMatchesToFuzzyMatches(rank(normalized, limit), limit);
    },
  };
}

function mergeRankedMatches<T>(
  matches: readonly RankedPathMatch<T>[],
): RankedPathMatch<T>[] {
  const matchesByPath = new Map<string, RankedPathMatch<T>>();

  for (const match of matches) {
    const existing = matchesByPath.get(match.path);
    if (!existing || compareRankedMatches(match, existing) < 0) {
      matchesByPath.set(match.path, match);
    }
  }

  return [...matchesByPath.values()].sort(compareRankedMatches);
}

function rankedMatchesToFuzzyMatches<T>(
  matches: readonly FuzzyMatch<T>[],
  limit: number,
): FuzzyMatch<T>[] {
  return matches.slice(0, limit).map((match) => ({
    item: match.item,
    score: match.score,
    positions: match.positions,
  }));
}

function getTextRelevanceBonus(text: string, query: string): number {
  const comparable = getCaseInsensitiveComparableValues(query, text);

  if (comparable.value === comparable.query) {
    return TEXT_RELEVANCE_SCORE.exact;
  }
  if (comparable.value.startsWith(comparable.query)) {
    return TEXT_RELEVANCE_SCORE.prefix;
  }
  if (comparable.value.includes(comparable.query)) {
    return TEXT_RELEVANCE_SCORE.contains;
  }
  if (isSubsequence(comparable.query, comparable.value)) {
    return TEXT_RELEVANCE_SCORE.subsequence;
  }

  return 0;
}

function getTextCandidates<T>(
  items: readonly T[],
  getText: FuzzyTextGetter<T>,
  getAliases: FuzzyTextAliasesGetter<T> | undefined,
): NormalizedTextCandidate<T>[] {
  const candidates: NormalizedTextCandidate<T>[] = [];
  let itemIndex = 0;
  for (const item of items) {
    const text = getText(item);
    if (text.length > 0) {
      candidates.push({
        item,
        itemIndex,
        text,
        textIndex: 0,
        isAlias: false,
      });
    }
    const aliases = getAliases?.(item) ?? [];
    let aliasIndex = 0;
    for (const alias of aliases) {
      if (alias.length > 0) {
        candidates.push({
          item,
          itemIndex,
          text: alias,
          textIndex: aliasIndex + 1,
          isAlias: true,
        });
      }
      aliasIndex += 1;
    }
    itemIndex += 1;
  }
  return candidates;
}

function compareRankedTextMatches<T>(
  left: RankedTextMatch<T>,
  right: RankedTextMatch<T>,
): number {
  if (left.score !== right.score) {
    return right.score - left.score;
  }
  if (left.start !== right.start) {
    return left.start - right.start;
  }
  if (left.textIndex !== right.textIndex) {
    return left.textIndex - right.textIndex;
  }
  if (left.text.length !== right.text.length) {
    return left.text.length - right.text.length;
  }
  if (left.text < right.text) {
    return -1;
  }
  if (left.text > right.text) {
    return 1;
  }
  return left.itemIndex - right.itemIndex;
}

function rankTextQueryMatches<T>(
  candidates: readonly NormalizedTextCandidate<T>[],
  query: string,
): RankedTextMatch<T>[] {
  const tiebreakers: Tiebreaker<NormalizedTextCandidate<T>>[] = [
    byPathStartAsc,
    byPathLengthAsc,
  ];
  const matcher = new Fzf<readonly NormalizedTextCandidate<T>[]>(candidates, {
    selector: (candidate: NormalizedTextCandidate<T>) => candidate.text,
    casing: "case-insensitive",
    forward: true,
    tiebreakers,
  });

  const matches: FzfResultItem<NormalizedTextCandidate<T>>[] =
    matcher.find(query);

  return matches
    .map((match) => ({
      item: match.item.item,
      itemIndex: match.item.itemIndex,
      text: match.item.text,
      textIndex: match.item.textIndex,
      positions: [...match.positions].sort((left, right) => left - right),
      score:
        match.score +
        getTextRelevanceBonus(match.item.text, query) +
        (match.item.isAlias ? 0 : PRIMARY_TEXT_SCORE),
      start: match.start,
    }))
    .sort(compareRankedTextMatches);
}

function mergeRankedTextMatches<T>(
  matches: readonly RankedTextMatch<T>[],
): RankedTextMatch<T>[] {
  const matchesByItemIndex = new Map<number, RankedTextMatch<T>>();

  for (const match of matches) {
    const existing = matchesByItemIndex.get(match.itemIndex);
    if (!existing || compareRankedTextMatches(match, existing) < 0) {
      matchesByItemIndex.set(match.itemIndex, match);
    }
  }

  return [...matchesByItemIndex.values()].sort(compareRankedTextMatches);
}

export function fuzzyMatchPaths<T>(
  args: FuzzyMatchPathsArgs<T>,
): FuzzyMatch<T>[] {
  if (args.limit <= 0) {
    return [];
  }

  if (!args.query) {
    return args.items.slice(0, args.limit).map((item) => ({
      item,
      score: 0,
      positions: [],
    }));
  }

  if (args.query.length > FUZZY_MATCH_QUERY_MAX_LENGTH) {
    return [];
  }

  return createFuzzyPathIndex(args.items, args.getPath).find(args.query, args.limit);
}

export function fuzzyMatchText<T>(
  args: FuzzyMatchTextArgs<T>,
): FuzzyMatch<T>[] {
  if (args.limit <= 0) {
    return [];
  }

  const query = args.query.trim();
  if (!query) {
    return args.items.slice(0, args.limit).map((item) => ({
      item,
      score: 0,
      positions: [],
    }));
  }

  if (query.length > FUZZY_MATCH_QUERY_MAX_LENGTH) {
    return [];
  }

  return rankedMatchesToFuzzyMatches(
    mergeRankedTextMatches(
      rankTextQueryMatches(
        getTextCandidates(args.items, args.getText, args.getAliases),
        query,
      ),
    ),
    args.limit,
  );
}

export { typoDistance, typoMaxEdits } from "./typo.js";
