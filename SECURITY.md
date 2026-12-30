# OpenMonitoring security

## Reporting a vulnerability

Use a private contact channel provided by [AgenticTesting](https://github.com/AgenticTesting), the owner of [OpenMonitoring](https://github.com/AgenticTesting/OpenMonitoring). If no private channel is listed, ask the owner for a secure way to send a report before disclosing details.

Keep sensitive findings out of public issues, pull requests and the public issue feed. Include the affected version or commit, component, observed impact and minimal reproduction with synthetic data. Remove credentials, tokens, personal information and private workspace records.

For problems in a third-party product, use that provider's disclosure process. The public feed only aggregates already published evidence.

## Deployment

Use the latest `main` revision. Follow the [self-hosting guide](SELF_HOSTING.md) to isolate the public data service from private QA records. The default workspace uses browser storage and is visible to anyone with access to that browser profile. Keep secrets out of reports, evidence links and test notes.
