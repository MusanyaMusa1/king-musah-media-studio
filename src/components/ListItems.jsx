import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabaseClient'

const BUCKET = 'draft-pictures'
const SITE = 'https://kmvtechug.app/media'
const box = 'w-full bg-paper border border-line rounded-md px-3 py-2 text-sm outline-none focus:border-red'
const newKey = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

function Picture({ path, site }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    let current = true
    setUrl(null)
    if (path) supabase.storage.from(BUCKET).createSignedUrl(path, 3600).then(({ data }) => current && setUrl(data?.signedUrl || null))
    return () => { current = false }
  }, [path])
  const src = url || (site ? `${SITE}/${site}` : null)
  return src ? <img src={src} alt="" className="rounded-md max-h-40 object-cover" /> : null
}

// Items of a list story (for example a top 10): each has a heading, a picture or video, and a short explanation.
export default function ListItems({ items, onChange, userId, prepareImage, toBytes }) {
  const [busy, setBusy] = useState(null)
  const [problem, setProblem] = useState('')

  // "onChange" takes a function, so an upload that finishes late does not undo typing done in the meantime.
  const set = (key, changes) => onChange((list) => list.map((it) => (it.key === key ? { ...it, ...changes } : it)))
  const move = (i, step) => onChange((list) => {
    const next = [...list]
    const j = i + step
    if (j < 0 || j >= next.length) return list
    ;[next[i], next[j]] = [next[j], next[i]]
    return next
  })

  async function upload(key, file) {
    if (!file) return
    setBusy(key)
    setProblem('')
    try {
      const prepared = await prepareImage(file)
      const ext = prepared.ext === 'jpeg' ? 'jpg' : prepared.ext
      if (!['jpg', 'png', 'webp'].includes(ext)) throw new Error('please use a JPG, PNG or WEBP photo')
      const path = `${userId}/list-${newKey()}.${ext}`
      const type = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`
      const { error } = await supabase.storage.from(BUCKET).upload(path, new Blob([toBytes(prepared.base64)], { type }), { contentType: type })
      if (error) throw error
      set(key, { image_path: path, image: '' })
    } catch (err) {
      setProblem(`That photo was not saved: ${err?.message || 'upload error'}`)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="border border-line rounded-lg p-4 space-y-4">
      <div className="text-sm font-medium">List items (optional)</div>
      <p className="text-xs text-text-faint">For top-10 and picture stories. Write the introduction in the story body, then add one item at a time. Type the number in the heading if it is a ranking.</p>
      {items.map((it, i) => (
        <div key={it.key} className="border border-line rounded-md p-3 space-y-2">
          <div className="flex items-center gap-3 text-xs">
            <span className="font-medium">Item {i + 1}</span>
            <button type="button" onClick={() => move(i, -1)} disabled={i === 0}>Move up</button>
            <button type="button" onClick={() => move(i, 1)} disabled={i === items.length - 1}>Move down</button>
            <button type="button" className="text-red ml-auto" onClick={() => window.confirm('Remove this item?') && onChange((list) => list.filter((x) => x.key !== it.key))}>Remove</button>
          </div>
          <input className={box} value={it.heading || ''} maxLength={150} placeholder="Heading, e.g. 1. Artist name" onChange={(e) => set(it.key, { heading: e.target.value })} />
          <Picture path={it.image_path} site={it.image} />
          <input type="file" accept="image/jpeg,image/png,image/webp" className="text-sm" disabled={busy !== null} onChange={(e) => upload(it.key, e.target.files?.[0])} />
          {busy === it.key && <p className="text-xs">Saving photo…</p>}
          <input className={box} value={it.credit || ''} maxLength={200} placeholder="Photo credit" onChange={(e) => set(it.key, { credit: e.target.value })} />
          <input className={box} value={it.video_url || ''} placeholder="Or a YouTube link" onChange={(e) => set(it.key, { video_url: e.target.value })} />
          <textarea className={box} rows={3} value={it.text || ''} placeholder="Short explanation" onChange={(e) => set(it.key, { text: e.target.value })} />
        </div>
      ))}
      {problem && <p className="text-xs text-red">{problem}</p>}
      <button type="button" className="border border-line rounded-md px-3 py-2 text-sm" disabled={items.length >= 20} onClick={() => onChange((list) => [...list, { key: newKey() }])}>Add item</button>
    </div>
  )
}
