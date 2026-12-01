#!/usr/bin/env python3
"""Build the drawer dictionary from the pinned Open English WordNet release."""

import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import struct
import unicodedata
import xml.etree.ElementTree as ET


ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / 'data/dictionary/oewn-2025.bin'
SOURCE_SHA256 = '9ca6d1dcb75f822fdd66617f7d9da48142ace38dd544d6ad5e2feca1674ad3fe'
MAGIC = b'ANDICT1\n'
CHUNK_SIZE = 64 * 1024
PARTS = 'nvar'
PUNCTUATION = str.maketrans("’‘-_–", "''   ")


def normalize_key(text):
    text = unicodedata.normalize('NFKC', text).lower().translate(PUNCTUATION)
    # Match Unicode White_Space as used by the GJS reader.
    return re.sub(r'[^\S\x1c-\x1f]+', ' ', text).strip(' ')


def read_wordnet(source):
    words, forms, synsets = {}, {}, {}
    with gzip.open(source) as xml:
        parents = []
        for event, node in ET.iterparse(xml, events=('start', 'end')):
            if event == 'start':
                parents.append(node)
                continue
            parents.pop()
            if node.tag == 'LexicalEntry':
                lemma = node.find('Lemma')
                word = lemma.attrib['writtenForm']
                pos = lemma.attrib['partOfSpeech'].replace('s', 'a')
                ipa, parts = words.setdefault(word, ('', {}))
                if not ipa:
                    ipa = lemma.findtext('Pronunciation', '').strip().strip('/')
                    words[word] = (ipa, parts)
                senses = parts.setdefault(pos, [])
                senses.extend(sense.attrib['synset'] for sense in node.iterfind('Sense'))
                for form in node.iterfind('Form'):
                    forms.setdefault(normalize_key(form.attrib['writtenForm']), normalize_key(word))
            elif node.tag == 'Synset':
                synsets[node.attrib['id']] = [
                    node.findtext('Definition'), node.findtext('Example', ''),
                ]
            else:
                continue
            node.clear()
            parents[-1].remove(node)
    return words, forms, synsets


def dictionary_entries(words, forms, synsets):
    entries = {}
    # Stable sorting preserves release order among written variants of the same case.
    for word in sorted(words, key=lambda word: word != word.lower()):
        ipa, parts = words[word]
        entry = {'w': word}
        if ipa:
            entry['i'] = ipa
        entry['p'] = [
            [pos, len(parts[pos]), [synsets[sense] for sense in parts[pos][:3]]]
            for pos in sorted(parts, key=lambda pos: (-len(parts[pos]), PARTS.index(pos)))
        ]
        entries.setdefault(normalize_key(word), []).append(entry)
    for key, variants in entries.items():
        if len(variants) == 1:
            entries[key] = variants[0]
    for form, base in forms.items():
        entries.setdefault(form, {'r': base})
    return entries


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def compress(rows):
    data = io.BytesIO()
    with gzip.GzipFile(fileobj=data, filename='', mode='wb', mtime=0) as stream:
        stream.write(b'{' + b','.join(rows) + b'}')
    return data.getvalue()


def encode_chunks(entries):
    chunks, rows = [], []
    first_key, size = None, 2
    # The JS reader compares strings in UTF-16 code unit order.
    for key in sorted(entries, key=lambda key: key.encode('utf-16-be')):
        row = encode(key) + b':' + encode(entries[key])
        if rows and size + 1 + len(row) > CHUNK_SIZE:
            chunks.append((first_key, compress(rows)))
            rows, size = [], 2
        if not rows:
            first_key = key
        size += bool(rows) + len(row)
        rows.append(row)
    if rows:
        chunks.append((first_key, compress(rows)))
    return chunks


def build(source):
    chunks = encode_chunks(dictionary_entries(*read_wordnet(source)))
    index = {
        'source': 'Open English WordNet 2025',
        'license': 'CC BY 4.0',
        'sha256': SOURCE_SHA256,
        'chunks': [],
    }
    # The decimal offsets affect the index length and hence the offsets themselves.
    index_length = 0
    while True:
        offset = len(MAGIC) + 4 + index_length
        index['chunks'] = []
        for key, data in chunks:
            index['chunks'].append([key, offset, len(data)])
            offset += len(data)
        encoded = encode(index)
        if len(encoded) == index_length:
            break
        index_length = len(encoded)
    return MAGIC + struct.pack('<I', index_length) + encoded + b''.join(
        data for _, data in chunks), len(chunks)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--check', action='store_true', help='compare against the bundled file')
    args = parser.parse_args()
    with args.source.open('rb') as source:
        digest = hashlib.file_digest(source, 'sha256').hexdigest()
    if digest != SOURCE_SHA256:
        parser.error(f'{args.source}: expected SHA-256 {SOURCE_SHA256}, got {digest}')

    table = json.loads((ROOT / 'tools/data/dictionary-normalization.json').read_text(encoding='utf-8'))
    for original, expected in table:
        if normalize_key(original) != expected:
            parser.error(f'normalization failed for {original!r}')

    data, count = build(args.source)
    if args.check:
        if not OUTPUT.is_file() or OUTPUT.read_bytes() != data:
            parser.error(f'{OUTPUT.relative_to(ROOT)} differs from regenerated data')
    else:
        OUTPUT.parent.mkdir(parents=True, exist_ok=True)
        OUTPUT.write_bytes(data)
    print(f'{OUTPUT.relative_to(ROOT)}: {len(data):,} bytes, {count} chunks')


if __name__ == '__main__':
    main()
