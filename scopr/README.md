# SCOPR NAVAL-AIR for BASIC V2

SCOPR is a turn-based naval strategy game for the Commodore 64 Ultimate.
This example contains the BASIC client, a Python TCP server and the shared
Node.js game engine.

Download the graphical PRG, the BASIC disk image and the PDF player guides
from [SCOPR NAVAL-AIR on itch.io](https://ninja1970fin.itch.io/scopr-naval-air).

![SCOPR NAVAL-AIR community source release cover](assets/scopr-naval-air-cover.png)

The player guides cover both the BASIC V2 client and the separate graphical
edition. The current graphical build goes by `scopr.prg`.

- [NAVAL-AIR rules](docs/naval-air-rules.md)
- [Player's guide (English)](docs/scopr-player-guide-en.pdf)
- [Pelaajan opas (suomi)](docs/scopr-player-guide-fi.pdf)

## Quick start on the public server

1. Enable the Ultimate Command Interface (UCI) on your network-connected C64
   Ultimate. Mount `scopr-term.d64` in drive 8.
2. Enter `LOAD"SCOPR-TERM",8` and then `RUN`. The client uses the public SCOPR
   address on TCP port 19832.
3. Enter the six-digit code at [the C64U pairing page](https://score.superjetgame.com/play)
   and select **VERIFY C64**. Return to the game when the browser confirms it.

`RUN` starts an ATTACK game. Enter `NEW DEFEND` at `CMD?` to start as the
defender. `HELP` lists the commands and shows the build UUID.

## Self-host on a trusted LAN

Install Python 3.10 or later and Node.js (the `node` command must be on your
PATH). Run this command from the repository root:

```sh
python3 scopr/server/scopr_server.py --host 0.0.0.0 --no-pairing
```

The default listening port is 19832. Use `--port` to change it and
`--log-file` to write rotating logs. Without `--host`, the server listens on
loopback. Set `H$` and `P` on line 14 of [the BASIC source](c64/scopr-term.bas)
to your host's LAN IP and listening port. Rebuild the disk or edit line 14
on the C64 after loading it. The client detects LAN mode and opens the game
after `RUN` without a browser. Keep this unpaired service on your trusted LAN.

The server also accepts `SCOPR_REQUIRE_PAIRING=true` or `false`.
`--require-pairing` and `--no-pairing` override that setting. Required mode
uses a Unix socket configured through `SCOPR_BASIC_PAIRING_SOCKET` to reach
a separately configured browser verifier. The LAN server needs only its
Python listener and Node.js game worker.

## Build the disk and edit the client

Install `petcat` and `c1541`. Download the Ultimate-compatible `net-lib.prg`
from [the C64 UCI Server release on itch.io](https://ninja1970fin.itch.io/c64-uci-server).
From the repository root, run the following command using the downloaded file:

```sh
make -C scopr disk NET_LIB=/absolute/path/to/net-lib.prg
```

The output is `scopr/build/scopr-term.d64`. It includes `SCOPR-TERM` and
`NET-LIB.PRG`. If needed, pass tool paths via `PETCAT` and `C1541`.

Edit numbered BASIC lines directly on the C64 or edit the `.bas` file with
a text editor. The build tokenizes the source with `petcat`. Use `LIST 5`
after loading the program to see its build UUID.

To show an optional update hint, set `naval.latest_basic_uuid` in the JSON
file selected by `SCOPR_CONFIG_PATH` before starting the server. Set it to the
build UUID of your current distribution. Older or unidentified builds get
one hint when a match starts and can continue playing.

## How the code fits together

```text
BASIC client on the C64 -> Python TCP server -> Node.js command handler -> game engine
```

- [`c64/scopr-term.bas`](c64/scopr-term.bas) reads orders and draws the PETSCII
  radar, contacts and game log on the C64.
- [`server/scopr_server.py`](server/scopr_server.py) handles TCP framing and
  game sessions. [`server/scopr.py`](server/scopr.py) starts the Node.js worker
  and passes commands and replies between it and Python.
- [`server/naval_teletype.mjs`](server/naval_teletype.mjs) interprets BASIC
  commands and formats the radar data, messages and reports. Start here to
  add a command or change its response.
- [`server/naval_battle.mjs`](server/naval_battle.mjs) runs the shared game
  rules, including turn order, combat, contact visibility and SIM tactics.
  Both the BASIC client and the graphical PRG use this engine. Start here to
  change how the SIM plays.
- [`server/naval_pairing.mjs`](server/naval_pairing.mjs) manages the optional
  browser pairing codes and verification.

The engine still runs in Node.js when browser pairing is disabled, so the LAN
server needs both Python and Node.js.

## Optional match archive

See [completed match archive](docs/match-archive.md) for recording completed
matches and importing them into Oracle.

## Contributing

Bug fixes, SIM tactics, BASIC improvements and documentation updates are welcome.

1. Fork [`mikarinneoracle/c64-uci-server`](https://github.com/mikarinneoracle/c64-uci-server) on GitHub.
2. Clone your fork and create a branch. Replace `YOUR-USERNAME` with your GitHub username.

   ```sh
   git clone https://github.com/YOUR-USERNAME/c64-uci-server.git
   cd c64-uci-server
   git switch -c my-scopr-change
   ```

3. Make and test your change locally. For gameplay changes, try the relevant
   commands in a LAN game using the setup above. For BASIC changes, rebuild
   the disk image and try it on a C64 Ultimate if you have one available.
4. Commit the changed source or documentation files and push your branch to your fork.

   ```sh
   git push -u origin my-scopr-change
   ```

5. Open a pull request from your fork's branch into
   `mikarinneoracle/c64-uci-server:main`. Describe what changed and how you
   tested it. If you fixed a bug, include the commands or steps that reproduce it.
