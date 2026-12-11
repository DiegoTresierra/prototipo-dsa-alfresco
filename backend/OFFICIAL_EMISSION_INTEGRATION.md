# Emisión oficial y numeración

## Estado actual de Alfresco DEV

El modelo de identificación `gd_uac` está activo y los campos de emisión requeridos pasaron el GET-only model check. `gd:tipoDocumental` es texto singular sin restricción LIST. El catálogo confirmado está en `alfresco-model/gd-document-types.json`; el despliegue CMM está preparado mediante `scripts/prepare-document-type-catalog.mjs`. Su modo predeterminado es GET-only; `--apply` requiere una credencial autorizada de administración CMM, configurada localmente, y modifica solo la restricción LIST del aspecto existente.

La consulta actual de grupos no encuentra grupos unitarios anidados. `GROUP_GD_DTI` y `GROUP_GD_DIRECCION` no tienen miembros; DSA tiene tres miembros, con dos Jefaturas y un Especialista verificados por intersección de grupos. El alcance local permite `DTI-*` y `DSA-*`, generados únicamente por la resolución backend de grupos y membresías; `OFFICIAL_EMISSION_WRITES_ENABLED` permanece `false`. Las carpetas Emitidos DTI y DSA están vacías. Los 12 UUID del inventario DTI anterior responden 404 y el responsable confirmó que fueron retirados intencionalmente; no se recrearon. No se ha asignado un código ni se ha probado una emisión real. Véase [configuración DEV](INSTITUTIONAL_CONFIGURATION.md).

## Fuente de verdad y habilitación

El servicio está implementado y probado con mocks. La emisión oficial permanece deshabilitada hasta autorización independiente. Comprobar el modelo o compilar no la habilita.

Los documentos emitidos permanecen en Emitidos institucional, incluidos anulados. La aplicación rechaza moverlos o eliminarlos; no se cambian ACL automáticamente para imponer esa política fuera de la aplicación.

## Numeración

Cada serie usa código emisor, tipo documental y ciclo. Cuando la identidad corresponde a una unidad GDO verificada, la serie se mantiene por dependencia y UUID de unidad, con el tipo y el ciclo. El período académico se conserva como metadato. El ciclo comienza el 2 de enero en America/Lima y termina el 1 de enero siguiente. El máximo numérico se lee por GET paginado desde Emitidos, incluidos los anulados y el histórico pertinente de la unidad. El siguiente correlativo es `MAX(gd:numero) + 1`.

El numerador admite secuencias independientes por código. Dirección usa su dependencia verificada. Jefatura y Especialista formalizan con `DEPENDENCIA-UNIDAD-INICIALES`; la unidad y pertenencia se validan desde grupos Alfresco con el formato `GROUP_GD_<DEPENDENCIA>_U_<CODIGO_UNIDAD>`, descendencia del grupo general y membresías de rol efectivas. Ambos roles requieren iniciales únicas dentro de su unidad. GDO no es obligatorio para construir la serie. RESOLUCION está restringida en backend a Dirección; OFICIO, MEMORANDO, INFORME, CARTA y PROVEIDO permiten los tres roles según la matriz DEV aprobada. No se deducen códigos de nombres ni de asignaciones ambiguas.

La fuente es la enumeración directa y completa de Emitidos mediante GET, con cm:contains, deduplicación y paginación consistente. No se depende del índice eventual, del nombre, de conteos ni de un contador local.

El lease documental permite un escritor local. Las colas por solicitud, serie y UUID protegen la conciliación, la asignación, la escritura y las verificaciones. El diario persistente conserva intentos y confirmaciones. Las cifras se calculan con los metadatos leídos de Alfresco. Una lectura incompleta, los duplicados o la falta de evidencia de una operación pendiente bloquean la asignación de esa serie. Véase [configuración continua](INSTITUTIONAL_CONFIGURATION.md).

## Contrato del documento

El aspecto gd:identificacion conserva gd:numero como texto decimal positivo, además de gd:codigoDocumental, gd:cicloDocumental e identidad idempotente en gd:identidadEmision. El tipo se persiste en gd:tipoDocumental. No se crea gd:correlativoDocumental.

Código, ciclo, número e identidad se registran al crear oficialmente el PDF. El número visible se deriva del contrato institucional; no se reserva al abrir formularios o preparar borradores.

La identidad contiene version, actorId, requestKey y payloadHash. El backend construye metadatos institucionales de origen, destino, remitente, destinatario y fecha; el tipo documental usa gd:clasificacion. Período académico y prioridad todavía no son metadatos documentales persistidos: se conservan las advertencias explícitas.

## API existente

POST /api/documents/official-emissions requiere Dirección, Jefatura o Especialista, sesión, CSRF, revalidación institucional y habilitación explícita. Su multipart admite filedata, requestKey, title, description, documentType, documentPeriod, priority, recipientDependency y receiptCategory. PDF con firma %PDF-, máximo 20 MiB. El código, carpeta, ciclo y número los resuelve exclusivamente el backend.

