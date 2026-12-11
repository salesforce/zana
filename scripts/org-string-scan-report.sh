#!/usr/bin/env bash
# Posts the required check "Org string scan (required)" for a commit as a check run.
# Run by .github/workflows/org-string-scan-fork.yml with a GitHub App token (GH_TOKEN), so the
# ruleset can pin the check to that App. Reads RESULT (success, else failure), HEAD_SHA and
# GITHUB_REPOSITORY from the environment. Never prints scanner output.
set -eu
: "${GH_TOKEN:?no App token; refusing to leave the PR without a result}"
[[ "${HEAD_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || { echo "HEAD_SHA is not a full commit sha" >&2; exit 1; }
case "${RESULT:-}" in
  success) conclusion=success; summary="No org strings found" ;;
  *) conclusion=failure; summary="Org string scan failed; run pnpm scan:org:push locally" ;;
esac
gh api "repos/${GITHUB_REPOSITORY}/check-runs" \
  -f name="Org string scan (required)" -f head_sha="${HEAD_SHA}" \
  -f status=completed -f conclusion="${conclusion}" \
  -f "output[title]=Org string scan" -f "output[summary]=${summary}" >/dev/null
echo "reported ${conclusion}"
[ "${conclusion}" = success ]
