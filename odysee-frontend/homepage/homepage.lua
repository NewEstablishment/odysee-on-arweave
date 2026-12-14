-- Select one language for one hour from the plan named by this message.
--
--     GET /(<ScriptID>~lua@5.3a/homepage&language=en&hour+integer=<epoch hour>)
--
-- The parentheses keep the request to the keys written inside them. Outside
-- them the node adds the HTTP headers to the request, and every browser's
-- headers would then be another request, executed and stored on its own.
--
local SNAPSHOT_SCHEMA = "odysee-homepage@1.0"
local SNAPSHOT_TYPE = "homepage-snapshot"
local DEFAULT_PAGE_SIZE = 12
local DEFAULT_POOL_SIZE = 36
local SEARCH_PAGE_SIZE = 36
local MAX_SEARCH_PAGES = 15
local STORE_READ_ATTEMPTS = 1
local EXCLUDED_TAG_LIST = {
    "porn", "porno", "nsfw", "mature", "xxx", "sex", "creampie", "blowjob",
    "handjob", "boobs", "big boobs", "big dick", "pussy", "cumshot", "anal",
    "hard fucking", "ass", "fuck", "hentai", "c:unlisted", "c:private"
}
local EXCLUDED_TAGS = {}
for _, tag in ipairs(EXCLUDED_TAG_LIST) do EXCLUDED_TAGS[tag] = true end

local function copy(value)
    if type(value) ~= "table" then return value end
    local result = {}
    for key, item in pairs(value) do result[key] = copy(item) end
    return result
end

local function array(value)
    if type(value) ~= "table" then
        if value == nil then return {} end
        return { value }
    end
    local indexed = {}
    for key, item in pairs(value) do
        local number = tonumber(key)
        if number ~= nil then table.insert(indexed, { key = number, value = item }) end
    end
    if #indexed == 0 then return value end
    table.sort(indexed, function(left, right) return left.key < right.key end)
    local result = {}
    for _, item in ipairs(indexed) do table.insert(result, item.value) end
    return result
end

local function positive(value, fallback)
    local number = tonumber(value)
    if number == nil or number < 1 then return fallback end
    return math.floor(number)
end

local function same_text(left, right)
    return left ~= nil and right ~= nil and tostring(left) == tostring(right)
end

local function outpoint(item)
    if type(item) ~= "table" or item.txid == nil or item.nout == nil then return nil end
    local nout = tonumber(item.nout)
    if nout == nil or nout < 0 or nout ~= math.floor(nout) then return nil end
    local nout_text = string.gsub(tostring(nout), "%.0$", "")
    return tostring(item.txid) .. ":" .. nout_text
end

local function channel(item)
    if type(item) ~= "table" then return nil end
    local signing = item.signing_channel or item["signing-channel"]
    if type(signing) ~= "table" then return nil end
    return signing
end

local function decode_json(body)
    if type(body) ~= "string" then return nil end
    local status, decoded = ao.resolve(
        { device = "json@1.0", body = body },
        { path = "deserialize", bundle = true }
    )
    if status ~= "ok" then return nil end
    return decoded
end

local function encode_json(value)
    local function escape(text)
        return string.gsub(tostring(text), '[%z\1-\31\\"]', function(character)
            if character == '"' then return '\\"' end
            if character == '\\' then return '\\\\' end
            if character == '\b' then return '\\b' end
            if character == '\f' then return '\\f' end
            if character == '\n' then return '\\n' end
            if character == '\r' then return '\\r' end
            if character == '\t' then return '\\t' end
            return string.format('\\u%04x', string.byte(character))
        end)
    end

    local function encode(item, active)
        local item_type = type(item)
        if item == nil then return "null" end
        if item_type == "boolean" then return item and "true" or "false" end
        if item_type == "number" then
            if item ~= item or item == math.huge or item == -math.huge then return nil end
            return tostring(item)
        end
        if item_type == "string" then return '"' .. escape(item) .. '"' end
        if item_type ~= "table" or active[item] then return nil end

        active[item] = true
        local count = 0
        local highest = 0
        local indexed = true
        for key, _ in pairs(item) do
            count = count + 1
            if type(key) ~= "number" or key < 1 or key ~= math.floor(key) then
                indexed = false
            elseif key > highest then
                highest = key
            end
        end

        local parts = {}
        if indexed and count > 0 and highest == count then
            for index = 1, highest do
                local encoded = encode(item[index], active)
                if encoded == nil then active[item] = nil return nil end
                table.insert(parts, encoded)
            end
            active[item] = nil
            return "[" .. table.concat(parts, ",") .. "]"
        end

        local keys = {}
        for key, _ in pairs(item) do
            if type(key) ~= "string" then active[item] = nil return nil end
            table.insert(keys, key)
        end
        table.sort(keys)
        for _, key in ipairs(keys) do
            local encoded = encode(item[key], active)
            if encoded == nil then active[item] = nil return nil end
            table.insert(parts, '"' .. escape(key) .. '":' .. encoded)
        end
        active[item] = nil
        return "{" .. table.concat(parts, ",") .. "}"
    end

    return encode(value, {})
