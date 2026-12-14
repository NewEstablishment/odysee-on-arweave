%%% @doc The vocabulary shared by the cache-write hook, offline builder
%%% and query parser. The leading byte separates words and exact fields.
-module(dev_search_index_text).
-export([document/2, project/2, split/1, filter/2, time/1, signer/2, sequence/1]).

-export([public/1, linked/2, filter/3, filters/1, columns/1, date/2, extended/1, layout/1]).

-record(doc, {
    keys = #{}, text = #{}, filters = #{},
    bytes = 65536, nodes = 1024, links = 32
}).

%% @doc Convert a public structured message to one impact per term.
%% Only a writer with local store options can follow offloaded values.
document(Msg, Opts) ->
    #doc{keys = Keys, text = Values, filters = Filters} = walk(Msg, none, 0, #doc{}, Opts),
    Words = maps:merge_with(fun(_, A, B) -> min(8, A + B) end, Keys, Values),
    Terms = maps:merge(Filters, score(Words)),
    case extended(Opts) orelse maps:is_key(<<"search-index-date">>, Opts) of
        true -> Terms#{<<"*">> => 0};
        false -> Terms
    end.

score(Words) ->
    maps:map(fun(_, TF) -> impact(TF, map_size(Words)) end, Words).

%% @doc Numeric fields are ordered by the node. The date is already in
%% the locator and needs no extra column.
columns(Opts) ->
    Fields = maps:get(<<"search-index-numbers">>, Opts, []),
    true = length(Fields) =< 16 andalso length(Fields) =:= length(lists:usort(Fields)),
    true = lists:all(fun public/1, Fields),
    Fields.

date(Msg, Opts) ->
    K = maps:get(<<"search-index-date">>, Opts, undefined),
    case public(K) of
        true -> time(maps:get(K, Msg, 0));
        false -> 0
    end.

extended(Opts) ->
    is_map_key(<<"search-index-fields">>, Opts) orelse columns(Opts) =/= [].

%% @doc A reader must agree on word paths and the order of numeric slots.
layout(Opts) ->
    Schema = {extended(Opts), [{K, maxima} || K <- columns(Opts)]},
    crypto:hash(sha256, term_to_binary(Schema, [deterministic])).

filters(Opts) ->
    Default = case is_map_key(<<"search-index-fields">>, Opts) of
        true -> [];
        false -> all
    end,
    maps:get(<<"search-index-filters">>, Opts, Default).

