/**
 * Cotizaciones: listado (búsqueda, filtro por estado, vista simple o
 * detallada, acciones) y pantalla "Nueva cotización" (en blanco o desde
 * plantilla de servicio).
 *
 * La vista simple muestra sólo Servicio, Cliente, Estado, Tarifa y Margen;
 * el resto (código, costo mensual, break-even, completitud, cambiar estado,
 * duplicar, eliminar) queda en "Más opciones" de cada fila o en la vista
 * detallada.
 *
 * También exporta columnas y helpers de presentación de cotizaciones que
 * reutilizan Inicio y Escenarios.
 */

import { h, s, mount, debounce, uniqueId } from '../dom.js';
import { actionToast, badge, banner, button, card, confirmDialog, disclosure, emptyState, icon, linkButton, openDialog, pageIntro, progressBar, table } from '../components.js';
import { formatDateTime, formatDays, formatMoney, formatPercent, formatPeriod, EMPTY } from '../../core/format.js';
import { isFiniteNumber } from '../../core/money.js';
import { QUOTE_STATUSES, labelOf } from '../../domain/catalogs.js';
import { billingUnitPhrase, componentsServiceLabel } from '../../domain/contract.js';
import { illustrativeInfo } from '../../domain/quote-factory.js';
import { billingUnitOf } from '../../domain/billing-units.js';
import { usesTimeBasis } from '../../domain/cost-basis.js';
import { quantityCeilText } from '../unit-text.js';
import { breakEvenZeroText } from '../result-text.js';
import { markFreshQuote, onSessionReset } from '../session-memory.js';
import { completenessTone } from '../../engines/completeness-engine.js';
import { illustrativeTag, userErrorMessage } from '../layout.js';
import { templateContents, templateUnitLabel } from './services.js';
import { openRateUpdateDialog, ratePeriodNode } from '../rate-update-ui.js';
import { staleRateCheck } from '../../engines/rate-update-engine.js';
import { companySetupCard } from '../company-defaults.js';

export { completenessTone };

// ------------------------------------------------------- helpers compartidos

export const UNIT_SHORT = Object.freeze({ day: 'día', hour: 'hora', month: 'mes' });

/** "día", "hora", "mes", "m³", "viaje", "pozo"… (unidad de cobro de la cotización, PLAN-2026-009). */
export function quoteUnitShort(quote) {
  return billingUnitOf(quote || {}).short || 'unidad';
}

const STATUS_TONES = Object.freeze({ draft: 'gray', sent: 'blue', won: 'green', lost: 'red', archived: 'navy' });

/** Etapas del editor (para explicar "cómo sigue" sin mostrar los 10 pasos). */
const QUOTE_STAGES = Object.freeze([
  { title: 'El servicio', text: 'Qué servicio vas a prestar, en qué unidad le cobrás al cliente y cuánto esperás trabajar.' },
  { title: 'Los recursos', text: 'Tu gente (sueldo por mes y valor de su hora), equipos, insumos y materiales, y viajes.' },
  { title: 'Otros gastos', text: 'Gastos de estructura, plazo de cobro e imprevistos.' },
  { title: 'El precio', text: 'Cuánto querés ganar y tus reglas comerciales.' },
  { title: 'Resultado', text: 'Costo, tarifa mínima, tarifa sugerida y días para no perder plata.' },
]);

/** Ruta del editor de una cotización. */
export function quoteHref(quote, step = null) {
  const base = `#/cotizaciones/${encodeURIComponent(quote.id)}`;
  return step ? `${base}/${step}` : base;
}

/**
 * "Ver detalle": el resultado de la cotización. Si no se pudo calcular
 * (datos inválidos), se abre el editor para revisarla.
 */
export function quoteDetailHref(quote, summary) {
  return summaryFailed(summary) ? quoteHref(quote) : quoteHref(quote, 'result');
}

export function statusBadge(status) {
  return badge(labelOf(QUOTE_STATUSES, status, 'Sin estado'), STATUS_TONES[status] || 'gray');
}

/**
 * Color del margen: rojo si pierde plata (resultado negativo o bajo piso con
 * pérdida), naranja si no llega al objetivo. Sin tarifa no hay margen:
 * gris.
 */
export function marginTone(summary) {
  if (!summary || !isFiniteNumber(summary.marginPct)) return 'gray';
  if (summary.marginPct < 0 || summary.belowFloor) return 'red';
  if (summary.belowTarget) return 'orange';
  return 'green';
}

/** true si la cotización no se pudo calcular (datos inválidos). */
export function summaryFailed(summary) {
  return !summary || summary.error === true;
}

/** Marca ILUSTRATIVO de una cotización (nunca lanza, aun con datos raros). */
export function quoteIllustrative(quote) {
  try {
    return illustrativeInfo(quote && typeof quote === 'object' ? quote : {});
  } catch {
    return { any: false, quote: false, lines: 0, fuel: false };
  }
}

/**
 * true si es una cotización DE EJEMPLO (la de la empresa ficticia, marcada
 * ILUSTRATIVA entera). Una cotización propia que sólo usa algún valor
 * ilustrativo (p. ej. el precio del combustible) no es "de ejemplo".
 */
export function isExampleQuote(quote) {
  return quoteIllustrative(quote).quote === true;
}

function illustrativeQuoteTag(quote) {
  const info = quoteIllustrative(quote);
  if (!info.any) return null;
  return illustrativeTag(
    info.quote
      ? 'Cotización de demostración con valores ilustrativos'
      : 'Tiene valores ILUSTRATIVOS copiados de plantillas, recursos o Configuración: reemplazalos por valores propios vigentes',
  );
}

