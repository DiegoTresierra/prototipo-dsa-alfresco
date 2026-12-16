# Administración general en Alfresco DEV

La configuración privada de cada equipo se carga desde `backend/.env.local`. Las variables ya exportadas en la terminal tienen prioridad. No copiar credenciales ni archivos de entorno al repositorio.

## Antes de iniciar

- Verificar que el otro equipo no esté escribiendo en el mismo repositorio de Alfresco. Un bloqueo local solo coordina procesos que ven la misma ruta.
- Mantener un único proceso de backend, con `WEB_CONCURRENCY=1`. Todos los worktrees locales deben usar la misma ruta absoluta `ADMIN_GENERAL_PILOT_LEASE_PATH` dentro de `ADMIN_GENERAL_SHARED_LOCK_ROOT`.
- Verificar `ADMIN_GENERAL_WRITES_ENABLED=true`, `ADMIN_GENERAL_PILOT_EXPECTED_TARGET` igual al destino DEV y `ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT=single-shared-writer-admin-general-alfresco-dev`. La confirmación `ADMIN_GENERAL_PILOT_NO_EXTERNAL_WRITERS_CONFIRMED` solo es válida mientras se mantenga la exclusividad real.
- Conservar `ADMIN_GENERAL_PILOT_USER_ID` y `ADMIN_GENERAL_ADMINISTRATORS_GROUP_ID` aprobados. La sesión debe acreditar una cuenta activa con autoridad administrativa y permisos efectivos en los nodos correspondientes.
- Comprobar que `ALFRESCO_OFFICES_PARENT_ID` y `ALFRESCO_ADMIN_AUDIT_PARENT_ID` identifican carpetas diferentes, con los nombres y modelos institucionales esperados. La activación requiere además `ALFRESCO_DOCUMENT_ROOT_NODE_ID`, Director verificado, lector del registro y los servicios de jerarquía, emisión, despacho, cierre y tiempos disponibles.
- Mantener `GD_GENERAL_USERS_GROUP=GROUP_GD_UAC_USUARIOS`. La API clásica de hijos usa la sigla sin el prefijo. La API pública de escritura usa el identificador completo. El mínimo de 6 con `ADMIN_LOCAL_USER_PASSWORD_MIN_LENGTH=6` se admite únicamente en el destino y perfil DEV autorizados. Alfresco puede imponer una política más estricta.

## Arranque y recuperación

Ejecutar desde la raíz en dos terminales PowerShell independientes.

```powershell
Set-Location backend
npm.cmd run dev
```

```powershell
Set-Location frontend
npm.cmd run dev
```

Al reiniciar el backend, iniciar sesión otra vez. En Ajustes revisar exclusividad, auditoría y permisos. La comprobación automática puede recuperar un bloqueo sin dueño y sin pendientes. Nunca quitar el archivo de bloqueo ni cambiar la ruta para desbloquear la aplicación.

Si una creación sin oficina quedó pendiente, usar **Verificar y cerrar incorporación pendiente** únicamente tras confirmar que no hay otro escritor. La acción requiere el mismo administrador, un propietario local terminado, la operación original en el bloqueo, la cuenta activa con su marcador original y la membresía directa. Solo completa las fases de auditoría faltantes. Vuelve a comprobar el historial antes de adquirir el bloqueo normal. Si hay discrepancias, conservar los registros y revisar el historial. No repetir el alta con otra operación.

Antes de cambiar de equipo, terminar las escrituras, verificar el historial y cerrar el backend con Ctrl+C. No trasladar archivos de bloqueo ni sesiones.

## Regresión

Desde la raíz, con las dependencias instaladas y sin levantar servicios adicionales.

```powershell
node --test --test-concurrency=2 backend/src/*.test.js
node frontend/scripts/verify-admin-director.mjs
Set-Location frontend
node --test src/*/*.test.js
npm.cmd run lint
npm.cmd run build
git diff --check
```

El ensayo de navegador usa Edge sin interfaz y una API simulada. Verifica ambos tamaños de pantalla. Las pruebas automatizadas no acreditan permisos de escritura de una sesión real. Validar cada operación autorizada desde la interfaz y contrastar el resultado con su evento final en el historial.
