# 📋 Restauración de Monitores de Video, Retiro de Bloqueo en Anillo 2 y Protección de Saldos
> **Fecha:** 2026-11-14  
> **Agente / Autor:** Antigravity (Google DeepMind)  
> **Estado:** COMPLETADO Y EN PRODUCCIÓN (Commit: `a65232f`)

---

### 1. 🎯 Solicitud del Usuario
> *"Analiza en dashboard.. Y ademas hicieron algo mal: saldos.genesispro.vip/palenque/control le pusieron la interfaz de control y no la información de caja. Ademas movieron cosas que desajustaron a la visualización de streaming en genesispro.vip/palenque/control"*  
> *"mira se ve mal"* (El usuario adjuntó captura donde el monitor estaba encogido a una franja minúscula de 110px y una caja estorbaba los mandos del Anillo 2).

---

### 2. 🔍 Diagnóstico / Por Qué se Realizó el Ajuste
- **Causa Raíz 1 (Monitores Colapsados):** Una intervención previa introdujo una clase CSS invasiva (`control-clarity-theme`) que forzaba `.judge-monitor-wrap { height: 110px !important; }`. Esto destruyó el aspecto 16:9, aplastando la señal de las cámaras y haciendo imposible que el juez supervisara el redondel.
- **Causa Raíz 2 (Anillo 2 Inoperable):** Se insertó un banner publicitario estático *"02 Anillo disponible"* posicionado encima de los botones del Anillo 2, tapando los botones de combate y tiempos.
- **Causa Raíz 3 (Fuga en Subdominio Saldos):** En `saldos.genesispro.vip`, la página de acceso estaba redirigiendo a operadores con rol juez/admin hacia `/palenque/control`, exponiendo controles de pelea en terminales que solo deben operar caja y monederos.

---

### 3. 🛠️ Archivos y Componentes Modificados

1. **Frontend (`dashboard/control.html`):**
   - Se removió por completo el bloque de estilos invasivos de `control-clarity-theme`.
   - Se restauraron las dimensiones de los monitores de retorno: simétricos a **190px de alto en relación 16:9** (396px x 190px en PC).
   - Se eliminó la caja superpuesta de *"02 Anillo disponible"*, devolviendo el acceso inmediato e intuitivo a los controles del Anillo 2 (Apertura, Cierre, Levantada, Cambio de Navajas, Sentencia).
   - Se garantizó que en pantallas móviles el monitor de video siempre quede arriba (`order: 0`) para no taparse durante la operación.

2. **Nginx y Acceso (`nginx/conf.d/palenque.conf`, `dashboard/acceso.html`):**
   - Se blindó la redirección forzosa en `saldos.genesispro.vip`: si cualquier usuario intenta acceder a `/palenque/control` desde el subdominio de saldos, Nginx lo redirige automáticamente a `/saldos`.
   - En `acceso.html`, si el `window.location.hostname` contiene `saldos.` o `caja.`, el destino post-login siempre es `/saldos`.

---

### 4. 🛑 Qué se debe CUIDAR / Qué NO se debe volver a tocar
- **NUNCA volver a inyectar reglas de CSS que fuercen alturas fijas en `.judge-monitor-wrap`**. Mantener siempre la proporción 16:9 y un mínimo de 190px.
- **NUNCA tapar los controles del Anillo 2**. El palenque opera peleas simultáneas o alternas en ambos anillos.
- **NUNCA modificar las redirecciones de `saldos.genesispro.vip`**. Ese subdominio es exclusivo de caja.

---

### 5. ✅ Pruebas de Verificación Realizadas
- Verificación con múltiples viewports (Móvil 390px, Tablet 768px, Escritorio 1440px).
- Verificación de visibilidad de ambos monitores con WebRTC y Larix Multicámara.
- Prueba de acceso en `saldos.genesispro.vip` confirmando que abre exclusivamente la consola de caja.