/** Texto seguro para mostrar (los datos importados pueden traer cualquier tipo). */
function textOf(value, fallback) {
  return typeof value === 'string' && value.trim() !== '' ? value : fallback;
}

function completenessCell(pct) {
  return h(
    'div',
    { class: 'completeness-cell', title: 'Qué parte de la estructura de costos ya cargaste' },
    progressBar(pct, completenessTone(pct), { label: 'Costos cargados' }),
    h('span', { class: 'mono small' }, formatPercent(pct, { decimals: 0 })),
  );
}

const muted = (text = EMPTY) => h('span', { class: 'muted' }, text);

/** Ícono "más opciones" (tres puntos), dibujado acá porque components.js no lo trae. */
function moreIcon() {
  return s(
    'svg',
    { viewBox: '0 0 24 24', width: 18, height: 18, class: 'icon', 'aria-hidden': 'true' },
    s('circle', { cx: 5, cy: 12, r: 2, fill: 'currentColor' }),
    s('circle', { cx: 12, cy: 12, r: 2, fill: 'currentColor' }),
    s('circle', { cx: 19, cy: 12, r: 2, fill: 'currentColor' }),
  );
}

/**
 * "Tarifa a revisar" (H1, 0.25.3): la tarifa vigente de "Actualizar tarifa" se calculó con costos
 * que la cotización ya no tiene. En rojo si quedó por debajo de la tarifa mínima de hoy.
 */
export function staleRateBadge(summary) {
  const check = summary && !summaryFailed(summary) ? staleRateCheck(summary.rateUpdate, summary) : null;
  if (!check) return null;
  return badge('Tarifa a revisar', check.belowFloor ? 'red' : 'orange', {
    title: check.belowFloor
      ? 'Los costos cambiaron desde que actualizaste la tarifa y la vigente quedó por debajo de la tarifa mínima de hoy. Abrila para revisarla.'
      : 'Los costos cambiaron desde que actualizaste la tarifa: la vigente se calculó con los de antes. Abrila para revisarla.',
  });
}

/** Tarifa de lista (la sugerida o la que ofrecés) con su unidad ("$ 2.259.000 /día") o "Sin tarifa". */
export function quoteRateNode(quote, summary) {
  if (summaryFailed(summary)) return muted();
  // Tarifa vigente (0.11): si se actualizó por EECC, la del último período.
  const ru = summary.rateUpdate;
  if (ru && ru.updated && isFiniteNumber(ru.rate)) {
    return h(
      'span',
      { class: 'rate-cell', title: `Actualizada a ${formatPeriod(ru.period)} (base ${formatPeriod(ru.basePeriod)}: ${formatMoney(ru.baseRate)})` },
      h('span', { class: 'nowrap' }, formatMoney(ru.rate), h('span', { class: 'unit-suffix' }, ` /${quoteUnitShort(quote)}`)),
      h('span', { class: 'cell-sub nowrap' }, `act. ${formatPeriod(ru.period)}`),
      staleRateBadge(summary),
    );
  }
  return isFiniteNumber(summary.commercialListRate)
    ? h('span', { class: 'nowrap' }, formatMoney(summary.commercialListRate), h('span', { class: 'unit-suffix' }, ` /${quoteUnitShort(quote)}`))
    : muted('Sin tarifa');
}

/**
 * Columnas de la vista "Tarifas" (0.11): ítem, unidad de medida, valor vigente, período de la
 * tarifa y "Actualizar tarifa".
 */
export function rateColumns({ onUpdate, href = ({ quote, summary }) => quoteDetailHref(quote, summary) } = {}) {
  return [
    {
      key: 'item',
      label: 'Ítem',
      className: 'col-service',
      render: (row) => {
        const { quote, summary } = row;
        return h(
          'div',
          { class: 'cell-main' },
          h('a', { href: href(row), class: 'cell-title' }, textOf(quote.name, 'Sin nombre')),
          h('span', { class: 'cell-sub' }, h('span', { class: 'mono' }, textOf(quote.code, EMPTY)), typeof quote.client === 'string' && quote.client.trim() ? ` · ${quote.client}` : ''),
          summaryFailed(summary) ? failedBadge(quote) : null,
        );
      },
    },
    { key: 'unit', label: 'Unidad', render: ({ quote }) => h('span', { class: 'nowrap' }, quoteUnitShort(quote)) },
    {
      key: 'value',
      label: 'Valor',
      align: 'right',
      render: ({ quote, summary }) => {
        if (summaryFailed(summary)) return muted();
        const ru = summary.rateUpdate;
        const rate = ru && isFiniteNumber(ru.rate) ? ru.rate : summary.commercialListRate;
        if (!isFiniteNumber(rate)) return muted('Sin tarifa');
        return h(
          'span',
          { class: 'rate-cell' },
          h('span', { class: 'nowrap' }, formatMoney(rate)),
          ru && ru.updated ? h('span', { class: 'cell-sub nowrap', title: `Aumento acumulado desde ${formatPeriod(ru.basePeriod)}` }, `${ru.totalPct >= 0 ? '+' : ''}${formatPercent(ru.totalPct)}`) : null,
          staleRateBadge(summary),
        );
      },
    },
    { key: 'period', label: 'Período de la tarifa', render: ({ summary }) => (summaryFailed(summary) ? muted() : ratePeriodNode(summary.rateUpdate)) },
    {
      key: 'action',
      label: h('span', { class: 'sr-only' }, 'Acciones'),
      align: 'right',
      className: 'col-actions',
      render: (row) =>
        button('Actualizar tarifa', {
          variant: 'secondary',
          size: 'sm',
          icon: 'chart',
          disabled: summaryFailed(row.summary),
          onClick: () => onUpdate(row),
          attrs: { 'aria-label': `Actualizar la tarifa de ${quoteRef(row.quote)}` },
        }),
    },
  ];
}

