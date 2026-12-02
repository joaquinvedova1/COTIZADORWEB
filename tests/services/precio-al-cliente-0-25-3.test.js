/**
 * 0.25.3 · Auditoría final: el precio que va al cliente.
 *
 * H1  Tarifa vigente de "Actualizar tarifa" calculada con costos de antes (`stale`): se compara con
 *     la sugerida y la mínima de hoy (staleRateCheck, priceCheckAt). La vigente NO cambia.
 * H2  Precio ofrecido (`quote.offered`): se registra al pasar a "Enviada", sobrevive validación,
 *     migraciones, la nube y el backup, y no se copia al duplicar.
 * A3  Validez de la oferta (`quote.offerValidityDays`), opcional, y "Condiciones" del PDF del cliente.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { computeQuote, rateUpdateOf, priceCheckAt, summarizeQuote } from '../../js/engines/quote-engine.js';
import { staleRateCheck } from '../../js/engines/rate-update-engine.js';
import { createOfferedRecord, normalizeOffered, compareOffered, OFFERED_TOLERANCE } from '../../js/domain/offered-price.js';
import { createQuoteService, clientRateOf } from '../../js/services/quote-service.js';
import { LocalStorageRepository } from '../../js/data/local-storage-repository.js';
import { SupabaseRepository } from '../../js/data/supabase-repository.js';
import { MemoryStorage } from '../../js/data/memory-storage.js';
import { validateState, CURRENT_SCHEMA_VERSION } from '../../js/data/schema.js';
import { migrateState } from '../../js/data/migrations.js';
import { createEmptyQuote } from '../../js/domain/quote-factory.js';
import { clientConditions, offerValidityDaysOf } from '../../js/ui/result-text.js';
import { cot0009Quote } from '../fixtures/cot-0009.js';
import { createFakeServer, SpyStorage } from '../helpers/fake-supabase.js';
import { configureLogger } from '../../js/core/logger.js';

configureLogger({ consoleImpl: null });

const T = Date.UTC(2026, 10, 20, 12, 0, 0);
const iso = () => new Date(T).toISOString();
const noTimers = { setTimeout: () => 1, clearTimeout: () => {} };

/** COT-0009 actualizada (+10 % mano de obra) y después con el combustible ×3: la vigente queda vieja. */
function staleQuote() {
  const q = { ...cot0009Quote(), id: 'q-stale', offerDate: '2026-10-01' };
  const st0 = rateUpdateOf(q, computeQuote(q));
  q.rateUpdate = { basePeriod: '2026-10', base: st0.liveBase, steps: [{ id: 'p1', toPeriod: '2026-11', pcts: { labor: 10 } }], previous: [] };
  q.fuel = { ...q.fuel, pricePerLiter: q.fuel.pricePerLiter * 3 };
  return q;
}

async function localService() {
  const repository = new LocalStorageRepository(new MemoryStorage(), { now: iso, appVersion: '0.25.3' });
  await repository.init();
  return { repository, service: createQuoteService({ repository, clock: iso }) };
}

