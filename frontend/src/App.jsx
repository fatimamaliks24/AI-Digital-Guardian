import { useState, useEffect, useCallback, useRef } from 'react'
import { jsPDF } from 'jspdf'
import QRCode from 'qrcode'

const EXAMPLES = {
  prize: "Congratulations! Your number has won PKR 500,000 in a lucky draw. Send your ID and bank details within 2 hours to claim, or the prize will be forfeited. Call now.",
  job: "URGENT HIRING - Work From Home! Earn PKR 80,000/month, no experience needed. Pay a one-time registration fee of PKR 2,500 to secure your remote position. Limited seats!",
  news: "BREAKING: Government to SHUT DOWN all bank accounts next week!! Sources say this is being hidden from the public. Share before this gets deleted!!!",
  otp: "Your bank account will be suspended today. Your OTP is required to reverse this. Reply with the 6-digit code sent to your phone immediately to avoid permanent block.",
}

const PIPELINE_STAGES = {
  text: ['Scam Analysis…', 'Psychology Analysis…', 'Fact Verification…', 'Agent Consensus…', 'Risk Fusion…', 'Threat DNA…', 'Generating final report…'],
  url: ['URL Analysis…', 'Safe Browsing Check…', 'Agent Consensus…', 'Risk Fusion…', 'Threat DNA…', 'Generating final report…'],
  image: ['OCR…', 'Scam Analysis…', 'Psychology Analysis…', 'Fact Verification…', 'Agent Consensus…', 'Risk Fusion…', 'Threat DNA…', 'Generating final report…'],
}

const QUICK_QUESTIONS = [
  'Why is this suspicious?',
  'Explain simply.',
  'What if I clicked?',
  'Is it definitely fake?',
  'How do I stay safe?',
]

const SOURCE_LABELS = {
  google_fact_check: 'Fact Check API',
  newsapi: 'News API',
  safe_browsing: 'Safe Browsing',
}

const AGENT_INFO = {
  'Scam Agent': 'Classifies whether the content is a scam attempt and quotes the exact phrases that gave it away.',
  'Psychology Agent': 'Scores classic manipulation techniques — urgency, fear, authority, greed — independent of whether it is a scam.',
  'Fact Check Agent': "Cross-references factual claims against live Google Fact Check and NewsAPI results — it never guesses from its own training knowledge.",
  'URL Agent': 'Analyzes the URL structure plus a live Google Safe Browsing lookup for phishing/malware risk.',
  'Vision Agent': 'Reads all visible text from the screenshot (OCR) and flags anything visually suspicious.',
}

const DEMO_SCENARIOS = [
  { label: '📱 Fake WhatsApp prize scam', tab: 'text', value: "Congratulations! Your number has won PKR 500,000 in a lucky draw. Send your ID and bank details within 2 hours to claim, or the prize will be forfeited. Call now." },
  { label: '📧 Phishing email (OTP theft)', tab: 'text', value: "Your bank account will be suspended today. Your OTP is required to reverse this. Reply with the 6-digit code sent to your phone immediately to avoid permanent block." },
  { label: '🔗 Malicious URL', tab: 'url', value: 'http://paypa1-verify-account.com' },
  { label: '📰 Fake news article', tab: 'text', value: "BREAKING: Government to SHUT DOWN all bank accounts next week!! Sources say this is being hidden from the public. Share before this gets deleted!!!" },
]

const JUDGE_DEMO_CONTENT = "URGENT: This is HBL Bank Security. Your account has been flagged for suspicious activity and will be suspended in 1 hour. As the account holder, you are required to verify your identity immediately. Reply with your OTP and account number to prevent permanent suspension. Failure to respond within 60 minutes will result in account closure."

const JUDGE_STEPS = [
  { key: 'decision', label: 'Evidence received & investigated' },
  { key: 'consensus', label: 'Multi-agent investigation' },
  { key: 'dna', label: 'Threat DNA generated' },
  { key: 'trust', label: 'Trust assessment' },
  { key: 'attack', label: 'Attack simulation' },
  { key: 'reco', label: 'Guardian recommendation' },
  { key: 'lesson', label: 'Safety lesson' },
]

function riskColor(level) {
  if (level === 'Low') return { c: 'var(--safe)', bg: 'var(--safe-bg)', cls: 'low', rgb: [47, 125, 92] }
  if (level === 'Medium') return { c: 'var(--warning)', bg: 'var(--warning-bg)', cls: 'medium', rgb: [180, 116, 14] }
  if (level === 'Critical') return { c: 'var(--danger)', bg: 'var(--danger-bg)', cls: 'critical', rgb: [178, 58, 46] }
  return { c: 'var(--danger)', bg: 'var(--danger-bg)', cls: 'high', rgb: [178, 58, 46] }
}

function findingClass(finding) {
  if (finding === 'Contradicts claim') return 'contradicts'
  if (finding === 'Supports claim') return 'supports'
  if (finding === 'No matching report found') return 'none'
  return 'unchecked'
}

function trustColor(score) {
  if (score >= 75) return { css: 'var(--safe)', rgb: [47, 125, 92] }
  if (score >= 45) return { css: 'var(--warning)', rgb: [180, 116, 14] }
  return { css: 'var(--danger)', rgb: [178, 58, 46] }
}

function sourceStatusLabel(status) {
  if (status === 'ok') return { text: '✓ Completed', cls: 'ok' }
  if (status === 'no_results') return { text: 'No results found', cls: 'partial' }
  if (status === 'not_configured') return { text: 'Not configured', cls: 'off' }
  return { text: 'Unavailable', cls: 'fail' }
}

function decisionIcon(action) {
  if (action === 'stop') return '🚫'
  if (action === 'caution') return '⚠️'
  return '✅'
}

