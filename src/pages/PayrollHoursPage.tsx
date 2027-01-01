import PayrollLogo from '../components/PayrollLogo'

import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  CalendarDays,
  Clock3,
  LogOut,
  UploadCloud,
  Download,
  RefreshCw,
  Calculator,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react'
import { signOut } from 'firebase/auth'
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore'
import { utils, writeFile } from 'xlsx'

import { auth, db } from '../lib/firebase'
import { useAuth } from '../context/AuthContext'
import type { StoreOption } from '../types/schedule'
import {
  calculateDay,
  defaultPayrollRules,
  type PayrollRules,
  type Punch,
  type Shift,
} from '../lib/payroll'
import '../styles.css'

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const add = (v: string, n: number) => {
  const d = new Date(`${v}T12:00:00`)
  d.setDate(d.getDate() + n)
  return iso(d)
}

const clean = (s: string) =>
  s.trim().replace(/\s+/g, ' ').toLowerCase()

const fmt = (n: number) => `${n.toFixed(2)} h`

// Convert HH:mm clock values to a readable 12-hour format.
const formatTimeAMPM = (value?: string) => {
  if (!value) return '—'
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!match) return value
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 23 || minutes > 59) return value
  const suffix = hours >= 12 ? 'PM' : 'AM'
  const displayHours = hours % 12 || 12
  return `${displayHours}:${String(minutes).padStart(2, '0')} ${suffix}`
}

type BreakPair = {
  outTime: string
  inTime: string
}

type WorkInterval = {
  inTime: string
  outTime: string
}

type PayrollRow = {
  date: string
  employeeName: string
  scheduledStart?: string
  scheduledEnd?: string
  punchIn?: string
  punchOut?: string
  hours: number
  breakMinutes: number
  breaks: BreakPair[]
  shifts: WorkInterval[]
  notes: string[]
  flags: {
    level: 'red' | 'yellow' | 'orange'
    message: string
  }[]
}

function clockMinutes(value: string): number {
  if (!value || !/^\d{1,2}:\d{2}$/.test(value)) {
    return NaN
  }

  const [hours, minutes] = value.split(':').map(Number)

  if (hours > 23 || minutes > 59) return NaN

  return hours * 60 + minutes
}

function durationBetween(start: string, end: string): number {
  const a = clockMinutes(start)
  let b = clockMinutes(end)

  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return 0
  }

  if (b < a) b += 1440

  return Math.max(0, b - a)
}

/**
 * Combines all punch intervals for one employee on one date.
 *
 * Priority:
 * 1. Explicit break durations from the report.
 * 2. Explicit break-out / break-in pairs.
 * 3. Gaps between consecutive work intervals.
 *
 * The gap inference is limited to gaps of at most 120 minutes
 * to avoid treating separate shifts as ordinary breaks.
 */
