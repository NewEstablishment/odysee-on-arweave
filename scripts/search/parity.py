"""Replay the page inventory using only local, read-only search operations."""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

# Drawn from the frozen export with sample.py. Keep these stable on reruns.
CHANNEL = '4ee9cc3161a008336aca63df9c70d36b557d7f54'
CHANNELS = [CHANNEL, '3006330bce1d6b767b6800a34b3651ecb37958cc',
            '0b55474a42a5928ab14e7d8cca840a4f9be9fab7',
            'e805ebf0b6ff1ffc24eeb93cd8b207cde6f23526',
            '797a528c49b6535560f7fd8222b121b0223287c8']
TAGS = ['sports', 'technology', 'comedy']
CLAIM = '424bf7caf5f63d7f09363fbfdffc579a4cbd5740'
WHEN = 1794815736
MINUTE = WHEN // 60 * 60
BLOCK = 'porn porno nsfw mature xxx sex creampie blowjob handjob boobs pussy cumshot anal ass fuck hentai'.split()
BLOCK += ['big boobs', 'big dick', 'hard fucking']
FILES = ['stream', 'repost']
SCHEDULE = ['c:scheduled:show', 'c:scheduled:hide']
DISCOVER = BLOCK + ['c:unlisted', 'c:members-only', 'c:purchase', 'c:rental']
COLUMNS = dict(channel='channel_claim_id', tag='tags', type='claim_type',
               language='language', nsfw='nsfw', media='media_type', fee='fee')
COLUMNS['claim-id'] = 'claim_id'
RANGES = {'since': ('release_time', '>='), 'until': ('release_time', '<='),
          'min-duration': ('duration', '>='), 'max-duration': ('duration', '<=')}
ORDERS = {'newest': 'release_time:desc', 'oldest': 'release_time:asc',
          'amount-desc': 'effective_amount:desc', 'amount-asc': 'effective_amount:asc'}
PORT = int(os.environ.get('HB_PORT', '19415'))
assert 19400 <= PORT <= 19419
NODE = f'http://127.0.0.1:{PORT}/~search-index@1.0/query'
MEILI = 'http://127.0.0.1:7700/indexes/odysee_claims/search'


