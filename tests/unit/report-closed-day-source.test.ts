import { expect,it } from 'vitest';
import { linkSourceClosedDay, sourceClosedDay } from '@/features/reporting/reportSourceLinks';
import { projectReportColumns } from '@/features/reporting/reportColumnLayout';
const branch='00000000-0000-4000-8000-000000009002';
it('links only valid closed days without adding exported fields',()=>{
  const row=linkSourceClosedDay({'Business Date':'2026-12-20','Day Status':'Closed'},branch,'2026-12-20','closed','authorized-scope',1);
  expect(sourceClosedDay(row)).toEqual({branchId:branch,day:'2026-12-20',scope:'authorized-scope',request:1});
  expect(Object.keys(row)).toEqual(['Business Date','Day Status']);
  expect(projectReportColumns([row],Object.keys(row))).toEqual([{'Business Date':'2026-12-20','Day Status':'Closed'}]);
  expect(JSON.stringify(row)).not.toContain(branch);
  expect(sourceClosedDay(linkSourceClosedDay({},branch,'2026-12-21','open','scope',1))).toBeNull();
  expect(sourceClosedDay(linkSourceClosedDay({},branch,'2026-02-30','closed','scope',1))).toBeNull();
  expect(sourceClosedDay(linkSourceClosedDay({},'unknown','2026-12-20','closed','scope',1))).toBeNull();
});
