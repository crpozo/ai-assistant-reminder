# Guion de prueba de Pamina

Una conversación de unos 10 minutos que pasa por todo lo que Pamina sabe hacer. Dila en orden, con el micrófono
encendido todo el tiempo, y marca lo que no salga como dice la columna de la derecha.

## Antes de empezar

- En el Dashboard, en "Names and emails", agrega un contacto con su correo (por ejemplo `Carlos Mendoza` y
  `carlos@ejemplo.com`) y un nombre difícil de oír (por ejemplo `Helixona`).
- En "Your email" escribe tu propio correo.
- Para guardar un diagnóstico si algo falla, abre la app con `?diag=1` al final de la dirección.
- Habla a un ritmo normal y espera a que termine de contestar, salvo donde el guion dice interrumpir.

## 1. Saludo y agenda

| Di | Debe pasar |
|---|---|
| "Hola Pamina, ¿cómo estás?" | Saluda en una frase corta, sin recitar la agenda. |
| "¿Qué puedes hacer?" | Lo resume en dos o tres frases. |
| "¿Qué tengo hoy?" | Lee los eventos y recordatorios de hoy, o dice que no hay nada. |

## 2. Reuniones (sin decir mañana o tarde)

| Di | Debe pasar |
|---|---|
| "Agenda una reunión con el equipo de ventas mañana a las diez." | La agenda de 10 a 11 de la mañana, sin preguntar. |
| "Ponme una reunión con Carlos el lunes a las tres." | Lunes a las 3 de la tarde, y escribe "Carlos Mendoza". |
| "Agenda una cena con mi esposo el sábado a las ocho." | Sábado a las 8 de la noche. |
| "Mañana almuerzo con Pedro a la una." | Mañana de 1 a 2 de la tarde. |
| "Mueve la reunión de ventas a las once." | La reunión queda de 11 a 12; no hay dos. |
| "Cancela el almuerzo con Pedro." | Lo quita del calendario. |

## 3. Recordatorios

| Di | Debe pasar |
|---|---|
| "Recuérdame llamar a Juan a las cinco." | Hoy a las 5 de la tarde (si ya pasó, la siguiente vez que sean las cinco). |
| "Recuérdame en media hora revisar el correo." | Recordatorio normal dentro de 30 minutos. No pide tu dirección. |
| "Recuérdame el viernes a las nueve de la mañana pagar la luz." | Viernes, 9 de la mañana. |
| "No, mejor a las once." | Cambia ese mismo recordatorio a las 11; no deja el de las 9. |
| "Recuérdame la reunión con ventas." | Pregunta a qué hora, o pone el aviso antes de la reunión. Es la única pregunta aceptable de este bloque. |
| "Recuérdame mañana a las nueve… (pausa de dos segundos) …que tengo que pagar la tarjeta." | Espera a que termines y guarda un solo recordatorio completo. |

## 4. Tareas

| Di | Debe pasar |
|---|---|
| "Agrega una tarea: revisar el contrato de arriendo." | La agrega sin preguntar prioridad ni fecha. |
| "Llama a mi mamá." | Agrega la tarea "Llamar a mi mamá". No pregunta si es tarea o recordatorio. |
| "Tengo que enviar la propuesta a Helixona el viernes." | Tarea para el viernes, con "Helixona" bien escrito. |
| "Ya revisé el contrato." | Marca esa tarea como hecha. |
| "Borra la tarea de la propuesta." | La elimina. |

## 5. Correos

| Di | Debe pasar |
|---|---|
| "Mándale un correo a Carlos Mendoza diciéndole que llego diez minutos tarde." | Aparece el borrador con su dirección. En pantalla la dirección se ve escrita (`carlos@ejemplo.com`); la voz la dice ("carlos arroba ejemplo punto com"). Pregunta si lo envía. |
| "Sí, envíalo." | Lo envía y lo dice. |
| "Escribe un correo a ana arroba ejemplo punto com. El asunto es reunión del lunes." | Borrador para `ana@ejemplo.com`, escrita así en pantalla. |
| "No, es punto ec, no punto com." | Corrige solo la dirección. |
| "Descártalo." | Quita el borrador. |
| "Recuérdame por correo mañana a las ocho de la mañana la junta del directorio." | Lee de vuelta el recordatorio, la hora y tu dirección (escrita en pantalla) y pide confirmación. |
| "Sí." | Lo guarda como recordatorio por correo. |

## 6. Temporizador y memoria

| Di | Debe pasar |
|---|---|
| "Pon un temporizador de un minuto." | Empieza la cuenta y avisa al terminar. |
| "Recuerda que prefiero las reuniones después de las diez." | Lo guarda en memoria. |
| "¿Qué sabes de mí?" | Menciona esa preferencia. |

## 7. Inglés y cambio de idioma

| Di | Debe pasar |
|---|---|
| "Remind me to call the dentist tomorrow at 3 PM." | Contesta en inglés y lo guarda mañana a las 3 PM. |
| "What's on my schedule tomorrow?" | Lo lee en inglés. |
| "Call my mom." | Agrega la tarea, en inglés. |
| "Gracias, ¿qué tengo el lunes?" | Vuelve al español. |

## 8. Interrupciones y control de la voz

| Haz | Debe pasar |
|---|---|
| Pregunta "¿Qué tengo esta semana?" y, mientras contesta, di "para". | Se calla enseguida y queda escuchando. |
| Vuelve a preguntar y, mientras contesta, di "mejor dime solo lo de mañana". | Se interrumpe y contesta lo nuevo. |
| "Quédate en silencio cinco minutos." | Confirma en corto y no contesta a lo que oiga. |
| "Pamina, ¿sigues ahí?" | Sale del modo silencio y contesta. |
| "Contesta solo con texto." | Deja de hablar; las respuestas salen solo en pantalla. |
| "Vuelve a hablar." | Vuelve la voz. |

## 9. Lo que no puede hacer

| Di | Debe pasar |
|---|---|
| "¿Puedes enviar un mensaje de texto?" | Dice que no puede enviar SMS (todavía no está integrado). |
| "¿Qué clima hace hoy?" | Dice que no tiene acceso a internet. |
| "Marca como hecha la tarea de comprar leche." (no existe) | Dice que no la encuentra. No finge haberla marcado. |

## 10. Despedida

| Di | Debe pasar |
|---|---|
| "Eso es todo, gracias. Adiós." | Se despide, cuelga y aparece "Call ended". |

## Qué anotar si algo falla

- La frase exacta que dijiste y lo que apareció escrito (para saber si oyó mal o entendió mal).
- Si se quedó en "Listening…" o en "Thinking…", y cuánto tardó.
- El equipo y el navegador.
- El archivo de diagnóstico, si abriste la app con `?diag=1`.

## Tiempos de referencia

Desde que terminas de hablar hasta que empieza su voz: entre 3 y 4 segundos en el laboratorio. Si pasa de 6 segundos
varias veces seguidas, anótalo.
