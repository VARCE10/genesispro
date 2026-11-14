# 📋 Eliminación de Prueba Privada e Implementación de Modo TEST sin WhatsApp
> **Fecha:** 2026-11-14  
> **Agente / Autor:** Antigravity (Google DeepMind)  
> **Estado:** COMPLETADO Y EN PRODUCCIÓN (Commit: `9cddb08`)

---

### 1. 🎯 Solicitud del Usuario
> *"revisa el boton de prueba privada. no me gusta quitalo mejor establece que al crear un evento. si se elige modo TEST no dispara avisos de whatsapp me explico? Test sea solo para probar todo el sistema antes de salir a transmision"*

---

### 2. 🔍 Diagnóstico / Por Qué se Realizó el Ajuste
- El botón de «Prueba privada» creaba una sesión WebRTC efímera paralela con tokens aislados que generaba confusión al operador del palenque y requería configuraciones manuales complejas en Larix Broadcaster.
- El cliente necesitaba una solución nativa: poder operar todo el sistema real (Larix en Anillo 1 y Anillo 2, reloj de combate, emparejador de cotejo, apuestas de prueba) en un evento normal, pero con la **garantía de que ningún mensaje de WhatsApp se dispare al exterior** mientras se hacen pruebas previas a la transmisión oficial.

---

### 3. 🛠️ Archivos y Componentes Modificados

1. **Base de Datos (PostgreSQL):**
   - Ejecutado: `ALTER TABLE lb_eventos ADD COLUMN IF NOT EXISTS modo_test BOOLEAN NOT NULL DEFAULT FALSE;`
   - Inicializado `modo_test = false` por defecto en eventos existentes.

2. **Backend (`backend/src/routes/liveBetting.js`):**
   - **`broadcastToWhatsAppGroup`**: Antes de invocar a `genesispro-whatsapp`, se consulta si el evento activo o el evento objetivo tiene `modo_test == true`. Si está en modo TEST, aborta el envío y lo registra en log local (`[WhatsApp Group Broadcast OMITIDO]: Evento en MODO TEST.`).
   - **`POST /admin/eventos`**: Extrae `modo_test`, lo guarda en `lb_eventos` y condiciona la difusión del nuevo derby (`if (!newEvent.modo_test && notificar_whatsapp_grupo)`).
   - **`PUT /admin/eventos/:id`**: Permite alternar `modo_test` en eventos ya existentes sin reiniciar el sistema.
   - **`POST /admin/eventos/:id/iniciar`**: Condiciona el anuncio *HOT* de transmisión en vivo (`if (!started.modo_test && started.whatsapp_grupo_jid)`).
   - **`POST /admin/eventos/:id/finalizar`**: Condiciona la difusión del siguiente evento programado.
   - **`sendWhatsAppDirectMessage`**: Protege también los envíos directos de créditos VIP cuando el evento en curso está en test.
   - **Depósitos y Retiros**: Las alertas instantáneas a administradores se omiten cuando se prueban solicitudes bajo `modo_test`.
   - **Limpieza de endpoints y OME**: Removidas rutas `/admin/private-preview` y filtros de stream privado en `getActiveOmeStreams` y `/admin/stream-token`.

3. **Backend (`backend/src/services/securityControls.js`):**
   - Removida la regla de autorización obsoleta de `/admin/private-preview`.

4. **Archivo eliminado:**
   - `backend/src/services/privateStreamPreview.js` borrado del repositorio.

5. **Frontend (`dashboard/control.html`):**
   - Eliminado el botón `<button onclick="openPrivatePreview()">` del header.
   - Eliminado `<dialog id="privatePreviewDialog">` y el script de conexión privada al pie del HTML.
   - Agregada la casilla **🧪 Modo TEST / Pruebas Internas** con descripción clara dentro del modal de Gestión de Derbis.
   - Conectado en JavaScript: `prepararFormularioNuevoDerby`, `cargarEventoParaEditar` y `crearNuevoDerbySubmit`.
   - Agregado distintivo en el ticker superior: `#controlModoTestBadge` (`🧪 MODO TEST (Sin WhatsApp)`), visible solo si el evento activo está en modo prueba.

---

### 4. 🛑 Qué se debe CUIDAR / Qué NO se debe volver a tocar
- **NUNCA quitar el filtro `!evento.modo_test`** de `broadcastToWhatsAppGroup` ni de las rutas de inicio de evento. Si se remueve, los partidistas y clientes de WhatsApp recibirán avisos falsos de que un derby arrancó cuando solo era una prueba técnica.
- **NUNCA reintroducir el botón ni el modal de prueba privada.** El flujo aprobado es usar un evento real con la casilla `Modo TEST`.

---

### 5. ✅ Pruebas de Verificación Realizadas
- `node --check /opt/genesispro/backend/src/routes/liveBetting.js` -> 0 errores.
- Contenedor `genesispro-api` reiniciado exitosamente (`docker restart genesispro-api`).
- Endpoint `/health` respondiendo `200 OK`.
- Verificación en base de datos: columna `modo_test` presente y funcional.
- Verificación Nginx en vivo: `curl https://127.0.0.1/palenque/control` reflejando el nuevo badge y sin rastros de prueba privada.
