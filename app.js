/* Suivi/PANEL 2.0 — interface locale et moteur Python embarqué. */
"use strict";

const APP_VERSION = "2.0.0";
const PYODIDE_URL = "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/";
const KEY = "suivi_coach_v1";
const BACKUP_KEY = "suivi_coach_backups_v2";
const TEXT_FIELDS = new Set(["seance", "notes"]);
const CHAMPS = [
  "poids","pas","calories","sommeil_h","proteines","glucides","lipides",
  "cardio","seance","seance_min","energie","faim","tour_taille",
  "tour_poitrine","tour_bras","tour_cuisse","bodyfat","fc_repos","notes"
];
const CORE_FIELDS = ["poids","calories","proteines","pas","sommeil_h","seance"];
const COPY_FIELDS = ["pas","calories","sommeil_h","proteines","glucides","lipides","cardio"];
const RULES = {
  poids:[25,300], pas:[0,100000], calories:[0,10000], sommeil_h:[0,24],
  proteines:[0,500], glucides:[0,1200], lipides:[0,500], cardio:[0,600],
  seance_min:[0,600], energie:[1,5], faim:[1,5], tour_taille:[30,250],
  tour_poitrine:[30,250], tour_bras:[10,100], tour_cuisse:[20,150],
  bodyfat:[2,60], fc_repos:[25,220]
};
const SETTING_IDS = [
  "phase","cible_pct","poids_cible","tour_taille_cible","fenetre",
  "calories_cible","proteines_cible","pas_cible","sommeil_cible",
  "sexe","age","taille_cm","bodyfat_pct","seance_min_defaut"
];
const DEFAULT_SETTINGS = {
  phase:"bulk", cible_pct:0.25, fenetre:28, sexe:"H", taille_cm:178,
  age:27, bodyfat_pct:0, seance_min_defaut:75,
  calories_cible:null, proteines_cible:null, pas_cible:12000,
  sommeil_cible:8, poids_cible:null, tour_taille_cible:null
};

let DB = freshDB();
let pyodide = null, pyLoading = null, ANA = null;
let jour = localISO();
let currentView = "saisie";
let editingSessionIndex = null;
let swRegistration = null;
const $ = id => document.getElementById(id);

function freshDB(){
  return {entries:{}, seances:[], settings:{...DEFAULT_SETTINGS}, meta:{version:2,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),lastExport:null}};
}
function localISO(d=new Date()){
  return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
}
function dateObj(iso){ return new Date(iso+"T12:00:00"); }
function addDays(iso,n){ const d=dateObj(iso); d.setDate(d.getDate()+n); return localISO(d); }
function isoWeek(iso){
  const d=dateObj(iso); d.setHours(0,0,0,0); d.setDate(d.getDate()+3-((d.getDay()+6)%7));
  const w1=new Date(d.getFullYear(),0,4); return 1+Math.round(((d-w1)/86400000-3+((w1.getDay()+6)%7))/7);
}
function parseNum(v){ if(v===""||v===null||v===undefined) return null; const n=Number(String(v).replace(",",".")); return Number.isFinite(n)?n:null; }
function nul(v){ return v===null||v===undefined||Number.isNaN(v); }
function f(v,n=1){ return nul(v)?"—":Number(v).toFixed(n); }
function sgn(v,n=2){ return nul(v)?"—":(v>=0?"+":"")+Number(v).toFixed(n); }
function esc(s){ return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c])); }
function fmtDate(iso,opts={day:"2-digit",month:"2-digit",year:"numeric"}){ return dateObj(iso).toLocaleDateString("fr-FR",opts); }
function avg(xs){ const v=xs.filter(Number.isFinite); return v.length?v.reduce((a,b)=>a+b,0)/v.length:null; }
function clamp(v,a,b){ return Math.min(b,Math.max(a,v)); }

/* ---------------- Stockage, migration, sauvegardes ---------------- */
function normalizeDB(raw){
  const d = raw && typeof raw==="object" ? raw : {};
  const out = freshDB();
  out.entries = d.entries && typeof d.entries==="object" && !Array.isArray(d.entries) ? d.entries : {};
  out.seances = Array.isArray(d.seances) ? d.seances : [];
  out.settings = {...DEFAULT_SETTINGS,...(d.settings||{})};
  out.meta = {...out.meta,...(d.meta||{}),version:2};
  if(!Number.isFinite(Number(out.settings.fenetre))) out.settings.fenetre=28;
  if(!Number.isFinite(Number(out.settings.cible_pct))) out.settings.cible_pct=0.25;
  return out;
}
function load(){
  try{ const raw=localStorage.getItem(KEY); if(raw) DB=normalizeDB(JSON.parse(raw)); }
  catch(e){ console.error("Lecture locale",e); toast("Données locales illisibles", "alarm"); }
}
function persistRaw(){
  DB.meta.updatedAt=new Date().toISOString();
  try{ localStorage.setItem(KEY,JSON.stringify(DB)); return true; }
  catch(e){ console.error("Écriture locale",e); toast("Stockage plein — exporte maintenant", "alarm"); return false; }
}
function save({backup=true}={}){
  if(persistRaw() && backup) createBackup("Auto",false);
  ANA=null; statsUI(); updateWeekSummary();
}
function getBackups(){
  try{ const x=JSON.parse(localStorage.getItem(BACKUP_KEY)||"[]"); return Array.isArray(x)?x:[]; }
  catch(_){ return []; }
}
function createBackup(label="Manuel",force=true){
  const backups=getBackups(); const today=localISO();
  if(!force && backups[0] && backups[0].day===today) return;
  const payload=JSON.stringify(DB);
  if(payload.length>1200000) return; // évite de saturer localStorage avec des copies géantes
  backups.unshift({id:Date.now(),day:today,at:new Date().toISOString(),label,data:payload});
  try{ localStorage.setItem(BACKUP_KEY,JSON.stringify(backups.slice(0,5))); }
  catch(e){ console.warn("Sauvegarde locale impossible",e); }
}
function restoreBackup(id){
  const b=getBackups().find(x=>x.id===id); if(!b) return;
  if(!confirm(`Restaurer le point du ${new Date(b.at).toLocaleString("fr-FR")} ? Les données actuelles seront sauvegardées avant.`)) return;
  createBackup("Avant restauration",true);
  try{ DB=normalizeDB(JSON.parse(b.data)); persistRaw(); ANA=null; refreshAll(); toast("Point de restauration chargé"); }
  catch(e){ toast("Sauvegarde illisible","alarm"); }
}
function statsUI(){
  const data=JSON.stringify(DB);
  $("s-jours").textContent=Object.keys(DB.entries).length;
  $("s-seances").textContent=DB.seances.length;
  $("s-taille").textContent=(data.length/1024).toFixed(data.length<10240?1:0)+" Ko";
  $("s-export").textContent=DB.meta.lastExport?fmtDate(DB.meta.lastExport.slice(0,10),{day:"2-digit",month:"2-digit"}):"jamais";
}

