// The rules and their results in one plain object, for the export file and the regression test.
import { diffPlays } from "./diff.ts";
import type { AccountOutcome, RunResult } from "./diff.ts";
import { RULE_LABELS } from "./rules.ts";
import { accounts, reps, today, v1, v2 } from "./sample.ts";

function outcome(o: AccountOutcome) {
  return {
    id: o.account_id,
    status: o.status,
    rep: o.rep_id,
    failed_rules: o.trace.filter((r) => !r.pass).map((r) => r.rule),
  };
}

function run(r: RunResult) {
  return { summary: r.summary, workload: r.loads, accounts: [...r.outcomes.values()].map(outcome) };
}

export function buildExport() {
  const diff = diffPlays(accounts, reps, today, v1, v2);
  return {
    label: "sample data",
    today,
    rules: { labels: RULE_LABELS, v1, v2 },
    results: { v1: run(diff.before), v2: run(diff.after) },
    diff: {
      counts: diff.counts,
      changed: diff.accounts
        .filter((a) => a.change !== "unchanged")
        .map((a) => ({ id: a.account_id, change: a.change, from: a.before.rep_id, to: a.after.rep_id, why: a.why })),
    },
  };
}
