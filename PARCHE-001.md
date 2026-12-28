# Parche 001 — Administrador general

Incluye la administración de oficinas y usuarios, la vinculación de DSA, la gestión de integrantes, el retiro con reautenticación y la integración de los nuevos integrantes con el organigrama. Las cuentas pendientes pueden verificar su asignación desde la pantalla de sesión.

## Habilitar oficina

En el detalle de una oficina inactiva, **Habilitar oficina** solicita confirmación cuando hay un Director asignado. Alfresco vuelve a verificar la cuenta, sus membresías y el alcance de la oficina. El aprovisionamiento reutiliza las carpetas verificadas de la misma oficina, valida permisos y comprueba la disponibilidad de los servicios documentales. Las unidades y el personal adicional son opcionales.

Si falla una comprobación previa, la oficina permanece inactiva. Si se interrumpe la comunicación durante la activación, consulta el estado persistido y el historial antes de reintentar. El mismo formulario reutiliza la operación para recuperar los recursos parciales.

## Preparación del despliegue

La referencia de configuración DEV está en [ADMINISTRACION-DEV.md](./ADMINISTRACION-DEV.md). El perfil institucional debe usar su propio destino Alfresco, credenciales aprovisionadas en privado, la configuración Keycloak aprobada, cookies seguras con HTTPS y exclusividad verificable para los escritores.

El frontend se compila con `npm run build` en `frontend`. El backend se ejecuta con Node desde `backend`. Servir ambos mediante el mismo origen HTTPS permite usar la ruta relativa `/api`. Si hay una URL de API explícita, `VITE_API_BASE_URL` debe apuntar a la API autorizada antes de compilar. El proxy debe dirigir `/api` al backend, incluida la devolución de Keycloak.

Las variables de destino y perfil institucional incluyen `ALFRESCO_TARGET`, `DOCUMENT_WRITE_PROFILE`, `DISPATCH_PILOT_ENVIRONMENT`, `SESSION_SECRET`, `COOKIE_SECURE`, `KEYCLOAK_ISSUER`, `KEYCLOAK_CLIENT_ID`, `KEYCLOAK_CLIENT_SECRET` y `KEYCLOAK_REDIRECT_URI`. La administración requiere los contenedores, grupos, servicios y rutas de bloqueo autorizados. Mantener `GD_GENERAL_USERS_GROUP=GROUP_GD_UAC_USUARIOS` y aplicar la política de contraseñas institucional. El perfil DEV no es una plantilla de producción.

El workflow actual de GitHub Pages publica contenido estático. Falta un servidor o pipeline autorizado que aloje el backend y entregue la aplicación integrada con HTTPS antes de ejecutar el despliegue.

## Reversión

Conservar los artefactos frontend y backend de la versión anterior junto con su configuración privada. Ante un fallo en despliegue, detener ordenadamente el backend de esta versión, verificar el cierre de las operaciones pendientes y restaurar ambos artefactos con la configuración anterior. Comprobar el inicio de sesión, la lectura de auditoría y la exclusividad antes de habilitar escrituras. Las operaciones institucionales ya confirmadas se revisan por su historial.

Si hay que revertir el código de la rama, usar `git revert` sobre el commit del parche y publicar el nuevo commit. La etiqueta conserva la referencia al parche original.
