import assert from 'node:assert/strict';
import { DataItem } from 'warp-arbundles';
import { BUNDLE_ITEM_PATH } from '../../ui/util/nativeWrite.mjs';

// Read the actual second node, so a local hit cannot stand in for bundler acceptance.
export async function checkBundler(node) {
  async function setting(origin, key) {
    const r = await fetch(origin + '/~meta@1.0/info/' + key, { redirect: 'error' });
    assert.ok(r.ok);
    return r.text();
  }
  const bundler = new URL(await setting(node, 'bundler-ans104'));
  assert.equal(bundler.hostname, '127.0.0.1', 'Use a private loopback bundler');
  assert.notEqual(await setting(node, 'address'), await setting(bundler.origin, 'address'), 'Use a separate bundler');
  for (const key of ['max-idle-time', 'max-bundle-dispatch-delay', 'max-items', 'max-size']) {
    assert.ok(Number(await setting(bundler.origin, 'bundler-' + key)) >= 1000000, 'Hold the test bundler queue');
  }

  async function checkItem(id, video, raw) {
    const r = await fetch(bundler.origin + '/~cache@1.0/read?read=' + id, {
      headers: { accept: 'application/ans104' },
      redirect: 'error',
    });
    if (video) {
      assert.equal(r.status, 404, 'Video reached the bundler ' + id);
      return;
    }
    assert.equal(r.status, 200, 'Bundler missing ' + id);
    const bytes = Buffer.from(await r.arrayBuffer());
    assert.equal(await new DataItem(bytes).id, id);
    assert.ok(bytes.equals(raw), 'Bundled item changed ' + id);
  }

  return { url: bundler.origin + BUNDLE_ITEM_PATH, checkItem };
}
