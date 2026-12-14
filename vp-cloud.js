/* ViralPilot — couche « cloud » de la version publique.
   Remplace les capacités de l’hébergement Claude par :
   - Supabase Auth (comptes : inscription, connexion, mot de passe oublié)
   - Supabase Postgres (table docs, sécurisée par RLS) pour les données
   - Fonction serveur « ai » (clé Anthropic gardée côté serveur, quotas par utilisateur)
   - Synthèse vocale du navigateur, téléchargements natifs, installation PWA. */
(function(){
'use strict';
const CFG=window.VP_CONFIG||{};
window.VP_STANDALONE=true;
const READY=!!(CFG.supabaseUrl&&CFG.supabaseAnonKey&&window.supabase);
const sb=READY?window.supabase.createClient(CFG.supabaseUrl,CFG.supabaseAnonKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}}):null;
window.VP_SB=sb;
const DEVICE=!READY; // serveur pas encore configuré : l'appli marche entièrement sur l'appareil
window.VP_DEVICE=DEVICE;
let session=null,roleCache=null;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/* ---------- attente de connexion ---------- */
let resolveAuth;const authed=new Promise(r=>resolveAuth=r);

/* ---------- base de données (API « document » au-dessus de la table docs) ---------- */
const segs=p=>String(p).split('/').filter(Boolean);
const valid=p=>{const s=segs(p);return s.length>0&&s.every(x=>/^[A-Za-z0-9_\-.~:@+]+$/.test(x)&&x!=='.'&&x!=='..')};
const subs=new Map(); // parent -> Set(fn)
function notify(parent){const set=subs.get(parent);if(set)set.forEach(f=>{try{f()}catch(e){}})}
const mkDoc=(id,data,exists,cached)=>({id,exists,data:()=>data?JSON.parse(JSON.stringify(data)):undefined,metadata:{fromCache:!!cached,hasPendingWrites:false}});
function dbErr(e){const m=(e&&e.message)||'';const code=/row-level security|permission|not allowed|violates/i.test(m)?'invalid_argument':/fetch|network/i.test(m)?'unavailable':'invalid_argument';return {code,message:m}}
/* ---------- local-first : cache de l'appareil + file d'écritures synchronisée au retour du réseau ---------- */
const KV=(()=>{let dp=null;const mem=new Map();const open=()=>dp||(dp=new Promise((ok,ko)=>{try{const r=indexedDB.open('viralpilot-cache',1);r.onupgradeneeded=()=>r.result.createObjectStore('kv');r.onsuccess=()=>ok(r.result);r.onerror=()=>ko(r.error)}catch(e){ko(e)}}));
 const tx=async(mode,fn)=>{const d=await open();return new Promise((ok,ko)=>{const t=d.transaction('kv',mode);const q=fn(t.objectStore('kv'));t.oncomplete=()=>ok(q&&q.result);t.onerror=()=>ko(t.error)})};
 return {async get(k){try{return await tx('readonly',st=>st.get(k))}catch(e){return mem.get(k)}},async set(k,v){try{await tx('readwrite',st=>st.put(v,k))}catch(e){mem.set(k,v)}}}})();
const isNet=e=>navigator.onLine===false||/fetch|network|load failed|timed? ?out|abort|offline/i.test(String((e&&(e.message||e.details))||e||''));
const PUB=p=>/^(config|trends|promptlib)(\/|$)/.test(p);
const ck=k=>(PUB(k.replace(/^[dc]:/,''))?'pub':(session?session.user.id:'anon'))+'|'+k;
let Q=null;async function queue(){if(!Q)Q=(await KV.get(ck('queue')))||[];return Q}
const saveQ=()=>KV.set(ck('queue'),Q);
function overlayDoc(path,v){for(const it of (Q||[]))if(it.row.path===path)v=it.op==='set'?it.row.data:null;return v}
function overlayCol(parent,rows){let l=rows.slice();for(const it of (Q||[])){if(it.row.parent!==parent)continue;l=l.filter(r=>r.id!==it.row.id);if(it.op==='set')l.push({id:it.row.id,data:it.row.data,updated_at:it.row.updated_at})}return l}
async function cacheWrite(row,del){await KV.set(ck('d:'+row.path),{v:del?null:row.data});const c=(await KV.get(ck('c:'+row.parent)))||(DEVICE?{rows:[]}:null);if(c){const l=c.rows.filter(r=>r.id!==row.id);if(!del)l.push({id:row.id,data:row.data,updated_at:row.updated_at});await KV.set(ck('c:'+row.parent),{rows:l})}}
async function readDocX(path){await queue();if(sb&&navigator.onLine!==false){try{const {data,error}=await sb.from('docs').select('data').eq('path',path).maybeSingle();if(error)throw error;const v=data?data.data:null;KV.set(ck('d:'+path),{v});return {d:overlayDoc(path,v),cached:false}}catch(e){if(!isNet(e))throw dbErr(e)}}
 const c=await KV.get(ck('d:'+path));if(c===undefined&&DEVICE)return {d:null,cached:false};if(c===undefined)throw {code:'unavailable',message:'Hors connexion : donnée pas encore disponible sur cet appareil'};return {d:overlayDoc(path,c.v),cached:true}}
