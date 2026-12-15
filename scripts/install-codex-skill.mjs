#!/usr/bin/env node

import { cp, lstat, mkdir, mkdtemp, readdir, readlink, rename, rm, symlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SKILL_NAME = 'codex-dsh-supervisor'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'skills', SKILL_NAME)

function usage() {
  return [
    'Install the dsh-gate Codex supervisor skill into an explicit personal skill directory.',
    '',
    'Usage:',
    '  pnpm skill:install -- --target /absolute/path/to/skills [--force] [--link]',
    '',
    'The destination is <target>/codex-dsh-supervisor.',
    '--link uses a symlink to this checkout instead of a separate copy. Keep the checkout in place.',
    '--force replaces an existing install and preserves it outside the discoverable skills directory.',
  ].join('\n')
}

export function parseArgs(argv) {
  let target
  let force = false
  let link = false
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    if (argument === '--') continue
    if (argument === '--help') return { help: true, force }
    if (argument === '--link') {
      link = true
      continue
    }
    if (argument === '--force') {
      force = true
      continue
    }
    if (argument === '--target') {
      target = argv[++index]
      if (target === undefined) throw new Error('--target requires an absolute directory path')
      continue
    }
    throw new Error(`unknown argument ${argument}`)
  }
  if (target === undefined) throw new Error('--target is required; dsh-gate never guesses or writes a global skill directory')
  if (!target.startsWith('/')) throw new Error('--target must be an absolute directory path')
  return { help: false, force, link, target: resolve(target) }
}

export function backupDirectoryFor(target) {
  return join(dirname(target), 'skill-backups', SKILL_NAME)
}

/** Move backups created by older installers out of the discoverable skills root. */
export async function migrateLegacyBackups(target) {
  const entries = await readdir(target, { withFileTypes: true }).catch(error => {
    if (error?.code === 'ENOENT') return []
    throw error
  })
  const legacy = entries.filter(entry => (entry.isDirectory() || entry.isSymbolicLink()) && entry.name.startsWith(`${SKILL_NAME}.backup-`))
  if (legacy.length === 0) return []
  const backupDirectory = backupDirectoryFor(target)
  await mkdir(backupDirectory, { recursive: true, mode: 0o700 })
  const moved = []
  for (const entry of legacy) {
    let destination = join(backupDirectory, entry.name)
    if (await exists(destination)) destination = join(await mkdtemp(join(backupDirectory, 'legacy-')), entry.name)
    await rename(join(target, entry.name), destination)
    moved.push(destination)
  }
  return moved
}

async function exists(path) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write(`${usage()}\n`)
    return
  }
  await mkdir(options.target, { recursive: true })
  const destination = join(options.target, SKILL_NAME)
  if (destination === source) throw new Error('The source skills directory cannot be the install target')
  const installed = await exists(destination)
  if (options.link && installed && (await lstat(destination)).isSymbolicLink() && await readlink(destination) === source) {
    await migrateLegacyBackups(options.target)
    return
  }
  if (installed && !options.force) {
    throw new Error(`${destination} already exists; inspect it, then rerun with --force to preserve-and-replace it`)
  }
  const migrated = await migrateLegacyBackups(options.target)

  const stagingRoot = await mkdtemp(join(options.target, '.dsh-gate-skill-'))
  const staged = join(stagingRoot, SKILL_NAME)
  let backup
  try {
    if (options.link) await symlink(source, staged, 'dir')
    else await cp(source, staged, { recursive: true, errorOnExist: true })
    if (installed) {
      const backupDirectory = backupDirectoryFor(options.target)
      await mkdir(backupDirectory, { recursive: true, mode: 0o700 })
      backup = join(backupDirectory, `${SKILL_NAME}.backup-${new Date().toISOString().replace(/[:.]/g, '-')}`)
      await rename(destination, backup)
    }
    try {
      await rename(staged, destination)
    } catch (error) {
      if (backup !== undefined) await rename(backup, destination)
      throw error
    }
  } finally {
    await rm(stagingRoot, { recursive: true, force: true })
  }

  process.stdout.write(`Installed ${SKILL_NAME} at ${destination}\n`)
  if (backup !== undefined) process.stdout.write(`Previous install preserved at ${backup}\n`)
  if (migrated.length > 0) process.stdout.write(`Moved ${migrated.length} legacy backup(s) out of the discoverable skills directory.\n`)
  process.stdout.write('Restart Codex so the updated skill is discovered.\n')
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`[dsh-gate] skill install failed: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
