"""Shared dictation audio gate and deterministic transcript cleanup."""

from array import array
import math
import re
import sys
import unicodedata


SAMPLE_RATE = 16_000
ENERGY_FLOOR_DBFS = -50
MIN_AUDIO_SAMPLES = SAMPLE_RATE * 300 // 1000


def pcm_samples(pcm):
    samples = array('h', pcm)
    if sys.byteorder != 'little':
        samples.byteswap()
    return samples


def pcm_rms(pcm):
    samples = pcm_samples(pcm)
    if not samples:
        return 0.0
    return math.sqrt(sum(sample * sample for sample in samples) / len(samples)) / 32768


def passes_audio_gate(pcm):
    return len(pcm) >= MIN_AUDIO_SAMPLES * 2 and pcm_rms(pcm) >= 10 ** (ENERGY_FLOOR_DBFS / 20)


_ONES = 'one two three four five six seven eight nine'.split()
_TEENS = ('ten eleven twelve thirteen fourteen fifteen sixteen seventeen '
          'eighteen nineteen').split()
_TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split()
_SCALES = 'thousand million billion trillion'.split()
KINDS = {
    'weekday': frozenset('monday tuesday wednesday thursday friday saturday sunday'.split()),
    'month': frozenset(('january february march april may june july august september '
                        'october november december').split()),
    'time': frozenset(('noon', 'midnight')),
    'number': frozenset(['zero', *_ONES, *_TEENS, *_TENS, 'hundred', *_SCALES]),
}

_DIGITS = r'\d+(?:,\d{3})*(?:\.\d+)?'
_CLOCK = r'(?:[01]?\d|2[0-3]):[0-5]\d'
_AM_PM = r'(?i:[ap](?:m|\.m\.))'
_WORD = r"[^\W\d_]\w*(?:['’\-][^\W\d_]\w*)*"
_TOKEN = re.compile(rf'(?i:[ap]\.m\.)|{_CLOCK}|{_DIGITS}|{_WORD}|\.\.\.|\S')

_HOUR_WORDS = {'zero', *_ONES, *_TEENS[:3]}
_HOUR = '|'.join(['0?[0-9]', '1[0-2]', *sorted(_HOUR_WORDS)])
_TIME = re.compile(rf'(?:{_CLOCK}(?: ?{_AM_PM})?|(?:{_HOUR}) ?{_AM_PM})')
_UNDER_HUNDRED = rf"(?:{'|'.join(_ONES + _TEENS)}|(?:{'|'.join(_TENS)})(?:[ -](?:{'|'.join(_ONES)}))?)"
_HUNDREDS = rf"(?:(?:{'|'.join(_ONES)}) hundred(?: (?:and )?{_UNDER_HUNDRED})?|{_UNDER_HUNDRED})"
_NUMBER = re.compile(rf"(?:{_DIGITS}|zero|{_HUNDREDS}(?: (?:{'|'.join(_SCALES)})(?: (?:and )?{_HUNDREDS})?)?)")
_NAME_EXCLUSIONS = {'I', 'A', 'An', 'The', 'It', 'He', 'She', 'We', 'They', 'You'}

_FILLERS = set('um umm uh uhh er erm hmm mm'.split())
_CLAUSE_CUES = set(("i we she he they you there so well anyway let's i'm you're we're "
                    "they're he's she's it's").split())
_ENDS = {'.', '!', '?', '…', '...'}
_CLAUSE_BREAKS = _ENDS | {',', ':', ';', '—'}
_SCRATCH_BOUNDARIES = {'.', '!', '?', ','}
_NO_SPACE_BEFORE = _ENDS | {',', ':', ';', ')', ']', '}', '”', '’', '%'}
_NO_SPACE_AFTER = {'(', '[', '{', '“', '‘', '$', '#'}
_DOUBLES = {'had', 'that'}
_MARKERS = (('no', ',', 'wait'), ('no', 'wait'), ('i', 'mean'), ('or', 'rather'),
            ('actually',), ('sorry',), ('no',))


def _is_word(token):
    return token[0].isalnum()


def _remove_fillers(tokens):
    words = [token.casefold() for token in tokens]
    kept = []
    index = 0
    while index < len(tokens):
        word = words[index]
        if word in _FILLERS:
            end = index + 1
        elif words[index:index + 2] == ['you', 'know']:
            end = index + 2
        elif word == 'like':
            end = index + 1
        else:
            kept.append(tokens[index])
            index += 1
            continue

        comma = words[end:end + 1] == [',']
        clause_start = not kept or kept[-1] in _CLAUSE_BREAKS
        cue = (end + 1 < len(words) and words[end].replace('’', "'") in _CLAUSE_CUES and
               _is_word(words[end + 1]))
        if word == 'like' and words[end + 1:end + 2] in (['said'], ['mentioned']):
            cue = False
        if word in _FILLERS or comma or (clause_start and cue):
            if comma:
                if kept and kept[-1] == ',':
                    kept.pop()
                end += 1
            if (not kept or kept[-1] in _ENDS) and end < len(words) and words[end] in _ENDS:
                end += 1
            index = end
        else:
            kept.extend(tokens[index:end])
            index = end
    return kept


