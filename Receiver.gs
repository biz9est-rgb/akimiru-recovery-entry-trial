// Synthetic-only receiver V2. Never put ciphertext or decryption keys in properties.
const V2={daily:524288,material:16777216,overhead:4120,budget:268435456,maxRun:180000};
function v2Props(){return PropertiesService.getScriptProperties();}
function v2Hash(b){return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,b).map(x=>(x&255).toString(16).padStart(2,'0')).join('');}
function v2Private(f){if(f.getSharingAccess()!==DriveApp.Access.PRIVATE||f.getEditors().length||f.getViewers().length)throw Error('Non-private storage');return f;}
function v2Folder(){return v2Private(DriveApp.getFolderById(v2Props().getProperty('V2_FOLDER_ID')));}
function v2Day(d){return /^\d{4}-\d{2}-\d{2}$/.test(d)&&new Date(d).toISOString().slice(0,10)===d;}
function v2Inspect(b,kind,day){
 if(!Object.prototype.hasOwnProperty.call({daily:1,material:1},kind)||b.length>V2[kind]+V2.overhead||b.length<24)throw Error('Envelope size');
 const u=b.map(x=>x&255);if(String.fromCharCode.apply(null,u.slice(0,4))!=='AKB2')throw Error('Envelope magic');
 const n=u[4]*16777216+u[5]*65536+u[6]*256+u[7];if(n<2||n>4096||n+24>b.length)throw Error('Envelope header');
 const h=JSON.parse(Utilities.newBlob(b.slice(8,8+n)).getDataAsString('UTF-8'));
 if(h.v!==2||h.kind!==kind||h.day!==day||!v2Day(day)||!Number.isSafeInteger(h.size)||h.size<1||h.size>V2[kind]||b.length!==8+n+h.size+16||!Array.isArray(h.iv)||h.iv.length!==12||h.iv.some(x=>!Number.isInteger(x)||x<0||x>255))throw Error('Envelope bounds');
 return h;
}
function v2Name(kind,day){return 'SYNTHETIC-V2-'+kind+'-'+day+'.akb';}
function v2Find(folder,name){const it=folder.getFilesByName(name);if(!it.hasNext())return null;const f=it.next();if(it.hasNext())throw Error('Duplicate file names');return f;}
function v2Usage(folder){let total=0,count=0;const it=folder.getFiles();while(it.hasNext()){if(++count>150)throw Error('Too many files');total+=it.next().getSize();}return total;}
function v2Store(bytes,hash,kind,day){
 v2Inspect(bytes,kind,day);if(!/^[a-f0-9]{64}$/.test(hash)||v2Hash(bytes)!==hash)throw Error('Source hash mismatch');
 const folder=v2Folder(),name=v2Name(kind,day),old=v2Find(folder,name);
 if(old){v2Private(old);if(v2Hash(old.getBlob().getBytes())!==hash)throw Error('Existing normal copy preserved; conflict');return old;}
 if(v2Usage(folder)+bytes.length>V2.budget)throw Error('Conservative capacity budget reached');
 if(DriveApp.getStorageUsed()+bytes.length>DriveApp.getStorageLimit()*0.8)throw Error('Drive capacity guard');
 let f;try{f=folder.createFile(Utilities.newBlob(bytes,'application/octet-stream',name+'.pending-'+Utilities.getUuid()));v2Private(f);
  if(v2Hash(f.getBlob().getBytes())!==hash)throw Error('Stored hash mismatch');
  f.setDescription(JSON.stringify({v:2,sha256:hash,bytes:bytes.length,kind:kind,day:day,syntheticOnly:true}));f.setName(name);return f;
 }catch(e){if(f&&f.getName().indexOf('.pending-')!==-1)f.setTrashed(true);throw e;}
}
function v2Source(){const url=v2Props().getProperty('V2_SOURCE_ORIGIN');
 if(!/^https:\/\/akimiru-external-synthetic[a-z0-9-]*\.ascare\.workers\.dev$/.test(url||''))throw Error('Synthetic source only');return url;}
function v2Fetch(path,max){
 if(!/^\/v2\/(index|daily\/\d{4}-\d{2}-\d{2})$/.test(path))throw Error('Invalid path');
 const token=v2Props().getProperty('V2_READ_TOKEN');if(!/^[a-f0-9]{64}$/.test(token||''))throw Error('Missing scoped read token');
 let last;for(let i=0;i<3;i++){try{const r=UrlFetchApp.fetch(v2Source()+path,{headers:{Authorization:'Bearer '+token},followRedirects:false,muteHttpExceptions:true,validateHttpsCertificates:true});
  if(r.getResponseCode()!==200){if(r.getResponseCode()===404)return null;throw Error('Source unavailable');}
  const b=r.getContent();if(b.length>max)throw Error('Source too large');return {bytes:b,headers:r.getAllHeaders()};
 }catch(e){last=e;if(i<2)Utilities.sleep(1000*Math.pow(2,i));}}throw last;
}
function v2Yesterday(){return Utilities.formatDate(new Date(Date.now()-86400000),'Asia/Tokyo','yyyy-MM-dd');}
function v2Notify(key){const p=v2Props(),today=Utilities.formatDate(new Date(),'Asia/Tokyo','yyyy-MM-dd');
 if(p.getProperty('V2_NOTICE_'+key)===today)return;
 if(MailApp.getRemainingDailyQuota()<1)throw Error('Mail quota exhausted');
 MailApp.sendEmail('dxkotera77@gmail.com','[アキミル合成V2] 外部保全の確認が必要です','合成データの取得または照合が完了していません。GASの実行履歴を確認してください。');p.setProperty('V2_NOTICE_'+key,today);}
