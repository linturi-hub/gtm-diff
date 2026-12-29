import { diffPlays } from "../src/diff.ts";
import type { AccountDiff, AccountOutcome, Diff, RunSummary } from "../src/diff.ts";
import { buildReport } from "../src/report.ts";
import { SIGNAL_LABELS } from "../src/rules.ts";
import { accounts, reps, today, v1, v2 as proposed } from "../src/sample.ts";
import type { PlayConfig } from "../src/types.ts";

const byId = new Map(accounts.map((a) => [a.id, a]));
const repName = new Map(reps.map((r) => [r.id, r.name]));
const industries = [...new Set(accounts.flatMap((a) => a.industry ?? []))].sort();

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

type Child = Node | string | number;
function el(tag: string, attrs: Record<string, string> = {}, ...children: Child[]): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children.map((c) => (typeof c === "number" ? String(c) : c)));
  return node;
}

/** The engine writes rep ids. People read names. */
const readable = (text: string) => text.replace(/\brep_\d+\b/g, (id) => repName.get(id) ?? id);
const sentenceCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1).replace(/_/g, " ");

let v2: PlayConfig = structuredClone(proposed);
let diff: Diff;

// --- Controls ---

interface Slider { label: string; unit: string; min: number; max: number; step: number; get(c: PlayConfig): number; set(c: PlayConfig, n: number): void }
interface Toggle { label: string; get(c: PlayConfig): boolean; set(c: PlayConfig, on: boolean): void }

const SLIDERS: Slider[] = [
  { label: "Minimum employees", unit: "", min: 0, max: 2000, step: 10, get: (c) => c.company_size.min, set: (c, n) => { c.company_size.min = n; } },
  { label: "Maximum employees", unit: "", min: 100, max: 10000, step: 100, get: (c) => c.company_size.max, set: (c, n) => { c.company_size.max = n; } },
  { label: "Signal window", unit: " days", min: 1, max: 90, step: 1, get: (c) => c.signal_freshness.max_age_days, set: (c, n) => { c.signal_freshness.max_age_days = n; } },
  { label: "Contact title age limit", unit: " days", min: 10, max: 270, step: 5, get: (c) => c.stale_contact.max_age_days, set: (c, n) => { c.stale_contact.max_age_days = n; } },
  { label: "Enterprise starts at", unit: " employees", min: 200, max: 3000, step: 50, get: (c) => c.routing.enterprise_min_employees, set: (c, n) => { c.routing.enterprise_min_employees = n; } },
];

const TOGGLES: Toggle[] = [
  { label: "Exclude customers", get: (c) => c.exclude_customers, set: (c, on) => { c.exclude_customers = on; } },
  { label: "Check parent and child", get: (c) => c.check_parent_child, set: (c, on) => { c.check_parent_child = on; } },
  { label: "Block duplicates", get: (c) => c.check_duplicates, set: (c, on) => { c.check_duplicates = on; } },
  { label: "Block stale contacts", get: (c) => c.stale_contact.enabled, set: (c, on) => { c.stale_contact.enabled = on; } },
  { label: "Require key fields", get: (c) => c.required_fields.enabled, set: (c, on) => { c.required_fields.enabled = on; } },
  { label: "Reassign owned accounts", get: (c) => c.allow_reassign_owned, set: (c, on) => { c.allow_reassign_owned = on; } },
];

const INDUSTRY_TOGGLES: Toggle[] = industries.map((name) => ({
  label: sentenceCase(name),
  get: (c) => c.industry.allow.includes(name),
  set: (c, on) => { c.industry.allow = on ? [...c.industry.allow, name] : c.industry.allow.filter((i) => i !== name); },
}));

/** Each control registers a function that copies the current v2 value into the page. */
const syncers: (() => void)[] = [];

