import { initStore, isDemo } from './store.js';
import { ALLOWED_EMAILS, APP_NAME, PERSONAS, EMAIL_PERSONA } from './config.js';
import * as U from './utils.js';

const { esc, norm, isAhorro } = U;
const $ = (s, r = document) => r.querySelector(s);
const view = $('#view');
const sheetWrap = $('#sheetWrap');
const sheetBody = $('#sheetBody');
const now = new Date();
const CHART_JS = window.__CHART_JS__ || 'js/vendor/chart.umd.min.js';
const PROTO = !!window.__PROTO__;

// Preferencias de este celular (filtro por persona, grupos abiertos, modo discreto)
function pref(k, def) { try { const v = localStorage.getItem('gp_' + k); return v === null ? def : JSON.parse(v); } catch { return def; } }
function setPref(k, v) { try { localStorage.setItem('gp_' + k, JSON.stringify(v)); } catch {} }

// ------------------------------------------------------------------ estado
const S = {
  user: null, loginMsg: '',
  tab: 'inicio', mode: 'mes', anchor: new Date(),
  txs: [], cats: [], txLoaded: false, year: null, cierres: new Map(), cierresLoaded: false,
  hist: { year: now.getFullYear(), month: now.getMonth(), q: '', cats: new Set(), tipo: 'todo' },
  graf: { year: now.getFullYear(), donutMonth: -1 },
  cuentas: [], movs: [], ctaTxs: [], ctaLoaded: false, movLoaded: false, ctaTxsLoaded: false,
  recs: [], recLoaded: false, metas: [], metaLoaded: false, deudas: [], plan: null,
  persona: pref('persona', 'todos'), yo: pref('yo', ''), open: new Set(pref('open', [])), pendOpen: false, discreto: pref('discreto', false),
};
let store, unsubTx = null, unsubCat = null, unsubCie = null, charts = [], pendingImport = null, importKind = null;
let unsubCta = null, unsubMov = null, unsubCtaTx = null, ctaSince = null, unsubRec = null, unsubMet = null, unsubDeu = null, unsubPlan = null;

// Modo discreto: oculta todos los montos de la app.
// Tema: automático (como el celular), claro u oscuro. Cada dispositivo recuerda el suyo.
const TEMAS = { auto: 'Automático', light: 'Claro', dark: 'Oscuro' };
function aplicarTema() {
  const t = TEMAS[pref('tema', 'auto')] ? pref('tema', 'auto') : 'auto', r = document.documentElement;
  if (t === 'auto') r.removeAttribute('data-theme'); else r.dataset.theme = t;
  const oscuro = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', oscuro ? '#0e1018' : '#4f46e5');
}
aplicarTema();
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', aplicarTema);
function money(n) { return S.discreto ? '$ •••' : U.money(n); }
function moneyShort(n) { return S.discreto ? '•••' : U.moneyShort(n); }
const EYE = '<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24"><path d="M3 3l18 18"/><path d="M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
function syncEye() {
  const b = $('#eyeBtn'); if (!b) return;
  b.innerHTML = S.discreto ? EYE_OFF : EYE;
  b.setAttribute('aria-label', S.discreto ? 'Mostrar montos' : 'Ocultar montos');
  b.classList.toggle('on', S.discreto);
}
function toggleDiscreto() {
  S.discreto = !S.discreto; setPref('discreto', S.discreto); syncEye(); render();
  toast(S.discreto ? 'Montos ocultos' : 'Montos visibles');
}

// ------------------------------------------------------------------ helpers
const allowed = (email) => isDemo || !ALLOWED_EMAILS?.length || ALLOWED_EMAILS.some((e) => e.toLowerCase() === String(email || '').toLowerCase());
const sum = (arr, f = (x) => x) => arr.reduce((a, x) => a + (Number(f(x)) || 0), 0);
const byDateDesc = (a, b) => b.fecha.localeCompare(a.fecha) || String(b.id).localeCompare(String(a.id));
const weeklyGoal = (c) => (c.metaSemanal > 0 ? c.metaSemanal : (c.metaMensual > 0 ? U.round2(c.metaMensual * 12 / 52) : 0));
const goalFor = (c, g = 'casa') => (S.mode === 'mes' ? metaMes(c, g) : metaSem(c, g));
const pct = (real, goal) => (goal > 0 ? Math.min(100, (real / goal) * 100) : real > 0 ? 100 : 0);

function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg; t.className = `toast show ${kind}`;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.className = 'toast'), 2600);
}
function fail(e) {
  console.error(e);
  toast(e?.code === 'permission-denied' ? 'Esta cuenta no tiene acceso. Pide que agreguen tu correo a las reglas.' : (e?.message || String(e)), 'bad');
}

// Categorías configuradas + las que aparecen en movimientos pero no están configuradas.
function catList() {
  const map = new Map();
  S.cats.forEach((c) => map.set(norm(c.nombre), { ...c, configured: true }));
  S.txs.forEach((t) => {
    const k = norm(t.categoria);
    if (!map.has(k)) map.set(k, { nombre: t.categoria, metaMensual: 0, metaSemanal: 0, configured: false });
  });
  return [...map.values()].sort((a, b) =>
    (isAhorro(a.nombre) - isAhorro(b.nombre)) || ((a.orden ?? 9e15) - (b.orden ?? 9e15)) || a.nombre.localeCompare(b.nombre, 'es'));
}

function periodRange() {
  if (S.mode === 'mes') {
    const a = S.anchor, y = a.getFullYear(), m = a.getMonth();
    return { from: U.toISO(new Date(y, m, 1)), to: U.toISO(new Date(y, m + 1, 0)), label: `${U.MESES[m]} ${y}` };
  }
  const s = U.startOfWeek(S.anchor), e = U.addDays(s, 6);
  return { from: U.toISO(s), to: U.toISO(e), label: `${s.getDate()} ${U.MES_CORTO[s.getMonth()]} – ${e.getDate()} ${U.MES_CORTO[e.getMonth()]} ${e.getFullYear()}` };
}
const inRange = (t, r) => t.fecha >= r.from && t.fecha <= r.to;

function yearOptions(sel) {
  const ys = []; const top = now.getFullYear();
  for (let y = top; y >= Math.min(top - 5, sel); y--) ys.push(y);
  return ys.map((y) => `<option value="${y}" ${y === sel ? 'selected' : ''}>${y}</option>`).join('');
}

// Escucha solo el año que se está viendo (± 1 semana para semanas que cruzan de año).
function yearForTab() {
  if (S.tab === 'historial') return S.hist.year;
  if (S.tab === 'cuentas') return now.getFullYear();
  return S.mode === 'anio' ? S.graf.year : S.anchor.getFullYear();
}
function ensureYear() {
  const y = yearForTab();
  if (y === S.year) return;
  S.year = y; S.txLoaded = false; S.txs = []; S.loadErr = null; S.slow = false;
  unsubTx?.();
  unsubTx = store.watchRange(`${y - 1}-12-24`, `${y + 1}-01-07`, (txs) => { S.txs = txs.filter((t) => !isAhorro(t.categoria)); S.txLoaded = true; S.loadErr = null; render(); },
    (e) => { S.loadErr = e; fail(e); render(); });
  clearTimeout(ensureYear.t);
  ensureYear.t = setTimeout(() => { if (!S.txLoaded) { S.slow = true; render(); } }, 10000);
}

// ------------------------------------------------------------------ hoja inferior (modal)
let sheetOpen = false;
function openSheet(html) {
  sheetBody.innerHTML = html;
  sheetBody.querySelectorAll('input:not([type=date]):not([type=file])').forEach((i) => { i.enterKeyHint = 'done'; });
  $('.sheet').scrollTop = 0;
  if (!sheetOpen) {
    sheetOpen = true; sheetWrap.hidden = false;
    requestAnimationFrame(() => sheetWrap.classList.add('open'));
    try { history.pushState({ sheet: 1 }, ''); } catch {} // el botón "atrás" del celular cierra la hoja
  }
}
function closeSheet(fromPop = false) {
  if (!sheetOpen) return;
  sheetOpen = false; sheetWrap.classList.remove('open');
  setTimeout(() => { if (!sheetOpen) { sheetWrap.hidden = true; sheetBody.innerHTML = ''; } }, 220);
  if (!fromPop && history.state?.sheet) history.back();
}
addEventListener('popstate', () => closeSheet(true));
// En el teclado, "Listo" solo lo cierra para ver el resto del formulario (no guarda ni salta de campo).
sheetBody.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); e.target.blur(); }
});

// ---- Plan de aportaciones: cuánto pone cada quien a la casa, al ahorro mutuo y a su ahorro personal.
const RUBROS = { casa: 'Casa', mutuo: 'Ahorro mutuo', personal: 'Su ahorro personal', gustos: 'Gustos' };
const planPct = (p) => (S.plan ? (p === 'el' ? S.plan.pctEl : 100 - S.plan.pctEl) / 100 : 0);
const planMes = (p, r) => U.round2((Number(S.plan?.[r]) || 0) * planPct(p));
const planSem = (p, r) => U.round2(planMes(p, r) * 12 / 52);
const planDest = (p, r) => (r === 'casa' ? S.plan?.ctaCasa : r === 'mutuo' ? S.plan?.ctaMutuo : r === 'personal' ? S.plan?.[p === 'el' ? 'ctaPerEl' : 'ctaPerElla'] : '');
// Lo aportado en el mes: transferencias desde cuentas de esa persona al destino; en la casa, también
// lo que pagó de gastos de la casa con sus propias cuentas (así cuentan los vales y el súper que alguien pagó).
function aportado(p, key) {
  const en = (f) => f?.startsWith(key + '-'), mia = (id) => ctaById(id)?.titular === p;
  const trf = (dest) => (dest ? sum(S.movs.filter((m) => m.tipo === 'transferencia' && en(m.fecha) && m.aId === dest && mia(m.deId) && m.deId !== dest), (m) => m.monto) : 0);
  const casaGastos = sum(S.txs.concat(S.ctaTxs).filter((t, i, arr) => arr.findIndex((x) => x.id === t.id) === i)
    .filter((t) => en(t.fecha) && grupoTx(t) === 'casa' && t.cuentaId && t.cuentaId !== S.plan?.ctaCasa && mia(t.cuentaId)), (t) => t.cantidad);
  return { casa: U.round2(trf(S.plan?.ctaCasa) + casaGastos), mutuo: U.round2(trf(S.plan?.ctaMutuo)), personal: U.round2(trf(planDest(p, 'personal'))) };
}
const RUBROS_AP = ['casa', 'mutuo', 'personal'];
function planAvance(p, key = monthKey(new Date())) {
  const ap = aportado(p, key), meta = Object.fromEntries(RUBROS_AP.map((r) => [r, planMes(p, r)]));
  const tot = sum(RUBROS_AP, (r) => meta[r]), hecho = sum(RUBROS_AP, (r) => Math.min(ap[r], meta[r]));
  return { ap, meta, pct: tot ? Math.round((hecho / tot) * 100) : 0, falta: U.round2(sum(RUBROS_AP, (r) => Math.max(0, meta[r] - ap[r]))) };
}
function planBloque() {
  if (!S.plan) {
    return grpBloque('plan', grpHead('plan', 'Plan de aportaciones', null, 'Cuánto pone cada quien a la casa y a los ahorros', null),
      `<p class="hint">Pongan sus montos mensuales (casa, ahorro mutuo, ahorro personal y gustos) y qué porcentaje aporta cada quien. La app les dice cuánto le toca a cada uno por semana y por mes, y lleva la cuenta de lo que ya aportaron.</p>
       <button class="btn primary block" data-act="plan">Armar el plan</button>`);
  }
  const key = monthKey(new Date()), av = { el: planAvance('el', key), ella: planAvance('ella', key) };
  const persona_ = (p) => {
    const a = av[p];
    const fila = (r) => {
      const meta = a.meta[r], v = a.ap[r], falta = U.round2(Math.max(0, meta - v)), dest = planDest(p, r);
      return `<div class="plan-row"><div class="rc-row"><span>${RUBROS[r]}</span><b>${money(v)}<small> / ${money(meta)}</small></b></div>
        <div class="bar"><i class="${v >= meta ? 'good' : ''}" style="width:${pct(v, meta)}%"></i></div>
        <div class="plan-sub">${v >= meta ? '<span class="good">✓ Cumplido</span>' : `Faltan ${money(falta)} · ${money(planSem(p, r))}/sem`}
          ${falta > 0 && dest ? `<button class="link" data-act="aportar" data-v="${p}:${r}">Aportar</button>` : ''}</div></div>`;
    };
    return `<div class="plan-p"><div class="plan-h"><span class="rc-av sm">${esc(persona(p)[0])}</span><b>${esc(persona(p))}</b><span class="muted">${p === 'el' ? S.plan.pctEl : 100 - S.plan.pctEl}%</span><span class="plan-pct ${a.pct >= 100 ? 'good' : ''}">${a.pct}%</span></div>
      ${RUBROS_AP.map(fila).join('')}
      <p class="hint">Para gustos le tocan ${money(planMes(p, 'gustos'))}/mes (${money(planSem(p, 'gustos'))}/sem).</p></div>`;
  };
  return grpBloque('plan', grpHead('plan', `Plan de ${U.MESES[new Date().getMonth()].toLowerCase()}`, null,
      `${esc(persona('el'))} ${av.el.pct}% · ${esc(persona('ella'))} ${av.ella.pct}%`, null),
    `${persona_('el')}${persona_('ella')}
     <p class="hint">Cuenta lo que cada quien transfiere a esas cuentas y, en la casa, también los gastos de la casa que pagó con sus propias cuentas (por ejemplo, el súper con vales).</p>
     <button class="btn block" data-act="plan">Editar el plan</button>`);
}
function aportar(v) {
  const [p, r] = v.split(':'), a = planAvance(p), falta = U.round2(Math.max(0, a.meta[r] - a.ap[r]));
  openMovForm('transferencia', { monto: falta, deId: primeraDebito(p)?.id || '', aId: planDest(p, r),
    concepto: r === 'casa' ? 'Aporte a la casa' : r === 'mutuo' ? 'Al ahorro mutuo' : 'Al ahorro personal' });
}
function openPlanForm() {
  const P = S.plan || { casa: '', mutuo: '', personal: '', gustos: '', pctEl: 65, extraMutuo: 25, extraPersonal: 30 };
  let pctEl = P.pctEl ?? 65, ctaCasa = P.ctaCasa || '', ctaMutuo = P.ctaMutuo || '', ctaPerEl = P.ctaPerEl || '', ctaPerElla = P.ctaPerElla || '';
  const noCred = (c) => c.tipo !== 'credito', aho = (t) => (c) => c.tipo === 'ahorro' && (!t || c.titular === t || c.titular === 'ambos');
  if (!ctaMutuo) ctaMutuo = S.cuentas.find((c) => c.tipo === 'ahorro' && c.titular === 'ambos')?.id || '';
  if (!ctaPerEl) ctaPerEl = S.cuentas.find((c) => c.tipo === 'ahorro' && c.titular === 'el')?.id || '';
  if (!ctaPerElla) ctaPerElla = S.cuentas.find((c) => c.tipo === 'ahorro' && c.titular === 'ella')?.id || '';
  if (!ctaCasa) ctaCasa = S.cuentas.find((c) => c.tipo !== 'credito' && c.tipo !== 'ahorro' && c.titular === 'ambos')?.id || '';
  const inp = (n, l) => `<label class="field"><span>${l}</span><input name="${n}" inputmode="decimal" value="${P[n] ?? ''}" placeholder="0"></label>`;
  openSheet(`<h2>Plan de aportaciones</h2>
    <form id="planf" autocomplete="off" novalidate>
      <div class="field-label">Montos al mes (de los dos juntos)</div>
      <div class="row2">${inp('casa', 'Casa')}${inp('mutuo', 'Ahorro mutuo')}</div>
      <div class="row2">${inp('personal', 'Ahorros personales')}${inp('gustos', 'Gustos')}</div>
      <div class="field-label sp">¿Cuánto pone cada quien?</div>
      <div class="pct-row"><span>${esc(persona('el'))} <b id="pEl">${pctEl}%</b></span><input type="range" min="0" max="100" step="1" id="pctR" value="${pctEl}" aria-label="Porcentaje de ${esc(persona('el'))}"><span><b id="pElla">${100 - pctEl}%</b> ${esc(persona('ella'))}</span></div>
      <div id="planTabla"></div>
      <div class="field-label sp">¿A qué cuenta va cada aportación?</div>
      <div class="muted sm">Casa</div>${ctaChips('pcCasa', ctaCasa, { filter: noCred })}
      <div class="muted sm">Ahorro mutuo</div>${ctaChips('pcMutuo', ctaMutuo, { filter: aho('') })}
      <div class="muted sm">Ahorro de ${esc(persona('el'))}</div>${ctaChips('pcEl', ctaPerEl, { filter: aho('el') })}
      <div class="muted sm">Ahorro de ${esc(persona('ella'))}</div>${ctaChips('pcElla', ctaPerElla, { filter: aho('ella') })}
      <div class="field-label sp">Ingresos extra (galletas, ventas, bonos)</div>
      <div class="row2"><label class="field"><span>% al ahorro mutuo</span><input name="extraMutuo" inputmode="decimal" value="${P.extraMutuo ?? 25}"></label>
        <label class="field"><span>% a su ahorro personal</span><input name="extraPersonal" inputmode="decimal" value="${P.extraPersonal ?? 30}"></label></div>
      <p class="hint" id="extraHint"></p>
      <p class="form-err" id="planErr"></p>
      <button class="btn primary block" type="submit">Guardar plan</button>
    </form>`);
  const f = $('#planf');
  const tabla = () => {
    const v = (n) => U.parseAmount(f[n].value) || 0, pe = pctEl / 100;
    const tot = v('casa') + v('mutuo') + v('personal') + v('gustos');
    const fila = (r) => `<tr><td>${RUBROS[r].replace('Su ahorro personal', 'Ahorro personal')}</td><td>${money(v(r) * pe)}<small>${money(v(r) * pe * 12 / 52)}/sem</small></td><td>${money(v(r) * (1 - pe))}<small>${money(v(r) * (1 - pe) * 12 / 52)}/sem</small></td></tr>`;
    $('#planTabla').innerHTML = tot ? `<table class="tbl plan-tbl"><thead><tr><th></th><th>${esc(persona('el'))}</th><th>${esc(persona('ella'))}</th></tr></thead>
      <tbody>${['casa', 'mutuo', 'personal', 'gustos'].map(fila).join('')}
      <tr class="tot"><td>Total</td><td>${money(tot * pe)}<small>${money(tot * pe * 12 / 52)}/sem</small></td><td>${money(tot * (1 - pe))}<small>${money(tot * (1 - pe) * 12 / 52)}/sem</small></td></tr></tbody></table>` : '';
    const em = U.parseAmount(f.extraMutuo.value) || 0, ep = U.parseAmount(f.extraPersonal.value) || 0;
    $('#extraHint').textContent = em + ep <= 100 ? `De cada extra: ${em}% al mutuo, ${ep}% a su ahorro y ${Math.round((100 - em - ep) * 10) / 10}% libre para gustos.` : 'Los porcentajes suman más de 100.';
  };
  $('#pctR').addEventListener('input', (e) => { pctEl = +e.target.value; $('#pEl').textContent = pctEl + '%'; $('#pElla').textContent = (100 - pctEl) + '%'; tabla(); });
  f.addEventListener('input', tabla); tabla();
  bindChips($('#pcCasa'), (x) => { ctaCasa = x; }); bindChips($('#pcMutuo'), (x) => { ctaMutuo = x; });
  bindChips($('#pcEl'), (x) => { ctaPerEl = x; }); bindChips($('#pcElla'), (x) => { ctaPerElla = x; });
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    let data;
    try { data = U.cleanPlan({ casa: f.casa.value, mutuo: f.mutuo.value, personal: f.personal.value, gustos: f.gustos.value, pctEl, ctaCasa, ctaMutuo, ctaPerEl, ctaPerElla, extraMutuo: f.extraMutuo.value, extraPersonal: f.extraPersonal.value }); }
    catch (err) { $('#planErr').textContent = err.message; return; }
    store.savePlan(data).catch(fail); closeSheet(); toast('Plan guardado');
    S.open.add('plan'); setPref('open', [...S.open]);
  });
}
// Ingreso extra: sugiere repartirlo según el plan y registra las transferencias de un toque.
function repartirExtra(mov) {
  const P = S.plan; if (!P) return;
  const p = mov.persona, m = mov.monto, aM = U.round2(m * P.extraMutuo / 100), aP = U.round2(m * P.extraPersonal / 100), libre = U.round2(m - aM - aP);
  const dP = planDest(p, 'personal');
  openSheet(`<h2>¿Qué hacemos con el extra?</h2>
    <p class="muted">Entraron ${money(m)} a ${esc(ctaById(mov.cuentaId)?.nombre || 'tu cuenta')}. Según su plan:</p>
    <div class="list">
      <div class="li static row"><span class="grow"><span class="li-t">Ahorro mutuo · ${P.extraMutuo}%</span><span class="li-s">${esc(ctaById(P.ctaMutuo)?.nombre || 'Sin cuenta elegida')}</span></span><span class="li-amt">${money(aM)}</span></div>
      <div class="li static row"><span class="grow"><span class="li-t">Tu ahorro personal · ${P.extraPersonal}%</span><span class="li-s">${esc(ctaById(dP)?.nombre || 'Sin cuenta elegida')}</span></span><span class="li-amt">${money(aP)}</span></div>
      <div class="li static row"><span class="grow"><span class="li-t">Libre para gustos</span><span class="li-s">Se queda en ${esc(ctaById(mov.cuentaId)?.nombre || 'tu cuenta')}</span></span><span class="li-amt good">${money(libre)}</span></div>
    </div>
    <button class="btn primary block" id="exReg">Registrar las transferencias</button>
    <button class="btn block" id="exNo">Ahora no</button>`);
  $('#exReg').addEventListener('click', () => {
    const add = (monto, aId, concepto) => { if (monto > 0 && aId && aId !== mov.cuentaId) store.addMov(U.cleanMov({ tipo: 'transferencia', monto, fecha: mov.fecha, deId: mov.cuentaId, aId, concepto })).done.catch(fail); };
    try { add(aM, P.ctaMutuo, `Extra al ahorro mutuo · ${mov.concepto}`); add(aP, dP, `Extra a mi ahorro · ${mov.concepto}`); } catch (err) { return fail(err); }
    closeSheet(); setTimeout(confeti, 250); toast('¡Extra repartido!');
  });
  $('#exNo').addEventListener('click', () => closeSheet());
}

