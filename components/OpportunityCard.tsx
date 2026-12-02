"use client";

import {
  Calendar,
  ExternalLink,
  MapPin,
  Sparkles,
  Award,
  UserCheck,
} from "lucide-react";
import type { OpportunityItem, OpportunityType } from "@/lib/types";

const TYPE_BADGE_STYLES: Record<OpportunityType, string> = {
  Internship:
    "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800",
  Hackathon:
    "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/60 dark:text-violet-300 dark:border-violet-800",
  Competition:
    "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800",
  Scholarship:
    "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800",
  Fellowship:
    "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800",
  "Open Source":
    "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800",
};

export function daysUntil(isoDate: string | null): number | null {
  if (!isoDate) return null;
  const target = new Date(`${isoDate}T23:59:59`);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  return Math.ceil((target.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
}

export function OpportunityCard({ item }: { item: OpportunityItem }) {
  const days = daysUntil(item.deadline_iso);
  const isUrgent = days !== null && days >= 0 && days <= 7;

  const fitRingClass =
    item.fit_score >= 8
      ? "bg-emerald-50 text-emerald-700 ring-emerald-500/40 dark:bg-emerald-950/60 dark:text-emerald-300"
      : item.fit_score >= 5
        ? "bg-amber-50 text-amber-700 ring-amber-500/40 dark:bg-amber-950/60 dark:text-amber-300"
        : "bg-slate-100 text-slate-600 ring-slate-400/30 dark:bg-slate-800 dark:text-slate-300";

  return (
    <article className="flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md dark:border-slate-800 dark:bg-slate-900">
      <div>
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1.5">
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${TYPE_BADGE_STYLES[item.type]}`}
            >
              {item.type}
            </span>
            <h3 className="text-base font-semibold leading-snug text-slate-900 dark:text-slate-100">
              {item.title}
            </h3>
            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
              {item.organization}
            </p>
          </div>

          <div
            title={`Fit score: ${item.fit_score}/10`}
            className={`flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-full ring-2 ${fitRingClass}`}
          >
            <span className="text-sm font-bold leading-none">
              {item.fit_score}
            </span>
            <span className="text-[10px] opacity-75">/10</span>
          </div>
        </div>

        <div className="mt-4 space-y-2 text-xs text-slate-600 dark:text-slate-400">
          <div className="flex items-center gap-2">
            <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <span>
              {item.mode}
              {item.location ? ` · ${item.location}` : ""}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <Calendar
              className={`h-3.5 w-3.5 shrink-0 ${
                isUrgent ? "text-red-500" : "text-slate-400"
              }`}
            />
            {item.deadline_iso ? (
              <span
                className={
                  isUrgent
                    ? "font-semibold text-red-600 dark:text-red-400"
                    : "text-slate-700 dark:text-slate-300"
                }
              >
                {item.deadline_text} ({item.deadline_iso})
                {isUrgent && days !== null
                  ? ` · ${days === 0 ? "Closes today" : `${days}d left`}`
                  : ""}
              </span>
            ) : (
              <span className="text-slate-400 dark:text-slate-500">
                Deadline not listed - check link
              </span>
            )}
          </div>

          {item.stipend_or_prize && (
            <div className="flex items-center gap-2">
              <Award className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
              <span className="font-medium text-slate-800 dark:text-slate-200">
                {item.stipend_or_prize}
              </span>
            </div>
          )}

          <div className="flex items-start gap-2">
            <UserCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
            <span>{item.eligibility}</span>
          </div>
        </div>

        <p className="mt-3.5 flex items-start gap-1.5 rounded-xl bg-slate-50 p-3 text-xs italic leading-relaxed text-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
          <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-500" />
          <span>{item.why_it_fits}</span>
        </p>

        {item.keyword_matches.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {item.keyword_matches.slice(0, 5).map((kw) => (
              <span
                key={kw}
                className="rounded-md bg-indigo-50/70 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300"
              >
                {kw}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3.5 dark:border-slate-800">
        <span className="text-xs text-slate-400 dark:text-slate-500">
          via {item.source_name}
        </span>

        <a
          href={item.link}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 dark:focus:ring-offset-slate-900"
        >
          Apply / View
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>
    </article>
  );
}
