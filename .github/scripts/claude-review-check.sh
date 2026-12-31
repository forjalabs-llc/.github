#!/usr/bin/env bash
set -euo pipefail

BOT_LOGIN='claude[bot]'
REVIEW_WORKFLOW='.github/workflows/claude-review.yml'

fail() {
    echo "::error::$1"
    if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
        printf '### Claude review: FAILED\n\n%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
    fi
    exit 1
}

notice() {
    echo "::notice::$1"
    if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
        printf '### Claude review: skipped\n\n%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
    fi
}

[ -n "${REPO:-}" ] || fail "REPO is empty: cannot look for Claude's review."
[ -n "${PR:-}" ] || fail "PR is empty: cannot look for Claude's review."
[ -n "${SINCE:-}" ] || fail "SINCE is empty: the step that notes when the review starts did not run."
[ -n "${HEAD_SHA:-}" ] || fail "HEAD_SHA is empty: cannot tell which commit Claude had to review."

if ! pages="$(gh api --paginate "repos/${REPO}/issues/${PR}/comments?per_page=100")"; then
    fail "Could not read the comments of pull request #${PR}, so there is no proof that Claude reviewed it."
fi

if ! counts="$(jq -rs --arg bot "$BOT_LOGIN" --arg since "$SINCE" --arg sha "$HEAD_SHA" '
        [ .[][]
          | select(.user.login == $bot)
          | select(.created_at >= $since)
          | (.body // "")
          | select(contains($sha)) ]
        | [ ., map(select(test("(^|\n)Revisión completa: sí[ .\r]*(\n|$)"))) ]
        | "\(.[0] | length) \(.[1] | length) \((.[1] | last // "") | test("(^|\n)Resultado: Sin hallazgos[.][ .\r]*(\n|$)") | if . then 1 else 0 end)"' <<< "$pages")"; then
    fail "Could not read the comments of pull request #${PR}: GitHub did not answer with a list of comments."
fi
read -r summaries count clean <<< "$counts"

# Claude's GitHub App refuses to run when the caller workflow is missing from the
# default branch or differs from it. That skip leaves no execution file and no
# review comment. Passing only in that case unblocks workflow rollout PRs without
# treating a normal code PR as reviewed.
claude_did_not_run() {
    [ -z "${EXECUTION_FILE:-}" ] || [ ! -f "${EXECUTION_FILE}" ]
}

pr_changes_review_workflow() {
    local files changed
    if ! files="$(gh api --paginate "repos/${REPO}/pulls/${PR}/files?per_page=100")"; then
        fail "Could not read the files of pull request #${PR}, so the review check cannot tell whether Claude was blocked by a workflow change."
    fi
    if ! changed="$(jq -rs --arg path "$REVIEW_WORKFLOW" '
            [ .[][] | .filename, (.previous_filename // empty) ]
            | index($path) != null
            | tostring' <<< "$files")"; then
        fail "Could not read the files of pull request #${PR}: GitHub did not answer with a list of files."
    fi
    [ "$changed" = "true" ]
}

if [ "${summaries:-0}" -lt 1 ]; then
    if claude_did_not_run && pr_changes_review_workflow; then
        notice "Claude did not review this pull request because it adds or changes ${REVIEW_WORKFLOW}. The Claude GitHub App only runs a workflow that already exists on the default branch with identical content. This check is neutral for that case; review the rest of the pull request by hand. After the workflow lands on the default branch, later pull requests are reviewed as usual."
        exit 0
    fi
    fail "Claude did not review this pull request: no comment from ${BOT_LOGIN} since ${SINCE} names commit ${HEAD_SHA}."
fi

if [ "${count:-0}" -lt 1 ]; then
    fail "Claude's review is incomplete: its summary for commit ${HEAD_SHA} does not say Revisión completa: sí."
fi

if [ "${clean:-0}" -lt 1 ]; then
    fail "Claude reported findings in its review summary for commit ${HEAD_SHA}: resolve them before merging."
fi

# Until here everything is what Claude says it did. This is what the record shows it did.
proof="$(mktemp -d)"
trap 'rm -rf "$proof"' EXIT
changes=("$proof/changes.diff")
if ! gh pr diff "$PR" --repo "$REPO" > "$proof/changes.diff"; then
    # GitHub gives no diff of a very large pull request: use the list of files.
    changes=(--files "$proof/files.json")
    if ! gh api --paginate --slurp "repos/${REPO}/pulls/${PR}/files?per_page=100" > "$proof/files.json"; then
        fail "Could not read the changes of pull request #${PR}, so there is no proof that Claude read them."
    fi
fi
if ! coverage="$(python3 "$(dirname "$0")/claude-review-coverage.py" "${changes[@]}" "${EXECUTION_FILE:-}")"; then
    fail "${coverage:-There is no proof of what Claude read.} Its summary for commit ${HEAD_SHA} says the review is complete. Run the review again."
fi
echo "$coverage"

echo "Claude left ${count} complete review summary comment(s) for commit ${HEAD_SHA} since ${SINCE}."
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '### Claude review: comment found\n\n%s summary comment(s) from %s for commit %s.\n' \
        "$count" "$BOT_LOGIN" "$HEAD_SHA" >> "$GITHUB_STEP_SUMMARY"
fi
