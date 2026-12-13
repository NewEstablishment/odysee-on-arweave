"""Exhaustively evaluate the sampled requests on raw JSON, independent of Erlang."""
import collections
import glob
import json
import math
import os
import re
import sys
import unicodedata as uni

from parity import cases, COLUMNS, RANGES, walk

# Compute character classes from the standard Unicode database.
MARKS = ''.join(chr(i) for i in range(sys.maxunicode+1) if uni.category(chr(i))[0] == 'M')
RUN = re.compile(r'[\w' + MARKS + '-]+')
ID = re.compile('[a-z0-9_-]{32,}')
LONG = re.compile('[a-z0-9]{16}')
SEPARATOR = re.compile('[-_]')
URI = re.compile(r'(?:[a-z]+://|www\.|\b(?:[a-z0-9-]{1,63}\.)+[a-z]{2,24}/)\S+', re.I)
FIELDS = ('title', 'name', 'channel_name', 'description', 'tags')


def tokens(text, address=URI):
    for token in RUN.findall(uni.normalize('NFKC', address.sub(' ', text)).casefold()):
        if ID.fullmatch(token) and (len(token) == 43 or LONG.search(token)):
            continue
        for word in SEPARATOR.split(token):
            if 2 <= len(word.encode()) <= 64:
                yield word


def analyse(doc):
    counts, parts = {}, []
    space, items = 65536, 1024
    for field in FIELDS:
        raw = doc.get(field)
        for part in raw if isinstance(raw, list) else [raw]:
            if not isinstance(part, str) or len(part.encode()) > space or not items:
                continue
            items -= 1
            space -= len(part.encode())
            words = list(tokens(part))
            parts.append(' ' + ' '.join(words) + ' ')
            for word in words:
                if len(counts) >= 1000 and word not in counts:
                    continue
                counts[word] = min(8, counts.get(word, 0) + (2 if field == 'title' else 1))
    return counts, parts


def matcher(where):
    tests = []
    for k, value in where.items():
        vs = value if isinstance(value, list) else [value]
        if k in RANGES:
            field, op = RANGES[k]
            if op == '>=':
                tests.append(lambda d, f=field, n=value: d.get(f) is not None and d[f] >= n)
            else:
                tests.append(lambda d, f=field, n=value: d.get(f) is not None and d[f] <= n)
        elif k == 'all-tag':
            tests.append(lambda d, v=set(vs): v <= d['tags'])
        elif k.endswith('tag'):
            tests.append(lambda d, v=set(vs), neg=k.startswith('not-'): v.isdisjoint(d['tags']) == neg)
        else:
            col = COLUMNS[k.removeprefix('not-')]
            tests.append(lambda d, f=col, v=set(vs), neg=k.startswith('not-'): (d.get(f) in v) != neg)
    return lambda d: all(test(d) for test in tests)


def matching_words(mode, query, selected, parts):
    if mode == 'prefix':
        required = set(query[:-1])
        expanded = {word for word in selected if word.startswith(query[-1])}
        return required | expanded if expanded and required <= selected else set()
    if mode == 'any':
        return selected.intersection(query)
    if mode == 'phrase' and not any(' ' + ' '.join(query) + ' ' in part for part in parts):
        return set()
    return set(query) if selected.issuperset(query) else set()


def completions(stem, frequency):
    words = [w for w in frequency if w.startswith(stem)]
    if len(words) <= 128:
        return set(words)
    longer = sorted((w for w in words if w != stem), key=lambda w: (-frequency[w], w))
    return set(longer[:8]) | ({stem} if stem in frequency else set())


def scan():
    specs = cases()
    queries = {k: (tuple(tokens(s['q'])), matcher(s['where'])) for k, s in specs.items()}
    words = set().union(*(x[0] for x in queries.values()))
    prefixes = tuple(queries[k][0][-1] for k, s in specs.items() if s['mode'] == 'prefix')
    frequency = collections.Counter()
    results = collections.defaultdict(list)
    n = 0
    files = sorted(glob.glob(os.environ['SEARCH_BENCH']+'/real/odysee_claims-*.json'))
    assert files
    for index, path in enumerate(files):
        if index % 100 == 0:
            print(index, n, file=sys.stderr, flush=True)
        with open(path) as page:
            for d in json.load(page)['results']:
                if d.get('source_system') != 'legacy-chainquery':
                    continue
                n += 1
                counts, parts = analyse(d)
                d['tags'] = {uni.normalize('NFKC', v).casefold().strip() for v in d['tags'] if 0 < len(v.encode()) <= 128}
                selected = {w for w in counts if w in words or w.startswith(prefixes)}
                frequency.update(selected)
                size = len(counts)
                strength = {}
                for w in selected:
                    evidence = counts[w] * 96
                    strength[w] = 1 + (0 if size < 4 else 4*evidence//(evidence+96+max(96, size)))
                for k, (terms, accepts) in queries.items():
                    spec = specs[k]
                    present = ()
                    if terms:
                        present = matching_words(spec['mode'], terms, selected, parts)
                        if not present:
                            continue
                    if accepts(d):
                        scores = [(w, strength[w]) for w in present] if spec['sort'] == 'relevance' or spec['mode'] == 'prefix' else ()
                        results[k].append((d.get('release_time') or 0, d['immutable_id'], d['effective_amount'], scores))
    weights = {w: max(1, math.floor(.5 + 256*math.log((n+1)/(df+.5)))) for w, df in frequency.items()}
    for key, spec in specs.items():
        rows = results.pop(key, [])
        choices = set()
        if spec['mode'] == 'prefix':
            choices = completions(queries[key][0][-1], frequency)
            rows = [row for row in rows if any(w in choices for w, _ in row[-1])]
            blended = min((weights[w] for w in choices), default=0)

        def order(row):
            t, identifier, amount, scored = row
            if choices:
                before = set(queries[key][0][:-1]) - choices
                score = sum(weights[w]*v for w, v in scored if w in before)
                score += blended * max(v for w, v in scored if w in choices)
            else:
                score = sum(weights[w]*v for w, v in scored)
            main = {'oldest': t, 'newest': 0, 'amount-desc': -amount, 'amount-asc': amount,
                    'relevance': -score}
            return main[spec['sort']], -t, identifier
        found = sorted(rows, key=order)
        if walk(key):
            with open(os.path.join(os.environ['SEARCH_BENCH'], key + '.ids'), 'w') as out:
                out.writelines(row[1] + '\n' for row in found)
        print(json.dumps(dict(key=key, total=len(found), ids=[r[1] for r in found[:spec['limit']*spec['pages']]])))


if __name__ == '__main__':
    scan()