def _collapse_repeats(tokens):
    kept = []
    for token in tokens:
        kept.append(token)
        if not _is_word(token):
            continue
        for width in (3, 2, 1):
            right = len(kept) - width
            left_end = right - (right > 0 and kept[right - 1] == ',')
            left = left_end - width
            if left < 0 or not all(map(_is_word, kept[right:])):
                continue
            repeated = [word.casefold() for word in kept[right:]]
            if repeated != [word.casefold() for word in kept[left:left_end]]:
                continue
            if width == 1 and repeated[0] in _DOUBLES:
                if left == 0 or kept[left - 1].casefold() != repeated[0]:
                    continue
            del kept[left_end:]
            break
    return kept


def _scratch(tokens):
    kept = []
    index = 0
    while index < len(tokens):
        if (tokens[index].casefold() == 'scratch' and
                (index == 0 or tokens[index - 1] in _SCRATCH_BOUNDARIES) and
                index + 1 < len(tokens) and tokens[index + 1].casefold() == 'that' and
                (index + 2 == len(tokens) or tokens[index + 2] in _SCRATCH_BOUNDARIES)):
            while kept and kept[-1] in _CLAUSE_BREAKS:
                kept.pop()
            while kept and kept[-1] not in _ENDS:
                kept.pop()
            index += 2
            while index < len(tokens) and tokens[index] in _CLAUSE_BREAKS:
                index += 1
        else:
            kept.append(tokens[index])
            index += 1
    return kept


def _kinds(tokens):
    if not all(map(_is_word, tokens)):
        return set()
    phrase = ' '.join(tokens).casefold()
    kinds = {kind for kind in ('weekday', 'month', 'time') if phrase in KINDS[kind]}
    if _TIME.fullmatch(phrase) or phrase in _HOUR_WORDS or re.fullmatch(r'0?[0-9]|1[0-2]', phrase):
        kinds.add('time')
    if _NUMBER.fullmatch(phrase):
        kinds.add('number')
    if not kinds and all(word[0].isupper() and word not in _NAME_EXCLUSIONS and
                         all(word.casefold() not in vocabulary for vocabulary in KINDS.values())
                         for word in tokens):
        kinds.add('name')
    return kinds


def _typed_span(tokens, edge, before):
    for width in range(min(8, edge if before else len(tokens) - edge), 0, -1):
        span = tokens[edge - width:edge] if before else tokens[edge:edge + width]
        kinds = _kinds(span)
        if kinds:
            return width, kinds
    return 0, set()


def _correct(tokens):
    words = tuple(token.casefold() for token in tokens)
    kept = []
    index = 0
    while index < len(tokens):
        marker = next((marker for marker in _MARKERS if words[index:index + len(marker)] == marker), ())
        if marker and kept:
            end = index + len(marker)
            if end < len(tokens) and tokens[end] in {',', ':', '—'}:
                end += 1
            previous = len(kept)
            if kept[-1] in _CLAUSE_BREAKS and (marker != ('no',) or kept[-1] == ','):
                previous -= 1
            old_width, old_kinds = _typed_span(kept, previous, before=True)
            new_width, new_kinds = _typed_span(tokens, end, before=False)
            if old_kinds & new_kinds:
                del kept[previous - old_width:]
                kept.extend(tokens[end:end + new_width])
                index = end + new_width
                continue
        kept.append(tokens[index])
        index += 1
    return kept


def _format_breaks(tokens):
    kept = []
    index = 0
    while index < len(tokens):
        if (tokens[index].casefold() == 'new' and index + 1 < len(tokens) and
                tokens[index + 1].casefold() in ('line', 'paragraph')):
            if kept and kept[-1] == ',':
                kept.pop()
            kept.append('\n' if tokens[index + 1].casefold() == 'line' else '\n\n')
            index += 2
            while index < len(tokens) and tokens[index] in _CLAUSE_BREAKS:
                index += 1
        else:
            kept.append(tokens[index])
            index += 1
    return kept