async function readColX(parent){await queue();if(sb&&navigator.onLine!==false){try{const {data,error}=await sb.from('docs').select('id,data,updated_at').eq('parent',parent).limit(2000);if(error)throw error;KV.set(ck('c:'+parent),{rows:data||[]});return {rows:overlayCol(parent,data||[]),cached:false}}catch(e){if(!isNet(e))throw dbErr(e)}}
 const c=await KV.get(ck('c:'+parent));if(c===undefined&&DEVICE)return {rows:[],cached:false};if(c===undefined)throw {code:'unavailable',message:'Hors connexion : données pas encore disponibles sur cet appareil'};return {rows:overlayCol(parent,c.rows),cached:true}}
async function readDoc(path){return (await readDocX(path)).d}
async function readCol(parent){return (await readColX(parent)).rows}
async function writeRow(row,del){if(DEVICE){await cacheWrite(row,del);return}await queue();if(navigator.onLine!==false&&!Q.length){try{const {error}=del?await sb.from('docs').delete().eq('path',row.path):await sb.from('docs').upsert(row);if(error)throw error;await cacheWrite(row,del);return}catch(e){if(!isNet(e))throw dbErr(e)}}
 Q.push({op:del?'delete':'set',row});await saveQ();await cacheWrite(row,del);flush()}
let flushing=false;
async function flush(){if(flushing||!sb||!session||navigator.onLine===false)return;await queue();if(!Q.length)return;flushing=true;const touched=new Set();
 try{while(Q.length){const it=Q[0];try{const {error}=it.op==='delete'?await sb.from('docs').delete().eq('path',it.row.path):await sb.from('docs').upsert(it.row);if(error)throw error}catch(e){if(isNet(e))break;console.warn('Écriture abandonnée',it.row.path,e)}Q.shift();await saveQ();touched.add(it.row.parent);touched.add('#'+it.row.path)}}finally{flushing=false}touched.forEach(notify)}
addEventListener('online',()=>{flush();subs.forEach((set)=>set.forEach(f=>{try{f()}catch(e){}}))});setInterval(flush,30000);
function deepMerge(a,b){const o=Array.isArray(a)?a.slice():{...(a||{})};for(const k in b){const v=b[k];if(v&&typeof v==='object'&&!Array.isArray(v)){if(v.__delete__===true){delete o[k];continue}o[k]=deepMerge(o[k]&&typeof o[k]==='object'?o[k]:{},v)}else o[k]=v}return o}
function docRef(path){if(!valid(path)||segs(path).length%2)throw new TypeError('Chemin de document invalide : '+path);const s=segs(path),id=s[s.length-1],parent=s.slice(0,-1).join('/');
 const ref={id,path,
  async get(){const r=await readDocX(path);return mkDoc(id,r.d,!!r.d,r.cached)},
  async set(data){await writeRow({path,parent,id,data:JSON.parse(JSON.stringify(data)),updated_at:new Date().toISOString()},false);notify(parent);notify('#'+path)},
  async update(data){const cur=await readDoc(path);if(!cur)throw {code:'invalid_argument',message:'document absent'};await ref.set(deepMerge(cur,data))},
  async delete(){await writeRow({path,parent,id,updated_at:new Date().toISOString()},true);notify(parent);notify('#'+path)},
  onSnapshot(next,err){let alive=true;const run=async()=>{if(!alive)return;try{const r=await readDocX(path);if(alive)next(mkDoc(id,r.d,!!r.d,r.cached))}catch(e){if(alive&&err)err(e)}};const key='#'+path;if(!subs.has(key))subs.set(key,new Set());subs.get(key).add(run);run();const t=setInterval(run,60000);return ()=>{alive=false;clearInterval(t);subs.get(key).delete(run)}},
  collection(p){return colRef(path+'/'+p)}};
 return ref}
