#!/usr/bin/env python3
"""Mirror stable GitHub assets and publish verified first-party website downloads."""
import argparse
import datetime
import hashlib
import shutil
import subprocess
import json
import os
from pathlib import Path
import re
import tempfile
import urllib.request

API = 'https://api.github.com/repos/gd0306/t-cube/releases/latest'
PREFIX = 'https://github.com/gd0306/t-cube/releases/download/'

def atomic_write(path, text):
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, prefix='.'+path.name+'.', delete=False) as f:
        temp = Path(f.name)
        try:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        except BaseException:
            try:
                temp.unlink()
            except FileNotFoundError:
                pass
            raise
    os.chmod(temp, 0o644)
    os.replace(temp, path)

def latest():
    request = urllib.request.Request(API, headers={'Accept':'application/vnd.github+json', 'User-Agent':'T-Cube-Product-Site'})
    with urllib.request.urlopen(request, timeout=25) as response:
        raw = response.read(1024*1024+1)
    if len(raw)>1024*1024:
        raise ValueError('Release response is too large')
    return json.loads(raw)


ORIGIN = 'https://tcube.gd306.cn'
TAG = r'v[0-9]+\.[0-9]+\.[0-9]+'
MARKER = '.tcube-mirror'


def filenames(version):
    return [f'T-Cube-{version}-macos-arm64.dmg', f'T-Cube-{version}-windows-x64-setup.exe',
            'SHA256SUMS.txt', 'SOURCE_COMMIT.txt']


def manifest(release):
    tag = release.get('tag_name', '')
    if release.get('draft') or release.get('prerelease') or not re.fullmatch(TAG, tag):
        raise ValueError('Not a stable version')
    version = tag[1:]
    assets = []
    for name in filenames(version):
        matches = [a for a in release.get('assets', []) if a.get('name') == name]
        if len(matches) != 1:
            raise ValueError('Missing or duplicate asset: ' + name)
        asset = matches[0]
        digest = asset.get('digest', '')
        size = asset.get('size')
        limit = 65536 if name.endswith('.txt') else 1024**3
        if (asset.get('browser_download_url') != PREFIX + tag + '/' + name
                or type(size) is not int or not 0 < size <= limit
                or not re.fullmatch(r'sha256:[a-f0-9]{64}', digest)):
            raise ValueError('Invalid release asset: ' + name)
        assets.append(dict(name=name, url=f'{ORIGIN}/downloads/{tag}/{name}', size=size, sha256=digest[7:]))
    return assets


def verify(directory, assets, commit):
    for asset in assets:
        path = directory / asset['name']
        if path.is_symlink() or not path.is_file() or path.stat().st_size != asset['size']:
            raise ValueError('Invalid file or size: ' + path.name)
        sha = hashlib.sha256()
        with path.open('rb') as stream:
            for chunk in iter(lambda: stream.read(1024*1024), b''):
                sha.update(chunk)
        if sha.hexdigest() != asset['sha256']:
            raise ValueError('Digest mismatch: ' + path.name)
    sums = (directory / 'SHA256SUMS.txt').read_text('ascii').splitlines()
    if sorted(line.split() for line in sums) != sorted([a['sha256'], a['name']] for a in assets[:2]):
        raise ValueError('Installer checksums do not match the release')
    source = (directory / 'SOURCE_COMMIT.txt').read_text('ascii').strip()
    if not re.fullmatch('[a-f0-9]{40}', source) or (re.fullmatch('[a-f0-9]{40}', commit) and commit != source):
        raise ValueError('Invalid source commit')


def install(release, mirror, source=None):
    assets = manifest(release)
    tag = release['tag_name']
    commit = release.get('target_commitish', '')
    target = mirror / tag
    if target.is_symlink():
        raise ValueError('Invalid mirror directory')
    if target.exists():
        verify(target, assets, commit)
        return assets

    mirror.mkdir(parents=True, exist_ok=True)
    # Keep partial files unreachable. Rename on the same filesystem only after all four pass.
    with tempfile.TemporaryDirectory(dir=mirror, prefix='.incoming-') as tmp:
        stage = Path(tmp)
        for asset in assets:
            name = asset['name']
            path = stage / name
            if source:
                shutil.copyfile(source / name, path)
            else:
                request = urllib.request.Request(PREFIX + tag + '/' + name,
                                                 headers={'User-Agent': 'T-Cube-Product-Site'})
                with urllib.request.urlopen(request, timeout=90) as response, path.open('xb') as output:
                    if not response.geturl().startswith('https://'):
                        raise ValueError('Insecure download redirect')
                    for chunk in iter(lambda: response.read(1024*1024), b''):
                        if output.tell() + len(chunk) > asset['size']:
                            raise ValueError('Oversized asset: ' + name)
                        output.write(chunk)
            path.chmod(0o644)
        verify(stage, assets, commit)
        (stage / MARKER).touch()
        stage.chmod(0o755)
        stage.rename(target)
    return assets


