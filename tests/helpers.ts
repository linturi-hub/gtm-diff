import { buildContext } from "../src/rules.ts";
import type { Rule } from "../src/rules.ts";
import { v1 } from "../src/sample.ts";
import type { Account, PlayConfig, Rep } from "../src/types.ts";

export const TODAY = "2026-12-01";

export function daysAgo(days: number): string {
  return new Date(Date.parse(TODAY) - days * 86_400_000).toISOString().slice(0, 10);
}

let next = 1;

/** An account that passes every v1 rule unless a field is overridden. */
export function account(fields: Partial<Account> = {}): Account {
  const n = next++;
  return {
    id: `t_${n}`,
    name: `Test Company ${n}`,
    domain: `test-company-${n}.example`,
    industry: "software",
    employee_count: 500,
    region: "NA",
    parent_account_id: null,
    is_customer: false,
    has_open_opportunity: false,
    last_activity_date: daysAgo(10),
    contact_name: "Test Contact",
    contact_title: "VP Data",
    contact_title_updated_date: daysAgo(10),
    intent_signal: "trial",
    intent_signal_date: daysAgo(1),
    owner_rep_id: null,
    ...fields,
  };
}

export function config(overrides: Partial<PlayConfig> = {}): PlayConfig {
  return { ...structuredClone(v1), ...overrides };
}

export function rep(fields: Partial<Rep> = {}): Rep {
  return { id: "r1", name: "Rep One", region: "NA", segment: "mid_market", capacity: 10, ...fields };
}

/** Run one rule on the first account, with the rest as surrounding data. */
export function check(rule: Rule, accounts: Account[], cfg: PlayConfig = config()) {
  return rule(accounts[0], cfg, buildContext(accounts, TODAY));
}
