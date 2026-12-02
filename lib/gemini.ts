import { GoogleGenAI } from "@google/genai";
import {
  OPPORTUNITY_CATEGORIES,
  type OpportunityCategory,
} from "@/config/sources";
import type {
  OpportunityItem,
  OpportunityMode,
  OpportunityType,
  TinyFishSearchResult,
  TriageItem,
  UnderstandingResult,
} from "./types";

const OPENROUTER_ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const DEFAULT_OPENROUTER_MODEL = "openrouter/free";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableError(statusOrErr: unknown): boolean {
  const msg = (
    statusOrErr instanceof Error ? statusOrErr.message : String(statusOrErr)
  ).toLowerCase();
  return (
    msg.includes("503") ||
    msg.includes("502") ||
    msg.includes("unavailable") ||
    msg.includes("high demand") ||
    msg.includes("429") ||
    msg.includes("resource_exhausted") ||
    msg.includes("rate limit") ||
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("aborted") ||
    msg.includes("fetch failed") ||
    msg.includes("econnreset") ||
    msg.includes("etimedout")
  );
}

async function callOpenRouter(prompt: string): Promise<string | undefined> {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY is missing in .env.local");
  }
  const primaryModel = process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL;
  const modelsToTry =
    primaryModel === DEFAULT_OPENROUTER_MODEL
      ? [DEFAULT_OPENROUTER_MODEL, "meta-llama/llama-3.3-70b-instruct:free"]
      : [primaryModel, DEFAULT_OPENROUTER_MODEL];

  let lastError: unknown;

  for (const currentModel of modelsToTry) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(OPENROUTER_ENDPOINT, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": "http://localhost:3000",
            "X-Title": "Opportunity Radar",
          },
          body: JSON.stringify({
            model: currentModel,
            messages: [
              {
                role: "system",
                content:
                  "You are a precise JSON-only assistant. Respond with valid JSON only, with no extra commentary or markdown.",
              },
              { role: "user", content: prompt },
            ],
            temperature: 0.2,
          }),
          signal: AbortSignal.timeout(90_000),
        });

        if (res.status === 401) {
          throw new Error("401: Your OpenRouter API key looks wrong");
        }
        if (res.status === 402) {
          throw new Error("402: OpenRouter credits exhausted");
        }
        if (res.status === 429 || res.status === 502 || res.status === 503) {
          const errText = await res.text().catch(() => "");
          lastError = new Error(`${res.status}: ${errText.slice(0, 200)}`);
          const delayMs = 2000 * (attempt + 1);
          console.warn(
            `[OpenRouter] ${currentModel} HTTP ${res.status} (attempt ${attempt + 1}/3), retrying in ${delayMs}ms...`
          );
          await sleep(delayMs);
          continue;
        }
        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          lastError = new Error(`OpenRouter HTTP ${res.status}: ${errText.slice(0, 200)}`);
          console.warn(`[OpenRouter] ${currentModel} failed (${res.status}), trying fallback...`);
          break;
        }

        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content;
        if (typeof content === "string" && content.trim()) {
          return content;
        }
        lastError = new Error("Empty response from OpenRouter");
      } catch (err) {
        lastError = err;
        if (!isRetryableError(err)) {
          throw err;
        }
        const delayMs = 2000 * (attempt + 1);
        console.warn(
          `[OpenRouter] ${currentModel} transient error (attempt ${attempt + 1}/3), retrying in ${delayMs}ms...`
        );
        await sleep(delayMs);
      }
    }
  }

  throw lastError;
}

async function generateJsonWithRetry(prompt: string): Promise<string | undefined> {
  if (process.env.OPENROUTER_API_KEY?.trim()) {
    return callOpenRouter(prompt);
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY or GEMINI_API_KEY is missing in .env.local");
  }
  const model = process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash";
  const ai = new GoogleGenAI({ apiKey });

  const response = await ai.models.generateContent({
    model,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
    },
  });
  return response.text;
}

