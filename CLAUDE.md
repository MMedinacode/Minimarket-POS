# CLAUDE.md — Caja Minimarket

Caja (POS) e inventario web para minimarkets, bazares y almacenes de barrio en Chile.
Demo: https://mmedinacode.github.io/Minimarket-POS/ · repo: MMedinacode/Minimarket-POS (público).

## Para quién es (manda sobre cualquier decisión de diseño)

Dueños de negocio de 50–60+ años, sin experiencia técnica y sin alguien que les explique
todos los días. Por eso:

- **Simple primero.** 5 secciones fijas: Inicio, Vender, Productos, Caja, Más. Lo avanzado
  (reportes, Excel, etiquetas, ajustes raros) va dentro de "Más" o en `<details>` "Más opciones".
- **Botones con texto**, nunca solo íconos. Botones grandes (≥ 44 px). Una acción principal por pantalla.
- **Lenguaje cotidiano, sin jerga:** "Se está acabando" (no "stock crítico"), "Ganas $500 por cada uno"
  (no "margen"), "Se vende mucho/normal/poco" (no "rotación alta/media/baja"), "Tarjeta" (no débito/crédito).
- Preguntas en vez de etiquetas en formularios ("¿A cuánto lo vendes?", "¿Cuántos tienes?").
- Toda acción peligrosa pide confirmación; borrar todo exige escribir BORRAR.
- Debe verse bien a **375 px** y con **letra grande** (`html.text-grande`, Más → Cómo se ve).

## Comandos

```bash
npm run dev       # http://localhost:5173
npm test          # 120 tests (incluye SQL real en PGlite, sin Docker)
npm run test:e2e  # 42 pruebas de punta a punta con Playwright en Edge (sin descargar navegadores; la de sin internet solo corre con :build)
npm run test:e2e:build   # las mismas contra la versión compilada (con CSP), en .e2e-dist/
npm run build     # tsc -b + vite build (+ service worker PWA)
npm run deploy    # build + publica dist/ en la rama gh-pages
npm run deploy:netlify   # build local (con .env) + publica en caja-minimarket.netlify.app
npm run iconos    # regenera public/icon-*.png y apple-touch-icon.png (sin librerías)
npm run soporte -- 4821 9375   # link de soporte para un cliente que olvidó la clave
npm run soporte -- llaves      # crea las llaves de soporte (la pública va a .env)
```

Flujo al terminar cambios: `npx tsc -b` → `npm test` → `npm run test:e2e:build` → probar en el navegador (celular 375 px y
computador) → commit → `git push` → `npm run deploy` → abrir el link público y verificar.

## Arquitectura

React 19 + Vite 8 + TypeScript 7 (estricto) + Tailwind v4 (tokens de color en `src/index.css`,
modo oscuro con clase `.dark`). Navegación por hash (`src/hooks/useHashRoute.ts`), pantallas en
`src/pages/`: las 5 secciones diarias van incluidas y solo Reportes, Excel, Ajustes, Cuenta y Ayuda usan `React.lazy`
(con lazy, React espera 300 ms antes de cambiar el "Cargando" por la pantalla). Sin backend propio: todo corre en el navegador.

- `src/store/reducer.ts` — **única** forma de cambiar datos. Cada acción describe lo que PASÓ
  (`registerSale`, `adjustStock`…), nunca el resultado. Es idempotente (aplicar dos veces no descuenta doble).
- `src/store/AppStore.tsx` — dos modos: **local** (IndexedDB, `src/lib/storage.ts`) o **cuenta**
  (Supabase vía el motor de sync). Las pantallas usan `useData / useActions / useCloud` y no saben en qué modo están.
- `src/lib/sync/engine.ts` — "primero local": `pantalla = base del servidor + cola pendiente`.
  Las acciones se guardan en una cola en IndexedDB y se envían a `apply_ops`; luego `pull_changes`.
