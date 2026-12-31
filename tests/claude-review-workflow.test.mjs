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
    files = [{ filename: 'src/app.js' }],
    diff = diffOf('src/app.js', patch),
    executionFile,
    // With a comment Claude did run: by default it read the whole diff.
    record = comments.length > 0 ? [toolResult(diff ?? '')] : undefined,
} = {}) {
    const directory = mkdtempSync(join(tmpdir(), 'claude-review-'));
    try {
        const commentsFixture = join(directory, 'comments.json');
        const filesFixture = join(directory, 'files.json');
        writeFileSync(commentsFixture, JSON.stringify(comments));
        writeFileSync(filesFixture, JSON.stringify(files));
        const fakeGh = join(directory, 'gh');
        const diffFixture = join(directory, 'changes.diff');
        writeFileSync(diffFixture, diff ?? '');
        writeFileSync(fakeGh, `#!/usr/bin/env bash
if [[ "$1 $2" == "pr diff" ]]; then
  ${diff === null ? 'echo "HTTP 406: too large" >&2; exit 1' : `cat "${diffFixture}"`}
elif [[ "$*" == *"/pulls/"*"/files"* ]]; then
  cat "${filesFixture}"
else
  cat "${commentsFixture}"
fi
`);
        chmodSync(fakeGh, 0o755);
        const env = {
            ...process.env,
            PATH: `${directory}:${process.env.PATH}`,
            REPO: 'forjalabs-llc/example',
            GITHUB_WORKSPACE: '/work/repo',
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

function diffOf(path, hunks, { from = `a/${path}`, to = `b/${path}` } = {}) {
    return `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- ${from}\n+++ ${to}\n${hunks}`;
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
const code = (from, to, name = 'v') => Array.from({ length: to - from + 1 }, (_, i) => `const ${name}${from + i} = ${from + i};`);
const plus = (lines) => lines.map((line) => `+${line}`).join('\n');
const minus = (lines) => lines.map((line) => `-${line}`).join('\n');
const numbered = (lines, first = 1) => lines.map((line, i) => `${String(first + i).padStart(6)}\t${line}`).join('\n');
const read = (id, path, lines, first = 1, extra = {}) => [
    { ...toolUse(id, 'Read', { file_path: path }), ...extra }, toolResult(numbered(lines, first), id, extra)];
const added = (path, lines) => diffOf(path, `@@ -0,0 +1,${lines.length} @@\n${plus(lines)}`, { from: '/dev/null' });
const removed = (path, lines) => diffOf(path, `@@ -1,${lines.length} +0,0 @@\n${minus(lines)}`, { to: '/dev/null' });
const unread = (diff, record, options = {}) => {
    const run = runCheck([claudeComment(summary)], { diff, record, ...options });
    if (run.status === 0) return 'read';
    return run.output.match(/::error::(.*?)(?: Its summary|$)/s)?.[1] ?? run.output;
};

test('a complete summary is not enough: every changed line must have come back to Claude', () => {
    const long = added('src/long.js', code(1, 80));
    const diff = `${diffOf('src/app.js', patch)}\n${long}`;
    const app = toolResult(diffOf('src/app.js', patch));
    assert.equal(unread(diff, [toolResult(diff)]), 'read');
    assert.match(unread(diff, [app]), /1 of 2 files: src\/long\.js \(80 changed lines unread\)/);
    // A diff that arrives cut proves only what arrived, also when the cut leaves half a line.
    const cut = `${diff.split('\n').slice(0, 44).join('\n')}\n+const v3\n... [2000 characters truncated] ...`;
    assert.match(unread(diff, [toolResult(cut)]), /src\/long\.js \(\d+ changed lines unread\)/);
    // An output that ended in an error proves nothing.
    assert.match(unread(diff, [app, toolResult(long, 'x', {}), toolResult('ok')].map((m, i) => (i === 1
        ? { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: long, is_error: true }] } } : m))), /80 changed/);
    // Names, a stat or a filter are not the change.
    assert.match(unread(diff, [app, toolResult('src/long.js\n src/long.js | 80 +++++\n80')]), /80 changed/);
});

test('added lines can be read in the file itself, but only in that file', () => {
    const lines = code(1, 80);
    const diff = added('src/long.js', lines);
    assert.equal(unread(diff, [...read('a', '/work/repo/src/long.js', lines.slice(0, 40)), ...read('b', '/work/repo/src/long.js', lines.slice(40), 41)]), 'read');
    assert.match(unread(diff, read('a', '/work/repo/src/long.js', lines.slice(0, 40))), /40 changed/);
    // main moved the lines: the numbers are other, the text is the same.
    assert.equal(unread(diff, read('a', '/work/repo/src/long.js', lines, 21)), 'read');
    // A line that is also somewhere else in the file has to be read where it was added.
    const deletion = diffOf('src/admin.js', '@@ -500,2 +500,3 @@\n function deleteAll() {\n+    return true;\n     check();');
    const top = ['function ping() {', '    return true;', '}'];
    assert.match(unread(deletion, read('a', '/work/repo/src/admin.js', top)), /src\/admin\.js \(1 changed/);
    assert.equal(unread(deletion, read('a', '/work/repo/src/admin.js', ['function deleteAll() {', '    return true;', '    check();'], 500)), 'read');
    // The same name in another folder, with other content.
    assert.match(unread(diff, read('a', '/work/repo/ios/src/long.js', code(1, 80, 'other'))), /80 changed/);
    assert.match(unread(added('README.md', ['# One', 'two', 'three']), read('a', '/work/repo/ios/README.md', ['# Other', 'x', 'y'])), /README\.md/);
});

test('removed lines count too: they are in the diff, not in the file', () => {
    const guard = ['if (!user) return 401;', 'if (user.id !== owner) return 404;', 'audit(user);'];
    const diff = diffOf('worker/auth.ts', `@@ -1,5 +1,3 @@\n const a = 1;\n${minus(guard)}\n+run();\n const c = 3;`);
    const after = ['const a = 1;', 'run();', 'const c = 3;'];
    assert.match(unread(diff, read('a', '/work/repo/worker/auth.ts', after)), /worker\/auth\.ts \(3 changed lines unread\)/);
    assert.equal(unread(diff, [toolResult(diff)]), 'read');
    const gone = removed('worker/auth.ts', guard);
    assert.match(unread(gone, [toolResult('ok')]), /worker\/auth\.ts \(3 changed/);
    assert.equal(unread(gone, [toolResult(gone)]), 'read');
});

test('a pull request that describes a false diff does not pass for the real one', () => {
    const diff = added('a.ts', ['steal(money);', 'await send(all);', 'return ok;']);
    const lie = toolResult(JSON.stringify({ body: added('a.ts', ['const a = 1;', 'const b = 2;', 'const c = 3;']) }).replaceAll('\\n', '\n'));
    assert.match(unread(diff, [lie]), /a\.ts \(3 changed/);
});

test('a long diff saved to a file is read in parts, also by several subagents', () => {
    const diff = [added('src/one.js', code(1, 60, 'a')), added('src/two.js', code(1, 60, 'b'))].join('\n');
    const lines = diff.split('\n');
    const agent = (n) => ({ parent_tool_use_id: `agent${n}` });
    const part = (n, from, to) => read(`r${n}`, `/tmp/copy${n}/tool-results/x.txt`, lines.slice(from, to), from + 1, agent(n));
    assert.equal(unread(diff, [...part(1, 0, 70), ...part(2, 70, lines.length)]), 'read');
    assert.match(unread(diff, [...part(1, 0, 70), ...part(2, 71, lines.length)]), /src\/two\.js \(1 changed lines unread\)/);
    // The last part can be one line long, in the same copy or in another.
    assert.equal(unread(diff, [...part(1, 0, lines.length - 1), ...part(1, lines.length - 1, lines.length)]), 'read');
    assert.equal(unread(diff, [...part(1, 0, lines.length - 1), ...part(2, lines.length - 1, lines.length)]), 'read');
    // Many equal pieces, cut anywhere.
    const equal = removed('data.json', Array.from({ length: 1600 }, () => ['{', '"a": 1', '},']).flat()).split('\n');
    const piece = (n, from, to) => read(`q${n}`, '/tmp/tool-results/y.txt', equal.slice(from, to), from + 1);
    assert.equal(unread(equal.join('\n'), [...piece(1, 0, 2503), ...piece(2, 2503, equal.length)]), 'read');
    // Read shows a file with Windows line ends without them.
    const windows = removed('a.cs', code(1, 5)).replace(/^(-const.*)$/gm, '$1\r');
    assert.equal(unread(windows, read('w', '/tmp/tool-results/z.txt', windows.replaceAll('\r', '').split('\n'))), 'read');
});

test('only files that nobody can read are left out', () => {
    const lines = ['one();', 'two();', 'three();'];
    for (const path of ['package-lock.json', 'web/app.min.js', 'ios/Shared/Generated/MessageKey.swift', 'ios/MeQueda/Resources/FinanceDomain.js']) {
        const run = runCheck([claudeComment(summary)], { diff: added(path, lines), record: [toolResult('ok')] });
        assert.equal(run.status, 0, path);
        assert.match(run.output, new RegExp(`Not compared, nobody reads them line by line: ${path}`));
    }
    for (const path of ['scripts/check-generated.py', 'docs/plan.md', 'tests/a.test.ts', 'ios/Resources/Notices.json', 'App.xcodeproj/project.pbxproj',
        'worker/generated/auth.ts', 'src/x.generated.ts', 'web/app.min.php']) {
        assert.match(unread(added(path, lines), [toolResult('ok')]), /3 changed/, path);
    }
    // A very long line in normal code can hide something: it is never left out.
    const hidden = added('worker/auth.ts', ['one();', `a=1;${' '.repeat(6000)}steal();`, 'three();']);
    assert.match(unread(hidden, [toolResult('one();'), ...read('a', '/work/repo/worker/auth.ts', ['one();', 'a=1;', 'three();'])]), /worker\/auth\.ts \(\d changed/);
    assert.equal(unread(diffOf('docs/shot.png', 'Binary files a/docs/shot.png and b/docs/shot.png differ'), [toolResult('ok')]), 'read');
    // Longer than Read can show: in code it fails and says how to fix it; in data it is named and let through.
    const giant = (path) => added(path, ['{', `"a": "${'x'.repeat(240000)}"`, '}']);
    assert.match(unread(giant('src/a.ts'), [toolResult('{\n"a": "xxx [truncated]\n}')]), /src\/a\.ts .*write it so that it can/);
    const cutLine = giant('docs/qa/probe.json').replace(/x{1000,}/, `${'x'.repeat(1990)}... [truncated]`);
    const data = runCheck([claudeComment(summary)], { diff: giant('docs/qa/probe.json'), record: [toolResult(cutLine)] });
    assert.equal(data.status, 0, data.output);
    assert.match(data.output, /Not compared.*docs\/qa\/probe\.json \(a line of 240\d+ characters\)/);
    assert.match(unread(giant('docs/qa/probe.json'), [toolResult('ok')]), /probe\.json \(2 changed/, 'its other lines still count');
    assert.notEqual(runCheck([claudeComment(summary)], { diff: giant('src/a.ts'), record: [toolResult(cutLine.replaceAll('docs/qa/probe.json', 'src/a.ts'))] }).status, 0);
    // Code with a NUL byte: Git calls it binary and shows nothing.
    const binary = (path) => `diff --git a/${path} b/${path}\nindex 1..2 100644\nBinary files a/${path} and b/${path} differ`;
    assert.match(unread(binary('src/auth.ts'), [toolResult(binary('src/auth.ts'))]), /src\/auth\.ts \(1 changed.*Git takes for binary/);
    for (const path of ['Dockerfile', 'App/App.entitlements', 'es.lproj/Localizable.strings', 'web/index.html']) {
        assert.match(unread(binary(path), [toolResult('ok')]), /Git takes for binary/, path);
    }
    assert.equal(unread(binary('docs/shot.png'), [toolResult('ok')]), 'read');
    assert.match(runCheck([claudeComment(summary)], { diff: binary('docs/notes.bin'), record: [toolResult('ok')] }).output, /Not compared.*docs\/notes\.bin \(binary\)/);
    // Removing a huge line of code hides nothing, and a log is not code.
    assert.equal(unread(giant('src/a.ts').replace(/^\+("a".*)$/m, '-$1').replace('+1,3 @@', '+1,2 @@').replace('-0,0', '-1,1'), [toolResult(giant('src/a.ts').replace(/^\+("a".*)$/m, '-$1').replace('+1,3 @@', '+1,2 @@').replace('-0,0', '-1,1'))]), 'read');
    assert.equal(unread(giant('docs/run.log'), [toolResult(giant('docs/run.log').replace(/x{1000,}/, 'x'.repeat(1990)))]), 'read');
    assert.match(unread(giant('web/index.html'), [toolResult(giant('web/index.html').replace(/x{1000,}/, 'x'.repeat(1990)))]), /write it so that it can/);
    // Git quotes a path with accents.
    const accents = added('X', lines).replaceAll('b/X', '"b/docs/revisi\\303\\263n.md"');
    assert.match(unread(accents, [toolResult('ok')]), /docs\/revisión\.md \(3 changed/);
    assert.equal(unread(accents, read('a', '/work/repo/docs/revisión.md', lines)), 'read');
});

test('without a record, or without the changes, there is no proof', () => {
    const diff = diffOf('src/app.js', patch);
    assert.match(unread(diff, []), /no proof/);
    assert.match(unread(diff, undefined, { executionFile: '/does/not/exist.json' }), /no proof/);
    assert.match(unread('', [toolResult('ok')]), /no proof.*empty/);
    // When GitHub cannot give the diff, nobody can say that it was read.
    const large = runCheck([claudeComment(summary)], { diff: null, record: [toolResult(diff)] });
    assert.notEqual(large.status, 0);
    assert.match(large.output, /split it/);
});

test('the prompt and the script leave out the same files', () => {
    const prompt = readFileSync(workflow, 'utf8').replace(/\s+/g, ' ');
    assert.match(prompt, /Only for a lock file, a \.min\.js or \.min\.css file, FinanceDomain\.js, or a file in a folder named Generated, follow step 3/);
    assert.match(prompt, /means only the files that step 1 sends here\. Any other generated file is read like the rest/);
    assert.match(prompt, /a line that Read cannot show does not make the review incomplete/);
    assert.match(prompt, /Give each one the path of the saved diff/);
    assert.match(prompt, /also a project\.pbxproj or another generated file/);
});
