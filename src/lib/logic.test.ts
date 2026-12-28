import { describe, expect, it } from 'vitest'
import { buildDemoData, buildDemoProducts, DEFAULT_SETTINGS, ean13, SEED_PRODUCTS } from '../data/mockData'
import { reducer } from '../store/reducer'
import type { AdjustReason, AppData, Product, Sale } from '../types'
import { dailySeries, marginPct, monthLosses, salesByHour, slowMovers, summarizeDay, topProducts } from './analytics'
import { allCategories, inferCategory, matchCategory } from './categories'
import { applyImport, buildSheets, parseInventoryRows } from './excel-model'
import { autoLevels, buildVelocityMap, describeLevels, getStockInfo, suggestOrderQty, typeLevels } from './stock'
import { dayKey, formatCLP, lineTotal, parseLocaleNumber, parseQty, since } from './utils'

const product = (over: Partial<Product> = {}): Product => ({
  id: 'p1',
  barcode: '7800000000001',
  name: 'Producto',
  category: 'Abarrotes',
  cost: 500,
  price: 1000,
  stock: 10,
  unit: 'un',
  rotation: 'Media',
  minStock: null,
  warnStock: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
})

const sale = (over: Partial<Sale> = {}): Sale => ({
  id: 's1',
  number: 1,
  date: new Date().toISOString(),
  items: [{ productId: 'p1', barcode: '', name: 'Producto', category: 'Abarrotes', unit: 'un', qty: 2, unitPrice: 1000, unitCost: 500 }],
  total: 2000,
  cost: 1000,
  payment: 'Efectivo',
  received: 5000,
  change: 3000,
  voided: false,
  ...over,
})

describe('utils', () => {
  it('formatea pesos chilenos', () => {
    expect(formatCLP(1990)).toBe('$1.990')
    expect(formatCLP(1234567)).toBe('$1.234.567')
    expect(formatCLP(-48286)).toBe('-$48.286')
  })
  it('entiende números escritos al estilo chileno', () => {
    expect(parseLocaleNumber('$1.990')).toBe(1990)
    expect(parseLocaleNumber('1.990')).toBe(1990)
    expect(parseLocaleNumber('12.500.000')).toBe(12500000)
    expect(parseLocaleNumber('0,5')).toBe(0.5)
    // Medio kilo escrito con punto (teclado numérico): no son puntos de miles
    expect(parseLocaleNumber('0.500')).toBe(0.5)
    expect(parseLocaleNumber('0.250')).toBe(0.25)
    expect(parseLocaleNumber('1.250')).toBe(1250)
    // Total por línea exacto: 0,145 kg × $1.500 = $217,5 → $218
    expect(lineTotal(0.145, 1500)).toBe(218)
    expect(lineTotal(3, 990)).toBe(2970)
    // En kilos el punto es decimal; en unidades, de miles
    expect(parseQty('1.250', 'kg')).toBe(1.25)
    expect(parseQty('1.200', 'un')).toBe(1200)
    expect(parseQty('0,5', 'kg')).toBe(0.5)
    expect(parseLocaleNumber('1.234,5')).toBe(1234.5)
    expect(parseLocaleNumber('1.5')).toBe(1.5)
    expect(parseLocaleNumber('abc')).toBeNull()
    expect(parseLocaleNumber('')).toBeNull()
  })
})

describe('categorías automáticas', () => {
  it('clasifica bien todos los productos de ejemplo', () => {
    const wrong = SEED_PRODUCTS.filter(([name, cat]) => inferCategory(name).category !== cat).map(
      ([name, cat]) => `${name}: esperaba ${cat}, obtuvo ${inferCategory(name).category}`,
    )
    expect(wrong).toEqual([])
  })
  it('resuelve casos ambiguos por especificidad y posición', () => {
    expect(inferCategory('Papas Fritas Lays 200g').category).toBe('Snacks')
    expect(inferCategory('Papa (kg)').category).toBe('Frutas y Verduras')
    expect(inferCategory('Salsa de Tomate 200g').category).toBe('Abarrotes')
    expect(inferCategory('Té Helado Durazno 1.5L').category).toBe('Bebidas')
    expect(inferCategory('Queso Gauda Laminado').category).toBe('Fiambrería')
    expect(inferCategory('Pañales Babysec G').category).toBe('Higiene Personal')
    expect(inferCategory('Tornillo 3mm').category).toBe('Otros')
  })
  it('normaliza categorías escritas a mano', () => {
    const known = allCategories([])
    expect(matchCategory('lacteos', known)).toBe('Lácteos')
    expect(matchCategory('  BEBIDAS ', known)).toBe('Bebidas')
    expect(matchCategory('mascotas', known)).toBe('Mascotas')
  })
})

