// Cálculos del dashboard y de caja. Todo es puro (sin React) para poder testearlo.
import { ALL_PAYMENT_METHODS, type Expense, type PaymentMethod, type Product, type Sale, type StockAdjustment, type Unit } from '../types'
import { listSuppliers, NO_SUPPLIER, supplierKey } from './suppliers'
import { addDays, dayKey, formatCLP, formatDateLong, formatDayShort, formatQty, lineTotal, parseDayKey, startOfDay } from './utils'

export const activeSales = (sales: Sale[]) => sales.filter((s) => !s.voided)


// ---------- Resumen de un día ----------

export interface DaySummary {
  revenue: number
  cost: number
  grossProfit: number
  expenses: number
  cashExpenses: number
  /** Utilidad bruta − gastos */
  netProfit: number
  /** Total ventas − total gastos (lo que pide el módulo de caja) */
  cashNet: number
  transactions: number
  avgTicket: number
  byPayment: Record<PaymentMethod, number>
  /** Ventas en efectivo − gastos pagados desde la caja */
  expectedCash: number
}

export function summarizeDay(sales: Sale[], expenses: Expense[], key: string): DaySummary {
  const byPayment = Object.fromEntries(ALL_PAYMENT_METHODS.map((m) => [m, 0])) as Record<PaymentMethod, number>
  let revenue = 0
  let cost = 0
  let transactions = 0
  for (const s of sales) {
    if (s.voided || dayKey(s.date) !== key) continue
    revenue += s.total
    cost += s.cost
    transactions++
    byPayment[s.payment] += s.total
  }
  let exp = 0
  let cashExp = 0
  for (const e of expenses) {
    if (dayKey(e.date) !== key) continue
    exp += e.amount
    if (e.paidFromCash) cashExp += e.amount
  }
  const grossProfit = revenue - cost
  return {
    revenue,
    cost,
    grossProfit,
    expenses: exp,
    cashExpenses: cashExp,
    netProfit: grossProfit - exp,
    cashNet: revenue - exp,
    transactions,
    avgTicket: transactions ? revenue / transactions : 0,
    byPayment,
    expectedCash: byPayment['Efectivo'] - cashExp,
  }
}

/**
 * Resumen del día para mandarlo por WhatsApp (al dueño, a un hijo o al socio).
 * Texto simple, con lo mismo que muestra Caja y lo que más se vendió.
 */
export function daySummaryText(sales: Sale[], expenses: Expense[], key: string, businessName = ''): string {
  const s = summarizeDay(sales, expenses, key)
  const from = parseDayKey(key)
  const top = rankProducts(sales, from, new Date(addDays(from, 1).getTime() - 1))
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 3)
  const pays = ALL_PAYMENT_METHODS.filter((m) => s.byPayment[m] > 0).map((m) => `${m} ${formatCLP(s.byPayment[m])}`)
  const lines = [
    `🛒 ${businessName.trim() || 'Mi negocio'} — ${formatDateLong(from)}`,
    '',
    `Vendiste: ${formatCLP(s.revenue)} (${s.transactions} ${s.transactions === 1 ? 'venta' : 'ventas'})`,
  ]
  if (pays.length) lines.push(`  ${pays.join(' · ')}`)
  lines.push(`Gastaste: ${formatCLP(s.expenses)}`, `Te queda: ${formatCLP(s.cashNet)}`, `En el cajón debería haber: ${formatCLP(s.expectedCash)}`)
  if (top.length) {
    lines.push('', 'Lo que más se vendió:')
    for (const t of top) lines.push(`  • ${t.name}: ${formatQty(t.qty, t.unit)}${t.unit === 'kg' ? '' : ' un.'} (${formatCLP(t.revenue)})`)
  }
  return lines.join('\n')
}

/**
 * "Contar el cajón": diferencia entre lo contado y lo que debería haber
 * (sencillo del inicio + ventas en efectivo − gastos pagados con la caja).
 * Positivo = sobra plata; negativo = falta.
 */
export function drawerDifference(counted: number, startingCash: number, expectedCash: number): number {
  return counted - (startingCash + expectedCash)
}

// ---------- Ventas por hora ----------

export interface HourPoint {
  hour: number
  label: string
  total: number
  count: number
}

/**
 * Ventas agrupadas por hora del día. Con days > 1 devuelve el PROMEDIO diario
 * por hora, para comparar con un día normal.
 */
