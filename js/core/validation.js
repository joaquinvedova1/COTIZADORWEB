/**
 * Validación de inputs numéricos. Determinística y sin dependencias de UI.
 *
 * Cada regla recibe el valor crudo (string del input o número) y devuelve
 * { ok: boolean, value: number|null, error: string|null }.
 */

import { toNumber } from './money.js';
import { isPlainObject } from './object.js';
import { formatNumber } from './format.js';

export const RULES = Object.freeze({
  money: { min: 0, max: 1e15, message: 'Ingresá un monto mayor o igual a 0 (hasta 1.000 billones).' },
  quantity: { min: 0, max: 1e9, message: 'La cantidad debe ser mayor o igual a 0.' },
  distance: { min: 0, max: 100000, message: 'La distancia debe estar entre 0 y 100.000 km.' },
  hours: { min: 0, max: 744, message: 'Las horas deben estar entre 0 y 744.' },
  hoursPerDay: { min: 0, max: 24, message: 'Las horas por día deben estar entre 0 y 24.' },
  days: { min: 0, max: 366, message: 'Los días deben estar entre 0 y 366.' },
  daysInMonth: { min: 0, max: 31, message: 'Los días del mes deben estar entre 0 y 31.' },
  availableDays: { min: 0, max: 31, exclusiveMin: true, message: 'Los días disponibles deben ser mayores a 0 y hasta 31.' },
  positiveDays: { min: 0, max: 366, exclusiveMin: true, message: 'Debe ser mayor a 0 días.' },
  paymentDays: { min: 0, max: 720, message: 'Los días deben estar entre 0 y 720.' },
  percent: { min: 0, max: 100, message: 'El porcentaje debe estar entre 0 y 100.' },
  percentOpen: { min: 0, max: 1000, message: 'El porcentaje debe estar entre 0 y 1000.' },
  // Actualización de tarifas (0.11): puede bajar (un combustible más barato). Igual a RATE_UPDATE_PCT_MIN/MAX.
  updatePct: { min: -90, max: 500, message: 'El aumento debe estar entre −90 % y 500 %.' },
  margin: { min: 0, max: 100, exclusiveMax: true, message: 'El margen debe ser mayor o igual a 0 y menor a 100 %.' },
  billingTax: { min: 0, max: 100, exclusiveMax: true, message: 'El impuesto sobre la facturación debe ser mayor o igual a 0 y menor a 100 %.' },
  utilization: { min: 0, max: 100, exclusiveMin: true, message: 'La utilización debe ser mayor a 0 y hasta 100 %.' },
  sharePct: { min: 0, max: 100, exclusiveMin: true, message: 'El % del costo fijo asignado a esta cotización debe ser mayor a 0 y hasta 100 %.' },
  intervalHours: { min: 0, max: 100000, message: 'Las horas deben estar entre 0 y 100.000.' },
  lifeKm: { min: 0, max: 10000000, message: 'Los km deben estar entre 0 y 10.000.000.' },
  minutes: { min: 0, max: 100000, message: 'Los minutos deben estar entre 0 y 100.000.' },
  positive: { min: 0, exclusiveMin: true, message: 'Debe ser mayor a 0.' },
  years: { min: 0, max: 100, exclusiveMin: true, message: 'La vida útil debe ser mayor a 0 años.' },
  months: { min: 0, max: 600, message: 'Los meses deben estar entre 0 y 600.' },
  // Inflación mensual esperada con precio fijo (K-01). Igual a INFLATION_PCT_MIN/MAX.
  inflationPct: { min: 0, max: 30, message: 'La inflación mensual debe estar entre 0 y 30 %.' },
  // IVA que factura la empresa (K-03): 0 ≤ IVA < 100. RATEOS no trae alícuotas.
  vatRate: { min: 0, max: 100, exclusiveMax: true, message: 'El IVA debe ser mayor o igual a 0 y menor a 100 %.' },
  integer: { min: 0, integer: true, message: 'Ingresá un número entero mayor o igual a 0.' },
});

/**
 * Interpreta un número escrito como lo escribe una persona en Argentina.
 *   "1.800.000"     → 1800000   (punto = separador de miles)
 *   "1.800.000,50"  → 1800000.5 (coma = decimal)
 *   "8,5" / "8.5"   → 8.5       (un único separador no agrupado de a 3 = decimal)
 *   "$ 250.000"     → 250000    (se ignoran $, % y espacios)
 * Formatos ambiguos o mixtos inválidos ("1,234.56", "1.2.3", "1e5") → NaN.
 * @param {string|number|null|undefined} raw
 * @returns {number} número, o NaN si no se puede interpretar sin ambigüedad
 */
