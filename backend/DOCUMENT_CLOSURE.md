# Cierre documental V0.1

Guía principal del evaluador, evidencias, motor simulado y adaptador Alfresco. La política
funcional es preliminar; la aprobación institucional está pendiente.

## Flujo vigente de revisión

El cierre nuevo por API exige una respuesta final explícita de Dirección. Puede incluir un mensaje propio o un documento propio vinculado y una selección de mensajes aprobados y documentos vigentes. La selección forma parte de la intención de cierre y su conciliación. Los cierres históricos siguen siendo legibles. Una propuesta activa de un encargo exigible bloquea el cierre hasta su aprobación. La atención directa sin encargos requiere recepción verificada en Por atender, sin clasificación de conocimiento ni conflicto con otras clasificaciones. Se mantienen las comprobaciones de autoridad, ubicación y revisión documental.

Véase [Atención y respuestas](ATTENTION_FLOW.md). Las secciones de diseño preliminar que siguen describen también etapas previas del piloto.

## Estado operativo

La bandeja «Aprobar cierres» usa `GET /api/documents/closure` sin parámetros para descubrir intervenciones por dependencia. Enumera por GET las bandejas institucionales configuradas, incluidas asociaciones secundarias `cm:contains`, pagina y deduplica UUID/ámbito. Cada fila reutiliza la evaluación protegida existente. Muestra cumplimiento, pendientes, responsables, cierres ya registrados y errores indeterminados; un PDF en Emitidos sin intervención no se convierte automáticamente en candidato. Una lectura denegada genera advertencia parcial y no publica los metadatos del nodo. Un fallo de paginación rechaza la consulta; no representa bandeja vacía.

Al abrir una fila se obtiene una evaluación nueva mediante `GET /api/documents/closure?documentId=...`; ninguna evaluación de lista autoriza una escritura. La interfaz refresca tras atención/cierre y conserva las guardas de sesión, CSRF, competencia, ACL, integridad y conciliación. La bandeja no otorga autoridad para cerrar a Jefatura o Especialista, no cambia `gd:estado`, no mueve documentos y no confunde `MET` con un cierre formal.

Las pestañas son Aptas, Pendientes y Cerradas. Aptas requiere cumplimiento documental MET sin bloqueos, operación pendiente ni incertidumbre; no habilita la escritura por sí misma. Pendientes distingue obligaciones sin atender de evidencia indeterminada. Cerradas exige un proceso V2/ALFRESCO/CERRADA validado junto con su operación COMMITTED y evento, leído del original y correspondiente a la dependencia consultada. El GET devuelve un recibo de lectura con UUID, proceso, operación, actor y fecha; los registros SIMULATED no producen ese recibo. Una operación incierta nunca basta para declarar cierre. Solo se muestran fecha y actor en la categoría acreditada. Los contadores se publican únicamente con cobertura completa de las bandejas configuradas y evaluaciones disponibles; en otro caso son null y la interfaz avisa de consulta parcial. No se afirma cobertura de ubicaciones ajenas al ámbito configurado.

La evaluación devuelve la huella de las propiedades leídas; la bandeja la compara con su instantánea de metadatos y responsabilidades. Si cambiaron, la fila queda indeterminada y se retiran los contadores completos hasta actualizar, sin afirmar atomicidad frente a escritores externos.

- Hay endpoint de evaluación e interfaz Dirección; los POST de cierre y conciliación
  están preparados, pero deshabilitados por defecto e independientemente del despacho.
- No hay operaciones de anulación, confirmación de conocimiento, archivo ni reapertura.
- Evaluar MET no autoriza ni ejecuta cierre. Todos los resultados del evaluador
  mantienen formalClosureAllowed, canRequestFormalClosure y writesEnabled en false.
- El motor simulado conserva V1/SIMULATED. El adaptador Alfresco usa exclusivamente
  V2/ALFRESCO. Se rechaza promover registros simulados; no se proyecta gd:estado.
- Se preservan UUID, PDF, ACL, ubicaciones, atención individual, respuestas y revisión.
- Cierre integral, reapertura, propuestas mutables, emisión y derivaciones restringidas
  no se habilitan por instalar, probar o publicar este hito.

## Política funcional preliminar

El cierre ordinario es una decisión explícita de Dirección competente sobre su
dependencia; no exige un circuito artificial SOLICITADA/EN_REVISION. Una obligación
válidamente ATENDIDO basta preliminarmente, sin exigir PDF universalmente. Cada
responsable conserva su obligación: atender una hija no atiende la de origen.
Una propuesta aprobada no equivale a emisión; emitir tampoco atiende una obligación.

Solo las anulaciones con motivo y autorización institucional acreditada dejan de
ser exigibles; todas anuladas válidamente pueden resultar MET. Falta de evidencia
es INDETERMINATE; obligaciones pendientes o inconsistencias verificadas bloquean.
Una reasignación no sustituye implícitamente otra obligación.

Conocimiento requiere clasificación verificable, padrón completo y confirmación
individual explícita. La carpeta solo es un indicio. No cambia atención ni otras
confirmaciones. Los casos exclusivamente para conocimiento no usan cierre ordinario.
En casos mixtos se evalúan ambas obligaciones. Sin asignaciones ni clasificación
verificable, el resultado es indeterminado.

Cerrar DSA no cierra DTI aunque compartan UUID. El cierre integral necesita política
y autoridad específicas y permanece bloqueado. Reabrir es excepcional; archivo y
conservación son posteriores e independientes. No hay movimientos, ACL, retención
ni eliminación automáticos.

## Evaluador y preflight

`evaluateClosure({envelope, scope, evidence, evaluatedAt})` es puro. Exige sobre
validado y ámbito exacto `{type:'dependency',dependency:'dsa'|'dti'}` o
`{type:'document'}`. El integral devuelve BLOCKED. Devuelve versión, UUID, ámbito,
revisión, resumen de obligaciones/conocimiento, MET/BLOCKED/INDETERMINATE, requisitos,
códigos de bloqueo, evidencias verificadas/faltantes, políticas pendientes y fecha.
MET no certifica suficiencia de respuesta ni competencia formal.

`createClosurePreflight(settings,{fetchImpl,clock,institutionalProvider})` expone
internamente `preflight({documentId,scope},session)`. Revalida sesión, persona habilitada,
grupos paginados e IDs exactos. Exige ACL del actor, PDF cm:content y pertenencia a
bandejas configuradas mediante cm:contains, incluidas asociaciones secundarias.
Aplica la política de lectura adicional de Jefatura/Especialista. Rechaza ámbito
integral y dependencia ajena. No usa cuenta técnica ni organization.json.

Valida sobre y proyecciones, consulta propuestas/versiones y referencias accesibles,
y llama al lector de evidencias. Un GET final detecta cambios de propiedades durante
el recorrido. No verifica una firma del PDF original ni un snapshot transaccional.
Una referencia cm:references no prueba suficiencia ni emisión oficial. Las propuestas
opcionales verificadas no exigen emisión; la evidencia inaccesible sigue siendo incompleta.

