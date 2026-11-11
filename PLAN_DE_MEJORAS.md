# Plan numerado de mejoras — GenesisPro Live

Trabajo autorizado por el propietario, en orden y con evidencia. Fecha de referencia: 6 de noviembre de 2026, Ciudad de México.

| Nº | Objetivo | Estado | Criterio para darlo por terminado |
| --- | --- | --- | --- |
| 1 | Accesos propios y recuperación | En curso | Acceso del propietario probado desde su laptop con llave propia, panel del VPS identificado y custodia externa de clave del respaldo confirmada; conexiones existentes conservadas |
| 2 | Respaldos externos automáticos | Pendiente | Google Cloud autorizado por propietario, copia automática comprobada y ensayo documentado de recuperación del servicio completo |
| 3 | Conciliación diaria de Caja | Pendiente | Comparación explícita de banco, efectivo y libro; diferencias visibles y cierre con responsable |
| 4 | Supervisión de operaciones acumuladas | Pendiente | Límites/revisión acumulados y detección de fraccionamiento, con concurrencia y trazabilidad comprobadas |
| 5 | Alertas operativas | Pendiente | Destino confirmado y alertas verificadas de fallos de servicio, respaldo, espacio y vencimientos de retiros |
| 6 | Seguridad pendiente de operadores y emisión | Pendiente | Segundo factor y recuperación para operadores, rotación de secretos coordinada, ingesta Larix protegida y verificada |
| 7 | Ensayo completo de operación | Pendiente | Flujo completo con datos ficticios y dispositivos reales; saldos, liquidaciones, devoluciones, retiro y PDF conciliados |

## Punto 1 — Accesos propios y recuperación

### Comprobado

- SSH escucha en 22 y 2222 TCP. Usuario de trabajo genesispro. Autenticación por llave habilitada; se conservaron las conexiones existentes. No se deshabilitó acceso por contraseña ni root.
- Directorio .ssh 0700 y authorized_keys 0600. La llave de respaldo del servidor tiene modo 0600 y directorio privado.
- Existe guía privada de conexiones en Drive, inventario, anexo Larix e instrucciones para otro agente. Su existencia no sustituye la comprobación del acceso personal.
- Cerrado el ensayo temporal protegido que había quedado pendiente. El respaldo manual vigente identificado es genesispro-20261107T011506Z.tar.gpg, con dos partes verificadas por SHA-256 y restauración de 121 tablas.
- PTR observado: vmi3124246.contaboserver.net. Es indicio del alojamiento Contabo; no prueba de la cuenta contratante o titularidad.

### Preparación y datos pendientes

1. Confirmar sistema operativo de la laptop.
2. Crear llave de rescate en el dispositivo del propietario con frase de protección. Nunca generar/copiar su llave privada a Drive o al chat.
3. Recibir únicamente la parte pública .pub, verificar tipo/huella y añadirla sin reemplazar llaves existentes.
4. Probar una segunda conexión SSH desde la laptop antes de restringir accesos existentes.
5. Confirmar proveedor, URL del panel y cuenta propietaria; comprobar acceso al panel y método de recuperación sin solicitar contraseñas en chat.
6. Confirmar que CLAVE-RECUPERACION-GENESISPRO.txt está guardada fuera del VPS y separada de los respaldos en Drive.

No se marca el punto 1 como terminado ni se inicia el punto 2 mientras falten las comprobaciones necesarias del propietario.
