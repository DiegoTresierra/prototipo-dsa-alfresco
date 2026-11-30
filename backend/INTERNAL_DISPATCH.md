# Contrato de despacho interno

## Jerarquía

| Emisor | Destinatarios de la misma dependencia |
| --- | --- |
| Dirección | Jefatura o Especialista |
| Jefatura | Especialista con supervisión institucional comprobada |
| Especialista | Ninguno |

La derivación Jefatura a Especialista permanece bloqueada si falta el proveedor real de supervisión. La distribución entre Direcciones es otro flujo. Un despacho no crea carpetas personales ni duplica el PDF.

## Directorio y validaciones

GET /api/directory/dispatch-recipients devuelve recipients y allowedRecipientRoles. El adaptador clásico consulta exclusivamente grupos configurados, pagina y normaliza autoridades USER; mantiene intacto el cliente público v1 de otros consumidores. Se intersecta dependencia con función, comprobando personas habilitadas.

No se infieren unidades o roles desde nombres. unit puede ser null y no oculta destinatarios válidos. ALFRESCO_USER_UNIT_ASSIGNMENTS_JSON es un enriquecimiento opcional, no una lista de autoridad. Los errores de directorio no se convierten en listas vacías.

POST /api/documents/dispatch requiere sesión, CSRF, identidad institucional vigente y autoridad documental. Acepta documentId, recipientUserIds, instruction, priority, requestKey y originAssignmentId cuando corresponde. El servidor valida nuevamente roles, dependencia, destinatarios y encargo de origen.

Dirección no necesita una asignación previa para despachar un PDF institucional autorizado. Jefatura necesita encargo propio vigente y supervisión verificable. La existencia de lectura Por conocimiento no concede derivación.

La pertenencia se verifica por Alfresco, incluyendo cm:contains secundarias. Si /parents devuelve 403, se puede comprobar positivamente la asociación desde las bandejas configuradas; no se permite acceso global ni se utiliza únicamente parentId.

## Persistencia y responsabilidades

El modo institucional usa gd:asignaciones en el original, con schemaVersion, revision, documentId, dispatches e history, además de colecciones compatibles de respuestas y revisión. El JSON local no es un fallback silencioso.

Todos los destinatarios son responsables equivalentes y conservan estado individual. Los registros apuntan al mismo UUID. Las proyecciones gd:responsablesActuales y gd:dependenciasResponsablesActuales son multivalor, sin responsable principal ni relación posicional entre arrays.

No se escribe una selección arbitraria en las propiedades singulares antiguas. Para mí representa una asignación propia, no un permiso adicional.

GET /api/documents/dispatches devuelve asignaciones; include=documents incorpora metadatos autorizados. Cada actualización de bandeja vuelve a consultar documentos y asignaciones. Un fallo visible no se presenta como bandeja vacía.

La cola por UUID cubre lectura, validación, PUT y GET de verificación. Se detectan cambios externos comprobables, sin prometer CAS o exclusión distribuida. Se conserva idempotencia por actor/clave/payload.

El límite aplicativo del sobre completo es 256 KiB en UTF-8; el exceso se rechaza sin truncar. No se atienden obligaciones ni se sincroniza gd:estado al despachar.

Véanse [operación controlada](ALFRESCO_DISPATCH_PILOT.md), [atención](ATTENTION_FLOW.md) y [seguridad](ARCHITECTURE_AND_SECURITY.md).

## Integración de jerarquía institucional

El adaptador `institutionalHierarchyProvider.js` resuelve especialistas y revisores
desde las unidades y asignaciones activas `gdo:*` de Alfresco. Contrasta personas
habilitadas y grupos institucionales exactos mediante el mismo contrato clásico
paginado del directorio. El cliente público v1 se conserva para diagnóstico y
otros consumidores; su listado de miembros no sustituye esta comprobación.
Los subgrupos no acreditados, errores o páginas incompletas bloquean la resolución.