function colRef(path,q){if(!valid(path)||segs(path).length%2===0)throw new TypeError('Chemin de collection invalide : '+path);q=q||{where:[],order:null,limit:null};
 const apply=(rows,cached)=>{let l=rows.map(r=>({id:r.id,data:r.data||{}}));for(const [f,op,v] of q.where)l=l.filter(r=>{const x=r.data[f];switch(op){case '==':case 'eq':return x===v;case '!=':case 'ne':return x!==v;case '<':case 'lt':return x<v;case '<=':case 'lte':return x<=v;case '>':case 'gt':return x>v;case '>=':case 'gte':return x>=v;case 'in':return Array.isArray(v)&&v.includes(x);case 'not-in':return Array.isArray(v)&&!v.includes(x);case 'array-contains':return Array.isArray(x)&&x.includes(v);default:return true}});
  if(q.order){const [f,dir]=q.order;l.sort((a,b)=>{const x=a.data[f],y=b.data[f];if(x===y)return 0;if(x===undefined)return 1;if(y===undefined)return -1;return (x<y?-1:1)*(dir==='desc'?-1:1)})}else l.sort((a,b)=>a.id<b.id?-1:1);
  if(q.limit)l=l.slice(0,q.limit);const docs=l.map(r=>mkDoc(r.id,r.data,true,cached));return {docs,size:docs.length,empty:!docs.length,metadata:{fromCache:!!cached,hasPendingWrites:false},docChanges:()=>docs.map((d,i)=>({type:'added',doc:d,oldIndex:-1,newIndex:i}))}};
 const c={path,
  where(f,op,v){return colRef(path,{...q,where:[...q.where,[f,op,v]]})},
  orderBy(f,dir){return colRef(path,{...q,order:[f,dir||'asc']})},
  limit(n){return colRef(path,{...q,limit:n})},
  async get(){const r=await readColX(path);return apply(r.rows,r.cached)},
  onSnapshot(next,err){let alive=true;const run=async()=>{if(!alive)return;try{const r=await readColX(path);const s=apply(r.rows,r.cached);if(alive)next(s)}catch(e){if(alive&&err)err(e)}};if(!subs.has(path))subs.set(path,new Set());subs.get(path).add(run);run();const t=setInterval(run,60000);return ()=>{alive=false;clearInterval(t);subs.get(path).delete(run)}},
  doc(id){return docRef(path+'/'+(id||('d'+Date.now().toString(36)+Math.random().toString(36).slice(2,8))))},
  async add(data){const r=c.doc();await r.set(data);return r}};
 return c}
const db={doc:docRef,collection:colRef};

/* ---------- utilisateur ---------- */
async function myRole(){if(roleCache!==null)return roleCache;try{const d=await readDoc('roles/'+session.user.id);roleCache=(d&&d.role)||''}catch(e){roleCache=''}return roleCache}
const user={
 id:async()=>session?session.user.id:(localOnly?'local':null),
 me:async()=>{if(localOnly)return {id:'local',name:'Mode local',email:''};const u=session&&session.user;const m=(u&&u.user_metadata)||{};return {id:u&&u.id,name:m.name||(u&&u.email?u.email.split('@')[0]:'Créateur'),email:u&&u.email}},
 isOwner:async()=>(await myRole())==='ADMIN',
 canEdit:async()=>(await myRole())==='ADMIN',
 can:async n=>n==='data.write'?(DEVICE||!localOnly):null,
 profiles:async ids=>{const out={};try{const {data}=await sb.from('docs').select('id,data').eq('parent','members').in('id',ids);(data||[]).forEach(r=>out[r.id]={id:r.id,name:(r.data&&(r.data.name||r.data.email))||''})}catch(e){}return out},
 search:async()=>[]
};

