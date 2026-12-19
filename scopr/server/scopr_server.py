#!/usr/bin/env python3
"""C64 NET HAL reference server. Wire format: length, payload, CRC-8/SMBUS."""

import argparse
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from hashlib import sha256
from hmac import compare_digest
import logging
import os
import re
from random import SystemRandom
from logging.handlers import RotatingFileHandler
from secrets import token_hex
import selectors
import signal
import socket
import sys
from time import gmtime, monotonic

from scopr import BasicPairing, ScoprSession, ScoprWorker

MAX_PKTS_PER_SEC = 10
MAX_PACKET_BYTES = 128
MAX_REPLY_BYTES = 60
MAX_CLIENTS = 128
MAX_CLIENTS_PER_IP = 8
MAX_TRACKED_IPS = 4096
MAX_PENDING_REPLY_BYTES = 4096
IDLE_SECONDS = 120
CLEANUP_SECONDS = 30
MAX_LOG_BYTES = 1024 * 1024
SESSION_TTL_SECONDS = 30 * 60
MAX_SESSIONS = 1024
SESSION_ID = re.compile(r'[A-Z0-9_-]{1,32}')
SCOPR_ID = re.compile(r'[0-9A-F]{6}')
SCOPR_TOKEN = re.compile(r'[0-9A-F]{32}')
GUESSES = {
    'HANGMAN': re.compile(r'[A-Z]'),
    'MASTERMIND': re.compile(r'[0-9]{4}'),
}
WORDS = tuple("""
ANCHOR APPLE ARCADE AUTUMN BALLOON BANANA BEACH BEARDED BICYCLE BOTTLE BRIDGE
BUTTON CACTUS CAMERA CANDLE CARPET CASTLE CHEESE CHERRY CIRCLE CLOUD COOKIE
COPPER CORNER DESERT DRAGON EAGLE ENGINE FEATHER FIELD FLOWER FOREST FOSSIL
GARDEN GARLIC GUITAR HAMMER HARBOR HELMET HONEY ISLAND JACKET JUNGLE KETTLE
LADDER LEMON LIBRARY LIZARD MARKET MEADOW MIRROR MONKEY MOUNTAIN
NEEDLE OCEAN OLIVE ORANGE ORCHARD OTTER PAINT PANDA PEACH PENCIL PEPPER PLANET
POCKET POTATO PUZZLE RABBIT RAINBOW RIVER ROCKET SADDLE SAILOR SHADOW SHELL
SILVER SPIDER SPRING STATION STONE SUMMER THUNDER TICKET TIGER TOMATO TUNNEL
TURTLE VALLEY VIOLET WINDOW WINTER WOODEN YELLOW ZEBRA
""".split())
RANDOM = SystemRandom()
logger = logging.getLogger(__name__)


def crc8(data):
    crc = 0
    for byte in data:
        crc ^= byte
        for _ in range(8):
            crc = ((crc << 1) ^ (0x07 if crc & 0x80 else 0)) & 0xFF
    return crc


def sanitise(payload):
    printable = bytearray()
    for byte in payload:
        if 0xC1 <= byte <= 0xDA:
            byte &= 0x7F  # Shifted PETSCII letters.
        elif byte == 0xA0:
            byte = 0x20  # Shifted PETSCII space.
        if 0x20 <= byte <= 0x7E:
            printable.append(byte)
    return ' '.join(printable.decode('ascii').split()) or 'HELLO FROM C64'


@dataclass
class Session:
    secret: str
    tries: int
    touched: float
    guessed: set = field(default_factory=set)
    finished: bool = False

    def hangman(self, letter):
        if letter not in self.guessed:
            self.guessed.add(letter)
            if letter not in self.secret:
                self.tries -= 1
        revealed = ''.join(char if char in self.guessed else '_' for char in self.secret)
        if revealed == self.secret:
            self.finished = True
            return f'{self.secret}:WIN'
        if self.tries == 0:
            self.finished = True
            return f'{self.secret}:LOSE'
        return f'{revealed}:{self.tries}'

    def mastermind(self, guess):
        marks = ['+' if digit == target else '*' for digit, target in zip(guess, self.secret)]
        if marks == ['+'] * 4:
            self.finished = True
            return '++++:WIN'

        # Exact matches consume their positions first. An unmatched secret
        # digit can then mark at most one other occurrence in the guess.
        remaining = {digit for digit, mark in zip(self.secret, marks) if mark != '+'}
        for index, digit in enumerate(guess):
            if marks[index] != '+' and digit in remaining:
                marks[index] = '-'
                remaining.remove(digit)
        self.tries -= 1
        if self.tries == 0:
            self.finished = True
            return f'{self.secret}:LOSE'
        return f'{"".join(marks)}:{self.tries}'


