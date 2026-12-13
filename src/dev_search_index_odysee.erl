%%% @doc Translate the two candidate admission rules into ordinary
%%% searchable fields. No product-specific names enter the query reader.
-module(dev_search_index_odysee).
-export([project/6]).

project(<<"odysee-upload">>, Store, ID, Owner, Msg, Opts) when is_binary(Owner) ->
    Fields = [<<"name">>, <<"title">>, <<"description">>, <<"tags">>, <<"languages">>,
        <<"channel-id">>, <<"channel-name">>, <<"data-id">>, <<"timestamp">>, <<"type">>,
        <<"release-time">>, <<"content-type">>, <<"video-duration">>, <<"audio-duration">>,
        <<"revision-of">>, <<"previous-version">>, <<"revision">>, <<"version-ref">>,
        <<"operation">>, <<"state">>, <<"revision-timestamp">>, <<"thumbnail-url">>,
        <<"license">>, <<"license-url">>],
    Upload = maps:map(fun(K, V) -> value(K, load(V, Opts)) end, maps:with(Fields, Msg)),
    case root(Upload) of
        true -> publish(Store, ID, ID, Owner, 0, Upload, Upload, Opts);
        false -> revise(Store, ID, Owner, Upload, Opts)
    end;
project(<<"lbry-claim">>, Store, _, _, Msg, Opts) ->
    claim(Store, Msg, Opts);
project(_, _, _, _, _, _) -> ok.

%% @doc Only follow local immutable values of selected fields. In
%% particular never follow the upload's media, URL or arbitrary path.
load({link, <<"ao:", ID:43/binary>>, _}, Opts) -> local(ID, Opts);
load({link, <<"ni:///sha-256;", _:43/binary>> = ID, _}, Opts) -> local(ID, Opts);
load({link, _, _}, _) -> undefined;
load(V, _) -> V.

local(ID, Opts) ->
    case hb_cache:read(ID, Opts) of
        {ok, V} -> V;
        _ -> undefined
    end.

value(K, V) when K =:= <<"tags">>; K =:= <<"languages">> -> strings(V);
value(K, V) when K =:= <<"timestamp">>; K =:= <<"release-time">>;
        K =:= <<"revision-timestamp">>; K =:= <<"video-duration">>;
        K =:= <<"audio-duration">> -> dev_search_index_text:time(V);
value(_, V) when is_binary(V), byte_size(V) =< 65536 -> V;
value(_, V) when is_integer(V) -> V;
value(_, _) -> undefined.

strings(<<"[", _/binary>> = B) when byte_size(B) =< 65536 ->
    try json:decode(B) of
        L when is_list(L) -> strings(L);
        _ -> [B]
    catch error:_ -> [B] end;
strings(B) when is_binary(B), B =/= <<>>, byte_size(B) =< 65536 -> [B];
strings(M) when is_map(M), map_size(M) =< 1024 ->
    strings([maps:get(integer_to_binary(I), M, undefined) || I <- lists:seq(1, map_size(M))]);
strings(L) when is_list(L) ->
    [B || B <- lists:sublist(L, 1024), is_binary(B), byte_size(B) =< 65536];
strings(_) -> [].