/* ---------------- Saisie quotidienne ---------------- */
function chargeJour(){
  $("d-jour").value=jour;
  $("jour-lbl").textContent=dateObj(jour).toLocaleDateString("fr-FR",{weekday:"short",day:"2-digit",month:"2-digit"}).toUpperCase();
  const e=DB.entries[jour]||{};
  CHAMPS.forEach(c=>{
    const el=$("f-"+c); if(!el) return;
    el.value=e[c]!==undefined&&e[c]!==null?e[c]:"";
    el.parentElement.classList.toggle("set",e[c]!==undefined&&e[c]!==null&&e[c]!=="");
    el.parentElement.classList.remove("invalid");
  });
  updateDayState(); updateWeekSummary();
}
function updateDayState(){
  const e=DB.entries[jour]||{};
  const n=CORE_FIELDS.filter(k=>e[k]!==undefined&&e[k]!==null&&e[k]!=="").length;
  const pct=Math.round(n/CORE_FIELDS.length*100);
  $("completion-bar").querySelector("span").style.width=pct+"%";
  $("completion-bar").classList.toggle("warn",pct>0&&pct<100);
  $("completion-lbl").textContent=pct+"%";
  $("led-jour").className="led "+(pct===100?"led-nominal":pct?"led-warn":"led-off");
}
function ecrit(c,v){
  const el=$("f-"+c); const parent=el?.parentElement;
  if(TEXT_FIELDS.has(c)){
    const val=String(v||"").trim(); const e=DB.entries[jour]||(DB.entries[jour]={});
    if(val) e[c]=val; else delete e[c];
    if(!Object.keys(e).length) delete DB.entries[jour];
    parent?.classList.toggle("set",Boolean(val)); save(); updateDayState(); return;
  }
  if(v===""||v===null){
    const e=DB.entries[jour]; if(e){ delete e[c]; if(!Object.keys(e).length) delete DB.entries[jour]; }
    parent?.classList.remove("set","invalid"); save(); updateDayState(); return;
  }
  const n=parseNum(v), rule=RULES[c];
  const invalid=n===null||(rule&&(n<rule[0]||n>rule[1]));
  parent?.classList.toggle("invalid",invalid);
  if(invalid) return;
  const e=DB.entries[jour]||(DB.entries[jour]={}); e[c]=n;
  parent?.classList.add("set"); save(); updateDayState();
}
function decale(n){ jour=addDays(jour,n); chargeJour(); }
function copyPrevious(){
  const src=DB.entries[addDays(jour,-1)]||{}; const copied={};
  let n=0; COPY_FIELDS.forEach(k=>{ if(src[k]!==undefined){copied[k]=src[k];n++;} });
  if(!n){ toast("Aucune donnée à copier","warn"); return; }
  const dst=DB.entries[jour]||(DB.entries[jour]={}); Object.assign(dst,copied);
  save(); chargeJour(); toast(`${n} champs copiés depuis J−1`);
}
function markRest(){
  const e=DB.entries[jour]||(DB.entries[jour]={}); e.seance="Repos"; e.seance_min=0;
  save(); chargeJour(); toast("Jour de repos enregistré");
}
function weekEntries(end=jour){
  const out=[]; for(let i=6;i>=0;i--){ const d=addDays(end,-i); out.push({date:d,entry:DB.entries[d]||{}}); } return out;
}
function metricHTML(label,value,unit,target=null,digits=0){
  return `<div class="metric"><div class="label">${esc(label)}</div><div class="value">${nul(value)?"—":f(value,digits)}${unit?` <span class="ic">${esc(unit)}</span>`:""}</div>${Number.isFinite(target)?`<div class="ic">cible ${f(target,digits)} ${esc(unit)}</div>`:""}</div>`;
}
function updateWeekSummary(){
  const box=$("week-summary"); if(!box) return;
  const days=weekEntries(); const vals=k=>days.map(x=>x.entry[k]).filter(v=>v!==null&&v!==undefined&&v!==""&&Number.isFinite(Number(v))).map(Number);
  const st=DB.settings;
  $("week-range").textContent=`${fmtDate(days[0].date,{day:"2-digit",month:"2-digit"})}–${fmtDate(days[6].date,{day:"2-digit",month:"2-digit"})}`;
  const complete=days.filter(x=>CORE_FIELDS.every(k=>x.entry[k]!==undefined)).length;
  const weighed=vals("poids");
  box.innerHTML=`<div class="metric-grid">
    ${metricHTML("Poids moyen",avg(weighed),"kg",null,2)}
    ${metricHTML("Calories",avg(vals("calories")),"kcal",parseNum(st.calories_cible),0)}
    ${metricHTML("Protéines",avg(vals("proteines")),"g",parseNum(st.proteines_cible),0)}
    ${metricHTML("Pas",avg(vals("pas")),"",parseNum(st.pas_cible),0)}
    ${metricHTML("Sommeil",avg(vals("sommeil_h")),"h",parseNum(st.sommeil_cible),2)}
    ${metricHTML("Énergie",avg(vals("energie")),"/5",null,1)}
  </div><div class="row" style="margin-top:12px"><div class="progress grow"><span style="width:${complete/7*100}%"></span></div><span class="ic num">${complete}/7 jours complets</span></div>`;
}

