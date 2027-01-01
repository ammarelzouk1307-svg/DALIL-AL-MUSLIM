(function(){
'use strict';
const VERSION='69';
let currentUser=null,accountMode='login',accountBusy=false,listenTimer=null,leaderboardTimer=null;const leaderboardPhotoUrls=new Map(),leaderboardPhotoPending=new Set(),leaderboardPhotoChecked=new Set();
let selectedPhotoFile=null,selectedPhotoUrl=null,settingsPhotoUrl=null;
let pairingToken=null,pairScannerStream=null,pairScannerActive=false,pairScannerFrame=0;let pendingAccountCardUser=null,accountCardBlob=null,accountCardObjectUrl=null;let cloudSyncTimer=null,cloudSyncBusy=false;
const PHOTO_DB='dalil-account-photos';
function openPhotoDB(){return new Promise((resolve,reject)=>{if(!('indexedDB'in window)){reject(new Error('تخزين الصور غير مدعوم في هذا المتصفح.'));return}const request=indexedDB.open(PHOTO_DB,1);request.onupgradeneeded=()=>{const db=request.result;if(!db.objectStoreNames.contains('photos'))db.createObjectStore('photos')};request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error||new Error('تعذر فتح مساحة حفظ الصور.'))})}
async function saveStoredPhoto(userId,blob){const db=await openPhotoDB();return new Promise((resolve,reject)=>{const tx=db.transaction('photos','readwrite');tx.objectStore('photos').put(blob,userId);tx.oncomplete=()=>{db.close();resolve(true)};tx.onerror=()=>{db.close();reject(tx.error||new Error('تعذر حفظ الصورة.'))};tx.onabort=()=>{db.close();reject(tx.error||new Error('تم إيقاف حفظ الصورة.'))}})}
async function readStoredPhoto(userId){const db=await openPhotoDB();return new Promise((resolve,reject)=>{const tx=db.transaction('photos','readonly'),request=tx.objectStore('photos').get(userId);request.onsuccess=()=>{const value=request.result||null;db.close();resolve(value)};request.onerror=()=>{db.close();reject(request.error||new Error('تعذر قراءة الصورة.'))}})}
async function deleteStoredPhoto(userId){
 const db=await openPhotoDB();
 return new Promise((resolve,reject)=>{
  const tx=db.transaction('photos','readwrite');tx.objectStore('photos').delete(userId);
  tx.oncomplete=()=>{db.close();resolve(true)};
  tx.onerror=()=>{db.close();reject(tx.error||new Error('تعذر حذف صورة الحساب.'))};
  tx.onabort=()=>{db.close();reject(tx.error||new Error('تم إيقاف حذف صورة الحساب.'))};
 });
}
async function preparePhoto(file){if(!file||!file.type||!file.type.startsWith('image/'))throw new Error('اختار ملف صورة صالح.');if(file.size>12*1024*1024)throw new Error('حجم الصورة كبير؛ اختار صورة أقل من 12 ميجابايت.');if(typeof createImageBitmap!=='function')throw new Error('المتصفح لا يدعم تجهيز الصور محليًا.');const bitmap=await createImageBitmap(file);const scale=Math.min(1,640/Math.max(bitmap.width,bitmap.height));const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));const ctx=canvas.getContext('2d');if(!ctx){bitmap.close();throw new Error('تعذر تجهيز الصورة.')}ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.82));if(!blob)throw new Error('تعذر ضغط الصورة.');return blob}
function clearPhotoPreview(){if(selectedPhotoUrl){URL.revokeObjectURL(selectedPhotoUrl);selectedPhotoUrl=null}const box=$('accountPhotoPreview');if(box)box.textContent='👤'}
function previewAccountPhoto(input){const file=input&&input.files&&input.files[0];if(!file)return;if(!file.type.startsWith('image/')){$('accountError').textContent='اختار ملف صورة صالح.';input.value='';return}if(file.size>12*1024*1024){$('accountError').textContent='حجم الصورة كبير؛ اختار صورة أقل من 12 ميجابايت.';input.value='';return}selectedPhotoFile=file;$('accountError').textContent='';if(selectedPhotoUrl)URL.revokeObjectURL(selectedPhotoUrl);selectedPhotoUrl=URL.createObjectURL(file);const box=$('accountPhotoPreview');if(box)box.innerHTML='<img src="'+selectedPhotoUrl+'" alt="معاينة صورة الحساب">'}
async function updateAccountPhoto(input){const file=input&&input.files&&input.files[0];if(!file||!currentUser)return;try{const blob=await preparePhoto(file);await saveStoredPhoto(currentUser.id,blob);invalidateLeaderboardPhoto(currentUser.id);await showStoredPhoto(currentUser);renderLeaderboard();showToast('تم حفظ صورة البروفايل على الجهاز')}catch(error){showToast(error.message||'تعذر حفظ الصورة')}finally{if(input)input.value=''}}

