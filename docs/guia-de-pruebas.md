# Guía de pruebas manuales

Pruebas para hacer a mano en https://heyreminders.com después de los cambios de diciembre de 2026
(recordatorios en Google Calendar, conversación que no se pierde, micrófono, sesión).

Anota en cada prueba: **Pasa / Falla**, el dispositivo y, si falla, una captura.

## Antes de empezar

- Dispositivos: un iPhone (Safari y el ícono en la pantalla de inicio) y una computadora con Chrome.
- Una cuenta de Google de prueba, con su Google Calendar abierto en otra pestaña.
- Para empezar "desde cero" en un navegador: ventana privada, o borrar los datos del sitio.
- En iPhone, Safari y el ícono de la pantalla de inicio guardan datos **por separado**: lo que se hace en uno no aparece en el otro. Es normal.
- La app solo funciona por voz (no hay caja de texto). Las frases van en inglés o en español.
- Todo evento de prueba se llama "Prueba …" para poder borrarlo al final.

---

## A. Micrófono

| # | Pasos | Resultado esperado |
|---|-------|--------------------|
| A1 | Abrir la app sin tocar nada. | Botón rojo con micrófono tachado y el texto **MIC OFF**. Estado: "Tap the mic to talk". |
| A2 | Tocar el micrófono y dar permiso. | Botón celeste sólido y el texto **MIC ON**. Mientras escucha tiene brillo y dice "Listening…". |
| A3 | Mientras ella habla. | Sigue celeste con MIC ON (sin brillo). |
| A4 | Tocar otra vez el micrófono. | Vuelve a rojo, MIC OFF. |
| A5 | Repetir A1–A4 en modo oscuro (botón de la luna). | Los dos estados se distinguen igual de bien. |

## B. Recordatorio SIN Google conectado

| # | Pasos | Resultado esperado |
|---|-------|--------------------|
| B1 | Sin sesión de Google, decir: "Remind me tomorrow at 5 PM about Prueba uno". | Confirma el recordatorio y añade **una** frase corta: que si conecta Google en el Dashboard también lo pone en el calendario. Aviso "Reminder set · Prueba uno…" sin "on Google Calendar". |
| B2 | En la misma conversación: "Remind me tomorrow at 6 PM about Prueba dos". | Confirma, y **no** repite la frase de Google. |
| B3 | Preguntar: "Did you also put it on my Google Calendar?" | Dice que no, y que puede conectarse con Google en el Dashboard. |
| B4 | Dashboard › Reminders. | Están los dos recordatorios. |

## C. Recordatorio CON Google conectado

| # | Pasos | Resultado esperado |
|---|-------|--------------------|
| C1 | Con sesión de Google: "Remind me tomorrow at 5 PM about Prueba tres". | Dice que también está en Google Calendar. Aviso "Reminder set · Prueba tres… · on Google Calendar". |
| C2 | Mirar Google Calendar. | Evento "Prueba tres" mañana 5:00–5:30 PM. |
| C3 | "Remind me every Thursday at 6:15 PM about Prueba semanal". | En Google Calendar aparece el jueves y se repite cada semana. |
| C4 | "Remind me every weekday at 8 AM about Prueba diaria" (probar un sábado o domingo si se puede). | Se repite de lunes a viernes; nunca empieza en fin de semana. |
| C5 | Dashboard › Reminders: borrar "Prueba tres". | El evento desaparece también de Google Calendar (esperar hasta 1 minuto y recargar). |
| C6 | Borrar "Prueba semanal" desde la app. | Desaparece toda la serie en Google Calendar. |
| C7 | Pedir un recordatorio por email para **otra** persona. | Ese recordatorio **no** se pone en el Google Calendar de ella. |

## D. La conversación no se pierde al iniciar sesión

