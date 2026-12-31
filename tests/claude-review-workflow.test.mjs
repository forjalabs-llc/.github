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
const patch = '@@ -1,2 +1,3 @@\n const a = 1;\n+const b = 2;\n const c = 3;';
const since = '2026-12-19T17:20:00Z';
const summary = `## Revisión de Claude

Commit revisado: ${sha}

Revisión completa: sí

Archivos: 3 cambiados, 3 revisados, 0 binarios sin revisar.

Resultado: Sin hallazgos.`;

function runCheck(comments, {
    started = since,
    head = sha,
    files = [{ filename: 'src/app.js', status: 'modified', additions: 1, deletions: 0, patch }],
    executionFile,
    // With a comment Claude did run: by default it read the whole diff.
    record = comments.length > 0 ? [toolResult(`diff --git a/src/app.js b/src/app.js\n${patch}`)] : undefined,
} = {}) {
    const directory = mkdtempSync(join(tmpdir(), 'claude-review-'));
    try {
        const commentsFixture = join(directory, 'comments.json');
        const filesFixture = join(directory, 'files.json');
        writeFileSync(commentsFixture, JSON.stringify(comments));
        writeFileSync(filesFixture, JSON.stringify(files));
        const fakeGh = join(directory, 'gh');
        writeFileSync(fakeGh, `#!/usr/bin/env bash
if [[ "$*" == *"/pulls/"*"/files"* ]]; then
  if [[ "$*" == *--slurp* ]]; then echo "[$(cat "${filesFixture}")]"; else cat "${filesFixture}"; fi
else
  cat "${commentsFixture}"
fi
`);
        chmodSync(fakeGh, 0o755);
        const env = {
            ...process.env,
            PATH: `${directory}:${process.env.PATH}`,
            REPO: 'forjalabs-llc/example',
            PR: '12',
            SINCE: started,
            HEAD_SHA: head,
            GH_TOKEN: 'test-token',
        };
        if (executionFile !== undefined) {
            env.EXECUTION_FILE = executionFile;
        } else if (record !== undefined) {
            env.EXECUTION_FILE = join(directory, 'record.json');
            writeFileSync(env.EXECUTION_FILE, JSON.stringify(record));
        } else {
            delete env.EXECUTION_FILE;
        }
        const run = spawnSync('bash', [check], {
            encoding: 'utf8',
            env,
        });
        return { status: run.status, output: run.stdout + run.stderr };
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

function toolUse(id, name, input) {
    return { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } };
}

function toolResult(content, id = 'diff', extra = {}) {
    return { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] }, ...extra };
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
    assert.notEqual(runCheck([claudeComment(summary.replace('Resultado: Sin hallazgos.', 'Resultado: 1 hallazgo:\n- src/app.js:10 bug'))]).status, 0);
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

