# Atención individual y respuestas documentales

## Identidad documental

El emisor original, creador en Alfresco y actor del despacho son conceptos diferentes. El origen institucional procede de metadatos verificados, no de cm:author, nombres de usuario o dependencia del último despacho. Cuando falta, se informa como no registrado sin rellenar históricos automáticamente.

Emitidos se consulta desde Alfresco y no desde confirmaciones del navegador. Un documento recibido por asociación secundaria conserva el UUID y no se convierte en emisión propia del receptor.

## Atención

POST /api/documents/assignments/attend requiere sesión, CSRF e identidad vigente. Recibe documentId, assignmentId, requestKey y responseDocumentId opcional.

En el flujo institucional, la atención directa se reserva a Dirección sobre encargos propios. Jefatura y Especialista responden y esperan la aprobación de Dirección. La operación cambia únicamente esa asignación a ATENDIDO y registra actor, fecha e historial. Otra Jefatura no puede atender una obligación ajena aunque lea el PDF.

La repetición con la misma clave compatible no duplica eventos. Una respuesta referenciada debe estar vinculada y verificada; no basta suministrar su UUID.

El resumen distingue pendientes, atendidas y anuladas. readyForClosureReview no es cierre formal; formalClosureAllowed sigue false. No se sincroniza automáticamente gd:estado.

## Respuestas emitidas y propuestas

Una respuesta emitida es otro PDF, con UUID propio, vinculado al original mediante cm:references y el registro persistente correspondiente. No es una copia del PDF original.

- GET /api/documents/response-candidates: emisiones oficiales propias verificadas para Dirección, Jefatura y Especialista. Reutiliza la consulta de Emitidos y rechaza cobertura parcial; un borrador o un registro sin identidad oficial no es candidato.
- POST /api/documents/assignments/response: vinculación autorizada. Dirección conserva la competencia documental de su ámbito. Jefatura y Especialista requieren una asignación propia vigente; si solo se envía el UUID original se resuelve únicamente una asignación inequívoca desde Alfresco. Varias obligaciones propias requieren selección explícita, nunca un responsable elegido arbitrariamente.
- GET /api/documents/assignment-responses: vínculos y disponibilidad verificable.
- GET /api/documents/assignment-responses?documentId=...&direction=originals: consulta inversa desde una emisión oficial. Comprueba ACL del actor en ambos nodos y la relación registrada en el sobre original. Una asociación aislada o inaccesible no se presenta como respuesta confirmada. `direction` no admite anexos ni antecedentes.
- GET /api/documents/response-content: exige original autorizado, vínculo persistido, asociación y ACL del actor.

La respuesta candidata debe ser cm:content PDF, emisión propia del usuario, ubicada en Emitidos institucional y con origen compatible. Se valida el contrato de código, ciclo, `gd:numero`, identidad idempotente, autoría y fecha de emisión; el contenido debe ser un PDF no vacío. Antes de las escrituras se revalida la identidad institucional y se compara la huella del documento reutilizado. No se modifica su número, identidad, autoría, fecha de emisión ni contenido/versiones. La cuenta técnica no concede acceso al actor. Si la asociación se creó pero falló el sobre, se conserva el UUID y se concilia el vínculo; no se vuelve a emitir.

El cliente conserva únicamente la clave idempotente pendiente entre recargas, no una fuente documental. El sobre original y la asociación Alfresco son la evidencia operativa. El mutex de ambos UUID se adquiere en orden estable; la revisión y la lectura previa del sobre detectan cambios observables. No existe CAS distribuido: el piloto mantiene la restricción de un backend/escritor coordinado, y no se certifican escrituras reales ni protección frente a modificaciones externas. Una operación parcial no concede un permiso ni completa una obligación.

Para una respuesta independiente se admite una emisión propia sin destinatario. Si procede del circuito de formalización se verifica también el recibo de aprobación. Los reintentos históricos legítimos conservan su validación; no se eliminan vínculos anteriores.

## Revisión por encargo y cierre

El remitente de la asignación determina la primera revisión. Cuando un especialista recibe directamente de Dirección, responde a Dirección. Si recibió de Jefatura, esta observa o eleva, puede añadir un comentario y mantener interno el mensaje original. El servidor verifica la identidad y competencia vigente del revisor.

Al confirmar un nuevo documento, la interfaz solicita una emisión sin destinatario, vincula la emisión al antecedente y envía la versión a revisión. Las tres operaciones conservan claves independientes para recuperar fallos parciales. Un reemplazo tras una observación mantiene el vínculo anterior como histórico. La aplicación comprueba las referencias al original para impedir reutilizar una respuesta sustituida. Esta verificación no modifica los permisos del PDF en Alfresco.

La última aprobación pendiente de cada encargo registra su atención y actualiza los responsables activos. Se conservan el autor y el aprobador. Dirección debe terminar con una respuesta propia al cerrar la intervención. La opción de compartir cada documento y mensaje está desmarcada inicialmente. Solo las respuestas finales confirmadas se consultan desde la dependencia de origen mediante la consulta de respuestas relacionadas.

La verificación local usa pruebas con repositorios simulados. Las ACL efectivas, la numeración de cada serie y las asociaciones entre dependencias requieren validación institucional.
