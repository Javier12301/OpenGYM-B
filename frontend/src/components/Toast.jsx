import { useUI } from '../store/useUI.js'
export default function Toast() {
  const msg = useUI(s => s.toastMsg)
  const action = useUI(s => s.toastAction)
  return <div id="toast" className={msg ? 'show' : ''}>
    {msg}
    {msg && action && <button className="toast-act" onClick={() => {
      useUI.setState({ toastMsg: '', toastAction: null })
      action.onClick()
    }}>{action.label}</button>}
  </div>
}
