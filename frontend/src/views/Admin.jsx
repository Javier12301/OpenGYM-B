import { t } from '../lib/i18n.js'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { supabase, supabaseConfigured } from '../lib/supabase.js'
import { fmtDate, fmtVol, fmtDur } from '../lib/format.js'
import { workoutVolume } from '../lib/history.js'
import { confirmSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'

const rel = ts => {
  if (!ts) return t('never')
  const s = Math.max(0, (Date.now() - ts) / 1000)
  if (s < 60) return t('just now')
  if (s < 3600) return t('{0} min ago', Math.floor(s / 60))
  if (s < 86400) return t('{0} h ago', Math.floor(s / 3600))
  return t('{0} d ago', Math.floor(s / 86400))
}
const dur = ms => { const m = Math.max(0, Math.floor(ms / 60000)); return m < 60 ? m + 'm' : Math.floor(m / 60) + 'h' + (m % 60) + 'm' }

function UserDetail({ id, onChanged, close }) {
  const [d, setD] = useState(null)
  const toast = useUI(s => s.toast)

  useEffect(() => {
    if (!supabaseConfigured) return
    // The account's data lives in user_state.state_json (admins may read it: RLS "state: admin
    // read"). The old per-table copies (workouts, routines...) were never filled.
    Promise.all([
      supabase.from('profiles').select('*').eq('id', id).single(),
      supabase.from('user_state').select('*').eq('user_id', id).maybeSingle(),
    ]).then(([profRes, stRes]) => {
      if (profRes.error) throw profRes.error
      if (stRes.error) throw stRes.error
      const p = profRes.data
      const st = stRes.data?.state_json || {}
      const arr = v => (Array.isArray(v) ? v : [])
      setD({
        user: { id: p.id, name: p.name || p.email, email: p.email, admin: p.role === 'admin', disabled: p.is_disabled, created: p.created_at },
        workouts: arr(st.workouts).filter(w => w && w.id).sort((a, b) => (b.start || 0) - (a.start || 0)),
        bodyweight: arr(st.bodyweight),
        routines: arr(st.routines),
        unit: st.unit || 'kg',
        lastSync: stRes.data?.updated_at ? new Date(stRes.data.updated_at).getTime() : null,
        protocol: stRes.data?.protocol ?? null,
      })
    }).catch(e => toast(e.message))
  }, [id, toast])

  if (!d) return <div className="muted small">{t('Loading…')}</div>
  const u = d.user

  const setDisabled = async disabled => {
    const { error } = await supabase.from('profiles').update({ is_disabled: disabled }).eq('id', u.id)
    if (error) { toast(error.message); return }
    toast(disabled ? t('User disabled') : t('User enabled'))
    onChanged()
    close()
  }

  return <>
    <h3 className="capitalize">{u.name}</h3>
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', margin: '8px 0 12px' }}>
      {u.admin && <span className="tag acc">admin</span>}
      {u.disabled && <span className="tag" style={{ color: 'var(--red)' }}>{t('disabled')}</span>}
      <span className="tag">{t('joined {0}', u.created ? fmtDate(u.created.slice(0, 10)) : '—')}</span>
      {d.protocol === 1 && <span className="tag">{t('old app (sync v1)')}</span>}
    </div>
    <div className="tiles" style={{ textAlign: 'left' }}>
      <div className="tile"><div className="l">{t('Workouts')}</div><div className="v" style={{ fontSize: '1.1rem' }}>{d.workouts.length}</div></div>
      <div className="tile"><div className="l">{t('Weigh-ins')}</div><div className="v" style={{ fontSize: '1.1rem' }}>{d.bodyweight.length}</div></div>
      <div className="tile"><div className="l">{t('Routines')}</div><div className="v" style={{ fontSize: '1.1rem' }}>{d.routines.length}</div></div>
      <div className="tile"><div className="l">{t('Last sync')}</div><div className="v" style={{ fontSize: '.95rem' }}>{rel(d.lastSync)}</div></div>
    </div>
    {!u.admin && <button className={'btn ' + (u.disabled ? 'primary' : 'danger')} style={{ margin: '12px 0 4px' }}
      onClick={() => u.disabled ? setDisabled(false)
        : confirmSheet({ title: t('Disable {0}?', u.name), message: t('They can no longer sync or log in until re-enabled.'), confirmText: t('Disable'), danger: true, onConfirm: () => setDisabled(true) })}>
      {u.disabled ? t('Enable account') : t('Disable account')}</button>}
    <h4 className="sec">{t('Workout history')}</h4>
    {d.workouts.length ? <div className="list" style={{ gap: 0 }}>
      {d.workouts.slice(0, 60).map(w => <div key={w.id} className="row between" style={{ padding: '9px 2px', borderBottom: '1px solid var(--sep)' }}>
        <div><div className="small" style={{ fontWeight: 600 }}>{w.name}</div>
          <div className="dim" style={{ fontSize: '.72rem' }}>{fmtDate(w.d, true)} · {w.end && w.start ? fmtDur(w.end - w.start) : ''}</div></div>
        <span className="small muted">{fmtVol(workoutVolume(w), d.unit)}</span>
      </div>)}
    </div> : <div className="empty small">{t('No workouts logged.')}</div>}
  </>
}

function InvitesCard({ invites, reload }) {
  const toast = useUI(s => s.toast)

  const gen = async () => {
    const code = 'OG-' + Math.random().toString(36).slice(2, 8).toUpperCase()
    const { error } = await supabase.from('invites').insert([{ code }])
    if (error) { toast(error.message); return }
    navigator.clipboard?.writeText(code).catch(() => {})
    toast(t('Code {0} created and copied', code))
    reload()
  }

  const revoke = async code => {
    const { error } = await supabase.from('invites').update({ is_revoked: true }).eq('code', code)
    if (error) { toast(error.message); return }
    toast(t('Code revoked'))
    reload()
  }

  const open = (invites || []).filter(i => !i.used_by && !i.is_revoked)
  const used = (invites || []).filter(i => i.used_by)

  return <div className="card">
    <div className="row between"><h2 style={{ margin: 0 }}>{t('Invite codes')}</h2>
      <Button variant="primary" size="sm" onClick={gen} icon="plus">{t('Generate')}</Button></div>
    <div className="small muted" style={{ margin: '6px 0 10px' }}>{t('{0} unused · {1} redeemed', open.length, used.length)}</div>
    {open.map(i => <div key={i.code} className="row between" style={{ padding: '7px 2px', borderBottom: '1px solid var(--sep)' }}>
      <span style={{ fontFamily: 'ui-monospace,SFMono-Regular,Menlo,monospace', fontWeight: 500, letterSpacing: '.06em' }}
        onClick={() => { navigator.clipboard?.writeText(i.code).catch(() => {}); toast(t('Copied {0}', i.code)) }}>{i.code}</span>
      <button className="iconbtn" style={{ width: 32, height: 30, borderRadius: 8, fontSize: 15, color: 'var(--red)' }} onClick={() => revoke(i.code)} aria-label={t('Revoke')}><Icon name="trash" /></button>
    </div>)}
    {used.map(i => <div key={i.code} className="row between dim" style={{ padding: '7px 2px', fontSize: '.8rem' }}>
      <span style={{ fontFamily: 'monospace' }}>{i.code}</span><span>→ {i.used_by || t('used')}</span>
    </div>)}
    {!open.length && !used.length && <div className="dim small">{t('No codes yet — generate one to invite someone.')}</div>}
  </div>
}

export default function Admin() {
  const nav = useNavigate()
  const user = useStore(s => s.user)
  const toast = useUI(s => s.toast)
  const openSheet = useUI(s => s.openSheet)
  const [users, setUsers] = useState(null)
  const [invites, setInvites] = useState(null)

  const loadUsers = async () => {
    if (!supabaseConfigured) return
    const { data, error } = await supabase.from('profiles').select('*').order('created_at', { ascending: false })
    if (error) { toast(error.message); return }
    // Sync times (and, once migration 005 is in, the sync protocol) without the state itself.
    let st = await supabase.from('user_state').select('user_id, updated_at, protocol')
    if (st.error) st = await supabase.from('user_state').select('user_id, updated_at')
    const byUser = new Map((st.data || []).map(r => [r.user_id, r]))
    setUsers((data || []).map(p => {
      const s = byUser.get(p.id)
      return {
        id: p.id,
        name: p.name || p.email,
        email: p.email,
        admin: p.role === 'admin',
        disabled: p.is_disabled,
        lastSync: s?.updated_at ? new Date(s.updated_at).getTime() : null,
        oldApp: s?.protocol === 1,
      }
    }))
  }

  const loadInvites = async () => {
    if (!supabaseConfigured) return
    const { data } = await supabase.from('invites').select('*').order('created_at', { ascending: false })
    setInvites(data || [])
  }

  useEffect(() => {
    if (!user?.admin) return
    loadUsers()
    loadInvites()
    const iv = setInterval(loadUsers, 20000)
    return () => clearInterval(iv)
  }, [user])

  if (!user?.admin) return null

  const openUser = id => openSheet(close => <UserDetail id={id} onChanged={loadUsers} close={close} />)
  const activeCount = (users || []).filter(u => u.lastSync && Date.now() - u.lastSync < 7 * 86400000).length
  const disabledCount = (users || []).filter(u => u.disabled).length

  return <div className="narrow">
    <div className="hdr">
      <button className="iconbtn" onClick={() => nav('/settings')} aria-label={t('Back')}><Icon name="chevronLeft" /></button>
      <div style={{ flex: 1, marginLeft: 8 }}><h1 style={{ margin: 0 }}>Admin</h1>
        <div className="sub">{users ? t('{0} users · {1} active this week', users.length, activeCount) : t('Loading…')}</div></div>
      <button className="iconbtn" onClick={() => { loadUsers(); loadInvites() }} aria-label={t('Refresh')}>↻</button>
    </div>

    <div className="tiles" style={{ marginBottom: 12 }}>
      <div className="tile"><div className="l">{t('Users')}</div><div className="v">{users ? users.length : '—'}</div></div>
      <div className="tile"><div className="l">{t('Active 7d')}</div><div className="v">{users ? activeCount : '—'}</div></div>
      <div className="tile"><div className="l">{t('Disabled')}</div><div className="v">{users ? disabledCount : '—'}</div></div>
    </div>

    <InvitesCard invites={invites} reload={loadInvites} />

    <h4 className="sec">{t('Users')}</h4>
    <div className="list">
      {(users || []).map(u => <div key={u.id} className="item" onClick={() => openUser(u.id)} style={u.disabled ? { opacity: .55 } : null}>
        <div className="grow"><div className="tt">{u.name} {u.admin && <span className="tag acc" style={{ marginLeft: 4 }}>admin</span>}{u.disabled && <span className="tag" style={{ marginLeft: 4, color: 'var(--red)' }}>{t('off')}</span>}</div>
          <div className="ss">{t('synced {0}', rel(u.lastSync))}{u.oldApp ? ' · ' + t('old app') : ''}</div></div>
        <Icon name="chevronRight" className="chev" />
      </div>)}
      {users && !users.length && <div className="empty">{t('No users yet.')}</div>}
    </div>
  </div>
}
