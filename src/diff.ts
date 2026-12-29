// Runs two versions of a play on the same data and reports what changes.
import { route } from "./routing.ts";
import type { RepLoad } from "./routing.ts";
import { buildContext, duplicatesOf, evaluate, relatives } from "./rules.ts";
import type { RuleContext, RuleId, RuleResult } from "./rules.ts";
import type { Account, PlayConfig, Rep } from "./types.ts";

/** routed: given to a rep. unrouted: passed the rules but no rep had room. blocked: failed a rule. */
export type Status = "routed" | "unrouted" | "blocked";

export interface AccountOutcome {
  account_id: string;
  status: Status;
  rep_id: string | null;
  trace: RuleResult[];
  /** Null when a rule blocked the account before routing. */
  routing_reason: string | null;
}

export interface RunSummary {
  routed: number;
  unrouted: number;
  blocked: number;
  /** The next three only count accounts that met the size, signal and industry rules. */
  customer_collisions_caught: number;
  stale_blocked: number;
  duplicates_blocked: number;
  /** Routed even though the account, a parent, a child or a duplicate is a customer. Should be 0. */
  customers_contacted: number;
}

export interface RunResult {
  version: string;
  outcomes: Map<string, AccountOutcome>;
  loads: RepLoad[];
  summary: RunSummary;
  customers_contacted_ids: string[];
}

export type Change = "added" | "removed" | "moved" | "unchanged";

export interface AccountDiff {
  account_id: string;
  change: Change;
  before: AccountOutcome;
  after: AccountOutcome;
  /** One plain-English line on why this changed, or why it did not. */
  why: string;
}

export interface Diff {
  before: RunResult;
  after: RunResult;
  accounts: AccountDiff[];
  counts: Record<Change, number>;
}

const TARGETING: RuleId[] = ["company_size", "signal_freshness", "industry"];

function touchesCustomer(account: Account, ctx: RuleContext): boolean {
  return (
    account.is_customer ||
    relatives(account, ctx).some((r) => r.account.is_customer) ||
    duplicatesOf(account, ctx).some((d) => d.is_customer)
  );
}

export function runPlay(ctx: RuleContext, reps: Rep[], config: PlayConfig): RunResult {
  const traces = new Map(ctx.accounts.map((a) => [a.id, evaluate(a, config, ctx)]));
  const passing = ctx.accounts.filter((a) => traces.get(a.id)!.every((r) => r.pass));
  const routing = route(passing, ctx.accounts, reps, config, ctx.today);

  const outcomes = new Map<string, AccountOutcome>();
  const customersContacted: string[] = [];
  const summary: RunSummary = {
    routed: 0, unrouted: 0, blocked: 0,
    customer_collisions_caught: 0, stale_blocked: 0, duplicates_blocked: 0, customers_contacted: 0,
  };

  for (const account of ctx.accounts) {
    const trace = traces.get(account.id)!;
    const assignment = routing.assignments.get(account.id);
    const status: Status = !assignment ? "blocked" : assignment.rep_id ? "routed" : "unrouted";
    outcomes.set(account.id, {
      account_id: account.id,
      status,
      rep_id: assignment?.rep_id ?? null,
      trace,
      routing_reason: assignment?.reason ?? null,
    });
    summary[status]++;

    if (status === "routed" && touchesCustomer(account, ctx)) customersContacted.push(account.id);

    const failed = new Set(trace.filter((r) => !r.pass).map((r) => r.rule));
    if (TARGETING.some((rule) => failed.has(rule))) continue;
    const copyOfCustomer = failed.has("duplicate") && duplicatesOf(account, ctx).some((d) => d.is_customer);
    if (failed.has("existing_customer") || failed.has("parent_child") || copyOfCustomer) summary.customer_collisions_caught++;
    if (failed.has("stale_contact")) summary.stale_blocked++;
    if (failed.has("duplicate")) summary.duplicates_blocked++;
  }
  summary.customers_contacted = customersContacted.length;

  return { version: config.version, outcomes, loads: routing.loads, summary, customers_contacted_ids: customersContacted };
}

function classify(before: AccountOutcome, after: AccountOutcome): Change {
  if (before.status !== "routed" && after.status === "routed") return "added";
  if (before.status === "routed" && after.status !== "routed") return "removed";
  if (before.status === "routed" && before.rep_id !== after.rep_id) return "moved";
  return "unchanged";
}

const reasons = (trace: RuleResult[]) => trace.map((r) => r.reason).join(" ");

function explain(change: Change, before: AccountOutcome, after: AccountOutcome): string {
  const failedBefore = before.trace.filter((r) => !r.pass);
  const failedAfter = after.trace.filter((r) => !r.pass);

  if (change === "added") {
    if (failedBefore.length === 0) return `Passed before but had no rep. Now routed: ${after.routing_reason}`;
    const nowPassing = after.trace.filter((r) => failedBefore.some((f) => f.rule === r.rule));
    return `Now passes: ${reasons(nowPassing)}`;
  }
  if (change === "removed") {
    return failedAfter.length > 0
      ? `Now blocked: ${reasons(failedAfter)}`
      : `Still passes every rule but lost its place: ${after.routing_reason}`;
  }
  if (change === "moved") return `New rep: ${after.routing_reason}`;
  if (after.status === "routed") return "Same rep in both versions.";
  if (after.status === "unrouted") return `Passes every rule but has no rep: ${after.routing_reason}`;
  return `Blocked: ${reasons(failedAfter)}`;
}

export function diffPlays(accounts: Account[], reps: Rep[], today: string, v1: PlayConfig, v2: PlayConfig): Diff {
  const ctx = buildContext(accounts, today);
  const before = runPlay(ctx, reps, v1);
  const after = runPlay(ctx, reps, v2);
  const counts: Record<Change, number> = { added: 0, removed: 0, moved: 0, unchanged: 0 };

  const rows = accounts.map((account): AccountDiff => {
    const b = before.outcomes.get(account.id)!;
    const a = after.outcomes.get(account.id)!;
    const change = classify(b, a);
    counts[change]++;
    return { account_id: account.id, change, before: b, after: a, why: explain(change, b, a) };
  });

  return { before, after, accounts: rows, counts };
}
