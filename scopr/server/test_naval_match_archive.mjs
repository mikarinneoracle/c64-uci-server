import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { ACTION, COMMAND, MAGIC, NavalBomberTurns, PHASE, STATUS, TYPE } from './naval_battle.mjs';
import { createNavalMatchArchive } from './naval_match_archive.mjs';
import { NavalTeletype } from './naval_teletype.mjs';

function placeIn(battle, side, type, sector) {
  const slots = new Set(battle.slots);
  assert.equal(battle.place(side, type), STATUS.OK);
  const unit = battle.slots.find(candidate => candidate && !slots.has(candidate));
  Object.assign(unit, battle.unitStation(side, type, unit.lane, sector), { sector });
  return unit;
}

async function savedMatch(t) {
  const directory = await mkdtemp(join(tmpdir(), 'scopr-match-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return {
    archive: createNavalMatchArchive(directory),
    async read() {
      for (let attempt = 0; attempt < 100; attempt++) {
        const paths = (await readdir(directory)).filter(path => path.endsWith('.json'));
        if (paths.length) {
          assert.equal(paths.length, 1);
          const data = JSON.parse(await readFile(join(directory, paths[0]), 'utf8'));
          assert.equal(paths[0], data.matchId + '.json');
          return data;
        }
        await delay(10);
      }
      assert.fail('No finished match in the queue');
    },
    directory,
  };
}

test('PRG archives a match before the report, with the SIM decision and the winning shot', async t => {
  const queue = await savedMatch(t);
  let now = 0;
  const battle = new NavalBomberTurns({ winLimit: 1, clock: () => now, archive: queue.archive });
  const send = (command, argument = 0, operation = 0) => battle.answer(
    Buffer.from([MAGIC, battle.version, command, argument, operation, 0, 0, 0]),
  );
  assert.equal(send(COMMAND.START, 0)[2], STATUS.OK);
  for (let frame = 0; battle.phase !== PHASE.PLAYER && frame < 500; frame++) {
    now += 20;
    send(COMMAND.POLL);
  }
  assert.equal(battle.phase, PHASE.PLAYER);
  assert.deepEqual(await readdir(queue.directory), []);
  const guard = battle.slots.find(unit => unit?.side === 1 && unit.type === TYPE.DRONE);
  assert.ok(guard, 'SIM still opens with a drone');
  guard.interceptSpent = true;
  const bomber = placeIn(battle, 0, TYPE.BOMBER, 2);
  assert.equal(send(COMMAND.ACTION, 12, ACTION.ENGAGE)[2], STATUS.INVALID);
  assert.equal(send(COMMAND.ACTION, bomber.slot, ACTION.HQ_STRIKE)[2], STATUS.OK);
  for (let frame = 0; battle.phase !== PHASE.PLAYER && frame < 500; frame++) {
    now += 20;
    send(COMMAND.POLL);
  }

  const match = await queue.read();
  assert.equal(match.client, 'PRG');
  assert.equal(match.mode, 'DEFEND');
  assert.equal(match.result, 'WIN');
  assert.match(match.engineRevision, /^[a-f0-9]{64}$/);
  assert.deepEqual(match.final.hits, [1, 0]);
  assert.equal(match.orderCount, 2);
  assert.deepEqual(match.orders.map(order => order.side), ['SIM', 'PLAYER']);
  assert.equal(match.orders[0].report, 'DEPLOY_DRONE');
  assert.equal(match.orders[0].before.units.length, 1);
  assert.equal(match.orders[1].action, 'HQ_STRIKE');
  assert.ok(match.orders[1].events.some(({ event }) => event === 'BOMBER_HQ_IMPACT'));
  assert.deepEqual(match.final.scoringShots[0], { sector: 3, visibleAtLaunch: true, method: 'BOMBER' });
  assert.equal(send(COMMAND.MATCH_REPORT)[2], STATUS.OK);
  assert.equal(send(COMMAND.MATCH_REPORT)[2], STATUS.OK);
  assert.equal((await queue.read()).matchId, match.matchId);
});

test('BASIC archives the finishing command and preserves which SUBs the SIM could see', async t => {
  const queue = await savedMatch(t);
  const match = new NavalTeletype({ archive: queue.archive });
  match.start('ATTACK');
  const { battle } = match;
  battle.hits[0] = battle.winLimit - 1;
  placeIn(battle, 0, TYPE.SUB, 1);
  const lines = match.command('HQ S');
  assert.ok(lines.some(line => line.includes('YOU WIN')));
  const saved = await queue.read();
  assert.equal(saved.client, 'BASIC');
  assert.equal(saved.mode, 'ATTACK');
  assert.equal(saved.orderCount, 1);
  const [order] = saved.orders;
  assert.equal(order.action, 'MISSILE');
  const sub = order.before.units.find(unit => unit.type === TYPE.SUB);
  assert.equal(sub.sector, 2);
  assert.equal(sub.visibleToSim, false);
  assert.deepEqual(saved.final.scoringShots[0], { sector: 2, visibleAtLaunch: false, method: 'SUB' });
  match.command('REPORT');
  assert.equal((await queue.read()).matchId, saved.matchId);
});
