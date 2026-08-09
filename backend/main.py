import os
import re
import json
import time
import base64
import hashlib
import difflib
import logging
import functools
import collections
import uuid
from datetime import datetime, timezone
from urllib.parse import urlparse
from typing import Optional
from concurrent.futures import ThreadPoolExecutor

import requests
from fastapi import FastAPI, UploadFile, File, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware
from pydantic import BaseModel
from dotenv import load_dotenv
import anthropic

load_dotenv()

API_KEY = os.getenv("ANTHROPIC_API_KEY")
FACTCHECK_KEY = os.getenv("GOOGLE_FACTCHECK_API_KEY")
NEWSAPI_KEY = os.getenv("NEWSAPI_KEY")
SAFE_BROWSING_KEY = os.getenv("GOOGLE_SAFE_BROWSING_API_KEY")
MODEL = "claude-sonnet-4-6"

# ────────────────────────────────────────────────────────────────────────────
# Structured logging — one JSON line per notable event, easy to grep/parse.
# ────────────────────────────────────────────────────────────────────────────

logging.basicConfig(level=logging.INFO, format="%(message)s")
logger = logging.getLogger("ai_digital_guardian")


def log_event(event: str, **fields):
    logger.info(json.dumps({"event": event, "ts": datetime.now(timezone.utc).isoformat(), **fields}))


# ────────────────────────────────────────────────────────────────────────────
# Retries with exponential backoff, for external calls that can flake.
# ────────────────────────────────────────────────────────────────────────────

def with_retries(max_attempts=3, base_delay=0.6, exceptions=(requests.RequestException,)):
    def decorator(fn):
        @functools.wraps(fn)
        def wrapper(*args, **kwargs):
            last_exc = None
            for attempt in range(max_attempts):
                try:
                    return fn(*args, **kwargs)
                except exceptions as e:
                    last_exc = e
                    log_event("retry", fn=fn.__name__, attempt=attempt + 1, error=str(e))
                    if attempt < max_attempts - 1:
                        time.sleep(base_delay * (2 ** attempt))
            raise last_exc
        return wrapper
    return decorator


# ────────────────────────────────────────────────────────────────────────────
# In-session cache for external lookups (fact-check / news / Safe Browsing).
# Same query within CACHE_TTL seconds is served from memory, not re-fetched.
# ────────────────────────────────────────────────────────────────────────────

CACHE: dict = {}
CACHE_TTL = 600  # seconds


def cache_get(key: str):
    entry = CACHE.get(key)
    if entry and time.time() - entry[0] < CACHE_TTL:
        return entry[1]
    return None


def cache_set(key: str, value):
    CACHE[key] = (time.time(), value)
    return value


# ────────────────────────────────────────────────────────────────────────────
# App + middleware
# ────────────────────────────────────────────────────────────────────────────