// Semicircle gauge, 0-100, drawn with a single SVG arc stroke-dasharray trick.
function TrustGauge({ score }) {
  const clamped = Math.max(0, Math.min(100, score ?? 0))
  const radius = 54
  const circumference = Math.PI * radius
  const offset = circumference * (1 - clamped / 100)
  const color = trustColor(clamped).css
  return (
    <div className="gauge-wrap">
      <svg viewBox="0 0 140 80" width="180" height="104">
        <path d="M 13 70 A 54 54 0 0 1 127 70" fill="none" stroke="var(--paper-2)" strokeWidth="12" strokeLinecap="round" />
        <path
          d="M 13 70 A 54 54 0 0 1 127 70"
          fill="none" stroke={color} strokeWidth="12" strokeLinecap="round"
          strokeDasharray={circumference} strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset .6s ease, stroke .3s ease' }}
        />
        <text x="70" y="62" textAnchor="middle" fontFamily="Space Grotesk" fontWeight="700" fontSize="26" fill="var(--ink)">{clamped}</text>
      </svg>
      <div className="gauge-label">Trust Score</div>
    </div>
  )
}

function TrustBreakdown({ breakdown }) {
  if (!breakdown || breakdown.length < 2) return null
  return (
    <div className="waterfall">
      {breakdown.map((row, i) => {
        const isFinal = row.final
        const isBase = i === 0
        const sign = row.value > 0 && !isBase ? '+' : ''
        return (
          <div className={`waterfall-row ${isFinal ? 'final' : ''}`} key={i}>
            <span className="wf-label">{row.label}</span>
            <span className={`wf-value ${row.value < 0 ? 'neg' : isFinal ? 'pos' : ''}`}>
              {isBase ? row.value : `${sign}${row.value}`}
            </span>
          </div>
        )
      })}
    </div>
  )
}

function InvestigationHeroCard({ report, onSeeMore }) {
  const nAgents = Object.keys(report.agent_confidences || {}).length
  const hasAttack = (report.attack_chain || []).length > 0
  return (
    <div className={`hero-card ${report.decision_action}`}>
      <div className="hero-shield">🛡 GUARDIAN INVESTIGATION</div>
      <div className="hero-decision">
        <span className="hero-icon">{decisionIcon(report.decision_action)}</span>
        <span className="hero-label">{report.decision_label.toUpperCase()}</span>
      </div>
      <div className="hero-verdict">{report.verdict}</div>
      <div className="hero-confidence">
        {report.consensus_confidence}% confidence{nAgents > 0 ? ` · ${nAgents} agent${nAgents !== 1 ? 's' : ''} agree` : ''}
      </div>
      {report.confidence_label && <div className="confidence-disclaimer light">{report.confidence_label}</div>}
      {(report.findings || []).length > 0 && (
        <div className="hero-findings">
          {report.findings.slice(0, 3).map((f, i) => <div key={i}>⚠ {f}</div>)}
        </div>
      )}
      <button className="hero-cta" onClick={onSeeMore}>
        {hasAttack ? 'WHAT HAPPENS IF I CLICK? ↓' : 'SEE FULL INVESTIGATION ↓'}
      </button>
    </div>
  )
}

function DecisionBanner({ report }) {
  return (
    <div className={`decision-banner ${report.decision_action}`}>
      <div className="subsection-title">Recommended next steps</div>
      {(report.decision_why || []).length > 0 && (
        <div className="decision-why">
          {report.decision_why.map((w, i) => <div key={i}>• {w}</div>)}
        </div>
      )}
      <div className="decision-steps">
        {(report.decision_steps || []).map((s, i) => <div className="decision-step" key={i}>✓ {s}</div>)}
      </div>
    </div>
  )
}

function ThreatDnaCard({ report }) {
  const fp = report.fingerprint
  const dna = report.threat_dna
  const topTechniques = (report.manipulation_techniques || []).slice(0, 4).map(t => t.name)
  if (!fp) return null
  return (
    <div className="dna-card">
      <div className="dna-header">🧬 Threat DNA</div>
      <div className="dna-grid">
        <div className="dna-field"><span>ID</span><b>{fp.threat_id}</b></div>
        <div className="dna-field"><span>Category</span><b>{(fp.category || '').replace(/_/g, ' ')}</b></div>
        <div className="dna-field"><span>Pattern</span><b>{report.verdict}</b></div>
        <div className="dna-field"><span>Signature</span><b>{fp.signature}</b></div>
        <div className="dna-field"><span>First seen by Guardian</span><b>{dna?.match_found ? new Date(dna.first_seen).toLocaleDateString() : 'Today'}</b></div>
      </div>
      {topTechniques.length > 0 && (
        <div className="dna-tactics">
          <span>Common indicators</span>
          <div className="dna-tactic-chips">
            {topTechniques.map((t, i) => <span key={i} className="dna-tactic-chip">{t}</span>)}
          </div>
        </div>
      )}
      <div className="dna-match">
        {dna?.match_found ? (
          <>
            <div className="dna-match-title">Similar threat pattern detected</div>
            <div className="dna-match-body">
              Guardian detected a <b>{dna.similarity}% textual similarity</b> with a previously analyzed threat ({dna.matched_threat_id}) — this is a text-similarity match, not a claim that the AI recognizes them as semantically the same scam.
              {dna.common_elements?.length > 0 && (
                <div className="dna-common">
                  <span>Shared wording:</span>
                  <ul>{dna.common_elements.map((e, i) => <li key={i}>"{e}"</li>)}</ul>
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="dna-match-title none">No previous matching threat found — new pattern.</div>
        )}
      </div>
    </div>
  )
}

function EvidenceItem({ f }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`quote-item ${f.explanation ? 'clickable' : ''}`} onClick={() => f.explanation && setOpen(o => !o)}>
      <div className="q">{f.quote}</div>
      <div className="evidence-meta">
        <span className="issue">{f.issue}</span>
        <span className="conf">{f.confidence}% confidence</span>
      </div>
      <div className="ev-source">{f.source}{f.explanation && <span className="ev-toggle">{open ? ' · hide why ▲' : ' · why is this dangerous? ▼'}</span>}</div>
      {open && f.explanation && (
        <div className="ev-explanation"><b>{f.issue}:</b> {f.explanation}</div>
      )}
    </div>
  )
}

