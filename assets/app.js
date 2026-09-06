/* HIV localized-estimates viewer — Malawi & Zimbabwe
   Leaflet + georaster-layer-for-leaflet. Driven entirely by data/manifest.json:
   add or remove indicators in the R prep and the UI rebuilds itself. */

const DATA_BASE = "data";

/* ---- IHME-brand sequential palettes (light -> dark) ---- */
const PALETTES = {
  reds:    ["#FFF4F4","#FED3C6","#FF8B66","#F45A38","#E4281B","#A00A00","#560E0B"],
  greens:  ["#F2FBF5","#D4FFDB","#89FFA8","#32CA81","#1E7B53","#005530","#073320"],
  blues:   ["#EFFBFB","#D4FBF8","#86F3F3","#17B9CF","#0F7C95","#064654","#02262E"],
  teal:    ["#EFFBFB","#86F3F3","#32CA81","#1E7B53","#064654"],
  oranges: ["#FFF8F0","#FFE3C2","#FFB86B","#F98D2F","#E06000","#9C3F00","#5A2400"],
  purples: ["#F9F5FF","#E6D9FA","#C7A8F0","#A06CD5","#7A3FB0","#4E1F7A","#2A0F45"],
  gray:    ["#F5F5F5","#D6D6D6","#9EA0A1","#767878","#4A4B4B","#142027"],
  /* diverging (neutral grey at the centre stop; used with manifest `mid`) */
  probDiv:      ["#064654","#0F7C95","#86F3F3","#E9E9E7","#E6A8D7","#A06CD5","#4E1F7A"],   // low prob teal -> high prob purple
  changeDiv:    ["#064654","#17B9CF","#86F3F3","#E9E9E7","#FF8B66","#E4281B","#A00A00"],   // fell teal -> rose red
  reductionDiv: ["#A00A00","#E4281B","#FF8B66","#E9E9E7","#86F3F3","#17B9CF","#064654"]    // worsened red -> reduced teal
};

const BASEMAPS = {
  // NOTE: CARTO (basemaps.cartocdn.com) now watermarks keyless raster tiles with
  // "API KEY REQUIRED" — use Esri's keyless Light Gray Canvas instead.
  light:     { url:"https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
               attr:"Esri, HERE, Garmin, © OpenStreetMap contributors", maxZoom:16 },
  satellite: { url:"https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
               attr:"Esri, Maxar, Earthstar Geographics", maxZoom:18 },
  none:      null
};

/* ---- tiny helpers ---- */
function hexToRgb(h){ const n=parseInt(h.slice(1),16); return [(n>>16)&255,(n>>8)&255,n&255]; }
function rampColor(stops,t){
  const n=stops.length-1, seg=Math.min(n-1,Math.floor(t*n)), ft=t*n-seg;
  const a=hexToRgb(stops[seg]), b=hexToRgb(stops[seg+1]);
  return `rgb(${Math.round(a[0]+(b[0]-a[0])*ft)},${Math.round(a[1]+(b[1]-a[1])*ft)},${Math.round(a[2]+(b[2]-a[2])*ft)})`;
}
function colorFor(v,stops,range,mid){
  if(v==null||isNaN(v)) return null;
  let t;
  if(mid!=null){   // diverging: each arm maps onto half of the ramp, so `mid` always lands on the centre stop
    t = v<mid ? 0.5*Math.max(0,(v-range[0])/(mid-range[0])) : 0.5+0.5*Math.min(1,(v-mid)/(range[1]-mid));
  } else t=(v-range[0])/(range[1]-range[0]);
  t=Math.max(0,Math.min(1,t));
  return rampColor(stops,t);
}
function fmtVal(v,ind){
  if(v==null||isNaN(v)) return "—";
  const s=Number(v).toFixed(ind.decimals==null?1:ind.decimals);
  return ind.unit==="%" ? s+"%" : s+" "+(ind.unit||"");
}
/* admin values are scalars (raster indicators: mean only) or
   [mean, lower, upper] arrays (admin indicators) — pick the wanted measure */
