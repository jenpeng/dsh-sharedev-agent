/**
 * Companion plugin for the ShareDev agent preset.
 *
 * Why this exists: an agent preset is a DECLARATIVE row list and runs no code, so it cannot
 * notice that the bundle supplying its tools is missing — the agent would come up with its
 * persona and bash, but none of the `sharedev_*` tools or `/sd` it is meant to drive. This
 * small Host plugin closes that gap: it checks once per session whether `dsh-sharedev` is
 * installed and current, and TELLS the user what to do.
 *
 * It deliberately does NOT install anything on its own. Installing a bundle executes
 * third-party code in the Host process; that is the user's decision, never a background
 * side effect of picking an agent. The check reports facts and stops.
 *
 * Every verdict is one of four states, and the unknown ones stay unknown:
 *   installed-current · installed-outdated · missing · unverifiable
 * A network or registry failure reports `unverifiable` — never "outdated", because a check
 * that cannot reach GitHub has learned nothing about the installed version.
 *
 * @module dsh-sharedev-agent/guard
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

/** The bundle this preset drives, and where a fresh install comes from. */
export const TARGET_PACKAGE = 'dsh-sharedev'
export const INSTALL_SPEC = 'github:jenpeng/dsh-sharedev'
/** Raw manifest of the published repository; the only source a version comparison trusts. */
export const REMOTE_MANIFEST_URL = 'https://raw.githubusercontent.com/jenpeng/dsh-sharedev/main/package.json'

/**
 * Compare two `MAJOR.MINOR.PATCH` strings. A prerelease suffix sorts below its release,
 * matching semver closely enough for a "should I update" hint; anything unparsable yields
 * undefined so the caller reports "unverifiable" instead of guessing.
 * @param {string} a @param {string} b
 * @returns {number | undefined} negative when a < b, 0 when equal, positive when a > b.
 */
export function compareVersions(a, b) {
  const parse = (value) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(value || '').trim())
    if (!m) return undefined
    return { parts: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] }
  }
  const left = parse(a)
  const right = parse(b)
  if (!left || !right) return undefined
  for (let i = 0; i < 3; i += 1) {
    if (left.parts[i] !== right.parts[i]) return left.parts[i] - right.parts[i]
  }
  if (left.pre === right.pre) return 0
  if (left.pre === undefined) return 1
  if (right.pre === undefined) return -1
  return left.pre < right.pre ? -1 : 1
}

/**
 * The version a bundle reports from its own manifest on disk.
 * @param {string} packageDir absolute package directory
 * @returns {{ version?: string, error?: string }}
 */
export function readInstalledVersion(packageDir) {
  const file = path.join(packageDir, 'package.json')
  if (!existsSync(file)) return { error: `找不到 ${file}` }
  try {
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    return typeof manifest.version === 'string' ? { version: manifest.version } : { error: 'package.json 缺少 version' }
  } catch (error) {
    return { error: `读取失败: ${String(error?.message || error)}` }
  }
}

/**
 * Whether the bundle is installed in this profile, and where it lives.
 * `listBundles()` is the manager's own view, so a bundle disabled by a patch still counts as
 * installed — that distinction matters, because reinstalling cannot fix a disabled row.
 * @param {{ listBundles: () => Promise<any[]> }} pluginManager
 * @returns {Promise<{ installed: boolean, version?: string, enabled?: boolean, error?: string }>}
 */
export async function inspectInstall(pluginManager) {
  if (!pluginManager || typeof pluginManager.listBundles !== 'function') {
    return { installed: false, error: 'pluginManager 服务不可用，无法核对安装状态' }
  }
  let bundles
  try {
    bundles = await pluginManager.listBundles()
  } catch (error) {
    return { installed: false, error: `读取已装列表失败: ${String(error?.message || error)}` }
  }
  const rows = Array.isArray(bundles) ? bundles : []
  const hit = rows.find((row) => row && (row.name === TARGET_PACKAGE || row.packageName === TARGET_PACKAGE))
  if (!hit) return { installed: false }
  return {
    installed: true,
    version: typeof hit.version === 'string' ? hit.version : undefined,
    enabled: hit.enabled !== false,
  }
}

/**
 * The published version, or an explicit failure. Never invents a version.
 * @param {typeof fetch} fetchImpl @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ version?: string, error?: string }>}
 */
export async function fetchRemoteVersion(fetchImpl, options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 8000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(REMOTE_MANIFEST_URL, { signal: controller.signal, headers: { accept: 'application/json' } })
    if (!response.ok) return { error: `HTTP ${response.status}` }
    const manifest = await response.json()
    return typeof manifest.version === 'string' ? { version: manifest.version } : { error: '远端 package.json 缺少 version' }
  } catch (error) {
    const reason = error?.name === 'AbortError' ? `超时 ${timeoutMs}ms` : String(error?.message || error)
    return { error: reason }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Combine both reads into one verdict plus the sentence a person reads.
 * @param {{ installed: boolean, version?: string, enabled?: boolean, error?: string }} install
 * @param {{ version?: string, error?: string }} remote
 * @returns {{ state: 'installed-current'|'installed-outdated'|'missing'|'unverifiable', message: string, advice?: string }}
 */
export function judge(install, remote) {
  if (install.error) {
    return { state: 'unverifiable', message: `无法核对安装状态：${install.error}`, advice: '先确认插件管理器可用，再重试。' }
  }
  if (!install.installed) {
    return {
      state: 'missing',
      message: `当前 profile 未安装 ${TARGET_PACKAGE}。本 agent 依赖它提供 sharedev_* 工具与 /sd 命令，缺它时只剩通用工具。`,
      advice: `安装命令：plugin_manager install_bundle target=${INSTALL_SPEC}`,
    }
  }
  if (remote.error) {
    return {
      state: 'unverifiable',
      message: `已安装 ${TARGET_PACKAGE}${install.version ? ` ${install.version}` : ''}，但无法查询远端版本：${remote.error}`,
      advice: `如需更新，可手动执行：plugin_manager install_bundle target=${INSTALL_SPEC}`,
    }
  }
  const order = compareVersions(install.version, remote.version)
  if (order === undefined) {
    return {
      state: 'unverifiable',
      message: `版本号无法比较（本地 ${install.version ?? '未知'}，远端 ${remote.version}）`,
      advice: `如需更新，可手动执行：plugin_manager install_bundle target=${INSTALL_SPEC}`,
    }
  }
  if (order < 0) {
    return {
      state: 'installed-outdated',
      message: `已安装 ${TARGET_PACKAGE} ${install.version}，远端为 ${remote.version}。`,
      advice: `更新命令：plugin_manager install_bundle target=${INSTALL_SPEC}`,
    }
  }
  const suffix = install.enabled === false ? '（注意：该 bundle 当前被禁用，重新安装不会解除禁用）' : ''
  return { state: 'installed-current', message: `已安装 ${TARGET_PACKAGE} ${install.version}，与远端一致。${suffix}` }
}