/* ---------- IA (fonction serveur) ---------- */
const b64=blob=>new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(String(r.result).split(',')[1]);r.onerror=rej;r.readAsDataURL(blob)});
const FN=n=>String(CFG.supabaseUrl||'').replace(/\/+$/,'')+'/functions/v1/'+n;
async function fnHeaders(){let s=session;try{const g=await sb.auth.getSession();if(g&&g.data&&g.data.session)s=g.data.session}catch(e){}return {'Content-Type':'application/json',apikey:CFG.supabaseAnonKey,Authorization:'Bearer '+(s?s.access_token:CFG.supabaseAnonKey)}}
function srvErr(status,b){const code=b&&b.code;
 if(code==='config')return {code:'engine_setup',missing:[b.missing||'ANTHROPIC_API_KEY'],message:b.message||''};
 if(code==='quota')return {code:'quota_server',message:b.message||''};if(code==='rate_limited')return {code:'rate_limited'};
 if(code==='unauthorized')return {code:'ai_error',message:'Session expirée : déconnecte-toi puis reconnecte-toi.'};
 if(status===404)return {code:'engine_setup',missing:['functions'],message:''};
 return {code:'ai_error',message:(b&&b.message)||('Serveur IA indisponible (code '+status+'). Relance dans un instant.')}}
async function callAI(input,opts){opts=opts||{};
 if(DEVICE)throw {code:'engine_setup',missing:['server']};
 if(navigator.onLine===false||localOnly)throw {code:localOnly?'ai_error':'offline',message:localOnly?'Connecte-toi pour utiliser l’IA.':''};
 const prompt=Array.isArray(input)?input.map(m=>`${m.role==='assistant'?'Assistant':'Utilisateur'} : ${m.content}`).join('\n\n'):String(input);
 const images=[];for(const b of (opts.images||[]).slice(0,8)){try{images.push({media_type:/png/.test(b.type)?'image/png':/webp/.test(b.type)?'image/webp':'image/jpeg',data:await b64(b)})}catch(e){}}
 const emit=(text,delta)=>{if(opts.onText)try{opts.onText({text,delta})}catch(e){}};emit('','');
 let r;try{r=await fetch(FN('ai'),{method:'POST',headers:await fnHeaders(),body:JSON.stringify({prompt,images,tier:opts.modelTier||'default',cost:opts.costHint||1,stream:true})})}
 catch(e){throw navigator.onLine===false?{code:'offline'}:{code:'engine_setup',missing:['reach'],message:'Serveur IA injoignable.'}}
 if(!r.ok){let b=null;try{b=await r.json()}catch(e){}throw srvErr(r.status,b)}
 if(!/ndjson/i.test(r.headers.get('content-type')||'')||!r.body){const d=await r.json().catch(()=>({}));const text=d.text||'';emit(text,text);return {text,truncated:!!d.truncated}}
 // Lecture du flux : chaque morceau de texte arrive dès qu'il est écrit, la progression affichée est réelle
 const rd=r.body.getReader(),dec=new TextDecoder();let buf='',text='',fin=null,err=null;
 for(;;){const {value,done}=await rd.read();if(done)break;buf+=dec.decode(value,{stream:true});let i;
  while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i).trim();buf=buf.slice(i+1);if(!line)continue;let o;try{o=JSON.parse(line)}catch(e){continue}
   if(o.d){text+=o.d;emit(text,o.d)}else if(o.done)fin=o;else if(o.error)err=o.error}}
 if(err)throw {code:err.code||'ai_error',message:err.message||''};
 if(!fin&&!text)throw {code:'ai_error',message:'Réponse vide du serveur IA. Relance.'};
 return {text,truncated:!!(fin&&fin.truncated)}}
