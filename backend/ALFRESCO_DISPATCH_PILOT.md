# Operación controlada del despacho Alfresco

## Alcance

El modo institucional usa DISPATCH_PERSISTENCE=alfresco. Los despachos se guardan en el nodo original; no se usa JSON local como fallback de Alfresco.

La pertenencia se limita a bandejas institucionales configuradas, incluyendo asociaciones secundarias verificadas. No se requiere carpeta exclusiva de pruebas ni una lista de UUID de documentos. El alcance puede incluir cualquier PDF institucional autorizado: el operador debe identificar los documentos que utilizará.

No se crean carpetas personales, copias de PDF ni permisos automáticamente. Usuarios y grupos reales se resuelven desde la configuración privada y Alfresco.

El [perfil de ensayo acotado](DOCUMENT_WRITE_TRIAL.md) permite limitar la escritura a un único UUID y separar despacho de atención.

## Configuración

Las plantillas públicas están en [.env.example](.env.example); completarlas exclusivamente en configuración privada:

- ALFRESCO_TARGET y credencial de distribución no administrativa.
- ALFRESCO_GROUP_MAPPINGS_JSON, ALFRESCO_OFFICE_GROUP_IDS_JSON y ALFRESCO_OFFICE_INBOX_NODE_IDS_JSON con IDs reales verificados.
- DISPATCH_PERSISTENCE=alfresco.
- DISPATCH_ALFRESCO_WRITES_ENABLED=false por defecto.

ALFRESCO_USER_UNIT_ASSIGNMENTS_JSON solo se consulta en el planificador histórico de migración. El despacho resuelve la supervisión mediante relaciones activas en Alfresco. Las carpetas individuales configuradas solo corresponden a otros flujos compatibles, no son un requisito nuevo del despacho.

No usar DISPATCH_PILOT_TEST_FOLDER_IDS_JSON ni DISPATCH_PILOT_DOCUMENT_IDS_JSON: esos requisitos fueron retirados.

## Habilitación independiente por entorno

Para DEV se requiere DISPATCH_PILOT_ENVIRONMENT=dev, destino exacto en DISPATCH_PILOT_ALFRESCO_TARGET y confirmación explícita del alcance institucional mediante DISPATCH_PILOT_ACK. La confirmación reconocida por el código es single-instance-exclusive-writer-dev-institutional-documents.

Preproducción requiere DISPATCH_PILOT_ENVIRONMENT=preprod, DISPATCH_PREPROD_WRITES_ENABLED, destino propio en DISPATCH_PREPROD_ALFRESCO_TARGET y DISPATCH_PREPROD_ACK con single-instance-exclusive-writer-preprod-institutional-documents. Debe ser distinto del destino DEV. Las confirmaciones DEV no habilitan preproducción.

El destino debe ser HTTPS y no incluir credenciales, consulta, fragmento ni ruta adicional. Cambiar únicamente ALFRESCO_TARGET no habilita nada. No activar variables hasta verificar modelo, nodos, usuarios, permisos y autorización del operador.

## Exclusión y recuperación

La aplicación comprueba configuraciones habituales de múltiples workers y toma un lease local exclusivo. DISPATCH_PILOT_LEASE_PATH es opcional. Un lease no protege contra otro host ni contra aplicaciones externas.

La cola por UUID incluye GET actual, validación, incorporación de asignaciones, actualización de proyecciones, PUT y GET de comprobación. La comparación previa detecta cambios externos comprobables, pero no es CAS.

Ante fallo, no sustituir el sobre por uno vacío ni volver a la persistencia local. Conciliar por GET usando la misma identidad de operación. No retirar un bloqueo de un proceso activo; un bloqueo aparentemente huérfano exige verificación operativa.

No borrar dispatches.json, document-numbers.json u organization.json como parte de una limpieza documental: pueden contener recuperación/configuración provisional. Permanecen privados y no conceden autoridad documental.

## Modelo y comprobaciones

Se reutiliza gd:tramite y el fragmento [gd-tramite-dispatch.cmm.json](alfresco-model/gd-tramite-dispatch.cmm.json). No modificar destructivamente las propiedades singulares existentes.

prepare-dispatch-model.mjs es GET-only por defecto. Su opción de aplicación requiere autorización separada, identidad ya autorizada y directorio de respaldo privado. No ejecutarla durante una comprobación de lectura. DISPATCH_MODEL_BACKUP_DIR debe estar fuera del repositorio; comprobar integridad del respaldo antes de cualquier despliegue autorizado.

La lista de permisos del servicio no prueba los permisos del actor. Usar [comprobaciones de lectura](READ_ACCESS_CHECKS.md) y probar creación/actualización únicamente con una autorización específica posterior.

El circuito de propuestas conserva una barrera adicional sin habilitación real ni rutas mutables; habilitar despacho no habilita propuestas o emisión. Véanse [seguridad](ARCHITECTURE_AND_SECURITY.md), [contrato](INTERNAL_DISPATCH.md) y [propuestas](RESPONSE_PROPOSALS.md).

### Atención ordinaria con escritor institucional

