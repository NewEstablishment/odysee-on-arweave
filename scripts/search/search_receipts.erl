%%% @doc Generate an isolated set of signed ANS-104 test inputs. No
%%% network or existing wallet. Send these only to a local held bundler.
-module(search_receipts).
-export([run/0]).

run() ->
    {ok, _} = application:ensure_all_started(prometheus),
    hb:init(),
    Wallet = ar_wallet:new(),
    Dir = search_corpus:path("receipts"),
    ok = file:make_dir(Dir),
    Sign = fun(Name, Msg) ->
        Item = ar_bundles:sign_item(ar_bundles:new_item(<<>>, <<>>, maps:to_list(Msg), <<>>), Wallet),
        ID = hb_util:encode(ar_bundles:id(Item, signed)),
        Bin = ar_bundles:serialize(Item),
        true = ar_bundles:verify_item(ar_bundles:deserialize(Bin)),
        ok = file:write_file(filename:join(Dir, Name), Bin),
        io:format("~s ~s~n", [Name, ID]),
        ID
    end,
    Base = #{
        <<"schema">> => <<"odysee-upload@1.0">>, <<"name">> => <<"wiringcheck">>,
        <<"data-id">> => hb_util:encode(crypto:strong_rand_bytes(32)),
        <<"channel-id">> => hb_util:encode(crypto:strong_rand_bytes(32)),
        <<"timestamp">> => <<"1794815736">>
    },
    ID = Sign("root", Base#{
        <<"type">> => <<"video">>, <<"content-type">> => <<"video/mp4">>,
        <<"channel-name">> => <<"unverifiedirisprofile">>,
        <<"media">> => <<"video">>, <<"nsfw">> => <<"0">>,
        <<"title">> => <<"winteririsoriginal">>, <<"tags">> => <<"[\"irischeck\"]">>
    }),
    Common = Base#{<<"type">> => <<"upload">>, <<"revision-of">> => ID},
    V1 = Sign("edit", Common#{
        <<"nsfw">> => <<"0">>,
        <<"title">> => <<"winteririsedited">>, <<"state">> => <<"active">>,
        <<"revision">> => <<"1">>, <<"previous-version">> => ID, <<"operation">> => <<"edit">>
    }),
    Sign("delete", Common#{
        <<"revision">> => <<"2">>, <<"previous-version">> => V1,
        <<"operation">> => <<"delete">>, <<"state">> => <<"deleted">>
    }),
    Sign("other", #{<<"claim-name">> => <<"ignoredclaimword">>,
        <<"title">> => <<"ignoredtitleword">>, <<"schema">> => <<"odysee-comment@1.0">>}).
