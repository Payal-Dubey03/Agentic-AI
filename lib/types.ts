import type { OpportunityCategory } from "@/config/sources";

export type OpportunityType =
  | "Internship"
  | "Hackathon"
  | "Competition"
  | "Scholarship"
  | "Fellowship"
  | "Open Source";

export type OpportunityMode =
  | "Online"
  | "In-person"
  | "Hybrid"
  | "Remote"
  | "Unknown";

export interface UnderstandingResult {
  categories: OpportunityCategory[];
  keywords: string[];
  skills: string[];
  level: string;
  location_preference: string;
  search_queries: string[];
}

export interface TinyFishSearchResult {
  position: number;
  title: string;
  snippet: string;
  url: string;
  site_name?: string;
  date?: string;
}

export interface TriageItem {
  url: string;
  reason: string;
}

export type SourceFetchStatus = "ok" | "thin" | "failed" | "unused";

export interface SourceReport {
  name: string;
  domain: string;
  category: OpportunityCategory;
  jsHeavy: boolean;
  status: SourceFetchStatus;
  count: number;
}

export interface OpportunityItem {
  id: string;
  title: string;
  organization: string;
  type: OpportunityType;
  mode: OpportunityMode;
  location: string;
  deadline_text: string;
  deadline_iso: string | null;
  eligibility: string;
  stipend_or_prize: string | null;
  link: string;
  evidence: string;
  keyword_matches: string[];
  fit_score: number;
  why_it_fits: string;
  source_name: string;
}

export type PipelineStage =
  | "understanding"
  | "searching"
  | "reading"
  | "matching"
  | "done"
  | "error";

export type RadarSSEEvent =
  | { type: "stage"; stage: PipelineStage; message: string }
  | { type: "understood"; data: UnderstandingResult }
  | { type: "reading_page"; url: string; label: string; status: "fetching" | "ok" | "thin" | "failed" }
  | { type: "sources"; sources: SourceReport[] }
  | { type: "results"; opportunities: OpportunityItem[]; sources: SourceReport[]; totalExtracted: number; droppedExpired: number }
  | { type: "error"; message: string };