function v2Days(){const end=Date.parse(v2Yesterday()+'T00:00:00Z');return Array.from({length:30},(_,i)=>new Date(end-i*86400000).toISOString().slice(0,10));}
function v2Prune(){
 // A separate BASELINE_FOLDER is deliberately never enumerated or deleted here.
 const p=v2Props();if(p.getProperty('V2_ALLOW_PRUNE')!=='true')return false;
 const receipts=JSON.parse(p.getProperty('V2_RESTORE_VERIFIED_DAYS')||'{}');
 const folder=v2Folder(),days=v2Days(),keep=new Set(days);
 // No age-only deletion. Require all 30 expected days to exist and verify first.
 for(const d of days){const f=v2Find(folder,v2Name('daily',d));if(!f)return false;v2Private(f);const b=f.getBlob().getBytes();v2Inspect(b,'daily',d);const hash=v2Hash(b);if(hash!==JSON.parse(f.getDescription()).sha256)throw Error('Retention guard');if(receipts[d]!==hash)return false;}
 const it=folder.getFiles();while(it.hasNext()){const f=it.next(),d=f.getName().match(/^SYNTHETIC-V2-daily-(\d{4}-\d{2}-\d{2})\.akb$/)?.[1];if(d&&d<days[29]&&!keep.has(d)){v2Private(f);f.setTrashed(true);}}
 return true;
}
function runExternalSyntheticV2(){
 const lock=LockService.getScriptLock();if(!lock.tryLock(1000))return;
 const p=v2Props(),started=Date.now();p.setProperty('V2_LAST_ATTEMPT',String(started));
 try{
  const r=v2Fetch('/v2/index',16384);if(!r)throw Error('Index absent');const m=JSON.parse(Utilities.newBlob(r.bytes).getDataAsString());
  if(m.v!==2||m.syntheticOnly!==true||!Array.isArray(m.days)||m.days.length>30||m.days.some(d=>!v2Day(d))||new Set(m.days).size!==m.days.length)throw Error('Invalid manifest');
  const days=v2Days(),available=new Set(m.days);let saves=0;
  for(const day of [days[0]].concat(days.slice(1).reverse())){
   if(Date.now()-started>V2.maxRun||saves>=2)break;
   if(!available.has(day))continue;
   const folder=v2Folder(),old=v2Find(folder,v2Name('daily',day));
   if(old){v2Private(old);const b=old.getBlob().getBytes();v2Inspect(b,'daily',day);if(v2Hash(b)!==JSON.parse(old.getDescription()).sha256)throw Error('Stored file corrupt');continue;}
   const file=v2Fetch('/v2/daily/'+day,V2.daily+V2.overhead);if(!file)continue;
   const hk=Object.keys(file.headers).find(k=>k.toLowerCase()==='x-akimiru-sha256');
   v2Store(file.bytes,String(file.headers[hk]||''),'daily',day);saves++;
  }
  p.setProperty('V2_LAST_RUN_COMPLETE',String(Date.now()));
  const missing=days.filter(d=>!v2Find(v2Folder(),v2Name('daily',d)));
  p.setProperty('V2_MISSING_DAYS',JSON.stringify(missing));
  if(!missing.includes(days[0]))p.setProperty('V2_LAST_DAY',days[0]);
  // Historic gaps stay visible; today's gap alerts after 02:00 JST.
  if(missing.includes(days[0])&&Number(Utilities.formatDate(new Date(),'Asia/Tokyo','H'))>=2)v2Notify('missing');
  if(!missing.length)v2Prune();
  console.log(JSON.stringify({syntheticOnly:true,saved:saves,missing:missing.length,latest:p.getProperty('V2_LAST_DAY')}));
 }catch(e){v2Notify('failure');throw Error('Synthetic V2 failed; previous files preserved');}
 finally{lock.releaseLock();}
}
function installExternalSyntheticV2(){
 // Run once interactively before installing. Hourly polling follows the prior 23:59 capture.
 runExternalSyntheticV2();if(!ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()==='runExternalSyntheticV2'))ScriptApp.newTrigger('runExternalSyntheticV2').timeBased().everyHours(1).create();
}
function pinVerifiedSyntheticBaseline(day,hash){
 if(!v2Day(day)||!/^[a-f0-9]{64}$/.test(hash))throw Error('Invalid verification receipt');
 const p=v2Props(),f=v2Find(v2Folder(),v2Name('daily',day));if(!f||v2Hash(f.getBlob().getBytes())!==hash)throw Error('Receipt mismatch');
 const folder=v2Private(DriveApp.getFolderById(p.getProperty('V2_BASELINE_FOLDER_ID')));
 if(v2Usage(folder)+f.getSize()>5*(V2.daily+V2.overhead))throw Error('Baseline budget reached');
 const name='BASELINE-'+day+'-'+hash+'.akb',existing=v2Find(folder,name);
 if(existing){if(v2Hash(existing.getBlob().getBytes())!==hash)throw Error('Baseline conflict');return;}
 const copy=f.makeCopy(name,folder);v2Private(copy);if(v2Hash(copy.getBlob().getBytes())!==hash)throw Error('Baseline copy failed');
}
