import { onCall, HttpsError } from 'firebase-functions/v2/https'
import { defineSecret } from 'firebase-functions/params'
import { initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'

initializeApp()
const db = getFirestore()
const deepseekKey = defineSecret('DEEPSEEK_API_KEY')

type Shift = {
  date: string; employeeName: string; role: string; startTime: string; endTime: string
  breakMinutes: number; notes: string; confidence?: number; warnings?: string[]
}

export const parseScheduleDocument = onCall(
  { region: 'northamerica-northeast1', secrets: [deepseekKey], timeoutSeconds: 120, memory: '1GiB' },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in before importing a schedule.')
    const { storeId, content, fileName, referenceDate } = request.data ?? {}
    if (typeof storeId !== 'string' || typeof content !== 'string' || typeof fileName !== 'string') {
      throw new HttpsError('invalid-argument', 'storeId, fileName, and extracted document content are required.')
    }
    if (!content.trim() || content.length > 120000) throw new HttpsError('invalid-argument', 'Document text must be between 1 and 120,000 characters.')
    const access = await db.doc(`storeAccess/${request.auth.uid}`).get()
    const storeIds = access.data()?.storeIds
    if (!Array.isArray(storeIds) || !storeIds.includes(storeId)) throw new HttpsError('permission-denied', 'You do not have access to this store.')

    const system = `You extract employee shift schedules from messy documents. Return ONLY valid JSON with this shape: {"shifts":[{"date":"YYYY-MM-DD","employeeName":"Full Name","role":"Position or empty string","startTime":"HH:mm","endTime":"HH:mm","breakMinutes":30,"notes":"","confidence":0.0,"warnings":[]}]}.
Rules: identify every distinct shift; preserve employee names; normalize times to 24-hour HH:mm; convert dates to YYYY-MM-DD; use the reference date ${String(referenceDate || '')} only to resolve relative dates when justified; never invent a missing date, employee, or time. If a field cannot be determined, use an empty string for date/name/time and add a warning. Breaks are integer minutes (0 if not stated). Ignore totals, availability notes, and non-shift rows. Do not combine separate shifts. Keep notes concise. Maximum 400 shifts.`
    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${deepseekKey.value()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'deepseek-chat', temperature: 0,
        response_format: { type: 'json_object' },
        messages: [ { role: 'system', content: system }, { role: 'user', content: `Filename: ${fileName}\n\nExtracted schedule:\n${content}` } ],
      }),
    })
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 1000)
      console.error('DeepSeek request failed', response.status, detail)
      throw new HttpsError('internal', `Schedule parsing provider returned ${response.status}.`)
    }
    const payload = await response.json() as { choices?: Array<{ message?: { content?: string } }> }
    const raw = payload.choices?.[0]?.message?.content
    if (!raw) throw new HttpsError('internal', 'The AI returned an empty response.')
    let parsed: { shifts?: unknown }
    try { parsed = JSON.parse(raw) as { shifts?: unknown } } catch { throw new HttpsError('internal', 'The AI response was not valid JSON.') }
    if (!Array.isArray(parsed.shifts)) throw new HttpsError('internal', 'The AI response did not contain a shifts array.')
    const shifts = (parsed.shifts as Record<string, unknown>[]).slice(0, 400).map((s): Shift => ({
      date: typeof s.date === 'string' ? s.date : '',
      employeeName: typeof s.employeeName === 'string' ? s.employeeName.trim() : '',
      role: typeof s.role === 'string' ? s.role : '',
      startTime: typeof s.startTime === 'string' ? s.startTime : '',
      endTime: typeof s.endTime === 'string' ? s.endTime : '',
      breakMinutes: Number.isFinite(Number(s.breakMinutes)) ? Math.max(0, Math.min(240, Math.round(Number(s.breakMinutes)))) : 0,
      notes: typeof s.notes === 'string' ? s.notes : '',
      confidence: Number.isFinite(Number(s.confidence)) ? Number(s.confidence) : undefined,
      warnings: Array.isArray(s.warnings) ? s.warnings.filter((v): v is string => typeof v === 'string').slice(0, 5) : [],
    }))
    return { shifts }
  },
)
