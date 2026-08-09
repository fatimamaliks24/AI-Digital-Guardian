# AI Digital Guardian

**Investigate. Understand. Predict. Protect. Learn.**

AI Digital Guardian investigates suspicious digital content like a cybersecurity analyst: it combines specialized AI agents with deterministic risk analysis, explains the evidence behind its decision, identifies recurring threat patterns, simulates what could happen next, and teaches the user how to respond safely.

Not "we detect scams." That's a classifier. This is an investigator.

## The problem

Scam messages, phishing links, and fake news spread faster than people can verify them, and existing tools only answer "is this fake?" with a bare label. They don't show *why*, they don't show what happens if you act on it, and they don't help you recognize the next one.

## Our solution

Paste a message, a URL, or upload a screenshot. Four specialized AI agents (Scam, Psychology, Fact-Check, URL) investigate it in parallel, a deterministic Risk Fusion Engine turns their findings into one decision, and the report reads like an investigator's briefing, not a spam filter's verdict.

## What makes it different

- **Decision-first, not score-first** : The first thing you see is Do not proceed / Proceed with caution / Safe to consider, not a bare "27/100."
- **Evidence, not assertion** : Every flagged phrase is quoted verbatim from your input, with a confidence score and a plain-language explanation, not just a label.
- **Threat DNA** : A real similarity check (`difflib`, not a fabricated "community" number) against every scan this session. If it matches a prior scam, it names it and shows the actual shared wording; if not, it says so plainly.
- **Attack Simulator** : It shows the realistic chain of events if you engaged (click → fake page → credentials stolen → account takeover), with a specific way to stop it at each stage, placed as a hero feature, not buried under technical detail.
- **Guardian Lesson** : every scan ends with the single biggest warning sign and a rule to remember, so the tool teaches instead of just judging.

<p align="center"><img src="docs/hero-preview.svg" width=100% alt="Investigation result preview — decision-first hero card"></p>

<p align="center"><img src="docs/architecture-diagram.svg" width=100% alt="Architecture: Investigate → Multi-Agent Analysis → Risk Fusion → Threat DNA → Decision → Simulation → Protection → Guardian Lesson"></p>

## Architecture

```
                Input (text / URL / screenshot)
                                  │
                                  ▼
  Preprocessing (heuristic URL checks, Safe Browsing lookup, or image OCR)
                                  │
                                  ▼
 ┌──────────────┬──────────────────┬─────────────────┬─────────────┐
 │ Scam Agent   │ Psychology Agent │ Fact-Check Agent│  URL Agent  │   ← run concurrently
 │ (scam type,  │ (fear/urgency/   │ (credibility vs.│ (structural │
 │  probability,│  authority/greed │  Fact Check API │  flags +    │
 │  quoted      │  /scarcity...)   │  + NewsAPI)     │  Safe       │
 │  phrases)    │                  │                 │  Browsing)  │
 └──────┬───────┴─────────┬────────┴────────┬────────┴──────┬──────┘
        └─────────────────┴─────────────────┴───────────────┘
                                  │
                                  ▼
                     Risk Fusion Engine (deterministic code)
                        risk score · decision · Threat DNA
                                  │
                                  ▼
      Decision (stop/caution/safe) · Trust score · Evidence chain
         · Threat DNA match · Attack simulation · Guardian Lesson
```

Each agent is a separate, narrowly-scoped Claude call. The **Risk Fusion Engine** is plain Python, not another model call, it turns the agents' output into a decision, a trust score breakdown, and a **Threat DNA match**: a real `difflib` similarity comparison against every prior scan in the session, never a fabricated "community" number. If nothing similar has been seen, it says so plainly.

For text and screenshots, the Scam, Psychology, and Fact-Check agents run in parallel via a thread pool. For screenshots, an OCR/preprocessing agent reads the image first, then the same three agents run on the extracted text.

**Stack:** FastAPI (Python) backend, React + Vite frontend, Claude (Anthropic API) for the agents.

## 1. Get an API key

