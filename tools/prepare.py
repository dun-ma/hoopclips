"""Restore the exact browser runtime, model and optional sample used by this release."""
import argparse
import hashlib
import json
import shutil
import subprocess
import tempfile
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
SITE = "https://topplays-studio.linenlatch18.chatgpt.site"
MODEL = ("https://huggingface.co/ortizeg/basketball-rtmdet-m-640/resolve/"
         "b41dec192eeb531b0ae5018faf7308f6672eb1d5/rtmdet_m_640.onnx")
MEDIA = "https://cdn.jsdelivr.net/npm/mediabunny@1.66.5/dist/bundles/"
ORT = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/"


def digest(paths):
    result = hashlib.sha256()
    for path in paths:
        with path.open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                result.update(chunk)
    return result.hexdigest()


def download(url, destination):
    req = Request(url, headers={"User-Agent": "HoopClips/1.0"})
    # System curl uses the platform's CA certificates on macOS and Windows.
    curl = shutil.which("curl")
    if curl:
        command = [curl, "--fail", "--location", "--silent", "--show-error",
                   "--retry", "2", "--connect-timeout", "15", "--max-time", "300",
                   "--output", str(destination), url]
        if subprocess.run(command).returncode == 0:
            return
    with urlopen(req, timeout=90) as source, destination.open("wb") as output:
        shutil.copyfileobj(source, output, length=1024 * 1024)


def restore_asset(relative, expected, staging):
    target = DIST / relative
    if target.is_file() and digest([target]) == expected:
        return
    native = SITE + "/" + relative
    urls = [native]
    if relative.startswith("vendor/"):
        origin = MEDIA if target.name == "mediabunny.min.mjs" else ORT
        urls = [origin + target.name, native]
    temporary = staging / target.name
    for url in urls:
        try:
            download(url, temporary)
            if digest([temporary]) != expected:
                raise ValueError("SHA-256 mismatch")
            temporary.replace(target)
            return
        except (OSError, URLError, ValueError) as exc:
            print(f"{url}: {exc}", flush=True)
    raise RuntimeError(f"Could not restore {relative}. Re-run the command to retry.")


def restore_model(staging):
    vendor = DIST / "vendor"
    spec = json.loads((vendor / "model.json").read_text())
    parts = [vendor / c["name"] for c in spec["chunks"]]
    if all(p.is_file() and p.stat().st_size == c["bytes"] for p, c in zip(parts, spec["chunks"])):
        if digest(parts) == spec["sha256"]:
            return
    staged = [staging / p.name for p in parts]
    full = staging / "basketball.onnx"
    try:
        download(MODEL, full)
        if full.stat().st_size != spec["bytes"] or digest([full]) != spec["sha256"]:
            raise ValueError("Model hash or size mismatch")
        with full.open("rb") as source:
            for temp, part in zip(staged, spec["chunks"]):
                temp.write_bytes(source.read(part["bytes"]))
    except (OSError, URLError, ValueError) as exc:
        print(f"Trying the published model mirror ({exc})", flush=True)
        for temp in staged:
            download(f"{SITE}/vendor/{temp.name}", temp)
    if any(p.stat().st_size != c["bytes"] for p, c in zip(staged, spec["chunks"])) or digest(staged) != spec["sha256"]:
        raise ValueError("Downloaded model does not match the release")
    for temp, target in zip(staged, parts):
        temp.replace(target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--without-demo", action="store_true", help="Skip example video and poster")
    args = parser.parse_args()
    hashes = json.loads((ROOT / "tools/assets.sha256.json").read_text())
    with tempfile.TemporaryDirectory(dir=DIST) as tmp:
        staging = Path(tmp)
        for relative, expected in hashes.items():
            if args.without_demo and not relative.startswith("vendor/"):
                continue
            print(f"Checking {relative}", flush=True)
            restore_asset(relative, expected, staging)
        print("Checking basketball model", flush=True)
        restore_model(staging)
    print("Ready. Run: python3 -m http.server 8000 --bind 127.0.0.1 --directory dist")


if __name__ == "__main__":
    main()
