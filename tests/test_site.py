from __future__ import annotations

import json
import re
import shutil
import subprocess
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit

import pytest


ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
ADDRESS = "https://mynotes-student.vercel.app"
RELEASES = "https://github.com/gabrizanni/mynotes/releases"
# Each Italian page and its English twin.
TWINS = {
    "index.html": "en/index.html",
    "installa/index.html": "en/install/index.html",
    "privacy/index.html": "en/privacy/index.html",
}
PAGES = (*TWINS, *TWINS.values())
SYSTEMS = {"mac", "windows", "deb", "appimage"}
ENDINGS = ("macOS-arm64.dmg", "Windows-x64-trial.exe", "Linux-amd64-trial.deb", "Linux-x86_64-trial.AppImage")

# The release ZIP carries the tests and not the site.
pytestmark = pytest.mark.skipif(not SITE.is_dir(), reason="needs the site")


class _Page(HTMLParser):
    def __init__(self, path: Path) -> None:
        super().__init__()
        self.elements: list[tuple[str, dict[str, str | None]]] = []
        self.inline: list[str] = []
        self._open = ""
        self.feed(path.read_text(encoding="utf-8"))

    def handle_starttag(self, tag, attributes):
        self.elements.append((tag, dict(attributes)))
        # Data for search engines: no browser runs it, so the Content-Security-Policy lets it be.
        self._open = "data" if ("type", "application/ld+json") in attributes else tag

    def handle_endtag(self, tag):
        self._open = ""

    def handle_data(self, data):
        if self._open in ("script", "style") and data.strip():
            self.inline.append(data)
        elif self._open == "data":
            json.loads(data)

    def every(self, name: str) -> list[str]:
        return [value for _, attributes in self.elements if (value := attributes.get(name)) is not None]

    def loaded(self) -> list[str]:
        """What the browser asks for by itself. Links that a person follows are not here."""
        found = []
        for tag, attributes in self.elements:
            if tag == "link" and attributes.get("rel") in ("canonical", "alternate"):
                continue
            if tag in ("link", "image", "use"):
                found.append(attributes.get("href") or "")
            found.append(attributes.get("src") or "")
            found += [part.split()[0] for part in (attributes.get("srcset") or "").split(",") if part.strip()]
        return [address for address in found if address and not address.startswith("#")]


def _public(name: str) -> str:
    return "/" + name.removesuffix("index.html")


@pytest.mark.parametrize("name", TWINS)
def test_the_two_languages_have_the_same_structure(name: str) -> None:
    italian, english = (_Page(SITE / page) for page in (name, TWINS[name]))
    shape = [[(tag, attributes.get("class")) for tag, attributes in page.elements] for page in (italian, english)]
    assert shape[0] == shape[1]


@pytest.mark.parametrize("name", (*PAGES, "404.html"))
def test_a_page_is_whole_local_and_allowed_by_its_own_policy(name: str) -> None:
    page = _Page(SITE / name)
    assert page.inline == [] and page.every("style") == [], "the Content-Security-Policy blocks inline code"
    assert not [key for _, attributes in page.elements for key in attributes if key.startswith("on")]
    for address in page.loaded():
        parts = urlsplit(address)
        assert not parts.scheme and not parts.netloc and parts.path.startswith("/"), address
        assert (SITE / parts.path.lstrip("/")).is_file(), address
    ids = page.every("id")
    assert len(ids) == len(set(ids))
    for tag, attributes in page.elements:
        if tag == "img":
            assert attributes.get("width") and attributes.get("height") and "alt" in attributes


@pytest.mark.parametrize("name", PAGES)
def test_every_link_inside_the_site_leads_somewhere(name: str) -> None:
    for address in _Page(SITE / name).every("href"):
        parts = urlsplit(address)
        if parts.scheme or parts.netloc or parts.path.startswith("/assets/") or parts.path == "/favicon.ico":
            continue
        if parts.path == "/privacy/full/":  # answered by the function: see vercel.json
            continue
        if parts.path == "/mac.sh":  # a file, not a page
            assert (SITE / "mac.sh").is_file()
            continue
        if parts.path.startswith("/download/"):
            assert parts.path.split("/")[2] in SYSTEMS and parts.path.endswith("/"), address
            continue
        target = SITE / parts.path.lstrip("/") / "index.html" if parts.path else SITE / name
        assert target.is_file(), address
        if parts.fragment:
            assert parts.fragment in _Page(target).every("id"), address


