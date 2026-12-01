# OpenGYM-B — Propuesta técnica V1.0

**Fecha:** 1 de diciembre de 2026  
**Estado:** propuesta para revisión e implementación incremental; no implementada.  
**Repositorio:** https://github.com/Javier12301/OpenGYM-B (privado, rama `master`).  
**Upstream de referencia:** https://github.com/DuarteSantos8/openGym (rama `main`; fijar SHA exacto durante la auditoría).

## 1. Objetivo y alcance

Mejorar la experiencia personal de entrenamiento en Android: planificar, registrar series con precisión, consultar progreso y conversar con un asistente externo que conozca la sesión y pueda modificarla con autorización, sin copiar prompts ni JSON. Mantener la app rápida, compacta, offline-first, sin monetización ni APIs de IA pagas como requisito. Los amigos que ya usan la aplicación no deben experimentar cambios incompatibles; el conector se habilitará individualmente cuando sea útil y estable.

### No objetivos de esta versión

- Reescribir la aplicación o migrar React, Capacitor, SQLite o Supabase sin necesidad demostrada.
- Reemplazar el backend propio por Docker/upstream, añadir un VPS, NestJS o un proveedor de modelos pago.
- Crear un chat IA dentro de la app, monitorizar al usuario continuamente, sincronizar el cronómetro por segundo, integrar wearables o implementar funcionalidades sociales.
- Eliminar permanentemente ejercicios o historial para simplificar la interfaz.
- Publicar el conector en una tienda, cambiar el plan de suscripción o habilitar otros usuarios sin aprobación.

## 2. Base técnica y evidencia disponible

Se verificó acceso de lectura y escritura al repositorio privado mediante GitHub. Se leyeron `README.md`, `frontend/package.json`, `migrations/001_initial_schema.sql` y parte de las funciones `supabase/functions/sync-push/index.ts` y documentación asociada en la investigación previa. El README describe React/Vite + Zustand, Capacitor 7 + SQLite, Supabase PostgreSQL/RLS/Auth Google PKCE, Edge Functions de push/pull, frontend web y un modo local/self-hosted. El manifiesto indica versión 1.4.0 y Vitest. La cantidad de tests anunciada por README no equivale a una ejecución verificada.

**Riesgo central confirmado por README:** `S.active` es local y no se sincroniza. El pull se basa en `user_state.state_json`; existe sincronización de tablas normalizadas, pero la resolución actual usa Last-Write-Wins sobre el estado completo. Escribir solo en `routines` o `routine_exercises` desde MCP puede dejar el snapshot desactualizado y perder cambios en el siguiente push. Hay que verificar el código real y diseñar un canal seguro de mutaciones antes de habilitar escrituras remotas.

Las capturas del usuario muestran:
- Plan semanal con títulos de rutinas superpuestos a los días; mezcla de español e inglés.
- Cronómetro flotante que oculta contenido y acciones, contraste insuficiente y navegación inferior ocupando espacio.
- Catálogo con ejercicios propios y nombres mezclados; riesgo de duplicados y sustituciones poco útiles.
- Pantalla de serie con peso, repeticiones, check, historial y sugerencia de progresión.
- Clasificador existente al tocar el número de serie: tipo trabajo/calientamiento y resultado completada/fallada/inválida. Se debe reutilizar, no reemplazar su modelo a ciegas. Una W aparece seguida de 2 y 3; confirmar la semántica de conversión de series y corregir numeración/UX.

No se ha clonado el proyecto en la máquina local, comparado el historial Git completo, inspeccionado todo el frontend, ejecutado tests, conectado la base de datos real ni desplegado el servidor. La búsqueda de código privada no devolvió resultados en la investigación previa. El agente local deberá completar estas comprobaciones.

## 3. Restricción de clientes IA y decisión de arquitectura

MCP (Streamable HTTP, HTTPS) es el contrato interoperable. Supabase documenta un servidor MCP propio con Edge Functions, OAuth 2.1, middleware y cliente sujeto a RLS. No confundirlo con el MCP administrativo de Supabase: el asistente de entrenamiento solo debe ver herramientas de OpenGYM, no SQL libre ni acceso de administración al proyecto.

