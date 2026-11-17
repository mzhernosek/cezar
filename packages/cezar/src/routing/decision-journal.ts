/**
 * ROUTE-204 — the decision journal: one append-only NDJSON line per routing
 * decision, under the project data dir beside the run state it explains.
 *
 * It owns no new mechanism: the file shape is the runs store's event log (plain
 * NDJSON, append, degrade-don't-fail), the record schema is the router's own
 * `routingDecisionSchema`, and the file is kept out of the user's git history
 * by `DATA_GITIGNORE_ENTRIES` like every other `.ai/cezar` state file.
 *
 * The record carries NO task text and NO secret-bearing field — ids, versions,
 * scores and reasons only — so the journal is safe to show (UX-601's decision
 * history) and safe to keep.
 *
 * The journal never blocks routing: a read-only or missing data dir degrades to
 * no record, and a corrupt line is skipped, not fatal — the same degradation
 * the runs store applies to its own files.
 */

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactJournalRecord } from '../security/journal-redaction.ts';
import { routingDecisionSchema, type RoutingDecision } from './router.ts';

const DECISIONS_FILE = 'routing-decisions.ndjson';

export function routingDecisionsPath(dataDir: string): string {
  return join(dataDir, DECISIONS_FILE);
}

/**
 * Append one decision. A record the schema would not accept is dropped rather
 * than written — the reader must be able to trust every line it parses.
 * SEC-702: scrub known secret shapes before the line hits disk (defense in
 * depth — the schema already omits task text / credentials).
 */
export function appendRoutingDecision(dataDir: string, decision: RoutingDecision): void {
  try {
    const parsed = routingDecisionSchema.safeParse(decision);
    if (!parsed.success) return;
    const safe = redactJournalRecord(parsed.data);
    mkdirSync(dataDir, { recursive: true });
    appendFileSync(routingDecisionsPath(dataDir), `${JSON.stringify(safe)}\n`, 'utf8');
  } catch {
    // Degrade to no record — routing itself must not depend on the journal.
  }
}

export interface ReadRoutingDecisionsOptions {
  /** Only the records of this task. */
  taskId?: string;
  /** The most recent N records, in chronological order; absent = all. */
  limit?: number;
}

/** Read decisions back for UX-601's history and ROUTE-205's replay. Never throws. */
export function readRoutingDecisions(
  dataDir: string,
  options: ReadRoutingDecisionsOptions = {},
): RoutingDecision[] {
  let raw: string;
  try {
    raw = readFileSync(routingDecisionsPath(dataDir), 'utf8');
  } catch {
    return []; // missing or unreadable file — no decisions yet, not an error
  }
  const records: RoutingDecision[] = [];
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed = routingDecisionSchema.safeParse(JSON.parse(line));
      if (parsed.success) records.push(parsed.data);
    } catch {
      // A corrupt line is skipped; the ones around it stay readable.
    }
  }
  const filtered = options.taskId ? records.filter((record) => record.taskId === options.taskId) : records;
  if (options.limit === undefined) return filtered;
  // `slice(-0)` would return everything; count explicitly from the end instead.
  return filtered.slice(Math.max(0, filtered.length - Math.max(0, options.limit)));
}