/* ---------------- Moteur Python ---------------- */
async function moteur(){
  if(pyodide) return pyodide; if(pyLoading) return pyLoading;
  pyLoading=(async()=>{
    if(!window.loadPyodide){
      await new Promise((resolve,reject)=>{
        const s=document.createElement("script"); s.src=PYODIDE_URL+"pyodide.js"; s.onload=resolve;
        s.onerror=()=>reject(new Error("Pyodide n'a pas pu être téléchargé. Une connexion est nécessaire au premier lancement.")); document.head.appendChild(s);
      });
    }
    const py=await loadPyodide({indexURL:PYODIDE_URL});
    if(!window.ENGINE) throw new Error("engine.js est absent ou invalide.");
    for(const name of window.ENGINE.modules){
      const src=window.ENGINE.src[name]; if(typeof src!=="string"||!src.length) throw new Error(`Module moteur manquant : ${name}`);
      py.FS.writeFile(name+".py",src);
    }
    py.runPython("import sys; sys.path.insert(0,'')"); pyodide=py; return py;
  })().catch(e=>{pyLoading=null;throw e;});
  return pyLoading;
}
async function analyse(force=false){
  if(ANA&&!force) return ANA;
  const py=await moteur();
  const payload=JSON.stringify({...DB,fenetre:Number(DB.settings.fenetre||28),cible_pct:Number(DB.settings.cible_pct||0)});
  py.globals.set("_payload",payload);
  const out=py.runPython("import bridge; bridge.analyser(_payload)");
  ANA=JSON.parse(out); return ANA;
}

/* ---------------- Graphiques ---------------- */
function jauge(t,v){
  const W=340,H=104,PAD=18,y=52, vals=[t.bas,t.haut,v.cible,0].filter(Number.isFinite);
  let lo=Math.min(...vals),hi=Math.max(...vals); const marge=Math.max((hi-lo)*.28,.12); lo-=marge;hi+=marge;
  const X=u=>PAD+(u-lo)/(hi-lo||1)*(W-2*PAD); const nominal=v.etat==="nominal"; const col=nominal?"var(--nominal)":"var(--alarm)";
  const ticks=[]; for(let i=0;i<=4;i++){const u=lo+i*(hi-lo)/4;ticks.push(`<line x1="${X(u)}" y1="${y+16}" x2="${X(u)}" y2="${y+21}" stroke="var(--rule-2)"/><text x="${X(u)}" y="${y+34}" fill="var(--dimmer)" font-size="9" font-family="var(--mono)" text-anchor="middle">${sgn(u,2)}</text>`);}
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Bande de tolérance de la vitesse mesurée et consigne">
    <line x1="${PAD}" y1="${y+16}" x2="${W-PAD}" y2="${y+16}" stroke="var(--rule)"/>${ticks.join("")}
    ${lo<0&&hi>0?`<line x1="${X(0)}" y1="${y-22}" x2="${X(0)}" y2="${y+16}" stroke="var(--rule-2)" stroke-dasharray="2 3"/>`:""}
    <rect x="${X(t.bas)}" y="${y-13}" width="${Math.max(X(t.haut)-X(t.bas),2)}" height="26" fill="${col}" opacity=".17" rx="2"/>
    <line x1="${X(t.bas)}" y1="${y-13}" x2="${X(t.bas)}" y2="${y+13}" stroke="${col}"/><line x1="${X(t.haut)}" y1="${y-13}" x2="${X(t.haut)}" y2="${y+13}" stroke="${col}"/>
    <circle cx="${X(t.pente_sem)}" cy="${y}" r="4.5" fill="var(--measure)"/><text x="${X(t.pente_sem)}" y="${y-19}" fill="var(--measure)" font-size="10" font-family="var(--mono)" text-anchor="middle">${sgn(t.pente_sem,3)}</text>
    <line x1="${X(v.cible)}" y1="${y-24}" x2="${X(v.cible)}" y2="${y+13}" stroke="var(--setpoint)" stroke-width="2"/><path d="M${X(v.cible)-5},${y-24} L${X(v.cible)+5},${y-24} L${X(v.cible)},${y-17} Z" fill="var(--setpoint)"/><text x="${X(v.cible)}" y="${y-29}" fill="var(--setpoint)" font-size="9" font-family="var(--cond)" text-anchor="middle">CONSIGNE</text>
  </svg>`;
}
function courbe(p,t){
  const W=340,H=155,L=36,R=10,T=12,B=22,ds=p.dates.map(x=>dateObj(x).getTime()),all=p.brut.concat(p.lisse);
  let lo=Math.min(...all),hi=Math.max(...all);const m=(hi-lo)*.15||.5;lo-=m;hi+=m;const x0=ds[0],x1=ds.at(-1);
  const X=v=>L+(v-x0)/(x1-x0||1)*(W-L-R),Y=v=>T+(hi-v)/(hi-lo||1)*(H-T-B),pts=a=>a.map((v,i)=>`${X(ds[i]).toFixed(1)},${Y(v).toFixed(1)}`).join(" ");
  const gy=[];for(let i=0;i<=3;i++){const v=lo+(hi-lo)*i/3;gy.push(`<line x1="${L}" y1="${Y(v)}" x2="${W-R}" y2="${Y(v)}" stroke="var(--panel-3)"/><text x="${L-5}" y="${Y(v)+3}" fill="var(--dimmer)" font-size="9" font-family="var(--mono)" text-anchor="end">${v.toFixed(1)}</text>`);}
  const fit=t.fit,fx0=X(dateObj(fit.x0).getTime()),fx1=X(dateObj(fit.x1).getTime());
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Poids brut, moyenne sept jours et tendance">${gy.join("")}<polyline points="${pts(p.brut)}" fill="none" stroke="var(--dimmer)" opacity=".55"/>${p.brut.map((v,i)=>`<circle cx="${X(ds[i])}" cy="${Y(v)}" r="1.7" fill="var(--dimmer)"/>`).join("")}<polyline points="${pts(p.lisse)}" fill="none" stroke="var(--measure)" stroke-width="2"/><line x1="${fx0}" y1="${Y(fit.y0)}" x2="${fx1}" y2="${Y(fit.y1)}" stroke="var(--setpoint)" stroke-width="1.5" stroke-dasharray="4 3"/></svg><div class="chips"><span class="chip">● pesées</span><span class="chip"><strong style="color:var(--measure)">—</strong> moyenne 7j</span><span class="chip"><strong style="color:var(--setpoint)">--</strong> tendance</span></div>`;
}
function sparkline(dates,values,color="var(--measure)"){
  if(!values||values.length<2) return ""; const W=300,H=70,P=6,ds=dates.map(x=>dateObj(x).getTime());let lo=Math.min(...values),hi=Math.max(...values);const m=(hi-lo)*.15||.5;lo-=m;hi+=m;
  const X=v=>P+(v-ds[0])/(ds.at(-1)-ds[0]||1)*(W-2*P),Y=v=>P+(hi-v)/(hi-lo||1)*(H-2*P);
  return `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true"><polyline points="${values.map((v,i)=>`${X(ds[i])},${Y(v)}`).join(" ")}" fill="none" stroke="${color}" stroke-width="2"/>${values.map((v,i)=>`<circle cx="${X(ds[i])}" cy="${Y(v)}" r="2" fill="${color}"/>`).join("")}</svg>`;
}
function barres(c){
  const parts=[["bmr","Métabolisme","#4C5B6E"],["tef","Digestion","#7D6A55"],["pas","Pas","#39C5CF"],["seance","Séance","#D29922"],["cardio","Cardio","#A371F7"]],tot=parts.reduce((s,[k])=>s+(c[k]||0),0)||1;let x=0;
  const seg=parts.map(([k,l,col])=>{const w=(c[k]||0)/tot*340,r=`<rect x="${x}" y="0" width="${w}" height="20" fill="${col}"/>`;x+=w;return r;}).join("");
  return `<svg viewBox="0 0 340 20" style="border-radius:2px">${seg}</svg><div class="chips" style="margin-top:8px">${parts.filter(([k])=>(c[k]||0)>1).map(([k,l,col])=>`<span class="chip"><b style="color:${col}">■</b> ${l} <strong>${Math.round(c[k])}</strong></span>`).join("")}</div>`;
}

