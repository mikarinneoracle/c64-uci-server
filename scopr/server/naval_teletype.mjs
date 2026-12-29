import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { createNavalMatchArchive } from './naval_match_archive.mjs';
import {
  ACTION, ADVICE, BOMBER_VERSION, COMMAND, DEFAULT_WIN_LIMIT, EVENT, HQ_METHOD, MAGIC,
  NavalBomberTurns, PHASE, REPORT, RESULT, STATUS, TYPE,
} from './naval_battle.mjs';

const PLAYER = 0;
const SIM = 1;
const UNIT_LETTERS = ['J', 'B', 'D', 'S', 'C'];
const UNIT_NAMES = ['JET', 'BOMBER', 'DRONE', 'SUB', 'CARRIER'];
const UNITS = new Map(UNIT_LETTERS.map((letter, type) => [letter, type]));
UNIT_NAMES.forEach((name, type) => UNITS.set(name, type));

const HELP = [
  'HELP/HE  MAP  UNITS/U  REPORT/R',
  'LAUNCH/L B,D,S,C  LAUNCH/L J [C1]',
  'ADV/A B1  FALLBACK/FB B1  SCAN/SC',
  'ENGAGE/E [J1]  STRIKE/ST [B1 OR J1]',
  'HQSTRIKE/HQ [S1 OR B1] TORPEDO/T [S1]',
  'USE A UNIT LETTER OR ITS MAP ID',
  'NEW / NEW DEFEND / QUIT',
];
const MATCH_COMPLETE = 'MATCH COMPLETE - TYPE NEW OR QUIT';

const EVENT_LINES = {
  [EVENT.LAUNCHED]: 'UNIT LAUNCHED',
  [EVENT.ENGAGING]: 'DOGFIGHT',
  [EVENT.JET_WON]: 'ENGAGEMENT WON',
  [EVENT.JET_LOST]: 'ENGAGEMENT LOST',
  [EVENT.BOTH_JETS_GONE]: 'BOTH JETS LOST',
  [EVENT.MISSILE_LAUNCHED]: 'HQ MISSILE LAUNCHED',
  [EVENT.MISSILE_INTERCEPTED]: 'MISSILE INTERCEPTED',
  [EVENT.MISSILE_IMPACT]: 'HQ MISSILE IMPACT',
  [EVENT.REVEAL]: 'RADAR CONTACT REVEALED',
  [EVENT.CARRIER_DAMAGED]: 'CARRIER DAMAGED - FLIGHT DECK HIT',
  [EVENT.CARRIER_SUNK]: 'CARRIER SUNK',
  [EVENT.BOMBER_STRIKE]: 'BOMBER STRIKE',
  [EVENT.SUB_SUNK]: 'SUB SUNK',
  [EVENT.FLANKING_WIN]: 'FLANKING ATTACK - ENEMY JET DOWN',
  [EVENT.FLANKING_LOSS]: 'FLANKING ATTACK - YOUR JET DOWN',
  [EVENT.SUB_RELOADED]: 'SUB RELOADED AT HOME PORT',
  [EVENT.ENGAGING_JET]: 'ENGAGING ENEMY JET',
  [EVENT.ENGAGING_BOMBER]: 'ENGAGING ENEMY BOMBER',
  [EVENT.ENGAGING_DRONE]: 'ENGAGING ENEMY DRONE',
  [EVENT.BOMBER_DAMAGED]: 'BOMBER DAMAGED',
  [EVENT.BOMBER_HQ_APPROACH]: 'BOMBER APPROACHING HQ',
  [EVENT.BOMBER_RELOADED]: 'BOMBER SERVICED AT HOME',
  [EVENT.BOMBER_HQ_IMPACT]: 'BOMBER HIT HQ',
  [EVENT.BOMBER_DOWN]: 'BOMBER DOWN',
  [EVENT.MISSILE_INTERCEPTED_DRONE_LOST]: 'HQ STRIKE STOPPED - DRONE LOST',
  [EVENT.CARRIER_REPAIRED]: 'CARRIER REPAIRED AT HOME PORT',
};

