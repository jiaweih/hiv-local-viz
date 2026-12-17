/* The Uneven Retreat — scroll-driven story on top of the HIV explorer bundle.
   Data contract (built by prep/prep_story.R):
     data/story/story_data.json   national / adm1 / adm2 series + survey grid
     data/story/story_geo.json    simplified adm0/1/2, neighbours, lakes
     data/manifest.json           colour ranges (kept identical to the explorer)
     data/png/<id>_<measure>_<year>_both.png   pre-coloured 5 km surfaces
                                               (Web-Mercator row spacing; corners = rasterBounds)
   A standalone build may inline everything as window.STORY_DATA
   = {data, geo, manifest, png:{key: dataURI}}. */

(async function () {
"use strict";

const DATA_BASE = "data";
const $ = (s, root) => (root || document).querySelector(s);
const $$ = (s, root) => [...(root || document).querySelectorAll(s)];
const fmtInt = d3.format(",.0f");
const REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const COUNTRY = {
  MWI: { name: "Malawi",   color: "#0F8FA8", adm0: 157 },
  ZWE: { name: "Zimbabwe", color: "#E06000", adm0: 256 }
};
const OBS = {
  survey: { label: "Household survey clusters", color: "#0F8FA8" },
  anc:    { label: "Antenatal clinic sites",    color: "#E06000" },
  lit:    { label: "Published studies",         color: "#7A3FB0" }
};
/* sequential ramps — identical to assets/app.js and prep/make_pngs.R */
const PALETTES = {
  reds:    ["#FFF4F4","#FED3C6","#FF8B66","#F45A38","#E4281B","#A00A00","#560E0B"],
  greens:  ["#F2FBF5","#D4FFDB","#89FFA8","#32CA81","#1E7B53","#005530","#073320"],
  blues:   ["#EFFBFB","#D4FBF8","#86F3F3","#17B9CF","#0F7C95","#064654","#02262E"],
  oranges: ["#FFF8F0","#FFE3C2","#FFB86B","#F98D2F","#E06000","#9C3F00","#5A2400"],
  purples: ["#F9F5FF","#E6D9FA","#C7A8F0","#A06CD5","#7A3FB0","#4E1F7A","#2A0F45"]
};
const LAYERS = {
  prev: { id: "hiv_prev", kind: "raster", palette: "reds",    decimals: 1, unit: "%",
          label: "HIV prevalence, adults 15–49", short: "HIV prevalence" },
  art:  { id: "art_cov",  kind: "raster", palette: "greens",  decimals: 1, unit: "%",
          label: "ART coverage among people living with HIV" },
  /* since the December 2026 bundle: suppressed among people ON TREATMENT (story_data.definitions.vlsAmong),
     no longer among all people living with HIV */
  vls:  { id: "vls",      kind: "raster", palette: "blues",   decimals: 1, unit: "%",
          label: "Viral suppression among people on treatment", short: "Suppression on treatment" },
  mort: { id: "hiv_mort", kind: "admin",  palette: "purples", decimals: 0, unit: "",
          label: "HIV deaths per 100,000 adults 15–49" },
  inc:  { id: "hiv_inc",  kind: "admin",  palette: "oranges", decimals: 2, unit: "",
          label: "New HIV infections per 100 adults 15–49", range: [0, 0.35],
          rangeNote: "Scale fixed for 2025; darker than 0.35 is shown at the top colour" },
  obs:  { kind: "obs", label: "Observations behind the prevalence model" },
  /* derived district layers, computed in the browser from the series above */
  prevchange: { kind: "derived", diverging: true, decimals: 1, unit: " pts", range: [-20, 2], mid: 0,
                label: "Change in HIV prevalence, 2000 → 2025 (percentage points)",
                negStops: ["#E9E9E7", "#86F3F3", "#17B9CF", "#0F7C95", "#064654"],
                posStops: ["#E9E9E7", "#FF8B66", "#E4281B", "#A00A00"],
                note: "Teal = fell · red = rose · grey = no change" },
  /* EPP-only ratios (prep_prob_layers.R): incidence or mortality over EPP prevalence,
     draw-wise with 95% UI, so numerator and denominator share one model and one
     GBD anchor. `pipr` (P(IPR < 3), % of draws) rides along for the tooltip. */
  ipr:  { id: "ipr", kind: "admin", diverging: true, decimals: 1, unit: "", range: [1, 5], mid: 3, openLow: true,
          label: "New infections per 100 people living with HIV",
          negStops: ["#E9E9E7", "#86F3F3", "#17B9CF", "#0F7C95", "#064654"],
          posStops: ["#E9E9E7", "#FFB86B", "#E06000", "#9C3F00"], rangeNote: "open-ended",
          note: "UNAIDS epidemic-transition benchmark: below 3 (teal) · above 3 (orange)" },
  mpr:  { id: "mpr", kind: "admin", palette: "purples", decimals: 1, unit: "", range: [0, 1.5], rangeNote: "open-ended",
          label: "HIV deaths per 100 people living with HIV",
          note: "Mortality rate ÷ prevalence, EPP draws: a survival lens" },
  /* epidemic-control threshold (Galvani et al.): share of EPP posterior draws in which
     the district's incidence is below 1 new infection per 1,000 adults per year */
  pinc1: { id: "p_inc_lt1", kind: "admin", diverging: true, closed: true, decimals: 0, unit: "%", range: [0, 100], mid: 50,
           label: "Probability that new infections are below 1 per 1,000 adults",
           negStops: ["#E9E9E7", "#FFB86B", "#E06000", "#9C3F00"],
           posStops: ["#E9E9E7", "#86F3F3", "#17B9CF", "#0F7C95", "#064654"],
           note: "Share of posterior draws below the epidemic-control threshold: teal = likely below · orange = likely above" }
};
const MEASURE_IDX = { mean: 0, lower: 1, upper: 2 };
/* the mean is never labelled on the map (review of 2026-12-12: no "central estimate" in the figure);
   only the lower- and upper-bound maps name what they show */
const MEASURE_LABEL = { mean: "estimate", lower: "lower bound of 95% UI", upper: "upper bound of 95% UI" };

/* ------------------------------------------------------------------ helpers */
function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function rampColor(stops, t) {
  const n = stops.length - 1, seg = Math.min(n - 1, Math.floor(t * n)), ft = t * n - seg;
  const a = hexToRgb(stops[seg]), b = hexToRgb(stops[seg + 1]);
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * ft)},${Math.round(a[1] + (b[1] - a[1]) * ft)},${Math.round(a[2] + (b[2] - a[2]) * ft)})`;
}
function colorFor(v, stops, range) {
  if (v == null || isNaN(v)) return null;
  const t = Math.max(0, Math.min(1, (v - range[0]) / (range[1] - range[0])));
  return rampColor(stops, t);
}
/* two hues around a neutral midpoint (each arm its own ramp, grey at the centre) */
function divergingColor(v, L) {
  if (v == null || isNaN(v)) return null;
  if (v < L.mid) return rampColor(L.negStops, Math.min(1, (L.mid - v) / (L.mid - L.range[0])));
  return rampColor(L.posStops, Math.min(1, (v - L.mid) / (L.range[1] - L.mid)));
}
function layerColor(v, L) {
  return L.diverging ? divergingColor(v, L) : colorFor(v, PALETTES[L.palette], L.range);
}
/* Round half away from zero on the decimal value as stored: 3.15 -> "3.2", 0.275 -> "0.28".
   Number.prototype.toFixed rounds the binary value instead and prints 3.15 as "3.1", which put
   "Rumphi 3.1" beside "Dedza 3.2" for 3.15 and 3.16. */
function fx(v, d) {
  const p = 10 ** d, sgn = v < 0 ? -1 : 1;
  return (sgn * Math.round(Math.abs(v) * p + 1e-9) / p).toFixed(d);
}
function fmtVal(v, layer) {
  if (v == null || isNaN(v)) return "no estimate";
  const L = LAYERS[layer];
  const s = L.decimals === 0 ? fmtInt(v) : fx(Number(v), L.decimals);
  return s.replace(/^-/, "−") + (L.unit || "");   // typographic minus (the change layer goes negative)
}
/* tooltip footer: a layer's label without the age qualifier. Kept whole otherwise: cutting at
   the first comma turned "per 100,000 adults" into "per 100". */
const tipLabel = L => L.short || L.label;
const lerp = (a, b, t) => a + (b - a) * t;
function fetchJSON(u) { return fetch(u).then(r => { if (!r.ok) throw new Error(u + " → " + r.status); return r.json(); }); }

/* d3 wants clockwise exterior rings; shapefile/GEOS output can be either.
   Reverse any ring that would otherwise cover most of the sphere. */
function rewindRing(ring, isHole) {
  const area = d3.geoArea({ type: "Polygon", coordinates: [ring] });
  const big = area > 2 * Math.PI;
  return (isHole ? !big : big) ? ring.slice().reverse() : ring;
}
function rewind(geom) {
  if (!geom) return geom;
  if (geom.type === "Polygon") geom.coordinates = geom.coordinates.map((r, i) => rewindRing(r, i > 0));
  else if (geom.type === "MultiPolygon") geom.coordinates = geom.coordinates.map(p => p.map((r, i) => rewindRing(r, i > 0)));
  else if (geom.type === "GeometryCollection") geom.geometries = geom.geometries.map(rewind).filter(g => /Polygon/.test(g.type));
  return geom;
}
function lonlatBounds(features) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const eat = c => { if (c[0] < b[0]) b[0] = c[0]; if (c[1] < b[1]) b[1] = c[1]; if (c[0] > b[2]) b[2] = c[0]; if (c[1] > b[3]) b[3] = c[1]; };
  const walk = a => {
    if (!Array.isArray(a) || !a.length) return;
    if (typeof a[0] === "number") eat(a); else a.forEach(walk);
  };
  const walkGeom = g => {
    if (!g) return;
    if (g.type === "GeometryCollection") (g.geometries || []).forEach(walkGeom);
    else walk(g.coordinates);
  };
  features.forEach(f => walkGeom(f.geometry));
  return b;   // [w, s, e, n]
}

/* ------------------------------------------------------------------ load */
let S;
if (window.STORY_DATA) S = window.STORY_DATA;
else {
  const [data, geo, manifest] = await Promise.all([
    fetchJSON(`${DATA_BASE}/story/story_data.json`),
    fetchJSON(`${DATA_BASE}/story/story_geo.json`),
    fetchJSON(`${DATA_BASE}/manifest.json`)
  ]);
  S = { data, geo, manifest, png: null };
}
const D = S.data, G = S.geo, YEARS = D.years, Y0 = YEARS[0], NY = YEARS.length;
/* (2026-12-12) EPP_RAKE_LABEL and PREV_RAKE_LABEL, which wrote "raked to GBD 2025" into the map
   legends and the run-ids line, are gone with those two texts. The alignment to GBD is stated
   in the methods note of story.html; the run ids stay in story_data.json (`runs`). */
/* PNGs are served with a long cache lifetime; key their URLs to the build so a
   rebuilt set (new projection, new water mask) is never drawn from a stale cache */
const PNG_VER = (() => {
  const v = S.manifest && (S.manifest.pngVersion || (S.manifest.pngSize || []).join("x"));
  return v ? "?v=" + v : "";
})();
(S.manifest.indicators || []).forEach(ind => {
  const k = Object.keys(LAYERS).find(k => LAYERS[k].id === ind.id);
  if (k && !LAYERS[k].range) LAYERS[k].range = ind.valueRange;
});
/* The cascade maps are a single-year snapshot. On the explorer's all-years colour range
   (ART: 0–100%) that one map is uniformly dark, so make_pngs.R bakes the snapshot year on its
   own shared range (manifest.storySnapshot) as <key>_snap.png; draw those and label the
   legend with that range. Values below the range are drawn at the lightest colour. */
const SNAP = S.manifest.storySnapshot && Array.isArray(S.manifest.storySnapshot.ids) ? S.manifest.storySnapshot : null;
if (SNAP) Object.values(LAYERS).forEach(L => {
  if (L.kind === "raster" && SNAP.ids.includes(L.id)) { L.snap = SNAP.suffix || "_snap"; L.range = SNAP.range.slice(); L.openLow = true; }
});
Object.values(LAYERS).forEach(L => { if (L.kind !== "obs" && !L.range) L.range = [0, 1]; });

["adm0", "adm1", "adm2", "neighbors", "lakes"].forEach(k => {
  if (G[k] && G[k].features) G[k].features.forEach(f => rewind(f.geometry));
});
const ADM2 = G.adm2.features, ADM1 = G.adm1.features, ADM0 = G.adm0.features;
const adm2ByName = new Map(ADM2.map(f => [f.properties.name, f]));
const adm2Data = new Map(D.adm2.map(r => [String(r.code), r]));
const adm1Data = new Map(D.adm1.map(r => [String(r.code), r]));
ADM2.forEach(f => { f._d = adm2Data.get(String(f.properties.code)) || null; });
ADM1.forEach(f => { f._d = adm1Data.get(String(f.properties.code)) || null; });
ADM0.forEach(f => { const iso = f.properties.iso; f._d = iso ? { prev: D.national.prev[iso], name: COUNTRY[iso].name } : null; });

/* named camera positions ([w,s,e,n] lon/lat) */
const VIEWS = {
  all: G.bbox,
  MWI: lonlatBounds(ADM0.filter(f => f.properties.iso === "MWI")),
  ZWE: lonlatBounds(ADM0.filter(f => f.properties.iso === "ZWE")),
  "mwi-south":   lonlatBounds(ADM1.filter(f => f.properties.name === "Southern Region")),
  "zwe-zambezi": lonlatBounds(["Muzarabani", "Mbire", "Guruve", "Harare", "Mount Darwin", "Bindura"].map(n => adm2ByName.get(n)).filter(Boolean)),
  matabeleland:  lonlatBounds(["Bubi", "Mangwe", "Bulawayo", "Matobo", "Umguza", "Bulilima", "Umzingwane", "Tsholotsho", "Gwanda", "Nkayi", "Lupane"].map(n => adm2ByName.get(n)).filter(Boolean)),
  "mat-south":   lonlatBounds(["Mangwe", "Gwanda", "Matobo", "Umzingwane", "Insiza", "Bulilima", "Beitbridge", "Bulawayo", "Umguza", "Bubi"].map(n => adm2ByName.get(n)).filter(Boolean)),
  harare:        lonlatBounds(["Harare", "Chitungwiza", "Epworth", "Seke", "Goromonzi", "Zvimba", "Chegutu", "Marondera"].map(n => adm2ByName.get(n)).filter(Boolean)),
  /* the capital and the Manicaland border districts in one frame (ART step of the December 2026 bundle) */
  "harare-east": lonlatBounds(["Harare", "Chitungwiza", "Epworth", "Seke", "Goromonzi", "Marondera", "Makoni", "Mutasa", "Mutare"].map(n => adm2ByName.get(n)).filter(Boolean))
};

/* value of one district for a layer at a (possibly fractional) year */
function districtValue(rec, layer, year, measure) {
  if (!rec || !rec[layer]) return null;
  const arr = rec[layer];
  const pick = i => {
    const x = arr[i]; if (x == null) return null;
    return Array.isArray(x) ? x[MEASURE_IDX[measure] || 0] : x;
  };
  const yi = Math.max(0, Math.min(NY - 1, year - Y0));
  const i0 = Math.floor(yi), i1 = Math.min(NY - 1, i0 + 1), f = yi - i0;
  const a = pick(i0), b = pick(i1);
  if (a == null) return b; if (b == null || f === 0) return a;
  return lerp(a, b, f);
}
function districtTriple(rec, layer, year) {
  if (!rec || !rec[layer]) return null;
  const x = rec[layer][Math.round(year) - Y0];
  if (x == null) return null;
  return Array.isArray(x) ? x : [x];
}
function nationalTriple(layer, iso, year) {
  const s = D.national[layer] && D.national[layer][iso];
  const x = s ? s[Math.round(year) - Y0] : null;
  if (x == null) return null;
  return Array.isArray(x) ? x : [x];
}
/* derived layers: ratios / differences of the stored series (central estimates) */
function derivedValue(rec, layer, year, measure) {
  const p = districtValue(rec, "prev", year, "mean");
  if (p == null || p <= 0) return null;
  if (layer === "prevchange") { const p0 = districtValue(rec, "prev", Y0, "mean"); return p0 == null ? null : p - p0; }
  return null;
}
function valueOf(rec, layer, year, measure) {
  return LAYERS[layer].kind === "derived" ? derivedValue(rec, layer, year, measure) : districtValue(rec, layer, year, measure);
}

/* ------------------------------------------------------------------ images */
const IMG = new Map();
const MAPS = [];
function pngKey(layer, measure, year) { return `${LAYERS[layer].id}_${measure}_${year}_both${LAYERS[layer].snap || ""}`; }
function getImg(layer, measure, year) {
  const key = pngKey(layer, measure, year);
  if (IMG.has(key)) return IMG.get(key);
  const rec = { im: new Image(), ready: false };
  rec.im.decoding = "async";
  rec.im.onload = () => { rec.ready = true; MAPS.forEach(m => m.requestDraw()); };
  rec.im.onerror = () => { rec.failed = true; };
  rec.im.src = S.png ? (S.png[key] || "") : `${DATA_BASE}/png/${key}.png${PNG_VER}`;
  IMG.set(key, rec);
  return rec;
}
YEARS.forEach(y => getImg("prev", "mean", y));
getImg("art", "mean", YEARS[NY - 1]); getImg("vls", "mean", YEARS[NY - 1]);

/* ------------------------------------------------------------------ map */
class StoryMap {
  constructor(el) {
    this.el = el; el.innerHTML = "";
    el.setAttribute("role", "img");   // described by aria-label, kept current in renderState()
    this.canvas = document.createElement("canvas"); el.appendChild(this.canvas);
    this.svg = d3.select(el).append("svg");
    this.root = this.svg.append("g").attr("class", "root");
    this.gNeighbors = this.root.append("g"); this.gChoro = this.root.append("g");
    this.gLakes = this.root.append("g"); this.gAdm1 = this.root.append("g");
    this.gAdm0 = this.root.append("g"); this.gHl = this.root.append("g");
    this.gObs = this.root.append("g"); this.gLabels = this.root.append("g");
    this.gNLabels = this.root.append("g");
    this.title = document.createElement("div"); this.title.className = "map-title"; el.appendChild(this.title);
    const hud = document.createElement("div"); hud.className = "map-hud"; el.appendChild(hud);
    this.badge = document.createElement("div"); this.badge.className = "year-badge"; hud.appendChild(this.badge);
    this.legend = document.createElement("div"); this.legend.className = "legend"; hud.appendChild(this.legend);
    this.tip = document.createElement("div"); this.tip.className = "tooltip"; el.appendChild(this.tip);
    this.state = { layer: "prev", year: Y0, measure: "mean", view: "all", hl: [], labels: [], obs: ["survey"], res: "pixel" };
    this.view = { cx: 0, cy: 0, w: 1 };
    this.drawPending = false;
    this.buildStatic();
    this.resize();
    window.addEventListener("resize", () => this.resize());
    MAPS.push(this);
  }

  /* one-time SVG skeleton; geometry attributes are set in resize() */
  buildStatic() {
    const self = this;
    this.pNeighbors = this.gNeighbors.selectAll("path").data(G.neighbors ? G.neighbors.features : []).join("path").attr("class", "neighbor");
    this.pChoro = this.gChoro.selectAll("path").data(ADM2).join("path").attr("class", "adm2 choro")
      .attr("pointer-events", "all")
      .on("pointerenter pointermove", function (ev, f) { self.hover(f, ev, this); })
      .on("pointerleave", function (ev) {
        /* a finger lifting is not a pointer leaving: keep a tapped district's tooltip
           until the next tap or scroll (cleared in the scroll listener below the class) */
        if (ev.pointerType === "touch") { self.pinned = this; return; }
        self.unhover(this);
      });
    this.pLakes = this.gLakes.selectAll("path").data(G.lakes ? G.lakes.features : []).join("path").attr("class", "lake");
    this.pAdm1 = this.gAdm1.selectAll("path").data(ADM1).join("path").attr("class", "adm1");
    this.pAdm0 = this.gAdm0.selectAll("path").data(ADM0).join("path").attr("class", "adm0");
  }

  resize() {
    const W = this.el.clientWidth, H = this.el.clientHeight, dpr = window.devicePixelRatio || 1;
    if (!W || !H) return;
    /* phone toolbars sliding in and out fire resize without changing the box: nothing to redo */
    if (this.proj && W === this.W && H === this.H && dpr === this.dpr) return;
    this.W = W; this.H = H; this.dpr = dpr;
    this.canvas.width = Math.round(W * dpr); this.canvas.height = Math.round(H * dpr);
    this.ctx = this.canvas.getContext("2d"); this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.svg.attr("viewBox", `0 0 ${W} ${H}`);
    /* Web Mercator, like the explorer: the PNG overlays are baked with
       Mercator row spacing (prep/make_pngs.R), so a plain drawImage into the
       projected raster rectangle lines up with the vector boundaries. */
    this.proj = d3.geoMercator();
    const pad = Math.max(16, Math.min(W, H) * 0.05);
    this.proj.fitExtent([[pad, pad + 8], [W - pad, H - pad - 70]], { type: "FeatureCollection", features: ADM0 });
    this.path = d3.geoPath(this.proj);
    const rb = G.rasterBounds;   // [w,s,e,n]
    const tl = this.proj([rb[0], rb[3]]), br = this.proj([rb[2], rb[1]]);
    this.imgRect = [tl[0], tl[1], br[0] - tl[0], br[1] - tl[1]];
    this.pNeighbors.attr("d", this.path); this.pChoro.attr("d", this.path); this.pLakes.attr("d", this.path);
    this.pAdm1.attr("d", this.path); this.pAdm0.attr("d", this.path);
    ADM2.forEach(f => { f._c = this.path.centroid(f); });
    this.placeNeighborLabels();
    this.setView(this.targetFor(this.state.view), 0);
    this.renderState();
  }

  placeNeighborLabels() {
    const feats = (G.neighbors ? G.neighbors.features : []).map(f => ({ f, c: this.path.centroid(f) }))
      .filter(o => isFinite(o.c[0]) && o.c[0] > 30 && o.c[0] < this.W - 30 && o.c[1] > 30 && o.c[1] < this.H - 90);
    this.nLabels = this.gNLabels.selectAll("text").data(feats).join("text").attr("class", "neighbor-label")
      .attr("text-anchor", "middle").text(o => o.f.properties.name);
  }

  /* camera: {cx, cy, w} = centre and visible width in base-projection px */
  targetFor(viewName, hlNames) {
    if (viewName === "all") return { cx: this.W / 2, cy: this.H / 2, w: this.W };   // identity: the base fit
    let bb = VIEWS[viewName];
    if (!bb && hlNames && hlNames.length) bb = lonlatBounds(hlNames.map(n => adm2ByName.get(n)).filter(Boolean));
    if (!bb) bb = VIEWS.all;
    const p0 = this.proj([bb[0], bb[3]]), p1 = this.proj([bb[2], bb[1]]);
    const bw = Math.abs(p1[0] - p0[0]), bh = Math.abs(p1[1] - p0[1]);
    const fill = viewName === "all" ? 1 : 0.8;
    let k = Math.min(this.W / bw, (this.H - 60) / bh) * fill;
    if (viewName === "all") k = 1;
    k = Math.max(1, Math.min(k, 9));
    return { cx: (p0[0] + p1[0]) / 2, cy: (p0[1] + p1[1]) / 2 + (viewName === "all" ? 0 : -20 / k), w: this.W / k };
  }
  setView(v, duration) {
    if (this.flight) { this.flight.stop(); this.flight = null; }
    if (!duration || REDUCED) { this.view = v; this.applyTransform(); return; }
    const a = this.view, i = d3.interpolateZoom([a.cx, a.cy, a.w], [v.cx, v.cy, v.w]);
    const dur = Math.min(2200, Math.max(700, i.duration * 0.9));
    const self = this;
    this.flight = d3.timer(t => {
      const p = Math.min(1, t / dur), e = d3.easeCubicInOut(p), z = i(e);
      self.view = { cx: z[0], cy: z[1], w: z[2] }; self.applyTransform();
      if (p >= 1) { self.flight.stop(); self.flight = null; }
    });
  }
  get k() { return this.W / this.view.w; }
  applyTransform() {
    const k = this.k, x = this.W / 2 - k * this.view.cx, y = this.H / 2 - k * this.view.cy;
    this.tx = x; this.ty = y;
    this.root.attr("transform", `translate(${x},${y}) scale(${k})`);
    const adm2Op = Math.max(0, Math.min(0.85, (k - 1.15) * 0.9));
    const kind = LAYERS[this.state.layer].kind, res = this.state.res || "pixel";
    const filled = kind === "admin" || kind === "derived" || (kind === "raster" && res === "adm2");
    this.choroOp = kind === "obs" ? 0.25 : (filled ? 0.9 : adm2Op);   // unhover() restores this
    this.pChoro.style("stroke-opacity", this.choroOp);
    this.gLabels.selectAll("text").attr("transform", d => `translate(${d.c[0]},${d.c[1]}) scale(${1 / k}) translate(0,${d.dy || 0})`);
    this.nLabels.attr("transform", d => `translate(${d.c[0]},${d.c[1]}) scale(${1 / k})`);
    this.gObs.selectAll("circle").attr("r", d => d.r / k);
    this.requestDraw();
  }

  requestDraw() {
    if (this.drawPending) return; this.drawPending = true;
    requestAnimationFrame(() => { this.drawPending = false; this.draw(); });
  }
  draw() {
    const ctx = this.ctx; if (!ctx) return;
    ctx.save(); ctx.setTransform(window.devicePixelRatio || 1, 0, 0, window.devicePixelRatio || 1, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    const L = LAYERS[this.state.layer];
    if (L.kind === "raster" && (this.state.res || "pixel") === "pixel") {
      const k = this.k;
      ctx.translate(this.tx, this.ty); ctx.scale(k, k);
      ctx.imageSmoothingEnabled = true;
      const y = this.state.year, y0 = Math.floor(y), y1 = Math.min(YEARS[NY - 1], y0 + 1), f = y - y0;
      const r = this.imgRect;
      const a = getImg(this.state.layer, this.state.measure, y0), b = getImg(this.state.layer, this.state.measure, y1);
      if (a.ready) { ctx.globalAlpha = 1; ctx.drawImage(a.im, r[0], r[1], r[2], r[3]); }
      if (f > 0.01 && b.ready) { ctx.globalAlpha = f; ctx.drawImage(b.im, r[0], r[1], r[2], r[3]); }
    }
    ctx.restore();
  }

  /* ---- state ---- */
  setStep(el) {
    const ds = el.dataset;
    const next = {
      layer: ds.layer || this.state.layer,
      year: ds.year ? +ds.year : this.state.year,
      measure: ds.measure || "mean",
      view: ds.view || "all",
      hl: ds.hl ? ds.hl.split(",").map(s => s.trim()) : [],
      labels: ds.labels ? ds.labels.split(",").map(s => s.trim()) : [],
      obs: ds.obs ? ds.obs.split(",").map(s => s.trim()) : this.state.obs,
      res: ds.res || "pixel"
    };
    const viewChanged = next.view !== this.state.view || next.hl.join() !== this.state.hl.join();
    this.state = next;
    this.renderState();
    if (viewChanged) this.setView(this.targetFor(next.view, next.hl), 1400);
  }
  setYear(y) { if (Math.abs(y - this.state.year) < 1e-3) return; this.state.year = y; this.renderState(true); }

  renderState(yearOnly) {
    const st = this.state, L = LAYERS[st.layer], res = st.res || "pixel";
    /* fills: district choropleth for admin/derived layers, or the raster layer
       re-aggregated to districts / provinces / countries for the resolution walk */
    const fillFn = f => layerColor(valueOf(f._d, st.layer, st.year, st.measure), L) || "#E6E6E4";
    if (L.kind === "admin" || L.kind === "derived" || (L.kind === "raster" && res === "adm2")) {
      this.pChoro.style("fill", fillFn);
    } else {
      this.pChoro.style("fill", "transparent");
    }
    this.pAdm1.style("fill", (L.kind === "raster" && res === "adm1") ? fillFn : "none");
    this.pAdm0.style("fill", (L.kind === "raster" && res === "adm0") ? fillFn : "none");
    this.pLakes.style("display", L.kind === "obs" ? "none" : null);
    /* badge */
    const yr = Math.round(st.year);
    const RES_LABEL = { adm0: "national estimates", adm1: "13 provinces", adm2: "92 districts", pixel: "5 × 5 km estimates" };
    let sub, main = String(yr);
    if (L.kind === "obs") { sub = "observations"; main = `2000–${D.obsSummary ? Math.max(...D.obsSummary.years) : 2021}`; }
    else if (st.measure !== "mean") sub = MEASURE_LABEL[st.measure];
    else if (st.layer === "prevchange") sub = `change since ${Y0}`;
    else sub = L.kind === "raster" ? RES_LABEL[res] : "district estimates";
    this.badge.innerHTML = `<small>${sub}</small>${main}`;
    this.el.setAttribute("aria-label", `Map: ${L.label}; ${sub}, ${main}`);
    if (yearOnly) { this.requestDraw(); return; }
    /* title + legend */
    this.title.textContent = L.label;
    this.renderLegend();
    /* highlights + labels */
    const hlF = st.hl.map(n => adm2ByName.get(n)).filter(Boolean);
    this.gHl.selectAll("path").data(hlF, f => f.properties.code).join("path").attr("class", "hl").attr("d", this.path);
    const labelNames = st.labels.length ? st.labels : st.hl;
    const labF = labelNames.map(n => adm2ByName.get(n)).filter(Boolean).map(f => ({ f, c: f._c, minor: !st.hl.includes(f.properties.name) }));
    const labels = this.gLabels.selectAll("text").data(labF, d => d.f.properties.code).join("text")
      .attr("class", d => "place" + (d.minor ? " minor" : "")).attr("text-anchor", "middle").attr("dy", "0.35em")
      .text(d => d.f.properties.name);
    this.declutterLabels(labels);
    /* observations */
    this.renderObs();
    this.applyTransform();
  }

  /* Small neighbouring districts (Blantyre and Chiradzulu, Dowa and Ntchisi) put their names
     on top of each other. Nudge a name up or down by a line where it would overlap one already
     placed, measured at the camera position the step ends on; highlighted names keep their spot.
     The offset d.dy is in screen px and is applied in applyTransform(). */
  declutterLabels(labels) {
    const v = this.targetFor(this.state.view, this.state.hl), k = this.W / v.w, placed = [], lineH = 14;
    const items = labels.nodes().map(n => ({ n, d: d3.select(n).datum() }))
      .sort((a, b) => (a.d.minor ? 1 : 0) - (b.d.minor ? 1 : 0));
    items.forEach(({ n, d }) => {
      let w = 0; try { w = n.getComputedTextLength(); } catch (e) { w = 0; }
      w = (w || d.f.properties.name.length * 7) + 6;
      const x = this.W / 2 + k * (d.c[0] - v.cx), y = this.H / 2 + k * (d.c[1] - v.cy);
      const clash = dy => placed.some(p => Math.abs(p.x - x) < (p.w + w) / 2 && Math.abs(p.y - (y + dy)) < lineH);
      d.dy = [0, lineH, -lineH, 2 * lineH, -2 * lineH, 3 * lineH, -3 * lineH].find(dy => !clash(dy)) || 0;
      placed.push({ x, y: y + d.dy, w });
    });
  }

  renderObs() {
    const st = this.state;
    if (st.layer !== "obs" || !D.obs) { this.gObs.selectAll("circle").remove(); return; }
    const o = D.obs, rows = [];
    const rScale = d3.scaleSqrt().domain([0, d3.max(o.n)]).range([1.6, 13]);
    for (let i = 0; i < o.lon.length; i++) {
      if (!st.obs.includes(o.kind[i])) continue;
      if (o.year[i] > st.year) continue;
      const p = this.proj([o.lon[i], o.lat[i]]);
      rows.push({ x: p[0], y: p[1], r: rScale(o.n[i]), kind: o.kind[i], year: o.year[i], n: o.n[i], rows: o.rows[i], lon: o.lon[i], lat: o.lat[i] });
    }
    rows.sort((a, b) => b.r - a.r);
    const self = this;
    this.gObs.selectAll("circle").data(rows).join("circle").attr("class", "obs")
      .attr("cx", d => d.x).attr("cy", d => d.y).attr("r", d => d.r / this.k)
      .style("fill", d => OBS[d.kind].color).style("fill-opacity", 0.55)
      .on("pointerenter pointermove", function (ev, d) { self.hoverObs(d, ev); })
      .on("pointerleave", () => this.hideTip());
  }

  renderLegend() {
    const st = this.state, L = LAYERS[st.layer], lg = this.legend;
    lg.innerHTML = "";
    const add = (cls, text) => { const d = document.createElement("div"); d.className = cls; if (text != null) d.textContent = text; lg.appendChild(d); return d; };
    if (L.kind === "obs") {
      add("lg-title", "Data behind the model");
      st.obs.forEach(k => {
        const row = add("lg-row"); const dot = document.createElement("span"); dot.className = "lg-dot"; dot.style.background = OBS[k].color;
        row.appendChild(dot); row.appendChild(document.createTextNode(OBS[k].label));
      });
      add("lg-note", "Dot area ∝ adults tested · 25 km cells");
      return;
    }
    add("lg-title", L.label);
    const bar = add("lg-bar");
    const sc = add("lg-scale");
    const span = t => { const s = document.createElement("span"); s.textContent = t; sc.appendChild(s); };
    if (L.diverging) {
      /* each arm gets half the bar, so the neutral colour sits under the midpoint label */
      const neg = L.negStops.slice().reverse(), pos = L.posStops.slice(1);
      const stops = neg.map((c, i) => `${c} ${(50 * i / (neg.length - 1)).toFixed(1)}%`)
        .concat(pos.map((c, i) => `${c} ${(50 + 50 * (i + 1) / pos.length).toFixed(1)}%`));
      bar.style.background = `linear-gradient(to right, ${stops.join(",")})`;
      span((L.openLow ? "≤ " : "") + fmtVal(L.range[0], st.layer)); span(fmtVal(L.mid, st.layer)); span(fmtVal(L.range[1], st.layer) + (L.closed ? "" : "+"));
    } else {
      bar.style.background = `linear-gradient(to right, ${PALETTES[L.palette].join(",")})`;
      span((L.openLow ? "≤ " : "") + fmtVal(L.range[0], st.layer)); span(fmtVal(L.range[1], st.layer) + (L.rangeNote || L.kind === "derived" ? "+" : ""));
    }
    if (L.note) add("lg-note", L.note);
    /* review of 2026-12-12: the legend no longer says "central estimate" or "raked to GBD 2025";
       the lower- and upper-bound maps still name their bound */
    if (L.kind === "admin") add("lg-note", (st.measure !== "mean" ? `${MEASURE_LABEL[st.measure]} · ` : "") + "EPP district model");
    else if (L.kind === "raster") {
      const res = st.res || "pixel";
      add("lg-note", res === "pixel"
        ? (st.layer === "prev" ? "MBG 5 × 5 km" : `MBG 5 × 5 km · ${YEARS[NY - 1]} snapshot`)
        : "Population-weighted average of the 5 × 5 km cells");
    }
    if (L.kind === "admin" || L.kind === "derived") { const n = add("lg-note", "Grey = no estimate"); n.style.marginTop = "2px"; }
  }

  /* ---- hover ---- */
  hover(f, ev, node) {
    const st = this.state; if (st.layer === "obs") return;
    if (this.pinned && this.pinned !== node) this.unhover(this.pinned);   // a tooltip left by an earlier tap
    this.pinned = null;
    const L = LAYERS[st.layer], yr = Math.round(st.year);
    const rec = f._d, name = f.properties.name, iso = f.properties.iso, country = COUNTRY[iso] ? COUNTRY[iso].name : "";
    const tip = this.tip; tip.innerHTML = "";
    const line = (cls, txt) => { const d = document.createElement("div"); d.className = cls; d.textContent = txt; tip.appendChild(d); return d; };
    /* resolution walk: the map is coloured by country or by province, so report that unit,
       not the district that happens to be under the pointer */
    if (L.kind === "raster" && (st.res === "adm0" || st.res === "adm1")) {
      const byProv = st.res === "adm1", a1 = byProv && rec ? adm1Data.get(String(rec.adm1)) : null;
      const at = y => byProv ? (a1 ? districtTriple(a1, st.layer, y) : null) : nationalTriple(st.layer, iso, y);
      const now = at(yr), then = at(Y0);
      line("tt-name", byProv ? (a1 ? a1.name : name) : (country || name));
      line("tt-sub", byProv ? country : "National estimate");
      line("tt-val", now ? fmtVal(now[0], st.layer) : "no estimate");
      if (then && yr !== Y0) line("tt-sub", `${Y0}: ${fmtVal(then[0], st.layer)}`);
      line("tt-sub", `${tipLabel(L)} · ${yr}`);
      this.showTip(ev); return;
    }
    d3.select(node).style("stroke", "#142027").style("stroke-opacity", 1).style("stroke-width", 1.6).raise();
    line("tt-name", name);
    line("tt-sub", `${rec && rec.adm1Name ? rec.adm1Name + " · " : ""}${country}`);
    if (L.kind === "derived") {   // change in prevalence since the first year
      const v = derivedValue(rec, st.layer, yr, st.measure), r = v == null ? null : +v.toFixed(L.decimals);
      line("tt-val", r == null ? "no estimate" : `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(L.decimals)} points`);
      const pv = districtTriple(rec, "prev", yr), p0 = districtTriple(rec, "prev", Y0);
      if (pv && p0) line("tt-sub", `${fmtVal(p0[0], "prev")} in ${Y0} → ${fmtVal(pv[0], "prev")} in ${yr}`);
      line("tt-sub", "Change in HIV prevalence");
      this.showTip(ev); return;
    }
    const tri = districtTriple(rec, st.layer, yr);
    if (!tri) line("tt-val", "no estimate");
    else {
      const v = line("tt-val", fmtVal(tri[MEASURE_IDX[st.measure] || 0], st.layer));
      if (st.layer === "pinc1") line("tt-sub", "of posterior draws below 1 new infection per 1,000 adults");
      if (tri.length > 2) {
        /* on the lower- and upper-bound maps, say which bound the headline number is */
        if (st.measure !== "mean") line("tt-sub", `${MEASURE_LABEL[st.measure]}; estimate ${fmtVal(tri[0], st.layer)}`);
        line("tt-sub", `95% UI ${fmtVal(tri[1], st.layer)} – ${fmtVal(tri[2], st.layer)}`);
      }
      if (st.layer === "ipr") {
        const it = districtTriple(rec, "inc", yr), pp = districtTriple(rec, "pipr", yr);
        if (it) line("tt-sub", `${fmtVal(it[0], "inc")} new infections per 100 adults`);
        if (pp && typeof pp[0] === "number") line("tt-sub", `${Math.round(100 - pp[0])}% of draws above the benchmark of 3`);
      }
      if (st.layer === "mpr") { const mt = districtTriple(rec, "mort", yr); if (mt) line("tt-sub", `${fmtVal(mt[0], "mort")} deaths per 100,000 adults`); }
      if (st.layer === "pinc1") {
        const it = districtTriple(rec, "inc", yr);
        if (it) line("tt-sub", `Estimate ${(it[0] * 10).toFixed(1)} per 1,000` + (it.length > 2 ? ` (95% UI ${(it[1] * 10).toFixed(1)} – ${(it[2] * 10).toFixed(1)})` : ""));
      }
      if (st.layer === "prev") {
        const p00 = districtTriple(rec, "prev", Y0);
        if (p00 && yr !== Y0) line("tt-sub", `${Y0}: ${fmtVal(p00[0], "prev")}`);
      }
      if (st.layer === "art" || st.layer === "vls") {
        const other = st.layer === "art" ? "vls" : "art", ot = districtTriple(rec, other, yr);
        const pv = districtTriple(rec, "prev", yr);
        if (ot) line("tt-sub", `${other === "vls" ? "Suppressed, of those on treatment" : "ART coverage"} ${fmtVal(ot[0], other)}`);
        if (pv) line("tt-sub", `Prevalence ${fmtVal(pv[0], "prev")}`);
      }
      v.title = `${L.label}, ${yr}`;
    }
    line("tt-sub", st.layer === "pinc1" ? String(yr) : `${tipLabel(L)} · ${yr}`);
    this.showTip(ev);
  }
  unhover(node) {
    /* back to the outline opacity the current layer and zoom call for (set in applyTransform);
       clearing it instead fell back to the stylesheet's 0.7 and left white district outlines
       on the 5 km surfaces wherever the pointer had been */
    d3.select(node).style("stroke", null).style("stroke-width", null).style("stroke-opacity", this.choroOp);
    this.hideTip();
  }
  hoverObs(d, ev) {
    const tip = this.tip; tip.innerHTML = "";
    const line = (cls, txt) => { const e = document.createElement("div"); e.className = cls; e.textContent = txt; tip.appendChild(e); };
    line("tt-name", OBS[d.kind].label);
    line("tt-val", `${fmtInt(d.n)} adults tested`);
    line("tt-sub", `${d.year} · ${d.rows} observation${d.rows === 1 ? "" : "s"} in this 25 km cell`);
    this.showTip(ev);
  }
  showTip(ev) {
    const r = this.el.getBoundingClientRect(), tip = this.tip;
    let x = ev.clientX - r.left, y = ev.clientY - r.top;
    const half = Math.min(this.W / 2, tip.offsetWidth / 2 + 6);
    x = Math.max(half, Math.min(this.W - half, x));
    /* the tooltip sits above the pointer; flip it below when it would run off the top of the
       map (northern Malawi touches the top edge, under the masthead) */
    tip.classList.toggle("below", y - tip.offsetHeight - 16 < 0);
    tip.style.left = x + "px"; tip.style.top = y + "px";
    tip.classList.add("show");
  }
  hideTip() { this.tip.classList.remove("show"); }
}
/* scrolling changes what a map shows: drop its tooltip, and any district pinned by a tap */
window.addEventListener("scroll", () => {
  MAPS.forEach(m => { if (m.pinned) { m.unhover(m.pinned); m.pinned = null; } else m.hideTip(); });
}, { passive: true });

/* ------------------------------------------------------------------ scrolly */
function setupScrolly(section, onActivate, onProgress) {
  const steps = $$(".step", section);
  let active = -1;
  const activate = i => {
    if (i === active) return; active = i;
    /* is-past marks the cards already read: on phones, where the cards travel over the map,
       the stylesheet fades them out so the one leaving does not sit on the year and legend */
    steps.forEach((s, j) => { s.classList.toggle("is-active", j === i); s.classList.toggle("is-past", j < i); });
    onActivate(steps[i], i, steps);
  };
  const io = new IntersectionObserver(entries => {
    entries.forEach(e => { if (e.isIntersecting) activate(steps.indexOf(e.target)); });
  }, { rootMargin: "-42% 0px -42% 0px", threshold: 0 });
  steps.forEach(s => io.observe(s));
  if (onProgress) {
    let raf = false;
    const tick = () => {
      raf = false;
      if (active < 0) return;
      /* also called for the last step of a section (next = null, p = 0), so a year run that
         ends on the section's last card still reaches that card's year */
      const nxt = steps[active + 1] || null;
      let p = 0;
      if (nxt) {
        const a = steps[active].getBoundingClientRect(), b = nxt.getBoundingClientRect();
        const ca = a.top + a.height / 2, cb = b.top + b.height / 2, mid = window.innerHeight / 2;
        p = Math.max(0, Math.min(1, (mid - ca) / (cb - ca)));
      }
      onProgress(steps[active], nxt, p);
    };
    window.addEventListener("scroll", () => { if (!raf) { raf = true; requestAnimationFrame(tick); } }, { passive: true });
  }
  return { steps, activate: i => activate(i) };
}

function wireMapSection(section) {
  const map = new StoryMap($(".map-graphic", section));
  const steps = $$(".step", section);
  /* Year runs (data-scrub="1" on a card whose next card shows the same layer): the year follows
     the scroll from one card's centre to the next card's centre, so every year in between is
     drawn. Until 2026-12-12 the year was taken from the active card only, and the next card
     becomes active (and set its own year) when its top edge reaches the middle band of the
     window, about 40% of the way through a run: the remaining years were skipped, and each of
     the two runs showed 14 of its 26 years. The year now comes from the scroll position
     itself, whichever of the two cards is the active one. */
  const scrubYear = () => {
    const mid = window.innerHeight / 2;
    for (let i = 0; i < steps.length - 1; i++) {
      const a = steps[i], b = steps[i + 1];
      if (a.dataset.scrub !== "1" || a.dataset.layer !== b.dataset.layer) continue;
      const y0 = +a.dataset.year, y1 = +b.dataset.year;
      if (!isFinite(y0) || !isFinite(y1)) continue;
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      const ca = ra.top + ra.height / 2, cb = rb.top + rb.height / 2;
      if (mid >= ca && mid < cb) return lerp(y0, y1, (mid - ca) / (cb - ca));
    }
    return null;
  };
  /* outside a run the map shows the active card's own year, exactly */
  const applyYear = step => {
    const y = scrubYear();
    if (y != null) map.setYear(y);
    else if (step && step.dataset.year && isFinite(+step.dataset.year)) map.setYear(+step.dataset.year);
  };
  setupScrolly(section, step => { map.setStep(step); applyYear(step); }, step => applyYear(step));
  return map;
}
$$(".scrolly").forEach(sec => { if ($(".map-graphic", sec)) wireMapSection(sec); });

/* ------------------------------------------------------------------ national series helpers */
const nat = (layer, iso) => D.national[layer][iso].map(v => v == null ? null : (Array.isArray(v) ? v : [v]));
const NAT = { prev: { MWI: nat("prev", "MWI"), ZWE: nat("prev", "ZWE") },
              inc:  { MWI: nat("inc", "MWI"),  ZWE: nat("inc", "ZWE") },
              mort: { MWI: nat("mort", "MWI"), ZWE: nat("mort", "ZWE") },
              art:  { MWI: nat("art", "MWI"),  ZWE: nat("art", "ZWE") },
              vls:  { MWI: nat("vls", "MWI"),  ZWE: nat("vls", "ZWE") } };

/* ------------------------------------------------------------------ You Draw It */
(function youDrawIt() {
  const host = $("#ydi"); if (!host) return;
  const actual = NAT.prev.ZWE.map(v => v[0]), actualM = NAT.prev.MWI.map(v => v[0]);
  host.classList.add("chart");   // the shared chart typography (sans labels, grid, axis colours); without it
                                 // the labels fell back to the 19px body serif and ran off the right edge
  const W = Math.max(320, host.clientWidth), H = Math.min(420, Math.max(300, W * 0.5));
  const m = { t: 24, r: 112, b: 36, l: 44 };
  const x = d3.scaleLinear().domain([Y0, YEARS[NY - 1]]).range([m.l, W - m.r]);
  const y = d3.scaleLinear().domain([0, 30]).range([H - m.b, m.t]);
  const svg = d3.select(host).append("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("width", "100%")
    .attr("role", "img").attr("aria-label", `Drawing chart: HIV prevalence among adults in Zimbabwe, ${Y0} to ${YEARS[NY - 1]}. Draw a guess, or use the Skip button to see the estimate.`);
  svg.append("g").attr("class", "grid").selectAll("line").data(y.ticks(7)).join("line")
    .attr("x1", m.l).attr("x2", W - m.r).attr("y1", d => y(d)).attr("y2", d => y(d));
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${H - m.b})`)
    .call(d3.axisBottom(x).tickValues([2000, 2005, 2010, 2015, 2020, 2025]).tickFormat(d3.format("d")).tickSize(4));
  svg.append("g").attr("class", "axis").attr("transform", `translate(${m.l},0)`)
    .call(d3.axisLeft(y).ticks(7).tickFormat(d => d + "%").tickSize(0)).select(".domain").remove();
  svg.append("text").attr("class", "prompt").attr("x", m.l).attr("y", 14).text("Adults 15–49 living with HIV, Zimbabwe (%)");
  const line = d3.line().x((d, i) => x(Y0 + i)).y(d => y(d)).defined(d => d != null);
  const guess = new Array(NY).fill(null); guess[0] = actual[0];
  svg.append("circle").attr("cx", x(Y0)).attr("cy", y(actual[0])).attr("r", 5).style("fill", COUNTRY.ZWE.color).style("stroke", "#FFFEFC").style("stroke-width", 2);
  svg.append("text").attr("class", "end-label").attr("x", x(Y0) + 10).attr("y", y(actual[0]) - 10).text(`2000: ${actual[0].toFixed(1)}%`);
  const prompt = svg.append("text").attr("class", "prompt big").attr("x", (x(Y0) + x(2025)) / 2).attr("y", y(16)).attr("text-anchor", "middle")
    .text("Draw your guess from here →");
  const gPath = svg.append("path").attr("class", "guess");
  const aPath = svg.append("path").attr("class", "actual");
  const mPath = svg.append("path").attr("class", "actual-mwi").style("opacity", 0);
  const endLabels = svg.append("g");
  const reveal = $("#ydi-reveal"), skip = $("#ydi-skip"), hint = $("#ydi-hint"), result = $("#ydi-result");
  let drawing = false, done = false, revealed = false, lastIdx = 0;

  function pt(ev) {
    const r = svg.node().getBoundingClientRect();
    const sx = W / r.width, sy = H / r.height;
    return [(ev.clientX - r.left) * sx, (ev.clientY - r.top) * sy];
  }
  function onMove(ev) {
    if (!drawing || revealed) return;
    const [px, py] = pt(ev);
    const yr = Math.max(Y0, Math.min(YEARS[NY - 1], x.invert(px)));
    const idx = Math.round(yr - Y0), val = Math.max(0, Math.min(y.domain()[1], y.invert(py)));   // stay inside the axis
    if (idx <= lastIdx && lastIdx > 0) return;   // only move forward
    for (let i = lastIdx + 1; i <= idx; i++) guess[i] = lerp(guess[lastIdx], val, (i - lastIdx) / (idx - lastIdx || 1));
    lastIdx = Math.max(lastIdx, idx);
    gPath.attr("d", line(guess));
    prompt.style("opacity", 0);
    if (lastIdx >= NY - 1 && !done) { done = true; reveal.disabled = false; hint.textContent = "Done. Reveal when ready."; }
    else hint.textContent = `Drawing… ${Y0 + lastIdx}`;
  }
  svg.on("pointerdown", ev => { if (revealed) return; drawing = true; svg.node().setPointerCapture(ev.pointerId); onMove(ev); });
  svg.on("pointermove", onMove);
  svg.on("pointerup pointercancel", () => { drawing = false; if (done && !revealed) doReveal(); });

  function doReveal() {
    if (revealed) return; revealed = true;
    reveal.disabled = true; skip.disabled = true; hint.textContent = "";
    /* the drawing is over: give the chart area back to page scrolling on touch screens */
    host.style.touchAction = "auto"; svg.style("cursor", "default");
    aPath.attr("d", line(actual));
    const len = aPath.node().getTotalLength();
    aPath.attr("stroke-dasharray", `${len} ${len}`).attr("stroke-dashoffset", len)
      .transition().duration(REDUCED ? 0 : 1800).ease(d3.easeCubicOut).attr("stroke-dashoffset", 0)
      .on("end", () => {
        mPath.attr("d", line(actualM)).transition().duration(600).style("opacity", 1);
        const last = NY - 1;
        /* labels sit at the line ends, moved apart only when the two would touch */
        let yz = y(actual[last]), ym = y(actualM[last]);
        if (Math.abs(yz - ym) < 15) { const mid = (yz + ym) / 2, up = yz <= ym ? -7.5 : 7.5; yz = mid + up; ym = mid - up; }
        const lab = (py, txt, col) => {
          const g = endLabels.append("g").attr("transform", `translate(${x(YEARS[last]) + 8},${py})`);
          g.append("line").attr("x1", -4).attr("x2", 0).attr("y1", 0).attr("y2", 0).style("stroke", col).style("stroke-width", 3);
          g.append("text").attr("class", "end-label").attr("x", 6).attr("dy", "0.35em").text(txt);
        };
        lab(yz, `Zimbabwe ${actual[last].toFixed(1)}%`, COUNTRY.ZWE.color);
        lab(ym, `Malawi ${actualM[last].toFixed(1)}%`, COUNTRY.MWI.color);
        /* the sentences below describe the series, so they are worked out from it: the old
           fixed "Most of Zimbabwe's decline happened before 2010" stopped being true when the
           national series changed (47% of the fall now comes before 2010) */
        const fellZ = actual[0] - actual[last], fellM = actualM[0] - actualM[last];
        if (done) {
          const g25 = guess[last], diff = g25 - actual[last];
          const errs = guess.map((g, i) => g == null ? null : g - actual[i]).filter(v => v != null);
          const mae = d3.mean(errs.map(Math.abs)), bias = d3.mean(errs);
          const dir = Math.abs(diff) < 1.5 ? "almost exactly the estimate" : (diff > 0 ? `${diff.toFixed(1)} points above the estimate` : `${(-diff).toFixed(1)} points below the estimate`);
          result.textContent = `You drew ${g25.toFixed(1)}% for ${YEARS[last]}, ${dir} of ${actual[last].toFixed(1)}%. Across the ${last} years your line was on average ${mae.toFixed(1)} points off, and ${bias > 0.5 ? "mostly too high" : bias < -0.5 ? "mostly too low" : "neither too high nor too low overall"}. Malawi, shown in teal, started far lower${fellM < fellZ ? " and has fallen more slowly" : ""}.`;
        } else {
          const i10 = YEARS.indexOf(2010), share = i10 > 0 && fellZ > 0 ? (actual[0] - actual[i10]) / fellZ : null;
          const when = share == null ? "" : share >= 0.55 ? " Most of Zimbabwe's decline happened before 2010."
            : share <= 0.45 ? " Most of Zimbabwe's decline has come since 2010."
            : " About half of Zimbabwe's decline came before 2010 and half after.";
          result.textContent = `Zimbabwe fell from ${actual[0].toFixed(1)}% to ${actual[last].toFixed(1)}%; Malawi from ${actualM[0].toFixed(1)}% to ${actualM[last].toFixed(1)}%.${when}`;
        }
      });
  }
  reveal.onclick = doReveal;
  skip.onclick = () => { prompt.style("opacity", 0); doReveal(); };
})();

