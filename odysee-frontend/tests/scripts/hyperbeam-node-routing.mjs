import assert from 'node:assert/strict';

import {
  hyperbeamNodeOverride,
  hyperbeamStoreReadPath,
  resolveHyperbeamMediaUrl,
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

// Under a name a node resolves the first part of a path inside the page's
// manifest, so no read starts with an ID.
const messageId = 'i'.repeat(43);
const node = 'http://name.node.example';
assert.equal(hyperbeamStoreReadPath(messageId), `~cache@1.0/read?read=${messageId}`);
assert.equal(hyperbeamStoreReadPath(messageId, 'verify'), `~cache@1.0/read/verify?read=${messageId}`);
assert.equal(
  hyperbeamStoreReadPath(messageId, `commitments/${messageId}/committer`),
  `~cache@1.0/read/commitments/${messageId}/committer?read=${messageId}`
);
assert.equal(
  hyperbeamStoreReadPath('odysee/media/stream-id/ab:0'),
  '~cache@1.0/read?read=odysee%2Fmedia%2Fstream-id%2Fab%3A0'
);
assert.equal(
  resolveHyperbeamMediaUrl(node, `/${messageId}`),
  `${node}/~cache@1.0/read/body?read=${messageId}`,
  "a native upload's stored `/<id>` is the body of that message"
);
assert.equal(
  resolveHyperbeamMediaUrl(node, '/~cache@1.0/read?read=odysee%2Fmedia%2Fstream-id%2Fab%3A0'),
  `${node}/~cache@1.0/read?read=odysee%2Fmedia%2Fstream-id%2Fab%3A0`,
  'a device path is kept'
);
assert.equal(resolveHyperbeamMediaUrl(node, 'https://cdn.example/a.mp4'), 'https://cdn.example/a.mp4');
assert.equal(resolveHyperbeamMediaUrl('', `/${messageId}`), `/${messageId}`, 'without a node nothing is rewritten');
assert.equal(resolveHyperbeamMediaUrl(node, ''), '');
assert.equal(resolveHyperbeamMediaUrl(node, null), '');

// The manifest prefix is read from the page's path once, at module load.
async function manifestPrefixAt(pathname) {
  globalThis.window = { location: { pathname } };
  try {
    return await import(`../../ui/util/manifest-prefix.ts?path=${encodeURIComponent(pathname)}`);
  } finally {
    delete globalThis.window;
  }
}

const manifestId = 'M'.repeat(43);
const atRoot = await manifestPrefixAt('/');
const underId = await manifestPrefixAt(`/${manifestId}/`);

process.env.HYPERBEAM_STATIC_MANIFEST = '';
assert.equal(atRoot.isServedFromManifest(), false, 'an ordinary build at an origin root has a server behind it');
assert.equal(atRoot.appHref('/$/id/x'), '/$/id/x');
assert.equal(atRoot.manifestAssetPath('/img/a.png'), '/img/a.png');
assert.equal(underId.isServedFromManifest(), true, 'any build under /<ManifestID>/ is served from a manifest');
assert.equal(underId.manifestPrefix(), `/${manifestId}`);
assert.equal(underId.appHref('/$/id/x'), `/${manifestId}/#/$/id/x`);
assert.equal(underId.manifestAssetPath('/img/a.png'), `/${manifestId}/img/a.png`);

process.env.HYPERBEAM_STATIC_MANIFEST = 'true';
assert.equal(
  atRoot.isServedFromManifest(),
  true,
  'a static-manifest build is served by a node at an origin root too, as under a name'
);
assert.equal(atRoot.manifestPrefix(), '');
assert.equal(atRoot.appHref('/$/id/x'), '/#/$/id/x', 'and is hash-routed there');
assert.equal(atRoot.appHref('$/id/x'), '/#/$/id/x');
assert.equal(atRoot.manifestAssetPath('/img/a.png'), '/img/a.png');
assert.equal(underId.isServedFromManifest(), true);
assert.equal(underId.appHref('/$/id/x'), `/${manifestId}/#/$/id/x`, 'the ID path is unchanged');
assert.equal(underId.manifestAssetPath('/img/a.png'), `/${manifestId}/img/a.png`);
delete process.env.HYPERBEAM_STATIC_MANIFEST;

console.log('HyperBEAM node routing tests passed');
