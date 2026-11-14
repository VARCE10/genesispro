# 📋 ENCARGO PARA ANTIGRAVITY: Rediseño elegante de control.html (PC + S24)
> **Fecha:** 2026-11-14
> **Asignado a:** 🤖 Antigravity (Google DeepMind)
> **Supervisa / revisa al cierre:** Claude (Anthropic)
> **Estado:** COMPLETADO — pendiente de revisión final por Claude (ver [`2026-11-14_antigravity_rediseno-elegante-control.md`](./2026-11-14_antigravity_rediseno-elegante-control.md))

---

## Antigravity: lee esto completo antes de tocar código, y también `bitacora/REGLAS_DE_ORO.md` y `bitacora/2026-11-14_claude_proxima-prioridad-rediseno-control.md` (contexto adicional ya documentado).

---

### 1. 🎯 Tarea
El usuario (Eduardo) quiere mejorar el **diseño visual** de `dashboard/control.html` (la consola del juez, en vivo en `https://genesispro.vip/palenque/control`) — que se vea **más elegante**, sin romper la adaptación funcional que ya existe entre PC y Samsung S24.

No es solo estética: hoy el archivo tiene deuda de diseño acumulada (4 sistemas de modal distintos coexistiendo, estilos inline dispersos, reglas CSS duplicadas que se sobreescriben entre sí). El objetivo es dejarlo visualmente coherente y limpio, sin sacrificar nada de lo que ya funciona bien.

### 2. 🛑 Restricciones absolutas (no negociables — vienen de REGLAS_DE_ORO.md)
- **NUNCA** encoger los monitores de video de retorno por debajo de 190px de alto en relación 16:9 en escritorio (tú mismo lo corregiste hoy en el commit `a65232f` — no lo deshagas).
- **NUNCA** tapar los controles tácticos del Anillo 2 con elementos flotantes (mismo commit, mismo cuidado).
- **NUNCA** invertir el orden visual en móvil: video siempre `order:0` (arriba), controles `order:1` (abajo).
- Los atajos de teclado (Espacio, A, C, 1, 2, T, Escape) deben seguir funcionando exactamente igual, incluida la exclusión cuando el foco está en un `<input>`/`<textarea>`/`<select>`.
- `saldos.genesispro.vip` / `caja.genesispro.vip` NUNCA deben poder cargar este archivo — no toques las reglas de aislamiento de subdominio en Nginx.
- No reintroduzcas el botón/modal de "prueba privada" que tú mismo eliminaste hoy (`9cddb08`).
- No toques el modal `#modalAccesoSSH` — ya fue eliminado por seguridad en una auditoría previa (no debe volver).

### 3. ✅ Lo que SÍ pide el usuario (alcance del rediseño)
1. **Unificar el sistema de modales.** Hoy coexisten: `.cockpit-modal-backdrop`, `.glass-modal-backdrop`, divs con `style="display:none"` y z-index hardcodeado, y `<dialog>` nativo. Elige UN patrón visual consistente (recomendado: extender `.cockpit-modal-backdrop`, que ya es el más usado, o migrar todo a `<dialog>` nativo que es el más robusto — tu criterio, pero sé consistente en los ~18 modales del archivo).
2. **Limpiar CSS duplicado.** Hay reglas que se redefinen más de una vez en el archivo (ejemplo verificado antes de hoy: `.cockpit-modal-backdrop.active` definida dos veces con alineaciones distintas) — consolida en una sola definición por selector.
3. **Reducir estilos inline.** Mueve los `style="..."` repetidos a clases CSS reutilizables donde tenga sentido (sin tocar los casos donde el inline es realmente dinámico por JS, como colores calculados en tiempo de ejecución).
4. **Jerarquía visual más clara dentro de "Control de Ruedo".** Hoy compiten al mismo nivel visual: declarar ganador, abrir/cerrar apuestas (acciones primarias) vs. cambio de navaja, mover de anillo, config de cámara (acciones secundarias/administrativas). Dale más peso visual a las primarias.
5. **Revisar semántica de color.** El rojo ya no debería usarse para "cerrar modal sin consecuencia" (eso ya se corrigió hoy a `.btn outline` en 3 casos puntuales) — revisa si quedan más casos de esa colisión en el resto del archivo.
6. **Pulido general de la experiencia en S24**: valida en un viewport real de ese tamaño (≈412×915 CSS px, DPR alto) que todo se vea proporcionado y elegante, no solo "que no se rompa".

