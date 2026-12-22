#!/usr/bin/env python3
"""Exercise the local wizard under a POSIX controlling terminal, without Minimax."""
import errno
import json
import os
from pathlib import Path
import pty
import select
import signal
import stat
import subprocess
import tempfile
import time

SCRIPT = Path(__file__).resolve().parents[1] / 'skills/minimax/scripts/minimax.cjs'
KEYS = ['MINIMAX_CLIENT_ID', 'MINIMAX_CLIENT_SECRET', 'MINIMAX_USERNAME', 'MINIMAX_PASSWORD']
VALUES = [b'dummy-client-id', b'dummy-client-secret', b'dummy-user', b'dummy-password']


def wizard(env, exchanges):
    pid, fd = pty.fork()
    if pid == 0:
        os.execvpe('node', ['node', str(SCRIPT), 'setup'], env)
    output = b''
    deadline = time.monotonic() + 8
    reaped = False

    def read():
        remaining = max(0, deadline - time.monotonic())
        assert select.select([fd], [], [], remaining)[0], 'wizard timed out'
        try:
            return os.read(fd, 4096)
        except OSError as error:
            if error.errno == errno.EIO:
                return b''
            raise

    try:
        for prompt, answer in exchanges:
            while prompt not in output:
                chunk = read()
                assert chunk, 'wizard exited before prompting'
                output += chunk
            os.write(fd, answer)
        while chunk := read():
            output += chunk
        _, status = os.waitpid(pid, 0)
        reaped = True
        return os.waitstatus_to_exitcode(status), output
    finally:
        os.close(fd)
        if not reaped:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            os.waitpid(pid, 0)


def prompt(key):
    return f'{key} (hidden): '.encode()


with tempfile.TemporaryDirectory() as directory:
    file = Path(directory) / 'minimax.env'
    env = {k: v for k, v in os.environ.items() if k not in KEYS}
    env['MINIMAX_ENV_FILE'] = str(file)
    for key in (b'\x03', b'\x04'):
        code, output = wizard(env, [(prompt(KEYS[0]), VALUES[0] + b'\n'), (prompt(KEYS[1]), key)])
        assert code != 0 and not file.exists(), (code, output)
        assert VALUES[0] not in output
    code, output = wizard(env, [(prompt(k), v + b'\n') for k, v in zip(KEYS, VALUES)])
    assert code == 0 and not any(v in output for v in VALUES)
    assert stat.S_IMODE(file.stat().st_mode) == 0o600
    original = file.read_bytes()
    code, output = wizard(env, [])
    assert code != 0 and b'already exists' in output and file.read_bytes() == original
    config = subprocess.run(['node', SCRIPT, 'config-status'], env={**env, KEYS[0]: 'override'}, capture_output=True, check=True)
    result = json.loads(config.stdout)
    assert result == {'configured': True, 'sources': {KEYS[0]: 'environment', **dict.fromkeys(KEYS[1:], 'protected-file')}, 'missing': [], 'authenticationAttempted': False}
    assert not any(v in config.stdout for v in VALUES) and b'override' not in config.stdout
    file.unlink()
    config = subprocess.run(['node', SCRIPT, 'config-status'], env=env, capture_output=True)
    assert config.returncode == 2 and json.loads(config.stdout)['missing'] == KEYS

print('Minimax terminal setup tests passed.')
