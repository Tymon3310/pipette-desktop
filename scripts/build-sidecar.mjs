#!/usr/bin/env node
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Builds the MCP sidecar (src-tauri/crates/pipette-mcp) for the host and
// puts it where tauri.conf.json's externalBin looks for it:
// src-tauri/binaries/pipette-mcp-<host triple>[.exe]. The app's build
// script (tauri-build) fails when that file is missing, so this runs before
// any cargo command that builds the app (dev, build, clippy, test).
//
// Usage: node scripts/build-sidecar.mjs [--debug | --stub] [--target <triple>]
//   (none)   release build
//   --debug  debug build (faster; for `pnpm dev`)
//   --stub   no build: writes an empty placeholder when the file is
//            missing, for jobs that only lint or test and never run or
//            bundle the sidecar
//   --target build for another target triple (a cross-compiled app, e.g.
//            x86_64-apple-darwin on an Apple silicon runner); the file is
//            named after that triple, as `tauri build --target` expects
// Plain JavaScript and Node's standard library only, so the Rust-only
// CI jobs run it without installing the pnpm packages.

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const srcTauri = join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri')
const args = process.argv.slice(2)
const targetIndex = args.indexOf('--target')
const target = targetIndex === -1 ? undefined : args[targetIndex + 1]
if (targetIndex !== -1 && (target === undefined || target.startsWith('--'))) {
  throw new Error('--target needs a target triple')
}
if (targetIndex !== -1) args.splice(targetIndex, 2)
const unknown = args.filter((arg) => arg !== '--debug' && arg !== '--stub')
if (unknown.length > 0) throw new Error(`unknown option: ${unknown.join(' ')}`)
const stub = args.includes('--stub')
const debug = args.includes('--debug')

function cargo(cargoArgs, options = {}) {
  return execFileSync('cargo', cargoArgs, { cwd: srcTauri, ...options })
}

const info = execFileSync('rustc', ['-vV'], { cwd: srcTauri, encoding: 'utf8' })
const hostLine = info.split('\n').find((line) => line.startsWith('host: '))
if (hostLine === undefined) throw new Error('rustc -vV printed no host triple')
const triple = target ?? hostLine.slice('host: '.length).trim()
const ext = triple.includes('windows') ? '.exe' : ''
const out = join(srcTauri, 'binaries', `pipette-mcp-${triple}${ext}`)
mkdirSync(dirname(out), { recursive: true })

if (stub) {
  if (!existsSync(out)) writeFileSync(out, '')
  console.log(`[build-sidecar] placeholder ${out}`)
} else {
  const profile = debug ? 'debug' : 'release'
  const cargoArgs = [
    'build',
    '-p',
    'pipette-mcp',
    ...(debug ? [] : ['--release']),
    ...(target === undefined ? [] : ['--target', target]),
  ]
  console.log(`[build-sidecar] cargo ${cargoArgs.join(' ')}`)
  cargo(cargoArgs, { stdio: 'inherit' })
  // The target directory cargo used: CARGO_TARGET_DIR or the configured one.
  const metadata = JSON.parse(cargo(['metadata', '--format-version', '1', '--no-deps'], { encoding: 'utf8' }))
  // A --target build lands in <target dir>/<triple>/<profile>.
  const built = join(metadata.target_directory, ...(target === undefined ? [] : [target]), profile)
  copyFileSync(join(built, `pipette-mcp${ext}`), out)
  console.log(`[build-sidecar] ${out}`)
}