@pytest.mark.parametrize(("italian", "english"), TWINS.items())
def test_a_page_names_its_own_address_and_no_release(italian: str, english: str) -> None:
    for name in (italian, english):
        text = (SITE / name).read_text(encoding="utf-8")
        assert f'<link rel="canonical" href="{ADDRESS}{_public(name)}">' in text
        assert f'hreflang="it" href="{ADDRESS}{_public(italian)}"' in text
        assert f'hreflang="en" href="{ADDRESS}{_public(english)}"' in text
        # Versions and files come from GitHub while the visitor reads: written here they would grow old.
        assert "/releases/download/" not in text and not re.search(r"MyNotes-\d|softwareVersion", text)


def test_the_sitemap_lists_the_pages() -> None:
    sitemap = (SITE / "sitemap.xml").read_text(encoding="utf-8")
    assert sorted(re.findall(r"<loc>(.*?)</loc>", sitemap)) == sorted(ADDRESS + _public(name) for name in PAGES)
    assert f"Sitemap: {ADDRESS}/sitemap.xml" in (SITE / "robots.txt").read_text(encoding="utf-8")


def test_the_terminal_installer_is_the_one_the_pages_offer() -> None:
    for name in ("installa/index.html", "en/install/index.html"):
        assert f"curl -fsSL {ADDRESS.rstrip('/')}/mac.sh | sh" in (SITE / name).read_text(encoding="utf-8")
    script = (SITE / "mac.sh").read_text(encoding="utf-8")
    assert '"$site/download/mac/"' in script and "shasum -a 256" in script
    assert script.rstrip().endswith('main "$@"'), "half a download of the script must do nothing"
    if shutil.which("sh"):
        subprocess.run(["sh", "-n", str(SITE / "mac.sh")], check=True)


def test_vercel_publishes_the_pages_with_a_strict_policy() -> None:
    settings = json.loads((SITE / "vercel.json").read_text(encoding="utf-8"))
    headers = {item["key"]: item["value"] for rule in settings["headers"] for item in rule["headers"]
               if rule["source"] == "/(.*)"}
    policy = headers["Content-Security-Policy"]
    assert "default-src 'none'" in policy and "unsafe" not in policy and "http" not in policy
    assert "connect-src 'self'" in policy, "the pages ask their own site which release is current"
    assert headers["X-Content-Type-Options"] == "nosniff"
    skip = settings["ignoreCommand"]
    assert "git diff --quiet" in skip and len(skip) <= 256, "the limit of Vercel"
    assert settings["rewrites"] == [
        {"source": "/download/:os/", "destination": "/api/release/?os=:os"},
        {"source": "/privacy/full/", "destination": "/api/release/?os=privacy"},
    ]
    css = (SITE / "assets/site.css").read_text(encoding="utf-8")
    for address in re.findall(r"url\(\"?([^)\"]+)", css):
        assert (SITE / "assets" / address).is_file(), address


# The function behind the downloads, run with a GitHub made up here.
_HARNESS = """
const [file, input] = process.argv.slice(1);
const { releases, feed, addresses } = JSON.parse(input);
global.fetch = async (url) => {
  if (url.startsWith('https://api.github.com/'))
    return { ok: releases !== null, status: releases ? 200 : 403, json: async () => releases };
  if (url.endsWith('/releases.atom')) {
    const links = (feed?.tags ?? []).map((tag) => `<link href="${url.slice(0, -5)}/tag/${tag}"/>`);
    return { ok: feed !== null, status: feed ? 200 : 503, text: async () => links.join('') };
  }
  return { status: feed.files.includes(url.split('/').pop()) ? 302 : 404 };
};
console.error = () => {};
const handler = require(file);
(async () => {
  const answers = [];
  for (const url of addresses) {
    const answer = { headers: {}, setHeader(key, value) { this.headers[key] = value; }, end(body) { this.body = body ?? ''; } };
    await handler({ url }, answer);
    answers.push({ status: answer.statusCode, headers: answer.headers, body: answer.body });
  }
  console.log(JSON.stringify(answers));
})();
"""


