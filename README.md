# C64U networking sys lib for BASIC (UCI)

Two-way BASIC V2 networking via `SYS` on the Commodore 64 Ultimate and Ultimate-II+, with CRC verification built into the network library. The single-file Python 3 backend returns your message with a UTC timestamp and a server-wide hit counter.

Download the ready-to-run disk image (`c64-uci-demo.d64`) and the standalone library (`net-lib.prg`) from [C64 UCI Server on itch.io](https://ninja1970fin.itch.io/c64-uci-server). The [BASIC demo](examples/demo.bas) and [Python reference server](examples/server.py) are in the examples folder.

![C64 BASIC demo sending messages and receiving timestamped replies](demo.png)

## SCOPR NAVAL-AIR

[Explore the SCOPR community source release](scopr/) for the C64 Ultimate.
It includes the BASIC V2 client, the server and game engine, and the player guides.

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

## Hangman and Mastermind

The BASIC V2 sources are [Hangman](examples/hangman.bas) and
[Mastermind](examples/mastermind.bas). Both clients work as-is with the public
test server at `129.146.30.108:19832`, which runs the version in
[game_server.py](examples/game_server.py). Enable UCI, put the BASIC program
and the library on the same disk (the clients load it as `NET-LIB.PRG` from
drive 8), run the program, and enter `NEW` to start a game.

### Run on your LAN

1. On a computer on the same LAN as your C64, run the game server with Python 3:

   ```sh
   python3 examples/game_server.py --host 0.0.0.0
   ```

2. In each BASIC client you want to run locally, change `h$` on line 200 to
   the computer's LAN IP address. Keep `pt=19832`, or set it to the same port
   you pass to the server with `--port`. Allow that TCP port through the
   computer's firewall if needed.

## Bonus Challenge: Build Your Own BASIC Game Client

The games update for the public test server (`129.146.30.108:19832`) adds two stateful mini-games so you can practice writing your own BASIC V2 game client on top of `net-lib.prg`.

- **Start a new game:** `<GAME>:NEW`. The server creates a random session ID and returns it in the first field.
- **Send a guess:** `<SESSION_ID>:<GAME>:<INPUT>`
- **Reply format:** `<SESSION_ID>:<GAME>:<INPUT>:<OUTPUT>`

### 1. `HANGMAN` (English words, 6 tries)

- **Start:** `HANGMAN:NEW` → `9F02B4:HANGMAN:NEW:______:6`. The English word has 5–8 letters.
- **Guess a letter:** `9F02B4:HANGMAN:A` → `9F02B4:HANGMAN:A:BA_A_A:5` is an example of a reply partway through a game. A new wrong guess costs one try. Repeated letters leave the board and tries as they were.
- **Finish:** The reply reveals the word with `:WIN` or `:LOSE`, for example `9F02B4:HANGMAN:N:BANANA:WIN`.

### 2. `MASTERMIND` (4-digit secret, 10 tries)

- **Start:** `MASTERMIND:NEW` → `71AB33:MASTERMIND:NEW:****:10`. The secret has four distinct digits and may start with zero.
- **Guess 4 digits:** `71AB33:MASTERMIND:1234` → `71AB33:MASTERMIND:1234:*-+-:9`. Each symbol rates the corresponding digit in the guess. `+` is the right digit in the right spot, `-` is the right digit in another spot, and `*` is an unmatched digit. An exact match consumes that digit before misplaced matches are scored.
- **Finish:** A win returns `++++:WIN`. A loss reveals the secret, for example `71AB33:MASTERMIND:9999:5312:LOSE`.

### Session and framing rules

- Store the 6-character hexadecimal ID from the first reply in a BASIC string and reuse it across TCP connections. Keep it private since it identifies your game. Each `<GAME>:NEW` starts a separate game with a fresh ID. The server trims and uppercases each field.
- Sessions expire after 30 minutes idle. The server holds up to 1,024 sessions. The reply limit is 60 ASCII characters. Use the same length byte and CRC-8/SMBUS framing as the echo demo. A payload without a colon still receives the normal echo reply.
- Invalid requests receive `ERR:FORMAT`, `ERR:GAME` or `ERR:INPUT`. A valid request can receive `<SESSION_ID>:<GAME>:<INPUT>:ERR:<CODE>`. Send `<GAME>:NEW` after `MISSING` or `ENDED`. A full server replies `ERR:FULL` to a new-game request.
- Existing clients can still send `<SESSION_ID>:<GAME>:NEW` to start or reset a game under a chosen ID. Use `<GAME>:NEW` to let the server allocate the ID.
