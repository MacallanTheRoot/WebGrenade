#!/usr/bin/env python3
"""Archive verified Codex JSONL from this checkout or its linked worktrees."""

import argparse
from contextlib import contextmanager, nullcontext
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import uuid
import zipfile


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
WORK_ID = re.compile(r'(WG-(?:008[A-H]|[0-9]{3,12}))(?:-(R[1-9][0-9]{0,8}))?')
IMAGE_DATA = re.compile(r'data:image/[a-z+.0-9-]+;base64,[A-Za-z0-9+/_=-]+', re.I)
IMAGE_ATTACHMENT = re.compile(r'(\[Image #[0-9]+\]) path="[^"\n]+"')
REVISION = re.compile(r'R[1-9][0-9]{0,8}')
FLAT_REVISION_DIRECTORIES = {'WG-008E-R1', 'WG-008G-R1'}
PRIVATE_FIELDS = {'encrypted_content', 'image_url', 'audio_url'}
REVIEW_REPORTS = {
    'REPORT.md', 'BASELINE.md', 'FOCUS-ARCHITECTURE.md', 'RESOURCE-AUDIT.md',
    'FIREFOX-COMPATIBILITY.md', 'MCP-STATUS.md', 'SKILLS-STATUS.md', 'TEST-RESULTS.md',
    'MESSAGE-CONTRACTS.md', 'AUTHORIZATION-MATRIX.md', 'SECURITY-REVIEW.md', 'BROWSER-REGRESSION.md',
    'PACKAGE-VERIFICATION.md', 'ARCHIVE-VERIFICATION.md', 'CHANGES.patch', 'FOLLOW-UP.md',
    'EXTERNAL-SERVICE-INVENTORY.md', 'URL-POLICY.md', 'PRIVACY-DATA-FLOW.md',
    'PERMISSION-INVENTORY.md', 'HOST-ACCESS-DECISIONS.md', 'PERMISSION-LIFECYCLE.md',
    'PERMISSION-UX.md', 'PRIVACY-REVIEW.md', 'MANIFEST-COMPARISON.md',
}
WG005_REPORTS = {
    'TEST-ARCHITECTURE.md', 'TEST-MIGRATION.md', 'CI-VERIFICATION.md', 'CLEAN-CHECKOUT.md',
    'MANIFEST-VERIFICATION.md', 'CROSS-BROWSER-PARITY.md', 'REPRODUCIBILITY.md', 'COVERAGE.md',
    'DEPENDENCIES.md', 'LINT-RESULTS.md', 'STABILITY.md',
}

