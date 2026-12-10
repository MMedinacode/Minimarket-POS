// Modelo de datos del Excel: cómo se leen las filas importadas y cómo se arman
// las hojas exportadas. No depende de SheetJS, así el visor y los tests lo usan
// directo; excel-io.ts es quien lee y escribe los archivos .xlsx.
import type { AppData, Expense, Product, Rotation, Sale, Settings, Unit } from '../types'
import { activeSales, marginPct, salesByCategory, salesBySupplier, type ShareRow } from './analytics'
import { BOOKS_CATEGORY, isIsbnCode } from './books'
import { inferCategory, matchCategory } from './categories'
import { STATUS_LABEL, buildVelocityMap, getStockInfo } from './stock'
import { cleanSupplier } from './suppliers'
import { dayKey, formatTime, lineTotal, normalizeText, parseLocaleNumber, parseQty, roundQty, uid } from './utils'

/** Columnas oficiales del Excel de inventario (en este orden) */
export const INVENTORY_COLUMNS = [
  'CodigoBarras',
  'Nombre',
  'Categoria',
  'PrecioCosto',
  'PrecioVenta',
  'Stock',
  'Rotacion',
  'Unidad',
  'StockMinimo',
  'StockAviso',
  'Proveedor',
] as const

type Field = 'barcode' | 'name' | 'category' | 'cost' | 'price' | 'stock' | 'rotation' | 'unit' | 'minStock' | 'warnStock' | 'supplier'

/** Nombres de columna aceptados (sin tildes, espacios ni símbolos) */
const ALIASES: Record<Field, string[]> = {
  barcode: ['codigobarras', 'codigodebarras', 'codbarras', 'codigo', 'cod', 'ean', 'sku', 'barcode', 'plu'],
  name: ['nombre', 'producto', 'nombreproducto', 'descripcion', 'detalle', 'articulo'],
  category: ['categoria', 'rubro', 'familia', 'seccion', 'tipo'],
  cost: ['preciocosto', 'costo', 'costounitario', 'preciocompra', 'compra'],
  price: ['precioventa', 'precio', 'venta', 'pvp', 'preciounitario', 'valor'],
  stock: ['stock', 'cantidad', 'existencias', 'unidades', 'inventario', 'stockactual'],
  rotation: ['rotacion', 'rotacionaltamediabaja', 'velocidad', 'movimiento'],
  unit: ['unidad', 'um', 'unidadmedida', 'unidaddemedida', 'medida'],
  // Rojo ("muy poco") y amarillo ("queda poco")
  minStock: ['stockminimo', 'minimo', 'stockcritico', 'alertastock', 'rojo', 'stockrojo'],
  warnStock: ['stockaviso', 'aviso', 'stockamarillo', 'amarillo', 'stockcerca', 'cercadecritico', 'stockbajo'],
  supplier: ['proveedor', 'proveedores', 'distribuidor', 'distribuidora', 'quienlotrae', 'empresa'],
}

const REQUIRED: Field[] = ['name', 'price']

const FIELD_LABEL: Record<Field, string> = {
  barcode: 'CodigoBarras',
  name: 'Nombre',
  category: 'Categoria',
  cost: 'PrecioCosto',
  price: 'PrecioVenta',
  stock: 'Stock',
  rotation: 'Rotacion',
  unit: 'Unidad',
  minStock: 'StockMinimo',
  warnStock: 'StockAviso',
  supplier: 'Proveedor',
}

const headerKey = (h: unknown) => normalizeText(String(h ?? '')).replace(/[^a-z0-9]/g, '')

function detectField(header: unknown): Field | null {
  const key = headerKey(header)
  if (!key) return null
  for (const [field, list] of Object.entries(ALIASES) as [Field, string[]][]) {
    if (list.includes(key)) return field
  }
  // "Rotacion (Alta/Media/Baja)", "Stock mínimo sugerido", etc.
  if (key.startsWith('rotacion')) return 'rotation'
  if (key.startsWith('stockminimo')) return 'minStock'
  if (key.startsWith('stockaviso')) return 'warnStock'
  if (key.startsWith('codigo')) return 'barcode'
  return null
}

