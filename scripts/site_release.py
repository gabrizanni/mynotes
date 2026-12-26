#!/usr/bin/env python3
"""Keep the downloads of site/ equal to a GitHub release, and set the public address of the site.

  python3 scripts/site_release.py v0.5.3            write version, links, sizes and SHA-256 of that release
  python3 scripts/site_release.py v0.5.3 --check    change nothing, fail if the site says something else
  python3 scripts/site_release.py --url https://…   set canonical, og:url, og:image, robots.txt and sitemap
  python3 scripts/site_release.py --ready           like --check, and fail while the public address is missing

In the pages, every element with data-release="…" and the two release lines of the structured data for search engines
are written by this script and never by hand. The facts come from
`gh release view <tag> --json tagName,isPrerelease,assets`; without a tag, from the release the site already names.
Sentences such as "is a pre-release" or "trial package" stay in the hands of who writes the page: when they are no
longer true for a release, the script stops and says so.
"""
from __future__ import annotations

import argparse
import html
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
REPOSITORY = "gabrizanni/mynotes"
# Each page, with the installation guide in its language.
PAGES = {"index.html": "INSTALL.it.md", "en/index.html": "INSTALL.md"}
ADDRESSED = (*PAGES, "robots.txt", "sitemap.xml")
PLACEHOLDER = "__SITE_URL__"
# One file per row of the download, told by the end of its name. The page calls three of them trial packages.
FILES = {
    "mac": "-macOS-arm64.dmg",
    "windows": "-Windows-x64-trial.exe",
    "deb": "-Linux-amd64-trial.deb",
    "appimage": "-Linux-x86_64-trial.AppImage",
}
ELEMENT = re.compile(r'<(?P<tag>\w+)(?P<attributes>[^<>]*\sdata-release="(?P<key>[^"]+)"[^<>]*)>(?P<text>[^<]*)')
HREF = re.compile(r'(\shref=")[^"]*(")')
# The same release for search engines, in the JSON-LD block.
STRUCTURED = {"version": re.compile(r'("softwareVersion": ")[^"]*(")'), "page-url": re.compile(r'("downloadUrl": ")[^"]*(")')}


class SiteError(RuntimeError):
    """The site and the release cannot be put in agreement by a script."""


def read_release(tag: str) -> dict:
    command = ["gh", "release", "view", tag, "--repo", REPOSITORY, "--json", "tagName,isPrerelease,assets"]
    try:
        answer = subprocess.run(command, capture_output=True, text=True, check=True)
    except FileNotFoundError as error:
        raise SiteError("gh is not installed: https://cli.github.com") from error
    except subprocess.CalledProcessError as error:
        raise SiteError(f"gh could not read release {tag}: {error.stderr.strip()}") from error
    return json.loads(answer.stdout)


def facts(release: dict) -> dict[str, str]:
    """What each data-release key must say."""
    tag = release["tagName"]
    if not release["isPrerelease"]:
        raise SiteError(f"{tag} is not a pre-release, but the pages say so: correct their sentences and this check.")
    base = f"https://github.com/{REPOSITORY}"
    values = {
        "version": tag.removeprefix("v"),
        "page-url": f"{base}/releases/tag/{tag}",
        "privacy-url": f"{base}/blob/{tag}/docs/PRIVACY.md",
    }
    for key, ending in FILES.items():
        found = [asset for asset in release["assets"] if asset["name"].endswith(ending)]
        if len(found) != 1:
            raise SiteError(f"{tag} has {len(found)} files that end with {ending}: the page needs exactly one.")
        asset = found[0]
        digest = str(asset.get("digest") or "")
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            raise SiteError(f"GitHub gives no SHA-256 for {asset['name']}.")
        values |= {
            f"{key}-file": asset["name"],
            f"{key}-size": f"{asset['size'] / 1_000_000:.0f}\N{NO-BREAK SPACE}MB",
            f"{key}-url": f"{base}/releases/download/{tag}/{asset['name']}",
            f"{key}-sha256": digest.removeprefix("sha256:"),
        }
    return values


