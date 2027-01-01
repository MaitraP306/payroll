
import 'dotenv/config'
import fs from 'node:fs'
import express from 'express'
import cors from 'cors'
import rateLimit from 'express-rate-limit'
import { initializeApp, cert, getApps } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'

// -----------------------------------------------------------------------------
// Environment and Firebase initialization
// -----------------------------------------------------------------------------

const required = ['GOOGLE_API_KEY', 'FIREBASE_SERVICE_ACCOUNT_PATH']

for (const name of required) {
  if (!process.env[name]) {
    console.error(`Missing required environment variable: ${name}`)
    process.exit(1)
  }
}

let serviceAccount

try {
  serviceAccount = JSON.parse(
    fs.readFileSync(process.env.FIREBASE_SERVICE_ACCOUNT_PATH, 'utf8')
  )

  if (serviceAccount.private_key) {
    serviceAccount.private_key =
      serviceAccount.private_key.replace(/\\n/g, '\n')
  }
} catch (error) {
  console.error('Could not load Firebase service account:', error.message)
  process.exit(1)
}

if (!getApps().length) {
  initializeApp({
    credential: cert(serviceAccount),
    projectId: serviceAccount.project_id,
  })
}

const auth = getAuth()
const db = getFirestore()

const app = express()
const port = Number(process.env.PORT || 10000)

const allowedOrigins = (
  process.env.ALLOWED_ORIGINS ||
  'http://localhost:5173,http://127.0.0.1:5173'
)
  .split(',')
  .map(value => value.trim())
  .filter(Boolean)

app.disable('x-powered-by')

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true)
    }

    return callback(new Error('Origin is not allowed by CORS.'))
  },
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  maxAge: 86400,
}))

app.use(express.json({ limit: '1mb' }))

app.use('/api/', rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
}))

// -----------------------------------------------------------------------------
// General helpers
// -----------------------------------------------------------------------------

const cleanString = (value, max = 300) =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

function normalizeClockTime(value) {
  if (typeof value !== 'string') return ''

  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/)

  if (!match) return ''

  const hour = Number(match[1])
  const minute = Number(match[2])

  if (hour > 23 || minute > 59) return ''

  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

function isValidTime(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false

  const date = new Date(`${value}T00:00:00.000Z`)

  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
}

// -----------------------------------------------------------------------------
// Store settings and closing-time resolution
// Firestore schema: storeSettings/{storeId}
// Expected fields: openTime and closeTime (HH:mm)
// -----------------------------------------------------------------------------

function getStoreClosingTime(storeSettings) {
  if (!storeSettings || typeof storeSettings !== 'object') return ''
  return normalizeClockTime(storeSettings.closeTime)
}

function resolveClosingMarkers(shifts, storeSettings) {
  const closingTime = getStoreClosingTime(storeSettings)

  return shifts.map(shift => {
    const isClosingMarker = /^(c|close|closing)$/i.test(
      String(shift.endTime || '').trim()
    )

    if (!isClosingMarker) return shift

    if (!closingTime) {
      return {
        ...shift,
        endTime: '',
        warnings: [
          ...new Set([
            ...(shift.warnings || []),
            'End time is marked C (closing), but storeSettings.closeTime is missing or invalid.',
          ]),
        ].slice(0, 5),
      }
    }

    return {
      ...shift,
      endTime: closingTime,
      notes: [
        shift.notes,
        'End time resolved from storeSettings.closeTime (C).',
      ].filter(Boolean).join(' '),
    }
  })
}

// -----------------------------------------------------------------------------
// Gemini fallback models
// -----------------------------------------------------------------------------

// Override this list through GEMINI_MODELS in your environment.
const DEFAULT_GEMINI_MODELS = [
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-flash-latest',
]