describe('stock en tres colores (rojo, amarillo, verde)', () => {
  const s = DEFAULT_SETTINGS
  const status = (over: Partial<Product>, settings = s, velocity = 0) => getStockInfo(product(over), settings, velocity).status
  it('usa los niveles automáticos del tipo de producto (Abarrotes: rojo bajo 5, amarillo bajo 10)', () => {
    expect(status({ stock: 0 })).toBe('agotado')
    expect(status({ stock: 4 })).toBe('critico')
    expect(status({ stock: 5 })).toBe('cerca')
    expect(status({ stock: 9 })).toBe('cerca')
    expect(status({ stock: 10 })).toBe('ok')
    expect(getStockInfo(product(), s).source).toBe('automatico')
  })
  it('papas fritas: rojo de 0 a 9, amarillo de 10 a 19, verde desde 20', () => {
    const papas = (stock: number) => status({ category: 'Snacks', stock })
    expect([papas(9), papas(10), papas(19), papas(20)]).toEqual(['critico', 'cerca', 'cerca', 'ok'])
    expect(describeLevels({ red: 10, yellow: 20 }, 'un')).toEqual({ red: 'menos de 10', yellow: 'de 10 a 19', green: '20 o más' })
  })
  it('quesos y fiambres por kilo: rojo bajo 1 kg, amarillo bajo 2 kg', () => {
    const queso = (stock: number) => status({ category: 'Fiambrería', unit: 'kg', stock })
    expect([queso(0.8), queso(1.5), queso(2)]).toEqual(['critico', 'cerca', 'ok'])
  })
  it('lo que se vende mucho avisa antes y lo que se vende poco, después', () => {
    expect(autoLevels(product({ rotation: 'Alta' }))).toEqual({ red: 8, yellow: 15 })
    expect(autoLevels(product({ rotation: 'Baja' }))).toEqual({ red: 3, yellow: 5 })
  })
  it('reconoce tipos creados por el dueño y usa un valor prudente si no lo conoce', () => {
    expect(typeLevels('Cigarrillos', 'un')).toEqual({ red: 10, yellow: 20 })
    expect(typeLevels('Repuestos', 'un')).toEqual({ red: 3, yellow: 6 })
    expect(typeLevels('Repuestos', 'kg')).toEqual({ red: 1, yellow: 2 })
  })
  it('sube los niveles si el producto se vende más rápido de lo normal', () => {
    // 8 al día × 2 días = rojo bajo 16 (y amarillo bajo 32), aunque se venda "poco"
    const info = getStockInfo(product({ rotation: 'Baja', stock: 12 }), s, 8)
    expect(info).toMatchObject({ red: 16, yellow: 32, status: 'critico', source: 'automatico' })
    expect(info.daysLeft).toBe(1.5)
  })
  it('respeta los números del producto (si falta uno, se calcula: amarillo = doble del rojo)', () => {
    expect(getStockInfo(product({ stock: 4, minStock: 3 }), s, 20)).toMatchObject({ red: 3, yellow: 6, status: 'cerca', source: 'producto' })
    expect(getStockInfo(product({ stock: 4, minStock: 1, warnStock: 4 }), s)).toMatchObject({ red: 1, yellow: 4, status: 'ok' })
    expect(getStockInfo(product({ stock: 12, warnStock: 20 }), s)).toMatchObject({ red: 10, yellow: 20, status: 'cerca' })
  })
  it('usa lo que el dueño fijó para el tipo de producto, salvo que el producto tenga los suyos', () => {
    const conTipo = { ...s, stockLevels: { 'Snacks|un': { red: 5, yellow: 8 } } }
    expect(getStockInfo(product({ category: 'Snacks', stock: 6 }), conTipo)).toMatchObject({ status: 'cerca', source: 'tipo' })
    expect(getStockInfo(product({ category: 'Snacks', stock: 6, minStock: 7 }), conTipo).source).toBe('producto')
    // El tipo es por categoría Y unidad: los Snacks por kilo siguen automáticos
    expect(getStockInfo(product({ category: 'Snacks', unit: 'kg', stock: 6 }), conTipo).source).toBe('automatico')
  })
  it('sugiere cuánto pedir para quedar bien en verde', () => {
    // Abarrotes 5/10 → objetivo 15; hay 4 → pedir 11
    const arroz = product({ stock: 4 })
    expect(suggestOrderQty(arroz, getStockInfo(arroz, s, 0))).toBe(11)
    // Se venden 5 al día: 7 días = 35 (más que 10 + 20) → pedir 31
    expect(suggestOrderQty(arroz, getStockInfo(arroz, s, 5))).toBe(31)
    // Pan por kilo 3/6 → objetivo 9 kg: hay 1,3 → 7,7 → medio kilo hacia arriba = 8
    const pan = product({ category: 'Panadería', unit: 'kg', stock: 1.3 })
    expect(suggestOrderQty(pan, getStockInfo(pan, s, 0))).toBe(8)
    // Con stock de sobra no se pide nada
    const lleno = product({ stock: 50 })
    expect(suggestOrderQty(lleno, getStockInfo(lleno, s, 0))).toBe(0)
  })
  it('la configuración antigua (sin avisos por tipo) se completa al cargar', () => {
    const vieja = { businessName: 'X', thresholds: { Alta: 10, Media: 5, Baja: 2 }, coverageDays: 2, slowMoverDays: 7, allowNegativeStock: false }
    const data = reducer({ products: [], sales: [], expenses: [], settings: s, isDemo: false }, {
      type: 'hydrate',
      data: { products: [], sales: [], expenses: [], settings: vieja as unknown as typeof s, isDemo: false },
    })
    expect(data.settings.stockLevels).toEqual({})
  })
  it('calcula la velocidad de venta ignorando ventas anuladas', () => {
    // Ventas de hace 1 hora: si se crean "ahora", pueden quedar 1 ms después de `now`
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString()
    const v = buildVelocityMap([sale({ date: hourAgo }), sale({ id: 's2', voided: true, date: hourAgo })], new Date(), 14)
    expect(v.get('p1')).toBeCloseTo(2 / 14)
  })
})

