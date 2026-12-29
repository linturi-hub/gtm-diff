// The play's rules. Each rule is a pure function: same inputs, same answer.
import type { Account, PlayConfig } from "./types.ts";

export type RuleId =
  | "company_size"
  | "signal_freshness"
  | "industry"
  | "existing_customer"
  | "parent_child"
  | "duplicate"
  | "stale_contact"
  | "existing_owner"
  | "required_fields";

export interface RuleResult {
  rule: RuleId;
  label: string;
  pass: boolean;
  reason: string;
  /** False when the check is switched off in the config. */
  enabled: boolean;
  /** What the check found, whether or not it is switched on. */
  problem: boolean;
}

/** Everything a rule needs besides the account itself. */
export interface RuleContext {
  today: string;
  accounts: Account[];
  byId: Map<string, Account>;
  childrenOf: Map<string, Account[]>;
  byDomainKey: Map<string, Account[]>;
  byNameKey: Map<string, Account[]>;
}

export type Rule = (account: Account, config: PlayConfig, ctx: RuleContext) => RuleResult;

export const RULE_LABELS: Record<RuleId, string> = {
  company_size: "Company size",
  signal_freshness: "Signal freshness",
  industry: "Industry",
  existing_customer: "Existing customer",
  parent_child: "Parent or child is a customer",
  duplicate: "Duplicate record",
  stale_contact: "Stale contact",
  existing_owner: "Existing owner",
  required_fields: "Required fields",
};

export const SIGNAL_LABELS: Record<Account["intent_signal"], string> = {
  none: "No signal",
  pricing_page: "Pricing page visit",
  trial: "Trial",
  hiring_data_role: "Hiring for a data role",
};

function result(rule: RuleId, pass: boolean, reason: string): RuleResult {
  return { rule, label: RULE_LABELS[rule], pass, reason, enabled: true, problem: !pass };
}

/** A check that is off always passes, but the trace still says what it found. */
function withToggle(enabled: boolean, r: RuleResult): RuleResult {
  if (enabled) return r;
  const reason = r.problem
    ? `Check is off, so this was let through: ${r.reason}`
    : `Check is off. ${r.reason}`;
  return { ...r, pass: true, enabled: false, reason };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Whole days from date to today. Negative if the date is in the future. */
export function daysSince(date: string, today: string): number {
  return Math.round((Date.parse(today) - Date.parse(date)) / 86_400_000);
}

/** "https://www.Acme-Tools.example/about" and "acmetools.example" give the same key. */
export function normaliseDomain(domain: string | null): string | null {
  if (!domain) return null;
  const host = domain
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/[/?#:].*$/, "")
    .replace(/^www\./, "");
  return host.replace(/-/g, "") || null;
}

const LEGAL_SUFFIXES = new Set(["inc", "llc", "ltd", "limited", "corp", "corporation", "co", "gmbh", "plc"]);

/** "Acme Tools, Inc." and "acme tools" give the same key. */
export function normaliseName(name: string): string {
  const words = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ");
  while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1])) words.pop();
  return words.join(" ");
}

function groupBy(accounts: Account[], keyOf: (a: Account) => string | null): Map<string, Account[]> {
  const groups = new Map<string, Account[]>();
  for (const a of accounts) {
    const key = keyOf(a);
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.push(a);
    else groups.set(key, [a]);
  }
  return groups;
}

export function buildContext(accounts: Account[], today: string): RuleContext {
  return {
    today,
    accounts,
    byId: new Map(accounts.map((a) => [a.id, a])),
    childrenOf: groupBy(accounts, (a) => a.parent_account_id),
    byDomainKey: groupBy(accounts, (a) => normaliseDomain(a.domain)),
    byNameKey: groupBy(accounts, (a) => normaliseName(a.name)),
  };
}

// 1. Company size. Both ends of the range are included.
export const companySize: Rule = (account, config) => {
  const { min, max } = config.company_size;
  const n = account.employee_count;
  if (n === null) return result("company_size", false, "Employee count is missing, so size cannot be checked.");
  if (n < min) return result("company_size", false, `${plural(n, "employee")} is below the minimum of ${min}.`);
  if (n > max) return result("company_size", false, `${plural(n, "employee")} is above the maximum of ${max}.`);
  return result("company_size", true, `${plural(n, "employee")} is within ${min} to ${max}.`);
};

// 2. Signal freshness. A signal exactly N days old still counts.
export const signalFreshness: Rule = (account, config, ctx) => {
  const limit = config.signal_freshness.max_age_days;
  if (account.intent_signal === "none") return result("signal_freshness", false, "No intent signal on record.");
  if (!account.intent_signal_date) {
    return result("signal_freshness", false, "The signal has no date, so its age cannot be checked.");
  }
  const what = SIGNAL_LABELS[account.intent_signal];
  const age = daysSince(account.intent_signal_date, ctx.today);
  if (age < 0) return result("signal_freshness", false, `${what} is dated in the future (${account.intent_signal_date}).`);
  if (age > limit) return result("signal_freshness", false, `${what} was ${plural(age, "day")} ago, outside the ${limit}-day window.`);
  return result("signal_freshness", true, `${what} was ${plural(age, "day")} ago, inside the ${limit}-day window.`);
};

// 3. Industry allow list.
export const industryAllowed: Rule = (account, config) => {
  if (!account.industry) return result("industry", false, "Industry is missing.");
  const ok = config.industry.allow.includes(account.industry);
  return result("industry", ok, `Industry "${account.industry}" is ${ok ? "" : "not "}on the allow list.`);
};

