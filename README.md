# Entrega de raciones

App web para registrar el despacho de sacos, fundas y bonos. Node sin framework y Postgres (Neon), pensada para Render.

## Cómo correrla

1. `npm ci`
2. Pon `DATABASE_URL` (Postgres), la única variable de `.env.example`.
3. `npm start`. Las tablas se crean solas al arrancar.

## Archivos

- `server.mjs`: servidor, API y tablas.
- `publico/index.html`, `publico/app.js`, `publico/estilo.css`: las pantallas.
- `publico/icono.svg`, `publico/icono-*.png`, `publico/app.webmanifest`: el ícono FR de la pestaña y de la pantalla de inicio del teléfono.
- `publico/lista.js`: entiende la lista pegada (texto, WhatsApp o Excel) y avisa si los totales no cuadran.
- `render.yaml`: despliegue en Render.

## Cómo funciona

- **Registro**: solo para recolectar, en tres pasos: se elige la zona, se toca o se escribe el nombre (solo sale gente de esa zona) y se confirma qué se le despacha y cuánto (si la zona ya se despachó), ya puesto con lo que le toca. Dice si la persona no ha recibido, si recibió parcial o completo. No muestra el inventario.
- **Historial**: cada despacho, con su zona, su líder, la hora y lo que llevaba. Al abrirlo sale su gente y, como dato extra, quién recibió; ahí se corrige.
- **Zonas y personas**: primero, lo que se le dio a cada líder en total y a qué zonas fue; al tocar a un líder sale su menú, con sus zonas para verlas o cambiarlas. Cada zona se crea con su líder (quien reparte ahí) y lo que se le destinó. Debajo está la lista de personas con lo que le toca a cada una; se pega una sola vez. El líder que entra con su nombre solo ve su lista, y los despachos salen a su nombre. Lo que entrega la casa no lleva zona: se agrega como «Entregadas por FAUSTO RUIZ» y se resta en cuanto se anota.
- **Inventario**: se pone lo que llegó. Cada zona pasa por tres pasos: planificada, despachada y recibida. Lo planificado no se resta; lo que queda es lo que llegó menos lo despachado. También dice cuánto quedaría si se despacha lo planificado.
- **Usuarios**: el administrador agrega a los repartidores por su nombre y los pone de líder en las zonas. No hace falta que tengan usuario. Si uno se registra, al aceptarlo el administrador escoge cuál de los repartidores es: solo ve el Registro de las zonas que lidera. El primero que se registra queda de administrador.
- **Reportes**: el informe en Excel y en PDF. Primero lo despachado por zona, con lo que llegó y lo que queda, y lo planificado; después las listas por persona. Lo recibido va en su propia parte, porque no es lo mismo: solo sale lo que se confirma persona por persona.

## Lo que falta

- Probarla en un celular de verdad y abrir el Excel en la computadora.

## Cuidado con

- Los nombres y teléfonos de la lista no van en el código: se pegan dentro de la app.
- Las claves de los usuarios se guardan cifradas: si a alguien se le olvida, se le pone otra. Si el único administrador olvida la suya, se borra su fila de `usuarios` en Neon y el próximo que se registre queda de administrador.
- Cada entrega lleva un `id` que pone el teléfono, para que un reintento por mala señal no la duplique.
- Nada se borra de la base: se marca `quitada`, y `cambio` le dice a cada teléfono qué hay nuevo.
- La tabla `inventario` guarda lo que llega; al contar de nuevo guarda la diferencia. Lo que queda es esa suma menos lo despachado a las zonas.