WG006_REPORTS = {
    'FOCUS-AUDIT.md', 'STATE-MACHINE.md', 'CLOCK-RECOVERY.md', 'ALARM-LIFECYCLE.md',
    'CONCURRENCY-REVIEW.md', 'STORAGE-MIGRATION.md', 'BLOCKING-RELIABILITY.md',
    'NOTIFICATION-REVIEW.md', 'POPUP-SYNCHRONIZATION.md', 'FAULT-INJECTION.md',
    'PERFORMANCE.md', 'COVERAGE.md', 'CLEAN-CHECKOUT.md',
}
WG007_REPORTS = {
    'PRE-MIGRATION-INVENTORY.md', 'ARCHITECTURE-AUDIT.md', 'ARCHITECTURE-DECISIONS.md',
    'MIGRATION-MAP.md', 'BROWSER-ADAPTERS.md', 'BUILD-SYSTEM.md', 'MANIFEST-EQUIVALENCE.md',
    'DISTRIBUTION-EQUIVALENCE.md', 'UPGRADE-COMPATIBILITY.md', 'REPRODUCIBILITY.md',
    'TEST-MIGRATION.md', 'COVERAGE.md', 'CI-VERIFICATION.md', 'CLEAN-CHECKOUT.md',
    'DEVELOPER-WORKFLOW.md', 'ARCHITECTURE-METRICS.md', 'WG-008-UI-HANDOFF.md',
}
WG008A_REPORTS = {
    'SKILL-INVENTORY.md', 'MCP-VERIFICATION.md', 'DESIGN-REFERENCE-AUDIT.md', 'CURRENT-UI-AUDIT.md',
    'DESIGN-TOKENS.md', 'TYPOGRAPHY.md', 'BRAND-GUIDELINES.md', 'ICONOGRAPHY.md', 'GEOMETRY-AND-SPACING.md',
    'COMPONENT-LIBRARY.md', 'TOPOGRAPHIC-ASSET.md', 'FOCUS-RULER.md', 'MOTION-FOUNDATIONS.md',
    'CSS-ARCHITECTURE.md', 'DESIGN-SHOWCASE.md', 'ACCESSIBILITY.md', 'UNSLOP-REVIEW.md', 'VISUAL-REGRESSION.md',
    'PERFORMANCE.md', 'CLEAN-CHECKOUT.md', 'WG-008B-HANDOFF.md',
}
WG008B_REPORTS = {
    'DESIGN-REFERENCE-AUDIT.md', 'SHELL-ARCHITECTURE.md', 'ROUTE-INVENTORY.md', 'SIDEBAR.md',
    'COMMAND-PALETTE.md', 'ROUTING-LIFECYCLE.md', 'RESPONSIVE.md', 'POPUP-COMPATIBILITY.md',
    'ACCESSIBILITY.md', 'UNSLOP-REVIEW.md', 'VISUAL-READINESS.md', 'VISUAL-REGRESSION.md',
    'PERFORMANCE.md', 'CLEAN-CHECKOUT.md', 'WG-008C-HANDOFF.md',
}
WG008C_REPORTS = {
    'DESIGN-REFERENCE-AUDIT.md', 'OVERVIEW-ARCHITECTURE.md', 'WIDGET-REGISTRY.md', 'CUSTOMIZATION.md',
    'STORAGE-SCHEMA.md', 'FOCUS-INTEGRATION.md', 'NOTES-INTEGRATION.md', 'MEDIA-INTEGRATION.md',
    'CONTEXT-PRIVACY.md', 'ACCESSIBILITY.md', 'RESPONSIVE.md', 'PERFORMANCE.md', 'UNSLOP-REVIEW.md',
    'VISUAL-REGRESSION.md', 'VISUAL-READINESS.md', 'CLEAN-CHECKOUT.md', 'WG-008D-HANDOFF.md',
}
WG008D_REPORTS = {
    'DESIGN-REFERENCE-AUDIT.md', 'FEATURE-PARITY.md', 'POPUP-ARCHITECTURE.md', 'COMPACT-HOME.md',
    'SEARCH-NAVIGATION.md', 'QUICK-TOOLS.md', 'QUICK-CONTROLS.md', 'ACTIVE-PAGE-CONTEXT.md',
    'FOCUS-INTEGRATION.md', 'RESIZE-COMPATIBILITY.md', 'STORAGE-COMPATIBILITY.md', 'ACCESSIBILITY.md',
    'PRIVACY-REGRESSION.md', 'PERFORMANCE.md', 'UNSLOP-REVIEW.md', 'VISUAL-REGRESSION.md',
    'VISUAL-READINESS.md', 'NATIVE-POPUP-VALIDATION.md', 'DASHBOARD-NONREGRESSION.md',
    'CLEAN-CHECKOUT.md', 'WG-008E-HANDOFF.md', 'finalize-WG-008D.sh',
}
WG008E_REPORTS = {
    'FEATURE-PARITY.md', 'MODULE-INVENTORY.md', 'DESIGN-REFERENCE-AUDIT.md',
    'COMPONENT-SYSTEM.md', 'MODULE-ARCHITECTURE.md', 'MEDIA.md', 'LYRICS.md',
    'LINKS.md', 'COLOR-STUDIO.md', 'QUICK-NOTES.md', 'SECURITY-HUB.md', 'COOKIES.md',
    'UTILITIES.md', 'FEEDS.md', 'SETTINGS.md', 'RESPONSIVE.md', 'GEOMETRY-REGRESSION.md',
    'ACCESSIBILITY.md', 'STORAGE-COMPATIBILITY.md', 'PRIVACY-REGRESSION.md', 'PERFORMANCE.md',
    'UNSLOP-REVIEW.md', 'VISUAL-REGRESSION.md', 'VISUAL-READINESS.md',
    'NATIVE-POPUP-VALIDATION.md', 'DASHBOARD-NONREGRESSION.md', 'CLEAN-CHECKOUT.md',
    'WG-008F-HANDOFF.md', 'finalize-WG-008E.sh',
}
WG008F_REPORTS = {
    'MOTION-INVENTORY.md', 'MOTION-SYSTEM.md', 'MOTION-TOKENS.md', 'INTERACTION-MATRIX.md',
    'SIDEBAR-MOTION.md', 'MODULE-TRANSITIONS.md', 'FOCUS-MOTION.md', 'PROGRESS-RULER.md',
    'WIDGET-MOTION.md', 'COMPACT-MOTION.md', 'MODULE-FEEDBACK.md', 'REDUCED-MOTION.md',
    'ACCESSIBILITY.md', 'INTERRUPTION-TESTS.md', 'LIFECYCLE.md', 'PERFORMANCE.md', 'FRAME-MEASUREMENTS.md',
    'UNSLOP-REVIEW.md', 'VISUAL-REGRESSION.md', 'NATIVE-POPUP-VALIDATION.md', 'FIREFOX-REPEATABILITY.md',
    'PREVIEW-VERIFICATION.md', 'VIDEO-VERIFICATION.md', 'CLEAN-CHECKOUT.md', 'WG-008G-HANDOFF.md',
    'finalize-WG-008F.sh',
}
WG008G_REPORTS = {
    'REVISION-PROVENANCE.md', 'PERFORMANCE-METHODOLOGY.md', 'STARTUP-PROFILE.md',
    'MODULE-LIFECYCLE.md', 'SIDEBAR-PERFORMANCE.md', 'SETTINGS-PERFORMANCE.md', 'RENDERING.md',
    'MEMORY.md', 'IDLE-ACTIVITY.md', 'ASSET-AUDIT.md', 'PACKAGE-SIZE.md', 'RESPONSIVE-MATRIX.md',
    'GEOMETRY-REGRESSION.md', 'ZOOM-ACCESSIBILITY.md', 'CPU-THROTTLING.md', 'MOTION-NONREGRESSION.md',
    'FRAME-MEASUREMENTS.md', 'STORAGE-NETWORK.md', 'OPTIMIZATION-DECISIONS.md', 'ACCESSIBILITY.md',
    'VISUAL-NONREGRESSION.md', 'FIREFOX-REPEATABILITY.md', 'NATIVE-POPUP-VALIDATION.md',
    'PREVIEW-VERIFICATION.md', 'CLEAN-CHECKOUT.md', 'WG-008H-HANDOFF.md',
    'WG-008G-PERFORMANCE-REPORT.html', 'finalize-WG-008G.sh',
}
PHASE_REPORTS = {
    'WG-008G': WG008G_REPORTS,
    'WG-008F': WG008F_REPORTS,
    'WG-008E': WG008E_REPORTS,
    'WG-008D': WG008D_REPORTS,
    'WG-008C': WG008C_REPORTS,
    'WG-008B': WG008B_REPORTS,
    'WG-005': WG005_REPORTS, 'WG-006': WG006_REPORTS, 'WG-007': WG007_REPORTS, 'WG-008A': WG008A_REPORTS,
}


