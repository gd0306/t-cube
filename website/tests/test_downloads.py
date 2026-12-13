import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SITE = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('refresh', SITE / 'refresh-release.py')
refresh = importlib.util.module_from_spec(spec)
spec.loader.exec_module(refresh)


class Downloads(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        base = Path(work.name)
        self.root = base / 'public'
        self.root.mkdir()
        self.mirror = base / 'downloads'
        self.source = base / 'incoming'
        self.source.mkdir()
        (self.root / 'index.html').write_bytes((SITE / 'index.html').read_bytes())
        (self.root / 'release.json').write_text('{"version":"1.2.2"}')
        self.make_release('1.2.3')

    def make_release(self, version):
        tag = 'v' + version
        self.release = dict(tag_name=tag, draft=False, prerelease=False, target_commitish='a'*40, assets=[])
        sums = ''
        for name, body in [(f'T-Cube-{version}-macos-arm64.dmg', b'dmg'),
                           (f'T-Cube-{version}-windows-x64-setup.exe', b'exe'),
                           ('SHA256SUMS.txt', None), ('SOURCE_COMMIT.txt', b'a'*40 + b'\n')]:
            body = body or sums.encode()
            digest = hashlib.sha256(body).hexdigest()
            sums += f'{digest}  {name}\n'
            (self.source / name).write_bytes(body)
            self.release['assets'].append(dict(name=name, size=len(body), digest='sha256:'+digest,
                browser_download_url=refresh.PREFIX+tag+'/'+name))

    def sync(self, source=True, **kwargs):
        with patch.object(refresh, 'latest', return_value=self.release):
            refresh.refresh(self.root, self.mirror, self.source if source else None, **kwargs)

    def snapshot(self):
        return [(self.root / f).read_bytes() for f in ('index.html', 'release.json')]

    def test_local_only_and_no_repeat_download(self):
        self.sync()
        with patch.object(refresh.urllib.request, 'urlopen', side_effect=AssertionError):
            self.sync(source=False)
        html, data = (b.decode() for b in self.snapshot())
        for asset in json.loads(data)['assets']:
            url = 'https://tcube.gd306.cn/downloads/v1.2.3/' + asset['name']
            self.assertEqual(asset['url'], url)
            if asset['name'] != 'SOURCE_COMMIT.txt':
                self.assertEqual(html.count(url), 1 if url.endswith('.txt') else 2)
        self.assertNotIn('github.com/gd0306/t-cube/releases/download/', html)
        self.assertIn('v1.2.3 已发布', html)

    def test_failed_updates_do_not_switch_links_or_install_partial_files(self):
        old = self.snapshot()
        for fault in ('missing', 'bad_host', 'corrupt', 'inconsistent', 'prerelease'):
            self.make_release('1.2.3')
            assets = self.release['assets']
            if fault == 'missing':
                assets.pop()
            elif fault == 'bad_host':
                assets[0]['browser_download_url'] += '?redirect'
            elif fault == 'corrupt':
                (self.source / assets[1]['name']).write_bytes(b'bad')
            elif fault == 'inconsistent':
                path = self.source / 'SHA256SUMS.txt'
                path.write_bytes(b'0' * assets[2]['size'])
                assets[2]['digest'] = 'sha256:' + hashlib.sha256(path.read_bytes()).hexdigest()
            else:
                self.release['prerelease'] = True
            with self.subTest(fault=fault), self.assertRaises(ValueError):
                self.sync()
            self.assertEqual(self.snapshot(), old)
            self.assertFalse((self.mirror / 'v1.2.3').exists())

    def test_https_probe_failure_preserves_previous_downloads(self):
        old = self.snapshot()
        with patch.object(refresh, 'probe', side_effect=OSError), self.assertRaises(OSError):
            self.sync(check_https=True)
        self.assertEqual(self.snapshot(), old)

    def test_prune_only_older_managed_versions(self):
        self.mirror.mkdir()
        (self.mirror / 'v0.1.0').mkdir()
        self.sync()
        for version in ('1.2.4', '1.2.9', '1.2.10'):
            self.make_release(version)
            with patch.object(refresh, 'live_file', side_effect=lambda f: (self.root / f).read_bytes()):
                self.sync(prune=True)
        self.assertEqual(sorted(p.name for p in self.mirror.glob('v*')),
                         ['v0.1.0', 'v1.2.10'])

    def test_active_site_mismatch_blocks_cleanup(self):
        self.sync()
        self.make_release('1.2.4')
        with patch.object(refresh, 'live_file', return_value=b'stale'), self.assertRaises(ValueError):
            self.sync(prune=True)
        self.assertTrue((self.mirror / 'v1.2.3' / 'SHA256SUMS.txt').is_file())

    def test_network_fetch_and_cache(self):
        import io
        def fetch(request, timeout):
            name = request.full_url.rsplit('/', 1)[1]
            response = io.BytesIO((self.source / name).read_bytes())
            response.geturl = lambda: request.full_url
            return response
        with patch.object(refresh.urllib.request, 'urlopen', side_effect=fetch) as download:
            self.sync(source=False)
            self.sync(source=False)
            self.assertEqual(download.call_count, 4)

    def test_failed_upgrade_preserves_previous_files(self):
        self.sync()
        old = self.snapshot()
        self.make_release('1.2.4')
        (self.source / 'SOURCE_COMMIT.txt').write_bytes(b'wrong')
        with self.assertRaises(ValueError):
            self.sync(prune=True)
        self.assertEqual(self.snapshot(), old)
        self.assertTrue((self.mirror / 'v1.2.3' / 'SHA256SUMS.txt').exists())

    def test_stale_release_cannot_restore_a_retired_download(self):
        self.sync()
        old = self.snapshot()
        self.make_release('1.2.2')
        with self.assertRaises(ValueError):
            self.sync(prune=True)
        self.assertEqual(self.snapshot(), old)
        self.assertFalse((self.mirror / 'v1.2.2').exists())

    def test_mixed_html_and_metadata_preserve_older_version(self):
        self.sync()
        old = self.snapshot()
        self.make_release('1.2.4')
        self.sync()
        (self.root / 'index.html').write_bytes(old[0])
        with patch.object(refresh, 'live_file', side_effect=lambda f: (self.root / f).read_bytes()):
            with self.assertRaises(ValueError):
                refresh.cleanup_active(self.root, self.mirror)
        self.assertTrue((self.mirror / 'v1.2.3').exists())