export function salesByHour(sales: Sale[], days: number, now: Date = new Date()): HourPoint[] {
  const from = addDays(startOfDay(now), -(days - 1)).getTime()
  const to = now.getTime()
  const totals = new Array<number>(24).fill(0)
  const counts = new Array<number>(24).fill(0)
  for (const s of sales) {
    if (s.voided) continue
    const d = new Date(s.date)
    const t = d.getTime()
    if (t < from || t > to) continue
    totals[d.getHours()] += s.total
    counts[d.getHours()]++
  }
  // Horario típico de un minimarket (7 a 23 h), ampliado si hay ventas fuera de él
  let first = 7
  let last = 23
  totals.forEach((v, h) => {
    if (v > 0) {
      first = Math.min(first, h)
      last = Math.max(last, h)
    }
  })
  const points: HourPoint[] = []
  for (let h = first; h <= last; h++) {
    points.push({
      hour: h,
      label: `${String(h).padStart(2, '0')}h`,
      total: Math.round(totals[h] / days),
      count: Math.round((counts[h] / days) * 10) / 10,
    })
  }
  return points
}

// ---------- Top productos ----------

export interface ProductRank {
  productId: string
  name: string
  unit: Unit
  qty: number
  revenue: number
  profit: number
}

export function rankProducts(sales: Sale[], from: Date, to: Date = new Date()): ProductRank[] {
  const map = new Map<string, ProductRank>()
  const a = from.getTime()
  const b = to.getTime()
  for (const s of sales) {
    if (s.voided) continue
    const t = new Date(s.date).getTime()
    if (t < a || t > b) continue
    for (const it of s.items) {
      const line = lineTotal(it.qty, it.unitPrice)
      const row = map.get(it.productId) ?? {
        productId: it.productId,
        name: it.name,
        unit: it.unit,
        qty: 0,
        revenue: 0,
        profit: 0,
      }
      row.qty += it.qty
      row.revenue += line
      row.profit += line - it.qty * it.unitCost
      map.set(it.productId, row)
    }
  }
  return [...map.values()]
}

export function topProducts(
  sales: Sale[],
  from: Date,
  by: 'qty' | 'revenue',
  limit = 5,
  to: Date = new Date(),
): ProductRank[] {
  return rankProducts(sales, from, to)
    .sort((x, y) => (by === 'qty' ? y.qty - x.qty : y.revenue - x.revenue))
    .slice(0, limit)
}

// ---------- Menor rotación ----------

export interface SlowMover {
  product: Product
  lastSold: Date | null
  /** Días desde la última venta (null = nunca vendido) */
  daysSince: number | null
  /** Plata "dormida" en bodega: stock × costo */
  stockValue: number
}

/** Productos con stock que no se venden hace `days` días o más */
export function slowMovers(products: Product[], sales: Sale[], days: number, now: Date = new Date()): SlowMover[] {
  const last = new Map<string, number>()
  for (const s of sales) {
    if (s.voided) continue
    const t = new Date(s.date).getTime()
    for (const it of s.items) {
      if ((last.get(it.productId) ?? 0) < t) last.set(it.productId, t)
    }
  }
  const limit = now.getTime() - days * 86_400_000
  return products
    .filter((p) => p.stock > 0)
    .map((p) => {
      const t = last.get(p.id)
      return {
        product: p,
        lastSold: t ? new Date(t) : null,
        daysSince: t ? Math.floor((now.getTime() - t) / 86_400_000) : null,
        stockValue: p.stock * p.cost,
      }
    })
    .filter((m) => m.lastSold === null || m.lastSold.getTime() < limit)
    .sort((x, y) => y.stockValue - x.stockValue)
}

// ---------- Serie diaria (últimos N días) ----------

export interface DayPoint {
  key: string
  label: string
  ventas: number
  utilidad: number
  gastos: number
}

export function dailySeries(sales: Sale[], expenses: Expense[], days: number, endKey: string = dayKey()): DayPoint[] {
  const end = parseDayKey(endKey)
  const points: DayPoint[] = []
  const index = new Map<string, DayPoint>()
  for (let i = days - 1; i >= 0; i--) {
    const d = addDays(end, -i)
    const p: DayPoint = { key: dayKey(d), label: formatDayShort(d), ventas: 0, utilidad: 0, gastos: 0 }
    points.push(p)
    index.set(p.key, p)
  }
  for (const s of sales) {
    if (s.voided) continue
    const p = index.get(dayKey(s.date))
    if (!p) continue
    p.ventas += s.total
    p.utilidad += s.total - s.cost
  }
  for (const e of expenses) {
    const p = index.get(dayKey(e.date))
    if (p) p.gastos += e.amount
  }
  return points
}

// ---------- Reportes por período ----------

export interface PeriodTotals {
  ventas: number
  ganancia: number
  gastos: number
  transacciones: number
  /** Días con al menos una venta (un negocio nuevo o que cierra domingos no baja su promedio) */
  diasConVentas: number
}

