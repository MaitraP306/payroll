import { or } from "firebase/firestore/lite"

export type PayrollRules = {
  graceMinutes: number
  deductionBlockMinutes: number
  deductionHoursPerBlock: number
  varianceFlagMinutes: number
  largeDeductionHours: number
  largeVarianceFlagMinutes: number
  breakUnder4Minutes: number
  break4to5Minutes: number
  break5to6Minutes: number
  breakOver6Minutes: number
  breakRounding: number
  closingGraceStart: string
  closingShiftEnd: string
}

export const defaultPayrollRules: PayrollRules = {
  graceMinutes: 1,
  deductionBlockMinutes: 15,
  deductionHoursPerBlock: 0.25,
  varianceFlagMinutes: 10,
  largeDeductionHours: 1,
  largeVarianceFlagMinutes: 60,
  breakUnder4Minutes: 0,
  break4to5Minutes: 0,
  break5to6Minutes: 0,
  breakOver6Minutes: 0,
  breakRounding: 5,
  closingGraceStart: '21:00',
  closingShiftEnd: '21:30',
}

export type PunchInterval = {
  inTime: string
  outTime: string
}

export type Punch = {
  date: string
  employeeName: string
  inTime: string
  outTime: string
  breakMinutes?: number
  breaks?: { outTime: string; inTime: string }[]
  intervals?: PunchInterval[]
  splitShiftMinutes?: number
  notes?: string
}

export type Shift = {
  id: string
  date: string
  employeeName: string
  employeeId?: string
  role?: string
  startTime: string
  endTime: string
  breakMinutes?: number
  notes?: string
}

// -----------------------------------------------------------------------------
// Flags for payroll calculations
// Red Flag:
// - Scheduled but no punch found
// - Large Variance in scheduled and punched timings 
// Yellow Flag:
// - Minor Variance in scheduled and punched timings
// Blue Flag:
// - Variance in expected break durations
// -----------------------------------------------------------------------------

type Flag = {
  level: 'red' | 'yellow' | 'orange'
  message: string
}

export type DayResult = {
  hours: number
  breakMinutes: number
  lateMinutes: number
  earlyMinutes: number
  lateDeductionMinutes: number
  earlyDeductionMinutes: number
  flags: Flag[]
  notes: string[]
}

export type WorkedInterval = {
  start: number
  end: number
  minutes: number
}

const mins = (value: string): number => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value || '')
  if (!match) return NaN
  const h = Number(match[1])
  const m = Number(match[2])
  return h <= 23 && m <= 59 ? h * 60 + m : NaN
}

const ceilTo = (n: number, unit: number) => Math.ceil(n / unit) * unit

const floorTo = (n: number, unit: number) => Math.floor(n / unit) * unit

// TODO: Can update the edge case/error handalling better
function absoluteInterval(start: string, end: string) {
  const a = mins(start)
  let b = mins(end)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null
  if (b <= a) b += 1440
  return {start: a, end: b, minutes: b - a}
}

export function roundBreakUp(minutes: number, rounding: number): number {
  return Number.isFinite(minutes) && minutes > 0 ? ceilTo(minutes, rounding) : 0
}

export function processPunchIn(interval: WorkedInterval, rules: PayrollRules): WorkedInterval {
  let adjustment = 0
  if (interval.start % rules.deductionBlockMinutes > rules.graceMinutes) {
    adjustment = rules.deductionBlockMinutes
  }
  return {
    start: floorTo(interval.start, rules.deductionBlockMinutes) + adjustment,
    end: interval.end,
    minutes: Math.max(0, interval.end - floorTo(interval.start, rules.deductionBlockMinutes) - adjustment)
  }
}

export function processPunchOut(interval: WorkedInterval, rules: PayrollRules): WorkedInterval {
  if(interval.end >= mins(rules.closingGraceStart)){
    return {
      start: interval.start,
      end: interval.end,
      minutes: interval.minutes
    }
  }
  return {
    start: interval.start,
    end: floorTo(interval.end, rules.deductionBlockMinutes),
    minutes: Math.max(0, floorTo(interval.end, rules.deductionBlockMinutes) - interval.start)
  }
}

export function expectedBreakMinutes(workedInterval: WorkedInterval, rules: PayrollRules): number {
  const workedMinutes = workedInterval.end - workedInterval.start
  if (workedMinutes < 240) {
    return rules.breakUnder4Minutes
  }
  else if (workedMinutes < 300) {
    return rules.break4to5Minutes
  }
  else if (workedMinutes< 360){
    return rules.break5to6Minutes
  }
  return rules.breakOver6Minutes
}