const REPORT_LINES = {
  [REPORT.HOLD]: 'HOLD POSITION IN S*',
  [REPORT.SCRAMBLE_JET]: 'SCRAMBLE JET TO S*',
  [REPORT.DRONE_SCAN]: 'DRONE PATROL TO S*',
  [REPORT.ENGAGE_BOMBER]: 'ENGAGE BOMBER IN S*',
  [REPORT.LAUNCH_JET]: 'LAUNCH JET IN S*',
  [REPORT.ENGAGE_AIR]: 'ENGAGE AIR IN S*',
  [REPORT.ADVANCE_CARRIER]: 'ADVANCE CARRIER TO S*',
  [REPORT.DEPLOY_UNIT]: 'DEPLOY UNIT',
  [REPORT.LAUNCH_SUB]: 'DEPLOY UNIT',
  [REPORT.FIRE_MISSILE]: 'LAUNCH MISSILE AT S*',
  [REPORT.DEPLOY_DRONE]: 'DEPLOY DRONE IN S*',
  [REPORT.FALLBACK]: 'FALLBACK',
  [REPORT.FIRE_TORPEDO]: 'TORPEDO ATTACK IN S*',
  [REPORT.SCAN]: 'SCAN S2/S3',
  [REPORT.BOMBER_STRIKE]: 'BOMBER STRIKE IN S*',
  [REPORT.BOMBER_HQ_STRIKE]: 'BOMBER APPROACHING HQ',
};

const ADVICE_LINES = {
  [ADVICE.DEFAULT]: 'ADVANCE CARRIER OR USE SCAN',
  [ADVICE.SUB_EXPOSED]: 'SUB EXPOSED - CONSIDER FALLBACK',
  [ADVICE.BOMBER_UNESCORTED]: 'ENEMY JET NEAR BOMBER IN S*',
  [ADVICE.USE_ENGAGE]: 'USE ENGAGE TO CLEAR S*',
  [ADVICE.DRONE_INTERCEPT]: 'POST DRONE IN S* TO INTERCEPT',
  [ADVICE.SUB_ADVANCE]: 'ADVANCE SUB TO S*',
  [ADVICE.SUB_FIRE]: 'USE HQSTRIKE WITH SUB IN S*',
  [ADVICE.CARRIER_LAUNCH]: 'LAUNCH J FROM CARRIER IN S2',
  [ADVICE.SUB_SUSPECTED]: 'SUSPECTED SUB - KEEP A WATCH',
  [ADVICE.BOMBER_HQ]: 'USE HQSTRIKE WITH BOMBER IN S*',
  [ADVICE.BOMBER_ADVANCE]: 'ADV B TO S* FOR HQSTRIKE',
};

const ACTION_ORDERS = {
  ADV: { action: ACTION.ADVANCE, unitRequired: true },
  FB: { action: ACTION.FALLBACK, unitRequired: true },
  ENGAGE: { action: ACTION.ENGAGE, types: [TYPE.JET], ready: (battle, unit) => battle.engageTarget(unit) },
  STRIKE: {
    types: [TYPE.BOMBER, TYPE.JET],
    ready: (battle, unit) => unit.type === TYPE.JET ? battle.engageTarget(unit) : battle.bomberStrikeTarget(unit),
    action: unit => unit.type === TYPE.JET ? ACTION.ENGAGE : ACTION.STRIKE,
  },
  HQSTRIKE: {
    types: [TYPE.SUB, TYPE.BOMBER],
    ready: (battle, unit) => unit.type === TYPE.SUB
      ? !unit.fired && battle.missileDuration(unit)
      : battle.canBombHQ(unit),
    action: unit => unit.type === TYPE.SUB ? ACTION.MISSILE : ACTION.HQ_STRIKE,
  },
  TORPEDO: { action: ACTION.TORPEDO, types: [TYPE.SUB], ready: (battle, unit) => battle.torpedoTarget(unit) },
  'LAUNCH J': { action: ACTION.LAUNCH_JET, types: [TYPE.CARRIER], ready: (battle, unit) => battle.canLaunchJet(unit) },
};

const ALIASES = new Map([
  ['ADVANCE', 'ADV'], ['FALLBACK', 'FB'], ['HQ STRIKE', 'HQSTRIKE'],
  ['MISSILE', 'HQSTRIKE'], ['E', 'ENGAGE'], ['RADAR', 'MAP'], ['STATUS', 'MAP'], ['?', 'HELP'],
  ['L', 'LAUNCH'], ['A', 'ADV'], ['ST', 'STRIKE'], ['HQ', 'HQSTRIKE'],
  ['HE', 'HELP'], ['SC', 'SCAN'], ['R', 'REPORT'], ['T', 'TORPEDO'], ['U', 'UNITS'],
]);