- **Claude:** la documentación indica conectores remotos también para Free (un conector personalizado). Instalar desde web/desktop si la instalación móvil no está disponible; probar lectura, escritura y uso real en Android.
- **ChatGPT:** documentación de soporte consultada el 01/12/2026: MCP completo personalizado en Business y Enterprise/Edu web; Pro puede conectar servidores de lectura; conexión personalizada móvil no disponible según esa guía. Plus con escritura en Android no se debe prometer. Revisar capacidades del usuario y alternativas oficiales en el prototipo; no cambiar de plan sin permiso. Conservar un único MCP estándar. Si no funciona, usar Claude; no bloquear mejoras de la app por esto.
- **Supabase Free:** estimar y medir consumo actual y adicional. Referencia publicada: 500 MB de base de datos, 500.000 invocaciones de Edge Functions y 2 millones de mensajes Realtime mensuales (revalidar en dashboard antes de desplegar). No añadir suscripciones ni recursos pagos por defecto. Considerar pausas de proyectos gratuitos, límites de cada asistente y disponibilidad de OAuth en el proyecto.

```mermaid
flowchart LR
  A[Android / React / Capacitor] <--> L[SQLite local]
  A <-->|Sync y recuperación al volver| B[Supabase PostgreSQL / RLS]
  B -->|Realtime: señal de cambio| A
  B <--> M[Edge Function MCP / OAuth]
  M <--> C[Claude]
  M <--> G[ChatGPT si compatible]
```

El móvil conserva el control del entrenamiento, la IA consulta el último estado confirmado y propone operaciones limitadas. No hay observación continua ni garantía de que el asistente reciba eventos espontáneamente. La app debe recuperar cambios pendientes al regresar del chat, aunque Android suspenda el WebView o Realtime se desconecte.

## 4. Roadmap y puertas de aceptación

### Fase 0 — Entorno, respaldo y auditoría reproducible

- Clonar OpenGYM-B y upstream en directorios separados; opcionalmente configurar el remoto upstream. Registrar SHA de ambas ramas, versión, licencia AGPL y diferencias. No hacer merge masivo ni forzar el historial.
- Revisar estructura, AGENTS.md existente, lockfile, scripts, estado, sincronización, migraciones, catálogo, importador JSON, clasificación y progresión. Mapear pantallas y componentes; descubrir código equivalente en upstream y anotar commit/path/licencia.
- Crear rama de trabajo, baseline de pruebas y capturas de los bugs actuales. Mantener los cambios del usuario sin sobrescribirlos.
- Configurar entorno de prueba aislado: fixtures ficticias, Supabase local o proyecto staging si hay cupo gratuito, identidad de prueba y APK debug. Evitar conectar el emulador por defecto a producción.
- Preparar Android Studio, SDK/AVD, ADB, Live Reload de desarrollo, inspección WebView y Playwright. Agregar scripts reproducibles y guías al repo, no asumir scripts que todavía no existen.
- Crear documento de decisiones y checklist de pruebas por fase.

**Salida:** inventario de archivos y diferencias, baseline de build/test, capturas, comandos reproducibles y plan de adaptación upstream. Si hay fallos preexistentes, registrarlos separados. Nada de producción modificado.

### Fase 1 — Spike MCP (lectura, en paralelo con tareas de UI una vez lista la base)

- Leer MCP y documentación del upstream; reutilizar contratos y cálculos útiles, no su backend self-hosted completo.
- Crear Edge Function experimental en staging con una sola herramienta de lectura (por ejemplo `get_workout_history` con límite pequeño y datos ficticios). Probar descubrimiento, llamada y autenticación usando MCP Inspector.
- Configurar OAuth compatible con ambos clientes, comprobar metadata/redirects/PKCE y requisitos de claves de firma asimétricas. Si el proyecto usa JWT legacy, no rotar claves en producción sin migración y aprobación.
- Implementar feature flag de acceso por usuario, apagada por defecto y validada en backend en cada operación. Validar identidad autenticada, expiración, audiencia/scope cuando aplique y RLS. No poner service_role, tokens ni secretos en frontend, prompts o Git.
- Probar conexión desde Claude web y Android; comprobar opciones reales disponibles en cuenta ChatGPT. Registrar tabla por cliente: instalación, login, lectura, escritura futura, móvil y voz (si interesa). Usar HTTPS público autenticado; no exponer localhost ni permitir acceso anónimo a datos.
- Estimar cuotas; no activar billing.