weight(K, Opts) ->
    W = maps:get(K, maps:get(<<"search-index-weights">>, Opts, #{}), 1),
    true = is_integer(W) andalso W >= 1 andalso W =< 8,
    W.

%% @doc Selected fields contribute their values only. Apply one shared
%% byte and item allowance before normalization or regular expressions.
project(Msg, Opts) ->
    Numbers = [number(maps:get(K, Msg, undefined)) || K <- columns(Opts)],
    {Terms, Text} = case maps:find(<<"search-index-fields">>, Opts) of
        {ok, Fields} -> selected(Msg, Fields, Opts);
        error -> {document(Msg, Opts), <<>>}
    end,
    {Terms, {Numbers, Text}}.

selected(Msg, Fields, Opts) ->
    {Words, Parts, _, _} = lists:foldl(
        fun(Field, Acc) ->
            Weight = weight(Field, Opts),
            fold_values(Msg, Field, fun(Value, State) -> part(Value, Weight, State) end, Acc)
        end,
        {#{}, [], 65536, 1024}, Fields
    ),
    Terms = lists:foldl(
        fun(Field, Acc) ->
            fold_values(Msg, Field, fun(V, T) -> exact(Field, V, T, Opts) end, Acc)
        end,
        #{<<"*">> => 0}, filters(Opts)
    ),
    {maps:merge(score(Words), Terms), iolist_to_binary(lists:join(<<1>>, Parts))}.

fold_values(Msg, K, Fun, Acc) ->
    case public(K) of
        false -> Acc;
        true ->
            case maps:get(K, Msg, undefined) of
                List when is_list(List) -> lists:foldl(Fun, Acc, lists:sublist(List, 1024));
                V -> Fun(V, Acc)
            end
    end.

%% @doc Addresses in prose are not words. Separate each value so a
%% phrase cannot span two independent values.
part(V, Weight, Acc) when is_integer(V), abs(V) < 1 bsl 64; is_float(V); is_boolean(V) ->
    part(hb_util:bin(V), Weight, Acc);
part(V, Weight, {Words, Parts, B, N}) when is_binary(V), byte_size(V) =< B, N > 0 ->
    Tokens = case unicode:characters_to_binary(V) of
        V ->
            Plain = re:replace(V, <<"(?:[a-z]+://|www\\.|\\b(?:[a-z0-9-]{1,63}\\.)+[a-z]{2,24}/)\\S+">>, <<" ">>,
                [caseless, global, unicode, ucp, {return, binary}]),
            split(Plain);
        _ -> []
    end,
    {count(Tokens, Weight, Words), [sequence(Tokens) | Parts], B - byte_size(V), N - 1};
part(_, _, Acc) -> Acc.

exact(_, _, M, _) when map_size(M) >= 129 -> M;
exact(K, N, M, Opts) when is_integer(N), abs(N) < 1 bsl 64; is_float(N); is_boolean(N) ->
    exact(K, hb_util:bin(N), M, Opts);
exact(K, V, M, Opts) when is_binary(V), byte_size(V) > 0, byte_size(V) =< 128,
        is_binary(K), byte_size(K) =< 128, K =/= <<"signer">> ->
    case unicode:characters_to_binary(V) of
        V ->
            case filter(K, V, Opts) of
                invalid -> M;
                Key -> M#{Key => 0}
            end;
        _ -> M
    end;
exact(_, _, M, _) -> M.

%% @doc Four levels of saturating term frequency. Very short messages
%% cannot gain by repetition. Above the pivot longer texts need more
%% evidence for the same impact.
impact(_, Length) when Length < 4 -> 0;
impact(TF, Length) ->
    K = 96 + max(96, Length),
    (4 * TF * 96) div (TF * 96 + K).

%% @doc Retain at most a thousand distinct words, in input order.
count([], _, Acc) -> Acc;
count([Word | Rest], Weight, Acc) ->
    Key = <<$w, Word/binary>>,
    case Acc of
        #{ Key := N } ->
            count(Rest, Weight, Acc#{ Key := min(8, N + Weight) });
        _ when map_size(Acc) < 1000 ->
            count(Rest, Weight, Acc#{ Key => Weight });
        _ -> count(Rest, Weight, Acc)
    end.

%% @doc Bound breadth, depth and link reads independently of word count.
walk(_, _, Depth, Doc, _) when Depth > 12 -> Doc;
walk(_, _, _, Doc = #doc{ nodes = 0 }, _) -> Doc;
walk(Msg, _, Depth, Doc, Opts) when is_map(Msg), map_size(Msg) =< 1024 ->
    fields(maps:iterator(Msg, ordered), Depth, Doc, Opts);
walk([H | T], Field, Depth, Doc = #doc{ nodes = N }, Opts) ->
    Next = walk(H, Field, Depth + 1, Doc#doc{ nodes = N - 1 }, Opts),
    walk(T, Field, Depth, Next, Opts);
walk({link, URI, _}, Field, Depth, Doc = #doc{ links = N }, Opts)
        when N > 0, Opts =/= #{} ->
    Next = Doc#doc{ links = N - 1 },
    case linked(URI, Opts) of
        {ok, Value} -> walk(Value, Field, Depth + 1, Next, Opts);
        _ -> Next
    end;
walk(V, Field, Depth, Doc, Opts) when is_integer(V), abs(V) < 1 bsl 64; is_float(V); is_boolean(V) ->
    walk(hb_util:bin(V), Field, Depth, Doc, Opts);
walk(Text, Field, _, Doc = #doc{ bytes = B }, Opts)
        when is_binary(Text), byte_size(Text) =< B ->
    case unicode:characters_to_binary(Text) of
        Text -> add(Field, Text, Doc#doc{bytes = B - byte_size(Text)}, Opts);
        _ -> Doc
    end;
walk(_, _, _, Doc, _) -> Doc.

%% @doc A URI with any other scheme or path might run a device.
linked(<<"ao:", ID:43/binary>>, Opts) -> hb_cache:read(ID, Opts);
linked(<<"ni:///sha-256;", _:43/binary>> = Name, Opts) ->
    hb_cache:read(Name, Opts);
linked(_, _) -> {error, not_found}.

%% @doc Index names as well as values, excluding private and protocol data.
fields(_, _, Doc = #doc{ nodes = 0 }, _) -> Doc;
fields(Iterator, Depth, Doc = #doc{ nodes = N, keys = Keys }, Opts) ->
    case maps:next(Iterator) of
        none -> Doc;
        {Key, Value, Rest} ->
            Next = Doc#doc{ nodes = N - 1 },
            case is_binary(Key) andalso byte_size(Key) =< 128 andalso
                    public(Key) of
                false -> fields(Rest, Depth, Next, Opts);
                true ->
                    Field = case Depth of 0 -> Key; _ -> none end,
                    Acc = Next#doc{ keys = count(split(Key), 1, Keys) },
                    After = walk(Value, Field, Depth + 1, Acc, Opts),
                    fields(Rest, Depth, After, Opts)
            end
    end.

public(K) when not is_binary(K) -> false;
public(<<"commitments">>) -> false;
public(<<"authorization">>) -> false;
public(<<"cookie">>) -> false;
public(<<"set-cookie">>) -> false;
public(<<"token">>) -> false;
public(<<"ao-types">>) -> false;
public(K) -> not hb_private:is_private(K).

%% @doc Only top-level scalars and members of their lists are exact.
add(Field, Text, Doc = #doc{text = Words, filters = Filters}, Opts) ->
    Next = Doc#doc{text = count(split(Text), weight(Field, Opts), Words)},
    Fields = filters(Opts),
    case is_binary(Field) andalso map_size(Filters) < 128 andalso
            (Fields =:= all orelse lists:member(Field, Fields)) of
        true -> Next#doc{filters = exact(Field, Text, Filters, Opts)};
        false -> Next
    end.

%% @doc A committer is supplied separately from the public fields.
signer(ID, Terms) when is_binary(ID), byte_size(ID) > 0, byte_size(ID) =< 128 ->
    Terms#{ filter(<<"signer">>, ID) => 0 };
signer(_, Terms) -> Terms.

%% @doc Literal bytes are the default on both sides of a lookup.
filter(K, V, Opts) ->
    Fold = maps:get(<<"search-index-fold">>, Opts, []),
    Value = case K =/= <<"signer">> andalso lists:member(K, Fold) of
        true -> string:trim(normalize(V));
        false -> V
    end,
    case byte_size(Value) of
        N when N > 0, N =< 128 -> filter(K, Value);
        _ -> invalid
    end.

filter(Field, V) -> <<$f, (byte_size(Field)), Field/binary, V/binary>>.

%% @doc Words cannot contain NUL or SOH. Keep phrase matches at token
%% boundaries, separating distinct field values with SOH.
sequence(Words) -> iolist_to_binary([0, [[W, 0] || W <- Words]]).

%% @doc Reserve -1 for missing numbers, including malformed decimal text.
number(N) when is_integer(N), N >= 0, N < (1 bsl 48) - 1 -> N;
number(B) when is_binary(B), byte_size(B) =< 15 ->
    case hb_util:safe_int(B) of
        {ok, N} -> number(N);
        {error, invalid} -> -1
    end;
number(_) -> -1.

%% @doc UTC Unix seconds, zero for undated messages.
time(N) when is_integer(N), N >= 0, N < 1 bsl 48 -> N;
time(B) when is_binary(B), byte_size(B) =< 15 ->
    case hb_util:safe_int(B) of
        {ok, N} -> time(N);
        {error, invalid} -> 0
    end;
time(_) -> 0.

%% @doc Match identifiers before splitting hyphens and underscores. Keep
%% years and other numbers written in prose.
split(<<>>) -> [];
split(Text) ->
    case normalize(Text) of
        invalid -> [];
        Normal ->
            Pattern = <<"[\\p{L}\\p{N}\\p{M}_-]+">>,
            case re:run(Normal, Pattern, [unicode, global, {capture, first, binary}]) of
                nomatch -> [];
                {match, Runs} ->
                    Sep = binary:compile_pattern([<<"-">>, <<"_">>]),
                    [
                        Word
                    ||
                        [Run] <- Runs,
                        not identifier(Run),
                        Word <- binary:split(Run, Sep, [global]),
                        byte_size(Word) >= 2,
                        byte_size(Word) =< 64
                    ]
            end
    end.

%% @doc The same Unicode normalization is used on both sides of a lookup.
normalize(Text) ->
    case unicode:characters_to_nfkc_binary(Text) of
        Bin when is_binary(Bin) -> string:casefold(Bin);
        _ -> invalid
    end.

%% @doc Reject whole URL-safe IDs even if no long alphanumeric run
%% survives the separators. Long ordinary hyphenated phrases can match
%% this heuristic too.
identifier(Run) when byte_size(Run) >= 32 ->
    re:run(Run, <<"^[a-z0-9_-]+$">>, [{capture, none}]) =:= match andalso
        (byte_size(Run) =:= 43 orelse
            re:run(Run, <<"[a-z0-9]{16}">>, [{capture, none}]) =:= match);
identifier(_) -> false.
