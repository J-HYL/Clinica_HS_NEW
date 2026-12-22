# CLAUDE.md — HS Dental

Guia para futuras sesiones de Claude Code en este repositorio. Lee siempre los archivos reales antes de cambiar algo; aqui se resume como encaja todo y donde estan las trampas.

> **⚠️ REGLA DE ORO — TODO CAMBIO DEBE FUNCIONAR EN PRE Y EN PRODUCCION.**
> Cualquier cambio que se pida tiene que funcionar **igual** en `pre.hsdental.es` (preproduccion) y en `app.hsdental.es` / `hsdental.es` (produccion), **sin ajustes manuales por entorno**. El codigo debe ser **agnostico del entorno**, y hay que **hacer lo necesario** para que asi sea:
> - Detectar el entorno por host con `currentEnv()` (`pre.*` -> pre, resto -> prod, `localhost` -> local). **Nunca** hardcodear valores/URLs de un solo entorno.
> - URLs **relativas / mismo-origen** en el JS (nada de `https://app.hsdental.es/...` fijo).
> - Credenciales y BD **siempre** desde `config.secret.php`, por entorno (bloques `prod`/`pre`/`local`).
> - Rutas de archivos de pacientes **aisladas por clinica** (`uploads/pacientes/clinica{id}/...`).
> - El logo del PDF va en **base64 server-side** (no depende del host).
>
> Antes de dar por terminado cualquier cambio: **verifica que no rompe ni pre ni produccion** (ni local). Si algo necesita config especifica por entorno, se resuelve por `config.secret.php` o deteccion por host, jamas hardcodeando un solo entorno.

---

## 1. Resumen del proyecto y stack

**HS Dental** es el portal de una clinica dental con dos sedes (Alcorcon y Mostoles), alojado en un webspace de IONOS. Son **DOS aplicaciones PHP independientes** en el mismo hosting:

- **`app/`** — Aplicacion de gestion interna (panel). Login por clinica; gestiona citas, clientes/pacientes, tratamientos, pagos, piezas (odontograma), imagenes/PDF adjuntos, visitas y facturas. Genera PDFs de factura con dompdf.
- **`web/`** — Web publica (landing): pagina de marketing, formulario de contacto (PHPMailer/SMTP), banner de cookies (inactivo) y paginas legales.

**Stack:** PHP (sin framework) + MySQL 8.0 (InnoDB, utf8mb4) + JavaScript vanilla con **modulos ES nativos** (sin bundler, sin npm). Librerias de terceros por CDN/vendorizadas (SweetAlert2, FullCalendar, Notyf, RemixIcon, dompdf, PHPMailer). Hosting IONOS, despliegue por SFTP.

**Idioma del codigo:** espanol (con restos de ingles en nombres antiguos de columnas/funciones).

---

## 2. Arquitectura general

### Mapeo dominio -> carpeta (docroots)

| Dominio | Docroot | Carpeta repo |
|---|---|---|
| `app.hsdental.es` | `/app` | `app/` |
| `hsdental.es` (+ `www`) | `/web` | `web/` |
| `pre.hsdental.es` | `/pre/app` (replica) | `app/` desplegado bajo `/pre` |
| raiz webspace `/` | — | `config.secret.php` (FUERA de docroot) |

### Diagrama (texto)

```
                          Webspace IONOS
  /  (raiz, NO web-accesible)
  |-- config.secret.php          <- credenciales app/ (gitignored)
  |
  |-- /app  (app.hsdental.es)    APP DE GESTION
  |     index.php (DirectoryIndex via api/index.php)  -> elige clinica
  |     api/index.php  -> set $_SESSION['clinic_id']  -> api/login.php
  |     api/login.php  -> hash sha256 vs users        -> set logged_in -> index.html
  |     index.html (panel estatico)
  |        \-- js/*.js (modulos ES) --fetch credentials:include--> api/DB.php
  |     api/DB.php   -> guard auth (401) + CORS + CRUD + PDF facturas (dompdf)
  |     api/db_connect.php -> currentEnv() + getConnection() (BD por clinica)
  |
  |-- /web  (hsdental.es)        WEB PUBLICA
  |     index.html (landing) -> script.js
  |        \-- POST /api/contacto.php (JSON)
  |     api/contacto.php -> INSERT contactos + 2 emails (PHPMailer SMTP)
  |     api/db_connect_public.php -> getConnectionByClinic() [CREDENCIALES HARDCODEADAS]
  |
  |-- /pre  (pre.hsdental.es)    copia de preproduccion (replica /app y /web)

  MySQL: UNA BD POR CLINICA Y ENTORNO (no hay columna clinic_id en las tablas).
```

La **identidad de clinica nunca viaja en URL ni query** en `app/`: se guarda solo en `$_SESSION['clinic_id']` (1=Alcorcon, 2=Mostoles) y `db_connect.php` la usa server-side para elegir la BD.

---

## 3. Entornos y configuracion

### `currentEnv()` (deteccion por host)

En `app/api/db_connect.php`, lee `$_SERVER['SERVER_NAME']`:

- `localhost` / `127.0.0.1` -> `'local'`
- host que **empieza por `pre.`** -> `'pre'`
- cualquier otro (`app.hsdental.es`, `hsdental.es`) -> `'prod'`

El entorno **no se configura por variable ni archivo**: se deriva del host en runtime.

### `config.secret.php` (solo lo usa `app/`)

- Plantilla versionada **sin secretos**: `config.secret.example.php` (raiz).
- El real `config.secret.php` esta en la **raiz del proyecto, FUERA de los docroots, gitignored y NO web-accesible**.
- Se incluye con `require __DIR__ . '/../../config.secret.php'` (desde `app/api/` sube dos niveles a la raiz).
- Estructura:
  ```php
  return [
    'db' => [
      'prod'  => ['alcorcon' => [host,user,pass,db], 'mostoles' => [...]],
      'pre'   => ['alcorcon' => [...], 'mostoles' => [...]],
      'local' => [host,user,pass,db],   // PLANO, sin nivel de clinica
    ],
    'smtp' => ['host'=>'smtp.ionos.es', 'user'=>..., 'pass'=>..., 'port'=>587],
  ];
  ```
- **Nota de estructura:** `db['prod']`/`db['pre']` tienen nivel de clinica; `db['local']` es plano.

### `getConnection()` (seleccion de BD)

- En `'local'`: usa `db['local']` directo, sin exigir clinica.
- En `'pre'`/`'prod'`: exige `$_SESSION['clinic_id']`; mapea `[1=>'alcorcon', 2=>'mostoles']` y toma `db[$env][$clinicKey]`. Si no hay clinica seleccionada o la clinica no existe en ese entorno, hace `die(json_encode(["error"=>...]))`.
- Devuelve un `mysqli`. **Importante:** ese `die()` devuelve JSON crudo con HTTP 200 (no fija codigo de error), asi que el cliente puede recibir 200 con `{"error":...}`.

### BD por clinica / entorno

Una BD fisica por clinica, **mismo esquema en todas**. PRE es una copia independiente (`dbs15816600`) con **solo Alcorcon habilitada** por ahora. Si la sesion trae `clinic_id=2` en PRE -> `getConnection()` muere con "Clinica no disponible en este entorno (pre)".

---

## 4. La app de gestion (`app/`)

### Flujo de login (paginas PHP server-side, NO SPA)

1. **`app/.htaccess`**: `DirectoryIndex api/index.php` — la raiz del docroot ejecuta `api/index.php`, **no** `index.html`. (El `Redirect 301` esta comentado.)
2. **`app/api/index.php`**: con `?clinic=alcorcon|mostoles` setea `$_SESSION['clinic_id']` (1/2) y redirige a `api/login.php`. Sin parametro muestra dos botones de seleccion de clinica.
3. **`app/api/login.php`**: el usuario es **fijo segun clinica** (`alcrcnHS` para 1, `mstlsHS` para 2); solo pide contrasena. Compara `hash("sha256", $password) === trim($user["password"])` contra `users.password`. Si OK -> `$_SESSION['logged_in']=true`, `$_SESSION['user']=username` y redirige a `../index.html`. Inyecta `window.CLINIC` (`clinic1`/`clinic2`) — **pero esa variable NO es la fuente de verdad** de autorizacion ni de BD (eso es la sesion).
4. **`app/index.html`**: pantalla **Resumen** (dashboard), estatica (sin PHP, **sin guardia de login propia**). Carga `js/main.js` (marco comun) y `js/pages/dashboard.js` como modulos ES. Ver "Interfaz unica" mas abajo.

La proteccion real esta en la API: `DB.php` devuelve **401** si falta `logged_in` o `clinic_id`. `index.html` se sirve igual sin login, pero las cargas de datos fallan con 401; el Resumen lo muestra en cada bloque ("Tu sesion ha caducado" + enlace a `/`). No hay redireccion automatica al login, ni logout, ni expiracion gestionados aqui.

### Interfaz unica (rediseño 2026-11, rama `app/rediseno-ui`)