describe('reducer', () => {
  const base: AppData = { products: [product()], sales: [], expenses: [], settings: DEFAULT_SETTINGS, isDemo: false }

  it('registrar una venta descuenta stock y asigna correlativo', () => {
    const { number: _n, ...s } = sale()
    const next = reducer(base, { type: 'registerSale', sale: s })
    expect(next.products[0].stock).toBe(8)
    expect(next.sales[0].number).toBe(1)
    const again = reducer(next, { type: 'registerSale', sale: { ...s, id: 's2' } })
    expect(again.sales[1].number).toBe(2)
    expect(again.products[0].stock).toBe(6)
  })
  it('anular una venta devuelve el stock una sola vez', () => {
    const { number: _n, ...s } = sale()
    const sold = reducer(base, { type: 'registerSale', sale: s })
    const voided = reducer(sold, { type: 'voidSale', id: 's1' })
    expect(voided.products[0].stock).toBe(10)
    expect(voided.sales[0].voided).toBe(true)
    expect(reducer(voided, { type: 'voidSale', id: 's1' }).products[0].stock).toBe(10)
  })
  it('anular una venta que no alcanzaba devuelve solo lo que se descontó', () => {
    // Había 10 y se vendieron 15: quedó en 0 (se descontaron 10). Al anular vuelve a 10, no a 15.
    const { number: _n, ...s } = sale({ items: [{ ...sale().items[0], qty: 15 }] })
    const sold = reducer(base, { type: 'registerSale', sale: s })
    expect(sold.sales[0].items[0].deducted).toBe(10)
    expect(reducer(sold, { type: 'voidSale', id: 's1' }).products[0].stock).toBe(10)
    // Una venta antigua (sin "deducted") devuelve lo vendido, como antes
    const old = { ...sold, sales: [{ ...sold.sales[0], items: [{ ...sale().items[0], qty: 2 }] }] }
    expect(reducer(old, { type: 'voidSale', id: 's1' }).products[0].stock).toBe(2)
  })
  it('no deja stock negativo salvo que se permita', () => {
    const { number: _n, ...s } = sale({ items: [{ ...sale().items[0], qty: 15 }] })
    expect(reducer(base, { type: 'registerSale', sale: s }).products[0].stock).toBe(0)
    const allow = { ...base, settings: { ...DEFAULT_SETTINGS, allowNegativeStock: true } }
    expect(reducer(allow, { type: 'registerSale', sale: s }).products[0].stock).toBe(-5)
  })
  it('ajusta stock: sumar, restar y fijar conteo', () => {
    expect(reducer(base, { type: 'adjustStock', id: 'p1', mode: 'add', qty: 5 }).products[0].stock).toBe(15)
    expect(reducer(base, { type: 'adjustStock', id: 'p1', mode: 'remove', qty: 3 }).products[0].stock).toBe(7)
    expect(reducer(base, { type: 'adjustStock', id: 'p1', mode: 'set', qty: 4 }).products[0].stock).toBe(4)
  })

  describe('mermas (registro de ajustes con motivo)', () => {
    const log = (id: string, reason: AdjustReason) => ({ id, date: '2026-12-12T15:00:00.000Z', reason })

    it('anota lo que cambió de verdad, con el costo de ese momento', () => {
      const next = reducer(base, { type: 'adjustStock', id: 'p1', mode: 'remove', qty: 3, log: log('a1', 'falta') })
      expect(next.adjustments).toEqual([
        { id: 'a1', date: '2026-12-12T15:00:00.000Z', reason: 'falta', productId: 'p1', name: 'Producto', unit: 'un', diff: -3, unitCost: 500 },
      ])
    })
    it('sacar más de lo que hay anota solo lo que había (el stock no baja de 0)', () => {
      const next = reducer(base, { type: 'adjustStock', id: 'p1', mode: 'remove', qty: 15, log: log('a1', 'vencio') })
      expect(next.adjustments![0].diff).toBe(-10)
    })
    it('un conteo puede dar menos o más; si da lo mismo no se anota', () => {
      expect(reducer(base, { type: 'adjustStock', id: 'p1', mode: 'set', qty: 7, log: log('a1', 'conteo') }).adjustments![0].diff).toBe(-3)
      expect(reducer(base, { type: 'adjustStock', id: 'p1', mode: 'set', qty: 12, log: log('a1', 'conteo') }).adjustments![0].diff).toBe(2)
      expect(reducer(base, { type: 'adjustStock', id: 'p1', mode: 'set', qty: 10, log: log('a1', 'conteo') }).adjustments).toBeUndefined()
    })
    it('"Deshacer" al recibir mercadería (sin motivo) cambia el stock pero no se anota como pérdida', () => {
      const next = reducer(base, { type: 'adjustStock', id: 'p1', mode: 'remove', qty: 6 })
      expect(next.products[0].stock).toBe(4)
      expect(next.adjustments).toBeUndefined()
    })
    it('un reintento no anota dos veces', () => {
      const a = { type: 'adjustStock', id: 'p1', mode: 'remove', qty: 1, log: log('a1', 'se_rompio') } as const
      expect(reducer(reducer(base, a), a).adjustments).toHaveLength(1)
    })
    it('en kilos redondea a gramos', () => {
      const kg = { ...base, products: [product({ unit: 'kg', stock: 2.5, cost: 8000 })] }
      expect(reducer(kg, { type: 'adjustStock', id: 'p1', mode: 'set', qty: 2.35, log: log('a1', 'conteo') }).adjustments![0].diff).toBe(-0.15)
    })
    it('"Borrar todo" también borra las mermas', () => {
      const next = reducer(base, { type: 'adjustStock', id: 'p1', mode: 'remove', qty: 1, log: log('a1', 'falta') })
      expect(reducer(next, { type: 'wipeAll' }).adjustments).toEqual([])
    })
    it('el mes: faltó (incluye conteos de menos), vencidos aparte y lo que sobró sin restar', () => {
      const adj = (id: string, reason: AdjustReason, diff: number, date = '2026-12-05T12:00:00') => ({
        id, date, reason, diff, productId: id.startsWith('x') ? 'p2' : 'p1', name: 'P', unit: 'un' as const, unitCost: 1000,
      })
      const m = monthLosses(
        [adj('a1', 'falta', -2), adj('a2', 'conteo', -1), adj('x1', 'conteo', -5), adj('a3', 'vencio', -3), adj('a4', 'conteo', 4), adj('a5', 'falta', -9, '2026-11-30T12:00:00')],
        new Date('2026-12-12T12:00:00'),
      )
      expect(m).toEqual({ missing: 8000, spoiled: 3000, extra: 4000, top: [{ productId: 'p2', name: 'P', amount: 5000 }, { productId: 'p1', name: 'P', amount: 3000 }] })
    })
  })
})

