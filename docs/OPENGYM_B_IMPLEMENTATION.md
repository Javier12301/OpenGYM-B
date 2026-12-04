# OpenGYM-B — Documento de implementación

> **Fuente principal de contexto del desarrollo.** Si cambia la sesión o el agente: leer primero
> [Handoff](#handoff), después la fase en curso. Actualizar el estado al terminar cada tarea.
> Reemplaza el roadmap de la propuesta V1.0 (archivada en `docs/archive/`).
> Convenciones: ✅ hecho y verificado · 🟡 en curso · ⬜ pendiente · ⛔ bloqueado (motivo) · 🔒 requiere al usuario.

## 0. Resumen

App Android de uso personal (dueño + amigos) para registrar entrenamientos. React 19 / Vite 8 /
Zustand 5 en Capacitor 7; datos locales (localStorage + archivo nativo) con sync a Supabase
(Postgres + Edge Functions + Google OAuth). Prioridad: estabilidad → UI móvil → registro de series
→ catálogo → MCP → Live Coach → release.

**Decisiones de producto tomadas (2026-12-01):**
- Se conserva el fork y se portan piezas del upstream feature a feature (no hay historia común).
- Uso real: APK + Supabase + Google OAuth. Se puede quitar el backend Node legacy, passkeys,
  Docker/Render de producción y `website/` tras verificar dependencias. Se conservan Admin, el
  frontend web para dev/Playwright, `vercel.json` (hasta verificar) y Docker para Supabase local.
- Datos personales fuera del repo; LICENSE restaurado.
- Entrega 1 = Fases 0–2 y checkpoint manual del usuario.

## 1. Hallazgos de la auditoría (2026-12-01)

### 1.1 Base del fork
- El fork nace de upstream **v1.2.4** (`71cf58723` ≡ tag `v1.2.4`, frontend byte-idéntico). Su
  "1.4.0" es numeración propia que choca con la del upstream. Upstream está en v1.4.5 (`e4a68a94`),
  3.683 commits y ~245k líneas por delante.
- Sin merge-base: comparar por archivo. Remoto local `upstream` → `../openGym`.

### 1.2 Seguridad — CRÍTICO
- **Escalada de privilegios (reproducida en local):** la política `"profiles: own write"` permite a
  cualquier usuario autenticado `PATCH profiles SET role='admin'` con la anon key de la APK. Desde ahí
  las políticas `"... admin read"` le dan lectura de todo `user_state` y puede deshabilitar cuentas.
  Fix: `migrations/004_security_hardening.sql` (+ `migrations/down/`). Tests:
  `supabase/tests/security.test.mjs` (fallan 2/4 sin 004, pasan 4/4 con 004).
  **✅ Aplicado en producción 2026-12-01** (MCP `supabase-admin`, migraciones `004_security_hardening` + `004b_revoke_guard_trigger_exec`). Verificado: política vulnerable eliminada, trigger activo, `search_path` fijo en las 5 funciones, dueño sigue admin, sin roles ilegítimos. Respaldo previo: `_private-fixtures/prod-backups/2026-12-01-pre-004.sql` (fuera del repo).
- `invites: public valid` permite listar invitaciones válidas sin auth (bajo impacto; revisar en Fase 1).
- `migrations/001` **no se aplica limpio** en un Postgres nuevo (funciones que referencian tablas
  posteriores; triggers `SECURITY DEFINER` sin `search_path` que rompen el sign-up). Producción
  funciona, luego **su esquema difiere de los archivos** (confirmado en 1.2b).

### 1.2b Producción verificada (2026-12-01, MCP de Supabase en modo solo lectura)
- Proyecto confirmado igual al de `frontend/.env`. 2 perfiles: el dueño (`admin`) y un amigo (`user`).
  Ningún rol ilegítimo **todavía**. La política vulnerable `profiles: own write` está activa y no hay
  trigger de protección → 004 sigue siendo urgente.
- Tablas normalizadas: `workouts`, `workout_entries`, `workout_sets`, `routines`, `routine_exercises`,
  `custom_exercises` = **0 filas**; `bodyweight_logs` 11, `exercise_weights` 97, `user_settings` 2.
  Coincide exactamente con el 500 reproducido en local → **decisión 2.1 confirmada**.
- `user_state` del dueño: 51 entrenos, mismos ids que el teléfono (hash idéntico), última escritura
  2026-09-24. No hay pérdida de datos.
- Esquema real ≠ archivos: `user_state` no tiene `client_updated_at` (el código no lo necesita).
  `list_migrations` vacío: todo se aplicó por SQL Editor.
- **Bug nuevo SYNC-06:** en 24 h, `sync-pull` recibió **62 POST con 401** (`missing sub claim`: el
  cliente manda la anon key porque perdió la sesión pero sigue creyéndose logueado) y `sync-push`
  ninguno. La app reintenta en silencio y los cambios nunca suben. Fix en Fase 1.1: un 401 marca la
  sesión como expirada, conserva `dirty`, deja de reintentar y muestra "Sesión expirada — volvé a
  entrar" sin borrar datos.
- Security advisor: `search_path` mutable también en `epoch_ms_to_ts` y `set_updated_at`, y
  `handle_new_user` con EXECUTE para anon/authenticated → agregados a 004 (el último no era
  explotable: PostgREST no expone funciones de trigger). "Leaked password protection" desactivado:
  irrelevante (solo Google OAuth).

### 1.3 Sync (reproducido en `supabase/tests/sync-v1.test.mjs`)
- Whole-state LWW sobre `user_state.state_json`. `active` nunca se sincroniza.
- `sync-push` devuelve **500 en cada push real**: upserts a `workouts`, `workout_entries`,
  `workout_sets`, `routines`, `routine_exercises`, `custom_exercises` fallan con
  `invalid input syntax for type uuid` (ids `uid()` base36; `entry.id` es el id del ejercicio).
  `bodyweight_logs`, `exercise_weights`, `user_settings` sí se escriben. El snapshot `user_state` se
  guarda igual (paso 8), por eso los datos no se pierden y el pull funciona.
- Único lector de tablas normalizadas: `frontend/src/views/Admin.jsx:30-34` (ve entrenos/rutinas
  vacíos). El workflow keepalive solo consulta `profiles`.
- Rutas de pérdida de datos en el cliente (`frontend/src/lib/sync.js`, `store/useStore.js`):
  1. `scheduleSync` (móvil) ignora el resultado: no persiste `merged_S`, el cursor avanza → el
     siguiente ciclo sube el estado viejo.
  2. Edición durante un sync en curso: `setDirty(false)` al terminar la borra del pendiente.
  3. Sign-out en móvil limpia el estado local antes de que corra el push diferido.
  4. Conflicto por reloj: `client_updated_at` (reloj del teléfono) vs `updated_at` del servidor; un
     reloj adelantado pisa la cuenta (test lo demuestra).
  5. `mergePullIntoS` no mezcla sobre `DEF` (claves faltantes quedan ausentes).

### 1.4 Lógica de series
- Sets sin id (índice). `setType:'warmup'`, `result:'failed'|'invalid'`, `rir|rpe`. Predicados en
  `lib/history.js:184-189` (`countsForVolume` = trabajo y no inválida; `countsForPR` = trabajo y completada).
- Numeración por índice: un calentamiento da **W,2,3** (`views/Workout.jsx:60-68`,
  `lib/export-history.js:75`).
- Marcar W una serie planificada no añade series pero la sesión cuenta como fallo de progresión sin
  aviso (`lib/progression.js:111`).
- No aplican predicados: `lib/effort.js:43-48`, `lib/muscles.js:109-119`, `views/Stats.jsx:170`,
  `lib/import-csv.js:441`, `lib/demoSeed.js:137`.
- No existen: calculadora de discos, drop sets, config de máquina/lingotes.

### 1.5 UI (capturas reales en `_private-fixtures/screens/`, fuera del repo)
- **UI-01 Plan:** `.tag` sin `min-width/max-width/ellipsis` y con `capitalize` (`index.css:362-367`);
  la columna del día mide **0 px** (Playwright) / 52 px "Lunes" en el emulador. Test e2e documentado.
- **UI-02 Cronómetro:** `#timer` fijo sobre el tab bar (109 px + tab bar 60 px de 866 px de alto) tapa
  Anterior/Siguiente, "Añadir ejercicio" y "Terminar antes". Fondo 97 % opaco, ±15 s en verde sobre gris.
  El toast (`z-index 200`) cae encima del timer.
- El tab bar tapa la 3.ª fila de series en el entrenamiento activo.
- Tres indicadores de progreso (barra, chips `exnav`, "Ejercicio X / Y") y dos botones de terminar.
- Nombres de ejercicio en inglés; "[warmup]" sin traducir en "La última vez"; aria-labels en inglés;
  rutinas starter en inglés; pills "Minimizar / toca para pausar" sobre cada GIF.
- El permiso de notificaciones se pide al completar la primera serie (interrumpe el entrenamiento).
- Atrás: cierra hojas correctamente; desde el entrenamiento vuelve a Inicio (sesión sigue activa).
- Teclado: el emulador usa teclado flotante; validar en teléfono real.

### 1.6 Legacy y código muerto (evidencia por grep; a confirmar con 2.ª opinión antes de borrar)
- Backend Node `api/` (+ `docker-compose.yml`, `Dockerfile`, `render.yaml`, `web/nginx.conf`,
  `nginx.conf` duplicado idéntico). Referencias vivas en el frontend: `lib/api.js` (passkeys),
  `Workout.jsx:317-340` (POST `/api/activity` cada 20 s), `store/useUI.js:12-13` (`/api/push/rest-timer`),
  fallback en `useStore.js` (`/api/*`), `Login.jsx`, `Settings.jsx` (PushCard), `Admin.jsx`
  (`/api/admin/*`), proxy de Vite.
- `website/` (sitio estático), `lib/push.js` (web push), `components/NumField.jsx` (0 importadores),
  `components/Stepper.jsx` (shim), `TextArea`, `isTimed`, `VAULT`; CSS `.bwin .divider .grid2 .t-* .ck`.
- Duplicados: `m:ss` ×3 (`RestTimer.jsx:6`, `history.js` `fmtSec`, `Workout.jsx:50`),
  `todayISO`≡`isoOf`, `WEEK_ORDER` duplicado (`Plan.jsx:51`, `DayChips.jsx:6`).
- Se conservan: demo/`demoSeed.js` (fixtures de Playwright), `vercel.json`.

### 1.7 Upstream aprovechable (tema → archivo upstream → versión → decisión)
| Tema | Upstream | Ver. | Fork | Decisión |
|---|---|---|---|---|
| Nombres de ejercicio ES | `frontend/src/exercise-names/es.js` | 1.3.9 | no | **Portar en Fase 2**: los 1.324 ids del fork existen upstream (1.320 con igual nombre EN) y todos tienen traducción. Extraer subconjunto (~70 KB). AGPL. |
| Calculadora de discos | `frontend/src/lib/plates.js` | 1.3.9–1.4.5 | no | Portar adaptado en Fase 3 |
| Drop sets / rest-pause | `lib/history.js`, `workout-model.js` | 1.2.10+ | no | Diseño propio aditivo (`set.drops`) en Fase 3, tomando reglas de volumen del upstream |
| Rest timer edge cases | `Workout.jsx`, `useUI.js` | 1.2.10–1.4.5 | parcial | Portar: quitar ejercicio detiene su timer; descartar detiene series cronometradas (Fase 1) |
| Import Hevy | `lib/import-csv.js` | 1.2.10, 1.4.1 (#505) | parcial | Portar Smith machine y 2 entrenos/día (Fase 1) |
| Búsqueda | `lib/exercises.js`, search | 1.3.8–1.4.5 | `lib/search.js` propio | Ideas de ranking/recientes en Fase 4 |
| Teclado / safe areas | `use-sheet-keyboard`, `system-bars` | 1.3.6–1.4.5 | básico | Revisar en Fase 2 según bugs reales |
| Sync merge | `sync-merge.js`, `_rev`+409 | 1.3.6 | LWW | Inspiración para el merge 3 vías (Fase 1) |
| MCP | `mcp/src/server.js`, tools | 1.4.x | no | Fase 5: portar registro de tools y schemas zod; handlers sobre libs del fork |

### 1.8 Repo
- `LICENSE` había sido borrado (AGPL §4) → restaurado. NOTICE indica que es versión modificada de v1.2.4.
- `workout_data.csv` y `plan-javier.json` (datos reales) dejaron de trackearse, **siguen en el
  historial Git**; purgarlo es opcional (🔒 requiere force-push).
- 🔒 `media/` (2.649 archivos del dataset) está versionado; upstream indica que esos medios nunca
  tuvieron licencia abierta. Decidir si se conserva.
- Rama `dev` atrasada respecto de `master` (sin commits propios).

## 2. Arquitectura objetivo

### 2.1 Autoridad de datos
`user_state.state_json` es la única fuente funcional (verificado en 1.3 y en producción, 1.2b). Plan: autoridad única; las
escrituras normalizadas salen del sync (tablas se conservan, sin migraciones destructivas); Admin pasa
a RPCs sobre `profiles` + `user_state`. 🔒 Confirmación opcional: logs de `sync-push` en el dashboard
deberían mostrar el mismo 500.

### 2.2 Protocolo de sync v2
> **Implementado (2026-12-01)** con dos desvíos registrados en el Decision log: base de 3 vías en
> lugar de `_gen/_chg/_del`, y reglas legacy en un trigger de BD. Lo que sigue es el diseño original;
> el estado real está en "Sync v2 tal como quedó" al final de esta sección.

- **CAS atómico:** migración aditiva `user_state.rev bigint default 0`, `user_state.protocol smallint
  default 1`; RPC `push_state(p_state jsonb, p_base_rev bigint, p_request_id uuid)` (`SECURITY
  INVOKER`) que hace `UPDATE … SET state_json, rev=rev+1, protocol=2 WHERE user_id=auth.uid() AND
  rev=p_base_rev RETURNING rev` en **una sentencia** (primera vez `INSERT … ON CONFLICT DO NOTHING`);
  sin fila → `conflict` + estado/rev actuales. Nunca leer-y-luego-escribir.
- **Idempotencia:** `sync_requests(user_id, request_id, result_rev, created_at)` PK compuesta, en la
  misma transacción; purga a 7 días.
- **Sin relojes:** decisiones solo por `rev` y generaciones locales.
- **Cliente:** `S._gen` monotónico; `S._chg[col][id]=gen`; tombstones `S._del[col][id]=gen` (≥90 días
  y hasta confirmación); base = último estado confirmado (`opengym-base.json` + `rev`). Push captura
  `genSnapshot` y solo limpia `gen ≤ genSnapshot`.
- **Merge 3 vías** (base/local/remoto por id): un lado cambió → ese; ambos con contenido distinto →
  gana local y remoto va a `S._conflicts` (rutina remota además como copia "(conflicto)"); edición vs
  eliminación → gana la edición; deduplicado por id; reintento con nuevo `request_id`, backoff, máx. 3.
- **Transición APK antiguas:** cuenta `protocol=1` → comportamiento v1 intacto; cuenta `protocol=2` →
  push legacy rechazado `409 upgrade_required` sin escribir (la APK vieja conserva sus datos dirty);
  `sync_audit` registra rechazos (sin payload); test de no-bucle v1→v2.

**Sync v2 tal como quedó** (`migrations/005_sync_v2.sql`, `frontend/src/lib/sync-{merge,engine,transport}.js`):
- Servidor: `push_state(p_state, p_base_rev, p_request_id, p_user)` `SECURITY DEFINER` fijado a
  `auth.uid()`; `wrong_user` si la sesión cambió de cuenta. Trigger `user_state_versioning`: v1 en cuenta
  protocol 1 → `rev+1`; en protocol 2 → `OG409 upgrade_required`; `rev`/`protocol` solo los cambia
  `push_state` (flag de transacción), nunca hacia atrás. `sync_requests` cerrado a clientes; sin DELETE
  de cliente sobre `user_state`. `sync_audit` no se hizo (los rechazos ya quedan en logs de la función).
- Cliente: base = último estado acordado `{rev, state, sid}` (SQLite `sync_meta` / localStorage). `_sid`
  identifica la copia local de los datos; cambia al reemplazarlos (instalación, reset, importar,
  sign-out) y una base de otra copia se ignora → unión sin borrar nada. Sin base: se adopta la cuenta y
  se suman los registros solo locales (sin el plan vacío inicial); con edits v1 sin enviar, merge con
  local ganando. El orden de las colecciones sigue al lado que lo cambió (converge, sin pushes infinitos).
- Store: ciclos serializados; resultado aplicado en todas las plataformas; la base se guarda después
  de persistir el estado (incluido el archivo nativo); edits durante el ciclo se re-aplican y quedan
  pendientes; sesión vencida → toast una vez y `syncIssue='auth'`.
- Conflictos: gana local, la versión remota va a `S._conflicts` (300 entradas); rutinas además como copia
  "(conflicto)" con id por contenido. **Pendiente (Fase 2):** UI para ver/resolver `_conflicts`.

### 2.3 Seguridad, Admin y flags
- Hotfix inmediato: `004_security_hardening.sql` (hecho, no desplegado).
- Fase 1: `user_flags(user_id, role, mcp_enabled, …)` sin políticas de escritura para
  `authenticated`; cambios solo vía RPC `SECURITY DEFINER` con `is_admin()`. Admin lee vía RPCs.
  Nunca `service_role` en el cliente.

### 2.4 Variantes de build (hecho ✅)
| Variante | Paquete | Web | Supabase |
|---|---|---|---|
| normal | `ch.duartesantos.opengym` | `npm run build:mobile` | producción |
| offline | `.offline` ("openGym OFFLINE") | `npm run build:offline` | ninguno |
| local | `.local` ("openGym LOCAL") | `npm run build:local` | `supabase start` vía `10.0.2.2:54321` |
| web (e2e) | — | `vite --mode e2e` | ninguno |
Guard: Vite escribe `build-info.json {variant}` y falla si una variante de prueba contiene
`.supabase.co` o la normal apunta a localhost; Gradle (`-Pvariant=`) falla si los assets son de otra
variante o si se intenta un release de una variante de prueba. Los 6 casos verificados.

## 3. Fases

### Fase 0 — Auditoría y preparación · ✅
| # | Tarea | Estado |
|---|---|---|
| 0.1 | Preservar trabajo offline; variantes + guard; build normal y offline | ✅ `a9c0559`, `e93e52f`, `d33cfaf` |
| 0.2 | LICENSE, NOTICE, datos personales fuera, `.DS_Store` | ✅ `631f4dc` |
| 0.3 | Este documento, `AGENTS.md`, `CLAUDE.md` | ✅ |
| 0.4 | Supabase local; reproducir 500; dependencias; RLS | ✅ `134b111`, `705aa83` — hallazgo crítico 1.2 |
| 0.5 | Playwright (modo e2e, fixtures sintéticos, 360/412) | ✅ `49bd21a` |
| 0.6 | Baseline de bugs en emulador con datos reales | ✅ (capturas privadas fuera del repo) |
| 0.7 | Mapeo de ids con upstream | ✅ ver 1.7 |
| 0.8 | Snapshot saneado para agentes secundarios (`scripts/agent-snapshot.sh`) | ✅ detector probado con la config real plantada |
**Puerta:** builds y guard ✅, 484 tests ✅, Supabase local ✅, Playwright smoke ✅, docs ✅. Cerrada 2026-12-01 (merge a `next`). La APK `.local` contra Supabase local se valida en Fase 1.1 (es donde se usa).

### Fase 1 — Estabilidad y limpieza · ✅ (puerta pasada 2026-12-02; despliegue pendiente de OK)
**Estado (2026-12-01):**
- 1.1 Sync v2 ✅ en local (no desplegado): 530 Vitest, 30 tests de BD (`npm run test:db`), review de
  Codex procesada (11 hallazgos: 10 corregidos en `5a34b39b4`, el de sign-out ya estaba en `9405b2225`).
  Verificado en emulador con APK `.local`: login, sync en ambos sentidos con un 2.º dispositivo,
  borrado+edición concurrentes, sign-out offline con diálogo y Reintentar, respaldos en `files/backups/`.
  Limitaciones: la prueba de mutación de SQL no sirve (cambió la firma de la RPC); en offline el diálogo
  tarda ~9 s (supabase-js reintenta; tope 8 s).
- 1.2 Sign-out seguro ✅ (`9405b2225`).
- 1.3 Admin ✅ (`0dce8190a`): lee `profiles` + `user_state` (política existente `state: admin read`), sin
  `/api/admin/*`; marca cuentas con app vieja (protocol 1). Arreglo: en la APK `user.admin` nunca se cargaba.
  `sync-push` v1 ya no escribe tablas normalizadas (respondía 500 siempre). `user_flags` → Fase 5.
- 1.4 Legacy eliminado ✅ (`ccafe9949`): `api/`, `web/`, `website/`, Docker/Render/nginx, `lib/api.js`,
  `lib/push.js`, passkeys, push web, heartbeat `/api/activity`, fallbacks de `useStore`, proxy `/api`.
  Codex (snapshot saneado): sin referencias rotas ni cambios no buscados para Supabase/guest/demo.
- 1.5 Código muerto ✅ (`0e7f52267`): `NumField`, shim `Stepper`, `TextArea`, `isTimed`, CSS `.t-*`
  `.divider` `.grid2` `.bwin` `.ck`; un solo `fmtSec`, `todayISO` sobre `isoOf`, `WEEK_ORDER` en `format.js`.
  `VAULT` no existía ya. Claves huérfanas de `es.js`: no se tocaron (inofensivas).
- 1.6 Series ✅ (`d4bf8e009` + fixes de Codex en `b0bb4b498`): numeración W,1,2 en pantalla y CSV
  (JSON: `set` numérico como antes + `label`); aviso "Falta(n) N serie(s) de trabajo · + Añadir serie"
  (no cuenta inválidas); `countsForVolume` en effort, músculos (también carga planificada), Stats
  (top set y RIR medio por ejercicio) e import (calentamientos importados siguen siendo calentamientos,
  también al reimportar el CSV propio). Verificado en emulador `.local`.
- 1.7 Ports ✅ (`b0bb4b498`): hold cronometrado se detiene al descartar/terminar/cambiar ejercicio
  (antes seguía y escribía sobre un entreno inexistente; `e2e/timers.spec.js`); import: nombres Smith
  y dos sesiones el mismo día (#505). "Quitar ejercicio" no existe en el fork → ese port no aplica.
- **Puerta ✅** (2026-12-02): 544 Vitest, 10 e2e, build OK; Codex sin críticos; app OFFLINE con datos
  reales: 51 entrenos cargados, rutina iniciada, 2 series, terminada (52), force-stop + reabrir → 52 y
  `files/opengym-state.json` actualizado. Capturas en `_private-fixtures/screens/gate1-*`.
- Despliegue a producción: **pendiente de OK** (orden: 005 → `sync-push` → APK del dueño).

Tareas (dependencias entre paréntesis):
1. Sync v2 (0.4): migración 005 aditiva + RPC `push_state`; Edge Function con ramas v1/v2; cliente con
   generaciones, base y merge 3 vías; aplicar resultado también en móvil; `mergePullIntoS` sobre `DEF`.
   Tests primero: una por cada ruta de pérdida (1.3), tabla de merge, integración (CAS concurrente,
   idempotencia, v1↔v1 igual que hoy, v1→cuenta v2 rechazado sin pérdida ni bucle, RLS).
   Archivos: `frontend/src/lib/sync.js`, `lib/db.js`, `store/useStore.js`,
   `supabase/functions/sync-push|sync-pull`, `migrations/005_*.sql`. Review: Codex (alto valor).
2. Sign-out seguro (1): push con timeout; si quedan pendientes → diálogo Reintentar / Exportar copia y
   cerrar sesión / Cancelar; descartar con doble confirmación; respaldo automático
   `opengym-signout-backup-<fecha>.json` (últimos 3) antes de limpiar.
3. Admin (1): sin `/api/admin/*`; RPCs con `is_admin()`; `user_flags`; tests RLS/permisos.
4. Eliminar legacy (1.6) con grep + build web/Android + smoke + 2.ª opinión Codex.
5. Código muerto y duplicados (1.6).
6. Lógica de series (1.4): numeración W,1,2,3 en UI y export; aviso "faltan N series de trabajo ·
   + añadir"; predicados en effort/muscles/Stats/import; tests unitarios.
7. Ports pequeños del upstream (1.7): timers al quitar/descartar; import Hevy.
**Riesgos:** cambiar sync afecta APKs de amigos → transición por cuenta, sin despliegue sin OK.
**Puerta:** tests nuevos verdes; review Codex sin críticos abiertos; app offline en emulador con datos
reales (iniciar, registrar, terminar, reabrir, historial intacto).

### Fase 2 — UI móvil · ✅ (2026-12-02, en `next`)
1. Plan: `.tag` con `min-width:0`, max-width flexible, ellipsis, sin `capitalize`; día con ancho fijo;
   ocultar prefijo del día en el chip si el nombre empieza con él (solo display); tarjeta de plan
   activo solo con >1 plan. Quitar `test.fail` de UI-01.
2. Cronómetro: barra de una fila opaca y contrastada (−15 · tiempo · +15 · Saltar), espacio reservado;
   toast desplazado; ocultar timer/tab bar con teclado (`visualViewport`).
3. Entrenamiento: un indicador de progreso (`exnav`), un botón terminar; contraste de `.sethead`,
   "La última vez" y series hechas; traducir "[warmup]"; tab bar no tapa filas.
4. Hoja de clasificación: selección única tipo radio, etiquetas cortas.
5. Traducciones: aria-labels, starter, Settings, Admin, `lib/api.js`; nombres ES de ejercicios (1.7);
   búsqueda indexa ambos idiomas.
6. AI slop: textos redundantes, `sparkles` solo para IA, Welcome solo sin datos, sin pills en medios.
7. Teclado/modales/Atrás; pedir permiso de notificaciones fuera del entrenamiento.
**Puerta:** capturas antes/después en emulador (360/412, fuente grande, gestos y 3 botones), visual
Playwright aprobado (`test:visual` se crea aquí), sin scroll horizontal, timer no tapa acciones,
cambio de app y vuelta correcto.

**Resultado Fase 2** (commits en `phase/2-mobile-ui`, mergeada a `next`):
- 2.1 `481dcdfe4` Plan: `.tag` con ellipsis, día de ancho fijo, `withoutDayPrefix` (solo display),
  tarjeta de plan activo solo con >1 plan. UI-01 ya no es `test.fail`.
- 2.2 `a7a103c9d` Cronómetro de una fila opaco (−15 · tiempo · +15 · Saltar) sobre el tab bar; toast
  desplazado; `body.kbd` oculta timer y tab bar con teclado acoplado.
- 2.3 `589fbc5e2` Entrenamiento: un indicador (`exnav`), un botón terminar (header, se rellena al
  completar todo); más contraste en `.sethead`, "La última vez" y series hechas.
- 2.4 `a0fd38793` Clasificación: filas radio (`role=radio`), etiquetas cortas, una nota al pie.
- 2.5 `8dbe75c56` Nombres de ejercicio en español: `src/exnames/es.js` (subconjunto upstream v1.4.5,
  1.324 ids, regenerable con `scripts/gen-exnames.mjs`), `exName(ex)` para mostrar; `ex.n` sigue
  siendo el nombre canónico EN (importadores, export, plan compartido). Búsqueda por ambos nombres.
  Sentence case en vez de title case. Admin, aria-labels, starter, pie de Ajustes y "(calentamiento)"
  traducidos (el export conserva `[warmup]`). `lib/api.js` ya no existe (Fase 1.4).
- 2.6 `7ac26fe0c` `sparkles` solo en acciones de IA; Welcome solo sin rutinas ni entrenamientos;
  controles de la animación solo icono (el "play" aparece solo en pausa); texto de IA sin repetir.
- 2.7 `28276911a` + `23b7e6cf2` Hojas con teclado flotante: `#modal-root.kb` quita el safe-area y
  el campo enfocado se mantiene visible. Atrás: cierra la hoja de arriba; sin hojas va a Inicio y el
  entreno sigue activo (verificado). Permiso de notificaciones al **empezar** el entreno, nunca en
  un descanso.
- Puerta: 550 Vitest + 38 Playwright (incluye `test:visual`: Plan y entreno a 360/412). Emulador
  OFFLINE: sin scroll horizontal en las 6 pantallas con fuente al 130 %; navegación de 3 botones sin
  solapes; descanso sobrevive a cambiar de app (1:28 → 1:02 tras 20 s); capturas en
  `_private-fixtures/screens/f2-*`.
- Limitaciones: el teclado del emulador es flotante, así que el teclado acoplado y el flotante se
  prueban en Playwright simulando el viewport; falta confirmarlo en un teléfono real. `_conflicts`
  sigue sin UI (anotado en la sección 2).

### Checkpoint manual 🔒 (fin Entrega 1)
El usuario prueba la app OFFLINE (y opcionalmente APK debug en su teléfono) y aprueba merge
`next`→`master`, despliegue de 004/005 + `sync-push` v2, y alcance de la Entrega 2.

### Fase 3 — Registro (2026-12-02, en `dev`, sin desplegar)
Criterio del dueño para toda la fase: **sutil, sin relleno**. Una línea corta por cosa y nada nuevo
en pantalla cuando todo va bien.
- 3a `ba35a8eaf` **Discos.** `lib/plates.js` adapta el `plateStack` del upstream (AGPL), con
  almacenamiento propio:
  - `S.plates = { kg: [tamaños], lb: [...], bar }`.
  - `S.equipment[exId] = { kind: bar|single|none, bar }`, agregado a `MAPS` en `sync-merge.js` para
    que se combine por ejercicio.
  - El tipo por defecto sale del `eq`: barbell/EZ/trap/smith → barra; weighted/sled → un lado.
  - En la UI, una línea tenue bajo la **próxima serie sin tildar** ("20 + 1,25 por lado"). Si el
    peso no llega al de la barra, no se muestra nada. Al tocarla se abre la hoja Discos: tipo, barra
    del ejercicio y discos del gym.
  - Desviación: los discos del gym se editan en esa hoja y no en Ajustes, para no sumar una fila más.
- 3b `cc86adda2` **Drop sets.** Se guardan como `set.drops: [{w, r}]` y se agregan con "Añadir drop"
  desde el menú del número de la serie. Se ven como sub-filas con sangría y ↓.
  - `setVolume()` suma los segmentos.
  - Récords, 1RM y progresión leen solo el `w/r` de la serie.
  - `setLabel` muestra "100×8 ↓80×4".
  - Export: JSON `drops` y Markdown en línea. El CSV agrega una columna final `drops`
    ("80x4;60x5"), así que pasa a 15 columnas y una reimportación nunca lee un drop como serie.
- 3c `cb03815d4` **Reps reales y serie Incompleta**, según lo que aconsejan los entrenadores
  (autorregulación), decidido con el dueño:
  - El piso de reps se calcula (fila del plan o mínimo del rango) y no se guarda.
  - Al tildar una serie de trabajo bajo el piso se marca `result='failed'` sola; en la UI es
    "Incompleta" con ✗ amarillo. Destildarla quita la marca.
  - Debajo aparece una línea tenue:
    - Faltaron 1–2 reps: "mantén el peso".
    - Faltaron 3 o más: link "Bajar a X kg" para las series siguientes. X sale de Epley de esa
      serie despejado para el piso, redondeado hacia abajo a 2,5 kg / 5 lb.
    - "⋯" ofrece "Completar con drop" (las reps que faltaron) y "Terminar ejercicio".
  - Fuera de la marca, nada se aplica solo.
  - `setLabel` muestra ✗ en lugar de "[failed]".
- 3d **RIR/RPE** ya existía completo (Ajustes → Esfuerzo por serie). Se verificó que la fila de drop se
  alinea con la columna RIR.
- Review de Codex (`c407aa018`): 7 hallazgos P2, todos confirmados y corregidos con tests:
  - El CSV ahora importa la columna `drops`.
  - El Markdown conserva los drops de las series con peso corporal.
  - El piso de reps del plan se busca por orden de series de trabajo.
  - Epley por lado en ejercicios unilaterales.
  - La marca automática se registra en `autoFail`, para que destildar la quite aunque ya se hayan
    corregido las reps.
  - "Bajar a" nunca sube un back-off más liviano.
  - La sugerencia aparece aunque las series se tilden fuera de orden.
  - Los tests de estos fixes se escribieron después del fix, a partir de los escenarios de Codex.
- Puerta: 590 Vitest y 68 Playwright, con `test:visual` sin cambios. Emulador OFFLINE: capturas en
  `_private-fixtures/screens/f3-*` (línea de discos, hoja, drop con RIR, línea de incompleta).

### Fase 4 — Catálogo (hecho en `dev`, 2026-12-02)
Mismo criterio que la Fase 3: sutil, sin relleno. Port adaptado del upstream (`favourites.js`,
`exercise-aliases.js`, `equipment.js`, `exercise-merge.js`, `exercise-substitutes.js`) a versiones
más chicas. Todo el estado nuevo es aditivo y por clave (`MAPS` del sync), así que las APK viejas lo
ignoran.
- **4a Favoritos, recientes y ranking.**
  - `S.favEx: [id]`, con una estrella en la ficha del ejercicio.
  - Orden en el selector y la Biblioteca: favoritos → usados recientemente (por fecha del último
    entreno) → usados → el resto.
  - Con texto de búsqueda, dentro de cada grupo se ordena por calidad de coincidencia: nombre o alias
    exacto > empieza igual > palabra en el nombre > otros campos (músculo, equipo).
  - El chip "Elegidos" pasa a "Tuyos" (favoritos más usados).
- **4b Alias.** `S.exAlias[id]: [nombres]` (mapa). Se editan en la ficha ("Otros nombres") y entran
  en la búsqueda con prioridad máxima. Sirve para "jalón", "remo gironda" y nombres de gimnasio.
- **4c Perfil de equipamiento.** `S.gear: [eq]` (ausente = todo disponible), editable en Ajustes →
  Equipamiento con un checklist de los `eq` del catálogo. El peso corporal siempre está disponible.
  El selector y la Biblioteca ocultan lo que no tenés, con un "Mostrar todo" discreto.
- **4d Duplicados de `customEx`, sin borrar.**
  - Detección: un ejercicio propio cuyo nombre normalizado (`wordsOf`, ES/EN) coincide con uno del
    catálogo o con otro propio. Se avisa con una línea en su ficha ("Parece igual a X · Unir").
  - Unir:
    - Mueve entradas de entrenos, rutinas, `exWeights`, `equipment` y favoritos al destino.
    - Agrega el nombre viejo como alias del destino.
    - Marca el propio como `merged: into`: se oculta pero **no se borra**, así el historial y las APK
      viejas siguen resolviendo el nombre.
    - Registra `S.exMerged[src] = into` (mapa). El sync lo aplica después de `merge3`, para que un
      entreno registrado con el id viejo en otro dispositivo también se mueva.
    - Se puede deshacer desde un toast.
- **4e Alternativas.** En "Cambiar ejercicio", debajo de las alternativas guardadas, hasta 4
  "Sugeridas":
  - Mismo músculo objetivo (`tg`), equipamiento disponible.
  - Primero las tuyas o usadas.
  - Si no hay, se cae a músculos relacionados (`mg`/`sm`).
- Verificación: Vitest de cada módulo puro (incluido el merge con sync: entreno viejo con id
  movido), Playwright de selector, ficha, Ajustes y cambio de ejercicio, emulador OFFLINE con
  capturas `f4-*`, y review de Codex del merge y el sync.

**Estado (2026-12-02):** hecho en `dev`.
- Commits: `bdee75536` (4a/4b), `16e5789c8` (4c), `562956340` (4e), `38c170063` (4d), `ebf1bcadc` (estilo)
  y `8db4e78e5` (fixes de Codex).
- Módulos: `lib/catalog.js` y `lib/exercise-merge.js`.
- Tests: 623 Vitest y 80 Playwright (`e2e/catalog.spec.js`).
- Capturas: `_private-fixtures/screens/f4-*`.

Diferencias con el plan:
- `S.favEx` es un mapa `{id:1}`, no una lista, para que el sync lo combine por clave.
- `MAPS` suma `favEx`, `exAlias` y `exMerged`.
- "Mostrar todo" es una línea discreta: "N necesitan equipo que no tienes · Ver".
- Los duplicados se avisan en la ficha y con una línea en la Biblioteca que abre "Posibles duplicados".
- En los datos del dueño detecta 2: ejercicios propios que se llaman igual que uno del catálogo.

Review de Codex: 2 P1 y 5 P2, todos corregidos con un test cada uno.
- Uniones opuestas en dos dispositivos (`a→b` y `b→a`) se resuelven al id menor del ciclo. Antes
  provocaban un push en cada sync.
- Deshacer revierte solo lo que movió la unión. Antes podía borrar un entreno sincronizado mientras
  tanto.
- `applyExerciseMerges` también mueve los ajustes escritos bajo el id viejo y repara la marca `merged`.
- Al importar, un ejercicio propio ya unido se resuelve a su destino.
- La búsqueda combina el alias con el nombre real.
- La normalización está memoizada. Con la caché caliente, cada tecla tarda unos 40 ms en el
  emulador, render incluido.

Limitaciones:
- Unir solo se aplica a ejercicios propios. Los del catálogo nunca se unen.
- Un entreno activo con el ejercicio que se quiere unir bloquea la unión ("termina el entreno primero").
- Deshacer solo está disponible mientras se ve el toast.

### Fase 5 — MCP para Claude (hecho en local, `dev`, 2026-12-02; producción pendiente de OK)
**Qué suscripción.** Investigado con documentación oficial el 2026-12-02:
- **Claude Pro**: permite conectores MCP remotos propios con lectura y escritura. Se agregan en
  claude.ai → Customize → Connectors y después se usan en la web, el escritorio y la app del celular.
  - La conexión sale de la nube de Anthropic: hace falta HTTPS público en el puerto 443.
  - OAuth con DCR o CIMD.
- **ChatGPT Plus**: la escritura con MCP ("full MCP") es solo para Business/Enterprise/Edu. Pro tiene
  solo lectura y, además, solo en la web.
- **Gemini**: solo cuentas personales en EE. UU. y en inglés.
- **Elegido: Claude Pro.** El puente con Apps Script no hizo falta.

Decisiones del dueño: consentimiento en Netlify gratis, crear y editar rutinas, acceso solo para el
dueño mediante una flag.

**Arquitectura**
- **Función `supabase/functions/mcp`** (Deno, `@modelcontextprotocol/server` 2.4, Streamable HTTP, sin estado).
  - Sin token: 401 con `WWW-Authenticate` que apunta a la metadata RFC 9728
    (`…/mcp/.well-known/oauth-protected-resource`), que a su vez lleva a Supabase Auth.
  - Siempre usa el JWT del usuario, nunca `service_role`.
  - `verify_jwt = false` solo para esta función: la gateway tiene que dejar pasar el 401 de
    discovery. El token se verifica en el código con `auth.getUser`, sin rotar claves.
- **OAuth 2.1 server de Supabase** con registro dinámico (DCR). El token que emite es un JWT normal
  del usuario, más un claim `client_id` (verificado en el stack local).
- **Página de consentimiento** (`frontend/consent/`): sitio estático en Netlify.
  - Login con Google, muestra el cliente y Permitir/Cancelar.
  - Advierte si el `redirect_uri` no es `claude.ai`/`claude.com`.
  - Nunca se puede embeber (CSP `frame-ancestors 'none'`).
  - `npm run build:consent` y `npm run dev:consent` (local, `127.0.0.1:3000`).
- **Migración `006_mcp.sql`** (con `down`):
  - `user_flags.mcp_enabled`: solo un admin la escribe, y solo desde una sesión de la app (un token
    OAuth de un admin no puede).
  - Un token con `client_id` lee **su propio** `user_state` y su propio `mcp_changes`, solo con la
    flag activa (RLS restrictiva; sin la condición de fila propia, la política de admin le abría
    todos los usuarios). No escribe nada directo: ni `user_state`, ni `push_state` (rechaza un token
    OAuth antes de cualquier `return`, incluido el de conflicto, que devolvía el estado), ni
    `mcp_changes`, ni flags, ni otra tabla.
  - Escribe solo por `mcp_write` (SECURITY DEFINER), que exige un **secreto de servidor**
    (`mcp_config.write_secret`, ilegible para clientes) que solo tiene la función como
    `MCP_WRITE_SECRET`. El token solo, sacado de Claude y usado contra la API REST, puede leer los
    datos del dueño y nada más.
  - `mcp_write` = secreto + flag + `push_state` (CAS sobre `rev`, idempotente por `request_id`) +
    fila en `mcp_changes` (`before`/`after`), en una transacción. Rechaza cualquier escritura que
    pierda un entreno.
- **Lógica de las tools** (`frontend/src/lib/mcp-tools.js`): funciones puras y síncronas. Reutiliza
  el importador de IA de la app (`draft.js`: `draftFromImport`, `draftFromEdit`, `commitDraft`),
  `progression.js` y `onerm.js`.
  - `npm run build:mcp` la empaqueta en `supabase/functions/mcp/lib/` (React stub, sin locales).
  - `mcp-bundle.test.js` falla si el bundle quedó viejo.
- **Tools:**
  - Lectura: `get_overview`, `list_workouts`, `get_exercise_progress` (sesiones, e1RM Epley,
    próxima prescripción), `list_routines`, `get_routine`, `search_exercises`, `get_routine_format`
    (el prompt de IA de la app) y `list_recent_changes`.
  - Escritura: `create_routines` (en una carpeta; si trae días, crea un plan nuevo que nunca se
    activa), `update_routine` (mismo id, conserva historial y horario; exige la `version` que dio
    `get_routine` y responde `stale` si la rutina cambió desde entonces, también en cada reintento) y `undo_change` (solo si lo
    que escribió sigue intacto).
  - Los nombres que no se resuelven se rechazan con sugerencias; nunca se crea un ejercicio propio.
  - Las escrituras se reintentan hasta 3 veces si hay conflicto de CAS.
- **Inyección de prompts:**
  - Las `instructions` del servidor declaran que los nombres y textos del usuario son datos.
  - Las entradas pasan por schemas zod (las claves desconocidas se descartan) y tienen topes: 10
    rutinas por llamada, 20 ejercicios por rutina, 32 KB.
  - Ninguna tool borra entrenos ni toca el entreno activo.

**Verificación (local)**
- **Tests:** 650 Vitest (26 de `mcp-tools` y el test de bundle) y 53 en `supabase/tests`. De estos,
  22 son del MCP: flujo OAuth real (DCR → authorize → consentimiento → token), denegar, flag
  apagada (403 y la BD también rechaza), aislamiento entre usuarios, CAS con carrera y con `rev`
  viejo, undo, rechazo de escrituras directas, APK v1, flag apagada que corta un token ya emitido,
  y uno por cada hallazgo de Codex (abajo).
- **Review de Codex** (snapshot saneado, `gpt-6.1-sol`, esfuerzo alto): 6 hallazgos P1, todos
  reales. 4 de los 5 de la BD se reprodujeron con tests antes de arreglarlos:
  1. El token OAuth podía llamar `mcp_write` directo con cualquier estado (ej. `{}`) y sin auditoría
     → secreto de servidor.
  2. El token OAuth de un admin podía cambiar flags → flags solo desde sesiones de la app.
  3. El token OAuth de un admin leía el estado de todos → condición de fila propia.
  4. Con la flag apagada, `push_state(p_base_rev = -1)` devolvía el estado entero en la rama de
     conflicto → chequeo al principio de `push_state`; el log también exige la flag.
  5. Filas de `mcp_changes` falsificadas convertían `undo_change` en un reemplazo arbitrario →
     solo `mcp_write` escribe el log.
  6. `update_routine` con una copia vieja pisaba en silencio una edición del teléfono →
     `version` obligatoria.
- **Segunda review de Codex** (sobre los arreglos): los 6 se sostienen. Encontró 4 más, arreglados
  con tests que fallaban antes:
  1. P1: el catálogo de ejercicios del servidor es compartido entre cuentas, y un ejercicio propio
     con id de uno del catálogo (o `__proto__`) lo pisaba para el siguiente usuario →
     `registerCustom` ignora ids existentes o reservados.
  2. P1: el `down` dejaba a un token OAuth ya emitido como una sesión completa de la app → ahora
     el `down` saca el MCP pero deja a los tokens OAuth sin acceso. Hay un paso de remoción total,
     comentado, para cuando el OAuth server esté apagado y los tokens hayan vencido.
  3. P1: la `version` no cubría el nombre de un ejercicio propio, y un renombrado en el teléfono
     hacía que la copia vieja resolviera a otro ejercicio → la versión incluye la unidad y los
     ejercicios propios que usa la rutina.
  4. P2: un entreno registrado entre la lectura y la escritura del MCP daba error en vez de un
     conflicto reintentable, y un replay podía fallar → `mcp_write` responde primero al replay,
     después bloquea la fila y compara `rev`, y recién al final revisa los entrenos.
- **Ciclo `down` → `up`** en local, dos veces: con el `down` aplicado, un token OAuth emitido antes
  no lee ni escribe nada y la app sigue sincronizando; tras `up`, todo verde.
- **Navegador** (Playwright sobre la página de consentimiento): login → Permitir → `claude.ai/…?code`
  → token del usuario con refresh. Con un `redirect_uri` ajeno aparece la advertencia.
  Capturas: `_private-fixtures/screens/consent-*`.
- **Emulador LOCAL** (1.5.1-local, usuario sintético):
  - La rutina creada y la edición por MCP aparecen tras el sync.
  - El plan nuevo no queda activo, sin conflictos.
  - El servidor no se mueve de `rev` al recargar (sin bucle).
  - Capturas: `f5-before`, `f5-after-plan`.
- **Arreglado de paso:** `npm run test:db` no podía cargar `sync-v2-client.test.mjs` desde la Fase 4d
  (`import.meta.glob`/`env` de Vite en Node). Ahora usa `supabase/tests/vite-shim.mjs`.

**Producción — aplicada el 2026-12-03 con OK del dueño:**
- El dueño configuró en el panel: Site URL = sitio de Netlify (antes `http://localhost:3000`, que no se
  usaba), redirect `https://opengym-consent-5031e3.netlify.app/**` (siguen `opengym://auth/callback`
  y `http://localhost:5173/**`), OAuth Server activo con path `/oauth/consent` y DCR.
- Respaldo de `user_state` (2 filas): `backup.user_state_20261203_pre006` (esquema no expuesto por la
  API) y `_private-fixtures/backup-user_state-20261203-pre006.json`.
- `006_mcp` aplicada con `apply_migration` (queda en `list_migrations`); `mcp_enabled` solo para el
  único admin; secreto de 64 caracteres generado en la terminal, en `mcp_config` y como
  `MCP_WRITE_SECRET` de la función, sin pasar por el chat.
- `supabase functions deploy mcp` (CLI, `verify_jwt=false` de `config.toml`).
- Verificado desde afuera: 401 con `resource_metadata`, PRM con el issuer correcto, token basura
  401; con la clave anónima `mcp_config`, `user_flags` y `mcp_changes` dan 42501 y `user_state` vacío.
- Falta: el dueño agrega el conector en claude.ai y probamos lectura, creación, edición y undo.

Pasos originales:
- Verificado en solo lectura (2026-12-03): el `push_state` de producción es idéntico al de 005 (sin comentarios), así que 006 lo reemplaza sin perder lógica. Todavía no hay tablas del MCP.
1. Respaldo de `user_state`.
2. Verificar el Site URL y que `opengym://auth/callback` siga en la lista de redirects. Agregar la URL
   de Netlify (`https://<sitio>/**`) a la lista.
3. Dashboard → Authentication → OAuth Server: activar, con path `/oauth/consent` y DCR. El Site URL
   pasa a ser el sitio de Netlify (el login de la app usa `redirectTo` explícito).
4. Aplicar `006_mcp.sql` y activar `mcp_enabled` solo para el dueño. Generar un secreto aleatorio
   (≥32 caracteres, sin pasar por el chat): `INSERT INTO mcp_config VALUES ('write_secret', …)` y el
   mismo valor como secreto de la función, `MCP_WRITE_SECRET`.
5. `supabase functions deploy mcp` (con `verify_jwt=false` desde `config.toml`).
6. Deploy de `consent/dist` en Netlify. ✅ 2026-12-03 (con OK del dueño): `https://opengym-consent-5031e3.netlify.app`, redeploy con `cd frontend && npm run build:consent && npx netlify-cli deploy --dir consent/dist --prod --no-build`. Headers verificados (CSP `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `no-store`) y `/oauth/consent` sirve la página.
7. claude.ai → Customize → Connectors → Add custom connector →
   `https://<ref>.supabase.co/functions/v1/mcp`.
8. Prueba real: lectura, creación, edición y undo.

**Rollback**
- Cortar el acceso: `mcp_enabled = false` (efecto inmediato, también para tokens ya emitidos).
- Migración: `down/006_mcp.down.sql` deja a los tokens OAuth sin ningún acceso. La remoción total va
  comentada al final del script y solo se hace con el OAuth server apagado y los tokens vencidos.
- Función: borrarla o volver a la versión anterior.
- OAuth: desactivar el OAuth server o DCR (no afecta el login de la app).
- Datos: `undo_change`, o el `before` de `mcp_changes`, o el respaldo.
- No hace falta una APK nueva.

**Primera prueba real (2026-12-03, Claude con datos del dueño).** Funcionó de punta a punta:
`version`/`stale`, `unresolved` con sugerencias, undo con `changed_since`. Bugs encontrados y
arreglados (test primero):
1. Nombres mal codificados en el catálogo de upstream (`sled 45в°` → `sled 45°`, 4 nombres). Las
   rutinas y entrenos guardan ids, así que no hay datos para migrar. La app lo ve con la próxima APK.
2. y 3. Búsqueda sin ranking (cortaba en orden alfabético) → primero lo que el usuario entrena, después
   la frase completa (en inglés o el nombre en español del catálogo curado), después lo común. Agrega
   `nameEs` y `usedByYou`. `available` solo existe si el usuario configuró su equipamiento (ahora la
   descripción lo dice).
4. y 5. `get_exercise_progress` tomaba la primera rutina con el ejercicio (de un plan inactivo) →
   ahora hay una prescripción por rutina (`prescriptions`), la del plan activo primero, con
   `inActivePlan`.
6. Las sesiones con pesos mezclados se resumían con el máximo → ahora `sets: [{w, r}]`.
7. `missedInARow: 19`: contaba como fallos las sesiones sin objetivo y los sustitutos → solo se juzga
   contra un objetivo real (`hitTarget: null` si no hay), al peso actual. **Bug de la app**:
   `nextPrescription` contaba fallos desde la última sesión buena, así que después de un deload
   seguía deloadeando en cada sesión (lineal y doble; en Greyskull es intencional). Ahora cuenta
   fallos seguidos con la misma carga. Llega al teléfono con la próxima APK; el MCP lo usa al
   redeployar.
8. Peso de la plantilla menor que el real: es por diseño (la plantilla es el punto de partida y la
   app prescribe desde el historial al empezar el entreno). `get_routine` ahora devuelve `current`
   con el peso de la plantilla, el último peso levantado y la próxima prescripción.
- Además: `list_workouts` rechaza `from > to` (`bad_range`) y trae `routineId` y el `target` de cada
  ejercicio. `get_overview.activePlan.weekIds` da los ids. Un undo devuelve su propio `change_id`
  y se puede deshacer (deshacer el undo de una creación vuelve a agregar las rutinas).
**Conector v2 (2026-12-03, pedido del dueño después de la prueba):**
- `patch_routine(id, version, ops)`: `update_exercise`, `replace_exercise`, `add_exercise`,
  `remove_exercise`, `move_exercise`, `rename`. Aplica las ops sobre el documento de
  `get_routine` y pasa por `updateRoutine` (misma verificación de versión, nombres, límites y
  registro). Con datos reales, cambiar un campo deja intactos los demás ejercicios.
- `delete_routine(id)`: solo rutinas que creó el conector (según `mcp_changes`), nunca entrenadas
  ni del plan activo. Se puede deshacer y la rutina vuelve a su lugar.
- `revert_changes(since_change_id, dry_run=true)`: en vez de snapshots, deshace en orden todos los
  cambios del conector desde uno dado (los del log, máx. 50), como UN cambio que también se puede
  deshacer. Lo que el teléfono editó después se saltea y se informa; nunca se pisa. No hace falta
  retención: el log ya guarda cada `before`. Los cambios revertidos figuran `undone` en
  `list_recent_changes` y `undo_change` los rechaza.
- `get_training_summary(from, to)`: series de trabajo y volumen por músculo (`tg`) y semana
  (lunes), máx. 26 semanas.
- `list_workouts`: filtros `routineId`, `exercise` y `fields: "summary"`.
  `get_routine_format(catalogue=false)`: solo las reglas (2,4 KB en vez de 11 KB).
- Mancuernas: el dueño anota el peso de **una** mancuerna; las instrucciones lo dicen y el volumen
  lo cuenta así.
- Tests: 10 Vitest nuevos (675) y un test:db de punta a punta (54).

**Limitaciones**
- Solo Claude.
- El servidor responde en inglés; los nombres de ejercicio son los canónicos en inglés y Claude
  traduce.
- Undo solo mientras lo escrito sigue intacto.
- No edita entrenos ni el entreno activo (Fase 6).

### Fases 6–7 (se detallan al llegar)
- **6 Live Coach:** `active` sincronizado como subdocumento con revisión; comandos idempotentes;
  "solo hoy" vs "cambiar rutina".
- **7 Release:** regresión, backup/restore, RLS, APK firmada sobre la anterior, versión `1.5.0-b`.

## 4. Testing
| Capa | Comando | Qué cubre |
|---|---|---|
| Vitest | `cd frontend && npm test` | Lógica (484 base) |
| Playwright | `cd frontend && npm run test:e2e` | Smoke de pestañas, UI-01; flujos críticos de Fase 2 |
| Visual | `cd frontend && npm run test:visual` (actualizar solo a propósito con `-- --update-snapshots`) | Plan y entreno activo a 360/412 (`e2e/__screenshots__/`) |
| Integración DB | `supabase start && supabase functions serve` (otra terminal) y `cd frontend && npm run test:db` | RLS, escalada, sync v1/v2, MCP (OAuth real, flag, CAS, undo) |
| Android | `bash frontend/scripts/android-test.sh <snapshot>`; `node frontend/scripts/android-cdp.mjs …` | Checklist manual asistida |
Reglas: tests de bug primero (fallan antes del fix); fixtures sintéticos; no actualizar snapshots para
esconder bugs; CI (Fase 1): `npm test` + build sin secretos.

## 5. Agentes
- Claude: principal (contexto, arquitectura, sync, UI, verificación, docs). CodeGraph para consultas.
- Snapshot: `bash scripts/agent-snapshot.sh` (opcional `AGENT_DIFF=next..HEAD` → `REVIEW.diff`).
- Codex (`gpt-6.1-sol`; `-c model_reasoning_effort=high` para reviews): review del sync v2; 2.ª
  opinión de borrados; tests puntuales. Orca/Antigravity: no en Entrega 1.
- **Privacidad:** agentes secundarios solo sobre un snapshot saneado (`git archive HEAD`, sin `.git`,
  sin `.env*`, keystores ni datos personales) con chequeo previo de patrones; sandbox read-only para
  reviews; solo fixtures sintéticos; sus cambios vuelven como parche revisado.
- Desviación del plan registrada: la infraestructura de Playwright la hizo Claude directamente (era
  pequeña y el costo de coordinar no compensaba).

## 6. Runbook de despliegue y rollback
**Respaldo previo (usuario):** `supabase db dump --data-only -t public.user_state -t public.profiles
-f <fuera-del-repo>.sql` con el proyecto enlazado, o export desde el dashboard.

**Hotfix de seguridad 004 (urgente, independiente del resto):**
1. Respaldo. 2. Dashboard → SQL Editor → pegar `migrations/004_security_hardening.sql` → Run.
3. Verificar: con un usuario normal, `PATCH profiles {role:'admin'}` debe fallar; Admin sigue
   pudiendo deshabilitar cuentas. 4. Rollback (solo si rompe algo): `migrations/down/004_…down.sql`.
5. Revisar si algún perfil ya tiene `role='admin'` sin deberlo:
   `select id, email, role, updated_at from profiles where role <> 'user';`

**Sync v2 (tras Fase 1, orden compatible):** 1) migración 005 aditiva; 2) Edge Function v2 con rama
v1 intacta, verificada con la APK actual en cuenta `protocol=1`; 3) APK nueva solo al dueño (cuenta
→ v2), validar unos días; 4) amigos actualizan cuando quieran.
**Rollback:** Edge Function → redeploy del commit anterior (v1 ignora `rev`); migraciones → scripts
`down` (o dejarlas, no molestan); APK → hotfix con `versionCode` mayor (Android no permite
downgrade sin desinstalar = pérdida de datos); campos nuevos del estado son aditivos (test de carga
v2 en lógica v1); datos → restaurar dump o importar backup local; Git → revertir merge de la fase.