function unitId(unit) {
  return `${UNIT_LETTERS[unit.type]}${unit.lane + 1}`;
}

function unitStatusMarks(unit) {
  const damaged = unit.damaged ? '*' : '';
  const spent = unit.fired || unit.hqSpent || unit.interceptSpent ? '-' : '';
  return damaged + spent;
}

function ownUnits(battle) {
  return battle.slots.filter(unit => unit?.side === PLAYER);
}

function adviceText(battle) {
  const advice = battle.playerAdvice();
  const type = advice >> 2;
  const line = type === ADVICE.DEFAULT && !ownUnits(battle).some(unit => unit.type === TYPE.CARRIER)
    ? 'LAUNCH C OR USE SCAN' : ADVICE_LINES[type];
  return line?.replace('*', (advice & 3) + 1);
}

function help(battle) {
  const advice = battle.result === RESULT.PLAYING ? adviceText(battle) : undefined;
  return advice ? [...HELP, `TIP: ${advice}`] : HELP;
}

function selectUnit(battle, selector, order) {
  const relevant = ownUnits(battle).filter(unit => !order.types || order.types.includes(unit.type));
  const matches = selector
    ? relevant.filter(unit => unit.type === UNITS.get(selector) || unitId(unit) === selector)
    : relevant;
  if (matches.length === 1) return matches[0];
  const ready = order.ready ? matches.filter(unit => order.ready(battle, unit)) : matches;
  if (ready.length === 1) return ready[0];
  if (!matches.length) return 'NO MATCHING OWN UNIT';
  return `CHOOSE UNIT: ${(ready.length ? ready : matches).map(unitId).join(' ')}`;
}

function radar(battle) {
  const sectors = [0, 1, 2];
  const visible = battle.slots.filter(unit => unit && battle.visibleTo(unit, PLAYER));
  const contacts = (sector, side) => visible.filter(unit => unit.sector === sector && unit.side === side);
  const own = sectors.map(sector => contacts(sector, PLAYER));
  const sim = sectors.map(sector => contacts(sector, SIM).map(unit => UNIT_LETTERS[unit.type]));
  const row = cells => cells.map(text => text.padEnd(10)).join('|');
  const ownContacts = units => units.map(unit => (unitId(unit) + unitStatusMarks(unit)).padEnd(3).slice(0, 3)).join('');
  return [
    row(sectors.map(sector => `YOU S${sector + 1}`)),
    row(own.map(units => ownContacts(units.slice(0, 3)) || '-')),
    row(own.map(units => ownContacts(units.slice(3)))),
    row(sim.map(units => `SIM ${units.join('') || '-'}`)),
    `HQ ${battle.hits.join('-')}/${battle.winLimit} RSV J ${battle.jetReserve.join('-')} D ${battle.droneReserve.join('-')}`.padEnd(32),
  ];
}

function units(battle) {
  const lines = ownUnits(battle).map(unit => {
    const id = unitId(unit) + unitStatusMarks(unit);
    const details = [];
    if (unit.damaged) details.push('DAMAGED', 'REPAIR S1');
    else if (unit.repairedAtHome) details.push('REPAIRED');
    if (unit.fired || unit.hqSpent) details.push('HQ SPENT');
    if (unit.type === TYPE.SUB && battle.visibleTo(unit, SIM)) details.push('EXPOSED');
    if (unit.interceptSpent) details.push('INTERCEPT SPENT');
    return [id, `S${unit.sector + 1}`, details.join(' / ') || 'READY'].join(' ');
  });
  if (!lines.length) lines.push('NO OWN UNITS ON RADAR');
  const simContacts = battle.slots.filter(unit => unit?.side === SIM && battle.visibleTo(unit, PLAYER));
  const sectors = [0, 1, 2].map(sector => {
    const marks = simContacts.filter(unit => unit.sector === sector)
      .map(unit => UNIT_LETTERS[unit.type] + unitStatusMarks(unit));
    return `S${sector + 1}:${marks.join(',') || '-'}`;
  });
  lines.push(`SIM ${sectors.join(' ')}`);
  return lines;
}