// ---- Entre ustedes: lo que uno le debe al otro.
const otra = (p) => (p === 'el' ? 'ella' : 'el');
// Positivo: Jacque ("ella") le debe a Uzziel ("el"). Negativo: al revés.
const signoDeuda = (d) => (d.tipo === 'pago' ? -1 : 1) * (d.deudor === 'ella' ? 1 : -1) * d.monto;
const netoDeudas = () => U.round2(sum(S.deudas, signoDeuda));
const quienDebe = (n) => (n > 0 ? { deudor: 'ella', acreedor: 'el' } : { deudor: 'el', acreedor: 'ella' });
function deudasResumen() {
  const n = netoDeudas();
  if (Math.abs(n) < 0.01) return { n: 0, txt: 'Están a mano' };
  const q = quienDebe(n);
  return { n, ...q, txt: `${persona(q.deudor)} le debe a ${persona(q.acreedor)}` };
}
function deudaRow(d) {
  const tx = d.txId && S.txs.concat(S.ctaTxs).find((t) => t.id === d.txId);
  const quien = d.tipo === 'pago' ? `${persona(d.deudor)} pagó a ${persona(otra(d.deudor))}` : `${persona(d.deudor)} debe a ${persona(otra(d.deudor))}`;
  const extra = d.tipo === 'deuda' && d.parte === 'mitad' ? ' · la mitad' : '';
  return `<button class="li row" data-act="deuedit" data-v="${esc(d.id)}">
    <span class="grow"><span class="li-t">${esc(d.concepto)}</span><span class="li-s">${U.fmtShort(d.fecha)} · ${esc(quien)}${extra}${tx ? ' · gasto' : ''}</span></span>
    <span class="li-amt ${d.tipo === 'pago' ? 'good' : ''}">${d.tipo === 'pago' ? '−' : '+'}${money(d.monto)}</span></button>`;
}
function deudasBloque() {
  const r = deudasResumen();
  const lista = [...S.deudas].sort((a, b) => b.fecha.localeCompare(a.fecha) || String(b.id).localeCompare(String(a.id))).slice(0, 12);
  const pill = r.n ? ` <span class="pill warn">pendiente</span>` : '';
  return grpBloque('deu', grpHead('deu', 'Entre ustedes', null, r.n ? esc(r.txt) : S.deudas.length ? 'Están a mano' : 'Lo que uno le paga al otro y se debe', r.n ? money(Math.abs(r.n)) : null, pill),
    `${r.n ? `<div class="deu-hero"><span>${esc(r.txt)}</span><b>${money(Math.abs(r.n))}</b><button class="btn primary sm" data-act="saldar">Saldar</button></div>` : ''}
     ${lista.length ? `<div class="list">${lista.map(deudaRow).join('')}</div>` : '<p class="hint">Cuando registres un gasto que pagaste por el otro, elige «La mitad» o «Todo» y aparece aquí. También pueden anotar préstamos.</p>'}
     ${S.deudas.length > 12 ? `<p class="hint">Mostrando los 12 más recientes de ${S.deudas.length}.</p>` : ''}
     <div class="add-row"><button class="link add" data-act="newdeuda">+ Anotar préstamo o deuda</button>${r.n ? '' : ''}</div>`);
}
function openDeudaForm(d = null, pre = {}) {
  if (!d && !S.yo) return askYo(() => openDeudaForm(d, pre));
  const tx = d?.txId && S.txs.concat(S.ctaTxs).find((t) => t.id === d.txId);
  if (tx) return openTxForm(tx);
  const ed = !!d, tipo = d?.tipo || pre.tipo || 'deuda';
  let deudor = d?.deudor || pre.deudor || otra(S.yo || 'el');
  const opciones = tipo === 'pago'
    ? [['ella', `${persona('ella')} le pagó a ${persona('el')}`], ['el', `${persona('el')} le pagó a ${persona('ella')}`]]
    : [['ella', `${persona('ella')} le debe a ${persona('el')}`], ['el', `${persona('el')} le debe a ${persona('ella')}`]];
  openSheet(`<h2>${tipo === 'pago' ? (ed ? 'Editar pago' : 'Saldar cuentas') : ed ? 'Editar deuda' : 'Anotar préstamo o deuda'}</h2>
    <form id="deuf" autocomplete="off" novalidate>
      <label class="amount"><span>$</span><input name="monto" inputmode="decimal" placeholder="0.00" value="${d?.monto ?? pre.monto ?? ''}" aria-label="Monto"></label>
      <div class="seg full col" id="deuQuien">${opciones.map(([k, t]) => `<button type="button" data-k="${k}" class="${k === deudor ? 'on' : ''}">${esc(t)}</button>`).join('')}</div>
      <label class="field"><span>Concepto</span><input name="concepto" value="${esc(d?.concepto || pre.concepto || '')}" placeholder="${tipo === 'pago' ? 'Ej. Le pasé lo que le debía' : 'Ej. Me prestó para el súper'}"></label>
      <label class="field"><span>Fecha</span><input type="date" name="fecha" value="${d?.fecha || U.todayISO()}"></label>
      ${tipo === 'pago' && !ed && S.cuentas.length ? `<label class="check"><input type="checkbox" name="trf" checked> Registrar también la transferencia entre sus cuentas</label>` : ''}
      <p class="hint">${tipo === 'pago' ? 'Baja lo que se deben. No cuenta como gasto ni como ingreso.' : 'Para préstamos o pagos que no son un gasto de la app. Si fue una compra, mejor regístrala como gasto y elige «La mitad» o «Todo».'}</p>
      <p class="form-err" id="deuErr"></p>
      <div class="form-actions">
        ${ed ? '<button type="button" class="btn danger" id="delDeu">Eliminar</button>' : ''}
        <button class="btn primary grow" type="submit">Guardar</button>
      </div>
    </form>`);
  const f = $('#deuf');
  bindSeg($('#deuQuien'), 'k', (v) => { deudor = v; });
  if (!ed && !pre.monto) setTimeout(() => f.monto.focus(), 250);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    let data;
    try { data = U.cleanDeuda({ tipo, deudor, monto: f.monto.value, concepto: f.concepto.value, fecha: f.fecha.value }); }
    catch (err) { $('#deuErr').textContent = err.message; return; }
    const antes = netoDeudas();
    store.saveDeuda({ ...data, id: d?.id }).catch(fail);
    const despues = U.round2(antes + signoDeuda(data) - (d ? signoDeuda(d) : 0));
    const trf = f.trf?.checked;
    closeSheet();
    if (tipo === 'pago' && Math.abs(despues) < 0.01 && Math.abs(antes) >= 0.01) setTimeout(confeti, 250);
    toast(tipo === 'pago' ? (Math.abs(despues) < 0.01 ? '¡Quedaron a mano!' : `Pago anotado · faltan ${money(Math.abs(despues))}`) : ed ? 'Actualizado' : 'Anotado');
    if (trf) setTimeout(() => openMovForm('transferencia', { monto: data.monto, concepto: 'Pago entre nosotros',
      deId: primeraDebito(data.deudor)?.id || '', aId: primeraDebito(otra(data.deudor))?.id || '' }), 450);
  });
  $('#delDeu')?.addEventListener('click', (e) => armConfirm(e.currentTarget, '¿Seguro? Toca otra vez', () => {
    store.deleteDeuda(d.id).catch(fail); closeSheet(); toast('Eliminado');
  }));
}
function saldar() {
  const r = deudasResumen();
  if (!r.n) return toast('Están a mano');
  openDeudaForm(null, { tipo: 'pago', deudor: r.deudor, monto: Math.abs(r.n), concepto: 'Saldamos cuentas' });
}

// ---- Resumen animado del mes, con Moni (la carterita de la app). Todo se calcula aquí, sin IA ni servicios externos.
const MONI_BOCA = {
  feliz: '<path d="M44 66q16 14 32 0" stroke="#1e1b4b" stroke-width="4" fill="none" stroke-linecap="round"/>',
  fiesta: '<path d="M42 62q18 22 36 0z" fill="#1e1b4b"/><path d="M50 70q10 6 20 0" fill="#f472b6"/>',
  orgullosa: '<path d="M46 66q14 10 28 0" stroke="#1e1b4b" stroke-width="4" fill="none" stroke-linecap="round"/>',
  preocupada: '<path d="M46 72q14 -10 28 0" stroke="#1e1b4b" stroke-width="4" fill="none" stroke-linecap="round"/>',
  pensando: '<path d="M50 70h20" stroke="#1e1b4b" stroke-width="4" stroke-linecap="round"/>',
};
function moniSVG(mood = 'feliz') {
  const extra = {
    fiesta: '<path d="M44 18 60 -14 76 18z" fill="#f59e0b"/><circle cx="60" cy="-16" r="6" fill="#ec4899"/><path d="M50 10h20M54 2h12" stroke="#fff" stroke-width="3"/>',
    preocupada: '<path d="M100 34q6 10 0 14q-6 -4 0 -14z" fill="#38bdf8" class="gota"/><path d="M34 34l14 4M86 34l-14 4" stroke="#1e1b4b" stroke-width="3.5" stroke-linecap="round"/>',
    orgullosa: '<path d="M8 20l4 8 8 4-8 4-4 8-4-8-8-4 8-4z" fill="#facc15" class="brillo"/><path d="M112 6l3 6 6 3-6 3-3 6-3-6-6-3 6-3z" fill="#facc15" class="brillo b2"/>',
    pensando: '<circle cx="112" cy="8" r="5" fill="#c7d2fe"/><circle cx="122" cy="-6" r="8" fill="#c7d2fe"/>',
    feliz: '',
  }[mood] || '';
  return `<svg class="moni m-${mood}" viewBox="-14 -30 148 150" aria-hidden="true">
    <g class="moni-cuerpo">${extra}
      <circle cx="78" cy="10" r="20" fill="#fde68a"/><text x="78" y="18" text-anchor="middle" font-size="22" font-weight="800" fill="#b45309" font-family="system-ui">$</text>
      <rect x="8" y="16" width="104" height="80" rx="20" fill="#4f46e5" stroke="#fff" stroke-width="3.5"/>
      <rect x="8" y="16" width="104" height="18" rx="9" fill="#6366f1"/>
      <rect x="84" y="48" width="34" height="24" rx="11" fill="#3730a3"/><circle cx="96" cy="60" r="5" fill="#fde68a"/>
      <g class="ojos"><ellipse cx="42" cy="50" rx="9" ry="10" fill="#fff"/><ellipse cx="72" cy="50" rx="9" ry="10" fill="#fff"/>
        <circle cx="44" cy="52" r="4.5" fill="#1e1b4b"/><circle cx="74" cy="52" r="4.5" fill="#1e1b4b"/></g>
      <circle cx="32" cy="66" r="6" fill="#f9a8d4" opacity=".8"/><circle cx="84" cy="66" r="6" fill="#f9a8d4" opacity=".8"/>
      ${MONI_BOCA[mood] || MONI_BOCA.feliz}
      <path d="M30 96v12M86 96v12" stroke="#3730a3" stroke-width="7" stroke-linecap="round"/>
    </g></svg>`;
}

// Junta los números del mes (y del anterior para comparar), sin depender del año que esté abierto.
function recapCargar(key) {
  const [y, m] = key.split('-').map(Number);
  const pk = monthKey(new Date(y, m - 2, 1));
  const desde = `${pk}-01`, hasta = U.toISO(new Date(y, m, 0));
  return new Promise((res, rej) => {
    let un = null, listo = false;
    un = store.watchRange(desde, hasta, (txs) => { if (listo) return; listo = true; setTimeout(() => un?.(), 0); res(txs.filter((t) => !isAhorro(t.categoria))); }, (e) => { if (!listo) { listo = true; rej(e); } });
  });
}
function recapCalc(key, txsAll) {
  const [y, m] = key.split('-').map(Number);
  const pk = monthKey(new Date(y, m - 2, 1));
  const mes = U.MESES[m - 1].toLowerCase(), mesPrev = U.MESES[(m + 10) % 12].toLowerCase();
  const tx = txsAll.filter((t) => t.fecha.startsWith(key + '-')), prev = txsAll.filter((t) => t.fecha.startsWith(pk + '-'));
  const porCat = (arr) => { const mp = new Map(); arr.forEach((t) => mp.set(t.categoria, (mp.get(t.categoria) || 0) + t.cantidad)); return mp; };
  const cat = porCat(tx), catPrev = porCat(prev);
  const meta = (n) => { const c = S.cats.find((x) => norm(x.nombre) === norm(n)); return c ? (grupoDe(c) === 'casa' ? metaMes(c) : metaMes(c, 'personal') + metaMes(c, 'personal_ella')) : 0; };
  const cats = [...cat].map(([n, v]) => ({ n, v: U.round2(v), meta: meta(n), prev: U.round2(catPrev.get(n) || 0) })).sort((a, b) => b.v - a.v);
  const grupo = (g) => {
    const gastado = U.round2(sum(tx.filter((t) => grupoTx(t) === g), (t) => t.cantidad)), presupuesto = monthBudget(g);
    return { g, gastado, presupuesto, resultado: U.round2(presupuesto - gastado) };
  };
  const grupos = GKEYS.map(grupo).filter((x) => x.gastado || x.presupuesto);
  const total = U.round2(sum(tx, (t) => t.cantidad)), totalPrev = U.round2(sum(prev, (t) => t.cantidad));
  const metaTot = U.round2(sum(grupos, (x) => x.presupuesto));
  const enMes = (f) => f?.startsWith(key + '-');
  const ingreso = U.round2(sum(S.movs.filter((x) => x.tipo === 'ingreso' && enMes(x.fecha)), (x) => x.monto));
  const alAhorro = U.round2(sum(S.movs.filter((x) => x.tipo === 'transferencia' && enMes(x.fecha) && ctaById(x.aId)?.tipo === 'ahorro'), (x) => x.monto)
    - sum(S.movs.filter((x) => x.tipo === 'transferencia' && enMes(x.fecha) && ctaById(x.deId)?.tipo === 'ahorro' && ctaById(x.aId)?.tipo !== 'ahorro'), (x) => x.monto));
  const pagosTarjeta = S.movs.filter((x) => x.tipo === 'transferencia' && enMes(x.fecha) && ctaById(x.aId)?.tipo === 'credito').length;
  let rend = 0;
  if (ctaReady()) efectos().rend.forEach((r) => { rend += r.porMes.get(key) || 0; });
  rend = U.round2(rend);
  const sobrante = U.round2(sum(grupos, (x) => x.resultado));
  return { key, mes, mesPrev, y, m, tx, cats, grupos, total, totalPrev, metaTot, ingreso, alAhorro, rend, sobrante, pagosTarjeta, nMov: tx.length,
    diaTop: (() => { const d = new Map(); tx.forEach((t) => d.set(t.fecha, (d.get(t.fecha) || 0) + t.cantidad)); return [...d].sort((a, b) => b[1] - a[1])[0]; })() };
}
// Recomendaciones por reglas: de lo más importante a lo más ligero; se muestran 3.
function recapConsejos(R) {
  const out = [];
  const pasadas = R.cats.filter((c) => c.meta > 0 && c.v > c.meta).sort((a, b) => (b.v - b.meta) - (a.v - a.meta));
  pasadas.slice(0, 2).forEach((c) => out.push({ i: '🎯', t: `${c.n} se pasó ${money(c.v - c.meta)} de su meta. Prueben un tope de ${money(U.round2(c.meta * 12 / 52))} por semana y revísenlo en Inicio › Semana.` }));
  const subio = R.cats.filter((c) => c.prev > 0 && c.v - c.prev > 300 && c.v / c.prev > 1.3 && !pasadas.includes(c)).sort((a, b) => (b.v - b.prev) - (a.v - a.prev))[0];
  if (subio) out.push({ i: '📈', t: `${subio.n} subió ${Math.round((subio.v / subio.prev - 1) * 100)}% contra ${R.mesPrev}. ¿Fue algo de una vez o se está volviendo costumbre?` });
  const casa = R.grupos.find((x) => x.g === 'casa');
  if (casa && casa.resultado > 0) out.push({ i: '🐷', t: `Sobraron ${money(casa.resultado)} de la casa. Al cerrar el mes, mándenlos al ahorro mutuo antes de que se «pierdan».` });
  if (casa && casa.resultado < 0) out.push({ i: '🧯', t: `A la casa le faltaron ${money(-casa.resultado)}. Si pasa dos meses seguidos, quizá la meta está baja: revísenla en Ajustes.` });
  R.grupos.filter((x) => x.g !== 'casa' && x.resultado < 0).forEach((x) => out.push({ i: '🎁', t: `Los gustos de ${PN(GRUPOS[x.g].p)} se pasaron ${money(-x.resultado)}. Ese extra sale de su ahorro personal, no del mutuo.` }));
  if (S.plan && ctaReady()) ['el', 'ella'].forEach((p) => { const a = planAvance(p, R.key); if (a.falta >= 1 && a.pct < 90) out.push({ i: '🧾', t: `A ${PN(p)} le faltaron ${money(a.falta)} de sus aportaciones. Programen la transferencia el mismo día que cae la quincena.` }); });
  const dr = deudasResumen();
  if (dr.n) out.push({ i: '🤝', t: `${dr.txt} ${money(Math.abs(dr.n))}. Salden antes de empezar el mes y arrancan en ceros.` });
  const bajo = R.cats.filter((c) => c.prev > 0 && c.prev - c.v > 300 && c.v / c.prev < .75)[0];
  if (bajo) out.push({ i: '👏', t: `En ${bajo.n} gastaron ${money(bajo.prev - bajo.v)} menos que en ${R.mesPrev}. ¡Así se hace!` });
  S.metas.forEach((mt) => {
    if (!mt.fecha) return; const c = ctaById(mt.cuentaId); if (!c) return;
    const dias = U.diasEntre(U.todayISO(), mt.fecha); if (dias <= 0) return;
    const falta = mt.objetivo - Math.max(0, saldoDe(c, efectos())); if (falta <= 0) return;
    out.push({ i: '✈️', t: `Para «${mt.nombre}» les falta ${money(falta)}: unos ${money(falta / Math.max(1, dias / 30.44))} al mes para llegar a tiempo.` });
  });
  if (R.rend > 0) out.push({ i: '💸', t: `Sus ahorros ganaron ${money(R.rend)} solitos. Mientras más dejen ahí, más crece.` });
  if (!out.length) out.push({ i: '✨', t: 'Mes tranquilo. Sigan registrando todo: entre más datos, mejores consejos les doy.' });
  return out.slice(0, 3);
}
function recapSlides(R) {
  const pct0 = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const dif = R.totalPrev ? U.round2(R.total - R.totalPrev) : null;
  const bien = R.metaTot ? R.total <= R.metaTot : true;
  const casa = R.grupos.find((x) => x.g === 'casa');
  const nombres = `${persona('el')} y ${persona('ella')}`;
  const cnt = (v) => `<b class="rc-num" data-count="${v}">${money(0)}</b>`;
  const barra = (v, meta, cls = '') => `<span class="rc-bar"><i class="${cls}" style="--w:${Math.min(100, meta ? (v / meta) * 100 : 100)}%"></i></span>`;
  const top = R.cats.slice(0, 4), maxV = top[0]?.v || 1;
  const consejos = recapConsejos(R);
  const pendCierre = GKEYS.some((g) => R.grupos.some((x) => x.g === g) && !S.cierres.has(cierreId(R.key, g)));
  const ahorroTot = U.round2(Math.max(0, R.alAhorro) + R.rend);
  // Aportaciones del plan en el mes.
  let aport = null;
  if (S.plan && ctaReady()) {
    const av = { el: planAvance('el', R.key), ella: planAvance('ella', R.key) }, ok = av.el.pct >= 95 && av.ella.pct >= 95;
    aport = { c: '#0e7490', mood: ok ? 'orgullosa' : 'pensando', confeti: ok, di: ok ? '¡Los dos cumplieron su parte!' : 'Así van con su plan',
      h: ['el', 'ella'].map((p) => `<div class="rc-grp"><div class="rc-row"><span>${esc(persona(p))}</span><b>${av[p].pct}%</b></div>${barra(av[p].pct, 100)}
        <p class="rc-sub">${av[p].falta >= 1 ? `Le faltaron ${money(av[p].falta)}` : 'Aportó todo lo que le tocaba ✔'} · casa ${money(av[p].ap.casa)} · mutuo ${money(av[p].ap.mutuo)} · personal ${money(av[p].ap.personal)}</p></div>`).join('') };
  }
  // Entre ustedes: quién pagó por quién en el mes y cómo quedan hoy.
  let entre = null;
  if (S.deudas.length) {
    const enMes = S.deudas.filter((d) => d.fecha.startsWith(R.key + '-'));
    const pagoPor = (p) => U.round2(sum(enMes.filter((d) => d.tipo === 'deuda' && d.deudor === otra(p)), (d) => d.monto));
    const pagos = U.round2(sum(enMes.filter((d) => d.tipo === 'pago'), (d) => d.monto));
    const dr = deudasResumen();
    const card = (p) => `<div class="rc-quien"><span class="rc-av">${esc(persona(p)[0])}</span><span>${esc(persona(p))} pagó por ${esc(persona(otra(p)))}</span><b>${money(pagoPor(p))}</b></div>`;
    entre = { c: '#be185d', mood: dr.n ? 'pensando' : 'fiesta', confeti: !dr.n && enMes.length > 0,
      di: dr.n ? 'Cuentas claras, amor largo 💕' : '¡Están a mano! 💕',
      h: `<p class="rc-lbl">Entre ustedes en ${R.mes}</p>${card('el')}${card('ella')}
        ${pagos ? `<p class="rc-sub">Y se pagaron ${money(pagos)} entre ustedes.</p>` : ''}
        <div class="rc-saldo">${dr.n ? `<span>Hoy ${esc(dr.txt)}</span>${cnt(Math.abs(dr.n))}<button class="btn rc-btn" data-r="saldar">Saldar ahora</button>` : '<span>No se deben nada 🎉</span>'}</div>` };
  }
  return [
    { c: '#312e81', mood: 'feliz', di: `¡Hola, ${nombres}!`, h: `<p class="rc-big">Les cuento cómo les fue en <b>${R.mes}</b></p><p class="rc-sub">${R.nMov} movimientos registrados · toca para avanzar</p>` },
    { c: bien ? '#059669' : '#dc2626', mood: bien ? 'orgullosa' : 'preocupada', di: bien ? '¡Nada mal, eh!' : 'Uy… se nos fue un poquito la mano',
      h: `<p class="rc-lbl">En total gastaron</p>${cnt(R.total)}
        ${R.metaTot ? `<p class="rc-sub">${bien ? `${pct0(R.total, R.metaTot)}% de su meta de ${money(R.metaTot)}` : `${money(R.total - R.metaTot)} arriba de su meta de ${money(R.metaTot)}`}</p>` : ''}
        ${dif != null ? `<p class="rc-chip ${dif > 0 ? 'up' : 'down'}">${dif > 0 ? '▲' : '▼'} ${money(Math.abs(dif))} ${dif > 0 ? 'más' : 'menos'} que en ${R.mesPrev}</p>` : ''}` },
    { c: '#0891b2', mood: R.grupos.every((x) => x.resultado >= 0) ? 'feliz' : 'pensando', di: 'Así quedó cada bolsa',
      h: R.grupos.map((x) => `<div class="rc-grp"><div class="rc-row"><span>${GRUPOS[x.g].nombre}</span><b>${money(x.gastado)}</b></div>${barra(x.gastado, x.presupuesto, x.resultado < 0 ? 'bad' : '')}
        <p class="rc-sub">${x.resultado >= 0 ? `Sobraron <b>${money(x.resultado)}</b>` : `Faltaron <b>${money(-x.resultado)}</b>`} de ${money(x.presupuesto)}</p></div>`).join('') },
    { c: '#7c3aed', mood: 'pensando', di: top.length ? `Lo que más se llevó fue ${top[0].n}` : 'Casi no hubo gastos',
      h: top.map((c) => `<div class="rc-cat"><div class="rc-row"><span>${esc(c.n)}${c.meta && c.v > c.meta ? ' <em class="rc-tag">se pasó</em>' : ''}</span><b>${money(c.v)}</b></div>${barra(c.v, maxV, c.meta && c.v > c.meta ? 'bad' : '')}</div>`).join('')
        + (R.diaTop ? `<p class="rc-sub">El día más caro fue el ${U.fmtShort(R.diaTop[0])}: ${money(R.diaTop[1])}</p>` : '') },
    { c: '#db2777', mood: ahorroTot > 0 || R.sobrante > 0 ? 'fiesta' : 'pensando', confeti: ahorroTot > 0 || R.sobrante > 0,
      di: ahorroTot > 0 ? '¡Su alcancía creció!' : R.sobrante > 0 ? '¡Les sobró dinero!' : 'Este mes no hubo ahorro',
      h: `${ahorroTot > 0 ? `<p class="rc-lbl">Ahorraron</p>${cnt(ahorroTot)}` : R.sobrante > 0 ? `<p class="rc-lbl">Les sobró</p>${cnt(R.sobrante)}` : `<p class="rc-big">El próximo mes lo intentamos 💪</p>`}
        <div class="rc-mini">${R.ingreso ? `<span>Entró<b>${money(R.ingreso)}</b></span>` : ''}${R.alAhorro > 0 ? `<span>Al ahorro<b>${money(R.alAhorro)}</b></span>` : ''}${R.rend > 0 ? `<span>Rendimientos<b>+${money(R.rend)}</b></span>` : ''}${R.pagosTarjeta ? `<span>Pagos de tarjeta<b>${R.pagosTarjeta}</b></span>` : ''}</div>
        ${R.sobrante > 0 && pendCierre ? `<p class="rc-sub">Aún pueden mandar ${money(R.sobrante)} al ahorro al cerrar el mes.</p>` : ''}` },
    ...(aport ? [aport] : []),
    ...(entre ? [entre] : []),
    { c: '#d97706', mood: 'orgullosa', di: 'Mis consejos para el próximo mes',
      h: consejos.map((x, i) => `<div class="rc-tip" style="--d:${i * 0.18 + 0.25}s"><span>${x.i}</span><p>${esc(x.t)}</p></div>`).join('') },
    { c: '#312e81', mood: 'fiesta', di: '¡Eso es todo!', end: true,
      h: `<p class="rc-big">Nos vemos el próximo mes 👋</p>${pendCierre ? `<button class="btn rc-btn" data-r="cierre">Cerrar ${R.mes} ahora</button>` : '<p class="rc-sub">El mes ya está cerrado ✔</p>'}<button class="btn rc-btn ghost" data-r="fin">Terminar</button>` },
  ];
}
// Sonido sintetizado en el momento (Web Audio): sin archivos ni servicios. Se puede silenciar y se recuerda.
const SND = { ctx: null, on: pref('recapSonido', true), timer: null, paso: 0, prox: 0 };
function sndCtx() {
  if (!SND.ctx) {
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null;
    SND.ctx = new AC(); SND.out = SND.ctx.createGain(); SND.out.gain.value = .55; SND.out.connect(SND.ctx.destination);
  }
  if (SND.ctx.state === 'suspended') SND.ctx.resume().catch(() => {});
  return SND.ctx;
}
function tono(f, t, dur, tipo = 'sine', vol = .2, dest = SND.out) {
  const c = SND.ctx, o = c.createOscillator(), g = c.createGain();
  o.type = tipo; o.frequency.setValueAtTime(f, t);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + .012); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + .05);
  return o;
}
function sfx(n) {
  if (!SND.on) return; const c = sndCtx(); if (!c || c.state !== 'running') return; const t = c.currentTime;
  if (n === 'pop') { tono(620, t, .09, 'triangle', .22); tono(930, t + .045, .1, 'triangle', .16); }
  else if (n === 'tick') tono(1500 + Math.random() * 300, t, .035, 'square', .025);
  else if (n === 'coin') { tono(988, t, .08, 'square', .07); tono(1319, t + .07, .28, 'square', .07); }
  else if (n === 'tada') { [523, 659, 784, 1047].forEach((f, i) => tono(f, t + i * .08, .25, 'triangle', .18)); [523, 659, 784].forEach((f) => tono(f, t + .36, .7, 'sine', .1)); }
  else if (n === 'uy') { const o = tono(440, t, .55, 'triangle', .2); o.frequency.exponentialRampToValueAtTime(220, t + .5); }
  else if (n === 'hmm') { tono(330, t, .14, 'sine', .15); tono(392, t + .16, .2, 'sine', .15); }
}
// Musiquita alegre en bucle: bajo + arpegio (Do · Sol · La m · Fa), volumen bajito.
const MUSICA = [[262, 330, 392], [247, 294, 392], [220, 262, 330], [175, 220, 262]];
function musica(on) {
  clearInterval(SND.timer); SND.timer = null;
  if (SND.mg) { const g = SND.mg; try { g.gain.setTargetAtTime(0.0001, SND.ctx.currentTime, .15); } catch {} setTimeout(() => g.disconnect(), 600); SND.mg = null; }
  if (!on || !SND.on) return; const c = sndCtx(); if (!c || c.state !== 'running') return;
  SND.mg = c.createGain(); SND.mg.gain.value = 0.0001; SND.mg.gain.setTargetAtTime(.55, c.currentTime, .4); SND.mg.connect(SND.out);
  const negra = 60 / 112 / 2; SND.prox = c.currentTime + .1; SND.paso = 0;
  SND.timer = setInterval(() => {
    while (SND.prox < c.currentTime + .25 && SND.mg) {
      const acorde = MUSICA[Math.floor(SND.paso / 8) % 4], k = SND.paso % 8, t = SND.prox;
      if (k === 0 || k === 4) tono(acorde[0] / 2, t, negra * 3, 'triangle', .09, SND.mg);
      tono(acorde[[0, 1, 2, 1, 0, 1, 2, 1][k]] * 2, t, negra * .9, 'sine', .045, SND.mg);
      if (k === 6 && Math.floor(SND.paso / 8) % 2) tono(acorde[2] * 4, t, .12, 'triangle', .02, SND.mg);
      SND.paso++; SND.prox += negra;
    }
  }, 80);
}

