# Retiros, tickets y notificaciones de caja

Implementado el 6 de noviembre de 2026. Complementa CAJA_Y_MONEDEROS.md.

## Apostador: /palenque/live → Caja

1. Al finalizar la transmisión, se habilitan los retiros según las reglas actuales del evento. No pueden retirarse fondos retenidos en apuestas activas.
2. Ingresa importe, banco, CLABE de 18 dígitos o tarjeta de 16, beneficiario, correo y WhatsApp con código de país.
3. Revisa el resumen: importe solicitado, cargo vigente si no se cumplió la jugada mínima, neto y disponible posterior. Esta revisión aún no mueve dinero.
4. Confirma los datos; después marca la autorización y confirma la solicitud por segunda vez.
5. Se aparta el importe bruto del disponible en una transacción. Se genera folio de solicitud, fecha límite a exactamente 24 horas del registro, movimiento contable, historial y ticket en la cuenta.

La confirmación es personal, expira a los diez minutos si no se usa y queda enlazada a una única solicitud. Repetir el mismo envío devuelve esa solicitud y no aparta dinero de nuevo. Si el saldo o el cargo cambian antes de confirmar, se requiere una nueva revisión. El token se guarda solo como hash en la base de datos. No se realizan transferencias bancarias automáticas.

## Administración: /palenque/caja

- Las solicitudes aparecen en la cola persistente. Los avisos del evento no contienen datos bancarios, fotos ni correos.
- Se muestran importe bruto, cargo, neto, beneficiario, banco y destino; el límite de 24 horas se resalta si vence.
- Antes de pagar, usa **Tomar revisión**. Otro operador no podrá tomar o resolver ese retiro. Solo administración puede liberar una revisión; debe comprobar antes si el pago ya se realizó.
- Realiza la transferencia, depósito o entrega de efectivo por el neto indicado.
- Para marcar **Pagado**, registra el medio, referencia/clave de rastreo y foto del comprobante (PNG/JPEG/WebP, hasta 7 MB). En efectivo, adjunta el recibo de entrega firmado. Marca la confirmación del pago real.
- Al pagar se libera la reserva sin volver a descontar disponible. Al rechazar con motivo, se devuelve la reserva completa una sola vez, sin cobrar el cargo de retiro.
- El historial preserva solicitud, asignaciones, liberaciones, resolución, operador, fecha y respaldo. Los datos originales de la solicitud no se reemplazan con las notas de resolución.
- Los retiros directos desde la ruta genérica de ajustes se rechazan: requieren una solicitud con respaldo.

## Ticket y canales

Cada nuevo abono de caja y resolución de depósito/retiro genera ticket PDF y aviso persistente en la cuenta. La solicitud de retiro también genera ticket de recepción, claramente distinto de un comprobante de pago. Los PDF incluyen importes, saldos disponibles anterior/posterior cuando hay asiento, datos de destino, cargo/neto, referencia y evidencia disponible. Las imágenes PNG/JPEG se incluyen cuando pueden leerse; WebP permanece como original descargable en la cuenta.

- **Cuenta del apostador:** ticket privado y descarga del comprobante real del pago. Un folio no puede descargar el archivo de otro.
- **Correo:** cola persistente con Resend usando exclusivamente RESEND_API_KEY y RESEND_FROM del entorno. Se adjunta el PDF; los fallos de correo no repiten el movimiento financiero. Se usa clave estable de idempotencia, contenido PDF determinista y hasta seis intentos. El estado “Aceptado por proveedor” no afirma entrega al buzón. Tras una incertidumbre prolongada se exige revisión antes de reenviar, sin reintentos automáticos fuera de la ventana de idempotencia.
- **WhatsApp personal (elección del usuario):** envío manual. Caja ofrece **Preparar WhatsApp** con el aviso y enlace a la cuenta del apostador, además de **PDF** para adjuntarlo. Abrir WhatsApp no marca el ticket como enviado; **Registrar envío realizado** requiere confirmación y guarda operador y fecha. No existe integración automática de WhatsApp Business ni se afirma que la haya.
- Los movimientos antiguos no disparan mensajes retrospectivos. Los recibos históricos siguen disponibles según los registros existentes.

El estado de cuenta completo incluye las transiciones de cada solicitud, evidencia de salida y registros de ambos canales. No hay truncamiento en ese PDF. Las pantallas resumen las últimas solicitudes/entregas para mantener una carga acotada; los avisos del apostador permiten cargar páginas anteriores.

## Compatibilidad, pruebas y reversión

Los retiros históricos pendientes reciben fecha límite calculada como created_at + 24 horas; no se inventan confirmaciones ni comprobantes históricos. El esquema es aditivo. Los originales de los nuevos comprobantes de salida usan el almacenamiento privado de caja.

Pruebas: PostgreSQL en esquema efímero sin public en search_path, cuentas e imágenes ficticias, proveedor de correo simulado y navegador local con todas las APIs simuladas. Incluyen duplicados concurrentes, rollback, separación de folios, doble confirmación, revisión asignada, evidencia obligatoria, correo fallido, PDF y pantallas PC/móvil. No se hicieron pagos, recargas ni envíos de prueba a clientes reales.

Para revertir, restaurar el conjunto coherente de archivos desde el respaldo previo, reiniciar API y conservar tablas y auditorías. No restaurar una base de datos antigua ni borrar los registros nuevos. No mezclar el formulario nuevo con una API antigua o viceversa.

API de correo consultada: https://resend.com/docs/api-reference/emails/send-email
