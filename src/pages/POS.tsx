import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import {
  AlertTriangle,
  Banknote,
  Camera,
  CameraOff,
  CheckCircle2,
  ChevronRight,
  CreditCard,
  Landmark,
  MessageCircle,
  Minus,
  Plus,
  ScanBarcode,
  Search,
  PenLine,
  ShoppingCart,
  Trash2,
  X,
} from 'lucide-react'
import { ProductForm } from '../components/ProductForm'
import { ConfirmDialog, Modal } from '../components/ui/Modal'
import { Badge, Button, Card, EmptyState, Input, Kbd, MoneyInput } from '../components/ui/primitives'
import { useToast } from '../components/ui/Toast'
import { useBarcodeScanner } from '../hooks/useBarcodeScanner'
import { useMediaQuery } from '../hooks/useMediaQuery'
import { quoteText } from '../lib/quote'
import { beepError, beepOk, chaChing } from '../lib/sound'
import { whatsappLink } from '../lib/suppliers'
import { readPref, writePref } from '../lib/storage'
import { cn, formatCLP, formatQty, lineTotal, normalizeText, parseQty, roundQty, uid } from '../lib/utils'
import { useActions, useData, useDerived } from '../store/AppStore'
import { PAYMENT_METHODS, type PaymentMethod, type Product, type Sale, type SaleItem } from '../types'

const CameraScanner = lazy(() => import('../components/CameraScanner'))

interface CartLine {
  productId: string
  qty: number
  /** Venta libre: algo que no está en el inventario (se cobra un monto y listo) */
  custom?: { name: string; price: number }
}

/** Producto "de mentira" para mostrar una línea de venta libre como las demás */
function customProduct(l: CartLine): Product {
  return {
    id: l.productId,
    barcode: '',
    name: l.custom!.name,
    category: 'Venta libre',
    cost: 0,
    price: l.custom!.price,
    stock: Number.POSITIVE_INFINITY,
    unit: 'un',
    rotation: 'Baja',
    minStock: null,
    warnStock: null,
    createdAt: '',
    updatedAt: '',
  }
}

const PAYMENT_ICONS: Record<PaymentMethod, typeof Banknote> = {
  Efectivo: Banknote,
  Tarjeta: CreditCard,
  Transferencia: Landmark,
  Débito: CreditCard,
  Crédito: CreditCard,
}

const FREQUENT = '__frecuentes__'
// Máximo de botones por categoría (el resto se encuentra buscando)
const CATEGORY_LIMIT = 120
const stripZeros = (code: string) => code.replace(/^0+/, '')

/** Montos sugeridos para pago en efectivo: exacto y los billetes que calzan */
function quickAmounts(total: number): number[] {
  const out = new Set<number>([total])
  for (const bill of [1000, 2000, 5000, 10000, 20000]) {
    const v = Math.ceil(total / bill) * bill
    if (v > total) out.add(v)
    if (out.size >= 5) break
  }
  return [...out]
}

