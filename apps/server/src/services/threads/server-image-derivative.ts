import { createHash } from 'node:crypto';
import { realpath, link, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';

const requireCodec = createRequire(import.meta.url);
let active = 0;
const codecWorker = String.raw`
const {parentPort,workerData}=require('node:worker_threads');
const {PNG}=require(workerData.png);
const jpeg=require(workerData.jpeg);
const bytes=Buffer.from(workerData.bytes);
const limit=workerData.limit;
function check(width,height){
 if(!width||!height||width*height>25000000)throw Error('Unsupported dimensions');
}
function orientation(metadata){
 if(!metadata)return 1;
 const data=Buffer.from(metadata);
 // jpeg-js retains the second NUL in the APP1 Exif prefix.
 const base=data[0]===0?1:0;
 const le=data.toString('ascii',base,base+2)==='II';
 const u16=i=>le?data.readUInt16LE(base+i):data.readUInt16BE(base+i);
 const u32=i=>le?data.readUInt32LE(base+i):data.readUInt32BE(base+i);
 if(u16(2)!==42)return 1;
 const table=u32(4);
 for(let i=0;i<Math.min(u16(table),1024);i++){
   const at=table+2+12*i;
   if(u16(at)===274&&u16(at+2)===3&&u32(at+4)===1){const code=u16(at+8);return code>=1&&code<=8?code:1}
 }
 return 1;
}
function webp(){
 if(bytes.length<26||bytes.readUInt32LE(4)!==bytes.length-8||bytes.toString('ascii',8,12)!=='WEBP')throw Error();
 let image;
 for(let pos=12;pos<bytes.length;){
  const tag=bytes.toString('ascii',pos,pos+4),size=bytes.readUInt32LE(pos+4);
  const d=pos+8;pos=d+size+(size&1);
  if(pos>bytes.length||tag==='ANIM'||tag==='ANMF')throw Error();
  if(tag==='VP8 '&&size>10&&bytes.readUIntLE(d+3,3)===0x2a019d)image=[bytes.readUInt16LE(d+6)&16383,bytes.readUInt16LE(d+8)&16383];
  if(tag==='VP8L'&&size>5&&bytes[d]===47){const info=bytes.readUInt32LE(d+1);image=[(info&16383)+1,((info>>>14)&16383)+1]}
 }
 if(!image||bytes.length>limit||Math.max(...image)>2048)throw Error();
 check(...image);
 return {bytes,width:image[0],height:image[1],format:'webp',resized:false};
}
function convert(){
 if(bytes.toString('ascii',0,4)==='RIFF')return webp();
 let source,format,rotation=1;
 if(bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))){
  check(bytes.readUInt32BE(16),bytes.readUInt32BE(20));
  for(let i=8;i<bytes.length;){const length=bytes.readUInt32BE(i);if(bytes.toString('ascii',i+4,i+8)==='acTL')throw Error();i+=12+length;if(i>bytes.length)throw Error()}
  source=PNG.sync.read(bytes);format='png';
 }else if(bytes[0]===255&&bytes[1]===216){
  source=jpeg.decode(bytes,{maxResolutionInMP:25,maxMemoryUsageInMB:192,tolerantDecoding:false});
  format='jpeg';rotation=orientation(source.exifBuffer);
 }else throw Error();
 const w=source.width,h=source.height;
 check(w,h);
 if(bytes.length<=limit&&Math.max(w,h)<=2048&&rotation===1)return {bytes,width:w,height:h,format,resized:false};
 const swap=rotation>4;
 for(const cap of [2048,1280,768]){
  const scale=Math.min(1,cap/Math.max(w,h));
  const width=Math.max(1,Math.round((swap?h:w)*scale)),height=Math.max(1,Math.round((swap?w:h)*scale));
  const data=Buffer.alloc(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    let a=Math.floor((swap?y:x)*w/(swap?height:width));
    let b=Math.floor((swap?x:y)*h/(swap?width:height));
    if([2,3,7,8].includes(rotation))a=w-1-a;
    if([3,4,6,7].includes(rotation))b=h-1-b;
    const k=(b*w+a)*4,o=(y*width+x)*4;
    data.writeUInt32LE(source.data.readUInt32LE(k),o);
  }
  const out=format==='png'?PNG.sync.write({width,height,data}):jpeg.encode({width,height,data},84).data;
  if(out.length<=limit)return {bytes:out,width,height,format,resized:true};
 }
 throw Error();
}
try{parentPort.postMessage(convert())}catch{parentPort.postMessage(null)}
`;
interface Derivative {
  bytes: Buffer;
  width: number;
  height: number;
  format: string;
  resized: boolean;
}
export async function prepareImage(
  bytes: Buffer,
  limit: number,
  signal?: AbortSignal,
): Promise<Derivative> {
  signal?.throwIfAborted();
  if (active >= 2 || bytes.length > 12 * 1024 * 1024 || limit <= 0) throw Error('Image unavailable');
  const worker = new Worker(codecWorker, {
    eval: true,
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 192 },
    workerData: { bytes, limit, png: requireCodec.resolve('pngjs'), jpeg: requireCodec.resolve('jpeg-js') },
  });
  active++;
  try {
    return await new Promise<Derivative>((resolve, reject) => {
      const fail = () => reject(Error('Image unavailable'));
      const timeout = setTimeout(fail, 10000);
      const finish = () => {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', fail);
      };
      signal?.addEventListener('abort', fail, { once: true });
      worker.once('error', fail);
      worker.once('exit', () => {
        finish();
        fail();
      });
      worker.once('message', (message: Derivative | null) => {
        finish();
        if (!message || !message.bytes.length || message.bytes.length > limit || signal?.aborted) {
          fail();
          return;
        }
        resolve({ ...message, bytes: Buffer.from(message.bytes) });
      });
    });
  } finally {
    await worker.terminate();
    active--;
  }
}

export async function saveDerivative(
  root: string,
  projectId: string,
  image: Awaited<ReturnType<typeof prepareImage>>,
) {
  const folder = join(root, 'attachments', projectId);
  if (!/^[\w-][\w.-]{0,254}$/.test(projectId) || (await realpath(folder)) !== folder) throw Error();
  const name = 'view-' + createHash('sha256').update(image.bytes).digest('hex') + '.' + image.format;
  const dest = join(folder, name),
    temp = join(folder, '.' + randomUUID() + '.tmp');
  await writeFile(temp, image.bytes, { flag: 'wx', mode: 0o600 });
  try {
    await link(temp, dest);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  } finally {
    await unlink(temp);
  }
  const { readUpload } = await import('./server-image-input.js');
  if (!(await readUpload(root, projectId, name, image.bytes.length)).equals(image.bytes)) throw Error();
  return (
    '/api/v1/projects/' +
    encodeURIComponent(projectId) +
    '/attachments/content?path=' +
    encodeURIComponent(name)
  );
}