function matchReport(battle) {
  if (battle.result === RESULT.PLAYING) return ['MATCH REPORT AT END OF MATCH'];
  const result = {
    [RESULT.WIN]: 'YOU WIN',
    [RESULT.LOSS]: 'SIM WINS',
    [RESULT.DRAW]: 'MATCH DRAWN',
  };
  const winner = battle.result === RESULT.WIN ? PLAYER : SIM;
  const shot = battle.result === RESULT.DRAW ? undefined : battle.lastScoringShot[winner];
  const lines = [
    result[battle.result],
    `HQ HITS YOU ${battle.hits[PLAYER]} / SIM ${battle.hits[SIM]}`,
    `INTERCEPTS YOU ${battle.interceptions[PLAYER]} / SIM ${battle.interceptions[SIM]}`,
  ];
  if (shot) {
    const method = shot.method === HQ_METHOD.BOMBER ? 'BOMBER' : 'SUB';
    lines.push(`WINNING ${method} STRIKE FROM S${shot.launchSector + 1}`);
    if (method === 'SUB') lines.push(`SUB ${shot.visibleAtLaunch ? 'EXPOSED' : 'HIDDEN'} AT LAUNCH`);
  }
  return lines;
}

function interfaceCommand(command) {
  const text = command.trim().toUpperCase().replace(/\s+/g, ' ');
  const alias = [...ALIASES].find(([name]) => text === name || text.startsWith(name + ' '));
  const normalized = alias ? alias[1] + text.slice(alias[0].length) : text;
  const [verb, selector = '', carrier = '', ...extra] = normalized.split(' ');
  return { verb, selector, carrier, extra };
}

export class NavalTeletype {
  constructor({ archive } = {}) {
    this.now = 0;
    this.battle = new NavalBomberTurns({
      clock: () => this.now, winLimit: DEFAULT_WIN_LIMIT, archive, client: 'BASIC',
    });
  }

  send(command, argument = 0, operation = 0) {
    return this.battle.answer(Buffer.from([MAGIC, BOMBER_VERSION, command, argument, operation, 0, 0, 0]));
  }

  resolveTurn(scanned = false, engagedDrone) {
    const { battle } = this;
    const lines = [];
    let reportedPlan;
    // Step at the original 50 Hz cadence, without real-time animation waits.
    for (let frames = 0; battle.phase !== PHASE.PLAYER && frames < 1800; frames++) {
      const { phase, eventSequence, simPlan } = battle;
      if (phase === PHASE.SIM_REPORT && simPlan !== reportedPlan) {
        const { type, sector } = simPlan;
        lines.push(`SIM: ${REPORT_LINES[type].replace('*', sector + 1)}`);
        reportedPlan = simPlan;
      }
      battle.tickTurn(this.now);
      this.now += 20;
      if (eventSequence === battle.eventSequence) continue;
      const droneDown = phase === PHASE.PLAYER_CHAIN && battle.event === EVENT.JET_WON
        && engagedDrone && battle.slots[engagedDrone.slot] !== engagedDrone;
      const line = droneDown ? `ENEMY DRONE DOWN IN S${engagedDrone.sector + 1}` : EVENT_LINES[battle.event];
      if (line) lines.push(line);
      if (scanned && phase === PHASE.PLAYER_CHAIN && battle.event === EVENT.RADAR_SWEEP
        && !lines.includes(EVENT_LINES[EVENT.REVEAL])) {
        const sectors = [0, 1].filter(sector => battle.slots.some(unit => unit?.type === TYPE.SUB
          && unit.side === SIM && unit.sector === sector && battle.isTrackedByScan(unit, PLAYER)));
        lines.push(sectors.length ? `SUB CONTACT IN ${sectors.map(sector => `S${sector + 1}`).join('/')}`
          : 'NO SUB CONTACTS IN S1/S2');
      }
    }
    return lines;
  }

  display(announceEnd = false) {
    const { battle } = this;
    if (battle.phase !== PHASE.PLAYER) return ['TURN STILL RESOLVING - USE MAP'];
    const lines = radar(battle);
    if (battle.result !== RESULT.PLAYING) {
      lines.push(...matchReport(battle));
      if (announceEnd) lines.push(MATCH_COMPLETE);
    }
    return lines;
  }

  start(mode) {
    const lines = [`SCOPR NAVAL-AIR / ${mode} SIM`];
    this.send(COMMAND.START, mode === 'DEFEND' ? 0 : 1);
    if (mode === 'DEFEND') lines.push('SIM OPENS WITH A CARRIER', ...this.resolveTurn());
    else lines.push('YOUR CARRIER IS READY IN S1');
    return [...lines, ...this.display()];
  }

