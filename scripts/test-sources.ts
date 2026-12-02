import dotenv from "dotenv";
import path from "node:path";
import { TRUSTED_SOURCES } from "../config/sources";
import { fetchTinyFish } from "../lib/tinyfish";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

async function main() {
  if (!process.env.TINYFISH_API_KEY) {
    console.error("Error: TINYFISH_API_KEY is missing in .env.local");
    process.exit(1);
  }

  console.log(`Testing ${TRUSTED_SOURCES.length} trusted sources via TinyFish Fetch...\n`);

  const urls = TRUSTED_SOURCES.map((s) => s.url);
  const pages = await fetchTinyFish(urls, { bypassCache: true });

  const rows = TRUSTED_SOURCES.map((src, i) => {
    const page = pages[i];
    const chars = page.text.length;
    const status = !page.ok
      ? `FAILED (${page.error || "error"})`
      : chars >= 500
        ? "OK"
        : "THIN";
    const preview = page.text
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);

    return {
      Name: src.name,
      Status: status,
      Characters: chars,
      Preview: preview || "(empty)",
    };
  });

  console.table(rows);
}

main().catch((err) => {
  console.error("test-sources failed:", err);
  process.exit(1);
});