end

local function percent_encode(value)
    return string.gsub(tostring(value), "([^%w%-_%.~])", function(character)
        return string.format("%%%02X", string.byte(character))
    end)
end

local function store_read(path)
    -- Search may return a bare txid:nout as well as an exact AO ID.
    local native = #path == 43 and string.match(path, "^[%w_-]+$")
    local device = native and "/~cache@1.0/read" or "/~odysee-store@1.0/read"
    for _ = 1, STORE_READ_ATTEMPTS do
        local status, result = ao.resolve({
            path = device,
            read = path,
            ["cache-control"] = { "no-store", "no-cache" }
        })
        if status == "ok" and type(result) == "table" then return result end
    end
    return nil
end

local function resolve_field(message, key)
    if type(message) ~= "table" then return nil end
    if message[key] ~= nil then return message[key] end
    local linked = message[key .. "+link"]
    if type(linked) == "string" then
        local loaded = store_read(linked)
        if loaded ~= nil then return loaded end
    end
    local status, value = ao.resolve(message, key)
    if status ~= "ok" then return nil end
    return value
end

local function display_claim(item)
    if type(item) ~= "table" then return nil end
    local reposted = item.reposted_claim or item["reposted-claim"]
    if type(reposted) == "table" then return reposted end
    return item
end

local function is_repost(item)
    if type(item) ~= "table" then return false end
    local value_type = item.value_type or item["value-type"]
    return value_type == "repost" or
        type(item.reposted_claim or item["reposted-claim"]) == "table"
end

local function has_usable_thumbnail(item)
    local displayed = display_claim(item)
    local value = resolve_field(displayed, "value")
    if type(value) ~= "table" then return false end
    local thumbnail = resolve_field(value, "thumbnail")
    local url = type(thumbnail) == "table" and (thumbnail.url or thumbnail["url"]) or thumbnail
    return type(url) == "string" and string.match(url, "%S") ~= nil
end

local function has_supported_media(item)
    local displayed = display_claim(item)
    local value = resolve_field(displayed, "value")
    if type(value) ~= "table" then return false end
    local source = resolve_field(value, "source")
    if type(source) ~= "table" then return false end
    local sd_hash = source.sd_hash or source["sd-hash"]
    local media_type = source.media_type or source["media-type"]
    local stream_type = value.stream_type or value["stream-type"]
    if type(sd_hash) ~= "string" or sd_hash == "" or type(media_type) ~= "string" then return false end
    media_type = string.lower(media_type)
    return string.match(media_type, "^video/") ~= nil or
        string.match(media_type, "^audio/") ~= nil or
        string.match(media_type, "^image/") ~= nil or
        (stream_type == "document" and string.match(media_type, "^text/markdown") ~= nil)
end

local function has_excluded_tag(item)
    local displayed = display_claim(item)
    local value = resolve_field(displayed, "value")
    local tags = type(value) == "table" and resolve_field(value, "tags") or nil
    for _, raw_tag in ipairs(array(tags)) do
        local tag = string.lower(tostring(raw_tag))
        tag = string.gsub(tag, "^%s+", "")
        tag = string.gsub(tag, "%s+$", "")
        if EXCLUDED_TAGS[tag] then return true end
    end
    return false
end

local function effective_release_time(item)
    local displayed = display_claim(item)
    local value = resolve_field(displayed, "value")
    local release_time = type(value) == "table" and
        (value.release_time or value["release-time"]) or nil
    if release_time == nil and type(displayed) == "table" then
        release_time = displayed.release_time or displayed["release-time"] or displayed.timestamp
    end
    return tonumber(release_time)
end

local function is_homepage_eligible(item, now)
    if is_repost(item) then return false end
    if has_excluded_tag(item) then return false end
    if not has_supported_media(item) then return false end
    if not has_usable_thumbnail(item) then return false end
    local release_time = effective_release_time(item)
    return release_time == nil or release_time <= now
end

local function source_search(query)
    local normalized = copy(query)
    for _, key in ipairs({
        "channel_ids", "claim_ids", "not_channel_ids", "claim_type",
        "any_tags", "not_tags", "order_by", "any_languages"
    }) do
        if type(normalized[key]) == "table" then
            local values = {}
            for _, item in ipairs(array(normalized[key])) do table.insert(values, tostring(item)) end
            normalized[key] = table.concat(values, ",")
        end
    end
    local encoded = encode_json(normalized)
    if encoded == nil then return {} end
    local response = store_read("odysee/source-claims/" .. percent_encode(encoded))
    if response == nil then return {} end
    local decoded = decode_json(resolve_field(response, "body"))
    local items = resolve_field(decoded, "items")
    if type(items) ~= "table" then return {} end
    return array(items)
