# ProtoRoute 3D 桌面版 MCP Server 规划

> 状态：规划文档，暂不实现。  
> 范围：只做 Electron 桌面版，不包含 Web 版。

## 1. 目标

让 Codex 或其他 MCP Client 通过标准 MCP 工具操作桌面版 ProtoRoute 3D，完成实际工程流程，而不是模拟鼠标点击。

首个可用目标：

```text
新建工程
→ 导入网表
→ 生成元件
→ 自动放置
→ 自动布线
→ 运行 DRC
→ 查询结果
→ 保存工程
→ 截图确认
```

全程不需要 Codex 操作原生对话框，也不需要依赖 DOM 选择器。

## 2. 不做什么

- 不做“每个按钮一个 tool”。按钮是 UI，不是稳定 API。
- 不用 `document.querySelector(...).click()` 作为主要操作方式。
- 不暴露任意 shell、任意文件读写、任意网络请求。
- 不把 API Key 明文放进 MCP 返回值。
- 第一版不做 Web 版；Web 以后单独做 Playwright 适配层。
- 不在第一版覆盖所有设置项，只覆盖能够完成工程闭环的核心动作。

## 3. 总体架构

```text
Codex / MCP Client
        │ stdio (MCP protocol)
        ▼
apps/mcp-server
        │ WebSocket ws://127.0.0.1:<port> + token
        ▼
Electron main: automation bridge
        │ IPC
        ▼
Renderer: action dispatcher
        │
        ├── 现有 App handler
        ├── auto placement worker
        ├── auto routing worker
        └── project persistence
```

### 3.1 MCP Server

独立 Node 进程，由 Codex 启动，通过 stdio 提供 MCP。

职责：

- 声明 tools；
- 校验参数；
- 连接桌面版 bridge；
- 把长任务转换成 `jobId`；
- 输出结构化结果；
- 不直接访问渲染进程，不直接读工程文件。

建议目录：

```text
apps/mcp-server/
├── package.json
├── src/
│   ├── index.ts          # MCP stdio entry
│   ├── tools/            # tool definitions
│   ├── bridge.ts         # WebSocket client
│   └── schemas.ts        # shared schemas / result types
└── README.md
```

### 3.2 Electron Bridge

Electron 主进程启动一个只监听 localhost 的 WebSocket server。

职责：

- 校验 token；
- 转发 renderer 命令；
- 处理 job 生命周期；
- 限制并发；
- 记录审计日志。

建议文件：

```text
apps/web/electron/automationBridge.cjs
```

不把 bridge 逻辑塞进 `main.cjs` 的业务区；主进程只负责启动和停止。

### 3.3 渲染进程动作层

新增一个与应用 UI 解耦的动作注册表：

```text
apps/web/src/features/automation/
├── actions/
│   ├── appActions.ts
│   ├── projectActions.ts
│   ├── importActions.ts
│   ├── componentActions.ts
│   ├── layoutActions.ts
│   ├── routingActions.ts
│   ├── packageActions.ts
│   └── constraintActions.ts
├── registry.ts
├── types.ts
└── bridgeClient.ts
```

原则：

```text
UI 按钮 → action
MCP 工具 → 同一个 action
```

不允许 UI 和 MCP 各写一套业务逻辑。

## 4. 动作注册表

每个 action 具备稳定的 id、参数 schema、执行函数和返回类型。

```ts
interface AppAction<TInput, TOutput> {
  id: string;
  title: string;
  input: unknown;
  run(ctx: ActionContext, input: TInput): Promise<ActionResult<TOutput>>;
}
```

统一返回：

```json
{
  "ok": true,
  "stateVersion": 42,
  "warnings": [],
  "data": {},
  "jobId": null
}
```

失败返回：

```json
{
  "ok": false,
  "stateVersion": 42,
  "error": {
    "code": "COMPONENT_NOT_FOUND",
    "message": "..."
  }
}
```

### 4.1 状态版本

所有写操作携带：

```text
expectedStateVersion?
```

如果当前版本不一致，返回：

```text
STATE_CONFLICT
```