describe('caja y analítica', () => {
  const today = dayKey()
  it('balance del día: ventas − gastos, y efectivo esperado', () => {
    const sales = [sale(), sale({ id: 's2', payment: 'Débito', total: 3000, cost: 1800 }), sale({ id: 's3', voided: true, total: 9999 })]
    const expenses = [
      { id: 'e1', date: new Date().toISOString(), description: 'Luz', category: 'Servicios básicos' as const, amount: 1500, paidFromCash: false },
      { id: 'e2', date: new Date().toISOString(), description: 'Bolsas', category: 'Insumos' as const, amount: 500, paidFromCash: true },
    ]
    const d = summarizeDay(sales, expenses, today)
    expect(d.revenue).toBe(5000)
    expect(d.transactions).toBe(2)
    expect(d.expenses).toBe(2000)
    expect(d.cashNet).toBe(3000)
    expect(d.grossProfit).toBe(2200)
    expect(d.netProfit).toBe(200)
    expect(d.expectedCash).toBe(2000 - 500)
  })
  it('ventas por hora y top productos', () => {
    const at = new Date()
    at.setHours(13, 15, 0, 0)
    const hours = salesByHour([sale({ date: at.toISOString() })], 1, new Date(at.getTime() + 60_000))
    expect(hours.find((h) => h.hour === 13)?.total).toBe(2000)
    const top = topProducts([sale()], new Date(Date.now() - 86_400_000), 'qty')
    expect(top[0]).toMatchObject({ productId: 'p1', qty: 2, revenue: 2000, profit: 1000 })
  })
  it('detecta productos sin ventas recientes', () => {
    const old = new Date(Date.now() - 10 * 86_400_000).toISOString()
    const list = slowMovers([product(), product({ id: 'p2', name: 'Nuevo' })], [sale({ date: old })], 7)
    expect(list.map((m) => m.product.id).sort()).toEqual(['p1', 'p2'])
    expect(list.find((m) => m.product.id === 'p2')?.lastSold).toBeNull()
  })
  it('margen sobre precio de venta', () => {
    expect(marginPct(1290, 1990)).toBeCloseTo(35.18, 1)
  })
})