/* ---------------- Vue Analyse ---------------- */
async function vueAnalyse(){
  const el=$("v-analyse"); el.innerHTML=`<div class="center"><span class="spin"></span><div style="margin-top:12px">Démarrage du moteur Python…</div><div class="ic" style="margin-top:6px">Le premier lancement nécessite une connexion.</div></div>`;
  let a; try{a=await analyse();}catch(e){el.innerHTML=`<div class="note alarm"><b>Moteur indisponible.</b><br>${esc(e.message||e)}</div>`;return;}
  if(a.erreur){el.innerHTML=`<div class="center">${esc(a.erreur)}</div>`;return;}
  const t=a.tendance,v=a.verdict,nominal=v.etat==="nominal",mot=nominal?"Tenir":v.code==="trop_rapide"?"Ralentir":"Accélérer";
  let h=`<div class="layout two"><div><div class="panel"><div class="panel-h"><span class="led led-${nominal?"nominal":"alarm"}"></span><span class="panel-t">Verdict — ${esc(a.phase_label||"objectif")}</span></div><div class="gauge"><div class="gauge-top"><span class="verdict-w ${nominal?"v-nominal":"v-alarm"}">${mot}</span><span class="unit">${sgn(t.pct_sem,2)} %/sem</span></div>${jauge(t,v)}<div class="gauge-msg">${esc(v.message)}${v.semaines_requises!==null&&v.semaines_requises!==undefined?`<br><br>Environ <b>${v.semaines_requises} semaine(s)</b> supplémentaires sont nécessaires pour resserrer l'intervalle.`:""}</div></div></div>`;
  if(a.alerte_eau) h+=`<div class="note"><b>Variation récente de ${sgn(a.alerte_eau.delta)} kg.</b> Cela correspondrait à ${Math.round(a.alerte_eau.kcal)} kcal de bilan, donc probablement à de l'eau, du glycogène ou du contenu digestif plutôt qu'à du tissu.</div>`;
  if(a.qualite?.alertes?.length) h+=`<div class="note alarm"><b>Qualité des données.</b><br>${a.qualite.alertes.map(esc).join("<br>")}</div>`;
  h+=`<div class="panel"><div class="panel-h"><span class="panel-t">Poids</span><span class="hdr-r">${t.n} pesées / ${a.fenetre} j</span></div><div class="panel-b"><div class="row" style="align-items:baseline;margin-bottom:12px"><span class="big">${f(t.actuel,2)}</span><span class="unit">kg · moyenne 7j</span></div>${courbe(a.poids,t)}<div class="kv" style="margin-top:12px"><span class="k">Pente</span><span class="v">${sgn(t.pente_sem,3)} kg/sem <span class="ic">[${sgn(t.bas,3)} ; ${sgn(t.haut,3)}]</span></span></div><div class="kv"><span class="k">Bruit résiduel σ</span><span class="v">${f(t.sigma,2)} kg</span></div><div class="kv"><span class="k">R²</span><span class="v">${f(t.r2,3)}</span></div>`;
  if(a.projection){h+=`<div class="note info"><b>Projection vers ${f(a.projection.cible,1)} kg :</b> ${a.projection.fiable?`${f(a.projection.semaines,1)} semaines, autour du ${fmtDate(a.projection.date)}.`:`${esc(a.projection.message)}`}</div>`;}
  if(a.outliers?.length) h+=`<div class="note"><b>${a.outliers.length} pesée(s) atypique(s)</b> détectée(s), non supprimée(s) : ${a.outliers.map(x=>`${fmtDate(x.date,{day:"2-digit",month:"2-digit"})} (${sgn(x.residu,2)} kg)`).join(", ")}.</div>`;
  h+=`</div></div>`;
  if(a.mensurations&&Object.keys(a.mensurations).length){
    h+=`<div class="panel"><div class="panel-h"><span class="panel-t">Mensurations</span></div><div class="panel-b"><div class="metric-grid">`;
    for(const [key,m] of Object.entries(a.mensurations)){const cible=key==="tour_taille"?parseNum(DB.settings.tour_taille_cible):null;h+=`<div class="metric"><div class="label">${esc(m.label)}</div><div class="value">${f(m.actuel,1)} <span class="ic">${esc(m.unite)}</span></div><div class="ic">${m.n>=3?`${sgn(m.pente_sem,2)} ${esc(m.unite)}/sem · n=${m.n}`:`${m.n} mesure(s)`}${Number.isFinite(cible)?` · cible ${f(cible,1)}`:""}</div>${sparkline(m.dates,m.valeurs)}</div>`;}
    h+=`</div>`;
    if(a.composition){h+=`<div class="kv" style="margin-top:10px"><span class="k">Masse maigre estimée</span><span class="v">${f(a.composition.masse_maigre,1)} kg</span></div><div class="kv"><span class="k">Masse grasse estimée</span><span class="v">${f(a.composition.masse_grasse,1)} kg</span></div><div class="kv"><span class="k">FFMI estimé</span><span class="v">${f(a.composition.ffmi,1)}</span></div>${!nul(a.composition.ratio_taille_hauteur)?`<div class="kv"><span class="k">Tour de taille / taille</span><span class="v">${f(a.composition.ratio_taille_hauteur,3)}</span></div>`:""}<div class="ic" style="margin-top:8px">Ces valeurs sont dérivées du pourcentage de masse grasse ${a.composition.source==="mesure"?"saisi dans les mensurations":"du profil"}.</div>`;}
    h+=`</div></div>`;
  }
  h+=`</div><aside class="sticky-side">`;
  if(a.resume){h+=`<div class="panel"><div class="panel-h"><span class="panel-t">Résumé 7 jours</span></div><div class="panel-b"><div class="metric-grid">${metricHTML("Calories",a.resume.calories?.moyenne,"kcal",parseNum(DB.settings.calories_cible),0)}${metricHTML("Protéines",a.resume.proteines?.moyenne,"g",parseNum(DB.settings.proteines_cible),0)}${metricHTML("Pas",a.resume.pas?.moyenne,"",parseNum(DB.settings.pas_cible),0)}${metricHTML("Sommeil",a.resume.sommeil_h?.moyenne,"h",parseNum(DB.settings.sommeil_cible),2)}${metricHTML("Énergie",a.resume.energie?.moyenne,"/5",null,1)}${metricHTML("Faim",a.resume.faim?.moyenne,"/5",null,1)}</div></div></div>`;}
  if(a.tdee){const d=a.tdee;h+=`<div class="panel"><div class="panel-h"><span class="panel-t">Dépense</span></div><div class="panel-b"><div class="row" style="align-items:baseline"><span class="big">${Math.round(d.tdee)}</span><span class="unit">kcal/j</span></div><div class="ic" style="margin:4px 0 12px">IC 95 % : ${Math.round(d.bas)}–${Math.round(d.haut)} · ±${Math.round(d.demi_ic)} kcal</div>${a.composantes?barres(a.composantes):""}<div class="kv" style="margin-top:12px"><span class="k">Apport moyen</span><span class="v">${Math.round(d.apport_moyen)} kcal/j</span></div><div class="kv"><span class="k">Balance</span><span class="v">${sgn(d.apport_moyen-d.tdee,0)} kcal/j</span></div>`;
    if(a.calib){h+=`<div class="kv"><span class="k">Calibration k</span><span class="v ${a.calib.plausible?"":"neg"}">${f(a.calib.k,3)}</span></div>${!a.calib.plausible?`<div class="note alarm">${esc(a.calib.message)}</div>`:""}`;}
    if(a.cibles?.length){h+=`<table style="margin-top:12px"><thead><tr><th>Vitesse</th><th>kg/sem</th><th>Apport</th></tr></thead><tbody>${a.cibles.map(c=>`<tr><td class="name">${sgn(c.pct,2)} %/sem</td><td>${sgn(c.kg_sem,2)}</td><td><b>${Math.round(c.kcal)}</b></td></tr>`).join("")}</tbody></table>`;}
    h+=`</div></div>`;}
  if(a.qualite){h+=`<div class="panel"><div class="panel-h"><span class="panel-t">Couverture ${a.fenetre} j</span></div><div class="panel-b">${Object.entries(a.qualite.couverture||{}).map(([k,x])=>`<div class="kv"><span class="k">${esc(x.label)}</span><span class="v">${x.n}/${x.total} · ${Math.round(x.pct)}%</span></div>`).join("")}</div></div>`;}
  h+=`</aside></div>`; el.innerHTML=h;
}

