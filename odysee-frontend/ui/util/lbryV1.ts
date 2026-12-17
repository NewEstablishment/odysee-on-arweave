import { compressedSecp256k1PublicKey, verifySecp256k1Signature } from './hyperbeamSecp256k1.ts';
import { bytesToHex, claimEnvelope, protoFields, protoLengthField, type LbryTransaction } from './lbryClaim.ts';

const text = new TextDecoder('utf-8', { fatal: true });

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

// Everything here is derived from the transaction bytes alone. A claim
// names its signing channel; only `signedBy` attributes it to one.
export type LbryClaim = {
  txid: string;
  nout: number;
  id: string;
  'claim-id': string;
  'claim-name': string;
  'claim-op': 'create' | 'update';
  amount: bigint;
  kind: 'stream' | 'channel' | 'repost' | 'collection';
  value: Record<string, any>;
  'sd-hash'?: string;
  'public-key'?: string;
  'repost-target'?: string;
  signed?: { channelId: string; signature: Uint8Array; digest: Uint8Array };
};

type Output = LbryTransaction['outputs'][number];
type Decoded = Pick<LbryClaim, 'kind' | 'value' | 'sd-hash' | 'public-key' | 'repost-target' | 'signed'>;

async function sha256(...parts: Uint8Array[]) {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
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

// Some certificates wrap the SEC1 point in a secp256k1 SubjectPublicKeyInfo.
function channelKey(key: Uint8Array) {
  const point = bytesToHex(key)
    .replace(/^3056301006072a8648ce3d020106052b8104000a034200(?=04.{128}$)/, '')
    .replace(/^3036301006072a8648ce3d020106052b8104000a032200(?=0[23].{64}$)/, '');
  return compressedSecp256k1PublicKey(point);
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

async function publisher(output: Output, end: number): Promise<Pick<LbryClaim, 'signed'>> {
  const { claim, payment } = output;
  if (end === claim.length) return {};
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
  return { signed: { channelId: bytesToHex(id), signature, digest } };
}

async function v1Claim(output: Output): Promise<Decoded> {
  const { claim } = output;
  const envelope = fields(claim);
  if (claim[1] !== 1 || claim[2] !== 16) throw new Error('Invalid v1 claim');
  if (claim[3] === 2) {
    const cert = fields(envelope.bytes(4));
    if (envelope.entries.length !== 3 || cert.integer(1) !== 1 || cert.integer(2) !== 3) {
      throw new Error('Invalid v1 certificate');
    }
    return { kind: 'channel', 'public-key': channelKey(cert.bytes(4)), value: {} };
  }
  const stream = envelope.entries[2];
  if (claim[3] !== 1 || stream?.number !== 3) throw new Error('Invalid v1 claim');
  const value = streamValue(stream.bytes);
  return { kind: 'stream', value, 'sd-hash': value.source.sd_hash, ...(await publisher(output, stream.end)) };
}

function currentKind(message: Uint8Array) {
  const kinds = fields(message).entries.filter((field) => field.number >= 1 && field.number <= 4);
  if (kinds.length !== 1 || !kinds[0].bytes) throw new Error('Invalid LBRY claim type');
  return kinds[0].number;
}

function imageUrl(image?: Uint8Array) {
  const source = image && fields(image);
  return source?.string(5) || source?.string(1);
}

async function currentClaim(tx: LbryTransaction, output: Output): Promise<Decoded> {
  const { claim } = output;
  const { message, signedChannelId } = claimEnvelope(claim);
  const kind = currentKind(message);
  const data = fields(message);
  const thumbnail = imageUrl(data.bytes(10));
  const tags = data.entries.filter((entry) => entry.number === 11).map((entry) => text.decode(entry.bytes));
  const value = {
    title: data.string(8),
    description: data.string(9),
    thumbnail: thumbnail && { url: thumbnail },
    tags: tags.length ? tags : undefined,
  };
  if (kind === 2) {
    const cover = imageUrl(fields(data.bytes(2)).bytes(4));
    const key = protoLengthField(data.bytes(2), 1);
    return { kind: 'channel', 'public-key': channelKey(key), value: { ...value, cover: cover && { url: cover } } };
  }

  // V2 signs the first input outpoint and the channel hash in wire order.
  const firstInput = tx.inputs[0]?.outpoint;
  if (signedChannelId && !firstInput) throw new Error('Missing LBRY first input');
  const signed = signedChannelId && {
    channelId: signedChannelId,
    signature: claim.subarray(21, 85),
    digest: await sha256(firstInput, claim.subarray(1, 21), message),
  };
  if (kind === 4) {
    // Claim.repost (4) -> ClaimReference.claim_hash (1), in wire byte order.
    const hash = protoLengthField(data.bytes(4), 1);
    if (hash?.length !== 20) throw new Error('Invalid repost target');
    return { kind: 'repost', 'repost-target': bytesToHex(hash.slice().reverse()), value, signed };
  }
  if (kind === 3) {
    // Claim.collection (3) -> ClaimList.claim_references (2) -> claim_hash (1).
    const claims = fields(data.bytes(3))
      .entries.filter((entry) => entry.number === 2)
      .map((entry) => bytesToHex(protoLengthField(entry.bytes, 1).slice().reverse()));
    return { kind: 'collection', value: { ...value, claims }, signed };
  }

  const media = fields(data.bytes(1));
  const source = fields(media.bytes(1));
  const hash = source.bytes(6);
  if (hash?.length !== 48) throw new Error('Invalid LBRY descriptor hash');
  const video = media.bytes(11) && fields(media.bytes(11));
  const audio = media.bytes(12) && fields(media.bytes(12));
  const mediaType = source.string(4);
  return {
    kind: 'stream',
    'sd-hash': bytesToHex(hash),
    signed,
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

// Decode the claim at one output of a parsed transaction. Throws for an
// output that is not a claim or whose claim does not parse.
export async function decodeClaim(tx: LbryTransaction, nout: number): Promise<LbryClaim> {
  const output = tx.outputs[nout];
  if (!output || (output.op !== 'create' && output.op !== 'update')) throw new Error('Expected a claim or update');
  const { claim } = output;
  let decoded: Decoded;
  if (claim[0] === 8) decoded = await v1Claim(output);
  else if (claim[0] === 0 || (claim[0] === 1 && claim.length > 85)) decoded = await currentClaim(tx, output);
  else throw new Error('Unknown LBRY claim format');
  return {
    txid: tx.txid,
    nout,
    id: tx.id,
    'claim-id': output.claimId,
    'claim-name': text.decode(output.name),
    'claim-op': output.op,
    amount: output.amount,
    ...decoded,
  };
}

// The claim names this channel and its signature verifies under the
// channel's own key.
export function signedBy(claim: LbryClaim, channel: LbryClaim): boolean {
  const { signed } = claim;
  return Boolean(
    signed &&
    channel.kind === 'channel' &&
    channel['claim-id'] === signed.channelId &&
    verifySecp256k1Signature(bytesToHex(signed.signature), bytesToHex(signed.digest), channel['public-key']).verified
  );
}
