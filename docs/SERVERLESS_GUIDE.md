# OpenGYM — Guía Maestra de Arquitectura, Migración y Operación ($0 USD)

Este documento centraliza toda la documentación técnica, el plan de migración ejecutado, el detalle de lo desarrollado en esta versión y el manual operativo con los pasos manuales para poner la plataforma en marcha.

---

## 📑 Índice
1. [Resumen y Arquitectura $0 USD](#1-resumen-y-arquitectura-0-usd)
2. [Inventario de lo Desarrollado en esta Versión](#2-inventario-de-lo-desarrollado-en-esta-versión)
3. [Pasos Manuales de Configuración (Checklist)](#3-pasos-manuales-de-configuración-checklist)
   - [A. Supabase (Base de datos y RLS)](#a-supabase-base-de-datos-y-rls)
   - [B. Google Cloud Console (OAuth PKCE)](#b-google-cloud-console-oauth-pkce)
   - [C. GitHub Actions (Keepalive Anti-Pausa)](#c-github-actions-keepalive-anti-pausa)
   - [D. Despliegue del Panel Web en Vercel](#d-despliegue-del-panel-web-en-vercel)
   - [E. Compilación y Firma del APK Android](#e-compilación-y-firma-del-apk-android)
4. [Estrategia de Sincronización y Persistencia Offline](#4-estrategia-de-sincronización-y-persistencia-offline)
5. [Resolución de Problemas y Mantenimiento](#5-resolución-de-problemas-y-mantenimiento)

---

## 1. Resumen y Arquitectura $0 USD

OpenGYM opera bajo una arquitectura **Serverless y Offline-First**, eliminando servidores dedicados 24/7 y reduciendo el costo operativo a **$0 USD permanente** mediante el aprovechamiento de los siguientes servicios:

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

- **Base de Datos & Auth:** Supabase Free Tier (PostgreSQL 15 + Row Level Security + Google OAuth con flujo PKCE).
- **Aplicación Móvil (Android APK):** Capacitor 7 con SQLite local (`@capacitor-community/sqlite` v7.0.3) para los metadatos de sincronización (`sync_meta`). Funciona **100% sin conexión**. La sincronización a la nube es opcional y se activa iniciando sesión con Google.
- **Panel Web de Administración:** SPA en React alojada en Vercel con reglas de rewrite para rutas cliente.
- **Multimedia:** jsDelivr CDN para cargar los ~140 MB de imágenes y GIFs animados de ejercicios sin costo de almacenamiento ni transferencia.

---

## 2. Inventario de lo Desarrollado en esta Versión

### A. Base de Datos y Backend (`migrations/` y `supabase/`)
- [`migrations/001_initial_schema.sql`](../migrations/001_initial_schema.sql):
  - Creación de 11 tablas normalizadas: `profiles`, `user_settings`, `custom_exercises`, `routines`, `routine_exercises`, `exercise_weights`, `workouts`, `workout_entries`, `workout_sets`, `bodyweight_logs`, `invites`.
  - Soporte completo para los 14 campos del estado de la app: pesos sugeridos por ejercicio (`exercise_weights`), modos temporizados y cardio (`sec`, `cardio_min`, `cardio_speed`), superseries (`superset_group`), políticas de progresión (`progression_policy`, `progression_increment`), y configuraciones prescritas (`target`, `plan`).
  - Row Level Security (RLS) en todas las tablas aislando los datos estrictamente por `auth.uid() = user_id`, con acceso de lectura/administración exclusivo para usuarios con `role = 'admin'`.
  - Triggers automáticos: `set_updated_at()` para timestamps automáticos y `handle_new_user()` para autogenerar perfil y configuración al crear un usuario en Auth.
  - Funciones auxiliares: `epoch_ms_to_ts(bigint)` para conversiones de tiempo e `is_admin()` para validación de permisos.
- [`supabase/functions/_shared/cors.ts`](../supabase/functions/_shared/cors.ts): Configuración de CORS compartida para Deno Edge Functions.
- [`supabase/functions/sync-pull/index.ts`](../supabase/functions/sync-pull/index.ts): Función Edge que recibe `lastPulledAt` y devuelve el snapshot del estado (`user_state.state_json`) si es más nuevo que esa fecha, o `null` si no hubo cambios.
- [`supabase/functions/sync-push/index.ts`](../supabase/functions/sync-push/index.ts): Función Edge que guarda las tablas normalizadas y el snapshot del estado. Usa la clave anónima más el JWT del usuario, así que **RLS de PostgreSQL garantiza la pertenencia de cada fila**. No es atómica: son upserts independientes, y si alguno falla la función devuelve 500 y el cliente no marca nada como sincronizado.

### B. Capa de Datos Local y Sincronización (`frontend/src/lib/`)
- [`frontend/src/lib/supabase.js`](../frontend/src/lib/supabase.js):
  - Inicialización del cliente Supabase con persistencia en `localStorage`.
  - Función `checkSupabaseHealth()` para detectar si la base de datos está activa, en pausa (503), sin conexión o con error.
  - Función `signInWithGoogle()` con flujo PKCE y soporte para abrir el navegador nativo en el APK vía `@capacitor/browser`.
  - Función `exchangeCodeForSession(url)` para procesar el retorno del deep link OAuth.
- [`frontend/src/lib/db.js`](../frontend/src/lib/db.js):
  - Conexión a SQLite nativo en el APK (`@capacitor-community/sqlite`).
  - Gestión de la tabla `sync_meta` (`last_pulled_at` y un flag `dirty`).
  - Funciones `getLastPulledAt()`, `setLastPulledAt()`, `setDirty()` e `isDirty()`.
- [`frontend/src/lib/sync.js`](../frontend/src/lib/sync.js):
  - Motor de sincronización por snapshot: descompone el estado `S` en entidades relacionales para el panel administrativo (`buildPushPayload`), arma el cuerpo del push con el snapshot completo (`buildPushBody`), adopta el snapshot remoto preservando la sesión local en curso (`mergePullIntoS`) y ejecuta la sincronización con debounce de 500 ms y guarda de concurrencia (`scheduleSync`).

### C. Componentes e Interfaz de Usuario (`frontend/src/`)
- [`frontend/src/components/SupabaseBanner.jsx`](../frontend/src/components/SupabaseBanner.jsx):
  - Banner informativo auto-descartable que avisa si Supabase está en pausa por inactividad o si el teléfono está sin conexión, asegurando al usuario que sus datos están seguros en local.
- [`frontend/src/store/useStore.js`](../frontend/src/store/useStore.js):
  - Integración transparente con Supabase: en móvil mantiene el arranque instantáneo desde el archivo nativo (`nativeLoad`), verifica sesiones de Supabase en segundo plano y encola cambios para SQLite. En web sincroniza contra PostgREST.
- [`frontend/src/App.jsx`](../frontend/src/App.jsx):
  - Integración del `SupabaseBanner` y listener nativo `@capacitor/app` (`appUrlOpen`) para capturar el retorno de Google OAuth (`opengym://auth/callback`).
- [`frontend/src/views/Login.jsx`](../frontend/src/views/Login.jsx):
  - Botón "Iniciar sesión con Google" (OAuth PKCE) y botón "Continuar sin cuenta" para inicio local inmediato.
- [`frontend/src/views/Settings.jsx`](../frontend/src/views/Settings.jsx):
  - Sección de cuenta que muestra el estado de sincronización en la nube, botón "Sincronizar ahora" y opción para conectar Google en cualquier momento.
- [`frontend/src/views/Admin.jsx`](../frontend/src/views/Admin.jsx):
  - Adaptado para consultar PostgREST de Supabase directamente respetando RLS para administradores.

### D. Configuración Nativa Android
- [`frontend/android/app/src/main/AndroidManifest.xml`](../frontend/android/app/src/main/AndroidManifest.xml):
  - Añadido el `intent-filter` para el esquema de Deep Link:
    ```xml
    <data android:scheme="opengym" android:host="auth" android:pathPrefix="/callback" />
    ```

---

## 3. Pasos Manuales de Configuración (Checklist)

Sigue estos pasos en orden para poner en marcha tu entorno:

```
[ ] A. Crear proyecto en Supabase y ejecutar migraciones
[ ] B. Configurar Google Cloud Console y OAuth en Supabase
[ ] C. Configurar Secrets en GitHub para el Keepalive
[ ] D. Configurar variables en Vercel y desplegar Panel Web
[ ] E. Compilar y firmar el APK de Android
```

---

### A. Supabase (Base de datos y RLS)

1. Entra a [supabase.com/dashboard](https://supabase.com/dashboard) y haz clic en **New Project**.
2. Nombre: `opengym`, define una contraseña segura para la DB y selecciona tu región más cercana.
3. Dirígete a **SQL Editor** -> **New query**.
4. Copia y pega el contenido completo de [`migrations/001_initial_schema.sql`](../migrations/001_initial_schema.sql) y pulsa **Run**.
5. Ve a **Settings -> API** y copia:
   - **Project URL** (ej. `https://xyzabc.supabase.co`)
   - **anon / public key** (clave larga que comienza con `eyJ...`)
6. En tu máquina local, crea el archivo `frontend/.env.local`:
   ```env
   VITE_SUPABASE_URL=https://xyzabc.supabase.co
   VITE_SUPABASE_ANON_KEY=eyJ...
   ```

---

### B. Google Cloud Console (OAuth PKCE)

1. Ingresa a [console.cloud.google.com](https://console.cloud.google.com/).
2. Crea un proyecto y ve a **APIs & Services -> Credentials -> Create Credentials -> OAuth 2.0 Client ID**.
3. Tipo: **Web application**.
4. En **Authorized redirect URIs**, agrega:
   ```
   https://<TU-PROJECT-ID>.supabase.co/auth/v1/callback
   ```
5. Copia el **Client ID** y **Client Secret**.
6. En Supabase Dashboard -> **Authentication -> Providers -> Google**:
   - Activa el proveedor Google.
   - Pega tu Client ID y Client Secret y guarda.
7. En Supabase Dashboard -> **Authentication -> URL Configuration**:
   - **Site URL**: `https://tu-app.vercel.app` (o `http://localhost:5173` para desarrollo local).
   - **Redirect URLs** (Agrega estas 3 URLs):
     - `opengym://auth/callback`
     - `http://localhost:5173/**`
     - `https://tu-app.vercel.app/**`
8. **Asignar Rol Administrador:**
   - Inicia sesión una vez en la aplicación con tu cuenta de Google.
   - En el SQL Editor de Supabase, ejecuta:
     ```sql
     UPDATE profiles SET role = 'admin' WHERE email = 'tu_email@gmail.com';
     ```
   - En **Authentication -> Providers -> Email**, desmarca "Enable Email Signup" para evitar registros de terceros no autorizados.

---

### C. GitHub Actions (Keepalive Anti-Pausa)

Para evitar que Supabase pause la base de datos tras 7 días de inactividad:
1. En tu repositorio de GitHub, ve a **Settings -> Secrets and variables -> Actions**.
2. Crea dos nuevos secrets de repositorio:
   - `SUPABASE_URL`: La URL de tu proyecto Supabase.
   - `SUPABASE_ANON_KEY`: Tu clave anónima pública de Supabase.
3. El flujo [`.github/workflows/keepalive.yml`](../.github/workflows/keepalive.yml) ejecutará un ping HTTP cada 3 días de forma automática.

---

### D. Despliegue del Panel Web en Vercel

```bash
# 1. En la carpeta frontend, instalar dependencias
cd frontend
npm install

# 2. Desplegar a producción con Vercel CLI (o conectar tu repo en vercel.com)
vercel --prod
```

**Variables de entorno requeridas en Vercel Dashboard (Settings -> Environment Variables):**
- `VITE_SUPABASE_URL`: `https://tu-proyecto.supabase.co`
- `VITE_SUPABASE_ANON_KEY`: `eyJhbGci...`
- `VITE_IMG_BASE`: `https://cdn.jsdelivr.net/gh/hasaneyldrm/exercises-dataset@7455efae41b330c265e7cd4b78dfa848e7ce5ebd/images/`
- `VITE_GIF_BASE`: `https://cdn.jsdelivr.net/gh/hasaneyldrm/exercises-dataset@7455efae41b330c265e7cd4b78dfa848e7ce5ebd/videos/`

---

### E. Compilación y Firma del APK Android

#### Requisitos
- Android Studio con SDK Platform 34/35 y Build Tools instalados.
- JDK 17 o 21 configurado en `$JAVA_HOME`.

#### Comandos de Compilación:
```bash
# 1. Generar bundle móvil y sincronizar con Android
cd frontend
npm install
npm run build:mobile

# 2. Compilar APK release
cd android
./gradlew assembleRelease
# APK generado en: android/app/build/outputs/apk/release/app-release-unsigned.apk

# 3. Crear Keystore de firma (Solo la primera vez — Guardar este archivo)
keytool -genkeypair -v -keystore opengym-release.keystore -alias opengym -keyalg RSA -keysize 2048 -validity 10000

# 4. Alinear y firmar el APK
# (zipalign y apksigner se encuentran en $ANDROID_HOME/build-tools/<version>/)
zipalign -v -p 4 app/build/outputs/apk/release/app-release-unsigned.apk opengym-aligned.apk
apksigner sign --ks opengym-release.keystore --ks-key-alias opengym --out openGym-v1.2.apk opengym-aligned.apk

# 5. Verificar firma
apksigner verify --verbose openGym-v1.2.apk
```

---

### F. Despliegue de Supabase Edge Functions (Opcional)

Si utilizas las funciones para sincronización en la nube:
```bash
npm install -g supabase
supabase login
supabase link --project-ref <TU-PROJECT-ID>
supabase functions deploy sync-pull --project-ref <TU-PROJECT-ID>
supabase functions deploy sync-push --project-ref <TU-PROJECT-ID>
```

---

## 4. Estrategia de Sincronización y Persistencia Offline

1. **Persistencia local inmune a desconexión:**
   - En el APK, todos los entrenamientos, marcas y rutinas se guardan en el almacenamiento
     privado del dispositivo (`opengym-state.json`). La app funciona completa sin internet.
   - SQLite (`sync_meta`) guarda solo dos cosas: la fecha del último pull y un flag `dirty`.

2. **Sincronización por snapshot:**
   - Al reconectar o al pulsar "Sincronizar ahora" en Ajustes, la app envía a `sync-push`
     las entidades normalizadas —que son las que lee el panel administrativo— **más** un
     snapshot completo del estado, que se guarda en `user_state.state_json`.
   - Luego ejecuta `sync-pull`, que devuelve ese snapshot si el servidor es más nuevo.
   - **No es transaccional.** Son upserts independientes. Si alguno falla, la función
     responde 500 y el cliente no marca nada como sincronizado: el cambio se reintenta
     en el ciclo siguiente en lugar de perderse.

3. **Resolución de conflictos — Last-Write-Wins sobre el estado completo:**
   - Se compara `client_updated_at` contra `user_state.updated_at`. El más nuevo gana
     **el estado entero**, no campo por campo.
   - Si el servidor es más nuevo, el push responde `409` y el cliente baja el estado del
     servidor en lugar de pisarlo.
   - **Límite conocido y deliberado:** el último dispositivo que sincroniza gana todo. Es
     la elección correcta para una cuenta personal con uno o dos dispositivos; **no** sirve
     para edición concurrente en paralelo desde varios dispositivos a la vez.
   - Las sesiones de entrenamiento en curso (`S.active`) son estrictamente locales y
     **nunca** se envían ni se sobrescriben.

---

## 5. Resolución de Problemas y Mantenimiento

### ¿Qué hacer si Supabase entra en pausa?
Si no hubo actividad y GitHub Actions falló o no fue configurado:
1. Accede a [supabase.com/dashboard](https://supabase.com/dashboard).
2. Verás el aviso "Project is paused". Haz clic en **Resume Project**.
3. En aproximadamente 1-2 minutos el servicio estará restaurado.
4. *Tus datos locales en el APK nunca se pierden durante la pausa.*

### ¿Cómo hacer un backup manual?
- Desde la aplicación (Web o APK): Ve a **Ajustes -> Exportar copia de seguridad** para descargar un archivo JSON completo (`opengym-backup-YYYY-MM-DD.json`).
- En Supabase: Puedes exportar tus tablas desde el menú **Table Editor** en formato CSV o generar dumps desde el CLI con `supabase db dump`.