- `supabase/schema.sql` — tablas con RLS por `owner_id = auth.uid()`, `apply_ops` (idempotente por `opId`,
  una op con error no bloquea la cola) y `pull_changes` (incremental por `updated_at`, borrado suave).
- `src/lib/auth.ts` — clave de la caja por dispositivo: PBKDF2-SHA256 (210k iteraciones, sal aleatoria),
  sin clave por defecto (asistente `pages/Setup.tsx`), bloqueo creciente 30 s / 2 min / 10 min.
- `src/lib/support.ts` + `scripts/soporte.mjs` — "Pedir ayuda por WhatsApp": la caja genera un código
  de 8 dígitos, el soporte lo firma (ECDSA P-256) con su llave privada (`~/.caja-minimarket/`, fuera del
  repo) y el link `#/soporte?r=<código>.<firma>` (`pages/SupportLink.tsx`) o el mensaje pegado en
  `components/SupportHelp.tsx` permite crear una clave nueva sin borrar datos. Un uso, 1 hora, atado al equipo.
  `VITE_SUPPORT_WHATSAPP` y `VITE_SUPPORT_PUBLIC_KEY` viven en `.env` (no en el repo público).
- `src/lib/stock.ts` — stock en 3 colores: rojo (`agotado`/`critico`, stock < `red`), amarillo (`cerca`, stock < `yellow`),
  verde (`ok`). Números, por prioridad: del producto (`minStock` = rojo, `warnStock` = amarillo; si falta uno se deduce) >
  `settings.stockLevels["categoría|unidad"]` (Ajustes → Avisos) > automático (`TYPE_LEVELS` por tipo × rotación, sube con la
  velocidad de venta). `OrderModal` incluye los rojos y ofrece agregar los amarillos.
- `src/lib/prices.ts` + `components/PriceRaiseModal.tsx` — "Subir precios" (Productos → Más opciones): % con
  redondeo hacia arriba; usa `updateProduct` con `{ price }` (no hay acción nueva) y "Deshacer" en el aviso.
- Mermas («Este mes faltaron $X», en Reportes): `adjustStock` con `log` ({ id, date, reason }) anota en `AppData.adjustments`
  (tabla `stock_adjustments`) la diferencia REAL del stock × costo. Motivos: `vencio`, `se_rompio`, `falta` (al sacar, obligatorio)
  y `conteo` ("Los conté y hay…"). "Llegaron más", "Llegó mercadería" y su "Deshacer" van SIN `log`: no son pérdida. El
  servidor anota con SU stock (dos cajas). `monthLosses` (`analytics.ts`): faltó = falta + conteos de menos; vencidos/rotos
  aparte; lo que sobró al contar se muestra, no se resta. En celular se llega desde Editar producto (`onAdjust`).
- `components/CashCountModal.tsx` — "Contar el cajón" en Caja: sencillo del inicio (pref local) + `expectedCash`;
  no guarda nada en los datos (`drawerDifference` en `analytics.ts`).
- `ENTREGA.md` — lista paso a paso para instalar la caja en un negocio (para el dueño del proyecto).
- `src/lib/storage.ts` — IndexedDB con reintento (reabre la conexión) y copia COMPLETA en localStorage con
  `savedAt` si IndexedDB falla; al cargar se usa la copia más nueva. `saveData` LANZA si no puede guardar en
  ningún lado y `AppStore` muestra un aviso rojo fijo (nunca perder ventas en silencio).
- `src/lib/salesChunks.ts` — en IndexedDB las ventas van **por mes** (`sales@meses` + `sales@AAAA-MM`; en modo cuenta
  `cloud:<uid>:base-sales@…`) y solo se reescribe el mes que cambió (compara por referencia: el reducer nunca modifica
  una venta, crea un objeto nuevo). Antes, con un año (~55.000 ventas, 31 MB) cada venta congelaba ~0,2-1 s. Las cajas
  con el formato antiguo (clave `sales`) se pasan solas al nuevo en el próximo guardado (`e2e/guardado.spec.ts`).
  Si la lista dice que hay un mes y no está, NO se abre la caja sin esas ventas (local: error; cuenta: se descarga todo).
