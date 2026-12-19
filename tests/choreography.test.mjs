import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,writeFile,readdir,unlink,rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { associatePoses, compactPose, summarizeFrames, sampleReference, ANALYSIS_FORMAT, ANALYSIS_FPS, runAnalysisQueue, filterCameraPoses, trackCameraPoses, fullCameraBody } from '../public/choreography-core.js';
import { createDanceServer, validateAnalysis } from '../server.mjs';

function pose(x,y=.5){
  const p=Array.from({length:33},()=>({x,y,visibility:1}));
  for(const [i,dx,dy] of [[11,-.035,-.12],[12,.035,-.12],[13,-.06,-.05],[14,.06,-.05],[15,-.09,.04],[16,.09,.04],[23,-.025,.06],[24,.025,.06],[25,-.04,.22],[26,.04,.22],[27,-.04,.37],[28,.04,.37]])p[i]={x:x+dx,y:y+dy,visibility:1};
  return p;
}
function sample(fingerprint,count=2){
  const fps=ANALYSIS_FPS,duration=2;
  const frames=Array.from({length:duration*fps},(_,i)=>({
    t:i/fps,poses:Array.from({length:4},(_,j)=>j<count?compactPose(pose(.2+j*.20+i*.001)):null)
  }));
  return {format:ANALYSIS_FORMAT,fingerprint,fps,duration,aspect:16/9,frames,summary:summarizeFrames(frames)};
}
test('track IDs remain stable when detector ordering changes; four players supported',()=>{
  const a=associatePoses([pose(.8),pose(.2),pose(.6),pose(.4)],Array(4).fill(null),4);
  const b=associatePoses([pose(.41),pose(.81),pose(.21),pose(.61)],a.centers,4);
  assert.equal(b.poses.length,4);assert.ok(b.centers[0].x<b.centers[1].x);assert.ok(b.centers[1].x<b.centers[2].x);
  assert.equal(b.poses.filter(Boolean).length,4);
  const mirrored=associatePoses([pose(.8),pose(.2)],Array(2).fill(null),2,{mirror:true});
  assert.ok(mirrored.poses[0][0].x>mirrored.poses[1][0].x);
});
test('one nearby person is not duplicated into additional camera slots',()=>{
  let tracks=[];
  for(let i=0;i<8;i++){
    const x=.48+i*.012,p=pose(x),duplicate=pose(x+.013);
    assert.equal(filterCameraPoses([p,duplicate],16/9).length,1);
    const result=trackCameraPoses([duplicate,p],tracks,4,{aspect:16/9,now:i*100});
    assert.equal(result.poses.filter(Boolean).length,1);
    assert.ok(result.poses[0]);assert.equal(result.poses[1],null);tracks=result.tracks;
  }
});
test('real players remain separate; new tracks need confirmation and disappear on missing frames',()=>{
  const a=trackCameraPoses([pose(.2),pose(.8)],[],2,{aspect:16/9,now:0});
  assert.equal(a.poses.filter(Boolean).length,1);
  const b=trackCameraPoses([pose(.79),pose(.21)],a.tracks,2,{aspect:16/9,now:100});
  assert.equal(b.poses.filter(Boolean).length,2);
  assert.ok(b.poses[0][0].x>b.poses[1][0].x);
  const c=trackCameraPoses([pose(.22)],b.tracks,2,{aspect:16/9,now:200});
  assert.equal(c.poses[0],null);assert.ok(c.poses[1]);
  const d=trackCameraPoses([],c.tracks,2,{aspect:16/9,now:300});
  assert.equal(d.poses.filter(Boolean).length,0);assert.equal(d.visualPoses.filter(Boolean).length,0);
  const e=trackCameraPoses([pose(.5)],d.tracks,2,{aspect:16/9,now:1300});
  assert.ok(e.poses[0]);assert.equal(e.poses[1],null);
});
test('cropped or unreliable limbs never count as a full body; smoothing only affects display',()=>{
  const cropped=pose(.5);cropped[27].y=1.2;cropped[28].visibility=.2;
  const a=trackCameraPoses([cropped],[],1,{now:0});
  assert.ok(a.poses[0]);assert.equal(a.poses[0][27],null);assert.equal(a.poses[0][28],null);
  assert.equal(fullCameraBody(a.poses[0]),false);
  const b=trackCameraPoses([pose(.51)],a.tracks,1,{now:100});
  assert.equal(fullCameraBody(b.poses[0]),true);
  assert.equal(b.poses[0][0].x,.51);assert.ok(b.visualPoses[0][0].x<.51);
});
test('summary estimates multiple references; interpolation does not fill missing frames',()=>{
  const data=sample('fixture',4);assert.equal(data.summary.coaches,4);
  const a=sampleReference(data,.0625,0),b=sampleReference(data,.0625,3);
  assert.ok(a[0].x<b[0].x);assert.ok(a[0].x>.2&&a[0].x<.201);
  data.frames[4].poses[0]=null;assert.equal(sampleReference(data,.5,0),null);
  const empty=sample('fixture',0);assert.equal(empty.summary.quality,'insuficiente');assert.equal(sampleReference(empty,.5,0),null);
  assert.equal(sampleReference(data,.0625,4)[0].x,a[0].x);
});
test('validate complete sample sequence and reject invalid data',()=>{
  const a=sample('expected',2);assert.equal(validateAnalysis(a,'expected').summary.coaches,2);
  assert.throws(()=>validateAnalysis(a,'different'));assert.throws(()=>validateAnalysis({...a,frames:a.frames.slice(1)},'expected'));
});
test('background queue processes songs sequentially and continues after file errors',async()=>{
  const order=[],done=[],errors=[],progress=[];let active=0;
  const result=await runAnalysisQueue(['a','bad','b'],{
    signal:new AbortController().signal,
    analyze:async(item,report)=>{
      active++;assert.equal(active,1);order.push(item);report(.5);
      await Promise.resolve();active--;
      if(item==='bad')throw Error('decode failed');
      return item;
    },
    onSuccess:(item)=>done.push(item),onFailure:(item)=>errors.push(item),
    onProgress:(_item,fraction,finished,total)=>progress.push((finished+fraction)/total)
  });
  assert.deepEqual(order,['a','bad','b']);assert.deepEqual(done,['a','b']);assert.deepEqual(errors,['bad']);
  assert.equal(result.succeeded,2);assert.equal(result.failed,1);assert.equal(progress.at(-1),1);
  assert.ok(progress.every((p,i)=>i===0||p>=progress[i-1]));
});
test('cancellation keeps completed results and skips remaining jobs',async()=>{
  const controller=new AbortController(),order=[],done=[];
  const result=await runAnalysisQueue([1,2,3],{
    signal:controller.signal,
    analyze:async(item)=>{order.push(item);if(item===2)controller.abort();return item;},
    onSuccess:item=>done.push(item)
  });
  assert.deepEqual(order,[1,2]);assert.deepEqual(done,[1]);assert.equal(result.cancelled,true);assert.equal(result.finished,1);
});
test('local analysis API persists metadata and invalidates changed video',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'camili-test-'));
  const file=path.join(dir,'fixture.mp4');const server=createDanceServer(dir);
  try{
    await writeFile(file,'synthetic fixture; no media content');
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const base='http://127.0.0.1:'+server.address().port;
    const songs=async()=>await (await fetch(base+'/api/songs')).json();
    const endpoint=base+'/api/analysis?file=fixture.mp4';
    const first=(await songs())[0];assert.equal(first.analysis,null);
    assert.equal((await fetch(endpoint)).status,404);
    const data=sample(first.fingerprint,2);
    assert.equal((await fetch(endpoint,{method:'POST',body:JSON.stringify(data)})).status,403);
    const saved=await fetch(endpoint,{method:'POST',headers:{Origin:base,'X-Camili-Analysis':'1','Content-Type':'application/json'},body:JSON.stringify(data)});
    assert.equal(saved.status,200);assert.equal((await saved.json()).summary.coaches,2);
    const loaded=await (await fetch(endpoint)).json();assert.equal(loaded.frames.length,16);
    assert.equal((await songs())[0].analysis.coaches,2);
    await writeFile(file,'modified fixture; fingerprint must change');
    assert.equal((await songs())[0].analysis,null);assert.equal((await fetch(endpoint)).status,404);
  }finally{
    await new Promise(resolve=>server.close(resolve));
    const cache=path.join(dir,'.analises');
    for(const name of await readdir(cache).catch(()=>[]))await unlink(path.join(cache,name));
    await rmdir(cache).catch(()=>{});await unlink(file).catch(()=>{});await rmdir(dir).catch(()=>{});
  }
});
