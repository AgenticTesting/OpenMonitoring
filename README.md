# OpenMonitoring

**Global visibility into software and hardware failures.**

Track outages, bugs, crashes, security incidents and AI failures worldwide. Investigate the evidence, reproduce issues and verify fixes.

[简体中文](README.zh-CN.md) · [日本語](README.ja-JP.md) · [Русский](README.ru.md)

## Explore the dashboard

The impact map and issue feed share search, severity, status, category, location and time filters. Click a marker to inspect reports in one place. Click a feed item to read its sources, affected versions, timeline and any reported workaround. Copy the URL to share the **public report**.

| Category | Examples of coverage |
| --- | --- |
| Service outages | Cloud services, SaaS, AI APIs and consumer applications |
| Software bugs | Crashes, update regressions and compatibility issues |
| Security | Exploited vulnerabilities, reported attacks and data breaches |
| AI failures | Bias, guardrail failures, unsafe outputs and privacy incidents |
| Hardware | Device faults, defects and recall notices |
| Production | Failed builds, broken deployments and manufacturing disruptions |
| Network | Regional connectivity and provider network problems |

Select **Track & test** to save an issue or **QA workspace** in the footer to create your own. Record steps, environment, version, expected and actual results, and an optional evidence link. Retest a fix and close or reopen the issue. Private QA activity never changes a public report.

Search for a website or brand to see [WorldDigitalReport.com](https://www.worlddigitalreport.com/results) assessments reported by OpenWright.AI. Historical matches are grouped by assessment date, including reports outside the live time window. Each finding describes the site when it was assessed. A subsequent run may report the same issue again.

Select **Site assessment** in the header to request a free assessment of a site you are authorized to test. You can also open this form when a search finds no matching website. The default delivers a private report link by email. Choosing to publish makes findings publicly searchable. Availability and request limits depend on the [assessment service](SELF_HOSTING.md#website-assessments).

## Run locally

Use Node.js 24 and npm from the repository root.

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. Both `/` and `/dashboard` open the dashboard. The first request collects real public reports. No account or API key is required. For a production build run `npm run build` followed by `npm start` and open port 3000. Alternatively run `docker compose up --build`.

Without account configuration, test logs live only in the current browser profile. Anyone using that profile can read them. Clearing browser storage removes them. Set up [private accounts, team workspaces and the hosted collector](SELF_HOSTING.md) for persistent collaboration.

## How to interpret the evidence

- **Reported** means a source described a problem. **Corroborated** means independent publisher families reported it. **Officially acknowledged** identifies a provider or authority record. A vulnerability advisory alone does not establish a breach.
- The map shows documented service locations and the jurisdictions of relevant recall notices. A country marker is approximate. Global and unlocated reports stay in the feed. The feed counts each issue once, even when it affects multiple regions.
- Data comes from public status pages, issue trackers, security and regulatory advisories and attributed reporting. Coverage varies by provider, geography and language. Check **About & sources** for freshness. The [source inventory](SOURCES.md) describes collection windows and limitations.
- A resolved public incident does not imply that a fix has been independently retested. Test results belong to the chosen personal or team workspace.

## Development

Run `npm run typecheck`, `npm run typecheck:api`, `npm run typecheck:convex`, `npm run lint:boundaries` and `npm run test:openmonitoring`. For browser tests, install Chromium with `npx playwright install chromium --only-shell` and run `npm run test:openmonitoring:browser`.

The web entry lives in `src/openmonitoring`. The [issue API](SELF_HOSTING.md#public-data-service) provides read-only access to the public reports. The scheduled collector writes source health and issue history to Redis. Authenticated workspaces use Convex and Clerk. Upstream clients and unrelated feeds are excluded from the web release.

## License and credits

OpenMonitoring is an independent fork of [World Monitor](https://github.com/koala73/worldmonitor). Original notices and the [GNU AGPL v3](LICENSE) are retained. Map geography comes from Natural Earth. Reports and supporting evidence link to the original publishers.
