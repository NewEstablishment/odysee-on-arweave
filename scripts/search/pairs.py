"""Sample ordered word pairs, then check first pages over loopback HTTP."""
import collections
import http.client
import itertools
import json
import os
from pathlib import Path
import random
import sys
import time


WORDS = """the and to of in on for is this you with it be your that are as at we
my or from by can all not if how have more was do they their up an about no
but one has like so what out me go when new now our get will his make who just some""".split()
REPORTED = (
    'not you;if from;their of;by but;for get;by in;of is;in are;from has;how more;'
    'they that;by do;we of;no be;we and;or up;an about;not can;my with'
).split(';')
CONTROLS = REPORTED + ['of the', 'to be', 'how to', 'in go']
SORTS = ('newest', 'relevance', 'oldest')
BASE = Path(os.environ['SEARCH_BENCH'])


def sample():
    assert len(set(WORDS)) == len(WORDS) == 58
    population = [' '.join(p) for p in itertools.permutations(WORDS, 2)]
    return random.Random(20261213).sample(population, 1024)


def request(conn, q, sort, limit, expected, cursor=None, offset=0):
    params = dict(q=q, mode='phrase', sort=sort, limit=limit)
    if cursor:
        params['cursor'] = cursor
    headers = {'accept': 'application/json', 'content-type': 'application/json',
               'accept-bundle': 'true', 'cache-control': 'no-cache, no-store'}
    start = time.monotonic_ns()
    conn.request('POST', '/~search-index@1.0/query', json.dumps(params).encode(), headers)
    response = conn.getresponse()
    data = response.read()
    us = (time.monotonic_ns() - start) // 1000
    page = json.loads(data)
    if response.status == 422:
        assert page['body'] == 'query-budget-exceeded' and 'ids' not in page and 'cursor' not in page
        return 422, 0, None, us
    assert response.status == 200, (params, response.status, data[:120])
    assert len(page['ids']) == len(page['scores'])
    hits = list(zip(page['ids'], page['scores']))
    count = len(hits)
    more = page.get('cursor')
    if 'cursor' in page:
        assert isinstance(more, str) and more and more != cursor, params
    assert count <= limit and hits == [tuple(x) for x in expected[sort][offset:offset + count]], params
    if count < limit:
        if more:
            assert sort != 'relevance' and count > 0, params
        else:
            assert offset + count == expected['count'], params
    else:
        assert more, params
    return 200, count, more, us


def walk(conn, expected):
    for q, sort in itertools.product(REPORTED, SORTS):
        cursor = None
        count = pages = 0
        while True:
            status, size, cursor, _ = request(conn, q, sort, 20, expected[q], cursor, count)
            assert status == 200, (q, sort, count, status)
            count += size
            pages += 1
            if not cursor:
                print(json.dumps([q, sort, pages, count]))
                break


def check(action):
    expected = json.loads((BASE / 'pair-results.json').read_text())
    port = int(os.environ['HB_PORT'])
    assert 19400 <= port <= 19419
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=60)
    try:
        if action == 'walk':
            return walk(conn, expected)
        for name, words in [('sample', sample()), ('controls', CONTROLS)]:
            cases = [(q, s, 20) for q in words for s in SORTS]
            if name == 'controls':
                cases += [('not you', s, k) for s, k in zip(SORTS, (100, 100, 7))]
            seen = {}
            for trial in range(3):
                random.Random(77113 + trial).shuffle(cases)
                totals = collections.Counter()
                for key in cases:
                    q, sort, limit = key
                    status, size, more, us = request(conn, *key, expected[q])
                    result = status, size, bool(more)
                    assert seen.setdefault(key, result) == result, key
                    totals[sort, limit, status] += 1
                    print(json.dumps([name, trial, q, sort, limit, *result, us, os.getloadavg()[0]]))
                print(name, trial, totals, file=sys.stderr, flush=True)
    finally:
        conn.close()


if __name__ == '__main__':
    if sys.argv[1:] == ['sample']:
        (BASE / 'pairs.json').write_text(json.dumps(sorted(set(sample() + CONTROLS))))
    elif sys.argv[1:] in (['check'], ['walk']):
        check(sys.argv[1])
    else:
        sys.exit('Expected sample, check or walk')
