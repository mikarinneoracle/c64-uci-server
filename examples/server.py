#!/usr/bin/env python3
"""C64 NET HAL reference server. Wire format: length, payload, CRC-8/SMBUS."""

import argparse
from collections import deque
from datetime import datetime, timezone
import logging
from logging.handlers import RotatingFileHandler
import selectors
import signal
import socket
import sys
from time import gmtime, monotonic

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
    return ' '.join(printable.decode('ascii').split()) or 'PING'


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
    def __init__(self, selector):
        self.selector = selector
        self.clients = set()
        self.limiter = RateLimiter()
        self.hit_counter = 0
        self.rate_drops = 0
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
            if not self.limiter.admit(client.ip, monotonic()):
                self.rate_drops += 1
            elif (
                0 < payload_length <= MAX_PACKET_BYTES - 2
                and crc8(buffer[offset:end - 1]) == buffer[end - 1]
            ):
                self.queue_reply(client, buffer[offset + 1:end - 1])
            else:
                self.invalid_frames += 1
            offset = end
        del buffer[:offset]

    def queue_reply(self, client, payload):
        self.hit_counter += 1
        utc = datetime.now(timezone.utc).strftime('%H:%M:%S')
        text = f'OK #{self.hit_counter} [{utc} UTC] {sanitise(payload)}'
        reply = text.encode('ascii')[:MAX_REPLY_BYTES]
        frame = bytes([len(reply)]) + reply
        if len(client.outgoing) + len(frame) + 1 > MAX_PENDING_REPLY_BYTES:
            raise ConnectionError('Client is not reading its replies')
        client.outgoing.extend(frame)
        client.outgoing.append(crc8(frame))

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
                    for client in list(self.clients):
                        if now - client.activity >= IDLE_SECONDS:
                            self.close(client)
                    logger.info(
                        'Status replies=%d rate_drops=%d invalid_frames=%d connections=%d',
                        self.hit_counter, self.rate_drops, self.invalid_frames, len(self.clients),
                    )
                    cleanup_at = now + CLEANUP_SECONDS
        finally:
            logger.info(
                'Stopped replies=%d rate_drops=%d invalid_frames=%d',
                self.hit_counter, self.rate_drops, self.invalid_frames,
            )
            for client in list(self.clients):
                self.close(client)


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
    parser.add_argument('--host', default='127.0.0.1', help='IPv4 bind address')
    parser.add_argument('--port', type=int, default=19832, help='TCP listen port')
    parser.add_argument('--log-file', help='also write UTC logs to this file')
    options = parser.parse_args()
    if not 1 <= options.port <= 65535:
        parser.error('--port must be between 1 and 65535')
    configure_logging(options.log_file)
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind((options.host, options.port))
        listener.listen()
        listener.setblocking(False)
        logger.info('Listening on TCP :%d', options.port)
        with selectors.DefaultSelector() as selector:
            EchoServer(selector).run(listener)


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, stop_server)
    try:
        main()
    except KeyboardInterrupt:
        pass
