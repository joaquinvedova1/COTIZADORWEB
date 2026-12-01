/**
 * Paso "Resultado" de la cotización — análisis económico, con revelación
 * progresiva: primero las cuatro respuestas, después el detalle.
 *
 * Contratos:
 *   renderQuoteResult(container, app, { quote, result, settings, onQuoteChange })
 *     (lo invoca el editor, js/ui/views/quote-editor.js)
 *     quote          cotización actual (copia)
 *     result         computeQuote(quote, { settings })
 *     settings       configuración de la organización
 *     onQuoteChange  (path, value) → el editor aplica el cambio, guarda y redibuja
 *   renderScenarioAnalysis(container, app, { quote, result, settings })
 *     (pantalla #/escenarios/:id) sensibilidad + escenarios + comparador.
 *   Ambas devuelven una función de limpieza (timers de los sliders, observer
 *   del gráfico y listeners de impresión).
 *
 * Jerarquía de renderQuoteResult:
 *   1. Resultado: ¿Cuánto me cuesta? ¿Cuánto tengo que cobrar? ¿Cuánto gano?
 *      (4 números grandes —una lista <dl>— con "Ver cálculo" y UNA línea de
 *      ayuda cada uno) + ¿Cuánto tengo que trabajar? (frase con los días
 *      mínimos, 1 decimal) + alertas críticas siempre visibles. Nada más:
 *      impuestos, composición, estructura, apropiación y trazas van abajo.
 *   2. Profundizá (cerrados por defecto; se dibujan al abrirlos):
 *      ¿Cómo se forma tu precio? (de cada $ 100: costo, impuestos sobre la
 *         facturación y ganancia; motor de composición)
 *      B. ¿En qué se va el costo? (costBreakdown(): 4 rubros + "Otros", % enteros,
 *         la misma agrupación que la landing y la demo; y la EECC completa, 2 decimales)
 *      Reparto de la tarifa (apropiación) y total del contrato
 *      C. Tarifa según días trabajados (matriz tarifa × utilización + gráfico; tarifas NETAS)
 *      F–H. Analizar escenarios (sensibilidad, escenarios, comparador de modelos)
 *      E. Reglas comerciales (reglas cargadas, equivalencias, descuentos, continuidad)
 *      D. Margen vs markup (tarifas por nivel de margen + escalera de precios)
 *      I. ¿Te falta cargar algo? (costos cargados / completitud)
 *      A. Ver cálculo completo (todos los indicadores de la decisión + cada traza)
 *   3. J. Acciones (imprimir, marcar como enviada al cliente; en las
 *      cotizaciones ILUSTRATIVAS la principal es "Crear mi propia cotización").
 *   Al imprimir se abren (y dibujan) todos los desplegables; después se
 *   restaura cómo estaban.
 *
 * Glosario de superficie: "Costo del mes", "Tarifa mínima", "Tarifa sugerida"
 * ("Tu tarifa" si es ofrecida o conocida), "Gastos de estructura" (rubro),
 * "plata". Los nombres de paso salen de QUOTE_STEPS (única fuente).
 *
 * Reglas: sin HTML crudo (sólo h()/s()), sin storage, todo número pasa por
 * js/core/format.js (nunca NaN / Infinity) y todo resultado importante tiene
 * "Ver cálculo" (con nombre accesible "Ver cálculo: <título>"). Esta vista no
 * calcula: presenta lo que devuelven los motores.
 *
 * Tarifas: piso y precio objetivo se muestran en la base que se escribe en la
 * cotización (DE LISTA); la neta (después de descuentos) va en "Ver cálculo"
 * y en las tablas de detalle (rotuladas "neta"). Las tarifas mínimas (piso,
 * objetivo, sugerida, necesarias) se redondean hacia arriba al mostrar.
 */

import { h, s, mount, debounce, uniqueId } from '../dom.js';
import {
  button,
  linkButton,
  badge,
  statusDot,
  card,
  kpi,
  bigStat,
  banner,
  disclosure,
  emptyState,
  progressBar,
  table,
  traceButton,
  openTraceDialog,
  toast as componentToast,
  barList,
  infoTip,
  confirmDialog,
} from '../components.js';
import { formatMoney, formatMoneyCeil, formatPercent, formatDays, formatNumber, formatDate, formatValue, formatPeriodLong, EMPTY } from '../../core/format.js';
import { isFiniteNumber } from '../../core/money.js';
import { createTrace } from '../../core/trace.js';
import { track } from '../../core/events.js';
import { logger } from '../../core/logger.js';
import { FEATURES, SENSITIVITY_RANGES, DEFAULT_SCENARIOS, DEFAULT_MARGIN_LADDER } from '../../config.js';
import { QUOTE_STEPS, QUOTE_STATUSES, PRICING_MODES, labelOf } from '../../domain/catalogs.js';
import { illustrativeInfo } from '../../domain/quote-factory.js';
import { computeQuote, monthlyFeeCap, billableQuantityAt, rateUpdateOf, priceCheckAt } from '../../engines/quote-engine.js';
import { staleRateCheck } from '../../engines/rate-update-engine.js';
import { compareOffered, createOfferedRecord } from '../../domain/offered-price.js';
import { billingUnitOf } from '../../domain/billing-units.js';
import { requiredRatesAt, evaluateAt } from '../../engines/economics-engine.js';
import { completenessTone } from '../../engines/completeness-engine.js';
import { fieldHref, stepOfPath } from '../field-links.js';
import { traceTransport } from '../../engines/transport-engine.js';
import { activationTerms, GUARD_FEE_LABEL } from '../../domain/activation-terms.js';
import { routeText, providerActivityText } from './quote-steps/transport.js';
import { staffText } from './quote-steps/labor.js';
import { normalizeRules, revenueComposition, floorWithoutOtherRevenue } from '../../engines/commercial-rules-engine.js';
import { priceLadder, priceFromMargin, priceFromMarkup, markupToMargin, traceMarginVsMarkup, isValidMarginPct, effectiveRoundingStep } from '../../engines/pricing-engine.js';
import { runSensitivity, sensitivityTable, runScenarios, compareCommercialModels, SENSITIVITY_VARIABLES } from '../../engines/scenario-engine.js';
import { priceComposition } from '../../engines/price-composition-engine.js';
import { invalidTaxesText } from '../billing-taxes-form.js';
import { economicBaseSummary, baseText } from '../economic-base-ui.js';
import { costBreakdown, costRowLabel, displayCostRows, OTHERS_KEY } from '../cost-breakdown.js';
import { blocksOf, componentsOf, INCLUDE_BLOCKS } from '../../domain/contract.js';
import { onSessionReset } from '../session-memory.js';
import { isQuantityUnit, quantityText, quantityCeilText, quantityDecimals, workDaysText, unitTextsOf, capitalizeUnitPhrase } from '../unit-text.js';
import {
  dayDecimals,
  resultDays,
  activeDaysText,
  signedDays,
  resultDaysDelta,
  cushionText,
  targetGoalHint,
  targetGoalPrefix,
  minActivityNotice,
  discountAlert,
  discountWords,
  comparatorNote,
  completenessExampleNote,
  draftBannerText,
  unreliableItems,
  unreliableText,
  breakEvenZeroText,
  timeBasisWithoutFixed,
  timeStaffHoursText,
  timeEquipmentHoursText,
  termsOfResult,
  illustrativeTitle,
  illustrativeBadgeText,
  suggestedRateTrace,
  suggestedRateName,
  floorRateName,
  floorWithoutExtrasText,
  capAllDaysNote,
  lossWindowText,
  lossWindowSegments,
  tariffRows,
  guaranteeMarginNote,
  outOfHoursMarginNote,
  outOfHoursBreakEvenNote,
  coveredByOtherRevenue,
  coveredRateText,
  rateBelowHourCostText,
  closedJobsPerMonth,
  unitAmountText,
  perBilledUnitAmount,
  perQuoteUnit,
  salaryMonthsAt,
  deductedPct,
  marginLimitText,
  shownMarginPct,
  clientConditions,
} from '../result-text.js';

/**
 * Tono del equilibrio con los días estimados: verde si se llega al break-even. Con un mínimo
 * garantizado que protege los primeros días (B-3, H-29) también se gana ANTES del break-even:
 * el tono sigue al resultado del mes estimado (lo calculó el motor).
 */
function beTone(r, D, be) {
  if (be && be.guaranteeProtects && r && r.kpis && hasValue(r.kpis.profit)) return r.kpis.profit >= -1e-6 ? 'green' : 'red';
  return D + 1e-9 >= be.days ? 'green' : 'red';
}

/**
 * Ventana de pérdida del mínimo garantizado (B-3), o null: una franja de tramos (cubre el mínimo ·
 * perdés · ganás) con tu estimación marcada; la frase completa queda en el (i).
 */
function lossWindowNote(r, D) {
  const estimateDays = hasValue(D) ? D : null;
  const text = lossWindowText(r, { estimateDays });
  const segs = lossWindowSegments(r, { estimateDays });
  if (!text || !segs) return null;
  const LABEL = { covered: 'cubre el mínimo', loss: 'perdés plata', gain: 'ganás' };
  const range = (sg) => (sg.from === null ? `Hasta ${sg.to}` : sg.to === null ? `Desde ${sg.from}` : `${sg.from} a ${sg.to}`);
  const inLoss = segs.some((sg) => sg.here && sg.kind === 'loss');
  return h('div', { class: ['qr-loss-window', inLoss ? 'is-in-loss' : null] },
    h('p', { class: 'qr-loss-title' }, h('strong', {}, 'Con el mínimo garantizado'), infoTip(text, { label: 'Ventana de pérdida' })),
    h('ol', { class: 'qr-loss-band' }, ...segs.map((sg) => h('li', { class: ['qr-loss-seg', `is-${sg.kind}`, sg.here ? 'is-here' : null] },
      h('span', { class: 'qr-loss-range' }, range(sg)),
      h('span', { class: 'qr-loss-label' }, LABEL[sg.kind]),
      sg.here ? h('span', { class: 'qr-loss-here' }, 'Tu estimación') : null))));
}

// ------------------------------------------------------------------ constantes

/** Debounce del recálculo de sensibilidad al mover un slider (ms). */
export const SENSITIVITY_DEBOUNCE_MS = 120;
/** Debounce del evento interno scenario_changed (ms). */
const TRACK_DEBOUNCE_MS = 700;
/** Debounce del redibujo del gráfico al cambiar el ancho del contenedor (ms). */
const CHART_RESIZE_DEBOUNCE_MS = 150;
/** Diferencia mínima ($) para mostrar la tarifa neta junto a la de lista. */
const LIST_NET_TOLERANCE = 0.005;

const ZERO_DELTAS = Object.freeze({
  salariesPct: 0,
  fuelPct: 0,
  materialsPct: 0,
  activityPct: 0,
  paymentTermDays: 0,
  commercialDiscountPct: 0,
});

/** Textos de ayuda de cada slider (lenguaje simple). */
const SLIDER_HINTS = Object.freeze({
  salariesPct: 'Aumento o baja de sueldos básicos y adicionales.',
  fuelPct: 'Variación del precio del combustible por litro.',
  materialsPct: 'Variación del costo de los materiales.',
  activityPct: '¿Y si el equipo trabaja y factura más o menos días en el mes?',
  paymentTermDays: 'Días adicionales (o menos) que tarda el cliente en pagar.',
  commercialDiscountPct: 'Puntos de descuento adicionales sobre la tarifa de lista.',
});

/** Nombre del evento (enum en minúsculas, ver core/events.js). */
const TRACK_VARIABLE = Object.freeze({
  salariesPct: 'salaries_pct',
  fuelPct: 'fuel_pct',
  materialsPct: 'materials_pct',
  activityPct: 'activity_pct',
  paymentTermDays: 'payment_term_days',
  commercialDiscountPct: 'commercial_discount_pct',
});

const DISCOUNT_STATUS = Object.freeze({
  green: { tone: 'green', text: 'Mantiene el margen objetivo', short: 'Mantiene el margen' },
  orange: { tone: 'orange', text: 'Debajo del margen objetivo', short: 'Bajo el objetivo' },
  red: { tone: 'red', text: 'Debajo de break-even: perdés plata', short: 'Pierde plata' },
  // Tramo SIN descuento que pierde: no es por el descuento, es la actividad mínima.
  redActivity: { tone: 'red', text: 'Debajo de break-even por la actividad mínima (no por el descuento): perdés plata', short: 'Pocos días: pierde plata' },
  unknown: { tone: 'gray', text: 'Sin datos suficientes', short: 'Sin datos' },
  // Cubre los costos, pero el margen objetivo no es válido: no hay contra qué comparar.
  no_target: { tone: 'gray', text: 'Cubre los costos (sin margen objetivo válido para comparar)', short: 'Sin objetivo' },
});

/** Estado de un tramo: el rojo de un tramo sin descuento se explica por la actividad mínima. */
function discountStatus(row) {
  if (row && row.status === 'red' && !(hasValue(row.discountPct) && row.discountPct > 0)) return DISCOUNT_STATUS.redActivity;
  return DISCOUNT_STATUS[row && row.status] || DISCOUNT_STATUS.unknown;
}

const RISK_BADGE = Object.freeze({
  low: { tone: 'green', text: 'Riesgo bajo', short: 'Bajo' },
  medium: { tone: 'orange', text: 'Riesgo medio', short: 'Medio' },
  high: { tone: 'red', text: 'Riesgo alto', short: 'Alto' },
});

const COMMERCIAL_SOURCE_TEXT = Object.freeze({
  known_rate: 'La tarifa que vas a ofrecer',
  suggested: 'Tarifa sugerida (precio objetivo redondeado hacia arriba)',
  offered: 'Tarifa ofrecida (cargada a mano)',
  override: 'Tarifa fija del escenario',
  none: 'Sin tarifa definida',
});

/** Nombres en castellano de los modelos del comparador (el motor usa su propio rótulo). */
const MODEL_LABELS = Object.freeze({
  day_rate: 'Sólo tarifa por día',
  availability_plus_day: 'Abono de disponibilidad + tarifa por día',
  guarantee_plus_day: 'Mínimo garantizado + tarifa por día',
  package_plus_excess: 'Paquete mensual + excedentes',
});

/** Componentes elegidos en "¿Qué incluye el servicio?" (null = cotización sin componentes). */
function chosenComponents(q) {
  return q && q.contract && Array.isArray(q.contract.components) ? componentsOf(q.contract) : null;
}

/** Renglones de la EECC por categoría elegida (Materiales desglosado; sin $ 0 de lo no elegido). */
function eeccRows(v) {
  const e = (v.r && v.r.eecc) || { rows: [] };
  return displayCostRows(e, chosenComponents(v.q));
}

/**
 * Estado de los sliders por cotización (sólo memoria de la pestaña; se
 * conserva al redibujar la vista, por ejemplo al marcarla como enviada).
 */
const sliderMemory = new Map();
const SLIDER_MEMORY_LIMIT = 30;

/**
 * Desplegables abiertos por cotización (sólo memoria de la pestaña): al
 * redibujar el resultado (por ejemplo al marcarlo como enviado) no se cierran.
 */
const openMemory = new Map();
const OPEN_MEMORY_LIMIT = 30;
// Memoria de pantalla de la sesión: se borra al cerrar la cuenta.
onSessionReset(() => {
  sliderMemory.clear();
  openMemory.clear();
});

/** Cantidad de rubros que se muestran por nombre en "¿En qué se va el costo?" (el resto va a "Otros"). */
const COST_TOP = 4;

/** Nombre de un rubro de la EECC para mostrar ("Estructura" → "Gastos de estructura"). */
function rubroLabel(category, label, q = null) {
  return costRowLabel(category, label, chosenComponents(q));
}

// ------------------------------------------------------------- formateo seguro

const hasValue = (v) => isFiniteNumber(v);
const money = (v) => formatMoney(v);
const pct = (v, decimals = 2) => formatPercent(v, { decimals });

/** Tarifa por unidad: "$ 4.000.000 / día". */
function rate(value, unitLabel) {
  if (!hasValue(value)) return EMPTY;
  const decimals = Math.abs(value) > 0 && Math.abs(value) < 100 ? 2 : 0;
  return `${formatMoney(value, { decimals })} / ${unitLabel}`;
}

/** Tarifa con la unidad como sufijo chico (para KPIs y tarjetas destacadas). */
function rateNode(value, unitLabel) {
  if (!hasValue(value)) return EMPTY;
  const decimals = Math.abs(value) > 0 && Math.abs(value) < 100 ? 2 : 0;
  return h('span', { class: 'qr-rate' }, formatMoney(value, { decimals }), h('span', { class: 'qr-unit' }, ` / ${unitLabel}`));
}

/**
 * Tarifa MÍNIMA (piso, objetivo, sugerida, necesarias por margen): siempre
 * redondeada hacia arriba, para que cobrar la cifra que se ve nunca deje
 * debajo del piso ni del objetivo (4.444.444,44 → $ 4.444.445).
 */
function ceilMoney(value) {
  if (!hasValue(value)) return EMPTY;
  if (Math.abs(value) > 0 && Math.abs(value) < 100) return formatMoney(Math.ceil(value * 100 - 1e-6) / 100, { decimals: 2 });
  return formatMoneyCeil(value);
}

function minRate(value, unitLabel) {
  return hasValue(value) ? `${ceilMoney(value)} / ${unitLabel}` : EMPTY;
}

function minRateNode(value, unitLabel) {
  if (!hasValue(value)) return EMPTY;
  return h('span', { class: 'qr-rate' }, ceilMoney(value), h('span', { class: 'qr-unit' }, ` / ${unitLabel}`));
}

/** Tarifa comercial: si es la sugerida (mínima), se muestra hacia arriba. */
function commercialRate(k, unitLabel) {
  return k.commercialSource === 'suggested' ? minRate(k.commercialListRate, unitLabel) : rate(k.commercialListRate, unitLabel);
}

function commercialRateNode(k, unitLabel) {
  return k.commercialSource === 'suggested' ? minRateNode(k.commercialListRate, unitLabel) : rateNode(k.commercialListRate, unitLabel);
}

/** ¿La tarifa neta difiere de la de lista (hay descuentos)? */
function listDiffers(listValue, netValue) {
  return hasValue(listValue) && hasValue(netValue) && Math.abs(listValue - netValue) > LIST_NET_TOLERANCE;
}

/** "Margen 10 % · markup 11,11 %" sólo si el margen existe (sin "—" sueltos). */
function marginHint(marginPct, markupPct) {
  if (!hasValue(marginPct)) return 'Sin facturación: no hay margen.';
  return `Margen ${pct(marginPct)}${hasValue(markupPct) ? ` · markup ${pct(markupPct)}` : ''}`;
}

function wholeDays(value) {
  return formatDays(value, { decimals: 0 });
}

// ------------------------------------------- unidad comercial (PLAN-2026-009)
// Por cantidad (m³, viaje, turno…) o por evento (llamado, trabajo, hito) la
// actividad y el equilibrio se leen en ESA unidad ("6.000 m³ para no perder");
// los días de trabajo quedan como dato secundario (son lo que consume costo).

/** ¿Se cobra por cantidad o por evento? */
function byQty(v) {
  return isQuantityUnit(v.r);
}

/** "20 días de trabajo" o "10.000 m³ (20 días de trabajo)". */
function activityAt(v, D, billable, decimals = 2) {
  if (!byQty(v)) return activeDaysText(D, decimals);
  return `${quantityText(billable, v.r)} (${workDaysText(D)})`;
}

/** La actividad estimada del mes, en la unidad comercial. */
function estimateActivity(v, decimals = 2) {
  return activityAt(v, v.k.activeDays, v.k.billableQuantity, decimals);
}

/** "6.000 m³" (equilibrio, hacia arriba) o "12 días de trabajo". */
function breakEvenText(v, be) {
  if (!byQty(v)) return activeDaysText(be.days, dayDecimals(be.days));
  return quantityCeilText(be.quantity, v.r);
}

/** "a la tarifa sugerida de $ 14.000 / m³": con qué tarifa se calcula el equilibrio (PLAN-2026-010). */
function atRateText(v) {
  return hasRate(v.k) ? `a ${theRate(v.k)} de ${commercialRate(v.k, v.unitLabel)}` : '';
}

/** " Estimás 10.000 m³: tenés un colchón de 4.000 m³ sobre el mínimo." (o, en días, cushionText). */
function cushionFor(v, be, opts = {}) {
  const D = v.k.activeDays;
  if (!byQty(v)) return cushionText(D, be.days, opts);
  const est = v.k.billableQuantity;
  const min = be.quantity;
  if (!hasValue(est) || !hasValue(min)) return '';
  const gap = est - min;
  const estimate = ` Estimás ${quantityText(est, v.r)}:`;
  if (Math.abs(gap) < 1e-6) return `${estimate} estás justo en el mínimo.`;
  return gap > 0
    ? `${estimate} tenés un colchón de ${quantityText(gap, v.r)} sobre el mínimo.`
    : `${estimate} te faltan ${quantityText(-gap, v.r)} para no perder plata.`;
}

// Días en superficie (dayDecimals, resultDays, activeDaysText, signedDays,
// cushionText…): ver ../result-text.js. 1 decimal ("6,4 días"), 2 debajo de
// 1 día; el valor exacto (2 decimales) queda en "Ver cálculo".

/** Nombre de la tarifa de la cotización: la sugerida por RATEOS o la tuya (conocida u ofrecida). */
function commercialName(k) {
  return k && k.commercialSource === 'suggested' ? 'Tarifa sugerida' : 'Tu tarifa';
}

/** "la tarifa sugerida" / "tu tarifa" (para usar dentro de una frase). */
function theRate(k) {
  return k && k.commercialSource === 'suggested' ? 'la tarifa sugerida' : 'tu tarifa';
}

/** Monto de una tarifa sin la unidad (con centavos si es chica, p. ej. $/hora). */
function rateValue(value) {
  if (!hasValue(value)) return EMPTY;
  const decimals = Math.abs(value) > 0 && Math.abs(value) < 100 ? 2 : 0;
  return formatMoney(value, { decimals });
}

/** "1 aviso" / "3 avisos". */
function noticeCount(n) {
  return `${formatNumber(n)} ${n === 1 ? 'aviso' : 'avisos'}`;
}

function clean(value) {
  return hasValue(value) && Math.abs(value) < 1e-9 ? 0 : value;
}

/** Antepone "+" a los valores positivos. */
function signed(value, formatter) {
  if (!hasValue(value)) return EMPTY;
  const v = clean(value);
  const text = formatter(v);
  return v > 0 ? `+${text}` : text;
}

const signedMoney = (v) => signed(v, (x) => formatMoney(x));
const signedPoints = (v) => signed(v, (x) => `${formatNumber(x, { decimals: 2 })} puntos`);

/** "$ 2,5 M" — sólo para ejes de gráficos. */
function compactMoney(value) {
  if (!hasValue(value)) return EMPTY;
  const a = Math.abs(value);
  if (a >= 1e9) return `$ ${formatNumber(value / 1e9, { decimals: 2 })} mil M`;
  if (a >= 1e6) return `$ ${formatNumber(value / 1e6, { decimals: 2 })} M`;
  if (a >= 1e3) return `$ ${formatNumber(value / 1e3, { decimals: 1 })} mil`;
  return formatMoney(value);
}

/** Valor de un slider: "+10 %", "-30 días", "+5 puntos". */
function sliderText(meta, value) {
  const v = hasValue(value) ? value : 0;
  const unit = meta.unit;
  const text = `${formatNumber(Math.abs(v), { decimals: 2 })} ${unit}`;
  if (v === 0) return `0 ${unit}`;
  return v > 0 ? `+${text}` : `-${text}`;
}

// ---------------------------------------------------------------- utilidades

function profitTone(k) {
  if (!hasRate(k)) return null;
  if (hasValue(k.profit) && k.profit < -1e-6) return 'red';
  if (k.belowTarget) return 'orange';
  return 'green';
}

/** Color del margen: sin margen calculable (null) no hay semáforo. */
function marginTone(k) {
  return hasValue(k.marginPct) ? profitTone(k) : null;
}

/** ¿La cotización tiene personal? (para aclarar que las horas extra no entran en una cuenta). */
function hasStaff(v) {
  return Array.isArray(v.q && v.q.labor) && v.q.labor.some((l) => l && Number(l.positions) > 0);
}

/**
 * Precio cerrado (testeo con especialistas, A-12, H-24): con un trabajo por mes, los
 * números del mes son los del trabajo y se rotulan así ("Costo del trabajo").
 */
/** "del mes" o, en precio cerrado de un trabajo, "del trabajo" (M6). */
function monthOrJob(v) {
  return closedOf(v).single ? 'del trabajo' : 'del mes';
}

function closedOf(v) {
  const closed = Boolean(v.r && v.r.contract && v.r.contract.mode === 'closed');
  const q = v.k ? v.k.billableQuantity : null;
  return { closed, single: closed && hasValue(q) && Math.abs(q - 1) < 1e-9 };
}

/** Tarifa mínima sin contar adicionales (A-7): { text, tip } o null (lo calcula el motor). */
function floorExtras(v) {
  try {
    const extrasLoadedCost = v.r.extras && Number.isFinite(v.r.extras.loadedCost) ? v.r.extras.loadedCost : 0;
    return floorWithoutExtrasText(floorWithoutOtherRevenue(v.r.ratesAtEstimate, { extrasLoadedCost }), v.unitLabel);
  } catch (error) {
    logger.warn('No se pudo calcular la tarifa mínima sin adicionales', { message: error && error.message });
    return null;
  }
}

/** Línea visible "Sin contar adicionales: $ X" con su explicación en (i). */
function floorExtrasLine(v) {
  const fx = floorExtras(v);
  // "$ 153.603 / hora" no se corta al final de una línea angosta.
  return fx ? h('span', { class: 'qr-floor-extras' }, fx.text.replace(/ \/ /g, '\u00a0/\u00a0'), '\u00a0', infoTip(fx.tip)) : null;
}

function hasRate(k) {
  return hasValue(k.commercialListRate) && k.commercialListRate > 0;
}

function sameNumber(a, b) {
  if (!hasValue(a) || !hasValue(b)) return false;
  return Math.abs(a - b) <= Math.max(1e-6, Math.abs(a) * 1e-9);
}

/**
 * Paso del editor donde se corrige un ítem de completitud. La actividad
 * estimada se carga en "El servicio" y el precio a mano en "El precio" (0.24.0).
 */
function stepForItem(item) {
  if (!item) return 'service';
  if (item.id === 'utilization') return 'service';
  if (item.id === 'rate') return 'margin';
  return QUOTE_STEPS.some((st) => st.id === item.step) ? item.step : 'service';
}

function stepHref(quote, step) {
  const id = quote && quote.id ? encodeURIComponent(String(quote.id)) : '';
  return `#/cotizaciones/${id}/${step}`;
}

/** Nombre del paso del editor: QUOTE_STEPS es la única fuente ("El servicio", "El precio"…). */
function stepLabel(step) {
  return labelOf(QUOTE_STEPS, step, 'Paso');
}

function stepLink(quote, step, text = null) {
  return h('a', { class: 'qr-step-link', href: stepHref(quote, step) }, text || `Ir a "${stepLabel(step)}"`);
}

/**
 * "Completar" de un pendiente (PLAN-2026-012): al campo exacto si el motor lo
 * sabe (`focus`); el combustible sin campo exacto no muestra botón (llevar a un
 * paso genérico confunde). El resto, al paso donde se corrige.
 */
function pendingLink(quote, item) {
  if (item && typeof item.focus === 'string' && item.focus) {
    return h('a', { class: 'qr-step-link', href: fieldHref(quote && quote.id, item.focus) }, `Ir al campo (${stepLabel(stepOfPath(item.focus))})`);
  }
  if (item && item.id === 'fuel') return null;
  return stepLink(quote, stepForItem(item));
}

/** Nombre accesible de un botón "Ver cálculo": "Ver cálculo: <título>". */
function traceName(title) {
  return title ? `Ver cálculo: ${title}` : 'Ver cálculo';
}

/** "Ver cálculo" con nombre accesible que dice QUÉ cálculo abre. */
function traceBtn(trace, opts = {}) {
  const btn = traceButton(trace, opts);
  btn.setAttribute('aria-label', traceName(trace && trace.title));
  return btn;
}

/** KPI cuyo botón "Ver cálculo" anuncia el título de la traza. */
function kpiItem(opts) {
  const node = kpi(opts);
  const btn = opts.trace ? node.querySelector('.trace-btn') : null;
  if (btn) btn.setAttribute('aria-label', traceName(opts.trace.title));
  return node;
}

/** Botón "Ver cálculo" que arma la traza recién al hacer clic (datos vivos). */
function lazyTraceButton(buildTrace, title, label = 'Ver cálculo') {
  return button(label, {
    variant: 'link',
    size: 'sm',
    icon: 'calc',
    onClick: () => {
      try {
        openTraceDialog(buildTrace());
      } catch (error) {
        logger.warn('No se pudo armar el detalle del cálculo', { message: error && error.message });
      }
    },
    attrs: { class: 'btn btn-link btn-sm trace-btn', 'aria-label': traceName(title) },
  });
}

/** "Ver cálculo" compacto (sólo ícono) con nombre accesible propio. */
function iconTraceButton(trace) {
  return button('', {
    variant: 'link',
    size: 'sm',
    icon: 'calc',
    onClick: () => openTraceDialog(trace),
    attrs: { class: 'btn btn-link btn-sm trace-btn qr-trace-icon', 'aria-label': traceName(trace && trace.title), title: 'Ver cálculo' },
  });
}

/** Traza del costo total con el nombre de superficie ("Costo del mes"); mismos números del motor. */
function costTrace(v) {
  const t = v.r.traces && v.r.traces.totalCost;
  return t ? { ...t, title: 'Costo del mes' } : null;
}

/**
 * Copia de una traza de tarifa mínima con los montos de pasos y resultado
 * redondeados hacia arriba (igual que el valor que acompaña en pantalla).
 */
function ceilTrace(trace) {
  if (!trace) return null;
  const up = (item) => (item && item.format === 'money' ? { ...item, format: 'moneyCeil' } : item);
  return {
    ...trace,
    steps: (trace.steps || []).map(up),
    result: up(trace.result),
    notes: [...(trace.notes || []), 'Las tarifas mínimas se muestran redondeadas hacia arriba al peso: cobrar la cifra que ves nunca te deja debajo.'],
  };
}

/** Encabezado abreviado con el nombre completo como title y para lectores de pantalla. */
function abbrHeader(short, full, sub = null) {
  return h('span', { class: 'qr-th', title: full },
    h('span', { 'aria-hidden': 'true' }, short),
    sub ? h('span', { class: 'qr-th-sub', 'aria-hidden': 'true' }, sub) : null,
    h('span', { class: 'sr-only' }, full));
}

function marginTag(v, m) {
  if (sameNumber(m, v.r.targetMarginPct)) return 'objetivo';
  if (sameNumber(m, v.r.customMarginPct)) return 'personalizado';
  return null;
}

function marginLabel(v, m) {
  const tag = marginTag(v, m);
  return tag ? `Margen ${pct(m)} (${tag})` : `Margen ${pct(m)}`;
}

/** Encabezado de columna compacto: "Margen 10 %" + aclaración en segunda línea. */
function marginHeader(v, m) {
  const tag = marginTag(v, m);
  const full = `Tarifa neta necesaria con margen ${pct(m)} sobre el precio${tag ? ` (${tag})` : ''}`;
  return abbrHeader(`Margen ${pct(m).replace(/\s%$/, '\u00a0%')}`, full, tag);
}

function note(text) {
  return h('p', { class: 'qr-note' }, text);
}

/**
 * Tabla ancha accesible: si su contenido no entra y se desplaza a los
 * costados, el contenedor pasa a ser una región con nombre y enfocable
 * (tabindex 0) para poder desplazarla con el teclado; si entra, no agrega
 * una parada de tabulación de más. Se reevalúa al cambiar el ancho.
 */
function scrollRegion(v, wrap, label) {
  if (!wrap || typeof wrap.setAttribute !== 'function') return wrap;
  const name = label ? `${label} (se desplaza a los costados)` : 'Tabla (se desplaza a los costados)';
  const update = (force = false) => {
    const overflow = force || wrap.scrollWidth > wrap.clientWidth + 1;
    if (overflow) {
      wrap.setAttribute('tabindex', '0');
      wrap.setAttribute('role', 'region');
      wrap.setAttribute('aria-label', name);
    } else if (wrap.hasAttribute('tabindex')) {
      wrap.removeAttribute('tabindex');
      wrap.removeAttribute('role');
      wrap.removeAttribute('aria-label');
    }
  };
  const observed = Boolean(v && typeof v.observeRegion === 'function' && v.observeRegion(wrap, () => update()));
  if (!observed) update(true);
  return wrap;
}

/** table() de components.js con el contenedor desplazable accesible. */
function regionTable(v, opts) {
  return scrollRegion(v, table(opts), opts && opts.caption);
}

// ------------------------------------------------------------------- trazas

function traceCommercial(v) {
  const { k, r } = v;
  const rules = r.ratesAtEstimate || {};
  return createTrace({
    id: 'commercial_rate',
    title: `${commercialName(k)}: de lista a neta (por ${v.unitLabel})`,
    formula: 'Tarifa neta = Tarifa de lista × (1 − descuento por tramo) × (1 − continuidad) × (1 − descuento comercial)',
    inputs: [
      { label: 'Origen de la tarifa', value: COMMERCIAL_SOURCE_TEXT[k.commercialSource] || COMMERCIAL_SOURCE_TEXT.none, format: 'text' },
      { label: 'Tarifa de lista', value: k.commercialListRate, format: 'money' },
      { label: 'Factor de descuentos con la actividad estimada', value: rules.discountFactor, format: 'number' },
      { label: 'Precio objetivo de lista', value: k.targetListRate, format: 'moneyCeil' },
      { label: 'Redondeo comercial (múltiplos de)', value: nonNegativeOrNull(v.q.pricing && v.q.pricing.roundingStep), format: 'money' },
    ],
    steps: [{ label: 'Tarifa sugerida (precio objetivo redondeado hacia arriba)', value: k.suggestedListRate, format: 'moneyCeil' }],
    result: { label: 'Tarifa neta cobrada', value: k.commercialNetRate, format: 'money' },
    notes: [
      'La tarifa de lista es la que figura en la cotización; la neta es la que realmente cobrás después de descuentos.',
      'El redondeo comercial siempre es hacia arriba: nunca baja el margen.',
      'En el detalle técnico a esta tarifa también se la llama "tarifa comercial": es el precio finalmente ofrecido.',
    ],
  });
}