// 4. Existing customers.
export const existingCustomer: Rule = (account, config) =>
  withToggle(
    config.exclude_customers,
    result(
      "existing_customer",
      !account.is_customer,
      account.is_customer ? "This account is an existing customer." : "Not an existing customer.",
    ),
  );

/** Every account above and below this one, nearest first. Safe if parent ids form a loop. */
export function relatives(account: Account, ctx: RuleContext): { account: Account; relation: "parent" | "child" }[] {
  const seen = new Set([account.id]);
  const found: { account: Account; relation: "parent" | "child" }[] = [];

  let parentId = account.parent_account_id;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = ctx.byId.get(parentId);
    if (!parent) break;
    found.push({ account: parent, relation: "parent" });
    parentId = parent.parent_account_id;
  }

  const queue = [account.id];
  for (let i = 0; i < queue.length; i++) {
    for (const child of ctx.childrenOf.get(queue[i]) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      found.push({ account: child, relation: "child" });
      queue.push(child.id);
    }
  }
  return found;
}

// 5. Parent/child check. Looks at every level up and every level down.
export const parentChild: Rule = (account, config, ctx) => {
  const family = relatives(account, ctx);
  const customer = family.find((f) => f.account.is_customer);
  const danglingParent = account.parent_account_id !== null && !ctx.byId.has(account.parent_account_id);
  let reason: string;
  if (customer) {
    reason = `Its ${customer.relation} account ${customer.account.name} (${customer.account.id}) is a customer.`;
  } else if (danglingParent) {
    reason = `Its parent ${account.parent_account_id} is not in the data, so only known accounts were checked. None is a customer.`;
  } else if (family.length > 0) {
    reason = `Checked ${plural(family.length, "related account")}. None is a customer.`;
  } else {
    reason = "No parent or child accounts.";
  }
  return withToggle(config.check_parent_child, result("parent_child", !customer, reason));
};

/** Other records that look like the same company. Direct parent/child pairs are not duplicates. */
export function duplicatesOf(account: Account, ctx: RuleContext): Account[] {
  const domainKey = normaliseDomain(account.domain);
  const matches = new Set([
    ...(domainKey ? (ctx.byDomainKey.get(domainKey) ?? []) : []),
    ...(ctx.byNameKey.get(normaliseName(account.name)) ?? []),
  ]);
  return [...matches].filter(
    (other) =>
      other.id !== account.id &&
      other.parent_account_id !== account.id &&
      account.parent_account_id !== other.id,
  );
}

/** Which copy to keep: a customer record, then an owned one, then the most recently active, then the lowest id. */
function compareForKeeping(a: Account, b: Account): number {
  return (
    Number(b.is_customer) - Number(a.is_customer) ||
    Number(b.owner_rep_id !== null) - Number(a.owner_rep_id !== null) ||
    (b.last_activity_date ?? "").localeCompare(a.last_activity_date ?? "") ||
    a.id.localeCompare(b.id)
  );
}

// 6. Duplicates. One copy is kept and the others are blocked.
export const duplicateRecord: Rule = (account, config, ctx) => {
  const others = duplicatesOf(account, ctx);
  const kept = [account, ...others].sort(compareForKeeping)[0];
  let reason = "No other record has the same domain or name.";
  if (kept !== account) {
    reason = `Likely the same company as ${kept.name} (${kept.id})${kept.is_customer ? ", which is a customer" : ""}. That record is kept.`;
  } else if (others.length > 0) {
    reason = `Likely the same company as ${others.map((o) => `${o.name} (${o.id})`).join(", ")}. This record is the one kept.`;
  }
  return withToggle(config.check_duplicates, result("duplicate", kept === account, reason));
};

// 7. Stale contact. A title exactly N days old still counts.
export const staleContact: Rule = (account, config, ctx) => {
  const { enabled, max_age_days: limit } = config.stale_contact;
  const check = (): RuleResult => {
    if (!account.contact_title_updated_date) {
      return result("stale_contact", false, "There is no record of when the contact's title was last checked.");
    }
    const age = daysSince(account.contact_title_updated_date, ctx.today);
    return age > limit
      ? result("stale_contact", false, `Contact title was last updated ${plural(age, "day")} ago, over the ${limit}-day limit.`)
      : result("stale_contact", true, `Contact title was last updated ${plural(age, "day")} ago, within the ${limit}-day limit.`);
  };
  return withToggle(enabled, check());
};

// 8. Existing owner.
export const existingOwner: Rule = (account, config) => {
  if (!account.owner_rep_id) return result("existing_owner", true, "No current owner.");
  return config.allow_reassign_owned
    ? result("existing_owner", true, `Owned by ${account.owner_rep_id}, but reassigning owned accounts is allowed.`)
    : result("existing_owner", false, `Already owned by ${account.owner_rep_id}, and owned accounts are not reassigned.`);
};

// 9. Missing required fields.
export const requiredFields: Rule = (account, config) => {
  const missing = config.required_fields.fields.filter((f) => account[f] === null || account[f] === "");
  const names = missing.map((f) => f.replace(/_/g, " ")).join(", ");
  return withToggle(
    config.required_fields.enabled,
    result("required_fields", missing.length === 0, missing.length ? `Missing: ${names}.` : "All required fields are filled in."),
  );
};

export const RULES: Rule[] = [
  companySize,
  signalFreshness,
  industryAllowed,
  existingCustomer,
  parentChild,
  duplicateRecord,
  staleContact,
  existingOwner,
  requiredFields,
];

/** Run every rule, even after one fails, so the trace is complete. */
export function evaluate(account: Account, config: PlayConfig, ctx: RuleContext): RuleResult[] {
  return RULES.map((rule) => rule(account, config, ctx));
}
