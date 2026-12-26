# Completed match archive

SCOPR can record completed NAVAL-AIR v6 matches from the graphical PRG
and BASIC V2. Recording is opt-in. The server queues a match when its
winning or drawing result resolves, including when the player leaves
before opening the match report. Abandoned and replaced matches do not
enter the archive.

Each record has a random match UUID, client, mode, protocol version,
engine source fingerprint, final score, interceptions and unit losses.
The ordered replay contains the command or SIM plan, outcome events and
the state before and after each order. The SIM's before-state is captured
when it chooses its plan. Unit records indicate which side could see
the unit. Both sides' data use the same coordinates, with S1 on the
player's side and S3 on the SIM's side. Side numbers 0 and 1 designate
the player and SIM. Unit types 0 through 4 are JET, BOMBER, DRONE, SUB
and CARRIER. For very long matches the replay keeps the first 1,000
orders and records the count of omitted orders. Match records contain
no network addresses, player names, pairing codes or session tokens.

## Set up Oracle storage

1. Run [scopr-matches.sql](../server/sql/scopr-matches.sql) as the target
   schema owner in Oracle Database 19c or later. The table stores one
   match per row. The replay CLOB is queryable JSON.
2. Set `SCOPR_MATCH_ARCHIVE_DIR` to a writable persistent directory shared
   by the game process and importer. Set the same directory for the
   BASIC launcher and graphical server if both are running.
3. Install `oracledb` in the importer's Python environment and configure
   the connection with `SCOPR_MATCH_DB_DSN`, `SCOPR_MATCH_DB_USER` and
   `SCOPR_MATCH_DB_PASSWORD`. If using a wallet, set
   `SCOPR_MATCH_DB_WALLET_DIR` and `SCOPR_MATCH_DB_WALLET_PASSWORD`.
   Use the schema that owns `SCOPR_MATCHES`.
4. Run `python3 scopr/server/scopr_match_import.py` as a separate worker
   for a self-hosted server. Add `--once` to drain the queue once. The
   SCOPR production container can start the worker when these settings
   are supplied.

The game publishes queue files atomically. The importer removes a file
only after a committed insert or a duplicate primary-key response.
Pending files remain available for retry during database outages.
The game does not wait for Oracle. Keep the queue on persistent storage
and give both processes access to that directory.

[scopr-players.sql](../server/sql/scopr-players.sql) is the independent
schema used for optional remembered-player tracking in the private
SCOPR deployment. It is included for reference and is not required by
the match archive or the public BASIC server.

## Example match statistics

```sql
SELECT player_mode, client_kind, engine_revision, match_result,
       COUNT(*) AS matches
FROM scopr_matches
GROUP BY player_mode, client_kind, engine_revision, match_result;
```

To examine one match order by order, query the replay with
`JSON_TABLE` and substitute its anonymized match UUID for `:match_id`.

```sql
SELECT o.order_no, o.acting_side, o.command_name, o.action_name, o.sim_report
FROM scopr_matches m,
     JSON_TABLE(m.replay_json, '$.orders[*]' COLUMNS (
       order_no NUMBER PATH '$.number',
       acting_side VARCHAR2(6) PATH '$.side',
       command_name VARCHAR2(20) PATH '$.command',
       action_name VARCHAR2(20) PATH '$.action',
       sim_report VARCHAR2(30) PATH '$.report'
     )) o
WHERE m.match_id = :match_id
ORDER BY o.order_no;
```
