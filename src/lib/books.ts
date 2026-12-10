// Libros: si el código de barras es un ISBN (EAN-13 que parte con 978 o 979), se busca el título en
// Open Library para proponer el nombre. Es solo una ayuda: sin internet o sin resultado, se escribe a mano.
import { isValidEan13 } from './ean13'

export const BOOKS_CATEGORY = 'Libros'
export const OPEN_LIBRARY_ORIGIN = 'https://openlibrary.org'

export interface BookInfo {
  title: string
  author: string
}

export function isIsbnCode(code: string): boolean {
  return isValidEan13(code) && (code.startsWith('978') || code.startsWith('979'))
}

/** Saca título y primer autor de la respuesta de Open Library (o null si no viene nada útil) */
export function parseOpenLibrary(json: unknown, isbn: string): BookInfo | null {
  if (!json || typeof json !== 'object') return null
  const entry = (json as Record<string, unknown>)[`ISBN:${isbn}`] as
    | { title?: unknown; subtitle?: unknown; authors?: { name?: unknown }[] }
    | undefined
  if (!entry || typeof entry.title !== 'string' || !entry.title.trim()) return null
  const title = entry.title.trim()
  const first = entry.authors?.find((a) => typeof a?.name === 'string' && a.name.trim())
  return { title, author: first ? String(first.name).trim() : '' }
}

/** Nombre propuesto para el producto: "Título - Autor" */
export function bookName(b: BookInfo): string {
  return b.author ? `${b.title} - ${b.author}` : b.title
}

/** Busca el libro; ante cualquier falla (sin internet, tiempo, sin resultado) devuelve null y nada se bloquea */
export async function lookupBook(
  isbn: string,
  opts: { signal?: AbortSignal; fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<BookInfo | null> {
  if (!isIsbnCode(isbn)) return null
  const doFetch = opts.fetchFn ?? fetch
  const ctrl = new AbortController()
  const onAbort = () => ctrl.abort()
  opts.signal?.addEventListener('abort', onAbort)
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 6000)
  try {
    const res = await doFetch(`${OPEN_LIBRARY_ORIGIN}/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`, {
      signal: ctrl.signal,
    })
    if (!res.ok) return null
    return parseOpenLibrary(await res.json(), isbn)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    opts.signal?.removeEventListener('abort', onAbort)
  }
}