function nonNegativeOrNull(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Lo que se descuenta de lo facturado en una traza (K-03): impuestos sobre la facturación (t) y
 * costo financiero del IVA (tv). `g` = t + tv es el divisor del motor (grossUpPct); `words` lo dice
 * en palabras y `inputs` son las entradas de la traza. Sin K-03, los textos de siempre.
 */
function deductionOf(x = {}) {
  const t = hasValue(x.billingTaxPct) && x.billingTaxPct > 0 ? x.billingTaxPct : 0;
  const tv = hasValue(x.vatFinancePct) && x.vatFinancePct > 0 ? x.vatFinancePct : 0;
  const g = t + tv;
  const words = tv > 0 ? (t > 0 ? 'impuestos sobre la facturación − costo financiero del IVA' : 'costo financiero del IVA') : 'impuestos sobre la facturación';
  return {
    t,
    tv,
    g,
    any: g > 0,
    words,
    inputs: [
      ...(t > 0 ? [{ label: 'Impuestos sobre la facturación', value: t, format: 'percent' }] : []),
      ...(tv > 0 ? [{ label: 'Costo financiero del IVA (puntos del precio)', value: tv, format: 'percent' }] : []),
    ],
  };
}

function traceMargin(v) {
  const { k } = v;
  const d = deductionOf(k);
  const taxed = d.any;
  return createTrace({
    id: 'margin',
    // Revisión 0.10.0 (U5): por trabajo, "del trabajo".
    title: closedOf(v).single ? 'Margen y markup del trabajo' : 'Margen y markup del mes',
    formula: taxed
      ? `Resultado = Facturación − ${d.tv > 0 ? `${d.t > 0 ? 'Impuestos sobre la facturación − ' : ''}Costo financiero del IVA` : 'Impuestos sobre la facturación'} − Costo · Margen = Resultado / Facturación · Markup = Facturación / Costo − 1 · Ganancia sobre el costo = Resultado / Costo`
      : 'Margen = Resultado / Facturación · Markup = Resultado / Costo',
    inputs: [
      { label: 'Facturación del mes (sin IVA)', value: hasRate(k) ? k.revenue : null, format: 'money' },
      ...(d.t > 0 ? [{ label: 'Impuestos sobre la facturación del mes', value: hasRate(k) ? k.billingTaxes : null, format: 'money' }] : []),
      ...(k.vatFinancePct > 0 ? [{ label: 'Costo financiero del IVA del mes', value: hasRate(k) ? k.vatFinance : null, format: 'money' }] : []),
      { label: 'Costo total del mes', value: k.totalCost, format: 'money' },
    ],
    steps: [
      { label: 'Resultado', value: hasRate(k) ? k.profit : null, format: 'money' },
      { label: 'Markup (recargo sobre el costo)', value: k.markupPct, format: 'percent' },
      ...(taxed ? [{ label: 'Ganancia sobre el costo', value: k.profitOnCostPct, format: 'percent' }] : []),
      { label: 'Margen objetivo', value: k.targetMarginPct, format: 'percent' },
    ],
    result: { label: 'Margen (sobre precio de venta, antes del impuesto a las Ganancias)', value: k.marginPct, format: 'percent' },
    notes: [
      'El margen se calcula sobre el precio de venta; el markup, sobre el costo. No son lo mismo.',
      hasValue(k.marginPct) ? null : 'Sin tarifa (o sin facturación) no hay margen ni markup de la cotización.',
    ],
  });
}

/** Días para el margen objetivo: la traza la arma el motor (con impuestos sobre la facturación). */
function traceTargetMarginDays(v) {
  return v.r.traces ? v.r.traces.targetMarginDays : null;
}

function traceContribution(v) {
  const l = v.r.linear || {};
  return createTrace({
    id: 'contribution_per_day',
    title: 'Contribución por día de trabajo',
    formula: deductionOf(l).any
      ? `Contribución por día = Ingreso por día de trabajo × (1 − ${deductionOf(l).words}) − Costo variable por día de trabajo`
      : 'Contribución por día = Ingreso por día de trabajo − Costo variable por día de trabajo',
    inputs: [
      { label: 'Tarifa neta por día de trabajo', value: l.netRatePerActiveDay, format: 'money' },
      { label: `Otros ingresos por día de trabajo (cargos ${termsOfResult(v.r).per}, movilización, km)`, value: l.otherRevenuePerActiveDay, format: 'money' },
      ...deductionOf(l).inputs,
      { label: 'Costo variable por día de trabajo', value: l.variableCostPerDay, format: 'money' },
    ],
    steps: [{ label: 'Ingreso por día de trabajo', value: l.revenuePerActiveDay, format: 'money' }],
    result: { label: 'Contribución por día de trabajo', value: l.contributionPerDay, format: 'money' },
    notes: ['Es lo que deja cada día trabajado después de pagar sus costos variables. Con esa contribución se cubren los costos fijos del mes.'],
  });
}

const SUGGESTED_TITLE = 'Tarifa sugerida';

/** "Ver cálculo" de la sugerida: la cuenta en palabras (result-text.js, traza del motor). */
function traceSuggested(v) {
  const { k, q, r } = v;
  return suggestedRateTrace(r, { roundingStep: nonNegativeOrNull(q.pricing && q.pricing.roundingStep), title: suggestedRateName(r) })
    // Sin traza del motor: lo mínimo (precio objetivo y redondeo), como antes.
    || createTrace({
      id: 'suggested_rate',
      title: SUGGESTED_TITLE,
      formula: 'Tarifa sugerida = Precio objetivo de lista redondeado hacia arriba al múltiplo elegido',
      inputs: [
        { label: 'Precio objetivo de lista', value: k.targetListRate, format: 'moneyCeil' },
        { label: 'Redondeo comercial (múltiplos de)', value: nonNegativeOrNull(q.pricing && q.pricing.roundingStep), format: 'money' },
      ],
      result: { label: SUGGESTED_TITLE, value: k.suggestedListRate, format: 'moneyCeil' },
      notes: ['Si no hay redondeo configurado, el sugerido es igual al precio objetivo.'],
    });
}

function traceSuggestedResult(v, suggested, ev) {
  const revenue = ev.revenue || {};
  const cost = ev.cost || {};
  return createTrace({
    id: 'suggested_result',
    title: 'Resultado con la tarifa sugerida',
    formula: deductionOf(ev).any
      ? `Resultado = Facturación − ${deductionOf(ev).tv > 0 ? `${deductionOf(ev).t > 0 ? 'Impuestos sobre la facturación − ' : ''}Costo financiero del IVA` : 'Impuestos sobre la facturación'} − Costo total · Margen = Resultado / Facturación`
      : 'Resultado = Facturación − Costo total · Margen = Resultado / Facturación',
    inputs: [
      { label: 'Tarifa sugerida (de lista)', value: suggested, format: 'moneyCeil' },
      { label: 'Tarifa neta (después de descuentos)', value: revenue.netRate, format: 'money' },
      { label: 'Unidades facturables', value: revenue.billableUnits, format: 'number' },
      { label: 'Otros ingresos', value: revenue.otherRevenue, format: 'money' },
      { label: 'Costo total', value: cost.total, format: 'money' },
    ],
    steps: [
      { label: 'Facturación total (sin IVA)', value: revenue.total, format: 'money' },
      ...(hasValue(ev.billingTaxPct) && ev.billingTaxPct > 0 ? [{ label: 'Impuestos sobre la facturación', value: ev.billingTaxes, format: 'money' }] : []),
      ...(hasValue(ev.vatFinance) && ev.vatFinance > 0 ? [{ label: 'Costo financiero del IVA', value: ev.vatFinance, format: 'money' }] : []),
    ],
    result: { label: 'Resultado', value: ev.profit, format: 'money' },
    notes: ['La cotización usa otra tarifa; este cálculo muestra qué pasaría con la tarifa sugerida.'],
  });
}

function traceRateForMargin(v, row) {
  const ra = v.r.ratesAtEstimate || {};
  const m = row.marginPct;
  const isFloor = m === 0;
  return createTrace({
    id: isFloor ? 'floor_rate_detail' : 'rate_for_margin',
    title: isFloor ? `Tarifa mínima (por ${v.unitLabel})` : `${sameNumber(m, v.r.targetMarginPct) ? 'Precio objetivo' : 'Tarifa'} con margen ${pct(m)} (por ${v.unitLabel})`,
    formula: deductionOf(ra).any
      ? `Tarifa neta = (Costo total / (1 − margen − ${deductionOf(ra).words}) − Otros ingresos) / Unidades facturables · Lista = neta / factor de descuentos`
      : 'Tarifa neta = (Costo total / (1 − margen) − Otros ingresos) / Unidades facturables · Lista = neta / factor de descuentos',
    inputs: [
      { label: 'Costo total del mes', value: ra.totalCost, format: 'money' },
      { label: 'Margen sobre precio', value: m, format: 'percent' },
      ...deductionOf(ra).inputs,
      { label: 'Otros ingresos (fijo por estar de guardia, equipo en espera, km)', value: ra.otherRevenue, format: 'money' },
      { label: `Unidades facturables (${v.unitLabel})`, value: ra.billableUnits, format: 'number' },
      { label: 'Factor de descuentos', value: ra.discountFactor, format: 'number' },
    ],
    steps: [
      // Valores del motor (requiredRatesAt): nunca se recalculan en la interfaz.
      { label: 'Facturación necesaria', value: row.requiredRevenue, format: 'moneyCeil' },
      { label: 'Tarifa neta', value: row.netRate, format: 'moneyCeil' },
      { label: 'Markup (recargo sobre el costo: precio = costo × (1 + markup))', value: row.markupPct, format: 'percent' },
      ...(deductionOf(ra).any ? [{ label: 'Ganancia sobre el costo (resultado / costo)', value: row.profitOnCostPct, format: 'percent' }] : []),
    ],
    result: { label: 'Tarifa de lista', value: row.listRate, format: 'moneyCeil' },
    notes: ['Las tarifas mínimas se muestran redondeadas hacia arriba al peso: cobrar la cifra que ves nunca te deja debajo.'],
  });
}

function traceEquivalents(v) {
  const { r, k } = v;
  const activity = r.activity || {};
  if (byQty(v)) {
    return createTrace({
      id: 'rate_equivalents',
      title: `Equivalencias operativas de ${theRate(k)}`,
      formula: `$ por día de trabajo = tarifa por ${r.unitInfo.singular} × ${r.unitInfo.plural} facturados por día de trabajo · $ por hora de trabajo = $ por día ÷ horas por día · $/mes = facturación del mes con la actividad estimada`,
      inputs: [
        { label: `${commercialName(k)} de lista (por ${v.unitLabel})`, value: k.commercialListRate, format: 'money' },
        { label: `${capitalizeUnitPhrase(r.unitInfo.plural)} por mes`, value: k.billableQuantity, format: 'number' },
        { label: 'Días de trabajo por mes', value: k.activeDays, format: 'days' },
        { label: 'Horas por día de trabajo', value: activity.hoursPerActiveDay, format: 'hours' },
      ],
      steps: [
        { label: '$ por día de trabajo', value: r.equivalents && r.equivalents.perDay, format: 'money' },
        { label: '$ por hora de trabajo', value: r.equivalents && r.equivalents.perHour, format: 'money' },
      ],
      result: { label: 'Facturación mensual estimada', value: r.equivalents && r.equivalents.perMonth, format: 'money' },
      notes: [`Son equivalencias OPERATIVAS para comparar: no son unidades del contrato. Cobrás por ${r.unitInfo.singular}.`],
    });
  }
  return createTrace({
    id: 'rate_equivalents',
    title: `Equivalencias de ${theRate(k)}`,
    formula: '$/hora = tarifa por día / horas por día de trabajo · $/día = tarifa por hora × horas por día (abono: abono / días de trabajo) · $/mes = facturación del mes con la actividad estimada',
    inputs: [
      { label: `${commercialName(k)} de lista (por ${v.unitLabel})`, value: k.commercialListRate, format: 'money' },
      { label: 'Horas por día de trabajo', value: activity.hoursPerActiveDay, format: 'hours' },
      { label: 'Días de trabajo por mes', value: k.activeDays, format: 'days' },
    ],
    steps: [
      { label: '$ por hora', value: r.equivalents && r.equivalents.perHour, format: 'money' },
      { label: '$ por día', value: r.equivalents && r.equivalents.perDay, format: 'money' },
    ],
    result: { label: 'Facturación mensual estimada', value: r.equivalents && r.equivalents.perMonth, format: 'money' },
    notes: ['$/hora y $/día son tarifas de lista; la facturación mensual incluye descuentos y otros ingresos.'],
  });
}

function traceCompleteness(v) {
  const c = v.r.completeness || { items: [], counts: {} };
  const counts = c.counts || {};
  const weights = { ok: 1, warning: 0.5, missing: 0 };
  let total = 0;
  let earned = 0;
  (c.items || []).forEach((i) => {
    if (!(i.status in weights)) return;
    total += i.weight;
    earned += i.weight * weights[i.status];
  });
  return createTrace({
    id: 'completeness',
    title: 'Costos cargados (completitud)',
    formula: 'Completitud = Σ peso obtenido / Σ peso aplicable × 100 (verde suma 100 % de su peso, naranja 50 %, rojo 0 %)',
    inputs: [
      { label: 'Controles en verde', value: counts.ok || 0, format: 'number' },
      { label: 'Controles en naranja', value: counts.warning || 0, format: 'number' },
      { label: 'Controles en rojo', value: counts.missing || 0, format: 'number' },
    ],
    steps: [
      { label: 'Peso obtenido', value: earned, format: 'number' },
      { label: 'Peso aplicable', value: total, format: 'number' },
    ],
    result: { label: 'Completitud', value: c.scorePct, format: 'percent' },
    notes: ['Reglas determinísticas: detectan costos o definiciones que suelen olvidarse.'],
  });
}

// ------------------------------------------------------------ A. decisión

function heroItem({ label, value, hint = null, trace = null, lazyTrace = null, lazyTitle = null, tone = null, big = false }) {
  return h('div', { class: ['qr-hero-item', tone ? `qr-tone-${tone}` : null, big ? 'qr-hero-main' : null] },
    h('div', { class: 'qr-hero-label' }, label),
    h('div', { class: 'qr-hero-value' }, value || EMPTY),
    hint ? h('div', { class: 'qr-hero-hint' }, hint) : null,
    trace ? traceBtn(trace) : lazyTrace ? lazyTraceButton(lazyTrace, lazyTitle || label) : null);
}

/**
 * Tarifas mínimas de la actividad estimada en la base que se ESCRIBE en la
 * cotización (de lista, igual que "Tarifa conocida" y "Tarifa ofrecida"),
 * con la neta (después de descuentos) como dato secundario.
 */
function minimumRates(v) {
  const { k, r } = v;
  const ra = r.ratesAtEstimate || {};
  const showList = hasValue(ra.discountFactor) && Math.abs(ra.discountFactor - 1) > 1e-9;
  const floorIsList = hasValue(k.floorListRate);
  const targetIsList = hasValue(k.targetListRate);
  return {
    showList,
    floorIsList,
    floorMain: floorIsList ? k.floorListRate : k.floorNetRate,
    floorNetDiffers: floorIsList && listDiffers(k.floorListRate, k.floorNetRate),
    targetMain: targetIsList ? k.targetListRate : k.targetNetRate,
    targetNetDiffers: targetIsList && listDiffers(k.targetListRate, k.targetNetRate),
  };
}

function floorLabel(m) {
  return m.showList && m.floorIsList ? 'Tarifa mínima de lista' : 'Tarifa mínima';
}

function targetLabel(v, m) {
  if (v.k.targetMarginInvalid) return `Precio objetivo${m.showList ? ' de lista' : ''} (margen inválido)`;
  return `Precio objetivo${m.showList ? ' de lista' : ''} (margen ${pct(v.k.targetMarginPct)})`;
}

/** Qué incluye la tarifa mínima respecto de los impuestos sobre lo que se factura. */
function floorTaxesNote(k) {
  if (k.billingTaxesInvalid) return 'No incluye impuestos sobre lo que facturás: hay un porcentaje a revisar.';
  if (!k.billingTaxesDefined) return 'No incluye impuestos sobre lo que facturás (sin definir).';
  if (hasValue(k.billingTaxPct) && k.billingTaxPct > 0) return `Incluye ${pct(k.billingTaxPct)} de impuestos sobre lo que facturás.`;
  return 'Sin impuestos sobre lo que facturás.';
}

function netHint(netValue, unitLabel) {
  return `Neta: ${minRate(netValue, unitLabel)} (después de descuentos).`;
}

/** "$ 2.033.055 / día de lista (neto $ 1.972.063 / día)". */
function floorPhrase(v) {
  const m = minimumRates(v);
  if (!hasValue(m.floorMain)) return EMPTY;
  return m.floorNetDiffers
    ? `${minRate(m.floorMain, v.unitLabel)} de lista (neto ${minRate(v.k.floorNetRate, v.unitLabel)})`
    : minRate(m.floorMain, v.unitLabel);
}

function targetPhrase(v) {
  const m = minimumRates(v);
  if (!hasValue(m.targetMain)) return EMPTY;
  return m.targetNetDiffers
    ? `${minRate(m.targetMain, v.unitLabel)} de lista (neto ${minRate(v.k.targetNetRate, v.unitLabel)})`
    : minRate(m.targetMain, v.unitLabel);
}

/** "Ver cálculo" de la tarifa mínima del resumen (de lista), con la neta explicada. */
function floorSummaryTrace(v) {
  const base = ceilTrace(v.r.traces && v.r.traces.floorRate);
  if (!base) return null;
  const mr = minimumRates(v);
  if (!mr.floorNetDiffers) return base;
  return {
    ...base,
    notes: [
      ...base.notes,
      `La tarifa mínima del resumen (${minRate(mr.floorMain, v.unitLabel)}) es de lista, antes ${discountWords(v.r)}: es la que escribís en la cotización. Neta, lo que realmente cobrás: ${minRate(v.k.floorNetRate, v.unitLabel)}.`,
    ],
  };
}

/**
 * Abono mensual: la facturación es fija y cada día de trabajo suma costo
 * variable, así que en vez de días MÍNIMOS hay días MÁXIMOS sin pérdida.
 * Se calculan con el mismo buscador del break-even sobre el resultado
 * invertido (−resultado): el primer día desde el que el resultado ya no es
 * positivo. Con margenPct > 0 se busca el máximo que conserva ese margen.
 * @returns {null | { status: 'until'|'all'|'none', days: number|null, wholeDays: number|null, available: number, marginPct: number, listRate: number }}
 */
function monthlyCap(v, listRate, marginPct = 0) {
  // El cálculo vive en el motor (monthlyFeeCap); la vista sólo lo muestra.
  try {
    return monthlyFeeCap(v.r.ctx, listRate, marginPct);
  } catch (error) {
    logger.warn('No se pudieron calcular los días máximos del abono', { message: error && error.message });
    return null;
  }
}

function capTitle(cap) {
  return cap && cap.marginPct > 0 ? `Días máximos con el margen objetivo (${pct(cap.marginPct)})` : 'Días máximos de actividad sin pérdida';
}

function traceMonthlyCap(v, cap) {
  const ctx = v.r.ctx;
  const at0 = evaluateAt(ctx, 0, cap.listRate);
  const atMax = evaluateAt(ctx, cap.available, cap.listRate);
  const withMargin = cap.marginPct > 0;
  const resultValue = cap.status === 'until' ? cap.days : cap.status === 'none' ? 0 : cap.available;
  return createTrace({
    id: withMargin ? 'max_days_target_margin' : 'max_days_without_loss',
    title: capTitle(cap),
    formula: deductionOf(ctx).any
      ? (withMargin
        ? `Días máximos = último D con Resultado(D) ≥ margen × Facturación(D) · Resultado(D) = Facturación(D) × (1 − ${deductionOf(ctx).words}) − (Costos fijos + Costo variable por día × D)`
        : `Días máximos = último D con Resultado(D) = Facturación(D) × (1 − ${deductionOf(ctx).words}) − Costo(D) ≥ 0`)
      : (withMargin
        ? 'Días máximos = último D con Resultado(D) ≥ margen × Facturación(D) · Resultado(D) = Facturación(D) − (Costos fijos + Costo variable por día × D)'
        : 'Días máximos = último D con Resultado(D) = Facturación(D) − Costo(D) ≥ 0 · con abono fijo ≈ (Facturación del mes − Costos fijos) / Costo variable por día'),
    inputs: [
      { label: 'Abono de lista', value: cap.listRate, format: 'money' },
      { label: 'Facturación del mes sin días de trabajo (abono neto e ingresos fijos)', value: at0.revenue.total, format: 'money' },
      { label: 'Costos fijos del mes', value: at0.cost.total, format: 'money' },
      { label: 'Costo variable por día de trabajo', value: ctx.model ? ctx.model.variablePerActiveDay : null, format: 'money' },
      ...(withMargin ? [{ label: 'Margen objetivo', value: cap.marginPct, format: 'percent' }] : []),
      ...deductionOf(ctx).inputs,
      { label: 'Días disponibles del mes', value: cap.available, format: 'days' },
    ],
    steps: [
      { label: 'Resultado con 0 días de trabajo', value: at0.profit, format: 'money' },
      { label: `Resultado con ${activeDaysText(cap.available, 2)}`, value: atMax.profit, format: 'money' },
    ],
    result: { label: cap.status === 'all' ? 'Días máximos (todos los disponibles)' : 'Días máximos', value: resultValue, format: 'days' },
    notes: [
      'Con abono mensual la facturación no depende de los días: cada día de trabajo suma costo variable. Por eso hay un máximo de días, no un mínimo.',
      cap.status === 'all' ? `El abono alcanza aun trabajando todos los días disponibles del mes${capAllDaysNote(hasStaff(v), { overtimeWork: Boolean(v.r.model.overtimeWork && v.r.model.overtimeWork.active) })}.` : null,
      cap.status === 'none' ? 'El abono no alcanza ni sin días de trabajo: no cubre los costos fijos del mes.' : null,
      'Se evalúa día a día (grilla de 0,1 día y bisección), igual que el break-even.',
    ],
  });
}

/** Tarjeta (hero o KPI) con los días máximos de un abono mensual. */
function capView(v, cap) {
  const D = v.k.activeDays;
  const withMargin = cap && cap.marginPct > 0;
  if (!cap) return { value: EMPTY, hint: 'Sin tarifa.', tone: null };
  if (cap.status === 'all') {
    return {
      value: `Todos (${formatDays(cap.available)})`,
      hint: withMargin ? 'Conserva el margen objetivo aun con todos los días disponibles.' : 'El abono cubre los costos aun con todos los días disponibles.',
      tone: 'green',
    };
  }
  if (cap.status === 'none') {
    return {
      value: formatDays(0),
      hint: withMargin ? 'Con este abono no se llega al margen objetivo ni sin trabajar.' : 'El abono no cubre ni los costos fijos: perdés plata aunque no se trabaje.',
      tone: 'red',
    };
  }
  const within = hasValue(D) ? D <= cap.days + 1e-9 : null;
  return {
    value: wholeDays(cap.wholeDays),
    hint: `Exacto: ${formatDays(cap.days)}. Con más días de trabajo ${withMargin ? 'el margen cae debajo del objetivo' : 'el costo variable supera al abono'}.`,
    tone: within === null ? null : within ? 'green' : 'red',
  };
}

/** ¿Algún recurso propio paga sólo una parte de su mes (horas por mes cargadas)? (0.25.1, ECO-01) */
function hasPartialMonthLines(v) {
  const q = (v && v.q) || {};
  const partial = (l) => l && l.assignment === 'shared';
  return (Array.isArray(q.labor) && q.labor.some(partial)) || (Array.isArray(q.equipment) && q.equipment.some(partial));
}

function capSentence(cap, D, subject, { staff = false, partial = false } = {}) {
  if (!cap) return '';
  if (cap.status === 'all') return `${subject} no perdés plata aun trabajando los ${formatDays(cap.available)} disponibles del mes${capAllDaysNote(staff)}.${partial ? ' Vale con las horas por mes que cargaste a cada recurso: si trabajan más horas, revisalas.' : ''}`;
  if (cap.status === 'none') return `${subject} perdés plata aunque no se trabaje: no cubre ni los costos fijos del mes.`;
  const tail = hasValue(D)
    ? D <= cap.days + 1e-9
      ? ` Estimás ${formatDays(D)}: estás dentro del máximo.`
      : ` Estimás ${formatDays(D)}: con esa actividad perdés plata.`
    : '';
  return `${subject} no perdés plata hasta ${activeDaysText(cap.wholeDays, 0)} por mes (${formatDays(cap.days)} exactos): con más días, el costo variable supera a la tarifa del mes.${tail}`;
}

function belowFloorCoveredText(v) {
  const { k, r } = v;
  let topUp = 0;
  try {
    topUp = r.ctx ? evaluateAt(r.ctx, k.activeDays, k.commercialListRate).revenue.guaranteeTopUp : 0;
  } catch {
    topUp = 0;
  }
  const who = hasValue(topUp) && topUp > 0 ? 'el mínimo garantizado cubre la diferencia' : 'los otros ingresos cubren la diferencia';
  const marginPart = k.belowTarget && hasValue(k.marginPct) ? ` (margen ${pct(k.marginPct)}, debajo del objetivo de ${pct(k.targetMarginPct)})` : '';
  return `La tarifa está debajo de la tarifa mínima (${floorPhrase(v)}), pero ${who}: con ${estimateActivity(v)} el resultado del mes es ${money(k.profit)}${marginPart}. Si la actividad baja o cambian las condiciones, podés perder plata.`;
}

/** Aviso compacto (banner) con una acción opcional a la derecha. */
function alertLine(tone, title, text, action = null) {
  const node = banner(text, tone, { title });
  node.classList.add('qr-alert');
  if (action) node.appendChild(h('div', { class: 'qr-alert-action no-print' }, action));
  return node;
}

/**
 * Alertas que hacen perder plata (o que pueden esconder costos): siempre
 * visibles arriba, nunca dentro de un desplegable.
 */
function criticalAlerts(v) {
  const { k, r } = v;
  const out = [];
  const subject = theRate(k);
  const Subject = `${subject.charAt(0).toUpperCase()}${subject.slice(1)}`;
  if (k.belowFloor) {
    out.push(alertLine('danger', `Con ${subject} perdés plata.`, `Está debajo de la tarifa mínima: con ${estimateActivity(v)} necesitás cobrar al menos ${floorPhrase(v)} para no perder.`));
  } else if (k.belowFloorRate) {
    out.push(alertLine('info', 'Tarifa por debajo de la mínima.', belowFloorCoveredText(v)));
  } else if (k.belowTarget) {
    out.push(alertLine('warning', 'Debajo del margen objetivo.', `${Subject} cubre los costos pero no llega al margen objetivo de ${pct(k.targetMarginPct)}. Margen esperado: ${pct(k.marginPct)}.`));
  }
  // Mínimo garantizado en unidades por encima de la estimación (revisión de costos de la tanda B):
  // el margen del mes no es el objetivo. Los números vienen del motor; el detalle, en el (i).
  const above = ((r.completeness && r.completeness.notices) || []).find((n) => n && n.id === 'guarantee_above_estimate');
  if (above) {
    const lead = hasValue(above.marginAtEstimatePct) && hasValue(above.listRateWithMinimum)
      ? `Con la tarifa sugerida el mes factura el mínimo y el margen da ${pct(above.marginAtEstimatePct)}, no ${pct(k.targetMarginPct)}. Si el cliente paga el mínimo, con ${formatMoney(above.listRateWithMinimum)} ya llegás al objetivo.`
      : above.message;
    const node = alertLine('info', `${above.label}.`, lead, stepLink(v.q, 'margin', 'Elegir la tarifa en "El precio"'));
    const textHolder = node.querySelector('.banner-body, div') || node;
    if (lead !== above.message) textHolder.appendChild(infoTip(above.message, { label: 'Detalle del mínimo garantizado' }));
    out.push(node);
  }
  // Margen objetivo inválido (incluido margen + impuestos ≥ 100): no hay precio objetivo.
  if (k.targetMarginInvalid) {
    out.push(alertLine('danger', 'El margen objetivo no es válido.', deductedPct(k) > 0
      ? `${marginLimitText(k, pct, { capital: true })}: no hay un precio que deje ese margen.`
      : 'Tiene que ser mayor o igual a 0 y menor a 100 %. Sin un margen válido no hay precio objetivo ni tarifa sugerida.',
    stepLink(v.q, 'margin', 'Ir a "El precio"')));
  }
  // Impuestos sobre lo que se factura (PLAN-2026-002): sin definir, la tarifa mínima no los cubre.
  if (k.billingTaxesInvalid) {
    out.push(alertLine('danger', 'Revisá los impuestos sobre lo que facturás.', `${invalidTaxesText(r.billingTaxInfo).replace(/^./, (c) => c.toUpperCase())}: por ahora no se aplican y ${closedOf(v).closed ? 'el precio mínimo' : 'la tarifa mínima'} no los incluye.`,
      stepLink(v.q, 'margin', 'Ir a "El precio"')));
  } else if (!k.billingTaxesDefined) {
    out.push(alertLine('warning', 'Faltan los impuestos sobre lo que facturás.', closedOf(v).closed
      ? 'El precio mínimo y el sugerido no incluyen Ingresos Brutos, impuesto al cheque ni sellos: si cobrás esos precios, los pagás de tu bolsillo. Cargalos o elegí no incluirlos en esta cotización.'
      : 'La tarifa mínima y la sugerida no incluyen Ingresos Brutos, impuesto al cheque ni sellos: si cobrás esas tarifas, los pagás de tu bolsillo. Cargalos o elegí no incluirlos en esta cotización.',
      stepLink(v.q, 'margin', 'Ir a "El precio"')));
  }
  // Estructura en cero (0.25.1, auditoría de lanzamiento ECO-04): es lo que más baja el precio de quien
  // acepta los valores con que nace la cotización, y sólo figuraba entre los puntos "para revisar".
  const structureRule = ((r.completeness && r.completeness.items) || []).find((it) => it && it.id === 'structure');
  if (structureRule && structureRule.status === 'warning') {
    out.push(alertLine('warning', 'Este precio no incluye gastos de estructura.',
      'No paga administración, contador, alquiler, seguros de la empresa ni tu sueldo de dueño. Si tu empresa tiene esos gastos, cargá el porcentaje; si no los tiene, dejalo así.',
      h('a', { class: 'qr-step-link', href: fieldHref(v.q && v.q.id, 'indirect.pct') }, `Ir al campo (${stepLabel(stepOfPath('indirect.pct'))})`)));
  }
  // "Puede faltar algún costo" ahora es el banner de BORRADOR arriba del resultado (PLAN-2026-010).
  // Lo que ya es una alerta arriba (margen inválido, impuestos) no se repite acá:
  // esos valores NO se reemplazan por 0 (el margen inválido deja sin precio objetivo).
  // Avisos de la unidad de cobro (PLAN-2026-009): no reemplazan valores, van aparte.
  const unitIssue = (i) => ['unit', 'unitName', 'activity.billableQuantityPerMonth', 'activity.unitsPerActiveDay'].includes(String(i.path || ''));
  const unitIssues = (Array.isArray(r.issues) ? r.issues : []).filter(unitIssue);
  if (unitIssues.length) {
    out.push(alertLine(unitIssues.some((i) => i.severity === 'error') ? 'danger' : 'warning', 'Revisá cómo cobrás.', unitIssues.map((i) => String(i.message || '')).join(' '),
      stepLink(v.q, 'service', `Ir a "${stepLabel('service')}"`)));
  }
  // Avisos de adicionales (V-09): no reemplazan ningún valor, van en su propia lista.
  const extraIssues = (Array.isArray(r.issues) ? r.issues : []).filter(isExtrasIssue);
  if (extraIssues.length) {
    out.push(h('div', { class: 'banner banner-warning qr-issues qr-alert', role: 'status' },
      h('div', {},
        h('strong', {}, 'Adicionales para revisar:'),
        h('ul', {}, ...extraIssues.slice(0, 6).map((i) => h('li', {}, String(i.message || '')))),
        stepLink(v.q, 'margin', `Ir a "${stepLabel('margin')}"`))));
  }
  const alerted = (i) => String(i.path || '').startsWith('billingTaxes') || (k.targetMarginInvalid && i.path === 'pricing.targetMarginPct') || unitIssue(i) || isExtrasIssue(i);
  const issues = (Array.isArray(r.issues) ? r.issues : []).filter((i) => !alerted(i));
  if (issues.length) {
    out.push(h('div', { class: 'banner banner-warning qr-issues qr-alert', role: 'status' },
      h('div', {},
        h('strong', {}, 'Hay datos para revisar. '),
        'Los cálculos reemplazan los valores inválidos por 0 o por un valor por defecto:',
        h('ul', {}, ...issues.slice(0, 6).map((i) => h('li', {}, String(i.message || '')))),
        issues.length > 6 ? h('span', { class: 'small' }, `y ${formatNumber(issues.length - 6)} más.`) : null)));
  }
  return out;
}

/** ¿El aviso es de un adicional o de una hora fuera de horario? (ruta `extras.*`, V-09). */
export function isExtrasIssue(issue) {
  return String((issue && issue.path) || '').split('.')[0] === 'extras';
}

/** Notas sobre los días mínimos (van con el detalle; la frase principal ya lo resume). */
function decisionNotes(v) {
  const { k, r } = v;
  const out = [];
  // Sin tarifa el texto principal ya explica qué falta: el aviso sólo aparece con tarifa.
  const be = r.breakEven || {};
  if (hasRate(k) && be.reachable === false && be.reason) {
    if (!be.notApplicable) {
      out.push(banner(be.reason, 'warning', { title: 'Días mínimos para no perder plata.' }));
    } else if (r.pricingMode !== 'known_rate') {
      // En "Ya tengo la tarifa" la frase del bloque ya lo explica.
      out.push(banner('Con una tarifa por mes no hay días mínimos: la facturación es fija y cada día de trabajo suma costo variable. Por eso importa el máximo de días que cubre la tarifa del mes.', 'info', { title: 'Tarifa del mes.' }));
    }
  }
  return out;
}

function heroKnownRate(v) {
  const { r, k, q } = v;
  const be = r.breakEven || {};
  const tm = r.targetMarginDays || {};
  const D = k.activeDays;
  const l = r.linear || {};
  const rateOk = hasRate(k);
  const isMonth = r.unit === 'month';
  const noDays = be.notApplicable ? 'No aplica' : 'No se alcanza';
  const cap = isMonth && rateOk ? monthlyCap(v, k.commercialListRate, 0) : null;
  const capTarget = isMonth && rateOk ? monthlyCap(v, k.commercialListRate, k.targetMarginPct) : null;

  let sentence;
  if (!rateOk) {
    sentence = h('p', { class: 'qr-lead' }, 'Todavía no cargaste la tarifa que vas a ofrecer. ', stepLink(q, 'margin', `Cargala en ${stepLabel('margin')}`), ' para ver los días mínimos y el resultado.');
  } else if (isMonth) {
    sentence = h('p', { class: 'qr-lead' },
      `Cotizás una tarifa del mes de ${rate(k.commercialListRate, v.unitLabel)}: la facturación no depende de los días trabajados, pero cada día de trabajo suma costo variable. `,
      capSentence(cap, D, 'Con esta tarifa del mes', { staff: hasStaff(v) && !(v.r.model.overtimeWork && v.r.model.overtimeWork.active), partial: hasPartialMonthLines(v) }));
  } else if (be.reachable && breakEvenZeroText(r)) {
    // Equilibrio en 0 (PLAN-2026-012): sin costos fijos, o los cubren los ingresos fijos.
    sentence = h('p', { class: 'qr-lead' }, breakEvenZeroText(r, { rateText: atRateText(v) }));
  } else if (be.reachable) {
    // Colchón con los valores mostrados: el break-even exacto va con 2 decimales ("Break-even exacto: 6,35 días").
    const tail = cushionFor(v, be, { beDecimals: 2 });
    const closedText = closedBreakEvenText(v, be);
    const minimum = byQty(v) ? `${quantityCeilText(be.quantity, r)} por mes (${workDaysText(be.days)})` : `${activeDaysText(be.wholeDays, 0)} por mes`;
    sentence = h('p', { class: 'qr-lead' }, closedText
      ? `Con ${theRate(k)} (${commercialRate(k, v.unitLabel)}), ${closedText}.`
      : `Con ${theRate(k)} (${commercialRate(k, v.unitLabel)}) necesitás ${byQty(v) ? 'facturar al menos' : 'al menos'} ${minimum} para no perder plata.${tail}`);
  } else {
    sentence = h('p', { class: 'qr-lead' }, `Con ${theRate(k)} (${commercialRate(k, v.unitLabel)}) no se cubren los costos dentro del mes. Revisá la tarifa o los costos.`);
  }

  const resultItem = heroItem({
    label: `Resultado esperado con ${byQty(v) ? quantityText(k.billableQuantity, r) : formatDays(D)}`,
    value: rateOk ? money(k.profit) : EMPTY,
    hint: rateOk ? marginHint(k.marginPct, k.markupPct) : 'Sin tarifa.',
    trace: r.traces && r.traces.expectedResult,
    tone: profitTone(k),
  });

  if (isMonth) {
    const c0 = capView(v, cap);
    const c1 = capView(v, capTarget);
    return h('div', { class: 'qr-decision' },
      sentence,
      h('div', { class: 'qr-hero' },
        heroItem({ label: capTitle(cap), value: c0.value, hint: c0.hint, lazyTrace: cap ? () => traceMonthlyCap(v, cap) : null, lazyTitle: capTitle(cap), tone: c0.tone, big: true }),
        heroItem({ label: capTitle(capTarget || { marginPct: k.targetMarginPct }), value: c1.value, hint: c1.hint, lazyTrace: capTarget ? () => traceMonthlyCap(v, capTarget) : null, lazyTitle: capTitle(capTarget), tone: c1.tone }),
        resultItem,
        heroItem({
          label: 'Contribución por día de trabajo',
          value: 'No aplica',
          hint: 'Con abono mensual el ingreso no depende de los días trabajados: cada día extra sólo suma costo variable.',
        })));
  }

  return h('div', { class: 'qr-decision' },
    sentence,
    rateOk ? lossWindowNote(r, D) : null,
    h('div', { class: 'qr-hero' },
      byQty(v) && !timeBasisWithoutFixed(r) ? heroItem({
        label: unitTextsOf(r).breakEvenLabel,
        value: be.reachable ? breakEvenZeroText(r, { compact: true }) || quantityCeilText(be.quantity, r) : rateOk ? noDays : EMPTY,
        hint: be.reachable ? (breakEvenZeroText(r) || `Por mes, ${atRateText(v)} (${workDaysText(be.days, { decimals: 2 })}).`) : be.reason || null,
        trace: r.traces && r.traces.breakEven,
        tone: be.reachable && hasValue(D) ? beTone(r, D, be) : rateOk && !be.notApplicable ? 'red' : null,
        big: true,
      }) : null,
      byQty(v) || timeBasisWithoutFixed(r) ? null : heroItem({
        label: 'Días mínimos para no perder plata',
        value: be.reachable ? breakEvenZeroText(r, { compact: true }) || wholeDays(be.wholeDays) : rateOk ? noDays : EMPTY,
        hint: be.reachable ? (breakEvenZeroText(r) || `Break-even exacto: ${formatDays(be.days)} por mes, ${atRateText(v)}.`) : be.reason || null,
        trace: r.traces && r.traces.breakEven,
        tone: be.reachable && hasValue(D) ? beTone(r, D, be) : rateOk && !be.notApplicable ? 'red' : null,
        big: true,
      }),
      // I5: por tiempo usado sin costos fijos el margen no depende de cuánto se trabaje: no hay días para lograrlo.
      timeBasisWithoutFixed(r) ? null : heroItem({
        label: byQty(v) ? `${capitalizeUnitPhrase(r.unitInfo.plural)} para lograr el margen objetivo (${pct(k.targetMarginPct)})` : `Días para lograr el margen objetivo (${pct(k.targetMarginPct)})`,
        value: tm.reachable ? (byQty(v) ? quantityCeilText(tm.quantity, r) : wholeDays(tm.wholeDays)) : rateOk ? noDays : EMPTY,
        hint: tm.reachable ? (byQty(v) ? `${workDaysText(tm.days, { decimals: 2 })}.` : `Exacto: ${formatDays(tm.days)}.`) : tm.reason || null,
        lazyTrace: () => traceTargetMarginDays(v),
        lazyTitle: byQty(v) ? `${capitalizeUnitPhrase(r.unitInfo.plural)} para lograr el margen objetivo (${pct(k.targetMarginPct)})` : `Días para lograr el margen objetivo (${pct(k.targetMarginPct)})`,
      }),
      resultItem,
      heroItem({
        label: byQty(v) ? `Contribución por ${r.unitInfo.singular}` : 'Contribución por día de trabajo',
        value: rateOk ? (byQty(v) ? (hasValue(l.unitsPerActiveDay) && l.unitsPerActiveDay > 0 ? rate(l.contributionPerDay / l.unitsPerActiveDay, v.unitLabel) : EMPTY) : money(l.contributionPerDay)) : EMPTY,
        hint: byQty(v)
          ? `Lo que deja cada ${r.unitInfo.singular} después de sus costos variables (por día de trabajo: ${money(l.contributionPerDay)}).`
          : 'Lo que deja cada día trabajado después de sus costos variables.',
        lazyTrace: () => traceContribution(v),
        lazyTitle: 'Contribución por día de trabajo',
        tone: rateOk && hasValue(l.contributionPerDay) && l.contributionPerDay <= 0 ? 'red' : null,
      }),
    ));
}

/**
 * Tarifas por nivel de margen con la actividad estimada (de lista y neta),
 * cada una con su "Ver cálculo".
 */
function ratesByMarginBlock(v) {
  const { r, k } = v;
  const ra = r.ratesAtEstimate || {};
  const D = k.activeDays;
  const showList = minimumRates(v).showList;
  const rows = [
    // Piso: el markup es sólo el de los impuestos (t / (1 − t)); la ganancia, 0.
    { key: 'floor', marginPct: 0, netRate: ra.floorNetRate, listRate: ra.floorListRate, requiredRevenue: ra.floorRequiredRevenue, markupPct: ra.floorMarkupPct, profitOnCostPct: 0, label: 'Tarifa mínima (no perder plata)' },
    ...(Array.isArray(ra.byMargin) ? ra.byMargin : [])
      .filter((m) => hasValue(m.marginPct) && m.marginPct > 0)
      .sort((a, b) => a.marginPct - b.marginPct)
      .map((m) => ({ key: `m${m.marginPct}`, marginPct: m.marginPct, netRate: m.netRate, listRate: m.listRate, requiredRevenue: m.requiredRevenue, markupPct: m.markupPct, profitOnCostPct: m.profitOnCostPct, label: marginLabel(v, m.marginPct) })),
  ];

  const columns = [
    { key: 'label', label: 'Nivel' },
    { key: 'marginPct', label: 'Margen sobre precio', align: 'right', render: (row) => pct(row.marginPct) },
    { key: 'markup', label: 'Markup (recargo sobre el costo)', align: 'right', render: (row) => pct(row.markupPct) },
    ...(deductionOf(k).any ? [{ key: 'profitOnCost', label: 'Ganancia sobre el costo', align: 'right', render: (row) => pct(row.profitOnCostPct) }] : []),
    ...(showList ? [{ key: 'listRate', label: `Tarifa de lista por ${v.unitLabel}`, align: 'right', render: (row) => ceilMoney(row.listRate) }] : []),
    { key: 'netRate', label: showList ? `Tarifa neta por ${v.unitLabel}` : `Tarifa por ${v.unitLabel}`, align: 'right', render: (row) => ceilMoney(row.netRate) },
    { key: 'trace', label: 'Cálculo', align: 'right', render: (row) => traceBtn(traceRateForMargin(v, row)) },
  ];
  return h('div', { class: 'qr-rates-block' },
    h('h4', { class: 'qr-subhead' }, `Tarifas por nivel de margen (con ${estimateActivity(v)} por mes)`),
    regionTable(v, { columns, rows, rowClass: (row) => (sameNumber(row.marginPct, r.targetMarginPct) ? 'row-highlight' : null), caption: 'Tarifas por nivel de margen', className: 'qr-rates-table' }),
    showList ? note(`La tarifa de lista ya contempla los descuentos que aplicarían con ${formatDays(D)} (factor ${formatNumber(ra.discountFactor, { decimals: 4 })}): es la que escribís en la cotización. Las tarifas mínimas se muestran redondeadas hacia arriba.`) : note('Las tarifas mínimas se muestran redondeadas hacia arriba al peso: cobrar la cifra que ves nunca te deja debajo.'));
}

function heroKnownActivity(v) {
  const { r, k, q } = v;
  const D = k.activeDays;
  const mr = minimumRates(v);
  const ctx = r.ctx;
  const isMonth = r.unit === 'month';

  // Resultado con el precio sugerido (si la comercial es otra, se evalúa aparte).
  // Sin costos el "sugerido" sería $ 0: no se muestra como sugerencia.
  const suggested = hasValue(k.suggestedListRate) && k.suggestedListRate > 0 ? k.suggestedListRate : null;
  let suggestedEval = null;
  if (k.commercialSource === 'suggested') {
    suggestedEval = hasRate(k) ? { profit: k.profit, marginPct: k.marginPct, markupPct: k.markupPct } : null;
  } else if (ctx && hasValue(suggested) && suggested > 0) {
    try {
      suggestedEval = evaluateAt(ctx, D, suggested);
    } catch (error) {
      logger.warn('No se pudo evaluar el precio sugerido', { message: error && error.message });
    }
  }
  const sTone = suggestedEval && hasValue(suggestedEval.profit) ? (suggestedEval.profit < -1e-6 ? 'red' : hasValue(suggestedEval.marginPct) && suggestedEval.marginPct < k.targetMarginPct - 1e-9 ? 'orange' : 'green') : null;

  let sentence;
  if (!(D > 0)) {
    sentence = h('p', { class: 'qr-lead' }, byQty(v) ? `Falta saber ${unitTextsOf(r).cuantos} ${r.unitInfo.plural} esperás facturar por mes (y cuánto hacés por día de trabajo). ` : 'Falta saber cuántos días del mes esperás que el equipo esté trabajando y facturando. ', stepLink(q, 'service', `Cargalo en ${stepLabel('service')}`), '.');
  } else if (!(k.totalCost > 0)) {
    sentence = h('p', { class: 'qr-lead' }, 'Todavía no hay costos cargados, así que no hay tarifa que calcular. ', stepLink(q, 'labor', 'Empezá por el personal'), '.');
  } else {
    const configuredStep = nonNegativeOrNull(q.pricing && q.pricing.roundingStep);
    // El paso real nunca supera el 1 % de la tarifa (pricing-engine.effectiveRoundingStep).
    const roundingStep = configuredStep && hasValue(k.targetListRate) ? effectiveRoundingStep(k.targetListRate, configuredStep) : configuredStep;
    const subject = k.commercialSource === 'suggested' ? 'Con la tarifa del mes sugerida' : 'Con la tarifa del mes cotizada';
    sentence = h('p', { class: 'qr-lead' },
      `Con ${estimateActivity(v)} por mes, cobrá al menos ${floorPhrase(v)} para no perder plata. `,
      hasValue(k.targetMarginPct) && k.targetMarginPct > 0 ? `Para ganar el ${pct(k.targetMarginPct)} sobre el precio, cobrá ${targetPhrase(v)}. ` : '',
      hasValue(suggested) ? `Tarifa sugerida${roundingStep ? ` (redondeada a múltiplos de ${money(roundingStep)})` : ''}: ${minRate(suggested, v.unitLabel)}.` : '',
      isMonth && hasRate(k) ? ` ${capSentence(monthlyCap(v, k.commercialListRate, 0), D, subject, { staff: hasStaff(v) && !(v.r.model.overtimeWork && v.r.model.overtimeWork.active), partial: hasPartialMonthLines(v) })}` : '');
  }

  const fxLine = floorExtrasLine(v);
  return h('div', { class: 'qr-decision' },
    sentence,
    h('div', { class: 'qr-hero' },
      heroItem({
        label: floorLabel(mr),
        value: minRateNode(mr.floorMain, v.unitLabel),
        hint: h('span', {}, `${mr.floorNetDiffers ? netHint(k.floorNetRate, v.unitLabel) : `Iguala el costo del ${closedOf(v).single ? 'trabajo' : 'mes'} (margen 0).`} ${floorTaxesNote(k)}`, ...(fxLine ? [h('br'), fxLine] : [])),
        trace: ceilTrace(r.traces && r.traces.floorRate),
      }),
      heroItem({
        label: targetLabel(v, mr),
        value: minRateNode(mr.targetMain, v.unitLabel),
        hint: k.targetMarginInvalid ? 'Sin precio objetivo: el margen no es válido.' : mr.targetNetDiffers ? netHint(k.targetNetRate, v.unitLabel) : `Markup equivalente: ${pct(k.targetMarkupPct)}.`,
        trace: ceilTrace(r.traces && r.traces.targetRate),
      }),
      heroItem({
        label: SUGGESTED_TITLE,
        value: minRateNode(suggested, v.unitLabel),
        hint: suggested !== null ? 'Precio objetivo redondeado hacia arriba (nunca baja el margen).' : coveredByOtherRevenue(r) ? coveredRateText(r) : byQty(v) ? `Aparece cuando haya costos y ${r.unitInfo.plural} por mes cargados.` : 'Aparece cuando haya costos y días de trabajo cargados.',
        lazyTrace: () => traceSuggested(v),
        lazyTitle: SUGGESTED_TITLE,
        big: true,
      }),
      heroItem({
        label: 'Resultado con la tarifa sugerida',
        value: suggestedEval ? money(suggestedEval.profit) : EMPTY,
        hint: suggestedEval ? marginHint(suggestedEval.marginPct, suggestedEval.markupPct) : 'Sin tarifa sugerida.',
        trace: k.commercialSource === 'suggested' && r.traces ? r.traces.expectedResult : null,
        lazyTrace: k.commercialSource !== 'suggested' && suggestedEval ? () => traceSuggestedResult(v, suggested, suggestedEval) : null,
        lazyTitle: 'Resultado con la tarifa sugerida',
        tone: sTone,
      }),
      k.commercialSource === 'offered'
        ? heroItem({
          label: 'Con la tarifa ofrecida (cargada a mano)',
          value: money(k.profit),
          hint: `${rate(k.commercialListRate, v.unitLabel)} · ${hasValue(k.marginPct) ? `margen ${pct(k.marginPct)}` : 'sin margen calculable'}`,
          trace: r.traces && r.traces.expectedResult,
          tone: profitTone(k),
        })
        : null,
    ));
}

function kpiGrid(v) {
  const { r, k } = v;
  const be = r.breakEven || {};
  const traces = r.traces || {};
  const rateOk = hasRate(k);
  const knownRate = r.pricingMode === 'known_rate';
  const isMonth = r.unit === 'month';
  const mr = minimumRates(v);
  const score = r.completeness ? r.completeness.scorePct : null;
  const items = [];

  // Precio cerrado (Joaco 2026-11-18): lo del trabajo (lo del mes ÷ trabajos por mes), como el "Total del trabajo".
  const jobsPerMonth = closedJobsPerMonth(v.r);
  items.push(jobsPerMonth !== null
    ? kpiItem({ label: 'Costo del trabajo', value: money(k.totalCost / jobsPerMonth), hint: timeBasisWithoutFixed(r) ? 'Horas de tu gente y tus equipos en el trabajo, más lo de cada día.' : Math.abs(jobsPerMonth - 1) < 1e-9 ? `Fijos ${money(k.fixedCosts)} · variables ${money(k.variableCosts)}` : `Lo del mes (${money(k.totalCost)}: fijos ${money(k.fixedCosts)} · variables ${money(k.variableCosts)}) ÷ ${formatNumber(jobsPerMonth, { decimals: 2 })} trabajos`, trace: costTrace(v) })
    // 0.20.0: por hora, día o unidad, el costo se lee primero en la unidad de cobro; el mes, en la ayuda.
    : perBilledUnitAmount(r, v.q, k.totalCost) !== null
    ? kpiItem({ label: `Costo por ${(r.unitInfo && r.unitInfo.singular) || 'unidad'}`, value: money(perBilledUnitAmount(r, v.q, k.totalCost)), hint: `Todo incluido. En el mes: ${money(k.totalCost)}.`, trace: costTrace(v) })
    : kpiItem({ label: 'Costo del mes', value: money(k.totalCost), hint: timeBasisWithoutFixed(r) ? 'Horas de tu gente y tus equipos en los días del mes, más lo de cada día.' : `Fijos ${money(k.fixedCosts)} · variables ${money(k.variableCosts)}`, trace: costTrace(v) }));

  // "Calcular la tarifa" ya muestra piso y objetivo en el bloque principal;
  // "Ya tengo la tarifa" no, así que van acá (en base de lista).
  if (knownRate) {
    const fx = floorExtras(v);
    items.push(kpiItem({
      label: floorLabel(mr),
      value: minRateNode(mr.floorMain, v.unitLabel),
      hint: `${mr.floorNetDiffers ? netHint(k.floorNetRate, v.unitLabel) : 'Para no perder plata (margen 0).'} ${floorTaxesNote(k)}${fx ? ` ${fx.text}. ${fx.tip}` : ''}`,
      trace: ceilTrace(traces.floorRate),
    }));
    items.push(kpiItem({
      label: targetLabel(v, mr),
      value: minRateNode(mr.targetMain, v.unitLabel),
      hint: k.targetMarginInvalid ? 'Sin precio objetivo: el margen no es válido.' : mr.targetNetDiffers ? netHint(k.targetNetRate, v.unitLabel) : `Markup equivalente: ${pct(k.targetMarkupPct)}.`,
      trace: ceilTrace(traces.targetRate),
    }));
  }

  // Tu tarifa: la conocida u ofrecida (la sugerida ya está arriba).
  if (knownRate || k.commercialSource === 'offered' || k.commercialSource === 'override') {
    const differs = rateOk && listDiffers(k.commercialListRate, k.commercialNetRate);
    items.push(kpiItem({
      label: commercialName(k),
      value: commercialRateNode(k, v.unitLabel),
      hint: `${COMMERCIAL_SOURCE_TEXT[k.commercialSource] || COMMERCIAL_SOURCE_TEXT.none}${differs ? `. Neta: ${rate(k.commercialNetRate, v.unitLabel)}` : ''}`,
      trace: traceCommercial(v),
      emphasis: true,
    }));
  }

  // En "Ya tengo la tarifa" el resultado y los días ya están en el bloque principal.
  if (!knownRate) {
    items.push(kpiItem({ label: 'Resultado esperado', value: rateOk ? money(k.profit) : EMPTY, hint: rateOk ? `Facturación ${money(k.revenue)}` : 'Sin tarifa', tone: profitTone(k), trace: traces.expectedResult }));
  }

  const marginOk = rateOk && hasValue(k.marginPct);
  items.push(kpiItem({
    label: 'Margen',
    value: marginOk ? pct(k.marginPct) : EMPTY,
    hint: marginOk ? `Markup equivalente: ${pct(k.markupPct)} (sobre costo)` : rateOk ? 'Sin facturación: no hay margen' : 'Sin tarifa',
    tone: marginTone(k),
    trace: traceMargin(v),
  }));

  if (!knownRate) {
    if (isMonth) {
      const cap = rateOk ? monthlyCap(v, k.commercialListRate, 0) : null;
      const view = capView(v, cap);
      items.push(kpiItem({
        label: capTitle(cap),
        value: view.value,
        hint: cap ? view.hint : 'Con abono mensual no hay días mínimos: más días suman costo.',
        tone: view.tone,
        trace: cap ? traceMonthlyCap(v, cap) : null,
      }));
    } else if (!timeBasisWithoutFixed(r)) {
      // Por tiempo usado sin costos fijos no hay break-even que mostrar (2026-11-18).
      let beValue = EMPTY;
      if (be.reachable) beValue = breakEvenZeroText(r, { compact: true }) || (closedBreakEvenText(v, be) ? quantityText(be.wholeQuantity, r) : byQty(v) ? quantityCeilText(be.quantity, r) : formatDays(be.days));
      else if (be.notApplicable) beValue = 'No aplica';
      else if (rateOk) beValue = 'No se alcanza';
      const beHint = byQty(v)
        ? (be.reachable ? `${unitTextsOf(r).breakEvenLabel} ${atRateText(v)} (${workDaysText(be.days)})` : unitTextsOf(r).breakEvenLabel)
        : be.reachable ? `Días mínimos para no perder plata ${atRateText(v)} (${wholeDays(be.wholeDays)} enteros)` : 'Días mínimos para no perder plata';
      items.push(kpiItem({
        label: 'Break-even',
        value: beValue,
        hint: beHint,
        tone: be.reachable && hasValue(k.activeDays) ? beTone(r, k.activeDays, be) : null,
        trace: traces.breakEven,
      }));
    }
  }

  items.push(kpiItem({ label: 'Costos cargados', value: pct(score, 0), hint: 'Completitud: lo que suele olvidarse', tone: completenessTone(score), trace: traceCompleteness(v) }));

  return h('div', { class: 'kpi-grid qr-kpis', style: { '--qr-kpi-cols': String(items.length) } }, ...items);
}

function equivalentsBlock(v) {
  const e = v.r.equivalents || {};
  if (!hasRate(v.k)) return null;
  const item = (label, value) => h('div', { class: 'qr-equiv-item' }, h('span', { class: 'qr-equiv-label' }, label), h('strong', { class: 'qr-equiv-value' }, money(value)));
  return h('div', { class: 'qr-equiv' },
    h('div', { class: 'qr-equiv-title' }, byQty(v) ? `Equivalencias operativas de ${theRate(v.k)} (no son unidades del contrato)` : `Equivalencias de ${theRate(v.k)}`),
    h('div', { class: 'qr-equiv-items' },
      item(byQty(v) ? '$ por hora de trabajo' : '$ por hora', e.perHour),
      item(byQty(v) ? '$ por día de trabajo' : '$ por día', e.perDay),
      item('Facturación del mes', e.perMonth)),
    lazyTraceButton(() => traceEquivalents(v), byQty(v) ? `Equivalencias operativas de ${theRate(v.k)}` : `Equivalencias de ${theRate(v.k)}`));
}

/** Insignia ILUSTRATIVO: la cotización entera o algunos de sus valores son de demostración. */
function illustrativeBadge(v) {
  const title = illustrativeTitle(v.ill);
  if (!title) return null;
  // Dice QUÉ es de ejemplo; "ILUSTRATIVO" a secas sólo si toda la cotización es demo (tanda novato).
  return badge(illustrativeBadgeText(v.ill) || 'ILUSTRATIVO', 'orange', { title });
}

/**
 * Todos los indicadores de la decisión (según la modalidad): días mínimos y
 * para el margen objetivo, resultado, contribución por día de trabajo, precio
 * objetivo, precio comercial, break-even, completitud…
 */
function renderResultDetail(v) {
  const { r } = v;
  const mode = r.pricingMode === 'known_rate' ? 'known_rate' : 'known_activity';
  return card(
    {
      title: mode === 'known_rate' ? '¿Me conviene esta tarifa? Todos los indicadores' : '¿Cuánto tengo que cobrar? Todos los indicadores',
      subtitle: mode === 'known_rate' && timeBasisWithoutFixed(r)
        ? `"${labelOf(PRICING_MODES, 'known_rate', 'Ya tengo la tarifa')}": si tu tarifa cubre los costos y deja el margen que buscás.`
        : mode === 'known_rate'
        ? (r.unit === 'month'
          ? `"${labelOf(PRICING_MODES, 'known_rate', 'Ya tengo la tarifa')}": cuántos días podés trabajar con este abono sin perder.`
          : byQty(v)
            ? `"${labelOf(PRICING_MODES, 'known_rate', 'Ya tengo la tarifa')}": ${unitTextsOf(r).cuantos} ${r.unitInfo.plural} tenés que facturar para no perder y para ganar.`
            : `"${labelOf(PRICING_MODES, 'known_rate', 'Ya tengo la tarifa')}": cuántos días tenés que trabajar para no perder y para ganar.`)
        : byQty(v)
          ? `"${labelOf(PRICING_MODES, 'known_activity', 'Calcular la tarifa')}": qué tarifa por ${r.unitInfo.singular} necesitás con ${unitTextsOf(r).los} ${r.unitInfo.plural} que estimás facturar.`
          : `"${labelOf(PRICING_MODES, 'known_activity', 'Calcular la tarifa')}": qué tarifa necesitás con los días que estimás trabajar.`,
      className: 'qr-card qr-card-decision',
      id: v.ids.decision,
    },
    ...decisionNotes(v),
    // 0.24.0 (W-01): las cinco tarjetas que antes iban en el resumen.
    h('dl', { class: 'qr-stats qr-stats-all' }, priceStat(v), costStat(v), profitStat(v), marginStat(v), floorStat(v)),
    mode === 'known_rate' ? heroKnownRate(v) : heroKnownActivity(v),
    kpiGrid(v),
  );
}

// ------------------------------------------------ 1. resumen: las 4 preguntas

/** Pista de una línea (texto o nodo) debajo de un número grande. */
function statHint(...lines) {
  const items = lines.filter((x) => x instanceof Node || (typeof x === 'string' && x));
  if (!items.length) return null;
  // "15,79 %" y "$ 4.000 / día" no se cortan al final de una línea angosta.
  const keep = (t) => (typeof t === 'string' ? t.replace(/ %/g, ' %').replace(/ \/ /g, ' / ') : t);
  return h('span', { class: 'qr-stat-lines' }, ...items.map((t) => h('span', { class: 'qr-stat-line' }, keep(t))));
}

/**
 * Uno de los cuatro números del resumen como par término / descripción de
 * una lista <dl> (los lectores de pantalla anuncian "Tarifa mínima: $ …").
 * Mismas clases que bigStat() de components.js, para el mismo aspecto.
 */
function statItem({ label, value, unit = null, hint = null, trace = null, tone = null, className = '', bare = false }) {
  // bare (0.24.0): un renglón de detalle con el mismo armado, pero sin el tamaño de cifra grande.
  return h('div', { class: [bare ? null : 'big-stat', bare ? null : 'big-stat-md', tone ? `big-stat-${tone}` : null, className] },
    h('dt', { class: 'big-stat-label' }, label),
    h('dd', { class: 'big-stat-value' }, h('span', { class: 'big-stat-number' }, value ?? EMPTY), unit ? h('span', { class: 'big-stat-unit' }, unit) : null),
    hint ? h('dd', { class: 'big-stat-hint' }, hint) : null,
    trace ? h('dd', { class: 'qr-stat-trace' }, traceBtn(trace)) : null);
}

/** Singular de la unidad de cobro ("válvula"). */
function unitNoun(v) {
  return (v.r.unitInfo && v.r.unitInfo.singular) || 'unidad';
}

/** ¿Cuánto me cuesta? */
function costStat(v) {
  const { k } = v;
  const D = k.activeDays;
  const single = closedOf(v).single;
  // 0.20.0: por hora, día o unidad, el costo se lee en la unidad de cobro; el mes, debajo.
  const perUnit = single ? null : perBilledUnitAmount(v.r, v.q, k.totalCost);
  return statItem({
    // UX 2026-11: "Te cuesta" + "$ X en el trabajo" (sin repetir "trabajo" ni "/ trabajo" suelto).
    label: single || perUnit !== null ? 'Te cuesta' : 'Te cuesta (costo del mes)',
    value: money(perUnit !== null ? perUnit : k.totalCost),
    unit: hasValue(k.totalCost) ? (single ? 'en el trabajo' : perUnit !== null ? `/ ${unitNoun(v)}` : '/ mes') : null,
    hint: statHint(hasValue(D) && D > 0
      ? `${perUnit !== null ? `${money(k.totalCost)} en el mes. ` : ''}Con ${estimateActivity(v)}.`
      : byQty(v) ? `Falta estimar ${unitTextsOf(v.r).los} ${v.r.unitInfo.plural} por mes.` : 'Falta estimar los días de trabajo.'),
    trace: costTrace(v),
    className: 'qr-stat qr-stat-cost',
  });
}

/** ¿Cuánto tengo que cobrar? (mínimo). La neta y el redondeo van en "Ver cálculo". */
function floorStat(v, { row = false } = {}) {
  const { k } = v;
  const mr = minimumRates(v);
  const costOk = hasValue(k.totalCost) && k.totalCost > 0;
  // V-28: si la guardia y los adicionales ya cubren todo, el piso va como la sugerida ("—"), no "$ 0" (revisión UX).
  const covered = costOk && coveredByOtherRevenue(v.r);
  const value = costOk && !covered ? mr.floorMain : null;
  let hint;
  if (covered) hint = statHint(coveredRateText(v.r));
  else if (!costOk) hint = statHint('Precio mínimo para no perder plata: aparece cuando haya costos cargados.');
  else if (!hasValue(value)) hint = statHint(byQty(v) ? `Falta estimar ${unitTextsOf(v.r).los} ${v.r.unitInfo.plural} del mes.` : 'Falta estimar los días de trabajo del mes.');
  else hint = statHint(`${mr.floorNetDiffers ? 'De lista. ' : ''}${floorTaxesNote(k)}`, floorExtrasLine(v));
  return statItem({
    // 0.24.0 (W-01): en el resumen, un renglón de detalle debajo del precio.
    label: row ? '¿Hasta cuánto puedo bajar?' : floorRateName(v.r),
    bare: row,
    value: ceilMoney(value),
    unit: hasValue(value) ? `/ ${v.unitLabel}` : null,
    hint: row && hint ? h('span', { class: 'qr-stat-lines' }, h('span', { class: 'qr-stat-line' }, `${floorRateName(v.r)}.`), hint) : hint,
    // Sin impuestos sobre la facturación definidos, la "piso" no es piso: se marca.
    tone: hasValue(value) && (!k.billingTaxesDefined || k.billingTaxesInvalid) ? 'orange' : null,
    trace: costOk ? floorSummaryTrace(v) : null,
    className: 'qr-stat qr-stat-floor qr-stat-wide',
  });
}

/** ¿Cuánto tengo que cobrar? (para ganar) — o la tarifa que ya cotizás. */
function priceStat(v, { hero = false } = {}) {
  const { k, r, q } = v;
  // 0.24.0 (W-01): la cifra grande del resumen se llama "Precio sugerido" o "Tu precio"; en
  // "Todos los indicadores" quedan los nombres de siempre (tarifa sugerida ≠ tarifa mínima).
  const suggestedName = hero ? 'Precio sugerido' : suggestedRateName(r);
  const ownName = hero ? 'Tu precio' : null;
  const heroClass = hero ? 'qr-stat qr-stat-price qr-stat-hero' : 'qr-stat qr-stat-price';
  const unit = `/ ${v.unitLabel}`;
  const suggested = hasValue(k.suggestedListRate) && k.suggestedListRate > 0 ? k.suggestedListRate : null;
  // Revisión de la 0.24.0: la cifra grande es la de lista. Con descuento, la pista dice lo que se
  // cobra (C-6 de costos); y se pinta como el margen cuando se pierde plata o no llega al objetivo
  // (C6 de UX, mismo criterio que marginStat).
  const netLine = hero && hasRate(k) && listDiffers(k.commercialListRate, k.commercialNetRate)
    ? `De lista. Con tu descuento cobrás ${rate(k.commercialNetRate, v.unitLabel)}.`
    : null;
  const heroTone = hero && hasRate(k) && hasValue(k.profit) ? (k.profit < -1e-6 ? 'red' : k.belowTarget ? 'orange' : null) : null;
  if (k.commercialSource === 'suggested' && hasRate(k)) {
    return statItem({
      label: suggestedName,
      value: ceilMoney(k.commercialListRate),
      unit,
      hint: statHint(targetGoalHint(k.targetMarginPct), netLine, rateBelowHourCostText(r) ? h('strong', { class: 'qr-unreliable-note' }, rateBelowHourCostText(r)) : null),
      trace: traceSuggested(v),
      tone: heroTone,
      className: heroClass,
    });
  }
  if (hasRate(k)) {
    let hint;
    if (k.belowTarget && suggested) hint = `${targetGoalPrefix(k.targetMarginPct)}: ${minRate(suggested, v.unitLabel)}.`;
    else if (hero && (k.commercialSource === 'known_rate' || k.commercialSource === 'offered')) hint = `El precio que cargaste en «${stepLabel('margin')}».`;
    else if (k.commercialSource === 'known_rate') hint = 'La tarifa que vas a ofrecer.';
    else if (k.commercialSource === 'offered') hint = 'La tarifa que ofrecés (cargada a mano).';
    else hint = `${COMMERCIAL_SOURCE_TEXT[k.commercialSource] || COMMERCIAL_SOURCE_TEXT.none}.`;
    return statItem({
      label: ownName || (closedOf(v).closed ? 'Tu precio' : 'Tu tarifa'),
      value: rateValue(k.commercialListRate),
      unit,
      hint: statHint(hint, netLine),
      trace: traceCommercial(v),
      tone: heroTone,
      className: heroClass,
    });
  }
  if (r.pricingMode === 'known_rate') {
    return statItem({
      label: ownName || 'Tu tarifa',
      value: EMPTY,
      hint: statHint(h('span', {}, 'Todavía no cargaste la tarifa que vas a ofrecer. ', stepLink(q, 'margin', `Cargala en ${stepLabel('margin')}`), '.')),
      className: heroClass,
    });
  }
  // V-28: la guardia y los adicionales ya cubren costo y margen: no hace falta una tarifa por unidad.
  if (coveredByOtherRevenue(r)) {
    return statItem({ label: suggestedName, value: EMPTY, hint: statHint(coveredRateText(r)), className: heroClass });
  }
  return statItem({
    label: suggestedName,
    value: EMPTY,
    hint: statHint(k.targetMarginInvalid
      ? (deductedPct(k) > 0
        ? `Sin tarifa sugerida: ${marginLimitText(k, pct)}. Bajalo en "El precio".`
        : 'Sin tarifa sugerida: el margen objetivo no es válido. Corregilo en "El precio".')
      : `${targetGoalPrefix(k.targetMarginPct)}: aparece cuando haya costos y ${byQty(v) ? `${r.unitInfo.plural} por mes` : 'días de trabajo'} cargados.`),
    className: heroClass,
  });
}

/** ¿Cuánto gano? (margen sobre el precio; el markup va en "Ver cálculo" y en "Margen vs markup"). */
function marginStat(v) {
  const { k } = v;
  // V-28: sin tarifa por unidad porque la guardia ya cubre todo: el margen del mes sale de la estimación del motor.
  const est = v.r.estimate || {};
  if (coveredByOtherRevenue(v.r) && hasValue(est.marginPct)) {
    return statItem({
      label: 'Margen',
      value: pct(est.marginPct),
      hint: statHint(`Ganás ${money(est.profit)} por mes con la guardia y los adicionales, sin contar la tarifa por ${(v.r.unitInfo && v.r.unitInfo.singular) || 'unidad'}.`),
      tone: unreliableText(v.r.completeness, 'este margen') ? 'red' : !k.billingTaxesDefined ? 'orange' : 'green',
      className: 'qr-stat qr-stat-margin',
    });
  }
  const rateOk = hasRate(k);
  const ok = rateOk && hasValue(k.marginPct);
  let hint;
  // ECO-01: con un dato que vuelve no confiable el resultado, el margen se muestra pero no se lee como real.
  const unreliable = ok ? unreliableText(v.r.completeness, 'este margen') : null;
  if (!rateOk) hint = statHint('Sin tarifa no hay margen.');
  else if (!ok) hint = statHint('Sin facturación no hay margen.');
  else if (unreliable) hint = statHint(h('strong', { class: 'qr-unreliable-note' }, unreliable));
  else {
    const per = closedOf(v).single ? 'por trabajo' : 'por mes';
    if (hasValue(k.profit) && k.profit < -1e-6) hint = statHint(`Perdés ${money(-k.profit)} ${per}.`);
    else if (k.belowTarget) hint = statHint(`${marginPlainText(k.marginPct)} Tu objetivo: ${pct(k.targetMarginPct)}.`, guaranteeMarginNote(v.r), outOfHoursMarginNote(v.r));
    else hint = statHint(marginPlainText(k.marginPct), guaranteeMarginNote(v.r), outOfHoursMarginNote(v.r));
  }
  // Sin impuestos sobre la facturación definidos, una ganancia no es "verde" todavía.
  const tone = unreliable ? 'red' : ok && !k.billingTaxesDefined && hasValue(k.profit) && k.profit >= 0 ? 'orange' : marginTone(k);
  return statItem({
    label: 'Margen',
    value: ok ? pct(k.marginPct) : EMPTY,
    hint,
    tone,
    trace: traceMargin(v),
    className: 'qr-stat qr-stat-margin',
  });
}

/**
 * 0.24.0 (PLAN-2026-028, W-01): la línea debajo del precio, "Te cuesta $ X · ganás $ Y (Z %)".
 * Mismos números que las tarjetas de "Todos los indicadores" (no es otro cálculo). Con el precio
 * sugerido, Z es el margen que pediste sólo si la diferencia es del redondeo (shownMarginPct); el
 * real queda en "Ver cálculo". Con impuestos sobre la facturación, la línea los muestra entre el
 * costo y la ganancia: costo + impuestos + ganancia = lo que se factura.
 * Lleva la clase qr-stat-margin: con un dato que vuelve no confiable el resultado dice
 * NO CONFIABLE en vez de la ganancia (ECO-01).
 */
function summaryLine(v) {
  const { k, r } = v;
  const single = closedOf(v).single;
  const parts = [];
  // Costo: en la unidad de cobro cuando se puede; el del mes, entre paréntesis.
  if (hasValue(k.totalCost) && k.totalCost > 0) {
    const perUnit = single ? null : perBilledUnitAmount(r, v.q, k.totalCost);
    const unit = single ? ' en el trabajo' : perUnit !== null ? ` / ${unitNoun(v)}` : ' / mes';
    parts.push(`Te cuesta ${money(perUnit !== null ? perUnit : k.totalCost)}${unit}${perUnit !== null ? ` (${money(k.totalCost)} en el mes)` : ''}`);
  } else {
    parts.push('Te cuesta: aparece cuando cargues los costos');
  }
  // Ganancia y margen.
  const est = r.estimate || {};
  const covered = coveredByOtherRevenue(r) && hasValue(est.profit) && hasValue(est.marginPct);
  const profit = covered ? est.profit : k.profit;
  const marginPct = covered ? est.marginPct : k.marginPct;
  const ok = covered || (hasRate(k) && hasValue(k.marginPct) && hasValue(profit));
  const unreliable = ok ? unreliableText(r.completeness, 'este margen') : null;
  let tone = null;
  if (!ok) parts.push(hasRate(k) ? 'sin facturación no hay ganancia' : 'sin precio no hay ganancia');
  else if (unreliable) {
    parts.push(unreliable);
    tone = 'red';
  } else {
    const losing = profit < -1e-6;
    const rev = est.revenue || {};
    const plainRevenue = !(Math.abs(Number(rev.otherRevenue) || 0) > 0.005) && !(Math.abs(Number(rev.guaranteeTopUp) || 0) > 0.005);
    const perUnit = !single && !covered && plainRevenue ? perBilledUnitAmount(r, v.q, Math.abs(profit)) : null;
    const per = perUnit !== null ? ` / ${unitNoun(v)}` : single ? ' en el trabajo' : ' / mes';
    // Revisión de la 0.24.0 (B1 de UX, C-7 de costos): la cuenta cierra a la vista. El motor define
    // ganancia = facturación − costo − impuestos sobre la facturación; con impuestos, van en la línea
    // (el monto del motor, en la misma unidad que la ganancia).
    const taxes = !covered && hasValue(k.billingTaxes) && k.billingTaxes > 0.005 ? k.billingTaxes : null;
    if (taxes !== null) {
      const taxPerUnit = perUnit !== null ? perBilledUnitAmount(r, v.q, taxes) : null;
      parts.push(`impuestos sobre lo que facturás ${money(taxPerUnit !== null ? taxPerUnit : taxes)}${taxPerUnit !== null ? per : single ? ' en el trabajo' : ' / mes'}`);
    }
    parts.push(`${losing ? 'perdés' : 'ganás'} ${money(perUnit !== null ? perUnit : Math.abs(profit))}${per} (${pct(shownMarginPct(k, { covered, losing, marginPct, guaranteeTopUp: rev.guaranteeTopUp }))})`);
    tone = losing ? 'red' : !k.billingTaxesDefined ? 'orange' : 'green';
  }
  const trace = ok && !covered ? traceMargin(v) : null;
  return h('div', { class: ['qr-sum-line', 'qr-stat-margin', tone ? `qr-sum-line-${tone}` : null] },
    h('p', { class: 'qr-sum-line-text' }, unreliable ? h('strong', { class: 'qr-unreliable-note' }, `${parts.join(' · ')}`) : `${parts.join(' · ')}.`),
    trace ? h('span', { class: 'qr-stat-trace' }, traceBtn(trace)) : null);
}

/** "De cada $ 100 que cobrás, te quedan $ 10." (el margen en palabras). */
function marginPlainText(marginPct) {
  return `De cada $\u00a0100 que cobrás, te quedan $\u00a0${formatNumber(marginPct, { decimals: Math.abs(marginPct - Math.round(marginPct)) < 0.05 ? 0 : 1 })}.`;
}

/**
 * ¿Cuánta plata me queda? La ganancia en pesos (PLAN-2026-026): lo que queda después de costos
 * e impuestos sobre lo que se factura. Mismo número que el margen, en $ (no es otro cálculo).
 */
function profitStat(v) {
  const { k } = v;
  const single = closedOf(v).single;
  const per = single ? '/ trabajo' : '/ mes';
  const est = v.r.estimate || {};
  const covered = coveredByOtherRevenue(v.r) && hasValue(est.profit);
  const profit = covered ? est.profit : k.profit;
  const ok = covered || (hasRate(k) && hasValue(k.marginPct) && hasValue(profit));
  const unreliable = ok ? unreliableText(v.r.completeness, 'esta ganancia') : null;
  const losing = ok && profit < -1e-6;
  // 0.20.0: la ganancia, primero en la unidad de cobro.
  // Con abono, guardia, adicionales o mínimo garantizado la ganancia no es "por unidad": se deja la del mes.
  const rev = est.revenue || {};
  const plainRevenue = !(Math.abs(Number(rev.otherRevenue) || 0) > 0.005) && !(Math.abs(Number(rev.guaranteeTopUp) || 0) > 0.005);
  const perUnit = ok && !single && !covered && plainRevenue ? perBilledUnitAmount(v.r, v.q, Math.abs(profit)) : null;
  let hint;
  if (!ok) hint = statHint(hasRate(k) ? 'Sin facturación no hay ganancia.' : 'Sin tarifa no hay ganancia.');
  else if (unreliable) hint = statHint(h('strong', { class: 'qr-unreliable-note' }, unreliable));
  else if (losing) hint = statHint('Con esta tarifa perdés plata: lo que cobrás no alcanza para cubrir el costo.');
  else hint = statHint(`${perUnit !== null ? `${money(profit)} en el mes. ` : ''}Después de costos e impuestos.`);
  const tone = unreliable ? 'red' : ok && !k.billingTaxesDefined && profit >= 0 ? 'orange' : ok ? (losing ? 'red' : 'green') : null;
  return statItem({
    label: losing ? 'Perdés' : 'Ganás',
    // ECO-01: con un resultado no confiable la ganancia no se muestra como cifra.
    value: ok && !unreliable ? money(perUnit !== null ? perUnit : Math.abs(profit)) : EMPTY,
    unit: ok && !unreliable ? (perUnit !== null ? `/ ${unitNoun(v)}` : per) : null,
    hint,
    tone,
    className: 'qr-stat qr-stat-profit',
  });
}

/** Qué falta para poder decir cuántos días hay que trabajar. */
function noRateContent(v) {
  const { r, k, q } = v;
  const need = byQty(v) ? `${unitTextsOf(r).cuantos} ${r.unitInfo.plural} necesitás facturar` : 'cuántos días necesitás trabajar';
  if (r.pricingMode === 'known_rate') {
    return ['Todavía no cargaste la tarifa que vas a ofrecer. ', stepLink(q, 'margin', `Cargala en ${stepLabel('margin')}`), ` para saber ${need}.`];
  }
  if (!(k.activeDays > 0)) {
    return [byQty(v) ? `Falta saber ${unitTextsOf(r).cuantos} ${r.unitInfo.plural} por mes esperás facturar (y cuánto hacés por día de trabajo). ` : 'Falta saber cuántos días por mes esperás trabajar y facturar. ', stepLink(q, 'service', `Cargalo en ${stepLabel('service')}`), '.'];
  }
  if (!(k.totalCost > 0)) {
    return ['Todavía no hay costos cargados, así que no hay tarifa que calcular. ', stepLink(q, 'labor', 'Empezá por el personal'), '.'];
  }
  if (k.targetMarginInvalid) {
    return [deductedPct(k) > 0
      ? `Sin tarifa sugerida: ${marginLimitText(k, pct)}. `
      : 'Sin tarifa sugerida: el margen objetivo no es válido. ', stepLink(q, 'margin', 'Corregilo en "El precio"'), ` para saber ${need}.`];
  }
  // V-28: la guardia y los adicionales ya cubren todo.
  if (coveredByOtherRevenue(r)) return [coveredRateText(r)];
  return [`Definí una tarifa para saber ${need}. `, stepLink(q, 'margin'), '.'];
}

/**
 * ¿Cuánto tengo que trabajar? Frase con los días mínimos para cubrir los
 * costos (break-even, 1 decimal), adaptada a la unidad: por hora suma las
 * horas; con abono mensual habla de días MÁXIMOS; si no se alcanza, lo dice.
 */
/**
 * Equilibrio en precio cerrado sin "0,6 trabajos por mes" (A-12, H-24): con un trabajo
 * alcanza → "1 trabajo ya cubre todos tus costos"; si no, trabajos enteros.
 * null si no es precio cerrado o no hay equilibrio.
 */
function closedBreakEvenText(v, be) {
  if (!closedOf(v).closed || !be || !be.reachable || !hasValue(be.quantity) || !hasValue(be.wholeQuantity) || be.quantity <= 1e-9) return null;
  // Va después de "Con la tarifa … ($ X / trabajo),": sin repetir el "con".
  if (be.wholeQuantity <= 1) return `1 ${(v.r.unitInfo && v.r.unitInfo.singular) || 'trabajo'} ya cubre todos tus costos`;
  return `necesitás al menos ${quantityText(be.wholeQuantity, v.r)} por mes para no perder plata (${workDaysText(be.days)})`;
}

function workBlock(v) {
  const { r, k } = v;
  const be = r.breakEven || {};
  const D = k.activeDays;
  const rateOk = hasRate(k);
  const isMonth = r.unit === 'month';
  const traces = r.traces || {};
  let question = '¿Cuánto tengo que trabajar?';
  let tone = null;
  let trace = null;
  let content;
  if (isMonth) {
    question = '¿Cuántos días cubre la tarifa del mes?';
    if (!rateOk) {
      content = noRateContent(v);
    } else {
      const cap = monthlyCap(v, k.commercialListRate, 0);
      content = ['Con una tarifa por mes la facturación no depende de los días trabajados, pero cada día de trabajo suma costo variable. ', capSentence(cap, D, 'Con esta tarifa del mes', { staff: hasStaff(v) && !(v.r.model.overtimeWork && v.r.model.overtimeWork.active), partial: hasPartialMonthLines(v) })];
      if (cap) {
        if (cap.status === 'none') tone = 'red';
        else if (cap.status === 'all') tone = 'green';
        else if (hasValue(D)) tone = D <= cap.days + 1e-9 ? 'green' : 'red';
        trace = traceMonthlyCap(v, cap);
      }
    }
  } else if (!rateOk) {
    if (byQty(v)) question = `¿${unitTextsOf(r).Cuantos} ${r.unitInfo.plural} tengo que facturar?`;
    content = noRateContent(v);
  } else if (byQty(v)) {
    // Por cantidad o evento: el equilibrio en la unidad comercial ("6.000 m³ por mes"),
    // con los días de trabajo que lleva (lo que consume costo).
    question = `¿${unitTextsOf(r).Cuantos} ${r.unitInfo.plural} tengo que facturar?`;
    const subject = `Con ${theRate(k)} (${commercialRate(k, v.unitLabel)})`;
    trace = traces.breakEven;
    if (be.reachable && hasValue(be.days) && be.days <= 1e-9) {
      // PLAN-2026-012: sin costos fijos ≠ ingresos fijos que alcanzan.
      content = [breakEvenZeroText(r, { rateText: atRateText(v) }) || `${subject} cubrís todos tus costos desde el inicio.`];
      tone = 'green';
    } else if (be.reachable && hasValue(be.quantity) && closedBreakEvenText(v, be)) {
      if (hasValue(D)) tone = beTone(r, D, be);
      content = [`${subject}, ${closedBreakEvenText(v, be)}.`];
    } else if (be.reachable && hasValue(be.quantity)) {
      if (hasValue(D)) tone = beTone(r, D, be);
      content = [
        `${subject} necesitás facturar al menos `,
        h('strong', { class: 'qr-work-days' }, `${quantityCeilText(be.quantity, r)} por mes`),
        ` (${workDaysText(be.days)}) para cubrir todos tus costos.`,
        cushionFor(v, be),
      ];
    } else {
      content = [`${subject} no llegás a cubrir todos tus costos dentro del mes. `, be.reason ? `${be.reason} ` : '', 'Revisá la tarifa o los costos.'];
      tone = 'red';
    }
  } else {
    // "Con este precio ($ 2.259.000 / día)" / "Con tu precio ($ 4.000.000 / día)": justo debajo de la
    // cifra grande "Precio sugerido" / "Tu precio" (C5 de la revisión de la 0.24.0).
    const subject = `Con ${k.commercialSource === 'suggested' ? 'este precio' : 'tu precio'} (${commercialRate(k, v.unitLabel)})`;
    if (be.reachable && hasValue(be.days) && be.days <= 1e-9) {
      content = [breakEvenZeroText(r, { rateText: atRateText(v) }) || `${subject} cubrís todos tus costos desde el inicio.`];
      tone = 'green';
      trace = traces.breakEven;
    } else if (be.reachable && hasValue(be.days)) {
      const hoursPerDay = r.activity ? r.activity.hoursPerActiveDay : null;
      const hours = r.unit === 'hour' && hasValue(hoursPerDay) && hoursPerDay > 0
        ? ` (unas ${formatNumber(be.days * hoursPerDay, { decimals: 0 })} horas)`
        : '';
      if (hasValue(D)) tone = beTone(r, D, be);
      content = [
        `${subject} necesitás aproximadamente `,
        h('strong', { class: 'qr-work-days' }, `${activeDaysText(be.days, dayDecimals(be.days))} por mes`),
        `${hours} para cubrir todos tus costos.`,
        cushionText(D, be.days),
      ];
      trace = traces.breakEven;
    } else {
      content = [`${subject} no llegás a cubrir todos tus costos dentro del mes. `, be.reason ? `${be.reason} ` : '', 'Revisá la tarifa o los costos.'];
      tone = 'red';
      trace = traces.breakEven;
    }
  }
  // ECO-01: con un dato que vuelve no confiable el resultado, este cálculo tampoco se lee en verde.
  const unreliable = rateOk ? unreliableText(r.completeness, 'este cálculo') : null;
  if (unreliable) tone = 'red';
  // Los textos van en una sola columna (la de "Ver cálculo" queda a la derecha en escritorio).
  return h('div', { class: ['qr-work', tone ? `qr-work-${tone}` : null] },
    h('p', { class: 'qr-work-question' }, question),
    h('div', { class: 'qr-work-body' },
      unreliable ? h('p', { class: 'qr-work-text qr-unreliable-note' }, h('strong', {}, unreliable)) : null,
      h('p', { class: 'qr-work-text' }, ...content),
      rateOk && !isMonth ? lossWindowNote(r, D) : null,
      // V-27: las horas fuera de horario estimadas se cuentan enteras en el equilibrio.
      rateOk && !isMonth && outOfHoursBreakEvenNote(r) ? h('p', { class: 'qr-work-text qr-note' }, outOfHoursBreakEvenNote(r)) : null),
    trace ? h('div', { class: 'qr-work-trace' }, traceBtn(trace)) : null);
}

function quoteSubtitle(q) {
  return [q.name, q.client].filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()).join(' · ');
}

