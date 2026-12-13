import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

import { hyperbeamNodeOrigin, hyperbeamStoreReadPath, resolveHyperbeamMediaUrl } from '../../ui/util/hyperbeamNode.ts';

// A page has one node, the origin that served it.
assert.equal(hyperbeamNodeOrigin(), '', 'there is no node outside a page');
globalThis.window = { location: { origin: 'https://odysee.node.example' } };
assert.equal(hyperbeamNodeOrigin(), 'https://odysee.node.example');
delete globalThis.window;

// Nothing a page is built from names another: no build variable reaches the
// client sources or the client config, and index.html carries no node tag.
const frontend = new URL('../../', import.meta.url);
const namesNode =
  /ODYSEE_HYPERBEAM_NODE_API|HYPERBEAM_BASE_URL|HYPERBEAM_PLAYBACK_URL|HYPERBEAM_MANIFEST_NODE|["']hyperbeam-node["']/;
const clientSources = ['config.ts', 'index.html'];
for (const directory of ['ui', 'extras', 'web/component', 'web/effects', 'web/page', 'web/setup']) {
  for (const entry of await readdir(new URL(directory, frontend), { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && /\.(?:tsx?|jsx?|html)$/.test(entry.name)) {
      clientSources.push(`${entry.parentPath}/${entry.name}`);
    }
  }
}
for (const source of clientSources) {
  assert.doesNotMatch(await readFile(new URL(source, frontend), 'utf8'), namesNode, `${source} names a node`);
}
const buildConfig = await readFile(new URL('vite.config.ts', frontend), 'utf8');
assert.match(
  buildConfig,
  /for \(const key of NODE_ADDRESS_ENV_KEYS\) envKeys\.delete\(key\);/,
  'the build must not compile a node address into a bundle'
);
assert.doesNotMatch(buildConfig, /hyperbeam-node["']|HYPERBEAM_MANIFEST_NODE/, 'the build must not emit a node tag');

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
