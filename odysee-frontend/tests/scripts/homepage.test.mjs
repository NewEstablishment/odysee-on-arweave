import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { constants, createHash, createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { homepageBase, script } from '../../build/homepage.mjs';
import { homepagePath, readHomepage } from '../../ui/util/homepageReceipt.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const { n } = publicKey.export({ format: 'jwk' });
const address = createHash('sha256').update(Buffer.from(n, 'base64url')).digest('base64url');
const plan = 'P'.repeat(43);
const base = homepageBase(plan);
const body = JSON.stringify({ categories: { music: { immutableIds: ['song'] } } });
const fields = {
  'ao-types': 'atom=("complete"), integer=("category-count" "created-at" "epoch-hour")',
  'cache-control': 'store, max-age=3600',
  'category-count': '1',
  complete: 'true',
  'content-digest': 'sha-256=:' + createHash('sha256').update(body).digest('base64') + ':',
  'content-hash': 'H'.repeat(43),
  'content-type': 'application/json',
  'created-at': '7200',
  'epoch-hour': '2',
  language: 'en',
  plan,
  schema: 'odysee-homepage@1.0',
  type: 'homepage-snapshot',
};

function unsigned(message) {
  const keys = Object.keys(message).map((name) => JSON.stringify(name));
  const mac = createHmac('sha256', 'ao');
  for (const key of keys) mac.update(key + ': ' + message[JSON.parse(key)] + '\n');
  mac.update('"@signature-params": (' + keys.join(' ') + ');alg="hmac-sha256";keyid="hmac:constant:ao"');
  return mac.digest('base64url');
}

const request = unsigned({ 'ao-types': 'integer=("hour")', hour: '2', language: 'en', '@path': 'homepage' });
const hashpath = 'ao:' + base + '/ao:' + request + '.' + unsigned(fields);
const params = '("hashpath");alg="rsa-pss-sha512";keyid="' + address + '";public-key="' + n + '"';
const signature = sign('sha512', Buffer.from('"hashpath": ' + hashpath + '\n"@signature-params": ' + params), {
  key: privateKey,
  padding: constants.RSA_PKCS1_PSS_PADDING,
  saltLength: 64,
});

function read({ headers, data, signer, script, expectedPlan, language, hour } = {}) {
  const response = new Response(data ?? body, {
    headers: {
      ...fields,
      hashpath,
      'signature-input': 'node=' + params,
      signature: 'node=:' + signature.toString('base64') + ':',
      ...headers,
    },
  });
  return readHomepage(response, signer ?? address, script ?? base, expectedPlan ?? plan, language ?? 'en', hour ?? 2);
}

test('selects the Lua script before applying the isolated hour request on any host', () => {
  const script = 'S'.repeat(43);
  assert.equal(
    homepagePath(script, 'en', 2),
    `/~message@1.0&script=(${script}~lua@5.3a)/(&?path=script)/(&language=en&hour+integer=2?path=homepage)`
  );
});

test('accepts a signed complete hour and dates each row', async () => {
  assert.deepEqual((await read()).categories.music, { immutableIds: ['song'], snapshotCreatedAt: 7200 });
});

for (const [reason, change] of Object.entries({
  partial: { headers: { complete: 'false', 'cache-control': 'no-store' } },
  body: { data: body.replace('song', 'other') },
  script: { script: 'S'.repeat(43) },
  plan: { expectedPlan: 'Q'.repeat(43) },
  language: { language: 'de' },
  hour: { hour: 3 },
  signer: { signer: 'X'.repeat(43) },
  signature: { headers: { signature: 'node=:AAAA:' } },
  hashpath: { headers: { hashpath: hashpath + 'a' } },
  metadata: { headers: { 'content-hash': 'X'.repeat(43) } },
})) {
  test('rejects a mismatched or incomplete response (' + reason + ')', async () => {
    await assert.rejects(read(change), /homepage/);
  });
}

const visibility = {
  'c:unlisted': false,
  'c:private': false,
  ' C:Unlisted ': false,
  'c:scheduled:hide': true,
  'c:members-only': true,
};

// Run the program with the node's Lua interpreter. The source ignores not_tags
// and the exact read is clean, so selection must check the returned candidate.
const fixture = `
    local banner = { txid = string.rep("a", 64), nout = 0, claim_id = "channel", value_type = "channel" }
    local video = {
        txid = string.rep("b", 64), nout = 0, value_type = "stream", signing_channel = banner,
        sd_hash = "hash", value = { tags = {}, thumbnail = "image", release_time = 1,
            source = { sd_hash = "hash", media_type = "video/mp4" } }
    }
    local candidate = copy(video)
    candidate.claim_id = "video"
    local result = { queries = {} }
    ao = { resolve = function(req)
        if req.device == "json@1.0" then return "ok", { items = { candidate } } end
        if req.path == "/~search@1.0/query" then
            result.filter = req.filter
            return "ok", { "local" }
        end
        if req.read == "local" then return "ok", candidate end
        local query = string.match(req.read, "^odysee/source%-claims/(.+)")
        if query then
            table.insert(result.queries, query)
            return "ok", { body = "claims" }
        end
        if string.find(req.read, "odysee/claim/") or string.find(req.read, banner.txid) then return "ok", banner end
        return "ok", video
    end }
    for _, tag in ipairs(read_json('${JSON.stringify(Object.keys(visibility))}')) do
        candidate.value.tags = { tag }
        local verified = { media = {}, channel = {} }
        local row = collect_category({ pageSize = 1, pinnedClaimIds = { "video" } }, 2, 1, verified)
        local search = collect_category({ pageSize = 1, source = "search" }, 2, 1, verified)
        local featured = materialize_featured({ { url = "https://example.org/@channel" } }, 2, verified)
        result[tag] = { category = row ~= nil, search = search ~= nil, featured = #featured > 0 }
    end
    return encode_json(result)
`;
const run =
  '[Lua] = init:get_plain_arguments(), {ok, [Json], _} = luerl:do(Lua, luerl:init()), io:put_chars(Json), halt().';

function missingDependency(message) {
  const error = new Error(message);
  error.stack = '';
  throw error;
}

let selection;
function getSelection() {
  if (selection) return selection;
  const cwd = new URL('../../', import.meta.url);
  const luerl = '../_build/default/lib/luerl/ebin';
  if (!existsSync(new URL(luerl + '/luerl.beam', cwd))) {
    missingDependency('Luerl is missing. Run rebar3 compile from the repository root.');
  }
  const args = ['-noshell', '-pa', luerl, '-eval', run, '-extra', script + fixture];
  try {
    selection = JSON.parse(execFileSync('erl', args, { cwd, encoding: 'utf8' }));
    return selection;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    missingDependency('erl is missing. Install Erlang/OTP and add its bin directory to PATH.');
  }
}

test('category, pinned and featured requests exclude mature, unlisted and private streams', () => {
  for (const query of getSelection().queries) {
    const tags = JSON.parse(decodeURIComponent(query)).not_tags.split(',');
    for (const tag of ['mature', 'nsfw', 'c:unlisted', 'c:private']) assert.ok(tags.includes(tag), tag);
    for (const tag of ['c:scheduled:hide', 'c:members-only']) assert.ok(!tags.includes(tag), tag);
  }
});

test('local search excludes unlisted and private streams', () => {
  assert.ok(getSelection().filter.includes('tags NOT IN ["c:unlisted", "c:private"]'));
});

for (const [tag, visible] of Object.entries(visibility)) {
  test('category, local search and featured selection for ' + JSON.stringify(tag), () => {
    assert.deepEqual(getSelection()[tag], { category: visible, search: visible, featured: visible });
  });
}