let recapEl = null;
async function recap(key) {
  if (recapEl) return;
  for (let k = 0; k < 30 && !(S.movLoaded && S.cierresLoaded && S.cats.length); k++) await new Promise((r) => setTimeout(r, 100));
  let txs;
  try { txs = await recapCargar(key); } catch (e) { return fail(e); }
  if (recapEl) return;
  const R = recapCalc(key, txs);
  if (!R.tx.length) return toast(`No hay gastos registrados en ${R.mes}`);
  setPref('recapVisto', key);
  const slides = recapSlides(R);
  recapEl = document.createElement('div');
  recapEl.className = 'recap'; recapEl.setAttribute('role', 'dialog'); recapEl.setAttribute('aria-label', `Resumen de ${R.mes}`);
  document.body.appendChild(recapEl);
  let i = 0;
  const pintar = () => {
    const s = slides[i];
    recapEl.style.setProperty('--rc', s.c);
    recapEl.innerHTML = `<div class="rc-bars">${slides.map((_, k) => `<i class="${k < i ? 'done' : k === i ? 'on' : ''}"></i>`).join('')}</div>
      <button class="rc-x" data-r="fin" aria-label="Cerrar">✕</button><button class="rc-snd" data-r="snd" aria-label="Sonido">${SND.on ? '🔊' : '🔇'}</button>
      <div class="rc-slide" data-i="${i}">
        <div class="rc-moni">${moniSVG(s.mood)}<div class="rc-dice">${esc(s.di)}</div></div>
        <div class="rc-body">${s.h}</div>
      </div>
      ${s.end ? '' : '<div class="rc-hint">Toca para seguir ›</div>'}`;
    recapEl.querySelectorAll('[data-count]').forEach((el) => {
      const v = +el.dataset.count, t0 = performance.now(), dur = 1100;
      let ult = 0;
      const step = (t) => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = money(U.round2(v * e));
        if (t - ult > 75 && k < 1) { ult = t; sfx('tick'); } if (k >= 1) sfx('coin'); if (k < 1 && el.isConnected) requestAnimationFrame(step); };
      setTimeout(() => requestAnimationFrame(step), 350);
    });
    if (s.confeti) setTimeout(() => { confeti(); sfx('tada'); }, 700);
    else setTimeout(() => sfx(s.mood === 'preocupada' ? 'uy' : s.mood === 'pensando' ? 'hmm' : 'pop'), 150);
  };
  let sonando = false;
  const arrancarSonido = () => { if (sonando || !SND.on) return; const c = sndCtx(); if (!c) return; const go = () => { if (recapEl && !sonando && c.state === 'running') { sonando = true; musica(true); } }; go(); if (!sonando) c.resume?.().then(go).catch(() => {}); };
  const cerrar = () => { musica(false); recapEl?.classList.add('out'); const el = recapEl; recapEl = null; setTimeout(() => el?.remove(), 260); };
  recapEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-r]');
    if (b) {
      if (b.dataset.r === 'fin') return cerrar();
      if (b.dataset.r === 'snd') { SND.on = !SND.on; setPref('recapSonido', SND.on); b.textContent = SND.on ? '🔊' : '🔇'; if (SND.on) { sonando = false; arrancarSonido(); } else { musica(false); sonando = false; } return; }
      if (b.dataset.r === 'saldar') { cerrar(); return setTimeout(saldar, 300); }
      if (b.dataset.r === 'cierre') { cerrar(); const g = GKEYS.find((x) => R.grupos.some((y) => y.g === x) && !S.cierres.has(cierreId(R.key, x))); return setTimeout(() => cierreAccion(R.key, g), 300); }
      return;
    }
    arrancarSonido();
    if (slides[i].end) return;
    const atras = e.clientX < innerWidth * 0.3;
    i = Math.max(0, Math.min(slides.length - 1, i + (atras ? -1 : 1)));
    pintar();
  });
  pintar();
  arrancarSonido(); // si se abrió con un toque, ya suena; si salió solo, empieza con el primer toque
  requestAnimationFrame(() => recapEl?.classList.add('in'));
}
// Los primeros 10 días del mes sale solo una vez (si el mes pasado tiene gastos y ya vieron el tutorial).
function recapAuto() {
  const hoy = new Date();
  if (hoy.getDate() > 10 || !S.user || !pref('tutoVisto', false) || tutoEl || recapEl) return;
  const key = monthKey(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1));
  if (pref('recapVisto', '') === key) return;
  setTimeout(() => { if (pref('recapVisto', '') !== key && !tutoEl && !recapEl && !sheetOpen) recap(key); }, 1400);
}

// ---- Tutorial: se abre solo la primera vez en cada dispositivo y se puede repetir desde Ajustes.
const TUTO = [
  { e: '👋', c: '#4f46e5', t: 'Bienvenidos', p: 'Esta app es para llevar los gastos de la casa y los gustos personales, ver cuánto sobra y cuidar sus ahorros. Son 8 pantallas rápidas; pueden saltarlas cuando quieran.' },
  { e: '➕', c: '#16a34a', t: 'Registrar en un toque', p: 'El botón + de abajo registra un **gasto**, un **ingreso** o una **transferencia** (arriba eliges cuál). Cada quien ve solo sus cuentas y las compartidas; en transferencias salen todas.', n: 'Tip: el teclado trae «Listo» para cerrarlo y ver el resto del formulario.' },
  { e: '🤝', c: '#0d9488', t: '¿Pagaste algo por el otro?', p: 'Al registrar un gasto, en **¿Lo pagaste por…?** elige **La mitad** o **Todo**, y queda anotado lo que se deben. En Cuentas › **Entre ustedes** ven el saldo y con **Saldar** quedan a mano.' },
  { e: '📊', c: '#0891b2', t: 'Inicio: cómo van', p: 'Cambia entre **Mes · Semana · Año** y compara lo gastado con la meta. Hay tres bolsas: **Gastos de la casa** (contra el ahorro mutuo) y los **Gustos de cada quien**, con su propia meta y su propio ahorro. Toca una categoría para ver sus movimientos.' },
  { e: '🔔', c: '#d97706', t: 'Pendientes', p: 'Una sola tarjeta reúne lo que requiere atención: **pagos de tarjeta**, **fijos por confirmar** y el **cierre del mes**. Tócala para abrirla y resuélvelo con un botón.' },
  { e: '🎉', c: '#ec4899', t: 'Cierre de mes', p: 'Al terminar el mes, lo que **sobró** se manda al ahorro y lo que **faltó** se toma de él. Al registrarlo, o al pagar una tarjeta, ¡sale confeti!' },
  { e: '💳', c: '#7c3aed', t: 'Cuentas', p: 'Ahí están sus **cuentas, tarjetas y ahorros** con saldo al día, fechas de corte y pago, **rendimientos** (como la Cajita Nu), **metas de ahorro**, los **ingresos y gastos fijos** y **lo que se deben entre ustedes**. Toca un grupo para abrirlo y usa Todos · Uzziel · Jacque para filtrar.' },
  { e: '⚙️', c: '#64748b', t: 'Historial y Ajustes', p: 'En **Historial** buscan y filtran todo (gastos, ingresos, transferencias). En **Ajustes** están las categorías y metas, el **tema claro/oscuro**, el **ojo** para ocultar montos y, si lo necesitan, este tutorial otra vez.' },
];
let tutoEl = null;
function tuto(i = 0) {
  tutoEl?.remove();
  const last = i === TUTO.length - 1, d = TUTO[i];
  const md = (x) => esc(x).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  tutoEl = document.createElement('div');
  tutoEl.className = 'tuto'; tutoEl.setAttribute('role', 'dialog'); tutoEl.setAttribute('aria-label', 'Tutorial');
  tutoEl.innerHTML = `<div class="tuto-card" data-i="${i}">
      <button class="tuto-skip" data-t="skip">${last ? '' : 'Saltar'}</button>
      <div class="tuto-hero" style="--c:${d.c}"><span>${d.e}</span></div>
      <h2>${esc(d.t)}</h2><p>${md(d.p)}</p>${d.n ? `<p class="tuto-n">${esc(d.n)}</p>` : ''}
      <div class="tuto-dots">${TUTO.map((_, k) => `<i class="${k === i ? 'on' : ''}"></i>`).join('')}</div>
      <div class="tuto-btns">${i ? '<button class="btn" data-t="prev">Atrás</button>' : ''}<button class="btn primary grow" data-t="${last ? 'end' : 'next'}">${last ? '¡Listo, a usarla!' : 'Siguiente'}</button></div>
    </div>`;
  document.body.appendChild(tutoEl);
  requestAnimationFrame(() => tutoEl?.classList.add('in'));
  tutoEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-t]'); if (!b) return;
    const k = b.dataset.t;
    if (k === 'next') tuto(i + 1); else if (k === 'prev') tuto(i - 1);
    else { setPref('tutoVisto', true); tutoEl.classList.remove('in'); const el = tutoEl; tutoEl = null; setTimeout(() => el.remove(), 250); if (k === 'end') confeti(); setTimeout(recapAuto, 600); }
  });
}
const tutoPrimeraVez = () => { if (!pref('tutoVisto', false) && S.user && !tutoEl) setTimeout(() => { if (!pref('tutoVisto', false) && S.user && !tutoEl) tuto(0); }, 900); };

// Confeti (sin librerías) para pagos de tarjeta y dinero que va al ahorro.
function confeti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const cv = document.createElement('canvas'), dpr = Math.min(devicePixelRatio || 1, 2);
  cv.className = 'confeti'; document.body.appendChild(cv);
  const W = cv.width = innerWidth * dpr, H = cv.height = innerHeight * dpr, ctx = cv.getContext('2d');
  const cols = ['#4f46e5', '#22c55e', '#f59e0b', '#ec4899', '#06b6d4', '#facc15'];
  const ps = Array.from({ length: 140 }, (_, i) => {
    const lado = i % 2 ? 1 : -1, ang = (lado > 0 ? -1.1 : -2.05) + (Math.random() - .5) * .7, v = (14 + Math.random() * 12) * dpr;
    return { x: lado > 0 ? 0 : W, y: H * .75, vx: Math.cos(ang) * v, vy: Math.sin(ang) * v, r: Math.random() * 6.3, vr: (Math.random() - .5) * .35,
      w: (6 + Math.random() * 6) * dpr, h: (8 + Math.random() * 8) * dpr, c: cols[i % cols.length] };
  });
  const t0 = performance.now();
  (function tick(t) {
    const k = (t - t0) / 2600; ctx.clearRect(0, 0, W, H);
    ps.forEach((p) => {
      p.vy += .42 * dpr; p.vx *= .985; p.vy *= .985; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.globalAlpha = Math.max(0, 1 - Math.max(0, k - .6) / .4); ctx.translate(p.x, p.y); ctx.rotate(p.r);
      ctx.scale(1, Math.cos(p.r * 2)); ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore();
    });
    if (k < 1) requestAnimationFrame(tick); else cv.remove();
  })(t0);
  navigator.vibrate?.(30);
}
sheetWrap.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeSheet(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

// Botón de confirmación en dos toques (sin diálogos del navegador).
function armConfirm(btn, label, fn) {
  if (btn.dataset.armed) return fn();
  const old = btn.textContent;
  btn.dataset.armed = '1'; btn.textContent = label; btn.classList.add('armed');
  setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = old; btn.classList.remove('armed'); } }, 3000);
}

// ------------------------------------------------------------------ piezas de UI
function txItem(t, showDate = true) {
  const sv = isAhorro(t.categoria) ? 'save' : '';
  return `<button class="tx" data-act="tx" data-v="${esc(t.id)}">
    <div class="tx-l">
      <div class="tx-c">${esc(t.concepto || t.categoria)}</div>
      <div class="tx-m">${showDate ? `${U.fmtShort(t.fecha)} · ` : ''}<span class="pill ${sv}">${esc(t.categoria)}</span>${t.cuentaId && ctaById(t.cuentaId) ? ` · ${esc(ctaById(t.cuentaId).nombre)}` : ''}${t.fijoId ? ' · fijo' : ''}${t.notas ? ` · ${esc(t.notas)}` : ''}</div>
    </div>
    <div class="tx-a ${sv}">${money(t.cantidad)}</div>
  </button>`;
}

function barClass(real, goal, ahorro) {
  if (ahorro) return goal > 0 && real >= goal ? 'good' : 'save';
  if (!goal) return real > 0 ? 'warn' : '';
  const p = real / goal;
  return p > 1 ? 'bad' : p > 0.85 ? 'warn' : 'good';
}

function catRow(c, real, g = 'casa') {
  const goal = goalFor(c, g), ah = isAhorro(c.nombre);
  let sub;
  if (ah) sub = goal > 0 ? (real >= goal ? `Meta cumplida${real > goal ? ` · +${money(real - goal)}` : ''}` : `Faltan ${money(goal - real)}`) : 'Sin meta';
  else sub = goal > 0 ? (real <= goal ? `Quedan ${money(goal - real)}` : `Excedido ${money(real - goal)}`) : 'Sin meta';
  const subCls = ah ? (goal > 0 && real >= goal ? 'good' : '') : (goal > 0 && real > goal ? 'bad' : '');
  return `<button class="cat-row" data-act="cat" data-v="${esc(c.nombre)}" data-g="${g}">
    <div class="cat-top"><span class="cat-name">${esc(c.nombre)}</span><span class="cat-amt">${money(real)}<small> / ${money(goal)}</small></span></div>
    <div class="bar"><i class="${barClass(real, goal, ah)}" style="width:${pct(real, goal)}%"></i></div>
    <div class="cat-sub ${subCls}">${sub}${S.mode === 'semana' && !(g === 'personal_ella' ? c.metaSemanalElla : c.metaSemanal) && metaMes(c, g) ? ' · meta aprox.' : ''}</div>
  </button>`;
}

const loadingBase = '<div class="loading"><span class="spin"></span>Cargando…</div>';
// Si no carga, en lugar de girar para siempre explica qué pasa y deja reintentar.
function loadingView() {
  const e = S.loadErr;
  if (!e && !S.slow) return loadingBase;
  const msg = e?.code === 'permission-denied' ? 'Firebase no dejó leer los datos con esta cuenta. Revisen que las reglas de Firestore estén publicadas y que este correo esté en la lista.'
    : e ? `No se pudieron cargar los datos: ${esc(e.message || String(e))}`
    : navigator.onLine ? 'Está tardando más de lo normal en conectar con la base de datos.' : 'No hay conexión a internet.';
  return `<div class="empty-state load-err"><h3>${e ? 'No se pudo cargar' : 'Sigue cargando…'}</h3><p>${msg}</p>
    <button class="btn primary" data-act="reload">Reintentar</button>
    <button class="btn" data-act="hardreload">Borrar caché y reintentar</button>
    <p class="hint">${esc(S.user?.email || '')}${e?.code ? ` · ${esc(e.code)}` : ''}</p></div>`;
}

// ------------------------------------------------------------------ vistas
function render() {
  if (!S.user) return;
  $('#tabbar').querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === S.tab));
  if (S.tab === 'historial' && view.dataset.tab === 'historial' && document.activeElement?.id === 'q') return updateHistList();
  charts.forEach((c) => c.destroy()); charts = [];
  view.dataset.tab = S.tab;
  ({ inicio: renderInicio, historial: renderHistorial, cuentas: renderCuentas, ajustes: renderAjustes })[S.tab]();
  if (S.anim) { view.classList.toggle('back', S.anim === 'prev'); view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter'); S.anim = false; clearTimeout(render.t); render.t = setTimeout(() => view.classList.remove('enter'), 700); }
  if (S.justOpen) { view.querySelector(`[data-open="${S.justOpen}"]`)?.classList.add('opening'); S.justOpen = null; }
}

// ---- Dos bolsas: gastos de la casa (cierran contra el ahorro mutuo) y gustos personales (contra el ahorro personal)
const PN = (k) => PERSONAS?.[k] || { el: 'Él', ella: 'Ella' }[k];
const GRUPOS = {
  casa: { nombre: 'Gastos de la casa', corto: 'Casa', sobra: '→ Pásenlo al ahorro mutuo', falta: '← Tómenlo del ahorro mutuo',
    btnSobra: 'Ya lo pasamos al ahorro mutuo', btnFalta: 'Ya lo tomamos del ahorro mutuo', bal: 'Ahorro mutuo' },
  personal: { nombre: `Gustos de ${PN('el')}`, corto: `Gustos ${PN('el')}`, sobra: '→ Va a su ahorro personal', falta: '← Sale de su ahorro personal',
    btnSobra: 'Ya lo pasé a mi ahorro', btnFalta: 'Ya lo tomé de mi ahorro', bal: `Ahorro de ${PN('el')}`, p: 'el' },
  personal_ella: { nombre: `Gustos de ${PN('ella')}`, corto: `Gustos ${PN('ella')}`, sobra: '→ Va a su ahorro personal', falta: '← Sale de su ahorro personal',
    btnSobra: 'Ya lo pasé a mi ahorro', btnFalta: 'Ya lo tomé de mi ahorro', bal: `Ahorro de ${PN('ella')}`, p: 'ella' },
};
// Bolsas del mes: la casa y los gustos de cada quien (mismas categorías, cada uno con su meta y su ahorro).
const GKEYS = ['casa', 'personal', 'personal_ella'];
// Tipos de categoría: de la casa o de gustos.
const CGRUPOS = ['casa', 'personal'], CGNOMBRE = { casa: 'Gastos de la casa', personal: 'Gustos (cada quien)' };
const grupoDe = (c) => (c?.grupo === 'personal' || c?.grupo === 'casa' ? c.grupo : norm(c?.nombre).includes('gusto') ? 'personal' : 'casa');
const catGrupo = (g) => (g === 'casa' ? 'casa' : 'personal');
// Un gusto es de quien lo registró; los de antes (sin persona) son de "el".
function grupoTx(t) {
  const c = S.cats.find((x) => norm(x.nombre) === norm(t.categoria));
  return grupoDe(c || { nombre: t.categoria }) === 'casa' ? 'casa' : t.persona === 'ella' ? 'personal_ella' : 'personal';
}
const cierreId = (key, g) => (g === 'casa' ? key : `${key}_${g}`);
const metaMes = (c, g = 'casa') => Number(g === 'personal_ella' ? c.metaMensualElla : c.metaMensual) || 0;
const metaSem = (c, g = 'casa') => {
  const s = Number(g === 'personal_ella' ? c.metaSemanalElla : c.metaSemanal) || 0, m = metaMes(c, g);
  return s > 0 ? s : m > 0 ? U.round2(m * 12 / 52) : 0;
};

function monthKey(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; }
const monthBudget = (g) => (g ? U.round2(sum(S.cats.filter((c) => grupoDe(c) === catGrupo(g)), (c) => metaMes(c, g))) : U.round2(sum(GKEYS, (k) => monthBudget(k))));
function monthResult(key, g) {
  const gastado = U.round2(sum(S.txs.filter((t) => t.fecha.startsWith(key + '-') && grupoTx(t) === g), (t) => t.cantidad));
  const presupuesto = monthBudget(g);
  return { presupuesto, gastado, resultado: U.round2(presupuesto - gastado) };
}
const monthLabel = (key) => `${U.MESES[+key.slice(5) - 1]} ${key.slice(0, 4)}`;

function cierreHTML(key, g) {
  const G = GRUPOS[g], { resultado } = monthResult(key, g), id = cierreId(key, g);
  const c = S.cierres.get(id), sobra = resultado >= 0;
  const head = `<div class="cierre ${sobra ? 'good' : 'bad'}" data-act="noop">
    <div class="cierre-k">${sobra ? 'Sobrante del mes' : 'Faltante del mes'}</div>
    <div class="cierre-v">${money(Math.abs(resultado))}</div>
    <div class="cierre-s">${sobra ? G.sobra : G.falta}</div>`;
  if (!c) return head + `<button class="btn primary block" data-act="cierre" data-v="${key}" data-g="${g}">${sobra ? G.btnSobra : G.btnFalta}</button></div>`;
  const changed = Math.abs((c.resultado ?? 0) - resultado) >= 1;
  return head + `<div class="cierre-done">✓ Hecho el ${U.fmtShort(c.hechoEl)}${c.por ? ` · ${esc(c.por.split('@')[0])}` : ''}${c.movId ? ' · transferencia registrada' : ''}</div>
    ${changed ? `<p class="hint">Los gastos cambiaron después del cierre (se registró ${money(Math.abs(c.resultado))}). Diferencia: ${money(Math.abs(resultado - c.resultado))}.</p>
      <button class="btn block" data-act="cierre" data-v="${key}" data-g="${g}">Actualizar cierre</button>` : ''}
    <button class="link block" data-act="uncierre" data-v="${id}">Deshacer</button></div>`;
}

function groupBlock(g, r, real, isCurrent, isPast) {
  const G = GRUPOS[g];
  const cats0 = catList().filter((c) => grupoDe(c) === catGrupo(g) && (c.configured || real.get(norm(c.nombre))));
  // En los gustos de cada quien solo salen las categorías con meta o con gasto de esa persona.
  const cats = g === 'casa' ? cats0 : cats0.filter((c) => metaMes(c, g) > 0 || real.get(norm(c.nombre)));
  if (!cats.length) return '';
  const gR = U.round2(sum(cats, (c) => real.get(norm(c.nombre)) || 0));
  const gM = U.round2(sum(cats, (c) => goalFor(c, g)));
  const rest = U.round2(gM - gR);
  let msg;
  if (isPast) msg = rest >= 0 ? `Sobraron <b>${money(rest)}</b>` : `Se pasaron <b>${money(-rest)}</b> de la meta`;
  else if (rest >= 0) {
    msg = `Quedan <b>${money(rest)}</b>`;
    if (isCurrent && S.mode === 'mes') {
      const daysLeft = U.parseISO(r.to).getDate() - new Date().getDate() + 1;
      if (daysLeft > 0) msg += ` <span class="muted">· ≈ ${money(rest / daysLeft)}/día</span>`;
    }
  } else msg = `Van <b>${money(-rest)}</b> arriba de la meta`;
  // Con una sola categoría, la tarjeta ya lo dice todo: se toca para ver sus movimientos.
  const una = cats.length === 1;
  // Con varias, las categorías van ocultas: se tocan en la tarjeta para desplegarlas.
  const kOpen = 'ini-' + g, abierto = S.open.has(kOpen);
  const pasadas = una ? 0 : cats.filter((c) => { const m = goalFor(c, g), v = real.get(norm(c.nombre)) || 0; return m > 0 && v > m; }).length;
  return `<section class="group">
    <div class="card hero tap" ${una ? `data-act="cat" data-v="${esc(cats[0].nombre)}" data-g="${g}"` : `data-act="grp" data-v="${kOpen}" aria-expanded="${abierto}"`}>
      <div class="card-k">${G.nombre}${una && norm(cats[0].nombre) !== norm(G.nombre) ? ` · ${esc(cats[0].nombre)}` : ''}</div>
      <div class="hero-row"><span class="card-v">${money(gR)}</span><span class="card-s">de ${money(gM)}</span></div>
      <div class="bar big"><i class="${barClass(gR, gM, false)}" style="width:${pct(gR, gM)}%"></i></div>
      <div class="hero-msg ${rest >= 0 ? 'good' : 'bad'}">${msg}</div>
      ${una ? '<div class="hero-link">Ver movimientos ›</div>'
        : `<div class="hero-link">${abierto ? 'Ocultar categorías' : `Ver ${cats.length} categorías`}${pasadas ? ` <span class="pill bad">${pasadas} pasada${pasadas === 1 ? '' : 's'} de la meta</span>` : ''}<span class="chev ${abierto ? 'open' : ''}">›</span></div>`}
      ${S.mode === 'mes' && isPast ? cierreHTML(monthKey(S.anchor), g) : ''}
    </div>
    ${una || !abierto ? '' : `<div class="cats" data-open="${kOpen}">${cats.map((c) => catRow(c, real.get(norm(c.nombre)) || 0, g)).join('')}</div>`}
  </section>`;
}

