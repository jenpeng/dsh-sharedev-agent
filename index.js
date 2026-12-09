/**
 * Host half of the ShareDev agent bundle: the pre-flight that tells the agent whether the
 * bundle it drives is installed and current.
 *
 * Scope is deliberately tiny. It installs nothing (installing runs third-party code and is
 * the user's call), it registers one read-only tool, and it contributes one prompt section so
 * the agent opens every session knowing whether its own toolchain is present.
 *
 * @module dsh-sharedev-agent
 */

import { judge, inspectInstall, fetchRemoteVersion, TARGET_PACKAGE, INSTALL_SPEC, compareVersions } from './lib/guard.js'

/** Services this plugin reads. All are Host-plane, so a preset-scoped mount would not see them. */
export const inject = ['pluginManager', 'systemPrompt', 'tools']

export const name = 'sharedev-agent-guard'

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function apply(ctx, config = {}) {
  const settings = {
    // The check runs once per process by default: an agent's toolchain does not change mid-session.
    cacheMs: Number(config.cacheMs) > 0 ? Number(config.cacheMs) : 10 * 60 * 1000,
    timeoutMs: Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : 8000,
    // Explicitly off by default. Turning this on would install code without asking.
    autoInstall: config.autoInstall === true,
  }

  /** @type {{ at: number, verdict: ReturnType<typeof judge> } | null} */
  let cached = null
  /**
   * Prompt sections render SYNCHRONOUSLY (`dsh-system-prompt/src/index.ts:66` types `text` as
   * `string | (context) => string`), so an async section would hand the assembler a Promise.
   * The check therefore runs at mount and refreshes in the background; the section only ever
   * reads the latest settled verdict.
   */
  let lastVerdict = { state: 'unverifiable', message: `尚未完成 ${TARGET_PACKAGE} 的环境自检。` }

  const check = async ({ force = false } = {}) => {
    if (!force && cached && Date.now() - cached.at < settings.cacheMs) return cached.verdict
    const install = await inspectInstall(ctx.pluginManager)
    // Skip the network when the bundle is absent: the remote version cannot change the advice.
    const remote = install.installed && !install.error
      ? await fetchRemoteVersion(fetch, { timeoutMs: settings.timeoutMs })
      : { error: '未安装，无需比较版本' }
    const verdict = judge(install, remote)
    cached = { at: Date.now(), verdict }
    lastVerdict = verdict
    return verdict
  }

  // Fire once at mount; a failure here must never block the plugin from applying.
  void check().catch((error) => {
    lastVerdict = { state: 'unverifiable', message: `环境自检失败：${String(error?.message || error)}` }
  })

  // ── one read-only tool: the agent can re-check on demand ──────────────────────────
  ctx.tools.register({
    name: 'sharedev_agent_health',
    description: `检查 ${TARGET_PACKAGE} 插件的安装与版本状态（只读）。返回 installed-current / installed-outdated / missing / unverifiable 之一，并给出对应的处理命令。不会自动安装任何东西。`,
    parameters: {
      type: 'object',
      properties: {
        refresh: { type: 'boolean', description: '跳过缓存，重新查询远端版本' },
      },
      additionalProperties: false,
    },
    async execute(args = {}) {
      const verdict = await check({ force: args.refresh === true })
      return {
        target: TARGET_PACKAGE,
        installSpec: INSTALL_SPEC,
        state: verdict.state,
        message: verdict.message,
        advice: verdict.advice,
        autoInstall: settings.autoInstall,
      }
    },
  })

  // ── one prompt section: the agent knows its own toolchain state at session start ──
  ctx.systemPrompt.section({
    name: 'sharedev-agent:preflight',
    order: 890,
    interpolate: false,
    text: () => {
      const verdict = lastVerdict
      if (verdict.state === 'installed-current') return ''
      const lines = [
        '## ShareDev agent 环境自检',
        '',
        verdict.message,
      ]
      if (verdict.advice) lines.push('', verdict.advice)
      if (verdict.state === 'missing') {
        lines.push(
          '',
          '本 agent 的职责依赖该插件提供的 sharedev_* 工具与 /sd 命令。在用户确认安装之前，',
          '不要假装这些工具存在，也不要用 bash 手工模拟它们；先把这个缺口告诉用户。',
        )
      }
      return lines.join('\n')
    },
  })

  if (settings.autoInstall) {
    // Guard against a future edit quietly enabling it: the flag exists so the choice is visible.
    ctx.logger?.warn?.('sharedev-agent: autoInstall=true 已配置，但本实现只检测不安装；安装须用户显式执行')
  }
}

export { compareVersions }
