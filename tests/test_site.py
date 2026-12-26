from __future__ import annotations

import importlib.util
import json
import re
import shutil
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit

import pytest


ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
PAGES = ("index.html", "en/index.html")

# The release ZIP carries the tests and not the site.
pytestmark = pytest.mark.skipif(not SITE.is_dir(), reason="needs the site")


def _script():
    spec = importlib.util.spec_from_file_location("site_release", ROOT / "scripts" / "site_release.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _release(tag: str = "v9.8.7") -> dict:
    version = tag[1:]
    names = (
        f"MyNotes-{version}-macOS-arm64.dmg",
        f"MyNotes-{version}-Windows-x64-trial.exe",
        f"MyNotes-{version}-Linux-amd64-trial.deb",
        f"MyNotes-{version}-Linux-x86_64-trial.AppImage",
    )
    assets = [{"name": name, "size": (number + 1) * 11_400_000, "digest": f"sha256:{str(number) * 64}"}
              for number, name in enumerate(names)]
    checksums = [{"name": f"{name}.sha256", "size": 100, "digest": f"sha256:{'f' * 64}"} for name in names]
    return {"tagName": tag, "isPrerelease": True, "assets": [*checksums, *assets]}


class _Page(HTMLParser):
    def __init__(self, path: Path) -> None:
        super().__init__()
        self.elements: list[tuple[str, dict[str, str | None]]] = []
        self.inline: list[str] = []
        self.structured: list[dict] = []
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
            self.structured.append(json.loads(data))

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


@pytest.fixture
def site(tmp_path: Path) -> Path:
    copy = tmp_path / "site"
    shutil.copytree(SITE, copy, ignore=shutil.ignore_patterns("shots", "fonts"))
    return copy


def test_a_new_release_reaches_both_pages_and_check_sees_the_old_one(site: Path) -> None:
    script, release = _script(), _release()
    assert script.differences(release, site)
    assert script.update(release, site) == list(PAGES)
    assert script.differences(release, site) == [] and script.update(release, site) == []
    assert script.named_tag(site) == "v9.8.7"
    for name in PAGES:
        page = (site / name).read_text(encoding="utf-8")
        for asset in release["assets"][4:]:
            assert f'/releases/download/v9.8.7/{asset["name"]}"' in page
            assert f'>{asset["digest"][7:]}<' in page
        assert ">11\N{NO-BREAK SPACE}MB<" in page and ">46\N{NO-BREAK SPACE}MB<" in page
        assert f"/blob/v9.8.7/docs/{script.PAGES[name]}" in page
        [data] = _Page(site / name).structured
        assert data["softwareVersion"] == "9.8.7" and data["downloadUrl"].endswith("/releases/tag/v9.8.7")


def test_the_version_is_written_nowhere_else(site: Path) -> None:
    script = _script()
    version = script.named_tag(site)[1:]
    script.update(_release(), site)
    for name in PAGES:
        assert version not in (site / name).read_text(encoding="utf-8"), name


@pytest.mark.parametrize("break_it", (
    lambda release: release.update(isPrerelease=False),
    lambda release: release["assets"].pop(),
    lambda release: release["assets"][-1].update(name="MyNotes-9.8.7-Linux-x86_64.AppImage"),
    lambda release: release["assets"][-1].update(digest=None),
))
def test_a_release_the_page_would_describe_wrongly_changes_nothing(site: Path, break_it) -> None:
    script, release = _script(), _release()
    before = [(site / name).read_bytes() for name in PAGES]
    break_it(release)
    with pytest.raises(script.SiteError):
        script.update(release, site)
    assert [(site / name).read_bytes() for name in PAGES] == before


def test_the_address_is_set_everywhere_and_can_change(site: Path) -> None:
    script = _script()
    for address in ("https://notes.example.org", "https://other.example.org"):
        script.set_address(f"{address}/", site)
        for name in script.ADDRESSED:
            text = (site / name).read_text(encoding="utf-8")
            assert address in text and script.PLACEHOLDER not in text, name
    assert "notes.example.org" not in (site / "sitemap.xml").read_text(encoding="utf-8")
    for wrong in ("http://example.org", "example.org", "https://example.org/page"):
        with pytest.raises(script.SiteError):
            script.set_address(wrong, site)


def test_ready_waits_for_the_address_and_check_does_not(site: Path, monkeypatch, capsys) -> None:
    script, release = _script(), _release()
    script.update(release, site)
    now = script.address(site)
    for name in script.ADDRESSED:
        text = (site / name).read_text(encoding="utf-8")
        (site / name).write_text(text.replace(now, script.PLACEHOLDER), encoding="utf-8")
    monkeypatch.setattr(script, "read_release", lambda tag: release)
    for function in (script.differences, script.address, script.named_tag, script.set_address):
        monkeypatch.setattr(function, "__defaults__", (site,))
    assert script.main(["--check"]) == 0 and script.main(["--ready"]) == 1
    assert "--url" in capsys.readouterr().err
    assert script.main(["--url", "https://notes.example.org"]) == 0 and script.main(["--ready"]) == 0


def test_the_two_languages_have_the_same_structure() -> None:
    italian, english = (_Page(SITE / name) for name in PAGES)
    assert italian.structured[0].keys() == english.structured[0].keys()
    shape = [[(tag, attributes.get("class"), attributes.get("data-release")) for tag, attributes in page.elements]
             for page in (italian, english)]
    assert shape[0] == shape[1]


@pytest.mark.parametrize("name", (*PAGES, "404.html"))
def test_a_page_is_whole_local_and_allowed_by_its_own_policy(name: str) -> None:
    page = _Page(SITE / name)
    assert page.inline == [] and page.every("style") == [], "the Content-Security-Policy blocks inline code"
    assert not [key for _, attributes in page.elements for key in attributes if key.startswith("on")]
    for address in page.loaded():
        parts = urlsplit(address)
        assert not parts.scheme and not parts.netloc, address
        base = SITE if address.startswith("/") else (SITE / name).parent
        assert (base / parts.path.lstrip("/")).is_file(), address
    ids = page.every("id")
    assert len(ids) == len(set(ids))
    for address in page.every("href"):
        if address.startswith("#"):
            assert address[1:] in ids, address
    for tag, attributes in page.elements:
        if tag == "img":
            assert attributes.get("width") and attributes.get("height") and "alt" in attributes


def test_vercel_publishes_a_static_folder_with_a_strict_policy() -> None:
    settings = json.loads((SITE / "vercel.json").read_text(encoding="utf-8"))
    headers = {item["key"]: item["value"] for rule in settings["headers"] for item in rule["headers"]
               if rule["source"] == "/(.*)"}
    policy = headers["Content-Security-Policy"]
    assert "default-src 'none'" in policy and "unsafe" not in policy and "http" not in policy
    assert headers["X-Content-Type-Options"] == "nosniff"
    skip = settings["ignoreCommand"]
    assert "git diff --quiet" in skip and "__SITE_URL__" in skip and len(skip) <= 256, "the limit of Vercel"
    css = (SITE / "assets/site.css").read_text(encoding="utf-8")
    for address in re.findall(r"url\(\"?([^)\"]+)", css):
        assert (SITE / "assets" / address).is_file(), address