## Contrato closureEvidence V1

Extensión opcional estricta del sobre; exactamente:

```json
{"schemaVersion":1,"cancellations":[],"classifications":[],"confirmations":[],"events":[]}
```

Campos comunes de registro: id, documentId, dependency, actorUserId, at,
documentRevision, requestKey, eventId. Campos adicionales por sección:

| Sección | Campos | Acción |
| --- | --- | --- |
| cancellations | assignmentId, reason | CANCEL_ASSIGNMENT |
| classifications | exclusive, recipientUserIds | CLASSIFY_KNOWLEDGE |
| confirmations | classificationId, recipientUserId | ACKNOWLEDGE_KNOWLEDGE |

Cada evento contiene exactamente id, action, recordId, actorUserId, dependency,
at, documentRevision, requestKey, payloadHash. ID: SHA-256 de JSON
`[documentId,actorUserId,requestKey,action]`. La huella cubre el registro completo
con claves de objetos ordenadas recursivamente y orden de arrays conservado.
Debe coincidir en todos los campos comunes. La huella NO es firma de autoría.

Se rechazan campos extra, versiones desconocidas, IDs/claves repetidos, eventos
huérfanos, reutilizados o alterados. UUID y dependencia deben coincidir. Revisión
histórica positiva y no superior a la actual; fechas UTC ISO válidas; identificadores
hasta 250 caracteres; motivo no vacío hasta 2000. El futuro escritor generará fechas
en servidor. Reintentar debe recuperar el registro, no añadir una copia.

Cancelación: asignación existente, misma dependencia, ANULADO y fecha no anterior
a su creación. El estado no acredita autorización; tampoco permite modificar una
atención histórica. Clasificación: una por dependencia, padrón único, completo y no
vacío. V1 no permite reclasificar o sustituir padrones sin contrato posterior.
Confirmación: actor igual al destinatario, perteneciente al padrón, clasificación
previa de la misma dependencia; una confirmación por destinatario/clasificación.

## Lectura y competencia de evidencias

`readClosureEvidence` solo consume el contexto autorizado del preflight; no es una
ruta pública por UUID. Revalida personas y membresías con credenciales del actor.
Filtra dependencia antes de consultar actores/competencias ajenos. No expone UUID
ni detalles de pruebas inaccesibles. La validación estructural del sobre completo
puede rechazar inconsistencias de otra sección sin revelar su contenido.

El proveedor interno GET-only `verifyClosureEvidence` recibe documento, dependencia,
acción, actor, registro, evento, hash, revisión y autorización del actor. Debe obtener
prueba REAL de autoría/competencia y autorización histórica; no repetir la entrada.
Su respuesta exige verified true, source alfresco, referencia y coincidencia de
documento/dependencia/acción/actor/registro/evento/hash/revisión y authorizedAt con
la fecha histórica. Sus groupIds se contrastan con membresías vigentes. Cancelar
y clasificar requieren Dirección actual de la misma dependencia.

Para clasificación, el proveedor acredita exclusive y el padrón completo obtenido
de fuente institucional; se compara el conjunto, no un subconjunto del JSON.
Se comprueba cada destinatario habilitado. Cada confirmación exige también prueba
vinculada a actor/evento, sin exigir Dirección al destinatario. Identidad deshabilitada
o dependencia cambiada produce evidencia incompleta, sin inventar vigencia histórica.

El lector transforma pruebas en atestaciones internas para el evaluador:
schemaVersion, UUID, dependencia y envelopeRevision actual; cancelaciones con motivo,
fecha y autorización; conocimiento con clasificación, padrón y confirmaciones.
Cada atestación incluye verified, source y referencia. No se acepta desde React.
No existe proveedor real ni fallback: las respuestas positivas de pruebas son mocks.

## Validación y preservación del sobre

El sobre base conserva schemaVersion 1 y todas sus secciones. parseAssignments llama
a validadores independientes y versionados de las extensiones conocidas antes de
devolver datos a los consumidores. Ausencia de extensiones es compatible históricamente;
malformación o versión conocida no soportada rechaza lectura/escritura dependiente.
No se añadieron estados o acciones al historial general.

envelopeExtensions compara la unión de campos ajenos a escritores documentales e
impide añadir, borrar o modificar esos campos accidentalmente. Las extensiones
desconocidas se preservan opacas y no conceden autoridad. Se aplica en
alfrescoDispatchRepository.persistEnvelope y alfrescoProposalAdapter.save.
La validación temprana impide asociar respuestas o crear PDFs antes de detectar
evidencias malformadas. El sobre completo sigue limitado a 256 KiB UTF-8; no se trunca.

## Contrato de decisión simulada V1

closureProcesses y closureOperations son opcionales conjuntamente. Cada elemento
exige schemaVersion 1 y executionMode SIMULATED; campos exactos, sin extras.
Ausencia significa sin decisiones registradas, no apertura institucional certificada.

Proceso:

```text
schemaVersion, executionMode, id, documentId, dependency, state=CERRADA,
authority {userId, functionalRole=direccion, dependency, reference, groupIds},
at, reason, sourceEnvelopeRevision, committedEnvelopeRevision,
evidence {sourceHash, evaluationHash, assignmentIds},
events [{id, operationId, action=CLOSE_INTERVENTION, actorUserId, at,
         requestKey, payloadHash}]
```

Operación:

```text
schemaVersion, executionMode, id, processId, documentId, dependency,
actorUserId, requestKey, reason, expectedEnvelopeRevision,
phase=PREPARED|COMMITTED, at, payloadHash, sourceHash, evaluationHash
```

ordinaryClosureContract define IDs y huellas canónicas. Proceso: UUID/dependencia;
operación: acción/UUID/actor/clave. La intención incluye motivo y revisión esperada.
sourceHash cubre el sobre, evidencias e historial, excluyendo revisión y cierres.
evaluationHash excluye solo fecha y revisión. No duplica PDFs ni historiales ajenos.
Los assignmentIds deben pertenecer al ámbito. Se valida correspondencia entre
proceso/evento/operación, actor, motivo, fechas, revisiones y huellas. Una dependencia
solo puede tener un proceso CERRADA; no admite PREPARED posterior sobre ella.

## Motor, aislamiento y recuperación

createOrdinaryClosureEngine expone decide y reconcile con entrada exacta: documentId,
scope por dependencia, expectedEnvelopeRevision, requestKey y reason. No recibe
autoridad ni approved/MET del cliente. Exige almacén genuino sellado mediante WeakSet
y Object.freeze, transporte distinto de global fetch y hostname .invalid.
createClosureSimulationStore solo usa copias privadas en memoria: no tiene I/O.
snapshot/replaceFixtureNode son herramientas de pruebas, no rutas productivas.