def cases():
    result = {}

    def add(key, q='', limit=20, sort=None, mode='all', pages=1, **fields):
        where = {k.replace('_', '-'): v for k, v in fields.items()}
        result[key] = dict(q=q, mode=mode, where=where, limit=limit,
                           sort=sort or ('relevance' if q else 'newest'), pages=pages)

    def listing(key, limit=24, **fields):
        add(key, limit=limit, nsfw=0, **fields)

    video = dict(nsfw=0, language='en', media='video', fee=0)
    add('T1', 'music', type=FILES, min_duration=5, max_duration=180,
        since=WHEN-31536000, **video)
    add('T2', 'music music video new music Music Motion', type=FILES,
        mode='any', not_claim_id=CLAIM, **video)
    add('T3', 'Music Motion', 50, mode='any', type='stream',
        max_duration=180, not_claim_id=CLAIM, **video)
    add('T4', 'music', 24, channel=CHANNEL, media='video', nsfw=0,
        min_duration=5, max_duration=180, since=WHEN-31536000, sort='amount-desc')
    add('T5', 'motio', 20, mode='prefix')
    add('T6', 'infinity', 10, mode='prefix')
    add('T7', 'philadelp', 15, mode='prefix')
    add('T8', 'music', channel=CHANNEL)
    listing('L1', type=FILES, not_tag=DISCOVER, tag=TAGS, language='en',
            media=['audio', 'video'], until=MINUTE-1)
    listing('L2', 36, type=FILES, channel=CHANNELS, not_tag=DISCOVER, until=MINUTE-1)
    listing('L3', tag=TAGS, not_tag=DISCOVER)
    listing('L4', type='channel', not_tag=DISCOVER)
    listing('L5', type=FILES, channel=CHANNEL, media='video', not_tag=DISCOVER, until=MINUTE-1)
    listing('L6', 10, type=FILES, channel=CHANNELS, until=MINUTE-1)
    for suffix, tag in [('live', 'c:scheduled-livestream'), ('show', SCHEDULE[0])]:
        listing('L7-'+suffix, 50, type='stream', tag=tag, not_tag=BLOCK,
                since=MINUTE+61, sort='oldest')
    listing('L8', 12, type='stream', media='video', channel=CHANNEL, not_tag=DISCOVER)
    listing('L9', 1, channel=CHANNEL, media='video')
    listing('L10', 50, channel=CHANNEL, type='stream')
    own = ['9757f768aa1cb81b6135e95930aae351a3ae62f1', 'd29585a7bf0a76b3227bbbea62b5b7103a6dbd9f']
    listing('L11', 20, type='stream', channel=own, tag=['c:unlisted'])
    listing('L11-empty', 20, type='stream', channel=CHANNELS, tag=['c:unlisted'])
    listing('L12', 20, type='stream', tag=SCHEDULE, since=(WHEN//3600)*3600+1)
    listing('L13', 100, type='stream', tag=['c:unlisted']+SCHEDULE)
    listing('L14', 50, channel=CHANNELS, pages=3)
    listing('L15', 20, media=['audio', 'video'])
    listing('L16', 20, type='stream', channel=CHANNEL)
    listing('L17', 8, type=FILES, language='en', tag=TAGS, not_tag=BLOCK)
    listing('L18', 100, type='stream')
    add('phrase', 'music video', mode='phrase')
    add('prefix-words', 'the photosynthesi', mode='prefix')
    add('typo', 'musci')
    add('amount', 'amount')
    add('odycdn', 'odycdn')
    add('picker-global', 'music')
    add('music-newest', 'music', sort='newest')
    add('all-tags', type='stream', all_tag=['music', 'music video'], not_channel=CHANNEL)
    add('ascending', 'music', sort='amount-asc', channel=CHANNEL)
    add('oldest', type='stream', channel=CHANNEL, sort='oldest', since=1)
    add('channel', channel=CHANNEL)
    add('channels', channel=CHANNELS)
    add('tag', tag='technology')
    add('tags', tag=TAGS)
    add('excluded', tag=TAGS, not_tag=DISCOVER)
    add('group', channel=CHANNELS[:2])
    add('exclusion', tag=['music', 'gaming'], not_tag=['odysync', 'c:unlisted'], nsfw=0)
    return result


def predicate(where):
    clauses = []
    for key, v in where.items():
        if key in RANGES:
            name, op = RANGES[key]
            clauses.append(f'{name} {op} {v}')
        elif key == 'all-tag':
            clauses.extend(f'tags = {json.dumps(t)}' for t in v)
        else:
            name = COLUMNS[key.removeprefix('not-')]
            op = 'NOT ' if key.startswith('not-') else ''
            if isinstance(v, list):
                clauses.append(f'{name} {op}IN {json.dumps(v)}')
            else:
                clauses.append(f'{name} {"!" if op else ""}= {json.dumps(v)}')
    return ' AND '.join(clauses)


def get(url, params):
    req = urllib.request.Request(url + '?' + urllib.parse.urlencode(params),
                                 headers={'accept': 'application/json', 'accept-bundle': 'true',
                                          'cache-control': 'no-cache, no-store'})
    with urllib.request.urlopen(req, timeout=40) as res:
        return json.load(res)


def meili(spec):
    s = dict(q=spec['q'], limit=spec['limit'], attributesToRetrieve='id,immutable_id,release_time')
    if spec['mode'] == 'phrase':
        s['q'] = '"' + s['q'] + '"'
    if spec['where']:
        s['filter'] = predicate(spec['where'])
    if spec['sort'] != 'relevance':
        s['sort'] = ORDERS[spec['sort']]
    result = []
    for page in range(spec['pages']):
        data = get(MEILI, dict(s, offset=page * s['limit']))
        result.extend(x['id'] for x in data['hits'])
    return result


def node(spec):
    args = {k: v for k, v in spec.items() if k not in ['where', 'pages']}
    args['where'] = json.dumps(spec['where'], separators=(',', ':'))
    result = []
    for _ in range(spec['pages']):
        data = get(NODE, args)
        assert isinstance(data['ids'], list)
        result.extend(data['ids'])
        if 'cursor' not in data:
            break
        args['cursor'] = data['cursor']
    return result


def run():
    print(json.dumps({'load': os.getloadavg()}))
    for i in range(4):
        for key, spec in cases().items():
            record = dict(key=key, run=i)
            for name, fn in [('node', node), ('meili', meili)]:
                if i and name == 'meili':
                    continue
                start = time.perf_counter_ns()
                try:
                    record[name] = fn(spec)
                except urllib.error.HTTPError as e:
                    record[name] = e.code
                record[name+'-us'] = (time.perf_counter_ns() - start)//1000
            print(json.dumps(record), flush=True)
        print(json.dumps({'load': os.getloadavg()}), flush=True)


def controls():
    labels = {'T1', 'T2', 'T3', 'T4', 'L2', 'channel', 'channels',
              'tag', 'tags', 'excluded', 'exclusion', 'group'}
    rows = []
    for label, args in cases().items():
        if label in labels:
            args.pop('pages')
            args['where'] = json.dumps(args['where'])
            rows.append([label, args])
    print(json.dumps(rows))


def check():
    root = os.environ['SEARCH_BENCH']

    def read(name):
        with open(os.path.join(root, name + '.ndjson')) as f:
            return [json.loads(line) for line in f]

    truth = {r['key']: r['ids'] for r in read('scan')}
    assert truth.keys() == cases().keys()
    seen = set()
    for result in read('parity'):
        if 'key' not in result:
            continue
        k = result['key']
        assert result['node'] == truth[k], (k, result['run'])
        seen.add((k, result['run']))
        if result['run'] == 0:
            a, b = result['node'], result['meili']
            print(k, len(a), len(b), len(set(a[:20]) & set(b[:20])), a == b)
    assert seen == {(k, i) for k in truth for i in range(4)}
    walks = read('lists')
    assert {r['key'] for r in walks} == {
        k for k, spec in cases().items() if not spec['q'] and
        (k.startswith('L') or k in ['group', 'exclusion', 'all-tags', 'oldest'])}
    for r in walks:
        assert not r['missing'] and not r['extra'] and r['ordered'], r
    print(len(truth), 'ordered cases,', sum(r['actual'] for r in walks), 'locators')


if __name__ == '__main__':
    {'run': run, 'controls': controls, 'check': check}[sys.argv[1] if len(sys.argv) > 1 else 'run']()
