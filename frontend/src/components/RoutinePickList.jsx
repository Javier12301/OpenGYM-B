// Routines to pick from (assign a weekday, change one day), in the same folders as the Plan
// screen's routine list: a flat list of every routine of every plan was a wall of near-identical
// names. The folder holding the current choice starts open so its check mark is in view; the
// rest open on tap. Routines without a collection stay loose at the end. `openGroup` names a
// folder to start open as well (the Start screen opens the active plan's); `trailing` draws what
// sits at the right of each routine instead of the check mark.
import { useState } from 'react'
import Icon from './Icon.jsx'
import { t } from '../lib/i18n.js'
import { exCount } from '../lib/format.js'
import { glyphOf } from '../lib/glyphs.js'
import { groupRoutines } from '../lib/plans.js'

export default function RoutinePickList({ routines, selectedId, onPick, openGroup, trailing }) {
  const groups = groupRoutines(routines)
  const holding = (groups.find(g => g.routines.some(r => r.id === selectedId)) || {}).name
  const [open, setOpen] = useState({})
  const expanded = name => !name || (open[name] ?? (groups.length === 1 || name === holding || name === openGroup))
  return groups.map(g => <div key={g.name || '~'}>
    {g.name && <div className="item" role="button" aria-expanded={expanded(g.name)} data-testid="pick-collection"
      onClick={() => setOpen(o => ({ ...o, [g.name]: !expanded(g.name) }))}>
      <span className="lrow-i"><Icon name="folder" /></span>
      <div className="grow"><div className="tt">{g.name}</div><div className="ss">{t(g.routines.length === 1 ? '{0} routine' : '{0} routines', g.routines.length)}</div></div>
      {g.name === holding && !expanded(g.name) && <Icon name="check" className="accent" />}
      <Icon name={expanded(g.name) ? 'chevronDown' : 'chevronRight'} className="chev" />
    </div>}
    {expanded(g.name) && <div className="list" style={g.name ? { marginLeft: 12, marginTop: 6, marginBottom: 6 } : null}>
      {g.routines.map(r => <div key={r.id} className="item" data-testid="pick-routine" onClick={() => onPick(r.id)}>
        <span className="lrow-i"><Icon name={glyphOf(r.emoji)} /></span>
        <div className="grow"><div className="tt">{r.name}</div><div className="ss">{exCount(r.ex.length)}</div></div>
        {trailing ? trailing(r) : selectedId === r.id && <Icon name="check" className="accent" />}
      </div>)}
    </div>}
  </div>)
}