El proveedor GET-only authorizeOrdinaryClosure debe acreditar acción CLOSE_INTERVENTION,
actor, UUID, dependencia y revisión, con referencia y grupos contrastados. No basta MET,
rol de sesión o permisos técnicos. Falta de proveedor bloquea. La misma cola withDocument
usada por los otros servicios debe cubrir toda la operación; el motor no crea otra.

Secuencia: validar autoridad y preflight vigente; comprobar clave/intención/revisión;
guardar PREPARED (revisión +1); revalidar identidad, competencia y preflight; comparar
huellas; guardar decisión y COMMITTED juntos (revisión +1); leer/verificar resultado.
El mutex se libera en errores. Decisiones anteriores son inmutables; la fase es una
proyección monotónica del diario. Una clave distinta no reabre ni sobrescribe cierre.

Timeout PREPARED exige reconcile explícito, sin repetir decide. Solo continúa si
origen, revisión, requisitos y autoridad siguen válidos. Timeout COMMITTED recupera
el resultado existente tras revalidar identidad, competencia y ACL. No se borra un
pendiente incompatible: abortarlo requiere contrato posterior. No hay éxito basado
solo en respuesta incompleta ni reserva automática después de resultado incierto.

Un proceso nuevo no conserva decisiones: restaurar un snapshot es una simulación
explícita de pruebas y mantiene SIMULATED. No hay durabilidad, reinicio operativo,
conversión a cierre real ni transacciones distribuidas. La cola protege una instancia;
GET sucesivos no protegen de escritores externos ni cambios posteriores.

## Restricciones después del cierre

Los controles por ámbito se incorporan antes de los efectos en:

- createDispatch, attendAssignment y linkResponse del repositorio documental.
- execute CREATE/REVISE y reviewTransaction del adaptador de propuestas; mediante
  este último, decisiones de revisión y emisión de respuesta aprobada.
- issue/issueReviewed del servicio oficial, diferenciando nuevas operaciones de
  recuperación de emisiones legítimas ya iniciadas.
- El proxy ya rechaza mutaciones de nodos existentes; solo permite creación genérica
  controlada y lectura. No se amplía esa allowlist. El reintento de distribución
  comprueba la intervención destinataria, sin bloquear automáticamente otro ámbito.

La guarda de preservación se complementa con closedInterventionPolicy: solo una
decisión V2/ALFRESCO bloquea su dependencia; SIMULATED no concede ese efecto. Antes
de habilitar: aprobar competencias, proveedor real, ACL, resolución de pendientes,
procedimiento excepcional y vínculo a versión/hash del PDF original. El contrato real
no debe aceptar decisiones SIMULATED como evidencia institucional.

## Validación y privacidad

La suite ejercita lectura y escritores con mocks, ACL, revocación, evidencias,
idempotencia, cola, tamaño, cambios, timeout, restauración y preservación. Edge usa
bundle compilado y APIs locales simuladas. No acredita permisos o autoridad reales.
Ejecutar los comandos del README: suite completa, lint, build, Edge y git diff --check.

No publicar .env.local, evidencias DEV, manifiestos, bloqueos o artefactos. Esta guía
no contiene inventarios ni identificadores operativos. El 502 anterior no tiene log
persistido suficiente para identificar su causa; no se atribuye a un origen supuesto
ni se oculta con reintentos automáticos.

## Hito 6: autoridad y persistencia preparada, habilitación pendiente

createClosureAuthority exige identidad real habilitada mediante people/-me-, grupos
personales paginados, rol Dirección y dependencia exacta, revisión del sobre y ACL
del documento. La competencia es la intersección del grupo funcional configurado
con el grupo de dependencia; nunca el grupo funcional por sí solo. Las consultas
GET realizadas confirmaron una función compartida y dependencias distintas en la
API clásica; v1 de miembros mostró omisiones. La consulta de grupos personales con
la cuenta técnica fue denegada: no sustituye la comprobación de la sesión del actor.
No se incluyen identidades personales, UUID ni evidencias DEV en esta guía.

Se preserva el resolvedor general: pertenencias ambiguas, incluidas múltiples
dependencias sin contexto institucional resuelto, siguen rechazadas. No se amplían
privilegios ni se interpreta organization.json como autoridad. El proveedor de cierre
ordinario no acredita retrospectivamente anulaciones o confirmaciones: esa prueba
histórica sigue pendiente y los casos incompletos continúan bloqueados.

createAlfrescoClosureStore conserva el mismo JSON y mutex del repositorio documental.
Lee con el actor y reautoriza antes de cada escritura. La identidad técnica debe
coincidir con la configurada, estar habilitada y ser no administrativa, con update
efectivo sobre el nodo. El PUT solo incluye gd:asignaciones. Compara el origen completo,
respeta 256 KiB, conserva decisiones y extensiones, verifica mediante GET y no toca
aspectos, ACL, PDF ni proyecciones. Se mantienen IDs, revisiones e idempotencia del motor.

Los elementos de closureProcesses/closureOperations aceptan dos pares versionados:
V1/SIMULATED y V2/ALFRESCO. Proceso y operación deben coincidir. Nunca se permite al
adaptador REST guardar SIMULATED ni leerlo como cierre real. La revisión del sobre
base permanece en schemaVersion 1; no hay CMM nuevo ni conversión automática.

Endpoints protegidos:

- GET /api/documents/closure?documentId=...: preflight y autoridad vigentes; expone
  canClose solo con permisos, requisitos, ausencia de pendientes y habilitación completa.
- POST /api/documents/closure: confirmación explícita. Entrada exacta: documentId,
  expectedEnvelopeRevision, requestKey y reason. Dependencia y actor salen de sesión.
- POST /api/documents/closure/reconcile: conciliación explícita con la misma entrada.

Los POST exigen sesión, CSRF y guardas independientes. La UI de Dirección consulta
requisitos y oculta la acción hasta canClose. Exige constancia, conserva clave en el
intento y recupera los datos del diario pendiente en una nueva consulta. No decide
por visibilidad del botón ni acepta respuesta incompleta como cierre confirmado.

Variables nuevas, NO configuradas automáticamente ni en .env.local:

- DOCUMENT_CLOSURE_WRITES_ENABLED=false por defecto.
- DOCUMENT_CLOSURE_ENVIRONMENT: solo se admite dev; el piloto también debe ser dev.
- DOCUMENT_CLOSURE_EXPECTED_TARGET: coincidencia exacta e independiente con el destino.
- DOCUMENT_CLOSURE_ACKNOWLEDGEMENT: requiere la confirmación explícita de operador
  single-instance-exclusive-writer-dev-closure. No habilitarla antes de revisión.

También se exige piloto validado y lease de instancia única realmente adquirido en
este proceso. Cambiar ALFRESCO_TARGET no basta. Preproducción no está habilitada.
La exclusión local no protege de otra máquina, otro lease o escritores externos.

