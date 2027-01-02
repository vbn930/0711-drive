// Pure browser test inventory and partition guards shared by CI and unit tests.
export const browserGrep='E1 cold start|E8 without WebGL2|E8 focus loss|E8 pause quality|M1 the touch UI|M5 the mobile profile|M7 R3 pause|touch multiline district banner|shows the models, switches near and far|keeps the LoD2 buildings and the game|starts without the buildings file|starts without the campus signs|settling ignores a short idle gap|settling waits for resident chunk IDs|shows the station near and far|starts without the station file|the Mensa switches between far and near|mobile repeated short fast travel respects the 250k rendered triangle limit|rennteam: near/far actual visible draw and budgets|east-b008-hft: near/far actual visible draw and budgets|sportzentrum-(institute|hall): near/far actual visible draw and budgets|NWZ II north recess actual runtime first hits and open stair';
export const weatherGrep='weather/time: real campus 15 states|weather/time phone: manual settings|weather/time: offline startup';
export const etiGrep='weather/time: new ETI near passage';
export const signsGrep='approved parody signs|missing sign data|loaded signs stop real car movement';
export const browserGroups={browser:browserGrep,'browser-weather':weatherGrep,'browser-eti':etiGrep,'browser-signs':signsGrep};

// Playwright's --grep matches project name, relative file, describe titles and test title joined by spaces.
export function flattenBrowserReport(suites){
 const tests=[];
 const visit=(list,titles)=>{
  for(const suite of list??[]){
   const path=[...titles,suite.title].filter(Boolean);
   for(const spec of suite.specs??[]){
    for(const test of spec.tests??[]){
     tests.push({
      id:spec.id+':'+test.projectId,
      name:[...path,spec.title].join(' › '),
      fullTitle:[test.projectName,...path,spec.title].join(' '),
      expected:test.expectedStatus,
      status:test.status,
      results:test.results,
     });
    }
   }
   visit(suite.suites,path);
  }
 };
 visit(suites,[]);
 return tests;
}

export function partitionBrowserTests(tests,groups=browserGroups){
 return tests.map(test=>{
  const matched=Object.entries(groups).filter(([,pattern])=>new RegExp(pattern).test(test.fullTitle)).map(([key])=>key);
  if(matched.length>1)throw Error('Overlapping browser partition: '+test.name);
  return {...test,group:matched[0]??null};
 });
}

export function guardBrowserSelection(full,selected,job,groups=browserGroups){
 if(!selected.length)throw Error('No selected browser tests');
 const partitioned=partitionBrowserTests(full,groups);
 const chosen=new Set(selected.map(test=>test.id));
 const known=new Set(full.map(test=>test.id));
 for(const test of partitioned){
  if(test.group===job&&!chosen.has(test.id))throw Error('Selected browser case missing from results: '+test.name);
  if(test.group!==job&&chosen.has(test.id))throw Error('Unexpected browser case selected: '+test.name);
 }
 for(const test of selected)if(!known.has(test.id))throw Error('Unexpected browser case selected: '+test.name);
 return partitioned;
}
