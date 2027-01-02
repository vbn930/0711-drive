/** Check NWZ II's actual loaded runtime, including the already-existing QyPy trim.
 * The standalone kit intentionally does not apply the runtime replacement trim.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { hook, open, settle, teleport, test, OUT_DIR } from './helpers.ts';

test('NWZ II north recess actual runtime first hits and open stair', async ({page})=>{
  await open(page);
  // North of NWZ II, looking toward its north end: existing near-model radius.
  await teleport(page,-409.4,-271.95,0.52);
  await settle(page);
  await expect.poll(()=>hook(page,g=>g.getBuildingLevels().nwz2),{timeout:20_000}).toBe('near');
  const result=await page.evaluate(async()=>{
    // Capture the actual production scene/renderer from its existing model draw.
    const urls=[...new Set(performance.getEntriesByType('resource').map(e=>e.name).filter(u=>/\/assets\/three-[^/]+\.js(?:\?|$)/.test(u)))];
    if(urls.length!==1)throw Error('Three production module not found');
    const mod=await import(/* @vite-ignore */ urls[0]);
    const protos=[...new Set(Object.values(mod).map((v:any)=>v?.prototype).filter(p=>p&&['add','traverse','onBeforeRender','onAfterRender'].every(k=>Object.hasOwn(p,k)&&typeof p[k]==='function')))];
    const rayTypes=Object.values(mod).filter((v:any)=>v?.prototype&&['set','intersectObject','intersectObjects'].every(k=>typeof v.prototype[k]==='function')) as any[];
    if(protos.length!==1||rayTypes.length!==1)throw Error('Production scene or ray API not found');
    const p:any=protos[0],before=p.onBeforeRender;
    let scene:any,renderer:any,camera:any;
    p.onBeforeRender=function(r:any,s:any,c:any,...rest:any[]){
      before.call(this,r,s,c,...rest);
      if(!this.isMesh||!c?.isPerspectiveCamera||r.getRenderTarget()!==null)return;
      for(let o=this;o;o=o.parent)if(o.name==='nwz2:near'){scene=s;renderer=r;camera=c;break;}
    };
    try{
      for(let i=0;i<30&&!scene;i++)await new Promise<void>(r=>requestAnimationFrame(()=>r()));
    }finally{p.onBeforeRender=before;}
    if(!scene||!renderer||!camera)throw Error('NWZ II not drawn');
    const visible=(o:any)=>{for(let p=o;p;p=p.parent)if(!p.visible)return false;return true};
    const meshes:any[]=[];
    scene.traverse((o:any)=>{if(o.isMesh&&visible(o))meshes.push(o)});
    const root=scene.getObjectByName('nwz2:near');
    if(!root||!visible(root))throw Error('No visible near root');
    const Vector3=camera.position.constructor;
    const raycaster=new rayTypes[0]();
    const theta=-0.06751369772088191,cs=Math.cos(theta),sn=Math.sin(theta);
    const world=(x:number,y:number,z:number)=>new Vector3(-403.33+x*cs+z*sn,y,-102.67-x*sn+z*cs);
    const direction=new Vector3(sn,0,cs);
    const hits:any[]=[];
    for(let i=0;i<7;i++)for(const [feature,x,y,z] of [['flight',11.3,20.75+4*i,-100],['door',9.1,20+4*i,-100]] as const){
      raycaster.set(world(x,y,z),direction);
      raycaster.far=25;
      const hit=raycaster.intersectObjects(meshes,false)[0];
      let belongs=false;
      for(let o=hit?.object;o;o=o.parent)if(o===root)belongs=true;
      hits.push({feature,floor:i+1,belongs,mesh:hit?.object?.name??null,distance:hit?.distance??null});
    }
    // Render the actual already-loaded scene at the rejected measuring-aid eye
    // for diagnostic inspection, without changing game state or scene membership.
    // The exported task before/after frames remain the standalone model-only views.
    const aid=camera.clone();
    aid.position.set(-409.4038220502286,20.099737317926074,-271.9506824160496);
    aid.rotation.order='YXZ';
    aid.rotation.set(-0.06154250183658153,-2.6255146175145336,0.008677817645401395);
    aid.fov=53.733078962479325;aid.aspect=renderer.domElement.width/renderer.domElement.height;
    aid.updateProjectionMatrix();aid.updateMatrixWorld(true);
    renderer.render(scene,aid);
    const screenshot=renderer.domElement.toDataURL('image/png').split(',')[1];
    renderer.render(scene,camera);
    return {hits,screenshot};
  });
  fs.writeFileSync(path.join(OUT_DIR,'nwz2-runtime-north-recess.png'),Buffer.from(result.screenshot,'base64'));
  console.log('NWZ2_RUNTIME_TRIM '+JSON.stringify(result.hits));
  expect(result.hits).toHaveLength(14);
  for(const h of result.hits){
    expect(h.belongs,`floor ${h.floor} ${h.feature}: no retained LoD2 face in front`).toBe(true);
    expect(h.mesh).toBe('metal_panel');
    expect(h.distance).toBeGreaterThan(13);
    expect(h.distance).toBeLessThan(17);
  }
});