/* ------------------------------------------------------------------ three curves (sticky) */
(function curves() {
  const host = $("#curves-graphic"); if (!host) return;
  const panels = [
    { key: "prev", title: "Adults living with HIV", sub: "% of adults 15–49", fmt: v => v.toFixed(1) + "%", ymax: 32 },
    { key: "inc",  title: "New infections", sub: "per 100 adults per year", fmt: v => v.toFixed(2), ymax: 2.3 },
    { key: "mort", title: "HIV deaths", sub: "per 100,000 adults per year", fmt: v => fmtInt(v), ymax: 2600 }
  ];
  let stage = 1, lastW = 0, lastH = 0;
  const svg = d3.select(host).append("svg").attr("role", "img")
    .attr("aria-label", `Three line charts for Malawi and Zimbabwe, ${Y0} to ${YEARS[NY - 1]}: adults living with HIV, new infections, and HIV deaths, with 95% uncertainty bands`);
  const tip = document.createElement("div"); tip.className = "tooltip"; host.appendChild(tip);
  host.classList.add("chart");
  function render() {
    const W = host.clientWidth, H = host.clientHeight;
    if (W < 240 || H < 240) return;   // transient sizes during viewport changes
    lastW = W; lastH = H;
    svg.attr("viewBox", `0 0 ${W} ${H}`);
    svg.selectAll("*").remove();
    const top = 26, gap = 30, m = { l: 52, r: 118 };
    const ph = (H - top - gap * 2 - 44) / 3;
    const x = d3.scaleLinear().domain([Y0, YEARS[NY - 1]]).range([m.l, W - m.r]);
    const line = (y) => d3.line().x((d, i) => x(Y0 + i)).y(d => y(d[0])).defined(d => d != null);
    const area = (y) => d3.area().x((d, i) => x(Y0 + i)).y0(d => y(d[1])).y1(d => y(d[2])).defined(d => d != null && d.length > 2);
    panels.forEach((p, pi) => {
      const y0 = top + pi * (ph + gap);
      const g = svg.append("g").attr("class", "panel").attr("data-panel", pi + 1).style("opacity", pi + 1 <= stage ? 1 : 0.12);
      const y = d3.scaleLinear().domain([0, p.ymax]).range([y0 + ph, y0 + 18]);
      p.y = y;
      const title = g.append("text").attr("class", "panel-title").attr("x", m.l).attr("y", y0 + 4).text(p.title);
      let tw = 0; try { tw = title.node().getComputedTextLength(); } catch (e) { tw = 0; }
      g.append("text").attr("class", "panel-sub").attr("x", m.l + 10 + (tw || p.title.length * 7.6)).attr("y", y0 + 4).text(p.sub);
      g.append("g").attr("class", "grid").selectAll("line").data(y.ticks(4)).join("line").attr("x1", m.l).attr("x2", W - m.r).attr("y1", d => y(d)).attr("y2", d => y(d));
      g.append("g").attr("class", "axis").attr("transform", `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickSize(0).tickFormat(d => p.key === "mort" ? fmtInt(d) : (p.key === "prev" ? d + "%" : d))).select(".domain").remove();
      if (pi === panels.length - 1) g.append("g").attr("class", "axis").attr("transform", `translate(0,${y0 + ph})`).call(d3.axisBottom(x).tickValues([2000, 2005, 2010, 2015, 2020, 2025]).tickFormat(d3.format("d")).tickSize(4));
      ["ZWE", "MWI"].forEach(iso => {
        const ser = NAT[p.key][iso];
        g.append("path").attr("class", "band").attr("d", area(y)(ser)).style("fill", COUNTRY[iso].color);
        g.append("path").attr("class", "series").attr("d", line(y)(ser)).style("stroke", COUNTRY[iso].color);
      });
      /* end labels: spread apart when the two series converge, with a leader to the line end */
      const ends = ["ZWE", "MWI"].map(iso => ({ iso, yv: y(NAT[p.key][iso][NY - 1][0]), v: NAT[p.key][iso][NY - 1][0] })).sort((a, b) => a.yv - b.yv);
      const minGap = 14;
      if (ends[1].yv - ends[0].yv < minGap) { const mid = (ends[0].yv + ends[1].yv) / 2; ends[0].ly = mid - minGap / 2; ends[1].ly = mid + minGap / 2; }
      else ends.forEach(e => { e.ly = e.yv; });
      ends.forEach(e => {
        const x0 = x(YEARS[NY - 1]) + 5;
        g.append("path").attr("class", "annot-line").attr("d", `M${x0},${e.yv} L${x0 + 8},${e.ly}`).style("stroke", COUNTRY[e.iso].color).style("stroke-width", 2);
        g.append("text").attr("class", "end-label").attr("x", x0 + 12).attr("y", e.ly).attr("dy", "0.35em").text(`${COUNTRY[e.iso].name} ${p.fmt(e.v)}`);
      });
      /* peak / plateau annotations */
      if (p.key === "mort") {
        const zw = NAT.mort.ZWE.map(v => v[0]), pk = d3.maxIndex(zw);
        g.append("line").attr("class", "annot-line").attr("x1", x(Y0 + pk)).attr("x2", x(Y0 + pk)).attr("y1", y(zw[pk]) - 4).attr("y2", y(p.ymax) + 2);
        g.append("text").attr("class", "annot").attr("x", x(Y0 + pk) + 5).attr("y", y(p.ymax) + 12).text(`Peak ${Y0 + pk}: ${fmtInt(zw[pk])} per 100,000 in Zimbabwe`);
      }
      if (p.key === "prev" && stage >= 4) {
        const mw = NAT.prev.MWI.map(v => v[0]), mi = d3.minIndex(mw);
        /* only when the national series actually turns up after its minimum (it did on the
           unraked bundle; on the GBD-anchored series it keeps falling through 2025) */
        if (mi < NY - 1 && mw[NY - 1] - mw[mi] > 0.05) g.append("rect").attr("x", x(2019)).attr("y", y(p.ymax)).attr("width", x(2025) - x(2019)).attr("height", y(0) - y(p.ymax)).style("fill", "#142027").style("opacity", 0.05);
        if (mi < NY - 1 && mw[NY - 1] - mw[mi] > 0.05) g.append("text").attr("class", "annot").attr("x", x(2019) - 6).attr("y", y(p.ymax) + 14).attr("text-anchor", "end").text(`Malawi bottoms out in ${Y0 + mi} at ${mw[mi].toFixed(1)}% and drifts up`);
      }
    });
    /* legend (2 series -> always present) */
    const lg = svg.append("g").attr("transform", `translate(${m.l},${H - 14})`);
    ["MWI", "ZWE"].forEach((iso, i) => {
      const gg = lg.append("g").attr("transform", `translate(${i * 120},0)`);
      gg.append("line").attr("x1", 0).attr("x2", 16).style("stroke", COUNTRY[iso].color).style("stroke-width", 3);
      gg.append("text").attr("x", 22).attr("dy", "0.35em").text(COUNTRY[iso].name);
    });
    svg.append("text").attr("x", W - m.r).attr("y", H - 14).attr("dy", "0.35em").attr("text-anchor", "end").attr("class", "panel-sub").text("Shaded bands: 95% uncertainty intervals");
    /* crosshair + tooltip */
    const cross = svg.append("line").attr("class", "annot-line").style("opacity", 0).attr("y1", top).attr("y2", H - 44);
    const overlay = svg.append("rect").attr("x", m.l).attr("y", top).attr("width", W - m.l - m.r).attr("height", H - top - 44).style("fill", "transparent");
    overlay.on("pointermove", ev => {
      const [px] = d3.pointer(ev, svg.node());
      const yr = Math.round(Math.max(Y0, Math.min(YEARS[NY - 1], x.invert(px)))), i = yr - Y0;
      cross.attr("x1", x(yr)).attr("x2", x(yr)).style("opacity", 1);
      tip.innerHTML = "";
      const add = (cls, txt) => { const d = document.createElement("div"); d.className = cls; d.textContent = txt; tip.appendChild(d); return d; };
      add("tt-name", String(yr));
      panels.slice(0, stage).forEach(p => {
        add("tt-sub", p.title);
        ["ZWE", "MWI"].forEach(iso => {
          const v = NAT[p.key][iso][i]; if (!v) return;
          const row = add("tt-row"); row.innerHTML = "";
          const k = document.createElement("span"); k.className = "tt-key"; k.style.background = COUNTRY[iso].color;
          const l = document.createElement("span"); l.appendChild(k); l.appendChild(document.createTextNode(COUNTRY[iso].name));
          const r = document.createElement("strong"); r.textContent = p.fmt(v[0]) + (v.length > 2 ? ` (${p.fmt(v[1])}–${p.fmt(v[2])})` : "");
          row.appendChild(l); row.appendChild(r);
        });
      });
      const rct = host.getBoundingClientRect(), sx = rct.width / W;
      tip.style.left = Math.max(130, Math.min(rct.width - 130, x(yr) * sx)) + "px";
      tip.style.top = (ev.clientY - rct.top) + "px"; tip.classList.add("show");
    }).on("pointerleave", () => { cross.style("opacity", 0); tip.classList.remove("show"); });
  }
  render();
  window.addEventListener("resize", () => { if (host.clientWidth !== lastW || host.clientHeight !== lastH) render(); });
  setupScrolly($("#sec-curves"), step => { stage = +step.dataset.curve || 1; render(); });
})();

/* ------------------------------------------------------------------ dumbbell + inequality */
function tableFor(rows, cols) {
  const t = document.createElement("table"); t.className = "data-table";
  const th = t.createTHead().insertRow(); cols.forEach(c => { const h = document.createElement("th"); h.textContent = c.label; th.appendChild(h); });
  const tb = t.createTBody();
  rows.forEach(r => { const tr = tb.insertRow(); cols.forEach(c => { const td = tr.insertCell(); td.textContent = c.get(r); }); });
  return t;
}
$$(".table-toggle").forEach(btn => {
  const wrap = $(`#${btn.dataset.table}-table`);
  btn.setAttribute("aria-controls", wrap.id); btn.setAttribute("aria-expanded", "false");
  btn.onclick = () => {
    wrap.hidden = !wrap.hidden;
    btn.textContent = wrap.hidden ? "Show as table" : "Hide table";
    btn.setAttribute("aria-expanded", String(!wrap.hidden));
  };
});

/* static charts are rebuilt on resize (registered below), so each builder starts from an empty host */
const CHARTS = [];
CHARTS.push(function dumbbell() {
  const host = $("#dumbbell-chart"); if (!host) return;
  host.innerHTML = ""; $("#dumbbell-table").innerHTML = "";
  const i25 = NY - 1, yr = YEARS[i25];
  const rows = D.adm1.map(r => ({ name: r.name, iso: r.iso, p0: r.prev[0], p1: r.prev[i25] })).filter(r => r.p0 != null && r.p1 != null)
    .sort((a, b) => b.p0 - a.p0);
  const W = Math.max(320, host.clientWidth), narrow = W < 480, rowH = 26, m = { t: 30, r: 30, b: 40, l: narrow ? 128 : 150 };
  const H = m.t + rows.length * rowH + m.b;
  const x = d3.scaleLinear().domain([0, Math.ceil(d3.max(rows, d => d.p0) / 5) * 5]).range([m.l, W - m.r]);
  const y = d3.scaleBand().domain(rows.map(d => d.name)).range([m.t, m.t + rows.length * rowH]);
  /* as many axis labels as fit: at phone width the plot is about 170 px wide and thirteen
     labels ran together into one unreadable string */
  const nTicks = Math.max(3, Math.min(8, Math.floor((W - m.l - m.r) / 52)));
  const svg = d3.select(host).append("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img")
    .attr("aria-label", `Chart: HIV prevalence in each province and region in ${Y0} and in ${yr}. The same figures are in the table below.`);
  svg.append("g").attr("class", "grid").selectAll("line").data(x.ticks(nTicks)).join("line").attr("x1", d => x(d)).attr("x2", d => x(d)).attr("y1", m.t).attr("y2", H - m.b);
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${H - m.b + 14})`).call(d3.axisBottom(x).ticks(nTicks).tickFormat(d => d + "%").tickSize(0)).select(".domain").remove();
  svg.append("text").attr("class", "panel-sub").attr("x", W - m.r).attr("y", 12).attr("text-anchor", "end").text(`${narrow ? "Prevalence" : "HIV prevalence, adults 15–49"}: ${Y0} (open) → ${yr} (filled)`);
  const g = svg.append("g").selectAll("g").data(rows).join("g").attr("transform", d => `translate(0,${y(d.name) + rowH / 2})`);
  g.append("line").attr("class", "db-line").attr("x1", d => x(d.p0)).attr("x2", d => x(d.p1)).style("stroke", d => COUNTRY[d.iso].color).style("opacity", 0.5);
  g.append("circle").attr("class", "db-open").attr("cx", d => x(d.p0)).attr("r", 5.5).style("stroke", d => COUNTRY[d.iso].color);
  g.append("circle").attr("class", "dot").attr("cx", d => x(d.p1)).attr("r", 6).style("fill", d => COUNTRY[d.iso].color);
  g.append("text").attr("class", "cat-label").attr("x", m.l - 10).attr("dy", "0.35em").attr("text-anchor", "end").text(d => d.name);
  /* direct labels only on the extremes: above the first row, below the last, so they never run off the right edge */
  const first = rows[0], last = rows[rows.length - 1];
  g.filter(d => d === first).append("text").attr("class", "end-label").attr("x", d => x(d.p0) + 6).attr("y", -10).attr("text-anchor", "end").text(d => `${d.p0.toFixed(1)}% → ${d.p1.toFixed(1)}%`);
  g.filter(d => d === last).append("text").attr("class", "end-label").attr("x", d => x(d.p1) - 6).attr("y", 16).attr("text-anchor", "start").text(d => `${d.p0.toFixed(1)}% → ${d.p1.toFixed(1)}%`);
  const tip = document.createElement("div"); tip.className = "tooltip"; host.appendChild(tip);
  svg.append("g").selectAll("rect").data(rows).join("rect").attr("x", 0).attr("y", d => y(d.name)).attr("width", W).attr("height", rowH).style("fill", "transparent")
    .on("pointerenter pointermove", (ev, d) => {
      g.style("opacity", r => r === d ? 1 : 0.4); tip.innerHTML = "";
      const add = (cls, txt) => { const e = document.createElement("div"); e.className = cls; e.textContent = txt; tip.appendChild(e); };
      add("tt-name", d.name); add("tt-sub", COUNTRY[d.iso].name);
      add("tt-val", `${d.p0.toFixed(1)}% → ${d.p1.toFixed(1)}%`); add("tt-sub", `${(d.p1 - d.p0).toFixed(1)} points · ${Math.round(100 * (d.p1 / d.p0 - 1))}% relative`);
      const rct = host.getBoundingClientRect(), sx = rct.width / W;
      tip.style.left = Math.max(130, Math.min(rct.width - 130, ((x(d.p0) + x(d.p1)) / 2) * sx)) + "px"; tip.style.top = ((y(d.name) + rowH / 2) * sx) + "px"; tip.classList.add("show");
    }).on("pointerleave", () => { g.style("opacity", 1); tip.classList.remove("show"); });
  $("#dumbbell-table").appendChild(tableFor(rows, [
    { label: "Province / region", get: r => r.name }, { label: "Country", get: r => COUNTRY[r.iso].name },
    { label: `Prevalence ${Y0}`, get: r => r.p0.toFixed(1) + "%" }, { label: `Prevalence ${yr}`, get: r => r.p1.toFixed(1) + "%" },
    { label: "Change (points)", get: r => (r.p1 - r.p0).toFixed(1) }, { label: "Relative change", get: r => Math.round(100 * (r.p1 / r.p0 - 1)) + "%" }]));
});

CHARTS.push(function inequality() {
  const host = $("#ineq-chart"); if (!host) return;
  host.innerHTML = "";
  /* ratio of the 90th to the 10th percentile district, per country, per year (central estimates) */
  const series = {};
  ["MWI", "ZWE"].forEach(iso => {
    series[iso] = YEARS.map((y, i) => {
      const v = D.adm2.filter(r => r.iso === iso && r.prev[i] != null).map(r => r.prev[i]).sort(d3.ascending);
      return v.length ? d3.quantile(v, 0.9) / d3.quantile(v, 0.1) : null;
    });
  });
  const W = Math.max(320, host.clientWidth), H = Math.min(300, Math.max(220, W * 0.36)), m = { t: 26, r: 120, b: 32, l: 40 };
  const x = d3.scaleLinear().domain([Y0, YEARS[NY - 1]]).range([m.l, W - m.r]);
  const y = d3.scaleLinear().domain([1, Math.ceil(d3.max(Object.values(series).flat()) * 2) / 2]).range([H - m.b, m.t]);
  const svg = d3.select(host).append("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img")
    .attr("aria-label", `Line chart: ratio of district HIV prevalence at the highest decile to the lowest decile, by year, ${Y0} to ${YEARS[NY - 1]}, for Malawi and Zimbabwe`);
  svg.append("g").attr("class", "grid").selectAll("line").data(y.ticks(5)).join("line").attr("x1", m.l).attr("x2", W - m.r).attr("y1", d => y(d)).attr("y2", d => y(d));
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${H - m.b})`).call(d3.axisBottom(x).tickValues([2000, 2005, 2010, 2015, 2020, 2025]).tickFormat(d3.format("d")).tickSize(4));
  svg.append("g").attr("class", "axis").attr("transform", `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(5).tickFormat(d => d + "×").tickSize(0)).select(".domain").remove();
  svg.append("text").attr("class", "panel-sub").attr("x", m.l).attr("y", 12).text("Highest-decile district ÷ lowest-decile district, HIV prevalence");
  const line = d3.line().x((d, i) => x(Y0 + i)).y(d => y(d)).defined(d => d != null);
  ["ZWE", "MWI"].forEach(iso => {
    svg.append("path").attr("class", "series").attr("d", line(series[iso])).style("stroke", COUNTRY[iso].color);
    const last = series[iso][NY - 1];
    const g = svg.append("g").attr("transform", `translate(${x(YEARS[NY - 1]) + 6},${y(last)})`);
    g.append("line").attr("x1", 0).attr("x2", 8).style("stroke", COUNTRY[iso].color).style("stroke-width", 3);
    g.append("text").attr("class", "end-label").attr("x", 12).attr("dy", "0.35em").text(`${COUNTRY[iso].name} ${last.toFixed(1)}×`);
  });
  const tip = document.createElement("div"); tip.className = "tooltip"; host.appendChild(tip);
  const cross = svg.append("line").attr("class", "annot-line").style("opacity", 0).attr("y1", m.t).attr("y2", H - m.b);
  svg.append("rect").attr("x", m.l).attr("y", m.t).attr("width", W - m.l - m.r).attr("height", H - m.t - m.b).style("fill", "transparent")
    .on("pointermove", ev => {
      const [px] = d3.pointer(ev, svg.node()); const yr = Math.round(Math.max(Y0, Math.min(YEARS[NY - 1], x.invert(px)))), i = yr - Y0;
      cross.attr("x1", x(yr)).attr("x2", x(yr)).style("opacity", 1); tip.innerHTML = "";
      const add = (cls, txt) => { const e = document.createElement("div"); e.className = cls; e.textContent = txt; tip.appendChild(e); return e; };
      add("tt-name", String(yr));
      ["ZWE", "MWI"].forEach(iso => { const row = add("tt-row", ""); const k = document.createElement("span"); k.className = "tt-key"; k.style.background = COUNTRY[iso].color;
        const l = document.createElement("span"); l.appendChild(k); l.appendChild(document.createTextNode(COUNTRY[iso].name)); const r = document.createElement("strong"); r.textContent = series[iso][i].toFixed(2) + "×"; row.appendChild(l); row.appendChild(r); });
      const rct = host.getBoundingClientRect(), sx = rct.width / W;
      tip.style.left = Math.max(110, Math.min(rct.width - 110, x(yr) * sx)) + "px"; tip.style.top = (m.t + 30) * sx + "px"; tip.classList.add("show");
    }).on("pointerleave", () => { cross.style("opacity", 0); tip.classList.remove("show"); });
});

/* ------------------------------------------------------------------ caterpillar */
CHARTS.push(function caterpillar() {
  const host = $("#cat-chart"); if (!host) return;
  host.innerHTML = ""; $("#cat-table").innerHTML = "";
  const yr = YEARS[NY - 1];
  const rows = D.adm2.map(r => { const t = r.inc[NY - 1]; return t ? { name: r.name, iso: r.iso, adm1: r.adm1Name, m: t[0], l: t[1], u: t[2] } : null; }).filter(Boolean)
    .sort((a, b) => b.m - a.m);
  /* top margin holds two rows, the axis title and then the tick labels: on one row the title
     sat on top of the "0.5" and "0.6" labels */
  const W = Math.max(320, host.clientWidth), rowH = 12, m = { t: 46, r: 24, b: 30, l: 108 };
  const H = m.t + rows.length * rowH + m.b;
  const x = d3.scaleLinear().domain([0, Math.min(2.6, d3.max(rows, d => d.u))]).range([m.l, W - m.r]).nice();
  const y = d3.scaleBand().domain(rows.map(d => d.name)).range([m.t, m.t + rows.length * rowH]);
  const nTicks = Math.max(3, Math.min(6, Math.floor((W - m.l - m.r) / 56)));
  const svg = d3.select(host).append("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img")
    .attr("aria-label", `Chart: estimated new HIV infections per 100 adults in ${yr} for all ${rows.length} districts, ranked, with 95% uncertainty intervals. The same figures are in the table below.`);
  svg.append("g").attr("class", "grid").selectAll("line").data(x.ticks(nTicks)).join("line").attr("x1", d => x(d)).attr("x2", d => x(d)).attr("y1", m.t).attr("y2", H - m.b);
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${m.t - 6})`).call(d3.axisTop(x).ticks(nTicks).tickSize(0)).select(".domain").remove();
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${H - m.b + 6})`).call(d3.axisBottom(x).ticks(nTicks).tickSize(0)).select(".domain").remove();
  svg.append("text").attr("class", "panel-sub").attr("x", W - m.r).attr("y", 10).attr("text-anchor", "end").text(`New infections per 100 adults, ${yr}`);
  const g = svg.append("g").selectAll("g").data(rows).join("g").attr("transform", d => `translate(0,${y(d.name) + rowH / 2})`);
  g.append("line").attr("class", "whisker").attr("x1", d => x(d.l)).attr("x2", d => x(Math.min(d.u, x.domain()[1]))).style("stroke", d => COUNTRY[d.iso].color).style("opacity", 0.55);
  g.append("circle").attr("class", "dot").attr("cx", d => x(d.m)).attr("r", 4).style("fill", d => COUNTRY[d.iso].color);
  g.append("text").attr("class", "cat-label").attr("x", m.l - 8).attr("dy", "0.35em").attr("text-anchor", "end").text(d => d.name);
  g.filter(d => d.u > x.domain()[1]).append("text").attr("class", "panel-sub").attr("x", W - m.r + 2).attr("dy", "0.35em").text("→");
  /* hit rows */
  const tip = document.createElement("div"); tip.className = "tooltip"; host.appendChild(tip);
  const hit = svg.append("g").selectAll("rect").data(rows).join("rect").attr("x", 0).attr("y", d => y(d.name)).attr("width", W).attr("height", rowH).style("fill", "transparent");
  hit.on("pointerenter pointermove", (ev, d) => {
    g.style("opacity", r => r === d ? 1 : 0.35);
    tip.innerHTML = "";
    const add = (cls, txt) => { const e = document.createElement("div"); e.className = cls; e.textContent = txt; tip.appendChild(e); };
    add("tt-name", d.name); add("tt-sub", `${d.adm1} · ${COUNTRY[d.iso].name}`);
    add("tt-val", `${d.m.toFixed(2)} per 100`); add("tt-sub", `95% UI ${d.l.toFixed(2)} – ${d.u.toFixed(2)} · ${yr}`);
    const rct = host.getBoundingClientRect(), sx = rct.width / W;
    tip.style.left = Math.max(130, Math.min(rct.width - 130, x(d.m) * sx)) + "px";
    tip.style.top = ((y(d.name) + rowH / 2) * sx) + "px"; tip.classList.add("show");
  }).on("pointerleave", () => { g.style("opacity", 1); tip.classList.remove("show"); });
  $("#cat-table").appendChild(tableFor(rows, [
    { label: "District", get: r => r.name }, { label: "Country", get: r => COUNTRY[r.iso].name },
    { label: `Incidence ${yr} (per 100)`, get: r => r.m.toFixed(2) }, { label: "Lower", get: r => r.l.toFixed(2) }, { label: "Upper", get: r => r.u.toFixed(2) }]));
});

/* ------------------------------------------------------------------ quadrant scatter */
CHARTS.push(function quadrant() {
  const host = $("#quad-chart"); if (!host) return;
  host.innerHTML = ""; $("#quad-table").innerHTML = "";
  const yr = YEARS[NY - 1], i = NY - 1;
  const natl = { MWI: { prev: NAT.prev.MWI[i][0], art: NAT.art.MWI[i][0] }, ZWE: { prev: NAT.prev.ZWE[i][0], art: NAT.art.ZWE[i][0] } };
  const rows = D.adm2.map(r => ({ name: r.name, iso: r.iso, adm1: r.adm1Name, prev: r.prev[i], art: r.art[i], vls: r.vls[i] }))
    .filter(r => r.prev != null && r.art != null);
  /* "at or above": district and national prevalence are stored to one decimal, and a tie there
     (Chitungwiza and Wedza at Zimbabwe's 8.6 in the December 2026 bundle; unrounded national 8.553)
     is almost always a district above the national value */
  rows.forEach(r => { r.priority = r.prev >= natl[r.iso].prev && r.art < natl[r.iso].art; });
  const W = Math.max(320, host.clientWidth), H = Math.min(560, Math.max(380, W * 0.6));
  const m = { t: 28, r: 24, b: 44, l: 52 };
  const x = d3.scaleLinear().domain([d3.min(rows, d => d.prev) - 1, d3.max(rows, d => d.prev) + 1]).range([m.l, W - m.r]).nice();
  const y = d3.scaleLinear().domain([d3.min(rows, d => d.art) - 2, d3.max(rows, d => d.art) + 2]).range([H - m.b, m.t]).nice();
  const narrow = W < 520;
  const svg = d3.select(host).append("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("role", "img")
    .attr("aria-label", `Scatter plot: HIV prevalence against ART coverage for each district in ${yr}, with each country's national values marked. The same figures are in the table below.`);
  svg.append("g").attr("class", "grid").selectAll("line").data(y.ticks(6)).join("line").attr("x1", m.l).attr("x2", W - m.r).attr("y1", d => y(d)).attr("y2", d => y(d));
  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${H - m.b})`).call(d3.axisBottom(x).ticks(narrow ? 5 : 8).tickFormat(d => d + "%").tickSize(4));
  svg.append("g").attr("class", "axis").attr("transform", `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(6).tickFormat(d => d + "%").tickSize(0)).select(".domain").remove();
  svg.append("text").attr("class", "panel-sub").attr("x", W - m.r).attr("y", H - 8).attr("text-anchor", "end").text(`HIV prevalence, adults 15–49, ${yr} →`);
  svg.append("text").attr("class", "panel-sub").attr("x", m.l).attr("y", 14).text(`↑ ART coverage among people living with HIV, ${yr}`);
  /* boxes are [x0, y0, x1, y1] in chart px; text widths are estimated from the character count */
  const hits = (b, o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1];
  const dotBox = d => { const r = (d.priority ? 6 : 4.5) + 1; return [x(d.prev) - r, y(d.art) - r, x(d.prev) + r, y(d.art) + r]; };
  const dotsUnder = b => rows.filter(d => hits(b, dotBox(d))).length;
  const taken = [];                      // label boxes already placed
  const capW = 7.4;                      // one upper-case .quad-label character
  ["MWI", "ZWE"].forEach(iso => {
    const other = iso === "MWI" ? "ZWE" : "MWI", c = COUNTRY[iso].color, who = COUNTRY[iso].name + (narrow ? "" : " national");
    /* the two prevalence lines sit close: label them on opposite, outward sides */
    const leftSide = natl[iso].prev < natl[other].prev || (natl[iso].prev === natl[other].prev && iso === "MWI");
    svg.append("line").attr("class", "quad-line").attr("x1", x(natl[iso].prev)).attr("x2", x(natl[iso].prev)).attr("y1", m.t).attr("y2", H - m.b).style("stroke", c).style("opacity", 0.55);
    svg.append("line").attr("class", "quad-line").attr("x1", m.l).attr("x2", W - m.r).attr("y1", y(natl[iso].art)).attr("y2", y(natl[iso].art)).style("stroke", c).style("opacity", 0.55);
    const vTxt = `${who} ${natl[iso].prev.toFixed(1)}%`, vx = x(natl[iso].prev) + (leftSide ? -5 : 5), vw = vTxt.length * capW;
    svg.append("text").attr("class", "quad-label").attr("x", vx).attr("y", m.t + 10).attr("text-anchor", leftSide ? "end" : "start").text(vTxt);
    taken.push(leftSide ? [vx - vw, m.t, vx, m.t + 14] : [vx, m.t, vx + vw, m.t + 14]);
    /* the coverage label goes at whichever end of its line has fewer dots under it */
    const hTxt = `${who} ART ${natl[iso].art.toFixed(1)}%`, hw = hTxt.length * capW, hy = y(natl[iso].art) - 4;
    const atLeft = [m.l + 4, hy - 11, m.l + 4 + hw, hy + 3], atRight = [W - m.r - 4 - hw, hy - 11, W - m.r - 4, hy + 3];
    const right = dotsUnder(atRight) < dotsUnder(atLeft);
    svg.append("text").attr("class", "quad-label").attr("x", right ? W - m.r - 4 : m.l + 4).attr("y", hy).attr("text-anchor", right ? "end" : "start").text(hTxt);
    taken.push(right ? atRight : atLeft);
  });
  /* label the priority districts plus the extremes. Each name goes right of its dot if that
     slot is clear, else left, else a line or two above or below with a leader. "Clear" means
     no other dot and no other label underneath; if no slot is that clean, only the labelled
     dots are avoided. (Stacking the names downward from each dot's right, as before, put
     "Marondera" on top of Chirumhanzu's dot.) */
  const pri = rows.filter(d => d.priority);
  const zwe = rows.filter(d => d.iso === "ZWE");
  const extremes = [d3.least(rows, d => d.art), d3.greatest(zwe, d => d.art), d3.greatest(rows, d => d.prev), d3.least(rows, d => d.prev)];
  /* on a phone the plot is about 270 px wide: a dozen names in one corner cannot be kept apart,
     so only the four furthest below their national line are named there (the paragraph above
     lists them all, and so does the table) */
  const priLab = narrow && pri.length > 4 ? pri.slice().sort((a, b) => (a.art - natl[a.iso].art) - (b.art - natl[b.iso].art)).slice(0, 4) : pri;
  const lab = [...new Set(priLab.concat(extremes).filter(Boolean))];
  const lineH = 13, inPlot = b => b[0] >= m.l + 2 && b[2] <= W - 2 && b[1] >= m.t && b[3] <= H - m.b;
  lab.forEach(d => {
    const px = x(d.prev), py = y(d.art), gap = (d.priority ? 6 : 4.5) + 4, w = d.name.length * 6.3 + 4;
    const cands = [];
    [0, lineH, -lineH, 2 * lineH, -2 * lineH, 3 * lineH, -3 * lineH].forEach(dy => { cands.push({ a: "start", x: px + gap, y: py + dy }); cands.push({ a: "end", x: px - gap, y: py + dy }); });
    const box = c => c.a === "start" ? [c.x, c.y - lineH / 2, c.x + w, c.y + lineH / 2] : [c.x - w, c.y - lineH / 2, c.x, c.y + lineH / 2];
    const clear = (b, dotsToAvoid) => inPlot(b) && !taken.some(o => hits(b, o)) && !dotsToAvoid.some(o => o !== d && hits(b, dotBox(o)));
    d.lab = cands.find(c => clear(box(c), rows)) || cands.find(c => clear(box(c), lab)) || cands[0];
    taken.push(box(d.lab));
  });
  svg.append("g").selectAll("line").data(lab.filter(d => Math.abs(d.lab.y - y(d.art)) > 1)).join("line").attr("class", "annot-line")
    .attr("x1", d => x(d.prev)).attr("y1", d => y(d.art)).attr("x2", d => d.lab.x + (d.lab.a === "start" ? -2 : 2)).attr("y2", d => d.lab.y).style("opacity", 0.45);
  const dots = svg.append("g").selectAll("circle").data(rows).join("circle").attr("class", d => "dot" + (d.priority ? "" : " dim"))
    .attr("cx", d => x(d.prev)).attr("cy", d => y(d.art)).attr("r", d => d.priority ? 6 : 4.5).style("fill", d => COUNTRY[d.iso].color);
  svg.append("g").selectAll("text").data(lab).join("text").attr("class", "cat-label halo")
    .attr("x", d => d.lab.x).attr("y", d => d.lab.y).attr("text-anchor", d => d.lab.a).attr("dy", "0.35em").text(d => d.name);
  /* how coverage tracks burden within each country (Pearson r across its districts) */
  const corr = set => {
    const mx = d3.mean(set, d => d.prev), my = d3.mean(set, d => d.art);
    return d3.sum(set, d => (d.prev - mx) * (d.art - my)) / Math.sqrt(d3.sum(set, d => (d.prev - mx) ** 2) * d3.sum(set, d => (d.art - my) ** 2));
  };
  const mwi = rows.filter(d => d.iso === "MWI");
  const mwiArt = d3.extent(mwi, d => d.art), zweArt = d3.extent(zwe, d => d.art);
  const qe = $("#quad-exceptions"); if (qe) qe.textContent = pri.length ? pri.map(d => d.name).join(", ") : "none";
  const qn = $("#quad-n"); if (qn) qn.textContent = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"][pri.length] || String(pri.length);
  const qx = $("#quad-n-noun"); if (qx) qx.textContent = pri.length === 1 ? "exception" : "exceptions";
  const zweAbove = zwe.filter(d => d.prev >= natl.ZWE.prev), zweAboveOk = zweAbove.filter(d => d.art >= natl.ZWE.art);
  const qa = $("#quad-above-n"); if (qa) qa.textContent = String(zweAbove.length);
  const qo = $("#quad-above-ok"); if (qo) qo.textContent = String(zweAboveOk.length);
  const gradient = set => {
    const r = corr(set), rTxt = r.toFixed(2).replace("-", "−");
    return r >= 0.3 ? `coverage rises with prevalence (r = ${rTxt})` : r <= -0.3 ? `coverage falls as prevalence rises (r = ${rTxt})` : `coverage bears little relation to prevalence (r = ${rTxt})`;
  };
  /* the exceptions themselves are named in the paragraph above the chart (#quad-exceptions),
     so this note carries only what that paragraph does not say */
  $("#quad-count").textContent = `Across Zimbabwe's ${zwe.length} districts, where coverage runs from ${zweArt[0].toFixed(0)}% to ${zweArt[1].toFixed(0)}%, ${gradient(zwe)}. Across Malawi's ${mwi.length}, from ${mwiArt[0].toFixed(0)}% to ${mwiArt[1].toFixed(0)}%, ${gradient(mwi)}.`;
  /* nearest-point hover */
  const tip = document.createElement("div"); tip.className = "tooltip"; host.appendChild(tip);
  const delaunay = d3.Delaunay.from(rows, d => x(d.prev), d => y(d.art));
  svg.append("rect").attr("x", m.l).attr("y", m.t).attr("width", W - m.l - m.r).attr("height", H - m.t - m.b).style("fill", "transparent")
    .on("pointermove", ev => {
      const [px, py] = d3.pointer(ev, svg.node()); const d = rows[delaunay.find(px, py)]; if (!d) return;
      dots.style("stroke", r => r === d ? "#142027" : null).style("stroke-width", r => r === d ? 2 : null);
      tip.innerHTML = "";
      const add = (cls, txt) => { const e = document.createElement("div"); e.className = cls; e.textContent = txt; tip.appendChild(e); };
      add("tt-name", d.name); add("tt-sub", `${d.adm1} · ${COUNTRY[d.iso].name}${d.priority ? " · national-or-higher burden, below-national coverage" : ""}`);
      add("tt-val", `Prevalence ${d.prev.toFixed(1)}%`); add("tt-sub", `ART coverage ${d.art.toFixed(1)}% · suppressed, of those on treatment ${d.vls == null ? "—" : d.vls.toFixed(1) + "%"}`);
      const rct = host.getBoundingClientRect(), sx = rct.width / W;
      tip.style.left = Math.max(130, Math.min(rct.width - 130, x(d.prev) * sx)) + "px"; tip.style.top = (y(d.art) * sx) + "px"; tip.classList.add("show");
    }).on("pointerleave", () => { dots.style("stroke", null).style("stroke-width", null); tip.classList.remove("show"); });
  $("#quad-table").appendChild(tableFor(rows.slice().sort((a, b) => b.prev - a.prev), [
    { label: "District", get: r => r.name }, { label: "Country", get: r => COUNTRY[r.iso].name },
    { label: `Prevalence ${yr}`, get: r => r.prev.toFixed(1) + "%" }, { label: "ART coverage", get: r => r.art.toFixed(1) + "%" },
    { label: "Suppressed, of those on treatment", get: r => r.vls == null ? "—" : r.vls.toFixed(1) + "%" }, { label: "National-or-higher burden, below-national ART", get: r => r.priority ? "yes" : "" }]));
});

