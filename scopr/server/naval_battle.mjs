import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { createNavalMatchArchive, matchState, NavalMatchHistory } from './naval_match_archive.mjs';
import {
  createBasicPairingSocket, createPairingVerifier, loadNavalPairingConfig, NavalPairing, pairingCRC, pairingFrame,
  PAIR_COMMAND, PAIR_MAGIC, PAIR_OVERHEAD_BYTES, PAIR_STATUS, PAIR_TOKEN_BYTES, PAIR_VERSION,
} from './naval_pairing.mjs';

export const MAGIC = 0x4e;
export const VERSION = 2;
export const TURN_VERSION = 3;
export const SCORE_VERSION = 4;
export const COMBAT_VERSION = 5;
export const BOMBER_VERSION = 6;
export const REQUEST_BYTES = 8;
export const REPLY_BYTES = 62;
export const TURN_REPLY_BYTES = 64;
export const SCORE_REPLY_BYTES = 67;
export const COMBAT_REPLY_BYTES = 69;
export const BOMBER_REPLY_BYTES = 73;
export const DEFAULT_WIN_LIMIT = 3;
export const JET_RESERVE = 6;
const JET_REFILL_TURNS = 5;
export const DRONE_RESERVE = 6;
export const DEFAULT_PORT = 19836;
export const COMMAND = Object.freeze({ START: 0, LAUNCH: 2, POLL: 3, ACTION: 4, PASS: 5, SCAN: 6, MATCH_REPORT: 7 });
export const STATUS = Object.freeze({ OK: 0, INVALID: 1, DENIED: 2, BUSY: 3, NO_SESSION: 4, FULL: 5, VERSION: 6 });
export const TYPE = Object.freeze({ JET: 0, BOMBER: 1, DRONE: 2, SUB: 3, CARRIER: 4 });
export const ACTION = Object.freeze({
  ADVANCE: 0, FALLBACK: 1, ENGAGE: 5, LAUNCH_JET: 6, MISSILE: 7, TORPEDO: 8, STRIKE: 9,
  HQ_STRIKE: 10,
});
export const RESULT = Object.freeze({ PLAYING: 0, WIN: 1, LOSS: 2, DRAW: 3 });
export const HQ_METHOD = Object.freeze({ SUB: 0, BOMBER: 1 });
export const EVENT = Object.freeze({
  NONE: 0, LAUNCHED: 1, FALLBACK: 2, MOVING: 3, ENGAGING: 4, JET_WON: 5,
  JET_LOST: 6, BOTH_JETS_GONE: 7, MISSILE_LAUNCHED: 8, MISSILE_INTERCEPTED: 9, MISSILE_IMPACT: 10,
  REVEAL: 11, RADAR_SWEEP: 12, CARRIER_DAMAGED: 13, CARRIER_SUNK: 14, BOMBER_STRIKE: 15, SUB_SUNK: 16,
  FLANKING_WIN: 17, FLANKING_LOSS: 18, SUB_RELOADED: 19,
  ENGAGING_JET: 20, ENGAGING_BOMBER: 21, ENGAGING_DRONE: 22,
  BOMBER_DAMAGED: 23, BOMBER_HQ_APPROACH: 24, BOMBER_RELOADED: 25, BOMBER_HQ_IMPACT: 26,
  BOMBER_DOWN: 27, MISSILE_INTERCEPTED_DRONE_LOST: 28, CARRIER_REPAIRED: 29,
});
const codeNames = codes => Object.fromEntries(Object.entries(codes).map(([name, code]) => [code, name]));
const EVENT_NAMES = codeNames(EVENT);
const COMMAND_NAMES = codeNames(COMMAND);
const ACTION_NAMES = codeNames(ACTION);
const RESULT_NAMES = codeNames(RESULT);
const PLAYER_ENGAGEMENT_EVENTS = [EVENT.ENGAGING_JET, EVENT.ENGAGING_BOMBER, EVENT.ENGAGING_DRONE];
export const PHASE = Object.freeze({ PLAYER: 0, PLAYER_CHAIN: 1, SIM_REPORT: 2, SIM_CHAIN: 3 });
export const REPORT = Object.freeze({
  HOLD: 1, SCRAMBLE_JET: 2, DRONE_SCAN: 3, ENGAGE_BOMBER: 4, LAUNCH_JET: 5, ENGAGE_AIR: 6,
  ADVANCE_CARRIER: 7, DEPLOY_UNIT: 8, LAUNCH_SUB: 9, FIRE_MISSILE: 10, DEPLOY_DRONE: 11, FALLBACK: 12,
  FIRE_TORPEDO: 13, SCAN: 14, BOMBER_STRIKE: 15, BOMBER_HQ_STRIKE: 16,
});
const REPORT_NAMES = codeNames(REPORT);
export const ADVICE = Object.freeze({
  DEFAULT: 1, SUB_EXPOSED: 2, BOMBER_UNESCORTED: 3, USE_ENGAGE: 4, JET_INTERCEPT: 5,
  DRONE_INTERCEPT: 5, SUB_ADVANCE: 6, SUB_FIRE: 7, CARRIER_LAUNCH: 8, SUB_SUSPECTED: 9, BOMBER_HQ: 10,
  BOMBER_ADVANCE: 11,
});
export const TURN_SWEEP_MS = 820;
export const SIM_REPORT_MS = 1500;
export const SECTOR_SPLITS = Object.freeze([112, 192]);
export const RADAR_SWEEP_MS = 3200;
export const ENGAGE_DURATION_MS = 2500;
export const PATROL_RETURN_MS = 640;
export const MISSILE_INTERCEPT_MS = 640;
export const JET_LAUNCH_MS = 640;
export const MISSILE_FLIGHT_MS = 3600;
export const FORWARD_MISSILE_MS = 2200;
export const TORPEDO_FLIGHT_MS = 1500;
export const BOMBER_APPROACH_MS = 2000;

const PLAYER = 0;
const OPPONENT = 1;
const SLOTS = 12;
const NO_CONTACT = 0xff;
const WIDTH = 320;
const HEIGHT = 160;
const MIDDLE = 1;
const LAST_SECTOR = 2;
const VALID_ACTIONS = new Set([ACTION.ADVANCE, ACTION.FALLBACK, ACTION.ENGAGE, ACTION.LAUNCH_JET, ACTION.MISSILE]);
const AIR_SLOTS = [[0, 1, 2, 3], [4, 5, 6, 7]];
const SEA_SLOTS = [[8, 9], [10, 11]];
const REPORTED_LOSS_TYPES = [TYPE.JET, TYPE.DRONE, TYPE.SUB, TYPE.CARRIER, TYPE.BOMBER];
const HEADQUARTERS = [{ x: 43, y: 71 }, { x: 257, y: 69 }];
const AIR_SECTOR_X = [74, 140, 234];
const AIR_LANES_Y = [42, 56, 70, 84];
const SEA_SECTOR_X = [[98, 134, 192], [106, 146, 193]];
const SEA_LANES_Y = [[90, 102], [90, 102], [70, 89]];
// Side, slot, and sector order. Even four occupied naval slots have distinct
// patrol positions, including the narrow Atlantic water east of the divider.
const SCORED_SEA_STATIONS = [
  [[[98, 84], [132, 85], [192, 50]], [[98, 114], [134, 112], [192, 89]]],
  [[[106, 99], [157, 105], [193, 70]], [[106, 129], [159, 149], [193, 152]]],
];
const SCORED_AIR_LANES_Y = [26, 39, 52, 65];
// Bounding box of the chart-checked naval waypoints and straight routes.
// Only those routes are navigable, not the whole rectangle.
export const SEA_BOUNDS = Object.freeze({ xMin: 98, xMax: 193, yMin: 70, yMax: 102 });
const AI_FIRST_DELAY = 1700;
const AI_INTERVAL = 2450;

