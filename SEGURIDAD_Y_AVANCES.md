# Seguridad y registro de avances — GenesisPro Live

Auditoría autorizada por el propietario. Se registran hallazgos confirmados, controles aplicados, evidencia y pendientes. Ninguna revisión equivale a una garantía absoluta de seguridad.

## Alcance

API de Palenque, autenticación de operadores y apostadores, actualizaciones WebSocket, comprobantes, Caja, configuración Nginx, exposición de contenedores, versión de ejecución y recuperación de datos. Las pruebas usan cuentas ficticias; no deben acreditar, retirar ni suspender clientes reales.

| ID | Prioridad | Hallazgo inicial | Estado |
|---|---|---|---|
| SEG-01 | Alta | Permisos generales permiten modificar configuración bancaria a otros operadores | Aplicado: roles en servidor; juez sin documentos/finanzas; banco solo admin |
| SEG-02 | Alta | WebSocket confía en identidad declarada por navegador | Aplicado: tickets efímeros, identidad validada, origen y límites de mensajes |
| SEG-03 | Alta | Comprobantes de apostador conservan ruta pública | Aplicado: rutas autenticadas y permisos privados; acceso público denegado |
| SEG-04 | Alta | Clave de correo como fallback literal y respuesta de cambio de contraseña contiene contraseña | Código corregido y contraseñas no retornadas; rotación de clave externa pendiente |
| SEG-05 | Alta | Falta detección global de comprobantes bancarios reutilizados | Aplicado: hash de imagen y referencia únicos, índice histórico y pruebas concurrentes |
| SEG-06 | Alta | Node.js 18.20.8 sin soporte | Aplicado: Node.js 24.22.2; archivo de dependencias fijado |
| SEG-07 | Alta | Puertos de señalización OME publicados directamente | Aplicado: guardia IPv4/IPv6 persistente; bind a loopback preparado para próximo reinicio OME |
| SEG-08 | Alta | Emisión de cámaras sin secreto; requiere coordinar Larix | Pendiente de coordinar Larix; no se cambiaron claves ni se reinició OME |
| SEG-09 | Media | Respaldo actual sin comprobantes ni copia remota acreditada | Respaldo local cada 6 h y copia manual en Drive verificada; automatización externa pendiente |
| SEG-10 | Media | Falta prueba de restauración conjunta de datos y comprobantes | Restauración aislada PostgreSQL completada; hashes de archivos verificados |
| SEG-11 | Media | Archivos de desarrollo/respaldo bajo directorio público y herencia de cabeceras | Aplicado: archivos de desarrollo/respaldo bloqueados; cabeceras heredadas |
| SEG-12 | Media | Cambios sensibles sin reautenticación ni auditoría específica | Aplicado: reautenticación 5 min y registro de cambios sensibles |

## Registro

- Inventario confirmado: API Node.js 18.20.8; PostgreSQL 15; Nginx; OME; editor web. API y editor no publican sus puertos de contenedor; PostgreSQL y API de OME están ligados a loopback. Archivos .env revisados solo por permisos, ambos 0600.
- Los scripts existentes de respaldo contienen pg_dump; no se encontró copia de uploads ni envío remoto en esos dos scripts. Esto no acredita la ausencia de otros mecanismos; se verificará la recuperación.
- Fase inicial: preparación en /tmp/genesispro-security-work antes de publicar. Las publicaciones y comprobaciones posteriores se registran abajo.

## Referencias técnicas

- https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html
- https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html
- https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html
- https://nodejs.org/en/about/eol

### Publicación verificada — 6 de noviembre de 2026 (hora de México)

- Aplicadas 24 actualizaciones de API, pantallas, dependencias, Docker y Nginx; imagen `genesispro-api:security-20261107`, Node.js 24.22.2. Respaldo técnico privado: `/var/backups/genesispro/security-release-20261107`. Migraciones aditivas.
- 150 comprobaciones pasan en esquemas aislados y en la imagen nueva, con credenciales ficticias; pruebas de concurrencia, permisos, OTP, comprobantes, revocación, WebSocket y telemetría. Chromium verifica confirmación de contraseña a 393 y 1366 px.
- Copia cifrada AES-256 de PostgreSQL, uploads y aplicación; restauración aislada de 117 tablas completada. Copias locales cada seis horas, retención 14 días.
- Primera copia externa en Google Drive privado, dos partes por límite de transferencia; ambas descargadas y verificadas con SHA-256. Carpeta: https://drive.google.com/drive/folders/10BaTMMkKfuTa4-wflB3UB63gm_HrtlIs
- Google Drive quedó conectado a esta conversación. La ejecución automática desde el servidor necesita autorización propia de Google; la copia externa aún no es automática.
- Clave de recuperación en `/etc/genesispro/backup.key`, modo 0600, directorio 0700. Pendiente conservarla fuera del VPS y separada del respaldo. No se publica en el chat ni en Drive.
- Cerrada señalización externa 3333/3334 TCP con reglas propias IPv4/IPv6 persistentes. Señalización interna y puertos SRT/ICE conservados; OME no se reinició.
- Nueva solicitud del propietario: límite de abonos por cajero, privacidad en Caja, IP confiable detrás de Cloudflare y correcciones documentales auditadas. En implementación sobre la versión ya validada.