class GameSessions:
    def __init__(self, pairing_required=False):
        self.sessions = {}
        self.scopr_worker = ScoprWorker()
        self.pairing_required = pairing_required
        self.pairing = BasicPairing(os.environ['SCOPR_BASIC_PAIRING_SOCKET']) if pairing_required else None

    def prune(self, now):
        expired_scopr = []
        for key, session in list(self.sessions.items()):
            if session.touched + SESSION_TTL_SECONDS <= now:
                del self.sessions[key]
                if key[1] == 'SCOPR':
                    expired_scopr.append(key[0])
        if expired_scopr:
            self.scopr_request(op='prune', sids=expired_scopr)

    def close(self):
        self.scopr_worker.close()

    def scopr_request(self, **message):
        try:
            return self.scopr_worker.request(**message)
        except (OSError, ValueError) as error:
            logger.warning('SCOPR engine error: %s', error)
            self.scopr_worker.close()
            for key in list(self.sessions):
                if key[1] == 'SCOPR':
                    del self.sessions[key]
            return None

    def new_id(self):
        while True:
            session_id = token_hex(3).upper()
            if all((session_id, game) not in self.sessions for game in (*GUESSES, 'SCOPR')):
                return session_id

    def start(self, game, now, session_id=None):
        key = (session_id, game)
        if key not in self.sessions and len(self.sessions) >= MAX_SESSIONS:
            self.prune(now)
            if len(self.sessions) >= MAX_SESSIONS:
                return f'{session_id}:{game}:NEW:ERR:FULL' if session_id else 'ERR:FULL'

        if session_id is None:
            session_id = self.new_id()
            key = (session_id, game)

        if game == 'HANGMAN':
            secret = RANDOM.choice(WORDS)
            tries = 6
            mask = '_' * len(secret)
        else:
            secret = ''.join(RANDOM.sample('0123456789', 4))
            tries = 10
            mask = '****'
        self.sessions[key] = Session(secret, tries, now)
        return f'{session_id}:{game}:NEW:{mask}:{tries}'

    def start_scopr(self, arguments, now, sid=None, token_digest=None):
        prefix = f'{sid}:SCOPR:' if sid else ''
        if len(arguments) > 1 or (arguments and arguments[0] not in ('ATTACK', 'DEFEND')):
            return f'{prefix}ERR:MODE'
        if sid is None and len(self.sessions) >= MAX_SESSIONS:
            self.prune(now)
            if len(self.sessions) >= MAX_SESSIONS:
                return 'ERR:FULL'

        sid = sid or self.new_id()
        mode = arguments[0] if arguments else 'ATTACK'
        lines = self.scopr_request(op='start', sid=sid, mode=mode)
        if not lines:
            return f'{prefix}ERR:ENGINE'
        session = ScoprSession(now, deque(lines), token_digest)
        self.sessions[sid, 'SCOPR'] = session
        return session.next_line(sid)

    def reply_scopr(self, sid, command, arguments, now, token_digest=None):
        prefix = f'{sid}:SCOPR:'
        if not SCOPR_ID.fullmatch(sid):
            return 'ERR:FORMAT'
        key = (sid, 'SCOPR')
        session = self.sessions.get(key)
        if session is not None and session.touched + SESSION_TTL_SECONDS <= now:
            del self.sessions[key]
            self.scopr_request(op='drop', sid=sid)
            session = None
        if session is None:
            return f'{prefix}ERR:MISSING'
        if session.token_digest is not None:
            if token_digest is None or not compare_digest(session.token_digest, token_digest):
                return f'{prefix}ERR:MISSING'
        elif token_digest is not None:
            return f'{prefix}ERR:MISSING'
        if command == 'NEW':
            if token_digest is not None:
                return f'{prefix}ERR:PAIR'
            return self.start_scopr(arguments, now, sid)
        if arguments or not command:
            return f'{prefix}ERR:FORMAT'

        session.touched = now
        if command == 'QUIT':
            del self.sessions[key]
            self.scopr_request(op='drop', sid=sid)
            return f'{prefix}END:SESSION CLOSED'
        if command == 'NEXT':
            return session.next_line(sid)
        if session.lines:
            return f'{prefix}ERR:READ NEXT'

        lines = self.scopr_request(op='command', sid=sid, command=command)
        if not lines:
            return f'{prefix}ERR:ENGINE'
        session.lines.extend(lines)
        return session.next_line(sid)

    def reply(self, message, now, address='127.0.0.1'):
        parts = [part.strip() for part in message.upper().split(':')]
        if parts == ['SCOPR', 'VERSION']:
            return f'SCOPR:VERSION:{2 if self.pairing or self.pairing_required else 1}'
        if parts == ['SCOPR', 'PAIR']:
            if not self.pairing:
                return 'ERR:DISABLED'
            result = self.pairing.request('begin', address)
            if result['status'] == 0:
                return f"PAIR:{result['key'].upper()}:{result['code']}"
            return 'ERR:BUSY' if result['status'] == 3 else 'ERR:DISABLED'
        if len(parts) == 3 and parts[:2] == ['SCOPR', 'CHECK']:
            if not self.pairing:
                return 'ERR:DISABLED'
            result = self.pairing.request('check', address, parts[2])
            if result['status'] == 0:
                return f"OK:{result['key'].upper()}"
            return {1: 'WAIT', 2: 'ERR:MISSING'}.get(result['status'], 'ERR:PAIR')
        if len(parts) >= 3 and SCOPR_TOKEN.fullmatch(parts[0]):
            token = parts[0]
            digest = sha256(bytes.fromhex(token)).digest()
            if parts[1:3] == ['SCOPR', 'NEW'] and self.pairing:
                arguments = parts[3:]
                if len(arguments) > 1 or (arguments and arguments[0] not in ('ATTACK', 'DEFEND')):
                    return 'ERR:MODE'
                self.prune(now)
                if len(self.sessions) >= MAX_SESSIONS:
                    return 'ERR:FULL'
                if self.pairing.request('consume', address, token)['status'] != 0:
                    return 'ERR:MISSING'
                return self.start_scopr(arguments, now, token_digest=digest)
            if len(parts) >= 4 and parts[2] == 'SCOPR':
                return self.reply_scopr(parts[1], parts[3], parts[4:], now, digest)
        if parts[:2] == ['SCOPR', 'NEW']:
            return 'ERR:PAIR' if self.pairing_required else self.start_scopr(parts[2:], now)
        if len(parts) >= 3 and parts[1] == 'SCOPR':
            if self.pairing_required:
                return 'ERR:PAIR'
            return self.reply_scopr(parts[0], parts[2], parts[3:], now)
        if len(parts) == 2 and parts[1] == 'NEW':
            game = parts[0]
            return self.start(game, now) if game in GUESSES else 'ERR:GAME'
        if len(parts) != 3 or not SESSION_ID.fullmatch(parts[0]):
            return 'ERR:FORMAT'

        session_id, game, move = parts
        guess_pattern = GUESSES.get(game)
        if guess_pattern is None:
            return 'ERR:GAME'
        if move == 'NEW':
            return self.start(game, now, session_id)
        if not guess_pattern.fullmatch(move):
            return 'ERR:INPUT'

        prefix = ':'.join(parts)
        key = (session_id, game)
        session = self.sessions.get(key)
        if session is not None and session.touched + SESSION_TTL_SECONDS <= now:
            del self.sessions[key]
            session = None
        if session is None:
            return f'{prefix}:ERR:MISSING'
        if session.finished:
            return f'{prefix}:ERR:ENDED'

        session.touched = now
        result = session.hangman(move) if game == 'HANGMAN' else session.mastermind(move)
        return f'{prefix}:{result}'


