# Controles operativos de Caja

## Abonos y supervisión

El cajero puede acreditar hasta $20,000 MXN por operación. Se aplica tanto a abonos manuales como a aprobación de depósitos. No puede usar el tipo ajuste_admin. Los importes mayores los registra directamente un administrador con sesión segura y contraseña confirmada en los últimos cinco minutos; quedan ligados al responsable y a auditoría. El dinero y su comprobante deben verificarse antes de acreditar.

Este límite es por operación; no constituye una conciliación bancaria automática ni impide fraccionar operaciones. El libro por operador permite revisar movimientos repetidos. La conciliación de efectivo y banco sigue siendo necesaria.

## Privacidad

Caja comparte la preferencia gp_privacy_mode con la mesa. El botón Privacidad y Alt+P ocultan nombres, contactos, saldos, comprobantes, historiales y formularios sensibles. Se impide confirmar operaciones o abrir PDF mientras está activa. Es protección visual; los permisos se verifican independientemente en el servidor.

## IP detrás de Cloudflare

Nginx acepta CF-Connecting-IP únicamente de rangos oficiales de Cloudflare, verificados el 7 de noviembre de 2026. Reconstruye CF-Connecting-IP, X-Real-IP y X-Forwarded-For; descarta la cadena enviada por el visitante. La API reconoce por DNS el contenedor Nginx y solo desde ese proxy lee los encabezados normalizados. Las peticiones directas conservan la IP de su conexión. Revisar cambios de rangos oficiales durante mantenimiento.

## Corrección de referencia bancaria

1. Seleccionar el apostador en Caja y abrir Retiros pagados.
2. Administración pulsa Corregir referencia, contrasta el comprobante original e indica nueva referencia y motivo.
3. Confirmar identidad con contraseña de administrador.
4. Se guarda la referencia vigente, conservando el valor anterior, motivo, fecha, responsable e historial. El ticket previo y el asiento contable no se reescriben.
5. Se crea un aviso/ticket adicional de corrección en la cuenta, con seguimiento de correo y WhatsApp bajo el flujo ya existente. No representa un segundo pago.

La corrección no cambia importe, beneficiario, cuenta, medio, comprobante, saldos o reservas. Una modificación real del pago requiere su procedimiento financiero propio. Las correcciones simultáneas se controlan con bloqueo, revisión del valor previo e idempotencia. El estado de cuenta PDF incluye todas las correcciones en el historial de solicitudes.
