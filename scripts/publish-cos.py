#!/usr/bin/env python3
"""Publish only verified files of the latest GitHub release from this Mac."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess

from qcloud_cos import CosConfig, CosS3Client, CosServiceError
from qcloud_cos.cos_exception import CosClientError

BUCKET = "damon-1305548247"
ROOT = Path(__file__).resolve().parents[1]
BASE = "https://download.gd306.cn/t-cube/"


def checked_assets(version):
    release = json.loads(subprocess.check_output([
        "gh", "api",
        "repos/gd0306/t-cube/releases/latest",
    ]))
    if not re.fullmatch(r"\d+\.\d+\.\d+", version) or release["tag_name"] != "v" + version:
        raise ValueError("Expected the latest stable version without a leading v")
    local = ROOT / "build" / ("release-" + version) / "assets"
    files = []
    for name in ("SOURCE_COMMIT.txt", "SHA256SUMS.txt", f"T-Cube-{version}-macos-arm64.dmg",
                 f"T-Cube-{version}-windows-x64-setup.exe"):
        path = local / name
        asset, = [a for a in release["assets"] if a["name"] == name]
        if path.is_symlink() or path.stat().st_size != asset["size"]:
            raise ValueError("File size or path mismatch: " + name)
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if "sha256:" + digest != asset["digest"]:
            raise ValueError("SHA-256 mismatch: " + name)
        files.append((path, digest))
    return files


def upload(version, files):
    auth = json.loads(subprocess.check_output([
        "/usr/bin/security", "find-generic-password", "-s", "cn.gd306.tcube.cos.deploy",
        "-a", "tcube-deploy", "-w",
    ]))
    client = CosS3Client(CosConfig(Region="ap-guangzhou", Scheme="https", Timeout=300,
                                  SecretId=auth["SecretId"], SecretKey=auth["SecretKey"]))
    for path, digest in files:
        suffix = version + "/" + path.name
        key = "t-cube/" + suffix
        try:
            with path.open("rb") as body:
                client.put_object(Bucket=BUCKET, Key=key, Body=body, ForbidOverwrite="true",
                                  EnableMD5=True, ContentType="application/octet-stream",
                                  ContentDisposition='attachment; filename="' + path.name + '"')
            print("Uploaded", key, flush=True)
        except CosServiceError as exc:
            if exc.get_status_code() not in (409, 412):
                raise
            print("Object conflict, checking existing file", key, flush=True)


def verify(version, files):
    for path, digest in files:
        suffix = version + "/" + path.name
        key = "t-cube/" + suffix
        with subprocess.Popen(["curl", "-qfsS", "--max-time", "360", BASE + suffix],
                              stdout=subprocess.PIPE) as proc:
            actual = hashlib.file_digest(proc.stdout, "sha256").hexdigest()
            if proc.wait() or actual != digest:
                raise RuntimeError("Anonymous download verification failed: " + key)
        print("Verified", key, digest, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version")
    parser.add_argument("--verify-only", action="store_true", help="Verify public downloads without Keychain access")
    args = parser.parse_args()
    try:
        files = checked_assets(args.version)
        if not args.verify_only:
            upload(args.version, files)
        verify(args.version, files)
    except (CosClientError, subprocess.CalledProcessError, json.JSONDecodeError) as error:
        raise SystemExit(f"Publish failed ({type(error).__name__}). Check gh, Keychain and COS connectivity.") from None
    except CosServiceError as error:
        raise SystemExit(f"COS {error.get_status_code()} {error.get_error_code()} {error.get_request_id()}")