`HIERARCHY_READ_STORAGE=alfresco` es el valor predeterminado. Requiere configurar
la cuenta lectora y los contenedores existentes mediante las variables
`ALFRESCO_HIERARCHY_SERVICE_USERNAME`, `ALFRESCO_HIERARCHY_SERVICE_PASSWORD`,
`ALFRESCO_HIERARCHY_STORAGE`, `ALFRESCO_HIERARCHY_CONTAINER_NODE_ID` y
`ALFRESCO_HIERARCHY_AUDIT_CONTAINER_NODE_ID`. La cuenta debe ser no administrativa
y disponer de lectura efectiva. Esta integración no crea contenedores ni despliega
el modelo organizativo. JSON, si se selecciona expresamente, solo muestra el
organigrama provisional y nunca resuelve autoridad.

La Jefatura solo obtiene especialistas de su unidad activa y única; necesita además
su propio encargo vigente y ACL documental para despachar. Un especialista se
presenta a su Jefatura real. La revisión por Dirección exige una Dirección vigente
inequívoca en su dependencia; no se selecciona arbitrariamente entre varias.
Se comparan revisiones institucionales antes y después de resolver y se bloquean
operaciones administrativas pendientes de conciliación. Las decisiones de revisión
y emisión mantienen sus bloqueos de escritura y autoaprobación anteriores.

Las rutas administrativas y de auditoría revalidan la identidad institucional.
Las capacidades mutables del backend permanecen bloqueadas aun si se cambian sus
flags: no existe todavía garantía suficiente de exclusión, cobertura y recuperación.
Los servicios simulados de cambio de Jefatura y reasignación de especialista
comparten una cola local por dependencia y exigen `NO_PENDING` antes de registrar
la intención y otra vez antes de desactivar la relación anterior. `HAS_PENDING`,
`INDETERMINATE` y la ausencia de lector bloquean el cambio. El adaptador de Jefatura
reutiliza `hasPendingResponsibilities`; no atribuye obligaciones de especialistas
a su superior. Ninguna responsabilidad se transfiere automáticamente.

Está pendiente acreditar un lector con cobertura documental e institucional
completa para ambas operaciones. Un resultado vacío de búsqueda o una relación
visible no lo sustituyen. La cola no protege contra otros procesos ni contra una
nueva asignación concurrente por otro escritor. Las comprobaciones GET tampoco
son una transacción ni una precondición de escritura del repositorio. Estas
limitaciones impiden habilitar cambios administrativos reales en esta entrega.

La autenticación del lector de jerarquía usa la API de tickets y verifica mediante
GET `/people/-me-` la identidad exacta, su habilitación y ausencia de privilegios
administrativos. Un POST de autenticación compartido entre lectores obtiene el
ticket; las consultas posteriores lo reutilizan. Un 401 permite renovar la
autenticación; la revalidación periódica de identidad usa GET sin crear tickets
adicionales. Las peticiones mutables de nodos no tienen reintentos automáticos.
El ticket permanece en memoria del backend, separado de las sesiones de usuarios
y de los datos institucionales.

El verificador `scripts/check-hierarchy-service.mjs` usa el mismo cliente y el
contrato clásico de grupos. Solo necesita los contenedores de jerarquía y auditoría
para leer. El contenedor LAB no es requisito de lectura; los controles de escritura
y aislamiento de los clientes administrativos y de laboratorio siguen separados.

Los registros inactivos de cambios de Jefatura o reasignaciones son historia:
no duplican relaciones vigentes ni conservan autoridad para su antiguo titular.
La resolución por grupos y relaciones activas no convierte una unidad temporal de
ensayo en unidad institucional aprobada. Los códigos y las relaciones destinados a
emisión o decisiones reales requieren validación institucional independiente.

## Recuperación de un envío desde el navegador

Antes del POST, la aplicación reserva en IndexedDB el payload completo bajo el actor y el UUID original. Dos pestañas del mismo origen y perfil comparten la reserva. La instrucción y los destinatarios permanecen en el perfil del navegador mientras dure la conciliación. Las credenciales y el token CSRF quedan fuera. Alfresco sigue siendo la fuente del despacho confirmado.