def _ask(releases: list | None, *addresses: str, feed: dict | None = None) -> list[dict]:
    node = shutil.which("node")
    if not node:
        pytest.skip("needs Node")
    given = json.dumps({"releases": releases, "feed": feed, "addresses": addresses})
    done = subprocess.run([node, "-e", _HARNESS, str(SITE / "api" / "release.js"), given],
                          capture_output=True, text=True, check=True, timeout=60)
    return json.loads(done.stdout)


def _release(version: str, day: int, endings: tuple[str, ...], draft: bool = False) -> dict:
    names = [f"MyNotes-{version}-{ending}" for ending in endings]
    return {
        "tag_name": f"v{version}", "draft": draft, "published_at": f"2026-01-{day:02d}T00:00:00Z",
        "assets": [{"name": name, "size": 1_000_000, "browser_download_url": f"{RELEASES}/download/v{version}/{name}"}
                   for name in (*(f"{name}.sha256" for name in names), *names)],
    }


def test_the_downloads_lead_to_the_newest_file_of_each_system() -> None:
    releases = [
        _release("2.0.0", 9, ENDINGS, draft=True),
        _release("1.0.0", 1, ENDINGS),
        _release("1.0.1", 2, ENDINGS[:1]),  # a fix for the Mac alone
    ]
    *redirects, about = _ask(releases, *(f"/download/{system}/" for system in ("mac", "windows", "deb", "appimage")),
                             "/api/release/")
    assert [answer["status"] for answer in redirects] == [302] * 4
    assert [answer["headers"]["Location"].removeprefix(f"{RELEASES}/download/") for answer in redirects] == [
        f"v1.0.1/MyNotes-1.0.1-{ENDINGS[0]}",
        *(f"v1.0.0/MyNotes-1.0.0-{ending}" for ending in ENDINGS[1:]),
    ]
    assert about["status"] == 200 and "s-maxage=300" in about["headers"]["Cache-Control"]
    body = json.loads(about["body"])
    assert body["version"] == "1.0.1" and set(body["files"]) == SYSTEMS


def test_the_full_privacy_note_is_the_one_of_the_release_offered() -> None:
    [note] = _ask([_release("1.0.1", 2, ENDINGS)], "/privacy/full/")
    assert note["headers"]["Location"] == "https://github.com/gabrizanni/mynotes/blob/v1.0.1/docs/PRIVACY.md"


def test_when_the_api_refuses_the_release_feed_still_gives_the_files() -> None:
    feed = {"tags": ["v1.0.1", "v1.0.0"], "files": [f"MyNotes-1.0.1-{ENDINGS[0]}", f"MyNotes-1.0.0-{ENDINGS[1]}"]}
    mac, windows, deb, about = _ask(None, "/download/mac/", "/download/windows/", "/download/deb/", "/api/release/",
                                    feed=feed)
    assert mac["headers"]["Location"] == f"{RELEASES}/download/v1.0.1/MyNotes-1.0.1-{ENDINGS[0]}"
    assert windows["headers"]["Location"] == f"{RELEASES}/download/v1.0.0/MyNotes-1.0.0-{ENDINGS[1]}"
    assert deb["headers"]["Location"] == RELEASES
    assert about["status"] == 200 and json.loads(about["body"])["version"] == "1.0.1"


def test_without_github_the_downloads_lead_to_the_releases_page() -> None:
    download, unknown, about = _ask(None, "/api/release/?os=mac", "/download/nothing/", "/api/release/")
    assert download["headers"]["Location"] == unknown["headers"]["Location"] == RELEASES
    assert about["status"] == 503 and about["headers"]["Cache-Control"] == "no-store"