**Salida / go-no-go:** una herramienta devuelve solo registros del usuario habilitado; una cuenta no habilitada y una llamada sin token son rechazadas. Al menos un cliente útil comprobado en teléfono o limitación documentada. Si ningún cliente móvil funciona, pausar fases de escritura/Live Coach y continuar mejoras locales. No confundir un éxito en Inspector con compatibilidad del asistente final.

### Fase 2 — Estabilidad, UI mobile-first y fixes upstream

- Corregir Plan: día separado del título, wrap/truncamiento controlado, anchos flexibles y accesibilidad. Evitar repetir el nombre del día si ya está en su columna sin alterar nombre almacenado.
- Cronómetro: barra compacta, fondo sólido, controles claros y espacio reservado sobre navegación inferior; scroll y safe areas, teclado e insets. Mantener +/-15 s y saltar; calcular tiempo desde instante de fin para sobrevivir a background.
- Simplificar tarjetas, badges, encabezados y márgenes. No rediseño masivo. Mantener el check de serie como acción principal y las opciones avanzadas bajo demanda.
- Traducir etiquetas de interfaz y nombres visibles de ejercicios mediante localización centralizada, conservando IDs y alias.
- Adaptar fixes upstream compatibles con cambios pequeños y tests; evitar introducir coach API o dependencias ajenas. Revisar mejoras de búsqueda, temporizador, IDs de series y progresión.

**Salida:** Plan con títulos largos sin solapamiento ni scroll horizontal, cronómetro no oculta acciones, controles accesibles con teclado/gestos/tres botones y fuentes ampliadas. Baseline de screenshots aprobada; build debug funcional.

### Fase 3 — Calculadora de carga y registro preciso de series

**3A. Calculadora rápida**
- Acceso junto al campo de peso, sin pantalla independiente ni obligación de uso. Manual sigue disponible.
- Discos: cantidad por peso de disco (1,25; 2,5; 5; 10; 15; 20; 25; 35 kg y personalizado), modo total o por lado, peso de barra/base configurable. Total = suma(cantidad × kg) × factor (1 total, 2 por lado) + base.
- Lingotes: cantidad entera de bloques y peso unitario configurable, incluyendo decimales; carga nominal = cantidad × peso unitario (+ offset inicial si el equipo requiere). No confundir resistencia mecánica efectiva con carga indicada; usar una convención consistente por máquina.
- Guardar configuración por ejercicio/equipo y usuario; distinguir kg por mancuerna de total cuando corresponda, evitando reinterpretar historial. Validar valores finitos, no negativos, cantidades enteras, límites razonables y formato decimal coma/punto. Al aplicar, modificar solo la serie seleccionada; cancelar no altera datos.
- Ejemplos: 5 discos de 20 kg en total sin base = 100 kg; 2 discos de 20 kg por lado + barra de 20 = 100 kg; 9 lingotes de 5 = 45 kg.

**3B. Clasificador y repeticiones reales**
- Reutilizar menú actual (tipo y resultado). Simplificar toggles mutuamente excluyentes a selección única; mantener acceso desde número de serie y flujo normal de check rápido.
- Mantener semántica de trabajo/calientamiento e inválida; considerar etiqueta «Incompleta» para objetivo no alcanzado sin renombrar internamente estados existentes sin migración. Separar resultado respecto al objetivo de esfuerzo/fallo (RIR/RPE opcional, nunca inventarlo). RIR 0 no implica automáticamente un intento de repetición fallido.
- Mostrar W, 1, 2, 3 para un calentamiento adicional y tres series de trabajo. Si se reclasifica una serie ya planificada como W, no añadir silenciosamente trabajo extra: indicar cuántas quedan y ofrecer añadir si corresponde.
- Permitir editar peso/reps reales; si objetivo 10–12 y se hicieron 8, guardar 8 y no marcar objetivo cumplido. No perder el plan original.

