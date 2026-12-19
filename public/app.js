import * as Choreo from './choreography-core.js';
const $ = id => document.getElementById(id);
let activeAnalysis=null;
const ref = $('referenceVideo'), cam = $('webcam'), refCanvas = $('referenceCanvas');
const playerPanels=Array.from({length:4},(_,i)=>{
  const suffix=i===0?'':String(i+1);
  return {window:$('cameraWindow'+suffix),stage:$('cameraStage'+suffix),canvas:$('cameraCanvas'+suffix),state:$('cameraState'+suffix),label:$('trackingLabel'+suffix),placeholder:$('cameraPlaceholder'+suffix),title:$('cameraTitle'+suffix)};
});
const camCanvas=playerPanels[0].canvas;
const DEMO_LENGTH = 24;
const bones = [[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[25,27],[24,26],[26,28],[27,31],[28,32],[0,11],[0,12]];
const limbs = [[11,13,1.3],[13,15,1.5],[12,14,1.3],[14,16,1.5],[23,25,1],[25,27,1],[24,26,1],[26,28,1],[23,11,.75],[24,12,.75]];
const angles = [[11,13,15],[12,14,16],[23,25,27],[24,26,28],[13,11,23],[14,12,24],[11,23,25],[12,24,26]];
const pairs = [[1,4],[2,5],[3,6],[7,8],[9,10],[11,12],[13,14],[15,16],[17,18],[19,20],[21,22],[23,24],[25,26],[27,28],[29,30],[31,32]];
const opposite = new Map(pairs.flatMap(([a,b])=>[[a,b],[b,a]]));
let mode='demo', stream=null, busy=false, fileURL=null, loadedName='Demonstração';
let modelPromise=null, visionLib=null, visionFiles=null, playerModel=null, referenceModel=null;
let playing=false, demoTime=0, lastTick=0, lastInference=0, lastRefTime=-1, lastCamTime=-1;
const PLAYER_COLORS=['#ff85bd','#b8a6ff','#8ee9cb','#ffd08a'];
let playerCount=1,playerModelCount=0,playerPoses=Array(4).fill(null),playerVisualPoses=Array(4).fill(null),playerTracks=Array(4).fill(null),referencePose=null,captured=[],lastEvaluation=-1;
let cameraExpanded=false,cameraFrameState=Array(4).fill(null),lastCameraFrameAt=-Infinity;
const freshScore=()=>({samples:0,total:0,points:0,combo:0,lastBeat:-1,grade:'Pronto?',detail:'Inicie quando estiver preparado'});
let playerScores=Array.from({length:4},freshScore);
let cameraAspect=4/3, referenceAspect=4/3, inferenceError=false;
const referenceSkeleton = $('referenceSkeleton');
function updateReferenceView(){ $('refStage').classList.toggle('skeleton-reference', mode==='video' && referenceSkeleton.checked); }
referenceSkeleton.addEventListener('change',updateReferenceView);

function notice(message,error=false){ $('notice').textContent=message; $('notice').classList.toggle('error',error); }
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const fmt=t=>Number.isFinite(t)?Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0'):'0:00';
const current=()=>mode==='demo'?demoTime:mode==='video'?(ref.currentTime||0):0;
const length=()=>mode==='demo'?DEMO_LENGTH:mode==='video'&&Number.isFinite(ref.duration)?ref.duration:0;
function updateTime(){ const end=length(); $('currentTime').textContent=fmt(current()); $('duration').textContent=fmt(end); $('progress').max=end||1; $('progress').value=current(); }
function refreshPlay(){ $('play').innerHTML=playing?'<span>Ⅱ</span> Pausar':'<span>▶</span> Iniciar';$('playerCount').disabled=playing; }
function renderScore(slot){
  const s=playerScores[slot],avg=s.samples?Math.round(100*s.total/s.samples):null,number=s.points.toLocaleString('pt-BR'),n=slot+1;
  if(slot===0){$('points').textContent=number;$('accuracy').textContent=avg===null?'–':avg+'%';$('accuracyBar').style.width=(avg??0)+'%';$('combo').innerHTML=s.combo+'<span class="mult">×</span>';$('grade').textContent=s.grade;$('gradeDetail').textContent=s.detail;}
  $('duetPoints'+n).textContent=number;$('duetAccuracy'+n).textContent=avg===null?'–':avg+'%';$('duetCombo'+n).textContent=s.combo+'×';$('duetGrade'+n).textContent=s.grade;$('duetDetail'+n).textContent=s.detail;
}
function resetScore(){playerScores=Array.from({length:4},freshScore);lastEvaluation=-1;captured=[];$('export').disabled=!activeAnalysis;for(let i=0;i<4;i++)renderScore(i);}
function setPlaying(state){ playing=state; if(!state && mode==='video') ref.pause(); refreshPlay(); }
function reset(){setPlaying(false);demoTime=0;if(mode==='video'&&Number.isFinite(ref.duration)) ref.currentTime=0;lastRefTime=-1;referencePose=null;resetScore();updateTime();notice('Sessão reiniciada.');}

// On-device inference: only the runtime, WASM and model are downloaded.
async function loadRuntime(){
  if(visionLib&&visionFiles)return;
  const base='https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21';
  visionLib=await import(base+'/vision_bundle.mjs');
  visionFiles=await visionLib.FilesetResolver.forVisionTasks(base+'/wasm');
}
async function makeDetector(numPoses=1,live=false){
  const options={baseOptions:{modelAssetPath:'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task'},runningMode:'VIDEO',numPoses,minPoseDetectionConfidence:live ? .62 : .5,minPosePresenceConfidence:live ? .62 : .5,minTrackingConfidence:live ? .6 : .5};
  try{return await visionLib.PoseLandmarker.createFromOptions(visionFiles,{...options,baseOptions:{...options.baseOptions,delegate:'GPU'}});}
  catch{return await visionLib.PoseLandmarker.createFromOptions(visionFiles,{...options,baseOptions:{...options.baseOptions,delegate:'CPU'}});}
}
async function ensureModels(){
  if(playerModel && playerModelCount===playerCount) return true;
  if(modelPromise){const ok=await modelPromise;return ok?ensureModels():false;}
  $('engineStatus').textContent='Carregando IA…';
  modelPromise=(async()=>{
    try{await loadRuntime();const count=playerCount;
      if(!playerModel||playerModelCount!==count){const next=await makeDetector(count,true);playerModel?.close?.();playerModel=next;playerModelCount=count;lastCamTime=-1;}
      $('engineStatus').textContent='IA pronta';inferenceError=false;return true;}
    catch(e){console.error(e); $('engineStatus').textContent='Falha ao carregar IA';notice('Não foi possível carregar o MediaPipe. Verifique a internet e tente novamente ao iniciar.',true);return false;}
    finally {modelPromise=null;}
  })();
  return modelPromise;
}
async function toggleCamera(){
  if(busy)return;
  if(stream){stopCamera();return;}
  busy=true;$('cameraButton').disabled=true;$('camToggle').disabled=true;updateCameraPanels('connecting');
  try{
    if(!navigator.mediaDevices?.getUserMedia)throw Error('Abra pelo endereço localhost em um navegador compatível.');
    stream=await navigator.mediaDevices.getUserMedia({video:{width:{ideal:1280},height:{ideal:720},aspectRatio:{ideal:16/9},resizeMode:{ideal:'none'},facingMode:'user'},audio:false});
    if($('gameView').hidden){stream.getTracks().forEach(t=>t.stop());stream=null;return;}
    cam.srcObject=stream;await cam.play();
    updateCameraPanels('loading');$('camToggle').textContent='Desligar câmera';
    const ok=await ensureModels();
    if(ok)notice(playerCount>1?'Posicionem-se lado a lado, com braços e pés inteiros no quadro.':mode==='youtube'?'Câmera pronta. Dê play no próprio vídeo.':'Câmera pronta. Posicione seu corpo inteiro no quadro e pressione Iniciar.');
    else updateCameraPanels('error');
  }catch(e){if(stream)stream.getTracks().forEach(t=>t.stop());stream=null;cam.srcObject=null;resetPlayerTracking();updateCameraPanels('off');notice('Não foi possível ativar a câmera. Confira a permissão e se outro programa está usando a webcam. '+e.message,true);}
  finally{busy=false;$('cameraButton').disabled=false;$('camToggle').disabled=false;}
}
$('cameraButton').onclick=toggleCamera;$('camToggle').onclick=toggleCamera;
$('file').onchange=async e=>{const f=e.target.files[0];e.target.value='';if(f)await importLocalFile(f);};
ref.addEventListener('loadedmetadata',()=>{referenceAspect=ref.videoWidth/ref.videoHeight||4/3;updateTime();});
ref.addEventListener('error',()=>{if(mode==='video')notice('Não foi possível abrir o vídeo. Experimente um MP4 compatível com o navegador.',true);});
ref.addEventListener('ended',()=>finish());
$('demo').onclick=openDemo;
$('reset').onclick=reset;
$('play').onclick=async()=>{
  if(playing){setPlaying(false);return;}
  if(current()>=length()-.05 && length()>0)reset();
  if(mode==='video'&&(!length()||ref.readyState<2)){notice('Aguarde o carregamento do vídeo.',true);return;}
  if(stream){
    $('play').disabled=true;const ok=await ensureModels();$('play').disabled=false;if(!ok)return;
  }
  if(mode==='video'){try{await ref.play();}catch(e){notice('Não foi possível reproduzir o vídeo: '+e.message,true);return;}}
  playing=true;lastTick=performance.now();refreshPlay();notice(stream?'Dançando! Repita os movimentos de referência.':'Prévia sem câmera: ative a webcam para receber pontuação.');
};
function finish(){setPlaying(false);let any=false;for(let i=0;i<playerCount;i++){const s=playerScores[i];any=any||s.samples>0;s.grade=s.samples?'Concluído!':'Fim';s.detail=s.samples?'Precisão final: '+Math.round(s.total/s.samples*100)+'%':'Sem amostras de comparação';renderScore(i);}notice(any?'Sessão finalizada. Reinicie para tentar novamente.':'Sessão finalizada sem pontuação. Ative a câmera para jogar.');}
$('export').onclick=()=>{
  if(!activeAnalysis&&!captured.length)return;
  const data=activeAnalysis||{format:'move-lab-pose-v1',source:loadedName,aspect:referenceAspect,frames:captured};
  const url=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download='coreografia-pose.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};

// Animated, original practice routine. These are reference landmarks, not fake camera results.
const routine=[
  {label:'Braços para cima',arms:[[.60,.32],[.61,.13],[.40,.32],[.39,.13]],legs:[[.58,.68],[.61,.86],[.42,.68],[.39,.86]]},
  {label:'Braços abertos',arms:[[.70,.42],[.82,.42],[.30,.42],[.18,.42]],legs:[[.62,.70],[.70,.86],[.38,.70],[.30,.86]]},
  {label:'Um braço para cima',arms:[[.66,.29],[.71,.12],[.36,.51],[.40,.57]],legs:[[.57,.70],[.57,.86],[.43,.67],[.33,.83]]},
  {label:'Troque de lado',arms:[[.64,.51],[.60,.57],[.34,.29],[.29,.12]],legs:[[.57,.67],[.67,.83],[.43,.70],[.43,.86]]},
  {label:'Flexione os joelhos',arms:[[.66,.38],[.55,.25],[.34,.38],[.45,.25]],legs:[[.68,.68],[.61,.86],[.32,.68],[.39,.86]],dip:.06},
  {label:'Abra e estique',arms:[[.71,.33],[.81,.20],[.29,.33],[.19,.20]],legs:[[.60,.70],[.65,.86],[.40,.70],[.35,.86]]}
];
function demoPose(t){
  let idx=Math.floor(t/2)%routine.length, next=(idx+1)%routine.length;
  let a=routine[idx],b=routine[next],f=clamp((t%2-1.35)/.65,0,1);f=f*f*(3-2*f);
  const mix=(x,y)=>x+(y-x)*f, dip=mix(a.dip||0,b.dip||0);
  const p=Array.from({length:33},()=>({x:.5,y:.5,z:0,visibility:0}));
  function put(i,x,y){p[i]={x,y,z:0,visibility:1};}
  put(0,.5,.24+dip);put(11,.59,.39+dip);put(12,.41,.39+dip);put(23,.56,.58+dip);put(24,.44,.58+dip);
  [13,15,14,16].forEach((id,i)=>put(id,mix(a.arms[i][0],b.arms[i][0]),mix(a.arms[i][1],b.arms[i][1])+dip));
  [25,27,26,28].forEach((id,i)=>put(id,mix(a.legs[i][0],b.legs[i][0]),mix(a.legs[i][1],b.legs[i][1])));
  put(31,p[27].x+.025,p[27].y+.035);put(32,p[28].x-.025,p[28].y+.035);
  $('moveLabel').textContent=(f>.5?b:a).label;
  return p;
}
function fit(canvas,aspect){
  let w=canvas.width,h=canvas.height;
  if(w/h>aspect)w=h*aspect;else h=w/aspect;
  return {w,h,x:(canvas.width-w)/2,y:(canvas.height-h)/2};
}
function visible(p){return p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&(p.visibility??1)>=.5;}
function draw(canvas,pose,aspect,color,mirror=false,demo=false,black=false,erase=true){
  const c=canvas.getContext('2d');
  if(erase)c.clearRect(0,0,canvas.width,canvas.height);
  // Always paint the player view pure black; the webcam image is only used by the model.
  if(black&&erase){c.fillStyle='#000';c.fillRect(0,0,canvas.width,canvas.height);}
  if(!pose)return;
  const b=fit(canvas,aspect),xy=p=>[b.x+(mirror?1-p.x:p.x)*b.w,b.y+p.y*b.h];
  const player=canvas===camCanvas;
  c.save();c.strokeStyle=color;c.fillStyle=color;c.lineWidth=demo?11:player?8:7;c.lineCap='round';c.lineJoin='round';c.shadowColor=color;c.shadowBlur=demo?15:player?5:7;
  for(const [i,j] of bones){
    if(i===0||j===0)continue;
    if(!visible(pose[i])||!visible(pose[j]))continue;
    const [x,y]=xy(pose[i]),[u,v]=xy(pose[j]);c.beginPath();c.moveTo(x,y);c.lineTo(u,v);c.stroke();
  }
  if(visible(pose[0])){
    const [nx,ny]=xy(pose[0]);
    let hx=nx,hy=ny,r=demo?33:player?15:20;
    if(!demo&&visible(pose[7])&&visible(pose[8])){
      const [ex,ey]=xy(pose[7]),[fx,fy]=xy(pose[8]);
      hx=(ex+fx)/2;hy=(ey+fy)/2;r=Math.max(8,Math.hypot(ex-fx,ey-fy)*.66);
    }
    if(visible(pose[11])&&visible(pose[12])){
      const [sx,sy]=xy(pose[11]),[tx,ty]=xy(pose[12]);
      c.beginPath();c.moveTo(hx,hy+r);c.lineTo((sx+tx)/2,(sy+ty)/2);c.stroke();
    }
    c.beginPath();c.arc(hx,hy,r,0,Math.PI*2);c.stroke();
  }
  for(const i of [11,12,13,14,15,16,23,24,25,26,27,28,31,32]){
    if(!visible(pose[i]))continue;
    const [x,y]=xy(pose[i]);c.beginPath();c.arc(x,y,demo?8:player?5.5:6,0,2*Math.PI);c.fill();
  }
  c.restore();
}
// Display coordinates are mirrored, but the original landmarks remain intact for scoring.
const cameraJointIds=[0,7,8,11,12,13,14,15,16,23,24,25,26,27,28,29,30,31,32];
const inFrame=p=>visible(p)&&p.x>=0&&p.x<=1&&p.y>=0&&p.y<=1;
function updateCameraPanels(status=stream?'active':'off'){
  playerPanels.forEach((panel,i)=>{
    const pose=playerPoses[i],active=status==='active';
    panel.state.textContent=status==='off'?'OFF':status==='error'?'ERRO':status==='connecting'?'...':'ATIVA';
    panel.placeholder.hidden=status!=='off';
    panel.label.textContent=status==='off'?'Câmera desligada':status==='connecting'?'Conectando...':status==='loading'?'Carregando IA...':status==='error'?'IA indisponível':!pose?'Aguardando corpo':Choreo.fullCameraBody(pose)?'Corpo detectado':'Afaste-se';
    panel.window.classList.toggle('has-pose',active&&!!pose);
  });
}
function assignPlayerPoses(landmarks,now){
  const next=Choreo.trackCameraPoses(landmarks,playerTracks,playerCount,{aspect:cameraAspect,now});
  playerPoses=next.poses;playerVisualPoses=next.visualPoses;playerTracks=next.tracks;
  lastCameraFrameAt=now;updateCameraPanels('active');
}
function resetPlayerTracking(){
  playerPoses=Array(4).fill(null);playerVisualPoses=Array(4).fill(null);playerTracks=Array(4).fill(null);cameraFrameState=Array(4).fill(null);
  lastCamTime=-1;lastCameraFrameAt=-Infinity;
}
function clearStaleCamera(now){
  if(!stream||now-lastCameraFrameAt<550)return;
  if(playerPoses.some(Boolean)||playerVisualPoses.some(Boolean)){
    playerPoses=Array(4).fill(null);playerVisualPoses=Array(4).fill(null);cameraFrameState=Array(4).fill(null);updateCameraPanels('active');
  }
}
function playerFrame(poses,w,h,aspect,previous=null){
  const joints=poses.filter(Boolean).flatMap(p=>cameraJointIds.map(i=>p[i]).filter(inFrame));if(!joints.length)return null;
  const xs=joints.map(p=>(1-p.x)*aspect),ys=joints.map(p=>p.y);
  let x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys);
  const bodyHeight=Math.max(.35,y1-y0);y0-=.085*bodyHeight;y1+=.045*bodyHeight;
  const targetX=(x0+x1)/2,targetY=(y0+y1)/2,spanX=Math.max(.3,x1-x0),spanY=Math.max(.43,y1-y0);
  const margin=Math.max(5,Math.min(w,h)*.09),targetScale=Math.max(1,Math.min((w-2*margin)/spanX,(h-2*margin)/spanY));
  const stable=previous&&previous.w===w&&previous.h===h&&Math.abs(previous.aspect-aspect)<.01;
  // Zoom out immediately to protect all joints, but zoom back in gradually to reduce jitter.
  const scale=stable?Math.min(targetScale,previous.scale*1.024):targetScale;
  const hw=(w/2-margin)/scale,hh=(h/2-margin)/scale;
  let cx=stable?previous.cx+(targetX-previous.cx)*.16:targetX,cy=stable?previous.cy+(targetY-previous.cy)*.16:targetY;
  cx=x1-hw<=x0+hw?clamp(cx,x1-hw,x0+hw):targetX;cy=y1-hh<=y0+hh?clamp(cy,y1-hh,y0+hh):targetY;
  return {scale,cx,cy,w,h,aspect,xy:p=>[w/2+((1-p.x)*aspect-cx)*scale,h/2+(p.y-cy)*scale]};
}
function drawPlayerCamera(){
  const pixelRatio=Math.min(2,Math.max(1,window.devicePixelRatio||1));
  for(let n=0;n<playerCount;n++){
    const {stage,canvas}=playerPanels[n],w=stage.clientWidth||canvas.clientWidth||120,h=stage.clientHeight||canvas.clientHeight||120;
    const bw=Math.max(1,Math.round(w*pixelRatio)),bh=Math.max(1,Math.round(h*pixelRatio));
    if(canvas.width!==bw||canvas.height!==bh){canvas.width=bw;canvas.height=bh;}
    const c=canvas.getContext('2d');c.setTransform(pixelRatio,0,0,pixelRatio,0,0);c.fillStyle='#000';c.fillRect(0,0,w,h);
    const p=playerVisualPoses[n],frame=playerFrame(p?[p]:[],w,h,cameraAspect,cameraFrameState[n]);
    if(!frame){cameraFrameState[n]=null;continue;}cameraFrameState[n]=frame;
    const xy=frame.xy,col=PLAYER_COLORS[n],stroke=clamp(Math.min(w,h)*.028,1.5,3.4),joint=stroke*.65;
    c.save();c.strokeStyle=col;c.fillStyle=col;c.lineWidth=stroke;c.lineCap='round';c.lineJoin='round';c.shadowColor=col;c.shadowBlur=stroke*.5;
    for(const [i,j] of bones){if(i===0||j===0||!inFrame(p[i])||!inFrame(p[j]))continue;const [x,y]=xy(p[i]),[u,v]=xy(p[j]);c.beginPath();c.moveTo(x,y);c.lineTo(u,v);c.stroke();}
    if(inFrame(p[0])){
      let [hx,hy]=xy(p[0]),r=Math.max(3,frame.scale*.034);
      if(inFrame(p[7])&&inFrame(p[8])){const [ex,ey]=xy(p[7]),[fx,fy]=xy(p[8]);hx=(ex+fx)/2;hy=(ey+fy)/2;r=Math.max(3,Math.hypot(ex-fx,ey-fy)*.62);}
      r=clamp(r,3,Math.max(4,Math.min(w,h)*.095));
      if(inFrame(p[11])&&inFrame(p[12])){const [x,y]=xy(p[11]),[u,v]=xy(p[12]);c.beginPath();c.moveTo(hx,hy+r);c.lineTo((x+u)/2,(y+v)/2);c.stroke();}
      c.beginPath();c.arc(hx,hy,r,0,2*Math.PI);c.stroke();
    }
    for(const i of [11,12,13,14,15,16,23,24,25,26,27,28,31,32]){if(!inFrame(p[i]))continue;const [x,y]=xy(p[i]);c.beginPath();c.arc(x,y,joint,0,2*Math.PI);c.fill();}
    c.restore();
  }
}
function unit(a,b,aspect){const x=(b.x-a.x)*aspect,y=b.y-a.y,m=Math.hypot(x,y);return m>.005?[x/m,y/m]:null;}
function angle(a,b,c,aspect){const u=unit(b,a,aspect),v=unit(b,c,aspect);return u&&v?Math.acos(clamp(u[0]*v[0]+u[1]*v[1],-1,1)):null;}
function scorePose(target,player,ta,pa,mirror){
  if(!target||!player)return null;
  if(mirror)target=target.map((_,i)=>{const p=target[opposite.get(i)??i];return p?{...p,x:1-p.x}:null;});
  let sum=0,weight=0,arm=0,leg=0;
  for(const [i,j,w] of limbs){
    if(![target[i],target[j],player[i],player[j]].every(visible))continue;
    const a=unit(target[i],target[j],ta),b=unit(player[i],player[j],pa);if(!a||!b)continue;
    const d=Math.acos(clamp(a[0]*b[0]+a[1]*b[1],-1,1));
    sum+=w*Math.max(0,1-d/(Math.PI*.75));weight+=w;
    if(i===11||i===12||i===13||i===14)arm++;if(i===23||i===24||i===25||i===26)leg++;
  }
  if(arm<2||leg<2)return null;
  for(const [i,j,k] of angles){
    if(![target[i],target[j],target[k],player[i],player[j],player[k]].every(visible))continue;
    const a=angle(target[i],target[j],target[k],ta),b=angle(player[i],player[j],player[k],pa);if(a===null||b===null)continue;
    sum+=.75*Math.max(0,1-Math.abs(a-b)/(Math.PI*.75));weight+=.75;
  }
  return weight?clamp(sum/weight,0,1):null;
}
function evaluate(t){
  if(!stream)return;const beat=Math.floor(t*2);
  for(let i=0;i<playerCount;i++){
    const target=mode==='video'?Choreo.sampleReference(activeAnalysis,t,i):referencePose;
    const sc=playerScores[i],result=Choreo.fullCameraBody(playerPoses[i])?scorePose(target,playerPoses[i],referenceAspect,cameraAspect,$('mirror').checked):null;
    if(result===null){sc.grade='Sem pose';sc.detail=!target?'Referência indisponível neste trecho':'Mostre o corpo inteiro';sc.combo=0;renderScore(i);continue;}
    sc.samples++;sc.total+=result;const percent=Math.round(result*100);
    sc.grade=result>=.9?'Excelente!':result>=.75?'Ótimo!':result>=.6?'Bom!':result>=.4?'Regular':'Tente de novo';sc.detail=percent+'% neste movimento';
    if(beat!==sc.lastBeat){sc.lastBeat=beat;sc.combo=result>=.75?sc.combo+1:0;sc.points+=Math.round(100*result);}
    renderScore(i);
  }
}
function infer(now){
  if(now-lastInference<85)return;lastInference=now;
  try{
    if(stream&&playerModel&&!modelPromise&&playerModelCount===playerCount&&cam.readyState>=2&&cam.currentTime!==lastCamTime){
      lastCamTime=cam.currentTime;cameraAspect=cam.videoWidth/cam.videoHeight||4/3;
      assignPlayerPoses(playerModel.detectForVideo(cam,now).landmarks,now);
    }
    if(mode==='video'&&activeAnalysis&&ref.readyState>=2&&ref.currentTime!==lastRefTime){
      lastRefTime=ref.currentTime;referenceAspect=ref.videoWidth/ref.videoHeight||4/3;
      referencePose=Choreo.sampleReference(activeAnalysis,ref.currentTime,0);
      $('moveLabel').textContent=referencePose?'Coreografia analisada • '+activeAnalysis.summary.coaches+' referência(s)':'Sem pose de referência neste trecho';
    }
  }catch(error){if(!inferenceError){inferenceError=true;console.error(error);notice('Erro na detecção corporal. Tente recarregar a página ou abrir em Chrome/Edge.',true);}}
}
function loop(now){
  if($('gameView').hidden){lastTick=now;requestAnimationFrame(loop);return;}
  if(playing&&mode==='demo'){demoTime=Math.min(DEMO_LENGTH,demoTime+Math.min((now-lastTick)/1000,.15));if(demoTime>=DEMO_LENGTH)finish();}
  lastTick=now;
  if(mode==='demo'){referenceAspect=4/3;referencePose=demoPose(demoTime);}
  infer(now);clearStaleCamera(now);
  if(mode==='demo')draw(refCanvas,referencePose,referenceAspect,'#ffd0e6',false,true,true);
  else if(mode==='video'&&referenceSkeleton.checked){
    const count=activeAnalysis?.summary.coaches||0;
    if(!count)draw(refCanvas,null,referenceAspect,'#ffd0e6',false,false,true);
    else for(let i=0;i<count;i++)draw(refCanvas,Choreo.sampleReference(activeAnalysis,current(),i),referenceAspect,PLAYER_COLORS[i],false,false,true,i===0);
  }
  else refCanvas.getContext('2d').clearRect(0,0,refCanvas.width,refCanvas.height);
  drawPlayerCamera();
  if(mode!=='youtube'&&playing&&current()-lastEvaluation>=.10){lastEvaluation=current();evaluate(current());}
  updateTime();requestAnimationFrame(loop);
}
window.addEventListener('pagehide',()=>stream?.getTracks().forEach(t=>t.stop()));
requestAnimationFrame(loop);


const httpMode=location.protocol==='http:'||location.protocol==='https:';
const SONG_KEY='camiliDance.youtubeSongs.v1';
const DEFAULT_YOUTUBE=[];
const DEMO_SONG={type:'demo',title:'Demonstração',description:'Aquecimento • 24 segundos • Com pontuação'};
let localSongs=[],sessionSongs=[],youtubeSongs=loadYoutubeSongs(),libraryFetch=null;
let batch=null,scanRequested=false,openingSong=false,importing=false;
const analysisFailures=new Map();
const songKey=s=>s.fingerprint||s.url;
const libraryBusy=()=>!!batch||scanRequested||openingSong||importing;
const allLocalSongs=()=>[...localSongs,...sessionSongs];
let youtubePlayer=null,youtubeGeneration=0;
function parseYoutubeId(input){
  const raw=String(input||'').trim();
  if(/^[A-Za-z0-9_-]{11}$/.test(raw))return raw;
  try{
    const url=new URL(raw),host=url.hostname.toLowerCase();let id=null;
    if(!['http:','https:'].includes(url.protocol))return null;
    if(host==='youtu.be'||host==='www.youtu.be')id=url.pathname.split('/')[1];
    else if(['youtube.com','www.youtube.com','m.youtube.com','music.youtube.com','youtube-nocookie.com','www.youtube-nocookie.com'].includes(host)){
      if(url.pathname==='/watch')id=url.searchParams.get('v');
      else if(/^\/(shorts|embed|live)\//.test(url.pathname))id=url.pathname.split('/')[2];
    }
    return /^[A-Za-z0-9_-]{11}$/.test(id||'')?id:null;
  }catch{return null;}
}
function loadYoutubeSongs(){
  try{
    const stored=localStorage.getItem(SONG_KEY);if(stored===null)return DEFAULT_YOUTUBE.map(s=>({...s}));
    const value=JSON.parse(stored);if(!Array.isArray(value))return DEFAULT_YOUTUBE.map(s=>({...s}));
    return value.filter(s=>parseYoutubeId(s.id)===s.id&&typeof s.title==='string'&&s.title.trim()).map(s=>({id:s.id,title:s.title.trim().slice(0,100)}));
  }catch{return DEFAULT_YOUTUBE.map(s=>({...s}));}
}
function saveYoutubeSongs(){try{localStorage.setItem(SONG_KEY,JSON.stringify(youtubeSongs));return true;}catch{return false;}}
function el(tag,cls,label){const n=document.createElement(tag);if(cls)n.className=cls;if(label!==undefined)n.textContent=label;return n;}
function renderSongs(){
  const grid=$('songGrid'),query=$('songSearch').value.trim().toLocaleLowerCase('pt-BR');grid.replaceChildren();
  const songs=[...allLocalSongs().map(s=>({...s,type:'local',description:s.analysis?(s.analysis.coaches?s.analysis.coaches+' dançarino(s) • '+Math.round(s.analysis.coverage*100)+'% de cobertura':'Sem poses confiáveis • prática livre'):'Vídeo local'})),...youtubeSongs.map(s=>({...s,type:'youtube',description:'YouTube • Prática livre'})),DEMO_SONG];
  const filtered=songs.filter(s=>s.title.toLocaleLowerCase('pt-BR').includes(query));
  $('songCount').textContent=filtered.length+' '+(filtered.length===1?'opção':'opções');$('emptySongs').hidden=filtered.length!==0;
  for(const song of filtered){
    const card=el('article','song-card'),cover=el('div','song-cover '+(song.type==='demo'?'demo-cover':song.type==='local'?'local-cover':''));
    cover.append(el('span','cover-icon',song.type==='youtube'?'▶':song.type==='demo'?'♬':'♫'));
    if(song.type==='youtube'){
      const image=el('img');image.alt='';image.loading='lazy';image.src='https://i.ytimg.com/vi/'+song.id+'/hqdefault.jpg';
      image.onerror=()=>image.remove();cover.append(image);
    }
    const info=el('div','song-info'),title=el('h3','',song.title),desc=el('p','song-description',song.description),actions=el('div','song-actions');
    const local=song.type==='local',key=songKey(song),working=local&&batch?.current===key,queued=local&&batch?.keys.has(key)&&!song.analysis&&!analysisFailures.has(key);
    const error=local&&analysisFailures.get(key),ready=local&&!!song.analysis;
    const play=el('button','button primary',local&&!ready?(working?'Analisando...':error?'Tentar novamente':queued?'Aguardando...':'Analisar'):'▶ Dançar');
    play.type='button';play.disabled=libraryBusy();play.onclick=()=>song.type==='youtube'?openYoutubeSong(song):local?(ready?openReadySong(song):refreshAndAnalyze()):openDemo();
    actions.append(play);
    info.append(title);
    if(local){
      const state=ready?(song.analysis.quality==='insuficiente'?'Pronta para prática':'Pronta'):working?'Em análise':error?'Não foi possível analisar':queued?'Na fila':'Análise pendente';
      const badge=el('span','song-status '+(ready?'ready':working?'working':error?'failed':''),state);if(error)badge.title=error;
      info.append(badge);
    }
    if(song.type==='youtube'){
      const remove=el('button','button text song-remove','×');remove.type='button';remove.title='Remover da biblioteca';remove.setAttribute('aria-label','Remover '+song.title);
      remove.onclick=()=>{youtubeSongs=youtubeSongs.filter(item=>item.id!==song.id);saveYoutubeSongs();renderSongs();};actions.append(remove);
    }
    info.append(desc,actions);card.append(cover,info);grid.append(card);
  }
}
function updateLibraryControls(){
  $('refreshSongs').disabled=libraryBusy()||!!libraryFetch;
  $('refreshSongs').textContent=batch?'Analisando...':scanRequested||libraryFetch?'Atualizando...':'Atualizar biblioteca';
  $('menuFile').disabled=libraryBusy();
  $('cancelLibraryAnalysis').hidden=!batch;
  $('cancelLibraryAnalysis').disabled=!!batch?.controller.signal.aborted;
  $('cancelLibraryAnalysis').textContent=batch?.controller.signal.aborted?'Cancelando...':'Cancelar';
}
async function refreshLibrary(silent=false){
  if(!httpMode)return true;
  if(libraryFetch)return libraryFetch;
  libraryFetch=(async()=>{
    try{
      const response=await fetch('/api/songs',{cache:'no-store'});if(!response.ok)throw Error('Não foi possível ler a biblioteca.');
      const data=await response.json();
      const nextSongs=Array.isArray(data)?data.filter(s=>typeof s.title==='string'&&typeof s.filename==='string').map(s=>({title:s.title,filename:s.filename,url:'/media/'+encodeURIComponent(s.filename),fingerprint:s.fingerprint,analysis:s.analysis})):[]; 
      const changed=JSON.stringify(localSongs)!==JSON.stringify(nextSongs);localSongs=nextSongs;$('localServerNotice').hidden=true;
      if(changed)renderSongs();return true;
    }catch(e){console.warn(e);$('localServerNotice').hidden=false;return false;}
  })();
  updateLibraryControls();
  try{return await libraryFetch;}finally{libraryFetch=null;updateLibraryControls();}
}
function menuStatus(message,error=false){const status=$('addSongStatus');status.textContent=message;status.classList.toggle('error',error);}
$('addSongForm').onsubmit=e=>{
  e.preventDefault();const title=$('songTitle').value.trim(),id=parseYoutubeId($('songUrl').value);
  if(!title||!id){menuStatus('Informe um nome e um link de vídeo válido do YouTube.',true);return;}
  if(youtubeSongs.some(s=>s.id===id)){menuStatus('Esse vídeo já está no seu menu.',true);return;}
  youtubeSongs.push({title:title.slice(0,100),id});const saved=saveYoutubeSongs();$('songTitle').value='';$('songUrl').value='';$('songSearch').value='';renderSongs();menuStatus(saved?'Música adicionada à biblioteca.':'Música adicionada nesta sessão; o navegador não permitiu salvar.',!saved);
};
$('songSearch').addEventListener('input',renderSongs);$('refreshSongs').onclick=()=>refreshAndAnalyze();
$('menuFile').onchange=async e=>{const file=e.target.files[0];e.target.value='';if(file)await importLocalFile(file);};
function stopCamera(){if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;}cam.srcObject=null;resetPlayerTracking();updateCameraPanels('off');$('camToggle').textContent='Ativar câmera';}
function closeYoutube(){youtubeGeneration++;if(youtubePlayer){try{youtubePlayer.destroy();}catch{}youtubePlayer=null;}$('youtubeLayer').replaceChildren();}
function clearReference(){closeYoutube();ref.pause();ref.hidden=true;ref.removeAttribute('src');ref.load();if(fileURL)URL.revokeObjectURL(fileURL);fileURL=null;activeAnalysis=null;referencePose=null;lastRefTime=-1;}
function showGame(){ $('menuView').hidden=true;$('gameView').hidden=false;$('backToMenu').hidden=false;$('engineStatus').hidden=false;window.scrollTo(0,0); }
function setMode(newMode){
  mode=newMode;const yt=mode==='youtube';$('refStage').classList.toggle('youtube-mode',yt);$('youtubeLayer').hidden=!yt;refCanvas.hidden=yt;$('moveLabel').hidden=yt;$('transport').hidden=yt;updatePlayerLayout();$('practiceMessage').hidden=!yt;$('openYouTube').hidden=!yt;$('mirrorSwitch').hidden=yt;$('skeletonSwitch').hidden=yt;$('export').hidden=yt;updateReferenceView();
}
function showMenu(){setPlaying(false);clearReference();stopCamera();setMode('demo');$('gameView').hidden=true;$('menuView').hidden=false;$('backToMenu').hidden=true;$('engineStatus').hidden=true;window.scrollTo(0,0);if(!importing)refreshLibrary();}
$('backToMenu').onclick=showMenu;
function openDemo(){if($('gameView').hidden){playerCount=1;$('playerCount').value='1';resetPlayerTracking();}setPlaying(false);clearReference();setMode('demo');showGame();reset();loadedName='Demonstração';$('sourceName').textContent=loadedName;$('referenceState').textContent='DEMO';updateTime();notice('Demonstração original de 24 segundos. Repita os movimentos do boneco.');}
function openLocalSource(url,title,isObjectURL,analysis){
  setPlaying(false);clearReference();activeAnalysis=analysis;setMode('video');showGame();reset();
  if(isObjectURL)fileURL=url;loadedName=title;referenceAspect=analysis.aspect;ref.src=url;ref.hidden=false;ref.load();
  $('sourceName').textContent=title;$('referenceState').textContent='ANALISADO';$('moveLabel').textContent='Coreografia analisada';
  notice(analysis.summary.quality==='insuficiente'?'Poucas poses confiáveis. A pontuação pode ser limitada.':'Coreografia pronta! Ative a câmera. Cada jogador recebe sua própria pontuação.');
}
async function importLocalFile(file){
  if(libraryBusy())return;
  importing=true;showMenu();updateLibraryControls();renderSongs();
  try{
    if(httpMode){
      setLibraryStatus('Importando vídeo...',0);
      const response=await fetch('/api/import',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Camili-Import':'1','X-Video-Name':encodeURIComponent(file.name)},body:file});
      if(!response.ok)throw Error(await response.text());
      const song=await response.json();
      if(libraryFetch)await libraryFetch;
      if(!localSongs.some(x=>x.filename===song.filename))localSongs.push(song);
    }else sessionSongs.push({url:URL.createObjectURL(file),title:file.name,objectURL:true,analysis:null});
  }catch(error){
    console.warn(error);sessionSongs.push({url:URL.createObjectURL(file),title:file.name,objectURL:true,analysis:null});
  }finally{importing=false;updateLibraryControls();renderSongs();}
  await refreshAndAnalyze();
}
const analysisVideo=$('analysisVideo');
function clearAnalysisVideo(){
  analysisVideo.pause();analysisVideo.removeAttribute('src');analysisVideo.load();
}
function waitVideo(video,event,signal,action){
  return new Promise((resolve,reject)=>{
    if(signal.aborted)return reject(new DOMException('Cancelado','AbortError'));
    const abort=()=>finish(new DOMException('Cancelado','AbortError')),fail=()=>finish(Error('Não foi possível decodificar o vídeo. Tente MP4 ou WebM.'));
    const done=()=>finish(),timer=setTimeout(()=>finish(Error('O vídeo demorou demais para responder. Tente novamente.')),20000);
    function finish(error){clearTimeout(timer);signal.removeEventListener('abort',abort);video.removeEventListener(event,done);video.removeEventListener('error',fail);error?reject(error):resolve();}
    video.addEventListener(event,done,{once:true});video.addEventListener('error',fail,{once:true});signal.addEventListener('abort',abort,{once:true});
    try{action?.();}catch(error){finish(error);}
  });
}
async function seekAnalysis(t,signal){
  if(Math.abs(analysisVideo.currentTime-t)<.0001&&analysisVideo.readyState>=2&&!analysisVideo.seeking)return;
  await waitVideo(analysisVideo,'seeked',signal,()=>{analysisVideo.currentTime=t;});
  if(analysisVideo.readyState<2)await waitVideo(analysisVideo,'loadeddata',signal);
}
const analysisEndpoint=song=>song.filename&&song.fingerprint?'/api/analysis?file='+encodeURIComponent(song.filename):null;
async function loadSavedAnalysis(song,signal){
  if(song.data)return song.data;
  const endpoint=analysisEndpoint(song);if(!endpoint)return null;
  const response=await fetch(endpoint,{cache:'no-store',signal});
  if(response.status===404)return null;
  if(!response.ok)throw Error('Não foi possível carregar a análise salva.');
  const data=await response.json();
  return data.format===Choreo.ANALYSIS_FORMAT&&data.fingerprint===song.fingerprint&&data.summary&&data.frames?.length?data:null;
}
async function analyzeSong(song,onProgress,signal){
  let detector=null;
  try{
    signal.throwIfAborted();onProgress(0);
    if(!song.objectURL&&!analysisEndpoint(song))throw Error('Reinicie o servidor pelo iniciar.cmd para salvar análises.');
    const existing=await loadSavedAnalysis(song,signal);
    if(existing){onProgress(1);return existing;}
    await waitVideo(analysisVideo,'loadeddata',signal,()=>{analysisVideo.src=song.url;analysisVideo.load();});
    const duration=analysisVideo.duration,aspect=analysisVideo.videoWidth/analysisVideo.videoHeight;
    if(!Number.isFinite(duration)||duration<=0||duration>1200||!Number.isFinite(aspect)||aspect<.15||aspect>5)throw Error('Use um vídeo válido de até 20 minutos.');
    await loadRuntime();signal.throwIfAborted();detector=await makeDetector(Choreo.MAX_DANCERS);signal.throwIfAborted();
    const fps=Choreo.ANALYSIS_FPS,total=Math.ceil(duration*fps),frames=[];let centers=Array(Choreo.MAX_DANCERS).fill(null);
    for(let i=0;i<total;i++){
      signal.throwIfAborted();const t=i/fps;await seekAnalysis(t,signal);signal.throwIfAborted();
      const output=detector.detectForVideo(analysisVideo,t*1000);
      const tracked=Choreo.associatePoses(output.landmarks,centers,Choreo.MAX_DANCERS,{aspect,requireComplete:true});centers=tracked.centers;
      frames.push({t,poses:tracked.poses.map(Choreo.compactPose)});
      if(i%4===0||i===total-1){onProgress(.98*(i+1)/total);await new Promise(r=>setTimeout(r,0));}
    }
    signal.throwIfAborted();
    const data={format:Choreo.ANALYSIS_FORMAT,fingerprint:song.fingerprint||null,fps,duration,aspect,frames,summary:Choreo.summarizeFrames(frames)};
    const endpoint=analysisEndpoint(song);
    if(endpoint){
      const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Camili-Analysis':'1'},body:JSON.stringify(data),signal});
      if(!response.ok)throw Error('Não foi possível salvar a análise. Atualize e tente novamente.');
      data.summary=(await response.json()).summary;
    }
    signal.throwIfAborted();onProgress(1);return data;
  }finally{detector?.close?.();clearAnalysisVideo();}
}
function setLibraryStatus(message,value,kind=''){
  const panel=$('libraryAnalysis');
  panel.hidden=false;panel.classList.toggle('done',kind==='done');panel.classList.toggle('error',kind==='error');
  $('libraryAnalysisStatus').textContent=message;$('libraryAnalysisProgress').value=value;
  $('libraryAnalysisPercent').textContent=Math.round(value)+'%';
}
function applyAnalysis(song,data){
  const item=allLocalSongs().find(s=>songKey(s)===songKey(song));
  if(item){item.analysis=data.summary;if(item.objectURL)item.data=data;}
  analysisFailures.delete(songKey(song));
}
async function refreshAndAnalyze(){
  if(libraryBusy())return;
  scanRequested=true;setLibraryStatus('Atualizando biblioteca...',0);updateLibraryControls();renderSongs();
  try{
    const listed=await refreshLibrary();
    const candidates=listed?allLocalSongs():sessionSongs;
    const pending=candidates.filter(song=>!song.analysis);
    if(!pending.length){
      setLibraryStatus(listed?'Biblioteca atualizada • '+candidates.filter(s=>s.analysis).length+' pronta(s)':'Não foi possível atualizar a biblioteca.',listed?100:0,listed?'done':'error');return;
    }
    await runLibraryBatch(pending);
  }finally{scanRequested=false;updateLibraryControls();renderSongs();}
}
async function runLibraryBatch(songs){
  const controller=new AbortController();
  const job={controller,keys:new Set(songs.map(songKey)),current:null};batch=job;
  songs.forEach(s=>analysisFailures.delete(songKey(s)));
  updateLibraryControls();renderSongs();
  let result;
  try{
    // Keep gameplay off during decoding so the reference and camera models do not compete for GPU.
    if(modelPromise)await modelPromise;
    playerModel?.close?.();playerModel=null;playerModelCount=0;
    result=await Choreo.runAnalysisQueue(songs,{
      signal:controller.signal,analyze:analyzeSong,
      onStart(song,index,total){job.current=songKey(song);setLibraryStatus('Analisando músicas: '+(index+1)+' de '+total,100*index/total);renderSongs();},
      onProgress(_song,fraction,finished,total){
        const value=100*(finished+fraction)/total;$('libraryAnalysisProgress').value=value;$('libraryAnalysisPercent').textContent=Math.round(value)+'%';
      },
      onSuccess(song,data){applyAnalysis(song,data);job.current=null;renderSongs();},
      onFailure(song,error){console.warn('Falha na análise:',song.title,error);analysisFailures.set(songKey(song),error.message||'Falha na análise.');job.current=null;renderSongs();}
    });
    const {succeeded,failed,total,cancelled,finished}=result;
    if(cancelled)setLibraryStatus('Análise cancelada • '+succeeded+' pronta(s)',100*finished/total,'');
    else if(failed)setLibraryStatus(succeeded+' pronta(s) • '+failed+' com erro. Atualize para tentar novamente.',100,'error');
    else setLibraryStatus(succeeded+' música(s) pronta(s) para dançar!',100,'done');
  }catch(error){console.error(error);setLibraryStatus('Não foi possível concluir a análise. Atualize para tentar novamente.',0,'error');}
  finally{if(batch===job)batch=null;updateLibraryControls();renderSongs();}
}
$('cancelLibraryAnalysis').onclick=()=>{batch?.controller.abort();updateLibraryControls();};
async function openReadySong(song){
  if(libraryBusy())return;
  openingSong=true;updateLibraryControls();renderSongs();
  try{
    const data=await loadSavedAnalysis(song);
    if(!data)throw Error('A análise não está mais disponível. Atualize a biblioteca.');
    playerCount=Math.max(1,Math.min(4,data.summary.coaches||1));$('playerCount').value=String(playerCount);
    resetPlayerTracking();openLocalSource(song.url,song.title,false,data);
  }catch(error){
    console.warn(error);const item=allLocalSongs().find(s=>songKey(s)===songKey(song));
    if(item)item.analysis=null;
    setLibraryStatus('Não foi possível abrir a análise. Atualize a biblioteca.',0,'error');
  }finally{openingSong=false;updateLibraryControls();renderSongs();}
}
window.addEventListener('pagehide',()=>batch?.controller.abort());
let apiPromise=null;
function loadYoutubeAPI(){
  if(window.YT?.Player)return Promise.resolve(window.YT);
  if(apiPromise)return apiPromise;
  apiPromise=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='https://www.youtube.com/iframe_api';
    const timer=setTimeout(()=>reject(Error('API do YouTube indisponível')),10000);window.onYouTubeIframeAPIReady=()=>{clearTimeout(timer);resolve(window.YT);};script.onerror=()=>{clearTimeout(timer);reject(Error('API do YouTube indisponível'));};document.head.append(script);
  }).catch(error=>{apiPromise=null;throw error;});return apiPromise;
}
function youtubeFallback(song,message,localOnly=false){
  const box=el('div','youtube-fallback'),heading=el('strong','',localOnly?'Use o inicializador':'Vídeo indisponível neste player'),body=el('p','',message),link=el('a','button secondary','Abrir no YouTube');
  link.href='https://www.youtube.com/watch?v='+song.id;link.target='_blank';link.rel='noopener';box.append(heading,body,link);$('youtubeLayer').replaceChildren(box);
}
function openYoutubeSong(song){
  playerCount=1;$('playerCount').value='1';resetPlayerTracking();
  setPlaying(false);clearReference();setMode('youtube');showGame();resetScore();loadedName=song.title;$('sourceName').textContent=song.title;$('referenceState').textContent='YOUTUBE';$('openYouTube').href='https://www.youtube.com/watch?v='+song.id;
  notice('Prática livre: ative sua câmera e dê play no vídeo. A imagem da webcam não é exibida.');
  if(!httpMode){youtubeFallback(song,'Feche este arquivo e execute iniciar.cmd para abrir pelo servidor local e incorporar o vídeo.',true);return;}
  const generation=youtubeGeneration,iframe=el('iframe');iframe.title='Coreografia: '+song.title;iframe.id='youtubePlayerFrame';iframe.allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen';iframe.allowFullscreen=true;iframe.referrerPolicy='strict-origin-when-cross-origin';
  iframe.src='https://www.youtube.com/embed/'+song.id+'?enablejsapi=1&playsinline=1&origin='+encodeURIComponent(location.origin);
  $('youtubeLayer').append(iframe);
  loadYoutubeAPI().then(YT=>{
    if(generation!==youtubeGeneration||mode!=='youtube')return;
    youtubePlayer=new YT.Player(iframe,{events:{onError:event=>{
      if(generation!==youtubeGeneration)return;const messages={100:'O vídeo foi removido ou está privado.',101:'O proprietário não permite reprodução incorporada.',150:'O proprietário não permite reprodução incorporada.',153:'O YouTube recusou a identificação do player. Abra o jogo pelo iniciar.cmd.'};
      notice(messages[event.data]||'O YouTube não conseguiu reproduzir este vídeo. Use o link original.',true);
    }}});
  }).catch(()=>{if(generation===youtubeGeneration&&mode==='youtube')notice('Use os controles do próprio vídeo. Se ele não abrir, utilize o link original.',false);});
}
$('localServerNotice').hidden=httpMode;
renderSongs();refreshLibrary();
if(httpMode){
  const checkLibrary=()=>{if(!libraryBusy()&&!document.hidden&&!$('menuView').hidden)refreshLibrary(true);};
  setInterval(checkLibrary,5000);
  document.addEventListener('visibilitychange',checkLibrary);
}