describe('H1 · tarifa vigente con costos de antes', () => {
  test('staleRateCheck: sólo con pasos aplicados y costos cambiados; compara con la mínima de hoy', () => {
    const q = staleQuote();
    const r = computeQuote(q);
    const ru = rateUpdateOf(q, r);
    assert.equal(ru.stale, true);
    const check = staleRateCheck(ru, r.kpis);
    assert.ok(check);
    assert.equal(check.rate, ru.rate, 'la vigente no se recalcula: es la decisión guardada');
    assert.equal(check.suggestedRate, r.kpis.suggestedListRate);
    assert.equal(check.floorRate, r.kpis.floorListRate);
    assert.equal(check.belowFloor, true);
    assert.ok(Math.abs(check.gapToFloor - (r.kpis.floorListRate - ru.rate)) < 1e-9);
    // Sin pasos o sin cambios: nada que avisar.
    assert.equal(staleRateCheck({ ...ru, stale: false }, r.kpis), null);
    assert.equal(staleRateCheck({ ...ru, updated: false }, r.kpis), null);
    assert.equal(staleRateCheck(null, r.kpis), null);
    const notBelow = staleRateCheck(ru, { suggestedListRate: null, floorListRate: ru.rate - 1 });
    assert.equal(notBelow.belowFloor, false);
    assert.equal(notBelow.gapToFloor, 0);
    assert.equal(notBelow.suggestedRate, null);
  });

  test('priceCheckAt: con el precio de la cotización da el mismo resultado del mes que el motor', () => {
    const r = computeQuote({ ...cot0009Quote(), id: 'q', offerDate: '2026-10-01' });
    const pc = priceCheckAt(r, r.kpis.commercialListRate);
    assert.ok(Math.abs(pc.profit - r.kpis.profit) < 1e-6);
    assert.equal(pc.belowFloor, r.kpis.belowFloor);
    assert.equal(pc.loss, 0);
  });

  test('priceCheckAt: por debajo de la mínima y con pérdida → belowFloor y pérdida del mes', () => {
    const q = staleQuote();
    const r = computeQuote(q);
    const ru = rateUpdateOf(q, r);
    const pc = priceCheckAt(r, ru.rate);
    assert.equal(pc.belowFloor, true);
    assert.ok(pc.loss > 0);
    assert.ok(Math.abs(pc.loss + pc.profit) < 1e-9);
    // En la mínima (redondeada hacia arriba) ya no se pierde.
    assert.equal(priceCheckAt(r, Math.ceil(r.kpis.floorListRate)).belowFloor, false);
    // Entradas inválidas: null, nunca NaN.
    assert.equal(priceCheckAt(r, 0), null);
    assert.equal(priceCheckAt(r, Number.NaN), null);
    assert.equal(priceCheckAt(null, 1000), null);
  });

  test('el resumen del listado expone stale para la marca "Tarifa a revisar"', () => {
    const q = staleQuote();
    const s = summarizeQuote(q);
    assert.equal(s.rateUpdate.stale, true);
    assert.equal(s.rateUpdate.updated, true);
    assert.ok(staleRateCheck(s.rateUpdate, s).belowFloor);
    // El precio del PDF del cliente sigue siendo la vigente (no se tocó cómo se calcula).
    assert.equal(clientRateOf(s), s.rateUpdate.rate);
  });

  test('ningún total calculado cambia', () => {
    const q = { ...cot0009Quote(), id: 'q', offerDate: '2026-10-01' };
    const before = computeQuote(q).kpis;
    const withOffered = computeQuote({ ...q, offered: createOfferedRecord({ rate: 1, at: iso() }), offerValidityDays: 30 }).kpis;
    assert.deepEqual(withOffered, before);
  });
});

describe('H2 · precio ofrecido (dominio)', () => {
  test('createOfferedRecord: necesita un precio > 0 y una fecha ISO; normaliza textos', () => {
    const rec = createOfferedRecord({ rate: 1500, unit: 'm3', unitLabel: 'm³', currency: 'ARS', at: '2026-11-20T12:00:00.000Z', appVersion: '0.25.3' });
    assert.deepEqual(rec, { rate: 1500, unit: 'm3', unitLabel: 'm³', currency: 'ARS', at: '2026-11-20T12:00:00.000Z', appVersion: '0.25.3' });
    assert.equal(createOfferedRecord({ rate: 0, at: iso() }), null);
    assert.equal(createOfferedRecord({ rate: 1000, at: null }), null);
    assert.equal(createOfferedRecord({ rate: 1000, at: 'ayer' }), null);
    assert.equal(createOfferedRecord({ rate: '1000', at: iso() }), null);
    assert.equal(normalizeOffered('x'), null);
    assert.equal(normalizeOffered({ rate: 10, at: iso(), unit: 42 }).unit, null);
  });

  test('compareOffered: más de $ 1 de diferencia, otra unidad o sin precio hoy = difiere', () => {
    const o = createOfferedRecord({ rate: 1000, unit: 'day', at: iso() });
    assert.equal(compareOffered(o, { rate: 1000 + OFFERED_TOLERANCE, unit: 'day' }).differs, false);
    assert.equal(compareOffered(o, { rate: 999.5, unit: 'day' }).differs, false);
    const up = compareOffered(o, { rate: 1200, unit: 'day' });
    assert.equal(up.differs, true);
    assert.equal(up.diff, 200);
    assert.equal(compareOffered(o, { rate: 1000, unit: 'hour' }).sameUnit, false);
    assert.equal(compareOffered(o, { rate: 1000, unit: 'hour' }).differs, true);
    assert.equal(compareOffered(o, { rate: null, unit: 'day' }).differs, true);
    assert.equal(compareOffered(null, { rate: 1000 }), null);
  });
});

