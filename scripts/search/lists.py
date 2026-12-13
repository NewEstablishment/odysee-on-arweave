"""Check complete filtered sets and chronological order beyond Meili's 1,000-hit cap."""
import json
from parity import NODE, MEILI, cases, get, predicate


def exported(spec):
    fields = dict(fields='id,source_system,release_time', filter=predicate(spec['where']))
    rows, foreign = {}, 0
    offset = 0
    while True:
        page = get(MEILI.replace('/search', '/documents'), dict(fields, limit=10000, offset=offset))
        for d in page['results']:
            if d.get('source_system') == 'legacy-chainquery':
                rows[d['id']] = d.get('release_time') or 0
            else:
                foreign += 1
        offset += len(page['results'])
        if offset >= page['total']:
            assert len(rows)+foreign == page['total']
            break
    return rows, foreign


def complete(spec):
    args = dict(where=json.dumps(spec['where'], separators=(',', ':')), sort=spec['sort'], limit=100)
    ids = []
    while True:
        page = get(NODE, args)
        ids.extend(page['ids'])
        if 'cursor' not in page:
            assert len(ids) == len(set(ids))
            return ids
        assert page['ids'] and args.get('cursor') != page['cursor']
        args['cursor'] = page['cursor']


def check(key, spec):
    expected, foreign = exported(spec)
    got = complete(spec)
    sign = 1 if spec['sort'] == 'oldest' else -1
    ordered = sorted(expected, key=lambda x: (sign * expected[x], x))
    left, right = set(expected)-set(got), set(got)-set(expected)
    same_order = [x for x in got if x in expected] == [x for x in ordered if x not in left]
    return dict(key=key, corpus=len(expected), foreign=foreign, actual=len(got),
                missing=len(left), extra=len(right), ordered=same_order,
                examples=[sorted(left)[:2], sorted(right)[:2]])


if __name__ == '__main__':
    for label, request in cases().items():
        if label.startswith('L') or label in ['group', 'exclusion', 'all-tags', 'oldest']:
            print(json.dumps(check(label, request)), flush=True)