REVISION_REPORTS = {
    ('WG-008G', 'R1'): {
        'ROOT-CAUSE.md', 'BENCHMARK-ENVIRONMENT.md', 'NOISE-CONTROL.md', 'STARTUP-TAIL-LATENCY.md',
        'SIDEBAR-COMPARISON.md', 'RENDERING-TRADEOFFS.md', 'FRAME-DISTRIBUTION.md',
        'LIFECYCLE-CLOSURE.md', 'MEMORY-VALIDATION.md', 'NOTES-REGRESSION.md',
        'RESPONSIVE-REGRESSION.md', 'WG-008G-R1-PERFORMANCE-REPORT.html', 'finalize-WG-008G-R1.sh',
    },
    ('WG-008E', 'R1'): {
        'ROOT-CAUSE.md', 'WG-008D-COMPARISON.md', 'FIREFOX-RELEASE.md', 'FIREFOX-ESR.md',
        'POPUP-LIFECYCLE.md', 'DRIVER-ENVIRONMENT.md', 'CONSOLE-DIAGNOSTICS.md',
        'CORRECTIVE-CHANGES.md', 'REPEATABILITY.md', 'FEATURE-NONREGRESSION.md',
        'VISUAL-NONREGRESSION.md', 'finalize-WG-008E-R1.sh',
    },
    ('WG-008A', 'R1'): {
        'FIREFOX-ESR-ROOT-CAUSE.md', 'VISUAL-READINESS.md', 'SETTINGS-REGRESSION.md',
        'ARTWORK-COMPARISON.md', 'ARTWORK-EXPORT.md', 'TIMER-TYPOGRAPHY.md', 'COMPONENT-POLISH.md',
    },
}