function safeParseJson<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    const cleaned = raw
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/```$/i, "")
      .trim();
    try {
      return JSON.parse(cleaned) as T;
    } catch {
      // Extract first JSON array or object if wrapped in prose
      const arrStart = cleaned.indexOf("[");
      const arrEnd = cleaned.lastIndexOf("]");
      const objStart = cleaned.indexOf("{");
      const objEnd = cleaned.lastIndexOf("}");

      const useArray =
        arrStart !== -1 &&
        arrEnd > arrStart &&
        (objStart === -1 || arrStart < objStart);

      const slice = useArray
        ? cleaned.slice(arrStart, arrEnd + 1)
        : objStart !== -1 && objEnd > objStart
          ? cleaned.slice(objStart, objEnd + 1)
          : "";

      if (slice) {
        try {
          return JSON.parse(slice) as T;
        } catch (err) {
          console.error("[LLM] Failed to parse extracted JSON:", slice.slice(0, 300), err);
          return fallback;
        }
      }
      console.error("[LLM] Failed to parse JSON:", raw.slice(0, 300));
      return fallback;
    }
  }
}

export async function understandUser(params: {
  lookingFor: string;
  profile: string;
  selectedCategory: string;
  today: string;
}): Promise<UnderstandingResult> {

  const categoryHint =
    params.selectedCategory && params.selectedCategory !== "All"
      ? `The user explicitly selected the category "${params.selectedCategory}". Prioritize it in categories.`
      : `Choose the most relevant categories from: ${OPPORTUNITY_CATEGORIES.join(", ")}.`;

  const prompt = `You are an academic & career opportunity advisor for Indian college students.
Today's date is ${params.today}.

User is looking for: "${params.lookingFor}"
User profile: "${params.profile}"
${categoryHint}

Return a JSON object with this exact shape:
{
  "categories": ["...from: ${OPPORTUNITY_CATEGORIES.join(" | ")}..."],
  "keywords": ["5-8 specific keywords, e.g. machine learning, NLP, Python, stipend"],
  "skills": ["skills extracted from profile/query"],
  "level": "1st year | 2nd year | 3rd year | final year | graduate",
  "location_preference": "remote | <city> | any",
  "search_queries": [
    "5 short, specific search queries combining keywords with opportunity words like 'internship apply', 'hackathon registration open', 'scholarship 2026-27 last date', 'fellowship 2027 apply'"
  ]
}`;

  const rawText = await generateJsonWithRetry(prompt);

  const parsed = safeParseJson<Partial<UnderstandingResult>>(rawText, {});
  const validCategories = (parsed.categories ?? []).filter(
    (c): c is OpportunityCategory =>
      (OPPORTUNITY_CATEGORIES as readonly string[]).includes(c)
  );

  return {
    categories:
      validCategories.length > 0
        ? validCategories
        : params.selectedCategory && params.selectedCategory !== "All"
          ? [params.selectedCategory as OpportunityCategory]
          : ["Internships", "Hackathons"],
    keywords: Array.isArray(parsed.keywords) ? parsed.keywords.slice(0, 8) : [],
    skills: Array.isArray(parsed.skills) ? parsed.skills : [],
    level: parsed.level || "3rd year",
    location_preference: parsed.location_preference || "any",
    search_queries: Array.isArray(parsed.search_queries)
      ? parsed.search_queries.slice(0, 5)
      : [params.lookingFor],
  };
}

export async function triageSearchResults(params: {
  results: TinyFishSearchResult[];
  keywords: string[];
  today: string;
}): Promise<TriageItem[]> {
  if (params.results.length === 0) return [];

  const compactResults = params.results.map((r, idx) => ({
    index: idx,
    title: r.title,
    snippet: r.snippet?.slice(0, 240) ?? "",
    url: r.url,
    date: r.date ?? null,
  }));

  const prompt = `You are triaging web search results for an Indian college student looking for: ${params.keywords.join(", ")}.
Today's date is ${params.today}.

Pick up to 8 of the most promising URLs that look like a SPECIFIC opportunity page or a live listing page.
Reject listicles ("top 10", "best", "how to", "tips"), news recaps, winners/results pages, and anything clearly past its date.

Search results:
${JSON.stringify(compactResults, null, 2)}

