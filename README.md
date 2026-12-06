# 🦖 DJ LUcianito — DJ automático para fiestas

Cargas tus canciones, presionas **INICIAR DJ** y un DJ dinosaurio en 3D analiza, ordena y mezcla la música solo, sin pausas, durante toda la fiesta. También puedes pegar **links de videos o playlists de YouTube**, o escuchar **radio online**.

## Uso

```bash
npm install
npm run build
npm start            # http://localhost:8787
```

Para desarrollo (Vite con recarga en caliente + backend):

```bash
npm run dev          # http://localhost:5173
```

## Cómo funciona

### Análisis (local, en un Web Worker)
Cada archivo se decodifica a 22,05 kHz y se analiza en `src/audio/analysis.js`:

| Qué detecta | Cómo |
|---|---|
| BPM | Envolvente de onsets (flujo espectral + énfasis en graves), autocorrelación con refuerzo armónico y ajuste fino de periodo/fase sobre toda la pista |
| Beats y compases | Rejilla de tempo constante; el downbeat se elige combinando golpes de graves, cambios armónicos (croma) y subidas de energía |
| Frases | Grupos de 8 compases alineados con los cambios de energía/armonía (intro, drop, break, outro) |
| Energía | Energía por compás, nivel principal, intro/outro, puntuación de energía global |
| Tonalidad | Croma (FFT 4096) + perfiles Krumhansl → nota y posición Camelot |
| Volumen | Sonoridad → ganancia de normalización por pista |
| Silencios | Inicio y fin reales del sonido (no se reproducen silencios) |

Los resultados se guardan en la biblioteca del backend por huella del archivo, así que volver a cargar las mismas canciones es instantáneo. **El audio nunca se sube al servidor.**

### Decisiones del DJ (`src/audio/planner.js`)
- **Siguiente canción** (aleatorio inteligente): compatibilidad de BPM, compatibilidad armónica Camelot (considerando el cambio de pitch por ajuste de velocidad), arco de energía de la fiesta (calentamiento → subidas → respiros) y variedad. Sin aleatorio: orden de la lista.
- **Técnica de transición**:
  - *Mezcla sincronizada* (BPM compatibles ±6 %): 16 compases (8 si las tonalidades chocan, 4 al pulsar *Siguiente*), velocidad de la entrante igualada al tempo actual, intercambio de graves en el compás central, curvas de potencia constante, agudos/medios atenuados.
  - *Salida con eco* (BPM incompatibles o beat poco fiable): filtro paso alto ascendente + eco a ¾ de beat durante 2 compases; la nueva entra seca en su primer downbeat justo en el inicio de frase. No se fuerza una mezcla larga que sonaría mal.
  - *Fundido* corto: con la mezcla automática desactivada (al final de la pista, sin silencio) o para recuperación ante errores.
- **Punto de salida**: inicios de frase con preferencia por el outro y por el tiempo objetivo por canción (Ajustes: corto / normal / completa). El DJ no espera a que termine la pista.

### Motor de dos decks (`src/audio/MixEngine.js`, `src/audio/Deck.js`)
- **Deck A** suena; **Deck B** carga, decodifica y planifica la siguiente en paralelo. Tras la mezcla se intercambian.
- Todas las automatizaciones (volumen, EQ de 3 bandas, filtro, eco, velocidad) se programan en tiempo de contexto de Web Audio, con precisión de muestra: la mezcla no depende de temporizadores JS.
- La posición de cada deck se calcula integrando la curva de velocidad, lo que permite sincronía de beats exacta incluso mientras la pista vuelve progresivamente a su tempo original (rampa de 32 compases).
- Compresor + limitador maestro para un volumen equilibrado.
- **Estabilidad**: solo 2 pistas decodificadas en memoria, temporizador en Worker (no se frena en segundo plano), vigilancia del deck activo, recuperación automática si una pista falla o se corta, omisión de archivos dañados, replanificación si la pestaña se congela, reanudación del AudioContext ante interrupciones del sistema.
- Agregar canciones durante la fiesta nunca interrumpe la actual; si llega una mejor candidata y falta tiempo para la mezcla, el DJ cambia la siguiente.

### Personaje 3D (`src/components/DJScene.jsx`)
Dinosaurio verde caricaturesco construido con React Three Fiber: auriculares, anteojos (opcionales), camiseta de DJ y consola con platos que giran a la velocidad real de cada deck. Estados: esperando música, bailando, mezclando, celebrando la transición, descansando.