La regla anterior `CLOSURE_REAL_READINESS_BLOCKED` ya no se aplica al cierre ordinario
de `dev-acceptance`: esa ruta usa el ámbito exacto DEV, lease local, intención durable,
comparación del sobre y snapshot del nodo, y verificación posterior por GET. Esto no
declara fencing global ni ofrece CAS frente a un escritor externo; el perfil limita
el alcance a las carpetas de aceptación y mantiene ese riesgo residual explícito.
La guarda `CLOSURE_REAL_READINESS_BLOCKED` sigue aplicándose a la ruta heredada de
registro independiente, que no forma parte del cierre ordinario por asociaciones.
La habilitación de configuración no equivale a una aceptación real: aún se requieren
sesión autorizada, ACL efectiva y una prueba sobre un documento nuevo de ensayo.

Una escritura incierta se verifica por GET y nunca se repite ciegamente. Si el diario
PREPARED/COMMITTED existe, puede conciliarse tras recrear los servicios desde Alfresco;
se prueba con mocks. Si no se confirmó ni el primer diario, la instancia activa bloquea
otro PUT mediante un registro volátil de incertidumbre. No hay prueba de ausencia de
una petición tardía tras reinicio: se requiere detener escrituras y conciliación humana
antes de reactivar. Esta limitación y la ausencia de compare-and-swap/transacción
distribuida impiden declarar la habilitación real segura sin el procedimiento operativo.

Estado de validación: implementación y PUT/GET, HTTP, concurrencia, recuperación y UI
probados con mocks. En DEV solo se hicieron GET de grupos e identidades; no hay cierre
real ni prueba de sesiones finales o update del actor/documento concreto.

Antes del primer PUT autorizado debe presentarse un PDF de prueba expresamente
designado en una bandeja institucional existente, su preflight MET, la sesión Dirección
y sus grupos/ACL reales. Operaciones previstas: dos PUT del sobre (PREPARED y COMMITTED)
y GET de verificación, sin mover PDF ni cambiar gd:estado. Conservar clave y registro;
ante timeout detener otros cierres, leer/conciliar, nunca borrar la decisión ni
reutilizar SIMULATED. No se ha elegido ni alterado un documento institucional para ello.
No habilitar mientras estos controles o la conciliación del entorno no estén resueltos.

## Evaluación final de preparación y recuperación

No se dispone de una sesión real de Dirección accesible al proceso de validación;
las sesiones del BFF son memoria de su proceso y no se importan desde la cuenta técnica.
La prueba con actor requiere abrir la aplicación y verificar people/-me-, membresías,
documento y GET /api/documents/closure en esa misma sesión, sin exportar cookies ni tokens.
La cuenta técnica de lectura no acredita al actor. Pertenecer a varias dependencias
continúa siendo ambiguo para el resolvedor general: se rechaza, no se infiere competencia
global. Esa política de sesión múltiple necesita un contrato posterior explícito.

El PDF de prueba seleccionado se identifica solo en la comunicación privada del trabajo,
no en esta guía pública. Antes de proponer un cierre debe estar atendida su obligación
vigente mediante el flujo legítimo y una evaluación nueva debe alcanzar MET. No se ha
modificado su asignación ni autorizado esa atención como parte de esta validación.

### Clasificación diagnóstica

closureRecoveryAssessment.assessClosureRecovery es puro y no ejecuta ni autoriza
escrituras. Solo recibe un sobre validado y una intención vinculada a documento,
dependencia, ID de operación, huella de intención/origen y revisión esperada:

| Resultado | Evidencia mínima |
| --- | --- |
| NOT_EXECUTED | Prueba positiva de transporte nunca enviado, vinculada a la intención y procedente de un diario duradero verificado; escritores anteriores detenidos |
| APPLIED | Operación V2/ALFRESCO COMMITTED y proceso/evento estrictamente válidos, vinculados a la intención |
| PENDING | PREPARED comprobado y origen/revisión coincidentes |
| UNCERTAIN | No hay registro y no existe prueba positiva de no envío, aunque el documento parezca idéntico |
| CONFLICT | Identidad/huella distintas, contrato inválido o modificación no atribuible |

Todas devuelven mayAutomaticallyWrite e institutionalDecision en false. APPLIED es
un diagnóstico del recibo, no una nueva decisión ni prueba criptográfica de autoría.
La entrada dispatchProof del caso NOT_EXECUTED es un contrato para un lector de
transporte futuro: schemaVersion 1, source durable-dispatch-journal, verified true,
state NEVER_DISPATCHED, allPriorWritersStopped true, reference, documentId, operationId
y payloadHash coincidentes. No existe todavía un lector que produzca esa prueba real;
las pruebas positivas son sintéticas. Un flag del cliente no puede levantar la guarda.

### Solución propuesta para la incertidumbre sin primer diario

1. Antes de aceptar escrituras, aislar todos los escritores del UUID y conservar el
   mismo mutex. Confirmar que no hay otros backends, herramientas administrativas o
   clientes con update actuando sobre ese sobre. Un lease local no prueba esto.
2. Preparar un diario operativo privado duradero, separado del repositorio público,
   con identidad de instancia/arranque, destino, UUID, clave/ID estable, huellas,
   revisión esperada e intento. No almacena tokens ni funciona como autoridad documental.
   Es una propuesta pendiente; no se creó otro almacén ni base de datos en esta entrega.
3. Persistir y sincronizar INTENT_DURABLE antes de cualquier red. Persistir y sincronizar
   SEND_STARTED_DURABLE inmediatamente ANTES de enviar el PUT. Si no se puede garantizar
   esa secuencia o recuperar el diario, no enviar ni reintentar.
4. Tras respuesta, leer y validar en Alfresco y registrar el recibo. Un COMMITTED
   vinculado se recupera sin otra decisión. Un PREPARED coincide con una preparación
   observada; solo continúa mediante conciliación explícita y autoridad vigente.
5. Si hubo SEND_STARTED sin registro visible, mantener UNCERTAIN, no NOT_EXECUTED.
   Un timeout, varios GET iguales o una espera arbitraria no prueban ausencia. Exigir
   evidencia de terminación/cancelación del intento en el repositorio o un mecanismo
   de exclusión/idempotencia del repositorio que haga imposible una aplicación tardía.
6. Al reiniciar, cargar todos los intentos sin recibo antes de aceptar mutaciones;
   congelar los UUID afectados, conservar claves y evidencias y conciliar. No limpiar
   automáticamente intentos ni iniciar otra clave para resolver una incertidumbre.

El diario propuesto evita perder conocimiento del envío, pero NO añade compare-and-swap,
transacciones distribuidas ni protección frente a un escritor externo. Si no es posible
demostrar exclusividad y terminar/frenar intentos tardíos, se necesita un mecanismo
atómico del repositorio, sujeto a diseño y autorización separados. No se implementa
una extensión Alfresco ni se supone que un GET previo equivale a ese mecanismo.

### Escritores y puntos de protección

