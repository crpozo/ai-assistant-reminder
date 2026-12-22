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

- Notificaciones: los recordatorios llegan al iPhone aunque la app esté cerrada (ver "Notificaciones"). El servidor
  está probado contra un Apple simulado (`npm run test:push` en `infra/`), no con un iPhone.

## Qué NO se ha probado

- Las notificaciones en un iPhone real o en el simulador, ni la compilación con el plugin nuevo.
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

## Notificaciones

Cómo funciona:

- Con la sesión iniciada, la app pide permiso (iOS lo pregunta una sola vez), obtiene el token del teléfono y lo
  registra con `POST /devices`. Al cerrar sesión lo borra con `DELETE /devices` (`src/lib/push.js`). En la web no corre nada.
- A la hora del recordatorio, el servidor avisa a Apple directamente (`infra/lambda/push.ts`). Si la persona no tiene
  teléfono registrado, o Apple no lo acepta, sale el correo.
- Recordatorio para otra persona: notificación solo si esa persona usa la app y tiene a quien lo envía en sus contactos,
  con el correo con el que inicia sesión. Si no, correo.
- Un recordatorio propio pedido "por correo" sale por correo y además como notificación.
- Los recordatorios creados antes de registrar el teléfono no se programan solos: solo suenan con la app abierta.
- Quien inició sesión antes de esta versión tiene que volver a entrar una vez para que otros lo encuentren por su correo.

### En Apple Developer (una vez)

1. Certificates, Identifiers & Profiles > Identifiers > + > App IDs > App. Bundle ID explícito `com.heyreminders.app`,
   con la capacidad **Push Notifications** marcada. Si Xcode ya lo creó, abrirlo y marcarla.
2. Keys > +: nombre libre, marcar **Apple Push Notifications service (APNs)**; en Configure, entorno
   **Sandbox & Production** y tipo **Team Scoped**. Descargar el `.p8`: Apple solo deja descargarlo una vez.
3. Anotar el **Key ID** (en la página de la clave) y el **Team ID** (Membership details).
4. Guardarlos en SSM, en la cuenta y región del servidor. Nunca en el código ni en un chat:

```powershell
aws ssm put-parameter --profile <perfil> --region us-east-2 --type SecureString --name /ceo-assistant/apns-key --value "file://C:/ruta/AuthKey_XXXXXXXXXX.p8"
aws ssm put-parameter --profile <perfil> --region us-east-2 --type SecureString --name /ceo-assistant/apns-key-id --value "<Key ID>"
aws ssm put-parameter --profile <perfil> --region us-east-2 --type SecureString --name /ceo-assistant/apns-team-id --value "<Team ID>"
```

Mientras falte alguno, no se promete ni se envía ninguna notificación y todo sigue como antes. Al crearlos, el servidor
los toma solo, en un minuto o poco más.

### En Xcode

1. Compilar como se explica arriba (`npm ci`, `npm run build`, `npx cap sync ios`, abrir el proyecto).
2. Target App > Signing & Capabilities: elegir el equipo y comprobar que aparece **Push Notifications** sin errores.
   El entitlement dice `development`; al archivar para TestFlight, Xcode lo cambia a `production`.
3. Run en un iPhone, o en un simulador con iOS 16 o más nuevo en una Mac con Apple Silicon.
4. TestFlight: Product > Archive > Distribute App > TestFlight.

Qué probar: recordatorio propio a dos minutos con la app cerrada; para un familiar que tiene la app y a quien lo envía en
sus contactos (notificación); para alguien sin la app (correo); y borrar uno antes de su hora (no llega nada).

## Entrar con Apple

Va por la web, igual que Google, así que sirve en la página, en iPhone y en Android (`infra/lambda/apple.ts`). Quien entra
con Apple tiene sus datos en su cuenta, incluidos los eventos, y puede conectar un Google Calendar desde el Dashboard. La misma dirección en Google y en
Apple son dos cuentas distintas. El botón aparece solo cuando el servidor tiene los datos de abajo
(`/health?apple=1` responde `"apple": true`).

En Apple Developer, una vez:

1. Identifiers > `com.heyreminders.app` > activar **Sign in with Apple**.
2. Identifiers > nuevo **Services ID** `com.heyreminders.web`. En Sign in with Apple > Configure: App ID principal
   `com.heyreminders.app`, dominio = el de la API (sin `https://`) y Return URL = `https://<dominio de la API>/apple/callback`.
3. Keys > nueva clave con **Sign in with Apple** para ese App ID. El `.p8` se descarga una sola vez.
4. En SSM (us-east-2, SecureString): `/ceo-assistant/apple-service-id`, `/ceo-assistant/apple-signin-key` (el `.p8`
   completo) y `/ceo-assistant/apple-signin-key-id`. El Team ID es el mismo de las notificaciones.
5. Services > Sign in with Apple for Email Communication: registrar el dominio del remitente. Sin esto, los correos a quien
   eligió "Ocultar mi correo" no llegan.

Probado solo contra un Apple simulado (`npm run test:google` en `infra/`).

## TestFlight sin Mac

El flujo `.github/workflows/ios-testflight.yml` compila en una Mac de GitHub, firma con el certificado que guarda Apple,
comprueba que la app firmada admite notificaciones y la sube a TestFlight. Un push que toque la app solo comprueba que
compila; no sube nada.

Preparación (una vez):

1. App Store Connect > Users and Access > Integrations > App Store Connect API > Team Keys: crear una clave con rol
   **Admin** (con otro rol, Apple no deja firmar en la nube). La primera vez, el titular de la cuenta tiene que pedir
   el acceso ahí mismo. Descargar el `.p8` (solo se puede una vez) y anotar el **Key ID** y el **Issuer ID**.
   No es la clave de notificaciones (APNs): son dos distintas.
2. Guardar cuatro secretos en el repositorio, nunca en el código ni en un chat (`gh` pide los tres últimos valores):

```powershell
Get-Content -Raw C:\ruta\AuthKey_XXXXXXXXXX.p8 | gh secret set APPSTORE_API_KEY --repo crpozo/ai-assistant-reminder
gh secret set APPSTORE_API_KEY_ID --repo crpozo/ai-assistant-reminder
gh secret set APPSTORE_API_ISSUER_ID --repo crpozo/ai-assistant-reminder
gh secret set APPLE_TEAM_ID --repo crpozo/ai-assistant-reminder
```

Esa clave puede administrar toda la cuenta de App Store Connect: si se filtra, revocarla ahí mismo.

Subir una versión: Actions > iOS TestFlight > Run workflow, en `main`. Cuando Apple la procese, añadirse como probador en
App Store Connect > Hey Reminders > TestFlight > Internal Testing e instalarla con la app TestFlight del iPhone.

`Info.plist` declara `ITSAppUsesNonExemptEncryption = false` (la app solo usa HTTPS), para que Apple no lo pregunte en
cada versión. Si algún día la app lleva cifrado propio, hay que revisarlo.

## Pendiente

1. Probar en un teléfono real: Google y voz.
2. Icono de la app: hecho (`ios/App/App/Assets.xcassets/AppIcon.appiconset`). El de la ficha de Google Play está en `store/icon-google-play-512.png`.
3. TestFlight: guardar los secretos y subir la primera versión (ver "TestFlight sin Mac").
4. Antes de la App Store, cambiar la vuelta desde Google de un esquema propio (`heyreminders://`) a un
   Universal Link verificado (otra app podría registrar el mismo esquema). Requiere el Team ID de Apple.
5. Apple puede rechazar apps que solo muestran una web (norma 4.2). Si pasa, añadir algo propio del
   teléfono, por ejemplo notificaciones.