**3C. Drop sets**
- Agregar segmentos de carga descendente vinculados a una serie principal, con peso y reps reales; varios drops, edición, cancelación y persistencia offline. No confundirlos con series independientes tras descanso normal. Representación compacta: D o subfila indentada desde menú de la serie.
- Ejemplo: 40 × 5 + 20 × 7 = 340 kg de volumen, no 40 × 12 = 480. La serie principal no cumple un objetivo 10–12 a 40 kg por completar 7 reps a 20 kg.
- Volumen: sumar segmentos válidos reales; calentamientos e inválidas fuera de estadísticas según reglas actuales; drop segments no cuentan como nuevas series convencionales ni disparan PR/progresión convencional inicialmente. Mantener historial real de series incompletas. Verificar todas las vistas y exportaciones/importaciones; no duplicar volumen.
- Diseñar representación con IDs estables, compatibilidad con SQLite, snapshots, tablas normalizadas y API. Elegir estructura exacta tras inspección de la actual; migraciones aditivas, lectura compatible de datos viejos y pruebas de rollback. No reinterpretar registros pasados.

**Salida:** flujo manual tan rápido como antes, calculadora precisa, registro de drop set persiste y se exporta/sincroniza, progresión no sugiere aumentar peso por un objetivo no cumplido. Probar en emulador antes de aprobar.

### Fase 4 — Catálogo y equipamiento real

- Mostrar favoritos, recientes, ejercicios frecuentes y disponibles en el gimnasio primero; acceso al catálogo completo mediante filtro. No borrar los ~1.300 ejercicios que menciona README.
- Perfil de equipamiento por usuario/gimnasio: barra, mancuernas, poleas, press sentado con discos, sentadilla péndulo, prensa 45°, curl femoral acostado, hip thrust, extensión y gemelos; lista inicial a confirmar y editable.
- Búsqueda bilingüe y por alias (incluidos nombres históricos y ejercicios propios). Mantener nombre visible en español y resolver ID estable.
- Revisar duplicados y sugerir vinculación/reemplazo conservando referencias de rutinas, historial, PR y medios. No fusionar irreversiblemente ejercicios diferentes; pedir aprobación de correspondencias ambiguas.
- Alternativas según músculo, patrón y equipamiento disponible; la carga no se transfiere automáticamente entre máquinas, pesos libres o dominadas asistidas. Conservar esquema OpenGYM JSON y alternatives como respaldo.

**Salida:** encontrar ejercicio habitual con pocos toques, alternativas reales y resultados de búsqueda en ambos idiomas. No romper referencias antiguas.

### Fase 5 — Gestión de planes por MCP (solo tras superar spike)

- Herramientas de lectura: `list_routines`, `get_week_plan`, `get_routine`, `search_exercises`, `get_equipment`, `get_workout_history`, `get_progress`.
- Herramientas de escritura: `create_routine`, `update_routine`, `set_week_plan`, y opcional `archive_routine` / `delete_routine` con confirmación explícita. Nombres orientativos: adaptar contratos del upstream tras auditoría.
- Reutilizar validación del importador JSON (`opengym_routine: 1`, kg, reps/rangos, sets, warmups, superset, alternatives, tiempo/cardio) y lógica de progresión existente. Usar IDs resueltos, no nombres ambiguos; distinguir rutina base de sesión efectiva tras progresión.
- Resolver previamente conflicto snapshot/tablas. Propuesta mínima: comandos idempotentes versionados con confirmación y aplicación por el mismo dominio de estado, o refactor acotado de entidades con revisiones/CAS. Definir una única autoridad por dato; no implementar doble escritura no coordinada. El asistente debe distinguir pendiente de aplicado y devolver versión/estado real.
- Mutaciones con `request_id` único, versión esperada, validación y audit log. No editar otras cuentas, no permitir consultas SQL arbitrarias, no borrar historial desde MCP. Rechazar cambios sobre revisiones obsoletas y mostrar conflicto con instrucciones de relectura.

**Salida:** crear y editar una rutina desde chat, verla en móvil, reiniciar, sincronizar de nuevo y verificar que permanece intacta; repetir una petición no duplica; rechazo de cambios ajenos o ambiguos. Importación JSON se conserva.

### Fase 6 — Live Workout Coach