const MEASURE_IDX={mean:0,lower:1,upper:2};
function adminVal(values,lvl,year,sex,code,measure){
  const v=values?.[String(lvl)]?.[String(year)]?.[sex||"both"]?.[String(code)];
  if(v==null) return null;
  return Array.isArray(v) ? v[MEASURE_IDX[measure]??0] : v;
}

/* ---- caches ---- */
const grCache = new Map();   // url -> Promise<georaster>
function loadGeoraster(url){
  if(!grCache.has(url)){
    grCache.set(url, fetch(url)
      .then(r=>{ if(!r.ok) throw new Error(url+" → "+r.status); return r.arrayBuffer(); })
      .then(ab=>parseGeoraster(ab)));
  }
  return grCache.get(url);
}
const jsonCache = new Map();
function loadJSON(url){
  if(!jsonCache.has(url)){
    jsonCache.set(url, fetch(url).then(r=>r.ok?r.json():Promise.reject(r.status)));
  }
  return jsonCache.get(url);
}

/* prefetch PNG overlays into the browser cache so year/measure/country switches are instant */
const prefetched=new Set();
function prefetchPng(url){ if(prefetched.has(url))return; prefetched.add(url); const im=new Image(); im.src=url; }
function prefetchAround(ind,sel){
  if(ind.type==="admin"||!ind.fileTemplate) return;   // no PNGs for admin layers
  const c=(stateA.country&&stateA.country!=="both")?stateA.country:"both";
  const png=(m,y,cc)=>`${DATA_BASE}/png/${ind.id}_${m}_${y}_${cc}.png${pngVer()}`;
  ind.years.forEach(y=>prefetchPng(png(sel.measure,y,c)));                 // year slider / play
  ind.measures.forEach(m=>["both","MWI","ZWE"].forEach(cc=>prefetchPng(png(m,sel.year,cc)))); // measure + country toggles
}

let MANIFEST=null, INDEX={};   // INDEX: id -> indicator
/* PNGs are served with a long cache lifetime (serve.py: 1 day); key their URLs to
   the build recorded in the (never-cached) manifest so a rebuilt set is never
   drawn from a stale browser cache */
function pngVer(){ const v=MANIFEST&&(MANIFEST.pngVersion||(MANIFEST.pngSize||[]).join("x")); return v?"?v="+v:""; }

function buildUrl(ind,sel){
  let p=ind.fileTemplate
    .replace("{measure}",sel.measure)
    .replace("{year}",sel.year);
  if(p.includes("{sex}")) p=p.replace("{sex}",sel.sex||"both");
  return DATA_BASE+"/"+p;
}

/* =========================================================================
   MapView — owns one Leaflet map + its raster layer, admin overlay, legend
   ========================================================================= */