end

local function is_materializable_media(item)
    if type(item) ~= "table" then return false end
    local value_type = item.value_type or item["value-type"]
    if value_type ~= "stream" then return false end
    return has_supported_media(item)
end

local function is_channel(item)
    if type(item) ~= "table" then return false end
    local value_type = item.value_type or item["value-type"]
    if value_type ~= nil then return value_type == "channel" end
    local name = item["claim-name"] or item.name
    return type(name) == "string" and string.sub(name, 1, 1) == "@"
end

local SHA256_K = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
}

local function sha256(message)
    local function rotate(value, count)
        return ((value >> count) | (value << (32 - count))) & 0xffffffff
    end
    local state = {
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    }
    local bits = #message * 8
    message = message .. string.char(128)
    while #message % 64 ~= 56 do message = message .. string.char(0) end
    for shift = 56, 0, -8 do message = message .. string.char((bits >> shift) & 0xff) end
    for offset = 1, #message, 64 do
        local w = {}
        for index = 0, 15 do
            local b1, b2, b3, b4 = string.byte(message, offset + index * 4, offset + index * 4 + 3)
            w[index] = (b1 << 24) | (b2 << 16) | (b3 << 8) | b4
        end
        for index = 16, 63 do
            local s0 = rotate(w[index - 15], 7) ~ rotate(w[index - 15], 18) ~ (w[index - 15] >> 3)
            local s1 = rotate(w[index - 2], 17) ~ rotate(w[index - 2], 19) ~ (w[index - 2] >> 10)
            w[index] = (w[index - 16] + s0 + w[index - 7] + s1) & 0xffffffff
        end
        local a, b, c, d, e, f, g, h =
            state[1], state[2], state[3], state[4], state[5], state[6], state[7], state[8]
        for index = 0, 63 do
            local s1 = rotate(e, 6) ~ rotate(e, 11) ~ rotate(e, 25)
            local choice = (e & f) ~ ((~e & 0xffffffff) & g)
            local t1 = (h + s1 + choice + SHA256_K[index + 1] + w[index]) & 0xffffffff
            local s0 = rotate(a, 2) ~ rotate(a, 13) ~ rotate(a, 22)
            local majority = (a & b) ~ (a & c) ~ (b & c)
            local t2 = (s0 + majority) & 0xffffffff
            h = g
            g = f
            f = e
            e = (d + t1) & 0xffffffff
            d = c
            c = b
            b = a
            a = (t1 + t2) & 0xffffffff
        end
        local next_state = { a, b, c, d, e, f, g, h }
        for index = 1, 8 do state[index] = (state[index] + next_state[index]) & 0xffffffff end
    end
    local digest = {}
    for index = 1, 8 do
        for shift = 24, 0, -8 do table.insert(digest, string.char((state[index] >> shift) & 0xff)) end
    end
    return table.concat(digest)
end

local BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

local function base64url(bytes)
    local result = {}
    for offset = 1, #bytes, 3 do
        local b1, b2, b3 = string.byte(bytes, offset, offset + 2)
        local chunk = (b1 << 16) | ((b2 or 0) << 8) | (b3 or 0)
        local count = b3 and 4 or (b2 and 3 or 2)
        for position = 1, count do
            local index = (chunk >> (18 - (position - 1) * 6)) & 0x3f
            table.insert(result, string.sub(BASE64URL, index + 1, index + 1))
        end
    end
    return table.concat(result)
end

-- The ID of the `lbry@1.0' outpoint commitment on claim-output evidence, as
-- `lib_lbry_commitment:commitment_id/1' derives it: the SHA-256 of the txid
-- bytes followed by the output index as 32 big-endian bits. Lua is given only
-- the signed commitments of a message, and native commitments have no
-- committer, so the ID cannot be read from the evidence.
local function outpoint_id(txid, nout)
    if type(txid) ~= "string" or #txid ~= 64 or string.match(txid, "^%x+$") == nil then return nil end
    local bytes = string.gsub(string.lower(txid), "%x%x", function(pair)
        return string.char(tonumber(pair, 16))
    end)
    for shift = 24, 0, -8 do bytes = bytes .. string.char((nout >> shift) & 0xff) end
    return base64url(sha256(bytes))
end

