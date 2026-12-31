#!/usr/bin/env python3
"""Fails when the execution record does not prove that Claude read every line the pull request changes (FOR-273).

Usage: claude-review-coverage.py <diff of the pull request> <Claude's execution file>

The summary comment only says what Claude claims: in mequeda#322 it said the review was complete with 10 of 29 files read.
Here a changed line counts as read when its text came back to Claude, or to one of its subagents, next to the lines
that surround it in the diff. An added line also counts when Claude opened that exact file and read it there.
Paths and line numbers prove nothing by themselves: only the text that arrived does.
"""
import json
import os
import re
import sys
from collections import defaultdict

# The same list as step 1 of the prompt in claude-review.yml. Whatever is left out is named in the result.
NOT_FOR_READING = re.compile(
    r'(^|/)(package-lock\.json|pnpm-lock\.yaml|Package\.resolved|FinanceDomain\.js)$|\.lock$|\.min\.(js|css)$|(^|/)Generated/')
# A line too long for Read, or a file that Git takes for binary: in code it fails, because something could hide there.
# In anything else it is named and let through.
CODE = re.compile(r'\.(swift|m|mm|h|c|cc|cpp|rs|go|java|kt|js|jsx|mjs|cjs|ts|tsx|py|rb|php|sh|bash|zsh|sql|ya?ml|toml|plist|pbxproj'
                  r'|entitlements|strings|xcconfig|html|svg)$|(^|/)[^./]+$')
MEDIA = re.compile(r'\.(png|jpe?g|gif|webp|heic|ico|icns|pdf|mp4|mov|m4a|mp3|wav|caf|ttf|otf|woff2?|car|zip|gz)$', re.I)
UNREADABLE = 20000
NUMBERED = re.compile(r'^\s*(\d+)(?:\t|→)(.*)$')
HUNK = re.compile(r'^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@')
RUN = 3  # lines in a row that must match the diff


def unquote(path):
    """Git writes a path with accents between quotes, as octal bytes."""
    if not path.startswith('"'):
        return path
    raw = re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), path.strip('"'))
    return re.sub(r'\\(.)', r'\1', raw).encode('latin-1', 'replace').decode('utf-8', 'replace')


def parse(diff):
    """The lines of the diff; for each file, its hunks as (index, sign, text, somebody must read it); and what is left out."""
    lines = [line.rstrip('\r') for line in diff.split('\n')]
    required, left_out, path, old_left, new_left = {}, [], None, 0, 0
    for index, line in enumerate(lines):
        if old_left <= 0 and new_left <= 0:
            start = HUNK.match(line)
            if line.startswith('diff --git '):
                path = unquote(re.split(r' (?="?b/)', line)[-1])[2:]
            elif line.startswith('Binary files ') and CODE.search(path or ''):
                required.setdefault(path, []).append([(index, '+', line, True)])  # code that Git takes for binary
            elif line.startswith('Binary files ') and not MEDIA.search(path or ''):
                left_out.append(f'{path} (binary)')
            elif start:
                old_left, new_left = int(start[2] or 1), int(start[4] or 1)
                if NOT_FOR_READING.search(path or ''):
                    left_out += [path] if path not in left_out else []
                else:
                    required.setdefault(path, []).append([])
            elif line.startswith(('--- ', '+++ ')):
                name = unquote(line[4:].rstrip('\t'))
                if name != '/dev/null':  # the new name wins; a deleted file only has the old one
                    path = name[2:]
            continue
        sign = line[:1]
        if sign == '\\':
            continue
        old_left -= sign != '+'
        new_left -= sign != '-'
        if path in required:
            must = sign in ('+', '-') and bool(line[1:].strip())
            if must and len(line) > UNREADABLE and (sign == '-' or not CODE.search(path)):
                must = False
                name = f'{path} (a line of {len(line)} characters)'
                left_out += [name] if name not in left_out else []
            required[path][-1].append((index, sign, line[1:], must))
    return lines, required, left_out


def text_of(content):
    if isinstance(content, str):
        return content
    return '\n'.join(part.get('text', '') for part in content or [] if isinstance(part, dict))


def segments(lines_by_number):
    """The lines of a file that were read, as stretches without gaps."""
    result, previous = [], None
    for number in sorted(lines_by_number):
        if previous is None or number != previous + 1:
            result.append([])
        result[-1].append(lines_by_number[number])
        previous = number
    return result


