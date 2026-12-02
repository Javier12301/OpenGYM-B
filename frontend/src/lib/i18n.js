// Tiny dependency-free i18n. English source strings are the keys; locale files in
// src/locales/ map them to translations and are lazy-loaded (Vite code-splits each
// import.meta.glob entry), so the initial bundle stays English-only.
// Exercise instructions come from separately generated packs in src/instr/ (one per
// language, from the upstream dataset) — also lazy-loaded on language switch.
import { useSyncExternalStore } from 'react'

// UI languages. English is the source language and has no locale file — `t()` falls through to
// the key itself. Ten other languages were carried here and were dropped: they were machine
// translations nobody was maintaining, and a half-translated screen reads worse than an English
// one. Adding a language back is a file in src/locales/ plus an entry here; `import.meta.glob`
// finds it with no other registration.
export const LANGS = { en: 'English', es: 'Español' }
export const INSTR_LANGS = ['en', 'es']
const DATE_LOCALES = { en: 'en-GB', es: 'es-ES' }

const localePacks = import.meta.glob('../locales/*.js')
const instrPacks = import.meta.glob('../instr/*.js')
const namePacks = import.meta.glob('../exnames/*.js')

let lang = 'en'
let dict = {}
let instr = null            // { exId: [steps] } for the current language, null = English
let names = null            // { exId: name } for the current language, null = English
let version = 0
const subs = new Set()
const notify = () => { version++; subs.forEach(f => f()) }

export const getLang = () => lang
export const dateLocale = () => DATE_LOCALES[lang] || 'en-GB'

// Translate a source string; {0},{1}… are replaced with args (also on the English fallback).
export function t(s, ...args) {
  let v = dict[s] || s
  for (let i = 0; i < args.length; i++) v = v.replaceAll('{' + i + '}', args[i])
  return v
}
// Instructions for an exercise in the current language (English steps as fallback).
export const instrFor = ex => (instr && instr[ex.id]) || ex.st || []
/** An exercise's name for display, in the current language. Catalogue exercises only: a custom
 *  exercise keeps the name its owner typed. `ex.n` stays the English canonical name that the
 *  importers, exports and search keys are built on. */
export const exName = ex => {
  const n = (ex && !ex.custom && names && names[ex.id]) || (ex && ex.n) || ''
  return ex && ex.custom ? n : n.charAt(0).toUpperCase() + n.slice(1)
}

export async function setLang(l) {
  if (!LANGS[l]) l = 'en'
  if (l === lang && version > 0) return
  lang = l
  try {
    dict = l === 'en' ? {} : (await localePacks['../locales/' + l + '.js']()).default
    instr = l === 'en' || !INSTR_LANGS.includes(l) ? null : (await instrPacks['../instr/' + l + '.js']()).default
    names = namePacks['../exnames/' + l + '.js'] ? (await namePacks['../exnames/' + l + '.js']()).default : null
  } catch (e) { dict = {}; instr = null; names = null }
  notify()
}

// Re-renders the subscribing component (and its children) whenever the language changes.
export function useLang() {
  return useSyncExternalStore(fn => { subs.add(fn); return () => subs.delete(fn) }, () => version)
}
