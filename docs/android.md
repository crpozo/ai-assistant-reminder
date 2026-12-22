# App de Android (Hey Reminders)

Estado al 21 de diciembre de 2026.

Proyecto de Capacitor 8 (`android/`) que muestra https://heyreminders.com, igual que el de iOS (ver `docs/ios.md`).
Identificador: `com.heyreminders.app`. No se puede cambiar después de subirla a Google Play.

## Qué incluye

- Micrófono para la voz y regreso del inicio de sesión con Google por `heyreminders://signin`.
- Notificaciones de los recordatorios (ver abajo). Probadas solo contra un Google simulado (`npm run test:push` en
  `infra/`), no en un teléfono.
- Icono genérico de Capacitor.

## Notificaciones

Android solo recibe notificaciones con la app cerrada a través de Firebase Cloud Messaging (gratis). Firebase solo las
entrega: las cuentas, los datos y el envío siguen en AWS (`infra/lambda/push.ts`). No hace falta ningún otro producto de
Firebase ni Google Analytics.

Una sola vez, en https://console.firebase.google.com:

1. Crear el proyecto (sin Analytics) y añadir una app Android con el paquete `com.heyreminders.app`.
2. Guardar su `google-services.json` en el secreto del repositorio `GOOGLE_SERVICES_JSON`. Sin él no se compila la app.
3. Crear en Google Cloud (mismo proyecto) una cuenta de servicio solo con el rol "Firebase Cloud Messaging API Admin" y
   una clave JSON. Guardar el JSON completo en SSM, SecureString `/ceo-assistant/fcm-service-account` (us-east-2), y
   borrar el archivo descargado.

Mientras falte el paso 3, los recordatorios de esos teléfonos llegan por correo.

## Compilar (`.github/workflows/android.yml`)

- Cada push que toca la app deja un APK de prueba en Actions > Android > la ejecución > Artifacts. Cada APK se firma con
  una clave distinta: para instalar uno nuevo hay que desinstalar el anterior.
- Actions > Android > Run workflow crea la versión firmada (`.aab`) para subirla a mano en Play Console.

La versión firmada necesita una clave de subida (PKCS12, alias `upload`) en dos secretos del repositorio:
`ANDROID_KEYSTORE_BASE64` y `ANDROID_KEYSTORE_PASSWORD`. Guardar una copia fuera del repositorio.

## Google Play

1. Terminar la verificación de la cuenta (identidad, teléfono y dispositivo Android). Hasta entonces no deja crear apps.
2. Crear la app, subir el `.aab` a Internal testing y completar ficha, privacidad y clasificación.
3. Las cuentas personales nuevas deben hacer una prueba cerrada con 12 personas durante 14 días seguidos antes de
   pedir la publicación: https://support.google.com/googleplay/android-developer/answer/14151465
