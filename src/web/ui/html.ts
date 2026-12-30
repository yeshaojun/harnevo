/**
 * Harnevo 本地工作台 HTML 入口渲染器。
 *
 * 职责：生成无内联脚本执行的语义化单页骨架，仅通过 JSON script 块安全注入本次服务的会话凭据与非敏感工作区名。
 */

import { escapeHtml } from './markdown.js'

/** 注入前端的非敏感启动态参数（绝不包含 API key、私有 baseUrl 或私有 modelId）。 */
export interface HtmlBootstrapPayload {
  readonly sessionToken: string
  readonly workspaceName: string
}

/** 防止 JSON 文本中的 `<` 闭合 `<script>` 标签。 */
function safeJsonEmbed(payload: HtmlBootstrapPayload): string {
  return JSON.stringify(payload).replace(/</g, '\\u003c')
}

/** 渲染工作台主页 HTML。 */
export function renderIndexHtml(payload: HtmlBootstrapPayload): string {
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Harnevo · ${escapeHtml(payload.workspaceName)}</title>
  <link rel="stylesheet" href="/assets/app.css" />
</head>
<body>
  <div class="app-shell">
    <header class="topbar">
      <div class="topbar-left">
        <button type="button" id="toggle-sidebar-btn" class="icon-btn" title="折叠 / 展开左侧栏">☰</button>
        <div class="brand">
          <span class="brand-mark">Hv</span>
          <span class="brand-name">Harnevo</span>
          <span class="brand-tag">Observatory</span>
        </div>
        <nav class="primary-nav" role="tablist" aria-label="主功能菜单">
          <button type="button" id="nav-chat-btn" class="nav-tab active" data-main-view="chat">对话与轨迹</button>
          <button type="button" id="nav-memory-btn" class="nav-tab" data-main-view="memory">
            <span>长期记忆</span>
            <span id="nav-memory-count" class="nav-count">0</span>
          </button>
          <button type="button" id="nav-eval-btn" class="nav-tab" data-main-view="eval">
            <span>评测中心</span>
            <span id="nav-eval-count" class="nav-count">0</span>
          </button>
        </nav>
        <button type="button" id="workspace-badge" class="pill pill-mono pill-btn project-switcher-btn" title="点击切换或添加项目工作目录">${escapeHtml(payload.workspaceName)} ▾</button>
        <label class="permission-picker" title="统一权限模式（空闲时可随时切换，无需重启）">
          <span class="permission-picker-label">权限</span>
          <select id="permission-select" class="permission-select" aria-label="权限模式选择">
            <option value="ask">逐次审批 (ask)</option>
            <option value="auto-edit">自动编辑 (auto-edit)</option>
            <option value="full-auto">全自动 (full-auto)</option>
          </select>
        </label>
        <label class="memory-picker" data-mode="auto" title="长期记忆运行模式（按项目隔离于 runs/memory/，空闲时可实时切换）">
          <span class="memory-picker-label">记忆</span>
          <select id="memory-select" class="memory-select" aria-label="长期记忆模式选择">
            <option value="auto">双路径 (auto)</option>
            <option value="fast">快路径 (fast)</option>
            <option value="mind">心智推理 (mind)</option>
            <option value="off">关闭 (off)</option>
          </select>
        </label>
        <button type="button" id="grants-clear-btn" class="pill pill-mono pill-btn" style="display:none" title="点击清空本会话免审批授权"></button>
        <span class="pill"><span id="status-dot" class="status-dot"></span><span id="status-text">连接中</span></span>
        <span id="token-badge" class="pill pill-mono" style="display:none"></span>
        <span id="skills-badge" class="pill pill-mono" style="display:none"></span>
        <span id="context-badge" class="pill pill-mono" style="display:none"></span>
        <span id="thinking-badge" class="pill pill-mono" style="display:none"></span>
      </div>
      <div class="topbar-right">
        <div class="mobile-tabs" role="tablist" aria-label="移动视图切换">
          <button type="button" class="mobile-tab active" data-view="chat">对话</button>
          <button type="button" class="mobile-tab" data-view="trace">轨迹</button>
        </div>
        <button type="button" id="theme-btn" class="icon-btn">浅色</button>
        <button type="button" id="toggle-inspector-btn" class="icon-btn active" title="折叠 / 展开轨迹面板 (⌘.)">轨迹面板</button>
      </div>
    </header>

    <div id="workspace" class="workspace" data-mobile-view="chat" data-main-view="chat">
      <aside id="sidebar" class="sidebar" aria-label="会话与历史轨迹">
        <div class="sidebar-head">
          <button type="button" id="new-session-btn" class="btn-new-session">
            <span>＋ 新建对话</span>
            <kbd>⌘K</kbd>
          </button>
        </div>
        <div class="sidebar-scroll">
          <div class="sidebar-section-title"><span>当前会话</span></div>
          <div id="session-list"></div>
          <div class="sidebar-section-title"><span>轨迹记录 (runs/)</span><span id="trace-count">0</span></div>
          <div id="trace-list"></div>
        </div>
      </aside>

      <main class="chat-pane" aria-label="对话工作区">
        <div id="config-banner" class="config-banner" style="display:none"></div>
        <div id="chat-scroll" class="chat-scroll">
          <div id="chat-column" class="chat-column"></div>
        </div>
        <div class="composer-dock">
          <div class="composer-shell">
            <textarea
              id="composer-input"
              class="composer-input"
              rows="1"
              placeholder="向当前工作区提问，例如：请读取 README.md 并总结当前项目架构…"
              aria-label="提问输入框"
            ></textarea>
            <div class="composer-footer">
              <div id="context-hint" class="composer-hints">只读仓库问答 · Enter 发送 · Shift+Enter 换行</div>
              <button type="button" id="send-btn" class="btn-send">发送 ↵</button>
            </div>
          </div>
        </div>
      </main>

      <section id="memory-pane" class="memory-pane" style="display:none" aria-label="长期记忆白盒管理">
        <aside id="memory-sidebar" class="memory-sidebar" aria-label="记忆统计与筛选"></aside>
        <div class="memory-main">
          <div class="memory-toolbar">
            <div class="memory-toolbar-title">
              <div class="memory-toolbar-heading">结构化长期记忆状态槽 (MindMem · 零向量化)</div>
              <div class="memory-toolbar-sub">每轮对话结束后后台自动静默提取，按项目隔离存储于 runs/memory/，每条状态均带情境作用域 scope 与原始对话溯源</div>
            </div>
            <div class="memory-toolbar-actions">
              <button type="button" id="memory-consolidate-btn" class="btn-memory-primary" title="平时每轮结束后会自动后台提取；若存在未消化尾差或需重试可手动触发">↻ 重新整理</button>
              <button type="button" id="memory-refresh-btn" class="icon-btn" style="height:30px;padding:0 10px;" title="刷新记忆状态">↻ 刷新</button>
              <button type="button" id="memory-clear-btn" class="btn-memory-danger" title="清空当前项目的记忆状态槽与原始情节库">清空本项目记忆</button>
            </div>
          </div>
          <div id="memory-content" class="memory-scroll"></div>
        </div>
      </section>

      <section id="eval-pane" class="eval-pane" style="display:none" aria-label="评测中心与版本对比">
        <aside class="eval-sidebar" aria-label="历史评测列表">
          <div class="eval-sidebar-head">
            <span class="eval-sidebar-title">评测记录 (runs/evals)</span>
            <button type="button" id="eval-refresh-btn" class="icon-btn" style="height:26px;padding:0 8px;" title="刷新评测记录">↻ 刷新</button>
          </div>
          <div id="eval-run-list" class="eval-sidebar-scroll"></div>
        </aside>
        <div class="eval-main">
          <div class="eval-toolbar">
            <div class="segmented" role="tablist" aria-label="评测视图切换">
              <button type="button" id="eval-sub-detail-btn" class="active">单次结果详情</button>
              <button type="button" id="eval-sub-compare-btn">双版本对比 (A vs B)</button>
            </div>
            <div style="font-size:12px;color:var(--text-muted);">点击任意 Trial「查看白盒轨迹」即可在右侧面板回放完整 JSONL</div>
          </div>
          <div id="eval-content" class="eval-scroll"></div>
        </div>
      </section>

      <div id="resizer" class="resizer" title="拖拽调节轨迹面板宽度"></div>

      <aside id="inspector" class="inspector" aria-label="白盒轨迹检视器">
        <div class="inspector-head">
          <div class="inspector-title-group">
            <div class="inspector-title">执行轨迹</div>
            <div id="inspector-subtitle" class="inspector-subtitle">Round → Request → Record</div>
          </div>
          <div class="inspector-actions">
            <div class="segmented" role="tablist">
              <button type="button" id="mode-timeline-btn" class="active">时间线</button>
              <button type="button" id="mode-json-btn">JSON</button>
            </div>
            <button type="button" id="copy-trace-btn" class="icon-btn" style="height:28px;padding:0 10px;" disabled>复制</button>
          </div>
        </div>
        <div id="inspector-summary" class="inspector-summary" style="display:none"></div>
        <div id="inspector-body" class="inspector-body"></div>
      </aside>
    </div>
  </div>

  <div id="project-modal" class="project-modal" style="display:none" role="dialog" aria-modal="true" aria-label="项目与工作目录管理">
    <div class="project-modal-backdrop" data-close-project-modal="1"></div>
    <div class="project-modal-card">
      <div class="project-modal-head">
        <div>
          <div class="project-modal-title">项目工作目录 (Project)</div>
          <div class="project-modal-sub">切换项目会自动隔离会话/轨迹/Skills，清空免审批授权并回落权限为 ask</div>
        </div>
        <button type="button" id="project-modal-close-btn" class="icon-btn" title="关闭">✕</button>
      </div>
      <div class="project-add-bar">
        <input type="text" id="project-path-input" class="project-path-input" placeholder="输入本地目录路径，例如 ~/work/my-app 或 /Volumes/..." aria-label="项目目录路径" />
        <button type="button" id="project-open-btn" class="btn-project-primary">打开项目</button>
        <button type="button" id="project-pick-btn" class="icon-btn" title="调用系统原生文件夹选择框">📂 选择目录…</button>
        <button type="button" id="project-browse-toggle-btn" class="icon-btn" title="在弹窗内浏览本地文件夹">浏览</button>
      </div>
      <div id="project-browser" class="project-browser" style="display:none">
        <div class="project-browser-bar">
          <button type="button" id="browser-up-btn" class="icon-btn" style="height:26px;padding:0 8px;">↑ 上级</button>
          <span id="browser-current-path" class="project-browser-path"></span>
          <button type="button" id="browser-select-current-btn" class="btn-project-primary" style="height:26px;padding:0 10px;font-size:12px;">选择此目录</button>
        </div>
        <div id="browser-entry-list" class="project-browser-list"></div>
      </div>
      <div class="project-list-title">最近与已登记项目</div>
      <div id="project-list" class="project-list"></div>
    </div>
  </div>

  <div id="toast" class="toast" role="status" aria-live="polite"></div>
  <script id="harnevo-bootstrap" type="application/json">${safeJsonEmbed(payload)}</script>
  <script src="/assets/app.js"></script>
</body>
</html>`
}