describe('Excel: importación', () => {
  const known = allCategories([])
  it('acepta títulos con tildes, espacios y alias, y números chilenos', () => {
    const aoa = [
      ['Mi planilla de inventario'],
      [],
      ['Código de Barras', 'Producto', 'Categoría', 'Precio Costo', 'Precio Venta', 'Stock', 'Rotación (Alta/Media/Baja)'],
      [7801234500013, 'Coca-Cola 1.5L', 'bebidas', '$1.290', '$1.990', 24, 'alta'],
      ['', 'Lentejas 1kg', '', 1890, 2690, '6', 'B'],
    ]
    const r = parseInventoryRows(aoa, known)
    expect(r.missingColumns).toEqual([])
    expect(r.headerRow).toBe(3)
    expect(r.rows).toHaveLength(2)
    expect(r.rows[0].draft).toMatchObject({ barcode: '7801234500013', category: 'Bebidas', cost: 1290, price: 1990, stock: 24, rotation: 'Alta' })
    expect(r.rows[1].draft).toMatchObject({ category: 'Abarrotes', rotation: 'Baja', stock: 6 })
    expect(r.rows[1].warnings.join()).toMatch(/automáticamente/)
  })
  it('un ISBN sin categoría queda en Libros, aunque el nombre parezca otra cosa', () => {
    const aoa = [
      ['CodigoBarras', 'Nombre', 'Categoria', 'PrecioVenta'],
      [9789561230514, 'Como agua para chocolate', '', 9990],
      ['978-956-12-2107-9', 'El pan de la guerra', '', 9990], // con guiones, como en las listas de librerías
      ['9789561317932', 'Martín Rivas', 'Novelas', 9990], // la categoría escrita en el Excel manda
      ['7801234500013', 'Agua mineral', '', 900],
    ]
    const r = parseInventoryRows(aoa, known)
    expect(r.rows.map((x) => x.draft?.category)).toEqual(['Libros', 'Libros', 'Novelas', 'Bebidas'])
  })
  it('guarda el ISBN sin guiones, como lo lee la pistola; los demás códigos quedan igual', () => {
    const aoa = [
      ['CodigoBarras', 'Nombre', 'PrecioVenta'],
      ['978-956-12-2107-9', 'Subterra', 9990],
      ['9789561221079', 'Subterra repetido', 9990],
      ['AB-123', 'Cuaderno', 1500],
      ['978-956-12-2107-0', 'ISBN mal escrito', 9990],
    ]
    const r = parseInventoryRows(aoa, known)
    expect(r.rows.map((x) => x.preview.barcode)).toEqual(['9789561221079', '9789561221079', 'AB-123', '978-956-12-2107-0'])
    expect(r.rows[1].errors.join()).toMatch(/repetido/)
  })
  it('marca errores y omite filas inválidas', () => {
    const aoa = [
      ['CodigoBarras', 'Nombre', 'PrecioVenta'],
      ['111', 'A', 1000],
      ['111', 'B', 1000],
      ['222', '', 1000],
      ['333', 'C', 'gratis'],
    ]
    const r = parseInventoryRows(aoa, known)
    expect(r.rows.filter((x) => x.draft)).toHaveLength(1)
    expect(r.rows[1].errors[0]).toMatch(/repetido/)
    expect(r.rows[2].errors[0]).toMatch(/nombre/)
    expect(r.rows[3].errors[0]).toMatch(/Precio/)
    expect(r.rows[3].preview).toEqual({ barcode: '333', name: 'C' })
  })
  it('una fila con error no bloquea a otra válida con el mismo código', () => {
    const aoa = [
      ['CodigoBarras', 'Nombre', 'PrecioVenta'],
      ['444', '', 1000],
      ['444', 'Chocolate', 800],
    ]
    const r = parseInventoryRows(aoa, known)
    expect(r.rows[0].errors).toHaveLength(1)
    expect(r.rows[1].errors).toEqual([])
    expect(r.rows[1].draft?.name).toBe('Chocolate')
  })
  it('avisa si faltan columnas obligatorias', () => {
    expect(parseInventoryRows([['Codigo', 'Stock'], ['1', 2]], known).missingColumns).toEqual(['Nombre', 'PrecioVenta'])
  })
  it('combinar actualiza por código y agrega nuevos; reemplazar deja solo el Excel', () => {
    const existing = [product({ id: 'x', barcode: '111', name: 'Viejo', price: 500 })]
    const drafts = [
      { barcode: '111', name: 'Actualizado', category: 'Bebidas', cost: 1, price: 900, stock: 3, unit: 'un' as const, rotation: 'Alta' as const, minStock: null, warnStock: null },
      { barcode: '222', name: 'Nuevo', category: 'Bebidas', cost: 1, price: 900, stock: 3, unit: 'un' as const, rotation: 'Alta' as const, minStock: null, warnStock: null },
    ]
    const merged = applyImport(existing, drafts, 'merge')
    expect(merged).toMatchObject({ added: 1, updated: 1 })
    expect(merged.products.find((p) => p.barcode === '111')).toMatchObject({ id: 'x', name: 'Actualizado', price: 900 })
    const replaced = applyImport(existing, drafts.slice(1), 'replace')
    expect(replaced.products.map((p) => p.name)).toEqual(['Nuevo'])
    expect(replaced.removed).toBe(1)
    // Reemplazar conserva el id de lo que ya existía (las ventas antiguas siguen apuntando a él)
    const kept = applyImport(existing, drafts, 'replace')
    expect(kept.products.find((p) => p.barcode === '111')).toMatchObject({ id: 'x', name: 'Actualizado' })
    expect(kept).toMatchObject({ added: 1, updated: 1, removed: 0 })
  })
  it('una lista con solo nombre y precio no borra el stock ni el costo de lo que ya existe', () => {
    const existing = [product({ id: 'x', barcode: '111', name: 'Pan', price: 2000, cost: 1200, stock: 7.5, unit: 'kg', category: 'Panadería' })]
    const r = parseInventoryRows([['CodigoBarras', 'Nombre', 'PrecioVenta'], ['111', 'Pan', 2200]], known)
    const merged = applyImport(existing, [r.rows[0].draft!], 'merge')
    expect(merged.products[0]).toMatchObject({ id: 'x', price: 2200, cost: 1200, stock: 7.5, unit: 'kg', category: 'Panadería' })
    expect(merged.products[0]).not.toHaveProperty('keep')
    // Un producto nuevo con la misma lista queda con valores por defecto
    const nuevo = applyImport([], [r.rows[0].draft!], 'merge').products[0]
    expect(nuevo).toMatchObject({ cost: 0, stock: 0, unit: 'un' })
  })
  it('el Excel exportado se puede volver a importar sin perder datos', () => {
    const data = buildDemoData()
    const [inventory] = buildSheets(data)
    const aoa = [inventory.columns.map((c) => c.header), ...inventory.rows]
    const r = parseInventoryRows(aoa, allCategories(data.products.map((p) => p.category)))
    expect(r.rows.every((x) => x.errors.length === 0)).toBe(true)
    const byName = new Map(data.products.map((p) => [p.name, p]))
    for (const row of r.rows) {
      const original = byName.get(row.draft!.name)!
      expect(row.draft).toMatchObject({
        barcode: original.barcode,
        category: original.category,
        cost: original.cost,
        price: original.price,
        stock: original.stock,
        unit: original.unit,
        rotation: original.rotation,
      })
    }
  })
})

