/**
 * Esquema de datos persistidos (localStorage y backups JSON).
 *
 * Formato (schemaVersion 5):
 * {
 *   schemaVersion: 5,
 *   organization: { id, name, ... },
 *   resources: { agreements: [], laborProfiles: [], equipment: [], materials: [], locations: [],
 *                equipmentModels: [], externalServices: [] },   // v3: catálogo propio y externos
 *   services: [],   // plantillas de servicio
 *   quotes: [],     // cotizaciones (v2: billingTaxes; v3: currency, offerDate, exchangeRates,
 *                   //   y en cada línea base + snapshot; equipos: acquisition, external, mobilization)
 *   products: [],   // v5 (PLAN-2026-008): costeo de productos (receta, personal, máquinas, fijos, precio)
 *   settings: {}    // v2: defaultBillingTaxes; v3: fuelPriceBase, exchangeRates
 * }
 *
 * Este mismo formato es el que se exporta como backup y el que en el futuro
 * se importará a Supabase (ver docs/SUPABASE_PLAN.md).
 */

import { SCHEMA_VERSION } from '../config.js';
import { isPlainObject } from '../core/object.js';
import { LINE_COMPONENT_IDS } from '../domain/contract.js';

export const CURRENT_SCHEMA_VERSION = SCHEMA_VERSION;

/** Tipos de recursos de biblioteca. */
export const RESOURCE_TYPES = Object.freeze(['agreements', 'laborProfiles', 'equipment', 'materials', 'locations', 'equipmentModels', 'externalServices']);

const LIMITS = Object.freeze({
  maxItemsPerCollection: 5000,
  maxStringLength: 20000,
  maxDepth: 12,
});

/** Estado vacío (sin datos demo). */
export function createEmptyState(organization = null, settings = {}) {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    organization: organization || null,
    resources: Object.fromEntries(RESOURCE_TYPES.map((t) => [t, []])),
    services: [],
    quotes: [],
    products: [],
    settings: { ...settings },
  };
}

/** Lee la versión de esquema de un estado (0 = legado / sin versión). */
export function detectSchemaVersion(state) {
  if (!isPlainObject(state)) return null;
  const v = state.schemaVersion;
  if (v === undefined) return 0;
  return Number.isInteger(v) && v >= 0 ? v : null;
}

function checkJsonSafe(value, path, errors, depth = 0) {
  if (errors.length > 20) return;
  if (depth > LIMITS.maxDepth) {
    errors.push(`${path}: estructura demasiado profunda.`);
    return;
  }
  if (value === null || value === undefined) return; // JSON.stringify omite undefined
  const t = typeof value;
  if (t === 'string') {
    if (value.length > LIMITS.maxStringLength) errors.push(`${path}: texto demasiado largo.`);
    return;
  }
  if (t === 'boolean') return;
  if (t === 'number') {
    if (!Number.isFinite(value)) errors.push(`${path}: número inválido.`);
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > LIMITS.maxItemsPerCollection) errors.push(`${path}: demasiados elementos.`);
    value.forEach((v, i) => checkJsonSafe(v, `${path}[${i}]`, errors, depth + 1));
    return;
  }
  if (t === 'object') {
    for (const key of Object.keys(value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        errors.push(`${path}: clave no permitida "${key}".`);
        continue;
      }
      checkJsonSafe(value[key], path ? `${path}.${key}` : key, errors, depth + 1);
    }
    return;
  }
  errors.push(`${path}: tipo de dato no soportado (${t}).`);
}

function checkEntityList(list, path, errors, { requireName = null } = {}) {
  if (!Array.isArray(list)) {
    errors.push(`${path}: debe ser una lista.`);
    return;
  }
  const ids = new Set();
  list.forEach((item, i) => {
    if (!isPlainObject(item)) {
      errors.push(`${path}[${i}]: debe ser un objeto.`);
      return;
    }
    if (typeof item.id !== 'string' || item.id.trim() === '') errors.push(`${path}[${i}]: falta "id".`);
    else if (ids.has(item.id)) errors.push(`${path}[${i}]: id duplicado.`);
    else ids.add(item.id);
    if (requireName && typeof item[requireName] !== 'string') errors.push(`${path}[${i}]: falta "${requireName}".`);
  });
}

