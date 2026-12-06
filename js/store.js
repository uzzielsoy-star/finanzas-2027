// Capa de datos. Misma interfaz para Firebase (real) y modo demo (localStorage).
import { FIREBASE_CONFIG } from './config.js';
import { newTxId, cleanTx, norm, round2, toISO, addDays, parseISO, cleanCuenta, cleanMov, fechaDia, pagoTras, cleanRec, ocurrencias, itemDeFijo, diasEntre, cleanMeta, cleanDeuda, cleanPlan } from './utils.js';

export const isDemo = !FIREBASE_CONFIG?.apiKey || FIREBASE_CONFIG.apiKey.startsWith('TU_');

export async function initStore() {
  return isDemo ? demoStore() : firebaseStore();
}

function cleanCat(c) {
  const out = {
    nombre: String(c.nombre ?? '').trim(),
    metaMensual: round2(Math.max(0, Number(c.metaMensual) || 0)),
    metaSemanal: round2(Math.max(0, Number(c.metaSemanal) || 0)),
    // En gustos: metaMensual/metaSemanal son de "el" y estas de "ella" (cada quien su tope).
    metaMensualElla: round2(Math.max(0, Number(c.metaMensualElla) || 0)),
    metaSemanalElla: round2(Math.max(0, Number(c.metaSemanalElla) || 0)),
  };
  out.grupo = c.grupo === 'personal' || c.grupo === 'casa' ? c.grupo : norm(out.nombre).includes('gusto') ? 'personal' : 'casa';
  if (!out.nombre) throw new Error('La categoría necesita nombre');
  return out;
}

