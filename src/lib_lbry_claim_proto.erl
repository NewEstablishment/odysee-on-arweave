-module(lib_lbry_claim_proto).
-export([stream_sd_hash/1, channel_public_key/1, claim_type/1, decode_metadata/1]).
-export([v1_signature/1]).

%% @doc The type of a claim, as its bytes say: `stream', `channel',
%% `collection' or `repost'. JSON claims are streams; version 1 claims are
%% streams or channels.
claim_type(#{ <<"encoding">> := <<"v0-json">> }) ->
    {ok, <<"stream">>};
claim_type(#{ <<"encoding">> := <<"v1-protobuf">>, <<"message">> := Claim }) ->
    case Claim of
        <<8, 1, 16, 1, _/binary>> -> {ok, <<"stream">>};
        <<8, 1, 16, 2, _/binary>> -> {ok, <<"channel">>};
        _ -> {error, unknown_claim_type}
    end;
claim_type(#{ <<"message">> := Message }) ->
    claim_type(Message);
claim_type(Message) when is_binary(Message) ->
    case read_field(Message) of
        {ok, Number, 2, _, _} when Number >= 1, Number =< 4 ->
            {ok, element(Number, {<<"stream">>, <<"channel">>, <<"collection">>, <<"repost">>})};
        _ -> {error, unknown_claim_type}
    end.

%% @doc Decode a claim into the `value' map the LBRY SDK's JSON gives it
%% (title/description/thumbnail/tags/languages/source/video/...), matching the
%% shape produced for HyperBEAM-native uploads. Every version 2 claim type has
%% a value; version 1 only streams. Returns `{ok, Value}'. V1 decoding errors
%% pass through to the caller. Other claims return `not_found'.
decode_metadata(#{ <<"encoding">> := <<"v1-protobuf">>, <<"message">> := Claim }) ->
    maybe
        {ok, {Metadata, Source, Hash}} ?= v1_stream(Claim),
        {ok, v1_value(Metadata, Source, Hash)}
    end;
decode_metadata(#{ <<"encoding">> := <<"v0-json">>, <<"message">> := JSON }) ->
    maybe
        {ok, Metadata} ?= v0_metadata(JSON),
        {ok, v0_value(Metadata)}
    end;
decode_metadata(#{ <<"message">> := Message }) ->
    decode_metadata(Message);
decode_metadata(Message) when is_binary(Message) ->
    case claim_type(Message) of
        {ok, Type} ->
            {ok, claim_value(Type, Message)};
        _ ->
            not_found
    end;
decode_metadata(_) ->
    not_found.

%% V1 starts with version and claim type. The source type must be LBRY.
v1_stream(<<8, 1, 16, 1, Rest/binary>>) ->
    maybe
        {ok, Stream} ?= length_field(Rest, 3),
        ok ?= v1_field(Stream, 1),
        {ok, Metadata} ?= length_field(Stream, 2),
        {ok, Source} ?= length_field(Stream, 3),
        ok ?= v1_field(Source, 1),
        ok ?= v1_field(Source, 2),
        {ok, Hash} ?= length_field(Source, 3),
        ok ?= valid_hash(Hash),
        {ok, {Metadata, Source, hb_util:to_hex(Hash)}}
    end;
v1_stream(_) ->
    {error, not_a_stream_claim}.

%% The stream, source and certificate versions and the LBRY source type
%% are all encoded as the varint 1.
v1_field(Message, Number) ->
    case find_field(Message, Number) of
        {ok, 0, 1} -> ok;
        {ok, 0, _} -> {error, {invalid_v1_field, Number}};
        {ok, WireType, _} -> {error, {invalid_wire_type, Number, WireType}};
        Error -> Error
    end.

v1_value(Metadata, Source, Hash) ->
    MediaType = string_field(Source, 4),
    Thumbnail =
        case string_field(Metadata, 9) of
            <<_, _/binary>> = Url -> #{ <<"url">> => Url };
            _ -> not_found
        end,
    Tags =
        case varint_field(Metadata, 7) of
            1 -> [<<"mature">>];
            _ -> []
        end,
    put_if_present(#{
        <<"title">> => string_field(Metadata, 3),
        <<"description">> => string_field(Metadata, 4),
        <<"author">> => string_field(Metadata, 5),
        <<"license">> => string_field(Metadata, 6),
        <<"license_url">> => string_field(Metadata, 11),
        <<"thumbnail">> => Thumbnail,
        <<"languages">> => v1_languages(varint_field(Metadata, 2)),
        <<"tags">> => Tags,
        <<"stream_type">> => stream_type(MediaType),
        <<"source">> => put_if_present(#{
            <<"sd_hash">> => Hash,
            <<"media_type">> => MediaType
        })
    }).

%% A JSON claim is an object of stream metadata.
v0_metadata(JSON) ->
    try json:decode(JSON) of
        Metadata when is_map(Metadata) -> {ok, Metadata};
        _ -> {error, invalid_json_claim}
    catch
        error:_ -> {error, invalid_json_claim}
    end.

%% The SDK reads a JSON claim as a stream: its title, description, author,
%% license, license URL and thumbnail, its language (`English' is `en'),
%% `mature' when `nsfw', and its content type and `sd_hash' as the source.
v0_value(Metadata) ->
    MediaType =
        value_or(
            v0_string(Metadata, <<"content_type">>),
            v0_string(Metadata, <<"content-type">>)
        ),
    put_if_present(#{
        <<"title">> => v0_string(Metadata, <<"title">>),
        <<"description">> => v0_string(Metadata, <<"description">>),
        <<"author">> => v0_string(Metadata, <<"author">>),
        <<"license">> => v0_string(Metadata, <<"license">>),
        <<"license_url">> => v0_string(Metadata, <<"license_url">>),
        <<"thumbnail">> =>
            case v0_string(Metadata, <<"thumbnail">>) of
                not_found -> not_found;
                Url -> #{ <<"url">> => Url }
            end,
        <<"languages">> => v0_languages(v0_string(Metadata, <<"language">>)),
        <<"tags">> =>
            case maps:get(<<"nsfw">>, Metadata, false) of
                true -> [<<"mature">>];
                _ -> []
            end,
        <<"stream_type">> => stream_type(MediaType),
        <<"source">> => put_if_present(#{
            <<"sd_hash">> => v0_sd_hash(Metadata),
            <<"media_type">> => MediaType
        })
    }).

