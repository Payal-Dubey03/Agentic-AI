import { NextRequest } from "next/server";
import {
  OPEN_WEB_EXCLUDE_DOMAINS,
  OPPORTUNITY_CATEGORIES,
  TRUSTED_SOURCES,
  type OpportunityCategory,
  type TrustedSource,
} from "@/config/sources";
import {
  extractAndMatchOpportunities,
  triageSearchResults,
  understandUser,
} from "@/lib/gemini";
import {
  TinyFishApiError,
  createLimiter,
  fetchTinyFish,
  searchTinyFish,
} from "@/lib/tinyfish";
import type {
  OpportunityItem,
  RadarSSEEvent,
  SourceFetchStatus,
  SourceReport,
  TinyFishSearchResult,
} from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function getDaysAgoIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

function slugifyKeyword(keyword: string): string {
  return keyword
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function getDomainFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function matchSourceByUrl(
  url: string,
  sources: TrustedSource[]
): TrustedSource | undefined {
  const host = getDomainFromUrl(url);
  if (!host) return undefined;
  return sources.find(
    (s) =>
      host === s.domain.replace(/^www\./, "") ||
      host.endsWith("." + s.domain.replace(/^www\./, ""))
  );
}

function dedupeAndCapSearchResults(
  lists: TinyFishSearchResult[][],
  maxPerDomain = 3
): TinyFishSearchResult[] {
  const seenUrls = new Set<string>();
  const domainCounts = new Map<string, number>();
  const merged: TinyFishSearchResult[] = [];

  for (const list of lists) {
    for (const item of list) {
      if (!item?.url) continue;
      const normalizedUrl = item.url.split("#")[0].replace(/\/+$/, "");
      if (seenUrls.has(normalizedUrl)) continue;

      const domain = getDomainFromUrl(item.url);
      const count = domainCounts.get(domain) ?? 0;
      if (domain && count >= maxPerDomain) continue;

      seenUrls.add(normalizedUrl);
      if (domain) domainCounts.set(domain, count + 1);
      merged.push(item);
    }
  }

  return merged;
}

function normalizeKey(title: string, org: string): string {
  const clean = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .trim();
  return `${clean(title)}::${clean(org)}`;
}

function infoScore(item: OpportunityItem): number {
  let score = item.fit_score;
  if (item.deadline_iso) score += 10;
  if (item.stipend_or_prize) score += 5;
  if (item.evidence) score += Math.min(item.evidence.length / 40, 3);
  if (item.eligibility && item.eligibility !== "See opportunity page") score += 2;
  return score;
}

function formatFriendlyError(err: unknown): string {
  if (err instanceof TinyFishApiError) {
    return err.message;
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (msg.includes("503") || msg.includes("unavailable") || msg.includes("high demand")) {
      return "Gemini is temporarily busy due to high demand. Please try again in a few seconds.";
    }
    if (msg.includes("401") || msg.includes("api key")) {
      return "Your API key looks wrong";
    }
    if (msg.includes("429") || msg.includes("rate limit") || msg.includes("quota")) {
      return "Too many requests, wait a minute";
    }
    if (msg.includes("402") || msg.includes("free limit") || msg.includes("credits")) {
      return "Daily free limit reached";
    }
    if (msg.includes("fetch") || msg.includes("network") || msg.includes("timeout")) {
      return "Network error while contacting AI services. Please try again.";
    }
    return err.message;
  }
  return "Something went wrong while searching for opportunities.";
}

export async function POST(req: NextRequest) {
  let body: { lookingFor?: string; profile?: string; category?: string };
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid request body" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const lookingFor = (body.lookingFor ?? "").trim();
  const profile = (body.profile ?? "").trim();
  const selectedCategory = (body.category ?? "All").trim();

  if (!lookingFor && !profile) {
    return new Response(
      JSON.stringify({ error: "Please tell us what you are looking for or about yourself." }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: RadarSSEEvent) => {
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
          );
        } catch {
          // Stream closed by client
        }
      };

      try {
        const today = getTodayIso();
        const afterDate = getDaysAgoIso(60);

        // ============================================================
        // STEP 1: UNDERSTAND (Gemini)
        // ============================================================
        send({
          type: "stage",
          stage: "understanding",
          message: "Understanding your profile and goals...",
        });

        const understanding = await understandUser({
          lookingFor,
          profile,
          selectedCategory,
          today,
        });

        console.log("[Radar Step 1] Understanding:", {
          categories: understanding.categories,
          keywords: understanding.keywords,
          queries: understanding.search_queries,
          level: understanding.level,
          location: understanding.location_preference,
        });

        send({ type: "understood", data: understanding });

        // Determine active categories & sources
        const activeCategories: OpportunityCategory[] =
          selectedCategory !== "All" &&
          (OPPORTUNITY_CATEGORIES as readonly string[]).includes(selectedCategory)
            ? [selectedCategory as OpportunityCategory]
            : understanding.categories;

        const activeSources = TRUSTED_SOURCES.filter((s) =>
          activeCategories.includes(s.category)
        );
        const activeDomains = activeSources.map((s) => s.domain);

        // ============================================================
        // STEP 2: GATHER (run A and B in parallel)
        // ============================================================
        send({
          type: "stage",
          stage: "searching",
          message: `Searching ${activeSources.length} trusted sites & the web...`,
        });

        // A) Keyword search on trusted sites + 1 open-web search
        const searchPromise = (async () => {
          const trustedSearches = understanding.search_queries.map((query) =>
            searchTinyFish({
              query,
              location: "IN",
              language: "en",
              after_date: afterDate,
              include_domains: activeDomains,
            }).catch((err) => {
              console.warn(`[Radar Search] Query "${query}" failed:`, err);
              if (err instanceof TinyFishApiError && (err.status === 401 || err.status === 402)) {
                throw err;
              }
              return [] as TinyFishSearchResult[];
            })
          );

          const bestQuery = understanding.search_queries[0] || lookingFor;
          const openWebSearch = searchTinyFish({
            query: bestQuery,
            location: "IN",
            language: "en",
            after_date: afterDate,
            exclude_domains: OPEN_WEB_EXCLUDE_DOMAINS,
          }).catch((err) => {
            console.warn("[Radar Search] Open-web search failed:", err);
            if (err instanceof TinyFishApiError && (err.status === 401 || err.status === 402)) {
              throw err;
            }
            return [] as TinyFishSearchResult[];
          });

          const allSearchLists = await Promise.all([
            ...trustedSearches,
            openWebSearch,
          ]);
          const merged = dedupeAndCapSearchResults(allSearchLists, 3);
          console.log(
            `[Radar Step 2A] Search returned ${merged.length} unique URLs (capped at 3/domain)`
          );
          return merged;
        })();

        // B) Listing pages + Internshala keyword URLs
        const listingUrls = activeSources.map((s) => s.url);
        const internshalaExtraUrls: string[] = [];
        if (activeCategories.includes("Internships")) {
          for (const kw of understanding.keywords.slice(0, 2)) {
            const slug = slugifyKeyword(kw);
            if (slug) {
              internshalaExtraUrls.push(
                `https://internshala.com/internships/${slug}-internship/`
              );
            }
          }
        }

        // ============================================================
        // STEP 3: TRIAGE SEARCH RESULTS (Gemini)
        // ============================================================
        const searchResults = await searchPromise;
        const triaged = await triageSearchResults({
          results: searchResults,
          keywords: understanding.keywords,
          today,
        });

        console.log(
          "[Radar Step 3] Triaged URLs:",
          triaged.map((t) => `${t.url} -> ${t.reason}`)
        );

        // ============================================================
        // STEP 4: FETCH
        // ============================================================
        send({
          type: "stage",
          stage: "reading",
          message: "Reading live opportunity pages...",
        });

        const urlsToFetch = Array.from(
          new Set([
            ...listingUrls,
            ...internshalaExtraUrls,
            ...triaged.map((t) => t.url),
          ])
        );

        for (const u of urlsToFetch) {
          const src = matchSourceByUrl(u, TRUSTED_SOURCES);
          send({
            type: "reading_page",
            url: u,
            label: src ? src.name : getDomainFromUrl(u) || u,
            status: "fetching",
          });
        }

        const fetchedPages = await fetchTinyFish(urlsToFetch);

        const sourceStatusMap = new Map<string, SourceFetchStatus>();
        const sourceCountMap = new Map<string, number>();

        for (const s of TRUSTED_SOURCES) {
          sourceStatusMap.set(
            s.name,
            activeSources.some((a) => a.name === s.name) ? "failed" : "unused"
          );
          sourceCountMap.set(s.name, 0);
        }

        const pagesForExtraction: Array<{
          url: string;
          text: string;
          sourceName: string;
        }> = [];

        for (const page of fetchedPages) {
          const isInternshalaExtra = internshalaExtraUrls.includes(page.url);
          const matchedSource = matchSourceByUrl(page.url, TRUSTED_SOURCES);
          const label = matchedSource
            ? matchedSource.name
            : getDomainFromUrl(page.url) || page.url;

          const charLen = page.text.length;
          const status: "ok" | "thin" | "failed" = !page.ok
            ? "failed"
            : charLen >= 500
              ? "ok"
              : "thin";

          console.log(
            `[Radar Step 4] Fetched ${page.url} (${label}): status=${status}, chars=${charLen}`
          );

          send({
            type: "reading_page",
            url: page.url,
            label,
            status,
          });

          if (matchedSource && listingUrls.includes(page.url)) {
            sourceStatusMap.set(matchedSource.name, status);
          }

          if (isInternshalaExtra && (!page.ok || charLen < 500)) {
            console.log(
              `[Radar Step 4] Ignoring thin/failed Internshala keyword URL: ${page.url}`
            );
            continue;
          }

          if (page.ok && charLen >= 200) {
            pagesForExtraction.push({
              url: page.url,
              text: page.text,
              sourceName: matchedSource?.name ?? (getDomainFromUrl(page.url) || "Web"),
            });
          }
        }

        // ============================================================
        // STEP 5: EXTRACT AND MATCH (Gemini, max 4 in parallel)
        // ============================================================
        send({
          type: "stage",
          stage: "matching",
          message: `Extracting & matching opportunities from ${pagesForExtraction.length} pages...`,
        });

        const llmConcurrency = process.env.OPENROUTER_API_KEY?.trim() ? 2 : 4;
        const geminiLimiter = createLimiter(llmConcurrency);
        const extractedNested = await Promise.all(
          pagesForExtraction.map((p) =>
            geminiLimiter(async () => {
              try {
                const items = await extractAndMatchOpportunities({
                  pageText: p.text,
                  pageUrl: p.url,
                  sourceName: p.sourceName,
                  today,
                  keywords: understanding.keywords,
                  profile: `${lookingFor}\n${profile}`.trim(),
                });
                console.log(
                  `[Radar Step 5] Extracted ${items.length} item(s) from ${p.url}`
                );
                return items;
              } catch (err) {
                console.warn(
                  `[Radar Step 5] Extraction failed for ${p.url}:`,
                  err
                );
                return [] as OpportunityItem[];
              }
            })
          )
        );

        const allExtracted = extractedNested.flat();

        // ============================================================
        // STEP 6: VALIDATE AND RANK (in code, not AI)
        // ============================================================
        let droppedExpired = 0;
        const validItems: OpportunityItem[] = [];

        for (const item of allExtracted) {
          if (item.deadline_iso && item.deadline_iso < today) {
            droppedExpired++;
            continue;
          }
          validItems.push(item);
        }

        console.log(
          `[Radar Step 6] Total extracted: ${allExtracted.length}, dropped as expired: ${droppedExpired}, remaining: ${validItems.length}`
        );

        // Dedupe by normalized title + organization, keeping the one with more info
        const dedupedMap = new Map<string, OpportunityItem>();
        for (const item of validItems) {
          const key = normalizeKey(item.title, item.organization);
          const existing = dedupedMap.get(key);
          if (!existing || infoScore(item) > infoScore(existing)) {
            dedupedMap.set(key, item);
          }
        }

        const ranked = Array.from(dedupedMap.values())
          .sort((a, b) => {
            if (b.fit_score !== a.fit_score) return b.fit_score - a.fit_score;
            if (a.deadline_iso && b.deadline_iso) {
              return a.deadline_iso.localeCompare(b.deadline_iso);
            }
            if (a.deadline_iso) return -1;
            if (b.deadline_iso) return 1;
            return 0;
          })
          .slice(0, 30);

        for (const item of ranked) {
          if (sourceCountMap.has(item.source_name)) {
            sourceCountMap.set(
              item.source_name,
              (sourceCountMap.get(item.source_name) ?? 0) + 1
            );
          }
        }

        const sourcesReport: SourceReport[] = TRUSTED_SOURCES.map((s) => ({
          name: s.name,
          domain: s.domain,
          category: s.category,
          jsHeavy: s.jsHeavy,
          status: sourceStatusMap.get(s.name) ?? "unused",
          count: sourceCountMap.get(s.name) ?? 0,
        }));

        send({
          type: "results",
          opportunities: ranked,
          sources: sourcesReport,
          totalExtracted: allExtracted.length,
          droppedExpired,
        });

        send({
          type: "stage",
          stage: "done",
          message: `Found ${ranked.length} live opportunities.`,
        });
      } catch (err) {
        console.error("[Radar Pipeline Error]:", err);
        send({
          type: "error",
          message: formatFriendlyError(err),
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