def _render(tokens):
    parts = []
    previous = ''
    start = True
    in_quotes = False
    words = 0
    for index, token in enumerate(tokens):
        if token == ',':
            following = tokens[index + 1:index + 2]
            if (not previous or previous.isspace() or previous in _CLAUSE_BREAKS or
                    not following or following[0].isspace() or following[0] in _CLAUSE_BREAKS):
                continue
        if _is_word(token):
            words += 1
            if start:
                token = token[0].upper() + token[1:]
                start = False
        if token.isspace() or token in _ENDS:
            start = True
        closing_quote = token == '"' and in_quotes
        if (parts and not previous.isspace() and not token.isspace() and
                token not in _NO_SPACE_BEFORE and previous not in _NO_SPACE_AFTER and
                not (previous == '"' and in_quotes) and not closing_quote):
            parts.append(' ')
        parts.append(token)
        if token == '"':
            in_quotes = not in_quotes
        previous = token
    result = ''.join(parts).strip()
    if words >= 3 and result and result[-1].isalnum():
        result += '.'
    return result


INITIAL_PROMPTS = {
    'ja': '以下は、句読点を含む日本語の文章です。',
    'zh-hans': '以下是普通话的句子，使用简体中文。',
    'zh-hant': '以下是普通話的句子，使用繁體中文。',
}
_CJK_CHAR = (r'\u3005\u3007\u303b\u3040-\u309f\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff'
             r'\uf900-\ufaff\uff66-\uff9f\U00020000-\U000323af、。，？！：；')
_CJK_PUNCT = {',': '，', '?': '？', '!': '！', ':': '：', ';': '；', '.': '。'}
_CJK_PUNCT_RE = re.compile(rf'(?<=[{_CJK_CHAR}])([,?!:;]|\.(?!\d))')
_CJK_SPACE_RE = re.compile(rf'(?<=[{_CJK_CHAR}])[ \u3000]+(?=[{_CJK_CHAR}])')


def _strip_punctuation_and_spaces(text):
    return ''.join(ch for ch in text if not ch.isspace() and not unicodedata.category(ch).startswith('P'))


_NORMALIZED_PROMPTS = {code: _strip_punctuation_and_spaces(prompt) for code, prompt in INITIAL_PROMPTS.items()}


def clean(raw: str, language: str = 'en') -> str:
    if language != 'en':
        text = re.sub(r'[ \t\r\n]+', ' ', raw).strip()
        if language in INITIAL_PROMPTS:
            if _strip_punctuation_and_spaces(text) == _NORMALIZED_PROMPTS[language]:
                return ''
            text = _CJK_PUNCT_RE.sub(
                lambda match: '、' if language == 'ja' and match[1] == ',' else _CJK_PUNCT[match[1]], text)
            text = _CJK_SPACE_RE.sub('', text)
        return text
    tokens = _TOKEN.findall(raw)
    tokens = _scratch(tokens)
    tokens = _remove_fillers(tokens)
    tokens = _collapse_repeats(tokens)
    tokens = _correct(tokens)
    return _render(_format_breaks(tokens))


_UNFINISHED = frozenset('a an the and or but to for of with at my your from about if um uh'.split())


class SpeechEnd:
    """Track the endpoint in milliseconds of recorded audio."""

    def __init__(self):
        self.levels = []
        self.now = 0
        self.loud = 0
        self.last_loud = 0
        self.last_word = 0
        self.words = 0
        self.covered = 0
        self.unfinished = False

    def level(self, dbfs, position):
        self.now = position
        self.levels.append((dbfs, position))
        levels = sorted(level for level, _ in self.levels)
        index, fraction = divmod(len(levels) - 1, 10)
        floor = levels[index]
        if fraction:
            floor += (levels[index + 1] - floor) * fraction / 10
        threshold = max(-50, min(-20, floor + 6))
        self.loud = self.last_loud = 0
        for level, at in self.levels:
            if level > threshold:
                self.loud += 1
                self.last_loud = at

    def decoded(self, text, position, raw=None):
        words = sum(_is_word(token) for token in _TOKEN.findall(text))
        if words != self.words:
            self.words = words
            self.last_word = position
        self.covered = position
        # Cleanup removes trailing fillers and commas, which still matter for pauses.
        ending = (text if raw is None else raw).rstrip()
        tokens = _TOKEN.findall(ending)
        last = next((token.casefold() for token in reversed(tokens) if _is_word(token)), '')
        self.unfinished = ending.endswith((',', '...', '…')) or last in _UNFINISHED

    def covers_tail(self, position):
        return self.covered >= min(position, self.last_loud + 250)

    def done(self, levels_only=False):
        quiet = self.now - self.last_loud
        if levels_only and self.loud:
            return quiet >= 1800
        if not self.words:
            return self.now >= 8000
        return ((quiet >= (3000 if self.unfinished else 1800) and
                 self.now - self.last_word >= 1400 and self.covered >= self.last_loud) or
                (self.now - self.last_word >= (6000 if self.unfinished else 5000) and
                 self.covered - self.last_word >= 1000))
