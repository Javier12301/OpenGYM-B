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

## Dos modos de despliegue

El proyecto soporta **dos arquitecturas** y elige una u otra en tiempo de ejecución según
haya o no variables de Supabase configuradas. No hace falta tocar código para cambiar.

|                 | **Serverless (Supabase)**                     | **Self-hosted (Docker)**              |
| --------------- | --------------------------------------------------- | ------------------------------------------- |
| Costo           | $0 (tiers gratuitos)                                | El de tu servidor                           |
| Base de datos   | PostgreSQL 15 + RLS                                 | `data/db.json` en disco                   |
| Autenticación  | Google OAuth (PKCE)                                 | Passkeys / WebAuthn                         |
| Sincronización | Entre dispositivos                                  | Un solo servidor                            |
| Se activa con   | `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY`  | Sin esas variables                          |
| Guía           | [docs/SERVERLESS_GUIDE.md](docs/SERVERLESS_GUIDE.md) | [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md) |

Sin ninguna variable configurada la app **arranca igual** y funciona 100% local: es el
modo "continuar sin cuenta". Nada se rompe por no configurar la nube.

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
npm test             # 200 tests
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

- El **push** envía las tablas normalizadas (que alimentan el panel administrativo) más un
  snapshot completo del estado en `user_state.state_json`.
- El **pull** lee ese snapshot.
- El conflicto se resuelve por **Last-Write-Wins sobre el estado completo**: el último
  dispositivo que sincroniza gana. Es la elección correcta para una cuenta personal con
  uno o dos dispositivos; **no** está pensada para edición concurrente en paralelo.
- El entrenamiento en curso (`S.active`) es estrictamente local: nunca se sube ni se
  sobrescribe.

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
