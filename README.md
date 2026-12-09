# ShareDev 专职 Agent（preset + 环境自检）

给 dsh-sharedev 插件配的专职 agent。**不改动 dsh-sharedev 一行代码**。

## 组成

```
sharedev-agent/
├── package.json          dsh-sharedev-agent · main: index.js · dsh.bundle.patch
├── cordis.patch.yml      两条 insert：guard 插件 + preset 声明
├── index.js              guard 插件：环境自检（只读）
├── lib/guard.js          判定逻辑（纯函数，可单测）
├── test/guard.test.mjs   11 条用例
└── README.md
```

装上后 **Plugins** 里多一个 `ShareDev` preset（`order: 12`），同时多一个 `sharedev-agent-guard` 插件行。

## 环境自检做什么

每次会话开始时检查一次，并把结论注入 agent 的系统提示（只在非正常状态时注入，正常情况下不占 token）：

| 状态 | 含义 | 给出的动作 |
|---|---|---|
| `installed-current` | 已装且与远端一致 | 无（提示段为空） |
| `installed-outdated` | 已装但远端更新 | 更新命令 |
| `missing` | **未安装** | 安装命令 + 明确告知"不要假装工具存在" |
| `unverifiable` | 查不到（网络/解析失败） | 手动核对建议 |

另注册只读工具 `sharedev_agent_health`，agent 可随时复查（`refresh: true` 跳过 10 分钟缓存）。

## 关键设计决定

**只检测，不自动安装。** 安装 bundle 会在 Host 进程里执行第三方代码，那必须是用户的选择，不能是"选了个 agent"的副作用。`autoInstall` 默认 `false`，且当前实现即使设成 `true` 也只打一条警告——不做静默安装。

**查不到 ≠ 需要更新。** 网络失败、版本号不可解析、`listBundles` 抛错，一律 `unverifiable`，绝不报 `installed-outdated`。这条有专门用例守着（变异测试验证：把该分支改成报 outdated，用例立刻失败）。

**本地比远端新时不算过时。** 本地开发版不应被提示降级。

**bundle 被禁用时额外提示。** 重新安装不会解除禁用，只说"该更新了"会误导。

**prompt section 必须同步。** `dsh-system-prompt/src/index.ts:66` 把 `text` 类型定为 `string | (context) => string`，异步函数会返回 Promise 导致渲染出错。所以检查在 mount 时触发一次，section 只读最新落定的结论。

## 安装

```bash
git clone https://github.com/jenpeng/dsh-sharedev-agent.git
```

然后在 DSH 里安装该目录：GUI **Plugins → Add plugin** 选择本目录，或用 `plugin_manager`
的 `install_bundle`，`target` 传该目录绝对路径。安装会执行插件代码，需要 Full access 或确认。

装完后**新建会话**，在 agent 选择器里选 `ShareDev`。

## 安装源

```yaml
github:jenpeng/dsh-sharedev
```

该写法经源码核实合法：`dsh-plugin-manager/src/install-spec.ts:23` 的 `GIT_SHORTHAND = /^(?:github|gitlab|bitbucket|gist):/i`，会解析为 `kind: 'git'`。`installBundle` 内部走 `parsedForRegistry` + `checkGithubConnection`（同文件 `:995-1000`），原生支持 GitHub spec。

## 校验记录

| 检查 | 结果 |
|---|---|
| `node --check` index.js / lib/guard.js / test | ✅ |
| 判定逻辑用例 | **11/11 通过** |
| 变异测试（远端失败误报 outdated） | ✅ 被拦住，10/11 |
| 变异测试（版本不可解析时猜大小） | ✅ 被拦住，10/11 |
| `github:` spec 合法性 | ✅ 源码正则确认 |
| prompt section 同步性 | ✅ 依 `dsh-system-prompt:66` 修正 |

## 已知边界

- **preset 无法收窄 `sharedev_*` 工具权限**：那 6 个工具由 dsh-sharedev 注册在 Host 平面，preset 层既不能移除也不能限定。本 agent 的"专属"体现在 persona 与其余工具的选择。
- **guard 插件依赖 Host 平面的 `pluginManager` / `systemPrompt` / `tools`**。若某天这些服务改到 preset 作用域，需相应调整 `inject` 列表。
- **未在真实安装后验证过**：本轮只做了静态校验与逻辑单测；实际激活表现需安装后在**新会话**中选择 `ShareDev` 观察。
