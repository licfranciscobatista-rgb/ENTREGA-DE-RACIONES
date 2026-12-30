# Control de entrega

App web para registrar la entrega de sacos, fundas y bonos. Node sin framework y Postgres (Neon), pensada para Render.

## Cómo correrla

1. `npm ci`
2. Pon las variables de `.env.example`: `DATABASE_URL` (Postgres) y `CLAVE_ACCESO` (6 caracteres o más).
3. `npm start`. Las tablas se crean solas al arrancar.

## Archivos

- `server.mjs`: servidor, API y tablas.
- `publico/index.html`, `publico/app.js`, `publico/estilo.css`: las pantallas.
- `publico/lista.js`: entiende la lista pegada (texto, WhatsApp o Excel) y avisa si los totales no cuadran.
- `render.yaml`: despliegue en Render.

## Cómo debe funcionar

- **Registro**: solo para recolectar. Se escribe el nombre, sale lo que hay que entregarle y se confirma. No muestra la lista de personas.
- **Historial**: las entregas hechas, para buscar, corregir o quitar.
- **Personas**: la lista con lo que le toca a cada una y su zona.
- **Inventario**: cuánto hay de cada cosa, cuánto ha salido y cuánto queda.
- **Reportes**: el informe final, en Excel y en PDF.

Lo que falta por darle a una persona es lo que le toca menos lo que ya recibió.

## Lo que falta

1. Quitar «Repartido por zona» de Registro; ya sale en Reportes.
2. Hacer la pestaña Inventario: se pone cuánto hay de sacos, fundas y bonos, y cada entrega confirmada lo va restando. Si una entrega se corrige o se quita, la cuenta se ajusta.
3. Que el informe impreso o en PDF traiga todo: inventario, repartido por zona, quién recibió y quién falta. Hoy el PDF solo trae lo repartido por zona.
4. Probar en celular y computadora el Registro nuevo; todavía no se ha probado.

## Cuidado con

- Los nombres y teléfonos de la lista no van en el código: se pegan dentro de la app.
- Cada entrega lleva un `id` que pone el teléfono, para que un reintento por mala señal no la duplique.
- Nada se borra de la base: se marca `quitada`, y `cambio` le dice a cada teléfono qué hay nuevo.
