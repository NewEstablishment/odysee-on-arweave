%%% @doc Select a flat document from one verified commitment. Only the
%%% operator specifies source keys, reference checks and revision bindings.
-module(dev_search_index_document).
-export([matches/2, write/6]).

%% @doc A list admits any one of its literal values. Missing fields fail.
matches(Expected, Msg) ->
    lists:all(
        fun({K, V}) ->
            case maps:find(K, Msg) of
                {ok, Actual} when is_list(V) -> lists:member(Actual, V);
                {ok, V} -> true;
                _ -> false
            end
        end,
        maps:to_list(Expected)
    ).

%% @doc Select before loading. An unlisted field cannot supply a missing
%% filter, override a constant or contribute to the revision fingerprint.
write(Rule = #{<<"map">> := Map}, Store, ID, Owner, Selected, Opts) ->
    Versions = maps:get(<<"versions">>, Rule, #{}),
    Required = maps:get(<<"required">>, Rule, []),
    Reference = maps:get(<<"reference">>, Rule, #{}),
    Keys = [maps:get(<<"field">>, Reference, undefined) | Required] ++
        lists:flatten(maps:values(Map)) ++ keys(Versions),
    Lists = maps:get(<<"lists">>, Rule, []),
    Date = maps:get(<<"search-index-date">>, Opts, undefined),
    Columns = maps:with([Date | dev_search_index_text:columns(Opts)], Map),
    Numbers = lists:flatten(maps:values(Columns)) ++ maps:get(<<"numbers">>, Rule, []),
    Msg = maps:map(
        fun(K, V) ->
            Value = load(V, Opts),
            case {lists:member(K, Lists), lists:member(K, Numbers)} of
                {true, _} -> strings(Value);
                {_, true} -> decimal(Value);
                _ -> scalar(Value)
            end
        end,
        maps:with([K || K <- Keys, dev_search_index_text:public(K)], Selected)
    ),
    case lists:all(fun(K) -> present(maps:get(K, Msg, undefined)) end, Required) of
        false -> ok;
        true when map_size(Versions) =:= 0 ->
            Doc = document(Rule, ID, Owner, Msg, Opts),
            dev_search_index_live:index(Store, ID, Owner, Doc, Opts);
        true when is_binary(Owner) ->
            case version(Rule, Store, ID, Owner, Msg, Opts) of
                missing -> ok;
                false -> ok;
                {error, Reason} -> error({'index-unavailable', Reason});
                ok -> ok
            end;
        true -> ok
    end.

present(V) -> is_binary(V) andalso V =/= <<>>.

%% @doc Read only immutable local links. Never merge link options into
%% the store list or resolve an arbitrary URI in document metadata.
load({link, URI, _}, Opts) ->
    case dev_search_index_text:linked(URI, Opts) of
        {ok, V} -> V;
        _ -> undefined
    end;
load(V, _) -> V.

scalar(V) when is_binary(V), byte_size(V) =< 65536 -> V;
scalar(V) when is_integer(V) -> V;
scalar(_) -> undefined.

%% @doc A numeric column may arrive as a structured integer on one
%% version and decimal text on another. Preserve invalid values for
%% comparison so that a malformed binding cannot stand in for zero.
decimal(B) when is_binary(B), byte_size(B) =< 15 ->
    case hb_util:safe_int(B) of
        {ok, N} -> N;
        {error, invalid} -> B
    end;
decimal(V) -> scalar(V).

%% @doc List fields may arrive as structured lists, numbered fields or
%% JSON strings. Empty values clear the field on a sparse revision.
strings(<<"[", _/binary>> = B) when byte_size(B) =< 65536 ->
    try json:decode(B) of
        L when is_list(L) -> strings(L);
        _ -> [B]
    catch error:_ -> [B] end;
strings(B) when is_binary(B), B =/= <<>>, byte_size(B) =< 65536 -> [B];
strings(M) when is_map(M), map_size(M) =< 1024 ->
    Positions = [
        {I, V}
    ||
        {K, V} <- maps:to_list(M), is_binary(K), byte_size(K) =< 15,
        {ok, I} <- [hb_util:safe_int(K)], I > 0, hb_util:bin(I) =:= K
    ],
    strings([V || {_, V} <- lists:sort(Positions)]);
strings(L) when is_list(L) ->
    [B || B <- lists:sublist(L, 1024), is_binary(B), byte_size(B) =< 65536];
strings(_) -> [].

%% @doc Read the first present source. A reference and all fields that
%% depend on it are removed together if the reference cannot be verified.
document(Rule, Root, Owner, Msg, Opts) ->
    Source = case Rule of
        #{<<"reference">> := #{<<"field">> := K, <<"fields">> := Fields} = Ref} ->
            case owned(maps:get(K, Msg, undefined), Owner, Fields, Opts) of
                true -> Msg;
                false -> maps:without([K | maps:get(<<"dependent">>, Ref, [])], Msg)
            end;
        _ -> Msg
    end,
    FieldsMap = maps:map(fun(_, From) -> first(From, Source) end, maps:get(<<"map">>, Rule)),
    Doc = maps:merge(FieldsMap, maps:get(<<"values">>, Rule, #{})),
    case maps:find(<<"root-filter">>, Rule) of
        {ok, Name} -> Doc#{Name => Root};
        error -> Doc
    end.

first([K | Rest], Msg) ->
    case maps:find(K, Msg) of
        error -> first(Rest, Msg);
        {ok, V} -> V
    end;
first([], _) -> undefined;
first(K, Msg) -> maps:get(K, Msg, undefined).

%% @doc Verify the exact named commitment. Another signature on the same
%% message cannot establish ownership or supply the required fields.
owned(ID, Owner, Fields, Opts) when is_binary(Owner), byte_size(ID) =:= 43 ->
    Spec = #{<<"ids">> => [ID]},
    Result = maybe
        true ?= hb_util:is_human_id(ID),
        {ok, #{<<"commitments">> := #{ID := #{<<"committer">> := Owner}}} = Ref}
            ?= hb_cache:read(ID, Opts),
        true ?= hb_message:verify(Ref, Spec, Opts),
        {ok, Selected} ?= hb_message:with_only_committed(Ref, Spec, Opts),
        matches(Fields, Selected)
    end,
    Result =:= true;
owned(_, _, _, _) -> false.

%% @doc Revision state stores only configured fields. The alias identifies
%% a predecessor even if multiple signatures commit equivalent changes.
keys(#{<<"root">> := Root, <<"previous">> := Prev, <<"number">> := N,
        <<"edit">> := Edit, <<"delete">> := Delete} = V) ->
    [Root, Prev, N, maps:get(<<"alias">>, V, undefined) |
        maps:keys(maps:get(<<"initial">>, V, #{})) ++ maps:keys(Edit) ++
        maps:keys(Delete) ++ maps:get(<<"fixed">>, V, []) ++
        maps:get(<<"replace">>, V) ++ maps:get(<<"compare">>, V, [])];
keys(_) -> [].

%% @doc A missing root starts a chain. A malformed root cannot start one.
version(#{<<"versions">> := V} = Rule, Store, ID, Owner, Msg, Opts) ->
    #{<<"root">> := RootKey, <<"number">> := N, <<"previous">> := Prev} = V,
    Change = maps:merge(maps:get(<<"defaults">>, V, #{}), Msg),
    Binding = {Owner, crypto:hash(sha256, term_to_binary(Rule, [deterministic]))},
    case maps:find(RootKey, Msg) of
        error when not is_map_key(Prev, Msg), not is_map_key(N, Msg) ->
            maybe
                true ?= matches(maps:get(<<"initial">>, V, #{}), Change),
                publish(Rule, Store, ID, ID, Binding, 0, Msg, Msg, false, Opts)
            end;
        {ok, Root} ->
            Delete = matches(maps:get(<<"delete">>, V), Change),
            Rev = number(maps:get(N, Msg, undefined)),
            Previous = maps:get(Prev, Msg, undefined),
            Fixed = maps:get(<<"fixed">>, V, []),
            Replace = maps:get(<<"replace">>, V),
            maybe
                true ?= Delete xor matches(maps:get(<<"edit">>, V), Change),
                {ok, {Bound, Parent}} ?= dev_search_index_versions:parent(
                    Store, Root, Rev, Previous, Opts
                ),
                true ?= Bound =:= Binding,
                true ?= maps:with(Fixed, Msg) =:= maps:with(Fixed, Parent),
                Effective = maps:merge(Parent, maps:with(Replace, Msg)),
                Delta = maps:with(keys(V), Change#{N => Rev}),
                publish(Rule, Store, Root, ID, Binding, Rev, Effective, Delta, Delete, Opts)
            end;
        _ -> ok
    end.

number(N) when is_integer(N) -> N;
number(B) when is_binary(B), byte_size(B) =< 3 ->
    case hb_util:safe_int(B) of
        {ok, N} -> N;
        {error, invalid} -> 0
    end;
number(_) -> 0.

%% @doc Publish the vector first. A deletion only needs a directory entry.
publish(Rule, Store, Root, ID, {Owner, _} = Binding, Rev, Effective, Change, Delete, Opts) ->
    case Delete of
        true -> ok;
        false ->
            Doc = document(Rule, Root, Owner, Effective, Opts),
            {Terms, {Numbers, Text}} = dev_search_index_text:project(Doc, Opts),
            T = dev_search_index_text:date(Doc, Opts),
            Vector = dev_search_index_text:signer(Owner, Terms),
            ok = dev_search_index_live:publish(Store, T, ID, Vector, {Numbers, Text, Root}, Opts)
    end,
    Alias = maps:get(<<"alias">>, maps:get(<<"versions">>, Rule), undefined),
    Entry = {Change, Delete, maps:get(Alias, Change, undefined)},
    dev_search_index_versions:publish(Store, Root, ID, Rev, Binding, Effective, Entry, Opts).
