#!/usr/bin/env python3
"""Refresh public GitHub release metadata without credentials. Preserve valid data on errors."""
import argparse
import datetime
import hashlib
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

DOWNLOAD = 'https://download.gd306.cn/t-cube/'

def verify_download(asset, unchanged):
    method = 'HEAD' if unchanged else 'GET'
    request = urllib.request.Request(asset['url'], method=method)
    with urllib.request.urlopen(request, timeout=60) as response:
        if (response.status != 200 or response.geturl() != asset['url'] or
                int(response.headers.get('Content-Length', '-1')) != asset['size']):
            raise ValueError('Unexpected COS response for ' + asset['name'])
        if unchanged:
            return
        digest = hashlib.sha256()
        for chunk in iter(lambda: response.read(1024 * 1024), b''):
            digest.update(chunk)
        if digest.hexdigest() != asset['sha256']:
            raise ValueError('Invalid COS digest for ' + asset['name'])

def refresh(root, force=False):
    request = urllib.request.Request(API, headers={'Accept':'application/vnd.github+json', 'User-Agent':'T-Cube-Product-Site'})
    with urllib.request.urlopen(request, timeout=25) as response:
        raw = response.read(1024*1024+1)
    if len(raw)>1024*1024:
        raise ValueError('Release response is too large')
    release = json.loads(raw)
    tag = release.get('tag_name','')
    if release.get('draft') or release.get('prerelease') or not re.fullmatch(r'v\d+\.\d+\.\d+',tag):
        raise ValueError('Not a stable version')
    version = tag[1:]
    names = [f'T-Cube-{version}-macos-arm64.dmg', f'T-Cube-{version}-windows-x64-setup.exe', 'SHA256SUMS.txt', 'SOURCE_COMMIT.txt']
    assets = []
    for name in names:
        matches=[a for a in release.get('assets',[]) if a.get('name')==name]
        if len(matches)!=1: raise ValueError('Release is missing a required installer or metadata file')
        asset=matches[0]
        url=asset.get('browser_download_url','')
        digest=asset.get('digest','')
        if url!=PREFIX+tag+'/'+name or not isinstance(asset.get('size'),int) or asset['size']<=0 or not re.fullmatch(r'sha256:[a-f0-9]{64}',digest):
            raise ValueError('Invalid release asset')
        assets.append({'name':name,'url':DOWNLOAD+version+'/'+name,'size':asset['size'],'sha256':digest[7:]})
    data={'version':version,'publishedAt':release.get('published_at'), 'refreshedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(), 'assets':assets}
    html_path=root/'index.html'
    html=html_path.read_text(encoding="utf-8")
    previous = root / 'release.json'
    unchanged = not force and previous.exists() and json.loads(previous.read_text())['assets'] == assets
    for asset in assets:
        verify_download(asset, unchanged)
    prefix = re.escape(DOWNLOAD) + r'\d+\.\d+\.\d+/'
    replacements = [(prefix + pattern, asset['url']) for pattern, asset in zip([
        r'T-Cube-\d+\.\d+\.\d+-macos-arm64\.dmg',
        r'T-Cube-\d+\.\d+\.\d+-windows-x64-setup\.exe',
        r'SHA256SUMS\.txt'
    ], assets)]
    for pattern,replacement in replacements:
        html,count=re.subn(pattern,replacement,html)
        if count != (1 if replacement == assets[2]["url"] else 2):raise ValueError('Fallback download markup is missing')
    html,count=re.subn(r'(data-version>)v\d+\.\d+\.\d+',lambda m:m[1]+tag,html)
    if count!=1:raise ValueError('Version label markup is missing')
    for platform,asset in [('macos',assets[0]),('windows',assets[1])]:
        html,count=re.subn(r'(data-size="'+platform+r'">)[^<]+',lambda m:m[1]+f'{asset["size"]/1048576:.1f} MB',html)
        if count!=1:raise ValueError('Size label markup is missing')
    atomic_write(root/'release.json',json.dumps(data,ensure_ascii=False,indent=2)+'\n')
    if html!=html_path.read_text(encoding="utf-8"):atomic_write(html_path,html)
    print('Verified stable release '+tag+'; updated installer links and metadata.')

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--root',type=Path,required=True);parser.add_argument('--force', action='store_true');args=parser.parse_args()
    try:refresh(args.root, args.force)
    except Exception as error:
        print('Release refresh failed; previous valid downloads retained: '+str(error))
        raise SystemExit(1)
