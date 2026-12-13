import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Derive the exact ID independently of the browser implementation. The
// commitments endpoint folds the case of map keys on stock v0.11.1.
export function gatewayWriter(nodeBase) {
  return async function write(message, cookie) {
    const response = await fetch(`${nodeBase}//commitments?%21`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'accept-bundle': 'true',
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(message),
      redirect: 'error',
    });
    assert.equal(response.ok, true, `write failed: ${response.status}`);
    const signed = Object.entries(await response.json()).filter(([, entry]) => entry?.committer && entry.signature);
    assert.equal(signed.length, 1);
    const [[key, commitment]] = signed;
    const id = createHash('sha256').update(Buffer.from(commitment.signature, 'base64url')).digest('base64url');
    assert.match(id, /^[0-9A-Za-z_-]{43}$/);
    assert.equal(key.toLowerCase(), id.toLowerCase());
    return { id, cookie: cookie || response.headers.get('set-cookie')?.split(';')[0] };
  };
}