- **Baile al ritmo real**: la cabeza y el cuerpo bajan justo en cada beat de la canción que suena (fase de beat del análisis, compensando la latencia de salida del audio, p. ej. parlantes Bluetooth). La fuerza del baile sale de la sonoridad, los golpes de bombo y los graves **medidos en la salida real**.
- **Pasos según la música**, cambiando al inicio de cada frase de 8 compases: rebote, puño arriba (temas enérgicos), paso lateral (temas tranquilos o sin bajo), cadera con el patrón *dembow* (reggaetón/cumbia, ≤106 BPM), manos arriba en los *breaks*, sacudidas cada vez más rápidas en las subidas y un salto grande con destello de luces cuando entra el *drop*.
- **Animación de mezcla**: unos compases antes se pone el auricular del lado del plato que entra (que late con el beat); durante la mezcla mueve el crossfader, que viaja de verdad de un plato al otro, y gira la perilla de graves en el intercambio de graves. Con la técnica de eco levanta el brazo durante el eco y lo baja de golpe cuando entra la nueva canción. Al terminar festeja: giro completo, saltos en cada beat, brazos arriba, luces y confeti.
- Con YouTube y emisoras sin CORS no se puede medir el audio: el baile usa un ritmo genérico, pero la pre-escucha, la mezcla y el festejo siguen los fundidos reales.

### Radio online (`src/audio/radio.js`)
Directorio público y abierto [Radio Browser](https://www.radio-browser.info). Solo se listan emisoras cuyo último chequeo fue correcto, con streams directos reproducibles en el navegador (sin HLS/listas, y solo HTTPS si la página es HTTPS). Cada emisora se verifica de verdad al reproducirla; si no suena se marca como *No disponible*. Si la emisora permite CORS, su audio pasa por el analizador y el avatar baila con él; si no, suena igual y la interfaz lo indica. Reconexión automática ante cortes. La mezcla automática se aplica a archivos locales: las emisoras no se mezclan entre sí.

### YouTube (`src/youtube/YouTubeDJ.js`)
Pega links de videos (`youtube.com/watch?v=…`, `youtu.be/…`, `shorts/…`, YouTube Music) o de playlists (`…?list=…`) en la pestaña **YouTube** y pulsa **PONER YOUTUBE**.
- Usa el **reproductor oficial de YouTube** (IFrame API). Dos reproductores se alternan como dos decks: mientras uno suena, el otro deja cargada la siguiente, y al final de cada canción se hace un **fundido cruzado** de 8 s (1,5 s con la mezcla automática desactivada). La canción actual solo baja cuando la siguiente ya está sonando, así no hay silencios.
- Orden aleatorio o de lista, *Siguiente* con fundido corto, pausa, volumen, y vuelta a empezar al terminar la lista.
- Los videos que el autor no permite reproducir fuera de YouTube (o privados/borrados) se omiten solos.
- **Limitaciones**: el navegador no permite analizar el audio de un reproductor de YouTube, así que no hay BPM ni sincronización de beats (el avatar baila con un ritmo genérico). No se descarga ni se extrae audio, porque infringe los términos de YouTube. El reproductor debe verse mientras suena (norma de YouTube) y YouTube puede mostrar anuncios. Las listas "Mix" automáticas (`list=RD…`) no se pueden cargar como playlist: se reproduce solo el video.

### Backend (`server/index.js`)
Node.js sin dependencias: sesiones, preferencias, estadísticas y biblioteca de análisis en `data/db.json` (escritura atómica). Si el backend no está disponible la app sigue funcionando con `localStorage`.

## Pruebas

```bash
npm test                       # análisis vs. verdad de referencia (20 pistas)
npm run build
node tests/e2e/run.mjs --minutes=15   # 10 pruebas obligatorias en Chromium real
node tests/e2e/youtube.mjs            # modo YouTube (con simulador de la API del reproductor)
```

`tests/gen-tracks.mjs` genera 20 pistas sintéticas (MP3 con etiquetas ID3 y WAV mono/estéreo, 22,05/44,1 kHz, 94–140 BPM, distintas tonalidades y sonoridades) con BPM, downbeats y estructura conocidos, más 2 archivos dañados. El informe queda en `tests/e2e/report.md`.