function MapView(mapId, readoutId){
  const map = L.map(mapId,{zoomControl:true, minZoom:4, maxZoom:11, preferCanvas:true});
  let baseLayer=null, rasterLayer=null, adminLayer=null, choroLayer=null;
  let gr=null, curInd=null, curSel=null, renderToken=0;
  const readoutEl=document.getElementById(readoutId);

  function setBasemap(kind){
    if(baseLayer){ map.removeLayer(baseLayer); baseLayer=null; }
    const def=BASEMAPS[kind];
    if(def){ baseLayer=L.tileLayer(def.url,{attribution:def.attr,maxZoom:def.maxZoom}).addTo(map); baseLayer.bringToBack(); }
  }

  const legend=L.control({position:"bottomright"});
  legend.onAdd=function(){ this._d=L.DomUtil.create("div","legend"); return this._d; };
  legend.addTo(map);
  function updateLegend(ind,sel){
    const stops=PALETTES[ind.palette]||PALETTES.gray, r=ind.valueRange;
    const grad=`linear-gradient(to right, ${stops.join(",")})`;
    const ml=(MANIFEST.measureLabels&&MANIFEST.measureLabels[sel.measure])||sel.measure;
    const scale = ind.mid!=null
      ? `<div class="lg-scale"><span>${fmtVal(r[0],ind)}</span><span>${fmtVal(ind.mid,ind)}</span><span>${fmtVal(r[1],ind)}${ind.group==="probability"?"":"+"}</span></div>`
      : `<div class="lg-scale"><span>${fmtVal(r[0],ind)}</span><span>${fmtVal(r[1],ind)}</span></div>`;
    legend._d.innerHTML =
      `<div class="lg-title">${ind.label}</div>`+
      `<div class="lg-bar" style="background:${grad}"></div>`+scale+
      `<div class="lg-scale" style="margin-top:4px"><span>${ml} · ${sel.year}</span></div>`+
      (ind.note?`<div class="lg-scale" style="margin-top:2px"><span>${ind.note}</span></div>`:"")+
      (ind.source?`<div class="lg-scale" style="margin-top:2px"><span>${ind.source}</span></div>`:"");
  }

  function setReadout(v){
    if(v==null||isNaN(v)){ readoutEl.innerHTML='<span class="ro-label">Hover the map</span>'; return; }
    readoutEl.innerHTML=`<span class="ro-label">${curInd.label} · ${curSel.year}</span>`+
      `<span class="ro-val">${fmtVal(v,curInd)}</span>`;
  }
  let lastHover=0;
  map.on("mousemove",e=>{
    if(!gr) return;
    const now=performance.now(); if(now-lastHover<60) return; lastHover=now;
    try{
      const vals=geoblaze.identify(gr,[e.latlng.lng,e.latlng.lat]);
      let v=vals&&vals.length?vals[0]:null;
      if(v!=null&&(isNaN(v)||v<=-9e5||(gr.noDataValue!=null&&v===gr.noDataValue))) v=null;
      setReadout(v);
    }catch(_){ }
  });
  map.on("mouseout",()=>setReadout(null));
  setReadout(null);

  async function render(ind,sel){
    curInd=ind; curSel=sel;
    const token=++renderToken;
    if(ind.type==="admin"){ await renderAdmin(ind,sel,token); return; }
    if(choroLayer){ map.removeLayer(choroLayer); choroLayer=null; }
    // --- display: pre-rendered PNG via imageOverlay (GPU-fast, no per-pixel JS).
    //     The PNGs are baked with Web-Mercator row spacing (prep/make_pngs.R), so
    //     stretching them between their lon/lat corners is exact on this map ---
    const rb=MANIFEST.rasterBounds;                 // [w,s,e,n]
    const bounds=[[rb[1],rb[0]],[rb[3],rb[2]]];
    const c=(stateA.country&&stateA.country!=="both")?stateA.country:"both";  // hide the other country
    const pngUrl=buildUrl(ind,sel).replace("/cog/","/png/").replace(/\.tif$/,"_"+c+".png")+pngVer();
    const layer=L.imageOverlay(pngUrl, bounds,
      {opacity:(sel.opacity==null?1:sel.opacity), interactive:false});
    const prev=rasterLayer;                         // swap: add new, then drop old
    rasterLayer=layer;
    layer.addTo(map);
    if(prev) map.removeLayer(prev);
    if(adminLayer) adminLayer.bringToFront();
    updateLegend(ind,sel);
    // --- hover values: load the COG in the background, don't block display ---
    gr=null;
    loadGeoraster(buildUrl(ind,sel)).then(g=>{ if(token===renderToken) gr=g; }).catch(()=>{});
    setTimeout(()=>prefetchAround(ind,sel), 250);   // warm cache for nearby years/measures/countries
    if(curSel.admin&&curSel.admin!=="none") await setAdmin(curSel.admin,ind,sel);
  }

  /* district choropleth for admin-level indicators (EPP incidence/mortality):
     no raster exists — fill the admin polygons from the values JSON instead */
  async function renderAdmin(ind,sel,token){
    gr=null;                                        // no pixel hover on admin layers
    if(rasterLayer){ map.removeLayer(rasterLayer); rasterLayer=null; }
    const bKey=ind.adminLevel||"adm2";
    let gj=null, values={};
    try{ gj=await loadJSON(DATA_BASE+"/"+MANIFEST.boundaries[bKey]); }
    catch(_){ console.warn("[viz] missing boundaries for",ind.id); return; }
    try{ values=await loadJSON(DATA_BASE+"/"+ind.adminValues); }catch(_){ }
    if(token!==renderToken) return;
    const lvl=bKey.replace("adm",""), sx=sel.sex||"both";
    const stops=PALETTES[ind.palette]||PALETTES.gray;
    const cc=stateA.country, codeProp=MANIFEST.boundaries.codeProp;
    const codeSet=(cc&&cc!=="both"&&ind.countryCodes&&ind.countryCodes[cc])
      ? new Set(ind.countryCodes[cc].map(String)) : null;
    if(choroLayer){ map.removeLayer(choroLayer); choroLayer=null; }
    choroLayer=L.geoJSON(gj,{
      filter:f=>!codeSet||codeSet.has(String(f.properties[codeProp])),
      style:f=>{
        const v=adminVal(values,lvl,sel.year,sx,f.properties[codeProp],sel.measure);
        const col=colorFor(v,stops,ind.valueRange,ind.mid);
        return {color:"#ffffff",weight:0.8,opacity:0.9,fillColor:col||"#d8d8d8",
                fillOpacity:col?(sel.opacity==null?0.9:sel.opacity):0.15};
      },
      onEachFeature:(f,lyr)=>{
        const code=f.properties[codeProp], name=f.properties[MANIFEST.boundaries.nameProp]||code;
        lyr.on("mouseover",()=>{ lyr.setStyle({weight:2.2,color:"#142027"}); lyr.bringToFront();
          setReadout(adminVal(values,lvl,sel.year,sx,code,sel.measure)); });
        lyr.on("mouseout",()=>{ lyr.setStyle({weight:0.8,color:"#ffffff"}); setReadout(null); });
        const raw=values?.[lvl]?.[String(sel.year)]?.[sx]?.[String(code)];
        const mean=Array.isArray(raw)?raw[0]:raw;
        const ui=(Array.isArray(raw)&&raw.length>2)
          ? `<div class="popup-sub">95% UI ${fmtVal(raw[1],ind)} – ${fmtVal(raw[2],ind)}</div>` : "";
        lyr.bindPopup(
          `<div class="popup-name">${name}</div>`+
          `<div class="popup-val">${mean==null?"—":fmtVal(mean,ind)}</div>`+ui+
          `<div class="popup-sub">${ind.label} · ${sel.year}</div>`);
      }
    }).addTo(map);
    if(adminLayer) adminLayer.bringToFront();
    updateLegend(ind,sel);
    if(sel.admin&&sel.admin!=="none") await setAdmin(sel.admin,ind,sel);
  }

  function setOpacity(o){
    if(rasterLayer) rasterLayer.setOpacity(o);
    if(choroLayer) choroLayer.setStyle({fillOpacity:o});
  }

  async function setAdmin(kind,ind,sel){
    if(adminLayer){ map.removeLayer(adminLayer); adminLayer=null; }
    if(kind==="none"||!MANIFEST.boundaries||!MANIFEST.boundaries[kind]) return;
    const b=MANIFEST.boundaries;
    let gj, values={};
    try{ gj=await loadJSON(DATA_BASE+"/"+b[kind]); }catch(_){ return; }
    try{ values=await loadJSON(DATA_BASE+"/"+ind.adminValues); }catch(_){ values={}; }
    const lvl=kind==="adm1"?"1":"2", sx=sel.sex||"both";
    adminLayer=L.geoJSON(gj,{
      style:{color:"#064654",weight:1,fill:true,fillOpacity:0,opacity:0.8},
      onEachFeature:(f,lyr)=>{
        const code=f.properties[b.codeProp], name=f.properties[b.nameProp]||code;
        lyr.on("mouseover",()=>lyr.setStyle({weight:2.5,color:"#17B9CF"}));
        lyr.on("mouseout",()=>lyr.setStyle({weight:1,color:"#064654"}));
        const raw=values?.[lvl]?.[String(sel.year)]?.[sx]?.[String(code)];
        const v=Array.isArray(raw)?raw[0]:raw;
        const ui=(Array.isArray(raw)&&raw.length>2)
          ? `<div class="popup-sub">95% UI ${fmtVal(raw[1],ind)} – ${fmtVal(raw[2],ind)}</div>` : "";
        lyr.bindPopup(
          `<div class="popup-name">${name}</div>`+
          `<div class="popup-val">${v==null?"—":fmtVal(v,ind)}</div>`+ui+
          `<div class="popup-sub">${ind.label} · ${sel.year}</div>`);
      }
    }).addTo(map);
  }

  function fit(bbox){ map.fitBounds([[bbox[1],bbox[0]],[bbox[3],bbox[2]]]); }
  function invalidate(){ setTimeout(()=>map.invalidateSize(),50); }

  return { map, setBasemap, render, setOpacity, setAdmin, fit, invalidate,
           get current(){return curSel;}, get indicator(){return curInd;} };
}

