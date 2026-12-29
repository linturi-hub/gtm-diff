import { describe, expect, it } from "vitest";
import { diffPlays } from "../src/diff.ts";
import { buildReport, changedRules } from "../src/report.ts";
import * as sample from "../src/sample.ts";
import type { Account, PlayConfig, Region, Rep } from "../src/types.ts";
import { account, config, daysAgo, rep, TODAY } from "./helpers.ts";

function report(accounts: Account[], reps: Rep[], v1: PlayConfig, v2: PlayConfig): string {
  return buildReport(diffPlays(accounts, reps, TODAY, v1, v2), accounts, reps, v1, v2);
}
const sampleReport = (v2: PlayConfig) => report(sample.accounts, sample.reps, sample.v1, v2);
const min = (n: number) => config({ company_size: { min: n, max: 5000 } });
const times = (n: number, fields: Partial<Account>) => Array.from({ length: n }, () => account(fields));
const ENDING = "Based on made-up sample accounts.";

describe("change report", () => {
  it("normal case: one rule changed on a small list", () => {
    const accounts = [
      ...times(9, { employee_count: 500, region: "NA" }),
      ...times(1, { employee_count: 220, region: "EMEA" }),
      ...times(2, { employee_count: 100, region: "NA" }),
    ];
    const reps = [rep({ id: "r1", name: "Rep One" }), rep({ id: "r2", name: "Rep Two", region: "EMEA" })];
    expect(report(accounts, reps, min(200), min(250))).toBe(
      "v2 changes one rule: minimum employees from 200 to 250. " +
      "Out of 12 accounts, 1 was dropped, 0 were added, and 11 stayed the same. " +
      "The one account dropped is in the EMEA region, which holds 1 of all 12 accounts. " +
      "The account count changes by more than 20 percent for Rep Two (1 to 0), so this rep's load should be checked before launch. " +
      "The change narrows the list from 10 to 9 accounts, and the one dropped account fails a changed rule, so it is the kind the change was meant to remove. " +
      ENDING,
    );
  });

  it("the committed v1 and v2, with several rules changed", () => {
    expect(sampleReport(sample.v2)).toMatchInlineSnapshot(`"v2 changes 2 rules: minimum employees from 200 to 100 and signal window from 14 to 30 days. Out of 200 accounts, 2 were dropped, 14 were added, 2 moved to another rep, and 182 stayed the same. 12 of the 16 accounts dropped or added are in the mid-market segment, which holds 130 of all 200 accounts. The account count changes by more than 20 percent for Theo Valcourt (10 to 16), Noor Castellane (8 to 10), and Owen Takemori (6 to 8), so their load should be checked before launch. The change widens the list from 33 to 45 accounts, but both dropped accounts were removed by routing, not by a rule: the reps for their region and segment were already full when their turn came. Based on made-up sample accounts."`);
  });

  it("no rules changed", () => {
    expect(sampleReport(sample.v1)).toBe(
      "No rules differ between v1 and v2. " +
      "No accounts were dropped or added, and all 200 accounts stayed the same. " +
      "No rep's account count changes by more than 20 percent. " +
      "The two versions give the same list of 33 accounts. " + ENDING,
    );
  });

  it("a rule changed but no accounts did", () => {
    expect(report(times(5, {}), [rep()], min(200), min(300))).toBe(
      "v2 changes one rule: minimum employees from 200 to 300. " +
      "No accounts were dropped or added, and all 5 accounts stayed the same. " +
      "No rep's account count changes by more than 20 percent. " +
      "The change neither narrows nor widens the list, which stays at 5 accounts. " + ENDING,
    );
  });

  it("names every kind of rule with its old and new value", () => {
    const v2 = config({
      company_size: { min: 150, max: 6000 },
      signal_freshness: { max_age_days: 21 },
      stale_contact: { enabled: false, max_age_days: 60 },
      routing: { enterprise_min_employees: 1500 },
      industry: { allow: ["software", "fintech", "healthcare", "retail", "education"] },
      exclude_customers: false, check_parent_child: false, check_duplicates: false, allow_reassign_owned: true,
      required_fields: { enabled: false, fields: ["domain"] },
    });
    expect(changedRules(config(), v2)).toEqual([
      "minimum employees from 200 to 150",
      "maximum employees from 5,000 to 6,000",
      "signal window from 14 to 21 days",
      "contact title age limit from 90 to 60 days",
      "enterprise cut-off from 1,000 to 1,500 employees",
      "allowed industries from 4 to 5 (added retail and education; removed logistics)",
      "exclude customers from on to off",
      "check parent and child from on to off",
      "block duplicates from on to off",
      "block stale contacts from on to off",
      "require key fields from on to off",
      "required fields from 6 to 1 (removed industry, employee count, region, contact name, and contact title)",
      "reassign owned accounts from off to on",
    ]);
  });

  it("ignores the order industries are listed in", () => {
    expect(changedRules(config(), config({ industry: { allow: [...sample.v1.industry.allow].reverse() } }))).toEqual([]);
  });

  it("flags a rep only when the change is more than 20 percent", () => {
    // Ten accounts today. Two more is exactly 20 percent, three more is over.
    const base = times(10, { employee_count: 500 });
    const big = [rep({ name: "Rep One", capacity: 50 })];
    const exactly = report([...base, ...times(2, { employee_count: 150 })], big, min(200), min(100));
    expect(exactly).toContain("No rep's account count changes by more than 20 percent.");
    const over = report([...base, ...times(3, { employee_count: 150 })], big, min(200), min(100));
    expect(over).toContain("more than 20 percent for Rep One (10 to 13), so this rep's load should be checked before launch.");
  });

  it("flags a rep who starts from zero, and names several reps in one sentence", () => {
    const accounts = [...times(1, { employee_count: 150 }), ...times(1, { employee_count: 150, region: "EMEA" })];
    const reps = [rep({ name: "Rep One" }), rep({ id: "r2", name: "Rep Two", region: "EMEA" })];
    expect(report(accounts, reps, min(200), min(100))).toContain("Rep One (0 to 1) and Rep Two (0 to 1), so their load should be checked");
  });

  it("says a spread-out change is spread out", () => {
    const regions: Region[] = ["NA", "EMEA", "APAC"];
    const industries = ["software", "fintech", "healthcare"];
    const accounts = regions.flatMap((region) => industries.flatMap((industry) => [
      account({ region, industry, employee_count: 300 }),
      account({ region, industry, employee_count: 150 }),
    ]));
    const reps = regions.map((region) => rep({ id: region, name: region, region }));
    // Every company here is mid-market, so split the segments to leave no group in front.
    const v1 = config({ company_size: { min: 200, max: 5000 }, routing: { enterprise_min_employees: 151 } });
    const mixed = accounts.map((a, i) => (a.employee_count === 150 && i % 4 === 1 ? { ...a, employee_count: 160 } : a));
    const text = report(mixed, [...reps, ...regions.map((region) => rep({ id: `${region}e`, name: `${region}e`, region, segment: "enterprise" }))],
      v1, { ...v1, company_size: { min: 100, max: 5000 } });
    expect(text).toContain("Out of 18 accounts, 0 were dropped, 9 were added, and 9 stayed the same.");
    expect(text).toContain("The change is spread fairly evenly, and no region, segment or industry clearly stands out.");
  });

  it("names the group when every affected account is in one group", () => {
    const text = report([...times(3, {}), ...times(2, { employee_count: 150 })], [rep()], min(200), min(100));
    expect(text).toContain("Both accounts added are in the NA region, which holds 5 of all 5 accounts.");
  });

  it("names a group at two thirds of the affected accounts, and not below", () => {
    const industries = ["software", "fintech", "healthcare", "logistics"];
    const reps = (["NA", "EMEA"] as const).flatMap((region) => (["mid_market", "enterprise"] as const).map((segment) => rep({ id: region + segment, region, segment })));
    // Alternate segment and industry so that only region can stand out.
    const run = (na: number, emea: number) => {
      const accounts = Array.from({ length: na + emea }, (_, i) => account({
        region: i < na ? "NA" : "EMEA",
        industry: industries[i % 4],
        employee_count: i % 2 ? 1200 : 300,
        intent_signal_date: daysAgo(20),
      }));
      return report(accounts, reps, config(), config({ signal_freshness: { max_age_days: 30 } }));
    };
    expect(run(4, 2)).toContain("4 of the 6 accounts added are in the NA region, which holds 4 of all 6 accounts.");
    expect(run(5, 3)).toContain("The change is spread fairly evenly");
  });

  describe("why accounts were dropped", () => {
    const wider = { signal_freshness: { max_age_days: 30 } };
    // One free place: the older trial outranks the pricing visit once the window widens.
    const trial = account({ intent_signal_date: daysAgo(20) });
    const pricing = account({ intent_signal: "pricing_page" });

    it("full reps", () => {
      expect(report([trial, pricing], [rep({ capacity: 1 })], config(), config(wider))).toContain(
        "The list stays at 1 account, but the one dropped account was removed by routing, not by a rule: the reps for its region and segment were already full when its turn came.",
      );
    });

    it("no rep for the region and segment", () => {
      const cutoff = config({ routing: { enterprise_min_employees: 400 } });
      expect(report(times(2, {}), [rep()], config(), cutoff)).toContain(
        "The change narrows the list from 2 to 0 accounts, but both dropped accounts were removed by routing, not by a rule: no rep covers their region and segment.",
      );
    });

    it("a mix of a rule and full reps", () => {
      const retired = account({ region: "EMEA", industry: "logistics" });
      const v2 = config({ ...wider, industry: { allow: ["software"] } });
      expect(report([trial, pricing, retired], [rep({ capacity: 1 }), rep({ id: "r2", region: "EMEA" })], config(), v2)).toContain(
        "the 2 dropped accounts left for different reasons: 1 for failing a changed rule and 1 because the matching reps were already full.",
      );
    });

    it("the two accounts dropped by the committed v2 pass every rule and have no rep because theirs are full", () => {
      const removed = diffPlays(sample.accounts, sample.reps, sample.today, sample.v1, sample.v2).accounts.filter((d) => d.change === "removed");
      expect(removed.map((d) => d.account_id)).toEqual(["acc_060", "acc_080"]);
      for (const d of removed) {
        expect(d.after.trace.every((r) => r.pass)).toBe(true);
        expect(d.after.status).toBe("unrouted");
        expect(d.after.routing_reason).toContain("already full");
      }
    });
  });

  it("has four to six sentences and the fixed ending for a range of settings", () => {
    for (const minimum of [0, 150, 200, 400, 6000]) {
      for (const days of [1, 14, 30, 90]) {
        const text = sampleReport({ ...sample.v2, company_size: { min: minimum, max: 5000 }, signal_freshness: { max_age_days: days } });
        const sentences = text.match(/\.(?= |$)/g)!.length;
        expect(sentences).toBeGreaterThanOrEqual(4);
        expect(sentences).toBeLessThanOrEqual(6);
        expect(text.endsWith(ENDING)).toBe(true);
        expect(text).not.toMatch(/NaN|undefined|null|rep_\d/);
      }
    }
  });
});