/* ---------------- Séances détaillées ---------------- */
function formatSets(sets){ return (sets||[]).map(s=>`${Number(s.charge)}x${Number(s.reps)}`).join(", "); }
function parseSets(text){
  const tokens=String(text||"").split(/[,;\n]+/).map(x=>x.trim()).filter(Boolean),out=[];
  for(const tok of tokens){const m=tok.replace(/×|\*/g,"x").match(/^([+-]?\d+(?:[.,]\d+)?)\s*x\s*(\d+)$/i);if(!m) throw new Error(`Série invalide : « ${tok} »`);out.push({charge:Number(m[1].replace(",",".")),reps:Number(m[2])});}
  return out;
}
function addExercise(ex={}){
  const wrap=document.createElement("div");wrap.className="exercise";
  wrap.innerHTML=`<div class="exercise-h"><span class="drag">EX</span><div class="field grow"><label>Exercice</label><input class="ex-name" value="${esc(ex.nom||"")}" placeholder="Développé incliné"></div><button type="button" class="small danger ex-remove">✕</button></div><div class="exercise-b"><div class="grid"><div class="field"><label>Muscle</label><input class="ex-muscle" value="${esc(ex.muscle||"")}" placeholder="Pectoraux"></div><div class="field"><label>Séries</label><input class="ex-sets" value="${esc(formatSets(ex.sets||[]))}" placeholder="80x8, 80x8"></div></div><div class="field" style="margin-top:8px"><label>Note technique</label><input class="ex-notes" value="${esc((ex.notes||[]).join(" · "))}" placeholder="Optionnel"></div></div>`;
  wrap.querySelector(".ex-remove").onclick=()=>wrap.remove(); $("exercise-list").appendChild(wrap);
}
function openSession(index=null){
  editingSessionIndex=index; const s=index===null?null:DB.seances[index];
  $("session-mode").textContent=s?"modifier":"nouvelle"; $("ss-date").value=s?.date||jour; $("ss-name").value=s?.seance||((DB.entries[jour]||{}).seance||"");
  $("ss-week").value=s?.semaine||isoWeek(s?.date||jour); $("ss-duration").value=s?.duree_min??(DB.entries[s?.date||jour]||{}).seance_min??DB.settings.seance_min_defaut??75; $("ss-excluded").checked=Boolean(s?.exclu);
  $("exercise-list").innerHTML=""; (s?.exercices||[{}]).forEach(addExercise); $("b-delete-session").classList.toggle("hide",index===null); $("session-dialog").showModal();
}
function collectSession(){
  const date=$("ss-date").value,name=$("ss-name").value.trim(),week=parseInt($("ss-week").value,10),duration=parseNum($("ss-duration").value);
  if(!date||!name||!Number.isInteger(week)) throw new Error("Date, séance et semaine sont obligatoires.");
  const exercices=[]; for(const node of $("exercise-list").querySelectorAll(".exercise")){
    const nom=node.querySelector(".ex-name").value.trim(),muscle=node.querySelector(".ex-muscle").value.trim(),notes=node.querySelector(".ex-notes").value.trim(),sets=parseSets(node.querySelector(".ex-sets").value);
    if(!nom&&!sets.length) continue; if(!nom||!sets.length) throw new Error("Chaque exercice doit avoir un nom et au moins une série.");
    exercices.push({nom,muscle:muscle||null,sets,notes:notes?[notes]:[]});
  }
  if(!exercices.length) throw new Error("Ajoute au moins un exercice.");
  return {date,seance:name,semaine:week,duree_min:duration,exclu:$("ss-excluded").checked,exercices};
}
function saveSession(){
  let s; try{s=collectSession();}catch(e){toast(e.message,"alarm");return;}
  let idx=editingSessionIndex;
  if(idx===null){const duplicate=DB.seances.findIndex(x=>x.date===s.date&&x.seance===s.seance);if(duplicate>=0){if(!confirm("Une séance identique existe ce jour. La remplacer ?"))return;idx=duplicate;}}
  if(idx===null) DB.seances.push(s); else DB.seances[idx]=s;
  DB.seances.sort((a,b)=>a.date.localeCompare(b.date)||a.seance.localeCompare(b.seance));
  const e=DB.entries[s.date]||(DB.entries[s.date]={});e.seance=s.seance;if(Number.isFinite(s.duree_min))e.seance_min=s.duree_min;
  save(); $("session-dialog").close(); if(s.date===jour)chargeJour(); toast("Séance enregistrée"); if(currentView==="perfs")vuePerfs();
}
function deleteSession(){
  if(editingSessionIndex===null||!confirm("Supprimer cette séance détaillée ?"))return;
  DB.seances.splice(editingSessionIndex,1);save();$("session-dialog").close();toast("Séance supprimée","warn");if(currentView==="perfs")vuePerfs();
}
function copySimilarSession(){
  const name=$("ss-name").value.trim(),date=$("ss-date").value;if(!name){toast("Renseigne d'abord le nom de séance","warn");return;}
  const src=[...DB.seances].filter(s=>s.seance===name&&s.date<date).sort((a,b)=>b.date.localeCompare(a.date))[0];if(!src){toast("Aucune séance antérieure similaire","warn");return;}
  $("exercise-list").innerHTML="";src.exercices.forEach(ex=>addExercise(JSON.parse(JSON.stringify(ex))));toast(`Séance du ${fmtDate(src.date)} chargée`);
}
function sessionPanel(){
  const recent=DB.seances.map((s,i)=>({...s,_i:i})).sort((a,b)=>b.date.localeCompare(a.date)).slice(0,8);
  return `<div class="panel"><div class="panel-h"><span class="panel-t">Journal d'entraînement</span><span class="hdr-r">${DB.seances.length} séances</span></div><div class="panel-b"><button class="primary wide" id="b-new-session">+ Ajouter une séance</button>${recent.length?`<div style="margin-top:10px">${recent.map(s=>`<button class="wide ghost edit-session" data-index="${s._i}" style="display:flex;text-align:left;align-items:center;margin-top:5px"><span class="grow">${esc(s.seance)} <span class="ic">· ${fmtDate(s.date)} · ${s.exercices?.length||0} ex.</span></span><span>Modifier</span></button>`).join("")}</div>`:`<div class="center" style="padding:24px 10px">Aucune séance détaillée.</div>`}</div></div>`;
}
function bindSessionPanel(){
  $("b-new-session")?.addEventListener("click",()=>openSession(null)); document.querySelectorAll(".edit-session").forEach(b=>b.onclick=()=>openSession(Number(b.dataset.index)));
}

