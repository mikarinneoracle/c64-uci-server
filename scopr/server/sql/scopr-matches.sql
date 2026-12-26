-- Run as the table owner on Oracle Database 19c or later.
-- The game and importer never execute DDL.
CREATE TABLE scopr_matches (
  match_id          VARCHAR2(36 CHAR) NOT NULL,
  started_at        TIMESTAMP(3) WITH TIME ZONE NOT NULL,
  completed_at      TIMESTAMP(3) WITH TIME ZONE NOT NULL,
  client_kind       VARCHAR2(5 CHAR) NOT NULL,
  player_mode       VARCHAR2(6 CHAR) NOT NULL,
  engine_revision   VARCHAR2(64 CHAR) NOT NULL,
  protocol_version  NUMBER(3) NOT NULL,
  match_result      VARCHAR2(4 CHAR) NOT NULL,
  player_hq_hits    NUMBER(3) NOT NULL,
  sim_hq_hits       NUMBER(3) NOT NULL,
  hq_win_limit      NUMBER(1) NOT NULL,
  order_count       NUMBER(10) NOT NULL,
  replay_json       CLOB NOT NULL,
  CONSTRAINT scopr_matches_pk PRIMARY KEY (match_id),
  CONSTRAINT scopr_matches_client_ck CHECK (client_kind IN ('PRG', 'BASIC')),
  CONSTRAINT scopr_matches_mode_ck CHECK (player_mode IN ('ATTACK', 'DEFEND')),
  CONSTRAINT scopr_matches_result_ck CHECK (match_result IN ('WIN', 'LOSS', 'DRAW')),
  CONSTRAINT scopr_matches_score_ck CHECK (
    player_hq_hits >= 0 AND sim_hq_hits >= 0 AND hq_win_limit BETWEEN 1 AND 9
  ),
  CONSTRAINT scopr_matches_orders_ck CHECK (order_count >= 0),
  CONSTRAINT scopr_matches_json_ck CHECK (replay_json IS JSON)
);

CREATE INDEX scopr_matches_completed_ix ON scopr_matches (completed_at);
