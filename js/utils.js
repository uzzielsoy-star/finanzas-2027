// Utilidades sin dependencias: formato, fechas, CSV, validación.

const fmt0 = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', minimumFractionDigits: 0, maximumFractionDigits: 0 });
const fmt2 = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const money = (n) => { const v = Math.round((Number(n) || 0) * 100) / 100; return (Number.isInteger(v) ? fmt0 : fmt2).format(v); };
export const moneyShort = (n) => {
  const v = Number(n) || 0, a = Math.abs(v);
  if (a >= 1e6) return '$' + (v / 1e6).toFixed(1).replace('.0', '') + 'M';
  if (a >= 1e3) return '$' + (v / 1e3).toFixed(1).replace('.0', '') + 'k';
  return '$' + Math.round(v);
};
export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
// Regla de negocio: cualquier categoría que contenga "ahorro" es Ahorro; lo demás es Gasto.
export const isAhorro = (cat) => norm(cat).includes('ahorro');

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
export const MES_CORTO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

export function toISO(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export const todayISO = () => toISO(new Date());
export function parseISO(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
export function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
export function startOfWeek(d) { // semana de lunes a domingo
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}
export function fmtShort(iso) { const d = parseISO(iso); return `${d.getDate()} ${MES_CORTO[d.getMonth()]}`; }
export function fmtDay(iso) {
  const t = todayISO();
  if (iso === t) return 'Hoy';
  if (iso === toISO(addDays(new Date(), -1))) return 'Ayer';
  const d = parseISO(iso);
  return `${DIAS[d.getDay()]} ${d.getDate()} de ${MESES[d.getMonth()].toLowerCase()}`;
}

export function newTxId() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const a = crypto.getRandomValues(new Uint8Array(6));
  return 'TRX-' + Array.from(a, (b) => chars[b % chars.length]).join('');
}

// Acepta "1,234.50", "$1 234", "1.234,50", "12,5", números…
export function parseAmount(v) {
  if (typeof v === 'number') return v;
  let s = String(v ?? '').replace(/[^\d,.\-]/g, '');
  if (s.includes(',') && s.includes('.')) {
    s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (s.includes(',')) {
    const parts = s.split(',');
    s = parts.length > 2 || parts[parts.length - 1].length === 3 ? s.replace(/,/g, '') : s.replace(',', '.');
  }
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
}

// Fechas de Sheets: "2025-03-14", "14/03/2025", "14/3/25", "2025-03-14 10:22:00"
export function parseDateFlexible(v) {
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
  if (m) { let y = +m[3]; if (y < 100) y += 2000; return valid(y, +m[2], +m[1]); } // día/mes/año (formato MX)
  const n = Number(s);
  if (n > 30000 && n < 80000) return toISO(new Date(Math.round((n - 25569) * 86400000) + new Date().getTimezoneOffset() * 60000)); // serial de Sheets
  return null;
  function valid(y, mo, d) {
    const dt = new Date(y, mo - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d ? toISO(dt) : null;
  }
}

// Valida y limpia un movimiento. Lanza error si falta algo: nunca se guarda un registro vacío.
export function cleanTx(d) {
  const tx = {
    fecha: parseDateFlexible(d.fecha),
    categoria: String(d.categoria ?? '').trim(),
    concepto: String(d.concepto ?? '').trim(),
    cantidad: round2(parseAmount(d.cantidad)),
    notas: String(d.notas ?? '').trim(),
  };
  if (!tx.fecha) throw new Error('Fecha inválida');
  if (!tx.categoria) throw new Error('Falta la categoría');
  if (!(tx.cantidad > 0)) throw new Error('La cantidad debe ser mayor a 0');
  if (!tx.concepto) tx.concepto = tx.categoria;
  if ('persona' in d) tx.persona = d.persona === 'ella' ? 'ella' : d.persona === 'el' ? 'el' : ''; // de quién es un gusto
  if ('cuentaId' in d) tx.cuentaId = d.cuentaId ? String(d.cuentaId) : ''; // con qué se pagó (opcional)
  return tx;
}

export function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  const rows = []; let row = [], cur = '', q = false;
  const sep = (text.split('\n')[0].match(/;/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const clean = rows.filter((r) => r.some((x) => x.trim()));
  if (!clean.length) return [];
  const head = clean[0].map(norm);
  return clean.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

export function toCSV(rows, headers) {
  const cell = (v) => { const s = String(v ?? ''); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '﻿' + [headers, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}

export function download(name, content, type = 'text/csv;charset=utf-8') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

const loaded = {};
export function loadScript(src) {
  return loaded[src] ||= new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.onload = res;
    s.onerror = () => { delete loaded[src]; rej(new Error('No se pudo cargar ' + src)); };
    document.head.appendChild(s);
  });
}

// ---------------------------------------------------------------- Cuentas
export const TIPOS_CUENTA = ['debito', 'efectivo', 'credito', 'ahorro'];
const dia = (v) => { const n = Math.round(Number(v)); return n >= 1 && n <= 31 ? n : 0; };

export function cleanCuenta(c) {
  const out = {
    nombre: String(c.nombre ?? '').trim().replace(/\s+/g, ' '),
    tipo: TIPOS_CUENTA.includes(c.tipo) ? c.tipo : 'debito',
    titular: ['el', 'ella', 'ambos'].includes(c.titular) ? c.titular : 'ambos',
    saldoInicial: round2(Number(c.saldoInicial) || 0),
    fechaInicial: parseDateFlexible(c.fechaInicial) || todayISO(),
    color: /^#[0-9a-f]{6}$/i.test(c.color || '') ? c.color : '#4f46e5',
  };
  if (!out.nombre) throw new Error('La cuenta necesita nombre');
  if (out.tipo === 'credito') {
    out.limite = round2(Math.max(0, Number(c.limite) || 0));
    out.diaCorte = dia(c.diaCorte);
    out.diaPago = dia(c.diaPago);
    out.pagoCorte = round2(Math.max(0, Number(c.pagoCorte) || 0));
  }
  if (out.tipo === 'debito' || out.tipo === 'ahorro') { // rendimiento anual, con historial de cambios de tasa
    out.tasas = (Array.isArray(c.tasas) ? c.tasas : [])
      .map((h) => ({ desde: parseDateFlexible(h?.desde), tasa: round2(Math.min(100, Math.max(0, Number(h?.tasa) || 0))) }))
      .filter((h) => h.desde).sort((a, b) => a.desde.localeCompare(b.desde));
  }
  return out;
}

// Ingresos, transferencias entre cuentas y ajustes de saldo.
export function cleanMov(m) {
  const tipo = ['ingreso', 'transferencia', 'ajuste'].includes(m.tipo) ? m.tipo : null;
  if (!tipo) throw new Error('Tipo de movimiento inválido');
  const out = { tipo, fecha: parseDateFlexible(m.fecha), monto: round2(parseAmount(m.monto)),
    concepto: String(m.concepto ?? '').trim(), notas: String(m.notas ?? '').trim() };
  if (!out.fecha) throw new Error('Fecha inválida');
  if (tipo === 'ajuste') { if (!out.monto) throw new Error('El ajuste no puede ser 0'); }
  else if (!(out.monto > 0)) throw new Error('El monto debe ser mayor a 0');
  if (tipo === 'transferencia') {
    out.deId = String(m.deId || ''); out.aId = String(m.aId || '');
    if (!out.deId || !out.aId) throw new Error('Elige de qué cuenta sale y a cuál entra');
    if (out.deId === out.aId) throw new Error('Elige dos cuentas distintas');
    if (!out.concepto) out.concepto = 'Transferencia';
  } else {
    out.cuentaId = String(m.cuentaId || '');
    if (!out.cuentaId) throw new Error('Elige la cuenta');
    if (tipo === 'ingreso') { out.persona = m.persona === 'ella' ? 'ella' : 'el'; if (!out.concepto) out.concepto = 'Ingreso'; if (m.extra) out.extra = true; }
    else if (!out.concepto) out.concepto = 'Ajuste de saldo';
  }
  return out;
}

// Fechas de tarjetas: día de corte y día límite de pago (si el mes es corto, se usa su último día).
export function fechaDia(y, m, d) { const last = new Date(y, m + 1, 0).getDate(); return toISO(new Date(y, m, Math.min(d, last))); }
export function corteAntes(diaCorte, hoy) { // último corte ya ocurrido (antes de hoy)
  const t = parseISO(hoy); let f = fechaDia(t.getFullYear(), t.getMonth(), diaCorte);
  if (f >= hoy) f = fechaDia(t.getFullYear(), t.getMonth() - 1, diaCorte);
  return f;
}
export function corteDesde(diaCorte, hoy) { // próximo corte (hoy o después)
  const t = parseISO(hoy); let f = fechaDia(t.getFullYear(), t.getMonth(), diaCorte);
  if (f < hoy) f = fechaDia(t.getFullYear(), t.getMonth() + 1, diaCorte);
  return f;
}
export function pagoTras(diaPago, corte) { // fecha límite de pago del estado de cuenta de ese corte
  const c = parseISO(corte); let f = fechaDia(c.getFullYear(), c.getMonth(), diaPago);
  if (f <= corte) f = fechaDia(c.getFullYear(), c.getMonth() + 1, diaPago);
  return f;
}
export const diasEntre = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 864e5);

// ---------------------------------------------------------------- Ingresos y gastos fijos
export const FRECUENCIAS = ['semanal', 'catorcenal', 'quincenal', 'mensual'];
const isoMenos1 = (iso) => toISO(addDays(parseISO(iso), -1));

export function cleanRec(r) {
  const out = {
    tipo: r.tipo === 'ingreso' ? 'ingreso' : 'gasto',
    nombre: String(r.nombre ?? '').trim().replace(/\s+/g, ' '),
    monto: round2(parseAmount(r.monto)),
    frecuencia: FRECUENCIAS.includes(r.frecuencia) ? r.frecuencia : 'mensual',
    diaSemana: Math.min(6, Math.max(0, Math.round(Number(r.diaSemana) || 0))), // 0 = domingo
    diaMes: dia(r.diaMes) || 1,
    modo: r.modo === 'auto' ? 'auto' : 'confirmar',
    inicio: parseDateFlexible(r.inicio) || todayISO(),
    activo: r.activo !== false,
    categoria: String(r.categoria ?? '').trim(),
    cuentaId: String(r.cuentaId || ''),
    persona: r.persona === 'ella' ? 'ella' : 'el',
    notas: String(r.notas ?? '').trim(),
  };
  if (!out.nombre) throw new Error('Ponle un nombre (ej. Netflix, Sueldo)');
  if (!(out.monto > 0)) throw new Error('El monto debe ser mayor a 0');
  if (out.tipo === 'gasto' && !out.categoria) throw new Error('Elige la categoría');
  if (out.tipo === 'ingreso' && !out.cuentaId) throw new Error('Elige a qué cuenta entra');
  out.hasta = parseDateFlexible(r.hasta) || isoMenos1(out.inicio); // último día ya procesado
  return out;
}

export function esOcurrencia(r, f) {
  const d = parseISO(f), last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  switch (r.frecuencia) {
    case 'semanal': return d.getDay() === Number(r.diaSemana);
    case 'catorcenal': { const n = diasEntre(r.inicio, f); return n >= 0 && n % 14 === 0; }
    case 'quincenal': return d.getDate() === 15 || d.getDate() === last;
    default: return d.getDate() === Math.min(Number(r.diaMes) || 1, last);
  }
}
// Fechas en que toca, después de `desdeExcl` y hasta `hastaIncl` (inclusive).
export function ocurrencias(r, desdeExcl, hastaIncl, max = 400) {
  const out = [];
  let d = parseISO(desdeExcl && desdeExcl >= r.inicio ? desdeExcl : isoMenos1(r.inicio));
  for (let i = 0; i < 3000; i++) {
    d = addDays(d, 1); const f = toISO(d);
    if (f > hastaIncl) break;
    if (esOcurrencia(r, f)) { out.push(f); if (out.length >= max) break; }
  }
  return out;
}
export const proxima = (r, desdeIncl) => ocurrencias(r, isoMenos1(desdeIncl), '9999-12-31', 1)[0] || null;
export const fijoDocId = (ruleId, f) => `R${ruleId}-${f.replace(/-/g, '')}`;
// El movimiento que genera un fijo en una fecha (id fijo: aunque dos celulares lo generen, no se duplica).
export function itemDeFijo(r, f) {
  if (r.tipo === 'gasto') {
    return { col: 'tx', id: 'TRX-' + fijoDocId(r.id, f), data: { ...cleanTx({ fecha: f, categoria: r.categoria, concepto: r.nombre, cantidad: r.monto, notas: r.notas, cuentaId: r.cuentaId }), fijoId: r.id } };
  }
  return { col: 'mov', id: fijoDocId(r.id, f), data: { ...cleanMov({ tipo: 'ingreso', fecha: f, monto: r.monto, cuentaId: r.cuentaId, persona: r.persona, concepto: r.nombre, notas: r.notas }), fijoId: r.id } };
}

// ---------------------------------------------------------------- Metas de ahorro
export function cleanMeta(m) {
  const out = {
    nombre: String(m.nombre ?? '').trim().replace(/\s+/g, ' '),
    objetivo: round2(parseAmount(m.objetivo)),
    cuentaId: String(m.cuentaId || ''),
    fecha: parseDateFlexible(m.fecha) || '',
  };
  if (!out.nombre) throw new Error('Ponle nombre a la meta');
  if (!(out.objetivo > 0)) throw new Error('El objetivo debe ser mayor a 0');
  if (!out.cuentaId) throw new Error('Elige en qué cuenta se junta');
  return out;
}

// ---- Lo que se deben entre ustedes. tipo 'deuda' (alguien quedó debiendo) o 'pago' (alguien pagó lo que debía).
export function cleanDeuda(d) {
  const out = {
    tipo: d.tipo === 'pago' ? 'pago' : 'deuda',
    deudor: d.deudor === 'ella' ? 'ella' : d.deudor === 'el' ? 'el' : '',
    monto: round2(parseAmount(d.monto)),
    concepto: String(d.concepto ?? '').trim().replace(/\s+/g, ' '),
    fecha: parseDateFlexible(d.fecha) || '',
    txId: String(d.txId || ''),
    parte: d.parte === 'mitad' ? 'mitad' : d.parte === 'todo' ? 'todo' : '',
  };
  if (!out.deudor) throw new Error('Elige quién le debe a quién');
  if (!(out.monto > 0)) throw new Error('El monto debe ser mayor a 0');
  if (!out.fecha) throw new Error('Fecha inválida');
  if (!out.concepto) out.concepto = out.tipo === 'pago' ? 'Pago' : 'Préstamo';
  return out;
}

// ---- Plan de aportaciones: montos mensuales de la pareja y qué % pone cada quien.
export function cleanPlan(p = {}) {
  const n = (x) => round2(Math.max(0, parseAmount(x) || 0));
  const pc = (x, def) => { const v = Number(x); return Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v * 10) / 10)) : def; };
  const out = {
    casa: n(p.casa), mutuo: n(p.mutuo), personal: n(p.personal), gustos: n(p.gustos),
    pctEl: pc(p.pctEl, 65),
    ctaCasa: String(p.ctaCasa || ''), ctaMutuo: String(p.ctaMutuo || ''), ctaPerEl: String(p.ctaPerEl || ''), ctaPerElla: String(p.ctaPerElla || ''),
    extraMutuo: pc(p.extraMutuo, 25), extraPersonal: pc(p.extraPersonal, 30),
  };
  if (out.extraMutuo + out.extraPersonal > 100) throw new Error('Los % del ingreso extra suman más de 100');
  return out;
}
