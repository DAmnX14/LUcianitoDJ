# Informe de pruebas – DJ LUcianito

Fecha: 2026-12-06T08:20:36.911Z  
Navegador: Chromium headless (Web Audio real, WebGL por software)  
Resultado: **12/12 aprobadas**

## ✅ 1. Cargar 20 canciones y reproducirlas automáticamente

```json
{
  "cargadas": 20,
  "sonaron": 19,
  "nota": "una pista se omite a propósito por el fallo de decodificación inyectado (prueba 8)",
  "noSonaron": [
    "17 Neón Club - Espejo.wav"
  ]
}
```

## ✅ 2. Múltiples transiciones consecutivas (en compás y sincronizadas)

```json
{
  "mezclas": 24,
  "mismaPistaConsigoMisma": 0,
  "tecnicas": {
    "blend": 19,
    "fade": 1,
    "echo": 4
  },
  "errorSalidaVsDownbeatRealMax": "3.8ms",
  "errorEntradaVsDownbeatRealMax": "6.4ms",
  "enInicioDeFraseOSeccion": "22/23",
  "desfaseBeatDuranteMezclaMax": "0.31ms",
  "muestrasSincronia": 473,
  "errorTempoMax": "0.010 BPM"
}
```

## ✅ 3. Agregar canciones durante la reproducción

```json
{
  "agregadas": 10,
  "total": 22,
  "mismaCancion": true,
  "posicion": "7.9s → 16.6s",
  "silencioMax": "0.000s"
}
```

## ✅ 4. Sin silencios entre canciones

```json
{
  "segundosMedidos": "916",
  "silenciosMayores100ms": [],
  "silencioMaxGlobal": "0.113s",
  "huecoPorFalloInyectado": [
    {
      "at": 257.7,
      "len": 0.113
    }
  ],
  "avisosDelMotor": 0
}
```

## ✅ 5. Sin superposiciones incorrectas

```json
{
  "superposicionesFueraDeMezcla": 0,
  "mezclasSolapadas": false,
  "maxDecksSimultaneos": 2,
  "bajosIntercambiadosEnCompas": true
}
```

## ✅ 6. El avatar responde al ritmo

```json
{
  "muestras": 852,
  "modos": {
    "dance": 260,
    "mix": 511,
    "celebrate": 81
  },
  "intensidadMin": "0.50",
  "intensidadMax": "0.92",
  "correlacionCabeceoBeat": "0.73",
  "correlacionIntensidadGraves": "0.96",
  "framesRenderizados": 25541,
  "pasosDeBaile": [
    "sway",
    "bounce",
    "pump",
    "build",
    "dembow"
  ],
  "mezclas": 23,
  "preEscuchas": 24,
  "festejosConConfeti": 23,
  "recorridoCrossfader": "0.36"
}
```

## ✅ 7. Sesión prolongada (15 min continuos)

```json
{
  "minutos": 15,
  "modo": "playing",
  "cancionesSonadas": 24,
  "mezclas": 23,
  "buffersEnMemoria": 2,
  "heapMB": 242,
  "ciclosCompletos": 1
}
```

## ✅ 8. Archivos dañados y errores de reproducción

```json
{
  "dañados": [
    "90 Archivo Dañado.mp3: formato no soportado o archivo dañado",
    "91 Pista Corrupta.wav: formato no soportado o archivo dañado"
  ],
  "falloDecodificacionInyectado": [
    "17 Neón Club - Espejo.wav"
  ],
  "corteInesperado": "20 Neón Club - Último Tema.wav",
  "recuperaciones": [
    "playbackError",
    "recovered(pista preparada)"
  ],
  "huecoDeAudio": [
    "0.113s"
  ]
}
```

## ✅ 9. Radio online sin canciones cargadas

```json
{
  "emisorasListadas": [
    "Radio Prueba Electro (CORS)",
    "Radio Prueba Sin CORS",
    "Radio Caída"
  ],
  "filtraNoVerificadas": true,
  "emisoraCaida": "La emisora no se puede reproducir en el navegador",
  "marcadaNoDisponible": true,
  "conCORS": {
    "analizada": true,
    "segundos": "8.6",
    "avatarIntensidad": "0.79"
  },
  "sinCORS": {
    "analizada": false,
    "segundos": "2.0"
  },
  "directorioCaido": "No se pudo conectar con el directorio de radios (Failed to fetch) Reintentar"
}
```

## ✅ 10. No se pierde el estado de reproducción ante errores

```json
{
  "antes": {
    "sonadas": 6,
    "pistas": 22
  },
  "despues": {
    "sonadas": 19,
    "pistas": 22,
    "modo": "playing"
  },
  "preferenciasIntactas": true
}
```

## ✅ B. Backend: sesión, preferencias y biblioteca de análisis

```json
{
  "analisisGuardados": 20,
  "sesiones": 1,
  "recargaDesdeCache": [
    true,
    true,
    true
  ]
}
```

## ✅ C. Controles básicos (pausa, reanudar, siguiente, mezcla automática, detener)

```json
{
  "pausa": true,
  "pausaCongelada": true,
  "reanudar": true,
  "siguienteSegundos": "10.9",
  "siguiente": true,
  "autoMixOffPlan": "fade",
  "detener": true,
  "avatarDescansa": true
}
```

