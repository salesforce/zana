#!/usr/bin/env bash
# Posts the required check "Org string scan (required)" for a commit as a check run.
# Run by .github/workflows/org-string-scan-fork.yml with the workflow token (GH_TOKEN, checks:
# write). Reads RESULT (success, else failure), HEAD_SHA and GITHUB_REPOSITORY from the
# environment. Never prints scanner output.
set -eu
: "${GH_TOKEN:?no token; refusing to leave the PR without a result}"
[[ "${HEAD_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || { echo "HEAD_SHA is not a full commit sha" >&2; exit 1; }
case "${RESULT:-}" in
  success) conclusion=success; summary="No org strings found" ;;
  *) conclusion=failure; summary="Org string scan failed; run pnpm scan:org:push locally" ;;
esac
post() {
  gh api "repos/${GITHUB_REPOSITORY}/check-runs" \
    -f name="Org string scan (required)" -f head_sha="${HEAD_SHA}" \
    -f status=completed -f conclusion="${conclusion}" \
    -f "output[title]=Org string scan" -f "output[summary]=${summary}" >/dev/null
}

# Prints "ok" when every open PR whose head is HEAD_SHA counts the check as required with the
# conclusion just posted, else "missing". A check run can exist on the commit yet not be counted
# by the merge box (seen on fork PR #1168: posted 43 s after the push, never registered until
# the scan was re-run). Reposting under the same name fixes it: the latest result wins.
registered() {
  local owner="${GITHUB_REPOSITORY%%/*}" repo="${GITHUB_REPOSITORY#*/}" n state
  local prs
  prs="$(gh api "repos/${GITHUB_REPOSITORY}/commits/${HEAD_SHA}/pulls" --jq '.[] | select(.state == "open") | .number')" || { echo missing; return; }
  for n in ${prs}; do
    case "${n}" in *[!0-9]*|'') echo missing; return ;; esac
    state="$(gh api graphql -F owner="${owner}" -F repo="${repo}" -F number="${n}" -f query='
      query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){
        commits(last:1){nodes{commit{oid statusCheckRollup{contexts(first:100){nodes{... on CheckRun{
          name conclusion isRequired(pullRequestNumber:$number)}}}}}}}}}}' \
      --jq '.data.repository.pullRequest.commits.nodes[0].commit
            | if .oid != env.HEAD_SHA then "moved"
              elif ([.statusCheckRollup.contexts.nodes[]? | select(.name == "Org string scan (required)" and .isRequired == true and (.conclusion | ascii_downcase) == env.CONCLUSION)] | length) > 0 then "ok"
              else "missing" end')" || { echo missing; return; }
    # A PR that moved on is verified by the run for its newer head.
    [ "${state}" = ok ] || [ "${state}" = moved ] || { echo missing; return; }
  done
  echo ok
}

export HEAD_SHA CONCLUSION="${conclusion}"
attempts="${VERIFY_ATTEMPTS:-3}"
delay="${VERIFY_DELAY_SECONDS:-20}"
i=1
while :; do
  post
  echo "reported ${conclusion} (attempt ${i}/${attempts})"
  [ "${attempts}" -gt 0 ] || break
  sleep "${delay}"
  [ "$(registered)" = ok ] && break
  if [ "${i}" -ge "${attempts}" ]; then
    echo "::error::The check run was posted but the pull request does not count it as required; re-run the Org string scan workflow" >&2
    exit 1
  fi
  i=$((i + 1))
done
[ "${conclusion}" = success ]