export interface ProductDraft {
  barcode: string
  name: string
  category: string
  cost: number
  price: number
  stock: number
  unit: Unit
  rotation: Rotation
  minStock: number | null
  warnStock: number | null
  supplier?: string
  /**
   * Datos que el Excel NO traía (columna ausente o celda vacía) y se rellenaron con un valor por
   * defecto. Si el producto ya existe, se conservan los suyos: una lista del proveedor con solo
   * nombre y precio no debe dejar el stock ni el costo en 0.
   */
  keep?: KeepField[]
}

export type KeepField = 'cost' | 'stock' | 'unit' | 'rotation' | 'category' | 'minStock' | 'warnStock' | 'supplier'

export interface ImportRow {
  /** Número de fila tal como se ve en Excel */
  excelRow: number
  /** Código y nombre tal como venían, para ubicar la fila aunque tenga errores */
  preview: { barcode: string; name: string }
  draft: ProductDraft | null
  errors: string[]
  warnings: string[]
}

export interface ParsedImport {
  headerRow: number
  columns: Partial<Record<Field, number>>
  missingColumns: string[]
  rows: ImportRow[]
}

function parseRotation(v: unknown): Rotation | null {
  const s = normalizeText(String(v ?? ''))
  if (!s) return null
  if (['alta', 'a', 'alto', 'high', 'rapida'].includes(s)) return 'Alta'
  if (['media', 'm', 'medio', 'medium', 'normal'].includes(s)) return 'Media'
  if (['baja', 'b', 'bajo', 'low', 'lenta'].includes(s)) return 'Baja'
  return null
}

function parseUnit(v: unknown): Unit | null {
  const s = normalizeText(String(v ?? '')).replace(/\./g, '')
  if (!s) return null
  if (['kg', 'kilo', 'kilos', 'kilogramo', 'kilogramos', 'granel', 'peso'].includes(s)) return 'kg'
  if (['un', 'u', 'und', 'unid', 'unidad', 'unidades', 'c/u', 'cu'].includes(s)) return 'un'
  return null
}

/** Códigos de barra: Excel los guarda como número y puede agregar ".0" o notación científica */
function parseBarcode(v: unknown): string {
  if (typeof v === 'number') return Number.isInteger(v) ? v.toFixed(0) : String(v)
  const code = String(v ?? '').trim().replace(/\s+/g, '')
  // El ISBN suele venir con guiones, pero la pistola lee solo los números
  const isbn = code.replace(/-/g, '')
  return isIsbnCode(isbn) ? isbn : code
}

/**
 * Convierte las filas crudas de la hoja (arreglo de arreglos) en productos
 * validados. Busca la fila de encabezados en las primeras 10 filas, así funciona
 * aunque el Excel tenga un título arriba.
 */