def redact(value):
    if isinstance(value, dict):
        return {key: REDACTED if key in PRIVATE_FIELDS or SECRET_FIELD.fullmatch(key) else redact(item)
                for key, item in value.items()}
    if isinstance(value, list):
        return [redact(item) for item in value]
    if isinstance(value, str):
        value = KNOWN_SECRET.sub(REDACTED, value)
        value = SECRET_LINE.sub(r'\1 [REDACTED]', value)
        value = SECRET_ASSIGNMENT.sub(r'\1[REDACTED]', value)
        value = URL_CREDENTIALS.sub(r'\1[REDACTED]@', value)
        return re.sub(r'(?i)(--(?:password|token|api-key|secret)\s+)\S+', r'\1[REDACTED]', value)
    return value


def share_text(text):
    text = IMAGE_DATA.sub('[image data omitted]', text)
    text = IMAGE_ATTACHMENT.sub(r'\1 [attachment path omitted]', text)
    return redact(text).replace(str(Path.home()), '~')


def conversation_share(row):
    """Keep the public conversation and omit tool payloads and internal metadata."""
    kind = row.get('type')
    payload = row.get('payload', {})
    share = {'type': kind, 'payload': {}}
    if kind == 'session_meta':
        share['payload'] = {'id': payload['id']}
    elif kind == 'response_item' and isinstance(payload, dict) and payload.get('type') == 'message':
        role = payload.get('role')
        phase = payload.get('phase')
        if role == 'user' or (role == 'assistant' and phase in {'commentary', 'final_answer'}):
            share['payload'] = {
                'type': 'message', 'role': role, 'phase': phase,
                'content': [
                    {'type': item.get('type'), 'text': share_text(item['text'])}
                    for item in payload.get('content', [])
                    if isinstance(item, dict) and isinstance(item.get('text'), str)
                    and item.get('type') in {'input_text', 'output_text', 'text'}
                    and not item['text'].lstrip().startswith('<environment_context>')
                ],
            }
    return share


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


def archive_checksums(files):
    return ''.join(f'{hashlib.sha256(data).hexdigest()}  {name}\n' for name, data in sorted(files.items())).encode()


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


def codex_home():
    return Path(os.environ.get('CODEX_HOME') or Path.home() / '.codex')


def find_transcript(session_id):
    home = codex_home()
    matches = [path for subdir in ('sessions', 'archived_sessions')
               for path in (home / subdir).rglob(f'rollout-*-{session_id}.jsonl')]
    if len(matches) > 1:
        raise ValueError('multiple transcript paths match this UUID; specify --transcript')
    return matches[0] if matches else None


def evidence_path(identifier):
    if identifier == 'UNASSIGNED' or identifier in FLAT_REVISION_DIRECTORIES:
        return Path(identifier)
    match = WORK_ID.fullmatch(identifier)
    if match is None:
        raise ValueError('invalid evidence identifier')
    return Path(*(part for part in match.groups() if part))


def evidence_parts(directory):
    if directory.name in FLAT_REVISION_DIRECTORIES:
        return WORK_ID.fullmatch(directory.name).groups()
    if REVISION.fullmatch(directory.name):
        return directory.parent.name, directory.name
    return directory.name, None


def resolve_identifier(identifier, revision):
    if revision is None:
        return identifier
    if not identifier or not WORK_ID.fullmatch(identifier) or not REVISION.fullmatch(revision):
        raise ValueError('invalid revision identifier')
    if '-' + revision == identifier[-len(revision)-1:]:
        return identifier
    if WORK_ID.fullmatch(identifier)[2]:
        raise ValueError('conflicting evidence revisions')
    return f'{identifier}-{revision}'


