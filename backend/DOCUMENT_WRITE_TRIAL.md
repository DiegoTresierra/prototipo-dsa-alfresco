# Ensayo acotado de despacho y atención en Alfresco DEV

El perfil es optativo y está apagado por defecto. Las verificaciones de este documento preparan una autorización posterior. La aplicación todavía comparte Alfresco DEV con el backend operativo.

## Configuración privada del proceso aislado

| Variable | Valor |
| --- | --- |
| `DOCUMENT_WRITE_TRIAL_SCOPE_JSON` | Objeto con `documentId`, `unitId`, `directorId`, `headId`, `specialistId` y `expiresAt`. Los UUID se configuran en minúsculas. Los tres usuarios se identifican por su ID exacto de Alfresco. La fecha se expresa en UTC ISO 8601 con milisegundos. La dependencia está limitada a DSA. |
| `DISPATCH_ALFRESCO_WRITES_ENABLED` | `true` permite las dos derivaciones autorizadas. Valor predeterminado `false`. |
| `ATTENTION_ALFRESCO_WRITES_ENABLED` | `true` permite atención directa del Especialista seleccionado. Valor predeterminado `false`. Requiere el perfil de ensayo. |
| `DISPATCH_PERSISTENCE` y `DISPATCH_PILOT_ENVIRONMENT` | `alfresco` y `dev`. |
| `DISPATCH_PILOT_ACK` | `single-instance-exclusive-writer-dev-institutional-documents`. |
| `DISPATCH_PILOT_ALFRESCO_TARGET` | URL HTTPS exacta del Alfresco DEV configurado. |
| `DISPATCH_PILOT_LEASE_PATH` | Ruta absoluta del mismo bloqueo que usa el escritor operativo. Usar una segunda ruta para evitar un conflicto anularía esta verificación. |
| `DOCUMENT_WRITE_TRIAL_NO_EXTERNAL_WRITERS_CONFIRMED` | `true` solo tras confirmar la pausa con los operadores de otros clientes y tareas de Alfresco. Es una constancia operativa y no un bloqueo distribuido. |

El perfil rechaza las demás mutaciones en la API y en el transporte de salida. La autenticación por ticket y la búsqueda REST pueden usar POST para sesión o consulta. Esas llamadas no modifican documentos. La aplicación obtiene las capacidades de despacho y atención por separado. Cada escritura exige además revalidación, CSRF, roles y grupos vigentes, ACL, competencia institucional y el mismo bloqueo por UUID.

El directorio de despacho usa una lectura íntegra y estable de las relaciones de Alfresco. Puede excluir una unidad con una membresía incompatible y avisar cuántas quedaron fuera. El POST vuelve a verificar los destinos. Una asignación duplicada que afecte a un actor de la dependencia, una lectura incompleta o una auditoría pendiente bloquean el despacho.

## Línea base y secuencia

1. Seleccionar un PDF de ensayo no vacío y recibido en Por atender DSA. Obtener por GET su UUID, versión, huella, ACL, asociaciones y sobre vacío en revisión 0. Revisar la unidad y las membresías reales de los tres actores. Conservar una línea base privada y una clave idempotente para cada operación.
2. Confirmar exclusión del backend operativo y de los demás escritores sobre el nodo. Si el mismo bloqueo sigue ocupado, detener la habilitación. Iniciar únicamente el backend aislado autorizado con una caducidad explícita. Confirmar capacidades por GET antes de cada POST.
3. Habilitar despacho y conservar atención apagada. Dirección envía el único encargo a la Jefatura configurada. Verificar revisión 1 y el evento por GET. Jefatura deriva con el ID de ese encargo de origen. Verificar revisión 2, dos asignaciones activas y dos eventos. Conservar el PDF original, las asociaciones y la ACL.
4. Tras verificar ambas escrituras por GET, reiniciar únicamente la instancia aislada con despacho en `false` y atención en `true`. Si existe una escritura incierta, mantener la ventana cerrada hasta conciliar. El Especialista registra atención directa de su propia asignación. Verificar revisión 3, evento de atención, actor, fecha, snapshots y conservación del encargo de Jefatura. Comparar las proyecciones de responsables, huella, ACL y asociaciones con la línea base.
5. Conservar la evidencia GET y apagar las banderas en el entorno de lanzamiento aislado. Para deshabilitar de inmediato, detener la instancia aislada de forma ordenada. Si se vuelve a iniciar para lectura, arrancar con ambas banderas en `false`. La caducidad bloquea además nuevos PUT del ensayo y no cancela una solicitud que ya llegó a Alfresco.

Ante un conflicto, un timeout o un resultado ambiguo, detener la secuencia. Consultar por GET la clave idempotente y el sobre o evento esperado. El proceso rechaza nuevas escrituras tras perder la confirmación de un PUT. Una consulta que solo muestre ausencia del evento no acredita por sí sola que el PUT no vaya a aplicarse. Este bloqueo de incertidumbre vive en memoria. Después de una pérdida de proceso, mantener la ventana cerrada hasta conciliar. La comprobación de revisión por GET es anterior al PUT y deja una carrera frente a clientes externos.
