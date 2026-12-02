# Reglas de cálculo de RATEOS

Este documento describe **todas** las fórmulas del motor económico tal como están implementadas en `js/engines/` (v0.1.0 + cambios en curso del [CHANGELOG](../CHANGELOG.md), "Sin publicar"). Es parte de la especificación funcional: si una fórmula cambia, este documento, los tests y el [CHANGELOG](../CHANGELOG.md) cambian en el mismo Pull Request (ver [AGENTS.md](../AGENTS.md), "Protección del motor").

> **Valores ILUSTRATIVOS.** Los ejemplos numéricos usan los datos demo de *Patagonia Servicios SRL* (empresa ficticia) o casos de referencia sintéticos. No son escalas salariales, cargas patronales, alícuotas, precios ni costos reales.
>
> **Demo Hidrogrúa y versiones.** Los ejemplos numéricos de la demo "Hidrogrúa por día — Añelo" (costo, estructura, tarifas, tramos y equilibrio) son los de la demo hasta 0.10.0: 4 h extra por día en el puesto, mínimo por llamado de 1 día y tramos de 3 / 5 / 8 % (costo del mes 15.776.498, sugerida 2.259.000). Las fórmulas no cambiaron. Desde 0.10.1 la demo tiene contrato (por servicio prestado, con categorías de gasto), las horas extra van en "Horas extra del trabajo" (4 h al 50 % por llamado, además de las 10 h de cada día, con el uso por hora de los equipos propios, §28), no tiene guardia ni mínimo por llamado ni tramos con descuento: costo del mes 16.380.305, piso 2.047.539 y sugerida 2.276.000 por día.

Convenciones:

