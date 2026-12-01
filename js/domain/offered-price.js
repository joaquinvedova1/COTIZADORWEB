/**
 * Precio ofrecido al cliente (0.25.3, auditoría final H2).
 *
 * Al pasar una cotización a "Enviada" o al generar el "PDF para el cliente" se guarda un registro
 * chico de lo que se le ofreció:
 *
 *   quote.offered = { rate, unit, unitLabel, currency, at, appVersion }
 *
 * Es un DATO histórico (qué número recibió el cliente y cuándo), no un resultado calculado que se
 * tome como verdad: la cotización se sigue recalculando con computeQuote y el Resultado avisa si
 * el precio de hoy es otro. Campo opcional: las cotizaciones de antes no lo tienen (null).
 * Al duplicar una cotización NO se copia (la copia es un borrador).
 *
 * Funciones puras: la fecha (`at`) y la versión las pasa quien llama, nunca se leen acá.
 */

import { isPlainObject } from '../core/object.js';

/** Diferencia (en $) a partir de la cual el precio de hoy cuenta como "otro precio". */
export const OFFERED_TOLERANCE = 1;

const MAX_TEXT = 60;

function text(value, max = MAX_TEXT) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

function isIsoDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value));
}

/**
 * Registro del precio ofrecido, o null si no hay un precio válido o falta la fecha.
 * @param {{ rate: number, unit?: string, unitLabel?: string, currency?: string, at: string, appVersion?: string }} input
 */
export function createOfferedRecord({ rate, unit = null, unitLabel = null, currency = null, at = null, appVersion = null } = {}) {
  const r = typeof rate === 'number' ? rate : Number.NaN;
  if (!Number.isFinite(r) || r <= 0 || !isIsoDate(at)) return null;
  return {
    rate: r,
    unit: text(unit),
    unitLabel: text(unitLabel),
    currency: text(currency, 8),
    at,
    appVersion: text(appVersion, 40),
  };
}

/** Lectura defensiva de `quote.offered` (datos importados o de otra versión): null si no sirve. */
export function normalizeOffered(raw) {
  if (!isPlainObject(raw)) return null;
  return createOfferedRecord(raw);
}

/**
 * ¿El precio de hoy es otro que el ofrecido?
 * @param {object|null} offered  quote.offered
 * @param {{ rate: number|null, unit?: string|null }} today  precio que saldría hoy en el PDF del cliente
 * @returns {null | { offered: object, todayRate: number|null, diff: number|null, sameUnit: boolean, differs: boolean }}
 */
export function compareOffered(offered, { rate = null, unit = null } = {}) {
  const o = normalizeOffered(offered);
  if (!o) return null;
  const sameUnit = !o.unit || !unit || o.unit === unit;
  const todayRate = typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : null;
  const diff = todayRate === null ? null : todayRate - o.rate;
  const differs = !sameUnit || todayRate === null || Math.abs(diff) > OFFERED_TOLERANCE;
  return { offered: o, todayRate, diff, sameUnit, differs };
}
