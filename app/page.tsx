"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  Moon,
  Radar,
  Search,
  Sparkles,
  Sun,
} from "lucide-react";
import { OPPORTUNITY_CATEGORIES, TRUSTED_SOURCES } from "@/config/sources";
import { OpportunityCard, daysUntil } from "@/components/OpportunityCard";
import { SourcesPanel } from "@/components/SourcesPanel";
import type {
  OpportunityItem,
  OpportunityType,
  PipelineStage,
  RadarSSEEvent,
  SourceReport,
  UnderstandingResult,
} from "@/lib/types";

const EXAMPLE_PRESETS = [
  {
    label: "Paid AI/ML internship, 3rd year B.Tech",
    lookingFor: "Paid AI/ML or data science internship, remote or Bengaluru",
    profile:
      "3rd year B.Tech CSE student in Pune. Skills: Python, PyTorch, scikit-learn, FastAPI. Built 2 NLP projects and contributed to college ML club.",
    category: "Internships",
  },
  {
    label: "Hackathons for beginners in web dev",
    lookingFor: "Beginner-friendly online or India hackathons in web development & AI",
    profile:
      "2nd year B.E. IT student in Mumbai. Skills: React, Next.js, TypeScript, Tailwind CSS, Node.js. Looking for team hackathons with prizes or mentorship.",
    category: "Hackathons",
  },
  {
    label: "Scholarships for engineering students",
    lookingFor: "Undergraduate engineering scholarships and research fellowships open now",
    profile:
      "2nd year B.Tech Mechanical/CS student, 8.9 CGPA, family income under 6 LPA, interested in merit-cum-means scholarships and summer research.",
    category: "Scholarships",
  },
];

const PIPELINE_STEPS: Array<{ key: PipelineStage; label: string }> = [
  { key: "understanding", label: "Understanding you" },
  { key: "searching", label: "Searching trusted sites" },
  { key: "reading", label: "Reading pages" },
  { key: "matching", label: "Matching" },
  { key: "done", label: "Done" },
];

const STAGE_ORDER: Record<PipelineStage, number> = {
  understanding: 0,
  searching: 1,
  reading: 2,
  matching: 3,
  done: 4,
  error: -1,
};

const INITIAL_SOURCES: SourceReport[] = TRUSTED_SOURCES.map((s) => ({
  name: s.name,
  domain: s.domain,
  category: s.category,
  jsHeavy: s.jsHeavy,
  status: "unused",
  count: 0,
}));

