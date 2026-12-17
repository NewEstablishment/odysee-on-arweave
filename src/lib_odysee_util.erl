%%% @doc Shared helpers for Odysee devices: fixed-length hex validation.
-module(lib_odysee_util).
-export([valid_hex/2]).

%% @doc `Bin' is a binary of `2*ByteLen' hex characters decoding to exactly
%% `ByteLen' bytes.
valid_hex(Bin, ByteLen) when is_binary(Bin), byte_size(Bin) == ByteLen * 2 ->
    try binary:decode_hex(Bin) of
        Decoded -> byte_size(Decoded) == ByteLen
    catch
        _:_ -> false
    end;
valid_hex(_Bin, _ByteLen) ->
    false.