export function parseDecimalInput(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  if (raw === null || raw === undefined) return NaN;
  const t = String(raw)
    .replace(/[\s\u00A0\u202F]/g, '')
    .replace(/^\$|^ARS/i, '')
    .replace(/%$/, '');
  if (t === '' || t === '-') return NaN;
  if (/^-?\d+$/.test(t)) return Number(t);
  const hasDot = t.includes('.');
  const hasComma = t.includes(',');
  if (hasDot && hasComma) {
    // es-AR: punto de miles y coma decimal. Un grupo de miles nunca empieza en 0.
    return /^-?[1-9]\d{0,2}(\.\d{3})+,\d+$/.test(t) ? Number(t.replace(/\./g, '').replace(',', '.')) : NaN;
  }
  if (hasComma) return /^-?\d*,\d+$/.test(t) ? Number(t.replace(',', '.')) : NaN;
  // "1.250" es mil doscientos cincuenta; "0.250" nunca es miles (es 0,25).
  if (/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(t)) return Number(t.replace(/\./g, ''));
  return /^-?\d*\.\d+$/.test(t) ? Number(t) : NaN;
}

/**
 * Texto para mostrar un número dentro de un input editable (coma decimal,
 * sin separador de miles): ida y vuelta segura con parseDecimalInput.
 */
export function numberToInputText(value) {
  if (value === null || value === undefined || value === '') return '';
  const n = typeof value === 'number' ? value : parseDecimalInput(value);
  if (!Number.isFinite(n)) return '';
  return String(n).replace('.', ',');
}

/**
 * Valida un valor crudo según una regla.
 * @param {string|number|null|undefined} raw
 * @param {keyof RULES} ruleName
 * @param {{ required?: boolean }} [options]
 */
export function validateNumber(raw, ruleName, { required = false } = {}) {
  const rule = RULES[ruleName] || RULES.money;
  const isEmpty = raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '');
  if (isEmpty) {
    return required
      ? { ok: false, value: null, error: 'Campo obligatorio.' }
      : { ok: true, value: null, error: null };
  }
  const value = typeof raw === 'string' ? parseDecimalInput(raw) : toNumber(raw, NaN);
  if (!Number.isFinite(value)) {
    return { ok: false, value: null, error: 'Ingresá un número válido (usá coma para decimales y punto para miles, p. ej. 1.800.000,50).' };
  }
  if (rule.integer && !Number.isInteger(value)) return { ok: false, value: null, error: rule.message };
  if (rule.exclusiveMin ? value <= rule.min : value < rule.min) return { ok: false, value: null, error: rule.message };
  if (rule.max !== undefined && (rule.exclusiveMax ? value >= rule.max : value > rule.max)) {
    return { ok: false, value: null, error: rule.message };
  }
  return { ok: true, value, error: null };
}

/** Recorta y limita textos ingresados por el usuario. */
export function sanitizeText(raw, maxLength = 200) {
  if (raw === null || raw === undefined) return '';
  return String(raw).replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, maxLength);
}

/**
 * Valida una cotización completa y devuelve una lista de problemas
 * (no bloqueantes: los motores sanean valores inválidos a 0).
 * @returns {{ path: string, message: string, severity: 'error'|'warning' }[]}
 */