async function exportPdf(report) {
  const doc = new jsPDF()
  const pageWidth = doc.internal.pageSize.getWidth()
  const margin = 16
  let y = 0

  // Header band with wordmark
  doc.setFillColor(22, 26, 31)
  doc.rect(0, 0, pageWidth, 26, 'F')
  doc.setDrawColor(255, 255, 255)
  doc.setFillColor(255, 255, 255)
  doc.triangle(margin, 18, margin + 5, 8, margin + 10, 18, 'F')
  doc.setTextColor(255, 255, 255)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(15)
  doc.text('AI DIGITAL GUARDIAN', margin + 16, 16)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.text(new Date().toLocaleString(), pageWidth - margin, 16, { align: 'right' })
  doc.setTextColor(20, 20, 20)
  y = 36

  // Verdict + risk badge
  const rc = riskColor(report.risk_level)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(15)
  doc.text(report.verdict || '', margin, y)
  doc.setFillColor(...rc.rgb)
  const badgeText = report.risk_level || ''
  const badgeWidth = doc.getTextWidth(badgeText) + 10
  doc.roundedRect(pageWidth - margin - badgeWidth, y - 6, badgeWidth, 8, 2, 2, 'F')
  doc.setTextColor(255, 255, 255)
  doc.setFontSize(10)
  doc.text(badgeText, pageWidth - margin - badgeWidth / 2, y - 0.5, { align: 'center' })
  doc.setTextColor(20, 20, 20)
  y += 8
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10)
  doc.text((report.content_type || '').replace(/_/g, ' '), margin, y)
  y += 10

  // Trust score bar
  const tc = trustColor(report.trust_score ?? 0)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.text(`Trust Score: ${report.trust_score}/100`, margin, y)
  y += 4
  const barW = pageWidth - margin * 2
  doc.setFillColor(239, 238, 231)
  doc.roundedRect(margin, y, barW, 5, 2, 2, 'F')
  doc.setFillColor(...tc.rgb)
  doc.roundedRect(margin, y, barW * Math.max(0.03, (report.trust_score ?? 0) / 100), 5, 2, 2, 'F')
  y += 12

  // Threat fingerprint box
  if (report.fingerprint) {
    doc.setDrawColor(185, 182, 170)
    doc.setLineDashPattern([1, 1], 0)
    doc.roundedRect(margin, y, barW, 22, 2, 2, 'S')
    doc.setLineDashPattern([], 0)
    doc.setFont('courier', 'normal')
    doc.setFontSize(8.5)
    const fp = report.fingerprint
    doc.text(`Threat ID: ${fp.threat_id}`, margin + 4, y + 6)
    doc.text(`Category: ${(fp.category || '').replace(/_/g, ' ')}`, margin + 4, y + 12)
    doc.text(`Signature: ${fp.signature}`, margin + 4, y + 18)
    doc.text(`Risk: ${report.risk_score}/100`, margin + barW / 2, y + 6)
    doc.text(`Confidence: ${fp.confidence}%`, margin + barW / 2, y + 12)
    doc.text(`${new Date(fp.timestamp).toLocaleString()}`, margin + barW / 2, y + 18)
    y += 30
  }

  const addWrapped = (text, size = 10.5, gap = 5.5, font = 'helvetica', style = 'normal') => {
    doc.setFont(font, style)
    doc.setFontSize(size)
    const lines = doc.splitTextToSize(text, barW)
    lines.forEach(line => {
      if (y > 275) { doc.addPage(); y = margin }
      doc.text(line, margin, y)
      y += gap
    })
  }
  const sectionTitle = (t) => {
    if (y > 270) { doc.addPage(); y = margin }
    y += 2
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11.5)
    doc.text(t, margin, y)
    y += 6
  }
  const miniBar = (label, value, max = 100, color = tc.rgb) => {
    if (y > 275) { doc.addPage(); y = margin }
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9)
    doc.text(label, margin, y + 3)
    const bx = margin + 55, bw = barW - 55 - 14
    doc.setFillColor(239, 238, 231)
    doc.roundedRect(bx, y, bw, 4, 1, 1, 'F')
    doc.setFillColor(...color)
    doc.roundedRect(bx, y, bw * Math.max(0.02, Math.min(1, value / max)), 4, 1, 1, 'F')
    doc.text(String(value), bx + bw + 3, y + 3.2)
    y += 8
  }

  sectionTitle('Why')
  ;(report.reasons || []).forEach(r => addWrapped(`•  ${r}`))

  if ((report.flagged_phrases || []).length) {
    sectionTitle('Evidence chain')
    report.flagged_phrases.forEach(f => {
      addWrapped(`"${f.quote}"`, 10, 5, 'helvetica', 'bolditalic')
      addWrapped(`${f.issue} — ${f.confidence}% confidence`, 9, 5.5)
    })
  }

  if (Object.keys(report.risk_components || {}).length) {
    sectionTitle('Risk components')
    Object.entries(report.risk_components).forEach(([label, val]) => miniBar(label, val, 100, rc.rgb))
    y += 2
  }

  if ((report.manipulation_techniques || []).length) {
    sectionTitle('Manipulation techniques')
    report.manipulation_techniques.forEach(t => miniBar(t.name, t.score, 100, [36, 81, 255]))
    y += 2
  }

  if (report.claim_summary || (report.source_comparison || []).length) {
    sectionTitle('Fact-check comparison')
    if (report.claim_summary) addWrapped(`Claim: ${report.claim_summary}`, 10, 5.5, 'helvetica', 'italic')
    ;(report.source_comparison || []).forEach(s => addWrapped(`${s.source}: ${s.finding}`))
  }

  if (report.agent_confidences && Object.keys(report.agent_confidences).length) {
    sectionTitle('AI consensus panel')
    Object.entries(report.agent_confidences).forEach(([k, v]) => miniBar(k, v, 100, [36, 81, 255]))
    miniBar('Final Consensus', report.consensus_confidence, 100, [36, 81, 255])
    y += 2
  }

  if ((report.attack_chain || []).length) {
    sectionTitle('Attack simulation')
    report.attack_chain.forEach((s, i) => {
      addWrapped(`${i + 1}. ${s.stage} — ${s.description}`, 10)
      addWrapped(`   Stop it here: ${s.mitigation}`, 9)
    })
  }

  sectionTitle('Recommendation')
  addWrapped(report.recommendation || '')
  sectionTitle('Good to know')
  addWrapped(report.educational_tip || '')

  // QR code linking back to the running app instance, bottom-right of last page
  try {
    const qrDataUrl = await QRCode.toDataURL(window.location.href, { width: 200, margin: 1 })
    const qrSize = 24
    if (y > 260) { doc.addPage(); y = margin }
    doc.addImage(qrDataUrl, 'PNG', pageWidth - margin - qrSize, 280 - qrSize, qrSize, qrSize)
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7)
    doc.text('Scan to reopen AI Digital Guardian', pageWidth - margin - qrSize, 283, { maxWidth: qrSize })
  } catch { /* QR generation is best-effort; skip silently if it fails */ }

  doc.save(`ai-digital-guardian-report-${Date.now()}.pdf`)
}