def written(page: str, values: dict[str, str], name: str) -> str:
    """The page with the facts in place. An address goes in href, everything else in the text."""
    values = values | {"install-url": values["privacy-url"].replace("PRIVACY.md", PAGES[name])}
    seen = set()

    def put(match: re.Match[str]) -> str:
        key = match["key"]
        if key not in values:
            raise SiteError(f'{name}: nobody knows what data-release="{key}" is.')
        seen.add(key)
        value = html.escape(values[key])
        if not key.endswith("-url"):
            return f"<{match['tag']}{match['attributes']}>{value}"
        attributes, changed = HREF.subn(lambda href: f"{href[1]}{value}{href[2]}", match["attributes"])
        if changed != 1:
            raise SiteError(f'{name}: data-release="{key}" needs one href.')
        return f"<{match['tag']}{attributes}>{match['text']}"

    result = ELEMENT.sub(put, page)
    if missing := sorted(set(values) - seen):
        raise SiteError(f"{name} does not show: {', '.join(missing)}")
    for key, line in STRUCTURED.items():
        result, changed = line.subn(lambda match: f"{match[1]}{values[key]}{match[2]}", result)
        if changed != 1:
            raise SiteError(f"{name}: the structured data needs one {line.pattern.split(chr(34))[1]}.")
    return result


def named_tag(site: Path = SITE) -> str:
    match = re.search(r'data-release="version">([^<]+)<', (site / "index.html").read_text(encoding="utf-8"))
    if not match:
        raise SiteError("The site names no version: give the tag of the release.")
    return f"v{match[1]}"


def differences(release: dict, site: Path = SITE) -> list[str]:
    """The lines of the site that do not agree with the release."""
    values, found = facts(release), []
    for name in PAGES:
        page = (site / name).read_text(encoding="utf-8")
        right = written(page, values, name)
        found += [f"{name}:{number}: {old.strip()[:160]}"
                  for number, (old, new) in enumerate(zip(page.splitlines(), right.splitlines()), 1) if old != new]
    return found


def update(release: dict, site: Path = SITE) -> list[str]:
    values, changed = facts(release), []
    pages = {name: (site / name).read_text(encoding="utf-8") for name in PAGES}
    for name, right in {name: written(page, values, name) for name, page in pages.items()}.items():
        if right != pages[name]:
            (site / name).write_text(right, encoding="utf-8")
            changed.append(name)
    return changed


def address(site: Path = SITE) -> str:
    """The address the site has now: the placeholder until somebody gives the real one."""
    match = re.search(r'<link rel="canonical" href="([^"]+)/">', (site / "index.html").read_text(encoding="utf-8"))
    if not match:
        raise SiteError("index.html has no canonical address.")
    return match[1]


def set_address(url: str, site: Path = SITE) -> str:
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or parts.path.strip("/") or parts.query or parts.fragment:
        raise SiteError("The address must be like https://example.org, without a path.")
    new, old = f"https://{parts.netloc}", address(site)
    for name in ADDRESSED:
        path = site / name
        text = path.read_text(encoding="utf-8")
        if old not in text:
            raise SiteError(f"{name} does not contain {old}.")
        path.write_text(text.replace(old, new), encoding="utf-8")
    return new


def main(arguments: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("tag", nargs="?", help="release to read, for example v0.5.3; default: the one the site names")
    parser.add_argument("--check", action="store_true", help="change nothing; exit 1 if the site and the release differ")
    parser.add_argument("--ready", action="store_true", help="like --check, and exit 1 if the public address is missing")
    parser.add_argument("--url", help="public address of the site; alone, it does not read the release")
    options = parser.parse_args(arguments)
    if (options.check or options.ready) and options.url:
        parser.error("--check and --ready change nothing: use --url alone")
    try:
        if options.url:
            print(f"address: {set_address(options.url)}")
            if not options.tag:
                return 0
        release = read_release(options.tag or named_tag())
        if options.check or options.ready:
            if wrong := differences(release):
                print("\n".join(["The site does not agree with the release:", *wrong]), file=sys.stderr)
                return 1
            print(f"The site agrees with {release['tagName']}.")
            if address() == PLACEHOLDER:
                print("Its public address is still missing: use --url before publishing.",
                      file=sys.stderr if options.ready else sys.stdout)
                return 1 if options.ready else 0
            return 0
        changed = update(release)
        print(f"{release['tagName']}: {', '.join(changed) if changed else 'nothing to change'}")
        return 0
    except SiteError as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