  order(verb, selector, carrier, extra) {
    if (extra.length || (carrier && !(verb === 'LAUNCH' && UNITS.get(selector) === TYPE.JET))) {
      return 'INVALID ARGUMENTS - TYPE HELP';
    }
    if (verb === 'SCAN') {
      return selector ? 'TYPE SCAN TO SWEEP S1/S2' : this.send(COMMAND.SCAN);
    }
    if (verb === 'LAUNCH') {
      const type = UNITS.get(selector);
      if (type === undefined) return 'LAUNCH B, D, S, C OR J';
      if (type !== TYPE.JET) return this.send(COMMAND.LAUNCH, type);
      verb = 'LAUNCH J';
      selector = carrier;
    }
    if (!Object.hasOwn(ACTION_ORDERS, verb)) return 'UNKNOWN COMMAND - TYPE HELP';
    const order = ACTION_ORDERS[verb];
    if (order.unitRequired && !selector) return `USE ${verb} WITH A UNIT ID`;
    const unit = selectUnit(this.battle, selector, order);
    if (typeof unit === 'string') return unit;
    const action = typeof order.action === 'function' ? order.action(unit) : order.action;
    if (action === ACTION.ADVANCE && unit.type === TYPE.CARRIER && unit.sector === 1) {
      return 'CARRIER CANNOT ADVANCE PAST S2';
    }
    return this.send(COMMAND.ACTION, unit.slot, action);
  }

  command(command) {
    const { verb, selector, carrier, extra } = interfaceCommand(command);
    if (!selector) {
      if (verb === 'HELP') return help(this.battle);
      if (verb === 'MAP') return [...this.resolveTurn(), ...this.display()];
      if (verb === 'REPORT') return matchReport(this.battle);
      if (verb === 'UNITS') return units(this.battle);
    }
    if (this.battle.result !== RESULT.PLAYING) return [MATCH_COMPLETE];
    const previousEvent = this.battle.eventSequence;
    const reply = this.order(verb, selector, carrier, extra);
    if (typeof reply === 'string') return [reply];
    if (reply[2] !== STATUS.OK) {
      return [reply[2] === STATUS.BUSY ? 'UNITS BUSY OR NO FREE SLOT' : 'ORDER DENIED - SEE UNITS OR HELP'];
    }
    const scanned = verb === 'SCAN';
    const opening = scanned ? 'YOU: SCAN S1/S2'
      : previousEvent === reply[6] ? 'ORDER ACCEPTED' : EVENT_LINES[reply[5]];
    const engagedDrone = previousEvent !== reply[6] && reply[5] === EVENT.ENGAGING_DRONE
      ? this.battle.fights.at(-1)?.participants[1] : undefined;
    const lines = opening ? [opening] : [];
    return [...lines, ...this.resolveTurn(scanned, engagedDrone), ...this.display(true)];
  }
}

export function createWorker({ archive } = {}) {
  const sessions = new Map();
  return ({ op, sid, mode, command, sids }) => {
    if (op === 'prune') {
      for (const expired of sids) sessions.delete(expired);
      return { lines: [] };
    }
    if (!/^[0-9A-F]{6}$/.test(sid)) return { lines: ['INVALID SESSION ID'] };
    if (op === 'start') {
      if (mode !== 'ATTACK' && mode !== 'DEFEND') return { lines: ['CHOOSE ATTACK OR DEFEND'] };
      const session = new NavalTeletype({ archive });
      const lines = session.start(mode);
      sessions.set(sid, session);
      return { lines };
    }
    if (op === 'drop') {
      sessions.delete(sid);
      return { lines: [] };
    }
    const session = sessions.get(sid);
    if (!session) return { lines: ['SESSION EXPIRED - TYPE NEW'] };
    if (op !== 'command' || typeof command !== 'string') return { lines: ['UNKNOWN COMMAND - TYPE HELP'] };
    return { lines: session.command(command) };
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = createWorker({ archive: createNavalMatchArchive() });
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    let reply;
    try {
      reply = run(JSON.parse(line));
    } catch (error) {
      console.error('NAVAL-AIR teletype:', error.message);
      reply = { error: 'ENGINE' };
    }
    process.stdout.write(JSON.stringify(reply) + '\n');
  }
}
