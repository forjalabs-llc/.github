import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const check = '.github/scripts/claude-review-check.sh';
const resultScript = '.github/scripts/claude-review-result.sh';
const workflow = '.github/workflows/claude-review.yml';
const sha = '1111111111111111111111111111111111111111';
const since = '2026-12-19T17:20:00Z';
const summary = `## Revisión de Claude

Commit revisado: ${sha}

Revisión completa: sí

Archivos: 3 cambiados, 3 revisados, 0 binarios sin revisar.

Resultado: Sin hallazgos.`;

function runCheck(comments, { started = since, head = sha } = {}) {
    const directory = mkdtempSync(join(tmpdir(), 'claude-review-'));
    try {
        const fixture = join(directory, 'comments.json');
        writeFileSync(fixture, JSON.stringify(comments));
        const fakeGh = join(directory, 'gh');
        writeFileSync(fakeGh, `#!/usr/bin/env bash\ncat "${fixture}"\n`);
        chmodSync(fakeGh, 0o755);
        const run = spawnSync('bash', [check], {
            encoding: 'utf8',
            env: {
                ...process.env,
                PATH: `${directory}:${process.env.PATH}`,
                REPO: 'forjalabs-llc/example',
                PR: '12',
                SINCE: started,
                HEAD_SHA: head,
                GH_TOKEN: 'test-token',
            },
        });
        return { status: run.status, output: run.stdout + run.stderr };
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

function claudeComment(body, createdAt = '2026-12-19T17:25:00Z') {
    return { user: { login: 'claude[bot]' }, created_at: createdAt, body };
}

test('check passes only for a complete Claude summary for this commit and run', () => {
    assert.equal(runCheck([claudeComment(summary)]).status, 0);
    assert.notEqual(runCheck([claudeComment(summary, '2026-12-19T17:19:59Z')]).status, 0);
    assert.notEqual(runCheck([claudeComment(summary.replace(sha, '2222222222222222222222222222222222222222'))]).status, 0);
    assert.notEqual(runCheck([claudeComment(summary.replace('Revisión completa: sí', 'Revisión completa: no'))]).status, 0);
    assert.notEqual(runCheck([{ ...claudeComment(summary), user: { login: 'other[bot]' } }]).status, 0);
});

test('result output omits Claude tool inputs and outputs', () => {
    const directory = mkdtempSync(join(tmpdir(), 'claude-review-result-'));
    try {
        const execution = join(directory, 'execution.json');
        writeFileSync(execution, JSON.stringify([
            { type: 'user', message: { content: [{ type: 'tool_result', content: 'PRIVATE-TOOL-OUTPUT' }] } },
            { type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'Reviewed.' },
        ]));
        const run = spawnSync('bash', [resultScript], {
            encoding: 'utf8',
            env: { ...process.env, EXECUTION_FILE: execution, CLAUDE_OUTCOME: 'success' },
        });
        assert.equal(run.status, 0);
        assert.match(run.stdout, /Reviewed\./);
        assert.doesNotMatch(run.stdout, /PRIVATE-TOOL-OUTPUT/);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test('workflow loads shared check scripts after Claude and requires the review secret', () => {
    const source = readFileSync(workflow, 'utf8');
    assert.match(source, /workflow_call:/);
    assert.match(source, /CLAUDE_CODE_OAUTH_TOKEN:\s*\n\s+required: true/);
    assert.match(source, /allowed_bots: 'dependabot\[bot\]'/);
    assert.match(source, /repository: forjalabs-llc\/\.github/);
    assert.match(source, /ref: main/);
    assert.match(source, /sparse-checkout: \.github\/scripts/);
    assert.match(source, /if: \$\{\{ always\(\) \}\}/);
    assert.match(source, /if: \$\{\{ !cancelled\(\) \}\}/);
    assert.ok(source.indexOf('id: claude') < source.indexOf('Fetch trusted review checks'));
    assert.ok(source.indexOf('Fail when Claude left no review') > source.indexOf('Show what Claude answered'));
});