function periodHead() {
  const anio = S.mode === 'anio', r = anio ? null : periodRange(), hoy = U.todayISO();
  const isCurrent = anio ? S.graf.year === new Date().getFullYear() : hoy >= r.from && hoy <= r.to;
  return `<div class="period">
      <div class="seg">${[['mes', 'Mes'], ['semana', 'Semana'], ['anio', 'Año']].map(([k, t]) => `<button data-act="mode" data-v="${k}" class="${S.mode === k ? 'on' : ''}">${t}</button>`).join('')}</div>
      <div class="pnav"><button data-act="prev" aria-label="Anterior">‹</button><span>${anio ? S.graf.year : r.label}</span><button data-act="next" aria-label="Siguiente">›</button></div>
      ${isCurrent ? '' : '<button class="link" data-act="today">Ir a hoy</button>'}
    </div>`;
}

function renderInicio() {
  if (S.mode === 'anio') return renderAnio();
  const r = periodRange(), today = U.todayISO();
  const isCurrent = today >= r.from && today <= r.to, isPast = r.to < today;
  const head = periodHead();
  if (!S.txLoaded) { view.innerHTML = head + loadingView(); return; }
  if (!S.cats.length && !S.txs.length) {
    view.innerHTML = head + `<div class="empty-state"><h3>¡Bienvenidos!</h3><p>Crea sus categorías de gasto con su meta mensual.</p>
      <button class="btn primary" data-act="goto" data-v="ajustes">Configurar categorías</button></div>`;
    return;
  }
  const txs = S.txs.filter((t) => inRange(t, r));
  const realG = Object.fromEntries(GKEYS.map((g) => [g, new Map()]));
  txs.forEach((t) => { const m = realG[grupoTx(t)]; m.set(norm(t.categoria), (m.get(norm(t.categoria)) || 0) + t.cantidad); });
  let extra = '';
  if (S.mode === 'mes' && isPast) extra = resumenMesHTML(monthKey(S.anchor));
  else if (isCurrent && S.mode === 'mes' && new Date().getDate() <= 10) {
    const p = new Date(S.anchor.getFullYear(), S.anchor.getMonth() - 1, 1);
    if (p.getFullYear() === S.anchor.getFullYear() && S.txs.some((t) => t.fecha.startsWith(monthKey(p) + '-')))
      extra = `<button class="row-link recap-link" data-act="recap" data-v="${monthKey(p)}"><span>🎬 Resumen animado de ${U.MESES[p.getMonth()].toLowerCase()}</span><span>Ver ›</span></button>`;
  }
  view.innerHTML = head + (isCurrent ? pendHTML() : '') + extra + GKEYS.map((g) => groupBlock(g, r, realG[g], isCurrent, isPast)).join('') + `
    ${txs.length ? `<h3 class="sec">Últimos movimientos</h3><div class="txlist card-list">${[...txs].sort(byDateDesc).slice(0, 3).map((t) => txItem(t)).join('')}</div>
      <button class="link block" data-act="goto" data-v="historial">Ver todo el historial ›</button>` : ''}`;
}

// Resumen al cerrar el mes: cuánto gastaron, cuánto entró, cómo quedó cada bolsa y lo que dieron los ahorros.
function resumenMesHTML(key) {
  const gas = S.txs.filter((t) => t.fecha.startsWith(key + '-'));
  if (!gas.length && !S.movs.some((m) => m.fecha.startsWith(key + '-'))) return '';
  const [y, m] = key.split('-').map(Number);
  const pk = monthKey(new Date(y, m - 2, 1));
  const gT = U.round2(sum(gas, (t) => t.cantidad));
  const prevT = U.round2(sum(S.txs.filter((t) => t.fecha.startsWith(pk + '-')), (t) => t.cantidad));
  const ing = U.round2(sum(S.movs.filter((x) => x.tipo === 'ingreso' && x.fecha.startsWith(key + '-')), (x) => x.monto));
  let rend = 0;
  if (ctaReady()) efectos().rend.forEach((r) => { rend += r.porMes.get(key) || 0; });
  const grupos = GKEYS.map((g) => ({ g, ...monthResult(key, g) })).filter((x) => x.presupuesto || x.gastado);
  const d = U.round2(gT - prevT);
  return `<section class="card resumen">
    <div class="card-k">Resumen de ${U.MESES[m - 1].toLowerCase()}<button class="link rc-open" data-act="recap" data-v="${key}">🎬 Ver animado</button></div>
    <div class="res-grid">
      <div><span>Gastaron</span><b>${money(gT)}</b>${prevT ? `<em class="${d > 0 ? 'bad' : 'good'}">${d > 0 ? '▲' : '▼'} ${money(Math.abs(d))} vs. ${U.MESES[(m + 10) % 12].toLowerCase()}</em>` : ''}</div>
      <div><span>Entró</span><b class="good">${money(ing)}</b>${ing ? `<em>${ing >= gT ? `Quedaron ${money(ing - gT)}` : `Faltaron ${money(gT - ing)}`}</em>` : ''}</div>
      ${grupos.map((x) => `<div><span>${GRUPOS[x.g].corto}</span><b class="${x.resultado >= 0 ? 'good' : 'bad'}">${x.resultado >= 0 ? 'Sobró' : 'Faltó'} ${money(Math.abs(x.resultado))}</b><em>meta ${money(x.presupuesto)}</em></div>`).join('')}
      ${rend >= 0.01 ? `<div><span>Rendimientos</span><b class="good">+${money(rend)}</b></div>` : ''}
    </div>
  </section>`;
}

async function saveCierre(key, g, extra = {}) {
  const r = monthResult(key, g);
  try { await store.setCierre(cierreId(key, g), { ...r, grupo: g, mesClave: key, hechoEl: U.todayISO(), ...extra }); toast(`${GRUPOS[g].corto}: ${monthLabel(key)} cerrado`); }
  catch (e) { fail(e); }
}

function shiftPeriod(dir) {
  if (S.mode === 'anio') { S.graf.year += dir; ensureYear(); render(); return; }
  const a = new Date(S.anchor);
  if (S.mode === 'mes') { a.setDate(1); a.setMonth(a.getMonth() + dir); } else a.setDate(a.getDate() + 7 * dir);
  S.anchor = a; ensureYear(); render();
}

function openCatSheet(name, g = '') {
  const r = periodRange();
  const list = S.txs.filter((t) => inRange(t, r) && norm(t.categoria) === norm(name) && (!g || g === 'casa' || grupoTx(t) === g)).sort(byDateDesc);
  openSheet(`<h2>${esc(name)}${g && g !== 'casa' ? ` · ${esc(PN(GRUPOS[g].p))}` : ''}</h2>
    <p class="muted">${r.label} · ${list.length} movimiento${list.length === 1 ? '' : 's'} · <b>${money(sum(list, (t) => t.cantidad))}</b></p>
    <div class="txlist">${list.map((t) => txItem(t)).join('') || '<p class="empty">Sin movimientos en este periodo</p>'}</div>
    <button class="btn primary block" data-act="addcat" data-v="${esc(name)}">+ Agregar en ${esc(name)}</button>`);
}

// ---------------- Pendientes: pagos de tarjeta, fijos por confirmar y cierres de mes, en un solo lugar
function pendItems() {
  const items = [];
  if (ctaReady()) {
    const efs = efectos();
    S.cuentas.filter((c) => c.tipo === 'credito').forEach((c) => {
      const st = estadoTarjeta(c, efs);
      if (st.pagar > 0) items.push({ k: 'pago', f: st.fechaPago, c, st });
    });
  }
  pendientes().forEach((p) => items.push({ k: 'fijo', f: p.fechas[0], ...p }));
  if (S.plan && ctaReady()) {
    const hoy0 = new Date(), fin = new Date(hoy0.getFullYear(), hoy0.getMonth() + 1, 0).getDate();
    if (fin - hoy0.getDate() < 7) ['el', 'ella'].forEach((p) => { const a = planAvance(p); if (a.falta >= 1) items.push({ k: 'aporte', f: U.todayISO(), p, ...a }); });
  }
  const dr = deudasResumen();
  if (dr.n) items.push({ k: 'deuda', f: S.deudas.reduce((m, d) => (d.fecha > m ? d.fecha : m), ''), ...dr });
  const hoy = new Date();
  if (S.cierresLoaded && S.txLoaded && S.year === hoy.getFullYear()) {
    const p = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1), pk = monthKey(p);
    if (p.getFullYear() === hoy.getFullYear()) GKEYS.forEach((g) => {
      if (S.txs.some((t) => t.fecha.startsWith(pk + '-') && grupoTx(t) === g) && !S.cierres.has(cierreId(pk, g)))
        items.push({ k: 'cierre', f: U.toISO(new Date(hoy.getFullYear(), hoy.getMonth(), 0)), key: pk, g, res: monthResult(pk, g).resultado });
    });
  }
  return items.sort((a, b) => a.f.localeCompare(b.f));
}
function pendHTML() {
  const items = pendItems();
  if (!items.length) return '';
  const pagos = items.filter((i) => i.k === 'pago'), fijos = items.filter((i) => i.k === 'fijo'), cier = items.filter((i) => i.k === 'cierre');
  const resumen = [
    pagos.length === 1 ? `Pago de ${pagos[0].c.nombre} ${pagos[0].st.diasPago < 0 ? 'vencido' : enDias(pagos[0].st.diasPago)}` : pagos.length ? `${pagos.length} pagos de tarjeta` : '',
    fijos.length ? `${fijos.length} por confirmar` : '',
    cier.length ? `cierre de ${U.MESES[+cier[0].key.slice(5) - 1].toLowerCase()}` : '',
    ...items.filter((i) => i.k === 'deuda').map(deudaFrase),
    items.some((i) => i.k === 'aporte') ? 'aportaciones del mes' : '',
  ].filter(Boolean).join(' · ');
  const urg = pagos.some((i) => i.st.diasPago <= 2);
  const open = S.pendOpen;
  return `<section class="card pend ${urg ? 'urg' : ''}">
    <button class="pend-head" data-act="pendtoggle" aria-expanded="${open}">
      ${gico('pend')}<span class="grow"><b>Pendientes · ${items.length}</b><span class="sub">${esc(resumen)}</span></span><span class="chev ${open ? 'open' : ''}">›</span>
    </button>
    ${open ? `<div class="pend-body" data-open="pend">${items.map(pendItemHTML).join('')}${fijos.length ? '<p class="hint">En los fijos, toca el nombre para cambiar el monto antes de registrarlo.</p>' : ''}</div>` : ''}
  </section>`;
}
// Dicho desde quien usa el celular: "Jacque te debe $290" / "Le debes $290 a Uzziel".
function deudaFrase(i) {
  const m = money(Math.abs(i.n));
  return S.yo === i.acreedor ? `${persona(i.deudor)} te debe ${m}` : S.yo === i.deudor ? `Le debes ${m} a ${persona(i.acreedor)}` : `${i.txt} ${m}`;
}
const mini = (key) => `<i class="mini g-${key}">${ICON[GICO[key]]}</i>`;
function pendItemHTML(i) {
  if (i.k === 'aporte') {
    return `<div class="pend-row">
      <button class="pend-main" data-act="opengrp" data-v="plan"><b>${mini('plan')}Aportaciones de ${esc(persona(i.p))}</b><span>Lleva ${i.pct}% del mes</span></button>
      <span class="pend-amt">${money(i.falta)}</span>
      <span class="pend-btns"><button class="btn sm" data-act="opengrp" data-v="plan">Ver</button></span></div>`;
  }
  if (i.k === 'deuda') {
    return `<div class="pend-row">
      <button class="pend-main" data-act="opengrp" data-v="deu"><b>${mini('deu')}${esc(S.yo === i.acreedor ? `${persona(i.deudor)} te debe` : S.yo === i.deudor ? `Le debes a ${persona(i.acreedor)}` : i.txt)}</b><span>Entre ustedes</span></button>
      <span class="pend-amt">${money(Math.abs(i.n))}</span>
      <span class="pend-btns"><button class="btn sm primary" data-act="saldar">Saldar</button></span></div>`;
  }
  if (i.k === 'pago') {
    const a = avisoTarjeta(i.st);
    return `<div class="pend-row">
      <button class="pend-main" data-act="cta" data-v="${esc(i.c.id)}"><b>${mini('cre')}${esc(i.c.nombre)}</b><span class="${a.cls}">${a.txt}</span></button>
      <span class="pend-amt">${money(i.st.pagar)}</span>
      <span class="pend-btns"><button class="btn sm primary" data-act="pagartarjeta" data-v="${esc(i.c.id)}">Pagar tarjeta</button></span></div>`;
  }
  if (i.k === 'cierre') {
    const G = GRUPOS[i.g], sobra = i.res >= 0;
    return `<div class="pend-row">
      <span class="pend-main"><b>${mini('aho')}Cierre de ${U.MESES[+i.key.slice(5) - 1].toLowerCase()} · ${G.corto}</b><span>${sobra ? 'Sobrante' : 'Faltante'}: ${(sobra ? G.sobra : G.falta).replace(/^[→←] /, '').toLowerCase()}</span></span>
      <span class="pend-amt ${sobra ? 'good' : 'bad'}">${money(Math.abs(i.res))}</span>
      <span class="pend-btns"><button class="btn sm primary" data-act="cierre" data-v="${i.key}" data-g="${i.g}">Cerrar el mes</button></span></div>`;
  }
  const { r, fechas } = i;
  return `<div class="pend-row">
      <button class="pend-main" data-act="recpre" data-v="${esc(r.id)}"><b>${mini('fij')}${esc(r.nombre)}</b><span>${U.fmtDay(fechas[0])}${fechas.length > 1 ? ` (y ${fechas.length - 1} más)` : ''} · ${r.tipo === 'ingreso' ? esc(persona(r.persona)) : esc(r.categoria)}</span></button>
      <span class="pend-amt ${r.tipo === 'ingreso' ? 'good' : ''}">${r.tipo === 'ingreso' ? '+' : '−'}${money(r.monto)}</span>
      <span class="pend-btns"><button class="btn sm primary" data-act="recok" data-v="${esc(r.id)}">Registrar</button><button class="btn sm" data-act="recskip" data-v="${esc(r.id)}">Omitir</button></span></div>`;
}

// ---------------- Historial: gastos, ingresos y transferencias en un solo lugar
const HTIPOS = [['todo', 'Todo'], ['gastos', 'Gastos'], ['ingresos', 'Ingresos'], ['transf', 'Transferencias']];
function histItems() {
  const h = S.hist, q = norm(h.q), pre = h.year + '-';
  const enMes = (f) => f.startsWith(pre) && (h.month < 0 || +f.slice(5, 7) === h.month + 1);
  const out = [];
  if (h.tipo === 'todo' || h.tipo === 'gastos') S.txs.forEach((t) => {
    if (enMes(t.fecha) && (!h.cats.size || h.cats.has(norm(t.categoria)))
      && (!q || norm(`${t.concepto} ${t.notas} ${t.categoria} ${t.cantidad} ${t.id} ${ctaById(t.cuentaId)?.nombre || ''}`).includes(q))) out.push({ k: 'gasto', fecha: t.fecha, id: t.id, t });
  });
  if (!h.cats.size && h.tipo !== 'gastos') S.movs.forEach((m) => {
    if (!enMes(m.fecha)) return;
    const k = m.tipo === 'ingreso' ? 'ingreso' : 'transf';
    if (h.tipo !== 'todo' && (h.tipo === 'ingresos') !== (k === 'ingreso')) return;
    const txt = `${m.concepto} ${m.notas} ${m.monto} ${m.tipo === 'ingreso' ? persona(m.persona) : ''} ${[m.cuentaId, m.deId, m.aId].map((id) => ctaById(id)?.nombre || '').join(' ')}`;
    if (q && !norm(txt).includes(q)) return;
    out.push({ k, fecha: m.fecha, id: m.id, m });
  });
  return out.sort((a, b) => b.fecha.localeCompare(a.fecha) || String(b.id).localeCompare(String(a.id)));
}
function movItem(m) {
  let meta, amt;
  if (m.tipo === 'ingreso') {
    meta = `<span class="pill ing">Ingreso</span> · ${esc(persona(m.persona))}${ctaById(m.cuentaId) ? ` · ${esc(ctaById(m.cuentaId).nombre)}` : ''}${m.fijoId ? ' · fijo' : ''}`;
    amt = `<div class="tx-a good">+${money(m.monto)}</div>`;
  } else if (m.tipo === 'ajuste') {
    meta = `<span class="pill neu">Ajuste</span> · ${esc(ctaById(m.cuentaId)?.nombre || 'cuenta eliminada')}`;
    amt = `<div class="tx-a muted">${m.monto > 0 ? '+' : '−'}${money(Math.abs(m.monto))}</div>`;
  } else {
    meta = `<span class="pill neu">Transferencia</span> · ${esc(ctaById(m.deId)?.nombre || '¿?')} → ${esc(ctaById(m.aId)?.nombre || '¿?')}`;
    amt = `<div class="tx-a muted">${money(m.monto)}</div>`;
  }
  return `<button class="tx" data-act="mov" data-v="${esc(m.id)}"><div class="tx-l"><div class="tx-c">${esc(m.concepto)}</div><div class="tx-m">${meta}</div></div>${amt}</button>`;
}
function renderHistorial() {
  const h = S.hist;
  view.innerHTML = `<div class="filters">
      <div class="seg full htipo">${HTIPOS.map(([k, t]) => `<button data-act="htipo" data-v="${k}" class="${h.tipo === k ? 'on' : ''}">${t}</button>`).join('')}</div>
      <div class="row2">
        <select id="hYear" aria-label="Año">${yearOptions(h.year)}</select>
        <select id="hMonth" aria-label="Mes"><option value="-1">Todo el año</option>${U.MESES.map((m, i) => `<option value="${i}" ${i === h.month ? 'selected' : ''}>${m}</option>`).join('')}</select>
      </div>
      <input id="q" type="search" placeholder="Buscar concepto, nota, cuenta, monto…" value="${esc(h.q)}" autocomplete="off">
      ${h.tipo === 'todo' || h.tipo === 'gastos' ? `<div class="chips scroll">${catList().map((c) => `<button class="chip ${h.cats.has(norm(c.nombre)) ? 'on' : ''}" data-act="hcat" data-v="${esc(norm(c.nombre))}">${esc(c.nombre)}</button>`).join('')}</div>` : ''}
    </div>
    <div id="histTotals" class="totals"></div>
    <div id="histList"></div>`;
  updateHistList();
}
function updateHistList() {
  const box = $('#histList'); if (!box) return;
  if (!S.txLoaded || !S.movLoaded) { box.innerHTML = loadingView(); $('#histTotals').innerHTML = ''; return; }
  const list = histItems(), tipo = S.hist.tipo;
  const gas = list.filter((i) => i.k === 'gasto'), ing = list.filter((i) => i.k === 'ingreso'), tr = list.filter((i) => i.k === 'transf');
  const totG = (arr) => sum(arr, (i) => i.t.cantidad), totI = (arr) => sum(arr, (i) => i.m.monto);
  let tot;
  if (tipo === 'gastos') tot = GKEYS.map((g) => `<span>${GRUPOS[g].corto} <b>${money(totG(gas.filter((i) => grupoTx(i.t) === g)))}</b></span>`).join('');
  else if (tipo === 'ingresos') tot = ['el', 'ella'].map((p) => `<span>${esc(persona(p))} <b class="good">${money(totI(ing.filter((i) => i.m.persona === p)))}</b></span>`).join('');
  else if (tipo === 'transf') tot = `<span>Movido entre cuentas <b>${money(totI(tr.filter((i) => i.m.tipo === 'transferencia')))}</b></span>`;
  else tot = `<span>Gastos <b>${money(totG(gas))}</b></span><span>Ingresos <b class="good">${money(totI(ing))}</b></span>`;
  $('#histTotals').innerHTML = `<span>${list.length} mov.</span>${tot}`;
  const days = new Map();
  list.forEach((i) => { if (!days.has(i.fecha)) days.set(i.fecha, []); days.get(i.fecha).push(i); });
  box.innerHTML = [...days].map(([f, items]) => {
    const dg = totG(items.filter((i) => i.k === 'gasto')), di = totI(items.filter((i) => i.k === 'ingreso'));
    return `<div class="day"><div class="day-h"><span>${U.fmtDay(f)}</span><span>${dg ? money(dg) : ''}${di ? ` <em class="good">+${money(di)}</em>` : ''}</span></div>
      <div class="txlist card-list">${items.map((i) => (i.k === 'gasto' ? txItem(i.t, false) : movItem(i.m))).join('')}</div></div>`;
  }).join('') || '<p class="empty">No hay movimientos con estos filtros</p>';
}

// ---------------- Vista Año (dentro de Inicio): balance con los ahorros, mes a mes y gráficas
async function renderAnio() {
  const y = S.graf.year;
  const head = periodHead();
  if (!S.txLoaded) { view.innerHTML = head + loadingView(); return; }
  const txs = S.txs.filter((t) => t.fecha.startsWith(y + '-'));
  const G = Object.fromEntries(GKEYS.map((g) => [g, Array(12).fill(0)]));
  txs.forEach((t) => { G[grupoTx(t)][+t.fecha.slice(5, 7) - 1] += t.cantidad; });
  const ing = Array(12).fill(0);
  S.movs.forEach((m) => { if (m.tipo === 'ingreso' && m.fecha.startsWith(y + '-')) ing[+m.fecha.slice(5, 7) - 1] += m.monto; });
  const pres = Object.fromEntries(GKEYS.map((g) => [g, monthBudget(g)]));
  const bolsas = GKEYS.filter((g) => g === 'casa' || pres[g] || G[g].some(Boolean));
  const today = U.todayISO();
  const lastM = y < now.getFullYear() ? 11 : y > now.getFullYear() ? -1 : now.getMonth();
  const firstM = [...Array(12).keys()].find((i) => GKEYS.some((g) => G[g][i])) ?? -1;
  const key = (i) => `${y}-${String(i + 1).padStart(2, '0')}`;
  const closed = (i) => U.toISO(new Date(y, i + 1, 0)) < today;
  const meses = firstM < 0 ? [] : [...Array(lastM + 1).keys()].filter((i) => i >= firstM);
  const cerrados = meses.filter(closed);
  const dm = S.graf.donutMonth;

  const card = (g) => {
    const neto = U.round2(sum(cerrados, (i) => pres[g] - G[g][i]));
    const hechos = cerrados.filter((i) => S.cierres.has(cierreId(key(i), g))).length;
    return `<div class="card"><div class="card-k">${GRUPOS[g].corto} · ${GRUPOS[g].bal.toLowerCase()}</div>
      <div class="card-v ${neto >= 0 ? 'good' : 'bad'}">${neto >= 0 ? '+' : '−'}${money(Math.abs(neto))}</div>
      <div class="card-s">${neto >= 0 ? 'Sobrantes al ahorro' : 'Tomado del ahorro'}<br>Gastado ${money(sum(G[g]))} · meta ${money(pres[g])}/mes<br>${cerrados.length ? `${hechos} de ${cerrados.length} cierres hechos` : 'Sin meses cerrados'}</div></div>`;
  };
  const cell = (g, i) => {
    const res = U.round2(pres[g] - G[g][i]);
    const done = closed(i) && S.cierres.has(cierreId(key(i), g));
    return `<td><b class="${res >= 0 ? 'good' : 'bad'}">${res >= 0 ? '+' : '−'}${money(Math.abs(res))}</b>${done ? ' <span class="good">✓</span>' : ''}<small>gastó ${money(G[g][i])}</small></td>`;
  };
  const rows = meses.map((i) => {
    const pend = closed(i) && GKEYS.some((g) => G[g][i] && !S.cierres.has(cierreId(key(i), g)));
    return `<tr data-act="gotomonth" data-v="${i}"><td>${U.MESES[i].slice(0, 3)}${!closed(i) ? '<small>en curso</small>' : pend ? '<small class="warn">pendiente</small>' : ''}</td>${bolsas.map((g) => cell(g, i)).join('')}</tr>`;
  }).join('');

  view.innerHTML = head + `
    <section class="summary">${bolsas.map(card).join('')}</section>
    <h3 class="sec">Mes a mes</h3>
    <p class="hint">Resultado = meta − gasto. Positivo va al ahorro; negativo sale del ahorro. ✓ = cierre hecho. Toca un mes para abrirlo.</p>
    <div class="table-wrap"><table class="tbl tbl2"><thead><tr><th>Mes</th>${bolsas.map((g) => `<th>${g === 'casa' ? 'Casa' : esc(PN(GRUPOS[g].p))}</th>`).join('')}</tr></thead><tbody>${rows || `<tr><td colspan="${bolsas.length + 1}" class="empty">Sin datos</td></tr>`}</tbody></table></div>
    <h3 class="sec">Evolución mensual</h3>
    <div class="chart-box"><canvas id="chEvo"></canvas></div>
    <h3 class="sec">Gastos por categoría</h3>
    <select id="gDonut" aria-label="Periodo de la gráfica"><option value="-1">Todo ${y}</option>${U.MESES.map((m, i) => `<option value="${i}" ${i === dm ? 'selected' : ''}>${m}</option>`).join('')}</select>
    <div class="chart-box donut"><canvas id="chDonut"></canvas></div>
    <div id="legend" class="legend"></div>`;

  try { if (!window.Chart) await U.loadScript(CHART_JS); } catch { $('#chEvo').parentElement.innerHTML = '<p class="empty">No se pudieron cargar las gráficas.</p>'; return; }
  if (view.dataset.tab !== 'inicio' || S.mode !== 'anio' || !$('#chEvo')) return;
  const css = getComputedStyle(document.documentElement);
  const col = (v) => css.getPropertyValue(v).trim();
  Chart.defaults.color = col('--muted'); Chart.defaults.borderColor = col('--line');
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  const tip = { callbacks: { label: (c) => ` ${c.dataset.label || c.label}: ${money(c.parsed.y ?? c.parsed)}` } };
  const line = (label, v, color) => ({ type: 'line', label, data: Array(12).fill(v), borderColor: color, borderDash: [5, 4], pointRadius: 0, borderWidth: 2 });
  charts.push(new Chart($('#chEvo'), {
    data: {
      labels: U.MES_CORTO,
      datasets: [
        { type: 'bar', label: 'Casa', data: G.casa, backgroundColor: col('--accent'), borderRadius: 4 },
        ...bolsas.filter((g) => g !== 'casa').map((g) => ({ type: 'bar', label: GRUPOS[g].corto, data: G[g], backgroundColor: g === 'personal' ? '#f59e0b' : '#ec4899', borderRadius: 4 })),
        ...(ing.some(Boolean) ? [{ type: 'line', label: 'Ingresos', data: ing, borderColor: col('--good'), backgroundColor: col('--good'), pointRadius: 3, borderWidth: 2, tension: 0.3 }] : []),
        ...(pres.casa ? [line('Meta casa', pres.casa, col('--accent'))] : []),
        ...bolsas.filter((g) => g !== 'casa' && pres[g]).map((g) => line(`Meta ${GRUPOS[g].corto.toLowerCase()}`, pres[g], g === 'personal' ? '#f59e0b' : '#ec4899')),
      ],
    },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 12 } }, tooltip: tip },
      scales: { y: { beginAtZero: true, suggestedMax: Math.max(...Object.values(pres)) * 1.1, ticks: { callback: (v) => moneyShort(v) } }, x: { grid: { display: false } } } },
  }));
  const dTx = txs.filter((t) => dm < 0 || +t.fecha.slice(5, 7) === dm + 1);
  const byCat = new Map(); dTx.forEach((t) => byCat.set(t.categoria, (byCat.get(t.categoria) || 0) + t.cantidad));
  const entries = [...byCat].sort((p, q) => q[1] - p[1]);
  const palette = ['#6366f1', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#84cc16', '#f97316', '#64748b'];
  const total = sum(entries, (e) => e[1]);
  if (!entries.length) { $('#chDonut').parentElement.innerHTML = '<p class="empty">Sin gastos en este periodo</p>'; return; }
  charts.push(new Chart($('#chDonut'), {
    type: 'doughnut',
    data: { labels: entries.map((e) => e[0]), datasets: [{ data: entries.map((e) => e[1]), backgroundColor: entries.map((_, i) => palette[i % palette.length]), borderWidth: 0 }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { display: false }, tooltip: tip } },
  }));
  $('#legend').innerHTML = entries.map((e, i) => `<div><i style="background:${palette[i % palette.length]}"></i><span>${esc(e[0])}</span><b>${money(e[1])}</b><em>${Math.round((e[1] / total) * 100)}%</em></div>`).join('');
}