app = FastAPI(title="AI Digital Guardian API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

RATE_LIMIT_MAX = 20      # requests
RATE_LIMIT_WINDOW = 60   # seconds
_rate_buckets: dict = collections.defaultdict(list)


class RateLimitMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        if request.url.path.startswith("/api/analyze"):
            ip = request.client.host if request.client else "unknown"
            now = time.time()
            bucket = _rate_buckets[ip]
            bucket[:] = [t for t in bucket if now - t < RATE_LIMIT_WINDOW]
            if len(bucket) >= RATE_LIMIT_MAX:
                log_event("rate_limited", ip=ip)
                return JSONResponse(
                    status_code=429,
                    content={"detail": f"Rate limit exceeded ({RATE_LIMIT_MAX} scans/minute). Please wait a moment and try again."},
                )
            bucket.append(now)
        return await call_next(request)


app.add_middleware(RateLimitMiddleware)

client: Optional[anthropic.Anthropic] = anthropic.Anthropic(api_key=API_KEY, timeout=25.0, max_retries=0) if API_KEY else None
executor = ThreadPoolExecutor(max_workers=6)

# In-memory scan history for this server process (resets on restart).
# Swap this list for a real database (Mongo/Firebase/Postgres) for persistence across restarts.
SCAN_HISTORY = []


class TextAnalyzeRequest(BaseModel):
    mode: str  # "text" or "url"
    content: str


class ChatMessage(BaseModel):
    role: str
    content: str


class ChatRequest(BaseModel):
    report: dict
    content: str = ""
    question: str
    history: list[ChatMessage] = []


def require_client():
    if client is None:
        raise HTTPException(
            status_code=500,
            detail="ANTHROPIC_API_KEY is not set on the server. Add it to backend/.env and restart."
        )


# ────────────────────────────────────────────────────────────────────────────
# Low-level Claude + JSON plumbing
# ────────────────────────────────────────────────────────────────────────────

@with_retries(exceptions=(anthropic.APIError,))
def _create_message(content):
    return client.messages.create(model=MODEL, max_tokens=900, messages=[{"role": "user", "content": content}])


def call_claude(content) -> str:
    require_client()
    try:
        response = _create_message(content)
    except anthropic.APIError as e:
        raise HTTPException(status_code=502, detail=f"Anthropic API error: {e}")
    for block in response.content:
        if block.type == "text":
            return block.text
    return ""


def parse_json(raw: str) -> dict:
    cleaned = raw.strip()
    cleaned = re.sub(r"^```json|```$", "", cleaned, flags=re.MULTILINE).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", cleaned, re.DOTALL)
        if match:
            return json.loads(match.group(0))
        raise ValueError("Agent did not return valid JSON.")


def run_agent(content) -> dict:
    return parse_json(call_claude(content))


def safe_run_agent(name: str, fn, *args, **kwargs) -> Optional[dict]:
    """Run an agent and never let its failure take down the whole scan — log and return None instead."""
    start = time.time()
    try:
        result = fn(*args, **kwargs)
        log_event("agent_ok", agent=name, seconds=round(time.time() - start, 2))
        return result
    except Exception as e:
        log_event("agent_failed", agent=name, seconds=round(time.time() - start, 2), error=str(e))
        return None


# ────────────────────────────────────────────────────────────────────────────
# External evidence sources (real APIs, not the model's own knowledge)
# Each is cached per-query and retried with backoff before giving up.
# ────────────────────────────────────────────────────────────────────────────

@with_retries()
def _fact_check_request(query: str):
    resp = requests.get(
        "https://factchecktools.googleapis.com/v1alpha1/claims:search",
        params={"query": query[:200], "key": FACTCHECK_KEY, "languageCode": "en"},
        timeout=10,
    )
    resp.raise_for_status()
    return resp.json()


def google_fact_check(query: str) -> list[dict]:
    if not FACTCHECK_KEY or not query:
        return []
    cache_key = f"factcheck:{query[:200]}"
    cached = cache_get(cache_key)
    if cached is not None:
        log_event("cache_hit", source="fact_check")
        return cached
    try:
        data = _fact_check_request(query)
        results = []
        for claim in data.get("claims", [])[:5]:
            for review in claim.get("claimReview", []):
                results.append({
                    "claim": claim.get("text"),
                    "publisher": (review.get("publisher") or {}).get("name"),
                    "rating": review.get("textualRating"),
                    "url": review.get("url"),
                })
        return cache_set(cache_key, results)
    except requests.RequestException as e:
        log_event("external_call_failed", source="fact_check", error=str(e))
        return []


@with_retries()
def _newsapi_request(query: str):
    resp = requests.get(
        "https://newsapi.org/v2/everything",
        params={"q": query[:200], "sortBy": "relevancy", "pageSize": 5, "language": "en", "apiKey": NEWSAPI_KEY},
        timeout=10,
    )
    resp.raise_for_status()
    return resp.json()


def newsapi_search(query: str) -> list[dict]:
    if not NEWSAPI_KEY or not query:
        return []
    cache_key = f"news:{query[:200]}"
    cached = cache_get(cache_key)
    if cached is not None:
        log_event("cache_hit", source="newsapi")
        return cached
    try:
        data = _newsapi_request(query)
        results = [
            {"source": (a.get("source") or {}).get("name"), "title": a.get("title"), "url": a.get("url")}
            for a in data.get("articles", [])[:5]
        ]
        return cache_set(cache_key, results)
    except requests.RequestException as e:
        log_event("external_call_failed", source="newsapi", error=str(e))
        return []


def format_evidence(fact_checks: list[dict], news: list[dict]) -> str:
    if not fact_checks and not news:
        return ""
    lines = []
    if fact_checks:
        lines.append("Existing fact-checks found:")
        for f in fact_checks:
            lines.append(f'- {f["publisher"]}: rated "{f["rating"]}" — claim: "{f["claim"]}"')
    if news:
        lines.append("Recent news coverage found:")
        for n in news:
            lines.append(f'- {n["source"]}: "{n["title"]}"')
    return "\n".join(lines)


def factcheck_source_status(fact_checks: list[dict]) -> str:
    if not FACTCHECK_KEY:
        return "not_configured"
    return "ok" if fact_checks else "no_results"


def newsapi_source_status(news: list[dict]) -> str:
    if not NEWSAPI_KEY:
        return "not_configured"
    return "ok" if news else "no_results"


@with_retries()
def _safe_browsing_request(url: str):
    body = {
        "client": {"clientId": "ai-digital-guardian", "clientVersion": "1.0"},
        "threatInfo": {
            "threatTypes": ["MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE", "POTENTIALLY_HARMFUL_APPLICATION"],
            "platformTypes": ["ANY_PLATFORM"],
            "threatEntryTypes": ["URL"],
            "threatEntries": [{"url": url}],
        },
    }
    resp = requests.post(
        "https://safebrowsing.googleapis.com/v4/threatMatches:find",
        params={"key": SAFE_BROWSING_KEY},
        json=body,
        timeout=10,
    )
    resp.raise_for_status()
    return resp.json()


def safe_browsing_check(url: str) -> dict:
    if not SAFE_BROWSING_KEY:
        return {"checked": False, "threat_found": False, "threat_types": [], "status": "not_configured"}
    cache_key = f"safebrowsing:{url}"
    cached = cache_get(cache_key)
    if cached is not None:
        log_event("cache_hit", source="safe_browsing")
        return cached
    try:
        data = _safe_browsing_request(url)
        matches = data.get("matches", [])
        result = {
            "checked": True,
            "threat_found": len(matches) > 0,
            "threat_types": [m.get("threatType") for m in matches],
            "status": "ok",
        }
        return cache_set(cache_key, result)
    except requests.RequestException as e:
        log_event("external_call_failed", source="safe_browsing", error=str(e))
        return {"checked": False, "threat_found": False, "threat_types": [], "status": "failed"}


def url_heuristics(url: str) -> list[str]:
    flags = []
    u = url.strip()
    if not re.match(r"^https?://", u, re.IGNORECASE):
        u = "http://" + u
    try:
        parsed = urlparse(u)
        hostname = parsed.hostname or ""
        if parsed.scheme != "https":
            flags.append("No HTTPS encryption")
        if re.match(r"^\d+\.\d+\.\d+\.\d+$", hostname):
            flags.append("Raw IP address instead of domain name")
        if hostname.count("-") >= 3:
            flags.append("Unusually many hyphens in domain")
        if len(hostname.split(".")) > 4:
            flags.append("Excessive subdomains")
        known_brands = ["paypal", "facebook", "google", "microsoft", "apple", "hbl", "ubl",
                         "meezan", "easypaisa", "jazzcash", "amazon", "netflix", "instagram"]
        for b in known_brands:
            if b in hostname and not re.search(rf"(^|\.){b}\.", hostname):
                flags.append(f'Possible brand impersonation of "{b}"')
        if "xn--" in hostname:
            flags.append("Punycode domain (possible homoglyph attack)")
        shorteners = ["bit.ly", "tinyurl.com", "t.co", "is.gd", "cutt.ly"]
        if any(s in hostname for s in shorteners):
            flags.append("Shortened URL hides real destination")
    except Exception:
        flags.append("Malformed or invalid URL structure")
    return flags


# ────────────────────────────────────────────────────────────────────────────
# AGENTS — each is a narrowly-scoped Claude call with its own schema.
# Agents that don't depend on each other's output run concurrently.
# ────────────────────────────────────────────────────────────────────────────

AGENT_PERSONA = "You are one specialist agent inside AI Digital Guardian, a multi-agent fraud and misinformation analysis pipeline. Only answer for your specialty — other agents handle the rest."


def run_scam_agent(content: str) -> dict:
    prompt = f"""{AGENT_PERSONA}

Your specialty: SCAM DETECTION. Classify whether this content is a scam attempt (prize scam, job scam, investment scam, phishing, OTP theft, impersonation, etc.) and, if so, quote the exact phrases that gave it away.

CONTENT:
\"\"\"
{content}
\"\"\"

Respond with ONLY this JSON, no markdown fences:
{{
  "content_type": "scam_message" | "job_scam" | "investment_scam" | "phishing_url" | "legitimate",
  "scam_probability": <0-100>,
  "scam_type": "<short label, e.g. 'Prize scam' or 'Not a scam'>",
  "reasons": ["<short reason, under 12 words>"],
  "flagged_phrases": [{{"quote": "<exact verbatim substring from CONTENT, under 15 words>", "issue": "<short label, under 5 words>", "confidence": <0-100>, "explanation": "<one plain-language sentence on why this specific tactic is dangerous>"}}],
  "recommendation": "<one sentence recommended action>",
  "confidence": <0-100, your confidence in this classification>
}}
flagged_phrases: omit if there is no scam-relevant phrase to quote. Be calibrated — legitimate content should score low."""
    return run_agent(prompt)


def run_psychology_agent(content: str) -> dict:
    prompt = f"""{AGENT_PERSONA}

Your specialty: PSYCHOLOGICAL MANIPULATION DETECTION. Score how strongly this content uses each classic manipulation technique, independent of whether it's a scam.

CONTENT:
\"\"\"
{content}
\"\"\"

Respond with ONLY this JSON, no markdown fences:
{{
  "techniques": [{{"name": "<one of: Fear, Urgency, Authority, Greed, Scarcity, Curiosity, Social Proof, FOMO, Financial Pressure, Emotional Language>", "score": <0-100>}}],
  "overall_manipulation_score": <0-100>,
  "educational_tip": "<one sentence teaching the user to recognize this pattern next time>",
  "confidence": <0-100>
}}
Only include techniques that are actually present with score > 0. If the content is neutral, return an empty techniques array and a low overall_manipulation_score."""
    return run_agent(prompt)


def run_factcheck_agent(content: str, evidence: str) -> dict:
    evidence_block = f"EXTERNAL EVIDENCE (from live Google Fact Check / NewsAPI queries):\n{evidence}" if evidence else "EXTERNAL EVIDENCE: none returned — no key configured or no matching coverage found."
    prompt = f"""{AGENT_PERSONA}

Your specialty: FACT-CHECKING. Judge the credibility of any factual claims in this content, using ONLY the external evidence provided below — never your own general knowledge of whether the claim is true, since you cannot browse the web.

CONTENT:
\"\"\"
{content}
\"\"\"

{evidence_block}

Respond with ONLY this JSON, no markdown fences:
{{
  "claim_summary": "<one short paraphrase of the main factual claim being checked, under 15 words, or empty string if there is no factual claim>",
  "credibility_score": <0-100, 100 = fully credible>,
  "source_comparison": [{{"source": "<name of a source from the evidence above, or a well-known relevant outlet if none was returned>", "finding": "Supports claim" | "Contradicts claim" | "No matching report found" | "Not checked"}}],
  "reasons": ["<short reason, under 12 words>"],
  "confidence": <0-100>
}}
Rules:
- If EXTERNAL EVIDENCE is empty, mark every source_comparison entry "Not checked" and set confidence low (below 40) — you have no basis to judge truth, only rhetorical style.
- Never claim a source "confirms" or "contradicts" something the evidence didn't actually say."""
    return run_agent(prompt)


def run_url_agent(url: str, heuristic_flags: list[str], safe_browsing: dict) -> dict:
    sb_line = (
        f"Google Safe Browsing live result: {'THREAT DETECTED (' + ', '.join(safe_browsing['threat_types']) + ')' if safe_browsing['threat_found'] else 'no known threats found'}."
        if safe_browsing["checked"] else "Google Safe Browsing: not checked (no API key configured)."
    )
    prompt = f"""{AGENT_PERSONA}

Your specialty: URL / PHISHING ANALYSIS.

URL: {url}
Automated structural checks found: {'; '.join(heuristic_flags) if heuristic_flags else 'no obvious structural red flags'}.
{sb_line}

Respond with ONLY this JSON, no markdown fences:
{{
  "url_risk_score": <0-100>,
  "reasons": ["<short reason, under 12 words>"],
  "recommendation": "<one sentence recommended action>",
  "confidence": <0-100>
}}
If Safe Browsing detected a real threat, url_risk_score must be at least 90. Be calibrated for legitimate, well-known domains."""
    return run_agent(prompt)


def run_image_ocr_agent(b64: str, media_type: str) -> dict:
    prompt = """You are the PREPROCESSING / OCR agent inside AI Digital Guardian's multi-agent pipeline. Read every piece of visible text in this image exactly as written (this is your OCR pass — other agents will analyze the text you extract). Separately, note anything about the image itself worth flagging.

Respond with ONLY this JSON, no markdown fences:
{
  "extracted_text": "<all visible text from the image, verbatim, or empty string if none>",
  "visual_note": "<one sentence noting anything visually suspicious (fake login form, mismatched branding, low quality) — be honest that single-image AI-generation/deepfake detection is not reliable, don't claim certainty either way>",
  "confidence": <0-100, your confidence in the text extraction>
}"""
    content = [
        {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": b64}},
        {"type": "text", "text": prompt},
    ]
    return run_agent(content)


def run_attack_chain_agent(scam_type: str, content: str) -> dict:
    prompt = f"""{AGENT_PERSONA}

Your specialty: ATTACK SIMULATION. A {scam_type} was just detected. Lay out the realistic chain of events if a victim engaged with it, and the single most effective way to stop the attack at each stage.

CONTENT (for context):
\"\"\"
{content}
\"\"\"

Respond with ONLY this JSON, no markdown fences:
{{
  "stages": [{{"stage": "<short stage name, under 6 words>", "description": "<one sentence, what happens at this stage>", "mitigation": "<one sentence, how to stop it here>"}}],
  "learn_more": "<2-3 sentence general-education paragraph about this category of scam — how it typically spreads, who it usually targets, and one broader habit that prevents it, independent of this specific message>",
  "confidence": <0-100>
}}
Include 4 to 6 realistic, chronological stages specific to this scam type (e.g. for phishing: click link → fake page loads → credentials entered → account accessed → funds moved). If this genuinely isn't a scam, return an empty stages array and empty learn_more."""
    return run_agent(prompt)


# ────────────────────────────────────────────────────────────────────────────
# RISK FUSION ENGINE — deterministic code, not another model call.
# Combines whichever agents ran into one final report, plus a transparent
# base-100-minus-deductions breakdown of exactly how the trust score was built.
# ────────────────────────────────────────────────────────────────────────────

RISK_TEMPLATES = {
    "Low": "No strong scam or misinformation indicators were detected. Still, continue to verify the sender and avoid sharing sensitive information with anyone you don't know.",
    "Medium": "Some suspicious signals were found. Verify through an official channel before acting on this.",
    "High": "Multiple strong warning signs were found. Do not click links, share personal info, or send money.",
    "Critical": "This shows severe, high-confidence warning signs. Do not interact with this content, and consider reporting it.",
}

SCAM_CONTENT_TYPES = {"scam_message", "job_scam", "investment_scam", "phishing_url"}


def bucket_risk(score: int) -> str:
    if score >= 80:
        return "Critical"
    if score >= 55:
        return "High"
    if score >= 25:
        return "Medium"
    return "Low"


def build_trust_breakdown(risk_components: dict, risk_score: int, trust_score: int) -> list[dict]:
    breakdown = [{"label": "Base score", "value": 100}]
    if risk_components:
        n = len(risk_components)
        deductions = [(label, round(val / n)) for label, val in risk_components.items()]
        drift = risk_score - sum(d for _, d in deductions)
        if deductions:
            last_label, last_val = deductions[-1]
            deductions[-1] = (last_label, last_val + drift)
        for label, val in deductions:
            breakdown.append({"label": label, "value": -val})
    breakdown.append({"label": "Final trust score", "value": trust_score, "final": True})
    return breakdown


def fuse(mode: str, content: str, agents: dict, safe_browsing: Optional[dict] = None) -> dict:
    risk_components = {}

    scam = agents.get("scam_agent")
    psych = agents.get("psychology_agent")
    fact = agents.get("fact_check_agent")
    url_a = agents.get("url_agent")

    if scam:
        risk_components["Scam probability"] = scam.get("scam_probability", 0)
    if psych:
        risk_components["Manipulation techniques"] = psych.get("overall_manipulation_score", 0)
    if fact:
        risk_components["Fact-check risk"] = 100 - fact.get("credibility_score", 100)
    if url_a:
        risk_components["URL risk"] = url_a.get("url_risk_score", 0)
    if safe_browsing and safe_browsing.get("threat_found"):
        risk_components["Safe Browsing threat"] = 100

    risk_score = round(sum(risk_components.values()) / len(risk_components)) if risk_components else 0
    trust_score = 100 - risk_score
    risk_level = bucket_risk(risk_score)
    trust_breakdown = build_trust_breakdown(risk_components, risk_score, trust_score)

    # content_type + verdict
    if mode == "url":
        content_type = "phishing_url" if risk_score >= 50 else "legitimate"
    elif scam and scam.get("scam_probability", 0) >= 50:
        content_type = scam.get("content_type") or "scam_message"
    elif fact and fact.get("credibility_score", 100) < 50:
        content_type = "fake_news"
    else:
        content_type = "legitimate"

    verdict = "Appears legitimate" if content_type == "legitimate" else f"Likely {content_type.replace('_', ' ')}"
    if scam and scam.get("scam_type") and content_type != "legitimate":
        verdict = scam["scam_type"]

    # reasons: merge, dedupe, cap
    reasons = []
    for agent in (scam, fact, url_a):
        if agent:
            reasons.extend(agent.get("reasons", []))
    seen = set()
    reasons = [r for r in reasons if not (r in seen or seen.add(r))][:6]

    # flagged phrases with confidence + source + explanation (interactive evidence)
    flagged_phrases = []
    if scam:
        for fp in scam.get("flagged_phrases", []):
            flagged_phrases.append({
                "quote": fp.get("quote", ""),
                "issue": fp.get("issue", ""),
                "confidence": fp.get("confidence", scam.get("confidence", 0)),
                "explanation": fp.get("explanation", ""),
                "source": "Scam Agent · known manipulation pattern",
            })

    # recommendation
    if scam and scam.get("scam_probability", 0) >= 50:
        recommendation = scam.get("recommendation") or RISK_TEMPLATES[risk_level]
    elif url_a and url_a.get("url_risk_score", 0) >= 50:
        recommendation = url_a.get("recommendation") or RISK_TEMPLATES[risk_level]
    else:
        recommendation = RISK_TEMPLATES[risk_level]

    educational_tip = (psych or {}).get("educational_tip") or "Scammers rely on you acting fast — slowing down to verify is usually enough to stay safe."

    manipulation_techniques = sorted((psych or {}).get("techniques", []), key=lambda t: -t.get("score", 0))
    source_comparison = (fact or {}).get("source_comparison", [])
    claim_summary = (fact or {}).get("claim_summary", "")
    biggest_warning_sign = manipulation_techniques[0]["name"] if manipulation_techniques else (reasons[0] if reasons else None)

    # agent confidence panel ("AI confidence debate")
    agent_confidences = {}
    label_map = {"scam_agent": "Scam Agent", "psychology_agent": "Psychology Agent", "fact_check_agent": "Fact Check Agent", "url_agent": "URL Agent", "image_agent": "Vision Agent"}
    for key, agent in agents.items():
        if agent and "confidence" in agent:
            agent_confidences[label_map.get(key, key)] = agent["confidence"]
    consensus = round(sum(agent_confidences.values()) / len(agent_confidences)) if agent_confidences else 0
    if consensus >= 75:
        confidence_label = "High confidence based on available evidence"
    elif consensus >= 45:
        confidence_label = "Moderate confidence based on available evidence"
    elif consensus > 0:
        confidence_label = "Low confidence — limited evidence was available for this scan"
    else:
        confidence_label = "Confidence unavailable"

    agent_errors = [label_map.get(k, k) for k, v in agents.items() if v is None]

    if not reasons:
        reasons = ["No specific risk indicators stood out in this content."]

    # digital fingerprint
    timestamp = datetime.now(timezone.utc).isoformat()
    signature = hashlib.sha256(f"{content}{timestamp}".encode("utf-8")).hexdigest()[:16]
    fingerprint = {
        "threat_id": f"ADG-{uuid.uuid4().hex[:8].upper()}",
        "category": content_type,
        "signature": signature,
        "timestamp": timestamp,
        "confidence": consensus,
        "threat_level": risk_level,
    }

    # decision-first framing: what should the user actually do, before the raw numbers
    if risk_level in ("Critical", "High"):
        decision_action, decision_label, decision_steps = "stop", "Do not proceed", [
            "Do not click any links", "Do not reply or share information", "Do not send money or codes",
        ]
    elif risk_level == "Medium":
        decision_action, decision_label, decision_steps = "caution", "Proceed with caution", [
            "Verify independently through an official channel", "Avoid sharing sensitive details",
            "Watch for pressure to act quickly",
        ]
    else:
        decision_action, decision_label, decision_steps = "safe", "Safe to consider", [
            "No strong threat indicators were detected",
            "Absence of detection isn't proof of safety — stay alert with unfamiliar senders",
        ]
    n_agents = len(agent_confidences)
    decision_why = reasons[:2] + ([f"{n_agents} independent agent{'s' if n_agents != 1 else ''} analyzed this"] if n_agents else [])

    # "what did we find" — short scannable warning chips for the top of the investigation view
    findings = []
    if scam and scam.get("scam_probability", 0) >= 50 and scam.get("scam_type"):
        findings.append(scam["scam_type"])
    for t in manipulation_techniques[:2]:
        findings.append(f"{t['name']} manipulation")
    if url_a and url_a.get("url_risk_score", 0) >= 50:
        findings.append("Unsafe URL pattern")
    if fact and fact.get("credibility_score", 100) < 50:
        findings.append("Unverified or contradicted claim")
    seen_f = set()
    findings = [f for f in findings if not (f in seen_f or seen_f.add(f))][:5]

    report = {
        "content_type": content_type,
        "risk_level": risk_level,
        "risk_score": risk_score,
        "trust_score": trust_score,
        "risk_components": risk_components,
        "trust_breakdown": trust_breakdown,
        "verdict": verdict,
        "decision_action": decision_action,
        "decision_label": decision_label,
        "decision_steps": decision_steps,
        "decision_why": decision_why,
        "findings": findings,
        "reasons": reasons,
        "flagged_phrases": flagged_phrases,
        "manipulation_techniques": manipulation_techniques,
        "source_comparison": source_comparison,
        "claim_summary": claim_summary,
        "recommendation": recommendation,
        "educational_tip": educational_tip,
        "biggest_warning_sign": biggest_warning_sign,
        "agent_confidences": agent_confidences,
        "consensus_confidence": consensus,
        "confidence_label": confidence_label,
        "agent_errors": agent_errors,
        "fingerprint": fingerprint,
    }
    if safe_browsing is not None:
        report["safe_browsing"] = safe_browsing
    if "image_agent" in agents and agents["image_agent"]:
        report["visual_note"] = agents["image_agent"].get("visual_note", "")
    return report


def maybe_add_attack_chain(report: dict, content: str):
    """Best-effort extra agent: only fires for medium+ risk scams, never fails the main response."""
    if report["content_type"] in SCAM_CONTENT_TYPES and report["risk_score"] >= 50:
        attack = safe_run_agent("attack_chain_agent", run_attack_chain_agent, report["content_type"].replace("_", " "), content)
        if attack and attack.get("stages"):
            report["attack_chain"] = attack["stages"]
            seen = set()
            checklist = []
            for s in attack["stages"]:
                m = (s.get("mitigation") or "").strip()
                if m and m not in seen:
                    seen.add(m)
                    checklist.append(m)
            report["attack_prevention_checklist"] = checklist[:6]
            if attack.get("learn_more"):
                report["learn_more"] = attack["learn_more"]


DNA_MATCH_THRESHOLD = 0.55


def compute_threat_dna_match(content: str, scan_type: str) -> dict:
    """Real string-similarity comparison against past scans — never a fabricated 'community' number."""
    content_norm = content.strip().lower()
    if not content_norm:
        return {"match_found": False}
    candidates = [h for h in SCAN_HISTORY if h.get("type") == scan_type and h.get("content")]
    best, best_ratio = None, 0.0
    for h in candidates:
        ratio = difflib.SequenceMatcher(None, content_norm, h["content"].lower()).ratio()
        if ratio > best_ratio:
            best_ratio, best = ratio, h
    if best is None or best_ratio < DNA_MATCH_THRESHOLD:
        return {"match_found": False}

    sm = difflib.SequenceMatcher(None, content_norm, best["content"].lower())
    common_elements = []
    for block in sm.get_matching_blocks():
        if block.size >= 8:
            snippet = content[block.a: block.a + block.size].strip()
            if snippet and snippet not in common_elements:
                common_elements.append(snippet)
    return {
        "match_found": True,
        "similarity": round(best_ratio * 100),
        "matched_threat_id": best.get("threat_id"),
        "matched_category": best.get("content_type"),
        "first_seen": best.get("timestamp"),
        "common_elements": common_elements[:4],
    }


def record_history(report: dict, scan_type: str, content: str = ""):
    top_techniques = [t["name"] for t in (report.get("manipulation_techniques") or []) if t.get("score", 0) >= 40]
    entry = {
        "type": scan_type,
        "content_type": report.get("content_type"),
        "risk_level": report.get("risk_level"),
        "risk_score": report.get("risk_score"),
        "trust_score": report.get("trust_score"),
        "verdict": report.get("verdict"),
        "threat_id": (report.get("fingerprint") or {}).get("threat_id"),
        "top_techniques": top_techniques,
        "content": content[:500] if content else "",
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
    SCAN_HISTORY.insert(0, entry)
    del SCAN_HISTORY[200:]  # cap memory growth


# ────────────────────────────────────────────────────────────────────────────
# ROUTES
# ────────────────────────────────────────────────────────────────────────────

@app.get("/api/health")
def health():
    return {"status": "ok", "api_key_configured": client is not None}


@app.post("/api/analyze")
def analyze(req: TextAnalyzeRequest):
    require_client()
    content = req.content.strip()
    if not content:
        raise HTTPException(status_code=400, detail="Content is empty.")

    log_event("scan_started", mode=req.mode)

    scan_cache_key = f"scan:{req.mode}:{hashlib.sha256(content.encode('utf-8')).hexdigest()}"
    cached_report = cache_get(scan_cache_key)
    if cached_report is not None:
        log_event("cache_hit", source="scan_result", mode=req.mode)
        record_history(cached_report, req.mode)
        return cached_report

    if req.mode == "url":
        flags = url_heuristics(content)
        sb_result = safe_browsing_check(content)
        url_result = safe_run_agent("url_agent", run_url_agent, content, flags, sb_result)
        report = fuse("url", content, {"url_agent": url_result}, safe_browsing=sb_result)
        report["evidence_sources"] = {"safe_browsing": sb_result.get("status", "not_configured")}
    else:
        fact_checks = google_fact_check(content)
        news = newsapi_search(content)
        evidence = format_evidence(fact_checks, news)

        futures = {
            "scam_agent": executor.submit(run_scam_agent, content),
            "psychology_agent": executor.submit(run_psychology_agent, content),
            "fact_check_agent": executor.submit(run_factcheck_agent, content, evidence),
        }
        agents = {}
        for name, fut in futures.items():
            start = time.time()
            try:
                agents[name] = fut.result()
                log_event("agent_ok", agent=name, seconds=round(time.time() - start, 2))
            except Exception as e:
                log_event("agent_failed", agent=name, seconds=round(time.time() - start, 2), error=str(e))
                agents[name] = None
        report = fuse("text", content, agents)
        report["evidence_sources"] = {
            "google_fact_check": factcheck_source_status(fact_checks),
            "newsapi": newsapi_source_status(news),
        }
        maybe_add_attack_chain(report, content)

    report["threat_dna"] = compute_threat_dna_match(content, req.mode)
    record_history(report, req.mode, content=content)
    cache_set(scan_cache_key, report)
    log_event("scan_completed", mode=req.mode, risk_level=report["risk_level"], risk_score=report["risk_score"], threat_id=report["fingerprint"]["threat_id"])
    return report


@app.post("/api/analyze-image")
async def analyze_image(file: UploadFile = File(...)):
    require_client()
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty file upload.")

    b64 = base64.b64encode(data).decode("utf-8")
    media_type = file.content_type or "image/png"

    log_event("scan_started", mode="image")

    scan_cache_key = f"scan:image:{hashlib.sha256(data).hexdigest()}"
    cached_report = cache_get(scan_cache_key)
    if cached_report is not None:
        log_event("cache_hit", source="scan_result", mode="image")
        record_history(cached_report, "image")
        return cached_report

    ocr_result = safe_run_agent("image_agent", run_image_ocr_agent, b64, media_type)
    extracted_text = ((ocr_result or {}).get("extracted_text") or "").strip()

    agents = {"image_agent": ocr_result}
    evidence_sources = {}
    if extracted_text:
        fact_checks = google_fact_check(extracted_text)
        news = newsapi_search(extracted_text)
        evidence = format_evidence(fact_checks, news)
        evidence_sources = {
            "google_fact_check": factcheck_source_status(fact_checks),
            "newsapi": newsapi_source_status(news),
        }
        futures = {
            "scam_agent": executor.submit(run_scam_agent, extracted_text),
            "psychology_agent": executor.submit(run_psychology_agent, extracted_text),
            "fact_check_agent": executor.submit(run_factcheck_agent, extracted_text, evidence),
        }
        for name, fut in futures.items():
            start = time.time()
            try:
                agents[name] = fut.result()
                log_event("agent_ok", agent=name, seconds=round(time.time() - start, 2))
            except Exception as e:
                log_event("agent_failed", agent=name, seconds=round(time.time() - start, 2), error=str(e))
                agents[name] = None

    report = fuse("image", extracted_text, agents)
    report["evidence_sources"] = evidence_sources
    if extracted_text:
        maybe_add_attack_chain(report, extracted_text)
    report["extracted_text"] = extracted_text
    if extracted_text:
        report["threat_dna"] = compute_threat_dna_match(extracted_text, "image")
    record_history(report, "image", content=extracted_text)
    cache_set(scan_cache_key, report)
    log_event("scan_completed", mode="image", risk_level=report["risk_level"], risk_score=report["risk_score"], threat_id=report["fingerprint"]["threat_id"])
    return report


@app.post("/api/chat")
def chat(req: ChatRequest):
    """Answer a follow-up question about an already-generated report. No pipeline rerun."""
    if not req.question.strip():
        raise HTTPException(status_code=400, detail="Question is empty.")
    require_client()

    trimmed_report = {k: v for k, v in req.report.items() if k not in ("agent_confidences",)}
    context = json.dumps(trimmed_report, indent=2)[:4000]
    history_text = "\n".join(f"{h.role}: {h.content}" for h in req.history[-6:])

    prompt = f"""You are Guardian, the assistant inside AI Digital Guardian. Answer the user's question about a scan report you already generated — do not re-analyze from scratch, just explain using the report data below plus general online-safety knowledge. Be concise (2-4 sentences), warm, and plain-language for a non-technical user.

SCAN REPORT:
{context}

ORIGINAL CONTENT ANALYZED:
\"\"\"
{req.content[:1500]}
\"\"\"

{"CONVERSATION SO FAR:\n" + history_text + "\n" if history_text else ""}
USER QUESTION: {req.question}

Respond with plain text only — no JSON, no markdown headers, no bullet lists unless truly needed."""

    answer = call_claude(prompt)
    log_event("chat_answered", threat_id=(req.report.get("fingerprint") or {}).get("threat_id"))
    return {"answer": answer.strip()}


@app.get("/api/history")
def get_history():
    total = len(SCAN_HISTORY)
    high = sum(1 for h in SCAN_HISTORY if h["risk_level"] in ("High", "Critical"))
    med = sum(1 for h in SCAN_HISTORY if h["risk_level"] == "Medium")
    low = sum(1 for h in SCAN_HISTORY if h["risk_level"] == "Low")
    scam_types = {"scam_message", "phishing_url", "job_scam", "investment_scam"}
    scam = sum(1 for h in SCAN_HISTORY if h["content_type"] in scam_types)
    misinfo = sum(1 for h in SCAN_HISTORY if h["content_type"] == "fake_news")
    avg_trust = round(sum(h.get("trust_score") or 0 for h in SCAN_HISTORY) / total) if total else 0

    tactic_counts = collections.Counter()
    type_counts = collections.Counter()
    url_safe = 0
    url_unsafe = 0
    for h in SCAN_HISTORY:
        for t in h.get("top_techniques", []):
            tactic_counts[t] += 1
        if h.get("content_type") and h["content_type"] != "legitimate":
            type_counts[h["content_type"]] += 1
        if h.get("type") == "url":
            if h.get("content_type") == "phishing_url":
                url_unsafe += 1
            else:
                url_safe += 1
    top_manipulation_tactics = [{"name": n, "count": c} for n, c in tactic_counts.most_common(5)]
    most_common_scam_type = type_counts.most_common(1)[0][0].replace("_", " ") if type_counts else None
    scam_type_breakdown = [{"name": n.replace("_", " "), "count": c} for n, c in type_counts.most_common(6)]

    today_str = datetime.now(timezone.utc).date().isoformat()
    today_entries = [h for h in SCAN_HISTORY if h["timestamp"][:10] == today_str]
    today = {
        "total": len(today_entries),
        "high_risk": sum(1 for h in today_entries if h["risk_level"] in ("High", "Critical")),
        "fake_news": sum(1 for h in today_entries if h["content_type"] == "fake_news"),
        "phishing": sum(1 for h in today_entries if h["content_type"] in scam_types),
    }

    # chronological (oldest→newest) risk trend for the last 20 scans
    trend_slice = list(reversed(SCAN_HISTORY[:20]))
    risk_trend = [{"risk_score": h.get("risk_score", 0), "timestamp": h["timestamp"]} for h in trend_slice]

    return {
        "total": total,
        "high_risk": high,
        "medium_risk": med,
        "low_risk": low,
        "scam_count": scam,
        "misinfo_count": misinfo,
        "avg_trust_score": avg_trust,
        "top_manipulation_tactics": top_manipulation_tactics,
        "most_common_scam_type": most_common_scam_type,
        "scam_type_breakdown": scam_type_breakdown,
        "url_safety": {"safe": url_safe, "unsafe": url_unsafe},
        "today": today,
        "risk_trend": risk_trend,
        "recent": SCAN_HISTORY[:10],
    }


@app.delete("/api/history")
def clear_history():
    SCAN_HISTORY.clear()
    return {"status": "cleared"}