function sliderField(s: Slider): HTMLElement {
  const id = s.label.toLowerCase().replace(/\W+/g, "-");
  const show = (n: number) => `${n.toLocaleString("en-US")}${s.unit}`;
  const input = el("input", { type: "range", id, min: String(s.min), max: String(s.max), step: String(s.step) }) as HTMLInputElement;
  const value = el("output", { for: id });
  const head = el("div", { class: "field-head" }, el("label", { for: id }, s.label), value);
  input.addEventListener("input", () => { s.set(v2, Number(input.value)); update(); });
  syncers.push(() => {
    const n = s.get(v2);
    input.value = String(n);
    input.setAttribute("aria-valuetext", show(n));
    value.textContent = show(n);
    head.classList.toggle("changed", n !== s.get(v1));
  });
  return el("div", { class: "field" }, head, input, el("div", { class: "was" }, `v1: ${show(s.get(v1))}`));
}

function toggleField(t: Toggle): HTMLElement {
  const input = el("input", { type: "checkbox" }) as HTMLInputElement;
  const row = el("label", { class: "check" }, input, t.label, el("span", { class: "was" }, `v1: ${t.get(v1) ? "on" : "off"}`));
  input.addEventListener("change", () => { t.set(v2, input.checked); update(); });
  syncers.push(() => {
    input.checked = t.get(v2);
    row.classList.toggle("changed", t.get(v2) !== t.get(v1));
  });
  return row;
}

function buildControls(): void {
  $("fields").append(
    ...SLIDERS.map(sliderField),
    el("fieldset", {}, el("legend", {}, "Industries"), ...INDUSTRY_TOGGLES.map(toggleField)),
    el("fieldset", {}, el("legend", {}, "Checks"), ...TOGGLES.map(toggleField)),
  );
  $("controls").addEventListener("submit", (e) => e.preventDefault());
  $("reset-v2").addEventListener("click", () => { v2 = structuredClone(proposed); update(); });
  $("reset-v1").addEventListener("click", () => { v2 = { ...structuredClone(v1), version: "v2" }; update(); });
}

// --- Results ---

function table(id: string, head: { text: string; num?: boolean }[], rows: Node[]): void {
  $(id).replaceChildren(
    el("thead", {}, el("tr", {}, ...head.map((h) => el("th", { scope: "col", class: h.num ? "num" : "" }, h.text)))),
    el("tbody", {}, ...rows),
  );
}

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `\u2212${-n}` : "0");

function renderSummary(): void {
  const { added, removed, moved, unchanged } = diff.counts;
  const cell = (label: string, n: number, cls = "") => el("div", {}, el("dt", {}, label), el("dd", { class: cls }, n));
  $("summary").replaceChildren(
    cell("Added", added, "accent"), cell("Removed", removed), cell("Moved to another rep", moved), cell("Unchanged", unchanged),
  );

  const rows: [string, keyof RunSummary, boolean][] = [
    ["Routed to a rep", "routed", false],
    ["Passed but no rep had room", "unrouted", false],
    ["Customer collisions blocked", "customer_collisions_caught", true],
    ["Stale contacts blocked", "stale_blocked", true],
    ["Duplicates blocked", "duplicates_blocked", true],
    ["Customers that would be contacted by mistake", "customers_contacted", false],
  ];
  table("checks", [{ text: "Check" }, { text: "v1", num: true }, { text: "v2", num: true }, { text: "Change", num: true }],
    rows.map(([label, key, blocked]) => {
      const b = diff.before.summary[key];
      const a = diff.after.summary[key];
      const cls = blocked ? "num accent" : "num";
      return el("tr", {}, el("th", { scope: "row" }, label), el("td", { class: cls }, b), el("td", { class: cls }, a), el("td", { class: "num" }, signed(a - b)));
    }));

  const messages: string[] = [];
  if (v2.company_size.min > v2.company_size.max) messages.push("Minimum employees is above the maximum, so no account can pass.");
  const wrong = diff.after.summary.customers_contacted;
  if (wrong > 0) messages.push(`v2 would contact ${wrong} existing customer${wrong === 1 ? "" : "s"} or related account${wrong === 1 ? "" : "s"}. Choose "Contacted by mistake" in the accounts list to see them.`);
  $("message").hidden = messages.length === 0;
  $("message").textContent = messages.join(" ");
}