/* =========================================================================
   App wiring
   ========================================================================= */
let viewA=null, viewB=null, compareOn=false, playTimer=null, compareRenderB=null;
const stateA={ indicatorId:null, measure:"mean", sex:"both", year:null, opacity:1, admin:"none", basemap:"light", country:"both" };

/* ---- 256-entry color LUT so the per-pixel paint is an array lookup ---- */
function buildLUT(stops){
  const lut=new Array(256);
  for(let i=0;i<256;i++) lut[i]=rampColor(stops,i/255);
  return lut;
}

/* ---- Douglas-Peucker polygon simplification (for a cheap clip mask) ---- */
function segDistSq(p,a,b){
  let x=a[0],y=a[1],dx=b[0]-x,dy=b[1]-y;
  if(dx||dy){ const t=((p[0]-x)*dx+(p[1]-y)*dy)/(dx*dx+dy*dy);
    if(t>1){x=b[0];y=b[1];} else if(t>0){x+=dx*t;y+=dy*t;} }
  dx=p[0]-x; dy=p[1]-y; return dx*dx+dy*dy;
}
function simplifyRing(pts,tol){
  if(pts.length<=4) return pts;
  const sq=tol*tol, keep=[pts[0]];
  (function dp(s,e){
    let maxD=-1,idx=-1;
    for(let i=s+1;i<e;i++){ const d=segDistSq(pts[i],pts[s],pts[e]); if(d>maxD){maxD=d;idx=i;} }
    if(maxD>sq){ dp(s,idx); keep.push(pts[idx]); dp(idx,e); }
  })(0,pts.length-1);
  keep.push(pts[pts.length-1]);
  return keep;
}
function simplifyFeature(f,tol){
  const g=f.geometry, t=g.type;
  const ringFn=r=>simplifyRing(r,tol);
  let coords;
  if(t==="Polygon") coords=g.coordinates.map(ringFn);
  else if(t==="MultiPolygon") coords=g.coordinates.map(poly=>poly.map(ringFn));
  else return f;
  return {type:"Feature",properties:f.properties,geometry:{type:t,coordinates:coords}};
}

