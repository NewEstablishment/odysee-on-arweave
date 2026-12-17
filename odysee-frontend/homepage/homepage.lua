-- Select one language for one hour from the plan named by this message.
--
--     GET /(<ScriptID>~lua@5.3a/homepage&language=en&hour+integer=<epoch hour>)
--
-- The parentheses keep the request to the keys written inside them. Outside
-- them the node adds the HTTP headers to the request, and every browser's
-- headers would then be another request, executed and stored on its own.
--
-- The rows come from the node's generic API only: listings from the search
-- index (`~search-index@1.0/query') and units read by ID (`~cache@1.0/read').
-- A legacy claim's unit is its LBRY transaction, whose ID is its txid; a claim
-- ID is read through the claim table, a link to its current transaction. A
-- native upload is a `reference@1.0' whose value is an upload item; a row
-- names the reference.
--
local SNAPSHOT_SCHEMA = "odysee-homepage@1.0"
local SNAPSHOT_TYPE = "homepage-snapshot"
local DEFAULT_PAGE_SIZE = 12
local DEFAULT_POOL_SIZE = 36
local SEARCH_PAGE_SIZE = 36
local MAX_SEARCH_PAGES = 15
local CLAIM_TABLE = "~lbry@1.0/claims/"
-- The keys of a claim output that the listings filter on.
local CHANNEL_KEY = "signing-channel-id"
local NAME_KEY = "claim-name"
local TAG_KEY = "tags"
local LANGUAGE_KEY = "languages"
local STREAM_TYPE_KEY = "stream_type"
-- The kinds of stream a row can show; channels, reposts and collections have
-- no stream type.
local STREAM_TYPES = { "video", "audio", "image", "document" }
-- The keys of an upload item (`ui/util/nativeUploads.ts') that the listings
-- filter on: its kind, of those a row can show, and its channel. Each tag is a
-- `Topic:<tag>' key and each language a `Language:<code>' key, which the node
-- reads in lower case.
local UPLOAD_TYPE_KEY = "type"
local UPLOAD_TYPES = { "video", "music", "image", "blog-post" }
local UPLOAD_CHANNEL_KEY = "channel-id"
local REFERENCE_DEVICE = "reference@1.0"
-- Odysee's shorts: at most three minutes long, and at most 0.8 as wide as high.
local SHORTS_DURATION = 180
local SHORTS_ASPECT_RATIO = 0.8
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

-- The ID of an LBRY transaction: its txid in display order, base64url. The
-- txid is the double SHA-256 of the transaction's bytes, so the ID is derived
-- from the unit, as `lbry@1.0' derives it; Lua is not given that commitment.
local function transaction_id(transaction)
    local raw = type(transaction) == "table" and transaction.raw or nil
    if type(raw) ~= "string" or raw == "" then return nil end
    return base64url(string.reverse(sha256(sha256(raw))))
end

-- Read a unit by its ID, or by a path that the node's stores resolve to one.
local function read(id)
    local status, result = ao.resolve({
        path = "/~cache@1.0/read",
        read = id,
        ["cache-control"] = { "no-store", "no-cache" }
    })
    if status == "ok" and type(result) == "table" then return result end
    return nil
end

-- A unit read once per selection. A failed read is not tried again.
local function unit(units, id)
    if units[id] == nil then units[id] = read(id) or false end
    return units[id] or nil
end

-- One page of the search index's listing of the units that hold every value
-- in `where', one in each map in `any' and none in `exclude', each a map of
-- key to accepted values. A dated listing is newest first, of units released
-- before `before' and, when given, after `since'.
local function search(listing, cursor)
    local request = { path = "/~search-index@1.0/query", limit = SEARCH_PAGE_SIZE }
    if next(listing.where) ~= nil then request.where = encode_json(listing.where) end
    if listing.any ~= nil then request.any = encode_json(listing.any) end
    if next(listing.exclude) ~= nil then request["not"] = encode_json(listing.exclude) end
    if listing.before ~= nil then
        request.sort = "newest"
        request["until"] = listing.before
        request.since = listing.since
    end
    if cursor ~= nil then request.cursor = cursor end
    local status, result = ao.resolve(request)
    if status ~= "ok" or type(result) ~= "table" then return {}, nil end
    local next_cursor = result.cursor
    if type(next_cursor) ~= "string" or next_cursor == "" then next_cursor = nil end
    return array(result.ids), next_cursor
end

local function claim_outputs(transaction)
    local result = {}
    if type(transaction) ~= "table" then return result end
    for _, output in ipairs(array(transaction.outputs)) do
        if type(output) == "table" and type(output["claim-id"]) == "string" then
            table.insert(result, output)
        end
    end
    return result
end

local function claim_output(transaction, claim_id)
    for _, output in ipairs(claim_outputs(transaction)) do
        if output["claim-id"] == claim_id then return output end
    end
    return nil
end

-- Only a channel's claim carries a public key.
local function is_channel(output)
    return type(output) == "table" and type(output["public-key"]) == "string"
end

local function signing_channel_id(output)
    local id = type(output) == "table" and output[CHANNEL_KEY] or nil
    if type(id) ~= "string" or string.match(id, "^%x+$") == nil then return nil end
    return string.lower(id)
end

local function has_supported_media(value)
    local source = value.source
    if type(source) ~= "table" then return false end
    local sd_hash = source.sd_hash
    local media_type = source.media_type
    if type(sd_hash) ~= "string" or sd_hash == "" or type(media_type) ~= "string" then return false end
    media_type = string.lower(media_type)
    return string.match(media_type, "^video/") ~= nil or
        string.match(media_type, "^audio/") ~= nil or
        string.match(media_type, "^image/") ~= nil or
        (value.stream_type == "document" and string.match(media_type, "^text/markdown") ~= nil)
end

local function has_usable_thumbnail(value)
    local thumbnail = value.thumbnail
    local url = type(thumbnail) == "table" and thumbnail.url or thumbnail
    return type(url) == "string" and string.match(url, "%S") ~= nil
end

local function has_excluded_tag(value)
    for _, raw_tag in ipairs(array(value.tags)) do
        local tag = string.lower(tostring(raw_tag))
        tag = string.gsub(tag, "^%s+", "")
        tag = string.gsub(tag, "%s+$", "")
        if EXCLUDED_TAGS[tag] then return true end
    end
    return false
end

local function is_short(value)
    local video = value.video
    if type(video) ~= "table" then return false end
    local duration = tonumber(video.duration)
    local width = tonumber(video.width)
    local height = tonumber(video.height)
    if duration == nil or duration <= 0 or duration > SHORTS_DURATION then return false end
    return width ~= nil and height ~= nil and height > 0 and width / height <= SHORTS_ASPECT_RATIO
end

-- A stream released before `now' and, when `since' is given, after it. A
-- transaction carries no time of its own, so only the release time can date it.
local function is_homepage_eligible(output, now, since)
    local value = type(output) == "table" and output.value or nil
    if type(value) ~= "table" then return false end
    if has_excluded_tag(value) then return false end
    if not has_supported_media(value) then return false end
    if not has_usable_thumbnail(value) then return false end
    if is_short(value) then return false end
    local release_time = tonumber(value.release_time)
    if release_time == nil then return since == nil end
    return release_time <= now and (since == nil or release_time > since)
end

-- The one stream output of a transaction that the home page could show.
local function media_output(transaction)
    local found = nil
    for _, output in ipairs(claim_outputs(transaction)) do
        if type(output.value) == "table" and type(output.value.source) == "table" then
            if found ~= nil then return nil end
            found = output
        end
    end
    return found
end

local function media_metadata(output)
    local metadata = {}
    for _, kind in ipairs({ "audio", "video" }) do
        local media = output.value[kind]
        local duration = type(media) == "table" and tonumber(media.duration) or nil
        if duration ~= nil and duration > 0 then
            metadata[kind] = { duration = duration }
        end
    end
    if next(metadata) == nil then return nil end
    return metadata
end

-- The ID of a channel's current transaction, read through the claim table.
-- The transaction must carry the channel's claim.
local function channel_id(selection, claim_id)
    local known = selection.channels[claim_id]
    if known ~= nil then return known or nil end
    local transaction = unit(selection.units, CLAIM_TABLE .. claim_id)
    local id = nil
    if is_channel(claim_output(transaction, claim_id)) then id = transaction_id(transaction) end
    selection.channels[claim_id] = id or false
    return id
end

local function remove_id(ids, id)
    for index = #ids, 1, -1 do
        if ids[index] == id then table.remove(ids, index) end
    end
end

-- Add one transaction to a row, at most one per channel unless the row is
-- one channel's. A configured (pinned) stream replaces the channel's earlier
-- one and may come from a channel outside the row's list.
local function append_candidate(state, id, transaction, replace_channel, explicitly_configured)
    if state.seen[id] then return id end
    local output = media_output(transaction)
    if not is_homepage_eligible(output, state.now, explicitly_configured and nil or state.since) then
        return nil
    end
    local signing_claim_id = signing_channel_id(output)
    if signing_claim_id == nil then return nil end
    if state.allowed_channels ~= nil and explicitly_configured ~= true and
        state.allowed_channels[signing_claim_id] ~= true then
        return nil
    end
    local existing_channel_media = not state.one_channel and state.seen_channels[signing_claim_id] or nil
    if existing_channel_media ~= nil and replace_channel ~= true then return nil end
    local signing_id = channel_id(state.selection, signing_claim_id)
    if signing_id == nil then return nil end

    if existing_channel_media ~= nil and existing_channel_media ~= id then
        remove_id(state.ids, existing_channel_media)
        state.seen[existing_channel_media] = nil
        state.channels[existing_channel_media] = nil
        state.media_metadata[existing_channel_media] = nil
    end
    state.seen[id] = true
    table.insert(state.ids, id)
    state.channels[id] = signing_id
    state.seen_channels[signing_claim_id] = id
    state.media_metadata[id] = media_metadata(output)
    return id
end

local function insert_pinned(state, pinned_claim_ids)
    local pinned = {}
    local pinned_channels = {}
    for _, raw_id in ipairs(pinned_claim_ids) do
        local claim_id = string.lower(tostring(raw_id))
        local transaction = unit(state.selection.units, CLAIM_TABLE .. claim_id)
        local output = media_output(transaction)
        local id = transaction_id(transaction)
        local signing_claim_id = signing_channel_id(output)
        if id ~= nil and output ~= nil and output["claim-id"] == claim_id and
            (signing_claim_id == nil or not pinned_channels[signing_claim_id]) then
            if append_candidate(state, id, transaction, true, true) ~= nil then
                table.insert(pinned, id)
                pinned_channels[signing_claim_id] = true
            end
        end
    end

    for _, id in ipairs(pinned) do remove_id(state.ids, id) end
    local position = math.min(3, #state.ids + 1)
    for index = #pinned, 1, -1 do
        table.insert(state.ids, position, pinned[index])
    end
end

local function listed(value)
    return type(value) == "table" and #value > 0
end

-- The listing behind a category: streams, with the plan's channels, tags and
-- languages as exact values of the keys a claim output carries, never with an
-- excluded tag.
local function category_filters(category)
    local where = { [STREAM_TYPE_KEY] = STREAM_TYPES }
    local exclude = { [TAG_KEY] = EXCLUDED_TAG_LIST }
    if listed(category.channelIds) then where[CHANNEL_KEY] = category.channelIds end
    if listed(category.excludedChannelIds) then exclude[CHANNEL_KEY] = category.excludedChannelIds end
    if listed(category.tags) then where[TAG_KEY] = category.tags end
    if listed(category.searchLanguages) then where[LANGUAGE_KEY] = category.searchLanguages end
    return where, exclude
end

-- Walk the listing until the row is full or the pages run out.
local function fill(state, listing, target, pages)
    local cursor = nil
    for _ = 1, pages do
        local ids
        ids, cursor = search(listing, cursor)
        for _, id in ipairs(ids) do
            if not state.seen[id] then
                local transaction = unit(state.selection.units, id)
                if transaction ~= nil then append_candidate(state, id, transaction) end
            end
            if #state.ids >= target then return end
        end
        if cursor == nil then return end
    end
end

-- The keys and values an upload item holds for these values of a list: each
-- key is the prefix, `:' and the value as `encodeURIComponent' writes it, with
-- `.' as `%2E', in lower case.
local function list_filter(prefix, values)
    local filter = {}
    for _, value in ipairs(values) do
        local encoded = string.gsub(tostring(value), "[^%w%-_!~%*'%(%)]", function(character)
            return string.format("%%%02X", string.byte(character))
        end)
        filter[prefix .. ":" .. string.lower(encoded)] = tostring(value)
    end
    return filter
end

-- The IDs of a list that are not LBRY claim IDs: native channels.
local function native_ids(ids)
    local result = {}
    for _, id in ipairs(array(ids)) do
        if string.match(tostring(id), "^%x+$") == nil then table.insert(result, tostring(id)) end
    end
    return result
end

-- The values of an upload item's keys with this prefix.
local function upload_list(item, prefix)
    local values = {}
    for key, value in pairs(item) do
        if type(key) == "string" and string.match(string.lower(key), "^" .. prefix .. ":") then
            table.insert(values, value)
        end
    end
    return values
end

local function has_language(item, languages)
    local accepted = {}
    for _, language in ipairs(languages) do accepted[string.lower(tostring(language))] = true end
    for _, language in ipairs(upload_list(item, "language")) do
        if accepted[string.lower(tostring(language))] then return true end
    end
    return false
end

-- An upload item released after `since' and before `now', as for a stream.
local function is_upload_eligible(item, now, since, languages)
    if has_excluded_tag({ tags = upload_list(item, "topic") }) then return false end
    local video = { duration = item["video-duration"], width = item["video-width"], height = item["video-height"] }
    if is_short({ video = video }) then return false end
    if languages ~= nil and not has_language(item, languages) then return false end
    local release_time = tonumber(item["release-time"])
    return release_time ~= nil and release_time <= now and release_time > since
end

local function is_reference(message)
    return type(message) == "table" and message.device == REFERENCE_DEVICE
end

local function signer(message)
    local signers = array(ao.signers(message))
    if #signers ~= 1 then return nil end
    return signers[1]
end

-- The value a reference names as of `now', by the rules that the page follows
-- (`ui/util/nativeReferences.ts'): the newest set its signer wrote, else the
-- init's, with that signer.
local function reference_head(selection, reference_id, now)
    local init = unit(selection.units, reference_id)
    if not is_reference(init) or init["reference-id"] ~= nil then return nil end
    local authority = signer(init)
    if authority == nil then return nil end
    local value, newest = init["reference-value"], 0
    local ids = search({ where = { ["reference-id"] = { reference_id } }, exclude = {}, before = now })
    -- Oldest first, so that of equal timestamps the first wins.
    for index = #ids, 1, -1 do
        local set = unit(selection.units, ids[index])
        local timestamp = is_reference(set) and tonumber(set.timestamp) or nil
        if timestamp ~= nil and timestamp > newest and set["reference-id"] == reference_id and
            signer(set) == authority then
            value, newest = set["reference-value"], timestamp
        end
    end
    return value, authority
end

-- The reference whose head is this upload item, by the item's signer: the
-- init that names it, or the init of a set that names it.
local function upload_reference(selection, item_id, item, now)
    local known = selection.uploads[item_id]
    if known ~= nil then return known or nil end
    local owner = signer(item)
    local result = nil
    local ids = search({ where = { ["reference-value"] = { item_id } }, exclude = {}, before = now })
    for _, id in ipairs(ids) do
        local pointer = unit(selection.units, id)
        local reference_id = is_reference(pointer) and (pointer["reference-id"] or id) or nil
        local value, authority = nil, nil
        if reference_id ~= nil then value, authority = reference_head(selection, reference_id, now) end
        if value == item_id and authority ~= nil and authority == owner then
            result = reference_id
            break
        end
    end
    selection.uploads[item_id] = result or false
    return result
end

-- The newest native uploads that a category's row could show, at most one per
-- channel, newest first by release time. A row of LBRY channels has none.
local function collect_uploads(category, state, target, pages)
    local channels = native_ids(category.channelIds)
    if listed(category.channelIds) and #channels == 0 then return {} end
    local where = { [UPLOAD_TYPE_KEY] = UPLOAD_TYPES }
    local exclude = list_filter("topic", EXCLUDED_TAG_LIST)
    local excluded_channels = native_ids(category.excludedChannelIds)
    if #channels > 0 then where[UPLOAD_CHANNEL_KEY] = channels end
    if #excluded_channels > 0 then exclude[UPLOAD_CHANNEL_KEY] = excluded_channels end
    local listing = { where = where, exclude = exclude, since = state.since, before = state.now }
    local any = {}
    if listed(category.tags) then table.insert(any, list_filter("topic", category.tags)) end
    local languages = listed(category.searchLanguages) and category.searchLanguages or nil
    if languages ~= nil then table.insert(any, list_filter("language", languages)) end
    if #any > 0 then listing.any = any end
    local uploads = {}
    local seen_channels = {}
    local cursor = nil
    for _ = 1, pages do
        local ids
        ids, cursor = search(listing, cursor)
        for _, id in ipairs(ids) do
            local item = unit(state.selection.units, id)
            local channel = item and item[UPLOAD_CHANNEL_KEY]
            if type(channel) == "string" and not seen_channels[channel] and
                is_upload_eligible(item, state.now, state.since, languages) then
                local reference_id = upload_reference(state.selection, id, item, state.now)
                if reference_id ~= nil then
                    seen_channels[channel] = true
                    table.insert(uploads, {
                        id = reference_id, channel = channel, released = tonumber(item["release-time"])
                    })
                end
            end
            if #uploads >= target then break end
        end
        if #uploads >= target or cursor == nil then break end
    end
    table.sort(uploads, function(left, right)
        if left.released ~= right.released then return left.released > right.released end
        return left.id < right.id
    end)
    return uploads
end

-- The row's streams and the uploads in one list, newest first by release
-- time, each in its own order, up to the row's size. A stream that no longer
-- fits leaves the row.
local function merge_uploads(state, uploads, target)
    if #uploads == 0 then return end
    local ids = {}
    local next_upload = 1
    local function add_uploads(released_after)
        while uploads[next_upload] ~= nil and #ids < target and
            (released_after == nil or uploads[next_upload].released > released_after) do
            table.insert(ids, uploads[next_upload].id)
            state.channels[uploads[next_upload].id] = uploads[next_upload].channel
            next_upload = next_upload + 1
        end
    end
    for _, id in ipairs(state.ids) do
        add_uploads(tonumber(media_output(unit(state.selection.units, id)).value.release_time))
        if #ids < target then
            table.insert(ids, id)
        else
            state.seen[id] = nil
            state.channels[id] = nil
            state.media_metadata[id] = nil
        end
    end
    add_uploads(nil)
    state.ids = ids
end

local function collect_category(category, now, pool_size, selection)
    local page_size = positive(category.pageSize, DEFAULT_PAGE_SIZE)
    local target = math.max(page_size, pool_size)
    local allowed_channels = nil
    if listed(category.channelIds) then
        allowed_channels = {}
        for _, id in ipairs(category.channelIds) do
            allowed_channels[string.lower(tostring(id))] = true
        end
    end
    local days = positive(category.daysOfContent, 30)
    local state = {
        now = now,
        since = now - days * 86400,
        allowed_channels = allowed_channels,
        ids = {},
        channels = {},
        seen = {},
        seen_channels = {},
        media_metadata = {},
        selection = selection
    }
    local pages = math.min(MAX_SEARCH_PAGES, math.max(1, math.ceil((target * 3) / SEARCH_PAGE_SIZE)))
    local where, exclude = category_filters(category)
    local listing = { where = where, exclude = exclude, since = state.since, before = now }

    fill(state, listing, target, pages)
    if #state.ids < page_size then
        -- A short row goes further back, from where its days end.
        listing.before = state.since
        state.since = now - math.max(days * 4, 365) * 86400
        listing.since = state.since
        fill(state, listing, target, pages)
    end
    merge_uploads(state, collect_uploads(category, state, target, pages), target)

    local pinned_claim_ids = array(category.pinnedClaimIds)
    if #pinned_claim_ids > 0 then insert_pinned(state, pinned_claim_ids) end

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
        "order", "claimType", "tags", "searchLanguages", "duration", "exclude_shorts",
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

-- The channel name and claim ID prefix of an Odysee channel address, such as
-- `https://odysee.com/@TechHut:1'.
local function channel_address(url)
    if type(url) ~= "string" then return nil end
    local path = string.match(url, "^https?://[^/]+/(.+)$")
    if path == nil then return nil end
    path = string.gsub(path, "[?#].*$", "")
    local name, prefix = string.match(path, "^(@[^:#/]+)[:#]?(%x*)$")
    if name == nil then return nil end
    return name, string.lower(prefix)
end

-- The transaction of the channel that the name and claim ID prefix name,
-- found by the exact name in the search index.
local function find_channel(selection, name, prefix)
    local cursor = nil
    for _ = 1, MAX_SEARCH_PAGES do
        local ids
        ids, cursor = search({ where = { [NAME_KEY] = { name } }, exclude = {} }, cursor)
        for _, id in ipairs(ids) do
            for _, output in ipairs(claim_outputs(unit(selection.units, id))) do
                local claim_id = output["claim-id"]
                if output[NAME_KEY] == name and is_channel(output) and
                    string.sub(claim_id, 1, #prefix) == prefix then
                    return claim_id
                end
            end
        end
        if cursor == nil then return nil end
    end
    return nil
end

local function materialize_featured(items, now, selection)
    local result = {}
    local failures = {}
    for _, featured in ipairs(array(items)) do
        local name, prefix = channel_address(featured.url)
        local claim_id = name ~= nil and find_channel(selection, name, prefix) or nil
        local banner_id = claim_id ~= nil and channel_id(selection, claim_id) or nil
        if banner_id ~= nil then
            local state = {
                now = now,
                one_channel = true,
                allowed_channels = { [claim_id] = true },
                ids = {},
                channels = {},
                seen = {},
                seen_channels = {},
                media_metadata = {},
                selection = selection
            }
            local cursor = nil
            for _ = 1, MAX_SEARCH_PAGES do
                local ids
                ids, cursor = search({
                    where = { [CHANNEL_KEY] = { claim_id }, [STREAM_TYPE_KEY] = STREAM_TYPES },
                    exclude = { [TAG_KEY] = EXCLUDED_TAG_LIST },
                    before = now
                }, cursor)
                for _, id in ipairs(ids) do
                    local transaction = unit(selection.units, id)
                    if transaction ~= nil then append_candidate(state, id, transaction) end
                    if #state.ids >= 3 then break end
                end
                if #state.ids >= 3 or cursor == nil then break end
            end
            if #state.ids > 0 then
                local entry = copy(featured)
                entry.immutableId = banner_id
                entry.immutableIds = state.ids
                entry.immutableSigningChannelIds = state.channels
                table.insert(result, entry)
            else
                table.insert(failures, name .. ": no media")
            end
        elseif name == nil then
            table.insert(failures, tostring(featured.url) .. ": invalid channel address")
        elseif claim_id == nil then
            table.insert(failures, name .. ": channel not found")
        else
            table.insert(failures, name .. ": channel transaction not read")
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
    local message = read(plan_id)
    local body = type(message) == "table" and message.data or nil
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
    -- Units and channels read once for every row of this hour.
    local selection = { units = {}, channels = {}, uploads = {} }
    local failures = {}
    for _, entry in ipairs(ordered_categories(source.categories)) do
        local category_id = entry.id
        local category = entry.category
        local selected = collect_category(category, now, pool_size, selection)
        if selected ~= nil then
            homepage.categories[category_id] = category_delta(category, selected)
        elseif category.optional ~= true then
            table.insert(failures, "category " .. tostring(category_id) .. " is incomplete")
        end
    end
    local featured_source = array(source.featured and source.featured.items)
    local featured, featured_failures = materialize_featured(featured_source, now, selection)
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