def arrived(messages):
    """The outputs that came back to Claude, as lists of lines, and the lines of each file opened with Read."""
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
                lines = [line.rstrip('\r') for line in text_of(part.get('content')).split('\n')]
                path = asked.get(part.get('tool_use_id'))
                if path is None:
                    outputs.append(lines)
                else:
                    found = [NUMBERED.match(line) for line in lines]
                    opened[os.path.realpath(os.path.join(folder, path))].update({int(m[1]): m[2] for m in found if m})
    return outputs, opened, os.path.realpath(folder) if folder else ''


def seen_in(lines, outputs, run=RUN):
    """Which of these lines came back, in runs of at least `run` lines that are the same and in the same order."""
    places = defaultdict(list)
    for index in range(len(lines) - run + 1):
        places[tuple(lines[index:index + run])].append(index)
    seen = set()
    for output in outputs:
        at = 0
        while at <= len(output) - run:
            best, start = 0, None
            for place in places.get(tuple(output[at:at + run]), [])[:500]:
                length = run
                while at + length < len(output) and place + length < len(lines) and output[at + length] == lines[place + length]:
                    length += 1
                if length > best or (length == best and place not in seen and start in seen):
                    best, start = length, place
            seen.update(range(start, start + best) if best else ())
            at += best or 1
    return seen


def missing(diff, messages):
    lines, required, left_out = parse(diff)
    outputs, opened, folder = arrived(messages)
    for path, read in opened.items():
        if folder and path.startswith(folder + os.sep):
            continue
        outputs.extend(segments(read))  # a long diff is saved to a file, and Claude reads that file in parts
    # A huge line comes back cut: its beginning stands for it, so that the lines around it still match.
    huge = {line[:200] for line in lines if len(line) > UNREADABLE}
    short = lambda some: [line[:200] if len(line) > 200 and line[:200] in huge else line for line in some]
    seen = {index for index in seen_in(short(lines), [short(output) for output in outputs]) if not lines[index].startswith('Binary files ')}
    for path, read in opened.items():
        if not (folder and path.startswith(folder + os.sep)):  # when that file is the diff itself, the number is enough
            seen.update(n - 1 for n, text in read.items()
                        if 0 < n <= len(lines) and lines[n - 1] == text and not text.startswith('Binary files '))
    # An added line can also be read in the changed file, together with the lines around it.
    for path, hunks in required.items():
        read = segments(opened.get(os.path.join(folder, path), {}))
        for hunk in hunks if read else []:
            after = [(index, text) for index, sign, text, _ in hunk if sign != '-']
            found = seen_in([text for _, text in after], read, min(RUN, len(after)) or 1)
            seen.update(after[place][0] for place in found)
    # Its beginning is not enough in code.
    seen -= {index for hunks in required.values() for hunk in hunks for index, _, _, must in hunk
             if must and len(lines[index]) > UNREADABLE and not any(lines[index] in output for output in outputs)}
    unread = {}
    for path, hunks in required.items():
        count = sum(must and index not in seen for hunk in hunks for index, _, _, must in hunk)
        if count:
            unread[path] = count
    hidden = any(must and index not in seen and (len(lines[index]) > UNREADABLE or lines[index].startswith('Binary files '))
                 for hunks in required.values() for hunk in hunks for index, _, _, must in hunk)
    return len(required), unread, left_out, hidden


def main(args):
    try:
        with open(args[0], encoding='utf-8', errors='replace', newline='\n') as handle:
            diff = handle.read()
        with open(args[1], encoding='utf-8') as handle:
            messages = json.load(handle)
        if not isinstance(messages, list) or not messages:
            raise ValueError('the execution file has no messages')
        if not diff.strip():
            raise ValueError('the diff of the pull request is empty')
        total, left, left_out, hidden = missing(diff, messages)
    except (OSError, ValueError, IndexError, TypeError, KeyError, AttributeError) as error:
        print(f'There is no proof of what Claude read: {error!r}')
        return 1
    if left:
        print(f'Claude did not read all of {len(left)} of {total} files: '
              + ', '.join(f'{path} ({count} changed lines unread)' for path, count in list(left.items())[:20])
              + (f' and {len(left) - 20} more' if len(left) > 20 else '')
              + ('. In code, a line of more than 20000 characters, or a file that Git takes for binary, cannot be read:'
                 ' write it so that it can.' if hidden else '.'))
        return 1
    if left_out:
        print('Not compared, nobody reads them line by line: ' + ', '.join(left_out))
    print(f'The record shows that Claude read every changed line of {total} files.')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