const COUNTRY_BOUNDS={};   // "MWI"|"ZWE"|"both" -> L.latLngBounds
const COUNTRY_GEOM={};     // "MWI"|"ZWE" -> simplified GeoJSON Feature (clip mask)
async function buildCountryBounds(){
  const bb=MANIFEST.bbox;                                  // [w,s,e,n]
  COUNTRY_BOUNDS.both=L.latLngBounds([bb[1],bb[0]],[bb[3],bb[2]]);
  try{
    const gj=await loadJSON(DATA_BASE+"/"+MANIFEST.boundaries.adm0);
    const np=MANIFEST.boundaries.nameProp||"name";
    const nameToCode={malawi:"MWI",zimbabwe:"ZWE"};
    (gj.features||[]).forEach(f=>{
      const code=nameToCode[String(f.properties[np]||"").toLowerCase()];
      if(code){ COUNTRY_BOUNDS[code]=L.geoJSON(f).getBounds();
        COUNTRY_GEOM[code]=simplifyFeature(f,0.02); }   // ~2km tol -> few hundred pts, fast clip
    });
  }catch(e){ console.warn("[viz] buildCountryBounds failed:", e); }
}
// the polygon the raster is clipped to (null = show both countries, no clip)
function countryMask(){ return stateA.country==="both" ? null : (COUNTRY_GEOM[stateA.country]||null); }
function fitCountry(code){
  const target=COUNTRY_BOUNDS[code]||COUNTRY_BOUNDS.both; if(!target) return;
  const single = code!=="both" && !!COUNTRY_BOUNDS[code];
  [viewA,viewB].forEach(v=>{
    if(!v) return;
    const m=v.map;
    // zoom that fits the whole country in the panel
    let z=m.getBoundsZoom(target,false,L.point(14,14));
    if(single){
      // ...and the zoom at which the country fully fills the panel.
      const zfill=m.getBoundsZoom(target,true);
      // only zoom in (max +1) when the shape is a poor fit and full-fit leaves
      // big margins (tall/narrow Malawi). A well-matched country (Zimbabwe)
      // has zfill≈z, so it stays at its plain full-fit framing.
      z=Math.min(z + Math.max(0, Math.min(1, zfill - z - 1)), m.getMaxZoom());
    }
    m.setView(target.getCenter(), z, {animate:false});   // single render, not per-frame
  });
}
// re-render both panels (raster layers must be rebuilt to apply a new mask)
function applyCountry(code){
  stateA.country=code; fitCountry(code); renderA();
  if(compareOn && compareRenderB) compareRenderB();
}