/**
 * BORRADOR (PLAN-2026-010): si quedan pendientes críticos o para revisar, se
 * avisa ARRIBA de los números (no abajo, donde se pierde). Los informativos
 * no cuentan. Se imprime: un PDF con pendientes sale marcado como borrador.
 */
function draftBanner(v) {
  const { r, q } = v;
  const c = r.completeness || {};
  const info = draftBannerText({ critical: c.critical, review: c.review, unreliable: c.unreliable, closed: closedOf(v).closed });
  if (!info) return null;
  const pending = Array.isArray(c.pending) ? c.pending.filter((i) => i.severity === 'critical' || i.severity === 'review') : [];
  const example = completenessExampleNote({ quoteId: q.id, illustrative: Boolean(v.ill && v.ill.quote), pendingCount: pending.length });
  const node = alertLine(info.tone, info.title, `${info.text} Costos cargados: ${pct(c.scorePct, 0)}.${example ? ` ${example}` : ''}`,
    button('Ver qué falta', { variant: 'link', size: 'sm', onClick: () => v.openDeep('completeness'), attrs: { 'aria-controls': v.ids.deep_completeness } }));
  node.classList.add('qr-draft');
  // RESULTADO NO CONFIABLE (ECO-01): lo que lo causa va primero en la lista.
  if (info.unreliable) node.classList.add('qr-unreliable');
  const unreliable = unreliableItems(c);
  const critical = [...unreliable, ...pending.filter((i) => i.severity === 'critical' && i.unreliable !== true)];
  // La lista va dentro del texto del aviso (no como otra columna del banner).
  const body = node.querySelector(':scope > div:not(.qr-alert-action)');
  if (critical.length && body) {
    body.appendChild(h('ul', { class: 'qr-draft-list' }, ...critical.slice(0, 4).map((i) => h('li', {}, h('strong', {}, `${i.label}: `), String(i.message || '')))));
  }
  return node;
}