## 7. Decision log
| Fecha | Decisión | Motivo |
|---|---|---|
| 2026-12-01 | Fork + port selectivo (no migrar a upstream 1.4.5) | Simplicidad; upstream 25× más grande y con backend Node |
| 2026-12-01 | Variantes normal/offline/local con guard Vite+Gradle | Impedir empaquetar config equivocada |
| 2026-12-01 | Supabase local aplica `migrations/` como seeds (`supabase/config.toml`) + `supabase/local/00_local_only.sql` | Producción se aplicó por SQL Editor; no fingir historial de migraciones |
| 2026-12-01 | Hotfix 004 separado del sync v2 | Es urgente y desplegable solo |
| 2026-12-01 | `user_state.state_json` como autoridad (pendiente solo confirmación de logs) | Normalizadas nunca recibieron entrenos/rutinas; solo Admin las lee |
| 2026-12-01 | Fixtures de Playwright generados en el navegador desde `demoSeed.js` | Sin datos reales; mismos módulos que la app |
| 2026-12-01 | Sync v2 con base de 3 vías (último estado acordado) en vez de `_gen/_chg/_del` | Mismo resultado sin anotar cada edición; menos código tocado en la app |
| 2026-12-01 | Reglas legacy y de `rev/protocol` en un trigger de BD, no en la Edge Function | Valen para cualquier escritor, incluidas funciones ya desplegadas |
| 2026-12-01 | `_sid` (id de la copia local) en vez de heurística "dispositivo vacío" | Borrar el último registro es un borrado real; reinstalar/importar nunca borra |
| 2026-12-02 | Admin sin RPCs nuevas ni `user_flags` | La política RLS de lectura admin ya existía; las flags no hacen falta hasta MCP |
| 2026-12-02 | Export JSON conserva `set` numérico y añade `label` | Formato `opengym_history: 1` sin romper consumidores |
| 2026-12-02 | Merge de `phase/1-stability` a `next` sin desplegar | Puerta de Fase 1 pasada; producción espera OK del dueño |
| 2026-12-02 | Nombres ES por `exName()` sin tocar `ex.n` | Importadores, export y planes compartidos dependen del nombre EN |
| 2026-12-02 | Permiso de notificaciones al empezar el entreno | El diálogo aparecía en mitad de una serie |
| 2026-12-02 | Atrás sin hojas abiertas sigue yendo a Inicio | El entreno activo no se pierde y se retoma con "Seguir"; coherente con las pestañas |
| 2026-12-02 | Unir duplicados solo para ejercicios propios, sin borrar (`merged` + `S.exMerged`, aplicado tras cada merge del sync) | El historial y las APK viejas siguen resolviendo el id; otro dispositivo converge |
| 2026-12-02 | Ciclo de uniones → id menor | Determinista en todos los dispositivos, sin bucles de push |
| 2026-12-02 | Serie corta → Incompleta automática + una sugerencia (mantener / bajar a X), nada más automático | Autorregulación estándar; el dueño pidió UI sutil |
| 2026-12-02 | Piso de reps calculado, no guardado en la serie | Sin migración; vale para todo el historial |
| 2026-12-02 | Drops en el CSV como columna final, no como filas | Una reimportación no los convierte en series de trabajo |
| 2026-12-02 | MCP solo para Claude Pro (no ChatGPT Plus ni Gemini) | Docs oficiales: ChatGPT Plus no permite escribir con MCP propio; Gemini solo en EE. UU./inglés |
| 2026-12-02 | MCP sobre el documento `state_json` con `push_state` (CAS), no sobre tablas | Es la única autoridad; el teléfono fusiona lo escrito como otro dispositivo |
| 2026-12-02 | Tokens OAuth (`client_id`) limitados en la BD (RLS restrictiva + trigger + `mcp_write`) | Un JWT de usuario abre toda la API REST; la defensa no depende de la función |
| 2026-12-02 | Lógica de tools = libs de la app empaquetadas (`build:mcp`) con test de frescura | Mismas reglas que el importador de IA y la progresión; sin copias divergentes |
| 2026-12-02 | Verificar token con `auth.getUser`, sin `@supabase/server` | Evita rotar a claves JWT asimétricas en producción |
| 2026-12-01 | Variante `.local` vía `adb reverse` a 127.0.0.1 + network config solo en debug | 10.0.2.2 por http es contenido mixto dentro de la app https |

