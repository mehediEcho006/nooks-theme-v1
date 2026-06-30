import { basename, resolve, extname, relative } from 'path'
import {
  copyFileSync, mkdirSync, rmSync, existsSync,
  readdirSync, readFileSync, writeFileSync,
} from 'fs'
import { fileURLToPath } from 'url'
import chokidar from 'chokidar'

const root = fileURLToPath(new URL('..', import.meta.url))
const SRC = resolve(root, 'src')
const ASSETS = resolve(root, 'assets')
const MANIFEST = resolve(root, '.sync-manifest.json')

// Any file with one of these extensions, anywhere under src/,
// is copied flat into assets/ keeping its own filename.
const EXTS = new Set(['.css', '.js', '.svg'])
const watch = process.argv.includes('--watch')

mkdirSync(ASSETS, { recursive: true })

// --- "owned" = the set of asset filenames this sync has produced. Persisted so
// we can tell our own files apart from hand-placed assets across restarts. ---
const owned = new Set(loadManifest())

function loadManifest() {
  try { return JSON.parse(readFileSync(MANIFEST, 'utf8')) } catch { return [] }
}
function saveManifest() {
  writeFileSync(MANIFEST, JSON.stringify([...owned].sort(), null, 2) + '\n')
}

const wanted = file => EXTS.has(extname(file))
const dest = name => resolve(ASSETS, name)
const sameContent = (a, b) => {
  try { return readFileSync(a).equals(readFileSync(b)) } catch { return false }
}

// All source files (recursive) that flatten to a given asset name.
function sourcesFor(name) {
  return walk(SRC).filter(f => wanted(f) && basename(f) === name)
}
function walk(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const full = resolve(dir, e.name)
    return e.isDirectory() ? walk(full) : [full]
  })
}

function write(file) {
  const name = basename(file)
  copyFileSync(file, dest(name))
  if (!owned.has(name)) { owned.add(name); saveManifest() }
  console.log(`copied  ${name}`)
}

function onUpsert(file) {
  if (!wanted(file)) return
  const name = basename(file)

  // Already byte-identical in assets/ — nothing to do. Adopt it if the sync
  // didn't already know it owned it (e.g. first run, or a lost manifest).
  if (existsSync(dest(name)) && sameContent(file, dest(name))) {
    if (!owned.has(name)) { owned.add(name); saveManifest() }
    return
  }

  // Collision A: another source file also flattens to this name.
  const dupes = sourcesFor(name).filter(f => f !== file)
  if (dupes.length) {
    console.warn(`⚠ name clash: assets/${name} is produced by multiple source files:`)
    ;[file, ...dupes].forEach(f => console.warn(`    src/${relative(SRC, f)}`))
    console.warn(`  Rename one — assets/ is flat, only one can win.`)
  }

  // Collision B: an asset with this name already exists, has different content,
  // and the sync didn't create it (a hand-placed file). Don't clobber it.
  if (existsSync(dest(name)) && !owned.has(name)) {
    console.warn(`⚠ refusing to overwrite assets/${name} — it already exists with different content and was not created by the sync.`)
    console.warn(`  Rename your source file, or delete assets/${name} if you want src/ to own it.`)
    return
  }

  write(file)
}

function onRemove(file) {
  if (!wanted(file)) return
  const name = basename(file)

  // A file with this basename still exists elsewhere in src (e.g. you moved it).
  // Keep the asset alive by copying from the survivor instead of deleting.
  const survivors = sourcesFor(name)
  if (survivors.length) { write(survivors[0]); return }

  // Genuinely gone — only remove the asset if the sync owns it.
  if (owned.has(name) && existsSync(dest(name))) {
    rmSync(dest(name))
    owned.delete(name)
    saveManifest()
    console.log(`removed ${name}`)
  }
}

const watcher = chokidar.watch(SRC, { persistent: watch })

watcher
  .on('add', onUpsert)
  .on('change', onUpsert)
  .on('unlink', onRemove)
  .on('ready', () => {
    if (watch) console.log('watching src/ for changes…')
    else watcher.close()
  })
