import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * Query systemd-timesyncd / timedatectl for whether the system clock is NTP-synchronized.
 * Returns `null` when unavailable (e.g. non-systemd dev/CI environments) so callers
 * can fail open rather than blocking or degrading where timedatectl does not exist.
 */
export async function isClockNtpSynchronized(timeoutMs: number = 2_000): Promise<boolean | null> {
  try {
    const { stdout } = await execFileAsync(
      'timedatectl',
      ['show', '-p', 'NTPSynchronized', '--value'],
      { timeout: timeoutMs },
    )
    const value = stdout.trim()
    if (value === 'yes') return true
    if (value === 'no') return false
    return null
  }
  catch {
    return null
  }
}

export interface WaitForClockOptions {
  /** Override the NTP sync probe (primarily for tests). */
  checkNtp?: () => Promise<boolean | null>
}

/**
 * Wait until the system clock is plausible (year >= 2024) and, when timedatectl
 * reports sync status, NTP-synchronized.
 * The Pod can boot with its clock reset to ~2010/2023 or stuck at a stale saved
 * timestamp from days ago before NTP syncs. Schedulers must not start until the
 * clock is valid or cron jobs fire at wrong times.
 */
export async function waitForValidSystemDate(
  maxAttempts: number = 24,
  intervalMs: number = 5_000,
  signal?: AbortSignal,
  options?: WaitForClockOptions,
): Promise<void> {
  const MIN_VALID_YEAR = 2024
  const checkNtp = options?.checkNtp ?? isClockNtpSynchronized
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    signal?.throwIfAborted()
    const now = new Date()
    const yearValid = now.getFullYear() >= MIN_VALID_YEAR
    if (yearValid) {
      const ntpSynced = await checkNtp()
      if (ntpSynced !== false) return
      console.warn(
        `System clock is not NTP-synchronized (${now.toISOString()}), waiting for NTP sync...`,
        `(${attempt + 1}/${maxAttempts})`
      )
    }
    else {
      console.warn(
        `System clock is invalid (${now.toISOString()}), waiting for NTP sync...`,
        `(${attempt + 1}/${maxAttempts})`
      )
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', cancel)
        resolve()
      }, intervalMs)
      const cancel = () => {
        clearTimeout(timer)
        reject(new Error('Scheduler startup cancelled'))
      }
      signal?.addEventListener('abort', cancel, { once: true })
    })
  }
  console.error(
    'System clock never synced after waiting — proceeding anyway.',
    'Scheduled jobs may fire at incorrect times.'
  )
}