/* ---------------- Vue Performances ---------------- */
async function vuePerfs(){
  const el=$("v-perfs");el.innerHTML=`<div class="layout two"><div><div class="center"><span class="spin"></span><div style="margin-top:12px">Analyse des séances…</div></div></div><aside>${sessionPanel()}</aside></div>`;bindSessionPanel();
  let a;try{a=await analyse();}catch(e){el.innerHTML=`<div class="layout two"><div class="note alarm">${esc(e.message||e)}</div><aside>${sessionPanel()}</aside></div>`;bindSessionPanel();return;}
  let h=`<div class="layout two"><div>`;
  if(!a.tendances?.length) h+=`<div class="panel"><div class="center">Pas encore assez de séries exploitables. Ajoute au moins trois occurrences d'un même exercice dans une même séance.</div></div>`;
  if(a.indice_force&&Object.keys(a.indice_force).length){const ks=Object.keys(a.indice_force).sort((x,y)=>Number(x)-Number(y)),vs=ks.map(k=>a.indice_force[k]),lo=Math.min(...vs)-1,hi=Math.max(...vs)+1,W=340,H=95,L=30,R=10,T=10,B=18,X=i=>L+i/(ks.length-1||1)*(W-L-R),Y=v=>T+(hi-v)/(hi-lo||1)*(H-T-B);
    h+=`<div class="panel"><div class="panel-h"><span class="panel-t">Indice de force</span><span class="hdr-r">base 100 · S${ks[0]}</span></div><div class="panel-b"><div class="row" style="align-items:baseline;margin-bottom:10px"><span class="big">${f(vs.at(-1),1)}</span><span class="unit">${sgn(vs.at(-1)-100,1)} %</span></div><svg viewBox="0 0 ${W} ${H}"><polyline points="${vs.map((v,i)=>`${X(i)},${Y(v)}`).join(" ")}" fill="none" stroke="var(--nominal)" stroke-width="2"/>${vs.map((v,i)=>`<circle cx="${X(i)}" cy="${Y(v)}" r="3" fill="var(--nominal)"/><text x="${X(i)}" y="${H-4}" fill="var(--dimmer)" font-size="9" font-family="var(--mono)" text-anchor="middle">S${ks[i]}</text>`).join("")}</svg><p class="ic">Chaque série est normalisée par sa propre base. Les séries avec rupture de référence sont exclues.</p></div></div>`;}
  if(a.records?.length){h+=`<div class="panel"><div class="panel-h"><span class="panel-t">Records e1RM</span><span class="hdr-r">indice comparatif</span></div><div class="panel-b" style="padding:6px 8px"><table><thead><tr><th>Exercice</th><th>Record</th><th>Date</th><th>Actuel</th></tr></thead><tbody>${a.records.slice(0,20).map(r=>`<tr><td class="name">${esc(r.exercice)}<br><span class="ic">${esc(r.seance)}</span></td><td>${f(r.record,1)}</td><td>${fmtDate(r.date,{day:"2-digit",month:"2-digit"})}</td><td class="${r.au_record?"pos":"neu"}">${r.au_record?"PR":f(r.actuel,1)}</td></tr>`).join("")}</tbody></table></div></div>`;}
  if(a.ruptures?.length){h+=`<div class="panel"><div class="panel-h"><span class="led led-warn"></span><span class="panel-t">Ruptures de référence</span><span class="hdr-r">${a.ruptures.length}</span></div><div class="panel-b">${a.ruptures.map(r=>`<div style="padding:7px 0;border-bottom:1px solid var(--panel-3)"><div>${esc(r.exercice)} <span class="ic">· ${esc(r.seance)} · S${r.semaine}</span></div><div class="num warn">${f(r.avant)} → ${f(r.apres)} kg (−${Math.round(r.baisse)} %)</div>${r.notes?.length?`<div class="ic">« ${esc(r.notes[0])} »</div>`:""}</div>`).join("")}<div class="note">Ces chutes sont traitées comme des changements de référence, pas comme une perte automatique de force.</div></div></div>`;}
  if(a.tendances?.length){h+=`<div class="panel"><div class="panel-h"><span class="panel-t">Tendances</span><span class="hdr-r">${a.tendances.length} séries</span></div><div class="panel-b" style="padding:6px 8px"><table><thead><tr><th>Exercice</th><th>n</th><th>Δ%</th><th>%/sem</th></tr></thead><tbody>${a.tendances.map(t=>`<tr><td class="name">${esc(t.exercice)}<br><span class="ic">${esc(t.seance)}${t.fiabilite==="indicative"?" · e1RM indicatif":""}</span></td><td>${t.n}</td><td>${sgn(t.delta_pct,1)}</td><td class="${t.pct_sem>.5?"pos":t.pct_sem<0?"neg":"neu"}">${sgn(t.pct_sem,2)}</td></tr>`).join("")}</tbody></table></div></div>`;}
  h+=`</div><aside class="sticky-side">${sessionPanel()}`;
  if(a.volume_muscle&&Object.keys(a.volume_muscle).length){const rows=Object.entries(a.volume_muscle).sort((a,b)=>b[1].dernier-a[1].dernier);h+=`<div class="panel"><div class="panel-h"><span class="panel-t">Volume dernière semaine</span></div><div class="panel-b">${rows.map(([m,x])=>`<div class="kv"><span class="k">${esc(m)}</span><span class="v">${x.dernier} séries <span class="ic">${x.delta===null?"":sgn(x.delta,0)}</span></span></div>`).join("")}</div></div>`;}
  if(a.correlation){const c=a.correlation;h+=`<div class="panel"><div class="panel-h"><span class="led led-${c.verdict==="significatif"?"nominal":"off"}"></span><span class="panel-t">Force vs masse</span></div><div class="panel-b"><div class="kv"><span class="k">Semaines</span><span class="v">${c.n}</span></div><div class="kv"><span class="k">r observé</span><span class="v">${sgn(c.r,3)}</span></div><div class="note ${c.verdict==="significatif"?"info":""}" style="white-space:pre-wrap">${esc(c.diagnostic)}</div></div></div>`;}
  h+=`</aside></div>`;el.innerHTML=h;bindSessionPanel();
}

