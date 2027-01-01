import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import { Link } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'

const CATEGORIES = ['news', 'politics', 'entertainment', 'sports', 'business', 'international']
const LANGUAGES = [{ value: 'en', label: 'English' }, { value: 'lg', label: 'Luganda' }]
const SOCIAL = [
  { value: 'linkedin', label: 'LinkedIn' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'x', label: 'X' },
]

const DEFAULTS = {
  auto_publish_enabled: false,
  auto_publish_local_enabled: false,
  auto_publish_review_hours: 4,
  auto_publish_destinations: ['website'],
  auto_delete_enabled: false,
  auto_delete_retention_days: 3,
  scheduled_publication_default_destinations: ['website', 'linkedin', 'facebook', 'x', 'telegram'],
}

// The most stories Auto Publish publishes per day. It is set on the server (secret MAX_AUTO_PUBLISH_PER_DAY).
const AUTO_PUBLISH_DAILY_LIMIT = 20

function Toggle({ checked, onChange, label, description, disabled = false }) {
  return (
    <label className={`flex items-start gap-3 ${disabled ? 'opacity-50' : 'cursor-pointer'}`}>
      <input type="checkbox" checked={!!checked} onChange={(e) => onChange(e.target.checked)} disabled={disabled} className="mt-1 accent-red" />
      <span>
        <span className="block text-sm font-medium">{label}</span>
        {description && <span className="block text-xs text-text-faint mt-0.5">{description}</span>}
      </span>
    </label>
  )
}

function DestinationChecks({ value, onChange, disabled = false, allowTelegram = false }) {
  const options = [{ value: 'website', label: 'Website' }, ...SOCIAL, ...(allowTelegram ? [{ value: 'telegram', label: 'Telegram' }] : [])]
  const selected = Array.isArray(value) ? value : []
  function toggle(item, checked) {
    if (item === 'website') return // the website is mandatory
    const next = checked ? [...new Set([...selected, item])] : selected.filter((x) => x !== item)
    onChange(['website', ...next.filter((x) => x !== 'website')])
  }
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-2">
      {options.map((item) => (
        <label key={item.value} className={`flex items-center gap-2 text-sm ${disabled ? 'opacity-50' : 'cursor-pointer'}`}>
          <input type="checkbox" checked={item.value === 'website' || selected.includes(item.value)} disabled={disabled || item.value === 'website'} onChange={(e) => toggle(item.value, e.target.checked)} className="accent-red" />
          {item.label}{item.value === 'website' && <span className="text-text-faint text-xs">(always)</span>}
        </label>
      ))}
    </div>
  )
}

