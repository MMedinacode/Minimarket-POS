import { test, expect, crearCaja, irA, stockEnLista } from './helpers'

const CODIGO = '7801234567890'

/** Simula la pistola: escribe el código muy rápido y termina con Enter */
async function escanear(page: import('@playwright/test').Page) {
  await page.keyboard.type(CODIGO, { delay: 5 })
  await page.keyboard.press('Enter')
}

test.describe('Llegó mercadería', () => {
  test('una caja de 12 suma 12 de un escaneo, y deshacer resta el escaneo completo', async ({ page }) => {
    await crearCaja(page)
    await irA(page, 'Productos')
    await page.getByRole('button', { name: 'Agregar el primero' }).or(page.getByRole('button', { name: 'Agregar producto' })).first().click()
    const form = page.getByRole('dialog', { name: 'Agregar producto' })
    await form.getByLabel('¿Cómo se llama?').fill('Jugo Watts 1L')
    await form.getByLabel('¿A cuánto lo vendes?').fill('1290')
    await form.getByLabel('¿Cuántos tienes?').fill('0')
    await form.getByLabel('Código de barras').fill(CODIGO)
    await form.getByRole('button', { name: 'Guardar' }).click()
    await expect(form).toBeHidden()

    await page.getByRole('button', { name: 'Llegó mercadería' }).click()
    const panel = page.getByRole('heading', { name: 'Llegó mercadería' }).locator('xpath=ancestor::*[contains(@class,"ring-1")][1]')
    await expect(panel.getByRole('button', { name: '1', exact: true })).toHaveAttribute('aria-pressed', 'true')

    await panel.getByRole('button', { name: '12 (caja)' }).click()
    await escanear(page)
    await expect(panel.getByText('12 unidades sumadas en 1 producto')).toBeVisible()

    await panel.getByRole('button', { name: '1', exact: true }).click()
    await escanear(page)
    await expect(panel.getByText('13 unidades sumadas en 1 producto')).toBeVisible()

    await panel.getByRole('button', { name: 'Deshacer el último' }).click()
    await expect(panel.getByText('12 unidades sumadas en 1 producto')).toBeVisible()
    await panel.getByRole('button', { name: 'Deshacer el último' }).click()
    await expect(panel.getByText('Todavía no escaneas nada')).toBeVisible()

    // Una caja más y terminar: el stock queda en 12
    await panel.getByRole('button', { name: '12 (caja)' }).click()
    await escanear(page)
    await panel.getByRole('button', { name: 'Terminar' }).click()
    expect(await stockEnLista(page, 'Jugo Watts 1L')).toBe('12')

    // Al volver a abrir, parte de nuevo sumando de a 1
    await page.getByRole('button', { name: 'Llegó mercadería' }).click()
    await expect(page.getByRole('button', { name: '1', exact: true })).toHaveAttribute('aria-pressed', 'true')
  })

  test('si el equipo se traba en medio de un escaneo, el código llega completo', async ({ page }) => {
    await crearCaja(page)
    await irA(page, 'Vender')
    // Las teclas salen de la pistola juntas, pero la caja recién las procesa después de una pausa de 200 ms
    await page.evaluate((codigo) => {
      const teclas = [...codigo, 'Enter'].map((key) => new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      teclas.forEach((t, i) => {
        if (i === 5) for (const fin = performance.now() + 200; performance.now() < fin; );
        document.body.dispatchEvent(t)
      })
    }, CODIGO)
    await expect(page.getByText(`El código ${CODIGO} no está en tus productos`)).toBeVisible()
  })
})
