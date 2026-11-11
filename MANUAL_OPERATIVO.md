> **Actualización de caja y acceso de operadores:** la entrada actual es `/palenque/acceso`, la caja completa está en `/palenque/caja` y ya no se acepta la clave administrativa anterior. Para recargas con comprobante o efectivo, auditoría y estados de cuenta PDF, seguir [CAJA_Y_MONEDEROS.md](CAJA_Y_MONEDEROS.md). Las instrucciones antiguas de acceso por cabecera quedan sustituidas por este flujo.

# 📖 MANUAL_OPERATIVO.md — Manual de Operaciones de Palenque, Juzgado y Caja

> **DIRIGIDO A**: Juez de Ruedo, Administrador General del Palenque, Operador de Transmisión y Cajero de GenesisPro.

---

## 1. Configuración de Transmisión (Larix Broadcaster en iPhone y Android)

### ¿Cómo se fijan las cámaras a cada anillo?
Cada celular tiene grabado su propio perfil en Larix. El celular ubicado en el Anillo 1 transmite a la clave `anillo1` y el del Anillo 2 a `anillo2`. Una vez configurados, quedan guardados; para transmitir solo se abre la aplicación y se pulsa el botón rojo central.

### A. Para iPhone / iPad (iOS):
1. Abre la **App Store** y busca **Larix Broadcaster** (desarrollado por *Softvelum LLC*, gratuito).
2. Toca el engranaje de **Ajustes ⚙️** en la esquina inferior.
3. Toca **Conexiones (Connections)** $\rightarrow$ **Nueva Conexión (+)**.
4. Completa campo por campo:
   * **Nombre**: `Palenque Anillo 1` (o `Palenque Anillo 2`)
   * **URL**: Pega la URL SRT copiada desde la consola de control:
     * Para Anillo 1: `srt://live.genesispro.vip:9999?streamid=default/live/anillo1`
     * Para Anillo 2: `srt://live.genesispro.vip:9999?streamid=default/live/anillo2`
   * **Modo (Mode)**: `Caller`
   * **Latencia (Latency ms)**: **`200`** ms
     > **¿Por qué 200 ms?**: En SRT, la latencia es la ventana de búfer para retransmitir paquetes perdidos por el aire (Wi-Fi o datos celulares 4G/5G). Un valor de `200ms` absorbe cualquier micro-corte del palenque manteniendo la transmisión fluida y el retraso total de extremo a extremo por debajo de 350ms (imperceptible para apuestas). Si tienes Wi-Fi dedicado de fibra óptica en el redondel, puedes reducirlo a `120ms`.
   * **Contraseña (Passphrase)**: **`DEJAR TOTALMENTE VACÍO / EN BLANCO`** (Ninguna)
     > ⚠️ **¡ATENCIÓN CRÍTICA!**: OvenMediaEngine (OME) no utiliza cifrado por contraseña previa; la validación y ruteo se hacen 100% por el `streamid`. Si introduces alguna contraseña o letra en este campo, el servidor **rechazará la conexión de inmediato** (`SRT_ECONNREJ`).
   * **pbkeylen**: Dejar vacío o en `0`.
   * **Stream ID**: Si la versión de Larix te muestra este campo separado, ingresa `default/live/anillo1` (o `default/live/anillo2`). Si no aparece, ya está incluido en la URL.
5. En **Ajustes $\rightarrow$ Video**:
   * **Resolución**: `1280x720` (720p) o `1920x1080` (1080p).
   * **FPS**: `30 fps` constantes.
   * **Bitrate**: `3000 Kbps` para 720p o `4500 Kbps` para 1080p.
   * **Keyframe interval**: `1 segundo` (crítico para baja latencia WebRTC).
6. Regresa a la cámara y presiona el **botón rojo redondo** para transmitir.

### B. Para Dispositivos Android:
1. Abre **Google Play Store**, busca e instala **Larix Broadcaster**.
2. Los campos de conexión (**URL**, **Modo Caller**, **Latencia: 200ms**, **Passphrase: VACÍO**) y video son exactamente iguales a los de iOS descritos arriba.

---

## 2. Preparación del Evento y Hoja de Cotejo

1. Ingresa a la consola: `https://genesispro.vip/palenque/control`
2. En la pestaña **Hoja de Cotejo**:
   * **Carga Masiva con Foto IA**: Si tienes la hoja en papel, pulsa `[ ⚡ 📥 Cargar Cotejo Masivo ]`, selecciona la foto de la lista y la Inteligencia Artificial transcribirá los partidos, números de pelea y pesos en segundos.
   * **Carga por Texto o Excel**: También puedes pegar el texto de WhatsApp o subir un archivo de Excel (.xlsx).
3. **Verificación de Partidos**:
   * Revisa que los pesos estén en gramos (ej. `2250` vs `2260`).
   * Si un partido tiene gallo comodín, márcalo con `🃏 Comodín`.

---

## 3. Operación en Vivo del Ruedo

