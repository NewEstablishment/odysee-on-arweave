import assert from 'node:assert/strict';
import {
  GATEWAY_WALLET_PATH,
  NATIVE_WRITE_PATH,
  BYTE_WRITE_PATH,
  bytePayload,
  flatMessage,
} from '../../ui/util/nativeWrite.mjs';
import { committerAddress, nativeWriteId } from '../../ui/util/nativeMessageVerification.ts';

export async function walletCookie(node) {
  const response = await fetch(node + GATEWAY_WALLET_PATH, { headers: { accept: 'application/json' } });
  assert.ok(response.ok, 'could not generate a client wallet');
  const cookies = response.headers.getSetCookie().map((line) => line.split(';', 1)[0]);
  assert.ok(
    cookies.some((pair) => pair.startsWith('wallet-')),
    'missing wallet cookie'
  );
  return cookies.join('; ');
}

export async function writeMessage(node, message, cookie, bridge) {
  cookie ||= await walletCookie(node);
  const bytes = message instanceof Blob;
  if (!bytes) message = flatMessage(message);
  const body = bytes ? bytePayload(message) : JSON.stringify(bridge ? message : { payload: message });
  const response = await fetch(bridge || node + (bytes ? BYTE_WRITE_PATH : NATIVE_WRITE_PATH), {
    method: 'POST',
    headers: {
      cookie,
      accept: 'application/json',
      'accept-bundle': 'true',
      ...(!bytes && { 'content-type': 'application/json' }),
    },
    body,
  });
  assert.ok(response.ok, 'write failed with ' + response.status);
  const signed = await response.json();
  const id = bytes ? signed.body : nativeWriteId(signed);
  assert.match(id, /^[\w-]{43}$/);
  return { id, cookie };
}

async function exact(node, id) {
  const response = await fetch(node + '/~cache@1.0/read?read=' + id + '&accept-bundle=true', {
    headers: { accept: 'application/json' },
  });
  assert.ok(response.ok, 'read failed for ' + id);
  const record = await response.json();
  assert.ok(record.commitments[id]?.committer);
  record.commitments = { [id]: record.commitments[id] };
  return record;
}

export async function verifiedRecord(node, id) {
  const record = await exact(node, id);
  const response = await fetch(node + '/~message@1.0/verify', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ 'message-subject': 'record', record, ids: id }),
  });
  return response.ok && String((await response.json()).body) === 'true' ? record : null;
}

export async function verified(node, id) {
  return Boolean(await verifiedRecord(node, id));
}

export async function committer(node, id) {
  return committerAddress((await exact(node, id)).commitments[id].committer);
}
