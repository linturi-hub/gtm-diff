export type Region = "NA" | "EMEA" | "APAC";
export type Segment = "mid_market" | "enterprise";
export type IntentSignal = "none" | "pricing_page" | "trial" | "hiring_data_role";

export interface Account {
  id: string;
  name: string;
  domain: string | null;
  industry: string | null;
  employee_count: number | null;
  region: Region | null;
  parent_account_id: string | null;
  is_customer: boolean;
  has_open_opportunity: boolean;
  last_activity_date: string | null;
  contact_name: string | null;
  contact_title: string | null;
  contact_title_updated_date: string | null;
  intent_signal: IntentSignal;
  intent_signal_date: string | null;
  owner_rep_id: string | null;
}

export interface Rep {
  id: string;
  name: string;
  region: Region;
  segment: Segment;
  capacity: number;
}

export interface PlayConfig {
  version: string;
  description: string;
  company_size: { min: number; max: number };
  signal_freshness: { max_age_days: number };
  industry: { allow: string[] };
  exclude_customers: boolean;
  check_parent_child: boolean;
  check_duplicates: boolean;
  stale_contact: { enabled: boolean; max_age_days: number };
  allow_reassign_owned: boolean;
  required_fields: { enabled: boolean; fields: (keyof Account)[] };
  routing: { enterprise_min_employees: number };
}