function $(id){ return document.getElementById(id); }

function indicatorGroups(){
  const order=["outcome","cascade","probability","derived","covariate"];
  const labels={outcome:"HIV outcomes",cascade:"Treatment cascade",probability:"Probability (share of posterior draws)",
                derived:"Derived measures",covariate:"Covariates"};
  const groups={};
  MANIFEST.indicators.forEach(i=>{ (groups[i.group]=groups[i.group]||[]).push(i); });
  return order.filter(g=>groups[g]).map(g=>({key:g,label:labels[g]||g,items:groups[g]}));
}

function buildIndicatorList(){
  const wrap=$("indicator-list"); wrap.innerHTML="";
  indicatorGroups().forEach(grp=>{
    const h=document.createElement("div"); h.className="group-head"; h.textContent=grp.label; wrap.appendChild(h);
    grp.items.forEach(ind=>{
      const stops=PALETTES[ind.palette]||PALETTES.gray;
      const b=document.createElement("button");
      b.className="ind-btn"; b.textContent=ind.label; b.dataset.id=ind.id;
      b.style.setProperty("--swatch",stops[Math.floor(stops.length*0.7)]);
      b.setAttribute("role","radio");
      b.onclick=()=>selectIndicator(ind.id);
      wrap.appendChild(b);
    });
  });
}

function buildSegmented(containerId, items, current, onPick){
  const c=$(containerId); c.innerHTML="";
  items.forEach(it=>{
    const b=document.createElement("button");
    b.className="seg-btn"+(it.value===current?" active":"");
    b.textContent=it.label; b.dataset.value=it.value; b.setAttribute("role","radio");
    b.onclick=()=>{ [...c.children].forEach(x=>x.classList.remove("active")); b.classList.add("active"); onPick(it.value); };
    c.appendChild(b);
  });
}

function refreshMeasureSex(ind){
  const mc=$("measure-ctl");
  if(ind.hasUncertainty){
    mc.hidden=false;
    const ml=MANIFEST.measureLabels||{};
    buildSegmented("measure-seg",
      ind.measures.map(m=>({value:m,label:ml[m]||m})), stateA.measure,
      v=>{ stateA.measure=v; renderA(); });
  } else { mc.hidden=true; stateA.measure="mean"; }

  const sc=$("sex-ctl");
  if(ind.sexes&&ind.sexes.length){
    sc.hidden=false;
    if(!ind.sexes.includes(stateA.sex)) stateA.sex=ind.sexes[0];
    buildSegmented("sex-seg",
      ind.sexes.map(s=>({value:s,label:s.charAt(0).toUpperCase()+s.slice(1)})), stateA.sex,
      v=>{ stateA.sex=v; renderA(); });
  } else { sc.hidden=true; stateA.sex="both"; }
}

