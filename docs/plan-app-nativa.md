# Plan: Hey Reminders como app nativa

Fecha: 23 de diciembre de 2026. Estado: propuesto, sin empezar.

## Objetivo

Una app para iPhone y Android con pantallas propias, sin abrir heyreminders.com por dentro. Motivo: Apple puede rechazar
apps que solo muestran una web (norma 4.2).

Se hace con **React Native + Expo**: un solo código para los dos teléfonos y sin necesidad de tener una Mac. Swift y Kotlin
solo entran si alguna pieza lo exige.

La app seguirá usando internet para hablar con el servidor (cuentas, IA, avisos), como cualquier app de este tipo.
Lo que desaparece es la página web dentro de la app.

## Qué se conserva y qué se rehace

| Parte | Qué pasa |
|---|---|
| Servidor (`infra/`) | Se conserva. Un cambio: entrada para "Sign in with Apple" nativo |
| Web (heyreminders.com) | Se conserva igual. Sigue siendo la versión de escritorio |
| Fechas, nombres y contexto para Pamina (`date.js`, `names.js`, `assistantContext.js`, `user.js`) | Se comparten con la app: no dependen del navegador |
| Llamadas al servidor, datos y sesión (`api.js`, `userData.js`, `google.js`) | Se adaptan: cambia dónde se guardan las cosas en el teléfono |
| Voz de Pamina (`voiceStream.js`) | Se adapta: la librería elegida imita el audio del navegador |
| Escucha (`useTranscribe.js`, 878 líneas) | Se adapta la lógica y se rehace la captura del micrófono. **Es la parte difícil** |
| Pantallas (unas 3.200 líneas, incluido `AssistantPanel.jsx`) | Se rehacen con el mismo diseño |
| Esfera animada | Se pasa el mismo dibujo a gráficos nativos |
| Identificador, logo y textos de las tiendas | Se conservan |
| Capturas de las tiendas | Se repiten con la app nueva |

## Piezas elegidas

| Para | Pieza | Nota |
|---|---|---|
| Base | Expo SDK 58 (React Native 0.88) | La 59 está en beta y se espera estable a principios de enero. Se actualiza después, no a mitad del trabajo |
| Micrófono y voz | `react-native-audio-api` | Entrega audio a 16 kHz en trozos de 100 ms, lo que ya usa Pamina, y activa la cancelación de eco del teléfono |
| Entrar con Apple | `expo-apple-authentication` | Ventana propia del iPhone, sin pasar por el navegador |
| Entrar con Google | Navegador seguro del teléfono | Google no permite hacerlo dentro de la app |
| Notificaciones | `expo-notifications` con los tokens de Apple y Google | El servidor sigue enviándolas igual |
| Sesión | Almacén cifrado del teléfono | Hoy está en el almacenamiento de la web |
| Esfera | `react-native-skia` | |
| Widget | `expo-widgets` | iPhone y Android |

## Fases

Cada fase termina con algo que se prueba en un teléfono real. No se pasa a la siguiente si falla.

### Fase 0: prueba de voz (decide si el plan sigue)

Una app mínima con un botón: escucha, muestra lo que entendió y Pamina contesta en voz alta.

**Terminada cuando**, en un iPhone y en un Android reales, por el altavoz y con ruido alrededor:

- Pamina no se oye a sí misma.
- Se la puede interrumpir hablando.
- Entiende español e inglés.
- Contesta tan rápido como la app actual.

**Riesgo principal:** Pamina distingue tu voz del ruido por el volumen, y por eso hoy la web apaga la ganancia automática.
En iPhone, la cancelación de eco nativa de esta librería la trae incluida y no se puede apagar por separado. Habrá que
reajustar esos niveles con grabaciones reales.

**Si falla:** un módulo propio de audio en Swift y Kotlin, solo para el micrófono. El resto del plan no cambia.

### Fase 1: base de la app

- Proyecto nuevo en `mobile/`, en este mismo repositorio, y código compartido con la web.
- Entrar con Apple y con Google, usar sin cuenta, cerrar sesión y borrar la cuenta.
- Tareas, recordatorios y contactos sincronizados con el servidor.
- Notificaciones con la app cerrada.
- Servidor: aceptar el inicio de sesión nativo de Apple y mantener la misma cuenta que ya tiene cada persona.
- La vuelta desde Google sigue siendo `heyreminders://`, pero el código que trae solo sirve junto con un secreto que nunca
  sale del teléfono. Protege igual que un enlace verificado, sin publicar nada en la web.
- Los recordatorios que no envía el servidor los programa el propio teléfono, también sin cuenta y sin internet
  (adelantado de la fase 4).
