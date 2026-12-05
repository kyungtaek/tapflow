import unittest
from collector import socket_owner, public_headers, public_url
class CollectorTest(unittest.TestCase):
    def test_owner_requires_exact_tuple(self):
        table = 'p123\nn127.0.0.1:65432->127.0.0.1:41001\np456\nn127.0.0.1:5432->127.0.0.1:41001\n'
        self.assertEqual(socket_owner(table,'127.0.0.1:5432->127.0.0.1:41001'),456)
        self.assertIsNone(socket_owner(table,'127.0.0.1:5432->127.0.0.1:41002'))
    def test_credentials(self):
        self.assertEqual(public_headers({'Authorization':'secret','Accept':'json'}),{'Authorization':'[redacted]','Accept':'json'})
        self.assertEqual(public_url('https://user:pass@qa.test/api?token=secret&n=2'),'https://qa.test/api?token=%5Bredacted%5D&n=2')


class StartupTest(unittest.TestCase):
    def setUp(self):
        import tempfile
        from pathlib import Path
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.control = self.base / 'agent.sock'
        (self.base / 'ca.key').write_bytes(b'fixture key\n')
        (self.base / 'ca.key').chmod(0o600)
        (self.base / 'ca.pem').write_bytes(b'fixture certificate\n')

    def test_recovers_after_sigkill_and_removes_combined_key_on_normal_exit(self):
        import subprocess
        import sys
        from pathlib import Path
        from collector import collector_runtime
        script = """
from collector import collector_runtime
from pathlib import Path
import sys, time
with collector_runtime(Path(sys.argv[1]), Path(sys.argv[2])) as (conf, control):
    print(conf, flush=True)
    time.sleep(120)
"""
        child = subprocess.Popen([sys.executable, '-c', script, str(self.base), str(self.control)],
                                 cwd=Path(__file__).parent, stdout=subprocess.PIPE, text=True)
        try:
            conf = Path(child.stdout.readline().strip())
            self.assertTrue(self.control.is_socket())
            with self.assertRaisesRegex(RuntimeError, 'already running'):
                with collector_runtime(self.base, self.control):
                    self.fail('duplicate collector acquired the lock')
            self.assertTrue(self.control.is_socket())
        finally:
            child.kill()
            child.wait(5)
            child.stdout.close()
        self.assertTrue(self.control.is_socket())
        with collector_runtime(self.base, self.control) as (recovered, _):
            self.assertEqual(recovered, conf)
            self.assertEqual(len(list(self.base.rglob('mitmproxy-ca.pem'))), 1)
        self.assertFalse(self.control.exists())
        self.assertFalse((conf / 'mitmproxy-ca.pem').exists())

    def test_refuses_unrelated_socket_and_regular_file(self):
        import socket
        from collector import collector_runtime
        with socket.socket(socket.AF_UNIX) as listener:
            listener.bind(str(self.control))
            listener.listen()
            with self.assertRaisesRegex(RuntimeError, 'unrecognized'):
                with collector_runtime(self.base, self.control):
                    self.fail('replaced foreign listener')
            with socket.socket(socket.AF_UNIX) as peer:
                peer.connect(str(self.control))
        self.control.unlink()
        self.control.write_text('unrelated')
        with self.assertRaisesRegex(RuntimeError, 'unrecognized'):
            with collector_runtime(self.base, self.control):
                self.fail('replaced unrelated file')
        self.assertEqual(self.control.read_text(), 'unrelated')

    def test_requires_provisioned_ca_and_private_directory(self):
        from collector import collector_runtime
        (self.base / 'ca.key').unlink()
        with self.assertRaises(FileNotFoundError):
            with collector_runtime(self.base, self.control):
                self.fail('created new signing key')
        self.assertFalse(self.control.exists())
        self.assertFalse(list(self.base.rglob('mitmproxy-ca.pem')))
        self.base.chmod(0o755)
        with self.assertRaisesRegex(RuntimeError, 'owner-only'):
            with collector_runtime(self.base, self.control):
                self.fail('accepted shared directory')

class EncodedPreviewTest(unittest.TestCase):
    def test_compressed_json_is_bounded_and_redacted(self):
        import gzip
        import zlib
        from types import SimpleNamespace
        from collector import LIMIT, preview
        for coding, compress in [('gzip', gzip.compress), ('deflate', zlib.compress)]:
            for raw, expected in [(b'{"token":"private"}', ('{"token": "[redacted]"}', False)),
                                  (b'a' * (LIMIT + 1), ('', True))]:
                message = SimpleNamespace(raw_content=compress(raw), headers={'content-type':'application/json','content-encoding':coding})
                self.assertEqual(preview(message), expected)
