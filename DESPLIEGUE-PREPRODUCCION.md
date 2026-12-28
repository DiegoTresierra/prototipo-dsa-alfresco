# Publicación institucional

URL pública: `https://alfresco-pre.uandina.edu.pe:5173/prototipo-dsa-alfresco/`.

Se conserva el modo Vite `institutional`, Vite Preview en el puerto 5173, la ruta base `/prototipo-dsa-alfresco/` y el backend Express. En ese modo Preview reenvía `/api` al destino institucional existente: `VITE_BACKEND_TARGET` si ya está configurado, o `http://127.0.0.3:3096` por defecto. El lanzador del backend sigue siendo `start:institutional`. El desarrollo local mantiene su propio proxy.

Vite autoriza expresamente `alfresco-pre.uandina.edu.pe`. La configuración histórica del repositorio no contiene el terminador HTTPS del servidor. Soporte debe conservar el mecanismo institucional ya instalado y confirmar dónde termina TLS, cómo llega el host autorizado a Preview y cómo el puerto público 5173 reenvía la ruta base y `/api`. Mantener el binding que utilice ese mecanismo. No exponer como alternativa un endpoint HTTP externo ni desactivar validación TLS. Esta entrega no instala un terminador ni requiere certificados o variables TLS nuevos en Vite.

Conservar la configuración privada del servidor y la autenticación existente. Verificar que el cliente de Keycloak y el valor vigente de `KEYCLOAK_REDIRECT_URI` corresponden al origen público aprobado y a la ruta de callback `/api/auth/callback`. Comprobar el login y la cookie segura en el origen público. No copiar el archivo privado del entorno local.

## Actualizar, instalar y compilar

Desde la raíz del checkout `main` del servidor, en una ventana de mantenimiento autorizada si los servicios ya usan ese directorio:

```sh
git status --short --branch
git pull --ff-only origin main
npm --prefix backend ci
npm --prefix frontend ci
npm --prefix frontend run build -- --mode institutional
```

Confirmar antes de actualizar que el checkout corresponde al repositorio autorizado y que no hay cambios locales de código que deban conservarse. Si Git rechaza el fast-forward, detener la actualización y revisar el historial. No forzar el cambio. En PowerShell, usar `npm.cmd` con los mismos argumentos.

Para arrancar manualmente desde la raíz, en terminales separadas y solo si no hay una instancia equivalente en ejecución:

```sh
npm --prefix backend run start:institutional
```

```sh
npm --prefix frontend run preview -- --mode institutional
```

Si el servicio institucional ya usa una opción `--host` para recibir el tráfico de su infraestructura HTTPS, conservarla con el mismo valor. Preview mantiene el puerto 5173 y no cambia de puerto si está ocupado.

## Inicio automático y recuperación

Si los servicios ya están registrados, conservar su gestor, las cuentas y directorios de trabajo, y verificar su configuración de arranque automático y recuperación ante fallos. Si aún no están registrados, confirmar con Soporte el sistema operativo y el gestor admitido. Los ejemplos siguientes son para **Linux con systemd** y suponen el checkout en `/opt/prototipo-dsa-alfresco` y Node en `/usr/bin/node`. Sustituir las rutas y cuentas por las institucionales existentes. En Windows, usar los mismos entrypoints con el wrapper de servicios que Soporte ya tenga aprobado para SCM, con inicio automático, recuperación y detención ordenada.

`dsa-backend.service`

```ini
[Unit]
Description=DSA - Express institucional
Wants=network-online.target
After=network-online.target

[Service]
User=dsa
Group=dsa
WorkingDirectory=/opt/prototipo-dsa-alfresco/backend
ExecStart=/usr/bin/node scripts/start-institutional.mjs
Restart=on-failure
RestartSec=5s
TimeoutStopSec=60s

[Install]
WantedBy=multi-user.target
```

`dsa-preview.service`

```ini
[Unit]
Description=DSA - Vite Preview institucional
Wants=dsa-backend.service
After=dsa-backend.service

[Service]
User=dsa-preview
Group=dsa-preview
WorkingDirectory=/opt/prototipo-dsa-alfresco/frontend
ExecStart=/usr/bin/node node_modules/vite/bin/vite.js preview --mode institutional
Restart=on-failure
RestartSec=5s

[Install]
WantedBy=multi-user.target
```

Tras revisar las unidades y sin dejar procesos manuales duplicados, Soporte puede instalar y habilitar los servicios:

```sh
sudo systemd-analyze verify /etc/systemd/system/dsa-backend.service /etc/systemd/system/dsa-preview.service
sudo systemctl daemon-reload
sudo systemctl enable --now dsa-backend.service dsa-preview.service
sudo systemctl status dsa-backend.service dsa-preview.service --no-pager
```

Mantener un solo backend escritor, la misma cuenta de servicio, los leases persistentes y los permisos actuales de Alfresco. No retirar un lease para forzar un arranque. Si el servicio no recupera una operación desde los registros existentes, seguir el procedimiento institucional de conciliación.

## Verificación de Soporte

Desde la red autorizada, usar la URL pública con certificado válido y comprobar la app, sus recursos, el proxy y el inicio de sesión. Las siguientes consultas no escriben en Alfresco:

```sh
curl -fsS -o /dev/null -w '%{http_code}\n' https://alfresco-pre.uandina.edu.pe:5173/prototipo-dsa-alfresco/
curl -fsS https://alfresco-pre.uandina.edu.pe:5173/api/auth/status
```

Confirmar el resultado de Keycloak y la recuperación de ambos servicios después de un reinicio autorizado del servidor. No ejecutar pruebas de escritura para validar la publicación.