function GuardianChat({ report, content }) {
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const scrollRef = useRef(null)

  useEffect(() => { setMessages([]) }, [report])
  useEffect(() => { scrollRef.current?.scrollTo(0, scrollRef.current.scrollHeight) }, [messages])

  async function send(question) {
    const q = (question ?? input).trim()
    if (!q || sending) return
    setInput('')
    const nextMessages = [...messages, { role: 'user', content: q }]
    setMessages(nextMessages)
    setSending(true)
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ report, content, question: q, history: nextMessages.slice(0, -1) }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'Chat failed')
      setMessages(m => [...m, { role: 'assistant', content: data.answer }])
    } catch (err) {
      setMessages(m => [...m, { role: 'assistant', content: `Sorry, I couldn't answer that: ${err.message}` }])
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="chat-panel">
      <div className="section-title">Ask Guardian</div>
      {messages.length === 0 && (
        <div className="chat-suggestions">
          {QUICK_QUESTIONS.map((q, i) => (
            <span className="example-chip" key={i} onClick={() => send(q)}>{q}</span>
          ))}
        </div>
      )}
      {messages.length > 0 && (
        <div className="chat-messages" ref={scrollRef}>
          {messages.map((m, i) => (
            <div className={`chat-msg ${m.role}`} key={i}>{m.content}</div>
          ))}
          {sending && <div className="chat-msg assistant"><span className="spinner small" /></div>}
        </div>
      )}
      <div className="chat-input-row">
        <input
          type="text" value={input} onChange={e => setInput(e.target.value)}
          placeholder="Ask about this result…"
          onKeyDown={e => e.key === 'Enter' && send()}
        />
        <button className="chat-send" onClick={() => send()} disabled={sending || !input.trim()}>Ask</button>
      </div>
    </div>
  )
}

function SafetyCoach({ report, onTeachAnother }) {
  const [learnMoreOpen, setLearnMoreOpen] = useState(false)
  if (report.content_type === 'legitimate') return null

  const whyDangerous = (report.flagged_phrases || []).filter(f => f.explanation)

  return (
    <div className="safety-coach">
      <div className="sc-header">🎓 What happened & why</div>

      <div className="sc-step">
        <div className="sc-step-label">What happened</div>
        <div className="sc-step-body">{report.verdict} — {(report.reasons || [])[0] || 'this content was analyzed for risk.'}</div>
      </div>

      {whyDangerous.length > 0 && (
        <div className="sc-step">
          <div className="sc-step-label">Why it's dangerous</div>
          <div className="sc-step-body">
            {whyDangerous.map((f, i) => (
              <div key={i}>• {f.explanation}</div>
            ))}
          </div>
        </div>
      )}

      <div className="guardian-lesson">
        <div className="gl-header">🧠 Guardian Lesson</div>
        {report.biggest_warning_sign && (
          <div className="gl-line">For this particular scam, the biggest warning sign was <b>{report.biggest_warning_sign}</b>.</div>
        )}
        <div className="gl-rule">
          <span>Remember this rule</span>
          <p>{report.educational_tip}</p>
        </div>

        {report.learn_more && (
          <div className="sc-learn-more">
            <span className="ev-toggle" onClick={() => setLearnMoreOpen(o => !o)}>
              {learnMoreOpen ? '▲ Hide learn more' : '▼ Learn more about this scam category'}
            </span>
            {learnMoreOpen && <p>{report.learn_more}</p>}
          </div>
        )}

        {onTeachAnother && (
          <button className="gl-teach-btn" onClick={onTeachAnother}>Got it — teach me another example</button>
        )}
      </div>
    </div>
  )
}

function HowThisWasAnalyzed({ report }) {
  const [openAgent, setOpenAgent] = useState(null)
  const confidences = report.agent_confidences || {}
  const names = Object.keys(confidences)
  if (names.length === 0) return null

  function detailFor(name) {
    const rc = report.risk_components || {}
    if (name === 'Scam Agent') return `Scam probability: ${rc['Scam probability'] ?? '—'}%.`
    if (name === 'Psychology Agent') {
      const top = (report.manipulation_techniques || []).slice(0, 3).map(t => `${t.name} (${t.score}%)`).join(', ')
      return `Overall manipulation score: ${rc['Manipulation techniques'] ?? '—'}%.${top ? ' Top techniques: ' + top + '.' : ''}`
    }
    if (name === 'Fact Check Agent') {
      const n = (report.source_comparison || []).length
      return report.claim_summary ? `Claim checked: "${report.claim_summary}". ${n} source(s) compared.` : 'No specific factual claim was found to check.'
    }
    if (name === 'URL Agent') {
      const sb = report.safe_browsing
      return `URL risk: ${rc['URL risk'] ?? '—'}%.${sb?.checked ? (sb.threat_found ? ' Safe Browsing found a known threat.' : ' Safe Browsing found no known threats.') : ''}`
    }
    if (name === 'Vision Agent') return report.visual_note || 'Read the visible text from the image.'
    return ''
  }

  return (
    <div className="hwa">
      <div className="hwa-title">How this was analyzed — click a stage</div>
      <div className="hwa-stages">
        {names.map((name, i) => (
          <span key={i} className={`hwa-chip ${openAgent === name ? 'open' : ''}`} onClick={() => setOpenAgent(o => o === name ? null : name)}>
            ✓ {name}
          </span>
        ))}
      </div>
      {openAgent && (
        <div className="hwa-detail">
          <b>{openAgent}:</b> {AGENT_INFO[openAgent]}
          <div className="hwa-result">{detailFor(openAgent)}</div>
        </div>
      )}
    </div>
  )
}