export function parseInventoryRows(aoa: unknown[][], knownCategories: readonly string[]): ParsedImport {
  let headerRow = -1
  let columns: Partial<Record<Field, number>> = {}
  for (let r = 0; r < Math.min(aoa.length, 10); r++) {
    const found: Partial<Record<Field, number>> = {}
    ;(aoa[r] ?? []).forEach((cell, c) => {
      const f = detectField(cell)
      if (f && found[f] === undefined) found[f] = c
    })
    if (Object.keys(found).length >= 2) {
      headerRow = r
      columns = found
      break
    }
  }

  if (headerRow === -1) {
    return {
      headerRow: -1,
      columns: {},
      missingColumns: REQUIRED.map((f) => FIELD_LABEL[f]),
      rows: [],
    }
  }

  const missingColumns = REQUIRED.filter((f) => columns[f] === undefined).map((f) => FIELD_LABEL[f])
  if (missingColumns.length) return { headerRow: headerRow + 1, columns, missingColumns, rows: [] }

  const get = (row: unknown[], f: Field) => (columns[f] === undefined ? undefined : row[columns[f]!])
  const seenBarcodes = new Map<string, number>()
  const seenNames = new Map<string, number>()
  const rows: ImportRow[] = []

  for (let r = headerRow + 1; r < aoa.length; r++) {
    const row = aoa[r] ?? []
    if (row.every((c) => c === null || c === undefined || String(c).trim() === '')) continue
    const excelRow = r + 1
    const errors: string[] = []
    const warnings: string[] = []

    const name = String(get(row, 'name') ?? '').trim().replace(/\s+/g, ' ')
    if (!name) errors.push('Falta el nombre')

    const barcode = parseBarcode(get(row, 'barcode'))
    const nameKey = normalizeText(name)
    if (barcode) {
      const prev = seenBarcodes.get(barcode)
      if (prev) errors.push(`Código repetido (ya está en la fila ${prev})`)
    } else if (name) {
      const prev = seenNames.get(nameKey)
      if (prev) errors.push(`Producto sin código repetido (fila ${prev})`)
    }

    const price = parseLocaleNumber(get(row, 'price'))
    if (price === null || price <= 0) errors.push('Precio de venta inválido')

    const keep: KeepField[] = []
    let cost = parseLocaleNumber(get(row, 'cost'))
    if (cost === null || cost < 0) {
      warnings.push('Sin costo: si el producto ya existe se mantiene; si es nuevo, queda en $0')
      keep.push('cost')
      cost = 0
    } else if (price !== null && cost > price) {
      warnings.push('El costo es mayor que el precio (se vende a pérdida)')
    }

    let unit = parseUnit(get(row, 'unit'))
    if (!unit) {
      keep.push('unit')
      unit = 'un'
    }

    let stock = parseLocaleNumber(get(row, 'stock'))
    if (stock === null) {
      warnings.push('Sin stock: si el producto ya existe se mantiene; si es nuevo, queda en 0')
      keep.push('stock')
      stock = 0
    } else if (stock < 0) {
      warnings.push('Stock negativo: se dejó en 0')
      stock = 0
    } else if (unit === 'un' && !Number.isInteger(stock)) {
      warnings.push('Stock con decimales en producto por unidad: se redondeó')
    }

    let rotation = parseRotation(get(row, 'rotation'))
    if (!rotation) {
      if (String(get(row, 'rotation') ?? '').trim()) warnings.push('Rotación no reconocida: se usó Media')
      keep.push('rotation')
      rotation = 'Media'
    }

    let category = matchCategory(String(get(row, 'category') ?? ''), knownCategories)
    if (!category && name) {
      // Un ISBN siempre es un libro, diga lo que diga el nombre
      category = isIsbnCode(barcode) ? BOOKS_CATEGORY : inferCategory(name).category
      warnings.push(`Categoría asignada automáticamente: ${category}`)
      keep.push('category')
    }

    // Avisos de stock: rojo (StockMinimo) y amarillo (StockAviso). Vacíos = automáticos
    const level = (f: 'minStock' | 'warnStock') => {
      const raw = get(row, f)
      return String(raw ?? '').trim() === '' ? null : parseQty(raw, unit)
    }
    const minStock = level('minStock')
    const warnStock = level('warnStock')
    if (minStock === null) keep.push('minStock')
    if (warnStock === null) keep.push('warnStock')
    if (minStock !== null && warnStock !== null && warnStock < minStock) {
      warnings.push('El aviso amarillo es menor que el rojo: se usó el mismo número')
    }

    const supplier = cleanSupplier(String(get(row, 'supplier') ?? ''))
    if (!supplier) keep.push('supplier')

    // Solo las filas válidas "reservan" su código: si la fila 5 tiene un error,
    // una fila 6 correcta con el mismo código no debe rechazarse por duplicada.
    if (!errors.length) {
      if (barcode) seenBarcodes.set(barcode, excelRow)
      else seenNames.set(nameKey, excelRow)
    }

    rows.push({
      excelRow,
      preview: { barcode, name },
      errors,
      // En filas que se omiten, las advertencias solo meten ruido
      warnings: errors.length ? [] : warnings,
      draft: errors.length
        ? null
        : {
            barcode,
            name,
            category,
            cost: Math.round(cost),
            price: Math.round(price!),
            // Sin columna de unidad el redondeo final se hace al combinar (puede ser un producto por kilo)
            stock: keep.includes('unit') ? Math.round(stock * 1000) / 1000 : roundQty(stock, unit),
            unit,
            rotation,
            minStock: minStock !== null && minStock >= 0 ? minStock : null,
            warnStock: warnStock !== null && warnStock >= 0 ? Math.max(warnStock, minStock ?? 0) : null,
            supplier,
            keep,
          },
    })
  }

  return { headerRow: headerRow + 1, columns, missingColumns: [], rows }
}

