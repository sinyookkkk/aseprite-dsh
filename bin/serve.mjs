#!/usr/bin/env node
/**
 * stdio launcher for the pebbly MCP server.
 *
 * Why this exists: the server is started as `npx -y @pebbly/aseprite-ai-artist
 * serve`, and on Windows that is not one process but a chain — `cmd.exe` (the
 * npx shim) → `node npx-cli.js` → `cmd.exe` → `node cli.js serve` → bridge. The
 * MCP client terminates only the child it spawned, and Windows TerminateProcess
 * does not run any exit handler in that child, so every process below it is
 * orphaned and keeps Aseprite's bridge ports open.
 *
 * This launcher is what the client spawns *instead of* npx. The client kills its
 * direct child — the `cmd.exe` from the patch — and the launcher survives, so it
 * can clean up:
 *
 *   1. It lists its own descendants and kills them oldest-first, so the process
 *      that spawns the bridge dies before the bridge does and cannot replace
 *      it. Killing by hand matters at all because upstream spawns the bridge
 *      with `detached: true` so it outlives the server; `taskkill /T` alone
 *      races that spawn and leaves the bridge behind.
 *   2. It also kills any bridge whose parent process no longer exists, because
 *      one can already be orphaned to a server generation that died on its own
 *      — DSH closes the old server's stdin on every reload, and that server
 *      exits leaving its bridge behind. No descendant walk reaches such a
 *      bridge; a dead parent identifies it exactly, without touching a bridge
 *      a live server elsewhere is still using.
 *   3. It repeats both, re-listing each time, to catch anything created in the
 *      gap between a listing and its kills, and it sweeps once after startup so
 *      that a generation killed before its own sweep is still cleaned up.
 *   4. It exits with the server's code, or once the tree is gone if the parent
 *      vanished without warning.
 *
 * The result: uninstalling the bundle stops the server chain and frees the
 * bridge ports within a few seconds, instead of leaving node processes behind.
 *
 * It also exits with the server's own code and turns SIGTERM/SIGINT into the
 * same tree kill, so a graceful shutdown is just as clean.
 *
 * The upstream command is fixed to the version the bundle pins. Override it
 * with `ASEPRITE_DSH_SERVER_COMMAND` (full command line) when testing a
 * different build; nothing else about the launch is configurable on purpose.
 */
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'

/** Command line this launcher runs. Pinned to the bundled upstream version. */
export const DEFAULT_COMMAND = 'npx -y @pebbly/aseprite-ai-artist@0.8.4 serve'
/** How often the launcher checks that its parent is still alive, in ms. */
export const PARENT_POLL_MS = 1000
/** Wait between shutdown sweeps, in ms. */
export const SWEEP_GAP_MS = 350
/** How many shutdown sweeps to run, re-listing the tree each time. */
export const SHUTDOWN_ROUNDS = 3
/** Delay before the one-shot startup sweep for orphaned bridges, in ms. */
export const STARTUP_SWEEP_DELAY_MS = 4000

const command = process.env.ASEPRITE_DSH_SERVER_COMMAND ?? DEFAULT_COMMAND
const parentPid = process.ppid
const isWindows = process.platform === 'win32'

let child
let shuttingDown = false
let watchdog

/** Append a diagnostic line when ASEPRITE_DSH_LAUNCHER_LOG names a file. */
function trace(message) {
  const file = process.env.ASEPRITE_DSH_LAUNCHER_LOG
  if (!file) return
  try {
    appendFileSync(file, `${new Date().toISOString()} [${process.pid}] ${message}\n`)
  } catch {
    // Tracing must never take the launcher down.
  }
}

/** Run a command for its side effect, ignoring every failure. */
function quietly(file, args) {
  try {
    execFileSync(file, args, { stdio: 'ignore', windowsHide: true })
  } catch {
    // Killing something that already exited is a success for our purposes.
  }
}

/**
 * What a sweep should kill, from Windows itself: the launcher's own descendants
 * and every bridge process whose parent no longer exists.
 *
 * The second list exists because the bridge is spawned `detached` by whichever
 * server *generation* happens to be running, and generations do die on their
 * own: when DSH reloads the MCP row it closes the old server's stdin, that
 * server exits, and its bridge stays. Such a bridge is parented to a dead pid,
 * so a descendant walk from any newer launcher can never reach it — yet it
 * still holds the plugin and control ports. A dead parent is a precise garbage
 * test, so this reaches every generation's leftovers without touching a bridge
 * that a live server (another DSH window) is still using.
 */
export function sweepTargets(rootPid) {
  const script = [
    '$ErrorActionPreference = "SilentlyContinue"',
    '$all = Get-CimInstance Win32_Process',
    '$ids = @{}',
    'foreach ($p in $all) { $ids[[int]$p.ProcessId] = $true }',
    'function Get-Kids([int]$Parent) {',
    `  Get-CimInstance Win32_Process -Filter "ParentProcessId=$Parent" | ForEach-Object {`,
    '    Get-Kids $_.ProcessId',
    '    $_.ProcessId',
    '  }',
    '}',
    `$tree = ${Number.isInteger(rootPid) ? `(Get-Kids ${rootPid}) -join ','` : "''"}`,
    '$orphans = ($all | Where-Object {',
    "  $_.Name -eq 'node.exe' -and $_.CommandLine -match 'aseprite-ai-artist' -and",
    "  $_.CommandLine -match 'bridge' -and -not $ids.ContainsKey([int]$_.ParentProcessId)",
    "} | ForEach-Object { $_.ProcessId }) -join ','",
    '"tree=$tree;orphans=$orphans"',
  ].join('\n')
  const empty = { tree: [], orphans: [] }
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 },
    )
    const field = (text, name) => {
      const match = new RegExp(`${name}=([^;]*)`).exec(text)
      return (match?.[1] ?? '')
        .split(',')
        .map((value) => Number.parseInt(value, 10))
        .filter((value) => Number.isInteger(value) && value > 0)
    }
    return { tree: field(out, 'tree'), orphans: field(out, 'orphans') }
  } catch {
    return empty
  }
}