function renderReport(): void {
  $("report").textContent = buildReport(diff, accounts, reps, v1, v2);
  $("copy-status").textContent = "";
}

async function copyReport(): Promise<void> {
  try {
    await navigator.clipboard.writeText($("report").textContent!);
    $("copy-status").textContent = "Copied.";
  } catch {
    // Clipboard access can be refused. Select the text so it can be copied by hand.
    getSelection()?.selectAllChildren($("report"));
    $("copy-status").textContent = "Could not copy. The text is selected, so you can copy it yourself.";
  }
}

function renderReps(): void {
  table("reps",
    [{ text: "Rep" }, { text: "Patch" }, { text: "Capacity", num: true }, { text: "v1", num: true }, { text: "v2", num: true }, { text: "Change", num: true }, { text: "v2 warning" }],
    reps.map((r, i) => {
      const b = diff.before.loads[i];
      const a = diff.after.loads[i];
      const warnings: string[] = [];
      if (a.over_capacity) warnings.push(`Over by ${a.total - a.capacity}.`);
      if (a.turned_away > 0) warnings.push(`${a.over_capacity ? "" : "Full. "}No room for ${a.turned_away}.`);
      return el("tr", {},
        el("th", { scope: "row" }, r.name),
        el("td", {}, `${r.region}, ${r.segment.replace("_", "-")}`),
        el("td", { class: "num" }, r.capacity), el("td", { class: "num" }, b.total), el("td", { class: "num" }, a.total),
        el("td", { class: "num" }, signed(a.total - b.total)),
        el("td", {}, warnings.length ? el("strong", {}, warnings.join(" ")) : "None"));
    }));
}

const FILTERS: { id: string; label: string; test(d: AccountDiff): boolean }[] = [
  { id: "changed", label: "Changed", test: (d) => d.change !== "unchanged" },
  { id: "added", label: "Added", test: (d) => d.change === "added" },
  { id: "removed", label: "Removed", test: (d) => d.change === "removed" },
  { id: "moved", label: "Moved", test: (d) => d.change === "moved" },
  { id: "noroom", label: "No rep in v2", test: (d) => d.after.status === "unrouted" },
  { id: "mistake", label: "Contacted by mistake", test: (d) => diff.after.customers_contacted_ids.includes(d.account_id) },
  { id: "all", label: "All accounts", test: () => true },
];

const place = (o: AccountOutcome) => (o.rep_id ? repName.get(o.rep_id)! : o.status === "unrouted" ? "No rep" : "Blocked");

function renderAccounts(): void {
  const select = $<HTMLSelectElement>("filter");
  const chosen = select.value || "changed";
  select.replaceChildren(...FILTERS.map((f) => el("option", { value: f.id }, `${f.label} (${diff.accounts.filter(f.test).length})`)));
  select.value = chosen;

  const query = $<HTMLInputElement>("search").value.trim().toLowerCase();
  const filter = FILTERS.find((f) => f.id === chosen)!;
  const order = { added: 0, removed: 1, moved: 2, unchanged: 3 };
  const shown = diff.accounts
    .filter(filter.test)
    .filter((d) => !query || `${byId.get(d.account_id)!.name} ${d.account_id}`.toLowerCase().includes(query))
    .sort((a, b) => order[a.change] - order[b.change] || a.account_id.localeCompare(b.account_id));

  $("count").textContent = shown.length === 0
    ? "No accounts match."
    : `${shown.length} account${shown.length === 1 ? "" : "s"}. Select one to see why.`;
  table("accounts", [{ text: "Account" }, { text: "Change" }, { text: "v1" }, { text: "v2" }, { text: "Why" }],
    shown.map((d) => {
      const row = el("tr", {},
        el("th", { scope: "row" }, el("button", { type: "button", class: "link" }, byId.get(d.account_id)!.name)),
        el("td", { "data-label": "Change" }, sentenceCase(d.change)),
        el("td", { "data-label": "v1" }, place(d.before)),
        el("td", { "data-label": "v2" }, place(d.after)),
        el("td", { "data-label": "Why" }, readable(d.why)));
      row.addEventListener("click", () => openWhy(d));
      return row;
    }));
}

