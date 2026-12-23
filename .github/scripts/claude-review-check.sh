#!/usr/bin/env bash
set -euo pipefail

BOT_LOGIN='claude[bot]'

fail() {
    echo "::error::$1"
    if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
        printf '### Claude review: FAILED\n\n%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
    fi
    exit 1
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
        | "\(length) \(map(select(test("(^|\n)Revisión completa: sí[ .\r]*(\n|$)"))) | length)"' <<< "$pages")"; then
    fail "Could not read the comments of pull request #${PR}: GitHub did not answer with a list of comments."
fi
read -r summaries count <<< "$counts"

if [ "${summaries:-0}" -lt 1 ]; then
    fail "Claude did not review this pull request: no comment from ${BOT_LOGIN} since ${SINCE} names commit ${HEAD_SHA}."
fi

if [ "${count:-0}" -lt 1 ]; then
    fail "Claude's review is incomplete: its summary for commit ${HEAD_SHA} does not say Revisión completa: sí."
fi

echo "Claude left ${count} complete review summary comment(s) for commit ${HEAD_SHA} since ${SINCE}."
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '### Claude review: comment found\n\n%s summary comment(s) from %s for commit %s.\n' \
        "$count" "$BOT_LOGIN" "$HEAD_SHA" >> "$GITHUB_STEP_SUMMARY"
fi