v0_string(Metadata, Key) ->
    case maps:get(Key, Metadata, not_found) of
        <<_, _/binary>> = Value -> Value;
        _ -> not_found
    end.

v0_languages(not_found) ->
    [];
v0_languages(Language) ->
    case string:lowercase(Language) of
        <<"english">> -> [<<"en">>];
        _ ->
            case lists:member(Language, binary:split(language_codes(), <<" ">>, [global])) of
                true -> [Language];
                false -> []
            end
    end.

v0_sd_hash(#{ <<"sources">> := #{ <<"lbry_sd_hash">> := <<_:96/binary>> = Hex } }) ->
    case re:run(Hex, <<"^[0-9a-fA-F]+$">>, [{capture, none}]) of
        match -> string:lowercase(Hex);
        nomatch -> not_found
    end;
v0_sd_hash(_) ->
    not_found.

%% V1 metadata field 2 numbers languages as version 2 does.
v1_languages(N) ->
    case enum_name(language_codes(), N) of
        not_found -> [];
        Code -> [Code]
    end.

%% The SDK's tag of a `Language': its language, script and region names
%% joined by `-'. A numbered region is written without its `R'.
language(Language) ->
    Parts = [
        enum_name(language_codes(), varint_field(Language, 1)),
        enum_name(script_codes(), varint_field(Language, 2)),
        region(enum_name(region_codes(), varint_field(Language, 3)))
    ],
    case [Part || Part <- Parts, Part =/= not_found] of
        [] -> not_found;
        Present -> iolist_to_binary(lists:join(<<"-">>, Present))
    end.

region(<<"R", Number/binary>>) -> Number;
region(Region) -> Region.

%% A `Location' as the SDK gives it, without its coordinates.
location(Location) ->
    put_if_present(#{
        <<"country">> => enum_name(region_codes(), varint_field(Location, 1)),
        <<"state">> => string_field(Location, 2),
        <<"city">> => string_field(Location, 3),
        <<"code">> => string_field(Location, 4)
    }).

%% The name of a value of an enum whose names are listed from 1, or
%% `not_found' for 0 and numbers the list does not have.
enum_name(Names, N) when is_integer(N), N >= 1 ->
    case binary:split(Names, <<" ">>, [global]) of
        List when N =< length(List) -> lists:nth(N, List);
        _ -> not_found
    end;
enum_name(_Names, _N) ->
    not_found.

%% `Language.Language': English first, then the other ISO 639-1 codes in
%% alphabetical order.
language_codes() ->
    <<
        "en aa ab ae af ak am an ar as av ay az ba be bg bh bi bm bn bo br "
        "bs ca ce ch co cr cs cu cv cy da de dv dz ee el eo es et eu fa ff "
        "fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu hy hz ia id "
        "ie ig ii ik io is it iu ja jv ka kg ki kj kk kl km kn ko kr ks ku "
        "kv kw ky la lb lg li ln lo lt lu lv mg mh mi mk ml mn mr ms mt my "
        "na nb nd ne ng nl nn no nr nv ny oc oj om or os pa pi pl ps pt qu "
        "rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st su sv "
        "sw ta te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo "
        "wa wo xh yi yo za zh zu"
    >>.

%% `Language.Script': ISO 15924 codes.
script_codes() ->
    <<
        "Adlm Afak Aghb Ahom Arab Aran Armi Armn Avst Bali Bamu Bass Batk "
        "Beng Bhks Blis Bopo Brah Brai Bugi Buhd Cakm Cans Cari Cham Cher "
        "Cirt Copt Cpmn Cprt Cyrl Cyrs Deva Dogr Dsrt Dupl Egyd Egyh Egyp "
        "Elba Elym Ethi Geok Geor Glag Gong Gonm Goth Gran Grek Gujr Guru "
        "Hanb Hang Hani Hano Hans Hant Hatr Hebr Hira Hluw Hmng Hmnp Hrkt "
        "Hung Inds Ital Jamo Java Jpan Jurc Kali Kana Khar Khmr Khoj Kitl "
        "Kits Knda Kore Kpel Kthi Lana Laoo Latf Latg Latn Leke Lepc Limb "
        "Lina Linb Lisu Loma Lyci Lydi Mahj Maka Mand Mani Marc Maya Medf "
        "Mend Merc Mero Mlym Modi Mong Moon Mroo Mtei Mult Mymr Nand Narb "
        "Nbat Newa Nkdb Nkgb Nkoo Nshu Ogam Olck Orkh Orya Osge Osma Palm "
        "Pauc Perm Phag Phli Phlp Phlv Phnx Plrd Piqd Prti Qaaa Qabx Rjng "
        "Rohg Roro Runr Samr Sara Sarb Saur Sgnw Shaw Shrd Shui Sidd Sind "
        "Sinh Sogd Sogo Sora Soyo Sund Sylo Syrc Syre Syrj Syrn Tagb Takr "
        "Tale Talu Taml Tang Tavt Telu Teng Tfng Tglg Thaa Thai Tibt Tirh "
        "Ugar Vaii Visp Wara Wcho Wole Xpeo Xsux Yiii Zanb Zinh Zmth Zsye "
        "Zsym Zxxx Zyyy Zzzz"
    >>.

%% `Location.Country': ISO 3166-1 codes, then UN M.49 regions as `R<number>'.
region_codes() ->
    <<
        "AF AX AL DZ AS AD AO AI AQ AG AR AM AW AU AT AZ BS BH BD BB BY BE BZ "
        "BJ BM BT BO BQ BA BW BV BR IO BN BG BF BI KH CM CA CV KY CF TD CL CN "
        "CX CC CO KM CG CD CK CR CI HR CU CW CY CZ DK DJ DM DO EC EG SV GQ ER "
        "EE ET FK FO FJ FI FR GF PF TF GA GM GE DE GH GI GR GL GD GP GU GT GG "
        "GN GW GY HT HM VA HN HK HU IS IN ID IR IQ IE IM IL IT JM JP JE JO KZ "
        "KE KI KP KR KW KG LA LV LB LS LR LY LI LT LU MO MK MG MW MY MV ML MT "
        "MH MQ MR MU YT MX FM MD MC MN ME MS MA MZ MM NA NR NP NL NC NZ NI NE "
        "NG NU NF MP NO OM PK PW PS PA PG PY PE PH PN PL PT PR QA RE RO RU RW "
        "BL SH KN LC MF PM VC WS SM ST SA SN RS SC SL SG SX SK SI SB SO ZA GS "
        "SS ES LK SD SR SJ SZ SE CH SY TW TJ TZ TH TL TG TK TO TT TN TR TM TC "
        "TV UG UA AE GB US UM UY UZ VU VE VN VG VI WF EH YE ZM ZW "
        "R001 R002 R015 R012 R818 R434 R504 R729 R788 R732 R202 R014 R086 "
        "R108 R174 R262 R232 R231 R260 R404 R450 R454 R480 R175 R508 R638 "
        "R646 R690 R706 R728 R800 R834 R894 R716 R017 R024 R120 R140 R148 "
        "R178 R180 R226 R266 R678 R018 R072 R748 R426 R516 R710 R011 R204 "
        "R854 R132 R384 R270 R288 R324 R624 R430 R466 R478 R562 R566 R654 "
        "R686 R694 R768 R019 R419 R029 R660 R028 R533 R044 R052 R535 R092 "
        "R136 R192 R531 R212 R214 R308 R312 R332 R388 R474 R500 R630 R652 "
        "R659 R662 R663 R670 R534 R780 R796 R850 R013 R084 R188 R222 R320 "
        "R340 R484 R558 R591 R005 R032 R068 R074 R076 R152 R170 R218 R238 "
        "R254 R328 R600 R604 R239 R740 R858 R862 R021 R060 R124 R304 R666 "
        "R840 R010 R142 R143 R398 R417 R762 R795 R860 R030 R156 R344 R446 "
        "R408 R392 R496 R410 R035 R096 R116 R360 R418 R458 R104 R608 R702 "
        "R764 R626 R704 R034 R004 R050 R064 R356 R364 R462 R524 R586 R144 "
        "R145 R051 R031 R048 R196 R268 R368 R376 R400 R414 R422 R512 R634 "
        "R682 R275 R760 R792 R784 R887 R150 R151 R112 R100 R203 R348 R616 "
        "R498 R642 R643 R703 R804 R154 R248 R830 R831 R832 R680 R208 R233 "
        "R234 R246 R352 R372 R833 R428 R440 R578 R744 R752 R826 R039 R008 "
        "R020 R070 R191 R292 R300 R336 R380 R470 R499 R807 R620 R674 R688 "
        "R705 R724 R155 R040 R056 R250 R276 R438 R442 R492 R528 R756 R009 "
        "R053 R036 R162 R166 R334 R554 R574 R054 R242 R540 R598 R090 R548 "
        "R057 R316 R296 R584 R583 R520 R580 R585 R581 R061 R016 R184 R258 "
        "R570 R612 R882 R772 R776 R798 R876"
    >>.

%% The keys every version 2 claim may have, and those of its type.
claim_value(Type, Claim) ->
    Body = optional_field(Claim, type_field(Type)),
    put_if_present(
        maps:merge(
            #{
                <<"title">> => string_field(Claim, 8),
                <<"description">> => string_field(Claim, 9),
                <<"thumbnail">> => thumbnail_value(optional_field(Claim, 10)),
                <<"tags">> => string_fields(Claim, 11),
                <<"languages">> =>
                    [L || L <- lists:map(fun language/1, string_fields(Claim, 12)), L =/= not_found],
                <<"locations">> =>
                    [L || L <- lists:map(fun location/1, string_fields(Claim, 13)), L =/= #{}]
            },
            type_value(Type, Body)
        )
    ).

type_field(<<"stream">>) -> 1;
type_field(<<"channel">>) -> 2;
type_field(<<"collection">>) -> 3;
type_field(<<"repost">>) -> 4.

type_value(<<"stream">>, Stream) ->
    Source = optional_field(Stream, 1),
    MediaType = string_field(Source, 4),
    maps:merge(
        #{
            <<"author">> => string_field(Stream, 2),
            <<"license">> => string_field(Stream, 3),
            <<"license_url">> => string_field(Stream, 4),
            <<"release_time">> => varint_field(Stream, 5),
            <<"stream_type">> => stream_type(MediaType),
            <<"source">> => source_value(Source, MediaType)
        },
        put_if_present(#{
            <<"image">> => image_value(optional_field(Stream, 10)),
            <<"video">> => video_value(optional_field(Stream, 11)),
            <<"audio">> => audio_value(optional_field(Stream, 12))
        })
    );
