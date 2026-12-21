# App de iOS (Hey Reminders)

Estado al 21 de diciembre de 2026. Escrito para quien continúe el trabajo.

## Qué es

Un proyecto de Xcode hecho con Capacitor 8 (`ios/`) que muestra el sitio publicado, https://heyreminders.com,
dentro de la app (`server.url` en `capacitor.config.json`). Lo que se publica en la web llega a la app sin
actualizarla. Identificador: `com.heyreminders.app` (se puede cambiar antes de publicar).

## Qué funciona y cómo se comprobó

- Compila con Xcode 26.6 para simulador y para dispositivo (firma automática).
- En el simulador (iPhone 16 Pro) abre y muestra el asistente y el Dashboard.
- El enlace `heyreminders://signin` está registrado: al abrirlo, iOS ofrece abrir la app.
- Inicio de sesión con Google: Google no muestra su página dentro de una app, así que la app la abre en el
  navegador del teléfono (`@capacitor/browser`) con `&app=1`; el servidor devuelve el resultado a
  `heyreminders://signin?google_code=…&nonce=…` y la app lo canjea (`src/lib/google.js`, `infra/lambda/google.ts`).
  Probado solo simulando el puente de Capacitor en un navegador (4 de 4), no en un iPhone.

## Qué NO se ha probado

- El inicio de sesión con Google completo dentro de la app (simulador o teléfono).
- La voz (micrófono) dentro de la app. El permiso `NSMicrophoneUsageDescription` ya está en `Info.plist`.
- La instalación en un iPhone real: con Xcode 26.6 y un iPhone con iOS 27.0.1 el teléfono se quedó en
  "connecting" y la instalación no terminó. Lo más probable es que haga falta un Xcode compatible con iOS 27.

## Cómo compilar

Hace falta Node 22 o más nuevo (la CLI de Capacitor 8 no funciona con Node 18).

```bash
npm ci
npm run build
npx cap sync ios
open ios/App/App.xcodeproj
```

En Xcode: elegir el equipo en Signing & Capabilities, elegir simulador o teléfono y pulsar Run.

## Pendiente

1. Probar en un teléfono real: Google y voz.
2. Icono de la app (ahora es el genérico de Capacitor): `ios/App/App/Assets.xcassets/AppIcon.appiconset`.
3. TestFlight / App Store: crear la ficha en App Store Connect, archivar y subir.
4. Antes de la App Store, cambiar la vuelta desde Google de un esquema propio (`heyreminders://`) a un
   Universal Link verificado (otra app podría registrar el mismo esquema). Requiere el Team ID de Apple.
5. Apple puede rechazar apps que solo muestran una web (norma 4.2). Si pasa, añadir algo propio del
   teléfono, por ejemplo notificaciones.
