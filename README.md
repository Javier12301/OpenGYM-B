<div align="center">

<img src="assets/banner.png" alt="openGym" width="720">

<br>

**A serverless, offline-first gym & body-weight tracker operating at $0 USD cost.**

Plan your week, run guided workouts, track every set and your body weight over time —
on your phone (Android APK), synced across devices via Supabase Free Tier, or hosted on Vercel.
No monthly fees, no subscriptions, no tracking.

<br>

[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-a3e635?style=flat-square)](LICENSE)
![Serverless](https://img.shields.io/badge/Serverless-BaaS-60a5fa?style=flat-square)
![Supabase](https://img.shields.io/badge/Supabase-Free%20Tier-3ECF8E?style=flat-square&logo=supabase&logoColor=white)
![React](https://img.shields.io/badge/React-19-38bdf8?style=flat-square&logo=react&logoColor=white)
![Capacitor](https://img.shields.io/badge/Capacitor-Android%20APK-119EFF?style=flat-square&logo=capacitor&logoColor=white)
![No tracking](https://img.shields.io/badge/telemetry-none-f472b6?style=flat-square)

</div>

<br>

<div align="center">
<table>
<tr>
<td align="center"><img src="assets/screenshots/home.png" alt="Home" width="230"><br><sub><b>Home</b> — today's workout & weight</sub></td>
<td align="center"><img src="assets/screenshots/workout.png" alt="Workout" width="230"><br><sub><b>Guided workout</b> — animated demos & sets</sub></td>
<td align="center"><img src="assets/screenshots/stats.png" alt="Stats" width="230"><br><sub><b>Stats</b> — heatmap, charts & PRs</sub></td>
</tr>
</table>
</div>

---

## ⚡ Arquitectura Serverless ($0 USD Free Tier)

OpenGYM opera sin necesidad de servidores dedicados 24/7 aprovechando los tiers gratuitos de:

- **Supabase (PostgreSQL 15 + RLS + Edge Functions + Google OAuth PKCE)**: Almacenamiento seguro, autenticación y sincronización delta.
- **Capacitor 7 + SQLite local (`@capacitor-community/sqlite`)**: Aplicación Android 100% Offline-First. Tus datos nunca se bloquean por falta de internet.
- **Vercel / Netlify**: Alojamiento del panel web de administración con SSL automático.
- **jsDelivr CDN**: Distribución global de alta velocidad de los ~140 MB de imágenes y GIFs de ejercicios.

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

## 🚀 Despliegue Rápido y Guía Operativa

Para consultar el manual completo de despliegue paso a paso, consulta:
👉 **[docs/SERVERLESS_GUIDE.md](docs/SERVERLESS_GUIDE.md)**

### Resumen de Configuración

1. **Base de Datos:** Crea un proyecto en [Supabase](https://supabase.com) y ejecuta [`migrations/001_initial_schema.sql`](migrations/001_initial_schema.sql) en el SQL Editor.
2. **Edge Functions:** Despliega las funciones de sincronización con `supabase functions deploy sync-pull` y `sync-push`.
3. **Panel Web:** Despliega la carpeta `frontend/` en Vercel configurando las variables `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY`.
4. **Android APK:** Compila el APK con `npm run build:mobile` y `./gradlew assembleRelease` (ver [docs/MOBILE.md](docs/MOBILE.md) o [docs/SERVERLESS_GUIDE.md](docs/SERVERLESS_GUIDE.md)).

---

## 📱 Funcionalidades

- ⚖️ **Seguimiento de peso corporal** con gráfico interactivo y línea de objetivo
- 🏋️ **Plan semanal personalizable** con catálogo de más de 1,300 ejercicios
- ▶️ **Entrenamientos guiados** con cronómetro de descanso y persistencia de marcas personales (PR)
- 📈 **Motores de progresión automática** (Lineal, Greyskull LP, Progresión Doble, Por Tiempo)
- 🎯 **Calificación de esfuerzo por serie** en RIR (Reps en Reserva) o RPE (Escala de Esfuerzo Percibido)
- 🔔 **Recordatorios y notificaciones locales** sin depender de servidores push
- 📥 **Importador desde FitNotes, Strong, Hevy y Apple Health**
- 🛡️ **Tolerancia a desconexión**: El APK opera 100% offline; sincroniza automáticamente al detectar internet

---

## 🛠️ Variables de Entorno

Configurables en `.env.local` o en el panel de Vercel:

| Variable | Descripción | Obligatorio |
|---|---|---|
| `VITE_SUPABASE_URL` | URL del proyecto Supabase | Sí (Modo Nube) |
| `VITE_SUPABASE_ANON_KEY` | Clave anónima pública de Supabase | Sí (Modo Nube) |
| `VITE_IMG_BASE` | URL CDN para imágenes de ejercicios | Opcional (Preconfigurado) |
| `VITE_GIF_BASE` | URL CDN para videos/GIFs de ejercicios | Opcional (Preconfigurado) |

---

## 📄 Licencia

[GNU AGPL v3.0](LICENSE) — Software Libre y de Código Abierto.
