import { useEffect, useMemo, useRef, useState } from 'react'
import { addDoc, collection, deleteDoc, doc, getDoc, getDocs, onSnapshot, query, serverTimestamp, where } from 'firebase/firestore'
import { signOut } from 'firebase/auth'
import { Building2, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clock3, Download, FileImage, FileSpreadsheet, FileText, LoaderCircle, LogOut, Plus, Search, Users } from 'lucide-react'
import { utils, writeFile } from 'xlsx'
import { jsPDF } from 'jspdf'
import { toPng } from 'html-to-image'
import { auth, db, firebaseSetupMessage } from '../lib/firebase'
import { useAuth } from '../context/AuthContext'
import type { EmployeeOption, ScheduleDraft, ScheduleEntry, StoreOption } from '../types/schedule'

const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}` })()
const dateFrom = (v:string) => new Date(`${v}T12:00:00`)
const dateString = (d:Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
const addDays = (v:string,n:number) => { const d=dateFrom(v); d.setDate(d.getDate()+n); return dateString(d) }
const mondayOf = (v:string) => { const d=dateFrom(v); d.setDate(d.getDate()-((d.getDay()+6)%7)); return dateString(d) }
const dayLabel = (v:string) => dateFrom(v).toLocaleDateString(undefined,{weekday:'short'})
const shortDate = (v:string) => dateFrom(v).toLocaleDateString(undefined,{month:'short',day:'numeric'})
const hours = (e:ScheduleEntry) => { const [sh,sm]=e.startTime.split(':').map(Number); const [eh,em]=e.endTime.split(':').map(Number); let m=eh*60+em-sh*60-sm; if(m<0)m+=1440; return Math.max(0,m-Number(e.breakMinutes||0))/60 }
const blankDraft = (date:string):ScheduleDraft => ({date,employeeName:'',role:'',startTime:'09:00',endTime:'17:00',breakMinutes:30,notes:''})

export default function SchedulePage() {
  const {user}=useAuth()
  const [stores,setStores]=useState<StoreOption[]>([]); const [storeId,setStoreId]=useState(''); const [franchise,setFranchise]=useState('')
  const [employees,setEmployees]=useState<EmployeeOption[]>([]); const [entries,setEntries]=useState<ScheduleEntry[]>([])
  const [accessLoading,setAccessLoading]=useState(true); const [accessError,setAccessError]=useState(''); const [loading,setLoading]=useState(false)
  const [selectedDate,setSelectedDate]=useState(today); const [period,setPeriod]=useState<'day'|'week'>('week')
  const [notice,setNotice]=useState(''); const [search,setSearch]=useState(''); const [showAdd,setShowAdd]=useState(false); const [saving,setSaving]=useState(false)
  const [draft,setDraft]=useState<ScheduleDraft>(blankDraft(today)); const [exportOpen,setExportOpen]=useState(false); const gridRef=useRef<HTMLDivElement>(null)

  useEffect(()=>{ let live=true; const load=async()=>{ if(!db||!user?.uid){setAccessLoading(false);setAccessError(user?.uid?firebaseSetupMessage:'Your Firebase account is not available.');return} setAccessLoading(true);setAccessError(''); try { const a=await getDoc(doc(db,'storeAccess',user.uid)); if(!live)return; const ids=a.data()?.storeIds; if(!a.exists()||!Array.isArray(ids)){setStores([]);setAccessError('No stores are assigned to your account.');return} const snaps=await Promise.all([...new Set<string>(ids)].map(id=>getDoc(doc(db!,'stores',id)))); if(!live)return; const found:StoreOption[]=[]; snaps.forEach(s=>{const d=s.data();if(s.exists()&&d?.active!==false&&typeof d?.name==='string')found.push({id:s.id,name:d.name,franchise:typeof d.franchise==='string'?d.franchise:'Other'})}); setStores(found); setFranchise(f=>found.some(s=>s.franchise===f)?f:(found[0]?.franchise??'')); setStoreId(id=>found.some(s=>s.id===id)?id:(found[0]?.id??'')); if(!found.length)setAccessError('No active stores are assigned to your account.')}catch(e){if(live)setAccessError(e instanceof Error?e.message:'Could not load store access.')}finally{if(live)setAccessLoading(false)}};void load();return()=>{live=false}},[user?.uid])

  const franchiseOptions=useMemo(()=>[...new Set(stores.map(s=>s.franchise))].sort(),[stores])
  const franchiseStores=useMemo(()=>stores.filter(s=>s.franchise===franchise),[stores,franchise])
  useEffect(()=>{if(franchiseStores.length&&!franchiseStores.some(s=>s.id===storeId))setStoreId(franchiseStores[0].id)},[franchise,franchiseStores,storeId])
  useEffect(()=>{if(!db||!storeId){setEmployees([]);return} let live=true; const load=async()=>{try{const snap=await getDocs(query(collection(db!,'employees'),where('storeId','==',storeId),where('active','==',true)));if(live)setEmployees(snap.docs.map(d=>({id:d.id,...d.data()} as EmployeeOption)).sort((a,b)=>a.name.localeCompare(b.name)))}catch(e){if(live)setNotice(e instanceof Error?e.message:'Could not load employees.')}};void load();return()=>{live=false}},[storeId])
  const range=useMemo(()=>{const start=period==='week'?mondayOf(selectedDate):selectedDate;return{start,end:period==='week'?addDays(start,6):start}},[period,selectedDate])
  const dates=useMemo(()=>Array.from({length:period==='week'?7:1},(_,i)=>addDays(range.start,i)),[period,range.start])
  useEffect(()=>{if(!db||!storeId){setEntries([]);return}setLoading(true);const q=query(collection(db,'scheduleEntries'),where('storeId','==',storeId),where('date','>=',range.start),where('date','<=',range.end));return onSnapshot(q,s=>{setEntries(s.docs.map(d=>({id:d.id,...d.data()} as ScheduleEntry)).sort((a,b)=>a.startTime.localeCompare(b.startTime)));setLoading(false)},e=>{setNotice(e.message);setLoading(false)})},[storeId,range.start,range.end])
  const employeeNames=useMemo(()=>[...new Set([...employees.map(e=>e.name),...entries.map(e=>e.employeeName)])].filter(n=>n.toLowerCase().includes(search.toLowerCase())).sort((a,b)=>a.localeCompare(b)),[employees,entries,search])
  const selectedStore=stores.find(s=>s.id===storeId)
  const totalHours=entries.reduce((n,e)=>n+hours(e),0)

  const addShift=async()=>{if(!db||!user||!storeId)return;if(!draft.employeeName){setNotice('Select an employee.');return}const employee=employees.find(e=>e.name===draft.employeeName);setSaving(true);try{await addDoc(collection(db,'scheduleEntries'),{...draft,storeId,employeeId:employee?.id??null,role:draft.role||employee?.role||'',createdBy:user.uid,createdAt:serverTimestamp(),updatedAt:serverTimestamp()});setSelectedDate(draft.date);setPeriod('day');setShowAdd(false);setDraft(blankDraft(draft.date));setNotice('Shift added.')}catch(e){setNotice(e instanceof Error?e.message:'Could not add shift.')}finally{setSaving(false)}}
  const remove=async(e:ScheduleEntry)=>{if(!db||!confirm(`Delete ${e.employeeName}'s shift?`))return;try{await deleteDoc(doc(db,'scheduleEntries',e.id));setNotice('Shift deleted.')}catch(err){setNotice(err instanceof Error?err.message:'Could not delete shift.')}}
  // Convert Firestore schedule records into a human-readable operational report.
  // This is deterministic: exports preserve database values and never invent missing details.
  const reportEntries=useMemo(()=>entries
    .filter(e=>e.date>=range.start&&e.date<=range.end)
    .slice()
    .sort((a,b)=>a.date.localeCompare(b.date)||a.startTime.localeCompare(b.startTime)||a.employeeName.localeCompare(b.employeeName)),[entries,range.start,range.end])

  const reportRows=useMemo(()=>reportEntries.map(e=>({
    date:e.date,day:dateFrom(e.date).toLocaleDateString(undefined,{weekday:'long'}),
    employee:e.employeeName||'Unassigned employee',role:e.role||'Not specified',
    start:e.startTime||'—',end:e.endTime||'—',
    breakMinutes:Number(e.breakMinutes||0),paidHours:hours(e),notes:e.notes?.trim()||'—'
  })),[reportEntries])

  const dailySummary=useMemo(()=>dates.map(date=>{
    const rows=reportRows.filter(r=>r.date===date)
    return {date,day:dateFrom(date).toLocaleDateString(undefined,{weekday:'long'}),employees:new Set(rows.map(r=>r.employee)).size,shifts:rows.length,hours:rows.reduce((n,r)=>n+r.paidHours,0)}
  }),[dates,reportRows])

  const exportXlsx=()=>{
    const wb=utils.book_new()
    const title=`${selectedStore?.name??'Store'} — Staff Schedule`
    const details=[
      ['STAFF SCHEDULE'],
      [title],
      [`Franchise: ${selectedStore?.franchise??franchise}`],
      [`Location: ${selectedStore?.name??storeId}`],
      [`Period: ${shortDate(range.start)} – ${shortDate(range.end)}`],
      [`View: ${period==='week'?'Weekly':'Daily'}`],
      [`Total shifts: ${reportRows.length}`,`Total paid hours: ${reportRows.reduce((n,r)=>n+r.paidHours,0).toFixed(2)}`],
      [],
      ['DATE','DAY','EMPLOYEE','POSITION','START','END','BREAK (MIN)','PAID HOURS','NOTES'],
      ...reportRows.map(r=>[r.date,r.day,r.employee,r.role,r.start,r.end,r.breakMinutes,Number(r.paidHours.toFixed(2)),r.notes])
    ]
    const detailSheet=utils.aoa_to_sheet(details)
    detailSheet['!cols']=[{wch:13},{wch:14},{wch:24},{wch:21},{wch:10},{wch:10},{wch:13},{wch:13},{wch:38}]
    detailSheet['!freeze']={xSplit:0,ySplit:9}
    detailSheet['!autofilter']={ref:`A9:I${Math.max(9,details.length)}`}
    detailSheet['!merges']=[{s:{r:0,c:0},e:{r:0,c:8}},{s:{r:1,c:0},e:{r:1,c:8}}]
    for(let r=0;r<details.length;r++)for(let c=0;c<9;c++){
      const cell=detailSheet[utils.encode_cell({r,c})];if(!cell)continue
      const header=r===8,even=r>8&&r%2===0
      cell.s={font:{name:'Aptos',sz:r===0?16:r===1?13:10,bold:r<=1||header||c===2,color:{rgb:header?'FFFFFF':r<=1?'173B63':'26384A'}},
        fill:{patternType:'solid',fgColor:{rgb:header?'173B63':r<=1?'EAF1F8':even?'F5F8FB':'FFFFFF'}},
        alignment:{vertical:'center',horizontal:c>=4&&c<=7?'center':'left',wrapText:true},
        border:{bottom:{style:'thin',color:{rgb:'DCE4EC'}}}}
    }
    detailSheet['!rows']=details.map((_,i)=>({hpt:i===0?28:i===1?24:i===8?25:i>8?30:18}))
    utils.book_append_sheet(wb,detailSheet,'Shift Details')

    const summary=[
      ['DAILY COVERAGE SUMMARY'],
      [title],
      [`${shortDate(range.start)} – ${shortDate(range.end)} · ${selectedStore?.franchise??franchise}`],
      [],
      ['DATE','DAY','EMPLOYEES SCHEDULED','SHIFTS','TOTAL PAID HOURS'],
      ...dailySummary.map(r=>[r.date,r.day,r.employees,r.shifts,Number(r.hours.toFixed(2))]),
      [],
      ['REPORT TOTAL','',new Set(reportRows.map(r=>r.employee)).size,reportRows.length,Number(reportRows.reduce((n,r)=>n+r.paidHours,0).toFixed(2))]
    ]
    const summarySheet=utils.aoa_to_sheet(summary)
    summarySheet['!cols']=[{wch:16},{wch:18},{wch:24},{wch:14},{wch:22}]
    summarySheet['!merges']=[{s:{r:0,c:0},e:{r:0,c:4}},{s:{r:1,c:0},e:{r:1,c:4}}]
    for(let r=0;r<summary.length;r++)for(let c=0;c<5;c++){
      const cell=summarySheet[utils.encode_cell({r,c})];if(!cell)continue
      const header=r===4,even=r>4&&r%2===0
      cell.s={font:{name:'Aptos',sz:r===0?16:10,bold:r===0||r===1||header||r===summary.length-1,color:{rgb:header?'FFFFFF':'26384A'}},fill:{patternType:'solid',fgColor:{rgb:header?'173B63':even?'F5F8FB':'FFFFFF'}},alignment:{vertical:'center',horizontal:c>=2?'center':'left'},border:{bottom:{style:'thin',color:{rgb:'DCE4EC'}}}}
    }
    utils.book_append_sheet(wb,summarySheet,'Daily Summary')
    writeFile(wb,`staff-schedule-${storeId}-${range.start}.xlsx`)
    setExportOpen(false)
  }

  const exportCsv=()=>{
    const rows=[['Date','Day','Employee','Position','Start time','End time','Break (minutes)','Paid hours','Notes'],...reportRows.map(r=>[r.date,r.day,r.employee,r.role,r.start,r.end,r.breakMinutes,r.paidHours.toFixed(2),r.notes])]
    const csv=utils.sheet_to_csv(utils.aoa_to_sheet(rows))
    const blob=new Blob(['\uFEFF',csv],{type:'text/csv;charset=utf-8;'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`staff-schedule-${storeId}-${range.start}.csv`;a.click();URL.revokeObjectURL(url);setExportOpen(false)
  }

  const exportPdf=()=>{
    const pdf=new jsPDF({orientation:'landscape',unit:'pt',format:'a4'})
    const pageW=pdf.internal.pageSize.getWidth(),pageH=pdf.internal.pageSize.getHeight(),margin=36
    const navy=[23,59,99] as const,ink=[38,56,74] as const,muted=[103,119,137] as const,line=[218,227,236] as const
    const right=pageW-margin
    const drawHeader=(continued=false)=>{
      pdf.setFillColor(...navy);pdf.rect(0,0,pageW,12,'F')
      pdf.setTextColor(...navy);pdf.setFont('helvetica','bold');pdf.setFontSize(19);pdf.text(`${selectedStore?.name??'Store'} — Staff Schedule${continued?' (continued)':''}`,margin,42)
      pdf.setTextColor(...muted);pdf.setFont('helvetica','normal');pdf.setFontSize(9)
      pdf.text(`Franchise: ${selectedStore?.franchise??franchise}     Location: ${selectedStore?.name??storeId}`,margin,60)
      pdf.text(`Period: ${shortDate(range.start)} – ${shortDate(range.end)}     View: ${period==='week'?'Weekly':'Daily'}`,margin,74)
      const total=reportRows.reduce((n,r)=>n+r.paidHours,0)
      pdf.setTextColor(...ink);pdf.setFont('helvetica','bold');pdf.setFontSize(9)
      pdf.text(`${reportRows.length} shifts     ${new Set(reportRows.map(r=>r.employee)).size} employees     ${total.toFixed(2)} paid hours`,margin,94)
      return 112
    }
    let y=drawHeader()
    const columns=[
      {label:'EMPLOYEE',width:112,get:(r:any)=>r.employee},{label:'POSITION',width:105,get:(r:any)=>r.role},
      {label:'SHIFT',width:90,get:(r:any)=>`${r.start} – ${r.end}`},{label:'BREAK',width:55,get:(r:any)=>`${r.breakMinutes} min`},
      {label:'PAID HRS',width:62,get:(r:any)=>r.paidHours.toFixed(2)},{label:'NOTES',width:pageW-2*margin-424,get:(r:any)=>r.notes}
    ]
    const drawTableHeader=()=>{let x=margin;pdf.setFont('helvetica','bold');pdf.setFontSize(8);columns.forEach(c=>{pdf.setFillColor(...navy);pdf.setDrawColor(...navy);pdf.rect(x,y,c.width,23,'FD');pdf.setTextColor(255,255,255);pdf.text(c.label,x+6,y+15);x+=c.width});y+=23}
    for(const day of dailySummary){
      const dayRows=reportRows.filter(r=>r.date===day.date)
      if(y+48>pageH-34){pdf.addPage();y=drawHeader(true)}
      pdf.setFillColor(235,241,247);pdf.setDrawColor(...line);pdf.rect(margin,y,pageW-2*margin,25,'FD')
      pdf.setTextColor(...navy);pdf.setFont('helvetica','bold');pdf.setFontSize(10)
      pdf.text(`${day.day}, ${shortDate(day.date)}`,margin+7,y+16)
      pdf.setFont('helvetica','normal');pdf.setFontSize(8);pdf.text(`${dayRows.length} shifts  ·  ${day.hours.toFixed(2)} paid hours`,right-115,y+16)
      y+=25
      drawTableHeader()
      if(!dayRows.length){pdf.setFont('helvetica','italic');pdf.setTextColor(...muted);pdf.setFontSize(8);pdf.text('No shifts scheduled.',margin+7,y+14);y+=23;continue}
      for(const row of dayRows){
        const values=columns.map(c=>String(c.get(row)))
        const wrapped=values.map((v,i)=>pdf.splitTextToSize(v,columns[i].width-10))
        const lines=Math.max(1,...wrapped.map(v=>v.length));const rowH=Math.max(25,lines*10+12)
        if(y+rowH>pageH-30){pdf.addPage();y=drawHeader(true);drawTableHeader()}
        let x=margin
        columns.forEach((c,i)=>{pdf.setFillColor(dayRows.indexOf(row)%2?248:255,dayRows.indexOf(row)%2?250:255,dayRows.indexOf(row)%2?252:255);pdf.setDrawColor(...line);pdf.rect(x,y,c.width,rowH,'FD');pdf.setTextColor(...ink);pdf.setFont('helvetica',i===0?'bold':'normal');pdf.setFontSize(8);pdf.text(wrapped[i],x+5,y+8,{baseline:'top'});x+=c.width})
        y+=rowH
      }
      y+=12
    }
    const pages=pdf.getNumberOfPages();for(let i=1;i<=pages;i++){pdf.setPage(i);pdf.setTextColor(...muted);pdf.setFontSize(8);pdf.text(`Generated ${new Date().toLocaleString()}  ·  Page ${i} of ${pages}`,right,pageH-14,{align:'right'})}
    pdf.save(`staff-schedule-${storeId}-${range.start}.pdf`);setExportOpen(false)
  }
  const exportPng=async()=>{if(!gridRef.current)return;try{const url=await toPng(gridRef.current,{pixelRatio:2,backgroundColor:'#fff'});const a=document.createElement('a');a.href=url;a.download=`schedule-${storeId}.png`;a.click();setExportOpen(false)}catch{setNotice('PNG export failed.')}}
  const moveDate=(n:number)=>setSelectedDate(addDays(selectedDate,n*(period==='week'?7:1)))

  return <div className="workspace"><aside className="sidebar"><div className="workspace-brand"><span className="workspace-mark">N</span><span>Northstar<small>WORKSPACE</small></span></div><div className="side-label">WORKSPACE</div><nav className="side-nav"><a className="side-link active" href="#schedule"><CalendarDays size={17}/> Schedule <span className="nav-current"/></a></nav><div className="sidebar-bottom"><div className="user-chip"><div className="avatar">{(user?.email?.[0]||'U').toUpperCase()}</div><div className="user-meta"><strong>{user?.displayName||'Workspace user'}</strong><span>{user?.email}</span></div></div><button className="sidebar-signout" onClick={()=>auth&&signOut(auth)}><LogOut size={15}/> Sign out</button></div></aside>
  <main className="schedule-main" id="schedule"><header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <strong>Schedule</strong></div><div className="topbar-right"><span className="live-dot"/> Live schedule</div></header><section className="schedule-content"><div className="page-heading"><div><div className="eyebrow">PEOPLE & OPERATIONS</div><h1>Scheduling</h1><p>Plan employee shifts across your locations.</p></div><button className="primary-action" disabled={!storeId} onClick={()=>{setDraft(blankDraft(selectedDate));setShowAdd(true)}}><Plus size={16}/> Add shift</button></div>
  {accessLoading?<div className="access-state"><LoaderCircle className="spin"/> Loading store access…</div>:accessError?<div className="access-state access-error"><Building2/><strong>Store access not configured</strong><span>{accessError}</span></div>:<>
  <div className="rota-toolbar"><div className="rota-selectors"><label>FRANCHISE<select value={franchise} onChange={e=>setFranchise(e.target.value)}>{franchiseOptions.map(f=><option key={f}>{f}</option>)}</select></label><label>LOCATION<select value={storeId} onChange={e=>setStoreId(e.target.value)}>{franchiseStores.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label></div><div className="rota-actions"><div className="period-switch"><button className={period==='day'?'selected':''} onClick={()=>setPeriod('day')}>Day</button><button className={period==='week'?'selected':''} onClick={()=>{setPeriod('week');setSelectedDate(mondayOf(selectedDate))}}>Week</button></div><div className="date-control"><button className="icon-button" onClick={()=>moveDate(-1)}><ChevronLeft size={17}/></button><strong>{period==='week'?`${shortDate(range.start)} – ${shortDate(range.end)}`:shortDate(selectedDate)}</strong><button className="icon-button" onClick={()=>moveDate(1)}><ChevronRight size={17}/></button><button className="today-button" onClick={()=>setSelectedDate(today)}>Today</button></div><div className="export-wrap"><button className="secondary-action" onClick={()=>setExportOpen(v=>!v)}><Download size={14}/> Export <ChevronDown size={13}/></button>{exportOpen&&<div className="export-menu"><button onClick={exportXlsx}><FileSpreadsheet size={14}/> Excel</button><button onClick={exportCsv}><FileText size={14}/> CSV</button><button onClick={exportPdf}><FileText size={14}/> PDF</button><button onClick={exportPng}><FileImage size={14}/> PNG</button></div>}</div></div></div>
  <div className="rota-stats"><span><Users size={15}/>{employeeNames.length} employees</span><span><CalendarDays size={15}/>{entries.length} shifts</span><span><Clock3 size={15}/>{totalHours.toFixed(1)} scheduled hours</span></div>
  {notice&&<div className="notice">{notice}<button onClick={()=>setNotice('')}>×</button></div>}
  <section className={`rota-board ${period==='day'?'time-view-board':''}`} ref={gridRef}>
  {period==='day' ? <div className="time-grid">
    <div className="time-axis-head employee-head"><Search size={15}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search employees…"/></div>
    <div className="time-ruler">{Array.from({length:24},(_,h)=><div className="time-hour" key={h}>{String(h).padStart(2,'0')}:00</div>)}</div>
    {loading?<div className="rota-loading"> <LoaderCircle className="spin"/> Loading schedule…</div>:employeeNames.length===0?<div className="rota-empty">No employees found. Add employee records to the <code>employees</code> collection, then add shifts.</div>:employeeNames.map(name=>{const shifts=entries.filter(e=>e.employeeName===name&&e.date===selectedDate).sort((a,b)=>a.startTime.localeCompare(b.startTime));return <div className="time-row" key={name}>
      <div className="employee-label"><span className="employee-avatar">{name.split(' ').map(x=>x[0]).slice(0,2).join('').toUpperCase()}</span><span><strong>{name}</strong><small>{employees.find(e=>e.name===name)?.role||entries.find(e=>e.employeeName===name)?.role||'Employee'}</small></span></div>
      <div className="time-track" onDoubleClick={()=>{setDraft({...blankDraft(selectedDate),employeeName:name,role:employees.find(e=>e.name===name)?.role||''});setShowAdd(true)}}>
        {Array.from({length:24},(_,h)=><span className="time-slot" key={h} />)}
        {shifts.map((e,i)=>{const toMinutes=(v:string)=>{const [h,m]=v.split(':').map(Number);return h*60+m};const start=toMinutes(e.startTime);let end=toMinutes(e.endTime);if(end<=start)end+=1440;const left=Math.max(0,start)/1440*100;const right=Math.min(1440,end)/1440*100;return <article className="timeline-shift" key={e.id} style={{left:`${left}%`,width:`${Math.max(0.8,right-left)}%`,top:`${7+(i%3)*3}px`}} title={`${e.employeeName}: ${e.startTime}–${e.endTime}`}><button className="shift-delete" title="Delete shift" onClick={()=>void remove(e)}>×</button><strong>{e.role||'Shift'}</strong><span>{e.startTime}–{e.endTime}</span><small>{hours(e).toFixed(1)} hrs</small></article>})}
        <button className="time-track-add" title={`Add ${name}'s shift`} onClick={()=>{setDraft({...blankDraft(selectedDate),employeeName:name,role:employees.find(e=>e.name===name)?.role||''});setShowAdd(true)}}><Plus size={14}/></button>
      </div></div>})}
  </div> : <div className="rota-grid" style={{gridTemplateColumns:`minmax(205px,230px) repeat(${dates.length},minmax(112px,1fr))`}}><div className="rota-head employee-head"><Search size={15}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search employees…"/></div>{dates.map(d=><button className={`rota-head day-head ${d===today?'is-today':''}`} key={d} onClick={()=>{setSelectedDate(d);setPeriod('day')}}><span>{dayLabel(d)}</span><strong>{dateFrom(d).getDate()}</strong></button>)}
  {loading?<div className="rota-loading" style={{gridColumn:`1 / span ${dates.length+1}`}}><LoaderCircle className="spin"/> Loading schedule…</div>:employeeNames.length===0?<div className="rota-empty" style={{gridColumn:`1 / span ${dates.length+1}`}}>No employees found. Add employee records to the <code>employees</code> collection, then add shifts.</div>:employeeNames.map(name=><div className="rota-row-fragment" style={{display:'contents'}} key={name}><div className="employee-label"><span className="employee-avatar">{name.split(' ').map(x=>x[0]).slice(0,2).join('').toUpperCase()}</span><span><strong>{name}</strong><small>{employees.find(e=>e.name===name)?.role||entries.find(e=>e.employeeName===name)?.role||'Employee'}</small></span></div>{dates.map(d=>{const shifts=entries.filter(e=>e.employeeName===name&&e.date===d);return <div className="rota-cell" key={`${name}-${d}`} onDoubleClick={()=>{setDraft({...blankDraft(d),employeeName:name,role:employees.find(e=>e.name===name)?.role||''});setShowAdd(true)}}>{shifts.map(e=><article className="shift-card" key={e.id}><button className="shift-delete" title="Delete shift" onClick={()=>void remove(e)}>×</button><strong>{e.role||'Shift'}</strong><span>{e.startTime}–{e.endTime}</span><small>{hours(e).toFixed(1)} hrs</small></article>)}{!shifts.length&&<button className="cell-add" title={`Add ${name} on ${d}`} onClick={()=>{setDraft({...blankDraft(d),employeeName:name,role:employees.find(e=>e.name===name)?.role||''});setShowAdd(true)}}><Plus size={14}/></button>}</div>})}</div>)}</div>}
  </section>
  <p className="rota-help">Select Day or Week to change the view. Double-click an employee's cell or use + to add a shift. Existing shifts can be removed with ×.</p>
  </>}</section></main>
  {showAdd&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setShowAdd(false)}}><section className="shift-modal"><div className="modal-heading"><div><span className="eyebrow">SCHEDULE ENTRY</span><h2>Add a shift</h2><p>{selectedStore?.name} · {draft.date}</p></div><button className="icon-button" onClick={()=>setShowAdd(false)}>×</button></div><div className="shift-form"><label>Employee<select value={draft.employeeName} onChange={e=>{const emp=employees.find(x=>x.name===e.target.value);setDraft({...draft,employeeName:e.target.value,role:emp?.role||draft.role})}}><option value="">Select employee</option>{employees.map(e=><option key={e.id} value={e.name}>{e.name}</option>)}</select></label><label>Role / position<input value={draft.role} onChange={e=>setDraft({...draft,role:e.target.value})} placeholder="e.g. Shift supervisor"/></label><label>Date<input type="date" value={draft.date} onChange={e=>setDraft({...draft,date:e.target.value})}/></label><div className="form-pair"><label>Start time<input type="time" value={draft.startTime} onChange={e=>setDraft({...draft,startTime:e.target.value})}/></label><label>End time<input type="time" value={draft.endTime} onChange={e=>setDraft({...draft,endTime:e.target.value})}/></label></div><label>Break (minutes)<input type="number" min="0" max="240" value={draft.breakMinutes} onChange={e=>setDraft({...draft,breakMinutes:Number(e.target.value)})}/></label><label>Notes<textarea rows={2} value={draft.notes} onChange={e=>setDraft({...draft,notes:e.target.value})}/></label></div><div className="modal-actions"><button className="secondary-action" onClick={()=>setShowAdd(false)}>Cancel</button><button className="primary-action" disabled={saving||!draft.employeeName} onClick={()=>void addShift()}>{saving?'Saving…':<><Plus size={15}/> Add shift</>}</button></div></section></div>}
  </div>
}