def archive_assignment(root, name):
    candidates = list(root.glob(f'*/{name}')) + list(root.glob(f'*/*/{name}'))
    if len(candidates) > 1:
        raise ValueError('session UUID already exists in multiple evidence directories')
    if not candidates:
        return None
    relative = candidates[0].parent.relative_to(root)
    if evidence_path('-'.join(relative.parts)) != relative:
        raise ValueError('found a noncanonical evidence assignment for this UUID')
    return relative


def atomic_symlink(path, target):
    if path.exists() and not path.is_symlink():
        raise ValueError('latest reference would overwrite a regular file')
    if path.is_symlink() and os.readlink(path) == str(target):
        return
    with tempfile.TemporaryDirectory(dir=path.parent) as pending:
        temporary = Path(pending) / 'link'
        temporary.symlink_to(target)
        os.replace(temporary, path)


def latest_references(root, directory, original, share, session_id):
    # Both root links traverse one pointer, which switches the pair atomically.
    references = root / '.latest'
    private_directory(references)
    pair = references / session_id
    private_directory(pair)
    for alias, output in [('latest.jsonl', original), ('latest-share.jsonl', share)]:
        atomic_symlink(directory / alias, output.name)
        atomic_symlink(pair / alias, os.path.relpath(output, pair))
        atomic_symlink(root / alias, Path('.latest/current') / alias)
    atomic_symlink(references / 'current', session_id)


@contextmanager
def writer_guard(session_id):
    # Codex CLI uses flock on this file while a thread writer is active.
    directory = codex_home() / 'thread-writer-locks'
    if not directory.is_dir() or directory.is_symlink():
        raise ValueError('Codex writer lock directory is missing; cannot verify shutdown')
    lock = directory / f'{session_id}.lock'
    try:
        fd = os.open(lock, os.O_RDONLY | os.O_NOFOLLOW)
    except FileNotFoundError:
        # Codex can retire the lockfile after the writer has exited.
        yield
        if lock.exists() or lock.is_symlink():
            raise ValueError('Codex reclaimed this session during finalization; retry after exit')
        return
    with os.fdopen(fd, 'rb') as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError('Codex is still writing this session; run finalization after exit') from None
        yield


