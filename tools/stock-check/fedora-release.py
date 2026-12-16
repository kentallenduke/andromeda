#!/usr/bin/python3 -I
"""Read a Koji directory listing on stdin and print the highest Fedora release."""
from html.parser import HTMLParser
import re
import sys


class Releases(HTMLParser):
    def __init__(self):
        super().__init__()
        self.releases = set()

    def handle_starttag(self, tag, attrs):
        if tag != 'a':
            return
        href = dict(attrs).get('href') or ''
        match = re.fullmatch(r'(?:\./)?([0-9]+)\.fc([0-9]+)/?', href)
        if match:
            self.releases.add((int(match[2]), int(match[1]), f'{match[1]}.fc{match[2]}'))


listing = Releases()
listing.feed(sys.stdin.read())
if not listing.releases:
    sys.exit('fetch.sh: no Fedora release found in the Koji listing')
print(max(listing.releases)[2])
