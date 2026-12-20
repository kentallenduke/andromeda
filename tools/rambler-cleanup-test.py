"""Exercise the cleanup rules and the recorded prompt references."""

import csv
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from rambler_cleanup import INITIAL_PROMPTS, KINDS, SpeechEnd, clean


class SpeechEndTests(unittest.TestCase):
    def levels(self, end, values, start=100):
        for position, dbfs in enumerate(values, start // 100):
            end.level(dbfs, position * 100)

    def test_loud_levels_follow_a_bounded_noise_floor(self):
        for floor, threshold in [(-70, -50), (-44, -38), (-24, -20)]:
            with self.subTest(floor=floor):
                end = SpeechEnd()
                self.levels(end, [floor] * 10 + [threshold, threshold + 1] * 3)
                self.assertEqual((end.loud, end.last_loud), (3, 1600))
        end = SpeechEnd()
        self.levels(end, [-70] * 2 + [-35] * 28)
        loud = end.loud
        end.level(-31, 3100)
        self.assertEqual(end.loud, loud, 'the 10th percentile follows the room, not its quietest sample')

    def test_speech_from_the_first_level_counts_after_the_floor_drops(self):
        end = SpeechEnd()
        self.levels(end, [-24] * 6 + [-62] * 3)
        self.assertGreaterEqual(end.loud, 3)
        self.assertEqual(end.last_loud, 600)
        end.decoded('Open files', 900)
        self.levels(end, [-62] * 14, 1000)
        self.assertFalse(end.done())
        end.level(-62, 2400)
        self.assertTrue(end.done())

    def test_quiet_needs_word_age_and_coverage(self):
        end = SpeechEnd()
        self.levels(end, [-70] * 4 + [-29] * 6)
        end.decoded('Switch to desk two', 900)
        self.levels(end, [-70] * 17, 1100)
        self.assertFalse(end.done())
        end.decoded('Switch to desk 2', 1600)
        self.assertEqual(end.last_word, 900)
        self.assertFalse(end.done())
        end.level(-70, 2800)
        self.assertTrue(end.done())
        end.decoded('Switch to desk 2 now', 2000)
        self.assertFalse(end.done())
        end.level(-70, 3400)
        self.assertTrue(end.done())

    def test_noisy_room_needs_a_later_decode(self):
        end = SpeechEnd()
        self.levels(end, [-70] * 7 + [-30] * 53)
        self.assertEqual(end.last_loud, end.now, 'the noisy room has no quiet period')
        end.decoded('Turn dark style on', 1000)
        end.decoded('Turn dark style on.', 1999)
        self.assertFalse(end.done())
        end.decoded('Turn dark style on.', 2000)
        self.assertTrue(end.done())

    def test_unfinished_endings_have_longer_pauses(self):
        unfinished = ['a', 'an', 'the', 'and', 'or', 'but', 'to', 'for', 'of', 'with',
                      'at', 'my', 'your', 'from', 'about', 'if', 'um', 'uh', ',', '...']
        for suffix in unfinished + ['on', 'in', 'off']:
            with self.subTest(suffix=suffix):
                end = SpeechEnd()
                text = f'Change that {suffix}'
                self.levels(end, [-70] * 4 + [-28] * 6 + [-70] * 18)
                end.decoded(clean(text), 1000, text)
                self.assertEqual(end.done(), suffix not in unfinished)
                self.levels(end, [-70] * 12, 2900)
                self.assertTrue(end.done())
                self.levels(end, [-28] * 20, 4100)
                end.decoded(clean(text), 2200, text)
                self.assertEqual(end.done(), suffix not in unfinished)
                self.levels(end, [-28] * 10, 6100)
                self.assertTrue(end.done())

    def test_silence_and_levels_only_after_failure(self):
        end = SpeechEnd()
        self.levels(end, [-65] * 79)
        self.assertFalse(end.done())
        end.level(-65, 8000)
        self.assertTrue(end.done())
        end = SpeechEnd()
        self.levels(end, [-65] * 4 + [-26] * 4 + [-65] * 18)
        self.assertFalse(end.done())
        self.assertTrue(end.done(levels_only=True))


class CleanupTests(unittest.TestCase):
    def test_normalize_whitespace(self):
        self.assertEqual(clean(" \t we'll  check \n in  later .\n"), "We'll check in later.")

    def test_single_word_fillers(self):
        self.assertEqual(clean('Um. Umm, uh uhh I, er, erm think hmm we should mm go.'),
                         'I think we should go.')

    def test_clause_fillers(self):
        self.assertEqual(clean('You know we should be there, like, before noon.'),
                         'We should be there before noon.')
        self.assertEqual(clean('Like I think it will rain. You know, we can stay inside.'),
                         'I think it will rain. We can stay inside.')

    def test_literal_phrases(self):
        for phrase in ('I actually liked it', 'I like it', 'no one came', 'you know the answer',
                       'Like it or leave it', 'Like I said we can go', 'Now you know the answer'):
            with self.subTest(phrase=phrase):
                self.assertEqual(clean(phrase), phrase[0].upper() + phrase[1:] + '.')

    def test_repeated_words(self):
        self.assertEqual(clean('I, i think the THE time is right.'), 'I think the time is right.')
        self.assertEqual(clean('we should we should go home.'), 'We should go home.')
        self.assertEqual(clean('we should go, we should go home.'), 'We should go home.')

    def test_deliberate_doubles(self):
        self.assertEqual(clean('I had had that before. I think that that is right.'),
                         'I had had that before. I think that that is right.')

    def test_scratch_that(self):
        self.assertEqual(clean('Keep this sentence. Erase this one, scratch that, write this instead.'),
                         'Keep this sentence. Write this instead.')
        self.assertEqual(clean('Keep this sentence! Erase this one? Scratch that. Write this instead.'),
                         'Keep this sentence! Write this instead.')
        self.assertEqual(clean('Erase this one, scratch that.'), '')
        self.assertEqual(clean('Erase this one, um, scratch that.'), '')

    def test_delete_that(self):
        self.assertEqual(clean('Leave it there. Take it home. Delete that. Walk away slowly.'),
                         'Leave it there. Take it home. Delete that. Walk away slowly.')

    def test_delete_that_in_a_sentence(self):
        self.assertEqual(clean('Please delete that file.'), 'Please delete that file.')

    def test_scratch_that_in_a_sentence(self):
        for sentence in ('I need to scratch that itch.', 'Please scratch that.',
                         'First, scratch that itch.', 'Careful: scratch that.'):
            with self.subTest(sentence=sentence):
                self.assertEqual(clean(sentence), sentence)
        self.assertEqual(clean('Scratch that um.'), 'Scratch that.')

    def test_matching_corrections(self):
        self.assertIn('tuesday', KINDS['weekday'])
        self.assertIn('june', KINDS['month'])
        self.assertIn('noon', KINDS['time'])
        self.assertIn('three', KINDS['number'])
        cases = (
            ('Book Tuesday no wait Thursday for us.', 'Book Thursday for us.'),
            ('June or rather July would work for us.', 'July would work for us.'),
            ('Ask for two hundred and five no 210 copies.', 'Ask for 210 copies.'),
            ('Please arrive at 3:15 p.m. actually noon today.', 'Please arrive at noon today.'),
            ('Let’s meet around three sorry 4 pm on the patio.', 'Let’s meet around 4 pm on the patio.'),
            ('I sent it to Clara Evans I mean Alex Chen for a signature.',
             'I sent it to Alex Chen for a signature.'),
            ('Make it on Tuesday. No, wait, Thursday at noon.', 'Make it on Thursday at noon.'),
        )
        for raw, expected in cases:
            with self.subTest(raw=raw):
                self.assertEqual(clean(raw), expected)

    def test_unmatched_corrections(self):
        for sentence in ('I saw Sam actually yesterday.', 'Maybe Thursday, I mean next week.',
                         'Please bring two, sorry about asking late.', 'Buy 40 or rather noon is fine.',
                         'I can call on Tuesday. No Wednesday is available.'):
            with self.subTest(sentence=sentence):
                self.assertEqual(clean(sentence), sentence)

    def test_spoken_formats(self):
        self.assertEqual(clean('Packing list, NEW LINE socks new line coats. New paragraph. leave at noon'),
                         'Packing list\nSocks\nCoats.\n\nLeave at noon.')
        self.assertEqual(clean('Please renew line service'), 'Please renew line service.')
        self.assertEqual(clean('Check the new paragraphs'), 'Check the new paragraphs.')

    def test_spacing_capitalization_and_final_period(self):
        self.assertEqual(clean('right ,we can go ! is that okay? yes , we can go ,'),
                         'Right, we can go! Is that okay? Yes, we can go.')
        self.assertEqual(clean('bye now'), 'Bye now')
        self.assertEqual(clean('we need 20'), 'We need 20.')

    def test_punctuated_whisper_output(self):
        self.assertEqual(clean("Um, so let's meet on Tuesday. No wait, Thursday at, uh, three."),
                         "So let's meet on Thursday at three.")

    def test_prompt_references(self):
        with (ROOT / 'tools/rambler-bench/prompts.tsv').open(encoding='utf-8', newline='') as source:
            rows = list(csv.DictReader(source, delimiter='\t'))
        scripted = [row for row in rows if row['kind'] == 'scripted']
        self.assertEqual(len(scripted), 14)
        self.assertEqual(sum(row['kind'] == 'free' for row in rows), 6)
        self.assertEqual([row['id'] for row in rows if row['kind'] == 'silence'], ['z01', 'z02'])
        for row in scripted:
            with self.subTest(id=row['id']):
                self.assertEqual(clean(row['spoken']), row['expected'].replace(r'\n', '\n'))

    def test_non_english_skips_english_rules(self):
        cases = (
            ('de', '  die   die  ', 'die die'),
            ('es', '  no,  espera  ', 'no, espera'),
            ('fr', "  C'est,  like,  bon.  ", "C'est, like, bon."),
            ('fr', '  Bonjour\u202f!  ', 'Bonjour\u202f!'),
            ('it', '  Um,  scratch that.  New line  ', 'Um, scratch that. New line'),
            ('nl', '\t Hallo \n  wereld \r\n', 'Hallo wereld'),
            ('pt', '   ', ''),
        )
        for language, raw, expected in cases:
            with self.subTest(language=language, raw=raw):
                self.assertEqual(clean(raw, language), expected)
        self.assertEqual(clean("Um, let's meet on Tuesday. No wait, Thursday.", 'en'),
                         "Let's meet on Thursday.")

    def test_cjk_cleanup_and_hint_suppression(self):
        cases = (
            ('zh-hans', '我 用 Linux 写 代码', '我用 Linux 写代码'),
            ('zh-hans', '你好, 世界! 真的吗? 是: 的; 好了.', '你好，世界！真的吗？是：的；好了。'),
            ('zh-hant', '價格 是 3.5 元, 共 10,000 元.', '價格是 3.5 元，共 10,000 元。'),
            ('zh-hans', '支持 Wi-Fi 6, 7 标准.', '支持 Wi-Fi 6, 7 标准。'),
            ('zh-hans', '版本.5 和 \U00020000 \U00020001', '版本.5 和\U00020000\U00020001'),
            ('ja', '東京, 京都. 大阪! 質問? 備考: メモ; ラーメン を 食べる.',
             '東京、京都。大阪！質問？備考：メモ；ラーメンを食べる。'),
            ('ja', 'Wi-Fi 6, 7 と 3.5 と 10,000 円.', 'Wi-Fi 6, 7 と 3.5 と 10,000 円。'),
            ('ja', '日々, 雨.', '日々、雨。'),
            ('ja', '今日　は 雨です.', '今日は雨です。'),
            ('ja', '〇 一 〻 ｱｲｳ, ｴｵ.', '〇一〻ｱｲｳ、ｴｵ。'),
            ('zh-hans', '价格 是 3.５ 元, 版本.５.', '价格是 3.５ 元，版本.５.'),
        )
        for language, raw, expected in cases:
            with self.subTest(language=language, raw=raw):
                self.assertEqual(clean(raw, language), expected)
        for language, prompt in INITIAL_PROMPTS.items():
            with self.subTest(hint=language):
                self.assertEqual(clean(prompt, language), '')
                stripped = prompt.replace('、', ', ').replace('，', ', ').replace('。', '.')
                self.assertEqual(clean(f'  {stripped}  ', language), '')
                plain = prompt.replace('、', '').replace('，', '').replace('。', '')
                self.assertEqual(clean(plain, language), '')


if __name__ == '__main__':
    unittest.main()
