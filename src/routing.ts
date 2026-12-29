// Hands accounts that passed the rules to reps, without going over capacity.
import { daysSince } from "./rules.ts";
import type { Account, IntentSignal, PlayConfig, Rep, Segment } from "./types.ts";

export interface Assignment {
  account_id: string;
  rep_id: string | null;
  reason: string;
}

export interface RepLoad {
  rep_id: string;
  capacity: number;
  /** Accounts the rep owned before the play ran. */
  owned_before: number;
  /** Accounts the play gave to this rep. */
  routed: number;
  /** Owned plus routed, minus anything reassigned away. */
  total: number;
  /** Passing accounts in this rep's region and segment that no rep had room for. */
  turned_away: number;
  over_capacity: boolean;
  /** Over capacity, or full with accounts turned away. */
  overloaded: boolean;
}

export interface RoutingResult {
  assignments: Map<string, Assignment>;
  loads: RepLoad[];
  unrouted: string[];
}

const SIGNAL_RANK: Record<IntentSignal, number> = { trial: 0, pricing_page: 1, hiring_data_role: 2, none: 3 };

export function segmentOf(account: Account, config: PlayConfig): Segment | null {
  if (account.employee_count === null) return null;
  return account.employee_count >= config.routing.enterprise_min_employees ? "enterprise" : "mid_market";
}

/** Strongest signal first, then newest signal, then id. Decides who gets a place when reps fill up. */
export function byPriority(today: string) {
  const age = (a: Account) => (a.intent_signal_date ? daysSince(a.intent_signal_date, today) : Infinity);
  return (a: Account, b: Account): number => {
    const rank = SIGNAL_RANK[a.intent_signal] - SIGNAL_RANK[b.intent_signal];
    if (rank !== 0) return rank;
    const ageA = age(a);
    const ageB = age(b);
    if (ageA !== ageB) return ageA < ageB ? -1 : 1;
    return a.id.localeCompare(b.id);
  };
}

/** Fixed starting point in a list of reps, so adding one account does not reshuffle the rest. */
function homeIndex(accountId: string, count: number): number {
  return Number(accountId.replace(/\D/g, "")) % count;
}

export function route(
  passing: Account[],
  allAccounts: Account[],
  reps: Rep[],
  config: PlayConfig,
  today: string,
): RoutingResult {
  const loads = new Map<string, RepLoad>(
    reps.map((r) => {
      const owned = allAccounts.filter((a) => a.owner_rep_id === r.id).length;
      return [r.id, {
        rep_id: r.id, capacity: r.capacity, owned_before: owned, routed: 0, total: owned,
        turned_away: 0, over_capacity: false, overloaded: false,
      }];
    }),
  );
  const assignments = new Map<string, Assignment>();
  const unrouted: string[] = [];

  for (const account of [...passing].sort(byPriority(today))) {
    const segment = segmentOf(account, config);
    const matching = reps.filter((r) => r.region === account.region && r.segment === segment);
    const patch = `${account.region ?? "no region"}, ${segment?.replace("_", "-") ?? "no segment"}`;

    if (matching.length === 0) {
      assignments.set(account.id, { account_id: account.id, rep_id: null, reason: `No rep covers ${patch}.` });
      unrouted.push(account.id);
      continue;
    }

    const start = homeIndex(account.id, matching.length);
    const order = matching.map((_, i) => matching[(start + i) % matching.length]);
    // An owned account already counts towards its owner, so the owner always has room for it.
    const hasRoom = (r: Rep) => r.id === account.owner_rep_id || loads.get(r.id)!.total < r.capacity;
    const rep = order.find(hasRoom);

    if (!rep) {
      for (const r of matching) loads.get(r.id)!.turned_away++;
      const names = matching.map((r) => r.name).join(" and ");
      assignments.set(account.id, {
        account_id: account.id,
        rep_id: null,
        reason: `${names} (${patch}) ${matching.length === 1 ? "is" : "are"} already full with owned accounts and higher-priority signals.`,
      });
      unrouted.push(account.id);
      continue;
    }

    const load = loads.get(rep.id)!;
    load.routed++;
    if (rep.id !== account.owner_rep_id) {
      load.total++;
      const previous = account.owner_rep_id ? loads.get(account.owner_rep_id) : undefined;
      if (previous) previous.total--;
    }
    const skipped = order.slice(0, order.indexOf(rep)).map((r) => r.name).join(" and ");
    assignments.set(account.id, {
      account_id: account.id,
      rep_id: rep.id,
      reason: skipped
        ? `${rep.name} covers ${patch}. ${skipped} would have been first choice but was already full.`
        : `${rep.name} covers ${patch} and has room.`,
    });
  }

  for (const load of loads.values()) {
    load.over_capacity = load.total > load.capacity;
    load.overloaded = load.over_capacity || load.turned_away > 0;
  }
  return { assignments, loads: [...loads.values()], unrouted };
}