export type ImportMode = 'merge' | 'replace'

export interface ImportOutcome {
  /** Inventario completo después de importar */
  products: Product[]
  added: number
  updated: number
  /** Solo los productos que vinieron en el Excel (nuevos o actualizados) */
  changed: Product[]
  /** "Reemplazar todo": cuántos productos que ya había se eliminan por no estar en el Excel */
  removed: number
}

export function applyImport(existing: Product[], drafts: ProductDraft[], mode: ImportMode, now = new Date()): ImportOutcome {
  const iso = now.toISOString()
  const make = (d: ProductDraft): Product => {
    const { keep: _keep, ...fields } = d
    return { ...fields, stock: roundQty(fields.stock, fields.unit), id: uid(), createdAt: iso, updatedAt: iso }
  }
  /** Mezcla el Excel sobre un producto que ya existe, conservando lo que el Excel no traía */
  const mergeInto = (prev: Product, d: ProductDraft): Product => {
    const { keep = [], ...fields } = d
    const next: Product = { ...prev, ...fields, barcode: fields.barcode || prev.barcode, updatedAt: iso }
    for (const k of keep) (next as unknown as Record<string, unknown>)[k] = prev[k]
    return { ...next, stock: roundQty(next.stock, next.unit) }
  }

  const products = [...existing]
  const byCode = new Map<string, number>()
  const byName = new Map<string, number>()
  products.forEach((p, i) => {
    if (p.barcode) byCode.set(p.barcode, i)
    byName.set(normalizeText(p.name), i)
  })

  let added = 0
  let updated = 0
  const touched = new Set<number>()
  for (const d of drafts) {
    let idx = d.barcode ? byCode.get(d.barcode) : undefined
    if (idx === undefined) {
      // Por nombre solo si el existente no tiene código (ej: pan a granel al que luego se le puso código)
      const byNameIdx = byName.get(normalizeText(d.name))
      if (byNameIdx !== undefined && (!d.barcode || !products[byNameIdx].barcode)) idx = byNameIdx
    }
    if (idx !== undefined) {
      products[idx] = mergeInto(products[idx], d)
      if (d.barcode) byCode.set(d.barcode, idx)
      updated++
    } else {
      const p = make(d)
      products.push(p)
      if (p.barcode) byCode.set(p.barcode, products.length - 1)
      byName.set(normalizeText(p.name), products.length - 1)
      added++
    }
    touched.add(idx ?? products.length - 1)
  }
  const changed = [...touched].map((i) => products[i])

  if (mode === 'replace') {
    // Queda exactamente lo del Excel, pero un producto que ya existía conserva su id: así las
    // ventas antiguas siguen apuntando a él (anular una venta devuelve el stock y "se vende
    // mucho" no parte de cero).
    const kept = [...touched].filter((i) => i < existing.length).length
    return { products: changed, added, updated, changed, removed: existing.length - kept }
  }
  return { products, added, updated, changed, removed: 0 }
}

