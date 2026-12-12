// Todas las modificaciones de datos pasan por este reducer (función pura),
// así es fácil de testear y nunca hay dos lugares cambiando el stock.
//
// Con la sincronización en la nube, cada acción también es una "operación"
// que se envía al servidor (ver supabase/schema.sql → apply_ops), y el
// servidor la aplica con las mismas reglas. Por eso las acciones describen
// lo que PASÓ ("se vendieron 2") y no el resultado ("quedan 34").
import type { AdjustReason, AppData, Expense, Product, Sale, Settings, StockAdjustment } from '../types'
import { roundQty } from '../lib/utils'
import { normalizeSettings } from '../data/mockData'

export type StockAdjustMode = 'add' | 'remove' | 'set'

export type ProductPatch = Partial<Omit<Product, 'id' | 'createdAt' | 'updatedAt'>>

export type Action =
  | { type: 'hydrate'; data: AppData }
  | { type: 'addProduct'; product: Product }
  | { type: 'updateProduct'; id: string; patch: ProductPatch }
  | { type: 'deleteProduct'; id: string }
  /** Con `log` queda anotado el motivo (mermas). Sin `log` (ej. "Deshacer" al recibir) no se anota */
  | { type: 'adjustStock'; id: string; mode: StockAdjustMode; qty: number; log?: { id: string; date: string; reason: AdjustReason } }
  /** Importación "reemplazar todo": el inventario queda igual a esta lista */
  | { type: 'setProducts'; products: Product[] }
  /** Importación "actualizar y agregar": solo toca estos productos */
  | { type: 'upsertProducts'; products: Product[] }
  | { type: 'registerSale'; sale: Omit<Sale, 'number'> }
  | { type: 'voidSale'; id: string }
  | { type: 'addExpense'; expense: Expense }
  | { type: 'deleteExpense'; id: string }
  | { type: 'updateSettings'; patch: Partial<Settings> }
  | { type: 'endDemo'; keepProducts: boolean }
  /** Borra productos, ventas y gastos (mantiene los ajustes) */
  | { type: 'wipeAll' }
  /** Sube a la cuenta los datos que había en este dispositivo */
  | { type: 'importAll'; products: Product[]; sales: Sale[]; expenses: Expense[]; settings: Settings; adjustments?: StockAdjustment[] }

/** Acciones que viajan al servidor ('hydrate' es solo local) */
export type SyncAction = Exclude<Action, { type: 'hydrate' }>

const now = () => new Date().toISOString()

function upsertById<T extends { id: string }>(list: T[], items: T[]): T[] {
  const incoming = new Map(items.map((x) => [x.id, x]))
  const out = list.map((x) => incoming.get(x.id) ?? x)
  const known = new Set(list.map((x) => x.id))
  for (const x of items) if (!known.has(x.id)) out.push(x)
  return out
}

/** Igual que upsert_product: quien no manda el proveedor (una caja con la versión anterior) no lo borra */
function keepSupplier(list: Product[], items: Product[]): Product[] {
  const prev = new Map(list.map((p) => [p.id, p.supplier]))
  return items.map((p) => (p.supplier === undefined && prev.get(p.id) ? { ...p, supplier: prev.get(p.id) } : p))
}