El repositorio de despacho/atención/respuestas y las rutas de cierre y recuperación
de distribución comparten withDocument del repositorio. El adaptador de propuestas
recibe esa misma cola y permanece restringido a mocks. La emisión oficial tiene su
cola de numeración; no escribe el sobre original directamente y la integración de
respuesta revisada entra por reviewTransaction. El proxy prohíbe PUT/DELETE de nodos
existentes y propiedades privilegiadas en creación. Estos controles son del BFF.

gd:asignaciones no es una propiedad protegida en el modelo consultado. Un cliente REST
con update puede eludir el BFF; no se realizó una escritura para demostrarlo ni se
cambiaron ACL. El control de otros escritores, las ACL de la sesión elegida, el origen
de evidencia histórica y la recuperación duradera siguen siendo condiciones bloqueantes.

### Procedimiento reservado para una futura primera prueba

Después de resolver los bloqueos: confirmar PDF/ámbito y usuario mediante GET con su
sesión, comprobar MET y autoridad, conservar en privado revisión y huella de origen,
y aprobar expresamente el intento. La petición contendrá documentId,
expectedEnvelopeRevision obtenido del GET actual, requestKey estable y constancia.
El backend añadirá actor, dependencia, fecha, pruebas y procesos; no se envía autoridad
desde el navegador. Se prevén solo PUT de PREPARED y COMMITTED y GET de verificación.
Verificar mismo UUID/PDF, gd:estado y asignaciones inalterados y recibo de cierre propio,
con otro ámbito intacto. Reinicio y repetición de la misma clave deben recuperar el
recibo sin incrementar decisiones. Ante cualquier incertidumbre, detener escrituras
y conservar evidencia privada; no borrar registros, cambiar clave o atender obligaciones
para forzar MET. La ejecución real sigue sin autorizarse.

### Ventana coordinada y precondición de escritura

La coordinación con otros desarrolladores reduce el riesgo, pero no impide escrituras
de otros clientes, otra instancia o la misma cuenta técnica. El perfil scoped DEV no
se registra como exclusividad global: restringe el alcance y serializa esta instancia,
pero conserva el riesgo de un escritor externo. La barrera `CLOSURE_REAL_READINESS_BLOCKED`
permanece en la ruta heredada de registro independiente y para cualquier despliegue
institucional que requiera fencing global.

La inspección GET separa ETag de metadatos y de contenido. Un ETag en /content no prueba
que proteja PUT /nodes/{id} ni cambios a gd:asignaciones. cm:versionable y versionLabel
permiten identificar versiones, pero no prueban una precondición de actualización.
Tampoco se interpreta la transacción interna de un PUT como una comparación atómica
con el GET anterior del cliente. No se añade If-Match sin soporte demostrado.

Fuentes primarias consultadas, fijadas a un commit público (no se ha certificado que
sea el código exacto del despliegue DEV):