## 8. Pendientes del usuario 🔒
3. Decidir sobre `media/` y sobre purgar datos personales del historial Git.
4. Checkpoint de la Entrega 1.

## Handoff
- **2026-12-03 (cierre del día):** Fases 0–5 hechas, en producción y en el teléfono (APK 1.5.3).
  `dev` = `master` = `995e60b79`, subidas a origin. El conector funciona con Claude y con
  ChatGPT Plus (uno por vez). Siguiente, a elegir por el dueño: Fase 6 (Live Coach: el MCP lee y
  ajusta el entreno en curso) o Fase 7 (release: firma propia; hoy el teléfono usa firma debug y
  cambiarla obliga a reinstalar, así que va con export/import). Pendientes chicos: UI para ver
  copias "(conflicto)", ofrecer el respaldo de signout al volver a entrar, y la sugerencia de
  reps de "crunch floor" (21 con rango 12–15) que el dueño revisará.
- **2026-12-02 (sesión Fase 5):** el MCP para Claude está hecho y verificado en local (ver la
  sección Fase 5).
  - Commits `1ba387dc0` y el de los arreglos de la review de Codex, en `dev`, sin push. Producción
    sin tocar.
  - Siguiente: con OK del dueño, los pasos de "Producción" de la Fase 5, en orden.
  - Antes, el dueño crea el sitio en Netlify y confirma que tiene Claude Pro.
  - Para levantarlo en local: `supabase start`, `supabase functions serve` (lee
    `supabase/functions/.env` con `PUBLIC_SUPABASE_URL=http://127.0.0.1:54321` y
    `MCP_WRITE_SECRET` igual al de `supabase/local-post/99_mcp_secret.sql`) y
    `npm run dev:consent`.
