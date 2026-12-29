// The sample data and the two committed configs, typed.
import accountsFile from "../data/accounts.json" with { type: "json" };
import repsFile from "../data/reps.json" with { type: "json" };
import playV1 from "../config/play.v1.json" with { type: "json" };
import playV2 from "../config/play.v2.json" with { type: "json" };
import type { Account, PlayConfig, Rep } from "./types.ts";

export const today: string = accountsFile.today;
export const accounts = accountsFile.accounts as Account[];
export const reps = repsFile.reps as Rep[];
export const v1 = playV1 as PlayConfig;
export const v2 = playV2 as PlayConfig;
