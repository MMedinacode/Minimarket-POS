// Tipos del dominio: productos, ventas, gastos y configuración del negocio.

export type Rotation = 'Alta' | 'Media' | 'Baja'
export const ROTATIONS: Rotation[] = ['Alta', 'Media', 'Baja']
/** Cómo se muestra la rotación a los dueños (sin palabras técnicas) */
export const ROTATION_LABEL: Record<Rotation, string> = {
  Alta: 'Se vende mucho',
  Media: 'Normal',
  Baja: 'Se vende poco',
}

/** 'un' = se vende por unidad · 'kg' = se vende a granel por peso */
export type Unit = 'un' | 'kg'

/** 'Débito' y 'Crédito' quedan solo para ventas antiguas: ahora se cobra como 'Tarjeta' */
export type PaymentMethod = 'Efectivo' | 'Tarjeta' | 'Transferencia' | 'Débito' | 'Crédito'
/** Medios de pago que se ofrecen al cobrar */
export const PAYMENT_METHODS: PaymentMethod[] = ['Efectivo', 'Tarjeta', 'Transferencia']
/** Todos, incluidos los antiguos (para sumar reportes) */
export const ALL_PAYMENT_METHODS: PaymentMethod[] = ['Efectivo', 'Tarjeta', 'Transferencia', 'Débito', 'Crédito']

export interface Product {
  id: string
  /** Puede estar vacío (ej: pan a granel sin código) */
  barcode: string
  name: string
  category: string
  /** Precio de costo en CLP (por unidad o por kg) */
  cost: number
  /** Precio de venta en CLP (por unidad o por kg) */
  price: number
  stock: number
  unit: Unit
  rotation: Rotation
  /** Rojo ("muy poco"): avisar cuando queden menos de esto. null = automático */
  minStock: number | null
  /** Amarillo ("queda poco"): avisar cuando queden menos de esto. null = automático */
  warnStock: number | null
  /** Quién trae este producto (CCU, panadería…). Vacío o sin definir = sin proveedor */
  supplier?: string
  createdAt: string
  updatedAt: string
}

export interface SaleItem {
  productId: string
  barcode: string
  name: string
  category: string
  unit: Unit
  qty: number
  unitPrice: number
  unitCost: number
  /**
   * Lo que de verdad se descontó del stock (lo anota la caja al vender). Puede ser menos que qty si
   * no alcanzaba (el stock no baja de 0). Al anular se devuelve esto. Ventas antiguas: no lo traen (= qty).
   */
  deducted?: number
}

export interface Sale {
  id: string
  /** Correlativo visible (N° 1, 2, 3...) */
  number: number
  /** Fecha y hora ISO */
  date: string
  items: SaleItem[]
  total: number
  cost: number
  payment: PaymentMethod
  /** Monto recibido en efectivo (solo pago en efectivo) */
  received: number | null
  change: number | null
  voided: boolean
  voidedAt?: string
}

export const EXPENSE_CATEGORIES = [
  'Proveedores',
  'Servicios básicos',
  'Arriendo',
  'Sueldos',
  'Insumos',
  'Imprevistos',
  'Otros',
] as const
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number]

export interface Expense {
  id: string
  date: string
  description: string
  category: ExpenseCategory
  amount: number
  /** true si el dinero salió de la caja (afecta el efectivo esperado) */
  paidFromCash: boolean
}

export interface Settings {
  businessName: string
  /**
   * Avisos de stock que el dueño fijó por tipo de producto, con clave "categoría|unidad"
   * (ej: "Fiambrería|kg": { red: 1, yellow: 2 }). Los que no están, son automáticos.
   */
  stockLevels: Record<string, { red: number; yellow: number }>
  /** WhatsApp de cada proveedor (clave: supplierKey del nombre; valor: solo dígitos, ej. 56912345678) */
  supplierPhones: Record<string, string>
  /** Días de venta que el stock debe cubrir antes de alertar (usa la velocidad real) */
  coverageDays: number
  /** Días sin ventas para considerar un producto de "menor rotación" */
  slowMoverDays: number
  /** Permitir vender aunque el sistema diga que no hay stock */
  allowNegativeStock: boolean
}

/** Por qué se cambió el stock a mano. 'conteo' = "Los conté y hay…" (puede faltar o sobrar) */
export type AdjustReason = 'vencio' | 'se_rompio' | 'falta' | 'conteo'

/** Registro de un cambio de stock hecho a mano (para saber cuánta plata se perdió) */
export interface StockAdjustment {
  id: string
  date: string
  productId: string
  /** Nombre al momento del ajuste (el producto puede borrarse después) */
  name: string
  unit: Unit
  reason: AdjustReason
  /** Cuánto cambió el stock de verdad: negativo = salió, positivo = sobraba */
  diff: number
  /** Costo del producto en ese momento */
  unitCost: number
}

export interface AppData {
  products: Product[]
  sales: Sale[]
  expenses: Expense[]
  /** Datos guardados por versiones anteriores no lo traen */
  adjustments?: StockAdjustment[]
  settings: Settings
  /** true mientras se usan los datos de ejemplo */
  isDemo: boolean
}

/** agotado y critico = rojo · cerca = amarillo · ok = verde */
export type StockStatus = 'agotado' | 'critico' | 'cerca' | 'ok'
