"""Reproduce the real record, channel and tag selections in parity.py."""
import collections
import glob
import json
import os
import random
import re


def draw():
    rng = random.Random(59033)
    channels, dated, tags = (collections.Counter() for _ in range(3))
    examples, unlisted = [], collections.Counter()
    for path in sorted(glob.glob(os.environ['SEARCH_BENCH']+'/real/odysee_claims-*.json')):
        with open(path) as page:
            for d in json.load(page)['results']:
                if d.get('source_system') != 'legacy-chainquery':
                    continue
                labels = [v.casefold() for v in d['tags']]
                tags.update(labels)
                channel = d.get('channel_claim_id')
                if not channel or d['claim_type'] != 'stream' or d['nsfw']:
                    continue
                channels[channel] += 1
                if 'c:unlisted' in labels:
                    unlisted[channel] += 1
                if not d.get('release_time'):
                    continue
                dated[channel] += 1
                title = d['title']
                if (not d['fee'] and d['media_type'] == 'video' and d.get('language') == 'en'
                        and 5 < (d.get('duration') or -1) <= 180 and len(title.split()) <= 8
                        and re.search(r'\b(music|video|news|gaming|game|science)\b', title, re.I)
                        and labels and all(re.fullmatch('[a-z ]{3,16}', t) for t in labels[:3])
                        and re.fullmatch('[a-zA-Z ]+', title)):
                    examples.append((channel, title, d['claim_id'], d['release_time'], labels[:3]))
    print(rng.sample([x for x in examples if dated[x[0]] >= 100], 4))
    print(rng.sample([c for c in channels if 140 < dated[c] < 350], 4))
    topics = 'music gaming education news science technology comedy sports'.split()
    print(rng.sample([t for t in topics if tags[t] > 1000], 3))
    print(rng.sample([c for c in unlisted if unlisted[c] >= 20], 2))


if __name__ == '__main__':
    draw()
