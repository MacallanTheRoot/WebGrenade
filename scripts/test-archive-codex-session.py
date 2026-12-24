#!/usr/bin/env python3
"""Exercise archival with synthetic JSONL and disposable evidence directories."""

import fcntl
import hashlib
import importlib.util
import json
import multiprocessing
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import uuid
import zipfile


spec = importlib.util.spec_from_file_location('archive_session', Path(__file__).with_name('archive-codex-session.py'))
archiver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(archiver)


def records(payload):
    return (json.dumps(payload) + '\n').encode()


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)
        self.root = self.work / 'rollout'

    def fixture(self, cwd=archiver.REPO):
        uid = str(uuid.uuid4())
        source = self.work / f'rollout-test-{uid}.jsonl'
        source.write_bytes(records({'type': 'session_meta', 'payload': {'id': uid, 'cwd': str(cwd)}}))
        return uid, source

    def archive(self, uid, source, identifier=None, **kwargs):
        return archiver.archive(uid, archiver.REPO, source, identifier, self.root, **kwargs)

    def assert_latest(self, archive):
        self.assertEqual((self.root / 'latest.jsonl').resolve(strict=True), archive)
        share = archive.with_name(archive.stem + '-share.jsonl')
        self.assertEqual((self.root / 'latest-share.jsonl').resolve(strict=True), share)
        self.assertEqual((archive.parent / 'latest.jsonl').resolve(strict=True), archive)
        self.assertEqual((archive.parent / 'latest-share.jsonl').resolve(strict=True), share)
        self.assertEqual(json.loads(archive.read_bytes().splitlines()[0])['payload']['id'],
                         json.loads(share.read_bytes().splitlines()[0])['payload']['id'])
        return share

    def assert_checksums(self, directory):
        for row in (directory / 'SHA256SUMS').read_text().splitlines():
            checksum, name = row.split('  ', 1)
            self.assertEqual(hashlib.sha256((directory / name).read_bytes()).hexdigest(), checksum)

    def test_initial_repeat_resume_and_redaction(self):
        uid, source = self.fixture()
        code = records({'type': 'response_item', 'payload': {'password': 'fixture-only', 'text': 'example'}})
        source.write_bytes(source.read_bytes() + code)
        original = self.archive(uid, source, 'WG-001')
        self.assertEqual(original.parent, self.root / 'WG-001')
        self.assertEqual(original.read_bytes(), source.read_bytes())
        share = self.assert_latest(original)
        self.assertEqual(json.loads(share.read_bytes().splitlines()[1])['payload']['password'], '[REDACTED]')
        self.assertEqual(self.archive(uid, source, 'WG-001'), original)
        source.write_bytes(source.read_bytes() + records({'type': 'event_msg', 'payload': {}}))
        self.assertEqual(self.archive(uid, source), original)
        self.assertEqual(original.read_bytes(), source.read_bytes())
        self.assertEqual(len(share.read_bytes().splitlines()), len(source.read_bytes().splitlines()))
        self.assert_checksums(original.parent)

    def test_assignments_and_revision_identifiers(self):
        for identifier in ('WG-001', 'WG-001-R1', 'WG-001-R2', 'WG-002', 'WG-002-R1'):
            uid, source = self.fixture()
            original = self.archive(uid, source, identifier)
            expected = Path(identifier[:6], identifier[7:]) if len(identifier) > 6 else Path(identifier)
            self.assertEqual(original.parent.relative_to(self.root), expected)
            self.assert_latest(original)
            with self.assertRaisesRegex(ValueError, 'already assigned'):
                self.archive(uid, source, 'WG-999')
        self.assertEqual(archiver.resolve_identifier('WG-002-R1', 'R1'), 'WG-002-R1')
        self.assertEqual(archiver.resolve_identifier('WG-002', 'R1'), 'WG-002-R1')
        with self.assertRaisesRegex(ValueError, 'conflicting'):
            archiver.resolve_identifier('WG-002-R1', 'R2')

    def test_wg005_review_uses_phase_reports_and_minimizes_share_records(self):
        uid, source = self.fixture()
        source.write_bytes(source.read_bytes() + records({
            'type': 'response_item', 'payload': {'type': 'function_call_output', 'output': 'private fixture'},
        }) + records({
            'type': 'response_item', 'payload': {'type': 'message', 'role': 'assistant',
                'phase': 'final_answer', 'content': [{'type': 'output_text', 'text': 'Final result'}]},
        }))
        original = self.archive(uid, source, 'WG-005')
        (original.parent / 'TEST-MIGRATION.md').write_text('Migration report\n')
        (original.parent / 'private.txt').write_text('Private material\n')
        self.archive(uid, source, review=True)
        with zipfile.ZipFile(original.parent / 'WG-005-REVIEW.zip') as bundle:
            share = bundle.read(original.stem + '-share.jsonl')
            self.assertIn(b'Final result', share)
            self.assertNotIn(b'private fixture', share)
            self.assertNotIn(str(archiver.REPO).encode(), share)
            self.assertEqual(len(share.splitlines()), len(source.read_bytes().splitlines()))
            self.assertIn('TEST-MIGRATION.md', bundle.namelist())
            self.assertNotIn('private.txt', bundle.namelist())
            self.assertNotIn(original.name, bundle.namelist())

    def test_wg006_review_includes_focus_reports_and_excludes_private_material(self):
        uid, source = self.fixture()
        source.write_bytes(source.read_bytes() + records(
            {'type': 'response_item', 'payload': {'type': 'function_call_output', 'output': 'private fixture'}},
        ) + records(
            {'type': 'response_item', 'payload': {'type': 'message', 'role': 'assistant',
                'phase': 'final_answer', 'content': [{'type': 'output_text', 'text': 'Focus verified'}]}},
        ))
        original = self.archive(uid, source, 'WG-006')
        for report in ('STATE-MACHINE.md', 'FAULT-INJECTION.md', 'PERFORMANCE.md', 'CLEAN-CHECKOUT.md',
                       'TEST-MIGRATION.md', 'browser-profile.txt'):
            (original.parent / report).write_text('Synthetic report\n')
        self.archive(uid, source, review=True)
        with zipfile.ZipFile(original.parent / 'WG-006-REVIEW.zip') as bundle:
            share = bundle.read(original.stem + '-share.jsonl')
            self.assertIn(b'Focus verified', share)
            self.assertNotIn(b'private fixture', share)
            self.assertEqual(len(share.splitlines()), len(source.read_bytes().splitlines()))
            self.assertTrue({'STATE-MACHINE.md', 'FAULT-INJECTION.md', 'PERFORMANCE.md',
                             'CLEAN-CHECKOUT.md', 'SHA256SUMS'} <= set(bundle.namelist()))
            self.assertTrue({original.name, 'TEST-MIGRATION.md', 'browser-profile.txt'}.isdisjoint(bundle.namelist()))
            self.assertIsNone(bundle.testzip())

    def test_wg007_review_includes_handoff_and_excludes_private_runtime_artifacts(self):
        uid, source = self.fixture()
        source.write_bytes(source.read_bytes() + records(
            {'type': 'response_item', 'payload': {'type': 'function_call_output', 'output': 'private fixture'}},
        ) + records(
            {'type': 'response_item', 'payload': {'type': 'message', 'role': 'assistant',
                'phase': 'final_answer', 'content': [{'type': 'output_text', 'text': 'WG-007 verified'}]}},
        ))
        original = self.archive(uid, source, 'WG-007')
        reports = archiver.WG007_REPORTS | {'REPORT.md', 'CHANGES.patch', 'test-reference-inventory.json'}
        excluded = {'browser-profile.txt', 'webgrenade-chrome-development.zip', 'PERFORMANCE.md'}
        for member in reports | excluded:
            (original.parent / member).write_text('Synthetic evidence\n')
        self.archive(uid, source, review=True)
        with zipfile.ZipFile(original.parent / 'WG-007-REVIEW.zip') as bundle:
            members = set(bundle.namelist())
            share = original.stem + '-share.jsonl'
            self.assertEqual(members, reports | {share, 'test-archive-snapshot.json', 'SHA256SUMS'})
            self.assertEqual({line.decode().split('  ', 1)[1] for line in bundle.read('SHA256SUMS').splitlines()},
                             members - {'SHA256SUMS'})
            transcript = bundle.read(share)
            self.assertIn(b'WG-007 verified', transcript)
            self.assertNotIn(b'private fixture', transcript)
            self.assertIsNone(bundle.testzip())

    def test_obsidian_review_excludes_image_payloads_and_visual_bundle(self):
        uid, source = self.fixture()
        private_path = '/private/workspace/reference.png'
        embedded = 'data:image/png;base64,AAAA1234'
        source.write_bytes(source.read_bytes() + records(
            {'type': 'response_item', 'payload': {
                'type': 'message', 'role': 'user', 'content': [
                    {'type': 'input_text', 'text': f'Inspect this concept [Image #1] path="{private_path}" {embedded}'},
                    {'type': 'input_image', 'image_url': embedded, 'text': private_path},
                ]}}) + records(
            {'type': 'response_item', 'payload': {
                'type': 'message', 'role': 'assistant', 'phase': 'final_answer',
                'content': [{'type': 'output_text', 'text': 'Obsidian reviewed'}]}},
        ))
        for letter in 'ABCDEFGH':
            self.assertEqual(archiver.evidence_path(f'WG-008{letter}-R2'), Path(f'WG-008{letter}/R2'))
        for invalid in ('WG-008I', 'WG-007A', 'WG-008a'):
            with self.assertRaises(ValueError):
                archiver.evidence_path(invalid)
        original = self.archive(uid, source, 'WG-008A')
        for filename in ('DESIGN-REFERENCE-AUDIT.md', 'WG-008B-HANDOFF.md', 'WG-008A-VISUAL-REVIEW.zip'):
            (original.parent / filename).write_text('Synthetic fixture')
        codex_home = self.work / 'codex'
        (codex_home / 'thread-writer-locks').mkdir(parents=True)
        with patch.dict(os.environ, CODEX_HOME=str(codex_home)):
            self.archive(uid, source, 'WG-008A', review=True, closed=True)
        self.assertEqual(original.read_bytes(), source.read_bytes())
        with zipfile.ZipFile(original.parent / 'WG-008A-REVIEW.zip') as bundle:
            self.assertIsNone(bundle.testzip())
            self.assertIn('DESIGN-REFERENCE-AUDIT.md', bundle.namelist())
            self.assertIn('WG-008B-HANDOFF.md', bundle.namelist())
            self.assertNotIn('WG-008A-VISUAL-REVIEW.zip', bundle.namelist())
            share = bundle.read(original.stem + '-share.jsonl')
            self.assertNotIn(private_path.encode(), share)
            self.assertNotIn(embedded.encode(), share)
            self.assertIn(b'Obsidian reviewed', share)
            self.assertEqual(json.loads(bundle.read('test-archive-snapshot.json'))['status'],
                             'closed-source-verified')

    def test_invalid_identifier_and_unrelated_repository(self):
        uid, source = self.fixture()
        for identifier in ('WG-001/../../tmp', 'WG-001/R1', '/tmp/example', 'WG-001-R00', 'WG-001-R2/x'):
            with self.assertRaisesRegex(ValueError, 'invalid'):
                self.archive(uid, source, identifier)
        other = self.work / 'unrelated'
        subprocess.run(['git', 'init', '--quiet', str(other)], check=True)
        uid, foreign = self.fixture(other)
        with self.assertRaisesRegex(ValueError, 'different repository'):
            self.archive(uid, foreign, 'WG-001-R1')

    def test_revision_directory_symlink_and_ambiguous_assignment(self):
        uid, source = self.fixture()
        original = self.archive(uid, source, 'WG-001')
        (self.root / 'WG-001' / 'R1').symlink_to(self.work)
        with self.assertRaisesRegex(ValueError, 'symlink'):
            self.archive(*self.fixture(), 'WG-001-R1')
        duplicate = self.root / 'WG-002'
        duplicate.mkdir()
        (duplicate / original.name).write_bytes(original.read_bytes())
        with self.assertRaisesRegex(ValueError, 'multiple'):
            self.archive(uid, source)

    def test_truncated_record_and_closed_review(self):
        uid, source = self.fixture()
        lock_dir = self.work / 'thread-writer-locks'
        lock_dir.mkdir()
        lock = lock_dir / f'{uid}.lock'
        lock.touch()
        complete = source.read_bytes()
        source.write_bytes(complete + b'{"type"')
        archive = self.archive(uid, source, 'WG-001-R1', review=True)
        self.assertEqual(archive.read_bytes(), complete)

        with patch.dict(os.environ, {'CODEX_HOME': str(self.work)}):
            with lock.open() as writer:
                fcntl.flock(writer, fcntl.LOCK_EX)
                with self.assertRaisesRegex(ValueError, 'still writing'):
                    self.archive(uid, source, 'WG-001-R1', closed=True)
            with self.assertRaisesRegex(ValueError, 'truncated'):
                self.archive(uid, source, 'WG-001-R1', closed=True)
            complete += records({'type': 'response_item', 'payload': {
                'role': 'assistant', 'type': 'message', 'phase': 'final_answer'
            }})
            source.write_bytes(complete)
            self.archive(uid, source, 'WG-001-R1', closed=True)
            lock.unlink()
            self.archive(uid, source, 'WG-001-R1', closed=True)

        self.assertEqual(archive.read_bytes(), complete)
        self.assert_checksums(archive.parent)
        with zipfile.ZipFile(archive.parent / 'WG-001-R1-REVIEW.zip') as bundle:
            self.assertIsNone(bundle.testzip())
            self.assertNotIn(archive.name, bundle.namelist())
            info = json.loads(bundle.read('test-archive-snapshot.json'))
            self.assertEqual((info['status'], info['records'], info['final_assistant_records']),
                             ('closed-source-verified', 2, 1))
            for row in bundle.read('SHA256SUMS').decode().splitlines():
                checksum, name = row.split('  ', 1)
                self.assertEqual(hashlib.sha256(bundle.read(name)).hexdigest(), checksum)

    def test_wg002_review_includes_the_security_reports(self):
        uid, source = self.fixture()
        archive = self.archive(uid, source, 'WG-002')
        reports = ('MESSAGE-CONTRACTS.md', 'AUTHORIZATION-MATRIX.md', 'SECURITY-REVIEW.md', 'BROWSER-REGRESSION.md')
        for name in (*reports, 'PRIVATE-DRAFT.md'):
            (archive.parent / name).write_text('Synthetic report')
        self.archive(uid, source, 'WG-002', review=True)
        with zipfile.ZipFile(archive.parent / 'WG-002-REVIEW.zip') as bundle:
            self.assertLessEqual(set(reports), set(bundle.namelist()))
            self.assertNotIn('PRIVATE-DRAFT.md', bundle.namelist())
            self.assertNotIn(archive.name, bundle.namelist())

    def test_wg003_review_refreshes_reports_and_final_assistant_text(self):
        uid, source = self.fixture()
        archive = self.archive(uid, source, 'WG-003')
        reports = ('EXTERNAL-SERVICE-INVENTORY.md', 'URL-POLICY.md', 'PRIVACY-DATA-FLOW.md')
        for name in (*reports, 'local-profile.json'):
            (archive.parent / name).write_text('Synthetic report')
        self.archive(uid, source, 'WG-003', review=True)
        package = archive.parent / 'WG-003-REVIEW.zip'
        live = package.read_bytes()
        final_text = 'Synthetic final WG-003 answer'
        with source.open('ab') as handle:
            handle.write(records({'type': 'response_item', 'payload': {
                'role': 'assistant', 'type': 'message', 'phase': 'final_answer',
                'content': [{'type': 'output_text', 'text': final_text}]
            }}))
        (self.work / 'thread-writer-locks').mkdir()
        with patch.dict(os.environ, {'CODEX_HOME': str(self.work)}):
            self.archive(uid, source, 'WG-003', closed=True)
        self.assertNotEqual(live, package.read_bytes())
        share = archive.with_name(archive.stem + '-share.jsonl')
        with zipfile.ZipFile(package) as bundle:
            self.assertIsNone(bundle.testzip())
            self.assertLessEqual(set(reports), set(bundle.namelist()))
            self.assertNotIn(archive.name, bundle.namelist())
            self.assertNotIn('local-profile.json', bundle.namelist())
            self.assertIn(final_text.encode(), bundle.read(share.name))
            self.assertEqual(bundle.read(share.name), share.read_bytes())
            info = json.loads(bundle.read('test-archive-snapshot.json'))
            self.assertEqual((info['status'], info['final_assistant_records']), ('closed-source-verified', 1))
        self.assert_checksums(archive.parent)

    def test_wg004_review_includes_permission_evidence_and_excludes_private_material(self):
        uid, source = self.fixture()
        original = self.archive(uid, source, 'WG-004')
        reports = {
            'PERMISSION-INVENTORY.md', 'HOST-ACCESS-DECISIONS.md', 'PERMISSION-LIFECYCLE.md',
            'PERMISSION-UX.md', 'PRIVACY-REVIEW.md', 'MANIFEST-COMPARISON.md', 'CHANGES.patch',
        }
        private = {'private-transcript.jsonl', 'browser-profile.json', 'finalize-WG-004.sh'}
        for name in reports | private:
            (original.parent / name).write_text('Synthetic evidence')
        self.archive(uid, source, 'WG-004', review=True)
        with zipfile.ZipFile(original.parent / 'WG-004-REVIEW.zip') as bundle:
            self.assertIsNone(bundle.testzip())
            self.assertLessEqual(reports, set(bundle.namelist()))
            self.assertTrue(private.isdisjoint(bundle.namelist()))
            self.assertNotIn(original.name, bundle.namelist())
            entries = {row.split('  ', 1)[1] for row in bundle.read('SHA256SUMS').decode().splitlines()}
            self.assertEqual(entries, set(bundle.namelist()) - {'SHA256SUMS'})

    def test_wg008a_revision_review_includes_correction_reports_only_in_r1(self):
        parent_id, parent_source = self.fixture()
        revision_id, revision_source = self.fixture()
        parent = self.archive(parent_id, parent_source, 'WG-008A')
        revision = self.archive(revision_id, revision_source, 'WG-008A-R1')
        self.assertEqual(revision.parent, parent.parent / 'R1')
        reports = archiver.REVISION_REPORTS[('WG-008A', 'R1')]
        for directory in (parent.parent, revision.parent):
            for name in reports | {'PRIVATE-DRAFT.md'}:
                (directory / name).write_text('Synthetic evidence')
        self.archive(parent_id, parent_source, 'WG-008A', review=True)
        self.archive(revision_id, revision_source, 'WG-008A-R1', review=True)
        with zipfile.ZipFile(parent.parent / 'WG-008A-REVIEW.zip') as bundle:
            self.assertTrue(reports.isdisjoint(bundle.namelist()))
        with zipfile.ZipFile(revision.parent / 'WG-008A-R1-REVIEW.zip') as bundle:
            self.assertLessEqual(reports, set(bundle.namelist()))
            self.assertNotIn('PRIVATE-DRAFT.md', bundle.namelist())
            self.assertNotIn(revision.name, bundle.namelist())
        self.assert_checksums(revision.parent)

    def test_wg008e_r1_flat_directory_uses_revision_reports_and_conversation_redaction(self):
        session_id, source = self.fixture()
        original = self.archive(session_id, source, 'WG-008E-R1')
        self.assertEqual(original.parent, self.root / 'WG-008E-R1')
        (original.parent / 'ROOT-CAUSE.md').write_text('Controlled reproduction\n')
        self.archive(session_id, source, 'WG-008E-R1', review=True)
        share = self.assert_latest(original)
        with zipfile.ZipFile(original.parent / 'WG-008E-R1-REVIEW.zip') as bundle:
            self.assertIn('ROOT-CAUSE.md', bundle.namelist())
            self.assertNotIn(original.name, bundle.namelist())
            metadata = json.loads(bundle.read(share.name).splitlines()[0])
            self.assertEqual(metadata, {'type': 'session_meta', 'payload': {'id': session_id}})
        self.assert_checksums(original.parent)

    def test_wg008g_r1_uses_requested_flat_directory(self):
        session_id, source = self.fixture()
        original = self.archive(session_id, source, 'WG-008G-R1')
        self.assertEqual(original.parent, self.root / 'WG-008G-R1')
        (original.parent / 'NOISE-CONTROL.md').write_text('Synthetic observation\n')
        self.archive(session_id, source, 'WG-008G-R1', review=True)
        with zipfile.ZipFile(original.parent / 'WG-008G-R1-REVIEW.zip') as bundle:
            self.assertIn('NOISE-CONTROL.md', bundle.namelist())
            self.assertNotIn(original.name, bundle.namelist())
        self.assertFalse((self.root / 'WG-008G' / 'R1').exists())
        self.assert_checksums(original.parent)

    def test_wg008b_review_includes_shell_reports_and_excludes_preview_and_raw(self):
        uid, source = self.fixture()
        archived = self.archive(uid, source, 'WG-008B')
        reports = archiver.WG008B_REPORTS
        excluded = {'WG-008B-DASHBOARD-PREVIEW.zip', 'WG-008B-VISUAL-REVIEW.zip', 'PRIVATE-DRAFT.md'}
        for name in reports | excluded:
            (archived.parent / name).write_text('Synthetic shell evidence')
        self.archive(uid, source, 'WG-008B', review=True)
        with zipfile.ZipFile(archived.parent / 'WG-008B-REVIEW.zip') as bundle:
            self.assertLessEqual(reports, set(bundle.namelist()))
            self.assertTrue(excluded.isdisjoint(bundle.namelist()))
            self.assertNotIn(archived.name, bundle.namelist())
        self.assert_checksums(archived.parent)

    def test_concurrent_archives(self):
        uid, source = self.fixture()
        uid_other, source_other = self.fixture()
        context = multiprocessing.get_context('fork')
        jobs = [context.Process(target=self.archive, args=arguments) for arguments in (
            (uid, source, 'WG-002-R1'), (uid, source, 'WG-002-R1'), (uid_other, source_other, 'WG-002-R1')
        )]
        for job in jobs:
            job.start()
        for job in jobs:
            job.join(10)
            self.assertEqual(job.exitcode, 0)
        original = (self.root / 'latest.jsonl').resolve(strict=True)
        self.assert_latest(original)
        self.assert_checksums(original.parent)
        self.assertEqual(len(list(original.parent.glob('session-*.jsonl'))), 4)


if __name__ == '__main__':
    unittest.main(verbosity=2)
