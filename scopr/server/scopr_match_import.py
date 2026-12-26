#!/usr/bin/env python3
"""Import SCOPR's completed-match queue into Oracle Database."""

import argparse
import json
import logging
import os
import time
from pathlib import Path

LOG = logging.getLogger("scopr.match_import")
POLL_SECONDS = 5
INSERT_MATCH = """
    INSERT INTO scopr_matches (
      match_id, started_at, completed_at, client_kind, player_mode,
      engine_revision, protocol_version, match_result, player_hq_hits,
      sim_hq_hits, hq_win_limit, order_count, replay_json
    ) VALUES (
      :match_id, TO_UTC_TIMESTAMP_TZ(:started_at), TO_UTC_TIMESTAMP_TZ(:completed_at),
      :client_kind, :player_mode, :engine_revision, :protocol_version, :match_result,
      :player_hq_hits, :sim_hq_hits, :hq_win_limit, :order_count, :replay_json
    )
"""


def connect_options(env):
    options = {
        "user": env["SCOPR_MATCH_DB_USER"],
        "password": env["SCOPR_MATCH_DB_PASSWORD"],
        "dsn": env["SCOPR_MATCH_DB_DSN"],
        "tcp_connect_timeout": 5,
    }
    if wallet := env.get("SCOPR_MATCH_DB_WALLET_DIR"):
        options.update(config_dir=wallet, wallet_location=wallet,
                       wallet_password=env["SCOPR_MATCH_DB_WALLET_PASSWORD"])
    return options


def match_bindings(path):
    raw = path.read_text(encoding="utf-8")
    match = json.loads(raw)
    if match["formatVersion"] != 1 or match["matchId"] != path.stem:
        raise ValueError("Unsupported or mismatched match record")
    player_hits, sim_hits = match["final"]["hits"]
    return {
        "match_id": match["matchId"],
        "started_at": match["startedAt"],
        "completed_at": match["completedAt"],
        "client_kind": match["client"],
        "player_mode": match["mode"],
        "engine_revision": match["engineRevision"],
        "protocol_version": match["protocolVersion"],
        "match_result": match["result"],
        "player_hq_hits": player_hits,
        "sim_hq_hits": sim_hits,
        "hq_win_limit": match["winLimit"],
        "order_count": match["orderCount"],
        "replay_json": raw,
    }


def import_pending(directory, driver, options):
    paths = sorted(directory.glob("*.json"))
    if not paths:
        return 0
    imported = 0
    with driver.connect(**options) as connection:
        connection.call_timeout = 5_000
        with connection.cursor() as cursor:
            cursor.setinputsizes(replay_json=driver.DB_TYPE_CLOB)
            for path in paths:
                try:
                    bindings = match_bindings(path)
                except FileNotFoundError:
                    continue
                except (KeyError, ValueError, TypeError):
                    path.rename(path.with_suffix(".invalid"))
                    LOG.warning("Moved an invalid SCOPR match record to .invalid")
                    continue
                try:
                    cursor.execute(INSERT_MATCH, bindings)
                except driver.IntegrityError as error:
                    if error.args[0].code != 1:
                        raise
                    # A previous attempt committed this match before queue cleanup.
                    connection.rollback()
                else:
                    connection.commit()
                path.unlink(missing_ok=True)
                imported += 1
    return imported


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--once", action="store_true", help="Drain the current queue once and exit")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    try:
        directory = Path(os.environ["SCOPR_MATCH_ARCHIVE_DIR"])
        options = connect_options(os.environ)
    except KeyError as error:
        parser.error(f"Set {error.args[0]}")
    try:
        import oracledb
    except ImportError:
        parser.error("Install python-oracledb with python3 -m pip install oracledb")

    previous_error = None
    while True:
        try:
            if count := import_pending(directory, oracledb, options):
                LOG.info("Imported %d completed SCOPR matches", count)
            previous_error = None
        except (oracledb.Error, OSError) as error:
            info = error.args[0] if error.args else None
            reason = getattr(info, "full_code", None) or type(error).__name__
            if reason != previous_error:
                LOG.warning("SCOPR match import pending (%s)", reason)
                previous_error = reason
            if args.once:
                return 1
        if args.once:
            return 0
        time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    raise SystemExit(main())
