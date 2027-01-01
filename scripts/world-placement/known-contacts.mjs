import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadState} from './overrides.mjs';
import {checkPlacement} from './check.mjs';
import {writeKnownContacts} from '../street-furniture-known-contacts.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const state=loadState(root);
const collected={};
for(const row of state.furniture){
  if(row.removed===true)continue;
  checkPlacement({
    root,type:'furniture',original:row,effective:row,
    buildings:state.buildings,signs:state.signs,furniture:state.furniture,
    knownContacts:{},collectContacts:collected,
  });
}
const pieces=Object.fromEntries(Object.entries(collected).filter(([,contacts])=>Object.keys(contacts).length));
if(process.argv.includes('--write'))writeKnownContacts(root,pieces);
const count=Object.values(pieces).reduce((sum,contacts)=>sum+Object.keys(contacts).length,0);
console.log(`Known contacts: ${count} on ${Object.keys(pieces).length} pieces${process.argv.includes('--write')?' (written)':''}`);
for(const [id,contacts] of Object.entries(pieces).sort(([a],[b])=>a.localeCompare(b))){
  for(const [key,entry] of Object.entries(contacts).sort(([a],[b])=>a.localeCompare(b))){
    console.log(`${id} ${key} depthM=${entry.depthM.toFixed(4)}`);
  }
}
