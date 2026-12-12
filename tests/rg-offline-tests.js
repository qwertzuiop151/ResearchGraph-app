// Offline-Tests fuer overview.html (ResearchGraph v3): echte Daten (Gist-Snapshot, nie ins Repo), jsdom, GitHub komplett simuliert
// (Revisionen, Historie, ETag/304, raw_url) inkl. eines zweiten Clients, der gleichzeitig schreibt.
// Aufruf: node tests/rg-offline-tests.js <gist-snapshot.json>   (braucht jsdom@24 im NODE_PATH)
const fs=require('fs'),path=require('path'),nodeCrypto=require('crypto');
const {JSDOM,VirtualConsole}=require('jsdom');
const APP=path.join(__dirname,'..','overview.html');
const SNAP=process.argv[2];if(!SNAP){console.error('usage: node rg-offline-tests.js <snapshot.json>');process.exit(2);}
const html=fs.readFileSync(APP,'utf8');
const snapText=fs.readFileSync(SNAP,'utf8');const snap=JSON.parse(snapText);
let pass=0,fail=0;const ok=(c,m)=>{if(c)pass++;else{fail++;console.log('  FAIL:',m);}};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

// ── Simuliertes GitHub ──
function makeGitHub(initialText){
  const revs=[{v:'r0',text:initialText}];let n=0;const log=[];let hook=null;
  const head=()=>revs[revs.length-1];
  const res=(status,body,headers)=>{const t=typeof body==='string'?body:JSON.stringify(body);return {ok:status>=200&&status<300,status,headers:{get:k=>(headers||{})[k]||null},json:async()=>JSON.parse(t),text:async()=>t};};
  const commitsEtag=()=>'"c-'+head().v+'"';
  const gistBody=r=>({id:'G',history:revs.slice().reverse().map(x=>({version:x.v})),files:{'researchgraph_data.json':{truncated:true,content:r.text.slice(0,100),raw_url:'https://raw.test/'+r.v}}});
  const write=(text)=>{n++;const v='r'+n;revs.push({v,text});return v;};
  async function fetch(url,init){
    const m=(init&&init.method)||'GET';log.push(m+' '+url);
    if(url==='https://api.github.com/user')return res(200,{login:'tester'});
    if(url.startsWith('https://raw.test/')){const v=url.slice('https://raw.test/'.length);const r=revs.find(x=>x.v===v);return r?res(200,r.text):res(404,'');}
    let mm;
    if((mm=url.match(/\/gists\/G\/commits\?per_page=(\d+)$/))){
      const inm=init&&init.headers&&init.headers['If-None-Match'];
      if(inm&&inm===commitsEtag())return res(304,'');
      return res(200,revs.slice().reverse().slice(0,+mm[1]).map(x=>({version:x.v})),{ETag:commitsEtag()});
    }
    if((mm=url.match(/\/gists\/G\/(r\d+)$/))){const r=revs.find(x=>x.v===mm[1]);return r?res(200,gistBody(r)):res(404,{});}
    if(url==='https://api.github.com/gists/G'&&m==='GET'){if(hook&&hook.onGet)await hook.onGet();return res(200,gistBody(head()));}
    if(url==='https://api.github.com/gists/G'&&m==='PATCH'){if(hook&&hook.beforePatch){const h=hook.beforePatch;hook.beforePatch=null;await h();}const c=JSON.parse(init.body).files['researchgraph_data.json'].content;const v=write(c);return res(200,{id:'G',history:[{version:v}]});}
    return res(404,{message:'not mocked '+url});
  }
  // Zweiter Client: liest den Kopf, aendert, schreibt (wie der MCP: read-modify-write der ganzen Datei)
  function remoteWrite(fn){const doc=JSON.parse(head().text);fn(doc);doc.saved=new Date().toISOString();return write(JSON.stringify(doc,null,2));}
  return {fetch,revs,head,log,remoteWrite,setHook:h=>{hook=h;},doc:()=>JSON.parse(head().text)};
}
function seed(ls,data,extra){
  ls.setItem('rg_projects',JSON.stringify(data.projects.map(p=>({id:p.id,name:p.name,color:p.color}))));
  data.projects.forEach(p=>['nodes','elements','tags','statuses','todos','journal','ideas'].forEach(k=>ls.setItem('rg_'+p.id+'_'+k,JSON.stringify(p[k]))));
  Object.entries(extra||{}).forEach(([k,v])=>ls.setItem(k,v));
}
function boot(gh,opts){
  opts=opts||{};const errors=[];const vc=new VirtualConsole();
  vc.on('jsdomError',e=>errors.push('jsdomError: '+(e.stack||e.message)));
  vc.on('error',(...a)=>errors.push('console.error: '+a.map(String).join(' ')));
  const dom=new JSDOM(html,{url:'https://rg.test/researchgraph-v3.html',runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
    w.crypto.randomUUID=()=>nodeCrypto.randomUUID();w.CSS=w.CSS||{escape:s=>s};
    w.__RG_TIMING=Object.assign({poll:400,push:150,cap:30},opts.timing||{});
    if(opts.seed)opts.seed(w.localStorage);
    // Handy-Ansicht: jsdom kennt matchMedia nicht — die Abfrage der schmalen Breite beantworten wir mit Ja
    if(opts.phone)w.matchMedia=q=>({matches:/max-width:720px/.test(q),media:q,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){}});
    w.fetch=(u,i)=>gh.fetch(u,i);
    w.addEventListener('error',e=>errors.push('window.error: '+e.message));
    w.addEventListener('unhandledrejection',e=>errors.push('unhandled: '+(e.reason&&e.reason.stack||e.reason)));
  }});
  return {dom,w:dom.window,doc:dom.window.document,errors};
}
const click=(env,sel,i)=>{const el=env.doc.querySelectorAll(sel)[i||0];if(!el)throw new Error('missing '+sel);el.dispatchEvent(new env.w.MouseEvent('click',{bubbles:true}));return el;};
const key=(env,el,k,o)=>el.dispatchEvent(new env.w.KeyboardEvent('keydown',Object.assign({key:k,bubbles:true},o||{})));
const typeIn=(env,el,v)=>{el.focus();el.value=v;el.dispatchEvent(new env.w.Event('input',{bubbles:true}));};
const tick=()=>sleep(10);
// Status setzen wie in der App: Kaestchen klicken, in der Liste daneben den Zustand waehlen (Handy: unter der Zeile, siehe Handy-Abschnitt)
const box=id=>`.col [data-act="pickSt"][data-v$="|${id}"]`;
const setSt=async(env,id,v)=>{click(env,box(id));await tick();click(env,`.stpop [data-v="${v}"]`);};
const NEXT={open:'in_progress',in_progress:'done',done:'open',blocked:'open'};
const until=async(cond,ms)=>{const t0=Date.now();while(Date.now()-t0<(ms||8000)){if(cond())return true;await sleep(40);}return false;};
const P0=snap.projects[0].id,P1=snap.projects[1].id;
// Spaltenzahl aus dem Snapshot, nicht fest verdrahtet — der Gist bekommt neue Projekte
const NC=snap.projects.filter(p=>!p.archived&&!p.frozen).length;

