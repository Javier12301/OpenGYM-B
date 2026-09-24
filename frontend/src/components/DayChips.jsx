// Seven weekday toggles, Monday first like the Plan screen. Used wherever routines are put on a
// calendar (import review, collections) so the gesture is the same everywhere.
import { t } from '../lib/i18n.js'
import { DAYN, DAYS } from '../lib/format.js'

export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]

export default function DayChips({ days, onToggle }) {
  return <div className="chips">
    {WEEK_ORDER.map(d => <button key={d} className={'chip' + ((days || []).includes(d) ? ' on' : '')}
      aria-label={t(DAYN[d])} aria-pressed={(days || []).includes(d)} onClick={() => onToggle(d)}>{t(DAYS[d])}</button>)}
  </div>
}
