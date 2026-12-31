import { DirectorPage } from '../pages/DirectorPage'
import { ownSentDocuments } from '../utils/documentViews'
import './MyDocuments.css'

/* eslint-disable react/prop-types */
export function MyDocuments({ inbox, userId, showClosure = false, ...props }) {
  return <DirectorPage {...props} title="Mis documentos" mode="sent" presentation="personal"
    userId={userId} showClosure={showClosure} inbox={{ ...inbox, scopeNotice: '', documents: ownSentDocuments(inbox?.documents || [], userId) }} />
}
