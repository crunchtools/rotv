#!/usr/bin/env python3
"""Fetch the embedding model at a pinned revision and verify every file.

fastembed maps ``BAAI/bge-small-en-v1.5`` to a Hugging Face repo and, left to
itself, downloads whatever is at that repo's HEAD at build time -- an unpinned,
unverified dependency. This script fetches one immutable commit (``model-pin.json``),
verifies the size and checksum of every file against the committed manifest, and
writes ``refs/main`` so fastembed loads exactly this revision from the cache,
offline, at runtime. A changed or missing file fails the build.

Usage: fetch-embedding-model.py <cache_dir> [<manifest>]
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

from huggingface_hub import snapshot_download
from huggingface_hub.file_download import repo_folder_name


def git_blob_sha1(data: bytes) -> str:
    """The sha1 git assigns a blob -- sha1(b"blob <len>\\0" + content).

    It is what the Hugging Face tree API reports as a non-LFS file's ``oid``,
    so it verifies those files without needing their sha256 ahead of time.
    """
    header = b"blob %d\0" % len(data)
    return hashlib.sha1(header + data).hexdigest()  # noqa: S324 (matching git's algorithm, not a security hash)


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__, file=sys.stderr)
        return 2
    cache_dir = Path(sys.argv[1])
    manifest_path = (
        Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).parent.parent / "model-pin.json"
    )

    manifest = json.loads(manifest_path.read_text())
    repo = manifest["repo"]
    revision = manifest["revision"]
    files: dict[str, dict] = manifest["files"]

    print(f"Fetching {repo}@{revision} into {cache_dir}")
    snapshot_download(
        repo_id=repo,
        revision=revision,
        allow_patterns=list(files),
        cache_dir=str(cache_dir),
    )

    repo_dir = cache_dir / repo_folder_name(repo_id=repo, repo_type="model")
    snapshot = repo_dir / "snapshots" / revision

    errors: list[str] = []
    for name, want in files.items():
        path = snapshot / name
        if not path.is_file():
            errors.append(f"{name}: missing from the downloaded snapshot")
            continue
        data = path.read_bytes()
        if len(data) != want["size"]:
            errors.append(f"{name}: size {len(data)} != pinned {want['size']}")
            continue
        if "sha256" in want:
            got, exp, algo = sha256(data), want["sha256"], "sha256"
        else:
            got, exp, algo = git_blob_sha1(data), want["git_blob_sha1"], "git-blob-sha1"
        if got != exp:
            errors.append(f"{name}: {algo} {got} != pinned {exp}")
        else:
            print(f"  verified {name} ({algo})")

    # Guard against an upstream file that slipped into the snapshot unpinned.
    present = {p.name for p in snapshot.iterdir() if p.is_file()}
    for extra in present - set(files):
        errors.append(f"{extra}: present in the snapshot but not pinned in the manifest")

    if errors:
        print("\nEmbedding model verification FAILED:", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        return 1

    # fastembed loads offline by resolving the "main" ref to a commit; a download
    # pinned to a bare commit sha writes no ref, so write it ourselves.
    refs = repo_dir / "refs"
    refs.mkdir(parents=True, exist_ok=True)
    (refs / "main").write_text(revision)

    print(f"\nEmbedding model pinned and verified at {revision}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