function cardRoundRect(ctx,x,y,w,h,r){ctx.beginPath();ctx.moveTo(x+r,y);ctx.arcTo(x+w,y,x+w,y+h,r);ctx.arcTo(x+w,y+h,x,y+h,r);ctx.arcTo(x,y+h,x,y,r);ctx.arcTo(x,y,x+w,y,r);ctx.closePath()}
function cardText(ctx,text,x,y,size,color,weight){ctx.font=(weight||'600')+' '+size+'px Tahoma,Arial,sans-serif';ctx.fillStyle=color;ctx.textAlign='right';ctx.direction='rtl';ctx.fillText(String(text),x,y,850)}
async function buildAccountCard(user){
 const canvas=document.createElement('canvas');canvas.width=1080;canvas.height=1350;
 const ctx=canvas.getContext('2d');if(!ctx)throw new Error('المتصفح لا يدعم إنشاء صورة البطاقة.');
 const bg=ctx.createLinearGradient(0,0,1080,1350);bg.addColorStop(0,'#173c2b');bg.addColorStop(.55,'#0b2419');bg.addColorStop(1,'#06150f');ctx.fillStyle=bg;ctx.fillRect(0,0,1080,1350);
 ctx.strokeStyle='#d9bb70';ctx.lineWidth=5;cardRoundRect(ctx,34,34,1012,1282,48);ctx.stroke();
 ctx.strokeStyle='#d9bb7055';ctx.lineWidth=2;cardRoundRect(ctx,54,54,972,1242,35);ctx.stroke();
 const glow=ctx.createRadialGradient(540,230,20,540,230,450);glow.addColorStop(0,'#d9bb7033');glow.addColorStop(1,'#d9bb7000');ctx.fillStyle=glow;ctx.fillRect(60,60,960,500);
 ctx.fillStyle='#f3d889';ctx.beginPath();ctx.arc(540,185,78,0,Math.PI*2);ctx.fill();ctx.fillStyle=bg;ctx.beginPath();ctx.arc(580,145,72,0,Math.PI*2);ctx.fill();
 ctx.textAlign='center';ctx.direction='rtl';ctx.fillStyle='#fff1c4';ctx.font='bold 43px Tahoma,Arial,sans-serif';ctx.fillText('دليل المسلم',540,330);
 ctx.fillStyle='#d8bb71';ctx.font='600 25px Tahoma,Arial,sans-serif';ctx.fillText('بطاقة بيانات الحساب',540,378);
 ctx.fillStyle='#f6e4b4';ctx.font='600 23px Tahoma,Arial,sans-serif';ctx.fillText('حساب محفوظ على هذا الجهاز',540,420);
 let avatar=null;try{const blob=await readStoredPhoto(user.id);if(blob)avatar=await createImageBitmap(blob)}catch(e){}
 ctx.save();ctx.beginPath();ctx.arc(540,535,82,0,Math.PI*2);ctx.closePath();ctx.clip();
 if(avatar){ctx.drawImage(avatar,458,453,164,164);avatar.close()}else{ctx.fillStyle='#28523a';ctx.fillRect(458,453,164,164);ctx.fillStyle='#f4d88e';ctx.textAlign='center';ctx.font='bold 76px Tahoma,Arial,sans-serif';ctx.fillText((user.name||'م').trim().charAt(0),540,560)}
 ctx.restore();ctx.strokeStyle='#e1c16f';ctx.lineWidth=5;ctx.beginPath();ctx.arc(540,535,86,0,Math.PI*2);ctx.stroke();
 ctx.fillStyle='#ffffff0d';cardRoundRect(ctx,105,650,870,440,28);ctx.fill();
 cardText(ctx,'اسم الحساب',915,710,24,'#c8b889','500');cardText(ctx,user.name||'—',915,760,38,'#fff0c4','bold');
 cardText(ctx,'معرّف الحساب',915,830,22,'#c8b889','500');cardText(ctx,user.id||'—',915,870,22,'#f1d991','600');
 cardText(ctx,'كلمة السر',915,930,22,'#c8b889','500');cardText(ctx,'••••••••',520,970,27,'#ffe8a6','bold');
 const created=user.createdAt?new Date(user.createdAt):new Date();cardText(ctx,'تاريخ إنشاء الحساب',915,1030,21,'#c8b889','500');cardText(ctx,created.toLocaleDateString('ar-EG'),520,1030,22,'#f1d991','600');
 const stats=[['النقاط',String(Number(user.points)||0)],['وقت الاستماع',secondsLabel(user.listenSeconds)],['الآيات المسجلة',String(Number(user.totalAyahsListened)||0)]];
 stats.forEach((item,i)=>{const x=105+i*295;ctx.fillStyle='#d9bb7018';cardRoundRect(ctx,x,1100,270,105,18);ctx.fill();ctx.textAlign='center';ctx.direction='rtl';ctx.fillStyle='#d8bb8b';ctx.font='500 18px Tahoma,Arial,sans-serif';ctx.fillText(item[0],x+135,1142);ctx.fillStyle='#ffebaf';ctx.font='bold 25px Tahoma,Arial,sans-serif';ctx.fillText(item[1],x+135,1180)});
 ctx.textAlign='center';ctx.fillStyle='#c8b889';ctx.font='500 20px Tahoma,Arial,sans-serif';ctx.fillText('كلمة السر',540,1240);ctx.fillStyle='#ffe8a6';ctx.font='bold 25px Tahoma,Arial,sans-serif';ctx.fillText('••••••••',540,1280);
 return await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('تعذر إخراج صورة البطاقة.')),'image/png'));
}
async function openAccountCardForCurrentUser(){if(!currentUser){showToast('سجّل الدخول أولًا');return}await showAccountCard(currentUser)}
async function showAccountCard(user){try{accountCardBlob=await buildAccountCard(user);if(accountCardObjectUrl)URL.revokeObjectURL(accountCardObjectUrl);accountCardObjectUrl=URL.createObjectURL(accountCardBlob);const preview=$('accountCardPreview');if(preview)preview.src=accountCardObjectUrl;$('accountCardModal').classList.add('open')}catch(error){showToast(error.message||'تعذر تجهيز صورة بيانات الحساب')}}
function closeAccountCard(){$('accountCardModal').classList.remove('open')}
async function saveAccountCard(){
 if(!accountCardBlob){showToast('صورة البطاقة لم تجهز بعد');return}
 const file=new File([accountCardBlob],'Dalil-Muslim-Account.png',{type:'image/png'});
 try{
  if(navigator.share&&navigator.canShare&&navigator.canShare({files:[file]})){
   await navigator.share({files:[file],title:'بطاقة بيانات حساب دليل المسلم',text:'اختر تطبيق الصور أو المعرض لحفظ البطاقة على جهازك.'});
   showToast('تمت مشاركة الصورة؛ اختر تطبيق الصور لحفظها في المعرض');return;
  }
 }catch(error){if(error&&error.name==='AbortError')return;console.warn('Share failed; falling back to download:',error)}
 const url=URL.createObjectURL(accountCardBlob),a=document.createElement('a');a.href=url;a.download='Dalil-Muslim-Account.png';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
 showToast('تم تنزيل صورة البطاقة. افتح التنزيلات واحفظها في المعرض.');
}

