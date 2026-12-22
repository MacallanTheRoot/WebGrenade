#!/usr/bin/env python3
"""Archive verified Codex JSONL from this checkout or its linked worktrees."""

import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import uuid


REPO = Path(__file__).resolve().parent.parent
SECRET_KEYS = (
    r'(?:[\w-]*[_-])?(?:authorization|password|passwd|secret|token|api[_-]?key|'
    r'access[_-]?key(?:[_-]?id)?|private[_-]?key|client[_-]?secret|cookie|set-cookie)'
    r'|(?:x[-_])?(?:rapid)?api[-_]?key|(?:access|refresh|auth|private)token'
)
SECRET_FIELD = re.compile(rf'^(?:{SECRET_KEYS})$', re.IGNORECASE)
SECRET_LINE = re.compile(
    rf'(?i)(\b(?:authorization|proxy-authorization|cookie|set-cookie)["\']?\s*:)'
    r'[^\r\n]+',
)
SECRET_ASSIGNMENT = re.compile(
    rf'''(?i)(\b(?:{SECRET_KEYS})["']?\s*[:=]\s*)(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s,;"'&<>]+)'''
)
KNOWN_SECRET = re.compile(
    r'(?i)\b(?:bearer|basic)\s+[a-z0-9._~+/=-]+|'
    r'\b(?:github_pat_|gh[pousr]_|sk-(?:proj-|ant-)?|xox[baprs]-|AIza)[a-z0-9_-]{12,}|'
    r'\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|'
    r'\beyJ[a-z0-9_-]+\.eyJ[a-z0-9_-]+\.[a-z0-9_-]+|'
    r'-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----',
    re.DOTALL,
)
URL_CREDENTIALS = re.compile(r'(://)[^\s/@]+:[^\s/@]+@')
REDACTED = '[REDACTED]'


def redact(value):
    if isinstance(value, dict):
        return {key: REDACTED if SECRET_FIELD.fullmatch(key) else redact(item)
                for key, item in value.items()}
    if isinstance(value, list):
        return [redact(item) for item in value]
    if isinstance(value, str):
        value = KNOWN_SECRET.sub(REDACTED, value)
        value = SECRET_LINE.sub(r'\1 [REDACTED]', value)
        value = SECRET_ASSIGNMENT.sub(r'\1[REDACTED]', value)
        return URL_CREDENTIALS.sub(r'\1[REDACTED]@', value)
    return value


def common_git_dir(cwd):
    result = subprocess.run(
        ['git', '-C', str(cwd), 'rev-parse', '--path-format=absolute', '--git-common-dir'],
        capture_output=True, text=True, check=True,
    )
    return Path(result.stdout.strip()).resolve()


def private_directory(path):
    if path.is_symlink():
        raise ValueError('symlink evidence directories are unsupported')
    path.mkdir(mode=0o700, exist_ok=True)
    if path.stat().st_uid != os.getuid():
        raise ValueError('evidence directory belongs to another user')
    path.chmod(0o700)


def atomic_write(path, content):
    fd, pending = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as output:
            output.write(content)
            output.flush()
            os.fsync(output.fileno())
        os.replace(pending, path)
    finally:
        Path(pending).unlink(missing_ok=True)


def write_checksums(directory):
    rows = []
    for path in sorted(directory.iterdir()):
        if not path.is_file() or path.is_symlink() or path.name.startswith('.'):
            continue
        if path.name == 'SHA256SUMS':
            continue
        with path.open('rb') as content:
            rows.append(f'{hashlib.file_digest(content, "sha256").hexdigest()}  {path.name}\n')
    atomic_write(directory / 'SHA256SUMS', ''.join(rows).encode())


def find_transcript(session_id):
    codex_home = Path(os.environ.get('CODEX_HOME') or Path.home() / '.codex')
    matches = [path for subdir in ('sessions', 'archived_sessions')
               for path in (codex_home / subdir).rglob(f'rollout-*-{session_id}.jsonl')]
    if len(matches) > 1:
        raise ValueError('multiple transcript paths match this UUID; specify --transcript')
    return matches[0] if matches else None


