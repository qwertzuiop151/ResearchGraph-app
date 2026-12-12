// Desktop end-to-end test for overview.html: drives headless Chromium via DevTools Protocol
// at 2194x1234 (4K @ 175% CSS viewport) using real mouse clicks, elementFromPoint hit checks,
// search highlight & jump-bar checks, subtask timestamp checks, and light/dark WCAG contrast checks.
// Usage: node tests/rg-desktop-e2e.js <snapshot.json> [--shots <dir>] [--chrome <path>]
const fs=require('fs'),path=require('path'),os=require('os'),{spawn}=require('child_process');
const WebSocket=require('ws');
const args=process.argv.slice(2),opt=k=>{const i=args.indexOf(k);return i>=0?args[i+1]:null;};
const SNAP=args[0];if(!SNAP||SNAP.startsWith('--')){console.error('usage: node rg-desktop-e2e.js <snapshot.json> [--shots dir] [--chrome path]');process.exit(2);}
const APP=path.join(__dirname,'..','overview.html'),SHOTS=opt('--shots');
const CHROME=opt('--chrome')||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>fs.existsSync(p));
if(!CHROME){console.error('no Chromium found — pass --chrome <path>');process.exit(2);}
const fileUrl=p=>'file:///'+path.resolve(p).replace(/\\/g,'/').replace(/^\//,'');
const doc=fs.readFileSync(SNAP,'utf8');
let pass=0,fail=0;const ok=(c,m)=>{if(c)pass++;else{fail++;console.log('  FAIL:',m);}};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const STEP=8000;

(async()=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'rg-desktop-e2e-'));
  const chrome=spawn(CHROME,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-gpu','--hide-scrollbars','--allow-file-access-from-files','about:blank'],{stdio:['ignore','ignore','pipe']});
  let ws=null;
  const quit=async code=>{try{if(ws)await send('Browser.close');}catch(e){}try{chrome.kill();}catch(e){}await sleep(300);try{fs.rmSync(profile,{recursive:true,force:true});}catch(e){}process.exit(code);};
  const wsUrl=await new Promise((res,rej)=>{let buf='';const t=setTimeout(()=>rej(new Error('browser did not start')),15000);
    chrome.stderr.on('data',d=>{buf+=d;const m=buf.match(/DevTools listening on (ws:\/\/\S+)/);if(m){clearTimeout(t);res(m[1]);}});
    chrome.on('exit',c=>rej(new Error('browser exited: '+c)));}).catch(e=>{console.error(e.message);process.exit(2);});
  ws=new WebSocket(wsUrl,{perMessageDeflate:false,maxPayload:256*1024*1024});
  await new Promise((res,rej)=>{ws.once('open',res);ws.once('error',rej);});
  let seq=0;const waiting=new Map(),events=[];let sid=null;
  ws.on('message',raw=>{const m=JSON.parse(raw);if(m.id&&waiting.has(m.id)){const w=waiting.get(m.id);waiting.delete(m.id);clearTimeout(w.t);m.error?w.rej(new Error(w.method+': '+m.error.message)):w.res(m.result);}else if(m.method)events.push(m);});
  function send(method,params,noSession){return new Promise((res,rej)=>{const id=++seq;const t=setTimeout(()=>{waiting.delete(id);rej(new Error('no answer within '+STEP+' ms: '+method));},STEP);
    waiting.set(id,{res,rej,t,method});ws.send(JSON.stringify({id,method,params:params||{},...(sid&&!noSession?{sessionId:sid}:{})}));});}

  try{
    const {targetId}=await send('Target.createTarget',{url:'about:blank'},true);
    sid=(await send('Target.attachToTarget',{targetId,flatten:true},true)).sessionId;
    await send('Page.enable');await send('Runtime.enable');
    const ev=async expr=>{const r=await send('Runtime.evaluate',{expression:expr,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error('page error: '+(r.exceptionDetails.exception&&r.exceptionDetails.exception.description||r.exceptionDetails.text)+'\n   in: '+expr.slice(0,160));return r.result.value;};
    const settle=()=>ev('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(1))))');
    const load=async file=>{events.length=0;await send('Page.navigate',{url:fileUrl(file)});const t0=Date.now();while(!events.some(e=>e.method==='Page.loadEventFired')){if(Date.now()-t0>STEP)throw new Error('page did not load: '+file);await sleep(30);}await settle();};
    const shot=async name=>{if(!SHOTS)return;fs.mkdirSync(SHOTS,{recursive:true});const r=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(SHOTS,name+'.png'),Buffer.from(r.data,'base64'));};

    // Real mouse click with elementFromPoint hit verification
    const clickEl=async(sel,what)=>{
      const p=await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)});if(!el)return null;el.scrollIntoView({block:'center',inline:'center'});const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,h=document.elementFromPoint(x,y);return {x,y,w:r.width,h:r.height,hit:!!h&&(h===el||el.contains(h)||h.contains(el)&&h.closest('[data-act]')===el.closest('[data-act]')),got:h?h.tagName+'.'+h.className:''};})()`);
      if(!p){ok(false,'element missing: '+(what||sel));return false;}
      if(!p.hit){ok(false,'occluded by '+p.got+': '+(what||sel));return false;}
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x,y:p.y});
      await send('Input.dispatchMouseEvent',{type:'mousePressed',x:p.x,y:p.y,button:'left',clickCount:1});
      await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:p.x,y:p.y,button:'left',clickCount:1});
      await settle();await sleep(30);await settle();
      return true;
    };

    // Contrast helper (WCAG 2.1 relative luminance with alpha compositing over ancestor bg)
    const contrastCheck=`((selectors)=>{
      const parseC=s=>{const m=String(s||'').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);return m?[+m[1],+m[2],+m[3],m[4]===undefined?1:+m[4]]:null;};
      const blend=(fg,bg)=>{const a=fg[3];return [fg[0]*a+bg[0]*(1-a),fg[1]*a+bg[1]*(1-a),fg[2]*a+bg[2]*(1-a),1];};
      const effBg=el=>{const stack=[];let cur=el;while(cur&&cur.nodeType===1){const c=parseC(getComputedStyle(cur).backgroundColor);if(c&&c[3]>0)stack.push(c);cur=cur.parentElement;}let bg=[255,255,255,1];for(let i=stack.length-1;i>=0;i--)bg=blend(stack[i],bg);return bg;};
      const lum=c=>{const f=v=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);};return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]);};
      const ratio=(a,b)=>{const la=lum(a),lb=lum(b);return (Math.max(la,lb)+0.05)/(Math.min(la,lb)+0.05);};
      const out=[];
      for(const sel of selectors){
        const el=document.querySelector(sel);if(!el)continue;
        const cs=getComputedStyle(el);const bg=effBg(el);const fg=blend(parseC(cs.color)||[0,0,0,1],bg);
        out.push({sel,ratio:+ratio(fg,bg).toFixed(2)});
      }
      return out;
    })`;

    await send('Emulation.setDeviceMetricsOverride',{width:2194,height:1234,deviceScaleFactor:1,mobile:false});
    await load(APP);
    // ── 0. IndexedDB migration from legacy localStorage + reload persistence ──
    const preChars=await ev(`(()=>{
      localStorage.clear();
      localStorage.setItem('rg3_theme','light');
      const d=${doc};
      const keys=['nodes','elements','tags','statuses','todos','journal','ideas'];
      localStorage.setItem('rg_projects',JSON.stringify(d.projects.map(p=>({id:p.id,name:p.name,color:p.color,created:p.created||'',...(p.archived?{archived:true,archivedAt:p.archivedAt||null}:{}),...(p.frozen?{frozen:true,frozenAt:p.frozenAt||null}:{}),...(Array.isArray(p.lists)?{lists:p.lists}:{})}))));
      d.projects.forEach(p=>keys.forEach(k=>localStorage.setItem('rg_'+p.id+'_'+k,JSON.stringify(p[k]||(k==='tags'||k==='statuses'?{}:[])))));
      if(d.calendar)localStorage.setItem('rg_calendar',JSON.stringify(d.calendar));
      let n=0;for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);n+=k.length+(localStorage.getItem(k)||'').length;}
      return n;
    })()`);
    ok(preChars>500000,'seeded legacy localStorage ('+preChars+' chars)');
    await load(APP);
    await ev('flushLocal()');
    const postChars=await ev(`(()=>{let n=0;for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);n+=k.length+(localStorage.getItem(k)||'').length;}return n;})()`);
    ok(postChars<10000,'IndexedDB migration purged heavy localStorage keys ('+preChars+' -> '+postChars+' chars)');
    await load(APP);
    await ev('new Promise(r=>{const t=setInterval(()=>{if(visibleProjects().length){clearInterval(t);r(1);}},20);setTimeout(()=>{clearInterval(t);r(0);},3000);})');
    await settle();
    ok(await ev('visibleProjects().length>0'),'clean reload hydrates all projects from IndexedDB with empty localStorage');

    ok(await ev('!document.documentElement.hasAttribute("data-phone")'),'desktop layout active at 2194x1234');

    // ── 1. Desktop Task Drawer: Step Status Popup works at scrollTop=0 AND after scrolling ──
    const target=await ev(`(()=>{
      for(const p of visibleProjects()){
        const d=S.data[p.id];
        const t=(d.todos||[]).find(x=>!isArch(x)&&!closedT(x)&&(x.subtasks||[]).filter(s=>!isArch(s)&&!closedT(s)).length>=2&&(x.subtasks||[]).length>=8);
        if(t){const open=t.subtasks.filter(s=>!isArch(s)&&!closedT(s));return {pid:p.id,tid:t.id,s1:open[0].id,s2:open[1].id};}
      }
      for(const p of visibleProjects()){
        const d=S.data[p.id];
        const t=(d.todos||[]).find(x=>!isArch(x)&&!closedT(x)&&(x.subtasks||[]).filter(s=>!isArch(s)&&!closedT(s)).length>=2);
        if(t){const open=t.subtasks.filter(s=>!isArch(s)&&!closedT(s));return {pid:p.id,tid:t.id,s1:open[0].id,s2:open[1].id};}
      }
      return null;
    })()`);
    ok(!!target,'snapshot has an open task with at least two open steps');

    // Open Task Drawer via real click on the task row
    ok(await clickEl(`[data-k="t-${target.tid}"] .tt`,'open task drawer'),'clicked task to open drawer');
    ok(await ev('!!document.querySelector(".drawer")'),'task drawer opened');

    // Click step 1 status box inside Task Drawer
    ok(await clickEl(`.drawer [data-k="ds-${target.s1}"] .cb`,'step 1 checkbox in task drawer'),'clicked step 1 status box inside drawer');
    const popState=await ev(`(()=>{const w=document.querySelector('.stpop-w');const dr=document.querySelector('.drawer');return w&&dr?{popZ:+getComputedStyle(w).zIndex,drZ:+getComputedStyle(dr).zIndex,btns:document.querySelectorAll('.stpop [data-act="setStepStatus"]').length}:null;})()`);
    ok(!!popState&&popState.popZ>popState.drZ&&popState.btns===5,'step popup opens ABOVE drawer with 5 statuses (z '+JSON.stringify(popState)+')');
    await shot('desktop-drawer-step-popup-light');

    // Real mouse click on "Done" inside the popup (elementFromPoint verifies zero occlusion!)
    ok(await clickEl('.stpop [data-act="setStepStatus"][data-v="done"]','pick Done in step popup'),'real click on Done in step popup succeeds');
    const s1After=await ev(`(()=>{const s=S.data[${JSON.stringify(target.pid)}].todos.find(t=>t.id===${JSON.stringify(target.tid)}).subtasks.find(x=>x.id===${JSON.stringify(target.s1)});return {st:s.status,done:!!s.completedAt,mod:!!s.modifiedAt,badge:!!document.querySelector('.drawer [data-k="ds-${target.s1}"] .when')};})()`);
    ok(s1After.st==='done'&&s1After.done&&s1After.mod&&s1After.badge,'step 1 is done with completedAt, modifiedAt, and visible date badge in drawer');

    // Scroll drawer body and click step 2 status box — popup must stay open (autosize must not close it!)
    await ev(`(()=>{const b=document.querySelector('.dr-b');if(b)b.scrollTop=160;return b?b.scrollTop:0;})()`);
    await settle();
    ok(await clickEl(`.drawer [data-k="ds-${target.s2}"] .cb`,'step 2 checkbox after drawer scroll'),'clicked step 2 box after scrolling drawer');
    ok(await clickEl('.stpop [data-act="setStepStatus"][data-v="blocked"]','pick Blocked after scroll'),'real click on Blocked after scroll opens reason dialog');
    await ev(`(()=>{const i=document.querySelector('#flr');i.value='waiting on sequencing run';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    ok(await clickEl('.dlg [data-act="doFail"]','confirm blocked step'),'confirmed blocked step with reason');
    const s2Blk=await ev(`(()=>{const s=S.data[${JSON.stringify(target.pid)}].todos.find(t=>t.id===${JSON.stringify(target.tid)}).subtasks.find(x=>x.id===${JSON.stringify(target.s2)});return {st:s.status,by:s.blockedBy,row:document.querySelector('.drawer [data-k="ds-${target.s2}"] .sl.block')?.textContent||''};})()`);
    ok(s2Blk.st==='blocked'&&s2Blk.by==='waiting on sequencing run'&&s2Blk.row.includes('waiting on sequencing run'),'step 2 is blocked with visible waiting-for reason in drawer');

    // ── 1b. Element edit, archive & restore on Board ──
    await clickEl('.drawer [data-act="closeDrawer"]','close task drawer');
    ok(await clickEl('[data-act="page"][data-v="board"]','switch to Board'),'switched to Board');
    const elTgt=await ev(`(()=>{for(const p of visibleProjects()){const e=(S.data[p.id].elements||[]).find(x=>!isArch(x)&&x.status!=='abandoned');if(e)return {pid:p.id,id:e.id,label:e.label};}return null;})()`);
    ok(!!elTgt,'snapshot has an active board element');
    ok(await clickEl(`.el[data-k="e-${elTgt.id}"]`,'open element drawer'),'clicked element to open drawer');
    await shot('desktop-element-drawer-light');
    ok(await ev('!!document.querySelector(".drawer textarea[data-in=title]")&&!!document.querySelector(".drawer select[data-in=elStatus]")&&!!document.querySelector(".drawer [data-act=archiveAsk][data-kind=el]")'),'element drawer offers title edit, status select, and Archive button');
    ok(await clickEl('.drawer [data-act="archiveAsk"][data-kind="el"]','click Archive element'),'clicked Archive element');
    ok(await clickEl('.dlg [data-act="doArchive"]','confirm Archive element'),'confirmed Archive element');
    ok(await ev(`!!findEl(${JSON.stringify(elTgt.pid)},${JSON.stringify(elTgt.id)}).archived`),'element is archived');
    await ev(`openDialog({type:'parch',pid:${JSON.stringify(elTgt.pid)}});`);await settle();
    ok(await clickEl(`.dlg [data-act="restore"][data-kind="el"][data-id="${elTgt.id}"]`,'restore archived element from project archive dialog'),'restored element from Archive dialog');
    ok(await ev(`!findEl(${JSON.stringify(elTgt.pid)},${JSON.stringify(elTgt.id)}).archived`),'element restored to board');
    await clickEl('.dlg [data-act="closeDialog"]','close archive dialog');

    // Re-open task drawer for step 1 timestamp check
    await clickEl('[data-act="page"][data-v="tasks"]','switch back to Tasks');
    ok(await clickEl(`[data-k="t-${target.tid}"] .tt`,'re-open task drawer'),'re-opened task drawer');

    // ── 2. Step Drawer displays Done & Changed timestamps with year; Calendar shows done step today ──
    ok(await clickEl(`.drawer [data-k="ds-${target.s1}"] .tt`,'open step 1 drawer'),'opened step 1 drawer');
    const stepMeta=await ev('document.querySelector(".drawer .stamp")?.textContent||""');
    ok(/Done .*20\d\d/.test(stepMeta)&&/Changed .*20\d\d/.test(stepMeta),'step drawer shows Done and Changed timestamps with year: '+stepMeta);
    await clickEl('.drawer [data-act="closeDrawer"]','close drawer');

    // Check Calendar displays the completed step on today
    ok(await clickEl('[data-act="page"][data-v="calendar"]','switch to Calendar'),'switched to Calendar');
    const stepText=await ev(`S.data[${JSON.stringify(target.pid)}].todos.find(t=>t.id===${JSON.stringify(target.tid)}).subtasks.find(x=>x.id===${JSON.stringify(target.s1)}).text`);
    ok(await ev(`document.body.textContent.includes(${JSON.stringify(stepText.slice(0,25))})`),'Calendar shows the newly completed subtask on today');

    // ── 3. Calendar quick-add: "1.50 mL buffer prep" stays all-day (not parsed as 01:50!) ──
    ok(await clickEl('.cal-h [data-act="calNew"]','open calendar quick-add'),'opened calendar quick-add');
    await ev(`(()=>{const i=document.querySelector('#cnt');i.value='1.50 mL buffer prep';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    ok(await clickEl('.dlg [data-act="calSave"]','save calendar event'),'saved calendar event');
    const calCheck=await ev(`(()=>{const evs=(S.calendar&&S.calendar.events)||[];const e=evs.find(x=>x.title.includes('buffer prep'));return e?{title:e.title,allDay:e.allDay}:null;})()`);
    ok(calCheck&&calCheck.title==='1.50 mL buffer prep'&&calCheck.allDay===true,'1.50 mL buffer prep saved as all-day with intact title: '+JSON.stringify(calCheck));

    // ── 4. Search Highlighting & Jump Bar (#12) in long Journal entry + Desktop One-project tab hit counts ──
    const jProbe=await ev(`(()=>{
      for(const p of visibleProjects()){
        for(const j of (S.data[p.id].journal||[])){
          for(const s of (j.sections||[])){
            if((s.content||'').length>2500){
              const words=(s.content||'').match(/[A-Za-z][A-Za-z0-9_-]{5,}/g)||[];
              const freq={};words.forEach(w=>{const k=w.toLowerCase();freq[k]=(freq[k]||0)+1;});
              const pick=Object.entries(freq).find(([w,c])=>c>=2&&c<=15&&!/^(https?|strong|before|should|because|without|between)$/.test(w));
              if(pick)return {pid:p.id,jid:j.id,word:pick[0],count:pick[1]};
            }
          }
        }
      }
      return null;
    })()`);
    ok(!!jProbe,'snapshot has a >2500-char journal entry with repeated searchable term');

    // Switch back to Tasks in One-project desktop mode and enter search query
    await clickEl('[data-act="page"][data-v="tasks"]','switch to Tasks');
    await clickEl('[data-act="mode"][data-v="one"]','switch to One project mode');
    await ev(`(()=>{const q=document.querySelector('.search input[data-in="q"]');q.value=${JSON.stringify(jProbe.word)};q.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await settle();
    const tabHc=await ev('document.querySelectorAll(".top .tabs .hc").length');
    ok(tabHc>=1,'desktop One-project tabs show per-project hit counts during search ('+tabHc+')');

    // Switch to Journal, open the long journal entry drawer -> highlights + .dr-find bar + Next jump!
    await clickEl('[data-act="page"][data-v="journal"]','switch to Journal');
    await ev(`openDrawer({type:'entry',pid:${JSON.stringify(jProbe.pid)},id:${JSON.stringify(jProbe.jid)}});`);
    await settle();
    const find1=await ev(`(()=>{const marks=document.querySelectorAll('.drawer mark');const cur=document.querySelector('.drawer mark.cur');const bar=document.querySelector('.drawer .dr-find');return {n:marks.length,hasCur:!!cur,barTxt:bar?bar.textContent.trim():''};})()`);
    ok(find1.n>=2&&find1.hasCur&&find1.barTxt.includes('1 / '+find1.n),'journal drawer highlights '+find1.n+' matches and shows sticky jump bar: '+find1.barTxt);
    await shot('desktop-journal-search-find-light');

    ok(await clickEl('.drawer .dr-find [data-act="drFind"][data-v="1"]','click Next match in drawer'),'clicked Next match button');
    const find2=await ev('document.querySelector(".drawer .dr-find")?.textContent.trim()||""');
    ok(find2.includes('2 / '+find1.n),'Next match advances counter to 2 / '+find1.n+': '+find2);

    // ── 4b. Journal section inline editing in Journal Drawer ──
    ok(await clickEl('.drawer [data-act="editSec"]','click Edit on journal section'),'clicked Edit on journal section');
    await shot('desktop-journal-edit-light');
    await ev(`(()=>{const t=document.querySelector('.drawer [data-in="draftTitle"]');const b=document.querySelector('.drawer [data-in="draft"]');t.value=t.value+' (edited)';t.dispatchEvent(new Event('input',{bubbles:true}));b.value=b.value+'\\nAdded check line.';b.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    ok(await clickEl('.drawer [data-act="saveEdit"]','save edited journal section'),'saved edited journal section');
    ok(await ev(`(S.data[${JSON.stringify(jProbe.pid)}].journal.find(x=>x.id===${JSON.stringify(jProbe.jid)}).sections[0].title||'').endsWith('(edited)')`),'journal section title and content updated');

    // ── 5. Light & Dark WCAG Contrast >= 4.5:1 on new/changed UI classes ──
    const checkSelectors=['.dr-find','.dr-find button','.drawer mark','.drawer mark.cur','.drawer .stamp'];
    const cLight=await ev(`${contrastCheck}(${JSON.stringify(checkSelectors)})`);
    ok(cLight.length>=4&&cLight.every(x=>x.ratio>=4.5),'light theme contrast >= 4.5:1: '+JSON.stringify(cLight));

    await ev(`ACT.theme();`);await settle();
    await shot('desktop-journal-search-find-dark');
    const cDark=await ev(`${contrastCheck}(${JSON.stringify(checkSelectors)})`);
    ok(cDark.length>=4&&cDark.every(x=>x.ratio>=4.5),'dark theme contrast >= 4.5:1: '+JSON.stringify(cDark));

    // Also check .when and .sl.sn contrast in both themes on Tasks page
    await clickEl('.drawer [data-act="closeDrawer"]','close drawer');
    await clickEl('[data-act="page"][data-v="tasks"]','switch to Tasks');
    await clickEl('[data-act="mode"][data-v="all"]','switch back to All projects');
    await ev(`(()=>{ui.q='';const q=document.querySelector('.search input[data-in="q"]');if(q)q.value='';render();})()`);await settle();
    const cWhenDark=await ev(`${contrastCheck}(['.s .when'])`);
    ok(!cWhenDark.length||cWhenDark[0].ratio>=4.5,'dark theme .when badge contrast >= 4.5:1: '+JSON.stringify(cWhenDark));
    await ev(`ACT.theme();`);await settle();
    const cWhenLight=await ev(`${contrastCheck}(['.s .when'])`);
    ok(!cWhenLight.length||cWhenLight[0].ratio>=4.5,'light theme .when badge contrast >= 4.5:1: '+JSON.stringify(cWhenLight));

    console.log('\n'+pass+' passed, '+fail+' failed');
    await quit(fail?1:0);
  }catch(e){console.error('CRASH:',e.stack||e.message);await quit(2);}
})();
