import express from 'express'
import cors from 'cors'
import rateLimit from 'express-rate-limit'
import { initializeApp, cert, getApps } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'

const required = ['DEEPSEEK_API_KEY', 'FIREBASE_SERVICE_ACCOUNT_JSON']
for (const name of required) {
  if (!process.env[name]) {
    console.error(`Missing required environment variable: ${name}`)
    process.exit(1)
  }
}

let serviceAccount
try {
  serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)
  if (serviceAccount.private_key) serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n')
} catch {
  console.error('FIREBASE_SERVICE_ACCOUNT_JSON must contain valid service-account JSON.')
  process.exit(1)
}

if (!getApps().length) initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id })
const auth = getAuth()
const db = getFirestore()
const app = express()
const port = Number(process.env.PORT || 10000)
const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173')
  .split(',').map(v => v.trim()).filter(Boolean)

app.disable('x-powered-by')
app.use(cors({
  origin(origin, callback) {
    // Requests without Origin are allowed for health checks and server-side callers;
    // all schedule parsing requests still require a valid Firebase ID token.
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true)
    return callback(new Error('Origin is not allowed by CORS.'))
  },
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  maxAge: 86400,
}))
app.use(express.json({ limit: '1mb' }))
app.use('/api/', rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false }))

app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }))

const cleanString = (value, max = 300) => typeof value === 'string' ? value.trim().slice(0, max) : ''

app.post('/api/parse-schedule', async (req, res) => {
  try {
    const authorization = req.headers.authorization || ''
    const match = authorization.match(/^Bearer\s+(.+)$/i)
    if (!match) return res.status(401).json({ error: 'Sign in before importing a schedule.' })

    let decoded
    try { decoded = await auth.verifyIdToken(match[1]) }
    catch { return res.status(401).json({ error: 'Your session is invalid or expired. Sign in again.' }) }

    const { storeId, content, fileName, referenceDate } = req.body || {}
    if (typeof storeId !== 'string' || !storeId.trim() || typeof content !== 'string' || typeof fileName !== 'string') {
      return res.status(400).json({ error: 'storeId, fileName, and extracted document content are required.' })
    }
    if (!content.trim() || content.length > 120000) {
      return res.status(400).json({ error: 'Document text must be between 1 and 120,000 characters.' })
    }

    const access = await db.doc(`storeAccess/${decoded.uid}`).get()
    const storeIds = access.data()?.storeIds
    if (!Array.isArray(storeIds) || !storeIds.includes(storeId)) {
      return res.status(403).json({ error: 'You do not have access to this store.' })
    }

    const system = `You extract employee shift schedules from messy documents. Return ONLY valid JSON with this shape: {"shifts":[{"date":"YYYY-MM-DD","employeeName":"Full Name","role":"Position or empty string","startTime":"HH:mm","endTime":"HH:mm","breakMinutes":30,"notes":"","confidence":0.0,"warnings":[]}]}.
Rules: identify every distinct shift; preserve employee names; normalize times to 24-hour HH:mm; convert dates to YYYY-MM-DD; use the reference date ${cleanString(referenceDate, 10)} only to resolve relative dates when justified; never invent a missing date, employee, or time. If a field cannot be determined, use an empty string for date/name/time and add a warning. Breaks are integer minutes (0 if not stated). Ignore totals, availability notes, and non-shift rows. Do not combine separate shifts. Keep notes concise. Maximum 400 shifts.`

    const providerResponse = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: `Filename: ${cleanString(fileName, 200)}\n\nExtracted schedule:\n${content}` },
        ],
      }),
      signal: AbortSignal.timeout(90000),
    })

    if (!providerResponse.ok) {
      const detail = (await providerResponse.text()).slice(0, 500)
      console.error('DeepSeek request failed:', providerResponse.status, detail)
      return res.status(502).json({ error: `The AI provider returned HTTP ${providerResponse.status}. Check the backend logs.` })
    }

    const providerData = await providerResponse.json()
    const raw = providerData.choices?.[0]?.message?.content
    if (typeof raw !== 'string' || !raw) return res.status(502).json({ error: 'The AI returned an empty response.' })

    let parsed
    try { parsed = JSON.parse(raw) }
    catch { return res.status(502).json({ error: 'The AI response was not valid JSON. Please try again.' }) }
    if (!Array.isArray(parsed.shifts)) return res.status(502).json({ error: 'The AI response did not contain a shifts array.' })

    const shifts = parsed.shifts.slice(0, 400).map(s => ({
      date: cleanString(s?.date, 10),
      employeeName: cleanString(s?.employeeName, 120),
      role: cleanString(s?.role, 120),
      startTime: cleanString(s?.startTime, 5),
      endTime: cleanString(s?.endTime, 5),
      breakMinutes: Number.isFinite(Number(s?.breakMinutes)) ? Math.max(0, Math.min(240, Math.round(Number(s.breakMinutes)))) : 0,
      notes: cleanString(s?.notes, 500),
      confidence: Number.isFinite(Number(s?.confidence)) ? Math.max(0, Math.min(1, Number(s.confidence))) : undefined,
      warnings: Array.isArray(s?.warnings) ? s.warnings.filter(v => typeof v === 'string').slice(0, 5).map(v => v.slice(0, 200)) : [],
    }))
    return res.status(200).json({ shifts })
  } catch (error) {
    console.error('Schedule parsing failed:', error)
    return res.status(500).json({ error: 'The schedule could not be parsed. Check the Render service logs.' })
  }
})

app.use((error, _req, res, _next) => {
  if (error?.message === 'Origin is not allowed by CORS.') return res.status(403).json({ error: error.message })
  console.error('Unhandled backend error:', error)
  return res.status(500).json({ error: 'Unexpected backend error.' })
})

app.listen(port, '0.0.0.0', () => console.log(`Payroll AI backend listening on ${port}`))