- `daySummaryText` (`analytics.ts`) + botón "Resumen por WhatsApp" en Caja (abre `wa.me` con el texto, sin número).
- Cotización (listas de útiles): en Vender, "Mandar cotización por WhatsApp" arma con `quoteText` (`src/lib/quote.ts`) el
  mensaje del carrito sin cobrar (no vende ni toca el stock). Un agotado se agrega con "Cotizar igual" (el aviso) y "Cobrar" lo
  sigue bloqueando; "Otro monto" en $0 con nombre = "No lo tenemos" (sale en el mensaje y nunca se cobra).
- `src/lib/suppliers.ts` — proveedor de cada producto (`Product.supplier`, texto libre; "CCU" y "ccu" son el mismo por
  `supplierKey`) y `orderText`. `OrderModal` filtra por proveedor; `SupplierAssignModal` (Productos → Más opciones) anota
  muchos de una vez; `settings.supplierPhones` guarda el WhatsApp de cada uno (sin SQL: va en `stores.settings`).
  Un pedido enorme no cabe en el link de WhatsApp (`whatsappLink`, tope 4.000 caracteres): se copia para pegarlo.
- `soldWithoutCost` (`analytics.ts`): sin costo anotado toda la venta cuenta como ganancia; Inicio y Reportes lo avisan.
- `components/SignOutDialog.tsx` — "Cerrar sesión" (Más y menú lateral). Sin cuenta equivale a bloquear; con cuenta la cierra
  y deja la pref `cuentaCerrada`: al abrir con la clave, `CloudPrompts` pide entrar a la cuenta (si no, se vería una caja vacía).
- Reportes: período 7/30/90 días (`periodTotals`, `salesByCategory`, `salesBySupplier`, `salesByPayment`, `salesByWeekday`) y
  `RankBars` en `components/charts.tsx`. Los promedios dividen por días CON ventas (negocio nuevo o que cierra domingos).
- Google Sheets: NO hay conexión en vivo (exigiría OAuth de Google con verificación o un link público con datos del negocio).
  Se descarga el Excel y se importa en `sheets.new` (Más → Excel y respaldo). El Excel trae hojas "Por categoria" y "Por proveedor".
- `src/lib/backup.ts` + `components/BackupReminder.tsx` — sin cuenta, Inicio recuerda cada 7 días descargar
  el Excel (se marca también al exportar desde Excel y respaldo). Con cuenta no aparece.

- `since(lista, desde)` (`src/lib/utils.ts`): descarta de una pasada lo anterior comparando el texto de la fecha. Usarlo antes de
  cualquier cálculo por período; convertir a `Date` todo el historial pesa más con cada mes de uso.
- Letra mínima 14 px: `--text-xs` está redefinido en `src/index.css` (Tailwind trae 12). El carrito de Vender conserva 12 px a propósito
  hasta las visitas de enero.

## Reglas que no se deben romper

1. **Nunca enviar el stock como número absoluto** entre dispositivos. Solo operaciones ("se vendieron 2").
   La única excepción es cuando el usuario escribe la cantidad a mano (`adjustStock` modo `set`, o
   `updateProduct` con `stock` SOLO si el campo cambió — ver `ProductForm`).
2. **El reducer y `apply_ops` deben hacer lo mismo** (mismos redondeos: unidades enteras, kg a 3 decimales;
   mismo tope en 0 salvo `allowNegativeStock`). Si cambias uno, cambia el otro y agrega un test en
   `src/lib/sync/sync.test.ts` (corre el SQL real).
3. Toda acción nueva que modifique datos: agregarla al tipo `Action` del reducer, a `apply_ops` y a los tests.
4. En Supabase va solo la **publishable key** (`VITE_SUPABASE_PUBLISHABLE_KEY`); la seguridad la da RLS.
   Jamás la secret key en el front.
