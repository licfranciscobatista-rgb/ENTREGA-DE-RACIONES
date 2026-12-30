# Entrega de raciones

App web para registrar la entrega de sacos, fundas y bonos. Node sin framework y Postgres (Neon), pensada para Render.

## Cómo correrla

1. `npm ci`
2. Pon `DATABASE_URL` (Postgres), la única variable de `.env.example`.
3. `npm start`. Las tablas se crean solas al arrancar.

## Archivos

- `server.mjs`: servidor, API y tablas.
- `publico/index.html`, `publico/app.js`, `publico/estilo.css`: las pantallas.
- `publico/lista.js`: entiende la lista pegada (texto, WhatsApp o Excel) y avisa si los totales no cuadran.
- `render.yaml`: despliegue en Render.

## Cómo funciona

- **Registro**: solo para recolectar, en tres pasos: se elige la zona, se escribe el nombre (solo sale gente de esa zona) y se confirma qué se entrega y cuánto, ya puesto con lo que le toca. No muestra la lista ni el inventario.
- **Historial**: las entregas hechas, para buscar, corregir o quitar.
- **Personas**: la lista con lo que le toca a cada una y su zona. Se pega una sola vez.
  Cada persona tiene su repartidor: quien entra con ese nombre solo ve esa lista, y el administrador puede cambiarle la lista en Usuarios.
- **Inventario**: se pone cuánto hay de cada cosa y cada entrega lo va restando. Avisa si no alcanza para quienes faltan.
- **Usuarios**: cada quien crea su usuario y su clave en la pantalla de entrada. El primero queda de administrador y acepta a los demás, que solo ven el Registro y corrigen lo suyo mientras él no los pase a «Administrador». Cada entrega guarda quién la hizo.
- **Reportes**: el informe final en Excel y en PDF, con el inventario, el reparto por zona, quién recibió y quién falta.

## Lo que falta

- Probarla en un celular de verdad y abrir el Excel en la computadora.

## Cuidado con

- Los nombres y teléfonos de la lista no van en el código: se pegan dentro de la app.
- Las claves de los usuarios se guardan cifradas: si a alguien se le olvida, se le pone otra. Si el único administrador olvida la suya, se borra su fila de `usuarios` en Neon y el próximo que se registre queda de administrador.
- Cada entrega lleva un `id` que pone el teléfono, para que un reintento por mala señal no la duplique.
- Nada se borra de la base: se marca `quitada`, y `cambio` le dice a cada teléfono qué hay nuevo.
- La tabla `inventario` guarda lo que entra; al contar de nuevo guarda la diferencia. Lo que queda es esa suma menos lo entregado.