- Incorporar sesión activa sincronizable sin abandonar SQLite ni offline-first. Propuesta de entidades: `active_sessions` (owner, id, status, revision, updated_at y estado necesario), `session_commands` (idempotencia, versión esperada, estado pendiente/aplicado/rechazado), `coach_notes` (vinculadas a sesión/ejercicio, texto, fecha, origen). Revisar nombres y estructura contra código existente.
- Guardar local al iniciar, completar/editar serie, cambiar ejercicio y finalizar. Cola durable para sincronizar acciones offline; enviar cambios relevantes, no ticks del cronómetro. Una sesión cerrada no admite nuevos comandos activos. Definir recuperación ante app matada, expiración y sesiones simultáneas.
- Realtime solo como señal de novedades: al retomar app, reconectar o recibir señal, recuperar cambios/versión y deduplicar. Mostrar última sincronización; el asistente reporta timestamp y datos desactualizados sin inventar lo no registrado.
- Tools: `get_active_workout`, `replace_active_exercise`, `update_active_targets`, `add_coach_note`; `log_set` opcional posterior con datos reales aportados por usuario. Limitar reemplazo a pendientes; si se completó parte de ejercicio, conservar series y crear ajuste explícito o rechazar. No sobrescribir resultados ya registrados.
- Distinguir «solo hoy» (por defecto para cambios de sesión) de «cambiar rutina» (acción separada y explícita). Guardar recomendaciones consultables en app sin popups intrusivos. Desconexión no impide entrenar ni registrar series; no prometer cambios remotos aplicados hasta confirmación.
- Asistente usa objetivo, historial, RIR real, equipamiento y descanso si disponibles. No inventar peso/fallo; ante dolor recomienda detener el ejercicio afectado y no prescribir tratamiento. No aumentar carga automáticamente sin autorización.

**Ejemplo de aceptación:** usuario registra 35×12, 40×12 y 40×5 + 20×7. Abre Claude, solicita reemplazar siguiente press ocupado. El asistente lee la sesión, propone alternativa disponible con carga prudente que se confirma; al regresar a OpenGYM aparece cambio en sesión de hoy y nota opcional, sin alterar series terminadas, cronómetro ni rutina permanente. Si está offline, se informa la última versión y el estado pendiente.

### Fase 7 — Release, hardening y habilitación gradual

- Ejecutar suite completa, revisar migraciones, backup/restore probado, seguridad RLS, autenticación y revocación, auditoría, logs sin tokens ni datos innecesarios. Validar límites del plan Free y no contratar recursos.
- Build release firmado por usuario/entorno autorizado; confirmar que actualización sobre APK anterior conserva SQLite e historial; probar dispositivo real y uso en gimnasio.
- Feature flag solo para cuenta propietaria, kill switch y opción de desconectar/revocar. Otros usuarios conservan comportamiento habitual. Habilitar amigos por consentimiento y decisión posterior; cada uno autentica su propia cuenta y usa su asistente.
- Release notes, evidencia de tests, riesgos conocidos y plan de rollback; no publicar ni hacer merge a master sin autorización. No prometer cero errores, sino criterios verificables.

## 5. Testing: entorno Android y automatización

### Setup local (agente con terminal y SDK disponibles)

```bash
# Comandos existentes según README/manifiesto; ejecutar desde raíz de OpenGYM-B
cd frontend
npm ci             # si existe lockfile compatible; en caso contrario revisar gestor
npm test
npm run build:mobile
npx cap open android
# En otra terminal, con platform-tools en PATH:
adb devices
```

Android Studio Device Manager: AVD pequeño (~360 dp de ancho) y habitual (~412 dp), Android 15/16 si SDK y recursos lo permiten, y comprobar la configuración real del teléfono. Probar fuentes al 100% y ampliadas, teclado abierto, orientación admitida, navegación por gestos/tres botones, safe areas. En web usar viewports CSS 360/384/412/768 y escritorio; dp Android y CSS px no son equivalencias garantizadas, medir el viewport real. Evitar usar datos o credenciales personales como fixtures.

Live Reload: usar Vite y configuración dev de Capacitor 7 conforme a su documentación; emulador accede al host mediante `10.0.2.2` o `adb reverse` según configuración. Validar OAuth/SQLite en build real, no solo Live Reload. No empaquetar URL dev ni permitir tráfico claro en release. Inspeccionar WebView debug desde `chrome://inspect` y Logcat. ADB captura pantalla y permite acciones; no depender de coordenadas fijas si hay selectores mejores.

