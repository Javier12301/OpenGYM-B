import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { api } from '../lib/api.js'
import { supabase, supabaseConfigured } from '../lib/supabase.js'
import { fmtDate, fmtVol, fmtDur } from '../lib/format.js'
import { workoutVolume, setsDone } from '../lib/history.js'
import { confirmSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'

const rel = ts => {
  if (!ts) return 'never'
  const s = Math.max(0, (Date.now() - ts) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return Math.floor(s / 60) + 'm ago'
  if (s < 86400) return Math.floor(s / 3600) + 'h ago'
  return Math.floor(s / 86400) + 'd ago'
}
const dur = ms => { const m = Math.max(0, Math.floor(ms / 60000)); return m < 60 ? m + 'm' : Math.floor(m / 60) + 'h' + (m % 60) + 'm' }

function UserDetail({ id, onChanged, close }) {
  const [d, setD] = useState(null)
  const toast = useUI(s => s.toast)

  useEffect(() => {
    if (supabaseConfigured) {
      Promise.all([
        supabase.from('profiles').select('*').eq('id', id).single(),
        supabase.from('workouts').select('*').eq('user_id', id).order('started_at', { ascending: false }),
        supabase.from('bodyweight_logs').select('*').eq('user_id', id),
        supabase.from('routines').select('*').eq('user_id', id),
        supabase.from('user_settings').select('*').eq('user_id', id).single(),
      ]).then(([profRes, woRes, bwRes, rouRes, setRes]) => {
        if (profRes.error) throw profRes.error
        const p = profRes.data
        const wos = (woRes.data || []).map(w => ({
          id: w.id,
          name: w.name,
          d: w.workout_date,
          start: new Date(w.started_at).getTime(),
          end: w.ended_at ? new Date(w.ended_at).getTime() : null,
          vol: w.volume,
          prs: w.prs,
          entries: []
        }))
        setD({
          user: {
            id: p.id,
            name: p.name || p.email,
            email: p.email,
            admin: p.role === 'admin',
            disabled: p.is_disabled,
            created: p.created_at
          },
          workouts: wos,
          bodyweight: bwRes.data || [],
          routines: rouRes.data || [],
          unit: setRes.data?.unit || 'kg',
          lastSync: new Date(p.updated_at).getTime()
        })
      }).catch(e => toast(e.message))
      return
    }

    api('/api/admin/user?id=' + encodeURIComponent(id)).then(setD).catch(e => toast(e.message))
  }, [id, toast])

  if (!d) return <div className="muted small">Loading…</div>
  const u = d.user

  const setDisabled = async disabled => {
    if (supabaseConfigured) {
      const { error } = await supabase.from('profiles').update({ is_disabled: disabled }).eq('id', u.id)
      if (error) { toast(error.message); return }
      toast(disabled ? 'User disabled' : 'User enabled')
      onChanged()
      close()
      return
    }

    api('/api/admin/user/disable', { method: 'POST', body: JSON.stringify({ id: u.id, disabled }) })
      .then(() => { toast(disabled ? 'User disabled' : 'User enabled'); onChanged(); close() })
      .catch(e => toast(e.message))
  }

  return <>
    <h3 className="capitalize">{u.name}</h3>
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', margin: '8px 0 12px' }}>
      {u.admin && <span className="tag acc">admin</span>}
      {u.disabled && <span className="tag" style={{ color: 'var(--red)' }}>disabled</span>}
      <span className="tag">joined {u.created ? fmtDate(u.created.slice(0, 10)) : '—'}</span>
    </div>
    <div className="tiles" style={{ textAlign: 'left' }}>
      <div className="tile"><div className="l">Workouts</div><div className="v" style={{ fontSize: '1.1rem' }}>{d.workouts.length}</div></div>
      <div className="tile"><div className="l">Weigh-ins</div><div className="v" style={{ fontSize: '1.1rem' }}>{d.bodyweight.length}</div></div>
      <div className="tile"><div className="l">Routines</div><div className="v" style={{ fontSize: '1.1rem' }}>{d.routines.length}</div></div>
      <div className="tile"><div className="l">Last sync</div><div className="v" style={{ fontSize: '.95rem' }}>{rel(d.lastSync)}</div></div>
    </div>
    {!u.admin && <button className={'btn ' + (u.disabled ? 'primary' : 'danger')} style={{ margin: '12px 0 4px' }}
      onClick={() => u.disabled ? setDisabled(false)
        : confirmSheet({ title: 'Disable ' + u.name + '?', message: 'They can no longer sync or log in until re-enabled.', confirmText: 'Disable', danger: true, onConfirm: () => setDisabled(true) })}>
      {u.disabled ? 'Enable account' : 'Disable account'}</button>}
    <h4 className="sec">Workout history</h4>
    {d.workouts.length ? <div className="list" style={{ gap: 0 }}>
      {d.workouts.slice(0, 60).map(w => <div key={w.id} className="row between" style={{ padding: '9px 2px', borderBottom: '1px solid var(--sep)' }}>
        <div><div className="small" style={{ fontWeight: 600 }}>{w.name}</div>
          <div className="dim" style={{ fontSize: '.72rem' }}>{fmtDate(w.d, true)} · {w.end ? fmtDur(w.end - w.start) : ''} {w.prs?.length ? ' · ' + w.prs.length + ' PR' : ''}</div></div>
        <span className="small muted">{fmtVol(w.vol ?? workoutVolume(w), d.unit)}</span>
      </div>)}
    </div> : <div className="empty small">No workouts logged.</div>}
  </>
}

function InvitesCard({ invites, reload }) {
  const toast = useUI(s => s.toast)

  const gen = async () => {
    if (supabaseConfigured) {
      const code = 'OG-' + Math.random().toString(36).slice(2, 8).toUpperCase()
      const { error } = await supabase.from('invites').insert([{ code }])
      if (error) { toast(error.message); return }
      navigator.clipboard?.writeText(code).catch(() => {})
      toast('Code ' + code + ' created & copied')
      reload()
      return
    }

    api('/api/admin/invites/new', { method: 'POST', body: '{}' })
      .then(({ invite }) => { navigator.clipboard?.writeText(invite.code).catch(() => {}); toast('Code ' + invite.code + ' created & copied'); reload() })
      .catch(e => toast(e.message))
  }

  const revoke = async code => {
    if (supabaseConfigured) {
      const { error } = await supabase.from('invites').update({ is_revoked: true }).eq('code', code)
      if (error) { toast(error.message); return }
      toast('Code revoked')
      reload()
      return
    }

    api('/api/admin/invites/revoke', { method: 'POST', body: JSON.stringify({ code }) })
      .then(() => { toast('Code revoked'); reload() }).catch(e => toast(e.message))
  }

  const open = (invites || []).filter(i => !i.used_by && !i.usedBy && !i.is_revoked)
  const used = (invites || []).filter(i => i.used_by || i.usedBy)

  return <div className="card">
    <div className="row between"><h2 style={{ margin: 0 }}>Invite codes</h2>
      <Button variant="primary" size="sm" onClick={gen} icon="plus">Generate</Button></div>
    <div className="small muted" style={{ margin: '6px 0 10px' }}>{open.length} unused · {used.length} redeemed</div>
    {open.map(i => <div key={i.code} className="row between" style={{ padding: '7px 2px', borderBottom: '1px solid var(--sep)' }}>
      <span style={{ fontFamily: 'ui-monospace,SFMono-Regular,Menlo,monospace', fontWeight: 500, letterSpacing: '.06em' }}
        onClick={() => { navigator.clipboard?.writeText(i.code).catch(() => {}); toast('Copied ' + i.code) }}>{i.code}</span>
      <button className="iconbtn" style={{ width: 32, height: 30, borderRadius: 8, fontSize: 15, color: 'var(--red)' }} onClick={() => revoke(i.code)} aria-label="revoke"><Icon name="trash" /></button>
    </div>)}
    {used.map(i => <div key={i.code} className="row between dim" style={{ padding: '7px 2px', fontSize: '.8rem' }}>
      <span style={{ fontFamily: 'monospace' }}>{i.code}</span><span>→ {i.usedByName || i.used_by || 'used'}</span>
    </div>)}
    {!open.length && !used.length && <div className="dim small">No codes yet — generate one to invite someone.</div>}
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
    if (supabaseConfigured) {
      const { data, error } = await supabase.from('profiles').select('*').order('created_at', { ascending: false })
      if (error) { toast(error.message); return }
      setUsers((data || []).map(p => ({
        id: p.id,
        name: p.name || p.email,
        email: p.email,
        admin: p.role === 'admin',
        disabled: p.is_disabled,
        lastSync: new Date(p.updated_at).getTime(),
        workouts: '—'
      })))
      return
    }

    api('/api/admin/users').then(d => { setUsers(d.users) }).catch(e => toast(e.message || 'Failed to load'))
  }

  const loadInvites = async () => {
    if (supabaseConfigured) {
      const { data } = await supabase.from('invites').select('*').order('created_at', { ascending: false })
      setInvites(data || [])
      return
    }

    api('/api/admin/invites').then(d => setInvites(d.invites)).catch(() => {})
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
      <button className="iconbtn" onClick={() => nav('/settings')} aria-label="Back"><Icon name="chevronLeft" /></button>
      <div style={{ flex: 1, marginLeft: 8 }}><h1 style={{ margin: 0 }}>Admin</h1>
        <div className="sub">{users ? users.length + ' users · ' + activeCount + ' active this week' : 'Loading…'}</div></div>
      <button className="iconbtn" onClick={() => { loadUsers(); loadInvites() }} aria-label="refresh">↻</button>
    </div>

    <div className="tiles" style={{ marginBottom: 12 }}>
      <div className="tile"><div className="l">Users</div><div className="v">{users ? users.length : '—'}</div></div>
      <div className="tile"><div className="l">Active 7d</div><div className="v">{users ? activeCount : '—'}</div></div>
      <div className="tile"><div className="l">Disabled</div><div className="v">{users ? disabledCount : '—'}</div></div>
    </div>

    <InvitesCard invites={invites} reload={loadInvites} />

    <h4 className="sec">Users</h4>
    <div className="list">
      {(users || []).map(u => <div key={u.id} className="item" onClick={() => openUser(u.id)} style={u.disabled ? { opacity: .55 } : null}>
        <div className="grow"><div className="tt">{u.name} {u.admin && <span className="tag acc" style={{ marginLeft: 4 }}>admin</span>}{u.disabled && <span className="tag" style={{ marginLeft: 4, color: 'var(--red)' }}>off</span>}</div>
          <div className="ss">synced {rel(u.lastSync)}</div></div>
        <Icon name="chevronRight" className="chev" />
      </div>)}
      {users && !users.length && <div className="empty">No users yet.</div>}
    </div>
  </div>
}