### Controles adicionales de Caja — publicación del 6 de noviembre de 2026 (México)

- Imagen `genesispro-api:security-caja-20261107`. Segunda reversión privada: `/var/backups/genesispro/security-caja-release-20261107`; ambas publicaciones conservaron el hash de los tres saldos por usuario y el número de asientos.
- Cajero: máximo $20,000 MXN por abono o aprobación de depósito. Importes mayores: admin con confirmación reciente; ajustes administrativos exclusivos de admin. El tope es por operación y no sustituye conciliación bancaria ni detección de fraccionamiento.
- Privacidad en Caja: nombres, contactos, importes, formularios y documentos ocultos; operaciones y descarga de PDF bloqueadas visualmente mientras está activa. Preferencia compartida con la mesa; atajo Alt+P.
- Cloudflare: rangos oficiales de origen; Nginx descarta encabezados reenviados del visitante y reconstruye IP. La API solo acepta estos encabezados del contenedor Nginx resuelto por DNS. Pruebas incluyen spoofing directo, listas falsificadas e IPv6.
- Corrección documental de retiros: admin, contraseña reciente, motivo, control de versión y doble envío. Conserva referencia original, comprobante, asiento y ticket previos; genera un ticket adicional y registro de entrega. El estado de cuenta incluye antes/después/motivo/responsable. No cambia dinero, cuenta o beneficiario.
- Eliminada una rama inalcanzable de abono de saldo inicial. Las altas siguen con saldo cero y los ingresos requieren su operación de Caja.
- 173 comprobaciones pasan en esquema aislado. Chromium verifica privacidad, restauración de datos, acceso a corrección y reautenticación a 393 y 1366 px; sin desbordamiento horizontal.
- Fuente de operación y límites: [SEGURIDAD_CAJA.md](SEGURIDAD_CAJA.md).

## Inventario y pendientes que requieren coordinación

1. **Cámaras:** coordinar secreto/cifrado de ingesta y configuración de Larix. Se conservaron SRT/RTMP/ICE y sus conexiones actuales. No se acredita una nueva prueba visual física de ambas cámaras durante esta auditoría.
2. **Drive automático:** la conexión del chat permite copias manuales verificadas; los tokens de esa conexión no se extraen al servidor. Preparado el envío cifrado mediante rclone, pendiente cliente/autorización de Google para trabajo sin chat. No se acreditan todavía copias automáticas fuera del VPS.
3. **Custodia de recuperación:** descargar la clave privada preparada para el propietario y conservarla fuera del VPS y separada de la carpeta Drive. La existencia del archivo no acredita que el propietario ya lo guardó en otro dispositivo.
4. **Secretos externos:** retirar el fallback de código no revoca una clave previa. Rotación del proveedor de correo y revisión de credenciales heredadas pendientes de acceso administrativo al proveedor.
5. **SSH:** root y acceso por contraseña están permitidos actualmente. Llaves públicas habilitadas; directorio 0700 y authorized_keys 0600. Fail2ban y actualizaciones automáticas activos. Se solicitó confirmar el método de acceso del propietario antes de restringirlo para evitar bloqueo.
6. **Editor web:** autenticación por contraseña habilitada, sin argumento auth none; revisar/rotar credencial con el propietario. No se hicieron pruebas con contraseñas predeterminadas ni se publicaron sus valores.
7. **Alcance:** esta etapa revisa los componentes indicados; no equivale a una auditoría exhaustiva de todos los módulos SaaS, del proveedor o de dispositivos de los clientes. MFA de operadores y conciliación bancaria automatizada siguen como mejoras futuras.

## Evidencia y recuperación

- Pruebas reproducibles: `backend/src/tests/cashier-withdrawals.cjs`, con esquemas desechables sin fallback a public. No usar cuentas reales para estas pruebas.
- Dependencias: escaneo inicial 25 alertas (3 altas, 22 medias); candidato publicado sin alertas conocidas reportadas por npm audit al momento de la revisión. No es garantía de ausencia de vulnerabilidades. SheetJS se fija a 0.20.3 desde su distribución oficial.
- API: ejecución como UID 1001, código montado de solo lectura, capacidades eliminadas, no-new-privileges; puertos de API no publicados.
- Restauración: PostgreSQL aislado sin red exterior, 117 tablas recuperadas; snapshot tenía 0 referencias de comprobantes y 0 faltantes. Las pruebas además generan imágenes ficticias para comprobar lectura privada y PDFs. No se atribuye a la restauración evidencia de archivos de clientes que no existían en ese snapshot.
- Reversión técnica: `sudo /opt/genesispro/scripts/rollback-security-release.py security-caja-release-20261107` inspecciona; `--apply` revierte esa publicación y recrea API. No restaura la base productiva ni borra auditoría. Si se necesitara revertir ambas etapas, hacerlo primero con la más reciente. Los comprobantes permanecen privados.
- Copias: `/opt/genesispro/scripts/backup-secure.sh`, `genesispro-backup.timer`, manifiesto de integridad dentro del archivo cifrado. Incluye PostgreSQL, uploads, fuente/configuración/documentación, OME, certificados y unidades de respaldo/guardia de red. Retención local 14 días; no sincroniza borrados a Drive.

