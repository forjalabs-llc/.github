#!/usr/bin/env python3
"""Fails when the execution record does not prove that Claude read every line the pull request changes (FOR-273).

Usage: claude-review-coverage.py <diff of the pull request> <Claude's execution file>
       claude-review-coverage.py --files <files, as GitHub's API lists them> <Claude's execution file>

The summary comment only says what Claude claims: in mequeda#322 it said the review was complete with 10 of 29 files read.
Here a changed line counts as read when its text came back to Claude, or to one of its subagents, next to the lines
that surround it in the diff. An added line also counts when Claude opened that exact file and the line was there.
Paths and line numbers prove nothing by themselves: only the text that arrived does.
"""
import json
import os
import re
import sys
from collections import Counter, defaultdict

NOT_FOR_READING = re.compile(
    r'(^|/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Package\.resolved|project\.pbxproj)$|\.lock$|\.min\.\w+$'
    r'|(^|/)[Gg]enerated/|\.generated\.\w+$')
NUMBERED = re.compile(r'^\s*(\d+)(?:\t|→)(.*)$')
HUNK = re.compile(r'^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@')
BUNDLED_LINE = 5000  # nobody reads a line this long: bundled code
RUN = 3  # lines in a row that must match the diff


def unquote(path):
    """Git writes a path with accents between quotes, as octal bytes."""
    if not path.startswith('"'):
        return path
    raw = re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), path.strip('"'))
    return re.sub(r'\\(.)', r'\1', raw).encode('latin-1', 'replace').decode('utf-8', 'replace')


def parse(diff):
    """The lines of the diff, and for each changed line that somebody must read, (index, file, sign, text)."""
    lines = diff.split('\n')
    required, path, old_left, new_left = [], None, 0, 0
    for index, line in enumerate(lines):
        if old_left <= 0 and new_left <= 0:
            if line.startswith('diff --git '):
                path = None
            elif line.startswith(('--- ', '+++ ')):
                name = unquote(line[4:].rstrip('\t'))
                if name != '/dev/null':  # the new name wins; a deleted file only has the old one
                    path = name[2:]
            else:
                start = HUNK.match(line)
                if start:
                    old_left, new_left = int(start[2] or 1), int(start[4] or 1)
            continue
        sign = line[:1]
        if sign == '\\':
            continue
        old_left -= sign != '+'
        new_left -= sign != '-'
        if sign in ('+', '-') and line[1:].strip() and len(line) <= BUNDLED_LINE and path and not NOT_FOR_READING.search(path):
            required.append((index, path, sign, line[1:].rstrip('\r')))
    return lines, required


def from_files(pages):
    """A diff made from the API's list of files, for a pull request too big for GitHub to give its diff."""
    text, without = [], {}
    for file in (file for page in pages for file in page):
        if file.get('patch'):
            name = file['filename']
            text += [f'diff --git a/{name} b/{name}', f'--- a/{name}', f'+++ b/{name}', *file['patch'].split('\n')]
        elif file.get('additions', 0) + file.get('deletions', 0) and not NOT_FOR_READING.search(file['filename']):
            without[file['filename']] = file.get('additions', 0)
    return '\n'.join(text), without


def text_of(content):
    if isinstance(content, str):
        return content
    return '\n'.join(part.get('text', '') for part in content or [] if isinstance(part, dict))


def arrived(messages):
    """Every tool output that came back, as lists of lines, and the lines of each file opened with Read."""
    asked, outputs, opened, folder = {}, [], defaultdict(dict), os.environ.get('GITHUB_WORKSPACE', '')
    for message in messages:
        if not isinstance(message, dict):
            continue
        if message.get('type') == 'system' and message.get('cwd'):
            folder = message['cwd']
        content = message['message'].get('content') if isinstance(message.get('message'), dict) else None
        for part in content if isinstance(content, list) else []:
            if not isinstance(part, dict):
                continue
            if part.get('type') == 'tool_use' and part.get('name') == 'Read':
                asked[part.get('id')] = str((part.get('input') or {}).get('file_path', ''))
            elif part.get('type') == 'tool_result' and not part.get('is_error'):
                lines = text_of(part.get('content')).split('\n')
                path = asked.get(part.get('tool_use_id'))
                if path is None:
                    outputs.append(lines)
                    continue
                numbered = [(int(m[1]), m[2]) for m in map(NUMBERED.match, lines) if m]
                outputs.append([line for _, line in numbered])
                opened[os.path.realpath(os.path.join(folder, path))].update(numbered)
    return outputs, opened, folder


def seen_in(lines, outputs):
    """Which lines of the diff came back, in runs of at least RUN lines that are the same and in the same order."""
    places = defaultdict(list)
    for index in range(len(lines) - RUN + 1):
        places[tuple(lines[index:index + RUN])].append(index)
    seen = set()
    for output in outputs:
        at = 0
        while at <= len(output) - RUN:
            best, start = 0, None
            for place in places.get(tuple(output[at:at + RUN]), [])[:500]:
                length = RUN
                while at + length < len(output) and place + length < len(lines) and output[at + length] == lines[place + length]:
                    length += 1
                new = place not in seen
                if length > best or (length == best and new and start in seen):
                    best, start = length, place
            seen.update(range(start, start + best) if best else ())
            at += best or 1
    return seen


def missing(diff, messages, without=None):
    lines, required = parse(diff)
    outputs, opened, folder = arrived(messages)
    seen = seen_in(lines, outputs)
    unread = defaultdict(Counter)
    for index, path, sign, text in required:
        if index not in seen:
            unread[path][sign, text] += 1
    result = {}
    for path, left in unread.items():
        whole = Counter(('+', text.rstrip('\r')) for text in opened.get(os.path.realpath(os.path.join(folder, path)), {}).values())
        count = sum((left - whole).values())
        if count:
            result[path] = count
    for path, added in (without or {}).items():
        left = added - len(opened.get(os.path.realpath(os.path.join(folder, path)), {}))
        if left > 0 or not added:
            result[path] = max(left, 1)
    return len({path for _, path, _, _ in required} | set(without or {})), result


def main(args):
    try:
        without = None
        if args[0] == '--files':
            with open(args[1], encoding='utf-8') as handle:
                diff, without = from_files(json.load(handle))
        else:
            with open(args[0], encoding='utf-8', errors='replace', newline='\n') as handle:
                diff = handle.read()
        with open(args[-1], encoding='utf-8') as handle:
            messages = json.load(handle)
        if not isinstance(messages, list) or not messages:
            raise ValueError('the execution file has no messages')
        total, left = missing(diff, messages, without)
    except (OSError, ValueError, IndexError, TypeError, KeyError, AttributeError) as error:
        print(f'There is no proof of what Claude read: {error!r}')
        return 1
    if left:
        print(f'Claude did not read all of {len(left)} of {total} files: '
              + ', '.join(f'{path} ({count} changed lines unread)' for path, count in list(left.items())[:20])
              + (f' and {len(left) - 20} more' if len(left) > 20 else ''))
        return 1
    print(f'The record shows that Claude read every changed line of {total} files.')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
