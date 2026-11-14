# 📑 BITÁCORA CENTRALIZADA DE AVANCES Y CAMBIOS — GENESISPRO
> **Ubicación:** `/opt/genesispro/bitacora/`  
> **Participantes:** Antigravity (Google DeepMind), Claude (Anthropic), Codex (OpenAI) y Desarrolladores Humanos.

Esta carpeta es el **registro histórico e inmutable** de todas las intervenciones realizadas en la plataforma GenesisPRO. Cada vez que una IA o programador aplique correcciones, nuevas funciones o ajustes de configuración, debe registrar su archivo correspondiente aquí.

---

## 📂 ÍNDICE CRONOLÓGICO DE INTERVENCIONES

| Fecha | Agente | Archivo de Detalle | Descripción Resumida |
| :--- | :--- | :--- | :--- |
| **2026-11-14** | 🤖 Antigravity | [`2026-11-14_antigravity_rediseno-elegante-control.md`](./2026-11-14_antigravity_rediseno-elegante-control.md) | **COMPLETADO (pendiente revisión de Claude).** Rediseño elegante «Palenque Dark Velvet» de `dashboard/control.html` para cockpit PC (`1440×950`) y Samsung S24 (`412×915`), unificación visual de modales/`<dialog>`/`Escape` y pulido dual-ring simétrico. |
| **2026-11-14** | 🤖 Claude | [`2026-11-14_claude_encargo-a-antigravity-rediseno-control.md`](./2026-11-14_claude_encargo-a-antigravity-rediseno-control.md) | **ENCARGO COMPLETADO POR ANTIGRAVITY (pendiente revisión final de Claude).** Brief completo del rediseño elegante de control.html (PC+S24), restricciones y protocolo de entrega. |
| **2026-11-14** | 🤖 Claude | [`2026-11-14_claude_proxima-prioridad-rediseno-control.md`](./2026-11-14_claude_proxima-prioridad-rediseno-control.md) | **PENDIENTE — prioridad #1 próxima sesión.** Rediseño elegante de control.html, adaptado a PC y S24, construyendo sobre el trabajo de monitores/Anillo2 ya hecho por Antigravity hoy. |
| **2026-11-14** | 🤖 Claude + Codex | [`2026-11-14_claude_cierre-sesion-codex-bypass-staging.md`](./2026-11-14_claude_cierre-sesion-codex-bypass-staging.md) | Codex encontró y se cerró un bypass real: `/palenque/_staging/*` exponía el build de staging sin autenticación por el alias genérico de `/palenque`. Pendientes para próxima sesión: revisar ventana de corrección con `finalizada_at IS NULL`, orden de auditoría en DELETE evento. |
| **2026-11-14** | 🤖 Claude | [`2026-11-14_claude_fase0-staging-react.md`](./2026-11-14_claude_fase0-staging-react.md) | Fase 0 completada: scaffold Vite+React, staging protegido en `/staging/*` funcionando end-to-end. Se encontró y corrigió desincronización del bind mount de `nginx/active.conf` (afectaba ediciones previas de cualquier agente). |
| **2026-11-14** | 🤖 Claude | [`2026-11-14_claude_inicio-migracion-react.md`](./2026-11-14_claude_inicio-migracion-react.md) | Inicio de migración de control.html/live.html/caja.html a React+Vite. Plan de 3 fases, staging protegido autorizado, congelamiento de edición declarado por archivo en migración. EN PROCESO. |
| **2026-11-14** | 🤖 Claude | [`2026-11-14_claude_diseno-confirmaciones-y-consistencia-secretos.md`](./2026-11-14_claude_diseno-confirmaciones-y-consistencia-secretos.md) | Diálogos de confirmación unificados (reemplazo de `confirm()` nativo), toasts error/éxito diferenciados, reauth en eliminar Derby, consistencia de fallbacks de secretos según Reglas de Oro. |
| **2026-11-14** | 🤖 Antigravity | [`2026-11-14_antigravity_modo-test-y-limpieza-preview.md`](./2026-11-14_antigravity_modo-test-y-limpieza-preview.md) | Eliminación de Prueba Privada; Implementación de Modo TEST en eventos con silenciado total de WhatsApp; badge visual en control. |
| **2026-11-14** | 🤖 Antigravity | [`2026-11-14_antigravity_restauracion-monitores-y-anillo2.md`](./2026-11-14_antigravity_restauracion-monitores-y-anillo2.md) | Restauración de monitores de video de juez (190px simétricos 16:9), retiro de caja obstructiva de Anillo 2, corrección de redirección en saldos. |
| **2026-11-14** | 🤖 Claude | *(Registrado por auditoría)* | Saneamiento de variables de entorno `.env` y endpoints de autenticación. |
| **2026-11-13** | 🤖 Codex | *(Registrado por auditoría)* | Ajustes en módulo de carreras y rediseño de paneles. |

---

## 📜 PLANTILLA OFICIAL PARA NUEVOS REGISTROS

Cada nuevo archivo debe nombrarse: `YYYY-MM-DD_<agente>_<nombre-corto-tarea>.md` y copiar esta estructura:

```markdown
# 📋 [TITULO PRINCIPAL DE LA INTERVENCIÓN]
> **Fecha:** AAAA-MM-DD  
> **Agente / Autor:** [Antigravity / Claude / Codex / Nombre]  
> **Estado:** [COMPLETADO / EN PROCESO / REVERTIDO]

---

### 1. 🎯 Solicitud del Usuario
[Transcribir o resumir exactamente la petición del usuario que motivó este cambio]

---

### 2. 🔍 Diagnóstico / Por Qué se Realizó el Ajuste
[Explicar la causa raíz del error, la necesidad técnica o la decisión de arquitectura]

---

### 3. 🛠️ Archivos y Componentes Modificados
- \`ruta/al/archivo.js\` (Líneas aprox: XX-YY): [Qué cambió]
- \`base_de_datos\` (Tabla / Columna): [Migración aplicada]

---

### 4. 🛑 Qué se debe CUIDAR / Qué NO se debe volver a tocar
[Instrucciones claras para las próximas IAs para evitar romper esto en el futuro]

---

### 5. ✅ Pruebas de Verificación Realizadas
- [x] Sintaxis validada (\`node --check\`)
- [x] Contenedor reiniciado y saludable (\`docker restart ...\`)
- [x] Prueba de navegación / endpoint (\`curl ...\`)
```
