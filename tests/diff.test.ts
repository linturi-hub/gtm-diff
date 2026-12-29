import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { diffPlays } from "../src/diff.ts";
import { buildExport } from "../src/export.ts";
import { accounts, reps, today, v1, v2 } from "../src/sample.ts";
import type { PlayConfig } from "../src/types.ts";
import { account, config, daysAgo, rep, TODAY } from "./helpers.ts";

const sampleDiff = (after: PlayConfig = v2) => diffPlays(accounts, reps, today, v1, after);

describe("diff", () => {
  it("reports added, removed, moved and unchanged", () => {
    // Widening the window lets in a trial signal that outranks the others for r1's single place.
    const oldTrial = account({ id: "x_2", intent_signal_date: daysAgo(20) });
    const pricing = account({ id: "x_4", intent_signal: "pricing_page" });
    const hiring = account({ id: "x_3", intent_signal: "hiring_data_role" });
    const retail = account({ id: "x_6", industry: "retail" });
    const twoReps = [rep({ id: "r1", capacity: 1 }), rep({ id: "r2", capacity: 1 })];
    const d = diffPlays([oldTrial, pricing, hiring, retail], twoReps, TODAY, config(), config({ signal_freshness: { max_age_days: 30 } }));
    expect(d.accounts.map((a) => [a.account_id, a.change])).toEqual([
      ["x_2", "added"], ["x_4", "moved"], ["x_3", "removed"], ["x_6", "unchanged"],
    ]);
    expect(d.counts).toEqual({ added: 1, removed: 1, moved: 1, unchanged: 1 });
    expect(d.accounts[0].why).toContain("20 days ago");
    expect(d.accounts[2].why).toContain("lost its place");
  });

  it("finds no changes when both versions are the same", () => {
    expect(sampleDiff(v1).counts).toEqual({ added: 0, removed: 0, moved: 0, unchanged: accounts.length });
  });

  it("gives every account a full trace under both versions", () => {
    for (const row of sampleDiff().accounts) {
      expect(row.before.trace).toHaveLength(9);
      expect(row.after.trace).toHaveLength(9);
      expect(row.why).not.toBe("");
    }
  });

  it("contacts no customers in the committed v1 and v2", () => {
    const d = sampleDiff();
    expect(d.before.customers_contacted_ids).toEqual([]);
    expect(d.after.customers_contacted_ids).toEqual([]);
  });

  it("reports customers that would be contacted once the checks are off", () => {
    const off = sampleDiff({ ...v2, exclude_customers: false, check_parent_child: false, check_duplicates: false, allow_reassign_owned: true });
    // A customer, the subsidiary of one, and an unmarked copy of one.
    expect(off.after.customers_contacted_ids).toEqual(expect.arrayContaining(["acc_001", "acc_002", "acc_009"]));
  });

  it("never takes a rep past capacity through routing", () => {
    const d = sampleDiff({ ...v2, company_size: { min: 0, max: 20000 }, signal_freshness: { max_age_days: 90 } });
    for (const l of d.after.loads) expect(l.total).toBeLessThanOrEqual(Math.max(l.capacity, l.owned_before));
  });
});

describe("sample data", () => {
  it("has the expected shape", () => {
    expect(accounts).toHaveLength(200);
    expect(new Set(accounts.map((a) => a.id)).size).toBe(200);
    expect(reps).toHaveLength(8);
    const repIds = new Set(reps.map((r) => r.id));
    expect(accounts.every((a) => a.owner_rep_id === null || repIds.has(a.owner_rep_id))).toBe(true);
  });

  it.each([
    ["acc_012", "routed", "routed"], ["acc_013", "blocked", "routed"], ["acc_014", "blocked", "routed"], ["acc_015", "blocked", "blocked"],
    ["acc_016", "routed", "routed"], ["acc_017", "blocked", "blocked"], ["acc_022", "routed", "routed"], ["acc_023", "blocked", "blocked"],
    ["acc_002", "blocked", "blocked"], ["acc_004", "blocked", "blocked"], ["acc_009", "blocked", "blocked"], ["acc_035", "blocked", "blocked"],
  ])("messy case %s is %s in v1 and %s in v2", (id, before, after) => {
    const row = sampleDiff().accounts.find((a) => a.account_id === id)!;
    expect([row.before.status, row.after.status]).toEqual([before, after]);
  });
});

describe("regression against expected/results.json", () => {
  const expected = JSON.parse(readFileSync(new URL("../expected/results.json", import.meta.url), "utf8"));
  const actual = JSON.parse(JSON.stringify(buildExport()));

  it("v1 has not changed", () => {
    expect(actual.rules.v1).toEqual(expected.rules.v1);
    expect(actual.results.v1).toEqual(expected.results.v1);
  });
  it("v2 and the diff have not changed", () => {
    expect(actual).toEqual(expected);
  });
});