// --- "Why am I seeing this?" panel ---

function openWhy(d: AccountDiff): void {
  const a = byId.get(d.account_id)!;
  const dialog = $<HTMLDialogElement>("why");
  const close = el("button", { type: "button" }, "Close");
  close.addEventListener("click", () => dialog.close());

  const version = (label: string, o: AccountOutcome) => {
    const failed = o.trace.filter((r) => !r.pass).length;
    const text = o.status === "blocked"
      ? `Blocked by ${failed} rule${failed === 1 ? "" : "s"}.`
      : readable(`${o.status === "routed" ? `Routed to ${place(o)}` : "Passed every rule, but not routed"}. ${o.routing_reason}`);
    return el("div", {}, el("strong", {}, label), el("p", {}, text));
  };
  const verdict = (o: AccountOutcome, i: number) => {
    const r = o.trace[i];
    return !r.enabled ? "Off" : r.pass ? "Pass" : "Blocked";
  };

  const rules = el("table", { class: "stack" },
    el("thead", {}, el("tr", {}, ...["Rule", "v1", "v2", "Reason"].map((h) => el("th", { scope: "col" }, h)))),
    el("tbody", {}, ...d.after.trace.map((r, i) => {
      const was = d.before.trace[i];
      const reason = el("td", { "data-label": "Reason" });
      if (was.reason === r.reason) reason.append(readable(r.reason));
      else reason.append(el("div", {}, `v1: ${readable(was.reason)}`), el("div", {}, `v2: ${readable(r.reason)}`));
      return el("tr", {},
        el("th", { scope: "row" }, r.label),
        el("td", { "data-label": "v1" }, verdict(d.before, i)),
        el("td", { "data-label": "v2" }, verdict(d.after, i)),
        reason);
    })));

  const facts = [
    a.id,
    a.domain ?? "no domain",
    a.industry ? sentenceCase(a.industry) : "no industry",
    a.employee_count === null ? "employee count missing" : `${a.employee_count.toLocaleString("en-US")} employees`,
    a.region ?? "no region",
    a.intent_signal === "none" ? "no signal" : `${SIGNAL_LABELS[a.intent_signal]} on ${a.intent_signal_date ?? "unknown date"}`,
    a.contact_name ? `contact ${a.contact_name}, ${a.contact_title ?? "no title"}` : "no contact",
    `owner: ${a.owner_rep_id ? repName.get(a.owner_rep_id) : "none"}`,
  ];

  dialog.replaceChildren(
    el("div", { class: "dialog-head" }, el("div", {}, el("p", {}, "Why am I seeing this?"), el("h2", { id: "why-title" }, a.name)), close),
    el("p", {}, el("strong", {}, `${sentenceCase(d.change)}. `), readable(d.why)),
    el("div", { class: "versions" }, version("v1", d.before), version("v2", d.after)),
    ...(a.has_open_opportunity ? [el("p", { class: "message", style: "margin: 16px 0 0" }, "This account has an open opportunity. No rule checks for that.")] : []),
    el("h3", {}, "Rule by rule"),
    rules,
    el("h3", {}, "Record (sample data)"),
    el("p", { class: "note facts" }, facts.join("; ") + "."),
  );
  dialog.showModal();
  dialog.scrollTop = 0;
}

// --- Start ---

function update(): void {
  diff = diffPlays(accounts, reps, today, v1, v2);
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
$("why").addEventListener("click", (e) => { if (e.target === $("why")) $<HTMLDialogElement>("why").close(); });
update();
