"""Deterministic large selections drawn from the frozen build input."""
import collections
import glob
import json
import os
import random

from parity import DISCOVER


def cases(channels):
    def query(**fields):
        return dict(limit=24, where=json.dumps(fields, separators=(',', ':')))

    for n in (500, 1024, 2048):
        yield f'channels-{n}', query(channel=channels[:n])
    for n in (500, 2025, 2048):
        yield f'following-{n}', query(channel=channels[:n], **{'not-tag': DISCOVER})
    yield 'exclude', query(tag='music', **{'not-channel': channels[:2047]})
    yield 'inside', dict(query(channel=channels[:2048]), mode='any', q='music video')
    yield 'exhaust', dict(query(type='stream'), sort='amount-desc')


if __name__ == '__main__':
    base = os.environ['SEARCH_BENCH']
    count = collections.Counter()
    for path in sorted(glob.glob(base+'/real/odysee_claims-*.json')):
        with open(path) as page:
            for doc in json.load(page)['results']:
                if doc.get('source_system') == 'legacy-chainquery' and doc.get('channel_claim_id'):
                    count[doc['channel_claim_id']] += 1
    channels = random.Random(59033).sample(sorted(count), 2048)
    with open(base+'/selections.json', 'w') as out:
        json.dump(list(cases(channels)), out)
    with open(base+'/requests.json', 'w') as out:
        import parity
        selections = list(cases(channels))
        for name, spec in parity.cases().items():
            if name.startswith(('L', 'T')) or name in ('phrase', 'prefix-words'):
                req = {key: value for key, value in spec.items() if key not in ('where', 'pages')}
                req['where'] = json.dumps(spec['where'], separators=(',', ':'))
                selections.append((name, req))
        for mode in ('all', 'any'):
            selections.append((mode, dict(q='music video', mode=mode)))
        selections.append(('prefix', dict(q='photosynthesi', mode='prefix')))
        json.dump(selections, out)
