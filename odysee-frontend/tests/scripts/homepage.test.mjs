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

// Run the program with the node's Lua interpreter against a node that answers
// only the generic search and reads by ID. The index ignores `not` and the
// reads are clean, so selection must check each transaction it reads.
const channelClaim = 'c'.repeat(40);
const videoClaim = 'd'.repeat(40);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest();
const txId = (raw) =>
  Buffer.from(sha256(sha256(raw)))
    .reverse()
    .toString('base64url');
const fixture = `
    local channel = { raw = "channel transaction", outputs = { ["0"] = {
        ["claim-id"] = "${channelClaim}", ["claim-name"] = "@channel", ["public-key"] = "02" } } }
    local output = { ["claim-id"] = "${videoClaim}", ["claim-name"] = "video",
        ["signing-channel-id"] = "${channelClaim}",
        value = { tags = {}, thumbnail = { url = "image" }, release_time = 1,
            source = { sd_hash = "hash", media_type = "video/mp4" } } }
    local video = { raw = "video transaction", outputs = { ["0"] = output } }
    local units = {
        [transaction_id(channel)] = channel,
        [transaction_id(video)] = video,
        ["~lbry@1.0/claims/${channelClaim}"] = channel,
        ["~lbry@1.0/claims/${videoClaim}"] = video
    }
    local result = { paths = {}, listings = {}, uploads = {} }
    ao = { resolve = function(req)
        result.paths[req.path] = true
        if req.path == "/~search-index@1.0/query" then
            local where = req.where and read_json(req.where) or {}
            if where["claim-name"] then return "ok", { ids = { transaction_id(channel) } } end
            if where.type then
                table.insert(result.uploads, {
                    where = where, ["not"] = read_json(req["not"]), any = req.any and read_json(req.any),
                    sort = req.sort, since = req.since, ["until"] = req["until"]
                })
                return "ok", { ids = {} }
            end
            table.insert(result.listings, {
                where = where, ["not"] = read_json(req["not"]),
                sort = req.sort, since = req.since, ["until"] = req["until"]
            })
            return "ok", { ids = { transaction_id(video) } }
        end
        if req.path == "/~cache@1.0/read" and units[req.read] then return "ok", units[req.read] end
        return "error", "not found"
    end }
    local function choose(url)
        local selection = { units = {}, channels = {} }
        local row = collect_category({ pageSize = 1, pinnedClaimIds = { "${videoClaim}" } }, 2, 1, selection)
        local featured = materialize_featured({ { url = url or "https://example.org/@channel:c" } }, 2, selection)
        return row, featured
    end
    for _, tag in ipairs(read_json('${JSON.stringify(Object.keys(visibility))}')) do
        output.value.tags = { tag }
        local row, featured = choose()
        result[tag] = { category = row ~= nil, featured = #featured > 0 }
    end
    output.value.tags = {}
    local row, featured = choose()
    result.row = row
    result.featured = featured
    local _, elsewhere = choose("https://example.org/@channel:d")
    result.otherPrefix = #elsewhere
    output.value.video = { duration = 30, width = 1080, height = 1920 }
    result.portraitShort = choose() ~= nil
    output.value.video = { duration = 30, width = 1920, height = 1080 }
    result.landscapeShort = choose() ~= nil
    output.value.video = nil
    output.value.release_time = 3
    result.unreleased = choose() ~= nil
    local where, exclude = category_filters({
        channelIds = { "e" }, excludedChannelIds = { "f" }, tags = { "gaming" }, searchLanguages = { "en" }
    })
    result.filters = { where = where, ["not"] = exclude }
    local uploads = result.uploads
    result.uploads = {}
    collect_uploads({ tags = { "gaming" }, searchLanguages = { "en", "fr" } },
        { now = 2, since = 1, selection = { units = {}, channels = {}, uploads = {} } }, 1, 1)
    result.uploadFilters = result.uploads
    result.uploads = uploads
    result.languages = {
        has_language({ ["language:en"] = "en" }, { "EN" }),
        has_language({ ["language:fr"] = "fr", ["language:en"] = "en" }, { "en" }),
        has_language({ languages = '["en"]' }, { "en" }),
        has_language({ ["language:fr"] = "fr" }, { "en" })
    }
    output.value.release_time = 1
    local listings = result.listings
    result.listings = {}
    result.older = collect_category({ pageSize = 1 }, 1 + 40 * 86400, 1, { units = {}, channels = {} }) ~= nil
    result.olderListings = result.listings
    result.listings = listings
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

test('reads only through the generic search and by ID', () => {
  assert.deepEqual(Object.keys(getSelection().paths).sort(), ['/~cache@1.0/read', '/~search-index@1.0/query']);
});

test('category and featured listings exclude mature, unlisted and private streams', () => {
  const { listings } = getSelection();
  assert.ok(listings.length > 0);
  for (const listing of listings) {
    const tags = listing.not.tags;
    for (const tag of ['mature', 'nsfw', 'c:unlisted', 'c:private']) assert.ok(tags.includes(tag), tag);
    for (const tag of ['c:scheduled:hide', 'c:members-only']) assert.ok(!tags.includes(tag), tag);
  }
});

test('a row asks for native uploads before the hour, without mature, unlisted or private topics', () => {
  const { uploads } = getSelection();
  const topic = (tag) => 'topic:' + encodeURIComponent(tag).toLowerCase();
  assert.ok(uploads.length > 0);
  for (const listing of uploads) {
    assert.deepEqual(listing.where.type, ['video', 'music', 'image', 'blog-post']);
    for (const tag of ['mature', 'nsfw', 'c:unlisted', 'c:private']) assert.equal(listing.not[topic(tag)], tag);
    for (const tag of ['c:scheduled:hide', 'c:members-only']) assert.equal(listing.not[topic(tag)], undefined);
    assert.equal(listing.sort, 'newest');
  }
  assert.ok(uploads.some(({ since, until }) => since === 2 - 30 * 86400 && until === 2));
});

test('a row asks for native uploads of its tags and languages by their keys', () => {
  const { uploadFilters, languages } = getSelection();
  assert.deepEqual(
    uploadFilters.map(({ any }) => any),
    [[{ 'topic:gaming': 'gaming' }, { 'language:en': 'en', 'language:fr': 'fr' }]]
  );
  // An upload signs one `Language:<code>` key per language, never a list.
  assert.deepEqual(languages, [true, true, false, false]);
});

test("listings ask for streams, and a featured channel's for its claim ID", () => {
  const { listings } = getSelection();
  for (const { where } of listings) assert.deepEqual(where.stream_type, ['video', 'audio', 'image', 'document']);
  assert.ok(listings.some(({ where }) => where['signing-channel-id']?.[0] === channelClaim));
});

test('listings ask for the newest streams before the hour, rows within their days', () => {
  const { listings } = getSelection();
  for (const listing of listings) assert.equal(listing.sort, 'newest');
  const featured = listings.filter(({ where }) => where['signing-channel-id']);
  assert.ok(featured.length && featured.every(({ since, until }) => since === undefined && until === 2));
  assert.ok(listings.some(({ since, until }) => since === 2 - 30 * 86400 && until === 2));
});

test('a short row goes further back, from where its days end', () => {
  const { older, olderListings } = getSelection();
  const now = 1 + 40 * 86400;
  assert.equal(older, true);
  assert.deepEqual(
    olderListings.map(({ since, until }) => [since, until]),
    [
      [now - 30 * 86400, now],
      [now - 365 * 86400, now - 30 * 86400],
    ]
  );
});

test('rows name transactions and their channels by transaction ID', () => {
  const { row, featured } = getSelection();
  assert.deepEqual(row.immutableIds, [txId('video transaction')]);
  assert.deepEqual(row.immutableSigningChannelIds, { [txId('video transaction')]: txId('channel transaction') });
  assert.equal(featured[0].immutableId, txId('channel transaction'));
  assert.deepEqual(featured[0].immutableIds, [txId('video transaction')]);
});

test('a featured address with another claim ID prefix finds no channel', () => {
  assert.equal(getSelection().otherPrefix, 0);
});

test('portrait shorts and unreleased streams are left out', () => {
  const selection = getSelection();
  assert.equal(selection.portraitShort, false);
  assert.equal(selection.landscapeShort, true);
  assert.equal(selection.unreleased, false);
});

test("a category's channels, tags and languages become exact filters", () => {
  const { where, not } = getSelection().filters;
  assert.deepEqual(where, {
    languages: ['en'],
    'signing-channel-id': ['e'],
    stream_type: ['video', 'audio', 'image', 'document'],
    tags: ['gaming'],
  });
  assert.deepEqual(not['signing-channel-id'], ['f']);
  assert.ok(not.tags.includes('c:unlisted'));
});

for (const [tag, visible] of Object.entries(visibility)) {
  test('category and featured selection for ' + JSON.stringify(tag), () => {
    assert.deepEqual(getSelection()[tag], { category: visible, featured: visible });
  });
}
