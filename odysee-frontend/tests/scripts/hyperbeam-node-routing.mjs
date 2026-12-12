import assert from 'node:assert/strict';

import {
  HYPERBEAM_NODE_STORAGE_KEY,
  hyperbeamNodeOverride,
  resolveHyperbeamNodeBase,
  resolveHyperbeamNodeOverride,
} from '../../ui/util/hyperbeamNode.ts';

assert.equal(
  resolveHyperbeamNodeBase({
    manifestOrigin: 'http://127.0.0.1:18801/',
    baseUrl: '',
    nodeApi: 'http://127.0.0.1:10000',
  }),
  'http://127.0.0.1:18801',
  'a manifest must use its serving node instead of a build-time development default'
);
assert.equal(
  resolveHyperbeamNodeBase({ baseUrl: 'http://127.0.0.1:18802/', nodeApi: 'http://127.0.0.1:10000' }),
  'http://127.0.0.1:18802'
);
assert.equal(resolveHyperbeamNodeBase({ nodeApi: 'http://127.0.0.1:10000/' }), 'http://127.0.0.1:10000');
assert.equal(
  resolveHyperbeamNodeBase({
    override: 'https://node.example/',
    manifestOrigin: 'https://arweave.net',
    baseUrl: 'http://127.0.0.1:18802',
    nodeApi: 'http://127.0.0.1:10000',
  }),
  'https://node.example',
  'a run-time node override must win over the serving origin and every build-time value'
);

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

const storage = memoryStorage();
assert.equal(resolveHyperbeamNodeOverride({ query: '', storage, meta: '' }), '', 'no override means same origin');
assert.equal(
  resolveHyperbeamNodeOverride({ query: '', storage, meta: 'https://built.example/' }),
  'https://built.example',
  'index.html names the node when nothing was requested'
);
assert.equal(
  resolveHyperbeamNodeOverride({ query: '?node=https%3A%2F%2Fnode.example%2Fignored%2Fpath', storage, meta: '' }),
  'https://node.example'
);
assert.equal(storage.values.get(HYPERBEAM_NODE_STORAGE_KEY), 'https://node.example');
assert.equal(
  resolveHyperbeamNodeOverride({ query: '', storage, meta: 'https://built.example' }),
  'https://node.example',
  'a requested node is remembered and wins over index.html'
);
assert.equal(
  resolveHyperbeamNodeOverride({ query: '?t=1&node=', storage, meta: 'https://built.example' }),
  'https://built.example',
  'an empty ?node= forgets the remembered node'
);
assert.equal(storage.values.has(HYPERBEAM_NODE_STORAGE_KEY), false);
for (const unsafe of ['javascript:alert(1)', 'node.example', '//node.example', 'ftp://node.example']) {
  assert.equal(
    resolveHyperbeamNodeOverride({ query: `?node=${encodeURIComponent(unsafe)}`, storage, meta: unsafe }),
    '',
    `${unsafe} is not a node origin`
  );
}
assert.equal(hyperbeamNodeOverride(), '', 'there is no override outside a browser');

console.log('HyperBEAM node routing tests passed');
