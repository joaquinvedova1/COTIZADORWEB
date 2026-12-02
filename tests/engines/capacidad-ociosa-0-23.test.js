/**
 * 0.23.0 (2026-11-23): horas del mes de los recursos propios que la cotización no paga.
 *  - Por tiempo usado, con poco trabajo estimado, el precio paga una parte chica del mes del
 *    recurso y antes no se avisaba (simulación E-01 de la beta). Ahora hay un aviso con el monto.
 *  - "Usado en" (Recursos) suma las horas de las cotizaciones por tiempo usado.
 *  - No cambia ningún cálculo.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeQuote } from '../../js/engines/quote-engine.js';
import { resourceUsage, timeShareOf } from '../../js/domain/resource-usage.js';
import { service, owned } from '../lab/lib/build.js';

const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);
const operator = (o = {}) => ({ id: 'l1', role: 'Operador', positions: 1, basicMonthly: 1760000, normalHoursPerMonth: 176, sourceId: 'p-1', ...o });
const crane = (o = {}) => ({ ...owned({ name: 'Hidrogrúa', replacementValue: 96000000, usefulLifeYears: 8, billableHoursPerMonth: 176 }), sourceId: 'e-1', ...o });
const timed = (q) => ({ ...q, costBasis: 'time' });
const perDay = (days, extra = {}) => timed(service({ unit: 'day', activity: { activeDaysPerMonth: days, hoursPerActiveDay: 8 }, labor: [operator()], equipment: [crane()], ...extra }));
const notice = (q, id = 'idle_capacity') => computeQuote(q).completeness.notices.find((n) => n.id === id);

test('2 días por mes: avisa las horas y la plata del mes que la cotización no paga', () => {
  const r = computeQuote(perDay(2));
  const n = r.completeness.notices.find((x) => x.id === 'idle_capacity');
  assert.ok(n, 'hay aviso');
  assert.equal(n.severity, 'warning');
  assert.equal(n.targets.length, 2);
  const lab = r.model.labor.lines[0];
  const eq = r.model.equipment[0];
  // 16 h pagadas de 176: quedan 160 h de cada uno a su valor hora.
  near(n.amount, 160 * lab.time.hourlyCost + 160 * eq.time.hourlyCost);
  assert.match(n.message, /16 de 176 h/);
});

test('el aviso no cambia el costo: mismo costo por día con 2 o 20 días', () => {
  const a = computeQuote(perDay(2));
  const b = computeQuote(perDay(20));
  near(a.model.labor.lines[0].variablePerActiveDay, b.model.labor.lines[0].variablePerActiveDay);
});

test('mes bien ocupado (20 días × 8 h de 176 h): sin aviso; desde que queda sin cobrar más del 10 % del mes, avisa (0.25.3, A1)', () => {
  assert.equal(notice(perDay(20)), undefined);
  // 0.23.0: exactamente la mitad no avisaba. 0.25.3: 50 % sin cobrar sí (el umbral es 90 % cubierto).
  assert.ok(notice(perDay(11)));
  assert.ok(notice(perDay(10.9)));
  assert.equal(notice(perDay(10.9)).severity, 'warning');
  // 19,8 días × 8 h = 158,4 h = 90 % de 176: no avisa; 19,7 días (89,5 %) sí.
  assert.equal(notice(perDay(19.8)), undefined);
  assert.ok(notice(perDay(19.7)));
});

test('con las horas que trabaja por mes iguales a las que se cobran, el aviso desaparece y el precio sube', () => {
  const q = perDay(2, { labor: [operator({ billableHoursPerMonth: 16 })], equipment: [crane({ billableHoursPerMonth: 16 })] });
  assert.equal(notice(q), undefined);
  near(computeQuote(q).model.labor.lines[0].time.hourlyCost, computeQuote(perDay(2)).model.labor.lines[0].time.hourlyCost * 11, 1);
});

test('más horas que las del mes del recurso: el puesto va en "Más horas que las normales del mes" (0.25.2, sin repetir)', () => {
  const q = perDay(26, { labor: [operator()], equipment: [] });
  assert.equal(notice(q, 'over_capacity'), undefined);
  assert.match(notice(q, 'overtime_hours_over_month').message, /26 días × 8 h = 208 h por mes, y sus horas normales del mes son 176 h \(22 días de 8 h\)/);
  assert.equal(notice(q), undefined);
});

test('equipo con más horas que las de su mes: dice de dónde sale cada número (0.25.2, COT-0027)', () => {
  const own = notice(perDay(25, { labor: [], equipment: [crane()] }), 'over_capacity');
  assert.match(own.message, /«Hidrogrúa»: este trabajo lo usa 25 días × 8 h = 200 h por mes, pero lo que cuesta tenerlo en el mes se reparte en 176 h \(sus horas por mes para clientes, cargadas en Recursos\)\. Así el precio cobra de más: el 114 % de su costo del mes \(\+\$\s136\.364 por mes\)\./);
  // 0.25.3 (M1): ofrece "Sólo tiene este trabajo".
  assert.match(own.message, /marcá "Sólo tiene este trabajo" en su tarjeta/);
  // Sin horas cargadas: se toman las normales de la cuadrilla y lo dice.
  const none = notice(perDay(25, { labor: [], equipment: [crane({ billableHoursPerMonth: null })] }), 'over_capacity');
  assert.match(none.message, /no tiene cargadas sus horas por mes, así que se toman 176 h = 22 días de 8 h/);
  assert.equal(none.focus, 'equipment.0.billableHoursPerMonth');
  // Con mes completo cuesta su mes aunque trabaje más horas: sin aviso.
  assert.equal(notice(perDay(25, { labor: [], equipment: [crane({ fullMonth: true })] }), 'over_capacity'), undefined);
});

test('puesto con horas para clientes menores que las normales: sigue en el aviso general aunque tenga el de horas normales (0.25.2)', () => {
  const q = perDay(25, { labor: [operator({ billableHoursPerMonth: 140 })], equipment: [] });
  assert.ok(notice(q, 'overtime_hours_over_month'));
  assert.match(notice(q, 'over_capacity').message, /«Operador»: este trabajo le pide 25 días × 8 h = 200 h por mes y su mes tiene 140 h \(sus horas por mes para clientes\)/);
});

test('no aplica cobrando por mes, con el método anterior ni sin días estimados', () => {
  assert.equal(notice(timed(service({ unit: 'month', activity: { activeDaysPerMonth: 2, hoursPerActiveDay: 8 }, labor: [operator()], equipment: [] }))), undefined);
  assert.equal(notice(service({ unit: 'day', activity: { activeDaysPerMonth: 2, hoursPerActiveDay: 8 }, labor: [operator()], equipment: [] })), undefined);
  assert.equal(notice(perDay(0)), undefined);
});

test('"Usado en": por tiempo usado suma horas y detecta más del 100 %', () => {
  const q = (id, days, status = 'won') => ({ ...perDay(days), id, status });
  const one = resourceUsage('laborProfiles', 'p-1', [q('a', 11)]);
  near(one.rows[0].assignedPct, 50);
  assert.equal(one.rows[0].byHours, true);
  near(one.rows[0].hoursPerMonth, 88);
  const two = resourceUsage('equipment', 'e-1', [q('a', 15), q('b', 15)]);
  near(two.committedPct, (120 / 176) * 200);
  assert.equal(two.overCommitted, true);
  assert.equal(resourceUsage('laborProfiles', 'p-1', [q('a', 5, 'draft')]).overCommitted, false);
});

test('timeShareOf: sin actividad estimada no hay parte del mes', () => {
  assert.equal(timeShareOf({ unit: 'day', costBasis: 'time', activity: {} }, operator(), 'labor'), null);
  const s = timeShareOf({ unit: 'day', costBasis: 'time', activity: { activeDaysPerMonth: 10, hoursPerActiveDay: 8 } }, operator({ coverageHoursPerDay: 4 }), 'labor');
  near(s.hoursPerMonth, 40);
  near(s.sharePct, (40 / 176) * 100);
});