- **Rama de trabajo:** solo `dev` (2026-12-02: todo lo de `next`/`phase/*`/`fix/*` se integró en `master` y `dev`, ramas borradas). Commits directos en `dev`; `dev` → `master` solo con OK del usuario.
- **Desplegado 2026-12-02 (OK del dueño):** respaldo previo en `_private-fixtures/prod-backups/
  2026-12-02-pre-005-{data,schema}.sql` y copia del teléfono en `_private-fixtures/phone-backup-2026-12-02/`;
  migración 005 aplicada; `sync-push` v4 desplegada (CLI, `verify_jwt` intacto); APK normal debug
  (1.4.0, versionCode 6, firma debug `7c53…30e1` = la instalada) sobre la app del dueño, datos intactos
  (74 entrenos; servidor tenía 51).
- **Hallazgo:** el teléfono no sincronizaba desde 2026-09-24: `gym_user` sin sesión de Supabase
  (authExpired silencioso, Ajustes decía "activa"). Fix `8c1375acc`: aviso + "Volver a iniciar sesión".
  Primera sync simulada con datos reales (marca `dirty`=1 → gana el teléfono): 74 entrenos, 0 pérdidas,
  4 rutinas "(conflicto)" = versiones viejas del servidor.
- **Re-login 2026-12-02 01:26:** se usó "Cerrar sesión" (respaldo automático `files/backups/
  opengym-signout-backup-*.json`, 74 entrenos) y al entrar el teléfono adoptó el estado viejo del
  servidor (51). Restaurado colocando ese respaldo con el `_sid` actual en `files/opengym-state.json`
  (simulado antes con la base real: 0 pérdidas). Resultado: servidor `rev=1, protocol=2`, 74 entrenos,
  12 rutinas (4 "(conflicto)" = versiones de septiembre, fuera de la semana). **Pendiente:** al iniciar
  sesión tras un cierre con respaldo, ofrecer restaurarlo (hoy solo es manual).
