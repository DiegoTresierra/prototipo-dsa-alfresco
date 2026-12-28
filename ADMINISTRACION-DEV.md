# Administración general en Alfresco DEV

La configuración privada de cada equipo se carga desde `backend/.env.local`. Las variables ya exportadas en la terminal tienen prioridad. No copiar credenciales ni archivos de entorno al repositorio.

## Antes de iniciar

- Retirar de servicio, mediante el procedimiento operativo, cualquier escritor de una versión anterior que todavía no verifique la reserva en Alfresco. Mantener un único proceso con `WEB_CONCURRENCY=1`.
- El lease local guarda la operación pendiente. El valor por defecto se deriva del destino y queda en el directorio personal de la cuenta del backend. Si hay un lease anterior, conservar y revisar ese registro antes de migrar. Se puede mantener su ubicación mediante `ADMIN_GENERAL_SHARED_LOCK_ROOT` y `ADMIN_GENERAL_PILOT_LEASE_PATH`; los valores relativos se resuelven desde el directorio personal y desde la raíz del lease, respectivamente. La carpeta debe existir.
- Definir `ADMIN_GENERAL_WRITER_KEY` con 32 bytes aleatorios expresados en 64 caracteres hexadecimales en el `.env.local` privado. Conservar la clave al reiniciar el mismo equipo y no copiarla a otro.
- La reserva de escritor es un hijo de nombre fijo (`GD_AdminGeneral_Writer_v1`) en la raíz del repositorio Alfresco. Verificar con la sesión autorizada que la raíz permite crear ese hijo, consultar sus metadatos y retirar únicamente una reserva anterior verificada. Restringir la modificación de la reserva a los operadores autorizados. La app comprueba la reserva antes de cada mutación administrativa.
- Verificar `ADMIN_GENERAL_WRITES_ENABLED=true`, `ADMIN_GENERAL_PILOT_EXPECTED_TARGET` igual al destino DEV y `ADMIN_GENERAL_PILOT_ACKNOWLEDGEMENT=single-shared-writer-admin-general-alfresco-dev`. La confirmación `ADMIN_GENERAL_PILOT_NO_EXTERNAL_WRITERS_CONFIRMED` solo es válida mientras se mantenga la exclusividad real.
- Conservar `ADMIN_GENERAL_PILOT_USER_ID` y `ADMIN_GENERAL_ADMINISTRATORS_GROUP_ID` aprobados. La sesión debe acreditar una cuenta activa con autoridad administrativa y permisos efectivos en los nodos correspondientes.
- Comprobar que `ALFRESCO_OFFICES_PARENT_ID` y `ALFRESCO_ADMIN_AUDIT_PARENT_ID` identifican carpetas diferentes, con los nombres y modelos institucionales esperados. La activación requiere además `ALFRESCO_DOCUMENT_ROOT_NODE_ID`, Director verificado, lector del registro y los servicios de jerarquía, emisión, despacho, cierre y tiempos disponibles.
- Mantener `GD_GENERAL_USERS_GROUP=GROUP_GD_UAC_USUARIOS`. La API clásica de hijos usa la sigla sin el prefijo. La API pública de escritura usa el identificador completo. El mínimo de 6 con `ADMIN_LOCAL_USER_PASSWORD_MIN_LENGTH=6` se admite únicamente en el destino y perfil DEV autorizados. Alfresco puede imponer una política más estricta.

## Arranque y recuperación

En este entorno de VS Code, la tarea local **Iniciar proyecto local** inicia ambos servicios. Con el callback de Keycloak en localhost, abre la interfaz en http://localhost:5173/prototipo-dsa-alfresco/ para que el inicio y el callback usen el mismo nombre de host.

Para iniciar desde PowerShell, usa dos terminales independientes.

```powershell
Set-Location backend
npm.cmd run dev
```

```powershell
Set-Location frontend
npm.cmd run dev
```

El arranque local usa `127.0.0.1:3096` para el backend y `127.0.0.1:5173` para Vite. Ambos rechazan un puerto ocupado. En desarrollo, la API del navegador usa el proxy de Vite aunque haya un valor heredado de `VITE_API_BASE_URL`. Para conservar el perfil documental configurar `DOCUMENT_WRITE_PROFILE` en el backend conforme al entorno. El proceso de desarrollo no se reinicia automáticamente al guardar.

Al reiniciar, inicia sesión con el Administrador general. La pantalla solicita una vez la recuperación normal cuando la sesión tiene permiso de auditoría. Ajustes permite reintentar o revisar una excepción. El flujo automático nunca concilia una incorporación pendiente. Solo se sustituye una reserva del mismo equipo y con la misma ruta de su diario local si el proceso anterior terminó o su PID fue reutilizado, y la auditoría está completa y sin operaciones pendientes o ambiguas. Si Alfresco no confirma la reserva, las escrituras permanecen bloqueadas.

Cambiar de equipo requiere un traspaso administrado. Confirmar por un medio externo que el escritor anterior está detenido y aislado del repositorio, revisar su lease local y conciliar todas las operaciones en la auditoría. Un operador autorizado debe preservar la evidencia de la reserva anterior y retirarla de forma controlada antes de autorizar al siguiente equipo. Una reserva de otro equipo nunca se toma por antigüedad. No basta con configurar otro directorio de leases.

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
