# Oficinas institucionales en operación continua

## Configuración inicial

El catálogo dinámico se activa con DOCUMENT_WRITE_PROFILE=continuous-emission y ALFRESCO_DOCUMENT_ROOT_NODE_ID. La raíz debe ser el contenedor autorizado que contiene las carpetas principales de las oficinas. Mantener los UUID y los alcances originales de DTI y DSA. La vinculación de esas oficinas desde Administración general → Ajustes utiliza los recursos existentes.

- Configurar ALFRESCO_OFFICES_PARENT_ID para Oficinas_Institucionales y ALFRESCO_ADMIN_AUDIT_PARENT_ID para Auditoria_Administrativa. Comprobar el modelo GDO, el usuario y grupo administrativo aprobados, la URL esperada, el reconocimiento, la ruta absoluta del lease dentro de ADMIN_GENERAL_SHARED_LOCK_ROOT y el control de escritores externos. El acceso administrativo exige la identidad aprobada y membresía efectiva en el grupo administrativo.
- Para habilitar jerarquía institucional usar ALFRESCO_HIERARCHY_PILOT_ENABLED=true y ALFRESCO_HIERARCHY_PILOT_DEPENDENCY=REGISTERED. Conservar el ámbito DSA para el piloto anterior. Verificar los tres contenedores de jerarquía y sus valores esperados, el destino, el reconocimiento, las capacidades de creación y edición y la exclusividad. El lease conserva su nombre histórico para excluir instancias anteriores.
- Mantener las cuentas técnicas separadas, los grupos globales GROUP_GD_DIRECCION, GROUP_GD_JEFE_UNIDAD y GROUP_GD_ESPECIALISTA, las banderas y los controles de emisión directa, despacho, atención, propuestas, vinculación, cierre y escritura de plazos. Validar el destino y el lease de plazos. Solo el responsable del entorno puede acreditar la exclusión de escritores externos. Operar en un único proceso escritor.
- La cuenta administrativa autorizada debe poder gestionar grupos, crear carpetas, configurar ACL, actualizar la ficha y anexar auditoría. Distribución debe leer el registro, las personas, los grupos mediante la API clásica y las carpetas autorizadas. Verificar el alcance con cuentas reales antes de permitir altas.

## Habilitación institucional y actualización

- Usar DISPATCH_PILOT_ENVIRONMENT=institutional y DOCUMENT_CLOSURE_ENVIRONMENT=institutional con DOCUMENT_WRITE_PROFILE=continuous-emission. El origen HTTPS de ALFRESCO_TARGET debe coincidir con DOCUMENT_INSTITUTIONAL_ALFRESCO_TARGET y los destinos esperados de emisión, cierre, administración, jerarquía y plazos. Nunca declarar el mismo origen como DEV o preproducción.
- Conservar OFFICIAL_EMISSION_CONTINUOUS_SCOPE_JSON y las series históricas aprobadas. Configurar los seis reconocimientos de .env.example y DOCUMENT_INSTITUTIONAL_WRITES_ENABLED. Activar las banderas de cada operación autorizada, incluidas emisión directa, borradores, reintentos y plazos de instancia única. Las altas institucionales usan el identificador local sin prefijo y conservan el reconocimiento de cuentas anteriores.
- Solo después de aislar servidores, tareas y clientes externos confirmar DOCUMENT_EXTERNAL_WRITERS_FENCED y los tres indicadores NO_EXTERNAL_WRITERS_CONFIRMED. Usar rutas de bloqueo persistentes distintas en el mismo host y una raíz administrativa absoluta compartida entre instalaciones. Verificar acceso del usuario del proceso. La aplicación no coordina servidores independientes.
- Respaldar la configuración privada. Detener ordenadamente la instancia anterior en una ventana aprobada, revisar intenciones y diarios y conservar el directorio de datos. Instalar dependencias con npm ci en backend y frontend, generar el frontend con npm run build y servir dist. Arrancar un único backend con npm run start:institutional. Revisar los cinco bloqueos, GET /api/auth/status y GET /api/admin/general/capabilities con sesión administrativa. Verificar también capacidades de Dirección por oficina. El estado HTTP de autenticación por sí solo no acredita escrituras.
- Verificar en la sesión administrativa permisos para crear en el registro, la raíz y la auditoría, gestionar grupos y actualizar permisos. Para oficinas inactivas ya registradas usar sus fichas originales y responsables reales autorizados. No descartar reservas de numeración por el solo hecho de encontrar un número coincidente.

## Operación y recuperación