describe('H2 · precio ofrecido (persistencia)', () => {
  test('al pasar a "Enviada" se registra el precio del PDF del cliente, con la fecha del servicio y la versión', async () => {
    const { repository, service } = await localService();
    const q = await repository.saveQuote({ ...cot0009Quote(), id: 'q-sent', offerDate: '2026-10-01' });
    const r = computeQuote(q, { settings: await repository.getSettings() });
    await service.saveQuote({ ...q, status: 'sent' });
    const saved = await repository.getQuote('q-sent');
    assert.equal(saved.offered.rate, r.kpis.commercialListRate);
    assert.equal(saved.offered.unit, q.unit);
    assert.equal(saved.offered.unitLabel, 'm³');
    assert.equal(saved.offered.at, iso());
    assert.equal(saved.offered.appVersion, '0.25.3');
  });

  test('con la tarifa actualizada, lo ofrecido es la vigente', async () => {
    const { repository, service } = await localService();
    const q = staleQuote();
    await repository.saveQuote(q);
    await service.saveQuote({ ...q, status: 'sent' });
    const saved = await repository.getQuote(q.id);
    assert.equal(saved.offered.rate, rateUpdateOf(q, computeQuote(q, { settings: await repository.getSettings() })).rate);
  });

  test('una copia sin `offered` (pestaña abierta antes) no lo borra; uno nuevo lo reemplaza', async () => {
    const { repository, service } = await localService();
    const offered = createOfferedRecord({ rate: 777, unit: 'm3', at: '2026-10-05T10:00:00.000Z' });
    const q = await repository.saveQuote({ ...cot0009Quote(), id: 'q-keep', status: 'sent', offered });
    const { offered: _drop, ...without } = q;
    await service.saveQuote({ ...without, name: 'Editada' });
    const kept = await repository.getQuote('q-keep');
    assert.equal(kept.name, 'Editada');
    assert.deepEqual(kept.offered, offered, 'la fecha y el precio ofrecidos no se refrescan solos');
    const newer = createOfferedRecord({ rate: 900, unit: 'm3', at: iso() });
    await service.saveQuote({ ...kept, offered: newer });
    assert.equal((await repository.getQuote('q-keep')).offered.rate, 900);
  });

  test('un borrador sin registro sigue sin registro', async () => {
    const { repository, service } = await localService();
    const q = await repository.saveQuote({ ...cot0009Quote(), id: 'q-draft' });
    await service.saveQuote({ ...q, name: 'Otra' });
    assert.equal((await repository.getQuote('q-draft')).offered, undefined);
  });

  test('una cotización que YA estaba enviada antes de existir el registro no recibe el precio de hoy', async () => {
    const { repository, service } = await localService();
    const q = await repository.saveQuote({ ...cot0009Quote(), id: 'q-old-sent', status: 'sent' });
    await service.saveQuote({ ...q, name: 'Sólo cambia el nombre' });
    assert.equal((await repository.getQuote('q-old-sent')).offered, undefined);
  });

  test('al duplicar NO se copia (la copia es borrador)', async () => {
    const { repository, service } = await localService();
    await repository.saveQuote({ ...cot0009Quote(), id: 'q-dup', status: 'sent', offered: createOfferedRecord({ rate: 1000, at: iso() }), offerValidityDays: 15 });
    const copy = await service.duplicateQuote('q-dup');
    assert.equal(copy.status, 'draft');
    assert.equal(copy.offered, undefined);
    assert.equal(copy.offerValidityDays, 15, 'la validez es un dato de la oferta y se copia');
    assert.ok((await repository.getQuote('q-dup')).offered, 'el original lo conserva');
  });

  test('validación del esquema: objeto opcional; la validez es un número de días', () => {
    const base = (quote) => ({ schemaVersion: CURRENT_SCHEMA_VERSION, organization: { id: 'org' }, resources: {}, services: [], quotes: [{ id: 'q', name: 'Q', ...quote }], products: [], settings: {} });
    assert.equal(validateState(base({ offered: createOfferedRecord({ rate: 10, at: iso() }), offerValidityDays: 30 })).ok, true);
    assert.equal(validateState(base({ offered: null, offerValidityDays: null })).ok, true);
    assert.equal(validateState(base({})).ok, true, 'las cotizaciones de antes no lo tienen');
    assert.equal(validateState(base({ offered: 'mil pesos' })).ok, false);
    assert.equal(validateState(base({ offerValidityDays: 'treinta' })).ok, false);
    assert.equal(validateState(base({ offerValidityDays: -1 })).ok, false);
  });

  test('migraciones: un estado de una versión anterior con `offered` lo conserva', () => {
    const offered = createOfferedRecord({ rate: 1234, unit: 'day', at: iso() });
    const old = { schemaVersion: 10, organization: { id: 'org', name: 'X' }, resources: {}, services: [], quotes: [{ id: 'q', name: 'Q', organizationId: 'org', offered, offerValidityDays: 10 }], products: [], settings: {} };
    const migrated = migrateState(old);
    const out = migrated.state || migrated;
    const q = out.quotes.find((x) => x.id === 'q');
    assert.deepEqual(q.offered, offered);
    assert.equal(q.offerValidityDays, 10);
  });

  test('backup: exportar e importar conserva `offered` y la validez', async () => {
    const { repository } = await localService();
    const offered = createOfferedRecord({ rate: 4321, unit: 'day', currency: 'ARS', at: iso(), appVersion: '0.25.3' });
    await repository.saveQuote({ ...createEmptyQuote({ organizationId: (await repository.getOrganization()).id }), id: 'q-bk', name: 'Backup', status: 'sent', offered, offerValidityDays: 20 });
    const data = JSON.parse(JSON.stringify(await repository.exportBackup()));
    const other = new LocalStorageRepository(new MemoryStorage(), { now: iso });
    await other.init();
    await other.importBackup(data);
    const q = await other.getQuote('q-bk');
    assert.deepEqual(q.offered, offered);
    assert.equal(q.offerValidityDays, 20);
  });

  test('nube: otro dispositivo ve el precio ofrecido y la validez', async () => {
    const server = createFakeServer();
    server.addUser({ id: 'a' });
    const open = async () => {
      const gw = server.gatewayFor('a');
      const m = await gw.loadMembership('a');
      const repo = new SupabaseRepository({ gateway: gw, organization: m.organization, userId: 'a', role: m.role, cacheStorage: new SpyStorage(), timers: noTimers });
      await repo.init();
      return { repo, orgId: m.organization.id };
    };
    const first = await open();
    const offered = createOfferedRecord({ rate: 5000, unit: 'hour', at: iso() });
    await first.repo.saveQuote({ ...createEmptyQuote({ organizationId: first.orgId }), id: 'q-cloud', name: 'Nube', status: 'sent', offered, offerValidityDays: 7 });
    const second = await open();
    const q = await second.repo.getQuote('q-cloud');
    assert.deepEqual(q.offered, offered);
    assert.equal(q.offerValidityDays, 7);
  });
});

