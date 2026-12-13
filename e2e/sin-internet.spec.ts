import { agregarProducto, buscarYAgregar, crearCaja, expect, irA, test } from './helpers'

// El service worker (la caja guardada en el equipo) solo existe en la versión compilada
const BUILD = process.env.npm_lifecycle_event === 'test:e2e:build' || process.env.E2E_BUILD === '1'

test.describe('Sin internet', () => {
  test.skip(!BUILD, 'Solo con npm run test:e2e:build (en desarrollo no hay service worker)')

  test('primer día: si se corta internet antes de recargar, igual se puede vender', async ({ page, context }) => {
    await crearCaja(page)
    await agregarProducto(page, { nombre: 'Galletas Tritón', precio: 1500, cuantos: '10' })
    // La caja ya quedó guardada en el equipo (sin recargar la página)
    await page.evaluate(() => navigator.serviceWorker.ready)

    await context.setOffline(true)
    // "Vender" y "Caja" no se habían abierto: sus archivos tienen que salir de lo guardado
    await irA(page, 'Vender')
    await buscarYAgregar(page, 'Galletas Tritón')
    await page.getByRole('button', { name: /^Cobrar/ }).click()
    await expect(page.getByRole('dialog', { name: /Venta N° 1 registrada/ })).toBeVisible()
    await page.getByRole('button', { name: 'Nueva venta' }).click()
    await irA(page, 'Caja')
    await expect(page.getByText('Algo falló')).toBeHidden()
    await expect(page.getByText('$1.500').first()).toBeVisible()
  })
})