-- A channel or video can appear in several rows. Share its verified outpoint
-- only within this selection. Never reuse a failed read or a different kind.
local function exact_outpoint(item, expected_type, verified)
    local locator = outpoint(item)
    if locator == nil then return nil end
    if expected_type == "media" and not is_materializable_media(item) then return nil end
    if expected_type == "channel" and not is_channel(item) then return nil end
    local known = verified[expected_type][locator]
    if known ~= nil then return known end
    local response = store_read(
        "odysee/claim-output/" .. tostring(item.txid) .. "/" .. string.match(locator, ":(%d+)$")
    )
    if response == nil then return nil end
    if expected_type == "media" and (item.value_type or item["value-type"]) == "stream" then
        local sd_hash = response["sd-hash"] or response.sd_hash
        if type(sd_hash) ~= "string" or sd_hash == "" then return nil end
    end
    if expected_type == "channel" and not is_channel(response) then return nil end
    local id = outpoint_id(tostring(item.txid), math.floor(tonumber(string.match(locator, ":(%d+)$"))))
    verified[expected_type][locator] = id
    return id
end

local function exact_id(id)
    if type(id) ~= "string" or id == "" then return nil end
    local response = store_read(id)
    if response == nil then return nil end
    return id
end

local function exact_homepage_id(id, now)
    if type(id) ~= "string" or id == "" then return nil end
    local response = store_read(id)
    if response == nil or not is_homepage_eligible(response, now) then return nil end
    return id
end

