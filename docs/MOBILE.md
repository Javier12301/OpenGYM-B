# Guía rápida: Android

Esta guía sirve para **probar OpenGYM en un teléfono** y generar un APK para compartir.

## Antes de empezar

- Node.js instalado.
- Android Studio instalado, con el SDK de Android.
- Java 21. Gradle no compila correctamente con Java 26 o superior.
- Para probar en un teléfono: activar **Opciones de desarrollador → Depuración USB** y conectarlo por USB.

## Probar desde Android Studio

```powershell
cd frontend
npm install
npm run build:mobile
npx cap open android
```

Android Studio abrirá el proyecto. Elegí tu teléfono en la barra superior y presioná **▶ Run**. La primera vez, aceptá la depuración USB en el teléfono.

Cada vez que cambies código web, repetí `npm run build:mobile` antes de volver a presionar **Run**.

## Crear un APK para compartir

1. Probá que la app siga funcionando:

   ```powershell
   cd frontend
   npm test
   ```

2. Si es una actualización, editá `frontend/android/app/build.gradle`:
   - `versionName`: número visible, por ejemplo `1.4.1`.
   - `versionCode`: número entero mayor al anterior (hoy es `6`).

3. Generá el APK firmado:

   ```powershell
   cd frontend
   npm run build:mobile

   $env:JAVA_HOME = 'C:\ruta\a\jdk-21'
   $env:Path = "$env:JAVA_HOME\bin;$env:Path"
   cd android
   .\gradlew.bat assembleRelease
   ```

4. El archivo para enviar queda aquí:

   ```text
   frontend/android/app/build/outputs/apk/release/app-release.apk
   ```

   Podés copiarlo y renombrarlo como `OpenGYM-v1.4.1.apk`. En el teléfono receptor, Android puede pedir permitir la instalación desde WhatsApp, Drive o el administrador de archivos.

## Instalar el APK en otro teléfono

1. Enviá el archivo `.apk` por WhatsApp, Drive o cable USB.
2. Abrilo desde el teléfono y, si Android lo pide, permití instalar desde esa aplicación.
3. Tocá **Instalar** y después **Abrir**.
## Firma: no perder ni compartir

El APK se firma automáticamente con estos archivos locales:

- `frontend/android/opengym-release.keystore`
- `frontend/android/keystore.properties`

No los subas a Git ni los mandes a nadie. Guardá una copia privada de ambos: son necesarios para que las futuras actualizaciones se instalen sobre esta app.

## Si falla la compilación

Confirmá que `JAVA_HOME` apunte a Java 21 y repetí los comandos.