- Los porcentajes se expresan en **puntos** (`10` = 10 %). `x%` en una fórmula significa `x / 100`.
- `D` = días activos (facturables) del mes. `F` = costos fijos mensuales. `v` = costo variable por día activo.
- Los motores calculan con valores internos **sin redondear**. El redondeo sólo se aplica al mostrar (ver [Redondeos y precisión](#18-redondeos-y-precisión)).
- Todas las funciones son puras: mismos inputs → mismos outputs. Ninguna devuelve `NaN`, `Infinity` ni `-Infinity`; cuando un resultado no existe devuelven `null` y la UI muestra "—".
- **Todo es sin IVA**: costos, tarifas, facturación y resultado. `t` = impuestos que se pagan sobre lo que se factura (Ingresos Brutos, débitos y créditos, sellos…), en puntos; 0 si no aplican o están sin definir (§13.1). El margen es **antes de Ganancias**.

## Índice

1. [Modelo económico general](#1-modelo-económico-general)
2. [Actividad y on-call](#2-actividad-y-on-call)
    - [2.1 "Cada salida se cuenta completa"](#21-cada-salida-se-cuenta-completa-plan-2026-011-opcional)
3. [Personal](#3-personal)
    - [3.1 Horas extra por tramos (PLAN-2026-010)](#31-horas-extra-por-tramos-plan-2026-010)
    - [3.2 Nómina total y diagrama de rotación (B-1)](#32-nómina-total-y-diagrama-de-rotación-tanda-b-2026-11-b-1-plan-2026-023-opcional)
4. [Equipos](#4-equipos)
    - [4.1 Equipos y servicios externos (alquilados y tercerizados)](#41-equipos-y-servicios-externos-alquilados-y-tercerizados)
    - [4.2 Recursos compartidos: % de los costos fijos](#42-recursos-compartidos--de-los-costos-fijos-plan-2026-012-opcional)
5. [Logística](#5-logística)
    - [5.1 Movilización del recurso principal](#51-movilización-del-recurso-principal)
    - [5.2 Viajes físicos y km de la ruta](#52-viajes-físicos-y-km-de-la-ruta-plan-2026-012)
6. [Materiales y otros costos](#6-materiales-y-otros-costos)
    - [6.1 Moneda y tipo de cambio](#61-moneda-y-tipo-de-cambio)
    - [6.2 Base económica de la oferta](#62-base-económica-de-la-oferta)
7. [Estructura (costos indirectos)](#7-estructura-costos-indirectos)
8. [Financiero y capital de trabajo](#8-financiero-y-capital-de-trabajo)
9. [Contingencia](#9-contingencia)
10. [Costo total y estructura de costos (EECC)](#10-costo-total-y-estructura-de-costos-eecc)
11. [Margen vs markup](#11-margen-vs-markup)
12. [Unidades, reglas comerciales y facturación](#12-unidades-reglas-comerciales-y-facturación)
    - [12.0 Cómo se compone la facturación del mes (ECO-01)](#120-cómo-se-compone-la-facturación-del-mes-eco-01-aud-t1-h-02)
13. [Tarifa piso, precio objetivo y precio comercial](#13-tarifa-piso-precio-objetivo-y-precio-comercial)
    - [13.1 Impuestos sobre la facturación (gross-up)](#131-impuestos-sobre-la-facturación-gross-up)
    - [13.2 Composición del precio, apropiación y total del contrato](#132-composición-del-precio-apropiación-y-total-del-contrato)
14. [Descuentos por volumen y continuidad](#14-descuentos-por-volumen-y-continuidad)
15. [Break-even y días para margen objetivo](#15-break-even-y-días-para-margen-objetivo)
16. [Utilización y matriz tarifa × utilización](#16-utilización-y-matriz-tarifa--utilización)
17. [Sensibilidad, escenarios y comparador de modelos](#17-sensibilidad-escenarios-y-comparador-de-modelos)
18. [Redondeos y precisión](#18-redondeos-y-precisión)
19. [Cost Completeness Score](#19-cost-completeness-score)
20. [Indicadores y alertas](#20-indicadores-y-alertas)
21. [Casos extremos](#21-casos-extremos)
22. [Golden cases](#22-golden-cases)

---

## 1. Modelo económico general

Archivo: `js/engines/cost-engine.js` (`buildCostModel`, `costAtActivity`, `monthsFactor`).

Toda la economía de un servicio se reduce a **costos fijos mensuales** (existen aunque no haya actividad) y **costos variables por día activo**:

```
Costo(D) = F × factorMeses(D) + v × D

factorMeses(D) = 1                        si D ≤ díasDisponibles
               = D / díasDisponibles      si D > díasDisponibles
```

`factorMeses` sólo es mayor a 1 cuando los días activos superan los días disponibles del mes: se interpreta como trabajo de más de un mes y se prorratean los fijos (la traza "Costo total mensual" lo muestra como "Meses de costo fijo" y lo aclara con una nota).

Orden de cálculo dentro de `buildCostModel(quote)`:

1. Costos directos: personal, standby, equipos (posesión, operación y combustible), logística, materiales, otros costos.
2. Estructura (costos indirectos) según el método de absorción.
3. Financiero, sobre los costos que son salida de caja (directos + estructura).
4. Contingencia = % × (directos + estructura + financiero).

Cada línea del modelo (`model.lines`) tiene `category` (categoría de la EECC), `payGroup` (grupo de pago para el financiero), `fixedMonthly`, `variablePerActiveDay` y su parte en efectivo (`cashFixedMonthly`, `cashVariablePerActiveDay`). `F` y `v` son la suma de las 8 categorías (incluidos financiero y contingencia).

**Ejemplo (demo Hidrogrúa por día — Añelo, ILUSTRATIVO):** `F ≈ 9.031.407`, `v ≈ 843.136/día`, `D = 8` → `Costo(8) ≈ 9.031.407 + 6.745.091 = 15.776.498`.

## 2. Actividad y on-call

Archivo: `js/engines/cost-engine.js` (`normalizeActivity`).

| Dato | Regla |
|---|---|
| Días disponibles del mes | `min(availableDaysPerMonth, 31)`; si es 0, negativo o vacío se usa **30** (y `validateQuote` informa el error con la regla `availableDays`). |
| Días activos `D` | `activeDaysPerMonth`; negativo o vacío → 0. Una cotización nueva en blanco empieza con `null` (es un dato de cada cotización, no un default): hasta que se carga, se calcula con 0 días y el Cost Completeness Score marca la actividad en rojo (§19). |
| Días por activación | `daysPerActivation`; si es ≤ 0 o vacío → 1. |
| Horas por día activo | `min(hoursPerActiveDay, 24)`. |
| Activaciones por mes | `D / díasPorActivación` |
| Utilización % | `D / díasDisponibles × 100` |

**On-call.** Un servicio on-call reserva recursos (costos fijos) y se activa por llamado. Todo lo que ocurre "por activación" se convierte a "por día activo" dividiendo por los días por activación:

```
activaciones/mes          = días activos / días por activación
costo por día activo      = costo por activación / días por activación
ingreso por activación    → × activaciones/mes (call-out, movilización, km adicional)
```

Ejemplo demo: 8 días activos, 2 días por activación → **4 activaciones/mes**.

**Terminología de la activación (PLAN-2026-014, LAB-D8).** Internamente hay **una sola magnitud** (la activación: `activationsPerMonth`, `daysPerActivation`, costos "por activación"). En la interfaz se nombra según la cotización (`activationTerms`, `js/domain/activation-terms.js`) y, dentro de una cotización, siempre igual:

| Cotización | Nombre |
|---|---|
| unidad de facturación "llamado" | llamado |
| unidad "trabajo" o "hito" | trabajo |
| on-call | llamado |
| transporte | salida (agrupa uno o más viajes) |
| llave en mano / precio cerrado | trabajo |
| el resto (servicios técnicos, cuadrillas, equipos, **permanentes**…) | intervención |

Un servicio **permanente** usa "intervención", el término neutral: RATEOS no sabe si cada activación es un relevo o un cambio de turno (no hay un dato que lo diga), así que no lo nombra así. Ahí "días por intervención" es un intervalo ("¿Cada cuántos días hay una intervención?"), no una duración; la cuenta es la misma.

"Viaje" (un viaje físico; con la unidad "viaje", lo que se factura), "día de trabajo", "turno" (unidad) y "salida de caja" (plata que sale) son **otras** magnitudes y conservan su nombre. Una magnitud = un significado económico. Los rótulos que citan los avisos salen de la misma función que arma el campo (`activationFieldLabels`), así un aviso nunca nombra un campo que no existe.

### 2.1 "Cada salida se cuenta completa" (PLAN-2026-011, opcional)

Las activaciones por mes son un **promedio** y pueden ser fraccionarias (2.500 m³ / 120 m³ por día / 2 días por intervención = 10,42). Por defecto (`activity.fullActivations` ausente o `false`) cada costo por salida se reparte por día y el mes paga 10,42 salidas, como siempre. Con la opción activa:

```
intervenciones estimadas  A = D / días por intervención          (no cambia: producción y facturación siguen con A)
intervenciones costeadas  C = ⌈A⌉                                (con A entero, C = A y nada cambia)
ajuste del mes            = (C − A) × costo discreto por salida
costo discreto por salida = movilización por sus medios (combustible en ruta + desgaste)
                          + logística auxiliar (combustible y desgaste de vehículos, peajes, viáticos)
                          + externos por llamado / viaje / km, o por hora / día cuando rige el mínimo por llamado
                          + movilización cobrada aparte por el proveedor
                          + materiales y otros costos "por llamado"
                          + su estructura (sólo si es % sobre directo o mano de obra)
                          + su financiación (su salida de caja, con los días de su grupo o de su proveedor)
                          + su contingencia
```

**No se redondean** sueldos, standby, tenencia de equipos, mantenimiento por hora, materiales por mes o por día, externos por mes o global, estructura mensual fija, producción ni facturación (los ingresos por llamado —call-out, movilización cobrada al cliente, km extra— siguen con las intervenciones estimadas: la opción sólo agrega costo). Cada driver existe en una sola línea del modelo (un equipo transportado o una movilización incluida por el proveedor no suma movilización propia), así que el ajuste no cuenta nada dos veces.

El costo pasa a ser **escalonado** en D: el equilibrio, los días para el margen objetivo y el comparador evalúan cada salto (múltiplos de los días por intervención) para no saltear un tramo con pérdida (§15), y la descomposición lineal se marca como no lineal.

**Semántica explícita (PLAN-2026-014, decisión del dueño LAB-D1; la fórmula no cambia).** Apagada, la frecuencia es un **promedio**: con 2 días de trabajo y salidas de 4 días hay 0,5 salidas por mes y los costos por salida se cuentan en proporción (0,5 de la salida). Encendida, los costos físicamente indivisibles por salida se cuentan completos (⌈A⌉). La interfaz muestra siempre tres números: **salidas promedio** (A), **salidas costeadas** (A apagada; ⌈A⌉ encendida) y el **efecto del redondeo** `(⌈A⌉ − A) × costo discreto por salida` (incluido o "no incluido"), en "Cómo se cobra" (`activationRoundingText`), en "Ver cálculo" del costo total y de Movilización y viajes (como nota, apagada) y en el Resultado. Con **menos de una salida por mes**, la opción apagada y costos por salida, un aviso informativo (no resta puntaje; `activations_below_one`, `focus` a la casilla) lo dice con los tres números. Golden: `salidas-menos-de-una-promedio` (costo 3.450.000, efecto +50.000 sin sumar) y `salidas-menos-de-una-completa` (⌈0,5⌉ = 1, costo 3.500.000). Invariante de Test Lab INV-29.

**Unidad "viaje" (viajes derivados, auditoría 2026-11).** Con la unidad "viaje" los viajes físicos salen de los viajes facturados (§5.2), así que el combustible y el desgaste por km (de vehículos, de la movilización por sus medios y de externos por km / viaje, y el combustible por km de un externo) **no** son indivisibles por salida: siguen a los viajes que se hacen. Con la opción encendida, el ajuste de esa cotización redondea sólo peajes, viáticos, cargos por salida, materiales y otros costos por llamado. Ejemplo: 26 viajes a 2 por día con 2 días por salida (A = 6,5) → ajuste = 0,5 × (peajes 10.000 + viáticos 40.000) = **+25.000** (antes +345.000: se costeaban 400 km de dos viajes que no existen).

**Ejemplo (COT-0009 con 2.500 m³):** costo por salida = movilización del vactor 77.500 (52.500 combustible + 25.000 desgaste) + estructura 10 % 7.750 + financiación 5.488,75 (52.500 × 3 % × 75/30 + 25.000 × 3 % × 45/30 + 7.750 × 3 % × 55/30) = **90.738,75**. A = 10,4167, C = 11 → ajuste = 0,5833 × 90.738,75 = **52.930,94** por mes. Personal, tenencia del vactor, la pickup mensual, los m³ y la facturación no cambian. Con 2.400 m³ (A = 10 exacto) el mes no cambia; el equilibrio (≈ 8,04 salidas) sí cuenta la novena salida completa.

## 3. Personal

Archivo: `js/engines/labor-engine.js` (`laborLoadFactor`, `computeLaborLine`, `computeLabor`).

Por persona y por mes:

```
remunerativo          = básico + adicionales
SAC                   = remunerativo × SAC%
vacaciones            = remunerativo × vacaciones%
base de cargas        = remunerativo + SAC + vacaciones
cargas patronales     = base de cargas × cargasPatronales%
ART                   = base de cargas × ART%
remunerativo cargado  = base de cargas + cargas patronales + ART
                      = remunerativo × factorCargas

factorCargas          = (1 + SAC% + vacaciones%) × (1 + cargasPatronales% + ART%)

no remunerativo       = seguros + EPP + capacitación + traslado      (sin cargas)
fijo mensual/persona  = remunerativo cargado + no remunerativo
```

Por día activo y por **posición**:

```
valor hora            = básico / horas normales del mes      (sólo el básico)
valor hora extra      = valor hora × (1 + recargoHE%)
horas extra cargadas  = horasExtraPorDíaActivo × valor hora extra × factorCargas
variable/día/posición = horas extra cargadas + vianda
```

**Relevos y posiciones cubiertas.** RATEOS piensa en posiciones cubiertas, no en cantidad de personas:

```
dotación                 = posiciones × personas por posición
fijo mensual de la línea = fijo mensual/persona × dotación       (todos cobran sueldo)
variable por día activo  = variable/día/posición × posiciones    (en un día activo trabaja
                                                                    una persona por posición)
```

`personas por posición` vacío o negativo se toma como 1. Informativo: costo hora cargado = fijo mensual/persona / horas normales.

**Standby (costo).** Los días de standby de las reglas comerciales (`rules.standbyDaysPerMonth`) se costean como días en locación sin operar: `standby mensual = días de standby × variable por día activo del personal` (vianda + horas extra). Es un costo **fijo mensual** en la categoría Mano de obra. Si se marcó "No aplica standby" (`rules.standbyNotApplicable = true`), los días de standby se toman como 0: no hay costo ni ingreso de standby (§12).

**Ejemplo (operador demo, parámetros genéricos ILUSTRATIVOS):** básico 1.800.000, adicionales 400.000, SAC 8,33 %, vacaciones 4 %, cargas 24 %, ART 6 %, 176 h normales, 4 h extra/día activo con recargo 50 %, vianda 25.000, seguros 30.000, EPP 40.000, capacitación 25.000, traslado 60.000.

| Concepto | Valor |
|---|---:|
| factorCargas = 1,1233 × 1,30 | 1,46029 |
| Remunerativo cargado = 2.200.000 × 1,46029 | 3.212.638 |
| No remunerativo | 155.000 |
| **Fijo mensual por persona** | **3.367.638** |
| Valor hora = 1.800.000 / 176 | 10.227,27 |
| Valor hora extra (+50 %) | 15.340,91 |
| Horas extra cargadas = 4 × 15.340,91 × 1,46029 | 89.608,70 |
| **Variable por día activo por posición** (+ vianda) | **114.608,70** |

Con 2 personas por posición (relevo) el fijo pasa a 6.735.276 y el variable por día sigue en 114.608,70.

Persona compartida con otros servicios: esta cotización carga sólo el % explícito de su costo fijo (§4.2).

### 3.1 Horas extra por tramos (PLAN-2026-010)

Opcional: `line.overtime` es una lista de tramos `{ label, premiumPct, hours, basis, billRatePerHour }` (HE 50 %, HE 100 %, otro recargo). Los 50 % y 100 % son **valores de partida editables**, no normativa: cada convenio define los suyos.

```
costo hora del tramo  = valor hora × (1 + recargo del tramo) × factorCargas
basis 'per_active_day' (horas por día activo)          → variable por día × posiciones
basis 'per_month'      (horas promedio por mes/persona) → fijo del mes × dotación
```

Sin lista `overtime`, se usa el campo único de siempre (horas extra por día activo + un recargo) **con el mismo orden de cálculo**: mismo resultado al centavo (test `audit-cot0009.test.js`). Antes → después: ninguna cotización existente cambia (foto de 99 casos idéntica).

**Horas de cobertura de la operación vs horas cargadas del puesto (PLAN-2026-014, decisión del dueño LAB-D2; no es una fórmula de costo).** Es un control **mensual de cobertura**: con días de trabajo D y horas por día H (de la actividad), cada posición tiene que cubrir `D × H` horas en el mes. Con lo cargado se cubren `personas por posición × horas normales por mes del puesto + horas extra por día activo × D + horas extra por mes × personas por posición`. Desde la tanda A 2026-11 (A-5): (a) si el trabajo dura más que los días disponibles (D > disponibles, el mismo `monthsFactor` que prorratea los fijos, §1), las horas normales y las horas extra por mes cuentan esos meses: `cubiertas = (personas × horas normales + horas extra por mes × personas) × monthsFactor + horas extra por día × D` (el 2x1 de 45 días ya no da un aviso falso); (b) campo opcional por línea **"Horas por día que cubre este puesto"** (`labor[i].coverageHoursPerDay`, en las opciones del puesto, grupo "Horas"): un turno de 12 h en una actividad de 24 h pide `D × 12`. Vacío o 0 = las horas por día de la actividad. **Sólo lo usa este aviso** (no cambia el costo); (c) el mensaje sugiere también "o sumá posiciones (turno día / turno noche)". Si falta cubrir horas, la completitud avisa (`labor_hours`, naranja, sólo aparece en ese caso): "La operación requiere más horas de cobertura que las horas cargadas para este puesto. Revisá dotación, turnos y/o horas extra.", con el cálculo del mes, las horas que faltan y `focus` a "Personas por posición". RATEOS **no tiene un dato de jornada diaria**: el control no dice cuántas horas por día trabaja cada persona y por eso ningún texto habla de "jornada" (Test Lab lo audita: `UX-TERM-JORNADA`). RATEOS **nunca** infiere horas extra, turnos, relevos ni convenio, ni cambia el costo: lo decide la empresa. Ejemplos: 8 h × 20 días = 160 h ≤ 176 h → sin aviso; 12 h × 20 = 240 h con 1 persona de 176 h → faltan 64 h; con 2 personas por posición (352 h) o 4 h extra por día (256 h) → sin aviso; 24 h × 20 = 480 h necesita 3 personas (2 cubren 352 h). Invariante INV-31.

**Horas extra facturadas aparte** (`line.overtimeBilled = true`): siguen siendo costo y además generan ingreso `horas × precio por hora del tramo` (por día activo × posiciones, o por mes × dotación), que entra en "otros ingresos" igual que los materiales facturados aparte (§12) y por eso baja la tarifa piso. Ejemplo COT-0009: 2 h/día al 50 % facturadas a $ 30.000/h × 20 días = $ 1.200.000 de ingreso por mes; el costo no cambia.

### 3.2 Nómina total y diagrama de rotación (tanda B 2026-11, B-1, PLAN-2026-023, opcional)

**Nómina total del puesto** (`labor[i].payrollHeadcount`, "Personas en nómina (total del puesto)"; el puesto lo activa con "Cargar la nómina total" o el asistente). Si es > 0 reemplaza a posiciones × personas por posición en la dotación:

```
dotación                 = nómina                    (si posiciones > 0; con 0 posiciones = 0)
personas por posición    = nómina ÷ posiciones      (informativo: aviso de horas y de relevos)
fijo mensual de la línea = fijo mensual/persona × nómina
variable por día activo  = variable/día/posición × posiciones   (sin cambio: los que están en sitio)
```

Vacío, 0 o sin el campo = posiciones × personas por posición, **igual que siempre** (ningún número existente cambia). Sirve para 3 en sitio con 5 en nómina sin cargar 1,6667 ("5,0001 personas"). "Cargar la nómina total" copia la dotación de ese momento (mismo costo); "Cargar personas por posición" vuelve con nómina ÷ posiciones a 4 decimales.

**Asistente de diagrama de rotación** (`labor[i].rotation`, `js/engines/rotation-engine.js`, `computeRotation`). Campos libres: días en sitio, días de franco, personas en sitio a la vez (vacío = las posiciones), grupos que entran escalonados (vacío = 1), turnos por día y horas por turno (opcionales), redondeo de la nómina (`'up'` hacia arriba, default, o `'exact'`) y días del mes para contar relevos (vacío = 30). Los atajos (5x2 y 6x1 fijos; 7x7, 14x7, 14x14 y 20x10 rotativos, PLAN-2026-024) sólo llenan días en sitio, de franco y el esquema (editables). **El diagrama sólo propone: no cambia el costo.**

```
ciclo                  = días en sitio + días de franco
fracción en sitio      = días en sitio ÷ ciclo
nómina exacta          = en sitio × ciclo ÷ días en sitio
nómina                 = ⌈nómina exacta⌉ (hacia arriba)  o  nómina exacta (con decimales)
en sitio en promedio   = nómina × fracción en sitio
relevos por mes        = días del mes ÷ días en sitio × grupos     (0 si no hay franco)
días entre relevos     = días en sitio ÷ grupos
personas por relevo    = en sitio ÷ grupos
persona-días en sitio  = en sitio × días del mes                   (base para campamento)
```

Ejemplos de los especialistas: 24h C1, 14x14 con 2 en sitio → 2 × 28 ÷ 14 = **4 en nómina**, 30 ÷ 14 = 2,14 relevos por mes (uno cada 14 días). 2x1 C1, 14x7 con 3 en sitio → 3 × 21 ÷ 14 = **4,5 → 5** (3,33 en sitio en promedio), con 2 grupos 30 ÷ 14 × 2 = 4,29 relevos (uno cada 7 días).

Lo que cambia números es siempre una acción explícita de quien cotiza:
- **"Aplicar al puesto"**: posiciones = en sitio, `payrollHeadcount` = nómina propuesta (y personas por posición = nómina ÷ en sitio a 4 decimales, por si se vuelve a ese modo). 2x1 C1: de 4,5 a 5 personas → costo $ 84.542.140 → **$ 89.810.129**, sugerida $ 105.022.000 → **$ 111.566.000** (lo que calculó el especialista con 5). Con redondeo exacto queda 4,5: mismos números.
- **"Usar como días entre relevos"** (sólo fijo mensual o servicio permanente, donde existe el campo): `activity.daysPerActivation` = días entre relevos, así los viajes y costos por intervención se cuentan por relevo (intervenciones por mes = días del fijo ÷ intervalo, §2) **sin viajes con decimales**. 24h C1: 4 en nómina, intervalo 14, 1 viaje por relevo y $ 30.000 de viáticos por relevo → **$ 70.247.973** (antes, con el truco de 0,0714 viajes por intervención, $ 70.247.873; sugerida $ 86.941.000 en los dos). Cuidado: si se cargó como "por intervención" algo que es por día (campamento), hay que pasarlo a un costo por día: la UI lo dice.

**Esquema fijo o rotativo, cobertura vendida y horas por persona (PLAN-2026-024, sólo propuesta).** `rotation.pattern`: `'rotating'` (default, también para los diagramas guardados antes) o `'fixed'` (la cuadrilla trabaja cuando trabaja el servicio: 5x2, 6x1). La cobertura es `activity.activeDaysPerMonth` (días de servicio) sólo en fijo mensual o servicio permanente (`rotationCoverageOf`); en el resto los días son facturados o con llamado y la propuesta usa todo el mes, como siempre.

```
cobertura (fracción)   = mín(1, días de servicio ÷ días del mes)      (vacía = 1)
nómina exacta rotativo = máx(en sitio, en sitio × ciclo ÷ días en sitio × cobertura)
nómina fijo            = en sitio; sin relevos
días por persona       = rotativo: en sitio × días de servicio ÷ nómina   (promedio real)
                         fijo: días de servicio (o los del esquema si no hay cobertura o si faltan días)
horas por persona      = días por persona × horas por turno
por encima de normales = máx(0, horas por persona − horas normales por mes del puesto)
horas por semana       = días trabajados en la peor ventana de 21 días × horas por turno ÷ 3
                         (Ley 11.544 art. 3 b: trabajo por equipos, promedio de 3 semanas)
```

Caso A (5x2 fijo, 4 en sitio, 22 días, 8 h): nómina 4, 176 h por persona, 0 por encima (antes el atajo proponía 6). Caso B (7x7, 1 en sitio, 30 días, 12 h): nómina 2, 15 días y 180 h por persona, hasta 56 h por semana en 3 semanas seguidas. Caso C (14x7, 12 h): exacta 1,5 → 240 h, 64 por encima, 56 h por semana; hacia arriba 2 → 180 h. Fijo con más días de servicio que los que da el esquema (5x2 con 26 días) → aviso "faltan días" (horas extra, otra persona o esquema rotativo). Las horas por encima se cargan sólo con "Cargar N h como horas extra por mes" (tramo `per_month` por persona, recargo = el de referencia del puesto, 50 si falta). Cómo se pagan lo dice el convenio: RATEOS no lo infiere.

**Cómo viaja el personal** (`activity.travelPattern`, `travelDaysOf` en `rotation-engine.js`, leído por `normalizeActivity`; sólo rige en fijo mensual no permanente: si se cambia de modalidad, el número guardado vuelve a mandar): `'daily'` → días por intervención = 1; `'rotation'` → el relevo más frecuente entre los puestos con esquema rotativo completo (días en sitio ÷ grupos; sin ninguno, el número guardado); `'custom'` o sin dato → `activity.daysPerActivation` como siempre. Reemplaza a "Usar como días entre relevos": 2x1 C1 con "con cada relevo" da exactamente los mismos números que cargar a mano el intervalo 7.

**Aviso de horas con turnos** (§3.1, sólo aviso): las horas por día que tiene que cubrir cada posición son, en orden, "Horas por día que cubre este puesto" (`coverageHoursPerDay`), si no las **horas por turno del diagrama** (`rotation.hoursPerShift`), y si no las de la actividad. Las personas por posición del control son las efectivas (nómina ÷ posiciones si hay nómina total). 24h C1 con turnos de 12 h: 30 × 12 = 360 h contra 2 × 176 + 4 × 30 = 472 h → el aviso falso desaparece sin cambiar el costo. El aviso de relevos 24/7 y el de personas no enteras (A-15 b) también usan la nómina total (con nómina 4,5 sigue preguntando cuántas hay de verdad y lleva a "Personas en nómina").

**Dónde se ve:** el puesto muestra "N en sitio · M en nómina · diagrama 14x14" y el Resultado "Personal: N en sitio · M en nómina" (con el diagrama y los relevos por mes). En sitio = posiciones; en nómina = dotación.

**Fuera de alcance (siguiente paso):** un costo de "Otros costos" **por persona en sitio por día** (campamento, vianda) que tome `onSitePerDay` / persona-días del asistente (B-6; hoy el asistente muestra el dato para cargarlo como $ por día × personas); un driver propio de "Relevos" (personas, medio, km, peajes, horas de viaje) para contratos que no son fijo mensual; y horas extra por día en sitio derivadas del turno (RATEOS no tiene dato de jornada diaria).

## 4. Equipos

Archivo: `js/engines/equipment-engine.js` (`computeOwnership`, `computeOperation`, `computeEquipmentUnit`, `computeEquipmentLine`).

RATEOS separa **costo de posesión** (existe aunque el equipo no trabaje) de **costo de operación** (sólo cuando trabaja).

Posesión mensual de una unidad:

```
residual           = min(valor residual, valor de reposición)
amortización       = (reposición − residual) / (vida útil años × 12)       (0 si vida útil = 0)
seguro             = seguro anual / 12
patente            = patente anual / 12
certificaciones    = certificaciones anual / 12
inversión media    = (reposición + residual) / 2
costo de capital   = inversión media × tasa anual% / 12
otros                = otros costos anuales de tenerlo / 12             (v3: habilitaciones, GPS…)
mantenimiento fijo   = presupuesto mensual (o anual / 12)               (v4: sólo si el mantenimiento se carga como presupuesto)
posesión en efectivo   = seguro + patente + certificaciones + otros + mantenimiento fijo
posesión no efectivo   = amortización + costo de capital       (no son salidas de caja mensuales)
posesión total         = efectivo + no efectivo
```

Operación por hora de uso:

```
combustible/h  = litros/h × precio del combustible      (precio = 0 si el combustible lo provee el cliente)
operación/h    = mantenimiento/h + neumáticos/h + combustible/h
```

- **"No usa combustible"** (`equipment[].fuelNotApplicable = true`, PLAN-2026-014, decisión LAB-D5): equipo propio eléctrico, manual o estacionario. Es un dato **explícito**: litros/h = 0 trabajando y en ruta (§5.1), no se pide consumo ni precio de combustible por ese equipo y no impide el 100 % de completitud. Un consumo 0 **sin** la marca sigue siendo un dato faltante (nunca se infiere "no consume" de un 0). Viene del legajo de Recursos (y cambia la huella del snapshot sólo si está marcado: ninguna cotización existente se marca sola). Invariante INV-30.
- **Horas de uso por día de una línea** (decisión del dueño, PLAN-2026-014; reemplaza la regla anterior "sin tope"): son las horas **por unidad** de equipo, propio o externo (alquilado o tercerizado): las de la línea o, vacías, las de la actividad. **Máximo físico: 24 h por día** (`equipmentHoursPerDay`, el mismo tope de la validación y de la actividad, §2). La cantidad de equipos va en `quantity`, que multiplica las horas como siempre: **2 equipos × 20 h = 40 equipo-horas por día**, nunca 1 equipo × 40 h. Un dato mayor a 24 sigue siendo un **error** de `validateQuote` (0 a 24) para que se corrija, y el motor nunca calcula por encima del tope: 24,1 h o 30 h cuestan lo mismo que 24 h (operación, combustible por hora y tarifa por hora de un externo). "Ver cálculo" lo explica en la línea. Antes → después: una línea cargada con 30 h y $ 1.000/h de operación pasaba de $ 30.000 a **$ 24.000 por día**; con 24 h o menos nada cambia (ningún golden ni escenario anterior usaba más de 24).

**Mantenimiento y neumáticos: forma de carga (esquema 4, PLAN-2026-007)** — `maintenanceOf`, `tiresOf`. Sin forma de carga se usa "por hora" (los datos anteriores calculan igual):

| Forma de carga | Fórmula | Dónde entra |
|---|---|---|
| Mantenimiento por hora | `mantenimiento/h` cargado | Operación (por hora de uso) |
| Service cada N horas | `costo del service / horas de uso entre services` | Operación (por hora de uso) |
| Presupuesto mensual o anual | `presupuesto mensual` (o `anual / 12`) | **Posesión** (costo FIJO de tenerlo): nunca se divide por horas |
| Neumáticos por hora | `neumáticos/h` cargado | Operación (por hora de uso) |
| Juego + vida útil en horas | `costo del juego / vida útil en horas` | Operación (por hora de uso) |
| Juego + vida útil en km (equipos de ruta) | `costo del juego / vida útil en km` = $/km | Desgaste en ruta de la movilización (§5.1), no por hora |

Ejemplos: service $ 600.000 cada 250 h = **$ 2.400/h**; presupuesto $ 3.000.000/mes o $ 36.000.000/año = **$ 3.000.000/mes de posesión** y $ 0/h; juego $ 2.400.000 / 3.000 h = **$ 800/h**; juego $ 2.400.000 / 80.000 km = **$ 30/km**. Si en una forma de carga no hay horas o km (0 o vacío), el valor es 0 y se avisa.

**Avisos de sentido común** (`equipmentChecks`, no bloquean ni corrigen: la persona decide). Se comparan con el valor de reposición en la moneda de los costos (si está en otra moneda sin tipo de cambio, no se comparan montos):

| Aviso | Condición |
|---|---|
| Mantenimiento por hora absurdo | `mantenimiento/h × 100 > reposición` ("¿Seguro que el importe está expresado por hora?") |
| Mantenimiento por hora alto | `mantenimiento/h × 1.000 > reposición` |
| Presupuesto alto | `mantenimiento fijo mensual × 12 > reposición` |
| Neumáticos por hora absurdo / alto | `neumáticos/h × 100 > reposición` / `× 1.000 > reposición` |
| Neumáticos por km absurdo | `neumáticos/km × 1.000 > reposición` ("¿La vida útil está en km?") |
| Residual mayor que reposición | `residual > reposición` (la amortización queda en 0) |
| Sin vida útil | `reposición > 0` y `vida útil = 0` (la amortización queda en 0) |
| Falta el intervalo del service / la vida útil del juego | costo cargado con horas o km en 0 |

Caso real que motivó el cambio: un autoelevador con reposición $ 100.000.000 y "mantenimiento" $ 3.000.000 cargado como $/h → operación $ 3.000.000/h, $ 24.000.000 por día activo de 8 h, ~$ 360.000.000 en 15 días. RATEOS no cambia ese dato (sigue siendo $/h hasta que la persona lo edite), pero ahora lo muestra como "POR HORA de uso" y avisa que 100 horas cuestan más que el equipo.

**En una cotización** (`computeEquipmentLine`), con `horas por día activo` de la línea por unidad (si está vacío se usan las horas por día activo de la actividad), como mucho 24:

| Parte | Fórmula | Categoría EECC |
|---|---|---|
| Fijo mensual | posesión total (incluye el mantenimiento fijo si se cargó como presupuesto) × cantidad | Equipos |
| Variable no combustible / día | (mantenimiento/h + neumáticos/h) × horas/día × cantidad | Equipos |
| Combustible / día | combustible/h × horas/día × cantidad | **Combustible** |

Sólo la posesión en efectivo entra al cálculo financiero (ver §8).

**Ficha de biblioteca ($/hora, $/día, $/mes según utilización)** — `computeEquipmentUnit`:

```
utilización          = min(utilización %, 100)
horas usadas/mes     = horas disponibles/mes × utilización%
días usados/mes      = días disponibles/mes × utilización%
$/mes                = posesión total + operación/h × horas usadas
$/hora usada         = $/mes / horas usadas
$/día usado          = $/mes / días usados
posesión por hora    = posesión total / horas usadas
```

**Ejemplo (hidrogrúa demo, ILUSTRATIVO):** reposición 250.000.000, residual 50.000.000, vida útil 10 años, seguro 6.000.000/año, patente 2.400.000/año, certificaciones 1.800.000/año, tasa de capital 0 %, mantenimiento 15.000/h, neumáticos 5.000/h, 12 L/h, combustible 1.500/L.

| Concepto | Valor |
|---|---:|
| Amortización = 200.000.000 / 120 | 1.666.666,67 |
| Seguro + patente + certificaciones | 850.000 |
| **Posesión total mensual** | **2.516.666,67** |
| Operación/h = 15.000 + 5.000 + 12 × 1.500 | 38.000 |
| Ficha: 300 h y 30 días disponibles, utilización 27 % → 81 h y 8,1 días usados | |
| $/mes = 2.516.666,67 + 38.000 × 81 | 5.594.666,67 |
| $/hora usada | 69.069,96 |
| $/día usado | 690.699,59 |

En la cotización demo (10 h por día activo): variable no combustible 200.000/día (Equipos) y combustible 180.000/día (Combustible).

Un valor de reposición en otra moneda se convierte con el tipo de cambio de la cotización antes de calcular (§6.1). La regla vale para los equipos **propios** (`acquisition = 'owned'`, el valor por defecto): un alquilado o tercerizado no tiene amortización, seguro ni costo de capital (§4.1).

### 4.1 Equipos y servicios externos (alquilados y tercerizados)

Archivo: `js/engines/external-engine.js` (`computeExternalLine`, `externalFiscal`). PLAN-2026-005. Un recurso externo es una **tarifa del proveedor**: precio NETO (sin IVA) por una unidad, con un mínimo opcional.

| Unidad | Unidades por llamado |
|---|---|
| hora | horas de uso por día × días por llamado |
| día | días por llamado |
| viaje — **por tramo** (`unit: 'trip'`, "Por tramo (cada ida o cada vuelta)") | tramos por llamado (de Viajes: viajes × (ida y vuelta ? 2 : 1)) |
| viaje — **por viaje completo** (`unit: 'trip'` + `tripBasis: 'round_trip'`, ECO-01) | viajes por llamado (un viaje ida y vuelta = 1 unidad) |
| km | km de ruta por llamado ("Por km recorrido") |
| llamado (salida / intervención) | 1 |
| mes | — (fijo mensual = precio × cantidad) |
| global | — (fijo mensual = precio × cantidad / meses de contrato; sin contrato = 1 mes) |
| global, en **precio cerrado** (V-02, 2026-11) | 1 por trabajo: `neto por trabajo = precio × cantidad / trabajos de la obra` (`quote.contractJobs`; vacío o 0 = 1). El monto es por toda la obra y **no** se divide por los meses de contrato (que nacen en 12): un trabajo de dos meses (0,5 por mes) carga la mitad por mes y el total del trabajo da el monto completo. Antes se dividía por los meses y el costo quedaba de menos. Con «Cada trabajo se cuenta entero» (`activity.fullActivations`) el global también se redondea por trabajo, como un externo por llamado: con 0,5 trabajos por mes se costea entero cada mes. |

```
facturado/llamado (neto) = máx(unidades por llamado, mínimo) × precio neto × cantidad × tipo de cambio
por día activo (neto)    = facturado/llamado / días por llamado
```

**Tratamiento fiscal** (lo define la empresa: RATEOS no trae alícuotas; `vatPct` arranca sin definir):

```
parte recuperable = 1 (Sí) | 0 (No) | % parcial / 100 (Parcial) | 0 si es Parcial sin % (+ pendiente rojo) | 1 si está sin definir (+ aviso)
costo económico   = neto × (1 + cargos no recuperables% + IVA% × (1 − parte recuperable))
salida de caja    = neto × (1 + IVA% + percepciones% + cargos no recuperables%)     (se financia, §8)
crédito fiscal    = neto × (IVA% × parte recuperable + percepciones%)               (NO es costo)
```

- Al costo de la cotización entra **sólo el costo económico**. El IVA recuperable y las percepciones son caja que se adelanta: **no son costo, pero sí se financian** hasta cobrar (§8, corrección de PLAN-2026-010).
- El plazo de pago de cada externo es el de su línea (`equipment[].supplierPayDays`, PLAN-2026-011, §8); vacío = el de "Proveedores". El viejo `external.fiscal.paymentTermDays` sigue informativo (la línea ofrece [Usar X días]).
- Ganancias no se aplica como % sobre un alquiler; el IIBB del proveedor ya está en su precio (el propio se calcula sobre la facturación, §13.1).
- "No" o "Parcial" sin alícuota de IVA → la completitud lo marca en rojo (no se puede calcular el IVA que no se recupera).
- **"Parcial" sin % recuperable** (regla real documentada en PLAN-2026-014, LAB-D6): se toma **0 % recuperable** —todo el IVA es costo, como "No", criterio conservador— y la completitud lo marca en rojo ("Falta … la parte recuperable") hasta que se cargue el %.

Opcionales del proveedor:

| Incluido | Si es "No" |
|---|---|
| Combustible | según cómo se cargó el consumo (`external.fuelMode`, PLAN-2026-012): **por hora** (el de siempre) litros/h × horas por día × cantidad × precio; **por km de ruta** km físicos de la ruta por llamado × cantidad × L/100 km / 100 (o ÷ km/L) × precio. Categoría **Combustible**, aparte de la tarifa; nunca las dos formas a la vez |
| Movilización | monto por llamado × cantidad, con el mismo tratamiento fiscal (categoría **Equipos y servicios externos**) |
| Operador | informativo: el operador se carga en Personal (y se asigna al equipo para no contarlo dos veces) |

Categoría EECC: **Equipos y servicios externos** (`external`). Grupo de pago: proveedores.

**Ejemplo (caso D):** camión alquilado $ 1.000.000 neto por día, IVA 21 % recuperable, 2 días por llamado → facturado por llamado 2.000.000 neto; costo económico **1.000.000/día**; salida de caja **1.210.000/día**; crédito fiscal **210.000/día** (no es costo). Con IVA no recuperable el costo económico es 1.210.000/día.

**Combustible por km (PLAN-2026-012, opcional).** COT-0010 con el combustible del camión a nuestro cargo: 12 viajes × 200 km = **2.400 km × 35 L/100 km = 840 L × $ 1.500 = $ 1.260.000** por mes en Combustible; la tarifa ($ 7.800.000) no cambia. Es un costo por salida (con "cada salida completa" se costea con salidas enteras). Si el externo además "va por sus propios medios", la movilización no vuelve a sumar combustible en ruta (ya está en su consumo por km). Sin elegir la forma, sigue por hora: ninguna cotización existente cambia.

**Tarifa ligada a la ruta (sólo presentación).** Por km: "Neuquén → Añelo · 200 km por viaje · $ 650.000 por viaje (ida y vuelta) · equivalente $ 3.250/km". Por tramo: la unidad es **cada ida o vuelta** y se muestra cuántos tramos tiene un viaje y su equivalente por viaje y por km. Por viaje completo: viajes completos del mes, la tarifa por viaje y su equivalente por km. Nunca se fuerza el $/km.

**Tramo, viaje completo, salida y km (ECO-01, AUD-T1 H-01).** Cuatro magnitudes distintas, cada una con su nombre en la unidad del proveedor:

| Unidad del proveedor | Qué cuenta | Ejemplo E3 de la regresión ECO-01 (18 salidas × 2 viajes de 320 km ida y vuelta) |
|---|---|---|
| Por tramo (cada ida o cada vuelta) | cada ida **o** cada vuelta: un viaje ida y vuelta son 2 tramos | 72 tramos × precio |
| Por viaje completo (ida y vuelta) | cada viaje ida y vuelta | 36 viajes × precio |
| Por salida (llamado / intervención) | cada salida, tenga los viajes que tenga | 18 salidas × precio |
| Por km recorrido | km físicos de la ruta | 11.520 km × precio |

- **"Por tramo" conserva su significado**: es la unidad `trip` de siempre (antes se llamaba "Por viaje (cada ida o vuelta)"; sólo cambió el rótulo). Nada guardado se reinterpreta: una línea `trip` sin `tripBasis` sigue contando tramos y da los mismos números.
- **"Por viaje completo"** es la misma unidad `trip` con `external.tripBasis = 'round_trip'` (dato opcional; sin él es por tramo). El motor cuenta los viajes de la ruta (`fullTripsPerActivation` = viajes por llamado), no los tramos; el mínimo, la cantidad, el IVA y la financiación se aplican igual. Con la ruta "sólo ida" un viaje completo es un viaje de ida.
- Con los datos de E3: 928.000 por viaje completo = 2.900 $/km = 464.000 por tramo → costo del mes **$ 41.281.757,11** y sugerida **$ 1.377.000** (los tres dan lo mismo, test `tests/engines/eco-01.test.js`). Cargado "Por salida" da 18 × 928.000 (costo $ 21.875.213,61, sugerida $ 730.000); cargado "Por tramo" da 72 × 928.000 (costo $ 80.094.844,11, sugerida $ 2.671.000). **Las fórmulas de "Por salida" y "Por tramo" no cambian**: lo que cambia es que ahora existe la unidad correcta y que la combinación ambigua se avisa.
- **"Por salida" con varios viajes por salida** (ruta con más de 1 viaje por llamado): pendiente **crítico** y resultado **no confiable** hasta elegir la unidad o confirmarla (`external_unit_trips`, §19), nombrando salidas por mes, viajes por salida, viajes del mes y el equivalente por viaje. "Sí, cobra por salida" guarda en la línea **el supuesto confirmado** (`line.externalUnitConfirmed = { unit: 'activation', price, tripsPerActivation, distanceKm, roundTrip }`, `externalUnitAssumption`) y el crítico se va sin cambiar el costo. La confirmación **sólo vale mientras ese supuesto siga igual**: si cambian la tarifa, los viajes por salida (también los que se derivan de la unidad "viaje"), la distancia o ida y vuelta, vuelve el crítico diciendo qué cambió; cambiar la unidad la borra. Con 1 viaje por salida (el on-call de siempre) no hay ambigüedad y no se avisa.
- **Aviso común en vez de crítico** (decisión del dueño, tanda B 2026-11, H-04): si lo habitual es que el proveedor vaya **una sola vez** por salida y los viajes sean de otros, el pendiente baja a **amarillo** (`warning`, severidad `review`): ni crítico ni "no confiable", y el mensaje dice por qué. Pasa cuando (a) la línea tiene la **movilización incluida** (`external.mobilizationIncluded = true`) o (b) los viajes de la ruta los hacen **vehículos propios** (algún vehículo de la logística auxiliar con cantidad > 0, o un equipo propio que va por sus medios) y el externo **no** va por sus propios medios. Si alguna línea "por salida" con varios viajes no cumple (a) ni (b), el pendiente sigue crítico y no confiable como siempre (el riesgo de ECO-01: un proveedor que cobra cada viaje cargado como una vez por salida). La confirmación funciona igual en los dos casos. Ninguna cifra cambia.

### 4.2 Recursos compartidos: % de los costos fijos (PLAN-2026-012, opcional)

Archivos: `js/domain/assignment.js` (`fixedCostShareOf`), `labor-engine.computeLaborLine`, `equipment-engine.computeEquipmentLine`. Concepto aprobado en PLAN-2026-006 §3.1. La asignación es un dato de **la línea de la cotización** (nunca del recurso maestro):

| Recurso | Opciones | % de costos fijos que carga la cotización |
|---|---|---|
| Personal | Dedicada a este servicio · Contratada para este servicio | 100 % |
| Personal | Compartida | el % que carga la persona (0 < % ≤ 100) |
| Equipo propio | Reservado para este servicio | 100 % |
| Equipo propio | Compartido | el % que carga la persona |
| Alquilado / tercerizado | — | no aplica (se paga por uso) |

```
personal:      fijo = (costo fijo por persona × % asignado + horas extra por mes) × dotación
               (costo fijo por persona = sueldo y cargas + seguros, EPP, capacitación y traslado)
equipo propio: fijo = posesión mensual × cantidad × % asignado
               (amortización, seguro, patente, certificaciones, otros, mantenimiento fijo y costo de capital)
variables:     sin cambios (horas extra por día, viandas, combustible, mantenimiento y neumáticos por uso, km)
estructura por empleado: dotación equivalente = Σ personas × % asignado
```

- Nunca se infiere del uso ("trabaja 15 días" no es "50 % del fijo"). Sin dato, dedicada, reservada o contratada = **100 %**: ninguna cotización existente cambia.
- Compartida sin % (o ≤ 0, no numérico) → 100 % (nunca se esconde costo) y la validación lo pide en rojo; más de 100 → 100.
- Se avisa el resto no cubierto: "El 75 % restante ($ 2.460.027 por mes) lo tiene que cubrir otro servicio o contrato".
- "Actualizar desde Recursos" conserva la asignación (`KEEP_ON_UPDATE`).
- "Usado en" (Recursos, `js/domain/resource-usage.js`): por recurso, cada cotización con su estado y su % (personas o unidades × %); **adjudicadas = compromiso**, borrador / enviada = potencial, perdidas y archivadas no cuentan; aviso si lo adjudicado supera el 100 % (no bloquea).

**Ejemplos:** coordinador $ 3.280.036 compartido al **25 % → $ 820.009**; equipo con posesión $ 5.000.000 compartido al **30 % → $ 1.500.000**; en ambos las variables son las mismas que al 100 %.

## 5. Logística

Archivo: `js/engines/logistics-engine.js` (`computeLogistics`). Desde PLAN-2026-005 esta sección es la **logística auxiliar** (vehículos de apoyo y de personal, peajes y viáticos). Cómo llega cada equipo al lugar del servicio es la movilización del recurso principal (§5.1). El indicador "Movilización y viajes" (y su incidencia) suma ambas.

```
km de ruta por viaje        = distancia × (ida y vuelta ? 2 : 1)
km de ruta por activación   = km por viaje × viajes por activación
por vehículo:
  km por activación         = km de ruta por activación × cantidad de vehículos
  litros                    = km × consumo (L/100 km) / 100
  combustible               = litros × precio del combustible       (0 si lo provee el cliente)
  desgaste                  = km × costo por km (no combustible)
costo por activación        = Σ combustible + Σ desgaste + peajes + alojamiento/viáticos
activaciones/mes            = días activos / días por activación
costo mensual               = costo por activación × activaciones/mes
costo por día activo        = costo por activación / días por activación
km mensuales                = km de vehículos por activación × activaciones/mes
incidencia logística %      = costo logístico mensual / costo total × 100
```

- Viajes por activación vacío → 1. Ida y vuelta es el valor por defecto. Con la unidad comercial "viaje" los viajes por activación **se derivan** (§5.2).
- "Sin traslados" (`notApplicable`) → todo en 0.
- La logística es 100 % **variable por día activo** (no tiene parte fija).
- En la EECC, el **combustible de traslados** se informa en **Combustible**; desgaste, peajes y viáticos en **Logística**. El indicador "Costo logístico mensual" y su incidencia incluyen ambos.

**Ejemplo demo (ILUSTRATIVO):** Neuquén Capital → Añelo 110 km, ida y vuelta, 1 viaje por activación, combustible 1.500/L. Desde v3 la demo carga la hidrogrúa y la pickup como **movilización por sus propios medios** de cada equipo (§5.1) en lugar de vehículos sueltos; los números son los mismos.

| Equipo / vehículo | km | Litros | Combustible | Desgaste |
|---|---:|---:|---:|---:|
| Hidrogrúa (35 L/100 km, 150 $/km) | 220 | 77,0 | 115.500 | 33.000 |
| Vehículo de apoyo (12 L/100 km, 80 $/km) | 220 | 26,4 | 39.600 | 17.600 |
| **Por activación** | 440 | 103,4 | 155.100 | 50.600 |

Costo por activación 205.700; con 2 días por activación → 102.850 por día activo; con 4 activaciones → **822.800 por mes**.

### 5.1 Movilización del recurso principal

Archivo: `js/engines/mobilization-engine.js` (`computeMobilization`). Por cada línea de equipo, "¿cómo llega al lugar del servicio?":

```
por sus propios medios (self):
  km por llamado     = km de ruta por llamado × cantidad
  litros             = km × consumo en ruta (L/100 km) / 100
  combustible        = litros × precio       (0 si lo provee el cliente; un externo sólo si su tarifa NO incluye combustible:
                                              sin definir no se suma y se avisa, igual que el combustible trabajando)
  desgaste           = km × (mantenimiento y neumáticos por km + neumáticos por km si se cargaron como juego / vida útil en km)
                                                                     (SIN combustible ni amortización)
  conductor          = su operador (ya en Personal) → no se suma mano de obra; otra persona → debe estar en Personal
lo transporta otro equipo (transported) → 0 (el costo está en la línea del carretón / batea / camión)
  … y "va enganchado y rueda" (towed = true; remolque, carretón o batea arrastrada; tanda A 2026-11):
  km por llamado     = km de ruta por llamado × cantidad
  desgaste           = km × (mantenimiento por km + neumáticos por km si se cargaron como juego / vida útil en km)
  combustible y conductor = 0 (los pone el equipo que lo arrastra)
  (sin marcar o false = "va cargado arriba": 0, como siempre)
con un vehículo de apoyo (support)      → 0 (el costo está en ese vehículo de la logística auxiliar)
no requiere (none) / sin definir        → 0
externo con movilización incluida       → 0
por día activo = por llamado / días por llamado
```

- Combustible en ruta → categoría **Combustible**; desgaste por km → **Logística**.
- Un equipo propio marcado **"No usa combustible"** (§4) tampoco consume al trasladarse: litros = 0, sigue el desgaste por km y no se pide el consumo en ruta (PLAN-2026-014).
- La amortización ya está en el costo de tenerlo (§4): nunca se suma por km.
- Avisos: falta el consumo en ruta, falta el equipo que lo transporta, dos equipos que se transportan entre sí, falta el vehículo de apoyo. "¿Quién maneja?" es opcional y no genera aviso ni pendiente (V-22, 2026-11): ningún cálculo usa el conductor elegido, sólo cambia la nota de "Ver cálculo".
- **Remolque arrastrado (tanda A 2026-11, A-3, opcional).** `equipment[i].mobilization.towed` (casilla "Va enganchado y rueda", junto a "¿Qué equipo lo transporta?"). Default sin marcar = va cargado arriba (0, como siempre): ninguna cotización existente cambia. Con la casilla, el remolque suma su desgaste por los km que rueda; su combustible y su conductor siguen en el equipo que lo arrastra. Los km del remolque se suman a los "km de equipos en ruta" del Ver cálculo. La completitud (`mobility`, §19) avisa si un equipo "lo transporta otro" tiene **neumáticos por km** cargados y no está marcado (nunca se marca solo).

**Ejemplo (golden `movilizacion-remolque-arrastrado`):** tractor 6x4 por sus medios + carretón cama baja enganchado, 640 km ida + 640 vuelta = 1.280 km; neumáticos del carretón $ 8.400.000 cada 120.000 km = 70 $/km → el carretón suma 1.280 × 70 = **89.600 por trabajo** de desgaste, sin litros ni conductor. El tractor sigue igual: 576 L × 1.500 = 864.000 + 1.280 × (220 + 95) = 403.200.

**Ejemplo (caso B):** Vactor por sus propios medios, base → locación 80 km ida y 80 vuelta, 40 L/100 km, desgaste 300 $/km, combustible 1.500/L, sin pickup → 160 km, 64 L, combustible 96.000 + desgaste 48.000 = **144.000 por llamado**; maneja su operador: **no** se agrega mano de obra.

**Ejemplo (caso C):** retroexcavadora "lo transporta otro equipo" = carretón tercerizado por viaje (1.200.000 neto, ida y vuelta = 2 viajes) → la retro suma 0 de movilización; el carretón suma 2.400.000 neto por llamado. Nada se duplica.

### 5.2 Viajes físicos y km de la ruta (PLAN-2026-012)

Archivo: `js/engines/transport-engine.js` (`routeTrips`, `transportSummary`, `traceTransport`). **Unidad de venta ≠ días de trabajo ≠ viajes físicos ≠ km**; cada dato alimenta sólo lo suyo:

```
viajes facturables            = cantidad a facturar por mes (unidad "viaje")
días de trabajo               = viajes facturables ÷ viajes por día        (§12.1, con el mínimo por llamado si rige)
intervenciones (salidas)      = días de trabajo ÷ días por intervención
viajes físicos por intervención:
  unidad "viaje"              = viajes por día × días por intervención     (se DERIVA)
  m³, t, litro, barril o kg con "Capacidad por viaje" (opcional, 2026-11)
                              = ⌈cantidad por día × días por intervención ÷ capacidad⌉  (un viaje a medio cargar es un viaje)
  otras unidades              = "Viajes por llamado" de Movilización y viajes (como siempre)
viajes físicos por mes        = intervenciones × viajes físicos por intervención
km por viaje                  = distancia de ida × (ida y vuelta ? 2 : 1)
km de ruta por mes            = viajes físicos por mes × km por viaje
```

- Proveedor por km → km de ruta; por tramo → tramos (cada ida o vuelta); por viaje completo (ECO-01) → viajes; por día → días; por hora → horas; por mes → fijo; por llamado → intervenciones. Nunca se asume intervención = viaje, viaje = tramo ni día = viaje.
- Sin mínimo por llamado, los viajes físicos de la unidad "viaje" son los facturables: **1, 2 o 3 viajes por día recorren los mismos km** y el proveedor por km cuesta lo mismo (golden). Con mínimo por llamado se costean los viajes que se hacen (el mínimo factura de más).
- **Corrección (bug demostrado, antes → después):** antes la ruta usaba "Viajes por llamado" (1 por defecto) aunque se vendieran 2 viajes por día. COT-0011 con ese dato en 1: 12 viajes facturados pero 6 físicos costeados → proveedor $ 3.900.000, costo $ 8.320.447, sugerida $ 816.000 (−35 %). Ahora: 12 viajes, 2.400 km, $ 7.800.000, costo $ 12.864.478, sugerida $ 1.262.000. Sólo cambian las cotizaciones $/viaje cuyo "Viajes por llamado" no coincidía con viajes por día × días por intervención; el dato guardado no se toca y se muestra un aviso informativo ([Entendido] lo iguala).
- Limitación: con la unidad "viaje" la cantidad de viajes es una sola para todo lo que circula por la ruta (proveedor por km, equipos por sus medios y vehículos de apoyo). Con "cada salida completa" activado, una salida incompleta se costea con todos sus viajes (criterio conservador de §2.1).
- Resumen visible en "Cómo se cobra", "Movilización y viajes" y el Resultado: viajes facturables, viajes físicos costeados, días de trabajo, km por viaje y **km de ruta por mes**, con "Ver cálculo" (`traceTransport`). La distancia / actividad del proveedor se muestra aparte de la movilización propia.
- **Cobro por km: km FACTURABLES ≠ km DE RUTA** (PLAN-2026-014, decisión del dueño LAB-D4). Los km facturables son lo que se cobra (cantidad del mes); los km de ruta, lo que se recorre y se costea (combustible, desgaste, proveedor por km): `transportSummary` expone `billableKmPerMonth` y `billableToRouteKm` (km facturables por km de ruta). **Nunca** se deriva uno del otro ni se pisa lo cargado. "Ver cálculo" muestra los dos, la relación y la diferencia; si se facturan **más** km que los de la ruta, la completitud avisa (`route_consistency`, §19: los costos por km quedarían cortos) y "Ver cálculo" lo explica; si la ruta recorre más (vueltas vacías), se costean todos los km de la ruta.

**Ejemplo (COT-0010 / COT-0011):** 12 viajes facturables, Neuquén → Añelo 100 km (200 km por viaje). COT-0010 a 1 viaje por día: 12 días, 12 intervenciones de 1 viaje. COT-0011 a 2 por día: 6 días, 6 intervenciones de 2 viajes. En ambos 12 viajes físicos × 200 km = **2.400 km × $ 3.250 = $ 7.800.000**.

## 6. Materiales y otros costos

Archivo: `js/engines/materials-engine.js` (`computeMaterialLine`, `computeMaterials`, `computeOtherCostLine`).

Materiales:

```
costo bruto          = cantidad × costo unitario × (1 + merma%) × (1 + logística%)
costo para nosotros  = 0              si lo provee el cliente
                     = costo bruto    si lo proveemos nosotros, un tercero contratado o no está definido
precio de reventa    = costo para nosotros × (1 + markup de reventa%)       (informativo, no suma ingresos)
```

Base de cálculo:

| Base | Resultado |
|---|---|
| `per_month` (por mes, valor por defecto) | fijo mensual |
| `per_active_day` | variable por día activo |
| `per_activation` | variable por día = costo / días por activación |
| `per_output` (**por unidad producida**, PLAN-2026-021, ampliada en PLAN-2026-022; sólo en cotizaciones) | costo por unidad = costo × % de las unidades que lo usan (`usagePct`, vacío = 100 %, 0–100); variable por día = costo por unidad × unidades producidas por día |

- Una sola base para "por unidad": al integrar la tanda B con `main` se unificaron `per_output` (PLAN-2026-021, publicada) y `per_billable_unit` ("por unidad facturada", nunca publicada). Queda `per_output`, rotulada "Por unidad producida"; `per_billable_unit` se acepta como alias al leer una línea (`normalizeBasisId`, `materials-engine.js`). Vale también en Otros costos (`otherCosts[].behavior = 'per_output'`, con `usagePct`).
- Unidades producidas por día (`per_output`): las de la línea (`outputPerActiveDay`) o, si no hay, las de la cotización (`autoOutputPerActiveDay`, `cost-engine.js`): cantidad (m³, m², válvula, viaje…) → cantidad por día de trabajo; hora → horas por día; día → 1; llamado / trabajo / hito → hitos por trabajo ÷ días por trabajo; mes → 0. Si la línea tiene una unidad producida propia (`outputUnit`) distinta de la de cobro (m² cobrando por viaje), no se usa la de la cotización. Sin dato, la línea suma $ 0 y la completitud marca "Producción por día" como pendiente (`materials_output`). Ejemplo: pintura 0,25 L/m² × 8.000 $/L = 2.000 $/m²; 120 m²/día → **240.000 por día activo**.
- Son las unidades que se **trabajan**, sin el relleno del mínimo por llamado (un consumible se gasta en la válvula que se atiende, no en la que se factura de mínimo). Como el costo queda variable por día, sigue a la actividad en el break-even, la matriz y los escenarios igual que cualquier variable: el costo del mes es monto × % × unidades producidas del mes. No hay costo discreto por salida (no cambia con "cada salida se cuenta completa"). Facturar aparte (`billedSeparately`, A-8) y la reventa funcionan igual que con las demás bases: se factura costo × (1 + recargo) de esas unidades.
- Antes → después de la unificación: por cantidad y por hora, `per_output` da lo mismo que antes (sin `usagePct` = 100 %). Por día, llamado, trabajo o hito, una línea `per_output` sin producción propia sumaba $ 0 con el pendiente "Producción por día"; ahora toma 1 por día o hitos ÷ días por trabajo. Por mes, sigue en $ 0 con el pendiente.
- Viáticos (PLAN-2026-021): la calculadora de "Movilización y viajes" llena `logistics.lodgingPerActivation` = personas × noches × alojamiento por noche + personas × días × comidas por día. No es una fórmula del motor (el motor usa el monto por salida, como siempre).


- Ejemplo (válvulas C1 de los especialistas, consumibles $ 18.000 por válvula, 120 válvulas por mes): cargado "por día" con 8 × 18.000 = 144.000 por día, al pasar a 6 válvulas por día el material queda en 144.000 × 20 días = 2,88 M = **24.000 por válvula** (+33 %) y la sugerida sube a 311.000. Cargado "Por unidad producida" (1 × 18.000 por válvula) da **18.000 por válvula** con 8, 6 o 10 por día (2,16 M por mes) y la sugerida es 282.000 / 301.000 / 270.000. Con 8 por día da exactamente lo mismo que la carga por día. Con "% de las válvulas que lo usan" = 30 %: 5.400 por válvula, 648.000 por mes.
- Aviso informativo `materials_per_unit_hint` (§19): cobrando por cantidad, un material "por día" cuya cantidad es igual a las unidades por día pregunta si es por unidad. Nunca se convierte solo.
- Material sin responsable: se costea igual (criterio conservador) y el Cost Completeness Score lo marca en rojo.
- "El servicio no usa materiales" (`materialsNotApplicable`) → se ignoran las líneas.
- Ejemplo: electrodos 10 kg × 18.000 × 1,10 (merma) × 1,05 (logística) = **207.900 por día activo**; con markup de reventa 20 % el precio de reventa informativo sería 249.480.

**Otros costos** (terceros, subcontratos, montos manuales):

| Comportamiento | Resultado |
|---|---|
| `fixed_monthly` | fijo mensual = monto |
| `per_active_day` | variable por día = monto |
| `per_activation` | variable por día = monto / días por activación |
| `per_output` (por unidad producida, B-2 / PLAN-2026-022) | variable por día = monto × % de las unidades que lo usan × unidades producidas por día de la cotización (abono mensual: 0, no se ofrece) — igual que en materiales |

La categoría debe ser una de `labor`, `equipment`, `external`, `fuel`, `materials`, `logistics`, `structure` (`DIRECT_CATEGORY_IDS`; si no, se usa `materials`). El grupo de pago sale de `CATEGORY_PAY_GROUP` (`js/domain/catalogs.js`). `external` ("Equipos y servicios externos", por ejemplo un subcontrato) es un costo **directo** del grupo de pago **Proveedores** (regla real documentada en PLAN-2026-014, LAB-D6).

### 6.1 Moneda y tipo de cambio

Archivo: `js/engines/currency-engine.js` (`conversionFactor`). La cotización calcula en **su** moneda (`quote.currency`, la de la empresa al crearla).

```
valor en moneda de la cotización = valor × tipo de cambio de la cotización      (1 si es la misma moneda o no tiene)
sin tipo de cambio → factor = 0: el valor NO se suma y la validación lo marca en rojo
```

- Se convierten: valor de reposición y residual de un equipo propio (su `base.currency`), la tarifa y la movilización de un externo, el costo unitario de un material.
- Sólo falta el tipo de cambio si el valor nos cuesta algo: un material que provee el cliente, una cantidad 0 o un precio 0 no lo piden.
- Sueldos y costos de tener/usar un equipo propio están siempre en la moneda de la empresa.
- El tipo de cambio lo carga la empresa en cada cotización (con su mes): RATEOS nunca lo consulta ni lo inventa.

### 6.2 Base económica de la oferta

Archivo: `js/engines/economic-base-engine.js` (`summarizeEconomicBase`). Para cada valor que pesa en el costo (personal con sueldo, equipos propios —valor y costos—, externos, combustible que pagamos, materiales que pagamos y tipos de cambio usados) se toma su período base.

```
base general     = mes de quote.offerDate
por rubro        = base más vieja y más nueva
bases distintas  = (más nueva − más vieja) > BASE_SPREAD_MONTHS (3)  → "Esta cotización usa valores con diferentes fechas base."
base vieja       = (mes de la oferta − base) > BASE_STALE_MONTHS (6)
sin base         = "Base no definida" (nunca se inventa una fecha)
```

Son advertencias: no cambian el cálculo. Se compara contra la fecha de la OFERTA, nunca contra "hoy" (el motor es determinístico).

**Usar el mes de la oferta (PLAN-2026-010).** En "Tipo de servicio → Base económica de la oferta" se listan uno por uno los valores sin base y los de base vieja. Para los que no tienen base, la persona puede asignarles el mes de la oferta (`assignOfferBase`, `js/domain/economic-base.js`) **después de confirmar la lista**: nunca se hace solo, nunca pisa una base ya definida (cada recurso puede tener la suya) y queda marcado con la fuente "Mes de la oferta (asignado en la cotización)". No cambia ningún monto.

**Ejemplo (caso F):** oferta de oct-26 con un material de base ene-26 → 9 meses antes → "Un valor tiene una base de más de 6 meses antes de la oferta: Filtros (ene-26)" y, si el resto es de sep/oct-26, "Esta cotización usa valores con diferentes fechas base (de ene-26 a oct-26)."

## 7. Estructura (costos indirectos)

Archivo: `js/engines/cost-engine.js` (dentro de `buildCostModel`).

**Base directa** = todas las líneas de costo directo **excepto** las cargadas con categoría Estructura (personal, standby, equipos, combustible, logística, materiales y otros costos). **Base de mano de obra** = líneas de categoría Mano de obra (incluye standby y otros costos de categoría personal).

| Método (`indirect.method`) | Fijo mensual | Variable por día activo |
|---|---|---|
| `percent_direct` — % sobre costo directo | directos fijos × % | directos variables × % |
| `percent_labor` — % sobre mano de obra | mano de obra fija × % | mano de obra variable × % |
| `per_employee` — monto por empleado | monto × dotación equivalente (personas × % asignado si se comparte, §4.2; sin compartir = la dotación de siempre) | 0 |
| `per_contract` — monto por contrato | monto | 0 |
| `per_hour` — monto por hora operativa | 0 | monto × horas por día activo |
| `manual` — monto mensual manual | monto | 0 |

La estructura es salida de caja (grupo de pago "Estructura y alquileres") y por lo tanto se financia.

**Impuestos ≠ estructura (PLAN-2026-012, sólo presentación).** Ingresos Brutos, el impuesto al cheque y sellos son **impuestos sobre lo que facturás** (§13.1), no gastos de estructura. No hay una capa nueva: el paso Estructura lo aclara y avisa si un rubro desglosado parece uno de esos impuestos (por su nombre), sobre todo si además hay impuestos sobre la facturación cargados (se contarían dos veces). RATEOS no inventa alícuotas.

Ejemplo demo: `percent_direct` 12 % sobre directos fijos 7.259.304,67 y directos variables 658.458,70/día → estructura **871.116,56 fijo + 79.015,04 por día activo**.

**Estructura desglosada por rubro (PLAN-2026-010, opcional).** Con `indirect.mode = 'detailed'`, `indirect.items` es una lista de rubros `{ label, method, pct, amount }` (administración % sobre directo, HSE por empleado, seguros generales por contrato…), cada uno con uno de los métodos de la tabla:

```
estructura fija     = Σ fijo de cada rubro
estructura variable = Σ variable por día de cada rubro
```

Un solo rubro igual al modo simple da exactamente el mismo costo (test). Sin `mode` o con `mode = 'simple'` se usa el método único de siempre: ninguna cotización existente cambia. La empresa puede guardar su desglose como política (`settings.indirectPolicy`) y reutilizarlo en otras cotizaciones; las cotizaciones hechas no cambian.

## 8. Financiero y capital de trabajo

Archivo: `js/engines/finance-engine.js` (`financingDays`, `simpleFinancialCost`, `computeFinance`).

Cada costo en efectivo se paga X días después de incurrido; el servicio se factura Z días (promedio) después de prestado y el cliente paga Y días después de facturado. Para cada grupo de pago `g` (salarios, combustible, proveedores, materiales, estructura):

```
días financiados_g   = max(0, Z + Y − X_g)
                       Z = días promedio hasta facturar   (finance.invoiceLagDays)
                       Y = plazo de cobro del cliente     (finance.paymentTermDays)
                       X_g = días de pago del grupo       (finance.payDays[g])

capital de trabajo   = Σ costo en efectivo_g × días financiados_g / 30
costo financiero     = Σ costo en efectivo_g × tasa mensual% × días financiados_g / 30
impacto en margen    = costo financiero / facturación total × 100        (puntos de margen)
```

- **Interés simple**, mes financiero de 30 días (`DAYS_PER_MONTH_FINANCE`).
- **No se financian**: la amortización ni el costo de capital de equipos (no son salidas de caja) ni la **contingencia** (es una reserva, no un pago).
- **Externos: se financia la salida de caja** (neto + IVA + percepciones + cargos no recuperables, §4.1), no el costo económico. Corrección de PLAN-2026-010 (bug P0 de la auditoría COT-0009): antes se financiaba el costo económico, así que el IVA recuperable y las percepciones que se le pagan al proveedor no tenían costo financiero. **Sin tratamiento fiscal definido, caja = costo y nada cambia** (COT-0009 y la foto de 99 casos, idénticas). Antes → después, pickup tercerizada $ 2.800.000/mes en COT-0009 (proveedores a 15 + 60 − 30 = 45 días al 3 % → $ 0,045 por peso):

| Tratamiento fiscal de la pickup | Costo financiero adicional antes | Después |
|---|---:|---:|
| Sin definir (como en el PDF) | 0 | 0 |
| IVA 21 % recuperable | 0 | 26.460 (588.000 × 0,045) |
| IVA 21 % no recuperable | 29.694 | 29.694 (sin cambio: ya era costo) |
| IVA 21 % parcial 50 % | 14.847 | 28.077 |
| IVA 21 % recuperable + percepciones 3 % | 0 | 30.240 (672.000 × 0,045) |

  (El no recuperable y el parcial incluyen la estructura del 10 % sobre el IVA no recuperable, que se paga a 20 días: 55 días.) Tests: `tests/engines/external-finance.test.js`.
- **Plazo de pago por proveedor (PLAN-2026-011):** un equipo o servicio externo con `supplierPayDays` cargado ("¿A cuántos días pagás a este proveedor?") se financia aparte: `días financiados = días hasta facturar + plazo de cobro − plazo de ese proveedor` (nunca negativo), para su tarifa y la movilización que cobra aparte. Vacío → los días de "Proveedores" (como siempre: las cotizaciones existentes dan igual). El costo económico del externo **no cambia**; sólo el capital de trabajo y el costo financiero. Ejemplo COT-0009 (cobro a 15 + 60 días): pickup 2.800.000/mes con plazo propio 15 días → 60 días financiados en lugar de 45 → **+42.000** de costo financiero (2.800.000 × 3 % × 15/30) y +1.400.000 de capital de trabajo. "Ver cálculo" muestra por proveedor: salida de caja, plazo, días financiados, capital de trabajo y costo financiero asociado. La "Condición de pago" de Recursos o un plazo cargado antes como dato informativo no se usan solos: la cotización ofrece [Usar X días].
- **Plazo de cobro sin cargar**: el costo financiero es parcial (sólo los días hasta facturar) y así se dice en la interfaz y en "Ver cálculo"; nunca "no se calcula".
- Se calcula por separado para la parte fija y la parte variable por día, así que el costo financiero también escala con `D`.
- Plazo de cobro vacío: se calcula con 0 días, y el Cost Completeness Score lo marca en rojo ("Plazo de pago sin definir").
- Una cotización nueva en blanco toma el plazo por defecto de la configuración (`settings.defaultPaymentTermDays`) **sólo si la configuración es propia** (`settings.illustrative !== true`). Con la configuración ILUSTRATIVA de la demo el plazo queda en `null` (sin definir) para que el usuario lo cargue.

**Ejemplo demo (ILUSTRATIVO):** facturación a 15 días, cobro a 90 días, tasa 3 % mensual.

| Grupo | Días de pago | Días financiados |
|---|---:|---:|
| Salarios y cargas | 20 | 15 + 90 − 20 = 85 |
| Combustible | 0 | 105 |
| Proveedores | 30 | 75 |
| Materiales | 30 | 75 |
| Estructura y alquileres | 20 | 85 |

Ejemplo de un grupo: salarios fijos 3.367.638 × 3 % × 85/30 = 286.249. Total del caso demo con 8 días: costo financiero ≈ **995.025/mes**, capital de trabajo ≈ 33.167.510, impacto ≈ 5,68 puntos de margen.

## 9. Contingencia

Archivo: `js/engines/cost-engine.js` (`contingencyPctOf`).

```
contingencia %  = contingencia general % + Σ % de los ítems de riesgo habilitados
contingencia    = contingencia % × (directos + estructura + financiero)      (fijo y variable por separado)
```

Ítems de riesgo (`RISK_ITEMS`): variación de actividad, improductivos, clima, retrabajos, rotura de equipos, variación de precios, inflación, logística, penalidades, garantía, accidentes, incertidumbre del alcance. Ejemplo demo: 2 + 1 + 1 + 1 = **5 %**.

En una cotización nueva en blanco, la contingencia general toma `settings.defaultContingencyPct` sólo si la configuración es propia; con la configuración ILUSTRATIVA de la demo empieza en **0 %** y el Cost Completeness Score la marca en naranja hasta que se defina.

## 10. Costo total y estructura de costos (EECC)

Archivo: `js/engines/cost-engine.js` (`costAtActivity`, `costStructure`, `traceTotalCost`).

```
monto_c      = fijo_c × factorMeses(D) + variable_c × D          para cada categoría c
costo total  = Σ monto_c
costo/día    = costo total / D                                    (null si D = 0)
incidencia_c = monto_c / costo total × 100
```

Mapeo de categorías:

| Categoría | Incluye |
|---|---|
| Mano de obra | personal (fijo y variable), standby, otros costos "personal" |
| Equipos propios | posesión, mantenimiento y neumáticos, otros costos "equipos" |
| Equipos y servicios externos (v3) | costo económico de alquilados y tercerizados (§4.1) y su movilización si no está incluida |
| Combustible | combustible operativo de equipos + **combustible de traslados** + combustible en ruta de la movilización (§5.1) + combustible no incluido de un alquilado, otros costos "combustible" |
| Materiales | materiales, otros costos "materiales" |
| Logística | desgaste por km (logística auxiliar y movilización), peajes, alojamiento/viáticos, otros costos "logística" |
| Estructura | absorción de estructura + otros costos "estructura" |
| Financiero | costo financiero (§8) |
| Contingencia | contingencia (§9) |
| Inflación esperada (precio fijo) (0.13.0) | (f − 1) × todo lo anterior, sólo con precio fijo y el % cargado (§33); sin eso el renglón no aparece |

**Fijo del mes y variable por día (PLAN-2026-010).** Cada fila de la EECC trae además `fixedMonthly` (fijo_c × factorMeses(D)) y `variablePerActiveDay` (variable_c). La interfaz muestra "Fijo del mes" y "Variable por día de trabajo" en columnas separadas: el viejo "$/día activo" (monto ÷ D) mezclaba los fijos y no era un costo por día; queda sólo como "equivalente por día al nivel estimado". Ningún número cambia: es otra forma de mostrar el mismo monto.

**Incidencia mostrada = 100 %.** `displayPct` se redondea a 2 decimales con el **método del mayor resto** (`roundPercentagesToTotal` en `js/core/money.js`): se reparten centésimas enteras proporcionalmente, se asignan los pisos y las centésimas faltantes van a las categorías con mayor resto (desempate por orden). Así la suma mostrada es exactamente 100,00 %. Ejemplo: tres categorías iguales → 33,34 % + 33,33 % + 33,33 %. Si el costo total es 0, todas las incidencias son 0 % y el total es 0 %.

EECC del caso demo con 8 días (ILUSTRATIVO):

| Categoría | Monto | Incidencia |
|---|---:|---:|
| Mano de obra | 4.284.508 | 27,16 % |
| Equipos propios | 5.335.667 | 33,82 % |
| Equipos y servicios externos | 0 | 0,00 % |
| Combustible | 2.204.400 | 13,97 % |
| Materiales | 500.000 | 3,17 % |
| Logística | 202.400 | 1,28 % |
| Estructura | 1.503.237 | 9,53 % |
| Financiero | 995.025 | 6,31 % |
| Contingencia | 751.262 | 4,76 % |
| **Total** | **15.776.498** | **100,00 %** |

## 11. Margen vs markup

Archivo: `js/engines/pricing-engine.js`. **Margen y markup NUNCA son sinónimos.**

```
Margen (sobre precio de venta)   margen = (precio − costo) / precio
                                 precio = costo / (1 − margen)
Markup (sobre costo)             markup = (precio − costo) / costo
                                 precio = costo × (1 + markup)
Conversiones                     markup = margen / (1 − margen)
                                 margen = markup / (1 + markup)
```

| Costo | Porcentaje | Precio por margen | Precio por markup |
|---:|---:|---:|---:|
| 100 | 10 % | **111,11** | **110,00** |

Margen 10 % ≡ markup 11,11 %. Markup 10 % ≡ margen 9,09 %.

Validaciones (`isValidMarginPct`): el margen debe cumplir `0 ≤ margen < 100`; fuera de ese rango `priceFromMargin` y `marginToMarkup` devuelven `null`. `priceFromMarkup` acepta markup ≥ −100. `marginFromPrice` devuelve `null` si el precio es 0; `markupFromPrice`, si el costo es 0.

**Con impuestos sobre la facturación** (`t`, §13.1) el margen sigue siendo sobre el precio, pero el precio tiene que cubrir también los impuestos:

```
precio                   = costo / (1 − margen − t)                    priceFromMarginAndTaxes   (válido si margen + t < 100)
markup                   = precio / costo − 1 = (margen + t) / (1 − margen − t)    markupWithTaxesPct
ganancia sobre el costo  = resultado / costo = margen / (1 − margen − t)           profitOnCostPct
```

El **markup** sigue siendo lo de AGENTS.md §9 (`precio = costo × (1 + markup)`): con impuestos, el recargo sobre el costo cubre impuestos **y** ganancia. La **ganancia sobre el costo** es sólo la parte que queda (lo que en una planilla en cascada suele llamarse "beneficio sobre costo"); no es un markup y se rotula aparte.

Costo 100, margen 10 %, t 10 % → precio **125**, impuestos 12,5, resultado 12,5 (10 % del precio), markup **25 %** (125 = 100 × 1,25), ganancia sobre el costo **12,5 %**. Sin impuestos ambos dan 11,11 %. Con `t = 0` las dos funciones dan exactamente `marginToMarkup` y `priceFromMarginAndTaxes` da `priceFromMargin`. En la tarifa piso (margen 0) el markup es `t / (1 − t)` (11,11 % con t 10 %: el recargo cubre sólo impuestos) y la ganancia sobre el costo, 0.

Escalera de precios (`priceLadder(costo, márgenes, personalizado, t)`): tarifa piso (margen 0), margen 5 %, 10 %, 15 % (`DEFAULT_MARGIN_LADDER` o `settings.marginLadder`) y margen personalizado (si es válido, mayor a 0 y no está en la escalera). Para costo 100 sin impuestos: 100,00 / 105,26 / 111,11 / 117,65 / personalizado 20 % → 125,00 (markups equivalentes 0 / 5,26 / 11,11 / 17,65 / 25 %). Cada fila trae además `billingTaxes` (= t × precio), `gain` (= margen × precio), `markupPct` (`markupWithTaxesPct`) y `profitOnCostPct`, de modo que **precio = costo + impuestos + ganancia**; con t 10 %: 111,11 / 117,65 / 125,00 / 133,33 (markups 11,11 / 17,65 / 25 / 33,33 %). Se omiten los márgenes con margen + t ≥ 100.

`traceMarginVsMarkup(costo, %)` arma la traza "Margen vs markup" con ambos precios y la diferencia, con **2 decimales** (formato `money2`) para que se vea la regla protegida: costo $ 100,00 → margen 10 % $ 111,11, markup 10 % $ 110,00, diferencia $ 1,11.

## 12. Unidades, reglas comerciales y facturación

Archivo: `js/engines/commercial-rules-engine.js` (`billableUnits`, `normalizeRules`, `computeRevenue`, `discountFactor`).

### Unidades facturables

```
activaciones = D / días por activación
```

| Unidad (`quote.unit`) | Unidades por activación | Unidades facturables |
|---|---|---|
| `day` ($/día) | días por activación | activaciones × max(unidades por activación, minimum call) |
| `hour` ($/hora) | días por activación × horas por día activo | activaciones × max(unidades por activación, minimum call) |
| `month` ($/mes, abono) | — | meses = max(1, D / días disponibles); sin minimum call ni tramos |

Los "días facturables" (para elegir el tramo de descuento) son las unidades en `day`, y unidades / horas por día en `hour`.

**Minimum call** (`rules.minimumCallUnits`): mínimo de unidades facturables **por activación**. Ejemplo: tarifa por hora, 1 día por activación de 4 h, minimum call 8 h, 8 días activos → 8 activaciones × 8 h = **64 h facturables** (en vez de 32).

### Facturación del mes con D días

```
meses              = max(1, D / días disponibles)
factor descuentos  = (1 − tramo%) × (1 − continuidad%) × (1 − comercial%)
tarifa neta        = tarifa de lista × factor descuentos

base               = tarifa neta × unidades facturables
fee disponibilidad = fee mensual × meses
call-out           = fee por activación × activaciones
movilización       = monto por activación × activaciones
km adicional       = max(0, km de ruta por activación − km incluidos) × $/km × activaciones
standby (ingreso)  = días de standby × tarifa standby × meses
otros ingresos     = fee disponibilidad + call-out + movilización + km adicional + standby
subtotal           = base + otros ingresos
mínimo garantizado = mínimo mensual × meses
ajuste por mínimo  = max(0, mínimo garantizado − subtotal)
facturación total  = subtotal + ajuste por mínimo
```

**Mínimo garantizado en unidades** (tanda B 2026-11, B-3; `rules.minimumGuaranteeBasis = 'units'`, `rules.minimumGuaranteeUnits = N`): "mínimo 20 días por mes", "mínimo 40 horas", "mínimo 100 válvulas".

```
unidades garantizadas = N × meses
faltan                = max(0, unidades garantizadas − unidades facturables)
mínimo garantizado    = unidades garantizadas × tarifa neta        (lo que vale el mínimo con esta tarifa)
ajuste por mínimo     = faltan × tarifa neta
```

- Default = en $ (`minimumGuaranteeBasis` vacío o `'amount'`), como siempre. Sólo vale el dato del modo elegido: en unidades el monto en $ no se usa (y al revés).
- Se compara con las **unidades facturadas** (con el mínimo por llamado), no con los otros ingresos: los cargos por llamado o la movilización no completan "20 días".
- **Orden de cálculo (sin circularidad):** (1) costos; (2) tarifa sugerida **sin** el mínimo (§13, criterio conservador, igual que con el mínimo en $); (3) tarifa comercial = la ofrecida, la conocida o la sugerida; (4) recién ahí el mínimo vale N × tarifa neta del mes. El mínimo nunca entra en el cálculo de la tarifa que lo valoriza.
- Ejemplo (24 h C2 de los especialistas, tarifa fija 3.233.000 por día): mínimo 20 días = **64.660.000** por mes; con 15 días faltan 5 días y el ajuste es 16.165.000. Da exactamente lo mismo que cargar $ 64.660.000 a mano, pero sigue a la tarifa si cambia.

- Los descuentos se **multiplican**, no se suman: 5 % de tramo, 3 % de continuidad y 2 % comercial dan un factor 0,90307 (no 0,90).
- El km adicional usa los km **de ruta** (no se multiplica por la cantidad de vehículos).
- Todas las reglas son opcionales: 0 = no aplica. Valores negativos o vacíos se toman como 0; los descuentos se limitan a 0–100 %.

### Reglas comerciales soportadas

| Regla | Campo | Efecto |
|---|---|---|
| Minimum call | `minimumCallUnits` | mínimo de unidades facturables por activación |
| Standby | `standbyDaysPerMonth`, `standbyRatePerDay`, `standbyNotApplicable` | ingreso = días × tarifa × meses; costo = días × variable de personal (§3). Con "No aplica standby" (`standbyNotApplicable = true`) días y tarifa se toman como 0: ni costo ni ingreso, aunque los campos tengan valores |
| Call-out fee | `calloutFeePerActivation` | monto × activaciones |
| Movilización | `mobilizationFeePerActivation` | monto × activaciones |
| Km adicional | `includedKmPerActivation`, `extraKmRate` | (km de ruta − km incluidos) × $/km × activaciones |
| Descuento por cantidad de días | `volumeTiers` | ver §14 |
| Descuento por continuidad | `continuityMinMonths`, `continuityDiscountPct` | ver §14 |
| Mínimo mensual garantizado | `minimumMonthlyGuarantee` (en $) o `minimumGuaranteeBasis = 'units'` + `minimumGuaranteeUnits` (B-3) | la facturación del mes nunca es menor (× meses); en unidades, se facturan al menos N unidades a la tarifa neta |
| Fee de disponibilidad | `availabilityFeeMonthly` | monto mensual fijo (× meses). Con la tarifa en **$/mes (abono)** se sumarían dos abonos por mes: pendiente **crítico** `monthly_fee_overlap` (ECO-01, §19 y §12.2); la fórmula no cambia |
| Descuento comercial | `pricing.commercialDiscountPct` | multiplica el factor de descuentos |

### 12.0 Cómo se compone la facturación del mes (ECO-01, AUD-T1 H-02)

Archivo: `js/engines/commercial-rules-engine.js` (`revenueComposition`). Presenta, **sin calcular nada nuevo**, los componentes de `computeRevenue` que suman en el mes con la actividad estimada, en este orden: tarifa × unidades (`base`), abono de disponibilidad, cargos por llamado, movilización, km adicionales, equipo en espera, materiales facturados aparte (fijos + variables), horas extra facturadas aparte (fijas + variables) y el ajuste al mínimo mensual garantizado. Sólo las filas mayores que 0; **las filas suman el total** (`revenue.total`). El Resultado lo muestra en "Cómo se factura el servicio" ("Cómo se compone la facturación del mes").

**Abono mensual + abono de disponibilidad.** Con la tarifa en $/mes, la tarifa ya es el abono: un "Abono de disponibilidad" > 0 es un segundo cargo fijo del mismo mes y **se suma** (fórmula histórica, no se elimina en silencio). Ejemplo (regresión ECO-01, escenario E1): tarifa conocida 25.000.000 + abono de disponibilidad 25.000.000 → facturación 50.000.000, cuando con un solo abono es 25.000.000. Desde ECO-01 esa combinación es un pendiente **crítico** (`monthly_fee_overlap`): el resultado queda como BORRADOR (no confiable) hasta dejar un solo abono. En modo "calculá", la tarifa sugerida ya descuenta el abono de disponibilidad (es un "otro ingreso", §13): el aviso lo dice. Dos cargos fijos distintos se expresan igual con un número: la tarifa mensual. **Siguen igual** los modelos legítimos: abono mensual fijo solo; abono de disponibilidad + tarifa por uso (día, hora, llamado, cantidad); mínimo mensual garantizado (con abono o con tarifa por uso).

### 12.1 Unidad de facturación según el tipo de servicio (PLAN-2026-009)

Archivos: `js/domain/billing-units.js` (catálogo y textos), `js/engines/cost-engine.js` (`activeDaysForQuantity`, `normalizeActivity`), `js/engines/commercial-rules-engine.js` (`billableUnits`, `unitHasDayTiers`), `js/engines/quote-engine.js` (cantidad de equilibrio).

**UNIDAD DE COSTO ≠ UNIDAD DE VENTA.** Los costos se siguen calculando con sus drivers reales (días de trabajo: personal, equipos, combustible, viajes, materiales por día o por llamado). La facturación se expresa en la unidad comercial que elige la empresa:

```
facturación base = cantidad facturable × tarifa neta por unidad
```

| Tipo (`billingUnitOf(quote).kind`) | Unidades (`quote.unit`) | Actividad que se carga | Días de trabajo D (derivados) | Cantidad facturable |
|---|---|---|---|---|
| `day`, `hour`, `month` | `day`, `hour`, `month` | días de trabajo (como siempre) | `activity.activeDaysPerMonth` | igual que antes (tabla de arriba) |
| `quantity` | `m3`, `trip`, `km`, `ton`, `tonkm`, `unit`, `kg`, `meter`, `m2`, `lot`, `shift` y `custom` (unidad propia: pozo, muestra…) | cantidad por mes `Q` + cantidad por día de trabajo `r` (rendimiento) | `D = Q / max(días por llamado × r, minimum call) × días por llamado` (sin minimum call: `Q / r`) | `llamados × max(días por llamado × r, minimum call)` |
| `event` | `call` ($/llamado), `job` ($ global por trabajo), `milestone` ($/hito) | llamados o trabajos (o hitos) por mes + días de trabajo de cada uno (+ hitos por trabajo) | `D = Q / hitos por trabajo × días por llamado` | `llamados × hitos por trabajo` (1 si no es por hito); el minimum call no aplica |

- La cantidad de equilibrio se busca sobre D con el mismo algoritmo robusto de §15 y se expresa en la unidad comercial: `cantidad de equilibrio = cantidad facturable(D de equilibrio)`. Lineal: `Q* = (costos fijos − ingresos fijos × (1 − t)) / (tarifa × (1 − t) + otros ingresos por unidad − costo variable por unidad)`, con `costo variable por unidad = costo variable por día de trabajo / unidades por día`.
- Tarifa piso, objetivo y sugerida: las mismas fórmulas de §13 con las unidades facturables de esta tabla ("$ 8.450 / m³"). Nunca "/ día" si no se cobra por día.
- **Descuentos por cantidad de días (§14) sólo con `day` u `hour`.** Con `month`, `quantity` o `event` no se aplican (los tramos quedan guardados, no se borran).
- Sin rendimiento (`r` vacío o 0, sin minimum call) no hay días de trabajo: los costos variables quedan en 0 y la cotización muestra un error ("Cargá cuántos m³ hacés por día de trabajo"). Una cantidad negativa es un error y se toma como 0. Si los días derivados superan los disponibles del mes, se avisa (como en §16: se interpreta como trabajo de más de un mes).
- Una unidad que no es habitual para el tipo de servicio (por ejemplo, $/día en "Servicio por unidad producida") **calcula igual** y muestra un aviso.
- Sensibilidad y escenarios (§17): la variación de actividad cambia la cantidad del mes; los días se derivan (tope: los días disponibles).

**Horas y materiales** (`pricing.materialsBilledSeparately = true`): los materiales se facturan aparte. Siguen siendo costo (no cambia el costo del mes) y lo que se cobra por ellos suma a los otros ingresos:

```
materiales facturados = Σ (líneas que se facturan aparte) costo del material (con merma y logística) × (1 + markup de reventa %)
                        (fijos del mes × meses; por día o por llamado × D)
```

**Por línea (tanda A 2026-11, A-8, opcional):** `materials[i].billedSeparately` = `true` (se factura aparte) / `false` (lo cubre la tarifa) / sin definir (sigue el tilde global, como siempre). Una línea marcada `true` se factura aparte aunque el tilde global esté apagado; una `false` no, aunque esté prendido. Sólo suman a la reventa las líneas que se facturan aparte (`materialsResaleOf`, `js/engines/economics-engine.js`). El costo nunca cambia. En el reparto de la tarifa (§13.2), el costo de esas líneas va en una fila propia "Materiales facturados aparte".

Sin la opción (o en cotizaciones anteriores) nada cambia: la tarifa cubre los materiales, como siempre.

**Compatibilidad:** `$/día`, `$/hora` y `$/mes` calculan exactamente igual que antes (foto completa de 99 casos idéntica; tests `tests/engines/billing-units.test.js` y golden `unidad-on-call-dia.json`). Única diferencia de texto: el rótulo "Unidades facturables (mess)" de "Ver cálculo" pasa a "(meses)".

Casos de referencia (golden):

| Caso | Datos | Resultado |
|---|---|---|
| A — bombeo $/m³ | 10.000 m³/mes, 500 m³/día, fijos 30.000.000, variable 1.000.000 por día de trabajo, tarifa 7.000/m³, margen 20 % | 20 días de trabajo; costo 50.000.000; piso **5.000/m³**; objetivo **6.250/m³**; equilibrio **6.000 m³** (12 días) |
| B — transporte $/viaje | 40 viajes/mes, 2 por día, fijos 12.000.000, variable 600.000/día, tarifa 900.000, margen 25 % | costo 24.000.000; piso **600.000/viaje**; objetivo **800.000**; equilibrio **20 viajes** (10 días) |
| C — movimiento de suelo $/m³ | 5.000 m³/mes, 250 m³/día, fijos 20.000.000, variable 1.500.000/día, margen 15 % | costo 50.000.000; piso **10.000/m³**; objetivo **11.764,71/m³**; equilibrio **2.500 m³** |
| D — inspección $/unidad | 300 u/mes, 15 por día, fijos 3.000.000, variable 150.000/día, margen 10 % | costo 6.000.000; piso **20.000/u**; objetivo **22.222,22/u**; equilibrio **200 u** |
| E — on-call $/día | 15 días/mes, fijos 30.000.000, variable 1.000.000/día, tarifa 4.000.000 | piso **3.000.000/día**; equilibrio **10 días** (igual que siempre) |

### 12.x Contrato y adicionales (PLAN-2026-018)

Archivos: `js/domain/contract.js`, `js/engines/extras-engine.js`.

La cotización empieza por el **contrato**: cómo paga el cliente (`contract.mode`: `monthly` fijo mensual · `on_demand` por servicio prestado · `closed` precio cerrado) y qué incluye (`contract.labor`, `contract.equipment`). El contrato no cambia ninguna fórmula: define la unidad sugerida (fijo mensual → `month`; precio cerrado → `job`/`milestone`; por servicio → hora, día, llamado, viaje, m³…), qué pide la completitud (equipos sólo si hay equipos; personal sólo si hay personal; equipo en espera sólo por servicio con equipos) y deriva `serviceType`. Las cotizaciones sin `contract` se leen desde `serviceType` y `unit`, con los mismos números y avisos de siempre.

**Adicionales** (`quote.extras`): ítems con precio unitario que se cobran aparte del precio principal, en la misma cotización (hora fuera de horario, feriado, llamado fuera de horario, km excedente…).

```
costo del adicional (mes)   = cantidad estimada por mes × costo por unidad      → costo directo fijo del mes (categoría elegida)
carga                       = (costo fijo del mes con adicionales − sin adicionales) / costo directo de los adicionales
                              (estructura %, financiero y contingencia sobre ese costo; 1 si no hay)
precio sugerido por unidad  = costo por unidad × carga × 100 / (100 − margen objetivo − t)   (margen inválido → sin sugerido)
precio usado                = el cargado a mano (0 = bonificado) o, si está vacío, el sugerido
ingreso del adicional (mes) = cantidad × precio usado                            → componente "extras" de la facturación
```

Así cada adicional al precio sugerido deja exactamente el margen objetivo sobre lo que factura. Un precio a mano que no cubre el costo cargado ni los impuestos da un aviso. Los adicionales se cobran **encima** del mínimo mensual garantizado: `ajuste al mínimo = max(0, mínimo − (subtotal − adicionales))`. Los adicionales no cambian los días de trabajo del precio principal (en el equilibrio cuentan como ingreso y costo fijos estimados). Su ingreso es un "otro ingreso" fijo del mes (× meses si D supera los días disponibles), así que al **calcular la tarifa** el precio principal sugerido cubre el costo total menos lo que ya cubren los adicionales: `tarifaNeta = (Costo / (1 − m − t) − otrosIngresos) / unidades`. Su costo entra a la base directa (estructura % sobre directos, financiero y contingencia).

Ejemplo (colectivo con chofer, fijo mensual, sin impuestos ni estructura): costos fijos 9.000.000 + 26 días × 200.000 + 18 h × 40.000 = 14.920.000. Fijo de 14.000.000 + 18 h fuera de horario × 60.000 = 1.080.000 → facturación 15.080.000. Con margen 15 % el fijo sugerido es 14.920.000 / 0,85 − 1.080.000 = 16.472.941,18.

## 13. Tarifa piso, precio objetivo y precio comercial

Archivos: `js/engines/commercial-rules-engine.js` (`requiredNetRate`, `listRateFromNet`), `js/engines/economics-engine.js` (`requiredRatesAt`, `evaluateAt`), `js/engines/quote-engine.js` (`computeQuote`).

| Concepto | Definición |
|---|---|
| **COSTO** | Costo(D) del mes (§10). |
| **TARIFA PISO** | Tarifa **neta** por unidad que iguala la facturación con el costo (margen 0). |
| **PRECIO OBJETIVO** | Tarifa por unidad que logra el margen objetivo (`pricing.targetMarginPct`). |
| **PRECIO COMERCIAL** | Tarifa **de lista** finalmente ofrecida al cliente. |

Tarifa neta necesaria para un margen `m` sobre la facturación total, con impuestos sobre la facturación `t` (§13.1; `t = 0` si no aplican o están sin definir):

```
facturación necesaria = Costo(D) / (1 − m − t)
tarifa neta(m)        = (facturación necesaria − otros ingresos(D)) / unidades facturables(D)
tarifa de lista(m)    = tarifa neta(m) / factor de descuentos
tarifa piso           = tarifa neta(0)          (cubre el costo y los impuestos: Costo / (1 − t))
```

Los otros ingresos también tributan: se restan de la facturación necesaria ya calculada con el gross-up.

- Si las unidades facturables son 0 (por ejemplo, 0 días), la tarifa es `null` ("—").
- Si los otros ingresos ya cubren la facturación necesaria, la tarifa es 0 y se marca `coveredByOtherRevenue`.
- Si el factor de descuentos es 0 (descuento 100 %), la tarifa de lista es `null`.
- El **mínimo garantizado NO se usa** para calcular tarifas necesarias (criterio conservador: no se cuenta con un ingreso que sólo aparece si la actividad es baja). Vale también para el mínimo en unidades (B-3): la sugerida se calcula sin él y después el mínimo se valoriza con la tarifa comercial (§12). Sí se usa al evaluar el resultado y el break-even con una tarifa dada; por eso la alerta `belowFloor` exige además que el mes dé pérdida (§20).
- Margen objetivo **vacío** → se calcula con 0 y el Cost Completeness Score lo marca en rojo. Margen objetivo **inválido** (≥ 100, < 0 o no numérico) **o margen + t ≥ 100** → no hay precio objetivo ni tarifa sugerida (`null`), `kpis.targetMarginInvalid = true`, la cotización queda `atRisk` y las trazas lo explican. Antes se usaba 0 % en silencio y la "sugerida" quedaba igual a la piso (PLAN-2026-002, PN3). Margen personalizado inválido, 0 o con margen + t ≥ 100 → no se muestra.

**Tarifa comercial sugerida** = tarifa objetivo de lista redondeada **hacia arriba** al múltiplo de `pricing.roundingStep` (`commercialRound`; paso 0 = sin redondeo). Nunca baja el margen. Ejemplo demo: 2.258.948,79 → **2.259.000** con paso 1.000.

**Tarifa comercial (de lista) usada para evaluar**, en orden de prioridad (`kpis.commercialSource`):

1. `override`: tarifa forzada por el motor de sensibilidad (tarifa fija, §17).
2. `known_rate`: modalidad "Conozco la tarifa" → `pricing.knownRate` (si es > 0).
3. `offered`: `pricing.offeredRateOverride` (si es > 0).
4. `suggested`: tarifa comercial sugerida.
5. `none`: no hay tarifa (también cuando la fuente elegida no da una tarifa mayor a 0, por ejemplo "Conozco la tarifa" sin tarifa cargada).

Con esa tarifa: tarifa neta comercial = lista × factor de descuentos (con el tramo que corresponda a la actividad estimada), facturación, `impuestos = t × facturación`, `resultado = facturación − impuestos − costo`, margen = resultado / facturación (antes de Ganancias) y markup = resultado / costo (recargo efectivo sobre el costo).

Equivalencias informativas (`result.equivalents`):

| Unidad | $/hora | $/día | $/mes |
|---|---|---|---|
| `day` | tarifa / horas por día activo | tarifa | facturación total |
| `hour` | tarifa | tarifa × horas por día activo | facturación total |
| `month` | — | tarifa / D | facturación total |

**Modo A — "Conozco la tarifa"** (`known_rate`): se ingresa la tarifa y RATEOS calcula días mínimos (break-even), días para el margen objetivo, resultado y margen esperados. **Modo B — "Conozco la actividad"** (`known_activity`): se ingresa la actividad estimada y RATEOS calcula tarifa piso y tarifas con margen 5 %, 10 %, 15 % y personalizado.

Ejemplo demo (modo B, 8 días, ILUSTRATIVO): tarifa piso neta ≈ 1.972.062/día; con el tramo 8–15 días (3 % de descuento) la piso de lista ≈ 2.033.054; objetivo 10 % neta ≈ 2.191.180, de lista ≈ 2.258.949; sugerida 2.259.000; facturación ≈ 17.529.840; resultado ≈ 1.753.342; margen ≈ 10,00 %; markup ≈ 11,11 %.

**Neta y de lista.** La tarifa que se escribe en la cotización es la **de lista**; la neta es lo que efectivamente se cobra después de descuentos (`neta = lista × factor de descuentos`). Para comparar con la tarifa conocida o la ofrecida hay que usar la tarifa de lista: cobrar como lista la tarifa piso **neta** (1.972.062 en la demo) deja un resultado negativo porque después se le aplica el descuento del tramo (resultado ≈ −473.297, margen ≈ −3,09 %).

**Traza "Tarifa piso"** (`traces.floorRate`): entradas costo total, impuestos sobre la facturación (si t > 0), otros ingresos, unidades facturables y factor de descuentos (tramo × continuidad × comercial); pasos intermedios "Facturación necesaria" (si t > 0) y "Tarifa piso neta"; resultado "Tarifa piso de lista". Fórmula: `Tarifa piso neta = (Costo total − Otros ingresos) / Unidades facturables · Tarifa piso de lista = neta / factor de descuentos` (con t > 0, antes `Facturación necesaria = Costo total / (1 − impuestos sobre la facturación)`). Así el "Ver cálculo" termina en el mismo número que se muestra como tarifa piso de lista (2.033.054 en la demo). Con impuestos sin definir, una nota avisa que la tarifa piso **no** los incluye.

**Tarifa piso sin contar adicionales** (testeo con especialistas 2026-11, A-7; `floorWithoutOtherRevenue` en `commercial-rules-engine.js`): si hay otros ingresos (adicionales, reventa, horas extra facturadas, abonos) > 0, el Resultado muestra al lado de la tarifa piso `Piso sin adicionales neto = Costo total / (1 − t) / Unidades facturables` (de lista: `÷ factor de descuentos`), porque la tarifa piso supone que esos ingresos llegan y puede quedar debajo del costo. **La tarifa piso no cambia**; es un dato más.

### 13.1 Impuestos sobre la facturación (gross-up)

Archivos: `js/engines/billing-taxes-engine.js` (`billingTaxInfo`, `billingTaxConfigInfo`, `traceBillingTaxes`), `js/domain/billing-taxes.js` (forma de los datos), `js/engines/pricing-engine.js` (`priceFromMarginAndTaxes`, `markupWithTaxesPct`, `profitOnCostPct`). Plan: PLAN-2026-002 en [.agent/PLANS.md](../.agent/PLANS.md).

> Desde 0.14.0 (K-03) el **costo financiero del IVA** (t_iva, puntos del precio) va al mismo divisor: `Costo / (1 − m − t − t_iva)`. Se muestra aparte de los impuestos: ver [§34](#34-costo-financiero-del-iva-k-03-0140-2026-11-18).

Son los impuestos que se pagan **sobre lo que se factura** (sin IVA): Ingresos Brutos, impuesto a los débitos y créditos (como % equivalente sobre la facturación sin IVA), sellos del contrato y otros cargos proporcionales a lo facturado. **No son costo**: dependen del precio. Por eso no entran en la estructura de costos (EECC), ni en la base de la contingencia o del financiero, y se cubren con un **gross-up exacto** junto con el margen:

```
t                     = Σ alícuotas sobre lo facturado (puntos)
facturación necesaria = Costo / (1 − m − t)                (sólo si m + t < 100)
impuestos             = t × facturación
resultado             = facturación − impuestos − costo = facturación × (1 − t) − costo
margen                = resultado / facturación         (sobre el precio, antes del impuesto a las Ganancias)
markup                = facturación / costo − 1         (en el objetivo: (m + t) / (1 − m − t))
ganancia sobre costo  = resultado / costo               (en el objetivo: m / (1 − m − t))
```

| Ejemplo sintético (costo 100) | Sin impuestos | t = 10 % |
|---|---:|---:|
| Tarifa piso (m = 0) | 100,00 | **111,11** |
| Precio con margen 10 % | 111,11 | **125,00** |
| Impuestos con margen 10 % | 0 | 12,50 |
| Resultado con margen 10 % | 11,11 | 12,50 |
| Markup con margen 10 % (recargo sobre el costo) | 11,11 % | **25,00 %** |
| Ganancia sobre el costo con margen 10 % | 11,11 % | 12,50 % |

Prohibido: `(1 − m)(1 − t)` (daría 123,46), aplicar t sobre el costo (121) o sobre la tarifa de lista. La base es la **facturación neta total** del mes: tarifa neta × unidades + otros ingresos + ajuste por mínimo garantizado (el ajuste también tributa).

**Datos** (`quote.billingTaxes`, esquema v2), con dos modos **excluyentes** para no contar dos veces lo mismo:

| Campo | Significado |
|---|---|
| `mode` | `combined` ("Un % total") o `detailed` ("Detalle por impuesto"). Sólo se usa el del modo elegido |
| `combinedPct` | % total (modo `combined`) |
| `items[]` | `{ id, kind, label, pct }` con `kind` en `BILLING_TAX_KINDS` (Ingresos Brutos, débitos y créditos, sellos, otro) — sólo nombres: **RATEOS no trae alícuotas** (AGENTS.md §7) |
| `notApplicable` | "No incluir impuestos sobre la facturación en esta cotización" → t = 0 y definido (elección de cálculo, no una afirmación fiscal) |

Estados (`billingTaxInfo`): **sin definir** (ni %, ni detalle, ni "no aplica") → `t = 0`, `defined = false` y la tarifa piso NO incluye estos impuestos (la traza y la interfaz lo avisan); **definido** (incluso 0 % explícito); **inválido** (algún % negativo o no numérico, o un total ≥ 100) → se calcula con `t = 0`, `invalid = true`, `validateQuote` informa el error y la completitud lo marca en rojo. Los porcentajes en texto se leen como en la validación (`"4,5"` → 4,5).

**Sellos** se modela proporcional a la facturación: es exacto con la actividad estimada y una aproximación con otra actividad (la traza lo aclara). **No incluye** IVA, Ganancias, retenciones/percepciones (pagos a cuenta) ni costo financiero (RATEOS lo calcula por plazos, §8).

**Limitación conocida:** no se modela el costo financiero de pagar estos impuestos antes de cobrar (se devengan al facturar y el cobro llega a N días). Con plazos largos, si es relevante, se carga como otro costo o se contempla en el margen.

**Convención de montos: sin IVA** (`quote.vatTreatment`, esquema v2). Costos, tarifas, facturación e impuestos sobre la facturación se cargan y calculan **sin IVA**: el IVA no es costo ni ingreso de la empresa. Es la única convención que soporta esta versión (`VAT_TREATMENTS` en `js/domain/catalogs.js`, valor `excluded`) y queda **explícita en cada cotización** (la migración v1 → v2 la agrega; las cotizaciones nuevas nacen con ella). La interfaz la muestra al cargar ("Montos sin IVA" en el editor, en los formularios de equipos, materiales y combustible, y en el resultado e impresión). Una cotización con otra convención **no se calcula en silencio como si fuera sin IVA**: `validateQuote` informa un error y el resultado lo muestra. Si en el futuro se soportan montos con IVA, se agrega el valor al catálogo y la conversión en el motor, sin cambiar la forma de los datos.

**Valor de la empresa** (`settings.defaultBillingTaxes`, `null` = sin definir): una cotización nueva arranca con ese valor si la empresa ya decidió (`billingTaxesForNewQuote`), **aunque la configuración sea la de demostración** (es un dato propio que cargó el usuario); si no, sin definir. Una plantilla sólo lo pisa si trae una decisión propia. La demo queda **sin definir** a propósito.

**Traza** (`traces.billingTaxes`): alícuotas cargadas, facturación del mes, t total e impuestos del mes, con las notas de sin definir / inválido / Sellos / exclusiones.

### 13.2 Composición del precio, apropiación y total del contrato

Archivo: `js/engines/price-composition-engine.js` (`priceComposition(result)`), función pura sobre el resultado de `computeQuote` (no recalcula el motor). Plan: PLAN-2026-002 (PN4/PN5).

"¿Cómo se forma tu precio?" descompone la **facturación del mes** (sin IVA) con la tarifa que se cotiza:

```
Facturación = Σ costo por rubro (8 categorías de la EECC) + impuestos sobre la facturación + resultado
% del precio de cada fila = fila / Facturación
```

- Suma **100 % del precio**; la EECC (§10) suma 100 % del **costo**: nunca van en la misma tabla.
- Con ganancia, los % mostrados suman exactamente 100 (método del mayor resto: 2 decimales en la tabla, 1 decimal en "De cada $ 100…"). Con **pérdida** no se fuerza el 100 %: el costo (y los impuestos) superan lo facturado y el resultado es negativo; se redondea en forma simétrica (118,75 → 118,8; −18,75 → −18,8).
- Sin tarifa o sin facturación (0 días) → no disponible, con motivo.

**Apropiación por unidad facturable** (proporcional al precio):

```
parte de la fila en la tarifa = tarifa neta × fila / Facturación
Σ partes = tarifa neta · tarifa de lista = tarifa neta / factor de descuentos
```

Si hay otros ingresos (cargos por llamado, abono, mínimo garantizado), la tarifa neta se reparte en la misma proporción que la facturación del mes.

**Total del contrato** = valores del mes × `contractMonths` (misma actividad todos los meses, sin ajustes por índices).

**Precio cerrado (tanda A 2026-11, A-1).** Con `contract.mode = 'closed'` (o una cotización anterior `lump_sum` / unidad trabajo o hito) **no** se multiplica por `contractMonths` (hasta esta versión daba, por ejemplo, 202.222.000 × 12 = 2.426.664.000 en el 2x1 de 45 días: un número falso). El Resultado muestra **"Total del trabajo"**:

```
trabajos por mes    = días de trabajo ÷ días por trabajo           (activaciones del mes, §2)
total del trabajo   = facturación, costo, impuestos y resultado del mes ÷ trabajos por mes
                      (con hitos: tarifa × hitos por trabajo + otros ingresos del trabajo)
total de la obra    = total del trabajo × quote.contractJobs        (opcional, vacío = 1; "Trabajos que cubre el total", en Contrato)
```

Ejemplo (2x1 C3 de los especialistas, 1 trabajo de 45 días, golden de test `tests/engines/tanda-a-2026-11.test.js`): total del trabajo = **202.222.000** (igual a la facturación del cálculo). Con 2 trabajos de 5 días por mes a 10.000.000, el total de un trabajo es 10.000.000 (el mes ÷ 2). Por hito: 4 hitos por trabajo a 2.500.000 → 10.000.000. La tarifa, el costo y los KPIs no cambian.

**Materiales facturados aparte (A-8).** Si hay líneas que se facturan aparte (§12), la fila "Materiales" se parte en "Materiales" y **"Materiales facturados aparte"** (costo de esas líneas con la actividad estimada: fijos × meses de costo fijo + por día × D). La suma de las filas y los controles no cambian.

**Ejemplo sintético** (fijos 30.000.000, variable 1.000.000/día, 10 días, margen 10 %, impuestos 10 %): facturación 50.000.000 = costo 40.000.000 (80 %) + impuestos 5.000.000 (10 %) + ganancia 5.000.000 (10 %); por día: 4.000.000 + 500.000 + 500.000 = 5.000.000 (tarifa neta); contrato de 12 meses: 600.000.000 facturados, 60.000.000 de ganancia.

**Los números cierran** (`checks`, en "Ver cálculo completo"): facturación = costo + impuestos + resultado; los rubros suman el costo del mes; impuestos = t × facturación; los % del precio suman 100 (no aplica con pérdida); la apropiación por unidad suma la tarifa neta; lista × factor = neta; margen = resultado / facturación. Si alguno falla es un error de cálculo, no un dato del usuario (la interfaz lo avisa). Tests: `tests/engines/price-composition-engine.test.js` (caso exacto, pérdida, sin tarifa y todas las plantillas).

**Presentación hacia arriba.** Las tarifas mínimas (piso, objetivo y sugerida) que se muestran sin decimales se redondean **hacia arriba** con `formatMoneyCeil` (`js/core/format.js`): cobrar la cifra que se ve nunca deja debajo del piso o del objetivo. Ejemplo con redondeo comercial 0 (caso de referencia con 10 días): tarifa objetivo 4.444.444,44 → se muestra **$ 4.444.445** (con `formatMoney` se vería $ 4.444.444, que cobrado da un margen de 9,99999 %, "debajo del objetivo", y 11 días enteros para el margen objetivo en lugar de 10). El valor interno del motor no cambia.

## 14. Descuentos por volumen y continuidad

Archivos: `js/engines/commercial-rules-engine.js` (`DEFAULT_VOLUME_TIERS` —definidos en `js/domain/catalogs.js` y re-exportados—, `normalizeTiers`, `findVolumeTier`, `tierLabel`, `classifyDiscount`, `continuityApplies`), `js/engines/quote-engine.js` (`evaluateDiscountTiers`, `minActiveDaysForBillableDays`).

**Tramos por defecto** (0 % de descuento): 1 día · 2–7 días · 8–15 días · 16–30 días · +30 días (`fromDays` 31, `toDays` vacío).

**Búsqueda del tramo** (`findVolumeTier`): los tramos se ordenan por "desde"; aplica **el último tramo cuyo "desde" sea ≤ días facturables** (tolerancia 1e-9). Con 0 días no hay tramo. El "hasta" sólo se usa para la etiqueta: 7,5 días cae en el tramo 2–7. Con unidad `month`, por cantidad (m³, viaje…) o por evento (llamado, trabajo, hito) no se aplican tramos (§12.1). Los tramos que no son objetos se ignoran; si no queda ninguno se usan los tramos por defecto.

**Con qué días se elige el tramo** (`rules.volumeTierBasis`, lo elige quien cotiza en "Descuentos por cantidad de días", 2026-11): `billed` (por defecto, como siempre) = días **facturados**, incluido el mínimo por llamado; `worked` = días **trabajados**. Sólo difiere con mínimo por llamado. Ejemplo: $/hora, 10 h por día, 4 llamados por día de 2,5 h con mínimo 4 h, 20 días → 320 h = 32 días facturados; con tramos 1–24 (0 %) y +25 (10 %), "facturados" aplica 10 % y "trabajados" 0 %. Con `worked` el peor caso de cada tramo es su primer día trabajado.

**Evaluación de cada tramo** (`evaluateDiscountTiers`): cada tramo se evalúa en su **peor caso**: la **menor cantidad de días activos** con la que ya se alcanza el "desde" del tramo en días **facturables**. Con menos días activos los fijos se reparten entre menos unidades. Como el tramo se elige por días facturables y, con minimum call, cada activación factura más días de los que se trabajan, el peor caso puede tener menos días activos que el "desde" del tramo (`minActiveDaysForBillableDays`):

```
b   = max(desde del tramo, 1)                 días facturables que activan el tramo
dpa = días por activación · h = horas por día activo · mc = minimum call (unidades por activación)

unidad day:   días evaluados = b × dpa / max(dpa, mc)
unidad hour:  días evaluados = b × dpa × h / max(dpa × h, mc)      (si h = 0: b)
```

Sin minimum call efectivo (`mc ≤ unidades por activación`) los días evaluados son `b`. Con el tramo forzado se calculan:

```
tarifa neta del tramo  = tarifa de lista × factor (tramo × continuidad × comercial)
tarifa piso neta       = tarifa neta(0) con esos días
tarifa objetivo neta   = tarifa neta(margen objetivo) con esos días
```

Cada tramo informa `evaluatedDays`, la tarifa neta, la piso y la objetivo netas, el resultado y el margen con esos días, y el semáforo.

**Ejemplo con minimum call** (caso de referencia: fijos 30.000.000, variable 1.000.000/día, lista 4.000.000/día, 1 día por activación, minimum call 2 días, tramos 8–15 y 16–30 con 20 %): el tramo 8–15 se aplica desde 8 días **facturables**, que se alcanzan con sólo **4 días activos** (4 activaciones × 2 días facturables). Evaluado con 4 días: resultado −8.400.000, margen −32,81 % → **rojo**. (Antes se evaluaba con 8 días activos —16 facturables, que en realidad caen en el tramo 16–30— y salía verde.) El tramo 16–30 se evalúa con 8 días activos: resultado 13.200.000 → verde.

**Semáforo** (`classifyDiscount`), con tolerancia `max(1e-6, |piso| × 1e-9)`:

| Color | Condición |
|---|---|
| Verde | tarifa neta ≥ tarifa objetivo neta → mantiene el margen objetivo |
| Naranja | tarifa piso neta ≤ tarifa neta < tarifa objetivo neta → debajo del margen objetivo |
| Rojo | tarifa neta < tarifa piso neta → debajo de break-even (pierde dinero) |
| `unknown` | no hay tarifa o piso calculable |

Ejemplo demo (lista 2.259.000; tramos 3 % / 5 % / 8 % ILUSTRATIVOS; minimum call 1 día con 2 días por activación, así que no cambia los días evaluados):

| Tramo | Días evaluados | Desc. | Neta | Piso neta | Objetivo neta | Estado |
|---|---:|---:|---:|---:|---:|---|
| 1 día | 1 | 0 % | 2.259.000 | 9.874.544 | 10.971.715 | Rojo |
| 2–7 días | 2 | 0 % | 2.259.000 | 5.358.840 | 5.954.267 | Rojo |
| 8–15 días | 8 | 3 % | 2.191.230 | 1.972.062 | 2.191.180 | Verde |
| 16–30 días | 16 | 5 % | 2.146.050 | 1.407.599 | 1.563.999 | Verde |
| +30 días | 31 | 8 % | 2.078.280 | 1.144.183 | 1.271.315 | Verde |

**Descuento por continuidad** (`continuityApplies`): aplica si `continuityDiscountPct > 0`, `continuityMinMonths > 0` y `contractMonths ≥ continuityMinMonths`. Se multiplica en el factor de descuentos. Si aplica y hay tarifa, `result.continuity.status` usa el mismo semáforo comparando la tarifa neta con la piso y la objetivo de la actividad estimada.

## 15. Break-even y días para margen objetivo

Archivo: `js/engines/break-even-engine.js` (`breakEvenSimple`, `minimumRateForDays`, `findBreakEvenDays`, `traceBreakEven`), `js/engines/economics-engine.js` (`linearDecomposition`).

### Fórmula cerrada

```
contribución por día = tarifa por día × (1 − t) − costo variable por día
break-even (días)    = costos fijos / contribución por día
días enteros         = ceilTolerant(break-even)       (10,0000000001 → 10, no 11)
```

- Fijos = 0 → break-even 0 días.
- Contribución ≤ 0 → **inalcanzable**: "La tarifa no cubre el costo variable por día: nunca se alcanza el equilibrio." (con t > 0: "Lo que te queda de la tarifa después de los impuestos sobre la facturación no cubre el costo variable por día…"). t ≥ 100 → inalcanzable.
- Caso básico con t = 10 %: contribución 4.000.000 × 0,9 − 1.000.000 = 2.600.000 → **11,54 días** (12 enteros). Con t = 0 sigue siendo **10 días**.

**Problema inverso** (`minimumRateForDays`): `tarifa mínima = (costos fijos / días + costo variable por día) / (1 − t)`. Ejemplo: fijos 30.000.000, variable 1.000.000, 6 días → **6.000.000/día** (con t = 10 %: 6.666.666,67; D ≤ 0 o t ≥ 100 → `null`).

### Algoritmo numérico robusto (el que usa `computeQuote`)

Con reglas comerciales (mínimo garantizado, tramos, minimum call, fees) el resultado deja de ser lineal en D. `findBreakEvenDays(resultado(D), { maxDays })`:

1. Evalúa una grilla de paso **0,1 día** entre 0 y `maxDays` (= días disponibles del mes).
2. Toma el **último** punto con resultado negativo (tolerancia `PROFIT_TOLERANCE` = 1e-6).
3. Refina por **bisección** entre ese punto y el siguiente (hasta 80 iteraciones o 1e-10).
4. Si el resultado está a menos de 1e-7 de un entero que cumple, devuelve el entero exacto.

**Definición:** break-even = menor D **a partir del cual ya no se pierde**: resultado(D) ≥ 0 y se mantiene ≥ 0 hasta los días disponibles. Casos:

- Ningún punto negativo → 0 días, con su motivo (`breakEven.zeroReason`, PLAN-2026-012): `no_fixed_costs` (sin costos fijos: "Sin costos fijos: cada viaje vendido cubre su costo variable. Desde el primer viaje hay contribución positiva." — nunca "0 viajes") o `fixed_revenue` (los ingresos fijos —abono, standby— ya cubren los costos fijos).
- El último punto (días disponibles) es negativo → **inalcanzable**: "No se alcanza el equilibrio dentro de los N días disponibles del mes."
- Unidad `month` → no aplica ("Con abono mensual la facturación no depende de los días activos").
- Sin tarifa → no se puede calcular.

**Ejemplos de la definición robusta** (golden cases):

- Fee de disponibilidad 6.000.000/mes sobre el caso básico: break-even = (30.000.000 − 6.000.000) / (4.000.000 − 1.000.000) = **8 días**.
- Mínimo garantizado 35.000.000/mes sobre el caso básico: facturación = max(35.000.000, 4.000.000 × D). Con menos de 5 días se gana (el mínimo cubre los costos), entre 5 y 10 días se pierde y desde 10 días ya no se pierde → break-even robusto **10 días** (no 0). Con 8 días se facturan 35.000.000 y se pierden 3.000.000.

**Ventana de pérdida con mínimo garantizado** (tanda B 2026-11, B-3, H-29): con un mínimo (en $ o en unidades) el resultado no es monótono y el break-even —desde dónde ya no se pierde— no dice que con pocos días se gana. `findLossWindows(resultado(D), { maxDays })` (mismo método: grilla de 0,1 día + saltos de costo, bisección en cada borde) devuelve todos los tramos con resultado < 0: `breakEven.lossWindows = [{ fromDays, toDays, open, fromQuantity, toQuantity }]` y `breakEven.guaranteeProtects = true` si el primer tramo no empieza en 0 (el mínimo cubre los primeros días). Sólo se calcula con mínimo y tarifa; el break-even no cambia. El Resultado lo informa: "Con el mínimo garantizado, hasta 15,85 días el mínimo cubre tus costos; entre 15,85 y 20,97 días perdés plata …; desde 20,97 días ganás", la traza lo anota y el tono del equilibrio sigue al resultado del mes estimado (con 10 días es verde aunque el break-even sea 21).

- Ejemplo (24 h C2, tarifa fija 3.233.000, mínimo 20 días): con 10 días gana (+3,1 M, margen 5,31 %), con 20 días pierde (margen −3,77 %); se pierde entre **15,85 y 20,97 días**. Golden de siempre (mínimo 35 M sobre el caso básico): se pierde entre 5 y 10 días.

**Días para margen objetivo** (`kpis.targetMarginDays`): misma búsqueda sobre `resultado(D) − margen objetivo × facturación(D) ≥ 0` (el resultado ya descuenta los impuestos sobre la facturación). Caso básico con margen 10 %: 2,6 × D − 30 ≥ 0 (en millones) → ≈ 11,54 días (12 enteros). Con margen objetivo inválido o margen + t ≥ 100 no se calcula (motivo explícito).

**Traza "Ver cálculo"** (`traceBreakEven` + `linearDecomposition`): muestra costos fijos, ingresos fijos (fee de disponibilidad + standby), ingreso por tarifa por día activo (tarifa neta por unidad × unidades del día; con unidad hora es un valor **por día**, no por hora), otros ingresos por día activo, costo variable por día y contribución:

```
break-even = (costos fijos − ingresos fijos × (1 − t)) / (ingreso por día × (1 − t) − costo variable por día)
```

(con t = 0 es la fórmula de siempre; la traza muestra el factor `(1 − impuestos sobre la facturación)` sólo si t > 0).

La descomposición (`result.linear`) se evalúa **en el punto de equilibrio** (`max(break-even, 1)` días) cuando el break-even se alcanza y es mayor a 0, porque ahí rige el tramo de descuento que realmente aplica; si no, se evalúa con la actividad estimada. Así las entradas de la traza dan el resultado informado. Si hay reglas no lineales (mínimo garantizado, minimum call aplicado o algún tramo con descuento), la traza lo aclara: el resultado se calculó día a día, no sólo con la fórmula.

**Ejemplo demo (ILUSTRATIVO):** el equilibrio cae en ≈ 6,38 días, dentro del tramo **2–7 días (0 % de descuento)**: tarifa neta = lista = 2.259.000/día. Fijos ≈ 9.031.407, variable ≈ 843.136/día → contribución ≈ 1.415.864/día → break-even = 9.031.407 / 1.415.864 ≈ **6,38 días** (7 días enteros). Con los 8 días estimados (tramo 8–15, neta 2.191.230) la contribución sería 1.348.094 y la fórmula daría 6,70: por eso la traza no usa la actividad estimada. Días para margen 10 % ≈ 7,59 (8 enteros).

## 16. Utilización y matriz tarifa × utilización

Archivo: `js/engines/utilization-engine.js` (`utilizationPct`, `activeDaysFromUtilization`, `matrixDays`, `buildRateUtilizationMatrix`).

```
utilización %                = días activos / días disponibles × 100      (null si no hay disponibilidad)
días activos (utilización u) = min(max(u, 0), 100) / 100 × días disponibles
tarifa necesaria(D, m)       = (Costo(D) / (1 − m − t) − otros ingresos(D)) / unidades(D)
```

Con tarifa por día o por hora, a mayor utilización, menor tarifa unitaria necesaria (los fijos se reparten entre más días); a menor utilización, mayor tarifa. **Con abono mensual (`month`) es al revés:** se factura 1 abono por mes sea cual sea D (hasta los días disponibles), así que el abono necesario `Costo(D) / (1 − m − t)` **crece** con los días porque crece el costo variable. Ejemplo (caso de referencia en $/mes): piso 35.000.000 / 38.000.000 / 40.000.000 / 45.000.000 / 50.000.000 para 5 / 8 / 10 / 15 / 20 días.

**Días de la matriz** (`matrixDays`): los configurados (`settings.matrixDays`, por defecto `DEFAULT_MATRIX_DAYS` = 5, 8, 10, 15, 20) + la actividad estimada si es > 0; sin duplicados, ordenados. Márgenes: `settings.marginLadder` (por defecto 5, 10, 15) + el personalizado.

Cada fila tiene: días, utilización %, tarifa piso neta, tarifas neta y de lista y facturación necesaria por margen (con el tramo de esos días; se omiten los márgenes con margen + t ≥ 100), costo y, si hay tarifa comercial, facturación, resultado (después de impuestos sobre la facturación), margen y descuento del tramo. Marca la fila de la actividad estimada (`isEstimate`) y las que superan los días disponibles (`exceedsAvailability`).

Ejemplo (caso de referencia: fijos 30.000.000, variable 1.000.000/día, tarifa 4.000.000/día, sin reglas):

| Días | Utilización | Tarifa piso | Tarifa margen 10 % | Facturación | Costo | Resultado |
|---:|---:|---:|---:|---:|---:|---:|
| 5 | 16,67 % | 7.000.000 | 7.777.778 | 20.000.000 | 35.000.000 | −15.000.000 |
| 8 | 26,67 % | 4.750.000 | 5.277.778 | 32.000.000 | 38.000.000 | −6.000.000 |
| 10 | 33,33 % | 4.000.000 | 4.444.444 | 40.000.000 | 40.000.000 | 0 |
| 15 | 50,00 % | 3.000.000 | 3.333.333 | 60.000.000 | 45.000.000 | 15.000.000 |
| 20 | 66,67 % | 2.500.000 | 2.777.778 | 80.000.000 | 50.000.000 | 30.000.000 |

## 17. Sensibilidad, escenarios y comparador de modelos

Archivo: `js/engines/scenario-engine.js`.

### Sensibilidad (`applySensitivity`, `runSensitivity`, `sensitivityTable`)

Regla clave: **la tarifa comercial se mantiene fija** (la del caso base, vía `listRateOverride`) para ver el impacto real de cada variable. Si el caso base no tiene tarifa, el escenario usa su propia tarifa sugerida.

| Variable (`SENSITIVITY_VARIABLES`) | Qué modifica (sobre una copia de la cotización) |
|---|---|
| `salariesPct` | básico y adicionales × (1 + Δ%) (no los conceptos no remunerativos) |
| `fuelPct` | precio del combustible × (1 + Δ%) |
| `materialsPct` | costo unitario de materiales y otros costos de categoría materiales × (1 + Δ%) |
| `activityPct` | sólo si Δ ≠ 0: días activos × (1 + Δ%), con tope en `max(días disponibles, días activos base)` (nunca recorta una base que ya supera los disponibles). Con Δ = 0 los días activos no se tocan |
| `paymentTermDays` | plazo de cobro + Δ días (mínimo 0) |
| `commercialDiscountPct` | descuento comercial + Δ puntos (entre 0 y 100) |

El factor nunca es negativo: `max(0, 1 + Δ%)`. Rangos de los sliders: `SENSITIVITY_RANGES` en `js/config.js`. Los días disponibles son los mismos que usa el motor (0 o inválido → 30).

**Sin variaciones, el escenario es idéntico a la base**, aun si los días activos superan los disponibles. Ejemplo (caso de referencia con 35 días activos y 30 disponibles): `runSensitivity(q, {})` da Δ resultado = 0 (antes recortaba a 30 días y daba −10.000.000); con +20 % de actividad los días siguen en 35 (tope = max(30, 35)); con −20 % bajan a 28; el escenario optimista (+25 %) da el mismo resultado que la base (70.000.000), nunca menos.

- `runSensitivity(quote, deltas)` devuelve el caso base, el caso sensibilizado (costo total, tarifa piso, tarifa objetivo, facturación, resultado, margen, break-even, días para margen objetivo, utilización, tarifa efectiva) y la diferencia de cada indicador.
- `sensitivityTable(quote)` (tipo tornado) mueve cada variable por separado, hacia abajo y hacia arriba (por defecto ±10 % salarios, combustible y materiales; ±20 % actividad; ±30 días de plazo; ±5 puntos de descuento, omitiendo el descuento negativo si el del caso base es 0) y reporta los indicadores de cada variante y la variación del resultado.

### Escenarios (`runScenarios`)

Pesimista / base / optimista con `settings.scenarios` o `DEFAULT_SCENARIOS`:

| Escenario | Actividad | Salarios | Combustible | Materiales | Plazo de cobro |
|---|---:|---:|---:|---:|---:|
| Pesimista | −25 % | +10 % | +10 % | +10 % | +30 días |
| Base | — | — | — | — | — |
| Optimista | +25 % | −5 % | −5 % | −5 % | +0 días |

Cada escenario informa costo total, facturación, resultado, margen, utilización, tarifa efectiva por día activo (facturación / días activos), break-even y días para margen objetivo, con la tarifa comercial del caso base.

### Comparador de modelos comerciales (`compareCommercialModels`)

Compara cuatro formas de cobrar el mismo servicio (tarifa por día). Requiere actividad estimada `De > 0`, margen objetivo válido y margen + t < 100 (si no, devuelve `models: []` con el motivo). Con `k = 1 − margen − t`, `C(D)` = costo total con D días, `Fijos = C(0)`, `v` = costo variable por día y `Dp = max(0, De × (1 + actividad pesimista%))` (por defecto −25 %), cada modelo se **calibra** para lograr el margen objetivo con la actividad estimada **después de impuestos sobre la facturación** (`resultado(D) = R(D) × (1 − t) − C(D)`):

| Modelo | Facturación R(D) | Calibración |
|---|---|---|
| Sólo tarifa por día | `p × D` | `p = C(De) / (k × De)` |
| Fee de disponibilidad + tarifa por día | `Fee × factorMeses(D) + q × D` | `Fee = Fijos / k`, `q = v / k` |
| Mínimo garantizado + tarifa por día | `max(G × factorMeses(D), p × D)` | `G = Fijos / (1 − t)` (cubre los fijos después de impuestos) |
| Paquete mensual + excedentes | `Paquete + p × max(0, D − De)` | `Paquete = C(De) / k` |

El fee y el mínimo garantizado son montos mensuales: igual que los costos fijos (§1) y que `computeRevenue` (§12), se multiplican por `factorMeses(D)` cuando los días superan los disponibles. Así `R(D) = C(D) / k` también con `De` mayor a los días disponibles y los cuatro modelos logran el margen objetivo con la actividad estimada (ejemplo: caso de referencia con De = 35 y 30 disponibles → los 4 modelos dan margen 10 % y facturan ≈ 77.777.778; antes "Fee + tarifa" daba 3,08 %).

Para cada modelo: ingreso, resultado y margen esperados (con `De`), ingreso, resultado y margen pesimistas (con `Dp`), **ingreso mínimo asegurado** = R(0), break-even con el algoritmo numérico (§15, con el resultado después de impuestos) y **riesgo**: alto si el resultado pesimista es negativo; medio si el margen pesimista es menor a la mitad del objetivo; bajo en otro caso. El comparador usa una facturación simplificada (sin tramos, fees ni descuentos de la cotización) para comparar los modelos entre sí.

Ejemplo (caso de referencia, margen 10 %, sin impuestos, De = 8, Dp = 6): `p ≈ 5.277.778`, `Fee ≈ 33.333.333` + `q ≈ 1.111.111`, `G = 30.000.000`, `Paquete ≈ 42.222.222`. Todos facturan ≈ 42.222.222 con 8 días; break-even ≈ 7,01 días para "sólo tarifa" y "mínimo garantizado" (riesgo alto) y 0 días para "fee + tarifa" y "paquete" (riesgo bajo). Con t = 10 % y De = 10: `p = 5.000.000`, `G ≈ 33.333.333`; los cuatro modelos facturan 50.000.000 y dejan 5.000.000 (10 %).

**Por cantidad o por evento ($/m³, $/viaje, $/unidad — PLAN-2026-010).** Con unidad de facturación por cantidad o evento (§12.1) los cuatro modelos son los mismos, con la misma facturación R(D) y la misma calibración, pero sus parámetros se expresan en la unidad comercial con `u` = unidades facturables por día de trabajo: "Sólo tarifa por m³" (`p / u`), "Abono de disponibilidad + tarifa por m³" (`q / u`), "Facturación mínima mensual (take-or-pay) + tarifa por m³" y "Paquete mensual con m³ incluidos + excedente" (`De × u` incluidos). El break-even se informa también en la unidad (`días × u`). Mismos ingresos y resultados que por día (test COT-0009: 2.400 m³ = 20 días × 120 m³). Sin rendimiento por día no se arman modelos (se pide cargarlo).

La sensibilidad y los escenarios conservan los impuestos de la cotización: con la tarifa fija, los impuestos se recalculan sobre la facturación de cada escenario (`billingTaxes` en cada fila).

## 18. Redondeos y precisión

Archivo: `js/core/money.js` (cálculo) y `js/core/format.js` (presentación).

| Función | Uso | Precisión |
|---|---|---|
| `roundMoney` | montos | 2 decimales |
| `roundRate` | tarifas y costos unitarios ($/hora, $/km, $/L) | 4 decimales |
| `roundPercentage` | porcentajes en puntos | 2 decimales |
| `roundDays` | días | 2 decimales |
| `roundTo` | base de las anteriores | "half away from zero", robusto a errores binarios (1,005 → 1,01) |
| `ceilTolerant` | días enteros | `ceil(x − 1e-9)` |
| `roundUpToStep` | redondeo comercial | múltiplo superior de un paso |
| `roundPercentagesToTotal` | incidencias de la EECC | mayor resto, suma exacta 100 |
| `safeDivide` | divisiones | divisor 0 o no finito → `null` (o el fallback indicado) |

- **Valor interno vs valor mostrado:** los motores nunca redondean resultados intermedios. `formatMoney` muestra montos sin decimales (redondeando `roundMoney`), `formatValue(v, 'money2')` con 2 decimales, `formatValue(v, 'rate')` 2 decimales si el valor es menor a 100, `formatPercent` 2 decimales y `formatDays` hasta 2 decimales.
- **Paso del redondeo comercial acotado al 1 % (servicios, auditoría 2026-11):** la tarifa sugerida se redondea hacia arriba con el paso de "Redondeo comercial" (por defecto $ 1.000), pero si ese paso es más del 1 % de la tarifa objetivo se usa la mayor potencia de 10 que no lo supera (`effectiveRoundingStep`, `suggestedRateRound` en `js/engines/pricing-engine.js`). Antes → después: 100,23 $/kg → 1.000 $/kg (+898 %) pasa a **101 $/kg**; 8.474 $/m → 9.000 pasa a **8.480**; 134,61 $/ton-km → 1.000 pasa a **135**. Tarifas de $ 100.000 o más no cambian. Productos: sin cambios (el paso lo elige la persona y se respeta).
- **Tarifas mínimas hacia arriba:** `formatMoneyCeil(v)` (o `formatValue(v, 'moneyCeil')`) muestra sin decimales redondeando **hacia arriba** (`ceil(v − 1e-9)`): 4.444.444,44 → $ 4.444.445; 2.258.948,79 → $ 2.258.949; 2.259.000 → $ 2.259.000. Se usa para piso, objetivo y sugerida, para que la cifra que se ve nunca quede debajo del mínimo (misma regla que el redondeo comercial: nunca baja el margen).
- **Números ingresados por el usuario:** `parseDecimalInput` (`js/core/validation.js`) interpreta el formato argentino: punto = miles, coma = decimal. `"1.800.000"` → 1.800.000; `"1.800.000,50"` y `"1800000,50"` → 1.800.000,5; `"8,5"` y `"8.5"` → 8,5; `"1.800"` → 1.800 (un punto seguido de grupos de 3 dígitos es separador de miles); `"$ 250.000"` → 250.000 (se ignoran `$`, `%` y espacios). Formatos ambiguos o inválidos (`"1,234.56"`, `"1.2.3"`, `"1e5"`) → error "Ingresá un número válido (usá coma para decimales y punto para miles, p. ej. 1.800.000,50)". Los campos muestran el valor guardado con coma decimal y sin separador de miles (`numberToInputText`), para que se vuelva a leer igual.
- Tolerancia numérica de los motores: `NUMERIC_EPSILON = 1e-9` (`js/config.js`).
- Cualquier valor no finito se muestra como "—" (`EMPTY`).

## 19. Cost Completeness Score

Archivo: `js/engines/completeness-engine.js` (`evaluateCompleteness`). Reglas determinísticas con peso y estado:

| Estado | Color | Aporta |
|---|---|---|
| `ok` | verde | 100 % del peso |
| `warning` | naranja | 50 % del peso |
| `missing` | rojo | 0 |
| no aplica | — | no participa |

```
score % = Σ peso obtenido / Σ peso aplicable × 100
```

| # | Regla (`id`) | Aplica cuando | Peso | Estado |
|---|---|---|---:|---|
| 1 | `modality` | siempre | 2 | ok si el tipo de servicio y la modalidad son válidos; si no, rojo |
| 2 | `rate` | modalidad "Conozco la tarifa" | 2 | ok si tarifa > 0; si no, rojo |
| 3 | `utilization` | on-call o "Conozco la actividad"; por cantidad o evento; cobro por hora | 2 | ok si días activos > 0 (por cantidad: cantidad del mes > 0 y, si es cantidad, cantidad por día > 0); **cobro por hora** (Test Lab, PLAN-2026-013): también horas por día > 0 (sin horas no hay unidades facturables), aun con "Ya tengo la tarifa"; si no, rojo. `focus` al dato que falta (días, cantidad del mes, cantidad por día u horas) |
| 4 | `labor` | tipo distinto de "Equipo sin operador"; **o** cualquier tipo con un puesto usado sin básico | 2 | ok si alguna línea tiene básico > 0 y posiciones > 0; si no, rojo. **Puesto usado sin sueldo (ECO-01, AUD-T1 H-03):** si alguna línea con posiciones > 0 tiene el básico vacío o ≤ 0, rojo y **crítico** (`critical: true`), con el nombre de cada puesto, `focus` a su básico y `targets` a cada línea. Vale también para "Equipo sin operador" si se cargó un puesto con posiciones. No se inventa ningún sueldo; un puesto con 0 posiciones no se usa y no se marca. No hay excepciones: un puesto que no se paga no se carga con posiciones |
| 5 | `relief` | servicio permanente, u on-call 24/7, con personal cargado; o on call con **guardia activa** y horas de guardia (2026-11) | 1 | **Guardia activa**: horas por posición = días disponibles × horas de guardia por día (24 con 24/7); cada línea con posiciones y horas normales cubre personas por posición × (horas normales + extra por mes). Naranja si no alcanza, con las personas por posición que hacen falta (horas ÷ horas normales, más francos y vacaciones) y `focus` a la nómina; ok si alcanza. Con guardia activa no se evalúa `labor_hours`. **Guardia pasiva**: ok (se rota quién está de guardia). **Sin tipo**: ok si todas las líneas tienen más de 1 persona por posición; si no, naranja. Nunca cambia el costo |
| 5b | `labor_hours` (PLAN-2026-014; tanda A 2026-11) | días de trabajo y horas por día > 0 (las de la actividad o las del puesto), y alguna línea con posiciones y horas normales que no cubre `D × H` (con D > disponibles, las horas por mes × `monthsFactor`, §3) | 1 | **sólo aparece en ese caso** (las demás cotizaciones no cambian de puntaje): naranja "La operación requiere más horas de cobertura que las horas cargadas para este puesto. Revisá dotación, turnos y/o horas extra." con el cálculo del mes y las horas que faltan, `focus` a "Personas por posición" y `targets` a cada línea. Nunca agrega horas extra ni personas (§3) |
| 5c | `availability_window` (franja horaria, 2026-11) | on call con disponibilidad "Franja horaria", horas de guardia por día > 0 y horas trabajadas por día con llamado (`hoursPerActiveDay`) mayores que la franja | 1 | **sólo aparece en ese caso**: naranja con las horas que quedan fuera de horario por día y que se cobran en "Adicionales"; `focus` a las horas trabajadas. Las horas de guardia (`availabilityHoursPerDay`, 24 con 24/7) no mueven costo ni facturación: se facturan las horas trabajadas |
| 6 | `equipment_cost` | tipo con equipos (on-call, equipo con/sin operador, transporte) o hay equipos | 2 | ok si hay equipos y todos tienen costo: los propios reposición > 0 y vida útil > 0, los externos tarifa > 0; si no, rojo. `focus` al dato que falta de la primera línea que nombra el mensaje (reposición, vida útil o tarifa del proveedor); sin equipos cargados no hay campo y el botón lleva al paso |
| 7 | `fuel` | hay equipos o vehículos de traslado | 2 | **sólo cuenta lo que consume combustible a nuestro cargo** (PLAN-2026-012): equipos propios, externos con combustible NO incluido (por hora o por km), movilización por sus medios que paga combustible y vehículos de apoyo. Si no hay ninguno → ok "No aplica" (un externo con combustible incluido no pide consumo); provisto por el cliente → ok sin costo; rojo sin responsable, sin precio, sin consumo (o, por km, sin km: con "Sin traslados" el pendiente lo dice y lleva a esa opción; sin distancia, a la distancia; sin viajes, a los viajes); naranja si el precio es el ILUSTRATIVO por defecto; **rojo** si es ILUSTRATIVO en una cotización real **nueva** (`fuel.requiresConfirmation`, PLAN-2026-014 / LAB-D7: "confirmalo («Es mi precio vigente») o cargá tu precio actual", con el valor y su base). Un equipo propio marcado **"No usa combustible"** no consume (LAB-D5). El pendiente trae `focus` (el campo exacto) y se muestra en el paso de ese campo |
| 8 | `materials` | siempre | 1 / 2 | "no usa materiales" → ok (1); sin líneas → naranja (1); con líneas → ok si todas tienen responsable, si no rojo (2); con responsable, una línea que pagamos con precio y cantidad 0 (o al revés) → **naranja** "no suma costo", con `focus` a su cantidad o precio (Test Lab) |
| 9 | `logistics` | siempre | 1 / 2 | "sin traslados" → ok (1); si no, ok si distancia > 0 y algo se mueve (un vehículo con cantidad > 0, un equipo con movilización por sus medios / transportado / con apoyo, o un externo con movilización incluida); si no, rojo (2) |
| 9b | `mobility` (v3) | hay equipos y traslados | 1 | ok si cada equipo tiene definido cómo llega (o el externo la incluye) y no hay avisos de transporte; si no, naranja ("¿Quién maneja?" es opcional y no cuenta, V-22). Desde la tanda A 2026-11 también es naranja si un equipo por sus propios medios que paga su combustible en ruta no tiene consumo en ruta (A-14: "Falta el consumo en ruta de …: el combustible del traslado queda en 0", `focus` a sus L/100 km; no se pide si el combustible lo provee el cliente) o si un equipo "lo transporta otro" tiene neumáticos por km y no está marcado "Va enganchado y rueda" (A-3, `focus` a esa casilla). Con **"Sin traslados"** y un equipo que viaja por sus medios o con vehículo de apoyo (Test Lab): naranja "esa movilización no se suma", con `focus` a "Sin traslados" |
| 9c | `external_terms` (v3) | hay equipos externos | 1 | rojo si falta la alícuota de IVA cuando no es recuperable (o la parte recuperable si es parcial); naranja si no se definió si el IVA es recuperable, si no se definió si la tarifa incluye combustible u operador, si una tarifa global no tiene meses de contrato (se toma 1 mes); no aplica en precio cerrado, donde el global es por obra, si la oferta del proveedor venció antes de la fecha de la oferta o no tiene vigencia; si no, ok |
| 9c' | `external_route` (PLAN-2026-012) | un externo por km o por viaje, con tarifa y sin mínimo, en una cotización sin km / viajes ("Sin traslados", sin distancia o sin viajes) | 2 | **rojo y crítico**: "Falta definir la ruta/distancia para calcular este proveedor." (antes era parte de 9c, peso 1, sólo "revisar"); `focus` al campo de la ruta; la línea dice "Falta la ruta" en lugar de $ 0 |
| 9c'' | `external_hours` (Test Lab, PLAN-2026-013) | un externo por hora, con tarifa, cantidad > 0 y sin mínimo, con 0 horas por día (las de su línea, o las de la actividad si la línea las hereda) | 2 | **rojo y crítico**: su tarifa no se puede calcular (nunca es un $ 0 válido); `focus` a las horas de la línea o de la actividad |
| 9c'''' | `external_unit_trips` (ECO-01, AUD-T1 H-01) | un externo "Por salida" (unidad `activation`) con tarifa y cantidad > 0, en una ruta con **más de 1 viaje por llamado**, sin una confirmación vigente (`externalUnitConfirmed` igual al supuesto actual, §4.1) | 2 | **sólo aparece en ese caso** (las demás cotizaciones no cambian de puntaje): rojo, **crítico** y **no confiable** "Unidad del proveedor": la tarifa se paga una vez por salida; el mensaje nombra salidas por mes, viajes por salida, viajes del mes y el equivalente por viaje, y ofrece "Por viaje completo (ida y vuelta)" / "Por tramo" o confirmar "Sí, cobra por salida". **Amarillo** (`warning`, ni crítico ni no confiable; tanda B 2026-11, H-04) si todas esas líneas tienen la movilización incluida o los viajes de la ruta son de vehículos propios y para el externo se eligió explícitamente cómo llega (transportado, vehículo de apoyo o sin movilización; sin ese dato o yendo por sus medios sigue crítico) (§4.1). Con una confirmación vencida empieza con "La confirmación anterior … ya no vale: cambió …". `focus` a la unidad de la línea, `targets` a cada línea. No cambia la fórmula |
| 9c''' | `route_consistency` (Test Lab) | unidad "viaje" o "km" | 1 | naranja si se cobran viajes o km con "Sin traslados" (`focus` a esa opción), o si con la unidad "km" se facturan **más** km que los que recorre la ruta (llamados × viajes por llamado × km por viaje): los costos por km quedarían cortos (`focus` a "Viajes por …", el rótulo con el nombre de la activación de la cotización: "Viajes por salida" en transporte). Una ruta con más km que los facturados (vuelta vacía) no se avisa. No se deriva (decisión del dueño) |
| 9d | `duplicates` (v3) | hay equipos | 1 | naranja si un externo incluye operador y además tiene uno de Personal asignado, si un equipo que va por sus propios medios también figura como vehículo de la logística auxiliar, o si un externo cuya movilización cobra el proveedor aparte además va "por sus propios medios"; si no, ok |
| 9e | `economic_base` (v3) | hay valores con costo | 1 | naranja si algún valor no tiene fecha base; si no, ok. Desde la tanda A 2026-11 (A-13) el pendiente va al paso del primer valor sin fecha (Personal, Equipos, Materiales, Movilización y viajes para el combustible, o Contrato para un tipo de cambio) con `focus` a su mes (`<ruta>.period`) |
| 9f | `base_age` (v3) | algún valor con base | 1 | naranja si hay bases de más de 6 meses antes de la oferta o bases distintas (§6.2); si no, ok |
| 9g | `currency` (v3) | hay valores en otra moneda o sin moneda | 2 | rojo si falta el tipo de cambio (el valor no se suma); naranja si hay valores sin moneda; si no, ok |
| 10 | `structure` | siempre | 1 | ok si el % (métodos porcentuales) o el monto es > 0; si no, naranja |
| 11 | `payment_term` | siempre | 2 | ok si el plazo de cobro está definido (número, incluido 0); si está vacío o `null`, rojo (`focus` al plazo) |
| 12 | `contingency` | siempre | 1 | ok si la contingencia total > 0; si no, naranja |
| 13 | `margin` | siempre | 2 | rojo si está vacío, es inválido (≥ 100 %, negativo o no numérico) o margen + impuestos sobre la facturación ≥ 100 %; naranja si es 0; ok si es > 0 (`focus` al margen cuando no está ok) |
| 13b | `billing_taxes` | siempre | 1 | ok si están definidos (un % total, algún renglón del detalle —incluso 0 %— o "No incluir impuestos sobre la facturación en esta cotización"); naranja si están sin definir ("la tarifa piso no los incluye"); rojo si hay un % inválido |
| 13c | `monthly_fee_overlap` (ECO-01, AUD-T1 H-02) | tarifa en $/mes y abono de disponibilidad > 0 | 2 | **sólo aparece en ese caso**: rojo y **crítico** "Dos abonos por mes": con tarifa conocida nombra la tarifa, el abono y la suma (`$ 25.000.000 + $ 25.000.000 = $ 50.000.000 por mes, de lista`); en modo "calculá", que la sugerida ya descuenta el abono. `focus` al abono de disponibilidad. No cambia la fórmula (§12.0) |
| 14 | `standby` | on-call | 1 | ok si hay tarifa de standby o se marcó "no aplica"; si no, naranja |

**Severidad (PLAN-2026-010, no cambia el puntaje).** Cada pendiente trae `severity`: `critical` si falta algo que cambia el costo o el precio (`equipment_cost`, `external_route`, `external_hours`, `currency`, `utilization`, `rate`, `margin` o —desde ECO-01— `monthly_fee_overlap` y `external_unit_trips` en rojo: por ejemplo un externo sin tarifa, que se nombra en el mensaje y en `targets`), también cuando la regla lo marca en su ítem (`critical: true`: `labor` con un puesto usado sin sueldo básico, ECO-01), `review` para el resto. `critical` y `review` cuentan cuántos hay; si suman más de 0 el resultado muestra arriba **"BORRADOR — revisar N puntos antes de usar esta tarifa"**. **Resultado no confiable (ECO-01):** los pendientes con `unreliable: true` (`monthly_fee_overlap`, `external_unit_trips` y `labor` con un puesto usado sin sueldo) son los que dejan números a la vista que **no son reales** (facturación duplicada, costo de un proveedor o de un puesto de menos); `unreliable` cuenta cuántos hay. Con alguno, el aviso de arriba del Resultado —que va antes del costo, la tarifa y el margen, a la vista y en el PDF— dice **"RESULTADO NO CONFIABLE — NO UTILIZAR ESTA TARIFA"** con la causa primero, y el margen, el cálculo de días / equilibrio y el resumen en vivo del editor dicen "NO CONFIABLE (…)" en lugar de "Ganás…". Las cifras no cambian. Aparte, `notices` lleva avisos **informativos** que no restan puntaje ni son pendientes (por ejemplo, un equipo propio sin costo de capital: "RATEOS no está imputando rendimiento ni costo del dinero invertido en este equipo"). Con estructura desglosada (§7), `structure` está ok si algún rubro tiene valor.

**Botones al campo exacto (PLAN-2026-012).** Un pendiente con `focus` lleva a `#/cotizaciones/<id>/<paso>?campo=<ruta>` y el editor enfoca ese campo (ruta validada por lista blanca); el combustible sin campo exacto no muestra botón. Avisos informativos nuevos: viajes físicos derivados con un dato anterior de viajes por salida distinto, y recurso compartido con el resto de su costo fijo sin cubrir. PLAN-2026-014 agrega el aviso informativo **menos de una salida por mes** (`activations_below_one`, §2.1: salidas promedio, costeadas y efecto del redondeo, con botón a la casilla) y el pendiente `labor_hours` (5b). COT-0010 / COT-0011 pasan de **92 % a 100 %** sin inventar consumo.

**Avisos informativos de la tanda A 2026-11 (A-15; no restan puntaje ni son pendientes, nunca cambian un número):**
- `fixed_costs_absorbed` (lo arma `fixedCostsAbsorbedNotice` en `computeQuote`, porque necesita el modelo de costos): en **precio cerrado**, o con **menos días de trabajo que los disponibles** fuera de fijo mensual (el abono cubre el mes por definición), "Este precio absorbe $ X de costos fijos del mes (sueldos … + tenencia de equipos propios …) del personal y los equipos asignados al 100 % (o compartidos sin un % válido). Si también hacen otros trabajos, elegí «No, también hacen otros trabajos» en «Cómo se cobra»." (V-01, 2026-11; fuera de precio cerrado no se emite si la dedicación propuesta, `proposeServiceShares`, da 100 % para todas esas líneas: el servicio ya les ocupa el mes entero) `X = Σ fijo del mes de las líneas de personal con posiciones y equipos propios no compartidos (dedicada, reservado, compartida sin % válido o sin dato; el personal "contratado para este servicio" queda afuera porque no trabaja en otras obras) × monthsFactor`. **Nunca se aplica un % solo** (AGENTS §5.1). `focus` a la asignación de la primera línea.
- `labor_fractional_headcount`: posiciones × personas por posición no entero (tolerancia 0,01: 3 × 1,6667 son 5): "Cargaste 4,5 personas en …; ¿cuántas hay en nómina?". El costo se calcula con lo cargado; `focus` a "Personas por posición".
- `materials_per_unit_hint` (tanda B 2026-11, B-2): cobrando por cantidad, un material "por día" (con costo) cuya cantidad (> 1) es igual a las unidades por día: "¿Es por válvula? … elegí «Por unidad producida»". Nunca se convierte solo; `focus` a "¿Cada cuánto se consume?".
- `closed_single_trip`: precio cerrado con más de 1 día por trabajo, ruta con distancia y 1 viaje por trabajo: "¿La cuadrilla vuelve a la base cada día?". `focus` a los viajes por trabajo.

**Test Lab (PLAN-2026-013).** La tarifa conocida, la actividad, el plazo de cobro, el margen y el costo de equipos también traen `focus`, y dentro de cada paso "Ir al campo" usa el campo que indica el motor. Los avisos citan el rótulo del campo tal como se ve ("Horas trabajadas por día activo", "Viajes por salida", "Sin traslados"); desde PLAN-2026-014 los rótulos que nombran la activación salen de la misma función que arma el campo (`activationFieldLabels`). Dos avisos informativos nuevos (no restan puntaje): **puesto con sueldo y 0 posiciones** (`labor_no_positions`, "no suma costo", `focus` a sus posiciones) y **"el servicio no usa materiales" con materiales cargados** (`materials_ignored`, "no se suman al costo"). `validateQuote` valida además los materiales (cantidad ≥ 0, costo ≥ 0, merma y logística 0–100 %, markup de reventa 0–1000 %; salvo con "El servicio no usa materiales", donde las líneas no se ven ni se suman) y el monto de otros costos (≥ 0), con las mismas reglas que sus campos. Nada de esto cambia un costo ni un precio: cambia qué se marca como pendiente (y por lo tanto el puntaje de las cotizaciones afectadas).

Los pendientes (`pending`) se ordenan críticos primero y después rojos. Ejemplos: demo Hidrogrúa **94,44 %** (pendientes en naranja: relevos, impuestos sobre la facturación y standby; con v3 suma las reglas de movilización, duplicados, base y antigüedad en verde: antes 93,48 %); caso de referencia **76,67 %** (personal en rojo; estructura, contingencia e impuestos sobre la facturación en naranja).

**Efecto de borde de la regla `billing_taxes` (PLAN-2026-002).** Agrega peso 1 a todas las cotizaciones. Una cotización con impuestos sin definir suma 0,5 de 1: si su puntaje era mayor a 50 % **baja un poco** (demo 95,45 % → 93,48 %; caso de referencia 78,57 % → 76,67 %) y si era menor **sube un poco** (cotización en blanco 33,33 % → 34,21 %). Una cotización que estaba apenas arriba de 85 % puede pasar de verde a naranja, o apenas arriba de 60 % pasar a "con riesgo" (`incomplete`/`atRisk`), hasta que se definan los impuestos o se elija "No incluir impuestos sobre la facturación en esta cotización". Los números económicos no cambian.

**Colores del puntaje** (`completenessTone`, `js/engines/completeness-engine.js`), iguales en el editor, el resultado y el listado: **verde ≥ 85 %** (`COMPLETENESS_GREEN_THRESHOLD`), **naranja ≥ 60 %**, **rojo < 60 %** (`COMPLETENESS_RISK_THRESHOLD`, el mismo límite que marca `incomplete` y `atRisk`, §20).

**Defaults ILUSTRATIVOS no cuentan como definidos.** Un valor que nadie cargó no puede dar un ítem en verde. Al crear una cotización en blanco con la configuración ILUSTRATIVA de la demo (`settings.illustrative = true`, ver `createEmptyQuote` en `js/domain/quote-factory.js`):

| Dato | Cotización nueva | Regla |
|---|---|---|
| Días activos (`activity.activeDaysPerMonth`) | `null` (siempre, también con configuración propia) | `utilization` en rojo |
| Plazo de cobro (`finance.paymentTermDays`) | `null` | `payment_term` en rojo |
| Contingencia general (`risk.generalPct`) | 0 | `contingency` en naranja |
| Precio del combustible (`fuel.pricePerLiter`) | el de la configuración, con `fuel.illustrative = true` y `fuel.requiresConfirmation = true` (PLAN-2026-014) | `fuel` en **rojo** hasta confirmarlo o reemplazarlo (si hay equipos o vehículos que lo consumen). Las cotizaciones anteriores —sin `requiresConfirmation`— y la demo siguen en naranja: no se modifican |
| Margen objetivo (`pricing.targetMarginPct`) | el de la configuración (10 % en la demo) | `margin` en verde |
| Impuestos sobre la facturación (`billingTaxes`) | los de la empresa (`settings.defaultBillingTaxes`) si ya los decidió, aun con configuración de demostración; si no, sin definir | `billing_taxes` en naranja si quedan sin definir |

Con una configuración propia (`settings.illustrative !== true`), el plazo y la contingencia toman los valores de la configuración y el combustible no queda marcado. Las plantillas pueden traer sus propios valores (por ejemplo, la plantilla Hidrogrúa por día carga 8 días activos y 90 días de plazo). Ejemplo: una cotización en blanco con la configuración demo da **34,21 %** (rojos: actividad, personal, equipos, logística y plazo de pago; naranjas: materiales, estructura, contingencia, impuestos sobre la facturación y standby).

## 20. Indicadores y alertas

`computeQuote(quote, { settings })` devuelve `kpis` con, entre otros: días activos, utilización, costo total, fijos, variables, costo por día activo, tarifas piso/objetivo/sugerida/comercial (neta y de lista), facturación, resultado, margen, markup, break-even y días para margen objetivo (exactos y enteros), completitud, costo financiero, impacto financiero en margen, capital de trabajo, costo logístico mensual e incidencia.

Desde PLAN-2026-002 también: `billingTaxPct` (t usado), `billingTaxesDefined`, `billingTaxesInvalid`, `billingTaxes` (impuestos sobre la facturación del mes, en $), `targetMarginInvalid`, `targetMarkupPct` (markup del objetivo, (m + t) / (1 − m − t)), `targetProfitOnCostPct` (ganancia sobre el costo del objetivo, m / (1 − m − t)), `profitOnCostPct` (resultado / costo con la tarifa cotizada) y `priceToCostMultiplier` (facturación / costo del mes). `result.billingTaxInfo` trae la configuración normalizada y su estado; `traces.billingTaxes`, la traza. Invariante (tests): **facturación = costo + impuestos sobre la facturación + resultado** en la estimación y en cada fila de la matriz.

**Externos del mes: costo, caja y crédito fiscal** (`externalMonthly`, `externalCashMonthly`, `externalTaxCreditMonthly`, recuadro de externos del Resultado). Suman la tarifa y la movilización de los proveedores; el combustible no incluido en la tarifa va a "Combustible" (§4.1). Con "Cada salida se cuenta completa" (§2.1), el ajuste por las salidas que se pagan enteras usa las mismas líneas (Test Lab LAB-F1, PLAN-2026-013: antes sumaba también el combustible por km del proveedor y el indicador quedaba más alto que la fila "Equipos y servicios externos" de la EECC). Ejemplo: COT-0011 con 13 viajes, salidas completas y combustible del proveedor a nuestro cargo (35 L/100 km): externos **$ 9.100.000** = fila de la EECC (antes $ 9.205.000) y caja **$ 11.011.000** = 9.100.000 × 1,21 (antes $ 11.116.000). El costo total ($ 16.101.897,55) y la sugerida ($ 1.458.000) no cambian.

**Margen y markup de la cotización sólo con tarifa comercial.** `kpis.marginPct` y `kpis.markupPct` son `null` si no hay tarifa comercial (`commercialSource = 'none'`), aunque haya otros ingresos (fee, standby, call-out). Ejemplo: caso de referencia en "Conozco la tarifa" sin tarifa y con fee de disponibilidad 6.000.000/mes → facturación 6.000.000, margen y markup `null` (antes figuraba un margen de −533,33 % que entraba al promedio del dashboard). La facturación y el resultado se siguen informando.

| Alerta | Regla |
|---|---|
| `belowFloorRate` | hay tarifa y la tarifa neta comercial < tarifa piso neta (tolerancia 1e-6). Informativo: la tarifa sola no cubre el costo |
| `belowFloor` ("bajo piso: perdés dinero") | `belowFloorRate` **y** resultado del mes < 0 |
| `belowTarget` | hay tarifa, el margen objetivo es válido y el margen < margen objetivo |
| `incomplete` | completitud < `COMPLETENESS_RISK_THRESHOLD` (60 %) |
| `atRisk` | sin tarifa, **o** margen objetivo inválido (incluido margen + t ≥ 100), **o** resultado < 0, **o** margen < objetivo, **o** completitud < 60 % |

Con impuestos sobre la facturación, una tarifa que cubre el costo pero no los impuestos **pierde plata**: es `belowFloor`. Ejemplo sintético: fijos 30.000.000, variable 1.000.000/día, 10 días, tarifa 4.200.000/día → sin impuestos gana 2.000.000; con t = 10 % paga 4.200.000 de impuestos y pierde 2.200.000 (la piso es 4.444.444,44).

**`belowFloor` vs `belowFloorRate`.** La tarifa piso no cuenta el mínimo garantizado (§13), así que una tarifa neta debajo del piso no siempre implica pérdida: si un mínimo garantizado cubre la diferencia, el mes da ganancia. Ejemplo: caso de referencia + mínimo garantizado 40.000.000/mes, tarifa 4.000.000/día, 8 días → facturación 40.000.000, costo 38.000.000, resultado **+2.000.000** (margen 5 %), break-even 0 días: `belowFloorRate = true` (la tarifa está debajo del piso de 4.750.000) pero `belowFloor = false` (no se pierde dinero con esa actividad; sí hay riesgo si la actividad cambia, y `atRisk` es `true` porque el margen queda debajo del objetivo). En el caso de referencia sin mínimo (resultado −6.000.000) ambas son `true`.

El Dashboard (`QuoteService.dashboardStats`) suma sólo cotizaciones activas (`ACTIVE_QUOTE_STATUSES`: borrador, enviada, ganada): valor total cotizado (Σ facturación mensual finita), margen promedio (promedio simple de los márgenes finitos: las cotizaciones sin tarifa comercial, con margen `null`, no entran), cotizaciones con riesgo (`atRisk`) y servicios bajo piso (`belowFloor`). Si una cotización guardada no se puede calcular, su resumen es `{ error: true, atRisk: true, belowFloor: false, marginPct: null, … }`: cuenta como "con riesgo" y no rompe el dashboard ni el listado.

## 21. Casos extremos

| Caso | Tratamiento |
|---|---|
| 0 días activos | `Costo(0) = F`; costo por día y tarifas necesarias `null` ("—") porque no hay unidades; la traza de tarifa piso lo explica; activaciones 0. |
| Días activos > días disponibles | `factorMeses > 1` (prorrateo de fijos, y también del fee de disponibilidad, el standby y el mínimo garantizado); filas marcadas `exceedsAvailability`; `validateQuote` advierte utilización > 100 %. La sensibilidad sin variaciones no cambia la base y el comparador de modelos prorratea fee y mínimo igual que los fijos (§17). |
| Actividad sin cargar (`activeDaysPerMonth = null`) | Se calcula con 0 días (ver fila siguiente) y el Cost Completeness Score marca la actividad en rojo. |
| Utilización 100 % | `D = días disponibles`, factor 1. |
| Utilización cercana a 0 | Tarifas muy altas pero finitas; en 0 son `null`. |
| Días disponibles 0, vacío o negativo | Se usan 30; `validateQuote` informa el error. |
| Días por activación ≤ 0 o vacío | Se usa 1. |
| Margen ≥ 100, < 0 o no numérico | `priceFromMargin` → `null`; margen objetivo inválido → sin precio objetivo ni tarifa sugerida (`targetMarginInvalid`, `atRisk`), nunca otro margen en silencio; personalizado inválido → se omite; `validateQuote` informa y el Cost Completeness Score lo marca en rojo. |
| Margen + impuestos sobre la facturación ≥ 100 | No existe un precio que deje ese margen: igual que un margen inválido; `validateQuote` informa "Con X % de impuestos sobre la facturación, el margen tiene que ser menor a (100 − X) %"; el comparador de modelos devuelve `models: []` con el motivo. |
| Impuestos sobre la facturación sin definir | t = 0 (los números no cambian), `billingTaxesDefined = false`, la traza de la tarifa piso avisa que no los incluye y la completitud lo marca en naranja. |
| Impuestos sobre la facturación inválidos (negativos, texto, total ≥ 100) | Se calcula con t = 0, `billingTaxesInvalid = true`; `validateQuote` y la completitud (rojo) lo informan. |
| Impuestos 0 % explícito o "no incluir impuestos sobre la facturación en esta cotización" (la columna sigue)go impuestos sobre lo que facturo" | t = 0 y definido: sin aviso. |
| Margen 0 | Tarifa objetivo = tarifa piso; completitud en naranja. |
| Precio inferior al costo | Margen y markup negativos, `belowFloorRate` y `belowFloor` (si el mes da pérdida), semáforo rojo, `atRisk`. |
| Tarifa neta bajo piso con mínimo garantizado que cubre el costo | `belowFloorRate = true`, `belowFloor = false`; el resultado se informa positivo (§20). |
| Sin tarifa comercial pero con otros ingresos | Margen y markup de la cotización `null`; facturación y resultado se informan; `atRisk`. |
| "No aplica standby" con días o tarifa de standby cargados | Días y tarifa de standby se toman como 0: sin costo ni ingreso de standby. |
| Línea de costo que no es un objeto (`null`, número, texto) o colección que no es una lista | Los motores la ignoran (`objectList`: aporta 0); la importación la rechaza (`validateState`). |
| Descuento con margen negativo | Semáforo rojo en el tramo; el resultado se informa negativo (nunca se oculta). |
| Descuento 100 % | Factor 0 → tarifa de lista `null`. |
| Valores vacíos | `toNumber('')` → valor por defecto (0, o 1/30 en los campos indicados). |
| Valores negativos | `nonNegative` los reemplaza por el valor por defecto en los motores; `validateQuote` los informa (`RULES` en `js/core/validation.js`). |
| Valores fuera de rango (montos > 1.000 billones, cantidades > 1.000 millones, distancias > 100.000 km, horas por día > 24…) | `validateQuote` informa el error con la regla correspondiente de `RULES`; los motores calculan igual con el valor saneado. |
| Residual > reposición | Se toma residual = reposición; advertencia de validación. |
| Vida útil 0 | Amortización 0; completitud en rojo. |
| Combustible provisto por el cliente | Precio del combustible 0 en equipos y traslados. |
| Material provisto por el cliente | Costo 0 (se lista igual). |
| Unidad `month` | Sin tramos ni minimum call; break-even no aplica. |
| Contribución ≤ 0 | Break-even inalcanzable con motivo explícito. |
| Cualquier división por 0 | `safeDivide` → `null`; nunca `NaN` ni `Infinity`. |

## 22. Golden cases

Casos de referencia que deben seguir valiendo aunque cambie la interfaz. Son **reglas de negocio**, no sólo tests técnicos (ver [AGENTS.md](../AGENTS.md)). Viven en `tests/golden-cases/`: cada caso es un archivo `.json` con `{ id, title, rule, engine, inputs, expected, tolerance }` y `tests/golden-cases/golden-cases.test.js` los ejecuta contra los motores (`npm test`). Si un cambio de fórmula rompe un golden case, es un cambio de regla de negocio: se documenta y se discute antes de tocar el caso.

| Archivo | Entradas | Resultado esperado |
|---|---|---|
| `on-call-basico.json` | fijos 30.000.000; variable 1.000.000/día; tarifa 4.000.000/día | contribución 3.000.000/día; **break-even 10 días** |
| `on-call-basico-cotizacion.json` | el mismo caso calculado con `computeQuote` | break-even 10 días; contribución 3.000.000/día |
| `on-call-tarifa-minima-6-dias.json` | fijos 30.000.000; variable 1.000.000/día; 6 días | tarifa mínima 6.000.000/día |
| `on-call-fee-disponibilidad.json` | caso básico + fee de disponibilidad 6.000.000/mes | break-even (30M − 6M) / (4M − 1M) = **8 días** |
| `minimo-garantizado-break-even-robusto.json` | caso básico + mínimo garantizado 35.000.000/mes; 8 días | break-even robusto **10 días** (se gana con menos de 5 días, se pierde entre 5 y 10, no se pierde desde 10); con 8 días factura 35.000.000 y pierde 3.000.000 |
| `break-even-inalcanzable.json` | tarifa = variable = 1.000.000/día | inalcanzable, contribución 0, días `null` (sin `Infinity`) |
| `margen-10-sobre-precio.json` | costo 100; margen 10 % | precio **111,11…** (NO 110) |
| `markup-10-sobre-costo.json` | costo 100; markup 10 % | precio **110** |
| `conversion-margen-a-markup.json` | margen 10 % | markup 11,11 % |
| `conversion-markup-a-margen.json` | markup 11,11 % | margen 10 % |
| `tarifa-piso-8-dias.json` | fijos 30.000.000; variable 1.000.000/día; 8 días | costo 38.000.000; tarifa piso 4.750.000/día |
| `tarifa-margen-10-con-10-dias.json` | mismo caso, 10 días, margen 10 % | tarifa objetivo 4.444.444,44/día; piso 4.000.000 |
| `modo-b-margen-objetivo.json` | mismo caso, 8 días, "Conozco la actividad", margen 10 % | tarifa sugerida 5.277.777,78; margen 10 %; markup 11,11 % |
| `costo-financiero-simple.json` | 10.000.000 × 3 % mensual × 90 días | 900.000 |
| `caso-demo-referencia.json` | cotización demo "Caso de referencia on-call" | break-even 10 días; piso 4.750.000; facturación 32.000.000; costo 38.000.000; resultado −6.000.000; bajo piso y con riesgo |
| `gross-up-impuestos-facturacion.json` | costo 100; margen 10 %; impuestos sobre la facturación 10 % | precio **125** (NO 121 ni 123,46) |
| `tarifa-piso-con-impuestos.json` | costo 100; margen 0; impuestos 10 % | tarifa piso **111,11…** |
| `markup-con-impuestos.json` | margen 10 %; impuestos 10 % | markup **25 %** (precio 125 = costo 100 × 1,25) |
| `ganancia-sobre-costo-con-impuestos.json` | margen 10 %; impuestos 10 % | ganancia sobre el costo **12,5 %** (no es el markup) |
| `on-call-break-even-con-impuestos.json` | caso básico con impuestos 10 % | contribución 2.600.000/día; break-even **11,54 días** (12 enteros) |
| `on-call-tarifa-minima-6-dias-con-impuestos.json` | fijos 30.000.000; variable 1.000.000/día; 6 días; impuestos 10 % | tarifa mínima 6.666.666,67/día |
| `externo-alquiler-iva-recuperable.json` | alquiler 1.000.000 neto/día, IVA 21 % recuperable | costo económico 1.000.000/día; caja 1.210.000; crédito fiscal 210.000 |
| `externo-alquiler-iva-no-recuperable.json` | mismo alquiler, IVA no recuperable | costo económico 1.210.000/día |
| `externo-minimo-por-llamado.json` | grúa tercerizada 450.000/h, mínimo 8 h, llamado de 1 día de 5 h | factura **8 h** = 3.600.000 neto por llamado |
| `movilizacion-autopropulsada-160km.json` | Vactor por sus medios 80 + 80 km, 40 L/100 km, 1.500/L, 200 $/km | **160 km**, 64 L, combustible 96.000 + desgaste 32.000 = 128.000 por llamado; sin mano de obra extra |
| `on-call-cotizacion-con-impuestos.json` | fijos 30.000.000; variable 1.000.000/día; 10 días; margen 10 %; impuestos 10 % | costo 40.000.000; piso 4.444.444,44; objetivo 5.000.000; facturación 50.000.000; impuestos 5.000.000; resultado 5.000.000 (10 %); markup 25 %; ganancia sobre el costo 12,5 % |
| `unidad-bombeo-m3.json` | §12.1 caso A: 10.000 m³/mes, 500 m³/día, fijos 30.000.000, variable 1.000.000/día, tarifa 7.000/m³ | piso **5.000/m³**; objetivo 6.250 (20 %); equilibrio **6.000 m³** (12 días) |
| `unidad-transporte-viaje.json` | §12.1 caso B: 40 viajes/mes, 2 por día, fijos 12.000.000, variable 600.000/día, tarifa 900.000 | piso **600.000/viaje**; objetivo 800.000 (25 %); equilibrio **20 viajes** |
| `unidad-movimiento-suelo-m3.json` | §12.1 caso C: 5.000 m³/mes, 250 m³/día | piso **10.000/m³**; objetivo 11.764,71 (15 %); equilibrio **2.500 m³** |
| `unidad-inspeccion-unidad.json` | §12.1 caso D: 300 u/mes, 15 por día | piso **20.000/u**; objetivo 22.222,22 (10 %); equilibrio **200 u** |
| `unidad-on-call-dia.json` | §12.1 caso E: on-call $/día, 15 días | piso 3.000.000/día; equilibrio **10 días** (igual que siempre) |
| `cot-0009-prueba-real.json` | cotización real de prueba COT-0009 reconstruida del PDF auditado (`tests/fixtures/cot-0009.js`, sin datos de cliente): 2.400 m³/mes, 120 m³/día, 2 días por intervención, vactor propio, pickup tercerizada 2.800.000/mes con IVA sin definir, estructura 10 %, financiero 3 % a 60 días, impuestos 5 %, margen 10 %, redondeo 1.000 | costo **28.367.260**; piso **12.441,78/m³**; objetivo **13.905,52/m³**; sugerida **14.000/m³**; facturación 33.600.000; impuestos 1.680.000; resultado **3.552.740**; margen **10,5736 %**; equilibrio **≈ 1.929,05 m³**; m³ para el margen objetivo ≈ 2.368,63; financiero 1.422.700,77 |
| `cot-0010-transporte-1-viaje-por-dia.json` | COT-0010 (`tests/fixtures/cot-0010.js`, sin cliente): 12 viajes/mes a 1 por día, Neuquén → Añelo 100 km ida y vuelta, transportista $ 3.250/km con todo incluido e IVA 21 % recuperable a 15 días, coordinador $ 3.280.036, estructura 8 %, contingencia 3 %, financiero 3 % (15 + 40 días), impuestos 5 %, margen 10 %, redondeo 1.000 | 12 días; 12 viajes físicos; **2.400 km**; proveedor **7.800.000**; costo **12.864.478**; piso **1.128.463**; objetivo **1.261.224**; sugerida **1.262.000**/viaje; facturación 15.144.000; impuestos 757.200; resultado **1.522.322**; margen 10,05 %; equilibrio ≈ **8,55 viajes**; completitud 100 % |
| `cot-0011-transporte-2-viajes-por-dia.json` | COT-0011: igual a 2 viajes por día | 6 días; mismos 12 viajes físicos, 2.400 km y los mismos números |
| `cot-0010-transporte-3-viajes-por-dia.json` | igual a 3 viajes por día | 4 días; mismos km, proveedor y tarifa |
| `cot-0011-viajes-por-llamado-inconsistente.json` | COT-0011 con "Viajes por llamado" = 1 (dato viejo) | se derivan 2 viajes por intervención: los mismos números (antes 6 viajes, $ 3.900.000 y sugerida 816.000) |
| `producto-chipa-costo-y-precio.json` | producto (§23): tanda de 60, receta 6.000, empaque 20/u, personal 90 min a 6.000/h, horno 40 min a 1.500/h, fijos 175.000/mes, 3.000 u/mes, margen 30 % | variable **286,67**/u; fijo **58,33**/u; costo **345**/u; precio **492,86** (markup 42,86 %); equilibrio **848,73** u/mes |

**Red de seguridad** (`tests/engines/regression-baseline.test.js`, PLAN-2026-002 PN0): con impuestos sin definir, los KPIs, la EECC, la matriz y los tramos de la demo, el caso de referencia, cada plantilla y variantes sintéticas son **idénticos** a los del motor anterior (`tests/fixtures/baseline-v1.json`).

El caso on-call básico también existe como cotización demo "Ejemplo: tarifa que no cubre los costos (caso de referencia)" (antes "Caso de referencia on-call (prueba del motor)") (`demoReferenceQuote` en `js/domain/demo-data.js`): fijos cargados como otro costo fijo mensual, variable como otro costo por día activo, modalidad "Conozco la tarifa" con 4.000.000/día, sin financiero, contingencia ni reglas → break-even exactamente 10 días. Además, toda EECC con costo > 0 debe mostrar incidencias que suman exactamente 100,00 % (tests de `costStructure`).

## 23. Productos: costo por unidad y precio (PLAN-2026-008)

Motor: `js/engines/product-engine.js` (`computeProduct`). Puro, con trazas ("Ver cálculo") para cada resultado. **No cambia ninguna fórmula de las cotizaciones**: es un motor nuevo que reutiliza LaborEngine (costo hora con cargas), EquipmentEngine (tenencia y uso) y las reglas de precio de §11 y §13.1.

Un producto se fabrica por **tandas** (una receta rinde N unidades) y se vende por unidad (`saleUnit`: unidad, docena, kg, porción…). Se separa siempre lo **variable** (depende de cuánto producís) de lo **fijo** (se paga igual cada mes).

| Concepto | Fórmula |
|---|---|
| Vendibles por tanda `S` | `unidades por tanda × (1 − pérdida %)` |
| Ingrediente o material | `cantidad usada (convertida a la unidad del precio) × precio por unidad × (1 + merma %)`; precio por unidad = cargado, o `precio del paquete ÷ contenido`. Va **por tanda** (receta) o **por unidad** (empaque, etiqueta). Conversión: g ↔ kg, ml ↔ l, unidad ↔ docena; unidades de distinto tipo no se convierten (error, no suma) |
| Personal por tanda | `personas × minutos por tanda ÷ 60 × costo hora con cargas`; `costo hora = costo mensual por persona ÷ horas normales del mes` (mismo LaborEngine que las cotizaciones; las cargas son las del convenio que cargó la empresa) |
| Uso de máquinas por tanda | `minutos de uso ÷ 60 × (mantenimiento/h + neumáticos/h + combustible/h + energía/h)` |
| Tenencia de máquinas (FIJO) | `posesión mensual (amortización, seguro, patente, certificaciones, mantenimiento por presupuesto, costo de capital) × % asignado al producto` |
| Gastos fijos del negocio | `monto mensual × % asignado al producto` |
| Variable por unidad | `(receta + personal + uso de máquinas) ÷ S + materiales por unidad` |
| Fijo por unidad | `fijos asignados del mes ÷ unidades vendidas por mes` |
| Costo por unidad | `variable por unidad + fijo por unidad + financiación por unidad` (la financiación es 0 sin plazos ni tasa, §23.1) |
| Precio piso | `costo ÷ (1 − t)` (t = impuestos sobre lo que vendés, §13.1) |
| Precio con margen | `costo ÷ (1 − margen − t)` — **margen sobre el precio, no markup** (§9 de AGENTS.md) |
| Precio sugerido | redondeo comercial **hacia arriba** al múltiplo elegido (nunca baja el margen) |
| Precio al público | `precio sugerido × (1 + IVA %)`, **sólo si la empresa carga el IVA** (RATEOS no trae alícuotas; el IVA no es costo ni ganancia) |
| Equilibrio (u/mes) | `(fijos asignados + financiación fija) ÷ (precio × (1 − t) − (variable por unidad + financiación variable por unidad))`; sin fijos → 0; contribución ≤ 0 → inalcanzable (`null`, nunca `Infinity`) |
| Resultado del mes | `precio × N − impuestos sobre la venta − variable × N − fijos asignados − costo financiero del mes` (N = unidades por mes) |
| Precio actual (opcional) | margen real `1 − t − costo ÷ precio`, ganancia por unidad, equilibrio y aviso si queda bajo el piso o bajo el costo variable |

Reglas:

- **El % de los fijos que le toca al producto es SIEMPRE un dato explícito** (de cada máquina y de cada gasto fijo): nunca se infiere del uso (PLAN-2026-006). Sin %, ese fijo no se suma y el producto avisa.
- Sin unidades vendidas por mes, los fijos no se pueden repartir: error (el costo por unidad queda sin calcular, nunca `Infinity`).
- **Puesto sin sueldo básico (ECO-01, AUD-T1 H-03):** una línea de personal con personas > 0 y minutos por tanda > 0 sin básico (> 0) es un **error** (`labor.N.basicMonthly`, con el nombre del puesto): su costo hora quedaría sin sueldo. No cambia el cálculo; un puesto con 0 minutos no se usa y no se marca.
- Impuestos sobre la venta sin decidir: aviso (el precio no los incluye). "No corresponden" o un % cargado lo resuelven.
- Horas del mes del personal (informativo, **no cambia el costo**): `tandas por mes × minutos por tanda ÷ 60` por persona, contra sus horas normales. El costo del personal es por minuto de tanda: las horas pagadas que no se usan en este producto no entran en su costo (la pantalla lo dice y sugiere sumarlas en "Gastos fijos" si no se usan en otros productos). Más horas que las del mes → aviso.
- Valores en otra moneda: sólo con el tipo de cambio que carga la empresa en el producto; sin él no suman y el producto queda con error.
- Las líneas que vienen de Recursos guardan una copia (snapshot): cambiar el recurso nunca cambia el producto; se avisa y la persona elige [Actualizar en este producto] o [Conservar valor original]. Al actualizar se conservan personas, minutos por tanda, energía, % asignado, dónde va y la unidad en que se usa.

Caso de referencia (golden `producto-chipa-costo-y-precio.json`, ILUSTRATIVO): tanda de 60, receta $ 6.000, bolsita $ 20/u, personal 90 min a $ 6.000/h = $ 9.000, horno 40 min a $ 1.500/h = $ 1.000 → variable $ 16.000 ÷ 60 + $ 20 = **$ 286,67**; fijos horno $ 50.000 × 50 % + alquiler $ 600.000 × 25 % = $ 175.000 ÷ 3.000 u = **$ 58,33**; costo **$ 345**; margen 30 % sin impuestos → **$ 492,86** (markup 42,86 %); equilibrio $ 175.000 ÷ ($ 492,86 − $ 286,67) = **848,7 u/mes**. Con 5 % de impuestos sobre la venta: $ 345 ÷ 0,65 = $ 530,77.

### 23.1 Financiación de productos (PLAN-2026-014, decisión del dueño LAB-D3)

Opcional (`product.finance`). Usa el **mismo motor que las cotizaciones** (`computeFinance`, §8; no se duplica): cada costo en efectivo se paga X_g días después de producir; lo producido se vende Z días después (stock) y se cobra Y días después de vender.

```
días financiados_g   = max(0, Z días entre producir y vender + Y plazo de cobro − X_g días hasta pagar ese costo)
capital de trabajo   = Σ caja_g × días_g ÷ 30
costo financiero     = capital de trabajo × tasa mensual            (interés simple)
financiación/unidad  = Σ caja variable por unidad_g × tasa × días_g ÷ 30
                     + (Σ caja fija del mes_g × tasa × días_g ÷ 30) ÷ unidades por mes
efecto en el precio  = precio con tu margen − precio con tu margen sin la financiación
```

| Grupo de pago (`payDays`) | Caja del producto |
|---|---|
| `materials` | ingredientes y materiales (por unidad) |
| `salaries` | personal (por unidad) |
| `fuel` | combustible y energía de las máquinas (por unidad) |
| `suppliers` | mantenimiento y neumáticos (por unidad) + tenencia **en efectivo** de las máquinas × % asignado (seguro, patente, certificaciones, otros, mantenimiento fijo; por mes) |
| `structure` | gastos fijos del negocio × % asignado (por mes) |

- La amortización y el costo de capital **no** son salidas de caja: no se financian (igual que §8).
- **Alcance: estimación financiera sobre costos netos.** Se financian los montos sin IVA (como los materiales de una cotización): el IVA de las compras **no** se modela, así que esto **no** es una simulación completa de caja. La interfaz lo dice siempre junto a la financiación (tarjeta "Financiación", resultado del mes y "Ver cálculo"): "Estimación financiera sobre costos netos. El IVA de compras no está incluido en este capital de trabajo." (Test Lab lo exige: `UX-PRODUCT-FINANCE-SCOPE`). Un modelo de IVA de compras sería un cambio aparte (decisión del dueño).
- El impulsor variable es la **unidad vendida** (en una cotización, el día activo): `variablePerActiveDay` de FinanceEngine es, en productos, por unidad.
- **Nunca se inventan plazos ni tasas:** un producto nuevo arranca con todo vacío (`invoiceLagDays`, `paymentTermDays`, `monthlyRatePct` y cada `payDays` en `null`) y la financiación es 0; un producto anterior (sin `finance`) calcula exactamente igual. Días hasta pagar vacíos = se paga al producir.
- Avisos (sólo si se empezó a cargar): tasa sin plazo de cobro ("la financiación sólo cuenta los días hasta vender") y plazos sin tasa ("sin tasa el costo financiero es 0").
- El costo por unidad, los precios (piso, con margen, sugerido), el equilibrio y el resultado del mes incluyen la financiación; el desglose agrega la fila "Financiación (capital de trabajo)" sólo si es > 0, y "Ver cálculo" (`traces.finance`) muestra los días y la caja de cada grupo.

**Ejemplo (chipá del golden + 10 días de stock, cobro a 20 días, todo pagado al producir, 3 % mensual → 30 días financiados):** caja variable 286,67 por unidad × 3 % = **8,60**; caja fija 175.000 (seguro del horno 25.000 + alquiler 150.000) × 3 % = 5.250 por mes ÷ 3.000 u = **1,75**; financiación **10,35** por unidad → costo **355,35** (antes 345), precio con margen 30 % **507,64** (+14,79). Capital de trabajo 1.035.000; costo financiero 31.050 por mes. Invariantes de Test Lab PINV-08/09/10.

**Avisos de la revisión de costos de la tanda B (2026-11):**
- `labor_payroll_below_positions` (pendiente, paso Personal): la nómina total cargada (`payrollHeadcount`) es menor que las personas en sitio (posiciones): el costo se calcula con lo cargado, pero no alcanza para cubrir el puesto.
- `guarantee_above_estimate` (informativo, paso Margen): con mínimo garantizado en unidades y los días estimados por debajo del mínimo, la tarifa sugerida no cuenta el mínimo pero el mínimo se valoriza con esa tarifa, así que el margen real sale más alto que el objetivo. El aviso informa `listRateWithMinimum` (la tarifa que da el margen objetivo si el cliente paga el mínimo) y el margen si se trabaja todo el mínimo. La sugerida no cambia.

## 24. Tarifas fuera de horario y dedicación propuesta (PLAN-2026-025)

**Tarifas por persona** (`computeLabor`, `perPerson`):

```
hora normal        = costo fijo por mes con cargas ÷ horas normales del mes
hora extra 50 %    = (básico + adicionales) ÷ horas normales × 1,5 × factor de cargas     (`overtimeBaseHourly`)
hora extra 100 %   = (básico + adicionales) ÷ horas normales × 2   × factor de cargas
```

Los recargos del 50 % y del 100 % son los habituales; el convenio de cada empresa puede fijar otro régimen (no es normativa cargada por RATEOS).

**Hora fuera de horario** (`out-of-hours-engine.js`; líneas `quote.extras[i]` con `kind: 'overtime'` y `premiumPct`):

```
horaBaseCuadrilla = Σ personas × ((básico + adicionales) ÷ horas normales) × factor de cargas
usoEquiposHora    = Σ equipos PROPIOS con horas de uso × (combustible + mantenimiento + neumáticos por hora)

costo de la hora (recargo r) = horaBaseCuadrilla × (1 + r) + usoEquiposHora
recargo de la hora           = horaBaseCuadrilla × r

precio sugerido = redondeo hacia arriba( max(
  costo de la hora × cargas indirectas ÷ (1 − margen − impuestos),
  hora normal equivalente + recargo × cargas indirectas ÷ (1 − margen − impuestos)
) )                                                                    (redondeo: V-38)

hora normal equivalente
  cobrando por hora            = la tarifa
  cobrando por día             = tarifa ÷ horas por día
  cobrando por hora-hombre     = tarifa por HH × personas de la cuadrilla          (V-34)
  abono, cerrado, por unidad   = (Σ personas × costo del mes ÷ horas normales + usoEquiposHora) × cargas indirectas ÷ (1 − margen − impuestos)
```

- El costo es el **marginal** de esa hora: sueldos, amortización y seguros ya están en el mes. Por eso el precio sugerido tiene un piso: una hora fuera de horario nunca sale más barata que una normal (la normal también paga sueldos, amortización y estructura).
- La hora normal leída de la tarifa se calcula con la misma cotización **sin** las tarifas fuera de horario (no hay cuenta circular). Con abono, precio cerrado o por unidad (salvo hora-hombre) la tarifa incluye materiales, mínimos o guardia: ahí el piso es la hora normal de los recursos con margen (`normalHourSource: 'resources'`).
- **Las horas estimadas no abaratan la tarifa principal**: al calcular la tarifa requerida, cada hora fuera de horario sugerida cuenta sólo por el precio que cubre su costo (`neutralRevenue`); lo que cobra de más por el piso es ganancia adicional si esas horas ocurren. El resultado del mes sí usa el ingreso completo.
- **Hora-hombre (V-34, decisión del dueño, 2026-11-16).** La hora-hombre sí se puede pasar a horas: una hora de la cuadrilla factura una hora-hombre por persona. `normalHourEquivalent({ unitId: 'manhour', listRate, people })` devuelve `tarifa × personas` (`people` = Σ `positions` de Personal, incluidas las compartidas: una persona compartida al 20 % cuenta entera, porque la hora es de toda la cuadrilla; el mismo `outOfHours.basis.people` del costo); sin personas no hay hora de tarifa y vale la de los recursos. Antes caía en "por unidad" y usaba la hora de los recursos. **Cambia** el precio sugerido de las horas fuera de horario de las cotizaciones por hora-hombre (sube; la tarifa principal no cambia): cuadrilla de 3 a $ 58.000 por HH → hora normal $ 174.000 (antes $ 138.976), hora al 50 % $ 227.858 (antes $ 192.834) y al 100 % $ 281.717 (antes $ 246.692), igual que la misma cuadrilla cobrada por hora. Con horas estimadas, la facturación del mes sube en esa diferencia × horas. Un precio cargado a mano no cambia. La hora fuera de horario es **por hora de toda la cuadrilla**, no por hora-hombre (`outOfHours.crewHour`): la pantalla y "Tus tarifas" lo dicen ("por hora de toda la cuadrilla (3 personas)").
- **Redondeo (V-38, decisión del dueño, 2026-11-16).** El precio **sugerido** de una hora fuera de horario se redondea como la tarifa sugerida: hacia arriba, con el paso de la cotización acotado al 1 % del precio (`suggestedRateRound(precio, pricing.roundingStep)` en `computeExtras`, opción `roundingStep`). Se redondea **en el motor**, no sólo al mostrar: así la tarjeta de "Cómo se cobra", "Tus tarifas", el PDF y la facturación estimada (`horas × precio`) usan el mismo número. El valor sin redondear queda en `suggestedPriceExact`. No se redondean el precio cargado a mano ni los demás adicionales; sin paso de redondeo (0) queda el valor exacto y la pantalla lo muestra en pesos enteros hacia arriba. **Cambia** la cifra publicada de las cotizaciones guardadas con horas fuera de horario sugeridas (hasta un paso por hora: $ 227.858 → $ 228.000) y, si tienen horas estimadas, la facturación y el margen del mes suben en esa diferencia × horas. No cambian el costo ni la tarifa principal: al calcular la tarifa esas horas siguen contando sólo por el precio que cubre su costo (`neutralRevenue`).
- Los tramos de horas extra cargados en el puesto (`overtimeItems`) siguen calculándose sobre el básico (sin cambio de números); las tarifas nuevas usan básico + adicionales.
- Una línea sin recargo (`premiumPct` ≤ 0) genera un aviso.
- Alquilados y tercerizados no suman uso por hora (su tarifa depende del proveedor): si cobran aparte fuera de horario, se carga como adicional a mano.
- Con horas estimadas por mes > 0, la línea suma costo y facturación como cualquier adicional; con 0 sólo queda la tarifa publicada. Un precio escrito a mano reemplaza al sugerido.
- La completitud no pide costo ni precio a estas líneas (se derivan).

**Dedicación propuesta** (`serviceTimeSharePct`, `proposeServiceShares`):

```
% propuesto = horas del servicio en el mes ÷ horas normales del mes   (1 decimal, entre 0,1 % y 100 %)
horas del servicio = días con trabajo × horas por día
```

Para los equipos propios se usan las horas normales de la cuadrilla (las mayores cargadas; sin personal, las del parámetro por defecto). Es una **propuesta**: sólo se aplica cuando el usuario elige "también hacen otros trabajos", se guarda como `fixedCostSharePct` explícito y **no se recalcula solo** al cambiar los días. La parte del sueldo que no cubre este servicio queda a cargo de los otros trabajos: la pantalla lo dice.

**Guardia**: sin fórmulas nuevas. "Fijo por mes por estar de guardia" es `rules.availabilityFeeMonthly` y "Plus por cada llamado" (o salida, trabajo, intervención: el nombre de la activación de la cotización) es `rules.calloutFeePerActivation` (§ reglas comerciales). Desde V-32 (2026-11) esos dos nombres son los únicos en "Cómo se cobra", "El precio" (reglas comerciales) y el Resultado; "activa" y "pasiva" quedan sólo para "Tipo de guardia".


## 25. Correcciones del veredicto 2026-11 (tandas 1 y 2)

### 25.1 Cambio de la unidad de cobro (V-03)

Archivo: `js/domain/unit-change.js` (`applyUnitChange(q, fromInfo, toInfo)`), usado por "Cómo se cobra" (`changeUnit`) y por "El servicio" cuando la modalidad cambia la unidad (`applyContract`). Sólo actúa al cambiar la unidad; no toca cotizaciones guardadas ni ninguna fórmula. Regla única: lo que estaba cargado **en la unidad anterior** se limpia con aviso, nunca se lee en la unidad nueva ni se convierte (4.000 km no son 4.000 viajes).

| Dato | Qué pasa al cambiar la unidad |
|---|---|
| `activity.billableQuantityPerMonth`, `unitsPerActiveDay`, `unitsPerTrip` | Si la unidad nueva es por cantidad o por evento: quedan en `null` (la completitud ya marca en rojo la cantidad que falta). |
| `rules.minimumCallUnits` > 0 | Entre día y hora, con horas por día cargadas: se convierte (× o ÷ horas, como siempre). En cualquier otro caso (incluido pasar por $/llamado o por el abono): queda en 0. |
| `rules.minimumGuaranteeUnits` > 0 con base `units` | Queda en 0. Un mínimo en pesos no cambia. |
| Materiales y otros costos "por unidad producida" sin unidad ni rendimiento propios | Sólo si la unidad anterior era por cantidad: quedan atados a ella (`outputUnit` = nombre de la unidad anterior, `outputPerActiveDay` = lo que se hacía por día), así su costo no cambia. Desde día u hora no se tocan: siguen a la unidad que se elija. |

### 25.2 Horas de trabajo por día con unidades por cantidad (V-04)

Ninguna fórmula cambia ni cambian los números guardados: `activity.hoursPerActiveDay` (10 en una cotización nueva) ahora se ve y se corrige en "Cómo se cobra" con cualquier unidad (antes quedaba oculto cobrando por cantidad o por evento), con los atajos 8 / 9 / 10 / 12 h.

- **Hora-hombre** (`hoursPerDayFromManHours`, `js/domain/unit-change.js`): al cargar las horas-hombre por día, `horas por día = HH por día ÷ personas` (suma de `positions` de Personal, incluidas las compartidas), sólo si da entre 1 y 24. Ejemplo: 27 HH y 3 personas = 9 h; con 378 HH por mes son 14 días × 9 h = 126 h → dedicación propuesta 71,6 % (con las 10 h de fábrica daba 140 h y 79,5 %). Queda guardado en el campo y se puede corregir.
- **Completitud, regla `equipment_hours`** (paso "Cómo se cobra", rojo, peso 1; sólo aparece cuando falta): horas por día vacías o en 0 y algún equipo propio con costo por hora (combustible, mantenimiento o neumáticos) sin horas propias, o un externo por hora que no esté ya avisado por `external_hours`. Sin ese dato el uso del equipo no se suma.
- Los avisos `labor_hours` y `labor_day_gap` agregan dónde corregir las horas por día del servicio (antes sólo proponían sumar gente).

### 25.3 Dedicación sin elegir (V-01)

Ningún número cambia: sin dato de asignación el costo fijo ya era 100 %. Cambia lo que se muestra y lo que se guarda.

- `dedicationChoiceOf(líneas)` (`js/domain/assignment.js`), sobre el personal y los equipos propios: `'no'` si todas están compartidas; `'yes'` si ninguna está compartida y al menos una tiene respuesta explícita (dedicada, reservado, contratada); si no, `null` (ningún radio marcado en "¿Tu gente y tus equipos trabajan sólo para este servicio?"). Una cotización nueva o guardada sin elección se ve "sin elegir".
- Elegir "Sí" escribe la respuesta en todas las líneas (`'dedicated'` en personal, salvo las `'hired'`; `'reserved'` en equipos propios).
- Mientras no se elige, la tarjeta avisa cuánto paga el servicio con el monto de `fixed_costs_absorbed`.
- `fixed_costs_absorbed`: fuera de precio cerrado no se emite si la dedicación propuesta da 100 % para todas las líneas al 100 % (el servicio ya les ocupa el mes: 22 días × 8 h con 176 h normales).

### 25.4 % de dedicación que quedó viejo (V-11)

`staleDedicationOf(quote, actividad)` (`js/engines/utilization-engine.js`): la primera línea compartida (personal o equipo propio) con un % válido cuyo valor difiere del propuesto con los días y horas de ahora en **más de 5 puntos**. El % **no se recalcula solo** (AGENTS §5.1): la nota de "Cómo se cobra" pasa a advertencia y la completitud suma la regla `dedication_stale` (paso "Cómo se cobra", naranja, peso 1, sólo cuando hay desajuste; no aplica en fijo mensual): "El % cargado (71,6 %) ya no coincide con los días y horas de ahora (100 %)."

### 25.5 Seguro, patente y vianda a la vista (V-06)

Ninguna fórmula cambia. "Seguro anual" y "Patente anual" del equipo propio y "Vianda o comidas por día" del puesto se cargan en la grilla principal (antes dentro de "Opciones avanzadas", donde en 0 dejaban el costo de menos sin aviso).

**Completitud, regla `equipment_insurance`** (paso Equipos, naranja, peso 1; sólo aparece cuando falta): equipo propio que "se traslada por sus propios medios" (`mobilization.mode === 'self'`), con valor de reposición > 0 y con seguro **y** patente en 0. Sólo vehículos que circulan: un generador o una herramienta sin seguro es normal. La vianda no tiene regla (puede darla el cliente).

### 25.6 Insumos "por unidad producida" (V-07)

Ninguna fórmula cambia: la producción propia de la línea sigue ganando (`outputPerActiveDayOf`) y cobrando por día u hora una línea sin unidad sigue contando 1 por día (u horas por día). Se agregan avisos de completitud (paso Materiales, naranja, peso 1; sólo aparecen cuando hay algo que revisar) sobre líneas `per_output` a cargo propio con costo y cantidad:

- **`materials_output_mismatch`**: la línea tiene `outputPerActiveDay` propio, su unidad es la de cobro (`outputMatchesBilling`), se cobra por cantidad y el valor difiere de `activity.unitsPerActiveDay`. Ejemplo: herbicida con 4 hectáreas por día en la línea y 6 en "Cómo se cobra" ($ 191.000 por hectárea contra $ 229.000 con un solo número). Foco en el campo de la línea.
- **`materials_output_unit`**: sin `outputUnit` ni `outputPerActiveDay` y cobrando por día o por hora: "se cuenta 1 por día" (o las horas por día). Foco en `materials.N.outputUnit`.
- **`materials_output`** (ya existía): si la línea produce en la unidad de cobro (por cantidad), el foco pasa a `activity.unitsPerActiveDay`: el rendimiento se carga una sola vez, en "Cómo se cobra".

### 25.7 Aviso "cada llamado hace menos de una unidad" (V-08)

Ningún número cambia. El aviso de `unitIssues` (`code: 'sparse_activations'`) proponía `1 ÷ por día` días por llamado, que sólo sirve si cada unidad es una salida distinta. Ahora da los dos valores, con datos ya cargados: una sola ida para toda la cantidad del mes (`cantidad ÷ por día`) o una salida por unidad (`1 ÷ por día`). Ejemplo: 6 trailers a 0,75 por día → 8 días por llamado o 1,33. Cuando salta, "¿Cómo son los llamados?" se muestra fuera de "Opciones avanzadas".

### 25.8 Días que lleva cada trabajo (V-10)

Sin cambio de fórmula: con `activity.daysPerActivation` vacío o en 0 el motor sigue usando 1 día. La regla de completitud `utilization` ahora lo pide en las unidades por evento (llamado, trabajo, hito; no en fijo mensual): rojo, foco en `activity.daysPerActivation`, "se está calculando con 1 día". Una cotización nueva nace con 1.

### 25.9 Mínimo por llamado en km (V-13)

Sin cambio de fórmula. `route_consistency` comparaba los km de la ruta con los km **facturados**; con el mínimo por llamado aplicado parte de esos km no se recorren (se cobran de mínimo) y el aviso quedaba para siempre. Ahora, cuando rige el mínimo (`minimumCallUnits > días por llamado × km por día`), compara con los km **trabajados**: `llamados × días por llamado × km por día`. Ejemplo: 240 km por día, mínimo 300 y 3.600 km por mes = 12 llamados × 240 = 2.880 km trabajados; con una ruta de 2.880 km no hay aviso.

### 25.10 "Sin contar adicionales" (V-14)

`floorWithoutOtherRevenue(rates, { extrasLoadedCost })` (`commercial-rules-engine.js`): el piso sin los otros ingresos también resta el costo cargado de los adicionales (`r.extras.loadedCost` = Σ costo × carga de estructura, financiero e imprevistos). Antes quitaba el ingreso y dejaba el costo, y el dato podía superar a la tarifa sugerida (piso $ 1.230.717, "sin contar adicionales" $ 1.791.777, sugerida $ 1.565.000; ahora $ 1.318.842, igual que la misma cotización sin esas líneas). Es un dato informativo: no entra en ninguna tarifa.

### 25.11 "Tus tarifas" y avisos de adicionales (V-12, V-09)

Sin fórmulas nuevas. `tariffRows(r)` (`js/ui/result-text.js`) arma el bloque con valores del motor: horario normal, cada hora fuera de horario, el fijo por estar de guardia y el plus por cada llamado (V-32), mínimo por llamado, mínimo garantizado por mes y cada adicional cargado a mano con precio. El margen aclara cuánto viene del mínimo garantizado cuando completa el mes (`guaranteeMarginNote`, con `revenue.guaranteeTopUp`). Los avisos con ruta `extras.*` se corrigen en "Cómo se cobra" (`stepOfPath`) y en el Resultado van en su propia lista. La hora-hombre (V-34) y el redondeo de las horas fuera de horario (V-38) están en §24.

## 26. Correcciones del veredicto 2026-11 (tanda 3: limpieza y textos, V-15 a V-33)

**Ningún número cambia**: ni costos, ni tarifas, ni facturación de cotizaciones guardadas (golden y baseline de regresión sin re-aprobar). Son textos, avisos y limpieza de pantalla. Lo único que se mueve en el motor es la completitud:

| V-ID | Regla | Qué cambia |
|---|---|---|
| V-22 | `mobility` (§5.1 y fila 9b de completitud) | "¿Quién maneja?" es opcional: `mobilization-engine` ya no agrega el aviso `driver` y la regla no queda naranja por eso. Ningún cálculo usa el conductor elegido (se buscó en todo `js/`: sólo lo leen la nota de "Ver cálculo" y las ayudas del campo). Una cotización guardada que sólo tenía ese aviso sube su puntaje. |
| V-30 | aviso informativo `no_fuel_travels` | Equipo propio con "No usa combustible" que llega por sus medios (y hay traslados): "Marcaste «No usa combustible» en «X»: el viaje no suma gasoil. Si es un vehículo con motor, desmarcalo." No resta puntaje ni cambia el costo (la regla sigue siendo LAB-D5 / INV-30). Se ve en Equipos y en el Resultado. |
| V-29 | `standby` | El mensaje del pendiente agrega: "Si la espera es eventual, dejá los días en 0 y cargá sólo la tarifa." Misma condición y mismo peso. |
| V-32 | `monthly_fee_overlap`, `availability_unpaid` | Los mensajes citan el rótulo nuevo "Fijo por mes por estar de guardia" (antes "Abono de disponibilidad"). |

**Pantalla (sin fórmulas nuevas; funciones puras de texto que leen el resultado del motor):**

- **V-15.** La base que muestra "Gastos de estructura" para el % sobre costo directo incluye a los proveedores (`external`), como el motor (`cost-engine`: todo lo que no es Estructura).
- **V-16.** "Lo que cuestan tus recursos": con parte fija y variable se muestran las dos (`$ X por mes + $ Y por día`).
- **V-17.** Con fuera de horario activo no se ofrecen como adicionales "Feriado o fin de semana" ni "Llamado fuera de horario" (se cotizarían dos veces).
- **V-18.** Externo con tarifa fija mensual: la salida de caja se muestra por mes (`cashFixedMonthly`), no "$ 0 por día activo".
- **V-19.** El buscador de unidades trata ² y ³ como 2 y 3 ("m3" encuentra `$/m³`).
- **V-20.** `illustrativeInfo(quote).fuel` sólo es verdadero si algún equipo o vehículo consume combustible a cargo propio (`usesOwnFuel`, la misma condición que la regla `fuel`).
- **V-21.** El material nuevo en blanco nace con proveedor "Nosotros" (`blankMaterialLine`). Las líneas guardadas y las de biblioteca no se tocan.
- **V-23.** Externo con el combustible a cargo propio cargado por km que llega por sus medios: no se pide "Consumo en ruta" (el motor ya no sumaba ese combustible, §5.1).
- **V-24.** Al pasar a "Por servicio prestado" sin unidad que encaje la unidad es `$/día` (`defaultUnitForContract`).
- **V-25.** Sin recursos cargados en la biblioteca no se muestra el selector vacío.
- **V-26.** Cuando la hora normal de referencia sale de los recursos (viaje, km, unidad, abono, precio cerrado; §24), la nota de "Trabajo fuera del horario normal" dice para qué sirve esa hora: es el precio de cada hora fuera de horario **además** de lo cotizado, y si una unidad entera cae fuera de horario se cobra la unidad más el recargo por hora (`surchargePrice` de cada línea). El costo por hora dice "(gente)" si no hay equipos propios trabajando y aclara que no incluye combustible ni desgaste en ruta.
- **V-27.** Las horas fuera de horario estimadas son además de las horas normales del mes (días × horas por día). En el Resultado, el margen dice cuánta ganancia viene de esas horas (Σ `profit` de las líneas con horas) y el equilibrio, cuánta facturación de esas horas cuenta como fija (Σ `revenue`). La regla (§24: las horas estimadas no abaratan la tarifa principal) no cambia.
- **V-28.** Cuando los otros ingresos cubren el costo y el margen (`ratesAtEstimate.floorCoveredByOtherRevenue` y sin tarifa sugerida positiva) el Resultado lo dice ("La guardia y los adicionales ya cubren tu costo y tu margen: la tarifa por {unidad} puede ser la que acuerdes.") y muestra el margen del mes de `r.estimate` (`kpis.marginPct` sigue en `null` sin tarifa comercial). Si la sugerida queda por debajo del costo de una hora de los recursos (`resourceNormalHourCost`), se avisa.
- **V-29.** Equipo en espera con días > 0: "Estos días se cuentan como ingreso seguro y bajan tu tarifa principal…" (regla de §3 y §12, sin cambio). En precio cerrado la fila no se muestra vacía.
- **V-31.** Con la unidad "viaje" y más de un viaje por activación, bajo los peajes: "Son los peajes de los N viajes de la salida." (§6, sin cambio).
- **V-32.** Un solo nombre para cada cargo de guardia: "Fijo por mes por estar de guardia" (`rules.availabilityFeeMonthly`) y "Plus por cada {llamado}" (`rules.calloutFeePerActivation`, con el nombre de la activación de la cotización), en "Cómo se cobra", "El precio" y el Resultado. El comparador de modelos ("Abono de disponibilidad + tarifa por día") conserva su nombre: es un modelo de precio, no un cargo de la cotización.
- **V-33.** Textos: capital de trabajo, % de dedicación contra las horas normales, "de 8 a 17 con una hora de almuerzo = 8 h", alquiler por día, total del contrato, "Otros por año (RTO, GPS, habilitaciones)", "Vacío = 100 %".

## 27. Valor de la hora por recurso y horas extra como cantidad (PLAN-2026-026)

**Principio:** los datos de un recurso (sueldo, cargas, valor de la hora) se cargan una vez en Recursos. La cotización elige recursos y carga cantidades. La línea sigue siendo un snapshot (§ RESOURCE_MODEL): cambiar el recurso no cambia una cotización hecha; avisa.

### 27.1 Hora al 50 % y al 100 % de cada persona

```
hora de sueldo     = (básico + adicionales) ÷ horas normales del mes
hora al 50 %       = overtimeRate50  si está cargado (> 0)   · si no: hora de sueldo × 1,5 × factor de cargas
hora al 100 %      = overtimeRate100 si está cargado (> 0)   · si no: hora de sueldo × 2   × factor de cargas
hora normal        = costo del mes por persona ÷ horas normales del mes   (sin cambios)
```

`overtimeRate50` / `overtimeRate100` son lo que le cuesta a la empresa UNA hora (con cargas), cargados en el perfil de Recursos porque dependen del convenio. No son normativa: RATEOS no trae valores de ningún CCT. Vacío o 0 = el calculado. Cargarlos NO cambia el costo del mes si no hay horas cargadas.

### 27.2 Horas extra por mes (cantidad de la cotización)

```
horas extra del mes por persona = overtime50HoursPerMonth × hora al 50 % + overtime100HoursPerMonth × hora al 100 %
fijo del mes del puesto        += horas extra del mes por persona × personas en nómina
```

Son costo fijo del mes (como los tramos "horas promedio por mes" de PLAN-2026-010). En una persona compartida no se reducen con el % asignado (siguen el uso real). Los tramos anteriores (`overtime`, `overtimeHoursPerActiveDay`) se siguen calculando igual, con la base de siempre (básico ÷ horas normales).

Caso: técnico con hora al 50 % de $ 22.500, 3 personas, 10 h al 50 % por mes cada una → + $ 675.000 por mes.

### 27.3 Hora fuera de horario de la cuadrilla (tarifa aparte, §24)

Sin valores propios: igual que §24 (`base × (1 + r) + uso de equipos`). Si algún puesto trae valor propio:

```
gente al 50 % (o 100 %) = Σ personas × hora al 50 % (o 100 %) de su puesto
costo de la hora        = gente al r % + uso de equipos por hora
recargo de la hora      = máx(0, gente al r % − hora base de la cuadrilla)
```

Otros recargos (ni 50 ni 100) siguen con `base × (1 + r)`. El precio sugerido (§24) no cambia de fórmula: usa este costo y este recargo.

### 27.4 Qué cambia en cotizaciones existentes

Nada: sin los campos nuevos el resultado es idéntico (tests `plan-2026-026-hora-por-recurso.test.js`, golden y lab). La huella de snapshot sólo incluye `overtimeRate50/100` cuando están cargados, así las cotizaciones hechas no muestran avisos falsos de "cambió en Recursos". La pregunta de guardia se quitó de la pantalla; los cobros de guardia ya cargados (`rules.availabilityFeeMonthly`, `rules.calloutFeePerActivation`) se siguen calculando hasta que el usuario los quite.


## 28. Horas extra del trabajo dentro del precio único (2026-11-18)

Regla del dueño: **cada cotización da un solo ítem con un solo precio**. No hay adicionales aparte (km excedente, horas adicionales, precio por hora fuera de horario): sólo se ven en cotizaciones que ya los tenían, con los mismos números. Para tener "la hora de cuadrilla al 50 %" se duplica la cotización y se elige esa opción.

El valor de la hora al 50 % y al 100 % es de cada recurso (§27). La cotización elige en "Cómo se cobra" (`quote.overtimeWork`, motor `overtime-work-engine.js`) y el costo entra como línea de personal `labor:overtime-work` (lo toma la estructura % sobre personal; no el standby):

- `mode: 'none'` (o sin dato): nada.
- `mode: 'all'`, `premiumPct` 50 o 100 — todo el trabajo fuera de horario. Por puesto: horas por día = las del servicio (o `coverageHoursPerDay` / turno viejo si son menos); horas del mes = días × horas por día; horas que ya paga el sueldo asignado = horas normales del mes × % asignado. Costo del mes = Σ personas × (min(horas, pagas) × (hora extra − hora de sueldo con cargas) + max(0, horas − pagas) × hora extra). Va como costo por día de trabajo (÷ días). Los equipos ya están en las horas del servicio.
- `mode: 'some'`, `hours50`, `hours100` — trabajo normal con algunas horas fuera de horario, además de las normales: por hora = Σ personas × hora extra + uso por hora de los equipos propios en uso (§24). Fijo mensual: horas por mes (fijo del mes). Resto: horas por trabajo/llamado (costo por día = horas × valor ÷ días por trabajo).

Las horas extra por mes cargadas antes en cada puesto (`overtime50/100HoursPerMonth`) siguen sumando igual y sólo se ven si tienen valor; si además se elige una opción, la pantalla avisa que se cuentan dos veces.

### 28.1 Trabajo más largo que los días disponibles (corrección A1, 2026-11-18)

Con `mode: 'all'`, si los días de trabajo D superan los días disponibles del mes, el sueldo se paga por `meses de sueldo = D ÷ disponibles` (el mismo `monthsFactor` de los fijos, `cost-engine.js`). Las horas que ya paga el sueldo crecen igual:

```
horas pagas = horas normales del mes × % asignado × meses de sueldo   (meses de sueldo = 1 si D ≤ disponibles)
```

Antes se tomaba siempre un mes y las horas pagas por el sueldo del segundo mes se cobraban como hora extra completa. Ejemplo (1 persona, hora con cargas 15.000, al 50 % 22.500, 176 h normales, 8 h por día, 30 disponibles):

| D | antes | ahora |
|---|---|---|
| 30 | 176 × 7.500 + 64 × 22.500 = 2.760.000 | igual |
| 45 | 176 × 7.500 + 184 × 22.500 = 5.460.000 | 264 × 7.500 + 96 × 22.500 = 4.140.000 |
| 60 | 176 × 7.500 + 304 × 22.500 = 8.160.000 | 352 × 7.500 + 128 × 22.500 = 5.520.000 |

Cambia el costo y el precio sugerido sólo de las cotizaciones con `overtimeWork.mode = 'all'` y más días que los disponibles (bajan). Test: `tests/engines/correcciones-un-item-2026-11.test.js`.

### 28.2 Equilibrio, tramos y matriz con horas extra de todo el trabajo (corrección M1)

El costo de `mode: 'all'` no es lineal en D: hasta las horas que paga el sueldo va el recargo; después, la hora completa. La línea `labor:overtime-work` guarda el promedio por día en los días estimados (precio y costo estimados no cambian), pero `costAtActivity(model, D)` (equilibrio, días para el margen objetivo, tramos de descuento, matriz, escenarios por días) suma la diferencia contra ese promedio:

```
ajuste(D) = (horasExtraTodo(D) − promedio por día × D) × (1 + estructura % + financiación + imprevistos)
```

con `horasExtraTodo(D)` = `overtimeAllMonthlyAt` (misma cuenta de §28 y §28.1 con D días), estructura = la parte % sobre directo o personal, financiación = tasa × días de Salarios ÷ 30 (+ la de la estructura) e imprevistos = % sobre todo lo anterior. En los días estimados el ajuste es 0. El equilibrio se busca día a día ("Hay reglas no lineales … u horas extra de todo el trabajo"). Antes el equilibrio daba días de más (ejemplo de la auditoría: por día, 2 personas, 10 h, 26 días, tarifa 900.000: con el promedio daba 11,2 días y en esos días se ganaba +1.291.742; ahora la ganancia en el equilibrio es 0).

Cambia equilibrio, días para el margen objetivo, evaluación de tramos y matriz de las cotizaciones con `mode: 'all'`; no el precio ni el costo estimados.

### 28.3 Cambio de modalidad con "algunas horas" (M8)

Las horas de `mode: 'some'` son por mes en fijo mensual y por trabajo / llamado en las demás. Si la modalidad cambia de una base a la otra, `hours50` y `hours100` se llevan a 0 con aviso (`applyContractModeChange`, misma regla que §25.1 V-03). Nunca se leen en la base nueva.

### 28.4 Cotizaciones nuevas sin cobros aparte

Una cotización creada desde una plantilla (o una plantilla guardada) sale sin adicionales, sin horas extra facturadas ni cargadas en el puesto, sin materiales facturados aparte, sin guardia y con fijo de guardia, plus, movilización, km incluidos/adicional y equipo en espera en 0 (`withoutSeparateCharges`, `quote-factory.js`); "Horas extra del trabajo" sí se copia. Un puesto agregado desde un perfil no copia sus horas extra por día. Las cotizaciones guardadas no cambian.

## 29. Costo por tiempo usado (2026-11-18)

Pedido del dueño: en un trabajo puntual (por ejemplo, la instalación de un generador) no tiene sentido preguntar "qué % de su costo fijo asigno a esta cotización". El recurso queda asignado al trabajo **las horas que dura el trabajo**; el % sólo vale cuando el recurso se asigna a un servicio que se cobra por mes.

Archivos: `js/domain/cost-basis.js` (`usesTimeBasis`, `billableHoursOf`), `labor-engine.js`, `equipment-engine.js`, `cost-engine.js`, `overtime-work-engine.js`.

**Cuándo rige.** `quote.costBasis === 'time'` **y** la unidad de cobro no es `month`. `costBasis` lo escribe el servicio al crear una cotización (`withTimeCostBasis`, en blanco o desde plantilla). Una cotización guardada no tiene el dato y calcula como siempre (§3, §4, §4.2). Si una cotización nueva se cobra por mes, rige el método de siempre: mes completo o la parte asignada.

**Personal** (por puesto):

```
horas facturables por mes = `billableHoursPerMonth` del puesto (viene del recurso) o, vacío, las horas normales del mes
valor de la hora          = costo fijo del mes por persona (sueldo y cargas + seguros, EPP, capacitación y traslado) ÷ horas facturables
horas por día             = las del servicio (`activity.hoursPerActiveDay`); las propias del puesto si son menos
costo por día de trabajo  = valor de la hora × horas por día × posiciones   (+ vianda y horas extra por día, como siempre)
fijo del mes              = 0   (sólo las horas extra por mes cargadas antes en el puesto)
```

En un día de trabajo trabaja una persona por posición: los relevos no suman horas. `assignment` y `fixedCostSharePct` no rigen (no se piden ni se validan).

**Equipos propios:**

```
horas facturables por mes = `billableHoursPerMonth` de la línea (de la ficha: horas disponibles × utilización esperada)
                            o, vacío, horas del día de trabajo × 22 días (× 30 si trabaja más de 12 h por día), nunca menos
                            que las horas normales de la cuadrilla (`defaultEquipmentBillableHours`)
tenerlo por día de trabajo = posesión del mes ÷ horas facturables × horas del día de trabajo × cantidad
```

El equipo queda ocupado las horas del día de trabajo aunque el motor ande menos. La operación (combustible, mantenimiento y neumáticos por hora) sigue a las horas de uso, sin cambios. Alquilados y tercerizados no cambian.

**Lo que se apoya en el personal:**

- Estructura "por empleado": `monto × Σ posiciones × horas por día ÷ horas facturables` por día de trabajo (antes: fijo por dotación equivalente).
- Horas extra de todo el trabajo (§28): cada hora ya está en el costo a valor normal, así que todas llevan sólo el recargo (no hay tope de horas pagas por el sueldo). Es lineal: el ajuste de §28.2 da 0.
- Standby: como siempre, sólo vianda y horas extra por día (no el tiempo de la gente).
- "Usado en" (Recursos): la cotización figura "se paga por uso (sin % de costos fijos)".

**Completitud.** Sin "Horas por día de trabajo" (regla `time_hours`, rojo) o con un puesto sin horas normales ni facturables (`time_hour_value`, rojo) el costo del recurso queda en $ 0: se pide el dato. El aviso `shared_fixed` no se emite.

**Límites conocidos (revisión de costos, 2026-11-18).** El tiempo de viaje de la gente y los días en espera sólo se cobran si se cuentan dentro de los días y las horas del trabajo. Una guardia (gente reservada) se cotiza por mes. Si las horas facturables cargadas superan las normales, la hora baja y esas horas no llevan recargo: son horas extra y se eligen en "Horas extra del trabajo".

**Consecuencias.** Con todo el costo por día de trabajo, el precio por unidad no depende de cuántas unidades se hagan por mes (salvo por lo que sea fijo del mes: materiales fijos, estructura de monto fijo). Los costos fijos quedan en 0 y el equilibrio no aplica. Un trabajo de más de un mes no necesita "meses de costo fijo": las horas ya lo cubren.

**Horas facturables.** Si la hora se calcula sobre las horas normales (176) y la gente vende 140, las 36 horas libres no las paga nadie. Por eso el recurso puede decir cuántas horas vende por mes: una sola vez, en Recursos.

Ejemplo (operario $ 2.000.000 por mes con cargas, 176 h normales, instalación de 3 días de 8 h):

| Caso | Costo del operario |
|---|---|
| Cotización guardada sin elegir dedicación (como siempre) | 2.000.000 |
| Cotización guardada, compartida al 13,64 % (24 ÷ 176) | 272.727 |
| Por tiempo usado: 24 h × 11.363,64 | 272.727 |
| Por tiempo usado con 140 h facturables: 24 h × 14.285,71 | 342.857 |

**Qué cambia en cotizaciones existentes:** nada. Tests: `tests/engines/tiempo-usado-2026-11.test.js`.


## 30. La unidad primero y categorías de gasto (0.10.0, 2026-11-18)

**Sin cambio de fórmulas ni de totales.** Es un cambio de cómo se arma la cotización y de cómo se muestra la estructura de costos.

**Modo derivado de la unidad.** Lo primero que se elige (paso "Contrato") es la unidad en que se le cobra al cliente: por mes, por trabajo, por hora, por día, por unidad (con su nombre: diagnóstico, válvula…) u otra del catálogo (viaje, m³, km, hora-hombre…). El modo del contrato (`contract.mode`, que el motor sigue leyendo) se deriva de la unidad con `modeForUnit` (`js/domain/contract.js`):

| Unidad | `contract.mode` |
|---|---|
| `month` | `monthly` |
| `job`, `milestone` | `closed` |
| cualquier otra | `on_demand` |

Cambiar la unidad aplica las mismas reglas de siempre: lo cargado en la unidad anterior se limpia con aviso (V-03, `applyUnitChange`), las "algunas horas" extra se limpian si cambia la base por mes ↔ por trabajo (M8, `applyContractModeChange`), con una tarifa cargada se pide convertirla (día ↔ hora) o borrarla, y por trabajo arranca en 1 trabajo por mes. "Hito" no se ofrece en cotizaciones nuevas (regla de un solo ítem), pero una cotización que lo tiene se sigue abriendo igual.

**Categorías de gasto (sin redundancias).** "¿Qué incluye el servicio?" ofrece 10: Personal, Vehículos, Equipos y maquinaria, Servicios de terceros, Herramientas, Insumos y consumibles, Materiales, EPP, Viáticos y alojamiento, Otros costos. `chemicals` (químicos) pasa a ser `supplies` (insumos) y `waste` (residuos) pasa a `other` (otros costos): al LEER un contrato guardado se traducen sin repetidos.

**Categoría de cada línea.** Cada material (`quote.materials[]`) y otro costo (`quote.otherCosts[]`) puede tener `component` ∈ {`tools`, `supplies`, `materials`, `ppe`, `other`}. Sin dato: un material es `materials` y un otro costo es `other`. Es un campo opcional nuevo (sin subir `SCHEMA_VERSION`); se valida como uno de esa lista. No cambia el costo de la línea ni a qué renglón de la EECC va (eso lo sigue diciendo `category` en los otros costos).

**Desglose por categoría.** `computeMaterials` devuelve `byComponent` (fijo mensual y variable por día de cada categoría, como `byCategory`). `componentCostAt(model, D, { category })` (`js/engines/cost-engine.js`) da el monto de cada categoría con D días de trabajo con la misma cuenta que `costAtActivity`:

```
monto(categoría) = Σ líneas [ fijo × meses de costo fijo + variable por día × D + costo por salida × salidas de más (sólo con "cada salida completa") ]
```

En `costStructure`, el renglón `materials` trae `children`: una fila por categoría con líneas en ese renglón (monto, fijo, variable por día, % del total). La suma de los montos de `children` es el monto del renglón y la de sus % mostrados (`roundPercentagesToTotal` con el % del renglón como total) es el % del renglón. Los otros costos con otra `category` (p. ej. un laboratorio en "Equipos y servicios externos") siguen en su renglón; en el paso Materiales se ven en la sección de su categoría de gasto.

**Pantalla.** El paso Materiales tiene una sección por categoría elegida (con su subtotal del motor) y nunca esconde una línea cargada. El Resultado muestra la EECC por categoría elegida (Materiales desglosado) y no muestra renglones en $ 0 de categorías no elegidas.

Tests: `tests/domain/unidad-primero-2026-11.test.js` y `tests/ui/unidad-primero-2026-11.test.js`.

### 30.1 Revisión de costos y UX (2026-11)

**Sin cambio de totales** (costo, piso, sugerido, EECC por renglón y matriz iguales en las 1.923 cotizaciones del banco de comparación). Cambian avisos, desgloses y textos:

- **Aviso de unidad (C1).** `unitIssues` sólo avisa si `contract.mode !== modeForUnit(unidad)` (modo guardado antes). `unitFitsContract` acepta en `on_demand` cualquier unidad que no sea `month`, `job` ni `milestone`: la lista por componentes (`contractUnits`) sólo ordena sugerencias.
- **Modo incoherente guardado (C2).** Elegir de nuevo la misma unidad deriva el modo (`applyModeDerivation`) sin limpiar cantidades ni tarifas; "¿Qué incluye?" guarda `modeForUnit(unit)`. No se corrige al abrir (cambiaría el precio de una cotización guardada).
- **Costo por categoría en Materiales (C3).** `componentCostSplitAt(model, D)` separa, por categoría de gasto, la parte que suma en el renglón Materiales (`inMaterials`, = `children` del Resultado) de la que "Va a" otros renglones (`elsewhere`, por renglón). `computeQuote(...).componentCosts` lo da con la actividad estimada y en la unidad de la cotización: `perJob = monto ÷ trabajos por mes` (precio cerrado; mismo divisor que el "Total del trabajo") y `perBilledUnit = monto ÷ unidades facturables del mes` (por hora, día o cantidad).
- **Adicionales (C4).** Una línea `source: 'extra'` con categoría Materiales va al hijo `other` ("Otros costos"). La suma de `children` sigue siendo el renglón.
- **Cobros de guardia (C6).** `applyContractModeChange(q, desde, hacia)`: si el modo nuevo no es `on_demand`, `rules.availabilityFeeMonthly`, `rules.calloutFeePerActivation` y `rules.minimumMonthlyGuarantee` (base en $) pasan a 0 con aviso (misma regla V-03 que el mínimo en unidades).
- **Días al pasar de cantidad a hora o día (U6).** `activity.activeDaysPerMonth` = los días que ya derivaba el motor (`normalizeActivity`: cantidad por mes ÷ cantidad por día; por trabajo, trabajos × días por trabajo), con aviso.
- **Nombre de la activación (U2).** En una cotización con componentes, `serviceType 'on_call'` (derivado del modo) se nombra "intervención" salvo que se cobre por llamado. Sólo texto: `serviceType` no cambia.

Tests: `tests/domain/unidad-primero-revision-2026-11.test.js` y `tests/ui/unidad-primero-revision-2026-11.test.js`.

## 31. Actualización de tarifas por estructura de costos (0.11, 2026-11-18)

Pedido del dueño: en Cotizaciones ver cada ítem con su unidad, valor y período base, y un botón **"Actualizar tarifa"** que la lleve a otro mes aplicando un % por categoría de la estructura de costos (EECC), ponderado por la incidencia de cada categoría. Código: `js/domain/rate-update.js`, `js/engines/rate-update-engine.js`, `rateUpdateOf` en `js/engines/quote-engine.js`.

**Categorías estándar** (los renglones de la EECC, "Insumos y materiales" abierto en sus tipos de 0.10.0; rótulos de 0.22.0, mismos ids, §37): Mano de obra, Equipos propios, Equipos y servicios de terceros, Combustible, Herramientas, Insumos y consumibles, Materiales, EPP especial, Otros gastos, Logística y viáticos, Gastos de estructura. Costo financiero e imprevistos no llevan % propio: se calculan como un % del resto y lo acompañan.

**Fórmula (índices encadenados, fórmula polinómica):**

```
w_i  = costo de la categoría i ÷ Σ costos de las categorías actualizables   (período base, actividad estimada)
I_i  = Π (1 + %_i,k ÷ 100)            índice acumulado de la categoría en las actualizaciones k
F    = Σ w_i × I_i                    factor acumulado
tarifa vigente = tarifa comercial de la cotización × F
```

En cada actualización el aumento del paso es `Σ s_i × %_i`, con `s_i = w_i × I_i ÷ F` la incidencia **vigente** (la primera vez `s_i = w_i`). Ejemplo del dueño: 60 % × 2 % + 40 % × 5 % = **3,2 %** (base $ 1.000 → $ 1.032). Si después la mano de obra sube 10 %: incidencias vigentes 59,3 % y 40,7 %, paso +5,93 %, tarifa $ 1.093,20 = 1.000 × (0,6 × 1,02 × 1,1 + 0,4 × 1,05). Si una categoría subió más, pesa más en la siguiente actualización.

- Margen e impuestos sobre la facturación son % del precio: al llevar costo y precio por el mismo factor, el margen % no cambia.
- La actualización **no toca los costos de la cotización**: se guarda en `quote.rateUpdate = { basePeriod, base, steps: [{ toPeriod, pcts }], previous }` con historial y "Deshacer la última".
- **Foto de la base:** en la primera actualización se guarda `base = { rate, amounts }` (tarifa y montos por categoría de ese momento). La tarifa vigente se calcula siempre sobre esa foto: editar la cotización después no reescribe el historial ni cuenta dos veces un aumento. Si la cotización cambió (otra tarifa u otros pesos), el cuadro lo avisa y ofrece "Tomar la cotización actual como nueva base" (período base = el vigente; el historial anterior queda en `previous`).
- **Estructura** cargada como % del costo directo o de la mano de obra acompaña sola (no lleva % propio); como monto fijo, por empleado o por hora, sí.
- **Cobros aparte** (cargos, materiales revendidos: "otros ingresos") no se actualizan con este cuadro y se avisa. El costo financiero se toma a tasa constante. El período base es el guardado o, si no, el mes de la fecha de la oferta; queda fijo desde la primera actualización.
- El período destino debe ser posterior al vigente. % entre −90 y 500 (puede bajar, p. ej. combustible).
- **Mano de obra ligada al sueldo (0.12.1):** el % de Mano de obra se propone solo con los aumentos cargados en cada convenio ("Aplicar aumento", 0.12.0) cuyo mes "desde" cae en (período vigente, período destino] (`proposeLaborRaisePct`). Por puesto: el remunerativo con SAC, vacaciones y cargas, y las horas extra suben con el % remunerativo; el no remunerativo con sus cargas y la vianda, con el % no remunerativo; seguro, EPP, capacitación, traslado y contribuciones fijas no cambian (igual que "Aplicar aumento"). Cada puesto pesa lo que aporta al renglón Mano de obra (reparto, tiempo usado y días estimados). Los puestos sin convenio con aumentos quedan afuera (se les supone el mismo aumento y se informa qué parte del costo cubre). El valor es editable (actas retroactivas) y no se pisa lo que escribió el usuario.

## 32. Personal por convenio: sueldo como en el recibo y aumentos (0.12.0, 2026-11-18)

**Pedido del dueño:** cargar el personal por convenio colectivo con "un bruto y listo" (remunerativo, no remunerativo y aportes) y aplicar los aumentos de cada convenio.

**Costo por persona y por mes** (cambia sólo si se cargan los datos nuevos; un puesto sin ellos cuesta lo mismo que antes):

```
Costo = Remunerativo × (1 + SAC % + Vacaciones %) × (1 + Cargas patronales % + ART %)
      + No remunerativo × (1 + Cargas sobre el no remunerativo %) + Contribuciones fijas del convenio
      + Remunerativo × Otras cargas y provisiones %   (auditoría externa K-09; 0 por defecto)
      + Seguros + EPP + Capacitación + Traslado
```

- *Remunerativo* = `basicMonthly` + `additionalsMonthly` (dato anterior). *No remunerativo* (`nonRemunerativeMonthly`) no lleva aguinaldo ni las cargas del remunerativo; sólo el % opcional del convenio *Cargas sobre el no remunerativo* (`nonRemunerativeChargesPct`, obra social, cuota sindical…; 0 por defecto). Las *contribuciones fijas* (`fixedContributionsMonthly`) son un monto sin cargas.
- *Otras cargas y provisiones* (`otherChargesPct`, parámetro del convenio, 0 por defecto): fondo de cese laboral, provisión por despido, ausentismo, licencias… en % del remunerativo, sin aguinaldo ni cargas encima. No entra en el costo empleador del recibo (es una provisión). En "Actualizar tarifa" se mueve con el aumento del remunerativo.
- *Aportes del trabajador* (`workerContributionsPct`, 17 % habitual): `Neto aproximado = Remunerativo + No remunerativo − Remunerativo × aportes %` (sin tope de base imponible ni Ganancias). **No cambian el costo**: los paga el trabajador de su bruto, y no entran en la foto de la cotización (no avisan "valores nuevos").
- *Costo empleador del mes* (sólo para comparar con el recibo, sin aguinaldo ni vacaciones prorrateados): `Remunerativo × (1 + Cargas % + ART %) + No remunerativo + Contribuciones fijas`.

**El puesto sigue a su convenio.** Parámetros del convenio: horas normales, recargo de horas extra, SAC, vacaciones, cargas patronales, ART, aportes del trabajador, contribuciones fijas y cargas sobre el no remunerativo. Al guardar un convenio, cada parámetro que cambió se actualiza en los puestos de ese convenio que tenían el valor anterior (clave por clave); un valor propio de un puesto no se toca. Un parámetro que el puesto no tiene cargado cuenta como igual.

**Aplicar aumento.** `remunerativo × (1 + r %)` sobre `basicMonthly`, `additionalsMonthly` y los valores propios de hora al 50 % / 100 %; `no remunerativo × (1 + n %)` sobre `nonRemunerativeMonthly` y `mealPerActiveDay` (n vacío = r). Redondeo al centavo. El mes del sueldo (`base.period`) pasa al mes del aumento si era anterior. El aumento se guarda en `agreement.raises[]` (`fromPeriod`, `remunerativePct`, `nonRemunerativePct`, `note`, `changes[]` con los valores antes y después de cada puesto). *Deshacer el aumento* (con confirmación) restaura cada puesto que todavía tiene los valores que dejó el aumento.

**Cotizaciones:** guardan la foto de sus recursos (§ snapshots): un aumento no cambia una cotización hecha; la avisa como "valores nuevos en Recursos". La foto suma `nonRemunerativeMonthly`, `nonRemunerativeChargesPct` y `fixedContributionsMonthly` sólo si están cargados (las huellas anteriores quedan iguales).

**Para actualizar tarifas:** `agreementRaiseFactor(agreement, desde, hasta)` = producto de `(1 + remunerativePct / 100)` de los aumentos con `fromPeriod` en `(desde, hasta]`; `null` sin historial, `1` si ninguno cae en la ventana. Un acta retroactiva cargada con "desde" igual o anterior al período base no entra: el módulo de tarifas debe permitir corregir el %. Con `{ part: 'nonRemunerative' }` da el del no remunerativo (para ponderar por la parte de cada uno en el costo).

## 33. Inflación esperada con precio fijo (K-01, 0.13.0, 2026-11-18)

**Pedido del dueño:** un contrato de varios meses con precio fijo (sin cláusula de ajuste) pierde margen mes a mes porque los costos suben y el precio no. La carga es una pregunta y, como mucho, un número. Código: `js/domain/price-adjustment.js`, `buildCostModel` en `js/engines/cost-engine.js`, traza `inflation` en `js/engines/quote-engine.js`.

**Pregunta** (paso del precio, sólo si **no** es precio cerrado y el contrato dura más de 1 mes): "¿El precio se ajusta durante el contrato?" → `quote.priceAdjustment = { mode, expectedMonthlyInflationPct }`.

- `adjusted` ("Sí, con una cláusula de ajuste"): nada cambia; se usa "Actualizar tarifa" (§31).
- `fixed` ("No, queda fijo todo el contrato"): se pide la inflación mensual que se espera (regla `inflationPct`, 0 a 30 %). RATEOS **nunca** propone un %: lo carga la empresa.
- Campo ausente (cotizaciones anteriores), `mode` null (cotización nueva sin decidir) o `adjusted` → apagado: mismos números de siempre.

**Fórmula.** Con π = inflación mensual ÷ 100 y n = meses de contrato, el mes k cuesta `C × (1 + π)^(k − 1)` (C = costo de hoy). El precio parejo cubre el costo promedio:

```
f = ((1 + π)^n − 1) / (n × π)          f = 1 si π < 1e-9 o n ≤ 1; no finito → no se aplica
Inflación esperada = (f − 1) × (directos + estructura + financiero + contingencia)
Costo promedio del contrato = costo de hoy × f
Último mes = costo de hoy × (1 + π)^(n − 1)
```

- Es un renglón nuevo de la EECC, **Inflación esperada (precio fijo)** (`inflation`), calculado en `buildCostModel` después de la contingencia, sobre las partes fija y variable de todo lo anterior (también la amortización y el costo de capital: con tasa real también suben en nominal). Tarifa mínima, sugerida, equilibrio, escenarios y composición del precio lo heredan por `costAtActivity`. "Cada salida se cuenta completa" y las horas extra de todo el trabajo también lo llevan. Apagado, el renglón no aparece en la EECC.
- En "Actualizar tarifa" acompaña sola (como financiero e imprevistos). Con precio fijo y actualizaciones cargadas la completitud avisa (son contradictorias).
- Ejemplo (golden `inflacion-precio-fijo-12-meses-3`): π 3 %, n 12 → f = 1,182669. Costo de hoy 40.000.000 → costo promedio 47.306.765,21 (+7.306.765,21); con margen 10 % e impuestos 10 % la tarifa objetivo pasa de 5.000.000 a 5.913.345,65 por día. El último mes cuesta 55.369.354,83: el margen del primer mes es 22,36 % y el del último −3,63 % (promedio del contrato 10 %).
- **Completitud** (§19, ítem `price_adjustment`, paso Precio): sin decidir en una cotización nueva → amarillo con **peso 0** (no cambia el puntaje); fijo sin % o con f > 2 → amarillo; decidido → verde. Las cotizaciones sin el campo no tienen el ítem. Avisos aparte (amarillos, se suman a los anteriores): `price_adjustment_updates` (precio fijo con actualizaciones de tarifa) y `price_adjustment_contingency` (**doble conteo**: con la inflación activa, la contingencia tiene habilitados con % > 0 los riesgos "Inflación" o "Variación de precios"; también lo dice la traza de la contingencia). La fórmula no cambia: se pide sacarlo de imprevistos.
- **Ver cálculo:** "Costo promedio del contrato = costo de hoy × f", con f y el factor del último mes (6 decimales), el costo del último mes, el margen del primer y del último mes y la nota "El % lo cargaste vos"; si el último mes da pérdida: "Los últimos meses dan pérdida; se compensan con lo que ganás de más al principio".
- **Pantalla:** la duración del contrato se carga en Servicio (en el paso del precio sólo se muestra, con "Cambiar"): queda un único número, el %.

## 34. Costo financiero del IVA (K-03, 0.14.0, 2026-11-18)

**Pedido del dueño:** si el fisco cobra el IVA antes de que pague el cliente, la empresa lo adelanta y financiarlo cuesta. Carga simple y guiada: una pregunta y dos números; la cuenta, por dentro. Código: `js/domain/vat-finance.js`, `createEconomicsContext` / `evaluateAt` / `requiredRatesAt` / `linearDecomposition` en `js/engines/economics-engine.js`, alivio en `buildCostModel` (`js/engines/cost-engine.js`), traza `financialCost` en `js/engines/quote-engine.js`.

**El IVA no es costo ni ganancia** (los montos de RATEOS siguen siendo sin IVA): sólo cuesta financiarlo. Por eso no entra a la EECC; va al **mismo divisor** que el margen y los impuestos sobre la facturación.

**Datos** (los carga la empresa; RATEOS **no** precarga 21 % ni el día 20, §7 de AGENTS.md):

- Configuración → Parámetros económicos, junto a "Tu condición frente al IVA": `settings.defaultVat = { ratePct, payLagDays }` (sólo se muestra con responsable inscripto o sin definir).
- Cotización: `quote.finance.vat = { applies, ratePct, payLagDays }`. Una cotización nueva copia los de la empresa; `applies = true` sólo si están los dos números y la empresa es responsable inscripta; si no, `null` (sin decidir).
- Paso Financiación: "¿Facturás con IVA?" Sí / No; con Sí, "IVA que facturás" (%, regla `vatRate`: 0 a < 100) y "Días entre que facturás y pagás el IVA" (regla `paymentDays`; ayuda: "Si facturás a fin de mes y el IVA vence el 20, son 20."), con "Usar los de mi empresa" si hay valores de la empresa.
- **Apagado** (resultado idéntico al de siempre): campo ausente (cotizaciones anteriores), `applies` null o false, falta un número o es inválido, o la empresa es **monotributista o exenta** (en ese caso `computeQuote` y el comparador de modelos ignoran el campo y la pregunta no se muestra). Productos: no aplica.

**Fórmula.** Con v = IVA %, L = días entre facturar y pagar el IVA y la tasa mensual del paso Financiación:

```
d      = max(0, plazo de cobro − L)                    días que se adelanta el IVA
t_iva  = v × tasa mensual / 100 × d / 30               puntos del precio (sin IVA)
g      = t + t_iva                                     lo que se descuenta de lo facturado
precio = Costo / (1 − m − g)                           (válido si m + g < 100)
Resultado = Facturación × (1 − t − t_iva) − Costo
```

- `billingTaxPct` (t) sigue siendo **sólo** los impuestos sobre la facturación: es lo que la pantalla muestra como "impuestos". El costo financiero del IVA va aparte (`kpis.vatFinancePct`, `kpis.vatFinance`) y el divisor combinado es `kpis.grossUpPct` (= t con K-03 apagado). Lo usan todas las cuentas de precio: tarifa mínima y objetivo (`requiredRatesAt`), resultado y margen (`evaluateAt`), equilibrio y días para el margen (`linearDecomposition`, búsqueda día a día), tramos de descuento, tarifa mínima sin otros ingresos, adicionales (`computeExtras`), escalera de márgenes (`priceLadder`), escenarios (recalculan con `computeQuote`) y comparador de modelos.
- Validación: margen + impuestos + t_iva < 100 (si no, margen inválido y error en `pricing.targetMarginPct`, como margen + impuestos).
- d ≤ 0 (se paga el IVA después de cobrar) → t_iva = 0.

**Crédito fiscal (alivio, criterio conservador).** El IVA de las compras baja el IVA que se paga, pero RATEOS sólo conoce con certeza el de los **externos** (alquilados y tercerizados) con la alícuota cargada y "recuperable sí / en parte (con %)":

```
crédito del mes = neto del externo × IVA % × parte recuperable        (sin percepciones)
crédito usado   = min(crédito, IVA que facturás % × costo antes del alivio)   (fijo y variable por separado)
alivio          = crédito usado × tasa mensual × d / 30
financiero      = max(0, financiero − alivio)                         (fijo y variable por separado)
```

**Tope:** el crédito sólo alivia hasta el IVA que se factura; como piso conservador de ese IVA se usa IVA % × costo antes del alivio (el precio nunca es menor que el costo). Lo que sobra es saldo a favor y no alivia nada (p. ej. vendés al 10,5 % y alquilás al 21 %). Con IVA 0 % no hay alivio. Todo lo demás (combustible, materiales, estructura, externos sin dato) cuenta como crédito 0: el costo nunca queda subestimado. Revisión de la 0.24.0 (P-6): esto sobrestima el costo financiero cuando hay combustible, materiales o mantenimiento con IVA recuperable; es a propósito (conservador) y no cambia en esta versión. El alivio baja el renglón Financiero de la EECC (y con él la contingencia). "Cada salida se cuenta completa" y las horas extra de todo el trabajo no llevan alivio (conservador).

**Composición del precio** (§13.2): fila y grupo propios **Costo financiero del IVA**, sólo si hay. Controles: Facturación = costo + impuestos + costo financiero del IVA + resultado; costo financiero del IVA = t_iva × facturación.

**Completitud** (ítem `vat_finance`, paso Financiación, sólo en cotizaciones con el campo): `applies` null con plazo de cobro > 0 → amarillo con **peso 0** ("¿Facturás con IVA?"); Sí con un número faltante → amarillo; activo → verde.

**Ver cálculo** (costo financiero): "Costo financiero del IVA = IVA × tasa × (plazo de cobro − días hasta pagar el IVA)/30" con los números, el monto del mes, el alivio por el IVA de los externos y la nota "El IVA no es costo ni ganancia: sólo cuesta financiarlo. Sólo se descuenta el IVA de los externos cargados (criterio conservador)." Las trazas de tarifa mínima, objetivo, resultado, equilibrio y días para el margen agregan "Costo financiero del IVA (puntos del precio)".

**Ejemplos** (golden):

- `iva-costo-financiero-gross-up`: costo 40.000.000, margen 10 %, impuestos 10 %, 10 días, cobro a 60 días, tasa 3 %, IVA 21 %, L = 20 → d = 40, t_iva = 0,84 puntos. Tarifa objetivo 5.000.000 → **5.053.057,10** por día; tarifa mínima 4.444.444,44 → 4.486.316,73; costo financiero del IVA del mes 424.456,80. El costo no cambia.
- `iva-costo-financiero-credito-externo`: lo mismo más un alquiler de 1.000.000 neto/día con IVA 21 % recuperable pagado al contado. Financiero 726.000 → 642.000 (alivio 2.100.000 × 3 % × 40/30 = 84.000); costo 50.726.000 → 50.642.000; tarifa objetivo 6.340.750 → **6.397.422,94**.

---

## 35. Personal tercerizado y salidas que sólo se preguntan si se pagan (0.15.0, 2026-11-19)

**Pedido del dueño:** el personal propio se carga en Recursos, con el sueldo completo; en la cotización sólo se lo elige. La excepción es la persona que se contrata afuera y se paga con un valor fijo, por hora, por día o por mes. Código: `js/engines/contracted-staff-engine.js`, `buildCostModel` (`js/engines/cost-engine.js`).

**Datos** (`quote.contractedStaff[]`, opcional): `role`, `people`, `rate` (lo que se le paga por la unidad, tal como llega a ser costo: sin IVA si la empresa lo recupera, con IVA si no), `unit` (`hour`, `day`, `month`; desconocida o ausente = `day`) y `hoursPerDay` (opcional, sólo con `hour`).

**Fórmulas** (por línea):

| Se paga | Costo |
|---|---|
| por hora | por día de trabajo = `people × rate × horas`, con `horas = hoursPerDay` de la línea o, vacío, las horas por día del trabajo (`activity.hoursPerActiveDay`); tope 24 |
| por día | por día de trabajo = `people × rate` |
| por mes | fijo del mes = `people × rate` |

- No lleva cargas sociales, aguinaldo, vacaciones ni horas extra: ya están en el valor acordado. Tampoco cuenta en la dotación (estructura "por empleado", cobertura de guardia, operador de un equipo, "N personas" del resultado) ni en los días de espera (standby). Sí pesa en la estructura "% sobre mano de obra" y "% sobre costo directo", porque es costo del rubro. En una cotización que se cobra en jornales, las personas tercerizadas por día o por hora cuentan para comparar lo cargado con lo facturado.
- **Por mes es el mes entero**, también en un trabajo de pocos días y "por tiempo usado" (§29 no rige: no hay horas propias que repartir). La pantalla lo dice en la línea y sugiere cargarlo por día.
- Las horas propias de la línea no se topean con las del trabajo: son las que se le pagan.
- **Actualizar tarifa (§31):** pesa en el renglón Mano de obra, pero no sigue a ningún convenio: `proposeLaborRaisePct` lo cuenta como costo sin cubrir (`otherLaborCost`), así el % propuesto informa qué parte del personal cubre.
- Va al rubro **Mano de obra** de la estructura de costos y a "Personal" de la composición del precio. En el flujo de caja se paga como **proveedor** (`payGroup: 'suppliers'`, días de pago a proveedores), no como sueldo.
- Por hora sin horas (ni de la línea ni del trabajo) cuesta $ 0 y la completitud lo pide (`contracted_staff_hours`, o la regla de horas del trabajo si ya las está pidiendo). Con personas y sin valor, la completitud lo pide (`contracted_staff`) y la cotización no es confiable. Una línea con personas y valor cuenta como personal cargado.
- Sin `contractedStaff` (todas las cotizaciones anteriores) no suma nada: ningún resultado cambia.

**Ejemplo:** 2 soldadores a 50.000 por día y un sereno a 600.000 por mes, 10 días de trabajo: `2 × 50.000 × 10 + 600.000 = 1.600.000` por mes en Mano de obra.

**Salidas (sólo presentación, `activationsMatter` en `js/domain/contract.js`).** "Días por salida", "salidas por día" y "salidas por mes" se preguntan y se muestran sólo si algo de la cotización se paga por salida: se cobra por llamado, trabajo, hito, viaje o km; hay traslado; un insumo u otro costo "por salida"; un alquilado o tercerizado que se paga por salida, viaje o km, con mínimo o con movilización aparte; un mínimo, un cargo o una movilización que se cobra por salida; o "se cobran salidas completas". Las cotizaciones sin "¿Qué incluye?" (anteriores) las muestran como siempre. El motor no cambia: los datos guardados se siguen usando igual. Con "¿Qué incluye?" elegido, la activación se nombra **salida** (antes "intervención"); cobrar por llamado o por trabajo conserva su nombre.


## 36. Horas de cada recurso en el trabajo (0.18.0, 2026-11-20)

**Pedido del dueño:** un recurso asignado a la cotización es ese recurso y se paga por mes; lo que la cotización tiene que saber es cuántas horas lo usa. Cada recurso dice sus horas (el chofer 5 h, la hidrogrúa 2 h por día) y "¿cuánto trabajás?" (días, trabajos, cantidad) sigue siendo una sola pregunta para toda la cotización:

```
costo del recurso = cantidad × horas por día en el trabajo × días de trabajo × valor de su hora
valor de la hora  = costo del mes ÷ horas del mes del recurso (§29)
```

**Personal (sin cambio de fórmula).** `coverageHoursPerDay` ya regía por tiempo usado (§29): las horas propias, hasta las del día de trabajo; vacío = el día de trabajo. Cambia la pantalla: es el primer dato del puesto y la cantidad (`positions`) viene en 1.

**Equipos propios por tiempo usado (cambio de fórmula, sólo con el dato nuevo).** Archivo: `js/engines/equipment-engine.js` (`computeEquipmentLine`, `assignedEquipmentHours`). Dato nuevo opcional de la línea: `assignedHoursPerDay` (0–24).

```
horas en el trabajo  = min(assignedHoursPerDay, horas del día de trabajo)        (24 si el servicio no las tiene)
horas andando        = hoursPerActiveDay de la línea o, vacío, las horas en el trabajo
horas de tenerlo     = min(max(horas en el trabajo, horas andando), horas del día de trabajo)   (sin horas del día: las horas andando)
tenerlo por día      = posesión del mes ÷ horas facturables × horas de tenerlo × cantidad
usarlo por día       = operación por hora × horas andando × cantidad
```

Sin `assignedHoursPerDay` (todas las cotizaciones anteriores): tenerlo por el día de trabajo entero y horas andando = las del día de trabajo, como en §29. Fuera de "por tiempo usado" el dato no se lee.

Caso (hidrogrúa con posesión de 1.000.000 por mes y 200 h por mes = 5.000 la hora, día de trabajo de 8 h):

| | Tenerla por día de trabajo |
|---|---|
| Antes (y hoy sin el dato) | 8 h × 5.000 = 40.000 |
| Con 2 h por día en el trabajo | 2 h × 5.000 = 10.000 |

**Límite conocido.** Si el equipo queda inmovilizado todo el día aunque trabaje 2 h (no puede ir a otro trabajo), hay que dejar el campo vacío o cargar el día entero: con 2 h, las otras 6 no las paga nadie.

**Avisos.** `resourcesPerDayCheck` (cobro por hora de equipo) compara lo facturado con las horas en el trabajo, y `equipment_hours` no pide las horas del día para un equipo que ya tiene las suyas. Las horas extra del trabajo (§28) siguen sumando la operación de todo equipo propio con horas, también el que está sólo una parte del día (límite conocido).

**Cobro por mes (sin cambio de fórmula).** La pantalla pide `assignedHoursPerMonth` ("Horas por mes en este servicio") y guarda el % explícito de siempre: `fixedCostSharePct = horas ÷ horas del mes del recurso × 100` con `assignment = 'shared'`; vacío, 0 o las horas del mes (o más) = `dedicated` / `reserved` sin %. Horas del mes: personal, `billableHoursPerMonth` o las normales; equipo propio, `billableHoursPerMonth` o `defaultEquipmentBillableHours`. Sólo en cotizaciones que se cobran por mes (en una anterior por día o por trabajo sigue la pregunta de dedicación con su %). Cargar 0 es lo mismo que vacío. El % queda guardado (AGENTS §5.1): no se recalcula solo si después cambian las horas del mes del recurso. Una línea compartida con % y sin horas (cargada antes) se sigue editando como %.

**Validación.** `coverageHoursPerDay` y `assignedHoursPerDay`: 0–24. `assignedHoursPerMonth`: 0–744.

Tests: `tests/engines/horas-por-recurso-2026-11.test.js`.

### 36.1 Una sola pregunta por recurso (0.19.0)

Sin cambio de fórmulas. `coverageHoursPerDay` (y, en personal por mes, `assignedHoursPerMonth`) se muestran como "Horas efectivas de trabajo"; `assignedHoursPerDay` (y `assignedHoursPerMonth` de un equipo) como "Horas asignado a esta cotización". "Cantidad" no se muestra en personal ni en equipos propios cuando es 1.

Equipo propio por tiempo usado: la pantalla pide sólo las horas asignado. Las horas con el motor andando (`hoursPerActiveDay`) vacías = las asignadas (regla de §36), así que el costo es

```
costo = horas asignado × valor hora
valor hora = tenerlo por mes ÷ horas del mes  +  usarlo por hora (combustible, mantenimiento, neumáticos)
```

Si se cargan menos horas andando (dato opcional), las quietas pagan sólo tenerlo. Un vehículo llega con 0 h andando en la locación: su valor hora es el de tenerlo y su uso va por km en la movilización (sin repetir amortización). El tiempo de viaje no se cobra solo: si el equipo queda ocupado mientras viaja, esas horas se suman a las asignadas (pendiente: llevarlas a la movilización).

### 36.2 Horas en la unidad de cobro (0.19.0)

Dato nuevo opcional de la línea de personal y de equipo propio: `assignedHoursPerUnit`. Sólo rige por tiempo usado y según la unidad de cobro (`resourceHoursBasis`, `js/domain/cost-basis.js`):

| Unidad de cobro | El dato es | Horas por día de trabajo |
|---|---|---|
| Contable (unidad propia, unidad, pieza, pozo, ensayo, lote, juego, etapa, conexión, junta, boca, viaje, contenedor) | horas por unidad | horas × unidades por día de trabajo |
| Trabajo o llamado | horas en el trabajo | horas ÷ días del trabajo (días de trabajo del mes ÷ trabajos del mes; sin eso, días por salida) |
| Día, hora, unidades de medida (km, m³, kg, HH…) | no se usa (se piden por día) | — |
| Mes | no se usa (§36: horas por mes → %) | — |

El resultado reemplaza, sólo para calcular, a `coverageHoursPerDay` (personal) o `assignedHoursPerDay` (equipo propio); después valen las reglas de §29 y §36, incluido el tope del día de trabajo. Sin rendimiento cargado (unidades por día o días) el dato no se aplica: cuenta el día entero. No se aplica a alquilados ni tercerizados. Al cambiar la unidad de cobro el dato se limpia y se avisa (`applyUnitChange`).

Caso: grúa con valor hora de tenerla $ 5.000 y usarla $ 16.000; 0,5 h por válvula; 4 válvulas por día → 2 h por día → $ 42.000 por día → $ 10.500 por válvula. Con 2 válvulas por día: 1 h por día → $ 21.000 por día → $ 10.500 por válvula (el costo por unidad no depende del ritmo).

**Aviso de horas de más:** si las horas por día de un recurso (cargadas o derivadas) superan las horas del día de trabajo, el motor sigue contando sólo las del día y agrega un aviso en la línea ("las horas de más no se están contando en el costo"). Antes el recorte era silencioso.

**0.20.0 · el rendimiento se pregunta una vez; las horas, por día.** Cobrando por cualquier cantidad (m³, tonelada, válvula, unidad propia…) ya no se preguntan "horas por unidad" (nadie sabe cuántas horas lleva un m³): el rendimiento del día (`activity.unitsPerActiveDay`, "unidades por día de trabajo") se carga en el paso 1 y cada recurso propio dice sus **horas por día de trabajo** (vacío = todo el día). El costo por unidad se calcula y se muestra:

```
costo por unidad = horas por día × valor hora ÷ unidades por día de trabajo
```

Hormigón por m³, 60 m³ por día: cuadrilla 4 × 8 h × $ 8.000 = $ 256.000 por día → $ 4.267 por m³; bomba 8 h × $ 25.000 → $ 3.333 por m³. Por válvula, 8 por día: grúa 4 h por día × $ 21.000 → $ 10.500 por válvula (lo mismo que 0,5 h por válvula). El dato `assignedHoursPerUnit` ya cargado se sigue convirtiendo igual (tabla de arriba) y se muestra en su línea; las líneas nuevas no lo piden. Por trabajo o llamado se siguen pidiendo las horas en el trabajo. **No cambia ningún resultado.**

### 36.3 Cobro por mes: las horas de uso no superan las asignadas (0.20.0)

Cobrando por mes, un equipo propio con "horas asignado por mes" (`assignedHoursPerMonth`) no puede andar más horas que las asignadas. Sus horas de uso por día de servicio quedan, como mucho, en:

```
horas de uso por día = min(horas de uso cargadas (vacío = horas de servicio por día), horas asignadas del mes ÷ días de servicio por mes)
```

(`capMonthlyRunningHours` en `js/domain/cost-basis.js`; se aplica sólo para calcular, no cambia lo guardado). Antes el uso (combustible, mantenimiento y neumáticos por hora) contaba el día entero de servicio aunque el equipo estuviera asignado unas pocas horas: el % sólo bajaba el costo de tenerlo. Las horas de uso cargadas más bajas se respetan (un vehículo con 0 h sigue en 0). Sólo aplica cobrando por mes y a un equipo compartido (horas asignadas menores que las de su mes); no aplica a alquilados, tercerizados ni a cotizaciones por tiempo usado.

Caso: hidrogrúa asignada 20 h por mes en un servicio de 22 días × 9 h. Antes: 198 h de uso. Ahora: 20 h de uso (0,91 h por día). **Cambia el resultado** de las cotizaciones por mes que tengan equipos con horas asignadas por mes menores que las del servicio: su costo de uso baja a las horas asignadas.

**Vehículos por tiempo usado (0.20.0):** un vehículo agregado a una cotización por tiempo usado queda con las horas de uso vacías, como cualquier equipo (vacío = las horas asignadas: valor hora completo). Antes nacía con 0 h de uso y un camión que trabaja no sumaba combustible ni mantenimiento por hora. Si el vehículo sólo lleva gente y queda estacionado, se carga 0 en "Horas con el motor andando" (paga sólo tenerlo; el combustible y el desgaste van por km en el traslado). Las líneas ya guardadas no cambian. Si ese vehículo además llega por sus medios con km cargados, el motor avisa en la línea (puede estar contando el viaje por hora y por km): las horas con el motor andando son las de trabajo; el viaje va por km.

### 36.4 Horas del mes que la cotización no paga (0.23.0)

Por tiempo usado cada recurso propio cuesta sus horas en el trabajo × su valor hora (§29, §36). El resto de su mes lo pagan otros trabajos. Si no los hay, el precio queda por debajo del costo real. No se cambia el cálculo: se avisa.

```
horas pagadas   = horas por día en el trabajo × días de trabajo estimados     (por persona o unidad)
horas del mes   = horas que dividen su costo del mes para el valor hora
% del mes       = horas pagadas ÷ horas del mes
sin cobrar acá  = (horas del mes − horas pagadas) × valor hora × personas o unidades
```

- Aviso `idle_capacity` si algún recurso propio tiene % del mes < 50 (`IDLE_NOTICE_BELOW_PCT`). Monto = suma de "sin cobrar acá" de esos recursos. **Desde la 0.25.3: < 90 %, con severidad según §36.7.**
- Aviso `over_capacity` si horas pagadas > horas del mes.
- Ejemplo: operador de $ 1.760.000 por mes y 176 h, 2 días de 8 h: paga 16 h (9 %); quedan 160 h × $ 10.000 = $ 1.600.000 por mes sin cobrar acá. Poniendo 16 h como horas que trabaja por mes, el valor hora pasa a $ 110.000 y la cotización paga el mes entero.
- "Usado en" (Recursos): la parte del mes de cada cotización por tiempo usado es ese mismo % × personas o unidades, con los datos crudos de la cotización (`timeShareOf`). Sin actividad estimada no hay %.
- No aplica cobrando por mes ni con el método anterior (ahí rige el % asignado).

### 36.5 Mes completo en esta cotización (0.24.1, auditoría de la 0.23.0)

La decisión "este recurso sólo tiene este trabajo" se guarda por recurso (`fullMonth: true` en la línea de personal o de equipo propio), no como un número de horas. Sólo aplica por tiempo usado; cobrando por mes o con el método anterior no hace nada. Sin el dato, todo calcula como antes.

```
personal con mes completo  = costo del mes por persona × personas (con relevos)     → costo FIJO del mes
equipo con mes completo    = tenerlo en el mes (amortización, seguro, capital…) × unidades → costo FIJO del mes
uso (mantenimiento y combustible por hora, viandas, horas extra por día)           → sigue por día, como siempre
```

Es el mismo cálculo que el método de siempre con el recurso dedicado al 100 % (§13, §29). Por qué no un número: el botón de la 0.23.0 escribía en "horas que trabaja por mes" las horas de la cotización (16 h), y el sueldo pasaba a ser costo por día. Caso: técnico de $ 3.200.000 y 160 h, 2 días de 8 h.

| | 0.23.0 (16 h escritas) | 0.24.1 (`fullMonth`) |
|---|---|---|
| 2 días | $ 3.200.000, equilibrio 0 días | $ 3.200.000 fijo, equilibrio con sentido |
| después se cambia a 4 días | $ 6.400.000 (dos sueldos) | $ 3.200.000 |
| después se cambia a 1 día | $ 1.600.000 (medio sueldo), sin aviso | $ 3.200.000 |

- `idle_capacity` no incluye a un recurso con mes completo; `over_capacity` sí, si el trabajo le pide más horas que las de su mes. Los dos avisos se devuelven juntos (antes el de exceso tapaba al otro).
- Relevos: un puesto con más personas que puestos tiene el mes de todas (`horas del mes × personas ÷ puestos`) y "sin cobrar acá" = costo del mes de todas las personas − lo que paga la cotización.
- Estructura por empleado: las personas con mes completo cuentan enteras (fijo); el resto, por sus horas.
- "Usado en": una línea con mes completo suma 100 % × personas o unidades. Las horas de las demás salen del motor (`quoteCapacityRows`), las mismas que cobra la cotización. Más de una cotización con el mes completo del mismo recurso se avisa.
- Las líneas que quedaron con horas escritas por el botón de la 0.23.0 no se tocan (no se pueden distinguir de un dato cargado a mano): si las horas del mes quedan por debajo de las del trabajo, `over_capacity` lo dice.

### 36.6 Sin "horas con el motor andando" fuera de un vehículo (0.25.2, 2026-11-29)

Por tiempo usado, un equipo propio que **no es vehículo** ya no tiene horas de uso aparte: cada hora asignada lleva su valor hora completo (tenerlo + usarlo: combustible, mantenimiento y neumáticos por hora). El dato `hoursPerActiveDay` guardado en esas líneas se ignora (el motor usa las horas asignadas, o el día de trabajo si no tiene). Un **vehículo** (`isVehicleEquipmentLine`: familia de vehículo, nombre de vehículo sin familia, o 0 h en la locación y viaja por sus medios) lo conserva: 0 = sólo viaja y su consumo y desgaste van por km en «¿Cómo llega?».

```
equipo (no vehículo) por día = horas asignadas × (tenerlo ÷ horas del mes + uso por hora)
```

**Qué cambia:** sólo las líneas por tiempo usado de equipos que no son vehículo y tenían cargadas horas andando distintas de las asignadas. Caso COT-0027: un autoelevador con 0 h andando no cobraba su mantenimiento de $ 30.000/h; ahora suma 8 h × $ 30.000 por día. Cobrando por mes o con el método anterior nada cambia. Pedido de Joaco: la pregunta "Horas con el motor andando" confundía y es la regla de una sola pregunta por recurso (§36.1).

Avisos (sin cambio de fórmula): un puesto que ya tiene `overtime_hours_over_month` no se repite en `over_capacity`; los puestos con las mismas horas van en un solo aviso; un equipo con mes completo no entra en `over_capacity` (cuesta su mes aunque trabaje más horas). Cada aviso dice de dónde sale cada número (días × horas del trabajo; horas normales = días de esa jornada; horas del mes del equipo cargadas o tomadas por defecto).

### 36.7 Equipo en la obra pero parado parte del día; avisos de horas (0.25.3, auditoría financiera de lanzamiento)

**A2 · horas que trabaja de verdad (cambio de fórmula, sólo con el dato nuevo).** Archivo: `js/engines/equipment-engine.js` (`computeEquipmentLine`, `workingHoursOf`). Dato nuevo opcional de la línea de equipo propio: `workingHoursPerDay` (0–24). No se reutiliza `hoursPerActiveDay` (en las líneas que no son vehículo trae valores viejos que §36.6 dejó de leer). Sólo rige por tiempo usado y en un equipo que **no** es vehículo (`isVehicleEquipmentLine`); un vehículo sigue con `hoursPerActiveDay` (§36.6).

```
horas asignadas (h_a)  = assignedHoursPerDay hasta el día de trabajo, o el día de trabajo (§36)
horas de trabajo (h_t) = min(workingHoursPerDay, h_a)          vacío / null / texto / negativo = h_a
tenerlo por día        = posesión del mes ÷ horas del mes × h_a × cantidad          (sin cambio)
usarlo por día         = (combustible + mantenimiento + neumáticos por hora) × h_t × cantidad
```

- Vacío = todas las asignadas: **ninguna cotización guardada cambia** (verificado con `computeQuote` antes y después en la demo, las plantillas, `tests/fixtures`, los casos del baseline y los escenarios y sondas del Test Lab: 172 casos, mismos totales y mismos avisos).
- 0 = está en la obra y no trabaja: sólo tenerlo. Más que las asignadas: se cuentan las asignadas y la línea avisa (`equipment.N.workingHoursPerDay`, severidad `warning`).
- Con "Sólo tiene este trabajo" (§36.5): tenerlo es el mes entero (fijo) y usarlo, por las horas de trabajo. Cobrando por mes o con el método anterior el dato no se lee: ahí la tarjeta ya pide las horas de uso por día (`hoursPerActiveDay`, con el tope de §36.3).
- Pantalla: dentro del plegable "Cambiar sus datos sólo en esta cotización" (o "Más detalle"), sólo si el equipo cobra algo por hora de uso (consumo, mantenimiento o neumáticos por hora) o ya tiene el dato. "Ver cálculo" muestra las dos cantidades de horas.
- Se conserva al "Actualizar en esta cotización" (`KEEP_ON_UPDATE`) y al duplicar. Sin cambio de esquema (campo opcional de la línea).

Caso (informe FINANCIERA-COSTOS §3): grupo electrógeno de 100 kVA, cobro por día, 20 días × 10 h; reposición $ 45.000.000 a 10 años y seguro $ 150.000 por año (posesión $ 387.500 por mes, 176 h por mes = $ 2.201,70 la hora); 12 L/h a $ 1.500 y $ 6.000/h de mantenimiento. Estructura 12 %, imprevistos 3 %, impuestos 4,5 %, margen 15 % (`tests/engines/parado-y-avisos-0-25-3.test.js`).

| | Equipos propios (mes) | Combustible (mes) | Sugerida por día |
|---|---:|---:|---:|
| Sin el dato (igual que 0.25.2) | 1.640.340,91 | 3.600.000 | 382.800 |
| `workingHoursPerDay = 2` | 680.340,91 (tenerlo 440.340,91 + mantenimiento 240.000) | 720.000 | 101.900 |

**Aviso `equipment_working_hours`** (informativo, paso Equipos, fuera del puntaje, nunca arriba del precio): por tiempo usado, un equipo propio que no es vehículo, sin `workingHoursPerDay`, con costo de uso por hora > 0 y cuyo uso en la cotización (combustible + mantenimiento + neumáticos del mes) supera lo que cuesta tenerlo en ella. Dice el monto del uso por mes y lleva al campo. No cambia ningún número.

**H3 · vehículo por nombre** (`looksLikeVehicleName`, `js/domain/equipment-catalog.js`): palabras enteras (con plurales comunes y «automóvil»). «Autoclave», «Plataforma autoelevable», «Hormigonera autopropulsada», «Combinada», «Microtunelera», y «Semielaborado» dejan de ser vehículo (un camión o un tractor con un implemento, como «Camión regador» o «Tractor con desmalezadora», sigue siendo vehículo: no se cambia su costo por el nombre): por tiempo usado su `hoursPerActiveDay` viejo ya no se lee (§36.6) y cobran su uso por hora en las horas asignadas. Siguen siendo vehículo «Camioneta 4x4», «Semi (tractor + semirremolque)», «Camión», «Hilux», «Combi», «Micro», «Auto». Ninguna línea de la demo, las plantillas, los fixtures ni el Test Lab cambia.

**A1 · umbrales de `idle_capacity`** (sin cambio de fórmula ni de totales; `js/engines/completeness-engine.js`):

| % del mes cubierto | Severidad |
|---|---|
| < 50 % (`IDLE_WARNING_BELOW_PCT`) | `warning` (como desde la 0.23.0; arriba del precio) |
| 50 % a < 90 % (`IDLE_NOTICE_BELOW_PCT`) | `info` (en su paso y en "Para tener en cuenta"), salvo que lo sin cobrar de la cotización supere el 5 % de su costo total del mes (`IDLE_WARNING_COST_PCT`): `warning` |
| ≥ 90 % | sin aviso |

Mismo texto, mismo monto y el mismo botón "Sólo tiene este trabajo". Caso del test: operario de $ 1.300.000 con 140 h por mes, 15 días × 6 h = 90 h (64 %): antes sin aviso; ahora avisa 50 h × $ 9.285,71 = $ 464.286 por mes sin cobrar (`warning`, pesa más del 5 % del costo); con un insumo de $ 50.000.000 por mes en la misma cotización, el mismo aviso es `info`.

**M1 · `over_capacity` de un equipo:** dice de dónde salen las horas de su mes (las cargadas en Recursos o en su tarjeta, o "176 h = 22 días de 8 h" por defecto), cuánto cobra de más por mes (horas de más × valor hora de tenerlo) y ofrece "Sólo tiene este trabajo" (botón en el paso Equipos). Si el aviso es sólo de equipos y lo que cobran de más pesa menos del 1 % del costo total del mes (`OVER_EQUIPMENT_WARNING_COST_PCT`), es `info`: queda en el paso, no arriba del precio. El aviso arriba del precio del Resultado sólo toma los `warning`.

## 37. Una sola lista "Insumos y materiales" (0.22.0, PLAN-2026-027)

**Sin cambio de fórmula.** Lo que cambia es dónde y cómo se carga; ningún total de una cotización guardada cambia (verificado con `computeQuote` antes y después en la demo, `tests/fixtures`, las plantillas y los escenarios del Test Lab: total, EECC con sus hijos, pesos de Actualizar tarifa y estado de completitud).

- **Un solo catálogo de tipos** (`js/domain/material-types.js`): `materials` (Material que queda en la obra), `supplies` (Insumo o consumible), `tools` (Herramienta menor, reposición), `ppe` (EPP especial), `other` (Otro gasto). El id es el `component` de siempre: el motor abre el renglón "Insumos y materiales" de la EECC en esos hijos (§6, 0.10.0) y Actualizar tarifa (§31) pondera cada uno, con los mismos ids y el mismo orden (las fotos guardadas siguen valiendo). Una línea sin tipo se lee como Materiales.
- **Gastos cargados antes** (`otherCosts[]`): ya no se agregan nuevos; los guardados suman exactamente igual que antes (§6, `computeOtherCostLine`), en el renglón de su categoría. "Pasar a la lista" (`otherCostToMaterialLine`, sólo `category = 'materials'`) los convierte en una línea con cantidad 1, unidad `global`, costo unitario = monto, sin merma ni logística, provista por la empresa y sin facturarse aparte: `fixed_monthly` → `per_month`, `per_active_day`, `per_activation` y `per_output` (con `usagePct` y la unidad producida) → la misma base. Da el mismo total, el mismo hijo, el mismo grupo de pago, la misma financiación, el mismo escenario de materiales y los mismos pesos de tarifa (invariante INV-32 del Test Lab).
- **Maestro sin uso (P-03):** una línea agregada desde Recursos nace con la cantidad vacía (suma $ 0 y la completitud lo pide con su nombre) y la base de la unidad de cobro (`defaultMaterialBasis`), nunca la cantidad ni la base del maestro. Antes un kit "1 por mes" agregado a una cotización por válvula se costeaba como 1 por válvula (× 40 válvulas por mes).
- **Gasto en Gastos de estructura con estructura cargada:** aviso informativo (`other_cost_structure_overlap`, no cambia el porcentaje de completitud): puede estar contado dos veces.
- **Presentación:** la EECC muestra sólo los tipos con monto; con el bloque "Insumos y materiales" marcado y nada cargado, un renglón "Insumos y materiales" en $ 0. "¿Qué incluye?" muestra 4 bloques (Personal, Equipos y vehículos, Insumos y materiales, Viajes) sobre los mismos componentes guardados.

## 38. Menos preguntas (0.24.0, PLAN-2026-028)

**Sin cambio de fórmula.** Cambian la pantalla, los textos y el paso al que apunta cada pendiente de la completitud; ningún número de una cotización o un producto cambia (foto de `computeQuote` antes y después: `tests/engines/tanda4-sin-cambio.test.js`).

- **Precio a mano, un campo.** "¿Ya tenés un precio?" escribe en `pricing.knownRate` si `pricingMode = 'known_rate'` y en `pricing.offeredRateOverride` en las demás. Con el mismo precio X las dos formas dan la misma tarifa comercial, facturación, resultado, margen, markup, equilibrio, costo, costo financiero e impuestos sobre la facturación (INV-33 del Test Lab, en todos los escenarios y sondas). "Borrar mi precio y usar el sugerido" pasa la cotización a `known_activity` con `knownRate = 0`: es una acción de la persona, no un cambio de regla.
- **IVA de un externo.** Una línea nueva nace con `vatRecoverable: null` (sin definir), con cualquier condición frente al IVA. "Sí" y sin definir recuperan la misma parte (`recoverableShare = 1`, `external-engine.js`), pero sólo "Sí" (o parcial) da crédito fiscal conocido (`knownVatCreditFactor`) al alivio del IVA de la cotización (K-03, `cost-engine.js`). Entonces: sin el IVA de la cotización aplicado, los dos dan el mismo costo, caja y tarifa; con el IVA aplicado, "Sí" baja el costo financiero en crédito × tasa × días / 30 y nunca cuesta más que sin definir (INV-34). El botón "Recupero el IVA de todos (responsable inscripto)" pasa a "Sí" los externos sin definir sólo después de una confirmación que dice cuánto baja el costo (motor antes y después). Los guardados no cambian solos (D6).
- **IVA de la cotización nueva.** Con la empresa responsable inscripta y los dos valores cargados nace con `finance.vat.applies = true` (`vat-finance.js`, como antes cuando la persona respondía "Sí"). Las cotizaciones guardadas no cambian.
- **Aportes del trabajador** (§ personal, `labor-engine.js`): se calculan sobre el remunerativo (básico + otros pagos remunerativos) y sólo dan el neto; no cambian el costo. Aguinaldo, vacaciones, contribuciones, ART y otras cargas también van sólo sobre el remunerativo; el no remunerativo suma al costo tal cual, más las cargas del convenio sobre el no remunerativo si las tiene. El rótulo ahora lo dice; `tests/engines/aportes-remunerativo-0-24.test.js` lo fija con un caso con no remunerativo cargado.
- **Productos: "Precio mínimo"** es el antes llamado "Precio piso": `costo ÷ (1 − t)` (§13.1), sin cambios.
- **Campos ocultos.** "Tiempo máximo de respuesta", "Categoría", "Valor actual", "Velocidad estimada", el combustible del modelo y los datos de identificación del equipo no entran en ninguna fórmula: se ocultan o se pliegan y se conservan. "Tercero contratado por nosotros" cuesta lo mismo que "Lo pago yo" (`costForUs: true`).
- **Revisión de la 0.24.0 (pantalla, sin fórmulas nuevas).**
  - "Te cuesta $ X · impuestos sobre lo que facturás $ T · ganás $ Y": X = `kpis.totalCost`, T = `kpis.billingTaxes`, Y = `kpis.profit` (en la unidad de cobro cuando la facturación es sólo la tarifa), así que X + T + Y = facturación (E2E-30).
  - Margen junto a "ganás" y en "Margen esperado" (`shownMarginPct`, `result-text.js`): el pedido (`targetMarginPct`) sólo con el precio sugerido, real ≥ pedido, diferencia < 1 punto y sin `guaranteeTopUp`; si no, `kpis.marginPct`. Caso: `especialista-24h-c2` con 10 días y mínimo de 20 unidades da 55,40 % (no 15 %).
  - Precio vacío en "ya tengo la tarifa" = "Borrar mi precio y usar el sugerido": `pricingMode = 'known_activity'`, `knownRate = 0`, `offeredRateOverride = null` (acción de la persona).
  - "Usar los de mi empresa" en el aviso de una cotización creada antes copia `settings.fuelPricePerLiter` y `settings.financeMonthlyRatePct` a la cotización: cambia sus números por una acción de la persona y lo dice. "Dejar estos" sólo quita la marca de ejemplo.
  - Cobrando por mes con "Movilización y viajes" oculto, "¿Cómo viaja el personal?" (`activity.daysPerActivation`) se ve en "El servicio" cuando mueve números o ya no es uno por día.

## 39. Menos preguntas, segunda parte (0.25.0, PLAN-2026-029)

**Sin cambio de fórmula.** Ninguna cotización ni producto guardado cambia sus números (foto `tests/fixtures/tanda4-sin-cambio-0-25.json`, sacada con el motor de la 0.24.0).

- **Ficha del equipo de Recursos** (`computeEquipmentUnit`). Con `billableHoursPerMonth > 0`: horas usadas = ese número; utilización = mín(horas ÷ horas disponibles × 100, 100) (100 sin horas disponibles); días usados = mín(días disponibles × horas ÷ horas disponibles, días disponibles) (revisión de la 0.25.0: sin el campo no se ejecuta, la foto no cambia). `costPerMonth = posesión del mes + operación por hora × horas usadas` y `costPerUsedHour = posesión del mes ÷ horas usadas + operación por hora`, como siempre. Sin el campo (o vacío, 0 o un texto): horas disponibles × utilización, los mismos resultados al centavo. Un equipo nuevo guardado con el campo escribe además horas disponibles = esas horas y utilización 100 %, así una versión anterior lee la misma ficha; mientras esos datos sean esa copia (100 % y disponibles = horas para clientes), se vuelven a escribir en cada guardado.
- **Línea de cotización desde Recursos** (`equipmentLineFromLibrary`): `billableHoursPerMonth` de la línea = el del equipo si lo tiene; si no, disponibles × utilización (como antes). Por eso el valor hora que muestra la cotización por tiempo usado es el $/hora de la ficha: con el campo, exactamente (el test tolera 1e-6); sin el campo, `equipmentBillableHours` redondea las horas a 2 decimales y la ficha no, así que sólo puede haber diferencia con disponibles × utilización de más de 2 decimales (con 176 h y 33,33 %: $ 27.325,70 contra $ 27.325,95); con datos enteros no hay. En una cotización a la utilización (no por tiempo usado), la ficha va a los días de la cotización y no usa las horas por mes de la línea.
- **Cotización nueva con unidad** (`createBlankQuote(opts, { unit })`): `unit` y `contract.mode = modeForUnit(unit)` (hora y día: a demanda; mes: mensual; trabajo: cerrado con `billableQuantityPerMonth = 1`). Sólo cotizaciones nuevas; sin unidad, como antes.
- **Productos.** "= N g por unidad" = cantidad por tanda ÷ unidades para vender por tanda (en g o ml debajo de 1 kg o 1 l) y "= N min de trabajo por unidad" = personas × minutos por tanda ÷ unidades para vender; son textos, no entran en `computeProduct`. `nonRemunerativeMonthly` del personal de producto suma al mes por persona sin cargas patronales (más `nonRemunerativeChargesPct` si hay; vacío = 0, como antes). `ownParams` sólo quita la marca de ejemplo; no cambia ningún número. La merma sigue siendo cantidad × (1 + merma) (D5).
- **Avisos** `client_fuel_external_not_summed` y `overtime_hours_over_month`: informativos (`completeness.notices`), fuera del puntaje y de los pendientes. El segundo avisa si días × horas por día > personas por puesto × `normalHoursPerMonth` × meses del trabajo (`monthsFactor`), como el control de siempre, sólo por tiempo usado, con "Horas extra del trabajo" = ninguna y sin horas extra cargadas en el puesto; dice las horas por persona y por mes, y agrupa los puestos iguales. El primero, en L/100 km o km/L, exige km de ruta. `unit_pending` (cotización creada con "Otra unidad…" sin elegir): informativo; se calcula por día, como siempre.