function aggregateDayPunches(dayPunches: Punch[]): Punch | undefined {
  if (!dayPunches.length) return undefined

  // Preserve every work interval. Collapsing these to the first punch-in
  // and last punch-out would incorrectly count split-shift gaps as work.
  const sorted = [...dayPunches].sort(
    (a, b) => clockMinutes(a.inTime) - clockMinutes(b.inTime)
  )

  const first = sorted[0]
  const last = sorted[sorted.length - 1]

  const intervals = sorted
    .flatMap(punch =>
      punch.intervals?.length
        ? punch.intervals
        : [{ inTime: punch.inTime, outTime: punch.outTime }]
    )
    .filter(interval => interval.inTime && interval.outTime)
    .sort(
      (a, b) =>
        clockMinutes(a.inTime) - clockMinutes(b.inTime)
    )

  const explicitBreakMinutes = sorted.reduce((total, punch) => {
    const value = Number(punch.breakMinutes)
    return total + (
      Number.isFinite(value) && value > 0 ? value : 0
    )
  }, 0)

  const explicitBreakPairs: BreakPair[] = sorted.flatMap(
    punch => punch.breaks || []
  )

  const explicitPairMinutes = explicitBreakPairs.reduce(
    (total, pair) =>
      total + durationBetween(pair.outTime, pair.inTime),
    0
  )

  // Gaps between intervals are already excluded from worked time by
  // calculateDay. Only infer ordinary breaks for notes/display; never
  // subtract these gaps a second time.
  const inferredBreaks: BreakPair[] = []

  for (let i = 1; i < intervals.length; i++) {
    const previous = intervals[i - 1]
    const current = intervals[i]
    const gap = durationBetween(previous.outTime, current.inTime)

    // A gap greater than 60 minutes is a split-shift gap, not a break.
    if (gap > 0 && gap <= 60) {
      inferredBreaks.push({
        outTime: previous.outTime,
        inTime: current.inTime,
      })
    }
  }

  const allBreakPairs = [...explicitBreakPairs, ...inferredBreaks]

  const inferredBreakMinutes = inferredBreaks.reduce(
    (total, pair) =>
      total + durationBetween(pair.outTime, pair.inTime),
    0
  )

  // Explicit duration fields represent breaks within a punch interval.
  // Explicit break pairs and inferred gaps are already excluded by the
  // interval boundaries, so they must not be deducted again.
  const totalBreakMinutes = explicitBreakMinutes

  const notes = sorted
    .map(punch => punch.notes)
    .filter((note): note is string => Boolean(note))

  if (inferredBreakMinutes > 0) {
    notes.push(
      `Ordinary break gap(s) between punch intervals: ${inferredBreakMinutes} minutes (already excluded from worked time).`
    )
  }

  const splitShiftMinutes = intervals.slice(1).reduce(
    (total, interval, index) => {
      const previous = intervals[index]
      const gap = durationBetween(previous.outTime, interval.inTime)
      return total + (gap > 60 ? gap : 0)
    },
    0
  )

  if (splitShiftMinutes > 0) {
    notes.push(
      `Split-shift gap(s) excluded from paid time: ${splitShiftMinutes} minutes.`
    )
  }

  if (explicitBreakMinutes > 0) {
    notes.push(
      `Explicit break duration deducted: ${explicitBreakMinutes} minutes.`
    )
  }

  if (explicitPairMinutes > 0) {
    notes.push(
      `Explicit break pair(s) recorded: ${explicitPairMinutes} minutes; excluded by punch interval boundaries.`
    )
  }

    return {
    ...first,
    inTime: intervals[0]?.inTime || first.inTime,
    outTime: intervals[intervals.length - 1]?.outTime || last.outTime,

    // Keep intervals for split shifts, but use the ordinary
    // single-interval calculation for one continuous punch.
    intervals: intervals.length > 1 ? intervals : undefined,

    breakMinutes: totalBreakMinutes,
    breaks: allBreakPairs,
    notes: notes.join('; '),
  }
}