Tras un timeout, un 502, una respuesta incompleta o un conflicto ambiguo, «Verificar despacho» realiza un GET a /api/documents/dispatches con documentId, requestKey y, para Jefatura, originAssignmentId. La consulta revalida identidad y ámbito. Jefatura necesita el encargo vigente y competencia sobre sus destinatarios. Un recibo coincidente permite presentar la operación ya registrada. La revisión jerárquica enviada se conserva en el intento local; el registro histórico permite contrastar unidad y destinatarios.

Una búsqueda sin coincidencia devuelve INDETERMINATE. Un error de autorización mantiene el bloqueo. Únicamente un rechazo explícito de la misma solicitud antes de la escritura permite corregirla y generar otra clave. Si el navegador se interrumpe antes de recibir ese rechazo, se requiere conciliación autorizada. No borrar la reserva para forzar un segundo envío.

La recuperación del intento requiere el mismo origen, perfil y datos de sitio conservados. Si esos datos se pierden o se cambia de dispositivo tras un envío ambiguo, detener el ensayo y conciliar el original en Alfresco antes de iniciar otro despacho.

## Plazos por asignación en el piloto

Los despachos nuevos consultan la configuración de tiempos de la dependencia emisora y fijan por destinatario el valor, unidad, prioridad, fecha de asignación, fuente y revisión. Se aplican los valores predeterminados del servicio solo cuando ese servicio los devuelve. Una configuración de persistencia incompleta o una lectura fallida bloquea la creación del nuevo despacho. La conciliación de un despacho existente reutiliza su snapshot. Las asignaciones antiguas sin snapshot quedan sin plazo verificable.

Para DIAS se cuentan las fechas hábiles siguientes a la fecha de asignación en America/Lima. El último día completo sigue a tiempo y la bandera cambia desde la medianoche del día calendario siguiente, aunque sea fin de semana. La interfaz muestra «Calendario laboral provisional (lunes a viernes)». El piloto carece de calendario de feriados y sus plazos no son normativos. La configuración general por prioridad aplica a nuevos despachos. Ampliar el plazo de un encargo individual requerirá un flujo separado con autorización e historial.

HORAS conserva la duración exacta original, con aviso cuando queda como máximo el 20 % del intervalo y vencimiento al alcanzar el instante límite. Los snapshots anteriores de DIAS que tenían una duración exacta conservan ese instante y se identifican como históricos. Cambiar la configuración no modifica snapshots ya guardados. Este cambio se prueba con Alfresco simulado y no requiere cambiar el modelo CMM.

## Documentos visibles sin asignar

`GET /api/documents/workload` incluye `receivedDocuments` para la dependencia revalidada de Dirección. El ámbito positivo es una asociación `cm:contains` en Por atender enumerada con la sesión del actor, junto con el nodo legible y el sobre validado en la misma consulta. Se agrupa por UUID. Quedan fuera los documentos propios identificables y los asociados a Emitidos o Por conocimiento de esa dependencia. Un original de otra dependencia puede ser elegible si el destinatario lo tiene realmente en Por atender.

La lista muestra `UNASSIGNED` únicamente cuando no hay registro local de despacho, respuesta o revisión, ni cierre formal, ni evidencia heredada que haga ambigua la ausencia. `ACTIVE` identifica encargos locales ASIGNADO o DESPACHADO. `HISTORY` conserva el caso local sin encargos activos y `CLOSED` corresponde al cierre formal verificado. `UNVERIFIABLE` cubre evidencia incompleta, sobre inválido, cierre sin conciliar o señales heredadas sin respaldo suficiente. Los nodos que el actor no puede leer solo afectan la cobertura agregada. Los contadores de documentos son independientes de los contadores de encargos y de los filtros por responsable.

El registro actual permite afirmar ausencia de encargos **registrados** en el ámbito consultado. No acredita un historial institucional fuera del modelo actual. `gd:estado` no reemplaza al sobre ni al recibo de cierre. No existe una fecha de recepción persistida y verificable en este contrato, por lo que `receivedAt` queda en `null`.
