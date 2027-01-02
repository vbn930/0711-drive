// Runtime fixtures only: real trial cards read through the current packed
// campus decoder; one existing synthetic overhang card supplies multi-volume
// coverage. Synthetic mutations below exercise reusable generator branches
// without importing the old building-specific cards, GLBs or viewer.
import fs from 'node:fs';
import {getLod2ForCard} from '../scripts/pipeline-lib.mjs';
import {resolveCard} from '../src/presets.js';
export const trialIds=['ifsw-43','allmandring-10a','luftfahrt-2'];
export const allIds=[...trialIds,'overhang-test'];
export function loadCard(id){return JSON.parse(fs.readFileSync(new URL('../cards/'+id+'.json',import.meta.url),'utf8'));}
export function lodFor(id){return getLod2ForCard(resolveCard(loadCard(id))).lod2;}
const f=(value,status='estimated')=>({value,status});
export function syntheticFixture(){
 const c=loadCard('allmandring-10a');
 delete c.volumes;delete c.evidence;
 c.id='synthetic-box';
 c.lod2Ids=f(['SYNTH_BOX'],'confirmed');
 c.name=f('Synthetic punched-window test box');
 c.address=f('Synthetic');
 c.storeys={count:f(5),heights:f([2.64,2.64,2.64,2.64,2.64]),plinthHeight:f(.2)};
 c.wall={material:f('render'),colour:f('#d9c8ae'),panelJoint:f(0),bandHeight:f(.1),bandColour:f('#d9c8ae')};
 for(const face of Object.values(c.faces)){face.bays=f(7);face.bayWidth=f(3.5);face.pattern={windowType:f('punched'),widthShare:f(.675),sill:f(.85),head:f(2.05),recess:f(.20),divisions:f(2),frameColour:f('#f0f0ec'),shading:f('none')};}
 c.entrances=[{face:f('south'),position:f(.50),width:f(5.2),height:f(2.55),door:f('recessed_glass'),recess:f(1.4),canopy:f(null,'not_found'),ramp:f(null,'not_found')}];
 c.roof.edge.parapetHeight=f(.25);
 return c;
}
export const syntheticRect={baseY:0,topY:13.5,worldPosition:[0,0,0],outerRing:[[-12.5,-8],[-12.5,8],[12.5,8],[12.5,-8]],holes:[],groundAt:()=>0};
