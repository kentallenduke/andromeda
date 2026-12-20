#!/usr/bin/env python3
"""Generate Drop-in's compact Unicode data using Python's standard library."""

import argparse
import json
from pathlib import Path
import re
import xml.etree.ElementTree as ET


ROOT = Path(__file__).resolve().parent.parent


def key(text):
    return text.replace('\ufe0f', '')


def annotations(cldr):
    result = {}
    for folder in ('annotations', 'annotationsDerived'):
        for node in ET.parse(cldr / folder / 'en.xml').iter('annotation'):
            entry = result.setdefault(key(node.attrib['cp']), {})
            text = ''.join(node.itertext()).strip()
            if node.get('type') == 'tts':
                entry['n'] = text
            else:
                entry['k'] = [word.strip() for word in text.split('|')]
    return result


def emoji_data(source, cldr, max_version):
    names = annotations(cldr)
    groups, entries, tones = [], [], []
    for line in source.read_text().splitlines():
        if line.startswith('# group: '):
            group = line.split(': ', 1)[1]
            if group != 'Component':
                groups.append(group[0] + group[1:].lower())
        match = re.match(r'^([A-F0-9 ]+); fully-qualified\s+# \S+ E([\d.]+) (.+)$', line)
        if not match or float(match[2]) > max_version:
            continue
        points = [int(point, 16) for point in match[1].split()]
        char = ''.join(map(chr, points))
        entry = {'e': char, 'n': names.get(key(char), {}).get('n', match[3]),
                 'k': names.get(key(char), {}).get('k', []), 'g': len(groups) - 1}
        if any(0x1F3FB <= point <= 0x1F3FF for point in points):
            base = ''.join(chr(point) for point in points if not 0x1F3FB <= point <= 0x1F3FF)
            tones.append((key(base), char))
        else:
            entries.append(entry)
    bases = {key(entry['e']): entry for entry in entries}
    for base, tone in tones:
        if base in bases:
            bases[base].setdefault('t', []).append(tone)
    return {'groups': groups, 'emoji': entries}


def symbols_data(ucd):
    presentation = set()
    for line in (ucd / 'emoji/emoji-data.txt').read_text().splitlines():
        match = re.match(r'^([A-F0-9]+)(?:\.\.([A-F0-9]+))?\s*; Emoji_Presentation\b', line)
        if match:
            presentation.update(range(int(match[1], 16), int(match[2] or match[1], 16) + 1))
    # Miscellaneous Technical is deliberately limited to familiar keyboard/math signs.
    technical = {0x2300, 0x2302, 0x2303, 0x2304, 0x2310, 0x2318, 0x2325, 0x2326,
                 0x2327, 0x2328, 0x232B, 0x238B, 0x23CE}
    ranges = [(0x2190, 0x21FF), (0x2200, 0x22FF), (0x2A00, 0x2AFF),
              (0x20A0, 0x20CF), (0x2100, 0x214F), (0x2150, 0x218F),
              (0x2000, 0x206F), (0x25A0, 0x25FF), (0x2600, 0x27BF)]
    result = []
    for line in (ucd / 'UnicodeData.txt').read_text().splitlines():
        fields = line.split(';')
        point, name, category = int(fields[0], 16), fields[1], fields[2]
        allowed = (any(start <= point <= end for start, end in ranges) or
                   point in technical or 0xA1 <= point <= 0xBF or point in (0xD7, 0xF7) or
                   (0x370 <= point <= 0x3FF and category.startswith('L')))
        if not allowed or point in presentation or category[0] in 'CZ' or name.startswith('<'):
            continue
        # General punctuation excludes invisible formatting and spacing characters.
        if point == 0xAD:
            continue
        result.append({'e': chr(point), 'n': name.lower(), 'k': []})
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--max-version', type=float, default=16.0)
    parser.add_argument('--emoji-test', type=Path, required=True,
                        help='Emoji 18.0 test data: https://www.unicode.org/Public/18.0.0/emoji/emoji-test.txt')
    parser.add_argument('--cldr', type=Path, default=Path('/usr/share/unicode/cldr/common'))
    parser.add_argument('--ucd', type=Path, default=Path('/usr/share/unicode/ucd'))
    parser.add_argument('--output', type=Path, default=ROOT / 'data')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    for filename, data in [('emoji.json', emoji_data(args.emoji_test, args.cldr, args.max_version)),
                           ('symbols.json', symbols_data(args.ucd))]:
        contents = json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n'
        if len(contents.encode()) >= 1_000_000:
            raise ValueError(f'{filename} exceeds 1 MB')
        (args.output / filename).write_text(contents)
        print(f'{filename}: {len(contents.encode())} bytes')


if __name__ == '__main__':
    main()