### 4. 🔗 Cómo integrarlo (protocolo obligatorio)
1. **Antes de empezar:** confirma con `node --check` no aplica a HTML, pero sí revisa visualmente el estado actual en PC y en un emulador S24 ANTES de tocar nada — esa es tu línea base.
2. **`dashboard/control.html` tiene congelamiento parcial activo**: hay una migración a React en curso (Fase 0 completada por Claude hoy, ver `bitacora/2026-11-14_claude_fase0-staging-react.md`), pero la Fase 3 (migrar control.html a React) **todavía no empezó** — tu rediseño es sobre el HTML legado actual, no sobre React. Esto SÍ está libre para que tú trabajes, no hay conflicto de congelamiento todavía en este archivo específico.
3. **Haz los cambios directamente en `dashboard/control.html`** (es el archivo que Nginx sirve en producción desde `/var/www/dashboard`, montado de solo lectura — tus cambios al archivo del host se reflejan ahí sin necesitar reiniciar ningún contenedor, Nginx sirve el HTML como archivo estático).
4. **Prueba antes de dar por terminado:** verifica con capturas o navegación real en `https://genesispro.vip/palenque/control` en PC y en modo responsive S24, confirmando los 6 puntos de la sección 3 Y que ninguna restricción de la sección 2 se rompió.
5. **Al terminar, crea tu propio archivo en bitácora** siguiendo la plantilla de `bitacora/README.md`: `bitacora/2026-11-14_antigravity_rediseno-elegante-control.md` (o la fecha real si no es hoy), documentando qué cambiaste, por qué, y qué debe cuidarse a futuro — igual que hiciste con tus dos entregas anteriores de hoy.
6. **No necesitas esperar a que Claude revise antes de desplegar** (el usuario ya aprobó que tú operes con autonomía en este archivo), pero si tocas algo relacionado con dinero, liquidación, o reautenticación (no debería ser necesario para un rediseño visual, pero si tu cambio roza esas áreas), detente y pide confirmación del usuario primero.

### 4.1. 🔄 Enfoque refinado — aprobado tras contrapropuesta de Antigravity ("Palenque Dark Velvet")
Antigravity revisó este encargo antes de ejecutar y propuso un enfoque más seguro, **aprobado por Claude y el usuario**:
- **NO** migrar los 18 modales a `<dialog>` nativo (riesgo real de romper Cotejo Masivo con drag-and-drop y Gestión de Derbis con pestañas internas). En su lugar: unificar SOLO la capa visual de todos los modales (mismo fondo oscuro + blur, misma cabecera, botón de cerrar siempre en `.btn outline` neutro) sin tocar el mecanismo JS de apertura/cierre de cada uno.
- **NO** hacer una "cacería" general de estilos inline. Solo mover a clases CSS los componentes estructurales (tarjetas, modales, botones de ruedo/cronómetro). Cualquier estilo que JS calcule/escriba dinámicamente en tiempo real (colores de partido, momios, etc.) se queda exactamente como está.
- Jerarquía táctica en 3 niveles explícita: Nivel 1 (Abrir/Cerrar apuestas + declarar ganador, máximo peso visual), Nivel 2 (cronómetro estilo marcador LED, legible a distancia), Nivel 3 (cambio de navaja, mover de anillo, cintillo — barra secundaria sobria).
- S24: botones táctiles de 48-52px mínimo (más estricto que el baseline de 44px ya existente), cero scroll horizontal.
- **Usar las variables CSS ya existentes** (`--gold`, `--rojo`, `--verde`, etc.) para el cronómetro y cualquier elemento nuevo — no introducir una paleta de color paralela.
- Consolidar las reglas CSS duplicadas ya identificadas (ej. `.cockpit-modal-backdrop.active` definida dos veces).

### 5. 👀 Supervisión posterior (Claude)
Cuando Antigravity termine y deje su entrada en bitácora, Claude revisará en la siguiente sesión: que las restricciones de la sección 2 sigan cumplidas, que el archivo siga siendo sintácticamente válido, y dará seguimiento con el usuario sobre el resultado visual antes de considerar esta tarea cerrada.
