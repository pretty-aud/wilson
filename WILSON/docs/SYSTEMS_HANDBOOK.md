# WILSON — Systems Handbook

**Version 1.0.0 · 2026-07-30 · written from the frozen post-Session-15 tree
(commit `09b4405`) and updated in place for Session 17's changes
(`b726e75`, `6ab10c6`). Branch `feat/multi-user-v1`.**

> The handbook is a **release gate**, which makes it a maintenance
> obligation: anything that changes what it describes changes it in the same
> commit. S17's edits are concentrated in §3.1 (managed-files containment),
> §4.4, §4.6 and §4.9 (migration 0030 and its ordering rule), §13.1, §13.4,
> §15 (test counts), §16 (one of the two open criticals is now closed) and
> §17, which shrank the most.

---

## 0. How to read this document

This is the "how the whole thing works, and what talks to what" document for
WILSON, the Petal Studios creative-production platform. It was written by
reading the code, not by summarising earlier documents, and it is meant to be
trusted verbatim by readers who cannot check.

**Two audiences, deliberately.**

1. **Humans joining the project.** Read §1–§3 for orientation, then whichever
   system section you are about to touch. §14 ("Who talks to whom") is the
   fastest way to build a mental model.
2. **Claude accounts receiving this as seed material** for a Claude project, a
   skill, or a `CLAUDE.md`. Every section is self-contained and excerptable;
   invariants are stated *with the reason they exist*, so an agent acting on
   an excerpt can tell the difference between a convention it may change and a
   load-bearing rule it must not.

**What this document is not.** It is not the project's history — that is
`docs/MASTER_PLAN.md`, which stays the living record of the multi-user
migration (session ledger, locked decisions, carry-forward gaps). The handbook
supersedes nothing; it is the timeless "how it works now". Where the two ever
disagree, the code is the authority and both documents are wrong.

**Secrets.** This repository is **public**. "Private" here means Audrey hands
this document out manually, not that the file is hidden. Nothing in it is a
secret: no keys, no tokens, no passwords, no connection strings. Environment
variables are named, never valued. The Supabase project references and
hostnames below are already public in this repo's other docs and in the shipped
web bundle (see §4.1 on why anon keys are public by design).

**Conventions used below.**

- `path:line` references point into the repo at the commit named above.
- "FROZEN" marks an invariant that cannot be changed without a coordinated
  migration; the reason is always given.
- Version at time of writing: `package.json` `0.6.3`; tool versions
  D.O.G. `0.514`, O.T.T.E.R. `0.3.1`, R.A.B.B.I.T. `0.1.0`. The v1.0.0 in this
  document's header is the *handbook's* version and the release it gates, not
  the current app version — S17 cuts `package.json` to 1.0.0.

---

## 1. What WILSON is

WILSON is a multi-tenant creative-production platform that ships as **one
codebase on two hosts**: a Windows Electron desktop application and a web
build. It contains **three tools** and a set of shared surfaces around them:

| Tool | Name | What it does |
|---|---|---|
| **D.O.G.** | Deck Outline Generator | Turns source documents into structured, layout-tagged slide outlines plus a machine-readable geometry spec. |
| **O.T.T.E.R.** | (learning platform) | Generates, studies, quizzes and fact-checks software/skills courses, with a company-standard tier and a pull-request-style change-request loop. |
| **R.A.B.B.I.T.** | Resource Allocation, Budgeting & Breakdown Intake Tool | Ingests creative source documents and produces a production breakdown — phases, assets, tasks, budgets, timelines, files. |

Around them sit a Home launcher, a personal Dashboard (cross-project tasks +
private notes + profile), a Projects page, a Rate Card, a Team Members roster,
a company **Admin Terminal**, Settings, Help, a pet/agent companion, and — on a
separate surface entirely — a **platform operator console**.

**The tenancy model.** A *workspace* is a company. Every user belongs to one or
more workspaces through a `workspace_members` row that carries their
per-workspace username and app role. Every domain row carries a
`workspace_id`, and **Postgres Row-Level Security is the security boundary** —
not the client, not the Edge Functions. See §4.4.

**The four tiers of authority**, lowest to highest:

1. `user` — ordinary member.
2. `manager` — tool-wide manager tier; bypasses project-level gating, reads
   rate cards, views (but cannot decide) O.T.T.E.R. change requests.
3. `admin` — company admin; Admin Terminal, roster, grants, company-standard
   courses, project delete/restore.
4. **platform operator** — Petal Studios itself. Cross-tenant. Lives on a
   separate web surface (`/wilsonadmin`), can create and destroy companies, and
   **cannot be granted from any user interface anywhere** (§5.3).

A fifth, orthogonal role family exists *inside* R.A.B.B.I.T. at the project
level (`manager` / `reviewer` / `member`) — see §13.3.

---

## 2. The map in one page

**Systems WILSON depends on.**

| System | Role | Section |
|---|---|---|
| Electron + local Express server | Desktop host; local file/data plane | §3.1 |
| Vercel | Web host for `/wilson` and `/wilsonadmin` | §3.2 |
| Supabase (×3 environments) | Auth, Postgres+RLS, Realtime, Edge Functions, Storage, cron | §4 |
| Anthropic | All AI generation, reached **only** through the `ai-proxy` Edge Function | §6 |
| GitHub Actions | CI (pgTAP, smoke, unit, e2e) + nightly backups | §7 |
| Backblaze B2 | Nightly `pg_dump` archives + auto-update installer feed | §8 |
| Resend | Invite / recovery / email-change mail | §9 |
| Sentry | Error reporting, renderer + Electron main, per environment | §10 |
| electron-updater | NSIS auto-update over the B2 feed | §11 |
| Google Drive | Read-only company storage provider (v0.1) | §12.1 |

**The one-sentence trust model.** *Clients are untrusted; the database is the
boundary; Edge Functions exist only for the operations RLS cannot express
(minting users, holding secrets, crossing tenants) and every one of them
re-checks a live database row rather than trusting a token claim.*

---

## 3. The two hosts

WILSON is one React 19 + Vite + Tailwind 4 codebase built three ways: for
Electron, for the web app, and for the operator console (§5.1).

### 3.1 The Electron desktop app

**A desktop project's deleted files (MO1).** A delete moves the row into `bundle.trashedFiles` and the body into
`.trash` beside the project's files, for 30 days; a restore asks the disk where the body is, and the expired go when
the project opens in R.A.B.B.I.T. or Moth's trash opens (`fileTrash.cjs`). A move between projects holds a durable journal in
`<rabbit-data>/moves/` until both bundles are written and read back, and recovers at start-up (`fileMoves.cjs`).

**Main process** — `electron/main.cjs` (~2500 lines), plus `preload.cjs`,
`env.cjs`, `sentry.cjs`, `updater.cjs`.

Boot order (`main.cjs:16-20`, `2473-2490`):

1. `loadEnv(app, REPO_ROOT)` — reads `.env.development` from the repo root in
   development, or `{userData}/env.json` when packaged, and only sets keys not
   already present in `process.env` (`env.cjs:34-64`).
2. `initMainSentry()` — after `loadEnv`, so the DSN exists (`main.cjs:20`).
3. `app.whenReady()` → `cleanupLegacySupabaseConfig()` →
   `cleanupLegacyAuthFile()` → `createWindow()` → `initUpdater()`.
4. `createWindow()` starts the local Express server **first**, then creates the
   `BrowserWindow` and points it at that server (`main.cjs:2094-2121`).

**Window security posture** (`main.cjs:2103-2118`): `nodeIntegration: false`,
`contextIsolation: true`, a preload bridge, `frame: false` (custom title bar in
`src/components/TitleBar.jsx`, Electron-only), `autoHideMenuBar: true`.
`sandbox` is not explicitly set and inherits Electron 33's default.
Ctrl+R/F5 are intercepted and re-mapped to "reset zoom" rather than reloading
(`main.cjs:2124-2131`); `http(s)` links open in the OS browser via
`shell.openExternal`. **The window loads WILSON's page and nothing else**
(D2, 2026-10-29; `electron/windowGuard.cjs`, `docs/design/RECONNECT_DESIGN.md`
§13): every navigation, and every redirect of its top frame, outside this
launch's origin is refused (an http(s) one goes to the OS browser instead,
and a `mailto:` one to the mail app: the pet's and O.T.T.E.R.'s answers
render their links as plain anchors);
`window.open` opens only the print window (`about:blank`) and the page's
own `blob:` addresses (receipts, invoices), sends http(s) to the OS browser
and refuses everything else (`file:`, `data:`, `javascript:`, any other
scheme); each window the page opens gets the same rules and opens none of
its own; `navigateOnDragDrop: false` is stated; refusals are logged by
scheme only. Before D2 this line said in-window navigation was denied; it
was not (measured on `4728a92d`: a page that sent itself to another site
landed there, handed the preload's bridges). In the page, a file drag that
nothing handled is cancelled on the window (`src/lib/dropGuard.js`, after
Bins' own listeners), so a file dropped outside a drop zone does nothing. A
cloud file's download, which used to send the window to its signed address,
starts in the app (`startSignedDownload` → `wilson:download-url` →
`webContents.downloadURL`, this launch's page only, http(s) only; the web
keeps its plain link).
**Every channel the preload bridges answers WILSON's page only** (D3,
2026-10-29; `electron/ipcGate.cjs`, `docs/design/RECONNECT_DESIGN.md` §14),
the second lock behind the window's: the 50 channels (51 until F12 removed
`zoom-get`, which nothing called, 2026-11-18) are registered through
one gate (`ipcMain` in `main.cjs` is the gate; the updater is handed it),
which asks D1's rule first — the main window's own `webContents`, its top
frame, this launch's origin — and answers any other sender `null` at once,
its handler never run, logging the channel and the asking page's scheme
once (`none` at every launch, for the window's first, empty document);
the one thing the preload hands over itself, where a dropped file lives
(`rabbit.getPathForFile`), it hands only to a page the main process
answered as WILSON's (build review round 1).
Measured on `bb14b169`: a page that held the preload without being WILSON's
(the main window showing another page, another window or a frame given the
preload) was handed the local server's key, the session and every channel;
on the build, nothing. With a Sentry DSN, Sentry's own listeners and preload
are outside it (OUTSTANDING D3-01).
Window close is intercepted and handed to the renderer as a `close-requested`
event unless `_forceClose` is set (`main.cjs:2142-2146`) — the updater sets that
flag before `quitAndInstall()`.

**Single instance (B3, 2026-09-07).** `app.requestSingleInstanceLock()` is the
first thing a launch decides. (Until F12, 2026-11-18, a Squirrel guard sat
above it. It went with Electron Forge: it acted only on a `--squirrel-*`
argument, and the installer that ships is electron-builder's NSIS, which
starts the app with `--updated` at most.) A second launch quits, and the running app's
`second-instance` handler restores, shows and focuses the existing window; the
flag is checked again at `whenReady` because `app.quit()` only STARTS the
shutdown. Before this, two copies ran against the same `userData` directory,
each with its own Express port, writing the same `otter-data/` and
`rabbit-data/` JSON with last-writer-wins and no lock. MEASURED: no URL scheme
is registered anywhere (`setAsDefaultProtocolClient` appears in no file, and
neither packager declares one), so there is no deep link to forward yet; the
handler is where one lands.

#### The local Express server

Created inside `startLocalServer(distPath)` (`main.cjs:140-2086`).

| Property | Value | Where |
|---|---|---|
| Bind | `listen(0, '127.0.0.1')` — **loopback only**, never reachable off-host | `main.cjs:2079` |
| Port | OS-assigned ephemeral; read back and used as the window's own origin, so no port-discovery IPC exists | `main.cjs:2079-2082, 2121` |
| CORS | Narrowed (B3) to the renderer's own origin, `credentials: true`; a missing `Origin` is allowed because a same-origin `fetch`, a plain `<img>` and a `<video crossOrigin>` all send none | `electron/localToken.cjs` `localCorsOptions` |
| Body limit | `express.json({ limit: '50mb' })`; no multipart parser. A file upload does not ride it: it streams to `PUT …/files-stream` (§12.1; F12 removed the base64-in-JSON POST, 2026-11-18). The project row still does, with the base64 deck attachments older projects carry | `main.cjs:144` |
| Static | `express.static(dist)` + an Express-5 catch-all `GET /{*splat}` → `index.html` | `main.cjs:2074-2077` |
| Authentication | **A per-launch token on every `/api` route** (B3): 32 random bytes, header `x-wilson-local-token` OR an httpOnly cookie, constant-time compare, bare 401. Static shell deliberately unguarded | `electron/localToken.cjs`, `src/lib/localServerFetch.js` |

**Route families** — 89 literal route registrations; a generic sub-entity
factory (18 entity names × 3 verbs) and a 4-entity thumbnail loop expand that to
roughly 144 endpoints at runtime.

| Family | Representative routes | Consumer |
|---|---|---|
| Pet | `GET/POST /api/pet` only (**Phase 3, 2026-08-12: `POST /api/pet/reset` and `POST /api/pet/new-egg` REMOVED — both verified callerless. `reset` never had one; `new-egg` answered an ACCOUNT-scoped question from the per-device `pet.json`, which was half of Audrey's "Create Egg does nothing" bug. Eligibility now lives in `src/lib/petLifecycle.js`**) | Pet companion (§13.5) |
| O.T.T.E.R. content | `GET/POST /api/software`, `…/:slug/subjects` (**incl. `PUT …/subjects/:sub`, S30**), `…/hotkeys`, `…/functions`, `…/nodes`, `…/progress`, `…/references`, `…/corrections`, `GET /api/export-all` | O.T.T.E.R. local mode |
| O.T.T.E.R. quiz history | `GET/POST /api/otter/quiz-history` (**S30 — not per course, and the one `/api/otter/` route that is NOT cloud-only**) | O.T.T.E.R., both backends |
| O.T.T.E.R. settings | `GET/POST /api/otter-settings`, `GET/POST /api/agent-skills` | Settings, agent |
| Shared utilities | `POST /api/fetch-url`, `POST /api/fetch-raw`, `POST /api/extract-pdf` (since F13 mounted from `electron/pdfText.cjs`: a PDF's words page by page, a blank line between, no marker line; 422 in plain words for a file that is not a PDF or is locked with a password; `pdf-parse` loads on the first call and needs its native canvas binary; the desktop alone asks this route: in the browser, since F14, the two PDF callers read in the page through `src/lib/pdfTextBrowser.js`, which answers the same words, §3's web table) | O.T.T.E.R. references; RABBIT rate-card import; RABBIT intake |
| R.A.B.B.I.T. projects | `GET/POST /api/rabbit/projects`, `GET/PATCH/DELETE /api/rabbit/projects/:id` | RABBIT local mode |
| R.A.B.B.I.T. sub-entities | factory-generated POST/PATCH/DELETE for phases, tasks, dependencies, task-links, asset-versions, comments, ingestion-runs, team-assignments, budget-versions, expenses, budget-lines, budget-actuals, scenes, shots, levels, experiences, milestones, project-team | RABBIT |
| Files | `POST /api/rabbit/projects/:p/files`, `…/files/:id/download`, PATCH/DELETE, `…/files/:id/events`, `…/file-events`, `…/files/relink-scan`, `…/files/relink-apply` | RABBIT attachments + relink |
| Managed files | `GET/POST /api/rabbit/projects/:p/managed-files`, PATCH/DELETE (`?hard=true`), `…/:id/thumbnail`, `…/import-folder` | RABBIT production media |
| Thumbnails | `…/assets/:id/thumbnail`, and the same for scenes/shots/levels/experiences (since F9 mounted from `electron/posters.cjs` with the managed-file poster GET and POST) | RABBIT galleries |
| Workspace-scoped stores | `…/workspaces/:id/rate-cards`, `…/team-members`, `…/task-templates` (+ entry/dept-default routes) | Rate Card, Team, Templates |

**The project file, kept in memory, written whole (F3, 2026-10-31;
OUTSTANDING REV-06, REV-07).** Each R.A.B.B.I.T. project on this server is
one JSON bundle (`rabbit-data/projects/<id>/project.json`). `readRabbitBundle`
keeps its text in memory (`electron/jsonFile.cjs`, `createKeptFiles`), keyed by
the file's path and valid while a stat of it gives the same volume, file id,
size and modification time — main is the only writer (the single-instance
lock), and a hand edit, a copy over the file or a restore changes one of them.
A read that finds it kept costs that stat and a parse: no disk read, no
reconcile; every caller still gets its own object, as a disk read gave (callers
mutate what they read). The reconcile runs once per disk load, in full; its
bundle-only half (`reconcileRabbitBundle`: the old-bundle migrations, the shot
lists, task items, table views, the slug, the folder rows) also runs on every
write, so a kept bundle is always the one a read of its file would give; the
half that asks the disk (`ensureProjectFolders`, the Legal settle) runs per
load, the demo rebase on every read, and the project PATCH makes the five
sub-folders itself. The kept texts are bounded (64 MiB in all, counted two
bytes a character; a bundle over about 8 MB on disk is never kept, and is
read from disk as before). **Every JSON file
`main.cjs` and `localDemoRoot.cjs` write** goes through one writer
(`writeJsonAtomic`): the text whole to `<file>.tmp`, renamed over the file,
both steps retried while Windows holds a file (a read's write-back, a mirror
and an audit append try once); a crash of WILSON leaves the previous file,
never a torn one that reads back as nothing (which dropped the project from
the list). `readJSON` keeps its shape. The six `<Slug>_DATABASES`
mirrors are written only when their text changes or a file is gone from the
folder (an edit to a task's notes writes project.json and tasks.json; one to
its name, status or dates timeline.json too; the first edit after a launch
all six). O.T.T.E.R.'s
`GET …/:slug/subjects` reads only; the writes (POST, PUT, DELETE, `/renumber`)
keep the curriculum order it used to rewrite on every list. Measured on the
fixtures' project (a development build): a task PATCH 22 → 17 disk calls and
379 KB → 0 read; a cached thumbnail 18 → 12 calls, 5.0 → 3.7 ms; the project
list 14 → 8; a six-subject list 19 → 10, nothing written. The 50 MB body
limit stays (older projects carry base64 deck attachments).

> **There is no `/api/auth/*` family, and that is deliberate.** Session 15
> deleted `/api/auth/session`, `/api/auth/verify` and `/api/auth/change`
> together with their hardcoded constants and the orphaned
> `src/components/PasswordScreen.jsx`. A tombstone comment records this at
> `main.cjs:612-637`. Deleting them *together* was load-bearing: removing only
> the routes would have left the screen's `fetch` 404-ing and falling through
> to a hardcoded string comparison — a fail-**open** gate, strictly worse than
> the dead code. A boot-time `cleanupLegacyAuthFile()` (`main.cjs:2176-2181`,
> called at `:2475`) unlinks `{userData}/otter-data/wilson-auth.json`, because
> deleting code does not delete data.

**The local server's security model (rewritten by B3, 2026-09-07).** The Express
server now requires a **per-launch token on every `/api` route** — Audrey's
decision 21. `electron/localToken.cjs` is the whole of it: 32 random bytes
minted in `startLocalServer`, one middleware mounted ahead of every route and
**before `express.json`** (so an unauthenticated caller cannot make main buffer
50 MB before being refused), accepting the header **or** the cookie, comparing
in constant time, refusing with a bare 401 and no body.

Two ways in, because two kinds of caller exist. The **header**
(`x-wilson-local-token`) is attached by `src/lib/localServerFetch.js` from the
token `preload.cjs` hands the renderer — and **only** to a same-origin URL,
because `otterFetch` falls through to raw `fetch` for anything it does not
recognise and `fetchImpl` is injected from outside in two more places, so an
unconditional helper would post the launch secret to whatever host a widened
call site named. The **cookie** is httpOnly, set on the loopback origin from
main and awaited *before* `loadURL`; it is what carries `FileThumbnail`'s
`<img src>`, `VideoPreview`'s `<video src>` and the hidden `<video>`
`videoThumbnails.js` decodes frames from — element loads that cannot set a
header.

🚨 **The static shell and the SPA fallback are deliberately NOT guarded.** They
serve `dist/` — the app's own built code, byte-identical on every machine and
already in the installer on disk. The content TPN-NET is about is all under
`/api`. Guarding them would turn a failed `cookies.set()` into a white window
instead of a degraded feature. A local process that loads the shell gets a UI
whose every call answers 401.

🚨 **CORS is not the gate.** A non-browser caller ignores every CORS header;
the narrowed allowlist only stops a page in the user's ordinary browser from
*reading* a response it provoked. The token is the gate.

Residual, recorded rather than mitigated: cookies are scoped by host and not by
port, so the loopback cookie is offered to anything else listening on
127.0.0.1 that this renderer contacts — it contacts nothing else, and the token
is useless without the port. `/api/fetch-url` and `/api/fetch-raw` still accept
arbitrary URLs with no allow-list (TPN-NET-002), but they are now behind the
token. Two route families defend themselves in depth, and the pattern is worth
copying:

- `resolveContainedFilePath(baseDir, relPath)` (`electron/pathContainment.cjs`
  since S33, required by `main.cjs`; unit-tested in
  `src/tools/rabbit_v0.1.0/pathContainment.test.js`) resolves and
  case-folds, then refuses anything that is not `baseDir` itself or beneath it.
  Every `files`-family disk path goes through it. S33 also fixed the root-base
  refusal: a drive root or two-component UNC share as the base used to refuse
  everything (doubled separator), which is why a share-shaped storage root
  broke every file operation.
- `isUserAuthorizedRelinkDir(...)` (`main.cjs`, comparison via
  `isPathInside` from the same module) accepts a folder only if
  the user picked it through the OS dialog (`rabbit:pick-directory` records
  every pick into a `userAuthorizedDirs` set, `main.cjs:61, 2262-2273`) or it
  lies inside the project's own roots. A dialog pick *is* the authorization.
  Relink scan and apply both 403 otherwise (`main.cjs:1444-1446, 1507-1509`).
- The `files` PATCH route strips `storage_path`, `storage_provider` and `id`
  from the request body before merging (`main.cjs:1359-1363`) — a
  client-supplied `storage_path` would otherwise turn download/delete into
  arbitrary-path filesystem calls.

The parallel **managed-files** routes did *not* have these guards until
Session 17, which is now the clearest worked example of why they matter.
Four filesystem sinks were reachable through client-writable path fields:
the hard-delete `unlinkSync`, the thumbnail *cache* path (`mf.id` is chosen
by the client at create time, `req.body.id || uuidv4()`), and the thumbnail
*source*, whose asset-folder segment comes from `asset.folder_slug` — which
the asset POST/PATCH write straight from the request body. All four now
resolve through `resolveContainedFilePath`, and the PATCH strips
`folder_path` / `stored_name` / `storage_provider` / `id` the way the `files`
PATCH already did.

Two neighbours of the same shape were fixed with them: the asset rename and
delete routes joined a client-writable `folder_slug` into `renameSync`, which
made them an arbitrary-**directory-move** rather than a single-file unlink;
and `POST …/managed-files/import-folder` read a body-supplied `folderPath`
with only an existence check, where the sibling relink routes require the
folder to have come from an OS dialog pick.

#### On-disk data layout

All under Electron's default `userData` directory (no `app.setPath` override
exists anywhere); product name `WILSON`.

| Path | Contents |
|---|---|
| `{userData}/otter-data/` | O.T.T.E.R. root (`getDataDir()`, `main.cjs:36-40`) |
| `{userData}/otter-data/software/{slug}/` | `_meta.json`, `subjects/{slug}.json`, `_hotkeys.json`, `_functions.json`, `_nodes.json`, `_progress.json`, `_references.json`, `_corrections.json`. **Legacy per-course `_quiz-history.json` files remain on existing installs and are no longer read or created (S30) — all six were empty, because nothing ever wrote one.** |
| `{userData}/otter-data/pet.json`, `otter-settings.json`, `agent-skills.json`, **`_quiz-history.json`** | Single-object stores. Quiz history lives at the ROOT, beside `software/`, because a quiz spans courses and deleting a course must not take somebody's marks with it. |
| `{userData}/rabbit-data/` | R.A.B.B.I.T. root (`getRabbitDataDir()`, `main.cjs:51-55`) |
| `{userData}/rabbit-data/projects/{id}/project.json` | **One denormalised JSON bundle per project.** Born with (`emptyBundle`, `electron/main.cjs`): `project, phases, assets, tasks, dependencies, taskLinks, taskItems, tableViews, itemGroupings, files, assetVersions, comments, ingestionRuns, teamAssignments, projectTeam, managedFiles, budgetVersions, expenses, budgetLines, budgetActuals, projectRateOverrides, scenes, shots, levels, experiences, folders, fileEvents, shotLists, shotListItems, edits`. Made on first write: `milestones`, `bins`, `binFiles`, `binRoots`, `shotTakes` (`electron/rabbitBins.cjs`), `ingestionChunks`, `tableViewRevision`, and the S4b Legal clean-up's `legalLabelsStripped` / `legalLabelsSettled`. What the desktop → cloud migration carries of each: the table below (M1, 2026-10-27). |
| `{userData}/rabbit-data/projects/{id}/files/` | Fallback blob storage when no user-visible project folder is configured |
| `{userData}/rabbit-data/{rate-cards,team-members,task-templates}/{id}.json` | Workspace-scoped flat stores |
| `{userData}/rabbit-data/thumbnails/` | Thumbnail cache |
| `{userData}/rabbit-data/{gdrive-config,gdrive-tokens}.json` | Google Drive OAuth material |
| `{userData}/rabbit-data/archives/` | Snapshot written before "archive + clear local" after a cloud migration |
| `{userData}/session.enc` | safeStorage-encrypted Supabase session |
| `{userData}/renderer-storage.json` (`renderer-storage.dev.json` unpackaged) | The renderer's `localStorage` keys, kept across a relaunch because every launch is a new origin (D1, `electron/rendererStorage.cjs`); never a session key, an idle clock or a tus fingerprint |
| `{userData}/env.json` | Packaged-build environment overrides |

A project may additionally have a **user-visible folder** on disk, created and
maintained by `ensureProjectFolders` / `mirrorProjectDatabases`
(`main.cjs:819-891`): `ASSETS/`, `{slug}_DATABASES/` (mirrors of project /
team / tasks / timeline / budget JSON, and since S3a `scenes.json` — shot
lists, their items, scenes, shots and edits; Audrey D21), `{slug}_FILES/`,
`{slug}_RECEIPTS&INVOICES/`, `{slug}_CREWINVOICES/`, `{slug}_TALENTINVOICES/`,
and `.trash/`.

#### What the desktop → cloud migration carries (M1's inventory, 2026-10-27; M2's, 2026-10-28)

Measured from the code (`src/cloud/migrate/runMigration.js`, its pure halves
`binsMigration.js` and `migrationRows.js`, and the desktop's writers in
`electron/` and the renderer), not from a plan. "The runner" is Settings →
R.A.B.B.I.T. → Migrate to cloud. Part 2 was M2, night 4 of
`docs/sessions/PLAN_TO_1_0.md`; "a later run" is M3, night 5 (Audrey's
ruling of 2026-10-28, "A night after part 2"). The report names, before
Archive and clear local is offered, everything a bundle holds that stays
(`NOT_CARRIED`, a later run's apart from what no migration carries). Every
part-2 row shape was measured on wilson-dev first, rolled back (the M2
hand-off quotes each response).

**The second run's record (M2).** Every row a run carries joins a record
kept in the project's own bundle (`cloudMigration`, per workspace: the ids by
cloud table), written through the desktop's route `POST
/api/rabbit/projects/:id/cloud-migration-record` (`mergeCloudMigrationRecord`
in `electron/main.cjs`: append-only, `touch:false`, so the project's
`updated_at` and its `_DATABASES` mirrors stay as they were) every 25 rows
that landed and at the project's end — never before a row lands, so a run
that stops part way leaves it true. A later run, and the dry run, read it
with the bundle: an id it holds is never inserted again — still in the cloud,
skipped with nothing written; gone (a teammate removed it, for good or into
the trash), counted, named, and said ("Removed in the cloud since an earlier
run, so not carried again"); a project gone takes all of it. Why the bundle
and not a file of the local server: the record is about this project's rows,
so it travels with them — Archive and clear local keeps it in the archive
file, and a project folder copied to another computer takes it along — and
the runner already reads the bundle, so the dry run sees exactly the record
the real run does. Not covered: rows an earlier build carried (it kept no
record) and the last rows of a run that stopped part way (the next run finds
them there and records them). A desktop that cannot keep it is said once
(`RECORD_NOT_KEPT`), never an error, and the panel offers no archive until a
run keeps it. Review round 1: the record names a row only once it is known to
be this project's — inserted, or met by its id where the runner read the
project's rows first (one met while that read failed is not recorded, and
what hangs on it waits for a run that can tell: an asset on such a level, a
bid version on such a shot list, an actual on such a line); a skip on a pair
key (a dependency's two rows, an item's task and row, a take's shot and clip)
is never recorded, the id not being in the cloud; the project row only in this
workspace (`PROJECT_NOT_OURS`: another company's id, or one out of the
person's sight, is none of this run's). Beside the rows it keeps `pointers`
(`locked:<id>`, `open:<id>`: each bid version pointer this computer set, or
found already at its value — review round 2) and `set_aside` (each row it
set aside again): each done once, so one that did not take is tried by the
next run and one a teammate undid stays undone; and `receipts_open` (each
receipt an earlier build left open in the cloud: said on every run while it
stays open, and, once removed there, never brought back — review round 2). A
Legal file is never asked about (0092's gate is not asked per project; to a
person it shuts out, an earlier run's would read as removed). M3 (night 5,
2026-10-28): the roster's seats join the record by user id under
`project_members` (the table has no id; compared against the project's
seats); the people set on rows an earlier run carried without them under
`people_set` (`<kind>:<row>:<column>`, each once, so a teammate who clears
one is not overruled — and a row that arrives with its person is recorded
there at the insert, review round 1, so the rule holds from the first run;
a column that arrived empty is not, and is set once its person joins); the
files the desktop keeps with its rows under
`files`; and the workspace kinds — the rate cards, their entries (inserted
only) and the templates — in a **workspace-level record** the desktop keeps
beside their stores (`rabbit-data/cloud-migration/<workspace id>.json`,
`GET`/`POST /api/rabbit/workspaces/:workspaceId/cloud-migration-record`, the
same append-only merge; a body naming another workspace is refused): a
workspace kind is nobody's project, and Archive and clear local takes the
stores and their record together.

| Kept on the desktop | Carried by | Where in the cloud, and what stays |
|---|---|---|
| `project` | the runner; M1 through the cloud's columns | `projects`, each value as its column takes it (review round 1, read on wilson-dev). Its status as it is: since 0103 (M2, Audrey's ruling of 2026-10-28) the type has the desktop's eight — `draft`, `active`, `on_hold`, `inactive`, `wrapped`, `completed`, `archived`, `cancelled`; a cloud without 0103 refuses Draft, Wrapped and Inactive (22P02, measured), and the runner sends the row again without its status, so it arrives as active, named; a word no build offers is left out the same way. The dates are the column's own (R.A.B.B.I.T.'s settings write `start_date` alone, later), else D.O.G.'s `startDate` / `endDate` (its new-project window writes those alone), each as the day a DATE column stores: the literal day of a string that starts with one (review round 2, measured: `'2026-12-01T00:00:00.000Z'::date` is 2026-12-01; the settings store a picked day as its midnight in UTC, which a local reading moved back a day west of Greenwich); a cleared date (`''`, which a DATE refuses) goes up empty; a null where the column is NOT NULL with a default (a cleared frame rate) is left out, so the default applies; a number past its column's room (NUMERIC(12,2), (7,3), (6,2), INTEGER), a fraction in a whole-number column, an unreadable date are left out and named in the settings' words (`VALUES_NOT_IN_CLOUD`); no title, "Untitled Project". `producer_id` and `director_id` go through the people map since M3 (night 5): the account the desktop team member's email matches, or empty and counted (`projectPeople`) until they join, when the next run sets it once (`people_set`) — never a raw desktop id (UUID, no foreign key: it would name no one; `fn_projects_auto_staff` staffs only a workspace member, so a matched producer is seated as the project's manager, named); a cleared picker's `''` (22P02, measured) goes up empty, and any other non-id empty and named. Stays: `documents` and `visualAssets` (no columns: Settings' "Move deck attachments into project files" moves them; the report counts any left), `files_dir` and `folder_root` (this computer's folders; the cloud takes a project folder only from an admin or a manager inside the company's drive), who the file says made it (the cloud stamps the person; `fn_projects_auto_staff` makes them the project's manager — measured). `active_shot_list_id` is set by M1 through `set_active_shot_list()` once the lists are in; `budget_active_version_id` and `open_budget_version_id` by M2 after the versions (below). Before M1 every desktop project was refused whole (measured: 42703 on `documents`). |
| `phases`, `assets`, `tasks`, `dependencies` | the runner; M2 checks them | `phases` (parents first), `assets`, `tasks`, `task_dependencies` and `phase_dependencies`. M2 (OUTSTANDING M1-L5): this project's rows of the three are read before they go up, so an id another project holds is said (never read as already there) and what names it lets the link go; a phase link — a phase's parent, an asset's or a task's phase, plain keys that take any project's phase (measured) — is kept only to a phase of this project in the cloud: one that failed in this run keeps the row with it, one removed on this computer, in the cloud's trash or another project's is let go, counted (`ROW_LINKS_LET_GO`). An asset's levels and experiences (two arrays, no key) the same way, after them; its task template stays (the company's templates are a later run's; `assets_task_template_id_fkey` refused the whole asset — measured). |
| `milestones` | M1 | `milestones` (the Timeline's key dates), after the phases. One in this computer's Recently deleted is not carried; one in the cloud's trash keeps its id there and is skipped (read through `milestones_trash_index`). A phase link only to this project's phase: one whose phase did not land in this run fails with it (a second run brings both), as does one whose phase could not be checked (the read failed: said so); one to a phase removed on this computer (its delete leaves the link), in the cloud's trash, or not this project's, is let go, counted and named; a cleared picker's `''` is no phase. |
| `levels`, `experiences` | M2 | `levels`, `experiences` (0040), right after the key dates — before the assets, folders, files, a task's items and the groupings that name them. A status outside 0040's nine, or none (NOT NULL: 23502, measured), takes the default; the older add's `files` key (42703, measured) is not sent; a picture is a path on this computer's disk and stays, counted with the scenes' and shots'. |
| `taskLinks` | M2 | `task_links` (a task's URL links), after the tasks. The table has no `project_id` (42703 on the desktop's, measured), so this project's links in the cloud are read through its tasks; a link goes up only on a task the cloud shows as this project's — one on a task removed on this computer is not carried, counted, one whose task failed waits with it. (The report's dependency row was named `taskLinks` before; it is `taskDependencies` since M2.) |
| `comments` | M1 | `comments`, after the rows they hang on, through the cloud's columns (no `project_id`, which the desktop stamps; no `author_user_id`, a claim the file cannot prove). One on a row removed on this computer, or not this project's in the cloud, is not carried; one on a kind the cloud's comments cannot name stays, named. |
| `shotLists`, `shotListItems`, `edits` | M1 | `shot_lists`, `shot_list_items`, `edits`, after the scenes and shots. A list or edit arrives live (0084 refuses one inserted archived) and is archived after through `archive_shot_list()` / `archive_edit()`; edits each after the edit they continue. An edit whose place in the list's one chain (0084: one root per list, one child per edit) another edit holds — one made in the cloud since, or a second chain an older version kept on this computer — is not carried, with every edit continuing it, counted and named: an edit cannot be moved. Each edit holds its place as it lands, so the dry run says what the real run will do. |
| `folders` | M1 | `folders`, parents first, matched where the cloud holds the folder (by id, by its row, or at its path). Since M2 a level's and an experience's go up after their rows, kept only to this project's (`folders_level_id_fkey` takes any project's level — measured). |
| `files` | the runner; M1 files each one | `files` and its body in `rabbit-files`; since M1 each row filed in the folder the desktop shows it in (its entity's: the desktop writes `folder_id` only for an invoice or a receipt, its INVOICES folder, since M1-L7), a Legal file in none, and an invoice or a receipt the desktop shows at the top in INVOICES (Audrey's ruling of 2026-10-29: the project's own INVOICES folder, else the cloud's; one that did not land keeps the file waiting). A file's phase, asset, task, scene, shot and (M2) level and experience links are plain foreign keys, kept only to this project's rows: a file whose row did not land in this run, or could not be checked, fails with it before its body moves (a second run brings both); a link to a row removed on this computer, in the cloud's trash, or not this project's, is let go, counted and named (the dry run counts those the bundle shows); a cleared picker's `''` is no link. A file whose folder did not land in this run waits with it (review round 2: filed at the top meanwhile, it stayed there, a second run skipping it). A scene or shot skipped while the read of the cloud's rows failed is not known to be this project's, so no folder, file or shot links to it in that run: a shot on such a scene waits (0040's `ON DELETE CASCADE` would take it with another project's scene). M2: money — an invoice, or a receipt an expense or an actual names, whatever its own flag — goes under `INVOICES` with `is_financial` (§12.9, residual 3), or stays with the budget when the money gate is closed. Review round 1: a file whose id another project holds is said, never recorded; a receipt an earlier build carried as an ordinary file is said on every run while it stays open (`RECEIPTS_LEFT_OPEN`), kept apart in the record (`receipts_open`, review round 2: removed there, it is never brought back) — it stays open in the cloud until one is moved (OUTSTANDING M2-L4). |
| `budgetVersions`, `budgetLines`, `budgetActuals`, `expenses`, `projectRateOverrides` | M2 | The five 0037 tables, after the files, behind the money gate (`can_access_project_money`: a workspace admin or the project's manager; only a `true` counts — for a member with no seat it answers NULL, measured). The person who inserts a project is its manager (`fn_projects_auto_staff`, measured); for a project already there and not theirs, the budget, its receipts and its pointers stay on this computer, one sentence (`MONEY_GATE_LEFT`), never a failed project (each row would be refused, 42501 — measured); the panel then offers no archive, which would clear the only copy (review round 1). A question the cloud did not answer is an error, said as one. Versions after the shot lists (their key, 0084, holds a version to this project's list: one not landed is let go, one that failed keeps the version with it); a nameless one gets a name (NOT NULL, 23502), a kind outside bid, actual, final the default; not who locked it. Lines: a section header's null numbers take the defaults (23502, measured, in the fixtures; the desktop's add writes 0); a line's own percentage the column cannot hold — below zero, past NUMERIC(7,3)'s room, no number — goes up empty, so the project's applies, said (`LINE_PCTS_LEFT_OUT`; it refused the line and its actuals on every run, review round 1); a line priced for one of this computer's team members goes up without the person (0037: on the cloud a workspace member's user id), counted as a later run's. Actuals after their lines, each only on a line of this project in the cloud (the key is single-column: any project's line — measured), waiting where the line's owner could not be read; one whose line and period the cloud holds under another id, and a rate whose role it holds, are counted, never errors (`ACTUALS_TAKEN`, `RATES_TAKEN`); a source outside manual, timecard, expense the default (the desktop writes manual); an invoice attached by a path on this computer left out with its name, counted. Expenses: the add's `''` day goes up as none (22007, measured), each list an array of ids. Rates: a role's goes up; a team member's stays for a later run. Then `budget_active_version_id` and `open_budget_version_id` by UPDATE, each only to a version the cloud holds as this project's — carried now or by an earlier run (the lock's key is single-column and takes any project's version — measured) — only where the cloud's is empty, and once (the record's `pointers`); an open version's set-aside rows, carried live, are set aside again through 0090's `set_aside_schedule_rows()`, each of this project's rows live in the cloud (one an earlier build carried among them), once (`set_aside`). |
| `scenes`, `shots`, `bins`, `binFiles`, `binRoots`, `shotTakes` | the runner (BC3) | `scenes`, `shots`, `bins`, `bin_files` under the footage location each root was named as (the roots are the question), `shot_takes`. A scene's or shot's picture stays (a file on this computer). |
| `taskItems` | the runner (FX2) | `task_items`; since M2 a task's levels and experiences too (task_items' keys hold each to this project's row, 23503 — measured). |
| `tableViews`, `itemGroupings` | the runner (VW1c) | `table_views`, `item_groupings`; since M2 a grouping of levels or experiences too. |
| `teamAssignments` | M3 | `project_members`, right after the project row. Each assignment whose person the **people map** names — desktop team-member id → cloud user id by email through `workspace_directory()`, for a caller whose live role is admin or manager (a plain member sees only their own email — measured — and matches nobody: one sentence, nothing fails), active accounts only, two desktop entries with one email both naming the one account (her ruling of 2026-10-28: the others stay here, named by desktop name, their rows arriving without the person until they join; no email is sent) — is INSERTED, never upserted: the table has no `id`, `workspace_id` is overwritten from the project (measured), a 23505 on the pair is a seat that is there (the mover's own, which the project's insert made — measured; or one already given), skipped and recorded under the person's id. The role as the desktop says (outside the three, `member`, counted), the member's job title as `project_title`, the dates left (no columns, counted). A desktop "manager" is a project manager in the cloud (its budget, its roster), and so is a producer the map names (`fn_projects_auto_staff` — measured): both named in the report. A seat the cloud refuses (42501: not an admin or manager, nor the project's manager) is counted and the run is not done. Every other person column goes through the same map: a line's `team_member_id`, a rate's `member_id` (a team member's rate is carried when its person has an account), an entry's, a task's assignee and reviewer, the project's producer and director — unmatched → empty, counted, never a raw desktop id. Rows an earlier run carried without their person are set once where the cloud still holds nothing or the raw id (`people_set`). |
| `projectTeam` | no run | A derived copy (`BudgetView.jsx`'s effect mirrors team members ∩ assignments to `team.json`): the cloud derives it from the roster (`loadProject` maps `project_members` to `teamAssignments`). Named as that. |
| `managedFiles` | M3 | `files`, after the ordinary files, each live row through the files columns (`managedFileRowForCloud`): its id, its own name with its extension, mime type and size, its six links checked as a file's are (a row that failed holds the file, one removed here is let go), its folder by `folder_path` through M1's folders (else its entity's), its notes as the description — behind the version label when past the first version, so two copies of one name are told apart — its tags (never Legal: a managed file is neither money nor Legal), the day it was added. Left and counted: `version`, `version_label`, `stored_name` (no columns — 42703, measured), the desktop's cache path and uploader, `storage_provider: 'local_managed'` (no such value — 22P02, measured). The body where the company keeps its media (`getWorkspaceStorageCached` → `activeWorkspaceProvider`, failing closed): **petal** → the Supabase provider — under `RESUMABLE_THRESHOLD_BYTES` one Blob and the standard put (a thumbnail as uploadFile makes one, for an image), above it the provider's resumable path **fed by Range requests** six MiB at a time (`rangeSource`: tus reads the source it is handed through its `fileReader` option, `resumableUpload.js`), reserved first by the provider (0073), the key never reused (the file's directory is listed and an object of the body's size taken as the body; else a new key with the moment in it); **s3** → one PUT up to 5 GiB (no multipart; a larger body left, counted); **network** → nothing uploaded, no row, one sentence (her ruling of 2026-10-28: the browser says where the files are); a **private** project → nothing (its media lives on the computer that added it; uploadFile's rule, without the `local_server` row the browser upload would write — a stated 1.0 difference). Before a byte moves the row is asked for, the links and the folder checked, and the body's true size taken by one Range request to `…/managed-files/:id/stream?probe=1` (no `downloaded` event per file: the cloud's `uploaded` event and the record are the record of the move); **410** (a body not on the disk: a drive unmounted, a folder moved) is counted, said, and the run is not done — Archive would clear the only metadata of intact files. |
| `assetVersions` | no run | No desktop writes one: the route and the bundle key exist, `upsertAssetVersion` is defined by four adapters and called by nothing (0 rows on wilson-dev, 2026-10-28). Counted only when a bundle holds any, which the dry run measures. |
| `fileEvents`, `ingestionRuns`, `ingestionChunks`, `tableViewRevision`, `legalLabelsStripped`, `legalLabelsSettled`, `cloudMigration` | not a migration's | This computer's own records: what happened to its files (the cloud's `file_events` is written by the database from the move on), past intake runs, its view-revision counter (the cloud numbers its own), the S4b label clean-up, and (M2) the record of what each run carried (M3: the workspace kinds' record under `rabbit-data/cloud-migration/`). Kept in the archive file. |
| `{userData}/rabbit-data/{rate-cards,team-members,task-templates}/` | M3 | Read once per run under the seed workspace id (written signed out) and this workspace's. **Team members**: no rows of their own in the cloud — the people map (above). **Rate cards**: `rate_cards` and `rate_card_entries`, before the projects, only for a workspace admin or someone with the rate card edit grant (entries are refused to anyone else: 42501 — measured; a card without its entries is noise, so the step waits and says so, and the run is not done); each card by its own id with the cloud's workspace (none, or the desktop's seed id, is refused before anything else — 42501, measured), `type` within the two (23514 otherwise), `is_default` only where the cloud has no default of that type (the cloud's own General and Internal pair is left alone), `source_file_id` left; the desktop's auto-made empty shells (no entries, no defaults) not carried, counted; a 23505 while the card is not among the readable ones is a trashed or another company's card (the same answer — measured): refused in words, never recorded. Entries by their own ids through the columns (the desktop's computed `total` dropped — 42703; a blank number none — 22P02; a type outside percent|fixed is percent — 23514; `wage ?? day_rate`), an internal entry's person by the map (one without an account left, counted), inserted ones recorded. **Department defaults**: no cloud home (no table, no adapter function; the desktop's card save already drops them) — counted, never carried. **Task templates**: `task_templates`, after the projects, with the cloud's workspace sent explicitly, `tasks` in the desktop's shape (`name`; an older row's `title` read as its name), a pinned one only after its project is in the cloud as this workspace's (the composite key refuses any other — 23503, measured; one whose project failed waits, one whose project is not on this computer is left, counted), written by an admin or manager (a pinned one by its project's manager; refused: counted, the run not done); then the assets' links restored by UPDATE only to templates this run carried or read under this workspace (the key takes another workspace's — measured — so the set is the guard) and only where empty. |
| O.T.T.E.R.'s courses (`otter-data/`) | its own migration | `runOtterMigration.js` (the O.T.T.E.R. panel beside this one). |
| The pet, O.T.T.E.R.'s settings, the agent's skills | adoption on sign-in | `src/lib/userState.js`, per person (0046), not the runner. |
| `session.enc`, `env.json`, the Drive files, the thumbnail cache, `archives/` | not a migration's | This computer's. Notes are cloud-only; D.O.G. has no local deck store. |

#### The IPC surface

`preload.cjs` exposes exactly two globals: `wilsonSession` and `electronAPI`.

| Bridge | Channels | Purpose |
|---|---|---|
| `wilsonSession.{save,load,clear}` | `wilson:session-{save,load,clear}` | safeStorage-encrypted Supabase session. Fails **closed** when the OS keychain is unavailable — `save` returns `{ok:false, reason:'no_keychain'}`, `load` returns `null`. None of the three ever falls back to plaintext (`main.cjs:2419-2451`). |
| Window | `window-{minimize,maximize,close,force-close}`, `close-requested` | Custom title bar |
| Zoom | `zoom-{in,out,reset}`, `zoom-reset-notify` | Zoom control (each of the three answers the new level; `zoom-get` had no caller and went with F12) |
| Updates | `wilson:update-{state,check,download,install}`, `wilson:update-status` | §11 |
| Drive | `rabbit:{read,write}-gdrive-{config,tokens}`, `rabbit:clear-gdrive` | Google Drive credentials |
| Files | `rabbit:pick-directory`, `rabbit:pick-files`, `rabbit:pick-image`, `rabbit:copy-file` (+ `rabbit:copy-progress`), `rabbit:get-file-stats`, `rabbit:open-in-explorer`, `rabbit:ensure-project-folder`, `rabbit:{read,write}-files-config` | RABBIT file plane |
| Thumbnails | `rabbit:{generate,clear}-{asset,entity}-thumbnail` | The poster cache: since F9 thin calls into `electron/posters.cjs` (names, arguments and answers unchanged; OUTSTANDING F9-04 weighs removing them) |
| Data | `rabbit:archive-local-data` | Post-migration archive + clear |
| Diagnostics | `wilson:sentry-test` | Manual main-process Sentry throw |

`rabbit:pick-directory` is security-relevant: it is the **only** way a folder
enters `userAuthorizedDirs`, which is what the relink routes check.
`rabbit:pick-files` is the same for `rabbit:copy-file`
(`electron/copyFileFence.cjs`): a copy reads only a file in
`userAuthorizedFiles` (memory only, this launch) or a project body in
WILSON's own data (the projects folder and the local media folder, not the
data folder as a whole, where the Drive tokens sit), and writes only inside
the folder of the project the page names, by name and by real path.
Since D3 every channel in this table answers only the main window's own top
frame at this launch's origin (`electron/ipcGate.cjs`; the posture line above).

### 3.2 The web build

The same React app, built with `--base=/wilson/` instead of Electron's `./`.

| Fact | Value |
|---|---|
| Beta host | `https://beta.petalstudios.co/wilson` |
| Vercel project | `petal-studios/wilson`, repo `pretty-aud/wilson`, Root Directory `WILSON` |
| Production branch | `feat/multi-user-v1` — auto-deploys on every push |
| Backing Supabase env | **staging** (`wilson-staging`) |
| DNS | `beta` CNAME → `cname.vercel-dns.com`, managed at Squarespace |
| Build command | `npm run build:vercel && npm run build:vercel:admin` — both surfaces, one deployment |
| Install command | `npm install --ignore-scripts` (see note) |
| GH Pages | `gh-pages` branch → `pretty-aud.github.io/wilson/` — a **dormant, manually-redeployed fallback**; Vercel is primary |

Reference: `docs/WEB_DEPLOY.md`, `vercel.json`.

`installCommand` is `npm install`, not `npm ci`, because Vercel's npm 11
rejects the npm-10 lockfile this repo must keep for CI (§7.3); and
`--ignore-scripts` because the web build needs no postinstall — Electron alone
would download ~100 MB.

`vercel.json` **redirects** `/` → `/wilson` (temporary, `permanent: false` — it
changes the URL bar). Separately it **rewrites** (invisibly)
`/wilson/:path*` → `/wilson/index.html`, and `/wilsonadmin` and
`/wilsonadmin/:path*` → `/wilsonadmin/admin.html`. Security headers (`X-Robots-Tag: noindex, nofollow`,
`Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff`) are scoped to `/wilsonadmin/:path*` only.

**What degrades on the web, and why.** There is no local Express server, so
anything that needs it is unavailable. The detection primitive is
`hasLocalServer()` — `!!window.electronAPI` (`src/lib/localData.js:28-30`).

| Capability | Web behaviour |
|---|---|
| R.A.B.B.I.T. storage mode | Boot **forces** `supabase`, overriding any carried-over saved preference (`RabbitProvider.jsx:303-311`) |
| O.T.T.E.R. content | Cloud adapter when signed in; a synthetic `401`/`501` with a stated reason when not — never a silent 404 (`otter_v0.3.1/adapters/index.js:99-117`) |
| Pet / O.T.T.E.R. settings / agent skills | `localStorage` keys `wilson.pet.<userId>`, `wilson.otter-settings`, `wilson.agent-skills` (`src/lib/localData.js`; on the desktop the pet is `otter-data/pet.<userId>.json`, reached through `GET/POST/DELETE /api/pet?user=<uuid>`) — but since **S31 (0046) these are a CACHE, not the authority**, for the pet and for the two things that follow the person (the seven edited prompts and the agent prompt overrides). `public.user_pets` / `public.user_settings` are keyed by user with no workspace, and `src/lib/userState.js` fills the cache from the account on sign-in. **A3 (2026-09-07): the pet's cache is keyed by ACCOUNT and deleted on sign-out**, because `resolveUserPet` reads it to decide adoption and an install-wide copy handed one person's pet to another underneath RLS; the old unattributed `wilson.pet` / `pet.json` is still read when nobody is signed in but is never adopted into an account again. **The pet is cloud-only** (Audrey's ruling 5): every save goes to `public.user_pets`, the local write is the cache mirror rather than a fallback, so with no connection a change is not stored anywhere — Settings' Companion section and the companion's failure banner both say so. **Migration 0068** refuses an UPDATE whose `last_updated_at` (the decay anchor, not the touch column) is older than the stored row's, raising SQLSTATE `WP001`; the client re-reads instead of retrying. Machine-specific keys in the same documents (`rabbit.adapterMode`, `rabbit.activeProjectId`, `storageLocation`) deliberately stay per-device — a saved disk path names a *different* folder on another computer |
| PDF text | Read in the page since F14 (2026-11-30). `src/lib/pdfTextBrowser.js` loads `pdf-parse`'s browser build on the first read (a chunk of its own, 521,094 bytes; nothing of it in the main chunk) with its worker a file of the site, on the site's own origin (`assets/pdf.worker-<hash>.mjs`, 2,076,112 bytes, emitted once by each build), and answers what the desktop's route answers: the pages' own words, a blank line between pages, no marker line, and the same two sentences for a file that is not a PDF and for a locked one. Its two callers are the rate card's PDF import and R.A.B.B.I.T.'s intake. Since 2026-12-01 every read has a worker of its own, made by the reader and ended by it whatever the read came to (pdf.js is handed its port and never reads on the page's own thread), and three limits, each said in words: a file over 100 MB is refused unread, the reader's own code is waited for no longer than 60 s (a worker that failed to start is not kept: the next read makes a new one; only the package's own chunk, once its fetch has failed, needs a reload), and a read is stopped 30 s after its worker showed life (OUTSTANDING F14-02, closed, and F14-21 to F14-31) |
| Google-Sheet import, URL scraping | Unavailable; each caller gates on `hasLocalServer()` independently |
| Storage providers | Only Supabase Storage works; the Settings card marks the others unavailable (`SettingsPage.jsx:578-581`) |
| D.O.G. | Runs off the open project's cloud context; attachments are refused at the adapter (§13.1) |
| Sessions | `localStorage`, re-saved on `TOKEN_REFRESHED` — a static host has no server to set an httpOnly cookie |

**URL ↔ page sync without a router.** The shell renders every page at once and
toggles CSS `display` (§13.4). On the web only, `navigateTo()` calls
`history.pushState` with `/wilson/<page>`, and a `popstate` listener maps the
path back to a page id — deep links, back and forward all work with no router
(`src/App.jsx:118-138, 899-991`). Electron always boots `home`; there is
nothing to deep-link to.

---

## 4. Supabase

### 4.1 The three environments

| Environment | Project ref | Used by |
|---|---|---|
| `wilson-dev` | `eqjzmnvkrakroyqxfsvw` | Local development, CI smoke + Playwright lanes; Supabase CLI is linked here |
| `wilson-staging` | `rzkirvkotslbovzbsdfh` | The Vercel beta web deployment |
| `wilson-prod` | `rqyriuyldhovirbuievt` | Production |

Migrations `0000`–`0033` and every Edge Function are deployed to **all three**.
(Was written as `0000`–`0029` until S22; 0030–0032 landed in S20/S21 and 0033
in S22, each verified **by query** on all three, not by the CLI's success line.)

> **Stale since August; corrected 2026-10-28 (R2).** Dev and staging hold every migration through 0101 and the 22 functions of
> `51e5a0d7` (P1's `storage-read-urls`, the 23rd, is on dev only: `po-p1-2026-10-28.md`); production is at 0063 and lacks most
> of what came since (`docs/sessions/PLAN_TO_1_0.md` §1, measured 2026-10-27).
> `docs/PRODUCTION_RUNBOOK.md` (a) reads production first, and its (b) and (c) bring it up. A deploy is recorded nowhere but the
> hand-offs, so read `supabase functions list --project-ref <ref>` before believing any line about what is deployed.

**Anon keys are public by design and ship inside the web bundle.** This is not
a leak: sign-ups are off, every table carries RLS — all but five with `FORCE`
as well (the exceptions are `auth_attempt_log`, `edit_history`, `file_events`
and `storage_gc_queue`, whose only writer is a service-role function or a
DEFINER trigger; see §4.4) — and the policy set is pinned by 37 pgTAP suites in
CI. The anon key identifies the project; it authorises nothing. The *service-role* key is the secret, and it
exists only inside Edge Function environments.

### 4.2 Authentication

Login is **username-first**: a user types a workspace username, not an email.

| # | Step | Where |
|---|---|---|
| 1 | Client validates the username shape `^[a-z0-9][a-z0-9._-]{1,31}$` before any network call | `LoginScreen.jsx:149` |
| 2 | `POST /functions/v1/resolve-login` with `{username}` (+ optional `workspace_slug`) | `signIn.js` `resolveLogin` (F11; `LoginScreen.jsx` before) |
| 3 | Server looks up `workspace_members` joined to `workspaces` on username + `is_active` + not-deleted, `.limit(2)`, and resolves the email via the service-role admin API | `resolve-login/index.ts:135-169` |
| 4 | On a miss, the client still calls `signInWithPassword` against a fabricated `__miss+<uuid>@invalid.local` address, so timing and code path are identical to a real attempt | `LoginScreen.jsx:160` |
| 5 | `supabase.auth.signInWithPassword` — GoTrue itself. The access-token hook fires here and bakes the claims into an **ES256** JWT | `LoginScreen.jsx:162` |
| 6 | If the account has a verified TOTP factor and the session is not already `aal2`, the UI enters the MFA stage: `mfa.challenge` → `mfa.verify` | `signIn.js` `mfaStepNeeded`, `verifyTotp` (F11; `LoginScreen.jsx` before) |
| 7 | The client lists the user's workspaces (RLS-scoped). More than one → a chooser | `LoginScreen.jsx:68` |
| 8 | `POST /functions/v1/issue-session` with the chosen `workspace_id`, then `refreshSession()` | `signIn.js` `issueSession` (F11); `LoginScreen.jsx` completeSignIn |
| 9 | Session persisted through `src/cloud/auth/sessionStorage.js` (§5.2) | — |

> **F11 (2026-11-18): the steps are written once.** `src/cloud/auth/signIn.js` holds them: `verifyCompany`,
> `resolveLogin(username, slug)`, `issueSession`, `mfaStepNeeded` and `verifyTotp`, with the device's last company
> (`wilson.lastCompany`) and the `?company=` link. The login, the reset wizard, the workspace switcher, the MFA panel
> and the operator console's sign-in use them; each screen keeps its own words, its order and its defences (the
> fake-email sign-in at step 4, the one generic error). Every await in `signIn.js` is bounded at `AUTH_TIMEOUT_MS`
> (15 s); what the screens still await bare is OUTSTANDING F11-09. Bounded now where they were not: the
> company step and step 2 had no ceiling, and step 6's check for a verified factor (`getAuthenticatorAssuranceLevel`,
> `listFactors`) had none and now answers a stall with the timeout sentence, never an aal1 sign-in. Requests go through
> the one Edge Function caller (§4.6). **Forgot password (REV-05):** it sent `{ username }` alone, and a username in
> two companies is a miss at step 3, so that person got no email while the wizard said one was on its way. It now
> asks for the company the way the login does, at her answer of 2026-11-18 ("Show it, with 'Change company'"): the
> device's last company, or the link's, shown above the username with *Change company*; a company field when none is
> remembered. It verifies the company and sends `{ username, workspace_slug }`; a company step that cannot be
> answered is the timeout sentence, never a guessed slug; the "sent" screen is the same for a hit and a miss
> (`signInScreens.test.jsx`). Walkthrough 101, F11.

`resolve-login` is deliberately uniform: a constant-time floor of 180 ms wraps
**every** reply path, and the response body is always `{exists, email}` with
the same status, so neither timing nor shape distinguishes a hit from a miss.
Most branches write an `auth_attempt_log` row (`resolved` / `not_found` /
`rate_limited` / `error`), readable only by platform operators — but two
failure paths return a miss with no row at all: a `workspace_members` query
error and an `admin.getUserById` failure (`resolve-login/index.ts:147-149,
170-172`).

**`issue-session` does not mint a token.** Its entire job is to write
`app_metadata.workspace_id` via the admin API so that the client's *next*
`refreshSession()` causes GoTrue to mint a new token in which the hook
re-derives every claim (`issue-session/index.ts:106-121`).

**Why every Edge Function sets `verify_jwt = false`.** The Edge gateway's
built-in verification only supports HS256, and this project's JWTs are ES256 —
the gateway rejects them with `UNAUTHORIZED_UNSUPPORTED_TOKEN_ALGORITHM` before
any function code runs. Every function therefore validates the caller itself
with `admin.auth.getUser(token)`, which routes through GoTrue and handles ES256
correctly. This is stated in `issue-session/index.ts:44-48`, in each guard, and
in `supabase/config.toml:85-91`. **Do not "fix" a function by turning
`verify_jwt` back on** — it will break, not harden.

**A launch with the cloud out of reach (S2, 2026-10-27;
`docs/design/RECONNECT_DESIGN.md` §11).** Step 9's saved session is restored
at the next launch through `hydrateSupabase`, and on the app surface
(`/wilson`, the desktop) a saved sign-in less than four hours old opens the
shell even when the auth server cannot be reached (her ruling of 2026-10-27,
*"A sign-in less than 4 hours old"*). The four hours start at the earlier of
the cap's own record and the token's own sign-in time, its `amr` claim
(`sessionTimeouts.js` `insideSessionCap`; since D1 the desktop keeps the
record across a relaunch, and the online cap takes the same start at every
restore, §17). Inside them the launch asks GoTrue's
`GET /auth/v1/health` first, within 5 s, and only a JSON answer lets the SDK
restore, with S1's budgets, the whole decided within 10 s
(`connectionWatchdog.js` `restoreSavedSession`). Reached nothing: the saved
session is HELD (`heldSession.js`): every PostgREST and storage request is
refused before the network, `usePermissions` reads the held token's claims
with no network read (`offline` true), the strip is up from the first paint,
and the first answered ping gives the session back to the SDK (`SIGNED_IN`
or `TOKEN_REFRESHED`). A refusal (400, 401, 403, `session_not_found`) clears
the stored session if it still holds the refused refresh token: at launch the
sign-in screen follows; on the way back the session ends with one line on the
sign-in screen. A sign-out while held ends it on this computer alone: no row
is written and no SDK sign-out is sent (the SDK holds no session, so there is
no token to send either with), and the held session's own auth work still out
is cut (the design's §11.18). Outside the cap, and on the operator console
always, the restore is what it was. A sign-in itself still cannot succeed
offline.

### 4.3 The frozen JWT claim shape

```
auth.jwt() -> app_metadata -> { workspace_id, workspace_ids, app_role, is_platform_operator }
```

Populated by `public.custom_access_token_hook(jsonb)` — created in
`0001_workspaces_and_users.sql:128-190`, patched (same shape, internal rename
only, fixing a live 500 on sign-in) in `0003_fix_access_token_hook.sql:13-75`.
Execute is granted to `supabase_auth_admin` alone.

| Claim | Derivation | Absent → |
|---|---|---|
| `workspace_id` | Kept if still a valid active membership, else the oldest membership | `NULL` |
| `workspace_ids` | All active memberships, ordered by `created_at` | `[]` |
| `app_role` | The role for the **active** workspace only | `'user'` |
| `is_platform_operator` | `EXISTS` against `platform_operators` | `false` |

**FROZEN — and here is why.** Every RLS policy on a tenant-scoped domain table
starts from `(auth.jwt()->'app_metadata'->>'workspace_id')::uuid`, via
`current_workspace_id()`. Changing the shape means rewriting RLS on every
domain table *and* re-issuing every live token. Treat the four key names as
immutable.

(The identity and bootstrap tables — `workspaces`, `workspace_members`,
`platform_operators`, `auth_attempt_log` — key off `auth.uid()` or a live
`platform_operators` row instead, because they are evaluated when no workspace
claim is meaningful yet.)

**The staleness rule, which every server-side change must respect.** `jwt_expiry`
is 3600 s, so claims can lag reality by up to an hour. The convention is:

- **Reads** may use the claim. `current_workspace_id()` and
  `current_app_role()` read the JWT and touch no table — `current_app_role()`
  deliberately so, to avoid RLS self-recursion on `workspace_members`
  (`0008_fix_rls_recursion.sql:20-42`).
- **Anything that acts** re-checks a live row. `has_active_membership()`
  (SECURITY DEFINER, `0008:48-61`) gates writes; `adminGuard`, `memberGuard`,
  `operatorGuard` and `invite-member` each re-query `workspace_members`;
  `is_platform_operator()` reads the **table**, never the claim, so revocation
  bites on the next statement rather than the next token refresh
  (`0028_operator_console.sql:100-114`).

One registration gotcha: `supabase/config.toml` declares the hook, but its own
comment notes this is documentation only — the hook must **also** be toggled on
in each project's Supabase Dashboard.

### 4.4 Postgres + RLS — the security boundary

#### The tenancy rule

Canonical read predicate (`projects_select`, its tenancy part as 0137 left it,
`0137_per_row_work.sql:1149-1150`; the live policy also carries 0072's
private-project arm; 0020's per-row form, `0020_admin_grants_and_alignment.sql:241-243`,
is history):

```sql
deleted_at IS NULL
AND workspace_id = public.current_workspace_id()
AND (SELECT public.has_active_membership(public.current_workspace_id()))
```

Canonical write predicate (`projects_insert`, as 0137 left it,
`0137_per_row_work.sql:1146-1147`, which also carries 0110's personal arm;
`0013_project_members.sql:209-211` replaced 0004's two-clause version, with the
call per row):

```sql
workspace_id = public.current_workspace_id()
AND (SELECT public.has_active_membership(public.current_workspace_id()))
AND public.current_app_role() IN ('admin', 'manager')
```

The third clause is specific to `projects` (matrix parity: creating a project
is an admin/manager action). Child tables keep the two-clause form.

**Since 0137 (F7, 2026-11-13) the membership check is asked once per statement.**
`has_active_membership` is a SECURITY DEFINER, so the planner never inlines it, and
written as 0013 and 0020 wrote it, `AND public.has_active_membership(workspace_id)`,
it ran once for every row a policy looked at (a 42-task UPDATE on dev made about 140
calls; after 0137 the same UPDATE's plan holds five InitPlans, each run once). 186 of
the 189 policies that call it now read `... AND workspace_id =
public.current_workspace_id() AND (SELECT
public.has_active_membership(public.current_workspace_id())) ...`, an InitPlan run
once per statement. It is the same policy because the column is pinned to the claim
beside it: where the pin is TRUE the two calls are one value, and where it is not,
the AND holding it is not TRUE either way; no NOT, CASE, COALESCE, IS or comparison
sits on any call's path (0137's header has the argument). The argument also takes the
claim to be one value through a statement: PostgREST, storage and Realtime set
`request.jwt.claims` between statements, never within one (only the test helpers
`tests.login_as` and `tests.logout` of 0005 set it at all); a function that set it in
the middle of a statement would break the equivalence. **Three keep the call per
row:** `auth_events_insert` (no pin), and `ws_members_select` and
`ws_members_admin_write`: `ws_members_self_update`'s WITH CHECK reads
`workspace_members` by a sub-query, and the rewriter refuses ("infinite recursion
detected in policy", 42P17) to expand a table's policies a second time on one path
once any of them holds a sub-query. So 218 clauses are restated: the 13 bare calls,
204 of the row's-column form and notes_select's one. (0137's own comments say "207
calls" at its line 15 and "the one exception" at its line 178; the file is applied,
so they are never edited: OUTSTANDING F7-15.)

**A new policy follows the new form** where its column is pinned to the claim, and
no table may then reach itself through its policies' sub-queries. **0137's probe**
(its §7) prepares, on every table with row security, a read, a read FOR UPDATE, an
UPDATE, a DELETE and an INSERT, as `authenticated` and as `anon`, refuses on 42P17,
and refuses unless every protected table in `public` had its read and its UPDATE
rewritten as `authenticated`. Its comment says each statement carries a WHERE or a
RETURNING so that the read policies are collected; that is true of the UPDATE only
(its `SET c = c` names a column; the DELETE's and the INSERT's `RETURNING 1` name
none, so they ask for no read right). The coverage is still whole (round 2): a
recursion needs a path from one command's policies, through sub-queries, back to the
table, read there as a SELECT; every such path starts from one of the SELECT, UPDATE,
DELETE or INSERT policy sets, and each is probed on its own (FOR UPDATE adds UPDATE's
USING), so an upsert, a DELETE with a WHERE, an INSERT with RETURNING * or a MERGE
recurses only where one probe already would; and every one of the 283 policies is TO
public or TO authenticated, so `authenticated` sees every policy any other client role
would. **Suite 139's probe**, the one that lasts after the apply, is weaker: four
statements (a read, an UPDATE, a DELETE and an INSERT with no WHERE or RETURNING), as
`authenticated` only, with no count of the statements actually rewritten (OUTSTANDING
F7-18).

Child tables that carry no `workspace_id` of their own inherit it through a
live-parent `EXISTS` join — the "0014 pattern". Hiding a parent transitively
hides its children with **zero propagation writes**, which is why trashing a
project is one `UPDATE` and not a cascade.

**The hop is on the write side too (0107, M.O.T.H. Session 1).** Every client
write clause of a project-scoped table (INSERT's WITH CHECK, UPDATE's USING
and WITH CHECK, DELETE's USING) carries `EXISTS (SELECT 1 FROM public.projects
p WHERE p.id = <t>.project_id)` under the caller's `projects_select`
(comments through `fn_comment_project_id`; task_templates `project_id IS NULL
OR` the hop), and so do `project_members_select` and `task_templates_select`.
Before 0107 only the WITH CHECKs of files and milestones carried it:
`can_write_project` said yes to every admin and manager and (until 0151) to every member of
an unstaffed project, so anyone holding a private project's id could write
into it, and a blanket UPDATE or DELETE, which reads no column and so is
judged by no SELECT policy, reached its rows. 0107's post-condition S2 and
suite 110 scan every permissive clause of every client-privileged
project-scoped table for the hop; the one pinned exception is the own-row
arm of `upload_reservations_select` (`edit_history_select` was the other
until 0108 gave it its project arm). Two guards ride with it, in the list
below.

**Deliberate deviations, each with a reason:**

| Table | Deviation | Why |
|---|---|---|
| `platform_audit` | Has a `workspace_id` column but **no FK**, and snapshots slug + name as text | A `workspace.teardown` certificate must still name the company after the row is gone. A migration post-condition fails the deploy if an FK ever appears. |
| `workspace_ai_keys`, `edge_rate_limits`, `storage_gc_queue` | **Zero policies at all** | Tenancy is enforced by the absence of any client grant. Service-role only. |
| `file_moves` (MO1, 0113) | **Zero policies at all**, RLS forced, no client grants | The move journal. Only definers write it and nobody reads it, so the private ids it records leak nothing. `fn_checked_move_admits` admits a row change only for the row the marker names, written in this transaction, by this person, with a matching item. |
| `moth_history` (MO1, 0119) | **Not forced, zero policies**, no client grants | Only definers write it and read it, as `edit_history` and `file_events`. |
| `files` (MO1, 0114) | `fn_files_body_guard`, a BEFORE trigger that is **not** a definer | A client never changes a file's project, company, folder, provider, key, picture, money flag or the two office-server columns, and a new row may claim only a never-claimed key under its own project (`rabbit_private.file_key_admissible`). A definer a client calls changes them only under `fn_checked_move_admits`, `wilson.body_rekey` or `wilson.network_share_writer`, each bound to one row. Nobody reached through the API changes a file's id. Migrations, cron and service_role pass. 🚨 **A definer's INSERT is not judged: any new definer that inserts into `files` validates the row itself.** `rekey_file_body` is the one client path that changes a stored key after insert (the shot re-file, the migration's receipt move). |
| `notes`, `note_subjects`, `otter_progress`, `otter_quiz_attempts` | Tenancy **plus** `owner_id = auth.uid()` (`user_id = auth.uid()` on the two O.T.T.E.R. tables, which have no `owner_id` column), with **no admin bypass** | Private personal content. A workspace admin cannot read another member's notes, study progress or quiz marks. |
| `otter_quiz_attempts` (again) | **No UPDATE policy at all**, and a 30-day window inside the SELECT policy | An attempt records something that happened, so immutability is enforced by the ABSENCE of a policy (RLS default-denies an unpoliced verb) rather than by a CHECK anyone could forget. 🚨 The window is why `otter_prune_quiz_attempts()` must be SECURITY DEFINER — see §15. |
| `otter_courses` (personal tier) | No `current_app_role()` in the SELECT policy at all | Enforced by a post-condition that fails the migration if any SELECT policy on `otter_courses`/`otter_progress` ever mentions it. |
| `projects` (personal spaces, MO1 0110) | A row with `personal_owner_id` set is a person's **personal space**: private, so read by its owner and the company's admins through `projects_select` and every hop; **written by its owner only, admins included** (the personal arm in front of `can_write_project`, `can_comment_project`, `can_edit_shot_lists`; `can_manage_project_roster` is false), which reaches every write policy that calls them, `fn_trash_authz` and presigning; the writes those helpers do not gate are closed too: the five money tables and pinned task templates by `fn_personal_space_write_guard` (INVOKER, so a project the caller cannot see is left to RLS), the money storage writes by `can_write_project` on the path's project; one per person per company (`projects_personal_owner_uniq`); made only by `ensure_personal_space()` (`projects_insert` refuses a personal row to every client); never re-owned, shared, binned or re-foldered (`fn_projects_owner_guard`), one seat, its owner's (`fn_project_members_personal_guard`); never hard-deleted by a client (`projects_delete`) | Her rulings: a person's own space; admins reach it from Files, read-only, and each time an admin opens someone else's space `record_personal_space_opened()` writes app_events 'admin' WIL-4114, which other admins read in Logs. RLS cannot log a read, so an admin's raw REST read of the rows is not recorded (OUTSTANDING). In the client it is in no project list (listProjects' filter; both realtime merge sites refuse it), not on the Team page and not in Workspace Takeout; Files lists it (`listPersonalSpaces`), decides its gates from its own row and, for an admin opening someone else's, writes the line before listing anything; a record that fails lists nothing. The signed-out desktop has one per computer and OS user at `{userData}/personal-space`, outside rabbit-data, so a copied data folder, the migration and archive-and-clear do not reach it. `personal_owner_id` has no FK, so the space outlives its owner's membership and account for the admins' reach. Left as designed (CL-1): `set_active_shot_list`, `archive_shot_list` and `archive_edit` keep their admin and manager legs on a personal space |
| M.O.T.H.'s reads (MO1 0111) | Not a table: `moth_islands`, `moth_project_folders` and `moth_project_files` run as the caller and filter every row through `moth_can_read_target`, so they are **narrower than RLS**. Money and Legal are hidden from every role by the classifiers (`moth_file_row_locked`: the money flag or key, the `legal` tag, the folder chain, an expense of the file's own project), never by the access gates, which admit an admin. Another person's personal space is hidden from every role, admins included. `fn_folders_lock_guard` keeps what the chain reads honest: a client never changes a folder's money or Legal standing or detaches its first path segment from its parent's | RLS cannot tell Moth from the Files page, and an admin keeps RLS's reach for Files. An INVOKER read can only narrow. A hidden row and a missing one answer alike (false, or no rows), and nothing counts. The one residual: a project member can tell a file is a receipt because Moth hides it, and they can already open it (OUTSTANDING MO1-05, at the merge). |
| `auth_attempt_log` | Operator-read, no membership requirement | Written pre-authentication; no workspace session exists yet. |
| `workspaces` | Keys on `id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid() AND is_active)`, **not** on the JWT claim | It *is* the tenant row, and the Workspace Switcher needs to list every workspace you actively belong to — not only the current one. |

#### App roles vs Postgres roles

`app_role` is **not** a Postgres enum — it is `TEXT` with
`CHECK (app_role IN ('admin','manager','user'))` (`0001:72-73`). Same for
`project_members.project_role` (`'manager' | 'reviewer' | 'member'`). **Both
use the string `'manager'` for different concepts on different axes** — a
workspace-wide tier versus a seat on one project. Migration 0026's header makes
the related distinction between the app tier and the project-level `reviewer`
seat.

| Postgres role | Meaning |
|---|---|
| `authenticated` | Every signed-in client. Subject to RLS. Granted broad table privileges by 0011 as a convenience — **RLS is the real boundary**, with targeted `REVOKE`s layered on sensitive tables. |
| `anon` | Anonymous. Revoked everywhere sensitive. |
| `service_role` | Edge Functions. **Bypasses RLS.** Sole executor of provisioning, purges, `operator_workspace_summary()`, `fn_rate_limit_hit()`, teardown. |
| `supabase_auth_admin` | The *intended* sole grantee of the access-token hook. 0001/0003 grant it and revoke from `anon`/`authenticated`/`public` — but 0011's blanket `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public` re-widens it, and 0011 re-locks only `provision_workspace_and_admin` and `workspace_directory()`. **0030 re-locked the hook itself and 0033 (S22) swept the remainder** — seven SECURITY DEFINER functions were still anon-executable, and the revoke had to name `PUBLIC` as well as `anon` because each carried a bare `=X/postgres` aclitem. `35_platform_audit.sql` now asserts that **no** SECURITY DEFINER function in `public` is anon-executable, so this cannot silently re-open. See §17. |
| `postgres` | Owns SECURITY DEFINER objects; runs migrations and pgTAP. |

`ENABLE` **and** `FORCE ROW LEVEL SECURITY` are set on: `workspaces`,
`workspace_members`, `platform_operators`, all 13 RABBIT tables,
`project_members`, `notes`, `note_subjects`, `app_events`, all five O.T.T.E.R.
tables, `workspace_ai_keys`, `platform_audit`, `edge_rate_limits`. Migration
post-conditions assert this.

Five tables are `ENABLE`-only, each deliberately: `auth_attempt_log`,
`edit_history`, `file_events`, `moth_history` and `storage_gc_queue` — the first
is written pre-auth by a service-role function, and the other four have a
SECURITY DEFINER trigger as their sole writer and zero client write policies.

#### Table inventory

**Identity and tenancy**

| Table | Migration | Purpose |
|---|---|---|
| `workspaces` | 0000 / 0001 | The company record: name, slug (immutable), storage mode, soft-delete |
| `workspace_members` | 0001 | Membership: per-workspace username, `app_role`, `is_active`, profile fields, rate-card grants, `onboarded_at` |
| `platform_operators` | 0001 | Cross-tenant operator registry. No `workspace_id`. |
| `auth_attempt_log` | 0001 | `resolve-login` attempt trail; operator-read |

**R.A.B.B.I.T. core** (the 14 RLS-locked tables, all forced)

`projects`, `phases`, `assets`, `tasks`, `task_dependencies`,
`phase_dependencies` (0061 — the phase→phase edge sibling; `task_dependencies`
keeps its FKs to `tasks(id)` because `supabaseAdapter.loadProject` resolves a
PostgREST embed by that constraint's NAME), `task_links`,
`files`, `asset_versions`, `comments`, `rate_cards`, `rate_card_entries`,
`ingestion_runs`, `ingestion_chunks` — created in 0000, locked down in 0004,
tightened by 0013 (project roles), 0014 (soft delete), 0015 (rate identity),
0020 (active-membership + grants).

Plus `project_members` (0013), `notes` and `note_subjects` (0017, owner-only,
no admin bypass; since 0125 a note has a tier: a personal one is its owner's alone, a shared
one is read by the company and changed by its owner and live admins, the company
standard is the admins' to change, and a note goes to a trash first).

**Edit history** — `edit_history` (0012): append-only diff rows for the 13
RABBIT tables, one SELECT policy and no write policy at all; the DEFINER
capture trigger is the only writer.

**Since 0108 (M.O.T.H. Session 1) edit history has a project audience.**
`edit_history.project_id` is set for every project-scoped type at capture
(`edit_history_project_of`; files through 0088's snapshot), from BOTH sides
of an update: a change between projects, a dependency whose endpoints sit in
different projects, a child whose parent is already gone (a cascade) and every
row of a project deleted for good (`trg_projects_edit_history_gone`, and the
capture's own check for the cascade's rows) get NULL, which is the workspace
admins' alone. `captured_private` (DEFAULT true, so a writer that leaves it
out fails closed) records whether the project was private when the change
was made. `edit_history_select` keeps 0012's role arm, 0088's money arm and
0092's Legal arm and adds: rate cards stay the workspace's; otherwise a
workspace admin, or a reader of the project's topic
(`can_read_project_topic`, so a private project's rows are its creator's and
the admins'), and a row captured while private only for its creator, even
after the project is made public. A trashed project's history is the admins'
until it is restored. The history written before 0108 was stamped by
`edit_history_restamp()` (a revoked DEFINER function that walks each entity's
own recorded changes, `edit_history_project_at` and `edit_history_value_at`);
re-running it changes nothing (suite 111). It costs about 0.13 ms per
history row (214,022 synthetic rows: 28 s on a local stack) while the table
is locked, so each environment's rehearsal records its row count and time.
A project whose id is changed is treated as deleted
(`trg_projects_edit_history_rekeyed`), and a comment (which has no foreign
key to its subject) whose subject was deleted after it was written belongs to
no project, even if the subject's id is created again.

**O.T.T.E.R.** (0022, extended 0024/0025/0026/**0045**) — `otter_courses`
(carries the five reference-document JSONB blobs), `otter_subjects`,
`otter_progress`, `otter_course_editors`, `otter_change_requests`, and
**`otter_quiz_attempts`** (0045; one personal quiz history, 30-day retention,
replacing the per-course `otter_progress.quiz_attempts` column that 0045
drops).

> ⚠️ **MEASURED 2026-08-05: every one of these tables is EMPTY on all three
> environments** — `otter_courses` holds 0 rows on dev, staging and prod,
> including trashed. O.T.T.E.R. has never created a course in cloud; the real
> content is six courses on Local Server. `scripts/probes/otter-cloud-e2e.sql`
> is the answer to "does the cloud path work at all": create course → library
> RPC → save subject → read back → apply a validator fix → verify the
> correction → record a quiz attempt → read it back → prune. **9/9 on dev and
> staging.**

**Files and storage** — `file_events` (0027, append-only lifecycle stream),
`storage_gc_queue` (0027, service-role work list).

**Audit streams** — `app_events` (0021, admin-read; the `'admin'` type and
`WIL-41xx` codes are server-reserved so clients cannot forge audit lines) and
`platform_audit` (0028, operator-read, append-only, no workspace FK).

**Operator and platform** — `workspace_ai_keys` (0028, AES-256-GCM ciphertext,
zero policies) and `edge_rate_limits` (0028, durable limiter counters, zero
policies).

#### The helper-function family

Every one of these is the *only* sanctioned way to do what it does. Client code
must not reimplement their logic.

| Function | SD/INV | Gates |
|---|---|---|
| `custom_access_token_hook(jsonb)` | DEFINER | Mints the four JWT claims |
| `current_workspace_id()` | INVOKER | Active workspace from the claim |
| `current_app_role()` | INVOKER | App role from the claim (deliberately claim-based, to avoid RLS recursion) |
| `has_active_membership(uuid)` | DEFINER | The live membership gate used by nearly every policy; since 0137 asked once per statement, `(SELECT has_active_membership(current_workspace_id()))`, in 186 of the 189 (§4.4) |
| `can_write_production_items(uuid)` | DEFINER | 0150/0151: `can_write_project` plus the reviewer seat; the insert and update rules of assets, scenes, shots, levels and experiences, and the own-task arms of `tasks_update` and `task_links`; never NULL |
| `is_own_item(text, uuid)` / `projects_without_team()` | INVOKER / DEFINER | 0150: "yours" (assigned to the caller; a task: its assignee) and the admins' list of projects with no seat |
| `project_role_for` / `project_is_staffed` / `can_write_project` / `can_comment_project` / `can_manage_project_roster` | DEFINER | Project-level authority (0013); mirrored client-side by `projectRoleMatrix.js` |
| `has_rate_card_grant(text)` | DEFINER | Live per-user rate-card view/edit grant (0020) |
| `soft_delete_row` / `restore_soft_deleted` / `fn_trash_authz` | DEFINER | The only client path into and out of the trash |
| `can_read_project_topic(uuid)` | **INVOKER, on purpose** | Realtime channel join-authz, identically equivalent to `projects_select` |
| `can_read_workspace_topic(uuid)` | INVOKER | Workspace channel join-authz |
| `otter_can_write_course` / `otter_is_course_owner` / `otter_has_editor_grant` / `otter_course_visibility` | DEFINER | O.T.T.E.R. authority |
| `otter_course_index()` / `otter_trash_index()` | DEFINER | Metadata-only listings. `otter_trash_index()` carries a migration post-condition forbidding a content column (0024); `otter_course_index()` has no equivalent assertion — its contract rests on the declared return type plus pgTAP |
| `otter_fork_course(uuid,text)` | DEFINER | Personal copy of a readable course |
| `otter_has_open_review_access(uuid)` | DEFINER | The consented review window |
| `otter_cr_apply(uuid)` | DEFINER | **The only path to an approved change request** |
| `is_platform_operator()` | DEFINER | Live-row operator check (never the claim) |
| `operator_workspace_summary()` | DEFINER | The single cross-tenant read; service-role only |
| `fn_rate_limit_hit(...)` | DEFINER | The durable fixed-window limiter |
| `provision_workspace_and_admin(...)` | DEFINER | Atomic workspace + first admin |
| `workspace_directory()` | DEFINER | Member directory; email visible to admin/manager/self only |
| `purge_edit_history` / `purge_soft_deleted` / `purge_app_events` / `purge_otter_trash` / `purge_edge_rate_limits` | DEFINER | The five retention sweeps (§4.8) |

#### Triggers

Grouped by job, because the *category* is what a reader needs:

- **Audit stamping** — `fn_audit_touch()` on ~20 tables (created/updated by/at).
- **Populate-workspace** — `fn_populate_workspace_from_project` (assets, tasks,
  files), `fn_populate_workspace_for_comment` (polymorphic parent),
  `fn_populate_workspace_for_project_member`, and — added late, in 0029 —
  `fn_projects_populate_workspace` for the one table that never had one.
- **Identity pins** — `fn_ws_members_prevent_self_role_change` (no self
  promotion, username change or workspace move), `fn_otter_pin_course_identity`
  (also gates visibility transitions; `company_standard` is admin-only in both
  directions and a disallowed change is **silently reverted**, so the UI must
  trust the returned row, never what it sent), `fn_otter_pin_subject_identity`,
  `fn_otter_pin_progress_identity`, `fn_otter_editor_grant_workspace`
  (a validator, not a defaulter — see §17).
- **Guards** — `fn_ws_members_last_admin_guard` (a workspace can never reach
  zero active admins), `fn_workspaces_client_guard` (slug/id/created_at pinned),
  `fn_workspaces_delete_guard` (0029: refuses any DELETE issued as
  `authenticated` or `anon`), `fn_soft_delete_stamp` (projects are admin-only
  to trash), `fn_projects_owner_guard` (0107: for client callers
  `created_by` and `topic_epoch` are pinned, `is_private` changes only by the
  creator or an admin, a producer is chosen only by someone who manages the
  team; for every caller a narrowing bumps `topic_epoch`),
  `fn_same_project_refs_guard` (0107: a client's new or changed secondary link,
  the uuid[] links on assets and both ends of a dependency must name a row of
  the same project, 23503 otherwise; it judges only a row whose project the
  caller can see, and for `budget_actuals` whose money they may read, leaving
  every other refusal to RLS, so it is no existence oracle; skipped under
  `wilson.checked_move`).
- **Capture** — `fn_edit_history_capture` (13 tables),
  `fn_file_events_capture` (files lifecycle), `fn_app_events_stamp`
  (server-side actor stamp), `fn_files_gc_enqueue` (blob disposal queue), and
  `fn_ws_members_audit_capture` (0030 — privilege changes on
  `workspace_members` into the reserved `app_events` `'admin'` stream; fires
  only on a real change to `app_role`, `is_active` or a rate-card grant).
- **Realtime broadcast** — `fn_realtime_broadcast` (11 tables → project topic),
  `fn_workspace_realtime_broadcast` (5 tables → workspace topic); since 0101
  (R1, 2026-10-27) two small ones beside them: `fn_budget_versions_broadcast`
  (bid versions → project topic, `{id, project_id}` only) and
  `fn_task_items_ws_broadcast` (an assigned task's items → workspace topic,
  never a private project's).
- **Auto-staffing** — `fn_projects_auto_staff` seats the creator and producer as
  project managers on **client** creates only (`auth.uid() IS NULL` skips), so
  projects made by fixtures and migrations start with no team (since 0151 such a
  project is changed by admins and company managers only: seat the people a
  fixture needs).
- **State machine** — `fn_otter_cr_review` (§13.2).

Capture triggers share one contract: a catch-all `EXCEPTION WHEN OTHERS →
RAISE WARNING`. **An audit failure must never abort the write it audits** —
including a workspace CASCADE.

**The office server's catalogue (MO1, migration 0117).** Two more tables under RLS.
`network_share_checks` is one row per space, "last checked": a client reads it through the
project hop and writes nothing. `network_share_ops` is the journal of what the desktop owes
the real files: no policies and no client grants, read only through
`network_share_pending_mine`. Every write comes through a DEFINER function
(`network_share_catalogue_apply`, `network_share_record_added`, `network_share_trash`,
`network_share_restore`, `network_share_settle`), and each sets `wilson.network_share_writer`
for the writes it makes: `'check:' || project` for a walk, `'op:' || file` around an op. A
client's own hard delete of such a row meets `fn_files_network_share_delete_guard`. A folder
overlapping another project's or space's is refused by `fn_projects_owner_guard` and by
`_network_share_assert_folder`, and only where the company is on an office server, because
nothing reads a claim anywhere else. `authenticated`'s 8 s `statement_timeout` shapes the
calls: a client sends at most about 1,000 entries, and a sweep marks at most 1,500 rows
missing a call and says `more_missing`.

**The record of what changed (MO1, migration 0119).** `moth_history`, 90 days, metadata only, written by `fn_moth_history_capture` on eleven tables through two triggers each, whoever writes, ignoring every marker and the caller's claims. There is no baseline copy: a mark says when recording began, each row holds its before and its after, and the past is rebuilt backwards from the live rows. A locked side (money, Legal, a locked folder) writes nothing and blanks every earlier row of that entity, and `trg_expenses_moth_history_redact` does the same when an expense names a file, because that is no write to the file. **A failed capture never fails the person's write:** it leaves a `capture_failed` mark, scoped to the row's sides, saying the record restarts there. **A migration that disables these triggers must write a `suspended` mark per type and company afterwards**, or every rebuild before it is silently wrong. Clients read through `moth_history_read` and `moth_history_window`, one refusal for every cause: a side shows only to someone in its audience as it was then who also passes Moth's gate now, and a half-visible row reads as added or removed. To add a table later: restate the capture and the projector from their latest bodies, md5-guarded, and widen the entity CHECK in a migration that does only that (NOT VALID, then VALIDATE).

**Moving a file (MO1, migration 0118).** `moth_move_items` and `moth_undo_move`, both through `fn_moth_apply_moves`, which clients cannot call. The plan writes nothing and says how each file goes (`metadata`, `rehome`, `copy_up`, `share_move`, `none`); the commit asks everything again under its locks, writes one `file_moves` row, sets `wilson.file_move`, makes one UPDATE per file, queues any old copy, and clears the marker. **The one order of locks:** the projects' advisory locks in id order, then project and folder rows `FOR SHARE`, then files `FOR UPDATE`, each in id order, with no row held before the advisory locks, because a walk holds its project's advisory lock while it takes file rows. An undo adds the project each file is in now, then takes its journal row. Section 7 of the file refuses it if that order changes, because one transaction cannot race it. **A way back:** a settle of `not_moved` runs `_network_share_replay_origin`, its own journalled path, which needs no rights the person may have lost. A move asks the office-server folder claims once per project (`wilson.network_share_asked`), since each asking scans every project in the company. `moth_trash_files` and `moth_restore_files` judge every id by the one exclusion before touching any, lock the rows and ask again; `moth_trash_index` hands out no locator. Errors are `moth_move:<code>` and `moth_trash:<code>`.

### 4.5 Realtime

WILSON uses **broadcast-from-database**, never `postgres_changes`.

> Realtime's `postgres_changes` authorizes each event by evaluating the
> *subscriber's* SELECT policy against the NEW row of every UPDATE. Under the
> soft-delete policies, setting `deleted_at` makes the NEW row invisible — so
> the single event collaborators most need ("this was just trashed") would be
> silently withheld. (`0016_realtime_broadcast.sql:6-8`)

| | Project channel | Workspace channel |
|---|---|---|
| Migration | 0016 | 0018 |
| Topic | `rabbit:project:{project_id}`, `:{topic_epoch}` after a narrowing (0109) | `rabbit:workspace:{workspace_id}` |
| Join authz | `can_read_project_topic()` — INVOKER, ≡ `projects_select`; and `project_topic_matches()` — the current epoch (0109) | `can_read_workspace_topic()` — workspace match + active membership (so the trigger sends only what every member may see, 0109) |
| Feeds | projects, phases, assets, tasks, files, comments, task_dependencies, phase_dependencies (0061), task_links, asset_versions, project_members, **milestones (0077)**; **budget_versions (0101: a thin event, `{id, project_id}` and never the row — a bid version is money — and the client reads the versions again through RLS)** | projects, workspace_members, tasks (only when assignee/reviewer set), assets (only trash/restore or name/phase change), project_members; **task_items (0101: only an assigned task's, never a private project's — the Dashboard's assets)** |

Both triggers skip cleanly when `realtime.broadcast_changes` is absent (CI's
database-only stack) and never abort a write. `fn_try_uuid()` guards the
topic-suffix cast so a hand-crafted topic string cannot error a policy.

**Since 0109 (M.O.T.H. Session 1) both channels follow project visibility.**
🚨 The workspace channel's join gate is membership only, so its trigger sends
only what every member may see: a `projects` side when the project is not
private, a `tasks`, `assets` or `project_members` side when its project exists
and is not private (`workspace_members` always). A change with one visible
side goes out INSERT-shaped (NEW only) or DELETE-shaped (OLD only); the
assignee and asset-churn filters then test only the sides sent (SEC-8). A
project whose visibility flips sends the workspace one payload-free
**`AUDIENCE`** event (no id, no title): every window reads its project list
again through RLS and closes the open project if it is gone, with "This
project is no longer shared with you." On the project channel, a row moved
between projects goes as a DELETE (OLD) to the old project's topic and an
INSERT (NEW) to the new one's; a dependency across projects goes to neither.
The topic carries the project's **epoch** (`projects.topic_epoch`, bumped by
0107's owner guard on every narrowing): `rabbit:project:{id}` at 0,
`rabbit:project:{id}:{n}` after; `project_topic(id)` (definer, the triggers'
router) names it, and both 0016 policies also require
`project_topic_matches(realtime.topic())` (INVOKER: a project the caller can
see, at its current epoch). A narrowing sends the old topic one `AUDIENCE` and
the write to the new one, so a listener who joined before it hears nothing
more, whatever Realtime cached at its join. The client joins the epoch the
project list names (`listProjects` reads `topic_epoch` behind a column probe)
and binds `AUDIENCE` on both channels; it tolerates a server without 0109.
Accepted (OUTSTANDING): a private project's liveness in its creator's and the
admins' other windows rests on the join refetch, `AUDIENCE` and the project
topic, not on the workspace channel.

Deliberately **never broadcast**: `otter_*` (personal content — the workspace
channel hands full row payloads to every subscriber) and `notes` /
`note_subjects` (private).

🚨 **`scenes`, `shots`, `levels` and `experiences` are off the channel BY
CHOICE, not by omission.** Audrey ruled on 2026-09-07 that key dates get live
sync "like tasks" and that those four keep the reload limit: a second window
sees a change to them on its next project load. 0077 therefore added exactly
one arm. The choice is machine-checked in `72_milestone_realtime.sql` probes
11-14 (matched by FUNCTION, not by trigger name) rather than only written
down, because "we meant to" and "we forgot" look identical in a schema. To
change it, change the ruling, the trigger, `TABLE_TO_COLLECTION` in
`state/realtimeMerge.js` and those probes together — the client merge standing
ready for events the database never sends is worse than the limit, because it
reads as working live sync.

**Since 0084, `shot_lists`, `shot_list_items` and `edits` are off the channel
too** — the same choice, carried over (0084 adds no broadcast arm; unlike the
four above, no probe pins it yet). The consequence to know: `projects` IS
broadcast, so a change of `projects.active_shot_list_id` reaches every window
at once, and it can name a list another window has not loaded (one made after
that window loaded the project). That window finds no active list for a
moment — `activeShotListOf` returns null for an id it cannot find, so
`ctx.scenes` / `ctx.shots` show every row — while the provider refreshes its
lists; then they narrow to the new active list. A collaborator's membership
changes likewise arrive only with the next load.

*Operational gotcha:* on a hosted project whose Realtime tenant has never been
active, `realtime.messages` has no partitions and `realtime.send()` silently
drops rows with only a warning until the first websocket connection activates
the tenant.

**Client merge model — LWW per field.** `state/realtimeMerge.js` is pure (no
React, no adapter). Incoming rows are merged field by field: fields with an
in-flight local write (the *pending-field set*, counted per `table:id`) keep
the local value; everything else takes the incoming row. An `updated_at` stale
guard drops an incoming row older than the local one. On `SUBSCRIBED` the
client refetches the project on every join, the first included, to close the
missed-events window. Since F5 (2026-11-17) the first join's refetch IS the
open's one load: on the cloud an open waits for its project channel's join (at
most `JOIN_WAIT_MS`, 500 ms, or the channel's error), then loads once, and the
events the channel delivers while a load is out are kept and folded over its
snapshot when it lands. A later join (a reconnect, a new topic epoch, an open
the wait let through first) refetches, debounced, as before. A close, a
sign-out, an adapter switch or a project trashed elsewhere supersedes an open
still waiting or loading, so its snapshot and roster never land after it.

**Yjs is used in exactly one place**: note bodies (§13.4). Nowhere else.

**A catalogue check broadcasts once, not per row (MO1, migration 0117).** A walk of 5,000
files writes 5,000 file rows and sends no per-row events (0116's early return for a check's
writes). `fn_network_share_checks_broadcast` sends one thin message on `project_topic`, with
the project's id and nothing else, and only when `last_checked_at` moves: a walk's final call.
A failed send never fails the write, and a missed one reads true at the next load.

### 4.6 Edge Functions

Twelve functions, three shared guards, one shared crypto module and one shared
limiter. All run with `verify_jwt = false` (§4.2). **Since F8 (2026-11-13)
there are four shared crypto modules:** `envelopeCrypto.ts` and the three built
on it, `aiKeyCrypto.ts`, `storageSecretCrypto.ts` and `gatewayKeyCrypto.ts`
(below, "The shared plumbing").

> **Corrected 2026-10-28 (R2):** 23 functions since P1, not twelve (`supabase/functions/`, `_shared` aside). The table lists the
> eleven of July; the twelfth, `provision-workspace`, left in S43. The other twelve: `ai-files` (§13.1), `operator-ai-files`,
> `operator-models`, `operator-storage-plans`, `storage-presign` and `storage-secret` (§12.7a), `storage-read-urls` (P1, §12.7b),
> and the five `gateway-*` (`docs/design/GATEWAY_DESIGN.md`). `adminGuard` is bundled by 21 of the 23, directly or through another
> guard (by 23 of 23 since F8, 2026-11-13: `issue-session` and `resolve-login` import it now), and 16 call the shared limiter,
> `resolve-login` among them since Track B B1. Each function's secrets by name, and what
> production holds of each by the documents: `docs/PRODUCTION_RUNBOOK.md` (c).

> **The Slack side (migration 0162, 2026-12-09, on the assistant track's branch):** two more functions, `slack-events`
> (Slack's one address for every company: no sign-in token; the company found by Slack's team id, the request checked
> against that company's own signing secret) and `slack-settings` (the Admin terminal's Slack card, `adminGuard`). A fifth
> sealed-secret module, `slackSecretCrypto.ts`, built on `envelopeCrypto.ts` under its own master secret
> `WILSON_SLACK_KEY_SECRET`. Every call to Slack goes through `_shared/slackApi.ts`, which refuses unless the function
> secret `WILSON_SLACK_LIVE` is `1` on that environment.

> **The client's side, F11 (2026-11-18): one caller.** Every request from the app and the operator console goes through
> `callEdgeFunction(name, body, { token, anon, signal, timeoutMs, words, method, keepalive, raw })` in
> `src/cloud/edgeFunctions.js` (sixteen hand-built fetches in twelve files before; `supabase.functions.invoke` is still
> used nowhere). The helpers keep their names, signatures and answers (`callAI`, `uploadAIFile`, `presignStorage`,
> `admin*`, the operator calls, the gateway's two; `inviteMember` is new, the two invite dialogs' one call). Its rules:
> the token is the caller's (an auth event's, the sign-in's, the page's last moments), none (`anon`, resolve-login), or
> one session read bounded at 15 s (`readSessionToken`: a stall is `session_stalled`, never "sign in again"); `res.ok`
> is read once, before the body, and the body once with `json()`; a 2xx that is not a JSON object is `bad_answer`,
> never a success; a ceiling is an AbortController joined to the caller's signal, and the caller's own abort is
> rethrown. Words: the caller's own table first, then `EDGE_WORDS` (the network, a stalled session read, a timeout, an
> unreadable answer, and `too_large` for F8's 413, which had no words: OUTSTANDING F8-06), then the caller's numbered
> sentence. Ceilings, each said in its file: admin reads 15 s; admin writes and invites 60 s (a write cut short may
> have landed, and the timeout's words say to check); the operator calls and storage-gc 420 s, and `callAI` and the
> upload 600 s to the START of the answer only (past the platform's own run limit, so they end only a dead
> connection; a stream is never bounded); the file store 15/120 s and the gateway 15/30 s as before; resolve-login and
> issue-session 15 s. The storage calls keep none of their own (FX11's contract: the connection dot's probe passes its
> own signal; OUTSTANDING F11-04). Edge Function calls stay outside the watchdog (`RECONNECT_DESIGN.md` §5).

| Function | Caller | Guard | Job |
|---|---|---|---|
| `resolve-login` | `LoginScreen` (with `workspace_slug` since S43), `ForgotPasswordWizard` (with it since F11, REV-05; without before) | none (public, pre-auth) | Username (+ slug) → email, constant-time, uniform shape |
| `issue-session` | `LoginScreen`, `WorkspaceSwitcher` | `adminGuard.authenticate` since F8 (inline `getUser` before) | Seat `app_metadata.workspace_id` for the next refresh |
| `invite-member` | `InviteMemberDialog`, `MultiInviteDialog` | `requireWorkspaceAdmin` (since S17) | Invite by email, create the membership row with `onboarded_at` null |
| `admin-create-user` | Admin Terminal → `adminApi.js` | `requireWorkspaceAdmin` | Create a member with a show-once password; optional synthesized email |
| `admin-reset-password` | Admin Terminal | `requireWorkspaceAdmin` | Rotate a member's password, show-once |
| `admin-set-active` | Admin Terminal, Team Members | `requireWorkspaceAdmin` | Deactivate/reactivate + GoTrue ban + best-effort global sign-out; last-admin guarded |
| `admin-user-security` | Admin Terminal | `requireWorkspaceAdmin` | Read-only posture: email, last sign-in, ban state, MFA factors |
| `ai-proxy` | Every AI feature, both hosts | `requireActiveMember` | §6 |
| `storage-gc` | Admin Terminal → Diagnostics | `requireWorkspaceAdmin` | §12.4 |
| `operator-workspaces` | Operator console | `requirePlatformOperator` | §5.4 |
| `operator-ai-keys` | Operator console | `requirePlatformOperator` | §5.5 |

**`_shared/adminGuard.ts` — `requireWorkspaceAdmin(req)`**, in order:

1. Bearer token present → else `401 unauthorized`.
2. `admin.auth.getUser(token)` → else `401`.
3. Claims from the **token payload** (falling back to the user record):
   `workspace_id` present and `app_role === 'admin'` → else `403 forbidden`.
4. **Live row**: `workspace_members` for that pair must exist, be active, and be
   admin → else `403`. ("Claims can outlive a demotion by the token TTL; the
   membership row cannot.")
5. **MFA step-up — fails CLOSED since Session 15.** A failed or errored
   `listFactors` lookup returns `503 mfa_check_failed`; the `error` channel is
   checked as well as thrown exceptions, because supabase-js reports most
   failures there. If a *verified* factor exists and the token is not `aal2` →
   `403 mfa_required`.
6. **`WILSON_REQUIRE_ADMIN_MFA`** — opt-in, **off by default**. When set to
   `'1'`, an admin with no verified factor at all is refused
   `403 mfa_enrollment_required`. It ships off because whether every existing
   production admin holds a verified factor is not verifiable from a session
   that never signs in, and a default-on gate would lock the owner out of her
   own Admin Terminal. The residue is tracked as TPN-AUTH-003.

Also in that module: `generatePassword()` (20 chars, unambiguous alphabet,
rejection-sampled against `crypto.getRandomValues`) and `logAdminEvent()`
(best-effort `app_events` insert that never blocks the caller).

**`_shared/memberGuard.ts` — `requireActiveMember(req)`**: the same token +
live-row shape with **no role check and no MFA**. Rationale, in the file: any
active member may use AI features, so the live-row check is what stops a
deactivated member spending money, and demanding `aal2` for every AI call would
break ordinary flows.

**`_shared/rateLimit.ts` — `isRateLimited(...)`**: calls
`public.fn_rate_limit_hit(bucket, subject, limit, window_seconds)`, a **fixed**
window backed by `edge_rate_limits`, shared by every isolate and surviving
redeploys. Two properties are stated rather than discovered:

- The window is **fixed**, not sliding — up to 2× the limit can pass across a
  window edge. A sliding window needs per-hit rows; that trade was taken
  deliberately.
- It **fails OPEN**, with a loud `console.error`. *A limiter is an abuse
  control, not an authorization control, and authorization has already run
  above it — a database hiccup must not take every tenant's AI features
  offline.* Compare `operatorGuard`, which fails **closed**: an auth check that
  cannot verify has no such excuse. Both choices were made in the same session,
  on purpose.

Current users: `ai-proxy` (`AI_PROXY_RPM`, default 60, keyed on workspace),
`operator-ai-keys` and `operator-workspaces` (`OPERATOR_WRITE_RPM` 20 /
`OPERATOR_READ_RPM` 120, keyed on caller). `resolve-login` still uses its
original per-isolate in-memory bucket; the remaining functions have no limiter
(§17). (`provision-workspace` was the other per-isolate one and was deleted in
S43 — see §Onboarding.)

> **Corrected by F8 (2026-11-13), counted from the code:** 19 calls in 16 functions: `ai-files` four (`ai-files`,
> `ai-files-list`, and `ai-files-manage` twice), `ai-proxy`, the five `gateway-*`, the five `operator-*`, `resolve-login`
> (on the durable limiter since Track B B1), `storage-presign`, `storage-read-urls` and `storage-secret`. Three fail closed
> (`{ failOpen: false }`): `resolve-login`, `gateway-enrol` and `gateway-events`; the other sixteen calls fail open. Seven
> functions have no limiter: `admin-create-user`, `admin-reset-password`, `admin-set-active`, `admin-user-security`,
> `invite-member`, `issue-session` and `storage-gc`.

**Show-once credentials.** WILSON stores no password anywhere. GoTrue accepts a
plaintext password only to *set* it, so the create/reset response is the one
moment the plaintext exists outside GoTrue's hash. `CredentialsPopup.jsx` holds
it in component state only, has no backdrop-click / Escape / X dismissal, and
requires a second confirmation to close without copying. Admin-created users may
have **no real email** — one is synthesized as
`wilson.<workspace-prefix>.<username>@mail.petalstudios.co` purely to satisfy
GoTrue's shape requirement. Consequence: forgot-password is unavailable for
those accounts and an admin must reset instead; the response carries an
`email_synthesized` flag so the UI can say so.

**The shared plumbing (F8, wave 2, 2026-11-13).** Twenty of the 23 functions
share their caller checks, their sealed secrets, a company's bucket, their
raw-HTTP transport and their body reads; each is written once in `_shared/`.
F7's three joined them at the merge (F8 the second merger): `storage-gc`'s
drain loads its bucket with the shared loader and signs through one
presigner a run (OUTSTANDING F8-02), and `aiFilesUpstream.ts` names
`ServiceClient`, so the guards' client is the true type (F8-01). `ai-files`
keeps its two caller checks as they were, on purpose: the member guard,
then, once the body has arrived, a sweep's whole admin guard (GoTrue and the
row asked again), and a list's role read again after its two limiters. Each
second check is timed after the work it guards, so a demotion, deactivation
or sign-out meanwhile is met; reusing the first answers was tried at
`8a0bdb4f` and taken back (F8-03, open on purpose). What composes what:

| Module | What it holds | Who uses it |
|---|---|---|
| `adminGuard.ts` | `authenticate(req)` (the bearer sliced at 7 and never trimmed, one service client, GoTrue's `getUser`, the claims decoded lazily so each guard reads them where it always did); `liveMembership(admin, ws, user, { withRole })` (the row read's error handed back, unjudged); `hasVerifiedTotp(admin, userId)` (a failure is `ok: false`; `count` from the data either way; `verified` decided by `.some` and `count` by `.filter`, apart, as the guards and admin-user-security each decided them at `a71cd144`: review round 2); `serviceClient()` and `callerClient(req, { quiet })`; `reply`, `jsonResponse`; the types `ServiceClient` and `GuardClient` (one type since the second merger, F8-01) | the three guards; issue-session, resolve-login, admin-user-security; gateway-reach and gateway-ticket (`callerClient(req, { quiet: true })`, as they built it); storage-presign and storage-read-urls (`callerClient(req)`, no options, as before); `gatewayGuard.ts` (`serviceClient({ quiet: true })` and `jsonResponse`), and through it gateway-enrol, gateway-sync and gateway-events |
| `memberGuard.ts`, `operatorGuard.ts` | composed from the pieces above; each keeps its own rules: the member guard any active row and no MFA; the operator guard its three differences (no workspace in the context; the live `platform_operators` row the authority, a failed read 503; MFA hard, enrolment asked before the step-up) | as before |
| `envelopeCrypto.ts` (new) | `makeEnvelopeCrypto(spec)` and `makeVersionedEnvelopeCrypto(base, spec)`: AES-256-GCM, `base64(iv[12] ‖ ciphertext ‖ tag[16])`, the master key imported once per secret name and value per isolate | `aiKeyCrypto.ts`, `storageSecretCrypto.ts`, `gatewayKeyCrypto.ts`, each keeping its secret's name, its error class and words, its truncation line (12, 12 and 28 bytes), its AAD (the ticket keys' `gateway-signing-key:<ws>:<kid>`; none for the other two) and its versions (keyVersions.ts's for the two; none for the ticket keys) |
| `workspaceBucket.ts` (new) | `loadWorkspaceBucket(admin, ws, { requireByos, preflightCrypto })`: the configuration and the sealed secret read at once by the service role, after the guard, on the guard's workspace; the configuration's refusals answered as soon as it is read; seven coded refusals each caller words itself; `readWorkspaceBucketConfig` | storage-presign (`requireByos` for put and look), storage-read-urls (no mode check, a GET), storage-secret (the probe: no master-key preflight, as it never had one; `set`: the configuration only), storage-gc's drain (neither check, as it never had them; once a run; since the second merger, F8-02) |
| `gatewayReach.ts` | the transport (`withDeadline` with each caller's own words, the byte reader, the literal-address TLS exchange, the capped fetch-fallback read) and `checkPublicHost` | the reach check and `s3Reach.ts`; a host that is not a DNS name is `malformed` at the one and `local_name` at the other, as before (F8-04) |
| `gatewayWire.ts` | `readJsonLimited` (decodes as it reads; an optional third argument bounds the drain, `DRAIN_MAX_BYTES` when left out), `readBodyJson(req, cap)` (`json`, `not_json` or `too_large`), the caps, `TOO_LARGE`, `DRAIN_MAX_BYTES`, `PRE_AUTH_DRAIN_MAX_BYTES` (review round 2) | every function that reads a JSON body (gateway-enrol alone passes `PRE_AUTH_DRAIN_MAX_BYTES`); `readSmallJson` (aiFileStore.ts) is `readJsonLimited` plus the object check |
| `s3Presign.ts` | `presignS3Request` (unchanged, byte for byte) and `makeS3Presigner` (the signing key derived once per UTC day and region per request) | storage-read-urls' batch, storage-secret's probe and storage-gc's drain (one presigner a run, since the second merger); storage-presign signs one URL |
| `gatewaySigning.ts` | the opened ticket key kept per isolate: one entry a workspace, 256 at most (least recently used out), used only when the row just read names the same kid and ciphertext AND the master key is the same | gateway-ticket |

**The caps, each from what its real callers send** (the design round's
measurement of every caller in `src/`, re-read by review round 1; nothing in
`electron/` or `gateway/` calls these):

| Functions | Largest real body | Cap |
|---|---|---|
| admin-create-user, admin-reset-password, admin-set-active, admin-user-security, invite-member, operator-ai-keys, operator-models, operator-storage-plans, operator-workspaces, storage-presign, storage-secret | 1,610 bytes (operator-storage-plans with a 500-character note); storage-presign 1,047 (a 1,024-character path) | 16 KiB |
| resolve-login, issue-session | 254 bytes (`{ company }`, 80 characters); 55 | 4 KiB |
| ai-proxy | no bound in the client: pictures and PDFs go as file ids; text inline up to 262,144 characters a source, twenty sources, notes and lessons unbounded | 33 MiB: the provider's 32 MiB request ceiling plus 1 MiB |

Past its cap a body is answered `413 { error: 'too_large', detail: 'the
request is too large' }` where it was read. No more than the cap and one
chunk is ever held; the rest is read through and thrown away, undecoded, up
to `DRAIN_MAX_BYTES` (64 MiB), and only then is the stream cancelled.
🚨 **The read-through is load-bearing, not waste.** Measured on wilson-dev
(2026-11-13) with a reader that refused without reading on: storage-presign's
413 reached the caller for 20, 64 and 256 KiB bodies, but 1 MiB and 8 MiB
bodies got NO answer within 90 s (06:08-06:13 UTC), and ai-proxy's 34 and
40 MiB a platform 502 after ~39 s (05:55-05:57 UTC, the ladder before the
read-through): the hosted relay delivers an answer only once
the request body has been received. With the read-through (06:38 UTC): 1 MiB
and 8 MiB 413 in 0.4 and 1.1 s, resolve-login 1 MiB 413 in 0.6 s, ai-proxy
35 MiB 413 in 4.1 s. Past 64 MiB the platform answers for the function (a
70 MiB body: 504 after 168 s). gateway-enrol's read runs before any check,
before anyone is authenticated, so it drains only to
`PRE_AUTH_DRAIN_MAX_BYTES` (2 MiB; no gateway sends more than about 20 KiB,
its PEM at most 16 KiB) and is cut there, past which the platform answers for
it; its answer is unchanged (review round 2). resolve-login counts an
over-size body with its limiter first (a limited caller hears 429) and
answers 413 with its uniform miss `{ exists: false, email: null }`, after its
floor; an over-size company request too, by design: past the cap its body
is read as `{}`, so it is counted in the `:user` bucket and its 413 carries
no `v`; issue-session
answers 413 after the sign-in check and before the membership read. Measured
before F8 (04:45 UTC): the old ai-proxy read a 64 MiB body whole (200), so
the platform sets no limit of its own before the function.

**The caches, and why a rotation still works.** A master key is kept per
isolate under its secret's NAME, and used only while the environment still
holds the VALUE it was imported from: a new version is a new name, another
value under the same name is imported again, a removed secret is refused
before the cache is looked at, a failed import keeps nothing, a master handed
in by a caller is never kept, and the three modules share nothing. The opened
ticket key is kept only for the kid and ciphertext the database names on THIS
call (the database is read on every call), and only while the master key is
the same object the envelope cache hands back.

**The one side effect of starting ai-proxy's key read beside the limiter**
(F8 f): a call it then refuses (429, 413, 400) has now also read the company's
key row and, when there is one, opened it; nothing is written.

### 4.7 Storage buckets

| Bucket | Migration | Public | Cap | Path template |
|---|---|---|---|---|
| `user-avatars` | 0009 | **yes** (public read) | 2 MB, image mimes only | `{workspace_id}/{user_id}/{filename}` |
| `rabbit-files` | 0027, raised by **0057** | no (private) | **50 GiB**, any mime | `projects/{project_id}/{entity}/{entity_id}/{ts}-{filename}` |
| `rabbit-thumbnails` | 0053 | no (private) | **256 KB, `image/jpeg` only** | the same key as its source **plus `.jpg`** |

**A stored key stays where it was made (MO1, 0114).** A key has one row across every trash state (`files_storage_path_key_uidx`), and in a company's own bucket a body and its picture share one name (`files_s3_namespace_uidx`). From 0118 a key's prefix says where a file was created, not where it is now: group by `files.project_id`, never by the key. `rabbit_private` holds the helpers and is never exposed through the API. A project id is refused while any stored copy still sits under it with no project holding it, because the key alone authorises a manifest and a rate card.

🚨 **THE BUCKET CAP IS NOT THE CEILING THAT BINDS.** Supabase caps every bucket
at a PROJECT-LEVEL global limit set in the dashboard (Project Settings →
Storage), not in the database and not in any migration — "the global limit takes
precedence". A migration can raise `file_size_limit` to 50 GiB, pass every
post-condition, and change nothing until that dashboard figure is raised too, on
each project separately. Raised by hand on dev, staging and prod on 2026-08-10.
Nothing in SQL can observe it, so the only proof is a real large file.

⚠️ **A re-run of 0027 RESETS this cap to 50 MB.** 0027 sets the bucket with
`INSERT ... ON CONFLICT DO UPDATE SET file_size_limit`, so replaying it silently
undoes 0057. A re-run of 0027 must be followed by a re-run of 0057 (same class
as 0028→0031→0055).

`rabbit-thumbnails` exists because **a bucket has exactly one
`file_size_limit`** and `rabbit-files` had to accept multi-GB media once S42
raised its cap — a thumbnail cap and a media cap cannot coexist. Its key layout
is deliberately IDENTICAL to its source's so the first three path segments
match, which is what lets it carry the same eight policies with only
`bucket_id` changed. See §12.7b.

`user-avatars` INSERT requires the path's first folder to be the caller's
workspace and the second to be their own uid; SELECT is unconditional within
the bucket, matching the public-read intent. (That unconditional SELECT is a
tracked finding — TPN-CLOUD-004 — because the public anon key can therefore
enumerate avatar objects.)

`rabbit-files` policies all require the path to start `projects/` and the second
segment to resolve to a real project via `fn_try_uuid` — which fails **closed**
on a garbage segment, where `can_write_project(NULL)` alone would fail open.
INSERT additionally requires active membership and project write access.

🚨 **There are EIGHT of them, and they live in 0042 — not three or four, and not
in 0027.** Corrected 2026-08-08 (S39), because this paragraph and design §5d.1
both described the pre-0042 set and S39's own brief inherited the error:

- **Four base** (`rabbit_files_select` / `_insert` / `_update` / `_delete_own`),
  each carrying `NOT rabbit_money_segment((storage.foldername(name))[3])`.
- **Four money** (`rabbit_files_money_select` / `_insert` / `_update` /
  `_delete`), the same predicate asserted rather than negated, plus
  `can_access_project_money`.

Since **0088 (post-overhaul S4b)** the list the function holds is `INVOICES`,
`FINANCE` and **`LEGAL`**, any case — one function body, so these eight and
the eight `rabbit-thumbnails` policies (0053) moved together and none was
restated (0088's post-condition 8 re-counts all sixteen).

Since **0108 (M.O.T.H. Session 1)** the money gate itself carries the
privacy arm: `can_access_project_money` is 0037's body with
`passes_project_privacy(p_project)` between the workspace hop and the role
arm, so a manager SEAT on a private project the person cannot see opens no
budget, actual, version, expense, rate override or money / Legal object, and
the Legal gate's money leg follows. The creator and the workspace admins keep
it. Suite 111 proves it caller by caller; suite 95 probe 167 pins the body.

Since **0092 (post-overhaul S4d)** the eight MONEY policies on both buckets
are restated once more, with the lock unchanged and the audience split: the
gate is `(can_access_project_money(project) OR (rabbit_legal_segment(seg)
AND can_access_project_legal(project)))`. A LEGAL object opens for the Legal
audience — the money audience plus workspace managers — and an INVOICES or
FINANCE object for the money audience alone; the eight base policies still
negate the one list and were not touched. 0092's post-condition 5 pins all
eight money policies WHOLE and the eight base ones by shape.

Since **0115 (MO1)** the eight BASE policies on both buckets follow the file, not
the key. Wherever a key is **claimed** (`rabbit_private.storage_object_claimed`: a
`files` row in any trash state names it, an undrained purge-queue row naming a file,
or the purge certificate of a moved copy), the project that answers is the one the
row names, read **as the caller** (`storage_object_current_project`, an INVOKER), so
`files_select` decides: a trashed file, a hidden project or a money row the caller may
not see answers nothing, not even to an admin. An unclaimed key (a manifest, a rate
card, a bin's poster, a fresh upload) keeps the rule it had, its second segment. For a
picture a row names by `thumbnail_url`, only a name under the row's own project counts:
until 0114 a client could write any text there. A picture has one namer; the pre-flight
refuses two, and `file_key_admissible` refuses a new key whose picture another row names.
The money and bin-poster policies were not touched (their md5s are pinned, suite 115): a
money key's second segment is its project for ever, so a trashed invoice stays open to
whoever may restore it.

⚠️ **`rabbit_files_invoices_select` NO LONGER EXISTS.** 0038 created the
`rabbit_files_invoices_*` trio, 0039 rewrote them for case, and **0042 dropped
all three explicitly** and replaced them with the money four. Any document still
naming an `invoices` policy is describing a database that has not existed since
0042 — and porting that description to a new bucket ships it with no money gate
at all. **`supabaseProvider.js:19` is the line that had it right all along:**
*"the private bucket whose eight RLS policies (0042) are the money gate."*

⚠️ **And there IS an UPDATE policy — two, in fact.** This paragraph previously
said objects are immutable with no UPDATE arm; 0042 added `rabbit_files_update`
and `rabbit_files_money_update`, both with a `WITH CHECK` arm, because the
project manifest could otherwise only ever be written once (suite 53 probe 6).
`upsert: false` on ordinary uploads is an adapter choice, not a policy absence.

The single DELETE policy, `rabbit_files_delete_own`, is bounded to the
uploader's own objects **created within the last hour**. It exists for exactly
one flow: an upload whose `files` row insert was then refused, cleaning up after
itself. The unbounded version — caught in review — would have let any past
uploader destroy or silently replace live blobs, unaudited. All other blob
deletion goes through the GC function as `service_role`. Since 0115 it also says
`NOT storage_object_claimed`: a direct clean-up cannot remove a body a record names. It
is no limit on a project's writer, who can rename or overwrite one through the UPDATE
arm, as they always could. `rabbit_thumbnails_delete_own` has no such clause:
`moveReceipt` removes a picture it could not move while its row still names it.

### 4.8 Scheduled jobs (pg_cron, all three environments)

| Job | UTC | Sweeps | Retention |
|---|---|---|---|
| `wilson-purge-file-moves` | 04:41 | `file_moves` (MO1, 0113) | 30 days |
| `wilson-purge-clients` | 04:42 | Clients trashed by an admin (build 1, 0141); their projects keep the name as text | 30 days |
| `wilson-purge-edit-history` | 04:43 | `edit_history` | 90 days |
| `wilson-purge-assistant-pending` | 04:44 | Expired `assistant_pending` rows, the assistant's requests waiting for a yes (build 1, 0146) | at expiry |
| `wilson-purge-moth-history` | 04:45 | `moth_history` (MO1, 0119) | 90 days |
| `wilson-purge-soft-deleted` | 04:47 | Soft-deleted rows across 9 tables (projects, assets, tasks, phases, files, folders, comments, rate cards, milestones; folders since 0131), cascading each subtree. An office-server operation left past the retention is closed first, so it does not hold a row or a project for ever (0121) | 30 days |
| `wilson-purge-network-share-ops` | 04:50 | Settled `network_share_ops` (MO1, 0117) | 90 days |
| `wilson-purge-app-events` | 04:51 | `app_events` | 90 days |
| `wilson-sweep-s3-looks` | 04:53 | Looks at a move's new copy in a company's own bucket never spent by a commit (MO1, 0120): the copy and its picture go to `storage_gc_queue` as `orphan-scan`, unless a row names the key or the bucket has been repointed since | 1 day |
| `wilson-purge-otter-trash` | 04:55 | Trashed O.T.T.E.R. subjects then courses | 30 days |
| `wilson-purge-rate-limits` | 04:59 | `edge_rate_limits` windows | 1 day |

Each is guarded so a missing `pg_cron` never fails the migration (CI's local
stack has none).

One more job is not a purge: `wilson-assistant-tick` (0170), at minute 0 of every
hour, writes a single-use ticket and posts its id to the Edge Function
`assistant-tick`. It is scheduled only where both `pg_cron` and `pg_net` are
already installed (0170 installs neither), and it does nothing while the one-row
table `assistant_tick_address` is empty.

**Two streams deliberately have no purge job**, and this is a compliance
position, not an oversight:

- **`file_events`** — audit retention must be ≥ 1 year, and the `'purged'` rows
  *are* the deletion certificates (TPN-CONT-002).
- **`platform_audit`** — same reasoning, plus a `workspace.teardown`
  certificate must outlive the company it describes.

`auth_attempt_log` also has no purge job, but unlike the two above it carries no
stated retention rationale (§17).

`storage_gc_queue` is drained by an Edge Function on an admin's click, not by
cron — see §12.4 for why.

### 4.9 Migration ordering rules

Migrations apply in version order, so every normal path is safe. These rules
only matter if someone **replays a migration by hand**:

| If you re-run… | You must then re-run… | Because |
|---|---|---|
| `0141`, `0143`, `0145` **or** `0146` | `0148` | **(build 1)** 0148 restates `fn_projects_sales_fields_guard` (0141), `fn_projects_stage_deal_row` (0143), `personal_note_read_as_admin` (0145, its result as bytea) and `fn_slack_channel_links_guard` and `fn_next_steps_items_ok` (0146). A replay of one of those files puts its body back: a linked project's typed name could stick again, a removed deal would not come back with the stage, the admin's door would return text again (a failing cast or path names the page), the Slack guard would be a definer on INSERT alone, or an empty next step would pass. 0148's pre-flight accepts each body as its earlier file's or its own (by md5), so it runs again and puts the fixes back. 0145 itself makes the door with CREATE OR REPLACE, which refuses once 0148 has changed its result type: drop the door first, or replay 0148 alone. |
| `0108` | `0140`; and know that 0108 refuses once 0140 is in | **(build 1)** 0140 restates `edit_history_project_of` (0108's body word for word, plus one arm for the kinds that carry their own project_id). A replay of 0108 puts the resolver back without that arm: the new kinds' history rows answer no project, so admins alone read them. It narrows, never widens. 0140's pre-flight accepts the resolver as 0108's (`8dc788604c65acdf5263c72449c5d156`) or its own (`dfa33fd4477a26052d42dc997bf06b96`). 0108's own pre-flight counts fourteen tables on the recorder, so once 0140 has added six it refuses; and `edit_history_restamp()` (0108) knows the fourteen older kinds by name, so a run of it sets the new kinds' project to NULL (admins only). |
| `0137`, by hand, once 0141 is in | (nothing: do not) | **(build 1)** 0137's pre-flight refuses a clause that calls `has_active_membership` outside its fixed list, and its post-condition counts exactly 186 sub-select policies. 0141 to 0146 add 51 such policies (and 0162 one), so a by-hand re-run of 0137 refuses. A replay that re-creates one of 0137's 186 policies is put right by writing that one policy back in 0137's form by hand; suite 139's two counts (238 and 241) say whether every policy is in the sub-select form. |
| any file that re-creates one of the 186 policies 0137 restated, or the meter | `0137`, last, after the rows below | **(F7)** 0137 restates 186 policies with the membership call asked once per statement, and `workspace_petal_committed_bytes` with the meter's arms 1a and 1b. A replay that re-creates one of those policies puts the call back per row: the same answers, slower, until 0137 runs again. 0137's pre-flight accepts either form of each listed clause (its post-condition refuses, naming the policy, where a clause's text is not otherwise dev's: the rows below put the rest back first), and the meter as 0115's (`96b8fb43380056a2e9925fc28a09c458`) or its own (`67bd041258c73fecae5b4031357e42d2`). 🚨 **0115 refuses after 0137:** its pre-flight pins the meter and nine of the storage policies 0137 restated (`petal_bin_posters_*`, `rabbit_files_*` and `rabbit_thumbnails_*`: insert, update, delete_own), so MO1's row below for 0115 cannot be followed on a database where 0137 is applied. Putting 0115's bodies back to replay it is a reviewed statement of its own, rolled back first; none is written. |
| `0130` **or** `0131` | `0138`, after the rows below that name either | **(MO5)** 0138 restates `board_create` (0130's body) and `moth_move_folders` (0131's) without the refusal of a thing's own folder (an asset's, a scene's, a shot's). A replay of either puts that refusal back; 0138's pre-flight accepts 0130's and 0131's bodies by md5, so it runs again and takes it out. Suite 140's section B is what shows the difference (a board made in an asset's folder). |
| `0130` | `0134` **first**, then `0136` | **(MO4)** 0134 restates `boards_select` and `board_elements_select` from 0130's text with the projects hop (0107's rule, suite 110's S2). A replay of 0130 puts both back without it, and 0130's post-condition still passes (it counts two policies); suite 110 fails meanwhile. 0134's pre-flight accepts 0130's two policies or its own, by name and by their clauses. A replay of 0130 never takes 0132's sender away: it makes its do-nothing `board_announce` only where none is there. 0136 restates `board_read` from 0130's text with the board's `background` and `background_version`, pinned by md5: its pre-flight accepts 0130's (`7135d1c611e54603a14bfcb590305e1a`) or its own (`3042ffac01c8f09ba7c03607d2e25fc0`). A replay of 0130 puts `board_read` back without the two keys, so every window draws the dotted grid and offers no choice until 0136 runs again. **The order is 0134, then 0136:** 0136's pre-flight also asks for 0134's two reads, which the replay took back, and refuses until 0134 has run. |
| `0131` | `0135` | **(MO4)** 0135 restates `fn_files_folder_trash_guard` from 0131's body with one arm: a file whose batch's folder is deleted outright lets go of its batch. A replay of 0131 puts the guard back without it, and such a file is again listed nowhere and refused a restore until the purge takes it. 0135's pre-flight accepts 0131's md5 (`f9f87948091848ea6ea9c06f6d722b1a`) or its own (`82ff8938111483a85a9ef5c5dffb1370`). |
| `0041` | `0107`, then `0131` | **(MO4)** 0131 restates `folders_select` from 0041's with a folder in the trash left out. A replay of 0041 puts back the read without it: every folder in the trash is read by clients again, and reached by their UPDATE and DELETE (0131's guards still refuse a client's write of the trash columns, and a delete with a batch below). 0107's row below stands for 0041's write policies. |
| `0118` **or** `0121` | `0131`, where either could run | **(MO4)** 0131 restates `moth_trash_index` from 0118's body (a file that went with its folder is left out: the folder is the entry) and `purge_soft_deleted` from 0121's (a folder 30 days in the trash goes, after its files). Neither replay runs once 0131 is applied: each pre-flight pins `purge_soft_deleted` to a body older than 0131's. If either body is put back another way, re-run 0131, whose pre-flight accepts 0118's index (`5ed8abc3a87dc9ea4b5147efa71c619d`) and 0121's purge (`4f659fad4e1fd978f0cd220c6a628eb4`) or its own. Without it the trash lists each file of a batch on its own (and refuses its restore), and the purge never takes a folder. |
| `0126` | `0131` | **(MO4)** 0131 restates `_moth_target_eligible` from 0126's body: a folder in the trash is no target unless a definer asks. 0126 refuses once 0131 is applied (its pre-flight accepts 0125's gate or its own, `d698cc503481bb497557ff247b3aab72`; 0131's is `dfa3baaaf60ae20901b49fa75a65fef8`). Where 0126's gate is put back by hand (MO2's row below, after a replay of 0111 or 0121), re-run 0131 next: its pre-flight accepts that md5 or its own. |
| `0114` | `0115`, then `0133` | **(MO4)** 0133 restates `rekey_file_body` from 0114's body with a sticky on its board refused, so a sticky's words are saved only through `board_sticky_publish`, under its writer's turn. A replay of 0114 puts back the body without that arm (MO1's row below for 0115 stands). 0133's pre-flight accepts 0114's md5 (`96a2b17b088ab21e9158d930ecf2ac35`) or its own (`784be073aef07c326f7211efbb45de8a`). |
| `0124`, `0125` **or** `0128` | (nothing: each refuses) | **(MO3)** Each refuses once a later file has moved on, so none can be replayed after it: 0124's pre-flight once 0125 or 0126 has restated the gate or 0129 the record's projector; 0125's once 0126 has restated the gate (in the words "0124 must be applied first", which then mean the gate is neither 0124's nor its own); 0128's once 0129 has validated its checks. Replay one only on a database where the later file has not run. 0126, 0127 and 0129 are re-runnable over themselves. |
| `0017` | (nothing: 0125 refuses) | **(MO3)** 0125 restates 0017's note policies with the tiers and the trash and drops its `notes_delete` (a note goes to the trash; only the purge deletes). A replay of 0017 puts back the owner-only read and update with no trash filter, and `notes_delete`; 0125 then refuses (its pre-flight finds four policies where it left three, and the gate is no longer its own). Never replay 0017 once 0125 is applied; if it was, drop `notes_delete` and restate `notes_select`, `notes_insert` and `notes_update` from 0125 §3 by hand. |
| `0122` **or** `0123` | (nothing: each refuses once 0124 is applied) | **(MO3)** 0124 restates `_moth_target_eligible` (a set-aside phase or task is no target), `fn_moth_views_pin`, `moth_put_positions`, `moth_history_project` and `moth_history_projection_ok`, and 0125 and 0126 restate the gate again. **Both refuse after 0124**: 0122's pre-flight finds `_moth_target_eligible` neither 0121's nor its own, 0123's finds the views' pin not its own. Replay either only on a database where 0124 has not run, where MO2's rows below hold. |
| `0111` **or** `0121` | before 0124: `0121`, then `0122`; once 0124 is applied: never replay either | **(MO2)** 0122 restates `_moth_target_eligible` and `moth_can_write_target` from 0121's bodies with the seven item kinds, and its pre-flight accepts 0121's body or its own: after a replay of 0111 re-run 0121 first, then 0122. A replay of either drops the item arms (every item answers false, so Moth shows no item, keeps no item's place and writes none). 0123 needs 0122 (it refuses without `moth_project_items`), and its places ask the same gates. **(MO3)** Once 0124 is applied those re-runs end at 0122's gate, which knows no note or typed tag and has no set-aside arm, and 0124 to 0126, which restated it, refuse to run again. If 0111 or 0121 was replayed there, put back 0126's `_moth_target_eligible` (md5 `d698cc503481bb497557ff247b3aab72`) and 0125's `moth_can_write_target` (md5 `cebbff6f84c8827799022eea970afcbd`) by hand, from those files. |
| `0042`, `0053`, `0073` **or** `0114` | `0115` | **(MO1)** 0115 restates the eight base storage policies (0042, 0053), `workspace_petal_committed_bytes` (0073) and three of 0114's helpers (`storage_object_claimed`, `storage_object_current_project`, `file_key_admissible`). Re-running any of those without 0115 puts the key's prefix back in charge of every stored copy, or loses the moved-copies arm or the picture's arm, and 0115's pre-flight pins each by md5. |
| `0107` **or** `0110` | `0114` | **(MO1)** 0114 restates `fn_same_project_refs_guard` (0107) without its skip, and `fn_projects_owner_guard` (0110) with the id-tied arm. Re-running either without 0114 brings the skip back or loses the arm, and 0114's preflight pins both bodies by md5. |
| `0013`, `0084` **or** `0107` | `0110` | **(MO1)** 0110 restates `projects_insert` and `projects_delete` and the four write helpers (`can_write_project`, `can_comment_project`, `can_manage_project_roster` from 0013, `can_edit_shot_lists` from 0084) with the personal arm, and `projects_update` and `fn_projects_owner_guard` (0107) with the personal and id-reuse arms. A replay of any of them puts back a body that lets an admin write into someone's personal space, silently. 0110's pre-flight accepts 0107's guard (md5 `ab21a087…`) or its own (`b6b800f4448eb9723f4afab2e6d97ec0`), so it refuses once 0114 or 0117 have restated the guard: re-run 0107, then 0110, then those |
| `0016`, `0018`, `0098` **or** `0101` | `0109` | **(MO1)** 0109 restates the two project-topic `realtime.messages` policies (0016) with `project_topic_matches`, `fn_workspace_realtime_broadcast` (0018) with the side flags and `AUDIENCE`, `fn_realtime_broadcast` (0098) with each side to its own project's topic, and `fn_budget_versions_broadcast` (0101) with `project_topic`. A replay of any of them puts back a channel that carries private rows, silently. 🚨 **0098 refuses after 0109** (its pre-flight accepts only 0096's body or its own): a replay of 0098 needs 0096's body back first, then 0098, then 0109 (whose pre-flight accepts 0098's md5 or its own, `cb26163e64f063de4da39c4eb316de4b`) |
| `0012`, `0037`, `0061`, `0082`, `0088` **or** `0092` | `0108` | **(MO1)** 0108 restates `can_access_project_money` (0037) with the privacy arm, `fn_edit_history_capture` (0061) with both sides' projects and `captured_private`, `fn_edit_history_money_snapshot` (0092) with the move and gone lines, and `edit_history_select` (0012 / 0088 / 0092) with the project audience. A bare re-run of 0037 puts the money gate back without the privacy arm (a manager seat on a private project opens its money again); of 0061, the capture back without projects (new rows NULL: admins only, fails closed); of **0088 or 0092**, silently, the policy without the project arm and the snapshot without the move line, so every workspace manager reads every private project's history again. 🚨 **0092 is not re-runnable after 0108** (its post-condition 12 pins 0037's money body, post-condition 10 the old policy): the order that restores everything is 0037, then 0092, then 0108. Re-running 0108 also re-runs `edit_history_restamp()` (about 0.13 ms per history row while the table is locked); suite 111 fails meanwhile. |
| `0013`, `0020`, `0040`, `0041`, `0044`, `0061`, `0082` **or** `0092` | `0107` | **(MO1)** 0107 restates, from the bodies deployed on wilson-dev, the client write policies of tasks, assets, folders, scenes, shots, levels, experiences, comments, project_members and task_templates, `project_members_select`, `task_templates_select`, `files_update` / `files_delete`, `milestones_update` / `milestones_delete`, `task_deps_update`, `phase_deps_update` and `projects_update`, each with the private-project hop. A bare re-run of any of those files puts its policies back without the hop, so anyone with a private project's id can write into it again; suite 110's S2 probe fails meanwhile. |
| `0022` | `0025` **and** `0026` | 0022 recreates `fn_otter_cr_review`, `otter_courses_select`, the CR policies and `otter_course_index()` at their Session-10 definitions — and every 0022 post-condition still passes in that half-reverted state. |
| `0002` | `0029` | 0002 recreates `workspaces_write_operator` at its `FOR ALL` definition, re-opening the defect where an operator's ordinary browser session could `DELETE FROM workspaces`. |
| `0011` | `0030` | 0011's blanket `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public` re-widens `custom_access_token_hook`, and its `ALTER DEFAULT PRIVILEGES … GRANT EXECUTE ON FUNCTIONS` re-arms the same trap for every function a later migration creates. |
| `0011` | `0033` | **(S22)** 0011's `GRANT ALL ON ALL TABLES IN SCHEMA public TO anon` and its `ALTER DEFAULT PRIVILEGES … GRANT ALL ON TABLES` re-open the entire privilege spread 0033 closed — all 25 tables and the seven SECURITY DEFINER functions, plus the default that re-arms it for every table created afterwards. A bare re-run of 0011 silently undoes the whole sweep; every 0011 post-condition still passes, because 0011 has none about `anon`. |
| `0028` | `0031` | 0028 defines `platform_audit.action` as a closed 10-value CHECK. 0031 extends it with the five `model.*` actions, so a bare re-run of 0028 makes every `operator-models` audit write fail with a check violation — and `logPlatformEvent` reports that on the error channel rather than throwing, so the write that triggered it still returns 200. |
| `0028` **or** `0031` | `0055` | **(S41)** 0055 widens the same CHECK a second time, to 19 values, with the four `storage_plan.*` actions. **The rule now goes both ways**: a bare re-run of EITHER earlier file restores a list without them, and every `operator-storage-plans` audit write then fails the same silent way — 200 to the operator, no certificate written. 🚨 **0031's own post-condition does not notice**: it greps the constraint for `%model.approved%`, which a 0031 replay satisfies perfectly. Only 0055's post-condition checks for `storage_plan.set`. |
| `0012`, `0014`, `0027`, `0038`, `0042`, `0047`, `0053`, `0067`, `0073`, `0074`, `0078`, `0082`, `0083` **or** `0088` | `0092` | **(Post-overhaul S4d)** 0092 restates, from each one's latest body, everything that decides which AUDIENCE a Legal thing has: the four `files_*` policies (0038 / 0083 / 0088), the eight money storage policies on both buckets (0042 / 0053), `log_file_downloaded` (0047 / 0074 / 0083 / 0088), `reserve_upload_bytes` (0073 / 0078 / 0083 / 0088), `fn_trash_authz` (0014 / 0067 / 0082 / 0088), the edit-history snapshot trigger and function and `edit_history_select` (0012 / 0088), and `file_events_select` (0027 / 0074 / 0088). What a replay does meanwhile: **0042** also drops `LEGAL` from `rabbit_money_segment`, so every project member can read every Legal object and row (0088's own row above) — re-run 0088, then 0092; **0027 / 0038** also recreate the rabbit-files BASE storage policies with no LEGAL (or FINANCE) exclusion, so every member reads every Legal object — re-run 0042 and 0053 FIRST, then 0088, then 0092 (0088's post-condition 8 and 0092's post-condition 5 refuse meanwhile); **0038 / 0083** put the files policies back on the flag-only arm (a Legal row opens to every reader — 0088's row); **0012** strips BOTH arms off `edit_history_select`, so every workspace manager reads every invoice's history (money widens); **0027 / 0074** bring back ruling 22's `purged` exception WITHOUT 0088's LEGAL carve-out, so a member reads a deleted invoice's AND a deleted Legal file's record again (0027: every event of every invoice and Legal file; 0074 also puts `log_file_downloaded` back on the flag-only arm) — re-run 0074, 0088, then 0092; **0088** puts the files policies, the three definer bodies, `edit_history_select` and `file_events_select` back on the money gate — a workspace manager loses the Legal ROWS, history, events, reservations and trash (nothing opens to the wrong person) while keeping the Legal OBJECTS (0088 restates no storage policy), the snapshot trigger stops setting `is_legal` (fails closed), and a deleted INVOICE's record is every member's again while a deleted Legal file's stays hidden (0088's own arm); **0053** puts the eight thumbnail money policies back on the money gate alone. 0088 IS replayable after 0092: 0092 changes the signature of nothing 0088 defines (its Legal verdict is a function of its own, `edit_history_file_is_legal`). 0092 calls, and does not restate, `can_access_project_money` (0037) and `passes_project_privacy` (0082); post-condition 12 pins the money body to 0037's WHOLE and post-condition 1 the Legal body WHOLE. Re-run 0092 after any of them. **Since 0108 (MO1):** 0092 refuses after 0108 (0108 restates the money body and `edit_history_select`); re-run 0037 first, then 0092, then 0108 (0108's row). |
| `0012`, `0014`, `0016`, `0027`, `0038`, `0042`, `0047`, `0061`, `0067`, `0073`, `0074`, `0077`, `0078`, `0082` **or** `0083` | `0088` | **(Post-overhaul S4b)** 0088 restates, from each one's latest body, everything that decides who learns a Legal file or an invoice exists: `rabbit_money_segment` (0042 — a replay drops `LEGAL` from the list and every project member can read a Legal object through the base storage policies), the four `files_*` policies (0038/0083 — back to the flag-only arm, so a Legal row, which is not `is_financial`, opens to every reader), `log_file_downloaded` (0047/0074/0083), `fn_trash_authz` (0014/0067/0082 — a member trashes and restores an invoice by id again), `fn_realtime_broadcast` (0016/0061/0077 — money rows broadcast whole to every project reader again), `edit_history_select` (0012), `file_events_select` (0027/0074) and, since review round 1, `reserve_upload_bytes` (0073/0078/0083 — a member could reserve a Legal key and learn whether it exists). Each has a post-condition in 0088; re-run 0088 after any of them. **Since 0108 (MO1):** a re-run of 0088 puts back `edit_history_select` without 0092's Legal arm and 0108's project arm, and the snapshot without the move line; re-run 0092 (after 0037) and then 0108. |
| `0055` | `0056` | **(S41)** 0055 grants EXECUTE on `workspace_petal_bytes(uuid)` to `authenticated`; 0056 revokes it. That function takes an arbitrary workspace id and does **no** membership check by design, so a re-run of 0055 alone re-opens an RPC returning any company's storage total to any signed-in user. ⚠️ 0055 also creates `operator_storage_plan_summary()` with a column named `suspended` (the company's teardown state) sitting beside `status` (the plan's billing hold); 0056 renames it `company_deleted`. A 0055 replay restores the ambiguous name under a `DROP`-less `CREATE FUNCTION`, which fails loudly — that one is safe. |
| `0022` | `0100` | **(B1, 2026-10-27)** 0100 redefines `otter_subjects_select` as 0022's predicate plus ONE arm, `otter_has_accepted_subject_share(id)` (subject shares). A by-hand replay of 0022 puts the policy back without the arm: every linked subject silently stops being readable, every 0022 post-condition still passes, and 0100's own post-conditions are not re-run by a 0022 replay. Re-run 0100 after 0022 (and still 0025 and 0026, the first row). |

0027 and 0028 explicitly state that they overwrite nothing and carry no
ordering rule.

**The general lesson, learned the hard way:** *permissive RLS policies OR
together.* Adding a narrow policy alongside a broad `FOR ALL` one changes
nothing — the old policy must be **dropped**. This cost Session 15 a critical
finding that two independent passes caught.

---

## 5. The operator console (`/wilsonadmin`)

### 5.1 A second build target, not a page

`/wilsonadmin` is its own Vite entry: `admin.html` → `src/admin/mainAdmin.jsx`
→ `src/admin/OperatorApp.jsx`. It does not use `src/App.jsx`. It has no router,
no tools, no pet, and exactly two sections (Companies, Audit).

Selection is by **vite `--mode admin`**. `vite.config.js` is the function form,
and `rollupOptions.input` is a ternary on the mode:

```js
input: mode === 'admin' ? 'admin.html' : 'index.html'
```

The entry is gated rather than always listed because plain `npm run build`
feeds the Electron package — an unconditional second input would ship the
platform operator console inside the desktop installer.

| Script | Output |
|---|---|
| `build` | `dist/` — Electron. Emits **only** `index.html`. |
| `build:vercel` | `dist-vercel/wilson/` |
| `build:vercel:admin` | `dist-vercel/wilsonadmin/` |
| `build:admin` | `dist-web-admin/` |
| `dev:admin` | dev server with both entries |

`package.json`'s `build.files` packages `dist/**/*` only, and Electron's local
server serves `dist/` with an SPA fallback to `index.html`. **The desktop app
therefore has no code path that can reach the operator console** — it is not
blocked at runtime; it is simply never built into that artifact.

**A Vite naming quirk shapes the routing:** Vite names emitted HTML after its
input, not `index.html`. `dist-vercel/wilsonadmin/` contains `admin.html` and
no `index.html`, which is why `vercel.json` rewrites `/wilsonadmin*` to
`/wilsonadmin/admin.html` explicitly.

### 5.2 Session isolation is a key string, and nothing else

**This is the most important fact about the console, and the most fragile.**

`localStorage` is scoped per **origin**, not per path. On
`beta.petalstudios.co`, both bundles read the same store. The only thing
separating an operator session from an ordinary app session is that the two
bundles are compiled with different constants.

- `vite.config.js:47` defines `__WILSON_SURFACE__` as `'admin'` or `'app'` at
  build time — not a runtime branch, a different constant in each build.
- `src/cloud/auth/sessionStorage.js:39-40` picks the key:
  `wilson.operator.session` on the admin surface, `wilson.dev.session`
  otherwise. (The app key kept its historical name deliberately; renaming it
  would sign out every existing session for no gain.)
- `src/cloud/auth/supabaseClient.js:44` gives supabase-js distinct `storageKey`
  values — `sb-wilson-operator` vs `sb-wilson-app`. This is *not* the isolation
  mechanism (`persistSession: false` means the SDK writes no session itself),
  but it namespaces the navigator lock, PKCE verifier slot and JWKS cache so
  the two bundles don't collide.
- `sessionStorage.js:48-51` refuses the **Electron safeStorage bridge** on the
  admin surface entirely, because that bridge is a single unkeyed slot that
  would defeat the key split. Defence in depth — the admin entry is already
  excluded from the Electron build.

> **Invariant:** any future code that reads a session key without going through
> `sessionStorage.js` reintroduces the leak. There is no second mechanism to
> catch it.

### 5.3 The operator tier

`public.platform_operators` has existed since 0001 and the JWT has carried
`is_platform_operator` since then — but until Session 15 **nothing server-side
read either**. One client file did, and no policy or function. 0028 added
`public.is_platform_operator()` (SECURITY DEFINER, live-row) and
`_shared/operatorGuard.ts`.

**Sign-in is email + password + TOTP**, not username-first. An operator has no
company, so there is nothing for `resolve-login` to resolve against — that is
the definition of the tier. Wrong email and wrong password produce an identical
generic error. **Not-an-operator is not unified with it**: it is only reached
*after* a fully successful sign-in and renders as a distinct "Not a platform
operator" screen in `OperatorApp.jsx` — which, like the MFA stage before it,
inevitably discloses that the credentials were valid.

**`operatorGuard` differs from `adminGuard` in three deliberate ways:**

1. **No `workspaceId` in its context.** Every operator action names its target
   workspace in the request body instead.
2. **The JWT claim is not required.** Only the live `platform_operators` row
   gates access. The live row is strictly stronger, and requiring the claim
   would add a lockout mode if the Dashboard's access-token hook toggle were
   ever off.
3. **MFA is hard, both ways.** No verified factor → `403
   mfa_enrollment_required`. A failed factor lookup → `503 mfa_check_failed`.
   Both refuse. This is safe to be strict about where the company Admin
   Terminal cannot be: the surface is brand new so no existing workflow
   breaks, and it can delete a tenant.

**There is no grant-or-revoke-operator endpoint anywhere, on purpose.** A
repo-wide search finds writes to `platform_operators` in exactly three places:
a manual SQL runbook in `docs/OWED_AUDREY.md` §9B and two pgTAP fixtures. No
Edge Function, no component, no API module touches it. 0028 additionally
revokes INSERT/UPDATE/DELETE/TRUNCATE from `anon` and `authenticated`, and RLS
carries only SELECT policies — asserted by a migration post-condition.

**State this as a security property, not an omission.** The console can create
and destroy companies, so the one thing it must not be able to do is mint more
operators. Keeping the grant out of band means the highest privilege in the
system cannot be escalated from a web session *even by someone already holding
it*. The cost is one `INSERT` in the SQL editor when bootstrapping an
environment.

### 5.4 `operator-workspaces`

**MO1.** A teardown's collector now names a row's stored copy by `files.project_id`, because a key's prefix is where a
file was created and not where it is, and it keeps a reserved path of a project gone but tied to the company. A failed read stops
it (`scan_failed`), and a queue row naming no uuid goes to the refused list and stops nothing (`_shared/teardownCollect.ts`).

Actions: `list`, `create`, `rename`, `admin_contact`, `send_setup_link`,
`suspend`, `restore`, `teardown`.

- `list` — paged calls to `operator_workspace_summary()`, the **single**
  cross-tenant read in the system. Returns per-company member/active/admin
  counts, project and file counts, blob count, `has_ai_key` and `ai_key_hint` —
  including suspended companies, which the member-facing policy hides.
- `create` — creates the auth user, calls `provision_workspace_and_admin`, rolls
  the auth user back if provisioning fails, seeds `app_metadata.workspace_id`,
  certificates `workspace.created`, returns a show-once password.
- `rename` — name only; the slug is immutable by trigger.
- `suspend` / `restore` — set and clear `workspaces.deleted_at`, with
  `already_suspended` / `not_suspended` conflict guards.
- `admin_contact` (S43b, shipped by Track A bundle A1) — read-only. Returns
  the company's founding admin — the oldest active `app_role = 'admin'`
  membership by `created_at`, with the address read from the **auth** user —
  plus `deliverable` (false for a synthesized address: `@wilson.invalid` from
  `create`, or `wilson.<workspace8>.<local>@mail.petalstudios.co` from
  `admin-create-user`) and `suspended`. It exists because `send_setup_link`
  demands the address typed back and no other operator surface showed it:
  `operator_workspace_summary()` returns counts, and the create-time
  credentials dialog is show-once. Both actions read through ONE helper,
  `loadFoundingAdmin()`, so the address displayed and the address demanded
  cannot diverge; the helper throws on a failed lookup and both callers catch
  it as `admin_lookup_failed` (the R2 review found the read-only caller had
  not).
- `send_setup_link` (S43b) — emails the founding admin a **recovery** link
  (not an invite: the auth user already exists with `email_confirm: true`).
  Refuses, in this order, a suspended company (`already_suspended`), a
  synthesized address (`email_synthesized`) and a `confirm_email` that does
  not match the address on file (`email_mismatch`, compared
  case-insensitively); a failed send is surfaced as `send_failed` (502) and
  never certified. On success it certificates `workspace.invite_sent`
  (`WIL-7009`) with `context.sent_to` and `context.admin_username`. The
  recovery TEMPLATE decides where the link points (`{{ .SiteURL }}`), not the
  `redirectTo` hint. Limits: both actions share the operator **write** rate
  bucket (`OPERATOR_WRITE_RPM`, 20/min), so opening the field and sending
  spend two tokens; the console's Audit table shows the action, the message
  and the expanded `context`, not the `WIL-` code; and re-sending is allowed —
  nothing rate-limits a second link to the same company beyond that bucket.

**Teardown — the ORDER is the design.** Reading it in sequence is the only way
to understand why it cannot be simplified:

1. **Snapshot the workspace row first.** The name and slug are copied as text —
   that snapshot is what keeps the certificate meaningful after the row is gone.
2. **Require the slug typed back** (`confirm_slug`), else `400
   confirmation_mismatch`.
3. **Collect every `rabbit-files` path** from **three** sources: `files`,
   `storage_gc_queue`, and the **reserved objects** (S36). The first two are
   paged with `.range()` in 1000-row chunks — paging is not optional, since
   PostgREST caps un-ranged reads at `max_rows` (1000) **even for
   `service_role`**. The third is the same blind spot as the storage-gc defect
   with the sign reversed: `PROJECT.json` and `FINANCE/RATES.json` have no row,
   so a row-derived sweep could not see them and they **survived their own
   tenant's teardown permanently** — the money-gated rates mirror still sitting
   in the bucket after the company was certifiably destroyed, and unrecoverably
   so, because after the CASCADE nothing can attribute a project folder to a
   workspace. They are built from `reservedProjectObjectPaths()` over the
   project ids the sweep already proved this workspace owns, so they inherit
   its tenancy check, and deduped against the row-derived set.
   **Also in the collect step, since Track C / C2:** (3b) the **avatars** —
   `user-avatars/{workspace_id}/…` LISTED by prefix, because no row names an
   avatar object (`avatar_url` names the current one only) and the prefix is
   the tenancy proof (0009's INSERT policy pins it); bounded at 5000 objects,
   past which the scan stops and `avatars_truncated: true` says so. A listing
   that fails refuses the teardown like any other scan. And (3c) the **open
   upload reservations** — `sweep_open_uploads(workspace_id)` (0074) closes
   every open `upload_reservations` row of the tenant, expired or not
   (`completed` where the object landed, `abandoned` with a certificate
   otherwise), BEFORE the CASCADE would take both that table and the tenant's
   `file_events` away uncertified. The failure flag starts true and only an
   answer clears it: a database without 0074 reads
   `reservation_sweep_failed: true`, never 0/0. And (3d) the abandoned uploads
   are certified AT ONCE — one `WIL-7012` per 40 paths, before any blob is
   touched — because 3c commits its rows immediately and the CASCADE destroys
   `file_events` moments later. **What 3d certifies is the company's WHOLE
   `upload_abandoned` record**, read back from `file_events`: the reservations
   3c just closed, plus any the hourly sweep or a person's own failed upload
   had already certified, all of which the CASCADE is about to destroy. That
   read is also what makes a retried teardown safe — a run that died between
   3c and 3d left rows already closed, so a second attempt's sweep finds
   nothing open, but the records are still there to be read (`truncated: true`
   on the certificate if a company somehow had more than one page of them).
   Nothing is destroyed in 3d (the partials expire at 24 h in Supabase Storage,
   which nothing on the platform can see), so it is "certified abandoned",
   never "purged". ⚠️ **A certificate that cannot be WRITTEN is logged and the
   teardown continues** — `logPlatformEvent` reports an insert failure on
   supabase-js's error channel to `console.error` and never throws, which is
   deliberate (a destruction must not be half-done because its record failed)
   and true of every `WIL-70xx` here, not only this one.
4. **Refuse foreign paths.** Only paths shaped `projects/{project_id}/…` whose
   project id belongs to *this* workspace are accepted. `files.storage_path` is
   client-writable and the sweep runs as service_role, so a member could
   otherwise point a row at another tenant's key and have teardown delete it.
   Rejected paths produce a `blob.purged` refusal certificate, code `WIL-7008`.
5. **Delete blobs in batches of 100, certificate each batch** (`WIL-7006`,
   emitted in 40-path chunks because the audit `context` column has an
   8000-character CHECK). `blobs_removed` counts what the bucket's `remove()`
   actually returned, not the batch size — a certificate must never claim a
   destruction that did not happen.
6. **Delete the reserved objects in their own pass**, *after* step 5's
   certificates rather than before them — that block ends in an `await`, and
   putting a new way to throw ahead of the certificates for blobs already
   deleted would break the "written as we go" guarantee step 5 exists for.
   Counted apart (`reserved_candidates` / `reserved_removed` /
   `reserved_failed`): the inputs are two *candidates* per project, most of
   which will not exist, so folding them into `blobs_missing` would make the
   certificate read as a far larger failed purge than it was.
   **Then, since Track C / C2:** (6b) the **avatars**, in `user-avatars`, own
   pass, own counters (`avatars_found` / `_removed` / `_failed` /
   `_truncated`), certificate per 40 paths (`WIL-7006` with `avatars: true`),
   `avatars_removed` counted from `remove()`'s returned array like every other
   count here. (The abandoned uploads were certified back in 3d.)
7. **Delete the workspace row.** This fires the CASCADE.
8. **Drop the queue rows — *after* the cascade, not before.** The `files`
   CASCADE re-enqueues one `storage_gc_queue` row per file; clearing first
   would leave those undrainable.
9. **Write the final `workspace.teardown` certificate** (`WIL-7005`, severity
   critical) with found/removed/missing/failed/rejected counts, plus the
   reserved-object counts — and, since Track C / C2, the `avatars_*` counts,
   `reservations_abandoned` / `reservations_completed` /
   `reservation_sweep_failed`, and `thumbnails_note`, a sentence stating that
   `blobs_*` and `thumbnails_*` are ROW-DERIVED (an object whose row never
   landed is neither removed nor counted), so that limit is on the certificate
   itself and not only in §17.

The reason the collection must happen *first*: after the CASCADE there is no way
to discover which blobs belonged to the tenant, and `storage-gc`'s orphan scan
fails closed because the rows it resolves through are gone.

**Named limitation.** Teardown removes the tenant, not the people. A user whose
only membership was in that company keeps an `auth.users` row and can still
authenticate; they simply resolve to no workspace. Deleting those identities
would be a destructive act on accounts the operator did not create, and a user
may hold memberships in several companies — so it is out of scope by decision.
What is missing is the *reporting* (§17).

### 5.5 `operator-ai-keys` and the key crypto

Actions: `set` and `clear` only. **There is deliberately no `get`.**

`set` validates the key with a live 1-token call to Anthropic (model
`claude-haiku-4-5-20251001`, `max_tokens: 1`). Only a 401/403 from Anthropic
counts as invalid — a network error or any other status is "inconclusive" and
the key is stored anyway. It then encrypts and upserts, and certificates
`ai_key.set` (`WIL-7010`) carrying **only the hint**. `clear` deletes the row
and certificates `WIL-7011`.

`_shared/aiKeyCrypto.ts`: **AES-256-GCM** via WebCrypto, envelope
`base64(iv[12] ‖ ciphertext ‖ tag[16])`, a fresh random IV per record (so
re-saving the same key yields different ciphertext). The data-encryption key
comes from the Edge secret **`WILSON_AI_KEY_SECRET`**, which must decode to
exactly 32 bytes — a short or malformed value throws rather than being padded.
The console only ever sees `key_hint`, the last four characters.

**Why encrypt at all, when the table is already service-role-only with zero
policies?** Because the nightly `pg_dump` goes **off-platform** to Backblaze B2
with 90-day retention (§8). A plaintext column would copy every tenant's
Anthropic spending credential into a 90-day off-platform archive. The
ciphertext goes into the dump; the key that opens it does not.

**Why not Supabase Vault?** Vault exists on all three hosted projects and would
have been the conventional answer. It was rejected because CI's pgTAP job runs
`supabase start` on a local stack that cannot be run on the development machine
(no Docker), so a Vault dependency inside the migration chain could not be
verified before it either passed or broke every job at once. App-layer AES-GCM
keeps 0028 plain SQL and puts the crypto where an adversarial review can read
it.

> **Consequence to know:** rotating `WILSON_AI_KEY_SECRET` orphans every stored
> company key. The ciphertext becomes undecryptable, `ai-proxy` fails soft to
> the platform key, and the console still shows the old hint. There is a
> `key_version` column but no version-conditional key selection — rotation
> needs a re-encryption pass. Recorded in `docs/OWED_AUDREY.md` §9C.

### 5.6 The two sections

- **Companies** (`CompaniesSection.jsx`) — one table (Company / Slug / Members /
  Projects / Files / AI key) fed entirely by `operator-workspaces` `list`. The
  detail panel drives rename, suspend, restore, teardown, set-key and clear-key.
- **Audit** (`AuditSection.jsx`) — the one place the console reads the database
  **directly** with the operator's own client rather than through an Edge
  Function: the latest 200 `platform_audit` rows, gated purely by the
  `platform_audit_operator_read` RLS policy. Writes are impossible from here —
  the table has exactly one SELECT policy and all write privileges are revoked,
  with a migration post-condition that raises if that ever stops being true.

**The design rule this embodies:** the console reaches every other tenant fact
through service-role Edge Functions rather than widening RLS across tenants.
An operator has no cross-tenant reach today beyond `workspaces` and
`auth_attempt_log`; every other table gates on `current_workspace_id()`, and
the access-token hook refuses to mint a `workspace_id` the caller is not a
member of. The alternative — operator arms on a dozen policies — would put
every company's rows one policy bug away from each other. One crossing, one
guard.

---

## 6. Anthropic — the `ai-proxy` seam

**No Anthropic API key ever reaches a client, on either host.** This is
verifiable, not asserted: `x-api-key` and `ANTHROPIC_API_KEY` appear nowhere
under `src/` or `electron/`; the only `fetch` calls to `api.anthropic.com` are
server-side in `ai-proxy` and `operator-ai-keys`; and `src/App.jsx:227-234`
actively purges the two legacy `localStorage` key slots on every launch. There
is **no direct-to-Anthropic fallback anywhere** — a second code path is
precisely how the pre-proxy divergence bugs happened.

**The contract.** Clients `POST` to `{SUPABASE_URL}/functions/v1/ai-proxy`
through the single helper `callAI()` in `src/cloud/aiProxy.js`. Accepted body
fields: `model`, `max_tokens`, `messages`, `system`, `tools`, `betas`,
`thinking`, `output_config`, and `tool` — WILSON's own attribution tag
(≤40 chars), which is logged and **never forwarded upstream**. The upstream
body is a whitelist reconstruction, not a passthrough, so clients cannot
smuggle extra fields.

> **`thinking` and `output_config` were added in S19, and the whitelist is why
> they had to be.** Anything not on this list is dropped *silently* — no error,
> no log line. Before S19 those two were absent, so every call site's
> `thinking` was discarded on the way upstream and nobody could tell. That
> mattered once the Sonnet 4 retirement forced a move to a model that thinks by
> default, because thinking spends from the same `max_tokens` budget as the
> answer *and* from wall-clock. It also silently invalidated a probe's control
> case: two requests differing only by `thinking` were identical upstream.
>
> Both are shape-checked rather than passed through: `thinking` accepts only
> `{type:"disabled"}` and `{type:"adaptive"}` (plus `display:"summarized"`) —
> the removed `enabled` + `budget_tokens` form is dropped, because it 400s on
> current models — and `output_config` accepts only a valid `effort` level.
>
> **Adding a field to a call site is not enough; it must be added here too.**

**Auth**: `requireActiveMember` — token claims plus a live `workspace_members`
re-check. A deactivated member gets `403 forbidden` even with an unexpired
token, because this is a *spend* endpoint and the row check is what stops them
spending money.

**The key seam**: look up `workspace_ai_keys` for the caller's workspace →
decrypt → on any failure fall through to the platform `ANTHROPIC_API_KEY`. *A
tenant key is a billing preference, not an authorization boundary.* If neither
exists, the function returns **`501 ai_not_configured`** — deliberately 501 and
not 503, because every client retry loop treats 429/503/529 as transient and a
503 would burn roughly 21 seconds of pointless retries before the honest
message surfaced.

**Streaming transport.** The proxy always sets `stream: true` upstream,
regardless of what the client asked for. Supabase Edge Functions must emit a
response within **150 s**; O.T.T.E.R. generations regularly run longer, so a
synchronous proxy would occasionally 504 and lose an entire generation. With
SSE the first byte is immediate, the response deadline never bites, and the
400 s wall clock governs instead. `src/cloud/anthropicStream.js` reassembles
the stream client-side into the classic non-streaming message object, so
O.T.T.E.R.'s single `callAnthropicAPI` wrapper changed internally and none of
its six call sites did. (Since F6 the wrapper lives in
`src/tools/otter_v0.3.1/otterAI.js`, and the Validator calls it too.)

**The in-stream error trap** — worth internalising, because it generalises:
Anthropic can return HTTP 200 and then emit an SSE `error` event mid-generation
and still close the stream *normally*. There is no non-2xx status to key off.
Both sides trap it: the proxy's usage sniffer sets a flag so telemetry logs
`WIL-6002` (failed) rather than `WIL-6001`, and the client reassembler throws
with a status mapped from the Anthropic error type. **Anything that logs
"completed" on stream close must sniff for in-stream errors.**

**Rate limiting**: the durable limiter, bucket `ai-proxy`, subject = workspace
id, window 60 s, limit `AI_PROXY_RPM` (default 60), fail-open (§4.6).

**Usage telemetry**: fire-and-forget inserts into `app_events` via
`EdgeRuntime.waitUntil`, never blocking the response. `WIL-6001` on success,
`WIL-6002` on failure, with `context` carrying `model`, `tool`, `input_tokens`,
`output_tokens`, `stop_reason` and **`key_source`** (`workspace` | `platform`).
Token counts are sniffed out of the SSE itself. Today these rows are read
through the Admin Terminal's generic Logs section, which renders `context` as
JSON — there is no purpose-built spend dashboard yet (§17).

**Model ids live in exactly one file: `src/lib/aiModels.js`.** (Before S19 they
were string literals at 28 call sites, and 17 of those named
`claude-sonnet-4-20250514` — retired by Anthropic on 2026-06-15, which took
most of WILSON's AI down for 47 days without anyone being able to see why.)

Every call site now asks the registry:

```js
const data = await callAI({ model: modelFor('dog.fullDeck'), ...tuningFor('dog.fullDeck'), … })
```

| Piece | What it is |
|---|---|
| `REGISTRY` | All 28 call sites. Each has a stable `key`, a user-facing `label`/`hint`, and a `tier`. **The key is a persistence contract** — settings are stored against it, so renaming one discards whatever was configured. |
| `BUILTIN` | The floor: `REASONING` → `claude-sonnet-5`, `FAST` → `claude-haiku-4-5-20251001`. |
| `resolveModel()` | Cascade: user → workspace → platform → built-in. A retired or malformed configured model **falls back and returns a warning**, which `ModelWarningBanner` shows (decision D6 — never a silent substitution). |
| `tuningFor()` | Optional per-function `thinking`/`effort`. Only `dog.fullDeck` sets one, and only because it was measured against a hard limit (below). |
| `RETIRED` | Known-dead ids with their dates, so a stale setting recovers with no network round trip. |

**`noHardcodedModels.test.js` fails the build** on a raw `claude-` literal
anywhere in `src/` outside the registry, on a `modelFor()` key that is not in
`REGISTRY`, on a bad `MODEL_KEYS` entry, or if `operator-ai-keys`'
`VALIDATION_MODEL` is ever retired. That test is the reason a retirement cannot
hide again; swapping the string only fixed the day.

**`dog.fullDeck` carries `effort: 'medium'`, and it is load-bearing.** ai-proxy
streams through an Edge Function with a **~150s deadline**, and a call that
overruns loses its stream rather than degrading. Measured S19, same prompt and
16384 budget: unset ran **137.9s / 15194 tokens**, `medium` ran **69.1s / 7642**.
The unset case was both close to the deadline and one long deck from triggering
the continuation loop and paying that four times over. See the REGISTRY entry
for the full four-variant table.

Users can override the model per function in D.O.G.'s prompts tab — the picker
sits directly above the prompt it applies to, because the prompt and the model
are one decision. Choices persist via `userModelPrefs` (localStorage, the
`user` tier) and apply to the next generation without a reload. S20 replaces
that with operator-curated catalogue + workspace/platform tiers.

Retry
policy is deliberately inconsistent by caller — O.T.T.E.R.'s shared wrapper
retries 3× on `429/503/529`/overload text with `[3000, 6000, 12000] ms` delays;
RABBIT's intake retries 3× with linear backoff; the Validator and D.O.G. do
not retry at all (D.O.G.'s only resilience is a max-tokens *continuation* loop,
which is a different mechanism).

---

## 7. GitHub

The repository `pretty-aud/wilson` is **public**. Note the layout: the **git
root is one level above `WILSON/`**, so `.github/workflows/` is a sibling of
the app directory, not inside it.

### 7.1 `rls.yml` — CI

Triggers: push to `feat/**`; pull request to `main` or `feat/**`. Deliberately
not push-to-`main`, where branch protection makes it redundant.

| Job | What it runs | What it proves |
|---|---|---|
| **pgTAP** | A per-table coverage gate, then `supabase start` (excluding realtime, storage-api, imgproxy, edge-runtime, studio, mailpit) and `supabase test db` | Every RLS-allowlisted table has a dedicated suite, and every suite passes against a **fresh** Postgres with all migrations applied from `0000` in order — not just against an already-migrated project |
| **issue-session smoke** | `scripts/probes/issue-session.sh` against real `wilson-dev` | That ES256 tokens validate in-function. The local stack issues HS256, so **only a hosted probe can catch this regression** |
| **Vitest** | `npm test` | Renderer pure-function modules; no secrets |
| **Playwright auth** | `npx playwright test` against `wilson-dev` | The auth, invite and reset flows end to end |
| **Edge Functions type check** | `deno check --no-config` over every `supabase/functions/*/index.ts` with Deno 2.1.4 (the Deno inside `supabase/edge-runtime` v1.77.1, which the pinned CLI 2.119.0 runs), compared with the baseline `KNOWN` in the step (F1) | That every function's names and imports resolve and that no type error is added beyond the 28 counted ones, on every push. Nothing else type-checks a function: a deploy bundles without a check, so REV-01's unimported `PAGE` reached the beta as a bare 500. The job does not gate a deploy, which runs from a checkout |

The coverage gate runs **before** Postgres boots and fails fast; its allowlist
currently names **39 tables** (counted from `rls.yml`, 2026-08-04 — it read
"30" for several sessions after the list had grown). On failure the pgTAP job
re-runs **38 named suites** through raw `psql` so the actual SQL error and
SQLSTATE surface as GitHub annotations instead of being hidden behind
pg_prove's TAP summary.

🚨 **Both lists are hardcoded and BOTH must be extended when a table is
added.** The allowlist failing is loud; the replay list failing is **silent** —
S17 recorded suites 33–38 failing invisibly for exactly that reason, with the
annotation cheerfully reporting "replay produced no ERROR lines" for every
file it did replay.

**The type check's baseline (F1).** Its first run found 28 errors besides
REV-01's six, in ten files (seven functions and the three shared guards),
none of which throw (`docs/OUTSTANDING.md` F1-01). `KNOWN` lists them as
file, code and count: a count above its line fails the job, and so does a
count below it, so **the commit that fixes one lowers or deletes its line**.
The counts move with any module in the graph, so a session that touches
anything under `supabase/functions/` has `KNOWN` in its list, and at a merge
`KNOWN` is what the merge commit's own run reads. Each new error is a public
annotation at its first line; the known ones are one warning, which carries
Deno's own count; when the module graph fails before any check (esm.sh
refusing an import) the annotation says that and nothing is compared. To
move Deno, move it with the CLI's pin and read this job first. **Since F8
(2026-11-13) `KNOWN` holds one line, `ai-files/index.ts TS2739 1`** (F7's
file). Of the other 27, the shared client type (the guards' client typed as
`GuardClient`) cleared 25, storage-gc's 17 among them, and two one-line casts
the last two, `admin-user-security`'s and `operator-ai-keys`' TS2352 (CI's run
on `18d73eea`: "1 known errors in 1 groups … deno counted 1"; OUTSTANDING
F1-01, F8-01).

**The two install changes (F12, 2026-11-18; desktop-build C5).** Only the env
and the install steps of the Vitest and Playwright jobs changed.

- Both jobs set `ELECTRON_SKIP_BINARY_DOWNLOAD: '1'` at job level, so `npm ci`
  no longer fetches Electron's binary (about 100 MB), which neither job starts:
  `node_modules/electron/install.js` exits at once when it is set. Vitest
  reads the desktop's files as modules or as text and never loads `main.cjs`
  or `preload.cjs` as a module; the lock harness is plain Node; Playwright
  starts the Vite dev server and the web build's preview. **A step added to
  either job that runs `electron` must take the line out.**
- The Playwright job keeps Playwright's browsers between the runs of one
  branch. The key is the installed `playwright-core` version, the
  distribution and the processor, with no restore-keys; its first word names
  what "Install Chromium" installs and must change with that line. On a miss
  the install step does what it always did and the folder is saved once it
  has exited 0. On a hit the same command installs the system packages (they
  are not cached) and downloads nothing. A cache belongs to its branch, so a
  branch's first run misses; and on a session's branch (`po/**`), which is
  pushed once, nothing is saved.
- Measured on the branch's one run (`44439790489`): `npm ci` 20 s in the
  Vitest job and 16 s in the Playwright job, against 16 to 24 s in the three
  runs before. No saving shows there, because the lockfile changed and so that
  run's npm cache was cold. "Install Chromium" took 95 s on its miss (26, 27
  and once 566 s before). The first hit, run `44445385225` on the integration
  branch: the cache restored in 3 s and nothing was saved, and "Install
  Chromium" still took 432 s. The slow part of that step is the system
  packages, which a hit installs as a miss does, so the cache saves only the
  browser download, which is small (`docs/OUTSTANDING.md` F12-08).

Repository secrets consumed (names only): `DEV_SUPABASE_URL`,
`DEV_SUPABASE_ANON_KEY`, `DEV_PROBE_USERNAME`, `DEV_PROBE_PASSWORD`. The
hosted jobs self-skip when any is missing, so fork PRs do not fail.

### 7.2 `backups.yml` — nightly database backups

Runs at **08:15 UTC** plus manual dispatch, in a `postgres:17` container so the
client major matches the hosted server. Dumps **prod** and **staging** with
`pg_dump -Fc --no-owner | gzip`, uploads to B2 via the S3-compatible API, then
re-lists the object and fails the job if it is absent. Secrets (names only):
`BACKUP_PROD_DB_URL`, `BACKUP_STAGING_DB_URL`, `B2_S3_ENDPOINT`, `B2_KEY_ID`,
`B2_APP_KEY`, `B2_BACKUP_BUCKET`.

> **The rule that makes this file work at all:** GitHub fires `schedule`
> workflows **exclusively from the default branch**, and only shows the
> `workflow_dispatch` button for workflows present there. This file therefore
> lives on `main`, not on the feature branch. When it was first committed to
> `feat/multi-user-v1` only, the nightly job had two independent reasons never
> to execute and the missing secrets were merely the visible one. **Any future
> scheduled workflow must live on the default branch or it is decoration.**
> (`rls.yml` is unaffected: `push` and `pull_request` run from the branch where
> the event happened.)

### 7.3 The npm-10 lockfile rule

CI's `npm ci` rejects a lockfile written by npm 11. If the lockfile must be
regenerated, do it with `npx npm@10 install --package-lock-only`. Vercel, which
runs npm 11, sidesteps this by using `npm install` instead (§3.2).

### 7.4 There is no release pipeline

Only `rls.yml` and `backups.yml` exist. `npm run dist` is a local, manual
command that builds the installer; publishing it is by hand too (the feed is
a `generic` provider, for which electron-builder has no uploader, so the
`dist:publish` script uploaded nothing and F12 removed it, 2026-11-18;
`docs/PRODUCTION_RUNBOOK.md` has the steps) — there is no reviewed workflow
building or publishing the artifact that `electron-updater` distributes (§17).

---

## 8. Backblaze B2

One vendor, two jobs, chosen because it is S3-compatible and works with
`electron-updater`:

1. **Nightly `pg_dump` archives** — `db/{env}/wilson-{env}-{timestamp}.dump.gz`
   for prod and staging. SSE-B2 and Object Lock are on; the lifecycle window is
   **90 days**.
2. **The auto-update installer feed** at `https://updates.petalstudios.co/wilson`.

**B2 never holds customer content.** Database dumps and installers only. This
is a locked decision, and the thing that makes a database-only backup
*sufficient* is the storage model: `files` rows carry a `storage_provider` and a
**relative** `storage_path`, so a database restore plus a reconnected storage
provider resolves. Project files live in the company's own storage and are the
company's backup responsibility; WILSON keeps only the metadata that points at
them.

**Why B2 exists at all, given Supabase Pro already includes daily backups.**
Supabase's own backups have 7-day retention and live on the same platform. The
B2 copy is **off-platform** (a suspended account, billing lapse or compromise
takes the database *and* its platform backups together) and **long-retention**
(7 days catches "we broke something Tuesday"; it does not catch corruption
noticed a month later). A compressed dump is single-digit megabytes, so a year
of dailies across both environments sits inside B2's free tier.

---

## 9. Resend

Transactional email over SMTP, domain `mail.petalstudios.co`, DNS at
Squarespace. Templates are uploaded to all three Supabase projects.

| Mail | Trigger | Lands on |
|---|---|---|
| Invite | `invite-member` | `{SITE_URL}/#/recovery` → `ResetPasswordWizard`, which sets the password, signs the user out, and returns them to a real login |
| Recovery | `ForgotPasswordWizard` → `resetPasswordForEmail` | Same wizard |
| Email change | Supabase Auth | Standard |

The invite template substitutes `SiteURL`, `TokenHash`, and the metadata
`company_name`, `inviter_name` and `username`; the copy states 24-hour link
validity. A newly-invited member's `workspace_members` row is created with
`onboarded_at` null, which is what makes `NewUserWelcome` appear on first
sign-in.

**The link is a `token_hash`, not a `ConfirmationURL` (S18, §6 #73).**
`{{ .ConfirmationURL }}` is a bare `GET /auth/v1/verify?token=…`, so
*following it is the redemption* — and on staging both of the first two real
invites were confirmed 12.0 s and 16.7 s after being sent, by something that
was not the recipient. The templates now carry `{{ .TokenHash }}` to
`{SiteURL}/#/recovery?token_hash=…&type=invite|recovery`; the wizard parks on
a button and calls `verifyOtp({ token_hash, type })` only on the click, so a
GET spends nothing. Both older fragment shapes are still parsed, for links
minted before the change.

`SiteURL` rather than `RedirectTo`: `RedirectTo` is whatever the client asked
for, and the desktop app runs on `http://127.0.0.1:<dynamic port>`, which is
useless in an email. Parsing is in `src/cloud/auth/recoveryLink.js`.

`email_change.html` still uses `ConfirmationURL` — the flow is unreachable
(email is read-only in `ProfileSection`), so it renders no mail. Move it to
`TokenHash` **before** building email change (§6 #75).

> **`supabase config push` is deliberately NOT used** for the
> `site_url` / `additional_redirect_urls` settings. It pushes the whole local
> `[auth]` block, and the local `config.toml` sets `smtp.enabled = false` —
> which would disable hosted Resend email. Those values are changed in the
> Dashboard.

---

## 10. Sentry

| | Renderer | Electron main |
|---|---|---|
| Module | `src/cloud/sentry.js` | `electron/sentry.cjs` |
| Init | `initSentry()` from `src/main.jsx`, fire-and-forget | `initMainSentry()` from `main.cjs:20`, after `loadEnv` so the DSN exists |
| SDK | `@sentry/electron/renderer`, dynamically imported, degrades if absent | `@sentry/electron/main`, same |
| Env var names | `VITE_SENTRY_DSN`, `VITE_SENTRY_ENVIRONMENT`, `VITE_SENTRY_RELEASE` | same names via `process.env` |
| Disabled when | DSN unset, or contains the literal `REPLACE-ME` | same |
| Sampling | `tracesSampleRate` 0.1 in production, 1.0 otherwise | same |
| PII | **`sendDefaultPii: false`** — TPN requires explicit opt-in for anything that could carry customer content | same |

`src/cloud/errorCodes.js` is the other entry point: `reportAppEvent` forwards
`error` and `critical` severities to Sentry as exceptions, and is the same path
the update checker uses for `WIL-5001` / `WIL-5002`.

Sentry is currently the **only** external log sink, and it is errors-only — it
is not a security log and there is no aggregation or alerting anywhere (§16).

---

## 11. electron-updater

- **Channel**: NSIS via electron-builder (`npm run dist`), one-click,
  per-user, `deleteAppDataOnUninstall: false`.
- **Feed**: a `generic` provider pointed at the B2 URL compiled into
  `package.json`, overridable at runtime by **`WILSON_UPDATE_URL`** read from
  the packaged app's `{userData}/env.json`, so an operator can repoint without
  a rebuild.
- **Behaviour**: `autoDownload = false`, `autoInstallOnAppQuit = true` — the
  renderer owns the decision.
- **The login-time flow**: `checkForUpdates()` fires on every sign-in. If an
  update is available *and* its version is not the one stored under
  `localStorage['wilson.update.skipped-version']`, `UpdatePrompt` renders after
  onboarding and MFA-enrolment gates clear. The user picks **Update now**
  (download → progress → Restart & install) or **Skip this version**. Settings
  → General also has a manual check.
- **Status channel**: `wilson:update-status` carries
  `checking | available | not-available | downloading | downloaded | error |
  unsupported | disabled`.
- **A build with no `app-update.yml` degrades**: `npm run package`'s
  unpacked build carries none (measured on Windows, F12, 2026-11-18;
  electron-builder writes the file only with the installer). The updater
  degrades rather than throwing —
  a missing `electron-updater` module reports `unsupported / module-missing`,
  and an error mentioning `app-update.yml` reports
  `unsupported / no-app-update-yml`. Unpackaged runs report
  `disabled / dev` and never even require the module. Electron Forge and its
  Squirrel maker, the other build that had no such file, were removed by F12:
  electron-builder is the one packager, and **NSIS is the only auto-updatable
  artifact.**

*Known posture note:* `WILSON_UPDATE_URL` comes from an operator-writable,
unsigned `env.json` and is passed to the generic provider with no scheme or
host validation (tracked in `TPN_AUDIT`).

---

## 12. Company storage providers and the file lifecycle

### 12.1 The three providers

Locked decision: v1.0 supports local / local-server, Supabase Storage, and
read-only Google Drive. S3-compatible providers (AWS, Hetzner) come post-1.0
through one adapter. The database enum is
`storage_provider ∈ ('supabase','google_drive','local_server')` — "local" and
"local server" are one provider presented as a single card in Settings.

**🚨 There are TWO provider vocabularies and they are different axes (S36,
migration 0050). Do not merge them.**

| | Column | Values | Says |
|---|---|---|---|
| Configuration | `workspace_storage.provider` | `petal`, `network`, `s3` | what the workspace **chose** |
| Fact | `files.storage_provider` | `supabase`, `google_drive`, `local_server`, `s3` | where **this body** actually is |

⚠️ **Corrected by P1 (2026-10-28): this table and the paragraph above it
omitted `s3`.** S37 shipped the S3-compatible provider and 0051 added `s3` to
both vocabularies (the CHECK and the enum); the "post-1.0" in the locked
decision above is history.

They cannot be one list, because a **financial file is `supabase` whatever the
workspace chose** (§12.1a). The mapping between them is
`fileProviderFor()` in `src/tools/rabbit_v0.1.0/storage/index.js`, and
`storageRegistry.test.js` pins the configuration list against migration 0050's
CHECK by reading the migration as text — the client vocabulary and the schema
have one definition, checked mechanically rather than by comment.

`workspace_storage.mode` is a **third, separate** axis: which storage is
ACTIVE (`central` = Petal cloud, `byos` = the customer's own). Mode is what
every consumer already gates on — `App.jsx` pushes a root only when mode is
`byos`, and `fn_project_folder_root_guard` (0049) refuses a project folder
unless mode is `byos`. That is why `provider` is bound to mode in one
direction only (`mode <> 'byos' OR provider <> 'petal'`): a workspace on Petal
cloud may still carry `provider = 'network'` and a `root_path`, which is
0048's **retyping rule** — the NAS is remembered, and inert, until byos is
re-selected.

**`network_share` is a provider too, and holds no body (MO1, migration 0117).** A row with
`storage_provider = 'network_share'` holds a locator: `nas:` and a path relative to the
company's drive, with forward slashes. Three CHECKs keep the provider and the namespace
together, so `nas:` means this provider and no other. The file itself stays on the company's
server and never reaches the cloud; the desktop is its file manager (§12.7). It applies only
where `workspace_storage` is `byos`, `network`, `unc` (`_network_share_drive`), and the drive
path has to agree at every call: a walk from a desktop on another drive reads `drive_changed`.

### 12.1a Adding a storage provider

A provider is **FIVE functions, never an adapter fork**:
`put(key, body, opts)` / `get(key)` / `del(key)` / `exists(key)` / `describe()`
— the last for the configuration-time reachability probe, and required at
registration like the rest (`REQUIRED` in `storage/index.js`). ⚠️ **This
paragraph said "four functions, plus describe()" until S37, and the shorthand
propagated into the session briefs as a four-function contract.** The registry
is `src/tools/rabbit_v0.1.0/storage/`; `registerStorageProvider()` refuses an
implementation missing any of them, specifically so the `googleDriveAdapter`
shape — **57 `readOnly('…')` stubs** (re-measured 2026-08-08; the figure is
exact) across its own ~68 methods, a v0.1 relic predating workspaces, RLS, the
folder tree and the manifest — cannot arrive by the back door. It is the shape
to avoid, not to finish.

Adding one (S37 = S3-compatible ✅, S38 = Google Drive) means, in ONE session:
1. a registry entry implementing all five functions;
2. `'<provider>'` added to `workspace_storage_provider_chk` — **never ahead of
   the adapter**, because a configurable provider that resolves nowhere is
   precisely the failure the registry exists to prevent (0050 shipped
   `petal`/`network` only, and suites 60/61 assert the not-yet-built values
   are still REFUSED — inverting that probe in the same commit as the adapter
   is the deliberate tripwire, not a test failure).
   🚨 **Widen it by EXPLICIT `DROP CONSTRAINT IF EXISTS` + `ADD`, never a
   wrapped re-ADD.** Every `ADD CONSTRAINT` here is wrapped in `EXCEPTION WHEN
   duplicate_object`, so re-adding an existing name is a SILENT NO-OP: the
   migration reports success and changes nothing. Measured S36, applied S37.
   Add a post-condition that reads `pg_get_constraintdef` back and RAISEs if
   the new value is absent — "applied cleanly and changed nothing" is
   otherwise indistinguishable from success;
3. that provider's OWN required-direction config arm if it needs config
   (0050's `provider_config_chk` PERMITS a config, it does not REQUIRE one —
   `provider='s3'` with a NULL config was legal until 0051 added the arm), named
   so it sorts alphabetically AFTER every constraint whose message a suite
   asserts;
4. one entry in `NEW_BODY_GOES_TO`, and a `files.storage_provider` enum value
   if the body lands somewhere new. 🚨 **`ALTER TYPE … ADD VALUE` cannot USE
   the new value in the same transaction** — which also means the pre-apply
   pgTAP shim cannot run a suite that inserts rows with it. Apply to dev
   first, then run the suites, then run breakers as explicit `DROP`/replace.

🚨 **Nothing already supported may be narrowed.** Audrey, 2026-08-07:
*"nas, gdrive, AWS s3 buckets, etc are all going to be options … dont remove
other options."* Suite 60 re-runs S34's NAS refusals under
`provider = 'network'` for exactly this reason.

🚨 **Money-gated files NEVER leave Supabase**, whatever the workspace chose.
`INVOICES/`, `FINANCE/` and — since 0088 — `LEGAL/` are manager-only because
the storage path's third segment says so and Postgres enforces it
(`public.rabbit_money_segment`, 0042). Drive has opaque ids and its own sharing model; S3 has bucket policies
— neither binds to a WILSON project role, so moving invoices to either
re-opens the hole 0038 shipped and 0039 closed, somewhere RLS cannot see it.
Enforced in **two** places: `fileProviderFor()` pins the client at the same
branch that picks the `INVOICES` segment (so the row and the path cannot
disagree), and `files_money_provider_chk` (0050) refuses the same rows in the
database on **both** axes — the `is_financial` flag and the reserved path
segment — for any caller that bypasses the client.

| Provider | `storage_path` means | Read | Write | Web |
|---|---|---|---|---|
| `local_server` | A bare disk filename, **relative to whatever the project's files directory resolves to right now** — not portable on its own | Express download route → `sendFile` | The body streamed to `PUT …/files-stream` → a temp file renamed into place (`electron/projectFileStream.cjs`, the one upload route since F12 removed the base64 JSON POST) | ✗ |
| `supabase` | The full object key inside the private `rabbit-files` bucket | `storage.download(path)` | `storage.upload(path, file, {upsert:false})` | ✓ |
| `s3` (S37) | The **row-shaped** key (`projects/{id}/…`) — the workspace's bucket **prefix is deliberately NOT stored**: `files_money_provider_chk` reads the third segment, and a prefix edit must not orphan keys. The presign function prepends the prefix at resolution | presigned GET, direct to the customer's bucket; for DISPLAY (thumbnails, the preview, the player) a batch of GETs from `storage-read-urls` (P1, §12.7b) | presigned PUT, direct (`storage-presign` is the authorisation boundary; the secret never reaches any client) | ✓ |
| `google_drive` | **Not a path** — the Drive file's opaque id | `files/{id}?alt=media` | Every write throws `readOnly()` | ✗ |

`local_server` resolution order: the project's `files_dir` override if set
**and still present on disk** → `{project_folder}/{slug}_FILES` → an internal
fallback under `rabbit-data/projects/{id}/files`.

⚠️ **Corrected in S26 — this paragraph used to say none of `files_dir` /
`folder_root` / `folder_slug` were database columns.** Two of the three now
are. 0041 added **`folder_slug`** (the folder tree's anchor, so a project can
be renamed without moving its folder) and **`folder_root`** (the absolute
directory). **S35 made `folder_root` a governed write on both backends**: the
two Change buttons (`pickAndSetProjectFolder`, ProjectSummaryView) are gated
by `canSetProjectFolder`, the local routes and `rabbit:ensure-project-folder`
refuse anything `folderRootRefusal` (main.cjs) rejects, the cloud write —
silently stripped by the adapter allowlist until S35 — now lands and is
guarded by `fn_project_folder_root_guard` (0049): workspace admin/manager
only, strictly inside the workspace drive. **`files_dir` is still
bundle-only, deliberately**: its only writer is the relink flow, and
`relinkScan`/`relinkApply` are `local_server` ONLY, so a cloud column would
be written by nothing. It arrives with relink, if relink ever comes to cloud.

### 12.2 Relink — find, preview, **apply**

Modelled on ShotGrid/Blender: point WILSON at the new folder and it re-finds the
moved files itself. `local_server` only, but the matcher is written
provider-agnostically and unit-tested in isolation
(`components/relinkMatcher.js`, pure).

**Three rungs, in order; each rung only sees what the rungs above left
unclaimed:**

1. **`exact`** — basename equals the old path's basename (case-folded).
   Duplicate disk names tiebreak on size, else become `ambiguous`.
2. **`strong`** — sanitized display name **and** size match. Run as a full pass
   before rung 3, so a size-mismatched row cannot steal a candidate that a
   later row would match strongly.
3. **`name`** — sanitized name only. Zero hits → `unmatched`; more than one →
   `ambiguous`.

Routes: `POST …/files/relink-scan` and `POST …/files/relink-apply`. Both refuse
(403) any folder the user did not pick through the OS dialog, and every path
they touch goes through the containment resolver (§3.1).

**`files_dir` is the base-change semantic.** Applying a relink against a new
folder makes that folder the project's files home — **for future uploads too**,
not just the relinked rows. Four guards surround this:

- The dialog **discloses it before the write**.
- Files & Storage surfaces the override with a Reset control.
- A **409** refuses the change if the currently-recorded home exists but is
  merely *offline* (unplugged drive, dropped share) — better to ask the user to
  reconnect than to silently strand files at the true home.
- A second **409** refuses if the change would strand any file that currently
  resolves under the old directory but not the new one.

Every relink writes a `relinked` event, including a base-folder change itself.

### 12.3 `file_events` — the lifecycle stream

Vocabulary (a CHECK constraint, not a convention): `uploaded`, `downloaded`
(0047), `moved`, `relinked`, `trashed`, `restored`, `purged`, and
`upload_abandoned` (0073). Cloud path changes emit `moved`; local relink emits
`relinked`. `upload_abandoned` is written **only** by
`sweep_abandoned_uploads()` (§12.4): a resumable upload whose
`upload_reservations` row expired unreleased with no object landed. Its
`file_id` is a SURROGATE — the fragment never had a `files` row — so the
per-file audit drawer never shows one; the workspace takeout and the
`WIL-3003` cleanup counts do. 0057 added the term without a writer and 0058
withdrew it; suite 66 probe 27 now asserts the term and the writer land
together.

**Since 0116 (MO1) the vocabulary is thirteen terms**, in one widening: 0093's
`viewed_remote`, and `catalogued`, `moved_out`, `moved_in`, `refiled`. Nothing
writes the four until 0117 and 0118. A project change writes `moved_out` under
the old project and `moved_in` under the new one, with no paths and `details`
`{}`, each classified from both sides, so neither side learns the other's
locator; `moved` is a locator change within one project. A person's folder change
within a project writes `refiled` with both folder ids; a foreign key emptying a
file's folder writes nothing, told by the folder it left being gone (an AFTER
trigger under a foreign key's action fires at `pg_trigger_depth()` 1, so depth
cannot tell it). An insert under this project's own catalogue check writes
`catalogued`; that check's rows do not go on the project's channel either. An
office-server row's certificate adds `details.body`: `company server bin`, or
`left on the company server`.

Written by `trg_files_lifecycle` → `fn_file_events_capture()` (SECURITY
DEFINER) — and, since 0073, by `sweep_abandoned_uploads()` (SECURITY DEFINER)
for `upload_abandoned` only, joined in 0074 (Track C / C2) by
`abandon_upload_reservation()` (the client's failure path: a resumable upload
that FAILED with an error the server answered is certified at once, with the
client's reason in `details.reason`) and `sweep_open_uploads()` (teardown: every
open reservation of the tenant, `details.closed_by = 'teardown'`), both for
`upload_abandoned` only; nothing else writes the table. INSERT → `uploaded`; UPDATE → `trashed`/`restored` on the
`deleted_at` transition and/or `moved` on a `storage_path` change (one UPDATE
can emit both); DELETE → `purged` with a JSONB snapshot whose `mime_type` is
truncated to 256 characters, specifically so a client-writable oversized value
can never trip the `details` CHECK and void the certificate.

Read policy: project readers **plus** a workspace-admin arm, so proof of
deletion stays readable after the project itself is gone — **and, since 0074
(Track C / C2, Audrey's ruling 22), a money arm.** Every row carries
`is_financial`, snapshotted at capture by ONE definition,
`file_event_is_financial()`: the `files` row's `is_financial` flag OR a
row-shaped key under a money segment (`INVOICES/`, `FINANCE/`, `LEGAL/` —
0042's `rabbit_money_segment`, widened by 0088). A non-money reader sees a
flagged row **only when `event = 'purged'`** (deletion records stay visible to
everyone who could read the project); every other event of an invoice — upload,
move, trash, restore, download — is for workspace admins and project managers
(`can_access_project_money`, 0037). **A Legal file's `purged` certificate is
the exception (0088):** it names the file, so a certificate whose `old_path`
was under `LEGAL/` is hidden from non-money readers too — put to Audrey in the
S4b hand-off, reversible by deleting that one arm. One policy, every arm restated (a replay of
0027 would drop the money arm; 0074's post-condition 3 is the tripwire).
**Since 0092 (post-overhaul S4d, Audrey's Legal 1, 2026-10-09: "keep legal
docs and invoices hidden from members and reviewers. admins and managers
should have the ability to see it") the `purged` exception is GONE for both
kinds.** A financial row — its deletion certificate included — is read by a
workspace admin, the project's managers (`can_access_project_money`) or, when
either path is a Legal key (`file_event_is_legal`), the Legal audience
(`can_access_project_legal`: workspace managers without a seat as well).
Ruling 22 is narrowed; a member or reviewer reads no event of an invoice or
a Legal file at all. The hourly sweep's `upload_abandoned` certificate for a
LEGAL key follows the same arm. 0092's post-condition 11 pins the policy
whole and refuses any `purged` arm; suites 95 §I, 90 (probe 79) and 78
(probe 21) probe every reader for both kinds.
Limit: the flag is a snapshot — a file that becomes financial LATER keeps its
earlier events unflagged (§17). Suite 78 pins it; 33 pins the rest. There are
no FKs on `file_id` / `project_id` — deliberately, so the certificate outlives
its subject. Append-only is enforced three ways: zero write policies, revoked
grants, and migration post-conditions.

**A file's log from a project's private time (0116, her ruling of 2026-11-05,
"Keep them hidden (Recommended)").** Every row carries `captured_private`, set
by `trg_file_events_private` for every writer, whatever the writer says; DEFAULT
true, so anything past the trigger fails closed. `file_events_select` gains the
arm `edit_history` has since 0108: such a row is read only by a workspace admin
or the project's creator, even after the project is opened. Rows already written
were stamped once, by the run that added the column (`file_events_restamp`,
revoked from every role but its owner): closed when the project is gone, when the
row is older than its project, or when it is older than `edit_history` keeps (90
days, so a flip after it may be gone: her second ruling that day, the same
answer); else the project's live value when its visibility never changed in what
is kept; else walked back through `edit_history_value_at`. Never run it again by
hand: it would close rows stamped open once they pass 90 days. Suite 78 proves it
caller by caller, and suite 95 pins the policy whole.

**The `purged` rows are deletion certificates** (TPN-CONT-002). That is why the
local twin, `bundle.fileEvents`, trims to 2000 events by dropping everything
*except* `purged` rows — the deletion record is the one entry that must outlive
churn.

**A check's rows write `catalogued` (MO1, migrations 0116 and 0117).** Rows written under
`'check:' || project` log `catalogued`, not `uploaded`, because nobody uploaded anything: the
walk found a file that was already there. An add through the desktop's route, under
`'op:' || id`, stays `uploaded`. A walk that finds 5,000 files writes 5,000 of them, one each.

### 12.4 Blob garbage collection

**MO1.** The drain takes `pending` and `failed` rows, in that order, because 0115 keeps a failed row's key claimed until it is
really gone. A company's bucket that has stopped answering is asked once in a run, so what follows the drain still runs.

**F7 (wave 2, 2026-11-13): the drain's guard is asked per slice, not per row.** The page of up to 500 queue rows is taken
in slices of 50; for each slice the guard reads `files` once per column (`storage_path` for a body, `thumbnail_url` for a
picture, both for a company bucket's row), chunked by what the request carries (about two chunks a column for a slice of
typical keys), and the slice is acted on before the next is read, so "nothing names this" is at most one slice old
(0115's claim holds a queued key against a new row meanwhile). The read has **no provider filter**: both indexes on those
columns are partial on the provider, and no filter is proved for every provider (nothing stops a `google_drive` row from
naming a bucket key: OUTSTANDING F7-09), so each read is a scan of `files`. Measured in the tests (round 2): a full page of
500 rows, 250 bodies and their 250 pictures with typical keys, is **20 reads of `files` when nothing is named and 40 when
everything is** (a chunk that names anything takes one more read, the empty page that ends it), where the per-row guard
made 500. **A list of keys is sent quoted and escaped** (`.filter(col, 'in', …)`): postgrest-js's `.in()` escapes neither
`"` nor `\`, and PostgREST reads a list only to its first closing `)`, so in the batched code before round 1's fix one key
holding `")` blinded every key after it in its chunk, which would then have read "nothing names this" and been deleted
(round 1's security finding, fixed before the function was deployed). Only a plain key (`[A-Za-z0-9._/-]`) is listed; any
other is asked alone by `.eq()`, as the drain asked every key before. The chunker counts each value as it goes on the
wire, quoted, form-encoded, and its comma as the 3 characters `%2C`. A failed read, whatever its error's shape, or an
answer that is not a list, fails its rows `failed`; pages go by id until one comes back empty, whatever `max_rows` is; if
only a chunk's confirming page fails, a path an earlier page already found named stays named (kept, as the per-row read
kept it) and the rest fail.

**The orphan scan's lookups (F7, round 2).** `referencedPaths` takes the same quoted lists and `.eq()` for a key that is
not plain (its keys come from storage listings, which cannot hold `"` or `\`, so it was not exposed; it takes the fix all
the same), and since round 2 the same paging by id to an empty page: unpaged, a `max_rows` below a chunk's matches left
the rest unseen, and those objects were removed while a row still named them (older than F7; shown red in the tests with
`max_rows` 3). The twin question (`rowNamesTwin`) fails closed on an answer that is not a list. Both keep the provider
filter (`supabase`, `s3`, `local_server`) **on purpose**: without it the twin question's LIKE is a scan of `files` for
every old object, which puts the 150 s deadline at risk. So a `google_drive` row naming a `rabbit-files` key does not keep
it from the orphan scan, though the drain's guard asks every provider (a `network_share` row cannot name one: 0117's
CHECKs); OUTSTANDING F7-09. The stamps, `remove()` with `certify()`, and the orphan scan's per-folder reads stay one per
row (OUTSTANDING F7-04). `src/cloud/edgeSweeps.test.js` drives the drain and the orphan scan against an in-memory
supabase-js that builds and parses lists as the two really do and answers at most `max_rows` rows, and holds each list
as sent within about 6,000 characters; planted mistakes (a provider filter, a dropped chunk or page, an unordered page, a failed
read taken as empty, one slice for the whole page) turn its cases red.

`trg_files_gc_enqueue` fires `AFTER DELETE ON files WHEN storage_provider =
'supabase'` and inserts a `storage_gc_queue` row. The `storage-gc` Edge
Function (adminGuard, workspace-scoped) then does four jobs:

1. **Queue drain** — up to 500 pending rows, re-checking that no `files` row
   (live *or* trashed) still references the path before removing it, so a
   restorable file's blob is never destroyed.
2. **Orphan scan** — walks `rabbit-files/projects/*` under a run-wide budget of
   5000 objects, batching reference lookups, deleting only unreferenced objects
   older than 24 hours, and failing **closed** on tenancy: a project folder
   whose `projects` row is gone is touched only if a `file_events` row still
   ties it to this workspace.
3. **Avatar sweep** — walks `user-avatars/{workspace_id}/*` with paged member
   reads (max_rows applies to service_role too — the unpaged version deleted
   *current* avatars past the cap), removing anything that is not a member's
   current `avatar_url` and older than 24 hours.
4. **Abandoned-upload certification (0073, Track C)** — calls
   `sweep_abandoned_uploads(workspace_id)`: every `upload_reservations` row
   past its 24 h expiry that was never released is closed as `completed` (its
   object landed, or a `files` row names the path) or `abandoned` (one
   `file_events` `upload_abandoned` row, TPN-CONT-017). The counts land on the
   certificate as `reservations_abandoned` / `reservations_completed`, and
   `reservation_sweep_failed: true` says the sweep did not run to completion
   — the RPC is missing (a database without 0073), it raised, or the run died
   before step 4: the flag STARTS true and is cleared only when the RPC
   answers, so the `WIL-3004` failure certificate, which carries the same
   counts, can never claim a sweep that never ran (review round 1) — rather
   than letting 0/0 claim one. It
   destroys nothing (the partial is reaped by Supabase's own 24 h TUS expiry,
   which nothing here can see), so TS-1.5's dual-authorisation argument does
   not bind it and the same function also runs **hourly under pg_cron**
   (`wilson-sweep-abandoned-uploads`, `39 * * * *`) across all workspaces; the
   per-workspace call here is so an admin's cleanup click certifies now rather
   than within the hour.

🚨 **A row is not the only thing that makes an object wanted — the RESERVED
rule (S36).** R.A.B.B.I.T. writes two objects straight to the bucket with **no
`files` row, on purpose**: `projects/<id>/PROJECT.json` (S26) and
`projects/<id>/FINANCE/RATES.json` (S27). Jobs 1 and 2 both decide by asking a
row, so both classified them as garbage. **Measured 2026-08-07: the orphan scan
would have deleted the manifest and the rates mirror of every project on its
next run** — the rates file being the money-gated one, i.e. exactly the figures
`can_access_project_money` exists to withhold. It had not bitten only because
this function is admin-invoked rather than a cron and had not been clicked
since manifests started being written.

Both jobs now consult `isReservedProjectObject()` — **one definition, in
`supabase/functions/_shared/reservedObjects.ts`**, because 0042's lesson is
that a reserved path with a second definition is how these break silently. The
predicate is anchored to the exact path shape and matches **case-insensitively,
because `rabbit_money_segment()` does**: a GC recognising only one casing would
delete an object RLS still treats as money-gated. The queue drain is guarded
too rather than trusting the orphan scan to be the only route — `storage_path`
is client-writable, so a member can point a row of their own at the rates file
and hard-delete it to enqueue the real object for disposal. Preserved objects
are counted in `skipped_reserved`, so a `WIL-3003` line shows the guard fired.
Pinned by `src/tools/rabbit_v0.1.0/storageGcReserved.test.js` (29 assertions,
including all three call sites and nine breakers).

**S3 queue rows drain by signed DELETE (S37).** 0051 widened the enqueue
trigger — a purged `s3` row lands in the queue with `provider='s3'` and the
marker bucket `byo-s3` — and the drain resolves the workspace's CURRENT
`provider_config` + secret and issues a SigV4 DELETE against the customer's
bucket (`queue_s3_drained` in the WIL-3003 counts is the evidence the branch
fired). Two deliberate asymmetries: S3's DELETE is idempotent-success, so
`deleted` there means "certifiably absent now" rather than distinguishing
already-gone; and the **orphan scan stays Supabase-only** — WILSON does not
enumerate customer buckets, so a stranded s3 upload whose row never landed
is the uploader's compensation delete's job, then the customer's own
lifecycle rules.

**It is admin-invoked, not a cron job**, for two reasons: TPN TS-1.5 wants dual
authorization on destruction and a human clicking a stated confirm *is* the
second factor; and a GitHub Actions cron would hit the default-branch trap
(§7.2). Every run emits queue-row terminal statuses plus one `app_events` line
(`WIL-3003` success / `WIL-3004` failure).

### 12.5 CSV export and workspace takeout

One writer, `src/lib/csvExport.js`, with three safety properties: a UTF-8 BOM
and CRLF endings so Excel opens it correctly; RFC 4180 quoting; and a
**formula-injection guard** that prefixes any string beginning `=`, `+`, `@` or
`-` (and which is not a plain number) with an apostrophe, so a crafted project
name cannot execute in a spreadsheet.

**Per-page exports** — team roster, rate card, and project tasks. Each follows
one rule: *it exports exactly what the viewer sees*, same rows (filters, sort,
liveness) and same columns. The wage column cannot leak through an export if
the screen is not showing it. The project tasks file (R1, 2026-10-27) is the
table's columns in the view's order and with the table's names — an item
column per kind the project uses, the Bid — then Notes and Created, which it
always carried; Status and Priority in the table's words, the row's defaults
where none is stored (`handleExportCsv`).

**Workspace takeout** (admin-only, in the Admin Terminal → Company): one CSV per
table across 19 tables plus a `manifest.json`, zipped. It is built from **the
requesting admin's own RLS-scoped reads — never a DEFINER sweep** — so it can
only ever contain what that admin already reads. Paginated at 1000 rows with a
200 000-row backstop recorded in the manifest as `truncated` rather than
silently dropped.

**Excluded, with reasons stated in both the UI and the manifest:**

- **O.T.T.E.R. content** — courses may encode internal practice a company does
  not want leaving, *and* personal courses are private even from admins, so a
  takeout that swept them in would become an admin backdoor into exactly the
  content the visibility model makes unreadable. (The per-user
  `/api/export-all` stays: exporting *your own* courses is fine.)
- **Notes** — owner-only personal content with no admin bypass.
- `storage_gc_queue` — service-role plumbing, not company data.
- **File blobs** — metadata only; blobs live in the company's storage provider.

---

### 12.6 The folder tree (S26, migration 0041)

Audrey, 2026-08-03: R.A.B.B.I.T. is also a project file manager, and the tree
must reflect in **whichever storage backend the company selected**.

**`public.folders` is the source of truth and the storage path is DERIVED from
it** (Audrey's decision, 2026-08-04, settled). Supabase Storage has no real
folders — it is object storage with path prefixes, so an *empty* folder cannot
exist as an object, and "toggling a category off must never delete the folders"
requires a folder that outlives its contents.

```
<project folder>            kind='root',     path=''
├── ASSETS/                 kind='category', path='ASSETS'
│   └── Hero-Ship/          kind='entity',   path='ASSETS/Hero-Ship'
├── SCENES/   SHOTS/        revealed by projects.scenes_enabled
├── LEVELS/                 revealed by projects.levels_enabled
├── EXPERIENCES/            revealed by projects.experiences_enabled
└── INVOICES/               always
```

- **`path` is relative to the project folder**, so the same string works on
  every backend: disk resolves it against `folder_root`, Supabase against
  `projects/<id>/` in `rabbit-files`.
- **`path` is computed CLIENT-side** in `folderPaths.js`, never in Postgres —
  Local Server is a JSON bundle with no Postgres in it, so a generated column
  would exist on one backend only. Same reasoning S25 applied to entity names.
- **Five nullable entity FKs**, not a polymorphic `(type, id)` pair: a
  polymorphic id cannot be a foreign key, so nothing would stop a folder
  pointing at a deleted scene.
- **`folders` uses `can_write_project`, NOT the money gate.** A team member has
  to be able to create an asset, and an asset that cannot get a folder has not
  really been created. The INVOICES *folder row* is visible to any project
  reader — a folder is a name, not a payment; the invoice FILES inside stay
  manager-only at both layers (0038/0039).
- **A rename MOVES the folder.** The `label` column exists so a future session
  can switch to a stable slug without a migration, but today the slug follows
  the name — which is what `electron/main.cjs` already did for assets, so no
  existing local project changed behaviour.
- 🚨 **`<slug>_DATABASES` is NOT in the tree and must never be.** On `main`
  that was the DATASTORE, not a files folder. `electron/main.cjs` still creates
  it for existing local projects; nothing extends it.
- 🚨 **`fileSlugify` and the category list exist in TWO copies** — the renderer
  and `electron/main.cjs`, which cannot import from the renderer bundle.
  `folderParity.test.js` reads that file as text and fails when they diverge,
  covering both planners as well as the slug function.

**`PROJECT.json`** sits at the project root: a generated MIRROR of the
project's settings, the database staying authoritative. Written debounced on
every settings change; read only for portability, recovery and handoff. It
**excludes per-member rate overrides** — those are manager-only while the
manifest's path is readable by any project member. See §17.

**2026-10-06, post-overhaul S4c (Audrey, 2026-10-05: "shot folders should be
in the scene folders … since inheritably shots have to be a part of a
scene").** A shot's folder is `SCENES/<scene>/<shot>`, inside its scene's row
(`parent_id` the scene's folder). `entityFolderPath('shot', shot, scene)` /
`planEntityFolder(project, 'shot', shot, scene)` take the scene — the planner
stays pure; each backend finds the scene row its own way — and
`electron/main.cjs` carries the same line for line (`folderParity.test.js`).
SHOTS is `lazy` in both category lists: never planned for a project, made only
for a shot with no scene (`shots.scene_id` is nullable), which keeps
`SHOTS/<shot>`. An EXISTING folder row keeps its parent on a rename, on every
backend: only the one-time re-filing moves a shot folder into its scene. On
the cloud a shot's objects sit inside its scene's PREFIX by ids —
`projects/<pid>/scenes/<sceneId>/<shotId>/<leaf>` (`shotRefiling.
shotObjectPrefix`) — so the third segment is `scenes`, which no gate locks;
`uploadFile` keeps the old `shots/<shotId>` prefix while the shot's folder row
still sits under SHOTS, so objects and folder move together. **The re-filing**
(`shotRefiling.js` decides what is pending; `supabaseAdapter.refileShotFolders`
on the cloud, `POST …/folders/refile-shots` on the Local Server, the fixtures
adapter in memory) is OFFERED on the Files tab to whoever can write the open
project, never run unasked: one shot folder at a time, the shot CHECKED whole
before its first object moves (a body in the customer's own bucket, s3; a
body on another computer; a live row whose body is at neither key; a folder
row already at the destination — the shot is left with the reason, nothing of
it moved), its rows read whole by the old key shape (paged: PostgREST stops
at 1,000 rows), each object moved in `rabbit-files` and SEEN at its new key
and its files row rewritten AT ONCE, then its thumbnail in
`rabbit-thumbnails` and the row again (so no object is left moved with a row
saying the old key for longer than one round trip — `storage-gc` deletes an
object no row names after 24h, and since S4c keeps one whose twin key a row
names, `_shared/shotKeys.ts` — and fails CLOSED: a files read that errors
ends that project's scan with nothing removed); a refused row update, or one
that reaches no row, moves the object back only after the row is read
again, successfully, and still names the old key — a read that fails too
leaves the object where it landed, with "run it again"; an object at both
keys left alone and reported; one already landed on an earlier run counted
done; the old prefix read again before the folder row is re-parented. The
Local Server refuses every shot while the project folder is recorded but
unreachable — with no root at all, outright; with a fallback root
(`<root base>/<slug>`, which an asset made offline leaves behind), when
nothing of the shot is found in it — and a shot whose files are all gone
from the project's own folder (none found); otherwise it moves the directory
(entry by entry, in name order, into a destination that exists, never over
a file), retargets every record the moment its entry has moved, verifies
each managed file at its new place (a file missing before the move is
counted and said), rewrites the row, and writes the bundle after each shot.
The empty SHOTS category row (and its empty directory) goes last, counted
in the database. Idempotent and resumable; no file is ever deleted. A
renamed folder's descendants are re-pathed on every ensure, walked by
`parent_id` (on the Local Server the directory stays; the Files tab places a
record whose `folder_path` names no row by its entity). Two runs at once are
not locked against each other (OUTSTANDING S4c-12).
A body in the customer's own bucket (s3) or on another computer (a private
project's, off the desktop) leaves its shot where it is, with the reason.
Rehearsed on wilson-dev in a rolled-back
transaction as Northwind's manager under the live policies (a reviewer and a
person with no seat got zero rows; a member one). Levels and experiences have
their Files section in their popups now; the managed-files POST answers a
record's `folder_path` from the entity's folder row for scenes, shots, levels
and experiences (`LEVELS/<slug>/`, `EXPERIENCES/<slug>/`), and FileManager
copies where the record says.

### 12.7 The workspace drive, the NAS, and remote access (S34/S35)

**The catalogue (MO1, 0117 to 0121; §13.6).** A company on its office server keeps a row per file, with only names and details in the
cloud. A desktop walks a project's folder and the database applies what it found (`network_share_catalogue_apply`), marking
what it did not find rather than deleting it. A delete goes to `<space>/.wilson-bin/<id>/`, and every change on the server is journalled
first, then carried out by the desktop, then settled. The root a route trusts refuses this computer's loopback names, a Linux or remote-session
disk, an administrative share and a personal parent. A personal folder is listed, written and read by its owner alone. The list shows what the
person checking can open. A device name is no locator.

This is the section to hand a customer who asks "how does my team reach the
files, and what do we need to buy or set up?" The design and its measurements
are `NETWORK_STORAGE_DESIGN.md`; this is the operational summary.

**The drive is set once, by an admin, for the whole workspace.**
`public.workspace_storage` (0048) holds one row per workspace: `mode`
(`central` = Petal cloud, `byos` = the customer's own server/NAS) and a
canonical `root_path`. Admins set it in **Admin Terminal → Storage**; every
member's desktop reads it and resolves files under it. Mapped drive letters
(`Z:`), bare drive/share roots, dot segments and device-namespace paths are
refused at every layer — `Z:` names a different folder on every computer, and
a bare root hands WILSON the entire disk. **Project folders live strictly
inside the drive** (0049, S35): a workspace admin or manager points a
project's folder from the **Project Control Panel**, and both the local API
and the database refuse a folder outside the drive. Audrey's rule, verbatim:
*"admins can set server/drive. managers can set folders within set drive.
this stops anyone from breaking it."*

Two propagation limits, by design (S34), that the setup conversation should
state up front:

- **A changed drive reaches other machines at their next launch or sign-in.**
  There is no live re-broadcast; the Storage section's success notice says so.
- **The web Admin Terminal cannot probe reachability or detect mapped
  drives** — only the desktop app can ask the OS. The web UI says so instead
  of pretending.

**The NAS is the always-on server WILSON deliberately does not have.**
WILSON's local server is loopback-only and dies with the app — there is
nothing to expose (§3.5 of the design measured this). A NAS presents as an
SMB share — `\\nas\projects` — which is exactly the path shape the drive
supports. On the LAN, nothing extra is needed: point the drive at the share
and every desktop in the office resolves the same folders.

**Remote access belongs to the customer, not to WILSON.** Away from the
office, the share is reached however the customer chooses — a corporate VPN,
or the NAS's own built-in remote access (Synology, QNAP and TrueNAS all ship
a VPN server or vendor relay as a tick-box feature, not a project). **WILSON
cannot tell the difference and needs no configuration for it** — it still
resolves the same `\\nas\projects` path.

- **TPN customers:** MPA CSBP **TS-2** names *"Bastion host model only. VPN
  with AES-256"* as **the** remote-access control. A VPN is not the fallback
  here — it is the named control, so the cheapest route is also the compliant
  one. Do not offer a TPN-track customer anything else.
- ⚠️ **The share must keep its UNC form remotely.** A VPN preserves it; some
  vendor sync clients surface the share only as a mapped drive letter, which
  WILSON refuses by design. **Check the customer's chosen remote-access mode
  preserves `\\server\share\...` before promising remote work** — five
  minutes with the real box, much cheaper before rollout than in support.

**Set the performance expectation in the same breath.** "Accessible 24/7" is
true; "usable for multi-GB video over the internet" is a different claim. SMB
is a chatty, LAN-designed protocol, and this is well-trodden post-production
ground (it is why purpose-built transfer tools exist):

- Works well remotely: browsing the tree, metadata, documents, small assets.
- **The workflow that works: copy down → work locally → copy back.**
- Works badly: scrubbing or editing multi-GB media *in place* across a WAN
  link. It is not broken — it is slow in a way that feels broken. Say this
  before the customer discovers it, or WILSON gets blamed for the physics of
  the share. A dead share can also stall the desktop app for the SMB timeout
  on a file operation (S34 stated limit — the fs calls are synchronous).

**State the SMB requirement (TPN-CONT-016).** The share must run **SMB 3.x
with signing and encryption enabled; refuse SMB1.** WILSON cannot enforce the
server's configuration — this belongs in setup guidance because a
default-configured share moves pre-release content unsigned and unencrypted
across the office LAN.

**Say the desktop/browser split once, properly (design §5f).** The browser
build is for review, light edits and anywhere-access; professional formats
and very large files want the desktop app, which talks to the drive
directly. A customer sizing hardware should plan on the desktop app for
every seat that touches media.

**The desktop is the office server's file manager (MO1, migration 0117).** Her answer: *it
acts like a file manager*. Moving a row moves the real file, deleting moves it into a bin
folder on the server (`.wilson-bin`), and restore brings it back. Each call writes the row
first, journals an op, and leaves the desktop to move the file and settle: `done`, or
`not_moved`, which puts the row back. An op pending over 24 hours can be settled by anyone who
may check that space and has the folder. A move between projects, after the same 24 hours, can be
called off (`not_moved` alone) by whoever may check both folders, who find it through
`network_share_stale_moves` (MO1, 0118). **`_WILSON_PERSONAL/<uid>` is a person's space on the
server**, so her answer *Yes, say so* holds: a personal space in an office-server company keeps
its files there, in a folder the person is told about. The route is
`POST /api/network-share/personal-space/files` in `electron/networkShare.cjs`: gated, same
origin, the launch token, an exclusive create so it never overwrites, an exact on-disk check
that no link leads out of the drive, a stalled upload ended after 2 minutes, and a plain
sentence when something was left behind. `server.requestTimeout` is 0, because Node's 300 s
would cut a large copy. **A walk is several calls.** `p_first` opens a run, only the final
call moves *last checked*, and a file or folder renamed on the server keeps its id, because
`gone` is read from the rows the call hit plus the rows already marked missing. Keep that join
narrow: reading every row against the seen set took the same 5,000 from 645 ms to 5.8 s.

### 12.7a The bucket — S3-compatible storage (S37)

The second BYO option, for the customer with no office server: their own
bucket at **AWS S3, Backblaze B2, Wasabi, Hetzner, Cloudflare R2 or MinIO**
— one adapter, because they all speak the same API. Configured by a
workspace admin in **Admin Terminal → Storage → Your own storage →
S3-compatible bucket**: endpoint (empty = AWS), region, bucket, optional
prefix (the folder inside the bucket everything lives under), access key id,
and the path-style checkbox for MinIO-shaped gateways. The **access key
secret is saved separately and stored encrypted** (AES-256-GCM, the 0028
`workspace_ai_keys` precedent; master key `WILSON_STORAGE_KEY_SECRET`, an
Edge-Function secret, never in Postgres) — no client, admin included, ever
reads it back; the console shows its last four characters. Transfers are
**presigned and direct**: the `storage-presign` Edge Function authorises one
request against one key and the bytes travel straight between the app and
the bucket — Petal never proxies them, never pays their egress, and never
holds them.

**What to create at the provider** (five minutes, once):
1. A bucket. Private; no public access.
2. A key **scoped to that bucket** with GetObject / PutObject /
   DeleteObject. Nothing wider — WILSON never lists, and the probe will
   tell you if delete is missing.
3. **The CORS rule below, pasted into the bucket's CORS settings.** Not
   optional, and not browser-only: the desktop renderer is Chromium with
   webSecurity on, so **both surfaces enforce CORS**. Without the rule,
   uploads fail as a bare network error with no status and no server log —
   the single most likely support call this feature generates. `Test
   connection` distinguishes it: server ✓ + "the browser was blocked" =
   this rule is missing.

```json
[
  {
    "AllowedOrigins": ["*"],
    "AllowedMethods": ["GET", "PUT", "DELETE", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

`AllowedOrigins: ["*"]` is correct here, not lax: the desktop app's origin
carries a random localhost port, so an origin list cannot name it, and the
presigned URL — not CORS — is what authorises access. (B2 and R2 take this
JSON as-is; AWS S3 takes it in the console's CORS editor; MinIO uses
`mc anonymous`/`mc admin` CORS equivalents — consult the gateway's docs.)

**`Test connection` is a real round trip, in two halves.** The server half
PUTs, GETs and DELETEs a probe object under `.wilson-probe/` and names the
failing stage: 403 = credentials, 404 = bucket/region, unreachable = the
endpoint or **the addressing style — a wrong path-style setting presents as
a DNS failure**, which is why the checkbox exists and the sentence says to
flip it. The client half repeats the trip from the app itself, which is the
only place CORS can be tested.

**The rules that don't move:**
- 🚨 **Money never leaves Supabase.** Invoices and the rates mirror stay in
  Petal's RLS-governed storage whatever the workspace chose — a bucket
  policy cannot express "managers of this project only". Enforced three
  deep: the client pin (`fileProviderFor`), the presign function (refuses
  money-segment keys wholesale), and `files_money_provider_chk` (0050/0051).
- **Each file remembers where its body lives** (`files.storage_provider`).
  Switching provider — or back to Petal cloud — never orphans what was
  already written: reads resolve from the row, and the retained config keeps
  serving old bodies. Only NEW files follow the new choice.
- **Purge parity (0051):** a purged s3 row is enqueued for certified
  disposal like a Supabase one; Storage Cleanup drains it by signed DELETE
  against the current config. **The orphan scan does not scan customer
  buckets** — a stranded s3 upload whose row never landed is covered by the
  uploader's own compensation delete, and beyond that is the customer's
  lifecycle rules to keep.
- **Teardown leaves customer buckets alone, deliberately.** Their bucket is
  their property; the WIL-7005 certificate states `byo_bodies_left` rather
  than silently under-reporting.
- **`downloaded` logging is advisory here by construction** (the S33 limit,
  generalised): a presigned GET is served by the customer's provider and
  WILSON never sees it.
- **Size:** WILSON imposes no ceiling of its own on this path. A single
  presigned PUT is capped by the provider (5 GB everywhere that matters);
  multipart for beyond that is future work, not a bug.
- **Propagation matches the drive's rule:** another machine picks up a
  bucket change at its next launch or sign-in; the saving admin's own
  session applies it immediately.

**Moves between projects, and into the bucket (MO1, 0120; §13.6).** A file in a company's bucket moves by association when its key names no private project: the key stays, and the row answers for it, so a reader of the old project alone is refused a signed URL. Otherwise, and for a file coming in from Petal's storage or a computer, the client copies it to a key the plan minted, and the commit takes that key only on a **look**: storage-presign's op `look`, a signed HEAD made by Petal's server to the vetted address, as the drain's DELETEs are, recorded for service_role alone in `rabbit_private.s3_body_looks` and spent by the commit. A HEAD carries no bytes. A look names its bucket, and is good for a day. **No scan walks a company's bucket**, so a copy nobody moved is found only through its look: the nightly `wilson-sweep-s3-looks` queues an unspent look's copy and picture for the drain, and the drain asks both `storage_path` and `thumbnail_url` before it deletes a key there. A PUT that never reached its look stays with the company's own lifecycle rules. Turning the switch off (`rabbit_private.s3_body_moves_on`, PRODUCTION_RUNBOOK (h)) stops new moves at once; a moved file stays readable.

### 12.7b Thumbnails — the derived preview (S39, migration 0053)

**There is nothing for an admin to set up.** Unlike the NAS (§12.7) and the
bucket (§12.7a), this needs no configuration, no credential and no CORS rule.
It is recorded here because two of its properties are surprising, and one of
them is a decision rather than a fact.

**How it works.** When a file is uploaded in cloud mode, the *uploading
machine* renders a 256px JPEG from the copy already in its memory
(`createImageBitmap` → canvas → `toBlob`) and stores it in the private
`rabbit-thumbnails` bucket under **its source's key plus `.jpg`**. The path is
written to `files.thumbnail_url` — the first writer that column has had since
it was declared in 0000. Display URLs are **signed in one batch per file list**,
because the bucket is private and a grid renders dozens of tiles at once.

**Why the key is identical to its source's.** Storage RLS keys on path
segments and the **third** segment is the money gate
(`public.rabbit_money_segment`, 0042). Holding the layout constant is what lets
this bucket carry the same eight policies with only `bucket_id` changed — so an
invoice's thumbnail is manager-only for exactly the same reason the invoice is.
🚨 **A `thumbs/` folder level, or any rewrite of the name, shifts every segment
and silently moves the derived image out of the gate it is supposed to
inherit.** Suite 63 probe 13 is the tripwire.

🚨 **Generation is at upload time and must stay there.** Generating on demand,
or server-side, means downloading the source first — gigabytes of egress at
Petal's expense to produce a postage stamp, on exactly the multi-GB media this
product exists for (design §4a2). That is the one expensive design.

#### 🚨 A thumbnail LIVES where its source lives (decided 2026-08-08, BUILT in S44 / migration 0054)

**Audrey:** *"the image should be kept in the company storage. if the thumbnail
lived in the petal cloud it would break tpn inherently."*

**This decided against what S39 shipped, and S44 implemented it.**
A workspace on its own S3 bucket keeps its media there, and **its thumbnails go
there too** — written beside the source at `<body key>.jpg`, and enqueued for
disposal at the same store. What shipped, and what deliberately did not, is in
**"What S44 actually built"** below.

**The reasoning is a content-security argument, not a cost one, and it is
correct.** A still frame **is** the content. A legible 256px frame of
pre-release footage sitting on Petal's infrastructure makes Petal a
content-bearing party holding that studio's material — which is precisely
what a customer choosing BYO storage is paying to avoid, and what MPA/TPN
controls are written about. The counter-arguments S39 recorded (a preview is
10–30 KB; one code path for every provider; no presign round-trip per tile)
are **operational conveniences, and they do not outweigh a compliance
boundary.** Audrey's earlier instruction in design §5d.1 — *"lets store
thumbnails within the supabase storage that stores database info"* — was
given **before BYO media storage existed** and does not survive it.

**The rule, stated so it cannot drift:**

> **A thumbnail lives where its source lives, and dies with it.**

Both halves are now true.

⚠️ **Two consequences that are easy to get backwards:**
- **Money-gated files are NOT an exception — they are the rule applied.**
  Invoices and rate documents never leave Supabase (§12.1a), so **their**
  thumbnails stay in `rabbit-thumbnails` too. "Thumbnails follow the media"
  must never be read as "move invoice previews to a customer bucket."
  **There is no money branch in the thumbnail path, and there must not be one:**
  `fileProviderFor` pins `financial` to Supabase before the workspace's choice
  is read, so the preview inherits the pin by following its body.
- **`rabbit-thumbnails` does not go away.** It remains correct for every
  `petal`-provider workspace, which is the default and today the only
  configured state.

**Exposure when this was decided and fixed: none.** Measured 2026-08-08 across
**all three** environments: dev and prod all-zero; **staging has one `byos`
workspace, but its provider is `network`, not `s3`**, with no `provider_config`,
zero `files` rows and zero thumbnail objects. (⚠️ The S44 brief said "zero `byos`
workspaces" — that was wrong for staging. The operative claim survived: a
`network` workspace has no cloud upload path at all, so **no customer content
was ever placed on the wrong side of this boundary and no data migration was
required.**) A design defect caught before it could leak, which is the cheapest
moment to have caught it.

#### What S44 actually built (migration 0054)

**Write — `storage/thumbnails.js` `putThumbnailTo(fileProvider, key, blob)`.**
`supabaseAdapter.uploadFile` hands it the **same `storageProvider` variable it
just used for the body**. One decision, used twice: there is no second decision
for the preview to disagree with. Supabase keeps its own arm (rabbit-thumbnails,
`upsert:true`) because the registered `supabase` provider writes to
rabbit-**files** with `upsert:false`; every other provider goes through the
registry's ordinary `put()`, which is why S38's Drive entry needs no thumbnail
work of its own. An unregistered provider throws — fail-closed, costing a
preview and never the file.

**Disposal — `storage_gc_queue.kind` (`body` | `thumbnail`).** 🚨 **This column
exists because the fix would otherwise have caused the bug it was written to
prevent.** `storage-gc` picks its restorability column from the queue row; S39
inferred "this is a thumbnail" from the **bucket**, which stops working the
moment an s3 thumbnail is correctly enqueued under the same `byo-s3` marker as
its body. The drain would then check `files.storage_path` for a key that only
ever appears in `files.thumbnail_url`, get "nothing references this", **delete a
still-restorable preview and stamp it `deleted` in the ledger.** `kind` makes
the object say what it is; the bucket goes back to meaning only what it says.

⚠️ **The thumbnail arm is NOT a copy of the body arm.** The body arm only runs
for `('supabase','s3')`; the thumbnail arm runs for **any** row carrying a
`thumbnail_url`, including `local_server` (0053 widened the trigger for exactly
that case). Writing `OLD.storage_provider` into the provider column would
enqueue a Petal-hosted preview as provider `local_server`, which
`storage_gc_queue_provider_chk` refuses — and the trigger's `EXCEPTION` handler
swallows that into a `WARNING`, so the purge "succeeds" and disposes of
**nothing**. Suite 64 probe 9 drives that row; both breakers were run and failed
for the predicted reason.

**Teardown.** The Petal sweep now **excludes `s3`, and only `s3`**
(`.neq('storage_provider', 's3')`), reversing S39's deliberate absence of any
filter. 🚨 **It mirrors 0054's THUMBNAIL arm, not the body scan's pin, and the
difference is a leak:** the body scan pins to `= 'supabase'` because only a
Supabase *body* is in `rabbit-files`, but a `local_server` or `google_drive` row
can carry a **Petal-hosted preview** (0053 widened the purge trigger for exactly
that case). Copying the body scan's pin would leave those frames in
`rabbit-thumbnails` while WIL-7005 certified the tenant destroyed. S44 made that
mistake and caught it in its own review. WIL-7005 also gained
**`byo_thumbnails_left`** beside `byo_bodies_left`. Since S44 one s3 row leaves
**two** objects in the customer's bucket, so a row count under-reported by one
per preview — and a certificate that under-reports is the failure S39's own
review caught, one bucket over. Both counts are `NULL` on any failed query,
never `0`.

⚠️ **LATENT, RECORDED: 0054's post-conditions text-match `pg_get_functiondef()`,
WHICH RETURNS THE FUNCTION'S OWN COMMENTS.** That is the 0038 trap in SQL, in
the one tier that has no comment-stripper — a future comment containing
`'thumbnail'` or `byo-s3` would satisfy a post-condition the code no longer
does. **Measured on dev 2026-08-08 against a comment-stripped definition: all
four still hold on code alone** (`OLD.storage_provider::text,` appears exactly
once, and all three `LIKE`s match), so it is a hazard, not a live defect. The
real proof is **suite 64**, which drives the enqueue end-to-end (insert →
delete → read the queue) and was verified against two breakers; the text checks
are belt-and-braces. **A future migration editing this function should strip
comments before matching:** `regexp_replace(def, '--[^\n]*', '', 'g')`.

🚨 **DEPLOY ORDER IS LOAD-BEARING: 0054 MUST LAND BEFORE THE EDGE FUNCTIONS.**
`storage-gc` selects `kind` and `operator-workspaces` filters on it, so against
a database without the column PostgREST answers `42703` and:
- `storage-gc` **throws** — fail-closed (nothing is deleted), but Storage
  Cleanup is dead for every workspace until the migration lands;
- `operator-workspaces` is **worse in kind**: supabase-js resolves with
  `{error}` rather than throwing, the guard leaves both `byoLeft` and
  `byoThumbsLeft` `null`, and **teardown proceeds to the CASCADE and stamps
  WIL-7005 with both counts null** — permanently unre-derivable, because after
  the cascade nothing can attribute a project to a workspace again.

The reverse order is unsafe in principle too (0054 applied, old `storage-gc`
still deployed: its bucket-name discriminator reads an s3 thumbnail as a body
and deletes it with a `deleted` stamp) — harmless only while no s3 workspace
exists. **Migration first, then functions, on every environment. Same order on
a rollback, reversed: functions back first.**

**Rate limit.** `STORAGE_PRESIGN_RPM` default **120 → 240**: an s3 image upload
now costs two presigns (body, then preview), so the old ceiling refused a
100-image drag from roughly file 60 — and on the *second* call of each pair, so
the bodies had landed and the user saw a half-illustrated grid with an
unrelated-sounding message.

**Disposal limits, stated in BOTH directions** (the §17 rule):
- **Swept on teardown:** Petal-hosted previews in `rabbit-thumbnails`.
- **Deliberately NOT swept:** previews in a customer's own bucket — same rule as
  the body, their storage and their property. **Counted** on the certificate
  instead of reached into.
- **Never orphan-scanned, on either side.** `storage-gc`'s orphan scan is
  `rabbit-files`-only by design and WILSON never enumerates a customer bucket
  (§12.4). So a preview whose `files`-row insert was refused has **only**
  `uploadFile`'s compensating delete to save it — which is why
  `removeThumbnailFrom` throws rather than resolving, and the caller logs.

#### Browser display of an s3 workspace's previews (P1, night 4, 2026-10-28)

S44 wrote and disposed of an s3 workspace's previews correctly and left their
**display** for its own session (Audrey's call, 2026-08-08): it needed a batch
signer that did not exist (`storage-presign` signs **one key per call** at
**300 s**), and no S3 workspace existed anywhere to verify one against.
🚨 **Generation was the one-way door, not display** — which is why the write
half shipped first, and why P1 could be a signer and a client change: no
backfill, no egress. The design is `NETWORK_STORAGE_DESIGN.md` §9.

**`storage-read-urls`**, a function of its own (not an op on
`storage-presign`, whose bound is one key and whose budget is sized in
uploads): **GET only**, up to **100 keys**, **2 projects** and **10 folders** a
call, a body streamed under a 128 KB cap, `STORAGE_READ_URLS_RPM` (default
**120 calls a minute per person**, its own limiter bucket). Per key, the path
gate (row-shaped; **INVOICES, FINANCE and LEGAL refused** before anything is
asked); per project, `can_presign_project_read` **once**, as the caller; and
🚨 **per key, the row, as the caller**: a key is signed only when a live `s3`
`files` row the caller can SELECT owns it — its `storage_path` (a body), or
its `storage_path` + `.jpg` with its `thumbnail_url` saying so (a thumbnail;
`thumbnail_url` is client-writable, so a thumbnail is never anything else).
So `files_select` is evaluated, not copied: against a reader, a trashed file,
a purged row or an object WILSON never wrote is not signed (a WRITER of the
project can make a row vouch for a key under it — the reach `storage-presign`
gives them; OUTSTANDING OSP-07). The rows are read one folder at a time (its
own files, not its shots', by cursor, at most 5,000), so no filename travels
to the database or its logs. Then the workspace on `s3` with a
config and a usable secret, the prefix applied server-side. The answer:
`{ urls, expires, refused }`, keyed by the input in its order; a refusal is a
code (`shape`, `money`, `project`, `row`), never a sentence carrying a name.

**Expiries** (TPN-CONT-001: links expire): a **thumbnail 3600 s**, the horizon
`rabbit-thumbnails`' own signed URLs have; a **body read once 300 s** (the
preview's image, PDF and text stages only have to start, like a download); a
**body that streams 3600 s**, one key a call (a `<video>` or `<audio>` reads by
range requests while it plays; a clip longer than the hour re-mints once and
restarts, as on Petal). A download keeps the Blob path through
`storage-presign` (`getUrl` with `{ download }` answers null for s3).

**The client.** `getUrl` joined the provider contract's `REQUIRED` (all three
registered providers implement it). The thumbnails' third dispatcher,
`thumbnailUrlsAt`, reads a preview where it lives: `s3` →
`s3Provider.getUrls`, everything else → `rabbit-thumbnails`. FileManager keeps
its Petal batch (`!== 's3'`) and asks the s3 rows of the company's bucket in
its own state, merged with the Petal one, re-asking every five minutes and when
the tab returns or the browser comes back online; `s3Provider` hands a cached
URL out only with more than ten minutes left, and `App.jsx` clears that cache
when the person or the workspace changes. A money key is never sent
(`presignReadUrls` answers it itself). A key the signer refused is the
file-type icon; a refused preview says why. **The desktop** calls the same
function and the same bucket under the same CORS rule (§12.7a).

**What it costs Petal:** a call per panel and a call per preview; never a byte
of the footage, which goes between the app and the company's bucket.

⚠️ **A `network` (NAS) workspace has no cloud row for its media at all**
(measured 2026-10-28): it is recorded in the desktop's Local Server mode and
`uploadFile` refuses it on the cloud, so the browser has nothing to list or
preview. Its file panels say so in one sentence (`SERVER_MEDIA_SENTENCE`);
whether those files are ever listed in the cloud is Audrey's question (walkthrough
85, P1).

📒 **HISTORICAL — S39-era, RESOLVED BY S44. Kept because it is the argument that
won, not because it describes current state.** The case against what S39 built:
a customer who chose BYO storage specifically so pre-release frames do not sit
on Petal's infrastructure had a **legible 256px frame of every image** doing
exactly that, with no opt-out. **Raised by S39's adversarial review; left as
built and flagged rather than decided unilaterally.** Its own suggested fix —
*"route the preview through the same storage registry the body already uses; the
registry makes that a provider lookup, not a fork"* — **is precisely what S44
implemented.** It was a provider lookup.

#### Limits, stated

- **The desktop's Local Server tier is unchanged and still separate.** Its six
  Express thumbnail routes and its on-disk `rabbit-data/thumbnails/` cache serve
  managed files and entity images, which have no `files` row and no bucket.
  Cloud mode is what gained previews on the web; Local Server keeps `sharp`.
- ⚠️ **The two tiers disagree about size, and did before this session.** The
  managed-file route renders 256px at q80; the asset and entity routes render
  512px at q85. S39 matched the 256/q80 pair rather than inventing a third.
- **TIFF gets no cloud preview.** `sharp` decodes it, browsers do not, so the
  cloud type gate is deliberately narrower than the desktop extension list.
  **SVG is excluded on purpose** — rasterising untrusted vector can pull
  external references, and a vector file gains little from a raster preview.
- **A thumbnail dies with its source**, on the same purge and the same
  certificate (`trg_files_gc_enqueue` enqueues both — TPN-CONT-011). Workspace
  teardown sweeps this bucket too, and WIL-7005 now carries
  `thumbnails_found` / `_removed` / `_failed`.
- 🚨 **There is no orphan sweep over this bucket.** `storage-gc`'s orphan scan
  walks `rabbit-files` only. A thumbnail whose `files` row insert was refused is
  cleaned up by `uploadFile`'s compensating delete, and if the browser dies
  between the two, one 10–30 KB private JPEG is stranded with no certificate.
  Accepted, and the reason the compensating delete now reports its failures
  instead of swallowing them.
- **Signed URLs expire after an hour.** A list open longer than that re-signs
  when its contents change; a tile that loads against an expired URL recovers
  as soon as a fresh one arrives (the component remembers *which* URL failed,
  not merely that one did). An s3 row's preview URL is also renewed while it
  is on screen (above), so it does not wait for the list to change.

### 12.7c Video — preview and the still frame (S40, no migration)

Audrey, 2026-08-05: *"can we add a way to preview videos on the app?"* and
*"for videos i would want to be able to get a single still frame and make it the
thumbnail automatically."*

**Nothing here touched the schema.** A video still IS a thumbnail: same
`rabbit-thumbnails` rules, same `thumbnailKeyFor`, same
`putThumbnailTo(storageProvider, …)`, same 0054 disposal. Only the decoder is new.

#### The three decoders, and which surface each serves

| Decoder | Reaches | Covers | Costs |
|---|---|---|---|
| **Browser `<video>` + canvas** (`storage/videoThumbnails.js`) | cloud upload, and the desktop fallback | H.264/AAC MP4, VP8/VP9 WebM, AV1 | nothing — the file is already in memory, or on local disk |
| **ffmpeg** (`electron/ffmpeg.cjs`) | desktop managed files only | + ProRes, DNxHD/DNxHR, MXF | one process, input-seeked |
| **`sharp`** (unchanged) | desktop managed files | raster images | unchanged |

🚨 **`canThumbnail()` STILL REFUSES VIDEO AND THAT IS CORRECT.** The video path
is a separate entry point because `generateThumbnail`'s injectable seam is
`createImageBitmap`, which cannot express seek-and-decode on an
`HTMLVideoElement`. Two guard tests pin the refusal; widening it silently
disables every video preview.

#### The serve route

`GET /api/rabbit/projects/:projectId/managed-files/:id/stream` — `res.sendFile`,
so **HTTP Range is automatic** (express 5.2.1 → send 1.2.1). Without ranges a
`<video>` cannot seek and the browser pulls the whole file first; on a 5 GB
master that is a hang, not a slow preview. A hand-rolled `createReadStream` does
**not** do this.

It is the **first WILSON-mediated managed-file read**, so S33's AS-2.9
obligation lands here — and the log is **throttled to one event per file per
minute**, because a `<video>` issues a request per seek and `rabbitLogFileEvent`
evicts the oldest non-`purged` entries at 2000. `?probe=1` suppresses the event
entirely for the thumbnail decode, which is a machine fetch and not a read.

🚨 **`Content-Type` is allowlisted and `nosniff` is set, on this route and on
the sibling files download.** `mime_type` is client-writable and the renderer is
served from `http://127.0.0.1:<port>` by this same Express app, so bytes
returned as `text/html` would execute on WILSON's own origin.

**One sender (F9, 2026-11-18).** Every file the Local Server answers with goes
through `sendMedia` in `electron/mediaSend.cjs` (21 sends in six modules; only
the SPA fallback's `index.html` is sent otherwise): the allowlisted type,
`nosniff`, `Cache-Control: no-store` with `Pragma: no-cache` (TPN-CONT-003 and
-019), Range and If-Range, `dotfiles: 'allow'` (containment is the caller's,
decided first; a demo folder lives under `.wilson`), and a completion callback
that ignores an aborted range. A range past the end answers 416 (it was 500 on
this route). A media route's first line is `requireSameOrigin`, so a refused
read writes no `downloaded` event: the files download and stream, this route,
every poster, a private project's media and the office server's files answer
the renderer only. One family keeps `send`'s own `public, max-age=0`: the bins'
posters, which their route test pins (OUTSTANDING F9-01). Before F9 a cached
thumbnail under a demo folder answered 500 (F3-01, S4a-06).

#### ffmpeg

**LGPL build, invoked as a separate executable, never linked.** That combination
creates no obligation to publish any of WILSON's code; the GPL build is the one
with copyleft consequences and you only get it by opting in
(`--enable-gpl`, libx264/x265). Still-frame extraction needs **decode only**,
and both ProRes and DNxHD decoders are in the LGPL build.

- 🚨 **`-ss` BEFORE `-i`.** Input seeking jumps to the timestamp; output seeking
  decodes from frame zero. On a 5 GB file over a NAS that is seconds vs minutes.
- 🚨 **`execFile` with an argument array**, never a command string — NAS
  filenames are outside WILSON's control.
- **Which frame:** ~10% of duration clamped to 1–10 s, never frame 0 (video
  opens on black, a fade-in or a slate). The same three constants live in
  `videoThumbnails.js`; a test asserts they agree.
- **One deadline for the whole call** (45 s), not three independent per-process
  timeouts. The renderer shares this server's origin and Chromium allows six
  concurrent connections per origin, so long thumbnail requests stall the whole
  UI, not just their own tiles.
- **Writes to `<output>.part` and renames.** The GET route serves the cache file
  whenever it EXISTS, and that check runs before the in-flight dedupe.

**The binary is not in git** — the repo is public. `resources/ffmpeg/README.md`
carries the install and which build to download. Packaged by
**electron-builder** (`build.extraResources`), the one packager since F12
removed Electron Forge and `forge.config.cjs` (2026-11-18). A checkout with no
binary staged builds with no `resources/ffmpeg/` folder at all.

#### Limits, stated

- **s3 playback and s3 still-display are built** (P1, 2026-10-28, §12.7b):
  a stream is signed for the hour by `storage-read-urls`, and `getUrl` is the
  sixth `REQUIRED` function. Proven by tests and a fake signer; the first real
  bucket is Audrey's test bucket on the beta.
- **A `network` workspace has no cloud preview at all**: its media has no
  cloud row (§12.7b), so there is nothing for a browser to preview, and its
  file panels say where the media is.
- **Professional codecs get no preview until the ffmpeg binary is installed.**
- **A managed video added before that binary arrives keeps its icon** — the
  ffmpeg arm generates on demand, the renderer fallback runs only at add time,
  and `import-folder` never runs the renderer path at all.
- **`.ts` is deliberately NOT a video extension.** MPEG transport streams use
  it and so does every TypeScript file; this tool sees far more of the latter.

### 12.8 The local demo folder (demo sprint, 2026-09-10)

Audrey, 2026-09-08: *"for demo-ing i need the ability to use the system and
not need a server or a cloud solution. I want to be able to setup a local
folder on my local storage just to demo the system."* And on 2026-09-10,
after the first cut put an entry on the sign-in screen: *"remove the work
locally button at login. user still needs to login no matter what."*

**What it is.** ONE user-chosen folder that holds everything R.A.B.B.I.T.
writes on the desktop in Local Server mode — chosen after sign-in from
Settings → Storage → *Local demo folder*, remembered per machine, copyable.

```
<folder>/
  wilson-demo.json          manifest: format, kind, created_at/with, last_opened_at/with
  projects/<slug>/          the project folders (the existing folder_slug layout)
  .wilson/rabbit-data/      bundles, thumbnails, rate cards, team, templates
```

**Where it lives in code.** `electron/localDemoRoot.cjs` is the whole
model, pure and unit-tested (`src/lib/localDemoRoot.test.js`, real temp
folders): `makeLocalDemoRoot({ userDataDir, appVersion })` →
`load / open / close / forget / getState / isKnownFolder / contains /
rootDir / dataDir / projectsDir`. `electron/main.cjs` keeps its helper
NAMES AND SIGNATURES and asks the module where they resolve:

- `getRabbitDataDir()` → `localDemoDataDir() || userData/rabbit-data`.
  Everything that hangs off it follows — `getThumbCacheDir()`, the project
  bundles, rate cards, team members, task templates. NOT `files-config.json`:
  that is per-machine configuration and stays in userData (review round 2,
  M4 — a copied folder must not carry another machine's files root).
- `resolveConfiguredRootDir()` → `localDemoProjectsDir()` first, then the
  S34 chain (workspace root → machine default). Computed from the open
  folder, never stored, so a copied folder still resolves.
- `folderRootRefusal()` treats the open folder as the boundary (a project
  folder must sit strictly inside it), ahead of the workspace-root arm.
- `isUserAuthorizedRelinkDir()` counts the open folder as user-chosen (it
  was picked in the OS dialog, or remembered from that pick).
- `readRabbitBundle()` re-slugifies `folder_slug` on read (review round 1,
  H3: `resolveProjectFolder`, `ensureProjectFolders`, `mirrorProjectDatabases`
  and `resolveProjectFilesDir` join the RAW value; S40 hardened only
  `resolveProjectFolderRoot`, and a copied demo folder is a bundle somebody
  else wrote. Since F9 both resolvers are bindings of one,
  `projectFolderOf(bundle, { mustExist })` in `electron/projectFolders.cjs`,
  whose `projectSlugOf` re-slugifies the stored slug every time and is never
  empty: a title like 東京 had made a project's folder the configured root
  itself, OUTSTANDING F9-02), and rebases a stored `folder_root` that points OUTSIDE the
  open folder **and no longer exists** to `<folder>/projects/<slug>`,
  logging a `relinked` event in the bundle. A live folder elsewhere keeps
  its pointer (L9) but is NOT followed while a demo folder is open (review
  round 2, H3: `storedRootUsable` → `storedRootAllowed`, by real path) —
  the project resolves to `<folder>/projects/<slug>` instead, and the record
  stays for the day the folder is opened on the machine it came from.
- `getRabbitProjectDir()` and `DELETE /api/rabbit/projects/:id` contain the
  project id with `resolveContainedFilePath` — Express 5 decodes `..%2F` in
  route params, and the base is now a user-chosen folder.

**The adopt / initialise / ask rule** (`classifyFolder`): a folder with a
current manifest is adopted (never reinitialised); an empty folder (OS
litter ignored) is initialised; a folder holding other files, or a manifest
that cannot be read, ASKS — `open()` returns `needsConfirm` and writes
nothing until the caller passes `allowForeign: true`; a manifest from a
newer WILSON is refused with a sentence.

**Per machine:** `userData/local-demo.json` = `{ activeFolder, recent[] }`
(eight most recent, case-folded dedupe). `load()` runs FIRST in
`app.whenReady()`, before the legacy cleanups derive a data dir. A
remembered folder that is not on disk is reported as `missing` — the card
shows *Locate it… / Forget it* — and is NEVER silently replaced by userData:
`localDemoMissingGuard`, mounted once ahead of the `/api/rabbit` routes,
answers 503 with the sentence until the person locates, forgets or closes
the folder (review round 1, M6). Every folder is stored by its REAL path
(`fs.realpathSync.native`), and `reset()` re-checks the real path of each
subtree before `rmSync` — containment in pathContainment.cjs is lexical, and
a junction planted inside a shared folder would otherwise reach outside
(M7). `reset()` also refuses unless the manifest's `created_layout` says
WILSON made `projects/` itself — a folder adopted with its own `projects/`
is never emptied behind a confirm that promises the opposite (H2).

**The IPC** (`local-demo:get-state / pick / open / close / forget / reset /
open-in-explorer`, preload `electronAPI.localDemo`): IPC, not Express, for
the S34 reason — the Express server answered any local origin when this was
written, and a drive-by page must not repoint where the machine keeps its
data (since B3, Track B, `cors()` answers the renderer's own origin only and
every `/api` route needs the per-launch token, header or httpOnly cookie —
IPC still stands, because any script on the renderer's origin carries that
cookie). `open` accepts only a
folder the user picked in the demo dialog THIS session (`demoAuthorizedDirs`
— its own set, because a pick made for the files root is not consent to
open a demo folder, M5) or one `local-demo.json` already remembers; the
renderer's reopen path asks before initialising a remembered folder that
now holds other files (M4).

**The renderer** (`src/components/local/localDemoClient.js`,
`StorageConnections.jsx`): the card shows the open folder in full with
*Change folder… / Open in Explorer / Close folder* and the recent folders
with *Open / Forget*; the old per-machine *Project files root* line stays
only while no folder is open. Opening or closing a folder pins
`otter-settings.rabbit.adapterMode = 'local_server'` (clearing
`activeProjectId`) and RELOADS the window — RabbitProvider boots once per
root; WorkspaceSwitcher's precedent. The machine-root gate (S34,
TPN-AUTH-009: admins only while signed in to a workspace) covers every
repoint. `localDemoWiring.test.js` pins every seam to its caller, and pins
that `LoginScreen.jsx` and `App.jsx` carry nothing of this feature.

**What stays in userData on purpose:** the pet, O.T.T.E.R.'s library and
settings (including the adapter-mode switch itself), agent skills, the
encrypted session. Local Server projects already in userData are not moved
when a folder is opened; adoption, if wanted, is an explicit action.

**Dev-only knobs** (both gated on `!app.isPackaged`): `WILSON_USER_DATA=<dir>`
points a second instance at a scratch userData; `WILSON_DEV_OFFLINE=1`
cancels every non-loopback request in `createWindow` — the "cable pulled"
measurement; `WILSON_DEV_OFFLINE=stall` leaves them pending instead, the
stalled network. The session restore at boot is bounded to 15 s
(`withTimeout`, `c5e5a77`); measured 2026-09-10 on a staging build with a
real saved sign-in: `=1` fails the restore in 10 ms and the sign-in screen is
up 4.5 s after the page loads, `=stall` times out at 15.0 s and the sign-in
screen follows 4.3 s later — never an orange window.

**Not this feature (Audrey, 2026-09-10, after the build):** *"local file
storage should be solely for media and files, database entries and data
should still be cloud based."* Cloud rows with local file bodies exist in no
mode — Supabase mode refuses uploads for a workspace on its own server, NAS
or local folder (S36, `supabaseAdapter.js` `uploadFile`), and managed files,
thumbnails on disk and the bins are `local_server`-only. The folder above
moves the DATA local; it stays for the Friday demo, which runs in two parts
(`DEMO_LOCAL_STORAGE_BRIEF.md` §7). The target model is the `network`
provider's second half (`NETWORK_STORAGE_DESIGN.md` §4a2b): a post-Friday
session.

**Limits, stated.** Sign-in is required. A LAUNCH needs the auth server
only outside the 4-hour cap: `@supabase/auth-js` 2.101.1
(`GoTrueClient._setSession`) confirms an unexpired token with a `_getUser`
request and saves nothing when it fails, so before S2 every offline launch
landed on the sign-in screen (measured 2026-09-10, and again on 2026-10-27
by `scripts/probes/connection-hang.mjs` phase G); since S2 (2026-10-27,
`docs/design/RECONNECT_DESIGN.md` §11) a saved sign-in inside the cap whose
launch reaches nothing opens the shell offline, every cloud call refused
honestly, and the first answered ping restores it (§4.2). An OPEN window keeps
its session in memory: a refresh that fails with a network error keeps the
session (`_callRefreshToken` removes it only on a non-retryable error), so
after about an hour only the cloud features report unavailable. Open/close
reload the window. `npm run dev` (browser) cannot run Local Server mode at
all; a desktop build Audrey can sign into is `npx vite build --mode staging
&& npx electron .` (dev builds point at wilson-dev, where her username is a
different account). Walkthrough: `docs/walkthroughs/18_local_demo_folder.md`.

**Review round 2 (2026-09-10, `src/lib/localDemoBoundary.test.js`).** The
verdict was "the boundary does not hold", and every finding was fixed the
same day: per-id files (rate cards, team members, task templates, the
thumbnail cache) joined a client-chosen id raw — `dataFilePath` in
`pathContainment.cjs` now contains them, and an escape is answered 404 by an
error handler registered after the SPA fallback (H1/H2); a bundle's
`thumbnail_image` is only opened from under a folder the person chose (H2);
a stored `folder_root` / `files_dir` outside the open folder is not followed
even when it exists (H3, above); `files-config.json` is per machine (M4);
`reset()` refuses when either `projects/` or `.wilson/rabbit-data`
pre-existed (M5); a folder that vanishes while open flips to *missing* on
the next root question instead of being recreated (M6, `checkPresence`); a
pick is recorded by real path too, so a junction-reached foreign folder can
be confirmed (L7); and inside an open demo folder `folderRootRefusal` uses
the folder's own posix-capable shape check (N8). Out of scope and recorded
in `OUTSTANDING.md`: the O.T.T.E.R. software routes join `req.params` onto
`getSoftwareDir()` the same way.

### 12.8a Private projects — cloud rows, media on this computer (2026-09-11)

**Audrey, 2026-09-11, verbatim:** *"all databases need to live in the
supabase storage at all times. the only thing local storage should be
related to is just the media files and asset of the project. … lets also
just give users the ability to setup private projects for themselves."*
Built the same night (`4c10387`); `DEMO_LOCAL_STORAGE_BRIEF.md` §8 records
the decision, walkthrough 18's last section the clicks.

**The model.** A private project is a cloud project row with
`projects.is_private = true` (migration 0072). `projects_select` keeps
0020's three conditions and gains one arm: `NOT is_private OR created_by =
auth.uid() OR current_app_role() = 'admin'`. Every child table's SELECT
policy already hops through `EXISTS (SELECT 1 FROM public.projects …)`
under the caller's RLS (0014's live-parent rule), so files, assets, tasks,
scenes, shots, folders and the realtime topic gate (0016) follow without a
policy change of their own; pgTAP suite 80 pins the owner, the member, the
admin and the child hop. `created_by` is stamped by `fn_audit_touch`, so the
owner is the inserting caller by construction.

**Where the media goes.** `uploadFile` (`supabaseAdapter.js`) decides the
provider beside the money pin: a non-financial upload on a private project
takes `FILE_PROVIDERS.LOCAL_SERVER`; everything else takes the S37
workspace read exactly as before, and the S36 refusal of a whole workspace on
`network` stands. `local_server` is now a REGISTERED provider on every
surface — `storage/localServerProvider.js`, five functions over `fetch`
against the desktop's own Express server, plus `getUrl` for playback and
download — and off the desktop each function refuses with a sentence
(`NOT_HERE`) instead of the registry's generic throw. The routes are
`electron/localMedia.cjs` (`/api/rabbit/local-media`: describe / put /
get with Range and `?download=` / head / delete), mounted from `main.cjs`
with one line after the missing-folder guard and before the SPA fallback.
The root is `getLocalMediaRoot()`: `<demo folder>\media` while a folder is
open, `rabbit-data\local-media` under app data otherwise; a MISSING folder
refuses (never a silent fallback). Thumbnails follow the body (S44's rule,
`putThumbnailTo(storageProvider, …)` unchanged) and FileManager reads a
`local_server` row's preview from the local URL instead of asking Petal to
sign it. The client probes `is_private` once per session (42703 → absent),
so a build ahead of the database lists projects as before and shows no
checkbox; `createProject` drops the flag in that case.

**The key is untrusted.** A `files` row is inserted by any project member
through PostgREST, so the `storage_path` that reaches these routes is
input, not our output: `checkMediaKey` admits only the shape `uploadFile`
writes (`projects/<id>/<entity>/<entity id>/<leaf>`, plain segments, no
dot-segments, separators, drive letters or device names), the disk path goes
through `resolveContainedFilePath`, and the nearest existing ancestor is
re-checked by REAL path so a junction inside the root cannot lead out
(`localMedia.test.js`). Loopback, and locked like every other `/api` route
since B3 — the per-launch token header or the httpOnly launch cookie, or a
bare 401 (see "The local server's security model" above); the pre-B3
"unauthenticated" stance no longer describes it.

**Stated limits.** A local body is not purged when its row is hard-deleted
or GC'd — the desktop is out of the cloud sweep's reach (`OUTSTANDING.md`);
the folder's *Reset demo folder* leaves `media\` alone on purpose (its rows
outlive the folder); the bins remain Local Server only (Audrey: next week).
Opening a demo folder no longer pins Local Server mode (§12.8's "choosing a
folder switches the backend" is gone).

### 12.8b Deck attachments (Track C / C3, migration 0075)

*Numbered 12.8b at the post-overhaul merge (2026-09-30): the demo sprint's §12.8
and §12.8a were already in this file when Track C landed. Track C's hand-offs
and commit messages call this section §12.8.*

D.O.G.'s project attachments are **ordinary project files**, on every backend
that has a file store. There is no second mechanism: the Resources drop zone
and D.O.G.'s new-project modal both call `adapter.uploadFile`, so an
attachment is a row in `public.files` / `bundle.files` with its body in
`rabbit-files` / the project's files directory, and it inherits the quota
meter, the reservation (§12.4), the money gate, `file_events` (§12.3), the
30-day trash and the teardown sweep without any of them being told about it.

**What marks a file as a DECK attachment** (`deckAttachments.js`, one module
for one contract — the reader and its three writers drifted the moment they
lived apart):

- `document_kind` is non-null (0075's column, the ten-value enum 0000
  declared) — whoever uploaded it; **or** the file is an image or a video
  **filed against the project itself**, with no `scene_id` / `shot_id` /
  `asset_id` / `task_id` / `phase_id` / `level_id` / `experience_id`.
- 🚨 RABBIT's own uploads leave `document_kind` NULL, and for DOCUMENTS that
  is the whole separation: a project's scripts and specs are not deck source
  material unless someone gives them a Kind in the Resources table.
- 🚨 **MEDIA HAS NO MARKER OF ITS OWN, SO THE MARKER IS WHERE IT WAS FILED.**
  Review round 1 caught the first version of this rule admitting *every* image
  and video the project had ever held. On a project a month into production
  the twenty NEWEST files are renders, so the brief was pushed out of D.O.G.'s
  budget entirely and 32 MiB of production media went into the generation
  prompt in its place. An entity FileManager stamps the file with the entity it
  was opened on; the Resources drop zone stamps nothing.
- ⚠️ **The residue, stated rather than closed — and review round 2 corrected
  WHERE it is.** Round 1 named "`FileManager` mounted at project level"; there
  is no such mount, since every `<FileManager>` passes an entity. The surfaces
  that really write project-level media are **`ProjectSummaryView`'s
  ProjectFilesSection** (its Add Files calls `uploadFile(file, { type:
  'project' })`, no entity keys) and **`BudgetView`'s expense receipts** (a
  scope `uploadFile` does not read — its own `OUTSTANDING.md` entry). Files
  from either are indistinguishable from a Resources drop and WILL be
  included. Bounded rather than fixed: documents are always taken first
  (below), so nothing can crowd out the brief, and D.O.G.'s File roles list
  names every file it is using. Closing it properly needs a column that says
  "filed as deck source material", which C3 did not take.
- ⚠️ **On Local Server the entity check is weaker than it looks.** The Express
  upload route writes `phase_id`, `asset_id` and `task_id` and drops
  `scene_id`, `shot_id`, `level_id` and `experience_id`, so "no entity" there
  can mean "the route discarded it". Narrow in practice — that backend's entity
  FileManagers write the *managed* store, which `listFiles` never returns — but
  real when the renderer runs without the preload bridge.
- 🚨 A writer that KNOWS it is writing an attachment must therefore leave the
  row recognisable. `documentKindFor()` is total by construction: media →
  NULL, anything else → the detected kind **or `'other'`**. Using
  `detectDocumentKind(name) || null` — which is what all three writers did at
  first — writes NULL for a PDF whose name matches none of its heuristics, and
  the file then uploads, lists in the grid, and is invisible to generation.
  Measured, not reasoned about: `polarityRoundTrip.test.js` caught it on a
  file called `legacy.pdf`.

**What D.O.G. reads back, and the bound.** It lists the rows, filters them,
then DOWNLOADS each body through `adapter.downloadFile` and rehydrates it —
text as text, binary as base64 with the data-URL prefix stripped. Without that
step a cloud attachment uploads perfectly and contributes nothing to
generation, which is worse than the loud refusal it replaced. Bounded at
**20 files and 32 MiB in total**, because `files` holds a project's whole
production tree; anything over the budget is skipped rather than truncated,
and the panel states how many were left out.

🚨 **The budget is spent DOCUMENTS FIRST, then media, each newest-first**
(`orderAttachmentCandidates`). A single date sort spends it on whatever
happens to be newest, which on a working project is media — so what the bound
costs is visual reference material and never the source material the deck is
about.

**The legacy arrays are still read.** `project.documents[]` /
`visualAssets[]` are never written any more but are still merged into both the
Resources list and D.O.G.'s source set on every backend, so nothing an
existing local project had was lost. Moving them is a deliberate one-time
action: **Settings → RABBIT → "Move deck attachments into project files"**,
dry run required first, and each entry cleared from the array only after its
upload returns — so a file whose upload failed stays, and a re-run moves
exactly what is left. ⚠️ The row is saved once per project, after its last
attachment: a run STOPPED inside a project (the app quit) has saved nothing for
it, and the next run uploads that project's already-moved files a second time
(`docs/OUTSTANDING.md` F12-21; this sentence said otherwise until 2026-11-19).

**No size limit (her ruling of 2026-11-19).** Until then a file over 32 MiB was
listed and left where it was. The limit had been sized to fit a base64 upload
inside the 50 MB JSON body, and uploads have streamed since 2026-09-11 (F12
removed the base64 route); its other reason named a D.O.G. budget no code
applies (OUTSTANDING N1-01). F12 measured that it could only ever hold back a
single attachment between 32 and about 37 MiB, because a legacy attachment is
base64 on the project row and that row is still saved through the 50 MB limit,
and she ruled in F12's chat, verbatim: "Remove the limit" (OUTSTANDING F12-01,
closed). Every old attachment moves now; the report has no "too large" line.
D.O.G. still warns, as before, that the AI may refuse a PDF over 32 MiB or a
picture over 10 MiB, so a moved file that large gets that warning there. The
budget of "20 files and 32 MiB in total" stated above is not applied by any
code today (OUTSTANDING N1-01).

**Two CORE flags with opposite defaults**, deliberately not unified — see
§17's "Correctness" note. `runAttachmentMigration` is the one place they meet
and it carries `isCore !== false` across explicitly.

🚨 **A NEWLY WRITTEN ATTACHMENT IS CORE** (`NEW_ATTACHMENT_IS_CORE`), because
that is what the legacy writer produced: it never set `isCore`, and D.O.G.
reads a missing flag as CORE. Review round 1 found this bundle's first version
writing `false` there, which turned an identical gesture — drop a brief on
Resources — from "a primary source of truth for what this project IS" into
"supporting reference material only", silently. Both measured polarity diffs
stayed at zero throughout, because both covered the READ path and the
migration and neither covered the WRITE path.

⚠️ **`is_core_definer` is shared with RABBIT's Files views, and that is the
whole of it — it does NOT reach intake.** Review round 1 added a paragraph
here claiming a Resources drop became an intake candidate; review round 2
traced it and found it false. `IntakeWizardView` keeps its files in local
state, populated only by `IntakePrepare` from a picker as staging objects
carrying a `dataUrl`, and `runIngestion` needs that `dataUrl` to extract text.
A `files` row has none, and no code path puts one in that list. Left here as a
correction rather than silently deleted, because "measured" was claimed for it
and it had not been.

### 12.9 Expense receipts are money (Track C / C4, migration 0076)

An expense receipt is gated exactly like an invoice. `BudgetView`'s expense
form uploads through `adapter.uploadFile(projectId, { financial: true }, file)`
— **one key**, and it is genuinely one key because `uploadFile` spends
`scope.financial` three times inside a single function:

- the reserved **`INVOICES`** third path segment, which is what the four
  `rabbit_files_money_*` storage policies key on and what the four base
  `rabbit_files_*` policies negate — the **blob** gate. ⚠️ Review round 1
  corrected this sentence twice over: it named `rabbit_files_invoices_*`, a
  family **0042:212-214 dropped and replaced**, and it said *three* base
  policies where 0042 creates four (`_select`, `_insert`, `_update`,
  `_delete_own`) — eight in all, the count 0042's own post-condition asserts.
  The predicate is `NOT public.rabbit_money_segment(seg 3)`, i.e. `INVOICES`
  **or** `FINANCE` in **any case**, not a literal `'invoices'`;
- **`files.is_financial`** — the **row** gate (0038);
- the **Supabase pin** — a money body never leaves Petal's bucket whatever
  storage the workspace selected (0050's `files_money_provider_chk`). This one
  is `supabaseAdapter`'s alone; Local Server writes to the customer's disk with
  `storage_provider: 'local_server'`.

Local Server reads the same flag and writes the body into the project's
invoices directory, so both write-capable backends gate on one word.

**Legal files (post-overhaul S4b, 0088) are the same gate reached by the
folder alone.** `uploadFile(projectId, { type: 'project', legal: true }, file)`
spends `scope.legal` in the same three places: the reserved **`LEGAL`** third
segment (the blob gate — `rabbit_money_segment` now lists it), `tags: ['legal']`
on the row, and the Supabase pin (`fileProviderFor(..., { financial: true })` —
Legal bodies never reach a customer bucket or the NAS-backed cloud provider).
It does NOT set `is_financial`: a Legal file is not an invoice. The **row**
gate reads both axes instead — the four `files_*` policies carry
`(NOT public.file_row_is_money(is_financial, storage_path) OR
public.can_access_project_money(project_id))` in USING and WITH CHECK, where
`file_row_is_money` is the flag OR the third segment is a locked folder (0050's
two axes, now the row's too). Two CHECKs make Legal a fact fixed at upload,
Audrey's *"its just the folder that is locked"*: `files_legal_folder_chk` (the
`legal` tag ⇔ the `LEGAL` segment, so a tag can neither be added nor removed
later and a path cannot cross the boundary without it) and
`files_legal_not_core_chk` (a Legal file is never Core — Intake and D.O.G. read
core files as context every member sees). The client mirrors it: `uploadFile`
asks the database `rabbit_money_segment('LEGAL')` (only a `true` is
remembered, so a database migrated mid-session is picked up; one without 0088
answers false, and the Legal option is greyed with one sentence), refuses
a Legal upload by someone without the money gate before a byte moves, and
refuses Legal + financial together. `fileTags.tagSettable` never lets anyone
tick Legal (or Finance); the file window shows it as a locked fact. On the
**Local Server** (no roles) a Legal upload goes into a real `LEGAL` folder
beside `INVOICES` (an invoice or a receipt is filed in the INVOICES folder
row since M1-L7, 2026-10-30), the row's tag is the fact, and the PATCH routes
(`electron/projectFilePatch.cjs`) refuse adding or removing it or making the
file core — the UI says once that this backend cannot enforce who sees the
folder and that it can be locked on the NAS.

**What review round 1 added (0088 §3c, §3d, §5b; S4b, 2026-10-01).** Three
more rules, each measured open on dev before it was written:
`reserve_upload_bytes` refuses a key under a locked folder
(`rabbit_money_key`) to anyone without the money gate, in its FIRST refusal
and before the quota exemption — otherwise the definer sweeps and the
active-path unique index answered whether a guessed Legal key existed.
`files_money_key_chk` makes a row whose third segment is locked a real
`projects/{id}/{SEGMENT}/…` key, so the row's gate (`split_part`) and the
events' and objects' (`storage.foldername`) can never disagree. And
`trg_files_legal_fixed` (BEFORE UPDATE OF `storage_path`) refuses any change
to whether a row's path is under `LEGAL`, in either direction, for anyone —
one UPDATE that moved a Legal row out and dropped its tag had satisfied the
CHECK and declassified it. On the desktop, `electron/legalFiling.cjs` is the
one place that decides where a Legal body lives (the project's `LEGAL`, or
with no project folder the internal project directory's `LEGAL` — never the
ordinary files directory), where it is read from, which S4a-period `legal`
labels are stripped on read, and that relink never takes an invoice or a
Legal file. The desktop→cloud migration (`src/cloud/migrate/runMigration.js`)
puts a Legal body under `LEGAL` and an invoice's under `INVOICES` — and only
where the cloud locks `LEGAL`; before round 1 it put every body under a
`files` segment every member could read. Since M1 (2026-10-27) it files each
row in the folder the desktop shows it in, and a Legal file in none (its
LEGAL node has no row, as the cloud's own upload files it); since Audrey's
ruling of 2026-10-29, an invoice or a receipt the desktop shows at the top
goes into INVOICES, where 0041 means invoice files to sit. Since her ruling
of 2026-10-30 the cloud's own upload files an invoice or a receipt with no
folder of its own there too (`uploadFile`; `docs/OUTSTANDING.md` M1-L6,
closed).

**What review round 2 added (0088 §5c, §9b).** `trg_file_events_money` flags
every `file_events` row at INSERT by 0074's `file_event_is_financial`,
whoever writes it — the hourly `sweep_abandoned_uploads` wrote its
`upload_abandoned` certificate unflagged, so an abandoned large Legal upload
(or invoice) was named to every project reader. `workspace_upload_reserved_bytes`
sets aside only the CALLER's own reservation for the key being weighed —
`rabbit_petal_storage_ok`'s path argument had answered anyone whether a
guessed key was reserved, and for how much. On the desktop the S4a-label
clean-up runs once per project (`bundle.legalLabelsSettled`). The Projects
page lists Legal files to the people the database gives them to, with the
Core box locked — it is where a project file is deleted. Left open, put to
Audrey: a money-cleared person can rename a Legal OBJECT out of `LEGAL`
through the Storage API (OUTSTANDING S4b-10).

**S4d (0092, 2026-10-09): the Legal gate of its own.** "Same as money files
for now" ended with Audrey's 2026-10-08 answer, "Also workspace managers,
without taking a seat." `public.can_access_project_legal(project)` =
`can_access_project_money(project)` (called, not copied) OR `current_app_role()
= 'manager'` with 0037's hop copied whole (the project in the caller's own
workspace by the projects row, a live membership) and 0072's privacy arm
through `passes_project_privacy` (0082); COALESCEd, so never NULL. Three
classifiers tell a Legal thing from a money thing, each a subset of its
twin so a Legal key stays locked: `file_row_is_legal(flag, path)` (under
LEGAL and NOT `is_financial`), `rabbit_legal_key(obj)` and
`file_event_is_legal(old, new)`; `files_legal_not_financial_chk` makes a
Legal row never an invoice, so the row's gate and its object's cannot
disagree. Every closure 0088 made through the money gate asks the Legal gate
for a LEGAL row, key or event and the money gate for everything else: the
four `files_*` policies and the eight money storage policies (`… OR
(file_row_is_legal(…) AND can_access_project_legal(project_id))`),
`log_file_downloaded`, `reserve_upload_bytes` (the Legal clause inside the
FIRST refusal, same words, same code), `fn_trash_authz`, `edit_history`
(a second snapshot column `is_legal`, set by a verdict function of its own,
`edit_history_file_is_legal` — Legal only when EVERY (flag, path) pair the
entry carries is a LEGAL path with no flag, so an unflagged FINANCE or
INVOICES row's history is never Legal — beside 0088's classifier, whose
signature is untouched so that 0088 stays replayable; the Legal arm on
`edit_history_select`) and `file_events_select` (above). S4b-10 now reaches
the Legal audience too: a workspace manager passes the money UPDATE
policy's USING for a LEGAL key and the base policy's WITH CHECK for an
ordinary one, so they can rename a Legal object out of `LEGAL` as a
money-cleared person could (OUTSTANDING S4b-10, dated note).
Unchanged and said so: `fn_realtime_broadcast` (a Legal row is still never
broadcast — one topic, no per-recipient filter), `trg_file_events_money`,
the reserved-bytes meter, the quota exemption and `files_money_provider_chk`.
🚨 **Money does not widen** (D8): post-condition 12 pins
`can_access_project_money` to 0037's body (no app-manager leg, no Legal
predicate) and suite 95 probes a workspace manager — with a member seat and
with none — against every money closure. The client mirror is
`canSeeProjectLegal` (`projectRoleMatrix.js`) beside `canSeeProjectMoney`,
differing on exactly the three app-manager rows; Add as Legal, the cloud
adapter's pre-upload check (`can_access_project_legal` over RPC, never the
money RPC) and the dev fixtures (`?fixtures=manager`) read it, and
`projectLegal.test.js` pins on the source that every Legal site asks it and
no money site does. There are
exactly two: `adapters/index.js` registers three adapters and Google Drive's
`uploadFile` is `readOnly()` — a function that throws (`googleDriveAdapter.js:267`)
— so Drive cannot write an ungated receipt because it cannot write at all.
⚠️ Nothing pins that, and C4 did not check it; a session that ever gives Drive
a write path must revisit this section. No `lineId` is passed — the create form
has no expense id yet, and **the edit path does not pass one either** — so
`uploadFile` falls back to `projectId` (`supabaseAdapter.js:1184`). That
fallback is not *documented*: the `UploadScope` typedef (`adapters/index.js`)
lists neither `lineId` nor, more importantly, **`financial`** — the key this
whole gate turns on is absent from the only contract describing the argument.
The gate is the THIRD segment; the fourth is only organisation.

🚨 **A consequence C4 did not name: a receipt BECAME EXEMPT FROM THE STORAGE
QUOTA.** ⚠️ This paragraph is in the PAST TENSE throughout: it describes the
state between C4 and 0078, and review round 2 found it still written in the
present after 0078 had closed it. The RESTRICTIVE `petal_storage_quota_insert`
(0055) then read `bucket_id <> 'rabbit-files' OR rabbit_quota_exempt_path(name)
OR rabbit_petal_storage_ok(...)` — **the live arm 2 is now
`rabbit_quota_exempt_object(name, metadata)`, and 0078's post-condition 6b
raises if `rabbit_quota_exempt_path` appears in the policy at all** — and
`rabbit_quota_exempt_path` is true for any money segment. Before C4 a receipt's
third segment was `project`, so it was weighed and could be refused; C4 made it
`INVOICES`, so **the quota could no longer refuse a receipt at any size**.
Meanwhile `workspace_petal_committed_bytes` had no exemption clause, so those
bytes still consumed the allowance that refuses ordinary media. 0055 justified
the exemption on the premise that money paths are tiny — one invoice PDF per
budget line — and `BudgetView`'s picker is `<input type="file" multiple>` with
no `accept` and no size cap. Not a security hole (0037 gates `expenses`, so
only money-cleared people reach it), but a billing one: a manager **could** burn
a workspace's storage without limit and without refusal. **Bounding the
exemption by object size was a pricing decision. Audrey ruled on it on
2026-09-09 and 0078 is that ruling** — a new migration in 0055's family, NOT an
edit to 0055. ✅ **FIXED by migration 0078 on 2026-09-09**, on Audrey's ruling
of that day: BOUND THE EXEMPTION BY SIZE — not cap the picker, and not leave
it. A money path stays quota-exempt only below a threshold; above it the object
is weighed like any other and can be refused. **See §12.10**, which also
records the enforcement site this paragraph did not know about.

**Why this was a bug and not a gap.** `public.expenses` is one of the five
tables 0037 gates on `can_access_project_money()`, so only a workspace admin or
a project manager can read — or create — an expense at all. The receipt,
meanwhile, was uploaded with `{ type: 'expense' }`, and **`scope.type` is read
by nothing** in the tree: not `supabaseAdapter`, not `localServerAdapter`, not
the Express server. The scope was therefore empty and the receipt landed as an
ordinary project-level file readable by every project member. The amount was
manager-only and the receipt stating the amount was not. 0038's column comment
had said "an invoice or receipt" since the day it was written; only the receipt
half was ever wired.

A consequence worth knowing: because a receipt is now financial, it is also
excluded from D.O.G.'s attachment set (§12.8b) and from the Resources list,
which both drop `is_financial` rows. That is the same rule C3 pinned for
invoices, not a new one.

🚨 **What migration 0076 did NOT close, and cannot.** It marks every existing
receipt financial — a `files` row whose id appears in some `expenses.file_ids`,
the only `file_ids` column in the schema — and backfills their `file_events` so
the activity stream cannot serve the history of a row the reader can no longer
see. Two residuals remain, both **counted and reported by the migration at
apply time** rather than left invisible, and both empty on dev and staging:

1. **Row gated, blob not. Closed by 0115 (MO1).** Until then the base storage
   policies keyed on the PATH segment and never consulted `is_financial`, so a
   pre-existing receipt's object stayed readable under its container segment by
   anyone already holding the path. Since 0115 a key a row names answers to that
   row as the caller reads it, so a member who cannot read the receipt's row cannot
   read its copy (suite 78 probes 60 and 62). The object still sits under its
   container segment; nothing needs to move it for this.
2. **A receipt on a customer's bucket cannot be flagged at all.**
   `files_money_provider_chk` refuses a financial row outside Supabase, so the
   backfill is scoped to `storage_provider = 'supabase'`. Without that scoping
   the migration ABORTS on the first such row with a 23514 — proven by breaker
   BM1, which kills the whole suite rather than failing an assertion.

**The standing diagnostic** for both (run it as `service_role`/`postgres` — see the note under it):

```sql
SELECT
  count(*) FILTER (WHERE f.is_financial
                     AND f.storage_provider = 'supabase'
                     AND NOT public.rabbit_money_key(f.storage_path)) AS blob_outside_money_segment,
  count(*) FILTER (WHERE NOT f.is_financial
                     AND f.storage_provider <> 'supabase')            AS ungated_on_customer_bucket
FROM public.files f
WHERE EXISTS (SELECT 1 FROM public.expenses e WHERE f.id = ANY (e.file_ids));
```

🚨 **Read the two columns differently — review round 1 corrected a false
invariant here.** This used to say "Both columns must be 0", which contradicts
the two residuals described above and would send an operator to "fix" a
documented, accepted state.

- **`ungated_on_customer_bucket` must be 0** on any environment whose receipts
  all live in Supabase. Non-zero is residual 2: those rows need their body
  moved before they can be gated at all.
- **`blob_outside_money_segment` counts receipts still under a container segment,
  not a fault, and since 0115 not an exposure either.** Every
  receipt 0076 backfills lands in this count by construction — 0076 computes
  exactly it as `v_blob_outside` and **reports it as expected output**, and
  suite 78 probe 55 asserts it is true of a backfilled receipt while probe 59
  measures the exposure directly. It is 0 only where no receipt predates 0076.
  A non-zero value is the backlog for the one-time body-mover, not a failure.

Run it as `service_role`/`postgres`: as an ordinary money-cleared role the
counts are RLS-scoped to that person's workspace, which is not the global
answer the prose implies.

A durable view over this query was deliberately NOT created: it would add a
second readable surface over the money table, which is the class of defect this
bundle exists to fix.

🚨 **Residual 3, which C4 did not name at all: Local Server receipts uploaded
before C4.** 0076 is a Postgres migration. The desktop keeps its own
`is_financial` in its JSON bundle (`electron/main.cjs`), and **nothing
backfills it and nothing moves those bodies into `INVOICES/`.** A receipt
uploaded on the desktop before this bundle therefore stays ungated forever —
still listed in Project Files, and still eligible as D.O.G. deck source
material, which is the literal defect this entry marks fixed. Unlike residuals
1 and 2 it is counted and reported by nothing. New desktop uploads are gated
correctly; only the existing ones are stranded. **On the way to the cloud it
is closed (M2, 2026-10-28):** the desktop → cloud migration routes a file by
being money — an invoice, or a receipt an expense's `file_ids` or an actual's
`file:<id>` attachment names — not by its own flag alone, so a pre-C4 receipt
lands under `INVOICES` with `is_financial` true, counted and said
(`RECEIPTS_GATED`; `runMigrationBins.test.js`, with its control: a file
nothing names stays an ordinary file). Measured on the fixtures first: both
receipts there were flagged, so the residual was zero there. On the desktop
itself the stranded copies stay as they were. **The receipts the night-3
build carried OPEN in the cloud are moved behind the gate by M3 (2026-10-28,
OUTSTANDING M2-L4):** the picture first (a legible JPEG of the receipt at
`<key>.jpg` in `rabbit-thumbnails` — moved, or removed when it cannot be
moved, never left open), then the object (`files/` → `INVOICES/`, the Storage
API's move under 0092's policies — measured as the admin and as a plain user
who is the project's manager; a plain member is refused on the object and on
the row, 42501 both), then the row's `is_financial`, `storage_path` and
`thumbnail_url` in one UPDATE (`files_money_key_chk` and `trg_files_legal_fixed`
agree, measured); a move that did not take is said with its reason among the
errors, the receipt stays open and the run is not done; a body moved before
the row changed (a run that stopped) is not moved again. Only past the money
gate, so the gate is the cloud's.

**Reading a receipt back.** Marking it financial removed it from both surfaces
that could open a file — `FileManager` and `ProjectsPage`'s **Project Files** table both
drop `is_financial` rows — so after the gate went on, the manager who uploaded
a receipt could see its name on the expense and open it nowhere. Review round 1
added the receipt's own surface: `ExpensePopup` now has an open control that
re-lists through the adapter and hands back a blob URL, the twin of
`InvoiceAttachment.handleOpen`. A money file's only surface is the record it
hangs off — that is the design, and it is now true of receipts as well as
invoices.

**The office server's walk never lists money or Legal (MO1, migration 0117).**
`network_share_locator_ok` refuses a money or Legal segment at any depth, `_DATABASES` (it
holds money JSON from `mirrorProjectDatabases`) and the `_Receipts&Invoices` family.
`electron/networkShare.cjs` carries the same lists as `SHARE_REFUSED_EXACT` and
`SHARE_REFUSED_SUFFIX`, and a test holds the two equal. A short name (`ABCDEF~1`) is refused
too, or the drive could answer to one for a money folder under a name no test would read. A
project's folder inside the drive under such a name is refused by the owner guard; a stored one
reads `no_folder` for its own project and stops nobody else.

### 12.10 The quota exemption is bounded by size (Track C, migration 0078)

**F7 (0137, 2026-11-13): how the meter finds a company's objects.** `workspace_petal_committed_bytes(ws)` (0073, restated by
0115 and 0137) counts the same bytes as before, in three arms. **1a**, for each of the company's projects, every object of
`rabbit-files` and `rabbit-thumbnails` whose key starts `projects/<id>/`, read as a byte range in collation "C"
(`>= 'projects/<id>/'`, `< 'projects/<id>0'`: '/' is 0x2F, '0' 0x30), a range an index led by `(bucket_id, name COLLATE
"C")` can serve; no test function runs per object to find them (`rabbit_object_incoming_bytes` still reads each counted
object's size). **Measured on dev (126 objects, 2026-11-13 04:24 UTC):** the planner does not take an index there, the
table being so small: 1a is a scan of `storage.objects` for each of the company's 7 projects (126 rows read 7 times), and
the 26.7 ms became 2.8 ms because `fn_try_uuid`'s sub-transactions are gone (23.0 of the 26.7 ms before); with sequential
scans switched off, 1a takes `objects_bucket_id_name_version_key` by range (9.6 ms). **1b**, 0115's first arm verbatim
behind a cheap test that keeps out every key whose second segment is the canonical spelling (0115 counts such a key
exactly when 1a does): a key whose second segment is spelled another way (upper case, braces, missing or extra hyphens
all name the project through `fn_try_uuid`, and the storage INSERT policies admit them, so a prefix alone would be a
quota bypass). It still reads both buckets of every company on every upload, but runs a regular expression per object
(about 5 µs on dev) where 0115 ran `fn_try_uuid`'s sub-transaction (about 0.2 ms) on every object: OUTSTANDING F7-05.
**2**, 0115's moved copies, unchanged. `rabbit_object_incoming_bytes(metadata)` stays the only size source. The split
leans on `storage.foldername(name)` being the name's segments less the last (storage-api's definition; nothing pins it):
were it ever to keep the last segment, a two-segment key `projects/<id>` would be counted by 0115's arm and not by 1a
(suite 139's two-segment plant is what would show it, on CI's storage version). 0137 installs the body under a
candidate's name, compares old and new for every company (and for NULL, and an id no company has) in one statement and
refuses on any difference, then replaces the function and pins its md5 (`67bd041258c73fecae5b4031357e42d2`), definer,
owner and grants. That comparison sees only the data present: on a database with no companies it compares nothing real,
and on a re-run the body with itself. Suite 139 carries the proof there: it plants every spelling and a moved copy against
0115's body (63,615 bytes for company A), with controls cut from the live body, each held to its exact wrong total (no 1b
30,787; no 2 57,471; `<=` 129,151; a `chr(255)` bound 47,231; one bucket in 1b 30,847), its cutting helpers reading the
body with carriage returns stripped.

Audrey's ruling, 2026-09-09, on the consequence §12.9 describes: **bound the
exemption by size**, rather than cap `BudgetView`'s picker. Migration **0078**
is that bound. Migration number taken with her explicit permission the same day
— the ledger had assigned 0078 onward to Track D, which has not started; Track
D now begins at 0079.

**The bound is one function.** `public.rabbit_quota_exempt_max_bytes()` returns
**26214400** (25 MiB), mirroring how `storage_free_tier_bytes()` (0055) is the
one definition of the free tier rather than a literal repeated at each site.
⚠️ **It is still DUPLICATED, and the first draft of this section said otherwise.**
That function is the one definition the PREDICATES read, but the figure is also
written out in `StorageSection.jsx`'s two banners and as a literal in suite 77
probes **55, 57, 60 and 61**. Moving the bound means editing the function FIRST
and then every one of those; **suite 77 probe 64 asserts the value** and is what
goes red if only the function moves.
It was chosen against the real populations: `PROJECT.json` measured 2,959 bytes
on staging, `FINANCE/RATES.json` is kilobytes, an invoice PDF is single-digit
MB and a phone photograph of a receipt is 2–12 MB. Against what it refuses,
the `rabbit-files` per-object ceiling is **53687091200 — 50 GiB** (measured on
dev), so for exempt paths the effective ceiling drops by a factor of 2048.

🚨 **THE EXEMPTION HAS TWO ENFORCEMENT SITES, AND §12.9 NAMED ONE.** This
was found while building 0078, not while planning it:

1. **`petal_storage_quota_insert`** (0055) — the RESTRICTIVE INSERT policy on
   `storage.objects`. Arm 2 is now
   `public.rabbit_quota_exempt_object(name, metadata)`.
2. **`public.reserve_upload_bytes`** (0073, bundle C1) — which returned NULL
   early for an exempt path, so nothing was reserved and nothing weighed. It
   now tests `public.rabbit_quota_exempt_bytes(p_path, p_bytes)`.

Site 2 is the one the client calls, from `supabaseProvider.js`, before any byte
moves. Bounding only site 1 would let a 5 GB receipt reserve nothing, upload for
ten minutes and be refused at commit — the exact failure bundle C1 was built to
remove. pgTAP suite 77 probe 55 is what catches that: with the policy bounded
and the reservation left unbounded, it is the only probe that goes red
(measured as breaker B3).

🚨 **BUT "BEFORE ANY BYTE MOVES" IS TRUE ONLY ABOVE 50 MiB, AND THE BOUND IS
25 MiB.** `reserveUpload` is called only inside `if (shouldUseResumable(body))`,
and `RESUMABLE_THRESHOLD_BYTES` is 52,428,800; `0073`'s header says it in one
line — "Only the RESUMABLE path reserves (bodies above 50 MiB)". So a money file
in **(25 MiB, 50 MiB]** loses the exemption, is never offered to site 2, transfers
in full, and is refused by site 1 at commit — the very shape site 2 exists to
prevent. Accepted rather than fixed: the bound binds correctly at both sites and
only the TIMING differs in that band; such an upload is seconds, not the ten
minutes C1 was about; ordinary media under 50 MiB has always been weighed only
at commit; and raising the bound to 50 MiB would double the billing exposure to
buy a cosmetic improvement. ⚠️ In that band the refusal is a raw
`petal_storage_quota_insert` RLS violation, **not** the friendly PT402 sentence —
`classifyUpload` is reached only from `FileManager`, never from the invoice or
receipt pickers. Walkthrough 13 step 3 says so, so the tester cannot report it
as a fault.

**The predicate, and why it is shaped this way.** `rabbit_quota_exempt_path`
(0055) is **unchanged** and is delegated to; it remains the one path
classifier, and suite 65's probes 13–17 on it stay green. The size axis is a
second, separately auditable predicate composed over it:

```
rabbit_quota_exempt_bytes(name, bytes)  = rabbit_quota_exempt_path(name)
                                          AND COALESCE(bytes, 0) <= rabbit_quota_exempt_max_bytes()
rabbit_quota_exempt_object(name, md)    = rabbit_quota_exempt_bytes(name, rabbit_object_incoming_bytes(md))
```

🚨 **`COALESCE(bytes, 0)` IS LOAD-BEARING: AN UNKNOWN SIZE KEEPS THE
EXEMPTION.** This is the opposite of the intuitive polarity and it is what
keeps 0055's **second** reason intact — the `FINANCE/RATES.json` mirror,
rewritten on every rates change — together with 0055's **separate fourth
exemption bullet**, the `PROJECT.json` manifest, rewritten on every project
change. Neither is about size. ⚠️ 0055's three reasons all belong to the MONEY
bullet, and the first draft of this section wrongly listed the manifest as one
of them; the real third reason is **"invoices are the paperwork by which a
company pays Petal"**, which 0055 calls the decisive one and which this
migration does override above the bound — see the paragraph below. A bare
comparison yields NULL when metadata carries no size, and **under a RESTRICTIVE
policy a NULL DENIES**, so every such write would fail with a symptom
indistinguishable from the bound working. Suite 77 **probe 63** is the probe
that goes red if someone "tidies" the COALESCE away (measured as breaker B2),
and **probe 62** is the precondition that makes it able to.

🚨 **WHY OVERRIDING 0055's DECISIVE REASON IS RIGHT, ABOVE THE BOUND.** Reason
three protects a company's ability to send the paperwork that pays Petal. A
genuine invoice or receipt is single-digit MB, so 25 MiB never locks that
paperwork out in practice. What reason three was never meant to protect is a
50 GiB object under an `INVOICES/` segment — and because
`workspace_petal_committed_bytes` counts those bytes with no matching
exemption, such an object does not merely go unrefused: it consumes the
allowance that refuses the company's own media. Left unbounded, reason three
stops protecting billing and starts breaking the product it was written to keep
working.

⚠️ **AND THE COST, STATED RATHER THAN HIDDEN: the bound applies to the mirror
and manifest arms too**, because `rabbit_quota_exempt_path` is ONE predicate and
0078 bounds the predicate rather than the segment. The FIRST INSERT of a
`PROJECT.json` or `FINANCE/RATES.json` larger than 25 MiB on a full or suspended
workspace would be refused — the "corrupted folder view" 0055 wrote its
exemption to prevent. The exposure is small and bounded: the manifest measured
2,959 bytes, the mirror is kilobytes, both are written by WILSON rather than by
a person, and after the first write the manifest is an upsert — an UPDATE this
INSERT-only policy does not govern. A machine-written bookkeeping file that
reached 25 MiB would be a defect worth surfacing rather than silently exempting.
**Suite 77 probe 57 pins this deliberately**; if the manifest and mirror should
stay unbounded instead, the change is to split the predicate and that probe is
where to start.

Failing open on an unknown size is safe because authorisation happens twice
(0057): the tus permission phase carries `contentLength`, which a client could
suppress, but `completeUpload` writes the row with metadata **authored by
storage-api** including a true `size`. So a forged first phase buys only that
the bytes move before the refusal — not a bypass. `rabbit_object_incoming_bytes`
reads both keys, so the bound applies at both phases; suite 77 probe 61 pins
the `contentLength` arm.

**What this deliberately does NOT do**, stated so it is not rediscovered as a
defect:

- An oversized money file is **not rejected outright**. It loses the
  EXEMPTION and becomes subject to the ordinary quota, so it still uploads
  whenever the company has room. "Bounded" is not "capped"; that is the
  difference Audrey chose.
- A money file **under** the bound still consumes the allowance without being
  refusable, because `workspace_petal_committed_bytes` counts it and gains no
  exemption here. The asymmetry is deliberate and is now bounded at 25 MiB per
  object instead of unbounded. Exempting small money files from the METER would
  raise every company's effective quota, which is a pricing change nobody asked
  for.
- The INSERT-only limit of 0055/0057 is unchanged: an upsert reusing an
  existing key becomes an UPDATE, which this policy does not govern.

**The Admin Terminal copy carries the bound.** `StorageSection.jsx`'s suspended
and at-ceiling banners said invoices, finance files and the manifest "still
save"; they now say "still save if they are under 25 MB", because after 0078
the unqualified sentence is false. ⚠️ The figure is duplicated from SQL, as
"30 days" already is in the same banners; if the bound moves it moves in
`rabbit_quota_exempt_max_bytes()` first, then in those two sentences **and in
suite 77 probes 55, 57, 60, 61 and 64**.

**Verification.** pgTAP suite **77 at 67/67** (probes 54–67 are 0078's), each
proven by a breaker. On the predicate: **B1** dropping the size axis reddens the
refusal probes (55, 57, 60, 61) and nothing else; **B2** removing the COALESCE
reddens only 63; **B3** bounding the policy but not the reservation reddens only
55, which is what proves the two-site claim rather than asserting it. On the
post-conditions, added in review round 1 after it found that a substring check
could not tell a polarity inversion apart: **B4** inverting the bucket arm to
`bucket_id = 'rabbit-files'` fires post-condition 7, and **B5** negating the
exemption arm fires post-condition 6a — both passed the original `LIKE` form. Probe 10 of that suite asserted "a 5 GB invoice is not
refused" and was true until 0078; it now uses a real invoice's size and says so
in place, because a probe that silently loses its teeth is how a gate stops
being a gate.

## 13. The three tools, the shell, and the agent

### 13.1 D.O.G. — Deck Outline Generator

`src/tools/deck-outline-generator_v0.514/`. One large component
(`DeckOutlineGenerator.jsx`) plus a layout visualiser, a parser, exports, and a
prompt set. **D.O.G. is not part of the agent system.**

**Pipeline**: uploaded files and/or the open RABBIT project's attachments →
assembled into a message array → one of eight `callAI()` calls → a
marker-delimited text response → split into slides by `splitSlides()`, which
frames each slide and has `correctGeometryIconOrder()` fix icon-above-title
stacking on title layouts → held as tabs → `parseSlideContent()` extracts
TITLE, SUBTITLE, LAYOUT STRUCTURE, COPY, VISUAL STYLING, REQUIRED ASSETS and
COMPONENT GEOMETRY wherever a slide is drawn or exported.

**One reading of the slide format** (`parser.js`, F6): `slideHeader` and
`slideTitle` are the header and the title for generation
(`parseOutputToPages`) and `parseSlideContent`; `frameSlide`, the 63-`═`
frame, is shared by generation and the History import, which keeps its own
header and title readers; `parseAssetLine` reads an asset line for the placed
assets and the image prompts. Generation and the import still accept
different shapes (`splitSlides(text, { as })`): where their copies disagreed,
unifying them would have changed an output, so each kept its reading, pinned
side by side in `parser.test.js` and recorded as OUTSTANDING F6-01 to F6-06
(generation loses the body under a ruled `[LAYOUT TYPE: …]` header; the
import runs a `SLIDE #X` slide into the next; and four smaller ones). The
visualiser reads its asset frames its own way.

The eight calls: theme colours, single-slide generation, single-slide
regeneration, full-deck generation (with up to 3 **continuations** when
`stop_reason === 'max_tokens'` — a continuation loop, not an error retry),
AI rewrite, rewrite redo, image prompts, and a deck visual description. The
rewrite and its redo send one request (`rewriteRequest` in
`prompts/rewritePrompts.js`, F6), each under its own model key; the "deck
context plus the first two text uploads" excerpt is `deckExcerpt` there,
also used by the theme colours.

**Exports**:

| File | Contents |
|---|---|
| `{deck}_DECKOUTLINE.md` | All slides, `═`-delimited, page-sorted |
| `{deck}_VIS_DECKOUTLINE.md` | Adds a DECK SUMMARY header (title, page count, selected theme colours, visual description) and an ALTERNATE THEME COLORS footer |
| `{deck}_IMG_PROMPTS.md` | Per-asset image-generation prompts grouped by slide, from a dedicated call |
| `{proj}_VIS_ASSETS_{NN}_{name}.{ext}` | The raw placed asset files, decoded from their base64 content |
| `{page}_{title}.md` | The currently-open single slide |

The output format is **locked by default, not immutable**: the format and
system-prompt textareas are editable state gated behind `formatTabLocked` /
`promptsTabLocked`, both defaulting to `true`, with a Lock/Unlock toggle.
Since F6 (REV-04, her answer "Make them work") the two Generation Rules boxes
and the Single Page and Full Deck Export Schema boxes are what single-slide
and full-deck generation send (`composeSinglePageInstructions`,
`composeFullDeckInstructions`: the rules with `{{EXPORT SCHEMA}}` where the
format goes, the single-page format with `{{SLIDE NUMBER}}` and
`{{LAYOUT NAME}}`), starting from exactly the text sent before; Regenerate keeps
its built-in rules; the Visual Deck and Image Prompt schemas are the layouts of
files D.O.G. writes, read-only. Edits last until WILSON restarts. Treat
the three canonical filenames and their structure as a contract — downstream
tooling consumes them.

**Slide geometry** (the generation rules' COMPONENT GEOMETRY rule, in the
Generation Rules boxes' text; `prompts/rules.js`, an older copy that was never
sent, is gone since F6): canvas **720 × 405 pt**; margins 36 pt
left/right, 30 pt top, 35 pt bottom, 15 pt gutters; safe area x ∈ [36, 684],
y ∈ [30, 370] (648 × 340 pt of content). Frame types: `image_placeholder`,
`video_placeholder`, `infograph_placeholder`, `timeline_placeholder` (all
requiring an aspect ratio), `icon_placeholder`, and `background_image` (always
the full 720 × 405). Per-layout coordinate recipes exist for all 15 layouts,
and a boundary rule requires every frame to satisfy
`x ≥ 36, y ≥ 30, x + width ≤ 684, y + height ≤ 370`.

> **The COMPONENT GEOMETRY JSON is generated and exported but has no in-app
> renderer.** Its real consumer is external — a Google Slides automation
> extension that draws placeholder frames on real slides. `LayoutVisualizer.jsx`
> deliberately re-derives its own approximate layout from the layout type and
> asset aspect ratios; it never reads the AI's x/y/width/height values. Do not
> "fix" the visualiser to consume the JSON without knowing that.

**The preview draws for its own props (F4, 2026-11-13).** `LayoutVisualizer`
is exported under `React.memo`, and D.O.G. hands it twelve props that stay
the same object across a render that changes none of them:
`onContentChange` and `onRefreshColors` are callbacks D.O.G. keeps stable
on purpose (the second through a ref, because `generateAIThemes` changes with
every letter of the deck context). A new function written in the
`<LayoutVisualizer` tag undoes the memo: `App.focus.test.jsx` types in the
deck context box with a slide in the preview and holds the preview at no
render. The two placeholders (`ImagePlaceholder`, `IconLogoPlaceholder`)
stand at module level, so a frame is a component of one type for its life
(declared inside the render they were two new types each time, and every
frame was built again); they read the frame ink, the slide's ground and the
pictures' measured shapes from the `PreviewPaint` context. A placed picture
is drawn from ONE object URL per picture object, shared by every frame that
shows it and revoked a turn after the last such frame goes (a dev build's
double mount and a picture moving between frames keep it); where the page
cannot make one, the frame takes the `data:` URL as before. `placementAssets`
defaults to the module's frozen `NO_ASSETS`: a `[]` default was a new list at
every render, the pictures-measuring effect depends on it and sets state,
and the duplicate resolver, which passes none, looped ("Maximum update depth
exceeded", OUTSTANDING's P1-16, closed by F4).

**Attachments — today's behaviour, stated precisely because it is a known
gap.** `projectFiles` skips any document or visual asset that lacks an inline
`content` data URL, silently and with no error. In **local** mode every upload
is read via `FileReader.readAsDataURL`, so `content` is always present and
attachments work end to end. In **cloud** mode the Supabase adapter strips
`documents` / `visualAssets` from every project write and **throws** when a
patch actually carries attachment data — so cloud attachments are refused at
the write layer rather than silently lost. `adapter.downloadFile` exists on all
three adapters and has **zero call sites** anywhere in the repo. Re-homing
attachments onto the `files` table was scoped for S17 and **explicitly
re-owned to post-1.0** — it is a migration plus five wiring changes, and the
session that would have done it was reset to consolidation. The traps are
catalogued in `MASTER_PLAN.md` §6 #31 — including the polarity trap that
D.O.G.'s `isCore` defaults **true** while `files.is_core_definer` defaults
**false**, so a naive 1:1 mapping would flip every previously-unmarked file
from CORE to REF and change generation output.

**References (post-overhaul DG1, 2026-10-16) — supersedes the paragraph
above.** Choosing a project no longer sends its attachments: it sends only the
project's title and description, and the person ticks what else the deck
reads in the **References** card (card 1's lower part since DG4, below;
`references/`: `referenceModel.js` pure,
`useReferences.js` the I/O, `ReferencesCard.jsx`, `ReferencesPicker.jsx`) —
R.A.B.B.I.T. items (assets, scenes, shots, levels, experiences, tasks, phases,
milestones), files, and the person's own Dashboard notes (read through
`src/components/Dashboard/noteText.js`, the Notes page's own editor, never
`body_preview`). Bodies are read only at Generate or a Preview
(`resolveForGeneration`, which lists the pool again through the same gate
first), cached per file; Legal and money files and trashed rows are never
offered (`isDeckReferenceFile`), nor a file D.O.G. cannot read
(`readableType`: PDF, text, JPEG/PNG/GIF/WebP, video for placement). Nothing
chosen is written to the computer. The items' and notes' words travel as one
text source through `buildSourceParts`. A meter estimates the size (a PDF by
its pages) and warns past what the full deck's model can take (DG7, below; a
fixed 200,000 tokens until then); it never blocks. The two Core
polarities moved with the readers into `referenceModel.js`, unchanged; D.O.G.
no longer writes a file's Core mark (R.A.B.B.I.T.'s Files table does). Design:
`docs/design/DOG_REFERENCES_DESIGN.md`; walkthrough 75.

**The AI's file store, and letting go of it (post-overhaul FX12,
2026-10-25; was OUTSTANDING DG1-03).** A PDF, a picture or a text over 256 KB
goes to Anthropic's Files API through `ai-files` (S19's 546 fix) under the
platform key, which backs all three environments and every company, and
travels as a `file_id`. D.O.G.'s cache (`aiFileCache.js`) keeps each id with
its owners (`upload:<id>`, `ref:<key>`, or `generation` for the references'
own text) and its upload time: an id no picker upload or chosen reference owns
any more is deleted (never while a generation runs, never because one ended:
re-generation and the continuation loop reuse it); an entry past 20 h is
uploaded again; a call the store refuses for a gone file (MEASURED: HTTP 404
`not_found_error` naming the id, refused before inference) uploads that file
again once (`retryWithLiveFiles`). Sign-out and the desktop's close let go of
everything (`releaseAllAIFiles` in `src/cloud/aiFiles.js`, `keepalive`); the
close WAITS for the answer, bounded at 4 s, because a keepalive request sent
from `pagehide` dies with the Electron app whenever its CORS preflight takes a
round trip (measured); a browser tab's `pagehide` is the web build's path.
Every upload asks `expires_in_seconds` = 24 h (honoured under the beta header,
measured), which bounds any miss. `ai-files` `DELETE` takes a member's OWN ids
(a short list) and, with `{ sweep: true }` and the admin guard, a workspace's
files older than 24 h; `GET` lists this workspace's (a member: their own),
looked up by `ids[]` so another company's metadata is never fetched;
`operator-ai-files` reads the platform key's whole list as counts and sweeps
across this environment's companies. The only line between "ours" and
"someone else's" is this environment's upload rows (WIL-6001, `tool:
ai-files`, no `stage`), and a row counts only when it BINDS to the stored file
(its recorded size and type equal the store's, written within five minutes;
measured 229 ms), since 0021 lets any member insert app_events rows; where
rows of several workspaces bind the earliest wins (a forger is later), and a
file no row names (another environment's) is left alone. The rules are
`_shared/aiFileStore.ts`; every deletion leaves a WIL-6001/6002 certificate
with a `stage`, always in the `admin` stream (members cannot insert it), and a
404 is `gone` only when such a certificate already says this workspace
deleted the id and the caller's row is the earliest naming it (otherwise
`not_found`: no oracle). Ids a lookup finds missing are noted once (a quiet
`absent` row) and never asked about again; a lookup batch the store refuses (it
refuses an id it cannot parse, measured) is split down to that id. The new
routes spend their own rate buckets (`ai-files-manage` per caller,
`ai-files-list` per workspace), never the upload's. **F7 (0137):** a sweep, the
workspace's or the operator's, lists the store and reads the rows ONCE: what it
reports as left is that starting listing less the ids whose delete answered
`deleted` (2xx) or `gone` (404), the two outcomes a delete certificate makes the
next list skip (`pooled` answers in the order of its items, which this rests on).
So it is the run's starting snapshot less what the run removed: an upload made
during the run (or, for the operator, another environment's traffic on the shared
key) is not in it, and a delete that timed out after the store had acted still
counts as remaining. It can only over-count; the next list, or Refresh, corrects
it. The rows these reads look for have two indexes of their own:
`app_events_file_id_idx` on `context->>'file_id'`, over every row (a partial one,
on the AI rows only, was taken by the planner for that predicate alone and made
readAbsentNoted 2.4 ms become 78 ms in the rehearsal), and
`app_events_ai_files_ws_id_idx` on `(workspace_id, id)` over every ai-files
`WIL-6001` row (uploads and certificates alike), with statistics on
`context->>'tool'`. PostgREST sends the JSON key and every value as parameters,
so an index on the expression serves only a **custom** plan, one planned with the
values in; a **generic** plan cannot match it. Real calls do use them: across one
smoke run on dev (2026-11-13, 04:27 to 04:30 UTC) `app_events_ai_files_ws_id_idx`
went from 1 to 36 scans and `app_events_file_id_idx` from 2 to 11 while
readUploadRows ran 27 times. **But readUploadRows takes the generic plan from a
connection's sixth call** (under `plan_cache_mode` auto PostgreSQL keeps a custom
plan only while its estimate is the cheaper): measured on dev, prepared as
PostgREST sends it, as service_role, 0.75 ms for the first five calls (the new
index), then a walk of `app_events_pkey` with a filter, 4.3 ms for dev's busiest
company and 6.9 ms for a company with no AI rows (the whole 14,294-row table
walked), a plan that grows with the table (OUTSTANDING F7-13). readCertifiedGone
(2.2 to 2.9 ms) and readAbsentNoted (1.3 to 1.5 ms) kept their custom plans.
**Timed whole, the gain is small at dev's size.** The statement as PostgREST sends
it, its JSON reply included, on a quiet dev (05:11 UTC), against the old shape
timed the same way (the two indexes and the statistics dropped inside a
rolled-back transaction, 05:15 UTC): readUploadRows 5.1 ms for the first five
calls and 8.6 ms after, the old shape 8.9 and 8.5; readCertifiedGone 5.7 against
6.0; readAbsentNoted 1.85 against 1.85. The 44 ms live mean before 0137 was taken
under CI's load on dev and stale statistics, not the old plan's cost. The
indexes are for a large `app_events`, where a company's AI rows stay few while
the table grows; the generic plan cannot use them even then. Suite 139's
#54 states the generic plan as measured; `src/cloud/edgeSweeps.test.js` drives
both sweeps, a run a 429 ends among them (and, for ai-files, a company key that
cannot be read at the delete), and holds `after` to the next list or summary.
Uploads reach the store
under a neutral name (`neutralFileName`: `document.pdf`), never the file's own. 🚨 Attribution lives only
as long as app_events' 90-day purge keeps the upload row: a file older than
that, never deleted, is nobody's to WILSON (pre-FX12 uploads from 2026-08-11
reach it on 2026-11-09; Audrey's ruling: sweep staging and prod before then).
Admin Terminal → Diagnostics → *The AI's file store*; operator console →
*AI files*; the CI probe `scripts/probes/ai-files.sh`; walkthrough 76.

**D.O.G.'s Enter key (post-overhaul S2a, DG1b, FX13).** Enter is D.O.G.'s
"Enter generates" key only on its own page, unmodified, outside a text field,
with no window over the page, and not on a control Enter presses by itself,
D.O.G.'s tick boxes (`.dog-check`) excepted (`enterGenerates.js`,
`enterIsDogs`); it starts something only with no page yet, none running and
something to read. With Full deck on it starts a full deck only when the deck
context box has words (whitespace is empty; `enterStarts`): with the box
empty nothing starts, the box (named by its label) gets focus (the Generate
outline card, 3 until DG4 and 2 since, opens if folded) and the kit toast
stack says why, one toast at a time, with no
timer: it goes when the box has words, Single page is on, a deck starts or
another page shows (Audrey, 2026-10-26: "Enter needs text in the box"). The box's own Enter follows the same rule; the Generate
button, Single page and the regenerate box are untouched. Enter on the Single
page / Full deck switch is the kit Switch's own, so it flips ("Enter moves the
switch"). Alt flips the switch from any page, kept by her ruling. Walkthrough
77.

**D.O.G.'s card title bars (post-overhaul FX14).** The folding cards (three
until DG4: 1 *Project*, named *Project documentation* until DG2; 2
*References*, 3 *Generate outline*; since DG4 two: 1 *Project and
references*, 2 *Generate outline*) each carry a
kit `IconButton` in their header's `ui-panel-actions`: the chevron its glyph,
named by the heading's words (`aria-labelledby` on a span in the kept `<h2>`),
`aria-expanded`, `aria-controls` on the body while it is drawn. It has no
handler of its own; Enter and Space click it and the click reaches the bar's
one handler, as a pointer's does. Enter on it folds and generates nothing (a
focused button is left to itself, `enterIsDogs`). The fold state is where it
was (`section1Collapsed`, `section2Collapsed`; `ReferencesCard`'s own
`collapsed` went with its card in DG4). D.O.G.'s note is a kit toast: focus on its × when it goes comes
back to where it came from (`TimedToast`, FX14). Walkthrough 78.

**D.O.G.'s uploads in References (post-overhaul DG2, 2026-10-26; Audrey's
ask, "lets move the upload documents section in dog tool to the 2 References
card").** The uploads are a part of what the deck reads, **Uploads (n)**,
always drawn: its hint, a `dog-refs-row` per upload (the glyph by type,
`fileGlyph`; the name; the size as the old chip showed it, `uploadSize`; a
video's *placed only, not read*; Remove named *Remove <name>*), and Choose file
at its foot (a kit button since DG3; the hidden `input[type=file]` its press
clicks, `UPLOAD_ACCEPT`, follows it since DG6's follow-up; in DG2 it was a
`<label>` round the input) while under `UPLOAD_LIMIT` (20). No Preview on an
upload. Since DG6's follow-up (her words of 2026-10-31: *"below the references
should be the upload option"*) Uploads is its own titled section after the
References section (the *Choose a project…* note, Items, Files, Notes, Add
references); DG2 to DG6 had it first; since DG7 (below) it sits beside References
with Choose file and its sentence, and an upload's row is a tile in the one list.
The contract sentence reads *"What goes
to the AI: what is listed here, the project's title and description, and what
you write in step 2."* (DG5, her walkthrough 89 Q1; until the Generate outline
card moved beside card 1 it ended *"…with what you write below."*); since
DG6's follow-up it closes the card with the meter under it, both counting the
project, the references and the uploads;
the header's count is the uploads and the references, one number; *Remove all
references* (was *Remove all*) removes the chosen references only. A control
in the card that takes itself away, pressed from the keyboard, moves focus on:
a tile's Remove to the next Remove of its own kind (`data-kind`, DG7; of its
own section from DG6's follow-up), else the previous, else
its kind's way to add (Choose file for an upload, Add references for a
reference), else the other's; Remove all references and the
notice's Undo and Dismiss to Add
references (`focusAfterRemove`, keyboard only by `:focus-visible`), so focus
does not fall to the page where D.O.G.'s Enter would start a deck; a click is
as before. The handler's own refusal and read failures are said under Choose
file (`uploadError`, an alert, a new node per refusal so a repeat is announced),
not in the banner at the top, and cleared by the next upload or a generation
starting, as the banner was. The state and handlers stay in
`DeckOutlineGenerator.jsx` (`uploadedFiles`, `isFileLoading`,
`handleFileUpload`, `removeFile`) and reach the card as one `uploads` prop, so
the sources, the AI file ids and their let-go (FX12), the meter's figures, the
Enter rule's "something to read" and *Use visual assets* (*Place visual* since
DG4) are unchanged. Card 1 was **1 Project** (the dropdown, New project, the
description) until DG4 made it one card with the references (below). In DG2
Choose file was not a Tab stop and had no accessible name (OUTSTANDING DG2-01,
closed by DG3, below).
Walkthrough 80.

**D.O.G.'s settings drawer and dropdowns, for a screen reader (post-overhaul
FX15).** The drawer's folding sections (16 `button.dog-acc-head` in the source,
20 drawn: 16 on *System prompts*, the five rewrite modes among them, 4 on
*Output format*) carry `aria-expanded`, and `aria-controls` naming the
section's body (`dog-set-<key>`) only while it is drawn; the fold state is
`settingsCollapsed`, as before. The project dropdown (`#dog-project`, its label
*Choose a project* since DG3) and Single
page's layout dropdown (`#dog-slide-layout`) are tied to their labels with
`htmlFor`; Chromium reads both names in the kit's capitals. `.dog-main` carries
`hidden` off D.O.G.'s page (§13.4). Walkthrough 79.

**D.O.G.'s closed list (post-overhaul DG3, 2026-10-27).** The `#dog-project`
label reads *Choose a project* (Audrey's words), so Chromium names the dropdown
*"CHOOSE A PROJECT"*; the card's title stayed *1 Project* (`#dog-card1-title`) until DG4 (below).
Choose file is a kit secondary `Button` (named *Choose file* by `aria-label`,
its kinds its description through `aria-describedby`) beside the hidden
`input[type=file]`, which its press clicks: a Tab stop between the uploads'
Removes and Add references, Enter and Space open the picker. This supersedes
the DG2 paragraph's `<label>` and its last sentence (OUTSTANDING DG2-01,
closed). Choose file still goes at `UPLOAD_LIMIT`; when its last press came
from the keyboard (`:focus-visible`), focus goes to the 20th upload's Remove
instead of `<body>`. Both Generate buttons cancel their `mousedown`, so a press
keeps focus where it is: the deck context box (80px, 160px focused) or the page
request box (96px, 160px) does not blur and shrink under the press, so the
button does not move before the release and the click lands (DG2-02, closed).
Enter and Space on a focused Generate button are as before. The cursor stays in
the box after the click, so Alt does nothing until it leaves the box (D.O.G.'s
Alt leaves a text box's keys to it; OUTSTANDING DG3-04). Walkthrough 81.

**D.O.G.'s project and references card (post-overhaul DG4, 2026-10-28;
Audrey's five notes, verbatim in `docs/sessions/briefs/po-dg4-dog-project-references-card.md`).**
Cards 1 and 2 are one card, **1 Project and references** (`#dog-card1-title`,
`#dog-card1-body`, the fold `section1Collapsed`, now an updater): the project
first, then what the deck reads; since DG6's follow-up in titled sections,
and since DG7 Project, then References and Uploads side by side, then the one
list with the contract line and the meter (below).
`ReferencesCard.jsx`
is that lower part (`.dog-refs`), with no card, header or fold of its own; its
`ReferencesCount` is the header's number (*None chosen* / *N chosen*, the
meter's warning when folded). The Generate outline card is step 2 (its ids
keep `card3`). The card's text measure is 576px (`--dog-measure`, declared on
`.dog-card-project` since DG6's follow-up; DG5 declared it on `.dog-inputs`,
DG4 as `--dog-refs-measure` on `.dog-card-project`): the contract line, its
longest line, measured 571.28px in Chromium at 1280, 1440 and 2560, and no
house measure was within a few pixels (66ch is 700px at the meter's 16px). The
meter in the card is that fixed width, never a share of the card (it was the
card's whole width: 998px at 1280, 2278px at 2560); the track is 8px, was
6px; the window's footer meter keeps `flex: 1`. How the card lays out at
every width is DG6's and DG7's (below). **Place visual** (was *Use visual assets*, its
subtitle gone, its meaning on the hover) is the one placement box:
`placementFrom` places the uploads' pictures and videos and the listed
references' alike, and a listed reference's video is read only then;
*Use project assets* and its flag are gone (a reference is read because it is
listed). **Theme generator** sits to its right in `.dog-checks`, both sides of
the switch, since a single page reads it (`generatePageOutline`); Single
page's line names the deck context alone, and only when there is one.
**Core files only**, a `button.dog-check` beside Add references: ticked
(`useReferences`' `coreOnly`, off at the start, kept while WILSON is open, as
the other boxes are), what is listed, counted by the meter and read at
Generate is the chosen project's readable Core files (`coreFileKeys` over
the pool, the window's All Core files test, so a Legal, money, trashed or
unreadable file never is), read from Generate's fresh list; the window's
set steps aside and is listed again when it is cleared; Add references and
Remove all references are off, the Core rows have no Remove; uploads still
go. It is off, with one sentence under it, with no project, before the
project's list lands, after a failed list, or when no file D.O.G. can read
is marked Core; ticked, it can always be cleared. Off is `aria-disabled`,
never `disabled`: it stays a Tab stop that says why it is off, a press does
nothing, and a clear or a list at Generate that turns it off never takes
focus from it (both review rounds measured a disabled box dropping focus on
`<body>`, where D.O.G.'s Enter makes a deck). The pool is
listed when a project is chosen, again when the New project window has
stored its files, and on a return to D.O.G. only while the box is ticked or
off for want of Core files or a list (lists, never a body; on the Local
Server the project's bundle). The AI file store's owners are what is listed
(`refs.listedKeys`), so a Core file a deck sent is kept for Regenerate. On
the Local Server a legacy project's older attachments read as Core unless
marked Ref (`legacyPoolFiles`' default), and the ticked box says so. With Add
references off, a Remove, Undo or Dismiss from the keyboard hands focus to
Choose file, else a row's Remove, never to the checkbox (where Enter makes a
deck). While a sign-in is held at an offline launch (S2), card 1 keeps S2's
one offline sentence and no New project, DG2's *Choose a project…* note is
not shown, and the box is off and says nothing of its own (`offline`).
Walkthrough 84, its DG4 section.

**D.O.G.'s two input cards and card 1's sections (post-overhaul DG6,
2026-10-31; her words verbatim in `docs/sessions/briefs/po-dg6-cards-stacked.md`,
in walkthrough 90 and in `dog.css`, CARD 1's SECTIONS; DG5's row before it,
2026-10-30, walkthrough 89).** Cards 1 and 2 sit one under the other at every
width, the main column's own children with the output card after them, all
three the column's full width (her words: *"i really dont like that there is
a open space/gap to right"*): DG5's wrapper `div.dog-inputs`, DG6's 602px
cap on it and DG6's first two columns from a 1468 window (`796399cf`, with
its `@container` rule and the main column's size container) are gone. Card 1
is titled sections in her order (*"project select needs to go above the add
references and below the references should be the upload option"*):
**Project** (`.dog-sec-project`: its sentence, *Choose a project* with the
dropdown and New project, and the chosen project's description beside the
field when both fit at the measure, a 1,176px body or a 1468 window in
Chromium, else under it),
**References** (`.dog-sec-refs` in `ReferencesCard.jsx`: the notice, the
*Choose a project…* note, Items, Files, Notes, Add references with Core files
only and its sentence), **Uploads (n)** (`.dog-refs-uploads`, its role and
name unchanged: its sentence, the rows, Choose file), then the contract line
and the meter (`.dog-sec-foot`). Each title is an `h3` (`.dog-sec-title`) at
the kit's H3 step, 14/600, the first ink, so a screen reader's heading list
reads the card as it looks; sections are 32px apart, twice the 16px between
a section's parts, and no line divides them (her words on the design round's
sketch: *"remove the dividing lines. the titles themselves are enough to
separate"*); a title's sentence and controls sit under it. Text and single
controls keep the 576px measure; the rows of a list run in shelves
(`repeat(auto-fill, minmax(min(100%, 416px), 1fr))`, 32px apart): two a line
at 1280 and 1440, three at 1920, up to five at 2560, so a row's Preview and
Remove stay a short reach from its name; a tile's status (a PDF over the
page cap, a reference gone, a video placed only) wraps to its own line under
the name (DG6's follow-up, review round 1: beside a Core badge it had left
the name about 10px of a 428px tile). Her answer to the one question the
second design round left (a section with one control on a very wide window):
*"Keep it (Recommended)"*, given on the sketch and again on the built pictures (review
round 1 found the built numbers larger than the sketch's 15 to 62): with
nothing chosen card 1 is 42 to 74 percent empty on the right from 1280 to
2560, none beside it. Card 2 is unchanged inside: its box
and Generate the card's content width (her walkthrough 90 Q2, *"Full card
width"*). Tab: Choose file follows Core files only (it followed New project),
the uploads' Removes before it; every name is kept. The project dropdown
takes the row beside New project (its inline 360px cap went in DG6's review
round 1). The output card is untouched, so the slide preview keeps C4's width
(`scripts/dog-preview-probe.mjs --check` at 1280 and 1440). `.dog-main` keeps
its scrollbar's gutter (`scrollbar-gutter: stable`; DG5's follow-up measured a
size query on this scroll column answered before its scrollbar took its
share, with a sideways scrollbar), now so the output card is one width
whether or not the column scrolls; when it does not, the kept gutter shows as
an 18px right margin against the left's 8. With six references Generate is
below the fold at 1280x800, 1440x900 and 1920x1080 (card 1 763px tall at the
first two, 669 at 1920) and in view at 2560x1440. Card 1's three sentences are
her walkthrough 89 Q1's: the hint ends *"choose what else goes."* and Core
files only's no-project sentence reads *"Core files come from a project:
choose one."*. `dogCss.test.js` pins no wrapper, cap, container or query, no
line on a section, the sections' 32 and 16, the title's step, and every other
layout declaration on the main column's children, the cards and their parts
(by class or id) in one census, with the dropdown's and the cards' markup
read whole (a source pin: padding, transforms and zoom on these boxes, and
other sheets, are the pictures' and the probe's to catch);
`enterKey.render.test.jsx` pins the column's children, the sections' order and
headings, and the Tab order; `ReferencesCard.test.jsx` the part's order and
`focusAfterRemove`. Walkthrough 90, its DG6 section, has the measurements
before and after at 1280, 1440, 1920 and 2560 and her answers. DG7 (below)
supersedes, in this paragraph, the order of References and Uploads, the shelves'
32px, the heights, the empty shares, Generate's place and the Tab order.

**Card 1's References and Uploads side by side, one list (post-overhaul DG7,
2026-11-05; her ask verbatim in `docs/sessions/briefs/po-dg7-refs-uploads-side-by-side.md`,
in walkthrough 94 and in `dog.css`, CARD 1's SECTIONS).** Under Project,
`.dog-refs-pair` is a wrapping flex row of the two sections (`flex: 1 1 416px;
max-width: var(--dog-measure)`, 24px apart): 482px each at 1280, 562 at 1440, 576
from a 1468 window with the Uploads column at x 600, where the project's description
starts; under a 1,148 window (the pages column at its 240; a wider column stacks
them sooner: at 1280 with it at 480 the card is 774) they stack, 32px apart, from the
row's own width and no query. **References** holds the notice, Add references with Core files only and
Remove all references (8px apart, the project row's gap: at 16 the row needs 486px
against 482 at 1280), the *Choose a project…* note and Core's sentence; **Uploads
(n)** holds Choose file, its hidden input, its sentence and its error. So each title
has its first control right under it, and the two sit on one line while side by side
(a notice comes first until Undo or Dismiss, 35 to 81px; Choose file goes at 20
uploads). The notice stays before the actions: after them, the Tab from Add references (where
Remove all leaves focus) to Undo crossed Core files only, where Enter ticks or
makes a deck (review round 1, MEASURED). Under the row, `.dog-sec-foot`, titled *The
deck reads* (`h3#dog-refs-reads`, the brief's words, her Q1), is always drawn: one
`ul.dog-refs-rows`, named by that title and drawn when it has a tile, every chosen
reference (items, files, notes) and then every upload in one grid of shelves 24px
apart, then the contract line and the meter. The labels Items (n), Files (n) and
Notes (n) are gone; `li[data-kind]` says reference or upload, and a file, a note and
an upload say their kind in an `sr-only` word before the name (a tile is
`position: relative`, so the word stays in it: its box was the app's unscrolled
frame, whose overflow grew and scrolled the whole column, review round 1, MEASURED).
Tab: Project, Add references, Core files only, Remove all references, Choose file,
then each reference's Preview and Remove and each upload's Remove (while the notice
shows, its Undo and Dismiss come before Add references). `focusAfterRemove` finds neighbours by
`data-kind`; the 20th upload's effect reads the list. Card 1 is 402 to 464px tall
with nothing listed and 608, 608, 514 and 482 with six references and two uploads at
1280, 1440, 1920 and 2560 (it was 528 or 532 or 470, and 803, 803, 709 and 709);
folded 34. Generate is wholly on screen at 1440x900 as D.O.G. opens. Where the columns
stack it is 20 to 36px taller with little listed (OUTSTANDING DG7-07). Walkthrough 94.

**D.O.G.'s reading meter (post-overhaul DG7, 2026-11-05; her words and her answer
*"Fix it in the D.O.G. session (Recommended)"* at the "Size: the meter" comment in
`references/referenceModel.js`).** The bar measures against
`readingLimit(deckModel())`: `deckModel` (`ReferencesCard.jsx`) is the model
`dog.fullDeck` resolves to, read with `resolveModel`, not `modelFor`, since it runs
while the card draws; the limit is `MODEL_INPUT_LIMITS` (`src/lib/aiModels.js`, every
id the provider's documentation gives a window for, read 2026-11-05, the source
beside it), less `FULL_DECK_ANSWER_TOKENS` (16,384, the request's own `max_tokens`):
983,616 on Sonnet 5, 183,616 on Haiku 4.5, and 200,000 for a model with no recorded
limit. The eight requests in staging's log (230,850 to 247,693 input tokens) are the
floor a test holds Sonnet 5's limit to. A PDF page counts 3,000 (`PDF_PAGE_TOKENS`):
the top of the documented text range and about 1.4 times the 2,100 measured, so a
110-page text PDF reads 330,000, 34 percent (DG1's 4,500 and 200,000 read 495,000, 248
percent); dense or picture-heavy pages can cost up to 7,784 (OUTSTANDING DG7-01).
`modeTokens` counts what the chosen mode sends: the deck's text and the project's words
in both, each mode's system prompt and fixed words (`FULL_DECK_FIXED_TOKENS`,
`SINGLE_PAGE_FIXED_TOKENS`, measured from the source by a test), the page request only
for a single page. `meterSentence` and `referencesCount` give the number past the limit
and, by her ruling of 2026-11-06 (DG8), do not say it is an estimate; the bar, the
window's footer and the header ask the same limit.
`pdfPageLimit` is the provider's 600 pages a request, 100 under a 1M window; a chosen
file's tile, the window's rows and now an upload's tile show `sizeWarning` (not a
video upload's, which is placed whatever its size). It warns and never blocks (her Q8);
nothing trims, samples or refuses a file. Walkthrough 94, its limit bar section.

**D.O.G.'s pages sidebar resizes by its edge (SB1, night 10, 2026-11-01;
Audrey, *"lets do the same with the sidebar in the dog tool"*).** The kit
Panel's handle (§13.4) on `.dog-sidebar`: `resizable
storageKey="dog.sidebar.width" minWidth={160} maxWidth={480}
minBeside={560}`. md (240) stays the default, so C4's arithmetic (`dog.css`,
THE PAGE) holds until a width is chosen and `dog-preview-probe.mjs --check`
passes as before (a fresh browser keeps no width); a chosen width narrows the
output card's preview by as much, which is hers to choose. 160 keeps the
fixtures' four page titles to three lines (140 took five); the column beside
keeps 560, the narrowest measured with nothing overflowing, so the widest is
464 at 1024. `enterKey.render.test.jsx` (SB1) pins the separator on the
rendered D.O.G.: the sidebar's last child, named by the *Deck outline* bar,
its numbers, its key, and that `.dog-main`'s Tab stops never meet it.
Walkthrough 92, its SB1 section.

### 13.2 O.T.T.E.R.

`src/tools/otter_v0.3.1/`. A two-sidebar shell over always-mounted views.

**Object model**: course → subject → section → lesson. A subject may be a
**stub** (`is_stub: true`, carrying only `section_outlines`) until its content
is generated on demand. Each course also carries five whole-document JSONB
**reference documents**: `hotkeys`, `functions`, `nodes`, `reference_urls` and
`corrections` (the last being agent memory, with no browsing UI).

**Views** (`currentView`): `library`, `prompt`, `study`, `quiz`, `hotkeys`
(dual-purpose — renders Keyboard Shortcuts for software courses and Functions
Reference for coding-language courses), `nodes`, `sources`, `requests` and
`validator`. `requests` and `validator` are conditionally **mounted** rather
than merely hidden, so that a queue fetch does not fire for every user at
launch. Sidebar 1 collapses with `Ctrl/Cmd + \`, gated on
`currentPage === 'otter'` (§13.4).

**What is built at a render (F4, 2026-11-13).** The views stay mounted and
hidden exactly as above; what changed is how much of them a render of the
tool builds again. The open lesson's markdown is drawn through
`LessonBodyOnce`, which React draws again only for another text (it was
parsed, and its code coloured, at every render: a lesson marked complete, a
letter in a search). The function it is handed reads nothing of the
component but the text, and must not: it would show as of the last change
of the text. The shortcuts-or-functions view and the nodes view are the
elements `renderHotkeys()` and `renderNodes()` return, kept with `useMemo`
over the state each reads (seven and five), and `FunctionCard` is under
`React.memo`. **A piece of state read in either function goes in its list**,
or the view shows it stale: `otterRerender.test.jsx` parses the source and
fails when a read of the component's own state is missing from the list.

**Sidebar 1 resizes by its edge (SB1, night 10, 2026-11-01).** The kit Panel's
handle (§13.4): `resizable storageKey="otter.sidebar1.width" minWidth={180}
maxWidth={480} minBeside={720}`, the width remembered beside
`otter.sidebar1.collapsed`. 180 is the first width at which no filter chip
sticks out of the column; the row keeps 720 in every view (Sidebar 2's 240 and
a lesson pane of 480, where the lesson column is 422px, the Body step's 45ch),
so the widest is 304 at 1024 and 480 from 1200, and the column never jumps on a
view change. Collapsed, the Panel unmounts and the rail is as it was; reopened,
the Panel reads its width back. `components/SidebarCollapse.test.jsx` composes
the column from `SidebarCollapse.jsx` and the Panel with the props read from
`Otter.jsx` by a parse, and pins the collapse and the resize together.

**The three visibility tiers** — stored values `personal`, `shared`,
`company_standard`:

| Tier | Read | Write | Set by |
|---|---|---|---|
| `personal` | Owner only. **No admin bypass** | Owner, admin, granted editor | Default; owner or admin |
| `shared` | Every active member | same | Owner or admin |
| `company_standard` | Every active member | same | **Admin only, in both directions**; at most one per topic |

Admins can see that a personal course **exists**, never its contents, via
`otter_course_index()` — a metadata-only RPC whose return type is guarded by a
migration post-condition. The UI renders that state as a "Private" badge and
disables the row.

**Course generation**: an outline call (Sonnet 4, 12 000 tokens, no web search)
produces subject stubs; content generation per subject (Sonnet 4, with
`web_search_20250305`, `max_uses` 1 or 3 depending on whether the user supplied
reference URLs) fills in sections and lessons and merges the reference
documents. The progress UI is time-thresholded — "Sending request…" →
"Searching the web…" → "Reviewing sources…" → "Writing…" → "Finalizing…" —
with a **"Still working…"** state past 45 s.

**One generation pipeline** (`otterAI.js`, F6; `prompts.js` stays prompt
text with no imports, which `scripts/probes/generation-e2e.mjs` loads under
plain node): the five paths — the course
screen's outline and single subject, the agent's outline and single subject,
and a stub filled — were two copies of one pipeline plus a third, already
drifted. They now share `generateCourseOutline` (`buildCourseMessage`),
`createCourse`, `courseStubs`, `generateSubject` (`buildSubjectMessage`,
`parseModelJson`, `normalizeSections`, `subjectSources`) and
`mergeSubjectDocuments`. Each path keeps its guards, timer, phases, errors,
navigation and literal model key, and **its own save beside its share
reminder** (design §5.9, judged by `NewSubjectShareReminder.test.jsx`):
`generateSubject` builds the record and saves nothing. F6 fixed three drifts:
a takeaway the model sends as one string is kept on every path, the agent's
node hint has its type list again, and the agent course's cut-off sentence
is the course screen's. `otterGeneration.test.js` pins the requests.

**Fork and the change-request lifecycle.** Using a company-standard course
**forks a personal copy** (`otter_fork_course`), so the official version stays
pristine and admin edits never change a course underneath someone mid-study.
The user can then submit a change request.

Statuses: `open`, `approved`, `rejected`, `withdrawn`, `changes_requested`.

| Transition | Who | Notes |
|---|---|---|
| `open → approved` | — | **Only** via `otter_cr_apply()`; a bare status PATCH raises |
| `open → rejected` | Reviewer | Note optional |
| `open → changes_requested` | Reviewer | **Note required** — enforced by both the trigger and a CHECK |
| `open → withdrawn` | Proposer | Terminal |
| `changes_requested → open` | Proposer ("resubmit") | `revision += 1`; reviewer stamps cleared |
| `changes_requested → rejected` | Proposer ("accept the decision") | `acknowledged_at` set; the decliner stays reviewer of record |

**Approving APPLIES the change.** `otter_cr_apply()` locks the row,
re-validates every precondition, **archives the target first** to a personal
copy owned by the approver (because O.T.T.E.R. is deliberately not
edit-history captured, so an overwrite would otherwise be unrecoverable), then
applies the proposer's live subjects **additively**: update by slug in place,
insert when absent, **never delete**. One approval must not silently strip
lessons from everyone's official course.

**What apply moves: subjects, and four of the five reference documents.**
SHIPPED 2026-09-07 (Track A, A4, `dfe666e`, Audrey’s decision 37). `hotkeys`,
`functions`, `nodes` and `reference_urls` are merged into the standard as well,
additively — an entry deleted on the fork survives on the standard.

The merge stayed in **client JavaScript**; it was NOT reimplemented in plpgsql,
which is the objection `MASTER_PLAN` §6 #29 raised and which still stands.
`CR_DOC_MERGE` (`otterRoutes.js`) adapts a STORED document into the shape each
existing merger expects: they were written for the GENERATOR’s output, and for
`nodes` the two shapes differ, so handing a stored document straight in would
merge nothing and report success. `mergeReferenceUrls` is new — there had never
been one.

**The ORDER is load-bearing in both directions.** The fork’s documents are read
BEFORE the RPC, because deciding closes the consented review window below and the
approver can no longer read the source afterwards; the merge is written AFTER it,
because `otter_fork_course` snapshots the target’s documents into the
`(before change #n)` archive during the RPC, so the archive keeps the OLD ones.

**`corrections` do NOT move, and that is a choice.** `otter_fork_course` blanks
them when making a fork, with the reason in its own body (*“the original
author’s agent memory, not content”*), so a fork never inherits them and
publishing a proposer’s to the company standard would contradict that rule.
Audrey is asked to confirm in walkthrough `08_otter.md`.

**Limit, in the other direction.** `otter_courses_update`’s WITH CHECK requires
`current_app_role() = 'admin'` to write a `company_standard` course, while
`otter_cr_apply` also admits the standard’s OWNER. A non-admin owner approving
therefore gets the subjects and not the documents. The RPC has already committed
by then, so this is REPORTED rather than rolled back: the result banner names each
document that did not move.

🚨 **And that person DOES have a surface.** A4 first shipped this thinking the
case was unreachable because the Admin Terminal is admin-only. It is not:
`RequestsView`’s `canDecide` is `isAdmin || ownTargets.has(target)`, so the OWNER
of a company standard decides whatever their tier — and a plain member can own one,
because approving a nomination promotes a course owned by whoever proposed it.
`RequestsView` is therefore *the* surface where the refusal happens, and it now
carries the same banner and the same confirm copy as the Admin Terminal. Both read
their document names from one shared `DOC_LABELS` map so a third surface cannot
drift again.

**The consented review window.** Submitting a request grants reviewers **read**
access to the proposer's own source course, opening on submit and closing the
moment the request settles. It is a *consented exception* to "a personal course
is private even from admins", not a bypass. Only the proposer's **own** course
can be a source — refused at INSERT, re-checked in the helper, and re-checked
again inside the apply RPC. Managers get the request row (summary, status,
outcome) but never the fork content.

**The Requests view** (in O.T.T.E.R., cloud-only tab) serves three audiences by
capability, not by role name: **deciders** (admins *and* owners of the targeted
standard course) get the full approve/decline queue with live diff counts;
**managers** get a read-only queue; **proposers** get their own requests with
the reviewer's note verbatim, sorted so `changes_requested` comes first. The
Admin Terminal keeps a parallel review section — admin work in the admin place —
and its "Open their course" button dispatches the one cross-tool event
(§13.4).

**Trash**: soft delete and restore go through RPCs (a plain UPDATE cannot,
because Postgres re-checks the SELECT policy on both sides). "Recently deleted"
is a *filter state*, not a view, served by `otter_trash_index()`. A subject
under an also-trashed course is deliberately omitted from the listing, since
restoring it would immediately be re-hidden. 30-day purge at 04:55 UTC.

**Local vs cloud**: `otterFetch` is the seam that ~90 call sites go through
unchanged. It decides by reading `workspace_id` from the JWT claim. Signed out
in Electron it falls straight through to the local Express server; signed in it
routes to the Supabase adapter; in a browser with no session it returns a
`401`/`501` with a stated reason. **In cloud mode the client-facing course
"slug" is the course UUID** — on disk a slug was `slugify(name)`, unique only
within one user's folder, and two visible courses in a shared workspace can
legitimately share one. This is safe because O.T.T.E.R. looks courses up by
name and treats the slug as an opaque key.

**Reading an answer**: `otterFetch` resolves for every status, and
`res.json()` throws on a body that is not JSON (the local server's HTML error
page), so a read before `res.ok` turned an authored refusal into
`Unexpected token '<'`, and a read without it took a JSON refusal as data.
Every read in the files F6 converted (O.T.T.E.R.'s, and the Admin Terminal's
change requests) uses the one reader in `adapters/otterRoutes.js`:
`readBody(res)` where the site holds `res` and checks `ok`, `okBody` for a load
that falls back, `needBody` for a read whose failure must stop its caller,
and `otterCall`, `shareCall`'s shape. `otterRoutes.test.js` bans `.json()`
from the files that read O.T.T.E.R.'s answers; `petKnowledge.js` keeps its
own `readJson`, which reads the status first, and two files outside
O.T.T.E.R. still read its answers with `.json()` (OUTSTANDING F6-10).

**Validator**: queues lessons, calls the model with web search (`max_uses` 5)
through O.T.T.E.R.'s one wrapper (a paused search resumed at most 3 times,
a 429, 503 or 529 (or an "overloaded", "rate limit" or "capacity" message) retried; the reply is read from its last text block by
`textFromMessage`; until F6 it kept a copy that read the first), and produces a grade, an accuracy percentage and
findings marked
`accurate` / `inaccurate` / `unverifiable`, with a follow-up "request fixes"
call. **Results are session state and are not persisted anywhere.**

**Quiz**: multiple-choice, code-identification and code-writing questions
generated by Haiku 4.5 with no web search, scored client-side. **Session 30
gave it a writer.** A finished quiz is recorded in `otter_quiz_attempts`
(migration 0045) — one personal history per (workspace, user), kept 30 days —
and the results screen says whether the save succeeded, because "Try Again"
zeroes the score and used to destroy the only copy.

> 🚨 **The old `otter_progress.quiz_attempts` column was PER-COURSE and is
> dropped.** A quiz is assembled from every course the user ticks
> (`quizSelections`), so an attempt has no single `course_id` — which is why
> the pre-existing storage path could never have worked even once it was
> called. Only `codeWrite` challenges go unrecorded: nothing marks them, and
> `quizComplete` is only ever set from the multiple-choice path.

**Subject shares (B1, 2026-10-27; migration 0100, pgTAP suite 103; the design
is `docs/design/OTTER_SUBJECT_SHARES_DESIGN.md`).** One subject to one person
as a live link they accept first: a row in `otter_subject_shares` about two
people and a subject, never a visibility of the subject. `otter_subjects_select`
stays 0022's inheritance plus ONE arm, `otter_has_accepted_subject_share(id)`,
which opens one subject row to one person and nothing of the course, its
other subjects or its documents; the link is read-only (the UPDATE policy
never names the helper). Every write goes through a SECURITY DEFINER function
— `otter_subject_share`, `otter_subject_share_course` (a whole course as a
batch of rows made in one transaction and grouped by `batch_id`),
`otter_subject_share_accept` (the host is the receiver's own course with the
OWNER's slug, found or made), `otter_subject_share_decline`,
`otter_subject_share_revoke` — the first two through one internal row-maker,
`otter_subject_share_make`, so a batch row and a single row are made by one
body; `authenticated` holds SELECT alone on the table, and a guard trigger armed by two
transaction-local GUCs refuses any other write from any role, armed or not,
for a row naming a subject of another workspace or misnaming its owner. A
receiver who accepted may pass the subject on (`via_share_id`,
`subject_owner_id`, `chain_depth` at most 8); the helper walks the chain up to
a root made by the live owner and is false at the first link not accepted,
and ending any link revokes every live link below it (the cascade in the
revoke, each with its own audit line). `otter_subject_shares_index()` serves
every list with what each side may learn: the pending receiver's minimum (the
title, the course's name, the labels, the note), the live columns once
accepted, the two snapshots (`subject_title`, `course_name`) once settled, and
`gone` for a trashed source, a course that changed hands or a link that does
not resolve; the owner lists every row of their subject. One `app_events` line
per transition (WIL-4110 shared, 4111 accepted, 4112 declined, 4113 revoked;
ids only; the `admin` stream). The client's seven operations sit under
`/api/otter/subject-shares` and `/api/otter/subjects/:id` (`otterRoutes.js`,
design §5.1), every refusal passed through verbatim; the subject wires carry
the row's `id`; a linked subject's progress is the receiver's own row on
their host course under `link:<subject_id>` (design §1.3). The screens are
B2's (night 3). The limits are in §17.

**Subject shares, the client (B2, 2026-10-27; the design's §5.2 to §5.9).**
The share index is one state in `Otter.jsx`, `subjectShares`, read with the
course list, when a course is selected, when the Requests view mounts and
after every share action; every surface reads it: the Requests tab's count;
`RequestsView.jsx`'s two sections (*Shared with you*: offers, a whole course
as one card whose Accept all skips `gone` rows and Decline all takes them,
Dismiss on a `gone` row, links whose host course was deleted with Remove;
*Shared by you*: every row of the owner's subject, the chain line *Ben via
Mara* resolved from the same list, a batch as one line with Withdraw all,
decided rows folded); the linked rows after a host course's own subjects
(a chain glyph in the sidebar, the **Linked** badge on the card, the study
view's line with **Pass on…** and **Remove from my course**); the owner's
line under their own subject and the subject delete confirm's sentence; the
quiz picker; the reminder. A linked subject's body is read by id
(`/api/otter/subjects/:id`) on every use and handed to one reader, the study
view or the quiz's content string, never to `subjectCacheRef`,
`softwareCacheRef` or `quizSelectionData` — the Validator (rendered hidden,
never unmounted) enumerates those two caches, so it never lists a linked
subject; a 404 re-reads the index first and words the closure by its
`state`. Its progress is the receiver's own row for the host course under
`linkKey(subject_id)` (`otterSharing.js`, the one definition), and
`activeSubjectKey` drives the ticks and the highlight, so a linked `modifiers`
never ticks or lights up the host's own. `ShareSubjectDialog.jsx` shares a
subject, a whole course, or passes one on: one call per person, each
reported; a refusal is the function's own sentence, a 500 never reads as one.
`NewSubjectShareReminder.jsx` asks, after any of the six subject-saving paths
saved a subject the course did not hold before, whether to share it with the
people the course was shared whole with (`share.create`: ordinary single
rows). The pet (`petKnowledge.js`) reads the index once per build and
indexes each live link's titles under its host course from one read by id;
the body is read by id per message. Nothing of this renders outside cloud
mode. `linkedProgress.test.js` mounts `Otter.jsx` whole for the key, the
caches, the 404 and the reminder.

### 13.3 R.A.B.B.I.T.

`src/tools/rabbit_v0.1.0/`. Mounted once near the top of the app by
`RabbitProvider` and kept alive across navigation.

**The provider's one value, and what moves beside it (F4, 2026-11-13).**
`useRabbit()` hands about seventy files ONE value, and a new value draws all
of its readers. Eight pieces of state change on their own clock and are no
longer fields or deps of that value: `adapterStatus`, `undoToast`,
`activeIngestion`, `ingestionRun`, `realtimeStatus`, `presentUsers`,
`workspaceRealtimeStatus`, `workspacePresentUsers`
(`state/rabbitLive.js`). The seven that something shows each have a context,
read with `useRabbitLive('<name>', ctx)`; the adapter's one word `online`
has its own, read with `useRabbitOnline(ctx)` by the connection dot and the
six data hooks that load again when it flips (the status object is replaced
at every projects refresh, for a status that says the same). **The value
still carries all eight, as getters over what the provider last rendered
with: right in a handler, wrong while drawing** (a getter tells nobody, so a
component reading one is never drawn again for it). `rabbitLive.test.jsx`
reads every source file for a member read of one of the eight outside the
provider and lists the readers. With no provider above (the tests that stand
in for it), each hook answers from the `ctx` it is handed. D.O.G. reads six
fields of the provider (the mode, the projects list and four functions) as
one memoized object, `useRabbitProjects(useRabbit)`, which changes with the
list, the mode and the open project's id. What remains: any change to the
open project is still a new value for every reader (§17, *Re-rendering*).

**Object model**: project → phase → asset → task (a task may hang off an asset
*or* directly off a phase). Optional, project-toggleable modules add scenes →
shots, levels, and experiences; milestones sit directly on the project.
**Session 25 (migration 0040) gave scenes, shots, levels and experiences real
cloud tables**, so they now work identically on both adapters — the toggles
that reveal them (`projects.scenes_enabled` / `levels_enabled` /
`experiences_enabled`) became columns in the same migration, because the tabs
gate on them and adding the flags first would have unhidden views whose every
write threw. **Track A bundle A2 session 2 (migration 0067) did the same for
`milestones`** — the last entity without a cloud table — so both adapters now
behave identically for every entity. `phase_id` is nullable and
`milestones_select` hops to the PROJECT, never the phase: a key date drawn on
the timeline by its date alone is a real state, and a phase hop would let the
insert land and the read deny it (the S23 trap). **A deleted key date now goes
to the trash on both backends** (ruling 38): cloud through 0014's
`soft_delete_row` / `restore_soft_deleted`, whose eight-table allowlist 0067
extends, read back through the SECURITY DEFINER `milestones_trash_index`
because the SELECT policy hides trashed rows by design; desktop through a
`softDelete` opt on the shared sub-entity route factory plus a restore route.
**Live sync, and the limit that stayed (0077, 2026-09-07).** Key dates ARE
broadcast now, on the project topic with everything else — add, retitle, move
the date, trash and restore all reach a second window without a reload, and
`state/realtimeMerge.js` splices the row in **in date order** rather than
appending it, because the Tasks tab renders milestone rows in array order and
both adapters load them `ORDER BY date, id`. The comparator lives in
`state/milestoneOrder.js` and is the single definition the two adapters and
the merge layer all use.

The four 0040 entities (scenes, shots, levels, experiences) keep the reload
limit — Audrey's explicit choice, a conscious difference rather than an
oversight; see §4.5. **Still not edit-history captured** (0012): that half of
0067's stated limit is unchanged, for milestones and for those four.

**Recently deleted key dates** is mounted on the `Timeline` toolbar (button:
`Deleted`) and, since 2026-09-07, on the `Tasks` toolbar as well (button:
`Deleted key dates` — longer on purpose, because a bare "Deleted" on a screen
full of tasks would promise a list of deleted tasks, which does not exist; in
sentence case since the UI overhaul's kit, like every other label).
Both mounts pass identical props and `desktopMilestoneTrash.test.js` compares
the two elements to keep it that way.

**Views**: Intake, Summary, Team, Tasks, Timeline, Budget, Assets, and the
toggleable Scenes / Levels / Experiences — plus the shared Task Detail popup.
Timeline is a two-pane Gantt with drag-create/move/resize, milestone diamonds,
holidays and zoom levels; Budget is a 13-tab spreadsheet (Summary, by
Phase/Role/Asset/Scene/Shot/Level/Experience, Custom, Crew, Talent, Expenses,
Client View).

**One piece for each thing the views share (F10, 2026-11-18).** The Tasks, Assets, Levels/Experiences and
Scenes pages draw their inline editors, bulk pickers and delete questions with the kit's own: `useInlineText` (a
hook that draws: each view's editor, under the name its suites pin, calls it with its own words, field and read-only
elements, so the lanes' sheets and guards keep reading the classes and `data-*` in the view's source and a table row
keeps one component an editor — F4's render counts), `BulkSelect` ("None" answers null), `Confirm` (the one
confirm-width question; `ListConfirm` and `useAsk` draw it), `FieldLabel` and `useOptionalToast`. Enter and blur
commit the trimmed draft once, Escape reverts and is marked handled and stopped, and focus comes back to the words
(P1-06). 🚨 Browser rules jsdom cannot show (F10 review rounds 1 and 2, measured in Chromium): a blur's close renders
INSIDE the browser's focus change, while `<body>` has focus, so the editor tells `useFocusBack` where a closing blur
goes — 'away' (to a control, the blur's `relatedTarget`: focus stays there, or the Tab or the click lands on the
words) or 'nowhere' (no target, or an element that holds the field: a kit Dialog's surface, which a click on nothing
in the window focuses) — and after 'nowhere' the words take it back without a scroll (a scroll moved a re-sorted list
under the pointer between press and release, and the click was lost). Enter is marked handled, or its keypress clicks
the words focused back in the same press and reopens the editor. The kit Dialog's Tab trap treats any focused element
inside it that its list leaves out (a span focusable by script only, a button that disabled itself, a stepper focused
by a click) as a place in the order. The glue around each table's views is one hook, `views/tableViews/useTableScreen.jsx` (`useTableTab` once a
tab, `useTableScreen` once a table: the Scenes tab has two). The provider's twelve writers for the four 0040
entities come from `state/entityMutators.js` (eleven from one factory, `deleteScene` by hand), each in its own
`useCallback` with the dependencies it always had; an add de-duplicates by id for all four. The scene, shot, level
and experience windows share their behaviour (`views/entity/useEntityWindow.jsx`: the drafts, focus back, D21's
question — off for Levels and Experiences until Audrey says, OUTSTANDING F10-02 — the leave guard, the opener) and
their thumbnail writers (`views/entity/entityThumbnail.js`, the desktop's `generateEntityThumbnail` /
`clearEntityThumbnail`); each window keeps its own markup (F10-13: one markup, one table and one gallery are left).

**The adapter layer is the rule.** All RABBIT data access goes through one
adapter interface with three implementations — `supabaseAdapter`,
`localServerAdapter`, `googleDriveAdapter` — and nothing may bypass it. Mode is
chosen at boot: if `hasLocalServer()` is false the mode is **forced** to
`supabase` regardless of any saved preference; otherwise the saved mode wins,
defaulting to `local_server`. Google Drive is read-only in v0.1 and its write
methods throw a generic `readOnly()`.

**What the app reads, and how often (F5, 2026-11-17).** The roster and the rate
card are module-level stores (`src/lib/readCache.js`, read through
useSyncExternalStore): one entry per person and company (and adapter), one
read for every reader that mounts with it, a generation so a late answer never
lands for the next person, and an entry dropped once its last reader leaves.
An edit's refusal is the editing reader's own error, not the entry's.
The cloud roster is `useWorkspaceMembers`' entry; `useTeamMembers` maps the same
entry on the cloud (`teamMembersFromDirectory`; the adapter has no
`listTeamMembers` any more) and reads the Local Server's registry once
elsewhere; R.A.B.B.I.T.'s workspace channel reloads it once per
`workspace_members` event or (re)join (`noteRosterEvent`). `useRateCard` holds
the cards per person and company and each card's entries and department
defaults per card; the card a reader shows stays its own; an edit changes the
card's one entry, so every reader redraws with no read; and since no channel
event carries a rate card, a reader that mounts more than 2 s after the last
read reads it again (one read, shared), so a view opened later shows the
server's rates, a revoked grant included. A project open is one
load (§4.5); that load reads the comments on the project's own rows only (the
project, its phases, assets and tasks: comments have no `project_id`) and the
project roster once (`projectMembers` beside `teamAssignments`; on the cloud
`ctx.teamAssignments` is derived from the roster, so a seat change reaches every
reader at once). A token refresh, or the SIGNED_IN auth-js sends on a return to
the window, reads nothing when the person and the company (the token's claim)
are the ones already listed, and a status that says the same keeps its object.
Every collection is read through one paged reader (`read<Kind>With`, 1,000
rows a page, `id` closing the order) by `loadProject` and its list method
alike: phases, assets, tasks, scenes, shots, levels, experiences, milestones and
folders. A create reads the true folder tree (the bundle's folders and scenes
are not kept live: no channel event moves a folder, and scenes are not
broadcast), and a shot's scene ensure shares the tree the shot's call read, so
a New shot reads it once, not twice. A drop of files passes one batch: the
container's folder, the INVOICES folder and a shot's scene are read once per
drop when found; the project's privacy is read for every file, and a privacy
probe that fails refuses the file (it fails closed: "not private" would send
a private project's media to the cloud).

**Realtime and merge** — see §4.5. Presence rides the same channels; the LIVE
pill shows orange LIVE / grey SYNC / red SYNC ERR.

**Edit history** covers the 13 RABBIT tables through one append-only capture
trigger. Members below manager write history but cannot read it. The drawer
offers **revert-to-state** for four of the thirteen entity types (projects,
phases, assets, tasks): a plain update reverts by inverse patch; a
delete-labelled entry calls the restore RPC; a create is soft-deleted; a
hard-delete snapshot is recreated with its original id — impossible for
projects, since a fresh id would orphan the subtree. A revert applies the
inverse of **one** entry as the newest write; it does not rewind later edits.
Retention is 90 days.

**Soft delete, trash and undo**: seven tables soft-delete through SECURITY
DEFINER RPCs. `restore_soft_deleted()` returning `false` means the row was
already live — someone else restored it first — and callers must not treat that
as a fresh restore. Every undoable delete pushes a history entry and shows the
**undo toast** (bottom-centre, 8 s, pausing on hover, targeting its exact entry
so a click and Ctrl+Z cannot double-fire). Projects are admin-only to delete
and restore. Hard purge at 30 days.

**Project roles**:

| Role | Can |
|---|---|
| `manager` | Everything a member can, plus manage the project roster |
| `member` | Create/edit/delete entities; comment |
| `reviewer` | Reads and comments; since 0084 creates and edits shot lists and edits; since 0151 creates and changes assets, scenes, shots, levels and experiences (`can_write_production_items`) and works on the tasks assigned to them and their links. Never deletes or trashes, never the project row, the roster, phases, milestones, budgets, files or folders |

Gating order: app admin/manager bypass everything → an **unstaffed** project (no
seat at all) is open to every active member for comments only; since 0151 its
other writes are the admins' and company managers' (roster management always
needed an app admin/manager, since the first seat has to come from somewhere;
admins find these projects in `projects_without_team()`, on the Projects page)
→ once staffed, the seat rules apply. Because `fn_projects_auto_staff`
seats the creator and producer on client creates, projects made in-app are
staffed from birth — so plain members no longer get write access to **new**
projects they are not seated on. That is the intent; legacy projects are
unchanged. **One exception to the bypass since 0084:** making a shot list
active and archiving a list or an edit (`project.shotlist.activate`) need a
workspace ADMIN or the PROJECT manager — a workspace manager without that
seat is refused, and an unstaffed project opens neither (Audrey D8). Since
0086 the person who MADE a list or an edit, while they may still write shot
lists there, may also withdraw (archive) it while it is untouched, and
restore what they withdrew — a rule about one row, so it is not a matrix
action.

> **LOCKSTEP INVARIANT.** `src/permissions/projectRoleMatrix.js` mirrors the
> SQL helpers `can_write_project()`, `can_comment_project()` and
> `can_manage_project_roster()` from migration 0013 — and, since 0084,
> `can_edit_shot_lists()` (`project.shotlist.write`) and the seat check in
> `set_active_shot_list()` / `archive_shot_list()` / `archive_edit()`
> (`project.shotlist.activate`: workspace admin OR project manager, no
> workspace-manager leg, no unstaffed opening) — and, since 0150/0151,
> `can_write_production_items()` (`project.items.write`: `can_write_project`
> plus the reviewer seat) and the own-task arm of `tasks_update` and the three
> `task_links` write rules (`canWorkOnTask`). Any change to one must
> ship with the matching change to the other. The migration's
> `COMMENT ON FUNCTION` points back at the JavaScript file by name, closing the
> loop from both ends.
> (0084: `can_edit_shot_lists`'s comment names the file; the three RPCs'
> comments do not, so this box is where their seat check is found.)
> (0086: the two archive RPCs' MAKER path is per row — `created_by` and
> `can_edit_shot_lists`, plus an untouched row to withdraw, or `archived_by`
> = the caller and an unsaved row to restore — so it has no matrix action.
> `shotListModel.js`'s `shotListWithdrawRefusal` / `editWithdrawRefusal` /
> `withdrawnRestoreRefusal` mirror its row tests with the database's
> sentences; the seat is `project.shotlist.write`, which the caller asks.)

**Intake pipeline**: `is_core_definer` files only → text extraction (`.txt`,
`.md`, `.fountain` direct; `.docx` via mammoth; `.pdf` via the local Express
route on the desktop and, since F14, in the page in the browser
(`src/lib/pdfTextBrowser.js`, §3's web table); `.pptx` via a JSZip slide-XML strip) → document-kind
detection (explicit → extension hint → regex heuristics → a Haiku classifier)
→ one of nine chunkers → a concurrency-3 worker pool calling Claude per chunk
with a persona block (executive / creative / technical) → fuzzy-dedup merge →
review → accept, which writes phases, then assets, then tasks through the
ordinary provider mutators so each gets undo and history treatment.

**A file intake could not read (F14, 2026-11-30)**: every core file's result
carries `unread_reason`: null when its words were read, else one plain sentence
(not a PDF or damaged, and locked, in the desktop route's own two sentences from
either backend; no words in it; the route's failure with its status; the
browser's reader not loading; a Word or PowerPoint file that does not open; a
file whose bytes cannot be had). The run goes on with the other files and tells
the files so far through `onProgress` as each is done, and the intake toast
names each such file with its sentence in a kit Banner, in every phase. When no
core file gave any text the run fails in words instead of answering an empty
breakdown, and a file with no text is not put to the classifier.

**Failure behaviour is deliberately asymmetric**: individual chunk failures are
tolerated, but if **every** chunk fails the pool throws. Removing the per-user
key gate had exposed a fake-success path where all chunks failed, produced an
empty breakdown, and reported "Intake complete".

**Budget and rate cards**: a line's subtotal is `rate × days × qty` (or
`cost × days × qty` on the travel sheet); an agency fee may be added from a
project-wide percentage (20% when it is switched on with none typed) and, on
the talent sheet, a per-row representation percentage — the two **stack
additively** on the subtotal, and margin and contingency are on the subtotal
too (`budgetMath.js`, §15). Rate cards are **workspace-scoped**,
with a `general` and an `internal` card auto-created per workspace; an entry's
total is `wage + burden + overhead`, each of which may be a row-level percent or
fixed amount or fall back to a department default. Access is
`rate_card.view`/`rate_card.edit` from the role matrix **OR** a live per-user
grant on the member's own row — fetched fresh rather than carried in the JWT,
so a revoke is immediate, and refreshed over the workspace channel. A view-only
grant renders the card read-only rather than empty, so an RLS-scoped empty table
never masquerades as "no data".

**Files** appear in two independent subsystems: the `files` table (generic
entity attachments, all three adapters, plus the FileAudit drawer) and
**managed files** (a local-disk folder mirror under `ASSETS/`, `SCENES/`,
`SHOTS/`, driven through Electron IPC and available only on
`localServerAdapter`).

**Bins** (demo 2026-09-11, `docs/BINS_DESIGN.md`): the tab beside Scenes,
visible under the same `scenes_enabled` toggle, Local Server only
(`ctx.supportsBins`). A bin is a container inside the project — a tree
(`bundle.bins`, `parent_bin_id`, hand-ordered) with a kind and a colour — and
a bin file (`bundle.binFiles`) is a **reference** to a file where it sits on
the machine (`source_path`), never copied, renamed or moved; a folder of
numbered frames is one row (`is_sequence`); "copy to bin" makes a second row
on the same path (an instance). Each row carries the logging an assistant
editor types (display name, slate, take and modifier, camera, roll, shoot day,
scene and shot links, tags, description, notes), the review marks
(`review_flag` select / reject / unflagged, `circled`, an eight-colour label)
and the technical columns read once by `ffmpeg -i` or `sharp`
(`electron/ffmpeg.cjs` `probeMediaInfo`) — or, with no decoder on the
machine, by the renderer's own hidden `<video>` / `<audio>` / `<img>`
(`bins/binProbeFallback.js`), which the provider runs wherever the server
answers `unavailable` and once per project after `refreshBins`, so a poster
reaches the Scenes tab's chips without Bins being opened. `electron/rabbitBins.cjs` holds every
route (bins, bin-files, prepare / add, probe, poster, stream, relink, roots),
mounted from `main.cjs` with its helpers injected and gated to same-origin
requests because every route takes or serves a path; the OS dialogs open in
the main process through the same routes, and dropped files reach the
renderer through `webUtils.getPathForFile` in the preload. Offline is a
computed state on the list route; relink walks a picked or known folder
(`bundle.binRoots` — one root per folder picked or dropped from, recorded by
the add route from `prepare`'s `roots`, a covering folder replacing the ones
under it, forgettable from the relink dialog) and matches by name and size
through the existing `relinkMatcher`, automatically on open for known roots.
After a relink the provider reads every relinked row again in the background
(`rowsToReprobeAfterRelink`, both relink paths land in `binRelinkApply`):
the poster cache is keyed by path + mtime, so under the new path there is no
poster until a probe draws one, and without a decoder only the renderer's
probe can. That probe waits for a presented frame after its seek and draws a
blank frame again, a second further in if it stays black (`isBlankFrame`) —
`seeked` alone drew black posters under load. The add dialog's name
suggestions (`parseNameSuggestions`) read a modifier glued to the take
(`24A_2_T3PU_B` → take 3 PU of shot 2, `24A-3PU` → take 3 PU).
Every failure the adapter throws carries the route's `status` and `code`.
The view is `views/BinsView.jsx` with `views/bins/*` — its keys and the OS
drop are bound on the document while the tab is mounted, so they survive
the focused control unmounting; the pure logic is `bins/binMedia.js`
(the vocabulary; since F9 the server's copy is generated from it,
`electron/rules/binMedia.cjs`) and
`bins/binSelectors.js`. **Shot takes** (milestone 2, `bundle.shotTakes`)
assign bin files to shots many-to-many: a row per (shot, file) with a `role`
(`primary` — one per shot that has any — `part` or `alt`), a `position` and
`notes`; the routes live under the gated `…/shot-takes` prefix in
`rabbitBins.cjs` (assign, patch, remove, reorder, and `replace`, the undo
primitive that puts a shot's rows back verbatim), invariants re-established by
`normalizeShotTakes` after every write, orphans (their shot or file gone)
never pruned and carried on every read as `orphanTakes` beside the live,
presented `shotTakes`, so the renderer's state keeps them and undoing a shot
or file deletion restores its takes; while the stored primary's file is out,
reads present the first live take as primary without writing, and nothing
materialises that until a live take is explicitly promoted. The provider's
`assignShotTakes` / `updateShotTake` / `removeShotTakes` / `reorderShotTakes`
push snapshot undo entries (`replaceShotTakes` both ways); every mutator a
history op names must be in the `mutationsRef` registry, pinned by
`state/mutationsRegistry.test.js`. `bins/shotTakeSelectors.js` joins takes to
files and shots (orphans skipped) and ranks files for a shot's picker.
`ScenesView.jsx` adds a Takes chip strip per shot row in both content modes
and on gallery cards, the primary take's poster standing in for an EMPTY shot
thumbnail only, the ordered takes list in the shot popup (`views/bins/
ShotTakesPanel.jsx`), the picker (`TakePickerDialog.jsx`, same scene first)
and a one-click "use take length" (frame_count is never written otherwise).
`BinsView.jsx` adds "Assign to shot…" (`AssignToShotDialog.jsx`, scene → shot,
omitted hidden and counted, several shots at once), "Used in shots" on the
inspector and a usage badge on tiles and rows. `state/rabbitNavigate.js`
carries open-in-Scenes / show-in-Bins across the shell's tabs.

**Shot lists and edits** (post-overhaul S3a, migration 0084, 2026-09-30;
Audrey's rulings D1–D22 in `docs/design/POST_OVERHAUL_PLAN.md` §0.1). A shot
list is MEMBERSHIP, not copies: `shot_list_items` names a scene or a shot and
its position in one list, and the scene and shot rows themselves are shared by
every list that holds them (a rename in one list is a rename everywhere). A
list is `title` + integer `version`, unique per project ("Title · v3"); "Save"
writes the list's current contents into `shot_lists.snapshot`; lists and
edits are archived, never deleted. An ARCHIVED list's ROW is frozen (title,
version, summary, snapshot: "this shot list is archived — restore it before
changing it"), and the UI verbs refuse to change its membership — but the
DATABASE does not freeze that membership (review R2 reverted R1's freeze):
the undo of a scene delete must put the scene back into every list it was
in, archived ones included, and deleting a scene or a shot takes it out of
every list (in the cloud the FK CASCADE, which RLS does not judge).
`projects.active_shot_list_id` names the ACTIVE list, and every surface
except the Scenes tab reads it — `ctx.scenes` / `ctx.shots` are the active
list's rows and only those (every row when there is no active list, or when
the pointer names a list this window has not loaded). While a project has an
active list, a row in no live list shows on no other surface: D10 as Audrey
ruled it, restored by review R2 after R1 had added "plus every row in no
list", which also undid every deliberate removal from a project's only list.
Accidents are stopped where they start (a new row whose membership write
fails is deleted again), and Audrey's answer for reaching such rows is a
"Not in any list (N)" entry in the Scenes tab's list picker (2026-09-30; S3b
builds it on `ctx.unlistedScenes` / `unlistedShots`, which count LIVE lists
only).
`ctx.allScenes` / `allShots` / `scenesOf(listId)` / `shotsOf(listId)` give
the rest. An edit is an ordered JSONB array of items referencing shot ids
(repeats allowed), and a list's edits form ONE chain (D6): one root, each
edit continued by at most one next edit, and an edit's parent fixed when it
is made (0084's `edits_one_root_per_list_key` and `edits_one_child_key` and
its guard; the same refusals on every backend). Writes to
lists, items and edits pass `can_edit_shot_lists()` — `can_write_project`
plus the REVIEWER seat, the first thing a reviewer may write — while set
active and archive go through three SECURITY DEFINER RPCs that admit a
workspace admin or the project manager, backed by guard triggers so the plain
UPDATE policies cannot do either. **Withdraw (0086, Audrey 2026-09-30):** the
two archive RPCs also let a row's MAKER, while they may still write shot
lists there, set it aside while it is untouched — a list not Saved, with no
live edit on it and not the active one; an edit not Saved and continued by
no live edit — and restore what they set aside themselves while it is not
Saved (what every withdraw left; a live edit that landed on it since does not
block a restore, which only un-hides). The undo of "New list" / "New edit" is
that withdraw, so a member or reviewer can take back what they just made; right
after, the provider's `recentlyWithdrawn` lets the Scenes tab show it as
"Recently removed" (openable, restorable) until the person leaves the tab.
0086's trigger pins `created_by` to the inserting user and freezes it,
because that right rests on it (`fn_audit_touch` kept whatever a client
sent). No new column: a withdrawn row is one whose `archived_by` equals its
`created_by` (as is a list a manager archived after making it). The undo of a
Save goes back only while the stored Save is still the one it left, so a
teammate's later Save is not erased by it, unless it lands between the
undo's re-read and its write (the hand-off's known limits).
Same-project composite FKs keep every link
(items, tasks' new `scene_id` / `shot_id`, budget versions' `shot_list_id`,
the active pointer) inside its own project. ⚠️ `0034_tasks_without_assets.sql`'s
header still says scenes are "local-only BY DESIGN" and leaves `scene_id` /
`shot_id` off `tasks` for that reason: 0040 (cloud scenes and shots) and 0084
(the two columns) have overtaken it. Applied migrations are history and are
not edited; only `level_id` / `experience_id` stay local-only. The D11
backfill gave every
project with scenes or shots "Shot list 1 · v1", active, in the cloud (the
migration) and on the Local Server (on read, once, for bundles that predate
the keys). The Local Server routes live in `electron/rabbitShotLists.cjs`;
the pure model in `state/shotListModel.js` (since F9 the routes' backfill
order is the model's own, generated into `electron/rules/shotLists.cjs`);
the API is documented in `docs/sessions/handoffs/po-s3a-2026-09-30.md`.

**The desktop's rule copies (F9, 2026-11-18).** A synchronous Local Server
route cannot import an ES module, so the renderer's rules were kept a second
time by hand in CommonJS, eight parity tests holding the pairs. Now
`scripts/build-electron-rules.mjs` (`npm run build:rules`) bundles each rule
module with esbuild (CommonJS, for node, only the names the desktop uses) into
`electron/rules/` — `taskItems`, `tableViews`, `shotLists`, `otterMerges`
(O.T.T.E.R.'s two library merges, which `main.cjs` kept inline) and
`binMedia` — and the twins `require` them. The files are committed, so a
checkout, the dev run, CI and a packaged build (electron-builder packs
`electron/**/*`) need no step; `src/lib/electronRules.test.js` rebuilds them
in memory and fails while one is stale. After changing a rule module, run
`npm run build:rules`. Two twins stay hand-written: the folder rules in
`main.cjs` and `VIDEO_EXTENSIONS` (OUTSTANDING F9-05), still held by
`folderParity.test.js` and `videoThumbnails.test.js`.

### 13.4 The shell and the shared surfaces

**The model: every page rendered, one visible.** `renderAllPages()` mounts all
eleven page components simultaneously and toggles `display`. Page ids: `home`,
`dog`, `otter`, `rabbit`, `settings`, `project-manager`, `rate-card`,
`team-members`, `dashboard`, `admin-terminal`, `help`. Navigation runs a fixed
five-phase ~2.1 s transition before flipping the visible page.

> **Two consequences that have each already caused a bug, and that any
> contributor must internalise:**
>
> 1. **Every page's effects run everywhere.** A `window`-level `keydown`
>    listener registered inside a tool fires while the user is in a different
>    tool. The correct pattern is to gate on `currentPage` — O.T.T.E.R.'s
>    sidebar-collapse shortcut does exactly this, with the reasoning in a
>    comment above it. (One ungated listener remains; see §17.)
> 2. **Every page's data hooks run for every user.** `AdminTerminalPage`
>    renders for everyone at every launch, so a page-level hook would fire a
>    `workspace_directory` RPC for every user. The rule: keep the gated
>    component cheap and push the expensive hook into a child that mounts only
>    *after* the role check — and inside that child, hand each section an
>    `isActive` prop so its own fetch waits for first activation.

**Parts of pages load on their first open (F11, 2026-11-18).** The pages are still all mounted at once; three PARTS
most launches never open are their own chunks, loaded by `LazyPart` (`src/components/LazyPageBoundary.jsx`:
M.O.T.H.'s surface shape, once — an attempt, `lazy()` per attempt, the boundary keyed on it, `Suspense` with one
waiting line): the three migration panels on the Settings Storage tab's first open (`SettingsPage.jsx`), the Admin
terminal's seven sections when an admin's body first draws (one chunk through `AdminTerminal/adminSections.js`; the
gate, the nav and the stylesheet stay in the page, so a person who is not an admin never loads them), and the Notes
editor on the Dashboard's Notes tab's first show, mounted from then on so its Y.Doc is kept (`DashboardPage.jsx`; a
note asked for from elsewhere still opens it, MO3). A part that cannot load — offline on the web, or a window left
open across a deploy — is "*<name>* could not open." in its own place with *Try again* (a new load) and *Reload the
page*; on the light Settings page it takes the kit's light treatment. The boundary also holds a part that throws
after it loaded (the whole pane, OUTSTANDING F11-12). A part drawn again after it loaded once (Settings mounts its
tab's body anew at each visit) is drawn at once, with no waiting line. The desktop reads its chunks from disk.
`LazyPageBoundary.test.jsx` walks the static imports from `main.jsx` and finds none of the eleven files. What stays in
the main chunk: the editor stack, through D.O.G.'s references (OUTSTANDING F11-01), and `binsMigration.js`, through
R.A.B.B.I.T.'s Help (F11-02).

**A render of App no longer renders every page (F4, 2026-11-13).** The pages
(Home, Projects, Rate card, Team members, Dashboard, Help, Settings' bridge,
M.O.T.H.'s surface) and the three tools' roots (each in its own `index.jsx`)
are under `React.memo`: App hands each the same props across a render that
changes none, and the page is not run. Left out, and named in `App.jsx`:
`PageSurface` (its `children` is new at every render), the Files page
(mounted only on screen) and the Admin terminal (it computes "5m ago" while
it draws, and a change of page is what refreshes those words). **A page
under the memo that reads the clock, a ref, storage or a module value while
it draws shows it stale**: the re-renders that used to refresh it are gone.
`App.rerender.test.jsx` holds the counts; the pet's own host is §13.5.

**One main region per page (post-overhaul FX15).** `PageSurface`
(`src/layout/PageSurface.jsx`, moved out of `App.jsx`; App renders it as
before) is the page's `<main>`, except on a page whose tool draws its own (the
registry's `ownMain`: D.O.G.'s `.dog-main`, O.T.T.E.R.'s column), where it stays
a div. A page off screen keeps `display: none` and also carries `hidden`, and
so do the two tools' own mains off their page: Chromium's accessibility tree
has one main on every page and every R.A.B.B.I.T. tab, and the document one
`<main>` without `hidden` (HTML's rule). The kit toast's focus return
(`toastFocusReturn`, §13.1's FX14 note) gives focus to that region when the
element it came from is gone; before, on every page but the two tools, it fell
to `<body>`. Measured over CDP by `scripts/a11y-walk.mjs` (FX15's walker, renamed by N1); pinned in
`src/layout/PageSurface.test.jsx`. Walkthrough 79.

**The main region's ring (post-overhaul DG3, 2026-10-27; Audrey, "Keep it
everywhere").** The region fills its page from edge to edge, so the kit's
ring 1px outside it was cut by the content box's `overflow: hidden`: wholly on
R.A.B.B.I.T. and Help, at the sides elsewhere. `main:focus-visible
{ outline-offset: -2px }` (`src/index.css`, `@layer base`) draws it inside the
region's own box, the same 2px on all four sides of every page (the pet covers
its own corner of it; on D.O.G. the output frame, positioned, hides the top or
bottom side where it crosses the column's edge: OUTSTANDING DG3-03). R.A.B.B.I.T.'s
shell (`.rb-shell`, `relative`, the paper) paints over its region after the
region's own outline, so it redraws the same ring above itself while the region
has keyboard focus (`main:focus-visible > .rb-shell::after`, `rabbitShell.css`;
Bins' pane's pattern), z-index 26: over the connection dot (25), under every
menu (30 and up), no pointer events. Pinned in `PageSurface.test.jsx`.
Walkthrough 81.

(`PageShell.jsx` and `ToolShell.jsx` used to sit here unreferenced — the
shell reimplements the bar inline. Session 17 deleted both, along with eleven
other orphans totalling 1,840 lines. The main bundle was byte-identical
afterwards, which is the proof that Rollup had never reached any of them.)

**A docked sidebar resizes by its edge (SB1, night 10, 2026-11-01).** Audrey,
of O.T.T.E.R.'s courses sidebar: *"this divider line from the courses sidebar
and the overall otter window should be expanding by grabbing and putting the
line to the desired width of the courses sidebar. lets do the same with the
sidebar in the dog tool"*. The kit `Panel` (`src/ui/Panel.jsx`) takes
`resizable`, `storageKey`, `minWidth`, `maxWidth` and `minBeside` (left-docked
only; `side="right"` draws no handle and says so in dev); absent, a Panel is
what it was. The handle is the aside's last child: `role="separator"`,
vertical, focusable, named by the panel's title or its `aria-labelledby`,
`aria-controls` the aside, `aria-valuemin`/`-max`/`-now` in whole pixels and
*"N pixels"*. It is an 8px strip over the 1px hairline (2px over the panel,
the line, 5px beside; 24px under `pointer: coarse`), absolute so it takes no
width, z 4 (over the sticky table heads, under every floating surface; the
panel takes no z-index). At rest it draws nothing; live (hover after 200ms
where a pointer hovers, a drag, keyboard focus) one 2px band of the signal
lies over the line, which is also its focus indicator (`outline-color:
transparent`, so forced colours still draw a ring). In forced colours (Windows
High Contrast) the band is not drawn: it would turn into the system's canvas,
painted over the very line it lights (review round 1, measured); there the
line, in the system's text colour, is the mark. The width is
`--ui-panel-size` on the aside: while a drag moves, the handle writes it with
`style.setProperty` (no tool re-renders, not even at the end — the Panel's own
state holds the width); at the release, one state update and one localStorage
write. The property is never in React's style prop, and while a drag lives the
layout effect repaints the drag, held to the row's widest, never the width
React holds, so a re-render mid-drag cannot put the old width back (review
round 2, measured). The widest is `max(token, min(maxWidth, row − minBeside))`,
the row being the aside's parent element, measured by a ResizeObserver (a row
of 0 — a hidden page, jsdom — trims nothing; a Panel must sit directly in its
row, or it measures the wrapper and never widens); a remembered width that
does not fit is drawn narrower and
kept, and a drag or a key that changes nothing on screen writes nothing, so a
width kept for a wider window stays kept; a window narrowed mid-drag holds the
drag to the new widest at once. A press that travels under 3px (8 for a finger) is a
click; the arrows move ±8, Shift ±40,
Home and End to the limits; a double-click, or any change landing on the
token, removes the key; Escape (a capture-phase window listener for the drag's
length, so a field holding focus never sees it) and `pointercancel` abandon a
drag; the mouse press's default is prevented (focus stays, no selection, no
native drag, so no file drop); `<html data-ui-resizing>` holds the cursor and
stops selection for the drag's length. Where storage throws, a width is kept
in memory for the page's life, so a collapsed sidebar reopened still returns
to it. `src/ui/Panel.test.jsx` (SB1) pins the behaviour and the sheet's
numbers. Callers: §13.1 (D.O.G.'s pages) and §13.2 (O.T.T.E.R.'s courses).

**The permission framework.** `src/permissions/roleMatrix.js` holds three roles
and thirteen actions, mirrored 1:1 in a unit test that fails on any mismatch in
either direction:

| Action | admin | manager | user |
|---|---|---|---|
| `workspace.settings.read` | ✓ | ✓ | ✓ |
| `rate_card.view`, `rabbit.history.view`, `rabbit.history.revert`, `project.create`, `member.profile.edit_others` | ✓ | ✓ | |
| `admin.terminal.access`, `member.invite`, `member.remove`, `member.role.change`, `member.grants.change`, `project.delete`, `rate_card.edit`, `workspace.settings.write` | ✓ | | |

`usePermissions()` decodes the JWT directly (the claims are already in the
token; there is no need to call `getUser()`) and follows every auth event, so a
workspace switch or token refresh propagates without a reload. Since F5
(2026-11-17) it reads ONE store, `src/cloud/auth/authSnapshot.js`: the first
reader attaches one auth listener (synchronous: auth-js awaits it inside its
lock) and one priming read, the store follows `heldSession`, and it detaches
once the last reader leaves; a priming read answered after an auth event is
not applied. Its permission fields are one object that changes only when one
of them does, so a token refresh redraws no reader (before F5, each of the 38
call sites subscribed, read the session and redrew on its own). The active
company is the access token's claim everywhere (`workspaceFromSession`: the user
object's `app_metadata` only when no token decodes): the onboarding check, the
`app_events` row, the O.T.T.E.R. migration panel, model overrides, the
connection dot and R.A.B.B.I.T.'s workspace channel all read it. The
network-bound token readers still call `getSession()` (it refreshes an expired
token). `PermissionGate` takes exactly one of `requires` (an action) or
`requiresPlatformOperator`, and renders its fallback while permissions are not
yet `ready` — so privileged UI never flashes at cold boot.

**Denied controls are SHOWN, greyed, with the reason (Session 29).** Audrey,
2026-08-04: *"keep button gray and explain why."* `GatedAction`
(`src/permissions/GatedAction.jsx`) is the one treatment; `WriteReasonProvider`
carries the sentence to the leaves so it need not be threaded through every
component signature. Before this, six R.A.B.B.I.T. surfaces HID their create
controls off a single flag and the Timeline gated nothing at all, so the same
denial produced three different experiences.

Two traps it exists to avoid, both of which look fine in review:

- 🚨 **A `disabled` `<button>` does not fire mouse events**, so a `title=` on
  the button itself is unreliable — Chrome will not show it. The reason lives
  on an interactive wrapper with the children made `inert` inside it. Native
  `title` is deliberate: there is no Tooltip component in this codebase
  (verified by grep, 2026-08-04) and the rest of the app already uses `title`.
- 🚨 **Grey must never mean "loading."** `canOnProject` returns **true** while
  `ready === false`, on purpose, so a control is never greyed merely because
  the session has not settled. `projectActionDeniedReason()` inherits that and
  returns `null` there.

> 🚨 **`ready` IS THE FIELD THAT GETS FORGOTTEN, AND FORGETTING IT IS SILENT.**
> It defaults to **true** inside `canOnProject`, so omitting it turns "the
> session has not resolved yet" into "denied" — the control disappears for
> someone fully authorised, and if `getSession()` hangs it never comes back.
> S23 fixed exactly this in `ProjectTasksView` and `ProjectAssetsView`; S29
> found the same omission still live in **three more files**
> (`TaskDetailPopup`, `DashboardTasksView`, `TeamView`), each of which passed
> the other three fields and read as correctly gated for five sessions.
> `useProjectAccess()` now assembles the context in one place, and
> `writeGate.test.js` fails on any `canOnProject()` call that omits `ready` —
> resolving both the inline-literal and named-const forms.

> ⚠️ **A GATED CREATE BUTTON DOES NOT MEAN A GATED SCREEN.** S29 found inline
> row editing completely ungated in **both** `ProjectTasksView` and
> `ProjectAssetsView` — every cell, dropdown, date, the phase header's name and
> dates, and kanban drag-drop committed through an unguarded funnel. Both files
> read as "already gated" because their *create* controls were. When auditing a
> surface, enumerate what it WRITES, not what it offers to create.

**The Admin Terminal** (`admin` only) has five sections:

| Section | Does | Calls |
|---|---|---|
| Users | Roster, role dropdown, rate-card grant toggles, MFA/last-sign-in lookup, show-once reset, deactivate/reactivate; Add People → invite or create-with-password | `admin-create-user`, `admin-reset-password`, `admin-set-active`, `admin-user-security`, `invite-member` |
| Company | Workspace name/slug/id, live member counts, departments editor; hosts **Workspace Takeout** | `workspaces` table; `otter-settings` for departments |
| Requests | The O.T.T.E.R. change-request review queue (Open / Decided) with approve and decline | O.T.T.E.R. routes via `otterFetch` |
| Logs | System (`app_events`) and Activity (`edit_history`) tabs, filtered, with expandable JSON context | Direct RLS-scoped reads |
| Diagnostics | Build/env block, live adapter + realtime status, error-code reference, test event, test Sentry exception; hosts **Storage Cleanup** | `reportAppEvent`, `storage-gc` |

**Its layout (AT1, 2026-11-01).** The page runs edge to edge with the one
24px gutter, as Files does: `.at-page` has no cap and the registry entry takes
no measure, so the header's title sits above the nav (the two move together,
`src/layout/pages.js`). Company, Diagnostics and Storage keep the 720 reading
measure, Models the 1240 data cap; Users, Requests and Logs take the pane. A
selected member opens a 560px panel (`--dialog-form`) in two columns, Identity
and Access, then Security, Reset password and the danger zone; it fits without
scrolling from 1280x720 (the desktop's 1280x800 window too) and drops to a
420px panel in one column, scrolling, below 1220. While it is open and the roster's column
is under 860 (`ROSTER_MIN`, the table's floor) the roster shows Member and
Status, the six columns back when it closes. The panel's confirms render
beside it (a fragment), never inside: the panel slides in, and a transformed
ancestor is the containing block of the kit Dialog's fixed backdrop, which
laid every confirm out in the panel's column. The kit Dialog does not portal
(B4-KR-2), so any Dialog placed inside a transformed box has the same trap;
the house answer is a sibling of the host. The panel's own Escape stands down
for an Escape a layer above already handled, so one Escape closes one layer.

**Team Members** reads `workspace_members` through the `workspace_directory`
RPC — not RABBIT's legacy local `team_members` entity. It has roster liveness
over the workspace channel (since F5 the one roster every page and picker
shares, reloaded once per member event or channel join: §13.3's "What the app
reads"), an assigned-projects column fed by a second
subscription, a Day Rate column shown only to admins with rate access, three
saved views (Admin/Manager/User) each filtered to *your role or below*, and a
roster CSV export mirroring exactly the visible columns. Deactivation prefers
the `admin-set-active` Edge Function (token revocation + last-admin guard) and
falls back to a direct write only on a bare 404 — never on a real business
error.

**Settings** has six tabs: General (workspace switcher, version panel, AI
access notice, companion, project-files root, password notice), Profile
(profile fields + avatar, plus MFA enrolment and management), RABBIT (storage
backend, storage connections, both migration panels, currency, default rate
card, task templates), Teams (departments), Agent (mode, auto-approve level,
scope restrictions, prompt editor), and Agent Skills.

> **What Settings says about passwords, on both hosts:** *"Your password is
> managed by your workspace account. Use 'Forgot password' on the sign-in
> screen to reset it, or ask a workspace admin."* There is no password input
> field anywhere in Settings. The legacy local password panel was deleted in
> Session 15 along with its routes (§3.1). (`HelpPage.jsx` was not updated to
> match — see §17.)

**Dashboard** has three tabs: My Tasks (cross-project assignments, cloud-only,
RABBIT data only in v1 — writes route through the RABBIT provider when the task
belongs to the open project so they get undo and LWW, else straight to the
adapter), Notes, and Profile (the same `ProfileSection` Settings uses). A fourth,
Pipeline (clients and deals, cloud only, `src/pipeline/`), follows My Tasks only
for the people the database lets open it (`can_open_pipeline()`: admins, company
managers, and anyone who manages a project); it appears once that answer is in.
A live workspace presence strip sits in the header.

**Notes** are the one Yjs surface. Owner-only with **no admin bypass**, not
edit-history captured, never on any realtime topic, hard delete with a confirm
(no trash), and excluded from the workspace takeout. Multi-device safety comes
from **snapshot-merge-write**, not live sync: the save is
`UPDATE … SET ydoc_state, version = v+1 WHERE version = v`; a missed guard
fetches the remote snapshot, applies it locally (Yjs updates are commutative
and idempotent, so a double apply is harmless) and retries with the fresh
version, bounded at five attempts. Snapshots are base64 in a text column via a
chunked codec — deliberately not `String.fromCharCode(...spread)` (call-stack
overflow on large snapshots) and not `Uint8Array.toBase64` (unsupported in
Electron 33's Chromium).

**The migration tools** (Settings → RABBIT) are two independent, dry-runnable,
resumable, idempotent single-user → cloud migrations. RABBIT's reads local
projects from the Express server and writes rows plus Storage blobs; after a
clean run it offers **Archive + Clear Local**, user-initiated and never
automatic. Since M1 (night 3, 2026-10-27) it carries a project's key dates,
comments, shot lists with their items and edits, and its folders, each file
filed in its folder, and the project row through the cloud's columns (every
desktop project row had been refused whole); since M2 (night 4, 2026-10-28)
its budget behind the money gate, its levels and experiences with what names
them, and the links on its tasks; since M3 (night 5, 2026-10-28) its roster —
the desktop's team matched to company accounts by email, for a workspace
admin or manager, the unmatched named by desktop name and their rows arriving
without the person until they join (her ruling of that evening) — the files
the desktop keeps with its rows (their bodies where the company keeps its
media; a company on its own server keeps them there, her ruling), the
company's rate cards and task templates (once per run), and the receipts an
earlier build left open moved behind the gate; what no run carries is named
apart (the project team mirror, an asset version, a rate card's department
defaults, an assignment's dates, a file's version label). What each bundle
key becomes is §3.1's inventory. Each run keeps a record in the project's bundle
of what it carried, and a later run never inserts an id it holds: a row a
teammate removed in the cloud since — for good or into the trash — stays
removed, named in the report (§3.1, the second run's record). O.T.T.E.R.'s reads local courses with **raw `fetch`, never
`otterFetch`** — because `otterFetch` routes to the cloud once a session
exists, which is exactly when a migration runs, and it would copy the cloud
onto itself and report success. Everything lands as `personal` visibility: a
personal course published company-wide by a migration cannot be un-seen.
Scraped reference-page text is not migrated (url and title only) — it is a
regenerable cache of third-party content that does not belong in a shared
multi-tenant database.

**Cross-tool events.** There is exactly one: **`wilson:open-otter-course`**,
dispatched by the Admin Terminal's change-request section after probing that
the course is readable, and listened to by both `App.jsx` (which navigates the
shell) and `Otter.jsx` (which re-probes, loads and selects the course). The
Otter listener is deliberately *not* gated on `currentPage`, unlike the
keyboard shortcut, because it only ever fires from an explicit admin click and
handling it while hidden is the entire point. All other cross-component
signalling uses props, counters or context.

**Design tokens (S43).** Two shared modules, both with contrast tests that
carry FAILING CONTROLS so a regression fails a test rather than shipping:
`src/cloud/auth/AuthShell.jsx` (auth surfaces) and `src/ui/tokens.js` (every
other surface, the light pages among them — Home, Settings, Projects, Rate
Card, Team Members, Dashboard, Admin Terminal, Help). The light pages' tokens
began in `src/components/lightSurface.js`, which `tokens.js` absorbed in the UI
overhaul; F12 (2026-11-18) deleted that file, its test and its five `LIGHT_*`
aliases once only the test imported it, and `src/ui/tokens.test.js` holds the
pins that test held.

🚨 **Light pages are text on `#f4a261`, and the whole stone ramp fails there**
— `#a8a29e` 1.42:1, `#78716c` 2.33:1, `#57534e` 3.70:1, and `#d6d3d1`/`#e7e5e4`
are *lighter than the page*. `#1c1917` is 8.49:1. Audrey's rule: on orange,
white or black, never grey. Hierarchy comes from size and weight; emptiness
from italic. **A grey on dark stone (`#1c1917`) is correct and must stay** —
classify by the SURFACE an element sits on, not by the file it lives in. The
Admin Terminal in particular is a LIGHT page whose `#1c1917` occurrences are
mostly dark BUTTONS, not panels.

**Sign-in is COMPANY-FIRST (S43).** `LoginScreen` has four stages: `company`
(one input) → `auth` (username + password) → `mfa` → `workspace`. Step 1
validates the SLUG SHAPE ONLY and makes **no network call** — a "does this
company exist?" endpoint would be a customer-list oracle for anyone holding the
anon key, which is precisely what the rest of this screen's enumeration defence
exists to prevent. The slug rides `resolve-login`'s long-supported (and, until
S43, never-sent) `workspace_slug` field. Side effect worth knowing: that also
**repairs multi-workspace sign-in**, which was impossible before — a bare
username matching two memberships made `resolve-login` reply "miss".
`slugifyWorkspace` in `src/cloud/auth/workspaceSlug.js` is the one definition
of the normalisation (the operator console still has an inline copy).

**Onboarding is INVITE-ONLY and operator-driven (S43).** There is no self-serve
company creation on this surface — no button, no route, and no code in the app
bundle. A company is created by a platform operator in the operator console
(`Companies → New company` → `operator-workspaces` `create`), which returns a
show-once password for the first admin. `NewUserWelcome` appears whenever
`onboarded_at` is null and collects display name, pronouns, title and an
optional avatar, then stamps `onboarded_at`.

### 13.5 The pet companion and the agent

**The pet** is a persistent companion with a breed (otter, bird, octopus, blob,
rabbit, pig, monkey, and a rare demon), a life stage (`egg` → `baby`/`adult` →
`corpse` → `ghost`) and hunger/happiness stats. One 30-second interval
applies decay, sleep, evolution and death; there is no auto-save timer (S31
removed it): a save follows a change, through one coalescing queue
(`lib/coalescingSave.js`). The pet lives in the account (`user_pets`, one
row per person, migration 0046); this computer keeps a cache per account
(`/api/pet` in Electron, `localStorage['wilson.pet.<userId>']` on the web),
read at launch before the account answers. A failed read of the account
keeps the cache on screen and refuses saves until a read lands; since S2
(2026-10-27) it is retried without a relaunch, 5 s, 15 s, 45 s, 2 min 15 s
and 5 min, then on the window coming online, a lost connection recovering
or an offline launch's confirmation (`petLifecycle.js`
`createPetSyncRetry`; §17).

> **Two windows** (two tabs, or the web and the desktop) each hold a copy:
> migration 0068 refuses a write whose decay anchor is older than the
> account's, and that window says *Your pet changed on another device —
> refreshed.* and reloads the account's copy. The pet does not sync live
> between machines (1.1).

**Where the pet lives in the tree (F4, 2026-11-13).** Its state, its four
clocks (the 30 s decay, the sleep Z every 2 s, the dream cloud, the attention
jump), its chat and its handlers are `PetHost`, a component of `App.jsx`
that wraps the signed-in column, so a tick of the pet draws the pet and no
page (it drew App and every page). The shell (`App`) keeps what outlives a
pet: the save queue, the cached pet read at launch, whose pet it is, the sync
retries and `signOutLocal`; it reaches the host's `setPetData` through a ref
(`petHostRef`), and the host keeps the shell's `petDataRef` current. The
companion is drawn where it always was, through `PetCompanionSlot`.
Settings is handed the pet through `PetSettingsContext`, fed while Settings
is the page on screen (or the pet is gone), so a tick off screen draws no
Settings. The text typed to the agent is `AgentProvider`'s own context
(`useAgentInput`), not a field of its memoized value.

> 🚨 **A child's effects run before its parent's.** The host's material-change
> save therefore runs before App's identity effect in a commit they share.
> When another person signs in over the first (no sign-out between) in the
> same commit as a decay tick's material change, the save once went out with
> the new person's session, addressed to the old (review round 1). And a
> check made when a write STARTS is still late: a save queued behind one in
> flight starts when that one returns (review round 2). So a save carries the
> person it was made for: `savePet` labels it with whose the pet on screen is
> (`petPersonRef`, moved by the identity effect and the sign-out), and
> `performPetSave` refuses it, without a word, once `isPetPerson` fails (the
> pet, the routing and who App last drew signed in, `signedInUserRef`), at the
> start and after each await; `savePet` reports a landing only while that
> person is still there. The identity effect blanks the pet on any change of
> person, routed or not. When App blanks it through the host's handle (a
> sign-out, a switch) the chat, the field's words and the hatch dialog go with
> it, and the host counts the blank (`personChangesRef`): an answer, or a
> dialog, set going before the count moved is dropped. App sees a change of
> person only when it draws, and another tab's sign-in reaches the client's
> session through shared storage first, so the pet's and settings' rows name
> their person (`saveCloudPet(pet, userId)`, `fetchCloudPet(userId)`, and the
> settings' read and save with the person `setUserStateOwner` named as they
> started): sent under another person's token, 0046's policies refuse the
> write and the read answers nothing. A launch whose stored session is one
> person's while the permissions name another shows neither that person's
> cached pet nor their cache key. `App.rerender.test.jsx`'s describe for a
> change of person holds each path; `userState.test.js` each named call. The
> agent's conversation leaves the same way (F4-08, after the merge): App hands
> `AgentProvider` the person (`person`, as the identity effect reads it), and
> when it changes the messages, the typed text, an open diff, the bulk queue,
> a proposal, the undo list and the toast go before the next frame, auto-
> approve goes back to asking and the system prompt edited in Settings to the
> default, and an answer, a context still being read or an edit mid-apply for
> the leaving person is dropped where it lands. A moment of `undefined` (the
> permissions not ready again while a held sign-in is confirmed) is no change
> of person, as for App. `AgentProvider.rerender.test.jsx` pins each piece.
> Its prompt overrides stay until Settings saves (OUTSTANDING F4-10).

**The agent** is a chat companion that can propose and apply changes. Its
system prompt is per-tool and user-overridable; the registry holds both tools'
prompts and twelve skill labels.

Four action types are actually executed today, all against O.T.T.E.R.: `edit`
(single-lesson change), `bulk_edit` (a queue of them), `generate_subject` and
`generate_course`.

**The DiffView approval gate** is the load-bearing safety surface. For `edit`
and `bulk_edit`, unless auto-approve is set to `all` (or to `minor` and the
change is under 20 characters), nothing is written until the user presses
**Apply Changes** — that button is the only path that calls the tool's
`applyChange`. Word-level diffs are shown per change, original on the left and
proposed on the right. **Reject** and **Skip** never call the apply path at all,
so no undo is needed — nothing was written. Closing the modal also clears the
whole bulk queue. One control deserves care: **Apply All Remaining** loops the
apply over every queued edit with no further per-item review.

**Agent skills** persist only a `{ [tool]: { systemPromptOverride } }` map
(`agent-skills.json` in Electron, `localStorage` on the web); the per-skill
enable checkboxes live in `otter-settings` and are documentation-only today —
nothing checks them before executing an action.

> R.A.B.B.I.T. is no longer listed as an agent tool: its prompt and its
> eight-action tool surface, which nothing ever called, were removed when the
> chat box gained the assistant's road. The DiffView gate is exercised solely
> by O.T.T.E.R. (§17). D.O.G. has no agent integration of its own; the
> assistant's "Open D.O.G. with this" fills its context box and files and
> generates nothing.

---

### 13.6 M.O.T.H.

**A link already made keeps working.** A signed link to a file, made before that file was moved or deleted, works until it expires, up to an hour. Moving or deleting a file does not call it back, and nothing on screen says so.

**The page.** `src/tools/moth_v0.1.0/`, a lazy chunk: `App.jsx` reaches it only through `lazy(import())` and mounts it the first time the page is opened, and `MothPage.test.jsx` scans that nothing else imports it. It reads only through `listMothIslands`, `listMothFolders`, `listMothFiles` and `listTrashedFiles`, which the server has already stripped of money and Legal; `mothFileHidden` looks again, and is the only filter on the signed-out desktop. The same test scans the folder for any other read. Every control is a `GatedAction` on `canOnProject('project.entity.write')`, and the server asks again.

**Doing things.** `state/mothFileOps.js` writes and `state/mothHistory.js` holds the undo, in memory, ten each way, cleared on an account, workspace or adapter change. A cloud move asks a plan first. A rehome or a copy-up is copied before the commit and removed if it is refused. A move on the office server commits first and renames after, and a rename that fails settles `not_moved`, which puts the row back. A browser refuses from the plan, before anything is written.

**The office server on the desktop.** All behind same origin and the launch token, on a UNC drive that answers (`isShareRoot`: not a device path, and no money folder as the root), and refusing any path through a link. A write in a personal folder, and a walk of one, also asks who is calling, by the bearer token checked with the auth server (`authCheck.cjs`): `networkShareWalk.cjs` (in a worker thread, whole directories, 5,000 files, 2,000 directories, depth 8, 60 s, a folder of one frame series as one entry), `networkShareOps.cjs` (renames, a copy in, the bin's purge, a file's bytes), `networkShare.cjs` (adding to your own space, whose bearer token is checked with the auth server by `authCheck.cjs`), `shareContain.cjs`, and `rootReachable.cjs`, whose one instance Bins shares. **The renderer's half** is `state/networkShareCatalogue.js`: at most about 1,000 entries a call, a directory over one call in parts marked not complete and then whole, and the same call again while the server says `more_missing`. A delete whose file has gone settles `done`, or its row could never leave.

**A desktop project.** `fileTrash.cjs` keeps a deleted file 30 days under `<folder>/.trash`, and purges when the project opens, writing nothing unless something went. A restore and a purge ask the disk where a body is, so a crash or a file held open cannot strand one, and an entry whose body cannot be seen stays for 90 days: its drive may be away. Moth's exclusion there is the page's own rule (`isMothExcluded`, held to `moneyFolderChainLocked` by a test); a file's own restore is Undo from Files and does not ask it. `fileMoves.cjs` moves between projects with a durable journal in `<rabbit-data>/moves/`, one move at a time, its copies and hashes in a worker. A failure it sees puts the bodies back and answers that nothing moved; after a crash the next start asks where things are: with the row in the destination it rolls forward, without one the bodies go home. A way back returns a row's folder and links, and says what it could not. `GET /api/rabbit/files/pending-moves` is what M.O.T.H. reads to say a move did not finish. After a copy-up to the cloud, `localMedia.cjs` keeps the local copy 30 days under `<local media root>/.trash`, journalled as `retire-<op>.json`.

**A company on its own bucket (0120).** Move to works there as anywhere: within the bucket by association, or with a copy the server looks at before the commit takes it (§12.7a). The copy step tries once more after a presign or a look the server could not answer, and after a 429 it waits out storage-presign's minute (`storage/patiently.js`), so a big batch does not stop at its fiftieth file. A file the commit did not take is taken back by the client. A former member's files already in the bucket are not offered to an admin: only their Petal bodies are.

**A former member's files (0121).** An admin opening someone else's personal space in Files is also asked `moth_leaver_files`: empty unless that person is no longer an active member. `moth_move_leaver_files` is `moth_move_items` under a marker that `_moth_target_eligible` and `moth_can_write_target` honour only after asking `rabbit_private.personal_space_of_a_leaver` of the person calling, so Moth's own reads still show no admin anyone else's space. Into a project only, one line in the admin activity list (WIL-4115), and no undo. A file in that person's folder on the office server is not moved: `in_their_server_folder`, because only its owner's token opens that folder.

**The storage notice (0121).** `workspace_storage_usage()` gives anyone but an admin `fullness` (`ok`, `nearly_full` at nine parts in ten, `full`) and no figures, and `reserve_upload_bytes` refuses them in words with no amounts. An admin's Terminal and refusals keep the figures.

**What is left unfinished on the office server.** A rename nobody can say happened stays pending (`failed`, `not_verified`, no answer) and `settlePending` looks again, at sign-in, on opening M.O.T.H. and before a check. A copy-up left over is looked at: a file there settles done, none settles not_moved. `network_share_pending_mine` holds back a refused project's operations only. After 24 hours an admin may call off what a person who has left began in their own space (`network_share_stale_moves` lists it), and may only say it did not happen. A folder change inside a project on the server is refused, because the row would move and the file would not.

**The graph's reads (MO2, 0122).** Three reads, each the caller's own; the first two ask Moth's project gate once, and the file page asks the file gate for each file, after the fence:
`moth_project_items(p)` gives `{ items, truncated }`, the project's live phases, assets, tasks, scenes, shots, levels
and experiences (none trashed, none set aside by a bid version, names cut to 300, at most 20,000); `moth_project_links(p)`
gives `{ links, truncated }`, the stored relationships between two live ends (a task and what it is about, an asset and
where it is used, an entity folder and its item through the folder gate), one line a pair, at most 60,000;
`moth_project_file_facts(p, after, limit)` pages, at most 1,000 on the last id, what each file Moth shows is filed
against (an id only while it names a live item of the same project) and who last changed it. The gates answer the
seven item kinds too; a phase, whose table has no company column, answers through its project's company. The client
reads them through `listMothItems`, `listMothLinks` and `listMothFileFacts`; on a database without 0122 each answers
`moth_absent` and the page shows files and folders.

**Views, places and settings (MO2, 0123).** `moth_views` holds a person's own views across their projects
(`scope_kind = 'aggregate'`, owner the person, admins included) and a project's shared views (`'project'`, read by those
Moth shows the project to, written by those who may change it). A config is at most 32 KB and holds no id (a CHECK, with
or without hyphens); a client sends only scope, project, name, position and config, and the database says the company
and the owner (trigger). A config change takes a new revision, and `updateMothView` saves only over the revision it
opened. 200 views a person or a project. `moth_layout_positions` holds where each dot is, open and focus: one row a
target and owner, one focus, one typed reference per kind (so a place goes with its thing, and a moved file keeps its
places), the key to its view composite with the company. Clients read it through one policy and never write it: only
`moth_put_positions(view, places)` (at most 1,000 a call, each target through the gate, a project's view taking that
project's things only, at most 20,000 a view), `moth_clear_positions(view)` and `moth_view_positions(view)`, each asking
`rabbit_private.moth_view_access` once. A view's places have one owner: a shared view's are everyone's, an own view's
and a personal space's are its person's. A hidden or missing view is refused in the words a missing key would give,
and the clear's count is only of places the caller could see. `user_settings.moth_prefs` keeps one entry a company
(last view, first visit done, appearance, the eight folders opened last), stamped with the membership's start, so a
person removed and added again starts afresh; `moth_prefs()` reads it back trusting nothing stored. Nothing of these
goes on a channel: the page reads them when it opens a view.

**The page (MO2).** Session 2's page is the graph with its glow, the HUD and navigation, as `docs/design/MOTH_DESIGN.md`
§3 records: one controller over the engine (`state/mothWorld.js`), the catalogue read whole (`state/mothCatalogue.js`),
views (`state/mothViews.js`), tool jumps (`wilson:open-rabbit-item`, `wilson:open-project-file`, each after a question,
answered by the shell and by `Rabbit.jsx` through `mothItemTarget`), and looking back (`state/mothHistoryScrub.js`, read
only). Links between things are not saved until Session 3. Development only: `?mothFrames=1` shows a frame readout and
`?mothReplay=N` maps a generated catalogue of N dots for the measured replays.

**Workspace notes (MO3, 0125).** A note has a tier: personal (its owner's alone, no admin leg), shared (every active
member reads it) or the company standard (only a live admin changes it or puts it in the trash). Deleting is the trash:
DELETE is revoked from clients, `note_trash` and `note_restore` move a note in and out, `note_trash_list` lists one's own
and, for an admin, the company's, and `purge_trashed_notes` (the `wilson-purge-notes` job) removes what has waited 30 days.
A refused change says why ("Only a workspace admin changes the company standard."), never a silent no-row: the owner stays
in the update policy and the guard refuses. Where row security does leave a save out (an admin demoted, a member
gone, the note still read at the version sent), the editor tells it from a conflict, says so ("This note can no longer
be changed by you…"), and the note locks where it stands. A note's body is a Yjs snapshot the server never reads; changes merge when
saved, and no one sees another type. Moth's gate and write gate know notes.

**Typed tags (MO3, 0126).** Types (a company's or a person's own: a name, a shape, a colour), tags (label, type, tier,
owner; `canonical_id` once folded; retired), assignments (a tag on one of eleven kinds of thing, with its own tier: a
person's own use of a company tag is theirs alone) and nominations (a person puts their own tag forward; a live admin
approves or turns it down; managers put forward, never decide). Approve and merge take one catalogue lock a
company, and a fold moves every use to the tag it now stands for; rename and retire do not take it. The gate knows a typed tag (`mtag`), and places
know notes and typed tags.

**Links (MO3, 0127).** `moth_relationships` holds saved links between any two things, both ends through Moth's gate,
labelled, drawn by hand or made inline. An inline link is the token `[[words|m:key]]` in a thing's words or a note: the
key is reserved by its writer for a thing they see (`moth_mention_reserve`), bound where it is used, and made a link by
the text triggers on nine tables when the words are saved; a note's keys come with the version saved
(`moth_note_mentions_sync`). `moth_mention_candidates` (the picker), `moth_item_links` (a thing's links out and in) and
`moth_relationships_read` (the graph's) show only links whose both ends the reader may see. A reader who cannot see a
link's far end sees its words alone, with nothing to say a link was there.

**The record of Session 3 (MO3, 0128, 0129).** `moth_history` records notes (title, tier, trash; never a body), typed
tags, their assignments and links. Each side has a peer: an assignment's own tier, a link's far end. A side shows when
its audience and its peer's both pass. A tagging or link with an end in money or Legal is locked as that end is, and a
file or folder that locks blanks the record of those still naming it. A removal a purge takes is told to the audience its
gone thing last had (`_moth_history_end_last`); a gone thing is read by what its own record last said
(`_moth_history_end_visible`). The window tells a restart only to those its row was for.

**Boards (MO4, 0130, 0134).** A board is a folder: a custom folder of its own, whose stickies are markdown files in it
and whose dropped pictures and videos are real files in it, so the board and the Files page always agree.
`board_create` makes the folder and its board in one step, under the project's top folder or a folder the caller may
change, never inside a scene's, shot's or asset's own folder. What a folder cannot hold is in two tables: `boards`, one
row a board, keyed by its folder and always in its folder's project; and `board_elements`, one row a shape, connector,
frame, pen stroke, text, sticky, picture or video, or embed, so two people moving two shapes never overwrite each other.
A connector's ends are elements of its own board, by key; a placed file that goes leaves the stop-sign tile. Clients
read both tables through one policy each (Moth's folder gate, the file's gate for an element holding a file, and since
0134 the projects hop) and write neither: only `board_read` (paged), `board_read_elements`, `board_put_elements` (500 a
call, the last writer wins each element, and an undo names the version it expects and is skipped, said, when someone
changed it since) and `board_delete_elements`. At most 5,000 elements a board and 500 boards a project. A client's own
statement never deletes or moves a folder holding a board (`fn_folders_board_guard`). A board is not yet in
`moth_history`, `edit_history` or the takeout (OUTSTANDING MO4-14).

**Boards in a thing's own folder, and renaming (MO5, 0138).** Since 0138 `board_create` and `moth_move_folders` also
accept a scene's, a shot's or an asset's own folder (the text above, "never inside", is 0130's). Deleting the thing
deletes its folder by key, which would take the board's rows with it; so `trg_folders_board_rescue` (BEFORE DELETE on
`folders`, a thing's folder only, named to run after `fn_folders_board_guard`) takes the company's folder lock and the
project's board lock, then moves every board below the folder to the project's top, under a free name that is never a
money or Legal name, its folders' paths rewritten; its elements, versions, channel and files are untouched. A project
or a company going takes its boards as before (the rescue steps aside when their own row is going). A client's own
delete of such a folder is still refused by the guard while a board is below. `moth_rename_folder(folder, name)`
renames a person's own folder or a board's (never a project's top, a category folder or a thing's own folder: "WILSON
made this folder, so its name stays."), through Moth's write gate, the label alone (slug and path stay), and tells a
board's new title on its channel. Suite 140.

**A folder's trash (MO4, 0131, 0135).** A folder goes to the trash with everything below it not already there, as one
batch: one `trash_batch` on each folder and file it takes, so `moth_restore_folders` brings back that batch and nothing
else, once the folder above it is live, and a file that went with its folder comes back only with it. A folder in the
trash is out of every client read, and nothing is made, moved or uploaded into it. `moth_trash_folders` takes custom
folders only (50 a call; 2,000 folders and 10,000 files below each), refused whole if one cannot go; `moth_trashed_folders`
lists what the caller may bring back, a board marked; `moth_move_folders` moves within a project, under the company's
folder lock. The trash index lists a batch by its folder, and the purge takes a folder 30 days in the trash once no file
row is left below it, its board and elements with it. **0135:** a thing's own folder deleted by key (its scene, shot,
asset, level or experience deleted) takes any custom folder in the trash inside it; each of that batch's files then
lets go of its batch, and is an ordinary file in the trash, listed and brought back on its own to the project's top. A
file stranded that way before 0135 is not repaired by it (the runbook's row).

**A board's two channels (MO4, 0132).** So that what a client may say and what only the database says never share one:
`moth:board:<board>:<epoch>.<gen>` is the database's own, where each statement that saves or removes elements sends one
message (never a file's id; a pen's points past 4 KB left out, read through `board_read`) and the turns at the stickies
are said; a reader listens and no policy lets a client send there. `moth:board-live:<board>:<epoch>.<gen>` carries
cursors, a drag on its way and who is here (presence: a name and a colour, never an email); a reader listens and sends
there. Both are judged by `board_topic_readable`: the board's folder through Moth's gate, named at the project's
`topic_epoch` and the board's `audience_gen`. A join is judged when it is made (MO1-01), so a narrowing renames the
channels: `audience_gen` goes up when a board's folder goes to the trash, when its project goes to the trash, and for
every board of a company when one of its members leaves, is removed or changes role; a privacy flip already moves the
epoch. Each renaming sends AUDIENCE to the old names, and those who may still read ask `board_channels` and join the new.
A demoted admin is the exception: the admin arm of the gate reads the role from the sign-in token, so on a private
project they did not create they are let into the new names too, until the token refreshes (up to an hour, MO1-01;
OUTSTANDING MO4-48). Nothing renames a board for a move to another project, because no such move is allowed (OUTSTANDING MO4-14).

**A sticky's turn (MO4, 0133).** While someone types in a sticky it shows their name and a soft glow, and nobody else can
write in it. `sticky_claim` gives the turn for 30 seconds by the database's clock, with a number from one sequence that is
never reused (the fence: a holder whose turn ended can never match a new one); the holder's window renews it about every
ten seconds while it types (`sticky_renew`), and lets go on blur and on close (`sticky_release`); a turn that runs out,
because the window slept or went, ends by itself and says nothing. `sticky_locks` has no policy and no client grant: the
turn's functions are its only readers and writers. `board_sticky_publish` is the one path to a sticky's words: only the
holder of the current turn's number, only over the key they read (else false, as `rekey_file_body`'s compare-and-set),
to a fresh `.md` key the server admits for the file's own project, on Petal's storage or a Local Server (a company's own
bucket answers `s3_sticky_off`); `rekey_file_body` refuses a sticky's file while it is on its board. Two paths still reach
a sticky's object without the turn, as 0133's header records: a client's storage update of the object at its key, and a
move between projects whose copy replaces the key.

**The board client (MO4).** `src/tools/moth_v0.1.0/board/`: the adapters' board methods (the cloud's in
`supabaseAdapter.js`, the dev fixtures' in `src/dev/fixtures/boardsFixtures.js`, and the Local Server's, which answers
`boards_absent`, *Boards need this project in the cloud.*; a database without the functions answers *This company's
database does not have boards yet.*); `boardStore.js`, the elements as this window draws them (its own changes saved 150 ms
after the last and at most a second later, one save in flight, an element taken from a message only when its version is
newer, undo and redo a step at a time); `boardLive.js`, its place on the two channels (a pointer or a drag sent at most
ten times a second and only while it moves); `stickyTurn.js`, the turns; `BoardCanvas.jsx`, the board drawn with Konva,
imperatively; and `BoardPanel.jsx`, the panel in three sizes over M.O.T.H. `MothPage.jsx` reaches the panel through
`React.lazy`, and the panel reaches the canvas through another, so Konva is in its own chunk (`BoardCanvas-*.js`),
loaded only when a board opens. A project kept only on one computer offers no board, and says *A board needs this project
in the cloud.*

**A board's background (MO4, 0136).** A board is drawn on a dotted grid, on nothing, or on a grid of lines like graph
paper, and the choice is the board's: everyone who opens it sees the same one, and whoever may change the board may
change it. A new board starts on the dotted grid. `boards.background` holds it and `boards.background_version` counts
its changes; only `board_set_background` writes them (a writer through Moth's gate; the same value again writes and
sends nothing; a change sends one `board` message on the database's channel), and neither `revision` nor
`audience_gen` moves. The answer, the message and `board_read` reach a window in no fixed order, each with the
version, so `boardStore.js` takes a word only when its version is higher than the one it holds, and
`trg_boards_background_version` keeps the version from going down. `background.js` paints it on a Konva layer of its
own under the elements, again only when the camera, the view's size or the background changes; zoomed out the step
doubles until the marks are at least 12 px apart, and one paint draws at most 512 lines a side or 20,000 dots. The choice is in
the foot bar (*Background*). It is not an undo step, and not in the history or the takeout (OUTSTANDING MO4-14 and MO4-24 to MO4-28). A
maintainer must not let a window take a word whose version is not higher than the one held, nor paint the background
again on an element's change. A server without 0136 sends no `background` key: the board is drawn on dots and no
choice is offered.

**Frames that group (MO4).** Frames group as Figma's do, and what a frame holds is worked out from positions and stored
nowhere (`frames.js`, pure): a frame holds a thing whose bounds' middle is inside it and which is no larger than it, a
frame wholly inside it, and what those hold in turn; a free line is held like any thing, and a line tied at an end
follows its ends and is never held. `BoardCanvas.jsx` acts on it. *Frame selection* (the style panel's Arrange row,
Ctrl or Cmd + G, or Ctrl or Cmd + Alt + G) puts a frame named *Frame* 24 units round the selection, with what it holds
and their lines stacked above it, in one undo step. A frame dragged or nudged carries what it holds; while a move is in
hand what it moves is drawn on top, and the frame that would take it, by the thing's middle (`frameTaking`), is
outlined; at the drop a thing that a frame now holds but lies under goes above it, with its lines. Stacking a frame
takes its things along. Delete on a frame takes what it holds and the lines whose two ends both go, and says *The frame
was removed with what it held. Undo brings it all back.*; a line with one end outside stays, loose at the other.
*Remove the frame only* (Ctrl or Cmd + Shift + G) keeps them. Ctrl or Cmd + a drag from a frame draws a selection
rectangle. A drag sends at most 20 positions a step (`MAX_DRAG_SENDS`), the frames first. A maintainer must not judge
holding by the pointer rather than the thing's middle (what a drag outlines must be what the drop does), nor let a
frame land above its own things (OUTSTANDING MO4-21 to MO4-23 and MO4-25).

**When a channel drops or cannot join.** Whenever the database's channel has joined, the first time and again after a
network gone and back, the board and the turns are read again: a save made before the join, or while this window heard
nothing, was never told to it. A channel that cannot join, or an AUDIENCE, has the names asked again (no more than once
in 5 s while it keeps failing): a refusal then means this person may no longer read the board, and it closes with
the refusal's words, for 42501 *This board is not open to you any more. It may have gone to the trash or moved.*
(`LIVE_WORDS.gone`; the panel's *You cannot see this board any more, so it was closed.* shows only for a close with no
words, which the live session never sends). The database's channel reported down for more than 4 s shows *Not
connected to the others on this board just now. WILSON keeps trying.*, unsaid when it is back; a network gone with the
socket still open is reported only at an unanswered heartbeat (Realtime's default, every 25 s), so a break of a few
seconds may show nothing; a join that fails outright shows
*Could not reach the others on this board just now. Your changes still save.*, and the canvas keeps the channel it is
handed until then, one that sends and hears nothing. A save that could not reach the server is kept and tried again
while the board is open; after the board is closed, eight more tries (about 108 s), and then it is dropped with nothing
said (MO4-52). Another person, another company or a
sign-out leaves the channels, lets go of the store and the turns, and goes back to the map.

**The end-to-end spec (MO4).** `tests/e2e/boards.spec.ts` runs the real page against wilson-dev's functions, storage and
channels as the probe admin in two windows: a board made and opened twice, shapes both ways as the database's own
messages, a save forged on the database's channel reaching nobody, a sticky's words across, the turn refused with the
writer's name and then taken, the pointer's rate counted on the wire, a lost network caught up, a picture placed, and the
trash closing both windows. Given a second seeded person it also asks that each window names the other and that a person
taken off the company has the board closed. It is a Playwright project of its own (`chromium-boards`, after `chromium`
and `chromium-web`), and runs only in CI (it signs in with a password this computer does not have), so
`boardsE2ePins.test.js` pins the 38 things it presses or reads to the source lines that draw them, and
`authSelectors.test.js` names it as pinned there.

## 14. Who talks to whom

**M.O.T.H.'s arrows (MO1).** Personal spaces and private projects' content are off every workspace realtime topic. `moth_history` is
pull-only and on no topic, and neither it nor a personal space goes in a takeout. The moves, the trash, the catalogue and the leaver move are
RPCs, each ending in a journal row; a desktop carries out what they say on an office server. There is no live channel for Moth yet: another
person's change shows when the list next reads. **A join is judged when it is made (measured, Realtime v2.140.3, OUTSTANDING MO1-01):** someone deactivated or demoted goes on
hearing a project channel they had joined until their token refreshes or runs out, each of which closes it. A new join is judged afresh.

**M.O.T.H.'s arrows (MO2).** Two more cross-tool events, Moth to R.A.B.B.I.T.: `wilson:open-rabbit-item` `{ projectId, kind, id }` and `wilson:open-project-file` `{ projectId, fileId }`, each sent only after the person says yes to leaving. Views, places and settings are read when a view opens; none is on a channel, and a post-condition of 0123 keeps both tables off every broadcast.

**M.O.T.H.'s arrows (MO3).** One more cross-tool event: `wilson:open-dashboard-note` `{ noteId }`, from Moth's note jump and from a link's words that lead to a note, answered by the Dashboard. A link's words in a R.A.B.B.I.T. window send `wilson:open-rabbit-item` or `wilson:open-project-file` as Moth's jumps do. Notes, typed tags, assignments, links and their record are on no realtime topic: each is read when a page or window opens, and again after a save. D.O.G. reads a note's or a thing's words as their reader sees them (`mentionPlainText`): no link's code reaches a deck.

Every arrow in the system, in prose. Read this section if you read nothing
else.

**Inside the desktop app**

1. **Electron main → renderer**: the main process starts a loopback Express
   server on an ephemeral port and points the `BrowserWindow` at it, so the
   renderer's own origin *is* its API origin. No port is ever passed over IPC.
2. **Renderer → local Express (HTTP, same origin)**: O.T.T.E.R. local content,
   RABBIT local project bundles, files and managed files, thumbnails, rate
   cards, team members, task templates, pet and settings, and the three shared
   utilities (URL fetch, raw fetch, PDF extract).
3. **Renderer ↔ Electron main (IPC)**: window controls, zoom, OS file and
   folder pickers, file copy with progress, thumbnail generation, Google Drive
   credentials, the local-data archive, update check/download/install, and the
   safeStorage-encrypted session slot.
4. **Local Express → disk**: `{userData}/otter-data/` and
   `{userData}/rabbit-data/`, plus the user-visible project folder when one is
   configured.

**Both hosts → Supabase**

5. **Renderer → Supabase Auth (GoTrue)**: `signInWithPassword`, the MFA
   challenge/verify pair, `refreshSession`, `resetPasswordForEmail`,
   `updateUser`. The access-token hook runs inside Auth at issuance and mints
   the four claims.
6. **Renderer → PostgREST (direct table reads and writes)**: this is the main
   data path in cloud mode, and it is safe *because* RLS is the boundary —
   every RABBIT and O.T.T.E.R. read/write, the roster, notes, logs and audit
   views all go straight to Postgres under the caller's own token.
7. **Renderer → Postgres RPCs**: soft delete and restore, the O.T.T.E.R.
   fork/apply/index family, the member directory, the trash index. These exist
   because a plain statement cannot express the check safely.
8. **Renderer → Supabase Storage**: avatar upload to `user-avatars`, project
   file upload and download in `rabbit-files`.
9. **Renderer → Supabase Realtime (websocket)**: joins
   `rabbit:project:{id}` and `rabbit:workspace:{id}`, authorised once at join
   time; receives full old/new row payloads and presence.
10. **Postgres → Realtime**: `AFTER` triggers call `realtime.broadcast_changes`
    on 10 project-scoped and 5 workspace-scoped tables.

**Both hosts → Edge Functions**

11. **Renderer → `resolve-login`** (unauthenticated) and **→ `issue-session`**
    (bearer token) during sign-in and workspace switching.
12. *(was `provision-workspace` from the new-company wizard — removed in S43;
    the app makes no unauthenticated call other than `resolve-login`.)*
13. **Renderer → `invite-member`, `admin-create-user`, `admin-reset-password`,
    `admin-set-active`, `admin-user-security`** from the Admin Terminal and
    Team Members, each with the caller's bearer token.
14. **Renderer → `storage-gc`** from Diagnostics, on an admin's click.
15. **Renderer → `ai-proxy`** for **every** AI feature in all three tools, the
    companion and the agent — the single path to Anthropic.
16. **Operator console → `operator-workspaces` / `operator-ai-keys`**; and,
    uniquely, **operator console → PostgREST directly** for the
    `platform_audit` read, gated by RLS alone.

**Edge Functions outward**

17. **Every Edge Function → Postgres as `service_role`** — bypassing RLS, which
    is why each one re-checks a live row itself.
18. **Edge Functions → GoTrue admin API**: create user, update user, invite by
    email, list MFA factors, ban, sign out.
19. **`ai-proxy` → `api.anthropic.com`** with a per-workspace key (decrypted
    from `workspace_ai_keys`) or the platform key, always streaming.
20. **`operator-ai-keys` → `api.anthropic.com`** for a one-token validation
    call when a company key is set.
21. **`operator-workspaces` → Supabase Storage** to sweep `rabbit-files` during
    teardown.
22. **Supabase Auth → Resend (SMTP)** for invite, recovery and email-change
    mail.

**Scheduled and out-of-band**

23. **pg_cron → Postgres**: the five nightly purge functions.
24. **GitHub Actions → `wilson-dev`**: the issue-session smoke probe and the
    Playwright lanes.
25. **GitHub Actions → Backblaze B2**: nightly `pg_dump` upload, from the
    default branch.
26. **Vercel → GitHub**: builds both surfaces on every push to the production
    branch, with staging's URL and anon key as build-time variables.
27. **electron-updater → Backblaze B2**: checks the generic feed at login and
    downloads the NSIS installer on request.
28. **Renderer and Electron main → Sentry**, independently, per environment.
29. **RABBIT (desktop) → Google Drive API**, read-only, using tokens held in
    `rabbit-data/`.

**Arrows that deliberately do not exist**

- No client → Anthropic. Ever, on either host.
- No desktop app → operator console (it is not in the build).
- No cross-tenant table read except `operator_workspace_summary()`.
- No `postgres_changes` subscriptions.
- No customer content → Backblaze B2.
- No O.T.T.E.R. or Notes content on any realtime topic.
- No O.T.T.E.R. or Notes content in the company takeout.

---

## 15. Testing and verification

**As of MO5 with 0138 (2026-11-16):** 134 pgTAP suites, 7,356 checks by count of the suites' plans (suite 140, 53). The whole set was read once on wilson-dev on the applied schema at 0138 (scratch runner, one request a suite, rolled back, 07:19 to 07:28 UTC): 134 suites, 7,356 planned = collected, 7,354 passed, the two reds suite 74's #34 and #35 (dev's own old sign-in rows, red before this session). **As of F7 with 0137 (2026-11-13):** 133 pgTAP suites, 7,303 checks by count of the suites' plans (suite 139, 60; suites 01, 90, 95, 99, 101 and 115 pin the sub-select's text). The whole set was read once on wilson-dev on the applied schema at 0137 (`node scripts/tap-all.mjs`, 04:17 to 04:22 UTC): 133 suites, 7,243 planned = collected, 7,240 passed; suite 139 did not start there (`QUERY FAILED`: a literal of its spanning two lines met the runner's CRLF), so its 60 were not collected in that run; with the literal on one line it then ran alone, 60 of 60 (and again after round 2's changes, 60 of 60, rolled back, about 04:58 UTC). In all 7,300 of 7,303 passed, the three reds suite 25's #13 and suite 74's #34 and #35 (dev's own rows older than 90 days, red before this session). **As of MO4 with 0136 (2026-11-12):** 132 pgTAP suites, 7,243 checks (suite 134's plan from 43 to 64, suite 137's from 42 to 45), the whole set read once on wilson-dev on the applied schema at 0136: 7,243 planned = collected, 7,241 passed, the two reds suite 74's #34 and #35 (dev's own old sign-in rows, red before this session). **As of MO4 (2026-11-12):** 132 pgTAP suites, 7,219 checks with 0130 to 0135 (by count of the suites' plans; the whole set last read on wilson-dev on the applied schema after 0133, 7,205 of 7,209, before 0134 and suite 136's last ten probes; after 0134 and 0135 suites 110 and 134 to 138 read 325 of 325 there). **As of MO3 (2026-11-08):** 127 pgTAP suites, 6,950 checks with 0128 and 0129 (by count, after both whole-session review rounds; the whole set read on wilson-dev, rolled back, with the two prepended before they were applied and on the applied schema at the session's end: 6,948 passed, the rest suite 74's two checks on dev's own old sign-in rows, red before this session). **As of MO2 (2026-11-07):** 120 pgTAP suites, 6,511 checks with 0122 and 0123 (by count, after both review rounds) (the whole set read 6,493 on wilson-dev, rolled back, before the 15 probes the planted breakages asked for; the four suites they went into were read again). **As of MO1 (2026-11-07):** 117 pgTAP suites, 6,252 checks with 0120 and 0121, read by running them on wilson-dev, rolled back. The counts just below are dated history.

**pgTAP** — 55 suites under `supabase/tests/rls/` (Session 20 added 39–42, one
per model control-plane table; **Session 24 added 43–47, one per money table;
Session 25 added 48–51, one per entity table; Session 26 added 52_folders;
Session 27 added 53_money_segments; Session 28 added 54_task_templates;
Session 30 added 55_otter_quiz_attempts; Session 31 added 56_user_pets and
57_user_settings**; the CI coverage guard globs `*_<table>.sql`, so a table
cannot share a suite file with another — and S31 notes the corollary, that the
guard is satisfied by any file whose name ENDS with the table name, so a suite
must be named for its table exactly), **902 assertions** — run in CI against a
fresh local stack.

> 🚨 **53_money_segments is the first suite covering no table of its own** —
> it pins `storage.objects` policies and the `rabbit_money_segment` predicate.
> The coverage guard globs by TABLE name, so a suite like this is invisible to
> it and nothing would have complained had it been left out of the
> failure-replay list in `rls.yml`. It was added there by hand. Any future
> suite that is not named after a table has the same blind spot.
(0038 added four to the existing `05_files` suite rather than a new file: it
adds no table, so the coverage guard's `*_<table>.sql` glob still resolves.)
Coverage spans the 13 RABBIT tables, membership and provisioning, the member
directory, edit history, project members, soft delete, both realtime channels,
admin grants, `app_events`, the five O.T.T.E.R. tables plus trash and
change-request apply, the file lifecycle, the four model control-plane tables,
the five budget tables, and the four
Session-15 suites (AI keys, platform audit, rate limits, workspace write
lockdown).

> These counts were **629 / 42 suites** until 2026-08-03, and 717 for the few
> hours between S24's two commits, and had been stale
> since S22 — this section is a **gate, not an oracle** (S21 corrected its
> suite counts, S22 its migration range and SECURITY DEFINER count, S24 its
> assertion count again, S26, S27 and S28 the suite and assertion counts once
> more, S30 both again, S31 both again). Both figures here are measured,
> 2026-08-05, by `node scripts/tap-all.mjs` against wilson-dev: **57 suites,
> 902 planned, 902 passed, `collected == planned` on every one.**
> **Check the code.**

> 🚨 **A SUITE THAT HAS ONLY EVER PASSED IS A SUITE YOU HAVE NOT TESTED.**
> S27 ran four deliberate breakers against 0042/0043; S28 ran six against 0044
> and **two of them did not fire — both corrected a COMMENT rather than the
> code.** Removing `WITH CHECK` from an UPDATE policy changes nothing, because
> Postgres reuses `USING` as the new-row check; the real hazard is a `WITH
> CHECK` that is merely *weaker* than `USING`, which is the shape most UPDATE
> policies in this schema already have. Write the breakers you expect to pass
> as well as the ones you expect to fail: the first kind is how a confident
> sentence in a migration header gets checked.
>
> 🚨 **S30 went one better: the suite failed on its FIRST run and the
> MIGRATION was wrong, not the test.** 0045 put a 30-day retention window in
> `otter_quiz_attempts_select` so the promise would be a database guarantee.
> Probe pair came back `have: 2 want: 1`, because **PostgreSQL applies SELECT
> policies to an UPDATE or DELETE whenever the statement reads rows for its
> WHERE clause** — so the window hid expired rows from the very statement
> meant to prune them, and "wiped every month" would have shipped meaning
> "hidden every month and kept forever". `otter_prune_quiz_attempts()`
> (SECURITY DEFINER, no arguments, hardcodes `auth.uid()`) exists solely
> because of that, and probe 15 pins the refusal the ordinary path gets so
> nobody deletes the function believing it redundant. **A window in a SELECT
> policy is not free: check what else has to read those rows.**

**Money arithmetic** — `src/components/Budget/budgetMath.js` is the single
definition of the rules that decide what a production is bid at, and since F2
(2026-10-31) the one every Budget surface calls: the project's settings read
once (`projectBudgetSettings`; the agency fee 20% when it is switched on with
none typed, `AGENCY_DEFAULT_PCT`, her ruling of that day), the project-default
**fallback** (NULL inherits; an explicit `0` does not), margin and contingency
applied **independently to the base** rather than compounded and never to a
fee, a line's agency and representation fees on the base beside them
(`lineMoney`), the task-based bid (`taskBaseCost`, `bidTotals`, which every
saved bid version's totals are made by), one `round2`, and rate resolution as
*project override → workspace rate card → blank*. Pinned by 43 vitest cases,
two of them a scan of the Budget's files for the three shapes the old copies
took (the inheritance rule inline, a settings read with a default of its own,
a second `round2`) and its control; a copy spelt another way passes the scan,
so the surfaces' render tests pin their figures too. Before Session 24 those
rules were duplicated inline across four view files with no test at any
layer; until F2 the views kept their copies, which came apart (OUTSTANDING
REV-02, closed).

**Vitest** — **43 files, 909 cases** (measured 2026-08-05; this line read "15
suites, 343 cases" for several sessions), all pure modules: the SSE
reassembler, invite parsing, dashboard task model, note sync, CSV export, both
permission matrices, O.T.T.E.R. route parsing and sharing rules, project
attachments, edit-history formatting and revert, the relink matcher, the
realtime merge layer, money arithmetic, the adapter column allowlist, entity
naming, folder paths and folder parity, the project manifest, Session 27's
project rates mirror and upload scope, Session 28's `taskPayloadKeys`,
Session 29's `writeGate` plus the denial-reason half of the project matrix,
and — Session 30 — `validatorSave`, `quizWiring` and `textFromMessage`.

> 🚨 **NEVER READ `data.content[0].text`. Use `textFromMessage(data)`**
> (`src/cloud/anthropicStream.js`). These models think when nothing asks them
> to (S19 measured `thinking` omitted → `thinking=1`), `ai-proxy` pipes the
> stream through untouched, and the reassembler assigns every block to its own
> index — so `content[0]` is a **thinking** block and `.text` is `undefined`.
> Audrey's first beta course died on *"Failed to parse course outline JSON"*
> while `stop_reason` was a healthy `end_turn` and the answer sat in
> `content[1]`. It was **eight call sites across three tools**; a source scan
> in `textFromMessage.test.js` now fails the build if one returns, and since
> F6 it also fails on `content.find(b => b.type === 'text')`, which skips the
> thinking block but returns the FIRST text block: the "Let me check…"
> preamble whenever a server-side tool ran mid-turn (the Validator read its
> replies that way until F6, REV-03).
> Position-indexing was only ever right by luck — `server_tool_use` and
> `web_search_tool_result` blocks also precede text.

> 🚨 **ANY CALL CARRYING A SERVER-SIDE TOOL MUST RESUME `pause_turn`.**
> Anthropic pauses a server-side tool run (here `web_search_20250305`) at its
> iteration limit; the turn ends on a `server_tool_use` block, so the last text
> block is a preamble and every JSON parse downstream fails **on a request that
> succeeded**. Resume by re-sending with the ASSISTANT turn appended and no
> trailing user turn — S19 measured a prefill returning 400 — and bound the
> loop. `Validator.jsx` (S19) and `Otter.jsx` (S30) each did, with a copy of
> its own; since F6 both call ONE wrapper, `callAnthropicAPI` in
> `src/tools/otter_v0.3.1/otterAI.js` (the resume bounded at 3; a 429, 503 or
> 529, or an "overloaded", "rate limit" or "capacity" message, retried after 3,
> 6 and 12 s; the callers read the reply's last text block, the generators
> through `extractTextAndCitations`, which also strips cite tags, the Validator
> through `textFromMessage`), and
> `pauseTurn.test.js` runs it against a faked `callAI`. **The diagnostic asymmetry: a no-tool call that works
> beside a web-search call that fails is this, not a prompt problem.**
>
> 🚨 **`src/lib/localData.js`'s THREE SAVERS THROW — changed S30.** Its header
> used to say "every function resolves rather than throws", and that is what
> made the pet's failures invisible: `savePetData` did not check `res.ok` on
> its Express POST and `writeLocal` swallowed every localStorage exception
> (quota exhausted, Safari private mode, enterprise policy), so `App.jsx`'s
> `catch { /* silent */ }` could not fire even in principle — three layers of
> silence over one lost pet. **READERS still resolve to defaults**, so a broken
> store degrades rather than taking a screen down. Callers must handle a
> rejection and SHOW it; `Otter.jsx`'s `saveSettings` needed a catch it did not
> have, because two of its call sites drop the promise.
>
> Every O.T.T.E.R. parse failure carries `describeResponse(data)` —
> `[stop_reason; blocks; chars of text]` — because "Try again" was the same
> sentence for a paused tool run, an empty response, a refusal and malformed
> JSON, and two distinct defects hid behind it in one evening.

> 🚨 **THE LAST TWO ARE CALLER GUARDS, AND THAT IS A DIFFERENT JOB FROM THE
> REST OF THIS LIST.** `otterRoutes.test.js` asserted that the parser maps
> `/api/software/:slug/quiz-history` onto `quiz.put`. It was correct, it
> passed for twenty sessions, and **nothing ever requested that URL** — the
> whole quiz feature was plumbing with no tap. Four features have now shipped
> in that state (the folder tree S27, task templates S28, quiz history S30,
> and `setOtterAdapterMode`, dead from S10 until A4 gave it the `Library`
> control on 2026-09-07 — six weeks of two comments describing a control
> nobody had built). A test that pins a
> MECHANISM cannot tell you the mechanism is reached; `quizWiring.test.js`
> asserts that `nextQuestion` actually calls the writer, and fails if the call
> is removed while every other test stays green.

> ⚠️ **WHAT `writeGate.test.js` CANNOT SEE, stated because a green suite here
> reads like proof.** Nothing in this suite mounts React, so it can assert that
> a surface REFERENCES the gate and passes `ready`, but not that a denied
> control actually renders greyed. Proven, not assumed: deleting `GatedAction`'s
> dimming entirely leaves **803/803 passing**. The appearance needs a signed-in
> session, which nothing here automates.
>
> The other half of that lesson is why the guard requires the gate to be
> **called**: its first draft asserted only that `TimelineView.jsx` mentioned
> `useProjectAccess`, and replacing the call with `const canWrite = true` while
> leaving the import in place kept all five assertions green — the exact defect
> S29 existed to fix, reintroducible in one line.

> 🚨 **AN ALLOWLIST TEST PINS THE MECHANISM, NEVER THE CALL SITE**, and the
> difference is a whole class of bug. `columnAllowlist.test.js` proves
> `toColumns` drops `role_slug` and keeps `assigned_role_slug`. It says nothing
> about which key a caller sends — so the template branch could send the wrong
> one, have it dropped with a console warning, create tasks with **no role**,
> and leave every allowlist test green. `taskPayloadKeys.test.js` is the
> source-level guard for the other half (the shape `noHardcodedModels.test.js`
> established), and it is narrow on purpose: it reads the argument object of
> `addTask()` calls and nothing else, because `role_slug` is a legitimate key
> inside the template jsonb AND a real column on `budget_lines`. A blanket scan
> would be wrong in both directions.

> 🚨 **What this suite CANNOT tell you.** Nothing in it MOUNTS a React
> component; there is no `@testing-library` in this repo. S26 shipped an app
> that rendered a blank page while 658 vitest cases, 52 pgTAP suites and two
> production builds all passed, because a `useCallback` dependency array named
> a `const` declared below it and dependency arrays are evaluated **during
> render**. Playwright is the only job that can see that. See §17.

**Playwright** — two projects. `chromium` covers sign-in → home with an
RLS-scoped directory, the admin invite flow, and forgot-password. `chromium-web`
runs against a real built web bundle and covers deep links, history sync and
signed-out deep links. Since F14 (2026-11-30) one spec, `pdf-text.spec.ts`,
runs on both and signs in to nothing: it opens a text file of the site, not
the app, and reads PDFs built in the test through the browser's reader (the
dev lane imports `src/lib/pdfTextBrowser.js` by its served path; the web lane
reads the built entry for the lazy chunk's and the worker's names, checks that
nothing of the PDF package is in the entry and that the worker is served as
JavaScript, and reads the same PDF with them, a worker of the page's own
making handed to pdf.js as the reader hands it). Since 2026-12-01 its dev lane
also holds the reader's limits, five cases in all: no worker left after a
refused read; a worker that could not start not kept; the size limit, the
package held back, a worker that never arrives, one that never answers and one
that falls over, with stand-in workers served in the worker file's place; and
a read stopped in the middle of a 64 MiB page, or ended by its worker's error,
let go of by the browser's collector (`page.requestGC()`). Run alone it needs both
projects named (`--project=chromium --project=chromium-web`): without them
Playwright loads every spec of both lanes, and the sign-in specs stop the run
as they load where their password is not set (OUTSTANDING F14-14).

**pgTAP without Docker.** The development machine has no Docker, so
`supabase test db` only runs in CI. `scripts/tap-hosted.py` bridges the gap:

```bash
python scripts/tap-hosted.py out.sql [migration.sql] suite.sql
supabase db query --linked --file out.sql
```

It emits one self-contained script that builds a collector schema, redefines
every pgTAP function the suites use, strips the suite's own transaction
control, and always `ROLLBACK`s — nothing is ever committed. Passing a
migration *before* the suite tests an unapplied migration together with its
suite in one rolled-back transaction.

> **The rule that makes it trustworthy: `collected` MUST equal `planned`.** A
> pgTAP function the shim forgot to rewrite still executes and still burns a
> plan slot, but never reaches the collector — so it vanishes from the pass
> count. If the two numbers differ, the run is *lying about coverage*, not
> merely failing.

**pgTAP traps learned the hard way** — worth carrying into any new suite:

- `throws_ok(sql, arg2, arg3)`: a 5-character `arg2` is treated as a SQLSTATE
  and `arg3` becomes the expected *message*. Use the message form.
- The `tests` schema is runner-only. De-authenticate before a mid-file
  `tests.login_as` with a claims reset and `RESET ROLE`; calling
  `tests.logout()` while `authenticated` is a 42501.
- Inside one test transaction `now()` is **frozen**, so retention probes need a
  *negative* interval.
- Hosted `storage.protect_delete()` blocks direct SQL DELETE on
  `storage.objects` — pin storage policies via `pg_policies` and probe writes
  by INSERT only.
- Re-running an edited-but-applied migration on dev needs
  `supabase migration repair --status reverted NNNN` then
  `db push --include-all`.

**Two general lessons the test suite itself taught:**

1. *"The server is done" is only true if a client can reach every state the
   server supports.* A soft delete with no listing RPC is a one-way door, and it
   read as complete because the write path was fully pinned.
2. *Beware fixtures more careful than the client.* 94 passing probes missed a
   non-functional editor grant because every fixture supplied a column by hand
   that the real client correctly omitted.

---

## 16. Security posture

The current position, from the 2026-07-30 TPN re-audit (`TPN_AUDIT/`, MPA
CSBP 5.3/5.3.1):

**Shield tier eligibility: None — but for the first time the blockers are
countable rather than structural.** All three of the April baseline's
immediate-action items are closed. Authentication moved from a single shared
password to Supabase Auth with TOTP, a four-tier role model and RLS-enforced
RBAC pinned by pgTAP in CI. Content lifecycle went from nothing to an
append-only per-file event stream with deletion certificates that outlive the
workspace they belonged to. The Anthropic key is out of client storage
entirely. Six baseline findings are resolved outright and nineteen materially
reduced. Counts: 3 CRITICAL, 43 HIGH, 31 MEDIUM, 7 LOW, 1 INFO, 6 RESOLVED.

**The honest framing for a studio conversation:** the *technical* controls have
improved enormously and are close to defensible; the *organizational* ones —
policies, vendor risk, incident response, supply chain — are essentially
untouched, and those are where a Silver or Gold assessment spends most of its
time.

**One open critical remains, and it is owed to a human:**

1. **A live workspace-admin credential for `wilson-dev` was published in this
   public repository.** Session 15 removed every occurrence from the working
   tree and rewrote the instructions that told operators to rotate the password
   *back* to that literal — which is why it stayed valid for eleven sessions.
   **The value is in git history permanently, so rotation is the only remedy**
   (`docs/OWED_AUDREY.md` §0). No code change can close this one.

**Closed in Session 17** — *Privilege changes are unaudited* (TPN-LOG-005).
Migration 0030 adds `trg_ws_members_audit`, a SECURITY DEFINER capture trigger
writing every role promotion, deactivation and rate-card grant into the
server-reserved `app_events` `'admin'` stream (`WIL-4105` / `WIL-4106` /
`WIL-4107`). It fires only when `app_role`, `is_active` or a rate-card grant
actually changes, so profile edits do not bury the four transitions that
matter. Note the coverage boundary: Edge Functions that change privileges run
as `service_role` with no `auth.uid()`, so the trigger records those with a
NULL actor while `logAdminEvent` records the real one — `context.source` and
`context.db_role` exist to correlate the pair.

Session 17 also closed a defect the S16 handbook review had surfaced but that
no audit pass had: **`custom_access_token_hook` was executable by `anon`**, not
merely by any signed-in caller. Since it takes its target user id from the
caller-supplied argument, the public anon key alone was enough to compute any
user's full claim set. See §4.9's `0011` → `0030` ordering rule for why it had
been silently re-granted.

**Named strong points**: table-layer tenancy (Cloud and Content are the
strongest domains); four append-only RLS-enforced audit streams; per-tenant AI
keys as correctly-implemented AES-256-GCM with a 32-byte key check and a
per-record IV; and the operator tier's SQL-only grant.

**Named weak points**: logging has no aggregation, no alerting, and sign-in and
operator-console access are unlogged; `app_events` and `edit_history` purge at
90 days against a 1-year requirement; the local Express server's bare CORS and
unvalidated URL fetchers; the public `user-avatars` bucket's unconditional
SELECT; Google OAuth material stored in plaintext on disk despite safeStorage
being correctly wired for the session; and Third-Party and Documentation, which
have not moved since April.

---

## 17. Known limits, and where they are tracked

Everything below is *known*, not discovered by a reader. The live list is
`docs/MASTER_PLAN.md` §6; TPN findings live in `TPN_AUDIT/FINDINGS.md`; owed
human actions live in `docs/OWED_AUDREY.md`; **everything currently broken and
unfixed is `docs/OUTSTANDING.md`** (S19), which is the one to read at the start
of a session — this section is limits by design, that file is faults.

**The database's per-row work (F7, 0137; counts measured on wilson-dev, 2026-11-13)**

- **Three policies still ask has_active_membership per row** of the 189 that call it (the 189 are on 65 tables; 283
  policies in all): `auth_events_insert`, which pins no company, and `workspace_members`' two read-side policies, which
  a sub-select would make recurse (§4.4). OUTSTANDING F7-01, F7-02.
- **Other helpers run per row**: `can_write_project` in 61 policies on 21 tables (0150 moved nine to
  `can_write_production_items`, which 14 policies on 7 tables call; measured on dev 2026-12-09), `can_access_project_money` in 34,
  `current_app_role` in 32, `fn_try_uuid` in 26 (22 on `storage.objects`, 4 on `realtime.messages`: plpgsql with an
  EXCEPTION block, so a sub-transaction per row, the cost §12.10 took out of the meter), `can_edit_shot_lists` in 22,
  `rabbit_money_segment` in 19, `can_access_project_legal` in 14, `is_live_workspace_admin` in 12,
  `moth_can_read_target` in 9, `moth_can_write_target` and `rabbit_legal_segment` in 8 each, `otter_is_course_owner` in
  7, `is_platform_operator` and `two_factor_satisfied` in 5 each. Most take the row's project. Counted, not timed: dev
  is too small to show their cost. OUTSTANDING F7-03.
- **The quota meter still reads both buckets of every company** on every upload, to find a key spelled other than
  `projects/<id>/` (cheap per object since 0137; only an index on a storage table would make that arm read less).
  F7-05.
- **storage-gc's guard is a scan of `files` per chunk**: 20 to 40 reads for a full page of 500 rows (measured in the
  tests), where it was 500. No provider filter is proved, so no index can serve it. F7-09.
- **readUploadRows (the AI file list) takes a generic plan from a connection's sixth call**: a walk of `app_events` by
  id that grows with the table, where its first five calls use the new index. Timed whole on dev, 5.1 ms then 8.6 ms,
  against 8.9 and 8.5 for the old shape timed the same way: at dev's size the indexes save little. F7-13.
- **An event naming an incompressible file id over about 2.7 kB cannot be inserted** (the file-id index's entry
  limit); the functions accept only ids of `file_` and 8 to 96 letters and digits, and dev's longest is 101 characters.
  F7-10.

**The office server (MO1, 0117)**

- **A directory over one call** reads complete only once catalogued whole. A directory over 5,000 files never reads complete, and the client must say so.
- **A row its folder has left** cannot be trashed, restored or moved, and the folder cannot be taken by another project until it leaves. The way out is pointing the project back.
- **A rename across calls can attach an id to a copy**, when a file of the same name, size and time is met before the original's directory has been read. The rows stay true to the files.
- **A script on WILSON's own page can name another person's id on the add route.** Foreign pages, frames, windows and origins are closed, and a wrong drive is refused. Closed: the route takes the id from a verified bearer token.
- **A real file with a short-name shape (`ABCDEF~1`) is not listed.** Neither is one over 2,000 bytes of path.

**The record of what changed (MO1, 0119)**

- **About 3,000 files is the most a folder delete fits in 8 s,** because each file writes a row. A larger one times out and nothing is deleted.
- **A catalogue call of 1,000 new and 1,500 gone is about 6.4 s of writes** before the apply's own work. The client that walks a server sends fewer, and treats a timeout by sending less.
- **A file left in a folder deleted under a renamed money category reads as ordinary,** live and in this record alike. The folder guard could refuse that delete, in a later migration.
- **The purge is one plain DELETE across every company.** At a real volume, watch its time.

**Moves and the Moth trash (MO1, 0118)**

- **A move between projects on an office server waits for the computer that began it.** Its row moves first. If that laptop never comes back, or its owner lost a project or left, the row and the real file disagree until someone settles it. After 24 hours whoever may check both folders can find it (`network_share_stale_moves`) and call it off (`not_moved`). Only that computer can say it did move. A personal space stays its owner's, so a file leaving one needs its owner.
- **A late laptop does not rename after a call-off.** Closed: the desktop reads what is pending from the server before it renames.
- **A plain writer on two projects can call a move on office-server files from a browser**, which the server cannot tell from the desktop. The rows wait as above.
- **A file in a batch half of which went back cannot be undone whole.** It answers `changed_since`, and the rest goes by Move to.
- **Files' own delete can land on a row a move was holding**, judged by the project it was leaving. Moth's path locks first; the generic one was left, bounded and restorable.
- **Past about 20,000 files trashed within 30 days in one company**, a member's trash view can reach the 8 s, and needs the partial index in the runbook's row.

**Storage (MO1, 0115)**

- **One `.list()` as a signed-in person reads the whole bucket, every company's.**
  `storage.search` runs row security before its name filter (`LIKE` is not leakproof).
  Measured on dev after 0115: about 1.2 ms an object, so a bucket of 5,000 objects takes
  about 6 s a list. A signed URL looks up one object and costs about a millisecond more.
  So nothing that runs often should list: an exact-name check is `exists()`. The shot
  re-file and the receipt move still list (MOTH_DESIGN.md's note on 0115).

**AI generation (S19)**

- **`ai-proxy` streams through a Supabase Edge Function with a ~150s deadline,
  and a call that overruns loses its stream rather than degrading.** It is a
  cliff, not a slope. This became live in S19: the replacement model thinks
  before answering where Sonnet 4 did not, which put D.O.G.'s full-deck call at
  a measured 137.9s until `effort: 'medium'` brought it to 69.1s. Any new call
  site with a large `max_tokens` should be timed, not assumed — and effort is
  the lever, set on the REGISTRY entry (§ ai-proxy).
- **The ai-proxy body whitelist drops unknown fields silently.** Adding a
  parameter at a call site does nothing until it is added to the Edge Function
  too, with no error to say so. This cost S19 a probe control before it was
  spotted.

**Files (S27)**

- **There are still THREE file stores, and only two are live.**
  `public.files` + the `rabbit-files` bucket is the real one on Supabase and
  Local Server. `managedFiles` is **local_server-ONLY** — versioned records
  beside real files on disk, reached through `window.electronAPI.rabbit`.
  `project.documents` / `visualAssets` are base64 data-URLs on the project row,
  written only on Local Server; the cloud adapter **refuses** a create or
  update carrying them (S15's `ATTACHMENTS_MSG`) rather than dropping them
  silently. FileManager picks a store via `ctx.supportsManagedFiles`.
  🚨 **Do not gate on `window.electronAPI` to decide this.** It is true
  whenever WILSON runs as a desktop app, *including when the selected backend
  is Supabase* — which is exactly why files were unreachable from every entity
  surface in cloud until S27.
- **A file has two independent axes.** `folder_id` says where it is FILED (a
  row in the 0041 tree); `scene_id`/`shot_id`/`level_id`/`experience_id`, like
  `phase_id`/`asset_id`/`task_id` before them, say what it is ABOUT. They agree
  by construction because `uploadFile` derives the folder from the container
  entity — one writer. A task attachment legitimately lives in its asset's
  folder, which is why the task does not move it. An invoice or a receipt
  with no folder of its own (today the budget's uploads, whose container is
  the project) takes the project's INVOICES category folder, read by its
  kind and path (the planner's spelling, `INVOICES_PLANNED`) and made under
  the project's root where the tree lacks it; a failure is said in the
  console and files it at the top (Audrey's ruling of 2026-10-30, M1-L6;
  `invoiceUploadFolder.test.js`). Local Server mode's upload route files it
  there too since her ruling of the same day (`electron/projectFileStream.cjs`:
  the streamed PUT writes the INVOICES row on a financial row as `folder_id`,
  through `invoicesFolderOfBundle` with main.cjs's planner row and its one row
  writer; `docs/OUTSTANDING.md` M1-L7, closed. There were two routes then; F12
  removed the base64 POST, which nothing called, on 2026-11-18).
- **All file links are `ON DELETE SET NULL`.** Deleting a scene, or a folder,
  must not delete the file ROW: the blob stays in the bucket and the row is the
  only thing that knows where it is.
- **Cloud deletes are SOFT and the blob is deliberately left in place** (0014);
  blob GC remains a documented known gap.

**Video (S40) — §12.7c carries the detail**

- ✅ **The local Express server is authenticated (B3, 2026-09-07).** Its
  `managed-files/:id/stream` route still serves **original media bytes** with
  Range support — that is the feature — but every one of the ~94 `/api` routes
  now demands the per-launch token, and `cors()` answers the renderer's own
  origin instead of `*`. Measured on the running app: `GET
  /api/rabbit/projects` from a process outside Electron returned the project
  list before and returns 401 with an empty body after. See "The local server's
  security model" above for the two arms and for what is deliberately left
  unguarded.
- **s3 video playback and s3 still-display are built** (P1, 2026-10-28):
  `storage-read-urls` signs a thumbnail for 3600 s, a body read once for 300 s
  and a streaming body for 3600 s (§12.7b). No S3 workspace exists on any
  environment, so the live proof is Audrey's test bucket on the beta after the
  function reaches staging. A download from a bucket still reads the whole
  body into memory (`downloadUrl` answers null for s3): recorded in
  OUTSTANDING.
- **Professional codecs need an ffmpeg binary that is deliberately not in git**
  (the repo is public). Browser-native formats work with no binary at all.
- **`canThumbnail()` refuses video on purpose.** The video decoder is a separate
  entry point; widening that gate silently disables every video preview.

**The workspace drive (S34/S35)**

- **A changed drive reaches other machines at next launch/sign-in** — no live
  re-broadcast — and **the web Admin Terminal cannot probe reachability or
  detect mapped drives**; both are stated in the UI rather than papered over.
- **The drive feeds the same synchronous fs calls every root always has**, so
  a NAS that dies after passing its configuration-time probe can stall the
  main process for the SMB timeout. Async resolution is S40/S42-scale work.
  Since F3 (2026-10-31) a request no longer reads the project's bundle or
  re-checks its sub-folders while the bundle is kept in memory (§3.1): one
  stat of the file instead. The path's folders are still checked on every
  request, and a demo folder is still stat'ed by every root question (3 to 5
  times a request: OUTSTANDING F3-04).
- **The kept project file's limits (F3).** A bundle in a demo folder on a
  NAS that another machine changes can be served stale while Windows caches
  the share's file times (about 10 s); two machines writing one demo folder
  was already last-writer-wins. On FAT, whose times step in 2 s, a hand edit
  of the same size within 2 s of the app's own write is not seen until the
  next write. The bundle is not synced to the disk before its rename: after
  a power cut the rename can land before the text, leaving a file of zeros
  where the in-place write could leave a torn one (the migration's archive is
  synced, because the live stores are removed after it). Replacing a file
  needs every other program that holds it open to allow a delete (one that
  does not makes the write fail where writing in place succeeded), and the
  new file takes the folder's attributes and permissions, not the old
  file's. A `<file>.tmp` left by a rename Windows refused holds the newer
  text until the next write replaces it; nothing reads it, but in a
  `_DATABASES` folder or beside a demo folder's `wilson-demo.json` she can
  see it, and two machines writing one NAS demo folder share the name. A
  read's write-back and a mirror are tried once (a folder she can only read
  must not stall every request on the retries); a read-only bundle is kept
  reconciled in memory and written by the next save. A mirror deleted by
  hand returns at the next pass; one edited by hand, or written by another
  machine, stays until what it mirrors changes. Past 64 MiB of kept projects
  the list reads each from disk again, as before F3, and pays for the text
  it keeps (build review rounds 1 and 2).
- **"Root unknown because the read failed" is not a modelled state** —
  last-known-good stands in for it (a transient Supabase blip must not
  retarget a machine onto its local default; the split-storage failure is
  worse than a visible one).
- **The 0049 folder guard reads the app-role claim only** — a project manager
  holding app role `user` cannot set their project's folder. Deliberate (the
  drive's layout is workspace storage, not project content); if beta shows
  project managers need it, `fn_project_folder_root_guard` and
  `canSetProjectFolder` change together.
- **The folder controls are desktop-only and the client seat is cloud-only.**
  Both Change buttons need the OS directory picker, so they render only in
  the desktop app (§5f); and `canSetProjectFolder` is keyed on `workspaceId`
  — a `local_server` / signed-out solo desktop has no roles, so the Express
  containment check is the only gate there, by design.
- 🚨 **`files_dir` OUTRANKS `folder_root`** in `resolveProjectFilesDir`, so it
  carries the same boundary weight. The generic project routes may only
  CLEAR it (the reset control) or pass it through unchanged; the guarded
  relink-apply route is its one writer. A guard on `folder_root` alone is
  bypassable — that was a confirmed HIGH in S35's own review.
- **Remote access is the customer's VPN or NAS relay, never a WILSON
  service** — §12.7 is the setup guidance, TS-2 is the TPN control, and the
  UNC-form check against a real NAS is owed before this is promised to a
  customer.

**Petal cloud is metered and gated (S41, migrations 0055 + 0056)**

- 🚨 **`petal_storage_quota_insert` is the schema's FIRST `AS RESTRICTIVE`
  policy**, and it had to be: `rabbit-files` INSERT already carries two
  permissive arms, and permissive policies OR together. Measured as a breaker —
  dropped to permissive it does not merely fail to meter, its own money
  exemption becomes a GRANT and admits a write `rabbit_files_money_insert` was
  refusing. **One keyword re-opens what 0038 shipped and 0039 closed.**
- 🚨 **A RESTRICTIVE policy is evaluated for EVERY INSERT into
  `storage.objects`, not just the bucket it is about.** Four buckets share that
  table (`assistant-files`, the pet's chat files, since 0168), so the predicate is written to PASS for everything it is not about
  (`bucket_id <> 'rabbit-files' OR …`). Without that leading arm, a company
  over its media quota stops being able to upload AVATARS.
- 🚨 **NULL-safety INVERTS under a restrictive policy** — a NULL denies rather
  than leaking. `SUM()` over zero rows is NULL, so a dropped `COALESCE` refuses
  the first upload into every new workspace and looks exactly like the quota
  working. Post-condition and suite probe 18 both pin it.
- **The meter reads `storage.objects.metadata->>'size'`, not
  `files.size_bytes`.** Measured on staging: `rabbit-files` held an object while
  `public.files` held ZERO rows, so a files-derived total reads 0 while real
  bytes sit in the bucket. `size_bytes` is also client-supplied and in
  `FILE_COLUMNS`. **This is the first reader of that column in the repo.**
- **`rabbit-files` + `rabbit-thumbnails` are metered; `user-avatars` is not.**
  The gate is on `rabbit-files` INSERT only. Suite 65 pins BOTH directions —
  dropping thumbnails from the bucket list is caught by probe 25, which exists
  because the exclusion had a probe and the inclusion did not.
- **Money paths and the project manifest are EXEMPT from the gate.**
  `FINANCE/RATES.json` is a mirror rewritten on every rates change, invoices are
  how a company pays Petal, and the manifest is WILSON's own bookkeeping.
  ⚠️ The manifest exemption tests the FILENAME as well as the depth: `[3] IS
  NULL` alone would let `projects/<id>/dailies.mov` through, a whole object at a
  time.
  ✅ **BOUNDED BY SIZE since 0078** (Audrey's ruling, 2026-09-09): the exemption
  holds only up to `rabbit_quota_exempt_max_bytes()` — 25 MiB — at BOTH
  enforcement sites (the policy and `reserve_upload_bytes`). Above it a money
  file is weighed like ordinary media: still uploadable with room to spare,
  refusable without. An UNKNOWN size keeps the exemption, so the mirror and the
  manifest are never blocked by absent metadata. ⚠️ The bound is applied to the
  manifest and mirror arms too, not only to invoices — see §12.10 for why that
  is acceptable and what it costs.
- ✅ **The predicate WEIGHS the incoming object: `used + incoming <= quota`
  (0057).** S41 shipped `used < quota` deliberately, and it was right while the
  per-object cap was 50 MB — the overshoot was bounded and trivial. At 50 GiB
  the same shape let a brand-new free-tier workspace land an object fifty times
  its whole allowance on its first upload, so the argument that made it correct
  is the argument that made it wrong. Suite 66 probes 14, 17 and 18 pin the
  refusal, the acceptance and the `<=` boundary.
- 🚨 **The incoming size is read from `metadata->>'size'` OR
  `->>'contentLength'`, and reading only the first breaks every resumable
  upload.** storage-api checks permission twice — a rolled-back trial insert at
  upload creation, then the real write at completion — and the trial carries
  `contentLength` while the committed row carries `size`. A `size`-only read is
  NULL at creation, and **under a RESTRICTIVE policy a NULL DENIES**. Suite 66
  probe 15 is the tripwire; probe 16 pins the converse, that an unknown size
  falls back to `used < quota` rather than refusing.
- 🚨 **The free tier is 5 GiB (0057), raised from 1 GiB.** A 1 GiB trial cannot
  hold one clip next to a 50 GiB per-file cap. The number lives ONLY in
  `storage_free_tier_bytes()`; the client reads the resolved figure back from
  `workspace_storage_usage()`.
- ✅ **CONCURRENT uploads can no longer exceed the quota (0073, Track C).** A
  resumable upload RESERVES its bytes in `public.upload_reservations` before
  `tus.Upload.start()` — `reserve_upload_bytes(path, bytes)`, SECURITY DEFINER,
  evaluating the SAME predicate as the policy under a per-workspace advisory
  lock — and `workspace_petal_bytes()` adds active reservations to the total
  the RESTRICTIVE policy weighs, so the second of two uploads that together
  exceed the quota is refused at START, with the standing over-quota sentence
  (HTTP 402 through PostgREST, SQLSTATE `PT402`). 0057's attempt metered a
  table TUS never writes; suites 66/13 and 77/48 both assert that meter still
  does not move (live on the hosted projects; CI's stack starts without
  storage-api, so there both inserts are skipped and the probes are controls
  only). **Two things that had to be true at once:** the policy now
  passes the object's own key (`rabbit_petal_storage_ok(project, incoming,
  path)`) so an upload's own reservation is never weighed against it, at the
  tus trial insert or at completion; and the reservation arm EXCLUDES any
  reservation whose object has landed, so object and reservation are never both
  in `used` for the same instant, whatever the client does next — suite 77
  probes 23–27 (23–25 failed by breakers B2/B3 before 0073 touched dev; 20,
  26–27 and 30 by the review round's breakers against dev and staging — the second C1
  hand-off has the table). **Limits, both directions:** only the
  resumable path (bodies over 50 MiB) reserves — a standard PUT lands in one
  request and is weighed as it lands; a reservation lasts 24 h (Supabase's own
  TUS URL expiry, past which the upload cannot complete anyway) and a lapsed
  one cannot admit an over-quota object because the policy re-weighs at commit;
  reserved space shows as USED in `workspace_storage_usage()` and the operator
  summary until the upload lands, is released, or expires; a database without
  0073 makes the client upload UNRESERVED (PostgREST `PGRST202`, said in the
  console) with the policy still gating at commit — exactly the pre-0073
  behaviour, never a refusal. An abandoned upload's reservation expires and is
  certified `upload_abandoned` by the sweep (§12.4): the certificate names the
  abandonment, not the disposal of bytes, which SQL cannot see. **How a
  reservation closes (0074, Track C / C2, Audrey's rulings of 2026-09-07):**
  the upload lands → `release_upload_reservation` (`released`; the meter had
  already stopped counting it). The upload FAILS with an error the server
  answered (a 5xx, the session expired mid-way) → the client calls
  `abandon_upload_reservation(path, reason)`, which closes the row `abandoned`
  and writes the `upload_abandoned` certificate AT ONCE with the error text
  (ruling 1; a "failure" reported after the object had in fact landed closes
  `completed` and certifies nothing). The NETWORK dropped → neither RPC can
  cross it; the row expires at 24 h and the hourly sweep certifies it, as does
  a closed tab, a crash or the app quit mid-upload. The person next opens
  Files → `release_stale_upload_reservations(keep)` closes their OWN open rows
  except the keys that tab is still uploading, WITHOUT a certificate (ruling 2:
  those rows lose theirs — so a closed tab no longer holds its bytes for a day
  against the same person's retry). The company is torn down →
  `sweep_open_uploads` closes every open row before the CASCADE and the
  abandoned paths are certified in `platform_audit` as `WIL-7012` (§5). **Two
  stated limits:** a second browser tab cannot see the first tab's in-flight
  keys, so opening Files in tab B while tab A uploads releases A's row early —
  the policy still refuses an over-quota object at commit, so the cost is a
  late refusal, never an over-quota object; and there is NO per-person cap on
  active reservations (ruling 3): a member who can write one project can
  reserve the whole quota under fabricated keys until the 24 h expiry, which
  is the bound. A database with 0073 but not 0074 makes the client fall back
  to release on failure (PostgREST `PGRST202`, said in the console) and answers
  0 to the stale release — the pre-0074 behaviour, never a refusal. And both "landed" tests — the meter's
  exclusion arm and the sweep's classification — key on the object's CURRENT
  name (`storage.objects.name`, then `files.storage_path`): nothing renames a
  Petal object today (a move is a `folder_id` change), but a future rename
  inside a reservation's 24 h would make an unreleased row count again and let
  the sweep certify a completed upload as abandoned; the durable alternative,
  if renames ever ship, is the `uploaded` `file_events` row, which snapshots the
  path at upload time. The client's courtesy check (`classifyUpload`) reads the
  same `usedBytes` and so refuses the second of two concurrent clips FIRST,
  with the same "uploads in progress" sentence — the server's refusal is the
  one a direct REST caller meets. And the reservation is written by the
  CLIENT: an older desktop build, a stale web bundle or a direct call to the
  storage REST API uploads unreserved and is gated only at commit, exactly as
  before — the policy is the enforcement; the reservation is the early answer,
  and it protects everyone else's uploads from the one that wrote it.
- ✅ **Invoice activity is hidden from non-managers (0074, Track C / C2,
  Audrey's ruling 22).** `file_events.is_financial` is snapshotted at capture
  by one definition — the `files` row's flag OR a row-shaped key under
  `INVOICES/` / `FINANCE/` — and `file_events_select` shows a flagged row to a
  non-money reader ONLY as its `purged` certificate; workspace admins and
  project managers (`can_access_project_money`) see every event, and
  `log_file_downloaded` flags an invoice read the same way. Suite 78 (49
  probes, ten breakers, each failing the probes it was built to fail).
  **Limits, both directions:** the flag is a SNAPSHOT — a file that becomes
  financial LATER keeps its earlier events unflagged, and a purged invoice that
  lived outside a money segment before 0042 stays unclassified (its certificate
  is visible to everyone anyway); a plain member simply sees fewer rows — there
  is deliberately NO "hidden rows" indicator, because an indicator is an
  existence oracle for invoices; and a workspace admin's money visibility rides
  the JWT role (0026's read-only rationale), the same basis as the admin arm
  beside it. Replaying 0027 or 0047 after 0074 would revert part of this;
  0074's post-conditions 3–5 are the tripwires.
- 🚨 **DELETING FILES DOES NOT FREE SPACE.** A cloud delete is soft (0014) and
  `storage-gc` refuses a trashed row for 30 days, while the meter reads
  `storage.objects`. Every over-quota message says so, because the obvious
  advice ("remove some files") is a remedy that cannot work.
- **`workspace_petal_bytes(uuid)` is service_role-only (0056).** It takes an
  arbitrary workspace id and does no membership check — deliberately, since the
  policy needs it unfiltered and SECURITY DEFINER is what stops the total
  depending on who asks. Clients read `workspace_storage_usage()`, which
  self-gates. ⚠️ **A RESTRICTIVE denial reports a different Postgres message
  than a permissive one — it NAMES the policy.** Measured at the SQL layer only;
  whether storage-api forwards it to a browser is untested, so nothing parses it.
- ⚠️ **`operator_storage_plan_summary()` calls `workspace_petal_bytes` once per
  company, and that aggregate is an unindexable scan over both buckets.** Fine
  at today's tenant count; it is the operator console's default screen and is
  re-fired after every write, so it is the first thing to watch as companies or
  objects grow. Not addressed.

**The storage provider registry (S36, migration 0050)**

- **S36 built the registry and NO provider.** `workspace_storage_provider_chk`
  lists only `petal` and `network`; suite 60 asserts `gdrive` and `s3` are
  still REFUSED. That is the session's promise, not an omission — see §12.1a.
- 🚨 **Postgres reports a CHECK violation by the ALPHABETICALLY FIRST
  constraint name, not the one declared first** (measured on dev, 2026-08-07),
  and `throws_ok` matches `SQLERRM` exactly. A new constraint can therefore
  steal an existing suite's expected message and the failure reads as
  unrelated. `workspace_storage_root_provider_path_chk` is named for its sort
  position; suites 58/59 also name `provider` in every fixture so each probe
  violates exactly one constraint.
- **The provider is not yet plumbed into the upload decision.**
  `supabaseAdapter.uploadFile` passes `WORKSPACE_PROVIDERS.PETAL` as a
  constant, because that adapter IS Petal cloud. S37 changes that one argument
  to the workspace's configured provider; it does not add a branch.
- **`rabbit:set-workspace-root`'s IPC payload is still `{rootPath, rootKind}`**
  with no provider, and that is currently correct: the only provider that has
  a filesystem root is `network`, and 0050 refuses a `root_path` under any
  other one, so a pathless provider pushes null by construction.
- **A project folder under a non-filesystem provider is refused, not
  modelled.** `fn_project_folder_root_guard` (0049) already fails closed when
  `root_path IS NULL`, which is both staging's live row today (an admin
  mid-setup) and the shape every bucket-backed provider will carry. Suite 60
  probe 31 pins it. No 0049 change was needed.
- **`provider_config` has no reader yet.** It exists so S37 cannot add flat
  per-provider columns, and its CHECK is written as the general rule (petal and
  network take none; anything else must be a JSON object), so widening the
  provider CHECK permits a config with no edit here.
- **`updateFile` strips `storage_provider`, `storage_path` and the other guarded
  columns (MO1, 0114)**, as the Express PATCH routes do, and the database refuses
  them from a client (`fn_files_body_guard`). The asymmetry S14 left is gone.

**Thumbnails (S39 migration 0053; ROUTING REVERSED BY S44, migration 0054)**

- **Cloud only, and images only.** The desktop's Local Server tier keeps its
  own `sharp` pipeline and its six Express routes; nothing there changed. TIFF
  has no cloud preview (browsers cannot decode it) and SVG is excluded
  deliberately. **Video has no thumbnail on any tier — that is S40.**
- ✅ **A thumbnail LIVES WHERE ITS SOURCE LIVES** (S44, 0054). This entry
  previously read *"a BYO-storage workspace's previews live on Petal … a
  decision Audrey has not explicitly confirmed"* — **she confirmed it, in the
  opposite direction, on 2026-08-08, and S44 shipped it.** A preview now goes to
  the provider its body went to, and is disposed of there. §12.7b carries it.
- ✅ **An `s3` workspace's previews are DISPLAYED** (P1, 2026-10-28): signed
  in the company's own bucket by `storage-read-urls`, only for a row the
  caller can read, renewed while on screen (§12.7b).
- ⚠️ **A `network` workspace has no cloud preview** — and, measured
  2026-10-28, no cloud row for its media at all: the media is recorded in the
  desktop's Local Server mode, so its browser panels say where it is instead.
  The rule is uniform; its outcome is not. Listing those files in the cloud is
  Audrey's question (walkthrough 85, P1, Q1–Q2).
- **No orphan sweep over ANY thumbnail location** — neither `rabbit-thumbnails`
  nor a customer bucket (WILSON never enumerates one, §12.4). The queue drain
  and teardown cover the Petal side only. A thumbnail stranded by a browser
  dying between its upload and a refused `files` insert is retained with no
  certificate, on either provider. The compensating delete reports failures
  rather than swallowing them, which is what makes that case visible at all.
- ⚠️ **Teardown sweeps Petal-hosted previews only** (`.neq('storage_provider',
  's3')`), and **counts** the customer-bucket ones on WIL-7005 as
  `byo_thumbnails_left`. Their storage, their property — the same rule as the
  body. Both `byo_*` counts read `NULL`, never `0`, when the count could not be
  taken.
- ⚠️ **`files.thumbnail_url` is client-writable** through `FILE_COLUMNS`, the
  same asymmetry recorded below for `storage_path`. The GC's restorability
  guard and its workspace scoping bound the blast radius, and the guard now
  fails **closed** on a read error, but the column is not validated.
- **Signed display URLs expire after an hour**; a long-lived list re-signs only
  when its contents change.

**The folder tree and the manifest (S26)**

- **Per-member rate overrides are STILL not in `PROJECT.json`, and now that is
  a design boundary rather than a gap (S27).** Audrey asked for "unique margin,
  unique contingency, unique team member rates" in the project folder's file.
  Margin and contingency are in the manifest — `projects_select` admits any
  active workspace member, so they were already readable by anyone who can open
  the project. Rates live in a **separate, money-gated file**,
  `projects/<id>/FINANCE/RATES.json`, because the manifest's own path is
  readable by every project member and `project_rate_overrides_select` is
  manager-only. Putting them in one file would hand the team the figures RLS
  just denied.
- 🚨 **`public.rabbit_money_segment(text)` is the ONE definition of a
  money-gated path segment (0042; `INVOICES`, `FINANCE`, and since 0088
  `LEGAL`).** Its row twin is `public.file_row_is_money(flag, path)` (0088):
  every `files` row decision — the four row policies, `log_file_downloaded`,
  `fn_trash_authz`, the realtime skip, the edit-history snapshot — asks that,
  never the flag alone. Since 0092 each of those also asks the Legal twins
  (`file_row_is_legal`, `rabbit_legal_key`, `file_event_is_legal`) to pick
  the Legal audience (`can_access_project_legal`) over the money audience
  for a LEGAL row, key or event; the lock is the same, the audience is not. The Edge Function `storage-presign` carries a copy of
  the list (`supabase/functions/_shared/moneySegments.ts`), held to the
  function by `storagePresignBoundary.test.js`. The three base `rabbit-files` storage
  policies negate it; the four money policies assert it. Adding a third
  reserved segment is a one-line change to that function — **never** a
  parallel set of policies, because permissive policies OR together and a base
  policy that forgets the new segment serves the file to everyone regardless of
  how correct the gated policy is. That is exactly how 0038 inverted the
  invoice gate before 0039 fixed it in six places.
  **It is NULL-safe by construction and that is load-bearing:** a path with no
  third segment (`PROJECT.json`) must classify as NOT money-gated, or the
  manifest becomes unreadable and unwritable by everybody.
- **The manifest could only ever be written ONCE per project, until 0042.**
  Supabase Storage implements upsert-over-an-existing-object as an UPDATE on
  `storage.objects`, and that bucket had no UPDATE policy — 0027 created
  SELECT/INSERT/DELETE and nothing since had added one. The first write landed,
  every later one was refused, and `writeManifestSoon` logged a reassurance
  that was false on that backend. Fixed; pgTAP 53 probe 6 is the regression
  test. **Local Server was never affected.**
- **`<slug>_FILES` is still not modelled in the folder tree.** Its name embeds
  the project slug, so it is the one folder whose path is not backend-neutral.
  S27 owned file storage and deliberately did not reconcile it: cloud files are
  addressed by an ID-based object key whose **third segment is the money gate**,
  so making object keys human-readable would move the gate onto a different
  word. The tree provides the readable view, and Local Server's real
  directories are where readable paths actually matter.
- **A category folder is created when its toggle is on or its first entity
  appears — never speculatively**, so a film project gets no `LEVELS/`.
  Turning a toggle back OFF removes nothing: a disabled category is simply
  absent from the plan, and neither implementation has a path that deletes a
  row the plan omits.
- **Renaming an entity MOVES its folder.** The `label` column exists so a
  future session can switch to a stable slug with no migration, but today the
  slug follows the name — matching what `electron/main.cjs` already did for
  assets, so no existing local project changed behaviour. Once S27 puts real
  files under these paths, "rename" becomes "copy every object" on Supabase and
  the decision is worth revisiting.

**Test coverage has a shape, and it has a hole (S26)**

- 🚨 **Nothing in the vitest suite MOUNTS `RabbitProvider`.** The suite is pure
  modules; there is no `@testing-library` in this repo and no eslint config.
  S26 shipped a commit where the provider threw on first render — a temporal
  dead zone in a `useCallback` dependency array — and **658 vitest, 52 pgTAP
  suites and two production builds all went green** while the app rendered a
  blank page. Only the Playwright job caught it.
- **So Playwright's green status is load-bearing in a way the other three jobs'
  is not:** *"the app renders at all"* is a claim only that job makes. A
  Playwright failure is not to be waved off as flaky before checking
  `document.getElementById('root').children.length` against the dev server.

**Money and the budget (S24)**

- **Money is manager-only in the DATABASE, and the UI does not know it yet.**
  `can_access_project_money()` gates all five money tables: a workspace admin
  of the project's own workspace, or a `project_members` row with
  `project_role = 'manager'`. A workspace *manager* holding only a project
  `member` seat gets nothing. It deliberately has **no unstaffed-project
  opening** (since 0151 neither has `can_write_project()`). `BudgetView.jsx` still renders its
  chrome for everyone — the data is empty and safe, the experience is not
  (`OUTSTANDING.md`).
- **Margin and contingency are each applied to the BASE, never compounded**,
  and per-line percentages are a **fallback**: `NULL` inherits the project
  default, an explicit `0` does not. Both rules live in `budgetMath.js` under
  test, and every Budget surface calls them (F2, 2026-10-31: until then the
  Crew and Talent tabs charged margin and contingency on the base plus the
  fees, and the client estimate on a total holding the talent's fees).
  `NOT NULL DEFAULT 0` on `budget_lines.margin_pct` would silently pin
  every line at 0% — a migration post-condition now refuses that.
- **The agency fee switched on with no percentage typed is 20%, on every
  surface** (her ruling of 2026-10-31, `AGENCY_DEFAULT_PCT`; until F2 the
  Summary read 20 and the Crew tab, the Topsheet and the line computations
  0). A typed `0` is a real value. The cloud's column stores 0 for a
  percentage nobody typed (0036: `NOT NULL DEFAULT 0`), so the default is
  WRITTEN wherever the fee is switched on with nothing typed (her answer to
  walkthrough 91's F2 Q1): the Budget Summary's and the project settings'
  switches ask `agencyPctOnSwitchOn` (unset, empty or 0 stored → 20, which
  also puts 20 over a typed 0 when the fee is switched off and on), the
  new-project form writes 20 when its box is empty, and the move to the cloud
  writes 20 for a desktop project with the fee on and no percentage at all.
- **A role nobody holds is priced at the Summary's rate** on the Crew tab
  (`roleRates`: the card's day rate with burden and overhead, a project's own
  rate over it; her answer to Q2), and **the client estimate's agency fee on
  the crew and the expenses is a line of its own** (Q3; the talent line keeps
  its fees, so nothing is counted twice; the Topsheet's expenses carry it,
  and the Expenses tab's *Expected now* tile shows it, Q5).
- **An expense's bid is the SELECTED version's** (her Q6, F2's third
  follow-up): a version keeps each expense's id, title and estimate when it
  is saved (`snapshotFromLive`'s `expenses`, read by the provider from the
  adapter at that moment — never `bundle.expenses`, which nothing loads),
  and again as they are when the budget goes active (`keepExpensesInBid`:
  read first, written with the lock's last writes, in its one undo step;
  on its own, the tab's *Keep today's estimates as its bid* for a bid
  locked before). That write sets only `expenses` and `expenses_kept_at` on
  the snapshot as stored, read again, and its undo and redo leave a save
  made since (`setVersionExpenses`); a save writes the whole snapshot. Then
  `expensesAgainstBid` gives the Expenses tab its *Bid* column, the
  *Locked* or *Selected bid* tile (with those removed since) and the bid's
  own fee. Every figure
  there is a cost: *Expected vs bid* is the estimate now against the bid's,
  *Actual vs expected* the old variance. A version saved before keeps none
  (`readVersion(...).expenses` null): "—" and a sentence. An expense edit is
  no unsaved change and an open writes none back (OUTSTANDING F2-11).
- **A tab's Bid total is its subtotal plus the fees**; the margin and
  contingency it shows stand beside it, not in it (`lineMoney`'s
  `bidTotal`; OUTSTANDING F2-05). The Summary's overall total is the one
  that adds them.
- **A rate edited inside a project must never reach the rate card.**
  `rate_cards` / `rate_card_entries` are workspace-wide;
  `project_rate_overrides` is the project-scoped layer, resolving
  *project override → rate card → blank*. Writing project rates back to the
  card would rewrite every other project's numbers, silently and
  unreconstructably.
- **Actuals are a line × pay-period grid, entered by hand.** They are NOT
  derived from `tasks.logged_days`. External people are typed in from invoices;
  internal staff will be written by a **timecard system that does not exist**
  and is explicitly out of scope until after the current session plan. Its seam
  is `budget_actuals.source`.
- **`budget_versions.snapshot` stores the percentages as applied** (and,
  since F2's third follow-up, each expense's estimate). Reading them
  live would let a later edit to a project default rewrite a closed project's
  history.
- **Invoices are financial documents and are gated as such (0038).** Attaching
  one works on the **web** now — a plain `<input type="file">` plus
  `adapter.uploadFile()`, no desktop bridge. 🚨 The blob and the row are gated
  **independently**: `files.is_financial` guards the record, and a reserved
  `invoices` path segment guards the object, because either alone is a way in.
  The ordinary file rules admit any workspace member who can see the project,
  so the obvious implementation would have served the invoice PDF to exactly
  the people denied the amount on it. 🚨 **Re-running 0027 silently re-opens
  this** — it owns the three base storage policies and would recreate them
  without the exclusion, reporting success. Replay 0038 after it.
- **Three paths named an invoice to the wrong person until 0088 (S4b),
  measured in rolled-back transactions on wilson-dev, 2026-10-01.** The
  realtime broadcast sent the whole `files` row — name, note, path — to every
  reader of `rabbit:project:{id}`; money rows are no longer broadcast (another
  window of a manager sees them on its next load). `edit_history_select` let a
  workspace manager holding only a member seat read an invoice's history;
  `edit_history` now snapshots `is_financial` + `project_id` for `files` rows
  at capture and the policy gains the money arm. `fn_trash_authz` let a plain
  member trash and restore an invoice by id (a write past the gate and an
  existence oracle); a money row now needs `can_access_project_money`. All
  three hold for Legal files too (suite 90).
- **A Legal thing's audience is the Legal gate since 0092 (S4d), and two
  limits are stated with it.** (1) A `file_events` row of a file that was
  BOTH `is_financial` and under `LEGAL` before 0092 cannot be told from a
  Legal file's by its paths, so the Legal audience would read it; none
  exists on dev (measured 2026-10-09: zero rows, objects or events under
  LEGAL), the client has refused Legal + financial since S4b, and
  `files_legal_not_financial_chk` refuses such a row from 0092 on. (2) A
  workspace manager's second window sees a new Legal file on its next
  refresh, not live, for the reason a project manager's does (S4b-03). (3)
  A files id is the client's to choose, so a purged file's id can in
  principle be reused: the edit-history verdict lets the row that now
  holds an id vote only for history written at or after that row's
  creation, and older rows are judged on their own diff — a reused id can
  therefore neither re-label the old file's history nor block a 0092 re-run
  (review round 2); `file_events` keyed on the same id are already
  classified by their own paths.
- **Invoices live in a folder called `INVOICES`** — a sibling of
  `<slug>_FILES` in the project folder on Local Server, and the reserved
  third path segment in cloud storage. 🚨 **The case of that segment is
  load-bearing.** The six storage policies compare it with `upper()` (0039);
  renaming it in the adapter without that would have INVERTED the gate —
  the object misses the money-gated policy (invisible to managers) and falls
  through to the base ones (visible to every project member). Keep the
  adapter string and the policies in step.
- **The Budget tab is hidden from non-managers** by `canSeeProjectMoney()`,
  the client mirror of the database gate. It fails CLOSED, and the direction
  is deliberate: the tab APPEARS a beat late for a project manager rather than
  being shown to a reviewer and snatched back. Still owed: a route-level gate
  on the project control panel.
- **A bid needs a rate card.** Bids are `role rate × days`, so with no
  rate-card entries every total is legitimately zero. The beta had zero cards
  and zero entries as of 2026-08-03; the budget now says so rather than
  rendering a confident $0.

> **Session 17 closed the four release-gating entries this section opened**
> (privilege-change auditing, the access-token hook grant, the `managed-files`
> traversal and `invite-member`'s missing MFA step-up), plus five smaller
> correctness ones. What remains below is the honest residue at v1.0.0, and
> `docs/MASTER_PLAN.md` §6 now carries a verdict — CLOSED, RE-OWNED or
> ACCEPTED — against every single entry. `docs/RELEASE_TESTING.md` has the
> user-facing subset under "Known not to work".

**Bins on the cloud (BC1, migration 0091 — 2026-10-07)**

- **A cloud clip is a REFERENCE: a footage location plus a relative path.
  Nothing uploads, nothing costs footage storage (Audrey's B1).** `bin_locations`
  is per WORKSPACE (a share is the company's: `\\server\share`, by network
  address, never a drive letter, never THIS computer (`localhost`, `127.x`)
  and never an administrative share (`C$`, `ADMIN$`, `IPC$` — `\\localhost\C$`
  is `C:` in disguise; review round 1), nor a segment ending in a dot or a
  space (Windows strips both: `\\server\C$.` is `C$`), nor any spelling of
  127.0.0.1 (round 2; the same trailing rule guards a clip's relative
  path, where `.. ` is `..`) — the CHECK refuses each, and the
  desktop's and the fixtures' guards refuse the same list, held together by
  `binsAdapterParity.test.js`); `bin_files` holds
  `location_id` + `relative_path` (forward slashes, no `..`, no drive
  letter) where the signed-out desktop holds an absolute `source_path`. The
  desktop's signed-out bundle is UNCHANGED (B12): its `source_path` and
  `binRoots` stay; the cloud's `binRoots` is always `[]`.
- **The gate for all four tables is `can_edit_shot_lists()` (0084) — reviewers
  included (B6).** No bins gate was invented; `project.bins.write` in the
  client matrix mirrors it. Every write policy hops through `projects` (the
  private-projects arm, 0072), and suites 93/94 prove a seated manager
  cannot write into a private project they cannot see — with `workspace_id`
  SENT, because the stamping trigger would otherwise refuse for the wrong
  reason.
- 🚨 **A clip's picture leaves the server only while the company's switch is
  on (B4, B5a): `workspaces.remote_viewing_enabled`, off by default, a
  workspace admin's (0020's `workspaces_admin_update`; no new trigger).** Two
  RESTRICTIVE policies on `rabbit-thumbnails` (`petal_bin_posters_remote_viewing_*`)
  AND over 0053's permissive set for keys whose third segment is `bin_files`
  — a planted copy without `AS RESTRICTIVE` or without the switch arm is
  caught by suite 94's probes 43/57/58 and by 0091's post-conditions. The
  policies ask `rabbit_remote_viewing_enabled(project)`, SECURITY DEFINER
  so it can answer past RLS — and therefore it answers only an active
  member of the project's workspace, false to everyone else (no oracle
  across companies: suite 94's probes 53/54, breaker B14, a post-condition
  that demands `has_active_membership` in its body).
  Reading an existing poster follows membership, never the switch; a
  reviewer uploads one through the permissive `petal_bin_posters_*` pair
  (0053's own admit `can_write_project` only). **Posters are metered**
  (`workspace_petal_bytes` counts `rabbit-thumbnails`, 0055) and never
  quota-gated (the quota policy is on `rabbit-files` inserts only): a poster
  is 10–30 KB and shows in the company's storage figure. The cloud adapter
  asks the switch BEFORE uploading, so a person reads a sentence.
- **Removing a clip or a bin removes ROWS, never a byte on the server (B10);
  the FKs cascade** (bin → files → takes; shot → takes; a location in use is
  RESTRICTed). The desktop keeps a removed file's takes as orphans for the
  undo; the cloud does not, so the provider snapshots the shots' takes
  before a removal and puts them back through `replaceShotTakes` — on every
  backend (a no-op where nothing was lost). A removed clip's poster — and a
  REPLACED one (`trg_bin_files_poster_replaced`, review round 1) — is
  queued for disposal on `storage_gc_queue` (kind `thumbnail`, `file_id`
  NULL) only when no other row — an instance made by `copy_bin_files` —
  still names it. The orphan scan walks `rabbit-files` only, so a live poster
  is never swept and a stranded one would never be: that is why a replaced
  key is queued by the database, and why the adapter takes a just-uploaded
  object back when its PATCH of `poster_path` is refused — a reviewer's own
  through `petal_bin_posters_delete_own` (round 2; 0053's delete policy
  admits writers only).
- **What the cloud cannot do answers `not_supported_here` through ONE
  capability object** (`binsCapabilities()`: `CLOUD_BINS_CAPABILITIES`,
  `LOCAL_SERVER_BINS_CAPABILITIES`, the fixtures'), read onto
  `binsInfo.capabilities`: no OS pickers, no probe, no stream, no relink, no
  open-in-OS; rows from a backend that cannot resolve files are marked
  `online: false` ("not on this computer", B3) on load and on a live insert.
  The desktop SIGNED IN (BC2) fills those from the Local Server's
  `/api/rabbit/cloud-bins/*` routes, which read a file by a REGISTERED
  location's address + a relative path — only a UNC path can be registered
  (a body can never make `C:\Users` a root, nor `\\localhost\C$\Users`), and a per-computer local path is
  kept only when it is a folder the person picked this session (B2's
  fallback).
- **Live (B7):** `bins`, `bin_files` and `shot_takes` joined
  `fn_realtime_broadcast`'s project_id arm (fifteen tables now; the body is
  pinned name-by-name in 0091's post-conditions and suite 94). `bin_locations`
  is not broadcast: re-read on open.
- **A client ahead of its database (no 0091) reads empty bins and refuses
  every bins write with code `bins_unavailable`** — the load's read of
  `public.bins` is the probe (0084's `shotListsAbsent` shape); nothing is
  stripped because 0091 adds no column to a table the client upserts.
- **Known limits, by design:** the browser cannot play a clip until the file
  gateway (BC4) exists; deleting a SHOT on the cloud drops its takes and the
  shot's undo does not bring them back (the scenes block is not BC1's — BC3
  to add the same snapshot); `addBinFiles` on the cloud trusts the technical
  columns the adding computer read; `removeBinFiles` reads the takes it will
  lose in one request and deletes in another (a take assigned in between is
  lost, said in the hand-off).

**A task's items (FX2, migration 0096 — 2026-10-11; no main item since VW1m, migration 0097 — 2026-10-16; the Tasks table's item columns, VW1b — 2026-10-17)**

- **A task relates to many items through `task_items`: assets, scenes,
  shots, levels and experiences, and no item counts for more than another**
  (Audrey, 2026-10-16: "lets not have main asset be a thing"). Every screen
  reads the items through `buildItemLookup` (`taskItemsModel.js`): a task's
  LIVE items (an item whose row is in the trash is hidden from its tasks and
  comes back on restore), a kind's **combination** (its set, keyed by the
  sorted ids, named in the display order), and three sorts for the task
  window, kept per computer in one store (`useTaskItemSort`): Type (the
  assets by their own type, in the Assets table's order, then the other
  kinds), A to Z, and Date created (when each row itself was made) — her
  answers of 2026-10-17; the Tasks table's item cells list a task's items in
  the same Sort. Grouped by an item, the Timeline, the
  Tasks table and the Board show one row or group per combination; the
  Budget splits a task's days and money evenly between its items; a task's
  phase is its own, else the one its live assets share. `ctx.tasks` carries
  no link field where items are kept.
- **The single columns are a copy for older apps only.** `tasks.asset_id`,
  `scene_id` and `shot_id` (and the five fields on the desktop's and the
  fixtures' rows) hold each kind's first item in the stored order (position,
  created_at, id: the order items were added), written by
  `fn_task_items_sync_task` and its twins and read by nothing in this app.
  An older app's write of one ADDS that item and never removes another
  (`fn_tasks_sync_items` since 0097, `planLegacyFieldWrite` on the desktop
  and the fixtures); `fn_tasks_seed_items` makes a new task's columns its
  items. **Deleting an asset never deletes or hides a task** (0097: the key
  is `ON DELETE SET NULL`; `tasks_select` hops to the task's own project for
  every task). `tasks` has no level or experience column: on the cloud
  those live only as items. The Local Server (`electron/rabbitTaskItems.cjs`)
  and the fixtures run the same rules — since F9 the desktop's are the
  model's own, generated into `electron/rules/taskItems.cjs` (see "The
  desktop's rule copies" in §13.3) — and the desktop's read never reorders.
- **RLS.** Reads hop to `projects` and `tasks` under the caller's own RLS (a
  private project's items stay hidden; a task the caller cannot see hides its
  items); writes add `has_active_membership` and `can_write_project` (a
  reviewer reads and never writes). The task and each kind's row are
  same-project composite foreign keys, `ON DELETE CASCADE`. A client may
  UPDATE `position` only (a column grant); `reorder_task_items` is SECURITY
  INVOKER. The table is on the project's live channel (`fn_realtime_broadcast`,
  sixteen tables), pinned by suites 72 and 99. §7a locks the task row before
  it reads the first item (two writers of one task's items take turns; a
  single-column write from an older tab can deadlock with one, and Postgres
  takes one back whole). 0096 refuses to run again after a later migration is
  recorded, and refuses a broadcast body that is neither 0091's nor its own
  (review round 1).
- **A client ahead of its database (no 0096) reads no items and refuses every
  items write with code `task_items_unavailable`**: the load's read of
  `public.task_items` is the probe, and nothing is stripped (0096 adds no
  column to a table the client upserts).
- **The Tasks table** (VW1b) has a column per kind the project uses (Asset,
  Scene, Shot, Level, Experience: `views/tasksTableColumns.js`, the window's
  picker rule `pickerKinds` over every task): each cell names every live
  item, "+N" past what fits, and opens a picker (the kit `Popover`,
  portalled) that ticks several; the ticks are a draft, committed once when
  it closes and shown in the cell until that write lands (a second close
  before then builds on it: `views/TaskItemCells.jsx`). The table scrolls
  sideways with the checkbox and Title kept in place (the kit Table's
  `stickyColumns`); its widths come from the columns on screen. Levels',
  Experiences' and the scene window's asset counts read an asset's
  `level_ids`, `experience_ids` and `scene_ids` (on the cloud an asset
  carries no level or experience link yet).
- **Writes**: the task window adds and removes items; a drop on a group or a
  Timeline row sets a kind to that group's items (`setTaskItemsOfKind`, one
  undoable write that keeps the task's hidden items; the Tasks table's
  picker commits through it too); a task made from a
  combination carries its items (`addTask` with `items`). A bid version
  keeps every item of every task; opening one saved before 0097 adds its
  saved item where the task lost it and removes nothing.
- **Known limits:** a task's history records no item change (Audrey's
  answer to VW1m's Q-N8, 2026-10-17: "No item history"; the copy's lines are
  hidden in the drawer); the
  Dashboard shows a task's assets as of its last load (`docs/OUTSTANDING.md`);
  templates name no items; a split shows fractions of a day.

**Custom table views' data (VW1c, migration 0098 — 2026-10-17; the screens are VW1d's and VW1e's)**

- **Two tables, one rule file.** `table_views` (a named, saved way of
  showing one of six tables — tasks, assets, scenes, shots, levels,
  experiences — in one project: its `config` a JSON object of at most 32 KB
  as jsonb prints it, which the client and the desktop measure alike,
  its `position` the dropdown's order, its `revision` from
  `table_views_revision_seq`, taken on insert and on every change of config,
  never on a rename or a reorder) and `item_groupings` (a set of 1 to 100
  items of one kind, sorted and distinct, unique per project, table and
  kind; it holds no rows). The rules are `state/tableViewsModel.js`, pure;
  the Local Server's routes are `electron/rabbitTableViews.cjs`, which since
  F9 run the model's own rules, generated into `electron/rules/tableViews.cjs`
  (held current by `src/lib/electronRules.test.js`); the provider's half is
  `state/tableViewsState.js`. The design is
  `docs/design/CUSTOM_VIEWS_DESIGN.md` §5.
- **Who:** RLS forced, four policies each, every arm restated (workspace,
  membership, the project hop under the caller's RLS — private projects
  hide — and `can_write_project` for writes: reviewers read views, never
  save them). Column grants: a view is made with INSERT and saved with
  UPDATE of `name`, `position`, `config` (an upsert is refused); a grouping
  has no UPDATE. Caps: 200 views and 500 groupings a project and table
  (`54000`, in words). A grouping's ids are checked as the caller (`23503`):
  an asset in the trash or another project's row is refused.
- **The sweep:** `fn_item_groupings_forget` (SECURITY DEFINER, on the five
  item tables) takes a deleted row's id out of every grouping of its kind; a
  grouping left empty, or naming another's set, is deleted (so the nightly
  purge cannot roll back on the unique key). An asset in the trash stays
  named, and the client hides the grouping while it is there. The provider's
  deletes mirror the sweep and their undo puts the groupings back, going by
  the backend's answers: of two groupings shrunk onto one set, the one kept
  is the backend's (the cloud walks a scene's shots in its own order).
- **The conditional save:** an UPDATE carries `.eq('revision', …)`; nothing
  written means the row is read once — gone (`deleted`), another revision
  (`changed`: a teammate saved), or the same (`filtered`: RLS dropped the
  write without a word, so the person may no longer change views).
- **The last used view** is `user_settings.table_view_last` (the person's
  300 newest tables, written only through `set_table_view_last`, one
  statement); on the signed-out desktop the machine's own
  `rabbit-machine-settings.json` (the page's address changes at every
  launch, so never `localStorage`).
- **Live:** both tables are on the project channel (eighteen tables;
  `realtimeMerge.js` maps them to `tableViews` and `itemGroupings`). A
  client ahead of its database reads both empty and unavailable (the load's
  reads are the probe: `42P01` / `PGRST205`); any other read error is an
  error state, never a failed load.
- **Known limits:** the signed-out desktop has no roles and no live
  channel; a grouping hides while one of its items is in the trash; a view
  sends its old and new config on the live channel (32 KB at most each, the
  channel's ceiling not measured).

**Custom table views on screen (VW1d — 2026-10-25: the Tasks table; the other tables below, VW1e)**

- **One shared piece, a description per table.** `views/tableViews/`: the
  rules on screen (`viewScreenModel.js`, pure: fields' order and visibility,
  several filter values, several sorts, the bar's rows derived on render,
  the view on screen), one table's hook (`useTableView.js`), the Views
  button and its in-place dropdown with the four cards
  (`TableViewsMenu.jsx`), the filter row the toolbar's strip and the
  Filters card share (`ViewFilterRow.jsx`), the bar (`ViewBar.jsx`),
  *Create grouping* (`CreateGroupingDialog.jsx`), the root's questions
  (`useAsk.jsx`), one sheet (`tableViews.css`, `rb-tv-`, its guards in
  `tableViewsCss.test.js`). A table gives it a description
  (`tasksTableView.js`: every key a column key; a sort may name a field
  with no column, Tasks' `created_at`).
- **The view on screen** is the change for now's (the provider's draft,
  kept across tabs; a draft with no `config` only says which view), else the
  person's last used view while that map is `ready`, else *All*; a view
  deleted since opens on *All* quietly; one deleted while on screen says so
  (a toast with no change, the bar with one).
- **A change** is what shows the table otherwise than the view (an empty
  filter row, a field list equal to the default, a value order do not);
  Save is conditional on the revision the change began from, and over a
  teammate's newer save only after asking (Q-G3). The bar is derived from
  the draft, the row, the person, the seat, the backend and the last
  refusal; the live merge and a refused save feed the same rule.
- **Groupings** show even while empty, whatever *Hide empty groups* says,
  hidden only while an item is in the trash; the Timeline shows the Tasks
  table's (its builders take `groupings`; a shot grouping sits under its
  scene or a scene combination made for it; outside the active list, none).
- **A stored config is data from anyone on the project** (code review round
  2): one rule says whether a row filters (`appliesFilter`: the count, the
  summaries and the table); a filter or sort the table cannot apply reads as
  what it is and does nothing; stored keys are looked up as own keys only (no
  prototype-shaped grouping or person); a value stored twice is one; a newer
  WILSON's view greys Save and Duplicate; another WILSON's kept settings that
  fill the 32 KB cap say so on Save. A save's refusal holds for the revision
  it met, so a teammate's later save is said instead.
- **The kit**: Popover's in-place form (`inPlace`; Escape asks the caller;
  focus leaving it closes it; its own StrictMode hand-back is not "leaving";
  at least 240px wide and never past the window),
  MenuButton in `src/ui` (its keyboard model without roles, a labelled form),
  Banner `live={false}`. The undo toast pauses while focused.

**Custom table views on the other tables (VW1e — 2026-10-25: Assets, Levels, Experiences, Scenes, Shots)**

- **A description each**, beside Tasks': `assetsTableView.js`,
  `entityTableView.js` (Levels and Experiences), `scenesTableView.js` (two:
  Scenes and Shots). New in a description: the columns in front of the name
  (`leading`, `leadingKeys`; hideable, never movable, kept in
  `config.leading`, which `sameEffect` compares), a card line that is one of
  them (`cardLeading`: the Shots card's number), a column drawn only in the
  Scenes table's nested shot rows (`nest`: a switch, no handle), the empty
  sort's word (`defaultOrderLabel`: *List order* while a shot list is on
  screen), and `combinationOf` for the item groupings.
- **Combination groups** are one rule for every table (`combinationGroups.js`,
  moved from the Tasks table): one group per combination of items, the
  project's groupings among them, *No …* last; a drop writes the row's links
  in one undo step.
- **The Scenes page holds two views** (her Q16): `useTableView` once for
  Scenes and once for Shots; the content tab chooses which is on screen, and
  the Views button, the bar and the filter strip are that table's (keyed per
  table, so nothing typed or in flight crosses over). *List order* is a list
  on screen and no sort in the view on screen: Move up / Move down and the
  list drag only then. With an edit on screen every view control is greyed.
- **Widths** follow the columns on screen, set inline as custom properties
  (`--rb-asset-fixed`, `--rb-ent-fixed`, `--rb-scene-min`,
  `--rb-scene-nest-min`), the lane guards' STYLES entries naming each one.
- **The cloud's asset links (migration 0099)**: `level_ids` and
  `experience_ids` on `assets`. The cloud adapter learns their absence at
  each load and strips them from writes, loudly; the provider's
  `assetLevelLinksAvailable` (read per load) greys every control that would
  write them, with the reason (`linksKept`, `ASSET_LINKS_ABSENT_REASON` in
  `assetsTableView.js`), and the table's live region says it once.
- **The browser's old saved views** (`rabbit_asset_saved_views`,
  `rabbit_level_saved_views`, `rabbit_experience_saved_views`,
  `rabbit_scene_saved_views`) are removed when each table first loads (Q17).
  Budget's Expenses and Team keep their own menus (Q19).

**R.A.B.B.I.T. robustness (R1, migration 0101 — 2026-10-27)**

- **Levels and Experiences take the Scenes rows' write gate** (`canWrite`,
  `writeReason` in `EntityListView.jsx`): every write control greyed with the
  reason for a seat that cannot write, and every funnel refusing. The window's
  Files section is `FileManager`'s, ungated by the seat as on every page that
  mounts it; the database decides there.
- **Replace link is the provider's `rewireDependency`**: the unlink awaited,
  then the link; a refused link puts the old row back and records nothing; one
  undo step. If the put-back is refused too, the old link is gone, and the
  strip says so (`oldLinkLost`). The person's call waits its turn in the undo
  queue (`rewireDependencyQueued`, as the item sets and the version steps),
  and a write that starts after a project switch changes the database only,
  never the bundle then open. The confirm's last sentence still says the old
  link is gone on a refusal (the brief kept its words; Audrey's to reword).
- **A bid version's event carries no row** (`fn_budget_versions_broadcast`,
  `{id, project_id}` only): every reader of the project receives it, and so
  learns that its versions changed (as the project row's version pointers
  already say); a seat past the money gate reads them again through RLS, any
  other reads an empty list. An event can lag the write it tells of, which is
  why a Save's undo still reads the versions first.
- **A task's items reach the workspace channel only for an assigned task in
  a public project** (`fn_task_items_ws_broadcast`): a private project's
  members see a second asset on the Dashboard at its next load (the channel is
  every member's; the 🚨 entry in `OUTSTANDING.md` about it is not widened).
- **A project's files are read page by page** (`listFilesWith`), as its
  folders, bins, assets and tasks: one request per 1,000 files.
- **Team members' table has about 1,240px at every window size** (the page's
  width is capped near 1,290px): with the kit's compact cells every header,
  control, figure, name and staff badge is whole — a badge that does not fit
  beside the name wraps under it (`.tm-member`); an inline editor's padding
  sits in the cell's (`.tm-inline-edit`); the Status cell clips, so the
  Inactive pill is not ellipsised (`.tm-status-cell`) — and the free text
  (Title past a word as long as Producer, Email, the longest usernames)
  ellipsises, whole on hover. One option is not whole: "Physical
  Production", the longest default department, loses part of its last letter
  at 14% (whole on hover; 15% would cut a six-figure rate). `pages.test.js`
  holds each share to what its column cannot cut (P1-29, Audrey's to
  overrule).

**The desktop → cloud migration, parts 1 and 2 (M1 — 2026-10-27; M2 — 2026-10-28)**

- **The team, the files kept with rows, the rate cards and the templates
  move since M3** (night 5, 2026-10-28, her rulings of that evening): the
  desktop's team by email through `workspace_directory()` (a workspace admin
  or manager; a plain member matches nobody, said once), every person column
  by the map, the roster inserted and never upserted, the files the desktop
  keeps with its rows where the company keeps its media (a server company's
  stay — her ruling), the rate cards and entries (admin or the edit grant),
  the templates (admin or manager), the assets' links restored. **What
  stays, said as that:** a team member without a WILSON account — their
  seats, lines, rates and tasks arrive without the person until they join,
  and a raw desktop id a build before M3 left in a cloud column stays until
  then (the next run sets it once matched); a rate card's department defaults
  (no cloud home); an assignment's dates (no columns); a managed file's
  version label and stored name (its label rides in the description past the
  first version); a server company's and a private project's files kept with
  rows; an s3 company's body past 5 GiB (no multipart: one PUT of a fetched
  Blob, Chromium's blob store spilling to disk); an asset version (no desktop
  writes one). **The ordinary `files` step still sends every body to the
  Supabase bucket whatever the company chose** (OUTSTANDING M3-L1).
- **A budget moves only for whoever may see it** (M2): a workspace admin or
  the project's manager — the person who inserts the project is, by
  `fn_projects_auto_staff`. Anyone else's run leaves the budget, its receipts
  and its bid version pointers on this computer, said once, and the panel
  offers no archive while it stays.
- **Receipts an earlier build carried open are moved behind the gate**
  (M3, M2-L4): the night-3 build routed a file by its own flag, so a receipt
  kept before C4 went up as an ordinary file; M3 moves its picture, its
  object and its row, in that order, past the money gate (§12.9); one that
  did not take is said with its reason and the run is not done.
- **The record covers what this build carried.** A row carried by a build
  before M2 has no record, so the first M2 run cannot tell one a teammate
  removed since from one never carried, and brings it back; from then on the
  record holds. The last rows of a run that stopped part way are recorded by
  the next run, which finds them there. A record that cannot be written is
  said once; that run's rows then come back if removed.
- **A dry run against a cloud without 0103** does not foresee that the
  desktop's Draft, Wrapped or Inactive will arrive as active: only the real
  run's insert finds out (it then says so).
- **An archived list or edit arrives live and is archived after**, through
  the cloud's functions: its archive's moment and person become the run's.
  A seat that may not archive it (not a workspace admin or the project's
  manager, and the row touched: Saved, or a live edit on it — 0086) leaves it
  live, said; a second run archives nothing and says it is live there
  (`LIVE_IN_CLOUD`). The active list is set only where the run carried it and
  no list is active in the cloud yet.
- **A comment's id that another project's comment holds reads as already
  there**: a comment has no project, and the cloud's trash hides a removed one
  from a read, so the runner cannot tell the two apart (key dates can: their
  trash has an index, `milestones_trash_index`). Nothing is written into the
  other project.
- **A file is filed by the desktop's own rule**: the folder its `folder_id`
  names, else its entity's, else none. A project-level file and a Legal file
  sit at the project's top, as on the desktop; an invoice or a receipt there
  goes into INVOICES (Audrey's ruling of 2026-10-29, walkthrough 84's M1 Q1),
  said apart from the files filed as on the desktop (`INVOICES_FILED`). An
  invoice added in the cloud itself goes there too since 2026-10-30
  (`uploadFile`; `docs/OUTSTANDING.md` M1-L6, closed).
- **A folder whose place in the cloud a namesake holds** (another row's
  folder at its path) is not carried; its files sit at the project's top there.
  A second run never moves a row already in the cloud.
- **An edit whose place in its list's one chain is taken** by another edit
  (0084's one root per list, one child per edit) — one made in the cloud
  since, or a second chain an older version kept on this computer — is not
  carried, and neither is any edit continuing it: counted and named, never an
  error, because no run could move it (review rounds 1 and 2). Its work stays
  in the archive file.
- **A project's status the cloud does not have** — since 0103 none of the
  desktop's eight; on a cloud without 0103, `draft`, `wrapped` and
  `inactive` — arrives as active, named in the report for a project that
  arrives (Audrey's ruling of 2026-10-28 added the three to the cloud). A
  value the cloud's column cannot hold (a budget past NUMERIC(12,2)'s room, a
  person that is no id) is left out the same way, named in the settings'
  words.
- **A file whose folder did not land waits with it**, its body unmoved: a
  second run never moves a row already in the cloud, so a file filed at the
  top meanwhile would have stayed there (review round 2).

**Security-adjacent**

- ~~Eight SECURITY DEFINER functions are executable by `anon`.~~ ✅ **CLOSED by
  migration 0033 (S22, 2026-08-03).** The count was **seven**, measured, not
  eight. Five key on `auth.uid()` and leak nothing; `project_is_staffed` and
  `fn_comment_project_id` have no caller gate.

  **This reverses a deliberate decision, so here is exactly why it is now
  safe.** The earlier reasoning was that revoking would turn every anonymous
  table read from an empty result into a 42501, because `has_active_membership`
  backs nearly every policy. Three measurements retire that objection:

  1. **It was already not true that anon reads returned empty.** Probing all 25
     anon-granted tables as `SET ROLE anon` with no JWT: 17 returned empty and
     **8 already raised** `permission denied for function is_platform_operator`
     / `otter_is_course_owner` / `otter_has_editor_grant`. The "empty result"
     premise held for two thirds of the tables, not all of them.
  2. **0033 revokes the table grants in the same migration**, so an anon read
     now stops at the *grant* check with 42501 before any policy is evaluated.
     The function revoke therefore introduces no failure mode the table revoke
     had not already introduced.
  3. **No client code calls any of the seven directly.** All nine `.rpc()` call
     sites in `src/` target other functions; these seven are reached only from
     inside policies, which are evaluated as the *querying* role —
     `authenticated`, which keeps EXECUTE (asserted in 0033's post-condition).
     The one auth-screen read of a revoked table,
     `LoginScreen.fetchUserWorkspaces()` on `public.workspaces`, runs **after**
     sign-in (both call sites are behind a session check) and additionally does
     `if (error) return []`, so it is doubly unaffected.

  The suggested `auth.uid() IS NOT NULL` guard inside the two ungated functions
  is still worth doing as defence in depth, but it is no longer load-bearing.
  `35_platform_audit.sql` now asserts that **zero** SECURITY DEFINER functions
  in `public` are anon-executable — a count, not a named list, so it fails for
  a function nobody has thought of yet.
- ⚠️ **S43 removed `provision-workspace` from the repo but it is STILL DEPLOYED
  on all three projects until `supabase functions delete` is run per env** — so
  the statement below remains true of the live system, not of the source tree.
  See `docs/OUTSTANDING.md`.
- `provision-workspace` can still create an `admin` from a public,
  pre-authentication endpoint. This was by design — it was self-serve company
  creation and the caller became the first admin — but it means "no
  unauthenticated path can mint an admin" is **not** a true statement about
  the system, even after `invite-member` was gated.
- Operator sign-in, sign-out and guard refusals write no audit row anywhere, and
  `platform_audit`'s action CHECK has no value that would let them
  (TPN-LOG-007). The same CHECK reserves `operator.granted` / `operator.revoked`,
  which nothing emits.
- ~~`resolve-login` keys its per-IP throttle on the **first** X-Forwarded-For hop
  (client-supplied, spoofable) … both still use per-isolate in-memory buckets
  (TPN-NET-005)~~ ✅ **CLOSED for `resolve-login` by Track B bundle B1
  (2026-09-06).** It keys on Cloudflare's `cf-connecting-ip` (fallback: the
  X-Forwarded-For hop BEFORE the platform relay) and counts through the
  durable `fn_rate_limit_hit` (0028) in two buckets — `resolve-login:company`
  (20/min/IP) and `resolve-login:user` (30/min/IP), both env-tunable — with
  the shared limiter's new `{ failOpen: false }`, so a limiter that cannot
  count refuses rather than waves through (TPN-NET-011's constraint for a
  pre-auth path). A throttled caller gets 429 and the screen says `TOO MANY
  ATTEMPTS. WAIT A MINUTE AND TRY AGAIN.`; that status depends only on the
  caller's own count in the window, never on whether a name exists.
  `provision-workspace` is out of the source tree (S43); six other functions
  still have no limiter at all. 🚨 **"Take the LAST X-Forwarded-For hop" is
  WRONG on this platform** — measured in B1 with a throwaway header-echo
  function: the chain is `<caller-supplied…>, <client via Cloudflare>,
  <client via the AWS balancer>, <13.248.0.0/14 relay>`, so the last hop is
  Supabase's own relay and varies per request. Keyed on it, 22 requests from
  one machine spread over ten limiter rows and nothing was refused; and a
  relay's pooled counter would eventually refuse every customer behind it.
  Do not copy the S9 `provision-workspace` recipe anywhere.
- **Accepted, rate-limited disclosure: the company step is a company-existence
  oracle** (Track B bundle B1; Audrey's ruling, fix plan answer 34 — "the
  system should confirm the company listed first exists and is real"). Step 1
  of sign-in asks `resolve-login` whether the typed company exists and gets a
  boolean plus the canonical slug back. Anyone holding the anon key — which
  the web app ships — can therefore test whether a name is a Petal customer,
  at up to 20 names per minute per address, each behind a response-time
  floor that today's round trip exceeds (equal timing for a hit and a miss
  is measured, not enforced — see `resolve-login`'s header). A `*` in the
  typed name is NOT a wildcard: PostgREST aliases `*` to `%` in an `ilike`
  pattern, and B1's review round R1 measured `smo*` resolving the smoke
  workspace and returning its slug (dev v8); the resolver now folds `*` to a
  one-character `_` and re-checks the returned names for equality, so the
  step answers for the exact name typed, or for whatever slugifies to the
  exact slug (`smoke!` finds `smoke`; `pet*` does not find `petal`), and
  nothing wider. Scenario 5 of `tests/e2e/auth.spec.ts` and the limiter
  probe both submit the display name minus its last character plus `*` —
  the one input only the re-check turns into a miss (R2).
  What it does NOT reveal: status (a suspended, soft-deleted workspace answers
  exactly like a name that never existed — one wording, `COMPANY NOT
  FOUND.`), members, counts, or anything about a person; the username path's
  enumeration defence (uniform wording, fake-email sign-in, constant time) is
  untouched and pinned by a Playwright scenario. The alternative — never
  checking — shipped for one S43 commit and signed people into the wrong
  company; she chose the oracle with the trade-off on the table. Recorded as
  `TPN-AUTH-009` in `TPN_AUDIT/FINDINGS.md`.
- **Authentication events are logged server-side since 0070 (Track B bundle
  B2, part 1) — and the hooks that feed them are a per-project dashboard
  switch.** Measured before building: hosted GoTrue writes NOTHING to
  `auth.audit_log_entries` (0 rows on dev beside 1,101 sessions; 0 on staging
  beside 26) and `auth.mfa_challenges` is empty too, so the brief's reader had
  nothing to read. `public.auth_events` (FORCE RLS) takes `sign_in` and
  `mfa_verify` success/failure rows from `hook_password_verification_attempt`
  and `hook_mfa_verification_attempt` (SECURITY DEFINER, executable by
  `supabase_auth_admin` only, always `{"decision":"continue"}` — logging
  hooks, never lockout hooks), and `sign_in` / `sign_out` / `idle_timeout` /
  `session_cap` rows the CLIENT inserts, stamped by `trg_auth_events_stamp`
  from the JWT and `auth.sessions` (user, company, session id, address, user
  agent) so the body can name nobody but the caller. Reads: an operator sees
  everything, a person their own rows, a workspace admin their company's rows
  plus the hook rows of its members. Residuals, on purpose: hook rows carry no
  address (GoTrue passes none; the client's own `sign_in` row is where the
  address lives); a person in two companies has their hook rows visible to
  the admins of both (GoTrue does not know which company a password check was
  for); an unknown username never reaches GoTrue and lives in
  `auth_attempt_log` instead. Until the two hooks are enabled in each
  project's dashboard (OWED_AUDREY §14) the functions are inert and only
  client rows flow. Suite 74 pins all of it. **Part 2 shipped (2026-09-06):**
  the client writes `sign_in` (after a completed sign-in), `sign_out`,
  `idle_timeout` and `session_cap` rows with `context.surface` (`app` /
  `admin`); the idle warning at 25 minutes and sign-out at 30, and the 4-hour
  cap with a 5-minute notice — wall-clock, evaluated on a tick, on activity
  and on every return to visibility (`sessionTimeouts.js`), with clocks that
  hang off each surface's own session key, shared by two tabs of one surface
  on purpose and never across surfaces; `WIL-1002` on both expiries; Admin
  Terminal → Logs → Sign-ins and the operator console's Sign-ins (filtered to
  `platform_operators`); and **0071**, which confines the admin arm's
  membership clause to hook rows — 0070's applied to every row, so an admin
  of company A could read a shared member's client rows, address included,
  for company B. The connection-lost strip: `connectionWatchdog.js` wraps
  the one fetch supabase-js uses and, when an auth, PostgREST or
  storage-download request is pending past 20 s while `navigator.onLine` is
  true (a second more per whole 50 KB of body, in bytes), **aborts it** and
  says "Connection lost — reconnecting…" (S1, 2026-10-27;
  `docs/design/RECONNECT_DESIGN.md`): the SDK reads the rejected refresh as
  retryable, keeps the session and retries by itself; the watchdog asks the
  service that hung every 10 s (`GET /auth/v1/health`, `HEAD /rest/v1/`, a
  `HEAD` of the hung object) — the storage ping clears the strip itself, the
  auth and rest pings only prove the gateway, so the client module then asks
  for real (the session; a one-row `HEAD` of `workspaces`) and that answer
  clears — and the app continues with the same client, no reload; a minute
  without an answer the strip says "Connection lost — reload to continue."
  (B2's sentence, kept for that state), Reload on both. `lost` is per family
  and clears only on a real answer under 500 from the family that hung. The
  client module refuses a PostgREST or storage request that carries the anon
  key while a person is signed in (the hung caller's own read, once its loop
  ends), so its caller's error path runs rather than an empty success; and a
  sign-out made during a hang sets its latch (`endSessionLocally()`, called
  by both sign-outs after clearing the store), so a refresh landing later is
  not written back and the sign-out is finished instead. R.A.B.B.I.T.'s dot
  shows *Database: reconnecting…* (amber diamond) while the strip is up and
  asks again on the clear. Uploads, the resumable path and every Edge Function
  call (all raw fetch) are outside it by construction; the start-up session
  check keeps its own 15 s ceiling (`checkSessionValid`, the stored tokens
  kept) outside the 4-hour cap — inside it, S2's offline launch (the last
  group of this section). Reproduction and the recovery, with times, in
  `scripts/probes/connection-hang.mjs` (phases A–F).

**Correctness**

- ~~A username that collides across two workspaces makes sign-in unreachable~~
  ✅ **CLOSED (S43 `bec9185` / `158172c`, finished by Track B bundle B1,
  2026-09-06).** Sign-in is company-first: step 1 verifies the company and
  captures its canonical slug, step 2 sends username + password scoped to
  it, so the resolver's "two matches is a miss" branch is unreachable from
  the client. The same username in two companies is two different people
  (Audrey: "two files with the exact name as long as they are in a different
  folder"); `UNIQUE (workspace_id, username)` has said so since 0001, and
  `admin-create-user` / `invite-member` both pre-flight it into a
  `username_taken` 409 rather than a raw constraint error. The branch stays
  for older clients and for the CI smoke probe, which resolve by username
  alone. The company is remembered per device and a `?company=` deep link
  pre-fills it; neither skips the verification.
- `logAdminEvent` hardcodes `severity: 'info'`, so `WIL-3004` "Storage cleanup
  **failed**" lands in the log stream indistinguishable from the success line.
  One line to fix — but `adminGuard.ts` is bundled by nine Edge Functions, so
  changing it forces a redeploy of all nine.
- Managed-file thumbnails resolve only under `ASSETS/`, while uploads also
  write `SCENES/` and `SHOTS/` paths, so those thumbnails always 410.
- The Summary view's Budget tile is structurally always zero:
  `ProjectSummaryView` calls the estimate rollup with no role rates.
- `CrewTeamTab` / `TalentTab` do not check `res.ok` on the invoice-folder call,
  so a 400 becomes a swallowed `ERR_INVALID_ARG_TYPE` and the Attach button
  appears to do nothing.
- **Two CORE flags mean opposite things by default, and that is deliberate**
  (Track C, C3; MASTER_PLAN §6 #31 trap (b)). D.O.G.'s legacy attachment
  arrays carry `isCore` and read it as TRUE unless it says otherwise
  (`f.isCore !== false`); `public.files.is_core_definer` is `NOT NULL DEFAULT
  false` and is read strictly (`=== true`). Unifying them would move every
  previously-unmarked file between CORE and REFERENCE, and CORE/REFERENCE is
  injected into the generation prompt as "primary sources of truth" versus
  "supporting reference material only" — so the decks would change with
  nothing failing. Every writer therefore passes the flag EXPLICITLY, and the
  one place the two meet, `runAttachmentMigration`, carries `isCore !== false`
  across at the moment of the move. Migration 0075's post-condition 7 and
  pgTAP 79's probe 17 fail if a later session "fixes" this in the database.
  *~~The two ProjectFilesTable columns a cloud row could not keep~~ — fixed by
  0075 in the same bundle: `document_kind` and `description` were written by
  the Kind select and the Description cell on every gesture, stripped by
  `toColumns` because `files` had neither column, and persisted only on Local
  Server, whose PATCH route spreads `req.body`.*

*Fixed in Session 17 and listed here only so a reader of an older copy is not
misled:* milestones dropped on project load, `addManagedFile` unguarded
outside local mode, Drive-mode rate-card reads throwing, and O.T.T.E.R.'s
global Space shortcut firing from every page.

**Product gaps that read as bugs**

- ~~Quiz scores and Validator findings are never persisted~~ — **quiz scores
  are FIXED (S30, migration 0045): the storage path had existed since Session
  10 and simply had no caller.** Validator **audit reports** are still not
  stored, and that is now a decision rather than a gap — Audrey, 2026-08-05:
  *"just make Accept actually save."* The loss she was reporting was the
  accepted CORRECTION, which used to 404 on Local Server and report success
  anyway; that is fixed at both ends.
- ~~**Signing in on the desktop app empties the O.T.T.E.R. library**~~ —
  **SHIPPED 2026-09-07** (A4, `088dba8`, Audrey’s decision 3). O.T.T.E.R. →
  `SETTINGS` → `Tool Settings` → **`Library`** offers `Company (signed in)`
  and `This computer`, pinned per DEVICE in `localStorage` — not in
  `otter-settings.json`, because the routing seam reads the pin SYNCHRONOUSLY at
  ~90 call sites and `resolveUserSettings` already refuses to carry machine state
  between computers. `setOtterAdapterMode` finally has callers: it had none from
  Session 10 until now, the fourth feature to ship with none.
  A notice on the library screen says which library is showing and carries the
  way back, in BOTH directions, so recovery never depends on finding a padlocked
  Settings tab. Phase 6’s pet index is cleared on the switch, or the pet keeps
  answering from the library you just left for up to `INDEX_TTL_MS`.
  **Two limits, both deliberate:** desktop only (there is no local library on the
  web, and a `local` pin is REFUSED there because every content route would
  answer 401 with the control that undoes it off-screen); and the switch sits
  behind the Tools tab’s padlock, which is exactly why the on-screen notice
  carries its own way back.
- ~~Settings → Tools "Storage Location"~~ — **REMOVED 2026-09-07** (A4,
  `088dba8`, decision 28b). It wrote `settings.storageLocation`, which nothing has
  ever read; courses live under `getDataDir()` regardless. The `Library` control
  is in its place. The project-files location in WILSON’s own General settings
  is a different setting and is real.
- ~~R.A.B.B.I.T.'s agent integration is prompt-selection only~~ — **REMOVED**
  with the chat box's assistant road: `rabbitAgentTools.js`, `rabbitAgentPrompt.js`
  and its Agent skills entry are gone. Projects are changed through the
  assistant on the server (`assistant-chat`), which the chat box calls when
  `VITE_ASSISTANT_CHAT=on`.
- The Agent Skills checkboxes gate nothing — `isSkillEnabled` has zero call
  sites repo-wide, for O.T.T.E.R. (the one tool the section now lists). The copy claiming they
  "control which actions are honored at runtime" was corrected in S17; the
  state is still loaded, persisted, rendered and read by nothing.
- ~~D.O.G. cloud attachments: refused at the write layer~~ — **CLOSED, Track C
  bundle C3 (`2a4924f`, migration 0075).** Attachments are ordinary project
  files on every write-capable backend now: a row in `public.files` /
  `bundle.files` and a body in `rabbit-files` / the project's files directory,
  written through `adapter.uploadFile` by the Resources drop zone and by
  D.O.G.'s new-project modal, and read back by D.O.G. through
  `adapter.downloadFile`. The limits that remain, stated in both directions:
  * D.O.G. reads at most **20** attachments per project and **32 MiB** in
    total (`deckAttachments.js`), spending that budget **documents first, then
    media, each newest-first**. `public.files` is every file RABBIT has stored
    for that project, so selecting one must not start a gigabyte download —
    and ordering by date alone spent it on renders, which is why the order is
    by kind first. Anything that does not fit is skipped, never truncated, and
    the panel says how many were left out.
  * A stored row counts as a deck attachment when it has a `document_kind`
    (0075) **or** is an image or video **filed against the project itself**.
    The full rule, its residue and why the second arm needs that qualifier are
    in §12.8b; the short version is that `document_kind` is the marker for
    documents and media has none, so for media the marker is where it was
    filed. ⚠️ This bullet read "or is an image or video" flat until review
    round 2 — the very rule that let every plate and render in a project become
    deck source material, corrected in the code by round 1 and left standing
    here, in the section a reader goes to for the limits.
  * The **legacy arrays are still read** on every backend, so no existing
    project lost anything. Moving them is Audrey's own one-time action:
    Settings → RABBIT → "Move deck attachments into project files", dry run
    first, and no size limit since her ruling of 2026-11-19 (verbatim:
    "Remove the limit"). Until then a file over 32 MiB was named and left in
    place; F12 measured that the limit could only ever hold back a single
    attachment between 32 and about 37 MiB (§12.8b; OUTSTANDING F12-01,
    closed).
  * `is_core_definer` keeps its `NOT NULL DEFAULT false`. D.O.G.'s legacy
    arrays default `isCore` TRUE and the two are deliberately NOT unified —
    see §17's "Correctness" note and 0075's header. The migration carries
    `isCore !== false` across explicitly, and the round-trip diff in
    `polarityRoundTrip.test.js` is what proves no file changes side.
  * Google Drive is read-only, so the drop zone is disabled there with a
    sentence rather than a thrown stub.
  * **Deleting means two different things** and the panel now says which:
    in cloud mode it is 0014's soft delete (30-day window, still holding
    quota); on Local Server it did unlink the body and certificate it as
    `purged`, because there was no local trash. Since MO1 a desktop project
    has one too, 30 days in `.trash`, and the body goes when that is up.

**Documentation drift inside the product**

*All five entries this section carried were cleared in Session 17* — the
`HelpPage` password card, `db/README`'s migration range (which was missing
0025/0026 as well as 0028/0029), `env.cjs`'s non-existent `wilsonEnv` bridge,
the intake five-vs-three-step drift, `backups.yml`'s retention comment and the
hardcoded User-Agent strings (now `app.getVersion()`, which closes the drift
class rather than re-hardcoding a version).

The intake drift is worth remembering for its shape rather than its content:
it had **three** sites, and the third was not a comment. The RABBIT knowledge
snippet in `App.jsx` was appended to the companion's context at runtime (it was
removed with the R.A.B.B.I.T. agent files, when the chat box gained the
assistant's road), so the agent was actively telling users about wizard steps that no longer existed.
When a fact is duplicated into prompt text, stale documentation stops being
documentation and starts being wrong answers.
- `backups.yml`'s comment illustrates a 30-day B2 lifecycle; the configured
  value is 90 days.

**Accepted for v1.0.0, with reasons**

- **GC orphan-scan starvation** (TPN-CONT-010): the run-wide budget collects
  objects in name order, so a project with more than 5000 *referenced* objects
  sorted ahead of its orphans would never reach them. Accepted — no tenant is
  near that. The sharper edge flagged by the audit is not the cursor but that
  certified disposal only ever runs when a human clicks, with no queue-depth
  signal anywhere.
- **Synchronous `fs` on the Electron main process** during relink census and
  scan: an unreachable network share can freeze the app. Accepted — an
  availability defect on a local, single-user, user-initiated action with no
  confidentiality or integrity component.
- **Web multi-tab last-writer-wins** on the three `localStorage` stores.
  Accepted for a one-window product.
- **Teardown strands identities**: a user whose only membership was in a
  torn-down company keeps an authenticating account with no workspace.
  Deliberate; what is missing is the reporting.
- **Teardown cannot see blobs no row points at**: an object in `rabbit-files`
  referenced by neither `files` nor `storage_gc_queue` survives its tenant's
  teardown permanently. Since S36 the sweep also deletes the **reserved**
  objects — `PROJECT.json` and `FINANCE/RATES.json`, built from the owned
  project ids rather than discovered — so what remains uncovered is only a blob
  no row points at *and* that the product does not write, i.e. a stranded
  upload whose row never landed. Those are storage-gc's job. **Since Track C /
  C2 the certificate says this itself** — `WIL-7005` carries `thumbnails_note`,
  a sentence stating that `blobs_*` and `thumbnails_*` are row-derived — and
  the THIRD bucket, `user-avatars`, which teardown never touched before C2
  (avatars are photographs of identifiable people, so "torn down" with them
  resident was a personal-data statement), is LISTED by prefix rather than
  derived: a stranded avatar IS removed and counted (`avatars_found` /
  `_removed` / `_failed`, with `avatars_truncated: true` if the listing hit its
  5000-object bound and stopped). Read that flag: truncated means objects
  remain, stated, never assumed swept.

  🚨 **This entry used to end "the row-derived sweep covers every blob the
  product itself created", and that sentence had been false since S26 shipped
  the manifest.** It is worth keeping as an example: the limitation was
  recorded accurately as a *coverage gap* and the same blind spot was, in
  `storage-gc`, a *destruction risk* that would have deleted every project's
  manifest and rates mirror (§12.4). **A gap in what a sweep can SEE is also a
  gap in what a collector can KEEP — read every such note in both directions.**
- ~~**No single-instance lock** in Electron; two copies can run against one
  `userData` directory.~~ **Closed by B3 (2026-09-07)** —
  `app.requestSingleInstanceLock()`; a second launch quits and focuses the
  running window.
- **Realtime probes are lenient in CI** by design — there is no realtime
  service in the CI stack; hosted coverage comes from live probes.
- **WILSON never enumerates a customer's bucket (S37)** — read this one in
  both directions, per the entry above. As a coverage gap: the orphan scan
  does not run against S3-compatible storage, so a stranded s3 upload whose
  row never landed (and whose compensation delete also failed) survives
  until the customer's own lifecycle rules take it. As the deliberate
  non-destruction: **teardown does not reach into customer buckets** —
  their storage, their property — and says so in the certificate
  (`byo_bodies_left`) rather than under-reporting. The queue DRAIN does
  reach in (signed DELETE, §12.4), because those are the workspace's own
  certified disposals.
- **`downloaded` is advisory for every direct-served provider** (S33 stated
  it for cloud; S37 generalises it): a presigned GET is answered by the
  customer's provider and WILSON never observes the read.

**Subject shares (B1, 2026-10-27, migration 0100) — the limits of design §7**

- **No share outside the workspace.** Every policy starts from
  `current_workspace_id()`; the guard trigger refuses a cross-workspace row at
  insert, and the consent helper and the index carry the same belt, so a row
  forged past the trigger opens and lists nothing.
- **A share is a link, never a copy**, and in 1.0 a linked subject is **not
  validated and not searched**: the Validator's lesson tree is a session-long
  store a linked body may not sit in, and search runs per keystroke over the
  bodies it holds. The owner validates; the receiver reads the result live.
- **No expiry of a pending share, no cooldown after a decline, no notice
  outside WILSON and no realtime arrival.** The owner can withdraw; the
  Requests count is the notice; re-sharing after a decline or a revoke is
  allowed (one LIVE share per subject and person, the partial unique index).
- **The owner never sees the receiver's progress** (`otter_progress` is
  owner-only); **one person per row** (no role or group as a receiver); the
  receiver does not choose the host course (S2: the owner's course slug
  decides).
- **A received batch is not passed on whole** (a receiver passes one subject
  at a time); inside a batch card the one per-row control is Dismiss on a row
  that is `gone`; **a subject added later does not follow a course shared
  whole** (the client reminds the owner, B2); **no atomic batch-accept** (the
  client's loop stops at the first refusal and the rest stay pending).
- **A chain is at most eight links**: the ninth pass-on is refused in words.
- **An in-tenant forgery stays readable to the person it misnames.** A row
  inserted with the guard trigger disabled and misnaming its owner is
  readable, as ids and snapshots, by that person through the raw table and
  nowhere else (the policy trusts the column; the index, the helper and the
  revoke read the live owner). Design §10.
- **The raw table discloses whole rows to every party of a row.** The owner
  of the subject reads every column of every row of their subject, the sharer
  of an onward row reads the row they made (the onward receiver's host pointer
  among its columns) and the receiver their own; the index's nulls are what
  the client shows, not a boundary. The policy's three arms on a whole-row
  SELECT grant (0100 §1); the design's §3.6 states the owner's read.

**Subject shares, the client (B2, 2026-10-27) — the limits that are the client's**

- **A linked subject is not validated and not searched** (design §7): the
  Validator and the full-text search enumerate `softwareCacheRef`, which
  never holds a linked row; the owner validates, the receiver reads the
  result live.
- **Its titles can stay in the pet's warm index for up to five minutes**
  (`INDEX_TTL_MS`) after a link ends; its words never reach the AI after
  the end (the body is read live by id, every message), and the client
  clears the index when the readable set changes on a share-list read or a
  404 on open.
- **The receiver learns of an end at their next list, open or sync** (no
  realtime); the Requests count is the notice.
- **Accept all, Decline all, Withdraw all and the reminder's Share stop at
  the first refusal** and leave the rest as they were; a batch card's one
  per-row control is Dismiss on a `gone` row.
- **The reminder fires once per run, in cloud mode only**, and never from a
  lesson import or a local-mode export in cloud mode (those save nothing:
  `docs/OUTSTANDING.md`).

---

**The offline launch and the pet's retry (S2, 2026-10-27; `docs/design/RECONNECT_DESIGN.md` §11)**

- **The offline launch, and its limits.** A saved sign-in opens the shell
  offline only inside the 4-hour cap and only on the app surface (the
  operator console restores as before). The cap's start is the earlier of its
  own record and the token's `amr`; since D1 the desktop keeps its record
  across a relaunch, and the online cap takes the same start at every restore
  (the D1 entry below). While the session is held, every PostgREST and storage
  request is refused before the network (*"Could not reach the database, so
  the request was not sent."*), each tool screen says one sentence and offers
  no New or Create (R.A.B.B.I.T.'s and D.O.G.'s on the cloud adapter only: the
  desktop's Local Server works offline), the strip says "reconnecting" until
  the first answer and never "reload", and the MFA enrolment gate, the
  new-user welcome, the model tiers, the desktop's NAS root and the pet's
  course index read again on the confirmation. Pages outside that list (the
  rate card, team members, the Admin Terminal) show their own error offline
  and read again on their own refresh or at the next launch; R.A.B.B.I.T.
  does not reopen the last open project after the confirmation. On the
  desktop O.T.T.E.R. shows this computer's library while held and switches to
  the company's at the confirmation, as Settings → Library does (an open
  local course is left: her question in walkthrough 84). The access token's
  lifetime on wilson-dev was not measured (the read was refused; the repo
  says 3,600 s), and nothing depends on it. The offline test rests on data on
  this computer (the record, the token's claims) that no server checks while
  offline; what it opens reaches nothing in the cloud beyond what the same
  token reaches online (the connection dot's probes carry it, and PostgREST
  checks it). A sign-out while held writes no row and sends no SDK sign-out:
  there is no token. A new sign-in made within one retry backoff of that
  sign-out, while the held session's refresh is failing fast (a 503 from the
  gateway), waits up to 30 s for its first locked step, the MFA-level check;
  nothing is removed or revoked (the design's §11.18).
- **The pet's retry, and its bound.** A failed read of the account's pet is
  retried after 5 s, 15 s, 45 s, 2 min 15 s and 5 min (five tries, 8 min 20 s),
  then only on a trigger — the window coming online, a lost connection
  family recovering, an offline launch's confirmation — each starting the
  count again; never while a session is held (the confirmation is the
  retry). A save before the retry lands is still refused with *"…Reopen
  WILSON to try again."* (pinned); the error toast goes when a read lands, its
  Settings copy at the next successful save (`petLifecycle.js`
  `createPetSyncRetry`).

**The desktop's stored state across a relaunch (D1, 2026-10-28; `docs/design/RECONNECT_DESIGN.md` §12)**

- **The 4-hour cap at a restore.** App's start-up check (every desktop
  launch, every web reload) and the operator console's boot pass the token's
  own sign-in time (`tokenSignedInAt`, its earliest `amr`) to
  `useSessionTimeouts`, and `start()` resumes the earlier of that and its
  record: the start the offline launch tests. A fresh sign-in passes none (its
  record is the sign-in). A computer whose clock runs X ahead of the server's
  ends its four hours X early after a reload or a relaunch (four hours or more
  ahead: signed out at every reload or relaunch, never at the sign-in itself);
  one behind reads the token's time as in the future, which proves nothing. A
  launch is activity: the idle clock starts again at every start, as a reload's
  does on the web. A sleep followed by a key is judged first since D2 (below).
- **The renderer's storage.** Every launch is still a new origin (`listen(0)`;
  the token, the cookie and the lock reason from it). The renderer's
  `localStorage` is kept in `{userData}/renderer-storage.json`
  (`renderer-storage.dev.json` for an unpackaged build: the two share a
  userData folder on Windows) by `electron/rendererStorage.cjs`. The preload,
  after both bridges, asks for the kept pairs at every load, makes the
  launch's first load exactly those pairs before the page's first script, and
  sends what changed once a second, when the window is hidden and at
  `pagehide` (synchronously); the channels answer only the main window's top
  frame at the launch's origin. Never kept: the session keys, the idle clocks,
  tus-js-client's `tus::` fingerprints; no module that builds a loopback
  address writes `localStorage` (a source test pins it). A file Windows still
  holds as WILSON starts leaves that load on the window's own storage,
  writing nothing, and what changes in it is not kept; the next load reads
  again. An unparseable file is set aside beside itself. A crash loses the
  last second (measured); the earlier launches' origins are
  cleared once the server has bound (`clearData` with `excludeOrigins`, not
  awaited); the first launch after the update starts from the defaults once.
  A page the window was sent to was handed the bridges: refused since D2
  (below).

**The window, the idle clock after a sleep, and the actuals left without their invoice (D2, 2026-10-29; `docs/design/RECONNECT_DESIGN.md` §13)**

- **The window stays on WILSON's page** (§3.1's posture line). Measured on
  the tip: a dropped file never left the page (Electron 33's
  `navigateOnDragDrop` is false; D1-01's drop was an inference), but a
  navigation the page started to another site did, handing the saved
  sign-in and the local server's key to that page. On the build each layer
  holds alone: with drop navigation forced on, the main process's refusal
  alone and the page's drop guard alone both keep the page. The print and
  receipt windows open as before, with no bridge (measured). Left: the
  bridges' channels answered any page that ran the preload (OUTSTANDING
  D2-02, closed by D3, below); the operator console has no drop guard
  (D2-03).
- **The idle clock judges a sleep first.** `activity()` runs `evaluate()`
  before it records the activity, as `visible()` always did: after the
  computer slept past thirty minutes, the first key or click signs out
  (`idle_timeout`), and a cap passed in the sleep ends in `session_cap`.
  Every time, not only when a tick is overdue; the added storage read
  measured at 0.17 µs. No number moves; both builds, both surfaces.
- **The migration names the actuals left without their invoice** (her
  ruling on walkthrough 85's M2 Q3): the report's `invoicesLeftBehind`
  and the panel's line under the not-carried sentence list each actual
  whose invoice was a path on this computer and which is in the cloud
  with no invoice, as the budget titles it (the project, the tab, the line
  or team member, the period), never the file's path or name. M2 Q2 by her
  ruling in words: a project deleted in the cloud stays deleted (no *Carry
  everything again* in 1.0). The clips left behind are still named by
  their files' names, as her ruling keeps them (*"Q1. a"*; D3, below).

**The sign-in bridge answers WILSON's page only, and an answer's link opens a new tab on the web (D3, 2026-10-29; `docs/design/RECONNECT_DESIGN.md` §14)**

- **Every channel the preload bridges asks who is calling** (§3.1's
  posture line). Measured on the tip: whatever held the preload was
  answered — the main window's top frame showing another page, a second
  window given it, a frame given it — with the local server's key, the
  session and every channel but D1's storage and D2's download; so was the
  window's first, empty document at every launch, before WILSON's page
  loads. On the build each gets `null` at once, and WILSON's page
  everything it got before; a dropped file's place, which the preload
  hands over itself, goes to WILSON's page alone too (build review round
  1). What can script WILSON's page itself (a
  same-origin frame, the print window through `opener`) calls WILSON's
  page's own objects, from WILSON's top frame, and is answered as WILSON's
  page is: no sender test can tell it apart, and none needs to. Left:
  Sentry's own IPC when a DSN is set (OUTSTANDING D3-01).
- **An answer's link on the web** (the pet's, O.T.T.E.R.'s lessons) opens
  a web address on another origin in a new tab with `rel="noopener
  noreferrer"`, and WILSON's tab stays (`src/components/AnswerLink.jsx`,
  which decides by itself: build review rounds 1 and 2). An email address
  and a fragment of the same page stay plain anchors; any other address on
  WILSON's own origin (a click would reload WILSON in place, unsaved work
  and all), an emptied address and every other scheme are drawn as text.
  On the desktop the window's guard still sends a web address to the
  system browser (OUTSTANDING D2-06 closed).
- **Her rulings of 2026-10-29:** *"Q2. b"* (this lock, before 1.0) and
  *"Q1. a"* (the migration report keeps naming the clips left behind:
  OUTSTANDING D2-01 closed in words).

**D.O.G.'s card 1 at a wide window (DG6 and its follow-up, 2026-10-31; DG7,
2026-11-05; §13.1, the two input cards, card 1's sections, and References and Uploads
side by side)**

- **A control keeps its width, by her ruling.** The cards run the column's full width;
  inside card 1, text and single controls keep the 576px measure and only the list of
  tiles spreads out. Her *"Keep it (Recommended)"* of 2026-10-31 stands for that;
  her words of 2026-11-05 set References and Uploads side by side. So to the right of
  the two columns the row is empty for 28 percent of the card at 1920 and 48 at 2560
  (none at 1280 and 1440; measured, Chromium); to the right of Uploads with nothing
  chosen, 17, 21, 44 and 60 percent at 1280, 1440, 1920 and 2560 (it was 68, 72, 80
  and 86). Whether the columns stay at the measure is her walkthrough 94 Q2.
- **With references listed, Generate can still need a scroll on a laptop.** With six
  references and two uploads card 1 is 608px tall at 1280 and 1440 (it was 803), so
  Generate's button ends 254px under a 1280x800 window and 154 under a 1440x900; it is
  in view from 1920x1080 (it was 75 under). With nothing chosen it opens on screen at
  1440x900 (it was 74 under) and 92 under at 1280x800 (it was 174).
- **Where the two columns stack, card 1 is taller than before with little listed**: 20
  to 36px on a window under 1,148px, the new title's cost (OUTSTANDING DG7-07).

**D.O.G.'s reading meter (DG7, 2026-11-05; §13.1)**

- **The number is an estimate and can read low; by her ruling of 2026-11-06 (*"sorry dont say that its an estimate"*,
  DG8) the bar, its hover and card 1's header do not say so.** A PDF page counts 3,000 tokens; a dense or
  picture-heavy page can cost up to 7,784 by the provider's numbers (DG7-01), a page cap
  counts a whole request (DG7-02), text counts 4 characters a token where the newer
  ratio is 2.5 (DG7-04). It warns and never blocks, so a request past the model's window
  fails at the provider, and D.O.G. shows its general *Error generating full deck
  outline. Please try again.*
- **The limit is a dated copy of the documentation.** WILSON's client holds no key for
  the provider's Models API, so a model newer than the list has no recorded limit and
  measures against 200,000, as before. In Single page the bar still measures against the
  full deck's model (DG7-05).

**The Edge Functions' type check (F1, 2026-10-31; §7.1)**

- **It checks types; it runs nothing.** A name or an import that does not
  resolve fails it (REV-01's `PAGE`, TS2304), as does a new type error. A
  function that passes can still fail on a value at run time: a secret
  unset, a row of another shape.
- **Since F8 (2026-11-13) one error stays, F7's `ai-files` TS2739**; the
  paragraph below is F1's account of the 28 it began with (OUTSTANDING F1-01).
- **28 errors stay, counted, not fixed** (`docs/OUTSTANDING.md` F1-01). The
  three guards type their client as `ReturnType<typeof createClient>`,
  which is `SupabaseClient<unknown, never, GenericSchema>`, and hand it the
  client they make, `SupabaseClient<any, "public", any>`; a row read through
  it holds `unknown` values where the code passes them on as ids and paths
  (`storage-gc`'s queue rows, 17 of the 28).
  The count is per file and code, so one fixed and one new of the same code
  in the same file, in one commit, pass unseen; and when a count goes over,
  every error of that code in that file is annotated as new, the old with
  the one that is.
- **It reads esm.sh on every run.** There is no import map and no lockfile:
  `supabase-js@2.45.4` and its types come from esm.sh as a deploy's do. If
  esm.sh is down the job is red with the import named; if esm.sh rebuilds
  that version's types, counts can move with no change here, and the
  annotation names which.
- **Only what an `index.ts` imports is checked.** A `_shared/` module no
  function imports is not.

**The sidebars that resize by their edge (SB1, 2026-11-01; §13.4, the kit
Panel's handle)**

- **The width is the device's, not the person's.** It lives in the browser's
  (or the desktop's) localStorage beside the collapse flag, so a laptop and a
  desktop keep their own, and a second person signed in on the same machine
  meets the first one's width.
- **Left-docked only.** A right-docked Panel with `resizable` draws no
  handle (and says so in dev); none exists today.
- **A wider D.O.G. sidebar hides more of the slide preview**, one pixel per
  pixel: C4 (`dog-preview-probe.mjs --check`) pins the preview at the
  default width only, which a fresh browser always has.
- **Three WCAG items are recorded, not built** (`docs/OUTSTANDING.md` SB1-01
  to SB1-03): no single-pointer way to set a width (2.5.7), an 8px strip for
  a mouse (2.5.8; 24 for a finger), and the hairline's 1.48:1 at rest
  (1.4.11). And a wide courses column at 1280 puts the lesson's *Next* under
  the pet (SB1-04).

**The Edge Functions' shared plumbing (F8, 2026-11-13; §4.6)**

- **A body is refused at its cap, not before it.** The caps (16 KiB, 4 KiB,
  33 MiB) are bounds on what is held, measured against every real caller;
  past one the body is still read through (and thrown away) up to 64 MiB so
  the hosted relay delivers the 413. A body past 64 MiB is cut there, and the
  platform answers for the function (a 70 MiB body to ai-proxy: 504 after
  168 s on wilson-dev). No app request comes near a cap.
- **The clients' messages have words for `too_large` (F11, 2026-11-18; F8-06
  closed).** They read "Request failed (413)." or "AI request failed (413)."
  before. `EDGE_WORDS.too_large` (`src/cloud/edgeFunctions.js`) answers it for
  the admin, operator, invite, upload, file-store and clean-up calls; the AI
  says its own (attach fewer documents); storage and the gateway still show the
  function's `detail`.
- **The main chunk, measured (F11, 2026-11-18; `vite build`, the bytes on disk).**
  5,093,158 → 4,289,154 bytes (gzip 1,501.24 → 1,232.89 kB): the highlighter's
  grammars, 297 to the 46 the app names and their dependencies, hosts registered
  first so code inside code keeps its colours (`src/components/codeHighlighter.js`;
  a language not on the list draws as plain text, OUTSTANDING F11-05), and the
  three parts of §13.4. The operator console 523,609 → 526,138 (+2,529: the one
  caller and the sign-in module). Never carry these; build and measure.
- **The subtractions, measured (F12, 2026-11-18).** The main chunk
  4,277,807 → 4,277,505 bytes (−302: O.T.T.E.R.'s mount call, the invoice
  attachment's dead branch and five token aliases; the rest of F12 is outside
  the renderer). `dependencies` 31 → 30 and `devDependencies` 15 → 13; the
  lockfile 1,298 → 1,048 entries, deletions only; `scripts/` 48 → 45 files;
  the bridge 51 → 50 channels; `electron/` 46 files before and after
  (922,613 → 918,840 bytes).
- **The browser's PDF reader, measured (F14, 2026-11-30; `vite build` and
  `vite build --base=/wilson/`, the bytes on disk).** The main chunk
  4,277,618 → 4,280,623 bytes in the desktop's build (+3,005) and
  4,277,364 → 4,280,335 in the web build (+2,971): the reader's own code, the
  two callers' branches, intake's sentences and the toast's list. Nothing of
  the PDF package is in it. Each build gains two files that are fetched on the
  first PDF read and never before: the package's browser build as a chunk of
  its own, `pdf-parse.es-<hash>.js`, 521,094 bytes, and its worker as it is,
  `pdf.worker-<hash>.mjs`, 2,076,112 (over the wire 562 KB with gzip, 450 KB
  with brotli). The desktop app carries both and never runs them, since it
  reads through its route (OUTSTANDING F14-09). Whether the beta's host serves
  the `.mjs` as a script is F14-01.
- **The reader's limits, measured (F14, 2026-12-01; the same two builds).**
  The main chunk 4,280,623 → 4,282,770 bytes in the desktop's build and
  4,280,335 → 4,282,482 in the web build (+2,147 each): the reader's own
  worker, its three limits and their two sentences. The lazy chunk and the
  worker file are the same bytes under the same names (521,094 and
  2,076,112), 30 files in each build as before. With the reader's own source
  against the built site in Chromium 147: forty refused files leave the
  page's private bytes at 40 MB (36 before; 655 MB and forty workers before
  the limits); a worker that cannot start is said in 1 to 34 ms and the next
  read works with no reload; a read stopped 1.5 s into a page of a million
  text items leaves 3 MB on the page's heap; the worst file found under the
  100 MB limit peaks at 2,582 MB and is given back within ten seconds; 2,000
  honest pages read in 1.2 s and 15,000 in 27.6 s, and 16,000 are stopped by
  the 30 s clock (on a quiet PC; 10,000 took 12 to 24 s as its load varied;
  OUTSTANDING F14-02 closed, F14-21 to F14-31).
- **A cache lives as long as its isolate, and no longer than its secret.**
  The master keys, and the opened ticket key, are kept per isolate and checked
  against the environment's value (and, for the ticket key, the row read on
  this call) every time: a rotation, a removed secret or a new kid takes
  effect on the next call. Nothing is kept across isolates; a cold isolate
  pays one import again (a ticket's first call: 2 imports and 1 open; a warm
  one: none).
- **The opened bucket secret is NOT cached.** It is opened on every presign:
  keeping it would outlive a `clear` or a re-save by the isolate's life.
- **Over 256 companies playing clips through one isolate**, the oldest-used
  company's ticket key is opened again on its next call (the cache's bound).
- **A JSON `null` body still throws in thirteen functions** (a bare 500 with
  no CORS headers, measured on wilson-dev): kept, a refactor (F8-05).

**Re-rendering (F4, 2026-11-13; §13.1 to §13.5)**

- **Measured, before and after**, in the running app (a development build,
  so React's StrictMode draws twice; the fixtures; headless Chromium at
  1440 × 900; every page entered; R.A.B.B.I.T. on the Assets tab, a slide in
  D.O.G.'s preview, a lesson open), React's own render time and the number
  of component renders:

  | Event | Before (two runs) | After (two runs) |
  |---|---|---|
  | One minute of the pet idle | 11 to 15 commits, 2,105.7 to 2,859.2 ms, 32,145 to 43,747 renders | 12 to 13 commits, 42.4 to 50.7 ms, 88 to 96 renders |
  | Ten characters typed to the pet | 680.2 to 892.4 ms, 29,320 to 32,188 | 46.5 to 56.7 ms, 170 to 188 |
  | A presence heartbeat | 2,389 to 2,395 renders (19 readers of the value), 24.2 to 29.2 ms | 2 renders (no reader), 1.1 to 1.3 ms |
  | The channel's status flipping | 2,389 to 2,395, 139.3 to 165.5 ms | 4, 1.1 ms (one run without a pet tick in it) |
  | One step of an ingestion | 2,395 to 2,401, 144 to 153.4 ms | 8, 1.4 to 1.7 ms |
  | A new adapter status saying the same | 2,389 to 2,395, 27.2 to 28.7 ms | 168 (the two pages that print it), 11.1 ms |
  | `tasksAbout` calls in one render of the asset list | 30 (15 rows, drawn twice) | 0 |
  | Ten keystrokes in D.O.G.'s deck context box | the preview ran 10 to 11 times and mounted each placeholder as often | the preview ran 0 times; D.O.G. itself 10 |
  | The duplicate resolver's preview, 3 s of hover | 2,009 commits, 1,720.5 ms, 38 "Maximum update depth exceeded" | 2 commits, 4.5 to 5.5 ms, none |

  The same five are pinned in vitest with `src/lib/renderSpy.js` (React's
  DevTools commit hook; it must be imported before react-dom):
  `App.rerender.test.jsx`, `App.focus.test.jsx`,
  `state/volatileState.rerender.test.jsx`, `views/assetWarningRender.test.jsx`,
  `LayoutVisualizer.rerender.test.jsx`, `otterRerender.test.jsx`. The bundle
  grew by 6,396 bytes with the review rounds' fixes and F4-08's (main chunk
  5,125,939 → 5,132,335; gzip 1,502.49 → 1,504.76 kB); every other chunk is
  the same size (those that name the main chunk's file differ in that name).
- **A change to the open project is still a new value for every R.A.B.B.I.T.
  reader** (rabbit C1's other half, `docs/OUTSTANDING.md`). One task renamed
  on the Assets tab is one commit in which all seven readers there run, 574
  component renders (pinned in `volatileState.rerender.test.jsx`, so the
  number moves with the code); in the running app a new value with nothing
  on the tab changed drew 17 readers and 2,237 components in 119 to 123 ms.
  A write is not the only cause: the Bins tab's 60 s gateway refresh sets
  the bundle's `binFiles` and `binsInfo` whatever it found, a new value
  with nothing written (F4-05).
- **D.O.G. draws its whole component for each letter typed in its own
  fields**: its 88 pieces of state live in one component, about 33 ms a
  letter in a development build. Only its preview stopped joining in.
- **What reads the clock, a ref, storage or a module value while it draws is
  as fresh as its last render.** Before F4 a live pet's ticks drew every page
  every few seconds and hid that. Words of minutes and hours read
  `src/lib/minuteClock.js` (`useMinuteClock()`, one shared interval while
  somebody reads it); a module flag a surface draws from is read with
  `useSyncExternalStore` (the model tiers' loaded flag in Settings); the
  day-scale words are not yet clocked (`docs/OUTSTANDING.md` F4-03).

## Appendix A — Glossary

| Term | Meaning |
|---|---|
| **Workspace** | A company; the tenant. |
| **Personal space** | A person's own project row (`personal_owner_id`), for files in no project yet. Nobody else sees it in M.O.T.H.; an admin opens it from Files, on the record (`WIL-4114`). |
| **Office server** | A company's own network share as its storage (`mode = 'byos'`, `provider = 'network'`, a UNC root). WILSON keeps a catalogue of it (§12.7). |
| **Former member** | Someone whose workspace membership is no longer active. Their personal files can be moved into a project by an admin (`WIL-4115`). |
| **App role** | `admin` / `manager` / `user` — workspace-wide authority. |
| **Project role** | `manager` / `reviewer` / `member` — a seat on one R.A.B.B.I.T. project. Different axis from app role. |
| **Platform operator** | Petal Studios itself; cross-tenant; SQL-granted only. |
| **Surface** | A build target with its own entry and session key: `app` (`/wilson`) or `admin` (`/wilsonadmin`). |
| **Adapter** | R.A.B.B.I.T.'s storage abstraction: `supabase`, `local_server`, `google_drive`. |
| **Guard** | A shared Edge Function auth module: `adminGuard`, `memberGuard`, `operatorGuard`. |
| **Certificate** | An audit row that proves a destruction happened: a `purged` `file_events` row, or a `blob.purged` / `workspace.teardown` `platform_audit` row. |
| **Stub** | An O.T.T.E.R. subject with outlines but no generated content yet. |
| **Company standard** | The blessed canonical course for a topic; admin-set; forked on use. |
| **Consented review window** | Time-boxed read access a proposer grants reviewers over their own course by submitting a change request. |
| **Pending-field set** | The per-row set of fields with an in-flight local write, which realtime merges must not overwrite. |
| **Show-once** | A credential displayed exactly once at creation and never retrievable — only resettable. |

## Appendix B — Event and error codes

`src/cloud/errorCodes.js` is the client registry; `WIL-41xx` and the `admin`
event type are **server-reserved** so clients cannot forge audit lines.

⚠️ **`WIL-3005`, `WIL-3006` and `WIL-3007` are in this table and in
`storage-secret/index.ts` but NOT in `errorCodes.js`** (measured 2026-09-07,
Track A bundle A4). `describeErrorCode()` therefore returns *Unknown error
code* for them in the Admin Terminal's Logs view. Not fixed here — they are
Track C's codes and this was Track A's bundle; `OUTSTANDING.md` carries the
entry. `eventVocabulary.test.js` exempts exactly those three, by name.

| Range | Meaning | Stream |
|---|---|---|
| `WIL-1xxx` | Authentication (sign-in failed, session expired, MFA challenge failed) — declared, largely unwired | `app_events` |
| `WIL-3003` / `WIL-3004` | Storage cleanup completed / failed | `app_events` |
| `WIL-3005` / `WIL-3006` | Workspace bucket secret saved / cleared (S37; hint only, never the secret) | `app_events` |
| `WIL-3007` | Bucket probe ran (stage + status on failure, latencies on success) | `app_events` |
| `WIL-41xx` | Admin actions. `WIL-4101`–`4104` are written by `logAdminEvent` from an Edge Function; `WIL-4105`/`4106`/`4107` (privileges changed / membership created / membership removed) are written by the `trg_ws_members_audit` DEFINER trigger, which is what catches privilege changes made straight from the browser | `app_events` |
| `WIL-4114` | **An admin opened someone's personal space in Files** (MO1, 0110). Written by a DEFINER, so it is evidence. |
| `WIL-4115` | **An admin moved a former member's personal files into a project** (MO1, 0121). Names who, whose, where and how many by id, under the move's id. |
| `WIL-4120` | **An admin opened someone else's notes page on a project** (build 1, 0145). Written by `personal_note_read_as_admin`, a DEFINER, before it reads, with no handler: no line, no page. Names who, whose page and which project by id; never a word of it. | `app_events` |
| `WIL-4121` | **An admin changed the assistant's settings** (build 1, 0146). Written by `fn_assistant_settings_log`, a DEFINER, after each save that moves a field: the fields that moved (a first save: those that differ from the defaults) and whether the assistant is on; never another value. | `app_events` |
| `WIL-4108` | **Nomination approved by its own proposer** (A4, migration 0069). Written by `otter_nomination_apply`, a DEFINER function owned by a BYPASSRLS role, in the SAME transaction as the promotion and allowed to raise — an unrecorded self-promotion rolls the promotion back with it. Self-approval is **allowed** (Audrey, 2026-09-07: a manager can already promote by hand); this is the record, not a refusal. `severity` is `warning`; `context` carries `nomination_id`, `course_id`, `course_slug`, `course_name`, `approver_app_role`, `superseded_course_id` | `app_events` |
| `WIL-5001` / `WIL-5002` | Update check / download failure | `app_events` + Sentry |
| `WIL-6001` / `WIL-6002` | AI request completed / failed, with model, tokens and `key_source` | `app_events` |
| `WIL-7005` | `workspace.teardown` certificate (critical) | `platform_audit` |
| `WIL-7006` | `blob.purged` batch certificate | `platform_audit` |
| `WIL-7007` | Teardown failure | `platform_audit` |
| `WIL-7008` | Teardown refused foreign paths | `platform_audit` |
| `WIL-7009` | `workspace.invite_sent` — a setup link was emailed to a company's founding admin (S43b); the address is in `context.sent_to` | `platform_audit` |
| `WIL-7010` / `WIL-7011` | Company AI key set / cleared (hint only, never the key) | `platform_audit` |
| `WIL-7012` | Teardown certified abandoned upload(s) (Track C / C2, 0074): every `upload_abandoned` record the company had — the open reservations `sweep_open_uploads()` closed plus any the hourly sweep or a person's own failed upload had already certified — preserved 40 paths per row, straight after the sweep and before any blob is touched, because the CASCADE destroys `file_events` moments later. Certifies the abandonment, not a disposal: the partials expire at 24 h in Supabase Storage. ⚠️ 7009 was NOT free — it is `workspace.invite_sent`, written by `send_setup_link` in the same function (Track A), and this table does not list it. | `platform_audit` |

---

*End of handbook. Written from the code at `09b4405`, updated through
`6ab10c6`. When it disagrees with the code, the code is right — and the
handbook needs a fix. Session 17 proved that runs both ways: this document's
§15 Vitest count was stale where `MASTER_PLAN.md`'s was correct, so "sync the
plan to the handbook" is not a safe mechanical operation either. Check the
code.*