| # | Pasos | Resultado esperado |
|---|-------|--------------------|
| D1 | Desde cero, sin Google. Decir: "Book dinner at Prueba Restaurant tomorrow at 8 PM". | Lo agenda. Aviso "Added to calendar · …". |
| D2 | Decir además: "Remind me tomorrow at 9 AM about Prueba cuatro". | Recordatorio guardado. |
| D3 | Tocar "Sign in" e iniciar sesión con Google. | Al volver, la conversación de D1 y D2 **sigue en pantalla**. |
| D4 | Mirar los avisos al volver. | Aparecen "Added to Google Calendar · Dinner at Prueba Restaurant…" y "Added to Google Calendar · Prueba cuatro…". |
| D5 | Mirar Google Calendar. | Están la cena (8–9 PM) y el recordatorio (9:00–9:30 AM), **una sola vez** cada uno. |
| D6 | Decir: "I signed in, put that dinner on my Google Calendar now". | Responde que ya está en el calendario. **No** crea un duplicado. |
| D7 | Recargar la página dos veces. | La conversación sigue; nada se duplica en Google Calendar. |
| D8 | Esperar más de 30 minutos sin usar la app y recargar. | La conversación empieza limpia (se guarda solo 30 minutos). |
| D9 | Borrar el recordatorio "Prueba cuatro" en la app. | Su evento se borra también en Google Calendar. |

## E. La sesión se queda iniciada

| # | Pasos | Resultado esperado |
|---|-------|--------------------|
| E1 | Con sesión iniciada, cerrar el navegador y volver a abrir la app. | Sigue con sesión; el Dashboard muestra "Google Calendar · correo". |
| E2 | iPhone: añadir la web a la pantalla de inicio, abrir el ícono, iniciar sesión **dentro del ícono**. | Vuelve a la app con sesión iniciada. |
| E3 | Cerrar del todo la app del ícono y abrirla de nuevo. | Sigue con sesión. |
| E4 | Abrir la app al día siguiente, a los 3 días y a los 8 días. | Sigue con sesión cada vez. **Si a los 7 días pide sesión otra vez**, revisar en Google Cloud Console que la pantalla de consentimiento OAuth esté en "In production" y no en "Testing". |
| E5 | Tocar "Sign out". | Cierra la sesión; el calendario del Dashboard queda vacío. |

## F. Que no se haya roto lo de antes

| # | Pasos | Resultado esperado |
|---|-------|--------------------|
| F1 | "Schedule a meeting with marketing tomorrow at 10 AM". | Evento creado a la hora correcta. |
| F2 | "Add a task: Prueba tarea". | Aparece en Dashboard › Tasks. |
| F3 | "What do I have tomorrow?" | Lee lo que hay mañana, sin inventar. |
| F4 | Interrumpirla mientras habla (hablando o tocando la esfera). | Se calla y escucha. |
| F5 | Decir "Gracias" / "Bye". | Responde corto; con "bye" termina la llamada. |
| F6 | Repetir B1 y C1 en español ("Recuérdame mañana a las cinco…"). | Mismo comportamiento, respuesta en español. |

## G. Mensajes de texto (SMS) — todavía NO se puede probar

El número gratuito está en revisión con el operador (estimado: alrededor del 26 de diciembre de 2026).
Hasta entonces:

| # | Pasos | Resultado esperado |
|---|-------|--------------------|
| G1 | Abrir `/health?sms=1` en la URL del servidor (está en `/config.json`). | Hoy: `ready: false`. Cuando aprueben el número: `ready: true`. |
| G2 | (Solo con `ready: true`) Guardar su teléfono en el Dashboard y pedir "Text me a reminder in 5 minutes about Prueba SMS". | Llega el SMS a ese número a la hora. |

---

## Al terminar

- Borrar en la app y en Google Calendar todo lo que empiece por "Prueba".
- Reportar cada fallo con: número de prueba, dispositivo, lo que se dijo, lo que pasó y una captura.

## Qué se probó ya de forma automática (para referencia)

- D3–D7 en un navegador con el servidor simulado: 14 de 14 comprobaciones.
- D6 contra el servidor real: 7 de 7 (inglés y español).
- C1–C3 una vez con una cuenta real de Google (evento semanal creado y luego borrado).
- **No** probado automáticamente: nada en iPhone real, MIC ON visto en pantalla, E4 (duración real de la sesión), C5/C6/D9 en el sitio real, SMS.
