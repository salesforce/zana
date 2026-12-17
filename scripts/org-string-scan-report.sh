#!/usr/bin/env bash
# Posts a check run for a commit, named CHECK_NAME (default "Org string scan (required)"). The only
# caller sets "Org string scan (fork result)". EXTERNAL_ID, when set, is stored on the check run so the
# required job can tell this attempt's result from an earlier one on the same commit.
# Run by .github/workflows/org-string-scan-fork.yml with the workflow token (GH_TOKEN, checks:
# write). Reads RESULT (success, else failure), HEAD_SHA and GITHUB_REPOSITORY from the
# environment. Never prints scanner output.
set -eu
check_name="${CHECK_NAME:-Org string scan (required)}"
external_id="${EXTERNAL_ID:-}"
: "${GH_TOKEN:?no token; refusing to leave the PR without a result}"
[[ "${HEAD_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || { echo "HEAD_SHA is not a full commit sha" >&2; exit 1; }
case "${RESULT:-}" in
  success) conclusion=success; summary="No org strings found" ;;
  *) conclusion=failure; summary="Org string scan failed; run pnpm scan:org:push locally" ;;
esac
post() {
  gh api "repos/${GITHUB_REPOSITORY}/check-runs" \
    -f name="${check_name}" -f head_sha="${HEAD_SHA}" \
    ${external_id:+-f external_id="${external_id}"} \
    -f status=completed -f conclusion="${conclusion}" \
    -f "output[title]=Org string scan" -f "output[summary]=${summary}" >/dev/null
}

post
echo "reported ${conclusion}"
[ "${conclusion}" = success ]
