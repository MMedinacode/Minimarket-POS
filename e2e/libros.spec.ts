import { crearCaja, expect, irA, test } from './helpers'

const ISBN = '9780306406157'
const respuesta = { [`ISBN:${ISBN}`]: { title: 'Cien años de soledad', authors: [{ name: 'Gabriel García Márquez' }] } }

async function abrirFormulario(page: import('@playwright/test').Page) {
  await crearCaja(page)
  await irA(page, 'Productos')
  await page.getByRole('button', { name: 'Agregar el primero' }).click()
  const form = page.getByRole('dialog', { name: 'Agregar producto' })
  await expect(form).toBeVisible()
  return form
}

test.describe('Libros por ISBN', () => {
  test('al escribir un ISBN se propone el título y la categoría Libros', async ({ page }) => {
    await page.route('https://openlibrary.org/**', (route) =>
      route.fulfill({ json: respuesta, headers: { 'access-control-allow-origin': '*' } }),
    )
    const form = await abrirFormulario(page)
    await form.getByLabel('Código de barras').fill(ISBN)
    await expect(form.getByLabel('¿Cómo se llama?')).toHaveValue('Cien años de soledad - Gabriel García Márquez')
    await expect(form.getByLabel('Categoría')).toHaveValue('Libros')
    // El precio lo pone la librería: sigue vacío y se puede guardar el libro
    await form.getByLabel('¿A cuánto lo vendes?').fill('12990')
    await form.getByRole('button', { name: 'Guardar' }).click()
    await expect(form).toBeHidden()
    await expect(page.getByRole('listitem').filter({ hasText: 'Cien años de soledad' })).toBeVisible()
  })

  test('sin internet no se bloquea nada: se escribe el nombre a mano', async ({ page }) => {
    const form = await abrirFormulario(page) // helpers corta toda red externa
    await form.getByLabel('Código de barras').fill(ISBN)
    await expect(form.getByText(/No encontré este libro/)).toBeVisible()
    // El código ya dice que es un libro: el nombre no lo cambia a otra categoría
    await form.getByLabel('¿Cómo se llama?').fill('Como agua para chocolate')
    await expect(form.getByLabel('Categoría')).toHaveValue('Libros')
    await form.getByLabel('¿A cuánto lo vendes?').fill('5000')
    await form.getByRole('button', { name: 'Guardar' }).click()
    await expect(form).toBeHidden()
  })

  test('si el dueño ya escribió el nombre, no se lo pisa', async ({ page }) => {
    await page.route('https://openlibrary.org/**', (route) =>
      route.fulfill({ json: respuesta, headers: { 'access-control-allow-origin': '*' } }),
    )
    const form = await abrirFormulario(page)
    await form.getByLabel('¿Cómo se llama?').fill('Mi nombre')
    await form.getByLabel('Código de barras').fill(ISBN)
    await expect(form.getByText('Buscando el título')).toBeHidden()
    await expect(form.getByLabel('¿Cómo se llama?')).toHaveValue('Mi nombre')
  })
})