class RateLimiter:
    def __init__(self):
        # A deque is bounded by the number of frames admitted in a rolling second.
        self.recent = {}

    def admit(self, ip, now):
        timestamps = self.recent.get(ip)
        if timestamps is None:
            if len(self.recent) >= MAX_TRACKED_IPS:
                return False
            timestamps = self.recent[ip] = deque()
        while timestamps and timestamps[0] <= now - 1:
            timestamps.popleft()
        if len(timestamps) >= MAX_PKTS_PER_SEC:
            return False
        timestamps.append(now)
        return True

    def prune(self, now):
        for ip, timestamps in list(self.recent.items()):
            if timestamps[-1] <= now - CLEANUP_SECONDS:
                del self.recent[ip]


class Client:
    def __init__(self, sock, ip):
        self.socket = sock
        self.ip = ip
        self.incoming = bytearray()
        self.outgoing = bytearray()
        self.activity = monotonic()
        self.eof = False


class EchoServer:
    def __init__(self, selector, pairing_required):
        self.selector = selector
        self.clients = set()
        self.limiter = RateLimiter()
        self.games = GameSessions(pairing_required)
        self.hit_counter = 0
        self.invalid_frames = 0

    def accept(self, listener):
        conn, (ip, _) = listener.accept()
        if len(self.clients) >= MAX_CLIENTS or sum(
            client.ip == ip for client in self.clients
        ) >= MAX_CLIENTS_PER_IP:
            conn.close()
            return
        try:
            conn.setblocking(False)
            conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            client = Client(conn, ip)
            self.selector.register(conn, selectors.EVENT_READ, client)
        except OSError:
            conn.close()
            return
        self.clients.add(client)

    def close(self, client):
        self.selector.unregister(client.socket)
        client.socket.close()
        self.clients.remove(client)

    def read_frames(self, client):
        buffer = client.incoming
        offset = 0
        while offset < len(buffer):
            payload_length = buffer[offset]
            end = offset + payload_length + 2
            if end > len(buffer):
                break
            frame_start = offset
            offset = end
            if not self.limiter.admit(client.ip, monotonic()):
                continue
            if (
                payload_length <= MAX_PACKET_BYTES - 2
                and crc8(buffer[frame_start:end - 1]) == buffer[end - 1]
            ):
                self.queue_reply(client, buffer[frame_start + 1:end - 1])
            else:
                self.invalid_frames += 1
        del buffer[:offset]

    def queue_reply(self, client, payload):
        self.hit_counter += 1
        message = sanitise(payload)
        if ':' in message:
            text = self.games.reply(message, monotonic(), client.ip)
            error = text.startswith('ERR:') or ':ERR:' in text
        else:
            utc = datetime.now(timezone.utc).strftime('%H:%M:%S')
            text = f'OK #{self.hit_counter} [{utc} UTC] {message}'
            error = False
        reply = text.encode('ascii')[:MAX_REPLY_BYTES]
        frame = bytes([len(reply)]) + reply
        if len(client.outgoing) + len(frame) + 1 > MAX_PENDING_REPLY_BYTES:
            raise ConnectionError('Client is not reading its replies')
        client.outgoing.extend(frame)
        client.outgoing.append(crc8(frame))
        if error:
            logger.warning('Request #%d error=%s', self.hit_counter, text.rsplit(':', 1)[-1])
        elif 'SCOPR' in message.upper().split(':'):
            logger.info('Reply #%d game=SCOPR', self.hit_counter)
        elif ':' in message:
            _, game, move, _ = text.split(':', 3)
            logger.info('Reply #%d game=%s input=%s', self.hit_counter, game, move)
        else:
            logger.info('Reply #%d message=%s', self.hit_counter, message)

    def service(self, client, events):
        try:
            if events & selectors.EVENT_READ:
                try:
                    data = client.socket.recv(4096)
                except BlockingIOError:
                    data = None
                if data:
                    client.activity = monotonic()
                    client.incoming.extend(data)
                    self.read_frames(client)
                elif data == b'':
                    client.eof = True
            if events & selectors.EVENT_WRITE and client.outgoing:
                try:
                    sent = client.socket.send(client.outgoing)
                except BlockingIOError:
                    sent = 0
                if sent:
                    client.activity = monotonic()
                    del client.outgoing[:sent]
        except OSError:
            self.close(client)
            return

        mask = 0 if client.eof else selectors.EVENT_READ
        if client.outgoing:
            mask |= selectors.EVENT_WRITE
        if mask:
            self.selector.modify(client.socket, mask, client)
        else:
            self.close(client)

    def run(self, listener):
        self.selector.register(listener, selectors.EVENT_READ)
        cleanup_at = monotonic() + CLEANUP_SECONDS
        try:
            while True:
                for key, events in self.selector.select(timeout=1):
                    if key.data is None:
                        try:
                            self.accept(listener)
                        except (BlockingIOError, ConnectionAbortedError):
                            pass
                    else:
                        self.service(key.data, events)
                now = monotonic()
                if now >= cleanup_at:
                    self.limiter.prune(now)
                    self.games.prune(now)
                    for client in list(self.clients):
                        if now - client.activity >= IDLE_SECONDS:
                            self.close(client)
                    self.log_invalid_frames()
                    cleanup_at = now + CLEANUP_SECONDS
        finally:
            self.log_invalid_frames()
            for client in list(self.clients):
                self.close(client)
            self.games.close()

    def log_invalid_frames(self):
        if self.invalid_frames:
            logger.warning('Invalid frames dropped: %d', self.invalid_frames)
            self.invalid_frames = 0