**Las dos clinicas comparten UNA sola interfaz**: no hay temas, rutas ni componentes por sede. La sede solo cambia los DATOS (BD de la sesion) y el nombre que se enseña, que sale de `Clinica.actual()` (sesion). Nunca meter `if (sede === ...)` en la UI. El diseño de referencia era un export de v0 (Next.js + Tailwind) con una sola pantalla; se TRADUJO a lo nuestro (tokens CSS + CSS propio + JS vanilla), sin React ni Tailwind. Su marca ("Neo Dent") era de ejemplo: la marca es HS Dental.
- **`css/base/tokens.css`**: fuente UNICA de colores, radios, sombras, tipografia y medidas del marco (`--hs-*`). Estilo nuevo = tokens, nunca un hex suelto. Acento azul acero `--hs-acento` (#477697). Velo de los modales: `--hs-velo`.
- **`css/base/base.css`**: reset, body, rejilla del marco y `.container`. Mantiene las variables ANTIGUAS (`--primary`, `--dark-gray`…) como **alias** de los tokens para que las paginas aun sin migrar tomen la paleta comun; los colores de ESTADO (citas/calendario/gabinetes) no se tocaron. Borrar los alias cuando no quede pagina que los use. Lleva `[hidden]{display:none !important}` global: lo que el JS oculta con `hidden` se oculta aunque su clase le de `display` (no añadir reglas `X[hidden]` sueltas).
- **`css/components/ui.css`** (lo importa base.css): piezas comunes `.boton` (`--primario/--secundario/--fantasma/--pequeno/--icono`), `.tarjeta` (`__cabecera/__titulo/__subtitulo/__cuerpo`), `.pastilla[data-estado]`, `.iniciales`, `.estado-vacio`, `.estado-error`, `.enlace`, `.solo-lector`, `.segmentado` (control segmentado: Mes/Semana/Dia, Cita/Bloquear, pestañas del Admin; la activa por `aria-current`/`aria-pressed`/`aria-selected`), el marco de ficha `.ficha` (`__volver`, `__cabecera`, `__intro`) y `.barra-acciones` (+`__aviso`): Cancelar/Guardar fija abajo en fichas de alta, presupuesto y factura; deja sitio a la burbuja de soporte y sube 34px con la marquesina de PRE. Tambien `.filtros` (fila de filtros sobre una lista: inventario, visitas; `__group`, `--ancho`, `--buscar`, `__check`, con los campos comunes `.form__label`/`.form__input`) y el **tema de SweetAlert2**, hecho con sus variables `--swal2-*` sobre `.swal2-container` y NO pisando el `background-color` de sus botones (Swal 11 aplica `confirmButtonColor` como esa misma variable en linea). Un Swal que necesite otro color pasa `confirmButtonColor: "var(--hs-peligro)"` (o `--hs-exito`), nunca un hex.
- **Marco comun** = `js/modules/components/AppShell.js` + `css/components/shell.css` (sustituyen a `SidebarNav.js`, `sidebar.css` y `header.css`). AppShell rellena el `<nav id="sidebar">` (grupos, seccion activa por URL, sede en cabecera y pie) y mete la **barra superior** (sede + fecha, buscador de pacientes = formulario GET a `clientes/control.html?search=`, hueco `#topbar-acciones` para la campana) al principio de `.wrapper`. Cada pagina solo declara `<nav class="sidebar" id="sidebar"></nav>` + `<div class="wrapper"><h1 class="page-title">Titulo</h1>…`. Menu: columna fija de 248px desde 1024px; por debajo, panel lateral con boton. Exporta `openSidebar/closeSidebar`, `marcarContador(clave, n)` (numero junto a una seccion) y `obtenerSede()` (una sola peticion de sede por pagina). `shell.css` importa `css/components/soporte.css`, el aspecto de la burbuja de soporte (`Soporte.js` ya no inyecta CSS); una pagina sin `main.js` que quiera la burbuja carga `soporte.css` ella misma (como la vista de gabinete). `pwa.js` (aviso de instalar) SI inyecta su CSS a proposito porque tambien va en el login y el selector de sede: usa `var(--hs-*, <color del login>)`, asi en el panel toma la paleta y en el login se ve como siempre.
- **Campana** (`Notificaciones.js`) va en la barra; sin barra, flota. Estilos en `shell.css` (ya no inyecta CSS propio). Otra pantalla la abre con `window.dispatchEvent(new CustomEvent("hs:abrir-avisos"))`.
- **Resumen** (`index.html` + `css/pages/dashboard.css` + `js/pages/dashboard.js` + `js/modules/components/Resumen.js`): una sola llamada `DB.getDashboard(fecha)` -> `GET DB.php?table=dashboard&fecha=AAAA-MM-DD` que hace los recuentos/sumas en SQL (antes se bajaban 4 tablas enteras). Indicadores (los de siempre del panel, sin cifras de dinero a peticion del usuario): Citas de hoy, Pendientes (de hoy en adelante), Clientes registrados y Solicitudes del portal (estas ultimas de `solicitudes.php`/`facturas_solicitudes.php`, con "Revisar" que abre la campana). Devuelve `pacientes{total,altas_mes}`, `citas{hoy,pendientes_hoy,pendientes}` (sin bloqueos), `agenda[]` (citas del dia con flag `bloqueo`) y `recientes[]` (5 pacientes por ultima visita o alta, con su deuda). `&solo=agenda` devuelve solo la agenda (para pasar de dia). La fecha la manda el navegador (dia LOCAL): no usar `toISOString()` para "hoy", da el dia anterior de madrugada. Helpers de formato en `js/modules/formato.js`. El boton "Nueva cita" abre `vista_diaria.html?nueva=1` (abre el formulario). Cada bloque pinta su propio error; ya no hay pantalla de carga a pantalla completa.
- **Tabla UNICA** (2026-11, a peticion del usuario: "un componente, usaremos siempre la misma"): `js/modules/components/Tabla.js` + `css/components/tabla.css`. TODAS las listas usan esta tabla (pacientes, citas, servicios, tratamientos, pagos, facturas, Admin, inventario, TAC, visitas); DataTables, `Datatables.js`, `TablaInventario.js`, `table.css` y las tablas propias de TAC y Visitas se quitaron. Escritorio: `<table>` con cabeceras que ordenan; movil (<768px): la misma tabla como tarjetas solo con CSS (titulo de cada dato desde `data-titulo`). Busca sin tildes ni mayusculas y palabra por palabra ("ana garcia" encuentra "Ana Maria Garcia"), ordena y pagina en memoria. Mientras carga o tras un `.error()`, buscar/ordenar/filtrar NO repinta (no tapa el error con "no hay registros"). Para cambiar una fila ya pintada se cambia su DATO (`tabla.filas`) y se llama a `.repintar()`, nunca su HTML; `tablaDe(boton)` (`tablas.js`) da la Tabla de un boton. API: `new Tabla(contenedor, {columnas, acciones, orden, porPagina, buscador, textoBusqueda, claseFila, alPintar, vacio, registro})` y `.datos()`, `.repintar()` (sin cambiar de pagina), `.filtro(fn)`, `.buscar()`, `.ordenar()`, `.cargando()`, `.error(html)`, `.resaltar(id)`. Columna: `{clave, titulo, tipo: texto|numero|dinero|fecha, celda(fila)->HTML ESCAPADO, texto, valor, ordenable, rol: principal|imagen|escritorio}`. Las columnas de cada entidad del panel estan en `js/modules/tablas.js` (`TABLAS` + `obtenerTabla(entidad, contenedor)`, que lee `?search=` de la URL); `showRecords`/`showRecordsP`/`showTreatmentsByClientId`/`getAppointments` (funciones.js) la usan y devuelven la Tabla. Los botones de accion llevan `table__btn--<accion>` como GANCHO de `setTableEventsListeners` (no como estilo). Una tabla dentro de un `.container` no suma su propio margen (`--tabla-margen`). Cabecera de lista: `.tarjeta.lista` + `.tarjeta__cabecera` o, dentro de un `.container`, `.lista__cabecera`.
- **Calendario de Citas** (Mes `calendario.html` + `Calendar.js` + metodos de calendario de `UI.js`; Semana `semana.html` + `WeekCalendar.js`; Dia `vista_diaria.html` + FullCalendar): mismo diseño que el Resumen, color de cada cita por ESTADO con `.color-estado[data-estado]` (pendiente->aviso, completada->exito, cancelada->peligro, bloqueado->neutro). Piezas comunes de las tres vistas en `css/components/calendar.css` (`.leyenda`, `.color-estado`, `.gabinete`; el `.segmentado` esta en `ui.css` y sus `<dialog>` son los comunes de `modal.css`); estilos de Mes y Semana en `css/pages/calendario.css`, con container queries sobre la tarjeta (no la ventana). Mes: maximo 3 citas por celda + "+N mas" (`CITAS_POR_DIA` en `UI.js` debe coincidir con el `nth-child(n+4)` del CSS); en movil cada cita es un punto. Semana: alto de hora y numero de horas los pasa `WeekCalendar.js` como variables CSS. Dia: `coloresEstado()` (vistaDiaria.js) devuelve tokens y el tema de FullCalendar va por sus variables `--fc-*`; la pagina carga `main.js` (campana + marquesina PRE). El rango del Mes y el "hoy" de la vista Dia usan dia LOCAL (`fechaISO`), no `toISOString()`. **Festivos** de la Comunidad de Madrid (2026-12): lista UNICA en `js/modules/festivos.js` (`festivo(iso)`, fechas de BOCM/BOE citadas en el archivo; los locales de Alcorcon/Mostoles NO van). Cada año hay que añadir a mano el del decreto nuevo (sale en otoño). Se pintan con `.calendar__day--festivo` (Mes), `.week__dayhead--festivo`/`.week__col--festivo` (Semana) y aviso `.aviso-festivo` + `.calendar--festivo` (Dia), estilos en `calendar.css`.
- **Presupuesto y factura** (2026-11, como el editor de presupuestos de jhon2/gestion): `pages/Presupuestos/presupuesto.html` + `js/pages/presupuestos/presupuesto.js` y `pages/facturas/facturas.html` + `js/modules/components/facturas.js`, con piezas comunes: `js/modules/components/LineasDocumento.js` (lineas editables: concepto con catalogo de `services` que rellena el precio, pieza, cantidad, precio, dto. %; rejilla en escritorio, tarjetas en movil; importes con coma; "1.200" son mil doscientos; `errores()` exige concepto, cantidad > 0 y precio en cada linea empezada, y un precio 0 escrito vale) y `css/components/documento.css` (secciones, totales, hoja A4 `.papel` y reglas de impresion; la barra fija es `.barra-acciones` de `ui.css`), cargados por `css/pages/documentos.css`. El presupuesto NO se guarda en BD (no hay tabla): se genera la hoja A4 y se imprime/guarda en PDF con el navegador; acepta `?paciente=<id>` (boton en la ficha del paciente). La factura sigue generandose en el servidor con `facturaHtml.js` (sin tocar) y descuento global.
- **Fichas y formularios** (2026-11):
  - **Fichas de alta/edicion** (pacientes, servicios, inventario: `pages/*/agregar.html`): `.ficha` + `form.ficha__form` con los campos en `.tarjeta` y rejilla `.ficha__campos` (1/2/4 columnas por container query; `.ficha__campo--doble/--completo`), asterisco automatico en los `data-required` y `.barra-acciones` al pie (`css/components/form.css`, via `css/pages/agregar.css`). Los ganchos de siempre siguen: `.form`, `.form__submit[data-action]`, `.container__heading` (el `h1`), `data-required`/`data-validate`. En edicion el titulo y el boton salen de `rotularEdicion(titulo)` (`js/modules/ficha.js`): `configureActionForm(store, "Editar paciente")` -> `UI.showFormEditMode(store, id, titulo)`; inventario la llama directamente.
  - **Ficha del paciente** (`clientes/historia-clinica.html`) y **del tratamiento** (`clientes/tratamientos.html`), con `css/pages/ficha.css`: cabecera con iniciales y acciones ("Nuevo presupuesto" -> `presupuesto.html?paciente=<id>`, "Programar cita"), rejilla de datos `.datos`/`.dato`, pestañas accesibles `.pestanas` (flechas, `aria-selected`, `?tab=solicitudes`), lista de solicitudes, odontograma con color por ESTADO de la pieza (`.diente[data-estado]` pendiente->peligro, completada->exito; fila inferior 48…41 | 31…38), adjunto PDF y galeria. El selector de fecha/hora (`SelectorCita.js`) usa el modal comun y su CSS esta en `css/components/selectorCita.css`.
  - **Modales** (`modal.css`): tarjeta como `.tarjeta`, cabecera y pie fijos (solo hace scroll `.modal__body`), `.modal__container--ancho` para formularios grandes, velo a pantalla completa tambien con `showModal()`, burbuja de soporte oculta mientras hay un modal abierto. **Con `showModal()` el `<dialog>` va a la capa superior y tapa los avisos de Swal**: un modal que lanza Swal mientras esta abierto se abre con `show()`.
  - **Admin** (`admin/panel_facturas.php`, `login_facturas.php`): `css/pages/admin.css`, pestañas `.segmentado`, listas en `.tarjeta.lista`, modal "Registrar pago" y acceso en tarjeta.
- **Vista de gabinete** (`client/vista-consultorio.html` + `css/pages/consultorio.css`, "Panel Médico"): pantalla interna FIJA de 800x470 para la pantalla pequeña del gabinete. NO carga `main.js` ni `base.css` (su `body` y su rejilla son los del marco con menu): `consultorio.css` importa tokens, `ui.css`, `modal.css` y `soporte.css` y repone fuente, fondo y foco. Sus modales son `<div class="modal">` que el JS abre y cierra con `style.display` (no `<dialog>`); con uno abierto se oculta la burbuja de soporte. Deudas conocidas: el modal ampliado del plan copia casillas con los mismos ids (marcarlas cambia las de detras) y "Dar Citas" no hace nada.
- **Velocidad** (2026-12): cache y compresion viven en `app/.htaccess`. CSS/JS/imagenes del panel: `max-age=300, stale-while-revalidate=28800` (5 min sin preguntar; hasta 8 h se usa lo guardado y se comprueba por detras; pasadas 8 h se pregunta antes). HTML: `max-age=3600`, aparte, porque Chrome NO aplica `stale-while-revalidate` a la pagina que se abre (medido: con 5 min, abrir una pantalla tras una pausa esperaba ~1 s al servidor). Consecuencia: tras un despliegue en horario de clinica se puede ver lo anterior (el HTML hasta 1 h; F5 lo pone al dia), asi que mejor desplegar con la clinica cerrada. Antes no habia `Cache-Control` y cada despliegue obligaba a revalidar ~35 archivos por pantalla (los datos tardaban 3-4 veces mas). `/uploads/` queda fuera (pacientes) y los `.php` ponen su `no-store`. `FileETag None` es necesario: con gzip Apache cambia el ETag y nunca daria 304. `AppShell.js` precarga (`speculationrules`, solo `prefetch`) la pagina del menu que se va a pulsar; NO usar `prerender`: ejecuta la pagina y podria enseñar citas antiguas. Probado y descartado: anunciar los modulos con `Link: rel=modulepreload` (gana 0,2-0,3 s solo en la primera vista del dia y obliga a mantener la lista a mano).
- **Pendiente** del diseño nuevo: convendria subir a `ui.css` `.leyenda` y `.color-estado` (igual que `.agenda__cita[data-estado]` del Resumen). El visor TAC mantiene su tema oscuro (y los colores de sus lienzos) a proposito. El login y el selector de sede NO se tocan por ahora.

### API servidor: `app/api/DB.php`

Unico endpoint REST del panel. Un solo script PHP que enruta por `?table=<tabla>` y metodo HTTP con **dos switch anidados** (metodo -> tabla). Siempre responde JSON.

- **Guard de auth:** `if (empty($_SESSION['logged_in']) || empty($_SESSION['clinic_id']))` -> 401 y exit.
- **CORS:** allowlist `['https://app.hsdental.es','https://pre.hsdental.es']`; si el Origin no esta, cae por defecto a `https://app.hsdental.es`. `Allow-Credentials: true`. Un dominio/subdominio nuevo requiere actualizar `$allowedOrigins`.
- **Entrada:** `$table`, `$id`, `$start`, `$end` (lineas ~26-29); filtros extra (`client_id`, `treatment_id`, `tratamiento_id`) ad-hoc desde `$_GET`. El body POST/PUT se lee con `json_decode(file_get_contents("php://input"))`, **excepto** `table=images` (POST multipart `$_POST`+`$_FILES`) y `table=facturas` (POST lee `$_POST`: `nombre_paciente`, `html`).
- **Metodos:** POST (crear), GET (leer), PUT (actualizar, requiere `?id`), DELETE (borrar, requiere `?id`), OPTIONS (204 preflight), default (405).
- **PUT dinamico:** construye el `UPDATE` solo con las columnas presentes en el body; los casos sencillos comparten un bloque comun al final que responde `{"success", "rows_affected"}`.
- **Transacciones** (`begin_transaction`/`commit`/`rollback`): `payments` (crear/editar/borrar recalcula el tratamiento) y `treatments` DELETE (cascada manual: pieces, payments, imagenes BD + ficheros + carpeta).
- **Estado del tratamiento** (derivado de la deuda, logica DUPLICADA en POST/PUT/DELETE de payments): `deuda==0 -> 'pagado'`, `monto_pagado==0 -> 'pendiente'`, si no `'parcial'`.
- **Ficheros de paciente:** `uploads/pacientes/<client_id>/<treatment_id>/`; ids sanitizados con `preg_replace('/[^a-zA-Z0-9_\-.]/','',...)`.

**Inventario** (`table=inventario` + `table=inventario_foto`): CRUD normal por JSON para el elemento, y un endpoint **aparte** para la foto porque necesita el id del elemento y viaja como multipart. `POST inventario_foto` (campos `inventario_id` + `file`) sube/reemplaza la foto y borra la anterior solo si la nueva cuaja; `DELETE inventario_foto&id=<id del elemento>` quita solo la foto. A diferencia de `images`, aqui **si** hay validacion real del contenido (`getimagesize`, whitelist JPG/PNG/WEBP, 8 MB) y el nombre original del fichero se descarta. Las fotos van a `uploads/inventario/clinica{id}/`, aisladas por sede, y el `.htaccess` que desactiva PHP en esa carpeta lo escribe el propio `DB.php` al crearla (uploads/ no esta en git, asi que no se puede versionar). En el cliente, la captura de foto es `app/js/modules/components/FotoCaptura.js` (camara via getUserMedia con respaldo a selector de archivo; redimensiona a 1280px y recomprime a JPEG antes de subir) y los catalogos (categorias/unidades/estados) viven SOLO en `app/js/modules/components/inventario.js`.

**Listado del inventario**: usa la tabla comun (`Tabla.js`, ver "Interfaz unica"), que en el movil se ve como tarjetas (el inventario se usa telefono en mano, en el almacen). El buscador y los filtros (categoria, bajo minimo, orden) son los de la pagina (`inventario/control.js`): buscan tambien por codigo y marca, que no se ven en la lista. Si tocas ese listado, comprueba movil y escritorio.

**Los `<dialog>` de esta seccion necesitan `margin: auto` explicito** (`inventario.css`): el navegador centra los modales con ese margin, pero el reset de `base.css` (`* { margin: 0 }`) se lo quita y se quedan pegados arriba. Cualquier `<dialog>` nuevo tiene el mismo problema.

**Escaneo de codigos (inventario):** `GET table=inventario&codigo=<texto>` devuelve el elemento o **404** si ese codigo no esta asignado (el 404 no es un fallo: el cliente lo usa para ofrecer asignarlo). `codigo` es UNIQUE y nullable; POST/PUT responden **409** si el codigo ya lo tiene otro elemento (`codigoInventarioEnUso()` lo comprueba antes para poder dar un mensaje claro; el indice UNIQUE es el respaldo real). En el cliente: `app/js/modules/components/Escaner.js` (modal con camara, deteccion automatica, + input, que es por donde entra la pistola lectora USB, que teclea el codigo y pulsa Enter) y `app/js/modules/components/CodigoQR.js` (genera codigos propios `HSD-XXXXXXXX` y su etiqueta QR imprimible, con qrcode-generator, **global por `<script>` CDN** como Swal). El modal de stock (`ModalStock.js`) lo comparten el boton de la tabla y el escaneo: misma pantalla por las dos vias.

**El escaner decodifica a RESOLUCION NATIVA y esto NO se puede tocar.** `Escaner.js` tiene su propio bucle: `getUserMedia` -> `<video>` -> lienzo a `video.videoWidth` -> decodificador. **Antes usaba html5-qrcode y NO leia codigos de barras**: esa libreria decodifica sobre un lienzo del tamano CSS del `<video>` (~343 px en un movil), y un EAN-13 son 95 barras -> menos de 2 px por barra. Medido con un EAN-13 real sobre 1280x720: a resolucion nativa se lee aunque el codigo ocupe el **15%** del ancho; reducido a 343 px hace falta el **40-60%**. Por eso leia QR (mas redundantes) pero no barras. **No volver a html5-qrcode ni atar el decodificado al tamano en pantalla del visor.** Decodificador: `BarcodeDetector` nativo si existe (en Chrome de Android **es ML Kit** por debajo); si no --Safari/iOS **no lo tiene**--, ZBar en WebAssembly (`@undecaf/zbar-wasm`, import dinamico desde CDN, lee QR y barras). ML Kit **no es instalable aqui**: es un SDK nativo Android/iOS, no existe para navegador.

**Seccion TAC (visor CBCT/DICOM, 2026-10-13, rama `app/featureTAC`)**: `app/pages/tac/control.html` (listado + boton "Anadir TAC") y `visor.html?id=N` (axial/coronal/sagital + 3D). **Uso previsto: CONSULTA, no diagnostico** (el diagnostico se hace en Romexis; aviso visible en el visor) — no presentar herramientas como clinicas sin revisar antes el MDR. **Solo ordenador**: la condicion `(min-width:1024px) and (hover:hover) and (pointer:fine)` vive en TRES sitios que deben coincidir: `esEscritorio()` en `tac/utilidades.js`, `tac.css` (aviso en movil/tablet) y `shell.css` (`.sidebar__item--escritorio`, item con `soloEscritorio:true` en `AppShell.js`).
- **Todo el trabajo pesado es en el navegador; el servidor solo guarda y controla acceso.** `app/api/tac.php` (endpoint aparte, patron de `solicitudes.php`, porque sirve binarios y `DB.php` fuerza JSON) NUNCA descomprime ni interpreta el zip. Flujo de subida: el navegador analiza el zip (`lectorDicom.worker.js`), y si trae algo mas que la serie (DICOMDIR, txt, visor de Romexis...) lo reempaqueta solo con ella; calcula sha256; sube por trozos (`iniciar` -> `trozo&offset=` -> `finalizar`, que comprueba tamano + firma `PK` + sha256). **El tamano del trozo lo decide el servidor** con `post_max_size` (distinto en local/pre/prod) y se lo dice al cliente en `iniciar`. La descarga del visor es por tramos de 16 MB con `Range` (cada peticion corta, lejos del timeout de 60 s del proxy de IONOS). Subidas abandonadas (`estado='subiendo'` > 1 dia) se limpian al listar.
- **Ficheros:** `uploads/pacientes/clinica{id}/<client_id>/tac/<id>.zip`. La ruta NO se guarda en BD (se calcula). `tac.php` escribe en cada `tac/` un `.htaccess` con `Require all denied` -> el acceso directo da 403 y la UNICA via de lectura es `?accion=archivo` con sesion. Al borrar un paciente, `DB.php` ya borra su carpeta (tac/ incluida) y la FK `ON DELETE CASCADE` se lleva los registros. (Ojo: los adjuntos de `images` SIGUEN sirviendose estaticos sin sesion — no copiar ese patron.)
- **Envio desde centros de radiologia externos (2026-10-15)**: pagina PUBLICA `app/pages/tac/enviar.html?k=<token>` (sin `main.js`: ni menu ni campana) -> `app/api/tac_externo.php`. Hace falta el enlace (token de 256 bits) **Y** una contrasena; los dos se gestionan en TAC -> "Enlace centros" (`ModalEnlaceTAC.js`; regenerar invalida al momento el enlace y las sesiones abiertas). Es **UNO para las dos sedes** (el centro elige la clinica), asi que su config NO va en la BD de una clinica: vive en `uploads/privado/tac_enlace.json` (token + `password_hash`, por entorno, con `.htaccess` deny). Sesion PROPIA (cookie `HSTACENVIO`, path `/api/tac_externo.php`, HttpOnly, SameSite=Strict, 4 h) que NUNCA da acceso a `DB.php`; limite de 8 contrasenas fallidas/IP en 15 min (`uploads/privado/tac_intentos.json`). Desde ahi SOLO se puede subir (ninguna accion devuelve datos de la clinica, ni siquiera si el nombre coincidio con un paciente). Los ids que ve el centro son `"sede-id"`. **Asignacion**: `buscarPaciente()` (`tac_comun.php`) asigna solo si el nombre escrito casa con UN unico paciente (todas las palabras del nombre mas corto, minimo 2); si no, `client_id=NULL` y el zip espera en `uploads/pacientes/clinica{id}/sin_asignar/tac/` hasta que la clinica lo asigna (`accion=asignar` MUEVE el fichero a la carpeta del paciente). Aviso: correo al administrador (`config.secret.php` `avisos.tac`, por defecto `hsdental00@gmail.com`; **en local NO se envia**, solo `error_log`) + campana del panel (`Notificaciones.js` -> `tac.php?accion=avisos`, columna `visto`; abrir el visor o asignar lo marca visto). Lo comun a los dos endpoints esta en `app/api/tac_comun.php`; en el front, `SelectorEstudio.js` (carpeta o .zip, por boton o arrastrando) y `BuscadorPacientes.js` los comparten el modal del panel, la asignacion y la pagina publica.
- **Lector DICOM** (`tac/lectorDicom.worker.js`, worker CLASICO para cargar fflate 0.8.2 y dicom-parser 1.8.21 por `importScripts` desde CDN): ordena los cortes por `ImagePositionPatient` proyectada sobre la normal (nunca por nombre ni `InstanceNumber`), normaliza la orientacion de estudios axiales (anterior arriba, derecha del paciente a la izquierda), aplica `RescaleSlope/Intercept` y monta Int16 (Float32 si no cabe). Solo formatos SIN comprimir (Implicit/Explicit VR LE y Deflated); uno comprimido (JPEG/J2K) da un error que dice el UID de la sintaxis — si Romexis exportara asi, hay que anadir decodificadores. Admite multi-frame (Enhanced CT) por grupos funcionales.
- **Los grises de un CBCT NO son HU calibradas**: los umbrales de hueso/dientes del 3D no son fijos, salen del histograma de cada estudio (Otsu en cascada: aire | blando | hueso | esmalte/metal) y el usuario los ajusta con el slider. No "arreglarlo" con umbrales HU fijos.
- **3D**: vtk.js **37.3.1** como global (`<script defer>` solo en `visor.html`), volume rendering sobre un volumen REDUCIDO a <=320 por eje (las vistas 2D usan el completo). En vtk.js 37 `setPreferSizeOverAccuracy` esta en la propiedad del volumen, no en el mapper (si se llama en el mapper lanza error). Si vtk no carga o no hay WebGL2, el panel 3D muestra un aviso y los cortes siguen funcionando.
- **Visor en modo "estacion de trabajo" (2026-10-19)**: `visor.html` es oscuro y ocupa toda la ventana, SIN menu ni cabecera del panel: NO carga `main.js` (ni sidebar, ni campana, ni soporte), solo `entorno.js` para la marquesina de PRE (el CSS deja 34 px abajo con `body:has(#pre-env-banner)`). Como el `body` del panel es una rejilla con la columna del menu, `.tac-estacion` lo pone en `display:block`. Tokens oscuros propios `--est-*` en `tac.css` (seccion "Visor: estacion de trabajo"); el resto del panel no cambia. Barra superior (paciente, datos, aviso "Solo consulta", contraste por NOMBRE —un CBCT no da HU—, invertir, disposicion, captura PNG, ayuda, pantalla completa) + carril de herramientas a la izquierda (navegar, distancia, angulo, valor de gris, curva) + disposiciones `2x2` / `1+3` / `1x1` / `panoramica` por `data-disposicion` en `#area`. Atajos de teclado y ayuda en un `<dialog>` (tabla de atajos en `visor.html`; si cambias uno en `visor.js`, cambialo alli). Las descripciones de los botones van en `data-tip` (NO `title`: la del navegador tarda y no se puede estilar) y su nombre accesible en `aria-label`. La panoramica no se calcula mientras esta oculta (`Panoramica.mostrar()` al cambiar de disposicion) y con rueda/arrastre hace una pasada rapida y luego la completa.
- **Vistas 2D**: base comun `VistaLienzo.js` (encuadre en mm, zoom/desplazar, rotulos HTML en las esquinas, letras de orientacion ancladas a la imagen, barra de escala, medidas distancia/angulo/valor de gris seleccionables y movibles, captura PNG con los rotulos). `VistaCorte.js` (axial/coronal/sagital, con barra vertical de cortes) y `VistaReconstruida.js` (panoramica/transversales) solo dicen como es su imagen. Las medidas van ligadas al corte en que se hicieron (`claveCorte()`).
- **Panoramica** (`Panoramica.js`): curva dibujada en el axial (Catmull-Rom centripeta, remuestreo a paso = voxel), normal hacia vestibular por el signo del area del poligono curva+cuerda, panoramica = media a lo largo de la normal en el grosor elegido (rueda = mover la capa), 5 transversales de 40 mm perpendiculares a la curva. La curva se guarda en `localStorage` con clave `hsdental-tac-curva-<sha256 del estudio>` (sha256 y no id: el id se repite entre las BD de las dos clinicas); solo coordenadas de voxel, sin datos del paciente. Las distancias HORIZONTALES de la panoramica son aproximadas (lo dice la ayuda).
- Si tocas los modulos/worker y en PRE no ves el cambio a la primera: es la cache HTTP (ver "Velocidad" en la interfaz unica), no el service worker (`sw.js` no cachea JS). Recarga otra vez o fuerza la recarga. En localhost se pregunta siempre.

**Generacion de PDF de facturas** (POST `table=facturas`, ~lineas 425-484): prefijo de numero leyendo `users.username` de `id=1` (`mstlsHS`->`M`, `alcrcnHS`->`A`, si no `GEN`); `numero_factura = MAX+1`. Crea `uploads/facturas/factura_HSD-<inicial>-<numero>.pdf`. Dompdf con `isRemoteEnabled=true`, A4 portrait. **Inyeccion del logo en base64** (lineas ~456-466): lee `assets/images/logoCompleto.jpg` de disco, lo codifica como `data:image/jpeg;base64,...` y con `preg_replace_callback` sustituye cualquier `src="...logoCompleto.jpg"` del HTML. Asi dompdf (que renderiza en servidor sin base href ni red) no depende del host. Registra en `facturas` y responde `{"success":true,"numero","ruta"}`.

**Formas de respuesta JSON (NO hay envoltura unica):**
- Listados GET -> array plano.
- GET por id -> objeto (o `(object)[]` vacio).
- `visits` -> **siempre** `{"data": ...}`.
- `facturas` GET -> `{"success":true,"facturas":[...],"ultimoNumero":n}`.
- Creaciones POST -> `{"success":true,"id":...}`.
- PUT/DELETE -> `{"success":true,"rows_affected":n}`.
- Errores -> HTTP 4xx/5xx + `{"error":"..."}`.

### Frontend JS (`app/js/**`)

- Cada HTML carga `<script src="/js/main.js" type="module">` + un script de pagina `type=module`. Rutas absolutas `/js/...` funcionan porque el docroot es `/app`.
- **`main.js`**: importa (efecto) el marco comun `AppShell.js`, `Soporte.js`, `Notificaciones.js` y `entorno.js`.
- **`modules/classes/DB_API.js`**: clase `DB` singleton (`export default new DB()`). `baseUrl='/api/DB.php'`, todas las llamadas con `credentials:'include'`. CRUD generico: `getRecords`, `getRecord`, `addRegister` (POST JSON), `editRecord` (PUT JSON), `deleteRecord`. Helpers: `getRecordsP` (anade `&treatment_id` para payments, `&tratamiento_id` para images), `getAppointmentsBetween([desde, hasta])` (citas de un rango; el calendario NUNCA pide `getRecords("appointments")`, que trae toda la historia), `getTreatmentsByClientId`, `getPiecesByTreatmentId`, `getPaymentsByTreatmentId`, `getVisitsByClientId`, `createPiece`, `uploadFile` (multipart), `updateState`/`updateMedico`. `_normalizeDateRecord` convierte `'YYYY-MM-DD HH:MM:SS'` -> `'YYYY-MM-DDTHH:MM'` (datetime-local). **Casi toda la red pasa por esta clase** (excepciones: `facturas.js` y `panel-admin.js` hacen fetch directo).
- **`modules/classes/UI.js`**: singleton, manipulacion del DOM (formularios, modales, render del calendario mensual).
- **`modules/funciones.js`**: orquestador. Validacion (`validateForm`/`sendForm`, config en `variables.js`: `required`, `phone` regex `/^\d{7,12}$/`), `checkFormAction` (create/edit segun `dataset.action` y `?id`), `getFormData`, carga de tablas, `setTableEventsListeners` (delegacion por clases CSS de botones), helpers de fecha, comprobante de pago.
- **`modules/selectores.js`**: `querySelector` ejecutados **al importar**; en paginas sin ese elemento la export es `null`.
- **Componentes** (`modules/components/`): `Tabla.js` (tabla unica, ver "Interfaz unica"), `Calendar.js` (calendario mensual propio, NO FullCalendar), `Modal.js` (`<dialog>` nativos + clase `closing`), `SelectorCita.js` (fecha y hora de una cita), `AppShell.js` (marco comun), `Resumen.js` (bloques del Resumen), `Alert.js` (wrapper Swal), `Toast.js` (Notyf), `facturas.js` (pantalla de factura), `LineasDocumento.js` (lineas de presupuesto/factura).
- **Librerias de terceros como GLOBALES** (no import): `Swal`, `FullCalendar`, `Notyf`. (jQuery/DataTables ya no se cargan.) El codigo asume que ya estan cargadas por `<script>`/CDN.
- **Odontograma:** numeracion FDI; `piece_status` 1 = afectado/pendiente (rojo), 0 = completado (verde); `tooth_number='General'` aplica a todas las piezas. En el detalle (`tratamientos.html`/`tratamientos.js`) los dientes del tratamiento son clicables para alternar pendiente<->completada (llama a `PUT pieces` con `piece_status`).
- **Editar tratamiento:** el modal de `historia-clinica.html` sirve para crear Y editar (boton lapiz `table__btn--edit-treatment` en la fila). En edicion (`historia-clinica.js`, funcion `openEditTreatment`/`guardarEdicionTratamiento`): se editan tipo, observaciones, precio y piezas; el **abonado NO se edita** (solo lectura, se gestiona desde pagos) y la `deuda`/`estado` se recalculan sobre el abonado existente. Las piezas se reconcilian por diff (`reconcilePiezas`), conservando el estado de las que se mantienen; borra piezas via `DELETE table=pieces&id=` (endpoint anadido, borrado individual).

### Modelo de datos (MySQL, 11 tablas, InnoDB / utf8mb4_general_ci)

PK siempre `id` int AUTO_INCREMENT. Importes en `decimal(10,2)`. Volcado de referencia: `db5017933701_hosting-data_io.sql` (dump phpMyAdmin idempotente: `USE dbs15816600`, `FOREIGN_KEY_CHECKS=0`, `DROP TABLE IF EXISTS`).

Nucleo relacional: **`clients` (1) -> `treatments` (N) -> `payments`/`pieces`/`images`/`visits`**.

| Tabla | Notas clave |
|---|---|
| `appointments` | `cliente` (texto libre, **NO** FK), `estado` (Pendiente/Completada/Cancelada), `fecha` datetime, `medico` (med1/med2), `servicio`. **Sin FKs.** |
| `clients` | `nombre`, `email`, `telefono`, `Deuda` **varchar(10)** default `'No'` (flag textual, NO importe), `Alta`, `alergias`, `edad`. |
| `contactos` | Web publica. `clinic` **varchar** (unica tabla con noción de clinica embebida), `created_at`. Sin FKs. |
| `facturas` | `numero_factura` int UNIQUE correlativo por BD, `nombre_paciente`, `fecha`, `ruta` (al PDF). Sin FKs. |
| `images` | `tratamiento_id` (en **espanol**), `ruta`, `tipo` enum(imagen,pdf), `fecha_subida`, `nombre_original`. FK -> treatments CASCADE. |
| `inventario` | Elementos clinicos (material/instrumental). `nombre`, `codigo` (UNIQUE, nullable: EAN de fabrica o codigo propio HSD-XXXXXXXX), `categoria`, `stock`/`stock_minimo`/`unidad`, `ubicacion`, `proveedor`, `precio`, `caducidad` date, `estado` enum(operativo,revision,baja), `foto` (ruta), `notas`, `fecha_alta`, `fecha_actualizacion`. Sin FKs. Creada por `db/migrations/002`; `codigo` lo anade la `003`. |
| `payments` | `client_id`, `treatment_id`, `monto`, `fecha_pago`, `metodo_pago`, `notas`. FKs -> clients y treatments, **CASCADE**. |
| `pieces` | `treatment_id`, `tooth_number` varchar, `piece_status` tinyint. FK -> treatments CASCADE. |
| `services` | `descripcion`, `nombre`, `precio`. Catalogo (casi vacio en el dump). |
| `tac_estudios` | Estudios TAC/CBCT (seccion TAC). `client_id` (FK -> clients **CASCADE**; NULL = enviado de fuera y sin asignar), `paciente_nombre`/`origen`(panel,externo)/`centro`/`notas`/`visto` (migracion 011), `descripcion`, `fecha_estudio`, `equipo`, `cortes`/`ancho`/`alto`, `voxel_x/y/z`, `tamano`, `sha256`, `estado` enum(subiendo,listo), `subido_por`, `fecha_subida`. Sin columna de ruta (la calcula `tac.php`). Creada por `db/migrations/010`. |
| `treatments` | `client_id`, `diagnostico`, `observaciones`, `monto_total`, `monto_pagado`, `deuda`, `estado` enum(pendiente,pagado,parcial), fechas. FK -> clients CASCADE. |
| `users` | `username` UNIQUE, `password` (SHA-256 hex, 64 chars), `role`. **Por BD/clinica** (sin tabla compartida). |
| `visits` | `client_id`, `treatment_id`, `fecha`, `doctor`, `pago_de_visita`, `observaciones`. FKs -> clients y treatments **SIN cascade**. |

**FKs con CASCADE:** treatments->clients, payments->clients, payments->treatments, pieces->treatments, images->treatments.
**FKs SIN cascade:** visits->clients, visits->treatments.

**Columnas de fecha por tabla (cuidado al ordenar/filtrar):** appointments `fecha`, payments `fecha_pago`, images `fecha_subida`, visits `fecha`.

---

## 5. La web publica (`web/`)

Landing estatica de una pagina (`web/index.html` + `web/styles.css` + `web/script.js`), sin framework ni build. Unica parte dinamica: el **formulario de contacto**.

**Flujo del formulario:**
1. `#contact-form` en `index.html` (campos `name`, `email`, `clinic` select `mostoles|alcorcon`, `phone`, `service`, `message`, checkbox `#privacy`).
2. `script.js` `initContactForm()`: valida en cliente y hace `fetch('/api/contacto.php', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(...)})` — **URL relativa, mismo-origen**. Considera exito si `result.success` O `result.guardado_bd`. Los errores solo se loguean en consola.
3. `web/api/contacto.php`: CORS abierto (`Access-Control-Allow-Origin: *`), valida JSON, `INSERT` preparado en `contactos`, y envia 2 emails (admin `hsdental00@gmail.com` + confirmacion al usuario) con `sendEmail()` via **PHPMailer/SMTP IONOS** (`smtp.ionos.es:587`, STARTTLS, `From: avisos@hsdental.es`). Responde `{success:true}` o `{success:false, guardado_bd:true, email_errors:{...}}`.
4. `web/api/db_connect_public.php`: `getConnectionByClinic($clinic)` con credenciales **HARDCODEADAS** por clinica (mostoles=`dbs14654471`, alcorcon=`dbs14273934`). Normaliza el nombre (minusculas + sin tildes), fija utf8mb4. **NO usa `config.secret.php` ni `currentEnv()`** — asimetria importante con `app/`.

`web/cookie-banner.js` **ya esta enlazado y activo en `web/index.html`** (banner de cookies propio, conforme LSSI-CE/RGPD y guia AEPD). Categorias: Necesarias (siempre) / Analisis (Google Analytics) / Google Maps, alineadas con `pages/politica-cookies.html`. Puntos clave del diseno: (1) los iframes de Google Maps **no cargan hasta el consentimiento** — el `src` viaja en `data-src` + `data-cookieconsent="google-maps"` y el iframe arranca con `hidden`; mientras tanto se muestra un placeholder (`.clinic-map__placeholder`, estilos en `styles.css`) con boton "Cargar mapa" (`[data-accept-maps]` = consentir solo mapas); (2) botones **Aceptar y Rechazar con el mismo peso visual** (requisito AEPD de igualdad); (3) el consentimiento se guarda en `localStorage` (`hsdental_cookie_consent`) y **caduca a los 365 dias**; (4) se puede reabrir/retirar desde el enlace **"Configuracion de cookies"** del footer (`#open-cookie-settings` -> `window.HSDentalCookies.openSettings()`). El banner inyecta sus propios estilos (autonomo) y usa Montserrat para armonizar con el sitio. Solo esta en `index.html` (las paginas legales de `web/pages/` no instalan cookies no necesarias, asi que no lo necesitan). Paginas legales en `web/pages/` (politica-cookies, politica-privacidad, aviso-legal, terminos-uso).

---

## 6. Despliegue

### Automatico: GitHub Actions (2026-07-12)

- `.github/workflows/deploy-pre.yml`: push a la rama **`preproduccion`** -> sube por SFTP a `/pre` (pre.hsdental.es).
- `.github/workflows/deploy-prod.yml`: push a la rama **`master`** -> sube por SFTP a `/` (produccion), **sin paso de aprobacion manual** (deliberado, replica el flujo que ya usaba el equipo).
- Ambos usan la action `wlixcc/SFTP-Deploy-Action`, con **`delete_remote_files: false` siempre** — critico, porque `uploads/pacientes`, `uploads/facturas` y `config.secret.php` viven SOLO en el servidor (no estan en git); un deploy que borre antes de subir se los llevaria por delante.
- Secrets necesarios en GitHub (`Settings -> Secrets and variables -> Actions`, los añade quien tenga acceso al repo, nunca se escriben en el codigo): `SFTP_HOST`, `SFTP_USERNAME`, `SFTP_PASSWORD`.
- El runner de GitHub Actions solo tiene lo que esta en git (via `actions/checkout`) — a diferencia del SFTP local de VS Code, aqui no hay riesgo de subir sin querer el dump de pacientes o `config.secret.php` local, porque ni siquiera estan en el checkout.

### Manual: SFTP local (`.vscode/sftp.json`, extension vscode-sftp)

Sigue disponible para trabajar suelto sin depender de un push, pero el flujo principal ahora es el de GitHub Actions de arriba.

- Host `access-5017879741.webspace-host.com`, sftp, puerto 22, usuario `a1405365`. **Contrasena en claro** en el archivo (gitignored, pero existe en disco).
- `defaultProfile: 'pre'`.
- Perfil **`pre`**: `remotePath '/pre'`, **`uploadOnSave: true`** (cada guardado sube a preproduccion).
- Perfil **`produccion`**: `remotePath '/'`, `uploadOnSave: false` (subida manual y deliberada).
- `ignore`: `.vscode`, `.git`, `app/uploads`, `appWeb.zip`, `*.log`, `*.sql`, `config.secret.php` (las dos ultimas añadidas el 2026-07-12).

### Ramas git y flujo

- `master` = produccion (push -> deploy automatico).
- `preproduccion` = rama de trabajo que despliega a PRE (push -> deploy automatico). Creada el 2026-07-12 a partir de `developer`.
- `developer` sigue existiendo en el remoto sin borrar (decision pendiente del usuario); no tiene ningun workflow de deploy enganchado, un push ahi no hace nada por si solo.
- Flujo: trabajar en **`preproduccion`** -> push -> GitHub Actions sube a `pre.hsdental.es` -> validar en PRE -> merge `preproduccion` a `master` -> push -> GitHub Actions sube a produccion automaticamente.

`.gitignore` excluye: `.vscode/sftp.json`, `config.secret.php`, `app/uploads`, `*.log`, `*.sql` (con excepcion de `db/migrations/*.sql`), `appWeb.zip`.

---

## 7. Convenciones importantes

- **RESPETAR LA ARMONIA VISUAL Y NO ROMPER LO CONECTADO.** Antes de tocar estilos o UI, haz el cambio MINIMO que pide el usuario y nada mas: si piden cambiar un color, cambia ese color, no rediseñes ni recolorees sistemas enteros. Manten la paleta, tipografia y espaciado ya existentes (armonia). Los colores/clases suelen estar CONECTADOS a la logica: p.ej. las citas del calendario se pintan por ESTADO (`appointment__pendiente/completada/cancelada` desde `UI.js`), no por otra cosa; cambiarlas rompe ese vinculo. Revisa siempre qué JS/CSS depende de una clase o color antes de modificarlo, y no toques comportamientos que el usuario no pidió cambiar.
- **Identidad de clinica = `$_SESSION['clinic_id']`** (1=Alcorcon, 2=Mostoles) en `app/`. Nunca en URL/query. En `web/` la clinica la decide el campo `clinic` del formulario.
- **URLs SIEMPRE relativas / absolutas-de-raiz (mismo-origen)** en el JS, para funcionar igual en local/pre/prod sin cambios.
- **Prioriza REUTILIZAR y CLEAN CODE (DRY):** antes de escribir algo nuevo, comprueba si ya existe un componente/funcion que lo haga y reutilizalo; no dupliques datos ni logica. Ejemplo canonico: los datos y la deteccion de clinica viven en UN solo sitio, `app/js/modules/components/clinica.js` (`window.Clinica`) — usalo (`Clinica.actual()` para la clinica de la sesion, `Clinica.DATOS` para los datos fiscales), no reimplementes datos de clinica en cada pantalla. Nombres claros, sin codigo muerto, sin hardcode repetido.
- **Logo del PDF de factura: data URI base64** inyectado por `DB.php`, porque dompdf renderiza en servidor sin base href. No relativizar ni convertir a URL.
- **Auth por sesion PHP (cookie)**; login con usuario fijo por clinica y password SHA-256 (comparado con `trim()`).
- **Secretos de `app/` SIEMPRE via `config.secret.php`** en la raiz (incluido con `require __DIR__.'/../../config.secret.php'`). Nunca hardcodear en archivos versionados.
- **Modulos ES nativos sin bundler.** Clases `DB` y `UI` se usan como singletons importados (no se instancian).
- Idioma espanol en UI/mensajes/codigo nuevo.
- **Escapar SIEMPRE datos de la BD antes de meterlos en `innerHTML`.** Usa `escapeHtml()` de `app/js/modules/html.js` (unica fuente de verdad; no dupliques esta funcion en otro archivo). Si vas a interpolar un campo que viene de `DB.getRecord*`/`DB.getRecords*` en un template `` `<div>${...}</div>` `` asignado a `innerHTML`, pasalo por `escapeHtml()`. `textContent`/`el.title` no lo necesitan (no interpretan HTML).
- **Al pintar los datos relacionados de UNA entidad (tratamientos de un paciente, pagos de un tratamiento, etc.), usa el endpoint filtrado por id, no traigas la tabla completa y filtres en el cliente.** Ya existen `DB.getTreatmentsByClientId`, `DB.getPiecesByTreatmentId`, `DB.getPaymentsByTreatmentId`, `DB.getVisitsByClientId` en `DB_API.js`, y `showTreatmentsByClientId()` en `funciones.js` (mismo patron que `showRecords`/`showRecordsP`). `showRecords(objectStore)` sin id trae TODA la tabla de la clinica — solo usarlo para vistas de control/listado, nunca para la ficha de una sola entidad.
- **Respuestas de `app/api/DB.php` van con `Cache-Control: no-store, private`** (ya seteado globalmente al inicio del script) porque casi todas llevan datos de pacientes. No la quites ni la sobrescribas en un endpoint nuevo.
- **Migraciones SQL en `db/migrations/`** (numeradas, `NNN_descripcion.sql`, ver `db/migrations/README.md`). Se aplican a mano (no hay runner); documentar en el README de esa carpeta si ya se aplico en pre/prod. Es la unica excepcion a la regla `*.sql` del `.gitignore`.
- **Sin Tailwind ni Flowbite** (retirados en el rediseño 2026-11: no se usaban y el CDN de Tailwind no es para produccion). Un componente nuevo se hace con las piezas de `css/components/ui.css` y los tokens de `tokens.css`; si falta una pieza comun, se añade ALLI, no en la pagina. **No reescribas componentes existentes que ya funcionan** (SweetAlert2, FullCalendar, Modal.js `<dialog>`, la tabla comun `Tabla.js`) salvo que el usuario lo pida.

---

## 8. Gotchas y cosas a NO hacer

> Limpieza realizada 2026-07-12 (rama `developer`): se resolvieron varios de los
> gotchas que antes vivian aqui (ver historial de commits de esa fecha). Lo que
> sigue es el estado ACTUAL, no un historial — si algo te suena resuelto,
> confirmalo leyendo el codigo antes de asumir que el gotcha sigue vigente.

**Funcionamiento / bugs latentes (verificar antes de tocar):**
- **`deleteDir()` ya esta definida** en `DB.php` (~linea 33), con validacion de que la ruta quede DENTRO de `uploads/pacientes` (lanza excepcion si se sale). Se usa al borrar `clients` y `treatments`.
- **Borrado en cascada PARCIAL:** `visits` NO tiene `ON DELETE CASCADE`. Borrar un `client` o `treatment` con `visits` asociadas **FALLA por restriccion de FK**. Hay que borrar las visits primero.
- **Inconsistencias de nombres campo cliente<->servidor:** en citas la columna "Paciente" guarda `app.servicio` y "Observaciones" guarda `app.cliente`; en pagos se envia `monto_pagado` en unos sitios y `amount`/`monto` en otros. Revisar siempre que espera `DB.php`.
- **Fall-through del switch POST->GET en `DB.php`:** los cases POST terminan con `break 2`/`exit`. Si anades un case POST y olvidas el `break 2`/`exit`, el flujo cae al bloque GET. Patron fragil.
- **Numeracion de facturas depende de `users.id=1`** con username `mstlsHS`/`alcrcnHS`. Renombrar/borrar ese usuario rompe el prefijo y el login de esa clinica. Ademas, `numero_factura = MAX()+1` se calcula **sin transaccion ni lock** (`DB.php` ~linea 470): dos facturas casi simultaneas pueden pedir el mismo numero. El `UNIQUE KEY` de la tabla evita duplicarlo en BD, pero el segundo request falla sin reintento automatico — pendiente de blindar con `begin_transaction()`+`SELECT ... FOR UPDATE` o reintento.
- `appointments.fecha` admite `'0000-00-00 00:00:00'` en datos reales; cuidado al castear.
- `db_connect.php` tiene `session_start()` comentado: asume que el script que lo incluye ya hizo `session_start()`. Un endpoint nuevo que use `getConnection()` sin sesion fallara el chequeo de `clinic_id`.
- **Escritura de piezas del odontograma es N peticiones secuenciales**: crear/editar un tratamiento hace un `await DB.addRegister("pieces", ...)`/`DELETE` por cada diente marcado, uno detras de otro (`historia-clinica.js`, `reconcilePiezas`). No hay endpoint batch. Funciona pero es lento con muchos dientes; si se toca, valorar `Promise.all` o un endpoint batch en `DB.php`.
- **`clients` sigue sin indices propios** (solo PK) — no urgente mientras el volumen de pacientes sea bajo. `appointments.fecha` **ya tiene indice** (`db/migrations/001_index_appointments_fecha.sql`, aplicado en pre y en ambas BD de produccion el 2026-07-12).

**NO hacer:**
- **NO romper la generacion de PDFs** ni **NO relativizar/cambiar el logo base64** de `DB.php` (perderia independencia del host; el PDF se renderiza server-side sin red). Nota: el logo en `facturas.js` (cliente) SI esta hardcodeado a `https://app.hsdental.es/...` — eso rompe mismo-origen y no carga en pre/local, pero el PDF real lo genera el servidor con el base64, asi que funciona igual.
- **NO versionar `config.secret.php`** ni dejarlo dentro de un docroot (`/app`, `/web`) — quedaria web-accesible y el `require '../../config.secret.php'` apuntaria mal.
- **NO versionar ni subir al webspace ningun `.sql`** salvo lo que vive en `db/migrations/` (dump de referencia con datos de pacientes ignorado por la regla `*.sql`).
- Al reimportar el dump: **cambiar/quitar el `USE \`dbs15816600\`\`** (es la BD de PRE) para no escribir en la BD equivocada.

**Seguridad / deuda tecnica pendiente:**
- **Rotar la contrasena compartida** (SFTP, BD de ambas clinicas, SMTP — la misma en los 3 sitios). Sigue reutilizada en todo el proyecto Y quedo expuesta en texto plano en el historial de git (en los scripts de test que se borraron el 2026-07-12) — borrar el archivo no borra el historial. Esto requiere accion del usuario en IONOS/el panel SMTP, no es algo que se resuelva solo con un cambio de codigo. **No escribir la contrasena real en ningun archivo versionado, ni siquiera para documentar que hay que rotarla.**
- Sin rate limiting en `login.php`: usuario predecible por clinica + SHA-256 sin sal = fuerza bruta viable. Pendiente.
- CORS abierto (`*`) en `contacto.php`, sin CSRF ni rate limiting -> spam de formulario/correos. Pendiente (mitigacion sugerida: Cloudflare u otro WAF delante de `hsdental.es`).
- Subida de `images` en `DB.php` sin whitelist de extension ni validacion MIME real (la extension sale de `pathinfo()` del nombre original). Si `uploads/pacientes` no tiene un `.htaccess` que desactive ejecucion PHP, es RCE potencial para un usuario ya logueado. Verificar ese `.htaccess` en el servidor real.
- Sin verificacion de que `client_id`/`treatment_id` del body pertenezcan entre si antes de leer/escribir en `DB.php` (IDOR entre pacientes de la misma clinica). Pendiente.
- Sesion PHP sin flags `HttpOnly`/`Secure`/`SameSite` explicitos. Pendiente.
- `web/api/db_connect_public.php` y `contacto.php` ya leen de `config.secret.php` (migrado 2026-07-12), pero **siguen sin ser `currentEnv()`-aware**: usan siempre el bloque `prod` sin importar el host. Cambiarlo a environment-aware requiere antes confirmar que la BD de PRE (solo Alcorcon) tiene la tabla `contactos`, si no el formulario publico en `pre.hsdental.es` empezaria a fallar para esa clinica.
- Passwords de usuarios SHA-256 sin sal ni bcrypt (esquema actual debil).
- `error_log`/`console.log` de depuracion repartidos por `DB.php` y el JS — pueden volcar datos de pacientes a logs. No romper, conviene limpiar.

**Infra a tener en cuenta:**
- **`.vscode/sftp.json` tiene su PROPIO `ignore`, independiente de `.gitignore`.** No asumas que lo que esta en `.gitignore` no se sube por SFTP — son dos mecanismos distintos. Ya se corrigio (2026-07-12) para excluir `**/*.sql` y `config.secret.php` (antes un "Sync Local -> Remote" desde la raiz podia subir el dump completo de pacientes o pisar el `config.secret.php` real del servidor). Si añades otro archivo sensible o pesado a la raiz del repo, revisa tambien este `ignore`, no solo el de git.
- **El subdominio `www` puede no tener SSL** configurado igual que el apex; verificar el certificado antes de asumir HTTPS en `www.hsdental.es`.
- **PRE solo tiene Alcorcon**: si una sesion llega con `clinic_id=2` en pre, `getConnection()` muere con error controlado. El bloque correspondiente debe existir en `config.secret.php`.
- Un cambio de dominio/subdominio requiere actualizar `$allowedOrigins` en `DB.php` o las peticiones con credenciales fallaran.
- Los enlaces del menu (`AppShell.js`) y `baseUrl` de la API son absolutos-de-raiz (`/...`): dependen de que la app este en el docroot raiz del subdominio.

---

## 9. Roadmap / funcionalidades pendientes (comparativa con Vevi Clinic)

Analisis 2026-07-17 frente a **Vevi Clinic** (software comercial de referencia que usa/mira el cliente). El **nucleo clinico ya esta cubierto** (citas + calendario, pacientes + historia clinica, tratamientos + odontograma, pagos/deuda, facturas PDF, presupuestos, servicios, visitas, inventario con escaner, adjuntos, dashboard, multi-clinica). Los huecos NO estan en la ficha del paciente, sino **alrededor del paciente y del negocio**. Lista por impacto/esfuerzo (lo primero es lo que mas aporta reaprovechando lo que ya hay):

1. **Recordatorios de cita al paciente** (el de mayor retorno: reduce ausencias). **Tecnicamente cercano**: ya existe PHPMailer funcionando y la mecanica de cron (`app/api/cron_gabinete1_mostoles.php` sirve de plantilla — hoy manda la agenda del dia a la CLINICA, no recordatorios al paciente), y las citas tienen `fecha` + el paciente tiene `email`/`telefono`. Falta un cron que mande "recuerda tu cita manana" al paciente. WhatsApp seria lo ideal (mas apertura) pero requiere API/proveedor externo; email/SMS ya aporta. Ojo: `appointments.cliente` es texto libre, NO FK a `clients` — para cruzar cita->email del paciente hay que resolver esa union (o casar por nombre/telefono, fragil).
2. **Consentimientos informados + firma**. Obligacion legal en Espana; hoy solo se puede adjuntar un PDF a mano. **NO requiere hardware**: la firma se captura con el dedo en la tablet/movil que ya se usa, via `<canvas>` (mismo patron que `app/js/modules/components/FotoCaptura.js`), se incrusta en un PDF y se guarda como adjunto del tratamiento (mismo mecanismo que `images`). Es firma manuscrita digitalizada, valida legalmente. No hace falta pad Wacom (solo funciona en escritorio, seria un estorbo).
3. **Informes de negocio** (ingresos por periodo/doctor/tratamiento, cobros pendientes agregados, produccion mensual). Los datos ya estan en la BD; es cuestion de consultas + pantalla. Existe ya el Resumen con indicadores basicos (`Resumen.js` + `DB.php?table=dashboard`) sobre el que ampliar.
4. **Trazabilidad de lotes**. Extension natural del inventario ya existente: vincular el lote de material usado a cada tratamiento/paciente (relevante sanitariamente: si retiran un lote, saber a quien se uso). Es justo lo que Vevi destaca de su almacen.
5. **Proveedores, pedidos y gastos**. Hoy `inventario.proveedor` es un simple campo de texto; no hay entidad proveedor, ni pedidos, ni control de gasto.
6. **Portal del paciente** (login usuario/contrasena; ver tratamientos, deudas, citas; pedir cita). Lo mas ambicioso y lo ultimo. **Diseno YA DECIDIDO con el cliente el 2026-07-17 — ver el plan detallado en la seccion 10.** Resumen de decisiones: cuenta creada **por invitacion desde la clinica** (no auto-registro), **pedir cita = solicitud que la clinica confirma** (no reserva directa), contrasenas con `password_hash()` (bcrypt/Argon2, NO el SHA-256 sin sal del personal). La tabla `clients` NO tiene campo de login y los pacientes NO son `users` (esa tabla es solo personal de clinica): el portal necesita auth propia. Existe ya `app/pages/client/vista-consultorio.html` (vista interna de gabinete), NO es un portal de paciente.

**NO hace falta app movil nativa.** La web responsive ya funciona en el movil (el escaner de inventario es la prueba). Una app nativa solo aportaria notificaciones push, y eso lo resuelve un recordatorio por WhatsApp/email sin el coste de mantener apps en dos tiendas.

**Para disenar el portal / informes NO hace falta acceso a la BD de produccion** (no hay credenciales en el repo, viven solo en `config.secret.php` del servidor): el esquema es el mismo en todas las clinicas/entornos y esta en el dump de referencia (`db5017933701_hosting-data_io.sql`, la BD de PRE) + en la seccion 4 de este documento.

---

## 10. Portal de pacientes — Fase 1 IMPLEMENTADA (2026-07-21)

> **La app del portal ya existe en `portal/`. Su documentacion viva y autoritativa
> es [`portal/CLAUDE.md`](portal/CLAUDE.md) — leela para trabajar en el portal.**
> Lo de abajo es el plan original (2026-07-17) que se conserva como referencia.
>
> **Estado actual:** Fase 1 hecha (login por invitacion + ver tratamientos/pagos/
> citas + perfil editable + PWA instalable + boton "Invitar al portal" en el panel).
> Migraciones **004 (`portal_users`) y 005 (`appointments.client_id`) PENDIENTES de
> aplicar** en pre y prod. Fase 2 (pedir cita, modelo hibrido solicitud->confirmacion)
> diseñada pero SIN implementar — detalles en `portal/CLAUDE.md` §7. Falta tambien
> el alta del subdominio `pacientes.hsdental.es` -> `/portal` en IONOS.

Portal donde cada paciente entra con **usuario/contrasena** y ve sus tratamientos, deudas y citas, y puede **pedir cita**. Es la funcionalidad 6 del roadmap (seccion 9). Decisiones cerradas con el cliente: **cuenta por invitacion desde la clinica** (no auto-registro), **pedir cita = solicitud que la clinica confirma** (no reserva directa en huecos).

### Donde vive

**Tercera app PHP independiente**, hermana de `app/` y `web/`, en su propio docroot/subdominio: `pacientes.hsdental.es` -> `/portal` (prod) y `pre.pacientes.hsdental.es` (o similar) -> `/pre/portal`. Carpeta nueva `portal/` en el repo. Separada del panel a proposito: es superficie de cara al paciente, con otra responsabilidad de seguridad; no debe compartir sesion ni codigo de auth con `app/`.
- **Reutiliza** `config.secret.php` (mismos bloques de BD por clinica), `currentEnv()`/`getConnection()` (adaptar la deteccion de host para `pacientes.*` y `pre.pacientes.*`), PHPMailer (invitaciones/reset, SMTP ya en config), dompdf (si hace falta PDF), y los patrones de front (modulos ES, `escapeHtml`, `Modal.js`, `Alert`/`Toast`).
- API del portal en su MISMO subdominio (mismo-origen) -> no necesita CORS ni tocar `$allowedOrigins` de `app/DB.php`. El portal NO llama a la API del panel.

### Los tres problemas de diseno (y como los resuelve lo decidido)

1. **De que clinica es el paciente (2 BDs, sin `clinic_id`).** Como **la clinica invita**, al generar la invitacion YA se sabe la clinica, y la cuenta se crea en la BD de esa clinica. En login: buscar el email en las dos BDs de `portal_users` (solo son 2, es barato); el que lo tenga define la clinica y se fija `clinic_id` en sesion (igual que el panel). Caso raro: misma persona paciente en las dos sedes con el mismo email -> documentar y resolver eligiendo sede o la mas reciente.
2. **Las citas no enganchan con el paciente** (`appointments.cliente` es texto libre, NO FK — ver seccion 4 y el gotcha de nombres). Hay que **anadir columna nullable `client_id` FK a `appointments`** (migracion). Las citas nuevas (panel y portal) la rellenan; las viejas quedan sin enlazar (backfill opcional casando nombre/telefono, fragil). "Mis citas" = `appointments WHERE client_id = <paciente en sesion>`. Los tratamientos SI enganchan ya (`treatments.client_id`), asi que "mis tratamientos/deudas" es directo.
3. **"Pedir cita" no es solo leer y no hay motor de agenda.** Flujo **solicitud -> confirmacion**: el paciente crea una solicitud (dia/franja preferida, servicio, notas); la clinica la ve en el panel y la confirma (crea la cita real y avisa) o propone otra. Sin disponibilidad en tiempo real (horarios/gabinetes) — eso seria otro proyecto.

### Cambios de esquema (migraciones nuevas en `db/migrations/`, por clinica)

- **`portal_users`** (cuentas de paciente, una fila por paciente con acceso): `id`, `client_id` (FK -> `clients`, UNIQUE), `email` (login, UNIQUE, el verificado en la invitacion), `password_hash` (de `password_hash()`), `estado` (invitado/activo), `invite_token_hash` (nullable), `invite_expira` (datetime), `reset_token_hash`/`reset_expira` (nullable), `created_at`. OJO: `clients.email` es nullable y en datos reales hay filas con `'No proporcionado'` como texto -> el email de login se captura/verifica en la invitacion, no se asume el de `clients`.
- **`appointments.client_id`** nullable + FK (problema 2).
- **`solicitudes_cita`** (Fase 2): `id`, `client_id` (FK), `fecha_preferida`/`franja`, `servicio`, `notas`, `estado` (solicitada/confirmada/rechazada), `appointment_id` (nullable, la cita creada al confirmar), `created_at`. Tabla aparte para no ensuciar `appointments` hasta que la clinica confirme.

### Fases

- **Fase 1 — login + ver (read-only).** Invitacion desde el panel (`app/`): accion nueva en la ficha del cliente "Invitar al portal" -> genera token, guarda `invite_token_hash`, manda email con enlace `pacientes.hsdental.es/activar?token=...`. El paciente abre el enlace, pone contrasena, `estado=activo`. Dentro: resumen (proxima cita + deuda total), mis tratamientos (`treatments` por `client_id`), mis deudas/pagos, mis citas (`appointments` por el nuevo `client_id`). Es el ~70% del valor y lo mas seguro.
- **Fase 2 — pedir cita.** Solicitud (`solicitudes_cita`) + pantalla en el panel para confirmar/rechazar + aviso al paciente. Encaja con los recordatorios (roadmap #1).
- **Fase 3 — extras.** Descargar facturas/consentimientos, documentos, etc.

### Seguridad (OBLIGATORIO desde el principio — es PII medica de cara al publico)

- **Todas** las consultas de datos scoped SERVER-SIDE al `client_id` de la sesion; NUNCA fiarse de un id del cliente (URL/body). Es el riesgo #1 (un paciente viendo datos de otro) y el panel ya arrastra IDOR (seccion 8) — el portal NO puede repetirlo.
- Contrasenas con `password_hash()`/`password_verify()` (bcrypt/Argon2), **no** el SHA-256 sin sal del personal.
- Sesion con cookies `HttpOnly` + `Secure` + `SameSite=Lax` (el panel no las fija; aqui SI).
- Rate limiting en login y en activacion/reset (fuerza bruta).
- Reset de contrasena por email (token aleatorio, hasheado en reposo, un solo uso, caduca). Igual los `invite_token`.
- `Cache-Control: no-store, private` en toda respuesta con datos del paciente (como ya hace `DB.php`).
- Escapar SIEMPRE datos de BD en `innerHTML` (`escapeHtml`, seccion 7).
- Solo HTTPS. No meter PII en URLs/logs.

### Infra / despliegue

- Alta del subdominio `pacientes.hsdental.es` en IONOS apuntando a `/portal`; replica en `/pre/portal`. Anadir mapeo en GitHub Actions (o SFTP) para esa carpeta, con `delete_remote_files: false` como el resto.
- `currentEnv()` debe reconocer los hosts nuevos (`pacientes.*` -> prod, `pre.pacientes.*`/`pre.*` -> pre).
- Regla de oro (cabecera de este documento): agnostico del entorno, URLs mismo-origen, secretos por `config.secret.php`. Funciona igual en pre y prod sin ajustes.
