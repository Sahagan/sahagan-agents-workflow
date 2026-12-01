#!/usr/bin/env node
// Codex notify supplies one JSON argv. Queue the redacted completion for Office ingestion.
import { workspaceRoot } from '../lib/paths.mjs';
import { queueCodexStop } from '../lib/codex-ingest.mjs';

try {
  const payload = JSON.parse(process.argv.at(-1));
  if (payload) queueCodexStop(workspaceRoot(), payload, { external: !process.env.OFFICE_AGENT_ID });
} catch {
  // A broken notification must never interrupt the agent.
}
