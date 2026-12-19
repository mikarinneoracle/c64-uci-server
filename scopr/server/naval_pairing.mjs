import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createSocketServer, isIP, isIPv4 } from 'node:net';
import { performance } from 'node:perf_hooks';

export const PAIR_MAGIC = 0x50;
export const PAIR_VERSION = 1;
export const PAIR_TOKEN_BYTES = 16;
export const PAIR_OVERHEAD_BYTES = 5;
export const PAIR_COMMAND = Object.freeze({ BEGIN: 1, CHECK: 2, PLAY: 3 });
export const PAIR_STATUS = Object.freeze({ OK: 0, WAIT: 1, MISSING: 2, BUSY: 3, INVALID: 4, DISABLED: 5, VERSION: 6 });
const PAIR_TTL_MS = 120_000;
const PENDING_LIMIT = 15;
const IP_PENDING_LIMIT = 3;
const IP_ISSUE_LIMIT = 5;
const CODE_LIMIT = 2_048;
const HTTP_TIMEOUT_MS = 3_000;
const MAX_BODY_BYTES = 64;

export function pairingCRC(bytes) {
  let crc = 0xff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc << 1) ^ (crc & 0x80 ? 0x07 : 0)) & 0xff;
    }
  }
  return crc;
}

export function pairingFrame(command, payload) {
  const frame = Buffer.alloc(PAIR_OVERHEAD_BYTES + payload.length);
  frame.set([PAIR_MAGIC, PAIR_VERSION, command, payload.length]);
  payload.copy(frame, 4);
  frame[frame.length - 1] = pairingCRC(frame.subarray(0, -1));
  return frame;
}

export class NavalPairing {
  constructor({ clock = () => performance.now() } = {}) {
    this.clock = clock;
    this.pending = new Map();
    this.codes = new Map();
  }

  prune(now) {
    for (const [code, entry] of this.codes) {
      if (now < entry.expires) break;
      this.codes.delete(code);
      this.pending.delete(entry.id.toString('hex'));
      entry.token?.fill(0);
    }
  }

  begin(address, channel = 'graphical') {
    const now = this.clock();
    this.prune(now);
    if (this.pending.size >= PENDING_LIMIT || this.codes.size >= CODE_LIMIT) {
      return { status: PAIR_STATUS.BUSY };
    }
    const fromAddress = entry => entry.address === address;
    if ([...this.pending.values()].filter(fromAddress).length >= IP_PENDING_LIMIT
      || [...this.codes.values()].filter(fromAddress).length >= IP_ISSUE_LIMIT) {
      return { status: PAIR_STATUS.BUSY };
    }
    let code;
    do { code = String(randomInt(1_000_000)).padStart(6, '0'); } while (this.codes.has(code));
    const id = randomBytes(PAIR_TOKEN_BYTES);
    const entry = { id, address, channel, expires: now + PAIR_TTL_MS, verified: false, token: null };
    this.pending.set(id.toString('hex'), entry);
    this.codes.set(code, entry);
    return { status: PAIR_STATUS.OK, data: Buffer.concat([Buffer.from(code, 'ascii'), id]) };
  }

  verify(code) {
    this.prune(this.clock());
    const entry = this.codes.get(code);
    if (!entry || entry.verified) return false;
    entry.verified = true;
    entry.token = randomBytes(PAIR_TOKEN_BYTES);
    return true;
  }

  check(id, address, channel = 'graphical') {
    this.prune(this.clock());
    const entry = this.pending.get(id.toString('hex'));
    if (!entry || entry.address !== address || entry.channel !== channel) return { status: PAIR_STATUS.MISSING };
    if (!entry.token) return { status: PAIR_STATUS.WAIT };
    return { status: PAIR_STATUS.OK, data: Buffer.from(entry.token) };
  }

  matchTicket(token, address, channel = 'graphical') {
    this.prune(this.clock());
    for (const [ticket, entry] of this.pending) {
      if (entry.address === address && entry.channel === channel && entry.token && timingSafeEqual(entry.token, token)) return ticket;
    }
    return undefined;
  }

  consume(ticket) {
    const entry = this.pending.get(ticket);
    entry.token.fill(0);
    entry.token = null;
    this.pending.delete(ticket);
  }
}

