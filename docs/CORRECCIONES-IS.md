# Corregir la traducción islandesa

El modo de corrección está pensado para corregir mientras estudias: la página se ve igual que siempre y una frase se arregla en segundos sin perder el sitio.

## Activarlo

En cualquier página de `/is/` hay un botón pequeño **✎** fijo en la esquina inferior derecha, también con el modo apagado. Púlsalo para activar o desactivar el modo; la preferencia se recuerda en este navegador y en esta dirección. Con el modo activo, a su izquierda aparecen **Publicar N** (cambios guardados sin publicar) y **☰** (la lista de cambios).

Usa siempre la misma dirección: la de la rama, `https://feat-icelandic.euskera-static-1sl.pages.dev`, apunta al último despliegue de `feat/icelandic`. Cada despliegue tiene además su propia dirección con un código (`https://7654742f.euskera-static-1sl.pages.dev`), que se queda congelada en esa versión y no conserva el modo activo de las demás.

## Corregir un texto

1. **Escritorio:** pasa el ratón por un texto traducido. Se resalta y aparece un único botón ✎ al final del texto. **Móvil:** mantén pulsado el texto medio segundo; se resalta y aparece el botón ✎ por encima del dedo. Un toque normal sigue respondiendo al ejercicio.
2. Sólo se ofrecen textos traducidos y visibles en ese momento. Los menús cerrados, la cara oculta de una tarjeta, las opciones que no se muestran y los nombres de otros idiomas no se pueden editar. Tampoco el euskera: además de lo marcado con `data-euskera`, al activar el modo se carga la versión española de la página y de sus ejercicios, y un texto idéntico en ambas (una opción «Egun on», la columna vasca de una tabla, un nombre propio) no es traducción. Una cursiva o negrita en euskera dentro de una frase islandesa tampoco ofrece la frase; pasa el ratón por las palabras islandesas. Sin conexión para cargar la referencia, el modo no puede distinguirlo y deja editar.
3. Pulsa ✎. Se abre una ventana pequeña junto al texto, sin tapar la página: el islandés editable, la referencia española debajo cuando se puede identificar y un comentario opcional. Si el elemento tiene otros textos (marcador de un campo, título emergente), cámbialos con las pestañas de la cabecera.
4. **Intro** (o **Guardar**) guarda. **Mayús+Intro** añade un salto de línea. **Esc**, la ×, o pulsar fuera cancela. Pulsar fuera sólo cierra la ventana: ese toque no responde al ejercicio ni gira la tarjeta.
5. Al cerrar vuelves al mismo punto de la página y con el mismo foco. Editar no responde ejercicios, no gira tarjetas y no altera el progreso.

**Marcar para revisar** es la opción para dudas: guarda la marca, con tu sugerencia y tu comentario, pero no entra en la publicación.

## Guardar y publicar

**Guardar no publica.** Cada cambio guardado queda en la tabla D1 como pendiente y la página lo muestra ya, con un subrayado punteado verde discreto. Puedes seguir corrigiendo durante días, en otras lecciones o desde otro dispositivo: D1 es la memoria, y al activar el modo en cualquier navegador aparecen todos los cambios guardados y su texto corregido.

Cuando quieras, pulsa **Publicar N** junto al botón del modo (o **Publicar** en la lista ☰). Todos los cambios guardados se publican en **un solo commit** (hasta 50 por tanda; si hay más, se encadenan tandas), y ese commit dispara el despliegue de Pages de unos 3 minutos. Hasta que termina, la página sigue mostrando el texto corregido; el navegador comprueba cada medio minuto si la página servida ya lo incluye.

La lista ☰ muestra cada cambio con su estado: **Guardado**, **Publicando**, **Publicado** (esperando el despliegue) o **Conflicto**. Un cambio guardado se puede **Deshacer**. **Conflicto** significa que otro cambio modificó el mismo fragmento antes de publicar el tuyo; la página vuelve al texto anterior y puedes **Descartarlo** y corregir de nuevo. Al final de la lista, **Para revisar** reúne las marcas, con la sugerencia ya escrita: corrígela y pulsa **Guardar** para que entre en la próxima publicación, o **Descartar**.