(async()=>{
  // ── 1. Start: laedt von GitHub, zeigt alle Projekte als Spalten, schreibt nichts ──
  console.log('1. boot + render');
  let gh=makeGitHub(snapText);
  let env=boot(gh,{timing:{cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,{projects:[]},{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
  ok(await until(()=>env.doc.querySelectorAll('.col').length===NC),NC+' project columns after load');
  ok(env.errors.length===0,'no errors at boot: '+env.errors.join('\n'));
  ok(gh.log.every(l=>l.startsWith('GET')),'loading writes nothing');
  ok(gh.revs.length===1,'no revision created by loading');
  // Jede offene Subtask sichtbar (Regel 7), wenn "done steps" gezeigt werden
  const closedSt=t=>t.status==='done'||t.status==='failed'; // beide liegen unter Closed, nicht in den Listen
  const openSubs=snap.projects.reduce((n,p)=>n+p.todos.filter(t=>!closedSt(t)&&!t.archived).reduce((m,t)=>m+(t.subtasks||[]).filter(x=>!x.archived).length,0),0);
  ok(env.doc.querySelectorAll('.col .subs .s:not(.hidden-n)').length===openSubs,'all subtasks of open tasks shown ('+openSubs+')');
  const openTodos=snap.projects.reduce((n,p)=>n+p.todos.filter(t=>!closedSt(t)&&!t.archived).length,0);
  ok(env.doc.querySelectorAll('.col .t').length===openTodos,'every open task shown, no done task ('+openTodos+')');
  const ideasN=snap.projects.reduce((n,p)=>n+p.ideas.filter(i=>!i.archived).length,0);
  ok(env.doc.querySelectorAll('.col .idea').length===ideasN,'all open ideas shown ('+ideasN+')');
  ok(env.doc.querySelectorAll('.col .t.focus').length===snap.projects.filter(p=>p.todos.some(t=>t.focus&&t.status!=='done'&&!t.archived)).length,'one focus task marked per project');
  // Board + Journal + jede Schublade
  for(const pg of ['board','journal','tasks']){click(env,`[data-act="page"][data-v="${pg}"]`);await tick();ok(env.doc.querySelectorAll('.col').length===NC,NC+' columns on '+pg);}
  let opened=0;
  for(const p of snap.projects){
    const items=[...p.todos.map(t=>({type:'todo',id:t.id})),...p.todos.flatMap(t=>(t.subtasks||[]).map(s=>({type:'step',id:t.id,sid:s.id}))),...p.ideas.map(i=>({type:'idea',id:i.id})),...p.elements.map(e=>({type:'element',id:e.id})),...p.journal.map(e=>({type:'entry',id:e.id}))];
    for(const it of items){env.w.eval(`openDrawer(${JSON.stringify({...it,pid:p.id})})`);await tick();const dr=env.doc.querySelector('.drawer');if(dr&&dr.textContent.length>3)opened++;else console.log('  no drawer for',it);}
  }
  const total=snap.projects.reduce((n,p)=>n+p.todos.length+p.todos.reduce((m,t)=>m+(t.subtasks||[]).length,0)+p.ideas.length+p.elements.length+p.journal.length,0);ok(opened===total,'every item opens in the drawer ('+opened+'/'+total+')');
  env.w.eval('ui.drawer=null;render()');await tick();
  ok(env.errors.length===0,'no errors while browsing: '+env.errors.slice(0,3).join('\n'));

  // ── 2. Abhaken: eine Op, ein PATCH, Rest der Datei bytegleich ──
  console.log('2. tick a step');
  const t0=snap.projects[0].todos.find(t=>t.status!=='done'&&!t.archived&&(t.subtasks||[]).some(s=>s.status!=='done'&&!s.archived));
  const s0=t0.subtasks.find(s=>s.status!=='done'&&!s.archived);
  click(env,box(s0.id));await tick();
  ok(env.doc.querySelectorAll('.stpop').length===1&&env.doc.querySelectorAll('.stpop [data-act="setStepStatus"]').length===5,'clicking the box opens the status choice beside the step (open / in progress / blocked / done / failed)');
  ok(!env.doc.querySelector('.stpick'),'nothing is inserted under the row');
  ok(env.doc.querySelectorAll('.stpop button.on').length===1&&env.doc.querySelector('.stpop button.on').dataset.v===(s0.status||'open'),'the current status is marked in the choice');
  {// jsdom hat kein Layout: Kaestchen und Liste bekommen fuer diese Pruefung eine Lage mitten im Fenster
   const P=env.w.Element.prototype,orig=P.getBoundingClientRect,R=(l,t,w,h)=>({left:l,top:t,width:w,height:h,right:l+w,bottom:t+h,x:l,y:t});
   P.getBoundingClientRect=function(){if(this.matches(box(s0.id)))return R(300,400,16,16);if(this.classList.contains('stpop-w'))return R(parseFloat(this.style.left),parseFloat(this.style.top),130,130);return orig.call(this);};
   click(env,box(s0.id));await tick();click(env,box(s0.id));await tick();
   const w=env.doc.querySelector('.stpop-w'),z=parseFloat(env.doc.querySelector('.stpop').style.zoom)||1;
   const row=Math.floor(((408-parseFloat(w.style.top))/z-5)/28),want={open:'in_progress',in_progress:'done',done:'in_progress',failed:'open'}[s0.status||'open'];
   P.getBoundingClientRect=orig;
   ok(env.doc.querySelectorAll('.stpop button')[row]?.dataset.v===want,`the row directly right of the box is the likely next status (${s0.status||'open'} -> ${want})`);}
  click(env,`.stpop [data-v="${NEXT[s0.status||'open']}"]`);await tick();
  ok(env.doc.querySelector(box(s0.id)).className.includes('s-'+NEXT[s0.status||'open']),'step takes the picked status at once on screen');
  ok(!env.doc.querySelector('.stpop'),'the choice closes after picking');
  ok(await until(()=>gh.revs.length===2),'one upload after the click');
  let remote=gh.doc();
  const rs=remote.projects[0].todos.find(t=>t.id===t0.id).subtasks.find(s=>s.id===s0.id);
  ok(rs.status===({open:'in_progress',in_progress:'done'}[s0.status||'open']),'remote has the new step status');
  ok(!!rs.modifiedAt&&(rs.status!=='done'||!!rs.completedAt),'ticked step carries modifiedAt (and completedAt when done)');
  const exp=JSON.parse(snapText);const es=exp.projects[0].todos.find(t=>t.id===t0.id);const exs=es.subtasks.find(s=>s.id===s0.id);exs.status=rs.status;if('completedAt' in rs)exs.completedAt=rs.completedAt;exs.modifiedAt=rs.modifiedAt;es.modifiedAt=remote.projects[0].todos.find(t=>t.id===t0.id).modifiedAt;
  ok(JSON.stringify(remote.projects)===JSON.stringify(exp.projects),'everything else on GitHub is unchanged');
  ok(await until(()=>env.doc.querySelector('.sync').textContent.includes('Live')),'status shows Live again');

  // ── 3. Zweiter Client schreibt -> App zeigt es ohne F5 ──
  console.log('3. remote writes, app shows it');
  gh.remoteWrite(doc=>{doc.projects[1].todos.push({id:'t_remote1',text:'REMOTE NEW TASK',notes:'',status:'open',category:'labor',order:999,subtasks:[{id:'st_a1',text:'remote step',status:'open'}],priority:'high',focus:false});});
  ok(await until(()=>env.doc.body.textContent.includes('REMOTE NEW TASK'),5000),'remote task appears by itself');
  ok(env.doc.body.textContent.includes('remote step'),'remote step appears');

  // ── 4. Gleichzeitig: zweiter Client schreibt genau zwischen App-Lesen und App-PATCH -> beides bleibt ──
  console.log('4. remote writes inside the upload window');
  gh.setHook({beforePatch:async()=>{gh.remoteWrite(doc=>{doc.projects[0].ideas.push({id:'idea_remote',title:'REMOTE IDEA DURING UPLOAD',desc:'',createdAt:new Date().toISOString()});});}});
  env.w.eval(`ui.adding=${JSON.stringify(P0+'|labor')};render()`);await tick();
  let inp=env.doc.querySelector('.add-in[data-add="todo"]');typeIn(env,inp,'MY TASK DURING REMOTE WRITE');key(env,inp,'Enter');
  ok(await until(()=>{const d=gh.doc();return d.projects[0].todos.some(t=>t.text==='MY TASK DURING REMOTE WRITE')&&d.projects[0].ideas.some(i=>i.id==='idea_remote');},6000),'both my task and the remote idea are on GitHub');
  remote=gh.doc();
  ok(remote.projects[1].todos.some(t=>t.id==='t_remote1'),'earlier remote task still there');
  ok(remote.projects[0].todos.filter(t=>t.text==='MY TASK DURING REMOTE WRITE').length===1,'my task exactly once');
  ok(await until(()=>env.doc.body.textContent.includes('REMOTE IDEA DURING UPLOAD')),'app shows the remote idea too');

  // ── 5. App hat alten Stand, ein zweiter Client hat inzwischen geschrieben, Nutzer hakt ab -> kein Verlust, kein Dialog ──
  console.log('5. stale view + tick');
  env.w.document.dispatchEvent(new env.w.Event('visibilitychange'));
  const remoteOnlyV=gh.remoteWrite(doc=>{doc.projects[0].todos.find(t=>t.id===t0.id).notes+='\nREMOTE NOTE LINE';});
  // sofort (bevor die App pollt) abhaken
  const s1=t0.subtasks.find(s=>s.id!==s0.id&&s.status!=='done'&&!s.archived)||s0;
  await setSt(env,s1.id,NEXT[s1.status||'open']);
  ok(await until(()=>{const d=gh.doc();const tt=d.projects[0].todos.find(t=>t.id===t0.id);return tt.notes.includes('REMOTE NOTE LINE')&&tt.subtasks.find(s=>s.id===s1.id).status!==(snap.projects[0].todos.find(t=>t.id===t0.id).subtasks.find(s=>s.id===s1.id).status||'open');},6000),'remote note AND my tick both on GitHub');
  ok(!env.doc.querySelector('.dlg'),'no conflict dialog');

  // ── 6. Detail-Schublade: Notiz bearbeiten, Status, Prioritaet, Focus exklusiv ──
  console.log('6. drawer editing');
  const mine=gh.doc().projects[0].todos.find(t=>t.text==='MY TASK DURING REMOTE WRITE');
  env.w.eval(`openDrawer({type:'todo',pid:${JSON.stringify(P0)},id:${JSON.stringify(mine.id)}})`);await tick();
  click(env,'.drawer [data-act="edit"]');await tick();
  let ta=env.doc.querySelector('textarea[data-in="draft"]');typeIn(env,ta,'**bold** note\n\n| a | b |\n|---|---|\n| 1 | 2 |');key(env,ta,'Enter',{ctrlKey:true});await tick();
  ok(env.doc.querySelector('.drawer .md table'),'notes render as markdown table');
  click(env,'.drawer [data-act="setStatus"][data-v="blocked"]');await tick();
  ok(env.doc.querySelector('.dlg #flr')&&env.doc.activeElement===env.doc.querySelector('#flr'),'blocked asks for the reason in the same small window as failed');
  typeIn(env,env.doc.querySelector('#flr'),'primers ordered');key(env,env.doc.querySelector('#flr'),'Enter');await tick();
  ok(!env.doc.querySelector('.dlg')&&env.doc.querySelector('.drawer textarea[data-key^="todo.blockedBy"]').value==='primers ordered','the reason is set and stays editable in the details');
  click(env,'.drawer [data-act="setPrio"][data-v="high"]');await tick();
  click(env,'.drawer [data-act="toggleFocus"]');await tick();
  ok(await until(()=>{const tt=gh.doc().projects[0].todos.find(t=>t.id===mine.id);return tt.status==='blocked'&&tt.blockedBy==='primers ordered'&&tt.priority==='high'&&tt.focus===true&&tt.notes.startsWith('**bold**');},6000),'drawer edits uploaded');
  ok(gh.doc().projects[0].todos.filter(t=>t.focus).length===1,'focus exclusive in the project');
  ok(gh.doc().projects[1].todos.filter(t=>t.focus).length===snap.projects[1].todos.filter(t=>t.focus).length,'other project focus untouched');
  ok(env.doc.querySelector('.col .t.blocked .sl.block').textContent.includes('primers ordered'),'blocked reason visible in the row');
  // Schritt anlegen + Focus-Step
  inp=env.doc.querySelector('.drawer input[data-add="step"]');typeIn(env,inp,'my new step');key(env,inp,'Enter');await tick();
  const st=findStep=()=>gh.doc().projects[0].todos.find(t=>t.id===mine.id).subtasks;
  ok(await until(()=>st().some(s=>s.text==='my new step')),'step uploaded');
  // zurueck zum alten Focus
  const oldF=snap.projects[0].todos.find(t=>t.focus);
  if(oldF){env.w.eval(`openDrawer({type:'todo',pid:${JSON.stringify(P0)},id:${JSON.stringify(oldF.id)}})`);await tick();click(env,'.drawer [data-act="toggleFocus"]');ok(await until(()=>gh.doc().projects[0].todos.find(t=>t.id===oldF.id).focus===true&&!gh.doc().projects[0].todos.find(t=>t.id===mine.id).focus),'focus moved back');}
  // Archivieren statt Loeschen: mit Grund, alles bleibt erhalten
  ok(!env.doc.querySelector('[data-act="delTodo"],[data-act="delStep"]'),'no delete button anywhere');
  env.w.eval(`openDrawer({type:'todo',pid:${JSON.stringify(P0)},id:${JSON.stringify(mine.id)}})`);await tick();
  click(env,'.drawer [data-act="archiveAsk"][data-kind="todo"]');await tick();
  ok(env.doc.querySelector('.dlg #arr'),'archive asks for a reason');
  typeIn(env,env.doc.querySelector('#arr'),'strategy switched');key(env,env.doc.querySelector('#arr'),'Enter');
  ok(await until(()=>{const t=gh.doc().projects[0].todos.find(t=>t.id===mine.id);return t&&t.archived===true&&t.archivedReason==='strategy switched'&&t.status==='blocked'&&t.subtasks.some(s=>s.text==='my new step');}),'task archived on GitHub, status and steps kept');
  ok(!env.doc.querySelector(`.col .t[data-k="t-${mine.id}"]`),'archived task left the list');

  // ── 7. Projekt einfrieren / auftauen ──
  let revsBefore7b;
  console.log('7. freeze');
  const P2=snap.projects[2].id;
  env.w.eval(`ui.menu='p:${P2}';render()`);await tick();
  click(env,`[data-act="freeze"][data-pid="${P2}"]`);await tick();
  ok(env.doc.querySelectorAll('.col').length===NC-1,'frozen project hidden');
  ok(await until(()=>gh.doc().projects[2].frozen===true),'frozen flag on GitHub');
  click(env,'[data-act="toggleFrozen"]');await tick();
  ok(env.doc.querySelectorAll('.col').length===NC,'show frozen brings it back');
  env.w.eval(`ui.menu='p:${P2}';render()`);await tick();click(env,`[data-act="freeze"][data-pid="${P2}"]`);
  ok(await until(()=>!('frozen' in gh.doc().projects[2])),'unfreeze removes the flag');
  // Projekt umbenennen mit sichtbarer Farbwahl
  env.w.eval(`ui.menu='p:${P2}';render()`);await tick();click(env,`[data-act="editProject"][data-pid="${P2}"]`);await tick();
  click(env,'.dlg [data-act="pickColor"][data-c="#0050ff"]');await tick();
  ok(env.doc.querySelector('.dlg .sw.on').textContent.includes('Blue')&&env.doc.querySelector('.dlg .sw.on i').textContent==='✓','chosen colour visibly ticked');
  click(env,'.dlg [data-act="saveProject"]');
  ok(await until(()=>gh.doc().projects[2].color==='#0050ff'),'colour saved via button');
  // Abgeleitete Listen ohne `lists`-Feld (07.11.2026): General nur, wo ein Todo (auch erledigt/archiviert) dort liegt
  snap.projects.filter(p=>!p.archived&&!p.frozen&&!Array.isArray(p.lists)).forEach(p=>{
    const hasG=(p.todos||[]).some(t=>String(t.category||'general').toLowerCase()==='general');
    ok(!!env.doc.querySelector(`.col[data-col="${p.id}"] .sec-h[data-k="sh-General"]`)===hasG,`${p.name}: General list ${hasG?'kept':'absent'} as its data says`);
    ok(!!env.doc.querySelector(`.col[data-col="${p.id}"] .sec-h[data-k="sh-labor"]`),`${p.name}: Lab list present`);
  });
  // Eigene Liste anlegen: bleibt leer sichtbar, Tasks lassen sich hineinschieben
  env.w.eval(`ui.menu='p:${P2}';render()`);await tick();click(env,`[data-act="newList"][data-pid="${P2}"]`);await tick();
  let ln=env.doc.querySelector('#ln');ok(ln&&env.doc.activeElement===ln,'new-list dialog opens with the name field focused');
  typeIn(env,ln,'lab');key(env,ln,'Enter');await tick();
  ok(env.doc.querySelector('.dlg .err')&&env.doc.querySelector('.dlg .err').textContent.includes('already exists'),'duplicate name refused');
  ln=env.doc.querySelector('#ln');typeIn(env,ln,'Writing');key(env,ln,'Enter');await tick();
  ok(!env.doc.querySelector('.dlg'),'dialog closes on Enter');
  const lists0=env.w.eval(`JSON.stringify(projLists(projById(${JSON.stringify(P2)}),{todos:[]}))`);
  ok(await until(()=>JSON.stringify(gh.doc().projects[2].lists)===JSON.stringify([...JSON.parse(lists0).filter(x=>x!=='Writing'),'Writing'])),'list stored on the project in GitHub');
  ok(env.doc.querySelector(`.col[data-col="${P2}"] .sec-h[data-k="sh-Writing"]`),'empty list shown as its own section');
  const tw=snap.projects[2].todos.find(t=>t.status!=='done'&&!t.archived);
  env.w.eval(`openDrawer({type:'todo',pid:${JSON.stringify(P2)},id:${JSON.stringify(tw.id)}})`);await tick();
  click(env,'.drawer [data-act="setCat"][data-v="Writing"]');await tick();
  ok(await until(()=>gh.doc().projects[2].todos.find(t=>t.id===tw.id).category==='Writing'),'task moved into the new list');
  // Liste entfernen (07.11.2026): verweigert, solange offene Tasks drinliegen; leer geht sie, Strg+Z holt sie zurueck
  const pickList=async lbl=>{env.w.eval(`ui.menu='p:${P2}';render()`);await tick();click(env,`[data-act="removeList"][data-pid="${P2}"]`);await tick();
    const b=[...env.doc.querySelectorAll('.dlg .choice')].find(x=>x.textContent.startsWith(lbl));if(b)b.click();await tick();return !!b;};
  ok(await pickList('Writing'),'remove-list dialog lists the new list');
  ok(gh.doc().projects[2].lists.includes('Writing')&&env.doc.querySelector(`.col[data-col="${P2}"] .sec-h[data-k="sh-Writing"]`),'list with an open task is not removed');
  click(env,`.drawer [data-act="setCat"][data-v="${tw.category||'labor'}"]`);await tick();
  ok(await until(()=>gh.doc().projects[2].todos.find(t=>t.id===tw.id).category===(tw.category||'labor')),'task moved back');
  await pickList('Writing');
  ok(await until(()=>!gh.doc().projects[2].lists.includes('Writing')),'empty list removed on GitHub');
  ok(!env.doc.querySelector(`.col[data-col="${P2}"] .sec-h[data-k="sh-Writing"]`),'removed list gone from the column');
  click(env,'[data-act="closeDrawer"]');await tick();
  ok(env.errors.length===0,'no errors in editing: '+env.errors.slice(0,3).join('\n'));

  // ── 7b. Spalten einklappen und Ein-Projekt-Modus ──
  console.log('7b. collapse + one-project mode');
  await sleep(800);revsBefore7b=gh.revs.length;
  click(env,`[data-act="collapse"][data-pid="${P1}"]`);await tick();
  ok(env.doc.querySelectorAll('.col').length===NC-1&&env.doc.querySelector('.strip'),'collapsed column becomes a strip');
  {const sp=env.doc.querySelector('.split+.strip')?.previousElementSibling,lc=sp?.previousElementSibling;
   ok(sp&&lc&&lc.matches('.col')&&lc.dataset.col===sp.dataset.split,'column left of a strip keeps its resize handle (#5)');
   ok(sp&&sp.dataset.right===snap.projects[2].id,'handle pairs with the next open column past the strip');}
  click(env,'.strip');await tick();
  ok(env.doc.querySelectorAll('.col').length===NC&&!env.doc.querySelector('.strip'),'strip click expands it again');
  click(env,`[data-act="solo"][data-pid="${P1}"]`);await tick();
  ok(env.doc.querySelector('.one')&&env.doc.querySelector('.one .col-h h2').textContent.includes(snap.projects[1].name),'solo shows only that project');
  {const ob=env.doc.querySelector('.one-b'),n=ob?ob.children.length:0; // Spaltenzahl folgt seit dem Listenmodell den Daten (Lab | Rest | Ideas, leere fallen weg)
   ok(n>=2&&n<=3&&+ob.style.getPropertyValue('--n')===n,'one-project mode: lists and Ideas side by side');}
  click(env,`[data-act="pickOne"][data-pid="${P0}"]`);await tick();
  ok(env.doc.querySelector('.one .col-h h2').textContent.includes(snap.projects[0].name),'project tab switches with one click');
  click(env,'[data-act="mode"][data-v="all"]');await tick();
  ok(env.doc.querySelectorAll('.col').length===NC,'back to all projects');
  ok(gh.revs.length===revsBefore7b,'layout changes write nothing to GitHub');

  // ── 8. Rest der Daten unberuehrt ──
  console.log('8. untouched data');
  remote=gh.doc();
  ['nodes','elements','tags','statuses','journal'].forEach(k=>ok(snap.projects.every((p,i)=>JSON.stringify(remote.projects[i][k])===JSON.stringify(p[k])),k+' byte-identical on GitHub'));
  const changedTodoIds=new Set([t0.id,mine.id,oldF&&oldF.id,tw.id].filter(Boolean));
  ok(snap.projects.every((p,i)=>p.todos.filter(t=>!changedTodoIds.has(t.id)).every(t=>JSON.stringify(remote.projects[i].todos.find(x=>x.id===t.id))===JSON.stringify(t))),'all other todos byte-identical');
  env.w.close();

  // ── 9. Bremse: Endlosschleife von Aenderungen + ausgefallener Upload -> nie mehr als cap Anfragen/Minute ──
  console.log('9. rate guard');
  gh=makeGitHub(snapText);
  const failing=Object.create(gh);let calls=0;
  failing.fetch=async(u,i)=>{calls++;if(i&&i.method==='PATCH')return {ok:false,status:500,headers:{get:()=>null},json:async()=>({}),text:async()=>''};return gh.fetch(u,i);};
  env=boot(failing,{timing:{poll:50,push:20,cap:30},seed:ls=>seed(ls,snap,{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
  await sleep(300);
  const t2=snap.projects[0].todos.find(t=>t.status!=='done'&&!t.archived);
  for(let k=0;k<40;k++){env.w.eval(`(()=>{const t=findT(${JSON.stringify(P0)},${JSON.stringify(t2.id)});change(${JSON.stringify(P0)},()=>{t.notes=(t.notes||'')+'x';});})()`);await sleep(25);}
  await sleep(2500);
  ok(calls<=30,'at most 30 requests in the burst (got '+calls+')');
  ok(env.doc.querySelector('.sync.err'),'paused state visible');
  ok(env.w.eval('PENDING.length')>0,'changes kept while paused');
  env.w.close();

  // ── 10. 403 von GitHub -> Pause, keine weiteren Anfragen ──
  console.log('10. 403 backoff');
  gh=makeGitHub(snapText);let after403=0,got403=false;
  const limited=Object.create(gh);
  limited.fetch=async(u,i)=>{if(got403)after403++;if(i&&i.method==='PATCH'){got403=true;return {ok:false,status:403,headers:{get:k=>k==='Retry-After'?'60':null},json:async()=>({}),text:async()=>''};}return gh.fetch(u,i);};
  env=boot(limited,{timing:{poll:50,push:20,cap:30},seed:ls=>seed(ls,snap,{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
  await sleep(300);
  env.w.eval(`(()=>{const t=findT(${JSON.stringify(P0)},${JSON.stringify(t2.id)});change(${JSON.stringify(P0)},()=>{t.notes='y';});})()`);
  await sleep(1500);
  ok(got403&&after403===0,'no request after a 403 until Retry-After (got '+after403+')');
  ok(env.doc.querySelector('.sync.err'),'pause shown');
  env.w.close();

  // ── 11. Ohne Token: Aenderung bleibt lokal und wird nach dem Verbinden hochgeladen ──
  console.log('11. offline then connect');
  gh=makeGitHub(snapText);
  env=boot(gh,{seed:ls=>seed(ls,snap,{rg_gh_gist:'G'})});await sleep(100);
  ok(env.doc.querySelectorAll('.col').length===NC,'local copy shown without token');
  await setSt(env,t2.id,t2.status==='in_progress'?'open':'in_progress');await tick();
  ok(gh.log.length===0,'no network without token');
  click(env,'[data-act="openSync"]');await tick();
  typeIn(env,env.doc.querySelector('#tok'),'tok');click(env,'[data-act="connect"]');
  ok(await until(()=>{const tt=gh.doc().projects[0].todos.find(t=>t.id===t2.id);return tt.status!==(t2.status||'open');},5000),'offline change uploaded after connect');
  ok(env.errors.length===0,'no errors: '+env.errors.join('\n'));
  env.w.close();

  // ── 12. Schnelles Abhaken vieler Schritte mit echter Bremse (45/min): alles kommt an, keine Pause ──
  console.log('12. rapid ticking under the real cap');
  gh=makeGitHub(snapText);
  env=boot(gh,{timing:{poll:10000,push:300,burst:3000},seed:ls=>seed(ls,snap,{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
  ok(await until(()=>env.doc.querySelectorAll('.col').length===NC),'loaded');
  const steps=[];snap.projects.forEach(p=>p.todos.filter(t=>t.status!=='done'&&!t.archived).forEach(t=>(t.subtasks||[]).filter(s=>s.status!=='done'&&!s.archived).forEach(s=>steps.push({pid:p.id,tid:t.id,sid:s.id,was:s.status||'open'}))));
  const pick=steps.slice(0,15);const reqBefore=gh.log.length;
  for(const x of pick){await setSt(env,x.sid,NEXT[x.was]);await sleep(700);}
  ok(await until(()=>{const d=gh.doc();return pick.every(x=>{const t=d.projects.find(p=>p.id===x.pid).todos.find(t=>t.id===x.tid);return (t.subtasks.find(s=>s.id===x.sid).status||'open')!==x.was;});},40000),'all 15 ticks reached GitHub');
  ok(!env.doc.querySelector('.sync.err'),'no pause or error');
  console.log('   requests for 15 ticks:',gh.log.length-reqBefore,'| revisions:',gh.revs.length-1);
  env.w.close();

  // ── 13. Direkt in der Zeile: Prioritaet, Schritt anlegen; Strg+Z / Strg+Y; Feedback ──
  console.log('13. inline priority + step, undo/redo, feedback');
  gh=makeGitHub(snapText);
  env=boot(gh,{timing:{cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,snap,{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
  ok(await until(()=>env.doc.querySelectorAll('.col').length===NC),'loaded');
  const tq=snap.projects[0].todos.find(t=>t.status!=='done'&&!t.focus&&!t.archived);
  const prOld=typeof tq.priority==='boolean'?(tq.priority?'high':'low'):(tq.priority||'low'),prNew=prOld==='high'?'low':'high';
  ok(!env.doc.querySelector('.drawer'),'no drawer open');
  click(env,`.col .t [data-act="setPrio"][data-id="${tq.id}"][data-v="${prNew}"]`);await tick();
  ok(!env.doc.querySelector('.drawer'),'priority changed without opening the drawer');
  ok(await until(()=>gh.doc().projects[0].todos.find(t=>t.id===tq.id).priority===prNew),'inline priority uploaded');
  ok(env.doc.querySelectorAll(`.col .t [data-act="setPrio"][data-id="${tq.id}"].on`).length===(prNew==='high'?3:1),'bars show the new priority');
  // Schritt direkt anlegen
  click(env,`.col .t [data-act="startAdd"][data-v="${P0}|step|${tq.id}"]`);await tick();
  inp=env.doc.querySelector(`.sub-in[data-id="${tq.id}"]`);ok(inp&&env.doc.activeElement===inp,'step input appears under the task, focused');
  typeIn(env,inp,'INLINE STEP 1');key(env,inp,'Enter');await tick();
  inp=env.doc.querySelector(`.sub-in[data-id="${tq.id}"]`);ok(inp,'input stays for the next step');
  typeIn(env,inp,'INLINE STEP 2');key(env,inp,'Enter');await tick();key(env,inp,'Escape');await tick();
  ok(!env.doc.querySelector('.sub-in'),'Esc closes the input');
  ok(!env.doc.querySelector('.drawer'),'still no drawer');
  ok(await until(()=>{const s=gh.doc().projects[0].todos.find(t=>t.id===tq.id).subtasks||[];return s.slice(-2).map(x=>x.text).join('|')==='INLINE STEP 1|INLINE STEP 2';}),'both steps uploaded in order');
  // Strg+Z: Aenderungen nacheinander zuruecknehmen, waehrend ein zweiter Client anderswo schreibt
  gh.remoteWrite(doc=>{doc.projects[0].todos.find(t=>t.id===tq.id).notes='REMOTE NOTE DURING UNDO';});
  ok(await until(()=>env.w.eval(`findT(${JSON.stringify(P0)},${JSON.stringify(tq.id)}).notes`)==='REMOTE NOTE DURING UNDO'),'remote note arrived');
  const body=env.doc.body,z=o=>key(env,body,'z',Object.assign({ctrlKey:true},o||{}));
  z();await tick();
  ok(await until(()=>{const s=gh.doc().projects[0].todos.find(t=>t.id===tq.id).subtasks||[];return !s.some(x=>x.text==='INLINE STEP 2')&&s.some(x=>x.text==='INLINE STEP 1');}),'Ctrl+Z removes the last step only');
  ok(env.doc.querySelector('.toast')&&env.doc.querySelector('.toast').textContent.includes('INLINE STEP 2'),'toast names what was undone');
  z();await tick();z();await tick();
  ok(await until(()=>{const t=gh.doc().projects[0].todos.find(t=>t.id===tq.id);return !(t.subtasks||[]).some(x=>x.text.startsWith('INLINE STEP'))&&t.priority===tq.priority;}),'two more Ctrl+Z: step 1 gone, old priority back');
  ok(gh.doc().projects[0].todos.find(t=>t.id===tq.id).notes==='REMOTE NOTE DURING UNDO','undo keeps what the other client wrote meanwhile');
  key(env,body,'y',{ctrlKey:true});await tick();
  ok(await until(()=>gh.doc().projects[0].todos.find(t=>t.id===tq.id).priority===prNew),'Ctrl+Y redoes the priority');
  // Versehentlich abgehakt -> Strg+Z (der gemeldete Fall)
  // Irgendein noch nicht abgeschlossener Task (der Datenstand hat nicht immer einen mit Status open)
  const tz=snap.projects[1].todos.find(t=>(t.status==='open'||t.status==='in_progress'||!t.status)&&!t.archived&&!t.focus);
  await setSt(env,tz.id,'done');await tick();
  ok(await until(()=>gh.doc().projects[1].todos.find(t=>t.id===tz.id).status==='done'),'task set to done through the status choice');
  ok(!env.doc.querySelector(`.col .t:not(.cl) [data-v$="|${tz.id}"]`),'the done task left the open lists');
  ok(env.doc.querySelector('.toast')&&env.doc.querySelector('.toast').textContent.includes('Closed')&&env.doc.querySelector('.toast').textContent.includes('Ctrl+Z'),'a toast says where it went and how to undo (it used to vanish silently)');
  z();await tick();
  ok(await until(()=>{const t=gh.doc().projects[1].todos.find(t=>t.id===tz.id);return (t.status||'open')===(tz.status||'open')&&(t.completedAt??null)===(tz.completedAt??null);}),'one Ctrl+Z restores status and completedAt');
  // Archivierte Aufgabe: Archiv-Liste zeigt sie mit Schritt-Stand, Restore und Strg+Z bringen sie byte-gleich zurueck
  const td=snap.projects[0].todos.find(t=>t.status!=='done'&&!t.archived&&(t.subtasks||[]).filter(x=>!x.archived).length>1&&t.id!==tq.id&&!t.focus);
  env.w.eval(`openDrawer({type:'todo',pid:${JSON.stringify(P0)},id:${JSON.stringify(td.id)}})`);await tick();
  click(env,'.drawer [data-act="archiveAsk"][data-kind="todo"]');await tick();click(env,'[data-act="doArchive"]');
  ok(await until(()=>gh.doc().projects[0].todos.find(t=>t.id===td.id).archived===true),'task archived');
  env.w.eval(`ui.menu='p:${P0}';render()`);await tick();click(env,`[data-act="projArchive"][data-pid="${P0}"]`);await tick();
  const dn=td.subtasks.filter(s=>s.status==='done').length;
  ok(env.doc.querySelector('.dlg').textContent.includes(`${dn}/${td.subtasks.length} steps done`),'archive list shows how many steps were done');
  click(env,`.dlg [data-act="restore"][data-kind="todo"][data-id="${td.id}"]`);
  ok(await until(()=>!gh.doc().projects[0].todos.find(t=>t.id===td.id).archived),'restore from the archive list');
  z();await tick();z();await tick();
  ok(await until(()=>{const t=gh.doc().projects[0].todos.find(t=>t.id===td.id);const {modifiedAt:a,...x}=t,{modifiedAt:b,...y}=td;return JSON.stringify(x)===JSON.stringify(y);}),'Ctrl+Z twice: back to the original task, nothing lost');
  // Schritt archivieren: bleibt unter der Task in der Schublade
  const sx=td.subtasks[0];
  env.w.eval(`ui.dialog=null;openDrawer({type:'step',pid:${JSON.stringify(P0)},id:${JSON.stringify(td.id)},sid:${JSON.stringify(sx.id)}})`);await tick();
  click(env,'.drawer [data-act="archiveAsk"][data-kind="step"]');await tick();click(env,'[data-act="doArchive"]');
  ok(await until(()=>gh.doc().projects[0].todos.find(t=>t.id===td.id).subtasks.find(s=>s.id===sx.id).archived===true),'step archived, still stored');
  ok(!env.doc.querySelector(box(sx.id)),'archived step left the row list');
  ok(env.doc.querySelector(`.drawer [data-act="restore"][data-sid="${sx.id}"]`),'drawer lists it under archived steps with Restore');
  // Journal selbst schreiben
  click(env,'[data-act="page"][data-v="journal"]');await tick();
  click(env,`[data-act="jwrite"][data-pid="${P1}"]`);await tick();
  const today=new Date().toLocaleDateString('en-CA');
  ok(env.doc.querySelector('#jwd').value===today,'journal dialog defaults to today');
  typeIn(env,env.doc.querySelector('#jwt'),'MY OWN JOURNAL');key(env,env.doc.querySelector('#jwt'),'Enter');await tick();
  ok(env.doc.querySelector('.dlg #jwt'),'Enter in the title does not save half a note');
  typeIn(env,env.doc.querySelector('#jwc'),'**gel** looked fine');key(env,env.doc.querySelector('#jwc'),'Enter',{ctrlKey:true});
  ok(await until(()=>{const e=gh.doc().projects[1].journal.find(e=>e.date===today);return e&&e.sections.some(s=>s.title==='MY OWN JOURNAL'&&s.content==='**gel** looked fine');}),'own journal section uploaded');
  ok(env.doc.querySelector('.drawer .md strong'),'entry opens, markdown rendered');
  const jBefore=JSON.stringify(snap.projects[1].journal.filter(e=>e.date!==today));
  ok(JSON.stringify(gh.doc().projects[1].journal.filter(e=>e.date!==today))===jBefore,'other journal days untouched');
  // Zweiter Client schreibt denselben Tag parallel -> beide Abschnitte bleiben
  gh.remoteWrite(doc=>{let e=doc.projects[1].journal.find(e=>e.date===today);e.sections.push({id:'js_remote',title:'REMOTE SECTION',content:'x'});});
  ok(await until(()=>env.w.eval(`S.data[${JSON.stringify(P1)}].journal.find(e=>e.date===${JSON.stringify(today)}).sections.length`)>=2),'remote section arrives');
  click(env,`.drawer [data-act="jwrite"][data-date="${today}"]`);await tick();
  typeIn(env,env.doc.querySelector('#jwc'),'second own line');click(env,'[data-act="jsave"]');
  ok(await until(()=>{const e=gh.doc().projects[1].journal.find(e=>e.date===today);return e.sections.slice(-3).map(s=>s.title).join('|')==='MY OWN JOURNAL|REMOTE SECTION|Note';}),'own + remote + own sections, in order, same day');
  ok(gh.doc().projects[1].journal.filter(e=>e.date===today).length===1,'still one entry for the day');  click(env,'[data-act="page"][data-v="tasks"]');await tick();env.doc.activeElement&&env.doc.activeElement.blur&&env.doc.activeElement.blur();
  // Neue Idee: Strg+Z archiviert, loescht nie
  env.w.eval(`ui.adding=${JSON.stringify(P0+'|idea')};render()`);await tick();
  inp=env.doc.querySelector('.add-in[data-add="idea"]');typeIn(env,inp,'UNDO IDEA');key(env,inp,'Enter');key(env,inp,'Escape');await tick();
  ok(await until(()=>gh.doc().projects[0].ideas.some(i=>i.title==='UNDO IDEA')),'idea added');
  z();await tick();
  ok(await until(()=>gh.doc().projects[0].ideas.find(i=>i.title==='UNDO IDEA').archived===true),'Ctrl+Z archives the new idea instead of deleting it');
  // In Textfeldern bleibt Strg+Z das Text-Rueckgaengig
  const nUndo=env.w.eval('UNDO.length');const s=env.doc.querySelector('.search input');s.focus();key(env,s,'z',{ctrlKey:true});await tick();
  ok(env.w.eval('UNDO.length')===nUndo,'Ctrl+Z in a text field does not undo data');
  // Feedback-Dialog: ohne Token -> Tokenfeld; Fehlklick daneben verliert nichts
  env.doc.activeElement.blur();
  click(env,'[data-act="feedback"]');await tick();
  ok(env.doc.querySelector('.dlg #fbt')&&env.doc.querySelector('.dlg #fbk'),'feedback dialog with token field (no token yet)');
  ok(env.doc.querySelector('.dlg').textContent.includes('App: v3'),'context shown');
  typeIn(env,env.doc.querySelector('#fbt'),'Test title');
  env.doc.querySelector('.dscrim').dispatchEvent(new env.w.MouseEvent('click',{bubbles:true}));await tick();
  ok(env.doc.querySelector('.dlg #fbt'),'click beside a started report does not close it');
  let issue=null;const ghFetch=gh.fetch;gh.fetch=async(u,i)=>{if(u.endsWith('/repos/qwertzuiop151/ResearchGraph-app/issues')){issue={u,i};return {ok:true,status:201,headers:{get:()=>null},json:async()=>({number:42})};}return ghFetch(u,i);};
  typeIn(env,env.doc.querySelector('#fbk'),'github_pat_x');click(env,'[data-act="fbSend"]');
  ok(await until(()=>!env.doc.querySelector('.dlg')),'dialog closes after sending');
  ok(issue&&JSON.parse(issue.i.body).title==='Test title'&&issue.i.headers.Authorization==='Bearer github_pat_x','issue posted with the feedback token');
  ok(env.w.localStorage.getItem('rg_fb_token')==='github_pat_x','working token remembered');
  ok(env.doc.querySelector('.toast').textContent.includes('#42'),'issue number shown');
  ok(!html.includes('github_pat_')||!/github_pat_[A-Za-z0-9]{20,}/.test(html),'no token inside the app file');
  ok(env.errors.length===0,'no errors: '+env.errors.slice(0,3).join('\n'));
  env.w.close();

  // ── 14. Task einklappen (Issue #6): Schritte weg, Zaehler bleibt, merkt sich pro Task, nichts geht in den Gist ──
  console.log('14. fold a task\'s steps (#6)');
  gh=makeGitHub(snapText);
  env=boot(gh,{timing:{cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,snap,{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
  ok(await until(()=>env.doc.querySelectorAll('.col').length===NC),'loaded');
  {const live=x=>!x.archived;let fp=null,ft=null,ot=null;
   for(const pr of snap.projects){const ts=(pr.todos||[]).filter(t=>live(t)&&t.status!=='done'&&(t.subtasks||[]).some(live));if(ts.length>=2&&env.doc.querySelector(`.col[data-col="${pr.id}"] .t [data-act="fold"][data-id="${ts[0].id}"]`)&&env.doc.querySelector(`.col[data-col="${pr.id}"] .t [data-act="fold"][data-id="${ts[1].id}"]`)){fp=pr;ft=ts[0];ot=ts[1];break;}}
   ok(fp,'found a project with two tasks that have steps');
   if(fp){const sel=id=>`.col[data-col="${fp.id}"] .subs[data-k="ss-${id}"]`,revs=gh.revs.length,nSub=ft.subtasks.filter(live).length;
    ok(env.doc.querySelector(sel(ft.id)+' .s:not(.folded-n)'),'steps visible by default');
    click(env,`.col[data-col="${fp.id}"] .t [data-act="fold"][data-id="${ft.id}"]`);await tick();
    ok(!env.doc.querySelector(sel(ft.id)+' .s:not(.folded-n)'),'folded: no step rows left');
    const fl=env.doc.querySelector(sel(ft.id)+' .folded-n');ok(fl&&fl.textContent.includes(nSub+' step'),'folded: step count still shown');
    ok(env.doc.querySelector(sel(ot.id)+' .s:not(.folded-n)'),'other task keeps its steps (per task)');
    ok(JSON.parse(env.w.localStorage.getItem('rg3_folded')).includes(fp.id+'|'+ft.id),'fold remembered on this device');
    await tick();ok(gh.revs.length===revs,'folding writes nothing to the gist');
    click(env,sel(ft.id)+' .folded-n');await tick();
    ok(env.doc.querySelector(sel(ft.id)+' .s:not(.folded-n)'),'click on the count unfolds');}}
  ok(env.errors.length===0,'no errors: '+env.errors.slice(0,3).join('\n'));
  env.w.close();

  // ── 15. Status-Auswahl statt Klick-Zyklus, unbekannter Status, Closed-Liste (11.11.2026) ──
  console.log('15. status choice, unknown status, Closed list');
  const J=JSON.stringify,liveX=x=>!x.archived;
  gh=makeGitHub(snapText);
  env=boot(gh,{timing:{cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,snap,{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
  ok(await until(()=>env.doc.querySelectorAll('.col').length===NC),'loaded');
  {
   // der gemeldete Fall: "in Arbeit" in der Zeile zuruecknehmen, ohne die Schublade
   let pp=null,ti=null;for(const pr of snap.projects){ti=(pr.todos||[]).find(t=>liveX(t)&&t.status==='in_progress');if(ti){pp=pr;break;}}
   ok(ti,'found an in-progress task');
   if(ti){const pi=snap.projects.indexOf(pp);
    await setSt(env,ti.id,'open');await tick();
    ok(!env.doc.querySelector('.drawer'),'no drawer needed');
    ok(await until(()=>gh.doc().projects[pi].todos.find(t=>t.id===ti.id).status==='open'),'in progress -> open in two clicks, uploaded');
    click(env,box(ti.id));await tick();ok(env.doc.querySelectorAll('.stpop [data-act="setStatus"]').length===5,'task choice offers open / in progress / blocked / done / failed');
    key(env,env.doc.body,'Escape');await tick();ok(!env.doc.querySelector('.stpop'),'Esc closes the choice');
    click(env,box(ti.id));await tick();click(env,box(ti.id));await tick();ok(!env.doc.querySelector('.stpop'),'a second click on the box closes the choice');
    click(env,box(ti.id));await tick();env.doc.querySelector('.col-b').dispatchEvent(new env.w.Event('scroll'));await tick();ok(!env.doc.querySelector('.stpop'),'scrolling closes the choice');
    click(env,box(ti.id));await tick();click(env,'.search input');await tick();ok(!env.doc.querySelector('.stpop'),'a click elsewhere closes the choice');
    await setSt(env,ti.id,'blocked');await tick();
    ok(env.doc.querySelector('.dlg #flr')&&env.doc.activeElement===env.doc.querySelector('#flr')&&!env.doc.querySelector('.drawer'),'picking blocked asks for the reason in a small window, the details stay closed');
    key(env,env.doc.querySelector('#flr'),'Escape');await tick();
    ok(!env.doc.querySelector('.dlg')&&env.w.eval(`findT(${JSON.stringify(pp.id)},${JSON.stringify(ti.id)}).status`)==='open','Esc in the reason window leaves the status untouched');
    await setSt(env,ti.id,'blocked');await tick();typeIn(env,env.doc.querySelector('#flr'),'waiting for the primers');click(env,'[data-act="doFail"]');await tick();
    ok(!env.doc.querySelector('.dlg')&&!env.doc.querySelector('.drawer'),'after the reason nothing else opens');
    ok(await until(()=>{const t=gh.doc().projects[pi].todos.find(t=>t.id===ti.id);return t.status==='blocked'&&t.blockedBy==='waiting for the primers';}),'blocked with its reason uploaded');
    ok([...env.doc.querySelectorAll('.col .t.blocked .sl.block')].some(e=>e.textContent.includes('waiting for the primers')),'the reason shows in the row');}
   // unbekannter Status von einem zweiten Client: die Seite bleibt stehen und nennt ihn
   const P=snap.projects.find(pr=>(pr.todos||[]).some(t=>liveX(t)&&t.status==='open')),PI=snap.projects.indexOf(P),tu=P.todos.find(t=>liveX(t)&&t.status==='open');
   gh.remoteWrite(doc=>{doc.projects[PI].todos.find(t=>t.id===tu.id).status='on_hold';});
   ok(await until(()=>env.w.eval(`findT(${J(P.id)},${J(tu.id)}).status`)==='on_hold'),'another client wrote a status the app does not know');
   await tick();
   ok(env.doc.querySelectorAll('.col').length===NC,'all columns still there (the Tasks page used to go blank)');
   const urow=env.doc.querySelector(box(tu.id));ok(urow&&urow.closest('.t').textContent.includes('on_hold'),'the row names the unknown status');
   ok(env.errors.length===0,'no errors with an unknown status: '+env.errors.slice(0,2).join('\n'));
   await setSt(env,tu.id,'in_progress');
   ok(await until(()=>gh.doc().projects[PI].todos.find(t=>t.id===tu.id).status==='in_progress'),'choosing a status replaces the unknown one');
   // Closed: zugeklappt eine Zeile mit der Zahl, aufgeklappt alle erledigten Tasks, juengste zuerst
   const PC=snap.projects.find(pr=>(pr.todos||[]).filter(t=>liveX(t)&&t.status==='done').length>=2);
   ok(PC,'found a project with closed tasks');
   if(PC){const PCI=snap.projects.indexOf(PC),done=PC.todos.filter(t=>liveX(t)&&t.status==='done'),col=`.col[data-col="${PC.id}"]`;
    const head=env.doc.querySelector(col+' .cl-h');ok(head&&head.querySelector('.c').textContent===String(done.length),'Closed header shows the number of closed tasks ('+done.length+')');
    ok(env.doc.querySelectorAll(col+' .t.cl').length===0,'closed tasks stay out of sight until asked for');
    const revs=gh.revs.length;
    click(env,col+' .cl-h');await tick();
    const rowsC=[...env.doc.querySelectorAll(col+' .t.cl')];ok(rowsC.length===done.length,'one click shows every closed task');
    const newest=done.slice().sort((a,b)=>String(b.completedAt||b.modifiedAt||'').localeCompare(String(a.completedAt||a.modifiedAt||'')))[0];
    ok(rowsC[0]&&rowsC[0].querySelector('.tt').textContent.trim()===String(newest.text||'Untitled task').trim(),'newest first');
    ok(JSON.parse(env.w.localStorage.getItem('rg3_closed')).includes(PC.id),'remembered on this device');
    await tick();ok(gh.revs.length===revs,'opening the list writes nothing to the gist');
    await setSt(env,newest.id,'open');
    ok(await until(()=>{const t=gh.doc().projects[PCI].todos.find(t=>t.id===newest.id);return t.status==='open'&&t.completedAt===null;}),'the box brings a closed task back (open, completedAt cleared)');
    ok(env.doc.querySelectorAll(col+' .t.cl').length===done.length-1,'and it left the Closed list');}
  }
  ok(env.errors.length===0,'no errors: '+env.errors.slice(0,3).join('\n'));
  env.w.close();

  // ── 16. Suche erreicht alles, Journal zeigt jeden Abschnitt, Board zeigt letzte Aktivitaet + offene Tasks ──
  console.log('16. search reaches everything, journal titles, board meta');
  gh=makeGitHub(snapText);
  env=boot(gh,{timing:{cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,snap,{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
  ok(await until(()=>env.doc.querySelectorAll('.col').length===NC),'loaded');
  {
   const PD=snap.projects.find(pr=>(pr.todos||[]).some(t=>liveX(t)&&t.status==='done')&&(pr.elements||[]).some(e=>liveX(e)&&e.status!=='abandoned'&&(e.log||[]).length)&&(pr.journal||[]).some(e=>(e.sections||[]).length>3));
   ok(PD,'found a project with a closed task, an element with a log and a day with more than 3 sections');
   if(PD){const DI=snap.projects.indexOf(PD),col=`.col[data-col="${PD.id}"]`;
    const dn=PD.todos.find(t=>liveX(t)&&t.status==='done'),el=PD.elements.find(e=>liveX(e)&&e.status!=='abandoned'&&(e.log||[]).length),jd=PD.journal.find(e=>(e.sections||[]).length>3);
    // eindeutige Woerter an drei Stellen, die die Suche frueher nicht erreichte
    gh.remoteWrite(doc=>{const p=doc.projects[DI];const t=p.todos.find(t=>t.id===dn.id);t.notes=(t.notes||'')+'\nZZDONEWORD';p.elements.find(e=>e.id===el.id).log.push({time:'2026-11-11T09:00:00.000Z',msg:'measured ZZLOGWORD today'});const s=p.journal.find(e=>e.id===jd.id).sections[3];s.content=(s.content||'')+'\nZZJRNWORD';});
    ok(await until(()=>String(env.w.eval(`findT(${J(PD.id)},${J(dn.id)}).notes`)).includes('ZZDONEWORD')),'remote data arrived');
    click(env,'[data-act="page"][data-v="journal"]');await tick();
    const jrow=env.doc.querySelector(col+` .jd[data-k="j-${jd.id}"]`);
    ok(jrow&&jrow.querySelectorAll('.x div').length===jd.sections.length,'a journal day lists every section title ('+jd.sections.length+', it used to stop at 3)');
    const hc=()=>[...env.doc.querySelectorAll('.pages .hc')].slice(0,3).map(x=>x.textContent).join('/'); // Tasks / Board / Journal (der Kalender hat Abschnitt 20)
    const search=async v=>{typeIn(env,env.doc.querySelector('.search input'),v);await tick();};
    await search('zzdoneword');
    ok(hc()==='1/0/0','match counts next to Tasks / Board / Journal: '+hc());
    click(env,'[data-act="page"][data-v="tasks"]');await tick();
    const cr=env.doc.querySelectorAll(col+' .t.cl');
    ok(cr.length===1&&cr[0].querySelector('.tt').textContent.trim()===String(dn.text||'').trim(),'a closed task is found by a word in its notes (Closed opens by itself under search)');
    await search('ZZLOGWORD');
    ok(hc()==='0/1/0','a word that only stands in an element log counts on Board: '+hc());
    click(env,'[data-act="page"][data-v="board"]');await tick();
    const er=env.doc.querySelector(col+` .el[data-k="e-${el.id}"]`);
    ok(er&&er.querySelector('.sn')&&er.querySelector('.sn').textContent.includes('ZZLOGWORD'),'the board row shows where it matched');
    await search('zzjrnword');
    ok(hc()==='0/0/1','a word in the 4th section of a day counts on Journal: '+hc());
    click(env,'[data-act="page"][data-v="journal"]');await tick();
    const jr=env.doc.querySelector(col+` .jd[data-k="j-${jd.id}"]`);
    ok(jr&&jr.querySelector('.sn')&&jr.querySelector('.sn').textContent.includes('ZZJRNWORD')&&jr.querySelectorAll('.x div:not(.sn)').length===1,'journal shows the matching section and the place');
    click(env,'[data-act="clearQ"]');await tick();
    ok(!env.doc.querySelector('.pages .hc'),'no counts without a search');
    click(env,'[data-act="page"][data-v="board"]');await tick();
    const em=env.doc.querySelector(col+` .el[data-k="e-${el.id}"] .em`);
    ok(em&&em.textContent.includes('11 Nov'),'board row shows the date of the last activity');
    let link=null;for(const pr of snap.projects){for(const t of pr.todos||[]){if(!liveX(t)||t.status==='done')continue;for(const s2 of t.subtasks||[])if(liveX(s2)&&s2.status!=='done'&&s2.elementId&&(pr.elements||[]).some(e=>e.id===s2.elementId&&liveX(e)&&e.status!=='abandoned')){link={pr,id:s2.elementId};break;}if(link)break;}if(link)break;}
    if(link){let n=0;link.pr.todos.forEach(t=>{if(!liveX(t)||t.status==='done')return;if(t.elementId===link.id)n++;(t.subtasks||[]).forEach(s2=>{if(s2.elementId===link.id&&liveX(s2)&&s2.status!=='done')n++;});});
     const b=env.doc.querySelector(`.col[data-col="${link.pr.id}"] .el[data-k="e-${link.id}"] .em b`);ok(b&&b.textContent===n+' open','board row counts the open linked tasks and steps ('+n+')');}
   }
  }
  ok(env.errors.length===0,'no errors: '+env.errors.slice(0,3).join('\n'));
  env.w.close();

  // ── 17. Sync-Anzeige ehrlich; kein zweites Gist aus Versehen ──
  console.log('17. sync status is honest; no second gist by accident');
  const bad=(status,body)=>({ok:false,status,headers:{get:()=>null},json:async()=>(body||{}),text:async()=>''});
  gh=makeGitHub(snapText);
  env=boot(gh,{timing:{poll:150,cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,snap,{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
  ok(await until(()=>env.doc.querySelector('.sync')&&env.doc.querySelector('.sync').textContent.includes('Live')),'Live after loading');
  {const real=gh.fetch,label=()=>env.doc.querySelector('.sync').textContent;
   gh.fetch=async(u,i)=>u.includes('/commits')?bad(500):real(u,i);
   ok(await until(()=>label().includes('Not live')),'failing checks show "Not live" (it used to stay "Live")');
   ok(env.doc.querySelector('.sync.err'),'and it is marked as a problem');
   gh.fetch=async(u,i)=>{if(u.includes('/commits'))throw new TypeError('Failed to fetch');return real(u,i);};
   await sleep(450);ok(label().includes('Not live'),'no network: still "Not live"');
   gh.fetch=real;
   ok(await until(()=>label().includes('Live')&&!env.doc.querySelector('.sync.err')),'back to Live by itself once the checks work again');
   let n401=0;gh.fetch=async(u,i)=>{if(u.includes('/commits')){n401++;return bad(401,{message:'Bad credentials'});}return real(u,i);};
   ok(await until(()=>label().includes('Sync paused')),'a revoked token shows as paused');
   const seen=n401;await sleep(600);ok(n401===seen,'and the app stops asking every few seconds');
   gh.fetch=real;}
  ok(env.errors.length===0,'no errors: '+env.errors.slice(0,3).join('\n'));
  env.w.close();
  gh=makeGitHub(snapText);
  {const real=gh.fetch;let listFails=true;
   gh.fetch=async(u,i)=>{if(u.includes('/gists?per_page=100')){gh.log.push(((i&&i.method)||'GET')+' '+u);return listFails?bad(502,{message:'Bad Gateway'}):{ok:true,status:200,headers:{get:()=>null},json:async()=>([{id:'G',files:{'researchgraph_data.json':{}}}]),text:async()=>''};}return real(u,i);};
   env=boot(gh,{});await sleep(100);
   click(env,'[data-act="openSync"]');await tick();
   typeIn(env,env.doc.querySelector('#tok'),'tok');click(env,'[data-act="connect"]');
   ok(await until(()=>env.doc.querySelector('.dlg .err')),'fresh browser, gist list fails: the dialog says so');
   ok(!gh.log.some(l=>l.startsWith('POST')),'and no new gist is created (it used to create an empty second one)');
   ok(!env.w.localStorage.getItem('rg_gh_token')&&!env.w.localStorage.getItem('rg_gh_gist'),'nothing is stored');
   listFails=false;click(env,'[data-act="connect"]');
   ok(await until(()=>env.doc.querySelectorAll('.col').length===NC),'the next try finds the existing gist and loads it');
   ok(!gh.log.some(l=>l.startsWith('POST')),'still no new gist');}
  ok(env.errors.length===0,'no errors: '+env.errors.slice(0,3).join('\n'));
  env.w.close();

  // ── 18. Status "failed" (Issue #7): Tasks und Schritte gleich, mit Grund, Task landet unter Closed ──
  console.log('18. status failed (#7)');
  gh=makeGitHub(snapText);
  env=boot(gh,{timing:{cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,snap,{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
  ok(await until(()=>env.doc.querySelectorAll('.col').length===NC),'loaded');
  {
   const PF=snap.projects.find(pr=>(pr.todos||[]).filter(t=>liveX(t)&&t.status!=='done'&&!t.focus).length>=2&&(pr.todos||[]).some(t=>liveX(t)&&t.status!=='done'&&(t.subtasks||[]).some(x=>liveX(x)&&(x.status||'open')==='open')));
   ok(PF,'found a project with open tasks and an open step');
   if(PF){const FI=snap.projects.indexOf(PF),col=`.col[data-col="${PF.id}"]`;
    const tS=PF.todos.find(t=>liveX(t)&&t.status!=='done'&&(t.subtasks||[]).some(x=>liveX(x)&&(x.status||'open')==='open')),sF=tS.subtasks.find(x=>liveX(x)&&(x.status||'open')==='open');
    const tF=PF.todos.find(t=>liveX(t)&&t.status!=='done'&&!t.focus&&t.id!==tS.id);
    const nClosed=PF.todos.filter(t=>liveX(t)&&t.status==='done').length,nOpen=PF.todos.filter(t=>liveX(t)&&t.status!=='done').length;
    // Schritt: Auswahl -> Failed -> Dialog fragt nach dem Grund
    await setSt(env,sF.id,'failed');await tick();
    ok(env.doc.querySelector('.dlg #flr')&&env.doc.activeElement===env.doc.querySelector('#flr'),'picking failed asks for the reason, cursor in the field');
    ok((gh.doc().projects[FI].todos.find(t=>t.id===tS.id).subtasks.find(x=>x.id===sF.id).status||'open')==='open','nothing is written before the dialog is confirmed');
    typeIn(env,env.doc.querySelector('#flr'),'no band on the gel');key(env,env.doc.querySelector('#flr'),'Enter');await tick();
    ok(await until(()=>{const x=gh.doc().projects[FI].todos.find(t=>t.id===tS.id).subtasks.find(x=>x.id===sF.id);return x.status==='failed'&&x.failedReason==='no band on the gel'&&!!x.failedAt;}),'step stored as failed with its reason and time');
    const srow=env.doc.querySelector(box(sF.id));
    ok(srow&&srow.className.includes('s-failed')&&srow.closest('.s').textContent.includes('no band on the gel'),'the step stays in its task, marked failed, reason shown in the row');
    // Issue #8 (12.11.2026): done und failed gleich — "Hide closed steps" blendet den fehlgeschlagenen Schritt aus wie einen erledigten
    {const tb=()=>env.doc.querySelector('[data-act="toggleDone"]'),isFs=!!(tS.focus&&sF.focus),hn=()=>env.doc.querySelector(`.subs[data-k="ss-${tS.id}"] .hidden-n`);
     ok(tb()&&tb().textContent==='Hide closed steps'&&tb().getAttribute('aria-pressed')==='false','the toggle names closed steps, not only done ones (#8); its label stays, only the pressed state changes');
     click(env,'[data-act="toggleDone"]');await tick();
     ok(tb().textContent==='Hide closed steps'&&tb().getAttribute('aria-pressed')==='true'&&(isFs||!env.doc.querySelector(box(sF.id))),'with closed steps hidden, a failed step disappears like a done one (#8)');
     ok(isFs||(hn()&&/closed steps? hidden/.test(hn().textContent)),'and the task says how many closed steps it hides');
     click(env,`${col} .t [data-act="open"][data-type="todo"][data-id="${tS.id}"]`);await tick();
     ok(isFs||!env.doc.querySelector(`.drawer [data-k="ds-${sF.id}"]`),'the details hide it too');
     click(env,'[data-act="closeDrawer"]');await tick();
     click(env,'[data-act="toggleDone"]');await tick();
     ok(!!env.doc.querySelector(box(sF.id)),'shown again when closed steps are shown');}
    // Task: Failed -> verlaesst die offenen Listen, steht unter Closed mit Grund
    await setSt(env,tF.id,'failed');await tick();
    typeIn(env,env.doc.querySelector('#flr'),'no colonies twice');click(env,'[data-act="doFail"]');await tick();
    ok(await until(()=>{const t=gh.doc().projects[FI].todos.find(t=>t.id===tF.id);return t.status==='failed'&&t.failedReason==='no colonies twice'&&!!t.failedAt&&t.completedAt===null;}),'task stored as failed with reason; completedAt stays empty');
    ok(!env.doc.querySelector(`${col} .t:not(.cl) [data-v$="|${tF.id}"]`),'the failed task left the open lists');
    ok(env.doc.querySelector(col+' .col-h .n').textContent.includes((nOpen-1)+' open'),'the open count went down by one');
    ok(env.doc.querySelector('.toast')&&env.doc.querySelector('.toast').textContent.includes('Failed')&&env.doc.querySelector('.toast').textContent.includes('Closed'),'toast says where it went');
    ok(env.doc.querySelector(col+' .cl-h .c').textContent===String(nClosed+1),'Closed counts done and failed tasks together');
    click(env,col+' .cl-h');await tick();
    const frow=env.doc.querySelector(`${col} .t.cl [data-v$="|${tF.id}"]`);
    ok(frow&&frow.className.includes('s-failed')&&frow.closest('.t').textContent.includes('no colonies twice'),'the Closed row shows the cross and the reason');
    ok(env.doc.querySelector(`${col} .t.cl`)===frow.closest('.t'),'it is the newest entry of Closed');
    // Grund suchbar; Schublade zeigt und aendert ihn
    typeIn(env,env.doc.querySelector('.search input'),'colonies twice');await tick();
    ok([...env.doc.querySelectorAll(`${col} .t.cl`)].some(r=>r.querySelector(`[data-v$="|${tF.id}"]`)),'the reason is searchable');
    click(env,'[data-act="clearQ"]');await tick();
    env.w.eval(`openDrawer({type:'todo',pid:${J(PF.id)},id:${J(tF.id)}})`);await tick();
    const fr=env.doc.querySelector('.drawer textarea[data-key^="todo.failedReason"]');ok(fr&&fr.value==='no colonies twice','the details show the reason next to the status');
    // zurueck auf open: Grund und Zeit verschwinden wieder
    click(env,'.drawer [data-act="setStatus"][data-v="open"]');await tick();
    ok(await until(()=>{const t=gh.doc().projects[FI].todos.find(t=>t.id===tF.id);return t.status==='open'&&!('failedReason' in t)&&!('failedAt' in t);}),'another status clears reason and time');
    env.w.eval('ui.drawer=null;render()');await tick();
    // Strg+Z holt den Fehlschlag samt Grund zurueck
    key(env,env.doc.body,'z',{ctrlKey:true});await tick();
    ok(await until(()=>{const t=gh.doc().projects[FI].todos.find(t=>t.id===tF.id);return t.status==='failed'&&t.failedReason==='no colonies twice';}),'Ctrl+Z brings the failed state back with its reason');
    // Dialog abbrechen aendert nichts
    const revs=gh.revs.length;const tC=PF.todos.find(t=>liveX(t)&&t.status!=='done'&&t.id!==tF.id&&t.id!==tS.id)||tS;
    await setSt(env,tC.id,'failed');await tick();key(env,env.doc.querySelector('#flr'),'Escape');await tick();await sleep(300);
    ok(!env.doc.querySelector('.dlg')&&gh.revs.length===revs,'Esc in the dialog changes nothing');}
  }
  ok(env.errors.length===0,'no errors: '+env.errors.slice(0,3).join('\n'));
  env.w.close();

  // ── 19. Faelligkeits-Marke in der Zeile + Vorlauf pro Eintrag (11.11.2026) ──
  console.log('19. due marks and lead time');
  {
   const day=n=>{const d=new Date();d.setHours(12,0,0,0);d.setDate(d.getDate()+n);return d.toLocaleDateString('en-CA');};
   const doc0=JSON.parse(snapText);
   const PQ=doc0.projects.find(pr=>{const op=(pr.todos||[]).filter(t=>liveX(t)&&t.status!=='done');return op.length>=4&&op.some(t=>(t.subtasks||[]).some(x=>liveX(x)&&x.status!=='done'));});
   ok(PQ,'found a project with four open tasks, one of them with an open step');
   if(PQ){const QI=doc0.projects.indexOf(PQ),col=`.col[data-col="${PQ.id}"]`,op=PQ.todos.filter(t=>liveX(t)&&t.status!=='done');
    const tS=op.find(t=>(t.subtasks||[]).some(x=>liveX(x)&&x.status!=='done')),sQ=tS.subtasks.find(x=>liveX(x)&&x.status!=='done'),[tLate,tToday,tFar]=op.filter(t=>t!==tS);
    op.forEach(t=>{t.dueDate=null;delete t.dueWarnDays;(t.subtasks||[]).forEach(x=>{x.dueDate=null;});});
    tLate.dueDate=day(-2);tToday.dueDate=day(0);tFar.dueDate=day(20);tS.dueDate=day(2);sQ.dueDate=day(1);
    gh=makeGitHub(JSON.stringify(doc0,null,2));
    env=boot(gh,{timing:{cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,{projects:[]},{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
    ok(await until(()=>env.doc.querySelectorAll('.col').length===NC),'loaded');
    const chipT=id=>{const b=env.doc.querySelector(box(id));return b&&b.closest('.t').querySelector('.rc .due');};
    const chipS=id=>{const b=env.doc.querySelector(box(id));return b&&b.closest('.s').querySelector('.due');};
    const is=(c,cls,txt)=>!!c&&c.classList.contains(cls)&&c.textContent===txt;
    ok(is(chipT(tLate.id),'late','2 d late'),'a task two days over shows "2 d late": '+(chipT(tLate.id)||{}).textContent);
    ok(is(chipT(tToday.id),'today','today'),'a task due today shows "today"');
    ok(is(chipT(tS.id),'soon','in 2 d'),'a task due in 2 days is inside the default lead of 3 days: "in 2 d"');
    ok(chipT(tFar.id)&&chipT(tFar.id).classList.contains('far')&&!/in |late|today/.test(chipT(tFar.id).textContent),'a task due in 20 days shows its date, marked as far off: '+(chipT(tFar.id)||{}).textContent);
    ok(is(chipS(sQ.id),'soon','tomorrow'),'steps carry the same mark: "tomorrow"');
    ok(env.doc.querySelectorAll(col+' .t:not(.cl) > .rc > .due').length===4,'only tasks with a date carry a mark (4 in this project)');
    // Vorlauf waehlen: 1 Monat -> die Task in 20 Tagen wird "soon"; eigene Zahl 5 -> wieder weit weg
    env.w.eval(`openDrawer({type:'todo',pid:${J(PQ.id)},id:${J(tFar.id)}})`);await tick();
    ok(env.doc.querySelectorAll('.drawer [data-act="setWarn"]').length===4&&env.doc.querySelector('.drawer [data-act="setWarn"].on').dataset.v==='3','details offer same day / 3 days / 1 week / 1 month, 3 days preselected');
    click(env,'.drawer [data-act="setWarn"][data-v="30"]');await tick();
    ok(await until(()=>gh.doc().projects[QI].todos.find(t=>t.id===tFar.id).dueWarnDays===30),'the chosen lead is stored with the task (dueWarnDays 30)');
    ok(is(chipT(tFar.id),'soon','in 20 d'),'with a lead of one month the same task now shows "in 20 d"');
    const wn=env.doc.querySelector('.drawer input[data-in="warn"]');typeIn(env,wn,'5');wn.dispatchEvent(new env.w.Event('change',{bubbles:true}));await tick();
    ok(await until(()=>gh.doc().projects[QI].todos.find(t=>t.id===tFar.id).dueWarnDays===5),'an own number of days works too (5)');
    ok(chipT(tFar.id).classList.contains('far'),'and the mark follows');
    click(env,'.drawer [data-act="clearDue"]');await tick();
    ok(await until(()=>{const t=gh.doc().projects[QI].todos.find(t=>t.id===tFar.id);return t.dueDate===null&&!('dueWarnDays' in t);}),'clearing the date removes the lead as well');
    ok(!chipT(tFar.id),'no date, no mark');
    env.w.eval('ui.drawer=null;render()');await tick();
    // Einklappen versteckt kein Datum
    click(env,`${col} .t [data-act="fold"][data-id="${tS.id}"]`);await tick();
    const fl=env.doc.querySelector(`${col} .subs[data-k="ss-${tS.id}"] .folded-n`);ok(fl&&fl.querySelector('.due')&&fl.querySelector('.due').textContent==='tomorrow','a folded task still shows the next due step');
    // Abgeschlossenes traegt keine Marke
    await setSt(env,tToday.id,'done');await tick();click(env,col+' .cl-h');await tick();
    const crow=env.doc.querySelector(`${col} .t.cl [data-v$="|${tToday.id}"]`);ok(crow&&!crow.closest('.t').querySelector('.due'),'a closed task carries no due mark');
    ok(env.errors.length===0,'no errors: '+env.errors.slice(0,3).join('\n'));
    env.w.close();}
  }

  // ── 20. Kalender: alles mit Datum auf einem Monatsblatt, reine Ansicht (11.11.2026) ──
  console.log('20. calendar');
  {
   const lday=iso=>new Date(iso).toLocaleDateString('en-CA'),today=new Date().toLocaleDateString('en-CA');
   const doc0=JSON.parse(snapText);delete doc0.calendar; // Google-Termine prueft Abschnitt 21 — hier ohne, seit der Gist eine Kopie traegt
   const PK=doc0.projects.find(pr=>(pr.todos||[]).some(t=>liveX(t)&&t.status==='done'&&t.completedAt)&&(pr.journal||[]).length&&(pr.elements||[]).some(e=>liveX(e)&&(e.log||[]).some(l=>l&&l.time))&&(pr.todos||[]).some(t=>liveX(t)&&t.status!=='done'&&(t.subtasks||[]).some(x=>liveX(x)&&x.status!=='done')));
   ok(PK,'found a project with a closed task, a journal day, an element log and an open step');
   if(PK){const KI=doc0.projects.indexOf(PK);
    const tD=PK.todos.find(t=>liveX(t)&&t.status!=='done'&&(t.subtasks||[]).some(x=>liveX(x)&&x.status!=='done')),sD=tD.subtasks.find(x=>liveX(x)&&x.status!=='done');
    PK.todos.forEach(t=>{if(t.status!=='done'){t.dueDate=null;(t.subtasks||[]).forEach(x=>{x.dueDate=null;});}});
    tD.dueDate=today;sD.dueDate=today;
    const tC=PK.todos.find(t=>liveX(t)&&t.status==='done'&&t.completedAt),jE=PK.journal.find(e=>/^\d{4}-\d{2}-\d{2}$/.test(e.date||'')),eL=PK.elements.find(e=>liveX(e)&&(e.log||[]).some(l=>l&&l.time)),lT=eL.log.find(l=>l&&l.time).time;
    gh=makeGitHub(JSON.stringify(doc0,null,2));
    env=boot(gh,{timing:{cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,{projects:[]},{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
    ok(await until(()=>env.doc.querySelectorAll('.col').length===NC),'loaded');
    const revs=gh.revs.length;
    click(env,'[data-act="page"][data-v="calendar"]');await tick();
    const cells=()=>env.doc.querySelectorAll('.cal-g .cd');
    ok(cells().length>=28*6&&cells().length%7===0,'a running band of whole weeks, several months at once ('+cells().length+' days)');
    ok(new Date(cells()[0].dataset.day+'T12:00:00').getDay()===1&&cells()[0].dataset.day<today&&cells()[cells().length-1].dataset.day>today,'it starts on a Monday and reaches before and after today');
    {const firsts=[...cells()].filter(c=>c.dataset.day.endsWith('-01'));
     ok(firsts.length>=6&&firsts.every(c=>c.querySelector('.cdn .mn')&&/^[A-Z][a-z]+ \d{4}$/.test(c.querySelector('.cdn .mn').textContent)&&c.classList.contains('mt')),'every 1st carries its month written out and starts the month line ('+firsts.length+' months)');
     ok([...cells()].every(c=>c.classList.contains('mt')===(+c.dataset.day.slice(8)<=7)),'the month line runs above days 1–7 and nowhere else');}
    // Scrollen laedt nach: oben fruehere, unten spaetere Wochen; was schon da war, bleibt dieselben Knoten
    {const g=env.doc.querySelector('.cal-g'),n0=cells().length,a0=cells()[0],z0=cells()[n0-1],d0=a0.dataset.day,e0=z0.dataset.day;
     g.scrollTop=0;g.dispatchEvent(new env.w.Event('scroll'));await tick();
     ok(cells().length===n0+84&&cells()[0].dataset.day<d0&&cells()[84]===a0&&cells()[cells().length-1]===z0,'scrolling to the top loads twelve earlier weeks above, the rest stays in place');
     g.scrollTop=1e6;g.dispatchEvent(new env.w.Event('scroll'));await tick();
     ok(cells().length===n0+168&&cells()[cells().length-1].dataset.day>e0&&cells()[84]===a0,'scrolling to the bottom loads twelve later weeks below');
     ok(cells().length%7===0&&[...cells()].every((c,i,a)=>!i||new Date(c.dataset.day+'T12:00:00')-new Date(a[i-1].dataset.day+'T12:00:00')>0)&&new Set([...cells()].map(c=>c.dataset.day)).size===cells().length,'the band has no gap and no double day');
     g.scrollTop=0;}
    const now=env.doc.querySelector('.cd.now');ok(now&&now.dataset.day===today,'today is marked');
    ok(now&&[...now.querySelectorAll('.ce.du.today')].some(b=>b.textContent.includes(String(tD.text).slice(0,20)))&&[...now.querySelectorAll('.ce.du.today')].some(b=>b.textContent.includes('↳')),'a task and a step due today stand in today, marked as due today');
    ok(env.doc.querySelectorAll('.cal-l .ab').length===NC,'every project is named with its short code in the header');
    const goto=async ym=>{env.w.eval(`calGoto(${J(ym+'-01')})`);await tick();};
    const cell=d=>env.doc.querySelector(`.cd[data-day="${d}"]`);
    await goto(lday(tC.completedAt).slice(0,7));
    ok(cell(lday(tC.completedAt))&&[...cell(lday(tC.completedAt)).querySelectorAll('.ce.cl')].some(b=>b.textContent.includes('✓')&&b.textContent.includes(String(tC.text).slice(0,20))),'a closed task stands on the day it was done');
    await goto(jE.date.slice(0,7));
    const jb=cell(jE.date)&&[...cell(jE.date).querySelectorAll('.ce.jr')].find(b=>b.dataset.id===jE.id);
    ok(jb&&jb.textContent.includes((jE.sections||[]).length+' section'),'a journal day stands on its date with its number of sections');
    if(jb){jb.dispatchEvent(new env.w.MouseEvent('click',{bubbles:true}));await tick();ok(env.doc.querySelector('.drawer')&&env.doc.querySelector('.drawer .k').textContent.includes('Journal'),'a click opens the entry');env.w.eval('ui.drawer=null;render()');await tick();}
    await goto(lday(lT).slice(0,7));
    ok(cell(lday(lT))&&[...cell(lday(lT)).querySelectorAll('.cea .ce.ac')].some(b=>b.dataset.id===eL.id),'element activity stands on the day of its log entry');
    const h=()=>env.doc.querySelector('.cal-h h2').textContent;
    const mName=(y,m)=>new Date(y,m,1,12).toLocaleDateString('en-GB',{month:'long',year:'numeric'});
    await goto('2027-03');ok(h()===mName(2027,2)&&cell('2027-03-01'),'a jump puts the week with the 1st on top and the header names that month');
    click(env,'[data-act="calNav"][data-v="1"]');await tick();ok(h()===mName(2027,3)&&cell('2027-04-01'),'› jumps to the next month');
    click(env,'[data-act="calNav"][data-v="-1"]');await tick();click(env,'[data-act="calNav"][data-v="-1"]');await tick();ok(h()===mName(2027,1)&&cell('2027-02-01'),'‹ jumps back, month by month');
    await goto('2019-05');ok(cell('2019-05-01')&&!cell(today)&&cells().length<=7*60,'a jump years away builds a new band around the target instead of loading everything in between ('+cells().length+' days)');
    click(env,'[data-act="calNav"][data-v="0"]');await tick();ok(env.doc.querySelector('.cd.now')&&env.w.eval('ui.calAt')===env.w.eval('monOf(todayStr())'),'Today comes back to the current week');
    // Scrollen benennt den Kopf nach der obersten Woche (im Test ohne Layout: ueber den Zustand, den calScroll setzt)
    env.w.eval(`ui.calAt=monOf('2027-08-10');render()`);await tick();ok(h()===mName(2027,7),'the header follows the week on top');
    click(env,'[data-act="calNav"][data-v="0"]');await tick();
    // Seite verlassen und zurueck: dieselbe Stelle, nicht wieder heute
    await goto('2027-03');click(env,'[data-act="page"][data-v="tasks"]');await tick();click(env,'[data-act="page"][data-v="calendar"]');await tick();
    ok(h()===mName(2027,2)&&cell('2027-03-01'),'leaving the page and coming back keeps the place');
    click(env,'[data-act="calNav"][data-v="0"]');await tick();
    const all=env.doc.querySelectorAll('.cal-g .ce').length;
    click(env,`[data-act="mode"][data-v="one"]`);await tick();click(env,`[data-act="pickOne"][data-pid="${PK.id}"]`);await tick();
    const one=env.doc.querySelectorAll('.cal-g .ce').length;
    ok(one>0&&one<=all&&[...env.doc.querySelectorAll('.cal-g .ce')].every(b=>b.dataset.pid===PK.id),'"One project" shows only that project ('+one+' of '+all+' entries)');
    click(env,`[data-act="mode"][data-v="all"]`);await tick();
    typeIn(env,env.doc.querySelector('.search input'),'zz-nothing-matches-zz');await tick();
    ok(env.doc.querySelectorAll('.cal-g .ce').length===0&&[...env.doc.querySelectorAll('.pages .hc')].pop().textContent==='0','search filters the calendar and its count');
    click(env,'[data-act="clearQ"]');await tick();
    await sleep(300);ok(gh.revs.length===revs,'looking at the calendar writes nothing to the gist');
    ok(env.errors.length===0,'no errors: '+env.errors.slice(0,3).join('\n'));
    env.w.close();}
  }

  // ── 21. Google-Kalender aus dem Gist: nur Anzeige, jeder Zeitraum, die App schreibt ihn nie (11.11.2026) ──
  console.log('21. Google Calendar copy (one way)');
  {
   const today=new Date().toLocaleDateString('en-CA'),at=(h,m)=>{const d=new Date();d.setHours(h,m,0,0);return d.toISOString();};
   const dayN=n=>{const d=new Date();d.setHours(12,0,0,0);d.setDate(d.getDate()+n);return d.toLocaleDateString('en-CA');};
   {const d21=JSON.parse(snapText);delete d21.calendar;gh=makeGitHub(JSON.stringify(d21,null,2));} // Ausgangslage ohne Kopie, auch wenn der echte Gist inzwischen eine traegt
   env=boot(gh,{timing:{cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,snap,{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
   ok(await until(()=>env.doc.querySelectorAll('.col').length===NC),'loaded');
   click(env,'[data-act="page"][data-v="calendar"]');await tick();
   ok(!env.doc.querySelector('.ce.gc')&&!env.doc.querySelector('.cal-l .gc-l'),'without a copy in the gist: no Google entries, no legend');
   const cal={google:{checkedAt:new Date().toISOString(),changedAt:new Date().toISOString(),from:dayN(-31),to:dayN(90),events:[
     {id:'a',title:'ZZ Group meeting',allDay:false,start:at(10,0),end:at(11,0),location:'Seminar room 2',description:'Agenda:\n\n- **ZZ-progress** report\n- budget',link:'https://calendar.example.org/event?eid=a_b',attendees:['ZZ Person One','ZZ Person Two']},
     {id:'b',title:'ZZ Thesis committee',allDay:true,start:today,end:today},
     {id:'c',title:'ZZ Early call',allDay:false,start:at(8,30),end:at(9,0)}]}};
   gh.remoteWrite(doc=>{doc.calendar=cal;});
   const gc=()=>[...env.doc.querySelectorAll('.cd.now .ce.gc')];
   ok(await until(()=>gc().length===3),'another client copied three appointments for today: they appear without a reload');
   const tx=gc().map(x=>x.textContent);
   ok(tx.length===3&&tx[0].includes('ZZ Thesis committee')&&tx[1].includes('08:30')&&tx[1].includes('ZZ Early call')&&tx[2].includes('10:00')&&tx[2].includes('Seminar room 2'),'all-day first, then by time, with time and place: '+tx.join(' | '));
   ok(env.doc.querySelector('.cd.now .cdn').nextElementSibling.classList.contains('gc'),'appointments stand at the top of the day');
   ok(env.doc.querySelector('.cal-l .gc-l')&&!env.doc.querySelector('.cal-l .gc-old'),'the legend names Google Calendar; no warning while the copy is fresh');
   // Detailfeld: jeder Kalendereintrag oeffnet wie alles andere seine Details, mit Beschreibung
   ok(gc().every(x=>x.tagName==='BUTTON'&&x.dataset.act==='open'&&x.dataset.type==='cal'),'every appointment opens its details on a click');
   ok(gc().filter(x=>x.querySelector('.gcn')).length===1&&gc()[2].querySelector('.gcn'),'the row marks the one that carries a description');
   gc()[2].dispatchEvent(new env.w.MouseEvent('click',{bubbles:true}));await tick();
   {const dw=env.doc.querySelector('.drawer'),tx=dw?dw.textContent:'';
    ok(dw&&tx.includes('Google Calendar')&&tx.includes('ZZ Group meeting')&&tx.includes('10:00–11:00')&&tx.includes('Seminar room 2'),'the details show title, time and place');
    ok(dw&&dw.querySelector('.md strong')&&dw.querySelector('.md strong').textContent==='ZZ-progress'&&dw.querySelectorAll('.md li').length===2,'and the description, rendered as Markdown');
    ok(dw&&tx.includes('ZZ Person One, ZZ Person Two')&&dw.querySelector('a[href="https://calendar.example.org/event?eid=a_b"]'),'and who is there and the link');
    ok(dw&&!dw.querySelector('textarea,input,[data-act="archiveAsk"]'),'read-only: nothing to edit, nothing to archive');}
   key(env,env.doc.body,'Escape');await tick();ok(!env.doc.querySelector('.drawer'),'Esc closes the details');
   // eigene Eintraege eines zweiten Clients (calendar.events): gleiche Zeile, gleiches Detailfeld; archivierte ausgeblendet
   cal.events=[{id:'o1',title:'ZZ Order primers',allDay:false,start:at(14,0),end:at(14,30),description:'Stock of **ZZ-primer** is empty.',createdAt:new Date().toISOString()},
     {id:'o2',title:'ZZ Dropped entry',allDay:true,start:today,end:today,archived:true,archivedAt:new Date().toISOString(),archivedReason:'moved'}];
   gh.remoteWrite(doc=>{doc.calendar=cal;});
   ok(await until(()=>gc().length===4),'an entry another client added appears next to the Google ones; the archived one stays hidden');
   {const own=gc()[3];
    ok(own.textContent.includes('14:00')&&own.textContent.includes('ZZ Order primers')&&own.className===gc()[2].className&&own.querySelector('.ab').textContent==='C'&&gc()[2].querySelector('.ab').textContent==='G','same row as a Google appointment, sorted by time, origin as a letter (G / C)');
    ok(!!env.doc.querySelector('.cal-l .gc-o'),'the legend names the calendar entries');
    own.dispatchEvent(new env.w.MouseEvent('click',{bubbles:true}));await tick();
    const dw=env.doc.querySelector('.drawer'),tx=dw?dw.textContent:'';
    const fv=f=>(dw&&dw.querySelector(`input[data-f="${f}"]`)||{}).value;
    ok(dw&&tx.includes('Calendar entry')&&tx.includes('ZZ Order primers')&&fv('st')==='14:00'&&fv('et')==='14:30'&&fv('sd')===today&&dw.querySelector('.md strong')&&dw.querySelector('.md strong').textContent==='ZZ-primer','its details show the same fields, description included');
    click(env,'[data-act="closeDrawer"]');await tick();
    typeIn(env,env.doc.querySelector('.search input'),'zz-primer');await tick();ok(env.doc.querySelectorAll('.cal-g .ce.gc').length===1,'search reaches into descriptions');
    click(env,'[data-act="clearQ"]');await tick();}
   click(env,'[data-act="mode"][data-v="one"]');await tick();ok(gc().length===4,'"One project" still shows them (they belong to no project)');click(env,'[data-act="mode"][data-v="all"]');await tick();
   // ein eigener Upload der App laesst den Block unangetastet
   click(env,'[data-act="page"][data-v="tasks"]');await tick();
   const tg=snap.projects[0].todos.find(t=>t.status!=='done'&&!t.archived&&!t.focus),pg=(tg.priority==='high')?'low':'high';
   click(env,`.col .t [data-act="setPrio"][data-id="${tg.id}"][data-v="${pg}"]`);
   ok(await until(()=>gh.doc().projects[0].todos.find(t=>t.id===tg.id).priority===pg),'the app uploaded a change of its own');
   ok(JSON.stringify(gh.doc().calendar)===JSON.stringify(cal),'and the calendar block in the gist is untouched by it');
   // jeder Zeitraum: ein dreitaegiger Termin in zwei Jahren; die Kopie ist drei Tage alt
   gh.remoteWrite(doc=>{doc.calendar.google.events=[{id:'d',title:'ZZ Conference',allDay:true,start:'2028-06-05',end:'2028-06-07'}];doc.calendar.google.checkedAt=new Date(Date.now()-3*86400000).toISOString();});
   click(env,'[data-act="page"][data-v="calendar"]');await tick();
   ok(await until(()=>env.w.eval('S.calendar&&S.calendar.google.events.length')===1),'new copy arrived');
   env.w.eval(`calGoto('2028-06-01')`);await tick();
   const on=d=>{const c=env.doc.querySelector(`.cd[data-day="${d}"]`);return !!c&&[...c.querySelectorAll('.ce.gc')].some(x=>x.textContent.includes('ZZ Conference'));};
   ok(on('2028-06-05')&&on('2028-06-06')&&on('2028-06-07')&&!on('2028-06-08')&&!on('2028-06-04'),'a three-day event two years ahead stands on each of its days (the app has no window of its own)');
   ok(env.doc.querySelector('.cal-l .gc-old')&&env.doc.querySelector('.cal-l .gc-old').textContent.includes('not refreshed since'),'a copy older than 36 hours is flagged as not refreshed');
   typeIn(env,env.doc.querySelector('.search input'),'zz conf');await tick();ok(env.doc.querySelectorAll('.cal-g .ce.gc').length===3,'search finds appointments by title');
   click(env,'[data-act="calNav"][data-v="0"]');await tick();
   ok(env.doc.querySelectorAll('.cal-g .ce.gc').length===0&&[...env.doc.querySelectorAll('.pages .hc')].pop().textContent==='3','the count at "Calendar" covers every date, not only the weeks on screen');
   env.w.eval(`calGoto('2028-06-01')`);await tick();
   typeIn(env,env.doc.querySelector('.search input'),'zz-nothing-zz');await tick();ok(env.doc.querySelectorAll('.cal-g .ce.gc').length===0,'and filters them out');
   click(env,'[data-act="clearQ"]');await tick();
   ok(JSON.parse(env.w.localStorage.getItem('rg_calendar')).google.events[0].title==='ZZ Conference','the copy is kept in this browser for the next start');
   ok(env.errors.length===0,'no errors: '+env.errors.slice(0,3).join('\n'));
   env.w.close();
  }

  // ── 22. Eigene Kalendereintraege in der App anlegen, bearbeiten, archivieren ──
  console.log('22. calendar entries made in the app');
  {
   const today=new Date().toLocaleDateString('en-CA'),at=(h,m,n)=>{const d=new Date();d.setDate(d.getDate()+(n||0));d.setHours(h,m,0,0);return d.toISOString();};
   const dayN=n=>{const d=new Date();d.setHours(12,0,0,0);d.setDate(d.getDate()+n);return d.toLocaleDateString('en-CA');};
   {const d22=JSON.parse(snapText);d22.calendar={google:{checkedAt:new Date().toISOString(),changedAt:new Date().toISOString(),from:dayN(-31),to:dayN(90),events:[{id:'a',title:'ZZ Group meeting',allDay:false,start:at(10,0),end:at(11,0),description:'ZZ agenda'}]}};gh=makeGitHub(JSON.stringify(d22,null,2));}
   env=boot(gh,{timing:{cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,snap,{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
   ok(await until(()=>env.doc.querySelectorAll('.col').length===NC),'loaded');
   click(env,'[data-act="page"][data-v="calendar"]');await tick();
   ok(await until(()=>env.doc.querySelectorAll('.cd.now .ce.gc').length===1),'the Google appointment is there');
   const gBefore=JSON.stringify(gh.doc().calendar.google),pBefore=JSON.stringify(gh.doc().projects);
   const own=()=>gh.doc().calendar.events||[],byT=t=>own().find(e=>e.title===t);
   const chg=(sel,v)=>{const el=env.doc.querySelector(sel);if(!el)throw new Error('missing '+sel);el.value=v;el.dispatchEvent(new env.w.Event('change',{bubbles:true}));};
   // anlegen: ＋ oeffnet EIN kleines Fenster mit allem Wichtigen — kein Nachstellen in den Details
   const fill=f=>Object.entries(f).forEach(([id,v])=>typeIn(env,env.doc.querySelector('#'+id),v));
   const dlgErr=()=>(env.doc.querySelector('.dlg .err')||{}).textContent||'';
   click(env,'.cal-h [data-act="calNew"]');await tick();
   ok(env.doc.querySelector('.dlg #cnt')&&env.doc.activeElement===env.doc.querySelector('#cnt'),'"＋ New entry" opens one small window, cursor in the title');
   ok(['cnt','cnsd','cnst','cned','cnet','cnl','cnd'].every(id=>env.doc.querySelector('.dlg #'+id))&&env.doc.querySelector('#cnsd').value===today&&env.doc.querySelector('#cned').value===today,'it holds title, from/to with day and time, place and description; the day is today');
   click(env,'[data-act="calSave"]');await tick();
   ok(/title/.test(dlgErr())&&own().length===0,'without a title nothing is added and the window says why');
   fill({cnt:'ZZ Lab tour',cnet:'16:00'});click(env,'[data-act="calSave"]');await tick();
   ok(/start time/.test(dlgErr())&&own().length===0,'an end time without a start time is refused');
   fill({cnst:'15:00',cnet:'',cnl:'ZZ Foyer',cnd:'Meet at the **ZZ-door**.'});
   key(env,env.doc.querySelector('#cnl'),'Enter');await tick();
   ok(await until(()=>!!byT('ZZ Lab tour')),'Enter adds the entry: it reaches the gist');
   let e1=byT('ZZ Lab tour');
   ok(e1&&/^cal_/.test(e1.id)&&e1.allDay===false&&e1.start===at(15,0)&&e1.end===at(16,0)&&!!e1.createdAt,'a start time without an end makes one hour, stored as UTC, with id and createdAt');
   ok(e1&&e1.location==='ZZ Foyer'&&e1.description==='Meet at the **ZZ-door**.','place and description went in with the same click');
   ok(!env.doc.querySelector('.dlg')&&!env.doc.querySelector('.drawer')&&env.doc.querySelector('.toast'),'the window closes, no details open, a line confirms it');
   ok(JSON.stringify(gh.doc().calendar.google)===gBefore&&JSON.stringify(gh.doc().projects)===pBefore,'the Google copy and all projects are untouched by it');
   const row=()=>[...env.doc.querySelectorAll('.cal-g .ce.gc')].find(x=>x.dataset.id===e1.id);
   ok(row()&&row().closest('.cd').classList.contains('now')&&row().textContent.includes('15:00')&&row().querySelector('.ab').textContent==='C','it stands in today with its time, marked C');
   const T=sel=>env.doc.querySelector('.drawer '+sel);
   row().dispatchEvent(new env.w.MouseEvent('click',{bubbles:true}));await tick();
   ok(T('textarea[data-key^="cal.title"]')&&T('textarea[data-key^="cal.title"]').value==='ZZ Lab tour','a click on the entry opens its details, title editable');
   // bearbeiten: Titel, Ort, Teilnehmer, Link
   chg('.drawer textarea[data-key^="cal.title"]','ZZ Lab tour (new)');
   ok(T('textarea[data-key^="cal.location"]').value==='ZZ Foyer','the place from the window is there');
   chg('.drawer textarea[data-key^="cal.location"]','ZZ Room 1');
   chg('.drawer textarea[data-key^="cal.attendees"]','ZZ One, ZZ Two ;  ');
   chg('.drawer textarea[data-key^="cal.link"]','https://example.org/tour');
   ok(await until(()=>{const e=own().find(x=>x.id===e1.id);return e.title==='ZZ Lab tour (new)'&&e.location==='ZZ Room 1'&&JSON.stringify(e.attendees)==='["ZZ One","ZZ Two"]'&&e.link==='https://example.org/tour'&&!!e.modifiedAt;}),'title, place, attendees and link are stored');
   chg('.drawer textarea[data-key^="cal.link"]','not a link');await tick();await sleep(300);
   ok(own().find(x=>x.id===e1.id).link==='https://example.org/tour'&&env.doc.querySelector('.toast'),'something that is not a link is refused with a message');
   chg('.drawer textarea[data-key^="cal.location"]','');
   ok(await until(()=>!('location' in own().find(x=>x.id===e1.id))),'emptying a field removes it');
   // Zeiten: Ende aendern; Beginn verschieben nimmt die Dauer mit; Ende vor Beginn wird auf den Beginn gesetzt
   chg('.drawer input[data-f="et"]','17:30');
   ok(await until(()=>own().find(x=>x.id===e1.id).end===at(17,30)),'a new end time is stored');
   chg('.drawer input[data-f="st"]','14:00');
   ok(await until(()=>{const e=own().find(x=>x.id===e1.id);return e.start===at(14,0)&&e.end===at(16,30);}),'moving the start moves the end along (duration kept)');
   chg('.drawer input[data-f="et"]','09:00');
   ok(await until(()=>{const e=own().find(x=>x.id===e1.id);return e.end===e.start;}),'an end before the start is set to the start');
   // Beschreibung (Markdown)
   click(env,'.drawer [data-act="edit"][data-key^="cal.description"]');await tick();
   {const ta=env.doc.querySelector('textarea[data-in="draft"]');typeIn(env,ta,'Bring a **ZZ-coat**.');key(env,ta,'Enter',{ctrlKey:true});await tick();}
   ok(await until(()=>own().find(x=>x.id===e1.id).description==='Bring a **ZZ-coat**.'),'the description is stored');
   ok(T('.md strong')&&T('.md strong').textContent==='ZZ-coat'&&row().querySelector('.gcn'),'shown as Markdown, and the row marks it');
   // ganztaegig <-> mit Uhrzeit, Tag verschieben
   click(env,'.drawer [data-act="calKind"][data-v="day"]');await tick();
   ok(await until(()=>{const e=own().find(x=>x.id===e1.id);return e.allDay===true&&e.start===today&&e.end===today;}),'"All day" stores plain days');
   ok(!T('input[type="time"]')&&T('input[data-f="sd"]').value===today,'the time fields are gone');
   chg('.drawer input[data-f="ed"]',dayN(2));
   ok(await until(()=>own().find(x=>x.id===e1.id).end===dayN(2)),'it can span several days');
   chg('.drawer input[data-f="sd"]',dayN(1));
   ok(await until(()=>{const e=own().find(x=>x.id===e1.id);return e.start===dayN(1)&&e.end===dayN(3);}),'moving the first day moves the last one along');
   click(env,'.drawer [data-act="calKind"][data-v="time"]');await tick();
   ok(await until(()=>{const e=own().find(x=>x.id===e1.id);return e.allDay===false&&e.start===at(9,0,1)&&e.end===at(10,0,3);}),'"With a time" starts from 9 to 10 on the same days');
   click(env,'[data-act="closeDrawer"]');await tick();
   // ＋ im Tag: das Fenster steht schon auf diesem Tag; ohne Uhrzeit ganztaegig
   click(env,`.cd[data-day="${dayN(1)}"] [data-act="calNew"]`);await tick();
   ok(env.doc.querySelector('#cnsd')&&env.doc.querySelector('#cnsd').value===dayN(1)&&env.doc.querySelector('#cned').value===dayN(1),'the ＋ in a day opens the window on that day');
   fill({cnt:'ZZ Plain entry'});click(env,'[data-act="calSave"]');await tick();
   ok(await until(()=>{const e=byT('ZZ Plain entry');return !!e&&e.allDay===true&&e.start===dayN(1)&&e.end===dayN(1)&&!('location' in e)&&!('description' in e);}),'without a time it is an all-day entry on that day, no empty fields');
   // mehrtaegig mit Uhrzeit; der letzte Tag laeuft mit dem ersten mit
   click(env,'.cal-h [data-act="calNew"]');await tick();
   fill({cnsd:dayN(5)});
   ok(env.doc.querySelector('#cned').value===dayN(5),'changing the first day moves the last day along');
   fill({cnt:'ZZ Course',cned:dayN(6),cnst:'09:00',cnet:'08:00'});click(env,'[data-act="calSave"]');await tick();
   ok(await until(()=>{const e=byT('ZZ Course');return !!e&&e.allDay===false&&e.start===at(9,0,5)&&e.end===at(8,0,6);}),'an entry over two days with times');
   click(env,'.cal-h [data-act="calNew"]');await tick();
   fill({cnt:'ZZ Backwards',cnst:'10:00',cnet:'09:00'});click(env,'[data-act="calSave"]');await tick();
   ok(/before the start/.test(dlgErr())&&!byT('ZZ Backwards'),'an end before the start is refused in the window');
   fill({cnt:'14:00-15:30 ZZ Typed time',cnst:'',cnet:''});click(env,'[data-act="calSave"]');await tick();
   ok(await until(()=>{const e=byT('ZZ Typed time');return !!e&&e.start===at(14,0)&&e.end===at(15,30);}),'a time typed into the title is understood when the time fields are empty');
   click(env,'.cal-h [data-act="calNew"]');await tick();fill({cnt:'ZZ Half typed'});
   click(env,'.dscrim');await tick();
   ok(!!env.doc.querySelector('.dlg #cnt'),'a stray click beside the window does not throw away what was typed');
   key(env,env.doc.querySelector('#cnt'),'Escape');await tick();
   ok(!env.doc.querySelector('.dlg')&&!byT('ZZ Half typed'),'Esc cancels without adding');
   // ein zweiter Client schreibt gleichzeitig einen eigenen Eintrag: beide bleiben
   gh.remoteWrite(doc=>{doc.calendar.events.push({id:'cal_remote1',title:'ZZ From elsewhere',allDay:true,start:today,end:today,createdAt:new Date().toISOString()});});
   ok(await until(()=>[...env.doc.querySelectorAll('.cal-g .ce.gc')].some(x=>x.dataset.id==='cal_remote1')),'an entry another client adds appears next to the ones made here');
   // archivieren mit Grund, Liste, wiederherstellen, Strg+Z
   [...env.doc.querySelectorAll('.cal-g .ce.gc')].find(x=>x.dataset.id==='cal_remote1').dispatchEvent(new env.w.MouseEvent('click',{bubbles:true}));await tick();
   ok(T('textarea[data-key^="cal.title"]'),'the other client’s entry is editable here too (one kind of entry)');
   click(env,'.drawer [data-act="archiveAsk"][data-kind="cal"]');await tick();
   typeIn(env,env.doc.querySelector('#arr'),'cancelled');click(env,'[data-act="doArchive"]');await tick();
   ok(await until(()=>{const e=own().find(x=>x.id==='cal_remote1');return e.archived===true&&e.archivedReason==='cancelled'&&!!e.archivedAt;}),'archiving stores date and reason; nothing is removed');
   ok(own().length===5&&!env.doc.querySelector('.drawer')&&![...env.doc.querySelectorAll('.cal-g .ce.gc')].some(x=>x.dataset.id==='cal_remote1'),'the entry left the calendar, all five are still in the gist');
   ok(env.doc.querySelector('[data-act="calArchived"]')&&env.doc.querySelector('[data-act="calArchived"]').textContent.includes('1 archived'),'the calendar head says that one entry is archived');
   click(env,'[data-act="calArchived"]');await tick();
   ok(env.doc.querySelector('.dlg')&&env.doc.querySelector('.dlg').textContent.includes('ZZ From elsewhere')&&env.doc.querySelector('.dlg').textContent.includes('cancelled'),'the list shows it with its reason');
   click(env,'.dlg [data-act="restore"][data-kind="cal"]');await tick();
   ok(await until(()=>!('archived' in own().find(x=>x.id==='cal_remote1'))),'Restore brings it back');
   click(env,'[data-act="closeDialog"]');await tick();
   key(env,env.doc.body,'z',{ctrlKey:true});await tick();
   ok(await until(()=>own().find(x=>x.id==='cal_remote1').archived===true),'Ctrl+Z takes the restore back');
   key(env,env.doc.body,'y',{ctrlKey:true});await tick();
   ok(await until(()=>!own().find(x=>x.id==='cal_remote1').archived),'Ctrl+Y redoes it');
   // Strg+Z nach dem Anlegen archiviert (loescht nicht)
   click(env,'.cal-h [data-act="calNew"]');await tick();
   fill({cnt:'ZZ Oops'});click(env,'[data-act="calSave"]');await tick();
   ok(await until(()=>!!byT('ZZ Oops')),'another entry added');
   key(env,env.doc.body,'z',{ctrlKey:true});await tick();
   ok(await until(()=>byT('ZZ Oops')&&byT('ZZ Oops').archived===true),'Ctrl+Z after adding archives the entry instead of deleting it');
   ok(own().length===6,'six entries in the gist, none lost');
   // Google bleibt nur lesbar; Kopie und Projekte unveraendert
   [...env.doc.querySelectorAll('.cal-g .ce.gc')].find(x=>x.dataset.pid==='google').dispatchEvent(new env.w.MouseEvent('click',{bubbles:true}));await tick();
   ok(env.doc.querySelector('.drawer')&&!env.doc.querySelector('.drawer textarea,.drawer input,.drawer [data-act="archiveAsk"]')&&env.doc.querySelector('.drawer').textContent.includes('change it in Google'),'a Google appointment stays read-only');
   click(env,'[data-act="closeDrawer"]');await tick();
   ok(JSON.stringify(gh.doc().calendar.google)===gBefore&&JSON.stringify(gh.doc().projects)===pBefore,'after all of it the Google copy and all projects are byte-identical');
   ok(env.w.eval('PENDING.length')===0,'nothing left waiting to upload');
   ok(env.errors.length===0,'no errors: '+env.errors.slice(0,3).join('\n'));
   env.w.close();
   // noch keine Datei auf GitHub: ein vor dem Verbinden angelegter Eintrag geht beim ersten Anlegen der Datei mit (localDoc traegt den Kalenderblock)
   {const gh2=makeGitHub(snapText),real=gh2.fetch;let posted=null;const R=(st,b)=>({ok:st<300,status:st,headers:{get:()=>null},json:async()=>b,text:async()=>''});
    gh2.fetch=async(u,i)=>{const m=(i&&i.method)||'GET';
      if(u.includes('/gists?per_page=100'))return R(200,[]);
      if(u==='https://api.github.com/gists'&&m==='POST'){posted=JSON.parse(JSON.parse(i.body).files['researchgraph_data.json'].content);return R(201,{id:'G',history:[{version:'r0'}]});}
      return real(u,i);};
    env=boot(gh2,{seed:ls=>seed(ls,{projects:snap.projects.filter(p=>!p.archived&&!p.frozen).slice(0,1)})});await sleep(100);
    click(env,'[data-act="page"][data-v="calendar"]');await tick();
    click(env,'.cal-h [data-act="calNew"]');await tick();
    typeIn(env,env.doc.querySelector('#cnt'),'ZZ Offline entry');click(env,'[data-act="calSave"]');await tick();
    ok([...env.doc.querySelectorAll('.cal-g .ce.gc')].some(x=>x.textContent.includes('ZZ Offline entry')),'without GitHub an entry is kept in this browser');
    click(env,'[data-act="openSync"]');await tick();typeIn(env,env.doc.querySelector('#tok'),'tok');click(env,'[data-act="connect"]');
    ok(await until(()=>!!posted),'connecting for the first time creates the GitHub file');
    ok(!!posted&&!!posted.calendar&&(posted.calendar.events||[]).some(e=>e.title==='ZZ Offline entry'),'and the entry made before connecting is in it');
    await sleep(200);
    ok([...env.doc.querySelectorAll('.cal-g .ce.gc')].some(x=>x.textContent.includes('ZZ Offline entry')),'and it is still on the calendar afterwards');
    ok(env.errors.length===0,'no errors: '+env.errors.slice(0,3).join('\n'));
    env.w.close();}
  }

  // ── 23. Elemente in der App anlegen (Issue #10, 13.11.2026): ein Fenster mit Name, Gruppe, Status, Tags, Beschreibung ──
  console.log('23. elements made in the app');
  {
   gh=makeGitHub(snapText);
   env=boot(gh,{timing:{cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,snap,{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
   ok(await until(()=>env.doc.querySelectorAll('.col').length===NC),'loaded');
   click(env,'[data-act="page"][data-v="board"]');await tick();
   const live=snap.projects.filter(p=>!p.archived&&!p.frozen);
   ok(live.every(p=>env.doc.querySelector(`.col[data-col="${p.id}"] [data-act="elNew"]`)),'every column on the board has "＋ New element"');
   const pw=live.find(p=>(p.nodes||[]).length&&Object.keys(p.tags||{}).length),p0=live.find(p=>!(p.nodes||[]).length);
   const gp=id=>gh.doc().projects.find(p=>p.id===id),dlgErr=()=>(env.doc.querySelector('.dlg .err')||{}).textContent||'';
   const fill=f=>Object.entries(f).forEach(([id,v])=>typeIn(env,env.doc.querySelector('#'+id),v));
   const pick=(id,v)=>{const s=env.doc.querySelector('#'+id);s.value=v;s.dispatchEvent(new env.w.Event('input',{bubbles:true}));};
   if(!pw||!p0){ok(false,'snapshot needs a project with groups and tags and one without groups');}
   else{
    const othersBefore=JSON.stringify(gp(pw.id).elements),nodesBefore=JSON.stringify(gp(pw.id).nodes),todosBefore=JSON.stringify(gp(pw.id).todos);
    click(env,`.col[data-col="${pw.id}"] [data-act="elNew"]`);await tick();
    ok(env.doc.querySelector('.dlg #ent')&&env.doc.activeElement===env.doc.querySelector('#ent'),'it opens one small window, cursor in the name');
    const opts=[...env.doc.querySelectorAll('#eng option')].map(o=>o.value);
    ok(opts.length===pw.nodes.length+1&&opts[opts.length-1]==='__new'&&!env.doc.querySelector('#enng'),'group: every existing group plus "New group…", no extra field yet');
    ok(env.doc.querySelector('#ens').value==='planned'&&env.doc.querySelectorAll('.dlg [data-act="elTag"]').length===Object.keys(pw.tags).length&&env.doc.querySelector('#end'),'status starts at planned; all tags of the project and a description are offered');
    click(env,'[data-act="elSave"]');await tick();
    ok(/name/.test(dlgErr())&&JSON.stringify(gp(pw.id).elements)===othersBefore,'without a name nothing is added and the window says why');
    const tag=Object.keys(pw.tags)[0],grp=opts[opts.length>2?1:0];
    fill({ent:'ZZ pTest1',end:'Backbone **ZZ**'});pick('eng',grp);pick('ens','in_progress');click(env,`.dlg [data-act="elTag"][data-v="${tag}"]`);await tick();
    ok(env.doc.querySelector(`.dlg [data-act="elTag"][data-v="${tag}"]`).classList.contains('on')&&env.doc.querySelector('#ent').value==='ZZ pTest1','a tag toggles on; what was typed stays');
    key(env,env.doc.querySelector('#ent'),'Enter');await tick();
    ok(await until(()=>gp(pw.id).elements.some(e=>e.label==='ZZ pTest1')),'Enter adds the element: it reaches the gist');
    const e1=gp(pw.id).elements.find(e=>e.label==='ZZ pTest1');
    ok(e1&&/^el_/.test(e1.id)&&e1.nodeId===grp&&e1.status==='in_progress'&&JSON.stringify(e1.tags)===JSON.stringify([tag])&&e1.desc==='Backbone **ZZ**','group, status, tag and description went in with the same click');
    ok(e1&&Array.isArray(e1.custom)&&e1.log.length===1&&e1.log[0].msg==='Created'&&!!e1.createdAt&&typeof e1.order==='number'&&e1.completedAt===null,'same shape as an element made elsewhere (log "Created", order, createdAt)');
    ok(JSON.stringify(gp(pw.id).elements.filter(e=>e.id!==e1.id))===othersBefore&&JSON.stringify(gp(pw.id).nodes)===nodesBefore&&JSON.stringify(gp(pw.id).todos)===todosBefore,'all other elements, groups and tasks are untouched');
    ok(!env.doc.querySelector('.dlg')&&!env.doc.querySelector('.drawer')&&env.doc.querySelector('.toast'),'the window closes, nothing else opens, a line confirms it');
    ok([...env.doc.querySelectorAll(`.col[data-col="${pw.id}"] .el`)].some(x=>x.textContent.includes('ZZ pTest1')),'the card stands on the board');
    // neue Gruppe ueber "New group…"; gleicher Name wie eine bestehende Gruppe = die bestehende
    click(env,`.col[data-col="${pw.id}"] [data-act="elNew"]`);await tick();
    pick('eng','__new');await tick();
    ok(env.doc.querySelector('#enng')&&env.doc.activeElement===env.doc.querySelector('#enng'),'"New group…" shows a name field and puts the cursor there');
    fill({ent:'ZZ pTest2'});click(env,'[data-act="elSave"]');await tick();
    ok(/group/.test(dlgErr())&&!gp(pw.id).elements.some(e=>e.label==='ZZ pTest2'),'"New group…" without a name is refused');
    fill({enng:'  '+pw.nodes[0].label.toUpperCase()+' '});click(env,'[data-act="elSave"]');await tick();
    ok(await until(()=>gp(pw.id).elements.some(e=>e.label==='ZZ pTest2')),'added');
    ok(gp(pw.id).elements.find(e=>e.label==='ZZ pTest2').nodeId===pw.nodes[0].id&&gp(pw.id).nodes.length===pw.nodes.length,'a new group with the name of an existing one uses that group instead of a duplicate');
    // Projekt ohne Gruppen: nur das Namensfeld, die Gruppe wird mit angelegt
    click(env,`.col[data-col="${p0.id}"] [data-act="elNew"]`);await tick();
    ok(!env.doc.querySelector('#eng')&&env.doc.querySelector('#enng'),'a project without groups asks for the name of a new group directly');
    fill({ent:'ZZ pTest3',enng:'ZZ Plasmids'});click(env,'[data-act="elSave"]');await tick();
    ok(await until(()=>(gp(p0.id).elements||[]).some(e=>e.label==='ZZ pTest3')),'added to the project without groups');
    {const P=gp(p0.id),n=(P.nodes||[]).find(x=>x.label==='ZZ Plasmids');ok(n&&/^grp_/.test(n.id)&&n.parentId===null&&P.elements.find(e=>e.label==='ZZ pTest3').nodeId===n.id,'the new group is created and the element sits in it');}
    // Strg+Z archiviert das neue Element (nichts wird geloescht), Strg+Y holt es zurueck
    key(env,env.doc.body,'z',{ctrlKey:true});await tick();
    ok(await until(()=>{const e=(gp(p0.id).elements||[]).find(e=>e.label==='ZZ pTest3');return e&&e.archived===true;}),'Ctrl+Z archives the new element — it stays in the data');
    ok(![...env.doc.querySelectorAll(`.col[data-col="${p0.id}"] .el`)].some(x=>x.textContent.includes('ZZ pTest3')),'and it leaves the board');
    key(env,env.doc.body,'y',{ctrlKey:true});await tick();
    ok(await until(()=>{const e=(gp(p0.id).elements||[]).find(e=>e.label==='ZZ pTest3');return e&&!e.archived;}),'Ctrl+Y brings it back');
    // Fehlklick neben das Fenster verliert Angefangenes nicht
    click(env,`.col[data-col="${pw.id}"] [data-act="elNew"]`);await tick();fill({ent:'ZZ half'});
    {const sc=env.doc.querySelector('[data-act="dscrim"]');sc.dispatchEvent(new env.w.MouseEvent('click',{bubbles:true}));await tick();}
    ok(env.doc.querySelector('.dlg #ent')&&env.doc.querySelector('#ent').value==='ZZ half','a stray click next to a started window does not close it');
    key(env,env.doc.querySelector('#ent'),'Escape');await tick();
   }
   ok(env.errors.length===0,'no errors: '+env.errors.slice(0,3).join('\n'));
   env.w.close();
  }
  // ── 24. Handy-Ansicht: anderer Aufbau, derselbe Datenweg (Layout und echtes Antippen prueft tests/rg-phone-e2e.js) ──
  console.log('24. phone layout');
  gh=makeGitHub(snapText);
  env=boot(gh,{phone:true,timing:{cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,snap,{rg_gh_token:'tok',rg_gh_user:'tester',rg_gh_gist:'G'})});
  ok(await until(()=>env.doc.querySelector('.one')),'loaded');
  {
   const gp=id=>gh.doc().projects.find(p=>p.id===id),live=x=>!x.archived;
   ok(env.doc.documentElement.hasAttribute('data-phone'),'the narrow screen is recognised');
   ok(!env.doc.querySelector('.col')&&!env.doc.querySelector('.col-h')&&env.doc.querySelectorAll('.one').length===1,'one project on screen instead of columns');
   ok(env.doc.querySelectorAll('.top .tabs [data-act="pickOne"]').length===NC,'every visible project is a tab');
   ok(env.doc.querySelectorAll('.pages.bot [data-act="page"]').length===4&&!env.doc.querySelector('.top .pages'),'the four pages stand at the bottom');
   ok(!env.doc.querySelector('[data-act="mode"]'),'no choice between all projects and one project');
   ok(env.doc.querySelector('.top .tabs')&&!env.doc.querySelector('.top .icon')&&env.doc.querySelector('.pages.bot [data-act="searchToggle"]')&&!env.doc.querySelector('.psearch')&&!env.doc.querySelector('.top .search'),'one header row with only the project tabs; search and menu sit in the page bar — the search row is closed');
   ok(env.doc.querySelector('.pages.bot [data-act="menu"] .sd')&&!env.doc.querySelector('.pstrip'),'while the sync is fine its state is a mark on the menu button, no line of its own');
   const pp=snap.projects.find(p=>!p.archived&&!p.frozen&&(p.todos||[]).some(t=>live(t)&&(t.status||'open')==='open'&&!t.focus&&!t.northStar));
   ok(pp,'found a project with an open task');
   if(pp){
    click(env,`.top .tabs [data-act="pickOne"][data-pid="${pp.id}"]`);await tick();
    ok(env.doc.querySelector('.one').dataset.k==='one-'+pp.id&&env.doc.querySelector('.top .tabs button.on').dataset.pid===pp.id,'a tab switches the project');
    const openN=pp.todos.filter(t=>live(t)&&!['done','failed'].includes(t.status||(t.done?'done':'open'))).length;
    ok(env.doc.querySelector('.top .tabs button.on .n').textContent===String(openN),'the tab carries the number of open tasks');
    const tp=pp.todos.find(t=>live(t)&&(t.status||'open')==='open'&&!t.focus&&!t.northStar),revs=gh.revs.length;
    // Status: Kaestchen, darunter waehlen
    click(env,`.one [data-act="pickSt"][data-v="c:${pp.id}|${tp.id}"]`);await tick();
    click(env,'.stpick [data-v="in_progress"]');
    ok(await until(()=>gp(pp.id).todos.find(t=>t.id===tp.id).status==='in_progress'),'status set on the phone reaches the gist');
    // Jede Task ist eingeklappt, bis man sie aufklappt; der Zustand lebt getrennt vom Einklappen der breiten Ansicht
    {const fo=pp.todos.find(t=>live(t)&&(t.focus||t.northStar)),fs=fo&&!['done','failed'].includes(fo.status||'open')&&(fo.subtasks||[]).find(x=>x.focus&&live(x)&&!['done','failed'].includes(x.status||(x.done?'done':'open')));
     ok(env.doc.querySelectorAll('.one .s').length===(fs?1:0),'every task starts closed — at most the focus step shows');
     ok(env.doc.querySelectorAll('.one .t:not(.cl)').length===env.doc.querySelectorAll('.one .t:not(.cl) > .xp').length&&!env.doc.querySelector('.one .t .fold,.one .t .addst'),'each task row has exactly one button to open it');}
    const pr0=typeof tp.priority==='boolean'?(tp.priority?'high':'low'):(tp.priority||'low'),pr1=pr0==='high'?'low':'high';
    ok(env.doc.querySelector(`.one [data-k="t-${tp.id}"] .tt .prio`)&&!env.doc.querySelector(`.one [data-k="t-${tp.id}"] [data-act="setPrio"]`)&&!env.doc.querySelector(`[data-k="sf-${tp.id}"]`),'the closed row shows the priority and carries no controls');
    click(env,`.one [data-k="t-${tp.id}"] > .xp`);await tick();
    ok(env.doc.querySelector(`[data-k="sf-${tp.id}"] [data-act="startAdd"]`)&&env.doc.querySelectorAll(`[data-k="ss-${tp.id}"] .s`).length===(tp.subtasks||[]).filter(live).length,'opening a task shows all its steps and the row with Step and priority');
    ok(JSON.parse(env.w.localStorage.getItem('rg3_unfolded')).includes(pp.id+'|'+tp.id)&&env.w.localStorage.getItem('rg3_folded')===null,'the opened task is stored on this device, apart from the fold state of the wide layout');
    // Prioritaet: Knopf in der aufgeklappten Task, Auswahl darunter
    click(env,`[data-k="sf-${tp.id}"] [data-act="pickSt"]`);await tick();
    ok(env.doc.querySelectorAll(`.stpick[data-k="pp-${tp.id}"] [data-act="setPrio"]`).length===3,'a tap opens the three priorities under the row');
    click(env,`.stpick[data-k="pp-${tp.id}"] [data-act="setPrio"][data-v="${pr1}"]`);await tick();
    ok(!env.doc.querySelector('.stpick'),'the choice closes it');
    ok(await until(()=>gp(pp.id).todos.find(t=>t.id===tp.id).priority===pr1),'priority set on the phone reaches the gist');
    // Rueckgaengig liegt im Menue (keine Tastatur)
    click(env,'.pages.bot [data-act="menu"]');await tick();
    ok(['undo','redo','theme','feedback','newProject','archived','openSync','help','toggleDone','reload'].every(a=>env.doc.querySelector(`.pages.bot .menu [data-act="${a}"]`))&&env.doc.querySelectorAll('.pages.bot .menu [data-act="zoom"]').length===2,'the menu holds what has no room in the header');
    ok(['editProject','newList','removeList','freeze','projArchive','archiveProject'].every(a=>env.doc.querySelector(`.pages.bot .menu [data-act="${a}"][data-pid="${pp.id}"]`))&&/Live|Saving/.test(env.doc.querySelector('.pages.bot .menu .sync').textContent),'the menu also holds the project menu and the sync state in words');
    ok(!env.doc.querySelector('.menu [data-act="resetWidths"]'),'no column widths to reset');
    click(env,'.pages.bot .menu [data-act="undo"]');await tick();
    ok(!env.doc.querySelector('.pages.bot .menu'),'the menu closes with the choice');
    ok(await until(()=>gp(pp.id).todos.find(t=>t.id===tp.id).priority===pr0),'Undo from the menu takes the priority back in the gist');
    ok(/Redo is in the/.test((env.doc.querySelector('.toast')||{}).textContent||''),'the confirmation names the menu, not a keyboard shortcut');
    ok(gh.revs.length>revs,'changes were uploaded');
    // Kurzname: ohne eigenen das erste Wort, im Dialog "Rename or recolour" setzbar und wieder leerbar
    {const tab=()=>env.doc.querySelector(`.top .tabs [data-pid="${pp.id}"] .sn`).textContent.replace(/^❄ /,'');
     ok(tab()===(pp.short||pp.name.trim().split(/\s+/)[0]),'the tab shows the first word of the name when no short name is set');
     click(env,'.pages.bot [data-act="menu"]');await tick();click(env,`.pages.bot .menu [data-act="editProject"][data-pid="${pp.id}"]`);await tick();
     const si=env.doc.querySelector('#pjs');ok(!!si,'the project dialog has a field for the short name');
     typeIn(env,si,'Zz9');click(env,'[data-act="saveProject"]');await tick();
     ok(tab()==='Zz9','a short name set in the dialog shows on the tab at once');
     ok(await until(()=>gp(pp.id).short==='Zz9'&&gp(pp.id).name===pp.name),'the short name reaches the gist, the name stays');
     ok(await until(()=>env.w.eval('PENDING.length')===0)&&tab()==='Zz9'&&env.w.eval('projById('+JSON.stringify(pp.id)+').short')==='Zz9','the short name survives taking over the uploaded state');
     click(env,'.pages.bot [data-act="menu"]');await tick();click(env,`.pages.bot .menu [data-act="editProject"][data-pid="${pp.id}"]`);await tick();
     typeIn(env,env.doc.querySelector('#pjs'),'');click(env,'[data-act="saveProject"]');await tick();
     ok(await until(()=>!('short' in gp(pp.id))),'clearing the field removes the short name from the gist');
     ok(tab()===pp.name.trim().split(/\s+/)[0],'and the tab falls back to the first word');}
    // Suche: Treffer aller Projekte untereinander, nicht nur des gewaehlten
    {click(env,'.pages.bot [data-act="searchToggle"]');await tick();
     const inp=env.doc.querySelector('.psearch .search input');ok(!!inp,'the search button opens the search row');typeIn(env,inp,'a');await tick();
     const want=snap.projects.filter(p=>!p.archived&&!p.frozen&&((p.todos||[]).some(t=>JSON.stringify([t.text,t.notes,t.blockedBy,t.failedReason,(t.subtasks||[]).map(s=>[s.text,s.notes,s.failedReason])]).toLowerCase().includes('a'))||(p.ideas||[]).some(i=>((i.title||'')+(i.desc||'')).toLowerCase().includes('a')))).map(p=>p.id);
     ok(env.doc.querySelector('.one.found')&&[...env.doc.querySelectorAll('.one.found .pj')].map(b=>b.dataset.pj).join()===want.join()&&want.length>1,'searching on the phone lists the matches of all projects');
     ok(env.doc.querySelector('.top .tabs button.all.on'),'and the tabs say so');
     typeIn(env,inp,'');await tick();
     ok(!env.doc.querySelector('.one.found')&&env.doc.querySelector('.one').dataset.k==='one-'+pp.id,'clearing the search returns to the chosen project');
     typeIn(env,inp,'a');await tick();click(env,'.psearch [data-act="searchToggle"]');await tick();
     ok(!env.doc.querySelector('.psearch')&&!env.doc.querySelector('.one.found'),'closing the search row ends the search');}
    // Kalender: alle Projekte, ein Reiter grenzt ein
    click(env,'.pages.bot [data-act="page"][data-v="calendar"]');await tick();
    ok(env.doc.querySelector('.top .tabs button.all.on')&&env.doc.querySelectorAll('.cal-l .ab:not(.gcab)').length===NC,'the calendar starts over all projects');
    ok(env.doc.querySelectorAll('.cd .cdn .wd').length===env.doc.querySelectorAll('.cd').length&&!env.doc.querySelector('.cd.mt'),'every day is its own row and names its weekday');
    click(env,`.top .tabs [data-act="pickOne"][data-pid="${pp.id}"]`);await tick();
    ok(env.doc.querySelectorAll('.cal-l .ab:not(.gcab)').length===1,'a project tab narrows the calendar to that project');
    click(env,'.top .tabs [data-act="calAll"]');await tick();
    ok(env.doc.querySelectorAll('.cal-l .ab:not(.gcab)').length===NC,'All shows every project again');
    // Zurueck-Taste: schliesst, was offen ist
    click(env,'.pages.bot [data-act="page"][data-v="tasks"]');await tick();
    click(env,`.one [data-k="t-${tp.id}"] .tt`);await tick();
    ok(env.doc.querySelector('.drawer'),'details open');
    env.w.dispatchEvent(new env.w.PopStateEvent('popstate'));await tick();
    ok(!env.doc.querySelector('.drawer'),'Back closes the details');
   }
   ok(env.errors.length===0,'no errors: '+env.errors.slice(0,3).join('\n'));
   env.w.close();
  }

  // ── 25. Subtask timestamps, focus auto-clear, drawer search, calendar/due/journal edge cases & sync hardening ──
  console.log('25. timestamps, focus clear, search highlights, edge cases, sync hardening');
  {const gh=makeGitHub(snapText);
   const env=boot(gh,{timing:{cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,{projects:[]},{rg_gh_token:'tok25',rg_gh_user:'tester',rg_gh_gist:'G'})});
   ok(await until(()=>env.w.eval('S.projects.length')>0),'loaded');
   const p0=snap.projects[0],P0id=p0.id;
   const tOpen=p0.todos.find(t=>!t.archived&&t.status!=='done'&&t.status!=='failed');

   // 25a. Subtask timestamps: create -> done -> reopen + Calendar display
   env.w.eval(`openDrawer({type:'todo',pid:${JSON.stringify(P0id)},id:${JSON.stringify(tOpen.id)}})`);await tick();
   const addS=env.doc.querySelector('.drawer [data-add="step"]');
   typeIn(env,addS,'STAMPED BENCH STEP');key(env,addS,'Enter');await tick();
   const newStep=env.w.eval(`S.data[${JSON.stringify(P0id)}].todos.find(t=>t.id===${JSON.stringify(tOpen.id)}).subtasks.find(s=>s.text==='STAMPED BENCH STEP')`);
   ok(!!newStep&&!!newStep.createdAt&&!!newStep.modifiedAt&&newStep.completedAt===null,'new step starts with createdAt, modifiedAt, completedAt:null');
   env.w.eval(`ACT.setStepStatus({dataset:{pid:${JSON.stringify(P0id)},id:${JSON.stringify(tOpen.id)},sid:${JSON.stringify(newStep.id)},v:'done'}})`);await tick();
   const doneStep=env.w.eval(`findS(${JSON.stringify(P0id)},${JSON.stringify(tOpen.id)},${JSON.stringify(newStep.id)})`);
   ok(doneStep.status==='done'&&!!doneStep.completedAt&&!!doneStep.modifiedAt,'marking step done sets completedAt and modifiedAt');
   ok(!!env.doc.querySelector(`.drawer [data-k="ds-${newStep.id}"] .when`),'Task drawer shows completion date badge on done step');
   const today=env.w.eval('todayStr()');
   ok(env.w.eval(`calEntries(${JSON.stringify(today)},${JSON.stringify(today)}).some(e=>e.k==='done'&&e.s&&e.s.id===${JSON.stringify(newStep.id)})`),'Calendar lists done step on its completion day');
   env.w.eval(`openDrawer({type:'step',pid:${JSON.stringify(P0id)},id:${JSON.stringify(tOpen.id)},sid:${JSON.stringify(newStep.id)}})`);await tick();
   const stStamp=env.doc.querySelector('.drawer .stamp')?.textContent||'';
   ok(/Created .*20\d\d/.test(stStamp)&&/Done .*20\d\d/.test(stStamp)&&/Changed .*20\d\d/.test(stStamp),'Step drawer prints Created, Done, and Changed with year: '+stStamp);
   env.w.eval(`ACT.setStepStatus({dataset:{pid:${JSON.stringify(P0id)},id:${JSON.stringify(tOpen.id)},sid:${JSON.stringify(newStep.id)},v:'in_progress'}})`);await tick();
   ok(env.w.eval(`findS(${JSON.stringify(P0id)},${JSON.stringify(tOpen.id)},${JSON.stringify(newStep.id)}).completedAt`)===null,'reopening step clears completedAt');

   // 25b. Focus auto-clear on done/failed
   env.w.eval(`ACT.toggleFocus({dataset:{pid:${JSON.stringify(P0id)},id:${JSON.stringify(tOpen.id)}}})`);await tick();
   env.w.eval(`ACT.toggleStepFocus({dataset:{pid:${JSON.stringify(P0id)},id:${JSON.stringify(tOpen.id)},sid:${JSON.stringify(newStep.id)}}})`);await tick();
   ok(env.w.eval(`!!findT(${JSON.stringify(P0id)},${JSON.stringify(tOpen.id)}).focus&&!!findS(${JSON.stringify(P0id)},${JSON.stringify(tOpen.id)},${JSON.stringify(newStep.id)}).focus`),'task and step focused');
   env.w.eval(`ACT.setStatus({dataset:{pid:${JSON.stringify(P0id)},id:${JSON.stringify(tOpen.id)},v:'done'}})`);await tick();
   ok(env.w.eval(`!findT(${JSON.stringify(P0id)},${JSON.stringify(tOpen.id)}).focus&&!findT(${JSON.stringify(P0id)},${JSON.stringify(tOpen.id)}).northStar&&!findS(${JSON.stringify(P0id)},${JSON.stringify(tOpen.id)},${JSON.stringify(newStep.id)}).focus`),'marking focus task done clears task focus, northStar, and step focus');
   env.w.eval(`ACT.setStatus({dataset:{pid:${JSON.stringify(P0id)},id:${JSON.stringify(tOpen.id)},v:'open'}})`);await tick();

   // 25c. Search highlights inside drawers, element log auto-expand, task notes snippet, linked element match, desktop One-project tab counts
   const elWithLog=p0.elements.find(e=>!e.archived&&(e.log||[]).length>11);
   if(elWithLog){
     const oldEntry=elWithLog.log[0];
     const tok=(oldEntry.msg||'').match(/[A-Za-z0-9_-]{6,}/)?.[0];
     if(tok){
       env.w.eval(`ui.q=${JSON.stringify(tok)};openDrawer({type:'element',pid:${JSON.stringify(P0id)},id:${JSON.stringify(elWithLog.id)}})`);await tick();
       ok(env.doc.querySelectorAll('.drawer mark').length>=1,'element drawer highlights search term in activity log');
       ok(env.doc.querySelectorAll('.drawer .logi').length===elWithLog.log.length,'element drawer auto-expands activity log past 10 when an older entry matches');
     }
   }
   env.w.eval(`change(${JSON.stringify(P0id)},()=>{findT(${JSON.stringify(P0id)},${JSON.stringify(tOpen.id)}).notes='HIDDEN_NOTE_TOKEN_7741';});ui.q='HIDDEN_NOTE_TOKEN_7741';ui.drawer=null;ui.page='tasks';ui.mode='one';ui.one=${JSON.stringify(P0id)};render();`);await tick();
   ok(env.doc.querySelector('.sl.sn mark')?.textContent==='HIDDEN_NOTE_TOKEN_7741','hidden note match shows highlighted snippet in task row');
   ok(env.doc.querySelectorAll('.top .tabs .hc').length>=1,'desktop One-project tabs show per-project hit counts');
   const elLinked=p0.elements.find(e=>!e.archived&&e.label);
   if(elLinked){
     env.w.eval(`change(${JSON.stringify(P0id)},()=>{findT(${JSON.stringify(P0id)},${JSON.stringify(tOpen.id)}).elementId=${JSON.stringify(elLinked.id)};});ui.q=${JSON.stringify(elLinked.label)};render();`);await tick();
     ok(env.w.eval(`todoHit(findT(${JSON.stringify(P0id)},${JSON.stringify(tOpen.id)}),S.data[${JSON.stringify(P0id)}])`),'todoHit matches task by linked element label');
   }
   env.w.eval(`ui.q='';ui.mode='all';render();`);await tick();

   // 25d. Calendar decimal volume ("1.50 mL buffer prep"), dueWarnDays clear, empty journal message
   env.w.eval(`openDialog({type:'calnew',title:'1.50 mL buffer prep',sd:${JSON.stringify(today)},st:'',ed:${JSON.stringify(today)},et:'',location:'',description:''});ACT.calSave();`);await tick();
   const decEv=env.w.eval(`(S.calendar&&S.calendar.events||[]).find(e=>e.title==='1.50 mL buffer prep')`);
   ok(!!decEv&&decEv.allDay===true,'calendar save does not treat "1.50 mL" as 01:50 time');
   env.w.eval(`change(${JSON.stringify(P0id)},()=>{const t=findT(${JSON.stringify(P0id)},${JSON.stringify(tOpen.id)});t.dueDate='2027-01-10';t.dueWarnDays=14;});openDrawer({type:'todo',pid:${JSON.stringify(P0id)},id:${JSON.stringify(tOpen.id)}})`);await tick();
   const dueIn=env.doc.querySelector('.drawer input[data-in="due"]');
   dueIn.value='';dueIn.dispatchEvent(new env.w.Event('change',{bubbles:true}));await tick();
   ok(env.w.eval(`const t=findT(${JSON.stringify(P0id)},${JSON.stringify(tOpen.id)});t.dueDate===null&&!('dueWarnDays' in t)`),'clearing due date via date picker removes dueWarnDays');
   ok(env.w.eval(`journalBody({id:'__empty',name:'Empty',color:'#505050'},{journal:[]}).includes('No entries.')`),'empty project journal renders "No entries."');

   // 25e. Sync hardening: persistent conflict repair (rg3_repair) survives a 502 during repair fetch!
   ok(await until(()=>env.w.eval('PENDING.length===0&&!_inflight'),5000),'queue drained before repair test');
   let failRepairOnce=true;
   const origFetch=env.w.fetch;
   env.w.fetch=async function(url,opts){
     if(failRepairOnce&&/\/gists\/G\/r\d+$/.test(String(url))){
       failRepairOnce=false;
       return {ok:false,status:502,statusText:'Bad Gateway',headers:{get:()=>null},json:async()=>({}),text:async()=>'bad gateway'};
     }
     return origFetch.call(this,url,opts);
   };
   gh.setHook({beforePatch:async()=>{gh.remoteWrite(d=>{d.projects[0].ideas.push({id:'idea_repair_survive',title:'REMOTE DURING REPAIR 502',desc:'',createdAt:new Date().toISOString()});});}});
   env.w.eval(`change(${JSON.stringify(P0id)},d=>{d.ideas.push({id:'idea_local_repair',title:'LOCAL DURING REPAIR 502',desc:'',createdAt:new Date().toISOString()});})`);
   ok(await until(()=>!failRepairOnce&&env.w.localStorage.getItem('rg3_repair')!==null,6000),'repair state persisted in rg3_repair when repair fetch hits 502');
   env.w.eval(`ACT.syncNow();`);
   ok(await until(()=>{const ids=gh.doc().projects[0].ideas.map(i=>i.id);return ids.includes('idea_repair_survive')&&ids.includes('idea_local_repair')&&!env.w.localStorage.getItem('rg3_repair');},6000),'after 502 during repair, retry recovers overwritten remote edit and clears rg3_repair');
   env.w.fetch=origFetch;

   // 25f. beforeunload warns when pending changes exist; multi-tab storage sync; connect rollback; disconnect cleanup
   env.w.eval(`PENDING.push({id:'op_test',ts:Date.now()});`);
   const buEv=new env.w.Event('beforeunload',{cancelable:true});
   env.w.dispatchEvent(buEv);
   ok(buEv.defaultPrevented,'beforeunload prevents silent unload while changes are pending');
   env.w.eval(`PENDING.length=0;savePending();`);

   env.w.localStorage.setItem('rg3_pending',JSON.stringify([{id:'op_other_tab',ts:Date.now()}]));
   env.w.dispatchEvent(new env.w.StorageEvent('storage',{key:'rg3_pending'}));
   ok(env.w.eval(`PENDING.length===1&&PENDING[0].id==='op_other_tab'&&BASE===null`),'storage event syncs rg3_pending from another tab and invalidates BASE');
   env.w.eval(`PENDING.length=0;savePending();`);

   env.w.eval(`disconnect();`);await tick();
   ok(env.w.eval(`!ghToken&&BASE===null&&REPAIR===null&&_commitsEtag===null`),'disconnect clears token, BASE, REPAIR, and ETag');

   // connect() rolls back token if pull() fails
   const origFetch2=env.w.fetch;
   env.w.fetch=async function(url,opts){
     if(String(url).includes('/gists')){return {ok:false,status:500,statusText:'Server Error',headers:{get:()=>null},json:async()=>({message:'boom'}),text:async()=>'boom'};}
     return origFetch2.call(this,url,opts);
   };
   env.w.eval(`ui.dialog={type:'sync',token:'bad_pull_tok',busy:false,msg:''};ACT.connect();`);
   ok(await until(()=>env.w.eval(`ui.dialog&&!ui.dialog.busy&&/failed|error|boom|500|gist/i.test(ui.dialog.msg||'')`),4000),'connect reports pull failure in dialog');
   ok(env.w.eval(`!ghToken&&!localStorage.getItem('rg_gh_token')`),'connect rolls back ghToken when initial load fails');
   env.w.fetch=origFetch2;

   ok(env.errors.length===0,'no errors in test 25: '+env.errors.slice(0,3).join('\n'));
   env.w.close();
  }

  // ── 26. Elements edit/archive/restore, journal section edit + merge safety, blocked subtasks ──
  console.log('26. element edit/archive, journal edit, blocked subtasks');
  {const gh=makeGitHub(snapText);
   const env=boot(gh,{timing:{cap:1000,wcap:1000,wcapH:100000},seed:ls=>seed(ls,{projects:[]},{rg_gh_token:'tok26',rg_gh_user:'tester',rg_gh_gist:'G'})});
   ok(await until(()=>env.w.eval('S.projects.length')>0),'loaded');
   const p0=snap.projects[0],P0id=p0.id;
   const el0=p0.elements.find(e=>!e.archived&&e.status!=='abandoned');
   const j0=p0.journal.find(j=>(j.sections||[]).length>=1);
   const t0=p0.todos.find(t=>!t.archived&&t.status!=='done'&&t.status!=='failed'&&(t.subtasks||[]).some(s=>!s.archived&&s.status!=='done'));
   const s0=t0.subtasks.find(s=>!s.archived&&s.status!=='done');

   // 26a. Element edit (label, status, tag, desc), archive & restore sync via el.set without touching log/custom
   const origLogLen=(el0.log||[]).length;
   env.w.eval(`openDrawer({type:'element',pid:${JSON.stringify(P0id)},id:${JSON.stringify(el0.id)}})`);await tick();
   const lblIn=env.doc.querySelector('.drawer textarea[data-in="title"]');
   lblIn.value=el0.label+' EDIT';lblIn.dispatchEvent(new env.w.Event('change',{bubbles:true}));await tick();
   const stSel=env.doc.querySelector('.drawer select[data-in="elStatus"]');
   const altSt=[...stSel.options].map(o=>o.value).find(v=>v!==el0.status);
   if(altSt){stSel.value=altSt;stSel.dispatchEvent(new env.w.Event('change',{bubbles:true}));await tick();}
   env.w.eval(`startEdit(${JSON.stringify('el.desc|'+P0id+'|'+el0.id)});ui.edit.value='Updated element desc';commitDraft();`);await tick();
   ok(await until(()=>{const e=gh.doc().projects[0].elements.find(x=>x.id===el0.id);return e&&e.label===el0.label+' EDIT'&&e.desc==='Updated element desc'&&(e.log||[]).length===origLogLen;},5000),'element edits sync via el.set while keeping activity log intact');
   env.w.eval(`archiveItem('el',${JSON.stringify(P0id)},${JSON.stringify(el0.id)},null,true,'replaced')`);await tick();
   ok(await until(()=>!!gh.doc().projects[0].elements.find(x=>x.id===el0.id).archived), 'element archive reaches GitHub');
   env.w.eval(`openDialog({type:'parch',pid:${JSON.stringify(P0id)}})`);await tick();
   ok(!!env.doc.querySelector(`.dlg [data-act="restore"][data-kind="el"][data-id="${el0.id}"]`),'archived element has Restore button in project archive dialog');
   click(env,`.dlg [data-act="restore"][data-kind="el"][data-id="${el0.id}"]`);await tick();
   ok(await until(()=>!gh.doc().projects[0].elements.find(x=>x.id===el0.id).archived),'element restore reaches GitHub');
   env.w.eval(`closeDialog();`);await tick();

   // 26b. Journal section edit syncs via jsec.set and preserves concurrent remote section on the same day!
   const sec0=j0.sections[0];
   gh.setHook({beforePatch:async()=>{gh.remoteWrite(d=>{const je=d.projects[0].journal.find(x=>x.date===j0.date);je.sections.push({id:'js_remote_same_day',title:'Remote Sibling',content:'Keep me'});});}});
   env.w.eval(`openDrawer({type:'entry',pid:${JSON.stringify(P0id)},id:${JSON.stringify(j0.id)}})`);await tick();
   click(env,'.drawer [data-act="editSec"]');await tick();
   env.w.eval(`ui.edit.title='Edited Section Title';ui.edit.value='Edited Section Body';commitDraft();`);await tick();
   ok(await until(()=>{const je=gh.doc().projects[0].journal.find(x=>x.date===j0.date);const s=je.sections.find(x=>x.id===sec0.id);return s&&s.title==='Edited Section Title'&&s.content==='Edited Section Body'&&je.sections.some(x=>x.id==='js_remote_same_day');},6000),'journal section edit syncs via jsec.set AND preserves concurrent remote section on same day');

   // 26c. Blocked subtask with blockedBy, search match, and auto-clear when leaving blocked
   env.w.eval(`ACT.setStepStatus({dataset:{pid:${JSON.stringify(P0id)},id:${JSON.stringify(t0.id)},sid:${JSON.stringify(s0.id)},v:'blocked'}})`);await tick();
   ok(env.doc.querySelector('.dlg h2')?.textContent.includes('blocked'),'setting step to blocked opens reason dialog');
   env.w.eval(`ui.dialog.reason='WAIT_PRIMER_909';ACT.doFail();`);await tick();
   ok(await until(()=>{const s=gh.doc().projects[0].todos.find(t=>t.id===t0.id).subtasks.find(x=>x.id===s0.id);return s.status==='blocked'&&s.blockedBy==='WAIT_PRIMER_909';},5000),'blocked step with blockedBy syncs to GitHub');
   env.w.eval(`ui.q='WAIT_PRIMER_909';renderNow();`);
   ok(env.w.eval(`todoHit(findT(${JSON.stringify(P0id)},${JSON.stringify(t0.id)}),S.data[${JSON.stringify(P0id)}])`),'search finds blocked subtask by blockedBy reason');
   env.w.eval(`ui.q='';ACT.setStepStatus({dataset:{pid:${JSON.stringify(P0id)},id:${JSON.stringify(t0.id)},sid:${JSON.stringify(s0.id)},v:'in_progress'}})`);await tick();
   ok(await until(()=>{const s=gh.doc().projects[0].todos.find(t=>t.id===t0.id).subtasks.find(x=>x.id===s0.id);return s.status==='in_progress'&&!('blockedBy' in s);},5000),'leaving blocked clears blockedBy on step');

   ok(env.errors.length===0,'no errors in test 26: '+env.errors.slice(0,3).join('\n'));
   env.w.close();
  }
  console.log(`\nTOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail?1:0);
})().catch(e=>{console.error('HARNESS CRASH',e);process.exit(2);});
