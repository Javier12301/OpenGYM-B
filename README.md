<div align="center">

<br>

<div align="center">
<table>
<tr>
<td align="center"><img src="assets/screenshots/home.png" alt="Home" width="230"><br><sub><b>Inicio</b> — entrenamiento y peso de hoy</sub></td>
<td align="center"><img src="assets/screenshots/workout.png" alt="Workout" width="230"><br><sub><b>Entrenamiento guiado</b> — demos animadas y series</sub></td>
<td align="center"><img src="assets/screenshots/stats.png" alt="Stats" width="230"><br><sub><b>Estadísticas</b> — mapa de calor, gráficos y PRs</sub></td>
</tr>
</table>
</div>

---

## Cómo se despliega

La app guarda todo en el dispositivo y, si inicias sesión con Google, lo sincroniza con
**Supabase** (PostgreSQL + RLS + Edge Functions). Sin las variables de Supabase arranca igual y
funciona 100% local ("continuar sin cuenta"). Guía: [docs/SERVERLESS_GUIDE.md](docs/SERVERLESS_GUIDE.md).

El backend Node con passkeys del proyecto original (Docker/Render) se quitó en 2026-12: esta
versión no lo usaba.

```
┌──────────────────────────────────────────────────────────┐
│                   Clientes ($0 USD)                      │
│   📱 Android APK (Capacitor + SQLite) / 💻 Web (Vercel)  │
└───────────────┬──────────────────────────┬───────────────┘
                │                          │
       1. OAuth PKCE / Sync                │ 2. Media (~140MB)
                ▼                          ▼
┌───────────────────────────────┐ ┌────────────────────────┐
│      Supabase ($0 USD)        │ │      jsDelivr CDN      │
│  - PostgreSQL 15 + RLS        │ │  Imágenes y GIFs       │
│  - Edge Functions (Pull/Push) │ └────────────────────────┘
│  - Google OAuth               │
└───────────────────────────────┘
```

---

## Inicio rápido

### Desarrollo local

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173
npm test             # tests unitarios (Vitest)
npm run test:e2e     # Playwright
npm run test:db      # Supabase local: supabase start + supabase functions serve
```

Sin `.env.local` arranca en modo local puro. Para probar la nube, creá
`frontend/.env.local` con `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY`.

### Panel web (Vercel)

```bash
cd frontend
npm run build
vercel --prod
```

Cargá `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` en las variables de entorno del
proyecto en Vercel. El `vercel.json` ya trae los rewrites de SPA y las cabeceras de
seguridad.

### APK Android

```bash
cd frontend
npm install
npm run build:mobile          # compila y corre `cap sync` (funciona en Windows, Linux y macOS)
cd android
./gradlew assembleRelease
```

Las variables del build móvil viven en [`frontend/.env.mobile`](frontend/.env.mobile),
que Vite carga con `--mode mobile`. Los pasos de firma están en
[docs/MOBILE.md](docs/MOBILE.md).

### Base de datos

Ejecutá [`migrations/001_initial_schema.sql`](migrations/001_initial_schema.sql) en el SQL
Editor de Supabase y desplegá las Edge Functions:

```bash
supabase functions deploy sync-pull
supabase functions deploy sync-push
```

El manual completo, paso a paso —incluido el OAuth de Google y el keepalive anti-pausa—
está en [docs/SERVERLESS_GUIDE.md](docs/SERVERLESS_GUIDE.md).

---

## Cómo funciona la sincronización

La app es **offline-first**: todo se guarda primero en el dispositivo y sigue funcionando
sin conexión. La nube es opcional y se activa al iniciar sesión.

- Todo el estado viaja como un documento en `user_state.state_json`.
- **Sync v2** (`migrations/005_sync_v2.sql`, `frontend/src/lib/sync-engine.js`): cada escritura
  lleva la revisión que el dispositivo vio por última vez y el servidor la acepta solo si nadie
  escribió entretanto (compare-and-set). Si hubo otra escritura, el dispositivo combina los
  cambios registro por registro contra el último estado acordado: no se pierde nada y no
  importa la hora del teléfono. Si los dos lados editaron lo mismo, gana el dispositivo y la
  otra versión se guarda aparte.
- Las APKs viejas (sync v1, último en escribir gana) siguen funcionando hasta que la cuenta usa
  la app nueva; desde ahí el servidor las rechaza sin pisar datos.
- El entrenamiento en curso (`S.active`) es estrictamente local.
- Al cerrar sesión se intenta subir lo pendiente; si no se puede, la app avisa, y siempre guarda
  una copia automática antes de vaciar el dispositivo.

---

## Funcionalidades

- ⚖️ **Seguimiento de peso corporal** con gráfico interactivo y línea de objetivo
- 🏋️ **Plan semanal personalizable** con catálogo de más de 1.300 ejercicios
- ▶️ **Entrenamientos guiados** con cronómetro de descanso y marcas personales (PR)
- 📈 **Progresión automática** (Lineal, Greyskull LP, Doble progresión, Por tiempo)
- 🎯 **Calificación de esfuerzo por serie** en RIR o RPE, con lectura en estadísticas
- 🔔 **Recordatorios y notificaciones locales**, sin servidores push
- 📥 **Importador** desde FitNotes, Strong, Hevy y Apple Health
- 🛡️ **Tolerancia a desconexión**: el APK opera 100% offline y sincroniza al reconectar

---

## Variables de entorno

| Variable                   | Descripción                        | Obligatorio            |
| -------------------------- | ----------------------------------- | ---------------------- |
| `VITE_SUPABASE_URL`      | URL del proyecto Supabase           | Sí, para el modo nube |
| `VITE_SUPABASE_ANON_KEY` | Clave anónima pública de Supabase | Sí, para el modo nube |
| `VITE_IMG_BASE`          | CDN de imágenes de ejercicios      | No (preconfigurado)    |
| `VITE_GIF_BASE`          | CDN de videos/GIFs de ejercicios    | No (preconfigurado)    |
| `VITE_MOBILE`            | `1` en el build del APK           | Lo pone`.env.mobile` |

Plantilla completa en [`.env.example`](.env.example).

---

## Licencia

GNU AGPL v3.0 — Software Libre y de Código Abierto.