/** Margen esperado como insignia de color (o "—" si no hay tarifa). */
export function quoteMarginNode(summary) {
  return !summaryFailed(summary) && isFiniteNumber(summary.marginPct)
    ? badge(formatPercent(summary.marginPct), marginTone(summary), { title: 'Margen sobre precio de venta (no es markup)' })
    : h('span', { class: 'muted', title: summaryFailed(summary) ? 'No se pudo calcular' : 'Sin tarifa no hay margen' }, EMPTY);
}

function failedBadge(quote) {
  return h(
    'span',
    { class: 'cell-error' },
    badge('No se pudo calcular', 'red', { title: 'Esta cotización tiene datos que no se pueden calcular. Abrila para revisarlos.' }),
    h('a', { href: quoteHref(quote), class: 'cell-error-link' }, 'Abrir y revisar'),
  );
}

/** Celda "Servicio": nombre (enlace), código y tipo, ILUSTRATIVO y error. */
function serviceCell({ quote, summary }, href) {
  return h(
    'div',
    { class: 'cell-main' },
    h('a', { href, class: 'cell-title' }, textOf(quote.name, 'Sin nombre')),
    h('span', { class: 'cell-sub' }, h('span', { class: 'mono' }, textOf(quote.code, EMPTY)), ` · ${quote.unitPending === true ? 'Unidad sin elegir' : componentsServiceLabel(quote) || billingUnitPhrase(quote)}`),
    summaryFailed(summary) ? failedBadge(quote) : null,
    illustrativeQuoteTag(quote),
  );
}

/**
 * Columnas de la lista simple (Servicio, Cliente, Estado, Tarifa, Margen y
 * una acción por fila). Cada fila es `{ quote, summary }`.
 * @param {{ action?: (row) => Node, showStatus?: boolean, href?: (row) => string }} [options]
 */
export function quoteSummaryColumns({ action = null, showStatus = true, href = ({ quote, summary }) => quoteDetailHref(quote, summary) } = {}) {
  return [
    { key: 'service', label: 'Servicio', className: 'col-service', render: (row) => serviceCell(row, href(row)) },
    { key: 'client', label: 'Cliente', render: ({ quote }) => (typeof quote.client === 'string' && quote.client.trim() ? quote.client : muted()) },
    showStatus ? { key: 'status', label: 'Estado', render: ({ quote }) => statusBadge(quote.status) } : null,
    { key: 'rate', label: 'Tarifa', align: 'right', render: ({ quote, summary }) => quoteRateNode(quote, summary) },
    { key: 'margin', label: 'Margen', align: 'right', render: ({ summary }) => quoteMarginNode(summary) },
    action ? { key: 'action', label: h('span', { class: 'sr-only' }, 'Acciones'), align: 'right', className: 'col-actions', render: action } : null,
  ].filter(Boolean);
}

/** Botón "Ver detalle" de una fila. */
export function detailLink(quote, summary) {
  return linkButton('Ver detalle', quoteDetailHref(quote, summary), {
    variant: 'secondary',
    size: 'sm',
    attrs: { 'aria-label': `Ver detalle de ${quoteRef(quote)}` },
  });
}

/**
 * Columnas estándar (detalladas) de una tabla de cotizaciones. Cada fila es
 * `{ quote, summary }` (resultado de quotes.listQuotes()).
 */
export function quoteColumns({ statusCell = null } = {}) {
  return [
    {
      key: 'quote',
      label: 'Cotización',
      className: 'col-service',
      render: ({ quote, summary }) => {
        const failed = summaryFailed(summary);
        return h(
          'div',
          { class: 'cell-main' },
          h('a', { href: quoteHref(quote), class: 'cell-title' }, textOf(quote.name, 'Sin nombre')),
          h('span', { class: 'cell-sub' }, h('span', { class: 'mono' }, textOf(quote.code, EMPTY)), ` · ${quote.unitPending === true ? 'Unidad sin elegir' : componentsServiceLabel(quote) || billingUnitPhrase(quote)}`),
          failed ? failedBadge(quote) : null,
          illustrativeQuoteTag(quote),
        );
      },
    },
    { key: 'client', label: 'Cliente', render: ({ quote }) => (typeof quote.client === 'string' && quote.client.trim() ? quote.client : muted()) },
    {
      key: 'totalCost',
      label: 'Costo del mes',
      align: 'right',
      render: ({ summary }) => (summaryFailed(summary) ? muted() : h('span', { class: 'nowrap' }, formatMoney(summary.totalCost))),
    },
    { key: 'rate', label: 'Tarifa', align: 'right', render: ({ quote, summary }) => quoteRateNode(quote, summary) },
    {
      key: 'margin',
      label: 'Margen esperado',
      align: 'right',
      // Sin tarifa el margen es null: se muestra "—" sin badge.
      render: ({ summary }) => quoteMarginNode(summary),
    },
    {
      key: 'breakEven',
      label: 'Para no perder (por mes)',
      align: 'right',
      render: ({ quote, summary }) => breakEvenNode(quote, summary),
    },
    { key: 'completeness', label: 'Costos cargados', render: ({ summary }) => (summaryFailed(summary) ? muted() : completenessCell(summary.completenessPct)) },
    { key: 'status', label: 'Estado', render: statusCell || (({ quote }) => statusBadge(quote.status)) },
  ];
}