test('check stays strict for code pull requests and is neutral only when Claude cannot validate a workflow change', () => {
    const workflowFiles = [{ filename: '.github/workflows/claude-review.yml' }];
    const renamedWorkflow = [{ filename: 'docs/old.yml', previous_filename: '.github/workflows/claude-review.yml' }];
    const skipped = runCheck([], { files: workflowFiles });
    assert.equal(skipped.status, 0);
    assert.match(skipped.output, /adds or changes \.github\/workflows\/claude-review\.yml/);
    assert.equal(runCheck([], { files: renamedWorkflow }).status, 0);
    assert.equal(runCheck([claudeComment(summary)], { files: workflowFiles }).status, 0);
    assert.notEqual(runCheck([]).status, 0);
    const directory = mkdtempSync(join(tmpdir(), 'claude-review-ran-'));
    try {
        const executionFile = join(directory, 'execution.json');
        writeFileSync(executionFile, '[]');
        assert.notEqual(runCheck([], { files: workflowFiles, executionFile }).status, 0);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
    assert.notEqual(runCheck([claudeComment(summary.replace('Revisión completa: sí', 'Revisión completa: no'))], {
        files: workflowFiles,
    }).status, 0);
});

test('workflow loads shared check scripts after Claude and requires the review secret', () => {
    const source = readFileSync(workflow, 'utf8');
    assert.match(source, /workflow_call:/);
    assert.match(source, /CLAUDE_CODE_OAUTH_TOKEN:\s*\n\s+required: false/);
    assert.match(source, /allowed_bots: 'dependabot\[bot\]'/);
    assert.match(source, /Read,Grep,Glob/);
    assert.doesNotMatch(source, /allowedTools[^'\n]*\b(Write|Edit)\b/);
    assert.match(source, /do not attempt to read\s+a minified bundle or a large lock file line by line/);
    assert.match(source, /spot-check with Grep, or with the diff header or stat/);
    assert.match(source, /the file counts as reviewed and must not cause Revisión completa: no/);
    assert.match(source, /every human-authored non-binary file must be read/);
    assert.match(source, /including docs and tests, reviewed generated, bundled, minified, and lock files as step 3 describes/);
    assert.match(source, /does not make the review incomplete/);
    assert.match(source, /Documentation and tests are changed files: read them/);
    assert.match(source, /repository: forjalabs-llc\/\.github/);
    assert.match(source, /ref: main/);
    assert.match(source, /sparse-checkout: \.github\/scripts/);
    assert.match(source, /EXECUTION_FILE: \$\{\{ steps\.claude\.outputs\.execution_file \}\}/);
    assert.match(source, /if: \$\{\{ always\(\) && steps\.token_check\.outputs\.available == 'true' \}\}/);
    assert.match(source, /if: \$\{\{ !cancelled\(\) && steps\.token_check\.outputs\.available == 'true' \}\}/);
    assert.ok(source.indexOf('id: claude') < source.indexOf('Fetch trusted review checks'));
    assert.ok(source.indexOf('Fail when Claude left no review') > source.indexOf('Show what Claude answered'));
});

// FOR-235 (28-dic-2026): in a large pull request Claude split the review among subagents, they ran in the background
// and the turn ended with «sigo esperando a los subagentes»: no summary comment, twice in a row (mequeda#358).
test('workflow makes Claude wait for its subagents before the turn can end', () => {
    const source = readFileSync(workflow, 'utf8');
    // Claude Code waits for subagents instead of moving them to the background.
    const settings = source.match(/^\s+settings: '(.*)'$/m);
    assert.ok(settings, 'the action gets a settings input');
    assert.equal(JSON.parse(settings[1]).env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, '1');
    // And the prompt says so, with what to do when one does not report.
    assert.match(source, /Wait for every subagent's report in this same turn; never run one in the\s+background/);
    assert.match(source, /Do not end your turn while a subagent has not reported, nor before the summary comment of step 8/);
    assert.match(source, /If a subagent does not report, read its files yourself/);
    // The strict parts stay: the list of tools and the check that fails without a review.
    assert.match(source, /Read,Grep,Glob/);
    assert.match(source, /Fail when Claude left no review/);
    assert.doesNotMatch(source, /hard allowlist/, 'the list pre-approves tools, it does not remove the others');
});

// FOR-273 (31-dic-2026): in mequeda#322 the summary said «Revisión completa: sí» with 10 of 29 files read.
test('a complete summary is not enough: the record must show that every changed line was read', () => {
    const comment = [claudeComment(summary)];
    const lines = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `const v${from + i} = ${from + i};`);
    const body = lines(1, 80).map((line) => `+${line}`).join('\n');
    const long = { filename: 'src/long.js', status: 'added', additions: 80, deletions: 0, patch: `@@ -0,0 +1,80 @@\n${body}` };
    const files = [{ filename: 'src/app.js', status: 'modified', additions: 1, deletions: 0, patch }, long];
    const appDiff = `diff --git a/src/app.js b/src/app.js\nindex 1..2 100644\n--- a/src/app.js\n+++ b/src/app.js\n${patch}`;
    const longDiff = `diff --git a/src/long.js b/src/long.js\nnew file mode 100644\n--- /dev/null\n+++ b/src/long.js\n${long.patch}`;
    const numbered = (from, to) => lines(from, to).map((line, i) => `    ${from + i}\t${line}`).join('\n');
    const read = (id, path, from, to) => [toolUse(id, 'Read', { file_path: path }), toolResult(numbered(from, to), id)];
    const result = (record) => runCheck(comment, { files, record });

    assert.equal(result([toolResult(`${appDiff}\n${longDiff}`)]).status, 0);
    const onlyOne = result([toolResult(appDiff)]);
    assert.notEqual(onlyOne.status, 0);
    assert.match(onlyOne.output, /1 of 2 files: src\/long\.js \(80 changed lines unread\)/);
    // A diff that arrives cut proves only what arrived.
    const cut = result([toolResult(`${appDiff}\n${longDiff.split('\n').slice(0, 35).join('\n')}\n... [2000 characters truncated] ...`)]);
    assert.notEqual(cut.status, 0);
    assert.match(cut.output, /src\/long\.js \(50 changed lines unread\)/);
    // The rest can be read with Read, in parts, also by a subagent.
    const root = '/work/repo/src/long.js';
    assert.equal(result([toolResult(appDiff), ...read('r1', root, 1, 40), ...read('r2', root, 41, 80)]).status, 0);
    assert.notEqual(result([toolResult(appDiff), ...read('r1', root, 1, 40)]).status, 0);
    assert.equal(result([toolResult(appDiff), toolResult(longDiff, 'x', { parent_tool_use_id: 'agent' })]).status, 0);
    // Another file with the same name, a list of names or a summary prove nothing.
    assert.notEqual(result([toolResult(appDiff), ...read('r1', '/work/repo/other/src/long.js.bak', 1, 80)]).status, 0);
    assert.notEqual(result([toolResult(appDiff), toolResult('src/app.js\nsrc/long.js\n src/long.js | 80 ++++')]).status, 0);
    // A long diff saved to a file and read from there, in parts.
    const saved = `${appDiff}\n${longDiff}`.split('\n').map((line, i) => `${i + 1}\t${line}`);
    const parts = [toolUse('s1', 'Read', { file_path: '/tmp/tool-results/a.txt' }), toolResult(saved.slice(0, 30).join('\n'), 's1'),
        toolUse('s2', 'Read', { file_path: '/tmp/tool-results/a.txt' }), toolResult(saved.slice(30).join('\n'), 's2')];
    assert.equal(result(parts).status, 0);
    assert.notEqual(result(parts.slice(0, 2)).status, 0);
});

test('without a record there is no proof, and files nobody reads by hand do not count', () => {
    const comment = [claudeComment(summary)];
    assert.notEqual(runCheck(comment, { record: [] }).status, 0);
    assert.notEqual(runCheck(comment, { executionFile: '/does/not/exist.json' }).status, 0);
    const files = [
        { filename: 'package-lock.json', status: 'modified', additions: 900, deletions: 3, patch: '@@ -1 +1 @@\n-a\n+b' },
        { filename: 'ios/Resources/FinanceDomain.js', status: 'modified', additions: 5, deletions: 5 },
        { filename: 'web/bundle.js', status: 'modified', additions: 1, deletions: 0, patch: `@@ -0,0 +1 @@\n+${'x'.repeat(6000)}` },
        { filename: 'docs/shot.png', status: 'added', additions: 0, deletions: 0 },
        { filename: 'src/old.js', status: 'removed', additions: 0, deletions: 40, patch: '@@ -1 +0,0 @@\n-a' },
        { filename: 'src/moved.js', status: 'renamed', additions: 0, deletions: 0 },
    ];
    assert.equal(runCheck(comment, { files, record: [toolResult('ok')] }).status, 0);
    // A long file without a patch is not bundled code: it has to be read.
    const huge = [{ filename: 'docs/plan.md', status: 'added', additions: 3000, deletions: 0 }];
    assert.notEqual(runCheck(comment, { files: huge, record: [toolResult('ok')] }).status, 0);
    // Only deletions: they are in the diff, not in the file.
    const gone = [{ filename: 'src/app.js', status: 'modified', additions: 0, deletions: 1, patch: '@@ -1,2 +1 @@\n const a = 1;\n-check();' }];
    assert.notEqual(runCheck(comment, { files: gone, record: [toolResult('ok')] }).status, 0);
    assert.equal(runCheck(comment, { files: gone, record: [toolResult(`diff --git a/src/app.js b/src/app.js\n${gone[0].patch}`)] }).status, 0);
});