// ---------- Hojas de exportación (también las usa el visor) ----------

export type Cell = string | number
export type ColumnFormat = 'text' | 'money' | 'number' | 'qty' | 'pct'

export interface SheetData {
  name: string
  columns: { header: string; format: ColumnFormat }[]
  rows: Cell[][]
}

export function inventorySheet(products: Product[], settings: Settings, velocity: Map<string, number>): SheetData {
  const sorted = [...products].sort(
    (a, b) => a.category.localeCompare(b.category, 'es') || a.name.localeCompare(b.name, 'es'),
  )
  return {
    name: 'Inventario',
    columns: [
      { header: 'CodigoBarras', format: 'text' },
      { header: 'Nombre', format: 'text' },
      { header: 'Categoria', format: 'text' },
      { header: 'PrecioCosto', format: 'money' },
      { header: 'PrecioVenta', format: 'money' },
      { header: 'Stock', format: 'qty' },
      { header: 'Rotacion', format: 'text' },
      { header: 'Unidad', format: 'text' },
      { header: 'StockMinimo', format: 'qty' },
      { header: 'StockAviso', format: 'qty' },
      { header: 'Proveedor', format: 'text' },
      { header: 'Utilidad', format: 'money' },
      { header: 'Margen %', format: 'pct' },
      { header: 'EstadoStock', format: 'text' },
      { header: 'ValorStockCosto', format: 'money' },
    ],
    rows: sorted.map((p) => {
      const info = getStockInfo(p, settings, velocity.get(p.id) ?? 0)
      return [
        p.barcode,
        p.name,
        p.category,
        p.cost,
        p.price,
        p.stock,
        p.rotation,
        p.unit,
        p.minStock ?? '',
        p.warnStock ?? '',
        p.supplier ?? '',
        p.price - p.cost,
        Math.round(marginPct(p.cost, p.price) * 10) / 10,
        STATUS_LABEL[info.status],
        Math.round(Math.max(0, p.stock) * p.cost),
      ]
    }),
  }
}

export function salesSheet(sales: Sale[]): SheetData {
  const rows: Cell[][] = []
  const sorted = [...sales].sort((a, b) => b.date.localeCompare(a.date))
  for (const s of sorted) {
    for (const it of s.items) {
      const subtotal = lineTotal(it.qty, it.unitPrice)
      const cost = lineTotal(it.qty, it.unitCost)
      rows.push([
        dayKey(s.date),
        formatTime(s.date),
        s.number,
        it.barcode,
        it.name,
        it.category,
        it.qty,
        it.unit,
        it.unitPrice,
        subtotal,
        cost,
        subtotal - cost,
        s.payment,
        s.voided ? 'Anulada' : 'Válida',
      ])
    }
  }
  return {
    name: 'Ventas',
    columns: [
      { header: 'Fecha', format: 'text' },
      { header: 'Hora', format: 'text' },
      { header: 'NVenta', format: 'number' },
      { header: 'CodigoBarras', format: 'text' },
      { header: 'Producto', format: 'text' },
      { header: 'Categoria', format: 'text' },
      { header: 'Cantidad', format: 'qty' },
      { header: 'Unidad', format: 'text' },
      { header: 'PrecioUnitario', format: 'money' },
      { header: 'Subtotal', format: 'money' },
      { header: 'Costo', format: 'money' },
      { header: 'Utilidad', format: 'money' },
      { header: 'MedioPago', format: 'text' },
      { header: 'Estado', format: 'text' },
    ],
    rows,
  }
}