// ---------------- Ajustes
function renderAjustes() {
  const cats = catList().filter((c) => c.configured);
  view.innerHTML = `
    ${isDemo ? `<div class="notice">${PROTO ? '<b>Prototipo:</b> datos de ejemplo guardados solo en este navegador. Nada de esto toca su app real.' : '<b>Modo demo:</b> los datos se guardan solo en este navegador. Para usarla en serio, configura Firebase en <code>js/config.js</code> (ver README).'}</div>` : ''}
    <h3 class="sec">Categorías y metas</h3>
    <p class="hint">Las de la <b>casa</b> cierran contra el ahorro mutuo. Los <b>gustos</b> son las mismas categorías para los dos, pero cada quien tiene su meta y cierra contra su propio ahorro. Si no pones meta semanal, se calcula de la mensual (×12 ÷ 52).</p>
    ${CGRUPOS.map((g) => { const cs = cats.filter((c) => grupoDe(c) === g);
      const tot = g === 'casa' ? money(monthBudget('casa')) : `${esc(PN('el'))} ${money(monthBudget('personal'))} · ${esc(PN('ella'))} ${money(monthBudget('personal_ella'))}`;
      return `<div class="grp-h"><span>${CGNOMBRE[g]}</span><b>${tot}${g === 'casa' ? '/mes' : ''}</b></div>
    <div class="list">${cs.map((c) => `<button class="li" data-act="editcat" data-v="${esc(c.id)}">
        <span class="li-t"><i class="dot ${g}"></i>${esc(c.nombre)}</span>
        <span class="li-s">${g === 'casa' ? `${money(c.metaMensual)}/mes · ${money(weeklyGoal(c))}/sem${c.metaSemanal ? '' : ' (aprox.)'}`
          : `${esc(PN('el'))} ${money(metaMes(c, 'personal'))}/mes · ${esc(PN('ella'))} ${money(metaMes(c, 'personal_ella'))}/mes`}</span></button>`).join('') || '<p class="empty">Sin categorías</p>'}</div>`; }).join('')}
    <button class="btn block" data-act="newcat">+ Nueva categoría</button>

    <h3 class="sec">Datos</h3>
    <div class="list">
      <button class="li" data-act="import-tx"><span class="li-t">Importar movimientos (CSV)</span><span class="li-s">De tu hoja: Archivo › Descargar › CSV (pestaña de transacciones)</span></button>
      <button class="li" data-act="import-cat"><span class="li-t">Importar categorías y metas (CSV)</span><span class="li-s">La pestaña “Configuracion” descargada como CSV</span></button>
      <button class="li" data-act="export"><span class="li-t">Exportar todo a CSV</span><span class="li-s">Para abrirlo en Sheets o Excel cuando quieran</span></button>
    </div>

    <h3 class="sec">Cuenta</h3>
    <div class="list">
      <div class="li static"><span class="li-t">${esc(S.user.name)}</span><span class="li-s">${esc(S.user.email)}</span></div>
      ${S.yoAuto ? `<div class="li static"><span class="li-t">Sesión de: ${esc(persona(S.yo))}</span><span class="li-s">Por tu correo de Google. En gastos e ingresos solo salen tus cuentas y las compartidas</span></div>`
        : `<button class="li" data-act="yo"><span class="li-t">Este celular es de: ${S.yo ? esc(persona(S.yo)) : 'sin elegir'}</span><span class="li-s">En gastos e ingresos solo salen tus cuentas y las compartidas · toca para cambiar</span></button>`}
      <div class="li static"><span class="li-t">Tema</span>
        <div class="seg full" id="temaSeg">${Object.entries(TEMAS).map(([k, t]) => `<button type="button" data-act="tema" data-v="${k}" class="${(pref('tema', 'auto') === k) ? 'on' : ''}">${t}</button>`).join('')}</div></div>
      <button class="li" data-act="tuto"><span class="li-t">Ver el tutorial otra vez</span><span class="li-s">Un recorrido rápido por la app</span></button>
      <button class="li" data-act="discreto"><span class="li-t">Modo discreto</span><span class="li-s">${S.discreto ? 'Montos ocultos · toca para mostrarlos' : 'Oculta los montos cuando enseñes el celular (también con el ojo de arriba)'}</span></button>
      ${isDemo ? '<button class="li" data-act="resetdemo"><span class="li-t bad">Reiniciar datos de ejemplo</span></button>' : '<button class="li" data-act="logout"><span class="li-t bad">Cerrar sesión</span></button>'}
    </div>
    <input type="file" id="fileIn" accept=".csv,text/csv" hidden>
    <p class="foot">${esc(APP_NAME)} · ${isDemo ? 'demo local' : 'sincronizado con Firebase'}</p>`;
}

// ------------------------------------------------------------------ formularios
function openTxForm(tx = null, presetCat = '', pre = {}) {
  const editing = !!tx;
  const cats = catList().filter((c) => c.configured || (tx && norm(c.nombre) === norm(tx.categoria)));
  let sel = tx?.categoria || presetCat || '';
  const conceptos = [...new Set([...S.txs].sort(byDateDesc).map((t) => t.concepto).filter(Boolean))].slice(0, 40);
  if (!editing && !S.yo && !pre.onCreate) return askYo(() => openTxForm(tx, presetCat, pre));
  const pagables = (c) => c.tipo !== 'ahorro' && (editing || misCta(c) || c.id === tx?.cuentaId);
  const conCuentas = S.cuentas.some(pagables);
  let selCta = tx ? (tx.cuentaId || '') : (pre.cuentaId ?? lastCta());
  if (!tx && selCta && !pagables(ctaById(selCta) || {})) selCta = '';

  const nuevo = !editing && !pre.onCreate;
  const deuTx = editing ? S.deudas.find((d) => d.txId === tx.id) : null;
  const yoTx = deuTx ? otra(deuTx.deudor) : S.yo;
  let parte = deuTx?.parte || (deuTx ? 'todo' : '');
  let perG = tx?.persona || pre.persona || S.yo || 'el';
  const esGusto = (n) => grupoDe(S.cats.find((c) => norm(c.nombre) === norm(n)) || { nombre: n || '' }) === 'personal' && !!n;
  openSheet(`<h2>${editing ? 'Editar gasto' : pre.onCreate ? 'Confirmar gasto fijo' : 'Nuevo gasto'}</h2>
    ${nuevo ? kindSeg('gasto') : ''}
    <form id="txf" autocomplete="off" novalidate>
      <label class="amount"><span>$</span><input name="cantidad" inputmode="decimal" placeholder="0.00" value="${tx ? tx.cantidad : (pre.cantidad ?? '')}" aria-label="Cantidad"></label>
      <div class="field-label">Categoría</div>
      <div class="chips wrap" id="catChips">${cats.map((c) => `<button type="button" class="chip ${isAhorro(c.nombre) ? 'save' : ''} ${norm(c.nombre) === norm(sel) ? 'on' : ''}" data-cat="${esc(c.nombre)}">${esc(c.nombre)}</button>`).join('')
        || '<p class="hint">Primero crea categorías en Ajustes.</p>'}</div>
      <div id="gustoBox"><div class="field-label sp">¿De quién es este gusto?</div>
        <div class="seg full" id="gustoSeg">${['el', 'ella'].map((p) => `<button type="button" data-k="${p}" class="${p === perG ? 'on' : ''}">${esc(PN(p))}</button>`).join('')}</div></div>
      ${conCuentas ? `<div class="field-label sp">Pagado con</div>${ctaChips('payChips', selCta, { none: 'Sin cuenta', filter: pagables })}` : ''}
      <label class="field"><span>Concepto</span><input name="concepto" list="dlConceptos" value="${esc(tx?.concepto || pre.concepto || '')}" placeholder="Ej. Walmart, gasolina…"></label>
      <datalist id="dlConceptos">${conceptos.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      <div class="row2">
        <label class="field"><span>Fecha</span><input type="date" name="fecha" value="${tx?.fecha || pre.fecha || U.todayISO()}"></label>
        <label class="field"><span>Notas</span><input name="notas" value="${esc(tx?.notas || pre.notas || '')}" placeholder="Opcional"></label>
      </div>
      ${yoTx ? `<div class="field-label sp">¿Lo pagaste ${deuTx && yoTx !== S.yo ? `(${esc(persona(yoTx))})` : ''} por ${esc(persona(otra(yoTx)))}?</div>
        <div class="seg full" id="parteSeg">${[['', 'No'], ['mitad', 'La mitad'], ['todo', 'Todo']].map(([k, t]) => `<button type="button" data-k="${k}" class="${k === parte ? 'on' : ''}">${t}</button>`).join('')}</div>
        <p class="hint" id="parteHint"></p>` : ''}
      <p class="form-err" id="txErr"></p>
      <div class="form-actions">
        ${editing ? '<button type="button" class="btn danger" id="delBtn">Eliminar</button>' : ''}
        <button class="btn primary grow" type="submit">Guardar</button>
      </div>
      ${editing ? `<p class="foot">${esc(tx.id)}${tx.creadoPor ? ` · creado por ${esc(tx.creadoPor)}` : ''}</p>` : ''}
    </form>`);

  const f = $('#txf');
  if (nuevo) bindKind('gasto', () => f.cantidad.value);
  $('#catChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]'); if (!b) return;
    sel = b.dataset.cat; $('#txErr').textContent = ''; $('#gustoBox').hidden = !esGusto(sel);
    $('#catChips').querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === b));
  });
  bindChips($('#payChips'), (v) => { selCta = v; });
  $('#gustoBox').hidden = !esGusto(sel);
  bindSeg($('#gustoSeg'), 'k', (v) => { perG = v; });
  if (!editing) setTimeout(() => f.cantidad.focus(), 250);
  const parteTxt = () => {
    const h = $('#parteHint'); if (!h) return;
    const m = U.round2(U.parseAmount(f.cantidad.value) || 0), x = parte === 'mitad' ? U.round2(m / 2) : m;
    h.textContent = !parte ? 'Si fue algo de los dos o tuyo, déjalo en No.'
      : `${persona(otra(yoTx))} le deberá ${m ? money(x) : 'eso'} a ${persona(yoTx)}. Se anota en Cuentas › Entre ustedes.`;
  };
  bindSeg($('#parteSeg'), 'k', (v) => { parte = v; parteTxt(); });
  f.cantidad.addEventListener('input', parteTxt); parteTxt();
  const syncDeuda = (txId, d) => {
    if (!yoTx) return;
    const id = deuTx?.id || `D-${txId}`;
    if (!parte) { if (deuTx) store.deleteDeuda(deuTx.id).catch(fail); return; }
    store.saveDeuda({ id, tipo: 'deuda', deudor: otra(yoTx), parte, txId, fecha: d.fecha, concepto: d.concepto,
      monto: parte === 'mitad' ? U.round2(d.cantidad / 2) : d.cantidad }).catch(fail);
  };

  f.addEventListener('submit', (e) => {
    e.preventDefault();
    let data;
    try { data = U.cleanTx({ cantidad: f.cantidad.value, categoria: sel, concepto: f.concepto.value, fecha: f.fecha.value, notas: f.notas.value, ...(conCuentas ? { cuentaId: selCta } : {}), ...(esGusto(sel) ? { persona: perG } : {}) }); }
    catch (err) { $('#txErr').textContent = err.message; return; }
    if (conCuentas && !editing) { try { localStorage.setItem('gp_last_cta', selCta); } catch {} }
    if (editing) {
      const same = ['fecha', 'categoria', 'concepto', 'cantidad', 'notas', 'cuentaId', 'persona'].every((k) => String(data[k] ?? '') === String(tx[k] ?? ''));
      const mismaParte = parte === (deuTx?.parte || (deuTx ? 'todo' : ''));
      closeSheet();
      if (same && mismaParte) return;
      if (!same) store.updateTx(tx.id, data).catch(fail);
      syncDeuda(tx.id, data);
      toast('Movimiento actualizado');
    } else {
      const id = U.newTxId();
      store.addTx({ ...data, id }).catch(fail);
      syncDeuda(id, data);
      pre.onCreate?.();
      closeSheet();
      toast(parte ? `Guardado · ${persona(otra(yoTx))} te debe ${money(parte === 'mitad' ? U.round2(data.cantidad / 2) : data.cantidad)}` : `Guardado: ${money(data.cantidad)} en ${data.categoria}`);
    }
  });
  $('#delBtn')?.addEventListener('click', (e) => armConfirm(e.currentTarget, '¿Seguro? Toca otra vez', () => {
    store.deleteTx(tx.id).catch(fail); if (deuTx) store.deleteDeuda(deuTx.id).catch(fail);
    closeSheet(); toast('Movimiento eliminado');
  }));
}

function openCatForm(cat = null) {
  openSheet(`<h2>${cat ? 'Editar categoría' : 'Nueva categoría'}</h2>
    <form id="catf" autocomplete="off" novalidate>
      <label class="field"><span>Nombre</span><input name="nombre" value="${esc(cat?.nombre || '')}" placeholder="Ej. Súper, Gasolina"></label>
      <div class="field-label" style="margin-top:12px">Tipo</div>
      <div class="seg full" id="grpSeg">${CGRUPOS.map((g) => `<button type="button" data-g="${g}" class="${grupoDe(cat || {}) === g ? 'on' : ''}">${CGNOMBRE[g]}</button>`).join('')}</div>
      <div class="field-label sp" id="metaEl">Meta de ${esc(PN('el'))}</div>
      <div class="row2">
        <label class="field"><span>Meta mensual</span><input name="metaMensual" inputmode="decimal" value="${cat?.metaMensual || ''}" placeholder="0"></label>
        <label class="field"><span>Meta semanal</span><input name="metaSemanal" inputmode="decimal" value="${cat?.metaSemanal || ''}" placeholder="auto"></label>
      </div>
      <div id="metaElla">
        <div class="field-label sp">Meta de ${esc(PN('ella'))}</div>
        <div class="row2">
          <label class="field"><span>Meta mensual</span><input name="metaMensualElla" inputmode="decimal" value="${cat?.metaMensualElla || ''}" placeholder="0"></label>
          <label class="field"><span>Meta semanal</span><input name="metaSemanalElla" inputmode="decimal" value="${cat?.metaSemanalElla || ''}" placeholder="auto"></label>
        </div>
      </div>
      <p class="form-err" id="catErr"></p>
      <div class="form-actions">
        ${cat ? '<button type="button" class="btn danger" id="delCat">Eliminar</button>' : ''}
        <button class="btn primary grow" type="submit">Guardar</button>
      </div>
    </form>`);
  const f = $('#catf');
  let grp = grupoDe(cat || {});
  const syncG = () => { $('#metaEl').hidden = grp === 'casa'; $('#metaElla').hidden = grp === 'casa'; };
  $('#grpSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-g]'); if (!b) return; grp = b.dataset.g; $('#grpSeg').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); syncG(); });
  syncG();
  if (!cat) setTimeout(() => f.nombre.focus(), 250);

  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nombre = f.nombre.value.trim().replace(/\s+/g, ' ');
    if (!nombre) { $('#catErr').textContent = 'Escribe un nombre'; return; }
    if (S.cats.some((c) => c.id !== cat?.id && norm(c.nombre) === norm(nombre))) { $('#catErr').textContent = 'Ya existe una categoría con ese nombre'; return; }
    if (isAhorro(nombre)) { $('#catErr').textContent = 'La app ahora es solo de gastos: usa un nombre sin la palabra “ahorro”'; return; }
    const data = { id: cat?.id, nombre, grupo: grp, metaMensual: U.parseAmount(f.metaMensual.value), metaSemanal: U.parseAmount(f.metaSemanal.value),
      metaMensualElla: grp === 'casa' ? 0 : U.parseAmount(f.metaMensualElla.value), metaSemanalElla: grp === 'casa' ? 0 : U.parseAmount(f.metaSemanalElla.value) };
    closeSheet();
    try {
      if (cat && cat.nombre !== nombre) {
        toast('Renombrando y actualizando movimientos…');
        await store.saveCategory(data);
        const n = await store.renameCategory(cat.nombre, nombre);
        toast(`Categoría renombrada (${n} movimientos actualizados)`);
      } else { store.saveCategory(data).catch(fail); toast('Categoría guardada'); }
    } catch (err) { fail(err); }
  });
  $('#delCat')?.addEventListener('click', (e) => armConfirm(e.currentTarget, '¿Seguro? Toca otra vez', () => {
    store.deleteCategory(cat.id).catch(fail); closeSheet();
    toast('Categoría eliminada (sus movimientos se conservan)');
  }));
}