避免 Codex 和用户同时操作时静默覆盖。

第一版先实现只读 `stateVersion`；写操作冲突检测放到第二阶段。

## 5. MCP 工具清单

### 5.1 App / 状态

| Tool | 作用 |
|---|---|
| `app.get_state` | 当前工程摘要、选中项、活动对话框、运行中的任务 |
| `app.capture_screenshot` | 保存当前窗口截图，返回文件路径 |
| `app.get_capabilities` | 当前动作和限制 |

`app.get_state` 不返回 API Key；AI 配置只返回 provider/model/requestUrl 和 `hasApiKey`。

### 5.2 工程

| Tool | 作用 |
|---|---|
| `project.new` | 新建工程，参数含板类型、宽、高 |
| `project.open` | 打开工程文件路径 |
| `project.export` | 导出工程 JSON 到指定路径 |
| `project.save` | 触发当前工程保存 |
| `project.clear` | 清空工程 |

### 5.3 导入

| Tool | 作用 |
|---|---|
| `import.netlist` | 导入一个或多个网表文件，支持传入路径或内容 |
| `import.list_files` | 当前导入文件 |
| `import.remove_file` | 移除某个导入文件 |
| `profile.list` | 当前 Pin profiles |
| `profile.save` | 保存映射规则 |
| `profile.delete` | 删除映射 |

`import.netlist` 不弹原生文件选择框。参数必须是明确的文件路径或内容。

### 5.4 元件

| Tool | 作用 |
|---|---|
| `component.list` | 列出已放置元件和位置 |
| `component.generate_from_import` | 从导入状态生成元件 |
| `component.place` | 放置库元件 |
| `component.move` | 移动到指定孔位 |
| `component.rotate` | 旋转 90° |
| `component.mount` | 放置/锁定 |
| `component.unmount` | 拿起/解锁 |
| `component.delete` | 删除 |
| `component.update` | 修改名称、参数、封装、间距 |
| `component.replace_package` | 换封装 |

坐标统一使用板面坐标：

```json
{ "position": [x, z], "rotation": 0 }
```

### 5.5 自动放置

| Tool | 作用 |
|---|---|
| `placement.auto` | 启动自动放置，支持区域和约束 |
| `placement.status` | 查询进度 |
| `placement.wait` | 等待完成 |
| `placement.cancel` | 取消 |

`placement.auto` 立即返回 `jobId`，不阻塞 MCP 调用。

### 5.6 布线

| Tool | 作用 |
|---|---|
| `routing.auto` | 启动自动布线 |
| `routing.clear` | 清除全部布线 |
| `routing.add_trace` | 添加底层走锡 |
| `routing.add_jumper` | 添加跳线 |
| `routing.remove_at` | 删除指定位置的走线 |
| `routing.status` | 查询进度 |
| `routing.wait` | 等待完成 |
| `routing.cancel` | 取消 |

### 5.7 检查

| Tool | 作用 |
|---|---|
| `drc.run` | 运行 DRC |
| `drc.get_result` | 读取最近一次 DRC |
| `drc.clear` | 清除 DRC 标记 |

### 5.8 用户封装

| Tool | 作用 |
|---|---|
| `package.list` | 公用和用户封装 |
| `package.create` | 新建用户封装草稿 |
| `package.update` | 修改本体、引脚、活动范围 |
| `package.delete` | 删除用户封装 |
| `package.place` | 把用户封装放到板上 |

### 5.9 约束 / AI

| Tool | 作用 |
|---|---|
| `constraint.list` | 当前工程约束 |
| `constraint.add` | 添加约束 |
| `constraint.remove` | 删除约束 |
| `constraint.parse_text` | 把自然语言解析成约束，不直接执行 |
| `ai.get_config` | 只读配置状态，不含 Key |
| `ai.set_config` | 设置 provider/model/url，Key 通过受控路径写入 |

第一版不建议让 MCP 读取或返回 API Key。只允许：

```text
设置 API Key
清除 API Key
查询 hasApiKey
```

## 6. 长任务协议

