/**
 * 0.25.3 (auditoría financiera de lanzamiento: H3, A2, A1 y M1). Reglas: docs/CALCULATION_RULES.md §36.7.
 *  - H3: un vehículo se reconoce por su nombre sólo con palabras enteras («Autoclave» no es «auto»).
 *  - A2: `workingHoursPerDay` (horas que trabaja de verdad por día) en un equipo propio que no es
 *    vehículo, por tiempo usado: tenerlo por las horas asignadas, usarlo por esas horas.
 *  - A1: "Horas del mes que esta cotización no paga" desde que queda sin cobrar más del 10 % del mes.
 *  - M1: el aviso de horas de más de un equipo dice de dónde salen las horas de su mes, ofrece
 *    "Sólo tiene este trabajo" y es informativo si pesa menos del 1 % del costo.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { computeEquipmentLine, workingHoursOf } from '../../js/engines/equipment-engine.js';
import { computeQuote } from '../../js/engines/quote-engine.js';
import { looksLikeVehicleName, isVehicleEquipmentLine } from '../../js/domain/equipment-catalog.js';
import { validateQuote } from '../../js/core/validation.js';
import { applyResourceUpdate } from '../../js/domain/resource-sync.js';
import { service, owned, person, taxes } from '../lab/lib/build.js';

const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);
const row = (r, label) => r.eecc.rows.find((x) => x.label === label).amount;
const noticeOf = (r, id) => r.completeness.notices.find((n) => n.id === id);

describe('H3 · vehículo por nombre: palabras enteras', () => {
  test('siguen siendo vehículo', () => {
    ['Camioneta 4x4', 'Semi (tractor + semirremolque)', 'Camión', 'Hilux', 'Combi', 'Micro', 'Auto', 'Automóvil', 'Camiones', 'Camionetas', 'Autos', 'Combis', 'Vehículo de apoyo', 'Utilitario', 'Pick-up', 'Minibús', 'Furgón', 'Semi', 'Camioneta Hilux 2020']
      .forEach((name) => assert.equal(looksLikeVehicleName(name), true, name));
  });
  test('no son vehículo (antes sí: «auto», «combi», «micro» y «semi» como comienzo de palabra)', () => {
    ['Autoclave', 'Plataforma autoelevable', 'Hormigonera autopropulsada', 'Combinada', 'Microtunelera', 'Semielaborado', 'Tractor con desmalezadora', 'Camión regador', 'Camión con hidrogrúa', 'Camión atmosférico', 'AUTOELEVADOR', 'Grupo electrógeno', 'Autómata', 'Semillero', '']
      .forEach((name) => assert.equal(looksLikeVehicleName(name), false, name));
    assert.equal(looksLikeVehicleName(null), false);
  });
  test('«Autoclave» con 0 h andando guardadas, por tiempo usado, cobra su uso por hora (antes −68 %)', () => {
    const ctx = { fuelPricePerLiter: 1500, fuelPaidByUs: true, defaultHoursPerActiveDay: 8, timeBasis: true, defaultBillableHours: 176 };
    const line = owned({ name: 'Autoclave', hoursPerActiveDay: 0, maintenancePerHour: 10000, fuelLitersPerHour: 0, fuelNotApplicable: true });
    assert.equal(isVehicleEquipmentLine(line), false);
    near(computeEquipmentLine(line, ctx).variablePerActiveDay, 8 * 10000);
  });
});

// Grupo electrógeno de 100 kVA del informe (FINANCIERA-COSTOS §3): cobro por día, 20 días × 10 h,
// reposición $ 45 M a 10 años, seguro $ 150.000 por año, 12 L/h a $ 1.500, $ 6.000/h de
// mantenimiento, 176 h por mes. Estructura 12 %, imprevistos 3 %, impuestos 4,5 %, margen 15 %.
const generator = (o = {}) => owned({ id: 'g1', name: 'Grupo electrógeno 100 kVA', replacementValue: 45000000, usefulLifeYears: 10, insuranceAnnual: 150000, fuelLitersPerHour: 12, maintenancePerHour: 6000, billableHoursPerMonth: 176, ...o });
const genQuote = (o = {}, extra = {}) => ({
  ...service({
    unit: 'day',
    activity: { activeDaysPerMonth: 20, hoursPerActiveDay: 10 },
    indirect: { method: 'percent_direct', pct: 12 },
    risk: { generalPct: 3, items: [] },
    pricing: { targetMarginPct: 15, roundingStep: 100 },
    billingTaxes: taxes(4.5),
    finance: { paymentTermDays: 30, invoiceLagDays: 0, monthlyRatePct: 3, payDays: { salaries: 20, fuel: 0, suppliers: 30, materials: 30, structure: 20 }, illustrative: false },
    equipment: [generator(o)],
    ...extra,
  }),
  costBasis: 'time',
});

describe('A2 · equipo en la obra pero parado parte del día (workingHoursPerDay)', () => {
  test('caso del informe: sin el dato, igual que la 0.25.2; con 2 h de trabajo real, ~$ 100.000 por día', () => {
    const before = computeQuote(genQuote());
    // Tenerlo: 387.500 por mes ÷ 176 h = 2.201,70 la hora × 10 h × 20 días = 440.340,91.
    // Usarlo: 6.000 × 10 h × 20 días = 1.200.000 · combustible 12 L × 1.500 × 10 h × 20 días = 3.600.000.
    near(row(before, 'Equipos propios'), 1640340.91);
    near(row(before, 'Combustible'), 3600000);
    assert.equal(before.kpis.suggestedListRate, 382800);
    const after = computeQuote(genQuote({ workingHoursPerDay: 2 }));
    // Tenerlo sigue por las 10 h asignadas (440.340,91); usarlo, por 2 h: 6.000 × 2 × 20 = 240.000.
    near(row(after, 'Equipos propios'), 680340.91);
    near(row(after, 'Combustible'), 720000);
    assert.equal(after.kpis.suggestedListRate, 101900);
    near(after.model.equipment[0].ownershipPerActiveDay, before.model.equipment[0].ownershipPerActiveDay);
  });

  test('vacío, null, texto y negativos = sin dato (todas las asignadas); 0 = sólo está en la obra', () => {
    const ctx = { fuelPricePerLiter: 1500, fuelPaidByUs: true, defaultHoursPerActiveDay: 10, timeBasis: true, defaultBillableHours: 176 };
    const full = computeEquipmentLine(generator(), ctx);
    [undefined, null, '', 'abc', -3, true].forEach((w) => {
      const l = computeEquipmentLine(generator({ workingHoursPerDay: w }), ctx);
      near(l.variablePerActiveDay, full.variablePerActiveDay);
      assert.equal(l.working, undefined, String(w));
    });
    const zero = computeEquipmentLine(generator({ workingHoursPerDay: 0 }), ctx);
    assert.equal(zero.variablePerActiveDay, 0);
    assert.equal(zero.fuelPerActiveDay, 0);
    near(zero.ownershipPerActiveDay, full.ownershipPerActiveDay);
    assert.equal(workingHoursOf({ workingHoursPerDay: '2,5' }), null);
    assert.equal(workingHoursOf({ workingHoursPerDay: '2.5' }), 2.5);
    assert.equal(workingHoursOf({ workingHoursPerDay: 40 }), 24);
    [zero.variablePerActiveDay, zero.ownershipPerActiveDay, zero.ownershipCashPerActiveDay].forEach((v) => assert.ok(Number.isFinite(v)));
  });

  test('más horas que las asignadas: se topa en las asignadas y se avisa en la línea', () => {
    const r = computeQuote(genQuote({ assignedHoursPerDay: 4, workingHoursPerDay: 6 }));
    const l = r.model.equipment[0];
    assert.equal(l.hoursPerActiveDay, 4);
    assert.equal(l.working.capped, true);
    near(l.variablePerActiveDay, 4 * (12 * 1500 + 6000));
    const issue = r.issues.find((i) => i.path === 'equipment.0.workingHoursPerDay');
    assert.equal(issue.severity, 'warning');
    assert.match(issue.message, /cargaste 6 h que trabaja por día y tiene 4 h asignadas: se cuentan 4 h/);
    // Con las horas asignadas: tenerlo por 4 h, usarlo por las 3 que trabaja.
    const ok = computeQuote(genQuote({ assignedHoursPerDay: 4, workingHoursPerDay: 3 })).model.equipment[0];
    near(ok.ownershipPerActiveDay, (387500 / 176) * 4);
    near(ok.variablePerActiveDay, 3 * (12 * 1500 + 6000));
  });

  test('con mes completo: tenerlo es el mes entero y usarlo va por las horas que trabaja', () => {
    const l = computeQuote(genQuote({ fullMonth: true, workingHoursPerDay: 2 })).model.equipment[0];
    near(l.fixedMonthly, 387500);
    near(l.variablePerActiveDay, 2 * (12 * 1500 + 6000));
    assert.equal(l.fullMonthHours.hoursPerDay, 10);
  });

  test('no rige en un vehículo, cobrando por mes ni con el método anterior', () => {
    const truck = computeQuote(genQuote({ name: 'Camioneta', familyId: 'pickup', hoursPerActiveDay: 5, workingHoursPerDay: 1 })).model.equipment[0];
    assert.equal(truck.hoursPerActiveDay, 5);
    assert.equal(truck.working, undefined);
    const monthly = { ...genQuote({ workingHoursPerDay: 2 }), unit: 'month' };
    assert.equal(computeQuote(monthly).model.equipment[0].hoursPerActiveDay, 10);
    const legacy = { ...genQuote({ workingHoursPerDay: 2 }), costBasis: undefined };
    assert.equal(computeQuote(legacy).model.equipment[0].hoursPerActiveDay, 10);
  });

  test('aviso informativo en Equipos cuando usarlo cuesta más que tenerlo y no hay dato', () => {
    const n = noticeOf(computeQuote(genQuote()), 'equipment_working_hours');
    assert.equal(n.severity, 'info');
    assert.equal(n.step, 'equipment');
    assert.equal(n.focus, 'equipment.0.workingHoursPerDay');
    assert.match(n.message, /"Grupo electrógeno 100 kVA" cobra combustible y mantenimiento las 10 h asignadas por día \(\$\s4\.800\.000 por mes\)\. Si parte del día queda parado, cargá las horas que trabaja de verdad\./);
    // Con el dato, sin uso por hora, o con más tenencia que uso: sin aviso.
    assert.equal(noticeOf(computeQuote(genQuote({ workingHoursPerDay: 10 })), 'equipment_working_hours'), undefined);
    assert.equal(noticeOf(computeQuote(genQuote({ fuelLitersPerHour: 0, fuelNotApplicable: true, maintenancePerHour: 0 })), 'equipment_working_hours'), undefined);
    assert.equal(noticeOf(computeQuote(genQuote({ fuelLitersPerHour: 0, fuelNotApplicable: true, maintenancePerHour: 100 })), 'equipment_working_hours'), undefined);
    assert.equal(noticeOf(computeQuote(genQuote({ name: 'Camión', familyId: 'truck' })), 'equipment_working_hours'), undefined);
    // Ni no informativo ni en el puntaje: el aviso no cambia la completitud.
    const a = computeQuote(genQuote());
    const b = computeQuote(genQuote({ workingHoursPerDay: 10 }));
    assert.equal(a.completeness.scorePct, b.completeness.scorePct);
  });

  test('validación: 0 a 24; vacío vale', () => {
    const bad = (w) => validateQuote(genQuote({ workingHoursPerDay: w })).some((i) => i.path === 'equipment.0.workingHoursPerDay' && i.severity === 'error');
    assert.equal(bad(null), false);
    assert.equal(bad(''), false);
    assert.equal(bad(0), false);
    assert.equal(bad(8), false);
    assert.equal(bad(-1), true);
    assert.equal(bad(25), true);
  });

  test('"Actualizar en esta cotización" desde Recursos conserva el dato', () => {
    const resources = { equipment: [{ id: 'e-1', name: 'Grupo electrógeno 100 kVA', replacementValue: 50000000, usefulLifeYears: 10, fuelLitersPerHour: 12, maintenancePerHour: 6000 }] };
    const next = applyResourceUpdate('equipment', { ...generator({ workingHoursPerDay: 2, assignedHoursPerDay: 10 }), sourceId: 'e-1' }, resources, { now: '2026-12-01T00:00:00.000Z' });
    assert.equal(next.workingHoursPerDay, 2);
    assert.equal(next.replacementValue, 50000000);
  });
});

describe('A1 · horas del mes sin cobrar entre 50 y 90 %', () => {
  const op = (o = {}) => person({ id: 'l1', role: 'Operario', basicMonthly: 1300000, normalHoursPerMonth: 140, sacPct: 0, vacationPct: 0, employerContributionsPct: 0, artPct: 0, ...o });
  const q = (days, extra = {}) => ({ ...service({ unit: 'hour', activity: { activeDaysPerMonth: days, hoursPerActiveDay: 6 }, labor: [op()], ...extra }), costBasis: 'time' });

  test('15 días × 6 h = 90 de 140 h (64 %): avisa con el monto; para revisar si pesa más del 5 % del costo', () => {
    const r = computeQuote(q(15));
    const n = noticeOf(r, 'idle_capacity');
    assert.ok(n);
    near(n.amount, 50 * (1300000 / 140));
    assert.ok(n.amount > r.kpis.totalCost * 0.05);
    assert.equal(n.severity, 'warning');
  });

  test('con mucho costo de otras cosas (lo sin cobrar < 5 % del total): informativo, fuera de arriba del precio', () => {
    const r = computeQuote(q(15, { materialsNotApplicable: false, otherCosts: [{ id: 'o1', label: 'Insumo caro', category: 'materials', basis: 'fixed_monthly', amount: 50000000 }] }));
    const n = noticeOf(r, 'idle_capacity');
    assert.ok(n);
    assert.ok(n.amount < r.kpis.totalCost * 0.05, `${n.amount} vs ${r.kpis.totalCost}`);
    assert.equal(n.severity, 'info');
    // El monto y el texto son los mismos; no cambia ningún total.
    assert.match(n.message, /Sólo tiene este trabajo/);
  });

  test('cubierto 90 % o más: sin aviso; debajo de 50 %: para revisar como siempre', () => {
    assert.equal(noticeOf(computeQuote(q(21)), 'idle_capacity'), undefined); // 126 de 140 h = 90 %
    assert.equal(noticeOf(computeQuote(q(5)), 'idle_capacity').severity, 'warning');
  });
});

describe('M1 · horas de más de un equipo', () => {
  test('dice de dónde salen las 176 h y ofrece "Sólo tiene este trabajo"; menos del 1 % del costo = informativo', () => {
    // Sin horas propias del equipo: 8 h × 22 días = 176 h. El equipo pesa poco frente al personal.
    const crane = owned({ id: 'e1', name: 'Autoelevador', replacementValue: 24000000, usefulLifeYears: 10, billableHoursPerMonth: null, sourceId: 'e-1' });
    const big = person({ id: 'l1', role: 'Cuadrilla', positions: 20, basicMonthly: 3000000, normalHoursPerMonth: 176 });
    const quote = { ...service({ unit: 'day', activity: { activeDaysPerMonth: 25, hoursPerActiveDay: 8 }, labor: [big], equipment: [crane] }), costBasis: 'time' };
    const r = computeQuote(quote);
    const n = noticeOf(r, 'over_capacity');
    assert.match(n.message, /se toman 176 h = 22 días de 8 h/);
    assert.match(n.message, /marcá "Sólo tiene este trabajo"/);
    assert.equal(n.severity, 'info');
    assert.equal(n.rows[0].list, 'equipment');
    // Sólo el equipo (sin la cuadrilla): pesa más del 1 % y es para revisar.
    const alone = computeQuote({ ...quote, labor: [] });
    assert.equal(noticeOf(alone, 'over_capacity').severity, 'warning');
    // Con mes completo cuesta su mes: sin aviso.
    assert.equal(noticeOf(computeQuote({ ...quote, equipment: [{ ...crane, fullMonth: true }] }), 'over_capacity'), undefined);
  });

  test('horas cargadas en Recursos: lo dice', () => {
    const crane = owned({ id: 'e1', name: 'Hidrogrúa', replacementValue: 96000000, usefulLifeYears: 8, billableHoursPerMonth: 160, sourceId: 'e-1' });
    const r = computeQuote({ ...service({ unit: 'day', activity: { activeDaysPerMonth: 25, hoursPerActiveDay: 8 }, equipment: [crane] }), costBasis: 'time' });
    assert.match(noticeOf(r, 'over_capacity').message, /160 h \(sus horas por mes para clientes, cargadas en Recursos\)/);
  });
});
