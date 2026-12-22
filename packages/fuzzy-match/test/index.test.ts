import { describe, expect, it } from "vitest";
import {
  FUZZY_MATCH_QUERY_MAX_LENGTH,
  createFuzzyPathIndex,
  fuzzyMatchPaths,
  fuzzyMatchText,
} from "../src/index.js";

describe("fuzzyMatchPaths", () => {
  it("returns the first limited paths for an empty query", () => {
    const paths = ["src/a.ts", "src/b.ts", "src/c.ts"];

    expect(
      fuzzyMatchPaths({
        items: paths,
        query: "",
        getPath: (path) => path,
        limit: 2,
      }).map((match) => match.item),
    ).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("returns no matches for an empty item list", () => {
    expect(
      fuzzyMatchPaths({
        items: [],
        query: "prompt",
        getPath: (path) => path,
        limit: 8,
      }),
    ).toEqual([]);
  });

  it("returns no matches when the limit is zero", () => {
    expect(
      fuzzyMatchPaths({
        items: ["src/a.ts"],
        query: "a",
        getPath: (path) => path,
        limit: 0,
      }),
    ).toEqual([]);
  });

  it("ranks direct filename and path-boundary matches first", () => {
    const paths = [
      "fixtures/generated/prompt-log.ts",
      "apps/app/src/components/promptbox/PromptBox.tsx",
      "apps/app/src/components/promptbox/PromptMentionMenu.tsx",
      "apps/app/src/hooks/usePromptDraftStorage.ts",
    ];

    const matches = fuzzyMatchPaths({
      items: paths,
      query: "prompt",
      getPath: (path) => path,
      limit: 3,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "apps/app/src/components/promptbox/PromptBox.tsx",
      "apps/app/src/components/promptbox/PromptMentionMenu.tsx",
      "fixtures/generated/prompt-log.ts",
    ]);
  });

  it("matches subsequence queries", () => {
    const matches = fuzzyMatchPaths({
      items: [
        "apps/app/src/components/promptbox/PromptBox.tsx",
        "apps/app/src/components/promptbox/PromptMentionMenu.tsx",
      ],
      query: "pmtbx",
      getPath: (path) => path,
      limit: 5,
    });

    expect(matches[0].item).toBe(
      "apps/app/src/components/promptbox/PromptBox.tsx",
    );
    expect(matches[0].positions.length).toBeGreaterThan(0);
  });

  it("supports slash queries when paths use backslash separators", () => {
    const matches = fuzzyMatchPaths({
      items: [
        "apps\\app\\src\\components\\promptbox\\PromptBox.tsx",
        "apps\\app\\src\\views\\PromptBox.tsx",
      ],
      query: "comp/prompt",
      getPath: (path) => path,
      limit: 5,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "apps\\app\\src\\components\\promptbox\\PromptBox.tsx",
    ]);
  });

  it("treats exact directory prefixes as scoped path searches", () => {
    const matches = fuzzyMatchPaths({
      items: [
        "apps/cli/src/commands/guide.ts",
        "plans/c.md",
        "plans/b.md",
        "plans/a.md",
        "apps/cli/src/commands/status.ts",
      ],
      query: "plans/",
      getPath: (path) => path,
      limit: 8,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "plans/a.md",
      "plans/b.md",
      "plans/c.md",
    ]);
  });

  it("ranks files under a matching directory before the slash is typed", () => {
    const paths = [
      "packages/db/test/query-plans.test.ts",
      "packages/workflow-runtime/src/playback.ts",
      "packages/agent-runtime/src/codex/generated/codex-app-server/schema/v2/TurnPlanStep.ts",
      "apps/server/src/services/threads/thread-execution-plan.ts",
      "plans/askuserquestion-option-preview.md",
      "plans/background-command-support.md",
      "plans/environment-branch-display.md",
    ];

    for (const query of ["pl", "pla", "plan", "plans"]) {
      const matches = fuzzyMatchPaths({
        items: paths,
        query,
        getPath: (path) => path,
        limit: 3,
      });

      expect(matches.map((match) => match.item.startsWith("plans/"))).toEqual([
        true,
        true,
        true,
      ]);
    }
  });

  it("scores exact directory-prefix matches above unrelated slash fuzzy matches", () => {
    const exactPrefixMatch = fuzzyMatchPaths({
      items: ["plans/code-quality-follow-ups.md"],
      query: "plans/",
      getPath: (path) => path,
      limit: 1,
    })[0];
    const unrelatedSlashMatch = fuzzyMatchPaths({
      items: ["plans-local/local.pak"],
      query: "plans/",
      getPath: (path) => path,
      limit: 1,
    })[0];

    expect(exactPrefixMatch?.score).toBeGreaterThan(
      unrelatedSlashMatch?.score ?? 0,
    );
  });

  it("fuzzy matches the leaf inside an exact directory prefix", () => {
    const matches = fuzzyMatchPaths({
      items: [
        "plans/code-quality-follow-ups.md",
        "plans/timeline-bundle-unification.md",
        "packages/generated/unification.ts",
      ],
      query: "plans/uni",
      getPath: (path) => path,
      limit: 8,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "plans/timeline-bundle-unification.md",
    ]);
  });

  it("does not treat slash-separated path segments as typo-corrected terms", () => {
    const matches = fuzzyMatchPaths({
      items: [
        "packages/generated/unification.ts",
        "plans/timeline-bundle-unification.md",
        "docs/plans-unification.md",
      ],
      query: "plaxs/uni",
      getPath: (path) => path,
      limit: 8,
    });

    expect(matches.map((match) => match.item)).not.toContain(
      "plans/timeline-bundle-unification.md",
    );
  });

  it("boosts basename matches for the final path segment", () => {
    const matches = fuzzyMatchPaths({
      items: [
        "apps/app/src/components/pickers/EnvironmentPicker.tsx",
        "apps/app/src/views/PromptBox.tsx",
        "apps/app/src/components/promptbox/PromptBox.tsx",
      ],
      query: "app/comp/pmtbx",
      getPath: (path) => path,
      limit: 8,
    });

    expect(matches[0].item).toBe(
      "apps/app/src/components/promptbox/PromptBox.tsx",
    );
  });

  it("ranks the shortest matching leaf for a structured prefix query", () => {
    const matches = fuzzyMatchPaths({
      items: [
        "apps/cli/src/commands/machine-enrollment.test.ts",
        "apps/cli/src/commands/machine-enrollment.ts",
        "apps/cli/src/commands/machine-environment.ts",
        "apps/cli/src/commands/machine.ts",
      ],
      query: "commands/machine",
      getPath: (path) => path,
      limit: 8,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "apps/cli/src/commands/machine.ts",
      "apps/cli/src/commands/machine-enrollment.ts",
      "apps/cli/src/commands/machine-environment.ts",
      "apps/cli/src/commands/machine-enrollment.test.ts",
    ]);
    expect(matches[0].score).toBeGreaterThan(matches[1].score);
  });

  it("prefers the shorter path when structured match scores tie", () => {
    const matches = fuzzyMatchPaths({
      items: ["src/a/extra/file.ts", "src/a/file.ts"],
      query: "src/file",
      getPath: (path) => path,
      limit: 8,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "src/a/file.ts",
      "src/a/extra/file.ts",
    ]);
    expect(matches[0].score).toBe(matches[1].score);
  });

  it("merges exact-prefix and structured path matches", () => {
    const matches = fuzzyMatchPaths({
      items: ["src/test/test/file.ts", "src/test/file.ts", "test/src/file.ts"],
      query: "test/file",
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "test/src/file.ts",
      "src/test/file.ts",
      "src/test/test/file.ts",
    ]);
  });

  it("includes directory-prefix positions when matching a leaf query", () => {
    const matches = fuzzyMatchPaths({
      items: ["src/foo/util-helper.ts"],
      query: "src/util",
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches[0].positions).toEqual([0, 1, 2, 3, 8, 9, 10, 11]);
  });

  it("does not return slash segment matches that require typo correction", () => {
    const matches = fuzzyMatchPaths({
      items: ["plans-foo-bar/file.ts"],
      query: "plnas/file",
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches).toEqual([]);
  });

  it("returns no matches for slash-only queries", () => {
    const matches = fuzzyMatchPaths({
      items: ["src/a.ts", "plans/a.md"],
      query: "///",
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches).toEqual([]);
  });

  it("handles repeated slashes between path query segments", () => {
    const matches = fuzzyMatchPaths({
      items: ["src/foo/util-helper.ts", "src/other/readme.md"],
      query: "src//util",
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches.map((match) => match.item)).toEqual([
      "src/foo/util-helper.ts",
    ]);
  });

  it("matches unicode path queries", () => {
    const matches = fuzzyMatchPaths({
      items: ["docs/café.md", "docs/cafe-notes.md"],
      query: "café",
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches[0].item).toBe("docs/café.md");
  });

  it("rejects overlong queries before running path matching", () => {
    const matches = fuzzyMatchPaths({
      items: ["src/a.ts"],
      query: "a".repeat(FUZZY_MATCH_QUERY_MAX_LENGTH + 1),
      getPath: (path) => path,
      limit: 10,
    });

    expect(matches).toEqual([]);
  });
});

interface ThreadSearchFixture {
  id: string;
  title: string;
}

function getThreadSearchText(thread: ThreadSearchFixture): string {
  return thread.title;
}

function getThreadSearchAliases(
  thread: ThreadSearchFixture,
): readonly string[] {
  return [thread.id];
}

describe("fuzzyMatchText", () => {
  it("returns the first limited items for an empty query", () => {
    const items = ["Alpha", "Beta", "Gamma"];

    expect(
      fuzzyMatchText({
        items,
        query: "",
        getText: (item) => item,
        limit: 2,
      }).map((match) => match.item),
    ).toEqual(["Alpha", "Beta"]);
  });

  it("normalizes outer whitespace while preserving internal spacing", () => {
    const items = ["New thread", "New  thread", "Next thread"];

    expect(
      fuzzyMatchText({
        items,
        query: "  new  thread  ",
        getText: (item) => item,
        limit: items.length,
      }).map((match) => match.item),
    ).toEqual(["New  thread"]);
    expect(
      fuzzyMatchText({
        items,
        query: "  ",
        getText: (item) => item,
        limit: 2,
      }).map((match) => match.item),
    ).toEqual(["New thread", "New  thread"]);
  });

  it("matches non-contiguous title queries", () => {
    const threads: ThreadSearchFixture[] = [
      { id: "thr_research", title: "Research notes" },
      { id: "thr_prompt", title: "Prompt mention improvements" },
      { id: "thr_release", title: "Release checklist" },
    ];

    const matches = fuzzyMatchText({
      items: threads,
      query: "pmi",
      getText: getThreadSearchText,
      getAliases: getThreadSearchAliases,
      limit: 3,
    });

    expect(matches.map((match) => match.item.id)).toEqual(["thr_prompt"]);
    expect(matches[0].positions.length).toBeGreaterThan(0);
  });

  it("matches case-insensitively regardless of query casing", () => {
    const items = ["atlas-web", "Beacon API"];

    expect(
      fuzzyMatchText({
        items,
        query: "AW",
        getText: (item) => item,
        limit: items.length,
      }).map((match) => match.item),
    ).toEqual(["atlas-web"]);
    expect(
      fuzzyMatchText({
        items,
        query: "beacon api",
        getText: (item) => item,
        limit: items.length,
      }).map((match) => match.item),
    ).toEqual(["Beacon API"]);
  });

  it("matches secondary text values such as ids", () => {
    const threads: ThreadSearchFixture[] = [
      { id: "thr_alpha", title: "Design review" },
      { id: "thr_beta", title: "Implementation plan" },
    ];

    expect(
      fuzzyMatchText({
        items: threads,
        query: "beta",
        getText: getThreadSearchText,
        getAliases: getThreadSearchAliases,
        limit: 3,
      }).map((match) => match.item.id),
    ).toEqual(["thr_beta"]);
  });

  it("ranks primary text matches ahead of stronger alias matches", () => {
    const models = [
      {
        id: "openrouter/nvidia/nemotron-3-ultra-550b-a55b",
        label: "NVIDIA: Nemotron 3 Ultra",
      },
      {
        id: "openai/gpt-5.5",
        label: "GPT-5.5",
      },
    ];

    expect(
      fuzzyMatchText({
        items: models,
        query: "55",
        getText: (model) => model.label,
        getAliases: (model) => [model.id],
        limit: models.length,
      }).map((match) => match.item.label),
    ).toEqual(["GPT-5.5", "NVIDIA: Nemotron 3 Ultra"]);
  });

  it("keeps deterministic ordering for equal text matches", () => {
    const threads: ThreadSearchFixture[] = [
      { id: "thr_b", title: "Shared title" },
      { id: "thr_a", title: "Shared title" },
    ];

    expect(
      fuzzyMatchText({
        items: threads,
        query: "shared",
        getText: getThreadSearchText,
        getAliases: getThreadSearchAliases,
        limit: 3,
      }).map((match) => match.item.id),
    ).toEqual(["thr_b", "thr_a"]);
  });

  it("returns no matches when the query is too long", () => {
    expect(
      fuzzyMatchText({
        items: ["Alpha"],
        query: "a".repeat(FUZZY_MATCH_QUERY_MAX_LENGTH + 1),
        getText: (item) => item,
        limit: 3,
      }),
    ).toEqual([]);
  });
});

describe("createFuzzyPathIndex", () => {
  it("retains the original scores, casing and highlight offsets across successive searches", () => {
    const paths = [
      "z/école/Éditer.ts",
      "z/école/Éditer.ts",
      "z/École/Éditer.ts",
      "z/日本/東京.ts",
      "C:\\src\\😀.md",
      "a/abc/ab/bc/file.js",
      "a/long/long/x.ts",
    ];
    let reads = 0;
    const index = createFuzzyPathIndex(paths, (path) => {
      reads += 1;
      return path;
    });
    expect(index.find("ec/É", 80)).toEqual([
      { item: paths[2], score: 2055112, positions: [2, 3, 8] },
      { item: paths[0], score: 2055112, positions: [2, 3, 8] },
      { item: paths[1], score: 2055112, positions: [2, 3, 9] },
    ]);
    expect(index.find("É/É", 80)).toEqual([
      { item: paths[2], score: 2055088, positions: [2, 8] },
    ]);
    expect(index.find("日/東", 1)).toEqual([
      { item: paths[3], score: 2055092, positions: [2, 5] },
    ]);
    expect(index.find("src\\😀", 1)).toEqual([
      { item: paths[4], score: 2055189, positions: [3, 4, 5, 7, 8] },
    ]);
    expect(index.find("abc/bc", 1)).toEqual([
      { item: paths[5], score: 2000136, positions: [2, 3, 4, 9, 10] },
    ]);
    expect(index.find("lo/x", 1)).toEqual([
      { item: paths[6], score: 2050117, positions: [2, 3, 12] },
    ]);
    expect(reads).toBe(paths.length);
  });

  it("deduplicates before cutting off lower ranks and leaves the empty-query walk order intact", () => {
    const paths = ["src/a.ts", "src\\a.ts", "src/b.ts", "zzsrc.ts"];
    const index = createFuzzyPathIndex(paths, (path) => path);
    expect(index.find("", 2).map((hit) => hit.item)).toEqual(paths.slice(0, 2));
    expect(index.find("src", 2).map((hit) => hit.item)).toEqual([paths[0], paths[2]]);
    expect(index.find("src", 3).map((hit) => hit.item)).toEqual([paths[0], paths[2], paths[3]]);
    expect(index.find("src/", 3).map((hit) => hit.item)).toEqual([paths[0], paths[2]]);
    expect(index.find("s/a", 1)).toEqual(index.find("s/a", 80).slice(0, 1));
    expect(index.find("a", 0)).toEqual([]);
    expect(index.find("/".repeat(2), 1)).toEqual([]);
    expect(index.find("a".repeat(257), 1)).toEqual([]);
  });

  it("does not prune plain matches on paths with an unusually large repetition bonus", () => {
    const repeated = "ab".repeat(2200);
    const index = createFuzzyPathIndex(["ab/test", repeated], (path) => path);
    expect(index.find("ab", 1)[0]?.item).toBe(repeated);
  });
});