function selectIndicator(id){
  stateA.indicatorId=id;
  [...$("indicator-list").querySelectorAll(".ind-btn")].forEach(b=>b.classList.toggle("active",b.dataset.id===id));
  const ind=INDEX[id];
  if(!ind.measures.includes(stateA.measure)) stateA.measure="mean";
  if(!ind.years.includes(stateA.year)) stateA.year=ind.years[ind.years.length-1];
  refreshMeasureSex(ind);
  syncYearSlider(ind);
  renderA();
}

function syncYearSlider(ind){
  const s=$("year-slider");
  s.min=0; s.max=ind.years.length-1;
  let idx=ind.years.indexOf(stateA.year); if(idx<0){ idx=ind.years.length-1; stateA.year=ind.years[idx]; }
  s.value=idx; $("year-readout").textContent=stateA.year;
}

function renderA(){
  const ind=INDEX[stateA.indicatorId];
  $("year-readout").textContent=stateA.year;
  viewA.render(ind,{...stateA});
}

/* ---- compare panel (map B) ---- */
function buildCompareControls(){
  const host=$("compare-controls-B"); host.innerHTML="";
  const stateB={...stateA};
  const indSel=document.createElement("select");
  indicatorGroups().forEach(grp=>{
    const og=document.createElement("optgroup"); og.label=grp.label;
    grp.items.forEach(i=>{ const o=document.createElement("option"); o.value=i.id; o.textContent=i.label; if(i.id===stateB.indicatorId)o.selected=true; og.appendChild(o); });
    indSel.appendChild(og);
  });
  const measSel=document.createElement("select");
  const yearSel=document.createElement("select");
  function fillMeas(ind){ measSel.innerHTML=""; const ml=MANIFEST.measureLabels||{};
    ind.measures.forEach(m=>{const o=document.createElement("option");o.value=m;o.textContent=ml[m]||m;if(m===stateB.measure)o.selected=true;measSel.appendChild(o);});
    measSel.disabled=!ind.hasUncertainty; }
  function fillYears(ind){ yearSel.innerHTML=""; ind.years.forEach(y=>{const o=document.createElement("option");o.value=y;o.textContent=y;if(y===stateB.year)o.selected=true;yearSel.appendChild(o);}); }
  function renderB(){ const ind=INDEX[stateB.indicatorId];
    if(!ind.measures.includes(stateB.measure))stateB.measure="mean";
    if(!ind.years.includes(stateB.year))stateB.year=ind.years[ind.years.length-1];
    viewB.render(ind,{...stateB}); }
  indSel.onchange=()=>{ stateB.indicatorId=indSel.value; const ind=INDEX[stateB.indicatorId]; fillMeas(ind); fillYears(ind); renderB(); };
  measSel.onchange=()=>{ stateB.measure=measSel.value; renderB(); };
  yearSel.onchange=()=>{ stateB.year=parseInt(yearSel.value,10); renderB(); };
  fillMeas(INDEX[stateB.indicatorId]); fillYears(INDEX[stateB.indicatorId]);
  host.appendChild(indSel); host.appendChild(measSel); host.appendChild(yearSel);
  compareRenderB=renderB;   // expose so applyCountry() can re-mask panel B
  renderB();
}

function syncViews(a,b){
  let lock=false;
  function relay(src,dst){ src.map.on("move",()=>{ if(lock)return; lock=true; dst.map.setView(src.map.getCenter(),src.map.getZoom(),{animate:false}); lock=false; }); }
  relay(a,b); relay(b,a);
}

