import Hex from 'crypto-js/enc-hex.js';
import ripemd160 from 'crypto-js/ripemd160.js';
import { compressedSecp256k1PublicKey, verifySecp256k1Signature } from './hyperbeamSecp256k1.ts';
import {
  base64UrlToBytes,
  bytesToHex,
  claimEnvelope,
  claimOutput,
  hexToBytes,
  protoFields,
  protoLengthField,
  transactionId,
} from './lbryClaim.ts';

const text = new TextDecoder('utf-8', { fatal: true });
type Output = ReturnType<typeof claimOutput>;
type Evidence = Record<string, any>;

// V1 language numbers start at 1, with English first.
const languages = (
  'en aa ab ae af ak am an ar as av ay az ba be bg bh bi bm bn bo br ' +
  'bs ca ce ch co cr cs cu cv cy da de dv dz ee el eo es et eu fa ff ' +
  'fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu hy hz ia id ' +
  'ie ig ii ik io is it iu ja jv ka kg ki kj kk kl km kn ko kr ks ku ' +
  'kv kw ky la lb lg li ln lo lt lu lv mg mh mi mk ml mn mr ms mt my ' +
  'na nb nd ne ng nl nn no nr nv ny oc oj om or os pa pi pl ps pt qu ' +
  'rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st su sv ' +
  'sw ta te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo ' +
  'wa wo xh yi yo za zh zu'
).split(' ');

