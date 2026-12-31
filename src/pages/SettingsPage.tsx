import PayrollLogo from '../components/PayrollLogo'
import { useEffect, useMemo, useState } from 'react'
import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore'
import {
  Save,
  Building2,
  UserPlus,
  Pencil,
  Clock3,
  CalendarDays,
  LogOut,
  Calculator,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import { signOut } from 'firebase/auth'
import { auth, db, firebaseSetupMessage } from '../lib/firebase'
import { useAuth } from '../context/AuthContext'
import type { StoreOption } from '../types/schedule'
import { defaultPayrollRules, type PayrollRules } from '../lib/payroll'

type Employee = {
  id: string
  storeId: string
  name: string
  role?: string
  email?: string
  phone?: string
  active?: boolean
}

type PayrollNumericRule =
  | 'graceMinutes'
  | 'deductionBlockMinutes'
  | 'varianceFlagMinutes'
  | 'largeVarianceFlagMinutes'
  | 'breakUnder4Minutes'
  | 'break4to5Minutes'
  | 'break5to6Minutes'
  | 'breakOver6Minutes'
  | 'breakRounding'

const payrollNumberFields: {
  key: PayrollNumericRule
  label: string
  step: number
  help?: string
}[] = [
  {
    key: 'graceMinutes',
    label: 'Punch-in grace (minutes)',
    step: 1,
    help: 'Tolerance applied before the punch-in rounding increment is applied.',
  },
  {
    key: 'deductionBlockMinutes',
    label: 'Punch rounding increment (minutes)',
    step: 1,
    help: 'The time block used by punch-in and punch-out processing.',
  },
  {
    key: 'varianceFlagMinutes',
    label: 'Yellow flag threshold (minutes)',
    step: 1,
    help: 'A processed punch variance above this value creates a yellow flag.',
  },
  {
    key: 'largeVarianceFlagMinutes',
    label: 'Red flag threshold (minutes)',
    step: 1,
    help: 'A processed punch variance above this value creates a red flag.',
  },
  { key: 'breakUnder4Minutes', label: 'Expected break for shifts under 4 hours (minutes)', step: 1 },
  { key: 'break4to5Minutes', label: 'Expected break for shifts from 4 to under 5 hours (minutes)', step: 1 },
  { key: 'break5to6Minutes', label: 'Expected break for shifts from 5 to under 6 hours (minutes)', step: 1 },
  { key: 'breakOver6Minutes', label: 'Expected break for shifts of 6 hours or more (minutes)', step: 1 },
  {
    key: 'breakRounding',
    label: 'Break rounding increment (minutes)',
    step: 1,
    help: 'Break durations are rounded up to this increment.',
  },
]

export default function SettingsPage() {
  const { user } = useAuth()

  const [stores, setStores] = useState<StoreOption[]>([])
  const [storeId, setStoreId] = useState('')
  const [tab, setTab] = useState<'employees' | 'hours' | 'payroll' | 'store'>('employees')
  const [newStore, setNewStore] = useState({ name: '', franchise: '' })
  const [employees, setEmployees] = useState<Employee[]>([])
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<Employee | null>(null)
  const [form, setForm] = useState({ name: '', role: '', email: '', phone: '' })
  const [openTime, setOpenTime] = useState('06:00')
  const [closeTime, setCloseTime] = useState('22:00')
  const [payrollRules, setPayrollRules] = useState<PayrollRules>(defaultPayrollRules)

  useEffect(() => {
    let live = true

    const loadStores = async () => {
      if (!db || !user?.uid) {
        setLoading(false)
        setNotice(firebaseSetupMessage || 'Sign in required.')
        return
      }

      try {
        const access = await getDoc(doc(db, 'storeAccess', user.uid))
        const ids = access.data()?.storeIds

        if (!access.exists() || !Array.isArray(ids)) {
          setNotice('No stores are assigned to your account.')
          return
        }

        const snapshots = await Promise.all(
          [...new Set<string>(ids)].map(id => getDoc(doc(db!, 'stores', id))),
        )

        const found: StoreOption[] = []
        snapshots.forEach(snapshot => {
          const data = snapshot.data()
          if (
            snapshot.exists() &&
            data?.active !== false &&
            typeof data?.name === 'string'
          ) {
            found.push({
              id: snapshot.id,
              name: data.name,
              franchise: data.franchise || 'Other',
            })
          }
        })

        if (live) {
          setStores(found)
          setStoreId(found[0]?.id || '')
        }
      } catch (error) {
        if (live) {
          setNotice(error instanceof Error ? error.message : 'Could not load stores.')
        }
      } finally {
        if (live) setLoading(false)
      }
    }

    void loadStores()
    return () => {
      live = false
    }
  }, [user?.uid])

  useEffect(() => {
    if (!db || !storeId) return
    let live = true

    const loadStoreSettings = async () => {
      try {
        const [employeeSnapshot, settingsSnapshot] = await Promise.all([
          getDocs(query(collection(db!, 'employees'), where('storeId', '==', storeId))),
          getDoc(doc(db!, 'storeSettings', storeId)),
        ])

        if (!live) return

        setEmployees(
          employeeSnapshot.docs
            .map(snapshot => ({ id: snapshot.id, ...snapshot.data() }) as Employee)
            .sort((a, b) => a.name.localeCompare(b.name)),
        )

        const settings = settingsSnapshot.data()
        setOpenTime(settings?.openTime || '06:00')
        setCloseTime(settings?.closeTime || '22:00')
        setPayrollRules({
          ...defaultPayrollRules,
          ...(settings?.payrollRules || {}),
        })
        setEditorOpen(false)
        setEditing(null)
      } catch (error) {
        if (live) {
          setNotice(error instanceof Error ? error.message : 'Could not load store settings.')
        }
      }
    }

    void loadStoreSettings()
    return () => {
      live = false
    }
  }, [storeId])

  const activeEmployees = useMemo(
    () => employees.filter(employee => employee.active !== false),
    [employees],
  )

  const beginEmployeeEdit = (employee?: Employee) => {
    setEditorOpen(true)
    setEditing(employee || null)
    setForm({
      name: employee?.name || '',
      role: employee?.role || '',
      email: employee?.email || '',
      phone: employee?.phone || '',
    })
  }

  const refreshEmployees = async () => {
    if (!db || !storeId) return
    const snapshot = await getDocs(
      query(collection(db, 'employees'), where('storeId', '==', storeId)),
    )
    setEmployees(
      snapshot.docs
        .map(item => ({ id: item.id, ...item.data() }) as Employee)
        .sort((a, b) => a.name.localeCompare(b.name)),
    )
  }

  const createStore = async () => {
    if (!db || !user?.uid || !newStore.name.trim() || !newStore.franchise.trim()) {
      setNotice('Enter both a store name and franchise.')
      return
    }
    setSaving(true)
    try {
      const storeRef = doc(collection(db, 'stores'))
      const accessRef = doc(db, 'storeAccess', user.uid)
      const accessSnapshot = await getDoc(accessRef)
      const currentIds = Array.isArray(accessSnapshot.data()?.storeIds)
        ? accessSnapshot.data()!.storeIds as string[]
        : []
      await setDoc(storeRef, {
        name: newStore.name.trim(),
        franchise: newStore.franchise.trim(),
        active: true,
        createdBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
      await setDoc(accessRef, {
        storeIds: [...new Set([...currentIds, storeRef.id])],
        updatedAt: serverTimestamp(),
      }, { merge: true })
      const created: StoreOption = { id: storeRef.id, name: newStore.name.trim(), franchise: newStore.franchise.trim() }
      setStores(current => [...current, created].sort((a, b) => a.name.localeCompare(b.name)))
      setStoreId(storeRef.id)
      setNewStore({ name: '', franchise: '' })
      setTab('employees')
      setNotice('Store created and assigned to your account.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not create store.')
    } finally {
      setSaving(false)
    }
  }

  const saveEmployee = async () => {
    if (!db || !storeId || !form.name.trim()) return

    setSaving(true)
    try {
      const payload = {
        ...form,
        name: form.name.trim(),
        role: form.role.trim(),
        email: form.email.trim(),
        phone: form.phone.trim(),
        storeId,
        active: editing?.active !== false,
        updatedAt: serverTimestamp(),
      }

      if (editing) {
        await updateDoc(doc(db, 'employees', editing.id), payload)
      } else {
        await addDoc(collection(db, 'employees'), {
          ...payload,
          createdBy: user?.uid,
          createdAt: serverTimestamp(),
        })
      }

      await refreshEmployees()
      setEditing(null)
      setEditorOpen(false)
      setForm({ name: '', role: '', email: '', phone: '' })
      setNotice(editing ? 'Employee updated.' : 'Employee added.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not save employee.')
    } finally {
      setSaving(false)
    }
  }

  const toggleEmployeeActive = async (employee: Employee) => {
    if (!db) return

    try {
      const active = employee.active === false
      await updateDoc(doc(db, 'employees', employee.id), {
        active,
        updatedAt: serverTimestamp(),
      })
      setEmployees(current =>
        current.map(item => item.id === employee.id ? { ...item, active } : item),
      )
      setNotice(active ? 'Employee activated.' : 'Employee deactivated.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not update employee.')
    }
  }

  const savePayrollRules = async () => {
    if (!db || !storeId) return

    if (payrollRules.deductionBlockMinutes <= 0 || payrollRules.breakRounding <= 0) {
      setNotice('Punch rounding and break rounding increments must be greater than zero.')
      return
    }
    if (payrollRules.largeVarianceFlagMinutes < payrollRules.varianceFlagMinutes) {
      setNotice('The red flag threshold must be greater than or equal to the yellow flag threshold.')
      return
    }

    setSaving(true)
    try {
      await setDoc(
        doc(db, 'storeSettings', storeId),
        {
          storeId,
          payrollRules,
          updatedAt: serverTimestamp(),
          updatedBy: user?.uid,
        },
        { merge: true },
      )
      setNotice('Payroll business rules saved. Payroll Hours will use them on the next calculation.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not save payroll rules.')
    } finally {
      setSaving(false)
    }
  }

  const saveOperationalHours = async () => {
    if (!db || !storeId) return
    if (openTime === closeTime) {
      setNotice('Opening and closing times cannot be the same.')
      return
    }

    setSaving(true)
    try {
      await setDoc(
        doc(db, 'storeSettings', storeId),
        {
          storeId,
          openTime,
          closeTime,
          updatedAt: serverTimestamp(),
          updatedBy: user?.uid,
        },
        { merge: true },
      )
      setNotice('Operational hours saved. The schedule timeline will use these hours.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not save hours.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="workspace">
      <aside className="sidebar">
        <div className="workspace-brand">
          <PayrollLogo /><span className="workspace-brand-caption">WORKSPACE</span>
        </div>
        <div className="side-label">WORKSPACE</div>
        <nav className="side-nav">
          <Link className="side-link" to="/home"><CalendarDays size={17} /> Schedule</Link>
          <Link className="side-link" to="/payroll-hours"><Calculator size={17} /> Payroll Hours</Link>
          <Link className="side-link active" to="/settings">
            <Clock3 size={17} /> Settings <span className="nav-current" />
          </Link>
        </nav>
        <div className="sidebar-bottom">
          <div className="user-chip">
            <div className="avatar">{(user?.email?.[0] || 'U').toUpperCase()}</div>
            <div className="user-meta">
              <strong>{user?.displayName || 'Workspace user'}</strong>
              <span>{user?.email}</span>
            </div>
          </div>
          <button className="sidebar-signout" onClick={() => auth && signOut(auth)}>
            <LogOut size={15} /> Sign out
          </button>
        </div>
      </aside>

      <main className="schedule-main">
        <header className="topbar">
          <div className="breadcrumb">Workspace <span>/</span> <strong>Settings</strong></div>
          <div className="topbar-right"><span className="live-dot" /> Store configuration</div>
        </header>

        <section className="schedule-content">
          <div className="page-heading">
            <div>
              <div className="eyebrow">WORKSPACE CONFIGURATION</div>
              <h1>Settings</h1>
              <p>Manage store employees, operating hours and payroll rules.</p>
            </div>
          </div>

          {loading ? (
            <div className="access-state">Loading store settings…</div>
          ) : (
            <>
              {stores.length > 0 && <div className="rota-toolbar">
                <div className="rota-selectors">
                  <label>
                    STORE
                    <select value={storeId} onChange={event => setStoreId(event.target.value)}>
                      {stores.map(store => (
                        <option key={store.id} value={store.id}>
                          {store.name} — {store.franchise || 'Other'}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>}

              <div className="settings-tabs">
                <button className={tab === 'employees' ? 'selected' : ''} onClick={() => setTab('employees')}>Employees</button>
                <button className={tab === 'hours' ? 'selected' : ''} onClick={() => setTab('hours')}>Change operational hours</button>
                <button className={tab === 'payroll' ? 'selected' : ''} onClick={() => setTab('payroll')}>Payroll business rules</button>
                <button className={tab === 'store' ? 'selected' : ''} onClick={() => setTab('store')}>Add a new store</button>
              </div>

              {notice && <div className="notice">{notice}<button onClick={() => setNotice('')}>×</button></div>}

              {tab === 'store' ? (
                <section className="settings-panel hours-panel">
                  <div className="settings-panel-head"><div><h2>Add a new store</h2><p>Create a store and add it to your account's accessible locations.</p></div><Building2 size={22} /></div>
                  <div className="settings-form-grid">
                    <label>Store name<input value={newStore.name} onChange={event => setNewStore(current => ({ ...current, name: event.target.value }))} placeholder="e.g. Downtown" /></label>
                    <label>Franchise<input value={newStore.franchise} onChange={event => setNewStore(current => ({ ...current, franchise: event.target.value }))} placeholder="e.g. 7-Eleven" /></label>
                  </div>
                  <button className="primary-action" disabled={saving || !newStore.name.trim() || !newStore.franchise.trim()} onClick={() => void createStore()}><Building2 size={15} /> {saving ? 'Creating…' : 'Create store'}</button>
                </section>
              ) : stores.length === 0 ? (
                <div className="access-state">Create your first store using the Add a new store tab.</div>
              ) : tab === 'employees' ? (
                <section className="settings-panel">
                  <div className="settings-panel-head">
                    <div>
                      <h2>Employees</h2>
                      <p>{activeEmployees.length} active employees at {stores.find(store => store.id === storeId)?.name || 'this store'}</p>
                    </div>
                    <button className="primary-action" onClick={() => beginEmployeeEdit()}><UserPlus size={15} /> Add employee</button>
                  </div>

                  <div className="employee-table">
                    <div className="employee-table-head">
                      <span>Name</span><span>Position</span><span>Email</span><span>Phone</span><span>Status</span><span>Actions</span>
                    </div>
                    {employees.map(employee => (
                      <div className="employee-table-row" key={employee.id}>
                        <strong>{employee.name}</strong>
                        <span>{employee.role || '—'}</span>
                        <span>{employee.email || '—'}</span>
                        <span>{employee.phone || '—'}</span>
                        <span><i className={employee.active === false ? 'inactive-dot' : 'active-dot'} />{employee.active === false ? 'Inactive' : 'Active'}</span>
                        <span className="employee-actions">
                          <button onClick={() => beginEmployeeEdit(employee)} aria-label="Edit employee"><Pencil size={14} /></button>
                          <button onClick={() => void toggleEmployeeActive(employee)}>{employee.active === false ? 'Activate' : 'Deactivate'}</button>
                        </span>
                      </div>
                    ))}
                    {!employees.length && <div className="settings-empty">No employees found for this store.</div>}
                  </div>

                  {editorOpen && (
                    <div className="settings-editor">
                      <h3>{editing ? 'Edit employee' : 'Add employee'}</h3>
                      <div className="settings-form-grid">
                        {(['name', 'role', 'email', 'phone'] as const).map(key => (
                          <label key={key}>
                            {({ name: 'Full name', role: 'Position / role', email: 'Email address', phone: 'Phone number' })[key]}
                            <input
                              value={form[key]}
                              onChange={event => setForm(current => ({ ...current, [key]: event.target.value }))}
                              placeholder={key === 'name' ? 'Employee name' : key === 'role' ? 'e.g. Store Associate' : ''}
                            />
                          </label>
                        ))}
                      </div>
                      <div className="modal-actions">
                        <button className="secondary-action" onClick={() => {
                          setEditing(null)
                          setEditorOpen(false)
                          setForm({ name: '', role: '', email: '', phone: '' })
                        }}>Cancel</button>
                        <button className="primary-action" disabled={saving || !form.name.trim()} onClick={() => void saveEmployee()}>
                          {saving ? 'Saving…' : 'Save employee'}
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              ) : tab === 'hours' ? (
                <section className="settings-panel hours-panel">
                  <div className="settings-panel-head">
                    <div><h2>Operational hours</h2><p>Set the daily opening and closing time for this store.</p></div>
                    <Clock3 size={22} />
                  </div>
                  <div className="hours-fields">
                    <label>Opening time<input type="time" value={openTime} onChange={event => setOpenTime(event.target.value)} /></label>
                    <label>Closing time<input type="time" value={closeTime} onChange={event => setCloseTime(event.target.value)} /></label>
                  </div>
                  <p className="settings-hint">These hours define the visible time range in the Schedule day view. Overnight hours are supported.</p>
                  <button className="primary-action" disabled={saving} onClick={() => void saveOperationalHours()}>
                    <Save size={15} /> {saving ? 'Saving…' : 'Save operational hours'}
                  </button>
                </section>
              ) : (
                <section className="settings-panel hours-panel">
                  <div className="settings-panel-head">
                    <div>
                      <h2>Payroll business rules</h2>
                      <p>Configure punch processing, variance flags and expected break durations.</p>
                    </div>
                    <Calculator size={22} />
                  </div>

                  <div className="settings-form-grid">
                    {payrollNumberFields.map(field => (
                      <label key={field.key}>
                        {field.label}
                        <input
                          type="number"
                          min="0"
                          step={field.step}
                          value={payrollRules[field.key]}
                          onChange={event => setPayrollRules(current => ({
                            ...current,
                            [field.key]: Number(event.target.value),
                          }))}
                        />
                        {field.help && <small className="settings-hint">{field.help}</small>}
                      </label>
                    ))}
                    <label>
                      Closing grace start
                      <input type="time" value={payrollRules.closingGraceStart} onChange={event => setPayrollRules(current => ({ ...current, closingGraceStart: event.target.value }))} />
                      <small className="settings-hint">Punch-outs at or after this time retain their exact minutes.</small>
                    </label>
                    <label>
                      Closing shift scheduled end
                      <input type="time" value={payrollRules.closingShiftEnd} onChange={event => setPayrollRules(current => ({ ...current, closingShiftEnd: event.target.value }))} />
                      <small className="settings-hint">Used to identify a scheduled closing shift in the payroll calculation notes.</small>
                    </label>
                  </div>

                  <div className="settings-hint" style={{ margin: '16px 0' }}>
                    Variance thresholds are applied to the processed punch times. A variance above the yellow threshold creates a yellow flag; a variance above the red threshold creates a red flag. Expected-break mismatches are shown as orange flags. Scheduled shifts without a punch record are red.
                  </div>
                  <button className="primary-action" disabled={saving} onClick={() => void savePayrollRules()}>
                    <Save size={15} /> {saving ? 'Saving…' : 'Save payroll rules'}
                  </button>
                </section>
              )}
            </>
          )}
        </section>
      </main>
    </div>
  )
}