```bash
adb shell screencap -p /sdcard/opengym-test.png
adb pull /sdcard/opengym-test.png
```

Proponer scripts `test:e2e`, `test:visual`, `test:android` y `dev:mobile` una vez implementados; no afirmar que ya existen. Usar Playwright con fixtures deterministas, reloj controlado, animaciones deshabilitadas para screenshots y baseline versionada por entorno. Mantener emulador Android para comportamiento WebView/nativo real; Playwright emulado no lo reemplaza. No agregar Appium inicialmente; evaluar UIAutomator/Maestro solo si ADB y Playwright no cubren flujos importantes.

### Matriz mínima de pruebas a diseñar

| ID | Nivel | Escenario y resultado esperado |
|---|---|---|
| BASE-01 | Vitest/build | Tests existentes y build web/móvil; registrar fallos previos. |
| UI-01 | Playwright + Android | Nombres largos de Plan no se cruzan con días y no desbordan viewport. |
| UI-02 | Visual + Android | Cronómetro visible sin tapar añadir serie, terminar o navegación; +/- y saltar funcionan. |
| UI-03 | Android | Teclado, modales, botón Atrás, safe areas y fuente grande sin controles inaccesibles. |
| UI-04 | Android | Cambiar a chat y volver; cronómetro correcto, sesión intacta. |
| CALC-01 | Unit | Mezcla de discos, por lado/total, base, decimales y 9×5=45. |
| CALC-02 | E2E | Recordar configuración; cancelar no modifica y aplicar solo afecta la serie seleccionada. |
| CALC-03 | Unit | Rechazar negativos, NaN, cantidad fraccionaria e inputs inválidos. |
| SET-01 | Unit + E2E | Objetivo 12, resultado 8: guardar 8; no marcar cumplimiento ni progreso incorrecto. |
| SET-02 | Unit + E2E | W adicional seguido de 1/2/3; reclasificar no agrega series silenciosamente. |
| SET-03 | Unit | Drop 40×5 + 20×7 = 340; múltiples segmentos, edición, exclusiones, no doble conteo. |
| SET-04 | Integration | Persistencia SQLite, restauración, push/pull, historial y exportación compatibles. |
| CAT-01 | Unit + E2E | Alias español/inglés resuelven ID; favoritos y filtro de gimnasio correctos. |
| CAT-02 | Integration | Duplicados revisados sin perder rutinas, historial ni PR; alternativa recalibra peso. |
| MCP-01 | Inspector + integration | initialize/list/call, esquema válido, autenticación y lectura autorizada. |
| MCP-02 | Security | Sin token, token expirado/ajeno, flag apagada, intentos cruzados: rechazo, sin datos filtrados. |
| MCP-03 | Manual cliente | Conectar en Claude y probar Android; anotar resultado de ChatGPT y limitaciones de cuenta. |
| PLAN-01 | Integration + E2E | Crear/editar desde MCP, app actualiza y tras push/pull no revierte. |
| PLAN-02 | Integration | Duplicación de request_id no duplica; revisión vieja produce conflicto. |
| PLAN-03 | Security | IDs ajenos, carga inválida, borrado sin autorización: rechazo. |
| LIVE-01 | Integration + Android | Guardar serie real, consultar por MCP y obtener versión/timestamp correcto. |
| LIVE-02 | Integration + Android | Comando de reemplazo/ajuste válido, confirmado una sola vez; rutina base intacta. |
| LIVE-03 | Integration | Conflicto entre comando y edición local, sesión terminada, serie completada: no pérdida de datos. |
| LIVE-04 | Android | Modo avión, matar/reabrir app, reconectar; cola y sesión se recuperan. |
| LIVE-05 | Integration | Realtime duplicado/perdido/desordenado, refresh al volver; estado consistente. |
| LIVE-06 | E2E | Consejo persistente, vinculado a sesión y sin bloquear entrenamiento. |
| REL-01 | Android real | Actualizar APK existente sin pérdida de datos; probar sesión normal completa. |
| REL-02 | Security + integration | Flag off bloquea conector en cada llamada, revocación funciona, resto de app opera. |
| REL-03 | Integration | Restaurar backup de prueba y verificar integridad de historial/migraciones. |

