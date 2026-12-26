import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock

from scopr_match_import import import_pending


class IntegrityError(Exception):
    pass


class MatchImportTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        self.path = self.directory / 'dce704db-c267-4657-8416-2e5a021c2411.json'
        self.record = {
            'formatVersion': 1, 'matchId': self.path.stem,
            'startedAt': '2026-01-01T00:00:00.000Z',
            'completedAt': '2026-01-01T00:05:00.000Z',
            'client': 'BASIC', 'mode': 'ATTACK', 'engineRevision': '1' * 64,
            'protocolVersion': 6, 'result': 'WIN', 'winLimit': 3,
            'orderCount': 20, 'final': {'hits': [3, 2]},
        }
        self.path.write_text(json.dumps(self.record), encoding='utf-8')
        self.driver = SimpleNamespace(
            connect=MagicMock(), DB_TYPE_CLOB=object(), IntegrityError=IntegrityError,
        )
        self.connection = self.driver.connect.return_value.__enter__.return_value
        self.cursor = self.connection.cursor.return_value.__enter__.return_value

    def test_import_commits_before_deleting_the_queue_file(self):
        self.connection.commit.side_effect = lambda: self.assertTrue(self.path.exists())
        self.assertEqual(import_pending(self.directory, self.driver, {}), 1)
        self.assertFalse(self.path.exists())
        self.connection.commit.assert_called_once()
        self.cursor.setinputsizes.assert_called_once_with(replay_json=self.driver.DB_TYPE_CLOB)
        bindings = self.cursor.execute.call_args.args[1]
        self.assertEqual(bindings['player_hq_hits'], 3)
        self.assertEqual(json.loads(bindings['replay_json']), self.record)

    def test_commit_failure_preserves_pending_match_for_retry(self):
        self.connection.commit.side_effect = OSError('simulated dropped connection')
        with self.assertRaises(OSError):
            import_pending(self.directory, self.driver, {})
        self.assertTrue(self.path.exists())
        self.connection.commit.side_effect = None
        self.assertEqual(import_pending(self.directory, self.driver, {}), 1)
        self.assertFalse(self.path.exists())

    def test_duplicate_after_retry_is_a_successful_import(self):
        self.cursor.execute.side_effect = IntegrityError(SimpleNamespace(code=1))
        self.assertEqual(import_pending(self.directory, self.driver, {}), 1)
        self.assertFalse(self.path.exists())
        self.connection.commit.assert_not_called()
        self.connection.rollback.assert_called_once()

    def test_invalid_file_is_preserved_outside_pending_queue(self):
        self.path.write_text('broken', encoding='utf-8')
        self.assertEqual(import_pending(self.directory, self.driver, {}), 0)
        self.assertTrue(self.path.with_suffix('.invalid').is_file())
        self.cursor.execute.assert_not_called()


if __name__ == '__main__':
    unittest.main()