export function analyzeIntervals(intervals: PunchInterval[], rules: PayrollRules = defaultPayrollRules) {
  const sorted = intervals
    .map(x => absoluteInterval(x.inTime, x.outTime))
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .sort((a, b) => a.start - b.start)

  let workedIntervals : WorkedInterval[] = []
  let workedMinutesRaw : number[] = []
  let ordinaryBreakRaw : number[] = []
  const notes: Flag[] = []
  
  let last_continuation: boolean = false
  sorted.forEach((interval, index) => {

    if(!last_continuation){
      interval = processPunchIn(interval, rules)
      workedIntervals.push(interval)
      workedMinutesRaw.push(interval.minutes)
      ordinaryBreakRaw.push(0)
    }
    else{
      workedMinutesRaw[workedMinutesRaw.length-1] += interval.minutes
      workedIntervals[workedIntervals.length-1].end = interval.end
      workedIntervals[workedIntervals.length-1].minutes += interval.minutes
    }

    const next = sorted[index + 1]
    if (!next) {
      last_continuation = false
      const processed_Interval = processPunchOut(interval, rules)
      workedMinutesRaw[workedMinutesRaw.length-1] -= interval.minutes - processed_Interval.minutes
      workedIntervals[workedIntervals.length-1].end = processed_Interval.end 
      if(ordinaryBreakRaw[ordinaryBreakRaw.length - 1] != expectedBreakMinutes(workedIntervals[workedIntervals.length-1], rules)){ 
        notes.push({
          level: 'orange',
          message: `Expected break duration: ${expectedBreakMinutes(workedIntervals[workedIntervals.length-1], rules)} minutes, but got ${ordinaryBreakRaw[ordinaryBreakRaw.length - 1]} minutes.`,
        })
      }
      if(ordinaryBreakRaw[ordinaryBreakRaw.length - 1] < expectedBreakMinutes(workedIntervals[workedIntervals.length-1], rules)){
        ordinaryBreakRaw[ordinaryBreakRaw.length - 1] = expectedBreakMinutes(workedIntervals[workedIntervals.length-1], rules)
      }
      return;
    }
    const gap = Math.max(0, next.start - interval.end)

    if (gap > 60) {
      last_continuation = false
      const processed_Interval = processPunchOut(interval, rules)
      workedMinutesRaw[workedMinutesRaw.length-1] -= interval.minutes - processed_Interval.minutes
      workedIntervals[workedIntervals.length-1].end = processed_Interval.end
      if(ordinaryBreakRaw[ordinaryBreakRaw.length - 1] != expectedBreakMinutes(workedIntervals[workedIntervals.length-1], rules)){ 
        notes.push({
          level: 'orange',
          message: `Expected break duration: ${expectedBreakMinutes(workedIntervals[workedIntervals.length-1], rules)} minutes, but got ${ordinaryBreakRaw[ordinaryBreakRaw.length - 1]} minutes.`,
        })
      }
      if(ordinaryBreakRaw[ordinaryBreakRaw.length - 1] < expectedBreakMinutes(workedIntervals[workedIntervals.length-1], rules)){
        ordinaryBreakRaw[ordinaryBreakRaw.length - 1] = expectedBreakMinutes(workedIntervals[workedIntervals.length-1], rules)
      }
    } 

    else if (gap > 0) {
      const Break = roundBreakUp(gap, rules.breakRounding)
      ordinaryBreakRaw[ordinaryBreakRaw.length - 1] += Break
      last_continuation = true
    }
  })

  const workedMinutes = workedMinutesRaw.reduce((acc, curr) => acc + curr, 0)
  const breakMinutes = ordinaryBreakRaw.reduce((acc, curr) => acc + curr, 0)

  return {
    intervals: workedIntervals,
    workedMinutes,
    ordinaryBreakRaw,
    breakMinutes,
    notes,
  }
}




function addVarianceFlag(flags: Flag[], difference: number, type: 'late arrival' | 'early departure', rules: PayrollRules): void {
  if (difference > rules.largeVarianceFlagMinutes) {
    flags.push({
      level: 'red',
      message: `Large ${type}: ${difference} minutes.`,
    })
  } 
  
  else if (difference > rules.varianceFlagMinutes) {
    flags.push({
      level: 'yellow',
      message: `${type}: ${difference} minutes.`,
    })
  }
}