Sin destinatario, `recipientDependency` y `receiptCategory` deben estar vacíos: se crea solo el original en Emitidos, sin recepción, asociación secundaria ni asignación. La respuesta devuelve `distributed: false` y `receivedEntry: null`. Dirección conserva la distribución existente con destinatario; la distribución de documentos propios de Jefatura/Especialista queda bloqueada hasta definir su circuito. Jefatura y Especialista pueden formalizar emisiones propias directamente: no se exige aprobación de Dirección por defecto. La capacidad interna de emisión por revisión aprobada sigue reservada a Dirección; cuando existe un proceso de revisión se conserva su aprobación y la vinculación a contenido concreto. Un documento ya oficial puede reutilizarse posteriormente como respuesta sin otra emisión ni otro número, respetando esas reglas específicas y la competencia sobre el original.

La resolución vigente obtiene la unidad desde grupos anidados de Alfresco y deriva iniciales del perfil institucional; no usa una lista estática de emisores ni requiere asignaciones duplicadas en GDO. La membresía del usuario se valida en el árbol de grupos y en los grupos de rol. La resolución asigna autoridad de numeración, no concede membresías, aprobación ni permisos.

El rol y la afiliación se comprueban antes de crear el PDF y durante su verificación. Esto detecta cambios observables, pero no es una transacción distribuida con las modificaciones de jerarquía. El perfil DEV usa un lease de proceso local y un alcance exacto de carpetas; no declara fencing global ni control de clientes externos. El riesgo de concurrencia externa permanece.

GET /api/documents/emitted se consulta con identidad institucional revalidada y ACL del actor. Dirección ve originales de su dependencia; Jefatura y Especialista ven sus propios originales. El acceso adicional por unidad sigue bloqueado hasta integrar su competencia verificable. Se recorren todas las páginas y se deduplican UUID; errores documentales individuales producen una advertencia de lista parcial, y errores de paginación rechazan la consulta.

No se aceptan propiedades gd arbitrarias ni un indicador approved como aprobación. Las rutas genéricas no pueden cargar en Emitidos para eludir el servicio.

La identidad técnica debe acreditar explícitamente `capabilities.isAdmin: false` mediante GET; el nombre de cuenta por sí solo no demuestra ausencia de privilegios administrativos. Una respuesta sin esa evidencia bloquea la emisión antes de crear el PDF.

Para una propuesta aprobada, la integración interna obtiene los bytes desde Alfresco, valida aprobación y reutiliza este emisor con una capacidad del servidor. No existe una ruta productiva nueva de emisión por propuestas.

## Permisos y distribución

El emisor debe tener create en su Emitidos. El servicio de distribución debe acreditar los permisos concretos para crear la asociación secundaria. El receptor debe poder leer el nodo y su PDF: cm:contains no concede permisos por sí sola.

No se exige lectura global de la otra Dirección sobre toda la carpeta Emitidos de origen. Se verifica el acceso institucional del nodo compartido. Si falta, se conserva el UUID/identidad y se informa del bloqueo; cualquier intervención de permisos requiere autorización aparte.

No se concede Consumer automáticamente ni se usa administración. La distribución heredada puede recuperar una operación legítima ya iniciada, pero no crear otra emisión oficial ni modificar ACL fuera de política.

## Idempotencia y conciliación

El nombre determinista y la identidad estable permiten encontrar la emisión por GET directo. Reintentar requiere el mismo actor, clave, PDF y parámetros. Un cambio produce conflicto, no otra carga.

Ante timeout después de crear, la secuencia queda incierta. Consultar la identidad antes de reservar otro número. Tras reinicio, recuperar la operación conocida; si no puede probarse el resultado, mantener el bloqueo y conciliar administrativamente.

La conciliación histórica usa un manifiesto v2 aprobado, ligado al destino, raíces, identidad estable y SHA-256 del contenido. Asignaciones, responsables y estados de atención mutables no invalidan por sí solos la clasificación. Un candidato no es una aprobación.

Los manifiestos y sus evidencias se conservan íntegros fuera del repositorio. Se suministran mediante OFFICIAL_EMISSION_RECONCILIATION_FILE y su SHA-256. No hay dependencia de un manifiesto DEV versionado. La exclusión afecta solo al cálculo de correlativos, nunca a despacho, atención o visualización.

La consulta se delimita por carpeta, código y ciclo. Una secuencia vacía no debe bloquearse por históricos de otra, salvo inconsistencia que afecte realmente a su integridad.

## Protección del circuito de revisión

La emisión general nueva bloquea PDFs de propuestas conocidas. Un hash distinto no prueba independencia: si el ámbito contiene procesos de revisión y no hay clasificación fiable, falla de forma segura. Los reintentos oficiales anteriores se recuperan por su identidad antes de esta clasificación.

Esto puede bloquear documentos independientes mientras no exista una política backend para acreditarlos. No se ofrece un flag de React para saltar la revisión. Véase [integración aprobada](APPROVED_RESPONSE_EMISSION.md).

## Preflight y puesta en servicio

### Primera emisión en DEV

1. Confirmar una sesión auténtica de Dirección mediante `/api/auth/me` y los GET
   de [lectura por rol](READ_ACCESS_CHECKS.md). Verificar membresías vigentes, lectura
   y permiso efectivo de creación en su Emitidos; la cuenta técnica no sustituye
   al actor. Una carpeta vacía observada por la cuenta lectora no acredita esos permisos.
