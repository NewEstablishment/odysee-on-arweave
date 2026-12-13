"""Check the independent scorer against small, hand-sorted examples."""
import unittest

from scan import analyse, matching_words, tokens


class ScanTest(unittest.TestCase):
    def test_last_token_only(self):
        query = tuple(tokens('Green TE'))
        rows = {'green', 'tea', 'teapot', 'greener'}
        self.assertEqual(matching_words('prefix', query, rows, []), {'green', 'tea', 'teapot'})
        self.assertFalse(matching_words('prefix', query, rows - {'green'}, []))
        self.assertFalse(matching_words('prefix', query, {'green'}, []))

    def test_retained_frequency(self):
        text = 'pearl ' + ' '.join(f'word{i}' for i in range(1000)) + ' pearl'
        counts, _ = analyse({'title': text})
        self.assertEqual(len(counts), 1000)
        self.assertEqual(counts['pearl'], 4)