// ================================================================== CUENTAS
// Saldos = saldo inicial + ingresos − gastos pagados con la cuenta ± transferencias ± ajustes (desde la fecha inicial).
const TIPOS = {
  debito: { n: 'Débito', sec: 'Débito' },
  efectivo: { n: 'Efectivo', sec: 'Efectivo' },
  credito: { n: 'Crédito', sec: 'Tarjetas de crédito' },
  ahorro: { n: 'Ahorro', sec: 'Ahorros' },
};
const TORDEN = ['debito', 'efectivo', 'credito', 'ahorro'];
const COLORES = ['#4f46e5', '#1d4ed8', '#0891b2', '#16a34a', '#d97706', '#dc2626', '#db2777', '#7c3aed', '#475569'];
const ICON = {
  ingreso: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>',
  transfer: '<svg viewBox="0 0 24 24"><path d="M4 8h15l-4-4M20 16H5l4 4"/></svg>',
  cuenta: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3 10h18M7 15h4"/></svg>',
  fijo: '<svg viewBox="0 0 24 24"><path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/></svg>',
};
ICON.wallet = '<svg viewBox="0 0 24 24"><path d="M17 8V5a1 1 0 0 0-1-1H6a2 2 0 0 0 0 4h12a1 1 0 0 1 1 1v3m0 4v3a1 1 0 0 1-1 1H6a2 2 0 0 1-2-2V6"/><path d="M20 12v4h-4a2 2 0 0 1 0-4h4"/></svg>';
ICON.card = '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 10h18M7 15h.01M11 15h2"/></svg>';
ICON.pig = '<svg viewBox="0 0 24 24"><path d="M15 11v.01"/><path d="M16 3v3.8A6.5 6.5 0 0 1 19.3 10H21v4h-1.9a7 7 0 0 1-2.1 2.9V19a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1v-.5a7 7 0 0 1-3 0V19a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-2.1A6.9 6.9 0 0 1 5 7.4L4 7.5A2.5 2.5 0 0 1 4.5 5"/><path d="M10 6h1.5A7 7 0 0 1 16 6"/></svg>';
ICON.hands = '<svg viewBox="0 0 24 24"><path d="M19.5 12.6 12 20l-7.5-7.4A5 5 0 1 1 12 6a5 5 0 1 1 7.5 6.6"/><path d="M12 6 8.7 9.3a1 1 0 0 0 0 1.4l.6.5a2.2 2.2 0 0 0 2.9 0l1-1a3.2 3.2 0 0 1 4.2 0l2.3 2.3M12.5 15.5l2 2M15 13l2 2"/></svg>';
ICON.target = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12l7-7M16 5h3v3"/></svg>';
ICON.bell = '<svg viewBox="0 0 24 24"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';
const persona = (k) => PERSONAS?.[k] || { el: 'Él', ella: 'Ella', ambos: 'Compartida' }[k] || '';
const ctaById = (id) => S.cuentas.find((c) => c.id === id);
const ctasOrden = () => [...S.cuentas].sort((a, b) => TORDEN.indexOf(a.tipo) - TORDEN.indexOf(b.tipo) || (a.orden ?? 0) - (b.orden ?? 0) || a.nombre.localeCompare(b.nombre, 'es'));
const ctaReady = () => S.ctaLoaded && S.movLoaded && S.ctaTxsLoaded;
const colorDe = (c) => (/^#[0-9a-f]{6}$/i.test(c?.color || '') ? c.color : '#4f46e5');

// Escucha los gastos desde la fecha inicial más antigua de las cuentas (para calcular saldos).
function ensureCtaTxs() {
  const from = S.cuentas.reduce((m, c) => (c.fechaInicial && c.fechaInicial < m ? c.fechaInicial : m), '9999-12-31');
  if (from === ctaSince) return;
  ctaSince = from; unsubCtaTx?.(); unsubCtaTx = null; S.ctaTxs = [];
  if (from === '9999-12-31') { S.ctaTxsLoaded = true; return; }
  S.ctaTxsLoaded = false;
  unsubCtaTx = store.watchRange(from, '9999-12-31', (txs) => { S.ctaTxs = txs; S.ctaTxsLoaded = true; render(); }, fail);
}

function efectos() {
  const out = [];
  S.movs.forEach((m) => {
    if (m.tipo === 'transferencia') {
      out.push({ cuentaId: m.deId, fecha: m.fecha, monto: -m.monto, m, otra: m.aId });
      out.push({ cuentaId: m.aId, fecha: m.fecha, monto: m.monto, m, otra: m.deId });
    } else out.push({ cuentaId: m.cuentaId, fecha: m.fecha, monto: m.monto, m });
  });
  S.ctaTxs.forEach((t) => { if (t.cuentaId) out.push({ cuentaId: t.cuentaId, fecha: t.fecha, monto: -t.cantidad, t }); });
  // Rendimientos: cada día, saldo × tasa anual ÷ 365 (se suman al saldo, como en una Cajita). Se calcula hasta ayer.
  out.rend = new Map();
  const ayer = U.toISO(U.addDays(new Date(), -1)), mesHoy = monthKey(new Date());
  S.cuentas.forEach((c) => {
    if (!rinde(c)) return;
    const porDia = new Map();
    out.forEach((e) => { if (e.cuentaId === c.id && e.fecha >= c.fechaInicial && e.fecha <= ayer) porDia.set(e.fecha, (porDia.get(e.fecha) || 0) + e.monto); });
    let saldo = Number(c.saldoInicial) || 0, total = 0, ult = 0;
    const porMes = new Map();
    for (let d = U.parseISO(c.fechaInicial), f = c.fechaInicial; f <= ayer; d = U.addDays(d, 1), f = U.toISO(d)) {
      saldo += porDia.get(f) || 0;
      const t = tasaEn(c, f);
      ult = t > 0 && saldo > 0 ? (saldo * t) / 36500 : 0;
      if (ult) { saldo += ult; total += ult; porMes.set(f.slice(0, 7), (porMes.get(f.slice(0, 7)) || 0) + ult); }
    }
    porMes.forEach((v, mk) => {
      const [y, m] = mk.split('-').map(Number), fin = U.toISO(new Date(y, m, 0));
      out.push({ cuentaId: c.id, fecha: fin < ayer ? fin : ayer, monto: U.round2(v), rend: mk });
    });
    out.rend.set(c.id, { total: U.round2(total), ayer: U.round2(ult), mes: U.round2(porMes.get(mesHoy) || 0), tasa: tasaEn(c, U.todayISO()), porMes });
  });
  return out;
}
const rinde = (c) => (c.tipo === 'debito' || c.tipo === 'ahorro') && Array.isArray(c.tasas) && c.tasas.some((h) => h.tasa > 0);
function tasaEn(c, f) { let t = 0; (c.tasas || []).forEach((h) => { if (h.desde <= f) t = Number(h.tasa) || 0; }); return t; }
const tasaActual = (c) => { const h = c?.tasas || []; return h.length ? Number(h[h.length - 1].tasa) || 0 : 0; };
const fmtTasa = (t) => `${new Intl.NumberFormat('es-MX', { maximumFractionDigits: 2 }).format(t)}%`;
const efectosDe = (c, efs, hasta = '9999-12-31') => efs.filter((e) => e.cuentaId === c.id && e.fecha >= c.fechaInicial && e.fecha <= hasta);
const saldoDe = (c, efs, hasta) => U.round2((Number(c.saldoInicial) || 0) + sum(efectosDe(c, efs, hasta), (e) => e.monto));

// Tarjeta de crédito: deuda, disponible, corte, fecha límite y pago para no generar intereses.
function estadoTarjeta(c, efs) {
  const hoy = U.todayISO();
  const deuda = U.round2(-saldoDe(c, efs));
  const limite = Number(c.limite) || 0;
  const st = { deuda, limite, disponible: limite ? U.round2(limite - deuda) : null, uso: limite ? Math.max(0, Math.min(100, (deuda / limite) * 100)) : 0 };
  if (!c.diaCorte || !c.diaPago) return st;
  st.ultCorte = U.corteAntes(c.diaCorte, hoy);
  st.proxCorte = U.corteDesde(c.diaCorte, hoy);
  st.diasCorte = U.diasEntre(hoy, st.proxCorte);
  st.fechaPago = U.pagoTras(c.diaPago, st.ultCorte);
  st.diasPago = U.diasEntre(hoy, st.fechaPago);
  let base = null, desde = null;
  if (st.ultCorte >= c.fechaInicial) { base = U.round2(-saldoDe(c, efs, st.ultCorte)); desde = st.ultCorte; }
  else if (Number(c.pagoCorte) > 0) { base = Number(c.pagoCorte); desde = U.toISO(U.addDays(U.parseISO(c.fechaInicial), -1)); }
  if (base !== null) {
    const abonos = sum(efectosDe(c, efs).filter((e) => e.monto > 0 && e.fecha > desde), (e) => e.monto);
    st.pagar = U.round2(Math.max(0, base - abonos));
  }
  st.fechaPagoProx = st.pagar > 0 || st.diasPago >= 0 ? st.fechaPago : U.pagoTras(c.diaPago, st.proxCorte);
  return st;
}
const enDias = (n) => (n === 0 ? 'hoy' : n === 1 ? 'mañana' : `en ${n} días`);
function avisoTarjeta(st) {
  if (st.pagar > 0 && st.diasPago < 0) return { cls: 'bad', txt: `Pago vencido: ${money(st.pagar)} (era el ${U.fmtShort(st.fechaPago)})` };
  if (st.pagar > 0) return { cls: st.diasPago <= 5 ? 'warn' : '', txt: `Paga ${money(st.pagar)} a más tardar el ${U.fmtShort(st.fechaPago)} · vence ${enDias(st.diasPago)}` };
  if (st.pagar === 0) return { cls: 'good', txt: `Al corriente · próximo corte ${st.diasCorte <= 1 ? enDias(st.diasCorte) : U.fmtShort(st.proxCorte)}` };
  if (st.proxCorte) return { cls: '', txt: `Próximo corte ${U.fmtShort(st.proxCorte)}` };
  return null;
}

function ctaRow(c, saldo, st, rd) {
  let amt, extra = '';
  if (c.tipo === 'credito') {
    amt = st.deuda > 0 ? `${money(st.deuda)}<small>deuda</small>` : `${money(-st.deuda)}<small>a favor</small>`;
    const a = avisoTarjeta(st);
    extra = (st.limite ? `<span class="bar thin"><i class="${st.uso > 80 ? 'bad' : st.uso > 50 ? 'warn' : 'good'}" style="width:${st.uso}%"></i></span>` : '')
      + (a ? `<span class="li-s ${a.cls}">${a.txt}</span>` : '');
  } else amt = `<span class="${saldo < 0 ? 'bad' : ''}">${money(saldo)}</span>`;
  if (rd) extra += `<span class="li-s good">${fmtTasa(rd.tasa)} anual · +${money(rd.mes)} este mes</span>`;
  return `<button class="li cta-row" data-act="cta" data-v="${esc(c.id)}">
    <i class="cta-dot" style="background:${colorDe(c)}"></i>
    <span class="cta-main"><span class="li-t">${esc(c.nombre)}</span><span class="li-s">${esc(persona(c.titular))} · ${TIPOS[c.tipo]?.n || ''}</span>${extra}</span>
    <span class="cta-amt">${amt}</span></button>`;
}

// Cuentas agrupadas y plegables: resumen arriba, detalle al tocar.
const verCta = (c) => S.persona === 'todos' || c.titular === S.persona || c.titular === 'ambos';
// Cada sección tiene su color e ícono (también en Pendientes).
const GICO = { plan: 'target', deb: 'wallet', cre: 'card', aho: 'pig', deu: 'hands', fij: 'fijo', mes: 'transfer', pend: 'bell' };
const gico = (key) => `<span class="gico g-${key}">${ICON[GICO[key]]}</span>`;
function grpHead(key, titulo, n, sub, amt, pill = '') {
  const open = S.open.has(key);
  return `<button class="grp ${open ? 'open' : ''}" data-act="grp" data-v="${key}" aria-expanded="${open}">
    ${gico(key)}
    <span class="grow"><span class="grp-t">${titulo}${n != null ? ` · ${n}` : ''}${pill}</span>${sub ? `<span class="grp-s">${sub}</span>` : ''}</span>
    ${amt != null ? `<span class="grp-amt">${amt}</span>` : ''}<span class="chev">›</span></button>`;
}
const grpBloque = (key, head, body) => `<div class="grp-wrap">${head}${S.open.has(key) ? `<div class="grp-body" data-open="${key}">${body}</div>` : ''}</div>`;

function renderCuentas() {
  if (!ctaReady()) { view.innerHTML = loadingView(); return; }
  const efs = efectos();
  const saldo = new Map(S.cuentas.map((c) => [c.id, saldoDe(c, efs)]));
  const tarjetas = new Map(S.cuentas.filter((c) => c.tipo === 'credito').map((c) => [c.id, estadoTarjeta(c, efs)]));
  const vis = ctasOrden().filter(verCta);
  const deb = vis.filter((c) => c.tipo === 'debito' || c.tipo === 'efectivo'), cre = vis.filter((c) => c.tipo === 'credito'), aho = vis.filter((c) => c.tipo === 'ahorro');
  const tot = (cs) => U.round2(sum(cs, (c) => saldo.get(c.id)));
  const disponible = tot(deb), ahorros = tot(aho), deuda = U.round2(-tot(cre));
  const rendMes = U.round2(sum(vis.map((c) => efs.rend.get(c.id)).filter(Boolean), (r) => r.mes));
  const lista = (cs) => `<div class="list">${cs.map((c) => ctaRow(c, saldo.get(c.id), tarjetas.get(c.id), efs.rend.get(c.id))).join('')}</div>`;

  let top = '', grupos = [];
  if (S.cuentas.length) {
    top = `<div class="seg full persona">${[['todos', 'Todos'], ['el', persona('el')], ['ella', persona('ella')]].map(([k, t]) => `<button data-act="persona" data-v="${k}" class="${S.persona === k ? 'on' : ''}">${esc(t)}</button>`).join('')}</div>
      <section class="card hero">
        <div class="card-k">Dinero disponible${S.persona !== 'todos' ? ` · ${esc(persona(S.persona))} y compartidas` : ''}</div>
        <div class="card-v">${money(disponible)}</div>
        <div class="card-s">Ahorros ${money(ahorros)} · tarjetas ${deuda > 0 ? '−' : ''}${money(Math.abs(deuda))} · patrimonio ${money(disponible + ahorros - deuda)}</div>
        ${rendMes > 0 ? `<div class="hero-note">Sus ahorros ganaron <b class="good">${money(rendMes)}</b> de rendimientos este mes</div>` : ''}
      </section>`;
    const urg = cre.map((c) => tarjetas.get(c.id)).filter((st) => st.pagar > 0).sort((a, b) => a.diasPago - b.diasPago)[0];
    const pill = urg ? ` <span class="pill ${urg.diasPago < 0 ? 'bad' : urg.diasPago <= 5 ? 'warn' : 'neu'}">${urg.diasPago < 0 ? 'pago vencido' : `pago ${enDias(urg.diasPago)}`}</span>` : '';
    const metasVis = S.metas.filter((m) => { const c = ctaById(m.cuentaId); return !c || verCta(c); });
    grupos.push(grpBloque('deb', grpHead('deb', 'Débito y efectivo', deb.length, '', money(disponible)),
      `${deb.length ? lista(deb) : '<p class="hint">Sin cuentas de débito o efectivo.</p>'}<button class="link add" data-act="newcta" data-t="debito">+ Agregar cuenta</button>`));
    grupos.push(grpBloque('cre', grpHead('cre', 'Tarjetas de crédito', cre.length, cre.length ? '' : 'Sin tarjetas', `${deuda > 0 ? '−' : ''}${money(Math.abs(deuda))}`, pill),
      `${cre.length ? lista(cre) : ''}<button class="link add" data-act="newcta" data-t="credito">+ Agregar tarjeta</button>`));
    grupos.push(grpBloque('aho', grpHead('aho', 'Ahorros', aho.length,
      [rendMes > 0 ? `+${money(rendMes)} de rendimientos este mes` : '', metasVis.length ? `${metasVis.length} meta${metasVis.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · '), money(ahorros)),
      `${aho.length ? lista(aho) : ''}${metasVis.length ? `<div class="sub-h">Metas</div><div class="list">${metasVis.map((m) => metaRow(m, saldo)).join('')}</div>` : ''}
       <div class="add-row"><button class="link add" data-act="newcta" data-t="ahorro">+ Agregar cuenta de ahorro</button><button class="link add" data-act="newmeta">+ Nueva meta</button></div>`));
  } else {
    top = `<div class="empty-state"><h3>Sus cuentas en un solo lugar</h3>
      <p>Agreguen sus cuentas de débito, tarjetas de crédito, efectivo y ahorros con el saldo que ven hoy en el banco. Desde ahí, cada gasto, ingreso y transferencia que registren las mantiene al día.</p>
      <button class="btn primary" data-act="newcta">Agregar la primera cuenta</button></div>`;
  }
  if (ctaReady()) grupos.push(planBloque());
  grupos.push(deudasBloque());
  // Fijos
  const act = S.recs.filter((r) => r.activo !== false);
  const prox = act.map((r) => ({ r, f: U.proxima(r, maxISO(isoMas(r.hasta, 1), U.todayISO())) })).filter((x) => x.f).sort((a, b) => a.f.localeCompare(b.f))[0];
  grupos.push(grpBloque('fij', grpHead('fij', 'Ingresos y gastos fijos', S.recs.length, prox ? `Próximo: ${esc(prox.r.nombre)}, ${U.fmtShort(prox.f)}` : 'Sueldos, renta, suscripciones…', null), fijosBody()));
  // Lo que entró y salió en el mes
  const mk = monthKey(new Date());
  const ingT = sum(S.movs.filter((m) => m.tipo === 'ingreso' && m.fecha.startsWith(mk + '-')), (m) => m.monto);
  const gasT = sum(S.txs.filter((t) => t.fecha.startsWith(mk + '-')), (t) => t.cantidad);
  grupos.push(`<div class="grp-wrap"><button class="grp" data-act="flujo">${gico('mes')}
    <span class="grow"><span class="grp-t">${U.MESES[new Date().getMonth()]}</span><span class="grp-s">Entró ${money(ingT)} · salió ${money(gasT)}</span></span><span class="chev">›</span></button></div>`);

  view.innerHTML = top + pendHTML() + `<div class="groups">${grupos.join('')}</div>
    <button class="link block" data-act="ctahelp">¿Cómo funciona?</button>`;
}

function fijosBody() {
  const recs = [...S.recs].sort((a, b) => (a.tipo === b.tipo ? 0 : a.tipo === 'ingreso' ? -1 : 1)
    || (a.activo === false) - (b.activo === false) || a.nombre.localeCompare(b.nombre, 'es'));
  const act = recs.filter((r) => r.activo !== false);
  const ing = sum(act.filter((r) => r.tipo === 'ingreso'), alMes), gas = sum(act.filter((r) => r.tipo === 'gasto'), alMes);
  const hoy = U.todayISO();
  const fila = (r) => {
    const prox = r.activo === false ? null : U.proxima(r, isoMas(r.hasta, 1));
    const pend = prox && prox <= hoy && r.modo !== 'auto';
    return `<button class="li cta-row rec-row" data-act="recedit" data-v="${esc(r.id)}">
      <i class="rec-ico ${r.tipo}">${r.tipo === 'ingreso' ? '+' : '−'}</i>
      <span class="cta-main"><span class="li-t">${esc(r.nombre)}</span>
        <span class="li-s">${frecTxt(r)} · ${r.tipo === 'ingreso' ? esc(persona(r.persona)) : esc(r.categoria)} · ${r.modo === 'auto' ? 'automático' : 'con confirmación'}</span>
        <span class="li-s ${pend ? 'warn' : ''}">${r.activo === false ? 'En pausa' : pend ? `Por confirmar desde el ${U.fmtShort(prox)}` : prox ? `Próximo: ${U.fmtShort(prox)}` : ''}</span></span>
      <span class="cta-amt ${r.tipo === 'ingreso' ? 'good' : ''}">${r.tipo === 'ingreso' ? '+' : '−'}${money(r.monto)}</span></button>`;
  };
  return `${act.length ? `<p class="hint">Al mes, más o menos: entran ${money(ing)} y salen ${money(gas)}.</p>` : ''}
    ${recs.length ? `<div class="list">${recs.map(fila).join('')}</div>` : '<p class="hint">Regístralos una vez y la app los anota sola o te los pide confirmar.</p>'}
    <button class="link add" data-act="newrec">+ Agregar ingreso o gasto fijo</button>`;
}

// ---------------- Metas de ahorro
const fmtFechaY = (iso) => U.fmtShort(iso) + (iso.slice(0, 4) !== String(new Date().getFullYear()) ? ` ${iso.slice(0, 4)}` : '');
function metaRow(m, saldoMap) {
  const c = ctaById(m.cuentaId), actual = c ? Math.max(0, saldoMap.get(c.id) ?? 0) : 0;
  const p = m.objetivo > 0 ? Math.min(100, (actual / m.objetivo) * 100) : 0;
  const falta = U.round2(Math.max(0, m.objetivo - actual));
  let plan = '';
  if (falta > 0 && m.fecha) {
    const dias = U.diasEntre(U.todayISO(), m.fecha);
    plan = dias <= 0 ? ' · la fecha ya pasó' : ` · ≈ ${money(falta / Math.max(1, dias / 30.44))}/mes para el ${fmtFechaY(m.fecha)}`;
  }
  return `<button class="li meta-row" data-act="editmeta" data-v="${esc(m.id)}">
    <span class="meta-top"><span class="li-t">${esc(m.nombre)}</span><b>${Math.floor(p)}%</b></span>
    <span class="bar"><i class="${p >= 100 ? 'good' : 'save'}" style="width:${p}%"></i></span>
    <span class="li-s">${money(actual)} de ${money(m.objetivo)}${c ? ` · ${esc(c.nombre)}` : ' · cuenta eliminada'}</span>
    <span class="li-s ${falta <= 0 ? 'good' : ''}">${falta <= 0 ? 'Meta alcanzada ✓' : `Faltan ${money(falta)}${plan}`}</span></button>`;
}
function openMetaForm(m = null) {
  const ed = !!m;
  let cta = m?.cuentaId || ctasOrden().find((c) => c.tipo === 'ahorro')?.id || '';
  openSheet(`<h2>${ed ? 'Editar meta' : 'Nueva meta de ahorro'}</h2>
    <form id="metf" autocomplete="off" novalidate>
      <label class="field"><span>Nombre</span><input name="nombre" value="${esc(m?.nombre || '')}" placeholder="Ej. Fondo de emergencia, Viaje"></label>
      <label class="field"><span>¿Cuánto quieren juntar?</span><input name="objetivo" inputmode="decimal" value="${m?.objetivo || ''}" placeholder="Ej. 50000"></label>
      <div class="field-label sp">¿En qué cuenta se junta?</div>${ctaChips('metCta', cta, { filter: (c) => c.tipo === 'ahorro' || c.tipo === 'debito' })}
      <label class="field"><span>¿Para cuándo? (opcional)</span><input type="date" name="fecha" value="${m?.fecha || ''}"></label>
      <p class="hint">La barra avanza con el saldo de esa cuenta. Si pones fecha, la app calcula cuánto juntar al mes.</p>
      <p class="form-err" id="metErr"></p>
      <div class="form-actions">
        ${ed ? '<button type="button" class="btn danger" id="delMet">Eliminar</button>' : ''}
        <button class="btn primary grow" type="submit">Guardar</button>
      </div>
    </form>`);
  const f = $('#metf');
  bindChips($('#metCta'), (v) => { cta = v; $('#metErr').textContent = ''; });
  if (!ed) setTimeout(() => f.nombre.focus(), 250);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    let data;
    try { data = U.cleanMeta({ nombre: f.nombre.value, objetivo: f.objetivo.value, cuentaId: cta, fecha: f.fecha.value }); }
    catch (err) { $('#metErr').textContent = err.message; return; }
    closeSheet();
    store.saveMeta({ ...data, id: m?.id }).catch(fail);
    toast(ed ? 'Meta actualizada' : `Meta «${data.nombre}» creada`);
  });
  $('#delMet')?.addEventListener('click', (e) => armConfirm(e.currentTarget, '¿Seguro? Toca otra vez', () => {
    store.deleteMeta(m.id).catch(fail); closeSheet(); toast('Meta eliminada');
  }));
}

function movRow(e, after, cred) {
  const pos = e.monto > 0;
  const saldoTxt = cred ? (after <= 0 ? `debe ${money(-after)}` : `a favor ${money(after)}`) : `saldo ${money(after)}`;
  let title, meta, act, v;
  if (e.rend) {
    return `<div class="tx rend"><div class="tx-l"><div class="tx-c">Rendimientos de ${U.MESES[+e.rend.slice(5) - 1].toLowerCase()}</div>
      <div class="tx-m">${U.fmtShort(e.fecha)} · calculado con la tasa anual</div></div>
      <div class="tx-a good">+${money(e.monto)}<small>${saldoTxt}</small></div></div>`;
  }
  if (e.t) { title = e.t.concepto || e.t.categoria; meta = `${U.fmtShort(e.fecha)} · <span class="pill">${esc(e.t.categoria)}</span>`; act = 'tx'; v = e.t.id; }
  else {
    const m = e.m; act = 'mov'; v = m.id; title = m.concepto;
    if (m.tipo === 'transferencia') meta = `${U.fmtShort(e.fecha)} · ${pos ? 'de' : 'a'} ${esc(ctaById(e.otra)?.nombre || 'cuenta eliminada')}`;
    else if (m.tipo === 'ingreso') meta = `${U.fmtShort(e.fecha)} · Ingreso · ${esc(persona(m.persona))}${m.fijoId ? ' · fijo' : ''}`;
    else meta = `${U.fmtShort(e.fecha)} · Ajuste${m.notas ? ` · ${esc(m.notas)}` : ''}`;
  }
  return `<button class="tx" data-act="${act}" data-v="${esc(v)}"><div class="tx-l"><div class="tx-c">${esc(title)}</div><div class="tx-m">${meta}</div></div>
    <div class="tx-a ${pos ? 'good' : ''}">${pos ? '+' : '−'}${money(Math.abs(e.monto))}<small>${saldoTxt}</small></div></button>`;
}

function openCtaSheet(id) {
  const c = ctaById(id); if (!c) return;
  const efs = efectos(), cred = c.tipo === 'credito', saldo = saldoDe(c, efs), st = cred ? estadoTarjeta(c, efs) : null;
  const items = efectosDe(c, efs).sort((a, b) => b.fecha.localeCompare(a.fecha) || (b.rend ? 1 : 0) - (a.rend ? 1 : 0) || String((b.m || b.t)?.id || '').localeCompare(String((a.m || a.t)?.id || '')));
  let run = saldo;
  const rows = items.slice(0, 80).map((e) => { const after = run; run = U.round2(run - e.monto); return movRow(e, after, cred); }).join('');
  let big, kv = '';
  if (cred) {
    big = `<div class="big-amt">${money(Math.abs(st.deuda))}</div><div class="muted">${st.deuda > 0 ? 'Deuda actual' : 'Saldo a favor'}</div>`;
    const a = st.pagar != null ? avisoTarjeta(st) : null;
    kv = `<div class="kv">
      ${st.limite ? `<div><span>Límite</span><b>${money(st.limite)}</b></div><div><span>Disponible</span><b>${money(st.disponible)}</b></div>` : ''}
      ${st.proxCorte ? `<div><span>Próximo corte</span><b>${U.fmtShort(st.proxCorte)}</b></div><div><span>Fecha límite de pago</span><b>${U.fmtShort(st.fechaPagoProx)}</b></div>` : ''}
      ${st.pagar != null ? `<div class="wide ${a.cls}"><span>Pago para no generar intereses · corte del ${U.fmtShort(st.ultCorte)}</span><b>${money(st.pagar)}</b>${st.pagar > 0 ? `<em>${a.txt.split(' · ')[1] || a.txt}</em>` : '<em>Pagado ✓</em>'}</div>`
        : st.proxCorte ? '<div class="wide"><span>Pago para no generar intereses</span><b>Se calcula a partir del próximo corte</b></div>' : '<div class="wide"><span>Corte y pago</span><b>Agrega el día de corte y de pago en ⋯ › Editar cuenta</b></div>'}
    </div>`;
  } else {
    big = `<div class="big-amt ${saldo < 0 ? 'bad' : ''}">${money(saldo)}</div><div class="muted">Saldo según la app${efs.rend.has(c.id) ? ', con rendimientos' : ''}</div>`;
    const rd = efs.rend.get(c.id);
    if (rd) kv = `<div class="kv">
      <div><span>Tasa anual</span><b>${fmtTasa(rd.tasa)}</b></div><div><span>Ganaste ayer</span><b class="good">+${money(rd.ayer)}</b></div>
      <div><span>Este mes</span><b class="good">+${money(rd.mes)}</b></div><div><span>Desde el ${U.fmtShort(c.fechaInicial)}</span><b class="good">+${money(rd.total)}</b></div>
    </div>`;
  }
  const metas = S.metas.filter((m) => m.cuentaId === c.id);
  openSheet(`<button class="sheet-more" data-act="ctamenu" aria-label="Más opciones" aria-haspopup="true">•••</button>
    <div class="menu" id="ctaMenu" hidden>
      <button data-act="ajuste" data-v="${esc(c.id)}">Ajustar saldo</button>
      <button data-act="editcta" data-v="${esc(c.id)}">Editar cuenta</button>
      <button class="bad" data-act="delcta" data-v="${esc(c.id)}">Eliminar cuenta</button>
    </div>
    <h2><i class="cta-dot" style="background:${colorDe(c)}"></i> ${esc(c.nombre)}</h2>
    <p class="muted">${TIPOS[c.tipo].n} · ${esc(persona(c.titular))}</p>
    ${big}${kv}
    ${metas.length ? `<div class="list">${metas.map((m) => metaRow(m, new Map([[c.id, saldo]]))).join('')}</div>` : ''}
    ${cred ? `<button class="btn primary block" data-act="pagartarjeta" data-v="${esc(c.id)}">Pagar tarjeta</button>`
      : `<button class="btn primary block" data-act="newmov" data-v="transferencia" data-de="${esc(c.id)}">Transferir</button>`}
    <h3 class="sec">Movimientos</h3>
    <div class="txlist">${rows || '<p class="empty">Sin movimientos todavía</p>'}</div>
    <p class="foot">${cred ? 'Deuda' : 'Saldo'} inicial ${money(Math.abs(c.saldoInicial))} el ${U.fmtShort(c.fechaInicial)}${rinde(c) ? ' · rendimiento diario sobre el saldo con la tasa que pusiste; si el banco muestra otra cifra, usa ⋯ › Ajustar saldo' : ''}</p>`);
}

// Selector Gasto / Ingreso / Transferencia arriba de los formularios nuevos
const kindSeg = (k) => `<div class="seg full kind" id="kindSeg">${[['gasto', 'Gasto'], ['ingreso', 'Ingreso'], ['transferencia', 'Transferencia']].map(([v, t]) => `<button type="button" data-k="${v}" class="${v === k ? 'on' : ''}">${t}</button>`).join('')}</div>`;
function bindKind(actual, monto) {
  bindSeg($('#kindSeg'), 'k', (v) => {
    if (v === actual) return;
    const m = monto();
    if (v === 'gasto') openTxForm(null, '', m ? { cantidad: m } : {});
    else openMovForm(v, m ? { monto: m } : {});
  });
}

const misCta = (c) => !S.yo || c.titular === S.yo || c.titular === 'ambos';
function askYo(next) {
  openSheet(`<h2>¿Quién usa este celular?</h2>
    <p class="muted">Así en gastos e ingresos solo te salen tus cuentas (y las compartidas). En transferencias siempre ven todas. Se puede cambiar en Ajustes.</p>
    <div class="chips wrap">${['el', 'ella'].map((p) => `<button type="button" class="chip" data-yo="${p}">${esc(persona(p))}</button>`).join('')}</div>`);
  $('#sheetBody').querySelectorAll('[data-yo]').forEach((b) => b.addEventListener('click', () => {
    S.yo = b.dataset.yo; setPref('yo', S.yo); closeSheet(true); setTimeout(next, 280);
  }));
}
function ctaChips(id, sel, opts = {}) {
  const cs = ctasOrden().filter(opts.filter || (() => true));
  if (!cs.length) return '<p class="hint">Primero agrega una cuenta en la pestaña Cuentas.</p>';
  const dup = (c) => cs.filter((x) => norm(x.nombre) === norm(c.nombre)).length > 1;
  return `<div class="chips wrap" id="${id}">${opts.none ? `<button type="button" class="chip ${!sel ? 'on' : ''}" data-id="">${opts.none}</button>` : ''}${cs.map((c) =>
    `<button type="button" class="chip cta-chip ${c.id === sel ? 'on' : ''}" data-id="${esc(c.id)}"><i style="background:${colorDe(c)}"></i>${esc(c.nombre)}${dup(c) ? ` <small>${esc(persona(c.titular))}</small>` : ''}</button>`).join('')}</div>`;
}
function bindChips(box, cb) {
  box?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-id]'); if (!b) return;
    box.querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === b)); cb(b.dataset.id);
  });
}
function bindSeg(box, key, cb) {
  box?.addEventListener('click', (e) => {
    const b = e.target.closest(`[data-${key}]`); if (!b) return;
    box.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); cb(b.dataset[key]);
  });
}
const primeraDebito = (tit) => ctasOrden().find((x) => x.tipo === 'debito' && (!tit || x.titular === tit)) || ctasOrden().find((x) => x.tipo === 'debito');

function openMovForm(tipo, preset = {}, mov = null) {
  const editing = !!mov; tipo = mov?.tipo || tipo;
  if (!editing && !S.yo && tipo !== 'transferencia' && tipo !== 'ajuste' && !preset.onCreate) return askYo(() => openMovForm(tipo, preset, mov));
  const d = { ...preset, ...(mov || {}) };
  let per = d.persona || S.yo || 'el', cta = d.cuentaId || (tipo === 'ingreso' ? primeraDebito(per)?.id || '' : ''), de = d.deId || '', a = d.aId || '';
  if (tipo === 'ingreso' && !editing && cta && !misCta(ctaById(cta) || {})) cta = '';
  const titulo = { ingreso: editing ? 'Editar ingreso' : 'Nuevo ingreso', transferencia: editing ? 'Editar transferencia' : 'Transferencia', ajuste: 'Ajuste de saldo' }[tipo];
  const sugeridos = { ingreso: ['Quincena', 'Sueldo', 'Vales de despensa', 'Venta de galletas', 'Aguinaldo', 'Bono', 'Freelance', 'Reembolso'],
    transferencia: ['Pago de tarjeta', 'Retiro de efectivo', 'Al ahorro mutuo', 'Al ahorro personal', 'Entre cuentas'], ajuste: ['Ajuste de saldo'] }[tipo];
  const nuevo = !editing && !preset.onCreate && !preset.aId && tipo !== 'ajuste';
  openSheet(`<h2>${titulo}</h2>
    ${nuevo ? kindSeg(tipo) : ''}
    <form id="movf" autocomplete="off" novalidate>
      <label class="amount"><span>$</span><input name="monto" inputmode="${tipo === 'ajuste' ? 'text' : 'decimal'}" placeholder="0.00" value="${d.monto ?? ''}" aria-label="Monto"></label>
      ${tipo === 'ingreso' && !(S.yo && !editing) ? `<div class="field-label">¿De quién es?</div><div class="seg full" id="perSeg">${['el', 'ella'].map((p) => `<button type="button" data-p="${p}" class="${p === per ? 'on' : ''}">${esc(persona(p))}</button>`).join('')}</div>` : ''}
      ${tipo === 'transferencia'
        ? `<div class="field-label">Sale de</div>${ctaChips('deChips', de)}<div class="field-label">Entra a</div>${ctaChips('aChips', a)}`
        : `<div class="field-label">${tipo === 'ingreso' ? '¿A qué cuenta entró?' : 'Cuenta'}</div>${ctaChips('ctaChips', cta, tipo === 'ingreso' && !editing ? { filter: (c) => c.tipo !== 'credito' && (misCta(c) || c.id === cta) } : {})}`}
      ${tipo === 'ingreso' ? `<label class="check"><input type="checkbox" name="extra" ${d.extra ? 'checked' : ''}> Es un ingreso extra (galletas, ventas, bonos)</label>` : ''}
      <label class="field"><span>Concepto</span><input name="concepto" list="dlMov" value="${esc(d.concepto || '')}" placeholder="${esc(sugeridos[0])}"></label>
      <datalist id="dlMov">${sugeridos.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
      <div class="row2">
        <label class="field"><span>Fecha</span><input type="date" name="fecha" value="${d.fecha || U.todayISO()}"></label>
        <label class="field"><span>Notas</span><input name="notas" value="${esc(d.notas || '')}" placeholder="Opcional"></label>
      </div>
      ${tipo === 'transferencia' ? '<p class="hint">Mueve dinero entre sus cuentas (pagar la tarjeta, sacar efectivo, pasar al ahorro). No cuenta como gasto ni como ingreso.</p>' : ''}
      ${tipo === 'ajuste' ? '<p class="hint">Positivo suma al saldo; negativo resta.</p>' : ''}
      <p class="form-err" id="movErr"></p>
      <div class="form-actions">
        ${editing ? '<button type="button" class="btn danger" id="delMov">Eliminar</button>' : ''}
        <button class="btn primary grow" type="submit">Guardar</button>
      </div>
    </form>`);
  const f = $('#movf');
  if (nuevo) bindKind(tipo, () => f.monto.value);
  bindSeg($('#perSeg'), 'p', (v) => { per = v; });
  bindChips($('#deChips'), (v) => { de = v; $('#movErr').textContent = ''; });
  bindChips($('#aChips'), (v) => { a = v; $('#movErr').textContent = ''; });
  bindChips($('#ctaChips'), (v) => { cta = v; $('#movErr').textContent = ''; });
  if (!editing && !d.monto) setTimeout(() => f.monto.focus(), 250);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    let data;
    try { data = U.cleanMov({ tipo, monto: f.monto.value, fecha: f.fecha.value, concepto: f.concepto.value, notas: f.notas.value, cuentaId: cta, deId: de, aId: a, persona: per, extra: f.extra?.checked }); }
    catch (err) { $('#movErr').textContent = err.message; return; }
    closeSheet();
    if (editing) { store.updateMov(mov.id, data).catch(fail); toast('Movimiento actualizado'); return; }
    store.addMov(data).done.catch(fail);
    preset.onCreate?.();
    const dest = tipo === 'transferencia' && ctaById(data.aId);
    if (dest && (dest.tipo === 'credito' || dest.tipo === 'ahorro')) setTimeout(confeti, 250);
    if (tipo === 'ingreso' && data.extra && S.plan) { setTimeout(() => repartirExtra(data), 380); return; }
    toast(tipo === 'ingreso' ? `Ingreso de ${money(data.monto)} registrado` : tipo === 'transferencia' ? `Transferencia de ${money(data.monto)} registrada` : 'Saldo ajustado');
  });
  $('#delMov')?.addEventListener('click', (e) => armConfirm(e.currentTarget, '¿Seguro? Toca otra vez', () => {
    store.deleteMov(mov.id).catch(fail); closeSheet(); toast('Movimiento eliminado');
  }));
}

function openAjuste(id) {
  const c = ctaById(id); if (!c) return;
  const cred = c.tipo === 'credito', saldo = saldoDe(c, efectos()), enApp = cred ? -saldo : saldo;
  openSheet(`<h2>Ajustar saldo</h2>
    <p class="muted">${esc(c.nombre)} · según la app: <b>${money(enApp)}</b>${cred ? ' de deuda' : ''}</p>
    <form id="ajf" autocomplete="off" novalidate>
      <label class="field"><span>${cred ? '¿Cuánto debes hoy según tu banco?' : '¿Cuánto tienes hoy según tu banco?'}</span><input name="real" inputmode="decimal" placeholder="${U.round2(enApp)}"></label>
      <p class="hint" id="ajDif">Escribe el saldo real y la app registra la diferencia como un ajuste, sin borrar nada.</p>
      <p class="form-err" id="ajErr"></p>
      <button class="btn primary block" type="submit">Ajustar</button>
    </form>`);
  const f = $('#ajf'); setTimeout(() => f.real.focus(), 250);
  const diff = () => { const v = f.real.value.trim(); if (!v) return null; const real = U.parseAmount(v); return U.round2((cred ? -real : real) - saldo); };
  f.real.addEventListener('input', () => {
    const d = diff();
    $('#ajDif').textContent = d === null ? 'Escribe el saldo real y la app registra la diferencia como un ajuste, sin borrar nada.'
      : !d ? 'Ya cuadra: no hace falta ajustar.'
      : cred ? (d > 0 ? `La deuda bajará ${money(d)}.` : `La deuda subirá ${money(-d)}.`)
      : (d > 0 ? `Se sumarán ${money(d)} al saldo.` : `Se restarán ${money(-d)} del saldo.`);
  });
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = diff();
    if (d === null) { $('#ajErr').textContent = 'Escribe el saldo'; return; }
    closeSheet();
    if (!d) { toast('Ya cuadra'); return; }
    store.addMov({ tipo: 'ajuste', cuentaId: c.id, monto: d, fecha: U.todayISO(), concepto: 'Ajuste de saldo' }).done.catch(fail);
    toast('Saldo ajustado');
  });
}

function openCuentaForm(c = null, pre = {}) {
  const ed = !!c;
  let tipo = c?.tipo || pre.tipo || 'debito', tit = c?.titular || 'ambos', color = c?.color || COLORES[S.cuentas.length % COLORES.length];
  const saldoVal = c ? Math.abs(c.saldoInicial) : '';
  openSheet(`<h2>${ed ? 'Editar cuenta' : 'Nueva cuenta'}</h2>
    <form id="ctaf" autocomplete="off" novalidate>
      <label class="field"><span>Nombre</span><input name="nombre" value="${esc(c?.nombre || '')}" placeholder="Ej. BBVA nómina, Nu, Efectivo"></label>
      <div class="field-label sp">Tipo</div>
      <div class="seg full" id="tipoSeg">${TORDEN.map((t) => `<button type="button" data-t="${t}" class="${t === tipo ? 'on' : ''}">${TIPOS[t].n}</button>`).join('')}</div>
      <div class="field-label sp">¿De quién es?</div>
      <div class="seg full" id="titSeg">${['el', 'ella', 'ambos'].map((p) => `<button type="button" data-p="${p}" class="${p === tit ? 'on' : ''}">${esc(persona(p))}</button>`).join('')}</div>
      <div class="row2">
        <label class="field"><span id="saldoLbl">Saldo</span><input name="saldo" inputmode="decimal" value="${saldoVal}" placeholder="0"></label>
        <label class="field"><span>${ed ? 'Saldo al día' : 'Fecha'}</span><input type="date" name="fecha" value="${c?.fechaInicial || U.todayISO()}"></label>
      </div>
      <p class="hint" id="saldoHint"></p>
      <div id="tasaBox">
        <label class="field"><span>Rendimiento anual (%)</span><input name="tasa" inputmode="decimal" value="${tasaActual(c) || ''}" placeholder="Opcional, ej. 9.5"></label>
        <p class="hint">Si la cuenta o Cajita genera rendimientos, pon la tasa anual que te muestra el banco y la app calcula lo que gana cada día. Si cambia, edítala: la nueva tasa cuenta desde ese día.</p>
      </div>
      <div id="credBox">
        <div class="row2">
          <label class="field"><span>Día de corte</span><input name="diaCorte" inputmode="numeric" value="${c?.diaCorte || ''}" placeholder="Ej. 15"></label>
          <label class="field"><span>Día límite de pago</span><input name="diaPago" inputmode="numeric" value="${c?.diaPago || ''}" placeholder="Ej. 5"></label>
        </div>
        <div class="row2">
          <label class="field"><span>Límite de crédito</span><input name="limite" inputmode="decimal" value="${c?.limite || ''}" placeholder="Opcional"></label>
          <label class="field"><span>Pago p/ no generar int.</span><input name="pagoCorte" inputmode="decimal" value="${c?.pagoCorte || ''}" placeholder="Opcional"></label>
        </div>
        <p class="hint">Con el día de corte y el de pago, la app calcula cuánto pagar para no generar intereses y avisa antes de la fecha límite. El último campo solo si ya tienes el estado de cuenta del corte más reciente y aún no lo pagas.</p>
      </div>
      <div class="field-label sp">Color</div>
      <div class="swatches" id="swatches">${COLORES.map((x) => `<button type="button" class="sw ${x === color ? 'on' : ''}" data-c="${x}" style="background:${x}" aria-label="Color ${x}"></button>`).join('')}</div>
      <p class="form-err" id="ctaErr"></p>
      <div class="form-actions">
        ${ed ? '<button type="button" class="btn danger" id="delCta">Eliminar</button>' : ''}
        <button class="btn primary grow" type="submit">Guardar</button>
      </div>
    </form>`);
  const f = $('#ctaf');
  const sync = () => {
    const cr = tipo === 'credito';
    $('#credBox').hidden = !cr;
    $('#tasaBox').hidden = !(tipo === 'debito' || tipo === 'ahorro');
    $('#saldoLbl').textContent = ed ? (cr ? 'Deuda inicial' : 'Saldo inicial') : (cr ? 'Deuda de hoy' : 'Saldo de hoy');
    $('#saldoHint').textContent = ed ? 'Cambiar el saldo inicial recalcula todo. Para cuadrar con el banco hoy, mejor usa «Ajustar saldo».'
      : cr ? 'Lo que debes hoy en la tarjeta (0 si no debes nada).' : 'El saldo que ves hoy en tu banco. Lo que registren desde hoy lo irá actualizando.';
  };
  bindSeg($('#tipoSeg'), 't', (v) => { tipo = v; sync(); });
  bindSeg($('#titSeg'), 'p', (v) => { tit = v; });
  $('#swatches').addEventListener('click', (e) => {
    const b = e.target.closest('[data-c]'); if (!b) return;
    color = b.dataset.c; $('#swatches').querySelectorAll('.sw').forEach((x) => x.classList.toggle('on', x === b));
  });
  sync(); if (!ed) setTimeout(() => f.nombre.focus(), 250);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const s = U.parseAmount(f.saldo.value);
    const tIn = U.round2(Math.max(0, U.parseAmount(f.tasa.value)));
    let tasas = [...(c?.tasas || [])];
    if (tIn !== tasaActual(c)) {
      const desde = ed ? U.todayISO() : (U.parseDateFlexible(f.fecha.value) || U.todayISO());
      tasas = [...tasas.filter((h) => h.desde < desde), { desde, tasa: tIn }];
    }
    let data;
    try {
      data = U.cleanCuenta({ nombre: f.nombre.value, tipo, titular: tit, color, tasas, saldoInicial: tipo === 'credito' ? -Math.abs(s) : s, fechaInicial: f.fecha.value,
        limite: U.parseAmount(f.limite.value), diaCorte: f.diaCorte.value, diaPago: f.diaPago.value, pagoCorte: U.parseAmount(f.pagoCorte.value) });
    } catch (err) { $('#ctaErr').textContent = err.message; return; }
    if (S.cuentas.some((x) => x.id !== c?.id && norm(x.nombre) === norm(data.nombre))) { $('#ctaErr').textContent = 'Ya existe una cuenta con ese nombre'; return; }
    if (tipo === 'credito' && !data.diaCorte !== !data.diaPago) { $('#ctaErr').textContent = 'Pon el día de corte y el día límite de pago (o ninguno de los dos)'; return; }
    closeSheet();
    store.saveCuenta({ ...data, id: c?.id }).catch(fail);
    toast(ed ? 'Cuenta actualizada' : `Cuenta «${data.nombre}» agregada`);
  });
  $('#delCta')?.addEventListener('click', (e) => armConfirm(e.currentTarget, '¿Seguro? Toca otra vez', () => {
    store.deleteCuenta(c.id).catch(fail); closeSheet(); toast('Cuenta eliminada');
  }));
}

function pagarTarjeta(id) {
  const c = ctaById(id); if (!c) return;
  const st = estadoTarjeta(c, efectos());
  openMovForm('transferencia', { aId: c.id, deId: primeraDebito(c.titular)?.id || '', concepto: 'Pago de tarjeta',
    monto: st.pagar > 0 ? st.pagar : st.deuda > 0 ? st.deuda : '' });
}

function openFlujo() {
  const mk = monthKey(new Date());
  const ing = S.movs.filter((m) => m.tipo === 'ingreso' && m.fecha.startsWith(mk + '-')).sort(byDateDesc);
  const gas = S.txs.filter((t) => t.fecha.startsWith(mk + '-'));
  openSheet(`<h2>${U.MESES[new Date().getMonth()]}: ingresos y gastos</h2>
    <div class="kv">
      <div><span>Ingresos</span><b class="good">${money(sum(ing, (m) => m.monto))}</b></div><div><span>Gastos</span><b>${money(sum(gas, (t) => t.cantidad))}</b></div>
      ${GKEYS.map((g) => `<div><span>${GRUPOS[g].nombre}</span><b>${money(sum(gas.filter((t) => grupoTx(t) === g), (t) => t.cantidad))}</b></div>`).join('')}
    </div>
    <h3 class="sec">Ingresos del mes</h3>
    <div class="txlist">${ing.map((m) => `<button class="tx" data-act="mov" data-v="${esc(m.id)}"><div class="tx-l"><div class="tx-c">${esc(m.concepto)}</div>
      <div class="tx-m">${U.fmtShort(m.fecha)} · ${esc(persona(m.persona))}${ctaById(m.cuentaId) ? ` · ${esc(ctaById(m.cuentaId).nombre)}` : ''}</div></div><div class="tx-a good">+${money(m.monto)}</div></button>`).join('')
      || '<p class="empty">Aún no registran ingresos este mes</p>'}</div>
    <button class="btn primary block" data-act="newmov" data-v="ingreso">+ Registrar ingreso</button>`);
}

function openCtaHelp() {
  openSheet(`<h2>¿Cómo funcionan las cuentas?</h2>
    <ol class="help">
      <li><b>Con el botón +</b> de abajo registran gastos, ingresos o transferencias.</li>
      <li><b>Agreguen sus cuentas</b> (débito, tarjetas de crédito, efectivo y ahorros) con el saldo que ven hoy en el banco.</li>
      <li><b>Al registrar un gasto</b>, elijan con qué lo pagaron en «Pagado con». Baja el saldo de esa cuenta o sube la deuda de la tarjeta. Las metas de la casa y de gustos siguen igual.</li>
      <li><b>Ingresos:</b> quincenas, sueldos o ventas, de quién son y a qué cuenta entraron. Así ven cuánto entró contra cuánto gastaron en el mes.</li>
      <li><b>Transferencias:</b> pagar la tarjeta, sacar efectivo o pasar dinero al ahorro. Mueven dinero entre cuentas y no cuentan como gasto.</li>
      <li><b>Tarjetas de crédito:</b> con el día de corte y el día límite de pago, la app calcula el pago para no generar intereses y avisa cuando se acerca la fecha.</li>
      <li><b>Cierre de mes:</b> al marcarlo, la app ofrece registrar la transferencia al ahorro mutuo o personal (o desde él, si faltó).</li>
      <li><b>Fijos:</b> sueldos, quincenas, renta o suscripciones se registran solos el día que toca (automático) o aparecen en «Por confirmar» para revisar el monto.</li>
      <li><b>Rendimientos:</b> a una cuenta o Cajita con rendimiento ponle su tasa anual y la app suma lo que gana cada día.</li>
      <li><b>Metas de ahorro:</b> en Ahorros, «Nueva meta» muestra cuánto llevan y cuánto juntar al mes.</li>
      <li><b>Filtro por persona:</b> arriba de Cuentas pueden ver solo las de Uzziel o las de Jacque (más las compartidas).</li>
      <li><b>Si algo no cuadra</b> con el banco, en la cuenta toquen ⋯ › Ajustar saldo: registra la diferencia sin borrar nada.</li>
    </ol>`);
}

// Cierre de mes con transferencia al (o desde el) ahorro.
function openCierreSheet(key, g) {
  const { resultado } = monthResult(key, g), sobra = resultado >= 0, monto = Math.abs(resultado);
  const ahorros = ctasOrden().filter((c) => c.tipo === 'ahorro');
  const p = GRUPOS[g].p;
  const ah = g === 'casa'
    ? ahorros.find((c) => norm(c.nombre).includes('mutuo')) || ahorros.find((c) => c.titular === 'ambos') || ahorros[0]
    : ahorros.find((c) => c.titular === p && norm(c.nombre).includes('personal')) || ahorros.find((c) => c.titular === p) || ahorros.find((c) => c.titular !== 'ambos') || ahorros[0];
  const principal = (g === 'casa' ? ctasOrden().find((c) => c.tipo === 'debito' && c.titular === 'ambos') : primeraDebito(p)) || primeraDebito();
  let de = (sobra ? principal : ah)?.id || '', a = (sobra ? ah : principal)?.id || '';
  const txt = (sobra ? GRUPOS[g].sobra : GRUPOS[g].falta).replace(/^[→←] /, '');
  openSheet(`<h2>Cierre de ${monthLabel(key).toLowerCase()}</h2>
    <p class="muted">${GRUPOS[g].nombre}: ${sobra ? 'sobrante' : 'faltante'} de <b>${money(monto)}</b>. ${txt}.</p>
    ${monto ? `<p class="hint">Registra el movimiento en Cuentas para que los saldos queden al día.</p>
      <div class="field-label">Sale de</div>${ctaChips('deChips', de)}
      <div class="field-label">Entra a</div>${ctaChips('aChips', a)}
      <p class="form-err" id="ciErr"></p>
      <button class="btn primary block" id="ciReg">Registrar ${money(monto)} y cerrar el mes</button>` : ''}
    <button class="btn block" id="ciSolo">Solo marcar como hecho</button>`);
  bindChips($('#deChips'), (v) => { de = v; }); bindChips($('#aChips'), (v) => { a = v; });
  $('#ciReg')?.addEventListener('click', () => {
    let data;
    try { data = U.cleanMov({ tipo: 'transferencia', monto, fecha: U.todayISO(), deId: de, aId: a, concepto: `Cierre ${monthLabel(key).toLowerCase()} · ${GRUPOS[g].corto}` }); }
    catch (err) { $('#ciErr').textContent = err.message; return; }
    const r = store.addMov(data); r.done.catch(fail);
    closeSheet(); saveCierre(key, g, { movId: r.id });
  });
  $('#ciSolo').addEventListener('click', () => { closeSheet(); saveCierre(key, g); });
}

function cierreAccion(key, g) {
  const ex = S.cierres.get(cierreId(key, g));
  if (!ex) return S.cuentas.length ? openCierreSheet(key, g) : saveCierre(key, g);
  // Actualizar un cierre ya hecho: ajusta también su transferencia, si la tiene.
  const { resultado } = monthResult(key, g);
  const mv = ex.movId && S.movs.find((m) => m.id === ex.movId);
  let movId = ex.movId || null;
  if (mv) {
    if ((resultado >= 0) === ((ex.resultado ?? 0) >= 0) && Math.abs(resultado)) store.updateMov(mv.id, { ...mv, monto: Math.abs(resultado) }).catch(fail);
    else { store.deleteMov(mv.id).catch(fail); movId = null; }
  }
  saveCierre(key, g, movId ? { movId } : {});
}

// ================================================================== FIJOS (ingresos y gastos que se repiten)
const DIAS_C = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const FREC = { semanal: 'Semanal', catorcenal: 'Catorcenal', quincenal: 'Quincenal', mensual: 'Mensual' };
const isoMas = (iso, n) => U.toISO(U.addDays(U.parseISO(iso), n));
const maxISO = (a, b) => (a > b ? a : b);
function frecTxt(r) {
  if (r.frecuencia === 'semanal') return `Cada ${U.DIAS[r.diaSemana].toLowerCase()}`;
  if (r.frecuencia === 'catorcenal') return 'Cada 14 días';
  if (r.frecuencia === 'quincenal') return 'Días 15 y último';
  return `Cada mes, día ${r.diaMes}`;
}
const alMes = (r) => r.monto * ({ semanal: 52 / 12, catorcenal: 26 / 12, quincenal: 2, mensual: 1 }[r.frecuencia] || 1);

// Los automáticos se registran solos al abrir la app (con un id fijo por fecha: no se duplican entre celulares).
const fijosEnCurso = new Set();
function procesarFijos() {
  if (!S.recLoaded) return;
  const hoy = U.todayISO(); let n = 0; const nombres = [];
  S.recs.forEach((r) => {
    if (r.activo === false || r.modo !== 'auto') return;
    const key = `${r.id}|${r.hasta}`;
    if (fijosEnCurso.has(key)) return;
    const fechas = U.ocurrencias(r, r.hasta, hoy);
    if (!fechas.length) return;
    fijosEnCurso.add(key);
    store.generarFijo(r, fechas, hoy).catch(fail);
    n += fechas.length; nombres.push(r.nombre);
  });
  if (n) toast(`Registrado automáticamente: ${nombres.slice(0, 3).join(', ')}${nombres.length > 3 ? '…' : ''}`);
}

function pendientes() {
  if (!S.recLoaded) return [];
  const hoy = U.todayISO();
  return S.recs.filter((r) => r.activo !== false && r.modo !== 'auto')
    .map((r) => ({ r, fechas: U.ocurrencias(r, r.hasta, hoy, 24) }))
    .filter((p) => p.fechas.length)
    .sort((a, b) => a.fechas[0].localeCompare(b.fechas[0]));
}
function pendienteAccion(act, id) {
  const p = pendientes().find((x) => x.r.id === id);
  if (!p) return;
  const r = p.r, f = p.fechas[0];
  if (act === 'recok') { store.generarFijo(r, [f], f).catch(fail); toast(`${r.nombre}: ${money(r.monto)} registrado`); return; }
  if (act === 'recskip') { store.updateRecurrente(r.id, { hasta: f }).catch(fail); toast(`${r.nombre} del ${U.fmtShort(f)} omitido`); return; }
  const after = () => store.updateRecurrente(r.id, { hasta: f }).catch(fail);
  if (r.tipo === 'gasto') openTxForm(null, r.categoria, { cantidad: r.monto, concepto: r.nombre, fecha: f, cuentaId: r.cuentaId, notas: r.notas, onCreate: after });
  else openMovForm('ingreso', { monto: r.monto, cuentaId: r.cuentaId, persona: r.persona, concepto: r.nombre, fecha: f, notas: r.notas, onCreate: after });
}

function openRecForm(r = null) {
  const ed = !!r;
  let tipo = r?.tipo || 'gasto', frec = r?.frecuencia || 'mensual', dsem = r?.diaSemana ?? 5, modo = r?.modo || 'auto';
  let cat = r?.categoria || '', per = r?.persona || S.yo || 'el';
  let ctaG = r?.tipo === 'gasto' ? r.cuentaId || '' : '', ctaI = r?.tipo === 'ingreso' ? r.cuentaId || '' : primeraDebito(S.yo)?.id || '';
  const mia = (c) => misCta(c) || c.id === r?.cuentaId;
  const cats = catList().filter((c) => c.configured);
  openSheet(`<h2>${ed ? 'Editar fijo' : 'Nuevo ingreso o gasto fijo'}</h2>
    <form id="recf" autocomplete="off" novalidate>
      <div class="seg full" id="recTipo"><button type="button" data-k="gasto" class="${tipo === 'gasto' ? 'on' : ''}">Gasto fijo</button><button type="button" data-k="ingreso" class="${tipo === 'ingreso' ? 'on' : ''}">Ingreso fijo</button></div>
      <label class="amount"><span>$</span><input name="monto" inputmode="decimal" placeholder="0.00" value="${r?.monto ?? ''}" aria-label="Monto"></label>
      <label class="field"><span>Nombre</span><input name="nombre" value="${esc(r?.nombre || '')}" placeholder="Ej. Netflix, Sueldo, Renta"></label>
      <div class="field-label sp">¿Cada cuándo?</div>
      <div class="seg full" id="recFrec">${Object.entries(FREC).map(([k, t]) => `<button type="button" data-k="${k}" class="${k === frec ? 'on' : ''}">${t}</button>`).join('')}</div>
      <div class="chips wrap days" id="recDias">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<button type="button" class="chip ${d === dsem ? 'on' : ''}" data-d="${d}">${DIAS_C[d]}</button>`).join('')}</div>
      <label class="field" id="recMesBox"><span>Día del mes</span><input name="diaMes" inputmode="numeric" value="${r?.diaMes || ''}" placeholder="Ej. 5"></label>
      <div id="recGasto">
        <div class="field-label sp">Categoría</div>
        <div class="chips wrap" id="recCats">${cats.map((c) => `<button type="button" class="chip ${norm(c.nombre) === norm(cat) ? 'on' : ''}" data-cat="${esc(c.nombre)}">${esc(c.nombre)}</button>`).join('') || '<p class="hint">Primero crea categorías en Ajustes.</p>'}</div>
        ${S.cuentas.some((c) => c.tipo !== 'ahorro') ? `<div class="field-label sp">Se paga con</div>${ctaChips('recPay', ctaG, { none: 'Sin cuenta', filter: (c) => c.tipo !== 'ahorro' && mia(c) })}` : ''}
      </div>
      <div id="recIng">
        <div class="field-label sp" ${S.yo && !ed ? 'hidden' : ''}>¿De quién es?</div>
        <div class="seg full" id="recPer" ${S.yo && !ed ? 'hidden' : ''}>${['el', 'ella'].map((p) => `<button type="button" data-k="${p}" class="${p === per ? 'on' : ''}">${esc(persona(p))}</button>`).join('')}</div>
        <div class="field-label sp">¿A qué cuenta entra?</div>${ctaChips('recIn', ctaI, { filter: (c) => c.tipo !== 'credito' && mia(c) })}
      </div>
      <div class="field-label sp">¿Cómo se registra?</div>
      <div class="seg full" id="recModo"><button type="button" data-k="auto" class="${modo === 'auto' ? 'on' : ''}">Automático</button><button type="button" data-k="confirmar" class="${modo !== 'auto' ? 'on' : ''}">Con confirmación</button></div>
      <p class="hint" id="recModoHint"></p>
      <div class="row2">
        <label class="field"><span>${ed ? 'Desde' : 'Empieza'}</span><input type="date" name="inicio" value="${r?.inicio || U.todayISO()}"></label>
        <label class="field"><span>Notas</span><input name="notas" value="${esc(r?.notas || '')}" placeholder="Opcional"></label>
      </div>
      <p class="hint" id="recPrev"></p>
      <p class="form-err" id="recErr"></p>
      <div class="form-actions">
        ${ed ? `<button type="button" class="btn danger" id="delRec">Eliminar</button><button type="button" class="btn" id="pauseRec">${r.activo === false ? 'Reanudar' : 'Pausar'}</button>` : ''}
        <button class="btn primary grow" type="submit">Guardar</button>
      </div>
    </form>`);
  const f = $('#recf');
  const build = () => ({ tipo, nombre: f.nombre.value, monto: f.monto.value, frecuencia: frec, diaSemana: dsem, diaMes: f.diaMes.value || 1, modo,
    inicio: f.inicio.value, categoria: cat, cuentaId: tipo === 'gasto' ? ctaG : ctaI, persona: per, notas: f.notas.value, activo: r ? r.activo !== false : true });
  const sync = () => {
    $('#recGasto').hidden = tipo !== 'gasto'; $('#recIng').hidden = tipo !== 'ingreso';
    $('#recDias').hidden = frec !== 'semanal'; $('#recMesBox').hidden = frec !== 'mensual';
    $('#recModoHint').textContent = modo === 'auto'
      ? 'Se registra solo el día que toca, al abrir la app. Ideal para suscripciones y montos que no cambian.'
      : 'El día que toca aparece en «Por confirmar» para revisar el monto antes de registrarlo.';
    const inicio = U.parseDateFlexible(f.inicio.value) || U.todayISO();
    const tmp = { frecuencia: frec, diaSemana: dsem, diaMes: Math.round(U.parseAmount(f.diaMes.value)) || 1, inicio };
    const desde = ed ? maxISO(r.hasta || isoMas(inicio, -1), isoMas(inicio, -1)) : isoMas(inicio, -1);
    const prox = U.ocurrencias(tmp, desde, '9999-12-31', 3);
    $('#recPrev').textContent = prox.length ? `Próximas fechas: ${prox.map((x) => `${DIAS_C[U.parseISO(x).getDay()].toLowerCase()} ${U.fmtShort(x)}`).join(', ')}${frec === 'catorcenal' ? ' (cada 14 días a partir de la fecha de inicio)' : ''}` : '';
  };
  bindSeg($('#recTipo'), 'k', (v) => { tipo = v; $('#recErr').textContent = ''; sync(); });
  bindSeg($('#recFrec'), 'k', (v) => { frec = v; sync(); });
  bindSeg($('#recModo'), 'k', (v) => { modo = v; sync(); });
  bindSeg($('#recPer'), 'k', (v) => { per = v; });
  $('#recDias').addEventListener('click', (e) => {
    const b = e.target.closest('[data-d]'); if (!b) return;
    dsem = +b.dataset.d; $('#recDias').querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === b)); sync();
  });
  $('#recCats').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]'); if (!b) return;
    cat = b.dataset.cat; $('#recErr').textContent = ''; $('#recCats').querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === b));
  });
  bindChips($('#recPay'), (v) => { ctaG = v; });
  bindChips($('#recIn'), (v) => { ctaI = v; $('#recErr').textContent = ''; });
  f.diaMes.addEventListener('input', sync); f.inicio.addEventListener('input', sync); f.inicio.addEventListener('change', sync);
  sync(); if (!ed) setTimeout(() => f.monto.focus(), 250);
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    let data;
    try { data = U.cleanRec(build()); } catch (err) { $('#recErr').textContent = err.message; return; }
    const pd = isoMas(data.inicio, -1);
    data.hasta = ed ? maxISO(r.hasta || pd, pd) : pd;
    closeSheet();
    toast(ed ? 'Fijo actualizado' : `${data.nombre} agregado a fijos`); // si toca hoy y es automático, el aviso de registro lo reemplaza
    store.saveRecurrente({ ...data, id: r?.id }).catch(fail);
  });
  $('#delRec')?.addEventListener('click', (e) => armConfirm(e.currentTarget, '¿Seguro?', () => {
    store.deleteRecurrente(r.id).catch(fail); closeSheet(); toast('Fijo eliminado (lo ya registrado se conserva)');
  }));
  $('#pauseRec')?.addEventListener('click', () => {
    const reanudar = r.activo === false;
    store.updateRecurrente(r.id, reanudar ? { activo: true, hasta: maxISO(r.hasta, isoMas(U.todayISO(), -1)) } : { activo: false }).catch(fail);
    closeSheet(); toast(reanudar ? 'Reanudado' : 'En pausa: no se registrará hasta que lo reanudes');
  });
}

