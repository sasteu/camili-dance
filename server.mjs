import http from 'node:http';
import { readFile, readdir, stat, realpath, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { randomUUID, createHash } from 'node:crypto';
import { ANALYSIS_FORMAT, ANALYSIS_FPS, MAX_DANCERS, summarizeFrames } from './public/choreography-core.js';

const root = fileURLToPath(new URL('./public/', import.meta.url));
const musicRoot = fileURLToPath(new URL('./musicas/', import.meta.url));
const pages = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css', '/choreography-core.js': 'choreography-core.js' };
const types = { '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime','.m4v':'video/mp4','.ogv':'video/ogg' };
const videoExtensions = new Set(['.mp4','.webm','.mov','.m4v','.ogv']);
const titleFromName = name => path.basename(name,path.extname(name)).replace(/[_]+/g,' ').replace(/\s+/g,' ').trim();

export async function listSongs(directory=musicRoot) {
  await mkdir(directory,{recursive:true});
  const entries = await readdir(directory,{withFileTypes:true});
  const songs=await Promise.all(entries.filter(e=>e.isFile()&&videoExtensions.has(path.extname(e.name).toLowerCase())).map(async e=>{
    try{const record=await videoRecord(e.name,directory);const files=analysisFiles(record,directory);
      try{await stat(files.data);record.analysis=JSON.parse(await readFile(files.summary,'utf8'));}catch{record.analysis=null;}
      return record;
    }catch{return null;}
  }));
  return songs.filter(Boolean).sort((a,b)=>a.title.localeCompare(b.title,'pt-BR'));
}
async function videoRecord(filename,directory=musicRoot){
  if(!filename||/[\\/:]/.test(filename)||!videoExtensions.has(path.extname(filename).toLowerCase()))throw Error('Invalid filename');
  const dir=await realpath(directory),actual=await realpath(path.join(dir,filename)),info=await stat(actual);
  if(path.dirname(actual)!==dir||!info.isFile())throw Error('Invalid video');
  const fingerprint=createHash('sha256').update(JSON.stringify([ANALYSIS_FORMAT,filename,info.size,info.mtimeMs])).digest('hex');
  return {title:titleFromName(filename),filename,url:'/media/'+encodeURIComponent(filename),fingerprint};
}
function analysisFiles(record,directory=musicRoot){
  const dir=path.join(directory,'.analises');
  return {dir,data:path.join(dir,record.fingerprint+'.json'),summary:path.join(dir,record.fingerprint+'.summary.json')};
}
export function validateAnalysis(raw,fingerprint){
  const {format,fps,duration,aspect,frames}=raw||{};
  if(format!==ANALYSIS_FORMAT||raw.fingerprint!==fingerprint||fps!==ANALYSIS_FPS||!Number.isFinite(duration)||duration<=0||duration>1200||!Number.isFinite(aspect)||aspect<.15||aspect>5||!Array.isArray(frames)||frames.length!==Math.ceil(duration*fps))throw Error('Invalid analysis metadata');
  for(let i=0;i<frames.length;i++){
    const f=frames[i];
    if(!f||!Number.isFinite(f.t)||Math.abs(f.t-i/fps)>.001||!Array.isArray(f.poses)||f.poses.length!==MAX_DANCERS)throw Error('Invalid frame');
    for(const pose of f.poses)if(pose!==null&&(!Array.isArray(pose)||pose.length!==33||pose.some(p=>p!==null&&(!Array.isArray(p)||p.length!==3||!p.every(Number.isFinite)||p[0]<-.05||p[0]>1.05||p[1]<-.05||p[1]>1.05||p[2]<0||p[2]>1))))throw Error('Invalid pose');
  }
  return {format,fingerprint,fps,duration,aspect,frames,summary:summarizeFrames(frames)};
}
async function analysisAPI(req,res,name,directory=musicRoot){
  const json=(code,value)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
  let record;
  try{record=await videoRecord(name,directory);}catch{return json(404,{error:'Video nao encontrado.'});}
  const files=analysisFiles(record,directory);
  if(req.method==='GET'){
    try{const data=await readFile(files.data);res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});return res.end(data);}catch{return json(404,{error:'Coreografia ainda nao analisada.'});}
  }
  if(req.method!=='POST')return json(405,{error:'Metodo invalido.'});
  const host=String(req.headers.host||'');
  if(!/^(127\.0\.0\.1|localhost)(?::\d+)?$/.test(host)||req.headers.origin!=='http://'+host||req.headers['x-camili-analysis']!=='1')return json(403,{error:'Apenas pelo jogo local.'});
  const max=64*1024*1024;
  if(Number(req.headers['content-length']||0)>max)return json(413,{error:'Analise muito grande.'});
  try{
    const chunks=[];let n=0;for await(const chunk of req){n+=chunk.length;if(n>max)return json(413,{error:'Analise muito grande.'});chunks.push(chunk);}
    const data=validateAnalysis(JSON.parse(Buffer.concat(chunks).toString('utf8')),record.fingerprint);
    if((await videoRecord(name,directory)).fingerprint!==record.fingerprint)return json(409,{error:'O video foi alterado. Analise novamente.'});
    await mkdir(files.dir,{recursive:true});
    for(const [target,content] of [[files.data,data],[files.summary,data.summary]]){
      const temp=target+'.'+randomUUID()+'.part';
      try{await writeFile(temp,JSON.stringify(content),{flag:'wx'});await rename(temp,target);}
      finally{await rm(temp,{force:true}).catch(()=>{});}
    }
    return json(200,{summary:data.summary});
  }catch(error){console.warn('Analise:',error.message);return json(400,{error:'Nao foi possivel salvar uma analise valida.'});}
}
export function parseRange(range,size) {
  if(!range)return null;
  const match=/^bytes=(\d*)-(\d*)$/.exec(range);
  if(!match||size===0||(!match[1]&&!match[2]))return false;
  let start,end;
  if(!match[1]){const amount=Number(match[2]);if(!Number.isSafeInteger(amount)||amount<=0)return false;start=Math.max(0,size-amount);end=size-1;}
  else{start=Number(match[1]);end=match[2]?Math.min(Number(match[2]),size-1):size-1;}
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start)return false;
  return {start,end};
}
async function serveMedia(req,res,urlPath) {
  let name;
  try{name=decodeURIComponent(urlPath.slice('/media/'.length));}catch{res.writeHead(400);return res.end();}
  if(!name||name.includes('/')||name.includes('\\')||name.includes(':')||!videoExtensions.has(path.extname(name).toLowerCase())){res.writeHead(404);return res.end();}
  const target=path.join(musicRoot,name);
  try {
    const dir=await realpath(musicRoot), actual=await realpath(target);
    if(path.dirname(actual)!==dir){res.writeHead(404);return res.end();}
    const info=await stat(actual);
    if(!info.isFile()){res.writeHead(404);return res.end();}
    const size=info.size, range=parseRange(req.headers.range,size);
    const headers={'Content-Type':types[path.extname(name).toLowerCase()],'Accept-Ranges':'bytes','Cache-Control':'no-store'};
    if(range===false){res.writeHead(416,{...headers,'Content-Range':`bytes */${size}`});return res.end();}
    const start=range?range.start:0,end=range?range.end:size-1;
    headers['Content-Length']=range?end-start+1:size;
    if(range)headers['Content-Range']=`bytes ${start}-${end}/${size}`;
    res.writeHead(range?206:200,headers);
    if(req.method==='HEAD'||size===0)return res.end();
    const file=createReadStream(actual,{start,end});
    file.on('error',()=>res.destroy());
    res.on('close',()=>file.destroy());
    file.pipe(res);
  } catch { if(!res.headersSent)res.writeHead(404);res.end(); }
}
export function safeVideoName(raw) {
  let name;try{name=decodeURIComponent(String(raw||''));}catch{return null;}
  if(!name||name.includes('/')||name.includes('\\')||!videoExtensions.has(path.extname(name).toLowerCase()))return null;
  const ext=path.extname(name).toLowerCase();let base=path.basename(name,path.extname(name)).replace(/[<>:"|?*\x00-\x1f]/g,'_').replace(/[. ]+$/g,'').trim().slice(0,140);
  if(!base||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(base))base='Coreografia';
  return base+ext;
}
async function importVideo(req,res){
  const host=String(req.headers.host||'');
  if(!/^(127\.0\.0\.1|localhost)(?::\d+)?$/.test(host)||req.headers.origin!=='http://'+host||req.headers['x-camili-import']!=='1'){res.writeHead(403);return res.end('Importação disponível apenas pelo menu local.');}
  const filename=safeVideoName(req.headers['x-video-name']);if(!filename){res.writeHead(400);return res.end('Formato de vídeo não aceito.');}
  const max=2*1024*1024*1024,declared=Number(req.headers['content-length']||0);
  if(declared>max){res.writeHead(413);return res.end('O vídeo excede 2 GB.');}
  await mkdir(musicRoot,{recursive:true});
  const temp=path.join(musicRoot,'.import-'+randomUUID()+'.part');
  try{
    let received=0;
    const limiter=new Transform({transform(chunk,_enc,cb){received+=chunk.length;if(received>max)cb(Error('O vídeo excede 2 GB.'));else cb(null,chunk);}});
    await pipeline(req,limiter,createWriteStream(temp,{flags:'wx'}));
    if(!received)throw Error('Arquivo vazio.');
    let finalName=filename,target=path.join(musicRoot,finalName);
    try{await stat(target);const ext=path.extname(filename);finalName=path.basename(filename,ext)+' ('+randomUUID().slice(0,8)+')'+ext;target=path.join(musicRoot,finalName);}catch(e){if(e.code!=='ENOENT')throw e;}
    await rename(temp,target);
    res.writeHead(201,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});return res.end(JSON.stringify(await videoRecord(finalName)));
  }catch(error){await rm(temp,{force:true}).catch(()=>{});if(!res.headersSent){res.writeHead(400);return res.end(error.message||'Não foi possível salvar o vídeo.');}res.end();}
}
export function createDanceServer(directory=musicRoot) {
  return http.createServer(async(req,res)=>{
    let pathname,parsed;
    try{parsed=new URL(req.url,'http://localhost');pathname=parsed.pathname;}catch{res.writeHead(400);return res.end();}
    if(pathname==='/api/import'&&req.method==='POST')return importVideo(req,res);
    if(pathname==='/api/analysis')return analysisAPI(req,res,parsed.searchParams.get('file'),directory);
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);return res.end();}
    if(pathname==='/api/songs'){
      try{
        const data=JSON.stringify(await listSongs(directory));
        res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});return res.end(req.method==='HEAD'?undefined:data);
      }catch{res.writeHead(500);return res.end('Não foi possível ler a pasta musicas.');}
    }
    if(pathname.startsWith('/media/'))return serveMedia(req,res,pathname);
    const name=pages[pathname];
    if(!name){res.writeHead(404);return res.end('Not found');}
    try {
      const data=await readFile(path.join(root,name));
      res.writeHead(200,{'Content-Type':types[path.extname(name)],'Cache-Control':'no-store','Referrer-Policy':'strict-origin-when-cross-origin'});
      return res.end(req.method==='HEAD'?undefined:data);
    } catch{res.writeHead(500);res.end('Erro ao abrir arquivo');}
  });
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(fileURLToPath(import.meta.url))){
  const port=Number(process.env.PORT||4187),server=createDanceServer(),url='http://127.0.0.1:'+port+'/';
  const shouldOpen=process.argv.includes('--open');
  const openBrowser=()=>{if(shouldOpen&&process.platform==='win32')spawn('cmd.exe',['/c','start','',url],{windowsHide:true,stdio:'ignore'}).unref();};
  server.on('error',async error=>{
    if(error.code==='EADDRINUSE'&&shouldOpen){
      try{const response=await fetch(url,{signal:AbortSignal.timeout(2000)});if(response.ok&&(await response.text()).includes('<title>Camili Dance')){console.log('Camili Dance já está aberto: '+url);openBrowser();return;}}catch{}
    }
    console.error('Não foi possível iniciar o Camili Dance:',error.message);process.exitCode=1;
  });
  server.listen(port,'127.0.0.1',()=>{console.log('Camili Dance: '+url+'\nMantenha esta janela aberta enquanto joga.');openBrowser();});
}