def stop_server(_signum, _frame):
    raise KeyboardInterrupt


def configure_logging(filename):
    logger.setLevel(logging.INFO)
    logger.addHandler(logging.StreamHandler(sys.stdout))
    if filename:
        handler = RotatingFileHandler(filename, maxBytes=MAX_LOG_BYTES, backupCount=2, encoding='utf-8')
        formatter = logging.Formatter('%(asctime)s %(levelname)s %(message)s', '%Y-%m-%dT%H:%M:%SZ')
        formatter.converter = gmtime
        handler.setFormatter(formatter)
        logger.addHandler(handler)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    host = os.environ.get('SCOPR_TELETYPE_HOST', os.environ.get('WOPR2_HOST', '127.0.0.1'))
    parser.add_argument('--host', default=host, help='IPv4 bind address')
    parser.add_argument('--port', type=int, default=os.environ.get('SCOPR_TELETYPE_PORT', '19832'),
                        help='TCP listen port')
    parser.add_argument('--log-file', help='also write UTC logs to this file')
    pairing = parser.add_mutually_exclusive_group()
    pairing.add_argument('--require-pairing', dest='pairing_required', action='store_true',
                         help='require browser pairing via the configured verifier socket')
    pairing.add_argument('--no-pairing', dest='pairing_required', action='store_false',
                         help='allow games on a trusted LAN without browser pairing')
    parser.set_defaults(pairing_required=None)
    options = parser.parse_args()
    if options.pairing_required is None:
        setting = os.environ.get('SCOPR_REQUIRE_PAIRING', 'false').lower()
        if setting not in ('true', 'false'):
            parser.error('SCOPR_REQUIRE_PAIRING must be true or false')
        options.pairing_required = setting == 'true'
    if options.pairing_required and not os.environ.get('SCOPR_BASIC_PAIRING_SOCKET'):
        parser.error('--require-pairing needs SCOPR_BASIC_PAIRING_SOCKET')
    if not 1 <= options.port <= 65535:
        parser.error('--port must be between 1 and 65535')
    configure_logging(options.log_file)
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind((options.host, options.port))
        listener.listen()
        listener.setblocking(False)
        logger.info('SCOPR TELETYPE READY %s:%d', options.host, options.port)
        with selectors.DefaultSelector() as selector:
            EchoServer(selector, options.pairing_required).run(listener)


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, stop_server)
    try:
        main()
    except KeyboardInterrupt:
        pass
