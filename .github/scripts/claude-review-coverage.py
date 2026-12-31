#!/usr/bin/env python3
"""Fails when the execution record does not prove that Claude read every line the pull request changes (FOR-273).

Usage: claude-review-coverage.py <pull request files, as GitHub's API lists them> <Claude's execution file>

The summary comment only says what Claude claims: in mequeda#322 it said the review was complete with 10 of 29 files read.
Here a changed line counts as read when it came back to Claude, or to one of its subagents, in the output of
`gh pr diff` or of the Read tool. A diff that arrives cut proves only the lines that arrived.
"""
import json
import re
import sys

NOT_FOR_READING = re.compile(
    r'(^|/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Package\.resolved|project\.pbxproj)$|\.lock$|\.min\.\w+$|[Gg]enerated')
NUMBERED = re.compile(r'^\s*(\d+)(?:\t|→)(.*)$')
HUNK = re.compile(r'^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@')
BUNDLED_LINE = 5000
BUNDLED_CHANGE = 50


def hunk_lines(lines):
    """Added and deleted line numbers in the hunks of one file. Counts only the lines that are really there."""
    added, deleted = set(), set()
    old = new = old_left = new_left = 0
    for line in lines:
        start = HUNK.match(line)
        if start:
            old, new = int(start[1]), int(start[3])
            old_left, new_left = int(start[2] or 1), int(start[4] or 1)
        elif old_left <= 0 and new_left <= 0:
            continue
        elif line.startswith('+'):
            added.add(new)
            new, new_left = new + 1, new_left - 1
        elif line.startswith('-'):
            deleted.add(old)
            old, old_left = old + 1, old_left - 1
        elif line.startswith(' ') or line == '':
            old, new, old_left, new_left = old + 1, new + 1, old_left - 1, new_left - 1
        elif not line.startswith('\\'):
            old_left = new_left = 0  # not a diff any more: the output was cut here
    return added, deleted


def to_read(files):
    """{path: (added lines, deleted lines, how many lines changed)} of every file a person would read."""
    wanted = {}
    for file in files:
        changed = file.get('additions', 0) + file.get('deletions', 0)
        patch = file.get('patch')
        if file.get('status') == 'removed' or not changed or NOT_FOR_READING.search(file['filename']):
            continue
        if patch is None and changed <= BUNDLED_CHANGE:
            continue  # GitHub leaves out the patch of a few lines only when they are huge: bundled code
        if patch and max(map(len, patch.split('\n'))) > BUNDLED_LINE:
            continue
        added, deleted = hunk_lines(patch.split('\n')) if patch else (set(), set())
        wanted[file['filename']] = (added, deleted, changed)
    return wanted


def text_of(content):
    if isinstance(content, str):
        return content
    return '\n'.join(part.get('text', '') for part in content or [] if isinstance(part, dict))


def read_lines(messages):
    """What came back to Claude: lines of each file it opened, and every diff it received."""
    opened, asked, diffs = {}, {}, []
    for message in messages:
        content = (message.get('message') or {}).get('content') if isinstance(message, dict) else None
        for part in content if isinstance(content, list) else []:
            if part.get('type') == 'tool_use' and part.get('name') == 'Read':
                asked[part.get('id')] = str((part.get('input') or {}).get('file_path', ''))
            elif part.get('type') == 'tool_result' and not part.get('is_error'):
                text = text_of(part.get('content'))
                path = asked.get(part.get('tool_use_id'))
                if path is None:
                    diffs.append(text.split('\n'))
                    continue
                lines = opened.setdefault(path, {})
                for line in text.split('\n'):
                    numbered = NUMBERED.match(line)
                    if numbered:
                        lines[int(numbered[1])] = numbered[2]
    # A long diff is saved to a file, and Claude reads that file in parts.
    diffs.extend([lines.get(n, '\0') for n in range(1, max(lines) + 1)] for lines in opened.values()
                 if any(line.startswith('diff --git ') for line in lines.values()))
    return opened, diffs


def missing(files, messages):
    wanted = to_read(files)
    opened, diffs = read_lines(messages)
    seen = {path: (set(), set()) for path in wanted}
    for lines in diffs:
        starts = [i for i, line in enumerate(lines) if line.startswith('diff --git ')] + [len(lines)]
        for start, end in zip(starts, starts[1:]):
            path = next((p for p in wanted if lines[start].endswith(' b/' + p)), None)
            if path:
                added, deleted = hunk_lines(lines[start + 1:end])
                seen[path][0].update(added)
                seen[path][1].update(deleted)
    result = []
    for path, (added, deleted, changed) in wanted.items():
        whole = set()
        for name, lines in opened.items():
            if name == path or name.endswith('/' + path):
                whole |= set(lines)
        got_added, got_deleted = seen[path]
        if not added and not deleted:  # GitHub gave no patch: compare how much was read
            left = max(0, changed - max(len(whole), len(got_added) + len(got_deleted)))
        else:
            left = len(added - got_added - whole)
            if not added:
                left = len(deleted - got_deleted)
        if left:
            result.append((path, left))
    return wanted, result


def main():
    try:
        with open(sys.argv[1], encoding='utf-8') as handle:
            files = [file for page in json.load(handle) for file in page]
        with open(sys.argv[2], encoding='utf-8') as handle:
            messages = json.load(handle)
        if not isinstance(messages, list) or not messages:
            raise ValueError('the execution file has no messages')
    except (OSError, ValueError, IndexError, TypeError) as error:
        print(f'There is no proof of what Claude read: {error}')
        return 1
    wanted, left = missing(files, messages)
    if left:
        print(f'Claude did not read all of {len(left)} of {len(wanted)} files: '
              + ', '.join(f'{path} ({count} changed lines unread)' for path, count in left[:20])
              + (f' and {len(left) - 20} more' if len(left) > 20 else ''))
        return 1
    print(f'The record shows that Claude read every changed line of {len(wanted)} files.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