- En Google Play habrá que declarar el permiso de alarmas exactas (`USE_EXACT_ALARM`), permitido para apps de recordatorios
  y calendario.

**Terminada cuando** una cuenta que ya existe entra y ve sus datos, y un recordatorio suena con el teléfono bloqueado.

### Fase 2: Pamina completa

- Pantalla del asistente: esfera, conversación, interrumpir, silencio, temporizadores y borrador de correo.
- Permiso de IA antes de usar el micrófono por primera vez.
- Hecho con la fase 1: saludo, esfera, conversación, interrumpir, silencio, temporizadores (los hace sonar el teléfono) y
  guardar recordatorios, tareas, eventos y notas. Hecho después: borrador de correo (leerlo, corregirlo y enviarlo).
  Falta: modo silencioso.

**Terminada cuando** pasa entera la [guía de pruebas](guia-de-pruebas.md) en los dos teléfonos.

### Fase 3: panel

- Calendario (mes, semana y día), tareas, recordatorios, contactos y cuenta. Hecho: calendario por mes con la lista de
  cada día y eventos que se repiten, e historial de recordatorios por mes. Falta: vista de semana.
- Tema claro (por defecto) y oscuro, y colores: hecho con la fase 1. Falta: textos grandes del sistema.

**Terminada cuando** hace todo lo que hace el panel de la web.

### Fase 4: lo propio del teléfono

Es lo que mejor demuestra a Apple que no es una web:

- **Widget** con los próximos recordatorios.
- **Sin conexión:** la agenda guardada se puede ver y los cambios se envían al volver internet.
- **Avisos sin cuenta:** hecho en la fase 1.

Para después de la primera versión: "Oye Siri…" y Apple Watch.

**Terminada cuando** las tres cosas funcionan en modo avión, con lo ya guardado.

### Fase 5: tiendas

- Capturas nuevas y ajuste de textos y notas para el revisor.
- App Store: cuestionarios, precio, países y envío a revisión (con tu confirmación).
- Google Play: versión firmada, prueba cerrada y solicitud de producción.
- Quitar la app antigua (`ios/`, `android/` y Capacitor) cuando la nueva esté aprobada.

## Cómo se compila y se prueba sin Mac

- **iPhone:** en la nube, y se instala con TestFlight. Se usa GitHub, como ahora, y Expo como alternativa: su plan gratis
  incluye 15 compilaciones de iPhone y 15 de Android al mes. Hace falta la alternativa porque el 22 de diciembre GitHub
  no tuvo Macs libres y canceló dos compilaciones.
- **Android:** en GitHub, con un APK para instalar.

La app nueva tiene el mismo identificador, así que reemplaza a la actual. Quien ya la tenga tendrá que volver a entrar en su
cuenta. Lo que alguien haya guardado sin cuenta en la app antigua no pasa a la nueva.

## Lo que se puede adelantar ya

No depende de la app nueva y tiene esperas largas:

1. **Google Play:** verificar el dispositivo Android y los dos teléfonos de contacto.
2. **Probadores:** 12 personas con Android. Si la cuenta es posterior al 13 de noviembre de 2023, deben probar la app
   14 días seguidos. Después, Google suele tardar hasta 7 días en revisar.
3. **Apple:** datos de contacto, y decidir si te declaras comerciante en la Unión Europea.

No se envía la app actual a la revisión de Apple.

## Decisiones tomadas (se pueden cambiar)

- **Solo iPhone al principio, sin versión de iPad:** menos pantallas que diseñar y probar.
- **La web no se toca** mientras se hace la app.
- **Sin SMS.**

## Lo que hace falta de tu parte

| Cuándo | Qué |
|---|---|
| Fase 0 | Un iPhone y un Android reales, y unos minutos de pruebas de voz en cada uno |
| Fase 0 | Una cuenta gratuita en expo.dev, solo si GitHub vuelve a quedarse sin Macs |
| Fase 1 | Aprobar el cambio en el servidor antes de subirlo |
| Fase 5 | Contacto, precio, países y confirmar cada envío |

## Fuentes

- [react-native-audio-api: micrófono](https://docs.swmansion.com/react-native-audio-api/docs/inputs/audio-recorder)
  y [sesión de audio](https://docs.swmansion.com/react-native-audio-api/docs/system/audio-manager)
- [Expo SDK 58](https://expo.dev/changelog/sdk-58) y [SDK 59 beta](https://expo.dev/changelog/sdk-59-beta)
- [Entrar con Apple en Expo](https://docs.expo.dev/versions/latest/sdk/apple-authentication/)
- [Precios de Expo](https://expo.dev/pricing)
- [Pruebas cerradas en Google Play](https://support.google.com/googleplay/android-developer/answer/14151465)