export default function Settings() {
  const { role } = useAuth()
  const isAdmin = role === 'admin'
  const [settings, setSettings] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [noticeBad, setNoticeBad] = useState(false)
  // What the switches were when the page loaded or was last saved, to know when one is being turned ON.
  const [saved, setSaved] = useState({ auto_publish_enabled: false, auto_delete_enabled: false })

  useEffect(() => {
    async function load() {
      const { data, error } = await supabase.from('studio_settings').select('*').eq('id', 1).single()
      if (!error && data) {
        setSettings({
          ...DEFAULTS,
          ...data,
          auto_publish_destinations: Array.isArray(data.auto_publish_destinations) ? data.auto_publish_destinations : DEFAULTS.auto_publish_destinations,
          scheduled_publication_default_destinations: Array.isArray(data.scheduled_publication_default_destinations)
            ? data.scheduled_publication_default_destinations
            : DEFAULTS.scheduled_publication_default_destinations,
        })
      }
      if (!error && data) setSaved({ auto_publish_local_enabled: !!data.auto_publish_local_enabled, auto_publish_enabled: !!data.auto_publish_enabled, auto_delete_enabled: !!data.auto_delete_enabled })
      setLoading(false)
      if (error) {
        setNotice(`Couldn't load settings: ${error.message}`)
        setNoticeBad(true)
      }
    }
    load()
  }, [])

  function update(field, value) {
    setSettings((current) => ({ ...current, [field]: value }))
  }

  async function handleSave(e) {
    e.preventDefault()
    if (!isAdmin) return
    const hours = Number(settings.auto_publish_review_hours)
    const days = Number(settings.auto_delete_retention_days)
    if (!Number.isInteger(hours) || hours < 1 || hours > 72) {
      setNotice('The Auto Publish review window must be a whole number of hours from 1 to 72.')
      setNoticeBad(true)
      return
    }
    if (!Number.isInteger(days) || days < 1 || days > 90) {
      setNotice('The Auto Delete retention period must be a whole number of days from 1 to 90.')
      setNoticeBad(true)
      return
    }
    // The website is always part of every destination list.
    const withWebsite = (list) => ['website', ...(Array.isArray(list) ? list : []).filter((x) => x !== 'website')]
    const autoDestinations = withWebsite(settings.auto_publish_destinations)
    const scheduledDestinations = withWebsite(settings.scheduled_publication_default_destinations)

    // Switching on something that publishes or deletes by itself always asks first.
    if (settings.auto_publish_enabled && !saved.auto_publish_enabled) {
      const social = autoDestinations.filter((x) => x !== 'website')
      const where = social.length ? `the website and ${social.join(', ')}` : 'the website only'
      if (!window.confirm(`Turn ON Auto Publish?\n\nAutomatic BBC News and BBC Africa drafts that nobody has edited will be published ${hours} hours after they are created, to ${where}. At most ${AUTO_PUBLISH_DAILY_LIMIT} stories a day.\n\nA story an editor edits, comments on, returns or schedules is never published automatically.`)) return
    }
    if (settings.auto_publish_local_enabled && !saved.auto_publish_local_enabled) {
      if (!window.confirm(`Turn ON Auto Publish for local news?\n\nLocal AI drafts with no concern noted, from the last 2 days, will be published without an editor reading them first.`)) return
    }
    if (settings.auto_delete_enabled && !saved.auto_delete_enabled) {
      if (!window.confirm(`Turn ON Auto Delete?\n\nAutomatic drafts that nobody has edited, scheduled or published will be PERMANENTLY DELETED ${days} days after they are created. This cannot be undone. A record of each deleted draft is kept in the audit log.`)) return
    }
    setSaving(true)
    setNotice('')
    setNoticeBad(false)

    const { error } = await supabase.from('studio_settings').update({
      site_name: settings.site_name,
      contact_email: settings.contact_email,
      default_category: settings.default_category,
      default_language: settings.default_language,
      auto_publish_enabled: !!settings.auto_publish_enabled,
      auto_publish_local_enabled: !!settings.auto_publish_local_enabled,
      auto_publish_review_hours: Number(settings.auto_publish_review_hours),
      auto_publish_destinations: autoDestinations,
      auto_delete_enabled: !!settings.auto_delete_enabled,
      auto_delete_retention_days: Number(settings.auto_delete_retention_days),
      scheduled_publication_default_destinations: scheduledDestinations,
      updated_at: new Date().toISOString(),
    }).eq('id', 1)

    setSaving(false)
    if (error) {
      setNotice(`Something went wrong: ${error.message}`)
      setNoticeBad(true)
      return
    }
    setSaved({ auto_publish_local_enabled: !!settings.auto_publish_local_enabled, auto_publish_enabled: !!settings.auto_publish_enabled, auto_delete_enabled: !!settings.auto_delete_enabled })
    setSettings((current) => ({ ...current, auto_publish_destinations: autoDestinations, scheduled_publication_default_destinations: scheduledDestinations }))
    setNotice('Settings saved. The automatic worker reads these every few minutes.')
  }

  if (loading) return <p className="text-text-faint text-sm">Loading…</p>
  if (!settings) return <p className="text-text-faint text-sm">Couldn't load settings.</p>

  return (
    <div className="max-w-2xl">
      <h1 className="font-display text-3xl mb-1">Settings</h1>
      <p className="text-text-soft text-sm mb-6">Studio-wide defaults. {!isAdmin && 'Only admins can change these.'}</p>

      {notice && <div className={`mb-5 text-sm border rounded-md px-4 py-2.5 ${noticeBad ? 'bg-red/10 border-red/20 text-red' : 'bg-wire/10 border-wire/20 text-wire'}`}>{notice}</div>}

      <form onSubmit={handleSave} className="space-y-8">
        <section className="space-y-5">
          <h2 className="font-display text-xl border-b border-line pb-2">General</h2>
          <div>
            <label className="block text-xs text-text-faint mb-1.5">Site name</label>
            <input type="text" disabled={!isAdmin} value={settings.site_name || ''} onChange={(e) => update('site_name', e.target.value)} className="w-full bg-paper border border-line rounded-md px-3 py-2 text-sm outline-none focus:border-red transition-colors disabled:opacity-50" />
          </div>
          <div>
            <label className="block text-xs text-text-faint mb-1.5">Contact email</label>
            <input type="email" disabled={!isAdmin} value={settings.contact_email || ''} onChange={(e) => update('contact_email', e.target.value)} className="w-full bg-paper border border-line rounded-md px-3 py-2 text-sm outline-none focus:border-red transition-colors disabled:opacity-50" />
          </div>
          <div>
            <label className="block text-xs text-text-faint mb-1.5">Default category for new stories</label>
            <select disabled={!isAdmin} value={settings.default_category || 'news'} onChange={(e) => update('default_category', e.target.value)} className="w-full bg-paper border border-line rounded-md px-3 py-2 text-sm outline-none focus:border-red transition-colors capitalize disabled:opacity-50">
              {CATEGORIES.map((c) => <option key={c} value={c} className="capitalize">{c}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs text-text-faint mb-1.5">Default language</label>
            <select disabled={!isAdmin} value={settings.default_language || 'en'} onChange={(e) => update('default_language', e.target.value)} className="w-full bg-paper border border-line rounded-md px-3 py-2 text-sm outline-none focus:border-red transition-colors disabled:opacity-50">
              {LANGUAGES.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
            </select>
          </div>
        </section>

        <section className="space-y-5">
          <div>
            <h2 className="font-display text-xl">Automation</h2>
            <p className="text-xs text-text-faint mt-1">These controls are global and admin-only. Both switches are OFF by default.</p>
          </div>
          <div className="border border-line rounded-lg p-4 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-medium">Auto Publish</h3>
              <span className={`text-[11px] uppercase tracking-wide px-2 py-1 rounded ${settings.auto_publish_enabled ? 'bg-amber/15 text-amber' : 'bg-text/10 text-text-faint'}`}>{settings.auto_publish_enabled ? 'Enabled' : 'Off'}</span>
            </div>
            <Toggle checked={settings.auto_publish_enabled} onChange={(v) => update('auto_publish_enabled', v)} disabled={!isAdmin} label="Publish eligible automatic drafts when the review window ends" description={`Only automatic BBC News and BBC Africa drafts that nobody has edited, commented on, returned or scheduled qualify, and only while the source story is under 7 days old. At most ${AUTO_PUBLISH_DAILY_LIMIT} stories are published per day.`} />
            <Toggle checked={settings.auto_publish_local_enabled} onChange={(v) => update('auto_publish_local_enabled', v)} disabled={!isAdmin} label="Also publish local news drafts by itself" description="Separate from the switch above. Drafts where the AI noted a concern still wait for an editor. The review window, destinations and daily limit below are shared." />
            <div>
              <label className="block text-xs text-text-faint mb-1.5">Review window (hours)</label>
              <input type="number" min="1" max="72" step="1" disabled={!isAdmin} value={settings.auto_publish_review_hours} onChange={(e) => update('auto_publish_review_hours', e.target.value)} className="w-32 bg-paper border border-line rounded-md px-3 py-2 text-sm disabled:opacity-50" />
              <p className="text-xs text-text-faint mt-1">1 to 72 hours after the draft is created. Default: 4.</p>
            </div>
            <div>
              <label className="block text-xs text-text-faint mb-2">Auto Publish destinations</label>
              <DestinationChecks value={settings.auto_publish_destinations} onChange={(v) => update('auto_publish_destinations', v)} disabled={!isAdmin} allowTelegram />
              <p className="text-xs text-text-faint mt-1">Default: Website only. Only an administrator can change this; ticking a social channel makes every automatically published story go there too.</p>
            </div>
          </div>

          <div className="border border-line rounded-lg p-4 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-medium">Auto Delete</h3>
              <span className={`text-[11px] uppercase tracking-wide px-2 py-1 rounded ${settings.auto_delete_enabled ? 'bg-amber/15 text-amber' : 'bg-text/10 text-text-faint'}`}>{settings.auto_delete_enabled ? 'Enabled' : 'Off'}</span>
            </div>
            <Toggle checked={settings.auto_delete_enabled} onChange={(v) => update('auto_delete_enabled', v)} disabled={!isAdmin} label="Permanently delete automatic drafts that nobody used" description="Only automatic drafts that nobody has edited, commented on, scheduled or published are deleted, for good. Drafts written by people, and anything submitted, approved, scheduled or published, are never touched. Each deletion is recorded in the audit log." />
            <div>
              <label className="block text-xs text-text-faint mb-1.5">Retention period (days)</label>
              <input type="number" min="1" max="90" step="1" disabled={!isAdmin} value={settings.auto_delete_retention_days} onChange={(e) => update('auto_delete_retention_days', e.target.value)} className="w-32 bg-paper border border-line rounded-md px-3 py-2 text-sm disabled:opacity-50" />
              <p className="text-xs text-text-faint mt-1">1 to 90 days after the draft is created. Default: 3.</p>
            </div>
          </div>

          <div className="border border-line rounded-lg p-4 space-y-4">
            <h3 className="font-medium">Scheduled Publication defaults</h3>
            <p className="text-xs text-text-faint">Scheduling is independent of Auto Publish and Auto Delete. These defaults apply only to new schedules; existing schedules keep their saved destinations.</p>
            <DestinationChecks value={settings.scheduled_publication_default_destinations} onChange={(v) => update('scheduled_publication_default_destinations', v)} disabled={!isAdmin} allowTelegram />
            <p className="text-xs text-text-faint">Default: the website and every social channel. The editor can change this for each story when scheduling. Telegram posts only if its connection is set up.</p>
          </div>
        </section>

        {isAdmin && <button type="submit" disabled={saving} className="text-sm bg-red hover:bg-red/90 text-white px-4 py-2 rounded-md transition-colors disabled:opacity-50">{saving ? 'Saving…' : 'Save settings'}</button>}
      </form>

      {isAdmin && <p className="text-sm text-text-soft mt-10 border-t border-line pt-6 max-w-xl">To test your connections (the website, GitHub, LinkedIn, Facebook, X, Telegram, email and the AI), open <Link to="/system" className="text-red underline">System check</Link>.</p>}
    </div>
  )
}
