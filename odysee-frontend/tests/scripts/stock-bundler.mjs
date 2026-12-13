import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DataItem } from 'warp-arbundles';
import { signDataItem, walletAddress } from '../../build/arweave-manifest.mjs';
import { bundleItemPath } from '../../ui/util/nativeWrite.mjs';

// Read the actual second node, so a local hit cannot stand in for bundler acceptance.
export async function checkBundler(node) {
  async function setting(origin, key) {
    const r = await fetch(origin + '/~meta@1.0/info/' + key, { redirect: 'error' });
    assert.ok(r.ok);
    return r.text();
  }
  const bundler = new URL(await setting(node, 'bundler-ans104'));
  assert.equal(bundler.hostname, '127.0.0.1', 'Use a private loopback bundler');
  const address = await setting(bundler.origin, 'address');
  assert.notEqual(await setting(node, 'address'), address, 'Use a separate bundler');
  for (const key of ['max-idle-time', 'max-bundle-dispatch-delay', 'max-items', 'max-size']) {
    assert.ok(Number(await setting(bundler.origin, 'bundler-' + key)) >= 1000000, 'Hold the test bundler queue');
  }

  const key = new URL(`../../../_build/candidate/bundler-${bundler.port}/hyperbeam-key.json`, import.meta.url);
  const operator = JSON.parse(await readFile(key, 'utf8'));
  assert.equal(walletAddress(operator), address);
  const accounts = new Map();

  async function payment(path, body) {
    const r = await fetch(bundler.origin + path, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/ans104' },
      body,
      redirect: 'error',
    });
    assert.ok(r.ok, path + ' returned ' + r.status);
    return (await r.json()).body;
  }

  // Stock simple-pay starts new signers at zero. Fund each once before its first submission.
  async function topUp(recipient) {
    const { raw } = await signDataItem(operator, Buffer.from('topup'), 'text/plain', [
      { name: 'amount', value: '1000000' },
      { name: 'ao-types', value: 'integer=("amount")' },
      { name: 'recipient', value: recipient },
    ]);
    return payment('/~simple-pay@1.0/topup', raw);
  }

  async function credit(raw) {
    const owner = createHash('sha256').update(new DataItem(raw).rawOwner).digest('base64url');
    if (!accounts.has(owner)) accounts.set(owner, { before: topUp(owner), raw, bytes: 0 });
    const account = accounts.get(owner);
    account.bytes += raw.length;
    await account.before;
  }

  async function balances() {
    const rows = [];
    for (const [owner, account] of accounts) {
      const before = await account.before;
      // The signed request identifies the payer without exporting a browser wallet.
      const after = await payment('/~p4@1.0/balance', account.raw);
      assert.equal(before - after, account.bytes * 4, 'Wrong debit for ' + owner);
      rows.push({ owner, bytes: account.bytes, before, after });
    }
    return rows;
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

  return { url: node + bundleItemPath(bundler.origin), credit, balances, checkItem };
}
