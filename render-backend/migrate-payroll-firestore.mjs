
import 'dotenv/config'
import admin from 'firebase-admin'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// -----------------------------------------------------------------------------
// Configuration
// -----------------------------------------------------------------------------

const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH
  ? path.resolve(__dirname, process.env.FIREBASE_SERVICE_ACCOUNT_PATH)
  : path.join(__dirname, 'firebase-service-account.json')

const applyChanges = process.argv.includes('--apply')
const storeArg = process.argv.find(arg => arg.startsWith('--store-id='))
const selectedStoreId = storeArg ? storeArg.split('=').slice(1).join('=') : null

if (!fs.existsSync(serviceAccountPath)) {
  console.error('Firebase service account file not found:', serviceAccountPath)
  process.exit(1)
}

const serviceAccount = JSON.parse(
  fs.readFileSync(serviceAccountPath, 'utf8')
)

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
  })
}

const db = admin.firestore()

// -----------------------------------------------------------------------------
// Default payroll rules
// -----------------------------------------------------------------------------

const DEFAULT_PAYROLL_RULES = {
  version: 1,

  lateInGraceMinutes: 1,
  earlyOutGraceMinutes: 1,

  deductionIncrementMinutes: 15,
  deductionHoursPerIncrement: 0.25,

  redFlagThresholdMinutes: 10,

  breakRules: {
    underFourHours: {
      maxHoursExclusive: 4,
      deductionMinutes: 0,
    },

    fourToFiveHours: {
      minHoursInclusive: 4,
      maxHoursInclusive: 5,
      deductionMinutes: 15,
    },

    overFiveHours: {
      minHoursExclusive: 5,
      deductionMinutes: 30,
    },
  },

  unscheduledShiftRounding: {
    enabled: true,
    punchIn: 'ceil',
    punchOut: 'floor',
    incrementMinutes: 15,
  },

  scheduledShiftWithoutPunches: {
    paidHours: 0,
    flag: 'red',
  },

  closingShift: {
    ignoreEarlyOutDeduction: true,
    ignoreLateOutFlag: true,
    useActualPunchOut: true,
  },

  updatedAt: admin.firestore.FieldValue.serverTimestamp(),
}

// -----------------------------------------------------------------------------
// Deep merge: existing settings and customized payroll rules are preserved.
// -----------------------------------------------------------------------------

function deepMerge(defaults, existing) {
  if (
    !defaults ||
    typeof defaults !== 'object' ||
    Array.isArray(defaults)
  ) {
    return existing === undefined ? defaults : existing
  }

  const result = { ...defaults }

  if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
    for (const [key, value] of Object.entries(existing)) {
      if (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        defaults[key] &&
        typeof defaults[key] === 'object' &&
        !Array.isArray(defaults[key])
      ) {
        result[key] = deepMerge(defaults[key], value)
      } else {
        result[key] = value
      }
    }
  }

  return result
}

// -----------------------------------------------------------------------------
// Migration
// -----------------------------------------------------------------------------

async function migrate() {
  console.log('\nPayroll Hours Firestore migration')
  console.log('Mode:', applyChanges ? 'APPLY' : 'DRY RUN')

  const storesSnapshot = selectedStoreId
    ? await db.collection('stores').doc(selectedStoreId).get()
    : null

  let storeDocs

  if (selectedStoreId) {
    if (!storesSnapshot.exists) {
      throw new Error(`Store not found: ${selectedStoreId}`)
    }

    storeDocs = [storesSnapshot]
  } else {
    const snapshot = await db.collection('stores').get()
    storeDocs = snapshot.docs
  }

  console.log(`Found ${storeDocs.length} store(s).\n`)

  let created = 0
  let updated = 0
  let unchanged = 0

  for (const storeDoc of storeDocs) {
    const storeId = storeDoc.id
    const settingsRef = db.collection('storeSettings').doc(storeId)

    const settingsSnapshot = await settingsRef.get()
    const existingSettings = settingsSnapshot.exists
      ? settingsSnapshot.data()
      : {}

    const existingRules = existingSettings.payrollRules || {}

    const mergedRules = deepMerge(
      DEFAULT_PAYROLL_RULES,
      existingRules
    )

    const isNew = !settingsSnapshot.exists
    const hasRules = Object.keys(existingRules).length > 0

    if (!isNew && hasRules) {
      unchanged++
      console.log(`PRESERVE: ${storeId} — existing payroll rules retained`)
      continue
    }

    console.log(
      `${isNew ? 'CREATE' : 'UPDATE'}: ${storeId}`
    )

    if (applyChanges) {
      await settingsRef.set(
        {
          payrollRules: {
            ...mergedRules,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      )
    }

    if (isNew) created++
    else updated++
  }

  console.log('\nMigration summary')
  console.log('-----------------')
  console.log('Created:', created)
  console.log('Updated:', updated)
  console.log('Preserved:', unchanged)

  if (!applyChanges) {
    console.log('\nDry run only. No Firestore documents were changed.')
    console.log('Run with --apply to commit these changes.')
  } else {
    console.log('\nMigration completed.')
  }
}

migrate().catch(error => {
  console.error('\nMigration failed:', error)
  process.exitCode = 1
})