export default function PayrollHoursPage() {
  const { user } = useAuth()

  const [stores, setStores] = useState<StoreOption[]>([])
  const [franchise, setFranchise] = useState('')
  const [storeId, setStoreId] = useState('')
  const [periodStart, setPeriodStart] = useState('')

  const [punches, setPunches] = useState<Punch[]>([])
  const [fileName, setFileName] = useState('')
  const [scheduleFile, setScheduleFile] = useState('')

  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [rows, setRows] = useState<PayrollRow[]>([])
  const [selectedFlagRow, setSelectedFlagRow] = useState<PayrollRow | null>(null)
  const [selectedWeek, setSelectedWeek] = useState<0 | 1>(0)

  const [rules, setRules] = useState<PayrollRules>(
    defaultPayrollRules
  )

  const [autoRecalc, setAutoRecalc] = useState(false)
  const [missingScheduleDates, setMissingScheduleDates] =
    useState<string[]>([])

  // Load stores accessible to the current user.
  useEffect(() => {
    ;(async () => {
      if (!db || !user) return

      const access = await getDoc(
        doc(db, 'storeAccess', user.uid)
      )

      const ids = access.data()?.storeIds

      if (!Array.isArray(ids)) return

      const snapshots = await Promise.all(
        ids.map((id: string) => getDoc(doc(db!, 'stores', id)))
      )

      const list = snapshots
        .filter(s => s.exists() && s.data()?.active !== false)
        .map(s => ({
          id: s.id,
          name: s.data()!.name,
          franchise: s.data()!.franchise || 'Other',
        } as StoreOption))

      setStores(list)
      setFranchise(list[0]?.franchise || '')
      setStoreId(list[0]?.id || '')
    })().catch(e => setMessage(e.message))
  }, [user])

  // Always return to the first week when the selected payroll period changes.
  useEffect(() => {
    setSelectedWeek(0)
  }, [periodStart, storeId])

  // Load business rules for the selected store.
  useEffect(() => {
    if (!db || !storeId) return

    getDoc(doc(db, 'storeSettings', storeId))
      .then(snapshot => {
        const storedRules = snapshot.data()?.payrollRules || {}

        setRules({
          ...defaultPayrollRules,
          ...storedRules,
        })
      })
      .catch(e => setMessage(e.message))
  }, [storeId])

  // Check schedule coverage for the selected 14-day period.
  useEffect(() => {
    if (!db || !storeId || !periodStart) {
      setMissingScheduleDates([])
      return
    }

    let live = true

    ;(async () => {
      try {
        const end = add(periodStart, 13)

        const snapshot = await getDocs(
          query(
            collection(db!, 'scheduleEntries'),
            where('storeId', '==', storeId),
            where('date', '>=', periodStart),
            where('date', '<=', end)
          )
        )

        const dates = new Set(
          snapshot.docs.map(d => String(d.data().date))
        )

        const missing = Array.from(
          { length: 14 },
          (_, i) => add(periodStart, i)
        ).filter(date => !dates.has(date))

        if (live) setMissingScheduleDates(missing)
      } catch (e) {
        if (live) {
          setMessage(
            e instanceof Error
              ? e.message
              : 'Could not check schedule coverage.'
          )
        }
      }
    })()

    return () => {
      live = false
    }
  }, [storeId, periodStart])

  const franchises = useMemo(
    () => [...new Set(stores.map(s => s.franchise))],
    [stores]
  )

  const choices = stores.filter(
    s => s.franchise === franchise
  )

  const selected = stores.find(s => s.id === storeId)

  const periodEnd = periodStart
    ? add(periodStart, 13)
    : ''

  useEffect(() => {
    if (
      choices.length &&
      !choices.some(s => s.id === storeId)
    ) {
      setStoreId(choices[0].id)
    }
  }, [franchise, choices, storeId])

  // Load previously saved payroll results.
  useEffect(() => {
    if (!db || !storeId || !periodStart) return

    let live = true

    getDoc(
      doc(db, 'payrollRuns', `${storeId}_${periodStart}`)
    )
      .then(snapshot => {
        if (!live) return

        if (snapshot.exists()) {
          const data = snapshot.data()

          // Normalize older saved payroll rows. Earlier versions did not
          // persist break periods, flags, or notes on every row.
          setRows(
            Array.isArray(data.rows)
              ? data.rows.map((row: Partial<PayrollRow>) => ({
                  ...row,
                  hours: Number(row.hours ?? 0),
                  breakMinutes: Number(row.breakMinutes ?? 0),
                  breaks: Array.isArray(row.breaks) ? row.breaks : [],
                  shifts: Array.isArray(row.shifts) ? row.shifts : [],
                  flags: Array.isArray(row.flags) ? row.flags : [],
                  notes: Array.isArray(row.notes) ? row.notes : [],
                })) as PayrollRow[]
              : []
          )

          setFileName(data.punchFileName || '')
          setScheduleFile(data.scheduleFileName || '')
        } else {
          setRows([])
          setFileName('')
          setScheduleFile('')
          setPunches([])
        }
      })
      .catch(e => {
        if (live) setMessage(e.message)
      })

    return () => {
      live = false
    }
  }, [storeId, periodStart])

  // Read supported file types.
  const readFile = async (file: File): Promise<string> => {
    const ext = file.name.split('.').pop()?.toLowerCase()

    if (ext === 'csv' || ext === 'txt') {
      return await file.text()
    }

    if (ext === 'xlsx' || ext === 'xls') {
      const mod = await import('xlsx')

      const book = mod.read(
        await file.arrayBuffer(),
        {
          type: 'array',
          cellDates: true,
        }
      )

      return book.SheetNames.map(
        name =>
          `SHEET ${name}\n${mod.utils.sheet_to_csv(book.Sheets[name])}`
      ).join('\n\n')
    }

    if (ext === 'pdf') {
      const pdfjs = await import(
        'pdfjs-dist/legacy/build/pdf.mjs'
      )

      const worker = (
        await import('pdfjs-dist/legacy/build/pdf.worker.mjs?url')
      ).default

      pdfjs.GlobalWorkerOptions.workerSrc = worker

      const pdf = await pdfjs.getDocument({
        data: new Uint8Array(await file.arrayBuffer()),
      }).promise

      const pages: string[] = []

      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i)
        const content = await page.getTextContent()

        pages.push(
          content.items
            .map((x: any) => x.str || '')
            .join(' ')
        )
      }

      return pages.join('\n')
    }

    throw new Error(
      'Upload a CSV, XLSX, XLS, PDF, or TXT report.'
    )
  }

  // Upload and extract the punch report.
  const uploadPunch = async (file?: File) => {
    if (!file || !user || !storeId || !periodStart) return

    setBusy(true)
    setMessage('Reading and identifying punch records…')

    try {
      const content = await readFile(file)

      if (!content.trim()) {
        throw new Error('No readable text found in this report.')
      }

      const token = await user.getIdToken()

      const api = (
        import.meta.env.VITE_AI_API_URL as string | undefined
      )?.replace(/\/$/, '')

      if (!api) {
        throw new Error('VITE_AI_API_URL is not configured.')
      }

      const response = await fetch(
        `${api}/api/parse-punch-report`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            storeId,
            content,
            fileName: file.name,
            periodStart,
            periodEnd,
          }),
        }
      )

      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || `HTTP ${response.status}`)
      }

      if (!Array.isArray(data.punches) || !data.punches.length) {
        throw new Error('No punch records were identified.')
      }

      setPunches(data.punches)
      setFileName(file.name)
      setAutoRecalc(true)

      setMessage(
        `Extracted ${data.punches.length} punch records.`
      )
    } catch (e) {
      setMessage(
        e instanceof Error
          ? e.message
          : 'Could not process punch report.'
      )
    } finally {
      setBusy(false)
    }
  }

  // Upload missing schedules and synchronize Schedule tab.
  const uploadSchedule = async (file?: File) => {
    if (!file || !user || !storeId || !periodStart) return

    setBusy(true)
    setMessage('Extracting missing schedules…')

    try {
      const content = await readFile(file)
      const token = await user.getIdToken()

      const api = (
        import.meta.env.VITE_AI_API_URL as string | undefined
      )?.replace(/\/$/, '')

      if (!api) {
        throw new Error('VITE_AI_API_URL is not configured.')
      }

      const response = await fetch(
        `${api}/api/parse-schedule`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            storeId,
            content,
            fileName: file.name,
            referenceDate: periodStart,
          }),
        }
      )

      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.error || `HTTP ${response.status}`)
      }

      const shifts = (data.shifts || []).filter(
        (s: any) =>
          s.date >= periodStart &&
          s.date <= periodEnd
      )

      if (!shifts.length) {
        throw new Error(
          'No shifts for the selected period were found.'
        )
      }

      const existing = await getDocs(
        query(
          collection(db!, 'scheduleEntries'),
          where('storeId', '==', storeId),
          where('date', '>=', periodStart),
          where('date', '<=', periodEnd)
        )
      )

      const byKey = new Map(
        existing.docs.map(d => {
          const x = d.data()

          return [
            `${x.date}|${clean(x.employeeName)}`,
            d.id,
          ]
        })
      )

      const batch = await import('firebase/firestore')
        .then(m => m.writeBatch(db!))

      for (const shift of shifts) {
        const existingId = byKey.get(
          `${shift.date}|${clean(shift.employeeName)}`
        )

        const ref = existingId
          ? doc(db!, 'scheduleEntries', existingId)
          : doc(collection(db!, 'scheduleEntries'))

        batch.set(
          ref,
          {
            storeId,
            date: shift.date,
            employeeName: shift.employeeName,
            role: shift.role || 'Employee',
            startTime: shift.startTime,
            endTime: shift.endTime,
            breakMinutes: Number(shift.breakMinutes) || 0,
            notes: shift.notes || '',
            createdBy: user.uid,
            updatedAt: serverTimestamp(),
            ...(existingId
              ? {}
              : { createdAt: serverTimestamp() }),
          },
          { merge: true }
        )
      }

      await batch.commit()

      setScheduleFile(file.name)
      setAutoRecalc(true)

      setMessage(
        `Added/updated ${shifts.length} schedule shifts. Schedule tab is synchronized.`
      )
    } catch (e) {
      setMessage(
        e instanceof Error
          ? e.message
          : 'Could not import schedules.'
      )
    } finally {
      setBusy(false)
    }
  }

  // Calculate the complete biweekly payroll.
  const calculate = async (
    punchInput: Punch[] = punches
  ) => {
    if (
      !db ||
      !storeId ||
      !periodStart ||
      !punchInput.length
    ) {
      return
    }

    setBusy(true)

    try {
      const snapshot = await getDocs(
        query(
          collection(db, 'scheduleEntries'),
          where('storeId', '==', storeId),
          where('date', '>=', periodStart),
          where('date', '<=', periodEnd)
        )
      )

      const shifts = snapshot.docs.map(
        d => ({ id: d.id, ...d.data() } as Shift)
      )

      const employees = [
        ...new Set([
          ...shifts.map(s => s.employeeName),
          ...punchInput.map(p => p.employeeName),
        ].filter(Boolean)),
      ]

      const output: PayrollRow[] = []

      for (const name of employees) {
        for (let i = 0; i < 14; i++) {
          const date = add(periodStart, i)

          const shift = shifts.find(
            s =>
              s.date === date &&
              clean(s.employeeName) === clean(name)
          )

          const dayPunches = punchInput.filter(
            p =>
              p.date === date &&
              clean(p.employeeName) === clean(name)
          )

          // IMPORTANT: aggregate actual break intervals before
          // calling the payroll calculation engine.
          const punch = aggregateDayPunches(dayPunches)

          if (!shift && !punch) continue

          const calculation = calculateDay(
            shift,
            punch,
            rules
          )

          output.push({
            date,
            employeeName: name,
            scheduledStart: shift?.startTime,
            scheduledEnd: shift?.endTime,
            punchIn: punch?.inTime,
            punchOut: punch?.outTime,
            hours: calculation.hours,
            breakMinutes: calculation.breakMinutes,
            breaks: punch?.breaks || [],
            shifts: punch
              ? (punch.intervals?.length
                  ? [...punch.intervals].sort((a, b) => clockMinutes(a.inTime) - clockMinutes(b.inTime))
                  : [{ inTime: punch.inTime, outTime: punch.outTime }])
              : [],
            notes: [
              ...calculation.notes,
              ...(punch?.notes ? [punch.notes] : []),
            ],
            flags: calculation.flags,
          })
        }
      }

      setRows(output)

      const runId = `${storeId}_${periodStart}`

      await setDoc(
        doc(db, 'payrollRuns', runId),
        {
          storeId,
          franchise: selected?.franchise || franchise,
          storeName: selected?.name || '',
          periodStart,
          periodEnd,
          punchFileName: fileName,
          scheduleFileName: scheduleFile,
          rows: output.map(row => ({
            ...row,
            scheduledStart: row.scheduledStart ?? null,
            scheduledEnd: row.scheduledEnd ?? null,
            punchIn: row.punchIn ?? null,
            punchOut: row.punchOut ?? null,
          })),
          employeeCount: new Set(
            output.map(r => r.employeeName)
          ).size,
          totalHours: output.reduce<number>(
            (total, row) => total + Number(row.hours ?? 0),
            0
          ),
          updatedAt: serverTimestamp(),
          updatedBy: user?.uid,
        },
        { merge: true }
      )

      setMessage(
        `Calculated ${output.length} employee-day rows. Results saved and updated for this store and period.`
      )
    } catch (e) {
      setMessage(
        e instanceof Error
          ? e.message
          : 'Payroll calculation failed.'
      )
    } finally {
      setBusy(false)
    }
  }

  // Recalculate after a new punch report or schedule import.
  useEffect(() => {
    if (
      autoRecalc &&
      punches.length &&
      periodStart &&
      storeId &&
      !busy
    ) {
      setAutoRecalc(false)
      void calculate(punches)
    }
  }, [autoRecalc, punches, periodStart, storeId, busy])

  const totals = useMemo(() => {
    const map = new Map<string, number>()

    rows.forEach(row => {
      map.set(
        row.employeeName,
        (map.get(row.employeeName) || 0) + row.hours
      )
    })

    return [...map.entries()].sort(
      (a, b) => a[0].localeCompare(b[0])
    )
  }, [rows])

  const exportExcel = () => {
    const data = [
      [
        'Employee',
        'Date',
        'Scheduled In',
        'Scheduled Out',
        'Punch In',
        'Punch Out',
        'Break Minutes',
        'Paid Hours',
        'Notes',
        'Flags',
      ],
      ...rows.map(row => [
        row.employeeName,
        row.date,
        row.scheduledStart || '',
        row.scheduledEnd || '',
        row.punchIn || '',
        row.punchOut || '',
        row.breakMinutes,
        row.hours.toFixed(2),
        row.notes.join(' '),
        row.flags
          .map(f => `${f.level.toUpperCase()}: ${f.message}`)
          .join(' | '),
      ]),
      [],
      ['EMPLOYEE TOTALS', 'BIWEEKLY HOURS'],
      ...totals,
    ]

    const workbook = utils.book_new()

    utils.book_append_sheet(
      workbook,
      utils.aoa_to_sheet(data),
      'Payroll Hours'
    )

    writeFile(
      workbook,
      `payroll-hours-${storeId}-${periodStart}.xlsx`
    )
  }

  return (
    <div className="workspace">
      <aside className="sidebar">
        <div className="workspace-brand">
          <PayrollLogo /><span className="workspace-brand-caption">WORKSPACE</span>
        </div>

        <div className="side-label">WORKSPACE</div>

        <nav className="side-nav">
          <Link className="side-link" to="/home">
            <CalendarDays size={17} />
            Schedule
          </Link>

          <Link className="side-link" to="/payroll-hours">
            <Calculator size={17} />
            Payroll Hours
            <span className="nav-current" />
          </Link>

          <Link className="side-link" to="/settings">
            <Clock3 size={17} />
            Settings
          </Link>
        </nav>

        <div className="sidebar-bottom">
          <div className="user-chip">
            <div className="avatar">
              {(user?.email?.[0] || 'U').toUpperCase()}
            </div>

            <div className="user-meta">
              <strong>
                {user?.displayName || 'Workspace user'}
              </strong>
              <span>{user?.email}</span>
            </div>
          </div>

          <button
            className="sidebar-signout"
            onClick={() => auth && signOut(auth)}
          >
            <LogOut size={15} />
            Sign out
          </button>
        </div>
      </aside>

      <main className="schedule-main">
        <header className="topbar">
          <div className="breadcrumb">
            Workspace <span>/</span>
            <strong>Payroll Hours</strong>
          </div>

          <div className="topbar-right">
            <span className="live-dot" />
            Biweekly payroll
          </div>
        </header>

        <section className="schedule-content">
          <div className="page-heading">
            <div>
              <div className="eyebrow">PAYROLL OPERATIONS</div>
              <h1>Payroll Hours</h1>
              <p>
                Reconcile scheduled shifts against punch-in and
                punch-out records.
              </p>
            </div>
          </div>

          <section className="settings-panel payroll-panel">
            <div className="payroll-select-grid">
              <label>
                FRANCHISE
                <select
                  value={franchise}
                  onChange={e => setFranchise(e.target.value)}
                >
                  <option value="">Select franchise</option>
                  {franchises.map(f => (
                    <option key={f}>{f}</option>
                  ))}
                </select>
              </label>

              <label>
                STORE
                <select
                  value={storeId}
                  onChange={e => setStoreId(e.target.value)}
                >
                  <option value="">Select store</option>
                  {choices.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                BIWEEKLY PERIOD START
                <input
                  type="date"
                  value={periodStart}
                  onChange={e => {
                    setPeriodStart(e.target.value)
                    setRows([])
                    setPunches([])
                    setFileName('')
                    setScheduleFile('')
                  }}
                />
              </label>

              <div className="payroll-period-end">
                <span>PERIOD END</span>
                <strong>
                  {periodEnd || 'Select start date'}
                </strong>
              </div>
            </div>

            {periodStart && storeId && (
              <>
                {missingScheduleDates.length > 0 && (
                  <div className="payroll-schedule-warning">
                    <strong>
                      <AlertTriangle size={14} />
                      Missing schedule coverage
                    </strong>

                    <span>
                      No schedule entries were found for:
                      {' '}
                      {missingScheduleDates.join(', ')}.
                      Upload the missing schedules before
                      finalizing hours.
                    </span>
                  </div>
                )}

                <div className="payroll-upload-grid">
                  {missingScheduleDates.length > 0 && (
                    <div className="payroll-upload-card">
                      <div>
                        <strong>Missing schedules</strong>
                        <p>
                          Imported shifts are written to the
                          Schedule tab and matched to existing
                          entries where possible.
                        </p>
                      </div>

                      <label className="secondary-action upload-label">
                        <UploadCloud size={15} />
                        {scheduleFile
                          ? 'Replace schedule'
                          : 'Upload missing schedule'}

                        <input
                          type="file"
                          accept=".pdf,.xlsx,.xls,.csv,.txt"
                          onChange={e =>
                            void uploadSchedule(
                              e.target.files?.[0]
                            )
                          }
                        />
                      </label>
                    </div>
                  )}

                  <div className="payroll-upload-card">
                    <div>
                      <strong>Punch-in / punch-out report</strong>
                      <p>
                        Upload a general time-clock export.
                        Supported: PDF, Excel, CSV, TXT.
                      </p>
                    </div>

                    <label className="primary-action upload-label">
                      <UploadCloud size={15} />
                      {fileName
                        ? 'Replace punch report'
                        : 'Upload punch report'}

                      <input
                        type="file"
                        accept=".pdf,.xlsx,.xls,.csv,.txt"
                        onChange={e =>
                          void uploadPunch(e.target.files?.[0])
                        }
                      />
                    </label>
                  </div>
                </div>

                <div className="payroll-meta">
                  <span>
                    Schedule source: {scheduleFile || 'Firestore Schedule tab'}
                  </span>
                  <span>
                    Punch source: {fileName || 'Not uploaded'}
                  </span>
                  <span>Break rules: store settings</span>
                </div>

                <div className="payroll-actions">
                  <button
                    className="primary-action"
                    disabled={busy || !punches.length}
                    onClick={() => void calculate()}
                  >
                    <Calculator size={15} />
                    {busy
                      ? 'Processing…'
                      : 'Calculate / refresh hours'}
                  </button>

                  {rows.length > 0 && (
                    <button
                      className="secondary-action"
                      onClick={exportExcel}
                    >
                      <Download size={15} />
                      Export Excel
                    </button>
                  )}
                </div>
              </>
            )}

            {message && (
              <div className="notice">{message}</div>
            )}
          </section>

          {rows.length > 0 && (
            <>
              <div className="payroll-stats">
                <div>
                  <span>BIWEEKLY HOURS</span>
                  <strong>
                    {fmt(rows.reduce((n, r) => n + r.hours, 0))}
                  </strong>
                </div>

                <div>
                  <span>EMPLOYEES</span>
                  <strong>{totals.length}</strong>
                </div>

                <div>
                  <span>EXCEPTIONS</span>
                  <strong>
                    {rows.reduce(
                      (n, r) => n + r.flags.length,
                      0
                    )}
                  </strong>
                </div>

                <div>
                  <span>PERIOD</span>
                  <strong>
                    {periodStart} – {periodEnd}
                  </strong>
                </div>
              </div>

              <section className="settings-panel payroll-calendar-panel">
                <div className="settings-panel-head payroll-calendar-heading">
                  <div>
                    <h2>Payroll schedule</h2>
                    <p>Daily paid hours and weekly employee totals.</p>
                  </div>
                  <button
                    className="secondary-action"
                    onClick={() => void calculate()}
                  >
                    <RefreshCw size={14} />
                    Recalculate
                  </button>
                </div>

                <div className="payroll-week-toolbar">
                  <div className="payroll-week-label">
                    <span>WEEK {selectedWeek + 1} OF 2</span>
                    <strong>
                      {new Date(`${add(periodStart, selectedWeek * 7)}T12:00:00`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })}
                      {' – '}
                      {new Date(`${add(periodStart, selectedWeek * 7 + 6)}T12:00:00`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' })}
                    </strong>
                  </div>
                  <div className="payroll-week-nav">
                    <button
                      type="button"
                      className="payroll-week-arrow"
                      onClick={() => setSelectedWeek(0)}
                      disabled={selectedWeek === 0}
                      aria-label="Go to first week"
                      title="Previous week"
                    >
                      <ChevronLeft size={17} />
                    </button>
                    <span>{selectedWeek + 1} / 2</span>
                    <button
                      type="button"
                      className="payroll-week-arrow"
                      onClick={() => setSelectedWeek(1)}
                      disabled={selectedWeek === 1}
                      aria-label="Go to second week"
                      title="Next week"
                    >
                      <ChevronRight size={17} />
                    </button>
                  </div>
                </div>

                <div className="payroll-week-layout">
                  <div className="payroll-calendar-grid">
                    <div className="payroll-calendar-corner">
                      <span>EMPLOYEE</span>
                      <small>BIWEEKLY HOURS</small>
                    </div>
                    {Array.from({ length: 7 }, (_, index) => {
                      const date = add(periodStart, selectedWeek * 7 + index)
                      const d = new Date(`${date}T12:00:00`)
                      return (
                        <div key={date} className="payroll-calendar-date">
                          <div className="payroll-calendar-weekday">
                            {d.toLocaleDateString('en-CA', { weekday: 'short' })}
                          </div>
                          <strong className="payroll-calendar-date-label">
                            {d.toLocaleDateString('en-CA', { day: 'numeric', month: 'short' })}
                          </strong>
                        </div>
                      )
                    })}
                    <div className="payroll-calendar-week-total-head">
                      <span>WEEK {selectedWeek + 1}</span>
                      <strong>TOTAL</strong>
                    </div>

                    {totals.map(([name, biweeklyHours]) => {
                      const weekStart = add(periodStart, selectedWeek * 7)
                      const weekEnd = add(periodStart, selectedWeek * 7 + 6)
                      const weeklyHours = rows
                        .filter(row => row.employeeName === name && row.date >= weekStart && row.date <= weekEnd)
                        .reduce((sum, row) => sum + Number(row.hours || 0), 0)

                      return (
                        <div key={name} className="payroll-calendar-row-fragment" style={{ display: 'contents' }}>
                          <div className="payroll-calendar-employee">
                            <strong>{name}</strong>
                            <span className="payroll-biweekly-total">
                              <b>{fmt(biweeklyHours)}</b>
                              <small>BIWEEKLY HRS</small>
                            </span>
                          </div>
                          {Array.from({ length: 7 }, (_, index) => {
                            const date = add(periodStart, selectedWeek * 7 + index)
                            const row = rows.find(r => r.date === date && r.employeeName === name)
                            const status = row?.flags.some(flag => flag.level === 'red')
                              ? 'red'
                              : row?.flags.some(flag => flag.level === 'yellow')
                                ? 'yellow'
                                : row?.flags.length
                                  ? 'blue'
                                  : 'white'
                            return (
                              <div key={`${name}-${date}`} className="payroll-day-cell">
                                {row ? (
                                  <button
                                    type="button"
                                    className={`payroll-hour-card payroll-hour-card--${status}`}
                                    onClick={() => setSelectedFlagRow(row)}
                                    aria-label={`View payroll details for ${name} on ${date}: ${row.hours.toFixed(2)} hours`}
                                    title="View payroll details"
                                  >
                                    <strong>{row.hours.toFixed(2)}</strong>
                                    <span>hours</span>
                                  </button>
                                ) : (
                                  <div className="payroll-hour-empty" aria-label={`No payroll entry for ${name} on ${date}`} />
                                )}
                              </div>
                            )
                          })}
                          <div className="payroll-calendar-week-total">
                            <strong>{fmt(weeklyHours)}</strong>
                            <span>hrs</span>
                          </div>
                        </div>
                      )
                    })}
                    <div className="payroll-calendar-grand-label">ALL EMPLOYEES</div>
                    {Array.from({ length: 7 }, (_, index) => {
                      const date = add(periodStart, selectedWeek * 7 + index)
                      const dayTotal = rows.filter(row => row.date === date).reduce((sum, row) => sum + Number(row.hours || 0), 0)
                      return <div className="payroll-calendar-day-total" key={`day-total-${date}`}>{fmt(dayTotal)}</div>
                    })}
                    <div className="payroll-calendar-grand-total">
                      {fmt(rows.filter(row => row.date >= add(periodStart, selectedWeek * 7) && row.date <= add(periodStart, selectedWeek * 7 + 6)).reduce((sum, row) => sum + Number(row.hours || 0), 0))}
                      <span>hrs</span>
                    </div>
                  </div>
                </div>
              </section>
            </>
          )}

          {selectedFlagRow && (
            <div
              className="payroll-detail-backdrop"
              role="presentation"
              onClick={event => {
                if (event.target === event.currentTarget) setSelectedFlagRow(null)
              }}
            >
              <section
                className="payroll-detail-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="payroll-detail-title"
              >
                <div className="payroll-detail-header">
                  <div>
                    <span className="payroll-detail-eyebrow">DAILY PAYROLL DETAILS</span>
                    <h2 id="payroll-detail-title">{selectedFlagRow.employeeName}</h2>
                    <p>{new Date(`${selectedFlagRow.date}T12:00:00`).toLocaleDateString('en-CA', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</p>
                  </div>
                  <button type="button" className="payroll-detail-close" onClick={() => setSelectedFlagRow(null)} aria-label="Close payroll details">×</button>
                </div>

                <div className="payroll-detail-summary">
                  <span>PAID HOURS</span>
                  <strong>{selectedFlagRow.hours.toFixed(2)} h</strong>
                </div>

                <div className="payroll-detail-grid">
                  <div><span>Scheduled shift</span><strong>{selectedFlagRow.scheduledStart && selectedFlagRow.scheduledEnd ? `${formatTimeAMPM(selectedFlagRow.scheduledStart)} – ${formatTimeAMPM(selectedFlagRow.scheduledEnd)}` : 'Not scheduled'}</strong></div>
                  <div><span>Break deducted</span><strong>{selectedFlagRow.breakMinutes} min</strong></div>
                </div>

                <div className="payroll-detail-section">
                  <h3>Actual shifts</h3>
                  {(selectedFlagRow.shifts || []).length ? (
                    <div className="payroll-detail-breaks">
                      {(selectedFlagRow.shifts || []).map((shift, index) => (
                        <div className="payroll-detail-break" key={`shift-${index}`}>
                          <span>Shift {index + 1}</span>
                          <strong>{formatTimeAMPM(shift.inTime)} – {formatTimeAMPM(shift.outTime)}</strong>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="payroll-detail-empty">No actual shift intervals recorded.</p>
                  )}
                </div>

                <div className="payroll-detail-section">
                  <h3>Break periods</h3>
                  {(selectedFlagRow.breaks || []).length ? (
                    <div className="payroll-detail-breaks">
                      {(selectedFlagRow.breaks || []).map((item, index) => (
                        <div className="payroll-detail-break" key={`break-${index}`}>
                          <span>Break {index + 1}</span>
                          <strong>{formatTimeAMPM(item.outTime)} – {formatTimeAMPM(item.inTime)}</strong>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="payroll-detail-empty">No break time intervals recorded.</p>
                  )}
                </div>

                <div className="payroll-detail-section">
                  <h3>Exceptions</h3>
                  {(selectedFlagRow.flags || []).length ? (
                    <div className="payroll-detail-list">
                      {(selectedFlagRow.flags || []).map((flag, index) => (
                        <div className={`payroll-detail-flag payroll-detail-flag--${flag.level === 'orange' ? 'blue' : flag.level}`} key={`${flag.level}-${index}`}>
                          <span className="payroll-detail-flag-dot" />
                          <div><strong>{flag.level === 'orange' ? 'Break discrepancy' : `${flag.level} exception`}</strong><p>{flag.message}</p></div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="payroll-detail-empty">No exceptions recorded for this day.</p>
                  )}
                </div>

                {(selectedFlagRow.notes || []).length > 0 && (
                  <div className="payroll-detail-section">
                    <h3>Calculation notes</h3>
                    <ul className="payroll-detail-notes">
                      {(selectedFlagRow.notes || []).map((note, index) => <li key={index}>{note}</li>)}
                    </ul>
                  </div>
                )}
              </section>
            </div>
          )}
        </section>
      </main>
    </div>
  )
}