export function validateQuote(quote) {
  const issues = [];
  if (!quote || typeof quote !== 'object') {
    return [{ path: '', message: 'Cotización inválida.', severity: 'error' }];
  }
  const check = (path, value, ruleName, required = false) => {
    const r = validateNumber(value, ruleName, { required });
    if (!r.ok) issues.push({ path, message: r.error, severity: 'error' });
  };
  /** Recurso compartido (PLAN-2026-012): sin % no se reduce nada (100 %), pero se pide. */
  const checkShare = (base, line) => {
    if (line.assignment !== 'shared') return;
    // Por tiempo usado (cotizaciones nuevas que no se cobran por mes) el % no rige: no se pide.
    if (quote.costBasis === 'time' && quote.unit !== 'month') return;
    const raw = line.fixedCostSharePct;
    if (raw === null || raw === undefined || raw === '') {
      issues.push({ path: `${base}.fixedCostSharePct`, message: 'Cargá qué % de su costo fijo asignás a esta cotización: mientras tanto se toma el 100 %.', severity: 'error' });
      return;
    }
    check(`${base}.fixedCostSharePct`, raw, 'sharePct');
  };

  check('contractMonths', quote.contractMonths, 'months');
  check('contractJobs', quote.contractJobs, 'quantity');
  // Precio fijo con inflación esperada (K-01).
  if (isPlainObject(quote.priceAdjustment)) check('priceAdjustment.expectedMonthlyInflationPct', quote.priceAdjustment.expectedMonthlyInflationPct, 'inflationPct');
  const a = isPlainObject(quote.activity) ? quote.activity : {};
  check('activity.activeDaysPerMonth', a.activeDaysPerMonth, 'daysInMonth');
  check('activity.availableDaysPerMonth', a.availableDaysPerMonth, 'availableDays');
  check('activity.daysPerActivation', a.daysPerActivation, 'positiveDays');
  check('activity.unitsPerTrip', a.unitsPerTrip, 'quantity');
  check('activity.hoursPerActiveDay', a.hoursPerActiveDay, 'hoursPerDay');
  check('activity.availabilityHoursPerDay', a.availabilityHoursPerDay, 'hoursPerDay');
  if (toNumber(a.activeDaysPerMonth) > toNumber(a.availableDaysPerMonth) && toNumber(a.availableDaysPerMonth) > 0) {
    issues.push({
      path: 'activity.activeDaysPerMonth',
      // Con los números y cómo corregirlo, sin citar un rótulo (cambia según el contrato).
      message: `Cargaste ${formatNumber(toNumber(a.activeDaysPerMonth), { decimals: 2 })} días de trabajo y hay ${formatNumber(toNumber(a.availableDaysPerMonth), { decimals: 2 })} disponibles: la utilización pasa del 100 %. Bajá los días con trabajo o subí los días disponibles.`,
      severity: 'warning',
    });
  }

  (Array.isArray(quote.labor) ? quote.labor : []).forEach((l, i) => {
    if (!isPlainObject(l)) return;
    check(`labor.${i}.positions`, l.positions, 'quantity');
    check(`labor.${i}.peoplePerPosition`, l.peoplePerPosition, 'positive');
    check(`labor.${i}.basicMonthly`, l.basicMonthly, 'money');
    check(`labor.${i}.normalHoursPerMonth`, l.normalHoursPerMonth, 'hours');
    check(`labor.${i}.overtimeHoursPerActiveDay`, l.overtimeHoursPerActiveDay, 'hoursPerDay');
    ['sacPct', 'vacationPct', 'employerContributionsPct', 'artPct', 'otherChargesPct'].forEach((k) => check(`labor.${i}.${k}`, l[k], 'percent'));
    check(`labor.${i}.overtimePremiumPct`, l.overtimePremiumPct, 'percentOpen');
    // Tanda B (B-1): nómina total opcional y datos del asistente de diagrama de rotación.
    check(`labor.${i}.payrollHeadcount`, l.payrollHeadcount, 'quantity');
    if (isPlainObject(l.rotation)) {
      const ro = l.rotation;
      check(`labor.${i}.rotation.daysOn`, ro.daysOn, 'days');
      check(`labor.${i}.rotation.daysOff`, ro.daysOff, 'days');
      check(`labor.${i}.rotation.onSite`, ro.onSite, 'quantity');
      check(`labor.${i}.rotation.groups`, ro.groups, 'quantity');
      check(`labor.${i}.rotation.shiftsPerDay`, ro.shiftsPerDay, 'quantity');
      check(`labor.${i}.rotation.hoursPerShift`, ro.hoursPerShift, 'hoursPerDay');
      check(`labor.${i}.rotation.daysPerMonth`, ro.daysPerMonth, 'daysInMonth');
    }
    // PLAN-2026-012: persona compartida → % explícito de su costo fijo (vacío: se toma 100 %).
    check(`labor.${i}.coverageHoursPerDay`, l.coverageHoursPerDay, 'hoursPerDay');
    check(`labor.${i}.assignedHoursPerMonth`, l.assignedHoursPerMonth, 'hours');
    check(`labor.${i}.assignedHoursPerUnit`, l.assignedHoursPerUnit, 'hours');
    checkShare(`labor.${i}`, l);
  });

  (Array.isArray(quote.equipment) ? quote.equipment : []).forEach((e, i) => {
    if (!isPlainObject(e)) return;
    check(`equipment.${i}.quantity`, e.quantity, 'quantity');
    check(`equipment.${i}.replacementValue`, e.replacementValue, 'money');
    check(`equipment.${i}.residualValue`, e.residualValue, 'money');
    if (toNumber(e.residualValue) > toNumber(e.replacementValue)) {
      issues.push({ path: `equipment.${i}.residualValue`, message: 'El valor residual supera el valor de reposición.', severity: 'warning' });
    }
    check(`equipment.${i}.hoursPerActiveDay`, e.hoursPerActiveDay, 'hoursPerDay');
    // 0.18.0: horas por día en el trabajo (por tiempo usado) y horas por mes en el servicio (por mes).
    check(`equipment.${i}.assignedHoursPerDay`, e.assignedHoursPerDay, 'hoursPerDay');
    // 0.25.3 (§36.7): horas que trabaja de verdad por día (opcional; vacío = todas las asignadas).
    check(`equipment.${i}.workingHoursPerDay`, e.workingHoursPerDay, 'hoursPerDay');
    check(`equipment.${i}.assignedHoursPerMonth`, e.assignedHoursPerMonth, 'hours');
    check(`equipment.${i}.assignedHoursPerUnit`, e.assignedHoursPerUnit, 'hours');
    // Mantenimiento y neumáticos (PLAN-2026-007): montos y vidas útiles no negativos.
    check(`equipment.${i}.maintenanceServiceCost`, e.maintenanceServiceCost, 'money');
    check(`equipment.${i}.maintenanceServiceHours`, e.maintenanceServiceHours, 'intervalHours');
    check(`equipment.${i}.maintenanceBudget`, e.maintenanceBudget, 'money');
    check(`equipment.${i}.tiresSetCost`, e.tiresSetCost, 'money');
    check(`equipment.${i}.tiresLifeHours`, e.tiresLifeHours, 'intervalHours');
    check(`equipment.${i}.tiresLifeKm`, e.tiresLifeKm, 'lifeKm');
    check(`equipment.${i}.otherAnnual`, e.otherAnnual, 'money');
    // PLAN-2026-012: equipo propio compartido → % explícito de su costo de tenerlo.
    if (!(e.acquisition === 'rented' || e.acquisition === 'outsourced')) checkShare(`equipment.${i}`, e);
    // PLAN-2026-005: alquilados / tercerizados (tarifa neta y tratamiento fiscal) y movilización.
    if (isPlainObject(e.external) && (e.acquisition === 'rented' || e.acquisition === 'outsourced')) {
      const x = e.external;
      check(`equipment.${i}.external.price`, x.price, 'money');
      check(`equipment.${i}.external.minimumUnits`, x.minimumUnits, 'quantity');
      check(`equipment.${i}.external.fuelLitersPerHour`, x.fuelLitersPerHour, 'quantity');
      // PLAN-2026-012: consumo por km de ruta (L/100 km o km/L).
      check(`equipment.${i}.external.fuelLitersPer100Km`, x.fuelLitersPer100Km, 'quantity');
      check(`equipment.${i}.external.fuelKmPerLiter`, x.fuelKmPerLiter, 'quantity');
      check(`equipment.${i}.external.mobilizationAmount`, x.mobilizationAmount, 'money');
      const f = isPlainObject(x.fiscal) ? x.fiscal : {};
      ['vatPct', 'vatRecoverablePct', 'perceptionsPct', 'nonRecoverablePct'].forEach((k) => check(`equipment.${i}.external.fiscal.${k}`, f[k], 'percent'));
      check(`equipment.${i}.external.fiscal.paymentTermDays`, f.paymentTermDays, 'paymentDays');
      // PLAN-2026-011: plazo de pago propio de este proveedor (vacío = el general).
      check(`equipment.${i}.supplierPayDays`, e.supplierPayDays, 'paymentDays');
    }
    if (isPlainObject(e.mobilization)) {
      check(`equipment.${i}.mobilization.travelLitersPer100Km`, e.mobilization.travelLitersPer100Km, 'quantity');
      check(`equipment.${i}.mobilization.travelCostPerKm`, e.mobilization.travelCostPerKm, 'money');
      if (e.mobilization.mode === 'transported' && e.mobilization.carrierLineId && e.mobilization.carrierLineId === e.id) {
        issues.push({ path: `equipment.${i}.mobilization.carrierLineId`, message: 'Un equipo no puede transportarse a sí mismo.', severity: 'error' });
      }
    }
  });

  // Materiales y otros costos: mismas reglas que sus campos (Test Lab, PLAN-2026-013). Con
  // "El servicio no usa materiales" las líneas no se muestran ni se suman: no se validan.
  (Array.isArray(quote.materials) && quote.materialsNotApplicable !== true ? quote.materials : []).forEach((m, i) => {
    if (!isPlainObject(m)) return;
    check(`materials.${i}.quantity`, m.quantity, 'quantity');
    check(`materials.${i}.unitCost`, m.unitCost, 'money');
    ['wastePct', 'logisticsPct'].forEach((k) => check(`materials.${i}.${k}`, m[k], 'percent'));
    check(`materials.${i}.resaleMarkupPct`, m.resaleMarkupPct, 'percentOpen');
    // % de las unidades que lo usan (B-2, por unidad facturada): 0–100, vacío = 100 %.
    check(`materials.${i}.usagePct`, m.usagePct, 'percent');
  });
  (Array.isArray(quote.otherCosts) ? quote.otherCosts : []).forEach((c, i) => {
    if (isPlainObject(c)) check(`otherCosts.${i}.amount`, c.amount, 'money');
    if (isPlainObject(c)) check(`otherCosts.${i}.usagePct`, c.usagePct, 'percent');
  });

  // Adicionales cobrados aparte (PLAN-2026-018).
  // Personal tercerizado (0.15.0): personas, valor y horas por día.
  (Array.isArray(quote.contractedStaff) ? quote.contractedStaff : []).forEach((c, i) => {
    if (!isPlainObject(c)) return;
    check(`contractedStaff.${i}.people`, c.people, 'quantity');
    check(`contractedStaff.${i}.rate`, c.rate, 'money');
    check(`contractedStaff.${i}.hoursPerDay`, c.hoursPerDay, 'hoursPerDay');
  });
  (Array.isArray(quote.extras) ? quote.extras : []).forEach((x, i) => {
    if (!isPlainObject(x)) return;
    check(`extras.${i}.quantityPerMonth`, x.quantityPerMonth, 'quantity');
    check(`extras.${i}.costPerUnit`, x.costPerUnit, 'money');
    check(`extras.${i}.price`, x.price, 'money');
  });

  (Array.isArray(quote.exchangeRates) ? quote.exchangeRates : []).forEach((r, i) => {
    if (isPlainObject(r)) check(`exchangeRates.${i}.rate`, r.rate, 'money');
  });

  const lg = isPlainObject(quote.logistics) ? quote.logistics : {};
  check('logistics.distanceKm', lg.distanceKm, 'distance');
  check('logistics.tripsPerActivation', lg.tripsPerActivation, 'quantity');

  const f = isPlainObject(quote.finance) ? quote.finance : {};
  check('finance.paymentTermDays', f.paymentTermDays, 'paymentDays');
  check('finance.monthlyRatePct', f.monthlyRatePct, 'percent');
  // Costo financiero del IVA (K-03): sólo se validan los datos que se cargan.
  const vat = isPlainObject(f.vat) ? f.vat : null;
  if (vat) {
    check('finance.vat.ratePct', vat.ratePct, 'vatRate');
    check('finance.vat.payLagDays', vat.payLagDays, 'paymentDays');
  }

  const p = isPlainObject(quote.pricing) ? quote.pricing : {};
  check('pricing.targetMarginPct', p.targetMarginPct, 'margin');
  check('pricing.customMarginPct', p.customMarginPct, 'margin');
  check('pricing.knownRate', p.knownRate, 'money');
  check('pricing.commercialDiscountPct', p.commercialDiscountPct, 'percent');

  // Convención de IVA: esta versión sólo trabaja con montos sin IVA.
  if (quote.vatTreatment !== undefined && quote.vatTreatment !== null && quote.vatTreatment !== 'excluded') {
    issues.push({ path: 'vatTreatment', message: 'Esta versión de RATEOS trabaja sólo con montos sin IVA: revisá los montos de esta cotización.', severity: 'error' });
  }

  // Impuestos sobre la facturación: cada % entre 0 y < 100, el total < 100 y
  // margen + impuestos < 100 (si no, no existe un precio que deje ese margen).
  const bt = isPlainObject(quote.billingTaxes) ? quote.billingTaxes : {};
  if (bt.notApplicable !== true) {
    let taxTotal = 0;
    let taxesOk = true;
    const checkTax = (path, value) => {
      const r = validateNumber(value, 'billingTax');
      if (!r.ok) {
        taxesOk = false;
        issues.push({ path, message: r.error, severity: 'error' });
      } else if (r.value !== null) {
        taxTotal += r.value;
      }
    };
    if (bt.mode === 'detailed') {
      (Array.isArray(bt.items) ? bt.items : []).forEach((it, i) => {
        if (isPlainObject(it)) checkTax(`billingTaxes.items.${i}.pct`, it.pct);
      });
    } else {
      checkTax('billingTaxes.combinedPct', bt.combinedPct);
    }
    if (taxesOk && taxTotal >= 100) {
      taxesOk = false;
      issues.push({ path: 'billingTaxes', message: `Los impuestos sobre lo que facturás suman ${String(Math.round(taxTotal * 100) / 100).replace('.', ',')} %: tienen que sumar menos de 100 %.`, severity: 'error' });
    }
    const margin = validateNumber(p.targetMarginPct, 'margin');
    if (taxesOk && taxTotal > 0 && margin.ok && margin.value !== null && margin.value + taxTotal >= 100) {
      const limit = Math.round((100 - taxTotal) * 100) / 100;
      issues.push({
        path: 'pricing.targetMarginPct',
        message: `Con ${String(Math.round(taxTotal * 100) / 100).replace('.', ',')} % de impuestos sobre lo que facturás, el margen tiene que ser menor a ${String(limit).replace('.', ',')} %.`,
        severity: 'error',
      });
    }
  }

  const rules = isPlainObject(quote.rules) ? quote.rules : {};
  const tiers = Array.isArray(rules.volumeTiers) ? rules.volumeTiers : [];
  tiers.forEach((t, i) => {
    if (isPlainObject(t)) check(`rules.volumeTiers.${i}.discountPct`, t.discountPct, 'percent');
  });
  check('rules.continuityDiscountPct', rules.continuityDiscountPct, 'percent');
  // Mínimo garantizado en unidades (B-3): cantidad ≥ 0 (sólo cuenta si se eligió "en unidades").
  if (rules.minimumGuaranteeBasis === 'units') check('rules.minimumGuaranteeUnits', rules.minimumGuaranteeUnits, 'quantity');
  // Auditoría externa A-05: un descuento del 100 % deja la tarifa de lista sin definir (factor 0).
  [
    ['pricing.commercialDiscountPct', p.commercialDiscountPct],
    ['rules.continuityDiscountPct', rules.continuityDiscountPct],
    ...tiers.map((t, i) => [`rules.volumeTiers.${i}.discountPct`, isPlainObject(t) ? t.discountPct : null]),
  ].forEach(([path, value]) => {
    // Más de 100 ya lo rechaza la regla 'percent': acá sólo el 100 % justo.
    if (value !== null && value !== undefined && value !== '' && Number(value) === 100) {
      issues.push({ path, message: 'Un descuento del 100 % deja la tarifa en $ 0: usá un descuento menor a 100 %.', severity: 'error' });
    }
  });
  // Auditoría externa A-04: contingencia = general + riesgos elegidos; con 100 % o más el costo se duplica.
  const risk = isPlainObject(quote.risk) ? quote.risk : {};
  check('risk.generalPct', risk.generalPct, 'percent');
  let contingencyTotal = toNumber(risk.generalPct) > 0 ? toNumber(risk.generalPct) : 0;
  (Array.isArray(risk.items) ? risk.items : []).forEach((it, i) => {
    if (!isPlainObject(it) || !it.enabled) return;
    check(`risk.items.${i}.pct`, it.pct, 'percent');
    if (toNumber(it.pct) > 0) contingencyTotal += toNumber(it.pct);
  });
  if (contingencyTotal >= 100) {
    issues.push({
      path: 'risk.generalPct',
      message: `La contingencia suma ${String(Math.round(contingencyTotal * 100) / 100).replace('.', ',')} %: con 100 % o más el costo se duplica. Revisá que no hayas cargado un monto en lugar de un porcentaje.`,
      severity: 'warning',
    });
  }
  return issues;
}