- [Actualización de propiedades](https://github.com/Alfresco/alfresco-community-repo/blob/43453686d21f25d0ef33bf060c693d3c9be272ad/remote-api/src/main/java/org/alfresco/rest/api/impl/NodesImpl.java#L2756).
- [Recurso de actualización de nodos](https://github.com/Alfresco/alfresco-community-repo/blob/43453686d21f25d0ef33bf060c693d3c9be272ad/remote-api/src/main/java/org/alfresco/rest/api/nodes/NodesEntityResource.java).
- [Despacho PUT del framework](https://github.com/Alfresco/alfresco-community-repo/blob/43453686d21f25d0ef33bf060c693d3c9be272ad/remote-api/src/main/java/org/alfresco/rest/framework/webscripts/ResourceWebScriptPut.java).

En ese recorrido no se encontró validación If-Match o de versión esperada del sobre.
No constituye prueba universal de ausencia: podría existir una personalización del
despliegue. La condición pendiente es una precondición atómica, documentada y comprobada
para las propiedades de este nodo, que rechace una escritura obsoleta sin alterar nada.
Debe cubrir la carrera entre GET/PUT y los PUT tardíos tras timeout. La idempotencia
del comando y su recibo deben conservarse frente a esos casos, no solo el estado final
cuando todas las peticiones terminan normalmente. Un ensayo de escritura para comprobar
este soporte necesitaría una autorización separada y no se realiza en esta etapa.

Preparación de la ventana, todavía sin horario ni primera escritura autorizados:

1. Acordar inicio/fin, operadores y compromiso de no escritura con el compañero;
   mantener un único backend. Registrar expresamente los clientes que no se pueden
   bloquear. El lease local no modifica esas limitaciones.
2. Utilizar un PDF designado exclusivamente de ensayo. Confirmar mediante GET que
   no quedan obligaciones exigibles pendientes ni operaciones inciertas. No atender,
   anular o reclasificar obligaciones automáticamente para conseguir MET.
3. Abrir una sesión auténtica de Dirección; verificar /api/auth/me y, con las mismas
   credenciales del actor, identidad, grupos, lectura del nodo y contenido PDF no vacío.
   No copiar cookies o tokens al informe. La cuenta técnica no sustituye al actor.
4. Consultar GET /api/documents/closure?documentId=... en esa sesión y conservar en
   privado ámbito, revisión y resultado. La carpeta primaria no reemplaza la prueba
   de cm:contains institucional, incluidas asociaciones secundarias.
5. Mantener escrituras deshabilitadas si falta el mecanismo atómico anterior o si no
   puede verificarse la sesión, la integridad o el documento. La aceptación de riesgo
   de una ventana coordinada no demuestra soporte de If-Match ni resuelve un PUT tardío.
6. Solo después de resolver los bloqueos y obtener autorización específica: conservar
   clave estable, constancia, huella/revisión inicial y ejecutar un único flujo de cierre
   (PREPARED, COMMITTED y GET posteriores), sin alterar PDF, ACL o gd:estado.
7. Ante timeout, detener los nuevos intentos del UUID; comprobar recibos y clasificar
   PENDING/APPLIED/UNCERTAIN/CONFLICT. Un GET sin registro nunca prueba NOT_EXECUTED.
   No usar otra clave ni reiniciar para borrar la incertidumbre. Conservar evidencia
   privada y coordinar con los operadores antes de reactivar.

Conclusión operativa: la prueba real sigue bloqueada hasta demostrar la precondición
o un mecanismo equivalente del repositorio, y completar sesión y elegibilidad del PDF.

### Evidencia de DEV y contrato institucional de recuperación

La consulta GET de descubrimiento identificó Alfresco Content Services 26.2.0.0, esquema 21100. El GET del nodo devolvió HTTP 200 sin ETag ni Last-Modified. Un GET del mismo recurso con If-Match deliberadamente distinto devolvió 200. El GET de /content sí devolvió un ETag fuerte y Last-Modified. Las comprobaciones fueron de lectura y dejan sin acreditar una precondición para el PUT de propiedades. La documentación pública del SDK de Alfresco describe updateNode como una actualización sin bloqueo optimista. Véase [el contrato de updateNode](https://github.com/Alfresco/alfresco-js-api/blob/develop/src/api/content-rest-api/api/nodes.api.ts).

La alternativa institucional propuesta es un servicio transaccional del repositorio. Alfresco conserva el sobre y el recibo. El servicio valida al actor, el acceso, la competencia y las obligaciones. La actualización del sobre y el recibo deben comprometerse en la misma transacción bajo una exclusión que cubra a todos sus escritores.

1. Registrar la intención en Alfresco con identidad determinista por documento, dependencia y clave. Vincular actor, revisión esperada, huella de origen, huella del payload y fecha. Una restricción de unicidad transaccional debe impedir dos intenciones activas para el mismo UUID, porque las dependencias comparten sobre. Un reenvío de la misma identidad devuelve el registro existente si el payload coincide.
2. Aplicar la decisión y confirmar el recibo en una transacción protegida. Verificar la revisión y huella dentro de esa transacción, volver a comprobar competencia y MET, conservar el historial, y cambiar exclusivamente las secciones de cierre. Un conflicto de revisión rechaza la escritura. El recibo queda ligado a la misma clave.
3. Después de un timeout consultar por identidad. Con COMMITTED, entregar el recibo. Con PREPARED, revalidar y continuar exclusivamente con esa intención mediante el servicio transaccional. Sin recibo observado, mantener el estado indeterminado. Solo puede volver a presentarse la misma intención si el servicio garantiza deduplicación y protección contra solicitudes tardías. Una clave nueva exige que la anterior quede confirmada o invalidada de forma persistente por el repositorio.
4. Obligar a todos los escritores del sobre a participar en ese protocolo o impedir que modifiquen la propiedad por vías alternativas. Una cola de Node, un lease local, una pausa coordinada y una anotación en el navegador no proporcionan esa garantía.

Para ampliar el cierre a un perfil institucional se exige demostrar en la distribución
y configuración objetivo que una revisión obsoleta pierde sin modificar el nodo, que
dos escritores y una petición tardía no pueden sobrescribir decisiones, que los recibos
sobreviven a la pérdida del proceso y del navegador, y que los clientes alternativos
quedan cubiertos. La aceptación DEV scoped tiene un alcance menor y no elimina este
requisito de expansión institucional ni declara fencing global.

### Rotación de secretos tras exposición en el IDE

Rotar SESSION_SECRET y las contraseñas ALFRESCO_DISTRIBUTION_SERVICE_PASSWORD y ALFRESCO_HIERARCHY_SERVICE_PASSWORD. Coordinar la ventana con los responsables de Alfresco, del gestor de secretos y del backend operativo. Inventariar consumidores de ambas cuentas y preparar valores nuevos e independientes. Si el repositorio no admite convivencia temporal de credenciales, pausar los consumidores antes de revocar los valores anteriores. Actualizar la configuración privada por el canal institucional. Validar por GET la identidad de las cuentas, sus permisos mínimos y la configuración. En la ventana autorizada, recargar los consumidores y comprobar inicio de sesión y lecturas. El cambio del secreto de sesión puede invalidar sesiones existentes. Revocar valores anteriores, verificar que ya no se aceptan y revisar los registros de acceso. Si hay un fallo, coordinar un secreto nuevo de reemplazo. El valor expuesto queda revocado.

### Cierre lógico y ubicación del original

La decisión ordinaria cierra una intervención por dependencia. El proceso confirmado y su recibo en gd:asignaciones determinan la pestaña Cerradas de Dirección. La decisión conserva el PDF, la ubicación, las ACL, las asociaciones, gd:estado y el estado individual de cada encargo. Los lectores siguen sujetos a la ACL y a la cobertura de las bandejas autorizadas. La pestaña no constituye un archivo físico ni un inventario global.

Por GET se comprobó que el PDF de ensayo tiene padre primario en Emitidos DTI y un cm:contains secundario en Por atender DSA. La ACL tiene herencia activa. No hay destino Cerrados DSA configurado en el contrato de bandejas. Un movimiento cambiaría la ubicación primaria de un PDF compartido y podría cambiar permisos efectivos. Las asociaciones secundarias deben inspeccionarse por separado. Un traslado no garantiza la salida de Por atender. Un eventual archivo físico requiere una política institucional para el original, autoridad sobre ambas ubicaciones y verificación independiente de ACL y asociaciones. Queda fuera del cierre ordinario por dependencia.

El GET protegido expone closureOperationState. COMMITTED significa recibo de la intervención acreditado. PREPARED señala conciliación pendiente, incluso cuando la operación pertenece a otro actor. Solo se devuelven los datos del intento al actor autorizado de esa operación. UNCERTAIN identifica un resultado incierto conocido por el proceso. NO_RECORD_OBSERVED describe la lectura actual y no permite reintentar una solicitud ambigua. Las operaciones ordinarias de la dependencia cerrada se bloquean. Los encargos y las intervenciones de otras dependencias conservan sus estados.

Ante una interrupción se consulta el sobre por GET y se cotejan operación, dependencia, revisión y recibo. Si hubiera un proceso de archivo físico futuro, la verificación debe comprobar por separado padre primario, asociaciones y permisos. Una decisión confirmada con ubicación anterior sería un archivo pendiente. Un movimiento sin recibo acreditado sería una inconsistencia. Se detendría la secuencia en ambos casos hasta conciliar, sin repetir automáticamente la solicitud.

El cierre lógico evita la segunda mutación sobre el nodo. Sigue requiriendo resolver el primer PUT ambiguo y acreditar exclusividad o una precondición atómica para el sobre compartido. El bloqueo en el backend no impide escrituras de clientes externos.

### Seguimiento de la prueba HTTP de despacho

- Prueba: `HTTP hierarchical dispatch preserves one PDF, parent obligations,
  traceability and document authorization`, en `src/dispatch.integration.test.js`.
- Se observó intermitentemente HTTP 502 en lugar de 201 durante la suite completa,
  en el caso simulado de pertenencia institucional secundaria con `/parents` denegado.
- El diagnóstico disponible identifica la aserción afectada. Se añadió el campo
  `error` del backend al mensaje de aserción, sin credenciales; no hay todavía una
  captura del código de error que permita explicar el fallo observado.
- La ejecución aislada posterior pasó y la última suite completa aprobó 282/282.
  Lint, build y regresión Edge también pasaron. Estos resultados no descartan la
  intermitencia ni acreditan comportamiento real de Alfresco.
- Causa no determinada. Pendiente capturar el diagnóstico si vuelve a reproducirse,
  sin añadir reintentos ni cambios funcionales para ocultarlo.

En la integración de jerarquía se añadió diagnóstico seguro del almacenamiento
local de la prueba: código de error, fase (`read`, `write-temporary`, `rename`) y
código de sistema, sin rutas, credenciales ni contenido documental. Un fallo al
registrar el resultado parcial devuelve 502 explícito y no oculta el error inicial.
Una prueba de fallo simulado de `rename` comprueba que el registro anterior conserva
su identidad y no se reintenta la escritura automáticamente. Esto no demuestra que
ese fallo sea la causa del 502 histórico. Las ejecuciones de integración posteriores
no lo reprodujeron. La persistencia institucional continúa en Alfresco; no se añadió
un almacén documental ni un contador local.

### Implementación previa de registros independientes en fixtures

El prototipo previo usaba el registro independiente para decidir y conciliar. El sobre del original solo se lee. El GET sigue reconociendo recibos históricos. DOCUMENT_CLOSURE_INDEPENDENT_FOLDER_ID designa una carpeta cm:folder dedicada. La barrera real se conserva aun con la configuración presente. Los permisos de la cuenta escritora y la protección de los registros deben validarse antes de habilitar la operación.

El registro crea como máximo una preparación y un resultado terminal por UUID y dependencia. Ambos son archivos JSON cm:content con nombres derivados de SHA-256. El resultado COMMITTED o ABORTED ocupa el mismo nombre de destino, incluye la huella de la preparación y se lee por ruta exacta. El adaptador no emite PUT, DELETE, movimientos ni asociaciones. Un resultado ABORTED es terminal. Un nuevo ciclo o reapertura requiere otro contrato. El estado conocido de una solicitud sin respuesta se conserva en memoria hasta observar el registro. Si se reinicia antes de que exista PREPARED, su ausencia no permite conciliar ni prueba que una petición tardía no llegue. Una preparación tardía por sí sola no puede cerrar. Si se perdió la memoria, el nombre compartido debe resolver la carrera entre preparaciones. El servidor vuelve a evaluar antes de confirmar.

Las rutas ordinarias de despacho, atención, vinculación, distribución y los adaptadores internos consultan los cierres del sobre y el registro independiente bajo la cola por documento que controla la aplicación. Una preparación en cualquiera de las dependencias bloquea cambios del mismo documento. Un cierre confirmado afecta a su dependencia. La cola es local al proceso. Un consumidor externo puede cambiar el sobre o evidencias relacionadas sin pasar por la barrera. Tampoco se garantiza detectar el borrado de ambos archivos del registro. La política de ACL debe impedir alteración, borrado, renombrado y movimiento fuera del protocolo.

Prueba de aceptación de unicidad pendiente y sujeta a autorización:

1. Usar una carpeta de ensayo autorizada y una cuenta limitada. Generar una referencia sintética aislada de documentos reales y nombres deterministas reservados para la prueba. Acreditar carpeta, identidad, aislamiento y permisos con GET.
2. Enviar dos POST concurrentes a children de esa carpeta con autoRename=false y el mismo nombre de preparación. Comparar primero payloads idénticos y luego, con otra referencia sintética, claves y payloads diferentes. Esperar una sola creación y un conflicto. Leer por relativePath y enumerar todas las páginas para confirmar un único cm:contains primario, sin archivos renombrados. Cada escenario puede dejar un archivo de preparación.
3. Repetir con pérdida de respuesta y reinicio del cliente, usando GET para verificar UUID, padre y contenido. Probar dos resultados terminales competidores con el mismo nombre. Debe conservarse uno solo. La prueba puede crear un archivo de resultado por referencia y deja evidencias en la carpeta.
4. Verificar con los roles previstos que edición, borrado y renombrado están prohibidos. Toda comprobación mutante de permisos requiere autorización específica sobre los archivos de ensayo. No autorizar la operación institucional hasta comprobar que todos los escritores relevantes respetan la barrera o quedan excluidos técnicamente.

### Plan ejecutable de aceptación del registro independiente en DEV

Estado previo. La cuenta definida por ALFRESCO_DISTRIBUTION_SERVICE_USERNAME respondió a GET /people/-me- como su identidad exacta, habilitada y sin privilegios de administrador. DOCUMENT_CLOSURE_INDEPENDENT_FOLDER_ID está sin configurar. La búsqueda exacta de GD_CIERRES_ENSAYO bajo -root- y -shared- devolvió 404 con esa identidad. Solo quedan descartadas esas dos ubicaciones visibles. Se propone una carpeta dedicada llamada GD_CIERRES_ENSAYO fuera de las bandejas, del contenedor de jerarquía y de su auditoría. Su responsable debe designarla o aprovisionarla en una acción separada y entregar su UUID por canal privado.

Precondiciones. Verificar por GET el ambiente DEV, la cuenta técnica, el tipo cm:folder, el padre y el ámbito con include=path,allowableOperations,permissions. Enumerar hijos con paginación y comprobar que los ocho nombres previstos estén libres por ruta exacta. Su propietario debe confirmar el aislamiento, qué identidades pueden crear y leer, quién puede limpiar y la política de retención. Consultar también con una identidad institucional sin escritura, idealmente con lectura sobre los archivos de ensayo para distinguir lectura de modificación. Los permisos anunciados por GET son evidencia previa. La negativa efectiva de modificación se prueba después sobre archivos sintéticos con autorización específica. Si falta la carpeta, el alcance de permisos o el responsable de limpieza, detener el ensayo.

La prueba del registro independiente usa un cliente aislado y autorizado que contacta
únicamente con la API REST de la carpeta dedicada. Esa ruta heredada conserva
`CLOSURE_REAL_READINESS_BLOCKED`; no confundirla con el cierre ordinario por asociaciones
secundarias descrito arriba. No se instala un puente entre el transporte real y el
adaptador de fixtures. Usar una sola ejecución identificada por un UUID aleatorio y
cuatro referencias sintéticas A, B, C y D derivadas de esa ejecución, sin UUID de nodos
documentales reales. Mantener un manifiesto privado con la carpeta, nombres, UUID
creados, hashes de los JSON y resultado esperado. No guardar credenciales en el manifiesto.

Operaciones del ensayo, bajo /alfresco/api/-default-/public/alfresco/versions/1:

- Crear únicamente por POST /nodes/{carpeta}/children?autoRename=false. Enviar multipart con filedata JSON, name, nodeType=cm:content y autoRename=false en el cuerpo. Los nombres son gd-closure-{sha256(canonicalJson([referencia, dependencia]))}-prepared.json y el mismo prefijo con -outcome.json. Usar DSA en minúsculas como dependencia sintética. Aplicar el esquema y la función de huella del adaptador para los JSON. La identidad, motivo y evidencia incluidos son sintéticos.
- Verificar por GET /nodes/{carpeta}?relativePath={nombre}, GET /nodes/{uuid}/content y GET /nodes/{carpeta}/children con paginación completa. Comparar padre primario, tipo, nombre, UUID, contenido y huella. Contar los resultados y comprobar que no aparezca un sufijo de renombrado. Registrar estado HTTP y hora, sin tokens.
- A, dos creaciones simultáneas del mismo PREPARED con payload y clave idénticos. Aceptar un HTTP 201 y un conflicto HTTP 409, una sola entrada y coincidencia exacta del contenido. La repetición idempotente se resuelve por GET. Crear luego un único COMMITTED enlazado a ese PREPARED.
- B, lanzar dos creaciones del mismo PREPARED con claves y payloads distintos. Acreditar un solo ganador mediante GET. La clave perdedora queda en conflicto. A continuación enfrentar un COMMITTED y un ABORTED sintéticos por el mismo nombre outcome. Acreditar un solo resultado terminal y verificar que corresponde a la preparación ganadora.
- C, reproducir el timeout anterior a la respuesta con un intermediario de ensayo que difiere y reenvía exactamente una solicitud. Consultar antes de liberar la petición. Un 404 se registra como incierto. Reiniciar solo el cliente aislado y repetir la consulta sin crear. Liberar una vez la solicitud original, verificar el PREPARED por GET y crear un COMMITTED. Para este resultado, perder deliberadamente el acuse después del envío y verificar el recibo por GET tras reiniciar el cliente. Mantener la misma clave, sin reenvío automático.
- D, crear PREPARED y ABORTED de prueba, enlazados entre sí, para verificar su lectura y preparar controles de ACL. Con una identidad de lectura sin escritura, y solo con autorización específica para estos intentos, probar PUT /nodes/{uuid} con un renombrado, PUT /nodes/{uuid}/content con contenido sintético distinto y DELETE /nodes/{uuid} sobre los archivos D. Esperar HTTP 403. Comprobar con la cuenta lectora de control que ambos archivos y su huella siguen intactos y que el nombre alternativo no existe. Un 404 para una identidad sin lectura acredita ocultación, no demuestra el rechazo de escritura de una identidad que sí puede leer. Un 2xx, un iniciador inesperado o una modificación obliga a detenerse.
- Probar en el backend aislado con fixtures el bloqueo de despacho, atención y demás escritores bajo PREPARED. Cambiar la revisión o retirar MET después de preparar y antes de decidir. Esperar rechazo o ABORTED acreditado, ningún COMMITTED y ninguna mutación documental. Reiniciar el backend aislado conservando el repositorio simulado y comprobar recuperación de la misma clave. Las pruebas REST reales validan el almacenamiento, los conflictos y la protección de archivos. El recorrido integrado del backend contra DEV requiere autorización futura y una barrera de escritores acreditada.

Se esperan hasta ocho archivos sintéticos, dos por referencia. Un resultado B terminal puede ser COMMITTED o ABORTED según la carrera y en ningún caso se esperan ambos. Registrar cada ganador, sus huellas y cualquier resultado incierto. Un duplicado, un renombrado automático, un resultado incompatible con su preparación, una escritura inesperada, pérdida de cobertura, permiso insuficiente o una solicitud cuyo alcance ya no pueda acotarse obliga a parar.

Conciliación y limpieza. Ante 409, timeout o respuesta perdida, conservar la clave y los bytes enviados. Hacer GET por nombre exacto, comprobar UUID, huella y padre, y verificar que no quedan peticiones en vuelo. Sin recibo acreditado, conservar incertidumbre y cerrar la ventana sin cambiar de clave ni limpiar. Después de conciliar y conservar el manifiesto, un custodio autorizado puede borrar exclusivamente los UUID del manifiesto tras revalidar cada pareja por GET, primero el resultado y luego su preparación. La limpieza necesita autorización explícita, respeta retención y papeleras, y se verifica con GET y listado. Nunca se borra por prefijo, se purga la papelera ni se elimina la carpeta como parte de esta prueba. Si la política prohíbe borrar, conservar las evidencias sintéticas identificadas.

Ciclo de vida. PREPARED vigente corresponde a una preparación válida sin resultado verificado. COMMITTED y ABORTED ocupan un solo nombre terminal. Una respuesta incierta exige conciliación y ninguna ausencia acredita un aborto. La versión actual tiene un único ciclo por UUID y dependencia. Un aborto se conserva y no libera el nombre para crear otra intención. La reapertura futura requerirá una decisión autorizada y un identificador de ciclo posterior, encadenado al recibo previo, con protección contra solicitudes tardías. Ningún resultado del ensayo da exclusividad sobre escritores externos.

### Cierre por asociaciones secundarias

El cierre nuevo de la API usa la carpeta porAtender y la carpeta cerrados de la misma dependencia en ALFRESCO_OFFICE_INBOX_NODE_IDS_JSON. No crea carpetas ni registros JSON independientes. Conserva la lectura de los cierres históricos. El diario PREPARED/COMMITTED se registra en las secciones de cierre del sobre, sin modificar dispatches, history ni asignaciones. La preparación conserva las carpetas exactas, la huella del nodo y las asociaciones ajenas al cierre. La conciliación exige la misma clave y comprueba el estado por GET antes de completar pasos pendientes.

Solo se admite recepción secundaria cm:contains. Se crea la asociación secundaria en Cerrados, se comprueba que Dirección puede verla y se retira exclusivamente la asociación secundaria de Por atender con assocType=cm:contains. El nodo y su padre primario permanecen intactos. La confirmación se verifica mediante GET. gd:estado es global. Solo se escribe ATENDIDO, en el mismo PUT que confirma el recibo, cuando la dependencia de origen, el padre y las demás asociaciones y obligaciones acreditan exclusividad. En un documento compartido se conserva el valor anterior y se muestra la intervención cerrada por el recibo y la carpeta cerrados de la dependencia.

Las pruebas automatizadas usan fixtures; no acreditan un cierre real. El perfil actual
está preparado para aceptación DEV limitada, pero aún no se ha ejecutado un cierre
contra Alfresco. Antes de la primera prueba, iniciar una sesión de Dirección autorizada,
confirmar ACL efectivas, validar el valor de `gd:estado` y las asociaciones con GET, y
usar solo un documento nuevo del árbol de aceptación. Mantener intactos el padre
primario, PDF, versiones, ACL y asociaciones ajenas. El lease serializa esta instancia,
pero no excluye otros escritores DEV.

### Deuda de arquitectura para la expansión institucional

Actualmente cada dependencia configura explícitamente los UUID de sus bandejas en ALFRESCO_OFFICE_INBOX_NODE_IDS_JSON. Antes de ampliar el sistema a nuevas direcciones, sustituir la incorporación manual por un resolutor que parta de una raíz institucional autorizada y determine la dependencia con la identidad institucional y la jerarquía vigente de Alfresco. Debe localizar Recibidos, Por atender, Emitidos y Cerrados, comprobar para cada carpeta su ruta, tipo, pertenencia institucional y permisos efectivos de lectura y uso. Debe rechazar de forma segura rutas inexistentes, coincidencias duplicadas, resultados ambiguos y accesos insuficientes.

Durante la migración, conservar la compatibilidad con el mapeo explícito y verificar que ambos mecanismos produzcan destinos coherentes. La incorporación ordinaria de una nueva dirección debe poder completarse desde la estructura autorizada sin editar .env.local. Esta mejora queda pendiente de diseño e implementación.
