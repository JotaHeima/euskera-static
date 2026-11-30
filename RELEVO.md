# Continuar la traducción islandesa en Codex Cloud

Repositorio `JotaHeima/euskera-static`. Abre la rama `feat/icelandic` en Codex Cloud. El punto de partida de la traducción es el commit `c7f2f47`. Esta rama de relevo contiene el mismo código y un archivo con las notas, los scripts, las correcciones manuales y las memorias de traducción del trabajo local.

En la rama de trabajo ya figuran la interfaz islandesa, las 114 lecciones públicas de A1 y A2, 42 fichas de unidades, seis fichas de nivel, el simulacro y el diccionario. Quedan por montar las 85 lecciones avanzadas de B1, B2, C1 y EGA. Revisa los borradores y las traducciones de A1 y A2 en contexto, especialmente la terminología, el texto residual en inglés y los fragmentos en euskera. C2 tiene ficha y currículo. Conserva el bloqueo de revisión de los niveles avanzados.

## Recuperar los archivos auxiliares

Desde el clon del fork, ejecuta estos comandos. El directorio temporal reproduce la disposición que esperan los scripts existentes.

```bash
git fetch https://github.com/JotaHeima/euskera-static.git refs/heads/codex/icelandic-handoff
repositorio=$(git rev-parse --show-toplevel)
relevo=$(mktemp -d)
mkdir -p "$relevo/outputs"
ln -s "$repositorio" "$relevo/outputs/euskera-static"
git show FETCH_HEAD:islandes-relevo.tar.gz | tar -xz -C "$relevo"
cd "$relevo"
cat work/RELEVO.md
```

El archivo no incluye pesos de modelos ni dependencias instaladas. Adapta las rutas absolutas que figuren en los scripts a la máquina de Cloud. La revisión en navegador sigue pendiente.
