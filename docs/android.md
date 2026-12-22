# App de Android (Hey Reminders)

Estado al 21 de diciembre de 2026.

Proyecto de Capacitor 8 (`android/`) que muestra https://heyreminders.com, igual que el de iOS (ver `docs/ios.md`).
Identificador: `com.heyreminders.app`. No se puede cambiar después de subirla a Google Play.

## Qué incluye

- Micrófono para la voz y regreso del inicio de sesión con Google por `heyreminders://signin`.
- **Sin notificaciones por ahora**: en Android van por Firebase, que no está configurado, y el servidor solo habla con
  Apple. Los recordatorios llegan por correo. El plugin está excluido en `capacitor.config.json`
  (`android.includePlugins`): sin Firebase, registrarse cerraría la app.
- Icono genérico de Capacitor.

Nada de esto se ha probado en un teléfono.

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
