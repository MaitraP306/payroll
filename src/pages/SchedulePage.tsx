import PayrollLogo from '../components/PayrollLogo'
import { useEffect, useMemo, useRef, useState } from 'react'
import { addDoc, collection, deleteDoc, doc, getDoc, getDocs, onSnapshot, query, serverTimestamp, where, writeBatch } from 'firebase/firestore'
// @ts-ignore - installed from package.json during npm install
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
// @ts-ignore - Vite URL import for the matching PDF.js worker
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url'
// @ts-ignore - installed from package.json during npm install
import { createWorker } from 'tesseract.js'
import { signOut } from 'firebase/auth'
import { Link } from 'react-router-dom'
import { Building2, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clock3, Download, FileImage, FileSpreadsheet, FileText, LoaderCircle, LogOut, Plus, Search, Users, Sparkles, UploadCloud, Calculator } from 'lucide-react'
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
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
type ImportedShift = { date:string; employeeName:string; role:string; startTime:string; endTime:string; breakMinutes:number; notes:string; confidence?:number; warnings?:string[] }

export default function SchedulePage() {
  const {user}=useAuth()
  const [stores,setStores]=useState<StoreOption[]>([]); const [storeId,setStoreId]=useState(''); const [franchise,setFranchise]=useState('')
  const [employees,setEmployees]=useState<EmployeeOption[]>([]); const [entries,setEntries]=useState<ScheduleEntry[]>([])
  const [operationalHours,setOperationalHours]=useState({openTime:'06:00',closeTime:'22:00'})
  const [accessLoading,setAccessLoading]=useState(true); const [accessError,setAccessError]=useState(''); const [loading,setLoading]=useState(false)
  const [selectedDate,setSelectedDate]=useState(today); const [period,setPeriod]=useState<'day'|'week'>('week')
  const [notice,setNotice]=useState(''); const [search,setSearch]=useState(''); const [showAdd,setShowAdd]=useState(false); const [saving,setSaving]=useState(false)
  const [draft,setDraft]=useState<ScheduleDraft>(blankDraft(today)); const [exportOpen,setExportOpen]=useState(false); const gridRef=useRef<HTMLDivElement>(null)
  const [aiOpen,setAiOpen]=useState(false); const [aiBusy,setAiBusy]=useState(false); const [aiProgress,setAiProgress]=useState(''); const [aiError,setAiError]=useState(''); const [aiFileName,setAiFileName]=useState(''); const [aiShifts,setAiShifts]=useState<ImportedShift[]>([])

  useEffect(()=>{ let live=true; const load=async()=>{ if(!db||!user?.uid){setAccessLoading(false);setAccessError(user?.uid?firebaseSetupMessage:'Your Firebase account is not available.');return} setAccessLoading(true);setAccessError(''); try { const a=await getDoc(doc(db,'storeAccess',user.uid)); if(!live)return; const ids=a.data()?.storeIds; if(!a.exists()||!Array.isArray(ids)){setStores([]);setAccessError('No stores are assigned to your account.');return} const snaps=await Promise.all([...new Set<string>(ids)].map(id=>getDoc(doc(db!,'stores',id)))); if(!live)return; const found:StoreOption[]=[]; snaps.forEach(s=>{const d=s.data();if(s.exists()&&d?.active!==false&&typeof d?.name==='string')found.push({id:s.id,name:d.name,franchise:typeof d.franchise==='string'?d.franchise:'Other'})}); setStores(found); setFranchise(f=>found.some(s=>s.franchise===f)?f:(found[0]?.franchise??'')); setStoreId(id=>found.some(s=>s.id===id)?id:(found[0]?.id??'')); if(!found.length)setAccessError('No active stores are assigned to your account.')}catch(e){if(live)setAccessError(e instanceof Error?e.message:'Could not load store access.')}finally{if(live)setAccessLoading(false)}};void load();return()=>{live=false}},[user?.uid])

  const franchiseOptions=useMemo(()=>[...new Set(stores.map(s=>s.franchise))].sort(),[stores])
  const franchiseStores=useMemo(()=>stores.filter(s=>s.franchise===franchise),[stores,franchise])
  useEffect(()=>{if(franchiseStores.length&&!franchiseStores.some(s=>s.id===storeId))setStoreId(franchiseStores[0].id)},[franchise,franchiseStores,storeId])
  useEffect(()=>{if(!db||!storeId){setEmployees([]);return} let live=true; const load=async()=>{try{const snap=await getDocs(query(collection(db!,'employees'),where('storeId','==',storeId),where('active','==',true)));if(live)setEmployees(snap.docs.map(d=>({id:d.id,...d.data()} as EmployeeOption)).sort((a,b)=>a.name.localeCompare(b.name)))}catch(e){if(live)setNotice(e instanceof Error?e.message:'Could not load employees.')}};void load();return()=>{live=false}},[storeId])
  useEffect(()=>{if(!db||!storeId){setOperationalHours({openTime:'06:00',closeTime:'22:00'});return}let live=true;getDoc(doc(db,'storeSettings',storeId)).then(s=>{if(!live)return;const d=s.data();setOperationalHours({openTime:typeof d?.openTime==='string'?d.openTime:'06:00',closeTime:typeof d?.closeTime==='string'?d.closeTime:'22:00'})}).catch(e=>{if(live)setNotice(e instanceof Error?e.message:'Could not load operational hours.')});return()=>{live=false}},[storeId])
  const range=useMemo(()=>{const start=period==='week'?mondayOf(selectedDate):selectedDate;return{start,end:period==='week'?addDays(start,6):start}},[period,selectedDate])
  const dates=useMemo(()=>Array.from({length:period==='week'?7:1},(_,i)=>addDays(range.start,i)),[period,range.start])
  useEffect(()=>{if(!db||!storeId){setEntries([]);return}setLoading(true);const q=query(collection(db,'scheduleEntries'),where('storeId','==',storeId),where('date','>=',range.start),where('date','<=',range.end));return onSnapshot(q,s=>{setEntries(s.docs.map(d=>({id:d.id,...d.data()} as ScheduleEntry)).sort((a,b)=>a.startTime.localeCompare(b.startTime)));setLoading(false)},e=>{setNotice(e.message);setLoading(false)})},[storeId,range.start,range.end])
  const employeeNames=useMemo(()=>[...new Set([...employees.map(e=>e.name),...entries.map(e=>e.employeeName)])].filter(n=>n.toLowerCase().includes(search.toLowerCase())).sort((a,b)=>a.localeCompare(b)),[employees,entries,search])
  const selectedStore=stores.find(s=>s.id===storeId)
  const totalHours=entries.reduce((n,e)=>n+hours(e),0)
  const toMinutes=(value:string)=>{const [h,m]=value.split(':').map(Number);return h*60+(m||0)}
  const timelineStart=toMinutes(operationalHours.openTime)
  let timelineEnd=toMinutes(operationalHours.closeTime)
  if(timelineEnd<=timelineStart)timelineEnd+=1440
  const timelineDuration=timelineEnd-timelineStart
  const timelineSlots=Math.max(1,Math.ceil(timelineDuration/60))
  const timelineLabels=Array.from({length:timelineSlots},(_,i)=>{const minute=(timelineStart+i*60)%1440;return `${String(Math.floor(minute/60)).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`})

  const addShift=async()=>{if(!db||!user||!storeId)return;if(!draft.employeeName){setNotice('Select an employee.');return}const employee=employees.find(e=>e.name===draft.employeeName);setSaving(true);try{await addDoc(collection(db,'scheduleEntries'),{...draft,storeId,employeeId:employee?.id??null,role:draft.role||employee?.role||'',createdBy:user.uid,createdAt:serverTimestamp(),updatedAt:serverTimestamp()});setSelectedDate(draft.date);setPeriod('day');setShowAdd(false);setDraft(blankDraft(draft.date));setNotice('Shift added.')}catch(e){setNotice(e instanceof Error?e.message:'Could not add shift.')}finally{setSaving(false)}}
  const remove=async(e:ScheduleEntry)=>{if(!db||!confirm(`Delete ${e.employeeName}'s shift?`))return;try{await deleteDoc(doc(db,'scheduleEntries',e.id));setNotice('Shift deleted.')}catch(err){setNotice(err instanceof Error?err.message:'Could not delete shift.')}}
  const extractPdfText = async (file:File) => {
    const data = new Uint8Array(await file.arrayBuffer())
    const pdf = await pdfjsLib.getDocument({data}).promise
    const pages:string[]=[]
    let ocrWorker:Awaited<ReturnType<typeof createWorker>>|null=null
    try {
      for(let pageNo=1;pageNo<=pdf.numPages;pageNo++){
        setAiProgress(`Reading PDF page ${pageNo} of ${pdf.numPages}…`)
        const page=await pdf.getPage(pageNo)
        const content=await page.getTextContent()
        // Preserve the PDF's visual table structure. Each text item is tagged with
        // its approximate x/y position, then grouped into visual rows from top to bottom.
        const positioned=content.items
          .filter((item:any)=>typeof item.str==='string'&&item.str.trim())
          .map((item:any)=>({text:item.str.trim(),x:Number(item.transform?.[4]??0),y:Number(item.transform?.[5]??0)}))
          .sort((a:any,b:any)=>b.y-a.y||a.x-b.x)
        const rows:{y:number;items:{text:string;x:number}[]}[]=[]
        for(const item of positioned){
          let row=rows.find(r=>Math.abs(r.y-item.y)<=3)
          if(!row){row={y:item.y,items:[]};rows.push(row)}
          row.items.push({text:item.text,x:item.x})
        }
        const nativeText=rows
          .sort((a,b)=>b.y-a.y)
          .map(row=>row.items.sort((a,b)=>a.x-b.x).map(item=>`[x=${Math.round(item.x)}] ${item.text}`).join(' | '))
          .join('\n')
          .trim()
        if(nativeText.length>35){pages.push(`PAGE ${pageNo} (layout-preserved; x positions are approximate)\n${nativeText}`);continue}
        // Scanned/image-only page: render it and run OCR in the browser.
        if(!ocrWorker){setAiProgress('Preparing OCR engine…');ocrWorker=await createWorker('eng')}
        const viewport=page.getViewport({scale:2})
        const canvas=document.createElement('canvas')
        canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height)
        const context=canvas.getContext('2d')
        if(!context)throw new Error('Could not create a canvas for PDF OCR.')
        await page.render({canvasContext:context,canvas,viewport} as any).promise
        setAiProgress(`Running OCR on scanned page ${pageNo} of ${pdf.numPages}…`)
        const result=await ocrWorker.recognize(canvas)
        pages.push(`PAGE ${pageNo} (OCR)\n${result.data.text}`)
        canvas.width=0;canvas.height=0
      }
    } finally { if(ocrWorker)await ocrWorker.terminate() }
    return pages.join('\n\n')
  }

  const parseAiSchedule = async (file:File) => {
    if(!db||!user||!storeId)throw new Error('Select a store and sign in before importing.')
    setAiBusy(true);setAiError('');setAiShifts([]);setAiFileName(file.name)
    try {
      let extracted=''
      const ext=file.name.toLowerCase().split('.').pop()
      if(ext==='pdf') extracted=await extractPdfText(file)
      else if(ext==='xlsx'||ext==='xls'||ext==='csv'){
        setAiProgress('Reading spreadsheet…')
        const {read,utils}=await import('xlsx')
        const workbook=read(await file.arrayBuffer(),{type:'array',cellDates:true})
        extracted=workbook.SheetNames.map(name=>`SHEET: ${name}\n${utils.sheet_to_csv(workbook.Sheets[name],{blankrows:false})}`).join('\n\n')
      } else throw new Error('Choose a PDF, XLSX, XLS, or CSV file.')
      if(!extracted.trim())throw new Error('No readable text was found. The PDF may be blank or too difficult to OCR.')
      if(extracted.length>120000)throw new Error(`Extracted content is too large (${extracted.length} characters). Split the document into smaller files.`)
      setAiProgress('AI is identifying employees and shifts…')
      const apiBase=(import.meta.env.VITE_AI_API_URL as string|undefined)?.replace(/\/$/,'')
      if(!apiBase)throw new Error('AI backend is not configured. Set VITE_AI_API_URL in your .env.local file.')
      const idToken=await user.getIdToken()
      const response=await fetch(`${apiBase}/api/parse-schedule`,{
        method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${idToken}`},
        body:JSON.stringify({storeId,content:extracted,fileName:file.name,referenceDate:selectedDate})
      })
      const payload=await response.json().catch(()=>({})) as {shifts?:ImportedShift[];error?:string}
      if(!response.ok)throw new Error(payload.error||`AI backend returned HTTP ${response.status}.`)
      const data=payload
      if(!Array.isArray(data.shifts)||!data.shifts.length)throw new Error('The AI did not find any shifts in this file.')
      setAiShifts(data.shifts);setAiProgress(`Found ${data.shifts.length} shifts. Review and import below.`)
    } catch(e) {setAiError(e instanceof Error?e.message:'Could not parse this file.');setAiProgress('')}
    finally{setAiBusy(false)}
  }

  const importAiShifts = async () => {
    if(!db||!user||!storeId||!aiShifts.length)return
    if(aiShifts.length>400){setAiError('This import exceeds the 400-shift limit. Split the schedule into smaller files.');return}
    const cleanName=(v:string)=>v.trim().replace(/\s+/g,' ').toLocaleLowerCase()
    const existing=new Map(employees.map(e=>[cleanName(e.name),e]))
    const missing=[...new Map(aiShifts.filter(s=>!existing.has(cleanName(s.employeeName))).map(s=>[cleanName(s.employeeName),s])).values()]
    if(aiShifts.length+missing.length>500){setAiError('This import would exceed Firestore’s 500-write batch limit. Split the schedule into smaller files.');return}
    if(aiShifts.some(s=>!s.employeeName?.trim())){setAiError('At least one shift has no employee name. Correct the source file and retry.');return}
    const validDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(`${v}T12:00:00`))
    const validTime=(v:string)=>/^([01]\d|2[0-3]):[0-5]\d$/.test(v)
    const invalid=aiShifts.find(s=>!validDate(s.date)||!validTime(s.startTime)||!validTime(s.endTime)||!Number.isFinite(Number(s.breakMinutes))||Number(s.breakMinutes)<0||Number(s.breakMinutes)>240)
    if(invalid){setAiError(`Invalid date, time, or break for ${invalid.employeeName}. Correct the source and import again.`);return}
    setAiBusy(true);setAiError('');setAiProgress('Creating missing employees and importing shifts…')
    try{
      const batch=writeBatch(db)
      const employeeIds=new Map<string,string>()
      existing.forEach((emp,key)=>employeeIds.set(key,emp.id))
      for(const shift of missing){
        const employeeRef=doc(collection(db,'employees'))
        employeeIds.set(cleanName(shift.employeeName),employeeRef.id)
        batch.set(employeeRef,{name:shift.employeeName.trim().replace(/\s+/g,' '),role:shift.role||'Employee',storeId,active:true,createdBy:user.uid,createdAt:serverTimestamp(),updatedAt:serverTimestamp()})
      }
      for(const shift of aiShifts){
        const employeeId=employeeIds.get(cleanName(shift.employeeName))
        const employee=employees.find(e=>e.id===employeeId)
        const ref=doc(collection(db,'scheduleEntries'))
        batch.set(ref,{storeId,date:shift.date,employeeName:shift.employeeName.trim().replace(/\s+/g,' '),employeeId:employeeId??null,role:shift.role||employee?.role||'Employee',startTime:shift.startTime,endTime:shift.endTime,breakMinutes:Number(shift.breakMinutes)||0,notes:shift.notes||'',createdBy:user.uid,createdAt:serverTimestamp(),updatedAt:serverTimestamp()})
      }
      await batch.commit()
      setAiProgress(`Imported ${aiShifts.length} shifts and created ${missing.length} employee record${missing.length===1?'':'s'}.`)
      setNotice(`AI import complete: ${aiShifts.length} shifts; ${missing.length} new employees created.`)
      setAiShifts([]);setSelectedDate(aiShifts[0].date);setPeriod('week')
      // Refresh employee list after the batch commit.
      const snap=await getDocs(query(collection(db,'employees'),where('storeId','==',storeId),where('active','==',true)))
      setEmployees(snap.docs.map(d=>({id:d.id,...d.data()} as EmployeeOption)).sort((a,b)=>a.name.localeCompare(b.name)))
    }catch(e){setAiError(e instanceof Error?e.message:'Import failed. No changes may have been saved; check Firestore before retrying.')}finally{setAiBusy(false)}
  }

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
  // Keep the rota itself, but omit controls that are useful on-screen and
  // redundant in a static export (employee search, delete buttons, and add buttons).
  // The same filter is used by PNG and visual PDF so both exports stay consistent.
  const includeInScheduleExport=(node: HTMLElement): boolean => {
    if (node.matches('.shift-delete, .cell-add, .time-track-add')) return false
    if (node.matches('.employee-head input, .employee-head svg')) return false
    return true
  }

  const captureSchedulePng=()=>{
    if(!gridRef.current) throw new Error('Schedule board is not available.')
    return toPng(gridRef.current,{
      pixelRatio:2,
      backgroundColor:'#fff',
      filter:(node)=>node instanceof Element ? includeInScheduleExport(node as HTMLElement) : true
    })
  }

  // Export the cleaned schedule board as a full-page PDF image.
  // The existing PDF report remains available separately as a data-oriented report.
  const exportPdfVisual=async()=>{
    if(!gridRef.current)return
    try{
      const dataUrl=await captureSchedulePng()
      const image=new Image()
      image.src=dataUrl
      await image.decode()
      const width=image.naturalWidth*0.75
      const height=image.naturalHeight*0.75
      const pdf=new jsPDF({orientation:width>height?'landscape':'portrait',unit:'pt',format:[width,height],compress:true})
      pdf.addImage(dataUrl,'PNG',0,0,width,height,undefined,'FAST')
      pdf.save(`schedule-visual-${storeId}-${selectedDate}.pdf`)
      setExportOpen(false)
    }catch(error){
      console.error('Visual PDF export failed:',error)
      setNotice('Visual PDF export failed. Please try PNG export or check the browser console.')
    }
  }

  const exportPng=async()=>{if(!gridRef.current)return;try{const url=await captureSchedulePng();const a=document.createElement('a');a.href=url;a.download=`schedule-${storeId}.png`;a.click();setExportOpen(false)}catch{setNotice('PNG export failed.')}}
  const moveDate=(n:number)=>setSelectedDate(addDays(selectedDate,n*(period==='week'?7:1)))

  return <div className="workspace"><aside className="sidebar"><div className="workspace-brand"><PayrollLogo /><span className="workspace-brand-caption">WORKSPACE</span></div><div className="side-label">WORKSPACE</div><nav className="side-nav"><a className="side-link active" href="#schedule"><CalendarDays size={17}/> Schedule <span className="nav-current"/></a><Link className="side-link" to="/payroll-hours"><Calculator size={17}/> Payroll Hours</Link><Link className="side-link" to="/settings"><Clock3 size={17}/> Settings</Link></nav><div className="sidebar-bottom"><div className="user-chip"><div className="avatar">{(user?.email?.[0]||'U').toUpperCase()}</div><div className="user-meta"><strong>{user?.displayName||'Workspace user'}</strong><span>{user?.email}</span></div></div><button className="sidebar-signout" onClick={()=>auth&&signOut(auth)}><LogOut size={15}/> Sign out</button></div></aside>
  <main className="schedule-main" id="schedule"><header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <strong>Schedule</strong></div><div className="topbar-right"><span className="live-dot"/> Live schedule</div></header><section className="schedule-content"><div className="page-heading"><div><div className="eyebrow">PEOPLE & OPERATIONS</div><h1>Scheduling</h1><p>Plan employee shifts across your locations.</p></div><div className="heading-actions"><button className="secondary-action" disabled={!storeId} onClick={()=>{setAiOpen(true);setAiError('');setAiProgress('')}}><Sparkles size={15}/> AI import</button><button className="primary-action" disabled={!storeId} onClick={()=>{setDraft(blankDraft(selectedDate));setShowAdd(true)}}><Plus size={16}/> Add shift</button></div></div>
  {accessLoading?<div className="access-state"><LoaderCircle className="spin"/> Loading store access…</div>:accessError?<div className="access-state access-error"><Building2/><strong>Store access not configured</strong><span>{accessError}</span></div>:<>
  <div className="rota-toolbar"><div className="rota-selectors"><label>FRANCHISE<select value={franchise} onChange={e=>setFranchise(e.target.value)}>{franchiseOptions.map(f=><option key={f}>{f}</option>)}</select></label><label>LOCATION<select value={storeId} onChange={e=>setStoreId(e.target.value)}>{franchiseStores.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label></div><div className="rota-actions"><div className="period-switch"><button className={period==='day'?'selected':''} onClick={()=>setPeriod('day')}>Day</button><button className={period==='week'?'selected':''} onClick={()=>{setPeriod('week');setSelectedDate(mondayOf(selectedDate))}}>Week</button></div><div className="date-control"><button className="icon-button" onClick={()=>moveDate(-1)}><ChevronLeft size={17}/></button><strong>{period==='week'?`${shortDate(range.start)} – ${shortDate(range.end)}`:shortDate(selectedDate)}</strong><button className="icon-button" onClick={()=>moveDate(1)}><ChevronRight size={17}/></button><button className="today-button" onClick={()=>setSelectedDate(today)}>Today</button></div><div className="export-wrap"><button className="secondary-action" onClick={()=>setExportOpen(v=>!v)}><Download size={14}/> Export <ChevronDown size={13}/></button>{exportOpen&&<div className="export-menu"><button onClick={exportXlsx}><FileSpreadsheet size={14}/> Excel</button><button onClick={exportCsv}><FileText size={14}/> CSV</button><button onClick={exportPdf}><FileText size={14}/> PDF report</button><button onClick={()=>void exportPdfVisual()}><FileImage size={14}/> PDF (same as PNG)</button><button onClick={exportPng}><FileImage size={14}/> PNG</button></div>}</div></div></div>
  <div className="rota-stats"><span><Users size={15}/>{employeeNames.length} employees</span><span><CalendarDays size={15}/>{entries.length} shifts</span><span><Clock3 size={15}/>{totalHours.toFixed(1)} scheduled hours</span></div>
  {notice&&<div className="notice">{notice}<button onClick={()=>setNotice('')}>×</button></div>}
  <section className={`rota-board ${period==='day'?'time-view-board':''}`} ref={gridRef}>
  {period==='day' ? <div className="time-grid" style={{gridTemplateColumns:`var(--employee-col) minmax(${timelineSlots*76}px,1fr)`}}>
    <div className="time-axis-head employee-head"><Search size={15}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search employees…"/></div>
    <div className="time-ruler" style={{gridTemplateColumns:`repeat(${timelineSlots},minmax(var(--hour-width),1fr))`}}>{timelineLabels.map((label,i)=><div className="time-hour" key={`${label}-${i}`}>{label}</div>)}</div>
    {loading?<div className="rota-loading"> <LoaderCircle className="spin"/> Loading schedule…</div>:employeeNames.length===0?<div className="rota-empty">No employees found. Add employee records to the <code>employees</code> collection, then add shifts.</div>:employeeNames.map(name=>{const shifts=entries.filter(e=>e.employeeName===name&&e.date===selectedDate).sort((a,b)=>a.startTime.localeCompare(b.startTime));return <div className="time-row" key={name}>
      <div className="employee-label"><span className="employee-avatar">{name.split(' ').map(x=>x[0]).slice(0,2).join('').toUpperCase()}</span><span><strong>{name}</strong><small>{employees.find(e=>e.name===name)?.role||entries.find(e=>e.employeeName===name)?.role||'Employee'}</small></span></div>
      <div className="time-track" style={{gridTemplateColumns:`repeat(${timelineSlots},minmax(var(--hour-width),1fr))`}} onDoubleClick={()=>{setDraft({...blankDraft(selectedDate),employeeName:name,role:employees.find(e=>e.name===name)?.role||''});setShowAdd(true)}}>
        {timelineLabels.map((label,i)=><span className="time-slot" key={`${label}-${i}`} />)}
        {shifts.map((e,i)=>{const start=toMinutes(e.startTime);let end=toMinutes(e.endTime);if(end<=start)end+=1440;const clippedStart=Math.max(timelineStart,start);const clippedEnd=Math.min(timelineEnd,end);if(clippedEnd<=clippedStart)return null;const left=(clippedStart-timelineStart)/timelineDuration*100;const right=(clippedEnd-timelineStart)/timelineDuration*100;return <article className="timeline-shift" key={e.id} style={{left:`${left}%`,width:`${Math.max(0.8,right-left)}%`,top:`${7+(i%3)*3}px`}} title={`${e.employeeName}: ${e.startTime}–${e.endTime}`}><button className="shift-delete" title="Delete shift" onClick={()=>void remove(e)}>×</button><strong>{e.role||'Shift'}</strong><span>{e.startTime}–{e.endTime}</span><small>{hours(e).toFixed(1)} hrs</small></article>})}
        <button className="time-track-add" title={`Add ${name}'s shift`} onClick={()=>{setDraft({...blankDraft(selectedDate),employeeName:name,role:employees.find(e=>e.name===name)?.role||''});setShowAdd(true)}}><Plus size={14}/></button>
      </div></div>})}
  </div> : <div className="rota-grid" style={{gridTemplateColumns:`minmax(205px,230px) repeat(${dates.length},minmax(112px,1fr))`}}><div className="rota-head employee-head"><Search size={15}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search employees…"/></div>{dates.map(d=><button className={`rota-head day-head ${d===today?'is-today':''}`} key={d} onClick={()=>{setSelectedDate(d);setPeriod('day')}}><span>{dayLabel(d)}</span><strong>{dateFrom(d).getDate()}</strong></button>)}
  {loading?<div className="rota-loading" style={{gridColumn:`1 / span ${dates.length+1}`}}><LoaderCircle className="spin"/> Loading schedule…</div>:employeeNames.length===0?<div className="rota-empty" style={{gridColumn:`1 / span ${dates.length+1}`}}>No employees found. Add employee records to the <code>employees</code> collection, then add shifts.</div>:employeeNames.map(name=><div className="rota-row-fragment" style={{display:'contents'}} key={name}><div className="employee-label"><span className="employee-avatar">{name.split(' ').map(x=>x[0]).slice(0,2).join('').toUpperCase()}</span><span><strong>{name}</strong><small>{employees.find(e=>e.name===name)?.role||entries.find(e=>e.employeeName===name)?.role||'Employee'}</small></span></div>{dates.map(d=>{const shifts=entries.filter(e=>e.employeeName===name&&e.date===d);return <div className="rota-cell" key={`${name}-${d}`} onDoubleClick={()=>{setDraft({...blankDraft(d),employeeName:name,role:employees.find(e=>e.name===name)?.role||''});setShowAdd(true)}}>{shifts.map(e=><article className="shift-card" key={e.id}><button className="shift-delete" title="Delete shift" onClick={()=>void remove(e)}>×</button><strong>{e.role||'Shift'}</strong><span>{e.startTime}–{e.endTime}</span><small>{hours(e).toFixed(1)} hrs</small></article>)}{!shifts.length&&<button className="cell-add" title={`Add ${name} on ${d}`} onClick={()=>{setDraft({...blankDraft(d),employeeName:name,role:employees.find(e=>e.name===name)?.role||''});setShowAdd(true)}}><Plus size={14}/></button>}</div>})}</div>)}</div>}
  </section>
  <p className="rota-help">Select Day or Week to change the view. Double-click an employee's cell or use + to add a shift. Existing shifts can be removed with ×.</p>
  </>}</section></main>
  {showAdd&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setShowAdd(false)}}><section className="shift-modal"><div className="modal-heading"><div><span className="eyebrow">SCHEDULE ENTRY</span><h2>Add a shift</h2><p>{selectedStore?.name} · {draft.date}</p></div><button className="icon-button" onClick={()=>setShowAdd(false)}>×</button></div><div className="shift-form"><label>Employee<select value={draft.employeeName} onChange={e=>{const emp=employees.find(x=>x.name===e.target.value);setDraft({...draft,employeeName:e.target.value,role:emp?.role||draft.role})}}><option value="">Select employee</option>{employees.map(e=><option key={e.id} value={e.name}>{e.name}</option>)}</select></label><label>Role / position<input value={draft.role} onChange={e=>setDraft({...draft,role:e.target.value})} placeholder="e.g. Shift supervisor"/></label><label>Date<input type="date" value={draft.date} onChange={e=>setDraft({...draft,date:e.target.value})}/></label><div className="form-pair"><label>Start time<input type="time" value={draft.startTime} onChange={e=>setDraft({...draft,startTime:e.target.value})}/></label><label>End time<input type="time" value={draft.endTime} onChange={e=>setDraft({...draft,endTime:e.target.value})}/></label></div><label>Break (minutes)<input type="number" min="0" max="240" value={draft.breakMinutes} onChange={e=>setDraft({...draft,breakMinutes:Number(e.target.value)})}/></label><label>Notes<textarea rows={2} value={draft.notes} onChange={e=>setDraft({...draft,notes:e.target.value})}/></label></div><div className="modal-actions"><button className="secondary-action" onClick={()=>setShowAdd(false)}>Cancel</button><button className="primary-action" disabled={saving||!draft.employeeName} onClick={()=>void addShift()}>{saving?'Saving…':<><Plus size={15}/> Add shift</>}</button></div></section></div>}
  {aiOpen&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget&&!aiBusy)setAiOpen(false)}}><section className="shift-modal ai-import-modal"><div className="modal-heading"><div><span className="eyebrow">AI-ASSISTED SCHEDULING</span><h2>Import schedule</h2><p>{selectedStore?.name} · PDF, Excel or CSV</p></div><button className="icon-button" disabled={aiBusy} onClick={()=>setAiOpen(false)}>×</button></div><div className="ai-upload"><UploadCloud size={24}/><strong>Choose a schedule file</strong><span>Text PDFs and scanned PDFs are supported. Scanned pages are processed with OCR.</span><input type="file" accept=".pdf,.xlsx,.xls,.csv,application/pdf" disabled={aiBusy} onChange={e=>{const file=e.target.files?.[0];if(file)void parseAiSchedule(file);e.currentTarget.value=''}}/></div>{aiFileName&&<div className="ai-file-name"><FileText size={14}/>{aiFileName}</div>}{aiBusy&&<div className="ai-progress"><LoaderCircle className="spin"/>{aiProgress||'Working…'}</div>}{!aiBusy&&aiProgress&&<p className="ai-progress-text">{aiProgress}</p>}{aiError&&<div className="ai-error">{aiError}</div>}{aiShifts.length>0&&<><div className="ai-review-heading"><strong>{aiShifts.length} shifts detected</strong><span>{new Set(aiShifts.map(s=>s.employeeName.trim().toLowerCase())).size} employees · missing employees will be created automatically</span></div><div className="ai-table-wrap"><table className="ai-table"><thead><tr><th>Date</th><th>Employee</th><th>Role</th><th>Start</th><th>End</th><th>Break</th></tr></thead><tbody>{aiShifts.map((s,i)=><tr key={`${s.date}-${s.employeeName}-${i}`}><td>{s.date}</td><td>{s.employeeName}{!employees.some(e=>e.name.trim().toLowerCase()===s.employeeName.trim().toLowerCase())&&<small className="new-employee-tag">New employee</small>}</td><td>{s.role||'Employee'}</td><td>{s.startTime}</td><td>{s.endTime}</td><td>{s.breakMinutes}m</td></tr>)}</tbody></table></div><p className="ai-note">Review the detected shifts before importing. New employee records will be created in this location with the detected role and active status.</p></>}<div className="modal-actions"><button className="secondary-action" disabled={aiBusy} onClick={()=>{setAiOpen(false);setAiShifts([]);setAiError('');setAiProgress('')}}>Close</button>{aiShifts.length>0&&<button className="primary-action" disabled={aiBusy} onClick={()=>void importAiShifts()}>{aiBusy?'Importing…':<>Import {aiShifts.length} shifts</>}</button>}</div></section></div>}
  </div>
}
