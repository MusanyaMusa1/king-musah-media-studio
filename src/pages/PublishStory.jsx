import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabaseClient'
import { useAuth } from '../contexts/AuthContext'
import PublicationDestinations from '../components/PublicationDestinations'
import ListItems from '../components/ListItems'

const CATEGORIES = ['news', 'politics', 'entertainment', 'sports', 'business', 'international']

function slugify(title) {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 80)
}

// Turns any chosen photo into a standard JPEG (max 1600px wide) before upload.
// This avoids odd formats like .jfif that social platforms can refuse, and
// shrinks huge phone photos so pages load faster. If anything goes wrong it
// quietly falls back to uploading the original file exactly as before.
function bytesToBase64(bytes) {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

// Photos attached to a draft are kept in a private storage bucket until the story is published.
const PICTURE_BUCKET = 'draft-pictures'
const SITE_MEDIA = 'https://kmvtechug.app/media'
const PICTURE_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }
const uniqueName = () => (globalThis.crypto && globalThis.crypto.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`)

function base64ToBytes(b64) {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// The photo a live story already has on the site. The page does not know its file type, so it tries each in turn.
function LivePicture({ slug }) {
  const exts = ['jpg', 'jpeg', 'png', 'webp', 'jfif']
  const [i, setI] = useState(0)
  if (!slug) return null
  if (i >= exts.length) return <p className="text-xs text-text-faint">There is no photo on the site for this story yet.</p>
  return <img key={exts[i]} src={`${SITE_MEDIA}/assets/images/${slug}.${exts[i]}`} alt="" onError={() => setI((n) => n + 1)} className="rounded-md max-h-48 object-cover" />
}

async function prepareImage(file) {
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, 1600 / bitmap.width)
    const width = Math.round(bitmap.width * scale)
    const height = Math.round(bitmap.height * scale)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff' // fills any transparent areas, since JPEG has none
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(bitmap, 0, 0, width, height)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
    if (!blob) throw new Error('conversion failed')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    return { base64: bytesToBase64(bytes), ext: 'jpg' }
  } catch {
    const bytes = new Uint8Array(await file.arrayBuffer())
    return { base64: bytesToBase64(bytes), ext: file.name.split('.').pop().toLowerCase() }
  }
}

const emptyForm = {
  title: '',
  category: 'news',
  extra_categories: [],
  language: 'en',
  author_type: 'individual',
  author_name: '',
  date: new Date().toISOString().slice(0, 10),
  breaking: false,
  featured: false,
  excerpt: '',
  image_alt: '',
  library_image: '',
  image_source_url: '',
  image_credit: '',
  image_credit_url: '',
  image_license: '',
  image_license_url: '',
  image_is_illustrative: false,
  image_storage_path: '',
  content: '',
  tags: '',
  video_url: '',
  list_items: [],
}

export default function PublishStory() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const { id } = useParams()
  const [form, setForm] = useState(emptyForm)
  const [preview, setPreview] = useState(false)
  const [saving, setSaving] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [isLive, setIsLive] = useState(false)
  const [loadingDraft, setLoadingDraft] = useState(!!id)
  const [errors, setErrors] = useState({})
  const [notice, setNotice] = useState('')
  const [noticeType, setNoticeType] = useState('info')
  const [imageFile, setImageFile] = useState(null)
  const [imagePreviewUrl, setImagePreviewUrl] = useState(null)
  const [showLibrary, setShowLibrary] = useState(false)
  const [libraryUrl, setLibraryUrl] = useState(null)
  // Where a NEW story is shared besides the website. A story written by a person goes everywhere by default;
  // an automatic story goes to the website only. Either way, the editor can change it before publishing.
  const [destinations, setDestinations] = useState(['linkedin', 'facebook', 'x', 'telegram'])
  const [isAutomated, setIsAutomated] = useState(false)
  const [pictureColumns, setPictureColumns] = useState(false)
  const [storageColumn, setStorageColumn] = useState(false) // false until the "draft photos" database update has been run
  const [storedPictureUrl, setStoredPictureUrl] = useState(null)
  const [pictureBusy, setPictureBusy] = useState(false)
  const [pictureProblem, setPictureProblem] = useState('')
  const [draftSlug, setDraftSlug] = useState('')
  const obsoletePaths = useRef([]) // stored photos no longer wanted: removed from storage once the draft is saved

  const [showAi, setShowAi] = useState(false)
  const [aiNotes, setAiNotes] = useState('')
  const [aiCategoryHint, setAiCategoryHint] = useState('')
  const [aiGenerating, setAiGenerating] = useState(false)
  const [aiError, setAiError] = useState('')

  useEffect(() => {
    if (!id) return
    async function loadDraft() {
      setLoadingDraft(true)
      const { data, error } = await supabase.from('drafts').select('*').eq('id', id).single()
      if (!error && data) {
        setForm({
          title: data.title || '',
          category: data.category || 'news',
          extra_categories: data.extra_categories || [],
          language: data.language || 'en',
          author_type: data.author_type || 'individual',
          author_name: data.author_type === 'newsdesk' ? '' : data.author_name || '',
          date: data.date || new Date().toISOString().slice(0, 10),
          breaking: !!data.breaking,
          featured: !!data.featured,
          excerpt: data.excerpt || '',
          image_alt: data.image_alt || '',
          library_image: data.library_image || '',
          image_source_url: data.image_source_url || '',
          image_credit: data.image_credit || '',
          image_credit_url: data.image_credit_url || '',
          image_license: data.image_license || '',
          image_license_url: data.image_license_url || '',
          image_is_illustrative: data.image_is_illustrative === true,
          image_storage_path: data.image_storage_path || '',
          content: data.content || '',
          tags: (data.tags || []).join(', '),
          video_url: data.video_url || '',
          list_items: (data.list_items || []).map((it, i) => ({ ...it, key: it.key || `saved-${i}` })),
        })
        setIsLive(!!data.published_at)
        setIsAutomated(data.is_automated === true)
        setPictureColumns('image_credit' in data) // false until the picture-credit database update has been run
        setStorageColumn('image_storage_path' in data)
        setDraftSlug(data.slug || '')
        if (data.image_storage_path && supabase.storage) {
          supabase.storage.from(PICTURE_BUCKET).createSignedUrl(data.image_storage_path, 3600)
            .then(({ data: signed }) => setStoredPictureUrl((signed && signed.signedUrl) || null))
            .catch(() => {})
        }
        if (data.is_automated === true && !data.published_at) setDestinations([])
      } else {
        setNotice("Couldn't load that draft. It may have been deleted.")
      }
      setLoadingDraft(false)
    }
    loadDraft()
  }, [id])

  function wrapSelection(field, openTag, closeTag) {
    const el = document.getElementById(`${field}-textarea`)
    if (!el) return
    const start = el.selectionStart
    const end = el.selectionEnd
    const value = form[field]
    const selected = value.slice(start, end) || 'text'
    const newValue = value.slice(0, start) + openTag + selected + closeTag + value.slice(end)
    update(field, newValue)
    requestAnimationFrame(() => {
      el.focus()
      const cursorPos = start + openTag.length + selected.length + closeTag.length
      el.setSelectionRange(cursorPos, cursorPos)
    })
  }

  function update(field, value) {
    setForm((f) => ({ ...f, [field]: value }))
  }

  function validate() {
    const e = {}
    if (!form.title.trim()) e.title = 'Headline is required.'
    if (!form.excerpt.trim()) e.excerpt = 'Excerpt is required — this shows on story cards.'
    if (!form.content.trim()) e.content = 'Story body is required.'
    if (form.author_type === 'individual' && !form.author_name.trim()) {
      e.author_name = 'Enter the journalist\u2019s name, or switch to "News Desk".'
    }
    setErrors(e)
    return Object.keys(e).length === 0
  }

  async function handleGenerateWithAi() {
    if (!aiNotes.trim()) {
      setAiError('Paste in some notes first — even rough bullet points work.')
      return
    }
    setAiGenerating(true)
    setAiError('')

    const { data, error } = await supabase.functions.invoke('generate-draft', {
      body: { notes: aiNotes, categoryHint: aiCategoryHint },
    })

    setAiGenerating(false)

    if (error || data?.error) {
      let message = data?.error || error?.message || 'Something went wrong generating a draft.'
      if (error?.context) {
        try {
          const body = await error.context.json()
          if (body?.error) message = body.error
        } catch {
          // context wasn't JSON — fall back to the generic message
        }
      }
      setAiError(message)
      return
    }

    const draft = data.draft
    setForm((f) => ({
      ...f,
      title: draft.title || f.title,
      excerpt: draft.excerpt || f.excerpt,
      category: CATEGORIES.includes(draft.category) ? draft.category : f.category,
      tags: Array.isArray(draft.tags) ? draft.tags.join(', ') : f.tags,
      image_alt: draft.image_alt || f.image_alt,
      content: Array.isArray(draft.content) ? draft.content.join('\n\n') : f.content,
    }))
    setShowAi(false)
    setNotice('AI draft filled in below — read it over, fix anything, and edit freely before publishing.')
    setNoticeType('info')
  }

  // Choosing a photo saves it with the draft at once, so it is not lost when the draft is saved, submitted for review,
  // scheduled or reopened. If it cannot be stored (for example the database update has not been run), the photo is
  // kept in the page as before, and the editor is told it will only reach the site if they publish now.
  async function attachPicture(file) {
    setImageFile(file)
    const localUrl = URL.createObjectURL(file)
    setImagePreviewUrl(localUrl)
    update('library_image', '') // a new upload replaces any library choice
    setLibraryUrl(null)
    clearAutoPicture()
    setPictureProblem('')
    setPictureBusy(true)
    try {
      const prepared = await prepareImage(file)
      const type = PICTURE_TYPES[prepared.ext]
      if (!type) throw new Error('please use a JPG, PNG or WEBP photo')
      const path = `${user.id}/${uniqueName()}.${prepared.ext === 'jpeg' ? 'jpg' : prepared.ext}`
      const { error } = await supabase.storage.from(PICTURE_BUCKET).upload(path, new Blob([base64ToBytes(prepared.base64)], { type }), { contentType: type, upsert: false })
      if (error) throw error
      if (form.image_storage_path) obsoletePaths.current.push(form.image_storage_path)
      setForm((f) => ({ ...f, image_storage_path: path }))
      setStoredPictureUrl(localUrl)
      setImageFile(null) // the saved copy is the one that counts now
    } catch (err) {
      setPictureProblem(`The photo could not be saved with this draft (${(err && err.message) || 'storage error'}). It will still be added if you press Publish now, but it will be lost if you only save or submit.`)
    } finally {
      setPictureBusy(false)
    }
  }

  function removeStoredPicture() {
    if (form.image_storage_path) obsoletePaths.current.push(form.image_storage_path)
    setForm((f) => ({ ...f, image_storage_path: '' }))
    setStoredPictureUrl(null)
    setImageFile(null)
    setImagePreviewUrl(null)
    setPictureProblem('')
  }

  // An editor's own photo (an upload or a Media Library choice) replaces the automatically chosen picture and its credit.
  function clearAutoPicture() {
    setForm((f) => (f.image_source_url ? { ...f, image_source_url: '', image_credit: '', image_credit_url: '', image_license: '', image_license_url: '', image_is_illustrative: false } : f))
  }

  // Up to two extra categories. Sport is always the main category, so ticking it swaps it with the main one.
  function toggleExtra(c) {
    setForm((f) => {
      if (f.extra_categories.includes(c)) return { ...f, extra_categories: f.extra_categories.filter((x) => x !== c) }
      if (f.extra_categories.length >= 2) return f
      if (c === 'sports') return { ...f, category: 'sports', extra_categories: [...f.extra_categories, f.category] }
      return { ...f, extra_categories: [...f.extra_categories, c] }
    })
  }

  async function saveDraft(status) {
    if (pictureBusy) {
      setNotice('Please wait a moment: the photo is still being saved with this draft.')
      setNoticeType('error')
      return null
    }
    if (status !== 'draft' && !validate()) return null
    setSaving(true)
    setNotice('')

    const authorName = form.author_type === 'newsdesk' ? 'King Musah Media News Desk' : form.author_name

    const payload = {
      slug: slugify(form.title) || null,
      title: form.title,
      category: form.category,
      extra_categories: form.extra_categories.filter((c) => c !== form.category),
      language: form.language,
      author_type: form.author_type,
      author_name: authorName,
      date: form.date,
      breaking: form.breaking,
      featured: form.featured,
      excerpt: form.excerpt,
      image_alt: form.image_alt,
      library_image: form.library_image || null,
      content: form.content,
      tags: form.tags.split(',').map((t) => t.trim()).filter(Boolean),
      video_url: form.video_url.trim() || null,
      list_items: form.list_items.filter((it) => it.heading || it.text || it.image_path || it.image || it.video_url),
      status,
    }

    // The picture and its credit. They are only sent when the database has columns for them (or when the editor has
    // typed a credit), so nothing breaks before the picture-credit database update has been run.
    // Two independent groups of picture fields. Each is only sent when the database is known to have its columns
    // (or when the editor has used it), so nothing breaks before the matching database update has been run.
    const creditFields = {
      image_source_url: form.image_source_url || null,
      image_credit: form.image_credit.trim() || null,
      image_credit_url: form.image_credit_url.trim() || null,
      image_license: form.image_license.trim() || null,
      image_license_url: form.image_license_url.trim() || null,
      image_is_illustrative: !!form.image_is_illustrative,
    }
    let useCredits = pictureColumns || !!(form.image_credit.trim() || form.image_source_url)
    const storageField = { image_storage_path: form.image_storage_path || null }
    let useStorage = storageColumn || !!form.image_storage_path
    let droppedCredits = false
    let droppedStorage = false

    async function write(p) {
      if (id) {
        // Every save by a person is recorded as a human edit, so an automatic story that someone has worked on
        // is never published by Auto Publish behind their back.
        return await supabase.from('drafts').update({ ...p, human_modified_at: new Date().toISOString() }).eq('id', id)
      }
      return await supabase.from('drafts').insert({ ...p, created_by: user?.id }).select('id').single()
    }
    const build = () => ({ ...payload, ...(useCredits ? creditFields : {}), ...(useStorage ? storageField : {}) })

    let result = await write(build())
    for (let attempt = 0; attempt < 2 && result.error; attempt++) {
      const message = result.error.message || ''
      if (useStorage && /image_storage_path/i.test(message)) {
        useStorage = false
        droppedStorage = true
      } else if (useCredits && /column|schema cache/i.test(message)) {
        useCredits = false
        droppedCredits = true
      } else {
        break
      }
      result = await write(build())
    }
    let pictureNote = ''
    if (!result.error) {
      if (droppedStorage) pictureNote += ' The photo could not be kept with the draft, because the database update for draft photos has not been run yet.'
      if (droppedCredits) pictureNote += ' The picture credit was not saved, because the database update for picture credits has not been run yet.'
    }
    const sentStorage = useStorage
    const error = result.error
    if (!error && sentStorage) setStorageColumn(true) // a save that included it worked, so the column exists: later saves must keep sending it
    let draftId = id
    if (!id) draftId = result.data?.id
    if (!error && obsoletePaths.current.length && supabase.storage) {
      // Photos that were replaced or removed are only deleted once the draft that no longer points at them is saved.
      const gone = obsoletePaths.current.filter((p) => p !== form.image_storage_path)
      obsoletePaths.current = []
      if (gone.length) supabase.storage.from(PICTURE_BUCKET).remove(gone).catch(() => {})
    }
    setSaving(false)

    if (error) {
      setNotice(`Something went wrong saving this: ${error.message}`)
      setNoticeType('error')
      return null
    }

    if (status === 'draft') {
      setNotice(`Saved as a draft.${pictureNote}`)
      setNoticeType('info')
    }

    return draftId
  }

  async function handlePublish() {
    if (!validate()) return
    setNotice('')

    // Save (or update) the draft first, so the Edge Function has the latest text
    const draftId = await saveDraft('submitted')
    if (!draftId) return

    setPublishing(true)

    let imageBase64 = null
    let imageExt = null
    if (imageFile) {
      const prepared = await prepareImage(imageFile)
      imageBase64 = prepared.base64
      imageExt = prepared.ext
    }

    const { data, error } = await supabase.functions.invoke('publish-story', {
      body: { draftId, imageBase64, imageExt },
    })

    setPublishing(false)

    if (error || data?.error) {
      let message = data?.error || error?.message || 'Something went wrong publishing this.'
      if (error?.context) {
        try {
          const body = await error.context.json()
          if (body?.error) message = body.error
        } catch {
          // context wasn't JSON — fall back to the generic message
        }
      }
      setNotice(message)
      setNoticeType('error')
      return
    }

    // Auto-share to LinkedIn, Facebook, and X — only for brand-new stories,
    // never for edits to something already live.
    let shareProblem = ''
    let shareDelay = 0
    if (!isLive && destinations.length > 0) {
      setNotice('Published! Sharing to social media…')
      setNoticeType('success')
      setPublishing(true) // keeps the button locked so nobody double-clicks and double-posts

      try {
        const { data: shareData, error: shareError } = await supabase.functions.invoke('share-to-buffer', {
          body: { title: form.title, excerpt: form.excerpt, slug: slugify(form.title), channels: destinations },
        })
        if (shareError) {
          shareProblem = 'social sharing could not be reached.'
        } else {
          shareDelay = (shareData?.results || []).some((r) => r.ok && r.scheduled) ? shareData?.delayMinutes || 0 : 0
          const failed = (shareData?.results || []).filter((r) => !r.ok)
          if (failed.length) {
            shareProblem = `it was not shared to ${failed.map((r) => `${r.channel} (${r.error})`).join('; ')}.`
          }
        }
      } catch {
        shareProblem = 'social sharing could not be reached.'
      }

      setPublishing(false)
    }

    if (shareProblem) {
      // Stay on this screen longer so the reason can actually be read.
      setNotice(`Published, but ${shareProblem}`)
      setNoticeType('error')
      setTimeout(() => navigate('/drafts'), 10000)
    } else {
      setNotice(
        shareDelay > 0
          ? `Published! It'll appear on the live site within about a minute. The social media posts go out in about ${shareDelay} minutes, once the page is live.`
          : `Published! It'll appear on the live site within about a minute, once GitHub finishes rebuilding.`
      )
      setNoticeType('success')
      setTimeout(() => navigate('/drafts'), shareDelay > 0 ? 5000 : 2500)
    }
  }

  async function handleDelete() {
    if (!id) return
    if (!window.confirm('Remove this story from the live site? This cannot be undone from here.')) return
    setDeleting(true)
    setNotice('')

    const { data, error } = await supabase.functions.invoke('publish-story', {
      body: { draftId: id, action: 'delete' },
    })

    setDeleting(false)

    if (error || data?.error) {
      let message = data?.error || error?.message || 'Something went wrong removing this.'
      if (error?.context) {
        try {
          const body = await error.context.json()
          if (body?.error) message = body.error
        } catch {
          // not JSON — keep the generic message
        }
      }
      setNotice(message)
      setNoticeType('error')
      return
    }

    setNotice('Removed from the live site. This will disappear within about a minute.')
    setNoticeType('success')
    setIsLive(false)
    setTimeout(() => navigate('/drafts'), 2000)
  }

  if (loadingDraft) {
    return <p className="text-text-faint text-sm">Loading draft…</p>
  }

  return (
    <div className="max-w-3xl">
      <h1 className="font-display text-3xl mb-1">{id ? 'Edit Story' : 'Publish Story'}</h1>
      <p className="text-text-soft text-sm mb-8">
        {id
          ? 'Changes save to this same draft — nothing is duplicated.'
          : 'Fill this in, then save a draft, submit it for review, or publish directly if you have permission.'}
      </p>

      {notice && (
        <div
          className={`mb-6 text-sm rounded-md px-4 py-2.5 border ${
            noticeType === 'error'
              ? 'bg-red/10 border-red/20 text-red'
              : noticeType === 'success'
              ? 'bg-wire/10 border-wire/20 text-wire'
              : 'bg-wire/10 border-wire/20 text-wire'
          }`}
        >
          {notice}
        </div>
      )}

      {!id && (
        <div className="mb-6 border border-line rounded-lg p-4">
          <button
            type="button"
            onClick={() => setShowAi((v) => !v)}
            className="text-sm font-medium flex items-center gap-2"
          >
            ✨ Generate with AI {showAi ? '−' : '+'}
          </button>
          {showAi && (
            <div className="mt-3 space-y-3">
              <p className="text-xs text-text-faint">
                Paste your rough notes, quotes, or bullet points below. It'll draft a full story in
                King Musah Media's style — you review and edit everything before it's saved anywhere.
              </p>
              {aiError && (
                <div className="text-sm bg-red/10 border border-red/20 text-red rounded-md px-3 py-2">
                  {aiError}
                </div>
              )}
              <textarea
                value={aiNotes}
                onChange={(e) => setAiNotes(e.target.value)}
                rows={6}
                placeholder="e.g. Minister X announced Y today at Z event. Said quote about... Opposition reaction was..."
                className={inputClass() + ' font-mono text-sm'}
              />
              <input
                type="text"
                value={aiCategoryHint}
                onChange={(e) => setAiCategoryHint(e.target.value)}
                placeholder="Optional: category hint, e.g. politics"
                className={inputClass()}
              />
              <button
                type="button"
                onClick={handleGenerateWithAi}
                disabled={aiGenerating}
                className="text-sm bg-red hover:bg-red/90 text-white px-4 py-2 rounded-md transition-colors disabled:opacity-50"
              >
                {aiGenerating ? 'Generating…' : 'Generate draft'}
              </button>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-5">
        <Field label="Headline" error={errors.title}>
          <input
            type="text"
            value={form.title}
            onChange={(e) => update('title', e.target.value)}
            className={inputClass(errors.title)}
            placeholder="Full story headline"
          />
        </Field>

        <div className="grid grid-cols-2 gap-5">
          <Field label="Category">
            <select
              value={form.category}
              onChange={(e) => {
                const main = e.target.value
                setForm((f) => {
                  const extras = f.extra_categories.filter((x) => x !== main)
                  // Sport must stay the main category, even if another one is picked here.
                  if (main !== 'sports' && extras.includes('sports'))
                    return { ...f, category: 'sports', extra_categories: [...extras.filter((x) => x !== 'sports'), main] }
                  return { ...f, category: main, extra_categories: extras }
                })
              }}
              className={inputClass()}
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c[0].toUpperCase() + c.slice(1)}
                </option>
              ))}
            </select>
          </Field>

          <div className="col-span-2">
            <p className="text-sm font-medium mb-1">Also show in (up to 2)</p>
            <div className="flex flex-wrap gap-4">
              {CATEGORIES.filter((c) => c !== form.category).map((c) => (
                <label key={c} className="flex items-center gap-1 text-sm">
                  <input
                    type="checkbox"
                    checked={form.extra_categories.includes(c)}
                    disabled={!form.extra_categories.includes(c) && form.extra_categories.length >= 2}
                    onChange={() => toggleExtra(c)}
                  />
                  {c[0].toUpperCase() + c.slice(1)}
                </label>
              ))}
            </div>
          </div>

          <Field label="Language">
            <select
              value={form.language}
              onChange={(e) => update('language', e.target.value)}
              className={inputClass()}
            >
              <option value="en">English</option>
              <option value="lg">Luganda</option>
            </select>
          </Field>
        </div>

        <Field label="Date" hint="The date shown on the story. Defaults to today — change it if you're backdating or scheduling.">
          <input
            type="date"
            value={form.date}
            onChange={(e) => update('date', e.target.value)}
            className={inputClass()}
          />
        </Field>

        <div className="grid grid-cols-2 gap-5">
          <Field label="Author">
            <select
              value={form.author_type}
              onChange={(e) => update('author_type', e.target.value)}
              className={inputClass()}
            >
              <option value="individual">Individual journalist</option>
              <option value="newsdesk">King Musah Media News Desk</option>
            </select>
          </Field>

          {form.author_type === 'individual' && (
            <Field label="Journalist name" error={errors.author_name}>
              <input
                type="text"
                value={form.author_name}
                onChange={(e) => update('author_name', e.target.value)}
                className={inputClass(errors.author_name)}
                placeholder="e.g. Musanya Musa"
              />
            </Field>
          )}
        </div>

        <div className="flex gap-6">
          <Toggle label="Breaking" checked={form.breaking} onChange={(v) => update('breaking', v)} />
          <Toggle label="Featured (homepage lead)" checked={form.featured} onChange={(v) => update('featured', v)} />
        </div>

        <Field label="Excerpt" hint="One or two sentences shown on story cards." error={errors.excerpt}>
          <textarea
            value={form.excerpt}
            onChange={(e) => update('excerpt', e.target.value)}
            rows={2}
            className={inputClass(errors.excerpt)}
          />
        </Field>

        <Field label="Story body" hint="One paragraph per line. Select text and click Bold to emphasize a word or lead-in phrase." error={errors.content}>
          <div className="flex items-center gap-1 mb-1.5">
            <button
              type="button"
              onClick={() => wrapSelection('content', '<strong>', '</strong>')}
              className="text-xs font-bold border border-line hover:border-text-faint w-7 h-7 rounded flex items-center justify-center transition-colors"
              title="Bold selected text"
            >
              B
            </button>
            <button
              type="button"
              onClick={() => wrapSelection('content', '<em>', '</em>')}
              className="text-xs italic border border-line hover:border-text-faint w-7 h-7 rounded flex items-center justify-center transition-colors"
              title="Italicize selected text"
            >
              i
            </button>
          </div>
          <textarea
            id="content-textarea"
            value={form.content}
            onChange={(e) => update('content', e.target.value)}
            rows={12}
            className={inputClass(errors.content) + ' font-mono text-sm leading-relaxed'}
            placeholder={'First paragraph...\n\nSecond paragraph...'}
          />
        </Field>

        <Field label="Tags" hint="Comma-separated, e.g. Kampala, Infrastructure, Traffic">
          <input
            type="text"
            value={form.tags}
            onChange={(e) => update('tags', e.target.value)}
            className={inputClass()}
          />
        </Field>

        <Field label="Image alt text" hint="A short description of the photo, for accessibility and search engines.">
          <input
            type="text"
            value={form.image_alt}
            onChange={(e) => update('image_alt', e.target.value)}
            className={inputClass()}
            placeholder="e.g. President Museveni addressing Parliament"
          />
        </Field>

        <Field label="Photo" hint="Upload a new photo, or choose one that is already on the site. JPG, PNG or WEBP. It is added to the story when you click Publish.">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="file"
              accept="image/*"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) {
                  attachPicture(file)
                } else {
                  setImageFile(null)
                  setImagePreviewUrl(null)
                }
              }}
              className="text-sm text-text-soft file:mr-3 file:py-2 file:px-3 file:rounded-md file:border file:border-line file:bg-paper-2 file:text-text file:text-xs file:cursor-pointer"
            />
            <button
              type="button"
              onClick={() => setShowLibrary(true)}
              className="text-xs border border-line hover:border-text-faint px-3 py-2 rounded-md transition-colors"
            >
              Choose from Media Library
            </button>
          </div>

          {form.library_image && (
            <div className="mt-3 flex items-center gap-3 border border-line rounded-md p-2.5">
              {libraryUrl && <img src={libraryUrl} alt="" className="w-20 h-14 object-cover rounded" />}
              <div className="min-w-0 flex-1">
                <div className="text-xs text-text-faint">From the Media Library</div>
                <div className="text-sm font-mono truncate">{form.library_image}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  update('library_image', '')
                  setLibraryUrl(null)
                }}
                className="text-xs text-text-faint hover:text-red transition-colors"
              >
                Remove
              </button>
            </div>
          )}

          {pictureBusy && <p className="mt-3 text-xs text-text-faint" role="status">Saving the photo with this draft…</p>}
          {pictureProblem && <p className="mt-3 text-xs text-amber" role="alert">{pictureProblem}</p>}

          {imagePreviewUrl && !form.image_storage_path && (
            <img src={imagePreviewUrl} alt="" className="mt-3 rounded-md max-h-48 object-cover" />
          )}

          {form.image_storage_path && (
            <div className="mt-3 border border-line rounded-md p-3" data-testid="attached-picture">
              <div className="text-xs text-text-faint mb-2">Attached photo. It is saved with this draft, so it is not lost when you save, submit for review or schedule. It goes onto the site when the story is published.</div>
              {storedPictureUrl || imagePreviewUrl ? (
                <img src={storedPictureUrl || imagePreviewUrl} alt="" className="rounded-md max-h-48 object-cover" />
              ) : (
                <p className="text-xs text-text-faint">A photo is attached (the preview is not available right now).</p>
              )}
              <button type="button" onClick={removeStoredPicture} className="mt-2 text-xs border border-line hover:border-red hover:text-red px-3 py-1.5 rounded-md transition-colors">
                Remove photo
              </button>
            </div>
          )}

          {isLive && draftSlug && !form.image_storage_path && !imageFile && !form.library_image && (
            <div className="mt-3 border border-line rounded-md p-3" data-testid="live-picture">
              <div className="text-xs text-text-faint mb-2">Current photo on the site. Leave it as it is to keep this photo, or choose another one above to replace it.</div>
              <LivePicture slug={draftSlug} />
            </div>
          )}

          {form.image_source_url && !imageFile && !form.library_image && (
            <div className="mt-3 border border-line rounded-md p-3" data-testid="auto-picture">
              <div className="text-xs text-text-faint mb-2">A free-licence picture was chosen automatically. It is added to the story when it is published, with the credit below.</div>
              <img src={form.image_source_url} alt="" referrerPolicy="no-referrer" className="rounded-md max-h-48 object-cover" />
              <button
                type="button"
                onClick={() => setForm((f) => ({ ...f, image_source_url: '', image_credit: '', image_credit_url: '', image_license: '', image_license_url: '', image_is_illustrative: false }))}
                className="mt-2 text-xs border border-line hover:border-red hover:text-red px-3 py-1.5 rounded-md transition-colors"
              >
                Remove this picture
              </button>
            </div>
          )}
        </Field>

        <ListItems
          items={form.list_items}
          onChange={(change) => setForm((f) => ({ ...f, list_items: change(f.list_items) }))}
          userId={user?.id}
          prepareImage={prepareImage}
          toBytes={base64ToBytes}
        />

        <details className="border border-line rounded-lg p-4" open={!!(form.image_credit || form.image_credit_url || form.image_license || form.image_is_illustrative || form.video_url) || undefined}>
          <summary className="text-sm font-medium cursor-pointer">More options: photo credit, video</summary>
          <div className="mt-4 space-y-4">
        <div className="border border-line rounded-lg p-4 space-y-3">
          <div className="text-sm font-medium">Photo credit</div>
          <p className="text-xs text-text-faint">Shown in small print under the photo. Always credit a photographer when the licence asks for it.</p>
          <input
            type="text"
            value={form.image_credit}
            onChange={(e) => update('image_credit', e.target.value)}
            maxLength={200}
            className={inputClass()}
            placeholder="e.g. Jane Doe / Wikimedia Commons"
            aria-label="Photo credit"
          />
          <div className="grid sm:grid-cols-2 gap-3">
            <input type="url" value={form.image_credit_url} onChange={(e) => update('image_credit_url', e.target.value)} className={inputClass()} placeholder="Link to the photo page (https://…)" aria-label="Photo credit link" />
            <input type="text" value={form.image_license} onChange={(e) => update('image_license', e.target.value)} maxLength={60} className={inputClass()} placeholder="Licence, e.g. CC BY 4.0" aria-label="Photo licence" />
          </div>
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="checkbox" checked={!!form.image_is_illustrative} onChange={(e) => update('image_is_illustrative', e.target.checked)} className="mt-1 accent-red" />
            <span>
              Illustrative image
              <span className="block text-xs text-text-faint">Tick this when the picture is a general illustration and does not show the actual event. The site says so under the photo.</span>
            </span>
          </label>
        </div>

        <Field
          label="Video (optional)"
          hint="Paste a YouTube link — either an existing video, or one you've uploaded to your own channel (Unlisted is fine). The photo stays as the lead image, and this plays right below it — both show, not one or the other."
        >
          <input
            type="text"
            value={form.video_url}
            onChange={(e) => update('video_url', e.target.value)}
            className={inputClass()}
            placeholder="https://youtube.com/watch?v=..."
          />
        </Field>
          </div>
        </details>
      </div>

      {!isLive && (
        <div className="mt-8 border border-line rounded-lg p-4">
          <div className="text-sm font-medium mb-2">Where should this go?</div>
          <PublicationDestinations value={destinations} onChange={setDestinations} disabled={publishing} />
          <p className="text-xs text-text-faint mt-2">
            {isAutomated
              ? 'This is an automatic story, so by default it goes to the website only. Tick a channel if you also want it posted there.'
              : 'Everything is ticked by default. Untick a channel to keep this story off it, for example when adding an older story to the website.'}
          </p>
        </div>
      )}

      <div className="flex items-center gap-3 mt-8">
        <button
          onClick={() => setPreview(true)}
          className="text-sm border border-line hover:border-text-faint px-4 py-2 rounded-md transition-colors"
        >
          Preview
        </button>
        <button
          onClick={() => saveDraft('draft')}
          disabled={saving}
          className="text-sm border border-line hover:border-text-faint px-4 py-2 rounded-md transition-colors disabled:opacity-50"
        >
          Save draft
        </button>
        <button
          onClick={async () => {
            const draftId = await saveDraft('submitted')
            if (draftId) navigate('/drafts')
          }}
          disabled={saving}
          className="text-sm bg-amber hover:bg-amber/90 text-white px-4 py-2 rounded-md transition-colors disabled:opacity-50"
        >
          Submit for review
        </button>
        <button
          onClick={handlePublish}
          disabled={saving || publishing}
          className="text-sm bg-red hover:bg-red/90 text-white px-4 py-2 rounded-md transition-colors disabled:opacity-50 ml-auto"
        >
          {publishing ? 'Publishing…' : isLive ? 'Update live story' : 'Publish'}
        </button>
        {isLive && (
          <button
            onClick={handleDelete}
            disabled={deleting}
            className="text-sm border border-red/40 text-red hover:bg-red/10 px-4 py-2 rounded-md transition-colors disabled:opacity-50"
          >
            {deleting ? 'Removing…' : 'Remove from site'}
          </button>
        )}
      </div>

      {preview && <PreviewModal form={form} onClose={() => setPreview(false)} />}
      {showLibrary && (
        <LibraryPicker
          onClose={() => setShowLibrary(false)}
          onPick={(img) => {
            clearAutoPicture()
            removeStoredPicture()
            update('library_image', img.name)
            setLibraryUrl(img.url)
            setImageFile(null) // a library choice replaces any upload
            setImagePreviewUrl(null)
            setShowLibrary(false)
          }}
        />
      )}
    </div>
  )
}

