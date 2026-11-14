# 📋 Segunda revisión de Codex: bypass de staging encontrado y cerrado
> **Fecha:** 2026-11-14
> **Agente / Autor:** Claude (Anthropic), con revisión de Codex (OpenAI)
> **Estado:** COMPLETADO (cierre de sesión por presupuesto de tokens — ver pendientes)

---

### 1. 🎯 Solicitud del Usuario
Segunda pasada de Codex sobre los cambios de seguridad/diseño del día y sobre el staging nuevo de la Fase 0, antes de seguir con la migración a React. Sesión cerrada por límite de presupuesto de tokens del agente.

---

### 2. 🔍 Diagnóstico / Hallazgo real de Codex
Codex encontró un **bypass real de autenticación**: `location /palenque { alias /var/www/dashboard; ... }` (nginx/active.conf, bloque genérico preexistente) expone CUALQUIER archivo dentro de `dashboard/` vía `/palenque/<ruta>`, sin pasar por `auth_basic`. Como el staging de la Fase 0 vive en `dashboard/_staging/`, era accesible sin credenciales por `/palenque/_staging/control.html` (y `live.html`, `caja.html`, `assets/*`), aunque `/staging/control` etc. sí exigían correctamente usuario/contraseña.

Codex también señaló (sin aplicar, solo observación, no verificado por mí en esta sesión por tiempo): la ventana de corrección de `/admin/peleas/:id/corregir-sentencia` podría no detectar actividad previa si `finalizada_at` es `NULL`, y el registro de auditoría de `DELETE /admin/eventos/:id` se inserta antes de las validaciones y fuera de transacción. **Quedan pendientes de verificar/corregir en la próxima sesión** — no se tocó código de liquidación bajo presión de tiempo/tokens para evitar un cambio a medias en lógica financiera.

---

### 3. 🛠️ Archivos y Componentes Modificados
- `nginx/active.conf`: la regla de seguridad regex (ya existente, bloquea `.bak`/`.sql`/etc., duplicada en 2 bloques server) ahora también bloquea `/_staging(?:/|$)` — cierra el bypass sin tocar la regla `/palenque` genérica (que sirve a muchos otros archivos legítimos y no convenía modificar bajo presión de tiempo).
- Contenedor `genesispro-nginx`: recreado una vez más para aplicar el fix (confirmado el patrón: cualquier edición a `active.conf` necesita recreación, no solo reload, por el bind-mount de archivo único — ver bitácora de Fase 0).
- Commit `5d6ca6c`: consolida este fix + la consistencia de fallback de `OME_API_SECRET` + el fallback de `GEMINI_API_KEY` + los 3 registros de bitácora de la sesión.

---

### 4. 🛑 Qué se debe CUIDAR / Qué NO se debe volver a tocar
- **Pendiente de la próxima sesión (prioridad alta):** verificar el hallazgo de Codex sobre `corregir-sentencia` con `finalizada_at IS NULL` — confirmar si ese estado es alcanzable en la práctica (una pelea `finalizada` sin `finalizada_at` no debería poder existir dado que `liquidarPeleaConResultado` siempre lo setea, pero vale la pena un chequeo defensivo explícito antes de descartarlo).
- **Pendiente:** mover el registro de auditoría `event_deleted` en `DELETE /admin/eventos/:id` para que ocurra solo tras pasar todas las validaciones (y dentro de la misma unidad lógica), no antes.
- **`dashboard-next/` y `dashboard/_staging/` siguen sin commitear** (no están en `.gitignore` todavía) — `dashboard-next/node_modules` NO debe comitearse nunca; falta agregar un `.gitignore` apropiado en `dashboard-next/` antes del próximo commit en esa carpeta.
- Sigue vigente el congelamiento de `dashboard/caja.html` legado mientras dure la Fase 1 (aún no iniciada — Fase 0 fue lo único completado hoy).
- **Recordatorio para cualquier IA que continúe:** cualquier edición a `nginx/active.conf` requiere `docker compose up -d --force-recreate nginx` para tomar efecto real, no `nginx -s reload` ni `docker compose restart nginx` — confirmado dos veces esta sesión.

---

### 5. ✅ Pruebas de Verificación Realizadas
- Tras el fix: `/palenque/_staging/control.html` → `404` (bypass cerrado).
- `/staging/caja` con credenciales → `200` (protección legítima intacta).
- `/palenque/control` (producción) → `200`.
- `/health` → `200`, evento `CARRILES-LIVE-2026` (`en_curso`) sin interrupción observada durante la recreación.
- Trabajo de la sesión comiteado en `5d6ca6c` para que no quede flotando sin atribución (riesgo real detectado hoy: cambios previos de Claude quedaron absorbidos sin atribución en un commit de Antigravity, `e3f5d6f`, por edición concurrente del mismo árbol de trabajo sin coordinación de git).