/**
 * One sweep: kill the whole chain, oldest process first.
 *
 * The order is the point. `sweepTargets` reports tree leaves first, and killing
 * a leaf first is a mistake here: the server notices its bridge died and spawns
 * a replacement before we get around to killing the server itself, so a process
 * appears that no earlier listing knows about. Killing ancestors first removes
 * the spawner before its children, so a re-spawn can only come from a process
 * this sweep already destroyed.
 */
function sweep() {
  if (!isWindows) {
    const rootPid = child?.pid
    if (!Number.isInteger(rootPid)) return
    trace(`sweep root=${rootPid} group`)
    // One `detached` spawn puts the chain in its own process group.
    try {
      process.kill(-rootPid, 'SIGKILL')
    } catch {
      try {
        child.kill('SIGKILL')
      } catch {
        // Already gone.
      }
    }
    return
  }
  const rootPid = child?.pid
  const { tree, orphans } = sweepTargets(rootPid)
  trace(`sweep root=${rootPid} tree=[${tree.join(',')}] orphans=[${orphans.join(',')}]`)
  for (const pid of [...tree].reverse()) quietly('taskkill', ['/PID', String(pid), '/F'])
  for (const pid of orphans) quietly('taskkill', ['/PID', String(pid), '/F'])
  if (Number.isInteger(rootPid)) quietly('taskkill', ['/PID', String(rootPid), '/T', '/F'])
}

/**
 * Kill bridges left behind by a server generation that no longer exists.
 *
 * Runs once at startup, after the server is up: a crash or a hard kill can take
 * a launcher down before its own sweep runs, and nothing else would ever reap
 * the bridge that generation left.
 */
function killStaleBridges() {
  if (!isWindows) return
  const { orphans } = sweepTargets()
  if (orphans.length === 0) return
  trace(`startup sweep orphans=[${orphans.join(',')}]`)
  for (const pid of orphans) quietly('taskkill', ['/PID', String(pid), '/F'])
}

function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  clearInterval(watchdog)
  trace(`shutdown code=${code} child=${child?.pid}`)
  // Repeated sweeps, because a process can be created in the milliseconds
  // between a listing and the kill that follows it. Each round re-lists.
  let round = 0
  const next = () => {
    sweep()
    round += 1
    if (round < SHUTDOWN_ROUNDS) {
      setTimeout(next, SWEEP_GAP_MS)
      return
    }
    setTimeout(() => process.exit(code), isWindows ? 200 : 50)
  }
  next()
}

/** True while the process that spawned this launcher still exists. */
function parentAlive() {
  // POSIX re-parents orphans to init, which is alive but is not our parent.
  if (process.ppid !== parentPid) return false
  if (!Number.isInteger(parentPid) || parentPid <= 0) return true
  try {
    process.kill(parentPid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to another user: still alive.
    return error.code === 'EPERM'
  }
}

process.stderr.write(`aseprite-dsh launcher: starting "${command}" (parent ${parentPid})\n`)
trace(`start parent=${parentPid} platform=${process.platform}`)

// A process group of its own on POSIX, so shutdown can kill the whole chain;
// on Windows the group is irrelevant and `taskkill /T` does the work.
child = spawn(command, { stdio: 'inherit', shell: true, windowsHide: true, detached: !isWindows })

child.on('error', (error) => {
  process.stderr.write(`aseprite-dsh launcher: could not start the server: ${String(error)}\n`)
  shutdown(1)
})

// Late enough that this generation's own bridge exists and is left alone
// (its parent is alive), early enough to free the ports before the next launch.
setTimeout(killStaleBridges, STARTUP_SWEEP_DELAY_MS).unref()

child.on('exit', (code, signal) => {
  // Not `process.exit`: an earlier generation's bridge may have outlived its
  // server this very moment, and this is the only process left to notice.
  trace(`child exit code=${code} signal=${signal} shuttingDown=${shuttingDown}`)
  if (signal !== null) process.stderr.write(`aseprite-dsh launcher: server died on ${signal}\n`)
  shutdown(signal === null ? (code ?? 0) : 1)
})

watchdog = setInterval(() => {
  const alive = parentAlive()
  trace(`watchdog parent=${parentPid} ppid=${process.ppid} alive=${alive}`)
  if (alive) return
  process.stderr.write('aseprite-dsh launcher: parent gone, stopping the server tree\n')
  shutdown(0)
}, PARENT_POLL_MS)

process.on('SIGTERM', () => shutdown(0))
process.on('SIGINT', () => shutdown(0))