/** Totales entre dos momentos (ambos incluidos) */
export function periodTotals(sales: Sale[], expenses: Expense[], from: Date, to: Date): PeriodTotals {
  const a = from.getTime()
  const b = to.getTime()
  const out: PeriodTotals = { ventas: 0, ganancia: 0, gastos: 0, transacciones: 0, diasConVentas: 0 }
  const dias = new Set<string>()
  for (const s of sales) {
    if (s.voided) continue
    const t = new Date(s.date).getTime()
    if (t < a || t > b) continue
    out.ventas += s.total
    out.ganancia += s.total - s.cost
    out.transacciones++
    dias.add(dayKey(s.date))
  }
  out.diasConVentas = dias.size
  for (const e of expenses) {
    const t = new Date(e.date).getTime()
    if (t >= a && t <= b) out.gastos += e.amount
  }
  return out
}

export interface ShareRow {
  name: string
  total: number
  /** % del total, de 0 a 100 */
  pct: number
}

/** Ordena de mayor a menor; lo que no cabe en `limit` se junta en "Otros" para no llenar de filas */
function toShares(acc: Map<string, number>, limit: number): ShareRow[] {
  const sum = [...acc.values()].reduce((a, v) => a + v, 0)
  const sorted = [...acc.entries()].sort((a, b) => b[1] - a[1])
  const top = sorted.length > limit ? sorted.slice(0, limit - 1) : sorted
  const rest = sorted.slice(top.length).reduce((a, [, v]) => a + v, 0)
  // Si ya existe una categoría "Otros", lo que sobra se suma a ella (no dos filas iguales)
  const others = top.find(([name]) => name === 'Otros')
  const rows = others ? top.map(([name, v]): [string, number] => [name, name === 'Otros' ? v + rest : v]) : rest > 0 ? [...top, ['Otros', rest] as [string, number]] : top
  return rows.map(([name, total]) => ({ name, total, pct: sum ? (total / sum) * 100 : 0 }))
}

/** Suma cada línea vendida en el período en el grupo que diga `group` */
function shareOfLines(sales: Sale[], from: Date, to: Date, limit: number, group: (it: Sale['items'][number]) => string): ShareRow[] {
  const a = from.getTime()
  const b = to.getTime()
  const acc = new Map<string, number>()
  for (const s of sales) {
    if (s.voided) continue
    const t = new Date(s.date).getTime()
    if (t < a || t > b) continue
    for (const it of s.items) {
      const key = group(it)
      acc.set(key, (acc.get(key) ?? 0) + lineTotal(it.qty, it.unitPrice))
    }
  }
  return toShares(acc, limit)
}

export function salesByCategory(sales: Sale[], from: Date, to: Date, limit = 7): ShareRow[] {
  return shareOfLines(sales, from, to, limit, (it) => it.category || 'Otros')
}

/** Ventas por proveedor, según quién trae HOY cada producto (lo que no tiene, va a "Sin proveedor") */
export function salesBySupplier(sales: Sale[], products: Product[], from: Date, to: Date, limit = 7): ShareRow[] {
  const names = new Map(listSuppliers(products).map((s) => [s.key, s.name]))
  const byProduct = new Map(products.map((p) => [p.id, supplierKey(p.supplier)]))
  return shareOfLines(sales, from, to, limit, (it) => names.get(byProduct.get(it.productId) ?? '') ?? NO_SUPPLIER)
}

/** Cuánto entra por cada forma de pago. Débito y Crédito (ventas antiguas) cuentan como Tarjeta. */
export function salesByPayment(sales: Sale[], from: Date, to: Date): ShareRow[] {
  const a = from.getTime()
  const b = to.getTime()
  const acc = new Map<string, number>()
  for (const s of sales) {
    if (s.voided) continue
    const t = new Date(s.date).getTime()
    if (t < a || t > b) continue
    const key = s.payment === 'Débito' || s.payment === 'Crédito' ? 'Tarjeta' : s.payment
    acc.set(key, (acc.get(key) ?? 0) + s.total)
  }
  return toShares(acc, 4)
}

export interface WeekdayPoint {
  label: string
  /** Venta promedio de ese día de la semana */
  total: number
}

const WEEKDAYS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']

/**
 * Productos distintos vendidos sin costo anotado. Toda su venta cuenta como ganancia, así que
 * la ganancia sale más alta de lo real (pasa mucho en bazares que no anotan los costos).
 */
export function soldWithoutCost(sales: Sale[], from: Date, to: Date): number {
  const a = from.getTime()
  const b = to.getTime()
  const ids = new Set<string>()
  for (const s of sales) {
    if (s.voided) continue
    const t = new Date(s.date).getTime()
    if (t < a || t > b) continue
    for (const i of s.items) if (i.unitCost <= 0 && i.unitPrice > 0) ids.add(i.productId)
  }
  return ids.size
}