async function showStoredPhoto(user){const box=$('accountSettingsAvatar');if(!box)return;if(settingsPhotoUrl){URL.revokeObjectURL(settingsPhotoUrl);settingsPhotoUrl=null}box.textContent='👤';try{const blob=await readStoredPhoto(user.id);if(!blob)return;settingsPhotoUrl=URL.createObjectURL(blob);box.innerHTML='<img src="'+settingsPhotoUrl+'" alt="صورة الحساب">'}catch(error){console.warn('Account photo unavailable:',error)}}

const $=id=>document.getElementById(id);
const loadUsers=()=>{try{const a=JSON.parse(localStorage.getItem('dalil_local_users')||'[]');return Array.isArray(a)?a:[]}catch(e){return[]}};
const saveUsers=a=>localStorage.setItem('dalil_local_users',JSON.stringify(a));
function saveUserLocal(){
 if(!currentUser)return;
 try{
  const users=loadUsers(),index=users.findIndex(user=>user.id===currentUser.id);
  if(index>=0)users[index]={...users[index],...currentUser};
  else users.push(currentUser);
  saveUsers(users);
 }catch(error){}
}
function saveUser(){if(!currentUser)return;saveUserLocal();scheduleCloudSync()}
async function syncCloudUserNow(){
 if(!currentUser||!currentUser.cloudAccount||cloudSyncBusy)return false;
 cloudSyncBusy=true;
 try{
  const response=await fetch('/api/account/sync',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({
   points:currentUser.points||0,listenSeconds:currentUser.listenSeconds||0,
   totalAyahsListened:currentUser.totalAyahsListened||0,activeDays:currentUser.activeDays||0,
   lastActiveDay:currentUser.lastActiveDay||null,lastActiveAt:currentUser.lastActiveAt||0,
   claims:currentUser.claims||{}
  })});
  const result=await response.json().catch(()=>({}));
  if(response.status===401){
   const expiredId=currentUser.id;
   stopClock();stopLeaderboardLive();localStorage.removeItem('dalil_active_user');
   saveUsers(loadUsers().filter(item=>item.id!==expiredId));currentUser=null;showGate();
   $('accountError').textContent='تم حذف الحساب أو انتهاء جلسة دخوله من جهاز آخر. سجّل الدخول بحساب نشط.';
   return false;
  }
  if(!response.ok||!result.user)return false;
  const remote=result.user;
  currentUser.points=Math.max(Number(currentUser.points)||0,Number(remote.points)||0);
  currentUser.listenSeconds=Math.max(Number(currentUser.listenSeconds)||0,Number(remote.listenSeconds)||0);
  currentUser.totalAyahsListened=Math.max(Number(currentUser.totalAyahsListened)||0,Number(remote.totalAyahsListened)||0);
  currentUser.activeDays=Math.max(Number(currentUser.activeDays)||0,Number(remote.activeDays)||0);
  currentUser.lastActiveAt=Math.max(Number(currentUser.lastActiveAt)||0,Number(remote.lastActiveAt)||0);
  currentUser.lastActiveDay=remote.lastActiveDay||currentUser.lastActiveDay||null;
  currentUser.claims={...(remote.claims||{}),...(currentUser.claims||{})};
  saveUserLocal();
  return true;
 }catch(error){return false}
 finally{cloudSyncBusy=false}
}
function scheduleCloudSync(){
 if(!currentUser||!currentUser.cloudAccount||cloudSyncTimer)return;
 cloudSyncTimer=setTimeout(()=>{cloudSyncTimer=null;syncCloudUserNow()},10000);
}
function hex(bytes){return Array.from(new Uint8Array(bytes)).map(v=>v.toString(16).padStart(2,'0')).join('')}
async function hashPassword(password,salt){if(!crypto.subtle)throw new Error('المتصفح لا يدعم التحقق الآمن من كلمة المرور.');const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveBits']);const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt:new TextEncoder().encode(salt),iterations:120000,hash:'SHA-256'},key,256);return hex(bits)}
function setAccountMode(mode){
 accountMode=mode==='register'?'register':'login';
 const registering=accountMode==='register';
 $('accountLoginTab').classList.toggle('active',!registering);
 $('accountRegisterTab').classList.toggle('active',registering);
 $('accountSubmitButton').textContent=registering?'إنشاء الحساب':'دخول';
 $('accountGateTitle').textContent=registering?'إنشاء حساب جديد':'دخول إلى حسابك';
 $('accountError').textContent='';
 $('accountPasswordInput').value='';
 $('accountPasswordInput').type='password';
 $('accountPasswordToggle').textContent='إظهار';
 $('accountPasswordToggle').setAttribute('aria-pressed','false');
 $('accountPasswordInput').autocomplete=registering?'new-password':'current-password';
 const usernameInput=$('accountUsernameInput'),photoControl=$('accountPhotoControl');
 if(usernameInput){usernameInput.required=true;usernameInput.disabled=false;usernameInput.autocomplete='username'}
 if(photoControl)photoControl.hidden=!registering
 selectedPhotoFile=null;clearPhotoPreview();
 const photoInput=$('accountPhotoInput');if(photoInput)photoInput.value='';
}
function toggleAccountPassword(){const input=$('accountPasswordInput'),button=$('accountPasswordToggle');if(!input||!button)return;const reveal=input.type==='password';input.type=reveal?'text':'password';button.textContent=reveal?'إخفاء':'إظهار';button.setAttribute('aria-pressed',String(reveal))}
function showGate(){
 setAccountMode('login');
 $('accountGate').classList.add('open');
 if($('accountUsernameInput'))$('accountUsernameInput').value='';
 $('accountPasswordInput').value='';
}
function finishLogin(user){
 const previous=loadUsers().find(item=>item.id===user.id)||{};
 currentUser={...previous,...user,cloudAccount:true,lastPage:previous.lastPage||user.lastPage||'home',claims:{...(previous.claims||{}),...(user.claims||{})}};
 localStorage.setItem('dalil_active_user',currentUser.id);
 $('accountGate').classList.remove('open');
 $('accountNameLabel').textContent='مرحبًا، '+currentUser.name;
 $('welcomeUserTitle').textContent='أهلاً بك يا '+currentUser.name+' 🌙';
 markUserActive();saveUser();showStoredPhoto(currentUser);startLeaderboardLive();
 const page=currentUser.lastPage||'home';
 if(page==='quran'){
  window.showPage('home');
  const pg=Number(localStorage.getItem('dalil_mushaf_last_page'))||604;
  setTimeout(()=>{if(typeof window.openMushafReader==='function')window.openMushafReader(pg)},260);
 }else window.showPage(document.getElementById(page)?page:'home');
 renderLeaderboard();
 setTimeout(()=>{if(localStorage.getItem('dalil_seen_release_version')!==VERSION)openReleaseNotes(false)},750);
}
async function submitAccount(){
 if(accountBusy)return;
 const username=$('accountUsernameInput').value.trim().replace(/\s+/g,' ').toLowerCase();
 const password=$('accountPasswordInput').value;
 if(username.length<2||username.length>28){
  $('accountError').textContent='اسم المستخدم لازم يكون من حرفين إلى ٢٨ حرفًا.';return;
 }
 if(password.length<8||password.length>128){
  $('accountError').textContent='كلمة المرور لازم تكون ٨ أحرف على الأقل.';return;
 }
 accountBusy=true;$('accountSubmitButton').disabled=true;$('accountSubmitButton').textContent='جارٍ التحقق...';
 try{
  const endpoint=accountMode==='register'?'/api/auth/register':'/api/auth/login';
  const response=await fetch(endpoint,{
   method:'POST',credentials:'same-origin',cache:'no-store',
   headers:{'Content-Type':'application/json'},
   body:JSON.stringify({username,password})
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok||!result.user)throw new Error(result.error||'تعذر الاتصال بخدمة الحسابات السحابية.');
  const user={...result.user,cloudAccount:true,lastPage:'home',claims:result.user.claims||{}};
  $('accountPasswordInput').value='';
  if(selectedPhotoFile&&accountMode==='register'){
   try{const photo=await preparePhoto(selectedPhotoFile);await saveStoredPhoto(user.id,photo)}
   catch(photoError){showToast(photoError.message||'تم إنشاء الحساب لكن تعذر حفظ الصورة على هذا الجهاز.')}
  }
  finishLogin(user);
  if(localStorage.getItem('dalil_seen_release_version')!==VERSION)pendingAccountCardUser=user;
  else setTimeout(()=>showAccountCard(user),900);
 }catch(error){
  $('accountError').textContent=error.message||'تعذر إكمال العملية. حاول مرة أخرى.';
 }finally{
  accountBusy=false;$('accountSubmitButton').disabled=false;
  $('accountSubmitButton').textContent=accountMode==='register'?'إنشاء الحساب':'دخول';
 }
}
async function restoreSession(){
 localStorage.removeItem('dalil_active_user');
 try{
  const response=await fetch('/api/auth/me',{method:'GET',credentials:'same-origin',cache:'no-store'});
  const result=await response.json().catch(()=>({}));
  if(response.ok&&result.user){finishLogin({...result.user,cloudAccount:true});return}
  showGate();
  if(response.status!==401&&result.error)$('accountError').textContent=result.error;
 }catch(error){
  showGate();
  $('accountError').textContent='تعذر الاتصال بخدمة الحسابات. تحقق من الاتصال وإعداد قاعدة الحسابات.';
 }
}
async function logout(){
 if(!currentUser){showGate();return}
 const user=currentUser,userId=user.id;
 if(!await window.appConfirm('تسجيل الخروج من هذا الجهاز فقط؟ حسابك وكلمة مرورك ونقاطك هتفضل محفوظة، وتقدر تدخل تاني بنفس اسم المستخدم وكلمة المرور.',{title:'تسجيل الخروج',confirmText:'تسجيل الخروج',icon:'↗'}))return;
 stopClock();stopLeaderboardLive();
 if(cloudSyncTimer){clearTimeout(cloudSyncTimer);cloudSyncTimer=null}
 await syncCloudUserNow();
 if(user.cloudAccount){
  try{
   const response=await fetch('/api/auth/logout',{method:'POST',credentials:'same-origin',cache:'no-store'});
   const result=await response.json().catch(()=>({}));
   if(!response.ok||!result.signedOut){
    startLeaderboardLive();
    const audio=$('mushafAudio');if(audio&&!audio.paused&&!audio.ended)startClock();
    showToast(result.error||'تعذر تسجيل الخروج الآن؛ حسابك ما زال محفوظًا.');
    return;
   }
  }catch(error){
   startLeaderboardLive();
   const audio=$('mushafAudio');if(audio&&!audio.paused&&!audio.ended)startClock();
   showToast('تعذر الاتصال بالخادم؛ لم يتم تسجيل الخروج.');
   return;
  }
 }
 localStorage.removeItem('dalil_active_user');
 saveUsers(loadUsers().filter(item=>item.id!==userId));
 currentUser=null;pendingAccountCardUser=null;accountCardBlob=null;
 if(accountCardObjectUrl){URL.revokeObjectURL(accountCardObjectUrl);accountCardObjectUrl=null}
 const cardPreview=$('accountCardPreview');if(cardPreview)cardPreview.removeAttribute('src');
 $('accountCardModal')?.classList.remove('open');
 invalidateLeaderboardPhoto(userId);
 if(settingsPhotoUrl){URL.revokeObjectURL(settingsPhotoUrl);settingsPhotoUrl=null}
 const avatar=$('accountSettingsAvatar');if(avatar)avatar.textContent='👤';
 $('accountNameLabel').textContent='الحساب الشخصي';
 $('welcomeUserTitle').textContent='أهلاً بك في دليل المسلم 🌙';
 renderLeaderboard();showGate();
 $('accountError').textContent='تم تسجيل الخروج فقط. حسابك وتقدمك محفوظان؛ ادخل بنفس اسم المستخدم وكلمة المرور للعودة إلى لوحة المتصدرين.';
}
function isDesktopDevice(){
 return !!(window.matchMedia&&window.matchMedia('(min-width: 760px)').matches)&&!/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent||'');
}
function refreshPairButton(){const button=$('accountPairButton');if(button)button.hidden=!isDesktopDevice()}
function loadPairQrLibrary(){
 if(window.QRCode)return Promise.resolve();
 return new Promise((resolve,reject)=>{
  const script=document.createElement('script');script.src='https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';script.async=true;
  script.onload=()=>window.QRCode?resolve():reject(new Error('تعذر تحميل مولّد QR.'));
  script.onerror=()=>reject(new Error('تعذر تحميل مولّد QR. تحقق من الاتصال بالإنترنت.'));
  document.head.appendChild(script);
 });
}
async function openDesktopPairModal(){
 if(!isDesktopDevice())return;
 const modal=$('accountPairModal'),box=$('desktopPairQr'),status=$('desktopPairStatus');
 if(!modal||!box||!status)return;
 closeDesktopPairModal();modal.classList.add('open');box.innerHTML='<span style="color:#33280e;font-size:12px">جارٍ إنشاء رمز الربط...</span>';status.textContent='جارٍ تجهيز رمز مؤقت وآمن...';
 try{
  const response=await fetch('/api/pair/create',{method:'POST',credentials:'same-origin',cache:'no-store'});
  const result=await response.json().catch(()=>({}));
  if(!response.ok||!result.token)throw new Error(result.error||'تعذر إنشاء رمز الربط.');
  const token=String(result.token);pairingToken=token;
  await loadPairQrLibrary();
  if(pairingToken!==token)return;
  box.innerHTML='';
  new QRCode(box,{text:'DALILPAIR:'+token,width:250,height:250,colorDark:'#111111',colorLight:'#ffffff',correctLevel:QRCode.CorrectLevel.M});
  status.textContent='افتح التطبيق على الهاتف ← الإعدادات ← مسح QR. الرمز صالح لمدة ٥ دقائق.';
  pollDesktopPair(token,Number(result.expiresAt)||Math.floor(Date.now()/1000)+300);
 }catch(error){
  status.textContent=error.message||'تعذر إنشاء رمز الربط. تأكد من إعداد قاعدة الحسابات وإعادة النشر.';
 }
}
async function pollDesktopPair(token,expiresAt){
 while(pairingToken===token&&Math.floor(Date.now()/1000)<expiresAt){
  try{
   const response=await fetch('/api/pair/status?token='+encodeURIComponent(token),{method:'GET',credentials:'same-origin',cache:'no-store'});
   const result=await response.json().catch(()=>({}));
   if(response.ok&&result.status==='ready'&&result.user){
    pairingToken=null;closeDesktopPairModal();finishLogin({...result.user,cloudAccount:true});
    showToast('تم تسجيل الدخول على الكمبيوتر بنجاح.');
    return;
   }
   if(response.status===410||result.status==='expired'){
    $('desktopPairStatus').textContent='انتهت صلاحية الرمز. أغلق النافذة وافتح QR جديدًا.';pairingToken=null;return;
   }
   if(!response.ok&&response.status!==404)throw new Error(result.error||'تعذر متابعة الربط.');
   $('desktopPairStatus').textContent='في انتظار مسح الرمز من الهاتف...';
  }catch(error){
   if(pairingToken!==token)return;
   $('desktopPairStatus').textContent=error.message||'انقطع الاتصال مؤقتًا؛ جارٍ إعادة المحاولة.';
  }
  await new Promise(resolve=>setTimeout(resolve,1500));
 }
 if(pairingToken===token){pairingToken=null;$('desktopPairStatus').textContent='انتهت صلاحية الرمز. اعرض رمزًا جديدًا للمحاولة مرة أخرى.'}
}
function closeDesktopPairModal(){
 pairingToken=null;
 const modal=$('accountPairModal');if(modal)modal.classList.remove('open');
}
function extractPairToken(raw){
 const value=String(raw||'').trim();
 if(value.startsWith('DALILPAIR:'))return value.slice(10).trim().toLowerCase();
 try{const url=new URL(value);const token=url.searchParams.get('dalil_pair');if(token)return token.toLowerCase()}catch(error){}
 return /^[a-f0-9]{64}$/i.test(value)?value.toLowerCase():'';
}
async function openPairScanner(){
 if(!currentUser){showGate();return}
 const modal=$('pairScanModal'),video=$('pairScannerVideo'),status=$('pairScanStatus');
 if(!modal||!video||!status)return;
 modal.classList.add('open');status.textContent='جارٍ فتح الكاميرا...';
 if(!('BarcodeDetector'in window)){
  status.textContent='المتصفح لا يدعم مسح QR داخل التطبيق. افتح دليل المسلم في Chrome محدّث على الهاتف.';
  return;
 }
 try{
  const detector=new BarcodeDetector({formats:['qr_code']});
  pairScannerStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
  video.srcObject=pairScannerStream;await video.play();pairScannerActive=true;
  status.textContent='وجّه الكاميرا إلى رمز QR الظاهر على شاشة الكمبيوتر.';
  scanPairFrame(detector);
 }catch(error){
  status.textContent=error.name==='NotAllowedError'?'اسمح باستخدام الكاميرا من إعدادات المتصفح ثم حاول مرة أخرى.':'تعذر تشغيل الكاميرا. تأكد من دعمها والسماح باستخدامها.';
 }
}
async function scanPairFrame(detector){
 if(!pairScannerActive)return;
 const video=$('pairScannerVideo');
 try{
  if(video&&video.readyState>=2){
   const codes=await detector.detect(video);
   if(codes&&codes.length){
    const token=extractPairToken(codes[0].rawValue);
    if(token){pairScannerActive=false;await claimPairingToken(token);return}
   }
  }
 }catch(error){}
 if(pairScannerActive)pairScannerFrame=requestAnimationFrame(()=>scanPairFrame(detector));
}
async function claimPairingToken(token){
 const status=$('pairScanStatus');if(status)status.textContent='تمت قراءة الرمز؛ جارٍ ربط الكمبيوتر بحسابك...';
 try{
  const response=await fetch('/api/pair/claim',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});
  const result=await response.json().catch(()=>({}));
  if(!response.ok||!result.success)throw new Error(result.error||'تعذر ربط الكمبيوتر.');
  closePairScanner();
  showToast('تم ربط الكمبيوتر بحساب '+(result.linkedUsername||currentUser.name)+'، وسيتم تسجيل الدخول عليه.');
 }catch(error){
  if(status)status.textContent=error.message||'تعذر ربط الكمبيوتر. حاول مسح رمز جديد.';
  pairScannerActive=true;
  try{const detector=new BarcodeDetector({formats:['qr_code']});scanPairFrame(detector)}catch(e){}
 }
}
function closePairScanner(){
 pairScannerActive=false;
 if(pairScannerFrame)cancelAnimationFrame(pairScannerFrame);
 pairScannerFrame=0;
 if(pairScannerStream){pairScannerStream.getTracks().forEach(track=>track.stop());pairScannerStream=null}
 const video=$('pairScannerVideo');if(video){video.pause();video.srcObject=null}
 const modal=$('pairScanModal');if(modal)modal.classList.remove('open');
}

