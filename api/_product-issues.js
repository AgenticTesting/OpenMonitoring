// A valid snapshot may contain zero issues, but always has source checks.
// Every transport must distinguish an invalid snapshot from a quiet period.
export function decodeProductIssues(snapshot) {
  if (!Number.isSafeInteger(snapshot?.generatedAt) || snapshot.generatedAt <= 0
      || !Array.isArray(snapshot.sources) || !snapshot.sources.length
      || !Array.isArray(snapshot.issues)
      || !snapshot.issues.every(issue => issue?.id && Array.isArray(issue.products)
        && Array.isArray(issue.locations) && Array.isArray(issue.evidence) && issue.evidence.length
        && issue.evidence.every(entry => entry?.url)
        && Array.isArray(issue.updates) && issue.updates.every(entry => entry?.url))) return undefined;
  return { issues: snapshot.issues, sources: snapshot.sources, generatedAt: snapshot.generatedAt };
}

// Verification and chronology can depend on any linked report. Withhold an
// affected issue until the collector rebuilds both from the retained sources.
export function withoutRevokedProductIssues(snapshot, revoked) {
  if (!revoked.size) return snapshot;
  const issues = snapshot.issues.filter(issue =>
    !issue.evidence.some(entry => revoked.has(entry.url))
    && !issue.updates.some(entry => revoked.has(entry.url)));
  return { ...snapshot, issues };
}
