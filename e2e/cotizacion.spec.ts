import { agregarProducto, buscarYAgregar, crearCaja, expect, irA, stockEnLista, test } from './helpers'

test.describe('Cotización de listas de útiles', () => {
  test('se arma en Vender, sale por WhatsApp con agotados y "no lo tenemos", y al cobrar solo se vende lo que hay', async ({ page }) => {
    await crearCaja(page)
    await agregarProducto(page, { nombre: 'Cuaderno college', precio: 1500, cuantos: '10' })
    await agregarProducto(page, { nombre: 'Compás metálico', precio: 3990, cuantos: '0' })

    await irA(page, 'Vender')
    // No se abre WhatsApp de verdad: se anota el link que se iba a abrir
    await page.evaluate(() => {
      window.open = ((url: string) => {
        ;(window as unknown as { abierto: string }).abierto = url
        return null
      }) as typeof window.open
    })

    await buscarYAgregar(page, 'Cuaderno college')
    await page.getByRole('button', { name: 'Agregar uno de Cuaderno college' }).click()

    // Agotado: no se puede vender, pero sí cotizar
    await buscarYAgregar(page, 'Compás metálico')
    await page.getByRole('button', { name: 'Cotizar igual' }).click()
    await expect(page.getByText('Agotado: sirve para cotizar, no para cobrar')).toBeVisible()

    // Algo de la lista que la librería no vende: $0 con nombre
    await page.getByRole('button', { name: 'Otro monto' }).click()
    const otro = page.getByRole('dialog', { name: 'Cobrar otro monto' })
    await otro.getByLabel('¿Cuánto cuesta?').fill('0')
    await expect(otro.getByRole('button', { name: /^Agregar/ })).toBeDisabled() // sin nombre no
    await otro.getByLabel(/¿Qué es\?/).fill('Regla 30 cm')
    await otro.getByRole('button', { name: 'Agregar «No lo tenemos»' }).click()
    await expect(otro).toBeHidden()

    await page.getByRole('button', { name: 'Mandar cotización por WhatsApp' }).click()
    const url = await page.evaluate(() => (window as unknown as { abierto: string }).abierto)
    expect(url.startsWith('https://wa.me/?text=')).toBe(true)
    const texto = decodeURIComponent(url.split('text=')[1])
    expect(texto).toContain('*Cotización · Almacén de Prueba*')
    expect(texto).toContain('• 2 × Cuaderno college: $3.000')
    expect(texto).toContain('• 1 × Compás metálico: $3.990 (agotado por ahora, te aviso cuando llegue)')
    expect(texto).toContain('• 1 × Regla 30 cm: no lo tenemos')
    expect(texto).toContain('*Total: $6.990*')

    // Cotizar no vende: el stock sigue igual. Y con el agotado en la lista, cobrar se bloquea
    await page.getByRole('button', { name: /^Cobrar/ }).click()
    await expect(page.getByText(/"Compás metálico" está agotado\. Quítalo de la venta para cobrar/)).toBeVisible()

    // El apoderado compra lo que hay: se quita el agotado y se cobra (la regla a $0 no entra a la venta)
    await page.getByRole('button', { name: 'Eliminar Compás metálico de la venta' }).click()
    await page.getByRole('button', { name: /^Cobrar/ }).click()
    const comprobante = page.getByRole('dialog', { name: /Venta N° 1 registrada/ })
    await expect(comprobante).toBeVisible()
    await expect(comprobante).toContainText('$3.000')
    await expect(comprobante).not.toContainText('Regla 30 cm')
    await comprobante.getByRole('button', { name: 'Nueva venta' }).click()
    expect(await stockEnLista(page, 'Cuaderno college')).toBe('8')
  })
})