async function sha256(...parts: Uint8Array[]) {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

async function identity(record: Evidence, output: Output) {
  const { txid, nout, claim } = record;
  const index = new Uint8Array(4);
  new DataView(index.buffer).setUint32(0, nout);
  const point = await sha256(hexToBytes(txid).reverse(), index);
  const hash = output.update || hexToBytes(ripemd160(Hex.parse(bytesToHex(point))).toString());
  const id = bytesToHex(hash.slice().reverse());
  const name = text.decode(output.name);
  const op = output.update ? 'update' : 'create';
  if (
    id !== record['claim-id'] ||
    name !== record['claim-name'] ||
    op !== record['claim-op'] ||
    bytesToHex(base64UrlToBytes(claim)) !== bytesToHex(output.claim)
  )
    throw new Error('Wrong LBRY claim');
  return {
    txid,
    nout,
    'raw-transaction': record['raw-transaction'],
    claim,
    'claim-id': id,
    'claim-name': name,
    'claim-op': op,
  };
}

function fields(message: Uint8Array) {
  const entries = [...protoFields(message)];
  if (message.length && entries.at(-1)?.end !== message.length) throw new Error('Invalid LBRY protobuf');
  const bytes = (number: number) => entries.find((field) => field.number === number)?.bytes;
  const integer = (number: number) => entries.find((field) => field.number === number)?.integer;
  const string = (number: number) => bytes(number) && text.decode(bytes(number));
  return { entries, bytes, integer, string };
}

function streamType(mediaType?: string) {
  const type = mediaType?.split('/')[0];
  return type && (['video', 'audio', 'image'].includes(type) ? type : 'document');
}

function streamValue(stream: Uint8Array) {
  const data = fields(stream);
  const metadata = fields(data.bytes(2));
  const source = fields(data.bytes(3));
  const hash = source.bytes(3);
  if (data.integer(1) !== 1 || source.integer(1) !== 1 || source.integer(2) !== 1 || hash?.length !== 48) {
    throw new Error('Invalid v1 stream');
  }
  const thumbnail = metadata.string(9);
  const language = languages[metadata.integer(2) - 1];
  const mediaType = source.string(4);
  return {
    title: metadata.string(3),
    description: metadata.string(4),
    author: metadata.string(5),
    license: metadata.string(6),
    license_url: metadata.string(11),
    thumbnail: thumbnail ? { url: thumbnail } : undefined,
    languages: language ? [language] : undefined,
    tags: metadata.integer(7) === 1 ? ['mature'] : undefined,
    stream_type: streamType(mediaType),
    source: { sd_hash: bytesToHex(hash), media_type: mediaType },
  };
}

async function channelEvidence(record: Evidence, output: Output) {
  const channel = await identity(record, output);
  const claim = output.claim;
  let key: Uint8Array;
  if (claim[0] === 8) {
    const envelope = fields(claim);
    const cert = fields(envelope.bytes(4));
    if (
      claim[1] !== 1 ||
      claim[2] !== 16 ||
      claim[3] !== 2 ||
      envelope.entries.length !== 3 ||
      cert.integer(1) !== 1 ||
      cert.integer(2) !== 3
    ) {
      throw new Error('Invalid v1 certificate');
    }
    key = cert.bytes(4);
  } else if (claim[0] === 0) {
    const message = claimEnvelope(claim).message;
    if (currentKind(message) !== 2) throw new Error('Expected a channel');
    key = protoLengthField(protoLengthField(message, 2), 1);
  } else {
    throw new Error('Invalid LBRY channel');
  }
  // Some certificates wrap the SEC1 point in a secp256k1 SubjectPublicKeyInfo.
  const point = bytesToHex(key)
    .replace(/^3056301006072a8648ce3d020106052b8104000a034200(?=04.{128}$)/, '')
    .replace(/^3036301006072a8648ce3d020106052b8104000a032200(?=0[23].{64}$)/, '');
  const publicKey = compressedSecp256k1PublicKey(point);
  const id = channel['claim-id'];
  if (record['channel-id'] !== id || record['public-key'] !== publicKey) throw new Error('Wrong LBRY channel');
  return { ...channel, 'channel-id': id, 'public-key': publicKey };
}

async function signingCertificate(record: Evidence, id: string) {
  const evidence = record['channel-evidence'];
  const raw = base64UrlToBytes(evidence?.['raw-transaction']);
  if (!raw || (await transactionId(raw)) !== evidence.txid || id !== record['signing-channel-id']) {
    throw new Error('Missing or incorrect LBRY channel evidence');
  }
  const output = claimOutput(raw, evidence.nout);
  const channel = await channelEvidence(evidence, output);
  if (id !== channel['channel-id']) throw new Error('Wrong signing channel');
  return channel;
}

function signedChannel(channel: Evidence, signature: Uint8Array, digest: Uint8Array) {
  if (!verifySecp256k1Signature(bytesToHex(signature), bytesToHex(digest), channel['public-key']).verified) {
    throw new Error('Invalid LBRY signature');
  }
  return { 'signing-channel-id': channel['channel-id'], 'channel-evidence': channel };
}

async function publisher(record: Evidence, output: Output, end: number) {
  const { claim, payment } = output;
  if (end === claim.length) {
    if (record['channel-evidence'] || record['signing-channel-id']) throw new Error('Unsigned v1 stream');
    return {};
  }
  const tail = fields(claim.subarray(end));
  if (tail.entries.length !== 1) throw new Error('Invalid v1 publisher');
  const signer = fields(tail.bytes(5));
  const signature = signer.bytes(3);
  const id = signer.bytes(4);
  if (
    signer.entries.map((field) => field.number).join() !== '1,2,3,4' ||
    signer.integer(1) !== 1 ||
    ![1, 3].includes(signer.integer(2)) ||
    signature?.length !== 64 ||
    id?.length !== 20
  ) {
    throw new Error('Invalid v1 signature');
  }
  // V1 signs the selected output's mainnet address (including its checksum),
  // the original claim up to field 5 and the certificate ID in display order.
  if (!/^76a914[0-9a-f]{40}88ac$/.test(bytesToHex(payment))) throw new Error('Invalid v1 payment script');
  const address = new Uint8Array([85, ...payment.subarray(3, 23)]);
  const checksum = (await sha256(await sha256(address))).subarray(0, 4);
  const digest = await sha256(address, checksum, claim.subarray(0, end), id);
  const channel = await signingCertificate(record, bytesToHex(id));
  return signedChannel(channel, signature, digest);
}

function currentKind(message: Uint8Array) {
  const kinds = fields(message).entries.filter((field) => field.number >= 1 && field.number <= 4);
  if (kinds.length !== 1 || !kinds[0].bytes) throw new Error('Invalid LBRY claim type');
  return kinds[0].number;
}

async function currentClaim(record: Evidence, output: Output) {
  const { claim, firstInput } = output;
  const { message, signedChannelId } = claimEnvelope(claim);
  const kind = currentKind(message);
  if (kind === 2) throw new Error('Missing channel proof');
  // Only streams carry a projected publisher ID. A repost or collection
  // names its publisher in the signature envelope.
  if (kind !== 1 && signedChannelId) record = { ...record, 'signing-channel-id': signedChannelId };
  // V2 homepage entries can carry a separate channel locator. Preserve the
  // fields needed for the second replay, without attributing the stream.
  let publisher: Evidence = {};
  if (!signedChannelId) {
    if (record['channel-evidence'] || record['signing-channel-id']) throw new Error('Unsigned LBRY stream');
  } else if (!record['channel-evidence']) {
    if (record['signing-channel-id'] !== signedChannelId) throw new Error('Missing LBRY publisher');
    publisher = { 'signing-channel-id': signedChannelId };
  } else {
    const channel = await signingCertificate(record, signedChannelId);

    // V2 signs the first input outpoint and the channel hash in wire order.
    const digest = await sha256(firstInput, claim.subarray(1, 21), message);
    publisher = signedChannel(channel, claim.subarray(21, 85), digest);
  }
  const data = fields(message);
  const image = data.bytes(10) && fields(data.bytes(10));
  const thumbnail = image?.string(5) || image?.string(1);
  const tags = data.entries.filter((entry) => entry.number === 11).map((entry) => text.decode(entry.bytes));
  const checked = { ...(await identity(record, output)), ...publisher };
  const value = {
    title: data.string(8),
    description: data.string(9),
    thumbnail: thumbnail && { url: thumbnail },
    tags: tags.length ? tags : undefined,
  };
  if (kind !== 1) return { ...checked, value };

  const media = fields(data.bytes(1));
  const source = fields(media.bytes(1));
  const hash = source.bytes(6);
  if (hash?.length !== 48 || bytesToHex(hash) !== record['sd-hash']) throw new Error('Wrong LBRY descriptor hash');
  const video = media.bytes(11) && fields(media.bytes(11));
  const audio = media.bytes(12) && fields(media.bytes(12));
  const mediaType = source.string(4);
  return {
    ...checked,
    'sd-hash': bytesToHex(hash),
    value: {
      ...value,
      license: media.string(3),
      release_time: media.integer(5),
      stream_type: streamType(mediaType),
      source: {
        hash: source.bytes(1) && bytesToHex(source.bytes(1)),
        name: source.string(2),
        size: source.integer(3),
        media_type: mediaType,
        url: source.string(5),
        sd_hash: bytesToHex(hash),
      },
      video: video && { width: video.integer(1), height: video.integer(2), duration: video.integer(3) },
      audio: audio && { duration: audio.integer(1) },
    },
  };
}

export async function verifyClaimOutput(record: Evidence, raw: Uint8Array, evidence: string) {
  const output = claimOutput(raw, record.nout);
  const { claim } = output;
  if (evidence === 'channel') return channelEvidence(record, output);
  if (claim[0] === 0 || (claim[0] === 1 && claim.length > 85)) return currentClaim(record, output);
  if (claim[0] !== 8) throw new Error('Unknown LBRY claim format');
  const stream = fields(claim).entries[2];
  if (claim[1] !== 1 || claim[2] !== 16 || claim[3] !== 1 || stream.number !== 3) throw new Error('Invalid v1 claim');
  const value = streamValue(stream.bytes);
  if (record['sd-hash'] !== value.source.sd_hash) throw new Error('Wrong LBRY descriptor hash');
  return {
    ...(await identity(record, output)),
    ...(await publisher(record, output, stream.end)),
    'sd-hash': value.source.sd_hash,
    value,
  };
}
