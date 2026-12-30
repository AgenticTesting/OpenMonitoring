# Running OpenMonitoring

## Local dashboard

Use Node.js 24, npm and a recent browser. Run `npm ci` followed by `npm run dev` for a development server. To serve the production bundle, run `npm run build` and `npm start`. Set `PORT` to change the default port of 3000. The Docker alternative is `docker compose up --build`. Compose binds to the loopback interface.

The local server reads public providers directly and keeps an in-memory snapshot. The first collection can take several seconds. Subsequent reads refresh an expired snapshot in the background. A restart begins with the latest provider windows. Run `node scripts/seed-product-issues.mjs --dry-run` to inspect current source coverage without writing to Redis.

The QA log in this mode belongs to the current browser profile. Do not enter secrets or private customer data on a shared device. Records stay on that device if you later enable account access.

## Website assessments

The optional WorldDigitalReport.com archive is served from OpenWright's published findings index. The browser sends same-origin requests to `GET /api/issues/v1/search-findings` and `GET /api/issues/v1/get-product-issue`. The archive returns 50 findings per page. `days=0` includes all historical reports. The main collector's storage limits never truncate these results.

Use a dedicated server-only `OPENMONITORING_TOKEN` configured on the OpenWright, World Digital Report and OpenMonitoring servers. Keep it out of Vite variables, source control and browser requests. For Compose, place it in the ignored root `.env` and recreate the service. Enable `TRUST_CLOUDFLARED=true` only when the origin is reachable exclusively through a trusted Cloudflare connector and trusted local processes. Otherwise requests share the connecting address's allowance. No credentials are needed for the original public provider feed.

Deploy the publication directory and OpenWright migration, run `php artisan openmonitoring:sync --isolated` on OpenWright, and keep the Laravel scheduler active. Check the last successful reconciliation and compare the public issue count with eligible source reports. Missing publication checks disable archive results and assessment prompts. Revoke a report upstream to withdraw it. A fresh lookup should return no issue for a withdrawn ID.

`POST /api/issues/v1/request-assessment` accepts a website URL, email and explicit publication choice. OpenMonitoring passes the site origin, delivery address, choice and a pseudonymous rate-limit key to World Digital Report. The default is private. A private link is specific to the request and expires. The browser gets a submission status without the link. The regular issue APIs remain read-only. To disable this integration, remove the token and recreate the OpenMonitoring service.

## Public data service

Use the Vercel build with a separate scheduled Railway collector and an Upstash Redis database for continuous monitoring. Create your own resources. Do not use the original application's services or credentials.

1. Configure the Railway worker with the repository root as its source, Node.js 24 and start command `node scripts/seed-product-issues.mjs`. Install the root dependencies with `npm ci --ignore-scripts`. Schedule the one-shot worker every five minutes with `*/5 * * * *`. The registry entry describes the worker and does not provision it.
2. Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` on the collector and API. Keep these secrets out of the browser and build logs. Only the collector needs write access. Set `CLOUDFLARE_API_TOKEN` on the collector for optional Radar outage coverage. Never expose it as a Vite variable.
3. Use the repository's Vercel configuration. The dashboard requests the same-origin `GET /api/issues/v1/list-product-issues` and `GET /api/issues/v1/get-product-issue?id=…` endpoints. Preserve the public request host and scheme when using a reverse proxy. The server returns 503 for an unavailable snapshot. Allow no public access to legacy API routes.
4. Check `generatedAt`, source health, URLs, timestamps and region precision against the contributing providers. A collector running every five minutes should keep the snapshot less than 15 minutes old. Check the worker logs if providers are unavailable. The stored snapshot is capped at about 3.8 MB and favors recent or ongoing reports, so the history window of 90 days is an upper bound. Provider caps can limit what the collector observes.

Do not expose a development Vite server to the internet. Put a TLS proxy in front of any self-hosted public installation. The simple Node server is intended for a single process, with read-only public data and device storage or independent Convex workspaces.

## Private accounts and teams

For shared use, configure a dedicated Clerk application and Convex deployment. Use the site's own origin for sign-in and authorized redirects. In Clerk, configure the **convex** JWT template with audience `convex`, an `email` string and a boolean `email_verified` claim reflecting verified address ownership. Configure `CLERK_JWT_ISSUER_DOMAIN` in Convex. Deploy the QA functions and schema to your own Convex project after validating the environment. Do not connect the upstream billing, notification, publishing or data ingestion jobs.

Set `VITE_CLERK_PUBLISHABLE_KEY` and `VITE_CONVEX_URL` before building the web app. These are public client settings. Rebuild after changing them. Both are required for account mode. The default workspace is personal. To involve a team, explicitly select the team before saving a report. Team owners can invite members by verified email. Invitations appear in the recipient's workspace. No outbound email provider is required.

Verify with two separate test accounts. Create a team, invite and accept, assign an issue, reproduce it, log a retest and remove the second member. Check that the removed account cannot read or update the issue, personal issues remain private and public reports remain unchanged.

## Verification

Run `npm run test:openmonitoring` for worker, RPC, access-control and QA tests. Run `npm run build`, install Chromium using `npx playwright install chromium --only-shell`, then run `npm run test:openmonitoring:browser`. The browser suite uses controlled public reports and tests the device log. Run it without the two Vite account settings. A passing fixture suite does not prove live provider freshness or a hosted sign-in.