// PLAN-2026-018: contrato (modalidad + recursos) y adicionales cobrados aparte; opcionales.
// 0.25.3 (auditoría final H2): precio ofrecido al cliente (`offered`), opcional, sin subir SCHEMA_VERSION.
const QUOTE_OBJECT_FIELDS = Object.freeze(['activity', 'pricing', 'finance', 'logistics', 'rules', 'fuel', 'indirect', 'risk', 'billingTaxes', 'contract', 'offered']);
// 0.15.0: personal tercerizado (`contractedStaff`), opcional.
const QUOTE_LIST_FIELDS = Object.freeze(['labor', 'equipment', 'materials', 'otherCosts', 'exchangeRates', 'extras', 'contractedStaff']);
/** Sub-objetos de cada línea (v3): si están, deben ser objetos. */
const LINE_OBJECT_FIELDS = Object.freeze(['base', 'costsBase', 'snapshot', 'external', 'mobilization']);
const NESTED_LIST_FIELDS = Object.freeze([
  ['logistics', 'vehicles'],
  ['risk', 'items'],
  ['rules', 'volumeTiers'],
  ['billingTaxes', 'items'],
]);

function checkObjectList(value, path, errors) {
  if (value === undefined || value === null) return;
  if (!Array.isArray(value)) {
    errors.push(`${path}: debe ser una lista.`);
    return;
  }
  value.forEach((item, i) => {
    if (!isPlainObject(item)) errors.push(`${path}[${i}]: debe ser un objeto.`);
  });
}

/** Forma interna de UNA cotización (o de los valores de una plantilla). */
function checkQuoteShape(q, base, errors) {
  if (!isPlainObject(q)) return;
  QUOTE_OBJECT_FIELDS.forEach((f) => {
    if (q[f] !== undefined && q[f] !== null && !isPlainObject(q[f])) errors.push(`${base}.${f}: debe ser un objeto.`);
  });
  QUOTE_LIST_FIELDS.forEach((f) => checkObjectList(q[f], `${base}.${f}`, errors));
  NESTED_LIST_FIELDS.forEach(([parent, child]) => {
    if (isPlainObject(q[parent])) checkObjectList(q[parent][child], `${base}.${parent}.${child}`, errors);
  });
  ['labor', 'equipment', 'materials'].forEach((f) => {
    if (!Array.isArray(q[f])) return;
    q[f].forEach((line, j) => {
      if (!isPlainObject(line)) return;
      LINE_OBJECT_FIELDS.forEach((k) => {
        if (line[k] !== undefined && line[k] !== null && !isPlainObject(line[k])) errors.push(`${base}.${f}[${j}].${k}: debe ser un objeto.`);
      });
      // v7 (PLAN-2026-010): tramos de horas extra.
      if (f === 'labor') checkObjectList(line.overtime, `${base}.labor[${j}].overtime`, errors);
    });
  });
  // 0.10.0: categoría de gasto opcional de cada material y otro costo (sin subir SCHEMA_VERSION).
  ['materials', 'otherCosts'].forEach((f) => {
    if (!Array.isArray(q[f])) return;
    q[f].forEach((line, j) => {
      if (!isPlainObject(line) || line.component === undefined || line.component === null) return;
      if (typeof line.component !== 'string' || !LINE_COMPONENT_IDS.includes(line.component)) errors.push(`${base}.${f}[${j}].component: categoría desconocida.`);
    });
  });
  // v7 (PLAN-2026-010): rubros de la estructura desglosada.
  if (isPlainObject(q.indirect)) checkObjectList(q.indirect.items, `${base}.indirect.items`, errors);
  if (q.offerDate !== undefined && q.offerDate !== null && typeof q.offerDate !== 'string') errors.push(`${base}.offerDate: debe ser una fecha.`);
  // 0.25.3 (auditoría final A3): validez de la oferta en días, opcional.
  if (q.offerValidityDays !== undefined && q.offerValidityDays !== null && !(typeof q.offerValidityDays === 'number' && Number.isFinite(q.offerValidityDays) && q.offerValidityDays >= 0)) {
    errors.push(`${base}.offerValidityDays: debe ser un número de días.`);
  }
}

/** Forma interna de cada cotización y de los valores de cada plantilla. */
function checkQuoteShapes(quotes, errors, services = []) {
  if (Array.isArray(quotes)) quotes.forEach((q, i) => checkQuoteShape(q, `quotes[${i}]`, errors));
  // Una plantilla crea cotizaciones: sus valores deben tener la misma forma.
  if (Array.isArray(services)) {
    services.forEach((t, i) => {
      if (isPlainObject(t) && isPlainObject(t.defaults)) checkQuoteShape(t.defaults, `services[${i}].defaults`, errors);
    });
  }
}

/** Forma interna de cada producto (v5): listas de objetos y sub-objetos. */
const PRODUCT_LIST_FIELDS = Object.freeze(['materials', 'labor', 'equipment', 'fixedCosts', 'exchangeRates']);
const PRODUCT_OBJECT_FIELDS = Object.freeze(['pricing', 'billingTaxes', 'finance']);

