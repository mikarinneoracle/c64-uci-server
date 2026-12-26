import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

const MAX_RECORDED_ORDERS = 1000;

const sectorNumber = sector => sector === undefined || sector === null ? null : sector + 1;

export function matchState(battle) {
  return {
    hits: [...battle.hits],
    jetReserve: [...battle.jetReserve],
    droneReserve: [...battle.droneReserve],
    scans: battle.scans.map(sectorNumber),
    units: battle.slots.filter(Boolean).map(unit => ({
      slot: unit.slot,
      side: unit.side,
      type: unit.type,
      sector: sectorNumber(unit.sector),
      launchSector: sectorNumber(unit.launchSector),
      x: unit.x,
      y: unit.y,
      damaged: Boolean(unit.damaged),
      hqSpent: Boolean(unit.fired || unit.hqSpent),
      interceptSpent: Boolean(unit.interceptSpent),
      visibleToPlayer: battle.visibleTo(unit, 0),
      visibleToSim: battle.visibleTo(unit, 1),
    })),
  };
}

export class NavalMatchHistory {
  constructor(archive, client, mode, version, winLimit) {
    this.archive = archive;
    this.orders = [];
    this.count = 0;
    this.match = {
      formatVersion: 1,
      matchId: randomUUID(),
      startedAt: new Date().toISOString(),
      client,
      mode,
      protocolVersion: version,
      engineRevision: archive.engineRevision,
      winLimit,
      orders: this.orders,
    };
  }

  order(entry, run, recordRejected = false) {
    if (this.finished) return run();
    const recorded = this.orders.length < MAX_RECORDED_ORDERS;
    this.current = recorded ? { ...entry, events: [] } : undefined;
    const status = run();
    if (status !== 0 && !recordRejected) {
      this.current = undefined;
      return status;
    }
    this.count++;
    if (recorded) {
      this.current.number = this.count;
      this.current.status = status;
      this.orders.push(this.current);
    }
    return status;
  }

  event(event, battleTime) {
    this.current?.events.push({ event, battleTime });
  }

  endOrder(battle, retainedTurn) {
    if (!this.current) return;
    this.current.after = matchState(battle);
    this.current.retainedTurn = retainedTurn;
    this.current = undefined;
  }

  finish(battle, result) {
    if (this.finished) return;
    this.finished = true;
    const record = {
      ...this.match,
      completedAt: new Date().toISOString(),
      result,
      orderCount: this.count,
      omittedOrders: this.count - this.orders.length,
      final: {
        ...matchState(battle),
        completedTurns: [...battle.completedTurns],
        interceptions: [...battle.interceptions],
        unitLosses: battle.unitLosses.map(losses => [...losses]),
        scoringShots: battle.lastScoringShot.map(shot => shot ? {
          sector: sectorNumber(shot.launchSector),
          visibleAtLaunch: shot.visibleAtLaunch,
          method: shot.method === 1 ? 'BOMBER' : 'SUB',
        } : null),
      },
    };
    void Promise.resolve().then(() => this.archive.save(record)).catch(error => {
      console.error('SCOPR match archive write failed', error.code ?? error.name);
    });
  }
}

export function createNavalMatchArchive(directory = process.env.SCOPR_MATCH_ARCHIVE_DIR) {
  if (!directory) return undefined;
  const engineRevision = createHash('sha256')
    .update(readFileSync(new URL('./naval_battle.mjs', import.meta.url))).digest('hex');
  return {
    engineRevision,
    async save(record) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const temporary = join(directory, `.${record.matchId}.tmp`);
      const file = await open(temporary, 'wx', 0o600);
      try {
        try {
          await file.writeFile(JSON.stringify(record));
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(temporary, join(directory, `${record.matchId}.json`));
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
    },
  };
}
