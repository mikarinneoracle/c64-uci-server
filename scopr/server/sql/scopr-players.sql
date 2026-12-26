-- SCOPR remembered-player migration.
--
-- Run this manually as the SCOPR schema owner in Database Actions / SQL
-- Worksheet. The TCP service never executes DDL. The blocks are deliberately
-- rerunnable: ORA-00955 means a previous run already created that object.

DECLARE
  name_already_used EXCEPTION;
  PRAGMA EXCEPTION_INIT(name_already_used, -955);
BEGIN
  EXECUTE IMMEDIATE q'[
    CREATE TABLE scopr_players (
      player_name   VARCHAR2(20 CHAR) NOT NULL,
      first_seen_at TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
      last_seen_at  TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
      login_count   NUMBER(10) DEFAULT 1 NOT NULL,
      CONSTRAINT scopr_players_pk PRIMARY KEY (player_name),
      CONSTRAINT scopr_players_login_count_ck CHECK (login_count >= 1)
    )
  ]';
EXCEPTION
  WHEN name_already_used THEN NULL;
END;
/

-- Supports maintenance/reporting in most-recent-login order. Player lookup
-- itself uses the primary key and is atomic with player_store.py's
-- insert/update logic.
DECLARE
  name_already_used EXCEPTION;
  PRAGMA EXCEPTION_INIT(name_already_used, -955);
BEGIN
  EXECUTE IMMEDIATE q'[
    CREATE INDEX scopr_players_last_seen_ix
      ON scopr_players (last_seen_at DESC)
  ]';
EXCEPTION
  WHEN name_already_used THEN NULL;
END;
/