自动放置、自动布线可能运行数秒到数分钟，不能同步阻塞。

### 启动

```json
{ "tool": "placement.auto", "input": { "region": {...} } }
```

返回：

```json
{ "ok": true, "jobId": "job-123", "stateVersion": 18 }
```

### 查询

```json
{ "tool": "placement.status", "input": { "jobId": "job-123" } }
```

返回：

```json
{
  "ok": true,
  "job": {
    "id": "job-123",
    "kind": "placement",
    "phase": "candidate-routing",
    "percent": 42,
    "done": false,
    "cancelled": false
  }
}
```

### 等待

```json
{ "tool": "placement.wait", "input": { "jobId": "job-123", "timeoutMs": 30000 } }
```

超时返回 `JOB_TIMEOUT`，任务继续运行；不自动取消。

## 7. Bridge 协议

请求：

```json
{
  "id": "req-1",
  "token": "...",
  "action": "component.move",
  "input": {}
}
```

响应：

```json
{
  "id": "req-1",
  "ok": true,
  "stateVersion": 19,
  "data": {}
}
```

要求：

- WebSocket 只监听 `127.0.0.1`；
- 启动时生成随机 token；
- token 写到用户目录的权限受限文件；
- 同一时间只允许一个写操作；
- 所有请求有超时；
- 断开连接后取消未完成的 MCP 请求，但长任务可选择继续。

## 8. 安全

### 必须做

- localhost only；
- token 鉴权；
- 文件路径限制在用户显式允许的目录；
- 禁止 shell 执行；
- API Key 明文永不进入状态、日志、截图；
- bridge 日志不记录请求正文中的密钥；
- 最大请求体和最大截图大小；
- 错误信息不泄露本机绝对路径以外的敏感信息。

### 不允许

```text
任意 shell
任意 URL 抓取
读取整个磁盘
返回 AI Key 明文
远程网络监听
```

## 9. 第一版实现顺序

### Phase 1：动作层骨架

- 建立 `features/automation`；
- 定义 action registry 和类型；
- 先接只读动作：
  - `app.get_state`
  - `component.list`
  - `project.export`
  - `drc.get_result`
- 不接 UI 按钮，只验证 action 可调用。

### Phase 2：桌面 bridge + MCP server

- Electron bridge；
- WebSocket token；
- MCP stdio server；
- 先实现 8 个工具：
  - `app.get_state`
  - `project.new`
  - `import.netlist`
  - `component.generate_from_import`
  - `placement.auto`
  - `routing.auto`
  - `drc.run`
  - `app.capture_screenshot`

### Phase 3：补齐核心编辑动作

- `component.*`
- `routing.*`
- `package.*`
- `constraint.*`
- job `status/wait/cancel`

### Phase 4：稳定性和安全

- state version / conflict；
- 并发锁；
- 审计日志；
- 错误码；
- 自动化验收测试；
- Codex 实际跑通一个完整工程。

## 10. 验收标准

必须能由 MCP 独立完成：

```text
创建 30×20 面包板
导入 docs/test-netlists 下的测试网表
生成元件
自动放置
自动布线
运行 DRC
读取 DRC 结果
导出工程
截图
```

验收时：

- 不点击任何原生按钮；
- 不依赖 DOM 选择器；
- 自动放置/布线任务可查询进度；
- 失败时返回明确错误码；
- 工程保存后再打开，状态一致；
- API Key 不出现在任何 MCP 返回值或日志中。

## 11. 待定问题

- MCP server 是随 App 打包，还是单独 npm 包？
- token 文件放在 `userData` 还是固定路径？
- 是否允许 MCP 直接传文件内容，还是只允许路径？
- 自动放置/布线任务在 App 关闭时如何处理？
- 是否需要 MCP 的 `resources` 暴露当前工程文件？

## 12. 结论

桌面版 MCP 可行，关键是做**动作 API**，不是做按钮模拟器。

建议先做 Phase 1 + Phase 2 的 8 个工具，能够完成“导入 → 放置 → 布线 → DRC → 截图”闭环后，再补编辑类动作。
