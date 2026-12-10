import { describe, expect, it, vi } from 'vitest'
import { bookName, isIsbnCode, lookupBook, parseOpenLibrary } from './books'

const ISBN = '9780306406157'
const reply = { [`ISBN:${ISBN}`]: { title: ' Cien años de soledad ', authors: [{ name: 'Gabriel García Márquez' }, { name: 'Otro' }] } }
const okFetch = (body: unknown, ok = true) => vi.fn(async () => ({ ok, json: async () => body }) as Response) as unknown as typeof fetch

describe('libros por ISBN', () => {
  it('solo acepta EAN-13 válidos que parten con 978 o 979', () => {
    expect(isIsbnCode(ISBN)).toBe(true)
    expect(isIsbnCode('9780306406158')).toBe(false) // dígito verificador malo
    expect(isIsbnCode('7801234500013')).toBe(false) // producto normal
    expect(isIsbnCode('2000000000015')).toBe(false) // código interno
  })

  it('saca título y primer autor', () => {
    const b = parseOpenLibrary(reply, ISBN)
    expect(b).toEqual({ title: 'Cien años de soledad', author: 'Gabriel García Márquez' })
    expect(bookName(b!)).toBe('Cien años de soledad - Gabriel García Márquez')
    expect(bookName({ title: 'Solo título', author: '' })).toBe('Solo título')
  })

  it('devuelve null si no hay resultado o viene raro', () => {
    expect(parseOpenLibrary({}, ISBN)).toBeNull()
    expect(parseOpenLibrary(null, ISBN)).toBeNull()
    expect(parseOpenLibrary({ [`ISBN:${ISBN}`]: { title: '  ' } }, ISBN)).toBeNull()
  })

  it('lookupBook consulta Open Library y nunca lanza error', async () => {
    const f = okFetch(reply)
    expect((await lookupBook(ISBN, { fetchFn: f }))?.title).toBe('Cien años de soledad')
    expect(f).toHaveBeenCalledWith(expect.stringContaining(`https://openlibrary.org/api/books?bibkeys=ISBN:${ISBN}`), expect.anything())
    expect(await lookupBook(ISBN, { fetchFn: okFetch({}, false) })).toBeNull()
    const sinInternet = vi.fn(async () => { throw new TypeError('Failed to fetch') }) as unknown as typeof fetch
    expect(await lookupBook(ISBN, { fetchFn: sinInternet })).toBeNull()
    expect(await lookupBook('7801234500013', { fetchFn: f })).toBeNull()
  })
})