const GEMINI_MODELS = (
  process.env.GEMINI_MODELS ||
  DEFAULT_GEMINI_MODELS.join(',')
)
  .split(',')
  .map(value => value.trim())
  .filter(Boolean)

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function generateWithGeminiFallback({
  system,
  userMessage,
  timeoutMs,
}) {
  const maxOutputTokens = Math.max(
    4096,
    Number(process.env.GEMINI_MAX_OUTPUT_TOKENS || 32768)
  )

  const maxRetries = Math.max(
    1,
    Math.min(3, Number(process.env.GEMINI_RETRIES_PER_MODEL || 2))
  )

  let lastError = null
  let sawTruncation = false

  const startedAt = Date.now()

  for (const model of GEMINI_MODELS) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      console.log('Gemini model attempt:', {
        model,
        attempt,
        maxOutputTokens,
      })

      let response

      try {
        response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': process.env.GOOGLE_API_KEY,
            },
            body: JSON.stringify({
              systemInstruction: {
                parts: [{ text: system }],
              },
              contents: [
                {
                  role: 'user',
                  parts: [{ text: userMessage }],
                },
              ],
              generationConfig: {
                temperature: 0,
                responseMimeType: 'application/json',
                maxOutputTokens,
              },
            }),
            signal: AbortSignal.timeout(timeoutMs),
          }
        )
      } catch (error) {
        lastError = {
          model,
          message:
            error?.name === 'TimeoutError' ||
            error?.name === 'AbortError'
              ? 'Request timed out.'
              : error.message,
        }

        console.error('Gemini request failed:', lastError)

        if (attempt < maxRetries) {
          await sleep(1500 * attempt)
          continue
        }

        break
      }

      let data

      try {
        data = await response.json()
      } catch {
        data = {}
      }

      if (!response.ok) {
        const status = response.status
        const message =
          data?.error?.message ||
          `Google API returned HTTP ${status}.`

        lastError = { model, status, message }

        console.error(
          `Gemini ${model} returned HTTP ${status}:`,
          message
        )

        if (status === 401 || status === 403) {
          const error = new Error(message)
          error.status = status
          throw error
        }

        if ([408, 429, 500, 502, 503, 504].includes(status)) {
          if (attempt < maxRetries) {
            await sleep(2000 * attempt)
            continue
          }
        }

        // Try the next model.
        break
      }

      const candidate = data.candidates?.[0]
      const finishReason = candidate?.finishReason

      const raw = Array.isArray(candidate?.content?.parts)
        ? candidate.content.parts
            .map(part =>
              typeof part?.text === 'string' ? part.text : ''
            )
            .filter(Boolean)
            .join('\n')
            .trim()
        : ''

      console.log('Gemini response diagnostics:', {
        selectedModel: model,
        finishReason,
        contentLength: raw.length,
        promptFeedback: data.promptFeedback?.blockReason || null,
      })

      if (data.promptFeedback?.blockReason) {
        lastError = {
          model,
          message: `Prompt blocked: ${data.promptFeedback.blockReason}`,
        }
        break
      }

      if (finishReason === 'MAX_TOKENS') {
        sawTruncation = true

        lastError = {
          model,
          message: 'The model reached its output-token limit.',
        }

        console.warn(
          `Gemini ${model} reached MAX_TOKENS; trying the next model.`
        )

        break
      }

      if (!raw) {
        lastError = {
          model,
          message: 'The model returned no usable text.',
        }
        break
      }

      console.log('Gemini extraction completed:', {
        durationMs: Date.now() - startedAt,
        selectedModel: model,
      })

      return {
        raw,
        selectedModel: model,
        finishReason,
      }
    }
  }

  const error = new Error(
    sawTruncation
      ? 'All configured Gemini models reached their output-token limits.'
      : `All configured Gemini models failed. ${lastError?.message || ''}`
  )

  error.status =
    lastError?.status ||
    (lastError?.message === 'Request timed out.' ? 504 : 502)

  error.sawTruncation = sawTruncation
  error.lastError = lastError

  throw error
}

// -----------------------------------------------------------------------------
// JSON extraction
// -----------------------------------------------------------------------------

