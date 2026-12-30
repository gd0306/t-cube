"""Check clean Community sources, build logs, diagnostics and packages before upload."""
from pathlib import Path
import hashlib
import json
import re
import sys

fixtures = json.loads(Path(__file__).with_name("synthetic-fixtures.json").read_text())
private = re.compile(rb"/v[12]/(client/(claim|mascot|ack)|inventory|device/|mascots|collection|draws)|/api/mana[g]e|/admin/dev[i]ces|TCUBE_MANAGE_BASE_[U]RL|IOPlatformU[U]ID|MachineG[u]id", re.I)
secret = re.compile(rb"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|(?:ghp_|github_pat_)[a-zA-Z0-9_]{32,}|(?:TCUBE_ADMIN_PASSWORD|TCUBE_BOOTSTRAP_ADMIN_PASSWORD|TCUBE_ADMIN_SECRET|TCUBE_AUTH_SECRET|TCUBE_DEVICE_SECRET|TCUBE_MANAGE_TOKEN|TCUBE_MANAGE_ADMIN_TOKEN|TCUBE_FEEDBACK_SALT|TCUBE_DB_PASSWORD|COS_SECRET_KEY|COS_SECRET_ID)\s*=\s*[^\s$]+")
mapping = re.compile(rb"//[#@]\s*sourceMappingURL\s*=|/\*[#@]\s*sourceMappingURL\s*=|[\"']sourcesContent[\"']\s*:", re.I)

def scan(root):
    count = 0
    for path in ([root] if root.is_file() else root.rglob("*")):
        rel = path.relative_to(root)
        if ".git" in rel.parts:
            continue
        if path.is_symlink():
            raise ValueError(f"Unexpected link {rel}")
        if not path.is_file():
            continue
        count += 1
        name = rel.as_posix()
        ext = path.suffix.lower()
        if (ext in {".key",".pfx",".pem",".p12"} or path.name==".env" or
                ext==".map" or re.search(r"mascot-packs|collectiblepreviews|(?:feedback|device)-admin|/collectibles/",name,re.I)):
            raise ValueError(f"Unexpected Community file {rel}")
        with path.open("rb") as stream:
            tail = b""
            while block := stream.read(1024*1024):
                data = tail+block
                if private.search(data):
                    raise ValueError(f"Private service or device identifier in {rel}")
                if secret.search(data) and (name not in fixtures or hashlib.sha256(path.read_bytes()).hexdigest()!=fixtures[name]):
                    raise ValueError(f"Credential marker in {rel}")
                if ext in {".js",".cjs",".mjs",".css",".html",".json"} and mapping.search(data):
                    raise ValueError(f"Unexpected source mapping in {rel}")
                tail = data[-512:]
    if not count:
        raise ValueError(f"Missing scan input {root}")
    print(f"Checked {count} files")

if __name__=="__main__":
    if len(sys.argv)<2:
        raise SystemExit("Supply a clean source, package or log path")
    for arg in sys.argv[1:]:
        scan(Path(arg).resolve())
