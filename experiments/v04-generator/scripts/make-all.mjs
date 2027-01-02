import path from 'node:path';
import {GEN_ROOT} from './pipeline-lib.mjs';
import {makeBuilding} from './make-building.mjs';
const ids=['ifsw-43','allmandring-10a','luftfahrt-2'];
for(const id of ids)console.log(JSON.stringify(makeBuilding(path.join(GEN_ROOT,'cards',id+'.json'),{check:process.argv.includes('--check')})));
