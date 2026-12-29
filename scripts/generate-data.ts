// Writes data/accounts.json. Everything here is made up. The random generator is
// seeded, so running this again produces the same file byte for byte.
import { writeFileSync } from "node:fs";
import type { Account, IntentSignal, Region } from "../src/types.ts";

const TODAY = "2026-12-01";
const TOTAL = 200;

let seed = 20261201;
function random(): number {
  // mulberry32
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)];
const chance = (p: number) => random() < p;

function daysAgo(days: number): string {
  return new Date(Date.parse(TODAY) - days * 86_400_000).toISOString().slice(0, 10);
}

const FIRST = ["Ada", "Bram", "Celia", "Dov", "Esme", "Farid", "Greta", "Hugo", "Ines", "Jonah", "Kaia", "Lior", "Mina", "Nils", "Orla", "Pavel", "Rosa", "Sami", "Tova", "Yusuf"];
const LAST = ["Abernook", "Birchfeld", "Calderon", "Dunmarrow", "Eskelind", "Farrowby", "Greywell", "Holmquist", "Iverdale", "Jessamin", "Kettering", "Lomaxley", "Merridew", "Norgate", "Okonwell", "Pellworth"];
const TITLES = ["VP Data", "Head of Analytics", "Director of Data Engineering", "Chief Data Officer", "Data Platform Lead", "VP Engineering", "Head of BI"];
const PREFIX = ["Aldermoss", "Bexhollow", "Cindravale", "Dapplewick", "Elmsgrave", "Fennimark", "Gorsefield", "Hobbenridge", "Ivoreth", "Junivale", "Kestermoor", "Larkhelm", "Mossgarth", "Nettlebay", "Oakenspur", "Pillowmere", "Quarrendale", "Rookhampton", "Saltmarrow", "Thistlebourne", "Umberlock", "Vexmoor", "Wrenfold", "Yarrowgate", "Zephyrine"];
const SUFFIX: Record<string, string[]> = {
  software: ["Software", "Cloud", "Platforms"],
  fintech: ["Payments", "Ledger"],
  healthcare: ["Health", "Diagnostics"],
  logistics: ["Freight", "Logistics"],
  retail: ["Retail", "Outfitters"],
  manufacturing: ["Industries", "Components"],
  education: ["Learning"],
};
const INDUSTRIES = ["software", "software", "software", "fintech", "fintech", "healthcare", "healthcare", "logistics", "logistics", "retail", "manufacturing", "education"];

const accounts: Account[] = [];

function add(name: string, fields: Partial<Account> = {}): void {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  accounts.push({
    id: `acc_${String(accounts.length + 1).padStart(3, "0")}`,
    name,
    // .example is reserved, so none of these can be a real company's site.
    domain: `${slug}.example`,
    industry: "software",
    employee_count: 600,
    region: "NA",
    parent_account_id: null,
    is_customer: false,
    has_open_opportunity: false,
    last_activity_date: daysAgo(12),
    contact_name: `${pick(FIRST)} ${pick(LAST)}`,
    contact_title: pick(TITLES),
    contact_title_updated_date: daysAgo(30),
    intent_signal: "pricing_page",
    intent_signal_date: daysAgo(5),
    owner_rep_id: null,
    ...fields,
  });
}

// --- Deliberate messy cases. Tests refer to these ids, so keep the order. ---

