"use strict";
(() => {
  // src/rules.ts
  var RULE_LABELS = {
    company_size: "Company size",
    signal_freshness: "Signal freshness",
    industry: "Industry",
    existing_customer: "Existing customer",
    parent_child: "Parent or child is a customer",
    duplicate: "Duplicate record",
    stale_contact: "Stale contact",
    existing_owner: "Existing owner",
    required_fields: "Required fields"
  };
  var SIGNAL_LABELS = {
    none: "No signal",
    pricing_page: "Pricing page visit",
    trial: "Trial",
    hiring_data_role: "Hiring for a data role"
  };
  function result(rule, pass, reason) {
    return { rule, label: RULE_LABELS[rule], pass, reason, enabled: true, problem: !pass };
  }
  function withToggle(enabled, r) {
    if (enabled) return r;
    const reason = r.problem ? `Check is off, so this was let through: ${r.reason}` : `Check is off. ${r.reason}`;
    return { ...r, pass: true, enabled: false, reason };
  }
  var plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  function daysSince(date, today2) {
    return Math.round((Date.parse(today2) - Date.parse(date)) / 864e5);
  }
  function normaliseDomain(domain) {
    if (!domain) return null;
    const host = domain.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#:].*$/, "").replace(/^www\./, "");
    return host.replace(/-/g, "") || null;
  }
  var LEGAL_SUFFIXES = /* @__PURE__ */ new Set(["inc", "llc", "ltd", "limited", "corp", "corporation", "co", "gmbh", "plc"]);
  function normaliseName(name) {
    const words2 = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ");
    while (words2.length > 1 && LEGAL_SUFFIXES.has(words2[words2.length - 1])) words2.pop();
    return words2.join(" ");
  }
  function groupBy(accounts2, keyOf) {
    const groups = /* @__PURE__ */ new Map();
    for (const a of accounts2) {
      const key = keyOf(a);
      if (!key) continue;
      const group = groups.get(key);
      if (group) group.push(a);
      else groups.set(key, [a]);
    }
    return groups;
  }
  function buildContext(accounts2, today2) {
    return {
      today: today2,
      accounts: accounts2,
      byId: new Map(accounts2.map((a) => [a.id, a])),
      childrenOf: groupBy(accounts2, (a) => a.parent_account_id),
      byDomainKey: groupBy(accounts2, (a) => normaliseDomain(a.domain)),
      byNameKey: groupBy(accounts2, (a) => normaliseName(a.name))
    };
  }
  var companySize = (account, config) => {
    const { min, max } = config.company_size;
    const n = account.employee_count;
    if (n === null) return result("company_size", false, "Employee count is missing, so size cannot be checked.");
    if (n < min) return result("company_size", false, `${plural(n, "employee")} is below the minimum of ${min}.`);
    if (n > max) return result("company_size", false, `${plural(n, "employee")} is above the maximum of ${max}.`);
    return result("company_size", true, `${plural(n, "employee")} is within ${min} to ${max}.`);
  };
  var signalFreshness = (account, config, ctx) => {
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
  var industryAllowed = (account, config) => {
    if (!account.industry) return result("industry", false, "Industry is missing.");
    const ok = config.industry.allow.includes(account.industry);
    return result("industry", ok, `Industry "${account.industry}" is ${ok ? "" : "not "}on the allow list.`);
  };
  var existingCustomer = (account, config) => withToggle(
    config.exclude_customers,
    result(
      "existing_customer",
      !account.is_customer,
      account.is_customer ? "This account is an existing customer." : "Not an existing customer."
    )
  );
  function relatives(account, ctx) {
    const seen = /* @__PURE__ */ new Set([account.id]);
    const found = [];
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
  var parentChild = (account, config, ctx) => {
    const family = relatives(account, ctx);
    const customer = family.find((f) => f.account.is_customer);
    const danglingParent = account.parent_account_id !== null && !ctx.byId.has(account.parent_account_id);
    let reason;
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
  function duplicatesOf(account, ctx) {
    const domainKey = normaliseDomain(account.domain);
    const matches = /* @__PURE__ */ new Set([
      ...domainKey ? ctx.byDomainKey.get(domainKey) ?? [] : [],
      ...ctx.byNameKey.get(normaliseName(account.name)) ?? []
    ]);
    return [...matches].filter(
      (other) => other.id !== account.id && other.parent_account_id !== account.id && account.parent_account_id !== other.id
    );
  }
  function compareForKeeping(a, b) {
    return Number(b.is_customer) - Number(a.is_customer) || Number(b.owner_rep_id !== null) - Number(a.owner_rep_id !== null) || (b.last_activity_date ?? "").localeCompare(a.last_activity_date ?? "") || a.id.localeCompare(b.id);
  }
  var duplicateRecord = (account, config, ctx) => {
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
  var staleContact = (account, config, ctx) => {
    const { enabled, max_age_days: limit } = config.stale_contact;
    const check = () => {
      if (!account.contact_title_updated_date) {
        return result("stale_contact", false, "There is no record of when the contact's title was last checked.");
      }
      const age = daysSince(account.contact_title_updated_date, ctx.today);
      return age > limit ? result("stale_contact", false, `Contact title was last updated ${plural(age, "day")} ago, over the ${limit}-day limit.`) : result("stale_contact", true, `Contact title was last updated ${plural(age, "day")} ago, within the ${limit}-day limit.`);
    };
    return withToggle(enabled, check());
  };
  var existingOwner = (account, config) => {
    if (!account.owner_rep_id) return result("existing_owner", true, "No current owner.");
    return config.allow_reassign_owned ? result("existing_owner", true, `Owned by ${account.owner_rep_id}, but reassigning owned accounts is allowed.`) : result("existing_owner", false, `Already owned by ${account.owner_rep_id}, and owned accounts are not reassigned.`);
  };
  var requiredFields = (account, config) => {
    const missing = config.required_fields.fields.filter((f) => account[f] === null || account[f] === "");
    const names = missing.map((f) => f.replace(/_/g, " ")).join(", ");
    return withToggle(
      config.required_fields.enabled,
      result("required_fields", missing.length === 0, missing.length ? `Missing: ${names}.` : "All required fields are filled in.")
    );
  };
  var RULES = [
    companySize,
    signalFreshness,
    industryAllowed,
    existingCustomer,
    parentChild,
    duplicateRecord,
    staleContact,
    existingOwner,
    requiredFields
  ];
  function evaluate(account, config, ctx) {
    return RULES.map((rule) => rule(account, config, ctx));
  }

  // src/routing.ts
  var SIGNAL_RANK = { trial: 0, pricing_page: 1, hiring_data_role: 2, none: 3 };
  function segmentOf(account, config) {
    if (account.employee_count === null) return null;
    return account.employee_count >= config.routing.enterprise_min_employees ? "enterprise" : "mid_market";
  }
  function byPriority(today2) {
    const age = (a) => a.intent_signal_date ? daysSince(a.intent_signal_date, today2) : Infinity;
    return (a, b) => {
      const rank = SIGNAL_RANK[a.intent_signal] - SIGNAL_RANK[b.intent_signal];
      if (rank !== 0) return rank;
      const ageA = age(a);
      const ageB = age(b);
      if (ageA !== ageB) return ageA < ageB ? -1 : 1;
      return a.id.localeCompare(b.id);
    };
  }
  function homeIndex(accountId, count) {
    return Number(accountId.replace(/\D/g, "")) % count;
  }
  function route(passing, allAccounts, reps2, config, today2) {
    const loads = new Map(
      reps2.map((r) => {
        const owned = allAccounts.filter((a) => a.owner_rep_id === r.id).length;
        return [r.id, {
          rep_id: r.id,
          capacity: r.capacity,
          owned_before: owned,
          routed: 0,
          total: owned,
          turned_away: 0,
          over_capacity: false,
          overloaded: false
        }];
      })
    );
    const assignments = /* @__PURE__ */ new Map();
    const unrouted = [];
    for (const account of [...passing].sort(byPriority(today2))) {
      const segment = segmentOf(account, config);
      const matching = reps2.filter((r) => r.region === account.region && r.segment === segment);
      const patch = `${account.region ?? "no region"}, ${segment?.replace("_", "-") ?? "no segment"}`;
      if (matching.length === 0) {
        assignments.set(account.id, { account_id: account.id, rep_id: null, reason: `No rep covers ${patch}.` });
        unrouted.push(account.id);
        continue;
      }
      const start = homeIndex(account.id, matching.length);
      const order = matching.map((_, i) => matching[(start + i) % matching.length]);
      const hasRoom = (r) => r.id === account.owner_rep_id || loads.get(r.id).total < r.capacity;
      const rep = order.find(hasRoom);
      if (!rep) {
        for (const r of matching) loads.get(r.id).turned_away++;
        const names = matching.map((r) => r.name).join(" and ");
        assignments.set(account.id, {
          account_id: account.id,
          rep_id: null,
          reason: `${names} (${patch}) ${matching.length === 1 ? "is" : "are"} already full with owned accounts and higher-priority signals.`
        });
        unrouted.push(account.id);
        continue;
      }
      const load = loads.get(rep.id);
      load.routed++;
      if (rep.id !== account.owner_rep_id) {
        load.total++;
        const previous = account.owner_rep_id ? loads.get(account.owner_rep_id) : void 0;
        if (previous) previous.total--;
      }
      const skipped = order.slice(0, order.indexOf(rep)).map((r) => r.name).join(" and ");
      assignments.set(account.id, {
        account_id: account.id,
        rep_id: rep.id,
        reason: skipped ? `${rep.name} covers ${patch}. ${skipped} would have been first choice but was already full.` : `${rep.name} covers ${patch} and has room.`
      });
    }
    for (const load of loads.values()) {
      load.over_capacity = load.total > load.capacity;
      load.overloaded = load.over_capacity || load.turned_away > 0;
    }
    return { assignments, loads: [...loads.values()], unrouted };
  }

  // src/diff.ts
  var TARGETING = ["company_size", "signal_freshness", "industry"];
  function touchesCustomer(account, ctx) {
    return account.is_customer || relatives(account, ctx).some((r) => r.account.is_customer) || duplicatesOf(account, ctx).some((d) => d.is_customer);
  }
  function runPlay(ctx, reps2, config) {
    const traces = new Map(ctx.accounts.map((a) => [a.id, evaluate(a, config, ctx)]));
    const passing = ctx.accounts.filter((a) => traces.get(a.id).every((r) => r.pass));
    const routing = route(passing, ctx.accounts, reps2, config, ctx.today);
    const outcomes = /* @__PURE__ */ new Map();
    const customersContacted = [];
    const summary = {
      routed: 0,
      unrouted: 0,
      blocked: 0,
      customer_collisions_caught: 0,
      stale_blocked: 0,
      duplicates_blocked: 0,
      customers_contacted: 0
    };
    for (const account of ctx.accounts) {
      const trace = traces.get(account.id);
      const assignment = routing.assignments.get(account.id);
      const status = !assignment ? "blocked" : assignment.rep_id ? "routed" : "unrouted";
      outcomes.set(account.id, {
        account_id: account.id,
        status,
        rep_id: assignment?.rep_id ?? null,
        trace,
        routing_reason: assignment?.reason ?? null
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
  function classify(before, after) {
    if (before.status !== "routed" && after.status === "routed") return "added";
    if (before.status === "routed" && after.status !== "routed") return "removed";
    if (before.status === "routed" && before.rep_id !== after.rep_id) return "moved";
    return "unchanged";
  }
  var reasons = (trace) => trace.map((r) => r.reason).join(" ");
  function explain(change, before, after) {
    const failedBefore = before.trace.filter((r) => !r.pass);
    const failedAfter = after.trace.filter((r) => !r.pass);
    if (change === "added") {
      if (failedBefore.length === 0) return `Passed before but had no rep. Now routed: ${after.routing_reason}`;
      const nowPassing = after.trace.filter((r) => failedBefore.some((f) => f.rule === r.rule));
      return `Now passes: ${reasons(nowPassing)}`;
    }
    if (change === "removed") {
      return failedAfter.length > 0 ? `Now blocked: ${reasons(failedAfter)}` : `Still passes every rule but lost its place: ${after.routing_reason}`;
    }
    if (change === "moved") return `New rep: ${after.routing_reason}`;
    if (after.status === "routed") return "Same rep in both versions.";
    if (after.status === "unrouted") return `Passes every rule but has no rep: ${after.routing_reason}`;
    return `Blocked: ${reasons(failedAfter)}`;
  }
  function diffPlays(accounts2, reps2, today2, v12, v23) {
    const ctx = buildContext(accounts2, today2);
    const before = runPlay(ctx, reps2, v12);
    const after = runPlay(ctx, reps2, v23);
    const counts = { added: 0, removed: 0, moved: 0, unchanged: 0 };
    const rows = accounts2.map((account) => {
      const b = before.outcomes.get(account.id);
      const a = after.outcomes.get(account.id);
      const change = classify(b, a);
      counts[change]++;
      return { account_id: account.id, change, before: b, after: a, why: explain(change, b, a) };
    });
    return { before, after, accounts: rows, counts };
  }

  // src/report.ts
  var LOAD_CHANGE = 0.2;
  var num = (n) => n.toLocaleString("en-US");
  var accountsWord = (n) => `${num(n)} account${n === 1 ? "" : "s"}`;
  var wasWere = (n) => `${num(n)} ${n === 1 ? "was" : "were"}`;
  var words = (id) => id.replace(/_/g, " ");
  function list(items) {
    if (items.length < 2) return items.join("");
    if (items.length === 2) return items.join(" and ");
    return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
  }
  var every = (n) => n === 2 ? "both" : `all ${num(n)}`;
  function changedRules(v12, v23) {
    const changes = [];
    const number = (label, a, b, unit = "") => {
      if (a !== b) changes.push(`${label} from ${num(a)} to ${num(b)}${unit}`);
    };
    const toggle = (label, a, b) => {
      if (a !== b) changes.push(`${label} from ${a ? "on" : "off"} to ${b ? "on" : "off"}`);
    };
    const set = (label, a, b) => {
      const added = b.filter((x) => !a.includes(x)).map(words);
      const removed = a.filter((x) => !b.includes(x)).map(words);
      const details = [
        ...added.length ? [`added ${list(added)}`] : [],
        ...removed.length ? [`removed ${list(removed)}`] : []
      ];
      if (details.length) changes.push(`${label} from ${a.length} to ${b.length} (${details.join("; ")})`);
    };
    number("minimum employees", v12.company_size.min, v23.company_size.min);
    number("maximum employees", v12.company_size.max, v23.company_size.max);
    number("signal window", v12.signal_freshness.max_age_days, v23.signal_freshness.max_age_days, " days");
    number("contact title age limit", v12.stale_contact.max_age_days, v23.stale_contact.max_age_days, " days");
    number("enterprise cut-off", v12.routing.enterprise_min_employees, v23.routing.enterprise_min_employees, " employees");
    set("allowed industries", v12.industry.allow, v23.industry.allow);
    toggle("exclude customers", v12.exclude_customers, v23.exclude_customers);
    toggle("check parent and child", v12.check_parent_child, v23.check_parent_child);
    toggle("block duplicates", v12.check_duplicates, v23.check_duplicates);
    toggle("block stale contacts", v12.stale_contact.enabled, v23.stale_contact.enabled);
    toggle("require key fields", v12.required_fields.enabled, v23.required_fields.enabled);
    set("required fields", v12.required_fields.fields, v23.required_fields.fields);
    toggle("reassign owned accounts", v12.allow_reassign_owned, v23.allow_reassign_owned);
    return changes;
  }
  function rulesSentence(changes) {
    if (changes.length === 0) return "No rules differ between v1 and v2.";
    if (changes.length === 1) return `v2 changes one rule: ${changes[0]}.`;
    return `v2 changes ${changes.length} rules: ${list(changes)}.`;
  }
  function countsSentence(diff2) {
    const { removed, added, moved, unchanged } = diff2.counts;
    const total = accountsWord(diff2.accounts.length);
    if (removed + added + moved === 0) return `No accounts were dropped or added, and all ${total} stayed the same.`;
    const parts = [`${wasWere(removed)} dropped`, `${wasWere(added)} added`];
    if (moved > 0) parts.push(`${num(moved)} moved to another rep`);
    parts.push(`${num(unchanged)} stayed the same`);
    return `Out of ${total}, ${list(parts)}.`;
  }
  function groupSentence(diff2, accounts2, v23) {
    const { removed, added } = diff2.counts;
    const affectedIds = new Set(diff2.accounts.filter((d) => d.change === "added" || d.change === "removed").map((d) => d.account_id));
    const affected = accounts2.filter((a) => affectedIds.has(a.id));
    if (affected.length === 0) return null;
    const dimensions = [
      { name: "region", of: (a) => a.region },
      { name: "segment", of: (a) => segmentOf(a, v23)?.replace("_", "-") ?? null },
      { name: "industry", of: (a) => a.industry && words(a.industry) }
    ];
    const what = removed === 0 ? "added" : added === 0 ? "dropped" : "dropped or added";
    let best = null;
    for (const { name, of } of dimensions) {
      for (const value of new Set(affected.map(of))) {
        if (value === null) continue;
        const count = affected.filter((a) => of(a) === value).length;
        const all = accounts2.filter((a) => of(a) === value).length;
        if (count * 3 < affected.length * 2) continue;
        if (!best || count > best.count || count === best.count && all < best.all) {
          best = { label: `the ${value} ${name}`, count, all };
        }
      }
    }
    if (!best) return "The change is spread fairly evenly, and no region, segment or industry clearly stands out.";
    const subject = affected.length === 1 ? `The one account ${what} is` : best.count === affected.length ? `${affected.length === 2 ? "Both" : `All ${num(affected.length)}`} accounts ${what} are` : `${num(best.count)} of the ${num(affected.length)} accounts ${what} are`;
    return `${subject} in ${best.label}, which holds ${num(best.all)} of all ${accountsWord(accounts2.length)}.`;
  }
  function repSentence(diff2, reps2) {
    const names = new Map(reps2.map((r) => [r.id, r.name]));
    const flagged = diff2.before.loads.flatMap((before, i) => {
      const after = diff2.after.loads[i];
      const change = Math.abs(after.total - before.total);
      return change > before.total * LOAD_CHANGE ? [`${names.get(before.rep_id) ?? before.rep_id} (${num(before.total)} to ${num(after.total)})`] : [];
    });
    if (flagged.length === 0) return "No rep's account count changes by more than 20 percent.";
    return flagged.length === 1 ? `The account count changes by more than 20 percent for ${flagged[0]}, so this rep's load should be checked before launch.` : `The account count changes by more than 20 percent for ${list(flagged)}, so their load should be checked before launch.`;
  }
  function dropCauses(diff2, accounts2, reps2, v23) {
    const byId2 = new Map(accounts2.map((a) => [a.id, a]));
    const causes = { rule: 0, full: 0, uncovered: 0 };
    for (const d of diff2.accounts) {
      if (d.change !== "removed") continue;
      const account = byId2.get(d.account_id);
      const segment = segmentOf(account, v23);
      if (d.after.status === "blocked") causes.rule++;
      else if (reps2.some((r) => r.region === account.region && r.segment === segment)) causes.full++;
      else causes.uncovered++;
    }
    return causes;
  }
  function insightSentence(diff2, accounts2, reps2, v23, rulesChanged) {
    const before = diff2.before.summary.routed;
    const after = diff2.after.summary.routed;
    const { removed, added } = diff2.counts;
    if (!rulesChanged) return `The two versions give the same list of ${accountsWord(after)}.`;
    if (removed + added === 0) return `The change neither narrows nor widens the list, which stays at ${accountsWord(after)}.`;
    const size = after === before ? `The list stays at ${accountsWord(after)}` : `The change ${after > before ? "widens" : "narrows"} the list from ${num(before)} to ${accountsWord(after)}`;
    if (removed === 0) return `${size}, and it removes none.`;
    const { rule, full, uncovered } = dropCauses(diff2, accounts2, reps2, v23);
    const one = removed === 1;
    const dropped = one ? "the one dropped account" : `${every(removed)} dropped accounts`;
    const their = one ? "its" : "their";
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
      ...rule ? [`${num(rule)} for failing a changed rule`] : [],
      ...full ? [`${num(full)} because the matching reps were already full`] : [],
      ...uncovered ? [`${num(uncovered)} because no rep covers the region and segment`] : []
    ];
    return `${size}, and the ${num(removed)} dropped accounts left for different reasons: ${list(mixed)}.`;
  }
  function buildReport(diff2, accounts2, reps2, v12, v23) {
    const changes = changedRules(v12, v23);
    return [
      rulesSentence(changes),
      countsSentence(diff2),
      groupSentence(diff2, accounts2, v23),
      repSentence(diff2, reps2),
      insightSentence(diff2, accounts2, reps2, v23, changes.length > 0),
      "Based on made-up sample accounts."
    ].filter((s) => s !== null).join(" ");
  }

  // data/accounts.json
  var accounts_default = {
    label: "sample data",
    note: "All companies, domains and people are fictional.",
    today: "2026-12-01",
    accounts: [
      { id: "acc_001", name: "Halvern Group", domain: "halvern-group.example", industry: "software", employee_count: 3200, region: "NA", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Farid Dunmarrow", contact_title: "VP Data", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: "rep_3" },
      { id: "acc_002", name: "Halvern Logistics", domain: "halvern-logistics.example", industry: "logistics", employee_count: 600, region: "NA", parent_account_id: "acc_001", is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Pavel Holmquist", contact_title: "Head of Analytics", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_003", name: "Halvern Route Planning", domain: "halvern-route-planning.example", industry: "logistics", employee_count: 240, region: "NA", parent_account_id: "acc_002", is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Tova Kettering", contact_title: "VP Data", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_004", name: "Tessaly Holdings", domain: "tessaly-holdings.example", industry: "software", employee_count: 2400, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Bram Okonwell", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_005", name: "Tessaly Health", domain: "tessaly-health.example", industry: "healthcare", employee_count: 600, region: "EMEA", parent_account_id: "acc_004", is_customer: true, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Pavel Iverdale", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: "rep_4" },
      { id: "acc_006", name: "Brindlemark Software Inc.", domain: "brindlemark-software.example", industry: "software", employee_count: 600, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Celia Merridew", contact_title: "VP Data", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_007", name: "Brindlemark Software", domain: "www.brindlemarksoftware.example", industry: "software", employee_count: 600, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-22", contact_name: "Sami Kettering", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_008", name: "Corvale Systems", domain: "corvale-systems.example", industry: "software", employee_count: 600, region: "NA", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Pavel Iverdale", contact_title: "VP Data", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: "rep_2" },
      { id: "acc_009", name: "Corvale Systems LLC", domain: "corvale.example", industry: "software", employee_count: 600, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Ada Birchfeld", contact_title: "Head of Analytics", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_010", name: "Ostrevane", domain: "ostrevane.example", industry: "software", employee_count: 600, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Jonah Farrowby", contact_title: "VP Engineering", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_011", name: "Ostrevane Technologies", domain: "https://Ostrevane.example/", industry: "software", employee_count: 600, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-02", contact_name: "Kaia Eskelind", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_012", name: "Pennywhistle Labs", domain: "pennywhistle-labs.example", industry: "software", employee_count: 200, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Farid Jessamin", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_013", name: "Marrowstone Data", domain: "marrowstone-data.example", industry: "software", employee_count: 199, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Sami Birchfeld", contact_title: "Head of Analytics", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_014", name: "Fallowmere Apps", domain: "fallowmere-apps.example", industry: "software", employee_count: 100, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Sami Eskelind", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_015", name: "Duskwater Tools", domain: "duskwater-tools.example", industry: "software", employee_count: 99, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Ines Okonwell", contact_title: "VP Engineering", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_016", name: "Grandlethorpe Systems", domain: "grandlethorpe-systems.example", industry: "software", employee_count: 5e3, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Ines Kettering", contact_title: "Head of Analytics", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_017", name: "Hexelbury Systems", domain: "hexelbury-systems.example", industry: "software", employee_count: 5001, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Farid Merridew", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_018", name: "Inkerfold Cloud", domain: "inkerfold-cloud.example", industry: "software", employee_count: 600, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Esme Farrowby", contact_title: "Head of Analytics", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-17", owner_rep_id: null },
      { id: "acc_019", name: "Jackdawe Cloud", domain: "jackdawe-cloud.example", industry: "software", employee_count: 600, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Bram Jessamin", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-16", owner_rep_id: null },
      { id: "acc_020", name: "Kilnshire Cloud", domain: "kilnshire-cloud.example", industry: "software", employee_count: 600, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Bram Jessamin", contact_title: "Head of BI", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-01", owner_rep_id: null },
      { id: "acc_021", name: "Lanternock Cloud", domain: "lanternock-cloud.example", industry: "software", employee_count: 600, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Mina Abernook", contact_title: "Head of Analytics", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-10-31", owner_rep_id: null },
      { id: "acc_022", name: "Mistlebrook Analytics", domain: "mistlebrook-analytics.example", industry: "software", employee_count: 600, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Nils Kettering", contact_title: "Head of BI", contact_title_updated_date: "2026-09-02", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_023", name: "Nightjarrow Analytics", domain: "nightjarrow-analytics.example", industry: "software", employee_count: 600, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Tova Greywell", contact_title: "Head of BI", contact_title_updated_date: "2026-09-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_024", name: "Oxbarrow Payments", domain: "oxbarrow-payments.example", industry: "fintech", employee_count: 999, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Celia Holmquist", contact_title: "VP Engineering", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_025", name: "Pipistrelle Payments", domain: "pipistrelle-payments.example", industry: "fintech", employee_count: 1e3, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Sami Merridew", contact_title: "VP Data", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_026", name: "Quenchwood Freight", domain: "quenchwood-freight.example", industry: "logistics", employee_count: 600, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Nils Birchfeld", contact_title: "Head of BI", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: "rep_1" },
      { id: "acc_027", name: "Ravelstoke Freight", domain: "ravelstoke-freight.example", industry: "logistics", employee_count: 1800, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Orla Okonwell", contact_title: "Head of BI", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: "rep_8" },
      { id: "acc_028", name: "Sorrelcote Health", domain: "sorrelcote-health.example", industry: "healthcare", employee_count: null, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Ines Okonwell", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_029", name: "Tumblewold Health", domain: "tumblewold-health.example", industry: "healthcare", employee_count: 600, region: null, parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Lior Jessamin", contact_title: "VP Engineering", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_030", name: "Undercroftly Health", domain: "undercroftly-health.example", industry: "healthcare", employee_count: 600, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: null, contact_title: null, contact_title_updated_date: null, intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_031", name: "Vintnerstow Software", domain: null, industry: "software", employee_count: 600, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Ada Okonwell", contact_title: "Head of BI", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_032", name: "Wickenmoor", domain: "wickenmoor.example", industry: null, employee_count: 600, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Hugo Greywell", contact_title: "Head of BI", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_033", name: "Yewbarrow Cloud", domain: "yewbarrow-cloud.example", industry: "software", employee_count: 600, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Esme Merridew", contact_title: "Head of Analytics", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_034", name: "Zinnowitz Cloud", domain: "zinnowitz-cloud.example", industry: "software", employee_count: 600, region: "NA", parent_account_id: "acc_999", is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Nils Lomaxley", contact_title: "VP Data", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_035", name: "Halvern Spares", domain: "halvern-spares.example", industry: "software", employee_count: 140, region: "NA", parent_account_id: "acc_001", is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Farid Okonwell", contact_title: "VP Data", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_036", name: "Corvale Labs", domain: "corvale-labs.example", industry: "software", employee_count: 600, region: "NA", parent_account_id: "acc_008", is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Greta Merridew", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-09", owner_rep_id: null },
      { id: "acc_037", name: "Peverstone Ledger", domain: "peverstone-ledger.example", industry: "fintech", employee_count: 130, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Yusuf Kettering", contact_title: "VP Engineering", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_038", name: "Peverstone Ledger Ltd", domain: "peverstone-ledger-uk.example", industry: "fintech", employee_count: 130, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-22", contact_name: "Nils Lomaxley", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_039", name: "Swithenbank Diagnostics", domain: "swithenbank-diagnostics.example", industry: "healthcare", employee_count: 150, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Hugo Greywell", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-07-24", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_040", name: "Averholt Platforms", domain: "averholt-platforms.example", industry: "software", employee_count: 600, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: true, last_activity_date: "2026-11-19", contact_name: "Orla Norgate", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-11-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_041", name: "Elmsgrave Cloud", domain: "elmsgrave-cloud.example", industry: "software", employee_count: 2035, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-13", contact_name: "Orla Eskelind", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-11-11", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_042", name: "Bexhollow Cloud", domain: "bexhollow-cloud.example", industry: "software", employee_count: 5634, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: true, last_activity_date: "2026-08-12", contact_name: "Bram Norgate", contact_title: "Head of Analytics", contact_title_updated_date: "2026-10-29", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-24", owner_rep_id: null },
      { id: "acc_043", name: "Dapplewick Retail", domain: "dapplewick-retail.example", industry: "retail", employee_count: 3628, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-25", contact_name: "Lior Iverdale", contact_title: "VP Engineering", contact_title_updated_date: "2026-08-11", intent_signal: "trial", intent_signal_date: "2026-11-29", owner_rep_id: null },
      { id: "acc_044", name: "Ivoreth Diagnostics", domain: "ivoreth-diagnostics.example", industry: "healthcare", employee_count: 3836, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-21", contact_name: "Farid Eskelind", contact_title: "Head of Analytics", contact_title_updated_date: "2026-07-30", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-18", owner_rep_id: null },
      { id: "acc_045", name: "Gorsefield Learning", domain: "gorsefield-learning.example", industry: "education", employee_count: 68, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-27", contact_name: "Ines Calderon", contact_title: "VP Data", contact_title_updated_date: "2026-08-21", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_046", name: "Gorsefield Health", domain: "gorsefield-health.example", industry: "healthcare", employee_count: 901, region: "NA", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-08-30", contact_name: "Tova Abernook", contact_title: "Head of BI", contact_title_updated_date: "2026-07-19", intent_signal: "trial", intent_signal_date: "2026-10-04", owner_rep_id: "rep_2" },
      { id: "acc_047", name: "Yarrowgate Payments", domain: "yarrowgate-payments.example", industry: "fintech", employee_count: 1312, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-23", contact_name: "Hugo Eskelind", contact_title: "VP Data", contact_title_updated_date: "2026-09-09", intent_signal: "hiring_data_role", intent_signal_date: "2026-09-23", owner_rep_id: null },
      { id: "acc_048", name: "Vexmoor Freight", domain: "vexmoor-freight.example", industry: "logistics", employee_count: 6031, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-19", contact_name: "Dov Norgate", contact_title: "Head of Analytics", contact_title_updated_date: "2026-10-07", intent_signal: "hiring_data_role", intent_signal_date: "2026-09-20", owner_rep_id: null },
      { id: "acc_049", name: "Oakenspur Diagnostics", domain: "oakenspur-diagnostics.example", industry: "healthcare", employee_count: 145, region: "EMEA", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-07-14", contact_name: "Dov Abernook", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-09-22", intent_signal: "pricing_page", intent_signal_date: "2026-10-11", owner_rep_id: "rep_5" },
      { id: "acc_050", name: "Quarrendale Health", domain: "quarrendale-health.example", industry: "healthcare", employee_count: 83, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: true, last_activity_date: "2026-05-25", contact_name: "Celia Holmquist", contact_title: "Head of BI", contact_title_updated_date: "2026-10-05", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_051", name: "Ivoreth Learning", domain: "ivoreth-learning.example", industry: "education", employee_count: 161, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-26", contact_name: "Esme Farrowby", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-09-19", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_052", name: "Mossgarth Learning", domain: "mossgarth-learning.example", industry: "education", employee_count: 813, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-05-16", contact_name: "Esme Okonwell", contact_title: "Head of Analytics", contact_title_updated_date: "2026-11-24", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_053", name: "Oakenspur Freight", domain: "oakenspur-freight.example", industry: "logistics", employee_count: 407, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-24", contact_name: "Ada Dunmarrow", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-10-04", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_054", name: "Thistlebourne Retail", domain: "thistlebourne-retail.example", industry: "retail", employee_count: 92, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-19", contact_name: "Tova Merridew", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-06-18", intent_signal: "trial", intent_signal_date: "2026-12-01", owner_rep_id: null },
      { id: "acc_055", name: "Junivale Cloud", domain: "junivale-cloud.example", industry: "software", employee_count: 321, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-11", contact_name: "Yusuf Iverdale", contact_title: "VP Engineering", contact_title_updated_date: "2026-10-14", intent_signal: "trial", intent_signal_date: "2026-11-28", owner_rep_id: null },
      { id: "acc_056", name: "Mossgarth Payments", domain: "mossgarth-payments.example", industry: "fintech", employee_count: 372, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-13", contact_name: "Tova Okonwell", contact_title: "VP Engineering", contact_title_updated_date: "2026-05-11", intent_signal: "trial", intent_signal_date: "2026-11-29", owner_rep_id: null },
      { id: "acc_057", name: "Rookhampton Retail", domain: "rookhampton-retail.example", industry: "retail", employee_count: 185, region: "EMEA", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-09-04", contact_name: "Greta Farrowby", contact_title: "Head of Analytics", contact_title_updated_date: "2026-10-03", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-27", owner_rep_id: "rep_4" },
      { id: "acc_058", name: "Elmsgrave Logistics", domain: "elmsgrave-logistics.example", industry: "logistics", employee_count: 341, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-26", contact_name: "Yusuf Kettering", contact_title: "Head of Analytics", contact_title_updated_date: "2026-11-06", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_059", name: "Ivoreth Ledger", domain: "ivoreth-ledger.example", industry: "fintech", employee_count: 4123, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-17", contact_name: "Mina Eskelind", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-08-28", intent_signal: "hiring_data_role", intent_signal_date: "2026-09-16", owner_rep_id: null },
      { id: "acc_060", name: "Yarrowgate Freight", domain: "yarrowgate-freight.example", industry: "logistics", employee_count: 206, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-29", contact_name: "Bram Abernook", contact_title: "Head of BI", contact_title_updated_date: "2026-10-23", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-20", owner_rep_id: null },
      { id: "acc_061", name: "Aldermoss Logistics", domain: "aldermoss-logistics.example", industry: "logistics", employee_count: 4039, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-05-31", contact_name: "Celia Jessamin", contact_title: "Head of BI", contact_title_updated_date: "2026-11-22", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_062", name: "Junivale Learning", domain: "junivale-learning.example", industry: "education", employee_count: 2511, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-05", contact_name: "Sami Farrowby", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-08-04", intent_signal: "pricing_page", intent_signal_date: "2026-11-03", owner_rep_id: "rep_3" },
      { id: "acc_063", name: "Saltmarrow Software", domain: "saltmarrow-software.example", industry: "software", employee_count: 228, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-16", contact_name: "Celia Holmquist", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-10-10", intent_signal: "trial", intent_signal_date: "2026-11-08", owner_rep_id: null },
      { id: "acc_064", name: "Aldermoss Cloud", domain: "aldermoss-cloud.example", industry: "software", employee_count: 3469, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-24", contact_name: "Tova Abernook", contact_title: "VP Data", contact_title_updated_date: "2026-04-19", intent_signal: "hiring_data_role", intent_signal_date: "2026-10-30", owner_rep_id: null },
      { id: "acc_065", name: "Fennimark Payments", domain: "fennimark-payments.example", industry: "fintech", employee_count: 77, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-25", contact_name: "Mina Iverdale", contact_title: "VP Engineering", contact_title_updated_date: "2026-10-18", intent_signal: "pricing_page", intent_signal_date: "2026-09-17", owner_rep_id: null },
      { id: "acc_066", name: "Wrenfold Platforms", domain: "wrenfold-platforms.example", industry: "software", employee_count: 4164, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-06", contact_name: "Kaia Greywell", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-09-10", intent_signal: "trial", intent_signal_date: "2026-11-18", owner_rep_id: null },
      { id: "acc_067", name: "Larkhelm Payments", domain: "larkhelm-payments.example", industry: "fintech", employee_count: 207, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-05", contact_name: "Kaia Norgate", contact_title: "VP Data", contact_title_updated_date: "2026-09-16", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-20", owner_rep_id: "rep_4" },
      { id: "acc_068", name: "Umberlock Payments", domain: "umberlock-payments.example", industry: "fintech", employee_count: 4513, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-25", contact_name: "Greta Kettering", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-10-28", intent_signal: "trial", intent_signal_date: "2026-11-16", owner_rep_id: null },
      { id: "acc_069", name: "Gorsefield Platforms", domain: "gorsefield-platforms.example", industry: "software", employee_count: 5848, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-14", contact_name: "Hugo Farrowby", contact_title: "Head of Analytics", contact_title_updated_date: "2026-11-25", intent_signal: "trial", intent_signal_date: "2026-10-06", owner_rep_id: null },
      { id: "acc_070", name: "Thistlebourne Cloud", domain: "thistlebourne-cloud.example", industry: "software", employee_count: 134, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-23", contact_name: "Pavel Dunmarrow", contact_title: "VP Data", contact_title_updated_date: "2026-11-11", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_071", name: "Zephyrine Logistics", domain: "zephyrine-logistics.example", industry: "logistics", employee_count: 6621, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-10", contact_name: "Bram Iverdale", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-11-28", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_072", name: "Nettlebay Software", domain: "nettlebay-software.example", industry: "software", employee_count: 2434, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-21", contact_name: "Greta Lomaxley", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-11-13", intent_signal: "trial", intent_signal_date: "2026-11-25", owner_rep_id: null },
      { id: "acc_073", name: "Junivale Software", domain: "junivale-software.example", industry: "software", employee_count: 54, region: "APAC", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-10-04", contact_name: "Nils Norgate", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-09-08", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-29", owner_rep_id: "rep_7" },
      { id: "acc_074", name: "Thistlebourne Software", domain: "thistlebourne-software.example", industry: "software", employee_count: 894, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-28", contact_name: "Ines Abernook", contact_title: "VP Engineering", contact_title_updated_date: "2026-08-10", intent_signal: "pricing_page", intent_signal_date: "2026-11-05", owner_rep_id: null },
      { id: "acc_075", name: "Thistlebourne Outfitters", domain: "thistlebourne-outfitters.example", industry: "retail", employee_count: 2183, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-10", contact_name: "Farid Okonwell", contact_title: "Head of Analytics", contact_title_updated_date: "2026-10-16", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_076", name: "Larkhelm Platforms", domain: "larkhelm-platforms.example", industry: "software", employee_count: 1806, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-05-18", contact_name: "Hugo Eskelind", contact_title: "VP Engineering", contact_title_updated_date: "2026-08-22", intent_signal: "pricing_page", intent_signal_date: "2026-11-05", owner_rep_id: null },
      { id: "acc_077", name: "Oakenspur Learning", domain: "oakenspur-learning.example", industry: "education", employee_count: 504, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: null, contact_name: "Bram Norgate", contact_title: "Head of Analytics", contact_title_updated_date: "2026-09-29", intent_signal: "pricing_page", intent_signal_date: "2026-11-13", owner_rep_id: null },
      { id: "acc_078", name: "Dapplewick Industries", domain: "dapplewick-industries.example", industry: "manufacturing", employee_count: 97, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-03", contact_name: "Orla Abernook", contact_title: "VP Engineering", contact_title_updated_date: "2026-09-11", intent_signal: "hiring_data_role", intent_signal_date: "2026-10-19", owner_rep_id: "rep_7" },
      { id: "acc_079", name: "Wrenfold Retail", domain: "wrenfold-retail.example", industry: "retail", employee_count: 173, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-01", contact_name: "Ines Merridew", contact_title: "VP Data", contact_title_updated_date: "2026-09-09", intent_signal: "pricing_page", intent_signal_date: "2026-12-01", owner_rep_id: null },
      { id: "acc_080", name: "Elmsgrave Platforms", domain: "elmsgrave-platforms.example", industry: "software", employee_count: 578, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-19", contact_name: "Tova Abernook", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-10-19", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_081", name: "Cindravale Industries", domain: "cindravale-industries.example", industry: "manufacturing", employee_count: 3901, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-19", contact_name: "Farid Kettering", contact_title: "VP Data", contact_title_updated_date: "2026-10-14", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_082", name: "Kestermoor Logistics", domain: "kestermoor-logistics.example", industry: "logistics", employee_count: 823, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-04", contact_name: "Jonah Eskelind", contact_title: "Head of Analytics", contact_title_updated_date: "2026-03-19", intent_signal: "hiring_data_role", intent_signal_date: "2026-10-15", owner_rep_id: null },
      { id: "acc_083", name: "Ivoreth Outfitters", domain: "ivoreth-outfitters.example", industry: "retail", employee_count: 59, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-05-20", contact_name: "Kaia Farrowby", contact_title: "Head of Analytics", contact_title_updated_date: "2026-10-01", intent_signal: "pricing_page", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_084", name: "Vexmoor Health", domain: "vexmoor-health.example", industry: "healthcare", employee_count: 107, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-28", contact_name: "Jonah Kettering", contact_title: "VP Engineering", contact_title_updated_date: "2026-11-07", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_085", name: "Vexmoor Components", domain: "vexmoor-components.example", industry: "manufacturing", employee_count: 173, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-08", contact_name: "Celia Farrowby", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-09-08", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_086", name: "Hobbenridge Diagnostics", domain: "hobbenridge-diagnostics.example", industry: "healthcare", employee_count: 66, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-05-16", contact_name: "Pavel Jessamin", contact_title: "VP Engineering", contact_title_updated_date: "2026-09-17", intent_signal: "hiring_data_role", intent_signal_date: "2026-10-28", owner_rep_id: "rep_1" },
      { id: "acc_087", name: "Cindravale Health", domain: "cindravale-health.example", industry: "healthcare", employee_count: 61, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-01", contact_name: "Orla Greywell", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-05-06", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_088", name: "Quarrendale Freight", domain: "quarrendale-freight.example", industry: "logistics", employee_count: 1934, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-22", contact_name: "Mina Norgate", contact_title: "VP Data", contact_title_updated_date: "2026-09-20", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_089", name: "Saltmarrow Industries", domain: "saltmarrow-industries.example", industry: "manufacturing", employee_count: 279, region: "NA", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-10-28", contact_name: "Rosa Okonwell", contact_title: "Head of Analytics", contact_title_updated_date: "2026-11-25", intent_signal: "pricing_page", intent_signal_date: "2026-11-20", owner_rep_id: "rep_2" },
      { id: "acc_090", name: "Hobbenridge Ledger", domain: "hobbenridge-ledger.example", industry: "fintech", employee_count: 6762, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-21", contact_name: "Hugo Jessamin", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-09-30", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-11", owner_rep_id: null },
      { id: "acc_091", name: "Pillowmere Ledger", domain: "pillowmere-ledger.example", industry: "fintech", employee_count: 1236, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-14", contact_name: "Yusuf Pellworth", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-11-05", intent_signal: "trial", intent_signal_date: "2026-11-27", owner_rep_id: null },
      { id: "acc_092", name: "Bexhollow Platforms", domain: "bexhollow-platforms.example", industry: "software", employee_count: 2825, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-24", contact_name: "Mina Abernook", contact_title: "Head of BI", contact_title_updated_date: "2026-11-08", intent_signal: "trial", intent_signal_date: "2026-11-23", owner_rep_id: null },
      { id: "acc_093", name: "Oakenspur Industries", domain: "oakenspur-industries.example", industry: "manufacturing", employee_count: 2491, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-02", contact_name: "Nils Iverdale", contact_title: "Head of BI", contact_title_updated_date: "2026-04-10", intent_signal: "trial", intent_signal_date: "2026-11-05", owner_rep_id: null },
      { id: "acc_094", name: "Vexmoor Cloud", domain: "vexmoor-cloud.example", industry: "software", employee_count: 893, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-11", contact_name: "Esme Jessamin", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-09-20", intent_signal: "trial", intent_signal_date: "2026-11-27", owner_rep_id: "rep_4" },
      { id: "acc_095", name: "Nettlebay Ledger", domain: "nettlebay-ledger.example", industry: "fintech", employee_count: 94, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-30", contact_name: "Rosa Pellworth", contact_title: "VP Engineering", contact_title_updated_date: "2026-09-11", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-21", owner_rep_id: null },
      { id: "acc_096", name: "Pillowmere Platforms", domain: "pillowmere-platforms.example", industry: "software", employee_count: 64, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-05", contact_name: "Ines Greywell", contact_title: "VP Engineering", contact_title_updated_date: "2026-11-28", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_097", name: "Elmsgrave Freight", domain: "elmsgrave-freight.example", industry: "logistics", employee_count: 604, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: true, last_activity_date: "2026-09-22", contact_name: "Rosa Calderon", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-07-17", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-17", owner_rep_id: null },
      { id: "acc_098", name: "Hobbenridge Outfitters", domain: "hobbenridge-outfitters.example", industry: "retail", employee_count: 166, region: "EMEA", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-07-17", contact_name: "Jonah Merridew", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-10-09", intent_signal: "pricing_page", intent_signal_date: "2026-10-14", owner_rep_id: "rep_5" },
      { id: "acc_099", name: "Vexmoor Outfitters", domain: "vexmoor-outfitters.example", industry: "retail", employee_count: 1378, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-27", contact_name: "Hugo Holmquist", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-10-26", intent_signal: "trial", intent_signal_date: "2026-12-01", owner_rep_id: null },
      { id: "acc_100", name: "Rookhampton Logistics", domain: "rookhampton-logistics.example", industry: "logistics", employee_count: 220, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: null, contact_name: "Nils Norgate", contact_title: "Head of BI", contact_title_updated_date: "2026-11-02", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-25", owner_rep_id: null },
      { id: "acc_101", name: "Gorsefield Retail", domain: "gorsefield-retail.example", industry: "retail", employee_count: 1649, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-20", contact_name: "Pavel Abernook", contact_title: "VP Engineering", contact_title_updated_date: "2026-05-02", intent_signal: "trial", intent_signal_date: "2026-11-23", owner_rep_id: null },
      { id: "acc_102", name: "Larkhelm Cloud", domain: "larkhelm-cloud.example", industry: "software", employee_count: 334, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-03", contact_name: "Farid Farrowby", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-09-03", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_103", name: "Pillowmere Logistics", domain: "pillowmere-logistics.example", industry: "logistics", employee_count: 3530, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-03", contact_name: "Rosa Holmquist", contact_title: "Head of Analytics", contact_title_updated_date: "2026-09-03", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_104", name: "Mossgarth Platforms", domain: "mossgarth-platforms.example", industry: "software", employee_count: 282, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-21", contact_name: "Kaia Kettering", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-11-21", intent_signal: "trial", intent_signal_date: "2026-11-27", owner_rep_id: null },
      { id: "acc_105", name: "Cindravale Freight", domain: "cindravale-freight.example", industry: "logistics", employee_count: null, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-20", contact_name: "Rosa Eskelind", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-10-31", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-21", owner_rep_id: null },
      { id: "acc_106", name: "Fennimark Industries", domain: "fennimark-industries.example", industry: "manufacturing", employee_count: 190, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-07", contact_name: "Hugo Holmquist", contact_title: "VP Engineering", contact_title_updated_date: "2026-09-03", intent_signal: "trial", intent_signal_date: "2026-11-08", owner_rep_id: "rep_1" },
      { id: "acc_107", name: "Vexmoor Platforms", domain: "vexmoor-platforms.example", industry: "software", employee_count: 662, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-22", contact_name: "Ines Birchfeld", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-09-17", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-21", owner_rep_id: null },
      { id: "acc_108", name: "Fennimark Logistics", domain: "fennimark-logistics.example", industry: "logistics", employee_count: 1927, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-04", contact_name: "Nils Merridew", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-07-14", intent_signal: "pricing_page", intent_signal_date: "2026-11-25", owner_rep_id: null },
      { id: "acc_109", name: "Hobbenridge Industries", domain: "hobbenridge-industries.example", industry: "manufacturing", employee_count: 976, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-12", contact_name: "Yusuf Merridew", contact_title: "Head of BI", contact_title_updated_date: "2026-09-13", intent_signal: "trial", intent_signal_date: "2026-09-13", owner_rep_id: null },
      { id: "acc_110", name: "Elmsgrave Outfitters", domain: "elmsgrave-outfitters.example", industry: "retail", employee_count: 444, region: "APAC", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-07-08", contact_name: "Hugo Eskelind", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-11-24", intent_signal: "trial", intent_signal_date: "2026-10-26", owner_rep_id: "rep_7" },
      { id: "acc_111", name: "Thistlebourne Health", domain: "thistlebourne-health.example", industry: "healthcare", employee_count: 2109, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-22", contact_name: "Ada Jessamin", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-10-02", intent_signal: "none", intent_signal_date: null, owner_rep_id: "rep_8" },
      { id: "acc_112", name: "Junivale Freight", domain: "junivale-freight.example", industry: "logistics", employee_count: 133, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-17", contact_name: "Dov Merridew", contact_title: "Head of Analytics", contact_title_updated_date: "2026-09-17", intent_signal: "pricing_page", intent_signal_date: "2026-11-19", owner_rep_id: null },
      { id: "acc_113", name: "Oakenspur Cloud", domain: "oakenspur-cloud.example", industry: "software", employee_count: 174, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-30", contact_name: "Greta Calderon", contact_title: "Head of Analytics", contact_title_updated_date: "2026-08-24", intent_signal: "pricing_page", intent_signal_date: "2026-10-29", owner_rep_id: null },
      { id: "acc_114", name: "Hobbenridge Logistics", domain: "hobbenridge-logistics.example", industry: "logistics", employee_count: 419, region: "EMEA", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-05-29", contact_name: "Mina Iverdale", contact_title: "Head of Analytics", contact_title_updated_date: "2026-09-15", intent_signal: "none", intent_signal_date: null, owner_rep_id: "rep_5" },
      { id: "acc_115", name: "Zephyrine Industries", domain: "zephyrine-industries.example", industry: "manufacturing", employee_count: 64, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-18", contact_name: "Hugo Pellworth", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-09-30", intent_signal: "trial", intent_signal_date: "2026-11-20", owner_rep_id: "rep_7" },
      { id: "acc_116", name: "Mossgarth Ledger", domain: "mossgarth-ledger.example", industry: "fintech", employee_count: 110, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-20", contact_name: "Sami Norgate", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-10-24", intent_signal: "trial", intent_signal_date: "2026-11-26", owner_rep_id: "rep_5" },
      { id: "acc_117", name: "Ivoreth Cloud", domain: "ivoreth-cloud.example", industry: "software", employee_count: 1670, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-18", contact_name: "Ines Greywell", contact_title: "Head of Analytics", contact_title_updated_date: "2026-09-04", intent_signal: "pricing_page", intent_signal_date: "2026-10-14", owner_rep_id: "rep_8" },
      { id: "acc_118", name: "Saltmarrow Payments", domain: "saltmarrow-payments.example", industry: "fintech", employee_count: 2476, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-26", contact_name: "Ines Norgate", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-10-17", intent_signal: "pricing_page", intent_signal_date: "2026-11-11", owner_rep_id: null },
      { id: "acc_119", name: "Wrenfold Logistics", domain: "wrenfold-logistics.example", industry: "logistics", employee_count: 4227, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-31", contact_name: "Rosa Calderon", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-10-13", intent_signal: "hiring_data_role", intent_signal_date: "2026-09-20", owner_rep_id: null },
      { id: "acc_120", name: "Bexhollow Industries", domain: "bexhollow-industries.example", industry: "manufacturing", employee_count: null, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-05-22", contact_name: "Bram Dunmarrow", contact_title: "Head of Analytics", contact_title_updated_date: "2026-11-21", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_121", name: "Vexmoor Learning", domain: "vexmoor-learning.example", industry: "education", employee_count: 1023, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-10", contact_name: "Pavel Birchfeld", contact_title: "Head of Analytics", contact_title_updated_date: "2026-09-13", intent_signal: "pricing_page", intent_signal_date: "2026-10-12", owner_rep_id: null },
      { id: "acc_122", name: "Wrenfold Diagnostics", domain: "wrenfold-diagnostics.example", industry: "healthcare", employee_count: 736, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-23", contact_name: "Greta Lomaxley", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-11-12", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_123", name: "Cindravale Platforms", domain: "cindravale-platforms.example", industry: "software", employee_count: 495, region: "NA", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-11-19", contact_name: "Mina Lomaxley", contact_title: "Head of BI", contact_title_updated_date: "2026-11-21", intent_signal: "trial", intent_signal_date: "2026-11-17", owner_rep_id: "rep_1" },
      { id: "acc_124", name: "Gorsefield Logistics", domain: "gorsefield-logistics.example", industry: "logistics", employee_count: 1282, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-17", contact_name: "Kaia Iverdale", contact_title: "Head of BI", contact_title_updated_date: "2026-10-27", intent_signal: "hiring_data_role", intent_signal_date: "2026-09-16", owner_rep_id: null },
      { id: "acc_125", name: "Yarrowgate Software", domain: "yarrowgate-software.example", industry: "software", employee_count: 121, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: true, last_activity_date: "2026-05-20", contact_name: "Orla Birchfeld", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-11-07", intent_signal: "pricing_page", intent_signal_date: "2026-11-13", owner_rep_id: null },
      { id: "acc_126", name: "Larkhelm Logistics", domain: "larkhelm-logistics.example", industry: "logistics", employee_count: 2832, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-23", contact_name: "Yusuf Kettering", contact_title: "Head of BI", contact_title_updated_date: "2026-11-21", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-19", owner_rep_id: null },
      { id: "acc_127", name: "Yarrowgate Ledger", domain: "yarrowgate-ledger.example", industry: "fintech", employee_count: 295, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-30", contact_name: "Ada Merridew", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-10-20", intent_signal: "pricing_page", intent_signal_date: "2026-11-21", owner_rep_id: null },
      { id: "acc_128", name: "Rookhampton Learning", domain: "rookhampton-learning.example", industry: "education", employee_count: 4749, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-03", contact_name: "Greta Okonwell", contact_title: "VP Data", contact_title_updated_date: "2026-11-10", intent_signal: "pricing_page", intent_signal_date: "2026-11-29", owner_rep_id: null },
      { id: "acc_129", name: "Nettlebay Freight", domain: "nettlebay-freight.example", industry: "logistics", employee_count: 410, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-24", contact_name: "Rosa Merridew", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-07-26", intent_signal: "none", intent_signal_date: null, owner_rep_id: "rep_4" },
      { id: "acc_130", name: "Dapplewick Platforms", domain: "dapplewick-platforms.example", industry: "software", employee_count: 347, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-14", contact_name: "Sami Iverdale", contact_title: "Head of Analytics", contact_title_updated_date: "2026-10-27", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_131", name: "Dapplewick Components", domain: "dapplewick-components.example", industry: "manufacturing", employee_count: 2650, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-24", contact_name: "Ines Lomaxley", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-05-04", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-19", owner_rep_id: null },
      { id: "acc_132", name: "Elmsgrave Learning", domain: "elmsgrave-learning.example", industry: "education", employee_count: 56, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-30", contact_name: "Esme Birchfeld", contact_title: "VP Engineering", contact_title_updated_date: "2026-10-25", intent_signal: "pricing_page", intent_signal_date: "2026-09-20", owner_rep_id: null },
      { id: "acc_133", name: "Zephyrine Payments", domain: "zephyrine-payments.example", industry: "fintech", employee_count: 1251, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: true, last_activity_date: "2026-09-20", contact_name: "Ada Jessamin", contact_title: "Head of Analytics", contact_title_updated_date: "2026-11-19", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-17", owner_rep_id: null },
      { id: "acc_134", name: "Thistlebourne Industries", domain: "thistlebourne-industries.example", industry: "manufacturing", employee_count: 451, region: "NA", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-10-10", contact_name: "Lior Norgate", contact_title: "VP Data", contact_title_updated_date: "2026-09-06", intent_signal: "pricing_page", intent_signal_date: "2026-10-23", owner_rep_id: "rep_2" },
      { id: "acc_135", name: "Fennimark Freight", domain: "fennimark-freight.example", industry: "logistics", employee_count: 6779, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-09", contact_name: "Ines Abernook", contact_title: "VP Data", contact_title_updated_date: "2026-09-30", intent_signal: "pricing_page", intent_signal_date: "2026-11-19", owner_rep_id: null },
      { id: "acc_136", name: "Dapplewick Health", domain: "dapplewick-health.example", industry: "healthcare", employee_count: 1368, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-05-17", contact_name: "Orla Kettering", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-11-24", intent_signal: "hiring_data_role", intent_signal_date: "2026-12-01", owner_rep_id: null },
      { id: "acc_137", name: "Ivoreth Industries", domain: "ivoreth-industries.example", industry: "manufacturing", employee_count: 132, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-30", contact_name: "Farid Birchfeld", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-11-16", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-09", owner_rep_id: null },
      { id: "acc_138", name: "Larkhelm Software", domain: "larkhelm-software.example", industry: "software", employee_count: 1499, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-29", contact_name: "Ines Okonwell", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-05-04", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-19", owner_rep_id: null },
      { id: "acc_139", name: "Bexhollow Components", domain: "bexhollow-components.example", industry: "manufacturing", employee_count: 1602, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-02", contact_name: "Esme Pellworth", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-11-07", intent_signal: "trial", intent_signal_date: "2026-10-08", owner_rep_id: null },
      { id: "acc_140", name: "Zephyrine Freight", domain: "zephyrine-freight.example", industry: "logistics", employee_count: 1326, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-15", contact_name: "Jonah Okonwell", contact_title: "Head of Analytics", contact_title_updated_date: "2026-10-05", intent_signal: "pricing_page", intent_signal_date: "2026-11-23", owner_rep_id: null },
      { id: "acc_141", name: "Ivoreth Retail", domain: "ivoreth-retail.example", industry: "retail", employee_count: 900, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-09", contact_name: "Farid Calderon", contact_title: "VP Data", contact_title_updated_date: "2026-11-03", intent_signal: "pricing_page", intent_signal_date: "2026-11-14", owner_rep_id: null },
      { id: "acc_142", name: "Thistlebourne Platforms", domain: "thistlebourne-platforms.example", industry: "software", employee_count: 483, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-25", contact_name: "Sami Abernook", contact_title: "VP Data", contact_title_updated_date: "2026-10-31", intent_signal: "trial", intent_signal_date: "2026-11-27", owner_rep_id: null },
      { id: "acc_143", name: "Quarrendale Retail", domain: "quarrendale-retail.example", industry: "retail", employee_count: 111, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-11", contact_name: "Rosa Pellworth", contact_title: "VP Data", contact_title_updated_date: "2026-03-28", intent_signal: "hiring_data_role", intent_signal_date: "2026-09-15", owner_rep_id: "rep_5" },
      { id: "acc_144", name: "Kestermoor Learning", domain: "kestermoor-learning.example", industry: "education", employee_count: 1863, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-01", contact_name: "Tova Norgate", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-11-16", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_145", name: "Aldermoss Payments", domain: "aldermoss-payments.example", industry: "fintech", employee_count: 1582, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-20", contact_name: "Ines Dunmarrow", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-10-19", intent_signal: "pricing_page", intent_signal_date: "2026-11-28", owner_rep_id: "rep_6" },
      { id: "acc_146", name: "Pillowmere Diagnostics", domain: "pillowmere-diagnostics.example", industry: "healthcare", employee_count: 175, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-18", contact_name: "Dov Iverdale", contact_title: "Head of Analytics", contact_title_updated_date: "2026-10-20", intent_signal: "trial", intent_signal_date: "2026-11-26", owner_rep_id: null },
      { id: "acc_147", name: "Junivale Industries", domain: "junivale-industries.example", industry: "manufacturing", employee_count: 526, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-02", contact_name: "Farid Abernook", contact_title: "VP Data", contact_title_updated_date: "2026-11-02", intent_signal: "trial", intent_signal_date: "2026-11-11", owner_rep_id: null },
      { id: "acc_148", name: "Zephyrine Cloud", domain: "zephyrine-cloud.example", industry: "software", employee_count: 800, region: "APAC", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-07-16", contact_name: "Celia Jessamin", contact_title: "VP Engineering", contact_title_updated_date: "2026-11-09", intent_signal: "pricing_page", intent_signal_date: "2026-11-25", owner_rep_id: "rep_7" },
      { id: "acc_149", name: "Rookhampton Payments", domain: "rookhampton-payments.example", industry: "fintech", employee_count: 71, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-25", contact_name: "Lior Okonwell", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-09-27", intent_signal: "hiring_data_role", intent_signal_date: "2026-12-01", owner_rep_id: null },
      { id: "acc_150", name: "Thistlebourne Payments", domain: "thistlebourne-payments.example", industry: "fintech", employee_count: 255, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-22", contact_name: "Mina Birchfeld", contact_title: "VP Engineering", contact_title_updated_date: "2026-09-19", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-29", owner_rep_id: null },
      { id: "acc_151", name: "Junivale Diagnostics", domain: "junivale-diagnostics.example", industry: "healthcare", employee_count: 54, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-14", contact_name: "Farid Merridew", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-05-19", intent_signal: "hiring_data_role", intent_signal_date: "2026-09-25", owner_rep_id: null },
      { id: "acc_152", name: "Nettlebay Learning", domain: "nettlebay-learning.example", industry: "education", employee_count: 178, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-13", contact_name: "Jonah Iverdale", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-10-11", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-23", owner_rep_id: null },
      { id: "acc_153", name: "Dapplewick Diagnostics", domain: "dapplewick-diagnostics.example", industry: "healthcare", employee_count: 836, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-17", contact_name: "Greta Holmquist", contact_title: "Head of Analytics", contact_title_updated_date: "2026-04-02", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-28", owner_rep_id: null },
      { id: "acc_154", name: "Cindravale Learning", domain: "cindravale-learning.example", industry: "education", employee_count: 67, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-11", contact_name: "Nils Dunmarrow", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-11-21", intent_signal: "trial", intent_signal_date: "2026-11-28", owner_rep_id: null },
      { id: "acc_155", name: "Bexhollow Retail", domain: "bexhollow-retail.example", industry: "retail", employee_count: 265, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-26", contact_name: "Ines Farrowby", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-10-13", intent_signal: "pricing_page", intent_signal_date: "2026-11-03", owner_rep_id: null },
      { id: "acc_156", name: "Zephyrine Ledger", domain: "zephyrine-ledger.example", industry: "fintech", employee_count: 2494, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-29", contact_name: "Nils Abernook", contact_title: "Head of BI", contact_title_updated_date: "2026-11-28", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_157", name: "Quarrendale Components", domain: "quarrendale-components.example", industry: "manufacturing", employee_count: 3546, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-27", contact_name: "Rosa Lomaxley", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-10-02", intent_signal: "pricing_page", intent_signal_date: "2026-11-22", owner_rep_id: null },
      { id: "acc_158", name: "Saltmarrow Components", domain: "saltmarrow-components.example", industry: "manufacturing", employee_count: 77, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-05-29", contact_name: "Pavel Calderon", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-10-22", intent_signal: "pricing_page", intent_signal_date: "2026-09-14", owner_rep_id: "rep_1" },
      { id: "acc_159", name: "Wrenfold Ledger", domain: "wrenfold-ledger.example", industry: "fintech", employee_count: 709, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-18", contact_name: "Orla Greywell", contact_title: "Head of BI", contact_title_updated_date: "2026-10-14", intent_signal: "pricing_page", intent_signal_date: "2026-11-05", owner_rep_id: null },
      { id: "acc_160", name: "Yarrowgate Components", domain: "yarrowgate-components.example", industry: "manufacturing", employee_count: 6279, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: true, last_activity_date: null, contact_name: "Mina Holmquist", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-11-21", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-19", owner_rep_id: "rep_3" },
      { id: "acc_161", name: "Saltmarrow Logistics", domain: "saltmarrow-logistics.example", industry: "logistics", employee_count: 709, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-13", contact_name: "Ada Eskelind", contact_title: "Head of Analytics", contact_title_updated_date: "2026-10-16", intent_signal: "trial", intent_signal_date: "2026-11-13", owner_rep_id: "rep_5" },
      { id: "acc_162", name: "Larkhelm Health", domain: "larkhelm-health.example", industry: "healthcare", employee_count: 3684, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-23", contact_name: "Celia Calderon", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-10-11", intent_signal: "trial", intent_signal_date: "2026-11-01", owner_rep_id: null },
      { id: "acc_163", name: "Junivale Platforms", domain: "junivale-platforms.example", industry: "software", employee_count: 230, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-14", contact_name: "Orla Dunmarrow", contact_title: "VP Engineering", contact_title_updated_date: "2026-11-08", intent_signal: "trial", intent_signal_date: "2026-09-26", owner_rep_id: null },
      { id: "acc_164", name: "Thistlebourne Logistics", domain: "thistlebourne-logistics.example", industry: "logistics", employee_count: 971, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-16", contact_name: "Farid Lomaxley", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-10-30", intent_signal: "trial", intent_signal_date: "2026-11-13", owner_rep_id: null },
      { id: "acc_165", name: "Gorsefield Payments", domain: "gorsefield-payments.example", industry: "fintech", employee_count: 250, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-09", contact_name: "Mina Kettering", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-10-18", intent_signal: "trial", intent_signal_date: "2026-10-17", owner_rep_id: null },
      { id: "acc_166", name: "Saltmarrow Platforms", domain: "saltmarrow-platforms.example", industry: "software", employee_count: 1693, region: "EMEA", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-10-03", contact_name: "Ada Farrowby", contact_title: "Head of Analytics", contact_title_updated_date: "2026-06-08", intent_signal: "pricing_page", intent_signal_date: "2026-11-27", owner_rep_id: "rep_6" },
      { id: "acc_167", name: "Bexhollow Ledger", domain: "bexhollow-ledger.example", industry: "fintech", employee_count: 259, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-23", contact_name: "Rosa Iverdale", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-09-10", intent_signal: "hiring_data_role", intent_signal_date: "2026-10-01", owner_rep_id: null },
      { id: "acc_168", name: "Vexmoor Diagnostics", domain: "vexmoor-diagnostics.example", industry: "healthcare", employee_count: 382, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-06", contact_name: "Ines Calderon", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-10-17", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-24", owner_rep_id: null },
      { id: "acc_169", name: "Yarrowgate Retail", domain: "yarrowgate-retail.example", industry: "retail", employee_count: 136, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-17", contact_name: "Lior Merridew", contact_title: "VP Data", contact_title_updated_date: "2026-11-11", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_170", name: "Bexhollow Learning", domain: "bexhollow-learning.example", industry: "education", employee_count: 62, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-02", contact_name: "Dov Merridew", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-09-04", intent_signal: "pricing_page", intent_signal_date: "2026-11-19", owner_rep_id: null },
      { id: "acc_171", name: "Pillowmere Cloud", domain: "pillowmere-cloud.example", industry: "software", employee_count: 1584, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-29", contact_name: "Tova Calderon", contact_title: "VP Data", contact_title_updated_date: "2026-11-12", intent_signal: "pricing_page", intent_signal_date: "2026-09-18", owner_rep_id: "rep_3" },
      { id: "acc_172", name: "Pillowmere Learning", domain: "pillowmere-learning.example", industry: "education", employee_count: 206, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-25", contact_name: "Pavel Norgate", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-08-02", intent_signal: "trial", intent_signal_date: "2026-11-01", owner_rep_id: null },
      { id: "acc_173", name: "Hobbenridge Payments", domain: "hobbenridge-payments.example", industry: "fintech", employee_count: 129, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-02", contact_name: "Lior Iverdale", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-06-19", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_174", name: "Aldermoss Learning", domain: "aldermoss-learning.example", industry: "education", employee_count: 5331, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-15", contact_name: "Kaia Iverdale", contact_title: "VP Data", contact_title_updated_date: "2026-09-15", intent_signal: "pricing_page", intent_signal_date: "2026-11-08", owner_rep_id: "rep_6" },
      { id: "acc_175", name: "Saltmarrow Cloud", domain: "saltmarrow-cloud.example", industry: "software", employee_count: 6827, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-16", contact_name: "Ines Calderon", contact_title: "VP Engineering", contact_title_updated_date: "2026-10-18", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_176", name: "Hobbenridge Freight", domain: "hobbenridge-freight.example", industry: "logistics", employee_count: 56, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-14", contact_name: "Hugo Calderon", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-11-08", intent_signal: "hiring_data_role", intent_signal_date: "2026-10-20", owner_rep_id: null },
      { id: "acc_177", name: "Hobbenridge Learning", domain: "hobbenridge-learning.example", industry: "education", employee_count: 303, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-15", contact_name: "Pavel Norgate", contact_title: "Head of BI", contact_title_updated_date: "2026-10-06", intent_signal: "pricing_page", intent_signal_date: "2026-11-28", owner_rep_id: null },
      { id: "acc_178", name: "Umberlock Industries", domain: "umberlock-industries.example", industry: "manufacturing", employee_count: 394, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-06", contact_name: "Celia Holmquist", contact_title: "VP Data", contact_title_updated_date: "2026-09-14", intent_signal: "pricing_page", intent_signal_date: "2026-11-18", owner_rep_id: null },
      { id: "acc_179", name: "Kestermoor Platforms", domain: "kestermoor-platforms.example", industry: "software", employee_count: 123, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-06", contact_name: "Bram Calderon", contact_title: "VP Engineering", contact_title_updated_date: "2026-11-19", intent_signal: "pricing_page", intent_signal_date: "2026-11-19", owner_rep_id: null },
      { id: "acc_180", name: "Rookhampton Software", domain: "rookhampton-software.example", industry: "software", employee_count: 179, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-16", contact_name: "Greta Jessamin", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-09-02", intent_signal: "pricing_page", intent_signal_date: "2026-11-24", owner_rep_id: "rep_1" },
      { id: "acc_181", name: "Umberlock Diagnostics", domain: "umberlock-diagnostics.example", industry: "healthcare", employee_count: 98, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-13", contact_name: "Celia Lomaxley", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-10-07", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_182", name: "Cindravale Payments", domain: "cindravale-payments.example", industry: "fintech", employee_count: 317, region: "APAC", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-08-23", contact_name: "Orla Farrowby", contact_title: "Head of Analytics", contact_title_updated_date: "2026-08-12", intent_signal: "none", intent_signal_date: null, owner_rep_id: "rep_7" },
      { id: "acc_183", name: "Dapplewick Payments", domain: "dapplewick-payments.example", industry: "fintech", employee_count: 4324, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-18", contact_name: "Lior Abernook", contact_title: "Head of Analytics", contact_title_updated_date: "2026-09-24", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_184", name: "Bexhollow Diagnostics", domain: "bexhollow-diagnostics.example", industry: "healthcare", employee_count: 1746, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-27", contact_name: "Sami Jessamin", contact_title: "VP Engineering", contact_title_updated_date: "2026-10-17", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-05", owner_rep_id: null },
      { id: "acc_185", name: "Vexmoor Industries", domain: "vexmoor-industries.example", industry: "manufacturing", employee_count: 204, region: "APAC", parent_account_id: null, is_customer: true, has_open_opportunity: false, last_activity_date: "2026-09-12", contact_name: "Hugo Calderon", contact_title: "VP Engineering", contact_title_updated_date: "2026-10-04", intent_signal: "trial", intent_signal_date: "2026-11-27", owner_rep_id: "rep_7" },
      { id: "acc_186", name: "Bexhollow Payments", domain: "bexhollow-payments.example", industry: "fintech", employee_count: 5904, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-11", contact_name: "Orla Greywell", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-08-12", intent_signal: "pricing_page", intent_signal_date: "2026-10-27", owner_rep_id: null },
      { id: "acc_187", name: "Fennimark Health", domain: "fennimark-health.example", industry: "healthcare", employee_count: 132, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-07", contact_name: "Greta Eskelind", contact_title: "VP Data", contact_title_updated_date: "2026-10-18", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-24", owner_rep_id: null },
      { id: "acc_188", name: "Nettlebay Platforms", domain: "nettlebay-platforms.example", industry: "software", employee_count: 83, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-06-15", contact_name: "Ines Jessamin", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-10-28", intent_signal: "trial", intent_signal_date: "2026-11-30", owner_rep_id: null },
      { id: "acc_189", name: "Quarrendale Outfitters", domain: "quarrendale-outfitters.example", industry: "retail", employee_count: 2288, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-15", contact_name: "Celia Holmquist", contact_title: "VP Engineering", contact_title_updated_date: "2026-11-28", intent_signal: "pricing_page", intent_signal_date: "2026-10-27", owner_rep_id: null },
      { id: "acc_190", name: "Saltmarrow Learning", domain: "saltmarrow-learning.example", industry: "education", employee_count: 4559, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-07-15", contact_name: "Ines Holmquist", contact_title: "Head of BI", contact_title_updated_date: "2026-07-30", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_191", name: "Ivoreth Logistics", domain: "ivoreth-logistics.example", industry: "logistics", employee_count: 1378, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-27", contact_name: "Bram Abernook", contact_title: "VP Data", contact_title_updated_date: "2026-09-06", intent_signal: "pricing_page", intent_signal_date: "2026-11-17", owner_rep_id: null },
      { id: "acc_192", name: "Larkhelm Ledger", domain: "larkhelm-ledger.example", industry: "fintech", employee_count: 198, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-01", contact_name: "Orla Birchfeld", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-08-29", intent_signal: "trial", intent_signal_date: "2026-10-11", owner_rep_id: null },
      { id: "acc_193", name: "Aldermoss Diagnostics", domain: "aldermoss-diagnostics.example", industry: "healthcare", employee_count: 259, region: "APAC", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-26", contact_name: "Nils Jessamin", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-03-20", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-02", owner_rep_id: null },
      { id: "acc_194", name: "Fennimark Cloud", domain: "fennimark-cloud.example", industry: "software", employee_count: 530, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-05-16", contact_name: "Mina Greywell", contact_title: "VP Data", contact_title_updated_date: "2026-11-17", intent_signal: "pricing_page", intent_signal_date: "2026-11-20", owner_rep_id: null },
      { id: "acc_195", name: "Umberlock Freight", domain: "umberlock-freight.example", industry: "logistics", employee_count: 235, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-11-20", contact_name: "Ines Eskelind", contact_title: "VP Data", contact_title_updated_date: "2026-06-02", intent_signal: "hiring_data_role", intent_signal_date: "2026-11-12", owner_rep_id: null },
      { id: "acc_196", name: "Hobbenridge Cloud", domain: "hobbenridge-cloud.example", industry: "software", employee_count: 1251, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-09-23", contact_name: "Sami Jessamin", contact_title: "Head of Analytics", contact_title_updated_date: "2026-09-12", intent_signal: "trial", intent_signal_date: "2026-11-21", owner_rep_id: null },
      { id: "acc_197", name: "Thistlebourne Ledger", domain: "thistlebourne-ledger.example", industry: "fintech", employee_count: 1130, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-08-23", contact_name: "Yusuf Merridew", contact_title: "Chief Data Officer", contact_title_updated_date: "2026-08-18", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_198", name: "Bexhollow Health", domain: "bexhollow-health.example", industry: "healthcare", employee_count: 410, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-05-28", contact_name: "Esme Okonwell", contact_title: "VP Data", contact_title_updated_date: "2026-09-06", intent_signal: "trial", intent_signal_date: "2026-11-21", owner_rep_id: "rep_5" },
      { id: "acc_199", name: "Pillowmere Industries", domain: "pillowmere-industries.example", industry: "manufacturing", employee_count: 1666, region: "NA", parent_account_id: null, is_customer: false, has_open_opportunity: true, last_activity_date: "2026-11-16", contact_name: "Jonah Kettering", contact_title: "Data Platform Lead", contact_title_updated_date: "2026-04-30", intent_signal: "none", intent_signal_date: null, owner_rep_id: null },
      { id: "acc_200", name: "Saltmarrow Health", domain: "saltmarrow-health.example", industry: "healthcare", employee_count: 773, region: "EMEA", parent_account_id: null, is_customer: false, has_open_opportunity: false, last_activity_date: "2026-10-19", contact_name: "Pavel Birchfeld", contact_title: "Director of Data Engineering", contact_title_updated_date: "2026-11-12", intent_signal: "none", intent_signal_date: null, owner_rep_id: null }
    ]
  };

  // data/reps.json
  var reps_default = {
    label: "sample data",
    note: "All reps are fictional.",
    reps: [
      { id: "rep_1", name: "Maren Oduya", region: "NA", segment: "mid_market", capacity: 14 },
      { id: "rep_2", name: "Theo Valcourt", region: "NA", segment: "mid_market", capacity: 16 },
      { id: "rep_3", name: "Isla Brandvold", region: "NA", segment: "enterprise", capacity: 14 },
      { id: "rep_4", name: "Dario Penhallow", region: "EMEA", segment: "mid_market", capacity: 9 },
      { id: "rep_5", name: "Noor Castellane", region: "EMEA", segment: "mid_market", capacity: 10 },
      { id: "rep_6", name: "Felix Amundarain", region: "EMEA", segment: "enterprise", capacity: 10 },
      { id: "rep_7", name: "Priya Lindqvarn", region: "APAC", segment: "mid_market", capacity: 9 },
      { id: "rep_8", name: "Owen Takemori", region: "APAC", segment: "enterprise", capacity: 8 }
    ]
  };

  // config/play.v1.json
  var play_v1_default = {
    version: "v1",
    description: "Current play (sample data)",
    company_size: { min: 200, max: 5e3 },
    signal_freshness: { max_age_days: 14 },
    industry: { allow: ["software", "fintech", "healthcare", "logistics"] },
    exclude_customers: true,
    check_parent_child: true,
    check_duplicates: true,
    stale_contact: { enabled: true, max_age_days: 90 },
    allow_reassign_owned: false,
    required_fields: {
      enabled: true,
      fields: ["domain", "industry", "employee_count", "region", "contact_name", "contact_title"]
    },
    routing: { enterprise_min_employees: 1e3 }
  };

  // config/play.v2.json
  var play_v2_default = {
    version: "v2",
    description: "Proposed play: smaller companies, wider signal window (sample data)",
    company_size: { min: 100, max: 5e3 },
    signal_freshness: { max_age_days: 30 },
    industry: { allow: ["software", "fintech", "healthcare", "logistics"] },
    exclude_customers: true,
    check_parent_child: true,
    check_duplicates: true,
    stale_contact: { enabled: true, max_age_days: 90 },
    allow_reassign_owned: false,
    required_fields: {
      enabled: true,
      fields: ["domain", "industry", "employee_count", "region", "contact_name", "contact_title"]
    },
    routing: { enterprise_min_employees: 1e3 }
  };

  // src/sample.ts
  var today = accounts_default.today;
  var accounts = accounts_default.accounts;
  var reps = reps_default.reps;
  var v1 = play_v1_default;
  var v2 = play_v2_default;

  // page/main.ts
  var byId = new Map(accounts.map((a) => [a.id, a]));
  var repName = new Map(reps.map((r) => [r.id, r.name]));
  var industries = [...new Set(accounts.flatMap((a) => a.industry ?? []))].sort();
  var $ = (id) => document.getElementById(id);
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    node.append(...children.map((c) => typeof c === "number" ? String(c) : c));
    return node;
  }
  var readable = (text) => text.replace(/\brep_\d+\b/g, (id) => repName.get(id) ?? id);
  var sentenceCase = (text) => text.charAt(0).toUpperCase() + text.slice(1).replace(/_/g, " ");
  var v22 = structuredClone(v2);
  var diff;
  var SLIDERS = [
    { label: "Minimum employees", unit: "", min: 0, max: 2e3, step: 10, get: (c) => c.company_size.min, set: (c, n) => {
      c.company_size.min = n;
    } },
    { label: "Maximum employees", unit: "", min: 100, max: 1e4, step: 100, get: (c) => c.company_size.max, set: (c, n) => {
      c.company_size.max = n;
    } },
    { label: "Signal window", unit: " days", min: 1, max: 90, step: 1, get: (c) => c.signal_freshness.max_age_days, set: (c, n) => {
      c.signal_freshness.max_age_days = n;
    } },
    { label: "Contact title age limit", unit: " days", min: 10, max: 270, step: 5, get: (c) => c.stale_contact.max_age_days, set: (c, n) => {
      c.stale_contact.max_age_days = n;
    } },
    { label: "Enterprise starts at", unit: " employees", min: 200, max: 3e3, step: 50, get: (c) => c.routing.enterprise_min_employees, set: (c, n) => {
      c.routing.enterprise_min_employees = n;
    } }
  ];
  var TOGGLES = [
    { label: "Exclude customers", get: (c) => c.exclude_customers, set: (c, on) => {
      c.exclude_customers = on;
    } },
    { label: "Check parent and child", get: (c) => c.check_parent_child, set: (c, on) => {
      c.check_parent_child = on;
    } },
    { label: "Block duplicates", get: (c) => c.check_duplicates, set: (c, on) => {
      c.check_duplicates = on;
    } },
    { label: "Block stale contacts", get: (c) => c.stale_contact.enabled, set: (c, on) => {
      c.stale_contact.enabled = on;
    } },
    { label: "Require key fields", get: (c) => c.required_fields.enabled, set: (c, on) => {
      c.required_fields.enabled = on;
    } },
    { label: "Reassign owned accounts", get: (c) => c.allow_reassign_owned, set: (c, on) => {
      c.allow_reassign_owned = on;
    } }
  ];
  var INDUSTRY_TOGGLES = industries.map((name) => ({
    label: sentenceCase(name),
    get: (c) => c.industry.allow.includes(name),
    set: (c, on) => {
      c.industry.allow = on ? [...c.industry.allow, name] : c.industry.allow.filter((i) => i !== name);
    }
  }));
  var syncers = [];
  function sliderField(s) {
    const id = s.label.toLowerCase().replace(/\W+/g, "-");
    const show = (n) => `${n.toLocaleString("en-US")}${s.unit}`;
    const input = el("input", { type: "range", id, min: String(s.min), max: String(s.max), step: String(s.step) });
    const value = el("output", { for: id });
    const head = el("div", { class: "field-head" }, el("label", { for: id }, s.label), value);
    input.addEventListener("input", () => {
      s.set(v22, Number(input.value));
      update();
    });
    syncers.push(() => {
      const n = s.get(v22);
      input.value = String(n);
      input.setAttribute("aria-valuetext", show(n));
      value.textContent = show(n);
      head.classList.toggle("changed", n !== s.get(v1));
    });
    return el("div", { class: "field" }, head, input, el("div", { class: "was" }, `v1: ${show(s.get(v1))}`));
  }
  function toggleField(t) {
    const input = el("input", { type: "checkbox" });
    const row = el("label", { class: "check" }, input, t.label, el("span", { class: "was" }, `v1: ${t.get(v1) ? "on" : "off"}`));
    input.addEventListener("change", () => {
      t.set(v22, input.checked);
      update();
    });
    syncers.push(() => {
      input.checked = t.get(v22);
      row.classList.toggle("changed", t.get(v22) !== t.get(v1));
    });
    return row;
  }
  function buildControls() {
    $("fields").append(
      ...SLIDERS.map(sliderField),
      el("fieldset", {}, el("legend", {}, "Industries"), ...INDUSTRY_TOGGLES.map(toggleField)),
      el("fieldset", {}, el("legend", {}, "Checks"), ...TOGGLES.map(toggleField))
    );
    $("controls").addEventListener("submit", (e) => e.preventDefault());
    $("reset-v2").addEventListener("click", () => {
      v22 = structuredClone(v2);
      update();
    });
    $("reset-v1").addEventListener("click", () => {
      v22 = { ...structuredClone(v1), version: "v2" };
      update();
    });
  }
  function table(id, head, rows) {
    $(id).replaceChildren(
      el("thead", {}, el("tr", {}, ...head.map((h) => el("th", { scope: "col", class: h.num ? "num" : "" }, h.text)))),
      el("tbody", {}, ...rows)
    );
  }
  var signed = (n) => n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0";
  function renderSummary() {
    const { added, removed, moved, unchanged } = diff.counts;
    const cell = (label, n, cls = "") => el("div", {}, el("dt", {}, label), el("dd", { class: cls }, n));
    $("summary").replaceChildren(
      cell("Added", added, "accent"),
      cell("Removed", removed),
      cell("Moved to another rep", moved),
      cell("Unchanged", unchanged)
    );
    const rows = [
      ["Routed to a rep", "routed", false],
      ["Passed but no rep had room", "unrouted", false],
      ["Customer collisions blocked", "customer_collisions_caught", true],
      ["Stale contacts blocked", "stale_blocked", true],
      ["Duplicates blocked", "duplicates_blocked", true],
      ["Customers that would be contacted by mistake", "customers_contacted", false]
    ];
    table(
      "checks",
      [{ text: "Check" }, { text: "v1", num: true }, { text: "v2", num: true }, { text: "Change", num: true }],
      rows.map(([label, key, blocked]) => {
        const b = diff.before.summary[key];
        const a = diff.after.summary[key];
        const cls = blocked ? "num accent" : "num";
        return el("tr", {}, el("th", { scope: "row" }, label), el("td", { class: cls }, b), el("td", { class: cls }, a), el("td", { class: "num" }, signed(a - b)));
      })
    );
    const messages = [];
    if (v22.company_size.min > v22.company_size.max) messages.push("Minimum employees is above the maximum, so no account can pass.");
    const wrong = diff.after.summary.customers_contacted;
    if (wrong > 0) messages.push(`v2 would contact ${wrong} existing customer${wrong === 1 ? "" : "s"} or related account${wrong === 1 ? "" : "s"}. Choose "Contacted by mistake" in the accounts list to see them.`);
    $("message").hidden = messages.length === 0;
    $("message").textContent = messages.join(" ");
  }
  function renderReport() {
    $("report").textContent = buildReport(diff, accounts, reps, v1, v22);
    $("copy-status").textContent = "";
  }
  async function copyReport() {
    try {
      await navigator.clipboard.writeText($("report").textContent);
      $("copy-status").textContent = "Copied.";
    } catch {
      getSelection()?.selectAllChildren($("report"));
      $("copy-status").textContent = "Could not copy. The text is selected, so you can copy it yourself.";
    }
  }
  function renderReps() {
    table(
      "reps",
      [{ text: "Rep" }, { text: "Patch" }, { text: "Capacity", num: true }, { text: "v1", num: true }, { text: "v2", num: true }, { text: "Change", num: true }, { text: "v2 warning" }],
      reps.map((r, i) => {
        const b = diff.before.loads[i];
        const a = diff.after.loads[i];
        const warnings = [];
        if (a.over_capacity) warnings.push(`Over by ${a.total - a.capacity}.`);
        if (a.turned_away > 0) warnings.push(`${a.over_capacity ? "" : "Full. "}No room for ${a.turned_away}.`);
        return el(
          "tr",
          {},
          el("th", { scope: "row" }, r.name),
          el("td", {}, `${r.region}, ${r.segment.replace("_", "-")}`),
          el("td", { class: "num" }, r.capacity),
          el("td", { class: "num" }, b.total),
          el("td", { class: "num" }, a.total),
          el("td", { class: "num" }, signed(a.total - b.total)),
          el("td", {}, warnings.length ? el("strong", {}, warnings.join(" ")) : "None")
        );
      })
    );
  }
  var FILTERS = [
    { id: "changed", label: "Changed", test: (d) => d.change !== "unchanged" },
    { id: "added", label: "Added", test: (d) => d.change === "added" },
    { id: "removed", label: "Removed", test: (d) => d.change === "removed" },
    { id: "moved", label: "Moved", test: (d) => d.change === "moved" },
    { id: "noroom", label: "No rep in v2", test: (d) => d.after.status === "unrouted" },
    { id: "mistake", label: "Contacted by mistake", test: (d) => diff.after.customers_contacted_ids.includes(d.account_id) },
    { id: "all", label: "All accounts", test: () => true }
  ];
  var place = (o) => o.rep_id ? repName.get(o.rep_id) : o.status === "unrouted" ? "No rep" : "Blocked";
  function renderAccounts() {
    const select = $("filter");
    const chosen = select.value || "changed";
    select.replaceChildren(...FILTERS.map((f) => el("option", { value: f.id }, `${f.label} (${diff.accounts.filter(f.test).length})`)));
    select.value = chosen;
    const query = $("search").value.trim().toLowerCase();
    const filter = FILTERS.find((f) => f.id === chosen);
    const order = { added: 0, removed: 1, moved: 2, unchanged: 3 };
    const shown = diff.accounts.filter(filter.test).filter((d) => !query || `${byId.get(d.account_id).name} ${d.account_id}`.toLowerCase().includes(query)).sort((a, b) => order[a.change] - order[b.change] || a.account_id.localeCompare(b.account_id));
    $("count").textContent = shown.length === 0 ? "No accounts match." : `${shown.length} account${shown.length === 1 ? "" : "s"}. Select one to see why.`;
    table(
      "accounts",
      [{ text: "Account" }, { text: "Change" }, { text: "v1" }, { text: "v2" }, { text: "Why" }],
      shown.map((d) => {
        const row = el(
          "tr",
          {},
          el("th", { scope: "row" }, el("button", { type: "button", class: "link" }, byId.get(d.account_id).name)),
          el("td", { "data-label": "Change" }, sentenceCase(d.change)),
          el("td", { "data-label": "v1" }, place(d.before)),
          el("td", { "data-label": "v2" }, place(d.after)),
          el("td", { "data-label": "Why" }, readable(d.why))
        );
        row.addEventListener("click", () => openWhy(d));
        return row;
      })
    );
  }
  function openWhy(d) {
    const a = byId.get(d.account_id);
    const dialog = $("why");
    const close = el("button", { type: "button" }, "Close");
    close.addEventListener("click", () => dialog.close());
    const version = (label, o) => {
      const failed = o.trace.filter((r) => !r.pass).length;
      const text = o.status === "blocked" ? `Blocked by ${failed} rule${failed === 1 ? "" : "s"}.` : readable(`${o.status === "routed" ? `Routed to ${place(o)}` : "Passed every rule, but not routed"}. ${o.routing_reason}`);
      return el("div", {}, el("strong", {}, label), el("p", {}, text));
    };
    const verdict = (o, i) => {
      const r = o.trace[i];
      return !r.enabled ? "Off" : r.pass ? "Pass" : "Blocked";
    };
    const rules = el(
      "table",
      { class: "stack" },
      el("thead", {}, el("tr", {}, ...["Rule", "v1", "v2", "Reason"].map((h) => el("th", { scope: "col" }, h)))),
      el("tbody", {}, ...d.after.trace.map((r, i) => {
        const was = d.before.trace[i];
        const reason = el("td", { "data-label": "Reason" });
        if (was.reason === r.reason) reason.append(readable(r.reason));
        else reason.append(el("div", {}, `v1: ${readable(was.reason)}`), el("div", {}, `v2: ${readable(r.reason)}`));
        return el(
          "tr",
          {},
          el("th", { scope: "row" }, r.label),
          el("td", { "data-label": "v1" }, verdict(d.before, i)),
          el("td", { "data-label": "v2" }, verdict(d.after, i)),
          reason
        );
      }))
    );
    const facts = [
      a.id,
      a.domain ?? "no domain",
      a.industry ? sentenceCase(a.industry) : "no industry",
      a.employee_count === null ? "employee count missing" : `${a.employee_count.toLocaleString("en-US")} employees`,
      a.region ?? "no region",
      a.intent_signal === "none" ? "no signal" : `${SIGNAL_LABELS[a.intent_signal]} on ${a.intent_signal_date ?? "unknown date"}`,
      a.contact_name ? `contact ${a.contact_name}, ${a.contact_title ?? "no title"}` : "no contact",
      `owner: ${a.owner_rep_id ? repName.get(a.owner_rep_id) : "none"}`
    ];
    dialog.replaceChildren(
      el("div", { class: "dialog-head" }, el("div", {}, el("p", {}, "Why am I seeing this?"), el("h2", { id: "why-title" }, a.name)), close),
      el("p", {}, el("strong", {}, `${sentenceCase(d.change)}. `), readable(d.why)),
      el("div", { class: "versions" }, version("v1", d.before), version("v2", d.after)),
      ...a.has_open_opportunity ? [el("p", { class: "message", style: "margin: 16px 0 0" }, "This account has an open opportunity. No rule checks for that.")] : [],
      el("h3", {}, "Rule by rule"),
      rules,
      el("h3", {}, "Record (sample data)"),
      el("p", { class: "note facts" }, facts.join("; ") + ".")
    );
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  function update() {
    diff = diffPlays(accounts, reps, today, v1, v22);
    for (const sync of syncers) sync();
    renderSummary();
    renderReport();
    renderReps();
    renderAccounts();
  }
  $("today").textContent = today;
  buildControls();
  $("copy-report").addEventListener("click", copyReport);
  $("filter").addEventListener("change", renderAccounts);
  $("search").addEventListener("input", renderAccounts);
  $("why").addEventListener("click", (e) => {
    if (e.target === $("why")) $("why").close();
  });
  update();
})();