- **Bug en producción (corregido `fb19dde3a`):** la base guardada compartía objetos con el estado
  aplicado y `migratePlans` le añadía `key` → base ≠ servidor → cada ciclo veía "editado allá",
  restauraba rutinas borradas y subía en bucle (rev 1→9 en minutos). Ahora el store clona base y
  resultado. Verificado en el teléfono: estable (rev 10 sin cambios al forzar sync), 4 copias
  "(conflicto)" borradas por la UI → servidor rev 14, 8 rutinas, 74 entrenos.
- **Selector de día por carpetas (`7e5f4f2c8`):** asignar día / cambiar este día agrupa rutinas por
  colección (`components/RoutinePickList.jsx`, `e2e/day-picker.spec.js`). Instalado y verificado en el
  teléfono. Tests: 552 Vitest + 40 Playwright.
- **2026-12-02 (sesión Fase 3):** Fase 3 terminada en `dev` (`ba35a8eaf`..`c407aa018`, ver sección
  Fase 3). Sin push, sin merge a `master` y sin APK al teléfono: pendiente del OK del dueño. Siguiente:
  que el dueño pruebe la Fase 3 en el emulador o con una APK debug, y después la Fase 4 (Catálogo).
- **2026-12-03, segunda prueba real (Claude y ChatGPT, uno por vez): todo OK.** ChatGPT Plus sí
  usa el conector (15 herramientas, lectura y escritura). Arreglado: `get_routine.current`
  ignoraba la sesión hecha como sustituto, así que el último peso no coincidía con
  `get_exercise_progress`. Aclarado en las descripciones: tras un undo la versión vuelve a ser la
  misma (es un hash del contenido) y `revert_changes` incluye cambios de cualquier cliente. Las
  carpetas salen de las rutinas, así que no quedan carpetas vacías. Servidor limpio después de las
  pruebas (8 rutinas, 2 planes, 76 entrenos). Merge `dev` → `master` con OK del dueño.
