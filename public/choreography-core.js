export const ANALYSIS_FORMAT='camili-pose-v1';
export const ANALYSIS_FPS=8;
export const MAX_DANCERS=4;
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
const round=n=>Math.round(n*10000)/10000;
const good=p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&(p.visibility??1)>=.5&&p.x>=-.05&&p.x<=1.05&&p.y>=-.05&&p.y<=1.05;
const armPairs=[[11,13],[13,15],[12,14],[14,16]],legPairs=[[23,25],[25,27],[24,26],[26,28]];
export function bodyCenter(pose,mirror=false){
  if(!Array.isArray(pose))return null;
  const points=[11,12,23,24].map(i=>pose[i]).filter(good);if(points.length<2)return null;
  const x=points.reduce((sum,p)=>sum+p.x,0)/points.length;
  return {x:mirror?1-x:x,y:points.reduce((sum,p)=>sum+p.y,0)/points.length};
}
export function usablePose(pose){
  if(!bodyCenter(pose))return false;
  return armPairs.filter(([a,b])=>good(pose[a])&&good(pose[b])).length>=2&&legPairs.filter(([a,b])=>good(pose[a])&&good(pose[b])).length>=2;
}
// Associate pose candidates by torso center. The ordering of MediaPipe's result is not treated as an identity.
export function associatePoses(poses,previous,capacity,{mirror=false,aspect=1,requireComplete=false}={}){
  const candidates=(poses||[]).filter(p=>!requireComplete||usablePose(p)).map(pose=>({pose,center:bodyCenter(pose,mirror)})).filter(v=>v.center).slice(0,capacity).sort((a,b)=>a.center.x-b.center.x);
  const output=Array(capacity).fill(null);if(!candidates.length)return {poses:output,centers:previous.slice(0,capacity)};
  const prior=Array.from({length:capacity},(_,i)=>previous[i]||null);
  if(!prior.some(Boolean)){candidates.forEach((c,i)=>{const slot=candidates.length===capacity?i:capacity===1?0:Math.min(capacity-1,Math.max(i,Math.round(c.center.x*(capacity-1))));let j=slot;while(j<capacity&&output[j])j++;if(j===capacity)j=output.indexOf(null);output[j]=c;});}
  else {
    let best=null,bestCost=Infinity;
    const visit=(i,used,slots,cost)=>{if(i===candidates.length){if(cost<bestCost){bestCost=cost;best=slots.slice();}return;}
      const c=candidates[i];for(let j=0;j<capacity;j++){if(used.has(j))continue;const p=prior[j];const distance=p?Math.hypot((c.center.x-p.x)*aspect,c.center.y-p.y):.32+Math.abs(c.center.x-(j+.5)/capacity)*.16;
        used.add(j);slots.push(j);visit(i+1,used,slots,cost+distance);slots.pop();used.delete(j);}};
    visit(0,new Set(),[],0);candidates.forEach((c,i)=>{output[best[i]]=c;});
  }
  return {poses:output.map(o=>o?.pose||null),centers:output.map((o,i)=>o?.center||prior[i])};
}