5. Crear/restablecer la clave de la caja con una cuenta abierta exige re-ingresar la contraseña de la cuenta
   o un link de soporte firmado (si no, cualquiera con el equipo podría entrar a los datos de la nube).
   "Borrar todo" cierra la cuenta en el equipo (y solo olvida la clave si comprobó que se borró). Nunca verificar
   el soporte con un secreto compartido (HMAC): el repo y la app son públicos; solo la llave pública va en el front.
   "Olvidé mi clave → Entrar con mi cuenta" acepta SOLO la cuenta de ese equipo (pref `cuentaEquipo`,
   `verifyOwner` con un cliente Supabase aparte que no reemplaza la sesión): si no, cualquiera crearía una cuenta propia.
7. Cada línea de una venta guarda `deducted` (cuánto se descontó de verdad; si no alcanzaba, menos que `qty`).
   Anular devuelve `deducted` (o `qty` en ventas antiguas): el reducer y `apply_ops` lo calculan igual.
9. Cantidades: usar `parseQty(texto, unidad)` (en kilos el punto es decimal: "1.250" = 1,25 kg) y `lineTotal(qty, precio)`
   para el total de cada línea (redondeo exacto sobre gramos). `parseLocaleNumber` es para precios.
8. Importar Excel nunca pisa con valores por defecto lo que el archivo no traía (`keep` en `ProductDraft`), y
   "Reemplazar todo" conserva el id de los productos que ya existían (las ventas antiguas apuntan a ese id).
6. Todo el texto de la UI y los comentarios van en español de Chile, en palabras simples.

## Tests (`npm test`)

- `src/lib/logic.test.ts` — categorías automáticas, stock crítico, reducer, caja, importación Excel.
- `src/lib/excel-io.test.ts` — archivos reales con SheetJS (CSV UTF-8 y Windows-1252 con `;`, xlsx ida y vuelta).
- `src/lib/sync/sync.test.ts` — motor de sync contra PostgreSQL real (PGlite) con el mismo `schema.sql`.
- `src/lib/ean13.test.ts` — códigos de barra comparados con JsBarcode (solo dev).
- `src/lib/auth.test.ts` — clave, migración de la huella antigua y bloqueo.
- `src/lib/logic.test.ts` también cubre los 3 colores (bordes, kilos, rotación, velocidad, prioridad producto/tipo/automático).
- `src/lib/prices.test.ts` — subir precios con redondeo y la cuenta de "Contar el cajón".
- `src/lib/backup.test.ts` — cuándo aparece y se pospone el aviso de respaldo.
- `src/lib/salesChunks.test.ts` — qué meses se escriben, borran y leen.
- `src/lib/sync/sync.test.ts` también cubre: páginas con horas empatadas, anular una venta ya borrada, numeración
  tras borrar todo y reintentos de operaciones fallidas.
- `src/lib/suppliers.test.ts` — proveedores, mensaje del pedido, columna Proveedor del Excel y reportes por período.
- `src/lib/support.test.ts` — corre `scripts/soporte.mjs` de verdad (llaves temporales, `--sin-env --sin-copiar`)
  y comprueba que la app acepte su link una sola vez y rechace vencidos, de otro código o de otra llave.

## Detalles que ya costaron tiempo

- Supabase Auth usa `flowType: 'pkce'` (`src/lib/sync/supabase.ts`). NO volver a 'implicit': con implicit, un link con
  `#access_token=…` de OTRA cuenta abría sesión en la caja bloqueada. Con PKCE el link del correo solo abre sesión en el
  navegador que lo pidió; si se abre en otro, `explainEmailLink` (AppStore) lo explica y limpia la dirección.
- CSP: `vite.config.ts` (`cspPlugin`, solo al compilar) agrega un `<meta>` con la huella del script del tema de
  `index.html`; si cambias ese script la huella se recalcula sola. connect-src = 'self' + el host de `VITE_SUPABASE_URL`.
  Las pruebas e2e fallan si la CSP bloquea algo. Nada de `eval`/`new Function` ni scripts de otros sitios.
