// Turns a diff into one plain paragraph. Fixed sentence templates filled with computed
// numbers: no generated text, so the same diff always gives the same words.
import type { Diff } from "./diff.ts";
import { segmentOf } from "./routing.ts";
import type { Account, PlayConfig, Rep } from "./types.ts";

/** Rep account counts that change by more than this are called out. */
const LOAD_CHANGE = 0.2;

const num = (n: number) => n.toLocaleString("en-US");
const accountsWord = (n: number) => `${num(n)} account${n === 1 ? "" : "s"}`;
const wasWere = (n: number) => `${num(n)} ${n === 1 ? "was" : "were"}`;
const words = (id: string) => id.replace(/_/g, " ");

function list(items: string[]): string {
  if (items.length < 2) return items.join("");
  if (items.length === 2) return items.join(" and ");
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

/** "both dropped accounts", "all 5 dropped accounts" */
const every = (n: number) => (n === 2 ? "both" : `all ${num(n)}`);

/** One phrase per rule that differs, with the old and new value. */
export function changedRules(v1: PlayConfig, v2: PlayConfig): string[] {
  const changes: string[] = [];
  const number = (label: string, a: number, b: number, unit = "") => {
    if (a !== b) changes.push(`${label} from ${num(a)} to ${num(b)}${unit}`);
  };
  const toggle = (label: string, a: boolean, b: boolean) => {
    if (a !== b) changes.push(`${label} from ${a ? "on" : "off"} to ${b ? "on" : "off"}`);
  };
  const set = (label: string, a: string[], b: string[]) => {
    const added = b.filter((x) => !a.includes(x)).map(words);
    const removed = a.filter((x) => !b.includes(x)).map(words);
    const details = [
      ...(added.length ? [`added ${list(added)}`] : []),
      ...(removed.length ? [`removed ${list(removed)}`] : []),
    ];
    if (details.length) changes.push(`${label} from ${a.length} to ${b.length} (${details.join("; ")})`);
  };

  number("minimum employees", v1.company_size.min, v2.company_size.min);
  number("maximum employees", v1.company_size.max, v2.company_size.max);
  number("signal window", v1.signal_freshness.max_age_days, v2.signal_freshness.max_age_days, " days");
  number("contact title age limit", v1.stale_contact.max_age_days, v2.stale_contact.max_age_days, " days");
  number("enterprise cut-off", v1.routing.enterprise_min_employees, v2.routing.enterprise_min_employees, " employees");
  set("allowed industries", v1.industry.allow, v2.industry.allow);
  toggle("exclude customers", v1.exclude_customers, v2.exclude_customers);
  toggle("check parent and child", v1.check_parent_child, v2.check_parent_child);
  toggle("block duplicates", v1.check_duplicates, v2.check_duplicates);
  toggle("block stale contacts", v1.stale_contact.enabled, v2.stale_contact.enabled);
  toggle("require key fields", v1.required_fields.enabled, v2.required_fields.enabled);
  set("required fields", v1.required_fields.fields, v2.required_fields.fields);
  toggle("reassign owned accounts", v1.allow_reassign_owned, v2.allow_reassign_owned);
  return changes;
}

function rulesSentence(changes: string[]): string {
  if (changes.length === 0) return "No rules differ between v1 and v2.";
  if (changes.length === 1) return `v2 changes one rule: ${changes[0]}.`;
  return `v2 changes ${changes.length} rules: ${list(changes)}.`;
}

function countsSentence(diff: Diff): string {
  const { removed, added, moved, unchanged } = diff.counts;
  const total = accountsWord(diff.accounts.length);
  if (removed + added + moved === 0) return `No accounts were dropped or added, and all ${total} stayed the same.`;
  const parts = [`${wasWere(removed)} dropped`, `${wasWere(added)} added`];
  if (moved > 0) parts.push(`${num(moved)} moved to another rep`);
  parts.push(`${num(unchanged)} stayed the same`);
  return `Out of ${total}, ${list(parts)}.`;
}

function groupSentence(diff: Diff, accounts: Account[], v2: PlayConfig): string | null {
  const { removed, added } = diff.counts;
  const affectedIds = new Set(diff.accounts.filter((d) => d.change === "added" || d.change === "removed").map((d) => d.account_id));
  const affected = accounts.filter((a) => affectedIds.has(a.id));
  if (affected.length === 0) return null;

  const dimensions: { name: string; of(a: Account): string | null }[] = [
    { name: "region", of: (a) => a.region },
    { name: "segment", of: (a) => segmentOf(a, v2)?.replace("_", "-") ?? null },
    { name: "industry", of: (a) => a.industry && words(a.industry) },
  ];
  const what = removed === 0 ? "added" : added === 0 ? "dropped" : "dropped or added";

  // A group stands out if it holds at least two thirds of the affected accounts. The sentence also
  // gives its size in the full list, so the reader can see if that is just how the data looks.
  let best: { label: string; count: number; all: number } | null = null;
  for (const { name, of } of dimensions) {
    for (const value of new Set(affected.map(of))) {
      if (value === null) continue;
      const count = affected.filter((a) => of(a) === value).length;
      const all = accounts.filter((a) => of(a) === value).length;
      if (count * 3 < affected.length * 2) continue;
      // Largest group wins. On a tie, the one that is rarer in the full list says more.
      if (!best || count > best.count || (count === best.count && all < best.all)) {
        best = { label: `the ${value} ${name}`, count, all };
      }
    }
  }
  if (!best) return "The change is spread fairly evenly, and no region, segment or industry clearly stands out.";

  const subject = affected.length === 1
    ? `The one account ${what} is`
    : best.count === affected.length
      ? `${affected.length === 2 ? "Both" : `All ${num(affected.length)}`} accounts ${what} are`
      : `${num(best.count)} of the ${num(affected.length)} accounts ${what} are`;
  return `${subject} in ${best.label}, which holds ${num(best.all)} of all ${accountsWord(accounts.length)}.`;
}

function repSentence(diff: Diff, reps: Rep[]): string {
  const names = new Map(reps.map((r) => [r.id, r.name]));
  const flagged = diff.before.loads.flatMap((before, i) => {
    const after = diff.after.loads[i];
    const change = Math.abs(after.total - before.total);
    return change > before.total * LOAD_CHANGE
      ? [`${names.get(before.rep_id) ?? before.rep_id} (${num(before.total)} to ${num(after.total)})`]
      : [];
  });
  if (flagged.length === 0) return "No rep's account count changes by more than 20 percent.";
  return flagged.length === 1
    ? `The account count changes by more than 20 percent for ${flagged[0]}, so this rep's load should be checked before launch.`
    : `The account count changes by more than 20 percent for ${list(flagged)}, so their load should be checked before launch.`;
}

/** Why accounts left the list, counted from the diff: a rule, full reps, or no rep for that region and segment. */
function dropCauses(diff: Diff, accounts: Account[], reps: Rep[], v2: PlayConfig) {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const causes = { rule: 0, full: 0, uncovered: 0 };
  for (const d of diff.accounts) {
    if (d.change !== "removed") continue;
    const account = byId.get(d.account_id)!;
    const segment = segmentOf(account, v2);
    if (d.after.status === "blocked") causes.rule++;
    else if (reps.some((r) => r.region === account.region && r.segment === segment)) causes.full++;
    else causes.uncovered++;
  }
  return causes;
}

function insightSentence(diff: Diff, accounts: Account[], reps: Rep[], v2: PlayConfig, rulesChanged: boolean): string {
  const before = diff.before.summary.routed;
  const after = diff.after.summary.routed;
  const { removed, added } = diff.counts;
  if (!rulesChanged) return `The two versions give the same list of ${accountsWord(after)}.`;
  if (removed + added === 0) return `The change neither narrows nor widens the list, which stays at ${accountsWord(after)}.`;

  const size = after === before
    ? `The list stays at ${accountsWord(after)}`
    : `The change ${after > before ? "widens" : "narrows"} the list from ${num(before)} to ${accountsWord(after)}`;
  if (removed === 0) return `${size}, and it removes none.`;

  const { rule, full, uncovered } = dropCauses(diff, accounts, reps, v2);
  const one = removed === 1;
  const dropped = one ? "the one dropped account" : `${every(removed)} dropped accounts`;
  const their = one ? "its" : "their";
  // An account on the v1 list passed every v1 rule, so any rule it fails in v2 is one that changed.
  if (rule === removed) {
    return `${size}, and ${dropped} ${one ? "fails" : "fail"} a changed rule, so ${one ? "it is" : "they are"} the kind the change was meant to remove.`;
  }
  if (full === removed) {
    return `${size}, but ${dropped} ${one ? "was" : "were"} removed by routing, not by a rule: the reps for ${their} region and segment were already full when ${their} turn came.`;
  }
  if (uncovered === removed) {
    return `${size}, but ${dropped} ${one ? "was" : "were"} removed by routing, not by a rule: no rep covers ${their} region and segment.`;
  }
  const mixed = [
    ...(rule ? [`${num(rule)} for failing a changed rule`] : []),
    ...(full ? [`${num(full)} because the matching reps were already full`] : []),
    ...(uncovered ? [`${num(uncovered)} because no rep covers the region and segment`] : []),
  ];
  return `${size}, and the ${num(removed)} dropped accounts left for different reasons: ${list(mixed)}.`;
}

/** Four to six sentences. The order is fixed: rules, counts, who, reps, insight, data note. */
export function buildReport(diff: Diff, accounts: Account[], reps: Rep[], v1: PlayConfig, v2: PlayConfig): string {
  const changes = changedRules(v1, v2);
  return [
    rulesSentence(changes),
    countsSentence(diff),
    groupSentence(diff, accounts, v2),
    repSentence(diff, reps),
    insightSentence(diff, accounts, reps, v2, changes.length > 0),
    "Based on made-up sample accounts.",
  ].filter((s) => s !== null).join(" ");
}
