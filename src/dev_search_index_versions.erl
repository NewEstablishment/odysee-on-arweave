%%% @doc Append-only revision directories. Each entry binds one validated
%%% predecessor chain and one publication. Concurrent siblings get separate
%%% keys. Readers stop at the last unambiguous revision, even on a late fork.
-module(dev_search_index_versions).
-export([parent/5, publish/8, current/3, withdraw/2, visible/2, overlay/1]).

-define(MAX, 128).

directory(Root) -> dev_search_index_block:path(<<"s2/v/", Root/binary>>).
metadata(ID) -> dev_search_index_block:path(<<"s2/m/", ID/binary>>).
hidden(ID) -> dev_search_index_block:path(<<"s2/h/", (hb_util:encode(ID))/binary>>).
digest(Value) -> crypto:hash(sha256, term_to_binary(Value, [deterministic])).

%% @doc Require a published predecessor. Exact locators and legacy version
%% references are both valid. Never walk unrelated records on a cache miss.
parent(Store, Root, Rev, Previous, Opts)
        when is_binary(Root), byte_size(Root) =:= 43, Rev > 0, Rev < ?MAX,
            is_binary(Previous), byte_size(Previous) > 0 ->
    case hb_util:is_human_id(Root) of
        false -> missing;
        true ->
            Req = #{<<"list">> => directory(Root), <<"limit">> => ?MAX + 1},
            case hb_store:list(Store, Req, Opts) of
                {ok, Entries} when length(Entries) =< ?MAX ->
                    predecessor(Store, Entries, Rev - 1, Previous, Opts);
                {ok, _} -> missing;
                {error, not_found} -> missing;
                {error, _} = Error -> Error
            end
    end;
parent(_, _, _, _, _) -> missing.

%% @doc A directory entry publishes the metadata. An absent entry
%% means replay may be needed. An unreadable published entry is an error.
predecessor(Store, Entries, Number, Previous, Opts) ->
    Ref = digest(Previous),
    case [K || E <- Entries, {N, _, false, K, R} <- [decode(E)],
            N =:= Number, (Previous =:= K orelse Ref =:= R)] of
        [] -> missing;
        [ID | _] ->
            maybe
                {ok, Bin} ?= hb_store:read(Store, metadata(ID), Opts),
                {ok, binary_to_term(Bin, [safe])}
            end
    end.

%% @doc The last write alone changes discovery. A crash after writing
%% postings, a vector or even the metadata cannot displace an older tip.
publish(Store, Root, ID, Rev, Binding, Effective, {Change, Deleted, Alias}, Opts) ->
    Ref = digest(Alias),
    Hash = digest(Change),
    Entry = hb_util:encode(<<Rev, Hash/binary, (flag(Deleted)), ID:43/binary, Ref/binary>>),
    Key = <<(directory(Root))/binary, "/", Entry/binary>>,
    Meta = term_to_binary({Binding, Effective}, [deterministic]),
    ok = hb_store:write(Store, #{metadata(ID) => Meta}, Opts),
    ok = hb_store:write(Store, #{Key => <<>>}, Opts).

flag(true) -> 1;
flag(false) -> 0.

decode(E) ->
    <<N, Hash:32/binary, D, ID:43/binary, Ref:32/binary>> = hb_util:decode(E),
    {N, Hash, D =:= 1, ID, Ref}.

%% @doc At most one bounded list per competitive native candidate. The
%% extra key distinguishes a complete chain from an overflowing directory.
current(_, none, _) -> true;
current(Ctx, Root, ID) ->
    Entries = dev_search_index_query:list(Ctx, directory(Root), <<>>, ?MAX + 1),
    length(Entries) =< ?MAX orelse throw('budget-exceeded'),
    ID =:= tip(lists:sort([decode(E) || E <- Entries]), 0, none).

tip([{N, H, Deleted, ID, _} | Tail], N, Current) ->
    case lists:dropwhile(fun({R, Hash, _, _, _}) -> R =:= N andalso Hash =:= H end, Tail) of
        [{N, _, _, _, _} | _] -> Current;
        _ when Deleted -> none;
        More -> tip(More, N + 1, ID)
    end;
tip(_, _, Current) -> Current.

%% @doc An operator may withdraw an immutable locator in the local
%% writable store. No message or HTTP request grants this capability.
withdraw(Store, ID) when is_binary(ID), byte_size(ID) > 0, byte_size(ID) =< 96 ->
    hb_store:write(Store, #{hidden(ID) => <<>>}, #{}).

overlay({_, Budget, Opts}) ->
    case maps:get(<<"search-index-withdrawals">>, Opts, false) of
        false -> none;
        true ->
            case dev_search_index_live:stores(Opts) of
                [Store] -> {Store, Budget, Opts};
                _ -> throw('unavailable')
            end
    end.

visible(none, _) -> true;
visible(Ctx, ID) -> dev_search_index_query:read(Ctx, hidden(ID)) =:= missing.