export function calculateDay(shift: Shift | undefined, punch: Punch | undefined, rules: PayrollRules): DayResult {
  const flags: Flag[] = []
  const notes: string[] = []
  const emptyResult = (): DayResult => ({
    hours: 0,
    breakMinutes: 0,
    lateMinutes: 0,
    earlyMinutes: 0,
    lateDeductionMinutes: 0,
    earlyDeductionMinutes: 0,
    flags,
    notes,
  })

  if (!shift && !punch) {
    notes.push('No schedule or punch data.')
    return emptyResult()
  }

  if (!punch) {
    flags.push({
      level: 'red',
      message: 'Scheduled but no punch found; 0 hours counted.',
    })
    notes.push('No punch record.')
    return emptyResult()
  }

  const scheduledStart = shift ? mins(shift.startTime) : NaN
  let scheduledEnd = shift ? mins(shift.endTime) : NaN

  if (shift && (!Number.isFinite(scheduledStart) || !Number.isFinite(scheduledEnd))) {
    flags.push({
      level: 'red',
      message: 'Invalid scheduled shift time.',
    })
    notes.push('Schedule interval could not be calculated.')
    return emptyResult()
  }

  if (shift && scheduledEnd <= scheduledStart) {
    scheduledEnd += 1440
  }

  const closing = Boolean(shift && Number.isFinite(mins(shift.endTime)) && Number.isFinite(mins(rules.closingShiftEnd)) && mins(shift.endTime) === mins(rules.closingShiftEnd))

  let paidMinutes = 0
  let breakMinutes = 0
  let punchStart: number
  let punchEnd: number

  // ------------------------------------------------------------
  // Multiple punch intervals
  // ------------------------------------------------------------

  if (punch.intervals?.length) {}
  else {
    punch.intervals = [{ inTime: punch.inTime, outTime: punch.outTime }]
  }
  const analysis = analyzeIntervals(punch.intervals, rules)

  if (!analysis.intervals.length) {
    flags.push({
      level: 'red',
      message: 'Invalid or incomplete punch intervals.',
    })
    notes.push('Punch intervals could not be calculated.')
    return emptyResult()
  }

  // Normalize processed intervals for overnight shifts.
  const normalized = analysis.intervals.map(interval => {
    let start = interval.start
    let end = interval.end

    if (shift) {
      while (start < scheduledStart - 720) {
        start += 1440
        end += 1440
      }

      while (start > scheduledStart + 720) {
        start -= 1440
        end -= 1440
      }
    }

    return {
      start,
      end,
      minutes: interval.minutes,
    }
  })

  punchStart = mins(punch.intervals[0].inTime)
  punchEnd = mins(punch.intervals[punch.intervals.length - 1].outTime)

  breakMinutes = analysis.breakMinutes
  paidMinutes = normalized.reduce((total, interval) => total + interval.end - interval.start, 0)
  paidMinutes -= breakMinutes

  flags.push(...analysis.notes)

  notes.push(
    'Payroll calculated using processed punch intervals. Split-shift gaps are excluded from paid time.'
  )


  // // ------------------------------------------------------------
  // // Single continuous punch interval
  // // ------------------------------------------------------------

  // else {
  //   const interval = absoluteInterval(punch.inTime, punch.outTime)

  //   if (!interval) {
  //     flags.push({
  //       level: 'red',
  //       message: 'Invalid or incomplete punch interval.',
  //     })
  //     notes.push('Punch interval could not be calculated.')
  //     return emptyResult()
  //   }

  //   let start = interval.start
  //   let end = interval.end

  //   if (shift) {
  //     while (start < scheduledStart - 720) {
  //       start += 1440
  //       end += 1440
  //     }

  //     while (start > scheduledStart + 720) {
  //       start -= 1440
  //       end -= 1440
  //     }
  //   }

  //   // Process punch-in and punch-out exactly once.
  //   const processedIn = processPunchIn(
  //     { start, end, minutes: end - start },
  //     rules
  //   )

  //   const processedOut = processPunchOut(
  //     processedIn,
  //     rules
  //   )

  //   punchStart = processedOut.start
  //   punchEnd = processedOut.end

  //   const grossMinutes = processedOut.minutes

  //   const rawBreakMinutes = Math.max(
  //     0,
  //     punch.breakMinutes ?? 0
  //   )

  //   breakMinutes = roundBreakUp(
  //     rawBreakMinutes,
  //     rules.breakRounding
  //   )

  //   paidMinutes = Math.max(0, grossMinutes - breakMinutes)

  //   notes.push('Payroll calculated using processed punch times.')

  //   if (breakMinutes > 0) {
  //     notes.push(`Actual break deducted: ${breakMinutes} minutes.`)
  //   }
  // }

  // ------------------------------------------------------------
  // RED / YELLOW FLAGS: Compare processed times with schedule
  // ------------------------------------------------------------

  const lateMinutes = shift ? Math.max(0, punchStart - scheduledStart) : 0

  const earlyMinutes = shift ? Math.max(0, scheduledEnd - punchEnd) : 0

  if (shift) {
    addVarianceFlag(flags, lateMinutes, 'late arrival', rules)

    addVarianceFlag(flags, earlyMinutes, 'early departure', rules)
  } 
  
  else {
    flags.push({
      level: 'red',
      message: 'Punch found without a matching scheduled shift.',
    })
  }

  const lateDeductionMinutes = 0
  const earlyDeductionMinutes = 0

  if (lateMinutes > 0) {
    notes.push(
      `Processed punch-in differs from scheduled start by ${lateMinutes} minutes.`
    )
  }

  if (earlyMinutes > 0) {
    notes.push(
      `Processed punch-out differs from scheduled end by ${earlyMinutes} minutes.`
    )
  }

  if (closing) {
    notes.push(
      'Closing shift: punch-out retains exact minutes after closing grace start.'
    )
  }

  if (!flags.length) {
    notes.push('No exceptions detected.')
  }

  return {
    hours: paidMinutes / 60,
    breakMinutes,
    lateMinutes,
    earlyMinutes,
    lateDeductionMinutes,
    earlyDeductionMinutes,
    flags,
    notes,
  }
}