describe('A3 · condiciones del PDF del cliente', () => {
  test('cantidad del mes, pago, ajuste y validez, sólo con datos cargados', () => {
    const q = { ...cot0009Quote(), id: 'q', offerDate: '2026-10-01', contractMonths: 12, priceAdjustment: { mode: 'adjusted', expectedMonthlyInflationPct: null }, offerValidityDays: 15 };
    const items = clientConditions(q, computeQuote(q));
    const byId = Object.fromEntries(items.map((i) => [i.id, i.text]));
    assert.equal(byId.volume, 'Precio válido para 2.400 m³ por mes.');
    assert.equal(byId.payment, 'Pago a 60 días de la fecha de la factura.');
    assert.equal(byId.adjustment, 'El precio se ajusta según lo acordado entre las partes.');
    assert.equal(byId.validity, 'Esta oferta vale 15 días desde su fecha.');
    // Nada interno: ni costos, ni margen, ni la mínima.
    assert.ok(!/costo|margen|mínim|ganancia/i.test(items.map((i) => i.text).join(' ')));
  });

  test('precio fijo por N meses; por día con días y horas; lo que falta no se imprime', () => {
    const q = createEmptyQuote({ organizationId: 'org' });
    q.unit = 'day';
    q.activity.activeDaysPerMonth = 22;
    q.activity.hoursPerActiveDay = 8;
    q.contractMonths = 6;
    q.priceAdjustment = { mode: 'fixed', expectedMonthlyInflationPct: 2 };
    q.finance.paymentTermDays = null;
    const items = clientConditions(q, computeQuote(q));
    const byId = Object.fromEntries(items.map((i) => [i.id, i.text]));
    assert.equal(byId.volume, 'Precio válido para 22 días de trabajo por mes, de 8 h por día.');
    assert.equal(byId.adjustment, 'Precio fijo por 6 meses.');
    assert.equal(byId.payment, undefined);
    assert.equal(byId.validity, undefined);
    // Sin decidir el ajuste o con un mes de contrato: no se dice nada del ajuste.
    q.contractMonths = 1;
    assert.equal(clientConditions(q, computeQuote(q)).some((i) => i.id === 'adjustment'), false);
  });

  test('validez: vacío, 0 o texto = no se imprime', () => {
    assert.equal(offerValidityDaysOf({ offerValidityDays: null }), null);
    assert.equal(offerValidityDaysOf({ offerValidityDays: '' }), null);
    assert.equal(offerValidityDaysOf({ offerValidityDays: 0 }), null);
    assert.equal(offerValidityDaysOf({ offerValidityDays: 'x' }), null);
    assert.equal(offerValidityDaysOf({ offerValidityDays: 30 }), 30);
    assert.equal(offerValidityDaysOf({}), null);
  });
});
