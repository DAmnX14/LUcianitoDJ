# Informe de pruebas – DJ LUcianito

Fecha: 2026-12-02T06:39:15.948Z  
Navegador: Chromium headless (Web Audio real, WebGL por software)  
Resultado: **12/12 aprobadas**

## ✅ 1. Cargar 20 canciones y reproducirlas automáticamente

```json
{
  "cargadas": 20,
  "sonaron": 19,
  "nota": "una pista se omite a propósito por el fallo de decodificación inyectado (prueba 8)",
  "noSonaron": [
    "04_pista.mp3"
  ]
}
```

## ✅ 2. Múltiples transiciones consecutivas (en compás y sincronizadas)

```json
{
  "mezclas": 24,
  "mismaPistaConsigoMisma": 0,
  "tecnicas": {
    "blend": 18,
    "fade": 1,
    "echo": 5
  },
  "errorSalidaVsDownbeatRealMax": "3.7ms",
  "errorEntradaVsDownbeatRealMax": "6.4ms",
  "enInicioDeFraseOSeccion": "22/23",
  "desfaseBeatDuranteMezclaMax": "0.31ms",
  "muestrasSincronia": 450,
  "errorTempoMax": "0.012 BPM"
}
```

## ✅ 3. Agregar canciones durante la reproducción

```json
{
  "agregadas": 10,
  "total": 22,
  "mismaCancion": true,
  "posicion": "8.0s → 17.7s",
  "silencioMax": "0.000s"
}
```

## ✅ 4. Sin silencios entre canciones

```json
{
  "segundosMedidos": "916",
  "silenciosMayores100ms": [],
  "silencioMaxGlobal": "0.148s",
  "huecoPorFalloInyectado": [
    {
      "at": 255.77,
      "len": 0.148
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
  "muestras": 812,
  "modos": {
    "dance": 247,
    "mix": 496,
    "celebrate": 69,
    "wait": 21
  },
  "intensidadMin": "0.49",
  "intensidadMax": "0.92",
  "correlacionCabeceoBeat": "0.95",
  "correlacionIntensidadGraves": "0.97",
  "framesRenderizados": 18083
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
  "heapMB": 561,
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
    "04_pista.mp3"
  ],
  "corteInesperado": "20 Neón Club - Último Tema.wav",
  "recuperaciones": [
    "playbackError",
    "recovered(pista preparada)"
  ],
  "huecoDeAudio": [
    "0.148s"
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
    "avatarIntensidad": "0.81"
  },
  "sinCORS": {
    "analizada": false,
    "segundos": "2.1"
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
  "siguienteSegundos": "11.2",
  "siguiente": true,
  "autoMixOffPlan": "fade",
  "detener": true,
  "avatarDescansa": true
}
```