export function expensesSheet(expenses: Expense[]): SheetData {
  const sorted = [...expenses].sort((a, b) => b.date.localeCompare(a.date))
  return {
    name: 'Gastos',
    columns: [
      { header: 'Fecha', format: 'text' },
      { header: 'Hora', format: 'text' },
      { header: 'Descripcion', format: 'text' },
      { header: 'Categoria', format: 'text' },
      { header: 'Monto', format: 'money' },
      { header: 'PagadoDesdeCaja', format: 'text' },
    ],
    rows: sorted.map((e) => [
      dayKey(e.date),
      formatTime(e.date),
      e.description,
      e.category,
      e.amount,
      e.paidFromCash ? 'Sí' : 'No',
    ]),
  }
}

export function dailySummarySheet(sales: Sale[], expenses: Expense[]): SheetData {
  const days = new Map<string, { n: number; total: number; cost: number; exp: number }>()
  const get = (k: string) => {
    let d = days.get(k)
    if (!d) days.set(k, (d = { n: 0, total: 0, cost: 0, exp: 0 }))
    return d
  }
  for (const s of activeSales(sales)) {
    const d = get(dayKey(s.date))
    d.n++
    d.total += s.total
    d.cost += s.cost
  }
  for (const e of expenses) get(dayKey(e.date)).exp += e.amount
  const rows = [...days.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([k, d]) => [k, d.n, d.total, d.cost, d.total - d.cost, d.exp, d.total - d.exp, d.total - d.cost - d.exp])
  return {
    name: 'Resumen diario',
    columns: [
      { header: 'Fecha', format: 'text' },
      { header: 'NVentas', format: 'number' },
      { header: 'TotalVentas', format: 'money' },
      { header: 'CostoVendido', format: 'money' },
      { header: 'UtilidadBruta', format: 'money' },
      { header: 'Gastos', format: 'money' },
      { header: 'CajaNeta', format: 'money' },
      { header: 'GananciaNeta', format: 'money' },
    ],
    rows,
  }
}

/** Todas las hojas del libro exportado, con los datos actuales */
export function buildSheets(data: AppData): SheetData[] {
  const velocity = buildVelocityMap(data.sales)
  return [
    inventorySheet(data.products, data.settings, velocity),
    salesSheet(data.sales),
    expensesSheet(data.expenses),
    dailySummarySheet(data.sales, data.expenses),
    shareSheet('Por categoria', 'Categoria', salesByCategory(data.sales, ALL_TIME_FROM, ALL_TIME_TO, 1000)),
    shareSheet('Por proveedor', 'Proveedor', salesBySupplier(data.sales, data.products, ALL_TIME_FROM, ALL_TIME_TO, 1000)),
  ]
}

// Todo el historial, sin importar la fecha
const ALL_TIME_FROM = new Date(0)
const ALL_TIME_TO = new Date(8_640_000_000_000_000)

/** Cuánto dejó cada categoría o proveedor en todo el historial: listo para graficar en Excel o Google Sheets */
function shareSheet(name: string, header: string, rows: ShareRow[]): SheetData {
  return {
    name,
    columns: [
      { header, format: 'text' },
      { header: 'Vendido', format: 'money' },
      { header: '% del total', format: 'pct' },
    ],
    rows: rows.map((r) => [r.name, r.total, Math.round(r.pct * 10) / 10]),
  }
}

/** Plantilla vacía con 3 filas de ejemplo para que el dueño la complete */
export function templateSheet(): SheetData {
  return {
    name: 'Inventario',
    columns: INVENTORY_COLUMNS.map((h) => ({
      header: h,
      format: h.startsWith('Precio') ? ('money' as const) : ('text' as const),
    })),
    rows: [
      ['7801234500013', 'Coca-Cola 1.5L', 'Bebidas', 1290, 1990, 24, 'Alta', 'un', '', '', 'Coca-Cola Andina'],
      ['', 'Pan Hallulla', 'Panadería', 1500, 2400, 20, 'Alta', 'kg', '', '', 'Panadería Don Luis'],
      ['7801234500020', 'Lentejas 1kg', '', 1890, 2690, 6, 'Baja', 'un', 2, '', ''],
    ],
  }
}
