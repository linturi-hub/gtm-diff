# gtm-diff

A sales play is a set of rules that decides which accounts go to which BDR. Changing a rule moves accounts around, and it is hard to tell which ones by reading the rule. This tool runs the current rules (v1) and a proposed version (v2) on the same accounts and lists what would change: who is added, removed or moved, how each rep's workload shifts, which customers would be contacted by mistake, and why.

Page: https://linturi-hub.github.io/gtm-diff/

It runs entirely on sample data. It makes no network calls and changes nothing outside the page.

## Running it

Needs Node 22.18 or later.

```
npm install
npm test            # rules, routing, diff, regression
npm run typecheck
npm run build       # rebuilds docs/ from page/ and src/
npm run export      # rewrites expected/results.json
npm run data        # rewrites data/accounts.json (same output every time)
```

To see the page locally, open `docs/index.html` in a browser.

## How a play runs

1. **Rules.** Each account goes through nine checks in `src/rules.ts`: company size, signal freshness, industry, existing customer, customer in the parent/child chain, duplicate record, stale contact, existing owner, and required fields. All nine always run, so the trace shows every reason and not just the first. Limits are inclusive: with a 14-day window, a signal 14 days old passes and 15 fails.
2. **Routing.** Accounts that pass are sorted by signal (trial, then pricing page, then hiring), then by newest signal, then by id. Each goes to a rep with the same region and segment (`src/routing.ts`). If two reps share a patch, the account id picks which one is tried first, so adding one account does not reshuffle everyone. Accounts a rep already owns count towards capacity. When a patch is full, the account is reported as unrouted.
3. **Diff.** `src/diff.ts` runs both versions and compares the result for each account.

The page also writes a short change report: one paragraph built from fixed templates in `src/report.ts`, with a button to copy it.

An account can be removed even though v2 only loosens the rules. It still passes, but higher-priority accounts have taken the last places. The proposed v2 has two of these.

Thresholds and switches are in `config/play.v1.json` and `config/play.v2.json`. The proposed v2 lowers the minimum size from 200 to 100 employees and widens the signal window from 14 to 30 days.

A check that is switched off passes every account, but the trace still says what it would have caught. The "contacted by mistake" count ignores the switches, so turning off the customer checks shows up there.

The counts for customer collisions, stale contacts and duplicates only include accounts that met the size, signal and industry rules. An account that was never a target is not counted as a problem caught.

## Tests

The regression test compares the current output with `expected/results.json`. If a result changes on purpose, run `npm run export` and review the diff of that file before committing. Running it without looking defeats the test.

`docs/` is committed because GitHub Pages serves it. No test checks that it is up to date, so run `npm run build` after changing `src/`, `config/`, `data/` or `page/`.

## The data

All made up: 200 accounts and 8 reps, written by `scripts/generate-data.ts` with a fixed seed. Domains end in `.example`, which is reserved and cannot be registered. "Today" is fixed at 2026-12-01 in `data/accounts.json`.

The first 40 accounts are deliberate edge cases: subsidiaries of customers, the same company entered twice, values exactly on a limit, missing fields, a parent id that does not exist, and accounts that already have an owner. The rest are random filler.

## What it cannot see

- Real Salesforce, Clay or Outreach data. There are no integrations.
- Any company's real routing rules. The rules, limits and capacities here are my own guesses at something reasonable.
- Whether a rule change is a good idea. It shows what moves, not what converts.

## What would break it

- **Duplicates spelled differently.** Matching is exact after cleaning up the domain and name. "Acme Tools" and "Acme Tooling" on different domains are missed. Two unrelated companies with the same name are wrongly matched. `acme.com` and `acme.co.uk` only match if the names do.
- **Wrong or missing parent ids.** The family check follows parent links up and down. It does not look at siblings, so two subsidiaries of the same non-customer parent are not linked.
- **Open opportunities.** The data has the field and the account panel mentions it, but no rule blocks on it.
- **Accounts without a digit in their id.** The id picks which rep is tried first, so real CRM ids would need a proper hash.
- **Uneven patches.** An account is never sent to a rep outside its region and segment, even if that rep has room.
- **Large data.** The page reruns everything on each change. That is fine for 200 accounts and untested for many thousands.
