// Compact rendering only; full details remain in summary.json.
const clean=s=>String(s??'').replace(/\x1b\[[0-9;]*m/g,'').replace(/\s+/g,' ').trim();
const short=(s,n)=>{s=clean(s);return s.length>n?s.slice(0,n-1)+'…':s;};
export function formatSummary({verdict,counts,records,steps},report){
  const fail=records.filter(r=>r.status==='fail'), open=records.filter(r=>r.status==='not_checked');
  const loc=r=>r.location?.replace(/^output\/tool-reports\/run-[^/]+\//,'')||'';
  const lines=[`${verdict}: ${counts.pass} pass, ${counts.fail} fail, ${counts.not_checked} not_checked; ${steps.length} commands`];
  for(const r of fail.slice(0,7)){
    const pos=/\b(?:first near|near) (-?\d+(?:\.\d+)?, -?\d+(?:\.\d+)?, -?\d+(?:\.\d+)?)/.exec(r.detail)?.[1];
    const reason=short(r.detail,95);
    lines.push(`FAIL: ${short(r.name,100)}${pos?' @ '+pos:''} — ${reason}${loc(r)?' ['+short(loc(r),90)+']':''}`);
  }
  if(fail.length>7)lines.push(`FAIL: ${fail.length-7} more; see full summary`);
  if(open.length){
    const names=open.slice(0,6).map(r=>short(r.name,65)+(r.detail.startsWith('accepted, not passed:')?' (accepted)':r.detail?' ('+short(r.detail,75)+')':''));
    lines.push('NOT CHECKED: '+names.join('; ')+(open.length>6?`; +${open.length-6} more`:''));
  }
  lines.push('Full results: '+report);
  return lines.join('\n')+'\n';
}