const sample=Object.assign((input,opts)=>callAI(input,opts),{
 json:async(input,opts)=>{const r=await callAI(input,opts);const s=String(r.text).replace(/```(json)?/gi,'');const a=s.indexOf('{'),b=s.lastIndexOf('}');if(a<0||b<=a)throw {code:'parse'};return JSON.parse(s.slice(a,b+1))},
 limits:async()=>({images:true})
});

/* ---------- voix (synthèse vocale du navigateur) ---------- */
const LMAP={fr:'fr-FR',en:'en-US',zh:'zh-CN',ar:'ar-SA',es:'es-ES','pt-BR':'pt-BR',pt:'pt-BR',de:'de-DE',it:'it-IT'};
const VIDX={buttery:0,airy:1,glassy:2,rounded:3};
let stateCbs=new Set();const setState=s=>stateCbs.forEach(f=>{try{f({state:s})}catch(e){}});
function pickVoice(lang,v){const vs=(window.speechSynthesis&&speechSynthesis.getVoices())||[];const base=String(lang||'fr-FR').slice(0,2);const m=vs.filter(x=>x.lang&&x.lang.toLowerCase().startsWith(base));if(!m.length)return null;return m[(VIDX[v]||0)%m.length]}
const tts=('speechSynthesis' in window)?{
 speak(text,opts){opts=opts||{};return new Promise((res,rej)=>{const lines=Array.isArray(text)?text:[{text,voice:opts.voice,language:opts.language,rate:opts.rate}];speechSynthesis.cancel();let i=0;setState('speaking');
  const next=()=>{if(i>=lines.length){setState('idle');res();return}const l=lines[i++];const u=new SpeechSynthesisUtterance(String(l.text||''));u.lang=LMAP[l.language||opts.language]||l.language||opts.language||'fr-FR';const v=pickVoice(u.lang,l.voice||opts.voice);if(v)u.voice=v;u.rate=l.rate||opts.rate||1;u.onend=next;u.onerror=e=>{setState('idle');rej({code:(e.error==='interrupted'||e.error==='canceled')?'viewer_stopped':'unavailable'})};speechSynthesis.speak(u)};next()})},
 add(lines){return this.speak(lines)},stop(){speechSynthesis.cancel();setState('idle')},pause(){speechSynthesis.pause()},resume(){speechSynthesis.resume()},setRate(){},
 onState(f){stateCbs.add(f);return ()=>stateCbs.delete(f)},onLine(){},onPosition(){}
}:null;

/* ---------- téléchargements ---------- */
const downloads={save:async({filename,data})=>{const blob=data instanceof Blob?data:new Blob([data],{type:/\.json$/.test(filename)?'application/json':/\.csv$/.test(filename)?'text/csv':/\.md$/.test(filename)?'text/markdown':'text/plain'});const u=URL.createObjectURL(blob);const a=document.createElement('a');a.href=u;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),4000);return {status:'saved'}}};

/* ---------- installation (PWA) ---------- */
let deferred=null;addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferred=e;drawInstall()});addEventListener('appinstalled',()=>{deferred=null;drawInstall()});
const isIOS=/iphone|ipad|ipod/i.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
function drawInstall(){const w=document.getElementById('vpinstw');if(!w)return;if(standaloneMode()){w.innerHTML='';return}if(deferred){w.innerHTML='<button type="button" class="inst" id="vpinst">Installer l’application sur cet appareil</button>';document.getElementById('vpinst').onclick=async()=>{try{deferred.prompt();await deferred.userChoice}catch(e){}deferred=null;drawInstall()};return}w.innerHTML=isIOS?'<div class="msg"><b>Installer l’appli :</b> touche <b>Partager</b> (le carré avec une flèche, ou d’abord <b>•••</b>), puis <b>Ajouter à l’écran d’accueil</b> et <b>Ajouter</b>.</div>':'<small>Installer l’appli : utilise l’icône d’installation de la barre d’adresse, ou le menu du navigateur › « Installer l’application ».</small>'}
function standaloneMode(){return matchMedia('(display-mode: standalone)').matches||navigator.standalone===true}
const desktop={install:{state:async()=>standaloneMode()?'installed':deferred?'available':'unavailable',request:async()=>{if(!deferred)throw {code:'unavailable'};deferred.prompt();await deferred.userChoice.catch(()=>null);deferred=null},open:()=>{}}};
if('serviceWorker' in navigator&&(location.protocol==='https:'||location.hostname==='localhost'))addEventListener('load',()=>navigator.serviceWorker.register('sw.js').catch(()=>{}));

/* ---------- pont « claude.use » attendu par l’application ---------- */
/* ---------- rendu vidéo (Engine Router côté serveur) ---------- */
async function callRender(body){if(DEVICE)throw {code:'engine_setup',missing:['server']};if(navigator.onLine===false)throw {code:'offline'};if(localOnly)throw {code:'ai_error',message:'Connecte-toi pour lancer un rendu.'};const {data,error}=await sb.functions.invoke('render',{body});if(error){let b=null;try{b=error.context&&typeof error.context.json==='function'?await error.context.json():null}catch(e){}const st=error.context&&error.context.status;throw srvErr(st||0,b||{message:error.message||'Service de rendu indisponible'})}return data||{}}
// Sans serveur : la carte « Rendu vidéo » reste visible et indique quoi brancher
if(DEVICE)window.VP_RENDER={engines:async()=>({engines:[],setup:true}),poll:async()=>({jobs:[]}),submit:()=>callRender({}),voice:()=>callRender({}),setRef:()=>callRender({})};
// État réel des moteurs (serveur, clé IA texte, moteurs vidéo, voix) pour Setting › Moteurs de génération
window.VP_ENGINE={async status(){if(DEVICE)return {server:false};const o={server:true,reach:true,ai:null,video:null,voice:null};
 try{const r=await fetch(FN('ai'),{method:'POST',headers:await fnHeaders(),body:JSON.stringify({action:'status'})});if(r.status===404)o.functions=false;else if(r.ok){const d=await r.json();o.ai=!!d.ai;o.functions=true}}catch(e){o.reach=false;o.offline=navigator.onLine===false}
 if(session&&!localOnly){try{const e=await callRender({action:'engines'});o.video=e.engines||[];o.voice=!!e.voice}catch(e){}}return o}};
if(sb)window.VP_RENDER={engines:()=>callRender({action:'engines'}),submit:b=>callRender({action:'submit',...b}),poll:b=>callRender({action:'poll',...b}),voice:b=>callRender({action:'voice',...b}),setRef:b=>callRender({action:'setref',...b})};
const CAPS={db,user,sample,tts,downloads,desktop};
window.claude={use:name=>name in CAPS?authed.then(ok=>ok&&CAPS[name]?CAPS[name]:null):Promise.resolve(null)};
window.VP_LOGOUT=async()=>{try{await sb.auth.signOut()}catch(e){}location.reload()};

/* ---------- écran de connexion / inscription ---------- */
const css=`#vpauth{position:fixed;inset:0;z-index:100;background:#eef0f4;display:flex;align-items:center;justify-content:center;padding:24px;overflow:auto;font-family:Poppins,system-ui,sans-serif}
#vpauth .box{width:min(420px,100%);border-radius:28px;padding:28px 22px;background:#eef0f4;box-shadow:9px 9px 20px #cfd4dd,-9px -9px 20px #fff}
#vpauth h1{font-size:30px;color:#1c2b6c;margin:6px 0 4px;letter-spacing:-.02em}#vpauth .sub{color:#687083;font-size:15px;margin:0 0 18px}
#vpauth .brand{display:flex;align-items:center;gap:8px;color:#1c2b6c;font-weight:700}
#vpauth .tabs{display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:5px;border-radius:15px;box-shadow:inset 4px 4px 10px #cfd4dd,inset -4px -4px 10px #fff;margin-bottom:16px}
#vpauth .tabs button{min-height:40px;border:0;border-radius:11px;background:none;font:600 14px Poppins,system-ui,sans-serif;color:#7b8290;cursor:pointer}
#vpauth .tabs button[aria-pressed=true]{color:#1c2b6c;background:#eef0f4;box-shadow:3px 3px 7px #cfd4dd,-3px -3px 7px #fff}
#vpauth label{display:block;font-size:14px;font-weight:500;margin:12px 0 6px;color:#14161f}
#vpauth input{width:100%;box-sizing:border-box;border:0;border-radius:14px;padding:13px 14px;font:16px Poppins,system-ui,sans-serif;background:#eef0f4;box-shadow:inset 4px 4px 10px #cfd4dd,inset -4px -4px 10px #fff;outline:none}
#vpauth input:focus-visible{outline:2px solid #1c2b6c}
#vpauth .go{width:100%;min-height:52px;margin-top:18px;border:0;border-radius:16px;background:#1c2b6c;color:#fff;font:600 16px Poppins,system-ui,sans-serif;cursor:pointer}
#vpauth .go[disabled]{opacity:.6}
#vpauth .lnk{background:none;border:0;color:#1c2b6c;font:600 14px Poppins,system-ui,sans-serif;margin-top:14px;cursor:pointer;min-height:40px}
#vpauth .msg{margin-top:14px;font-size:14px;padding:12px 14px;border-radius:14px;box-shadow:inset 3px 3px 8px #cfd4dd,inset -3px -3px 8px #fff;color:#14161f}
#vpauth .msg.err{color:#b42318}#vpauth .inst{width:100%;min-height:50px;border:0;border-radius:16px;background:#eef0f4;color:#1c2b6c;font:600 15px Poppins,system-ui,sans-serif;cursor:pointer;box-shadow:5px 5px 12px #cfd4dd,-5px -5px 12px #fff}#vpauth small{color:#687083;display:block;margin-top:14px;font-size:12.5px;line-height:1.45}`;
function overlay(mode){let el=document.getElementById('vpauth');if(!el){const st=document.createElement('style');st.textContent=css;document.head.appendChild(st);el=document.createElement('div');el.id='vpauth';el.setAttribute('role','dialog');el.setAttribute('aria-modal','true');document.body.appendChild(el)}
 if(mode==='loading'){el.innerHTML=`<div class="box" style="text-align:center"><div class="brand" style="justify-content:center">▷ ViralPilot</div><p class="sub" style="margin-top:12px">Chargement…</p></div>`;return}
 if(!READY){el.innerHTML=`<div class="box"><div class="brand"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#1c2b6c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>ViralPilot</div><h1>${mode==='soon'?'Comptes pas encore activés':'Bienvenue !'}</h1><p class="sub">${mode==='soon'?'Les comptes s’activent dès que l’administrateur branche le serveur (Setting › Moteurs de génération). En attendant, tout ce que tu fais est enregistré sur cet appareil.':'Ton studio vidéo IA : prompts, lecteur, découpe, montage et étalonnage. Tout est enregistré sur cet appareil.'}</p><div id="vpinstw" style="margin-top:18px"></div><button class="go" id="vploc" type="button">${mode==='soon'?'Fermer':'Commencer'}</button></div>`;drawInstall();document.getElementById('vploc').onclick=mode==='soon'?hideOverlay:startLocal;return}
 const signup=mode==='signup',reset=mode==='reset',newpw=mode==='newpw';
 el.innerHTML=`<div class="box"><div class="brand"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#1c2b6c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>ViralPilot</div><h1>${newpw?'Nouveau mot de passe':reset?'Mot de passe oublié':signup?'Crée ton compte':'Bon retour !'}</h1><p class="sub">${newpw?'Choisis ton nouveau mot de passe.':reset?'Reçois un lien par e-mail pour le réinitialiser.':'Ton studio vidéo IA : scénarios, influenceurs IA, prompts, montage et plan média.'}</p>
 ${(reset||newpw)?'':`<div class="tabs" role="group" aria-label="Accès"><button type="button" data-m="login" aria-pressed="${!signup}">Connexion</button><button type="button" data-m="signup" aria-pressed="${signup}">Créer un compte</button></div>`}
 <form id="vpform" novalidate>${signup?'<label for="vpn">Prénom ou nom</label><input id="vpn" autocomplete="name" required>':''}${newpw?'':`<label for="vpe">E-mail</label><input id="vpe" type="email" autocomplete="email" required>`}${reset?'':`<label for="vpp">Mot de passe</label><input id="vpp" type="password" autocomplete="${signup||newpw?'new-password':'current-password'}" minlength="8" required>`}
 <button class="go" id="vpgo" type="submit">${newpw?'Enregistrer':reset?'Envoyer le lien':signup?'Créer mon compte':'Se connecter'}</button></form>
 ${signup?'<small>En créant un compte, tu acceptes que tes projets soient enregistrés dans ton espace privé ViralPilot.</small>':''}
 ${(reset||newpw)?'<button class="lnk" data-m="login">← Retour à la connexion</button>':signup?'':'<button class="lnk" data-m="reset">Mot de passe oublié ?</button>'}<div id="vpmsg"></div><div id="vpinstw" style="margin-top:16px"></div></div>`;drawInstall();
 el.querySelectorAll('[data-m]').forEach(b=>b.onclick=()=>overlay(b.dataset.m));
 const msg=(t,err)=>{document.getElementById('vpmsg').innerHTML=`<div class="msg ${err?'err':''}">${esc(t)}</div>`};
 document.getElementById('vpform').onsubmit=async ev=>{ev.preventDefault();const go=document.getElementById('vpgo');go.disabled=true;
  try{const e=(document.getElementById('vpe')||{}).value,p=(document.getElementById('vpp')||{}).value;
   if(newpw){if(!p||p.length<8)throw new Error('8 caractères minimum.');const {error}=await sb.auth.updateUser({password:p});if(error)throw error;msg('Mot de passe enregistré.');setTimeout(()=>location.replace(location.pathname),900);return}
   if(!e||!/.+@.+\..+/.test(e))throw new Error('Adresse e-mail invalide.');
   if(reset){const {error}=await sb.auth.resetPasswordForEmail(e,{redirectTo:location.origin+location.pathname});if(error)throw error;msg('Si un compte existe pour cette adresse, un e-mail vient d’être envoyé.');return}
   if(!p||p.length<8)throw new Error('Le mot de passe doit faire au moins 8 caractères.');
   if(signup){const n=document.getElementById('vpn').value.trim();if(!n)throw new Error('Indique ton prénom ou ton nom.');const {data,error}=await sb.auth.signUp({email:e,password:p,options:{data:{name:n},emailRedirectTo:location.origin+location.pathname}});if(error)throw error;if(!data.session){msg('Compte créé ! Ouvre l’e-mail de confirmation reçu, puis reviens te connecter.');return}}
   else{const {error}=await sb.auth.signInWithPassword({email:e,password:p});if(error)throw error}
  }catch(err){const m=String(err&&err.message||err);msg(/Invalid login/i.test(m)?'E-mail ou mot de passe incorrect.':/already registered|already exists/i.test(m)?'Un compte existe déjà avec cet e-mail : connecte-toi.':/Email not confirmed/i.test(m)?'Confirme d’abord ton adresse grâce à l’e-mail reçu.':/rate limit/i.test(m)?'Trop de tentatives, réessaie dans quelques minutes.':m,true)}finally{go.disabled=false}}}
function hideOverlay(){const el=document.getElementById('vpauth');if(el)el.remove()}

let started=false,localOnly=false;
function onSession(s){session=s;roleCache=null;if(s&&!started){started=true;hideOverlay();resolveAuth(true);setTimeout(flush,1500)}else if(s&&localOnly){location.reload()}}
function storedSession(){try{for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(/^sb-.+-auth-token$/.test(k)){const v=JSON.parse(localStorage.getItem(k));const x=v&&(v.currentSession||v);if(x&&x.user&&x.user.id)return x}}}catch(e){}return null}
function startLocal(){localOnly=true;started=true;hideOverlay();resolveAuth(true)}
window.VP_LOCAL_LOGIN=()=>{if(DEVICE){overlay('soon');return}if(navigator.onLine===false){alert('Connexion nécessaire pour se connecter.');return}overlay('login')};
function offlineOverlay(){let el=document.getElementById('vpauth');if(!el){overlay('loading');el=document.getElementById('vpauth')}el.innerHTML=`<div class="box"><div class="brand">▷ ViralPilot</div><h1>Pas de connexion</h1><p class="sub">Tu peux utiliser ViralPilot en mode local sur cet appareil : lecteur, comparaison, découpe, montage, étalonnage, bibliothèque de prompts et médiathèque. Connecte-toi plus tard pour retrouver ton compte et synchroniser.</p><button class="go" id="vploc" type="button">Continuer en mode local</button><button class="lnk" id="vpretry" type="button">Réessayer la connexion</button></div>`;document.getElementById('vploc').onclick=startLocal;document.getElementById('vpretry').onclick=()=>location.reload()}
function boot(){if(!READY){if(standaloneMode())startLocal();else overlay('welcome');return}overlay('loading');
 sb.auth.onAuthStateChange((ev,s)=>{if(ev==='PASSWORD_RECOVERY'){overlay('newpw');return}if(ev==='SIGNED_OUT'){return}if(s)onSession(s)});
 const fallback=err=>{const st=storedSession();if(st&&(navigator.onLine===false||err)){onSession(st);return true}if(navigator.onLine===false){offlineOverlay();return true}return false};
 if(navigator.onLine===false&&fallback(true))return;
 sb.auth.getSession().then(({data,error})=>{if(data&&data.session)onSession(data.session);else if(!(error&&isNet(error)&&fallback(true))&&!/type=recovery/.test(location.hash))overlay('login')}).catch(e=>{if(!fallback(true))overlay('login')})}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();