Create a key at [console.anthropic.com](https://console.anthropic.com) (Settings → API Keys).

## 2. Run the backend

```bash
cd backend
python3 -m venv venv
source venv/bin/activate        # on Windows: venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env
```

Open `.env` and paste your key:

```
ANTHROPIC_API_KEY=sk-ant-...
```

### Optional: real fact-checking and URL reputation

These three are optional ,each feature just says "not checked" if its key is left blank, nothing breaks:

| Key | What it powers | Get one |
|---|---|---|
| `GOOGLE_FACTCHECK_API_KEY` | Fact-Check Agent cross-references text claims against existing fact-checks | [Fact Check Tools API](https://developers.google.com/fact-check/tools/api) (free) |
| `NEWSAPI_KEY` | Fact-Check Agent pulls recent news coverage of the claim as evidence | [newsapi.org](https://newsapi.org/register) (free, 100 req/day) |
| `GOOGLE_SAFE_BROWSING_API_KEY` | URL Agent gets a live threat lookup (malware/phishing lists) | [Safe Browsing API](https://developers.google.com/safe-browsing/v4/get-started) (free) |

Add whichever ones you have to `.env`, restart the backend, and the corresponding report sections (source comparison, Safe Browsing badge) populate automatically.

Start the server:

```bash
uvicorn main:app --reload --port 8000
```

Visit `http://localhost:8000/api/health` — you should see `"api_key_configured": true`.

## 3. Run the frontend

In a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open the URL it prints (usually `http://localhost:5173`). The dev server proxies `/api/*` calls to the backend automatically, so no extra config is needed.

## How it works

The report is structured as an investigation, not a classification:

- **The hero card, first** : Before any technical detail: 🛡 GUARDIAN INVESTIGATION, the decision, the verdict, confidence + agent-agreement count, the top 3 findings, and one button, "What happens if I click?" (or "See full investigation" for safe content), that jumps straight to the most relevant next section. Everything else is supporting detail underneath, not something you have to scroll through first.
- **Recommended next steps** : The fuller decision detail (why, and the specific do/don't list) sits right below the hero, still ahead of any score.
- **Trust assessment** : The gauge, plus the "Base score 100 minus each component's exact deduction" waterfall breakdown.
- **Why does Guardian believe this?** : The evidence: quoted phrases (click to expand "why is this dangerous"), risk components, manipulation technique scores, the AI Consensus Panel (every agent's confidence + Final Consensus), the clickable "How this was analyzed" panel, and the fact-check comparison card.
- **Threat DNA** : Not just a fingerprint. ID, category, signature, and detected tactics, plus a genuine similarity check against every prior scan this session (`difflib`-based, not a fabricated "community" number). If it matches, it names the prior threat ID, shows the actual shared text, and is labeled **"First seen by Guardian"** , an honest label, since that timestamp is when *this system* first encountered the pattern, not when the scam first existed in the real world. If nothing matches, it says "No previous matching threat found" — no invented numbers either way.
- **What could happen if you engage?** : The Attack Simulator, now placed as a hero section right after the evidence (not buried at the bottom): message → click → fake page → credentials stolen → OTP requested → account takeover, each stage paired with a "stop it here" mitigation, plus a deduplicated checklist.
- **Guardian Lesson** : What happened → Why it's dangerous → the single biggest warning sign, named explicitly → "Remember this rule" → an optional "Learn more about this scam category" paragraph → a "Got it — teach me another example" button that loads a different demo scenario.
- **Ask Guardian** : Free-form or quick-pick follow-up questions, answered from the existing report as context. No pipeline rerun.
- **My Threat Landscape** : The dashboard, reframed as a summary rather than a log: items analyzed, high-risk threats, most common threat type, most common manipulation tactic, average trust, today's activity, risk trend, scam-type breakdown, safe-vs-unsafe URLs, and "your recent threats" with a date and a risk-colored dot per entry.
- **Judge Demo** : One prominent button ("🛡 See how Guardian investigates a threat →") right next to the input panel, not buried in a menu. Runs a crafted fake-banking-alert scenario built to trigger every major feature (scam + urgency + authority + financial pressure + attack chain + Threat DNA + Guardian Lesson), then auto-scrolls through Decision → Consensus → Threat DNA → Trust → Attack Simulation → Recommendation → Lesson with a step counter, so a judge doesn't have to find anything themselves.
- **Demo Mode** : A small dropdown next to Judge Demo with the four individual presets (WhatsApp prize scam, phishing email, malicious URL, fake news) for exploring specific scenarios one at a time.
- **Per-source status chips** — Fact Check API / NewsAPI / Safe Browsing shown as "✓ Completed," "No results," or "Not configured" : Distinct from an agent actually failing.
- **Graceful degradation** : If one agent fails mid-scan, the others' results still produce a report, with a banner naming what was unavailable.
- **Retries + timeouts + scan-level caching** : 10s timeout on external calls, 25s on the Anthropic client, exponential backoff on transient failures, and identical repeat scans served from a 10-minute in-memory cache instead of re-running the agents.
- **Rate limiting + structured logging** : 20 scans/minute per IP; every agent call, cache hit, retry, and completed scan logged as one JSON line.
- **PDF export** : Header wordmark, color-coded risk badge, trust bar, bordered fingerprint box, mini bar charts, QR code back to the running app instance.
- **Dark mode** : Toggle in the header, respects OS preference, persists across reloads.

## API endpoints

| Method | Path | Body | Description |
|---|---|---|---|
| GET | `/api/health` | — | Server + API key status |
| POST | `/api/analyze` | `{ "mode": "text" \| "url", "content": "..." }` | Runs the full investigation pipeline, including Threat DNA matching |
| POST | `/api/analyze-image` | multipart `file` | Analyze a screenshot (OCR agent + pipeline) |
| POST | `/api/chat` | `{ "report": {...}, "content": "...", "question": "...", "history": [...] }` | Ask Guardian a follow-up question (no pipeline rerun) |
| GET | `/api/history` | — | Threat Landscape stats + recent scans |
| DELETE | `/api/history` | — | Clear history |

## Known limitations (honest notes for a hackathon demo)

- **History is in-memory** : Resets when the backend restarts, including everything Threat DNA matching depends on (a fresh server has no prior scans to match against). Swap `SCAN_HISTORY` in `backend/main.py` for a real database to persist it.
- **Threat DNA is session-scoped and string-similarity based** : It compares raw text with `difflib`, not semantic embeddings, so a scam reworded significantly (not just reworded slightly) may not match even if it's the "same" scam conceptually. That's a real limitation, not a bug, the alternative would be pretending to a confidence the method doesn't have.
- **API calls per scan** : A text/image scan makes 3 Claude calls (4 if the Attack Simulator/Guardian Lesson's "learn more" fires), plus 1 per chat message. Identical repeated scans are served from cache.
- **In-memory cache and rate limiter are per-process** : Fine for a single local server; multiple instances behind a load balancer would need a shared store (Redis).
- **The "How this was analyzed" panel shows post-scan results, not live telemetry** : It appears after the scan completes, showing what each agent actually found, not a real-time trace.
- **Judge Demo's guided walkthrough is a paced scroll sequence**, not driven by real backend step events, the underlying data at each stop is real (the actual report), but the pacing/timing is a fixed interval, stated plainly rather than implied as live.
- **The README preview image (`docs/hero-preview.svg`) is a hand-built mockup of the actual implemented CSS**, not a live screenshot ,generating a real screenshot would require an API key and a running instance we don't have in this environment. The layout, colors, and copy match what the code actually renders; run the app yourself to see the real thing with real scan results.
- **Deepfake detection is a disclosure, not a detector** : A single image can't be reliably verified as AI-generated with current tools.
- **Fact-checking coverage depends on your keys and the claim** : Obscure or very recent claims will show "No matching report found" even with keys configured.
- **Safe Browsing checks the URL only** : It doesn't render the page or detect a fake login form by layout.
- **No authentication** — fine for a local demo; add it before deploying publicly.
- **QR code in the PDF links to whatever URL the browser had open at export time** (typically `localhost`), not a stable public link.
- **Not built, by design** (per explicit scope decisions): WhatsApp/SMS/call blocking, a live scam-news feed, a victim community system, and additional AI agents beyond the current four, each would be a large separate product, and piling them on dilutes the core "Investigate → Understand → Predict → Protect → Learn" story rather than strengthening it.
- **Screenshot page-layout scanning, QR code detection inside images, email header analysis (SPF/DKIM/DMARC), and domain-age/WHOIS lookups** remain open.

## Project structure

```
ai-digital-guardian/
├── backend/
│   ├── main.py            FastAPI app: agents, risk fusion engine, URL heuristics, history
│   ├── requirements.txt
│   └── .env.example
├── frontend/
│   ├── src/
│   │   ├── App.jsx        All UI: tabs, report view, dashboard
│   │   ├── styles.css     Design system (tokens, layout, components)
│   │   └── main.jsx
│   ├── index.html
│   └── vite.config.js     Includes the /api dev proxy to :8000
├── docs/                  README preview + architecture diagram (SVG)
└── README.md
```
