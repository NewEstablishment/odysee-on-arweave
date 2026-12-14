%%% @doc The vocabulary shared by the cache-write hook, offline builder
%%% and query parser. The leading byte separates words and exact fields.
-module(dev_search_index_text).
-export([document/2, project/2, split/1, filter/2, time/1, signer/2, sequence/1]).

-export([public/1, linked/2]).

-record(doc, {
    keys = [], title = [], text = [], filters = #{},
    bytes = 65536, nodes = 1024, links = 32
}).

%% @doc Convert a public structured message to one impact per term.
%% Only a writer with local store options can follow offloaded values.
document(Msg, Opts) ->
    Doc = walk(Msg, none, 0, #doc{}, Opts),
    #doc{ keys = Keys, title = Title, text = Text, filters = Filters } = Doc,
    Frequencies = count(split(iolist_to_binary(Title)), 2, #{}),
    Words = count(split(iolist_to_binary(Text)), 1, Frequencies),
    Length = map_size(Words),
    Scored = maps:map(fun(_, TF) -> impact(TF, Length) end, Words),
    Fields = count(split(iolist_to_binary(Keys)), 0, #{}),
    maps:merge(Filters, maps:merge(Fields, Scored)).

%% @doc Selected fields contribute their values only. Apply one shared
%% byte and item allowance before normalization or regular expressions.
project(Msg, Opts) ->
    Fields = maps:get(<<"search-index-fields">>, Opts),
    {Words, Parts, _, _} = lists:foldl(
        fun(Field, Acc) ->
            Weight = case Field of <<"title">> -> 2; _ -> 1 end,
            fold_values(Msg, Field, fun(Value, State) -> part(Value, Weight, State) end, Acc)
        end,
        {#{}, [], 65536, 1024}, Fields
    ),
    Scored = maps:map(fun(_, TF) -> impact(TF, map_size(Words)) end, Words),
    Terms = lists:foldl(
        fun(Field, Acc) ->
            fold_values(Msg, Field, fun(V, T) -> exact(Field, V, T) end, Acc)
        end,
        #{<<"*">> => 0}, maps:get(<<"search-index-filters">>, Opts, [])
    ),
    D = duration(maps:get(<<"duration">>, Msg, undefined)),
    A = time(maps:get(<<"amount">>, Msg, 0)),
    Text = iolist_to_binary(lists:join(<<1>>, Parts)),
    {maps:merge(Scored, Terms), {D, A, Text}}.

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
%% phrase cannot span e.g. two independent tags.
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

exact(K, N, M) when is_integer(N), N >= 0, N < 1 bsl 48 ->
    exact(K, hb_util:bin(N), M);
exact(K, V, M) when is_binary(V), byte_size(V) > 0, byte_size(V) =< 128,
        map_size(M) < 129, K =/= <<"signer">> ->
    case unicode:characters_to_binary(V) of
        V ->
            Key = filter(K, V),
            case byte_size(Key) =< 129 orelse binary:first(Key) =:= $f of
                true -> M#{Key => 0};
                false -> M
            end;
        _ -> M
    end;
exact(_, _, M) -> M.

%% @doc Four levels of saturating term frequency. A single occurrence
%% in a title counts twice. Very short messages cannot gain by repetition.
%% Above the pivot a longer text needs more evidence for the same impact.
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
walk(Text, Field, _, Doc = #doc{ bytes = B }, _)
        when is_binary(Text), byte_size(Text) =< B ->
    case unicode:characters_to_binary(Text) of
        Text -> add(Field, Text, Doc#doc{ bytes = B - byte_size(Text) });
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
                    Acc = Next#doc{ keys = [Key, 32 | Keys] },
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

%% @doc Only top-level fields carry exact filters.
add(<<"title">>, Text, Doc = #doc{ title = Title }) ->
    Doc#doc{ title = [Text, 32 | Title] };
add(Field, Text, Doc = #doc{ text = Values, filters = Filters }) ->
    Next = Doc#doc{ text = [Text, 32 | Values] },
    case field(Field) of
        none -> Next;
        Name when byte_size(Text) > 0, byte_size(Text) =< 128,
                map_size(Filters) < 128 ->
            case filter(Name, Text) of
                Key when byte_size(Key) =< 129 ->
                    Next#doc{ filters = Filters#{ Key => 0 } };
                _ -> Next
            end;
        _ -> Next
    end.

field(<<"channel">>) -> <<"channel">>;
field(<<"channel-id">>) -> <<"channel">>;
field(<<"tag">>) -> <<"tag">>;
field(<<"tags">>) -> <<"tag">>;
field(<<"type">>) -> <<"type">>;
field(_) -> none.

%% @doc A committer is supplied separately from the public fields.
signer(ID, Terms) when is_binary(ID), byte_size(ID) > 0, byte_size(ID) =< 128 ->
    Terms#{ filter(<<"signer">>, ID) => 0 };
signer(_, Terms) -> Terms.

%% @doc Preserve case in identifiers. Escape filters at the store boundary.
filter(<<"channel">>, V) -> <<$c, V/binary>>;
filter(<<"signer">>, V) -> <<$s, V/binary>>;
filter(<<"tag">>, V) -> <<$g, (string:trim(normalize(V)))/binary>>;
filter(<<"type">>, V) -> <<$t, (normalize(V))/binary>>;
filter(Field, V) -> <<$f, (byte_size(Field)), Field/binary, V/binary>>.

%% @doc Words cannot contain NUL or SOH. Keep phrase matches at token
%% boundaries, separating distinct field values with SOH.
sequence(Words) -> iolist_to_binary([0, [[W, 0] || W <- Words]]).

%% @doc Reserve -1 for missing durations, including malformed decimal text.
duration(N) when is_integer(N), N >= 0, N < (1 bsl 48) - 1 -> N;
duration(B) when is_binary(B), byte_size(B) =< 15 ->
    case hb_util:safe_int(B) of
        {ok, N} -> duration(N);
        {error, invalid} -> -1
    end;
duration(_) -> -1.

%% @doc UTC Unix seconds, zero for undated messages.
time(N) when is_integer(N), N >= 0, N < 1 bsl 48 -> N;
time(B) when is_binary(B), byte_size(B) =< 15 ->
    case hb_util:safe_int(B) of
        {ok, N} -> time(N);
        {error, invalid} -> 0
    end;
time(_) -> 0.

%% @doc Match identifiers before splitting hyphens and underscores. Keep
%% years and other numbers written in prose. A typed number is metadata.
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