function toggleCompare(){
  compareOn=!compareOn;
  const btn=$("compare-toggle"); btn.setAttribute("aria-pressed",compareOn?"true":"false");
  $("wrap-B").hidden=!compareOn;
  if(compareOn){
    if(!viewB){
      viewB=MapView("map-B","readout-B");
      viewB.setBasemap(stateA.basemap);
      viewB.fit(MANIFEST.bbox);
      syncViews(viewA,viewB);
    }
    viewB.map.setView(viewA.map.getCenter(),viewA.map.getZoom(),{animate:false});
    buildCompareControls();
  }
  viewA.invalidate(); if(viewB) viewB.invalidate();
}

/* ---- year play ---- */
function togglePlay(){
  const ind=INDEX[stateA.indicatorId];
  if(playTimer){ clearInterval(playTimer); playTimer=null; $("play-btn").textContent="▶"; return; }
  $("play-btn").textContent="❚❚";
  playTimer=setInterval(()=>{
    let idx=ind.years.indexOf(stateA.year); idx=(idx+1)%ind.years.length;
    stateA.year=ind.years[idx]; $("year-slider").value=idx; renderA();
  },1100);
}

/* ---- init ---- */
async function init(){
  try{ MANIFEST=await loadJSON(DATA_BASE+"/manifest.json"); }
  catch(e){ $("loading").textContent="Could not load data/manifest.json — run the R prep first."; return; }
  MANIFEST.indicators.forEach(i=>INDEX[i.id]=i);

  $("app-title").textContent=MANIFEST.project?MANIFEST.project.split("—")[0].trim():"HIV localized estimates";
  if(MANIFEST.subtitle) $("app-subtitle").textContent=
     (MANIFEST.countries?MANIFEST.countries.map(c=>c.name).join(" & "):"")+" · 5 × 5 km & district";
  if(MANIFEST.generated) $("generated-note").textContent="Estimates generated "+MANIFEST.generated+". Modelled with IHME model-based geostatistics."+(MANIFEST.pngVersion?" Map build "+MANIFEST.pngVersion+".":"");

  viewA=MapView("map-A","readout-A");
  viewA.setBasemap(stateA.basemap);
  viewA.fit(MANIFEST.bbox);

  await buildCountryBounds();

  buildIndicatorList();

  // wire shared controls
  $("year-slider").addEventListener("input",e=>{
    const ind=INDEX[stateA.indicatorId]; stateA.year=ind.years[parseInt(e.target.value,10)];
    $("year-readout").textContent=stateA.year; renderA();
  });
  $("opacity-slider").addEventListener("input",e=>{
    stateA.opacity=parseInt(e.target.value,10)/100; $("opacity-readout").textContent=e.target.value+"%";
    viewA.setOpacity(stateA.opacity);
  });
  document.querySelectorAll("#admin-seg .seg-btn").forEach(b=>b.onclick=()=>{
    document.querySelectorAll("#admin-seg .seg-btn").forEach(x=>x.classList.remove("active")); b.classList.add("active");
    stateA.admin=b.dataset.admin; viewA.setAdmin(stateA.admin,INDEX[stateA.indicatorId],{...stateA});
  });
  document.querySelectorAll("#basemap-seg .seg-btn").forEach(b=>b.onclick=()=>{
    document.querySelectorAll("#basemap-seg .seg-btn").forEach(x=>x.classList.remove("active")); b.classList.add("active");
    stateA.basemap=b.dataset.base; viewA.setBasemap(stateA.basemap); if(viewB)viewB.setBasemap(stateA.basemap);
  });
  document.querySelectorAll("#country-seg .seg-btn").forEach(b=>b.onclick=()=>{
    document.querySelectorAll("#country-seg .seg-btn").forEach(x=>x.classList.remove("active")); b.classList.add("active");
    applyCountry(b.dataset.country);
  });
  $("play-btn").onclick=togglePlay;
  $("compare-toggle").onclick=toggleCompare;

  // default selection: first outcome (HIV prevalence), latest year
  const first=(indicatorGroups()[0].items[0]);
  stateA.year=first.years[first.years.length-1];
  selectIndicator(first.id);

  $("loading").classList.add("hidden");
}
init();
