"""Output queues and Node worker transport for the SCOPR terminal."""

from __future__ import annotations


from collections import deque
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
from select import select
import subprocess
import socket
from time import monotonic, sleep
from uuid import UUID


WORKER_PATH = Path(__file__).with_name('naval_teletype.mjs')
RESPONSE_TIMEOUT = 1.0
MAX_RESPONSE_BYTES = 8192


def build_uuid(value):
    if not isinstance(value, str) or len(value) != 36:
        return None
    try:
        version = UUID(value)
    except ValueError:
        return None
    return version if version.int and str(version) == value.lower() else None


def latest_basic_build():
    fallback = build_uuid(os.environ.get('SCOPR_LATEST_BASIC_UUID'))
    path = Path(os.environ.get('SCOPR_CONFIG_PATH', '/data/config.json'))
    try:
        wait = float(os.environ.get('SCOPR_CONFIG_WAIT_SECONDS', '0'))
    except ValueError:
        wait = 0
    deadline = monotonic() + (max(0, wait) if wait < float('inf') else 0)
    while True:
        try:
            config = json.loads(path.read_text(encoding='utf-8'))
            naval = config.get('naval') if isinstance(config, dict) else None
            if isinstance(naval, dict) and 'latest_basic_uuid' in naval:
                return build_uuid(naval['latest_basic_uuid'])
            return fallback
        except FileNotFoundError:
            if monotonic() >= deadline:
                return fallback
            sleep(0.25)
        except (OSError, ValueError):
            return fallback


def scopr_start_options(arguments):
    if not arguments:
        return 'ATTACK', None
    if len(arguments) > 2 or arguments[0] not in ('ATTACK', 'DEFEND'):
        return None
    # Malformed build metadata is treated as an unidentified build.
    return arguments[0], build_uuid(arguments[1]) if len(arguments) == 2 else None


@dataclass
class ScoprSession:
    touched: float
    lines: deque[str] = field(default_factory=deque)

    token_digest: bytes | None = None

    def next_line(self, sid):
        line = self.lines.popleft() if self.lines else ''
        marker = 'LINE' if self.lines else 'END'
        return f'{sid}:SCOPR:{marker}:{line}'


class ScoprWorker:
    def __init__(self):
        self.process = None

    def request(self, **message):
        if self.process is None:
            self.process = subprocess.Popen(
                ['node', str(WORKER_PATH)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                bufsize=0,
            )
        self.process.stdin.write(json.dumps(message).encode('ascii') + b'\n')
        self.process.stdin.flush()

        deadline = monotonic() + RESPONSE_TIMEOUT
        data = bytearray()
        stdout = self.process.stdout
        while not data.endswith(b'\n'):
            remaining = deadline - monotonic()
            if remaining <= 0 or not select([stdout], [], [], remaining)[0]:
                raise TimeoutError('SCOPR engine response timed out')
            chunk = os.read(stdout.fileno(), 4096)
            if not chunk:
                raise ConnectionError('SCOPR engine disconnected')
            data.extend(chunk)
            if len(data) > MAX_RESPONSE_BYTES:
                raise ValueError('SCOPR engine response too large')

        reply = json.loads(data)
        lines = reply.get('lines') if isinstance(reply, dict) else None
        if not isinstance(lines, list) or any(
            not isinstance(line, str) or len(line) > 40
            or any(not ' ' <= char <= '~' for char in line)
            for line in lines
        ):
            raise ValueError('Invalid SCOPR engine response')
        return lines

    def close(self):
        if self.process is None:
            return
        process, self.process = self.process, None
        process.stdin.close()
        try:
            process.wait(timeout=0.25)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        finally:
            process.stdout.close()


class BasicPairing:
    def __init__(self, path):
        self.path = path

    def request(self, op, address, key=None):
        data = json.dumps(dict(op=op, address=address, key=key)).encode('ascii') + b'\n'
        try:
            with socket.socket(socket.AF_UNIX) as connection:
                connection.settimeout(0.5)
                connection.connect(self.path)
                connection.sendall(data)
                with connection.makefile('rb') as reply:
                    return json.loads(reply.readline(256))
        except (OSError, ValueError):
            return {'status': 5}
