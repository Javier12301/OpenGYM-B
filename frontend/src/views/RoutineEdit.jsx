import { useNavigate, useParams } from 'react-router-dom'
import { useEffect } from 'react'
import { useStore } from '../store/useStore.js'
import { t } from '../lib/i18n.js'
import { confirmSheet, aiEditSheet } from '../sheets.jsx'
import { Button } from '../components/ui.jsx'
import RoutineEditor from '../components/RoutineEditor.jsx'

export default function RoutineEdit() {
  const nav = useNavigate()
  const { id } = useParams()
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)
  const r = S.routines.find(x => x.id === id)
  useEffect(() => { if (!r) nav('/plan') }, [!!r])
  if (!r) return null

  return <div className="narrow">
    <RoutineEditor routine={r} edit={fn => update(s => { fn(s.routines.find(x => x.id === id)) })}
      back={() => nav('/plan')} backLabel={t('Plan')} />
    <div style={{ height: 10 }} />
    <Button icon="sparkles" data-testid="ai-edit-open" onClick={() => aiEditSheet(r)}>{t('Edit with AI')}</Button>
    <div style={{ height: 8 }} />
    <Button variant="danger" onClick={() => confirmSheet({
      title: t('Delete routine?'), message: t('“{0}” and its exercises will be removed.', r.name), confirmText: t('Delete'), danger: true,
      onConfirm: () => {
        update(s => {
          s.routines = s.routines.filter(x => x.id !== id)
          // Unschedule it from every plan, not only the active one: a deleted routine cannot
          // stay on another program's calendar as a dangling id.
          ;[...(s.plans || []), s].forEach(p => Object.keys(p.week || {}).forEach(k => { if (p.week[k] === id) delete p.week[k] }))
          Object.keys(s.dayPlan).forEach(k => { if (s.dayPlan[k] === id) delete s.dayPlan[k] })
        })
        nav('/plan')
      }
    })}>{t('Delete routine')}</Button>
  </div>
}