local function local_search(category, pool_size, now)
    local status, result = ao.resolve({
        path = "/~search@1.0/query",
        q = "",
        limit = math.min(100, pool_size),
        filter = {
            'claim_type IN ["stream"]', "nsfw = 0",
            'tags NOT IN ["c:unlisted", "c:private"]'
        },
        sort = { "release_time:desc" },
        ["cache-control"] = { "no-store", "no-cache" }
    })
    if status ~= "ok" or type(result) ~= "table" then return nil end

    local ids = {}
    local seen = {}
    for _, raw_id in ipairs(array(result)) do
        local candidate_id = tostring(raw_id)
        local candidate = store_read(candidate_id)
        local id = candidate ~= nil and candidate_id or nil
        if id ~= nil and is_homepage_eligible(candidate, now) and not seen[id] then
            seen[id] = true
            table.insert(ids, id)
        end
    end
    local page_size = positive(category.pageSize, DEFAULT_PAGE_SIZE)
    if #ids < page_size then return nil end
    local visible = {}
    for index = 1, math.min(page_size, #ids) do visible[index] = ids[index] end
    return { immutableIds = visible, immutablePoolIds = ids, immutableSigningChannelIds = {} }
end

local function category_query(category, now, page, page_size, relaxed)
    local order = category.order
    local order_by = { "trending_group", "trending_mixed" }
    if order == "new" then order_by = { "release_time" } end
    if order == "top" then order_by = { "effective_amount" } end

    local claim_types = { "stream" }
    local days = positive(category.daysOfContent, 30)
    if relaxed then days = math.max(days * 4, 365) end
    local query = {
        claim_type = claim_types,
        order_by = order_by,
        page = page,
        page_size = page_size,
        exclude_shorts = true,
        not_tags = EXCLUDED_TAG_LIST
    }

    if type(category.channelIds) == "table" and #category.channelIds > 0 then
        query.channel_ids = category.channelIds
    end
    if type(category.excludedChannelIds) == "table" and #category.excludedChannelIds > 0 then
        query.not_channel_ids = category.excludedChannelIds
    end
    if type(category.tags) == "table" and #category.tags > 0 then query.any_tags = category.tags end
    if type(category.searchLanguages) == "table" and #category.searchLanguages > 0 then
        query.any_languages = category.searchLanguages
    end
    if category.duration ~= nil then query.duration = category.duration end
    query.timestamp = ">" .. tostring(now - days * 86400)
    query.release_time = "<" .. tostring(now)
    query.limit_claims_per_channel = 1
    return query
end

local function remove_id(ids, id)
    for index = #ids, 1, -1 do
        if ids[index] == id then table.remove(ids, index) end
    end
end

local function source_claim_id(item)
    if type(item) ~= "table" then return nil end
    local id = item.claim_id or item["claim-id"]
    if type(id) ~= "string" then return nil end
    return string.lower(id)
end

local function media_metadata(item)
    if type(item) ~= "table" or type(item.value) ~= "table" then return nil end
    local metadata = {}
    for _, kind in ipairs({ "audio", "video" }) do
        local media = item.value[kind]
        local duration = type(media) == "table" and tonumber(media.duration) or nil
        if duration ~= nil and duration > 0 then
            metadata[kind] = { duration = duration }
        end
    end
    if next(metadata) == nil then return nil end
    return metadata
end

local function append_candidate(state, item, replace_channel, explicitly_configured)
    if not is_homepage_eligible(item, state.now) then return nil end
    local source_locator = outpoint(item)
    if source_locator == nil then return nil end
    if state.seen[source_locator] ~= nil then return state.seen[source_locator] end
    local signing = channel(item)
    if signing == nil then return nil end
    local signing_claim_id = source_claim_id(signing)
    if state.allowed_channels ~= nil and explicitly_configured ~= true and
        (signing_claim_id == nil or state.allowed_channels[signing_claim_id] ~= true) then
        return nil
    end
    local signing_source_locator = nil
    local signing_id = nil
    if signing ~= nil then
        signing_source_locator = outpoint(signing)
        if signing_source_locator == nil then return nil end
    end
    local existing_channel_media = signing_source_locator ~= nil and
        state.seen_channels[signing_source_locator] or nil
    if existing_channel_media ~= nil and replace_channel ~= true then return nil end

    local exact_media = exact_outpoint(item, "media", state.verified)
    if exact_media == nil then return nil end
    if exact_homepage_id(exact_media, state.now) == nil then return nil end
    if signing ~= nil then
        signing_id = exact_outpoint(signing, "channel", state.verified)
        if signing_id == nil then return nil end
        if exact_id(signing_id) == nil then return nil end
    end

    if existing_channel_media ~= nil and existing_channel_media ~= exact_media then
        remove_id(state.ids, existing_channel_media)
        local previous_source = state.source_by_media[existing_channel_media]
        if previous_source ~= nil then state.seen[previous_source] = nil end
        state.source_by_media[existing_channel_media] = nil
        state.channels[existing_channel_media] = nil
        state.media_metadata[existing_channel_media] = nil
    end
    state.seen[source_locator] = exact_media
    state.source_by_media[exact_media] = source_locator
    table.insert(state.ids, exact_media)
    if signing_id ~= nil then
        state.channels[exact_media] = signing_id
        state.seen_channels[signing_source_locator] = exact_media
    end
    local metadata = media_metadata(item)
    if metadata ~= nil then state.media_metadata[exact_media] = metadata end
    return exact_media
end

local function insert_pinned(state, pinned_claim_ids, pinned_items)
    if #pinned_claim_ids == 0 then return end
    local by_claim_id = {}
    for _, item in ipairs(pinned_items) do
        local id = source_claim_id(item)
        if type(id) == "string" then by_claim_id[id] = item end
    end

    local pinned_locators = {}
    local pinned_channels = {}
    for _, id in ipairs(pinned_claim_ids) do
        local item = by_claim_id[string.lower(tostring(id))]
        if item ~= nil then
            local signing_source_locator = outpoint(channel(item))
            if signing_source_locator == nil or not pinned_channels[signing_source_locator] then
                local immutable_id = append_candidate(state, item, true, true)
                if immutable_id ~= nil then
                    table.insert(pinned_locators, immutable_id)
                    if signing_source_locator ~= nil then
                        pinned_channels[signing_source_locator] = true
                    end
                end
            end
        end
    end

    for _, locator in ipairs(pinned_locators) do
        remove_id(state.ids, locator)
    end
    local position = math.min(3, #state.ids + 1)
    for index = #pinned_locators, 1, -1 do
        table.insert(state.ids, position, pinned_locators[index])
    end
end

local function collect_category(category, now, pool_size, verified)
    if category.source == "search" then return local_search(category, pool_size, now) end
    local page_size = positive(category.pageSize, DEFAULT_PAGE_SIZE)
    local target = math.max(page_size, pool_size)
    local allowed_channels = nil
    if type(category.channelIds) == "table" and #category.channelIds > 0 then
        allowed_channels = {}
        for _, id in ipairs(category.channelIds) do
            allowed_channels[string.lower(tostring(id))] = true
        end
    end
    local state = {
        now = now,
        allowed_channels = allowed_channels,
        ids = {},
        channels = {},
        seen = {},
        seen_channels = {},
        source_by_media = {},
        media_metadata = {},
        verified = verified
    }
    local pages = math.min(MAX_SEARCH_PAGES, math.max(1, math.ceil((target * 3) / SEARCH_PAGE_SIZE)))

    for page = 1, pages do
        local items = source_search(category_query(category, now, page, SEARCH_PAGE_SIZE, false))
        for _, item in ipairs(items) do
            append_candidate(state, item)
            if #state.ids >= target then break end
        end
        if #state.ids >= target then break end
    end

    if #state.ids < page_size then
        for page = 1, pages do
            local items = source_search(category_query(category, now, page, SEARCH_PAGE_SIZE, true))
            for _, item in ipairs(items) do
                append_candidate(state, item)
                if #state.ids >= target then break end
            end
            if #state.ids >= target then break end
        end
    end

    local pinned_claim_ids = array(category.pinnedClaimIds)
    if #pinned_claim_ids > 0 then
        local pinned_items = source_search({
            claim_ids = pinned_claim_ids,
            not_tags = EXCLUDED_TAG_LIST,
            page = 1,
            page_size = #pinned_claim_ids,
            no_totals = true
        })
        insert_pinned(state, pinned_claim_ids, pinned_items)
    end

    if #state.ids < page_size then return nil end
    local visible = {}
    for index = 1, math.min(page_size, #state.ids) do visible[index] = state.ids[index] end
    return {
        immutableIds = visible,
        immutablePoolIds = state.ids,
        immutableSigningChannelIds = state.channels,
        immutableMediaMetadata = state.media_metadata
    }
end

local function category_delta(category, selection)
    local result = {}
    local keys = {
        "name", "sortOrder", "icon", "label", "description", "image", "pageSize",
        "order", "claimType", "tags", "searchLanguages", "duration", "exclude_shorts", "source",
        "channelIds", "excludedChannelIds", "daysOfContent", "pinnedClaimIds", "pinnedUrls",
        "excludeFuture", "includeFuture", "optional", "hideByDefault", "hideSort"
    }
    for _, key in ipairs(keys) do
        if category[key] ~= nil then result[key] = copy(category[key]) end
    end
    result.pageSize = positive(category.pageSize, DEFAULT_PAGE_SIZE)
    result.claimType = { "stream" }
    result.immutableIds = selection.immutableIds
    result.immutablePoolIds = selection.immutablePoolIds
    result.immutableSigningChannelIds = selection.immutableSigningChannelIds
    result.immutableMediaMetadata = selection.immutableMediaMetadata
    return result
end

local function ordered_categories(categories)
    local result = {}
    for id, category in pairs(categories or {}) do
        table.insert(result, { id = id, category = category })
    end
    table.sort(result, function(left, right)
        local left_order = tonumber(left.category.sortOrder) or 1000
        local right_order = tonumber(right.category.sortOrder) or 1000
        if left_order ~= right_order then return left_order < right_order end
        return tostring(left.id) < tostring(right.id)
    end)
    return result
end

local function claim_uri(url)
    if type(url) ~= "string" then return nil end
    local path = string.match(url, "^https?://[^/]+/(.+)$")
    if path == nil then return nil end
    path = string.gsub(path, "[?#].*$", "")
    path = string.gsub(path, ":", "#", 1)
    if path == "" then return nil end
    return "lbry://" .. path
end

local function source_resolve(uri)
    return store_read("odysee/claim/" .. percent_encode(uri))
end

local function materialize_featured(items, now, verified)
    local result = {}
    local failures = {}
    for _, featured in ipairs(array(items)) do
        local uri = claim_uri(featured.url)
        local banner = uri ~= nil and source_resolve(uri) or nil
        local banner_id = exact_outpoint(banner, "channel", verified)
        if banner_id ~= nil and exact_id(banner_id) == nil then banner_id = nil end
        local banner_locator = outpoint(banner)
        local channel_id = type(banner) == "table" and (banner["claim-id"] or banner.claim_id) or nil
        if banner_id ~= nil and channel_id ~= nil then
            local candidates = source_search({
                channel_ids = { tostring(channel_id) }, claim_type = { "stream" },
                not_tags = EXCLUDED_TAG_LIST,
                order_by = { "release_time" }, page = 1, page_size = 12,
                release_time = "<" .. tostring(now), exclude_shorts = true
            })
            local media = {}
            local channels = {}
            local candidate_failures = { media = 0, channel = 0, mismatch = 0, first = nil }
            for _, item in ipairs(candidates) do
                local signing = channel(item)
                local signing_id = signing and exact_outpoint(signing, "channel", verified) or nil
                if signing_id ~= nil and exact_id(signing_id) == nil then signing_id = nil end
                local signing_locator = outpoint(signing)
                local id = is_homepage_eligible(item, now) and exact_outpoint(item, "media", verified) or nil
                if id ~= nil and exact_homepage_id(id, now) == nil then id = nil end
                if id ~= nil and signing_id ~= nil and same_text(signing_locator, banner_locator) then
                    table.insert(media, id)
                    channels[id] = signing_id
                elseif id == nil then
                    candidate_failures.media = candidate_failures.media + 1
                elseif signing_id == nil then
                    candidate_failures.channel = candidate_failures.channel + 1
                else
                    candidate_failures.mismatch = candidate_failures.mismatch + 1
                    if candidate_failures.first == nil then
                        candidate_failures.first =
                            tostring(signing_locator) .. " != " .. tostring(banner_locator)
                    end
                end
                if #media >= 3 then break end
            end
            if #media > 0 then
                local entry = copy(featured)
                entry.immutableId = banner_id
                entry.immutableIds = media
                entry.immutableSigningChannelIds = channels
                table.insert(result, entry)
            else
                table.insert(
                    failures,
                    tostring(uri) .. ": no exact media (candidates=" .. tostring(#candidates) ..
                        ", media=" .. tostring(candidate_failures.media) ..
                        ", channel=" .. tostring(candidate_failures.channel) ..
                        ", mismatch=" .. tostring(candidate_failures.mismatch) ..
                        ", first=" .. tostring(candidate_failures.first) .. ")"
                )
            end
        elseif uri == nil then
            table.insert(failures, tostring(featured.url) .. ": invalid URI")
        elseif banner == nil then
            table.insert(failures, tostring(uri) .. ": resolve failed")
        elseif banner_id == nil then
            table.insert(failures, tostring(uri) .. ": exact channel failed")
        else
            table.insert(failures, tostring(uri) .. ": claim ID missing")
        end
    end
    return result, failures
end

local function as_message(message)
    return { "as", "message@1.0", message }
end

-- The keys of a `homepage' request. Any other key would give the same page
-- another request ID, and so a second execution and a second stored result.
-- The resolver adds `commitments': the request's ID, which no one signed.
local REQUEST_KEYS = { path = true, language = true, hour = true, commitments = true }

local function refuse(status, reason)
    return "error", { status = status, body = reason }
end

-- Read JSON with the case of its keys kept. `json@1.0' reads JSON as a
-- message, whose keys are lowercase; the plan's keys (`channelIds',
-- `PRIMARY_CONTENT') are not, and the selection reads them as written.
local function read_json(text)
    local pos = 1
    local read_value

    local function fail(what)
        error("plan JSON: " .. what .. " at byte " .. tostring(pos))
    end

    local function skip()
        pos = string.find(text, "[^ \t\r\n]", pos) or (#text + 1)
    end

    local ESCAPES = { ['"'] = '"', ["\\"] = "\\", ["/"] = "/", b = "\b", f = "\f", n = "\n", r = "\r", t = "\t" }

    local function codepoint(code)
        if code < 0x80 then return string.char(code) end
        if code < 0x800 then
            return string.char(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
        end
        if code < 0x10000 then
            return string.char(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
        end
        return string.char(
            0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f),
            0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f)
        )
    end

    local function read_string()
        local start = pos + 1
        local parts = nil
        while true do
            local stop = string.find(text, '["\\]', start)
            if stop == nil then fail("unterminated string") end
            if string.byte(text, stop) == 34 then
                pos = stop + 1
                if parts == nil then return string.sub(text, start, stop - 1) end
                table.insert(parts, string.sub(text, start, stop - 1))
                return table.concat(parts)
            end
            parts = parts or {}
            table.insert(parts, string.sub(text, start, stop - 1))
            local escape = string.sub(text, stop + 1, stop + 1)
            if escape == "u" then
                local code = tonumber(string.sub(text, stop + 2, stop + 5), 16)
                if code == nil then fail("bad \\u escape") end
                start = stop + 6
                if code >= 0xd800 and code < 0xdc00 and string.sub(text, start, start + 1) == "\\u" then
                    local low = tonumber(string.sub(text, start + 2, start + 5), 16)
                    if low ~= nil and low >= 0xdc00 and low < 0xe000 then
                        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00)
                        start = start + 6
                    end
                end
                table.insert(parts, codepoint(code))
            elseif ESCAPES[escape] ~= nil then
                table.insert(parts, ESCAPES[escape])
                start = stop + 2
            else
                fail("bad escape")
            end
        end
    end

    local function read_array()
        local result = {}
        pos = pos + 1
        skip()
        if string.byte(text, pos) == 93 then pos = pos + 1 return result end
        while true do
            result[#result + 1] = read_value()
            skip()
            local byte = string.byte(text, pos)
            pos = pos + 1
            if byte == 93 then return result end
            if byte ~= 44 then fail("expected , or ]") end
        end
    end

    local function read_object()
        local result = {}
        pos = pos + 1
        skip()
        if string.byte(text, pos) == 125 then pos = pos + 1 return result end
        while true do
            skip()
            if string.byte(text, pos) ~= 34 then fail("expected a key") end
            local key = read_string()
            skip()
            if string.byte(text, pos) ~= 58 then fail("expected :") end
            pos = pos + 1
            result[key] = read_value()
            skip()
            local byte = string.byte(text, pos)
            pos = pos + 1
            if byte == 125 then return result end
            if byte ~= 44 then fail("expected , or }") end
        end
    end

    read_value = function()
        skip()
        local byte = string.byte(text, pos)
        if byte == 123 then return read_object() end
        if byte == 91 then return read_array() end
        if byte == 34 then return read_string() end
        local literal = string.match(text, "^[%-%+%.%w]+", pos)
        if literal == nil then fail("unexpected character") end
        pos = pos + #literal
        if literal == "true" then return true end
        if literal == "false" then return false end
        if literal == "null" then return nil end
        local number = tonumber(literal)
        if number == nil then fail("bad literal") end
        if string.find(literal, "^%-?%d+$") then return math.floor(number) end
        return number
    end

    local value = read_value()
    skip()
    if pos <= #text then fail("trailing bytes") end
    return value
end

local function load_plan(plan_id)
    if type(plan_id) ~= "string" then return nil end
    local body = resolve_field(store_read(plan_id), "data")
    if type(body) ~= "string" then return nil end
    local read, plan = pcall(read_json, body)
    if not read or type(plan) ~= "table" then return nil end
    return plan
end

local function snapshot(plan, language, hour, now, homepage, complete)
    local homepage_json = encode_json(homepage)
    if type(homepage_json) ~= "string" then return nil, "homepage encoding failed" end
    local hash_status, content_hash = ao.resolve(
        as_message(copy(homepage)),
        { path = "id", committers = "none" }
    )
    if hash_status ~= "ok" then return nil, "content hash failed" end
    return {
        schema = SNAPSHOT_SCHEMA,
        type = SNAPSHOT_TYPE,
        language = language,
        ["epoch-hour"] = hour,
        ["created-at"] = now,
        ["content-hash"] = content_hash,
        ["category-count"] = #ordered_categories(homepage.categories),
        plan = plan,
        complete = complete,
        ["content-type"] = "application/json",
        body = homepage_json,
        -- The result grants its own storage: the node keeps it under the IDs
        -- of this script's message and the request, unless its options forbid.
        -- `max-age' is for the HTTP caches between the node and the page.
        ["cache-control"] = complete and "store, max-age=3600" or "no-store"
    }, nil
end

-- The homepage of `req.language' as of the start of the epoch hour `req.hour',
-- selected from the plan that this script's message names in `plan'. The
-- result is an ordinary computation result: its hashpath names this message
-- and the request, and nothing is signed or registered here.
--
-- The node's clock is read once, to refuse every hour but the current and the
-- previous one before any work is done. A call for another hour is an error,
-- which the node does not store, so the stored results are those of the hours
-- the node lived through. The selection itself reads no clock: `now' is the
-- start of the requested hour.
function homepage(base, req)
    for key, _ in pairs(req) do
        if not REQUEST_KEYS[key] then
            return refuse(400, "unexpected request key: " .. tostring(key))
        end
    end
    -- The node does not store the result of a signed request.
    if #ao.signers(req) > 0 then return refuse(400, "request must not be signed") end
    local hour = req.hour
    local language = req.language
    if type(hour) ~= "number" or hour ~= math.floor(hour) then
        return refuse(400, "hour must be an integer: hour+integer=<epoch hour>")
    end
    if type(language) ~= "string" then return refuse(400, "language is required") end
    hour = math.floor(hour)
    local node_hour = math.floor(os.time() / 3600)
    if hour ~= node_hour and hour ~= node_hour - 1 then
        return refuse(400, "hour is not the node's current or previous hour")
    end

    local plan = load_plan(base.plan)
    if plan == nil then return refuse(500, "homepage plan could not be loaded") end
    local source = plan[language]
    if type(source) ~= "table" then return refuse(404, "no homepage for this language") end

    ao.event({ "homepage", "compute", language, hour })
    local now = hour * 3600
    local pool_size = positive(base["category-pool-size"], DEFAULT_POOL_SIZE)
    local homepage = { categories = {} }
    local verified = { media = {}, channel = {} }
    local failures = {}
    for _, entry in ipairs(ordered_categories(source.categories)) do
        local category_id = entry.id
        local category = entry.category
        local selection = collect_category(category, now, pool_size, verified)
        if selection ~= nil then
            homepage.categories[category_id] = category_delta(category, selection)
        elseif category.optional ~= true then
            table.insert(failures, "category " .. tostring(category_id) .. " is incomplete")
        end
    end
    local featured_source = array(source.featured and source.featured.items)
    local featured, featured_failures = materialize_featured(featured_source, now, verified)
    if #featured_source > 0 and #featured ~= #featured_source then
        for _, failure in ipairs(featured_failures) do
            table.insert(failures, "featured " .. failure)
        end
    end
    if #featured > 0 then
        homepage.featured = copy(source.featured)
        homepage.featured.items = featured
    end
    if #failures > 0 then
        ao.event({ "homepage", "incomplete", language, hour, failures })
        if next(homepage.categories) == nil then return refuse(502, table.concat(failures, "; ")) end
    end

    local result, snapshot_error = snapshot(base.plan, language, hour, now, homepage, #failures == 0)
    if result == nil then return refuse(500, snapshot_error) end
    ao.event({ "homepage", "computed", language, hour })
    return "ok", result
end

_G["homepage"] = homepage