function updatePlayerLayout(){
  const duet=playerCount>1,yt=mode==='youtube';$('scoreStats').hidden=yt||duet;$('duetStats').hidden=yt||!duet;
  $('duetCard3').hidden=playerCount<3;$('duetCard4').hidden=playerCount<4;
  $('cameraGrid').setAttribute('data-players',String(playerCount));$('cameraGrid').classList.toggle('camera-expanded',cameraExpanded);
  playerPanels.forEach((panel,i)=>{panel.window.hidden=i>=playerCount;panel.title.textContent='Jogador '+(i+1);});
  updateCameraPanels(stream?'active':'off');
  $('cameraSize').textContent=cameraExpanded?'Reduzir janelas':'Ampliar janelas';$('cameraSize').setAttribute('aria-pressed',String(cameraExpanded));
}
$('cameraSize').onclick=()=>{cameraExpanded=!cameraExpanded;updatePlayerLayout();};
$('playerCount').onchange=async e=>{
  const desired=Math.max(1,Math.min(4,Number(e.target.value)||1));if(desired===playerCount)return;
  playerCount=desired;if(playing)setPlaying(false);resetPlayerTracking();resetScore();updatePlayerLayout();
  if(mode!=='youtube'){demoTime=0;if(mode==='video'&&Number.isFinite(ref.duration))ref.currentTime=0;referencePose=null;lastRefTime=-1;updateTime();}
  if(stream){updateCameraPanels('loading');$('playerCount').disabled=true;if(!await ensureModels())updateCameraPanels('error');$('playerCount').disabled=playing;}
  notice(playerCount>1?'Modo grupo: fiquem lado a lado, com o corpo inteiro na câmera. Cada jogador tem uma cor.':'Modo individual. Posicione seu corpo inteiro na câmera.');
};
updatePlayerLayout();
