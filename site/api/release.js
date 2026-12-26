// The downloads follow GitHub. /download/<system>/ leads to the newest file of that system and /api/release/ says which
// release that is: publishing a release is enough, the site needs no change. /privacy/full/ leads to the privacy
// note of that same release. The repository is public, no key is used.
const REPOSITORY = 'gabrizanni/mynotes';
const RELEASES = `https://github.com/${REPOSITORY}/releases`;
const ENDINGS = {
  mac: /-macOS-arm64\.dmg$/,
  windows: /-Windows-x64(-trial)?\.exe$/,
  deb: /-Linux-amd64(-trial)?\.deb$/,
  appimage: /-Linux-x86_64(-trial)?\.AppImage$/,
};
const NAMES = {
  mac: ['macOS-arm64.dmg'],
  windows: ['Windows-x64-trial.exe', 'Windows-x64.exe'],
  deb: ['Linux-amd64-trial.deb', 'Linux-amd64.deb'],
  appimage: ['Linux-x86_64-trial.AppImage', 'Linux-x86_64.AppImage'],
};
const FRESH_FOR = 300000; // GitHub allows 60 anonymous requests an hour: ask at most every five minutes.

let kept = null;

// For each system, the file of the newest release that has one: a release for the Mac alone does not take the others away.
function newest(releases) {
  const published = releases
    .filter((release) => !release.draft && release.published_at)
    .sort((a, b) => b.published_at.localeCompare(a.published_at));
  const files = {};
  for (const [system, ending] of Object.entries(ENDINGS)) {
    for (const release of published) {
      const asset = release.assets.find((one) => ending.test(one.name));
      if (asset) {
        files[system] = { url: asset.browser_download_url, size: asset.size, version: release.tag_name.replace(/^v/, '') };
        break;
      }
    }
  }
  if (!Object.keys(files).length) throw new Error('no release with files');
  return { version: published[0].tag_name.replace(/^v/, ''), files };
}

function ask(address, options = {}) {
  return fetch(address, { ...options, headers: { 'user-agent': 'mynotes-site', ...options.headers }, signal: AbortSignal.timeout(4000) });
}

async function fromApi() {
  const answer = await ask(`https://api.github.com/repos/${REPOSITORY}/releases?per_page=10`, {
    headers: { accept: 'application/vnd.github+json' },
  });
  if (!answer.ok) throw new Error(`GitHub answered ${answer.status}`);
  return newest(await answer.json());
}

// The API can refuse: its anonymous allowance is shared with everyone who asks from the same address. The public feed
// of releases still answers then, and the files have names that can be tried. Their sizes stay unknown.
async function fromFeed() {
  const answer = await ask(`${RELEASES}.atom`);
  if (!answer.ok) throw new Error(`the release feed answered ${answer.status}`);
  const tags = [...(await answer.text()).matchAll(/\/releases\/tag\/(v\d+\.\d+\.\d+)"/g)].map((found) => found[1]);
  const files = {};
  await Promise.all(Object.entries(NAMES).map(async ([system, names]) => {
    for (const tag of tags.slice(0, 3)) {
      for (const name of names) {
        const version = tag.slice(1);
        const url = `${RELEASES}/download/${tag}/MyNotes-${version}-${name}`;
        const found = await ask(url, { method: 'HEAD', redirect: 'manual' });
        if (found.status === 302) {
          files[system] = { url, version };
          return;
        }
      }
    }
  }));
  if (!Object.keys(files).length) throw new Error('no release with files');
  return { version: tags[0].slice(1), files };
}

async function latest() {
  if (kept && Date.now() - kept.at < FRESH_FOR) return kept.release;
  try {
    kept = { at: Date.now(), release: await fromApi().catch((error) => {
      console.error(error.message);
      return fromFeed();
    }) };
  } catch (error) {
    if (!kept) throw error; // With nothing kept there is nothing to say: the releases page stands in.
  }
  return kept.release;
}

module.exports = async function handler(request, response) {
  // Asked as /download/<system>/, rewritten to /api/release/?os=<system> (vercel.json).
  const address = new URL(request.url, 'https://site.invalid');
  const system = request.query?.os ?? address.searchParams.get('os') ?? address.pathname.match(/^\/download\/([a-z]+)/)?.[1]
    ?? (address.pathname.startsWith('/privacy/full') ? 'privacy' : null);
  let release = null;
  try {
    release = await latest();
  } catch (error) {
    console.error(error.message);
  }
  response.setHeader('Cache-Control', release ? 'public, max-age=0, s-maxage=300, stale-while-revalidate=86400' : 'no-store');
  if (system !== null) {
    const privacy = `https://github.com/${REPOSITORY}/blob/${release ? `v${release.version}` : 'main'}/docs/PRIVACY.md`;
    response.statusCode = 302;
    response.setHeader('Location', system === 'privacy' ? privacy : release?.files[system]?.url ?? RELEASES);
    return response.end();
  }
  response.statusCode = release ? 200 : 503;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  return response.end(JSON.stringify(release ?? { error: 'GitHub is not reachable' }));
};