function limit(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function homeSector(side) {
  return side === PLAYER ? 0 : LAST_SECTOR;
}

function forwardSector(side) {
  return homeSector(1 - side);
}

function moveDestination(unit, advancing) {
  const direction = unit.side === PLAYER ? 1 : -1;
  const next = unit.sector + (advancing ? direction : -direction);
  if (next < 0 || next > LAST_SECTOR) return null;
  if (advancing && unit.type === TYPE.JET && Math.abs(next - unit.launchSector) > 1) return null;
  return next;
}

function reportByte(type, sector) {
  return (type << 2) | sector;
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function isNaval(type) {
  return type >= TYPE.SUB;
}

function station(side, type, lane, sector) {
  if (isNaval(type)) return { x: SEA_SECTOR_X[side][sector], y: SEA_LANES_Y[sector][lane] };
  const approach = side === PLAYER ? -1 : 1;
  return { x: AIR_SECTOR_X[sector] + approach * (12 + 5 * type), y: AIR_LANES_Y[lane] };
}

function at(route, now) {
  const ratio = limit((now - route.start) / (route.end - route.start), 0, 1);
  return {
    x: route.from.x + (route.to.x - route.from.x) * ratio,
    y: route.from.y + (route.to.y - route.from.y) * ratio,
  };
}

function position(unit, now) {
  return unit.motion ? at(unit.motion, now) : unit;
}

function writePosition(data, offset, point) {
  const x = limit(Math.round(point.x), 0, WIDTH - 1);
  data[offset] = x & 255;
  data[offset + 1] = x >> 8;
  data[offset + 2] = limit(Math.round(point.y), 0, HEIGHT - 1);
}

export class NavalBattle {
  get version() { return VERSION; }
  get missileDefenderType() { return TYPE.JET; }

  startingCarrierSide() { return PLAYER; }

  constructor({ clock = () => performance.now(), random = Math.random } = {}) {
    this.clock = clock;
    this.random = random;
    this.reset(null);
  }

  reset(mode) {
    this.mode = mode;
    this.slots = Array(SLOTS).fill(null);
    this.fights = [];
    this.missiles = [null, null];
    this.result = RESULT.PLAYING;
    this.event = EVENT.NONE;
    this.eventSequence = 0;
    this.nextReaction = Infinity;
    if (mode !== null) this.place(this.startingCarrierSide(mode), TYPE.CARRIER, { silent: true });
  }

  emit(event) {
    this.event = event;
    this.eventSequence = (this.eventSequence + 1) & 255;
  }

  unitStation(side, type, lane, sector) {
    return station(side, type, lane, sector);
  }

  place(side, type, { carrier, now, silent = false } = {}) {
    const available = isNaval(type) ? SEA_SLOTS[side] : AIR_SLOTS[side];
    const lane = available.findIndex(slot => !this.slots[slot]);
    if (lane < 0) return STATUS.BUSY;

    const sector = carrier?.sector ?? homeSector(side);
    const { x, y } = this.unitStation(side, type, lane, sector);
    const slot = available[lane];
    const unit = {
      slot, side, type, lane, sector, x: carrier?.x ?? x, y, west: side === OPPONENT,
      launchSector: sector, motion: null, engaged: false, fired: false,
    };
    this.slots[slot] = unit;
    if (carrier && now !== undefined && this.go(unit, x, y, now, JET_LAUNCH_MS)) {
      unit.motion.to.west = side === OPPONENT;
    }
    if (!silent) this.emit(EVENT.LAUNCHED);
    return STATUS.OK;
  }

  go(unit, x, y, now, duration, sector = unit.sector) {
    if (unit.x === x && unit.y === y) return false;
    unit.motion = { from: { x: unit.x, y: unit.y }, to: { x, y, sector }, start: now, end: now + duration };
    if (unit.x !== x) unit.west = x < unit.x;
    return true;
  }

  moveOrder(unit, action, now) {
    const home = homeSector(unit.side);
    const advancing = action === ACTION.ADVANCE;
    if (!advancing && unit.sector === home) {
      this.slots[unit.slot] = null;
      this.emit(EVENT.FALLBACK);
      return STATUS.OK;
    }

    // The carrier extends offensive range. A jet can always fall back home.
    const next = moveDestination(unit, advancing);
    if (next === null) return STATUS.DENIED;

    const { x, y } = this.unitStation(unit.side, unit.type, unit.lane, next);
    const duration = isNaval(unit.type) ? RADAR_SWEEP_MS : RADAR_SWEEP_MS / 2;
    if (!this.go(unit, x, y, now, duration, next)) return STATUS.DENIED;
    this.emit(EVENT.MOVING);
    return STATUS.OK;
  }

  visibleTo(unit, viewer) {
    if (unit.side === viewer) return true;
    const hasDrone = side => this.slots.some(contact => contact?.side === side
      && contact.type === TYPE.DRONE && contact.sector === unit.sector);
    if (unit.type === TYPE.SUB) return hasDrone(viewer);
    if (unit.type === TYPE.BOMBER) return !hasDrone(unit.side);
    return true;
  }

  engagementPriority(target) {
    return target.type === TYPE.JET ? 0 : 1;
  }

  engageTarget(unit) {
    if (unit?.type !== TYPE.JET || unit.motion || unit.engaged || unit.intercepting) return undefined;
    const candidates = this.slots.filter(target => target && target.side !== unit.side
      && !isNaval(target.type) && target.sector === unit.sector
      && !target.motion && !target.engaged && !target.intercepting && this.visibleTo(target, unit.side));
    candidates.sort((a, b) => this.engagementPriority(a) - this.engagementPriority(b)
      || distance(unit, a) - distance(unit, b));
    return candidates[0];
  }

  engage(unit, now) {
    const target = this.engageTarget(unit);
    if (!target) return STATUS.DENIED;

    const flanking = this.isFlankingEngagement(unit, target);
    const participants = [unit, target];
    const formation = participants.map(({ x, y, west }) => ({ x, y, west }));
    const flight = ENGAGE_DURATION_MS - 400;
    const offset = unit.x <= target.x ? 3 : -3;
    if (target.type === TYPE.JET) {
      const midpointX = (unit.x + target.x) / 2;
      const midpointY = (unit.y + target.y) / 2;
      this.go(unit, midpointX - offset, midpointY, now, flight);
      this.go(target, midpointX + offset, midpointY, now, flight);
    } else {
      this.go(unit, target.x - offset, target.y, now, flight);
    }
    unit.engaged = target.engaged = true;
    this.fights.push({ participants, formation, flanking, end: now + ENGAGE_DURATION_MS });
    this.emit(this.engagementEvent(unit, target));
    return STATUS.OK;
  }

  engagementEvent() {
    return EVENT.ENGAGING;
  }

  isFlankingEngagement() {
    return false;
  }

  missileDuration(unit) {
    return unit?.sector === MIDDLE ? MISSILE_FLIGHT_MS : 0;
  }

  fireMissile(unit, now) {
    const duration = this.missileDuration(unit);
    if (unit.type !== TYPE.SUB || unit.fired || !duration) return STATUS.DENIED;
    if (this.missiles[unit.side]) return STATUS.BUSY;
    this.missiles[unit.side] = {
      from: { x: unit.x, y: unit.y }, to: HEADQUARTERS[1 - unit.side],
      start: now, end: now + duration, checkedAt: now,
    };
    unit.fired = true;
    this.emit(EVENT.MISSILE_LAUNCHED);
    return STATUS.OK;
  }

  giveOrder(side, slot, action, now) {
    const unit = this.slots[slot];
    if (!unit || unit.side !== side) return STATUS.DENIED;
    if (unit.engaged || unit.motion || unit.intercepting) return STATUS.BUSY;
    return this.executeOrder(unit, action, now);
  }

  canLaunchJet(carrier) {
    return carrier?.type === TYPE.CARRIER;
  }

  executeOrder(unit, action, now) {
    if (action === ACTION.ADVANCE || action === ACTION.FALLBACK) return this.moveOrder(unit, action, now);
    if (action === ACTION.ENGAGE) return this.engage(unit, now);
    if (action === ACTION.LAUNCH_JET) {
      return this.canLaunchJet(unit) ? this.place(unit.side, TYPE.JET, { carrier: unit, now }) : STATUS.DENIED;
    }
    if (action === ACTION.MISSILE) return this.fireMissile(unit, now);
    return STATUS.INVALID;
  }

  destroyUnit(unit) {
    if (this.slots[unit.slot] !== unit) return false;
    this.slots[unit.slot] = null;
    return true;
  }

  resolveEngagementLoss(unit) {
    this.destroyUnit(unit);
    return EVENT.NONE;
  }

  returnToPatrol(unit, origin, now) {
    unit.engaged = false;
    if (this.go(unit, origin.x, origin.y, now, PATROL_RETURN_MS)) unit.motion.to.west = origin.west;
    else unit.west = origin.west;
  }

  onEngagementResolved(_initiator, _target, _winner) {}

  resolveFights(now) {
    this.fights = this.fights.filter(fight => {
      if (fight.end > now) return true;

      const { participants, formation } = fight;
      const [initiator, target] = participants;
      let winner = initiator.side;
      if (target.type === TYPE.JET) {
        const roll = this.random();
        if (fight.flanking) winner = roll < 0.8 ? initiator.side : target.side;
        else winner = roll < 0.4 ? PLAYER : roll < 0.8 ? OPPONENT : null;
      }
      let lossEvent = EVENT.NONE;
      for (let index = 0; index < participants.length; index++) {
        const unit = participants[index];
        if (unit.side !== winner) {
          const event = this.resolveEngagementLoss(unit);
          if (event !== EVENT.NONE) lossEvent = event;
          if (this.slots[unit.slot] !== unit) continue;
        }
        this.returnToPatrol(unit, formation[index], now);
      }
      this.onEngagementResolved(initiator, target, winner);
      if (lossEvent !== EVENT.NONE) this.emit(lossEvent);
      else if (fight.flanking) this.emit(winner === PLAYER ? EVENT.FLANKING_WIN : EVENT.FLANKING_LOSS);
      else this.emit(winner === null ? EVENT.BOTH_JETS_GONE : winner === PLAYER ? EVENT.JET_WON : EVENT.JET_LOST);
      return false;
    });
  }

  canInterceptHQ(unit) {
    return unit?.type === this.missileDefenderType && !unit.engaged && !unit.intercepting && !unit.interceptSpent;
  }

  interceptMissile(side, shot, now) {
    const end = Math.min(now, shot.end);
    const crossingTime = x => shot.start + (x - shot.from.x) / (shot.to.x - shot.from.x) * (shot.end - shot.start);
    const pathLeft = Math.min(shot.from.x, shot.to.x);
    const pathRight = Math.max(shot.from.x, shot.to.x);
    let interceptor;
    let firstContact = Infinity;
    for (const unit of this.slots) {
      if (!this.canInterceptHQ(unit) || unit.side === side) continue;
      const sector = unit.motion?.to.sector ?? unit.sector;
      const left = SECTOR_SPLITS[sector - 1] ?? 0;
      const right = SECTOR_SPLITS[sector] ?? WIDTH;
      // The exact eastern divider belongs to the sector on its right.
      if (pathLeft >= right || pathRight < left) continue;
      const lowEdge = crossingTime(left);
      const highEdge = crossingTime(right);
      const availableAt = unit.motion?.end ?? shot.checkedAt;
      const contact = Math.max(shot.checkedAt, availableAt, Math.min(lowEdge, highEdge));
      if (contact <= Math.min(end, Math.max(lowEdge, highEdge)) && contact < firstContact) {
        interceptor = unit;
        firstContact = contact;
      }
    }
    shot.checkedAt = end;
    if (!interceptor) return;

    // Interception is decided in-sector. Continue drawing the mark until
    // it reaches the committed defender's patrol position.
    const { x, y } = position(interceptor, now);
    interceptor.intercepting = true;
    this.missiles[side] = {
      from: at(shot, firstContact), to: { x, y }, start: now, end: now + MISSILE_INTERCEPT_MS, interceptor,
    };
  }

  finishInterception(unit, shot) {
    unit.intercepting = false;
    return EVENT.MISSILE_INTERCEPTED;
  }

  applyImpacts(impacts) {
    if (impacts.length === 2 && impacts[0].at === impacts[1].at) this.result = RESULT.DRAW;
    else {
      impacts.sort((a, b) => a.at - b.at);
      this.result = impacts[0].side === PLAYER ? RESULT.WIN : RESULT.LOSS;
    }
    this.missiles.fill(null);
    return impacts[0];
  }

  finishBomberHQStrike() {
    return undefined;
  }

  resolveMissiles(now) {
    const impacts = [];
    for (const [side, shot] of this.missiles.entries()) {
      if (!shot) continue;
      if (shot.torpedoTarget) {
        if (now >= shot.end) this.resolveTorpedo(side, shot);
        continue;
      }
      if (shot.interceptor) {
        if (now >= shot.end) {
          const event = this.finishInterception(shot.interceptor, shot) ?? EVENT.MISSILE_INTERCEPTED;
          this.missiles[side] = null;
          this.emit(event);
        }
        continue;
      }
      this.interceptMissile(side, shot, now);
      if (this.missiles[side] === shot && now >= shot.end) impacts.push({ side, at: shot.end, shot });
    }
    const bombing = this.finishBomberHQStrike(now);
    if (bombing) impacts.push(bombing);
    if (impacts.length === 0) return;
    const impact = this.applyImpacts(impacts);
    this.emit(impact.shot.method === HQ_METHOD.BOMBER ? EVENT.BOMBER_HQ_IMPACT : EVENT.MISSILE_IMPACT);
  }

  reaction(now) {
    this.nextReaction = now + AI_INTERVAL;
    const home = homeSector(OPPONENT);
    const forces = this.slots.filter(unit => unit?.side === OPPONENT);
    const playerJets = this.slots.some(unit => unit?.side === PLAYER && unit.type === TYPE.JET);
    const jets = forces.filter(unit => unit.type === TYPE.JET);
    const carrier = forces.find(unit => unit.type === TYPE.CARRIER);
    const scout = forces.find(unit => unit.type === TYPE.DRONE);
    const sub = forces.find(unit => unit.type === TYPE.SUB);
    const order = (unit, action) => unit && this.giveOrder(OPPONENT, unit.slot, action, now) === STATUS.OK;

    if (jets.some(jet => order(jet, ACTION.ENGAGE))) return;
    if (!scout && this.place(OPPONENT, TYPE.DRONE) === STATUS.OK) return;
    if (!carrier && this.place(OPPONENT, TYPE.CARRIER) === STATUS.OK) return;
    if (jets.length === 0 && (playerJets || this.missiles[PLAYER]) && order(carrier, ACTION.LAUNCH_JET)) return;
    if (scout?.sector === home && order(scout, ACTION.ADVANCE)) return;
    if (carrier?.sector === home && order(carrier, ACTION.ADVANCE)) return;
    if (jets.length === 0 && order(carrier, ACTION.LAUNCH_JET)) return;
    if (!sub && this.place(OPPONENT, TYPE.SUB) === STATUS.OK) return;
    if (sub?.fired && !this.missiles[OPPONENT] && order(sub, ACTION.FALLBACK)) return;
    if (sub?.sector === home && order(sub, ACTION.ADVANCE)) return;
    if (order(sub, ACTION.MISSILE)) return;
    if (jets.some(jet => order(jet, ACTION.ADVANCE))) return;
    if (!forces.some(unit => unit.type === TYPE.BOMBER)) this.place(OPPONENT, TYPE.BOMBER);
  }

  tickWorld(now) {
    this.resolveMissiles(now);
    if (this.result !== RESULT.PLAYING) return;
    for (const unit of this.slots) {
      if (unit?.motion && unit.motion.end <= now) this.finishMotion(unit);
    }
    this.resolveFights(now);
  }

  finishMotion(unit) {
    Object.assign(unit, unit.motion.to);
    unit.motion = null;
  }

  tick(now) {
    if (this.mode === null || this.result !== RESULT.PLAYING) return;
    const previousEvent = this.eventSequence;
    this.tickWorld(now);
    // Let the client see a fight or interception before the next AI order.
    if (this.result === RESULT.PLAYING && this.eventSequence === previousEvent && now >= this.nextReaction) {
      this.reaction(now);
    }
  }

  validAction(operation) {
    return VALID_ACTIONS.has(operation);
  }

  playerOrder(command, argument, operation, now) {
    if (command === COMMAND.LAUNCH && operation === 0 && argument <= TYPE.CARRIER) {
      return argument === TYPE.JET ? STATUS.DENIED : this.place(PLAYER, argument);
    }
    if (command === COMMAND.ACTION && argument < SLOTS && this.validAction(operation)) {
      return this.giveOrder(PLAYER, argument, operation, now);
    }
    return STATUS.INVALID;
  }

  answer(request) {
    const now = this.clock();
    if (request.length !== REQUEST_BYTES || request[0] !== MAGIC) return this.reply(STATUS.INVALID, now);
    if (request[1] !== VERSION) return this.reply(STATUS.VERSION, now);
    const [, , command, argument, operation, reserved, reserved2, reserved3] = request;
    if (reserved || reserved2 || reserved3) return this.reply(STATUS.INVALID, now);

    if (command === COMMAND.START) {
      if (argument > 1 || operation) return this.reply(STATUS.INVALID, now);
      this.reset(argument);
      return this.reply(STATUS.OK, now);
    }
    if (this.mode === null) return this.reply(STATUS.NO_SESSION, now);
    this.tick(now);
    if (command === COMMAND.POLL) {
      return this.reply(argument || operation ? STATUS.INVALID : STATUS.OK, now);
    }
    if (this.result !== RESULT.PLAYING) return this.reply(STATUS.DENIED, now);

    const status = this.playerOrder(command, argument, operation, now);
    if (status === STATUS.OK && this.nextReaction === Infinity) this.nextReaction = now + AI_FIRST_DELAY;
    return this.reply(status, now);
  }

  reply(status, now = this.clock()) {
    const data = Buffer.alloc(REPLY_BYTES);
    data.set([MAGIC, VERSION, status, this.mode ?? 0, this.result, this.event, this.eventSequence]);
    if (this.result === RESULT.PLAYING) {
      for (const slot of AIR_SLOTS[PLAYER]) {
        if (this.engageTarget(this.slots[slot])) data[7] |= 1 << slot;
      }
    }
    for (const [side, missile] of this.missiles.entries()) {
      const offset = 8 + side * 3;
      if (missile) writePosition(data, offset, at(missile, now));
      else data[offset + 1] = NO_CONTACT;
    }
    for (const [slot, unit] of this.slots.entries()) {
      const offset = 14 + slot * 4;
      if (!unit || !this.visibleTo(unit, PLAYER)) {
        data[offset] = NO_CONTACT;
        continue;
      }
      data[offset] = unit.type | (unit.west ? 0x10 : 0) | (unit.engaged ? 0x20 : 0)
        | (unit.interceptSpent || unit.damaged ? 0x40 : 0);
      writePosition(data, offset + 1, position(unit, now));
    }
    return data;
  }
}

export class NavalTurns extends NavalBattle {
  get version() { return TURN_VERSION; }

  reset(mode) {
    super.reset(mode);
    this.phase = PHASE.PLAYER;
    this.battleTime = 0;
    this.deadline = null;
    this.simPlan = null;
    this.retainsTurn = false;
  }

  playerAdvice() {
    const own = this.slots.filter(unit => unit?.side === PLAYER);
    const exposed = own.find(unit => unit.type === TYPE.SUB && this.visibleTo(unit, OPPONENT));
    if (exposed) return reportByte(ADVICE.SUB_EXPOSED, exposed.sector);
    const threat = this.slots.find(unit => unit?.side === OPPONENT && unit.type === TYPE.SUB
      && this.missileDuration(unit) && !unit.fired && this.visibleTo(unit, PLAYER));
    if (threat) {
      const code = this.missileDefenderType === TYPE.DRONE ? ADVICE.DRONE_INTERCEPT : ADVICE.JET_INTERCEPT;
      return reportByte(code, threat.sector);
    }
    const readyJet = own.find(unit => this.engageTarget(unit));
    if (readyJet) return reportByte(ADVICE.USE_ENGAGE, readyJet.sector);
    const bomber = own.find(unit => unit.type === TYPE.BOMBER && this.visibleTo(unit, OPPONENT)
      && this.slots.some(contact => contact?.side === OPPONENT && contact.type === TYPE.JET
        && contact.sector === unit.sector));
    if (bomber) return reportByte(ADVICE.BOMBER_UNESCORTED, bomber.sector);
    const sub = own.find(unit => unit.type === TYPE.SUB && !unit.fired);
    if (this.shouldAdviseSubMissile(sub)) return reportByte(ADVICE.SUB_FIRE, sub.sector);
    if (sub?.sector === homeSector(PLAYER)) return reportByte(ADVICE.SUB_ADVANCE, MIDDLE);
    return reportByte(ADVICE.DEFAULT, homeSector(PLAYER));
  }

  shouldAdviseSubMissile(sub) {
    return Boolean(this.missileDuration(sub));
  }

  canDeployOpponentDrone() {
    return true;
  }

  opponentPatrolBlocked(_sector) {
    return false;
  }

  keepOpponentHomeDrone() {
    return false;
  }

  planOpponent() {
    const home = homeSector(OPPONENT);
    const forces = this.slots.filter(unit => unit?.side === OPPONENT);
    const jets = forces.filter(unit => unit.type === TYPE.JET);
    const carriers = forces.filter(unit => unit.type === TYPE.CARRIER);
    const carrier = carriers.find(unit => this.canLaunchJet(unit)) ?? carriers[0];
    const drones = forces.filter(unit => unit.type === TYPE.DRONE && !unit.interceptSpent);
    const homeDrones = drones.filter(unit => unit.sector === home);
    const keepHomeDrone = this.keepOpponentHomeDrone();
    const scout = keepHomeDrone ? homeDrones[1] : drones[0];
    const sub = forces.find(unit => unit.type === TYPE.SUB);
    const visibleAircraft = this.slots.some(unit => unit?.side === PLAYER && !isNaval(unit.type)
      && this.visibleTo(unit, OPPONENT));
    const roomForAir = AIR_SLOTS[OPPONENT].some(index => !this.slots[index]);
    const roomForSea = SEA_SLOTS[OPPONENT].some(index => !this.slots[index]);
    const order = (type, unit, action, sector = unit.sector) => ({ type, sector, slot: unit.slot, action });
    const deploy = (type, unitType) => ({ type, sector: home, unitType });

    for (const jet of jets) {
      const target = this.engageTarget(jet);
      if (target) {
        const type = target.type === TYPE.BOMBER ? REPORT.ENGAGE_BOMBER : REPORT.ENGAGE_AIR;
        return order(type, jet, ACTION.ENGAGE, target.sector);
      }
    }
    const middleBlocked = this.opponentPatrolBlocked(MIDDLE);
    const needsDrone = keepHomeDrone ? !homeDrones.length : !scout;
    if (needsDrone && !this.opponentPatrolBlocked(home)) {
      if (roomForAir && this.canDeployOpponentDrone()) return deploy(REPORT.DEPLOY_DRONE, TYPE.DRONE);
      if (keepHomeDrone) {
        const patrol = drones.find(unit => unit.sector === MIDDLE);
        if (patrol) return order(REPORT.FALLBACK, patrol, ACTION.FALLBACK, home);
      }
    }
    if (!carrier && roomForSea) return deploy(REPORT.DEPLOY_UNIT, TYPE.CARRIER);
    if (!jets.length && this.canLaunchJet(carrier) && roomForAir && visibleAircraft) {
      return order(REPORT.LAUNCH_JET, carrier, ACTION.LAUNCH_JET);
    }
    if (scout?.sector === home && !middleBlocked) {
      return order(REPORT.DRONE_SCAN, scout, ACTION.ADVANCE, MIDDLE);
    }
    const homeJet = jets.find(unit => unit.sector === home && moveDestination(unit, true) !== null);
    if (carrier?.sector === home && !(middleBlocked && homeJet)) {
      return order(REPORT.ADVANCE_CARRIER, carrier, ACTION.ADVANCE, MIDDLE);
    }
    if (!jets.length && this.canLaunchJet(carrier) && roomForAir) return order(REPORT.LAUNCH_JET, carrier, ACTION.LAUNCH_JET);
    if (homeJet) return order(REPORT.SCRAMBLE_JET, homeJet, ACTION.ADVANCE, MIDDLE);
    if (!sub && roomForSea) return deploy(REPORT.LAUNCH_SUB, TYPE.SUB);
    if (sub?.fired) return order(REPORT.FALLBACK, sub, ACTION.FALLBACK, moveDestination(sub, false) ?? home);
    if (sub?.sector === home) return order(REPORT.DEPLOY_UNIT, sub, ACTION.ADVANCE, MIDDLE);
    if (this.missileDuration(sub)) return order(REPORT.FIRE_MISSILE, sub, ACTION.MISSILE, homeSector(PLAYER));
    const advancingJet = jets.find(unit => moveDestination(unit, true) !== null);
    if (advancingJet) {
      return order(REPORT.SCRAMBLE_JET, advancingJet, ACTION.ADVANCE, moveDestination(advancingJet, true));
    }
    if (!forces.some(unit => unit.type === TYPE.BOMBER) && roomForAir) return deploy(REPORT.DEPLOY_UNIT, TYPE.BOMBER);
    const spentScout = forces.find(unit => unit.type === TYPE.DRONE && unit.interceptSpent);
    if (spentScout) {
      return order(REPORT.FALLBACK, spentScout, ACTION.FALLBACK, moveDestination(spentScout, false) ?? home);
    }
    return { type: REPORT.HOLD, sector: home };
  }

  stealthContacts() {
    const contacts = new Map();
    for (const unit of this.slots) {
      if (unit?.side === OPPONENT && (unit.type === TYPE.SUB || unit.type === TYPE.BOMBER)) {
        contacts.set(unit, this.visibleTo(unit, PLAYER));
      }
    }
    return contacts;
  }

  beginChain(phase, now, contacts) {
    this.phase = phase;
    this.deadline = null;
    this.chainStart = now;
    this.chainBattleStart = this.battleTime;
    this.contacts = contacts;
    this.pendingReveal = false;
  }

  applyOpponentPlan(plan) {
    if (plan.unitType !== undefined) return this.place(OPPONENT, plan.unitType);
    if (plan.slot !== undefined) return this.giveOrder(OPPONENT, plan.slot, plan.action, this.battleTime);
    return STATUS.OK;
  }

  hasPendingAction() {
    return this.fights.length > 0 || this.missiles.some(Boolean) || this.slots.some(unit => unit?.motion);
  }

  tickTurn(now) {
    if (this.phase === PHASE.PLAYER) return;
    if (this.phase === PHASE.SIM_REPORT) {
      if (now < this.deadline) return;
      const plan = this.simPlan;
      this.retainsTurn = false;
      this.beginChain(PHASE.SIM_CHAIN, now, this.stealthContacts());
      this.applyOpponentPlan(plan);
      return;
    }
    if (this.deadline !== null) {
      if (now < this.deadline) return;
      const simActsNext = this.phase === PHASE.PLAYER_CHAIN ? !this.retainsTurn : this.retainsTurn;
      if (this.result === RESULT.PLAYING && simActsNext) {
        this.phase = PHASE.SIM_REPORT;
        this.simPlan = this.planOpponent();
        this.deadline = now + SIM_REPORT_MS;
      } else {
        this.phase = PHASE.PLAYER;
        this.deadline = null;
        this.simPlan = null;
      }
      return;
    }

    const previousEvent = this.eventSequence;
    this.battleTime = this.chainBattleStart + (now - this.chainStart);
    if (this.result === RESULT.PLAYING) this.tickWorld(this.battleTime);
    const visible = this.stealthContacts();
    for (const [unit, revealed] of visible) {
      const before = this.contacts.get(unit);
      if (revealed && (before === false || (before === undefined && unit.type === TYPE.SUB))) {
        this.pendingReveal = true;
      }
    }
    this.contacts = visible;

    // Let each change occupy a snapshot before sending the sweep event.
    if (this.eventSequence !== previousEvent) return;
    if (this.pendingReveal) {
      this.pendingReveal = false;
      this.emit(EVENT.REVEAL);
      return;
    }
    if (this.result === RESULT.PLAYING && this.hasPendingAction()) return;
    this.deadline = now + TURN_SWEEP_MS;
    this.emit(EVENT.RADAR_SWEEP);
  }

  turnOrder(command, argument, operation) {
    if (command === COMMAND.PASS) return argument || operation ? STATUS.INVALID : STATUS.OK;
    return this.playerOrder(command, argument, operation, this.battleTime);
  }

  answer(request) {
    if (request.length !== REQUEST_BYTES || request[0] !== MAGIC) return this.reply(STATUS.INVALID);
    if (request[1] !== this.version) return this.reply(STATUS.VERSION);
    const [, , command, argument, operation, reserved, reserved2, reserved3] = request;
    if (reserved || reserved2 || reserved3) return this.reply(STATUS.INVALID);

    if (command === COMMAND.START) {
      if (argument > 1 || operation) return this.reply(STATUS.INVALID);
      this.reset(argument);
      return this.reply(STATUS.OK);
    }
    if (this.mode === null) return this.reply(STATUS.NO_SESSION);
    const now = this.clock();
    if (command === COMMAND.POLL) {
      if (argument || operation) return this.reply(STATUS.INVALID);
      this.tickTurn(now);
      return this.reply(STATUS.OK);
    }
    if (this.result !== RESULT.PLAYING) return this.reply(STATUS.DENIED);
    if (this.phase !== PHASE.PLAYER) return this.reply(STATUS.BUSY);

    const contacts = this.stealthContacts();
    this.retainsTurn = false;
    const status = this.turnOrder(command, argument, operation);
    if (status === STATUS.OK) this.beginChain(PHASE.PLAYER_CHAIN, now, contacts);
    return this.reply(status);
  }

  reply(status) {
    const data = Buffer.alloc(TURN_REPLY_BYTES);
    super.reply(status, this.battleTime).copy(data);
    data[1] = this.version;
    data[62] = this.phase;
    if (this.phase === PHASE.SIM_REPORT) {
      data[63] = reportByte(this.simPlan.type, this.simPlan.sector);
    } else if (this.phase === PHASE.PLAYER && this.mode !== null && this.result === RESULT.PLAYING) {
      data[63] = this.playerAdvice();
    }
    if (this.phase !== PHASE.PLAYER) data[4] = RESULT.PLAYING;
    return data;
  }
}

export class NavalScoreTurns extends NavalTurns {
  get version() { return SCORE_VERSION; }
  get missileDefenderType() { return TYPE.DRONE; }

  constructor({ winLimit = DEFAULT_WIN_LIMIT, ...options } = {}) {
    super(options);
    if (!validWinLimit(winLimit)) throw new RangeError('NAVAL-AIR win limit must be an integer from 1 to 9');
    this.winLimit = winLimit;
  }

  reset(mode) {
    super.reset(mode);
    this.hits = [0, 0];
  }

  unitStation(side, type, lane, sector) {
    if (isNaval(type)) {
      const [x, y] = SCORED_SEA_STATIONS[side][lane][sector];
      return { x, y };
    }
    const point = super.unitStation(side, type, lane, sector);
    if (side === PLAYER && sector === LAST_SECTOR) point.x += 4;
    point.y = SCORED_AIR_LANES_Y[lane];
    return point;
  }

  finishInterception(unit, shot) {
    const event = super.finishInterception(unit, shot);
    unit.interceptSpent = true;
    return event;
  }

  scoreImpact(side, shot) {
    this.hits[side]++;
    if (this.missiles[side] === shot) this.missiles[side] = null;
  }

  applyImpacts(impacts) {
    impacts.sort((a, b) => a.at - b.at);
    for (const [index, impact] of impacts.entries()) {
      this.scoreImpact(impact.side, impact.shot);
      if (impacts[index + 1]?.at === impact.at) continue;
      const playerWins = this.hits[PLAYER] >= this.winLimit;
      const opponentWins = this.hits[OPPONENT] >= this.winLimit;
      if (!playerWins && !opponentWins) continue;
      this.result = playerWins && opponentWins ? RESULT.DRAW : playerWins ? RESULT.WIN : RESULT.LOSS;
      this.missiles.fill(null);
      return impact;
    }
    return impacts.at(-1);
  }

  reply(status) {
    const data = Buffer.alloc(SCORE_REPLY_BYTES);
    super.reply(status).copy(data);
    data[64] = this.hits[PLAYER];
    data[65] = this.hits[OPPONENT];
    data[66] = this.winLimit;
    return data;
  }
}

export class NavalCombatTurns extends NavalScoreTurns {
  get version() { return COMBAT_VERSION; }

  reset(mode) {
    super.reset(mode);
    this.jetReserve = [JET_RESERVE, JET_RESERVE];
    this.droneReserve = [DRONE_RESERVE, DRONE_RESERVE];
    this.lastSimDrone = null;
    this.scans = [null, null];
    this.bomberStrike = null;
    this.interceptions = [0, 0];
    this.unitLosses = [Array(REPORTED_LOSS_TYPES.length).fill(0), Array(REPORTED_LOSS_TYPES.length).fill(0)];
    this.lastScoringShot = [null, null];
  }

  place(side, type, options) {
    if (type === TYPE.DRONE && this.droneReserve[side] === 0) return STATUS.DENIED;
    const status = super.place(side, type, options);
    if (type === TYPE.DRONE && status === STATUS.OK) this.droneReserve[side]--;
    return status;
  }

  canDeployOpponentDrone() {
    const previous = this.lastSimDrone;
    // A replacement in the same home slot would meet the same interception.
    return this.droneReserve[OPPONENT] > 0 && (!previous || this.slots[previous.slot] === previous);
  }

  isTrackedByScan(unit, viewer) {
    return this.scans[viewer] === unit.sector;
  }

  visibleTo(unit, viewer) {
    if (unit.type === TYPE.SUB && unit.side !== viewer) {
      if (unit.fired) return true;
      if (this.isTrackedByScan(unit, viewer)) return true;
      if (this.bomberStrike?.target === unit && this.bomberStrike.bomber.side === viewer) return true;
      if (unit.sector === homeSector(unit.side)) return false;
    }
    return super.visibleTo(unit, viewer);
  }

  finishMotion(unit) {
    const reload = unit.type === TYPE.SUB && unit.fired && unit.sector === MIDDLE
      && unit.motion.to.sector === homeSector(unit.side);
    super.finishMotion(unit);
    if (reload) {
      unit.fired = false;
      this.emit(EVENT.SUB_RELOADED);
    }
  }

  validAction(operation) {
    return operation === ACTION.TORPEDO || operation === ACTION.STRIKE || super.validAction(operation);
  }

  missileDuration(unit) {
    if (unit && unit.sector === forwardSector(unit.side)) return FORWARD_MISSILE_MS;
    return super.missileDuration(unit);
  }

  fireMissile(unit, now) {
    // A concealed forward-sector shot leaves before its source is exposed.
    const visibleAtLaunch = this.visibleTo(unit, 1 - unit.side);
    const interceptable = unit.sector !== forwardSector(unit.side) || visibleAtLaunch;
    const status = super.fireMissile(unit, now);
    if (status === STATUS.OK) {
      Object.assign(this.missiles[unit.side], { interceptable, launchSector: unit.sector, visibleAtLaunch });
    }
    return status;
  }

  finishInterception(unit, shot) {
    const event = super.finishInterception(unit, shot);
    this.interceptions[unit.side]++;
    return event;
  }

  scoreImpact(side, shot) {
    this.lastScoringShot[side] = shot;
    super.scoreImpact(side, shot);
  }

  destroyUnit(unit) {
    if (!super.destroyUnit(unit)) return false;
    this.unitLosses[unit.side][unit.type]++;
    return true;
  }

  interceptMissile(side, shot, now) {
    if (!shot.interceptable) return;
    const launchSector = shot.launchSector;
    super.interceptMissile(side, shot, now);
    // Base interception replaces the in-flight shot.  Keep the source sector
    // fixed so v6 can distinguish an exposed home launch from a long approach.
    if (this.missiles[side]?.interceptor) this.missiles[side].launchSector = launchSector;
  }

  engagementEvent(initiator, target) {
    return initiator.side === PLAYER ? PLAYER_ENGAGEMENT_EVENTS[target.type] : super.engagementEvent();
  }

  isFlankingEngagement(attacker, target) {
    if (target.type !== TYPE.JET) return false;
    if (this.version === COMBAT_VERSION && attacker.sector === homeSector(target.side)) return true;

    const ready = this.slots.filter(unit => unit?.type === TYPE.JET && unit.sector === attacker.sector
      && !unit.motion && !unit.engaged && !unit.intercepting);
    return ready.filter(unit => unit.side === attacker.side).length >= 2
      && ready.filter(unit => unit.side === target.side).length === 1;
  }

  canLaunchJet(carrier) {
    return super.canLaunchJet(carrier) && carrier.sector !== forwardSector(carrier.side)
      && !carrier.damaged && this.jetReserve[carrier.side] > 0;
  }

  playerAdvice() {
    const advice = super.playerAdvice();
    if ((advice >> 2) !== ADVICE.DEFAULT) return advice;
    const submergedThreat = this.slots.some(unit => unit?.side === OPPONENT && unit.type === TYPE.SUB
      && !unit.fired && this.missileDuration(unit) && !this.visibleTo(unit, PLAYER));
    if (submergedThreat) return reportByte(ADVICE.SUB_SUSPECTED, 0);
    if (AIR_SLOTS[PLAYER].some(slot => !this.slots[slot])
      && SEA_SLOTS[PLAYER].some(slot => {
        const ship = this.slots[slot];
        return ship?.sector === MIDDLE && this.canLaunchJet(ship);
      })) {
      return reportByte(ADVICE.CARRIER_LAUNCH, MIDDLE);
    }
    return advice;
  }

  executeOrder(unit, action, now) {
    if (action === ACTION.TORPEDO) return this.fireTorpedo(unit, now);
    if (action === ACTION.STRIKE) return this.startBomberStrike(unit, now);
    const status = super.executeOrder(unit, action, now);
    if (status !== STATUS.OK) return status;

    if (action === ACTION.LAUNCH_JET) this.jetReserve[unit.side]--;
    if (action === ACTION.FALLBACK && !this.slots[unit.slot]) {
      if (unit.type === TYPE.JET) this.jetReserve[unit.side] = Math.min(JET_RESERVE, this.jetReserve[unit.side] + 1);
      if (unit.type === TYPE.DRONE) this.droneReserve[unit.side]++;
    }
    return status;
  }

  torpedoTarget(unit) {
    if (unit?.type !== TYPE.SUB || unit.motion) return undefined;
    const targets = this.slots.filter(carrier => carrier?.type === TYPE.CARRIER
      && carrier.side !== unit.side && carrier.sector === unit.sector && !carrier.motion
      && this.visibleTo(carrier, unit.side));
    return targets.find(carrier => carrier.damaged) ?? targets[0];
  }

  fireTorpedo(unit, now) {
    const target = this.torpedoTarget(unit);
    if (!target) return STATUS.DENIED;
    if (this.missiles[unit.side]) return STATUS.BUSY;
    this.missiles[unit.side] = {
      from: { x: unit.x, y: unit.y }, to: { x: target.x, y: target.y },
      start: now, end: now + TORPEDO_FLIGHT_MS, torpedoTarget: target,
    };
    return STATUS.OK;
  }

  resolveTorpedo(side, shot) {
    this.missiles[side] = null;
    const target = shot.torpedoTarget;
    if (this.slots[target.slot] !== target) return;
    if (target.damaged) {
      this.destroyUnit(target);
      this.emit(EVENT.CARRIER_SUNK);
      return;
    }
    target.damaged = true;
    this.emit(EVENT.CARRIER_DAMAGED);
  }

  bomberStrikeTarget(bomber) {
    if (bomber?.type !== TYPE.BOMBER || bomber.motion || bomber.engaged || this.bomberStrike) return undefined;
    const targets = this.slots.filter(unit => unit?.type === TYPE.SUB && unit.side !== bomber.side
      && unit.sector === bomber.sector && !unit.motion && this.visibleTo(unit, bomber.side));
    return targets.find(unit => !unit.fired) ?? targets[0];
  }

  startBomberStrike(bomber, now) {
    const target = this.bomberStrikeTarget(bomber);
    if (!target) return STATUS.DENIED;
    const { x, y, west } = bomber;
    this.bomberStrike = { bomber, target, patrol: { x, y, west }, end: now + BOMBER_APPROACH_MS };
    bomber.engaged = true;
    this.go(bomber, target.x, target.y, now, BOMBER_APPROACH_MS);
    this.emit(EVENT.BOMBER_STRIKE);
    return STATUS.OK;
  }

  hasPendingAction() {
    return this.bomberStrike !== null || super.hasPendingAction();
  }

  tickWorld(now) {
    super.tickWorld(now);
    const strike = this.bomberStrike;
    if (this.result !== RESULT.PLAYING || !strike || now < strike.end) return;

    this.bomberStrike = null;
    const { bomber, target, patrol } = strike;
    if (this.destroyUnit(target)) {
      this.emit(EVENT.SUB_SUNK);
    }
    this.returnToPatrol(bomber, patrol, now);
  }

  planOpponent() {
    const forces = this.slots.filter(unit => unit?.side === OPPONENT);
    for (const bomber of forces) {
      const target = this.bomberStrikeTarget(bomber);
      if (target && this.missileDuration(target) && !target.fired) {
        return { type: REPORT.BOMBER_STRIKE, sector: target.sector, slot: bomber.slot, action: ACTION.STRIKE };
      }
    }
    const plan = super.planOpponent();
    if (plan.action === ACTION.ENGAGE) return plan;

    const subs = forces.filter(unit => unit.type === TYPE.SUB);
    const torpedo = subs.map(unit => ({ unit, target: this.torpedoTarget(unit) })).find(({ target }) => target);
    if (torpedo && (torpedo.target.damaged || plan.action !== ACTION.MISSILE)) {
      return { type: REPORT.FIRE_TORPEDO, sector: torpedo.target.sector, slot: torpedo.unit.slot, action: ACTION.TORPEDO };
    }
    if (plan.action === ACTION.MISSILE && this.slots[plan.slot].sector === MIDDLE) {
      const defendsSector = sector => this.slots.some(unit => unit?.side === PLAYER && unit.type === TYPE.DRONE
        && unit.sector === sector && !unit.interceptSpent);
      const forward = forwardSector(OPPONENT);
      if (defendsSector(MIDDLE) && !defendsSector(forward)) {
        return { type: REPORT.DEPLOY_UNIT, sector: forward, slot: plan.slot, action: ACTION.ADVANCE };
      }
    }
    if (plan.type === REPORT.HOLD) {
      const damaged = forces.find(unit => unit.type === TYPE.CARRIER && unit.damaged);
      if (damaged) {
        const sector = moveDestination(damaged, false) ?? homeSector(OPPONENT);
        return { type: REPORT.FALLBACK, sector, slot: damaged.slot, action: ACTION.FALLBACK };
      }
      if (this.scans[OPPONENT] === null) return { type: REPORT.SCAN, sector: homeSector(OPPONENT) };
    }
    return plan;
  }

  applyOpponentPlan(plan) {
    if (plan.type === REPORT.SCAN) {
      this.scanSectors(OPPONENT);
      this.lastSimDrone = null;
      return STATUS.OK;
    }
    const droneSlot = plan.unitType === TYPE.DRONE
      ? AIR_SLOTS[OPPONENT].find(slot => !this.slots[slot])
      : undefined;
    const status = super.applyOpponentPlan(plan);
    if (status === STATUS.OK) {
      this.scans[OPPONENT] = null;
      this.lastSimDrone = droneSlot === undefined ? null : this.slots[droneSlot];
    }
    return status;
  }

  scanSectors(side) {
    this.scans[side] = homeSector(side);
  }

  turnOrder(command, argument, operation) {
    if (command === COMMAND.SCAN) {
      if (argument || operation) return STATUS.INVALID;
      this.scanSectors(PLAYER);
      return STATUS.OK;
    }
    const status = super.turnOrder(command, argument, operation);
    if (status === STATUS.OK) this.scans[PLAYER] = null;
    return status;
  }

  answer(request) {
    if (request.length !== REQUEST_BYTES || request[0] !== MAGIC || request[1] !== this.version
      || request[2] !== COMMAND.MATCH_REPORT) return super.answer(request);
    if (request.subarray(3).some(Boolean)) return this.reply(STATUS.INVALID);
    if (this.mode === null) return this.reply(STATUS.NO_SESSION);
    if (this.result === RESULT.PLAYING) return this.reply(STATUS.DENIED);
    if (this.phase !== PHASE.PLAYER) return this.reply(STATUS.BUSY);
    return this.matchReport();
  }

  matchReport() {
    const data = this.reply(STATUS.OK);
    data.fill(0, 5, 64);
    for (const side of [PLAYER, OPPONENT]) {
      data[14 + side] = Math.min(this.interceptions[side], 255);
      for (const [index, type] of REPORTED_LOSS_TYPES.entries()) {
        data[16 + index * 2 + side] = Math.min(this.unitLosses[side][type], 255);
      }
      const shot = this.lastScoringShot[side];
      data[26 + side] = shot?.launchSector ?? 0xff;
      data[28 + side] = shot?.visibleAtLaunch === undefined ? 0xff : Number(shot.visibleAtLaunch);
    }
    return data;
  }

  reply(status) {
    const data = Buffer.alloc(COMBAT_REPLY_BYTES);
    super.reply(status).copy(data);
    if (this.phase === PHASE.PLAYER && this.result === RESULT.PLAYING) {
      for (const slot of AIR_SLOTS[PLAYER]) {
        if (this.bomberStrikeTarget(this.slots[slot])) data[7] |= 1 << (4 + slot);
      }
    }
    for (const [slot, unit] of this.slots.entries()) {
      const offset = 14 + slot * 4;
      if (unit?.type !== TYPE.SUB || data[offset] === NO_CONTACT) continue;
      if (this.visibleTo(unit, 1 - unit.side)) data[offset] |= 0x20;
      if (unit.fired) data[offset] |= 0x40;
    }
    data[67] = this.jetReserve[PLAYER];
    data[68] = this.jetReserve[OPPONENT];
    return data;
  }
}

export class NavalBomberTurns extends NavalCombatTurns {
  get version() { return BOMBER_VERSION; }

  constructor({ archive, client = 'PRG', ...options } = {}) {
    super(options);
    this.archive = archive;
    this.archiveClient = client;
  }

  // Role assignment is a v6 rule.  Older protocol versions retain NavalBattle's
  // player-side seed regardless of their START mode argument.
  startingCarrierSide(mode) {
    return mode === 0 ? OPPONENT : super.startingCarrierSide(mode);
  }

  reset(mode) {
    super.reset(mode);
    this.bomberHQStrike = null;
    this.lastSimHQOrder = null;
    this.homeDroneLaunchLosses = 0;
    this.completedTurns = [0, 0];
    this.history = mode === null || !this.archive ? undefined : new NavalMatchHistory(
      this.archive, this.archiveClient, mode === 0 ? 'DEFEND' : 'ATTACK', this.version, this.winLimit,
    );
    // DEFEND begins with the regular SIM telegraph and chain, not a synthetic
    // player order.  ATTACK remains player-first through NavalTurns.reset().
    if (mode !== 0) return;
    this.phase = PHASE.SIM_REPORT;
    this.simPlan = this.planOpponent();
    this.deadline = this.clock() + SIM_REPORT_MS;
  }

  engagementPriority(target) {
    return target.type === TYPE.BOMBER ? 2 : super.engagementPriority(target);
  }

  onEngagementResolved(initiator, target, winner) {
    if (this.keepOpponentHomeDrone() && winner === PLAYER && target === this.lastSimDrone
      && target.sector === homeSector(OPPONENT)) {
      this.homeDroneLaunchLosses++;
    }
    const initiatingPhase = initiator.side === PLAYER ? PHASE.PLAYER_CHAIN : PHASE.SIM_CHAIN;
    if (this.phase === initiatingPhase && winner === initiator.side
      && initiator.type === TYPE.JET && target.type === TYPE.JET) {
      this.retainsTurn = true;
    }
  }

  emit(event) {
    super.emit(event);
    this.history?.event(EVENT_NAMES[event], this.battleTime);
  }

  turnOrder(command, argument, operation, now) {
    if (!this.history) return super.turnOrder(command, argument, operation, now);
    return this.history.order({
      side: 'PLAYER',
      command: COMMAND_NAMES[command],
      action: command === COMMAND.ACTION ? ACTION_NAMES[operation] : undefined,
      slot: command === COMMAND.ACTION ? argument : undefined,
      unitType: command === COMMAND.LAUNCH ? argument : undefined,
      before: matchState(this),
    }, () => super.turnOrder(command, argument, operation, now));
  }

  tickTurn(now) {
    const phase = this.phase;
    super.tickTurn(now);
    if (this.result !== RESULT.PLAYING) {
      this.history?.endOrder(this, false);
      this.history?.finish(this, RESULT_NAMES[this.result]);
      return;
    }
    if (phase === this.phase || (phase !== PHASE.PLAYER_CHAIN && phase !== PHASE.SIM_CHAIN)) return;
    if (!this.retainsTurn) {
      const side = phase === PHASE.PLAYER_CHAIN ? PLAYER : OPPONENT;
      this.completedTurns[side]++;
      if (this.completedTurns[side] % JET_REFILL_TURNS === 0) {
        this.jetReserve[side] = Math.min(JET_RESERVE, this.jetReserve[side] + 1);
      }
    }
    this.history?.endOrder(this, this.retainsTurn);
  }

  scanSectors(side) {
    super.scanSectors(side);
    for (const unit of this.slots) {
      if (unit?.type !== TYPE.SUB || unit.side === side || unit.sector === homeSector(unit.side)) continue;
      if (!this.visibleTo(unit, side)) this.retainsTurn = true;
      unit.trackedByEnemyScan = true;
    }
  }

  isTrackedByScan(unit) {
    return unit.trackedByEnemyScan === true;
  }

  visibleTo(unit, viewer) {
    if (unit.type === TYPE.BOMBER) {
      return viewer === unit.side || unit.sector === forwardSector(unit.side) || unit.strikeRevealed === true
        || this.slots.some(contact => contact?.side === viewer && contact.type === TYPE.DRONE
          && contact.sector === unit.sector);
    }
    return super.visibleTo(unit, viewer);
  }

  resolveEngagementLoss(unit) {
    if (unit.type !== TYPE.BOMBER) return super.resolveEngagementLoss(unit);
    if (unit.damaged) return this.destroyUnit(unit) ? EVENT.BOMBER_DOWN : EVENT.NONE;
    unit.damaged = true;
    return EVENT.BOMBER_DAMAGED;
  }

  finishInterception(unit, shot) {
    const event = super.finishInterception(unit, shot);
    if (unit.type === TYPE.DRONE && unit.side === OPPONENT && unit.sector === homeSector(OPPONENT)) {
      this.homeDroneLaunchLosses = 0;
    }
    return unit.type === TYPE.DRONE && this.destroyUnit(unit) ? EVENT.MISSILE_INTERCEPTED_DRONE_LOST : event;
  }

  finishMotion(unit) {
    const home = homeSector(unit.side);
    const changingSector = unit.sector !== unit.motion.to.sector;
    const returningHome = changingSector && unit.motion.to.sector === home;
    const bomberResupply = unit.type === TYPE.BOMBER && (unit.damaged || unit.hqSpent) && returningHome;
    const carrierRepair = unit.type === TYPE.CARRIER && unit.damaged && returningHome;
    super.finishMotion(unit);
    if (returningHome && unit.type === TYPE.SUB) delete unit.trackedByEnemyScan;
    if (changingSector && unit.type === TYPE.BOMBER) delete unit.strikeRevealed;
    if (unit.repairedAtHome && unit.sector !== home) unit.repairedAtHome = false;
    if (carrierRepair || (bomberResupply && unit.damaged)) unit.repairedAtHome = true;
    if (bomberResupply) {
      unit.damaged = false;
      unit.hqSpent = false;
      this.emit(EVENT.BOMBER_RELOADED);
    }
    if (carrierRepair) {
      unit.damaged = false;
      this.emit(EVENT.CARRIER_REPAIRED);
    }
  }

  moveOrder(unit, action, now) {
    if (unit.type === TYPE.CARRIER && action === ACTION.ADVANCE && unit.sector === MIDDLE) {
      return STATUS.DENIED;
    }
    return super.moveOrder(unit, action, now);
  }

  bomberStrikeTarget(bomber) {
    return bomber?.damaged ? undefined : super.bomberStrikeTarget(bomber);
  }

  startBomberStrike(bomber, now) {
    const status = super.startBomberStrike(bomber, now);
    if (status === STATUS.OK) bomber.strikeRevealed = true;
    return status;
  }

  hqDrone(attacker, now = this.battleTime) {
    const sector = forwardSector(attacker);
    return this.slots.find(unit => this.canInterceptHQ(unit) && unit.side !== attacker
      && (unit.motion?.to.sector ?? unit.sector) === sector
      && (!unit.motion || unit.motion.end <= now));
  }

  canBombHQ(unit) {
    return unit?.type === TYPE.BOMBER && !unit.engaged && !unit.motion && !unit.hqSpent
      && !this.bomberHQStrike && unit.sector === forwardSector(unit.side);
  }

  validAction(operation) {
    return operation === ACTION.HQ_STRIKE || super.validAction(operation);
  }

  executeOrder(unit, action, now) {
    if (action !== ACTION.HQ_STRIKE) return super.executeOrder(unit, action, now);
    if (!this.canBombHQ(unit)) return STATUS.DENIED;

    const { x, y, west } = unit;
    const target = HEADQUARTERS[1 - unit.side];
    const shot = { launchSector: unit.sector, visibleAtLaunch: true, method: HQ_METHOD.BOMBER };
    this.bomberHQStrike = { unit, patrol: { x, y, west }, shot, end: now + BOMBER_APPROACH_MS };
    unit.hqSpent = true;
    unit.engaged = true;
    this.go(unit, target.x, target.y, now, BOMBER_APPROACH_MS);
    this.emit(EVENT.BOMBER_HQ_APPROACH);
    return STATUS.OK;
  }

  hasPendingAction() {
    return this.bomberHQStrike !== null || super.hasPendingAction();
  }

  finishBomberHQStrike(now) {
    const strike = this.bomberHQStrike;
    if (!strike || now < strike.end) return undefined;

    this.bomberHQStrike = null;
    const { unit, patrol, shot, end } = strike;
    if (this.slots[unit.slot] !== unit) return undefined;
    if (unit.motion?.end <= now) this.finishMotion(unit);
    this.returnToPatrol(unit, patrol, now);
    const interceptor = this.hqDrone(unit.side, end);
    if (interceptor) {
      if (interceptor.motion) this.finishMotion(interceptor);
      this.emit(this.finishInterception(interceptor, shot));
      return undefined;
    }
    return { side: unit.side, at: end, shot };
  }

  shouldAdviseSubMissile(sub) {
    if (!super.shouldAdviseSubMissile(sub)) return false;
    if (sub.sector === forwardSector(PLAYER) && !this.visibleTo(sub, OPPONENT)) return true;
    return !this.slots.some(unit => unit?.side === OPPONENT && unit.type === TYPE.DRONE
      && !unit.engaged && !unit.intercepting && !unit.interceptSpent
      && (unit.motion?.to.sector ?? unit.sector) >= sub.sector);
  }

  playerAdvice() {
    const bombers = AIR_SLOTS[PLAYER].map(slot => this.slots[slot])
      .filter(unit => unit?.type === TYPE.BOMBER);
    const ready = !this.hqDrone(PLAYER) && bombers.find(unit => this.canBombHQ(unit));
    if (ready && this.hits[PLAYER] === this.winLimit - 1) {
      return reportByte(ADVICE.BOMBER_HQ, ready.sector);
    }

    const advice = super.playerAdvice();
    const type = advice >> 2;
    const routine = [ADVICE.DEFAULT, ADVICE.CARRIER_LAUNCH, ADVICE.SUB_ADVANCE].includes(type);
    if (ready && routine) return reportByte(ADVICE.BOMBER_HQ, ready.sector);

    // Keep urgent warnings and a viable SUB shot ahead of a multi-turn route.
    const riskyJetFight = type === ADVICE.USE_ENGAGE && (advice & 3) === MIDDLE;
    if (!routine && !riskyJetFight && type !== ADVICE.BOMBER_UNESCORTED) return advice;

    const jets = this.slots.filter(unit => unit?.type === TYPE.JET);
    const readyInMiddle = jets.filter(unit => unit.sector === MIDDLE
      && !unit.motion && !unit.engaged && !unit.intercepting);
    if (readyInMiddle.filter(unit => unit.side === OPPONENT).length < 2
      || readyInMiddle.filter(unit => unit.side === PLAYER).length >= 2
      || jets.some(unit => unit.side === OPPONENT && unit.sector === forwardSector(PLAYER))) {
      return advice;
    }

    const canAdvance = unit => !unit.motion && !unit.engaged && !unit.hqSpent;
    const bomber = bombers.find(unit => unit.sector === MIDDLE && canAdvance(unit))
      ?? bombers.find(unit => unit.sector === homeSector(PLAYER) && !unit.damaged && canAdvance(unit));
    return bomber ? reportByte(ADVICE.BOMBER_ADVANCE, moveDestination(bomber, true)) : advice;
  }

  opponentPatrolBlocked(sector) {
    return this.slots.some(unit => unit?.side === PLAYER && unit.type === TYPE.JET
      && unit.sector === sector && this.visibleTo(unit, OPPONENT));
  }

  canDeployOpponentDrone() {
    return this.homeDroneLaunchLosses < 2 && super.canDeployOpponentDrone();
  }

  keepOpponentHomeDrone() {
    return this.mode === 1;
  }

  planSubDefense() {
    const contacts = this.slots.filter(unit => unit?.side === PLAYER && unit.type === TYPE.SUB
      && unit.sector !== homeSector(PLAYER) && this.visibleTo(unit, OPPONENT));
    if (!contacts.length) return undefined;

    const home = homeSector(OPPONENT);
    const idle = unit => !unit.motion && !unit.engaged && !unit.intercepting;
    const forces = this.slots.filter(unit => unit?.side === OPPONENT && idle(unit));
    const bombers = forces.filter(unit => unit.type === TYPE.BOMBER && !unit.damaged);
    for (const bomber of bombers) {
      const target = this.bomberStrikeTarget(bomber);
      if (contacts.includes(target)) {
        return { type: REPORT.BOMBER_STRIKE, sector: target.sector, slot: bomber.slot, action: ACTION.STRIKE };
      }
    }

    const roomForAir = AIR_SLOTS[OPPONENT].some(slot => !this.slots[slot]);
    const guard = unit => unit.type === TYPE.DRONE && !unit.interceptSpent;
    const armed = contacts.filter(unit => !unit.fired);
    if (armed.length && !forces.some(unit => guard(unit) && unit.sector === home)) {
      if (roomForAir && this.canDeployOpponentDrone()) {
        return { type: REPORT.DEPLOY_DRONE, sector: home, unitType: TYPE.DRONE };
      }
      // A drone already patrolling S2 covers launches from that sector, but
      // must return to home waters to intercept a close S3 launch.
      const scout = armed.some(unit => unit.sector === home)
        && forces.find(unit => guard(unit) && unit.sector === MIDDLE);
      if (scout) return { type: REPORT.FALLBACK, sector: home, slot: scout.slot, action: ACTION.FALLBACK };
    }

    const blockedSectors = new Set();
    for (const contact of contacts) {
      for (const bomber of bombers) {
        if (contact.sector === bomber.sector) continue;
        const advancing = contact.sector < bomber.sector;
        const sector = moveDestination(bomber, advancing);
        if (sector === null) continue;
        if (this.opponentPatrolBlocked(sector)) {
          blockedSectors.add(sector);
          continue;
        }
        const action = advancing ? ACTION.ADVANCE : ACTION.FALLBACK;
        const type = advancing ? REPORT.DEPLOY_UNIT : REPORT.FALLBACK;
        return { type, sector, slot: bomber.slot, action };
      }
    }

    if (!bombers.length && roomForAir) {
      if (!this.opponentPatrolBlocked(home)) return { type: REPORT.DEPLOY_UNIT, sector: home, unitType: TYPE.BOMBER };
      blockedSectors.add(home);
    }

    for (const jet of forces.filter(unit => unit.type === TYPE.JET && blockedSectors.has(unit.sector))) {
      if (this.engageTarget(jet)?.type === TYPE.JET) {
        return { type: REPORT.ENGAGE_AIR, sector: jet.sector, slot: jet.slot, action: ACTION.ENGAGE };
      }
    }
    return undefined;
  }

  planCarrierRepair() {
    if (!this.jetReserve[OPPONENT] || !AIR_SLOTS[OPPONENT].some(slot => !this.slots[slot])) return undefined;
    const carrier = this.slots.find(unit => unit?.side === OPPONENT
      && unit.type === TYPE.CARRIER && unit.sector === MIDDLE && unit.damaged
      && !unit.motion && !unit.engaged && !unit.intercepting);
    if (!carrier) return undefined;
    return { type: REPORT.FALLBACK, sector: homeSector(OPPONENT), slot: carrier.slot, action: ACTION.FALLBACK };
  }

  planDefendingHome() {
    const home = homeSector(OPPONENT);
    const ready = this.slots.filter(unit => unit?.side === OPPONENT
      && !unit.motion && !unit.engaged && !unit.intercepting);
    const jets = ready.filter(unit => unit.type === TYPE.JET);
    const roomForAir = AIR_SLOTS[OPPONENT].some(slot => !this.slots[slot]);
    if (!this.opponentPatrolBlocked(home)) {
      const homeGuard = ready.some(unit => unit.type === TYPE.DRONE
        && unit.sector === home && !unit.interceptSpent);
      if (jets.some(jet => jet.sector === home) && !homeGuard && roomForAir && this.canDeployOpponentDrone()) {
        return { type: REPORT.DEPLOY_DRONE, sector: home, unitType: TYPE.DRONE };
      }
      return undefined;
    }

    const defender = jets.find(jet => jet.sector === home && this.engageTarget(jet)?.type === TYPE.JET);
    if (defender) return { type: REPORT.ENGAGE_AIR, sector: home, slot: defender.slot, action: ACTION.ENGAGE };
    const returningJet = jets.find(jet => jet.sector === MIDDLE) ?? jets.find(jet => jet.sector !== home);
    if (returningJet) {
      return { type: REPORT.FALLBACK, sector: moveDestination(returningJet, false),
        slot: returningJet.slot, action: ACTION.FALLBACK };
    }

    if (!roomForAir) {
      const spentDrone = ready.find(unit => unit.type === TYPE.DRONE && unit.sector === home && unit.interceptSpent);
      if (spentDrone) return { type: REPORT.FALLBACK, sector: home, slot: spentDrone.slot, action: ACTION.FALLBACK };
      return undefined;
    }

    const carrier = ready.find(unit => unit.sector === MIDDLE && this.canLaunchJet(unit));
    if (carrier) return { type: REPORT.LAUNCH_JET, sector: MIDDLE, slot: carrier.slot, action: ACTION.LAUNCH_JET };
    const homeCarrier = ready.find(unit => unit.sector === home && this.canLaunchJet(unit));
    if (homeCarrier) {
      const exposedSub = this.slots.some(unit => unit?.side === PLAYER && unit.type === TYPE.SUB
        && unit.sector === MIDDLE && this.visibleTo(unit, OPPONENT));
      if (!exposedSub) {
        return { type: REPORT.ADVANCE_CARRIER, sector: MIDDLE, slot: homeCarrier.slot, action: ACTION.ADVANCE };
      }
      return { type: REPORT.LAUNCH_JET, sector: home, slot: homeCarrier.slot, action: ACTION.LAUNCH_JET };
    }

    // A surviving carrier is the way back into the air fight when the
    // intruder has grounded the last launch platform.
    const repair = this.planCarrierRepair();
    if (repair) {
      const canGroundCarrier = ready.some(unit => {
        const target = this.torpedoTarget(unit);
        return target && !target.damaged;
      });
      if (!canGroundCarrier) return repair;
    }

    const seaSlots = SEA_SLOTS[OPPONENT];
    if (this.jetReserve[OPPONENT] && !seaSlots.some(slot => this.slots[slot]?.type === TYPE.CARRIER)
      && seaSlots.some(slot => !this.slots[slot])) {
      return { type: REPORT.DEPLOY_UNIT, sector: home, unitType: TYPE.CARRIER };
    }
    return undefined;
  }

  planOpponent() {
    if (this.history) this.history.simDecision = matchState(this);
    return this.chooseOpponentPlan();
  }

  visibleBomberThreat() {
    // The START mode is the player's role. Their ATTACK makes SIM defend.
    if (!this.keepOpponentHomeDrone()) return undefined;
    const threats = this.slots.filter(unit => unit?.side === PLAYER && unit.type === TYPE.BOMBER
      && !unit.hqSpent && this.visibleTo(unit, OPPONENT));
    return threats.reduce((nearest, unit) => !nearest || unit.sector > nearest.sector ? unit : nearest, undefined);
  }

  planBomberDefense(bomber) {
    if (!bomber) return undefined;
    const home = homeSector(OPPONENT);
    const ready = this.slots.filter(unit => unit?.side === OPPONENT
      && !unit.motion && !unit.engaged && !unit.intercepting);
    const jets = ready.filter(unit => unit.type === TYPE.JET);
    const interceptor = jets.find(unit => this.engageTarget(unit) === bomber);
    if (interceptor) {
      return { type: REPORT.ENGAGE_BOMBER, sector: bomber.sector, slot: interceptor.slot, action: ACTION.ENGAGE };
    }

    // A hit in S2 still leaves a loaded bomber able to strike from S3.
    // Send a spare jet home while the bomber is still approaching.
    const middleJets = jets.filter(jet => jet.sector === MIDDLE);
    if (bomber.sector !== home && middleJets.length >= 2 && !jets.some(jet => jet.sector === home)) {
      return { type: REPORT.FALLBACK, sector: home, slot: middleJets[0].slot, action: ACTION.FALLBACK };
    }

    const roomForAir = AIR_SLOTS[OPPONENT].some(slot => !this.slots[slot]);
    if (bomber.sector === home && !this.hqDrone(PLAYER) && roomForAir
      && this.droneReserve[OPPONENT] > 0 && this.homeDroneLaunchLosses < 2) {
      return { type: REPORT.DEPLOY_DRONE, sector: home, unitType: TYPE.DRONE };
    }

    const defenseSector = bomber.sector === home ? home : MIDDLE;
    const launchPlatforms = ready.filter(unit => this.canLaunchJet(unit)
      && !this.opponentPatrolBlocked(unit.sector));
    const carrier = launchPlatforms.find(unit => unit.sector === defenseSector) ?? launchPlatforms[0];
    if (carrier && roomForAir) {
      return { type: REPORT.LAUNCH_JET, sector: carrier.sector, slot: carrier.slot, action: ACTION.LAUNCH_JET };
    }

    if (!jets.some(unit => unit.sector === defenseSector)) {
      const approaches = jets.flatMap(unit => {
        const advancing = unit.sector > defenseSector;
        const sector = moveDestination(unit, advancing);
        if (sector === null) return [];
        return [{ type: advancing ? REPORT.SCRAMBLE_JET : REPORT.FALLBACK, sector, slot: unit.slot,
          action: advancing ? ACTION.ADVANCE : ACTION.FALLBACK }];
      });
      const approach = approaches.find(plan => plan.sector === defenseSector) ?? approaches[0];
      if (approach) return approach;
    }

    const repair = this.planCarrierRepair();
    if (!repair) return undefined;
    for (const unit of ready) {
      const enemyCarrier = this.torpedoTarget(unit);
      if (enemyCarrier && !enemyCarrier.damaged) {
        return { type: REPORT.FIRE_TORPEDO, sector: enemyCarrier.sector, slot: unit.slot, action: ACTION.TORPEDO };
      }
    }
    return repair;
  }

  chooseOpponentPlan() {
    const home = homeSector(OPPONENT);
    // Keep the reserve grounded until the fighter threat to new launches clears.
    if (!this.opponentPatrolBlocked(home)) this.homeDroneLaunchLosses = 0;
    const bomberThreat = this.visibleBomberThreat();
    const airDefense = this.planBomberDefense(bomberThreat);
    if (bomberThreat?.sector === home && (airDefense?.type === REPORT.DEPLOY_DRONE
      || (bomberThreat.damaged && airDefense?.action === ACTION.ENGAGE))) {
      return airDefense;
    }

    const defense = this.planSubDefense();
    if (defense?.action === ACTION.STRIKE) return defense;
    const homeDefense = this.keepOpponentHomeDrone() && this.planDefendingHome();
    if (homeDefense || defense) return homeDefense || defense;

    const bombers = this.slots.filter(unit => unit?.side === OPPONENT && unit.type === TYPE.BOMBER);
    const ready = bombers.find(unit => this.canBombHQ(unit));
    const bomberRaid = ready && {
      type: REPORT.BOMBER_HQ_STRIKE, sector: ready.sector, slot: ready.slot, action: ACTION.HQ_STRIKE,
    };
    const guardedHQ = this.hqDrone(OPPONENT);
    if (airDefense) return airDefense;
    if (bomberRaid && !guardedHQ) return bomberRaid;

    // Launch from S2 while enemy jets can flank aircraft launched at home.
    if (this.opponentPatrolBlocked(home)) {
      const carrier = this.slots.find(unit => unit?.side === OPPONENT && unit.type === TYPE.CARRIER
        && unit.sector === home && !unit.motion && !unit.damaged);
      const middleSub = this.slots.some(unit => unit?.side === PLAYER && unit.type === TYPE.SUB
        && unit.sector === MIDDLE && this.visibleTo(unit, OPPONENT));
      if (carrier && !middleSub) {
        return { type: REPORT.ADVANCE_CARRIER, sector: MIDDLE, slot: carrier.slot, action: ACTION.ADVANCE };
      }
    }

    let plan = super.planOpponent();
    const moving = this.slots[plan.slot];
    if (bomberThreat && plan.action === ACTION.ADVANCE && moving?.type === TYPE.JET
      && (moving.sector === home || moving.sector === MIDDLE)) {
      const jets = this.slots.filter(unit => unit?.side === OPPONENT && unit.type === TYPE.JET);
      const otherSector = moving.sector === home ? MIDDLE : home;
      if (jets.filter(unit => unit.sector === moving.sector).length === 1
        && jets.some(unit => unit.sector === otherSector)) {
        plan = { type: REPORT.HOLD, sector: moving.sector };
      }
    }
    if (this.keepOpponentHomeDrone() && plan.action === ACTION.TORPEDO
      && this.torpedoTarget(this.slots[plan.slot])?.damaged
      && this.slots.some(unit => unit?.side === PLAYER && this.canBombHQ(unit))) {
      // Repair our launch platform before spending another order on a carrier
      // whose jets are already grounded. This does not stop the imminent raid.
      const repair = this.planCarrierRepair();
      if (repair) return repair;
    }

    const subReload = plan.type === REPORT.FALLBACK && moving?.type === TYPE.SUB;
    const startSubApproach = !this.keepOpponentHomeDrone() && bombers.some(unit => !unit.hqSpent)
      && moving?.type === TYPE.SUB && plan.action === ACTION.ADVANCE && moving.sector === home;
    const scoutInMiddle = this.slots.some(unit => unit?.side === PLAYER && unit.type === TYPE.DRONE
      && unit.sector === MIDDLE && this.visibleTo(unit, OPPONENT));
    const clearBomberRoute = !guardedHQ && !scoutInMiddle && !this.opponentPatrolBlocked(forwardSector(OPPONENT));
    const useBomber = clearBomberRoute && this.lastSimHQOrder !== ACTION.HQ_STRIKE && (subReload || startSubApproach);
    if (plan.type !== REPORT.HOLD && !useBomber) return plan;
    if (bomberRaid) return bomberRaid;

    const bomber = bombers.find(unit => !unit.hqSpent) ?? bombers[0];
    if (!bomber && clearBomberRoute && AIR_SLOTS[OPPONENT].some(slot => !this.slots[slot])) {
      return { type: REPORT.DEPLOY_UNIT, sector: home, unitType: TYPE.BOMBER };
    }
    if (!bomber) return plan;

    const advancing = !bomber.hqSpent;
    const sector = moveDestination(bomber, advancing);
    if (sector === null || (advancing && !clearBomberRoute)) return plan;
    return { type: advancing ? REPORT.DEPLOY_UNIT : REPORT.FALLBACK, sector, slot: bomber.slot,
      action: advancing ? ACTION.ADVANCE : ACTION.FALLBACK };
  }

  applyOpponentPlan(plan) {
    const status = this.history ? this.history.order({
      side: 'SIM',
      report: REPORT_NAMES[plan.type],
      action: ACTION_NAMES[plan.action],
      slot: plan.slot,
      unitType: plan.unitType,
      sector: plan.sector + 1,
      before: this.history.simDecision ?? matchState(this),
    }, () => super.applyOpponentPlan(plan), true) : super.applyOpponentPlan(plan);
    if (status === STATUS.OK) {
      if (plan.action === ACTION.MISSILE || plan.action === ACTION.HQ_STRIKE) this.lastSimHQOrder = plan.action;
      if (plan.unitType !== TYPE.DRONE && this.homeDroneLaunchLosses < 2) this.homeDroneLaunchLosses = 0;
    }
    return status;
  }

  matchReport() {
    const data = super.matchReport();
    for (const [side, shot] of this.lastScoringShot.entries()) {
      data[30 + side] = shot ? (shot.method ?? HQ_METHOD.SUB) : 0xff;
    }
    return data;
  }

  reply(status) {
    const data = Buffer.alloc(BOMBER_REPLY_BYTES);
    super.reply(status).copy(data);
    data[69] = this.droneReserve[PLAYER];
    data[70] = this.droneReserve[OPPONENT];
    if (this.result !== RESULT.PLAYING) return data;
    const canOrder = this.phase === PHASE.PLAYER;
    for (const slot of AIR_SLOTS[PLAYER]) {
      const bomber = this.slots[slot];
      if (bomber?.type !== TYPE.BOMBER) continue;
      // Low bits are immediate HQ STRIKE availability. High bits record spent loads.
      if (canOrder && this.canBombHQ(bomber)) data[71] |= 1 << slot;
      if (bomber.hqSpent) data[71] |= 0x10 << slot;
    }
    return data;
  }
}

function validWinLimit(value) {
  return Number.isInteger(value) && value >= 1 && value <= 9;
}

async function loadNavalConfig(env, warn) {
  const configPath = env.SCOPR_CONFIG_PATH ?? '/data/config.json';
  const waitSeconds = Number(env.SCOPR_CONFIG_WAIT_SECONDS ?? 0);
  const deadline = performance.now() + (Number.isFinite(waitSeconds) ? Math.max(0, waitSeconds) * 1000 : 0);
  for (;;) {
    try {
      return JSON.parse(await readFile(configPath, 'utf8'))?.naval;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        warn(`NAVAL-AIR cannot read its match configuration (${error.code ?? error.name}). Using defaults.`);
        return;
      }
      if (performance.now() >= deadline) return;
      await delay(250);
    }
  }
}

async function loadNavalSettings(env, warn) {
  const override = env.NAVAL_MISSILE_HITS_TO_WIN;
  const config = await loadNavalConfig(env, warn);
  const latestPrgUuid = config?.latest_prg_uuid ?? env.SCOPR_LATEST_PRG_UUID;
  let winLimit = DEFAULT_WIN_LIMIT;
  if (override !== undefined && !/^[1-9]$/.test(override)) {
    warn('NAVAL-AIR ignoring invalid NAVAL_MISSILE_HITS_TO_WIN. Expected an integer from 1 to 9.');
  }
  if (/^[1-9]$/.test(override)) {
    winLimit = Number(override);
  } else if (validWinLimit(config?.missile_hits_to_win)) {
    winLimit = config.missile_hits_to_win;
  } else if (config?.missile_hits_to_win !== undefined) {
    warn('NAVAL-AIR ignoring invalid naval.missile_hits_to_win. Expected an integer from 1 to 9.');
  }
  return { winLimit, latestPrgUuid };
}

export async function loadNavalWinLimit(env = process.env, warn = console.warn) {
  return (await loadNavalSettings(env, warn)).winLimit;
}

function parseBuildUuid(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) return;
  const bytes = Buffer.from(value.replaceAll('-', ''), 'hex');
  if (bytes.some(Boolean)) return bytes;
}

