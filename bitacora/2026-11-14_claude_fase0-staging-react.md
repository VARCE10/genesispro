# 📋 Fase 0 completada: scaffold Vite+React y staging protegido
> **Fecha:** 2026-11-14
> **Agente / Autor:** Claude (Anthropic)
> **Estado:** COMPLETADO

---

### 1. 🎯 Solicitud del Usuario
Continuación de `2026-11-14_claude_inicio-migracion-react.md`: preparar el entorno técnico (scaffold Vite+React, staging protegido) antes de migrar `caja.html` (Fase 1).

---

### 2. 🔍 Diagnóstico / Por Qué se Realizó el Ajuste
Se necesitaba validar el pipeline de build completo (Vite multi-entry → 3 HTML estáticos servibles por Nginx) y un entorno de staging con el backend real antes de tocar producción, por decisión explícita del usuario.

**Hallazgo crítico no anticipado en el plan original:** Nginx usa bloques `location =` de coincidencia EXACTA por archivo (`root /var/www/dashboard; try_files /control.html =404;`), sin ninguna ruta genérica para servir assets estáticos adicionales (`/assets/*.js`). El sistema legado evitaba esto inlineando todo en un solo archivo HTML. La migración a Vite (que genera JS/CSS separados con hash de contenido) **requiere sí o sí** una nueva ruta Nginx para servir esos assets — no es posible evitarlo manteniendo Vite como herramienta de build.

**Hallazgo crítico #2 (infraestructura, no relacionado con React):** El bind mount de un solo archivo `./nginx/active.conf:/etc/nginx/conf.d/default.conf` se desincronizó del archivo real del host — Docker enlaza por *inode*, y alguna edición anterior remplazó el archivo (en vez de editarlo verdaderamente en el lugar), dejando el contenedor sirviendo una copia huérfana desde las 01:29 de hoy. `nginx -s reload` no corrige esto (recarga la misma copia vieja); se requiere recrear el contenedor (`docker compose up -d --force-recreate nginx`). **Esto significa que cambios previos a `active.conf` de esta noche (de cualquier agente) pudieron no haberse aplicado nunca hasta esta recreación.**

---

### 3. 🛠️ Archivos y Componentes Modificados
- `dashboard-next/` (nuevo): scaffold Vite 5.4.21 + React 18.3.1 + TypeScript, `create-vite@5` (la versión `@latest`/9.x requiere Node ≥20.19, el host tiene Node 18.20.8 — se usó la versión compatible en vez de actualizar el Node global del sistema, para no afectar otros servicios del VPS).
  - `vite.config.ts`: build multi-entry (`control.html`, `live.html`, `caja.html`), proxy de desarrollo a `https://genesispro.vip` real para `/api` y `/ws/semillas`.
  - `src/{control,live,caja}/{main.tsx,App.tsx}`: placeholders triviales (la implementación real es Fase 1/2/3).
- `dashboard/_staging/` (nuevo, dentro del volumen `:ro` que Nginx ya monta — sin volumen nuevo): build de staging (`--base=/staging/`) + `.htpasswd` (permisos `644`, necesario porque el worker de Nginx corre como usuario `nginx`, no puede leer `600` de otro UID).
- `nginx/active.conf`: 4 bloques nuevos (`/staging/control`, `/staging/live`, `/staging/caja`, `/staging/assets/`) con `auth_basic`, insertados sin tocar ninguna ruta existente.
- `genesispro-nginx` (contenedor): recreado (`--force-recreate`) para resolver la desincronización del bind mount — **no solo para este cambio, sino para que CUALQUIER edición pendiente a `active.conf` de esta noche tome efecto real.**

---

### 4. 🛑 Qué se debe CUIDAR / Qué NO se debe volver a tocar
- **🔒 CONGELAMIENTO ACTIVO:** `dashboard/caja.html` (legado) no debe editarse directamente mientras dure la Fase 1 — ver regla declarada en `2026-11-14_claude_inicio-migracion-react.md`.
- **Credenciales de staging:** usuario `cgenesispro`, contraseña definida por el propio usuario (deliberadamente distinta de `Varce*101089`, que ya estaba comprometida/expuesta — ver auditoría previa). Archivo `.htpasswd` en `dashboard/_staging/.htpasswd`, permisos `644` (contiene solo el hash APR1, no la contraseña en claro).
- **`/staging/*` NUNCA debe usarse con cuentas o dinero real** — el banner/estado de esto debe reforzarse visualmente en la UI cuando se implemente contenido real en Fase 1.
- **Al reconstruir el build de staging**, usar siempre `npx vite build --base=/staging/` (no el `npm run build` default, que usa `base=/` para el build de producción real). Documentar este detalle para Codex si se le delega la tarea de reconstruir staging.
- **IMPORTANTE — verificar en cada sesión futura que editar `nginx/active.conf` realmente tomó efecto**: tras cualquier edición a este archivo, confirmar con `docker compose exec nginx grep -n "<algo del cambio>" /etc/nginx/conf.d/default.conf` antes de asumir que un `reload` fue suficiente. Si el grep no encuentra el cambio, se requiere `docker compose up -d --force-recreate nginx` (recreación, no solo reload) — probablemente por la misma causa de bind mount de archivo único por inode. Vale la pena, a futuro, considerar montar `./nginx/` como directorio completo en vez de un archivo individual para evitar que este problema se repita.
- La nueva ruta `/assets/` **no existe a nivel raíz de producción** (solo `/staging/assets/`) — cuando llegue el corte real de Fase 1, habrá que decidir: ¿servir los assets de producción bajo `/assets/` a nivel raíz (requiere nueva location en Nginx, aplicada con el mismo cuidado de verificación de arriba), o usar un prefijo distinto por vista? Pendiente de decidir en el plan de corte de Fase 1.

---

### 5. ✅ Pruebas de Verificación Realizadas
- `npm run build` (Vite multi-entry) produce exactamente `dist/{control,live,caja}.html` + `dist/assets/*` con hashes de contenido — sin errores de TypeScript ni de build.
- `nginx -t` validó sintaxis (aunque, por el hallazgo de bind mount, esto no garantizaba que el archivo probado fuera el real — lección aprendida, ver sección 4).
- Tras recrear el contenedor: confirmado con `grep` que `/etc/nginx/conf.d/default.conf` dentro del contenedor coincide con el archivo del host.
- `/staging/control`, `/staging/live`, `/staging/caja` → `200` con credenciales correctas, `401` sin credenciales.
- `/staging/assets/*.js` y `*.css` → `200`, confirmando que el HTML de staging puede cargar sus propios recursos end-to-end (HTML → JS → CSS → chunk compartido).
- Verificado que producción NO se vio afectada: `/palenque/control` → `200`, `/palenque/live` → `200`, `/saldos` → sirve el `caja.html` real (no el placeholder de staging).
- Confirmado que el evento en vivo `CARRILES-LIVE-2026` (`estado='en_curso'`) siguió respondiendo normalmente (`/health` → `200`) durante y después de la recreación del contenedor de Nginx — se avisó al usuario antes de cada paso de riesgo (reload y luego recreación) y se confirmó explícitamente antes de ejecutar.
