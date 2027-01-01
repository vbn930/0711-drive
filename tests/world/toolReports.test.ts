import {describe,it,expect} from 'vitest';
// @ts-expect-error plain Node ESM
import {parseGpuArgs,tally,metricSummary} from '../../scripts/tool-gpu.mjs';
// @ts-expect-error plain Node ESM
import {formatSummary} from '../../scripts/tool-report.mjs';
describe('review tools preserve failure evidence',()=>{
  it('only accepts same-repository branch names and bounded runs',()=>{
    expect(parseGpuArgs(['dot/tools','--base','v0.4-integration-review','--runs','5']).runs).toBe(5);
    for(const args of [['https://github.com/x/y'],['../main'],['refs/heads/main'],['a','--runs','0'],['a','--base','--evil'],['a','--runs','5','--runs','2']]) expect(()=>parseGpuArgs(args)).toThrow();
  });
  it('cannot turn failed or skipped expectations into passes',()=>{
    const test=(expectedStatus:string,status:string,actual:string)=>({expectedStatus,status,results:[{status:actual,errors:actual==='failed'?[{message:'Assertion: expected 250000, received 258117'}]:[]}],projectName:'chrome'});
    const rows=tally({suites:[{title:'station',specs:[{title:'pass',tests:[test('passed','expected','passed')]},{title:'failure',tests:[test('passed','unexpected','failed')]},{title:'skipped',tests:[test('skipped','skipped','skipped')]},{title:'expected failure',tests:[test('failed','expected','failed')]}]}]});
    expect(rows.map((r:{status:string})=>r.status)).toEqual(['pass','fail','not_checked','fail']);
    expect(rows[1].errors[0]).toContain('258117');
  });
  it('extracts actual bytes and triangles, retains invalid display flag',()=>{
    expect(metricSummary({tag:'candidate',browser:'chrome',file:'budgets.json',valid:false,data:{playableMiB:5,spots:{a:{triangles:123},b:{peakTris:234}},frames:{maxMs:66}}})).toMatchObject({initialBytes:5242880,triangles:234,longestFrameMs:66,valid:false});
  });
  it('keeps condensed output under 20 lines without hiding a failed verdict',()=>{
    const records=Array.from({length:35},(_,i)=>({status:'fail',name:'test '+i,detail:'expected 4 actual 5',location:'file'}));
    const out=formatSummary({verdict:'FAIL',counts:{pass:0,fail:35,not_checked:0},records,steps:[]},'summary.json');
    expect(out.trim().split('\n').length).toBeLessThanOrEqual(20);
    expect(out).toContain('28 more');expect(out).toContain('summary.json');
  });
});