/**
 * Horas del mes que la cotización no paga (0.23.1, auditoría de la 0.23.0, Q-04): el aviso quedaba
 * dentro de "¿Te falta cargar algo?" y un precio corto por $ 2.880.000 al mes no se veía arriba.
 * Una línea sobre los números, con el monto del motor, que abre el detalle.
 */
function capacityBanner(v) {
  const notices = (v.r.completeness && v.r.completeness.notices) || [];
  // 0.25.3 (A1, M1): los informativos (poco peso en el costo) quedan en su paso, no arriba del precio.
  const idle = notices.find((n) => n && n.id === 'idle_capacity' && n.severity !== 'info');
  const over = notices.find((n) => n && n.id === 'over_capacity' && n.severity !== 'info');
  const drift = notices.find((n) => n && n.id === 'month_hours_drift');
  if (!idle && !over && !drift) return null;
  if (drift) {
    // 0.25.1 (ECO-01): cobrando por mes, las horas del recurso quedaron distintas de las del servicio.
    const who = (drift.targets || []).map((t) => `"${t.name}"`).join(', ');
    const short = drift.amount > 0.005;
    const node = alertLine('warning',
      `${who}: sus horas por mes no son las del servicio${short ? `. Con las del servicio costaría ${money(drift.amount)} más por mes` : ''}.`,
      'Cambiaste los días o las horas del servicio después de cargarlo. Revisá sus horas en su tarjeta.',
      button('Ver por qué', { variant: 'link', size: 'sm', onClick: () => v.openDeep('completeness'), attrs: { 'aria-controls': v.ids.deep_completeness } }));
    node.classList.add('qr-capacity');
    return node;
  }
  const names = (n) => (n.targets || []).map((t) => `"${t.name}"`).join(', ');
  const title = idle ? `Este precio no cobra ${money(idle.amount)} por mes de lo que cuesta tener a ${names(idle)}.` : `Esta cotización le pide más horas que las de su mes a ${names(over)}.`;
  const text = idle ? 'Está bien si otros trabajos pagan el resto de su mes. Si sólo tiene este trabajo, el precio queda corto.' : 'Corregí sus horas por mes si trabaja más. En "Ver por qué" está de dónde sale cada número.';
  const node = alertLine('warning', title, text, button('Ver por qué', { variant: 'link', size: 'sm', onClick: () => v.openDeep('completeness'), attrs: { 'aria-controls': v.ids.deep_completeness } }));
  node.classList.add('qr-capacity');
  return node;
}

/**
 * Tus tarifas (PLAN-2026-025, V-12): la tarifa del horario normal y todo lo demás que se le
 * cobra al cliente (horas fuera de horario, guardia, mínimos, adicionales). Las filas las arma
 * `tariffRows` (../result-text.js) con los valores del motor. Sólo aparece si hay algo más que
 * la tarifa principal (que ya está arriba).
 */
function tariffsBlock(v) {
  const rows = tariffRows(v.r);
  if (!rows.length) return null;
  return h('div', { class: 'qr-tariffs' },
    h('h4', { class: 'qr-subhead' }, 'Tus tarifas (sin IVA)'),
    h('dl', { class: 'qr-rules-list' }, ...rows.map(([term, value]) => h('div', { class: 'qr-rules-item' }, h('dt', {}, term), h('dd', { class: 'mono' }, value)))));
}

/**
 * Personal del servicio: "4 personas" (o "2 trabajando · 4 en nómina" en cotizaciones
 * anteriores con relevos). Sin diagramas de rotación (2026-11).
 */
function staffBlock(v) {
  const labor = v.r.model && v.r.model.labor;
  const lines = ((labor && labor.lines) || []).filter((l) => l && l.positions > 0);
  if (!lines.length) return null;
  const total = { positions: labor.positions, headcount: labor.headcount };
  // I8 (2026-11-18): por tiempo usado, cada puesto con sus horas y el valor de su hora; y los equipos propios.
  if (lines.some((l) => l.timeBasis && l.time)) {
    const one = (l) => timeStaffHoursText(v.r, l) || staffText(l);
    const text = lines.length > 1 ? `${staffText(total)} (${lines.map((l) => `${l.role || 'Puesto'}: ${one(l)}`).join('; ')})` : one(lines[0]);
    const equipment = ((v.r.model && v.r.model.equipment) || []).map((e) => timeEquipmentHoursText(v.r, e)).filter(Boolean);
    return h('div', {},
      h('p', { class: 'qr-note qr-staff' }, h('strong', {}, 'Personal: '), `${text}.`),
      equipment.length ? h('p', { class: 'qr-note qr-staff' }, h('strong', {}, 'Equipos propios: '), `${equipment.join('; ')}.`) : null);
  }
  const detail = lines.length > 1 ? ` (${lines.map((l) => `${l.role || 'Puesto'}: ${staffText(l)}`).join('; ')})` : '';
  return h('p', { class: 'qr-note qr-staff' }, h('strong', {}, 'Personal: '), `${staffText(total)}${detail}.`);
}

/** 1. Resultado: el precio, lo que cuesta y lo que queda, la mínima, la frase de los días y las alertas críticas. */
function renderSummary(v) {
  const { q } = v;
  const titleId = uniqueId('qr-summary-title');
  const sub = quoteSubtitle(q);
  const alerts = criticalAlerts(v);
  const draft = draftBanner(v);
  return h('section', { class: 'qr-summary', id: v.ids.summary, 'aria-labelledby': titleId },
    h('div', { class: 'qr-summary-head' },
      h('div', { class: 'qr-summary-titles' },
        h('h2', { class: 'qr-summary-title', id: titleId }, 'Resultado'),
        sub ? h('p', { class: 'qr-summary-sub' }, sub) : null),
      h('div', { class: 'qr-summary-badges' }, illustrativeBadge(v))),
    // 0.25.3 (auditoría final H1 y H2): el precio que va al cliente quedó viejo o es otro que el ofrecido.
    staleRateBanner(v),
    offeredBanner(v),
    draft,
    capacityBanner(v),
    // 0.24.0 (PLAN-2026-028, W-01): una sola cifra grande, el precio que se cobra; debajo, cuánto
    // cuesta y cuánto queda, y la mínima en un renglón de detalle. Las cinco tarjetas de antes
    // (precio, costo, ganancia, margen y mínima) quedan en "Todos los indicadores".
    h('dl', { class: 'qr-stats qr-stats-hero' }, priceStat(v, { hero: true })),
    summaryLine(v),
    h('dl', { class: 'qr-stats qr-stats-floor' }, floorStat(v, { row: true })),
    h('p', { class: 'qr-note qr-tax-note' }, 'Montos sin IVA. La ganancia es antes del impuesto a las Ganancias.'),
    tariffsBlock(v),
    // Precio cerrado: "¿Cuántos trabajos tengo que facturar?" no aplica (un precio por el trabajo).
    // Por tiempo usado sin costos fijos (2026-11-18) no hay días mínimos que cubrir: no se muestra.
    closedOf(v).closed || timeBasisWithoutFixed(v.r) ? null : workBlock(v),
    transportBlock(v),
    alerts.length ? h('div', { class: 'qr-alerts' }, ...alerts) : null);
}

/**
 * Viajes y km del mes (PLAN-2026-012): viajes facturables, viajes físicos
 * costeados, días de trabajo, km por viaje y por mes; la distancia / actividad
 * de cada proveedor por km o por viaje, aparte de la movilización propia; y la
 * tarifa por viaje ligada a la ruta (con su equivalente por km, sin forzarlo).
 */
function transportBlock(v) {
  const { r, k } = v;
  const t = r.model && r.model.transport;
  // Sólo donde el transporte es el servicio o hay proveedores por km o por viaje
  // (el resto ve sus km en "Movilización y viajes"): sin bloques decorativos.
  const byKm = t && t.billableKmPerMonth !== null && t.billableKmPerMonth !== undefined;
  if (!t || !t.applicable || !(t.derived || byKm || (t.providers || []).length)) return null;
  const trips = (n) => `${formatNumber(n, { decimals: 2 })} ${Math.abs(n - 1) < 1e-9 ? 'viaje' : 'viajes'}`;
  const item = (label, value, sub = null) => h('div', { class: 'qr-transport-item' },
    h('dt', {}, label),
    h('dd', {}, h('strong', {}, value), sub ? h('span', { class: 'qr-transport-sub' }, sub) : null));
  const route = routeText(t);
  const perKm = t.derived && hasRate(k) && t.kmPerTrip > 0 ? k.commercialListRate / t.kmPerTrip : null;
  const own = hasValue(k.logisticsMonthly) ? k.logisticsMonthly : 0;
  const providers = Array.isArray(t.providers) ? t.providers : [];
  const sameTrips = hasValue(t.billableTripsPerMonth) && hasValue(t.physicalTripsPerMonth) && Math.abs(t.billableTripsPerMonth - t.physicalTripsPerMonth) < 1e-6;
  // Qué suma ese monto (logisticsMonthly del motor): combustible y desgaste de los vehículos y de
  // los equipos que se trasladan solos, más peajes y alojamiento si se cargaron.
  const lg = (r.model && r.model.logistics) || {};
  const extrasOwn = [hasValue(lg.tollsPerActivation) && lg.tollsPerActivation > 0 ? 'peajes' : null, hasValue(lg.lodgingPerActivation) && lg.lodgingPerActivation > 0 ? 'alojamiento' : null].filter(Boolean);
  const ownLabel = extrasOwn.length ? `Costo de los viajes (combustible, desgaste, ${extrasOwn.join(' y ')})` : 'Combustible y desgaste de los viajes';
  const ownPer = closedOf(v).single ? 'por trabajo' : 'por mes';
  return h('div', { class: 'qr-transport' },
    h('div', { class: 'qr-transport-head' },
      h('h3', { class: 'qr-subhead' }, 'Viajes y km del mes'),
      lazyTraceButton(() => traceTransport(t), 'Viajes y km del mes')),
    perKm !== null
      ? h('p', { class: 'qr-transport-rate' }, `${commercialName(k)}: ${money(k.commercialListRate)} por viaje${route ? ` · ${route}` : ''} · equivalente ${money(perKm)}/km.`)
      : route ? h('p', { class: 'qr-transport-rate' }, route) : null,
    h('dl', { class: 'qr-transport-grid' },
      t.derived ? item('Viajes facturables', trips(t.billableTripsPerMonth)) : null,
      // "Viajes físicos" sólo si difieren de los facturables (tanda novato): con nombre llano.
      t.derived && sameTrips ? null : item(t.derived ? 'Viajes que hacés de verdad' : 'Viajes que hacés', trips(t.physicalTripsPerMonth), t.notApplicable ? 'Sin traslados' : `${formatNumber(t.activationsPerMonth, { decimals: 2 })} ${activationTerms(t.terms).word(t.activationsPerMonth)} × ${trips(t.physicalTripsPerActivation)}`),
      item('Días de trabajo', workDaysText(t.workDaysPerMonth)),
      item('Km por viaje', t.kmPerTrip > 0 ? formatValue(t.kmPerTrip, 'km') : EMPTY),
      item('Km de ruta por mes', t.kmPerTrip > 0 ? formatValue(t.routeKmPerMonth, 'km') : EMPTY, 'Lo que se recorre y se costea'),
      byKm ? item('Km facturables', formatValue(t.billableKmPerMonth, 'km'), t.billableToRouteKm > 0 ? `${formatNumber(t.billableToRouteKm, { decimals: 2 })} por km de ruta` : 'No se calcula con la ruta') : null),
    providers.length
      ? h('div', { class: 'qr-transport-providers' },
        h('p', { class: 'qr-transport-label' }, 'Distancia / actividad del proveedor'),
        h('ul', {}, ...providers.map((p) => h('li', { class: p.noRoute ? 'is-missing' : null },
          h('strong', {}, `${p.name}: `),
          providerActivityText(p, t)))))
      : null,
    h('p', { class: 'qr-transport-own' }, `${ownLabel}: ${money(own)} ${ownPer}${providers.length ? ' (los km del proveedor están en su tarifa, no acá).' : '.'}`));
}

// ------------------------------- Profundizá: ¿En qué se va el costo?

/**
 * Rubros del costo para la vista simple: la MISMA agrupación que la landing
 * y la demo (costBreakdown: 4 rubros más grandes + "Otros", % enteros que
 * suman 100). La EECC completa (2 decimales) queda en "Ver estructura de costos".
 */
function costGroups(e, q = null) {
  // 0.10.0: por categoría elegida (Materiales desglosado en herramientas, insumos, EPP…).
  const rowsShown = displayCostRows(e, chosenComponents(q));
  const labels = new Map(rowsShown.map((row) => [row.category, rubroLabel(row.category, row.label, q)]));
  return costBreakdown({ rows: rowsShown }, { top: COST_TOP, decimals: 0 }).map((g) => {
    const other = g.key === OTHERS_KEY;
    return {
      label: other ? g.label : labels.get(g.key) || g.label,
      amount: g.amount,
      pct: g.pct,
      parts: other ? g.categories.map((c) => labels.get(c) || c) : null,
      other,
    };
  });
}

/** Rubros agrupados (vista simple); el título lo pone el desplegable "¿En qué se va el costo?". */
function renderCostBreakdown(v) {
  const { r, q } = v;
  const e = r.eecc || { rows: [], total: 0 };
  const head = h('p', { class: 'qr-section-sub' }, hasValue(e.total) && e.total > 0
    ? closedJobsPerMonth(r) !== null
      ? `Qué parte del costo del trabajo (${money(perQuoteUnit(r, e.total).amount)}) corresponde a cada rubro.`
      : `Qué parte del costo del mes (${money(e.total)}) corresponde a cada rubro.`
    : 'Qué parte del costo corresponde a cada rubro.');
  if (!(hasValue(e.total) && e.total > 0)) {
    return h('div', { class: 'qr-costs', id: v.ids.costs },
      head,
      emptyState({
        title: 'Todavía no hay costos cargados.',
        text: 'Cargá personal, equipos, materiales o viajes para ver en qué se va el costo.',
        action: linkButton(`Ir a ${stepLabel('labor')}`, stepHref(q, 'labor'), { variant: 'primary', size: 'sm' }),
      }));
  }
  const groups = costGroups(e, q);
  const max = Math.max(0, ...groups.map((g) => g.pct).filter(hasValue));
  const list = h('ul', { class: 'qr-costbars' }, ...groups.map((g) => {
    const width = max > 0 && hasValue(g.pct) ? Math.max(1.5, Math.min(100, (g.pct / max) * 100)) : 0;
    return h('li', { class: ['qr-costbar', g.other ? 'is-other' : null], title: `${g.label}: ${money(g.amount)} por mes (${pct(g.pct, 0)} del costo)` },
      h('span', { class: 'qr-costbar-label' },
        h('span', { class: 'qr-costbar-name' }, g.label),
        g.parts ? h('span', { class: 'qr-costbar-parts' }, g.parts.join(', ')) : null),
      h('span', { class: 'qr-costbar-track', 'aria-hidden': 'true' }, h('span', { class: 'qr-costbar-fill', style: { width: `${width.toFixed(2)}%` } })),
      h('span', { class: 'qr-costbar-pct' }, pct(g.pct, 0)),
      h('span', { class: 'qr-costbar-amount' }, money(g.amount)));
  }));
  return h('div', { class: 'qr-costs', id: v.ids.costs }, head, list);
}

// ----------------------------- Profundizá: ¿Cómo se forma tu precio?

const COMPOSE_GROUP_CLASS = Object.freeze({ cost: 'is-cost', taxes: 'is-taxes', vat_finance: 'is-vat', result: 'is-result' });

/**
 * "¿Cómo se forma tu precio?": de cada $ 100 que se facturan, cuánto es costo,
 * cuánto impuestos sobre lo que se factura y cuánto ganancia (motor de
 * composición: suma 100 % del PRECIO; la EECC suma 100 % del costo).
 */
function renderPriceComposition(v) {
  const { k } = v;
  const c = v.composition;
  const subject = theRate(k);
  // El título lo pone el desplegable "¿Cómo se forma tu precio?".
  const head = h('p', { class: 'qr-section-sub' }, c.available
    ? `De cada $ 100 que facturás (sin IVA) con ${subject}:`
    : 'Costo, impuestos sobre lo que facturás y ganancia, en % del precio.');
  if (!c.available) {
    return h('div', { class: 'qr-compose', id: v.ids.compose }, head, h('p', { class: 'qr-note' }, c.reason));
  }
  const taxesPending = c.taxesState === 'undefined' || c.taxesState === 'invalid';
  const legend = h('ul', { class: 'qr-compose-legend' }, ...c.groups.map((g) => {
    const pendingTaxes = g.key === 'taxes' && taxesPending;
    // Mismo formato de dinero en "de cada $ 100" y en el monto del mes (signo menos incluido).
    const per100 = formatMoney(g.displayPct1, { decimals: 1 });
    return h('li', { class: ['qr-compose-item', COMPOSE_GROUP_CLASS[g.key], pendingTaxes ? 'is-undefined' : null, g.key === 'result' && c.loss ? 'is-loss' : null] },
      h('span', { class: 'qr-compose-swatch', 'aria-hidden': 'true' }),
      h('span', { class: 'qr-compose-name' }, g.key === 'taxes' ? 'Impuestos sobre lo que facturás' : g.label),
      h('span', { class: 'qr-compose-value' }, pendingTaxes ? (c.taxesState === 'invalid' ? 'a revisar' : 'sin definir') : per100),
      h('span', { class: 'qr-compose-month' }, pendingTaxes ? 'no están en la tarifa' : unitAmountText(v.r, v.q, g.amount)));
  }));
  let bar = null;
  if (!c.loss) {
    const label = c.groups.map((g) => `${g.key === 'taxes' ? 'impuestos' : g.label.toLowerCase()} ${pct(g.displayPct1, 1)}`).join(', ');
    bar = h('div', { class: 'qr-compose-bar', role: 'img', 'aria-label': `Composición del precio: ${label}` },
      ...c.groups.filter((g) => g.pctOfPrice > 0).map((g) => h('span', { class: ['qr-compose-seg', COMPOSE_GROUP_CLASS[g.key]], style: { width: `${Math.max(0.5, Math.min(100, g.pctOfPrice)).toFixed(2)}%` } })));
  }
  const withTaxes = c.billingTaxes > 0;
  const lossNote = c.loss
    ? h('p', { class: 'qr-compose-loss' }, `Con ${subject} ${withTaxes ? 'el costo y los impuestos se llevan' : 'el costo se lleva'} ${pct(c.groups.filter((g) => g.key !== 'result').reduce((s, g) => s + g.displayPct1, 0), 1)} de lo que facturás: perdés ${unitAmountText(v.r, v.q, -c.profit)}.`)
    : null;
  const undefinedNote = taxesPending
    ? h('p', { class: 'qr-note' }, `Los impuestos sobre lo que facturás están ${c.taxesState === 'invalid' ? 'a revisar' : 'sin definir'}: ${c.loss ? 'si los pagás, perdés más.' : 'si los pagás, salen de tu ganancia.'}`)
    : null;
  return h('div', { class: 'qr-compose', id: v.ids.compose },
    head,
    bar,
    legend,
    lossNote,
    undefinedNote,
    h('div', { class: 'qr-costs-foot no-print' },
      button(`Ver cuánto va a cada rubro por ${v.unitLabel} y el total del contrato`, {
        variant: 'secondary',
        size: 'sm',
        icon: 'chevronRight',
        onClick: () => v.openDeep('appropriation'),
        attrs: { 'aria-controls': v.ids.deep_appropriation },
      }),
      c.trace ? traceBtn(c.trace) : null));
}

