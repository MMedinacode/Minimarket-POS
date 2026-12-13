// Cotización: la lista que arma el librero en Vender, como mensaje para mandar por WhatsApp.
import type { Product } from '../types'
import { formatCLP, formatDate, formatQty, lineTotal } from './utils'

export interface QuoteLine {
  product: Pick<Product, 'name' | 'unit' | 'price' | 'stock'>
  qty: number
}

function lineText({ product: p, qty }: QuoteLine): string {
  const what = p.unit === 'kg' ? `${formatQty(qty, 'kg')} de ${p.name}` : `${formatQty(qty, 'un')} × ${p.name}`
  // Precio $0 = algo de la lista que la librería no vende
  if (p.price === 0) return `• ${what}: no lo tenemos`
  const note = p.stock <= 0 ? ' (agotado por ahora, te aviso cuando llegue)' : qty > p.stock ? ` (por ahora quedan ${formatQty(p.stock, p.unit)})` : ''
  return `• ${what}: ${formatCLP(lineTotal(qty, p.price))}${note}`
}

/** Mensaje de la cotización. El total suma toda la lista, aunque algo esté agotado: es lo que cuesta. */
export function quoteText(lines: QuoteLine[], opts: { businessName: string; date?: Date }): string {
  const total = lines.reduce((a, l) => a + lineTotal(l.qty, l.product.price), 0)
  return [
    `*Cotización · ${opts.businessName}* (${formatDate(opts.date ?? new Date())})`,
    '',
    ...lines.map(lineText),
    '',
    `*Total: ${formatCLP(total)}*`,
    'Precios de hoy, sujetos a stock.',
  ].join('\n')
}
