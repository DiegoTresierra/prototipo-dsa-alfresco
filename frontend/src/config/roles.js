const item = (id, label, description, icon = 'file') => ({ id, label, description, icon })
const emittedItem = () => item('documentos-enviados', 'Emitidos', 'Consulta tus originales accesibles en Alfresco.', 'inbox')
const newDocumentItem = () => item('nuevo-documento', 'Nuevo documento', 'Registra un documento emitido por el usuario autenticado.')
const myDocumentsItem = () => item('mis-documentos', 'Mis documentos', 'Consulta los originales de tu dependencia creados por tu usuario.', 'archive')

const directorMenu = [
  item('inicio', 'Inicio', 'Resumen de la actividad documental de la dependencia.', 'home'),
  item('nuevo-documento', 'Nuevo documento', 'Registra un documento emitido por la dependencia.'),
  item('documentos-enviados', 'Emitidos', 'Consulta los originales emitidos por tu dependencia en Alfresco.', 'inbox'),
  item('documentos-recibidos', 'Documentos recibidos', 'Consulta documentos enviados a la carpeta de recepción de esta dependencia.', 'inbox'),
  item('para-atencion', 'Para atención', 'Documentos que seleccionaste Para mí desde Recibidos.', 'review'),
  myDocumentsItem(),
  item('aprobar-cierres', 'Aprobar cierres', 'Evalúa las intervenciones de tu dependencia; el cierre real permanece protegido.'),
  item('seguimiento', 'Seguimiento', 'Consulta estados publicados por Alfresco.', 'chart'),
  item('gestion-jerarquia', 'Ajustes', 'Administra la organización documental de tu oficina.', 'users'),
]

const directorRole = { id: 'director', label: 'Director', menu: directorMenu }
const generalAdministratorRole = { id: 'admin-general', label: 'Administrador general', menu: [
  item('inicio', 'Inicio', 'Resumen administrativo.', 'home'),
  item('oficinas', 'Oficinas', 'Administración de oficinas institucionales.', 'archive'),
  item('usuarios', 'Usuarios', 'Administración de membresías documentales.', 'users'),
  item('historial-administrativo', 'Historial administrativo', 'Trazabilidad de cambios administrativos.', 'inbox'),
  item('ajustes', 'Ajustes', 'Configuración administrativa.', 'file'),
] }

export const roleDefinitions = {
  'admin-general': generalAdministratorRole,
  director: directorRole,
  'jefe-unidad': {
    id: 'jefe-unidad', label: 'Jefatura de Unidad',
    menu: [item('inicio', 'Inicio', 'Vista autorizada de la jefatura de unidad.', 'home'),
      newDocumentItem(), emittedItem(), myDocumentsItem(),
      item('documentos-recibidos', 'Documentos recibidos', 'Consulta documentos recibidos para la unidad.', 'inbox'),
      item('derivaciones-enviadas', 'Derivaciones realizadas', 'Consulta los encargos que derivaste a especialistas.', 'inbox')],
  },
  especialista: {
    id: 'especialista', label: 'Especialista',
    menu: [item('inicio', 'Inicio', 'Consulta el espacio de trabajo del especialista.', 'home'),
      newDocumentItem(), emittedItem(), myDocumentsItem(),
      item('documentos-recibidos', 'Documentos recibidos', 'Consulta los documentos recibidos por esta cuenta.', 'inbox'),
      item('mis-asignaciones', 'Mis asignaciones', 'Consulta documentos asignados.', 'inbox')],
  },
}
