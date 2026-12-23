export type StoreOption = { id: string; name: string; franchise: string }
export type EmployeeOption = { id: string; name: string; role: string; storeId: string }
export type ScheduleEntry = {
  id: string; storeId: string; date: string; employeeName: string; employeeId?: string; role: string
  startTime: string; endTime: string; breakMinutes: number; notes: string; createdBy: string
}
export type ScheduleDraft = Omit<ScheduleEntry, 'id' | 'storeId' | 'createdBy'>