function breakEvenNode(quote, summary) {
  if (summaryFailed(summary)) return muted();
  const unit = billingUnitOf(quote || {});
  if (unit.kind === 'month') return h('span', { class: 'muted', title: 'Con abono mensual la facturación no depende de los días: no hay break-even en días.' }, 'No aplica');
  // Por tiempo usado sin costos fijos (2026-11-18): no hay días mínimos que cubrir.
  if (usesTimeBasis(quote) && summary.breakEvenZeroReason === 'no_fixed_costs') return h('span', { class: 'muted', title: 'Tu gente y tus equipos se cotizan por las horas que usan: sin costos fijos del mes, no hay días mínimos.' }, 'No aplica');
  // Equilibrio en 0 (PLAN-2026-012): "Desde el primer viaje", nunca "0 viajes".
  const zero = summary.breakEvenZeroReason
    ? breakEvenZeroText({ breakEven: { reachable: true, zeroReason: summary.breakEvenZeroReason }, unitInfo: unit }, { compact: true })
    : null;
  if (zero) return h('span', { class: 'nowrap', title: breakEvenZeroText({ breakEven: { reachable: true, zeroReason: summary.breakEvenZeroReason }, unitInfo: unit }) }, zero);
  // Por cantidad (m³, viajes…) el equilibrio se lee en esa unidad (PLAN-2026-009).
  if (unit.kind === 'quantity' || unit.kind === 'event') {
    return h('span', { class: 'nowrap', title: `Cantidad por mes para no perder plata, en ${unit.plural} (break-even)` }, quantityCeilText(summary.breakEvenQuantity, { unitInfo: unit }));
  }
  return h('span', { class: 'nowrap', title: 'Días de trabajo por mes necesarios para no perder plata (break-even)' }, surfaceDays(summary.breakEvenDays));
}

/**
 * Días en superficie: 1 decimal ("6,4 días"), 2 debajo de 1 día ("0,45 días")
 * para no mostrar "0,5" cuando es 0,45 — mismo criterio que el resultado. El
 * valor exacto queda en "Ver cálculo".
 */
export function surfaceDays(value) {
  return formatDays(value, { decimals: isFiniteNumber(value) && Math.abs(value) < 1 ? 2 : 1 });
}

/** Código o nombre de la cotización para textos y etiquetas accesibles. */
export function quoteRef(quote) {
  return textOf(quote && quote.code, textOf(quote && quote.name, 'cotización sin nombre'));
}

/** Hace clickeables las filas de una tabla (los links y botones siguen funcionando). */
export function attachRowNavigation(tableWrap, rows, onOpen) {
  if (!rows.length) return;
  const trs = tableWrap.querySelectorAll('tbody tr');
  trs.forEach((tr, i) => {
    const row = rows[i];
    if (!row) return;
    tr.classList.add('row-link');
    tr.addEventListener('click', (event) => {
      const target = event.target;
      if (target && typeof target.closest === 'function' && target.closest('a, button, select, input, textarea, label')) return;
      onOpen(row);
    });
  });
}