- **2026-12-03 (OK del dueño):** APK **1.5.3** (versionCode 10, misma firma) instalada en el teléfono
  con discos al tocar, placas y temporizador; datos intactos (76 entrenos, 8 rutinas). Respaldo
  `_private-fixtures/phone-backup-2026-12-03/before-1.5.3.json`.
- **2026-12-03 (pedido del dueño): discos al tocar, placas de polea y temporizador libre.**
  - Hoja de discos: abre con los discos del peso actual; cada toque en un tamaño suma un par (por
    lado) y tocar un disco lo saca; "Usar X kg" escribe el total en esa serie y en las siguientes
    sin hacer que tenían el mismo peso (`applyLoad`). El tipo de carga, la barra y los discos del
    gym quedan abajo (los discos, plegados).
  - Tipos: Barra, Sin barra (antes "Un lado"), **Placas** (nuevo: `count × step`, `step` por
    ejercicio, 5 kg / 10 lb por defecto; las poleas arrancan en Placas) y No.
  - La línea bajo la serie es ahora una pastilla con ícono de disco y flecha (`◎ 25 por lado ›`,
    `◎ 7 placas ›`): se nota tocable sin texto nuevo.
  - Temporizador libre: el reloj de la cabecera abre 1/2/3/5/10/15 min; usa el temporizador del
    descanso (notificación, ±15 s, Saltar) y no toca series. Completar una serie lo reemplaza por
    el descanso normal. No pausa la duración del entreno.
  - La pastilla sugiere la combinación con menos discos, no la que se tocó (25+10 en vez de
    20+10+5): solo se guarda el peso.
  - Verificado en el emulador (OFFLINE) con capturas; tests: 679 Vitest, 90 Playwright.
