# Site Archive Studio

A locally running application for archiving websites you own or are explicitly authorized to archive. It replaces the previous `wget`-based mirror with a modular, queue-driven crawler that streams resources to disk, keeps resumable job state, respects robots.txt, and produces a report that clearly describes missing or unsupported features.

## Important scope

This tool requests only publicly accessible resources. It does not bypass authentication, CAPTCHA, paywalls, anti-bot protections or access controls, and it does not execute unsafe downloads or browser extensions. The resulting ZIP is a best-effort snapshot, not a complete offline clone. APIs, interactive features, login state and blocked resources are documented in the archive's `crawl-report.json`.

## Requirements

- Node.js 18.17 or newer
- npm
- No system `wget` installation is required
- Playwright + Chromium are included for adaptive browser rendering and visual validation

## Installation and launch

```bash
npm install
npm start
```

Open <http://127.0.0.1:3000>. The server binds to `127.0.0.1` by default; it is not intended to be exposed to a LAN or the internet.

On Windows, `Start-Website-Downloader.bat` installs dependencies if needed, starts the server in a separate window, and opens the UI.

Set `PORT` to use another port. `HOST` defaults to `127.0.0.1`; changing it is not recommended.

## Using the studio

1. Enter the website URL.
2. Expand **Crawl configuration** and adjust limits if needed. Defaults are deliberately conservative.
3. Click **Start crawl**. Progress, current URL, elapsed time, ETA, and live logs update through Socket.IO.
4. Use **Stop** to cancel, **Resume** to continue a cancelled/failed job, and **Retry failed** to requeue failed resources.
5. When the job finishes, use **Download archive**, **Crawl report**, and **Error report**.

Completed URLs are never downloaded twice. Job state is stored under `downloads/jobs/<job-id>/` and archives under `public/sites/<job-id>.zip`. Jobs that save zero files are marked failed, produce no archive, and show the reason in the UI and crawl report.

## Configuration

Values entered in the UI are clamped to hard ceilings; limits cannot be removed.

| Setting | Default | Hard ceiling | Meaning |
| --- | --- | --- | --- |
| Depth | 2 | 10 | Maximum link depth from the seed page |
| Pages | 50 | 1000 | Maximum pages requested |
| Assets | 200 | 5000 | Maximum non-page resources requested |
| Total MB | 100 | 1024 | Maximum bytes written per job |
| Max file MB | 10 | 100 | Maximum bytes per resource |
| Concurrency | 3 | 10 | Simultaneous requests |
| Rate limit (ms) | 250 | 60000 | Minimum delay between requests |
| Page timeout (s) | 15 | 120 | Per-request timeout |
| Browser timeout (s) | 10 | 120 | Playwright rendering timeout |
| Job timeout (s) | 300 | 3600 | Whole-job deadline |
| Retries | 1 | 3 | Attempts for failed resources |
| Robots.txt | Respect | Respect / Strict / Ignore | Robots handling (`Strict` fails when robots.txt is unavailable or disallows the seed; `Ignore` is logged in the report) |
| Include subdomains | off | on/off | Allow subdomains of allowed domains |
| Browser rendering | off | on/off | Render HTML in Chromium when available |
| Allowed domains | seed host | 20 entries | Additional hosts permitted for links/assets |

Legacy environment variables still influence defaults: `DOWNLOAD_QUOTA` (for example `100m`) and `DOWNLOAD_TIMEOUT_MS`. Additional operational variables: `MAX_ACTIVE_JOBS` (default 3) and `KEEP_JOBS` (default 20).

## Optional browser rendering

The application works without Playwright. If Playwright is not installed, rendering is skipped and a warning is recorded in the activity log and crawl report. To enable it:

```bash
npm install playwright
npx playwright install chromium
```

Then tick **Browser rendering** in the UI. Rendering uses a headless browser with extensions, downloads and service workers disabled, blocks out-of-scope or unsafe sub requests, and never supplies credentials or interacts with the page. Browser launch/render failures are caught and fall back to the static HTML.

## Security model

