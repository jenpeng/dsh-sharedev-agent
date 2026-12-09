/**
 * Tests for the guard's verdict logic.
 *
 * These run without a Host: every input (installed list, remote manifest, version strings) is
 * injected, so the four states are exercised for real instead of only existing in source.
 *
 * Run: node test/guard.test.mjs
 */
import assert from 'node:assert/strict'
import { compareVersions, judge, inspectInstall, fetchRemoteVersion, TARGET_PACKAGE, INSTALL_SPEC } from '../lib/guard.js'

let failures = 0
const cases = []
const test = (name, fn) => cases.push({ name, fn })

test('version comparison follows semver for the shapes this package uses', () => {
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0)
  assert.ok(compareVersions('1.0.0', '1.0.1') < 0)
  assert.ok(compareVersions('1.2.0', '1.10.0') < 0, '数值比较而非字典序')
  assert.ok(compareVersions('2.0.0', '1.99.99') > 0)
  assert.ok(compareVersions('1.0.0-beta.1', '1.0.0') < 0, '预发布低于正式版')
  // 无法解析时返回 undefined —— 调用方据此报 unverifiable，而不是猜
  assert.equal(compareVersions('1.0', '1.0.0'), undefined)
  assert.equal(compareVersions('', '1.0.0'), undefined)
  assert.equal(compareVersions('v1.0.0', '1.0.0'), undefined, '不认 v 前缀，避免误判')
})

test('未安装时给出 missing 与安装命令，且不去比版本', () => {
  const v = judge({ installed: false }, { error: '未安装，无需比较版本' })
  assert.equal(v.state, 'missing')
  assert.match(v.message, new RegExp(TARGET_PACKAGE))
  assert.match(v.advice, new RegExp(INSTALL_SPEC.replace(/[:/]/g, '.')))
})

test('已安装且版本相同 → installed-current，被禁用时要额外提示', () => {
  assert.equal(judge({ installed: true, version: '1.0.0' }, { version: '1.0.0' }).state, 'installed-current')
  const disabled = judge({ installed: true, version: '1.0.0', enabled: false }, { version: '1.0.0' })
  assert.equal(disabled.state, 'installed-current')
  assert.match(disabled.message, /禁用/, '被禁用的 bundle 重装不会解除，必须点出来')
})

test('远端较新 → installed-outdated 并给更新命令', () => {
  const v = judge({ installed: true, version: '1.0.0' }, { version: '1.1.0' })
  assert.equal(v.state, 'installed-outdated')
  assert.match(v.advice, /install_bundle/)
})

test('本地比远端新时不算过时（本地开发版不应被提示降级）', () => {
  assert.equal(judge({ installed: true, version: '1.2.0' }, { version: '1.1.0' }).state, 'installed-current')
})

test('远端不可达 → unverifiable，绝不报 outdated', () => {
  // 这是本项目的一条铁律：查不到 ≠ 需要更新。误报会让用户白白重装。
  const v = judge({ installed: true, version: '1.0.0' }, { error: '超时 8000ms' })
  assert.equal(v.state, 'unverifiable')
  assert.match(v.message, /无法查询远端版本/)
  assert.notEqual(v.state, 'installed-outdated')
})

test('版本号不可解析 → unverifiable，而不是猜大小', () => {
  const v = judge({ installed: true, version: 'dev' }, { version: '1.0.0' })
  assert.equal(v.state, 'unverifiable')
  assert.match(v.message, /无法比较/)
})

test('安装状态读不到 → unverifiable，不谎报 missing', () => {
  const v = judge({ installed: false, error: 'pluginManager 服务不可用' }, { error: 'x' })
  assert.equal(v.state, 'unverifiable')
  assert.match(v.message, /无法核对安装状态/)
})

test('inspectInstall 兼容 name / packageName 两种字段，并容忍 listBundles 抛错', async () => {
  const byName = await inspectInstall({ listBundles: async () => [{ name: TARGET_PACKAGE, version: '1.0.0', enabled: true }] })
  assert.deepEqual(byName, { installed: true, version: '1.0.0', enabled: true })
  const byPackage = await inspectInstall({ listBundles: async () => [{ packageName: TARGET_PACKAGE, version: '2.0.0' }] })
  assert.equal(byPackage.installed, true)
  assert.equal(byPackage.version, '2.0.0')
  const absent = await inspectInstall({ listBundles: async () => [{ name: 'other-bundle' }] })
  assert.equal(absent.installed, false)
  const broken = await inspectInstall({ listBundles: async () => { throw new Error('boom') } })
  assert.match(broken.error, /boom/)
  const noService = await inspectInstall(undefined)
  assert.match(noService.error, /不可用/)
})

test('fetchRemoteVersion 对非 2xx / 缺字段 / 抛错都给出 error 而非版本', async () => {
  const notOk = await fetchRemoteVersion(async () => ({ ok: false, status: 404 }))
  assert.match(notOk.error, /404/)
  const noVersion = await fetchRemoteVersion(async () => ({ ok: true, status: 200, json: async () => ({}) }))
  assert.match(noVersion.error, /version/)
  const throws = await fetchRemoteVersion(async () => { throw new Error('ENOTFOUND') })
  assert.match(throws.error, /ENOTFOUND/)
  const ok = await fetchRemoteVersion(async () => ({ ok: true, status: 200, json: async () => ({ version: '3.1.4' }) }))
  assert.equal(ok.version, '3.1.4')
})

test('超时会中止请求并报超时，而不是挂住', async () => {
  const slow = (url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => {
      const error = new Error('aborted')
      error.name = 'AbortError'
      reject(error)
    })
  })
  const result = await fetchRemoteVersion(slow, { timeoutMs: 60 })
  assert.match(result.error, /超时/)
})

for (const { name, fn } of cases) {
  try {
    await fn()
    console.log(`  ok   ${name}`)
  } catch (error) {
    failures += 1
    console.log(`  FAIL ${name}\n       ${String(error?.message || error).split('\n').slice(0, 3).join('\n       ')}`)
  }
}
console.log(`\n${cases.length - failures}/${cases.length} passed`)
process.exitCode = failures ? 1 : 0