type_value(<<"channel">>, Channel) ->
    #{
        <<"email">> => string_field(Channel, 2),
        <<"website_url">> => string_field(Channel, 3),
        <<"cover">> => thumbnail_value(optional_field(Channel, 4))
    };
type_value(<<"collection">>, List) ->
    #{
        <<"claims">> =>
            [ID || ID <- lists:map(fun claim_reference/1, string_fields(List, 2)), ID =/= not_found]
    };
type_value(<<"repost">>, Reference) ->
    #{ <<"claim_id">> => claim_reference(Reference) }.

%% A `ClaimReference' names a claim by its hash; the SDK gives the claim ID,
%% the hash in display order.
claim_reference(not_found) ->
    not_found;
claim_reference(Reference) ->
    case optional_field(Reference, 1) of
        not_found -> not_found;
        Hash -> hb_util:to_hex(list_to_binary(lists:reverse(binary_to_list(Hash))))
    end.

source_value(not_found, _MediaType) ->
    not_found;
source_value(Source, MediaType) ->
    put_if_present(#{
        <<"hash">> => hex_field(Source, 1),
        <<"name">> => string_field(Source, 2),
        <<"size">> => varint_field(Source, 3),
        <<"media_type">> => MediaType,
        <<"url">> => string_field(Source, 5),
        <<"sd_hash">> => hex_field(Source, 6)
    }).

image_value(not_found) ->
    not_found;
image_value(Image) ->
    put_if_present(#{
        <<"width">> => varint_field(Image, 1),
        <<"height">> => varint_field(Image, 2)
    }).

video_value(not_found) ->
    not_found;
video_value(Video) ->
    put_if_present(#{
        <<"width">> => varint_field(Video, 1),
        <<"height">> => varint_field(Video, 2),
        <<"duration">> => varint_field(Video, 3)
    }).

audio_value(not_found) ->
    not_found;
audio_value(Audio) ->
    put_if_present(#{ <<"duration">> => varint_field(Audio, 1) }).

thumbnail_value(not_found) ->
    not_found;
thumbnail_value(Thumbnail) ->
    case value_or(string_field(Thumbnail, 5), string_field(Thumbnail, 1)) of
        not_found -> not_found;
        Url -> #{ <<"url">> => Url }
    end.

stream_type(not_found) -> not_found;
stream_type(MediaType) when is_binary(MediaType) ->
    case binary:split(MediaType, <<"/">>) of
        [<<"video">> | _] -> <<"video">>;
        [<<"audio">> | _] -> <<"audio">>;
        [<<"image">> | _] -> <<"image">>;
        [<<"text">> | _] -> <<"document">>;
        _ -> <<"document">>
    end.

%% Drop keys whose values are absent, so the emitted map only carries fields
%% that were actually present in the protobuf (mirroring the client decoder).
put_if_present(Map) ->
    maps:filter(
        fun(_Key, Value) -> Value =/= not_found andalso Value =/= [] end,
        Map
    ).

value_or(not_found, Default) -> Default;
value_or(Value, _Default) -> Value.

optional_field(not_found, _FieldNum) ->
    not_found;
optional_field(Message, FieldNum) ->
    case length_field(Message, FieldNum) of
        {ok, Value} -> Value;
        _ -> not_found
    end.

string_field(not_found, _FieldNum) ->
    not_found;
string_field(Message, FieldNum) ->
    optional_field(Message, FieldNum).

string_fields(not_found, _FieldNum) ->
    [];
string_fields(Message, FieldNum) ->
    all_length_fields(Message, FieldNum, []).

hex_field(Message, FieldNum) ->
    case optional_field(Message, FieldNum) of
        not_found -> not_found;
        Bytes -> hb_util:to_hex(Bytes)
    end.

varint_field(not_found, _FieldNum) ->
    not_found;
varint_field(Message, FieldNum) ->
    case find_field(Message, FieldNum) of
        {ok, 0, Value} -> Value;
        _ -> not_found
    end.

all_length_fields(<<>>, _FieldNum, Acc) ->
    lists:reverse(Acc);
all_length_fields(Message, FieldNum, Acc) ->
    case read_field(Message) of
        {ok, Number, 2, Value, Tail} when Number =:= FieldNum ->
            all_length_fields(Tail, FieldNum, [Value | Acc]);
        {ok, _Number, _WireType, _Value, Tail} ->
            all_length_fields(Tail, FieldNum, Acc);
        _ ->
            lists:reverse(Acc)
    end.

read_field(Message) ->
    maybe
        {ok, Key, Rest} ?= read_varint(Message),
        Number = Key bsr 3,
        WireType = Key band 7,
        {ok, Value, Tail} ?= read_value(WireType, Rest),
        {ok, Number, WireType, Value, Tail}
    end.

stream_sd_hash(#{ <<"encoding">> := <<"v1-protobuf">>, <<"message">> := Claim }) ->
    maybe
        {ok, {_, _, Hash}} ?= v1_stream(Claim),
        {ok, Hash}
    end;
stream_sd_hash(#{ <<"encoding">> := <<"v0-json">>, <<"message">> := JSON }) ->
    maybe
        {ok, Metadata} ?= v0_metadata(JSON),
        case v0_sd_hash(Metadata) of
            not_found -> {error, {missing_field, <<"lbry_sd_hash">>}};
            Hash -> {ok, Hash}
        end
    end;
stream_sd_hash(#{ <<"message">> := Message }) ->
    stream_sd_hash(Message);
stream_sd_hash(Message) when is_binary(Message) ->
    maybe
        {ok, Stream} ?= length_field(Message, 1),
        {ok, Source} ?= length_field(Stream, 1),
        {ok, SDHash} ?= length_field(Source, 6),
        ok ?= valid_hash(SDHash),
        {ok, hb_util:to_hex(SDHash)}
    end.

%% @doc Extract the raw channel public key bytes from a channel claim
%% protobuf (`Claim.channel.public_key'). The bytes are returned untouched:
%% legacy channels store DER/SPKI-wrapped keys, which the caller must
%% normalize before use.
channel_public_key(#{
    <<"encoding">> := <<"v1-protobuf">>,
    <<"message">> := <<8, 1, 16, 2, Rest/binary>>
}) ->
    maybe
        {ok, Cert} ?= length_field(Rest, 4),
        ok ?= v1_field(Cert, 1),
        ok ?= v1_key_type(Cert),
        length_field(Cert, 4)
    end;
