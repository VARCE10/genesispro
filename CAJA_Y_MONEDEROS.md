# Caja y monederos de GenesisPro

## Acceso y operación

- Caja: https://genesispro.vip/palenque/caja
- Acceso de operadores: https://genesispro.vip/palenque/acceso
- Control: https://genesispro.vip/palenque/control

El alta inicial utiliza un enlace privado de un solo uso, válido durante 30 minutos. El administrador elige su propio usuario y contraseña (mínimo 10 caracteres). El enlace se genera localmente con `docker exec genesispro-api node /app/src/scripts/createOperatorInvite.cjs`; no se incluyen credenciales en este manual. El comando invalida invitaciones anteriores pendientes.

Los operadores acceden con una cookie HttpOnly, Secure y SameSite Strict, con duración de 8 horas. El acceso de operador no invalida la sesión del apostador. El administrador y el cajero pueden operar la caja; el juez accede a la mesa de control. La antigua cabecera `x-admin-key` y el parámetro `adminKey` ya no autorizan operaciones.

## Acreditar un monedero

1. Buscar y seleccionar el folio, nombre o teléfono del apostador.
2. Revisar los saldos disponible, en juego y en retiro.
3. Indicar monto y referencia única del ingreso.
4. Elegir:
   - **Comprobante:** adjuntar la foto original en PNG, JPEG o WebP, de hasta 7 MB, y verificar que el dinero llegó al banco.
   - **Efectivo:** registrar quién entregó el dinero y confirmar que se recibió físicamente.
5. Revisar la confirmación: destinatario, monto, saldo actual, saldo resultante, medio y operador.
6. Confirmar. El dinero se acredita y el apostador recibe una actualización de su monedero.

La imagen es respaldo, no una verificación automática del banco. El operador debe cotejar referencia, importe y destinatario en la cuenta bancaria. La pantalla evita repetir un mismo envío mediante un identificador de operación persistente en la sesión. El backend serializa y registra ese identificador dentro de la transacción. Esto no sustituye la conciliación bancaria ni detecta por sí solo un mismo depósito presentado con referencias o identificadores distintos.

Si el saldo cambia mientras se confirma (por una apuesta u otro movimiento), la operación se rechaza para actualizar y revisar nuevamente; no se acredita un importe con una vista desactualizada.

Los comprobantes manuales nuevos están bajo la ruta autenticada de caja. Las fotos antiguas y las subidas desde el flujo anterior del apostador conservan sus rutas de compatibilidad. No se deben distribuir esas referencias públicamente.

## Comprobantes enviados por el apostador

Las solicitudes pendientes aparecen en la caja. Abrir **Revisar**, ver ticket, folio, importe y referencia, verificar el ingreso bancario y aprobar. Rechazar requiere indicar una nota en la pantalla. La aprobación usa bloqueo de fila; repetirla no vuelve a acreditar. Los retiros pendientes se marcan pagados solo después de realizar la transferencia por el neto indicado. Un retiro rechazado reintegra su saldo retenido para retiro.

Crear un folio rápido no abona dinero automáticamente: se crea sin saldo y la recarga se registra después con respaldo en caja.

## Estado de cuenta PDF

El PDF por folio no se limita a los últimos 60/80 movimientos. Incluye:

- Saldos actuales: disponible, en juego y en retiro.
- Libro completo de cargos, abonos, referencias, respaldo, operador y saldo disponible anterior/posterior.
- Detalle de posturas y apuestas amarradas por evento y pelea.
- Premios, utilidad neta, pérdidas y corretaje. El corretaje ya incluido en el pago neto no vuelve a restarse.
- Solicitudes de depósito y retiro, con su resolución y notas.
- Nuevas instantáneas de los tres componentes del monedero.
- Versiones nuevas de posturas, cazadas, liquidaciones y comisiones, incluidas reversiones.
- Imágenes originales PNG/JPEG disponibles; los WebP y archivos históricos no encontrados se identifican por su referencia sin inventar contenido.

El informe se lee dentro de una transacción de solo lectura con instantánea consistente. Señala las diferencias del libro y las discontinuidades detectadas. Los saldos por pelea se identifican como el saldo anterior al primer movimiento y el posterior al último movimiento registrado de esa pelea; depósitos u otras peleas simultáneas pueden intercalarse.

### Límite histórico importante

Antes de activar esta auditoría no se guardaban todas las instantáneas de retenidos/retiros ni todas las versiones de las comisiones. El PDF mantiene los datos históricos existentes y distingue el inicio de la nueva auditoría; no reconstruye datos inexistentes como si fueran originales.

## Validación y reversión

Las pruebas de caja usan un esquema PostgreSQL efímero separado, con folios y saldos ficticios. Verifican duplicados concurrentes, rollback, precisión de centavos, comprobantes, auditoría, control de acceso y PDF paginado. Las pruebas visuales usan un servidor local que simula todas las respuestas y nunca acredita monederos de producción.

Los respaldos previos al despliegue están en `/opt/genesispro/backups/`. Para revertir código, restaurar los archivos respaldados, validar Nginx, reiniciar la API y recargar Nginx. No eliminar tablas ni registros nuevos para revertir una interfaz: los asientos y auditorías deben conservarse. Revisar compatibilidad del acceso antes de restaurar una versión antigua con autenticación obsoleta.

## Cámaras y pendientes de verificación

Las claves oficiales son `anillo1` y `anillo2`. En Larix, usar intervalo de cuadros clave de 1 segundo; a 30 fps equivale a GOP 30. Esto reduce la espera de una imagen decodificable, pero no garantiza un tiempo fijo de arranque ni una latencia extremo a extremo de 150 ms.

La señalización nueva se sirve desde `wss://genesispro.vip/stream/live/...`, en el mismo origen que la página. Sigue exigiendo nonce de un solo uso y la misma validación de navegador. La ruta anterior de `live.genesispro.vip` se conserva como compatibilidad. El problema reportado de Chrome móvil necesita confirmación en el teléfono con esta ruta; la prueba de escritorio no lo demuestra resuelto.


## Retiros y tickets (6 de noviembre de 2026)

El flujo con doble confirmación, reserva de saldo, plazo de 24 horas, revisión asignada, comprobante de salida y envío manual por WhatsApp personal se documenta en [RETIROS_Y_TICKETS.md](RETIROS_Y_TICKETS.md). El correo utiliza una cola con registro de aceptación del proveedor.


## Moderación de acceso de apostadores

Caja incluye suspensión y reactivación exclusivas de administración, con motivo, confirmación e historial. El acceso se administra por separado de los saldos; no se confiscan fondos ni se alteran liquidaciones pendientes. Operación y alcance: [MODERACION_DE_CUENTAS.md](MODERACION_DE_CUENTAS.md).
