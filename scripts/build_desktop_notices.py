#!/usr/bin/env python3
"""List the npm packages and Rust crates inside MyNotes Desktop, with the license each declares.

Reads desktop/package-lock.json and desktop/src-tauri/Cargo.lock, writes desktop/THIRD_PARTY.md.
npm licenses are in the lock file. Cargo.lock has none, so every crate is downloaded from
crates.io, checked against its locked checksum and read for its own Cargo.toml: no Rust toolchain,
nothing executed. An undeclared license is listed as "to verify", never guessed.
"""
from __future__ import annotations

import argparse
import json
import re
import tarfile
import tempfile
import textwrap
import tomllib
from collections import defaultdict
from pathlib import Path

from build_dmg import download, sha256
from check_public_tree import ROOT

NPM_LOCK = ROOT / "desktop/package-lock.json"
CARGO_LOCK = ROOT / "desktop/src-tauri/Cargo.lock"
OUTPUT = ROOT / "desktop/THIRD_PARTY.md"
TO_VERIFY = "To verify"


def platform(triple: str, *flags: str, **values: str) -> set[str]:
    """What a `[target.'cfg(...)'.dependencies]` table is compared with."""
    return {triple, *flags, 'target_pointer_width="64"', 'target_endian="little"', *(f'{key}="{value}"' for key, value in values.items())}


PLATFORMS = (
    platform("x86_64-unknown-linux-gnu", "unix", target_family="unix", target_os="linux", target_env="gnu", target_vendor="unknown", target_arch="x86_64"),
    platform("aarch64-apple-darwin", "unix", target_family="unix", target_os="macos", target_env="", target_vendor="apple", target_arch="aarch64"),
    platform("x86_64-pc-windows-msvc", "windows", target_family="windows", target_os="windows", target_env="msvc", target_vendor="pc", target_arch="x86_64"),
)


def applies(target: str, current: set[str]) -> bool:
    """Whether a target table (a triple or a `cfg(...)` expression) holds on a platform."""
    if not target.startswith("cfg("):
        return target in current
    tokens = re.findall(r'\w+\s*=\s*"[^"]*"|\w+|[(),]', target[len("cfg("):-1])

    def value() -> bool:
        token = re.sub(r"\s", "", tokens.pop(0))
        if token not in {"any", "all", "not"}:
            return token in current
        tokens.pop(0)  # (
        values = []
        while tokens[0] != ")":
            if tokens[0] == ",":
                tokens.pop(0)
            else:
                values.append(value())
        tokens.pop(0)
        return {"any": any(values), "all": all(values), "not": not all(values)}[token]

    return value()


def linked_names(manifest: dict, current: set[str]) -> set[str]:
    """Dependencies compiled into the program: not the build scripts' or the tests'."""
    tables = [manifest, *(table for target, table in manifest.get("target", {}).items() if applies(target, current))]
    return {spec.get("package", name) if isinstance(spec, dict) else name
            for table in tables for name, spec in table.get("dependencies", {}).items()}


def declared_license(package: dict) -> str:
    if package.get("license"):
        return package["license"]
    return f"{TO_VERIFY} (its license file: {package['license-file']})" if package.get("license-file") else TO_VERIFY


def npm_packages(lock: dict) -> list[tuple[str, str, str]]:
    return [(path.rpartition("node_modules/")[2], package["version"], package.get("license") or TO_VERIFY)
            for path, package in lock["packages"].items()
            if path and not package.get("dev") and not package.get("devOptional")]


def crates(cache: Path, *, offline: bool) -> list[tuple[str, str, str]]:
    """Walk Cargo.lock from the app, once per platform, leaving out procedural macros."""
    locked = defaultdict(list)
    for package in tomllib.loads(CARGO_LOCK.read_text())["package"]:
        locked[package["name"]].append(package)
    manifests: dict[tuple[str, str], dict] = {}

    def manifest(package: dict) -> dict:
        key = package["name"], package["version"]
        if key not in manifests:
            stem = "-".join(key)
            if "source" not in package:
                manifests[key] = tomllib.loads(CARGO_LOCK.with_name("Cargo.toml").read_text())
            else:
                url = f"https://static.crates.io/crates/{key[0]}/{stem}.crate"
                with tarfile.open(download(url, cache / f"{stem}.crate", package["checksum"], offline=offline)) as archive:
                    manifests[key] = tomllib.loads(archive.extractfile(f"{stem}/Cargo.toml").read().decode("utf-8"))
        return manifests[key]

    linked: dict[tuple[str, str], str] = {}
    for current in PLATFORMS:
        waiting, seen = list(locked["mynotes-desktop"]), set()
        while waiting:
            package = waiting.pop()
            key = package["name"], package["version"]
            source = manifest(package)
            if key in seen or source.get("lib", {}).get("proc-macro"):
                continue
            seen.add(key)
            if "source" in package:
                linked[key] = declared_license(source["package"])
            names = linked_names(source, current)
            for dependency in package.get("dependencies", []):
                name, _, version = dependency.partition(" ")
                if name in names:
                    waiting += [found for found in locked[name] if not version or found["version"] == version.split(" ")[0]]
    return [(name, version, license_name) for (name, version), license_name in linked.items()]


def by_license(packages: list[tuple[str, str, str]]) -> str:
    groups = defaultdict(list)
    for name, version, license_name in sorted(packages):
        groups[license_name].append(f"{name}\N{NO-BREAK SPACE}{version}")
    ordered = sorted(groups.items(), key=lambda group: (-len(group[1]), group[0]))
    return "\n".join(textwrap.fill(f"- **{license_name}** ({len(names)}): {', '.join(names)}", 100, subsequent_indent="  ",
                                   break_long_words=False, break_on_hyphens=False) for license_name, names in ordered)


def lock_stamp() -> str:
    return f"<!-- package-lock.json {sha256(NPM_LOCK)}, Cargo.lock {sha256(CARGO_LOCK)} -->"


def render(npm: list[tuple[str, str, str]], rust: list[tuple[str, str, str]]) -> str:
    return f"""# Third-party packages in MyNotes Desktop

{lock_stamp()}

Generated by `uv run python scripts/build_desktop_notices.py`; do not edit. Licenses are the ones each
package declares, under its own name and version. Fonts and downloaded components are in
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

## Interface: {len(npm)} npm packages

Runtime dependencies in `package-lock.json`. Sources: `https://www.npmjs.com/package/<name>`.

{by_license(npm)}

## Shell: {len(rust)} Rust crates

Dependencies in `Cargo.lock` that are compiled into the program on Linux, macOS or Windows, without
build scripts and procedural macros. The lock file does not say which optional parts only the build
uses (`cargo_metadata`, for example), so a few of these may not be in the program.
Sources: `https://crates.io/crates/<name>/<version>`.

{by_license(rust)}
"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=Path(tempfile.gettempdir()) / "mynotes-crates", help="folder for the verified crate downloads")
    parser.add_argument("--offline", action="store_true", help="use only the verified cache")
    parser.add_argument("--check", action="store_true", help="only check that the list was generated from the current lock files")
    arguments = parser.parse_args()
    if arguments.check:
        if not OUTPUT.is_file() or lock_stamp() not in OUTPUT.read_text(encoding="utf-8"):
            raise SystemExit(f"{OUTPUT.relative_to(ROOT)} is older than its lock files: run this script without --check")
    else:
        OUTPUT.write_text(render(npm_packages(json.loads(NPM_LOCK.read_text())), crates(arguments.cache, offline=arguments.offline)), encoding="utf-8")
        print(OUTPUT.relative_to(ROOT))
