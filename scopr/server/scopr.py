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
from time import monotonic


WORKER_PATH = Path(__file__).with_name('naval_teletype.mjs')
RESPONSE_TIMEOUT = 1.0
MAX_RESPONSE_BYTES = 8192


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
