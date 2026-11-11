# Moderación de acceso de apostadores

## Operación en Caja

En `/palenque/caja`, selecciona un folio. La ficha indica **Acceso activo** o **Acceso suspendido** y presenta el último cambio registrado.

- Solo el rol `admin` ve y utiliza **Suspender acceso** y **Reactivar acceso**. El rol `cajero` puede consultar el estado y el historial, sin cambiar el acceso.
- El diálogo identifica folio y nombre, exige un motivo de 5 a 600 caracteres y una casilla de confirmación del destinatario.
- Antes de confirmar se consulta el estado actual. Si cambió desde la ficha, se actualiza el historial y se requiere otra revisión.
- Cada cambio se registra con estado anterior/nuevo, motivo, administrador responsable y fecha. Los motivos son internos de administración; el aviso al apostador es genérico.
- Las últimas diez incidencias aparecen en la ficha. El PDF por folio incluye el historial completo.
- Una suspensión histórica anterior a esta función se muestra sin inventar un motivo ni un responsable.

## Efecto sobre sesión y dinero

La suspensión modifica únicamente el estado de acceso e invalida el token de sesión. Se emite el evento existente `account_suspended` a la aplicación conectada; el cliente cierra su sesión y limpia sus reproductores. Las nuevas peticiones autenticadas quedan rechazadas.

Las nuevas solicitudes de apuesta releen al usuario bajo bloqueo de fila antes de mover saldo, para rechazar una petición que concurra con una suspensión. La reactivación exige un inicio de sesión nuevo: no restaura tokens revocados.

No se eliminan usuarios ni registros. No se modifican saldo disponible, saldo retenido, saldo en retiro, posturas ni resultados. Las operaciones previas y solicitudes de caja pendientes conservan su proceso normal de liquidación o revisión. Suspender no confisca fondos ni resuelve reclamaciones de pago.

El control de apostadores no suspende cuentas de operadores ni al administrador. El botón de acceso de la mesa de control lleva al mismo diálogo de Caja para evitar decisiones sin motivo o historial.

## Garantías y alcance técnico

Tabla aditiva `lb_cuenta_moderaciones`; no se añaden ni modifican campos de saldos. El cambio de estado, revocación del token e inserción del registro de moderación son una sola transacción. Si falla el historial, se revierte el cambio completo.

Cada confirmación usa una clave de idempotencia y una versión de acceso derivada del último registro. Repetir el mismo envío no duplica la sanción. Reutilizar la clave con datos distintos o confirmar una ficha anterior a otro cambio devuelve conflicto. La comprobación de versión evita aceptar una ficha antigua incluso si otra persona ya suspendió y reactivó el folio.

- `GET /api/v1/live-betting/admin/cajero/usuarios/:id/moderacion`: consulta protegida para administrador/cajero.
- `POST /api/v1/live-betting/admin/cajero/usuarios/:id/acceso`: administrador; `activo` booleano, `motivo`, `version_esperada` y cabecera `Idempotency-Key`.
- La ruta anterior `/admin/usuarios/:id/toggle-activo` utiliza el mismo control. Peticiones antiguas sin motivo y revisión no aplican cambios.
- La sesión de operador conserva la protección de origen de las demás operaciones de Caja.

## Validación y reversión

La colección `backend/src/tests/cashier-withdrawals.cjs` incluye los casos de moderación y las regresiones de Caja. Usa exclusivamente un esquema PostgreSQL efímero con cuentas ficticias. La revisión de PC/móvil utiliza un servidor simulado; no suspende cuentas reales ni modifica monederos de producción.

Para revertir la interfaz o el código, restaurar el conjunto coherente de archivos respaldados y reiniciar la API. Conservar la tabla, los estados actuales de las cuentas y los registros de moderación; no restaurar automáticamente un estado de usuario antiguo.