/** Apropiación por unidad (suma la tarifa neta) y total del contrato. */
function renderAppropriation(v) {
  const c = v.composition;
  const header = { title: 'Reparto de la tarifa (apropiación)', subtitle: `Cuánto de cada ${v.unitLabel} cobrado va a cada rubro, a impuestos y a ganancia.`, className: 'qr-card', id: v.ids.appropriation, actions: c.trace ? [traceBtn(c.trace)] : [] };
  if (!c.available) return card(header, emptyState(c.reason));
  const pu = c.perUnit;
  const showList = hasValue(pu.discountFactor) && Math.abs(pu.discountFactor - 1) > 1e-9 && hasValue(pu.listRate);
  const taxesLabel = { undefined: 'Impuestos sobre lo que facturás (sin definir)', invalid: 'Impuestos sobre lo que facturás (a revisar)' }[c.taxesState] || null;
  const rows = c.rows.map((row) => ({ ...row, label: row.group === 'cost' ? rubroLabel(row.key, row.label, v.q) : row.group === 'taxes' && taxesLabel ? taxesLabel : row.label }));
  const isMonth = v.r.unit === 'month';
  const tbl = regionTable(v, {
    columns: [
      { key: 'label', label: 'Componente', render: (row) => (row.group === 'cost' ? row.label : h('strong', {}, row.label)) },
      { key: 'displayPct', label: '% del precio', align: 'right', render: (row) => pct(row.displayPct) },
      { key: 'perUnit', label: isMonth ? 'Parte del abono (neto)' : `$ por ${v.unitLabel} (tarifa neta)`, align: 'right', render: (row) => h('span', { class: row.amount < 0 ? 'qr-neg' : null }, formatMoney(row.perUnit, { decimals: 2 })) },
      { key: 'amount', label: 'Total del mes', align: 'right', render: (row) => h('span', { class: row.amount < 0 ? 'qr-neg' : null }, money(row.amount)) },
    ],
    rows,
    footer: {
      label: h('strong', {}, 'Total'),
      displayPct: c.loss ? EMPTY : pct(100),
      perUnit: h('strong', {}, formatMoney(pu.netRate, { decimals: 2 })),
      amount: h('strong', {}, money(c.revenue)),
    },
    caption: 'Reparto de la tarifa por componente',
    className: 'qr-appropriation',
  });
  const months = c.contract.months;
  const offerBase = v.r.economicBase && v.r.economicBase.offerPeriod ? formatPeriodLong(v.r.economicBase.offerPeriod) : 'de la oferta (sin fecha de la oferta)';
  const totals = (x) => h('dl', { class: 'qr-base-list' },
    h('div', { class: 'qr-base-item' }, h('dt', {}, 'Facturación (sin IVA)'), h('dd', {}, money(x.revenue))),
    h('div', { class: 'qr-base-item' }, h('dt', {}, 'Costo'), h('dd', {}, money(x.cost))),
    h('div', { class: 'qr-base-item' }, h('dt', {}, 'Impuestos sobre lo que facturás'), h('dd', {}, money(x.billingTaxes))),
    // Costo financiero del IVA (K-03): sólo si hay.
    c.vatFinance > 0 ? h('div', { class: 'qr-base-item' }, h('dt', {}, 'Costo financiero del IVA'), h('dd', {}, money(x.vatFinance))) : null,
    h('div', { class: ['qr-base-item', c.loss ? 'qr-tone-red' : taxesLabel ? 'qr-tone-orange' : 'qr-tone-green'] }, h('dt', {}, c.loss ? 'Pérdida' : 'Ganancia (antes del impuesto a las Ganancias)'), h('dd', {}, money(x.profit))));
  let contract = null;
  if (c.contract.mode === 'closed') {
    // Precio cerrado (tanda A 2026-11, A-1): el total es por trabajo, nunca × meses de contrato.
    const x = c.contract;
    const jobs = hasValue(x.jobs) && x.jobs > 0 ? x.jobs : 1;
    const perMonth = hasValue(x.jobsPerMonth) ? x.jobsPerMonth : null;
    const one = Math.abs(jobs - 1) < 1e-9;
    const milestones = v.r.unit === 'event' && v.r.unitInfo && v.r.unitInfo.id === 'milestone' && hasValue(x.unitsPerJob) ? x.unitsPerJob : null;
    const how = [
      perMonth !== null && Math.abs(perMonth - 1) > 1e-9 ? `Los valores del mes ÷ ${formatNumber(perMonth, { decimals: 2 })} trabajos por mes = un trabajo.` : null,
      milestones !== null ? `Cada trabajo factura ${formatNumber(milestones, { decimals: 2 })} ${Math.abs(milestones - 1) < 1e-9 ? 'hito' : 'hitos'}.` : null,
      !one ? `Total = un trabajo × ${formatNumber(jobs, { decimals: 2 })} trabajos (se cambia en "El servicio", Más datos de la cotización).` : null,
    ].filter(Boolean).join(' ');
    contract = perMonth === null
      ? null
      : h('div', { class: 'qr-contract' },
        h('h4', { class: 'qr-subhead' }, one ? 'Total del trabajo' : `Total de la obra (${formatNumber(jobs, { decimals: 2 })} trabajos)`),
        totals(x),
        how ? note(how) : null,
        banner(`Valores constantes a base ${offerBase}. No incluye actualización ni escalación (sueldos, combustible, tipo de cambio, índices o polinómica).`, 'warning', { title: 'Sin actualización de precios.' }));
  } else if (months) {
    contract = h('div', { class: 'qr-contract' },
      h('h4', { class: 'qr-subhead' }, `Total del contrato (${formatNumber(months)} ${months === 1 ? 'mes' : 'meses'})`),
      totals(c.contract),
      // V-33 (TRAIL-06): una cotización nace con 12 meses; un trabajo único no es un contrato de un año.
      months > 1 ? note('Si es un trabajo único, poné 1 mes en "El servicio" (Duración del contrato).') : null,
      // Valores constantes (PLAN-2026-010): sin escalación ni índices; muy visible.
      banner(`Valores constantes a base ${offerBase}: el total multiplica el mes por ${formatNumber(months)} con la misma actividad todos los meses. No incluye actualización ni escalación (sueldos, combustible, tipo de cambio, índices o polinómica).`, 'warning', { title: 'Sin actualización de precios.' }));
  }
  return card(header,
    tbl,
    taxesLabel ? note('La ganancia no descuenta los impuestos sobre lo que facturás: cargalos en "El precio" para verla completa.') : null,
    note(`La tarifa neta se reparte en la misma proporción que la facturación del mes${pu.otherRevenue > 0 ? ' (que incluye otros ingresos: cargos, abonos o mínimo garantizado)' : ''}.${showList ? ` Tarifa de lista = ${formatMoney(pu.netRate, { decimals: 2 })} ÷ ${formatNumber(pu.discountFactor, { decimals: 4 })} (factor de descuentos) = ${formatMoney(pu.listRate, { decimals: 2 })}.` : ''}`),
    contract);
}

/** "Los números cierran": controles de cuadre del motor de composición. */
function renderChecks(v) {
  const c = v.composition;
  const header = { title: 'Los números cierran', subtitle: 'Controles automáticos: si alguno falla, es un error de cálculo y no un dato tuyo.', className: 'qr-card', id: v.ids.traces ? `${v.ids.traces}-checks` : null };
  if (!c.available || !c.checks.length) return card(header, emptyState(c.reason || 'Sin datos para controlar.'));
  return card(header,
    h('ul', { class: 'qr-cuadre-list' }, ...c.checks.map((x) => h('li', { class: ['qr-cuadre', x.ok === true ? 'is-ok' : x.ok === false ? 'is-fail' : 'is-na'] },
      h('span', { class: 'qr-cuadre-mark', 'aria-hidden': 'true' }, x.ok === true ? '✓' : x.ok === false ? '✗' : '—'),
      h('span', { class: 'qr-cuadre-text' }, x.label, x.ok === null && x.detail ? h('span', { class: 'qr-cuadre-detail' }, ` ${x.detail}`) : null),
      h('span', { class: 'sr-only' }, x.ok === true ? ' (cierra)' : x.ok === false ? ' (no cierra)' : ' (no aplica)')))),
    c.allChecksOk ? null : banner('Algún control no cierra: revisá los datos y avisá a soporte con un backup.', 'danger'));
}

// ------------------------------------------------------------- B. EECC

function renderCostStructure(v) {
  const { r, k, q } = v;
  const e = r.eecc || { rows: [], total: 0 };
  const header = {
    title: 'Estructura de costos (EECC)',
    subtitle: closedOf(v).single
      ? `Monto e incidencia de cada categoría en el trabajo (${formatDays(v.k.activeDays)}).`
      : `Monto e incidencia de cada categoría con ${estimateActivity(v)} por mes.`,
    actions: r.traces && r.traces.totalCost ? [traceBtn(costTrace(v), { label: 'Ver cálculo del total' })] : [],
    className: 'qr-card',
    id: v.ids.eecc,
  };
  if (!(hasValue(e.total) && e.total > 0)) {
    return card(header, emptyState('Todavía no hay costos cargados: el costo del mes es $ 0. Cargá personal, equipos, materiales o viajes para ver la estructura de costos.', stepLink(q, 'labor')));
  }
  // Mismos montos y % del motor; sólo cambia el nombre visible de algunos rubros.
  // 0.10.0: una fila por categoría elegida (Materiales desglosado por el motor; sin $ 0 de lo no elegido).
  const rows = eeccRows(v).map((row) => ({ ...row, label: rubroLabel(row.category, row.label, q) }));
  // 0.20.0: primero cuánto pesa cada categoría en la unidad de cobro (monto del mes ÷ unidades a facturar).
  const perUnit = (amount) => perBilledUnitAmount(r, q, amount);
  const unitCol = perUnit(e.total) !== null;
  const columns = [
    { key: 'label', label: 'Categoría' },
    unitCol ? { key: 'perUnit', label: `Por ${(r.unitInfo && r.unitInfo.singular) || 'unidad'}`, align: 'right', render: (row) => (perUnit(row.amount) !== null ? money(perUnit(row.amount)) : money(0)) } : null,
    { key: 'amount', label: closedOf(v).single ? abbrHeader('Monto trabajo', 'Monto en el trabajo') : abbrHeader('Monto mes', 'Monto mensual'), align: 'right', render: (row) => money(row.amount) },
    // Fijo y variable por separado (PLAN-2026-010): "monto ÷ días" incluía los fijos
    // y parecía un costo variable por día.
    // I5 / M6: por tiempo usado sin costos fijos la columna "Fijo" sería toda $ 0: no se muestra.
    timeBasisWithoutFixed(r) ? null : { key: 'fixedMonthly', label: closedOf(v).single ? abbrHeader('Fijo', 'Parte fija: se paga igual aunque el trabajo lleve menos días') : abbrHeader('Fijo del mes', 'Parte fija del mes: se paga igual aunque trabajes menos'), align: 'right', render: (row) => money(row.fixedMonthly) },
    { key: 'variablePerActiveDay', label: abbrHeader('Variable por día', 'Costo variable por día de trabajo: cambia con la actividad'), align: 'right', render: (row) => money(row.variablePerActiveDay) },
    { key: 'displayPct', label: abbrHeader('Incid. %', 'Incidencia sobre el costo total'), align: 'right', render: (row) => pct(row.displayPct) },
  ].filter(Boolean);
  const tbl = regionTable(v, {
    columns,
    rows,
    rowClass: (row) => (row.amount > 0 ? null : 'row-muted'),
    footer: { label: 'TOTAL', perUnit: unitCol ? money(perUnit(e.total)) : null, amount: money(e.total), fixedMonthly: money(k.fixedCosts), variablePerActiveDay: money(v.r.model ? v.r.model.variablePerActiveDay : null), displayPct: pct(e.displayTotalPct) },
    caption: 'Estructura de costos por categoría',
    className: 'qr-eecc-table',
  });
  const bars = barList(rows.map((row) => ({ label: row.label, value: row.displayPct })));
  return card(header,
    h('div', { class: 'qr-eecc' }, tbl, h('div', { class: 'qr-eecc-bars', 'aria-hidden': 'true' }, bars)),
    timeBasisWithoutFixed(r)
      // M6 / I4: por tiempo usado no hay fijos ni meses de sueldo: todo sale de los días del trabajo.
      ? note(`${closedOf(v).single ? 'Monto en el trabajo' : 'Monto mes'} = costo por día de trabajo × ${formatDays(k.activeDays, { decimals: 2 })}${k.activationRoundingCost > 0 ? ` + efecto del redondeo (${termsOfResult(v.r).many} ${termsOfResult(v.r).wholeMany})` : ''}. Tu gente y tus equipos propios cuestan sus horas en el trabajo × el valor de su hora. La incidencia se redondea a 2 decimales y suma exactamente 100 %.`)
      : note(`${closedOf(v).single ? `Monto en el trabajo = fijo${salaryMonthsAt(v.r) > 1 + 1e-9 ? ` de ${formatNumber(salaryMonthsAt(v.r), { decimals: 2 })} meses` : ''}` : 'Monto mes = fijo del mes'} + variable por día × ${formatDays(k.activeDays, { decimals: 2 })} de trabajo${k.activationRoundingCost > 0 ? ` + efecto del redondeo (${termsOfResult(v.r).many} ${termsOfResult(v.r).wholeMany})` : ''}. ${closedOf(v).single ? 'Fijos' : 'Fijos del mes'}: ${money(k.fixedCosts)} · variables: ${money(k.variableCosts)}. Equivalente por día al nivel estimado (incluye los fijos; no es un costo variable): ${money(k.costPerActiveDay)}. La incidencia se redondea a 2 decimales y suma exactamente 100 %.`),
    // PLAN-2026-011 / 014 (LAB-D1): salidas promedio, costeadas y efecto del redondeo.
    k.activationRoundingCost > 0
      ? (() => {
        const T = termsOfResult(v.r);
        return note(`${T.Each} se cuenta ${T.whole}: ${T.many} promedio por mes ${formatNumber(k.activationsEstimated, { decimals: 2 })} · ${T.many} ${T.g('costeadas', 'costeados')} ${formatNumber(k.activationsCosted, { decimals: 0 })}. El efecto del redondeo (${money(k.activationRoundingCost)} por mes) está en los rubros de los costos ${T.per}, con su estructura, financiación y contingencia; sueldos, tenencia de equipos y estructura mensual no cambian.`);
      })()
      : null);
}

// ----------------------------------------------------- C. matriz + gráfico

/** Ancho de dibujo cuando todavía no se conoce el del contenedor (px). */
const CHART_FALLBACK_WIDTH = 900;
/** Ancho de dibujo al imprimir (A4 vertical con márgenes, aprox. en px CSS). */
const CHART_PRINT_WIDTH = 700;

function niceStep(max, ticks = 4) {
  const raw = max / ticks;
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  let step;
  if (norm <= 1) step = 1;
  else if (norm <= 2) step = 2;
  else if (norm <= 2.5) step = 2.5;
  else if (norm <= 5) step = 5;
  else step = 10;
  return step * mag;
}

function pathFrom(points, px, py) {
  let d = '';
  let open = false;
  points.forEach((p) => {
    if (!hasValue(p.y)) {
      open = false;
      return;
    }
    d += `${open ? 'L' : 'M'}${px(p.x).toFixed(1)},${py(p.y).toFixed(1)} `;
    open = true;
  });
  return d.trim();
}

/**
 * Tendencia de la tarifa necesaria al aumentar los días: 'down' | 'up' | 'flat'.
 * Con abono mensual sube (más días = más costo variable, un solo abono).
 */
function rateTrend(points) {
  const valid = points.filter((p) => hasValue(p.d) && hasValue(p.rate)).sort((a, b) => a.d - b.d);
  if (valid.length < 2) return 'flat';
  const first = valid[0].rate;
  const last = valid[valid.length - 1].rate;
  const eps = Math.max(1e-6, Math.abs(first) * 1e-6);
  if (last > first + eps) return 'up';
  if (last < first - eps) return 'down';
  return 'flat';
}

/** Explicación de la tendencia, coherente con la unidad y con los números. */
function trendText(v, trend) {
  const isMonth = v.r.unit === 'month';
  if (trend === 'up') {
    return isMonth
      ? 'Con abono mensual, más días de trabajo suman costo variable y el abono es uno solo: el abono necesario sube con los días.'
      : byQty(v)
        ? `Con estos datos la tarifa necesaria sube con la cantidad: los ingresos fijos ya cubren los costos fijos y cada ${v.r.unitInfo.singular} extra suma costo variable.`
        : 'Con estos datos la tarifa necesaria sube con los días: los ingresos fijos ya cubren los costos fijos y cada día extra suma costo variable.';
  }
  if (trend === 'down') return byQty(v) ? `A mayor cantidad, los costos fijos se reparten entre más ${v.r.unitInfo.plural} y la tarifa necesaria baja.` : 'A mayor utilización, los costos fijos se reparten entre más días y la tarifa necesaria baja.';
  return byQty(v) ? 'Con estos datos la tarifa necesaria casi no cambia con la cantidad.' : 'Con estos datos la tarifa necesaria casi no cambia con los días.';
}

function trendVerb(trend) {
  if (trend === 'up') return 'sube a';
  if (trend === 'down') return 'baja a';
  return 'se mantiene en';
}

/** Datos del gráfico (se calculan una vez; el dibujo depende del ancho). */
function chartData(v) {
  const { r, k } = v;
  const ctx = r.ctx;
  const days = (r.matrix || []).map((row) => row.activeDays).filter((d) => hasValue(d) && d > 0);
  if (!ctx || days.length === 0) return null;
  // Margen objetivo inválido (o margen + impuestos ≥ 100): sin línea objetivo.
  const target = !k.targetMarginInvalid && isValidMarginPct(k.targetMarginPct) ? k.targetMarginPct : null;
  let x0 = Math.min(...days);
  let x1 = Math.max(...days);
  if (x1 - x0 < 1e-9) {
    x0 = Math.max(0.5, x0 - 1);
    x1 += 1;
  }
  const ratesAt = (d) => {
    const rr = requiredRatesAt(ctx, d, target === null ? [] : [target]);
    return { floor: rr.floorNetRate, target: target !== null && rr.byMargin[0] ? rr.byMargin[0].netRate : null };
  };
  const N = 60;
  const samples = [];
  for (let i = 0; i <= N; i += 1) {
    const d = x0 + ((x1 - x0) * i) / N;
    samples.push({ d, ...ratesAt(d) });
  }
  const qtyAt = (d) => {
    if (!byQty(v)) return null;
    try {
      return billableQuantityAt(ctx, d);
    } catch {
      return null;
    }
  };
  const markers = [...new Set(days)].sort((a, b) => a - b).map((d) => ({ d, q: qtyAt(d), ...ratesAt(d), isEstimate: sameNumber(d, k.activeDays) }));
  const commercial = hasValue(k.commercialNetRate) && k.commercialNetRate > 0 ? k.commercialNetRate : null;
  const values = [...samples.flatMap((p) => [p.floor, p.target]), commercial].filter((x) => hasValue(x) && x >= 0);
  const maxVal = values.length ? Math.max(...values) : 0;
  const trend = rateTrend(markers.map((m) => ({ d: m.d, rate: m.floor })));
  return { target, x0, x1, samples, markers, commercial, maxVal, trend, empty: !(maxVal > 0) };
}

/** SVG del gráfico dibujado al ancho real (1 unidad del viewBox = 1 px: el texto se lee a su tamaño). */
function chartSvg(v, data, width) {
  const { k } = v;
  const { target, x0, x1, samples, markers, commercial, maxVal } = data;
  const W = Math.max(280, Math.round(width));
  const narrow = W < 560;
  const H = narrow ? 260 : 300;
  const L = narrow ? 62 : 78;
  const R = narrow ? 14 : 132;
  const T = 18;
  const B = 42;
  const PW = W - L - R;
  const PH = H - T - B;
  const step = niceStep(maxVal);
  const yMax = Math.ceil(maxVal / step - 1e-9) * step || step;
  const px = (d) => L + ((d - x0) / (x1 - x0)) * PW;
  const py = (y) => T + PH - (Math.min(Math.max(y, 0), yMax) / yMax) * PH;

  const grid = [];
  for (let y = 0; y <= yMax + step * 1e-6; y += step) {
    grid.push(s('line', { x1: L, x2: L + PW, y1: py(y).toFixed(1), y2: py(y).toFixed(1), class: 'qr-chart-grid' }));
    grid.push(s('text', { x: L - 8, y: (py(y) + 4).toFixed(1), class: 'qr-chart-tick', 'text-anchor': 'end' }, compactMoney(y)));
  }

  // Rótulos del eje X sin superponerse (el día estimado siempre se rotula).
  const minGap = 26;
  const kept = [];
  markers.forEach((m) => {
    const x = px(m.d);
    const prev = kept[kept.length - 1];
    if (!prev || x - prev.x >= minGap) kept.push({ m, x });
    else if (m.isEstimate) kept[kept.length - 1] = { m, x };
  });
  // Por cantidad (m³, viajes…) el eje se rotula en esa unidad; por día, en días.
  const tickOf = (m) => (byQty(v) && hasValue(m.q) ? formatNumber(m.q, { decimals: quantityDecimals(m.q) }) : formatNumber(m.d, { decimals: 2 }));
  const xTicks = kept.map(({ m, x }) => s('text', { x: x.toFixed(1), y: T + PH + 18, class: ['qr-chart-tick', m.isEstimate ? 'is-estimate' : null].filter(Boolean).join(' '), 'text-anchor': 'middle' }, tickOf(m)));

  const estimate = hasValue(k.activeDays) && k.activeDays >= x0 && k.activeDays <= x1
    ? [
      s('line', { x1: px(k.activeDays).toFixed(1), x2: px(k.activeDays).toFixed(1), y1: T, y2: T + PH, class: 'qr-chart-estimate' }),
      s('text', { x: (px(k.activeDays) + 4).toFixed(1), y: T + 10, class: 'qr-chart-note' }, 'Estimado'),
    ]
    : [];

  const floorPath = pathFrom(samples.map((p) => ({ x: p.d, y: p.floor })), px, py);
  const targetPath = pathFrom(samples.map((p) => ({ x: p.d, y: p.target })), px, py);
  const lines = [
    floorPath ? s('path', { d: floorPath, class: 'qr-chart-line qr-chart-floor' }) : null,
    targetPath ? s('path', { d: targetPath, class: 'qr-chart-line qr-chart-target' }) : null,
  ];
  const commercialLine = commercial !== null
    ? s('line', { x1: L, x2: L + PW, y1: py(commercial).toFixed(1), y2: py(commercial).toFixed(1), class: 'qr-chart-commercial' })
    : null;

  const dots = markers.flatMap((m) => [
    hasValue(m.floor) ? s('circle', { cx: px(m.d).toFixed(1), cy: py(m.floor).toFixed(1), r: 4, class: 'qr-chart-dot qr-chart-floor-dot' }) : null,
    hasValue(m.target) ? s('circle', { cx: px(m.d).toFixed(1), cy: py(m.target).toFixed(1), r: 4, class: 'qr-chart-dot qr-chart-target-dot' }) : null,
  ]);

  // Rótulos directos al final de cada línea (sólo con lugar y si no se pisan; la leyenda siempre está).
  const last = samples[samples.length - 1];
  const endLabels = narrow ? [] : [
    hasValue(last.floor) ? { y: py(last.floor), text: 'Tarifa mínima' } : null,
    hasValue(last.target) ? { y: py(last.target), text: `Margen ${pct(target)}` } : null,
    commercial !== null ? { y: py(commercial), text: commercialName(k) } : null,
  ].filter(Boolean).sort((a, b) => a.y - b.y);
  const labelNodes = endLabels.filter((lbl, i) => {
    const prev = endLabels[i - 1];
    const next = endLabels[i + 1];
    return (!prev || lbl.y - prev.y >= 13) && (!next || next.y - lbl.y >= 13);
  }).map((lbl) => s('text', { x: L + PW + 8, y: (lbl.y + 4).toFixed(1), class: 'qr-chart-label' }, lbl.text));

  // Zonas de hover (tooltip nativo) por cada día de la matriz.
  const hits = markers.map((m, i) => {
    const left = i > 0 ? (px(markers[i - 1].d) + px(m.d)) / 2 : L;
    const right = i < markers.length - 1 ? (px(markers[i + 1].d) + px(m.d)) / 2 : L + PW;
    const where = byQty(v) && hasValue(m.q) ? `${quantityText(m.q, v.r)} (${workDaysText(m.d)})` : formatDays(m.d);
    const tip = `${where}: tarifa mínima neta ${minRate(m.floor, v.unitLabel)} · margen ${pct(target)} ${minRate(m.target, v.unitLabel)}${commercial !== null ? ` · ${theRate(k)} neta ${rate(commercial, v.unitLabel)}` : ''}`;
    return s('rect', { x: left.toFixed(1), y: T, width: Math.max(1, right - left).toFixed(1), height: PH, class: 'qr-chart-hit' }, s('title', {}, tip));
  });

  const first = markers[0];
  const lastMarker = markers[markers.length - 1];
  const at = (m) => (byQty(v) && hasValue(m.q) ? quantityText(m.q, v.r) : formatDays(m.d));
  const aria = `Gráfico de tarifa neta necesaria por ${v.unitLabel} según ${byQty(v) ? `${unitTextsOf(v.r).los} ${v.r.unitInfo.plural} ${unitTextsOf(v.r).facturados} en el mes` : 'los días de trabajo del mes'}. `
    + (markers.length > 1
      ? `Con ${at(first)} la tarifa mínima neta es ${minRate(first.floor, v.unitLabel)}; con ${at(lastMarker)} ${trendVerb(data.trend)} ${minRate(lastMarker.floor, v.unitLabel)}.`
      : `Con ${at(first)} la tarifa mínima neta es ${minRate(first.floor, v.unitLabel)}.`)
    + (commercial !== null ? ` ${commercialName(k)} neta: ${rate(commercial, v.unitLabel)}.` : '');

  return s('svg', { viewBox: `0 0 ${W} ${H}`, class: ['qr-chart-svg', narrow ? 'is-narrow' : null].filter(Boolean).join(' '), role: 'img', 'aria-label': aria, preserveAspectRatio: 'xMidYMid meet' },
    s('title', {}, byQty(v) ? `Tarifa necesaria vs ${v.r.unitInfo.plural} por mes` : 'Tarifa necesaria vs días de trabajo'),
    ...grid,
    s('line', { x1: L, x2: L + PW, y1: T + PH, y2: T + PH, class: 'qr-chart-axis' }),
    ...xTicks,
    // Eje en la unidad comercial (PLAN-2026-010): "m³ facturados por mes", "Viajes facturados por mes"…
    s('text', { x: L + PW / 2, y: H - 4, class: 'qr-chart-axis-title', 'text-anchor': 'middle' }, byQty(v) ? `${capitalizeUnitPhrase(v.r.unitInfo.plural)} ${unitTextsOf(v.r).facturados} por mes` : 'Días de trabajo por mes'),
    ...estimate,
    commercialLine,
    ...lines,
    ...dots,
    ...labelNodes,
    ...hits);
}

/**
 * Gráfico: tarifa neta necesaria (piso y margen objetivo) vs días de trabajo,
 * con la tarifa comercial neta (actividad estimada) como referencia.
 * El viewBox usa el ancho real del contenedor (ResizeObserver con debounce,
 * desconectado en la limpieza de la vista).
 */
function rateChart(v) {
  const data = chartData(v);
  if (!data) return null;
  if (data.empty) return emptyState('El gráfico aparece cuando haya costos cargados.');

  const canvas = h('div', { class: 'qr-chart-canvas' });
  let drawnWidth = 0;
  const draw = (width) => {
    const w = Math.round(Number(width));
    if (!(w > 0) || Math.abs(w - drawnWidth) < 1) return;
    drawnWidth = w;
    try {
      mount(canvas, chartSvg(v, data, w));
    } catch (error) {
      logger.warn('No se pudo dibujar el gráfico de la matriz', { message: error && error.message });
    }
  };
  // Dibujo inicial (sin ResizeObserver o antes de conocer el ancho real).
  draw(CHART_FALLBACK_WIDTH);
  if (typeof ResizeObserver === 'function') {
    // Nunca se redibuja dentro del callback del observer (cambiaría el tamaño
    // observado en el mismo ciclo): la primera medición va al próximo frame y
    // las siguientes, con debounce.
    const redraw = debounce(() => draw(canvas.clientWidth), CHART_RESIZE_DEBOUNCE_MS);
    const hasFrames = typeof requestAnimationFrame === 'function';
    let frame = null;
    let measured = false;
    const observer = new ResizeObserver(() => {
      if (!measured && hasFrames) {
        measured = true;
        frame = requestAnimationFrame(() => {
          frame = null;
          draw(canvas.clientWidth);
        });
        return;
      }
      redraw();
    });
    observer.observe(canvas);
    v.cleanups.push(() => {
      redraw.cancel();
      if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      observer.disconnect();
    });
  }
  // Al imprimir, el ancho de la hoja no es el de la pantalla: se dibuja para la hoja y se vuelve después.
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const beforePrint = () => draw(CHART_PRINT_WIDTH);
    const afterPrint = () => draw(canvas.clientWidth || CHART_FALLBACK_WIDTH);
    window.addEventListener('beforeprint', beforePrint);
    window.addEventListener('afterprint', afterPrint);
    v.cleanups.push(() => {
      window.removeEventListener('beforeprint', beforePrint);
      window.removeEventListener('afterprint', afterPrint);
    });
  }

  const unitNoun = v.r.unit === 'month' ? 'Abonos netos por mes' : `Tarifas netas por ${v.unitLabel}`;
  const key = (cls, text) => h('span', { class: 'qr-key' }, h('span', { class: ['qr-key-swatch', cls], 'aria-hidden': 'true' }), text);
  return h('figure', { class: 'qr-chart' },
    h('div', { class: 'legend qr-chart-legend' },
      key('qr-key-floor', 'Tarifa mínima neta (no perder plata)'),
      data.target !== null ? key('qr-key-target', `${sameNumber(data.target, v.k.targetMarginPct) ? 'Precio objetivo neto' : 'Tarifa neta'} (margen ${pct(data.target)})`) : null,
      data.commercial !== null ? key('qr-key-commercial', `${commercialName(v.k)} neta (con ${byQty(v) ? 'la cantidad estimada' : 'los días estimados'})`) : null),
    canvas,
    h('figcaption', { class: 'qr-note' }, `${unitNoun}. ${trendText(v, data.trend)}`));
}

function matrixRates(v, row) {
  try {
    return v.r.ctx ? requiredRatesAt(v.r.ctx, row.activeDays, []) : null;
  } catch {
    return null;
  }
}

function traceMatrixRow(v, row, rr) {
  return createTrace({
    id: 'matrix_row',
    title: `Tarifas necesarias con ${activityAt(v, row.activeDays, row.billableUnits)}`,
    formula: deductionOf(v.k).any
      ? `Tarifa necesaria(D, margen) = (Costo(D) / (1 − margen − ${deductionOf(v.k).words}) − Otros ingresos(D)) / Unidades facturables(D)`
      : 'Tarifa necesaria(D, margen) = (Costo(D) / (1 − margen) − Otros ingresos(D)) / Unidades facturables(D)',
    inputs: [
      { label: byQty(v) ? 'Días de trabajo' : 'Días de trabajo', value: row.activeDays, format: 'days' },
      { label: 'Utilización', value: row.utilizationPct, format: 'percent' },
      ...deductionOf(v.k).inputs,
      { label: 'Costo total del mes', value: row.cost, format: 'money' },
      { label: 'Otros ingresos', value: rr ? rr.otherRevenue : null, format: 'money' },
      { label: `Unidades facturables (${v.unitLabel})`, value: rr ? rr.billableUnits : null, format: 'number' },
    ],
    steps: (row.byMargin || []).map((m) => ({ label: `Tarifa neta con margen ${pct(m.marginPct)}`, value: m.netRate, format: 'moneyCeil' })),
    result: { label: 'Tarifa mínima neta (break-even)', value: row.floorNetRate, format: 'moneyCeil' },
    notes: [
      row.exceedsAvailability ? 'Estos días superan los disponibles del mes: se interpretan como trabajo de más de un mes.' : null,
      'Las tarifas mínimas se muestran redondeadas hacia arriba al peso.',
    ],
  });
}

function traceMatrixResult(v, row, ev) {
  const revenue = (ev && ev.revenue) || {};
  return createTrace({
    id: 'matrix_result',
    title: `Resultado con ${activityAt(v, row.activeDays, row.billableUnits)}`,
    formula: 'Resultado = Facturación − Costo total · Facturación = Tarifa neta × Unidades facturables + Otros ingresos · Margen = Resultado / Facturación',
    inputs: [
      { label: `${commercialName(v.k)} de lista`, value: v.k.commercialListRate, format: 'money' },
      { label: 'Descuento por tramo con estos días', value: row.tierDiscountPct, format: 'percent' },
      { label: 'Tarifa neta (después de descuentos)', value: revenue.netRate, format: 'money' },
      { label: `Unidades facturables (${v.unitLabel})`, value: revenue.billableUnits, format: 'number' },
      { label: 'Otros ingresos', value: revenue.otherRevenue, format: 'money' },
      { label: 'Costo total del mes', value: row.cost, format: 'money' },
    ],
    steps: [{ label: 'Facturación del mes', value: row.revenue, format: 'money' }],
    result: { label: 'Resultado del mes', value: row.profit, format: 'money' },
    notes: [
      hasValue(row.marginPct) ? `Margen sobre precio: ${pct(row.marginPct)}.` : 'Sin facturación no hay margen.',
      row.exceedsAvailability ? 'Estos días superan los disponibles del mes: se interpretan como trabajo de más de un mes.' : null,
    ],
  });
}

function daysCell(v, row, trace) {
  const tags = [
    row.isEstimate ? badge('estimado', 'blue') : null,
    row.exceedsAvailability ? badge('supera disponibles', 'orange', { title: 'Más días que los disponibles del mes' }) : null,
  ].filter(Boolean);
  // Por cantidad: "2.500 m³" y debajo los días de trabajo que llevan.
  const qty = byQty(v) && hasValue(row.billableUnits);
  return h('span', { class: 'qr-days-cell' },
    h('span', { class: 'qr-days-line' },
      h('span', { class: 'qr-days-num' }, qty ? quantityText(row.billableUnits, v.r) : formatDays(row.activeDays)),
      trace ? iconTraceButton(trace) : null),
    qty ? h('span', { class: 'qr-cell-sub' }, workDaysText(row.activeDays, { decimals: 2 })) : null,
    tags.length ? h('span', { class: 'qr-days-tags' }, ...tags) : null);
}

function renderMatrix(v) {
  const { r, k } = v;
  const rows = Array.isArray(r.matrix) ? r.matrix : [];
  const margins = rows.length ? (rows[0].byMargin || []).map((m) => m.marginPct) : [];
  const rateOk = hasRate(k);
  const isMonth = r.unit === 'month';
  const rowClass = (row) => [row.isEstimate ? 'row-highlight' : null, row.exceedsAvailability ? 'qr-row-exceeds' : null].filter(Boolean).join(' ') || null;
  // Un nodo por tabla (un mismo nodo no puede estar en dos lugares del DOM).
  const daysHeader = () => (byQty(v)
    ? abbrHeader(capitalizeUnitPhrase(r.unitInfo.plural), `${capitalizeUnitPhrase(r.unitInfo.plural)} ${unitTextsOf(r).facturados} por mes (y los días de trabajo que llevan)`)
    : abbrHeader('Días de trabajo', 'Días de trabajo por mes'));

  // Tabla 1: tarifas NECESARIAS (netas) por cantidad de días.
  const ratesColumns = [
    { key: 'activeDays', label: daysHeader(), className: 'qr-sticky-col', render: (row) => daysCell(v, row, traceMatrixRow(v, row, matrixRates(v, row))) },
    { key: 'utilizationPct', label: abbrHeader('Utiliz.', 'Utilización: días de trabajo sobre días disponibles del mes'), align: 'right', render: (row) => pct(row.utilizationPct, 1) },
    { key: 'floor', label: abbrHeader('Mínima neta', 'Tarifa mínima neta (break-even, después de descuentos): no perder plata', 'break-even'), align: 'right', render: (row) => ceilMoney(row.floorNetRate) },
    ...margins.map((m, idx) => ({
      key: `m${idx}`,
      label: marginHeader(v, m),
      align: 'right',
      render: (row) => ceilMoney(row.byMargin && row.byMargin[idx] ? row.byMargin[idx].netRate : null),
    })),
  ];

  // Tabla 2: qué pasa con TU tarifa comercial en cada cantidad de días.
  let resultTable = null;
  if (rateOk) {
    const evals = new Map();
    const evalOf = (row) => {
      if (!evals.has(row)) {
        let ev = null;
        try {
          ev = r.ctx ? evaluateAt(r.ctx, row.activeDays, k.commercialListRate) : null;
        } catch {
          ev = null;
        }
        evals.set(row, ev);
      }
      return evals.get(row);
    };
    const resultColumns = [
      { key: 'activeDays', label: daysHeader(), className: 'qr-sticky-col', render: (row) => daysCell(v, row, traceMatrixResult(v, row, evalOf(row))) },
      { key: 'netRate', label: abbrHeader('Tarifa neta', `${commercialName(k)} neta con esos días (después de descuentos)`), align: 'right', render: (row) => { const ev = evalOf(row); return money(ev && ev.revenue ? ev.revenue.netRate : null); } },
      { key: 'revenue', label: abbrHeader('Facturación', 'Facturación del mes'), align: 'right', render: (row) => money(row.revenue) },
      { key: 'cost', label: abbrHeader('Costo', 'Costo del mes'), align: 'right', render: (row) => money(row.cost) },
      {
        key: 'profit',
        label: abbrHeader('Resultado', 'Resultado del mes (facturación − costo)'),
        align: 'right',
        render: (row) => h('span', { class: hasValue(row.profit) ? (row.profit < -1e-6 ? 'qr-neg' : 'qr-pos') : null }, money(row.profit)),
      },
      { key: 'marginPct', label: abbrHeader('Margen', 'Margen sobre el precio de venta'), align: 'right', render: (row) => pct(row.marginPct) },
    ];
    resultTable = regionTable(v, { columns: resultColumns, rows, rowClass, caption: closedOf(v).closed ? `Resultado del mes con ${theRate(k)} según cuántos ${r.unitInfo.plural} hagas por mes` : `Resultado con ${theRate(k)} según ${byQty(v) ? `${unitTextsOf(r).los} ${r.unitInfo.plural} del mes` : 'los días de trabajo'}`, className: 'qr-matrix qr-matrix-result', emptyText: 'Sin días para evaluar.' });
  }

  let chart = null;
  try {
    chart = rateChart(v);
  } catch (error) {
    logger.warn('No se pudo dibujar el gráfico de la matriz', { message: error && error.message });
  }
  const trend = rateTrend(rows.map((row) => ({ d: row.activeDays, rate: row.floorNetRate })));
  const unitNoun = isMonth ? 'Abonos netos por mes' : `Tarifas netas por ${v.unitLabel}`;
  // La tarifa mínima del resumen es DE LISTA; la matriz muestra NETAS: se aclara para que no parezcan dos pisos distintos.
  const mr = minimumRates(v);
  const listVsNet = mr.floorNetDiffers
    ? h('p', { class: 'qr-note qr-note-key' },
      `La tarifa mínima del resumen (${minRate(mr.floorMain, v.unitLabel)}) es de lista, antes ${discountWords(v)}; acá ves la neta, lo que realmente cobrás (con ${byQty(v) ? 'la cantidad estimada' : 'los días estimados'}: ${minRate(k.floorNetRate, v.unitLabel)}).`)
    : null;
  return card(
    {
      title: byQty(v) ? `Tarifa según ${r.unitInfo.plural}` : 'Tarifa según los días trabajados',
      subtitle: byQty(v)
        ? `¿Qué tarifa necesitás según ${unitTextsOf(r).cuantos} ${r.unitInfo.plural} factures por mes? Tarifas por ${v.unitLabel}; debajo de cada cantidad, los días de trabajo que lleva.`
        : `¿Qué tarifa necesitás según cuántos días del mes trabaje y facture el equipo? ${isMonth ? 'Abonos por mes.' : `Tarifas por ${v.unitLabel}.`}`,
      className: 'qr-card qr-card-wide',
      id: v.ids.matrix,
    },
    h('h4', { class: 'qr-subhead' }, isMonth ? 'Abonos necesarios (netos)' : 'Tarifas necesarias (netas)'),
    listVsNet,
    regionTable(v, { columns: ratesColumns, rows, rowClass, caption: 'Matriz tarifa por utilización: tarifas netas necesarias', className: 'qr-matrix qr-matrix-rates', emptyText: 'Sin días para evaluar.' }),
    note(`${unitNoun}, después de descuentos y redondeadas hacia arriba. ${trendText(v, trend)} El ícono junto a cada fila muestra el cálculo.`),
    h('h4', { class: 'qr-subhead' }, rateOk ? `Resultado con ${theRate(k)} (${commercialRate(k, v.unitLabel)} de lista)` : 'Resultado con tu tarifa'),
    rateOk
      ? resultTable
      : banner('Definí una tarifa para ver facturación, resultado y margen de cada fila.', 'info'),
    rows.some((row) => row.exceedsAvailability) ? note(`Las filas marcadas "supera disponibles" tienen más días de trabajo que los disponibles del mes.`) : null,
    chart,
  );
}