- Server listens on `127.0.0.1` by default.
- Only HTTP/HTTPS URLs with no credentials, no IP literals, no local/internal hostnames and standard ports are accepted in normal use.
- DNS results are checked against private, reserved, loopback, link-local, multicast and documentation ranges; any unsafe record rejects the target.
- Each request pins the validated IP address through a custom agent, reducing DNS-rebinding risk.
- Redirects are revalidated, scope-checked and counted; redirects to unsafe destinations are aborted.
- Every discovered link and asset is revalidated against domain scope and robots.txt before being queued.
- No shell commands are used. Filenames are sanitized and path-mapped with a short URL hash; archive paths are allowlisted.
- Per-file, per-job, count and timeout limits prevent resource exhaustion.

This is defense in depth, not a network sandbox. Keep the app local and only archive authorized sites.

## HTTP and Socket.IO interfaces

REST:

- `GET /` — UI
- `GET /health` — service status
- `GET /api/jobs` — job list
- `GET /api/jobs/:jobId` — job state
- `GET /api/jobs/:jobId/report` — crawl report
- `GET /api/jobs/:jobId/failures` — failed-resource report
- `GET /api/archives/:name` — archive download

Socket.IO client events: `register`, `job:start`, `job:stop`, `job:resume`, `job:retry`. Server events: `job:update`, `job:log`, `job:complete`, `job:error`. Updates are scoped to the registering client room. Progress is derived from real completed/queued counts; it is never simulated.

## Architecture

| Area | Files |
| --- | --- |
| Server bootstrap | `app.js`, `bin/www`, `routes/index.js`, `socket/socket.js` |
| Configuration and security | `lib/config.js`, `lib/security/url-security.js` |
| Crawler | `lib/crawler/crawl-manager.js`, `url-normalizer.js`, `scope.js`, `url-discovery.js`, `asset-discovery.js`, `crawl-queue.js`, `scheduler.js`, `download-client.js`, `page-downloader.js`, `asset-downloader.js`, `browser-renderer.js`, `robots.js`, `path-mapper.js` |
| Persistence and output | `lib/crawler/job-store.js`, `html-rewriter.js`, `crawl-report.js`, `archive-builder.js` |
| UI | `public/index.html`, `public/stylesheets/style.css`, `public/javascripts/app.js` |
| Compatibility shims | `wget/`, `archiver/` now delegate to the new engine |

`wget/security.js`, `wget/index.js` and `archiver/index.js` remain as compatibility shims so older integrations do not break; they no longer invoke the `wget` binary.

## Tests and audit

```bash
npm test
npm audit --audit-level=moderate
```

The test suite uses local HTTP servers and explicitly authorized loopback targets. It covers URL validation, SSRF rejection, redirect validation, queue/deduplication, robots handling, asset discovery, streaming timeouts, cancellation, resume, progress calculation, archive creation, failure reporting, and server startup.

Local test targets are enabled only when `NODE_ENV=test` and `ALLOW_TEST_HOSTS=1`; this override is ignored in production. Real Playwright rendering is optional and is exercised through its graceful-degradation path in automated tests; enable it locally as described above to render JavaScript-dependent pages.

## Known limitations

- No archive is guaranteed to be a complete or pixel-perfect offline copy.
- CSS/HTML rewriting is a best-effort URL replacement for discovered resources; dynamic URLs and API responses are not rewritten or archived.
- Browser rendering captures the DOM after load but does not persist application state, sessions or service-worker caches.
- Reports list failed resources and general limitations; they cannot enumerate every missing dynamic feature.

## Adaptive mode

1. Enter a URL and click **Analyze**.
2. Review the detected site type, framework, rendering mode, robots and sitemap status.
3. The recommended configuration is applied automatically when **Adaptive configuration** is checked.
4. Click **Start archive**.
5. The engine renders pages when needed, discovers sitemap and rendered-DOM links, captures screenshots, rewrites HTML/CSS, builds the ZIP, validates it, and writes a fidelity report.
6. Use **Preview archive** to browse the captured site locally.
7. Use **Fidelity report** to inspect measurable capture and reconstruction quality.
8. Use **Revalidate** via `POST /api/jobs/:jobId/revalidate` to rerun ZIP and fidelity checks.


## Reconstruction validation

After an archive is created, use **Validate archive** or `POST /api/jobs/:jobId/validate`. The engine compares accessible original pages with archived pages across visual, structural, content, asset, link, responsive and offline categories, then writes `validation-report.json`. Scores are transparently weighted and are not based only on ZIP validity.

