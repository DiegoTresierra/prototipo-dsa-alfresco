# Configuración Alfresco DEV

## Operación documental continua

`DOCUMENT_WRITE_PROFILE=continuous-emission` mantiene cada bandera de escritura y aplica el alcance permanente a las operaciones documentales. La lectura de unidades y destinatarios requiere el rol y el permiso de lectura correspondientes. Las acciones de despacho y atención requieren sus propias banderas y permisos de escritura. Ejecuta `npm.cmd run start:institutional` desde `backend` con Node.js 22.13 o posterior con `node:sqlite` disponible.

- Configura `DISPATCH_PILOT_ENVIRONMENT` según el entorno real (`dev`, `preprod` o `institutional`). `ALFRESCO_TARGET` y `OFFICIAL_EMISSION_EXPECTED_TARGET` deben coincidir con la URL HTTPS explícitamente aprobada para ese entorno en `DISPATCH_PILOT_ALFRESCO_TARGET`, `DISPATCH_PREPROD_ALFRESCO_TARGET` o `DOCUMENT_INSTITUTIONAL_ALFRESCO_TARGET`, respectivamente. Cada entorno declarado debe tener su propio origen.
- Configura `OFFICIAL_EMISSION_CONTINUOUS_SCOPE_JSON` como objeto con `version: 1`, `folderIds`, `readOnlyDocumentIds` y `allowedEmissionCodes`. Usa los UUID y códigos aprobados para el destino. El conjunto de carpetas debe coincidir exactamente con el configurado. El alcance permanente es independiente del permiso temporal de DEV. Deja vacío `DOCUMENT_WRITE_TRIAL_SCOPE_JSON` y conserva `DISPATCH_PERSISTENCE=alfresco`.
- Configura `OFFICIAL_EMISSION_SHARED_DATABASE_PATH` como ruta absoluta a un archivo preaprovisionado en un volumen local persistente del servidor. Inicializa con un archivo vacío únicamente en el primer despliegue y haz que todos los procesos usen el mismo archivo y directorio. SQLite necesita poder escribir tanto el archivo como sus journals. Conserva la base y respáldala mediante un procedimiento consistente de SQLite. Evita montajes de red, copias independientes por instancia o volúmenes efímeros.
- Las operaciones que usan la cola documental coordinan también el UUID del documento en el mismo SQLite. Despacho, atención, borradores, propuestas, recuperación de distribución y cierre conservan además su bloqueo de escritor existente en `DISPATCH_PILOT_LEASE_PATH` y sus registros de recuperación. Solo la instancia que obtiene ese bloqueo ofrece esas escrituras. Si el bloqueo está ocupado, la emisión y las consultas pueden seguir disponibles. El cierre conserva su autorización específica. Jerarquía y plazos conservan sus verificaciones y bloqueos independientes. La carga genérica requiere una bandeja personal ya configurada y dentro del alcance aprobado.
- Antes de activar `OFFICIAL_EMISSION_WRITES_ENABLED=true`, confirma la cobertura de lectura de la cuenta técnica sobre el histórico de Emitidos y las ACL de los usuarios emisores. Retira los emisores del perfil anterior de ese ámbito y reconcilia sus registros pendientes. La base coordina todos los procesos que pasan por el mismo mecanismo. Si otra integración asigna números directamente en Alfresco, deberá usar el mismo coordinador o una operación transaccional de Alfresco. Para emisores en varios servidores hace falta un almacén transaccional compartido soportado por todos, con el mismo contrato de reserva e idempotencia.

Una respuesta perdida mantiene la intención de numeración hasta comprobar el resultado. Si un proceso termina abruptamente, la base conserva la toma de exclusión de la serie o la solicitud. Recuperarla requiere acreditar que el proceso terminó y conciliar la intención con Alfresco. Un reinicio o el transcurso del tiempo no liberan esas operaciones.

## Alcance histórico del piloto de aceptación DEV

La configuración privada `backend/.env.local` usa el perfil `dev-acceptance`. El destino es Alfresco DEV y coincide con el destino del preflight. El alcance se limita a diez UUID de carpetas ya existentes; no hay una carpeta paralela de aceptación ni subcarpetas `Propuestas`.

Los GET autenticados de la cuenta técnica confirmaron que los diez UUID mapean a `Borradores`, `Emitidos`, `Por atender`, `Por conocimiento` y `Cerrados` bajo `/Company Home/PRUEBA_DEV/DTI` y `/Company Home/PRUEBA_DEV/DSA`. Los borradores propios y las propuestas comparten la carpeta `Borradores` de su dependencia. El GET actual devuelve cero hijos en Emitidos DTI y DSA. Los 12 UUID del inventario DTI anterior responden 404; el responsable confirmó que fueron retirados intencionalmente. No se recrearon ni modificaron. La cuenta técnica dispone de `create`; esto no acredita permisos efectivos de una sesión institucional.

El lease local de `backend/data/dispatch-pilot.lock` solo serializa este proceso. No se afirma fencing global de Alfresco ni control sobre otros hosts o clientes. El preflight de DEV limita escrituras a las carpetas configuradas, exige un único proceso local y conserva conciliación/idempotencia. Persiste riesgo de concurrencia externa en esas carpetas.

## Interruptores efectivos

En `dev-acceptance` están habilitadas por separado las escrituras configuradas para despacho, atención individual, vínculo de respuesta, propuestas/revisión, borradores, recuperación de entrega y cierre. Los endpoints siguen sujetos a sesión, CSRF, rol, competencia, ACL, integridad, lease e idempotencia. La capacidad de una sesión React solo se confirma después de autenticarla y revalidar esos permisos.

