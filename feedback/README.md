# The service that receives the reports

The app's "Feedback" ("Segnala") sends here the problems and the ideas of who uses MyNotes. One Vercel
function, `POST /api/report`: it checks a report, keeps it as a private file and, if asked to, mails it to the
maintainer. It is a Vercel project by itself, apart from the site. What a student is told is in
[PRIVACY.md](../docs/PRIVACY.md); what the engine sends, in [SERVE.md](../docs/SERVE.md#reports-to-the-maintainer).

| Request | Answer |
| --- | --- |
| A report as in [`lib/schema.json`](lib/schema.json), at most 64 KB | 200 `{ok: true, id}` |
| Another method, another type, too long, any other field | 405, 415, 413, 400 `{ok: false, error}` |
| It could not be kept | 500 `{ok: false, error: "storage"}`: the app keeps it and the student can try again |

Each report is `reports/YYYY-MM-DD/<id>.json` in a **private** Blob store: `{id, receivedAt, report}`, with the day in
UTC. Nothing about the connection is saved with it, and the logs of the function have no word of a report.

`lib/schema.json` and `src/mynotes/resources/feedback-schema.json` are the same file: change both together
(`tests/test_feedback.py` compares them). A new field needs a new `schema` number, and the service must accept
the old one too: students do not update on the same day.

## Tests

```bash
cd feedback && npm test
```

They need no network, no account and no `npm install`.

## Deploy

From this folder, once:

```bash
vercel link
vercel blob create-store mynotes-reports --access private --region fra1 --yes
vercel deploy --prod
```

Connecting the store to the project sets its variables. The others are optional, and are written only in the
settings of the Vercel project, never here:

| Variable | |
| --- | --- |
| `RESEND_API_KEY`, `FEEDBACK_TO` | With both, each report also comes by mail, with the JSON attached. A mail that fails loses nothing |
| `FEEDBACK_FROM` | The sender, on a domain verified in Resend. Without it, Resend's test sender, which only writes to the owner of the Resend account |

Two things to set by hand in the dashboard: a rate limit in **Firewall** for `/api/report` (for example 10
requests in 10 minutes for each IP), and no Deployment Protection on production, or the app is asked to sign in.

The app calls the address in `ENDPOINT` of `src/mynotes/feedback.py`. To try another deployment, start the engine
with `MYNOTES_FEEDBACK_URL`.

## Reading and deleting

The sure way is the dashboard: **Storage** → `mynotes-reports` → `reports/YYYY-MM-DD/`. From there a file can be read and
deleted. With the mail on, each report also arrives by itself.

The same from the command line, when the CLI has the credentials of the store:

```bash
vercel blob list --prefix reports/2026-12-26/
vercel blob get reports/2026-12-26/<id>.json --access private
vercel blob delete reports/2026-12-26/<id>.json
```

A student who wants a report deleted sends its `<id>`: delete the file, and the mail too.