### Definition of Done por fase

- Tests pertinentes diseñados y ejecutados, sin nuevas regresiones; comandos y resultados registrados. Si no se pueden ejecutar, declararlo y no marcar fase aceptada.
- Screenshots antes/después para cambios visuales, revisión de diferencias y prueba Android cuando corresponda. No actualizar snapshots solo para ocultar un bug.
- Revisión de cambios acotados, migraciones compatibles, datos ficticios y seguridad verificada; documentación al día.
- Entregar commit/PR pequeño, resumen de cambios, evidencia y limitaciones. Pasar a siguiente fase solo tras cumplir su puerta de aceptación y aprobación del usuario para el siguiente alcance. Sin despliegue de producción implícito.

## 6. Responsabilidades: autonomía vs intervención

| Actividad | Agente de desarrollo | Usuario |
|---|---|---|
| Clonar, comparar, inspeccionar repos y upstream | Autónomo si tiene acceso | Autorizar acceso si falta; no compartir tokens en chat |
| Elegir fixes, migraciones y arquitectura | Proponer y documentar trade-offs | Aprobar decisiones irreversibles/cambios de alcance |
| Configurar tests, scripts, fixtures, CI y rama | Autónomo en entorno local | Instalar/autorizar SDK y accesos cuando el SO lo requiera |
| Android Studio / emulador | Puede usar ADB local, capturas y build | Crear/arrancar AVD si no es accesible; autorizar depuración USB |
| Diseño UI, calculadora, registro, catálogo | Implementar y probar | Aprobar baseline visual y confirmar equipamiento/convención de pesos |
| Supabase staging | Preparar CLI/migraciones, verificar localmente | Autorizar proyecto/credenciales, OAuth y dashboard si requiere login |
| Conectar ChatGPT/Claude | Preparar endpoint y guía, pruebas Inspector | Iniciar sesión, consentir OAuth y comprobar disponibilidad de su plan |
| Seguridad y pruebas de escritura | Autónomo con cuentas ficticias autorizadas | Aprobar flag real, cambios de claves y acceso de amigos |
| Release producción | Preparar APK, plan de migración y rollback | Autorizar merge, migración/despliegue, firma/instalación y prueba real |

El agente cloud no controla automáticamente Android Studio ni el teléfono local. Para pruebas autónomas nativas usar Codex CLI/Claude Code u otro agente local autorizado con SDK y ADB. No solicitar credenciales privadas en texto; usar mecanismos seguros de login/secret store. Acceso a Supabase real no está verificado. El usuario no necesita programar manualmente cada feature ni copiar JSON para cada entrenamiento una vez integrado; sí debe consentir conexiones y validar cambios reales.

## 7. Seguridad, sincronización y compatibilidad (transversal)

- RLS y aislamiento por owner en toda tabla nueva, incluyendo relaciones padre-hijo; validar permisos y feature flag en cada llamada y mutación. Flag default false, configurable solo por administrador autorizado; no confiar en UI ni en parámetros user_id del asistente.
- OAuth de alcance mínimo, revocación, HTTPS, validar emisor/audiencia y scope según configuración, no tokens administrativos ni SQL libre. Consentimiento informado: el asistente externo recibe los datos requeridos.
- No registrar tokens, payloads sensibles completos ni credenciales. Mantener auditoría mínima de operación, origen, timestamp y resultado.
- No permitir que campos de texto de rutinas/notes actúen como instrucciones del sistema; tratarlos como datos. Limitar tamaños y validar schemas y valores.
- Revisiones, transacciones e idempotencia; evitar sobrescritura completa por snapshot obsoleto. Una escritura remota no se declara aplicada hasta confirmación de la autoridad de datos.
- Migraciones aditivas compatibles con versiones antiguas, feature flags de despliegue si hace falta; preservar modo sin nube y evitar romper amigos que todavía usan una APK antigua. Si resulta imposible mantener compatibilidad, diseñar transición y pedir aprobación.

## 8. Fuentes de investigación y cómo usarlas

Consultadas en investigación previa y/o reverificadas el 01/12/2026. Reconsultar documentación vigente antes de implementar. No asumir que un ejemplo de la última versión funciona con las dependencias del fork.

