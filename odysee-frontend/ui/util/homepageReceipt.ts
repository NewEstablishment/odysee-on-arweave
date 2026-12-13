import { committerAddress } from './nativeMessageVerification.ts';

const encoder = new TextEncoder();

// Start with a device so the name hook cannot route the call to the manifest.
// Group both steps to keep browser headers out of the lookup and the Lua request.
export function homepagePath(script: string, language: string, hour: number) {
  const request = `&language=${encodeURIComponent(language)}&hour+integer=${hour}?path=homepage`;
  return `/~message@1.0&script=(${script}~lua@5.3a)/(&?path=script)/(${request})`;
}

function base64(bytes: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function id(bytes: ArrayBuffer) {
  return base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode(value: string) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}

// Stock httpsig@1.0 uses a public constant for the unsigned message ID.
// Compute the two IDs from the expected fields, never a supplied field list.
async function unsignedId(fields: Record<string, string>) {
  const key = await crypto.subtle.importKey('raw', encoder.encode('ao'), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const names = Object.keys(fields).map((name) => `"${name}"`);
  const lines = Object.values(fields).map((value, index) => `${names[index]}: ${value}`);
  lines.push(`"@signature-params": (${names.join(' ')});alg="hmac-sha256";keyid="hmac:constant:ao"`);
  return id(await crypto.subtle.sign('HMAC', key, encoder.encode(lines.join('\n'))));
}

async function signedByNode(headers: Headers, hashpath: string, address: string) {
  const input = headers.get('signature-input') || '';
  const match = input.match(
    /(?:^|, )([\w-]+)=(\("hashpath"\);alg="rsa-pss-sha512";keyid="([^"]+)";public-key="([\w-]+)")(?=, |$)/
  );
  if (!match) return false;
  const [, label, params, keyId, n] = match;
  if (committerAddress(keyId) !== address || id(await crypto.subtle.digest('SHA-256', decode(n))) !== address) {
    return false;
  }
  const signature = headers
    .get('signature')
    ?.split(', ')
    .find((part) => part.startsWith(label + '=:'));
  if (!signature?.endsWith(':')) return false;
  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: 'RSA', n, e: 'AQAB' },
    { name: 'RSA-PSS', hash: 'SHA-512' },
    false,
    ['verify']
  );
  return crypto.subtle.verify(
    { name: 'RSA-PSS', saltLength: 64 },
    key,
    decode(signature.slice(label.length + 2, -1)),
    encoder.encode(`"hashpath": ${hashpath}\n"@signature-params": ${params}`)
  );
}

export async function readHomepage(
  response: Response,
  address: string | null,
  base: string,
  plan: string,
  language: string,
  hour: number
) {
  const { headers } = response;
  if (!response.ok || !address || headers.get('complete') !== 'true') throw new Error('Incomplete homepage');

  const body = await response.arrayBuffer();
  const digest = base64(await crypto.subtle.digest('SHA-256', body));
  const requestId = await unsignedId({
    'ao-types': 'integer=("hour")',
    hour: String(hour),
    language,
    '@path': 'homepage',
  });
  const result = {
    'ao-types': 'atom=("complete"), integer=("category-count" "created-at" "epoch-hour")',
    'cache-control': 'store, max-age=3600',
    'category-count': headers.get('category-count') || '',
    complete: 'true',
    'content-digest': `sha-256=:${digest}:`,
    'content-hash': headers.get('content-hash') || '',
    'content-type': 'application/json',
    'created-at': String(hour * 3600),
    'epoch-hour': String(hour),
    language,
    plan,
    schema: 'odysee-homepage@1.0',
    type: 'homepage-snapshot',
  };
  if (Object.entries(result).some(([name, value]) => headers.get(name) !== value)) {
    throw new Error('Unexpected homepage fields');
  }
  const resultId = await unsignedId(result);
  const hashpath = `ao:${base}/ao:${requestId}.${resultId}`;
  if (headers.get('hashpath') !== hashpath || !(await signedByNode(headers, hashpath, address))) {
    throw new Error('Invalid homepage receipt');
  }

  const homepage = JSON.parse(new TextDecoder().decode(body));
  const categories = Object.values(homepage?.categories || {});
  if (!categories.length || categories.length !== Number(headers.get('category-count'))) {
    throw new Error('Invalid homepage categories');
  }
  for (const category of categories as Array<Record<string, any>>) {
    if (!Array.isArray(category.immutableIds) || !category.immutableIds.length) throw new Error('Empty homepage row');
    category.snapshotCreatedAt = hour * 3600;
  }
  return homepage;
}