2. Preferir un documento nuevo sin destinatario para el primer ensayo. Así se prueba
   una única emisión en su carpeta institucional sin añadir asociaciones ni ACL.
   Una futura prueba distribuida requiere verificar aparte la lectura del destinatario
   sobre el nodo y contenido; la asociación secundaria no concede Consumer.
3. Comprobar los cuatro campos de identificación en el modelo y el inventario directo
   de esa secuencia. Si Emitidos está vacío y completamente acreditado, el máximo es
   cero y el primer número será uno. Un código/ciclo distinto no consume números;
   numeración histórica incompatible dentro del ámbito exige conciliación aprobada.
4. Obtener el código desde el backend. Dirección utiliza su dependencia revalidada.
   Jefatura y Especialista requieren una unidad y asignación activa comprobada en
   Alfresco; no derivar siglas desde nombres. El ciclo se calcula en America/Lima
   con inicio el 2 de enero, no desde un campo de React.
5. Preparar un PDF de ensayo no vacío, con firma `%PDF-`, y registrar su SHA-256 en
   evidencia privada. Mantener una única `requestKey` para el contenido y metadatos
   elegidos. Revisar título, descripción, tipo documental, período y prioridad; no
   enviar código, correlativo, carpeta, aspectos, permisos ni identidad oficial.
6. El perfil `dev-acceptance` limita las mutaciones a los UUID configurados y toma
   un lease de proceso local. Mantener una sola instancia local; esto no acredita ni
   detiene escritores externos. Verificar destino, alcance, lease y conciliación.
   No retirar bloqueos con operaciones inciertas.
7. Solo con el preflight completo y las capacidades activas, usar el endpoint
   existente y CSRF de la sesión. El
   backend crea `gd:numero`, `gd:codigoDocumental`, `gd:cicloDocumental` e
   `gd:identidadEmision`; conserva el bloqueo hasta completar la comprobación GET.
8. Verificar UUID distinto de cualquier propuesta/original previo, ubicación Emitidos,
   identidad idempotente, código, ciclo, correlativo decimal y hash del contenido.
   Sin destinatario deben resultar `distributed: false` y `receivedEntry: null`, sin
   obligaciones ficticias. Período y prioridad conservan sus advertencias de no persistencia.
9. Ante timeout o resultado parcial, conservar PDF, campos, clave, UUID y correlativo
   si se conocen. Conciliar antes de otra solicitud; no sustituir la clave ni reservar
   otro número. Reanudar únicamente la misma operación cuando su estado esté acreditado.
10. Tras una operación confirmada, reiniciar de manera controlada y repetir GET de
    Emitidos, metadatos y contenido. Verificar la identidad desde Alfresco y que la
    aplicación continúa rechazando mover o eliminar el oficial. No borrar locks de
    resultados inciertos para forzar un reinicio; requieren revisión y conciliación.

Esta lista no habilita escrituras ni demuestra que el ensayo real ya se haya realizado.

Con destino privado y credenciales autorizadas, los scripts siguientes son GET-only:

```powershell
node backend/scripts/verify-emission-model.mjs --require-present
node backend/scripts/prepare-emission-reconciliation.mjs
```

El verificador de secuencia requiere `--dependency`, un código de emisor ya confirmado y `--type` obtenido del catálogo LIST; no puede ejecutarse con los datos actuales porque esos prerrequisitos faltan. Su salida es evidencia privada. Un manifiesto aprobado puede pasarse como argumento al verificador; no anonimizar el original operativo.

Antes de habilitar: validar sesiones finales, cobertura completa, modelo real, ACL efectivas y política de conservación. En DEV, el lease serializa una única instancia local, pero no bloquea escritores externos; declarar y aceptar ese riesgo residual en vez de llamarlo fencing global. `OFFICIAL_EMISSION_WRITES_ENABLED`, destino esperado y confirmación explícita son condiciones adicionales, no prueba suficiente de los requisitos anteriores. Mantener deshabilitado mientras falte cualquiera.

En DEV, el emisor exige el perfil scoped validado, `OFFICIAL_EMISSION_EXPECTED_TARGET` idéntico al destino, `OFFICIAL_EMISSION_ACK=owner-authorized-dev-scoped-official-emission`, un código permitido por el alcance y el lease compartido del escritor. La bandera permanece apagada hasta que el catálogo LIST esté publicado, existan grupos de unidad y membresías verificadas, y se haya conciliado el inventario de cada serie. La habilitación de despacho no habilita emisión.

La emisión directa de los tipos autorizados no requiere aprobación previa. El recorrido de revisión/aprobación continúa separado y la formalización revisada sigue requiriendo su vinculación de propuesta y aprobación verificadas; no se ha probado ese recorrido contra usuarios reales en DEV. No se realiza atención ni cierre automático desde la emisión. Véanse [modelo](alfresco-model/EMISSION_CMM.md) y [operación del piloto](ALFRESCO_DISPATCH_PILOT.md).
