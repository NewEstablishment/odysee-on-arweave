import assert from 'node:assert/strict';

import {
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
  'the node named in index.html must win over the serving origin and every build-time value'
);

assert.equal(resolveHyperbeamNodeOverride(''), '', 'an empty meta means same origin');
assert.equal(resolveHyperbeamNodeOverride(null), '');
assert.equal(
  resolveHyperbeamNodeOverride('https://node.example/ignored/path'),
  'https://node.example',
  'index.html names the node by origin'
);
for (const unsafe of ['javascript:alert(1)', 'node.example', '//node.example', 'ftp://node.example']) {
  assert.equal(resolveHyperbeamNodeOverride(unsafe), '', `${unsafe} is not a node origin`);
}
assert.equal(hyperbeamNodeOverride(), '', 'there is no override outside a browser');

console.log('HyperBEAM node routing tests passed');