- **2026-12-03 20:45 (OK del dueño):** APK **1.5.2** (versionCode 9, firma debug `7c53…30e1`) instalada
  en el teléfono desde `dev` (`43ab33c61`): trae el fix del deload repetido y los 4 nombres corregidos.
  Datos intactos (76 entrenos, 8 rutinas, mismos ids). Respaldo en
  `_private-fixtures/phone-backup-2026-12-03/`. Conector v2 desplegado en producción.
- **2026-12-02 22:40:** pedido del dueño: en Empezar, un día de descanso, "Otras rutinas" mostraba
  todas las rutinas mezcladas. Ahora salen en carpetas por plan, con la del plan activo abierta
  (`67a51e643`). APK **1.5.1** (versionCode 8) instalada en el teléfono: 75 entrenos y 8 rutinas,
  servidor en rev 19 y estable.
- **2026-12-02 22:30 (OK del dueño):** `dev` → `master` (fast-forward, `d45a283ef`). APK normal debug
  **1.5.0** (versionCode 7) instalada en el teléfono con la misma firma `7c53…30e1`, sobre la app y
  con los datos intactos (75 entrenos, 8 rutinas). Respaldo previo en
  `_private-fixtures/phone-backup-2026-12-02b/`. El servidor quedó estable en rev 19, sin pushes al
  arrancar. Siguiente: el dueño prueba las Fases 3 y 4 en el gimnasio; después, el plan de la Fase 5
  (MCP para coaching y generación de planes). El dueño quiere usar sus suscripciones (ChatGPT Plus,
  Claude, Gemini Pro), no pagar una API. Solo si ninguna permite un conector MCP remoto, la alternativa
  es Apps Script.
