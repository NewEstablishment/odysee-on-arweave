"""Check complete chronological walks against the independently sorted export."""
import json
import os
from parity import NODE, cases, get, walk


def complete(spec, count):
    args = dict(where=json.dumps(spec['where'], separators=(',', ':')), sort=spec['sort'], limit=100)
    ids = []
    while True:
        page = get(NODE, args)
        ids.extend(page['ids'])
        assert len(ids) <= count, 'extra or repeated result'
        if 'cursor' not in page:
            assert len(ids) == len(set(ids))
            return ids
        assert page['ids'] and args.get('cursor') != page['cursor']
        args['cursor'] = page['cursor']


def check(key, spec):
    with open(os.path.join(os.environ['SEARCH_BENCH'], key + '.ids')) as f:
        ordered = f.read().splitlines()
    got = complete(spec, len(ordered))
    left, right = set(ordered)-set(got), set(got)-set(ordered)
    return dict(key=key, corpus=len(ordered), actual=len(got),
                missing=len(left), extra=len(right), ordered=ordered == got,
                examples=[sorted(left)[:2], sorted(right)[:2]])


if __name__ == '__main__':
    for label, request in cases().items():
        if walk(label):
            print(json.dumps(check(label, request)), flush=True)