function openReleaseNotes(manual){$('releaseVersion').textContent='الإصدار '+VERSION;$('releaseModal').classList.add('open');if(typeof window.renderReleaseArchivePage==='function')window.renderReleaseArchivePage(0);if(manual)$('releaseModal').dataset.manual='1'}
function closeReleaseNotes(){localStorage.setItem('dalil_seen_release_version',VERSION);$('releaseModal').classList.remove('open');delete $('releaseModal').dataset.manual;if(pendingAccountCardUser){const user=pendingAccountCardUser;pendingAccountCardUser=null;setTimeout(()=>showAccountCard(user),260)}}
function secondsLabel(n){n=Math.max(0,Math.floor(n||0));const h=Math.floor(n/3600),m=Math.floor(n%3600/60),s=n%60;return h?h+' س '+m+' د':m?m+' د '+s+' ث':s+' ث'}

function queueLeaderboardPhoto(id){if(leaderboardPhotoChecked.has(id)||leaderboardPhotoPending.has(id))return;leaderboardPhotoPending.add(id);readStoredPhoto(id).then(blob=>{if(blob){const url=URL.createObjectURL(blob);leaderboardPhotoUrls.set(id,url)}leaderboardPhotoChecked.add(id);leaderboardPhotoPending.delete(id);renderLeaderboard()}).catch(()=>{leaderboardPhotoChecked.add(id);leaderboardPhotoPending.delete(id)})}
function invalidateLeaderboardPhoto(id){const old=leaderboardPhotoUrls.get(id);if(old)URL.revokeObjectURL(old);leaderboardPhotoUrls.delete(id);leaderboardPhotoChecked.delete(id);}
function leaderboardAvatar(user,large){const url=leaderboardPhotoUrls.get(user.id);if(!url)queueLeaderboardPhoto(user.id);const cls=large?'leader-avatar':'leader-row-avatar';return '<div class="'+cls+'">'+(url?'<img src="'+url+'" alt="">':'👤')+'</div>'}
function formatLastActive(stamp){if(!stamp)return 'لم يبدأ الاستماع بعد';const diff=Math.max(0,Date.now()-Number(stamp));if(diff<60000)return 'آخر نشاط منذ لحظات';if(diff<3600000)return 'آخر نشاط منذ '+Math.floor(diff/60000)+' د';return 'آخر نشاط '+new Date(stamp).toLocaleDateString('ar-EG')}
function renderLeaderboard(){
 const top=$('leaderboardTop'),rest=$('leaderboardRest');if(!top||!rest)return;
 const users=loadUsers().slice().sort((a,b)=>(b.listenSeconds||0)-(a.listenSeconds||0)||(b.points||0)-(a.points||0));
 const totalSeconds=users.reduce((sum,u)=>sum+(Number(u.listenSeconds)||0),0);
 const points=users.reduce((sum,u)=>sum+(Number(u.points)||0),0);
 const audio=$('mushafAudio'),listening=!!(currentUser&&audio&&!audio.paused&&!audio.ended);
 const summary=$('leaderboardSummary');
 if(summary)summary.innerHTML='<div class="leader-summary-card"><b>'+users.length.toLocaleString('ar-EG')+'</b><small>إجمالي الحسابات</small></div><div class="leader-summary-card"><b>'+points.toLocaleString('ar-EG')+'</b><small>إجمالي النقاط</small></div><div class="leader-summary-card"><b>'+secondsLabel(totalSeconds)+'</b><small>وقت الاستماع الكلي</small></div>';
 const medals=['🥇','🥈','🥉'];
 top.innerHTML=users.slice(0,3).map((u,i)=>{
  const isCurrent=currentUser&&u.id===currentUser.id, isListening=isCurrent&&listening;
  const ayahs=Number(u.totalAyahsListened)||0,days=Number(u.activeDays)||0;
  return '<div class="leader-card rank-'+(i+1)+'"><div class="leader-medal">'+medals[i]+'</div>'+leaderboardAvatar(u,true)+'<div class="leader-rank">المركز <bdi dir="ltr">'+(i+1).toLocaleString('ar-EG')+'</bdi></div><div class="leader-name" dir="auto">'+escapeHTML(u.name)+(isCurrent?'<span class="leader-current-tag">أنت</span>':'')+'</div><div class="leader-stats">⭐ '+(u.points||0)+' نقطة<br>⏱ '+secondsLabel(u.listenSeconds)+'<br>📖 '+ayahs+' آية · 📅 '+days+' يوم</div>'+(isListening?'<span class="leader-listening">● يستمع الآن</span>':'')+'</div>';
 }).join('')||'<p class="muted" style="grid-column:1/-1;text-align:center">لسه مفيش متصدرين. أنشئ حسابًا وابدأ الاستماع.</p>';
 rest.innerHTML=users.slice(3).map((u,i)=>{
  const isCurrent=currentUser&&u.id===currentUser.id, isListening=isCurrent&&listening;
  return '<div class="leader-row"><span class="rank-num"><bdi dir="ltr">'+(i+4).toLocaleString('ar-EG')+'</bdi></span>'+leaderboardAvatar(u,false)+'<div class="leader-row-main"><b dir="auto">'+escapeHTML(u.name)+(isCurrent?'<span class="leader-current-tag">أنت</span>':'')+'</b><small class="leader-row-meta">⭐ '+(u.points||0)+' نقطة · 📖 '+(Number(u.totalAyahsListened)||0)+' آية · 📅 '+(Number(u.activeDays)||0)+' يوم</small><small class="leader-row-meta">'+(isListening?'<span class="leader-listening">● يستمع الآن</span>':formatLastActive(u.lastActiveAt))+'</small></div><strong class="leader-row-time">⏱ '+secondsLabel(u.listenSeconds)+'</strong></div>';
 }).join('')|| (users.length?'':'<p class="muted" style="font-size:11px">لا توجد حسابات بعد.</p>');
}
function markUserActive(){if(!currentUser)return;const now=Date.now(),date=new Date(now),day=date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-'+String(date.getDate()).padStart(2,'0');if(currentUser.lastActiveDay!==day){currentUser.lastActiveDay=day;currentUser.activeDays=(Number(currentUser.activeDays)||0)+1}currentUser.lastActiveAt=now}
function startLeaderboardLive(){if(leaderboardTimer)return;renderLeaderboard();leaderboardTimer=setInterval(renderLeaderboard,1000)}
function stopLeaderboardLive(){if(leaderboardTimer){clearInterval(leaderboardTimer);leaderboardTimer=null}}

function startClock(){if(listenTimer)return;listenTimer=setInterval(()=>{const audio=$('mushafAudio');if(!currentUser||!audio||audio.paused||audio.ended)return;currentUser.listenSeconds=(currentUser.listenSeconds||0)+1;saveUser();renderLeaderboard()},1000)}
function stopClock(){if(listenTimer){clearInterval(listenTimer);listenTimer=null}}
function awardPoint(ayah){if(!currentUser)return;const d=new Date(),day=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'),key=day+':'+Number(ayah);currentUser.claims=currentUser.claims||{};if(currentUser.claims[key])return;currentUser.claims[key]=Date.now();const cutoff=Date.now()-8*86400000;Object.keys(currentUser.claims).forEach(k=>{if(currentUser.claims[k]<cutoff)delete currentUser.claims[k]});currentUser.points=(currentUser.points||0)+1;saveUser();renderLeaderboard();showToast('⭐ أحسنت! كسبت نقطة لسماع آية جديدة اليوم.')}
function hookPages(){const os=window.showPage;if(os&&!os.__dalilWrapped){const w=function(page){const r=os.apply(this,arguments);if(currentUser){currentUser.lastPage=page;saveUser()}if(page==='leaderboard')renderLeaderboard();return r};w.__dalilWrapped=true;window.showPage=w}const oo=window.openMushafReader;if(oo&&!oo.__dalilWrapped){const w=function(){if(currentUser){currentUser.lastPage='quran';saveUser()}return oo.apply(this,arguments)};w.__dalilWrapped=true;window.openMushafReader=w}const oc=window.closeMushafReader;if(oc&&!oc.__dalilWrapped){const w=function(){const r=oc.apply(this,arguments);if(currentUser){const p=document.querySelector('.nav-btn.active')?.dataset.page;currentUser.lastPage=p&&p!=='quran'?p:'home';saveUser()}return r};w.__dalilWrapped=true;window.closeMushafReader=w}const op=window.playMushafAyah;if(op&&!op.__dalilWrapped){const w=async function(number){const r=await op.apply(this,arguments),audio=$('mushafAudio');if(audio&&typeof audio.onended==='function'){const old=audio.onended;audio.onended=function(event){let done=false;try{done=typeof mushafRepeatRemaining!=='undefined'&&mushafRepeatRemaining<=0}catch(e){done=true}if(done)awardPoint(number);return old.call(this,event)}}return r};w.__dalilWrapped=true;window.playMushafAyah=w}const audio=$('mushafAudio');if(audio&&!audio.dataset.dalilClockBound){audio.addEventListener('playing',startClock);audio.addEventListener('pause',stopClock);audio.addEventListener('ended',stopClock);audio.dataset.dalilClockBound='1'}}
window.setAccountMode=setAccountMode;window.toggleAccountPassword=toggleAccountPassword;window.submitAccount=submitAccount;window.previewAccountPhoto=previewAccountPhoto;window.updateAccountPhoto=updateAccountPhoto;window.openAccountCardForCurrentUser=openAccountCardForCurrentUser;window.saveAccountCard=saveAccountCard;window.closeAccountCard=closeAccountCard;window.logoutAccount=logout;window.openReleaseNotes=openReleaseNotes;window.closeReleaseNotes=closeReleaseNotes;window.renderLocalLeaderboard=renderLeaderboard;window.updateAccountPointsFromServer=function(points){if(!currentUser)return;currentUser.points=Math.max(Number(currentUser.points)||0,Number(points)||0);saveUserLocal();renderLeaderboard()};window.openDesktopPairModal=openDesktopPairModal;window.closeDesktopPairModal=closeDesktopPairModal;window.openPairScanner=openPairScanner;window.closePairScanner=closePairScanner;
hookPages();setTimeout(hookPages,100);setTimeout(hookPages,700);setTimeout(restoreSession,0);setTimeout(refreshPairButton,0);window.addEventListener('resize',refreshPairButton);
})();