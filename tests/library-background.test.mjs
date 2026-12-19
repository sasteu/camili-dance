import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import * as Choreo from '../public/choreography-core.js';
import { validateAnalysis } from '../server.mjs';

// Minimal DOM/media simulation: no real videos, camera, downloads, or model calls.
class Element extends EventTarget {
  constructor(id){super();this.id=id;this.children=[];this.style={};this.hidden=false;this.disabled=false;this.value='';this.textContent='';this.readyState=2;this.duration=.5;this.videoWidth=1280;this.videoHeight=720;this._time=0;this._src='';this.classList={toggle(){}};}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  setAttribute(){}
  removeAttribute(name){if(name==='src')this._src='';}
  pause(){}
  load(){this._time=0;if(this._src)setTimeout(()=>this.dispatchEvent(new Event('loadeddata')),0);}
  set currentTime(t){this._time=t;setTimeout(()=>this.dispatchEvent(new Event('seeked')),0);}
  get currentTime(){return this._time;}
  set src(url){this._src=url;this._time=0;}
  get src(){return this._src;}
}
function pose(x){const p=Array.from({length:33},()=>({x,y:.5,visibility:1}));for(const [i,dx,dy] of [[11,-.03,-.1],[12,.03,-.1],[13,-.06,-.05],[14,.06,-.05],[15,-.08,.02],[16,.08,.02],[23,-.025,.08],[24,.025,.08],[25,-.04,.2],[26,.04,.2],[27,-.04,.36],[28,.04,.36]])p[i]={x:x+dx,y:.5+dy,visibility:1};return p;}
test('click Atualizar biblioteca analyzes only pending songs, retains menu, and reuses cache',async()=>{
  const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  const source=(await readFile(new URL('../public/app.js',import.meta.url),'utf8')).replace(/^import .*?;\r?\n/,'');
  const elements=new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],new Element(m[1])]));
  const get=id=>{assert.ok(elements.has(id),'Missing DOM id '+id);return elements.get(id);};
  get('gameView').hidden=true;
  get('libraryAnalysis').hidden=true;
  assert.ok(!html.includes('id="analysisView"'));
  const rows=['ready','new-one','new-two'].map(name=>({filename:name+'.mp4',title:name,fingerprint:name,analysis:null}));
  const saved=new Map(),posts=[],decoded=[];
  const frames=Array.from({length:4},(_,i)=>({t:i/8,poses:[Choreo.compactPose(pose(.5)),null,null,null]}));
  const cached=validateAnalysis({format:Choreo.ANALYSIS_FORMAT,fingerprint:'ready',fps:8,duration:.5,aspect:16/9,frames},'ready');
  rows[0].analysis=cached.summary;saved.set(rows[0].filename,cached);
  const fetch=async(url,options={})=>{
    if(options.signal?.aborted)throw new DOMException('Aborted','AbortError');
    if(url==='/api/songs')return Response.json(rows);
    if(url.startsWith('/api/analysis?file=')){
      const filename=new URL(url,'http://localhost').searchParams.get('file');
      if(options.method==='POST'){
        const song=rows.find(r=>r.filename===filename),data=validateAnalysis(JSON.parse(options.body),song.fingerprint);
        posts.push(filename);saved.set(filename,data);song.analysis=data.summary;
        return Response.json({summary:data.summary});
      }
      return saved.has(filename)?Response.json(saved.get(filename)):new Response('',{status:404});
    }
    throw Error('Unexpected fetch '+url);
  };
  const mockModel={detectForVideo(video){assert.equal(get('menuView').hidden,false);assert.equal(get('gameView').hidden,true);decoded.push(video.src);return {landmarks:[pose(.5)]};},close(){}};
  const context=vm.createContext({
    Choreo,document:{getElementById:get,createElement:tag=>new Element(tag),addEventListener(){},hidden:false},
    window:{addEventListener(){},scrollTo(){}},
    location:{protocol:'http:',origin:'http://localhost'},
    localStorage:{getItem(){return null;},setItem(){}},
    fetch,console,AbortController,DOMException,setTimeout,clearTimeout,requestAnimationFrame(){},setInterval(){},
    mockModel
  });
  vm.runInContext(source+'\nvisionLib={PoseLandmarker:{createFromOptions:async()=>mockModel}};visionFiles={};',context);
  await vm.runInContext('refreshLibrary()',context);
  await get('refreshSongs').onclick();
  assert.deepEqual(posts,['new-one.mp4','new-two.mp4']);
  assert.ok(decoded.length>0);assert.ok(decoded.every(src=>!src.includes('ready')));
  assert.equal(get('menuView').hidden,false);assert.equal(get('gameView').hidden,true);
  assert.equal(get('libraryAnalysisProgress').value,100);
  assert.match(get('libraryAnalysisStatus').textContent,/2 .*pronta/);
  await get('refreshSongs').onclick();
  assert.deepEqual(posts,['new-one.mp4','new-two.mp4']);
  assert.match(get('libraryAnalysisStatus').textContent,/3 pronta/);
  // Start a ready song directly, without a preview or another model pass.
  await vm.runInContext('openReadySong(localSongs[0])',context);
  assert.equal(get('gameView').hidden,false);
  assert.equal(get('menuView').hidden,true);
  assert.deepEqual(posts,['new-one.mp4','new-two.mp4']);
  // Corner windows always follow the chosen player count, not the maximum.
  const panelIds=['cameraWindow','cameraWindow2','cameraWindow3','cameraWindow4'];
  assert.deepEqual(panelIds.map(id=>get(id).hidden),[false,true,true,true]);
  for(let count=2;count<=4;count++){
    await get('playerCount').onchange({target:{value:String(count)}});
    assert.deepEqual(panelIds.map((id,i)=>get(id).hidden),panelIds.map((_,i)=>i>=count));
  }
  await get('playerCount').onchange({target:{value:'1'}});
  assert.deepEqual(panelIds.map(id=>get(id).hidden),[false,true,true,true]);
});
