// =============================================================================
// A project's side panel on the Pipeline: docked on the right, not modal, so
// the table beside it stays usable. Its name, "Open in R.A.B.B.I.T.", the
// Client pill and the commercial fields (the same component Resources >
// Projects and R.A.B.B.I.T.'s Control panel draw), and the notes tabs' slot.
// Money is drawn only for the project's money audience, asked of the database.
// =============================================================================

import { ExternalLink, X } from 'lucide-react'
import { Button, Drawer, Field, IconButton } from '../../ui'
import { OPEN_RABBIT_ITEM } from '../../tools/rabbit_v0.1.0/state/linkedThings'
import { usePipelineLive } from '../PipelinePanels'
import { ClientField } from '../deal/ClientField'
import { ProjectCommercialFields } from '../deal/ProjectCommercialFields'
import { useMoneyAccess } from '../deal/useMoneyAccess'
import { useProjectSales } from '../deal/useProjectSales'
import { FIELD_LABEL } from '../data/fields'
import { NotesSlot } from './NotesSlot'

export function ProjectPanel({ projectId, onClose }) {
  const money = useMoneyAccess({ projectId })
  const live = usePipelineLive()
  const { status, sales, error } = useProjectSales(projectId)
  const title = sales?.title || (status === 'loading' ? 'Loading…' : 'Project')

  function openInRabbit() {
    window.dispatchEvent(new CustomEvent(OPEN_RABBIT_ITEM, { detail: { projectId, kind: 'project', id: projectId } }))
  }

  return (
    <Drawer
      open
      onClose={onClose}
      title={title}
      label={`Project ${sales?.title || ''}`.trim()}
      width="xxl"
      actions={(
        <>
          <Button size="sm" variant="ghost" Icon={ExternalLink} onClick={openInRabbit}>Open in R.A.B.B.I.T.</Button>
          <IconButton size="sm" Icon={X} title="Close" onClick={onClose} />
        </>
      )}
    >
      {status === 'failed' ? (
        <p className="pipe-field-error" role="alert">This project could not be read: {error}</p>
      ) : status === 'ready' && !sales ? (
        <p className="pipe-muted">This project is not there any more, or you can no longer open it.</p>
      ) : (
        <div className="pipe-panel-body">
          <Field label={FIELD_LABEL.client_id}>
            <ClientField projectId={projectId} money={money} />
          </Field>
          <ProjectCommercialFields projectId={projectId} money={money} currency={sales?.budget_currency || 'USD'} live={live} />
          <NotesSlot kind="project" id={projectId} />
        </div>
      )}
    </Drawer>
  )
}