1. En Oficinas seleccionar Crear oficina, indicar el nombre, la sigla alfanumérica de hasta 16 caracteres iniciada con letra y el director. El alta crea GROUP_GD_<SIGLA>, verifica las membresías y registra la ficha inactiva.
2. Bajo la raíz, la carpeta de la sigla recibe permisos locales de Collaborator para su grupo y Coordinator para la cuenta de distribución. Se corta la herencia en esa carpeta y se verifica la herencia de sus descendientes. Borradores se comparte con propuestas. El resto de la estructura es Emitidos, Recibidos/Por atender, Recibidos/Por conocimiento y Cerrados.
3. La API devuelve los UUID. El servidor comprueba el padre primario, nombre, tipo, referencia a la ficha en cm:description, permisos y ACL. Registra los recursos en la auditoría y activa gdo:oficinaActiva. Al atender cada solicitud reconstruye el ámbito con el registro y las rutas relativas verificadas. Los tipos de formalización siguen la intersección de los tipos autorizados en las oficinas base.
4. Ante un resultado incierto, repetir con el mismo identificador y datos. Para una ficha anterior inactiva, designar director desde el detalle y usar Completar aprovisionamiento. Un nombre ocupado con otra referencia, ACL inesperadas o grupo sin evidencia de propiedad obligan a revisar el caso. Conservar diarios y leases.
5. En Integrantes incorporar usuarios o asignar función. Dirección crea unidades y designa a sus responsables en Ajustes. Si se omite el código al crear una unidad en modo REGISTERED, se deriva uno estable de la operación. Para una unidad nueva, la asignación GDO activa determina el UUID y la serie. Las excepciones históricas deben coincidir con la asignación vigente.
6. El cambio de responsable verifica jerarquía, inventario paginado y relaciones dos veces, con cobertura de asociaciones secundarias. Las operaciones pendientes, las cancelaciones sin evidencia suficiente y las lecturas parciales impiden autorizar el cambio. Revisar la cobertura efectiva de las ACL en el entorno de destino antes de habilitar cambios de responsables.

## Validación por bloques

| Bloque | Componentes | Evidencia local | Pendiente en un entorno autorizado |
| --- | --- | --- | --- |
| Identidad y catálogo | officeScope, officeCatalog, officeResources, adminGeneralAuthority, roleResolver | Lecturas GET y pruebas de membresía ambigua, oficina inactiva y ACL incorrecta | Sesiones Basic y SSO de los tres perfiles |
| Administración | adminGeneralService, index, AdminGeneralPage, AdminOfficeManagement | Alta, pérdida de respuesta, recuperación, relectura con configuración nueva y funciones en fixtures | Alta de prueba con una sigla libre, auditoría, ACL y reinicio real |
| Jerarquía y series | hierarchyPilot, hierarchyResponsibilities, documentIssuer, alfrescoNumbering | Lease, inventario incompleto, responsabilidades, emisor de unidad y plazos aislados | Cambios de jefatura y reasignaciones con carga real |
| Circuito | officialEmissionService, alfrescoDispatchRepository, institutionalReceipt, cierre, ResponseProposals | institutionalReceipt.integration.test.js cubre DTI y DSA, TST con semilla 42, respuesta, vínculo, UUID, atención y cierre | Prueba manual completa en entorno de pruebas con usuarios habilitados para pruebas |

Ejecutar desde backend con node --test src/*.test.js. Desde frontend usar node --test "src/**/*.test.js", npm run lint y npm run build. Comprobar git diff --check desde la raíz.

Para una prueba manual usar exclusivamente un repositorio de pruebas autorizado. Confirmar que la sigla está libre y validar primero el rechazo de una ficha incompleta. Tras el alta verificar las ACL con una cuenta ajena, probar los tres menús, crear una unidad, asignar jefatura y especialista, enviar a una oficina de prueba existente, derivar, atender, responder y cerrar. Verificar el mismo UUID en la recepción y el vínculo de la respuesta. Reiniciar en una ventana autorizada y comprobar los mismos UUID, series y asignaciones.

## Reversión

Suspender escrituras y esperar a que terminen las operaciones. Conciliar cualquier resultado incierto antes de sustituir el proceso. Restaurar la versión base y únicamente los ajustes globales anteriores, preservando cambios locales posteriores. Conservar en Alfresco grupos, carpetas, referencias, registros, auditorías y correlativos. Si ya hay actividad de oficinas nuevas, mantener la versión anterior en lectura hasta verificar que interpreta todos los documentos afectados. Evitar dos instancias simultáneas durante la transición.
