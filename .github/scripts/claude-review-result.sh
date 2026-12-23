#!/usr/bin/env bash
set -uo pipefail

echo "Claude step outcome: ${CLAUDE_OUTCOME:-did not run}"

file="${EXECUTION_FILE:-${RUNNER_TEMP:-/tmp}/claude-execution-output.json}"
if [ ! -f "$file" ]; then
    echo "No execution file: Claude did not run."
    exit 0
fi

if ! jq -e 'type == "array"' "$file" > /dev/null 2>&1; then
    echo "Could not read the execution file."
    exit 0
fi

jq '[.[] | select(.type == "system" and .subtype == "init") | {model, apiKeySource}]' "$file" \
    || echo "Could not read the init message."

if [ "$(jq '[.[] | select(.type == "result")] | length' "$file" 2> /dev/null)" = "0" ]; then
    echo "There is no result message: Claude was cut before it finished."
    exit 0
fi

jq '[.[] | select(.type == "result")
      | {subtype, is_error, num_turns, duration_ms, errors,
         permission_denials: ((.permission_denials // []) | length),
         result: ((.result // "") | tostring | .[0:4000])}]' "$file" \
    || echo "Could not read the result message."

exit 0