def review_bundle(directory, share, session_id, snapshot, records, closed, complete_lines):
    status = {
        'session_id': session_id,
        'status': 'closed-source-verified' if closed else 'live-snapshot',
        'records': len(records),
        'source_ended_with_newline': complete_lines,
        'raw_snapshot_bytes': len(snapshot),
        'raw_snapshot_sha256': hashlib.sha256(snapshot).hexdigest(),
        'final_assistant_records': sum(
            row.get('type') == 'response_item'
            and row.get('payload', {}).get('type') == 'message'
            and row['payload'].get('role') == 'assistant'
            and row['payload'].get('phase') == 'final_answer'
            for row in records
        ),
    }
    atomic_write(directory / 'test-archive-snapshot.json', (json.dumps(status, indent=2) + '\n').encode())

    phase, revision = evidence_parts(directory)
    identifier = f'{phase}-{revision}' if revision else phase
    bundle_name = f'{identifier}-REVIEW.zip'
    reports = REVIEW_REPORTS | PHASE_REPORTS.get(phase, set()) | REVISION_REPORTS.get((phase, revision), set())
    allowed = [path for path in directory.iterdir() if path.is_file() and not path.is_symlink() and (
        path.name in reports or re.fullmatch(r'test-[a-z0-9-]+\.(?:log|json|py|cjs|txt)', path.name)
    )]
    # Checksums inside the sharing bundle cover only included artifacts.
    files = {path.name: path.read_bytes() for path in [*allowed, share]}
    if (phase, revision) == ('WG-008G', 'R1'):
        for name in ('test-host-environment.sh', 'test-run-comparison.sh',
                     'test-run-diagnostics.sh', 'test-run-verification.sh', 'BASELINE-PRODUCTION.patch'):
            path = directory / name
            if path.is_file() and not path.is_symlink():
                files[name] = path.read_bytes()
        raw = directory / 'raw'
        if raw.is_dir() and not raw.is_symlink():
            for path in raw.glob('*.json'):
                if path.is_file() and not path.is_symlink():
                    files[f'raw/{path.name}'] = path.read_bytes()
    files['SHA256SUMS'] = archive_checksums(files)
    data = io.BytesIO()
    with zipfile.ZipFile(data, 'w') as bundle:
        for name, content in sorted(files.items()):
            member = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            member.external_attr = 0o100644 << 16
            bundle.writestr(member, content, compress_type=zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(data) as bundle:
        if bundle.testzip() or sorted(bundle.namelist()) != sorted(files):
            raise ValueError('review bundle failed integrity verification')
    atomic_write(directory / bundle_name, data.getvalue())


def archive(session_id, cwd, transcript, evidence, root=None, *, review=False, closed=False):
    session_id = str(uuid.UUID(session_id))
    relative = evidence_path(evidence) if evidence else None
    common = common_git_dir(REPO)
    if common_git_dir(cwd) != common:
        raise ValueError('working directory belongs to a different repository')
    source = Path(transcript).resolve() if transcript else find_transcript(session_id)
    if source is None:
        return None
    root = root or common.parent.with_name(common.parent.name + '-rollout')
    private_directory(root)
    name = f'session-{session_id}.jsonl'
    lock = os.open(root / '.archive.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock, 'rb') as handle, writer_guard(session_id) if closed else nullcontext():
        fcntl.flock(handle, fcntl.LOCK_EX)
        data = source.read_bytes()
        complete_lines = data.endswith(b'\n')
        if closed and not complete_lines:
            raise ValueError('closed transcript has a truncated last record')
        snapshot = data[:data.rfind(b'\n') + 1]
        records = [json.loads(line) for line in snapshot.splitlines()]
        if not records or not all(isinstance(row, dict) for row in records):
            raise ValueError('transcript must contain JSONL objects')
        first = records[0]
        metadata = first.get('payload', {})
        if (first.get('type') != 'session_meta' or not isinstance(metadata, dict)
                or metadata.get('id') != session_id):
            raise ValueError('transcript metadata does not match the session UUID')
        if not metadata.get('cwd') or common_git_dir(metadata['cwd']) != common:
            raise ValueError('transcript originated in a different repository')

        assigned = archive_assignment(root, name)
        if assigned and relative and relative != assigned:
            raise ValueError('session UUID is already assigned to another evidence directory')
        directory = root
        for part in (assigned or relative or Path('UNASSIGNED')).parts:
            directory /= part
            private_directory(directory)
        original = directory / name
        share = directory / f'session-{session_id}-share.jsonl'
        if source in (original, share) or original.is_symlink() or share.is_symlink():
            raise ValueError('transcript source must be separate from archive outputs')
        if original.exists() and not snapshot.startswith(original.read_bytes()):
            raise ValueError('live transcript diverged from the archived snapshot')
        phase, _ = evidence_parts(directory)
        sanitize = conversation_share if phase in PHASE_REPORTS else redact
        shared = ''.join(json.dumps(sanitize(row), ensure_ascii=True) + '\n' for row in records)
        atomic_write(original, snapshot)
        atomic_write(share, shared.encode())
        if closed and source.read_bytes() != original.read_bytes():
            raise ValueError('source changed while verifying the closed transcript')
        latest_references(root, directory, original, share, session_id)
        if review or closed:
            review_bundle(directory, share, session_id, snapshot, records, closed, complete_lines)
        write_checksums(directory)
        return original


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--hook', action='store_true')
    parser.add_argument('--session-id', default=os.environ.get('CODEX_SESSION_ID'))
    parser.add_argument('--transcript')
    parser.add_argument('--evidence', help='WG identifier, including an optional -R revision suffix')
    parser.add_argument('--revision', help='revision suffix such as R1')
    parser.add_argument('--review', action='store_true', help='build a review ZIP from the current snapshot')
    parser.add_argument('--finalize', action='store_true', help='verify the closed source and refresh the review ZIP')
    args = parser.parse_args()
    try:
        evidence = resolve_identifier(args.evidence or os.environ.get('WG_SESSION_ID'),
                                      args.revision or (None if args.evidence else os.environ.get('WG_REVISION')))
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
            archive(payload['session_id'], payload['cwd'], payload.get('transcript_path'), evidence)
            return 0
        if not args.session_id:
            parser.error('--session-id is required outside the source session')
        output = archive(args.session_id, Path.cwd(), args.transcript, evidence,
                         review=args.review, closed=args.finalize)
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
