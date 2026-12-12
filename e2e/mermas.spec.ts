import { test, expect, agregarProducto, crearCaja, filaProducto, irA, stockEnLista } from './helpers'

/** Productos → Cambiar cantidad de un producto */
async function cambiarCantidad(page: import('@playwright/test').Page, nombre: string) {
  await irA(page, 'Productos')
  await filaProducto(page, nombre).getByRole('button', { name: 'Cambiar cantidad' }).click()
  return page.getByRole('dialog', { name: 'Cambiar cantidad' })
}

test.describe('Mermas: «este mes faltaron $X»', () => {
  test('sacar con motivo y contar quedan anotados a precio de costo; vencidos van aparte', async ({ page }) => {
    await crearCaja(page)
    await irA(page, 'Productos')
    await page.getByRole('button', { name: 'Agregar el primero' }).or(page.getByRole('button', { name: 'Agregar producto' })).first().click()
    const form = page.getByRole('dialog', { name: 'Agregar producto' })
    await form.getByLabel('¿Cómo se llama?').fill('Yogur Soprole')
    await form.getByLabel('¿A cuánto lo vendes?').fill('600')
    await form.getByLabel('¿Cuánto te costó?').fill('400')
    await form.getByLabel('¿Cuántos tienes?').fill('20')
    await form.getByRole('button', { name: 'Guardar' }).click()
    await expect(form).toBeHidden()

    // Sin reporte todavía
    await page.goto('/#/reportes')
    await expect(page.getByText('Este mes no faltó nada')).toBeVisible()

    // "Se perdieron o vencieron" pide el motivo antes de guardar
    let modal = await cambiarCantidad(page, 'Yogur Soprole')
    await modal.getByRole('radio', { name: 'Se perdieron o vencieron' }).click()
    await modal.getByLabel(/¿Cuántos hay que sacar\?/).fill('3')
    await expect(modal.getByRole('button', { name: 'Guardar' })).toBeDisabled()
    await modal.getByRole('radio', { name: 'Se venció' }).click()
    await modal.getByRole('button', { name: 'Guardar' }).click()
    await expect(modal).toBeHidden()

    modal = await cambiarCantidad(page, 'Yogur Soprole')
    await modal.getByRole('radio', { name: 'Se perdieron o vencieron' }).click()
    await modal.getByRole('radio', { name: 'No sé, falta' }).click()
    await modal.getByLabel(/¿Cuántos hay que sacar\?/).fill('2')
    await modal.getByRole('button', { name: 'Guardar' }).click()

    // Quedaban 15; al contar hay 12: faltan 3 más
    modal = await cambiarCantidad(page, 'Yogur Soprole')
    await modal.getByRole('radio', { name: 'Los conté y hay…' }).click()
    await modal.getByLabel(/¿Cuántos contaste\?/).fill('12')
    await modal.getByRole('button', { name: 'Guardar' }).click()
    expect(await stockEnLista(page, 'Yogur Soprole')).toBe('12')

    // Faltaron 2 + 3 = 5 × $400 = $2.000; vencidos 3 × $400 = $1.200 (aparte)
    await page.goto('/#/reportes')
    await expect(page.getByText('Este mes faltaron $2.000')).toBeVisible()
    await expect(page.getByText('Se vencieron o se rompieron').locator('..').getByText('$1.200')).toBeVisible()
    await expect(page.getByText('Los que más faltaron')).toBeVisible()

    // Al recargar sigue ahí: se espera a que la caja guarde (lo hace ~0,2 s después de cada cambio)
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            new Promise<number>((resolve) => {
              const req = indexedDB.open('minimarket-pos', 1)
              req.onsuccess = () => {
                const get = req.result.transaction('kv', 'readonly').objectStore('kv').get('adjustments')
                get.onsuccess = () => resolve((get.result as unknown[] | undefined)?.length ?? 0)
              }
            }),
        ),
      )
      .toBe(3)
    await page.reload()
    await expect(page.getByText('Este mes faltaron $2.000')).toBeVisible()
  })

  test('en celular (sin el botón en la lista) se llega desde Editar producto', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await crearCaja(page)
    await agregarProducto(page, { nombre: 'Pan Hallulla', precio: 200, cuantos: '30' })
    await filaProducto(page, 'Pan Hallulla').getByRole('button', { name: 'Editar' }).click()
    await page.getByRole('button', { name: /los contaste\? Cambiar cantidad/ }).click()
    await expect(page.getByRole('dialog', { name: 'Editar producto' })).toBeHidden()
    await expect(page.getByRole('dialog', { name: 'Cambiar cantidad' })).toContainText('Pan Hallulla · hoy quedan 30')
  })
})