function lastCta() {
  let id = ''; try { id = localStorage.getItem('gp_last_cta') || ''; } catch {}
  const c = ctaById(id); return c && c.tipo !== 'ahorro' ? id : '';
}

// ------------------------------------------------------------------ importar / exportar
function pickFile(kind) { importKind = kind; const f = $('#fileIn'); f.value = ''; f.click(); }

async function handleFile(file) {
  if (!file) return;
  const rows = U.parseCSV(await file.text());
  if (importKind === 'tx') {
    const items = rows.map((r) => ({
      id: /^TRX-/i.test(r.id || '') ? r.id.trim().toUpperCase() : null,
      fecha: U.parseDateFlexible(r.fecha), categoria: (r.categoria || '').trim(),
      concepto: (r.concepto || '').trim(), cantidad: U.round2(U.parseAmount(r.cantidad ?? r.monto)), notas: (r.notas || '').trim(),
    }));
    const ok = items.filter((t) => t.fecha && t.categoria && t.cantidad > 0);
    const bad = items.length - ok.length;
    const newCats = [...new Map(ok.filter((t) => !S.cats.some((c) => norm(c.nombre) === norm(t.categoria))).map((t) => [norm(t.categoria), t.categoria])).values()];
    pendingImport = { kind: 'tx', items: ok, newCats };
    openSheet(`<h2>Importar movimientos</h2>
      <p><b>${ok.length}</b> movimientos válidos${bad ? ` · ${bad} filas ignoradas (sin fecha, categoría o cantidad)` : ''}.</p>
      ${newCats.length ? `<p class="hint">Se crearán ${newCats.length} categorías nuevas sin meta: ${newCats.map(esc).join(', ')}.</p>` : ''}
      <div class="txlist">${ok.slice(0, 5).map((t) => txItem(t)).join('')}</div>
      <p class="hint">Si un ID ya existe se actualiza en lugar de duplicarse, así que puedes importar dos veces sin problema.</p>
      <button class="btn primary block" data-act="doimport" ${ok.length ? '' : 'disabled'}>Importar ${ok.length}</button>`);
  } else {
    const items = rows.map((r) => ({ nombre: (r.categoria || r.nombre || '').trim(), metaMensual: U.parseAmount(r['meta mensual']), metaSemanal: U.parseAmount(r['meta semanal']) })).filter((c) => c.nombre);
    pendingImport = { kind: 'cat', items };
    openSheet(`<h2>Importar categorías</h2><p><b>${items.length}</b> categorías encontradas. Las que ya existan se actualizan.</p>
      <div class="list">${items.map((c) => `<div class="li static"><span class="li-t">${esc(c.nombre)}</span><span class="li-s">${money(c.metaMensual)}/mes · ${c.metaSemanal ? money(c.metaSemanal) + '/sem' : 'semanal auto'}</span></div>`).join('')}</div>
      <button class="btn primary block" data-act="doimport" ${items.length ? '' : 'disabled'}>Importar ${items.length}</button>`);
  }
}

