#!/usr/bin/env python3
"""Publish verified GitHub release files and signed update manifest to Tencent COS."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

from qcloud_cos import CosConfig, CosS3Client, CosServiceError
from qcloud_cos.cos_exception import CosClientError

BUCKET = "damon-1305548247"
ROOT = Path(__file__).resolve().parents[1]
BASE = "https://download.gd306.cn/t-cube/"
MANIFEST_KEY = "t-cube/update-manifest.json"
MANIFEST_URL = BASE + "update-manifest.json"
COS_KEYCHAIN_SERVICE = "cn.gd306.tcube.cos.deploy"
COS_KEYCHAIN_ACCOUNT = "tcube-deploy"
UPDATE_KEYCHAIN_SERVICE = "cn.gd306.tcube.update.ed25519"
UPDATE_KEYCHAIN_ACCOUNT = "tcube-release"
ED25519_SPKI_PREFIX = bytes.fromhex("302a300506032b6570032100")
MULTIPART_THRESHOLD_BYTES = 16 * 1024 * 1024
MULTIPART_PART_SIZE_MB = 8
MULTIPART_MAX_THREADS = 4


def _read_keychain_json(service: str, account: str) -> dict:
    raw = subprocess.check_output([
        "/usr/bin/security", "find-generic-password",
        "-s", service, "-a", account, "-w",
    ])
    return json.loads(raw)


def _derive_public_key_b64(private_pem: bytes) -> str:
    with tempfile.TemporaryDirectory(prefix="tcube-ed25519-") as tmp:
        os.chmod(tmp, 0o700)
        priv_path = Path(tmp) / "priv.pem"
        priv_path.write_bytes(private_pem)
        os.chmod(priv_path, 0o600)
        der = subprocess.check_output([
            "openssl", "pkey", "-in", str(priv_path), "-pubout", "-outform", "DER",
        ])
    if len(der) != 44 or der[:12] != ED25519_SPKI_PREFIX:
        raise RuntimeError("Unexpected Ed25519 public key DER structure")
    return base64.b64encode(der[12:]).decode("ascii")


def ensure_update_key() -> str:
    """Create the Ed25519 signing key in login Keychain once, returning its base64 public key."""
    try:
        existing = _read_keychain_json(UPDATE_KEYCHAIN_SERVICE, UPDATE_KEYCHAIN_ACCOUNT)
        pub = existing["publicKey"]
        raw = base64.b64decode(pub, validate=True)
        if len(raw) != 32:
            raise ValueError("Invalid stored Ed25519 public key")
        return pub
    except (subprocess.CalledProcessError, KeyError, ValueError):
        pass

    private_pem = subprocess.check_output(["openssl", "genpkey", "-algorithm", "ED25519"])
    public_b64 = _derive_public_key_b64(private_pem)
    secret_json = json.dumps({
        "privatePem": private_pem.decode("ascii"),
        "publicKey": public_b64,
    }, separators=(",", ":"))
    subprocess.run([
        "/usr/bin/security", "add-generic-password",
        "-s", UPDATE_KEYCHAIN_SERVICE,
        "-a", UPDATE_KEYCHAIN_ACCOUNT,
        "-w", secret_json,
        "-U",
    ], check=True)
    return public_b64


def sign_manifest_payload(payload_text: str) -> tuple[str, str]:
    """Sign canonical manifest payload UTF-8 bytes with Keychain Ed25519 private key."""
    key_data = _read_keychain_json(UPDATE_KEYCHAIN_SERVICE, UPDATE_KEYCHAIN_ACCOUNT)
    private_pem = key_data["privatePem"].encode("ascii")
    public_b64 = key_data["publicKey"]
    with tempfile.TemporaryDirectory(prefix="tcube-sign-") as tmp:
        os.chmod(tmp, 0o700)
        priv_path = Path(tmp) / "priv.pem"
        in_path = Path(tmp) / "payload.json"
        sig_path = Path(tmp) / "sig.bin"
        priv_path.write_bytes(private_pem)
        os.chmod(priv_path, 0o600)
        in_path.write_bytes(payload_text.encode("utf-8"))
        subprocess.run([
            "openssl", "pkeyutl", "-sign",
            "-inkey", str(priv_path),
            "-rawin", "-in", str(in_path), "-out", str(sig_path),
        ], check=True)
        sig_bytes = sig_path.read_bytes()
    if len(sig_bytes) != 64:
        raise RuntimeError("Unexpected Ed25519 signature length")
    return base64.b64encode(sig_bytes).decode("ascii"), public_b64


def verify_manifest_signature(payload_text: str, signature_b64: str, public_b64: str) -> None:
    pub_raw = base64.b64decode(public_b64, validate=True)
    sig_raw = base64.b64decode(signature_b64, validate=True)
    if len(pub_raw) != 32 or len(sig_raw) != 64:
        raise RuntimeError("Invalid Ed25519 key or signature length")
    with tempfile.TemporaryDirectory(prefix="tcube-verify-") as tmp:
        os.chmod(tmp, 0o700)
        pub_path = Path(tmp) / "pub.der"
        in_path = Path(tmp) / "payload.json"
        sig_path = Path(tmp) / "sig.bin"
        pub_path.write_bytes(ED25519_SPKI_PREFIX + pub_raw)
        in_path.write_bytes(payload_text.encode("utf-8"))
        sig_path.write_bytes(sig_raw)
        result = subprocess.run([
            "openssl", "pkeyutl", "-verify",
            "-pubin", "-keyform", "DER", "-inkey", str(pub_path),
            "-rawin", "-in", str(in_path), "-sigfile", str(sig_path),
        ], capture_output=True)
    if result.returncode != 0:
        raise RuntimeError("Ed25519 signature verification failed")


def checked_assets(version: str):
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
        files.append((path, digest, asset["size"]))
    return release, files


def _cos_client() -> CosS3Client:
    auth = _read_keychain_json(COS_KEYCHAIN_SERVICE, COS_KEYCHAIN_ACCOUNT)
    return CosS3Client(CosConfig(Region="ap-guangzhou", Scheme="https", Timeout=300,
                                 SecretId=auth["SecretId"], SecretKey=auth["SecretKey"]))


def upload(version: str, files) -> None:
    client = _cos_client()
    for path, _digest, size in files:
        suffix = version + "/" + path.name
        key = "t-cube/" + suffix
        disposition = 'attachment; filename="' + path.name + '"'
        try:
            if size > MULTIPART_THRESHOLD_BYTES:
                if client.object_exists(Bucket=BUCKET, Key=key):
                    print("Object conflict, checking existing file", key, flush=True)
                    continue
                client.upload_file(
                    Bucket=BUCKET,
                    Key=key,
                    LocalFilePath=str(path),
                    PartSize=MULTIPART_PART_SIZE_MB,
                    MAXThread=MULTIPART_MAX_THREADS,
                    EnableMD5=True,
                    ContentType="application/octet-stream",
                    ContentDisposition=disposition,
                )
            else:
                with path.open("rb") as body:
                    client.put_object(Bucket=BUCKET, Key=key, Body=body, ForbidOverwrite="true",
                                      EnableMD5=True, ContentType="application/octet-stream",
                                      ContentDisposition=disposition)
            print("Uploaded", key, flush=True)
        except CosServiceError as exc:
            if exc.get_status_code() not in (409, 412):
                raise
            print("Object conflict, checking existing file", key, flush=True)


def verify(version: str, files) -> None:
    for path, digest, _size in files:
        suffix = version + "/" + path.name
        key = "t-cube/" + suffix
        with subprocess.Popen(["curl", "-qfsS", "--max-time", "360", BASE + suffix],
                              stdout=subprocess.PIPE) as proc:
            actual = hashlib.file_digest(proc.stdout, "sha256").hexdigest()
            if proc.wait() or actual != digest:
                raise RuntimeError("Anonymous download verification failed: " + key)
        print("Verified", key, digest, flush=True)


def build_signed_manifest(version: str, release: dict, files) -> tuple[bytes, str]:
    by_name = {path.name: (digest, size) for path, digest, size in files}
    mac_name = f"T-Cube-{version}-macos-arm64.dmg"
    win_name = f"T-Cube-{version}-windows-x64-setup.exe"
    mac_digest, mac_size = by_name[mac_name]
    win_digest, win_size = by_name[win_name]
    payload_obj = {
        "schema": 1,
        "version": version,
        "publishedAt": release.get("published_at") or "",
        "assets": {
            "macos": {
                "name": mac_name,
                "url": BASE + version + "/" + mac_name,
                "size": mac_size,
                "sha256": mac_digest,
            },
            "windows": {
                "name": win_name,
                "url": BASE + version + "/" + win_name,
                "size": win_size,
                "sha256": win_digest,
            },
        },
    }
    payload_text = json.dumps(payload_obj, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    signature_b64, public_b64 = sign_manifest_payload(payload_text)
    verify_manifest_signature(payload_text, signature_b64, public_b64)
    envelope = json.dumps({"payload": payload_text, "signature": signature_b64}, ensure_ascii=False, indent=2) + "\n"
    return envelope.encode("utf-8"), public_b64


def publish_and_verify_manifest(version: str, release: dict, files, verify_only: bool) -> None:
    if not verify_only:
        body, public_b64 = build_signed_manifest(version, release, files)
        client = _cos_client()
        client.put_object(
            Bucket=BUCKET,
            Key=MANIFEST_KEY,
            Body=body,
            EnableMD5=True,
            ContentType="application/json; charset=utf-8",
            CacheControl="no-cache, max-age=60",
        )
        print("Uploaded", MANIFEST_KEY, flush=True)
    else:
        public_b64 = _read_keychain_json(UPDATE_KEYCHAIN_SERVICE, UPDATE_KEYCHAIN_ACCOUNT)["publicKey"]

    remote_bytes = subprocess.check_output(["curl", "-qfsS", "--max-time", "30", MANIFEST_URL])
    envelope = json.loads(remote_bytes.decode("utf-8"))
    payload_text = envelope["payload"]
    signature_b64 = envelope["signature"]
    verify_manifest_signature(payload_text, signature_b64, public_b64)
    parsed = json.loads(payload_text)
    if parsed.get("version") != version:
        raise RuntimeError(f"Remote update-manifest version mismatch: {parsed.get('version')} != {version}")
    by_name = {path.name: (digest, size) for path, digest, size in files}
    for plat, expected_name in (
        ("macos", f"T-Cube-{version}-macos-arm64.dmg"),
        ("windows", f"T-Cube-{version}-windows-x64-setup.exe"),
    ):
        item = parsed["assets"][plat]
        expected_digest, expected_size = by_name[expected_name]
        if (item["name"] != expected_name
                or item["url"] != BASE + version + "/" + expected_name
                or item["size"] != expected_size
                or item["sha256"] != expected_digest):
            raise RuntimeError(f"Remote update-manifest asset mismatch for {plat}")
    print("Verified", MANIFEST_KEY, version, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version", nargs="?", help="Release version without leading v (e.g. 0.29.0)")
    parser.add_argument("--init-update-key", action="store_true", help="Create or print the Ed25519 public key in Keychain")
    parser.add_argument("--verify-only", action="store_true", help="Verify public downloads without Keychain upload")
    parser.add_argument("--skip-manifest", action="store_true", help="Skip uploading/verifying update-manifest.json")
    args = parser.parse_args()
    try:
        if args.init_update_key:
            print(ensure_update_key())
            raise SystemExit(0)
        if not args.version:
            parser.error("version is required unless --init-update-key is passed")
        release, files = checked_assets(args.version)
        if not args.verify_only:
            upload(args.version, files)
        verify(args.version, files)
        if not args.skip_manifest:
            publish_and_verify_manifest(args.version, release, files, verify_only=args.verify_only)
    except (CosClientError, subprocess.CalledProcessError, json.JSONDecodeError) as error:
        raise SystemExit(f"Publish failed ({type(error).__name__}). Check gh, Keychain and COS connectivity.") from None
    except CosServiceError as error:
        raise SystemExit(f"COS {error.get_status_code()} {error.get_error_code()} {error.get_request_id()}")