// -------------------------------------------------- D. margen vs markup

/** Nota de la escalera de precios (valores del motor: markup efectivo con impuestos). */
function ladderNote(k, cost, single = false) {
  const base = `Calculado sobre el costo del ${single ? 'trabajo' : 'mes'} (${money(cost)}).`;
  if (k.targetMarginInvalid) return `${base} El margen objetivo no es válido: no hay precio objetivo.`;
  const d = deductionOf(k);
  const what = d.tv > 0
    ? `${d.t > 0 ? `${pct(d.t)} de impuestos sobre lo que facturás y ` : ''}${pct(d.tv)} de costo financiero del IVA`
    : `${pct(d.t)} de impuestos sobre lo que facturás`;
  const parts = d.tv > 0 ? (d.t > 0 ? 'costo + impuestos + costo financiero del IVA + ganancia' : 'costo + costo financiero del IVA + ganancia') : 'costo + impuestos + ganancia';
  const taxes = d.any ? ` Con ${what}, cada precio cubre ${parts}.` : '';
  const rest = d.tv > 0 ? (d.t > 0 ? 'impuestos y el costo financiero del IVA' : 'el costo financiero del IVA') : 'impuestos';
  const gain = taxes ? ` (tu ganancia es ${pct(k.targetProfitOnCostPct)} del costo; el resto del recargo son ${rest})` : '';
  return `${base}${taxes} Tu margen objetivo de ${pct(k.targetMarginPct)} equivale a un markup (recargo sobre el costo) de ${pct(k.targetMarkupPct)}${gain}.`;
}

function renderMarginMarkup(v) {
  const { r, k, settings } = v;
  const ladderBase = Array.isArray(settings.marginLadder) && settings.marginLadder.length ? settings.marginLadder : [...DEFAULT_MARGIN_LADDER];
  const margins = [...new Set([...ladderBase, k.targetMarginPct].filter((m) => isValidMarginPct(m) && m > 0))].sort((a, b) => a - b);
  // Escalera del motor: precio = costo / (1 − m − t), con impuestos y ganancia por fila.
  const ladder = priceLadder(k.totalCost, margins, r.customMarginPct, k.billingTaxPct, k.vatFinancePct);
  const cost = k.totalCost;
  const taxed = hasValue(k.billingTaxPct) && k.billingTaxPct > 0;
  const deducted = deductionOf(k).any;
  const columns = [
    { key: 'label', label: 'Nivel', render: (row) => (row.key === 'floor' ? 'Tarifa mínima (margen 0)' : marginLabel(v, row.marginPct)) },
    { key: 'marginPct', label: 'Margen (sobre precio)', align: 'right', render: (row) => pct(row.marginPct) },
    { key: 'markupPct', label: 'Markup (recargo sobre el costo)', align: 'right', render: (row) => pct(row.markupPct) },
    ...(deducted ? [{ key: 'profitOnCostPct', label: 'Ganancia sobre el costo', align: 'right', render: (row) => pct(row.profitOnCostPct) }] : []),
    { key: 'price', label: closedOf(v).single ? 'Precio necesario del trabajo' : 'Facturación mensual necesaria', align: 'right', render: (row) => money(row.price) },
    ...(taxed ? [{ key: 'billingTaxes', label: 'Impuestos sobre lo que facturás', align: 'right', render: (row) => money(row.billingTaxes) }] : []),
    ...(k.vatFinancePct > 0 ? [{ key: 'vatFinance', label: 'Costo financiero del IVA', align: 'right', render: (row) => money(row.vatFinance) }] : []),
    { key: 'gain', label: `Ganancia ${monthOrJob(v)}`, align: 'right', render: (row) => money(row.gain) },
  ];
  const exampleTrace = traceMarginVsMarkup(100, 10);
  // Ejemplo educativo (costo 100, 10 %): los números salen del motor.
  const example = {
    marginPrice: priceFromMargin(100, 10),
    marginGain: priceFromMargin(100, 10) - 100,
    markupPrice: priceFromMarkup(100, 10),
    markupGain: priceFromMarkup(100, 10) - 100,
    markupAsMargin: markupToMargin(10),
  };
  return card(
    {
      title: 'Margen vs markup',
      subtitle: 'No son lo mismo: el margen se mide sobre el precio de venta; el markup (recargo), sobre el costo.',
      className: 'qr-card',
      id: v.ids.markup,
    },
    ratesByMarginBlock(v),
    h('h4', { class: 'qr-subhead' }, closedOf(v).single ? 'Escalera de precios del trabajo por margen' : 'Escalera de precios del mes por margen'),
    h('div', { class: 'qr-split' },
      h('div', { class: 'qr-split-main' },
        cost > 0
          ? regionTable(v, { columns, rows: ladder, rowClass: (row) => (sameNumber(row.marginPct, r.targetMarginPct) ? 'row-highlight' : null), caption: 'Escalera de precios por margen', className: 'qr-ladder' })
          : emptyState('Cargá costos para ver la escalera de precios.'),
        cost > 0 ? note(ladderNote(k, cost, closedOf(v).single)) : null),
      h('aside', { class: 'qr-example' },
        h('div', { class: 'qr-example-title' }, 'Ejemplo con costo $ 100'),
        h('ul', { class: 'qr-example-list' },
          h('li', {}, h('strong', {}, 'Margen 10 %'), ` → precio ${formatMoney(example.marginPrice, { decimals: 2 })}. Ganás ${formatMoney(example.marginGain, { decimals: 2 })}, que es el 10 % del precio.`),
          h('li', {}, h('strong', {}, 'Markup 10 %'), ` → precio ${formatMoney(example.markupPrice, { decimals: 2 })}. Ganás ${formatMoney(example.markupGain, { decimals: 2 })}: el 10 % del costo, pero sólo ${pct(example.markupAsMargin)} del precio.`)),
        note('Si confundís uno con otro, cotizás por debajo del margen que buscabas.'),
        traceBtn(exampleTrace))),
  );
}

// ---------------------------------------------------- E. descuentos

function traceDiscountRow(v, row) {
  return createTrace({
    id: 'discount_tier',
    title: `Tramo ${row.label}`,
    formula: 'Tarifa neta = Tarifa de lista × (1 − descuento del tramo) × (1 − continuidad) × (1 − descuento comercial)',
    inputs: [
      { label: 'Tarifa de lista', value: row.listRate, format: 'money' },
      { label: 'Descuento del tramo', value: row.discountPct, format: 'percent' },
      { label: 'Días evaluados (peor caso del tramo)', value: row.evaluatedDays, format: 'days' },
      { label: 'Tarifa mínima neta con esos días', value: row.floorNetRate, format: 'moneyCeil' },
      { label: 'Precio objetivo neto con esos días', value: row.targetNetRate, format: 'moneyCeil' },
    ],
    steps: [
      { label: 'Resultado del mes con esos días', value: row.profit, format: 'money' },
      { label: 'Margen', value: row.marginPct, format: 'percent' },
    ],
    result: { label: 'Tarifa neta', value: row.netRate, format: 'money' },
    notes: [
      `Estado: ${discountStatus(row).text}.`,
      'Verde: la tarifa neta alcanza el precio objetivo. Naranja: cubre la tarifa mínima pero no el objetivo. Rojo: no cubre la tarifa mínima.',
    ],
  });
}

function continuityBlock(v) {
  const c = v.r.continuity || {};
  let content;
  if (!(c.discountPct > 0)) {
    content = h('p', {}, 'No hay descuento por continuidad configurado.');
  } else if (c.applies) {
    const st = DISCOUNT_STATUS[c.status] || null;
    content = h('p', {},
      `Aplica un descuento de ${pct(c.discountPct)} porque el contrato dura ${formatNumber(c.contractMonths)} meses (mínimo ${formatNumber(c.minMonths)}). `,
      st ? statusDot(st.tone, `Con la actividad estimada: ${st.text.toLowerCase()}.`) : null);
  } else {
    content = h('p', {}, `No aplica: el contrato dura ${formatNumber(c.contractMonths)} meses y el descuento de ${pct(c.discountPct)} exige al menos ${formatNumber(c.minMonths)}.`);
  }
  return h('div', { class: 'qr-continuity' }, h('h4', {}, 'Descuento por continuidad'), content);
}

function renderDiscounts(v) {
  const { r, k } = v;
  const rows = Array.isArray(r.discounts) ? r.discounts : [];
  const legend = h('div', { class: 'legend qr-legend' },
    statusDot('green', 'Verde: mantiene el margen objetivo'),
    statusDot('orange', 'Naranja: debajo del margen objetivo'),
    statusDot('red', 'Rojo: debajo de break-even (perdés plata)'));
  // Mismo texto y criterio que el editor (result-text.js): sólo se da un número si es de verdad por la actividad.
  const minActivity = minActivityNotice(r);
  let body;
  if (r.unit === 'month') {
    body = note('Con abono mensual no se aplican descuentos por cantidad de días.');
  } else if (byQty(v)) {
    body = note(`Cobrás por ${r.unitInfo.singular}: los descuentos por cantidad de días no se aplican (sólo con tarifa por día u hora).`);
  } else if (!rows.length) {
    body = emptyState(hasRate(k) ? 'No hay tramos de descuento configurados.' : 'Definí una tarifa para evaluar los descuentos por días.');
  } else {
    body = regionTable(v, {
      columns: [
        {
          key: 'label',
          label: 'Tramo',
          render: (row) => h('span', { class: 'qr-days-cell' },
            h('span', { class: 'qr-days-line' }, h('span', { class: 'qr-days-num' }, row.label), iconTraceButton(traceDiscountRow(v, row))),
            row.exceedsAvailability ? h('span', { class: 'qr-days-tags' }, badge('supera disponibles', 'orange')) : null),
        },
        { key: 'evaluatedDays', label: abbrHeader('Días eval.', 'Días evaluados: el peor caso del tramo (su primer día)', 'peor caso'), align: 'right', render: (row) => formatDays(row.evaluatedDays) },
        { key: 'discountPct', label: abbrHeader('Desc.', 'Descuento del tramo'), align: 'right', render: (row) => pct(row.discountPct) },
        { key: 'netRate', label: abbrHeader('Neta', 'Tarifa neta: tarifa de lista menos descuentos'), align: 'right', render: (row) => money(row.netRate) },
        { key: 'floorNetRate', label: abbrHeader('Mínima neta', 'Tarifa mínima neta con esos días'), align: 'right', render: (row) => ceilMoney(row.floorNetRate) },
        { key: 'targetNetRate', label: abbrHeader('Objetivo neto', 'Precio objetivo neto con esos días'), align: 'right', render: (row) => ceilMoney(row.targetNetRate) },
        { key: 'marginPct', label: abbrHeader('Margen', 'Margen sobre el precio de venta'), align: 'right', render: (row) => pct(row.marginPct) },
        {
          key: 'status',
          label: 'Estado',
          className: 'qr-status-col',
          render: (row) => {
            const st = discountStatus(row);
            return h('span', { class: 'qr-status', title: st.text }, statusDot(st.tone, st.short), h('span', { class: 'sr-only' }, `: ${st.text}`));
          },
        },
      ],
      rows,
      caption: 'Descuentos por cantidad de días',
      className: 'qr-discounts',
    });
  }
  return card(
    {
      title: 'Descuentos por días / volumen',
      subtitle: '¿Cada descuento sigue dejando ganancia? Se evalúa el peor caso de cada tramo: su primer día.',
      className: 'qr-card',
      id: v.ids.discounts,
    },
    rows.length ? legend : null,
    r.unit !== 'month' && !byQty(v) && minActivity ? banner(minActivity, 'info', { title: 'Actividad mínima.' }) : null,
    body,
    rows.length ? note(`Tarifas netas por ${v.unitLabel}. El tramo "1 día" muestra qué pasa si en el mes sólo se trabaja un día${timeBasisWithoutFixed(v.r) ? '' : ': los costos fijos recaen en ese único día'}. El ícono junto a cada tramo muestra el cálculo.`) : null,
    continuityBlock(v),
  );
}

// ---------------------------------------------------- F. sensibilidad

function sliderStateFor(quoteId) {
  const key = String(quoteId || 'sin-id');
  if (!sliderMemory.has(key)) {
    if (sliderMemory.size >= SLIDER_MEMORY_LIMIT) sliderMemory.delete(sliderMemory.keys().next().value);
    sliderMemory.set(key, { ...ZERO_DELTAS });
  }
  const state = sliderMemory.get(key);
  SENSITIVITY_VARIABLES.forEach((meta) => {
    const range = SENSITIVITY_RANGES[meta.id];
    const value = Number(state[meta.id]);
    state[meta.id] = Number.isFinite(value) && range ? Math.min(range.max, Math.max(range.min, value)) : 0;
  });
  return state;
}

const SENS_METRICS = Object.freeze([
  { key: 'totalCost', label: 'Costo del mes', kind: 'money', better: 'down' },
  { key: 'floorNetRate', label: 'Tarifa mínima neta', kind: 'rate', better: 'down' },
  { key: 'targetNetRate', label: 'Precio objetivo neto', kind: 'rate', better: 'down' },
  { key: 'marginPct', label: 'Margen', kind: 'percent', better: 'up' },
  { key: 'profit', label: 'Resultado del mes', kind: 'money', better: 'up' },
  { key: 'breakEvenDays', label: 'Días para no perder plata (break-even)', kind: 'resultDays', better: 'down' },
  { key: 'activeDays', label: 'Días de trabajo', kind: 'days', better: null },
  { key: 'revenue', label: 'Facturación del mes', kind: 'money', better: 'up' },
]);

/** Rótulo del control de actividad: por cantidad (m³, viajes…) la actividad es la cantidad del mes. */
function activityLabel(v) {
  return byQty(v) ? `Actividad (${v.r.unitInfo.plural} por mes)` : (SENSITIVITY_VARIABLES.find((m) => m.id === 'activityPct') || {}).label;
}

/** Variables de la sensibilidad con el rótulo de actividad en la unidad comercial. */
function sensVariables(v) {
  // I5: un único trabajo cerrado por tiempo usado se hace o no: no hay "más o menos actividad".
  const vars = singleTimeJob(v) ? SENSITIVITY_VARIABLES.filter((meta) => meta.id !== 'activityPct') : SENSITIVITY_VARIABLES;
  return vars.map((meta) => (meta.id === 'activityPct' ? { ...meta, label: activityLabel(v) } : meta));
}

/** ¿Precio cerrado de un solo trabajo, por tiempo usado y sin costos fijos? (I5, 2026-11-18) */
function singleTimeJob(v) {
  return closedOf(v).single && timeBasisWithoutFixed(v.r);
}

function sensValue(kind, value, unitLabel) {
  if (kind === 'money') return money(value);
  if (kind === 'rate') return minRate(value, unitLabel);
  if (kind === 'percent') return pct(value);
  if (kind === 'days') return formatDays(value);
  if (kind === 'resultDays') return resultDays(value);
  return formatNumber(value, { decimals: 2 });
}

/** Diferencia mostrada: en días de resultado (1 decimal) se resta lo que se ve, para que la cuenta cierre. */
function sensDelta(kind, value, base = null, scenario = null) {
  if (kind === 'money' || kind === 'rate') return signedMoney(value);
  if (kind === 'percent') return signedPoints(value);
  if (kind === 'days') return signedDays(value);
  if (kind === 'resultDays') {
    const shown = resultDaysDelta(base, scenario);
    return signedDays(shown === null ? value : shown);
  }
  return signed(value, (x) => formatNumber(x, { decimals: 2 }));
}

function deltaTone(better, value) {
  if (!better || !hasValue(value) || Math.abs(value) < 1e-6) return null;
  const up = value > 0;
  return (better === 'up') === up ? 'good' : 'bad';
}

/**
 * Métricas de la sensibilidad. Por cantidad (m³, viajes…; PLAN-2026-009) el
 * equilibrio y la actividad se leen en la unidad comercial (los días de
 * trabajo quedan como dato).
 */
function sensMetrics(v) {
  // Por tiempo usado sin costos fijos el break-even es siempre 0: la fila no dice nada (2026-11-18).
  const raw = timeBasisWithoutFixed(v.r) ? sensMetricsRaw(v).filter((m) => m.key !== 'breakEvenDays' && m.key !== 'breakEvenQuantity') : sensMetricsRaw(v);
  return inQuoteUnit(v, raw);
}

/**
 * N3 (verificación 2026-11): en precio cerrado de un trabajo por mes, las cifras "del mes" son
 * las del trabajo: los rótulos dicen "del trabajo". Sólo texto; los números no cambian.
 */
function jobLabel(v, label) {
  return closedOf(v).single ? String(label).replace(/ del mes\b/g, ' del trabajo') : label;
}

function inQuoteUnit(v, metrics) {
  return closedOf(v).single ? metrics.map((m) => ({ ...m, label: jobLabel(v, m.label) })) : metrics;
}

function sensMetricsRaw(v) {
  if (!byQty(v)) return SENS_METRICS;
  const Plural = capitalizeUnitPhrase(v.r.unitInfo.plural);
  return SENS_METRICS.flatMap((m) => {
    // El equilibrio se muestra redondeado hacia arriba, igual que en el resultado y en escenarios.
    if (m.key === 'breakEvenDays') return [{ key: 'breakEvenQuantity', label: `${unitTextsOf(v.r).breakEvenLabel} (break-even)`, kind: 'quantity', ceil: true, better: 'down' }];
    if (m.key === 'activeDays') return [{ key: 'billableQuantity', label: `${Plural} por mes`, kind: 'quantity', better: null }, { ...m, label: 'Días de trabajo' }];
    return [m];
  });
}

function sensitivityRows(v, res) {
  return sensMetrics(v).map((m) => {
    const base = res.base[m.key];
    const scen = res.scenario[m.key];
    const delta = res.delta[m.key];
    const tone = deltaTone(m.better, delta);
    return h('tr', { class: tone === 'bad' ? 'qr-row-bad' : null },
      h('th', { scope: 'row', class: 'qr-sens-metric' }, m.label),
      h('td', { class: 'ta-right', 'data-label': 'Base' }, m.kind === 'quantity' ? (m.ceil ? quantityCeilText(base, v.r) : quantityText(base, v.r)) : sensValue(m.kind, base, v.unitLabel)),
      h('td', { class: 'ta-right', 'data-label': 'Escenario' }, m.kind === 'quantity' ? (m.ceil ? quantityCeilText(scen, v.r) : quantityText(scen, v.r)) : sensValue(m.kind, scen, v.unitLabel)),
      h('td', { class: ['ta-right', tone ? `qr-delta-${tone}` : null], 'data-label': 'Diferencia' }, m.kind === 'quantity' ? signed(delta, (x) => quantityText(x, v.r)) : sensDelta(m.kind, delta, base, scen)));
  });
}

function sensitivityTitle(v) {
  return `Sensibilidad (con ${theRate(v.k)} fija)`;
}

function traceSensitivity(v, state, res) {
  return createTrace({
    id: 'sensitivity',
    title: sensitivityTitle(v),
    formula: 'Escenario = misma cotización con las variaciones aplicadas · la tarifa de lista se mantiene fija',
    inputs: [
      ...sensVariables(v).map((meta) => ({ label: meta.label, value: sliderText(meta, state[meta.id]), format: 'text' })),
      { label: `${commercialName(v.k)} fija (de lista)`, value: res ? res.listRate : null, format: 'money' },
    ],
    steps: res
      ? [
        { label: 'Costo total base', value: res.base.totalCost, format: 'money' },
        { label: 'Costo total escenario', value: res.scenario.totalCost, format: 'money' },
        { label: 'Resultado base', value: res.base.profit, format: 'money' },
        { label: 'Resultado escenario', value: res.scenario.profit, format: 'money' },
      ]
      : [],
    result: { label: 'Diferencia de resultado', value: res ? res.delta.profit : null, format: 'money' },
    notes: [
      'Salarios: varía básico y adicionales del personal. Combustible: precio por litro. Materiales: costo unitario.',
      'Utilización: días de trabajo (un aumento no supera los disponibles, salvo que la base ya los supere; en 0 no cambia nada). Plazo de pago: días que tarda en cobrar. Descuento comercial: puntos adicionales.',
      'Con todas las variaciones en 0 el escenario es idéntico a la base.',
    ],
  });
}

function tornado(low, high, maxAbs) {
  const bar = (value, kind) => {
    if (!hasValue(value) || !(maxAbs > 0) || Math.abs(value) < 1e-6) return h('div', { class: 'qr-tornado-row' });
    const w = Math.min(50, (Math.abs(value) / maxAbs) * 50);
    const left = value < 0 ? 50 - w : 50;
    return h('div', { class: 'qr-tornado-row' },
      h('span', { class: ['qr-tornado-bar', value < 0 ? 'is-neg' : 'is-pos', `is-${kind}`], style: { left: `${left.toFixed(2)}%`, width: `${w.toFixed(2)}%` } }));
  };
  return h('div', { class: 'qr-tornado', 'aria-hidden': 'true' }, h('span', { class: 'qr-tornado-axis' }), bar(low, 'low'), bar(high, 'high'));
}

function impactTable(v, rows) {
  const maxAbs = Math.max(0, ...rows.flatMap((row) => [row.profitDeltaLow, row.profitDeltaHigh]).filter(hasValue).map(Math.abs));
  const sorted = rows.slice().sort((a, b) => {
    const ia = Math.max(...[a.profitDeltaLow, a.profitDeltaHigh].filter(hasValue).map(Math.abs), 0);
    const ib = Math.max(...[b.profitDeltaLow, b.profitDeltaHigh].filter(hasValue).map(Math.abs), 0);
    return ib - ia;
  });
  const toneOf = (value) => (hasValue(value) && Math.abs(value) >= 1e-6 ? (value > 0 ? 'qr-delta-good' : 'qr-delta-bad') : null);
  const stepText = (row) => {
    const meta = sensVariables(v).find((m) => m.id === row.variable) || { unit: '' };
    return `± ${sliderText(meta, row.step).replace(/^\+/, '')}`;
  };
  return regionTable(v, {
    columns: [
      { key: 'label', label: 'Variable', render: (row) => (row.variable === 'activityPct' ? activityLabel(v) : row.label) },
      { key: 'step', label: abbrHeader('Variación', 'Variación evaluada'), align: 'right', render: (row) => stepText(row) },
      { key: 'low', label: abbrHeader('Si baja', 'Cambio del resultado si la variable baja'), align: 'right', render: (row) => h('span', { class: toneOf(row.profitDeltaLow) }, row.low ? signedMoney(row.profitDeltaLow) : 'No aplica') },
      { key: 'high', label: abbrHeader('Si sube', 'Cambio del resultado si la variable sube'), align: 'right', render: (row) => h('span', { class: toneOf(row.profitDeltaHigh) }, row.high ? signedMoney(row.profitDeltaHigh) : 'No aplica') },
      { key: 'bar', label: 'Impacto relativo', render: (row) => tornado(row.profitDeltaLow, row.profitDeltaHigh, maxAbs) },
    ],
    rows: sorted,
    caption: `Impacto de cada variable en el resultado ${monthOrJob(v)}`,
    className: 'qr-impact',
  });
}

function renderSensitivity(v) {
  const { q, settings, k } = v;
  const state = sliderStateFor(q.id);
  // I5: sin el control de actividad, la actividad no varía (aunque haya quedado movida de antes).
  if (singleTimeJob(v)) state.activityPct = 0;
  const tbody = h('tbody');
  const summary = h('p', { class: 'qr-sens-summary', role: 'status', 'aria-live': 'polite' });
  const activityHint = h('span', { class: 'qr-slider-extra' });
  const errorBox = banner('No se pudo recalcular el escenario con estos valores.', 'warning');
  errorBox.hidden = true;
  let lastResult = null;
  const outputs = new Map();
  const inputs = new Map();

  const recompute = () => {
    let res;
    try {
      res = runSensitivity(q, { ...state }, { settings });
    } catch (error) {
      logger.warn('No se pudo recalcular la sensibilidad', { message: error && error.message });
      errorBox.hidden = false;
      return;
    }
    errorBox.hidden = true;
    lastResult = res;
    mount(tbody, ...sensitivityRows(v, res));
    const changed = sensVariables(v).some((meta) => state[meta.id] !== 0);
    // Con todo en 0 el motor devuelve exactamente la base: se verifica en vez de suponerlo.
    const identical = sensMetrics(v).every((m) => !hasValue(res.delta[m.key]) || Math.abs(res.delta[m.key]) < 1e-6);
    let text;
    if (changed) {
      text = `Resultado del escenario: ${money(res.scenario.profit)} (${signedMoney(res.delta.profit)} contra la base).${hasValue(res.scenario.marginPct) ? ` Margen: ${pct(res.scenario.marginPct)}.` : ''}`;
    } else if (identical) {
      text = 'Mové un control para ver el impacto. Con todo en 0 el escenario es idéntico a la base.';
    } else {
      text = `Con todo en 0 el escenario difiere de la base (${signedMoney(res.delta.profit)}): revisá los datos de actividad.`;
      logger.warn('La sensibilidad sin variaciones no coincide con la base');
    }
    mount(summary, text);
    activityHint.textContent = byQty(v)
      ? `${capitalizeUnitPhrase(v.r.unitInfo.plural)} en el escenario: ${quantityText(res.scenario.billableQuantity, v.r)} (${workDaysText(res.scenario.activeDays)}).`
      : `Días de trabajo en el escenario: ${formatDays(res.scenario.activeDays)}.`;
  };
  const scheduled = debounce(recompute, SENSITIVITY_DEBOUNCE_MS);
  const trackers = new Map();
  const trackChange = (variableId) => {
    if (!trackers.has(variableId)) {
      trackers.set(variableId, debounce(() => track('scenario_changed', { variable: TRACK_VARIABLE[variableId] || 'unknown' }), TRACK_DEBOUNCE_MS));
    }
    trackers.get(variableId)();
  };
  v.cleanups.push(() => {
    scheduled.cancel();
    trackers.forEach((fn) => fn.cancel());
  });

  const sliders = sensVariables(v).map((meta) => {
    const range = SENSITIVITY_RANGES[meta.id] || { min: -50, max: 50, step: 1 };
    const id = uniqueId('qr-sens');
    const output = h('output', { class: 'qr-slider-value', for: id }, sliderText(meta, state[meta.id]));
    const input = h('input', {
      type: 'range',
      id,
      name: `qr-sens-${meta.id}`,
      min: String(range.min),
      max: String(range.max),
      step: String(range.step),
      value: String(state[meta.id]),
      class: 'qr-range',
      'aria-valuetext': sliderText(meta, state[meta.id]),
      'aria-describedby': `${id}-hint`,
      'data-what-if': 'true',
      on: {
        input: () => {
          const value = Number(input.value);
          state[meta.id] = Number.isFinite(value) ? Math.min(range.max, Math.max(range.min, value)) : 0;
          const text = sliderText(meta, state[meta.id]);
          output.textContent = text;
          input.setAttribute('aria-valuetext', text);
          scheduled();
          trackChange(meta.id);
        },
        change: () => scheduled.flush(),
      },
    });
    outputs.set(meta.id, output);
    inputs.set(meta.id, input);
    return h('div', { class: 'qr-slider' },
      h('div', { class: 'qr-slider-head' }, h('label', { class: 'field-label', for: id }, meta.label), output),
      input,
      h('div', { class: 'qr-slider-scale', 'aria-hidden': 'true' }, h('span', {}, sliderText(meta, range.min)), h('span', {}, sliderText(meta, range.max))),
      h('div', { class: 'field-hint', id: `${id}-hint` }, meta.id === 'activityPct' && byQty(v) ? `¿Y si facturás más o menos ${v.r.unitInfo.plural} en el mes? Los días de trabajo se ajustan solos.` : SLIDER_HINTS[meta.id] || '', meta.id === 'activityPct' ? ' ' : null, meta.id === 'activityPct' ? activityHint : null));
  });

  const reset = button('Restablecer', {
    variant: 'secondary',
    size: 'sm',
    onClick: () => {
      sensVariables(v).forEach((meta) => {
        state[meta.id] = 0;
        const input = inputs.get(meta.id);
        const output = outputs.get(meta.id);
        if (input) {
          input.value = '0';
          input.setAttribute('aria-valuetext', sliderText(meta, 0));
        }
        if (output) output.textContent = sliderText(meta, 0);
      });
      scheduled.cancel();
      recompute();
    },
    attrs: { 'data-what-if': 'true' },
  });

  recompute();

  let impact = null;
  try {
    impact = impactTable(v, sensitivityTable(q, { settings }));
  } catch (error) {
    logger.warn('No se pudo calcular la tabla de impacto', { message: error && error.message });
    impact = banner('No se pudo calcular la tabla de impacto.', 'warning');
  }

  const fixedRate = theRate(k);
  const FixedRate = `${fixedRate.charAt(0).toUpperCase()}${fixedRate.slice(1)}`;
  const mr = minimumRates(v);
  const netNote = mr.floorNetDiffers
    ? ` La tarifa mínima y el precio objetivo de la tabla son netos (después de descuentos); la tarifa mínima del resultado de la cotización (${minRate(mr.floorMain, v.unitLabel)}) es de lista.`
    : '';
  return card(
    {
      title: '¿Qué pasa si…? (sensibilidad)',
      subtitle: `¿Qué pasa si cambian los costos, la actividad o las condiciones? ${FixedRate} se mantiene fija para ver el impacto real. Nada de esto modifica tu cotización.`,
      actions: [lazyTraceButton(() => traceSensitivity(v, state, lastResult), sensitivityTitle(v)), reset],
      className: 'qr-card qr-card-wide',
      id: v.ids.sensitivity,
    },
    !hasRate(k) ? banner('Sin tarifa el resultado y el margen no se pueden sensibilizar: se muestran costos y tarifas necesarias.', 'info') : null,
    errorBox,
    h('div', { class: 'qr-sens' },
      h('div', { class: 'qr-sliders no-print', role: 'group', 'aria-label': 'Variables de sensibilidad' }, ...sliders),
      h('div', { class: 'qr-sens-result' },
        summary,
        scrollRegion(v, h('div', { class: 'table-wrap' },
          h('table', { class: 'table qr-sens-table' },
            h('caption', { class: 'sr-only' }, 'Comparación base contra escenario'),
            h('thead', {}, h('tr', {},
              h('th', { scope: 'col' }, 'Indicador'),
              h('th', { scope: 'col', class: 'ta-right' }, 'Base'),
              h('th', { scope: 'col', class: 'ta-right' }, 'Escenario'),
              h('th', { scope: 'col', class: 'ta-right' }, 'Diferencia'))),
            tbody)), 'Comparación base contra escenario'),
        note(`${FixedRate} (de lista) se mantiene fija para ver el impacto real de cada cambio.${netNote}`))),
    h('h4', {}, 'Impacto de cada variable por separado'),
    note(`Efecto en el resultado ${monthOrJob(v)} de mover una sola variable hacia abajo o hacia arriba (ordenado de mayor a menor impacto). En las barras, la clara es "si baja" y la fuerte "si sube"; verde mejora el resultado y rojo lo empeora.`),
    impact,
  );
}

// ------------------------------------------------------- G. escenarios