Publicar no es un `git push` desde el navegador. La Pages Function `/api/correcciones` llama a la API de contenidos de GitHub con `CORRECCIONES_GITHUB_TOKEN` y crea **un commit** en la rama `CORRECCIONES_RAMA` que sólo modifica `src/data/correcciones-is.json` (añade una entrada por corrección: id, página, fragmento, texto de partida y propuesta). La escritura es condicional a la versión leída del archivo: si alguien lo cambió entretanto, GitHub la rechaza y puedes volver a pulsar **Publicar**. La integración Git de Pages detecta el commit y vuelve a compilar; al compilar, `scripts/render-correcciones.mjs` escribe las correcciones en el HTML estático y las islas usan el mismo catálogo. Como el commit llega a la rama remota, haz `git pull` antes de trabajar en local sobre esa rama.

Si GitHub aceptó el commit pero se perdió la respuesta, vuelve a pulsar **Publicar**: el servidor confirma las ya aplicadas sin repetir el commit.

## Publicarlo en Cloudflare Pages

1. Incorpora esta versión del proyecto a la rama que despliega el curso islandés. Conserva el comando de compilación `npm run build`, el directorio de salida `dist` y el directorio `functions/` en la raíz del proyecto.
2. En la base D1 ya enlazada como `JOLAS_DB` o `WAITLIST_DB`, ejecuta [schema-correcciones.sql](../schema-correcciones.sql) una vez. Puedes pegarlo en la consola D1 o ejecutar `npx wrangler d1 execute NOMBRE_DE_LA_BASE --remote --file=schema-correcciones.sql`. La tabla es independiente del contador existente.
3. En Pages, guarda `CORRECCIONES_GITHUB_TOKEN` como secreto. Usa un token restringido a `JotaHeima/euskera-static` con permiso **Contents: Read and write** y acceso de escritura a la rama elegida.
4. Añade la variable `CORRECCIONES_RAMA` con la rama que realmente publica este curso. Su protección debe permitir al titular del token escribir el catálogo. Si el curso se publica desde `main`, usa `main`. Si pruebas en una preview, configura por separado su base, secretos y rama de pruebas.
5. La API comprueba el origen de la petición. En un despliegue público, cualquier visitante con acceso a `/api/correcciones` puede revisar la cola y aplicar cambios con el token del servidor. Para reservar esas acciones al equipo editorial, protege esa ruta en Cloudflare Access en todos los dominios y alias que sirven la Function, incluidas las previews con acceso a D1 o GitHub.
6. Vuelve a desplegar mediante la integración Git de Pages. Desde el entorno editorial, activa el modo, marca un texto para revisar, recarga y descártalo desde **Para revisar** en la cola.

La API (`POST /api/correcciones`) admite `save`, `list`, `resolve`, `discard` y `apply`. `apply` recibe de 1 a 50 ids en el orden de edición y responde `applied`, `conflicted` y `missing` por id.

D1 conserva los originales, las propuestas, los comentarios y el estado entre despliegues. El catálogo [correcciones-is.json](../src/data/correcciones-is.json) es una fuente versionada del curso. Cada entrada aprobada identifica página, fragmento y texto de partida. Astro incorpora los cambios al HTML estático y las islas interactivas utilizan ese mismo catálogo al mostrar contenido nuevo. Si posteriormente cambia el texto de partida o se reorganiza su fragmento en la plantilla, revisa su correspondencia en la nueva versión.

Para probar las Functions en local, compila el sitio, crea la tabla en D1 local con Wrangler y sirve `dist` con `npx wrangler pages dev dist --d1 WAITLIST_DB`. Usa una rama y credenciales de prueba para ensayar la publicación. La vista previa de Astro por sí sola sirve los archivos estáticos.
