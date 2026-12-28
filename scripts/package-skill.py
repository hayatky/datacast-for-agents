"""Build the release archives using only the Python standard library."""

import argparse
import hashlib
import re
from pathlib import Path
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
NAME = "datacast-for-agents"
IMAGE = f"ghcr.io/hayatky/{NAME}:"
FILES = ("SKILL.md", "scripts/datacast.sh", "references/cli-reference.md", "LICENSE")


def image_version(tag: str) -> str:
    # SemVer without build metadata (+ is invalid in Docker tags).
    number = r"(?:0|[1-9][0-9]*)"
    identifier = rf"(?:{number}|[0-9]*[a-zA-Z-][a-zA-Z0-9-]*)"
    pattern = rf"v{number}\.{number}\.{number}(?:-{identifier}(?:\.{identifier})*)?"
    if len(tag) > 129 or not re.fullmatch(pattern, tag):
        raise ValueError("Expected vMAJOR.MINOR.PATCH with optional prerelease")
    return tag[1:]


def package(version: str, output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    archive = output / f"{NAME}.zip"
    with ZipFile(archive, "w") as bundle:
        for path in FILES:
            source = ROOT / path if path == "LICENSE" else ROOT / "skills" / NAME / path
            data = source.read_bytes()
            if path in ("SKILL.md", "scripts/datacast.sh"):
                default = (IMAGE + "latest").encode()
                if default not in data:
                    raise ValueError(f"Missing default image in {path}")
                data = data.replace(default, (IMAGE + version).encode())
            # Fixed timestamps and modes make reruns byte-for-byte reproducible.
            entry = ZipInfo(f"{NAME}/{path}")
            entry.create_system = 3
            entry.external_attr = (0o100755 if path.endswith(".sh") else 0o100644) << 16
            bundle.writestr(entry, data)

    data = archive.read_bytes()
    skill = archive.with_suffix(".skill")
    skill.write_bytes(data)
    digest = hashlib.sha256(data).hexdigest()
    (output / "SHA256SUMS").write_text(
        f"{digest}  {skill.name}\n{digest}  {archive.name}\n", encoding="ascii"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag", type=image_version)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    package(args.tag, args.output)