function normalizeSearch(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

/** Filtro puro por texto (nombre, cliente, código) y estado. */
export function filterQuoteItems(items, { query = '', status = '' } = {}) {
  const q = normalizeSearch(query);
  return items.filter(({ quote }) => {
    if (status && quote.status !== status) return false;
    if (!q) return true;
    return [quote.name, quote.client, quote.code].some((v) => normalizeSearch(v).includes(q));
  });
}

function kvList(entries) {
  return h('dl', { class: 'kv-list' }, ...entries.filter(Boolean).map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

/** Banner de cotizaciones que no se pudieron calcular (null si no hay). */
export function failedQuotesBanner(items) {
  const failed = items.filter(({ summary }) => summaryFailed(summary)).length;
  if (!failed) return null;
  return banner(
    `${failed === 1 ? 'Una cotización no se pudo calcular' : `${failed} cotizaciones no se pudieron calcular`} porque tiene${failed === 1 ? '' : 'n'} datos inválidos (por ejemplo, de un backup importado). Abrila${failed === 1 ? '' : 's'} para revisar los valores.`,
    'warning',
  );
}

/** Demo guiada abierta desde la app: su encabezado ofrece "Volver a RATEOS" (→ #/inicio). */
export const DEMO_FROM_APP_HREF = '#/demo?desde=app';

/** Estado vacío "todavía no creaste ninguna cotización". */
export function noQuotesState() {
  return emptyState({
    icon: 'quote',
    title: 'Todavía no tenés cotizaciones.',
    text: 'Empezá calculando cuánto cuesta uno de tus servicios. Si querés ver primero cómo funciona, probá la demo: está aparte y no toca tus datos.',
    action: linkButton('Crear primera cotización', '#/cotizaciones/nueva', { variant: 'primary', icon: 'plus' }),
    secondary: linkButton('Probar una demo', DEMO_FROM_APP_HREF, { variant: 'secondary', icon: 'play' }),
  });
}

// -------------------------------------------------------------------- listado

/** Última vista del listado (simple, tarifas o detallada) mientras dura la sesión. */
let lastListView = 'simple';
onSessionReset(() => {
  lastListView = 'simple';
});

export async function render(root, app) {
  const { ctx } = app;
  const newQuoteAction = () => linkButton('Nueva cotización', '#/cotizaciones/nueva', { variant: 'primary', icon: 'plus' });
  app.setHeader({ title: 'Cotizaciones', breadcrumbs: [{ label: 'Inicio', href: '#/inicio' }], actions: [newQuoteAction()] });

  const state = { query: '', status: '', items: [], view: lastListView };
  const listHost = h('div', { class: 'quotes-list-host' });
  const countEl = h('span', { class: 'muted small toolbar-count', role: 'status' });

  const searchId = uniqueId('buscar');
  const statusId = uniqueId('filtro-estado');
  const searchInput = h('input', { id: searchId, type: 'search', class: 'search-input', placeholder: 'Nombre, cliente o código', maxlength: '100', autocomplete: 'off' });
  const applySearch = debounce(() => {
    state.query = searchInput.value;
    renderList();
  }, 200);
  searchInput.addEventListener('input', applySearch);

  const statusSelect = h(
    'select',
    { id: statusId, class: 'filter-select' },
    h('option', { value: '' }, 'Todos los estados'),
    ...QUOTE_STATUSES.map((s) => h('option', { value: s.id }, s.label)),
  );
  statusSelect.addEventListener('change', () => {
    state.status = statusSelect.value;
    renderList();
  });

  // Vista simple / detallada (sólo en memoria mientras se usa la pantalla).
  const viewButtons = [
    { id: 'simple', label: 'Simple', title: 'Servicio, cliente, estado, tarifa y margen' },
    { id: 'rates', label: 'Tarifas', title: 'Ítem, unidad, valor, período de la tarifa y "Actualizar tarifa"' },
    { id: 'detailed', label: 'Detallada', title: 'Suma costo del mes, cuánto facturar para no perder, costos cargados y acciones' },
  ].map((v) => {
    const btn = h('button', { type: 'button', class: 'segmented-btn', title: v.title, 'aria-pressed': v.id === state.view ? 'true' : 'false' }, v.label);
    btn.addEventListener('click', () => {
      state.view = v.id;
      lastListView = v.id;
      viewButtons.forEach((b) => b.el.setAttribute('aria-pressed', b.id === state.view ? 'true' : 'false'));
      renderList();
    });
    return { id: v.id, el: btn };
  });
  const viewToggle = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Vista del listado' }, ...viewButtons.map((b) => b.el));

  const toolbar = h(
    'div',
    { class: 'toolbar' },
    h('div', { class: 'toolbar-field toolbar-search' }, h('label', { class: 'toolbar-label', for: searchId }, 'Buscar'), searchInput),
    h('div', { class: 'toolbar-field' }, h('label', { class: 'toolbar-label', for: statusId }, 'Estado'), statusSelect),
    h('span', { class: 'spacer' }),
    countEl,
    viewToggle,
  );

  async function load() {
    state.items = await ctx.quotes.listQuotes();
    renderList();
  }

  async function changeStatus(quote, status, select) {
    select.disabled = true;
    try {
      const fresh = await ctx.quotes.getQuote(quote.id);
      if (!fresh) throw new Error('not_found');
      await ctx.quotes.saveQuote({ ...fresh, status });
      app.toast(`${textOf(quote.code, 'Cotización')}: estado "${labelOf(QUOTE_STATUSES, status)}".`, 'success');
      await load();
      return true;
    } catch (error) {
      app.toast(userErrorMessage(error, 'No se pudo cambiar el estado.'), 'danger');
      select.value = quote.status;
      select.disabled = false;
      return false;
    }
  }

  async function duplicate(quote) {
    try {
      const copy = await ctx.quotes.duplicateQuote(quote.id);
      if (!copy) throw new Error('not_found');
      app.toast(`Se creó ${copy.code}: copia de ${quoteRef(quote)}.`, 'success');
      await load();
      return true;
    } catch (error) {
      app.toast(userErrorMessage(error, 'No se pudo duplicar la cotización.'), 'danger');
      return false;
    }
  }

  async function remove(quote) {
    const ok = await confirmDialog({
      title: 'Eliminar cotización',
      message: `¿Eliminar "${textOf(quote.name, 'Sin nombre')}" (${textOf(quote.code, 'sin código')})? Vas a poder deshacerlo durante unos segundos.`,
      confirmLabel: 'Eliminar',
      danger: true,
    });
    if (!ok) return false;
    try {
      // Auditoría externa B-02: copia completa para "Deshacer" (la lista puede tener sólo el resumen).
      const full = await ctx.quotes.getQuote(quote.id);
      const copy = full ? JSON.parse(JSON.stringify(full)) : null;
      await ctx.quotes.deleteQuote(quote.id);
      if (copy) {
        actionToast('Cotización eliminada.', {
          onAction: async () => {
            try {
              await ctx.quotes.saveQuote(copy);
              app.toast('Cotización recuperada.', 'success');
              // Sólo se redibuja si la persona sigue en la lista.
              if (root.isConnected) await load();
            } catch (error) {
              app.toast(userErrorMessage(error, 'No se pudo recuperar la cotización.'), 'danger');
            }
          },
        });
      } else app.toast('Cotización eliminada.', 'success');
      await load();
      return true;
    } catch (error) {
      app.toast(userErrorMessage(error, 'No se pudo eliminar la cotización.'), 'danger');
      return false;
    }
  }

  const statusSelectFor = (quote, { id = null, label = `Estado de ${quoteRef(quote)}` } = {}) => {
    const select = h(
      'select',
      { class: 'status-select', id, 'aria-label': id ? null : label, dataset: { tone: STATUS_TONES[quote.status] || 'gray' } },
      ...QUOTE_STATUSES.map((s) => h('option', { value: s.id, selected: s.id === quote.status }, s.label)),
    );
    select.value = quote.status;
    return select;
  };

  /** "Actualizar tarifa" de una fila (0.11). */
  function updateRate({ quote, summary }) {
    openRateUpdateDialog({ app, quote, summary, onSaved: () => load() });
  }

  /** "Más opciones" de una fila: datos secundarios y acciones. */
  function openOptions({ quote, summary }) {
    const failed = summaryFailed(summary);
    const statusId = uniqueId('estado');
    const select = statusSelectFor(quote, { id: statusId });
    let dialogRef = null;
    select.addEventListener('change', async () => {
      if (await changeStatus(quote, select.value, select)) dialogRef.close();
    });
    const dupBtn = button('Duplicar', { variant: 'secondary', icon: 'copy' });
    dupBtn.addEventListener('click', async () => {
      dupBtn.disabled = true;
      if (await duplicate(quote)) dialogRef.close();
      else dupBtn.disabled = false;
    });
    const rateBtn = button('Actualizar tarifa', { variant: 'secondary', icon: 'chart', disabled: failed });
    rateBtn.addEventListener('click', () => {
      dialogRef.close();
      updateRate({ quote, summary });
    });
    const delBtn = button('Eliminar', { variant: 'danger', icon: 'trash' });
    delBtn.addEventListener('click', async () => {
      if (await remove(quote)) dialogRef.close();
    });
    const content = h(
      'div',
      { class: 'stack quote-options' },
      kvList([
        ['Código', h('span', { class: 'mono' }, textOf(quote.code, EMPTY))],
        ['Servicio', componentsServiceLabel(quote) || billingUnitPhrase(quote)],
        ['Costo del mes', failed ? EMPTY : formatMoney(summary.totalCost)],
        ['Tarifa', quoteRateNode(quote, summary)],
        ['Período de la tarifa', failed ? EMPTY : ratePeriodNode(summary.rateUpdate)],
        ['Margen esperado', quoteMarginNode(summary)],
        ['Para no perder (por mes)', breakEvenNode(quote, summary)],
        ['Costos cargados', failed ? EMPTY : completenessCell(summary.completenessPct)],
        ['Última modificación', formatDateTime(quote.updatedAt)],
      ]),
      h('div', { class: 'field' }, h('label', { class: 'field-label', for: statusId }, 'Estado'), h('div', {}, select)),
      quoteIllustrative(quote).any ? h('p', { class: 'muted small' }, illustrativeQuoteTag(quote), ' Tiene valores ILUSTRATIVOS: reemplazalos por valores propios antes de enviarla.') : null,
    );
    dialogRef = openDialog({
      title: textOf(quote.name, 'Cotización sin nombre'),
      content,
      actions: [delBtn, h('span', { class: 'spacer' }), rateBtn, dupBtn, linkButton('Abrir en el editor', quoteHref(quote), { variant: 'primary', icon: 'edit' })],
    });
  }

  const simpleActions = (row) =>
    h(
      'div',
      { class: 'table-actions' },
      detailLink(row.quote, row.summary),
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-ghost btn-sm btn-icon',
          title: 'Más opciones',
          'aria-label': `Más opciones de ${quoteRef(row.quote)}`,
          'aria-haspopup': 'dialog',
          on: { click: () => openOptions(row) },
        },
        moreIcon(),
      ),
    );

  const detailedActions = ({ quote, summary }) =>
    h(
      'div',
      { class: 'table-actions' },
      linkButton('', quoteDetailHref(quote, summary), { variant: 'secondary', size: 'sm', icon: 'chevronRight', attrs: { title: 'Ver detalle', 'aria-label': `Ver detalle de ${quoteRef(quote)}` } }),
      button('', { variant: 'ghost', size: 'sm', icon: 'copy', title: 'Duplicar', onClick: () => duplicate(quote), attrs: { 'aria-label': `Duplicar ${quoteRef(quote)}` } }),
      button('', { variant: 'danger', size: 'sm', icon: 'trash', title: 'Eliminar', onClick: () => remove(quote), attrs: { 'aria-label': `Eliminar ${quoteRef(quote)}` } }),
    );

  const detailedStatusCell = ({ quote }) => {
    const select = statusSelectFor(quote);
    select.addEventListener('change', () => changeStatus(quote, select.value, select));
    return select;
  };

  function renderList() {
    const filtered = filterQuoteItems(state.items, state);
    const total = state.items.length;
    countEl.textContent = total === 0 ? '' : filtered.length === total ? `${total} ${total === 1 ? 'cotización' : 'cotizaciones'}` : `${filtered.length} de ${total} cotizaciones`;
    toolbar.hidden = total === 0;
    app.setHeader({ title: 'Cotizaciones', breadcrumbs: [{ label: 'Inicio', href: '#/inicio' }], actions: total === 0 ? [] : [newQuoteAction()] });
    if (total === 0) {
      mount(listHost, noQuotesState());
      return;
    }
    if (filtered.length === 0) {
      mount(
        listHost,
        emptyState({
          icon: 'info',
          title: 'Ninguna cotización coincide con la búsqueda.',
          text: 'Probá con otro nombre, cliente o código, o mostrá todos los estados.',
          action: button('Limpiar filtros', {
            variant: 'secondary',
            onClick: () => {
              searchInput.value = '';
              statusSelect.value = '';
              state.query = '';
              state.status = '';
              renderList();
            },
          }),
        }),
      );
      return;
    }
    const detailed = state.view === 'detailed';
    const rates = state.view === 'rates';
    const columns = detailed
      ? [...quoteColumns({ statusCell: detailedStatusCell }), { key: 'actions', label: h('span', { class: 'sr-only' }, 'Acciones'), align: 'right', className: 'col-actions', render: detailedActions }]
      : rates
        ? rateColumns({ onUpdate: updateRate })
        : quoteSummaryColumns({ action: simpleActions });
    const tableEl = table({ columns, rows: filtered, caption: 'Listado de cotizaciones', className: ['quotes-table', 'table-cards', detailed ? 'quotes-table-detailed' : null, rates ? 'quotes-table-rates' : null].filter(Boolean).join(' ') });
    attachRowNavigation(tableEl, filtered, ({ quote, summary }) => app.navigate(quoteDetailHref(quote, summary)));
    mount(
      listHost,
      failedQuotesBanner(filtered),
      tableEl,
      h('p', { class: 'footnote' }, rates
        ? 'Valor: la tarifa vigente. "Actualizar tarifa" la lleva a otro mes con el aumento de cada categoría de costos; la cotización original no cambia.'
        : 'Montos con la actividad estimada de cada cotización. El margen es sobre el precio de venta (no es markup).'),
    );
  }

  mount(root, card({ className: 'list-card' }, h('h2', { class: 'sr-only' }, 'Listado de cotizaciones'), toolbar, listHost));
  await load();
  return () => applySearch.cancel();
}

// ---------------------------------------------------------- nueva cotización

/** Plantillas visibles de entrada en "Nueva cotización" (el resto, en "Ver todas"). */
const VISIBLE_TEMPLATES = 6;

/** Unidades de "¿Cómo le cobrás al cliente?" (0.25.0, PR 4): las cuatro de siempre. */
export const START_UNITS = Object.freeze([
  { unit: 'hour', title: 'Por hora', text: 'Cada hora trabajada.' },
  { unit: 'day', title: 'Por día', text: 'Cada día de trabajo.' },
  { unit: 'month', title: 'Por mes', text: 'Un abono fijo por mes.' },
  { unit: 'job', title: 'Por trabajo', text: 'Un precio por todo el trabajo u obra.' },
]);

function choiceCard({ title, text = null, meta = null, metaStrong = false, tags = [], iconName = null, className = '', data = null, onChoose }) {
  const btn = h(
    'button',
    { type: 'button', class: ['quote-choice', className], dataset: data || undefined },
    iconName ? h('span', { class: 'quote-choice-icon', 'aria-hidden': 'true' }, icon(iconName, { size: 22 })) : null,
    h('span', { class: 'quote-choice-title' }, title),
    text ? h('span', { class: 'quote-choice-text' }, text) : null,
    // meta: una línea o varias (la primera, destacada si metaStrong).
    ...(Array.isArray(meta) ? meta : [meta]).filter(Boolean).map((line, i) => h('span', { class: ['quote-choice-meta', metaStrong && i === 0 ? 'is-strong' : null] }, line)),
    tags.length ? h('span', { class: 'quote-choice-tags' }, ...tags) : null,
    h('span', { class: 'quote-choice-go', 'aria-hidden': 'true' }, icon('arrowRight', { size: 18 })),
  );
  btn.addEventListener('click', onChoose);
  return btn;
}

/** true si la plantilla trae algo más que tipo de servicio y actividad (recursos, costos o condiciones). */
function templateHasContent(service) {
  return templateContents(service).hasContent;
}

/**
 * Orden de las plantillas: primero las que traen recursos, costos o
 * condiciones (arrancás con más cargado), después el resto; dentro de cada
 * grupo, el orden original.
 */
export function orderTemplates(services) {
  const list = Array.isArray(services) ? services : [];
  return [...list.filter(templateHasContent), ...list.filter((s) => !templateHasContent(s))];
}

export async function renderNewQuote(root, app) {
  const { ctx } = app;
  app.setHeader({
    title: 'Nuevo servicio',
    breadcrumbs: [
      { label: 'Inicio', href: '#/inicio' },
      { label: 'Nuevo cálculo', href: '#/nuevo' },
    ],
  });

  const [rawServices, settings] = await Promise.all([ctx.resources.listServices(), app.getSettings ? app.getSettings() : null]);
  const services = orderTemplates(rawServices);
  // 0.24.0 (W-10): mientras la Configuración sea de ejemplo, los datos de la empresa se piden una vez acá.
  const companyCard = companySetupCard({ app, settings, readOnly: Boolean(ctx.init && ctx.init.readOnly) });
  const choices = [];
  let busy = false;

  async function create(templateId, { unit = null, pickUnit = false } = {}) {
    if (busy) return;
    busy = true;
    choices.forEach((b) => {
      b.disabled = true;
    });
    try {
      const quote = await ctx.quotes.createQuote({ templateId, unit, unitPending: pickUnit });
      markFreshQuote(quote.id);
      // "Otra unidad…": sin aviso (en celular tapaba el encabezado); el paso 1 dice que falta la unidad.
      if (!pickUnit) app.toast(`Cotización ${quote.code || ''} creada.`, 'success');
      // "Otra unidad…": se abre el paso 1 con el buscador de la unidad enfocado.
      app.navigate(pickUnit ? `${quoteHref(quote, 'service')}?campo=unit` : quoteHref(quote, 'service'));
    } catch (error) {
      busy = false;
      choices.forEach((b) => {
        b.disabled = false;
      });
      app.toast(userErrorMessage(error, 'No se pudo crear la cotización.'), 'danger');
    }
  }

  // 0.25.0 (PR 4, W-12): en blanco se empieza por la unidad de cobro. Nada preelegido.
  const unitCards = [...START_UNITS.map((u) => choiceCard({
    title: u.title,
    text: u.text,
    className: 'quote-choice-blank quote-unit-choice',
    data: { unit: u.unit },
    onChoose: () => create(null, { unit: u.unit }),
  })), choiceCard({
    title: 'Otra unidad…',
    text: 'Viaje, m³, km, tonelada… La elegís en el paso siguiente.',
    className: 'quote-choice-blank quote-unit-choice',
    data: { unit: 'other' },
    onChoose: () => create(null, { pickUnit: true }),
  })];
  choices.push(...unitCards);
  const blank = h(
    'section',
    { class: 'quote-unit-start', 'aria-labelledby': 'quote-unit-start-title' },
    h('h2', { class: 'quote-unit-start-title', id: 'quote-unit-start-title' }, '¿Cómo le cobrás al cliente?'),
    h('p', { class: 'muted' }, 'Elegí la unidad y empezás una cotización en blanco, paso a paso. Después la podés cambiar en «El servicio».'),
    h('div', { class: 'quote-choice-grid quote-unit-grid' }, ...unitCards),
  );
  const templateCards = services.map((service) => {
    const contents = templateContents(service);
    const choice = choiceCard({
      title: textOf(service.name, 'Plantilla sin nombre'),
      text: textOf(service.description, null),
      meta: [contents.resources, contents.conditions].filter(Boolean),
      metaStrong: contents.hasContent,
      tags: [
        templateUnitLabel(service) ? badge(templateUnitLabel(service), 'navy') : null,
        service.illustrative ? illustrativeTag('Plantilla de demostración con valores ilustrativos') : null,
      ].filter(Boolean),
      onChoose: () => create(service.id),
    });
    choices.push(choice);
    return choice;
  });
  const first = templateCards.slice(0, VISIBLE_TEMPLATES);
  const rest = templateCards.slice(VISIBLE_TEMPLATES);

  mount(
    root,
    h(
      'div',
      { class: 'view-narrow stack-lg' },
      pageIntro({
        title: 'Empezá tu cotización',
        text: services.length
          ? 'Empezá en blanco por cómo le cobrás o desde una plantilla parecida a tu servicio (arrancás con su actividad típica y sus recursos, si los tiene). Después podés cambiar todo.'
          : 'Empezá en blanco por cómo le cobrás: RATEOS te va preguntando paso a paso. Si querés ver antes cómo queda una cotización completa, mirá el ejemplo.',
      }),
      blank,
      first.length ? h('h2', { class: 'quote-unit-start-title' }, 'O empezá desde una plantilla') : null,
      first.length ? h('div', { class: 'quote-choice-grid' }, ...first) : null,
      rest.length
        ? disclosure(
            { summary: `Ver todas las plantillas (${services.length})`, hint: `${rest.length === 1 ? 'Una plantilla más' : `${rest.length} plantillas más`}, con su unidad de cobro y su actividad típica.`, className: 'disclosure-plain quote-choice-more' },
            h('div', { class: 'quote-choice-grid' }, ...rest),
          )
        : null,
      // C8 (revisión de la 0.24.0): quien entró a cotizar ve primero "Empezar en blanco" y las
      // plantillas; la tarjeta de la empresa va debajo (en Inicio sigue arriba).
      companyCard,
      services.length
        ? h('p', { class: 'muted small' }, 'Las plantillas marcadas ILUSTRATIVO traen valores de ejemplo: reemplazalos por los tuyos. Gestioná tus plantillas en ', h('a', { href: '#/servicios' }, 'Servicios'), '.')
        : h('p', { class: 'muted small' }, 'Todavía no tenés plantillas de servicio. Podés guardar cualquier cotización como plantilla desde su resultado.'),
      h('p', { class: 'muted small' }, '¿Vendés unidades que hacés vos (por unidad, docena o kilo)? ', h('a', { href: '#/productos/nuevo' }, 'Calculá un producto'), ' en lugar de un servicio.'),
      disclosure(
        { summary: '¿Cómo sigue?', hint: 'Cinco etapas, de la descripción del servicio a la tarifa.', className: 'disclosure-plain' },
        h(
          'ol',
          { class: 'stage-list' },
          ...QUOTE_STAGES.map((s, i) => h('li', {}, h('span', { class: 'stage-num', 'aria-hidden': 'true' }, String(i + 1)), h('span', { class: 'stage-body' }, h('strong', {}, s.title), h('span', { class: 'muted' }, s.text)))),
        ),
        h(
          'p',
          { class: 'muted small' },
          'Podés volver a cualquier etapa y los resultados se recalculan solos. Se usan los valores por defecto de Configuración → Parámetros económicos (combustible, tasa financiera, margen objetivo, imprevistos y plazo de cobro). Si esos valores son ILUSTRATIVOS, los imprevistos y el plazo de cobro quedan para que los cargues vos.',
        ),
      ),
    ),
  );
}