function extractJSON(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('AI returned an empty response.')
  }

  const cleaned = input
    .replace(/^\uFEFF/, '')
    .replace(/```(?:json)?/gi, '')
    .trim()

  try {
    return JSON.parse(cleaned)
  } catch {
    // Try to extract a JSON object from surrounding text.
  }

  const start = cleaned.indexOf('{')

  if (start === -1) {
    throw new Error('No JSON object found in AI response.')
  }

  let depth = 0
  let inString = false
  let escaped = false

  for (let i = start; i < cleaned.length; i++) {
    const char = cleaned[i]

    if (inString) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = false
      }

      continue
    }

    if (char === '"') {
      inString = true
    } else if (char === '{') {
      depth++
    } else if (char === '}') {
      depth--

      if (depth === 0) {
        return JSON.parse(cleaned.slice(start, i + 1))
      }
    }
  }

  throw new Error('AI returned incomplete JSON.')
}

// -----------------------------------------------------------------------------
// Shift normalization
// -----------------------------------------------------------------------------

function normalizeShift(shift) {
  const breakValue = Number(shift?.breakMinutes)

  return {
    date: cleanString(shift?.date, 10),
    employeeName: cleanString(shift?.employeeName, 120),
    role: cleanString(shift?.role, 120),
    startTime: cleanString(shift?.startTime, 5),
    endTime: cleanString(shift?.endTime, 10),

    breakMinutes: Number.isFinite(breakValue)
      ? Math.max(0, Math.min(240, Math.round(breakValue)))
      : 0,

    notes: cleanString(shift?.notes, 500),

    warnings: Array.isArray(shift?.warnings)
      ? shift.warnings
          .filter(value => typeof value === 'string')
          .slice(0, 5)
          .map(value => value.slice(0, 200))
      : [],
  }
}

// -----------------------------------------------------------------------------
// Health check
// -----------------------------------------------------------------------------

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' })
})

// -----------------------------------------------------------------------------
// Schedule parsing endpoint
// -----------------------------------------------------------------------------

app.post('/api/parse-schedule', async (req, res) => {
  try {
    // 1. Authenticate the user.

    const authorization = req.headers.authorization || ''
    const match = authorization.match(/^Bearer\s+(.+)$/i)

    if (!match) {
      return res.status(401).json({
        error: 'Sign in before importing a schedule.',
      })
    }

    let decoded

    try {
      decoded = await auth.verifyIdToken(match[1])
    } catch {
      return res.status(401).json({
        error: 'Your session is invalid or expired. Sign in again.',
      })
    }

    // 2. Validate the request.

    const {
      storeId,
      content,
      fileName,
      referenceDate,
    } = req.body || {}

    if (
      typeof storeId !== 'string' ||
      !storeId.trim() ||
      typeof content !== 'string' ||
      typeof fileName !== 'string'
    ) {
      return res.status(400).json({
        error: 'storeId, fileName, and extracted document content are required.',
      })
    }

    if (!content.trim() || content.length > 120000) {
      return res.status(400).json({
        error: 'Document text must be between 1 and 120,000 characters.',
      })
    }

    // 3. Verify store access.

    const access = await db.doc(`storeAccess/${decoded.uid}`).get()
    const storeIds = access.data()?.storeIds

    if (!Array.isArray(storeIds) || !storeIds.includes(storeId)) {
      return res.status(403).json({
        error: 'You do not have access to this store.',
      })
    }

    // 4. Fetch operational hours from the same document used by SchedulePage.tsx.
    // Firestore path: storeSettings/{storeId}
    // Fields: openTime and closeTime.

    const storeSettingsSnapshot = await db
      .doc(`storeSettings/${storeId}`)
      .get()

    const storeSettings = storeSettingsSnapshot.exists
      ? storeSettingsSnapshot.data() || {}
      : {}

    const storeHours = {
      openTime: normalizeClockTime(storeSettings.openTime),
      closeTime: normalizeClockTime(storeSettings.closeTime),
    }
    const payrollRules = {
      breakUnder4Minutes: Number(storeSettings.payrollRules?.breakUnder4Minutes ?? 0),
      break4to5Minutes: Number(storeSettings.payrollRules?.break4to5Minutes ?? 15),
      breakOver5Minutes: Number(storeSettings.payrollRules?.breakOver5Minutes ?? 30),
    }

    console.log('Store operational hours loaded:', {
      storeId,
      settingsDocumentExists: storeSettingsSnapshot.exists,
      openTimeConfigured: Boolean(storeHours.openTime),
      closeTimeConfigured: Boolean(storeHours.closeTime),
    })

    // 5. Build the AI prompt.

    const system = `
You extract employee shifts from work schedules.

Return ONLY valid JSON in this exact structure:

{"shifts":[{"date":"YYYY-MM-DD","employeeName":"Full Name","role":"","startTime":"HH:mm","endTime":"HH:mm","breakMinutes":0}]}

GENERAL RULES:
- Extract every distinct employee shift.
- Do not omit employees or days.
- Preserve employee names as written.
- Use 24-hour HH:mm times.
- Use YYYY-MM-DD dates.
- Use reference date ${cleanString(referenceDate, 10)} only when it legitimately resolves a relative date.
- Never invent missing dates, employee names, roles, start times, or end times.
- If a required value is genuinely unreadable, use an empty string.
- breakMinutes must be an integer.
- Apply configured store break rules to each scheduled shift when no explicit break is printed: under 4 hours = ${payrollRules.breakUnder4Minutes} minutes; 4 through 5 hours inclusive = ${payrollRules.break4to5Minutes} minutes; over 5 hours = ${payrollRules.breakOver5Minutes} minutes.
- If the schedule explicitly specifies a break, use that explicit duration instead.
- Ignore totals, availability notes, and non-shift rows.
- Do not combine separate shifts.

PDF TABLE COLUMN MAPPING — CRITICAL:
- The extracted PDF text contains horizontal coordinates in the format [x=NUMBER].
- These coordinates represent the original horizontal positions of text in the PDF.
- Schedule tables are organized into vertical weekday columns.
- First identify the weekday/date header cells and their horizontal x coordinates.
- Build an explicit mapping from each weekday column's x coordinate to its printed calendar date.
- Assign each shift to the weekday column based on its horizontal x coordinate.
- A shift must inherit the date of the column in which it visually appears.
- Match a shift to the nearest weekday column horizontally, not to the order in which text appears in the extracted content.
- Do not shift dates forward or backward by one day.
- Do not assume that the first shift belongs to Monday or that the last shift belongs to Saturday.
- Saturday and Sunday are independent columns and must be preserved exactly.
- Never infer a shift's date from the employee's other shifts.
- Never use the reference date to override an explicitly printed weekday/date column.
- If the column position cannot be determined reliably, return an empty date rather than guessing.

CLOSING-TIME RULES:
- Interpret C or c in a shift's END-TIME cell as Closing.
- Also recognize Close and Closing in the END-TIME cell.
- This interpretation applies only to an end-time cell.
- Do not interpret C in an employee name, note, or other column as closing.
- When the end-time cell contains C, return the literal "C" as endTime.
- The backend will replace C with the configured store closeTime.
- Store operational hours are provided separately in the user message.
- Never guess a closing time.
- If no closing time is configured, leave it unresolved.

OUTPUT RULES:
- Maximum 400 shifts.
- If no shifts exist, return {"shifts":[]}.
- Do not include confidence, warnings, explanations, Markdown, or extra fields.
- Ensure the JSON is complete and syntactically valid.
- Before returning JSON, verify that every shift date matches the printed date of its source weekday column.
- Verify Saturday and Sunday shifts independently.
- Do not move a shift into an adjacent weekday column.
`.trim()

    const userMessage = `
Filename: ${cleanString(fileName, 200)}

Store operational hours from Firestore storeSettings/${storeId}:
${JSON.stringify(storeHours)}

IMPORTANT: This store uses a single configured closeTime for its schedule.
If an end-time cell contains C, return "C" as endTime.
The backend will replace C with the configured closeTime.

Extracted schedule:
${content}
`.trim()

    // 6. Call Gemini with model fallback.

    const timeoutMs = Number(process.env.AI_TIMEOUT_MS || 180000)

    console.log('Starting Gemini schedule extraction:', {
      fileName: cleanString(fileName, 100),
      contentCharacters: content.length,
      models: GEMINI_MODELS,
      timeoutMs,
    })

    let generation

    try {
      generation = await generateWithGeminiFallback({
        system,
        userMessage,
        timeoutMs,
      })
    } catch (error) {
      console.error('Gemini model fallback exhausted:', {
        message: error.message,
        status: error.status || null,
        lastError: error.lastError || null,
      })

      return res.status(error.status === 504 ? 504 : 502).json({
        error: error.sawTruncation
          ? 'Gemini models reached their output limits. Try importing a smaller schedule.'
          : 'Google AI could not process this schedule. Check the backend logs.',
      })
    }

    const {
      selectedModel,
      raw,
      finishReason,
    } = generation

    // 7. Parse the AI response.

    let parsed

    try {
      parsed = extractJSON(raw)
    } catch (error) {
      console.error('AI JSON parsing failed:', {
        selectedModel,
        finishReason,
        contentLength: raw.length,
        parseError: error.message,
        responsePreview: raw.slice(0, 200),
      })

      return res.status(502).json({
        error: 'The AI response could not be parsed as valid JSON.',
      })
    }

    // 8. Validate the response structure.

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !Array.isArray(parsed.shifts)
    ) {
      return res.status(502).json({
        error: 'The AI response did not contain a valid shifts array.',
      })
    }

    // 9. Normalize shifts and preserve C markers.

    const normalizedShifts = parsed.shifts
      .slice(0, 400)
      .map(rawShift => {
        const shift = normalizeShift(rawShift)

        const rawEndTime =
          typeof rawShift?.endTime === 'string'
            ? rawShift.endTime.trim()
            : ''

        return {
          ...shift,
          endTime: /^(c|close|closing)$/i.test(rawEndTime)
            ? 'C'
            : shift.endTime,
        }
      })
      .map(shift => {
        const warnings = [...shift.warnings]

        if (shift.date && !isValidDate(shift.date)) {
          warnings.push('Invalid date format.')
        }

        if (shift.startTime && !isValidTime(shift.startTime)) {
          warnings.push('Invalid start time format.')
        }

        if (
          shift.endTime &&
          shift.endTime !== 'C' &&
          !isValidTime(shift.endTime)
        ) {
          warnings.push('Invalid end time format.')
        }

        if (!shift.employeeName) {
          warnings.push('Employee name is missing.')
        }

        return {
          ...shift,
          warnings: [...new Set(warnings)].slice(0, 5),
        }
      })

    // 10. Resolve C using the actual store closing time.

    const shifts = resolveClosingMarkers(
      normalizedShifts,
      storeHours
    )

    // 11. Log diagnostics.

    const shiftsWithWarnings = shifts.filter(
      shift => shift.warnings.length > 0
    )

    console.log('Schedule extraction completed:', {
      selectedModel,
      extractedShifts: shifts.length,
      shiftsWithWarnings: shiftsWithWarnings.length,
      closingMarkersResolved: shifts.filter(
        shift => shift.notes.includes('resolved from storeSettings.closeTime')
      ).length,
      unresolvedClosingMarkers: shifts.filter(
        shift => shift.warnings.some(warning =>
          warning.includes('marked C (closing)')
        )
      ).length,
    })

    return res.status(200).json({ shifts })

  } catch (error) {
    console.error('Schedule parsing failed:', {
      name: error?.name,
      message: error?.message,
    })

    return res.status(500).json({
      error: 'The schedule could not be parsed. Check backend logs.',
    })
  }
})



// -----------------------------------------------------------------------------
// General punch-in / punch-out report extraction
// -----------------------------------------------------------------------------

app.post('/api/parse-punch-report', async (req, res) => {
  try {
    const authorization = req.headers.authorization || ''
    const match = authorization.match(/^Bearer\s+(.+)$/i)
    if (!match) return res.status(401).json({ error: 'Sign in before importing a punch report.' })

    let decoded
    try { decoded = await auth.verifyIdToken(match[1]) }
    catch { return res.status(401).json({ error: 'Your session is invalid or expired. Sign in again.' }) }

    const { storeId, content, fileName, periodStart, periodEnd } = req.body || {}
    if (typeof storeId !== 'string' || !storeId.trim() || typeof content !== 'string' || !content.trim() || typeof fileName !== 'string') {
      return res.status(400).json({ error: 'storeId, fileName, and report content are required.' })
    }
    if (content.length > 120000) return res.status(400).json({ error: 'Punch report text exceeds 120,000 characters. Split the report.' })
    const access = await db.doc(`storeAccess/${decoded.uid}`).get()
    const storeIds = access.data()?.storeIds
    if (!Array.isArray(storeIds) || !storeIds.includes(storeId)) return res.status(403).json({ error: 'You do not have access to this store.' })

    const system = `
You extract raw employee attendance punches from a GENERAL punch-in/punch-out/time-clock report.
The report may come from any vendor and may use different column names, date formats, employee identifiers, or layouts.
Return ONLY valid JSON in this exact structure:
{"punches":[{"date":"YYYY-MM-DD","employeeName":"Full Name","inTime":"HH:mm","outTime":"HH:mm","intervals":[{"inTime":"HH:mm","outTime":"HH:mm"}],"breakMinutes":0,"breaks":[{"outTime":"HH:mm","inTime":"HH:mm"}],"notes":""}]}
Rules:
- Extract every employee work interval for the requested period.
- Preserve employee names exactly as written.
- Normalize dates to YYYY-MM-DD and times to 24-hour HH:mm.
- Pair clock-in with clock-out for each work interval.
- If there are multiple work intervals on one date, return each interval as a separate punch object OR include every interval in the intervals array.
- When using intervals, each item must contain its own inTime and outTime. Keep intervals in chronological order.
- A break is a clock-out followed by a clock-in between work intervals.
- Populate breaks with the exact break clock-out and clock-in times.
- Do not treat a break interval as a work interval.
- Do not populate breakMinutes when individual clock-out/clock-in punches are available.
- Use breaks only as supplemental metadata; never duplicate a break already represented by separate work intervals.
- When the report has multiple clock-in/clock-out pairs on one date, return each pair as a separate punch object.
- Do not combine the first clock-in and final clock-out into one interval.
- If only a total break duration is printed and no individual break punches exist, populate breakMinutes.
- Do not assume a break duration based on scheduled hours.
- Do not infer a break from a long gap unless the report clearly identifies it as a break.
- Never fabricate missing punch values.
- Use empty strings for missing inTime or outTime and add an explanatory notes string.
- Ignore summary totals, pay rates, tips, and non-attendance rows.
- Include only dates from ${cleanString(periodStart,10)} through ${cleanString(periodEnd,10)} when dates are available.
- Do not calculate payroll hours, round times, deduct breaks, or apply business rules.
- Maximum 800 punch intervals.
- Return {"punches":[]} if none exist.
`.trim()
    const userMessage = `Filename: ${cleanString(fileName,200)}\nRequested period: ${cleanString(periodStart,10)} to ${cleanString(periodEnd,10)}\n\nPunch report:\n${content}`
    const generation = await generateWithGeminiFallback({ system, userMessage, timeoutMs: Number(process.env.AI_TIMEOUT_MS || 180000) })
    const parsed = extractJSON(generation.raw)
    if (!parsed || !Array.isArray(parsed.punches)) return res.status(502).json({ error: 'AI response did not contain a valid punches array.' })
    // Flatten both supported AI response shapes into one punch per actual
    // work interval. This prevents split shifts from disappearing when the
    // model returns a nested intervals array instead of separate punch rows.
    const punches = parsed.punches.slice(0,800).flatMap(p => {
      const date = cleanString(p?.date,10)
      const employeeName = cleanString(p?.employeeName,120)
      const intervals = Array.isArray(p?.intervals) && p.intervals.length
        ? p.intervals
        : [{ inTime: p?.inTime, outTime: p?.outTime }]
      const validIntervals = intervals.map(interval => ({
        inTime: normalizeClockTime(cleanString(interval?.inTime,10)),
        outTime: normalizeClockTime(cleanString(interval?.outTime,10)),
      })).filter(interval => interval.inTime && interval.outTime)
      if (!date || date < cleanString(periodStart,10) || date > cleanString(periodEnd,10) || !employeeName) return []
      return validIntervals.map((interval, index) => ({
        date,
        employeeName,
        inTime: interval.inTime,
        outTime: interval.outTime,
        breakMinutes: index === 0 ? Math.max(0, Math.min(600, Number(p?.breakMinutes)||0)) : 0,
        breaks: index === 0 && Array.isArray(p?.breaks) ? p.breaks.slice(0,10).map(b=>({outTime:normalizeClockTime(cleanString(b?.outTime,10)),inTime:normalizeClockTime(cleanString(b?.inTime,10))})).filter(b=>b.outTime&&b.inTime) : [],
        notes: cleanString(p?.notes,300),
      }))
    }).slice(0,800).sort((a,b) => a.date.localeCompare(b.date) || a.employeeName.localeCompare(b.employeeName) || a.inTime.localeCompare(b.inTime))
    return res.status(200).json({ punches, selectedModel: generation.selectedModel })
  } catch (error) {
    console.error('Punch report extraction failed:', { name:error?.name, message:error?.message, status:error?.status })
    return res.status(error?.status === 504 ? 504 : 500).json({ error: 'The punch report could not be parsed. Check backend logs.' })
  }
})

// -----------------------------------------------------------------------------
// Global error handler
// -----------------------------------------------------------------------------

app.use((error, _req, res, _next) => {
  if (error?.message === 'Origin is not allowed by CORS.') {
    return res.status(403).json({ error: error.message })
  }

  console.error('Unhandled backend error:', error?.message || error)

  return res.status(500).json({
    error: 'Unexpected backend error.',
  })
})

// -----------------------------------------------------------------------------
// Start server
// -----------------------------------------------------------------------------

app.listen(port, '0.0.0.0', () => {
  console.log(`Payroll AI backend listening on ${port}`)
})