// ---------------------------------------------------------------- Firebase
async function firebaseStore() {
  const V = '10.12.2';
  const base = `https://www.gstatic.com/firebasejs/${V}`;
  const [{ initializeApp }, A, F] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-auth.js`),
    import(`${base}/firebase-firestore.js`),
  ]);
  const app = initializeApp(FIREBASE_CONFIG);
  const auth = A.getAuth(app);
  // Caché local persistente: la app abre al instante y funciona sin conexión; sincroniza sola.
  const db = F.initializeFirestore(app, {
    localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }),
  });
  const TX = F.collection(db, 'transacciones');
  const CAT = F.collection(db, 'categorias');
  const CIE = F.collection(db, 'cierres');
  const CTA = F.collection(db, 'cuentas');
  const MOV = F.collection(db, 'movcuentas');
  const REC = F.collection(db, 'recurrentes');
  const MET = F.collection(db, 'metas');
  const DEU = F.collection(db, 'deudas');
  const PLAN = F.doc(db, 'config', 'plan');
  const who = () => auth.currentUser?.email || '';
  const mapDocs = (snap) => snap.docs.map((d) => ({ ...d.data(), id: d.id }));

  async function commitInChunks(ops) {
    for (let i = 0; i < ops.length; i += 400) {
      const b = F.writeBatch(db);
      ops.slice(i, i + 400).forEach((op) => op(b));
      await b.commit();
    }
  }

  return {
    onAuth(cb) {
      return A.onAuthStateChanged(auth, (u) => cb(u ? { email: u.email, name: u.displayName || u.email, photo: u.photoURL } : null));
    },
    async signIn() {
      const p = new A.GoogleAuthProvider();
      p.setCustomParameters({ prompt: 'select_account' });
      try { await A.signInWithPopup(auth, p); }
      catch (e) {
        if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(e.code)) await A.signInWithRedirect(auth, p);
        else if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') throw e;
      }
    },
    signOut: () => A.signOut(auth),

    watchRange(from, to, cb, onErr) {
      const q = F.query(TX, F.where('fecha', '>=', from), F.where('fecha', '<=', to));
      return F.onSnapshot(q, (s) => cb(mapDocs(s)), onErr);
    },
    watchCategories(cb, onErr) { return F.onSnapshot(CAT, (s) => cb(mapDocs(s)), onErr); },
    watchCierres(cb, onErr) { return F.onSnapshot(CIE, (s) => cb(mapDocs(s)), onErr); },
    setCierre(mes, d) { return F.setDoc(F.doc(CIE, mes), { ...d, mes, por: who(), actualizado: F.serverTimestamp() }); },
    deleteCierre(mes) { return F.deleteDoc(F.doc(CIE, mes)); },

    // Cuentas, ingresos, transferencias y ajustes
    watchCuentas(cb, onErr) { return F.onSnapshot(CTA, (s) => cb(mapDocs(s)), onErr); },
    watchMovs(cb, onErr) { return F.onSnapshot(MOV, (s) => cb(mapDocs(s)), onErr); },
    saveCuenta(c) {
      const data = cleanCuenta(c);
      return c.id ? F.updateDoc(F.doc(CTA, c.id), data) : F.addDoc(CTA, { ...data, orden: Date.now() });
    },
    deleteCuenta(id) { return F.deleteDoc(F.doc(CTA, id)); },
    // Devuelve el id al instante (funciona sin conexión) y la promesa de la escritura.
    addMov(m) {
      const ref = F.doc(MOV);
      const done = F.setDoc(ref, { ...cleanMov(m), creadoPor: who(), creado: F.serverTimestamp() });
      return { id: ref.id, done };
    },
    updateMov(id, m) { return F.updateDoc(F.doc(MOV, id), { ...cleanMov(m), editadoPor: who(), actualizado: F.serverTimestamp() }); },
    deleteMov(id) { return F.deleteDoc(F.doc(MOV, id)); },

    // Metas de ahorro
    watchMetas(cb, onErr) { return F.onSnapshot(MET, (s) => cb(mapDocs(s)), onErr); },
    saveMeta(m) {
      const data = cleanMeta(m);
      return m.id ? F.updateDoc(F.doc(MET, m.id), data) : F.addDoc(MET, { ...data, creadoPor: who() });
    },
    deleteMeta(id) { return F.deleteDoc(F.doc(MET, id)); },

    // Lo que se deben entre ustedes (id fijo cuando viene de un gasto: así editarlo no duplica)
    watchDeudas(cb, onErr) { return F.onSnapshot(DEU, (s) => cb(mapDocs(s)), onErr); },
    saveDeuda(d) {
      const data = cleanDeuda(d);
      if (d.id) return F.setDoc(F.doc(DEU, d.id), { ...data, por: who(), actualizado: F.serverTimestamp() }, { merge: true });
      return F.addDoc(DEU, { ...data, por: who(), creado: F.serverTimestamp() });
    },
    deleteDeuda(id) { return F.deleteDoc(F.doc(DEU, id)); },
    // Plan de aportaciones (un solo documento compartido)
    watchPlan(cb, onErr) { return F.onSnapshot(PLAN, (s) => cb(s.exists() ? s.data() : null), onErr); },
    savePlan(p) { return F.setDoc(PLAN, { ...cleanPlan(p), por: who(), actualizado: F.serverTimestamp() }); },

    // Ingresos y gastos fijos
    watchRecurrentes(cb, onErr) { return F.onSnapshot(REC, (s) => cb(mapDocs(s)), onErr); },
    saveRecurrente(r) {
      const data = cleanRec(r);
      return r.id ? F.updateDoc(F.doc(REC, r.id), data) : F.addDoc(REC, { ...data, creadoPor: who() });
    },
    updateRecurrente(id, parcial) { return F.updateDoc(F.doc(REC, id), parcial); },
    deleteRecurrente(id) { return F.deleteDoc(F.doc(REC, id)); },
    generarFijo(r, fechas, hasta) {
      const b = F.writeBatch(db);
      fechas.forEach((f) => {
        const it = itemDeFijo(r, f);
        b.set(F.doc(it.col === 'tx' ? TX : MOV, it.id), { ...it.data, creadoPor: who(), creado: F.serverTimestamp() });
      });
      b.update(F.doc(REC, r.id), { hasta });
      return b.commit();
    },

    addTx(d) {
      const id = d.id || newTxId();
      return F.setDoc(F.doc(TX, id), { ...cleanTx(d), creadoPor: who(), creado: F.serverTimestamp(), actualizado: F.serverTimestamp() }).then(() => id);
    },
    // updateDoc falla si el documento ya no existe: nunca "revive" un movimiento borrado por la otra persona.
    updateTx(id, d) { return F.updateDoc(F.doc(TX, id), { ...cleanTx(d), editadoPor: who(), actualizado: F.serverTimestamp() }); },
    deleteTx(id) { return F.deleteDoc(F.doc(TX, id)); },

    saveCategory(c) {
      const data = cleanCat(c);
      return c.id ? F.updateDoc(F.doc(CAT, c.id), data) : F.addDoc(CAT, { ...data, orden: Date.now() });
    },
    deleteCategory(id) { return F.deleteDoc(F.doc(CAT, id)); },
    async renameCategory(oldName, newName) {
      const s = await F.getDocs(F.query(TX, F.where('categoria', '==', oldName)));
      await commitInChunks(s.docs.map((d) => (b) => b.update(d.ref, { categoria: newName })));
      return s.size;
    },

    async importTransactions(items) {
      await commitInChunks(items.map((t) => (b) => b.set(F.doc(TX, t.id || newTxId()),
        { ...cleanTx(t), creadoPor: who(), actualizado: F.serverTimestamp() }, { merge: true })));
    },
    async importCategories(items) {
      const existing = mapDocs(await F.getDocs(CAT));
      const byName = new Map(existing.map((c) => [norm(c.nombre), c]));
      await commitInChunks(items.map((c, i) => (b) => {
        const data = cleanCat(c), ex = byName.get(norm(data.nombre));
        if (ex) b.update(F.doc(CAT, ex.id), data);
        else b.set(F.doc(CAT), { ...data, orden: Date.now() + i });
      }));
    },
    async getAllTransactions() { return mapDocs(await F.getDocs(TX)); },
  };
}

// ---------------------------------------------------------------- Demo
function demoStore() {
  const K_TX = 'gp_demo_tx', K_CAT = 'gp_demo_cat', K_CIE = 'gp_demo_cie', K_CTA = 'gp_demo_cta', K_MOV = 'gp_demo_mov', K_REC = 'gp_demo_rec', K_MET = 'gp_demo_met', K_DEU = 'gp_demo_deu', K_PLAN = 'gp_demo_plan';
  const DEMO_VER = '9'; // si cambian los datos de ejemplo, se vuelven a generar
  try {
    if (localStorage.getItem('gp_demo_ver') !== DEMO_VER) {
      [K_TX, K_CAT, K_CIE, K_CTA, K_MOV, K_REC, K_MET, K_DEU, K_PLAN].forEach((k) => localStorage.removeItem(k));
      localStorage.setItem('gp_demo_ver', DEMO_VER);
    }
  } catch {}
  const load = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  let txs = load(K_TX), cats = load(K_CAT), cies = load(K_CIE) || [], ctas = load(K_CTA), movs = load(K_MOV) || [], recs = load(K_REC) || [], metas = load(K_MET) || [], deus = load(K_DEU) || seedDeudas();
  let plan = load(K_PLAN);
  if (!cats || !txs) seed();
  const txL = new Set(), catL = new Set(), cieL = new Set(), ctaL = new Set(), movL = new Set(), recL = new Set(), metL = new Set(), deuL = new Set(), planL = new Set();
  const save = () => {
    try { [[K_TX, txs], [K_CAT, cats], [K_CIE, cies], [K_CTA, ctas], [K_MOV, movs], [K_REC, recs], [K_MET, metas], [K_DEU, deus], [K_PLAN, plan]].forEach(([k, v]) => localStorage.setItem(k, JSON.stringify(v))); } catch {}
  };
  const emit = () => { save(); [txL, catL, cieL, ctaL, movL, recL, metL, deuL, planL].forEach((set) => set.forEach((f) => f())); };
  if (!ctas) { ({ cuentas: ctas, movs, recs, metas } = seedCuentas(txs)); if (!plan) plan = SEED_PLAN; save(); }

  function seed() {
    let id = 0;
    const mk = (nombre, metaMensual, metaSemanal = 0) => ({ id: 'c' + (++id), nombre, metaMensual, metaSemanal, orden: id });
    cats = [mk('Súper', 6000, 1500), mk('Comida fuera', 2500, 600), mk('Transporte', 1500), mk('Servicios', 2200),
      { ...mk('Gustos', 1200, 300), grupo: 'personal', metaMensualElla: 1500 }, { ...mk('Ropa', 600), grupo: 'personal', metaMensualElla: 800 }, mk('Salud', 800), mk('Ahorro emergencias', 3000), mk('Ahorro viaje', 2000)];
    const conceptos = { 'Súper': ['Walmart', 'Soriana', 'Mercado', 'Costco'], 'Comida fuera': ['Tacos', 'Café', 'Pizza', 'Sushi'],
      'Transporte': ['Gasolina', 'Uber', 'Metro'], 'Servicios': ['Luz', 'Internet', 'Agua', 'Celular'],
      'Gustos': ['Cine', 'Videojuego', 'Botana', 'Libro'], 'Ropa': ['Tenis', 'Playera', 'Vestido'], 'Salud': ['Farmacia', 'Consulta'],
      'Ahorro emergencias': ['Depósito'], 'Ahorro viaje': ['Depósito'] };
    let r = 7; const rnd = () => ((r = (r * 9301 + 49297) % 233280) / 233280);
    txs = [];
    for (let d = 0; d < 120; d++) {
      const fecha = toISO(addDays(new Date(), -d));
      const n = rnd() < 0.35 ? 0 : 1 + Math.floor(rnd() * 2);
      for (let i = 0; i < n; i++) {
        const c = cats[Math.floor(rnd() * 7)];
        const cs = conceptos[c.nombre];
        txs.push({ id: newTxId(), fecha, categoria: c.nombre, concepto: cs[Math.floor(rnd() * cs.length)], cantidad: round2(50 + rnd() * c.metaMensual / 6), notas: '',
          ...(c.grupo === 'personal' ? { persona: rnd() < 0.5 ? 'el' : 'ella' } : {}) });
      }
      if (fecha.endsWith('-01') || fecha.endsWith('-15')) {
        txs.push({ id: newTxId(), fecha, categoria: 'Ahorro emergencias', concepto: 'Depósito', cantidad: 1500, notas: 'Quincena' });
        txs.push({ id: newTxId(), fecha, categoria: 'Ahorro viaje', concepto: 'Depósito', cantidad: 800, notas: '' });
      }
    }
  }

  return {
    onAuth(cb) { setTimeout(() => cb({ email: 'demo@local', name: 'Modo demo' })); return () => {}; },
    async signIn() {}, async signOut() {},
    watchRange(from, to, cb) {
      const f = () => cb(txs.filter((t) => t.fecha >= from && t.fecha <= to).map((t) => ({ ...t })));
      txL.add(f); f(); return () => txL.delete(f);
    },
    watchCategories(cb) { const f = () => cb(cats.map((c) => ({ ...c }))); catL.add(f); f(); return () => catL.delete(f); },
    watchCierres(cb) { const f = () => cb(cies.map((c) => ({ ...c }))); cieL.add(f); f(); return () => cieL.delete(f); },
    async setCierre(mes, d) { cies = cies.filter((c) => c.id !== mes).concat({ ...d, id: mes, mes, por: 'demo@local' }); emit(); },
    async deleteCierre(mes) { cies = cies.filter((c) => c.id !== mes); emit(); },
    async addTx(d) { const id = d.id || newTxId(); txs.push({ ...cleanTx(d), id }); emit(); return id; },
    async updateTx(id, d) {
      const i = txs.findIndex((t) => t.id === id);
      if (i < 0) throw new Error('Ese movimiento ya no existe');
      txs[i] = { ...txs[i], ...cleanTx(d) }; emit();
    },
    async deleteTx(id) { txs = txs.filter((t) => t.id !== id); emit(); },
    async saveCategory(c) {
      const data = cleanCat(c);
      if (c.id) { const i = cats.findIndex((x) => x.id === c.id); if (i >= 0) cats[i] = { ...cats[i], ...data }; }
      else cats.push({ ...data, id: 'c' + Date.now(), orden: Date.now() });
      emit();
    },
    async deleteCategory(id) { cats = cats.filter((c) => c.id !== id); emit(); },
    async renameCategory(o, n) { let k = 0; txs.forEach((t) => { if (t.categoria === o) { t.categoria = n; k++; } }); emit(); return k; },
    async importTransactions(items) {
      items.forEach((t) => {
        const data = cleanTx(t), id = t.id || newTxId(), i = txs.findIndex((x) => x.id === id);
        if (i >= 0) txs[i] = { ...data, id }; else txs.push({ ...data, id });
      });
      emit();
    },
    async importCategories(items) {
      items.forEach((c, k) => {
        const data = cleanCat(c), ex = cats.find((x) => norm(x.nombre) === norm(data.nombre));
        if (ex) Object.assign(ex, data); else cats.push({ ...data, id: 'c' + Date.now() + k, orden: Date.now() + k });
      });
      emit();
    },
    async getAllTransactions() { return txs.map((t) => ({ ...t })); },
    watchCuentas(cb) { const f = () => cb(ctas.map((c) => ({ ...c }))); ctaL.add(f); f(); return () => ctaL.delete(f); },
    watchMovs(cb) { const f = () => cb(movs.map((m) => ({ ...m }))); movL.add(f); f(); return () => movL.delete(f); },
    async saveCuenta(c) {
      const data = cleanCuenta(c);
      if (c.id) { const i = ctas.findIndex((x) => x.id === c.id); if (i >= 0) ctas[i] = { ...ctas[i], ...data }; }
      else ctas.push({ ...data, id: 'k' + Date.now().toString(36), orden: Date.now() });
      emit();
    },
    async deleteCuenta(id) { ctas = ctas.filter((c) => c.id !== id); emit(); },
    addMov(m) {
      const id = 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      movs.push({ ...cleanMov(m), id }); emit();
      return { id, done: Promise.resolve() };
    },
    async updateMov(id, m) {
      const i = movs.findIndex((x) => x.id === id);
      if (i < 0) throw new Error('Ese movimiento ya no existe');
      movs[i] = { ...cleanMov(m), id }; emit();
    },
    async deleteMov(id) { movs = movs.filter((m) => m.id !== id); emit(); },
    watchMetas(cb) { const f = () => cb(metas.map((m) => ({ ...m }))); metL.add(f); f(); return () => metL.delete(f); },
    async saveMeta(m) {
      const data = cleanMeta(m);
      if (m.id) { const i = metas.findIndex((x) => x.id === m.id); if (i >= 0) metas[i] = { ...metas[i], ...data }; }
      else metas.push({ ...data, id: 'g' + Date.now().toString(36) });
      emit();
    },
    async deleteMeta(id) { metas = metas.filter((m) => m.id !== id); emit(); },
    watchDeudas(cb) { const f = () => cb(deus.map((d) => ({ ...d }))); deuL.add(f); f(); return () => deuL.delete(f); },
    async saveDeuda(d) {
      const data = cleanDeuda(d), id = d.id || 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      const i = deus.findIndex((x) => x.id === id);
      if (i >= 0) deus[i] = { ...deus[i], ...data }; else deus.push({ ...data, id, por: 'demo@local' });
      emit();
    },
    async deleteDeuda(id) { deus = deus.filter((d) => d.id !== id); emit(); },
    watchPlan(cb) { const f = () => cb(plan ? { ...plan } : null); planL.add(f); f(); return () => planL.delete(f); },
    async savePlan(p) { plan = cleanPlan(p); emit(); },
    watchRecurrentes(cb) { const f = () => cb(recs.map((r) => ({ ...r }))); recL.add(f); f(); return () => recL.delete(f); },
    async saveRecurrente(r) {
      const data = cleanRec(r);
      if (r.id) { const i = recs.findIndex((x) => x.id === r.id); if (i >= 0) recs[i] = { ...recs[i], ...data }; }
      else recs.push({ ...data, id: 'f' + Date.now().toString(36) });
      emit();
    },
    async updateRecurrente(id, parcial) { const i = recs.findIndex((x) => x.id === id); if (i >= 0) { recs[i] = { ...recs[i], ...parcial }; emit(); } },
    async deleteRecurrente(id) { recs = recs.filter((r) => r.id !== id); emit(); },
    async generarFijo(r, fechas, hasta) {
      fechas.forEach((f) => {
        const it = itemDeFijo(r, f);
        if (it.col === 'tx') { if (!txs.some((t) => t.id === it.id)) txs.push({ ...it.data, id: it.id }); }
        else if (!movs.some((m) => m.id === it.id)) movs.push({ ...it.data, id: it.id });
      });
      const i = recs.findIndex((x) => x.id === r.id); if (i >= 0) recs[i] = { ...recs[i], hasta };
      emit();
    },
    resetDemo() {
      seed(); cies = [];
      ({ cuentas: ctas, movs, recs, metas } = seedCuentas(txs)); deus = seedDeudas();
      plan = SEED_PLAN;
      emit();
    },
  };
}

// Cuentas de ejemplo para el modo demo: saldos, fijos, ahorro con rendimiento, retiros y pagos de tarjeta.
function seedCuentas(txs) {
  const hoy = toISO(new Date());
  const ini = toISO(addDays(new Date(), -100));
  let k = 0;
  const mk = (id, nombre, tipo, titular, saldoInicial, color, extra = {}) =>
    ({ id, nombre, tipo, titular, saldoInicial, fechaInicial: ini, color, orden: ++k, ...extra });
  const cuentas = [
    mk('a1', 'BBVA nómina', 'debito', 'el', 8450, '#1d4ed8', { tasas: [] }),
    mk('a2', 'Nu', 'debito', 'ella', 5300, '#7c3aed', { tasas: [] }),
    mk('a3', 'Efectivo', 'efectivo', 'ambos', 900, '#16a34a'),
    mk('a4', 'BBVA Azul', 'credito', 'el', -5200, '#0891b2', { limite: 45000, diaCorte: 15, diaPago: 5, pagoCorte: 0 }),
    mk('a5', 'Liverpool', 'credito', 'ella', -1850, '#db2777', { limite: 18000, diaCorte: 25, diaPago: 15, pagoCorte: 0 }),
    mk('a6', 'Ahorro mutuo (Cajita Nu)', 'ahorro', 'ambos', 38000, '#d97706', { tasas: [{ desde: ini, tasa: 9.5 }] }),
    mk('a7', 'Ahorro personal Uzziel', 'ahorro', 'el', 14500, '#475569', { tasas: [] }),
    mk('a8', 'Ahorro personal Jacque', 'ahorro', 'ella', 9800, '#be185d', { tasas: [] }),
    mk('a9', 'Vales', 'debito', 'ella', 600, '#65a30d', { tasas: [] }),
  ];
  // Con qué se pagó cada gasto
  let r = 11; const rnd = () => ((r = (r * 9301 + 49297) % 233280) / 233280);
  const reparto = [['a1', 0.3], ['a4', 0.3], ['a2', 0.15], ['a5', 0.1], ['a3', 0.15]];
  txs.forEach((t) => {
    if (t.fecha < ini || /ahorro/i.test(t.categoria)) return;
    const x = rnd(); let acc = 0;
    t.cuentaId = reparto.find(([, p]) => (acc += p) >= x)?.[0] || 'a1';
    if (t.categoria === 'Súper' && x < 0.35) t.cuentaId = 'a9'; // parte del súper con vales
  });
  // Ingresos y gastos fijos (los automáticos ya registrados; los "con confirmación" dejan el más reciente pendiente)
  const rec = (id, o) => ({ id, notas: '', activo: true, inicio: ini, diaSemana: 5, diaMes: 1, categoria: '', cuentaId: '', persona: 'el', ...o });
  const recs = [
    rec('sueldo-u', { tipo: 'ingreso', nombre: 'Sueldo', monto: 3900, frecuencia: 'semanal', diaSemana: 5, cuentaId: 'a1', persona: 'el', modo: 'confirmar' }),
    rec('vales-j', { tipo: 'ingreso', nombre: 'Vales de despensa', monto: 1800, frecuencia: 'mensual', diaMes: 1, cuentaId: 'a9', persona: 'ella', modo: 'auto' }),
    rec('quincena-j', { tipo: 'ingreso', nombre: 'Quincena', monto: 5600, frecuencia: 'quincenal', cuentaId: 'a2', persona: 'ella', modo: 'auto' }),
    rec('netflix', { tipo: 'gasto', nombre: 'Netflix', monto: 299, frecuencia: 'mensual', diaMes: 8, categoria: 'Servicios', cuentaId: 'a4', modo: 'auto' }),
    rec('internet', { tipo: 'gasto', nombre: 'Internet', monto: 549, frecuencia: 'mensual', diaMes: 12, categoria: 'Servicios', cuentaId: 'a1', modo: 'auto' }),
    rec('spotify', { tipo: 'gasto', nombre: 'Spotify', monto: 129, frecuencia: 'mensual', diaMes: 20, categoria: 'Gustos', cuentaId: 'a4', modo: 'auto' }),
    rec('gym', { tipo: 'gasto', nombre: 'Gimnasio', monto: 580, frecuencia: 'mensual', diaMes: 1, categoria: 'Salud', cuentaId: 'a2', modo: 'confirmar' }),
  ];
  const movs = []; let n = 0;
  const mv = (o) => movs.push({ id: 'm' + (++n), notas: '', ...o });
  recs.forEach((rr) => {
    const fechas = ocurrencias(rr, toISO(addDays(parseISO(ini), -1)), hoy);
    const ult = fechas[fechas.length - 1];
    const dejar = rr.modo !== 'auto' && ult && diasEntre(ult, hoy) <= 7; // pendiente para que se vea
    const usar = dejar ? fechas.slice(0, -1) : fechas;
    usar.forEach((f) => { const it = itemDeFijo(rr, f); (it.col === 'tx' ? txs : movs).push({ ...it.data, id: it.id }); });
    rr.hasta = rr.modo === 'auto' ? hoy : (usar[usar.length - 1] || toISO(addDays(parseISO(ini), -1)));
  });
  for (let d = parseISO(ini); toISO(d) <= hoy; d = addDays(d, 1)) {
    const f = toISO(d), dd = d.getDate();
    if (dd === 2) {
      mv({ tipo: 'transferencia', fecha: f, monto: 5000, deId: 'a1', aId: 'a6', concepto: 'Al ahorro mutuo' });
      mv({ tipo: 'transferencia', fecha: f, monto: 3500, deId: 'a2', aId: 'a6', concepto: 'Al ahorro mutuo' });
      mv({ tipo: 'transferencia', fecha: f, monto: 2000, deId: 'a1', aId: 'a7', concepto: 'Al ahorro personal' });
      mv({ tipo: 'transferencia', fecha: f, monto: 1500, deId: 'a2', aId: 'a8', concepto: 'Al ahorro personal' });
      mv({ tipo: 'transferencia', fecha: f, monto: 800, deId: 'a2', aId: 'a3', concepto: 'Aporte a la casa' });
    }
    if (dd === 10) mv({ tipo: 'transferencia', fecha: f, monto: 1500, deId: 'a1', aId: 'a3', concepto: 'Retiro de efectivo' });
  }
  mv({ tipo: 'ingreso', fecha: toISO(addDays(new Date(), -19)), monto: 3500, cuentaId: 'a1', persona: 'el', concepto: 'Freelance' });
  mv({ tipo: 'ajuste', fecha: toISO(addDays(new Date(), -12)), monto: -180, cuentaId: 'a3', concepto: 'Ajuste de saldo', notas: 'Faltaba en la cartera' });
  // Pagos de tarjeta: cada estado de cuenta se paga 2 días antes de la fecha límite, si esa fecha ya pasó.
  const efecto = (id, hasta) => {
    let v = 0;
    txs.forEach((t) => { if (t.cuentaId === id && t.fecha >= ini && t.fecha <= hasta) v -= t.cantidad; });
    movs.forEach((m) => {
      if (m.fecha < ini || m.fecha > hasta) return;
      if (m.tipo === 'transferencia') { if (m.deId === id) v -= m.monto; if (m.aId === id) v += m.monto; }
      else if (m.cuentaId === id) v += m.monto;
    });
    return v;
  };
  cuentas.filter((c) => c.tipo === 'credito').forEach((c) => {
    const de = c.titular === 'ella' ? 'a2' : 'a1', base = new Date();
    for (let m = -4; m <= 0; m++) {
      const corte = fechaDia(base.getFullYear(), base.getMonth() + m, c.diaCorte);
      if (corte < ini || corte >= hoy) continue;
      const vence = pagoTras(c.diaPago, corte);
      if (vence >= hoy) continue; // el estado de cuenta más reciente queda pendiente
      const deuda = round2(-(c.saldoInicial + efecto(c.id, corte)));
      if (deuda > 0) mv({ tipo: 'transferencia', fecha: toISO(addDays(parseISO(vence), -2)), monto: deuda, deId: de, aId: c.id, concepto: 'Pago de tarjeta' });
    }
  });
  const enMeses = (n) => { const d = new Date(); return toISO(new Date(d.getFullYear(), d.getMonth() + n, 1)); };
  const metas = [
    { id: 'meta1', nombre: 'Fondo de emergencia', objetivo: 100000, cuentaId: 'a6', fecha: enMeses(10) },
    { id: 'meta2', nombre: 'Viaje', objetivo: 30000, cuentaId: 'a7', fecha: '' },
  ];
  return { cuentas, movs, recs, metas };
}

// Ejemplos de "entre ustedes" para el modo demo: el mes pasado y este.
function seedDeudas() {
  const h = new Date(), f = (dm, d) => toISO(new Date(h.getFullYear(), h.getMonth() + dm, d));
  return [
    { id: 'dd1', tipo: 'deuda', deudor: 'ella', monto: 450, concepto: 'Cena con amigos', fecha: f(-1, 8), parte: 'mitad', txId: '' },
    { id: 'dd2', tipo: 'deuda', deudor: 'el', monto: 320, concepto: 'Regalo para mamá', fecha: f(-1, 15), parte: 'todo', txId: '' },
    { id: 'dd3', tipo: 'deuda', deudor: 'ella', monto: 600, concepto: 'Boletos del cine y palomitas', fecha: f(-1, 22), parte: 'todo', txId: '' },
    { id: 'dd4', tipo: 'pago', deudor: 'ella', monto: 400, concepto: 'Le pasé una parte', fecha: f(-1, 28), parte: '', txId: '' },
  ];
}

// Plan de ejemplo: el de su hoja (ingreso de la pareja repartido 65/35).
const SEED_PLAN = { casa: 10000, mutuo: 9814, personal: 11776.8, gustos: 7458.64, pctEl: 65,
  ctaCasa: 'a3', ctaMutuo: 'a6', ctaPerEl: 'a7', ctaPerElla: 'a8', extraMutuo: 25, extraPersonal: 30 };