DOCUMENT_WRITE_PROFILE=institutional permite atención individual sin un UUID temporal ni lista de actores de ensayo. El perfil es incompatible con DOCUMENT_WRITE_TRIAL_SCOPE_JSON. La atención se activa con ATTENTION_ALFRESCO_WRITES_ENABLED y tiene su propia capacidad de sesión. Se puede usar con DISPATCH_ALFRESCO_WRITES_ENABLED=false. El destino y acuse de entorno existentes siguen siendo obligatorios. En preproducción apuntan al repositorio de preproducción. Para un despliegue institucional, DISPATCH_PILOT_ENVIRONMENT=institutional exige DOCUMENT_INSTITUTIONAL_WRITES_ENABLED, DOCUMENT_INSTITUTIONAL_ALFRESCO_TARGET y el acuse DOCUMENT_INSTITUTIONAL_WRITER_ACK=exclusive-writer-institutional-documents. Se rechaza un origen que coincida con DEV o preproducción cuando esos destinos están declarados.

El perfil requiere una ruta absoluta DISPATCH_PILOT_LEASE_PATH en un volumen persistente y una barrera acreditada contra otros escritores del sobre. DOCUMENT_EXTERNAL_WRITERS_FENCED=true es una declaración operativa que solo debe configurarse cuando el entorno cumpla esa condición. La bandera no bloquea clientes externos. El despliegue debe usar el mismo volumen y ruta en reinicios y reemplazos del proceso. No usar este perfil para abrir todas las escrituras de DEV.

### Aceptación acotada en DEV

El lanzador aislado acepta `DOCUMENT_WRITE_PROFILE=dev-acceptance` con `DOCUMENT_DEV_ACCEPTANCE_WRITES_ENABLED=true`, el acuse `DOCUMENT_DEV_ACCEPTANCE_ACK=owner-authorized-dev-acceptance-test-scope`, destino/acuse DEV coincidentes y un `DISPATCH_PILOT_LEASE_PATH` absoluto. `DOCUMENT_DEV_ACCEPTANCE_SCOPE_JSON` debe incluir `version`, `expiresAt` (UTC, hasta 24 horas), los UUID exactos de las carpetas configuradas, `readOnlyDocumentIds` y `allowedEmissionCodes`. Un alcance malformado, vencido o que no coincida apaga las escrituras. El perfil no exige ni declara fencing global: registra `globallyFenced=false`, limita las rutas a las carpetas exactas y utiliza un lease de un solo proceso local. Este lease no controla otros hosts, aplicaciones o clientes Alfresco; queda riesgo residual de concurrencia externa. Las operaciones que no consumen numeración pueden habilitarse con `allowedEmissionCodes: []`; el lanzador fuerza emisión oficial a `false` hasta contar con una serie aprobada. Los interruptores por operación siguen siendo independientes. Este perfil fuerza apagados los pilotos de jerarquía administrativa y plazos, que requieren sus propios ámbitos. No concede ACL ni sustituye las comprobaciones del actor.

Antes de un PUT del sobre se guarda junto al bloqueo una marca exclusiva por documento con la huella de la revisión esperada. No contiene el PDF, el sobre, credenciales ni la información de atención. Tras un reinicio, el backend solo elimina la marca automáticamente si un GET acredita exactamente la revisión escrita. Una ausencia o una revisión distinta exige conciliación operativa. No borrar marcas o bloqueos para repetir una escritura. Alfresco conserva la autoridad documental. El proceso no obtiene una precondición atómica frente a otro cliente por usar esta marca.

En el perfil institucional, DOCUMENT_RESPONSE_LINK_WRITES_ENABLED habilita exclusivamente la vinculación de respuestas existentes. Es independiente de despacho y atención. Las capacidades se calculan a partir de las banderas, el bloqueo y los permisos del actor. Un cambio de perfil no elimina una escritura pendiente de conciliación.

### Propuestas y decisiones de revisión

El backend requiere `DOCUMENT_PROPOSAL_WRITES_ENABLED=true`, un perfil acotado (`dev-acceptance`) o institucional válido y una carpeta por dependencia en `ALFRESCO_PROPOSAL_FOLDER_NODE_IDS_JSON`. La carpeta de borradores debe tener un UUID distinto de los de las bandejas documentales. Los actores usan su propia sesión y necesitan permisos efectivos sobre el original y el borrador. La instalación debe admitir versionado, `cm:references` y el modelo documental requerido. El directorio institucional de Alfresco debe resolver al revisor vigente.

Las revisiones pendientes se consultan desde Recibidos. El alcance de la lista está limitado a los documentos visibles y a la competencia del revisor. Una observación o devolución exige motivo. El autor guarda un PDF nuevo y vuelve a presentarlo. La aprobación se vincula a la revisión y a las huellas de la versión.

Las rutas de conciliación reutilizan la solicitud original. Una operación ambigua puede dejar una preparación en el sobre o una huella técnica pendiente de confirmación. Después de perder el formulario, recuperar el resultado exige la solicitud original y la evidencia del repositorio. La ausencia de un registro nunca justifica repetir la mutación. La carpeta, el modelo y las ACL deben validarse con cada actor antes de habilitar la operación real.