## Referencias adicionales

- https://developers.cloudflare.com/fundamentals/reference/http-headers/
- https://www.cloudflare.com/ips-v4/
- https://www.cloudflare.com/ips-v6/
- https://nginx.org/en/docs/http/ngx_http_realip_module.html
- https://docs.docker.com/engine/network/packet-filtering-firewalls/
- https://www.postgresql.org/docs/15/backup-dump.html
- https://docs.sheetjs.com/docs/getting-started/installation/nodejs/
- https://rclone.org/drive/
- https://developers.google.com/workspace/drive/api/guides/api-specific-auth

### Revisión final de nombres en eventos HTML

- Hallazgo adicional confirmado en código: dos botones de control interpolaban nombres escapados para HTML dentro de literales JavaScript. El navegador decodifica las entidades antes de interpretar el evento; el escape HTML no protege ese contexto.
- Corregidos los botones de cambiar nombre de partido y restablecer contraseña: los nombres van en atributos data escapados y el evento usa un argumento de texto, sin insertarlo como código.
- Prueba en Chromium con comillas, cierre de instrucción y etiqueta con evento: el nombre se conserva literalmente, no se crean imágenes y no se ejecuta código. Son datos ficticios; no se editaron nombres de clientes.
- API: 173 comprobaciones; además pruebas visuales y de nombres hostiles. El último respaldo restaurado contiene 121 tablas (incluidas las cuatro tablas nuevas); libro contable intacto.
- Nginx publicado: comparación de petición normal y encabezados de IP falsificados mantiene la IP real de la conexión. API reconoce por DNS a su proxy.

### Cierre de esta etapa

- Respaldo actual: `genesispro-20261107T003109Z.tar.gpg`, dos partes y manifiesto en Google Drive privado. Ambas partes descargadas desde Drive y verificadas con SHA-256; clave de recuperación excluida. PostgreSQL restaurado en aislamiento: 121 tablas. El control restaurado coincide con el publicado, incluida la corrección de nombres.
- Limpieza de contenedores, archivos descifrados y directorio de pruebas temporal completada. Las evidencias y copias cifradas se conservan.
- La automatización externa, método de acceso SSH, cambio de Larix y rotación del proveedor siguen pendientes de los datos/coordinación del propietario. Ninguno se registra como concluido.

### Guía de conexiones y recuperación solicitada por el propietario

- Propietario indica conexión por agente IA/SSH desde laptop y celular; no acredita acceso SSH independiente ni panel del proveedor. La guía marca esos datos pendientes y conserva SSH sin cambios.
- Detectados y documentados SSH 22 y 2222, huella pública, DNS y accesos separados de aplicación/editor.
- Una lectura de Compose mostró un fallback de contraseña heredada en salida técnica. Se reconoció el error, se retiró el fallback y se sustituyó por credencial aleatoria en .env. Solo se recreó el editor; la nueva contraseña se validó por HTTPS con una sesión de prueba descartada. No se repite ni se guarda sin cifrar en Drive. Archivo de acceso privado del propietario preparado.
- Nuevos artefactos: guía PDF y Markdown, instrucciones de reconexión para otro agente, inventario sin valores de credenciales, verificador/descifrador sin restauración automática y override de base vacía. Configuración Compose de recuperación validada sin iniciar servicios.
- Corregida exclusión demasiado amplia de tar que omitía scripts con backup en su nombre. Nuevas copias incluyen SQL inicial, gaming, carpeta de recuperación y configuración de SSH/editor cifrada; no incluyen llaves privadas SSH del cliente o host ni la clave del respaldo.
- Rclone se prepara desde repositorios firmados de Ubuntu; Google Cloud/cliente OAuth/autorización del propietario siguen pendientes.

- La clave del editor quedó en editor.env separado, modo 0600, y se eliminó de las variables compartidas de API. Compose validado: API no recibe el nuevo secreto; el contenedor API activo tampoco lo contiene. El acceso SSH existente se conserva.
- Verificador de recuperación probado con datos ficticios: hash completo, descifrado, validación de componentes, permisos y rechazo de alteraciones/rutas externas/sobrescritura. Guía PDF de siete páginas revisada; documentos sin valores de secretos.

### Cierre pendiente y comienzo de plan numerado

- Reanudados comandos autorizados: eliminada la carpeta temporal privada del ensayo ampliado y actualizado el índice local del respaldo manual en Drive a genesispro-20261107T011506Z.tar.gpg (dos partes con SHA-256 verificado y restauración de 121 tablas). No se eliminaron respaldos cifrados ni claves del propietario.
- Los siete siguientes puntos se trabajarán en orden; el número 1 es acceso independiente y custodia de recuperación. No se consideran completados solo por documentarse.
