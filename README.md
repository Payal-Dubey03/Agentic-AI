# Opportunity Radar

**Opportunity Radar** helps Indian college students discover **currently open** internships, hackathons, competitions, scholarships, fellowships, and open-source programs matched to their profile using live web data.

It combines **Google Gemini** (for understanding your profile, triaging search results, and extracting/scoring opportunities) with **TinyFish Search & Fetch APIs** (for live web search and clean content extraction across 20 trusted sources).

## Setup (4 Steps)

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Add API keys to `.env.local`**
   Copy `.env.example` to `.env.local` and fill in your keys:
   ```bash
   cp .env.example .env.local
   ```
   - `TINYFISH_API_KEY`: Get yours at [agent.tinyfish.ai/api-keys](https://agent.tinyfish.ai/api-keys)
   - `GEMINI_API_KEY`: Get yours at [aistudio.google.com/apikey](https://aistudio.google.com/apikey)
   - `GEMINI_MODEL`: Defaults to `gemini-3.5-flash`

3. **Test the 20 trusted sources**
   ```bash
   npm run test:sources
   ```
   This fetches all 20 source URLs via TinyFish Fetch and prints a status table (`OK`, `THIN`, or `FAILED`), character count, and a 120-character preview.

4. **Start the app**
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000).

## Adding or Removing Sources

All 20 trusted sources live in [`config/sources.ts`](config/sources.ts). Each entry has:
```ts
{
  name: string;
  url: string;
  domain: string;
  category: "Internships" | "Hackathons" | "Competitions" | "Scholarships" | "Fellowships" | "Open Source";
  jsHeavy: boolean;
}
```
Add, edit, or remove entries in `TRUSTED_SOURCES` and both the UI Sources panel and `/api/radar` pipeline will pick them up automatically.

## Note on `jsHeavy` Sources

Sources marked `jsHeavy: true` (such as Hack2skill, DoraHacks, Unstop, Kaggle, and Buddy4Study) rely heavily on client-side JavaScript rendering and may return thin text (`< 500` characters) when fetched with TinyFish Fetch. These are prime candidates for upgrading to the **TinyFish Agent API** (which runs a full browser session) in a future version.
