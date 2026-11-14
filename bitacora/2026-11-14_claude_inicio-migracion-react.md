# 📋 Inicio de migración del dashboard a React + Vite
> **Fecha:** 2026-11-14
> **Agente / Autor:** Claude (Anthropic)
> **Estado:** EN PROCESO (Fase 0 de 3)

---

### 1. 🎯 Solicitud del Usuario
El usuario pidió que Claude orqueste el proyecto coordinando con Antigravity (vía bitácora) y Codex (delegando tareas con su propio cupo de tokens), y decidió reescribir los dashboards monolíticos (`control.html`, `live.html`) con un framework moderno en vez de un refactor incremental conservador.

---

### 2. 🔍 Diagnóstico / Por Qué se Realizó el Ajuste
`control.html` (8,807 líneas) y `live.html` (10,772 líneas) son archivos HTML/CSS/JS monolíticos sin build step. `caja.html` ya fue modernizado y compactado por Antigravity (259 líneas) y sirve de piloto de bajo riesgo. Se diseñó un plan completo (framework React+Vite, orden de migración, descomposición de componentes, manejo de WebSocket/WebRTC, delegación a Codex, riesgos) antes de escribir código, dado que es un sistema de producción con dinero real sin entorno de staging previo.

**Decisiones confirmadas por el usuario:**
- Framework: **React + Vite**, build multi-entry que sigue produciendo 3 HTML estáticos servidos por Nginx exactamente como hoy (sin servidor Node SSR nuevo).
- Orden: `caja.html` (piloto) → `live.html` → `control.html` (el más crítico, en sub-fases).
- Se autoriza crear un **staging protegido** (Basic Auth/IP, mismo backend real, marcado "NO USAR DINERO REAL") para probar cada fase antes de producción.
- No hay eventos en vivo programados en las próximas 2-4 semanas — libertad para elegir ventanas de corte.

---

### 3. 🛠️ Archivos y Componentes Modificados (hasta ahora)
- `bitacora/2026-11-14_claude_inicio-migracion-react.md` (este archivo).
- Pendiente en esta fase: `dashboard-next/` (scaffold Vite+React, nueva carpeta, NO se publica a producción hasta el corte de cada fase), configuración de staging en Nginx.

---

### 4. 🛑 Qué se debe CUIDAR / Qué NO se debe volver a tocar
- **🔒 CONGELAMIENTO DECLARADO (regla acordada con el usuario):** mientras `caja.html` esté en migración (Fase 1), **Antigravity y Codex NO deben editar `dashboard/caja.html` directamente**. Si surge una emergencia de seguridad en ese archivo durante la migración, debe aplicarse el fix en AMBOS lados (el HTML legado en producción Y el nuevo código en `dashboard-next/`), o declarar la migración en pausa hasta resolver el incidente. Esta misma regla aplicará a `live.html` y luego a `control.html` cuando les toque su fase.
- **NUNCA cortar una fase a producción si `evento.estado` tiene una pelea activa** (`en_combate`/`abierta`) — verificar vía API antes de copiar cualquier build nuevo al volumen de Nginx.
- El entorno de staging que se cree debe quedar protegido (Basic Auth/IP) y nunca debe operar con dinero real de apostadores reales — usar cuentas de prueba o el fixture server.
- El backend (`websocket.js`, rutas REST) **NO cambia** en esta migración — solo el consumidor frontend.
- Mantener siempre un `.bak_<fecha>_pre_react` del HTML legado antes de cada corte, con rollback practicado.

---

### 5. ✅ Pruebas de Verificación Realizadas
- Plan de arquitectura completo revisado y aprobado por el usuario (framework, fases, staging, calendario, congelamiento).
- Fase 0 (preparación técnica: Node, scaffold, staging) — en progreso, se documentará en una entrada separada al completarse.