/** Venta promedio por día de la semana en los últimos `days` días, partiendo el lunes (solo días con ventas) */
export function salesByWeekday(sales: Sale[], days: number, endKey: string = dayKey()): WeekdayPoint[] {
  const totals = new Array<number>(7).fill(0)
  const index = new Map<string, number>()
  const end = parseDayKey(endKey)
  for (let i = 0; i < days; i++) {
    const d = addDays(end, -i)
    index.set(dayKey(d), (d.getDay() + 6) % 7) // lunes = 0
  }
  const daysSold = new Set<string>()
  for (const s of sales) {
    if (s.voided) continue
    const key = dayKey(s.date)
    const w = index.get(key)
    if (w === undefined) continue
    totals[w] += s.total
    daysSold.add(key)
  }
  const times = new Array<number>(7).fill(0)
  for (const key of daysSold) times[index.get(key)!]++
  return WEEKDAYS.map((label, i) => ({ label, total: times[i] ? Math.round(totals[i] / times[i]) : 0 }))
}

// ---------- Márgenes ----------

/** Margen sobre el precio de venta: (venta − costo) / venta */
export function marginPct(cost: number, price: number): number {
  if (!price) return 0
  return ((price - cost) / price) * 100
}

export interface MarginRow {
  product: Product
  unitProfit: number
  margin: number
}

export function marginRows(products: Product[]): MarginRow[] {
  return products.map((p) => ({ product: p, unitProfit: p.price - p.cost, margin: marginPct(p.cost, p.price) }))
}

export interface CategoryMargin {
  category: string
  margin: number
  products: number
}

/** Margen promedio por categoría, ponderado por precio (no se distorsiona con productos baratos) */
export function categoryMargins(products: Product[]): CategoryMargin[] {
  const acc = new Map<string, { cost: number; price: number; n: number }>()
  for (const p of products) {
    const row = acc.get(p.category) ?? { cost: 0, price: 0, n: 0 }
    row.cost += p.cost
    row.price += p.price
    row.n++
    acc.set(p.category, row)
  }
  return [...acc.entries()]
    .map(([category, r]) => ({ category, margin: marginPct(r.cost, r.price), products: r.n }))
    .sort((a, b) => b.margin - a.margin)
}

export interface InventoryValue {
  atCost: number
  atPrice: number
  potentialProfit: number
  /** Margen del inventario completo ponderado por stock */
  margin: number
  units: number
}

export function inventoryValue(products: Product[]): InventoryValue {
  let atCost = 0
  let atPrice = 0
  let units = 0
  for (const p of products) {
    const s = Math.max(0, p.stock)
    atCost += s * p.cost
    atPrice += s * p.price
    units += p.unit === 'un' ? s : 0
  }
  return { atCost, atPrice, potentialProfit: atPrice - atCost, margin: marginPct(atCost, atPrice), units }
}

export interface MonthLosses {
  /** "No sé, falta" + conteos que dieron menos: la plata que no se sabe adónde se fue */
  missing: number
  /** Vencidos y rotos (normales: se muestran aparte para no culpar a nadie) */
  spoiled: number
  /** Conteos que dieron MÁS de lo que decía la caja (se muestra aparte, no se resta) */
  extra: number
  /** Los que más faltaron, de mayor a menor */
  top: { productId: string; name: string; amount: number }[]
}

/** Mermas del mes de `now`, a precio de costo */
export function monthLosses(adjustments: StockAdjustment[], now: Date = new Date(), limit = 5): MonthLosses {
  const month = dayKey(now).slice(0, 7)
  const out: MonthLosses = { missing: 0, spoiled: 0, extra: 0, top: [] }
  const byProduct = new Map<string, MonthLosses['top'][number]>()
  for (const a of adjustments) {
    if (dayKey(a.date).slice(0, 7) !== month) continue
    const amount = lineTotal(Math.abs(a.diff), a.unitCost)
    if (a.diff > 0) out.extra += amount
    else if (a.reason === 'vencio' || a.reason === 'se_rompio') out.spoiled += amount
    else {
      out.missing += amount
      const row = byProduct.get(a.productId) ?? { productId: a.productId, name: a.name, amount: 0 }
      row.amount += amount
      byProduct.set(a.productId, row)
    }
  }
  out.top = [...byProduct.values()].sort((x, y) => y.amount - x.amount).slice(0, limit)
  return out
}

/** Variación porcentual; null si no hay base de comparación */
export function pctChange(current: number, previous: number): number | null {
  if (!previous) return null
  return ((current - previous) / previous) * 100
}
