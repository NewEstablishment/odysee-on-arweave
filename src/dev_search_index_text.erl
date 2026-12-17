%%% @doc The vocabulary shared by the cache-write hook, offline builder
%%% and query parser. The leading byte separates words and exact terms.
%%% Every message is projected the same way, whatever wrote it: no key is
%%% named here or in configuration, and every key at every depth counts.
%%%
%%% Human-readable text is a binary value that:
%%% <ul>
%%% <li>lies under no key `commitments', `ao-types', `authorization',
%%%   `cookie', `set-cookie' or `token', nor a private key (`priv');</li>
%%% <li>is valid UTF-8 with no control character other than tab, line feed
%%%   and carriage return;</li>
%%% <li>is not a number written as decimal text; and</li>
%%% <li>is not opaque: one run without whitespace of 16 or more hex digits,
%%%   or of 32 or more characters of the base64, base64url and hex alphabets
%%%   with a digit among them (IDs, hashes, keys and encoded blobs).</li>
%%% </ul>
%%% A word is a run of letters, digits, marks, `_' and `-' of such text,
%%% after NFKC normalization and case folding, split at `-' and `_', of 2 to
%%% 64 bytes. URIs in the text are dropped first, and so is a run that looks
%%% like an identifier: 32 or more characters of `[a-z0-9_-]' that are 43
%%% long or hold 16 letters or digits in a row, or 16 or more hex digits
%%% with a digit among them. Keys, typed numbers, atoms and binaries that
%%% are not text are not words.
%%%
%%% An exact term `<key>=<value>' is made for every scalar of at most 64
%%% bytes at any depth: a binary that is valid UTF-8 without control
%%% characters (opaque values and decimal numbers included), or a number,
%%% atom or boolean as text. The value is compared after the NFKC
%%% normalization and case folding of words, and only if that leaves at
%%% most 64 bytes. `<key>' is the key that holds the value. A member of a
%%% list, and a value under a decimal key such as a list position or output
%%% index, takes the key above it. IDs and hashes are exact terms but not
%%% words.
-module(dev_search_index_text).
-export([project/2, split/1, filter/2, time/1, signer/2, sequence/1, public/1, linked/2]).

-record(doc, {
    words = #{}, parts = [], filters = #{},
    bytes = 65536, nodes = 1024, links = 32
}).

%% @doc Convert a public structured message to one impact per term and
%% the phrase sequence of its text. Only a writer with local store options
%% can follow offloaded values.
project(Msg, Opts) ->
    #doc{words = Words, parts = Parts, filters = Filters} = walk(Msg, none, 0, #doc{}, Opts),
    Terms = maps:merge(Filters#{<<"*">> => 0}, score(Words)),
    {Terms, iolist_to_binary(lists:join(<<1>>, lists:reverse(Parts)))}.

score(Words) ->
    maps:map(fun(_, TF) -> impact(TF, map_size(Words)) end, Words).

%% @doc Four levels of saturating term frequency. Very short messages
%% cannot gain by repetition. Above the pivot longer texts need more
%% evidence for the same impact.
impact(_, Length) when Length < 4 -> 0;
impact(TF, Length) ->
    K = 96 + max(96, Length),
    (4 * TF * 96) div (TF * 96 + K).

%% @doc Retain at most a thousand distinct words, in input order.
count([], Acc) -> Acc;
count([Word | Rest], Acc) ->
    Key = <<$w, Word/binary>>,
    case Acc of
        #{ Key := N } -> count(Rest, Acc#{ Key := min(8, N + 1) });
        _ when map_size(Acc) < 1000 -> count(Rest, Acc#{ Key => 1 });
        _ -> count(Rest, Acc)
    end.

%% @doc Bound breadth, depth and link reads independently of word count.
walk(_, _, Depth, Doc, _) when Depth > 12 -> Doc;
walk(_, _, _, Doc = #doc{ nodes = 0 }, _) -> Doc;
walk(Msg, Field, Depth, Doc, Opts) when is_map(Msg), map_size(Msg) =< 1024 ->
    fields(maps:iterator(Msg, ordered), Field, Depth, Doc, Opts);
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
walk(V, Field, _, Doc, _) when is_integer(V), abs(V) < 1 bsl 64; is_float(V); is_atom(V) ->
    exact(Field, hb_util:bin(V), Doc);
walk(V, Field, _, Doc = #doc{ bytes = B }, _) when is_binary(V), byte_size(V) =< 65536 ->
    case text(V) of
        false -> Doc;
        true when byte_size(V) =< B ->
            Tokens = split(V),
            exact(Field, V, Doc#doc{
                words = count(Tokens, Doc#doc.words),
                parts = [sequence(Tokens) | Doc#doc.parts],
                bytes = B - byte_size(V)
            });
        _ -> exact(Field, V, Doc)
    end;
walk(_, _, _, Doc, _) -> Doc.

%% @doc A URI with any other scheme or path might run a device.
linked(<<"ao:", ID:43/binary>>, Opts) -> hb_cache:read(ID, Opts);
linked(<<"ni:///sha-256;", _:43/binary>> = Name, Opts) ->
    hb_cache:read(Name, Opts);
linked(_, _) -> {error, not_found}.

%% @doc A decimal key is a position under the key above it.
fields(_, _, _, Doc = #doc{ nodes = 0 }, _) -> Doc;
fields(Iterator, Parent, Depth, Doc = #doc{ nodes = N }, Opts) ->
    case maps:next(Iterator) of
        none -> Doc;
        {Key, Value, Rest} ->
            Next = Doc#doc{ nodes = N - 1 },
            case is_binary(Key) andalso byte_size(Key) =< 128 andalso public(Key) of
                false -> fields(Rest, Parent, Depth, Next, Opts);
                true ->
                    Field = case hb_util:safe_int(Key) of
                        {ok, _} -> Parent;
                        {error, invalid} -> Key
                    end,
                    After = walk(Value, Field, Depth + 1, Next, Opts),
                    fields(Rest, Parent, Depth, After, Opts)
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

%% @doc Classify a binary: human-readable text, a decimal number, an
%% opaque token, or a value that is not text at all.
text(V) ->
    Controls = <<"[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]">>,
    case unicode:characters_to_binary(V) =:= V andalso
            re:run(V, Controls, [{capture, none}]) =:= nomatch of
        false -> false;
        true ->
            case re:run(V, <<"^-?[0-9]+(\\.[0-9]+)?$">>, [{capture, none}]) of
                match -> number;
                nomatch ->
                    case opaque(V) of
                        true -> opaque;
                        false -> true
                    end
            end
    end.

opaque(V) when byte_size(V) >= 16 ->
    Pattern = <<"^(?:[0-9a-fA-F]{16,}|(?=.*[0-9])[A-Za-z0-9+/=_-]{32,})$">>,
    re:run(V, Pattern, [{capture, none}]) =:= match;
opaque(_) -> false.

%% @doc Short scalars of any key are exact. The committer is supplied
%% separately and cannot be claimed by a key of the message.
exact(none, _, Doc) -> Doc;
exact(<<"signer">>, _, Doc) -> Doc;
exact(_, _, Doc = #doc{ filters = Filters }) when map_size(Filters) >= 128 -> Doc;
exact(K, V, Doc = #doc{ filters = Filters }) when byte_size(V) > 0, byte_size(V) =< 64 ->
    case filter(K, V) of
        none -> Doc;
        Term -> Doc#doc{ filters = Filters#{ Term => 0 } }
    end;
exact(_, _, Doc) -> Doc.

%% @doc A committer is supplied separately from the public fields.
signer(ID, Terms) when is_binary(ID), byte_size(ID) > 0, byte_size(ID) =< 64 ->
    case filter(<<"signer">>, ID) of
        none -> Terms;
        Term -> Terms#{ Term => 0 }
    end;
signer(_, Terms) -> Terms.

%% @doc The normalization of words on both sides of a lookup. A value that
%% normalizes to more than 64 bytes has no term.
filter(Field, V) ->
    case normalize(V) of
        F when is_binary(F), byte_size(F) > 0, byte_size(F) =< 64 ->
            <<$f, (byte_size(Field)), Field/binary, F/binary>>;
        _ -> none
    end.

%% @doc Words cannot contain NUL or SOH. Keep phrase matches at token
%% boundaries, separating distinct values with SOH.
sequence(Words) -> iolist_to_binary([0, [[W, 0] || W <- Words]]).

%% @doc UTC Unix seconds, zero for undated messages.
time(N) when is_integer(N), N >= 0, N < 1 bsl 48 -> N;
time(B) when is_binary(B), byte_size(B) =< 15 ->
    case hb_util:safe_int(B) of
        {ok, N} -> time(N);
        {error, invalid} -> 0
    end;
time(_) -> 0.

%% @doc Drop addresses, then match identifiers before splitting hyphens
%% and underscores. Keep years and other numbers written in prose.
split(<<>>) -> [];
split(Text) ->
    case normalize(Text) of
        invalid -> [];
        Normal ->
            Plain = re:replace(Normal,
                <<"(?:[a-z]+://|www\\.|\\b(?:[a-z0-9-]{1,63}\\.)+[a-z]{2,24}/)\\S+">>, <<" ">>,
                [global, unicode, ucp, {return, binary}]),
            Pattern = <<"[\\p{L}\\p{N}\\p{M}_-]+">>,
            case re:run(Plain, Pattern, [unicode, global, {capture, first, binary}]) of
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

%% @doc Reject whole URL-safe IDs and hex digests even if no long
%% alphanumeric run survives the separators. Long ordinary hyphenated
%% phrases can match this heuristic too.
identifier(Run) when byte_size(Run) >= 32 ->
    re:run(Run, <<"^[a-z0-9_-]+$">>, [{capture, none}]) =:= match andalso
        (byte_size(Run) =:= 43 orelse
            re:run(Run, <<"[a-z0-9]{16}">>, [{capture, none}]) =:= match);
identifier(Run) when byte_size(Run) >= 16 ->
    re:run(Run, <<"^(?=.*[0-9])[0-9a-f]+$">>, [{capture, none}]) =:= match;
identifier(_) -> false.
