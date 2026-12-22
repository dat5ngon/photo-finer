# Feedback Worker (Phase 5)

Cloudflare Worker with a D1 database that collects ratings of AI results. Not deployed yet.

## What is collected

Per rating: `up` or `down`, model version, `webgpu` or `wasm`, `mobile` or `desktop`, the AI mode, the output scale (1, 2 or 4), and the UTC day it arrived. Nothing else: no photo, file name, image size, IP address, user agent or exact time. The optional rate limiter counts requests per IP in memory and never stores the IP.

Photo uploads are not built. The plan allows them only after Legal and Compliance review, with an opt-in per photo, a privacy notice, a delete option and EXIF stripping in the browser.

## Deploy

Needs a Cloudflare account and Wrangler (`npm install -g wrangler --registry https://registry.npmjs.org/`).

```powershell
cd feedback
wrangler login
wrangler d1 create photo-finer-feedback
```

1. Put the printed `database_id` into `wrangler.toml`.
2. Set `ALLOWED_ORIGINS` in `wrangler.toml` to the exact site origin, such as `https://dat5ngon.github.io`.
3. Create the table and deploy:

```powershell
wrangler d1 execute photo-finer-feedback --remote --file schema.sql
wrangler deploy
```

4. Turn ratings on in the site:
   - `site/config.json`: set `feedbackUrl` to `https://photo-finer-feedback.<your-subdomain>.workers.dev/ratings`.
   - `site/index.html`: add the Worker origin to the CSP `connect-src`, for example `connect-src 'self' https://photo-finer-feedback.<your-subdomain>.workers.dev`.

With `feedbackUrl` empty (the default), the app shows no rating buttons and sends nothing.

## Endpoints

| Method and path | Does |
| --- | --- |
| `POST /ratings` | Stores one rating. Allowed origins only; JSON with exactly the six fields; 512 bytes max. Returns 204. |
| `GET /stats` | Totals per model version, mode, backend and device: `up`, `down`, `total`. |

## Test

```powershell
cd feedback
node --test test/worker.test.mjs
```

The tests cover valid and invalid ratings (bad values, extra or missing fields, SQL-looking input), origin checks, content type, body size, rate limiting, CORS preflight and the stats endpoint.

For a local end-to-end check without Cloudflare, run `python serve.py 8766 --mock-feedback` from the repo root: it turns ratings on and prints each rating it receives.
