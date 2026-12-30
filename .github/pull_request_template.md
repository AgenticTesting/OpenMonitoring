## Summary

<!-- Explain what changes for people using OpenMonitoring and how to verify it. -->

<!-- Use Fixes #<n> for completed issues or Refs #<n> for partial work. Note what remains open. -->

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] New data source / feed
- [ ] New map layer
- [ ] Refactor / code cleanup
- [ ] Documentation
- [ ] CI / Build / Infrastructure

## Affected areas

- [ ] Impact map and locations
- [ ] Public issue feed, search and filters
- [ ] Source collection, attribution and freshness
- [ ] Reproduction, retesting and fix verification
- [ ] Accounts and private QA workspaces
- [ ] API endpoints (`/api/*`)
- [ ] Config / Settings
- [ ] Other <!-- specify -->

## Checklist

- [ ] Tested the affected [OpenMonitoring workflow](https://github.com/AgenticTesting/OpenMonitoring/blob/main/README.md) and recorded results
- [ ] Verified private QA changes leave public reports unchanged (if applicable)
- [ ] Checked source attribution and RSS allowlists for new feeds (if applicable)
- [ ] Removed credentials, private QA records and internal links from code, logs and screenshots
- [ ] TypeScript compiles without errors (`npm run typecheck`)
- [ ] New or repointed health probes have a completed Railway-side pre-seed or a one-way durable activation marker (if applicable)

## Documentation

<!-- Mark items N/A when the change does not affect documentation. -->

- [ ] Updated the user guide or [self-hosting instructions](https://github.com/AgenticTesting/OpenMonitoring/blob/main/SELF_HOSTING.md) as needed
- [ ] Generated docs regenerated from proto where applicable
- [ ] Fixture-backed examples recomputed
- [ ] Redis writers/readers enumerated for every documented key

## Screenshots

<!-- Attach screenshots for UI changes using test data. Label the state and tested commit. Include phone and desktop views for responsive changes. -->

## Bundle budget provenance

<!-- For changed bundle budgets, list old and new limits, measured growth, responsible commits and why the added size is needed. Otherwise write N/A. -->