channel_public_key(#{ <<"encoding">> := <<"v1-protobuf">> }) ->
    {error, not_a_channel_claim};
channel_public_key(#{ <<"message">> := Message }) ->
    channel_public_key(Message);
channel_public_key(Message) when is_binary(Message) ->
    maybe
        {ok, Channel} ?= length_field(Message, 2),
        {ok, PublicKey} ?= length_field(Channel, 1),
        {ok, PublicKey}
    end.

%% Only an absent publisherSignature makes a v1 stream unsigned.
%% The signed bytes end immediately before the final field 5.
v1_signature(<<8, 1, 16, 1, Rest/binary>> = Claim) ->
    case length_field(Rest, 5) of
        {error, {missing_field, 5}} -> {ok, unsigned};
        {ok, _} -> v1_signed_stream(Claim, Rest);
        Error -> Error
    end;
v1_signature(_) ->
    {ok, unsigned}.

%% A single stream followed by a single publisherSignature. Preserve the
%% original length and field encoding of the stream in the signed bytes.
v1_signed_stream(Claim, Rest) ->
    maybe
        {ok, {_, Tail}} ?= next_field(Rest, 3, 2),
        {ok, {Publisher, End}} ?= next_field(Tail, 5, 2),
        true ?= End == <<>> orelse {error, invalid_claim_signature},
        {ok, {Version, P1}} ?= next_field(Publisher, 1, 0),
        true ?= Version == 1 orelse {error, invalid_claim_signature},
        {ok, {Type, P2}} ?= next_field(P1, 2, 0),
        ok ?= v1_signature_type(Type),
        {ok, {Sig, P3}} ?= next_field(P2, 3, 2),
        true ?= byte_size(Sig) == 64 orelse {error, invalid_claim_signature},
        {ok, {ID, P4}} ?= next_field(P3, 4, 2),
        true ?=
            byte_size(ID) == 20 andalso P4 == <<>>
                orelse {error, invalid_claim_signature},
        Message = binary:part(Claim, 0, byte_size(Claim) - byte_size(Tail)),
        {ok, {Message, Sig, ID}}
    end.

next_field(Message, Number, WireType) ->
    case read_field(Message) of
        {ok, Number, WireType, Value, Tail} -> {ok, {Value, Tail}};
        {ok, _, _, _, _} -> {error, invalid_claim_signature};
        Error -> Error
    end.

%% Publishers with either value sign with SHA-256 and secp256k1. The
%% certificate declares the curve independently.
v1_signature_type(1) -> ok;
v1_signature_type(3) -> ok;
v1_signature_type(2) -> {error, unsupported_signature_type_2};
v1_signature_type(_) -> {error, unsupported_signature_type}.

%% Only key type 3 is secp256k1. The key bytes still have to normalize.
v1_key_type(Message) ->
    case find_field(Message, 2) of
        {ok, 0, 3} -> ok;
        {ok, 0, Type} ->
            hb_event:record(<<"lbry">>, <<"unsupported-channel-curve">>, #{}),
            case Type of
                2 -> {error, unsupported_channel_key_type_2};
                _ -> {error, unsupported_channel_curve}
            end;
        {ok, WireType, _} -> {error, {invalid_wire_type, 2, WireType}};
        Error -> Error
    end.

length_field(Message, FieldNum) ->
    case find_field(Message, FieldNum) of
        {ok, 2, Value} -> {ok, Value};
        {ok, WireType, _Value} -> {error, {invalid_wire_type, FieldNum, WireType}};
        Error -> Error
    end.

find_field(<<>>, FieldNum) ->
    {error, {missing_field, FieldNum}};
find_field(Message, FieldNum) ->
    maybe
        {ok, Key, Rest} ?= read_varint(Message),
        Number = Key bsr 3,
        WireType = Key band 7,
        {ok, Value, Tail} ?= read_value(WireType, Rest),
        case Number of
            FieldNum -> {ok, WireType, Value};
            _ -> find_field(Tail, FieldNum)
        end
    end.

read_value(0, Raw) ->
    read_varint(Raw);
read_value(1, <<Value:8/binary, Rest/binary>>) ->
    {ok, Value, Rest};
read_value(1, _) ->
    {error, truncated_fixed64};
read_value(2, Raw) ->
    maybe
        {ok, Size, Rest} ?= read_varint(Raw),
        take(Size, Rest)
    end;
read_value(5, <<Value:4/binary, Rest/binary>>) ->
    {ok, Value, Rest};
read_value(5, _) ->
    {error, truncated_fixed32};
read_value(WireType, _Raw) ->
    {error, {unsupported_wire_type, WireType}}.

read_varint(Raw) ->
    read_varint(Raw, 0, 0).

read_varint(<<Byte, Rest/binary>>, Shift, Acc) when Shift < 70 ->
    Value = Acc bor ((Byte band 16#7f) bsl Shift),
    case Byte band 16#80 of
        0 -> {ok, Value, Rest};
        _ -> read_varint(Rest, Shift + 7, Value)
    end;
read_varint(_, _Shift, _Acc) ->
    {error, invalid_varint}.

take(Size, Raw) when is_integer(Size), Size >= 0, byte_size(Raw) >= Size ->
    <<Value:Size/binary, Rest/binary>> = Raw,
    {ok, Value, Rest};
take(_, _) ->
    {error, truncated_binary}.

valid_hash(Hash) when byte_size(Hash) == 48 ->
    ok;
valid_hash(Hash) ->
    {error, {invalid_sd_hash_size, byte_size(Hash)}}.

-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

stream_sd_hash_from_task0_claim_test() ->
    {ok, Tx} = lib_lbry_tx:parse_hex(lib_lbry_tx:task0_tx_hex()),
    [ClaimOutput | _] = maps:get(<<"outputs">>, Tx),
    Envelope = maps:get(<<"claim-envelope">>, ClaimOutput),
    ?assertEqual(
        {ok, <<"3da16b833f169c21caeb62ca66111227413f30f63c9d2f52f2a787643e086c334ee6949e05875cfe94a816aba02e492e">>},
        stream_sd_hash(maps:get(<<"message">>, Envelope))
    ).

channel_public_key_from_channel_claim_test() ->
    PublicKey = <<2, 1:256>>,
    Channel = field(1, PublicKey),
    Claim = field(2, Channel),
    ?assertEqual({ok, PublicKey}, channel_public_key(Claim)).

channel_public_key_requires_channel_field_test() ->
    Claim = field(1, field(1, <<"stream">>)),
    ?assertEqual({error, {missing_field, 2}}, channel_public_key(Claim)).

stream_sd_hash_rejects_wrong_hash_size_test() ->
    BadHash = <<1, 2, 3>>,
    Source = field(6, BadHash),
    Stream = field(1, Source),
    Claim = field(1, Stream),
    ?assertEqual({error, {invalid_sd_hash_size, 3}}, stream_sd_hash(Claim)).

decode_metadata_extracts_native_value_shape_test() ->
    Source =
        <<
            (field(2, <<"video.mp4">>))/binary,
            (field(4, <<"video/mp4">>))/binary,
            (varint_field_bin(3, 12345))/binary,
            (field(6, <<1:384>>))/binary
        >>,
    Video = <<(varint_field_bin(1, 1920))/binary, (varint_field_bin(2, 1080))/binary, (varint_field_bin(3, 42))/binary>>,
    Stream =
        <<
            (field(1, Source))/binary,
            (field(3, <<"Public Domain">>))/binary,
            (varint_field_bin(5, 1700000000))/binary,
            (field(11, Video))/binary
        >>,
    Thumbnail = field(5, <<"https://example.com/t.png">>),
    Claim =
        <<
            (field(1, Stream))/binary,
            (field(8, <<"Intro to Bloomscroll">>))/binary,
            (field(9, <<"a description">>))/binary,
            (field(10, Thumbnail))/binary,
            (field(11, <<"tag-a">>))/binary,
            (field(11, <<"tag-b">>))/binary
        >>,
    {ok, Value} = decode_metadata(Claim),
    ?assertEqual(<<"Intro to Bloomscroll">>, maps:get(<<"title">>, Value)),
    ?assertEqual(<<"a description">>, maps:get(<<"description">>, Value)),
    ?assertEqual([<<"tag-a">>, <<"tag-b">>], maps:get(<<"tags">>, Value)),
    ?assertEqual(#{ <<"url">> => <<"https://example.com/t.png">> }, maps:get(<<"thumbnail">>, Value)),
    ?assertEqual(<<"Public Domain">>, maps:get(<<"license">>, Value)),
    ?assertEqual(1700000000, maps:get(<<"release_time">>, Value)),
    ?assertEqual(<<"video">>, maps:get(<<"stream_type">>, Value)),
    SourceValue = maps:get(<<"source">>, Value),
    ?assertEqual(<<"video/mp4">>, maps:get(<<"media_type">>, SourceValue)),
    ?assertEqual(<<"video.mp4">>, maps:get(<<"name">>, SourceValue)),
    ?assertEqual(12345, maps:get(<<"size">>, SourceValue)),
    VideoValue = maps:get(<<"video">>, Value),
    ?assertEqual(1920, maps:get(<<"width">>, VideoValue)),
    ?assertEqual(42, maps:get(<<"duration">>, VideoValue)).

%% The real stream of `lib_lbry_tx:task0_tx_hex/0' names its language.
decode_metadata_gives_real_claim_type_and_languages_test() ->
    {ok, Tx} = lib_lbry_tx:parse_hex(lib_lbry_tx:task0_tx_hex()),
    [#{ <<"claim-envelope">> := Envelope } | _] = maps:get(<<"outputs">>, Tx),
    ?assertEqual({ok, <<"stream">>}, claim_type(Envelope)),
    {ok, Value} = decode_metadata(Envelope),
    ?assertEqual([<<"en">>], maps:get(<<"languages">>, Value)),
    ?assertEqual(<<"None">>, maps:get(<<"license">>, Value)),
    ?assertEqual(
        #{ <<"width">> => 640, <<"height">> => 360, <<"duration">> => 1034 },
        maps:get(<<"video">>, Value)
    ).

%% A language tag joins the language, script and region the SDK names; a
%% numbered region drops its `R'.
decode_metadata_gives_language_tags_test() ->
    Language = fun(Fields) -> field(12, << <<(varint_field_bin(N, V))/binary>> || {N, V} <- Fields >>) end,
    Claim =
        <<
            (field(1, field(1, field(4, <<"audio/mpeg">>))))/binary,
            (Language([{1, 183}, {2, 57}, {3, 46}]))/binary,
            (Language([{1, 40}, {3, 319}]))/binary,
            (Language([{1, 131}, {3, 32}]))/binary,
            (Language([{1, 1}]))/binary,
            (Language([{1, 999}]))/binary,
            (field(13, <<(varint_field_bin(1, 83))/binary, (field(3, <<"Berlin">>))/binary>>))/binary
        >>,
    {ok, Value} = decode_metadata(Claim),
    ?assertEqual(
        [<<"zh-Hans-CN">>, <<"es-419">>, <<"pt-BR">>, <<"en">>],
        maps:get(<<"languages">>, Value)
    ),
    ?assertEqual(
        [#{ <<"country">> => <<"DE">>, <<"city">> => <<"Berlin">> }],
        maps:get(<<"locations">>, Value)
    ),
    ?assertEqual(<<"audio">>, maps:get(<<"stream_type">>, Value)).

%% Version 1 numbers languages as version 2 does.
v1_languages_test() ->
    ?assertEqual([<<"en">>], v1_languages(1)),
    ?assertEqual([<<"zh">>], v1_languages(183)),
    ?assertEqual([], v1_languages(0)),
    ?assertEqual([], v1_languages(185)).

claim_type_test() ->
    Hash = <<1:160>>,
    ID = hb_util:to_hex(<<1, 0:152>>),
    Reversed = hb_util:to_hex(list_to_binary(lists:reverse(binary_to_list(Hash)))),
    ?assertEqual({ok, <<"stream">>}, claim_type(field(1, <<>>))),
    ?assertEqual({ok, <<"channel">>}, claim_type(field(2, <<>>))),
    ?assertEqual({ok, <<"collection">>}, claim_type(field(3, <<>>))),
    ?assertEqual({ok, <<"repost">>}, claim_type(field(4, field(1, Hash)))),
    ?assertEqual({error, unknown_claim_type}, claim_type(field(8, <<"title">>))),
    ?assertEqual(
        {ok, <<"stream">>},
        claim_type(#{ <<"encoding">> => <<"v1-protobuf">>, <<"message">> => <<8, 1, 16, 1>> })
    ),
    ?assertEqual(
        {ok, <<"channel">>},
        claim_type(#{ <<"encoding">> => <<"v1-protobuf">>, <<"message">> => <<8, 1, 16, 2>> })
    ),
    ?assertEqual({ok, <<"stream">>}, claim_type(#{ <<"encoding">> => <<"v0-json">> })),
    ?assertEqual(Reversed, ID),
    ?assertEqual(
        {ok, #{ <<"claim_id">> => Reversed }},
        decode_metadata(field(4, field(1, Hash)))
    ).

%% Every claim type has the keys all claims share, and those of its type.
decode_metadata_gives_channel_and_collection_values_test() ->
    Cover = field(5, <<"https://example.com/cover.png">>),
    Channel =
        <<
            (field(2, <<(field(1, <<2, 1:256>>))/binary, (field(3, <<"https://example.com">>))/binary,
                (field(4, Cover))/binary>>))/binary,
            (field(8, <<"A channel">>))/binary,
            (field(11, <<"news">>))/binary
        >>,
    ?assertEqual(
        {ok, #{
            <<"title">> => <<"A channel">>,
            <<"tags">> => [<<"news">>],
            <<"website_url">> => <<"https://example.com">>,
            <<"cover">> => #{ <<"url">> => <<"https://example.com/cover.png">> }
        }},
        decode_metadata(Channel)
    ),
    Collection =
        <<
            (field(3, <<(field(2, field(1, <<1:160>>)))/binary, (field(2, field(1, <<2:160>>)))/binary>>))/binary,
            (field(8, <<"A list">>))/binary
        >>,
    {ok, Value} = decode_metadata(Collection),
    ?assertEqual(<<"A list">>, maps:get(<<"title">>, Value)),
    ?assertEqual(
        [hb_util:to_hex(<<1, 0:152>>), hb_util:to_hex(<<2, 0:152>>)],
        maps:get(<<"claims">>, Value)
    ).

decode_metadata_gives_audio_and_image_dimensions_test() ->
    Stream = fun(Number, Fields) ->
        field(1, field(Number, << <<(varint_field_bin(N, V))/binary>> || {N, V} <- Fields >>))
    end,
    {ok, Audio} = decode_metadata(Stream(12, [{1, 215}])),
    ?assertEqual(#{ <<"duration">> => 215 }, maps:get(<<"audio">>, Audio)),
    {ok, Image} = decode_metadata(Stream(10, [{1, 800}, {2, 600}])),
    ?assertEqual(#{ <<"width">> => 800, <<"height">> => 600 }, maps:get(<<"image">>, Image)).

decode_metadata_without_type_returns_not_found_test() ->
    ?assertEqual(not_found, decode_metadata(field(8, <<"title">>))).

%% A JSON claim's metadata is a stream's, as the SDK reads it.
decode_metadata_reads_json_claims_test() ->
    SDHash = binary:copy(<<"ab">>, 48),
    JSON =
        hb_json:encode(#{
            <<"title">> => <<"Fight of the Century">>,
            <<"author">> => <<"Emergent Order">>,
            <<"language">> => <<"English">>,
            <<"nsfw">> => true,
            <<"thumbnail">> => <<"https://example.com/t.jpg">>,
            <<"content-type">> => <<"video/mp4">>,
            <<"description">> => <<>>,
            <<"sources">> => #{ <<"lbry_sd_hash">> => SDHash },
            <<"fee">> => #{ <<"LBC">> => #{ <<"amount">> => 12.9 } }
        }),
    Envelope = #{ <<"encoding">> => <<"v0-json">>, <<"message">> => JSON },
    ?assertEqual(
        {ok, #{
            <<"title">> => <<"Fight of the Century">>,
            <<"author">> => <<"Emergent Order">>,
            <<"languages">> => [<<"en">>],
            <<"tags">> => [<<"mature">>],
            <<"thumbnail">> => #{ <<"url">> => <<"https://example.com/t.jpg">> },
            <<"stream_type">> => <<"video">>,
            <<"source">> => #{ <<"sd_hash">> => SDHash, <<"media_type">> => <<"video/mp4">> }
        }},
        decode_metadata(Envelope)
    ),
    ?assertEqual({ok, SDHash}, stream_sd_hash(Envelope)),
    ?assertEqual({ok, <<"stream">>}, claim_type(Envelope)),
    ?assertEqual(
        {error, invalid_json_claim},
        decode_metadata(#{ <<"encoding">> => <<"v0-json">>, <<"message">> => <<"{not json">> })
    ).

varint_field_bin(Number, Value) ->
    Key = Number bsl 3,
    <<(varint(Key))/binary, (varint(Value))/binary>>.

field(Number, Value) ->
    Key = (Number bsl 3) bor 2,
    <<(varint(Key))/binary, (varint(byte_size(Value)))/binary, Value/binary>>.

varint(Value) when Value < 16#80 ->
    <<Value>>;
varint(Value) ->
    <<((Value band 16#7f) bor 16#80), (varint(Value bsr 7))/binary>>.
-endif.