### Código de referencia
- [Fork privado / README](https://github.com/Javier12301/OpenGYM-B/blob/master/README.md) — arquitectura y sincronización.
- [Manifiesto frontend](https://github.com/Javier12301/OpenGYM-B/blob/master/frontend/package.json) — versiones y scripts.
- [Schema inicial](https://github.com/Javier12301/OpenGYM-B/blob/master/migrations/001_initial_schema.sql) y [sync-push](https://github.com/Javier12301/OpenGYM-B/blob/master/supabase/functions/sync-push/index.ts) — revisar contratos reales y migraciones posteriores.
- [Upstream releases](https://github.com/DuarteSantos8/openGym/releases), [changelog](https://github.com/DuarteSantos8/openGym/blob/main/CHANGELOG.md) — identificar cambios y fijar SHA; no usar versión supuesta.
- [Upstream MCP](https://github.com/DuarteSantos8/openGym/tree/main/mcp), [MCP remoto](https://github.com/DuarteSantos8/openGym/blob/main/docs/MCP_REMOTE.md), [AI Coach](https://github.com/DuarteSantos8/openGym/blob/main/docs/AI_COACH.md) — reutilizar lógica de herramientas/progresión y separar coach integrado de uso externo por suscripción. Verificar también calculadora de barra y mejoras de sets si existen; no duplicarlas.

### MCP, identidad y Supabase
- [Supabase: servidor MCP propio](https://supabase.com/docs/guides/ai-tools/byo-mcp).
- [Supabase: OAuth para MCP](https://supabase.com/docs/guides/auth/oauth-server/mcp-authentication), [OAuth server](https://supabase.com/docs/guides/auth/oauth-server).
- [MCP: especificación y autorización](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) — verificar versión negociada y actual; [Inspector](https://modelcontextprotocol.io/docs/tools/inspector).
- [Supabase Realtime](https://supabase.com/docs/guides/realtime/postgres-changes), [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security), [precios/cuotas](https://supabase.com/pricing).
- [OpenAI: conectar MCP personalizados](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) y [desarrollo de plugins](https://developers.openai.com/plugins/build/auth) — validar plan, móvil y OAuth; no confundir API con ChatGPT.
- [Anthropic: conectores MCP remotos](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) y [uso de conectores](https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities).

### Testing y desarrollo móvil
- [Capacitor v7: Live Reload](https://capacitorjs.com/docs/v7/guides/live-reload).
- [Android Debug Bridge](https://developer.android.com/tools/adb), [emulador Android](https://developer.android.com/studio/run/emulator), [debug remoto WebView](https://developer.chrome.com/docs/devtools/remote-debugging/webviews/).
- [Playwright emulación](https://playwright.dev/docs/emulation), [comparaciones visuales](https://playwright.dev/docs/test-snapshots), [CI](https://playwright.dev/docs/ci).
- [Vitest](https://vitest.dev/guide/) — reutilizar suite existente.

### Herramientas de investigación para el agente
- GitHub y Git local para diferencias exactas, source, blame, tests y commits; no limitarse al README.
- Context7: ya consultado para OpenAI, Supabase y MCP; usarlo para versiones reales de React/Capacitor/SDKs y ejemplos de API, contrastar con documentación oficial.
- Web/Firecrawl para documentación extensa y cambios de capacidades; Exa si hace falta descubrir implementaciones. No usar datos personales o secretos como consultas externas.

## 9. Instrucción de handoff al agente

Guardar este documento como propuesta en `docs/OPENGYM_B_ROADMAP.md` si el usuario aprueba. No sobrescribir AGENTS.md existente; agregar reglas complementarias tras revisar su contenido. El agente debe empezar exclusivamente por Fase 0, producir un inventario reproducible y presentar qué reutilizar del upstream con paths/commits y pruebas baseline. No implementar todas las fases de una vez. Mantener un registro actualizado de decisiones, tareas pendientes, dependencias, pruebas y blockers, indicando explícitamente qué está implementado y qué solo se propone. El primer objetivo es tener un entorno reproducible y una app estable, con un spike MCP temprano que no comprometa datos ni condicione los demás avances.