- **2026-12-02 (sesión Fase 4):** Fase 3 y Fase 4 (Catálogo) en `dev` y subidas a origin, **sin
  merge a `master`** (falta el OK del dueño) y sin APK al teléfono. Siguiente: Fase 5 (MCP), que primero
  necesita un plan.
- **Próximo chat (anterior):** trabajar en el emulador (variantes offline/local). Pendiente: merge next→master y
  push (OK usuario), luego Entrega 2 / Fase 3 (discos, drop sets, reps reales, RIR). Mejoras: ofrecer
  restaurar backup de signout tras re-login; UI y tope para `_conflicts`.
- **Siguiente tarea (hecho el re-login):** el dueño inicia sesión de nuevo en el teléfono → verificar en servidor
  `rev>0, protocol=2`, 74 entrenos. Validar unos días; luego merge `next`→`master` (OK) y Entrega 2
  (Fase 3). Fase 7: el teléfono usa firma **debug**; pasar a firma release exige reinstalar (pérdida de
  datos locales) → planificar con export/import antes.
- **APK `.local`:** `VARIANT=local bash frontend/scripts/android-test.sh`; sesión de prueba creando un
  usuario sintético en el stack local e inyectándola en `localStorage['sb-127-auth-token']` + reload
  (el login es solo Google).
- **Entorno:** ver `AGENTS.md`. Supabase local: `supabase start` (+ `supabase functions serve` para
  tests de sync). App de pruebas en emulador: `openGym OFFLINE` sembrada con
  `D:\Proyectos\GYM\_private-fixtures\state-native.json` (re-sembrar con
  `SKIP_BUILD=1 bash frontend/scripts/android-test.sh <snapshot>`).
- **Producción:** MCP `supabase` (solo lectura, uso diario) y `supabase-admin` (escritura; solo migraciones/deploys autorizados). Desde ahora `list_migrations` registra lo aplicado por MCP.
- **No hacer:** instalar la variante normal sobre la app logueada del emulador; tocar producción;
  pasar datos reales a agentes secundarios.