function Report({ report, analyzedContent, refs, onTeachAnother }) {
  if (!report) {
    return (
      <div className="report-empty">
        <div className="glyph2" />
        <p>Submit a message, link, or screenshot to see the credibility and scam risk breakdown here.</p>
      </div>
    )
  }
  const rc = riskColor(report.risk_level)
  const sb = report.safe_browsing
  const confidences = report.agent_confidences || {}
  const evidenceSources = report.evidence_sources || {}

  return (
    <div>
      {/* HERO — the whole story in seconds, before any technical detail */}
      <div ref={refs?.decisionRef}>
        <InvestigationHeroCard
          report={report}
          onSeeMore={() => {
            const target = (report.attack_chain || []).length > 0 ? refs?.attackRef : refs?.whyRef
            target?.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }}
        />
      </div>

      <div className="report-actions">
        <button className="pdf-btn" onClick={() => exportPdf(report)}>Export PDF</button>
      </div>

      {(report.agent_errors || []).length > 0 && (
        <div className="agent-error-banner">
          {report.agent_errors.join(', ')} unavailable for this scan — the report below is based on the agents that succeeded.
        </div>
      )}

      {Object.keys(evidenceSources).length > 0 && (
        <div className="source-status-row">
          {Object.entries(evidenceSources).map(([key, status], i) => {
            const s = sourceStatusLabel(status)
            return <span className={`source-chip ${s.cls}`} key={i}>{SOURCE_LABELS[key] || key}: {s.text}</span>
          })}
        </div>
      )}

      {sb && (
        <div className={`sb-badge ${sb.checked ? (sb.threat_found ? 'threat' : 'clear') : 'unchecked'}`}>
          {sb.checked
            ? (sb.threat_found ? `Google Safe Browsing: threat detected (${sb.threat_types.join(', ')})` : 'Google Safe Browsing: no known threats')
            : 'Google Safe Browsing: not checked (no API key configured)'}
        </div>
      )}

      <DecisionBanner report={report} />

      {/* TRUST — secondary supporting detail beneath the decision */}
      <div className="section-title">Trust assessment</div>
      <div className="trust-head" ref={refs?.trustRef}>
        <TrustGauge score={report.trust_score} />
        <div className="case-head" style={{ flex: 1 }}>
          <div className="verdict-block">
            <div className="verdict-label">{(report.content_type || '').replace(/_/g, ' ')}</div>
            <div className="verdict">{report.verdict}</div>
          </div>
          <div className={`stamp ${rc.cls}`}>{report.risk_level}</div>
        </div>
      </div>
      {report.trust_breakdown && <TrustBreakdown breakdown={report.trust_breakdown} />}

      {/* WHY — the investigation's evidence */}
      <div className="section-title" ref={refs?.whyRef}>Why does Guardian believe this?</div>

      {(report.flagged_phrases || []).length > 0 && (
        <div className="quote-list">
          {report.flagged_phrases.map((f, i) => <EvidenceItem f={f} key={i} />)}
        </div>
      )}

      <ul className="reason-list">
        {(report.reasons || []).map((r, i) => <li key={i}>{r}</li>)}
      </ul>

      {Object.keys(report.risk_components || {}).length > 0 && (
        <>
          <div className="subsection-title">Risk components</div>
          {Object.entries(report.risk_components).map(([label, value], i) => (
            <div className="factor-row" key={i}>
              <div className="factor-name">{label}</div>
              <div className="factor-bar">
                <div className="factor-fill" style={{ width: `${value}%`, background: rc.c }} />
              </div>
              <div className="factor-val">{value}</div>
            </div>
          ))}
        </>
      )}

      {(report.manipulation_techniques || []).length > 0 && (
        <>
          <div className="subsection-title">Manipulation techniques detected</div>
          {report.manipulation_techniques.map((t, i) => (
            <div className="factor-row" key={i}>
              <div className="factor-name">{t.name}</div>
              <div className="factor-bar">
                <div className="factor-fill" style={{ width: `${t.score}%`, background: 'var(--brand)' }} />
              </div>
              <div className="factor-val">{t.score}</div>
            </div>
          ))}
        </>
      )}

      {Object.keys(confidences).length > 0 && (
        <div ref={refs?.consensusRef}>
          <div className="subsection-title">AI consensus panel</div>
          <div className="agent-conf-grid">
            {Object.entries(confidences).map(([name, val], i) => (
              <div className="agent-conf-item" key={i}>
                <div className="agent-conf-name">{name}</div>
                <div className="agent-conf-val">{val}%</div>
              </div>
            ))}
            <div className="agent-conf-item consensus">
              <div className="agent-conf-name">Final Consensus</div>
              <div className="agent-conf-val">{report.consensus_confidence}%</div>
            </div>
          </div>
          <HowThisWasAnalyzed report={report} />
        </div>
      )}

      {(report.source_comparison || []).length > 0 && (
        <>
          <div className="subsection-title">Fact-check comparison</div>
          <div className="factcheck-card">
            {report.claim_summary && (
              <div className="claim-line"><span>Claim</span><p>{report.claim_summary}</p></div>
            )}
            {report.source_comparison.map((s, i) => (
              <div className="source-row" key={i}>
                <span className="source-name">{s.source}</span>
                <span className={`source-finding ${findingClass(s.finding)}`}>{s.finding}</span>
              </div>
            ))}
            {confidences['Fact Check Agent'] !== undefined && (
              <div className="claim-confidence">Confidence: {confidences['Fact Check Agent']}%</div>
            )}
          </div>
        </>
      )}

      {/* THREAT DNA — identity + pattern recognition */}
      <div ref={refs?.dnaRef}>
        <ThreatDnaCard report={report} />
      </div>

      {/* PREDICT — what could happen (hero placement, not buried) */}
      {(report.attack_chain || []).length > 0 && (
        <div ref={refs?.attackRef}>
          <div className="section-title">What could happen if you engage?</div>
          <div className="attack-chain">
            {report.attack_chain.map((s, i) => (
              <div className="attack-stage" key={i}>
                <div className="attack-num">{i + 1}</div>
                <div className="attack-body">
                  <div className="attack-stage-name">{s.stage}</div>
                  <div className="attack-desc">{s.description}</div>
                  <div className="attack-mitigation"><b>Stop it here:</b> {s.mitigation}</div>
                </div>
              </div>
            ))}
          </div>
          {(report.attack_prevention_checklist || []).length > 0 && (
            <div className="prevention-checklist">
              <div className="pc-title">Stop here</div>
              {report.attack_prevention_checklist.map((item, i) => (
                <div className="pc-item" key={i}>✓ {item}</div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* PROTECT — the recommendation, restated plainly */}
      <div className="subsection-title" ref={refs?.recoRef}>Recommended action</div>
      <div className="reco-box">{report.recommendation}</div>

      {/* LEARN — Guardian Lesson */}
      <div ref={refs?.lessonRef}>
        <SafetyCoach report={report} onTeachAnother={onTeachAnother} />
      </div>

      <GuardianChat report={report} content={analyzedContent} />
    </div>
  )
}

function RiskTrend({ trend }) {
  if (!trend || trend.length < 2) return null
  const w = 100, h = 32
  const points = trend.map((t, i) => {
    const x = (i / (trend.length - 1)) * w
    const y = h - (t.risk_score / 100) * h
    return `${x},${y}`
  }).join(' ')
  return (
    <div className="trend-wrap">
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" height="48" preserveAspectRatio="none">
        <polyline points={points} fill="none" stroke="var(--brand)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  )
}

export default function App() {
  const [theme, setTheme] = useState(() => {
    const saved = localStorage.getItem('adg-theme')
    if (saved) return saved
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  })
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('adg-theme', theme)
  }, [theme])

  const [tab, setTab] = useState('text')
  const [demoOpen, setDemoOpen] = useState(false)
  const [textValue, setTextValue] = useState('')
  const [urlValue, setUrlValue] = useState('')
  const [imageFile, setImageFile] = useState(null)
  const [imagePreview, setImagePreview] = useState(null)
  const [loading, setLoading] = useState(false)
  const [stageIdx, setStageIdx] = useState(0)
  const [error, setError] = useState(null)
  const [report, setReport] = useState(null)
  const [analyzedContent, setAnalyzedContent] = useState('')
  const [health, setHealth] = useState(null)
  const [dashboard, setDashboard] = useState({
    total: 0, high_risk: 0, medium_risk: 0, low_risk: 0, scam_count: 0, misinfo_count: 0,
    avg_trust_score: 0, top_manipulation_tactics: [], most_common_scam_type: null,
    scam_type_breakdown: [], url_safety: { safe: 0, unsafe: 0 },
    today: { total: 0, high_risk: 0, fake_news: 0, phishing: 0 }, risk_trend: [], recent: [],
  })
  const stageTimer = useRef(null)
  const judgeTimer = useRef(null)
  const [judgeStepIdx, setJudgeStepIdx] = useState(null)
  const sectionRefs = {
    decisionRef: useRef(null),
    consensusRef: useRef(null),
    dnaRef: useRef(null),
    trustRef: useRef(null),
    attackRef: useRef(null),
    recoRef: useRef(null),
    lessonRef: useRef(null),
    whyRef: useRef(null),
  }
  const refKeyByJudgeKey = {
    decision: 'decisionRef', consensus: 'consensusRef', dna: 'dnaRef',
    trust: 'trustRef', attack: 'attackRef', reco: 'recoRef', lesson: 'lessonRef',
  }

  const refreshDashboard = useCallback(() => {
    fetch('/api/history').then(r => r.json()).then(setDashboard).catch(() => {})
  }, [])

  useEffect(() => {
    fetch('/api/health').then(r => r.json()).then(setHealth).catch(() => setHealth({ status: 'unreachable' }))
    refreshDashboard()
  }, [refreshDashboard])

  function handleFile(e) {
    const file = e.target.files[0]
    if (!file) return
    setImageFile(file)
    setImagePreview(URL.createObjectURL(file))
  }

  function startPipelineAnim(mode) {
    setStageIdx(0)
    const stages = PIPELINE_STAGES[mode] || PIPELINE_STAGES.text
    let i = 0
    stageTimer.current = setInterval(() => {
      i = Math.min(i + 1, stages.length - 1)
      setStageIdx(i)
    }, 800)
  }
  function stopPipelineAnim() {
    if (stageTimer.current) clearInterval(stageTimer.current)
    stageTimer.current = null
  }

  async function runScan(override) {
    const scanTab = override?.tab ?? tab
    const scanText = override?.tab === 'text' ? override.value : textValue
    const scanUrl = override?.tab === 'url' ? override.value : urlValue

    setError(null)
    setLoading(true)
    startPipelineAnim(scanTab)
    const stages = PIPELINE_STAGES[scanTab] || PIPELINE_STAGES.text
    try {
      let res
      if (scanTab === 'text') {
        if (!scanText.trim()) { setError('Please paste some text first.'); setLoading(false); stopPipelineAnim(); return }
        res = await fetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'text', content: scanText }),
        })
      } else if (scanTab === 'url') {
        if (!scanUrl.trim()) { setError('Please enter a URL first.'); setLoading(false); stopPipelineAnim(); return }
        res = await fetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'url', content: scanUrl }),
        })
      } else {
        if (!imageFile) { setError('Please upload a screenshot first.'); setLoading(false); stopPipelineAnim(); return }
        const form = new FormData()
        form.append('file', imageFile)
        res = await fetch('/api/analyze-image', { method: 'POST', body: form })
      }

      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.detail || `Request failed (${res.status})`)
      }
      const data = await res.json()
      stopPipelineAnim()
      setStageIdx(stages.length) // flash the checklist as fully complete
      await new Promise(r => setTimeout(r, 450))
      setReport(data)
      setAnalyzedContent(scanTab === 'text' ? scanText : scanTab === 'url' ? scanUrl : (data.extracted_text || ''))
      refreshDashboard()
    } catch (err) {
      setError(err.message || 'Analysis failed. Please try again.')
    } finally {
      setLoading(false)
      stopPipelineAnim()
    }
  }

  function runDemo(scenario) {
    setTab(scenario.tab)
    if (scenario.tab === 'text') setTextValue(scenario.value)
    if (scenario.tab === 'url') setUrlValue(scenario.value)
    runScan({ tab: scenario.tab, value: scenario.value })
  }

  function teachAnother() {
    const others = DEMO_SCENARIOS.filter(s => s.tab === 'text')
    runDemo(others[Math.floor(Math.random() * others.length)])
  }

  async function runJudgeDemo() {
    setDemoOpen(false)
    if (judgeTimer.current) clearInterval(judgeTimer.current)
    setJudgeStepIdx(null)
    setTab('text')
    setTextValue(JUDGE_DEMO_CONTENT)
    await runScan({ tab: 'text', value: JUDGE_DEMO_CONTENT })
    // guided walkthrough starts once the report has rendered
    setTimeout(() => {
      let i = 0
      setJudgeStepIdx(0)
      judgeTimer.current = setInterval(() => {
        i += 1
        if (i >= JUDGE_STEPS.length) {
          clearInterval(judgeTimer.current)
          judgeTimer.current = null
          setJudgeStepIdx(null)
          return
        }
        setJudgeStepIdx(i)
      }, 2200)
    }, 300)
  }

  useEffect(() => {
    if (judgeStepIdx === null) return
    const refKey = refKeyByJudgeKey[JUDGE_STEPS[judgeStepIdx].key]
    const el = sectionRefs[refKey]?.current
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [judgeStepIdx])

  useEffect(() => () => { if (judgeTimer.current) clearInterval(judgeTimer.current) }, [])

  const {
    total, high_risk, medium_risk, low_risk,
    avg_trust_score, top_manipulation_tactics, most_common_scam_type, scam_type_breakdown, url_safety, today, risk_trend, recent,
  } = dashboard
  const stages = PIPELINE_STAGES[tab] || PIPELINE_STAGES.text

  return (
    <div className="wrap">
      <header>
        <div className="brandmark">
          <div className="glyph" />
          <div>
            <h1>AI Digital Guardian</h1>
            <div className="tagline">Investigates suspicious content like a cybersecurity analyst — evidence, patterns, predictions, and prevention</div>
          </div>
        </div>
        <div className="header-controls">
          {health && (
            <div className={`status-pill ${health.api_key_configured ? 'ok' : 'bad'}`}>
              {health.api_key_configured ? 'API connected' : health.status === 'unreachable' ? 'Backend unreachable' : 'API key missing'}
            </div>
          )}
          <button
            className="icon-btn"
            onClick={() => setTheme(t => (t === 'dark' ? 'light' : 'dark'))}
            aria-label="Toggle dark mode"
            title="Toggle dark mode"
          >
            {theme === 'dark' ? '☀' : '☾'}
          </button>
        </div>
      </header>

      <div className="grid">
        <div className="panel">
          <div className="panel-head">
            <span className="eyebrow">Submit content</span>
            <div className="demo-wrap">
              <button className="judge-cta" onClick={runJudgeDemo}>🛡 See how Guardian investigates a threat →</button>
              <button className="demo-btn" onClick={() => setDemoOpen(o => !o)}>🎬</button>
              {demoOpen && (
                <div className="demo-menu">
                  {DEMO_SCENARIOS.map((s, i) => (
                    <div className="demo-item" key={i} onClick={() => { setDemoOpen(false); runDemo(s) }}>{s.label}</div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="tabs">
            <div className={`tab ${tab === 'text' ? 'active' : ''}`} onClick={() => setTab('text')}>Message / Article</div>
            <div className={`tab ${tab === 'url' ? 'active' : ''}`} onClick={() => setTab('url')}>URL</div>
            <div className={`tab ${tab === 'image' ? 'active' : ''}`} onClick={() => setTab('image')}>Screenshot</div>
          </div>
          <div className="panel-body">
            {tab === 'text' && (
              <div>
                <label className="field-label">Paste an email, SMS, WhatsApp message, tweet or news article</label>
                <textarea
                  value={textValue}
                  onChange={e => setTextValue(e.target.value)}
                  placeholder="Congratulations! You have won PKR 500,000. Click here to claim..."
                />
                <div className="examples">
                  <span className="example-chip" onClick={() => setTextValue(EXAMPLES.prize)}>Prize scam SMS</span>
                  <span className="example-chip" onClick={() => setTextValue(EXAMPLES.job)}>Fake job offer</span>
                  <span className="example-chip" onClick={() => setTextValue(EXAMPLES.news)}>Sensational news post</span>
                  <span className="example-chip" onClick={() => setTextValue(EXAMPLES.otp)}>OTP phishing</span>
                </div>
              </div>
            )}
            {tab === 'url' && (
              <div>
                <label className="field-label">Paste a website or link</label>
                <input type="text" value={urlValue} onChange={e => setUrlValue(e.target.value)} placeholder="https://example-secure-verify.com/login" />
                <div className="examples">
                  <span className="example-chip" onClick={() => setUrlValue('http://paypa1-verify-account.com')}>Typosquat example</span>
                </div>
              </div>
            )}
            {tab === 'image' && (
              <div>
                <label className="field-label">Upload a screenshot (chat, email, post, or image to check)</label>
                <div className="dropzone" onClick={() => document.getElementById('fileInput').click()}>
                  <div className="eyebrow">Click to upload</div>
                  <p>PNG or JPG — the AI reads the text directly from the image</p>
                </div>
                <input id="fileInput" type="file" accept="image/*" style={{ display: 'none' }} onChange={handleFile} />
                {imagePreview && <img id="imgPreview" src={imagePreview} alt="Upload preview" />}
              </div>
            )}

            <button className="scan-btn" onClick={runScan} disabled={loading}>
              {loading ? <span className="spinner" /> : 'Analyze content'}
            </button>
            {loading && (
              <div className="pipeline-anim">
                <div className="pipeline-header">🛡 GUARDIAN INVESTIGATION</div>
                {stages.map((s, i) => (
                  <div key={i} className={`pipeline-step ${i < stageIdx ? 'done' : i === stageIdx ? 'active' : ''}`}>
                    <span className="dot" />{i < stageIdx ? '✓ ' : ''}{s}
                  </div>
                ))}
              </div>
            )}
            {error && <div className="error-box">{error}</div>}
            <div className="foot-note">Analysis runs through a multi-agent AI pipeline and live heuristic checks. Always verify high-risk results independently before acting.</div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head"><span className="eyebrow">Scan report</span></div>
          <div className="panel-body">
            <Report report={report} analyzedContent={analyzedContent} refs={sectionRefs} onTeachAnother={teachAnother} />
          </div>
        </div>
      </div>

      {judgeStepIdx !== null && (
        <div className="judge-overlay">
          <div className="judge-badge">
            Step {judgeStepIdx + 1} of {JUDGE_STEPS.length}: {JUDGE_STEPS[judgeStepIdx].label}
          </div>
        </div>
      )}

      <div className="dash">
        <div className="panel">
          <div className="panel-head"><span className="eyebrow">🗺 My Threat Landscape</span></div>
          <div className="panel-body">
            <div className="landscape-title">YOUR DIGITAL THREAT LANDSCAPE</div>
            <div className="dash-grid">
              <div className="metric"><div className="n">{total}</div><div className="l">Items analyzed</div></div>
              <div className="metric"><div className="n">{high_risk}</div><div className="l">High-risk threats</div></div>
              <div className="metric"><div className="n" style={{ fontSize: 15 }}>{most_common_scam_type || '—'}</div><div className="l">Most common threat</div></div>
              <div className="metric"><div className="n" style={{ fontSize: 15 }}>{top_manipulation_tactics[0]?.name || '—'}</div><div className="l">Most common manipulation</div></div>
              <div className="metric"><div className="n">{avg_trust_score}</div><div className="l">Average trust</div></div>
            </div>

            <div className="section-title">Today's activity</div>
            <div className="dash-grid">
              <div className="metric"><div className="n">{today.total}</div><div className="l">Scans today</div></div>
              <div className="metric"><div className="n">{today.high_risk}</div><div className="l">High risk today</div></div>
              <div className="metric"><div className="n">{today.fake_news}</div><div className="l">Fake news today</div></div>
              <div className="metric"><div className="n">{today.phishing}</div><div className="l">Phishing today</div></div>
            </div>

            {risk_trend.length > 1 && (
              <>
                <div className="section-title">Risk trend (recent scans)</div>
                <RiskTrend trend={risk_trend} />
              </>
            )}

            <div className="section-title">Risk distribution</div>
            <div className="dist-bar">
              {total === 0 ? (
                <div className="dist-seg" style={{ width: '100%', background: 'var(--paper-2)' }} />
              ) : (
                <>
                  {low_risk > 0 && <div className="dist-seg" style={{ width: `${low_risk / total * 100}%`, background: 'var(--safe)' }} />}
                  {medium_risk > 0 && <div className="dist-seg" style={{ width: `${medium_risk / total * 100}%`, background: 'var(--warning)' }} />}
                  {high_risk > 0 && <div className="dist-seg" style={{ width: `${high_risk / total * 100}%`, background: 'var(--danger)' }} />}
                </>
              )}
            </div>
            <div className="legend">
              <span><i style={{ background: 'var(--safe)' }} />Low</span>
              <span><i style={{ background: 'var(--warning)' }} />Medium</span>
              <span><i style={{ background: 'var(--danger)' }} />High / critical</span>
            </div>

            {scam_type_breakdown.length > 0 && (
              <>
                <div className="section-title">Scam types detected</div>
                {scam_type_breakdown.map((t, i) => (
                  <div className="factor-row" key={i}>
                    <div className="factor-name">{t.name}</div>
                    <div className="factor-bar">
                      <div className="factor-fill" style={{ width: `${(t.count / scam_type_breakdown[0].count) * 100}%`, background: 'var(--danger)' }} />
                    </div>
                    <div className="factor-val">{t.count}</div>
                  </div>
                ))}
              </>
            )}

            {(url_safety.safe + url_safety.unsafe) > 0 && (
              <>
                <div className="section-title">Safe vs. unsafe URLs scanned</div>
                <div className="url-safety-row">
                  <div className="us-pill safe">{url_safety.safe} safe</div>
                  <div className="us-pill unsafe">{url_safety.unsafe} unsafe</div>
                </div>
              </>
            )}

            {top_manipulation_tactics.length > 0 && (
              <>
                <div className="section-title">Common manipulation tactics</div>
                {top_manipulation_tactics.map((t, i) => (
                  <div className="factor-row" key={i}>
                    <div className="factor-name">{t.name}</div>
                    <div className="factor-bar">
                      <div className="factor-fill" style={{ width: `${(t.count / top_manipulation_tactics[0].count) * 100}%`, background: 'var(--brand)' }} />
                    </div>
                    <div className="factor-val">{t.count}</div>
                  </div>
                ))}
              </>
            )}

            <div className="section-title">Your recent threats</div>
            {recent.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--ink-faint)' }}>No scans yet.</div>
            ) : (
              recent.map((h, i) => {
                const rc = riskColor(h.risk_level)
                const dot = h.risk_level === 'Low' ? '🟢' : h.risk_level === 'Medium' ? '🟠' : '🔴'
                const dateStr = h.timestamp ? new Date(h.timestamp).toLocaleDateString(undefined, { day: '2-digit', month: 'short' }) : ''
                return (
                  <div className="history-row" key={i}>
                    <span className="history-date">{dateStr}</span>
                    <span className="history-verdict">{h.verdict}</span>
                    <span className="badge" style={{ background: rc.bg, color: rc.c }}>{dot} {h.risk_level}</span>
                  </div>
                )
              })
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
