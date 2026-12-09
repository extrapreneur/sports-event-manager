import {
  execFileSync,
  spawnSync,
  type SpawnSyncOptionsWithStringEncoding,
} from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

// B45: Windows cannot execute a .sh file directly, so go through bash there.
// Everywhere else run the script itself, as the workflows do, so the exec bit
// and the shebang stay covered by the tests.
export function runScript(
  script: string,
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding
) {
  if (process.platform === 'win32') return spawnSync(windowsBash(), [script, ...args], options)
  return spawnSync(script, args, options)
}

let cachedBash: string | undefined

// A bare `bash` is not enough on Windows: from PowerShell it resolves to the
// WSL launcher in WindowsApps, which cannot run a C:\ path, and Git's own bin
// folder is usually not on PATH. git.exe always is, and `git --exec-path`
// (<git>/mingw64/libexec/git-core) leads to Git Bash at <git>/bin/bash.exe.
function windowsBash(): string {
  if (cachedBash) return cachedBash
  cachedBash = 'bash'
  try {
    const execPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim()
    const gitBash = path.resolve(execPath, '..', '..', '..', 'bin', 'bash.exe')
    if (existsSync(gitBash)) cachedBash = gitBash
  } catch {
    // No git on PATH: keep plain `bash`, which works when run from Git Bash.
  }
  return cachedBash
}
