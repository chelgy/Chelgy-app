// New windowed mixer vs the original whole-file mixer: must be the same samples exactly.
import { mixSoundtrack } from "../reference/audio/mix.js";
import { SoundtrackMixer } from "../src/audio/mix.js";
import { PcmStream, LoopedStream } from "../src/audio/pcm-stream.js";
import * as real from "../src/audio/pcm-stream.js";
const noise=(seed)=>()=>((seed=(seed*1103515245+12345)&0x7fffffff)/0x3fffffff-1);
const mk=(rate,ch,sec,seed)=>{const r=noise(seed),n=Math.round(rate*sec);return{rate,ch:Array.from({length:ch},(_,c)=>Float32Array.from({length:n},(_,i)=>(Math.sin(i/(20+c*3))*.6+r()*.3)*(Math.floor(i/rate/3)%2?.05:1)))}};
const files={a:mk(48000,2,40,1),b:mk(44100,1,33,2),c:mk(16000,2,25,3),m1:mk(44100,2,17.313,4),m2:mk(48000,2,200,5),loud:mk(44100,2,90,7)};
// packets of 1024 with a jittered clock, like a real container
const packets=(f,from,sec)=>{const {rate,ch}=files[f],o=[];for(let i=0;i<ch[0].length;i+=1024){const ts=i/rate+(i%7)*1e-7,n=Math.min(1024,ch[0].length-i);if(ts+n/rate<=from||ts>=from+(sec??1e9))continue;o.push({ts,rate,ch:ch.map(c=>c.subarray(i,i+n))})}return o};
const old=async(f,from,sec)=>{if(f==='bad')throw Error('x');const p=packets(f,from,sec);if(!p.length)return null;const rate=p[0].rate,len=sec==null?Math.round((p.at(-1).ts-from)*rate+p.at(-1).ch[0].length):Math.round(sec*rate);const out=p[0].ch.map(()=>new Float32Array(Math.max(0,len)));for(const x of p){const o=Math.round((x.ts-from)*rate);x.ch.forEach((c,k)=>{for(let i=0;i<c.length;i++){const at=o+i;if(at>=0&&at<len)out[k][at]=c[i]}})}return{rate,channels:out}};
const track=(f)=>({f});
import { AudioSampleSink } from "mediabunny";
const open=async(f,from,sec)=>{if(f==='bad')throw Error('x');const p=packets(f,from,sec);return real.PcmStream.openFrom((async function*(){for(const x of p)yield{sampleRate:x.rate,numberOfChannels:x.ch.length,numberOfFrames:x.ch[0].length,timestamp:x.ts,copyTo(d,{planeIndex}){d.set(x.ch[planeIndex])},close(){}}})(),from,sec)};
const cases={
 voice_music:{pieces:[{kind:'segment',clip:0,s:1.23,dur:12.5},{kind:'segment',clip:1,s:3.1,dur:8.0333333},{kind:'bridge',url:'c',trim:.5,dur:4},{kind:'segment',clip:1,s:30,dur:6},{kind:'segment',clip:3,s:0,dur:2}],music:'m1',gains:{0:3,1:-2}},
 no_music:{pieces:[{kind:'segment',clip:1,s:0,dur:20},{kind:'segment',clip:2,s:4,dur:10}],music:null,gains:{}},
 long_song:{pieces:[{kind:'segment',clip:0,s:0,dur:30}],music:'m2',gains:{},musicDb:-9},
 muted:{pieces:[{kind:'segment',clip:0,s:0,dur:47.77}],music:'loud',muteFootage:true},
 muted_loop:{pieces:[{kind:'segment',clip:0,s:0,dur:60}],music:'m1',muteFootage:true},
 faceless:{pieces:[{kind:'bridge',url:'b',trim:0,dur:35}],music:'m2',musicDb:-27,totalSeconds:35},
};
let bad=0;for(const[n,c]of Object.entries(cases)){const base={sources:['a','b','c','bad'],...c};const A=await mixSoundtrack({...base,readAudio:old});
 for(const w of[48000,1000,77777]){const m=new SoundtrackMixer({...base,openAudio:open,openMusic:(u)=>LoopedStream.open(()=>open(u,0,null))});await m.start();const L=[],R=[];for(let b;(b=await m.read(w));){L.push(...b[0]);R.push(...b[1])}
 let d=0,first=-1;for(let i=0;i<A[0].length;i++)if(A[0][i]!==L[i]||A[1][i]!==R[i]){d++;if(first<0)first=i}const ok=!d&&L.length===A[0].length;if(!ok)bad++;console.log(n,'window',w,ok?'EXACT':'DIFF '+d+' first '+first+' len '+L.length+'/'+A[0].length+' '+A[0][first]+' '+L[first],A[0].length)}}
process.exit(bad?1:0);