function checkProductShapes(products, errors) {
  if (!Array.isArray(products)) return;
  products.forEach((p, i) => {
    if (!isPlainObject(p)) return;
    const base = `products[${i}]`;
    PRODUCT_OBJECT_FIELDS.forEach((f) => {
      if (p[f] !== undefined && p[f] !== null && !isPlainObject(p[f])) errors.push(`${base}.${f}: debe ser un objeto.`);
    });
    PRODUCT_LIST_FIELDS.forEach((f) => checkObjectList(p[f], `${base}.${f}`, errors));
    if (isPlainObject(p.billingTaxes)) checkObjectList(p.billingTaxes.items, `${base}.billingTaxes.items`, errors);
    // v10 (PLAN-2026-014): plazos de pago de la financiación del producto.
    if (isPlainObject(p.finance) && p.finance.payDays !== undefined && p.finance.payDays !== null && !isPlainObject(p.finance.payDays)) errors.push(`${base}.finance.payDays: debe ser un objeto.`);
    ['materials', 'labor', 'equipment'].forEach((f) => {
      if (!Array.isArray(p[f])) return;
      p[f].forEach((line, j) => {
        if (!isPlainObject(line)) return;
        LINE_OBJECT_FIELDS.forEach((k) => {
          if (line[k] !== undefined && line[k] !== null && !isPlainObject(line[k])) errors.push(`${base}.${f}[${j}].${k}: debe ser un objeto.`);
        });
      });
    });
  });
}

/**
 * Valida la estructura de un estado en la versión ACTUAL del esquema.
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateState(state) {
  const errors = [];
  if (!isPlainObject(state)) return { ok: false, errors: ['El contenido no es un objeto JSON válido de RATEOS.'] };
  if (state.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    errors.push(`schemaVersion esperado ${CURRENT_SCHEMA_VERSION}, recibido ${String(state.schemaVersion)}.`);
  }
  if (!isPlainObject(state.organization)) errors.push('organization: falta la organización.');
  else if (typeof state.organization.id !== 'string' || state.organization.id === '') errors.push('organization: falta "id".');
  if (!isPlainObject(state.resources)) errors.push('resources: debe ser un objeto.');
  else {
    RESOURCE_TYPES.forEach((t) => checkEntityList(state.resources[t] ?? [], `resources.${t}`, errors));
    // v11 (PLAN-2026-027): tipo opcional de cada material de Recursos.
    if (Array.isArray(state.resources.materials)) {
      state.resources.materials.forEach((m, i) => {
        if (!isPlainObject(m) || m.component === undefined || m.component === null) return;
        if (typeof m.component !== 'string' || !LINE_COMPONENT_IDS.includes(m.component)) errors.push(`resources.materials[${i}].component: tipo desconocido.`);
      });
    }
  }
  checkEntityList(state.services, 'services', errors, { requireName: 'name' });
  checkEntityList(state.quotes, 'quotes', errors, { requireName: 'name' });
  checkQuoteShapes(state.quotes, errors, state.services);
  checkEntityList(state.products ?? [], 'products', errors, { requireName: 'name' });
  checkProductShapes(state.products, errors);
  if (!isPlainObject(state.settings)) errors.push('settings: debe ser un objeto.');
  else {
    const dbt = state.settings.defaultBillingTaxes;
    if (dbt !== undefined && dbt !== null && !isPlainObject(dbt)) errors.push('settings.defaultBillingTaxes: debe ser un objeto.');
    else if (isPlainObject(dbt)) checkObjectList(dbt.items, 'settings.defaultBillingTaxes.items', errors);
    checkObjectList(state.settings.exchangeRates, 'settings.exchangeRates', errors);
    // v7 (PLAN-2026-010): política de estructura de la empresa (rubros reutilizables).
    const ip = state.settings.indirectPolicy;
    if (ip !== undefined && ip !== null && !isPlainObject(ip)) errors.push('settings.indirectPolicy: debe ser un objeto.');
    else if (isPlainObject(ip)) checkObjectList(ip.items, 'settings.indirectPolicy.items', errors);
    const fb = state.settings.fuelPriceBase;
    if (fb !== undefined && fb !== null && !isPlainObject(fb)) errors.push('settings.fuelPriceBase: debe ser un objeto.');
  }
  if (errors.length === 0) checkJsonSafe(state, '', errors);
  return { ok: errors.length === 0, errors: errors.slice(0, 20) };
}

/**
 * Completa colecciones faltantes sin borrar nada existente.
 * (Se usa después de migrar.)
 */
export function normalizeState(state) {
  const out = { ...state };
  out.resources = { ...(isPlainObject(state.resources) ? state.resources : {}) };
  RESOURCE_TYPES.forEach((t) => {
    if (!Array.isArray(out.resources[t])) out.resources[t] = [];
  });
  if (!Array.isArray(out.services)) out.services = [];
  if (!Array.isArray(out.quotes)) out.quotes = [];
  if (!Array.isArray(out.products)) out.products = [];
  if (!isPlainObject(out.settings)) out.settings = {};
  return out;
}