export function reducer(state: AppData, action: Action): AppData {
  switch (action.type) {
    case 'hydrate':
      // Lo guardado por versiones anteriores puede no traer los campos nuevos de la configuración
      return { ...action.data, settings: normalizeSettings(action.data.settings) }

    case 'addProduct':
      return { ...state, products: upsertById(state.products, keepSupplier(state.products, [action.product])) }

    case 'updateProduct':
      return {
        ...state,
        products: state.products.map((p) => (p.id === action.id ? { ...p, ...action.patch, updatedAt: now() } : p)),
      }

    case 'deleteProduct':
      return { ...state, products: state.products.filter((p) => p.id !== action.id) }

    case 'adjustStock': {
      const p = state.products.find((x) => x.id === action.id)
      if (!p) return state
      const raw = action.mode === 'set' ? action.qty : action.mode === 'add' ? p.stock + action.qty : p.stock - action.qty
      const stock = roundQty(Math.max(0, raw), p.unit)
      const diff = roundQty(stock - p.stock, p.unit)
      const adjustments = state.adjustments ?? []
      // Igual que apply_ops: se anota solo si trae motivo, si cambió algo y si no estaba ya (reintento)
      const log =
        action.log && diff !== 0 && !adjustments.some((a) => a.id === action.log!.id)
          ? [...adjustments, { ...action.log, productId: p.id, name: p.name, unit: p.unit, diff, unitCost: p.cost }]
          : state.adjustments
      return {
        ...state,
        adjustments: log,
        products: state.products.map((x) => (x === p ? { ...p, stock, updatedAt: now() } : x)),
      }
    }

    case 'setProducts':
      return { ...state, products: action.products }

    case 'upsertProducts':
      return { ...state, products: upsertById(state.products, keepSupplier(state.products, action.products)) }

    case 'registerSale': {
      // Idempotente: si la venta ya está (reintento), no se descuenta de nuevo
      if (state.sales.some((s) => s.id === action.sale.id)) return state
      const number = state.sales.reduce((max, s) => Math.max(max, s.number), 0) + 1
      const allowNegative = state.settings.allowNegativeStock
      const byId = new Map(state.products.map((p) => [p.id, p]))
      // Línea por línea, igual que apply_ops: cada una anota cuánto se descontó de verdad
      const stockNow = new Map<string, number>()
      const items = action.sale.items.map((it) => {
        const p = byId.get(it.productId)
        if (!p) return { ...it, deducted: 0 } // producto borrado: no hay stock que descontar
        const prev = stockNow.get(p.id) ?? p.stock
        let next = roundQty(prev - it.qty, p.unit)
        if (!allowNegative) next = Math.max(0, next)
        stockNow.set(p.id, next)
        return { ...it, deducted: roundQty(prev - next, p.unit) }
      })
      return {
        ...state,
        sales: [...state.sales, { ...action.sale, items, number }],
        products: state.products.map((p) => {
          const stock = stockNow.get(p.id)
          return stock === undefined ? p : { ...p, stock, updatedAt: action.sale.date }
        }),
      }
    }

    case 'voidSale': {
      const sale = state.sales.find((s) => s.id === action.id)
      if (!sale || sale.voided) return state
      const back = new Map<string, number>()
      // Se devuelve lo que se descontó (no lo vendido): si no alcanzaba, no se inventa stock
      for (const it of sale.items) back.set(it.productId, (back.get(it.productId) ?? 0) + (it.deducted ?? it.qty))
      return {
        ...state,
        sales: state.sales.map((s) => (s.id === action.id ? { ...s, voided: true, voidedAt: now() } : s)),
        products: state.products.map((p) => {
          const qty = back.get(p.id)
          return qty ? { ...p, stock: roundQty(p.stock + qty, p.unit), updatedAt: now() } : p
        }),
      }
    }

    case 'addExpense':
      if (state.expenses.some((e) => e.id === action.expense.id)) return state
      return { ...state, expenses: [...state.expenses, action.expense] }

    case 'deleteExpense':
      return { ...state, expenses: state.expenses.filter((e) => e.id !== action.id) }

    case 'updateSettings':
      return { ...state, settings: { ...state.settings, ...action.patch } }

    case 'endDemo':
      return {
        ...state,
        products: action.keepProducts ? state.products : [],
        sales: [],
        expenses: [],
        adjustments: [],
        isDemo: false,
      }

    case 'wipeAll':
      return { ...state, products: [], sales: [], expenses: [], adjustments: [], isDemo: false }

    case 'importAll':
      return {
        ...state,
        products: upsertById(state.products, action.products),
        sales: upsertById(state.sales, action.sales),
        expenses: upsertById(state.expenses, action.expenses),
        adjustments: upsertById(state.adjustments ?? [], action.adjustments ?? []),
        settings: { ...state.settings, ...action.settings },
        isDemo: false,
      }

    default:
      return state
  }
}