// The BASIC server shares the code namespace via a socket in a private directory.
export function createBasicPairingSocket(pairing) {
  function handle({ op, address, key }) {
    if (!isIP(address)) return { status: PAIR_STATUS.INVALID };
    if (op === 'begin') {
      const result = pairing.begin(address, 'basic');
      if (!result.data) return result;
      return { status: result.status, code: result.data.subarray(0, 6).toString('ascii'),
        key: result.data.subarray(6).toString('hex') };
    }
    if (typeof key !== 'string' || !/^[0-9a-f]{32}$/i.test(key)) return { status: PAIR_STATUS.INVALID };
    const bytes = Buffer.from(key, 'hex');
    if (op === 'check') {
      const result = pairing.check(bytes, address, 'basic');
      return { status: result.status, key: result.data?.toString('hex') };
    }
    if (op === 'consume') {
      const ticket = pairing.matchTicket(bytes, address, 'basic');
      if (!ticket) return { status: PAIR_STATUS.MISSING };
      pairing.consume(ticket);
      return { status: PAIR_STATUS.OK };
    }
    return { status: PAIR_STATUS.INVALID };
  }

  return createSocketServer(socket => {
    let request = '';
    socket.setEncoding('ascii');
    socket.setTimeout(1_000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('data', chunk => {
      request += chunk;
      if (request.length > 256) return socket.destroy();
      if (!request.endsWith('\n')) return;
      socket.pause();
      let reply;
      try {
        reply = handle(JSON.parse(request));
      } catch {
        reply = { status: PAIR_STATUS.INVALID };
      }
      socket.end(JSON.stringify(reply) + '\n');
    });
  });
}

function isPrivateIPv4(host) {
  if (!isIPv4(host)) return false;
  const [first, second] = host.split('.').map(Number);
  return first === 127 || first === 10 || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168);
}

export function loadNavalPairingConfig(env = process.env) {
  const { SCOPR_VERIFY_HOST: host, SCOPR_VERIFY_PORT: rawPort, SCOPR_VERIFY_SECRET: secret,
    SCOPR_VERIFY_PEER: peer } = env;
  const required = env.SCOPR_PAIRING_REQUIRED === '1';
  if (host === undefined && secret === undefined && rawPort === undefined && peer === undefined && !required) return null;
  if (typeof host !== 'string' || !isPrivateIPv4(host)) {
    throw new Error('SCOPR_VERIFY_HOST must be an explicit private or loopback IPv4 address');
  }
  const port = rawPort === undefined ? 19840 : Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('Invalid SCOPR_VERIFY_PORT');
  if (!secret || secret.length > 256 || /[^!-~]/.test(secret)) throw new Error('Invalid or missing SCOPR_VERIFY_SECRET');
  if (peer !== undefined && !isPrivateIPv4(peer)) throw new Error('Invalid SCOPR_VERIFY_PEER');
  return { host, port, secret, required, ...(peer === undefined ? {} : { peer }) };
}

export function createPairingVerifier(pairing, secret) {
  const digest = value => createHash('sha256').update(value, 'utf8').digest();
  const expected = digest(secret);
  const reply = (response, status) => {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
    response.end(status === 200 ? '{"ok":true}' : '{"ok":false}');
  };

  const server = createServer({ headersTimeout: HTTP_TIMEOUT_MS, requestTimeout: HTTP_TIMEOUT_MS,
    maxHeaderSize: 4096 }, (request, response) => {
    if (request.method !== 'POST' || request.url !== '/internal/verify') return reply(response, 404);
    const supplied = request.headers['x-internal-secret'];
    if (typeof supplied !== 'string' || !timingSafeEqual(expected, digest(supplied))) return reply(response, 403);
    if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json'
      || Number(request.headers['content-length'] ?? 0) > MAX_BODY_BYTES) return reply(response, 400);

    let body = Buffer.alloc(0);
    request.on('error', () => response.destroy());
    request.on('data', chunk => {
      if (body.length + chunk.length > MAX_BODY_BYTES) {
        request.pause();
        reply(response, 400);
        return;
      }
      body = Buffer.concat([body, chunk]);
    });
    request.on('end', () => {
      if (response.writableEnded) return;
      let payload;
      try { payload = JSON.parse(body.toString('utf8')); } catch { return reply(response, 400); }
      if (typeof payload?.code !== 'string' || payload.code.length !== 6 || !/^\d{6}$/.test(payload.code)) {
        return reply(response, 400);
      }
      return reply(response, pairing.verify(payload.code) ? 200 : 404);
    });
  });
  server.maxConnections = 16;
  server.maxRequestsPerSocket = 1;
  server.on('connection', socket => {
    const deadline = setTimeout(() => socket.destroy(), HTTP_TIMEOUT_MS);
    socket.once('close', () => clearTimeout(deadline));
  });
  // Node's default 100 Continue handling waits for a body before checking the secret.
  server.on('checkContinue', (_request, response) => reply(response, 400));
  return server;
}