root(#{<<"type">> := Type, <<"data-id">> := Data} = Msg) ->
    is_binary(Data) andalso Data =/= <<>> andalso not maps:is_key(<<"revision-of">>, Msg)
        andalso lists:member(Type, [<<"upload">>, <<"video">>, <<"music">>,
            <<"image">>, <<"blog-post">>, <<"social-post">>]);
root(_) -> false.

%% @doc Only edits and withdrawals bound to a published version under
%% the same owner and original media identity can advance an upload.
revise(Store, ID, Owner, #{<<"type">> := <<"upload">>, <<"revision-of">> := Root,
        <<"previous-version">> := Prev, <<"revision">> := Number,
        <<"operation">> := Op} = Msg, Opts) ->
    Rev = revision(Number),
    State = maps:get(<<"state">>, Msg, <<"active">>),
    maybe
        true ?= (Op =:= <<"edit">> andalso State =:= <<"active">>) orelse
            (Op =:= <<"delete">> andalso State =:= <<"deleted">>),
        {upload, Owner, Parent} ?= dev_search_index_versions:parent(Store, Root, Rev, Prev, Opts),
        Bound = [<<"name">>, <<"channel-id">>, <<"data-id">>, <<"timestamp">>],
        true ?= maps:with(Bound, Msg) =:= maps:with(Bound, Parent),
        Metadata = [<<"title">>, <<"description">>, <<"thumbnail-url">>, <<"tags">>,
            <<"languages">>, <<"license">>, <<"license-url">>, <<"release-time">>],
        Effective = maps:merge(Parent, maps:with(Metadata, Msg)),
        Change = maps:without([<<"video-duration">>, <<"audio-duration">>, <<"content-type">>],
            Msg#{<<"revision">> := Rev, <<"state">> => State}),
        publish(Store, Root, ID, Owner, Rev, Effective, Change, Opts)
    end;
revise(_, _, _, _, _) -> ok.

revision(N) when is_integer(N) -> N;
revision(B) when is_binary(B), byte_size(B) =< 3 ->
    try binary_to_integer(B) catch error:_ -> 0 end;
revision(_) -> 0.

publish(Store, Root, ID, Owner, Rev, Effective, Change, Opts) ->
    case maps:get(<<"state">>, Change, <<"active">>) of
        <<"deleted">> -> ok;
        _ ->
            Doc = native(Root, Owner, Effective, Opts),
            {Terms, {D, A, Text}} = dev_search_index_text:project(Doc, Opts),
            T = dev_search_index_text:time(maps:get(<<"timestamp">>, Doc)),
            Vector = dev_search_index_text:signer(Owner, Terms),
            ok = dev_search_index_live:publish(Store, T, ID, Vector, {D, A, Text, Root}, Opts)
    end,
    dev_search_index_versions:publish(Store, Root, ID, Rev, Owner, Effective, Change, Opts).

native(ID, Owner, Msg, Opts) ->
    Tags = maps:get(<<"tags">>, Msg, []),
    MIME = maps:get(<<"content-type">>, Msg, <<"application/octet-stream">>),
    Media = case is_binary(MIME) of
        true -> hd(binary:split(MIME, <<"/">>));
        false -> <<>>
    end,
    Doc = Msg#{
        <<"type">> => <<"stream">>, <<"claim-id">> => ID, <<"media">> => Media,
        <<"language">> => maps:get(<<"languages">>, Msg, []),
        <<"nsfw">> => mature(Tags), <<"fee">> => 0,
        <<"timestamp">> => maps:get(<<"release-time">>, Msg, maps:get(<<"timestamp">>, Msg, 0)),
        <<"duration">> => maps:get(<<"video-duration">>, Msg, maps:get(<<"audio-duration">>, Msg, 0))
    },
    Channel = maps:get(<<"channel-id">>, Msg, undefined),
    case owned(Channel, Owner, Opts) of
        true -> Doc#{<<"channel">> => Channel};
        false -> maps:remove(<<"channel-name">>, Doc)
    end.

owned(<<_:43/binary>> = ID, Owner, Opts) ->
    case local(ID, Opts) of
        #{<<"type">> := <<"channel">>} = Channel ->
            Spec = #{<<"ids">> => [ID]},
            Owner =:= hb_util:deep_get([<<"commitments">>, ID, <<"committer">>], Channel, Opts)
                andalso hb_message:verify(Channel, Spec, Opts) andalso
                lists:member(<<"type">>, hb_message:committed(Channel, Spec, Opts));
        _ -> false
    end;
owned(_, _, _) -> false.

mature(Tags) ->
    case lists:any(fun(Tag) ->
        unicode:characters_to_binary(Tag) =:= Tag andalso
            lists:member(string:trim(string:casefold(Tag)), [<<"mature">>, <<"nsfw">>])
    end, Tags) of
        true -> 1;
        false -> 0
    end.

%% @doc The immutable locator is the same txid:nout as in the bulk
%% export. Warming a frozen outpoint must not publish a second copy.
claim(Store, #{<<"txid">> := Tx, <<"nout">> := N, <<"claim-name">> := Name} = Msg, Opts) ->
    ID = <<Tx/binary, ":", (hb_util:bin(N))/binary>>,
    Frozen = maps:get(<<"search-index-segments">>, Opts, []),
    Key = dev_search_index_build:sequence(ID),
    case lists:all(fun(S) -> hb_store:read(S, Key, Opts) =:= {error, not_found} end, Frozen) of
        false -> ok;
        true ->
            Value = load(maps:get(<<"value">>, Msg, #{}), Opts),
            Type = case Name of <<"@", _/binary>> -> <<"channel">>; _ -> <<"stream">> end,
            Media = maps:get(<<"stream_type">>, Value, <<>>),
            Tags = strings(load(maps:get(<<"tags">>, Value, []), Opts)),
            Attributes = load(maps:get(Media, Value, #{}), Opts),
            Doc = #{
                <<"name">> => Name, <<"type">> => Type, <<"tags">> => Tags,
                <<"title">> => load(maps:get(<<"title">>, Value, <<>>), Opts),
                <<"description">> => load(maps:get(<<"description">>, Value, <<>>), Opts),
                <<"channel">> => maps:get(<<"signing-channel-id">>, Msg, <<>>),
                <<"claim-id">> => maps:get(<<"claim-id">>, Msg), <<"media">> => Media,
                <<"timestamp">> => maps:get(<<"release_time">>, Value, 0),
                <<"nsfw">> => mature(Tags),
                <<"duration">> => maps:get(<<"duration">>, Attributes, undefined)
            },
            dev_search_index_live:index(Store, ID, undefined, Doc, Opts)
    end;
claim(_, _, _) -> ok.
