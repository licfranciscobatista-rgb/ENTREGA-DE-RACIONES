# Entrega de raciones

App web para registrar la entrega de sacos, fundas y bonos. Node sin framework y Postgres (Neon), pensada para Render.

## Cómo correrla

1. `npm ci`
2. Pon las variables de `.env.example`: `DATABASE_URL` (Postgres) y `CLAVE_ACCESO` (6 caracteres o más), que es la clave del usuario `admin`.
3. `npm start`. Las tablas se crean solas al arrancar.

## Archivos

- `server.mjs`: servidor, API y tablas.
- `publico/index.html`, `publico/app.js`, `publico/estilo.css`: las pantallas.
- `publico/lista.js`: entiende la lista pegada (texto, WhatsApp o Excel) y avisa si los totales no cuadran.
- `render.yaml`: despliegue en Render.

## Cómo funciona

- **Registro**: solo para recolectar. Se escribe el nombre, sale lo que hay que entregarle y se confirma. No muestra la lista, las zonas ni el inventario.
- **Historial**: las entregas hechas, para buscar, corregir o quitar.
- **Personas**: la lista con lo que le toca a cada una y su zona. Se pega una sola vez.
- **Inventario**: se pone cuánto hay de cada cosa y cada entrega lo va restando. Avisa si no alcanza para quienes faltan.
- **Usuarios**: se entra con usuario y clave. `admin` crea a los demás con uno de dos perfiles: «Entregar», que solo ve el Registro y corrige lo suyo, o «Encargado», que ve todo. Cada entrega guarda quién la hizo.
- **Reportes**: el informe final en Excel y en PDF, con el inventario, el reparto por zona, quién recibió y quién falta.

## Lo que falta

- Probarla en un celular de verdad y abrir el Excel en la computadora.

## Cuidado con

- Los nombres y teléfonos de la lista no van en el código: se pegan dentro de la app.
- Las claves de los usuarios se guardan cifradas: si a alguien se le olvida, se le pone otra. Cambiar `CLAVE_ACCESO` cierra todas las sesiones.
- Cada entrega lleva un `id` que pone el teléfono, para que un reintento por mala señal no la duplique.
- Nada se borra de la base: se marca `quitada`, y `cambio` le dice a cada teléfono qué hay nuevo.
- La tabla `inventario` guarda lo que entra; al contar de nuevo guarda la diferencia. Lo que queda es esa suma menos lo entregado.