Return a JSON array of max 8 objects:
[{ "url": "https://...", "reason": "short reason why this is promising" }]`;

  const rawText = await generateJsonWithRetry(prompt);

  const parsed = safeParseJson<TriageItem[]>(rawText, []);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((item) => item && typeof item.url === "string" && item.url.startsWith("http"))
    .slice(0, 8);
}

interface RawExtractedOpportunity {
  title?: string;
  organization?: string;
  type?: string;
  mode?: string;
  location?: string;
  deadline_text?: string;
  deadline_iso?: string | null;
  eligibility?: string;
  stipend_or_prize?: string | null;
  link?: string;
  evidence?: string;
  keyword_matches?: string[];
  fit_score?: number;
  why_it_fits?: string;
}

const VALID_TYPES = new Set<OpportunityType>([
  "Internship",
  "Hackathon",
  "Competition",
  "Scholarship",
  "Fellowship",
  "Open Source",
]);

const VALID_MODES = new Set<OpportunityMode>([
  "Online",
  "In-person",
  "Hybrid",
  "Remote",
  "Unknown",
]);

export async function extractAndMatchOpportunities(params: {
  pageText: string;
  pageUrl: string;
  sourceName: string;
  today: string;
  keywords: string[];
  profile: string;
}): Promise<OpportunityItem[]> {
  const truncatedText = params.pageText.slice(0, 20_000);

  const prompt = `Extract ONLY real, specific opportunities that are currently open or upcoming as of today (${params.today}).
Ignore ads, navigation, and expired items. If the page only shows past dates or the program is between cycles, return an empty array [].
NEVER invent or guess deadlines.

Source name: ${params.sourceName}
Page URL: ${params.pageUrl}
Student profile: ${params.profile}
Target keywords: ${params.keywords.join(", ")}

Return a JSON array, max 10 items:
[
  {
    "title": "Opportunity title",
    "organization": "Host organization",
    "type": "Internship|Hackathon|Competition|Scholarship|Fellowship|Open Source",
    "mode": "Online|In-person|Hybrid|Remote|Unknown",
    "location": "City/Country or Remote",
    "deadline_text": "Exact deadline wording from page or 'Not listed'",
    "deadline_iso": "YYYY-MM-DD or null",
    "eligibility": "One-line eligibility summary",
    "stipend_or_prize": "Stipend/prize string or null",
    "link": "Specific opportunity URL if present in the page, otherwise the page URL",
    "evidence": "Short quote from the page showing the deadline or open status",
    "keyword_matches": ["which target keywords it matches"],
    "fit_score": 1,
    "why_it_fits": "One sentence written directly to the student (fit_score is integer 1-10 based on keywords, skills, level, location)"
  }
]

Page text:
${truncatedText}`;

  const rawText = await generateJsonWithRetry(prompt);

  const parsed = safeParseJson<RawExtractedOpportunity[]>(rawText, []);
  if (!Array.isArray(parsed)) return [];

  return parsed
    .slice(0, 10)
    .filter((item) => item && item.title && item.organization)
    .map((item, idx) => {
      const type: OpportunityType = VALID_TYPES.has(item.type as OpportunityType)
        ? (item.type as OpportunityType)
        : "Competition";
      const mode: OpportunityMode = VALID_MODES.has(item.mode as OpportunityMode)
        ? (item.mode as OpportunityMode)
        : "Unknown";
      const fitScore =
        typeof item.fit_score === "number"
          ? Math.max(1, Math.min(10, Math.round(item.fit_score)))
          : 5;

      const link =
        item.link && item.link.startsWith("http") ? item.link : params.pageUrl;

      return {
        id: `${params.sourceName}-${idx}-${Buffer.from(item.title!).toString("base64url").slice(0, 8)}`,
        title: String(item.title).trim(),
        organization: String(item.organization).trim(),
        type,
        mode,
        location: item.location ? String(item.location).trim() : "India / Online",
        deadline_text: item.deadline_text
          ? String(item.deadline_text).trim()
          : "Not listed",
        deadline_iso:
          item.deadline_iso && /^\d{4}-\d{2}-\d{2}$/.test(item.deadline_iso)
            ? item.deadline_iso
            : null,
        eligibility: item.eligibility
          ? String(item.eligibility).trim()
          : "See opportunity page",
        stipend_or_prize: item.stipend_or_prize
          ? String(item.stipend_or_prize).trim()
          : null,
        link,
        evidence: item.evidence ? String(item.evidence).trim() : "",
        keyword_matches: Array.isArray(item.keyword_matches)
          ? item.keyword_matches.map(String)
          : [],
        fit_score: fitScore,
        why_it_fits: item.why_it_fits
          ? String(item.why_it_fits).trim()
          : "Matches your profile and search criteria.",
        source_name: params.sourceName,
      };
    });
}
