// Generated-only representative eye views; no calibration or source photographs.
import fs from 'node:fs';
import path from 'node:path';
import {startSession} from '../../../tools/building-kit/lib/session.mjs';
const out=process.argv[2];if(!out)throw Error('Usage: render-entrance-views.mjs <output-directory>');fs.mkdirSync(out,{recursive:true});
const session=await startSession();try{
 await session.open('sportzentrum');await session.page.setViewportSize({width:2000,height:1333});
 const measures=[];for(const view of ['sportz3-p1','sportz3-p2','sportz3-40m']){
  const measure=await session.page.evaluate(view=>window.__kit.show({view,time:'day',lod:'near',clay:'off',trees:'off',neighbours:'off'}),view);
  await session.page.locator('canvas').screenshot({path:path.join(out,view+'.png')});measures.push({view,...measure});
 }
 const problems=session.problems();fs.writeFileSync(path.join(out,'view-report.json'),JSON.stringify({measures,problems,calibrated:false},null,2)+'\n');console.log(JSON.stringify({measures,problems}));if(problems.length)throw Error('Viewer reported warnings/errors');
}finally{await session.close();}