- `apply_ops` acepta máximo 500 operaciones por llamada, `pull_changes` páginas de 1 a 1000 y `upsert_product` rechaza
  un `uid` distinto de `auth.uid()`.
- Pruebas e2e: `e2e/helpers.ts` corta toda red externa (nunca tocan Supabase). Clave de prueba en ese archivo.
- Sin internet: `clientsClaim: true` (workbox, `vite.config.ts`) hace que la caja quede guardada desde la PRIMERA visita. Sin eso,
  si se cortaba la red antes de recargar, "Vender" mostraba "Algo falló" (`e2e/sin-internet.spec.ts`, solo con `test:e2e:build`).
  No choca con `registerType: 'prompt'`: la versión nueva sigue esperando a "Actualizar" (skipWaiting solo por mensaje).

- Lector de códigos (`useBarcodeScanner`): medir con `e.timeStamp`, nunca con `performance.now()`. Si el equipo se traba en medio de
  un escaneo, se perdían los primeros dígitos (`e2e/recibir.spec.ts`).
- Tailwind v4: hijos de `.grid` tienen `min-width: 0` global (si no, tablas/gráficos estiran la página en celular).
- `max-width` no funciona en celdas `<td>`: limitar un `<div>` interno.
- En el panel del navegador, medir el ancho recargando cada ruta (el viewport emulado no se achica al navegar)
  y las capturas a veces salen a medio pintar: confirmar con `getComputedStyle`.
- CSV de Excel en Chile: leer como texto (UTF-8 o Windows-1252) con `raw: true`, o "1.350" se lee como 1,35.
- GitHub Pages sin Actions (el token de `gh` no tiene scope `workflow`): se publica con `npm run deploy`.
- Netlify: publicar siempre con `npm run deploy:netlify` (compila aquí con el `.env`). No conectar el repo para
  que Netlify compile: sin el `.env` la app saldría sin ayuda por WhatsApp. GitHub Pages y Netlify son orígenes
  distintos (datos del navegador separados) y el link de soporte debe apuntar al que usa el cliente.
- Para probar que se rechaza una firma alterada, cambia un carácter del MEDIO: el último carácter base64url
  de una firma de 64 bytes tiene bits de relleno y cambiarlo puede dejar la misma firma.
- El puerto 5173 puede estar ocupado por otro proyecto: `.claude/launch.json` usa `autoPort` y
  `vite.config.ts` lee `PORT`. Con otro puerto, generar el link con `MM_APP_URL=http://localhost:PUERTO/`.
- `supabase/schema.sql`: `apply_ops` toma un candado por cuenta (`select … for update` en `stores`) y RELANZA los
  errores pasajeros (40P01, 40001, 55P03, 53xxx) para que la app reintente; los demás errores quedan por operación.
  El motor (`engine.ts`) baja a lotes de 1 si un lote completo falla y aparta una operación tras 5 fallos.
- El proyecto Supabase gratis se pausa solo si nadie lo usa (22-10 y de nuevo el 04-11): antes de una demo con cuenta, revisar
  que esté activo. Si cambias el esquema, aplica la migración ANTES de `npm run deploy`.
- Probar campos que actúan al "salir" (onBlur) en el panel del navegador: `el.focus()` no funciona si la ventana no
  tiene foco; disparar `new FocusEvent('focusin'/'focusout', { bubbles: true })`.
- `scripts/generar-ejemplo.mjs` importa `src/data/mockData.ts` con Node directo: los imports de ese archivo deben llevar
  la extensión `.ts` (si no, `npm run ejemplo` falla).
- Copiar al portapapeles en Windows: `clip.exe` deja un BOM invisible; el script usa `Set-Clipboard` con el
  texto en una variable de entorno. En pruebas usar `--sin-copiar` para no pisar el portapapeles del dueño.