/* ---------------- Import, export, CSV ---------------- */
function downloadBlob(blob,name){const u=URL.createObjectURL(blob),a=document.createElement("a");a.href=u;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),1000);}
function exporter(){
  DB.meta.lastExport=new Date().toISOString();persistRaw();statsUI();
  downloadBlob(new Blob([JSON.stringify(DB,null,2)],{type:"application/json"}),`suivi_coach_${localISO()}.json`);toast("Export JSON créé");
}
function validateImport(d){if(!d||typeof d!=="object")throw new Error("Le fichier ne contient pas un objet JSON.");if(d.entries!==undefined&&(typeof d.entries!=="object"||Array.isArray(d.entries)))throw new Error("Le champ entries est invalide.");if(d.seances!==undefined&&!Array.isArray(d.seances))throw new Error("Le champ seances est invalide.");return normalizeDB(d);}
function mergeDB(base,inc){
  const out=normalizeDB(base);Object.assign(out.entries,inc.entries);
  const map=new Map(out.seances.map(s=>[`${s.date}|${s.seance}`,s]));inc.seances.forEach(s=>map.set(`${s.date}|${s.seance}`,s));out.seances=[...map.values()].sort((a,b)=>a.date.localeCompare(b.date));out.settings={...inc.settings,...out.settings};return out;
}
function importer(file){
  if(file.size>10*1024*1024){toast("Fichier trop volumineux","alarm");return;}
  const r=new FileReader();r.onload=()=>{try{const incoming=validateImport(JSON.parse(r.result));createBackup("Avant import",true);const merge=confirm("OK : fusionner avec les données actuelles.\nAnnuler : remplacer complètement les données.");if(!merge&&!confirm("Confirmer le remplacement complet ?"))return;DB=merge?mergeDB(DB,incoming):incoming;persistRaw();ANA=null;refreshAll();toast(`${Object.keys(incoming.entries).length} journées importées`);}catch(e){toast(e.message||"JSON illisible","alarm");}};r.readAsText(file);
}
function csvCell(v){const s=v===null||v===undefined?"":String(v);return /[";\n]/.test(s)?`"${s.replace(/"/g,'""')}"`:s;}
function exportDaysCSV(){const cols=["date",...CHAMPS];const lines=[cols.join(";")];Object.keys(DB.entries).sort().forEach(d=>lines.push([d,...CHAMPS.map(k=>DB.entries[d][k])].map(csvCell).join(";")));downloadBlob(new Blob(["\ufeff"+lines.join("\n")],{type:"text/csv;charset=utf-8"}),`suivi_journees_${localISO()}.csv`);}
function exportPerfsCSV(){const cols=["date","semaine","seance","exercice","muscle","set","charge","reps","note","exclu"],lines=[cols.join(";")];DB.seances.forEach(s=>(s.exercices||[]).forEach(ex=>(ex.sets||[]).forEach((st,i)=>lines.push([s.date,s.semaine,s.seance,ex.nom,ex.muscle,i+1,st.charge,st.reps,(ex.notes||[]).join(" | "),s.exclu?1:0].map(csvCell).join(";")))));downloadBlob(new Blob(["\ufeff"+lines.join("\n")],{type:"text/csv;charset=utf-8"}),`suivi_seances_${localISO()}.csv`);}
async function shareJSON(){
  const file=new File([JSON.stringify(DB,null,2)],`suivi_coach_${localISO()}.json`,{type:"application/json"});
  try{if(navigator.canShare?.({files:[file]})){await navigator.share({title:"Sauvegarde Suivi",files:[file]});DB.meta.lastExport=new Date().toISOString();persistRaw();statsUI();}else exporter();}catch(e){if(e.name!=="AbortError")toast("Partage impossible","alarm");}
}

/* ---------------- Réglages ---------------- */
function loadSettingsUI(){
  SETTING_IDS.forEach(k=>{const el=$("s-"+k);if(el)el.value=DB.settings[k]??"";});
  $("engine-version").textContent=window.ENGINE?.sha?.bridge?.slice(0,8)||"—";renderBackups();refreshStorage();
}
function writeSetting(k,v){
  if(["phase","sexe"].includes(k)) DB.settings[k]=v;
  else{const n=parseNum(v);DB.settings[k]=n===null?null:n;}
  if(k==="phase"){
    const cur=Number(DB.settings.cible_pct||0);if(v==="cut"&&cur>=0)DB.settings.cible_pct=-.5;if(v==="bulk"&&cur<=0)DB.settings.cible_pct=.25;if(v==="maintenance")DB.settings.cible_pct=0;$("s-cible_pct").value=DB.settings.cible_pct;
  }
  save();
}
async function refreshStorage(){
  if(!navigator.storage)return;try{const e=await navigator.storage.estimate();$("storage-used").textContent=`${(e.usage/1024/1024).toFixed(1)} / ${(e.quota/1024/1024).toFixed(0)} Mo`;const p=await navigator.storage.persisted?.();$("storage-persist").textContent=p===true?"accordée":p===false?"non garantie":"—";}catch(_){ }
}
async function requestPersistence(){try{const ok=await navigator.storage.persist?.();toast(ok?"Persistance accordée":"Persistance non accordée",ok?undefined:"warn");refreshStorage();}catch(_){toast("API de persistance indisponible","warn");}}
function renderBackups(){
  const box=$("backup-list");if(!box)return;const bs=getBackups();box.innerHTML=bs.length?bs.map(b=>`<button class="wide ghost restore-backup" data-id="${b.id}" style="display:flex;text-align:left;margin-top:5px"><span class="grow">${esc(b.label)} <span class="ic">· ${new Date(b.at).toLocaleString("fr-FR")}</span></span><span>Restaurer</span></button>`).join(""):`<div class="ic">Aucun point disponible.</div>`;box.querySelectorAll(".restore-backup").forEach(x=>x.onclick=()=>restoreBackup(Number(x.dataset.id)));
}
function resetAll(){if(prompt("Tape EFFACER pour supprimer toutes les données.")!=="EFFACER")return;createBackup("Avant effacement",true);DB=freshDB();persistRaw();ANA=null;refreshAll();toast("Données effacées","warn");}

/* ---------------- Navigation et PWA ---------------- */
const VUES={saisie:null,analyse:vueAnalyse,perfs:vuePerfs,reglages:()=>{loadSettingsUI();}};
function nav(v,{fromHash=false}={}){
  if(!VUES.hasOwnProperty(v))v="saisie";currentView=v;
  Object.keys(VUES).forEach(k=>{$("v-"+k).classList.toggle("hide",k!==v);$("n-"+k).setAttribute("aria-selected",k===v);});
  if(VUES[v])VUES[v]();updateHeader();if(!fromHash&&location.hash!=="#"+v)history.replaceState(null,"","#"+v);window.scrollTo({top:0,behavior:"auto"});
}
function updateHeader(){const net=navigator.onLine?"":" · HORS LIGNE";$("hdr-stat").textContent=(currentView==="saisie"?jour:currentView.toUpperCase())+net;}
function toast(message,type){const t=document.createElement("div");t.className="toast"+(type?" "+type:"");t.textContent=message;document.body.appendChild(t);$("live").textContent=message;setTimeout(()=>t.remove(),2800);}
function refreshAll(){statsUI();chargeJour();loadSettingsUI();if(currentView==="analyse")vueAnalyse();if(currentView==="perfs")vuePerfs();}
async function registerSW(){
  if(!("serviceWorker" in navigator))return;try{swRegistration=await navigator.serviceWorker.register("sw.js");
    if(swRegistration.waiting)$("update-banner").classList.remove("hide");
    swRegistration.addEventListener("updatefound",()=>{const w=swRegistration.installing;w?.addEventListener("statechange",()=>{if(w.state==="installed"&&navigator.serviceWorker.controller)$("update-banner").classList.remove("hide");});});
    navigator.serviceWorker.addEventListener("controllerchange",()=>location.reload());
  }catch(e){console.warn("Service worker",e);}
}

/* ---------------- Initialisation ---------------- */
load();statsUI();chargeJour();loadSettingsUI();
CHAMPS.forEach(c=>{const el=$("f-"+c);if(!el)return;el.addEventListener(c==="seance"?"change":"input",e=>ecrit(c,e.target.value));});
SETTING_IDS.forEach(k=>{const el=$("s-"+k);if(el)el.addEventListener("change",e=>writeSetting(k,e.target.value));});
$("d-jour").addEventListener("change",e=>{jour=e.target.value||localISO();chargeJour();updateHeader();});
$("b-prev").onclick=()=>decale(-1);$("b-next").onclick=()=>decale(1);$("b-today").onclick=()=>{jour=localISO();chargeJour();updateHeader();};$("b-copy").onclick=copyPrevious;$("b-rest").onclick=markRest;$("b-session").onclick=()=>openSession(null);
$("b-export").onclick=exporter;$("b-import").onclick=()=>$("f-file").click();$("f-file").onchange=e=>{if(e.target.files[0])importer(e.target.files[0]);e.target.value="";};
$("b-add-exercise").onclick=()=>addExercise({});$("b-save-session").onclick=saveSession;$("b-delete-session").onclick=deleteSession;$("b-copy-session").onclick=copySimilarSession;
$("b-persist").onclick=requestPersistence;$("b-share").onclick=shareJSON;$("b-csv-days").onclick=exportDaysCSV;$("b-csv-perfs").onclick=exportPerfsCSV;$("b-reset").onclick=resetAll;
$("b-update").onclick=()=>swRegistration?.waiting?.postMessage({type:"SKIP_WAITING"});
Object.keys(VUES).forEach(k=>$("n-"+k).onclick=()=>nav(k));window.addEventListener("hashchange",()=>nav(location.hash.slice(1),{fromHash:true}));window.addEventListener("online",updateHeader);window.addEventListener("offline",updateHeader);
nav(location.hash.slice(1)||"saisie",{fromHash:true});registerSW();