// Live camera only: reject out-of-frame joints and overlapping detections before
// assigning an identity. Recorded reference analysis keeps its existing format.
const cameraAnchors=[11,12,23,24];
const cameraJoints=[0,7,8,11,12,13,14,15,16,23,24,25,26,27,28,29,30,31,32];
const reliable=p=>good(p)&&p.x>=0&&p.x<=1&&p.y>=0&&p.y<=1&&(p.visibility??1)>=.58;
const distance=(a,b,aspect)=>Math.hypot((a.x-b.x)*aspect,a.y-b.y);
const median=values=>{const v=values.slice().sort((a,b)=>a-b),n=v.length;return n?n%2?v[(n-1)/2]:(v[n/2-1]+v[n/2])/2:Infinity;};
function cameraCandidate(raw,aspect){
  if(!Array.isArray(raw))return null;
  const pose=Array.from({length:33},(_,i)=>reliable(raw[i])?{...raw[i]}:null);
  const anchors=cameraAnchors.map(i=>pose[i]).filter(Boolean),joints=cameraJoints.map(i=>pose[i]).filter(Boolean);
  if(anchors.length<3||joints.length<5)return null;
  const center=bodyCenter(pose,true);
  if(!center)return null;
  const scale=Math.max(.075,...anchors.flatMap(a=>anchors.map(b=>distance(a,b,aspect))));
  // Prioritize candidates with a well-observed torso and limbs over fragments.
  const quality=anchors.length*2+joints.length+joints.reduce((s,p)=>s+(p.visibility??1),0)/joints.length;
  return {pose,center,scale,quality};
}
function duplicateCameraCandidate(a,b,aspect){
  const scale=Math.max(.075,Math.min(a.scale,b.scale));
  // A cropped lower body can move the computed torso center even when both
  // detections describe the very same face and shoulders.
  const faces=[0,7,8].filter(i=>a.pose[i]&&b.pose[i]).map(i=>distance(a.pose[i],b.pose[i],aspect));
  const shoulders=[11,12].filter(i=>a.pose[i]&&b.pose[i]).map(i=>distance(a.pose[i],b.pose[i],aspect));
  if(faces.length>=2&&shoulders.length===2&&median(faces)<=Math.max(.018,scale*.13)&&Math.max(...shoulders)<=scale*.25)return true;
  if(distance(a.center,b.center,aspect)>Math.max(.05,scale*.49))return false;
  const same=cameraAnchors.filter(i=>a.pose[i]&&b.pose[i]).map(i=>distance(a.pose[i],b.pose[i],aspect));
  if(same.length<3||median(same)>Math.max(.035,scale*.42))return false;
  const shared=cameraJoints.filter(i=>a.pose[i]&&b.pose[i]).map(i=>distance(a.pose[i],b.pose[i],aspect));
  return median(shared)<=scale*.85||median(same)<=scale*.2;
}
export function filterCameraPoses(landmarks,aspect=1){
  const candidates=(landmarks||[]).map(p=>cameraCandidate(p,aspect)).filter(Boolean).sort((a,b)=>b.quality-a.quality),unique=[];
  for(const c of candidates)if(!unique.some(p=>duplicateCameraCandidate(p,c,aspect)))unique.push(c);
  return unique.sort((a,b)=>a.center.x-b.center.x);
}
function smoothCameraPose(pose,previous,aspect){
  if(!previous)return pose;
  return pose.map((p,i)=>{
    const old=previous[i];if(!p||!old)return p;
    const alpha=clamp(.38+distance(p,old,aspect)*5.5,.38,1);
    return {...p,x:old.x+(p.x-old.x)*alpha,y:old.y+(p.y-old.y)*alpha};
  });
}
export function fullCameraBody(pose){
  if(!pose)return false;
  // Score only when the torso, lower limbs and at least both arms are in view.
  return [11,12,23,24,25,26,27,28].every(i=>reliable(pose[i]))&&
    ([13,15].some(i=>reliable(pose[i])))&&([14,16].some(i=>reliable(pose[i])));
}
export function trackCameraPoses(landmarks,previous=[],capacity=1,{aspect=1,now=0}={}){
  capacity=clamp(Math.floor(capacity)||1,1,MAX_DANCERS);
  const candidates=filterCameraPoses(landmarks,aspect).slice(0,capacity);
  const prior=Array.from({length:capacity},(_,i)=>{
    const p=previous[i];return p&&now-p.seen<=900?p:null;
  });
  const assigned=Array(capacity).fill(null);
  const occupied=prior.map((p,i)=>p?i:-1).filter(i=>i>=0);
  if(!occupied.length)candidates.forEach((c,i)=>{assigned[i]=c;});
  else if(candidates.length===1&&occupied.length===1)assigned[occupied[0]]=candidates[0];
  else{
    let best=[],bestCost=Infinity;
    const visit=(i,used,slots,cost)=>{
      if(i===candidates.length){if(cost<bestCost){bestCost=cost;best=slots.slice();}return;}
      const c=candidates[i];
      for(let j=0;j<capacity;j++){
        if(used.has(j))continue;
        const p=prior[j],costHere=p?Math.min(3,distance(c.center,p.center,aspect)/Math.max(.16,p.scale,c.scale))+(p.confirmed?0:.12):.95+j*.035;
        used.add(j);slots.push(j);visit(i+1,used,slots,cost+costHere);slots.pop();used.delete(j);
      }
    };
    visit(0,new Set(),[],0);candidates.forEach((c,i)=>{assigned[best[i]]=c;});
  }
  const poses=Array(capacity).fill(null),visualPoses=Array(capacity).fill(null);
  const tracks=assigned.map((c,i)=>{
    const old=prior[i];
    if(!c)return old?{...old,present:false,streak:0,visual:null}:null;
    const consecutive=old?.present&&now-old.seen<450;
    const streak=consecutive?old.streak+1:1;
    // The first/solo player is immediate; extra identities must persist for two frames.
    const confirmed=!!old?.confirmed||i===0||streak>=2;
    const visual=smoothCameraPose(c.pose,consecutive?old.visual:null,aspect);
    if(confirmed){poses[i]=c.pose;visualPoses[i]=visual;}
    return {...c,seen:now,present:true,streak,confirmed,visual};
  });
  return {poses,visualPoses,tracks};
}
export function compactPose(pose){
  if(!pose||!usablePose(pose))return null;
  return Array.from({length:33},(_,i)=>{const p=pose[i];return good(p)?[round(p.x),round(p.y),round(clamp(p.visibility??1,0,1))]:null;});
}
export function unpackPose(pose){return pose?pose.map(p=>p?{x:p[0],y:p[1],visibility:p[2]}:null):null;}
export function summarizeFrames(frames){
  const count=frames.length,trackCounts=Array(MAX_DANCERS).fill(0),positions=Array(MAX_DANCERS).fill(0),hist=Array(MAX_DANCERS+1).fill(0);let valid=0;
  for(const f of frames){let n=0;for(let i=0;i<MAX_DANCERS;i++){const p=f.poses?.[i];if(!p)continue;n++;trackCounts[i]++;const center=bodyCenter(unpackPose(p));positions[i]+=center?.x??.5;}hist[n]++;if(n)valid++;}
  const coverage=count?valid/count:0;
  // Brief background figures do not count as a sustained coach; require multiple valid samples.
  const minimum=Math.max(3,Math.ceil(valid*.22));let sustained=0,maxSimultaneous=0;
  for(let n=1;n<=MAX_DANCERS;n++){const simultaneous=hist.slice(n).reduce((a,b)=>a+b,0);if(simultaneous>0)maxSimultaneous=n;if(simultaneous>=minimum)sustained=n;}
  const tracks=trackCounts.map((samples,id)=>({id,samples,coverage:count?samples/count:0,meanX:samples?positions[id]/samples:.5})).filter(t=>t.samples>=minimum).sort((a,b)=>b.samples-a.samples).slice(0,sustained).sort((a,b)=>a.meanX-b.meanX);
  return {frames:count,validFrames:valid,coverage:round(coverage),coaches:tracks.length,maxSimultaneous,tracks,quality:coverage>=.7&&tracks.length?'boa':coverage>=.35&&tracks.length?'parcial':'insuficiente'};
}
export function sampleReference(data,time,slot=0){
  const frames=data?.frames;if(!frames?.length||!Number.isFinite(time))return null;
  const tracks=data.summary?.tracks||[];if(!tracks.length)return null;
  const coach=tracks[slot%tracks.length].id;
  // Find the bracketing samples, then interpolate only adjacent valid poses. Never invent poses across detection gaps.
  let lo=0,hi=frames.length-1;while(lo<hi){const m=Math.ceil((lo+hi)/2);if(frames[m].t<=time)lo=m;else hi=m-1;}
  const a=frames[lo],b=frames[Math.min(lo+1,frames.length-1)],left=a.poses?.[coach],right=b.poses?.[coach],gap=b.t-a.t;
  const tolerance=(1/(data.fps||ANALYSIS_FPS))*.65;
  if(Math.abs(time-a.t)<=.0001)return unpackPose(left);
  if(a===b)return Math.abs(time-a.t)<=tolerance?unpackPose(left):null;
  if(!left||!right||gap>2/(data.fps||ANALYSIS_FPS)){
    const near=time-a.t<=b.t-time?a:b;return Math.abs(time-near.t)<=tolerance?unpackPose(near.poses?.[coach]):null;
  }
  const f=clamp((time-a.t)/gap,0,1);return left.map((p,i)=>{const q=right[i];return p&&q?{x:p[0]+(q[0]-p[0])*f,y:p[1]+(q[1]-p[1])*f,visibility:Math.min(p[2],q[2])}:null;});
}

// Sequential jobs keep a single decoder/model active. Progress counts finished
// attempts, while success and errors remain independent.
export async function runAnalysisQueue(items,{signal,analyze,onStart=()=>{},onProgress=()=>{},onSuccess=()=>{},onFailure=()=>{}}){
  let succeeded=0,failed=0,finished=0;
  for(const item of items){
    if(signal.aborted)break;
    onStart(item,finished,items.length);
    try{
      const value=await analyze(item,(fraction)=>onProgress(item,Math.max(0,Math.min(1,Number(fraction)||0)),finished,items.length),signal);
      if(signal.aborted)break;
      succeeded++;onSuccess(item,value);
    }catch(error){
      if(signal.aborted)break;
      failed++;onFailure(item,error);
    }
    finished++;
    onProgress(item,0,finished,items.length);
  }
  return {succeeded,failed,finished,total:items.length,cancelled:signal.aborted};
}