function Field({ label, hint, error, children }) {
  return (
    <div>
      <label className="block text-xs text-text-faint mb-1.5">{label}</label>
      {children}
      {hint && !error && <p className="text-xs text-text-faint mt-1">{hint}</p>}
      {error && <p className="text-xs text-red mt-1">{error}</p>}
    </div>
  )
}

function inputClass(error) {
  return `w-full bg-paper border rounded-md px-3 py-2 text-sm outline-none transition-colors ${
    error ? 'border-red' : 'border-line focus:border-red'
  }`
}

function Toggle({ label, checked, onChange }) {
  return (
    <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="w-4 h-4 accent-red"
      />
      {label}
    </label>
  )
}

function LibraryPicker({ onPick, onClose }) {
  const [images, setImages] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')

  useEffect(() => {
    async function load() {
      const { data, error } = await supabase.functions.invoke('list-media', {})
      if (error || data?.error) {
        setError(data?.error || error?.message || 'Could not load the Media Library.')
      } else {
        setImages(data.images || [])
      }
      setLoading(false)
    }
    load()
  }, [])

  const shown = images.filter((img) => img.name.toLowerCase().includes(search.toLowerCase()))

  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50" onClick={onClose}>
      <div
        className="bg-ink border border-line rounded-lg max-w-3xl w-full max-h-[85vh] overflow-y-auto p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display text-2xl">Media Library</h2>
          <button type="button" onClick={onClose} className="text-text-faint hover:text-text text-sm">
            Close
          </button>
        </div>

        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by file name…"
          className="w-full bg-paper border border-line rounded-md px-3 py-2 text-sm outline-none focus:border-red transition-colors mb-4"
        />

        {error && (
          <div className="mb-4 text-sm bg-red/10 border border-red/20 text-red rounded-md px-3 py-2">{error}</div>
        )}

        {loading ? (
          <p className="text-text-faint text-sm">Loading…</p>
        ) : shown.length === 0 ? (
          <p className="text-text-soft text-sm">No photos found.</p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {shown.map((img) => (
              <button
                type="button"
                key={img.name}
                onClick={() => onPick(img)}
                className="text-left border border-line hover:border-red rounded-lg overflow-hidden transition-colors"
              >
                <img src={img.url} alt={img.name} loading="lazy" className="w-full h-24 object-cover bg-paper-2" />
                <div className="p-2 text-[11px] font-mono truncate">{img.name}</div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function PreviewModal({ form, onClose }) {
  const authorName = form.author_type === 'newsdesk' ? 'King Musah Media News Desk' : form.author_name || '—'
  const paragraphs = form.content.split('\n').filter((p) => p.trim())

  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-6 z-50" onClick={onClose}>
      <div
        className="bg-ink border border-line rounded-lg max-w-2xl w-full max-h-[85vh] overflow-y-auto p-8"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-start mb-6">
          <span className="inline-block bg-red text-white text-[11px] font-bold uppercase tracking-wide px-2.5 py-1 rounded">
            {form.category || 'news'}
          </span>
          <button onClick={onClose} className="text-text-faint hover:text-text text-sm">
            Close
          </button>
        </div>
        <h1 className="font-display text-4xl mb-3 leading-tight">{form.title || 'Untitled story'}</h1>
        <div className="text-xs text-text-faint mb-6 font-mono">
          {authorName} · {form.language === 'lg' ? 'Luganda' : 'English'}
          {form.breaking && ' · BREAKING'}
        </div>
        <div className="space-y-4 text-[15px] leading-relaxed text-text-soft">
          {paragraphs.length ? (
            paragraphs.map((p, i) => <p key={i}>{p}</p>)
          ) : (
            <p className="text-text-faint italic">No story body yet.</p>
          )}
        </div>
      </div>
    </div>
  )
}