async function doImport(btn) {
  const p = pendingImport; if (!p) return;
  btn.disabled = true; btn.textContent = 'Importando…';
  try {
    if (p.kind === 'tx') {
      if (p.newCats.length) await store.importCategories(p.newCats.map((nombre) => ({ nombre, metaMensual: 0, metaSemanal: 0 })));
      await store.importTransactions(p.items);
    } else await store.importCategories(p.items);
    toast(`Importación lista: ${p.items.length} registros`);
    pendingImport = null; closeSheet();
  } catch (e) { fail(e); btn.disabled = false; btn.textContent = 'Reintentar'; }
}

async function exportCSV() {
  if (PROTO) { toast('En el prototipo no se descargan archivos'); return; }
  try {
    toast('Preparando archivo…');
    const all = (await store.getAllTransactions()).sort((a, b) => a.fecha.localeCompare(b.fecha));
    U.download(`finanzas-${U.todayISO()}.csv`, U.toCSV(all.map((t) => [t.id, t.fecha, t.categoria, t.concepto, t.cantidad, t.notas || '', ctaById(t.cuentaId)?.nombre || '']), ['ID', 'Fecha', 'Categoria', 'Concepto', 'Cantidad', 'Notas', 'Cuenta']));
  } catch (e) { fail(e); }
}

// ------------------------------------------------------------------ eventos
function handleAct(el) {
  const act = el.dataset.act, v = el.dataset.v;
  switch (act) {
    case 'mode': S.anim = S.mode !== v; S.mode = v; ensureYear(); render(); break;
    case 'prev': S.anim = 'prev'; shiftPeriod(-1); break;
    case 'next': S.anim = true; shiftPeriod(1); break;
    case 'today': S.anchor = new Date(); S.graf.year = new Date().getFullYear(); ensureYear(); render(); break;
    case 'cat': openCatSheet(v, el.dataset.g || ''); break;
    case 'addcat': openTxForm(null, v); break;
    case 'tx': { const t = S.txs.find((x) => x.id === v) || S.ctaTxs.find((x) => x.id === v); if (t) openTxForm(t); break; }
    case 'mov': { const m = S.movs.find((x) => x.id === v); if (m) openMovForm(m.tipo, {}, m); break; }
    case 'cta': openCtaSheet(v); break;
    case 'newcta': openCuentaForm(null, el.dataset.t ? { tipo: el.dataset.t } : {}); break;
    case 'editcta': openCuentaForm(ctaById(v)); break;
    case 'ajuste': openAjuste(v); break;
    case 'pagartarjeta': pagarTarjeta(v); break;
    case 'newmov': openMovForm(v, el.dataset.de ? { deId: el.dataset.de } : {}); break;
    case 'flujo': openFlujo(); break;
    case 'newrec': openRecForm(); break;
    case 'recedit': { const r = S.recs.find((x) => x.id === v); if (r) openRecForm(r); break; }
    case 'recok': case 'recskip': case 'recpre': pendienteAccion(act, v); break;
    case 'ctahelp': openCtaHelp(); break;
    case 'grp': { if (S.open.has(v)) S.open.delete(v); else { S.open.add(v); S.justOpen = v; } setPref('open', [...S.open]); render(); break; }
    case 'pendtoggle': S.pendOpen = !S.pendOpen; if (S.pendOpen) S.justOpen = 'pend'; render(); break;
    case 'persona': S.persona = v; setPref('persona', v); render(); break;
    case 'htipo': S.hist.tipo = v; if (v === 'ingresos' || v === 'transf') S.hist.cats.clear(); render(); break;
    case 'ctamenu': { const m = $('#ctaMenu'); if (m) m.hidden = !m.hidden; break; }
    case 'delcta': armConfirm(el, '¿Eliminar? Toca otra vez', () => { store.deleteCuenta(v).catch(fail); closeSheet(); toast('Cuenta eliminada (sus movimientos se conservan)'); }); break;
    case 'newmeta': openMetaForm(); break;
    case 'editmeta': { const m = S.metas.find((x) => x.id === v); if (m) openMetaForm(m); break; }
    case 'discreto': toggleDiscreto(); break;
    case 'tuto': tuto(0); break;
    case 'recap': recap(v); break;
    case 'reload': location.reload(); break;
    case 'hardreload': (async () => {
      try { (await navigator.serviceWorker?.getRegistrations?.() || []).forEach((r) => r.unregister()); } catch {}
      try { (await caches.keys()).forEach((k) => caches.delete(k)); } catch {}
      try { (await indexedDB.databases?.() || []).filter((d) => /firestore/i.test(d.name)).forEach((d) => indexedDB.deleteDatabase(d.name)); } catch {}
      setTimeout(() => location.reload(), 400);
    })(); break;
    case 'newdeuda': openDeudaForm(); break;
    case 'saldar': saldar(); break;
    case 'plan': openPlanForm(); break;
    case 'aportar': aportar(v); break;
    case 'opengrp': S.open.add(v); setPref('open', [...S.open]); S.justOpen = v; goTab('cuentas'); setTimeout(() => view.querySelector(`[data-v="${v}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 120); break;
    case 'deuedit': { const d = S.deudas.find((x) => x.id === v); if (d) openDeudaForm(d); break; }
    case 'tema': setPref('tema', v); aplicarTema(); render(); break;
    case 'yo': askYo(() => render()); break;
    case 'noop': break;
    case 'goto': goTab(v); break;
    case 'hcat': { const s = S.hist.cats; s.has(v) ? s.delete(v) : s.add(v); el.classList.toggle('on'); updateHistList(); break; }
    case 'gotomonth': S.anchor = new Date(S.graf.year, +v, 1); S.mode = 'mes'; goTab('inicio'); break;
    case 'editcat': { const c = S.cats.find((x) => x.id === v); if (c) openCatForm(c); break; }
    case 'newcat': openCatForm(); break;
    case 'import-tx': pickFile('tx'); break;
    case 'import-cat': pickFile('cat'); break;
    case 'doimport': doImport(el); break;
    case 'export': exportCSV(); break;
    case 'logout': store.signOut(); break;
    case 'resetdemo': armConfirm(el, '¿Seguro? Toca otra vez', () => store.resetDemo()); break;
    case 'cierre': cierreAccion(v, el.dataset.g || 'casa'); break;
    case 'uncierre': armConfirm(el, '¿Deshacer? Toca otra vez', () => {
      const ex = S.cierres.get(v);
      if (ex?.movId) store.deleteMov(ex.movId).catch(fail);
      store.deleteCierre(v).then(() => toast(ex?.movId ? 'Cierre y su transferencia deshechos' : 'Cierre deshecho')).catch(fail);
    }); break;
    case 'login': S.loginMsg = ''; store.signIn().catch(fail); break;
  }
}
view.addEventListener('click', (e) => { const el = e.target.closest('[data-act]'); if (el) handleAct(el); });
sheetBody.addEventListener('click', (e) => { const el = e.target.closest('[data-act]'); if (el) handleAct(el); });
view.addEventListener('input', (e) => { if (e.target.id === 'q') { S.hist.q = e.target.value; updateHistList(); } });
view.addEventListener('change', (e) => {
  const id = e.target.id, v = +e.target.value;
  if (id === 'hYear') { S.hist.year = v; ensureYear(); render(); }
  else if (id === 'hMonth') { S.hist.month = v; updateHistList(); }
  else if (id === 'gYear') { S.graf.year = v; ensureYear(); render(); }
  else if (id === 'gDonut') { S.graf.donutMonth = v; render(); }
  else if (id === 'fileIn') handleFile(e.target.files[0]);
});

function goTab(tab) { S.anim = S.tab !== tab; S.tab = tab; S.pendOpen = false; ensureYear(); render(); scrollTo(0, 0); }
$('#tabbar').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) goTab(b.dataset.tab); });
$('#addBtn').addEventListener('click', () => openTxForm());
$('#eyeBtn').addEventListener('click', toggleDiscreto);
$('#userBtn').addEventListener('click', () => S.user && goTab('ajustes'));

document.addEventListener('visibilitychange', () => { if (!document.hidden && S.user) { procesarFijos(); render(); } });
const net = () => $('#netBadge').classList.toggle('hidden', navigator.onLine);
addEventListener('online', net); addEventListener('offline', net); net();

// ------------------------------------------------------------------ arranque
function renderLogin() {
  $('#tabbar').classList.add('hidden'); $('#eyeBtn').classList.add('hidden'); $('#userBtn').innerHTML = '';
  view.dataset.tab = 'login';
  view.innerHTML = `<div class="login">
    <img src="icons/icon-192.png" alt="" width="84" height="84">
    <h2>${esc(APP_NAME)}</h2><p class="muted">Gastos y ahorros en pareja</p>
    ${S.loginMsg ? `<p class="bad">${esc(S.loginMsg)}</p>` : ''}
    <button class="btn primary" data-act="login">Entrar con Google</button></div>`;
}

async function boot() {
  document.title = APP_NAME; $('#appTitle').textContent = APP_NAME;
  try { store = await initStore(); }
  catch (e) {
    console.error(e);
    view.innerHTML = '<div class="login"><p class="bad">No se pudo cargar Firebase.</p><p class="muted">Revisa tu conexión y los datos de js/config.js.</p></div>';
    return;
  }
  store.onAuth((user) => {
    if (user && !allowed(user.email)) { S.loginMsg = `La cuenta ${user.email} no tiene acceso.`; store.signOut(); return; }
    S.user = user;
    if (user) tutoPrimeraVez();
    const porCorreo = user && EMAIL_PERSONA?.[String(user.email).toLowerCase()];
    S.yoAuto = !!porCorreo; if (porCorreo) S.yo = porCorreo;
    if (!user) {
      unsubTx?.(); unsubCat?.(); unsubCie?.(); unsubTx = unsubCat = unsubCie = null; S.cierres = new Map(); S.cierresLoaded = false;
      unsubCta?.(); unsubMov?.(); unsubCtaTx?.(); unsubRec?.(); unsubMet?.(); unsubDeu?.(); unsubPlan?.(); unsubCta = unsubMov = unsubCtaTx = unsubRec = unsubMet = unsubDeu = unsubPlan = null; ctaSince = null;
      Object.assign(S, { cuentas: [], movs: [], ctaTxs: [], ctaLoaded: false, movLoaded: false, ctaTxsLoaded: false, recs: [], recLoaded: false, metas: [], metaLoaded: false, deudas: [] });
      S.year = null; S.txs = []; S.cats = [];
      renderLogin(); return;
    }
    $('#tabbar').classList.remove('hidden'); $('#eyeBtn').classList.remove('hidden'); syncEye();
    $('#userBtn').innerHTML = user.photo ? `<img src="${esc(user.photo)}" alt="" referrerpolicy="no-referrer">` : esc((user.name || '?')[0].toUpperCase());
    unsubCat?.(); unsubCat = store.watchCategories((c) => { S.cats = c.filter((x) => !isAhorro(x.nombre)); render(); }, fail);
    unsubCie?.(); unsubCie = store.watchCierres((cs) => { S.cierres = new Map(cs.map((c) => [c.id, c])); S.cierresLoaded = true; render(); }, fail);
    unsubCta?.(); unsubCta = store.watchCuentas((cs) => { S.cuentas = cs; S.ctaLoaded = true; ensureCtaTxs(); render(); }, fail);
    unsubMov?.(); unsubMov = store.watchMovs((ms) => { S.movs = ms; S.movLoaded = true; render(); }, fail);
    unsubRec?.(); unsubRec = store.watchRecurrentes((rs) => { S.recs = rs; S.recLoaded = true; procesarFijos(); render(); }, fail);
    unsubMet?.(); unsubMet = store.watchMetas((ms) => { S.metas = ms; S.metaLoaded = true; render(); }, fail);
    unsubDeu?.(); unsubDeu = store.watchDeudas((ds) => { S.deudas = ds; render(); }, fail);
    unsubPlan?.(); unsubPlan = store.watchPlan((p) => { S.plan = p && (p.casa || p.mutuo || p.personal || p.gustos) ? p : null; render(); }, fail);
    S.year = null; ensureYear(); render();
    recapAuto();
  });
}
boot();

if (!PROTO && 'serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
