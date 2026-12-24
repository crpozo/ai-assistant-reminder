# App de Android (Hey Reminders)

Estado al 22 de diciembre de 2026.

Proyecto de Capacitor 8 (`android/`) que muestra https://heyreminders.com, igual que el de iOS (ver `docs/ios.md`).
Identificador de esta app antigua: `com.heyreminders.app`.

## App nativa (`mobile/`): `com.mindfultech.heyreminders`

Desde el 24 de diciembre de 2026 la app nativa de Android usa `com.mindfultech.heyreminders`. El iPhone sigue con
`com.heyreminders.app`. El nombre no se puede cambiar después de la primera subida a Google Play: si ya se subió un `.aab` con
el nombre anterior, hay que crear otra app en Play Console.

Para compilarla (una sola vez):

1. En https://console.firebase.google.com, en el **mismo** proyecto (`hey-reminders`): añadir otra app Android con el paquete
   `com.mindfultech.heyreminders` y las huellas de la clave de subida. No borrar la app anterior.
2. Descargar el `google-services.json` nuevo (trae las dos apps) y ponerlo en el secreto del repositorio `GOOGLE_SERVICES_JSON`.
3. Actions > Native app > Run workflow, en la rama que tenga este cambio. El `.aab` queda en Artifacts.

Huellas de la clave de subida (son públicas):

- SHA-1 `8A:E8:FA:3B:B3:E3:BE:AF:F8:50:10:F0:F7:13:95:98:B0:B7:F0:ED`
- SHA-256 `A1:6B:9E:80:10:B0:67:3D:98:52:16:6D:08:C4:A7:5B:14:49:F3:41:47:FC:86:EA:3B:8F:28:5E:F1:7E:B2:7B`

Google Play vuelve a firmar con su propia clave: sus huellas salen en Play Console después de la primera subida.

El inicio de sesión con Google no usa el paquete ni las huellas (va por la web y vuelve por `heyreminders://signin`), y el
servidor de notificaciones tampoco cambia, porque el proyecto de Firebase es el mismo. En los teléfonos de prueba hay que
desinstalar la app anterior: las dos responden a `heyreminders://`.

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
3. En Google Cloud (mismo proyecto), sin claves: la organización no deja crearlas y no hacen falta. Google confía en la
   identidad de AWS del servidor (Workload Identity Federation):
   - activar las API `sts.googleapis.com` e `iamcredentials.googleapis.com`;
   - cuenta de servicio `push-sender`, solo con el rol "Firebase Cloud Messaging API Admin";
   - grupo de identidades `aws-server` con un proveedor de AWS `aws-api` para nuestra cuenta, con la condición de que el
     rol sea el de la función de la API. `google.subject` es solo el nombre del rol
     (`assertion.arn.extract('assumed-role/{role}/')`): el ARN entero pasa del límite de 127 caracteres;
   - dar a ese rol "Workload Identity User" sobre `push-sender`.
4. Guardar la configuración (JSON `external_account`, sin secretos) en SSM, SecureString
   `/ceo-assistant/fcm-service-account` (us-east-2). `GET /health?android=1` dice si Google acepta al servidor.

Si la función de la API cambia de rol (por ejemplo, al recrear el stack), hay que actualizar la condición y ese permiso.

Mientras falten los pasos 3 y 4, los recordatorios de esos teléfonos llegan por correo.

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