export default function POS() {
  const { products, settings, sales } = useData()
  const { stockInfo, velocity } = useDerived()
  const actions = useActions()
  const toast = useToast()
  const isDesktop = useMediaQuery('(min-width: 1024px)')

  const [cart, setCart] = useState<CartLine[]>(() => readPref<CartLine[]>('cart', []))
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<string>(FREQUENT)
  const [cameraOn, setCameraOn] = useState(false)
  const [payment, setPayment] = useState<PaymentMethod>('Efectivo')
  const [received, setReceived] = useState<number | null>(null)
  const [receipt, setReceipt] = useState<Sale | null>(null)
  const [weightFor, setWeightFor] = useState<Product | null>(null)
  const [createFor, setCreateFor] = useState<string | null>(null)
  const [cartOpen, setCartOpen] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [customOpen, setCustomOpen] = useState(false)
  const [flash, setFlash] = useState<{ id: string; n: number } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  // El carrito sobrevive a un refresco de página
  useEffect(() => {
    writePref('cart', cart)
  }, [cart])

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const byCode = useMemo(() => {
    const m = new Map<string, Product>()
    for (const p of products) {
      if (!p.barcode) continue
      m.set(p.barcode, p)
      m.set(stripZeros(p.barcode), p)
    }
    return m
  }, [products])

  // Líneas del carrito con datos actuales del producto (si se borró, se descarta)
  const lines = useMemo(
    () =>
      cart
        .map((l) => ({ ...l, product: l.custom ? customProduct(l) : byId.get(l.productId) }))
        .filter((l): l is CartLine & { product: Product } => Boolean(l.product)),
    [cart, byId],
  )
  const total = lines.reduce((a, l) => a + lineTotal(l.qty, l.product.price), 0)
  const itemCount = lines.reduce((a, l) => a + (l.product.unit === 'kg' ? 1 : l.qty), 0)
  const effectiveReceived = payment === 'Efectivo' ? (received ?? total) : null
  const change = effectiveReceived !== null ? effectiveReceived - total : 0
  const missing = payment === 'Efectivo' && received !== null && received < total ? total - received : 0

  // ---------- Agregar productos ----------

  // Sin stock no se puede vender, pero sí cotizar: "Cotizar igual" lo agrega y "Cobrar" lo sigue bloqueando
  const overStock = useCallback(
    (p: Product, addAnyway: () => void) =>
      toast.error(
        p.stock <= 0 ? `"${p.name}" está agotado` : `Solo quedan ${formatQty(p.stock, p.unit)} de "${p.name}"`,
        { action: { label: 'Cotizar igual', onClick: addAnyway }, duration: 10_000 },
      ),
    [toast],
  )

  /** Sin qty: los productos a granel preguntan el peso; los por unidad suman 1 */
  const addToCart = useCallback(
    (p: Product, qty?: number) => {
      if (qty === undefined) {
        if (p.unit === 'kg') {
          setWeightFor(p)
          return
        }
        qty = 1
      }
      const n = qty
      const add = () => {
        setCart((c) =>
          c.some((l) => l.productId === p.id)
            ? c.map((l) => (l.productId === p.id ? { ...l, qty: roundQty(l.qty + n, p.unit) } : l))
            : [...c, { productId: p.id, qty: roundQty(n, p.unit) }],
        )
        setFlash((f) => ({ id: p.id, n: (f?.n ?? 0) + 1 }))
      }
      const inCart = cart.find((l) => l.productId === p.id)?.qty ?? 0
      if (!settings.allowNegativeStock && roundQty(inCart + qty, p.unit) > p.stock) {
        beepError()
        overStock(p, add)
        return
      }
      add()
      beepOk()
    },
    [cart, settings.allowNegativeStock, overStock],
  )

  const handleCode = useCallback(
    (raw: string) => {
      const code = raw.trim()
      if (!code) return
      setReceipt(null) // escanear durante el comprobante = empezar la siguiente venta
      const p = byCode.get(code) ?? byCode.get(stripZeros(code))
      if (p) {
        addToCart(p)
        return
      }
      beepError()
      toast.error(
        <span>
          El código <strong className="font-mono">{code}</strong> no está en tus productos
        </span>,
        { action: { label: 'Crear producto', onClick: () => setCreateFor(code) }, duration: 10_000 },
      )
    },
    [byCode, addToCart, toast],
  )

  // Pistola y cámara: siempre escuchando mientras no haya formularios abiertos
  // (si no, la cámara volvería a leer el código mientras se crea el producto y lo sumaría dos veces)
  const scanEnabled = createFor === null && !weightFor && !confirmClear && !customOpen
  useBarcodeScanner({ onScan: handleCode, enabled: scanEnabled })
  const onCameraCode = useCallback((code: string) => scanEnabled && handleCode(code), [scanEnabled, handleCode])

  // ---------- Carrito ----------

  const setQty = (id: string, qty: number) => {
    const line = cart.find((l) => l.productId === id)
    const p = line?.custom ? customProduct(line) : byId.get(id)
    if (!p) return
    const q = roundQty(qty, p.unit)
    if (q <= 0) {
      setCart((c) => c.filter((l) => l.productId !== id))
      return
    }
    const apply = () => setCart((c) => c.map((l) => (l.productId === id ? { ...l, qty: q } : l)))
    // Bajar la cantidad siempre se puede; subirla sobre el stock solo para cotizar
    if (!settings.allowNegativeStock && q > p.stock && q > (line?.qty ?? 0)) {
      beepError()
      overStock(p, apply)
      return
    }
    apply()
  }

  const sendQuote = async () => {
    const text = quoteText(lines, { businessName: settings.businessName })
    const { url, fits } = whatsappLink(text)
    if (fits) {
      window.open(url, '_blank', 'noopener')
      return
    }
    // Una lista enorme no cabe en el link: se copia para pegarla en WhatsApp
    try {
      await navigator.clipboard.writeText(text)
      toast.success('La lista es muy larga para mandarla directo. Ya la copiamos: abre WhatsApp y pégala.')
    } catch {
      toast.error('La lista es muy larga para WhatsApp. Mándala en dos partes.')
    }
  }

  const clearCart = () => {
    setCart([])
    setReceived(null)
  }

  const checkout = useCallback(() => {
    // Lo anotado a $0 ("No lo tenemos") era solo para la cotización: no se cobra
    const toSell = lines.filter((l) => !(l.custom && l.product.price === 0))
    if (!toSell.length) return
    if (payment === 'Efectivo' && received !== null && received < total) {
      beepError()
      toast.error(`Falta ${formatCLP(total - received)} para completar el pago`)
      return
    }
    if (!settings.allowNegativeStock) {
      const short = toSell.find((l) => l.qty > l.product.stock)
      if (short) {
        beepError()
        toast.error(
          short.product.stock <= 0
            ? `"${short.product.name}" está agotado. Quítalo de la venta para cobrar.`
            : `Solo quedan ${formatQty(short.product.stock, short.product.unit)} de "${short.product.name}". Baja la cantidad para cobrar.`,
        )
        return
      }
    }
    const items: SaleItem[] = toSell.map(({ product: p, qty, custom }) => ({
      // Las ventas libres se agrupan por descripción en los reportes y no tocan el stock
      productId: custom ? `libre:${normalizeText(p.name)}` : p.id,
      barcode: p.barcode,
      name: p.name,
      category: p.category,
      unit: p.unit,
      qty,
      unitPrice: p.price,
      unitCost: p.cost,
    }))
    const number = sales.reduce((m, s) => Math.max(m, s.number), 0) + 1
    const sale = actions.checkout({ items, payment, received: payment === 'Efectivo' ? (received ?? total) : null })
    chaChing()
    setReceipt({ ...sale, number })
    setCart([])
    setReceived(null)
    setPayment('Efectivo')
    setCartOpen(false)
  }, [lines, payment, received, total, settings.allowNegativeStock, sales, actions, toast])

  // Atajos: F2 buscar · F9 cobrar · Esc limpiar búsqueda
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F4') {
        e.preventDefault()
        setCustomOpen(true)
      }
      if (e.key === 'F2') {
        e.preventDefault()
        searchRef.current?.focus()
      }
      if (e.key === 'F9' && !receipt) {
        e.preventDefault()
        checkout()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [checkout, receipt])

  // ---------- Grilla de productos ----------

  const categories = useMemo(() => {
    const counts = new Map<string, number>()
    for (const p of products) counts.set(p.category, (counts.get(p.category) ?? 0) + 1)
    return [...counts.keys()].sort((a, b) => a.localeCompare(b, 'es'))
  }, [products])

  const visible = useMemo(() => {
    const q = normalizeText(query)
    if (q) {
      const words = q.split(/\s+/)
      return products
        .filter((p) => {
          const hay = normalizeText(p.name)
          return p.barcode.includes(q) || words.every((w) => hay.includes(w))
        })
        .sort((a, b) => Number(b.barcode === q) - Number(a.barcode === q) || (velocity.get(b.id) ?? 0) - (velocity.get(a.id) ?? 0))
        .slice(0, 60)
    }
    if (category === FREQUENT) {
      return [...products].sort((a, b) => (velocity.get(b.id) ?? 0) - (velocity.get(a.id) ?? 0) || a.name.localeCompare(b.name, 'es')).slice(0, 24)
    }
    // Con miles de productos dibujar todos los botones pone lento el celular: se muestran los primeros
    return products.filter((p) => p.category === category).sort((a, b) => a.name.localeCompare(b.name, 'es')).slice(0, CATEGORY_LIMIT)
  }, [products, query, category, velocity])
  const hiddenInCategory =
    !query.trim() && category !== FREQUENT && visible.length === CATEGORY_LIMIT
      ? products.filter((p) => p.category === category).length - CATEGORY_LIMIT
      : 0

  const onSearchKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') setQuery('')
    if (e.key !== 'Enter') return
    e.preventDefault()
    const q = query.trim()
    if (!q) return
    const exact = byCode.get(q) ?? byCode.get(stripZeros(q))
    if (exact) addToCart(exact)
    else if (visible.length === 1 || (visible.length && /^\D/.test(q))) addToCart(visible[0])
    else if (/^\d{4,}$/.test(q)) handleCode(q)
    else return
    setQuery('')
  }

  // ---------- Panel del carrito (se reutiliza en escritorio y en celular) ----------

  const cartPanel = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div className="flex items-center gap-2">
          <ShoppingCart className="size-5 text-subtle" />
          <h2 className="font-bold">Venta actual</h2>
          {lines.length > 0 && <Badge tone="brand">{lines.length} {lines.length === 1 ? 'producto' : 'productos'}</Badge>}
        </div>
        {lines.length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => setConfirmClear(true)}>
            <Trash2 /> Vaciar
          </Button>
        )}
      </div>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        {lines.length === 0 ? (
          <EmptyState icon={<ScanBarcode />} title="Escanea un producto" className="h-full">
            Usa la pistola lectora, la cámara o toca un producto de la lista.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {lines.map(({ product: p, qty }) => {
              const subtotal = lineTotal(qty, p.price)
              const step = p.unit === 'kg' ? 0.1 : 1
              return (
                <li
                  key={flash?.id === p.id ? `${p.id}-${flash.n}` : p.id}
                  className={cn('px-4 py-2.5', flash?.id === p.id && 'animate-flash')}
                >
                  <div className="flex items-start gap-2">
                    <p className="line-clamp-2 min-w-0 flex-1 text-sm leading-snug font-semibold" title={p.name}>
                      {p.name}
                    </p>
                    <button
                      type="button"
                      className="-mt-2 -mr-2 grid size-11 shrink-0 place-items-center rounded-lg text-subtle hover:bg-danger-soft hover:text-danger-ink"
                      onClick={() => setQty(p.id, 0)}
                      aria-label={`Eliminar ${p.name} de la venta`}
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                  <div className="mt-1 flex items-center gap-3">
                  <p className="tabular min-w-0 flex-1 text-[0.75rem]/4 text-subtle">
                    {p.price === 0 ? 'Solo para la cotización' : `${formatCLP(p.price)}${p.unit === 'kg' ? ' /kg' : ' c/u'}`}
                  </p>
                  <div className="flex items-center rounded-xl border border-line-strong">
                    <button
                      type="button"
                      className="grid size-11 place-items-center rounded-l-xl text-muted hover:bg-surface-2 active:bg-line"
                      onClick={() => setQty(p.id, qty - step)}
                      aria-label={`Quitar uno de ${p.name}`}
                    >
                      <Minus className="size-4" />
                    </button>
                    <QtyInput qty={qty} unit={p.unit} name={p.name} onCommit={(n) => setQty(p.id, n)} />
                    <button
                      type="button"
                      className="grid size-11 place-items-center rounded-r-xl text-muted hover:bg-surface-2 active:bg-line"
                      onClick={() => setQty(p.id, qty + step)}
                      aria-label={`Agregar uno de ${p.name}`}
                    >
                      <Plus className="size-4" />
                    </button>
                  </div>
                  <p className="tabular w-20 text-right text-sm font-bold">{p.price === 0 ? 'No lo tenemos' : formatCLP(subtotal)}</p>
                  </div>
                  {!settings.allowNegativeStock && qty > p.stock && (
                    <p className="mt-1 text-[0.75rem]/4 font-semibold text-danger-ink">
                      {p.stock <= 0 ? 'Agotado' : `Solo quedan ${formatQty(p.stock, p.unit)}`}: sirve para cotizar, no para cobrar
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {/* Cobro */}
      <div className="space-y-3 border-t border-line bg-surface-2/60 p-4">
        <div className="flex items-baseline justify-between">
          <span className="text-sm font-semibold text-muted">Total a pagar</span>
          <span className="tabular text-3xl font-extrabold tracking-tight">{formatCLP(total)}</span>
        </div>

        <p className="text-sm font-semibold text-muted">¿Cómo paga?</p>
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Medio de pago">
          {PAYMENT_METHODS.map((m) => {
            const Icon = PAYMENT_ICONS[m]
            return (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={payment === m}
                onClick={() => setPayment(m)}
                className={cn(
                  'flex h-16 flex-col items-center justify-center gap-1 rounded-xl border text-sm font-semibold transition-colors',
                  payment === m ? 'border-brand bg-brand-soft text-brand-ink' : 'border-line-strong bg-surface text-muted hover:text-fg',
                )}
              >
                <Icon className="size-5" />
                {m}
              </button>
            )
          })}
        </div>

        {payment === 'Efectivo' && (
          <div className="space-y-2">
            <p className="text-sm font-semibold text-muted">¿Con cuánto paga?</p>
            <div className="grid grid-cols-[1fr_auto] items-center gap-3">
              <MoneyInput
                value={received}
                onValueChange={setReceived}
                placeholder={total ? `${total.toLocaleString('es-CL')} (justo)` : 'Monto recibido'}
                aria-label="Monto recibido"
                className="h-12 text-lg font-bold"
              />
              <div className="text-right">
                <p className="text-sm font-semibold text-subtle">{missing ? 'Falta' : 'Vuelto'}</p>
                <p className={cn('tabular text-2xl font-extrabold', missing ? 'text-danger-ink' : 'text-ok-ink')}>
                  {formatCLP(missing || Math.max(0, change))}
                </p>
              </div>
            </div>
            {total > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {quickAmounts(total).map((v, i) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setReceived(v)}
                    className={cn(
                      'tabular h-11 rounded-xl border px-3 font-semibold transition-colors',
                      received === v ? 'border-brand bg-brand-soft text-brand-ink' : 'border-line-strong bg-surface hover:bg-surface-2',
                    )}
                  >
                    {i === 0 ? 'Justo' : formatCLP(v)}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <Button variant="primary" size="lg" className="h-16 w-full text-xl" disabled={!lines.length || missing > 0} onClick={checkout}>
          <CheckCircle2 className="!size-6" /> Cobrar {total > 0 && formatCLP(total)}
          <span className="ml-1 hidden rounded bg-black/15 px-1.5 py-0.5 text-xs lg:inline">F9</span>
        </Button>
        {/* Cotizar = mandar la cuenta sin cobrarla (listas de útiles). No vende ni cambia el stock */}
        <Button variant="outline" className="h-12 w-full" disabled={!lines.length} onClick={() => void sendQuote()}>
          <MessageCircle /> Mandar cotización por WhatsApp
        </Button>
      </div>
    </div>
  )

  return (
    <div className="lg:-mb-6 lg:grid lg:h-[calc(100dvh-6rem)] lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-5 xl:grid-cols-[minmax(0,1fr)_440px]">
      {/* Columna izquierda: escáner + búsqueda + productos */}
      <div className="flex min-h-0 flex-col gap-3 pb-24 lg:pb-0">
        {/* El buscador va en su propia fila (salvo en pantallas muy anchas) para que no quede aplastado */}
        <div className="grid grid-cols-2 gap-2 2xl:flex">
          <div className="relative col-span-2 2xl:flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-subtle" />
            <Input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onSearchKey}
              placeholder="Buscar producto…"
              className="h-12 pl-11 text-base"
              aria-label="Buscar producto"
              autoComplete="off"
              enterKeyHint="search"
            />
            {query ? (
              <button
                type="button"
                className="absolute top-1/2 right-0.5 grid size-11 -translate-y-1/2 place-items-center rounded-lg text-subtle hover:bg-surface-2"
                onClick={() => setQuery('')}
                aria-label="Limpiar búsqueda"
              >
                <X className="size-4" />
              </button>
            ) : (
              <span className="absolute top-1/2 right-3 hidden -translate-y-1/2 lg:block">
                <Kbd>F2</Kbd>
              </span>
            )}
          </div>
          <Button
            variant={cameraOn ? 'primary' : 'outline'}
            className="h-12"
            onClick={() => setCameraOn((c) => !c)}
            aria-pressed={cameraOn}
          >
            {cameraOn ? <CameraOff /> : <Camera />}
            {cameraOn ? (
              'Apagar cámara'
            ) : (
              <>
                <span className="sm:hidden">Cámara</span>
                <span className="hidden sm:inline">Escanear con cámara</span>
              </>
            )}
          </Button>
          <Button variant="outline" className="h-12" onClick={() => setCustomOpen(true)} title="Cobrar algo que no está en el inventario (F4)">
            <PenLine />
            Otro monto
          </Button>
        </div>

        <div className="hidden items-center gap-2 rounded-xl bg-ok-soft px-3 py-2 text-xs font-medium text-ok-ink lg:flex">
          <span className="relative flex size-2.5">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-ok opacity-60" />
            <span className="relative inline-flex size-2.5 rounded-full bg-ok" />
          </span>
          Puedes escanear con la pistola en cualquier momento, sin hacer clic en nada.
        </div>

        {cameraOn && (
          <Suspense fallback={<div className="aspect-[4/3] max-h-72 animate-pulse rounded-2xl bg-surface-2" />}>
            <CameraScanner className="mx-auto w-full max-w-md" onDetected={onCameraCode} onClose={() => setCameraOn(false)} />
          </Suspense>
        )}

        {!query && (
          <div className="no-scrollbar -mx-3 flex gap-1.5 overflow-x-auto px-3 sm:mx-0 sm:px-0" role="tablist" aria-label="Categorías">
            {[FREQUENT, ...categories].map((c) => (
              <button
                key={c}
                type="button"
                role="tab"
                aria-selected={category === c}
                onClick={() => setCategory(c)}
                className={cn(
                  'h-11 shrink-0 rounded-full border px-3.5 text-sm font-semibold transition-colors',
                  category === c ? 'border-fg bg-fg text-bg' : 'border-line-strong bg-surface text-muted hover:text-fg',
                )}
              >
                {c === FREQUENT ? '⭐ Más vendidos' : c}
              </button>
            ))}
          </div>
        )}

        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto lg:-mr-2 lg:pr-2">
          {visible.length === 0 ? (
            <Card>
              <EmptyState
                icon={<Search />}
                title={products.length ? 'Sin resultados' : 'Todavía no hay productos'}
                action={
                  <Button variant="primary" onClick={() => setCreateFor(/^\d+$/.test(query.trim()) ? query.trim() : '')}>
                    <Plus /> Crear producto
                  </Button>
                }
              >
                {products.length ? `No encontramos "${query}".` : 'Agrega productos o importa tu Excel.'}
              </EmptyState>
            </Card>
          ) : (
            <div className="grid grid-cols-2 gap-2 pt-2 sm:grid-cols-3 xl:grid-cols-4">
              {visible.map((p) => {
                const info = stockInfo.get(p.id)
                const out = info?.status === 'agotado'
                // Rojo (muy poco) y amarillo (queda poco), igual que en Productos
                const low = info?.status === 'critico'
                const soon = info?.status === 'cerca'
                const inCart = cart.find((l) => l.productId === p.id)?.qty
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => addToCart(p)}
                    className={cn(
                      'group relative flex min-h-28 flex-col justify-between rounded-2xl border bg-surface p-3 text-left transition-all hover:-translate-y-0.5 hover:shadow-md active:translate-y-0 active:scale-[0.98]',
                      inCart ? 'border-brand ring-1 ring-brand' : 'border-line hover:border-line-strong',
                      out && 'opacity-55',
                    )}
                  >
                    {inCart !== undefined && (
                      <span className="tabular absolute -top-2 -right-2 grid min-w-7 place-items-center rounded-full bg-brand px-1.5 py-0.5 text-xs font-bold text-on-brand shadow">
                        {formatQty(inCart, p.unit).replace(' kg', '')}
                      </span>
                    )}
                    <p className="line-clamp-2 text-sm leading-snug font-semibold">{p.name}</p>
                    <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-1">
                      <p className="tabular text-lg font-extrabold">
                        {formatCLP(p.price)}
                        {p.unit === 'kg' && <span className="text-xs font-semibold text-subtle">/kg</span>}
                      </p>
                      <span
                        className={cn(
                          'tabular flex items-center gap-0.5 text-xs font-semibold',
                          out || low ? 'text-danger-ink' : soon ? 'text-warn-ink' : 'text-subtle',
                        )}
                      >
                        {(out || low || soon) && <AlertTriangle className="size-3" />}
                        {out ? 'Agotado' : `Quedan ${formatQty(p.stock, p.unit)}`}
                      </span>
                    </div>
                  </button>
                )
              })}
              {hiddenInCategory > 0 && (
                <p className="col-span-full py-3 text-center text-sm text-muted">
                  Y {hiddenInCategory} productos más en esta categoría. Escribe el nombre arriba o escanea el código para encontrarlos.
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Columna derecha: carrito (escritorio) */}
      {isDesktop && <Card className="flex min-h-0 flex-col overflow-hidden">{cartPanel}</Card>}

      {/* Barra inferior del carrito (celular/tablet) */}
      {!isDesktop && (
        <div className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-20 px-3 pb-2">
          <button
            type="button"
            onClick={() => setCartOpen(true)}
            className="mx-auto flex h-16 w-full max-w-xl items-center gap-3 rounded-2xl bg-brand px-4 text-on-brand shadow-xl shadow-brand/30 active:scale-[0.99]"
          >
            <span className="relative">
              <ShoppingCart className="size-6" />
              {itemCount > 0 && (
                <span className="tabular absolute -top-2 -right-2.5 grid min-w-5 place-items-center rounded-full bg-on-brand px-1 text-[0.75rem] font-bold text-brand">
                  {lines.length}
                </span>
              )}
            </span>
            <span className="flex-1 text-left text-sm font-semibold">{lines.length ? 'Ver venta y cobrar' : 'Venta vacía'}</span>
            <span className="tabular text-xl font-extrabold">{formatCLP(total)}</span>
            <ChevronRight className="size-5" />
          </button>
        </div>
      )}

      <Modal open={!isDesktop && cartOpen} onClose={() => setCartOpen(false)} title="Cobrar venta" size="lg">
        <div className="-mx-5 -my-4 h-[75dvh]">{cartPanel}</div>
      </Modal>

      <WeightModal
        product={weightFor}
        onClose={() => setWeightFor(null)}
        onConfirm={(p, kg) => {
          setWeightFor(null)
          addToCart(p, kg)
        }}
      />

      <ReceiptModal sale={receipt} onClose={() => setReceipt(null)} />

      <ProductForm
        open={createFor !== null}
        initialBarcode={createFor || undefined}
        onClose={() => setCreateFor(null)}
        onSaved={(p) => {
          // Producto recién creado desde un código desconocido: se suma a la venta
          if (p.stock > 0) addToCart(p)
        }}
      />

      <ConfirmDialog
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        onConfirm={clearCart}
        title="¿Vaciar la venta?"
        confirmLabel="Vaciar"
        danger
      >
        Se quitarán todos los productos de la venta actual. El stock no se modifica.
      </ConfirmDialog>

      <CustomItemModal
        open={customOpen}
        onClose={() => setCustomOpen(false)}
        onAdd={(name, price, qty) => {
          setCart((c) => [...c, { productId: `libre-${uid()}`, qty, custom: { name, price } }])
          beepOk()
          setCustomOpen(false)
        }}
      />
    </div>
  )
}

// ---------- Venta libre (monto sin producto registrado) ----------

/**
 * Cantidad de una línea del carrito. Se escribe completa ("1,5", "12") y se aplica al salir del
 * campo o con Enter: así se pueden escribir decimales y una tecla suelta (o la pistola) no cambia
 * la venta a medias. Escape deja la cantidad como estaba.
 */
function QtyInput({ qty, unit, name, onCommit }: { qty: number; unit: Product['unit']; name: string; onCommit: (n: number) => void }) {
  const shown = unit === 'kg' ? String(qty).replace('.', ',') : String(qty)
  const [draft, setDraft] = useState<string | null>(null) // null = no se está editando
  const cancelled = useRef(false)
  const commit = () => {
    const text = draft
    setDraft(null)
    if (text === null || cancelled.current) {
      cancelled.current = false
      return
    }
    const n = parseQty(text, unit)
    if (n !== null && n !== qty) onCommit(n)
  }
  return (
    <input
      className="tabular h-11 w-14 border-x border-line-strong bg-transparent text-center text-sm font-bold outline-none focus:bg-brand-soft"
      inputMode={unit === 'kg' ? 'decimal' : 'numeric'}
      aria-label={`Cantidad de ${name}`}
      value={draft ?? shown}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={(e) => {
        setDraft(shown)
        e.target.select()
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          cancelled.current = true
          e.currentTarget.blur()
        }
      }}
    />
  )
}

function CustomItemModal({
  open,
  onClose,
  onAdd,
}: {
  open: boolean
  onClose: () => void
  onAdd: (name: string, price: number, qty: number) => void
}) {
  const [name, setName] = useState('')
  const [price, setPrice] = useState<number | null>(null)
  const [qty, setQty] = useState(1)
  useEffect(() => {
    if (open) {
      setName('')
      setPrice(null)
      setQty(1)
    }
  }, [open])
  if (!open) return null
  // $0 con nombre = algo de una lista para cotizar que el negocio no vende ("No lo tenemos")
  const notSold = price === 0 && name.trim() !== ''
  const ok = Boolean(price && price > 0) || notSold
  const submit = () => ok && onAdd(name.trim() || 'Varios', price!, qty)

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title="Cobrar otro monto"
      description="Para algo que no está en tu lista de productos (ej: un lápiz). No cambia el stock."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={submit} disabled={!ok}>
            {notSold ? 'Agregar «No lo tenemos»' : <>Agregar {ok && formatCLP(lineTotal(qty, price!))}</>}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div>
          <label htmlFor="free-amount" className="mb-1.5 block text-sm font-medium text-muted">
            ¿Cuánto cuesta?
          </label>
          <MoneyInput id="free-amount" value={price} onValueChange={setPrice} autoFocus className="h-14 text-2xl font-bold" placeholder="0" />
          <p className="mt-1.5 text-xs text-subtle">Para cotizar algo que no vendes: escribe 0 y qué es.</p>
        </div>
        <div className="grid grid-cols-[1fr_auto] gap-3">
          <div>
            <label htmlFor="free-name" className="mb-1.5 block text-sm font-medium text-muted">
              ¿Qué es? (opcional)
            </label>
            <Input id="free-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ej: Lápiz pasta, Regalo" maxLength={60} />
          </div>
          <div>
            <span className="mb-1.5 block text-sm font-medium text-muted">Cantidad</span>
            <div className="flex h-11 items-center rounded-xl border border-line-strong">
              <button type="button" className="grid size-11 place-items-center" onClick={() => setQty((q) => Math.max(1, q - 1))} aria-label="Menos">
                <Minus className="size-4" />
              </button>
              <span className="tabular w-8 text-center font-bold">{qty}</span>
              <button type="button" className="grid size-11 place-items-center" onClick={() => setQty((q) => q + 1)} aria-label="Más">
                <Plus className="size-4" />
              </button>
            </div>
          </div>
        </div>
        <button type="submit" className="hidden" />
      </form>
    </Modal>
  )
}

// ---------- Modal para productos a granel (kg) ----------

function WeightModal({
  product,
  onClose,
  onConfirm,
}: {
  product: Product | null
  onClose: () => void
  onConfirm: (p: Product, kg: number) => void
}) {
  const [value, setValue] = useState('')
  useEffect(() => setValue(''), [product])
  if (!product) return null
  const kg = parseQty(value, 'kg')
  const ok = kg !== null && kg > 0
  const submit = () => ok && onConfirm(product, roundQty(kg!, 'kg'))

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={product.name}
      description={`${formatCLP(product.price)} por kilo · quedan ${formatQty(product.stock, 'kg')}`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={submit} disabled={!ok}>
            Agregar {ok && formatCLP(lineTotal(kg!, product.price))}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
        className="space-y-3"
      >
        <label htmlFor="kg" className="block text-sm font-medium text-muted">
          Peso en kilos
        </label>
        <div className="relative">
          <Input
            id="kg"
            autoFocus
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="0,5"
            className="tabular h-16 pr-12 text-3xl font-bold"
          />
          <span className="absolute top-1/2 right-4 -translate-y-1/2 font-semibold text-subtle">kg</span>
        </div>
        <div className="grid grid-cols-4 gap-2">
          {[0.25, 0.5, 0.75, 1].map((v) => (
            <Button key={v} variant="outline" onClick={() => setValue(String(v).replace('.', ','))}>
              {v === 1 ? '1 kg' : `${v * 1000} g`}
            </Button>
          ))}
        </div>
      </form>
    </Modal>
  )
}

// ---------- Comprobante de la venta ----------

function ReceiptModal({ sale, onClose }: { sale: Sale | null; onClose: () => void }) {
  if (!sale) return null
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={
        <span className="flex items-center gap-2">
          <CheckCircle2 className="size-6 text-ok-ink" /> Venta N° {sale.number} registrada
        </span>
      }
      footer={
        <Button variant="primary" size="lg" className="w-full" onClick={onClose} data-autofocus>
          Nueva venta
        </Button>
      }
    >
      {sale.payment === 'Efectivo' && sale.change !== null && (
        <div className="mb-4 rounded-2xl bg-ok-soft p-4 text-center">
          <p className="text-sm font-semibold text-ok-ink">Vuelto a entregar</p>
          <p className="tabular text-4xl font-extrabold text-ok-ink">{formatCLP(sale.change)}</p>
          <p className="tabular mt-1 text-xs text-ok-ink/80">Recibido: {formatCLP(sale.received ?? sale.total)}</p>
        </div>
      )}
      <ul className="space-y-1.5 text-sm">
        {sale.items.map((it, i) => (
          <li key={`${it.productId}-${i}`} className="flex justify-between gap-3">
            <span className="min-w-0 truncate">
              <span className="tabular text-subtle">{formatQty(it.qty, it.unit)} ×</span> {it.name}
            </span>
            <span className="tabular font-semibold">{formatCLP(lineTotal(it.qty, it.unitPrice))}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex items-baseline justify-between border-t border-line pt-3">
        <span className="font-semibold">Total · {sale.payment}</span>
        <span className="tabular text-2xl font-extrabold">{formatCLP(sale.total)}</span>
      </div>
      {/* El voucher de la tarjeta sirve de boleta; en efectivo o transferencia el SII exige boleta aparte */}
      {(sale.payment === 'Efectivo' || sale.payment === 'Transferencia') && (
        <p className="mt-3 rounded-xl bg-info-soft p-3 text-center text-sm text-info-ink">
          Recuerda darle su <strong>boleta por {formatCLP(sale.total)}</strong> (en tu máquina o en la app del SII). Esta caja no da boletas.
        </p>
      )}
      <p className="mt-3 text-center text-xs text-subtle">Escanea el siguiente producto para empezar otra venta.</p>
    </Modal>
  )
}
