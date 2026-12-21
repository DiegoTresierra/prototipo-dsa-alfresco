# Despliegue de preproducción

URL pública: `https://alfresco-pre.uandina.edu.pe:5173/prototipo-dsa-alfresco/`.

Vite Preview sirve el build y termina TLS en el puerto 5173. Reenvía `/api` al único backend Express de este servidor, en `127.0.0.3:3096`. El navegador usa un solo origen. Vite Preview se mantiene para esta etapa de preproducción. La publicación posterior mediante Nginx o Apache queda fuera de este procedimiento. [Opciones de Vite 5 para Preview](https://v5.vite.dev/config/preview-options).

## Antes de instalar

- Confirmar sistema operativo y versión, administrador de servicios, IP institucional, ruta del repositorio, rutas absolutas de Node/npm, cuentas de servicio y carpeta persistente de los leases. El procedimiento automático inferior supone **Linux con systemd**, repositorio en `/opt/prototipo-dsa-alfresco`, Node en `/usr/bin/node` y cuentas y grupos `dsa` y `dsa-preview`. Confirmar una versión aprobada de Node.js 22 o posterior. Si el servidor es Windows, usar los mismos entrypoints de Node con el gestor o wrapper de servicios SCM aprobado por Soporte. Confirmar que el wrapper soporta inicio automático, recuperación ante errores, directorio de trabajo y detención ordenada. No registrar `node.exe` directamente como servicio SCM.
- Confirmar DNS, firewall de entrada para TCP 5173 y conectividad de salida hacia Keycloak y el repositorio Alfresco aprobado. Si se conoce la IP local institucional, fijarla con `PREVIEW_BIND_ADDRESS`; si se omite, Preview escucha en IPv4 en todas las interfaces. Mantener 3096 disponible solo en loopback. El origen público de la app **no determina** el valor de `ALFRESCO_TARGET`.
- Entregar el certificado PEM con su cadena y la clave PEM para `alfresco-pre.uandina.edu.pe`. Guardarlos fuera del repositorio con lectura de la clave limitada a la cuenta del frontend. Renovar los archivos de forma segura y reiniciar solo Preview tras la renovación para que lea los nuevos PEM. No omitir la validación TLS de los destinos.
- Disponer en el servidor de un `backend/.env.local` privado, ignorado por Git, accesible a la cuenta del backend. Confirmar `NODE_ENV=production`, `COOKIE_SECURE=true`, `SESSION_SECRET` persistente y exclusivo del ambiente, y los valores aprobados de `ALFRESCO_TARGET`, `KEYCLOAK_ISSUER`, `KEYCLOAK_CLIENT_ID` y, cuando corresponda, `KEYCLOAK_CLIENT_SECRET`. El arranque institucional lee ese archivo y fija el binding en `127.0.0.3:3096`. El frontend no necesita ninguna credencial. Dejar `VITE_API_BASE_URL` vacío en las variables y archivos de modo preproducción.
- Registrar en Keycloak el **Valid redirect URI** exacto `https://alfresco-pre.uandina.edu.pe:5173/api/auth/callback` y guardar ese mismo valor como `KEYCLOAK_REDIRECT_URI`. Si el cliente requiere **Web Origins**, añadir solo `https://alfresco-pre.uandina.edu.pe:5173`. La API va por `/api` en la raíz del origen. Tras el callback, Express redirige a `/` y Preview conduce a la ruta base de la app. Las cookies del backend usan `HttpOnly`, `SameSite=Lax` y `Secure` en este entorno. Las sesiones se guardan en memoria: al reiniciar Express se requiere iniciar sesión de nuevo. [Configuración de clientes en Keycloak](https://www.keycloak.org/docs/latest/server_admin/index.html).
- Confirmar con el responsable de Alfresco el destino, el perfil y el permiso para cada función de escritura. No copiar flags, secretos, reservas ni journals de DEV. El nombre público `pre` no habilita el perfil institucional por sí mismo. Mantener un solo backend, `WEB_CONCURRENCY=1`, una cuenta de servicio estable, las rutas de leases aprobadas y persistentes y la clave del escritor administrativo propia del servidor, si corresponde. Verificar que no haya otros escritores del mismo repositorio. Ante un lease de otro equipo, escrituras pendientes o un resultado ambiguo, conservar los registros y seguir el procedimiento de recuperación institucional. Nunca borrar leases para conseguir el arranque.

## Publicar el código aprobado y compilar

Ejecutar como usuario autorizado para preparar el checkout, no como root. Solicitar el SHA de **la versión publicada que contiene esta configuración**. La guía no autoriza publicar cambios locales ni actualizar un checkout divergente.

```sh
set -eu
cd /opt/prototipo-dsa-alfresco
read -r -p 'SHA aprobado para preproducción: ' RELEASE_SHA
test -n "$RELEASE_SHA"
test "$(git branch --show-current)" = main
test -z "$(git status --porcelain --untracked-files=no)"
git check-ignore -q backend/.env.local
test -r backend/.env.local
git fetch --no-tags origin main
test "$(git rev-parse origin/main)" = "$RELEASE_SHA"
git merge --ff-only "$RELEASE_SHA"
test "$(git rev-parse HEAD)" = "$RELEASE_SHA"
npm --prefix backend ci --omit=dev
npm --prefix frontend ci --include=dev
npm --prefix frontend run build -- --mode preproduction
```

Usar Bash para ese bloque. Si el checkout no existe, Soporte debe clonarlo previamente desde el remoto autorizado y preparar el archivo privado. Si ya hay servicios sirviendo ese mismo directorio, programar una ventana y detenerlos ordenadamente con el gestor de servicios **antes** de reemplazar dependencias o `dist`. No ejecutar procesos manuales junto a los servicios registrados. Las dependencias de desarrollo del frontend incluyen Vite y son necesarias también durante Preview.

Para comprobar el arranque manual, usar dos terminales **solo cuando los servicios estén detenidos**, y cerrar ambas ordenadamente antes de habilitar las unidades:

```sh
cd /opt/prototipo-dsa-alfresco
npm --prefix backend run start:institutional
```

```sh
cd /opt/prototipo-dsa-alfresco
export PREVIEW_TLS_CERT_FILE=/etc/dsa/tls/fullchain.pem
export PREVIEW_TLS_KEY_FILE=/etc/dsa/tls/privkey.pem
npm --prefix frontend run preview -- --mode preproduction
```

En Windows, ejecutar los mismos comandos `npm.cmd` desde la raíz con los archivos PEM en rutas absolutas de Windows y asignar la configuración de Preview antes de iniciarlo con `$env:PREVIEW_TLS_CERT_FILE` y `$env:PREVIEW_TLS_KEY_FILE`. Para iniciar como servicios, registrar las líneas `ExecStart` siguientes como comandos de Node equivalentes en el wrapper aprobado.

## Servicios permanentes en Linux con systemd

Crear los dos archivos en `/etc/systemd/system/`. Ajustar rutas, cuenta y grupo a los datos confirmados. Usar el mismo propietario histórico de los leases si el servidor ya tenía un escritor; cualquier cambio de propietario requiere traspaso operativo. No poner el contenido del certificado, de la clave ni del archivo de entorno en las unidades.

**`dsa-backend.service`**

```ini
[Unit]
Description=DSA - Backend Express
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=dsa
Group=dsa
WorkingDirectory=/opt/prototipo-dsa-alfresco/backend
ExecStart=/usr/bin/node scripts/start-institutional.mjs
Restart=on-failure
RestartSec=5s
TimeoutStopSec=60s
UMask=0077

[Install]
WantedBy=multi-user.target
```

**`dsa-preview.service`**

```ini
[Unit]
Description=DSA - Vite Preview TLS
Wants=network-online.target dsa-backend.service
After=network-online.target dsa-backend.service

[Service]
Type=simple
User=dsa-preview
Group=dsa-preview
WorkingDirectory=/opt/prototipo-dsa-alfresco/frontend
Environment="PREVIEW_TLS_CERT_FILE=/etc/dsa/tls/fullchain.pem"
Environment="PREVIEW_TLS_KEY_FILE=/etc/dsa/tls/privkey.pem"
ExecStart=/usr/bin/node node_modules/vite/bin/vite.js preview --mode preproduction
Restart=on-failure
RestartSec=5s
UMask=0077

[Install]
WantedBy=multi-user.target
```

La cuenta `dsa-preview` debe poder leer el frontend, los módulos importados por su configuración, el build y la clave TLS, pero no `backend/.env.local`. La cuenta del backend debe poder escribir sus directorios de estado persistentes. `Restart=on-failure` recupera procesos caídos y respeta una detención explícita. [Configuración de servicios systemd](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html).

```sh
sudo systemd-analyze verify /etc/systemd/system/dsa-backend.service /etc/systemd/system/dsa-preview.service
sudo systemctl daemon-reload
sudo systemctl enable --now dsa-backend.service dsa-preview.service
sudo systemctl status dsa-backend.service dsa-preview.service --no-pager
sudo journalctl -u dsa-backend.service -u dsa-preview.service -n 80 --no-pager
```

Para las próximas actualizaciones autorizadas, detener primero Preview y luego Express de forma ordenada; verificar el estado del escritor y sus operaciones siguiendo el procedimiento institucional. Tras compilar, usar `sudo systemctl start dsa-backend.service dsa-preview.service`. Mantener los registros con acceso restringido.

## Comprobaciones de Soporte, sin escrituras en Alfresco

```sh
curl -fsS -o /dev/null -w '%{http_code}\n' https://alfresco-pre.uandina.edu.pe:5173/prototipo-dsa-alfresco/
curl -sS -D - -o /dev/null -H 'Accept: text/html' https://alfresco-pre.uandina.edu.pe:5173/
curl -fsS http://127.0.0.3:3096/api/auth/status
curl -fsS https://alfresco-pre.uandina.edu.pe:5173/api/auth/status
```

Esperar 200 en la aplicación, redirección desde la raíz a la base y respuestas JSON equivalentes en ambas consultas de estado. Comprobar el inicio de sesión normal en navegador, el callback exacto y los atributos de las cookies sin compartir sus valores. Revisar en Ajustes el estado del escritor y de la auditoría sin ejecutar una operación documental de prueba. Después de un arranque autorizado del servidor, comprobar que ambas unidades siguen habilitadas y activas.

El desarrollo local sigue usando `npm --prefix backend run dev` y `npm --prefix frontend run dev`, con su proxy local y sin certificados de preproducción. No usar el modo `preproduction` para el servidor de desarrollo.