CHARTS.forEach(f => f());
(function rebuildOnResize() {
  let lastW = window.innerWidth, timer = null;
  window.addEventListener("resize", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (Math.abs(window.innerWidth - lastW) < 60) return;   // ignore scrollbar / toolbar jitter
      lastW = window.innerWidth; CHARTS.forEach(f => f());
    }, 250);
  });
})();

/* ------------------------------------------------------------------ text fills */
(function fills() {
  /* districts against the UNAIDS epidemic-transition benchmark (IPR >= 3) in the latest
     year, from the EPP draws: central estimate, and how many draws sit above 3 */
  const i25 = NY - 1;
  const num = x => (typeof x === "number" && isFinite(x)) ? x : null;
  const rows = D.adm2.map(r => {
    const t = Array.isArray(r.ipr && r.ipr[i25]) ? r.ipr[i25] : null;
    const p = num(r.pipr && r.pipr[i25]);
    return t ? { name: r.name, iso: r.iso, v: t[0], lo: t[1], hi: t[2], pAbove: p == null ? null : 100 - p } : null;
  }).filter(Boolean);
  const fmtRow = r => `${r.name} ${fx(r.v, 1)}`;
  const above    = rows.filter(r => r.v >= 3).sort((a, b) => b.v - a.v);
  const robust   = rows.filter(r => r.pAbove != null && r.pAbove >= 80).sort((a, b) => b.pAbove - a.pAbove);
  const possible = rows.filter(r => r.pAbove != null && r.pAbove >= 50 && r.pAbove < 80).sort((a, b) => b.pAbove - a.pAbove);
  const put = (sel, txt) => { const el = $(sel); if (el) el.textContent = txt; };
  put("#ipr-count", String(above.length)); put("#ipr-list", above.map(fmtRow).join(", "));
  const pct = r => `${r.name} (${Math.round(r.pAbove)}%)`;
  put("#ipr-robust-count", String(robust.length)); put("#ipr-robust-list", robust.map(pct).join(", "));
  put("#ipr-possible-count", String(possible.length)); put("#ipr-possible-list", possible.map(pct).join(", "));
  /* whole sentences, so a count of zero still reads well */
  put("#ipr-robust", robust.length === 0 ? "No district clears the bar with confidence, with at least four draws in five above 3."
    : `${robust.length === 1 ? "Only 1 district clears" : robust.length + " districts clear"} the bar with confidence, with the share of draws above 3 in brackets: ${robust.map(pct).join(", ")}.`);
  const words = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
  put("#ipr-possible", possible.length === 0 ? "In no other district are at least half of the draws above 3."
    : `In ${(words[possible.length] || String(possible.length)).toLowerCase()} district${possible.length === 1 ? "" : "s"} at least half of the draws are above 3 (share in brackets): ${possible.map(pct).join(", ")}.`);
  const zwe = rows.filter(r => r.iso === "ZWE"), zweMax = d3.greatest(zwe, r => r.v);
  put("#ipr-zwe-n-below", String(zwe.filter(r => r.v < 3).length));
  if (zweMax) { put("#ipr-zwe-max-name", zweMax.name); put("#ipr-zwe-max", fx(zweMax.v, 1)); }
  ["MWI", "ZWE"].forEach(iso => {
    const nat = D.national, t = nat.ipr && nat.ipr[iso] && Array.isArray(nat.ipr[iso][i25]) ? nat.ipr[iso][i25] : null;
    if (t) { put(`#ipr-nat-${iso}`, fx(t[0], 1)); put(`#ipr-nat-ui-${iso}`, `${fx(t[1], 1)}–${fx(t[2], 1)}`); }
    const p = nat.pipr && nat.pipr[iso] ? num(nat.pipr[iso][i25]) : null;
    if (p != null) put(`#ipr-p-${iso}`, String(Math.round(p)));
    const mp = nat.mpr && nat.mpr[iso] ? nat.mpr[iso] : null;
    if (mp && Array.isArray(mp[i25])) put(`#mpr-nat-${iso}`, fx(mp[i25][0], 1));
    const i03 = YEARS.indexOf(2003);
    if (mp && i03 >= 0 && Array.isArray(mp[i03])) put(`#mpr-nat03-${iso}`, fx(mp[i03][0], 1));
  });
  /* epidemic-control threshold: P(incidence < 1 per 1,000 adults), % of EPP draws,
     nationally and as the count of districts at >= 90% (latest year and 2021) */
  const i21 = YEARS.indexOf(2021);
  const pinAt = (r, i) => num(r.pinc1 && r.pinc1[i]);
  const n90 = (iso, i) => D.adm2.filter(r => r.iso === iso && pinAt(r, i) != null && pinAt(r, i) >= 90);
  ["MWI", "ZWE"].forEach(iso => {
    const s = D.national.pinc1 && D.national.pinc1[iso], p = s ? num(s[i25]) : null;
    if (p != null) put(`#pinc1-nat-${iso}`, String(Math.round(p)));
    const ni = D.national.inc && D.national.inc[iso] ? D.national.inc[iso][i25] : null;
    if (ni) put(`#inc1000-nat-${iso}`, ((Array.isArray(ni) ? ni[0] : ni) * 10).toFixed(1));
    const d25 = n90(iso, i25);
    put(`#pinc1-n90-${iso}`, String(d25.length));
    put(`#pinc1-ndist-${iso}`, String(D.adm2.filter(r => r.iso === iso).length));
    put(`#pinc1-list-${iso}`, d25.map(r => r.name).sort().join(", "));
    if (i21 >= 0) put(`#pinc1-n90-${iso}-2021`, String(n90(iso, i21).length));
  });
  /* across-district coefficient of variation (prep_prob_layers.R -> story.cv): the
     unweighted SD / mean of district values inside each draw, and P(CV rose since 2010) */
  const cv = D.cv && D.cv.countries ? D.cv : null;
  if (cv) ["MWI", "ZWE"].forEach(iso => {
    const yrs = cv.years, j0 = yrs.indexOf(2010), jN = yrs.length - 1;
    [["inc", "cv-inc"], ["prev", "cv-prev"], ["art", "cv-art"]].forEach(([k, pre]) => {
      const c = cv.countries[iso] && cv.countries[iso][k]; if (!c || j0 < 0) return;
      put(`#${pre}-${iso}-2010`, fx(c.mean[j0], 2)); put(`#${pre}-${iso}-2025`, fx(c.mean[jN], 2));
      put(`#${pre}-p-${iso}`, String(Math.round(100 * c.p_rose[jN])));
    });
    const c = cv.countries[iso] && cv.countries[iso].inc;
    if (c) put(`#cv-p-${iso}`, String(Math.round(100 * c.p_rose[jN])));
  });
  /* highest-decile ÷ lowest-decile district prevalence (same series as the inequality chart) */
  const decile = (iso, i) => { const v = D.adm2.filter(r => r.iso === iso && r.prev[i] != null).map(r => r.prev[i]).sort(d3.ascending); return v.length ? d3.quantile(v, 0.9) / d3.quantile(v, 0.1) : null; };
  ["MWI", "ZWE"].forEach(iso => {
    const a = decile(iso, 0), b = decile(iso, i25);
    /* one decimal: district prevalence is stored to one decimal, so a second would be false precision */
    if (a != null) put(`#ineq-${iso}-2000`, fx(a, 1) + "×"); if (b != null) put(`#ineq-${iso}-2025`, fx(b, 1) + "×");
    const all = YEARS.map((y, i) => decile(iso, i)), mi = d3.maxIndex(all);
    if (mi >= 0) { put(`#ineq-${iso}-peak`, fx(all[mi], 1) + "×"); put(`#ineq-${iso}-peak-year`, String(YEARS[mi])); }
  });
  const os = D.obsSummary;
  if (os) {
    const byKind = Object.fromEntries((os.byKind || []).map(k => [k.kind, k]));
    if ($("#obs-total")) $("#obs-total").textContent = fmtInt(os.rows);
    if ($("#obs-sources")) $("#obs-sources").textContent = String(os.sources);
    if ($("#obs-people")) $("#obs-people").textContent = fmtInt(os.sampleN);
    if ($("#obs-survey-rounds") && byKind.survey) $("#obs-survey-rounds").textContent = String(byKind.survey.sources);
  }
  /* the "Runs: ..." line under the methods note was removed on 2026-12-12 (review); the run ids
     are still in story_data.json under `runs` */
})();

const loading = $("#loading"); if (loading) loading.classList.add("hidden");
})().catch(err => {
  console.error(err);
  const l = document.getElementById("loading");
  if (l) l.textContent = "Could not load the story data. Run prep/prep_story.R first. (" + err.message + ")";
});