describe('datos de demostración', () => {
  it('genera códigos EAN-13 válidos y únicos', () => {
    expect(ean13('780999900001')).toHaveLength(13)
    const products = buildDemoProducts()
    const codes = products.map((p) => p.barcode)
    expect(new Set(codes).size).toBe(codes.length)
  })
  it('genera historial de ventas coherente', () => {
    const data = buildDemoData()
    expect(data.sales.length).toBeGreaterThan(300)
    for (const s of data.sales.slice(0, 50)) {
      expect(s.total).toBe(s.items.reduce((a, it) => a + Math.round(it.qty * it.unitPrice), 0))
      if (s.payment === 'Efectivo') expect(s.change).toBe(s.received! - s.total)
    }
    const series = dailySeries(data.sales, data.expenses, 7)
    expect(series).toHaveLength(7)
    expect(series.slice(0, 6).every((d) => d.ventas > 0)).toBe(true)
  })
})

describe('since: descartar ventas viejas sin perder ninguna del período', () => {
  it('conserva todo desde la fecha, también con la hora escrita como la manda el servidor', () => {
    const from = new Date(2026, 11, 28)
    const list = [from.toISOString(), from.toISOString().replace('.000Z', '+00:00'), new Date(2026, 11, 28, 23, 59).toISOString(), '2026-12-01T12:00:00.000Z'].map((date) => ({ date }))
    expect(since(list, from)).toEqual(list.slice(0, 3))
  })
})