function describeScenario(deltas) {
  if (!deltas) return 'Tus datos tal como están cargados.';
  const parts = [];
  const add = (key, label, unit) => {
    if (!(key in deltas)) return;
    const value = Number(deltas[key]);
    if (!Number.isFinite(value) || value === 0) {
      if (key === 'paymentTermDays') parts.push(`${label} sin cambios`);
      return;
    }
    parts.push(`${label} ${value > 0 ? '+' : '-'}${formatNumber(Math.abs(value), { decimals: 2 })} ${unit}`);
  };
  add('activityPct', 'actividad', '%');
  add('salariesPct', 'salarios', '%');
  add('fuelPct', 'combustible', '%');
  add('materialsPct', 'materiales', '%');
  add('paymentTermDays', 'plazo de pago', 'días');
  add('commercialDiscountPct', 'descuento comercial', 'puntos');
  if (!parts.length) return 'Sin variaciones.';
  const text = parts.join(', ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

function renderScenarios(v) {
  const { q, settings } = v;
  const baseConfig = settings.scenarios || DEFAULT_SCENARIOS;
  // I5: un único trabajo cerrado por tiempo usado se hace o no: los escenarios no varían la actividad.
  const config = singleTimeJob(v)
    ? { ...baseConfig, pessimistic: { ...(baseConfig.pessimistic || {}), activityPct: 0 }, optimistic: { ...(baseConfig.optimistic || {}), activityPct: 0 } }
    : baseConfig;
  const list = runScenarios(q, { settings: config === baseConfig ? settings : { ...settings, scenarios: config } });
  const byId = Object.fromEntries(list.map((sc) => [sc.id, sc]));
  const order = ['pessimistic', 'base', 'optimistic'].filter((id) => byId[id]);
  const metrics = inQuoteUnit(v, [
    { label: 'Facturación del mes', get: (sc) => money(sc.revenue) },
    { label: 'Costo del mes', get: (sc) => money(sc.totalCost) },
    { label: 'Margen', get: (sc) => pct(sc.marginPct) },
    { label: 'Resultado', get: (sc) => h('span', { class: hasValue(sc.profit) && hasValue(sc.commercialListRate) ? (sc.profit < -1e-6 ? 'qr-neg' : 'qr-pos') : null }, money(sc.profit)) },
    ...(byQty(v) ? [{ label: `${capitalizeUnitPhrase(v.r.unitInfo.plural)} por mes`, get: (sc) => quantityText(sc.billableQuantity, v.r) }] : []),
    // I5: por tiempo usado sin costos fijos la utilización no mueve el costo.
    timeBasisWithoutFixed(v.r) ? null : { label: 'Utilización', get: (sc) => `${pct(sc.utilizationPct, 1)} (${formatDays(sc.activeDays)})` },
    { label: byQty(v) ? 'Facturación por día de trabajo' : 'Tarifa efectiva por día de trabajo', get: (sc) => money(sc.effectiveRatePerActiveDay) },
    // Por tiempo usado sin costos fijos no hay break-even que comparar (2026-11-18).
    timeBasisWithoutFixed(v.r)
      ? null
      : byQty(v)
        ? { label: `${unitTextsOf(v.r).breakEvenLabel} (break-even)`, get: (sc) => quantityCeilText(sc.breakEvenQuantity, v.r) }
        : { label: 'Días para no perder plata (break-even)', get: (sc) => resultDays(sc.breakEvenDays) },
  ].filter(Boolean));
  const tbl = scrollRegion(v, h('div', { class: 'table-wrap' },
    h('table', { class: 'table qr-scenarios' },
      h('caption', { class: 'sr-only' }, 'Escenarios pesimista, base y optimista'),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Indicador'), ...order.map((id) => h('th', { scope: 'col', class: ['ta-right', id === 'base' ? 'qr-col-base' : null] }, byId[id].label)))),
      h('tbody', {}, ...metrics.map((m) => h('tr', {},
        h('th', { scope: 'row', class: 'qr-sens-metric' }, m.label),
        ...order.map((id) => h('td', { class: ['ta-right', id === 'base' ? 'qr-col-base' : null], 'data-label': byId[id].label }, m.get(byId[id])))))))), 'Escenarios pesimista, base y optimista');
  const assumptions = h('ul', { class: 'qr-assumptions' },
    h('li', {}, h('strong', {}, 'Pesimista: '), describeScenario(config.pessimistic)),
    h('li', {}, h('strong', {}, 'Base: '), describeScenario(null)),
    h('li', {}, h('strong', {}, 'Optimista: '), describeScenario(config.optimistic)));
  const trace = createTrace({
    id: 'scenarios',
    title: 'Escenarios pesimista / base / optimista',
    formula: 'Cada escenario recalcula la cotización con sus variaciones · la tarifa de lista se mantiene fija · Tarifa efectiva = Facturación / Días de trabajo',
    inputs: order.map((id) => ({ label: byId[id].label, value: describeScenario(byId[id].deltas), format: 'text' })),
    steps: order.map((id) => ({ label: `Resultado ${byId[id].label.toLowerCase()}`, value: byId[id].profit, format: 'money' })),
    result: { label: 'Rango de resultado (optimista − pesimista)', value: byId.optimistic && byId.pessimistic ? byId.optimistic.profit - byId.pessimistic.profit : null, format: 'money' },
  });
  return card(
    {
      title: 'Escenarios pesimista, base y optimista',
      subtitle: `Qué pasa con ${theRate(v.k)}, sin cambiarla, si las cosas salen peor o mejor de lo previsto.`,
      actions: [traceBtn(trace)],
      className: 'qr-card',
      id: v.ids.scenarios,
    },
    tbl,
    h('h4', {}, 'Supuestos de cada escenario'),
    assumptions,
    note(singleTimeJob(v)
      ? 'Un trabajo se hace o no: los escenarios no cambian sus días, sólo los costos y el plazo de pago. Sin variaciones, el escenario es idéntico a la base.'
      : 'Un aumento de actividad no supera los días disponibles del mes (si la base ya los supera, no se recorta). Sin variaciones, el escenario es idéntico a la base.'),
  );
}

// ----------------------------------------- H. comparador de modelos comerciales

/** Parámetros de cada modelo: montos calibrados para el margen objetivo (mínimos → hacia arriba). */
function modelParams(params = {}, unit = null) {
  const items = [];
  // Por unidad (m³, viaje…; PLAN-2026-010): tarifa, incluidos y excedente en esa unidad.
  const u = unit ? unit.short || unit.singular : null;
  if ('availabilityFee' in params) items.push(`Abono de disponibilidad: ${ceilMoney(params.availabilityFee)} / mes`);
  if ('minimumGuarantee' in params) items.push(`${unit ? 'Facturación mínima mensual' : 'Mínimo garantizado'}: ${ceilMoney(params.minimumGuarantee)} / mes`);
  if ('packagePrice' in params) items.push(`Paquete mensual: ${ceilMoney(params.packagePrice)}`);
  if ('includedDays' in params) items.push(`Días incluidos: ${formatDays(params.includedDays)}`);
  if ('ratePerDay' in params) items.push(`Tarifa por día: ${ceilMoney(params.ratePerDay)}`);
  if ('excessRatePerDay' in params) items.push(`Excedente por día: ${ceilMoney(params.excessRatePerDay)}`);
  if ('includedUnits' in params) items.push(`${unit ? capitalizeUnitPhrase(unit.plural) : 'Unidades'} incluidos por mes: ${unit ? quantityText(params.includedUnits, { unitInfo: { ...unit, id: unit.id } }) : formatNumber(params.includedUnits)}`);
  if ('ratePerUnit' in params) items.push(`Tarifa por ${u || 'unidad'}: ${ceilMoney(params.ratePerUnit)}`);
  if ('excessRatePerUnit' in params) items.push(`Excedente por ${u || 'unidad'}: ${ceilMoney(params.excessRatePerUnit)}`);
  return items;
}

/**
 * Regla de un ítem (2026-11-18): el comparador propone modelos de dos partes (abono + tarifa,
 * take-or-pay, paquete + excedente). Una cotización nueva tiene UN solo precio: no se muestra.
 * Sólo lo ve una cotización vieja que ya cobraba un fijo por estar de guardia o un plus por llamado.
 */
export function showModelComparator(q) {
  const rules = (q && q.rules) || {};
  return Number(rules.availabilityFeeMonthly) > 0 || Number(rules.calloutFeePerActivation) > 0;
}

function renderComparator(v) {
  const { q, settings, k } = v;
  const header = {
    title: 'Comparador de modelos comerciales',
    subtitle: 'Información objetiva para decidir, no una recomendación automática.',
    className: 'qr-card qr-card-wide',
    id: v.ids.models,
  };
  if (!(k.totalCost > 0)) return card(header, emptyState('Cargá costos para comparar modelos comerciales.'));
  const cmp = compareCommercialModels(q, { settings });
  if (!cmp.models || !cmp.models.length) return card(header, emptyState(cmp.reason || 'No hay datos suficientes para comparar modelos.'));
  const trace = createTrace({
    id: 'commercial_models',
    title: 'Comparador de modelos comerciales',
    formula: 'Cada modelo se calibra para lograr el margen objetivo con la actividad estimada y se evalúa con actividad pesimista y con 0 días',
    inputs: [
      { label: 'Días de trabajo estimados', value: cmp.estimatedDays, format: 'days' },
      { label: 'Días de trabajo pesimistas', value: cmp.pessimisticDays, format: 'days' },
      { label: 'Margen objetivo', value: cmp.targetMarginPct, format: 'percent' },
      ...deductionOf(cmp).inputs,
      { label: 'Costos fijos del mes', value: k.fixedCosts, format: 'money' },
    ],
    steps: cmp.unit
      ? [
        { label: `${capitalizeUnitPhrase(cmp.unit.plural)} por día de trabajo`, value: cmp.unitsPerActiveDay, format: 'number' },
        { label: `Sólo tarifa por ${cmp.unit.singular}`, value: `Ingreso = tarifa × ${cmp.unit.plural}`, format: 'text' },
        { label: `Abono de disponibilidad + ${cmp.unit.singular}`, value: `Ingreso = abono + tarifa × ${cmp.unit.plural}`, format: 'text' },
        { label: 'Facturación mínima (take-or-pay)', value: `Ingreso = máx(mínimo, tarifa × ${cmp.unit.plural})`, format: 'text' },
        { label: 'Paquete + excedentes', value: `Ingreso = paquete + tarifa × ${cmp.unit.plural} por encima de los incluidos`, format: 'text' },
      ]
      : [
        { label: 'Sólo tarifa por día', value: 'Ingreso = tarifa × días', format: 'text' },
        { label: 'Abono de disponibilidad + día', value: 'Ingreso = abono + tarifa × días', format: 'text' },
        { label: 'Mínimo garantizado + día', value: 'Ingreso = máx(mínimo, tarifa × días)', format: 'text' },
        { label: 'Paquete + excedentes', value: 'Ingreso = paquete + tarifa × días extra', format: 'text' },
      ],
    result: { label: 'Modelos comparados', value: cmp.models.length, format: 'number' },
    notes: [
      'Riesgo alto: con actividad pesimista perdés plata. Medio: el margen pesimista cae a menos de la mitad del objetivo. Bajo: conserva al menos la mitad del margen objetivo.',
      'Ingreso mínimo asegurado: lo que facturás aunque el equipo no trabaje ningún día.',
      deductionOf(cmp).any ? `Resultado de cada modelo = ingreso × (1 − ${deductionOf(cmp).words}) − costo. El mínimo garantizado cubre los costos fijos después de ${deductionOf(cmp).tv > 0 ? 'impuestos y del costo financiero del IVA' : 'impuestos'}.` : null,
    ],
  });
  const tbl = regionTable(v, {
    columns: [
      {
        key: 'label',
        label: 'Modelo',
        render: (row) => h('div', { class: 'qr-model' }, h('strong', {}, MODEL_LABELS[row.id] || row.label), h('ul', { class: 'qr-model-params' }, ...modelParams(row.params, cmp.unit || null).map((p) => h('li', {}, p)))),
      },
      { key: 'expectedRevenue', label: abbrHeader('Ingreso esperado', 'Ingreso esperado del mes con la actividad estimada'), align: 'right', render: (row) => money(row.expectedRevenue) },
      { key: 'expectedMarginPct', label: abbrHeader('Margen', 'Margen esperado sobre el precio'), align: 'right', render: (row) => pct(row.expectedMarginPct) },
      {
        key: 'pessimisticProfit',
        label: cmp.unit
          ? abbrHeader('Pesimista', `Resultado con ${quantityText(cmp.pessimisticQuantity, v.r)} (escenario pesimista)`, quantityText(cmp.pessimisticQuantity, v.r))
          : abbrHeader('Pesimista', `Resultado con ${formatDays(cmp.pessimisticDays)} (escenario pesimista)`, formatDays(cmp.pessimisticDays)),
        align: 'right',
        render: (row) => h('span', { class: hasValue(row.pessimisticProfit) ? (row.pessimisticProfit < -1e-6 ? 'qr-neg' : 'qr-pos') : null }, money(row.pessimisticProfit)),
      },
      { key: 'minimumAssuredRevenue', label: abbrHeader('Mínimo asegurado', 'Ingreso mínimo asegurado: lo que facturás aunque no se trabaje ningún día'), align: 'right', render: (row) => money(row.minimumAssuredRevenue) },
      {
        key: 'breakEvenDays',
        label: cmp.unit
          ? abbrHeader('Break-even', `${capitalizeUnitPhrase(cmp.unit.plural)} para no perder plata (break-even) con cada modelo`)
          : abbrHeader('Break-even', 'Días para no perder plata (break-even) con cada modelo'),
        align: 'right',
        render: (row) => {
          if (!row.breakEvenReachable) return 'No se alcanza';
          if (hasValue(row.breakEvenDays) && row.breakEvenDays <= 0) {
            // Sin costos fijos no hay nada que "cubrir" (PLAN-2026-012).
            const noFixed = Boolean(v.r.model) && !(v.r.model.fixedMonthly > 0.005);
            return h('span', { class: 'qr-cell-stack', title: noFixed ? 'Sin costos fijos: desde la primera unidad hay contribución positiva.' : 'El ingreso fijo cubre los costos fijos aunque no se trabaje ningún día.' }, cmp.unit ? quantityText(0, v.r) : formatDays(0), h('span', { class: 'qr-cell-sub' }, noFixed ? 'sin costos fijos' : 'fijos cubiertos'));
          }
          if (cmp.unit) return h('span', { class: 'qr-cell-stack' }, quantityCeilText(row.breakEvenQuantity, v.r), h('span', { class: 'qr-cell-sub' }, workDaysText(row.breakEvenDays)));
          return resultDays(row.breakEvenDays);
        },
      },
      {
        key: 'risk',
        label: 'Riesgo',
        render: (row) => {
          const b = RISK_BADGE[row.risk] || { tone: 'gray', text: 'Sin datos', short: 'Sin datos' };
          return badge(b.short || b.text, b.tone, { title: b.text });
        },
      },
    ],
    rows: cmp.models,
    caption: 'Comparación de modelos comerciales',
    className: 'qr-models',
  });
  // Por qué el break-even de los modelos difiere del de la cotización (la causa según el caso; sin nota si coincide).
  const beText = comparatorNote(v.r, cmp.models, { roundingStep: nonNegativeOrNull(q.pricing && q.pricing.roundingStep) });
  const beNote = beText ? ` ${beText}` : '';
  return card({ ...header, actions: [traceBtn(trace)] },
    tbl,
    cmp.unit
      ? note(`Todos los modelos están expresados por ${cmp.unit.singular} y calibrados para lograr ${pct(cmp.targetMarginPct)} de margen con ${quantityText(cmp.estimatedQuantity, v.r)} por mes (${workDaysText(cmp.estimatedDays)}). El escenario pesimista usa ${quantityText(cmp.pessimisticQuantity, v.r)}.${beNote}`)
      : note(`Todos los modelos están calibrados por día de trabajo para lograr ${pct(cmp.targetMarginPct)} de margen con ${formatDays(cmp.estimatedDays)}${v.r.unit !== 'day' ? ' (aunque cotices por ' + v.unitLabel + ')' : ''}. El escenario pesimista usa ${formatDays(cmp.pessimisticDays)}.${beNote}`));
}

// ------------------------------------------------------- I. completitud

function renderCompleteness(v) {
  const { r, q } = v;
  const c = r.completeness || { scorePct: 0, items: [] };
  const tone = completenessTone(c.scorePct);
  const order = { missing: 0, warning: 1, ok: 2 };
  // Críticos primero (cambian el costo o el precio), después "para revisar" (PLAN-2026-010).
  const rank = (i) => (i.severity === 'critical' ? 0 : 1);
  const items = (c.items || []).filter((i) => i.status in order).slice().sort((a, b) => rank(a) - rank(b) || order[a.status] - order[b.status]);
  const pendingCount = items.filter((i) => i.status !== 'ok').length;
  const SEVERITY_TEXT = { critical: 'Crítico', review: 'Revisar' };
  const list = h('ul', { class: 'qr-checklist' }, ...items.map((item) => {
    const sev = SEVERITY_TEXT[item.severity];
    return h('li', { class: ['qr-check', `qr-check-${item.status}`, item.severity ? `qr-check-${item.severity}` : null] },
      h('div', { class: 'qr-check-main' },
        h('span', { class: 'qr-check-head' },
          statusDot(item.color || 'gray', item.label),
          sev ? h('span', { class: ['qr-sev', `qr-sev-${item.severity}`] }, sev) : null),
        h('span', { class: 'qr-check-msg' }, item.message)),
      item.status !== 'ok' ? pendingLink(q, item) : null);
  }));
  // Informativos: no restan puntaje ni son pendientes; se muestran aparte.
  const notices = Array.isArray(c.notices) ? c.notices : [];
  const noticeBlock = notices.length
    ? h('div', { class: 'qr-notices' },
      h('h4', { class: 'qr-subhead' }, notices.some((n) => n.severity === 'warning') ? 'Para tener en cuenta' : 'Para tener en cuenta (informativo)'),
      h('ul', { class: 'qr-checklist' }, ...notices.map((n) => h('li', { class: ['qr-check', n.severity === 'warning' ? 'qr-check-review' : 'qr-check-info'] },
        h('div', { class: 'qr-check-main' },
          h('span', { class: 'qr-check-head' }, statusDot(n.severity === 'warning' ? 'orange' : 'gray', n.label), h('span', { class: ['qr-sev', n.severity === 'warning' ? 'qr-sev-review' : 'qr-sev-info'] }, n.severity === 'warning' ? 'Revisar' : 'Info')),
          h('span', { class: 'qr-check-msg' }, n.message)),
        n.focus ? pendingLink(q, n) : stepLink(q, n.step || 'equipment')))))
    : null;
  return card(
    {
      title: 'Costos cargados',
      subtitle: '¿Te olvidaste de algún costo? Controles automáticos sobre lo que suele quedar afuera (completitud).',
      actions: [traceBtn(traceCompleteness(v))],
      className: 'qr-card',
      id: v.ids.completeness,
    },
    h('div', { class: 'qr-score' },
      h('div', { class: ['qr-score-value', `qr-tone-${tone}`] }, pct(c.scorePct, 0)),
      h('div', { class: 'qr-score-bar' },
        progressBar(c.scorePct, tone, { label: 'Costos cargados' }),
        h('div', { class: 'qr-score-text' }, pendingCount
          ? `${formatNumber(pendingCount)} ${pendingCount === 1 ? 'punto pendiente' : 'puntos pendientes'} de revisar${c.critical > 0 ? ` (${formatNumber(c.critical)} ${c.critical === 1 ? 'crítico' : 'críticos'})` : ''}.`
          : 'No hay pendientes: la cotización está completa.'))),
    // Decisión UX-3: la demo deja a propósito puntos para revisar (didácticos); otros ejemplos, una nota neutra.
    (() => {
      const text = completenessExampleNote({ quoteId: q.id, illustrative: Boolean(v.ill && v.ill.quote), pendingCount });
      return text ? note(text) : null;
    })(),
    list,
    noticeBlock,
  );
}

// --------------------------------------------------- E. reglas comerciales

/**
 * Reglas comerciales cargadas (sólo las que aplican) y cuánto suman en el
 * mes con la actividad estimada. Sólo presenta lo que ya normaliza y calcula
 * el motor (r.ctx, r.estimate): no recalcula nada.
 */
function rulesSummary(v) {
  const { q, r } = v;
  const T = termsOfResult(r);
  let rules;
  try {
    rules = normalizeRules(q.rules || {});
  } catch (error) {
    logger.warn('No se pudieron leer las reglas comerciales', { message: error && error.message });
    return null;
  }
  const revenue = (r.estimate && r.estimate.revenue) || {};
  const comps = revenue.components || {};
  const adds = (value) => (hasValue(value) && value > 0 ? ` Suma ${money(value)} por mes.` : '');
  const isMonth = r.unit === 'month';
  const items = [];
  if (rules.availabilityFeeMonthly > 0) {
    items.push([GUARD_FEE_LABEL, `${money(rules.availabilityFeeMonthly)} por mes, se trabaje o no.`]);
  }
  if (rules.minimumMonthlyGuarantee > 0) {
    const topUp = revenue.guaranteeTopUp;
    items.push(['Mínimo mensual garantizado', `${money(rules.minimumMonthlyGuarantee)} por mes.${hasValue(topUp) && topUp > 0 ? ` Con la actividad estimada completa ${money(topUp)}.` : ''}`]);
  } else if (rules.minimumGuaranteeUnits > 0) {
    // Mínimo en unidades (B-3): N unidades por mes a la tarifa neta (el motor ya lo valorizó).
    const topUp = revenue.guaranteeTopUp;
    const n = rules.minimumGuaranteeUnits;
    const u = r.unitInfo || {};
    const word = Math.abs(n - 1) < 1e-9 ? u.singular || 'unidad' : u.plural || 'unidades';
    items.push(['Mínimo mensual garantizado', `${formatNumber(n, { decimals: 2 })} ${word} por mes a la tarifa (${money(revenue.guarantee)} con la tarifa de esta cotización).${hasValue(topUp) && topUp > 0 ? ` Con la actividad estimada completa ${money(topUp)}.` : ''}`]);
  }
  if (!isMonth && r.unit !== 'event' && rules.minimumCallUnits > 0) {
    let units;
    if (r.unit === 'hour') units = `${formatNumber(rules.minimumCallUnits, { decimals: 2 })} ${Math.abs(rules.minimumCallUnits - 1) < 1e-9 ? 'hora' : 'horas'}`;
    else if (r.unit === 'quantity') units = quantityText(rules.minimumCallUnits, r);
    else units = formatDays(rules.minimumCallUnits);
    items.push([`Mínimo ${T.per} (minimum call)`, `Se facturan al menos ${units} ${T.per}, aunque se trabaje menos.`]);
  }
  if (rules.calloutFeePerActivation > 0) {
    items.push([`Plus por cada ${T.one}`, `${money(rules.calloutFeePerActivation)} ${T.per}.${adds(comps.callout)}`]);
  }
  if (rules.mobilizationFeePerActivation > 0) {
    items.push(['Movilización', `${money(rules.mobilizationFeePerActivation)} ${T.per}.${adds(comps.mobilization)}`]);
  }
  if (rules.extraKmRate > 0) {
    items.push(['Km adicionales', `${rate(rules.extraKmRate, 'km')} desde los ${formatNumber(rules.includedKmPerActivation, { decimals: 1 })} km incluidos ${T.per}.${adds(comps.extraKm)}`]);
  }
  if (rules.standbyDaysPerMonth > 0 && rules.standbyRatePerDay > 0) {
    items.push(['Equipo en espera (standby)', `${formatDays(rules.standbyDaysPerMonth)} por mes a ${rate(rules.standbyRatePerDay, 'día')}.${adds(comps.standby)}`]);
  }
  const materialsBilled = (comps.materialsFixed || 0) + (comps.materialsVariable || 0);
  if (r.ctx && r.ctx.materialsResale) {
    items.push(['Materiales facturados aparte', `A su costo más el markup de reventa de cada material.${adds(materialsBilled)}`]);
  }
  // Adicionales cobrados aparte (PLAN-2026-018): uno por fila, como en la planilla.
  ((r.extras && r.extras.lines) || []).filter((x) => x.quantity > 0).forEach((x) => {
    const price = x.price !== null ? `${formatMoney(x.price)} por ${x.unitName}${x.priceSource === 'suggested' ? ' (sugerido)' : ''}` : 'sin precio';
    items.push([`Adicional: ${x.label}`, `${formatNumber(x.quantity, { decimals: 2 })} por mes × ${price}.${adds(x.revenue)}`]);
  });
  const commercialDiscount = r.ctx && hasValue(r.ctx.commercialDiscountPct) ? Math.min(r.ctx.commercialDiscountPct, 100) : 0;
  if (commercialDiscount > 0) {
    items.push(['Descuento comercial', `${pct(commercialDiscount)} sobre la tarifa de lista.`]);
  }
  // Sólo cuentan los tramos que de verdad descuentan (los de 0 % no son un descuento).
  const tiersWithDiscount = isMonth || byQty(v) ? 0 : rules.volumeTiers.filter((t) => t.discountPct > 0).length;
  if (tiersWithDiscount > 0) {
    items.push(['Descuentos por días', `${formatNumber(tiersWithDiscount)} ${tiersWithDiscount === 1 ? 'tramo con descuento' : 'tramos con descuento'} según los días trabajados (detalle abajo).`]);
  }
  if (rules.continuityDiscountPct > 0) {
    items.push(['Descuento por continuidad', `${pct(rules.continuityDiscountPct)} con contratos de ${formatNumber(rules.continuityMinMonths)} meses o más.`]);
  }
  return h('div', { class: 'qr-rules', id: v.ids.rules },
    h('h4', { class: 'qr-subhead' }, 'Cómo se factura el servicio'),
    items.length
      ? h('dl', { class: 'qr-rules-list' }, ...items.map(([term, desc]) => h('div', { class: 'qr-rules-item' }, h('dt', {}, term), h('dd', {}, desc))))
      : note(byQty(v) ? `No hay reglas comerciales especiales: se factura la tarifa por cada ${r.unitInfo.singular}.` : 'No hay reglas comerciales especiales: se factura la tarifa por las unidades trabajadas.'),
    revenueCompositionBlock(v, revenue, T),
    h('p', { class: 'qr-rules-edit no-print' }, stepLink(q, 'margin', 'Editar reglas comerciales')));
}

/**
 * Cómo se compone la facturación del mes (ECO-01, H-02): cada componente que suma, el ajuste
 * por mínimo garantizado y el total, con los valores del motor (revenueComposition). Con
 * abono mensual + abono de disponibilidad, el aviso crítico va acá también.
 */
function revenueCompositionBlock(v, revenue, T) {
  const { r } = v;
  const c = revenueComposition(revenue);
  if (!(c.total > 0) || !c.rows.length) return null;
  const units = hasValue(revenue.billableUnits) ? (r.unit === 'quantity' ? quantityText(revenue.billableUnits, r) : `${formatNumber(revenue.billableUnits, { decimals: 2 })} ${r.unitInfo.plural || 'unidades'}`) : null;
  const labels = {
    base: r.unit === 'month' ? 'Abono mensual (la tarifa)' : `Tarifa${units ? ` × ${units}` : ''}`,
    availabilityFee: GUARD_FEE_LABEL,
    callout: `Plus por cada ${T.one}`,
    mobilization: 'Movilización',
    extraKm: 'Km adicionales',
    standby: 'Equipo en espera',
    materials: 'Materiales facturados aparte',
    overtime: 'Horas extra facturadas aparte',
    extras: 'Adicionales cobrados aparte',
    guaranteeTopUp: 'Ajuste al mínimo mensual garantizado',
  };
  const overlap = ((r.completeness && r.completeness.pending) || []).find((x) => x.id === 'monthly_fee_overlap');
  return h('div', { class: 'qr-revenue-composition' },
    h('h4', { class: 'qr-subhead' }, 'Cómo se compone la facturación del mes'),
    overlap ? h('div', { class: 'banner banner-danger', role: 'alert' }, h('div', {}, h('strong', {}, 'Dos abonos por mes. '), overlap.message)) : null,
    h('dl', { class: 'qr-rules-list' },
      ...c.rows.map((row) => h('div', { class: 'qr-rules-item' }, h('dt', {}, labels[row.id] || row.id), h('dd', { class: 'mono' }, money(row.amount)))),
      h('div', { class: 'qr-rules-item is-total' }, h('dt', {}, 'Facturación del mes (sin IVA)'), h('dd', { class: 'mono' }, h('strong', {}, money(c.total))))),
    note('Con la actividad estimada. Son los mismos números que usa el resultado: no se recalcula nada.'));
}

function renderCommercialRules(v) {
  const equivalents = equivalentsBlock(v);
  return [
    safeSection('Reglas comerciales', () => rulesSummary(v)),
    equivalents || note('Las equivalencias ($ por hora, por día y por mes) aparecen cuando haya una tarifa.'),
    safeSection('Descuentos por días / volumen', () => renderDiscounts(v)),
  ].filter(Boolean);
}

// ----------------------------------------------- A. ver cálculo completo

/** Todas las trazas de la cotización, en el orden en que se lee el resultado. */
function traceIndexItems(v) {
  const { r, k } = v;
  const t = r.traces || {};
  const rateOk = hasRate(k);
  const list = [];
  const safe = (fn) => {
    try {
      return fn();
    } catch (error) {
      logger.warn('No se pudo armar el detalle de un cálculo', { message: error && error.message });
      return null;
    }
  };
  const add = (trace) => {
    if (trace && trace.title && !list.includes(trace)) list.push(trace);
  };
  add(costTrace(v));
  add(ceilTrace(t.floorRate));
  add(ceilTrace(t.targetRate));
  if (hasValue(k.suggestedListRate) && k.suggestedListRate > 0) add(safe(() => traceSuggested(v)));
  if (rateOk) add(safe(() => traceCommercial(v)));
  add(t.expectedResult);
  add(safe(() => traceMargin(v)));
  if (r.unit === 'month') {
    if (rateOk) {
      const cap = monthlyCap(v, k.commercialListRate, 0);
      const capTarget = monthlyCap(v, k.commercialListRate, k.targetMarginPct);
      if (cap) add(safe(() => traceMonthlyCap(v, cap)));
      if (capTarget && capTarget.marginPct > 0) add(safe(() => traceMonthlyCap(v, capTarget)));
    }
  } else {
    if (!timeBasisWithoutFixed(r)) add(t.breakEven);
    if (rateOk) {
      if (!timeBasisWithoutFixed(r)) add(safe(() => traceTargetMarginDays(v)));
      add(safe(() => traceContribution(v)));
    }
  }
  if (rateOk) add(safe(() => traceEquivalents(v)));
  add(t.financialCost);
  add(t.logistics);
  add(safe(() => traceCompleteness(v)));
  // Trazas que el motor agregue en el futuro también aparecen acá.
  const known = new Set(['totalCost', 'floorRate', 'targetRate', 'expectedResult', 'breakEven', 'financialCost', 'logistics']);
  // I5: por tiempo usado sin costos fijos no hay días para el margen objetivo.
  if (timeBasisWithoutFixed(r)) known.add('targetMarginDays');
  Object.entries(t).forEach(([key, trace]) => {
    if (!known.has(key)) add(trace);
  });
  const example = safe(() => traceMarginVsMarkup(100, 10));
  if (example) add({ ...example, title: `${example.title} (ejemplo con costo $ 100)` });
  return list;
}

function renderTraceIndex(v) {
  const items = traceIndexItems(v);
  return card(
    {
      title: 'Cada fórmula, paso a paso',
      subtitle: 'Todos los cálculos de esta cotización: fórmula, datos de entrada y resultado. Nada es un número mágico.',
      className: 'qr-card',
      id: v.ids.traces,
    },
    h('ul', { class: 'qr-trace-list' }, ...items.map((trace) => {
      const res = trace.result || null;
      const showLabel = res && res.label && res.label !== trace.title;
      return h('li', { class: 'qr-trace-row' },
        h('span', { class: 'qr-trace-title' },
          trace.title,
          showLabel ? h('span', { class: 'qr-trace-sub' }, `Resultado: ${res.label}`) : null),
        h('span', { class: 'qr-trace-value' }, res ? formatValue(res.value, res.format, res.unit) : EMPTY),
        traceBtn(trace));
    })),
  );
}

// ------------------------------------------------------- 2. Profundizá

function openStateFor(quoteId) {
  const key = String(quoteId || 'sin-id');
  if (!openMemory.has(key)) {
    if (openMemory.size >= OPEN_MEMORY_LIMIT) openMemory.delete(openMemory.keys().next().value);
    openMemory.set(key, new Set());
  }
  return openMemory.get(key);
}

function scenarioScreenHref(q) {
  return q && q.id ? `#/escenarios/${encodeURIComponent(String(q.id))}` : null;
}

function analysisSections(v) {
  return [
    safeSection('Sensibilidad', () => renderSensitivity(v)),
    FEATURES.scenarios ? safeSection('Escenarios', () => renderScenarios(v)) : null,
    FEATURES.commercialModelComparator && showModelComparator(v.q) ? safeSection('Comparador de modelos comerciales', () => renderComparator(v)) : null,
  ].filter(Boolean);
}

function scenarioIntro(v) {
  const href = scenarioScreenHref(v.q);
  return h('div', { class: 'qr-deep-intro' },
    h('p', {}, 'Probá qué pasa si cambian los costos, los días de trabajo o las condiciones. Nada de esto modifica tu cotización.'),
    href ? h('span', { class: 'no-print' }, linkButton('Abrir en pantalla completa', href, { variant: 'link', size: 'sm', iconAfter: 'arrowRight' })) : null);
}

/** Aviso en el título de "Ver reglas comerciales": descuentos que hacen perder plata o bajan del objetivo. */
function rulesBadge(v) {
  // Sólo tramos con descuento > 0 % y continuidad (criterio único en result-text.js, igual que el editor).
  const alert = discountAlert(v.r);
  return alert ? badge(alert.text, alert.tone, { title: alert.title }) : null;
}

/** Aviso en el título de "¿Te falta cargar algo?": controles pendientes. */
function economicBaseBadge(v) {
  const info = v.r.economicBase;
  const n = info && Array.isArray(info.warnings) ? info.warnings.length : 0;
  return n ? badge(noticeCount(n), 'orange', { title: `${noticeCount(n)} sobre las fechas base de los valores` }) : null;
}

/**
 * Base económica de la oferta (PLAN-2026-005): base general, base por rubro,
 * advertencias, tipos de cambio usados y, si hay equipos o servicios
 * externos, costo económico vs salida de caja vs crédito fiscal.
 */
function renderEconomicBase(v) {
  const q = v.q;
  const k = v.k;
  const rates = (Array.isArray(q.exchangeRates) ? q.exchangeRates : []).filter((r) => r && r.currency);
  const currency = (v.r.model && v.r.model.currency && v.r.model.currency.code) || q.currency || 'ARS';
  const external = Array.isArray(v.r.model && v.r.model.external) ? v.r.model.external : [];
  return card(
    { title: 'Base económica de la oferta', subtitle: `Con qué valores, de qué fecha y en qué moneda se calculó esta oferta (${currency}). La cotización guarda sus valores: si después cambian en Recursos, el editor te avisa y vos decidís si actualizarlos.` },
    economicBaseSummary(v.r.economicBase),
    rates.length
      ? h('div', { class: 'stack' },
        h('h4', { class: 'qr-sub-title' }, 'Tipos de cambio de esta cotización'),
        h('ul', { class: 'qr-plain-list' }, ...rates.map((r) => h('li', {}, `1 ${r.currency} = ${isFiniteNumber(Number(r.rate)) && Number(r.rate) > 0 ? formatMoney(Number(r.rate)) : 'sin cargar'} · ${baseText(r.base)}`))))
      : null,
    external.length
      ? h('div', { class: 'stack' },
        h('h4', { class: 'qr-sub-title' }, 'Equipos y servicios externos en el mes'),
        h('dl', { class: 'qr-stats qr-stats-3' },
          statItem({ label: 'Costo económico (en el costo)', value: formatMoney(k.externalMonthly), hint: 'Neto + IVA que no recuperás + cargos no recuperables.' }),
          statItem({ label: 'Salida de caja con impuestos', value: formatMoney(k.externalCashMonthly), hint: 'Lo que pagás al proveedor (neto + IVA + percepciones): es lo que se financia hasta cobrar.' }),
          statItem({ label: 'Crédito fiscal (no es costo)', value: formatMoney(k.externalTaxCreditMonthly), hint: 'IVA que recuperás + percepciones: caja que adelantás.' })),
        note('Ganancias no se carga como % sobre los alquileres y el IIBB del proveedor ya está en su precio: el tuyo se calcula sobre tu facturación.'))
      : null,
  );
}

function completenessBadge(v) {
  const items = (v.r.completeness && v.r.completeness.items) || [];
  const missing = items.filter((i) => i.status === 'missing').length;
  const pending = missing + items.filter((i) => i.status === 'warning').length;
  if (!pending) return null;
  return badge(noticeCount(pending), (v.r.completeness && v.r.completeness.critical > 0) ? 'red' : 'orange', { title: `${noticeCount(pending)}: costos que suelen olvidarse y conviene revisar` });
}

function deepDefinitions(v) {
  return [
    {
      key: 'compose',
      summary: '¿Cómo se forma tu precio?',
      hint: 'Costo, impuestos sobre la facturación y ganancia, en % del precio.',
      build: () => [safeSection('¿Cómo se forma tu precio?', () => renderPriceComposition(v))],
    },
    {
      key: 'eecc',
      summary: '¿En qué se va el costo?',
      hint: `Los rubros del costo ${closedOf(v).single ? 'del trabajo' : perBilledUnitAmount(v.r, v.q, v.k.totalCost) !== null ? `por ${unitNoun(v)}` : 'del mes'} y la estructura de costos completa.`,
      build: () => {
        const e = v.r.eecc || {};
        const breakdown = safeSection('¿En qué se va el costo?', () => renderCostBreakdown(v));
        // Sin costos, el aviso de la vista simple alcanza (la EECC repetiría el mismo vacío).
        // El personal del servicio ("3 personas…") vive acá, no suelto en la carilla (tanda novato).
        const staff = safeSection('Personal', () => staffBlock(v));
        return [breakdown, staff, hasValue(e.total) && e.total > 0 ? safeSection('Estructura de costos (EECC)', () => renderCostStructure(v)) : null].filter(Boolean);
      },
    },
    {
      key: 'base',
      advanced: true,
      summary: '¿De qué fecha son los valores?',
      hint: '¿De qué mes son los valores? Bases por rubro, tipos de cambio y equipos externos (costo, caja y crédito fiscal).',
      badge: economicBaseBadge(v),
      build: () => [safeSection('Base económica de la oferta', () => renderEconomicBase(v))],
    },
    {
      key: 'appropriation',
      advanced: true,
      summary: v.composition && v.composition.contract && v.composition.contract.mode === 'closed' ? 'Ver reparto del precio y total del trabajo' : 'Ver reparto de la tarifa y total del contrato',
      hint: v.composition && v.composition.contract && v.composition.contract.mode === 'closed'
        ? 'Cuánto de cada $ del precio va a cada rubro, a impuestos y a ganancia; y el total del trabajo.'
        : v.r.ctx && v.r.ctx.contractMonths > 0
        ? `Cuánto de cada $ de tarifa va a cada rubro, a impuestos y a ganancia; y el total de los ${formatNumber(v.r.ctx.contractMonths)} meses de contrato.`
        : 'Cuánto de cada $ de tarifa va a cada rubro, a impuestos y a ganancia; y el total del contrato.',
      build: () => [safeSection('Apropiación', () => renderAppropriation(v))],
    },
    // I5: por tiempo usado sin costos fijos la tarifa no cambia con los días trabajados: la tabla no se muestra.
    timeBasisWithoutFixed(v.r) ? null : {
      key: 'matrix',
      // En precio cerrado "según los trabajos del mes" es análisis, no la respuesta: va adentro.
      advanced: closedOf(v).closed,
      summary: byQty(v) ? `Tarifa según ${unitTextsOf(v.r).los} ${v.r.unitInfo.plural} del mes` : 'Tarifa según días trabajados',
      hint: byQty(v)
        ? `¿Qué tarifa necesitás si facturás más o menos ${v.r.unitInfo.plural}? Matriz y gráfico.`
        : '¿Qué tarifa necesitás si trabajás más o menos días? Tabla y gráfico.',
      build: () => [safeSection('Tarifa según los días trabajados', () => renderMatrix(v))],
    },
    {
      key: 'scenarios',
      advanced: true,
      summary: 'Analizar escenarios',
      hint: '¿Qué pasa si…? Sensibilidad, escenarios pesimista / base / optimista y modelos comerciales.',
      build: () => [scenarioIntro(v), ...analysisSections(v)],
    },
    {
      key: 'rules',
      advanced: true,
      summary: 'Ver reglas comerciales',
      hint: byQty(v) ? 'Cómo se factura, equivalencias de la tarifa y descuentos por continuidad.' : 'Cómo se factura, equivalencias de la tarifa y descuentos por días o continuidad.',
      badge: rulesBadge(v),
      build: () => renderCommercialRules(v),
    },
    {
      key: 'markup',
      advanced: true,
      summary: 'Margen y recargo',
      hint: 'Tarifas por nivel de margen y por qué el margen no es lo mismo que el markup.',
      build: () => [safeSection('Margen vs markup', () => renderMarginMarkup(v))],
    },
    {
      key: 'completeness',
      summary: '¿Te falta cargar algo?',
      hint: 'Controles automáticos de los costos que suelen olvidarse.',
      badge: completenessBadge(v),
      build: () => [safeSection('Costos cargados', () => renderCompleteness(v))],
    },
    {
      key: 'traces',
      advanced: true,
      summary: 'Ver cálculo completo',
      hint: timeBasisWithoutFixed(v.r)
        ? 'Todos los indicadores (costo, tarifas, margen, contribución…) y cada fórmula.'
        : byQty(v)
        ? `Todos los indicadores (${v.r.unitInfo.plural} para el margen objetivo, contribución, cantidad de equilibrio…) y cada fórmula.`
        : 'Todos los indicadores (días para el margen objetivo, contribución por día, break-even…) y cada fórmula.',
      build: () => [safeSection('Todos los indicadores', () => renderResultDetail(v)), safeSection('Cada fórmula, paso a paso', () => renderTraceIndex(v)), safeSection('Los números cierran', () => renderChecks(v))],
    },
  ].filter(Boolean);
}

/**
 * Desplegables "Profundizá": cerrados por defecto (salvo los que el usuario
 * dejó abiertos en esta pestaña) y dibujados recién al abrirlos.
 * @returns {{ node: HTMLElement, items: Array<{ key: string, el: HTMLDetailsElement, render: Function }> }}
 */
/** Los desplegables que quedan a la vista, en este orden (tanda novato); el resto va en "Análisis avanzado". */
const DEEP_VISIBLE_ORDER = Object.freeze(['compose', 'eecc', 'completeness', 'matrix']);

function renderDeep(v, remembered) {
  const defs = deepDefinitions(v);
  const rank = (def) => {
    const i = DEEP_VISIBLE_ORDER.indexOf(def.key);
    return i < 0 ? DEEP_VISIBLE_ORDER.length : i;
  };
  const ordered = [...defs.filter((d) => !d.advanced).sort((a, b) => rank(a) - rank(b)), ...defs.filter((d) => d.advanced)];
  const items = ordered.map((def) => {
    let rendered = false;
    let body = null;
    const render = () => {
      if (rendered || !body) return;
      rendered = true;
      let nodes;
      try {
        nodes = def.build();
      } catch (error) {
        nodes = [sectionError(def.summary, error)];
      }
      mount(body, ...nodes);
    };
    const el = disclosure({
      summary: def.summary,
      hint: def.hint,
      badge: def.badge || null,
      open: remembered.has(def.key),
      id: v.ids[`deep_${def.key}`],
      className: 'qr-deep-item',
      onToggle: (open) => {
        if (open) {
          render();
          remembered.add(def.key);
        } else {
          remembered.delete(def.key);
        }
      },
    });
    el.dataset.section = def.key;
    body = el.querySelector('.disclosure-body');
    if (el.open) render();
    return { key: def.key, el, render, advanced: Boolean(def.advanced) };
  });
  const visible = items.filter((it) => !it.advanced);
  const inner = items.filter((it) => it.advanced);
  // Un único plegable con el análisis avanzado (escenarios, reglas, margen, reparto, fechas, cálculo completo).
  const advancedEl = inner.length
    ? disclosure({
      summary: 'Análisis avanzado',
      hint: 'Escenarios, reglas comerciales, margen y recargo, reparto y total, fecha de los valores y el cálculo completo.',
      badge: advancedBadge(inner),
      open: remembered.has('advanced'),
      id: v.ids.deep_advanced,
      className: 'qr-deep-item qr-deep-advanced',
      onToggle: (open) => {
        if (open) remembered.add('advanced');
        else remembered.delete('advanced');
      },
    }, h('div', { class: 'disclosure-list qr-deep-list' }, ...inner.map((it) => it.el)))
    : null;
  if (advancedEl) advancedEl.dataset.section = 'advanced';
  const titleId = uniqueId('qr-deep-title');
  const node = h('section', { class: 'qr-deep', 'aria-labelledby': titleId },
    h('div', { class: 'qr-section-head' },
      h('h3', { class: 'qr-section-title', id: titleId }, 'Ver el detalle')),
    h('div', { class: 'disclosure-list qr-deep-list' }, ...visible.map((it) => it.el), advancedEl));
  // El plegable contenedor también se abre al imprimir (va primero: después se dibujan los de adentro).
  const all = advancedEl ? [{ key: 'advanced', el: advancedEl, render: () => {}, advanced: false }, ...items] : items;
  return { node, items: all };
}

/** Aviso en "Análisis avanzado": cuántos avisos hay adentro (las insignias de cada sección siguen ahí). */
function advancedBadge(inner) {
  const flagged = inner.filter((it) => it.el.querySelector(':scope > summary .badge')).length;
  return flagged ? badge('Con avisos', 'orange', { title: flagged === 1 ? '1 sección con avisos' : `${flagged} secciones con avisos` }) : null;
}

/**
 * Al imprimir se abren (y dibujan) todos los desplegables; después vuelven
 * a como estaban. (CSS @media print no puede abrir un <details>.)
 */
function printAllSections(v, getItems) {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  let saved = null;
  const beforePrint = () => {
    const items = getItems();
    // Dos "beforeprint" seguidos (sin "afterprint" en el medio) no pisan el estado guardado.
    if (!saved) saved = items.map((it) => it.el.open);
    items.forEach((it) => {
      it.render();
      it.el.open = true;
    });
  };
  const afterPrint = () => {
    const items = getItems();
    if (saved) {
      items.forEach((it, i) => {
        it.el.open = Boolean(saved[i]);
      });
    }
    saved = null;
  };
  window.addEventListener('beforeprint', beforePrint);
  window.addEventListener('afterprint', afterPrint);
  v.cleanups.push(() => {
    window.removeEventListener('beforeprint', beforePrint);
    window.removeEventListener('afterprint', afterPrint);
  });
}

// ----------------------------------------------------------- J. acciones

/**
 * Pie del resultado. "Marcar como enviada al cliente" es secundaria; en una
 * cotización ILUSTRATIVA (la demo, el caso de referencia) la acción
 * principal es "Crear mi propia cotización".
 */
function renderActions(v) {
  const { q, onQuoteChange } = v;
  const status = q.status || 'draft';
  const isDraft = status === 'draft';
  const canChange = typeof onQuoteChange === 'function';
  const example = Boolean(v.ill && v.ill.quote);
  const sent = button(isDraft ? 'Marcar como enviada al cliente' : `Estado: ${labelOf(QUOTE_STATUSES, status, 'Borrador')}`, {
    variant: 'secondary',
    icon: 'check',
    disabled: !isDraft || !canChange,
    attrs: { 'data-edit': 'status' },
    onClick: () => {
      if (!isDraft || !canChange) return;
      sent.disabled = true;
      try {
        onQuoteChange('status', 'sent');
        track('quote_completed', { completed: true });
        v.notify('Cotización marcada como enviada.', 'success');
      } catch (error) {
        sent.disabled = false;
        logger.warn('No se pudo marcar la cotización como enviada', { message: error && error.message });
        v.notify('No se pudo cambiar el estado de la cotización.', 'danger');
      }
    },
  });
  // 0.21.0 (auditoría beta W-16): dos salidas con nombre claro. El presupuesto para el cliente
  // tiene sólo el precio en su unidad y qué incluye; el análisis interno (costos, ganancia,
  // margen) nunca se manda al cliente.
  const clientPrint = button('PDF para el cliente', {
    variant: 'primary',
    icon: 'print',
    title: 'Sólo el precio en su unidad y qué incluye, sin tus costos ni tu ganancia. Para el archivo, elegí "Guardar como PDF".',
    attrs: { 'data-action': 'print-client' },
    onClick: async () => {
      // 0.25.3 (auditoría final A3): un precio por debajo de tu costo de hoy se confirma antes.
      const cur = currentRateOf(v);
      let loss = null;
      try {
        const pc = cur.rate === null ? null : priceCheckAt(v.r, cur.rate);
        loss = pc && pc.belowFloor ? pc : null;
      } catch (error) {
        logger.warn('No se pudo comparar el precio con el costo', { message: error && error.message });
      }
      if (loss) {
        const ok = await confirmDialog({
          title: '¿Generar el PDF igual?',
          message: `Este precio está por debajo de tu costo: perdés ${lossText(v, loss.loss)}.`,
          confirmLabel: 'Generar igual',
          cancelLabel: 'Revisar el precio',
          danger: true,
          focusCancel: true,
        });
        if (!ok) return;
      }
      // Revisión 0.21.0: con pendientes críticos o valores de ejemplo, se confirma antes de mandar el precio.
      const critical = v.r.completeness && v.r.completeness.critical > 0;
      const example = Boolean(v.ill && v.ill.any);
      if (critical || example) {
        const ok = await confirmDialog({
          title: '¿Imprimir el presupuesto igual?',
          message: `${critical ? 'A esta cotización le faltan datos importantes' : 'Esta cotización usa valores de ejemplo (ILUSTRATIVOS)'}: el precio puede no cubrir tus costos reales. Revisá los pendientes del Resultado antes de mandarlo.`,
          confirmLabel: 'Imprimir igual',
          cancelLabel: 'Revisar primero',
        });
        if (!ok) return;
      }
      printClientSheet(v.clientSheet);
      rememberOffered(v, cur.rate);
    },
  });
  // 0.25.3 (auditoría final A4): el nombre dice que no va al cliente; la hoja impresa también.
  const print = button('PDF interno (no enviar)', {
    variant: 'secondary',
    icon: 'lock',
    // 0.17.0 (menos texto): la explicación va en el title, no en un párrafo.
    title: 'Con tus costos, tu ganancia y el margen: es para vos, nunca para el cliente. Cada hoja dice "USO INTERNO". Para el archivo, elegí "Guardar como PDF".',
    attrs: { 'data-action': 'print-internal', 'aria-label': 'PDF interno, con costos y ganancia: no enviar al cliente' },
    onClick: () => {
      if (typeof window === 'undefined' || typeof window.print !== 'function') return;
      if (typeof document !== 'undefined') document.body.classList.add('print-internal');
      window.print();
    },
  });
  const own = example
    ? linkButton('Crear mi propia cotización', '#/cotizaciones/nueva', { variant: 'primary', icon: 'plus', attrs: { 'data-action': 'new-quote' } })
    : null;
  return h('section', { class: 'qr-actions-bar no-print', id: v.ids.actions, 'aria-label': 'Acciones' },
    h('div', { class: 'qr-actions-notes' },
      example ? h('p', { class: 'qr-actions-note qr-actions-note-main' }, 'Este es un ejemplo con valores ILUSTRATIVOS. Para cotizar tu servicio, creá tu propia cotización con tus costos.') : null),
    h('div', { class: 'qr-actions' }, clientPrint, print, sent, own));
}

// ------------------------------------------------------------- composición

function sectionError(title, error) {
  logger.error('No se pudo mostrar una sección del resultado', { section: title, message: error && error.message });
  return card({ title, className: 'qr-card' }, banner('No se pudo mostrar esta sección con los datos actuales. El resto del análisis sigue disponible.', 'warning'));
}

function safeSection(title, build) {
  try {
    return build();
  } catch (error) {
    return sectionError(title, error);
  }
}

/**
 * Imprime sólo el presupuesto para el cliente: una copia de la hoja va directo en <body> y el
 * resto de la página no se imprime mientras dura (clase print-client).
 */
function printClientSheet(sheet) {
  if (typeof window === 'undefined' || typeof window.print !== 'function' || typeof document === 'undefined' || !sheet) return;
  const body = document.body;
  // Nunca con el encabezado "USO INTERNO" de una impresión interna anterior que no terminó.
  body.classList.remove('print-internal');
  const root = document.createElement('div');
  root.id = 'client-print-root';
  root.appendChild(sheet.cloneNode(true));
  body.appendChild(root);
  body.classList.add('print-client');
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    body.classList.remove('print-client');
    root.remove();
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  // Sin afterprint (algunos navegadores de celular): se limpia cuando la página deja de estar en modo impresión.
  try {
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
    if (mq && typeof mq.addEventListener === 'function') {
      const onChange = (e) => {
        if (!e.matches) {
          mq.removeEventListener('change', onChange);
          done();
        }
      };
      mq.addEventListener('change', onChange);
    }
  } catch {
    // sin matchMedia: queda afterprint
  }
  window.print();
}

/**
 * Tarifa que vale hoy (0.21.0, auditoría beta W-15): la comercial o, si se actualizó por EECC,
 * la del último período. Una sola fuente para el Resultado, el presupuesto y el listado.
 */
function currentRateOf(v) {
  let ru = null;
  try {
    ru = rateUpdateOf(v.q, v.r);
  } catch (error) {
    logger.warn('No se pudo calcular la tarifa vigente', { message: error && error.message });
  }
  const updated = Boolean(ru && ru.updated && isFiniteNumber(ru.rate));
  return { updated, ru, rate: updated ? ru.rate : (isFiniteNumber(v.k.commercialListRate) ? v.k.commercialListRate : null) };
}

/** Aviso arriba del Resultado cuando la tarifa se actualizó: ése es el precio que vale. */
function renderCurrentRateNotice(v) {
  const cur = currentRateOf(v);
  if (!cur.updated) return null;
  const { ru } = cur;
  const sign = ru.totalPct >= 0 ? '+' : '';
  return h('section', { class: 'qr-current-rate', 'aria-label': 'Tarifa vigente' },
    h('p', { class: 'qr-current-rate-main' },
      h('span', {}, 'Tarifa vigente: '),
      h('strong', { class: 'mono' }, `${formatMoney(ru.rate)} por ${v.unitLabel}`),
      h('span', {}, ` · actualizada a ${formatPeriodLong(ru.period)} (${sign}${formatPercent(ru.totalPct)} sobre ${formatMoney(ru.baseRate)}${ru.basePeriod ? ` de ${formatPeriodLong(ru.basePeriod)}` : ''}).`)),
    h('p', { class: 'qr-current-rate-note muted small' }, 'Es la que va en el PDF para el cliente. Los números de abajo son los de la tarifa original, con los costos cargados en la cotización.'));
}

/** Unidad de cobro guardada de la cotización (la misma que guarda el registro del precio ofrecido). */
function quoteUnitId(q) {
  return q && typeof q.unit === 'string' && q.unit ? q.unit : billingUnitOf(q || {}).id;
}

/** "$ 1.000 por día · $ 22.000 por mes" de una pérdida del mes (o "en el trabajo"). */
function lossText(v, monthlyLoss) {
  return unitAmountText(v.r, v.q, monthlyLoss);
}

/**
 * H1 (0.25.3): la tarifa vigente de "Actualizar tarifa" se calculó con los costos de ANTES (la foto
 * de la primera actualización) y los costos de la cotización cambiaron. La vigente no se toca (es
 * una decisión guardada); el aviso la compara con la sugerida y la mínima de hoy.
 */
function staleRateBanner(v) {
  const cur = currentRateOf(v);
  if (!cur.updated) return null;
  const check = staleRateCheck(cur.ru, v.k);
  if (!check) return null;
  let pc = null;
  try {
    pc = priceCheckAt(v.r, check.rate);
  } catch (error) {
    logger.warn('No se pudo comparar la tarifa vigente', { message: error && error.message });
  }
  const losing = Boolean(pc && pc.belowFloor);
  const unit = v.unitLabel;
  const today = check.suggestedRate !== null ? `; con los de hoy la sugerida es ${formatMoney(check.suggestedRate)}` : '';
  const loss = losing
    ? ` Está por debajo de la tarifa mínima de hoy (${formatMoney(pc.floorListRate)} por ${unit}): perdés ${lossText(v, pc.loss)}.`
    : '';
  const action = v.onOpenRateUpdate
    ? button('Actualizar tarifa', { variant: 'secondary', size: 'sm', icon: 'chart', attrs: { 'data-action': 'open-rate-update' }, onClick: () => v.onOpenRateUpdate() })
    : null;
  const node = alertLine(losing ? 'danger' : 'warning', 'Los costos de esta cotización cambiaron desde que actualizaste la tarifa.',
    `La tarifa vigente (${formatMoney(check.rate)} por ${unit}) se calculó con los costos de antes${today}.${loss}`, action);
  node.classList.add('qr-stale-rate');
  return node;
}

/** Registro del precio ofrecido con el precio de hoy (la fecha la pone el servicio o, si no hay, este momento). */
function offeredRecordNow(v, rate) {
  const quotes = v.app && v.app.ctx && v.app.ctx.quotes;
  if (quotes && typeof quotes.offeredRecord === 'function') return quotes.offeredRecord(v.q, rate);
  return createOfferedRecord({ rate, unit: quoteUnitId(v.q), unitLabel: billingUnitOf(v.q).singular, currency: typeof v.q.currency === 'string' ? v.q.currency : null, at: new Date().toISOString() });
}

/**
 * H2 (0.25.3): a esta cotización se le ofreció un precio (al pasarla a "Enviada" o con el PDF del
 * cliente) y el de hoy es otro. Dos salidas: fijar el ofrecido como "Tu precio" o pasar a ofrecer el
 * de hoy. Los cálculos se siguen haciendo con los costos de hoy.
 */
function offeredBanner(v) {
  if (!v.q.offered) return null;
  const cur = currentRateOf(v);
  const cmp = compareOffered(v.q.offered, { rate: cur.rate, unit: quoteUnitId(v.q) });
  if (!cmp || !cmp.differs) return null;
  const o = cmp.offered;
  const offeredUnit = o.unitLabel || v.unitLabel;
  // Con la tarifa vigente desactualizada (aviso de arriba) "el precio de hoy" todavía no existe: no se
  // ofrece pasar a ofrecerlo hasta que se actualice la tarifa.
  const staleRate = Boolean(cur.updated && staleRateCheck(cur.ru, v.k));
  let pc = null;
  if (cmp.sameUnit) {
    try {
      pc = priceCheckAt(v.r, o.rate);
    } catch (error) {
      logger.warn('No se pudo comparar el precio ofrecido', { message: error && error.message });
    }
  }
  const losing = Boolean(pc && pc.belowFloor);
  let text;
  if (cmp.todayRate === null) text = 'Hoy la cotización no tiene precio.';
  else if (!cmp.sameUnit) text = `Hoy la cotización cobra por ${v.unitLabel}: ${formatMoney(cmp.todayRate)} por ${v.unitLabel}.`;
  else if (staleRate) text = `Hoy la tarifa vigente es ${formatMoney(cmp.todayRate)}, calculada con los costos de antes. Actualizá la tarifa para ver el precio de hoy.`;
  else text = `Con los costos de hoy el precio es ${formatMoney(cmp.todayRate)}.`;
  if (losing) text += ` El precio ofrecido está por debajo de tu costo de hoy: perdés ${lossText(v, pc.loss)}.`;
  const canChange = typeof v.onQuoteChange === 'function';
  // Fijar el ofrecido sólo sirve si el precio sale de la cotización (no de "Actualizar tarifa").
  const keep = canChange && cmp.sameUnit && !cur.updated
    ? button('Mantener el precio ofrecido', {
      variant: 'secondary',
      size: 'sm',
      attrs: { 'data-action': 'keep-offered', 'data-edit': 'offered' },
      onClick: () => {
        const path = v.q.pricingMode === 'known_rate' ? 'pricing.knownRate' : 'pricing.offeredRateOverride';
        v.onQuoteChange(path, o.rate);
        v.notify(`Tu precio quedó en ${formatMoney(o.rate)} por ${offeredUnit}, el que ofreciste.`, 'success');
      },
    })
    : null;
  const useToday = canChange && cmp.todayRate !== null && !staleRate
    ? button('Usar el precio de hoy', {
      variant: 'secondary',
      size: 'sm',
      attrs: { 'data-action': 'use-today-price', 'data-edit': 'offered' },
      onClick: () => {
        const record = offeredRecordNow(v, cmp.todayRate);
        if (!record) return;
        v.onQuoteChange('offered', record);
        v.notify(`Desde ahora el precio ofrecido es ${formatMoney(cmp.todayRate)} por ${v.unitLabel}.`, 'success');
      },
    })
    : null;
  const action = keep || useToday ? h('div', { class: 'qr-offered-actions' }, keep, useToday) : null;
  const node = alertLine(losing ? 'danger' : 'warning', `Le ofreciste ${formatMoney(o.rate)} por ${offeredUnit} el ${formatDate(o.at)}.`, text, action);
  node.classList.add('qr-offered');
  return node;
}

/** Presupuesto para el cliente (0.21.0, W-16): sólo se ve al imprimir con "PDF para el cliente". */
function renderClientSheet(v, app) {
  const { q } = v;
  const cur = currentRateOf(v);
  let company = '';
  try {
    company = app && app.ctx && typeof app.ctx.organizationName === 'function' ? String(app.ctx.organizationName() || '') : '';
  } catch {
    company = '';
  }
  // "Incluye": los bloques de "¿Qué incluye?" (PLAN-2026-027), sin repetir.
  // Revisión 0.22.0: también lo que está cargado aunque la casilla no se haya marcado.
  const list = (x) => (Array.isArray(x) ? x.length : 0);
  const loaded = {
    labor: list(q.labor) + list(q.contractedStaff) > 0,
    equipment: list(q.equipment) > 0,
    materials: !q.materialsNotApplicable && list(q.materials) + list(q.otherCosts) > 0,
    // 0.25.3 (auditoría final A3): traslados y movilización que la cotización paga.
    travel: hasTravelCost(v.r),
  };
  const marked = new Set(blocksOf(q.contract));
  const included = INCLUDE_BLOCKS.filter((b) => marked.has(b.id) || loaded[b.id]).map((b) => b.label);
  const row = (label, value) => (value ? h('div', { class: 'qr-client-row' }, h('dt', {}, label), h('dd', {}, value)) : null);
  const offer = typeof q.offerDate === 'string' && q.offerDate ? formatDate(q.offerDate) : formatDate(new Date());
  return h('section', { class: 'qr-client-sheet' },
    h('div', { class: 'qr-client-head' },
      h('div', { class: 'qr-client-company' }, company && company !== '—' ? company : 'Presupuesto'),
      h('div', { class: 'qr-client-date' }, `Fecha: ${offer}`)),
    h('h1', { class: 'qr-client-title' }, 'Presupuesto'),
    h('dl', { class: 'qr-client-list' },
      row('Cliente', typeof q.client === 'string' && q.client.trim() ? q.client.trim() : null),
      row('Servicio', typeof q.name === 'string' && q.name.trim() ? q.name.trim() : 'Servicio'),
      row('Referencia', typeof q.code === 'string' && q.code.trim() ? q.code.trim() : null),
      row('Incluye', included.length ? included.join(', ') : null),
      row('Valores de', cur.updated && cur.ru.period ? formatPeriodLong(cur.ru.period) : null)),
    h('div', { class: 'qr-client-price' },
      h('div', { class: 'qr-client-price-label' }, `Precio por ${v.unitLabel}`),
      h('div', { class: 'qr-client-price-value mono' }, cur.rate === null ? EMPTY : formatMoney(cur.rate)),
      h('div', { class: 'qr-client-price-note' }, 'Precio sin IVA.')),
    clientConditionsBlock(v));
}

/** "Incluye: … Viajes": hay traslados o movilización con costo en la cotización. */
function hasTravelCost(r) {
  const lines = r && r.model && Array.isArray(r.model.lines) ? r.model.lines : [];
  const num = (x) => (isFiniteNumber(x) ? x : 0);
  return lines.some((l) => l && (l.source === 'logistics' || l.source === 'mobilization')
    && num(l.fixedMonthly) + num(l.variablePerActiveDay) + num(l.discretePerActivation) > 0.005);
}

/** Bloque "Condiciones" de la hoja del cliente (A3, 0.25.3): sólo datos que la cotización ya tiene. */
function clientConditionsBlock(v) {
  const items = clientConditions(v.q, v.r);
  if (!items.length) return null;
  return h('section', { class: 'qr-client-conditions', 'aria-label': 'Condiciones' },
    h('h2', { class: 'qr-client-subtitle' }, 'Condiciones'),
    h('ul', { class: 'qr-client-terms' }, ...items.map((it) => h('li', { 'data-term': it.id }, it.text))));
}

function printHeader(v, heading = 'Análisis económico de la cotización') {
  const { q } = v;
  const parts = [q.code, q.name].filter((x) => typeof x === 'string' && x.trim()).join(' — ');
  return h('div', { class: 'qr-print-head' },
    // 0.25.3 (auditoría final A4): bien visible en la primera hoja; en las demás lo repiten el
    // encabezado de la página (@page) y la marca de agua (.qr-internal-mark).
    h('div', { class: 'qr-print-internal' }, INTERNAL_PRINT_LABEL),
    h('div', { class: 'qr-internal-mark', 'aria-hidden': 'true' }, 'USO INTERNO'),
    h('div', { class: 'qr-print-brand' }, `RATEOS · ${heading}`),
    h('div', { class: 'qr-print-title' }, parts || 'Cotización'),
    h('div', { class: 'qr-print-meta' },
      q.client ? `Cliente: ${String(q.client)} · ` : '',
      `Fecha: ${formatDate(new Date())} · Montos sin IVA`,
      v.ill && v.ill.any ? (v.ill.quote ? ' · Valores ILUSTRATIVOS' : ' · Incluye valores ILUSTRATIVOS') : ''));
}

/** Leyenda de cada hoja del PDF interno (A4, 0.25.3). El encabezado @page de result.css repite el mismo texto. */
export const INTERNAL_PRINT_LABEL = 'USO INTERNO · NO ENVIAR AL CLIENTE';

/**
 * Impresión interna (A4, 0.25.3): mientras se imprime cualquier cosa que no sea el PDF del cliente
 * (botón, Ctrl+P o "Imprimir" desde otro paso), <body> lleva `print-internal` y cada hoja sale con
 * el encabezado "USO INTERNO · NO ENVIAR AL CLIENTE".
 */
function markInternalPrint(v) {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function' || typeof document === 'undefined') return;
  const before = () => {
    if (!document.body.classList.contains('print-client')) document.body.classList.add('print-internal');
  };
  const after = () => document.body.classList.remove('print-internal');
  window.addEventListener('beforeprint', before);
  window.addEventListener('afterprint', after);
  v.cleanups.push(() => {
    window.removeEventListener('beforeprint', before);
    window.removeEventListener('afterprint', after);
    document.body.classList.remove('print-internal');
  });
}

/**
 * Después del PDF del cliente (H2, 0.25.3): queda registrado el precio que se le ofreció, salvo que
 * ya estuviera (mismo precio y unidad: se conserva la fecha de la primera vez).
 */
function rememberOffered(v, rate) {
  if (typeof v.onQuoteChange !== 'function' || !isFiniteNumber(rate) || rate <= 0) return;
  const cmp = compareOffered(v.q.offered, { rate, unit: quoteUnitId(v.q) });
  if (cmp && !cmp.differs) return;
  const record = offeredRecordNow(v, rate);
  if (!record) return;
  try {
    v.onQuoteChange('offered', record);
  } catch (error) {
    logger.warn('No se pudo guardar el precio ofrecido', { message: error && error.message });
  }
}

const SECTION_KEYS = Object.freeze([
  'summary', 'compose', 'costs', 'decision', 'eecc', 'appropriation', 'matrix', 'markup', 'discounts', 'rules', 'sensitivity', 'scenarios', 'models', 'completeness', 'traces', 'actions',
  'deep_compose', 'deep_eecc', 'deep_base', 'deep_appropriation', 'deep_matrix', 'deep_scenarios', 'deep_rules', 'deep_markup', 'deep_completeness', 'deep_traces', 'deep_advanced',
]);

/**
 * Prepara el contexto de la vista (cotización, resultado, ids, limpieza).
 * Si no hay resultado lo calcula; si el cálculo falla, muestra el error y
 * devuelve null.
 */
function createView(container, app, { quote, result, settings, onQuoteChange, onOpenRateUpdate = null } = {}) {
  const q = quote && typeof quote === 'object' ? quote : {};
  const conf = settings && typeof settings === 'object' ? settings : {};
  let r = result;
  if (!r || !r.kpis) {
    try {
      r = computeQuote(q, { settings: conf });
    } catch (error) {
      logger.error('No se pudo calcular la cotización', { message: error && error.message });
      mount(container, banner('No se pudieron calcular los resultados con los datos actuales. Revisá los valores ingresados en los pasos anteriores.', 'danger', { title: 'Error de cálculo.' }));
      return null;
    }
  }
  const notify = (message, tone = 'info') => {
    if (app && typeof app.toast === 'function') app.toast(message, tone);
    else componentToast(message, tone);
  };
  const ids = Object.fromEntries(SECTION_KEYS.map((key) => [key, uniqueId(`qr-${key.replace('_', '-')}`)]));
  let ill = { any: false, quote: false, lines: 0, fuel: false };
  try {
    ill = illustrativeInfo(q);
  } catch (error) {
    logger.warn('No se pudo detectar si la cotización tiene valores ilustrativos', { message: error && error.message });
    ill = { any: q.illustrative === true, quote: q.illustrative === true, lines: 0, fuel: false };
  }
  const cleanups = [];
  // Un solo ResizeObserver para todas las tablas desplazables de la vista (A11Y: región enfocable sólo si desborda).
  let regionObserver = null;
  const regionUpdates = new Map();
  const observeRegion = (wrap, update) => {
    // Sin ResizeObserver no se puede saber si desborda: quien llama la deja siempre accesible.
    if (typeof ResizeObserver !== 'function') return false;
    if (!regionObserver) {
      regionObserver = new ResizeObserver((entries) => {
        entries.forEach((entry) => {
          const fn = regionUpdates.get(entry.target);
          if (fn) fn();
        });
      });
      cleanups.push(() => {
        regionObserver.disconnect();
        regionUpdates.clear();
      });
    }
    regionUpdates.set(wrap, update);
    regionObserver.observe(wrap);
    // El ancho de la tabla interna también cambia (p. ej. al recalcular la sensibilidad).
    const inner = wrap.querySelector('table');
    if (inner) {
      regionUpdates.set(inner, update);
      regionObserver.observe(inner);
    }
    return true;
  };
  return {
    q,
    r,
    k: r.kpis,
    ill,
    settings: conf,
    unitLabel: r.unitLabel || 'día',
    onQuoteChange,
    onOpenRateUpdate: typeof onOpenRateUpdate === 'function' ? onOpenRateUpdate : null,
    app,
    notify,
    cleanups,
    ids,
    observeRegion,
    openDeep: () => {},
    // "¿Cómo se forma tu precio?" (motor de composición; se calcula una sola vez).
    get composition() {
      if (!this._composition) {
        try {
          this._composition = priceComposition(r);
        } catch (error) {
          logger.warn('No se pudo calcular la composición del precio', { message: error && error.message });
          this._composition = { available: false, reason: 'No se pudo calcular la composición del precio.', rows: [], groups: [], checks: [], allChecksOk: true, trace: null, perUnit: {}, contract: {} };
        }
      }
      return this._composition;
    },
  };
}

/** ¿El usuario pidió menos movimiento? (sin animar el desplazamiento). */
function prefersReducedMotion() {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function cleanupOf(v) {
  return () => {
    v.cleanups.splice(0).forEach((fn) => {
      try {
        fn();
      } catch (error) {
        logger.warn('Error al limpiar la vista de resultados', { message: error && error.message });
      }
    });
  };
}

/**
 * Renderiza el análisis económico de una cotización (paso "Resultado").
 * @param {HTMLElement} container
 * @param {object} app contrato de vistas (toast, navigate, ctx…)
 * @param {{ quote: object, result: object, settings?: object, onQuoteChange?: Function }} params
 * @returns {Function} limpieza (cancela timers y listeners)
 */
export function renderQuoteResult(container, app, { quote, result, settings, onQuoteChange, onOpenRateUpdate } = {}) {
  const v = createView(container, app, { quote, result, settings, onQuoteChange, onOpenRateUpdate });
  if (!v) return () => {};
  const remembered = openStateFor(v.q.id);
  let deepItems = [];
  v.openDeep = (key) => {
    const item = deepItems.find((it) => it.key === key);
    if (!item) return;
    item.render();
    // Dentro de "Análisis avanzado": se abre también el contenedor.
    const parent = item.el.parentElement ? item.el.parentElement.closest('details') : null;
    if (parent && !parent.open) {
      parent.open = true;
      remembered.add('advanced');
    }
    item.el.open = true;
    remembered.add(key);
    if (typeof item.el.scrollIntoView === 'function') item.el.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
    const summary = item.el.querySelector('summary');
    if (summary && typeof summary.focus === 'function') summary.focus({ preventScroll: true });
  };

  // Primera vista: sólo las cuatro respuestas (costo, tarifa, días, margen) y las alertas críticas.
  // Composición del precio, estructura de costos, apropiación y trazas van en "Profundizá".
  const summary = safeSection('Resultado', () => renderSummary(v));
  const deep = safeSection('Profundizá', () => {
    const res = renderDeep(v, remembered);
    deepItems = res.items;
    return res.node;
  });
  const actions = safeSection('Acciones', () => renderActions(v));
  printAllSections(v, () => deepItems);
  markInternalPrint(v);

  const current = safeSection('Tarifa vigente', () => renderCurrentRateNotice(v));
  const clientSheet = safeSection('Presupuesto', () => renderClientSheet(v, app));
  v.clientSheet = clientSheet;
  mount(container, h('div', { class: 'qr' }, printHeader(v), current, summary, deep, actions));
  return cleanupOf(v);
}

/** Punto de partida del análisis de escenarios: la cotización tal como está. */
function analysisBase(v) {
  const { k } = v;
  const rateOk = hasRate(k);
  const item = (label, value, tone = null) => h('div', { class: ['qr-base-item', tone ? `qr-tone-${tone}` : null] },
    h('dt', {}, label),
    h('dd', {}, value));
  return h('section', { class: 'qr-base', 'aria-label': 'Punto de partida' },
    h('div', { class: 'qr-base-head' },
      h('p', { class: 'qr-base-title' }, 'Punto de partida: tu cotización tal como está'),
      illustrativeBadge(v)),
    h('dl', { class: 'qr-base-list' },
      item(jobLabel(v, 'Costo del mes'), money(k.totalCost)),
      item(rateOk ? commercialName(k) : 'Tu tarifa', rateOk ? commercialRate(k, v.unitLabel) : 'Sin tarifa'),
      byQty(v)
        ? item(`${capitalizeUnitPhrase(v.r.unitInfo.plural)} por mes`, `${quantityText(k.billableQuantity, v.r)} (${workDaysText(k.activeDays)})`)
        : item('Días de trabajo por mes', formatDays(k.activeDays)),
      item('Margen', rateOk && hasValue(k.marginPct) ? pct(k.marginPct) : EMPTY, marginTone(k)),
      item(jobLabel(v, 'Resultado del mes'), rateOk ? money(k.profit) : EMPTY, profitTone(k))));
}

/**
 * Análisis de escenarios de una cotización (pantalla #/escenarios/:id):
 * sensibilidad "¿qué pasa si…?", escenarios pesimista / base / optimista y
 * comparador de modelos comerciales. No modifica la cotización.
 * @param {HTMLElement} container
 * @param {object} app contrato de vistas (toast, navigate, ctx…)
 * @param {{ quote: object, result?: object, settings?: object }} params
 * @returns {Function} limpieza (cancela timers)
 */
export function renderScenarioAnalysis(container, app, { quote, result, settings } = {}) {
  const v = createView(container, app, { quote, result, settings, onQuoteChange: null });
  if (!v) return () => {};
  markInternalPrint(v);
  mount(container, h('div', { class: 'qr qr-analysis' },
    printHeader(v, 'Análisis de escenarios'),
    safeSection('Punto de partida', () => analysisBase(v)),
    ...analysisSections(v)));
  return cleanupOf(v);
}