def probe(asset):
    # Check Nginx routing and range support before advertising the version.
    headers = subprocess.check_output([
        'curl', '-q', '-fsS', '--noproxy', '*', '--resolve', 'tcube.gd306.cn:443:127.0.0.1',
        '--max-time', '10', '--range', '0-0', '-D', '-', '-o', '/dev/null', asset['url']
    ], text=True)
    if (headers.split()[1] != '206'
            or f"content-range: bytes 0-0/{asset['size']}" not in headers.lower().splitlines()):
        raise ValueError('Download unavailable or ranges disabled: ' + asset['name'])


def live_file(name):
    return subprocess.check_output([
        'curl', '-q', '-fsS', '--noproxy', '*', '--resolve', 'tcube.gd306.cn:443:127.0.0.1',
        '--max-time', '10', ORIGIN + ('/' if name == 'index.html' else '/' + name)
    ])


def version_key(tag):
    return tuple(map(int, tag[1:].split('.')))


def cleanup_active(root, mirror):
    # Never remove the previous version on a staged, failed or rolled-back deployment.
    for name in ('index.html', 'release.json'):
        if live_file(name) != (root / name).read_bytes():
            raise ValueError('Active site differs from staged site: ' + name)
    data = json.loads((root / 'release.json').read_text('utf-8'))
    current = 'v' + data['version']
    if (not re.fullmatch(TAG, current) or not (mirror / current / MARKER).is_file()
            or [a['name'] for a in data['assets']] != filenames(data['version'])):
        raise ValueError('No verified active mirror')
    html = (root / 'index.html').read_text('utf-8')
    for asset, count in zip(data['assets'], (2, 2, 1, 0)):
        url = f"{ORIGIN}/downloads/{current}/{asset['name']}"
        if asset['url'] != url or html.count(f'href="{url}"') != count:
            raise ValueError('Active links do not match the mirror')
    verify(mirror / current, data['assets'], '')
    for path in mirror.iterdir():
        if (not re.fullmatch(TAG, path.name) or path.is_symlink() or not path.is_dir()
                or version_key(path.name) >= version_key(current) or not (path / MARKER).is_file()):
            continue
        entries = list(path.iterdir())
        if ({p.name for p in entries} != set(filenames(path.name[1:])) | {MARKER}
                or not all(p.is_file() and not p.is_symlink() for p in entries)):
            raise ValueError('Unexpected files in managed download directory: ' + path.name)
        shutil.rmtree(path)
        print('Removed superseded mirror ' + path.name)


def refresh(root, mirror, source=None, check_https=False, prune=False):
    release = latest()
    previous = 'v' + json.loads((root / 'release.json').read_text('utf-8'))['version']
    if (re.fullmatch(TAG, previous) and re.fullmatch(TAG, release.get('tag_name', ''))
            and version_key(release['tag_name']) < version_key(previous)):
        raise ValueError('Refusing to roll back to an older GitHub release')
    assets = install(release, mirror, source)
    tag = release['tag_name']
    if check_https:
        for asset in assets:
            probe(asset)
    data = dict(version=tag[1:], page='https://github.com/gd0306/t-cube/releases/tag/' + tag,
                publishedAt=release.get('published_at'), refreshedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                assets=assets)
    html_path = root / 'index.html'
    html = original = html_path.read_text(encoding='utf-8')

    def replace(pattern, value, expected=1):
        nonlocal html
        html, count = re.subn(pattern, lambda m: m[1] + value, html)
        if count != expected:
            raise ValueError('Unexpected fallback markup: ' + pattern)

    for platform, asset in zip(('macos', 'windows'), assets):
        replace(f'(data-download="{platform}" href=")[^"]+', asset['url'], 2)
        replace(f'(data-size="{platform}">)[^<]+', f'{asset["size"]/1048576:.1f} MB')
    replace(r'(href=")[^"]+(?=" data-checksums>)', assets[2]['url'])
    replace(r'(href=")[^"]+(?=" target="_blank" rel="noopener" data-release-page>)', data['page'])
    replace(r'(data-version>)' + TAG, tag)
    replace(r'(data-i18n="announcement">✦ T-Cube )' + TAG, tag)
    atomic_write(root / 'release.json', json.dumps(data, ensure_ascii=False, indent=2) + '\n')
    if html != original:
        atomic_write(html_path, html)
    if prune:
        cleanup_active(root, mirror)
    print('Verified official downloads for ' + tag)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--mirror', type=Path, required=True)
    parser.add_argument('--source', type=Path, help='Seed from local release assets instead of fetching binaries')
    parser.add_argument('--check-https', action='store_true')
    parser.add_argument('--prune', action='store_true', help='Remove older managed downloads after activation')
    parser.add_argument('--cleanup-active', action='store_true', help='Check the active site and prune after deploy')
    args = parser.parse_args()
    try:
        if args.cleanup_active:
            cleanup_active(args.root, args.mirror)
        else:
            refresh(args.root, args.mirror, args.source, args.check_https or args.prune, args.prune)
    except Exception as error:
        raise SystemExit('Release refresh failed: ' + str(error))