La emisión oficial está deshabilitada (`OFFICIAL_EMISSION_WRITES_ENABLED=false`). El alcance local ahora permite `DTI-*` y `DSA-*` para códigos generados dinámicamente por los grupos Alfresco ya verificados; esto no activa la emisión ni concede competencia. `ALFRESCO_DIRECT_FORMALIZATION_TYPES_JSON` contiene los seis tipos aprobados para DTI y DSA. Las mutaciones administrativas de jerarquía y plazos continúan apagadas por sus guardias independientes. La expiración del alcance DEV es obligatoria y debe renovarse antes de vencer; renovarla no acredita fencing global.

## Numeración

El modelo `gd_uac` está activo y una consulta GET verificó que los campos de identificación requeridos están desplegados. `gd:tipoDocumental` existe como texto singular, sin restricción LIST. El catálogo confirmado está en `backend/alfresco-model/gd-document-types.json`; el script `backend/scripts/prepare-document-type-catalog.mjs` solo lee por defecto y modifica únicamente esa restricción con `--apply`. La modificación requiere que una credencial DEV ya autorizada para CMM se configure localmente como `ALFRESCO_MODEL_AUTHORIZATION`. No hay una credencial de modelo/admin configurada en `.env.local`: tanto la identidad de distribución como la de jerarquía autenticaron, pero `isAdmin=false`. No se imprimieron sus valores ni se intentó elevarlas.

La política aprobada es la misma para DTI y DSA: OFICIO, MEMORANDO, INFORME, CARTA y PROVEIDO permiten Dirección, Jefatura y Especialista; RESOLUCION permite únicamente Dirección, verificada por los grupos reales. No se exige aprobación previa para esos tipos cuando el usuario tiene la competencia indicada. Las series se separan por tipo, ciclo e identidad emisora; Dirección usa la dependencia y Jefaturas/Especialistas usan `DEPENDENCIA-UNIDAD-INICIALES`.

La fuente de organización individual pasa a ser Alfresco Groups. El GET actual muestra `GROUP_GD_DTI` con cero miembros, `GROUP_GD_DSA` con tres, `GROUP_GD_DIRECCION` con cero, `GROUP_GD_JEFE_UNIDAD` con dos y `GROUP_GD_ESPECIALISTA` con uno. En los grupos actuales hay dos intersecciones DSA/Jefatura y una DSA/Especialista; no hay miembros DTI ni de Dirección. Las consultas de grupos filtradas por `memberType=PERSON` y `memberType=GROUP` están paginadas y respondieron correctamente; el GET de miembros sin filtro devuelve 403, por lo que la ausencia DTI no es un error de conteo ni de mapeo. No hay grupos anidados `GROUP_GD_<DEPENDENCIA>_U_<CODIGO_UNIDAD>`.

El GET actual de GDO devuelve tres unidades DSA y ninguna DTI. Las tres unidades DSA son de prueba por su denominación, aunque una use un código que no empieza por `TEST`: `ZZ_PRUEBA_UNIDAD_DSA_2` (`TEST-DSA-002`), `ZZ_PRUEBA_UNIDAD_DSA` (`DSA_UNIDAD`) y `UNIDAD DE PRUEBA 01` (`UPSI`). La referencia `DTI | UPSI` no está acreditada: el código `UPSI` observado pertenece a esa unidad de prueba DSA. No se crearán grupos oficiales a partir de estos datos. GDO ya no es requisito para generar la serie individual; sí se usa como referencia para buscar candidatos y detectar inconsistencias.

La implementación separa las secuencias por tipo documental, ciclo y código de emisor. El ciclo configurado comienza el 2 de enero y termina el 1 de enero siguiente en `America/Lima`; el correlativo se deriva del máximo de la secuencia completa, y los números anulados no se reutilizan. El formato acordado es `TIPO N.° correlativo-ciclo-código-emisor`; la primera secuencia vacía comienza en 1. Los documentos históricos no reciben códigos retroactivos.

La vista previa de React compone actualmente `TIPO N.° correlativo-ciclo-código-emisor`. Es una presentación implementada, no una política institucional aprobada.

## Bloqueos para formalizar y emitir

1. Configurar localmente una credencial CMM autorizada y ejecutar el script con `--apply`; el script valida que la identidad autenticada sea administradora, realiza GET antes y después y conserva el resto del aspecto. La cuenta de distribución no tiene permisos de administración.
2. Acreditar por GET las membresías reales de Dirección y DTI; hoy `GROUP_GD_DIRECCION` y `GROUP_GD_DTI` no tienen miembros. Las unidades no verificadas permanecen pendientes; no se crearán grupos con los datos GDO de prueba ni se asignarán personas por inferencia.
3. Confirmar permisos efectivos de la sesión emisora en Emitidos. Las carpetas Emitidos DTI y DSA están vacías, pero la emisión permanece deshabilitada hasta que el catálogo CMM y la identidad institucional estén disponibles.

No usar valores `TEST-*`, nombres de usuario o siglas inferidas como códigos oficiales. No activar emisión solo porque el modelo de `gd:numero` esté disponible.

## Verificación y límites

`npm test` comprueba fixtures y pruebas HTTP simuladas; no acredita escritura real. Las consultas descritas aquí fueron GET de Alfresco DEV. No se ejecutó en esta intervención una creación documental real con sesiones de emisor y receptor, ni despacho, atención o cierre real.

Antes de una aceptación integral, iniciar sesiones institucionales distintas, verificar ACL con cada identidad, ejecutar cada mutación en un documento DEV expresamente identificado y confirmar mediante GET UUID, contenido, versión, ACL, asociaciones y estado. No se ejecutó ninguna escritura real en Alfresco durante esta intervención. Mantener el backend operativo del puerto 3000 fuera de esta intervención.