// Company families where one member is a customer.
add("Halvern Group", { is_customer: true, owner_rep_id: "rep_3", employee_count: 3200 }); // 001
add("Halvern Logistics", { parent_account_id: "acc_001", industry: "logistics" }); // 002 child of a customer
add("Halvern Route Planning", { parent_account_id: "acc_002", industry: "logistics", employee_count: 240 }); // 003 grandchild
add("Tessaly Holdings", { region: "EMEA", employee_count: 2400 }); // 004 parent of a customer
add("Tessaly Health", { region: "EMEA", parent_account_id: "acc_004", is_customer: true, industry: "healthcare", owner_rep_id: "rep_4" }); // 005
// Same company entered twice.
add("Brindlemark Software Inc.", { domain: "brindlemark-software.example" }); // 006
add("Brindlemark Software", { domain: "www.brindlemarksoftware.example", last_activity_date: daysAgo(40) }); // 007
add("Corvale Systems", { is_customer: true, owner_rep_id: "rep_2" }); // 008
add("Corvale Systems LLC", { domain: "corvale.example" }); // 009 copy of a customer, not marked as one
add("Ostrevane", { region: "EMEA" }); // 010
add("Ostrevane Technologies", { region: "EMEA", domain: "https://Ostrevane.example/", last_activity_date: daysAgo(60) }); // 011
// On or next to a threshold.
add("Pennywhistle Labs", { employee_count: 200 }); // 012 v1 minimum
add("Marrowstone Data", { employee_count: 199 }); // 013
add("Fallowmere Apps", { employee_count: 100 }); // 014 v2 minimum
add("Duskwater Tools", { employee_count: 99 }); // 015
add("Grandlethorpe Systems", { employee_count: 5000 }); // 016 maximum
add("Hexelbury Systems", { employee_count: 5001 }); // 017
add("Inkerfold Cloud", { intent_signal_date: daysAgo(14) }); // 018 v1 signal window
add("Jackdawe Cloud", { intent_signal_date: daysAgo(15) }); // 019
add("Kilnshire Cloud", { intent_signal_date: daysAgo(30), region: "APAC" }); // 020 v2 signal window
add("Lanternock Cloud", { intent_signal_date: daysAgo(31), region: "APAC" }); // 021
add("Mistlebrook Analytics", { contact_title_updated_date: daysAgo(90) }); // 022 contact age limit
add("Nightjarrow Analytics", { contact_title_updated_date: daysAgo(91) }); // 023
add("Oxbarrow Payments", { employee_count: 999, industry: "fintech", region: "EMEA" }); // 024 segment cut-off
add("Pipistrelle Payments", { employee_count: 1000, industry: "fintech", region: "EMEA" }); // 025
// Already owned.
add("Quenchwood Freight", { industry: "logistics", owner_rep_id: "rep_1" }); // 026
add("Ravelstoke Freight", { industry: "logistics", owner_rep_id: "rep_8", region: "APAC", employee_count: 1800 }); // 027
// Missing or broken fields.
add("Sorrelcote Health", { industry: "healthcare", employee_count: null }); // 028
add("Tumblewold Health", { industry: "healthcare", region: null }); // 029
add("Undercroftly Health", { industry: "healthcare", contact_name: null, contact_title: null, contact_title_updated_date: null }); // 030
add("Vintnerstow Software", { domain: null }); // 031
add("Wickenmoor", { industry: null }); // 032
add("Yewbarrow Cloud", { intent_signal_date: null }); // 033
add("Zinnowitz Cloud", { parent_account_id: "acc_999" }); // 034 parent id that does not exist
// Problems that only show up once v2 widens the rules.
add("Halvern Spares", { parent_account_id: "acc_001", employee_count: 140 }); // 035
add("Corvale Labs", { parent_account_id: "acc_008", intent_signal_date: daysAgo(22) }); // 036
add("Peverstone Ledger", { industry: "fintech", employee_count: 130 }); // 037
add("Peverstone Ledger Ltd", { industry: "fintech", employee_count: 130, domain: "peverstone-ledger-uk.example", last_activity_date: daysAgo(70) }); // 038
add("Swithenbank Diagnostics", { industry: "healthcare", employee_count: 150, contact_title_updated_date: daysAgo(130) }); // 039
add("Averholt Platforms", { has_open_opportunity: true }); // 040

// --- Ordinary filler up to TOTAL. ---

const REP_FOR: Record<Region, { mid: string[]; ent: string[] }> = {
  NA: { mid: ["rep_1", "rep_2"], ent: ["rep_3"] },
  EMEA: { mid: ["rep_4", "rep_5"], ent: ["rep_6"] },
  APAC: { mid: ["rep_7"], ent: ["rep_8"] },
};
const usedNames = new Set<string>();

while (accounts.length < TOTAL) {
  const industry = pick(INDUSTRIES);
  const name = `${pick(PREFIX)} ${pick(SUFFIX[industry])}`;
  if (usedNames.has(name)) continue;
  usedNames.add(name);

  const region: Region = pick(["NA", "NA", "NA", "NA", "EMEA", "EMEA", "EMEA", "APAC", "APAC"] as const);
  const employees = Math.round(Math.exp(Math.log(50) + random() * (Math.log(7000) - Math.log(50))));
  const signal: IntentSignal = chance(0.22) ? "none" : pick(["pricing_page", "trial", "hiring_data_role"] as const);
  const signalAge = chance(0.5) ? int(0, 14) : chance(0.55) ? int(15, 30) : int(31, 80);
  const customer = chance(0.09);
  const owners = employees >= 1000 ? REP_FOR[region].ent : REP_FOR[region].mid;

  add(name, {
    industry,
    region,
    employee_count: chance(0.02) ? null : employees,
    is_customer: customer,
    has_open_opportunity: !customer && chance(0.06),
    last_activity_date: chance(0.05) ? null : daysAgo(int(1, 200)),
    contact_title_updated_date: daysAgo(chance(0.8) ? int(3, 90) : int(91, 260)),
    intent_signal: signal,
    intent_signal_date: signal === "none" ? null : daysAgo(signalAge),
    owner_rep_id: customer || chance(0.12) ? pick(owners) : null,
  });
}

const lines = accounts.map((a) => "    " + JSON.stringify(a)).join(",\n");
writeFileSync(
  new URL("../data/accounts.json", import.meta.url),
  `{\n  "label": "sample data",\n  "note": "All companies, domains and people are fictional.",\n  "today": "${TODAY}",\n  "accounts": [\n${lines}\n  ]\n}\n`,
);
console.log(`Wrote ${accounts.length} sample accounts.`);
