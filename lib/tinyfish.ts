import type { TinyFishSearchResult } from "./types";

const SEARCH_ENDPOINT = "https://api.search.tinyfish.ai";
const FETCH_ENDPOINT = "https://api.fetch.tinyfish.ai";
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_PARALLEL_CALLS = 4;

export class TinyFishApiError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "TinyFishApiError";
    this.status = status;
  }
}

export function mapTinyFishStatusToMessage(status?: number): string {
  if (status === 401) return "Your API key looks wrong";
  if (status === 429) return "Too many requests, wait a minute";
  if (status === 402) return "Daily free limit reached";
  return "Couldn't reach TinyFish";
}

function getApiKey(): string {
  const key = process.env.TINYFISH_API_KEY?.trim();
  if (!key) {
    throw new TinyFishApiError("Your API key looks wrong", 401);
  }
  return key;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Simple semaphore-based concurrency limiter so we never exceed `limit` in-flight calls.
 */
export function createLimiter(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];

  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= limit) {
      await new Promise<void>((resolve) => queue.push(resolve));
    }
    active++;
    try {
      return await fn();
    } finally {
      active--;
      const next = queue.shift();
      if (next) next();
    }
  };
}

const tinyfishLimiter = createLimiter(MAX_PARALLEL_CALLS);

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  return tinyfishLimiter(async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      let response: Response;
      try {
        response = await fetch(url, {
          ...init,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        console.error(`[TinyFish] Network/timeout error (attempt ${attempt + 1}/2):`, err);
        if (attempt === 0) {
          await sleep(2000);
          continue;
        }
        throw new TinyFishApiError("Couldn't reach TinyFish");
      }

      if (response.status === 429 && attempt === 0) {
        console.warn("[TinyFish] 429 rate limited, retrying once after 3s...");
        await sleep(3000);
        continue;
      }

      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        console.error(`[TinyFish] HTTP ${response.status}:`, bodyText.slice(0, 300));
        throw new TinyFishApiError(
          mapTinyFishStatusToMessage(response.status),
          response.status
        );
      }

      return response;
    }

    throw new TinyFishApiError("Too many requests, wait a minute", 429);
  });
}

let loggedFirstSearch = false;

export interface SearchParams {
  query: string;
  location?: string;
  language?: string;
  after_date?: string;
  include_domains?: string[];
  exclude_domains?: string[];
}

export async function searchTinyFish(
  params: SearchParams
): Promise<TinyFishSearchResult[]> {
  const apiKey = getApiKey();
  const url = new URL(SEARCH_ENDPOINT);
  url.searchParams.set("query", params.query);
  url.searchParams.set("location", params.location ?? "IN");
  url.searchParams.set("language", params.language ?? "en");
  if (params.after_date) {
    url.searchParams.set("after_date", params.after_date);
  }
  if (params.include_domains && params.include_domains.length > 0) {
    url.searchParams.set("include_domains", params.include_domains.join(","));
  }
  if (params.exclude_domains && params.exclude_domains.length > 0) {
    url.searchParams.set("exclude_domains", params.exclude_domains.join(","));
  }

  const response = await fetchWithRetry(
    url.toString(),
    {
      method: "GET",
      headers: {
        "X-API-Key": apiKey,
      },
    },
    15_000
  );

  const data = await response.json();
  if (!loggedFirstSearch) {
    loggedFirstSearch = true;
    console.log(
      "[TinyFish Search] Raw response of first call:",
      JSON.stringify(data).slice(0, 2000)
    );
  }

  const results = Array.isArray(data?.results) ? data.results : [];
  return results as TinyFishSearchResult[];
}

export interface TinyFishFetchedPage {
  url: string;
  title: string | null;
  text: string;
  ok: boolean;
  error?: string;
}

const pageCache = new Map<
  string,
  { page: TinyFishFetchedPage; expiresAt: number }
>();

export async function fetchTinyFish(
  urls: string[],
  options?: { bypassCache?: boolean }
): Promise<TinyFishFetchedPage[]> {
  const apiKey = getApiKey();
  const now = Date.now();
  const uniqueUrls = Array.from(new Set(urls.filter(Boolean)));
  const resultsMap = new Map<string, TinyFishFetchedPage>();
  const urlsToFetch: string[] = [];

  for (const url of uniqueUrls) {
    const cached = !options?.bypassCache ? pageCache.get(url) : undefined;
    if (cached && cached.expiresAt > now) {
      resultsMap.set(url, cached.page);
    } else {
      urlsToFetch.push(url);
    }
  }

  if (urlsToFetch.length > 0) {
    console.log(
      `[TinyFish Fetch] Fetching ${urlsToFetch.length} URL(s) (${uniqueUrls.length - urlsToFetch.length} from cache)`
    );
  }

  // Batch in groups of max 10 URLs
  const batches: string[][] = [];
  for (let i = 0; i < urlsToFetch.length; i += 10) {
    batches.push(urlsToFetch.slice(i, i + 10));
  }

  await Promise.all(
    batches.map(async (batch) => {
      const response = await fetchWithRetry(
        FETCH_ENDPOINT,
        {
          method: "POST",
          headers: {
            "X-API-Key": apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ urls: batch }),
        },
        150_000
      );

      const data = await response.json();
      const fetchedResults = Array.isArray(data?.results) ? data.results : [];
      const fetchedErrors = Array.isArray(data?.errors) ? data.errors : [];

      for (const item of fetchedResults) {
        const itemUrl = item.url || item.final_url;
        if (!itemUrl) continue;
        const page: TinyFishFetchedPage = {
          url: itemUrl,
          title: item.title ?? null,
          text: typeof item.text === "string" ? item.text : "",
          ok: true,
        };
        resultsMap.set(itemUrl, page);
        pageCache.set(itemUrl, { page, expiresAt: Date.now() + CACHE_TTL_MS });
      }

      for (const errItem of fetchedErrors) {
        const errUrl = typeof errItem === "string" ? errItem : errItem?.url;
        const errMsg =
          typeof errItem === "object" && errItem?.error
            ? String(errItem.error)
            : "Fetch failed";
        if (errUrl) {
          console.warn(`[TinyFish Fetch] Failed URL ${errUrl}: ${errMsg}`);
          resultsMap.set(errUrl, {
            url: errUrl,
            title: null,
            text: "",
            ok: false,
            error: errMsg,
          });
        }
      }

      // Ensure any URL in the batch missing from both arrays is marked failed
      for (const reqUrl of batch) {
        if (!resultsMap.has(reqUrl)) {
          resultsMap.set(reqUrl, {
            url: reqUrl,
            title: null,
            text: "",
            ok: false,
            error: "No content returned",
          });
        }
      }
    })
  );

  return uniqueUrls.map(
    (u) =>
      resultsMap.get(u) ?? {
        url: u,
        title: null,
        text: "",
        ok: false,
        error: "Missing result",
      }
  );
}