def archive(session_id, cwd, transcript, evidence, root=None):
    session_id = str(uuid.UUID(session_id))
    common = common_git_dir(REPO)
    if common_git_dir(cwd) != common:
        raise ValueError('working directory belongs to a different repository')
    source = Path(transcript).resolve() if transcript else find_transcript(session_id)
    if source is None:
        return None
    if evidence and not re.fullmatch(r'WG-[0-9]{3,}|UNASSIGNED', evidence):
        raise ValueError('invalid evidence identifier')
    root = root or common.parent.with_name(common.parent.name + '-rollout')
    private_directory(root)
    name = f'session-{session_id}.jsonl'
    lock = os.open(root / '.archive.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock, 'rb') as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        snapshot = source.read_bytes()
        snapshot = snapshot[:snapshot.rfind(b'\n') + 1]
        records = [json.loads(line) for line in snapshot.splitlines()]
        first = records[0] if records else {}
        metadata = first.get('payload', {})
        if first.get('type') != 'session_meta' or metadata.get('id') != session_id:
            raise ValueError('transcript metadata does not match the session UUID')
        if not metadata.get('cwd') or common_git_dir(metadata['cwd']) != common:
            raise ValueError('transcript originated in a different repository')
        existing = [path.parent for path in root.glob(f'*/{name}') if path.is_file()]
        if len(existing) > 1:
            raise ValueError('session UUID already exists in multiple evidence directories')
        directory = existing[0] if existing else root / (evidence or 'UNASSIGNED')
        if evidence and directory.name != evidence:
            raise ValueError('session UUID is already assigned to another evidence directory')
        private_directory(directory)
        original = directory / name
        share = directory / f'session-{session_id}-share.jsonl'
        if source in (original, share) or original.is_symlink() or share.is_symlink():
            raise ValueError('transcript source must be separate from archive outputs')
        if original.exists() and not snapshot.startswith(original.read_bytes()):
            raise ValueError('live transcript diverged from the archived snapshot')
        shared = ''.join(json.dumps(redact(row), ensure_ascii=True) + '\n' for row in records)
        atomic_write(original, snapshot)
        atomic_write(share, shared.encode())
        with tempfile.TemporaryDirectory(dir=directory) as temp:
            latest = Path(temp) / 'latest.jsonl'
            latest.symlink_to(name)
            os.replace(latest, directory / 'latest.jsonl')
        write_checksums(directory)
        return original


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--hook', action='store_true')
    parser.add_argument('--session-id', default=os.environ.get('CODEX_SESSION_ID'))
    parser.add_argument('--transcript')
    parser.add_argument('--evidence', default=os.environ.get('WG_SESSION_ID'))
    args = parser.parse_args()
    try:
        if args.hook:
            payload = json.load(sys.stdin)
            if payload.get('hook_event_name') != 'Stop' or payload.get('stop_hook_active'):
                return 0
            if not payload.get('cwd') or not payload.get('session_id'):
                return 0
            if not payload.get('transcript_path') and not find_transcript(str(uuid.UUID(payload['session_id']))):
                return 0
            if common_git_dir(payload['cwd']) != common_git_dir(REPO):
                return 0
            archive(payload['session_id'], payload['cwd'], payload.get('transcript_path'), args.evidence)
            return 0
        if not args.session_id:
            parser.error('--session-id is required outside the source session')
        output = archive(args.session_id, Path.cwd(), args.transcript, args.evidence)
        if output is None:
            raise ValueError('no transcript matches the supplied UUID')
        print(output)
        return 0
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        # Some parser and system errors can include transcript contents or paths.
        summary = str(error) if type(error) is ValueError else type(error).__name__
        print(f'WebGrenade archive: {summary}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
