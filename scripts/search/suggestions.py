"""Replay title stems and paged text requests against a local candidate."""
import bisect
import collections
import hashlib
import http.client
import itertools
import json
import os
import random
import re
from pathlib import Path
import sys
import time

from parity import PORT

# A high-volume channel present in both the original and resampled corpus.
CHANNEL = '9ea16359beea98e6b69a1e61893c46f04e8c5d9f'
HEADERS = {'accept': 'application/json', 'accept-bundle': 'true',
           'content-type': 'application/json', 'cache-control': 'no-cache, no-store'}
FILTERS = {'plain': {}, 'safe': {'nsfw': 0}, 'channel': {'type': 'channel'},
           'both': {'type': 'channel', 'nsfw': 0}}
STEMS = ['how', 'the', 'new', 'game', 'music', 'news', 'bitcoin', 'minecraft',
         'review', 'trump', 'live', 'tutorial', 'odysee', 'linux', 'crypto']
TEXT = {
    'all': ['the', 'the and', 'music video', 'how to', 'in go', 'in the'],
    'phrase': ['how to', 'of the', 'in the', 'what is', 'in go', 'music video'],
    'prefix': ['th', 'in', 'ne', 'game', 'music', 'the']
}
RARE = {'all': ['photosynthesis', 'the photosynthesis', 'quokka'],
        'phrase': ['and photosynthesis', 'of photosynthesis', 'the quokka'],
        'prefix': ['photosynthesi', 'the photosynthesi', 'quokk']}


def draw():
    """Reproduce the title-weighted probe, before analysis size limits."""
    from scan import FIELDS, tokens

    assert os.environ.get('PYTHONHASHSEED') == '0'
    title = collections.Counter()
    vocabulary = set()
    address = re.compile(r'(?:[a-z][a-z0-9+.-]*://|www\.|\b(?:[a-z0-9-]{1,63}\.)+[a-z]{2,24}/)\S+')
    for path in sorted((Path(os.environ['SEARCH_BENCH'])/'real').glob('*.json')):
        with path.open() as f:
            for row in json.load(f)['results']:
                if row.get('source_system') != 'legacy-chainquery':
                    continue
                if not row.get('immutable_id') or row['immutable_id'] != row.get('legacy_outpoint'):
                    continue
                for field in FIELDS:
                    raw = row.get(field)
                    for part in raw if isinstance(raw, list) else [raw]:
                        if isinstance(part, str):
                            words = set(tokens(part, address))
                            vocabulary.update(words)
                            if field == 'title':
                                title.update(words)
    assert title, 'no legacy titles in the snapshot'
    candidates = [w for w in title if w.isascii() and w.isalpha() and len(w) >= 3]
    sample = random.Random(20261213).choices(candidates, weights=[title[w] for w in candidates], k=400)
    vocab = sorted(vocabulary)
    print(len(title), len(vocab), file=sys.stderr)
    for length in [2, 3, 4, 5, 6, 7, 8, 'whole']:
        for word in sample:
            if length != 'whole' and len(word) < length:
                continue
            stem = word if length == 'whole' else word[:length]
            count = bisect.bisect_left(vocab, stem + chr(0x10ffff)) - bisect.bisect_left(vocab, stem)
            yield str(length), stem, count


def suggestions(sample):
    for length, word, count in sample:
        for size, name in itertools.product([5, 10, 15, 20], FILTERS):
            yield (length, count, name, 1, dict(q=word, mode='prefix', limit=size), FILTERS[name])


def pages():
    for sort in ['relevance', 'newest', 'oldest']:
        filters = {'safe': {'nsfw': 0}, 'one': {'channel': CHANNEL},
                   'scoped': {'nsfw': 0, 'channel': CHANNEL}}
        for name, where in filters.items():
            if sort == 'newest':
                where['until'] = 1797173915
            for group, cases in [('common', TEXT), ('rare', RARE)]:
                for mode, words in cases.items():
                    for word in words:
                        yield (group, None, name, 5, dict(q=word, mode=mode, limit=20, sort=sort), where)


def measure(conn, trial, case):
    group, count, name, depth, body, where = case
    args = body.copy()
    if where:
        args['where'] = json.dumps(where, separators=(',', ':'))
    previous = set()
    for page in range(1, depth + 1):
        payload = json.dumps(args).encode()
        start = time.perf_counter_ns()
        conn.request('POST', '/~search-index@1.0/query', payload, HEADERS)
        response = conn.getresponse()
        raw = response.read()
        elapsed = (time.perf_counter_ns()-start)//1000
        data = json.loads(raw)
        ids = data.get('ids', [])
        assert response.status in (200, 400, 422, 503), (response.status, raw[:120])
        if response.status == 200:
            assert isinstance(data['ids'], list) and len(ids) <= body['limit']
            assert not previous.intersection(ids) and len(set(ids)) == len(ids)
            previous.update(ids)
        else:
            assert not ids and 'body' in data
        yield dict(trial=trial, group=group, breadth=count, filters=name, page=page,
                   code=response.status, reason=data.get('body'), us=elapsed, n=len(ids),
                   digest=hashlib.sha256(json.dumps(ids).encode()).hexdigest()[:20],
                   load=os.getloadavg()[0], **body)
        if not data.get('cursor'):
            break
        assert ids and data['cursor'] != args.get('cursor')
        args['cursor'] = data['cursor']


def run(cases):
    assert cases, 'empty sample'
    # Leave headroom under the demo's 10,000 requests per minute.
    starts = collections.deque(maxlen=8900)
    conn = http.client.HTTPConnection('127.0.0.1', PORT, timeout=120)
    expected = {}
    try:
        for trial in range(1, 4):
            random.Random(20261213+trial).shuffle(cases)
            for case in cases:
                if len(starts) == starts.maxlen:
                    time.sleep(max(0, starts[0]+60-time.monotonic()))
                replies = []
                for row in measure(conn, trial, case):
                    starts.append(time.monotonic())
                    replies.append((row['code'], row['reason'], row['n'], row['digest']))
                    print(json.dumps(row, separators=(',', ':')), flush=True)
                key = json.dumps(case, sort_keys=True)
                assert replies == expected.setdefault(key, replies), case
    finally:
        conn.close()


if __name__ == '__main__':
    if sys.argv[1] == 'draw':
        print(json.dumps(list(draw())))
    elif sys.argv[1] == 'text':
        run(list(pages()))
    elif sys.argv[1] == 'examples':
        run(list(suggestions([('examples', w, None) for w in STEMS])))
    elif sys.argv[1] == 'sample':
        with open(sys.argv[2]) as f:
            run(list(suggestions(json.load(f))))
    else:
        raise ValueError(sys.argv[1])
