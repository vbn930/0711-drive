import {expect,it} from 'vitest';
import {campusRoads,createGame,THROTTLE,NEUTRAL,heights} from './realWorld.ts';

it('closes both source-confirmed missing tunnel approaches before the bare-earth wall',()=>{
  const closures=campusRoads.edgeBarriers.filter(b=>b.kind==='unmodeled-tunnel');
  expect(closures).toHaveLength(2);
  for(const barrier of closures){
    const {x,z,nx,nz}=barrier;
    const idx=campusRoads.edgeBarriers.indexOf(barrier);
    const {sim}=createGame({x:x-nx*8,z:z-nz*8,heading:Math.atan2(nx,nz)});
    sim.currState.vLong=5;
    let hit=false;
    for(let i=0;i<180;i++){
      sim.stepFixed(THROTTLE);
      const s=sim.currState;
      expect((s.x-x)*nx+(s.z-z)*nz).toBeLessThan(0);
      expect(heights.heightAt(s.x,s.z)).not.toBeNull();
      if(s.lastBarrierId===`prop:edge-barrier:${idx}`)hit=true;
    }
    expect(hit).toBe(true);
    const stopped=sim.currState;
    const d=(stopped.x-x)*nx+(stopped.z-z)*nz;
    for(let i=0;i<150;i++)sim.stepFixed({...NEUTRAL,brake:true});
    const rev=sim.currState;
    expect((rev.x-x)*nx+(rev.z-z)*nz).toBeLessThan(d-1);
  }
});