export default function HomePage() {
  const [dark, setDark] = useState(false);
  const [lookingFor, setLookingFor] = useState("");
  const [profile, setProfile] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("All");

  const [isRunning, setIsRunning] = useState(false);
  const [stage, setStage] = useState<PipelineStage | null>(null);
  const [stageMessage, setStageMessage] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [understood, setUnderstood] = useState<UnderstandingResult | null>(null);
  const [readingPages, setReadingPages] = useState<
    Array<{ url: string; label: string; status: "fetching" | "ok" | "thin" | "failed" }>
  >([]);

  const [opportunities, setOpportunities] = useState<OpportunityItem[]>([]);
  const [sources, setSources] = useState<SourceReport[]>(INITIAL_SOURCES);
  const [hasSearched, setHasSearched] = useState(false);

  // Filters
  const [typeFilter, setTypeFilter] = useState<string>("All");
  const [closingSoonOnly, setClosingSoonOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"fit" | "deadline">("fit");

  useEffect(() => {
    const root = document.documentElement;
    if (dark) {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
  }, [dark]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookingFor.trim() && !profile.trim()) {
      setErrorMsg("Tell us what you are looking for or a little about yourself.");
      return;
    }

    setIsRunning(true);
    setHasSearched(true);
    setErrorMsg(null);
    setStage("understanding");
    setStageMessage("Understanding your profile and goals...");
    setUnderstood(null);
    setReadingPages([]);
    setOpportunities([]);
    setSources(INITIAL_SOURCES);
    setTypeFilter("All");
    setClosingSoonOnly(false);

    try {
      const response = await fetch("/api/radar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lookingFor,
          profile,
          category: selectedCategory,
        }),
      });

      if (!response.ok || !response.body) {
        const errData = await response.json().catch(() => null);
        throw new Error(errData?.error || "Failed to start Opportunity Radar.");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split("\n\n");
        buffer = lines.pop() ?? "";

        for (const chunk of lines) {
          const dataLine = chunk
            .split("\n")
            .find((line) => line.startsWith("data: "));
          if (!dataLine) continue;

          const event = JSON.parse(dataLine.slice(6)) as RadarSSEEvent;
          if (event.type === "stage") {
            setStage(event.stage);
            setStageMessage(event.message);
          } else if (event.type === "understood") {
            setUnderstood(event.data);
          } else if (event.type === "reading_page") {
            setReadingPages((prev) => {
              const idx = prev.findIndex((p) => p.url === event.url);
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = {
                  url: event.url,
                  label: event.label,
                  status: event.status,
                };
                return next;
              }
              return [
                ...prev,
                { url: event.url, label: event.label, status: event.status },
              ];
            });
          } else if (event.type === "results") {
            setOpportunities(event.opportunities);
            setSources(event.sources);
          } else if (event.type === "error") {
            setErrorMsg(event.message);
            setStage("error");
          }
        }
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Something went wrong. Please try again."
      );
      setStage("error");
    } finally {
      setIsRunning(false);
    }
  };

  const availableTypes = useMemo(() => {
    const set = new Set<OpportunityType>();
    opportunities.forEach((o) => set.add(o.type));
    return Array.from(set);
  }, [opportunities]);

  const filteredOpportunities = useMemo(() => {
    return opportunities
      .filter((item) => {
        if (typeFilter !== "All" && item.type !== typeFilter) return false;
        if (closingSoonOnly) {
          const d = daysUntil(item.deadline_iso);
          if (d === null || d < 0 || d > 14) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === "deadline") {
          if (a.deadline_iso && b.deadline_iso) {
            return a.deadline_iso.localeCompare(b.deadline_iso);
          }
          if (a.deadline_iso) return -1;
          if (b.deadline_iso) return 1;
        }
        return b.fit_score - a.fit_score;
      });
  }, [opportunities, typeFilter, closingSoonOnly, sortBy]);

  const currentStageIdx = stage ? STAGE_ORDER[stage] : -1;

  return (
    <div className="min-h-screen bg-gradient-to-b from-indigo-50/50 via-slate-50 to-slate-50 dark:from-slate-950 dark:via-slate-950 dark:to-slate-950">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-4 py-5 sm:px-6">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
            <Radar className="h-5 w-5" />
          </div>
          <span className="text-base font-bold tracking-tight text-slate-900 dark:text-white">
            Opportunity Radar
          </span>
        </div>

        <button
          type="button"
          onClick={() => setDark((d) => !d)}
          aria-label="Toggle dark mode"
          className="rounded-xl border border-slate-200 bg-white p-2 text-slate-600 shadow-xs transition hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
      </header>

      <main className="mx-auto max-w-6xl space-y-8 px-4 pb-16 pt-2 sm:px-6">
        {/* Hero & Search Form */}
        <section className="rounded-3xl border border-slate-200/80 bg-white p-6 shadow-sm sm:p-8 dark:border-slate-800 dark:bg-slate-900">
          <div className="max-w-2xl">
            <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
              Opportunity Radar
            </h1>
            <p className="mt-2 text-sm text-slate-600 sm:text-base dark:text-slate-400">
              Live opportunities from 20 trusted sources, matched to you
            </p>
          </div>

          {/* Example Presets */}
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-slate-400">Try:</span>
            {EXAMPLE_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  setLookingFor(preset.lookingFor);
                  setProfile(preset.profile);
                  setSelectedCategory(preset.category);
                }}
                className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-indigo-600 dark:hover:bg-indigo-950/60 dark:hover:text-indigo-300"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <form onSubmit={handleSearch} className="mt-6 space-y-5">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label
                  htmlFor="lookingFor"
                  className="block text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400"
                >
                  What are you looking for?
                </label>
                <textarea
                  id="lookingFor"
                  rows={3}
                  value={lookingFor}
                  onChange={(e) => setLookingFor(e.target.value)}
                  placeholder="e.g. paid ML internship, remote, or AI hackathons"
                  className="mt-1.5 w-full rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-100 dark:focus:bg-slate-800"
                />
              </div>

              <div>
                <label
                  htmlFor="profile"
                  className="block text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400"
                >
                  About you
                </label>
                <textarea
                  id="profile"
                  rows={3}
                  value={profile}
                  onChange={(e) => setProfile(e.target.value)}
                  placeholder="Course, year, college/city, skills, interests (e.g. 3rd year B.Tech CSE, Pune, Python & React)"
                  className="mt-1.5 w-full rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-100 dark:focus:bg-slate-800"
                />
              </div>
            </div>

            {/* Category Chips */}
            <div className="flex flex-wrap items-center gap-2">
              {["All", ...OPPORTUNITY_CATEGORIES].map((cat) => {
                const active = selectedCategory === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSelectedCategory(cat)}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                      active
                        ? "bg-indigo-600 text-white shadow-xs"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                    }`}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>

            <button
              type="submit"
              disabled={isRunning}
              className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-indigo-600 px-6 py-3.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
            >
              {isRunning ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Scanning live sources...
                </>
              ) : (
                <>
                  <Search className="h-4 w-4" />
                  Find opportunities
                </>
              )}
            </button>
          </form>
        </section>

        {/* Friendly Error Banner */}
        {errorMsg && (
          <div className="flex items-center gap-3 rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
            <AlertCircle className="h-5 w-5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Live Progress Tracker */}
        {stage && stage !== "error" && (
          <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3 sm:gap-5">
                {PIPELINE_STEPS.map((step, idx) => {
                  const isDone =
                    stage === "done" || currentStageIdx > idx;
                  const isCurrent =
                    stage !== "done" && currentStageIdx === idx;
                  return (
                    <div
                      key={step.key}
                      className={`flex items-center gap-1.5 text-xs font-medium ${
                        isDone
                          ? "text-emerald-600 dark:text-emerald-400"
                          : isCurrent
                            ? "text-indigo-600 dark:text-indigo-400"
                            : "text-slate-400 dark:text-slate-600"
                      }`}
                    >
                      {isDone ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                      ) : isCurrent ? (
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                      ) : (
                        <Clock className="h-4 w-4 shrink-0" />
                      )}
                      <span>{step.label}</span>
                    </div>
                  );
                })}
              </div>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {stageMessage}
              </span>
            </div>

            {/* Extracted Keywords */}
            {understood && understood.keywords.length > 0 && (
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3.5 dark:border-slate-800">
                <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
                  AI understood:
                </span>
                {understood.keywords.map((kw) => (
                  <span
                    key={kw}
                    className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                  >
                    {kw}
                  </span>
                ))}
              </div>
            )}

            {/* Pages Being Read */}
            {readingPages.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {readingPages.map((p) => {
                  const pillStyle =
                    p.status === "ok"
                      ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900"
                      : p.status === "thin"
                        ? "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900"
                        : p.status === "failed"
                          ? "bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900"
                          : "bg-slate-50 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700";

                  return (
                    <span
                      key={p.url}
                      title={p.url}
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${pillStyle}`}
                    >
                      {p.status === "fetching" && (
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                      )}
                      {p.label}
                    </span>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Results Section */}
        {hasSearched && !isRunning && stage === "done" && (
          <section className="space-y-5">
            {opportunities.length > 0 ? (
              <>
                {/* Filters & Sort */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {["All", ...availableTypes].map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setTypeFilter(t)}
                        className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                          typeFilter === t
                            ? "bg-indigo-600 text-white"
                            : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800"
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-3">
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={closingSoonOnly}
                        onChange={(e) => setClosingSoonOnly(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      Closing soon
                    </label>

                    <select
                      value={sortBy}
                      onChange={(e) =>
                        setSortBy(e.target.value as "fit" | "deadline")
                      }
                      aria-label="Sort opportunities"
                      className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
                    >
                      <option value="fit">Sort: Best match</option>
                      <option value="deadline">Sort: Deadline</option>
                    </select>
                  </div>
                </div>

                {filteredOpportunities.length > 0 ? (
                  <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
                    {filteredOpportunities.map((item) => (
                      <OpportunityCard key={item.id} item={item} />
                    ))}
                  </div>
                ) : (
                  <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                      No opportunities match the active filters.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setTypeFilter("All");
                        setClosingSoonOnly(false);
                      }}
                      className="mt-3 text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      Clear filters
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
                <p className="text-base font-semibold text-slate-800 dark:text-slate-200">
                  No currently open opportunities found for this search
                </p>
                <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
                  Expired listings were filtered out automatically. Try broadening your
                  keywords or selecting &ldquo;All&rdquo; categories.
                </p>
              </div>
            )}
          </section>
        )}

        {/* Collapsible Sources Panel */}
        <SourcesPanel sources={sources} />
      </main>
    </div>
  );
}
