# Corregir la traducción islandesa

Entra en una página de `/is/` y pulsa **Modo de corrección** al pie. Introduce la clave editorial. La sesión dura ocho horas. Mientras está activa, la barra de revisión queda a mano al desplazarte por la página.

1. Pulsa el lápiz junto al texto. Verás el islandés y, cuando se pueda identificar, la referencia española. En una lección también puedes corregir la cara traducida de una tarjeta, una opción o una explicación después de responder.
2. Edita la frase y pulsa **Guardar propuesta**, o pulsa **Marcar para revisar** con un comentario opcional. La confirmación te devuelve al mismo ejercicio. Puedes cerrar el modo y retomar las propuestas otro día o en otro dispositivo.
3. Abre **Revisar propuestas**. Puedes completar una marca con **Guardar corrección revisada**. Selecciona una o varias filas y pulsa **Aplicar selección** o **Descartar selección**. Una tanda admite hasta 50 propuestas.
4. Al aplicar, Pages Functions crea un commit en la rama configurada. Los lectores reciben el cambio cuando termina el despliegue de esa rama. Si GitHub aceptó el commit pero se perdió la respuesta, vuelve a aplicar la selección para confirmar el estado. Si dos propuestas modifican la misma versión de un fragmento, la incompatible queda pendiente.

## Publicarlo en Cloudflare Pages

1. Incorpora esta versión del proyecto a la rama que despliega el curso islandés. Conserva el comando de compilación `npm run build`, el directorio de salida `dist` y el directorio `functions/` en la raíz del proyecto.
2. En la base D1 ya enlazada como `JOLAS_DB` o `WAITLIST_DB`, ejecuta [schema-correcciones.sql](../schema-correcciones.sql) una vez. Puedes pegarlo en la consola D1 o ejecutar `npx wrangler d1 execute NOMBRE_DE_LA_BASE --remote --file=schema-correcciones.sql`. La tabla es independiente del contador existente.
3. En la configuración de producción de Pages, añade **dos secretos**. Usa una clave aleatoria larga para `CORRECCIONES_CLAVE` (por ejemplo, generada con `openssl rand -hex 32`). Para `CORRECCIONES_GITHUB_TOKEN`, usa un token de GitHub restringido a `JotaHeima/euskera-static` con permiso **Contents: Read and write** y un titular con acceso de escritura a la rama elegida. Introduce los valores en los secretos de Pages.
4. Añade la variable `CORRECCIONES_RAMA` con la rama que realmente publica este curso. Su protección debe permitir al titular del token escribir el catálogo. Si el curso se publica desde `main`, usa `main`. Si pruebas en una preview, configura por separado su base, secretos y rama de pruebas.
5. Vuelve a desplegar mediante la integración Git de Pages. Comprueba el acceso en una ventana privada y guarda una marca de prueba con tu sesión editorial. Recarga y descártala desde la cola.

D1 conserva los originales, las propuestas, los comentarios y el estado entre despliegues. El catálogo [correcciones-is.json](../src/data/correcciones-is.json) es una fuente versionada del curso. Cada entrada aprobada identifica página, fragmento y texto de partida. Astro incorpora los cambios al HTML estático y las islas interactivas utilizan ese mismo catálogo al mostrar contenido nuevo. Si posteriormente cambia el texto de partida o se reorganiza su fragmento en la plantilla, revisa su correspondencia en la nueva versión. Las propuestas pendientes y sus comentarios se consultan mediante una sesión editorial autenticada.

Para probar las Functions en local, compila el sitio, crea la tabla en D1 local con Wrangler y sirve `dist` con `npx wrangler pages dev dist --d1 WAITLIST_DB`. Configura la clave en un archivo local de variables de Wrangler. Usa una rama y credenciales de prueba para ensayar la publicación. La vista previa de Astro por sí sola sirve los archivos estáticos.
