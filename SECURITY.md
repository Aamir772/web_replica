# Security notes

- Intended for local use only; the HTTP server binds to `127.0.0.1` by default. Do not expose it to a LAN or the internet.
- Only websites you own or are authorized to archive should be submitted.
- Input URLs are restricted to HTTP/HTTPS, standard ports, no credentials, no IP literals and no local/internal hostnames.
- DNS is resolved before each connection, and every returned address is checked against private, reserved, loopback, link-local, multicast and documentation ranges. The validated address is pinned for that request.
- Redirects are followed only after revalidation and scope checks, with a hard redirect limit.
- Discovered links and assets are revalidated against domain scope and robots.txt before queueing.
- Requests use a streaming HTTP client with per-file and total size limits, request/job timeouts, retry limits and bounded concurrency. No shell commands are executed.
- Download filenames are derived from sanitized URL segments plus a short URL hash; archive names are allowlisted.
- Optional browser rendering uses headless Chromium with extensions, downloads and service workers disabled, and aborts out-of-scope or unsafe sub requests.
- Local test servers are accepted only when both `NODE_ENV=test` and `ALLOW_TEST_HOSTS=1` are set. This override is ignored in production.
- This is defense in depth, not a full network sandbox. Only run the app locally and archive authorized sites.

- Preview routes resolve every requested path inside the job's `files` directory and reject traversal or absolute paths.
- Adaptive analysis fetches only the submitted site and its declared sitemap/robots resources; it does not execute untrusted code outside the browser sandbox.
- Optional browser rendering blocks out-of-scope subrequests and validates each URL through the same SSRF checks.

