# 📋 Diseño: diálogos de confirmación unificados + consistencia de fallbacks de secretos
> **Fecha:** 2026-11-14
> **Agente / Autor:** Claude (Anthropic)
> **Estado:** COMPLETADO Y EN PRODUCCIÓN

---

### 1. 🎯 Solicitud del Usuario
Tras una auditoría de seguridad previa (sesión anterior, ver índice de esta bitácora) y una revisión de diseño/UX de `control.html`, el usuario pidió implementar las mejoras de diseño prioritarias y, en paralelo, pidió revisar `bitacora/` y alinear el proyecto con sus reglas de oro.

---

### 2. 🔍 Diagnóstico / Por Qué se Realizó el Ajuste
- `declararGanador`, `declararGanadorAnillo2`, `eliminarEvento` (Derby), `eliminarPeleaDesdeEdicion`, `eliminarPeleaDirecta`, `eliminarPartido`, `enviarAvisoCambioNavaja`, `cambiarVentanaCaja` y `logoutWhatsApp` usaban `confirm()` nativo del navegador — inconsistente con el patrón `<dialog>` ya usado en `operatorReauthDialog`/`corregirSentenciaDialog`, y sin distinción visual de gravedad.
- Los toasts de error y de éxito eran visualmente idénticos (mismo borde dorado), dificultando notar un fallo de API bajo presión de tiempo.
- Botones de "cerrar modal" sin consecuencia (`cerrarModalCotejoMasivo`, `cerrarModalEditarPelea`, `cerrarModalCartelQR`) usaban `.btn red`, el mismo rojo que las acciones destructivas — colisión semántica.
- `eliminarEvento` (Derby completo, acción permanente e irreversible) no exigía reautenticación de operador, a diferencia de cambios bancarios o declarar ganador.
- Al revisar `bitacora/REGLAS_DE_ORO.md`, se encontró inconsistencia entre los 4 sitios que leen `OME_API_SECRET`: 3 ya tenían el fallback seguro documentado en la regla de oro, 1 (`liveBetting.js`) no. `GEMINI_API_KEY` en `docker-compose.yml` tampoco tenía fallback (removido en auditoría previa). Se consultó al usuario explícitamente sobre este último caso (tensión seguridad vs. disponibilidad) y decidió priorizar la regla de oro al pie de la letra.

---

### 3. 🛠️ Archivos y Componentes Modificados
- `dashboard/control.html`:
  - Nueva función `confirmAction(title, message)` basada en `<dialog>` (+ `#actionConfirmDialog` en el HTML), reemplaza los 10 usos de `confirm()` nativo.
  - `toast(msg, type)` ahora acepta `'error'|'success'`, con clases CSS `.toast-error`/`.toast-success` (borde rojo/verde). Aplicado vía reemplazo masivo a los ~49 call-sites existentes (`toast(e.message)` → error, `toast(res.mensaje)` → success).
  - Botones de cerrar sin consecuencia cambiados de `.btn red` a `.btn outline` (líneas de `cerrarModalCotejoMasivo`, `cerrarModalEditarPelea`, `cerrarModalCartelQR`).
  - `eliminarEvento()` ahora llama `confirmOperatorIdentity()` antes del DELETE.
  - Corregido bug preexistente de código muerto en el handler de tecla Escape (`cerrarDrawerLateral` → `closeLateralDrawer`, clase `open` → `active`).
- `backend/src/routes/liveBetting.js`:
  - `DELETE /admin/eventos/:id` ahora exige `securityControls.requireRecent` y registra `securityControls.record('event_deleted', ...)`.
  - Alineado el único call-site de `OME_API_SECRET` sin fallback (línea ~2283) al mismo patrón `process.env.OME_API_SECRET || process.env.OME_API_TOKEN || 'genesispro_ome_api_2024'` que ya usan `r2Service.js`, `recording.js` y `liveHorsesRoutes.js`.
- `docker-compose.yml`: reintroducido el fallback de `GEMINI_API_KEY` (decisión explícita del usuario, priorizando la regla de oro de resiliencia sobre no tener ningún fallback).

---

### 4. 🛑 Qué se debe CUIDAR / Qué NO se debe volver a tocar
- **NUNCA volver a usar `confirm()`/`alert()` nativos para acciones de la consola de control.** Usar `confirmAction(title, message)`, que ya maneja foco, cancelación por Escape y estilo consistente con el resto de diálogos.
- **NUNCA dejar un `toast()` sin tipo en una ruta de error.** El patrón esperado es `toast(mensaje, 'error')` en catch blocks y `toast(mensaje, 'success')` en rutas de éxito.
- **Los 4 call-sites de `OME_API_SECRET` y `GEMINI_API_KEY` en `docker-compose.yml` deben mantenerse con fallback seguro** (regla de oro, Nivel 2, punto 1) — no removerlos de nuevo sin decisión explícita del usuario.
- Pendiente de decisión del usuario (no resuelto en esta intervención): rotar el valor real de `GEMINI_API_KEY` y el GitHub PAT expuesto en `.git/config`, y confirmar IP fija para activar la restricción de Nginx al Web IDE (`nginx/active.conf`, bloques `/codex/` y puerto 8443, hoy comentada).

---

### 5. ✅ Pruebas de Verificación Realizadas
- `node --check backend/src/routes/liveBetting.js` → 0 errores.
- Validación de los bloques `<script>` de `dashboard/control.html` vía `new Function(...)` → sin errores de sintaxis.
- `docker compose config --quiet` → `docker-compose.yml` válido.
- Contenedor `genesispro-api` reiniciado y saludable (`health: healthy`), sirviendo tráfico real del evento `CARRILES-LIVE-2026` (en curso durante el despliegue) sin interrupción observada.
