import { describe, expect, it } from "vitest";
import {
  buildContext, companySize, daysSince, duplicateRecord, evaluate, existingCustomer, existingOwner,
  industryAllowed, normaliseDomain, normaliseName, parentChild, requiredFields, signalFreshness, staleContact,
} from "../src/rules.ts";
import { account, check, config, daysAgo, TODAY } from "./helpers.ts";

it("the default test account passes every rule", () => {
  const a = account();
  const trace = evaluate(a, config(), buildContext([a], TODAY));
  expect(trace).toHaveLength(9);
  expect(trace.filter((r) => !r.pass)).toEqual([]);
});

it("counts days across a month end and into the future", () => {
  expect(daysSince("2026-11-30", TODAY)).toBe(1);
  expect(daysSince(TODAY, TODAY)).toBe(0);
  expect(daysSince("2026-12-02", TODAY)).toBe(-1);
});

describe("1. company size", () => {
  it.each([[199, false], [200, true], [5000, true], [5001, false]])("%i employees passes: %s", (n, pass) => {
    expect(check(companySize, [account({ employee_count: n })]).pass).toBe(pass);
  });
  it("fails when the count is missing", () => {
    const r = check(companySize, [account({ employee_count: null })]);
    expect(r.pass).toBe(false);
    expect(r.reason).toContain("missing");
  });
});

describe("2. signal freshness", () => {
  it.each([[0, true], [14, true], [15, false]])("a signal %i days old passes: %s", (days, pass) => {
    expect(check(signalFreshness, [account({ intent_signal_date: daysAgo(days) })]).pass).toBe(pass);
  });
  it("fails with no signal, no date, or a future date", () => {
    expect(check(signalFreshness, [account({ intent_signal: "none", intent_signal_date: null })]).pass).toBe(false);
    expect(check(signalFreshness, [account({ intent_signal_date: null })]).pass).toBe(false);
    expect(check(signalFreshness, [account({ intent_signal_date: daysAgo(-1) })]).pass).toBe(false);
  });
});

describe("3. industry", () => {
  it("passes only industries on the allow list", () => {
    expect(check(industryAllowed, [account({ industry: "fintech" })]).pass).toBe(true);
    expect(check(industryAllowed, [account({ industry: "retail" })]).pass).toBe(false);
    expect(check(industryAllowed, [account({ industry: null })]).pass).toBe(false);
  });
});

describe("4. existing customer", () => {
  it("blocks customers", () => {
    expect(check(existingCustomer, [account({ is_customer: true })]).pass).toBe(false);
    expect(check(existingCustomer, [account()]).pass).toBe(true);
  });
  it("lets them through when off, but the trace still says so", () => {
    const r = check(existingCustomer, [account({ is_customer: true })], config({ exclude_customers: false }));
    expect(r).toMatchObject({ pass: true, enabled: false, problem: true });
    expect(r.reason).toContain("existing customer");
  });
});

describe("5. parent/child", () => {
  const parent = account({ id: "p", name: "Parent Co" });
  const child = account({ id: "c", name: "Child Co", parent_account_id: "p" });
  const grandchild = account({ id: "g", name: "Grandchild Co", parent_account_id: "c" });

  it("blocks the child of a customer and names the parent", () => {
    const r = check(parentChild, [child, { ...parent, is_customer: true }]);
    expect(r.pass).toBe(false);
    expect(r.reason).toContain("parent account Parent Co (p)");
  });
  it("blocks the parent of a customer and names the child", () => {
    const r = check(parentChild, [parent, { ...child, is_customer: true }]);
    expect(r.pass).toBe(false);
    expect(r.reason).toContain("child account Child Co (c)");
  });
  it("looks more than one level up and down", () => {
    expect(check(parentChild, [grandchild, child, { ...parent, is_customer: true }]).pass).toBe(false);
    expect(check(parentChild, [parent, child, { ...grandchild, is_customer: true }]).pass).toBe(false);
  });
  it("passes a family with no customers", () => {
    expect(check(parentChild, [child, parent, grandchild]).pass).toBe(true);
  });
  it("does not check siblings", () => {
    const sibling = account({ id: "s", parent_account_id: "p", is_customer: true });
    expect(check(parentChild, [child, parent, sibling]).pass).toBe(true);
  });
  it("passes but says so when the parent is not in the data", () => {
    const r = check(parentChild, [child]);
    expect(r.pass).toBe(true);
    expect(r.reason).toContain("not in the data");
  });
  it("does not hang when parent ids form a loop", () => {
    const a = account({ id: "a", parent_account_id: "b" });
    const b = account({ id: "b", parent_account_id: "a" });
    expect(check(parentChild, [a, b]).pass).toBe(true);
  });
});

