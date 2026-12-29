import { describe, expect, it } from "vitest";
import { route } from "../src/routing.ts";
import type { Account, PlayConfig, Rep } from "../src/types.ts";
import { account, config, daysAgo, rep, TODAY } from "./helpers.ts";

const run = (passing: Account[], reps: Rep[], all = passing, cfg: PlayConfig = config()) =>
  route(passing, all, reps, cfg, TODAY);

describe("routing", () => {
  it("matches region and segment, with the cut-off counted as enterprise", () => {
    const mid = account({ employee_count: 999 });
    const ent = account({ employee_count: 1000 });
    const reps = [rep({ id: "mid" }), rep({ id: "ent", segment: "enterprise" }), rep({ id: "emea", region: "EMEA" })];
    const r = run([mid, ent], reps);
    expect(r.assignments.get(mid.id)!.rep_id).toBe("mid");
    expect(r.assignments.get(ent.id)!.rep_id).toBe("ent");
  });

  it("leaves an account unrouted when no rep covers it", () => {
    const a = account({ region: "APAC" });
    const r = run([a], [rep()]);
    expect(r.unrouted).toEqual([a.id]);
    expect(r.assignments.get(a.id)!.reason).toContain("No rep covers APAC");
    expect(r.loads[0].overloaded).toBe(false);
  });

  it("stops at capacity, keeps the strongest signals, and reports the overflow", () => {
    const weak = account({ intent_signal: "hiring_data_role", intent_signal_date: daysAgo(0) });
    const older = account({ intent_signal: "trial", intent_signal_date: daysAgo(9) });
    const newer = account({ intent_signal: "trial", intent_signal_date: daysAgo(1) });
    const r = run([weak, older, newer], [rep({ capacity: 2 })]);
    expect(r.unrouted).toEqual([weak.id]);
    expect(r.loads[0]).toMatchObject({ routed: 2, total: 2, turned_away: 1, over_capacity: false, overloaded: true });
  });

  it("does not warn when a rep is exactly full and nobody was turned away", () => {
    expect(run([account()], [rep({ capacity: 1 })]).loads[0].overloaded).toBe(false);
  });

  it("spills over to a second rep on the same patch", () => {
    const reps = [rep({ id: "r1", capacity: 1 }), rep({ id: "r2", capacity: 1 })];
    // Both ids are even, so both start at r1.
    const first = account({ id: "x_2", intent_signal_date: daysAgo(1) });
    const second = account({ id: "x_4", intent_signal_date: daysAgo(2) });
    const r = run([second, first], reps);
    expect(r.assignments.get("x_2")!.rep_id).toBe("r1");
    expect(r.assignments.get("x_4")!.rep_id).toBe("r2");
    expect(r.assignments.get("x_4")!.reason).toContain("already full");
  });

  it("counts accounts a rep already owns, and flags a rep who starts over capacity", () => {
    const owned = [account({ owner_rep_id: "r1" }), account({ owner_rep_id: "r1" })];
    const a = account();
    const r = run([a], [rep({ capacity: 1 })], [a, ...owned]);
    expect(r.unrouted).toEqual([a.id]);
    expect(r.loads[0]).toMatchObject({ owned_before: 2, total: 2, over_capacity: true, overloaded: true });
  });

  it("moves workload from the old owner when an owned account is reassigned", () => {
    const a = account({ owner_rep_id: "old" });
    const r = run([a], [rep({ id: "old", region: "EMEA" }), rep({ id: "new" })]);
    expect(r.loads.map((l) => [l.rep_id, l.total])).toEqual([["old", 0], ["new", 1]]);
  });

  it("does not double count an account that stays with its owner", () => {
    const a = account({ owner_rep_id: "r1" });
    const r = run([a], [rep({ capacity: 1 })]);
    expect(r.loads[0]).toMatchObject({ routed: 1, total: 1, overloaded: false });
  });
});
