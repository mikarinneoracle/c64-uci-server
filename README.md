# c64-uci-server

Two-way BASIC V2 networking via `SYS` on the Commodore 64 Ultimate and Ultimate-II+, with CRC verification built into the network library. The single-file Python 3 backend returns your message with a UTC timestamp and a server-wide hit counter.

Download the ready-to-run disk image (`c64-uci-demo.d64`) and the standalone library (`net-lib.prg`) from [C64 UCI Server on itch.io](https://ninja1970fin.itch.io/c64-uci-server). The [BASIC demo](examples/demo.bas) and [Python reference server](examples/server.py) are in the examples folder.

![C64 BASIC demo sending messages and receiving timestamped replies](demo.png)

## Quick start

1. On the Ultimate, enable the Ultimate Command Interface and connect the machine to the network. Download `c64-uci-demo.d64` from itch.io and mount it in drive 8.
2. Enter `LOAD"DEMO.BAS",8` and then `RUN`. The demo loads its machine-code library automatically.
3. Type a message and press Return. The demo connects to the public test server at `129.146.30.108:19832`. An empty message sends `HELLO FROM C64`. Enter `QUIT` to exit.

For your own server, run `python3 examples/server.py --host 0.0.0.0` on your LAN and set `h$` on line 200 of [examples/demo.bas](examples/demo.bas) to that computer's address. The default TCP port is `19832`. Change it with `--port` and set `pt` to match. To rebuild the demo disk, tokenize the BASIC source with `petcat -w2` and use `c1541` to write it as `DEMO.BAS`. Copy the standalone library from itch.io to the disk as `NET-LIB`.

The wire format is `[payload length][payload][CRC]`. CRC-8/SMBUS covers the length and payload (polynomial `0x07`, initial value and final XOR `0x00`, without reflection). The server accepts frames up to 128 bytes including framing, limits each source IP to 10 frames per second, and returns at most 60 characters.

Use `--log-file /path/to/app.log` to write rotating UTC logs with aggregate request counts.

## Memory map and SYS entry points

The library occupies `$C000–$CFFF`. Set the host and port before connecting.

| BASIC call or address | Use |
| --- | --- |
| `SYS 49152` / `$C000` | Initialize the network driver |
| `SYS 49155` / `$C003` | Open the TCP connection |
| `SYS 49158` / `$C006` | Close the connection |
| `SYS 49161` / `$C009` | Send the payload |
| `SYS 49164` / `$C00C` | Poll for a complete reply |
| `51714` / `$CA02` | Protocol selector. Set to 0 for framed TCP |
| `51715–51716` / `$CA03–$CA04` | Port low byte, then high byte |
| `51719`, `51728` / `$CA07`, `$CA10` | Host length and start of the host buffer |
| `51717`, `51968` / `$CA05`, `$CB00` | Send length and start of the send buffer |
| `51718`, `52224` / `$CA06`, `$CC00` | Reply length and start of the receive buffer |
| `51712` / `$CA00` | 0 = success, 1 = no complete reply, 128 = bad CRC, 129 = networking error |