export function createNavalBattleServer({ maxClients = 8, idleMs = 300_000, frameMs = 5000,
  winLimit = DEFAULT_WIN_LIMIT, latestPrgUuid, pairing, pairingRequired = false, preauthMs = 3000,
  maxPendingSockets = 32, reportMs = 120_000, privateVerifier, archive } = {}) {
  if (!validWinLimit(winLimit)) throw new RangeError('NAVAL-AIR win limit must be an integer from 1 to 9');
  if (pairingRequired && !pairing) throw new Error('NAVAL-AIR pairing required without a verifier');
  const latestPrgBuild = parseBuildUuid(latestPrgUuid);
  let activeClients = 0;
  let busyClients = 0;
  let pendingSockets = 0;
  const completedSockets = new Set();
  const verifierSockets = new Set();

  function legacyBattle(version) {
    if (version === BOMBER_VERSION) return new NavalBomberTurns({ winLimit, archive });
    if (version === COMBAT_VERSION) return new NavalCombatTurns({ winLimit });
    if (version === SCORE_VERSION) return new NavalScoreTurns({ winLimit });
    return version === TURN_VERSION ? new NavalTurns() : new NavalBattle();
  }

  function serveLegacy(socket, firstChunk, finishPreauth) {
    const full = pairingRequired || activeClients >= maxClients;
    if (full && busyClients >= 8) {
      socket.destroy();
      return;
    }
    if (full) busyClients++;
    else activeClients++;
    finishPreauth();

    let battle;
    let partial = Buffer.alloc(0);
    let frameDeadline;
    socket.setTimeout(full ? 750 : idleMs);
    socket.on('close', () => {
      clearTimeout(frameDeadline);
      if (full) busyClients--;
      else activeClients--;
    });

    const onData = chunk => {
      if (partial.length + chunk.length > REQUEST_BYTES * 16 || socket.writableLength > 4096) {
        socket.destroy();
        return;
      }
      partial = Buffer.concat([partial, chunk]);
      while (partial.length >= REQUEST_BYTES) {
        clearTimeout(frameDeadline);
        frameDeadline = undefined;
        const frame = partial.subarray(0, REQUEST_BYTES);
        partial = partial.subarray(REQUEST_BYTES);
        battle ??= legacyBattle(frame[1]);
        if (full) {
          socket.end(battle.reply(pairingRequired ? STATUS.VERSION : STATUS.FULL));
          return;
        }
        const reply = battle.answer(frame);
        if (frame[0] !== MAGIC || frame[1] !== battle.version) {
          socket.end(reply);
          return;
        }
        socket.write(reply);
      }
      if (partial.length && !frameDeadline) {
        frameDeadline = setTimeout(() => socket.destroy(), full ? 750 : frameMs);
      }
    };
    socket.on('data', onData);
    onData(firstChunk);
  }

  function servePairing(socket, firstChunk, finishPreauth) {
    const address = socket.remoteAddress;
    const maxPayload = PAIR_TOKEN_BYTES + REQUEST_BYTES;
    let partial = Buffer.alloc(0);
    let battle;
    let token;
    let completed = false;
    let expiry;
    const expireAfter = ms => {
      clearTimeout(expiry);
      expiry = setTimeout(() => socket.destroy(), ms);
    };
    socket.on('close', () => {
      clearTimeout(expiry);
      if (completed) completedSockets.delete(socket);
      else if (battle) activeClients--;
      token?.fill(0);
    });

    const respond = (command, status, data = Buffer.alloc(0), close = false) => {
      const reply = pairingFrame(command, Buffer.concat([Buffer.from([status]), data]));
      if (close) socket.end(reply);
      else socket.write(reply);
    };
    const fail = (command, status = PAIR_STATUS.INVALID) => respond(command, status, undefined, true);

    function play(command, payload) {
      const supplied = payload.subarray(0, PAIR_TOKEN_BYTES);
      const frame = payload.subarray(PAIR_TOKEN_BYTES);
      const order = frame[2];
      if (frame[0] !== MAGIC) return fail(command);
      if (frame[1] !== BOMBER_VERSION) return fail(command, PAIR_STATUS.VERSION);
      if (!battle) {
        if (order !== COMMAND.START || frame[3] > 1 || frame.subarray(4).some(Boolean)) return fail(command);
        const ticket = pairing.matchTicket(supplied, address);
        if (ticket === undefined) return fail(command, PAIR_STATUS.MISSING);
        if (activeClients >= maxClients) return fail(command, PAIR_STATUS.BUSY);
        battle = new NavalBomberTurns({ winLimit, archive });
        const reply = battle.answer(frame);
        pairing.consume(ticket);
        token = Buffer.from(supplied);
        activeClients++;
        finishPreauth();
        expireAfter(idleMs);
        return respond(command, PAIR_STATUS.OK, reply);
      }

      if (!timingSafeEqual(token, supplied)) return fail(command, PAIR_STATUS.MISSING);
      if (order === COMMAND.START) return respond(command, PAIR_STATUS.INVALID);
      const reply = battle.answer(frame);
      if (!completed && battle.phase === PHASE.PLAYER && battle.result !== RESULT.PLAYING) {
        completed = true;
        activeClients--;
        if (completedSockets.size >= maxClients) {
          const oldest = completedSockets.values().next().value;
          completedSockets.delete(oldest);
          oldest.destroy();
        }
        completedSockets.add(socket);
        expireAfter(reportMs);
      } else if (!completed && reply[2] === STATUS.OK && order !== COMMAND.POLL && order !== COMMAND.MATCH_REPORT) {
        expireAfter(idleMs);
      }
      return respond(command, PAIR_STATUS.OK, reply);
    }

    function handle(command, payload) {
      if (!pairing) return fail(command, PAIR_STATUS.DISABLED);
      if (command === PAIR_COMMAND.PLAY && payload.length === maxPayload) return play(command, payload);
      if (battle) return fail(command);
      let response;
      if (command === PAIR_COMMAND.BEGIN && [0, 1, 17].includes(payload.length)) {
        if (payload.length && payload[0] !== BOMBER_VERSION) return fail(command, PAIR_STATUS.VERSION);
        response = pairing.begin(address);
        const clientBuild = payload.subarray(1);
        // Only UUID-aware clients can receive the optional advisory byte.
        if (response.status === PAIR_STATUS.OK && latestPrgBuild && clientBuild.length === 16
          && clientBuild.some(Boolean) && !clientBuild.equals(latestPrgBuild)) {
          response = { ...response, data: Buffer.concat([response.data, Buffer.of(1)]) };
        }
      } else if (command === PAIR_COMMAND.CHECK && payload.length === PAIR_TOKEN_BYTES) response = pairing.check(payload, address);
      else return fail(command);
      return respond(command, response.status, response.data, true);
    }

    const onData = chunk => {
      if (partial.length + chunk.length > 128 || socket.writableLength > 4096) return socket.destroy();
      partial = Buffer.concat([partial, chunk]);
      while (partial.length >= PAIR_OVERHEAD_BYTES) {
        if (partial[0] !== PAIR_MAGIC || partial[1] !== PAIR_VERSION || partial[3] > maxPayload) return socket.destroy();
        const bytes = PAIR_OVERHEAD_BYTES + partial[3];
        if (partial.length < bytes) return;
        const frame = partial.subarray(0, bytes);
        partial = partial.subarray(bytes);
        if (pairingCRC(frame.subarray(0, -1)) !== frame[bytes - 1]) return socket.destroy();
        handle(frame[2], frame.subarray(4, -1));
        if (socket.writableEnded) return;
      }
    };
    socket.on('data', onData);
    onData(firstChunk);
  }

  return createServer(socket => {
    if (privateVerifier && socket.localAddress === privateVerifier.host
      && socket.remoteAddress === privateVerifier.peer) {
      if (verifierSockets.size >= privateVerifier.server.maxConnections) return socket.destroy();
      verifierSockets.add(socket);
      socket.once('close', () => verifierSockets.delete(socket));
      privateVerifier.server.emit('connection', socket);
      return;
    }
    if (pendingSockets >= maxPendingSockets) return socket.destroy();
    pendingSockets++;
    let pending = true;
    const deadline = setTimeout(() => socket.destroy(), preauthMs);
    const finishPreauth = () => {
      if (!pending) return;
      pending = false;
      pendingSockets--;
      clearTimeout(deadline);
    };
    socket.setNoDelay(true);
    socket.on('timeout', () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.once('close', finishPreauth);
    socket.once('data', firstChunk => {
      if (firstChunk[0] === PAIR_MAGIC) servePairing(socket, firstChunk, finishPreauth);
      else serveLegacy(socket, firstChunk, finishPreauth);
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.WOPR2_NAVAL_BATTLE_HOST ?? '127.0.0.1';
  const port = Number(process.env.WOPR2_NAVAL_BATTLE_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new RangeError('Invalid NAVAL-AIR battle port');
  const { winLimit, latestPrgUuid } = await loadNavalSettings(process.env, console.warn);
  const config = loadNavalPairingConfig();
  const pairing = config ? new NavalPairing() : undefined;
  let privateVerifier;
  if (config) {
    if (config.port === port && !config.peer) throw new Error('A shared verifier port requires SCOPR_VERIFY_PEER');
    if (process.env.SCOPR_BASIC_PAIRING_SOCKET) {
      createBasicPairingSocket(pairing).listen(process.env.SCOPR_BASIC_PAIRING_SOCKET);
    }
    const verifier = createPairingVerifier(pairing, config.secret);
    if (config.port === port) {
      privateVerifier = { host: config.host, peer: config.peer, server: verifier };
    } else {
      verifier.listen(config.port, config.host, () => console.log('NAVAL-AIR VERIFY READY', config.host, config.port));
    }
  }
  const server = createNavalBattleServer({
    winLimit, latestPrgUuid, pairing, pairingRequired: config?.required, privateVerifier, archive: createNavalMatchArchive(),
  });
  server.listen(port, host, () => console.log('NAVAL-AIR BATTLE READY', host, port, `missile_hits_to_win=${winLimit}`));
}