### A. Selección de Modalidad (Switch Maestro)
En la parte superior del panel de control:
* **`[ 🏟️ 1 Anillo (Tradicional) ]`**: Úsalo si tu palenque opera con un solo redondel. La pantalla queda limpia con 1 solo monitor de retorno y controles simples.
* **`[ ⚡ 2 Anillos (Multiruedo) ]`**: Úsalo cuando corras dos peleas al mismo tiempo. Se despliegan dos cabinas gemelas lado a lado (Cabina Anillo 1 y Cabina Anillo 2).

### B. Ciclo de Combate de Cada Pelea
1. **Subir Pelea al Anillo**:
   * Pulsa `[ ⏭️ Subir Siguiente Pelea ]` o desde la tabla de cotejo pulsa `[ ▶ Anillo 1 ]` o `[ ▶ Anillo 2 ]`.
   * El sistema montará los nombres de los partidos y pesos en pantalla grande.
2. **Abrir Apuestas (`🟢 ABRIR APUESTAS`)**:
   * Con la pelea en preparación y el tiempo en `00:00`, pulsa el botón verde.
   * La pizarra P2P se desbloqueará y los apostadores podrán colocar posturas (Parejo, Doy 80, Agarro 80).
3. **Cerrar Apuestas ("¡PUERTAS!")**:
   * Cuando el juez en el palenque cante *"¡Cierren las puertas!"*, pulsa inmediatamente el botón amarillo:  
     `🔴 CERRAR APUESTAS ("¡PUERTAS!")`.
   * La pizarra se congela y ninguna orden nueva puede entrar.
4. **Iniciar Combate (`▶ Iniciar`)**:
   * Una vez cantadas las puertas, pulsa `▶ Iniciar` en el cronómetro del anillo.
   * El reloj comenzará a correr y se transmitirá en tiempo real a los espectadores.
   * **Regla de Seguridad**: El sistema **NO** te permitirá abrir apuestas si el reloj ya está corriendo.
5. **Mover Pelea al Anillo 2 (Alargue o Cambio de Navaja)**:
   * Si la pelea se alarga o solicitan cambio de navaja, pulsa `[ ➡️ Pasar a Anillo 2 ]`.
   * La pelea se transfiere al Anillo 2 **sin detener el cronómetro ni perder los segundos acumulados**.
   * El Anillo 1 queda libre para subir de inmediato la siguiente pelea del cotejo.
6. **Declarar Ganador Oficial**:
   * Cuando el juez dicte sentencia, pulsa:
     * `🔴 GANÓ ROJO`: Acredita pagos Forma A al rojo y suma +2 puntos al partido rojo.
     * `🟢 GANÓ VERDE`: Acredita pagos Forma A al verde y suma +2 puntos al partido verde.
     * `⚖️ PELEA TABLA`: Empate. Devuelve el 100% del dinero apostado sin cobrar comisión y suma +1 punto a cada partido.
     * `🚫 Anular Pelea`: En caso de suspensión por corte o defecto. Reembolsa el 100% de las posturas a todos los usuarios.

---

## 4. Reversión de Sentencia por Reclamación o Error

Si se declaró un ganador equivocado:
1. En la tabla de cotejo busca la pelea finalizada y pulsa el botón rojo:  
   `[ ⚠️ Corregir Sentencia ]`.
2. El sistema te pedirá confirmación y automáticamente:
   * Retirará el dinero acreditado a los ganadores erróneos.
   * Devolverá los saldos retenidos.
   * Restará los puntos otorgados en el Derby.
   * Regresará la pelea a estado **CERRADA** en el ruedo.
3. Ahora puedes dictar la sentencia oficial correcta con tranquilidad.

---

## 5. Operaciones de Caja y Ventana de Retiros

1. **Recepción de Depósitos (BBVA SPEI)**:
   * Los apostadores transfieren a la cuenta BBVA y suben su comprobante.
   * En el panel de control, pestaña **Caja / Banco**, pulsa `[ ⚡ Caja ]` para abonar el saldo acreditado al folio correspondiente.
2. **Fijar Hora Límite**:
   * Si deseas que no se reciban más depósitos después de cierta hora, define la fecha y hora en el campo correspondiente.
3. **Cierre de Transmisión y Habilitación de Retiros 24 Horas**:
   * Al finalizar el último combate del derby, pulsa el botón:  
     `🏁 Cerrar Transmisión y Habilitar Retiros 24 Horas`.
   * Esto apagará la señal de video y abrirá el formulario para que los apostadores ganadores registren su CLABE interbancaria.
   * El cajero dispone de hasta 24 horas hábiles para dispersar los pagos vía SPEI y marcar las solicitudes como liquidadas.


## Retiros y tickets (6 de noviembre de 2026)

El flujo con doble confirmación, reserva de saldo, plazo de 24 horas, revisión asignada, comprobante de salida y envío manual por WhatsApp personal se documenta en [RETIROS_Y_TICKETS.md](RETIROS_Y_TICKETS.md). El correo utiliza una cola con registro de aceptación del proveedor.


## Moderación de acceso de apostadores

Caja incluye suspensión y reactivación exclusivas de administración, con motivo, confirmación e historial. El acceso se administra por separado de los saldos; no se confiscan fondos ni se alteran liquidaciones pendientes. Operación y alcance: [MODERACION_DE_CUENTAS.md](MODERACION_DE_CUENTAS.md).