describe("6. duplicates", () => {
  it("normalises domains", () => {
    for (const d of ["acme-tools.example", "www.acmetools.example", "HTTPS://www.Acme-Tools.example/about?x=1", "acmetools.example:443"]) {
      expect(normaliseDomain(d)).toBe("acmetools.example");
    }
    expect(normaliseDomain(null)).toBeNull();
  });
  it("normalises names", () => {
    expect(normaliseName("Acme Tools, Inc.")).toBe("acme tools");
    expect(normaliseName("ACME  tools LLC")).toBe("acme tools");
    expect(normaliseName("Co")).toBe("co");
  });
  it("matches on domain and keeps the most recently active record", () => {
    const a = account({ domain: "acme-tools.example", last_activity_date: daysAgo(50) });
    const b = account({ domain: "www.acmetools.example", last_activity_date: daysAgo(2) });
    const blocked = check(duplicateRecord, [a, b]);
    expect(blocked.pass).toBe(false);
    expect(blocked.reason).toContain(b.id);
    expect(check(duplicateRecord, [b, a]).pass).toBe(true);
  });
  it("matches on name when the domains differ", () => {
    const a = account({ name: "Acme Tools", last_activity_date: daysAgo(1) });
    const b = account({ name: "Acme Tools Ltd", last_activity_date: daysAgo(9) });
    expect(check(duplicateRecord, [b, a]).pass).toBe(false);
  });
  it("blocks an unmarked copy of a customer even if the copy is newer", () => {
    const customer = account({ name: "Acme Tools", is_customer: true, last_activity_date: daysAgo(100) });
    const copy = account({ name: "Acme Tools LLC", last_activity_date: daysAgo(1) });
    const r = check(duplicateRecord, [copy, customer]);
    expect(r.pass).toBe(false);
    expect(r.reason).toContain("which is a customer");
  });
  it("does not treat missing domains, or a parent and child sharing a domain, as duplicates", () => {
    expect(check(duplicateRecord, [account({ domain: null }), account({ domain: null })]).pass).toBe(true);
    const parent = account({ domain: "shared.example" });
    const child = account({ domain: "shared.example", parent_account_id: parent.id });
    expect(check(duplicateRecord, [child, parent]).pass).toBe(true);
    expect(check(duplicateRecord, [parent, child]).pass).toBe(true);
  });
});

describe("7. stale contact", () => {
  it.each([[89, true], [90, true], [91, false]])("a title %i days old passes: %s", (days, pass) => {
    expect(check(staleContact, [account({ contact_title_updated_date: daysAgo(days) })]).pass).toBe(pass);
  });
  it("fails when the date is missing", () => {
    expect(check(staleContact, [account({ contact_title_updated_date: null })]).pass).toBe(false);
  });
  it("passes when off", () => {
    const off = config({ stale_contact: { enabled: false, max_age_days: 90 } });
    expect(check(staleContact, [account({ contact_title_updated_date: daysAgo(400) })], off).pass).toBe(true);
  });
});

describe("8. existing owner", () => {
  it("blocks owned accounts unless reassigning is allowed", () => {
    const owned = account({ owner_rep_id: "rep_1" });
    expect(check(existingOwner, [owned]).pass).toBe(false);
    expect(check(existingOwner, [owned], config({ allow_reassign_owned: true })).pass).toBe(true);
    expect(check(existingOwner, [account()]).pass).toBe(true);
  });
});

describe("9. required fields", () => {
  it("lists every missing field", () => {
    const r = check(requiredFields, [account({ domain: null, contact_name: "" })]);
    expect(r.pass).toBe(false);
    expect(r.reason).toBe("Missing: domain, contact name.");
  });
  it("does not treat zero as missing", () => {
    expect(check(requiredFields, [account({ employee_count: 0 })]).pass).toBe(true);
  });
});
