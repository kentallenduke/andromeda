"""Exercise the cleanup rules and the recorded prompt references."""

import csv
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from rambler_cleanup import KINDS, clean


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


if __name__ == '__main__':
    unittest.main()
