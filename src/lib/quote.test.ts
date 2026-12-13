import { describe, expect, it } from 'vitest'
import { quoteText } from './quote'
import { whatsappLink } from './suppliers'

const p = (name: string, price: number, stock: number, unit: 'un' | 'kg' = 'un') => ({ name, price, stock, unit })

describe('cotización', () => {
  const text = quoteText(
    [
      { product: p('Cuaderno college', 1500, 20), qty: 2 },
      { product: p('Compás', 3990, 0), qty: 1 },
      { product: p('Lápiz grafito', 300, 3), qty: 5 },
      { product: p('Regla 30 cm', 0, Number.POSITIVE_INFINITY), qty: 1 },
      { product: p('Maní', 8000, 5, 'kg'), qty: 0.25 },
    ],
    { businessName: 'Librería Don Pedro', date: new Date(2027, 2, 1, 12) },
  )

  it('una línea por producto, con avisos de stock y lo que no se vende', () => {
    const lines = text.split('\n')
    expect(lines[0]).toMatch(/^\*Cotización · Librería Don Pedro\* \(.*\)$/)
    expect(lines).toContain('• 2 × Cuaderno college: $3.000')
    expect(lines).toContain('• 1 × Compás: $3.990 (agotado por ahora, te aviso cuando llegue)')
    expect(lines).toContain('• 5 × Lápiz grafito: $1.500 (por ahora quedan 3)')
    expect(lines).toContain('• 1 × Regla 30 cm: no lo tenemos')
    expect(lines).toContain('• 0,25 kg de Maní: $2.000')
  })

  it('el total suma toda la lista (también lo agotado) y no lo que no se vende', () => {
    expect(text).toContain('*Total: $10.490*')
    expect(text.endsWith('Precios de hoy, sujetos a stock.')).toBe(true)
  })

  it('una lista escolar normal cabe en el link de WhatsApp', () => {
    const lista = Array.from({ length: 40 }, (_, i) => ({ product: p(`Producto escolar número ${i + 1}`, 1990, 10), qty: 2 }))
    expect(whatsappLink(quoteText(lista, { businessName: 'Librería' })).fits).toBe(true)
  })
})
