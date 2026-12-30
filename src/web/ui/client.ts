/**
 * Harnevo 工作台浏览器端交互脚本（零外部框架依赖，原生 ESM / DOM）。
 *
 * 职责：驱动会话管理、实时阶段 Loading 与计时、停止取消、SSE 断线补发（绝不重跑任务）、
 * 安全 Markdown 渲染、Round -> Request -> Record 可视化时间线与脱敏 JSON 检视。
 */

import { evalClientSource } from './eval-client.js'
import { browserMarkdownSource } from './markdown.js'
import { memoryClientSource } from './memory-client.js'

export const workbenchClientScript = `(function () {
  'use strict';

  ${browserMarkdownSource}

  const bootstrapEl = document.getElementById('harnevo-bootstrap');
  const BOOTSTRAP = bootstrapEl ? JSON.parse(bootstrapEl.textContent || '{}') : {};
  const SESSION_TOKEN = BOOTSTRAP.sessionToken || '';

  const state = {
    info: null,
    sessions: [],
    currentSessionId: null,
    sessionCache: new Map(),
    traces: [],
    selectedRoundId: null,
    traceCache: new Map(),
    expandedSeqs: new Set(),
    inspectorMode: 'timeline',
    mobileView: 'chat',
    sidebarCollapsed: window.innerWidth <= 1080,
    inspectorCollapsed: false,
    autoFollowLiveTrace: true,
    lastEventId: 0,
    sseConnected: false,
    timerHandle: null,
    mainView: 'chat',
    evalSubView: 'detail',
    evalRuns: [],
    selectedEvalRunId: null,
    evalDetailCache: new Map(),
    expandedEvalTasks: new Set(),
    evalSuiteFilter: 'all',
    evalTagFilter: 'all',
    compareBaselineId: null,
    compareCandidateId: null,
    evalComparison: null,
    compareStatusFilter: 'all',
    projects: [],
    projectModalOpen: false,
    browserOpen: false,
    browserData: null,
    memoryData: null,
    memoryFamilyFilter: 'all',
    memoryStatusFilter: 'all',
    memorySearchQuery: '',
    expandedMemorySlots: new Set(),
    memoryEpisodesCache: new Map(),
    memoryConsolidatingUi: false,
  };

  const els = {
    workspace: document.getElementById('workspace'),
    sidebar: document.getElementById('sidebar'),
    inspector: document.getElementById('inspector'),
    resizer: document.getElementById('resizer'),
    workspaceBadge: document.getElementById('workspace-badge'),
    projectModal: document.getElementById('project-modal'),
    projectModalCloseBtn: document.getElementById('project-modal-close-btn'),
    projectPathInput: document.getElementById('project-path-input'),
    projectOpenBtn: document.getElementById('project-open-btn'),
    projectPickBtn: document.getElementById('project-pick-btn'),
    projectBrowseToggleBtn: document.getElementById('project-browse-toggle-btn'),
    projectBrowser: document.getElementById('project-browser'),
    browserUpBtn: document.getElementById('browser-up-btn'),
    browserCurrentPath: document.getElementById('browser-current-path'),
    browserSelectCurrentBtn: document.getElementById('browser-select-current-btn'),
    browserEntryList: document.getElementById('browser-entry-list'),
    projectList: document.getElementById('project-list'),
    permissionSelect: document.getElementById('permission-select'),
    memorySelect: document.getElementById('memory-select'),
    grantsClearBtn: document.getElementById('grants-clear-btn'),
    statusDot: document.getElementById('status-dot'),
    statusText: document.getElementById('status-text'),
    tokenBadge: document.getElementById('token-badge'),
    skillsBadge: document.getElementById('skills-badge'),
    contextBadge: document.getElementById('context-badge'),
    thinkingBadge: document.getElementById('thinking-badge'),
    configBanner: document.getElementById('config-banner'),
    sessionList: document.getElementById('session-list'),
    traceList: document.getElementById('trace-list'),
    traceCount: document.getElementById('trace-count'),
    chatScroll: document.getElementById('chat-scroll'),
    chatColumn: document.getElementById('chat-column'),
    composerInput: document.getElementById('composer-input'),
    contextHint: document.getElementById('context-hint'),
    sendBtn: document.getElementById('send-btn'),
    newSessionBtn: document.getElementById('new-session-btn'),
    toggleSidebarBtn: document.getElementById('toggle-sidebar-btn'),
    toggleInspectorBtn: document.getElementById('toggle-inspector-btn'),
    themeBtn: document.getElementById('theme-btn'),
    inspectorSubtitle: document.getElementById('inspector-subtitle'),
    inspectorSummary: document.getElementById('inspector-summary'),
    inspectorBody: document.getElementById('inspector-body'),
    modeTimelineBtn: document.getElementById('mode-timeline-btn'),
    modeJsonBtn: document.getElementById('mode-json-btn'),
    copyTraceBtn: document.getElementById('copy-trace-btn'),
    toast: document.getElementById('toast'),
    navChatBtn: document.getElementById('nav-chat-btn'),
    navMemoryBtn: document.getElementById('nav-memory-btn'),
    navMemoryCount: document.getElementById('nav-memory-count'),
    navEvalBtn: document.getElementById('nav-eval-btn'),
    navEvalCount: document.getElementById('nav-eval-count'),
    memorySidebar: document.getElementById('memory-sidebar'),
    memoryContent: document.getElementById('memory-content'),
    memoryConsolidateBtn: document.getElementById('memory-consolidate-btn'),
    memoryRefreshBtn: document.getElementById('memory-refresh-btn'),
    memoryClearBtn: document.getElementById('memory-clear-btn'),
    evalRefreshBtn: document.getElementById('eval-refresh-btn'),
    evalRunList: document.getElementById('eval-run-list'),
    evalSubDetailBtn: document.getElementById('eval-sub-detail-btn'),
    evalSubCompareBtn: document.getElementById('eval-sub-compare-btn'),
    evalContent: document.getElementById('eval-content'),
  };

  let toastTimer = null;
  function showToast(msg) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2400);
  }

  async function apiFetch(path, options) {
    const opts = options ? { ...options } : {};
    const headers = new Headers(opts.headers || {});
    if (opts.method && opts.method !== 'GET') {
      headers.set('X-Harnevo-Token', SESSION_TOKEN);
      if (opts.body && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
    }
    opts.headers = headers;
    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || ('请求失败 (' + res.status + ')'));
      err.status = res.status;
      err.code = data.code;
      throw err;
    }
    return data;
  }

  function formatDuration(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
    if (ms < 1000) return Math.round(ms) + 'ms';
    return (ms / 1000).toFixed(1) + 's';
  }

  function formatShortTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function computeCacheRate(usage) {
    if (!usage || typeof usage.cachedInputTokens !== 'number') return null;
    if (!usage.inputTokens || usage.inputTokens <= 0) return 0;
    return Math.min(1, Math.max(0, usage.cachedInputTokens / usage.inputTokens));
  }

  function formatCompactCount(n) {
    if (typeof n !== 'number' || !Number.isFinite(n)) return '0';
    if (n >= 1000000) return (n / 1000000).toFixed(2) + 'M';
    if (n >= 10000) return (n / 1000).toFixed(1) + 'k';
    return n.toLocaleString();
  }

  function formatTokens(usage) {
    if (!usage) return '未知';
    const total = (usage.inputTokens || 0) + (usage.outputTokens || 0);
    const parts = [total.toLocaleString() + ' tok'];
    const rate = computeCacheRate(usage);
    if (rate !== null) {
      parts.push('缓存 ' + usage.cachedInputTokens.toLocaleString() + ' (' + (rate * 100).toFixed(1) + '%)');
    }
    if (typeof usage.cacheCreationInputTokens === 'number' && usage.cacheCreationInputTokens > 0) {
      parts.push('写缓存 ' + usage.cacheCreationInputTokens.toLocaleString());
    }
    return parts.join(' · ');
  }

  function formatTokenTooltip(usage) {
    if (!usage) return '暂无 Token 用量';
    const total = (usage.inputTokens || 0) + (usage.outputTokens || 0);
    const lines = [
      '总计: ' + total.toLocaleString() + ' tok',
      '输入: ' + (usage.inputTokens || 0).toLocaleString() + ' / 输出: ' + (usage.outputTokens || 0).toLocaleString(),
    ];
    const rate = computeCacheRate(usage);
    if (rate !== null) {
      const uncached = Math.max(0, (usage.inputTokens || 0) - usage.cachedInputTokens);
      lines.push(
        '缓存命中: ' + usage.cachedInputTokens.toLocaleString() +
        ' (' + (rate * 100).toFixed(1) + '%) · 未命中输入: ' + uncached.toLocaleString()
      );
    } else {
      lines.push('缓存命中: 当前模型/网关未返回');
    }
    if (typeof usage.cacheCreationInputTokens === 'number') {
      lines.push('缓存写入: ' + usage.cacheCreationInputTokens.toLocaleString());
    }
    return lines.join(' | ');
  }

  function renderSessionTokenBadge() {
    if (!els.tokenBadge) return;
    const current =
      (state.currentSessionId ? state.sessionCache.get(state.currentSessionId) : null) ||
      (state.currentSessionId ? state.sessions.find((s) => s.id === state.currentSessionId) : null);
    const usage = current && current.usage ? current.usage : null;
    if (!usage) {
      els.tokenBadge.style.display = 'none';
      return;
    }
    const total = (usage.inputTokens || 0) + (usage.outputTokens || 0);
    const rate = computeCacheRate(usage);
    els.tokenBadge.textContent =
      'Tok: ' + formatCompactCount(total) +
      (rate !== null ? ' · 缓存 ' + (rate * 100).toFixed(0) + '%' : '');
    els.tokenBadge.title = '当前会话累计 — ' + formatTokenTooltip(usage);
    els.tokenBadge.style.display = 'inline-flex';
  }

  function stopReasonLabel(reason, detail) {
    const map = {
      completed: '已完成',
      cancelled: '已停止',
      interrupted: '运行中断',
      max_steps: '达步数上限',
      budget_exceeded: '达预算上限',
      timeout: '已超时',
      error: '执行失败',
    };
    const base = map[reason] || reason || '进行中';
    return detail && detail !== reason && reason !== 'completed' ? base + ' · ' + detail : base;
  }

  function badgeClassForStatus(status) {
    if (status === 'completed') return 'badge-completed';
    if (status === 'running') return 'badge-running';
    if (status === 'stopped' || status === 'cancelled' || status === 'interrupted') return 'badge-stopped';
    return 'badge-error';
  }

  function initTheme() {
    const saved = localStorage.getItem('harnevo-theme');
    const theme = saved === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    updateThemeButton();
  }

  function updateThemeButton() {
    const isLight = document.documentElement.dataset.theme === 'light';
    els.themeBtn.textContent = isLight ? '深色' : '浅色';
    els.themeBtn.title = isLight ? '切换深邃炭墨主题' : '切换暖纸浅色主题';
  }

  function applyLayoutState() {
    els.sidebar.classList.toggle('collapsed', state.sidebarCollapsed);
    els.inspector.classList.toggle('collapsed', state.inspectorCollapsed);
    els.toggleSidebarBtn.classList.toggle('active', !state.sidebarCollapsed);
    els.toggleInspectorBtn.classList.toggle('active', !state.inspectorCollapsed);
    els.workspace.dataset.mobileView = state.mobileView;
    els.workspace.dataset.mainView = state.mainView;
    if (els.navChatBtn) els.navChatBtn.classList.toggle('active', state.mainView === 'chat');
    if (els.navMemoryBtn) els.navMemoryBtn.classList.toggle('active', state.mainView === 'memory');
    if (els.navEvalBtn) els.navEvalBtn.classList.toggle('active', state.mainView === 'eval');
    document.querySelectorAll('.mobile-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === state.mobileView);
    });
  }

  function permissionModeText(perm) {
    if (perm === 'auto-edit') return '自动编辑模式 (auto-edit · 写自动放行，命令需确认)';
    if (perm === 'full-auto') return '全自动编码模式 (full-auto · 高危底线开启)';
    return '逐次审批模式 (ask · 只读自动放行，写与命令需确认)';
  }

  function renderTopbar() {
    const info = state.info;
    if (!info) return;
    if (els.navEvalCount && typeof info.evalCount === 'number') {
      els.navEvalCount.textContent = String(info.evalCount);
    }
    if (els.navMemoryCount && typeof info.memorySlotCount === 'number') {
      els.navMemoryCount.textContent = String(info.memorySlotCount);
    }
    if (els.memorySelect) {
      const memMode = info.memoryMode || 'auto';
      els.memorySelect.value = memMode;
      els.memorySelect.disabled = Boolean(info.activeRun);
      const picker = els.memorySelect.closest('.memory-picker');
      if (picker) picker.setAttribute('data-mode', memMode);
    }
    const branchLabel = info.gitBranch ? ' (' + info.gitBranch + ')' : '';
    els.workspaceBadge.textContent = info.workspaceName + branchLabel + ' ▾';
    els.workspaceBadge.title =
      '当前项目: ' + info.workspaceRoot +
      (info.projectStorageMode ? ' · 存储: ' + (info.projectStorageMode === 'isolated' ? '全局隔离 (~/.harnevo/projects)' : '项目本地 runs/') : '') +
      '（点击切换项目）';
    els.workspaceBadge.disabled = Boolean(info.activeRun);
    document.title = 'Harnevo · ' + info.workspaceName;
    if (els.projectPickBtn) {
      els.projectPickBtn.style.display = info.nativePickerSupported === false ? 'none' : 'inline-flex';
    }

    const perm = info.permissionMode || (info.mode === 'coding' ? 'full-auto' : 'ask');
    if (els.permissionSelect) {
      els.permissionSelect.value = perm;
      els.permissionSelect.disabled = Boolean(info.activeRun);
      const picker = els.permissionSelect.closest('.permission-picker');
      if (picker) picker.setAttribute('data-level', perm);
    }
    if (els.grantsClearBtn) {
      const grants = Array.isArray(info.sessionGrants) ? info.sessionGrants : [];
      if (grants.length > 0) {
        els.grantsClearBtn.style.display = 'inline-flex';
        els.grantsClearBtn.textContent = '已授权: ' + grants.join(', ') + ' ×';
      } else {
        els.grantsClearBtn.style.display = 'none';
      }
    }

    const active = info.activeRun;
    els.statusDot.className = 'status-dot ' + (active ? 'running' : info.runtimeReady ? 'ready' : 'error');
    els.statusText.textContent = active
      ? (active.stopping ? '正在停止' : active.stage === 'awaiting_approval' ? '待审批' : '运行中')
      : info.runtimeReady
        ? '就绪'
        : '需配置 .env';

    if (els.skillsBadge) {
      const skills = Array.isArray(info.skills) ? info.skills : [];
      if (skills.length > 0) {
        els.skillsBadge.textContent = 'Skills: ' + skills.length;
        els.skillsBadge.title =
          '已加载 ' + skills.length + ' 个技能（按需 read_skill 读取）：\\n' +
          skills.map((s) => '• ' + s.name + ' [' + s.source + ']').join('\\n');
        els.skillsBadge.style.display = 'inline-flex';
      } else {
        els.skillsBadge.style.display = 'none';
      }
    }

    if (els.contextBadge) {
      renderSessionTokenBadge();
      const ctxStrategy = info.contextStrategy || 'managed';
      const cs = info.contextStats;
      if (cs && cs.savedBytes > 0) {
        const kb = (cs.savedBytes / 1024).toFixed(1);
        const tag = cs.stage === 'l1_micro' ? 'L1' : cs.stage === 'l2_summary' ? 'L2' : 'L2-trim';
        els.contextBadge.textContent = 'Ctx: ' + tag + ' · 省 ' + kb + 'KB';
        els.contextBadge.title =
          '上下文策略: ' + ctxStrategy +
          ' | 原始: ' + (cs.rawBytes / 1024).toFixed(1) + ' KiB -> 压缩后: ' + (cs.finalBytes / 1024).toFixed(1) + ' KiB' +
          ' | L1折叠: ' + cs.compactedToolResults + ' | L2归并: ' + cs.summarizedMessages +
          (cs.cacheHit ? ' (命中摘要缓存)' : '');
      } else {
        els.contextBadge.textContent = 'Ctx: ' + ctxStrategy;
        els.contextBadge.title = ctxStrategy === 'managed'
          ? '完整上下文管理（L1 微压缩 + L2 语义摘要 + 优雅收尾）'
          : '基础上下文对照基线（无压缩）';
      }
      els.contextBadge.style.display = 'inline-flex';
    }

    if (info.thinking === 'enabled') {
      els.thinkingBadge.textContent = 'Thinking: ON';
      els.thinkingBadge.style.display = 'inline-flex';
    } else if (info.thinking === 'disabled') {
      els.thinkingBadge.textContent = 'Thinking: OFF';
      els.thinkingBadge.style.display = 'inline-flex';
    } else {
      els.thinkingBadge.textContent = 'Thinking: Default';
      els.thinkingBadge.style.display = 'inline-flex';
    }

    if (!info.runtimeReady && info.runtimeError) {
      els.configBanner.style.display = 'flex';
      els.configBanner.innerHTML =
        '<span>⚠️</span><div><strong>模型运行时未就绪：</strong>' +
        escapeHtml(info.runtimeError) +
        '<div style="margin-top:4px;color:var(--text-secondary);font-size:12px;">你仍可浏览工作区 <code>runs/</code> 下的历史轨迹；在当前目录补齐 <code>.env</code> 后重启 <code>harnevo</code> 即可开始问答。</div></div>';
    } else {
      els.configBanner.style.display = 'none';
    }

    const busy = Boolean(active);
    els.sendBtn.classList.toggle('stop-mode', busy);
    els.sendBtn.innerHTML = busy
      ? (active.stopping ? '停止中…' : '■ 停止')
      : '发送 ↵';
    els.sendBtn.disabled = busy ? Boolean(active.stopping) : !info.runtimeReady;
    els.composerInput.disabled = !info.runtimeReady;

    const currentSession = state.sessionCache.get(state.currentSessionId);
    const ctxCount = currentSession ? currentSession.contextTurnCount : 0;
    const modeLabel = permissionModeText(perm);
    els.contextHint.textContent = ctxCount > 0
      ? modeLabel + ' · 同会话连续上下文（已携带 ' + ctxCount + ' 轮）'
      : modeLabel + ' · Enter 发送 · Shift+Enter 换行';
  }

  function renderSidebar() {
    els.sessionList.innerHTML = state.sessions.map((s) => {
      const active = s.id === state.currentSessionId;
      const flags = [];
      if (s.hasInterruptedTurn) flags.push('中断');
      if (s.forkedFrom) flags.push('分支');
      const flagText = flags.length ? ' · ' + flags.join('/') : '';
      return (
        '<div class="session-row">' +
          '<button type="button" class="nav-item' + (active ? ' active' : '') + '" data-session-id="' + escapeHtml(s.id) + '">' +
            '<div class="nav-item-title">' + escapeHtml(s.title) + '</div>' +
            '<div class="nav-item-meta"><span>' + s.turnCount + ' 轮 · 上下文 ' + s.contextTurnCount + escapeHtml(flagText) + '</span><span>' + escapeHtml(formatShortTime(s.updatedAt)) + '</span></div>' +
          '</button>' +
          '<button type="button" class="session-del-btn" data-delete-session="' + escapeHtml(s.id) + '" title="删除此会话">×</button>' +
        '</div>'
      );
    }).join('') || '<div style="padding:8px 10px;color:var(--text-muted);font-size:12px;">暂无会话</div>';

    els.traceCount.textContent = String(state.traces.length);
    els.traceList.innerHTML = state.traces.slice(0, 40).map((t) => {
      const active = t.roundId === state.selectedRoundId;
      const statusText = t.incomplete && !t.stopReason ? '不完整' : stopReasonLabel(t.stopReason);
      const label = (t.input || '未记录输入').replace(/\\s+/g, ' ');
      return (
        '<button type="button" class="nav-item' + (active ? ' active' : '') + '" data-round-id="' + escapeHtml(t.roundId) + '">' +
          '<div class="nav-item-title">' + escapeHtml(label) + '</div>' +
          '<div class="nav-item-meta"><span>' + escapeHtml(statusText) + ' · ' + t.stepCount + '步</span><span>' + escapeHtml(formatShortTime(t.startedAt)) + '</span></div>' +
        '</button>'
      );
    }).join('') || '<div style="padding:8px 10px;color:var(--text-muted);font-size:12px;">暂无轨迹记录</div>';
  }

  function renderApprovalCard(req) {
    if (!req) return '';
    const effectLabel = req.sideEffect === 'exec' ? '命令执行 (exec)' : '文件修改 (write)';
    return (
      '<div class="approval-card" data-approval-id="' + escapeHtml(req.id) + '">' +
        '<div class="approval-head">' +
          '<div class="approval-title"><span>🛡️</span><span>需要人工审批 · ' + escapeHtml(req.toolName) + '</span></div>' +
          '<span class="badge badge-neutral">' + escapeHtml(effectLabel) + '</span>' +
        '</div>' +
        '<div class="approval-summary">' + escapeHtml(req.summary) + '</div>' +
        '<pre class="approval-args">' + escapeHtml(req.argsPreview || '{}') + '</pre>' +
        '<div class="approval-actions">' +
          '<button type="button" class="btn-approval btn-approval-allow" data-approval-decision="allow_once" data-approval-req="' + escapeHtml(req.id) + '">✓ 允许本次</button>' +
          '<button type="button" class="btn-approval btn-approval-session" data-approval-decision="allow_session" data-approval-req="' + escapeHtml(req.id) + '">★ 本会话放行 ' + escapeHtml(req.toolName) + '</button>' +
          '<button type="button" class="btn-approval btn-approval-deny" data-approval-decision="deny" data-approval-req="' + escapeHtml(req.id) + '">✕ 拒绝</button>' +
        '</div>' +
      '</div>'
    );
  }

  function renderLiveRail(activeRun) {
    const order = ['preparing', 'model_request', 'tool_executing', 'finalizing'];
    const labels = {
      preparing: '组装上下文',
      model_request: '模型推理',
      tool_executing: '工具执行',
      finalizing: '整理回答',
    };
    const normalizedStage =
      activeRun.stage === 'stopping'
        ? 'finalizing'
        : activeRun.stage === 'awaiting_approval'
          ? 'tool_executing'
          : activeRun.stage;
    const currentIdx = Math.max(0, order.indexOf(normalizedStage));
    const elapsed = Math.max(0, Date.now() - new Date(activeRun.startedAt).getTime());

    const stepsHtml = order.map((key, idx) => {
      const cls = normalizedStage === key ? 'current' : idx < currentIdx ? 'done' : '';
      return '<div class="stage-step ' + cls + '"><span class="stage-pip"></span><span>' + labels[key] + '</span></div>';
    }).join('');

    const toolPill = activeRun.activeToolName
      ? '<span class="badge badge-info">' + escapeHtml(activeRun.activeToolName + (activeRun.activeToolPath ? ' · ' + activeRun.activeToolPath : '')) + '</span>'
      : '';

    const pendingApproval = state.info ? state.info.pendingApproval : null;

    return (
      '<div class="live-rail">' +
        '<div class="live-rail-top">' +
          '<div class="live-stage-text"><span class="status-dot running"></span><span>' + escapeHtml(activeRun.stageLabel) + '</span>' + toolPill + '</div>' +
          '<div class="live-controls">' +
            '<span class="live-timer" data-live-timer data-started-at="' + escapeHtml(activeRun.startedAt) + '">' + escapeHtml(formatDuration(elapsed)) + '</span>' +
            '<button type="button" class="btn-stop-inline" data-stop-run' + (activeRun.stopping ? ' disabled' : '') + '>' + (activeRun.stopping ? '正在取消…' : '■ 停止') + '</button>' +
          '</div>' +
        '</div>' +
        '<div class="stage-stepper">' + stepsHtml + '</div>' +
        renderApprovalCard(pendingApproval) +
      '</div>'
    );
  }

  function renderChat() {
    renderSessionTokenBadge();
    const session = state.sessionCache.get(state.currentSessionId);
    const activeRun = state.info ? state.info.activeRun : null;

    if (!session || session.turns.length === 0) {
      const budget = state.info && state.info.budget;
      const wsName = state.info ? state.info.workspaceName : 'Workspace';
      const toolsText = state.info && Array.isArray(state.info.toolNames) && state.info.toolNames.length > 0
        ? state.info.toolNames.join(' / ')
        : 'read_file';
      const specs = [
        '工作区 · ' + wsName,
        '工具 · ' + toolsText,
        budget ? '步数上限 · ' + budget.maxSteps : '有界循环',
        budget ? 'Token 上限 · ' + budget.maxTotalTokens.toLocaleString() : '透明脱敏轨迹',
      ];
      const starters = [
        { k: '项目概览', t: '请先读取 README.md，再简要解释 Harnevo 的定位和当前已实现的能力。' },
        { k: '核心循环', t: '请读取 src/kernel/loop.ts，梳理一次运行从开始到结束的关键约束和退出路径。' },
        { k: '安全边界', t: '请读取 src/plugins/redaction/index.ts 和 src/plugins/trace-jsonl/index.ts，说明脱敏与轨迹落盘机制。' },
      ];
      els.chatColumn.innerHTML =
        '<div class="welcome-stage">' +
          '<div class="welcome-eyebrow"><span>●</span><span>HARNEVO OBSERVATORY WORKBENCH</span></div>' +
          '<h1 class="welcome-title">以白盒视角，观测每一次推理与工具调用</h1>' +
          '<p class="welcome-desc">所有模型请求、只读文件读取与预算约束均在右侧以 Round → Request → Record 实时可视化，落盘与展示共享同一份脱敏记录。</p>' +
          '<div class="spec-strip">' + specs.map((s) => '<span class="spec-chip">' + escapeHtml(s) + '</span>').join('') + '</div>' +
          '<div class="prompt-grid">' +
            starters.map((s) => (
              '<button type="button" class="prompt-card" data-starter="' + escapeHtml(s.t) + '"' + (state.info && !state.info.runtimeReady ? ' disabled' : '') + '>' +
                '<span class="prompt-card-kicker">' + escapeHtml(s.k) + '</span>' +
                '<span class="prompt-card-text">' + escapeHtml(s.t) + '</span>' +
              '</button>'
            )).join('') +
          '</div>' +
        '</div>';
      return;
    }

    const html = session.turns.map((turn) => {
      const isRunning = turn.status === 'running' && activeRun && activeRun.turnId === turn.id;
      const isSelected = turn.roundId && turn.roundId === state.selectedRoundId;
      const statusBadge = '<span class="badge ' + badgeClassForStatus(turn.status) + '">' + escapeHtml(isRunning ? '执行中' : turn.status === 'interrupted' ? '进程中断' : stopReasonLabel(turn.stopReason, turn.detail)) + '</span>';
      const contextChip = turn.status !== 'running'
        ? (turn.includedInContext
            ? '<span class="badge badge-neutral" title="已加入同会话后续上下文">已入上下文</span>'
            : '<span class="badge badge-neutral" title="失败、取消或中断轮次不污染后续上下文">未入上下文</span>')
        : '';

      const metrics = [];
      if (typeof turn.durationMs === 'number') metrics.push('<span class="metric-chip">' + escapeHtml(formatDuration(turn.durationMs)) + '</span>');
      if (turn.usage) metrics.push('<span class="metric-chip">' + escapeHtml(formatTokens(turn.usage)) + '</span>');
      if (turn.status === 'completed') {
        metrics.push(
          '<button type="button" class="trace-jump-btn" data-fork-session="' + escapeHtml(turn.sessionId) + '" data-fork-turn="' + escapeHtml(turn.id) + '" title="从此轮分叉出一条独立新会话">⑂ 分叉</button>'
        );
      }
      if (turn.roundId) {
        metrics.push(
          '<button type="button" class="trace-jump-btn" data-select-round="' + escapeHtml(turn.roundId) + '">轨迹 #' + escapeHtml(turn.roundId.slice(0, 8)) + '</button>'
        );
      }

      const recoveryHtml = turn.status === 'interrupted'
        ? (function () {
            const rec = turn.recovery || { hasUnverifiedSideEffects: false, unverifiedEffects: [], summary: '上次运行异常中断，可选择重试或继续新提问。' };
            const risky = Boolean(rec.hasUnverifiedSideEffects);
            const effectsList = (rec.unverifiedEffects || []).length > 0
              ? '<ul class="recovery-effects">' + rec.unverifiedEffects.map((ef) => (
                  '<li>' + escapeHtml(ef.toolName + (ef.target ? '(' + ef.target + ')' : '') + ' · ' + ef.status) + '</li>'
                )).join('') + '</ul>'
              : '';
            const checkHtml = risky
              ? '<label class="recovery-check"><input type="checkbox" data-recovery-confirm="' + escapeHtml(turn.id) + '" />我已核对工作区状态，确认可安全重试</label>'
              : '<span style="color:var(--text-secondary);font-size:12px;">已核对轨迹，无未确认写/执行副作用</span>';
            return (
              '<div class="recovery-card' + (risky ? ' danger' : '') + '">' +
                '<div><strong>' + (risky ? '⚠️ 中断恢复（含未核实副作用）' : '↻ 中断恢复') + '</strong> · ' + escapeHtml(rec.summary) + '</div>' +
                effectsList +
                '<div class="recovery-actions">' +
                  checkHtml +
                  '<button type="button" class="btn-approval btn-approval-allow" data-resume-session="' + escapeHtml(turn.sessionId) + '" data-resume-turn="' + escapeHtml(turn.id) + '" data-resume-risky="' + (risky ? '1' : '0') + '"' + (activeRun ? ' disabled' : '') + '>↻ 重试此轮</button>' +
                '</div>' +
              '</div>'
            );
          })()
        : '';

      const streamPreview = isRunning && (turn.output || activeRun.streamingText)
        ? '<div class="markdown-body streaming-body" style="margin-top:12px;">' +
            renderSafeMarkdown(turn.output || activeRun.streamingText || '') +
            '<span class="stream-caret" aria-hidden="true"></span>' +
          '</div>'
        : '';

      const bodyHtml = isRunning
        ? renderLiveRail(activeRun) + streamPreview
        : (turn.output
            ? '<div class="markdown-body">' + renderSafeMarkdown(turn.output) + '</div>' + recoveryHtml
            : '<div style="color:var(--text-muted);font-size:13px;">本次运行未生成最终文本输出，可在右侧轨迹查看具体终止原因。</div>' + recoveryHtml);

      return (
        '<article class="turn-block">' +
          '<div class="user-row"><div class="user-bubble">' + escapeHtml(turn.input) + '</div></div>' +
          '<div class="assistant-card' + (isSelected ? ' selected-trace' : '') + '">' +
            '<div class="assistant-head">' +
              '<div class="assistant-id"><span class="assistant-name">Harnevo</span>' + statusBadge + contextChip + '</div>' +
              '<div class="assistant-metrics">' + metrics.join('') + '</div>' +
            '</div>' +
            bodyHtml +
          '</div>' +
        '</article>'
      );
    }).join('');

    els.chatColumn.innerHTML = html;
  }

  function describeRecord(record) {
    if (record.type === 'round_started') {
      return {
        label: 'ROUND STARTED',
        brief: 'thinking=' + (record.thinking || 'default'),
        meta: formatShortTime(record.at),
        kindClass: 'kind-round_started',
        tags: [
          record.thinking ? 'thinking: ' + record.thinking : 'thinking: default',
          record.budget ? 'maxSteps: ' + record.budget.maxSteps : '',
        ].filter(Boolean),
      };
    }
    if (record.type === 'model_request') {
      const msgCount = record.snapshot && Array.isArray(record.snapshot.messages) ? record.snapshot.messages.length : 0;
      return {
        label: 'MODEL REQUEST',
        brief: (record.requestId ? record.requestId.split('/').pop() : 'request') + ' · ' + msgCount + ' 条消息入模',
        meta: formatShortTime(record.at),
        kindClass: 'kind-model_request',
        tags: [record.requestId || ''],
      };
    }
    if (record.type === 'model_response') {
      const resp = record.response || {};
      const calls = resp.message && Array.isArray(resp.message.toolCalls) ? resp.message.toolCalls : [];
      const brief = calls.length > 0
        ? '请求调用 ' + calls.map((c) => c.name).join(', ')
        : 'finish=' + (resp.finishReason || 'unknown');
      const tags = ['finish: ' + (resp.finishReason || 'unknown')];
      if (resp.usage) {
        tags.push('in: ' + resp.usage.inputTokens, 'out: ' + resp.usage.outputTokens);
        const rate = computeCacheRate(resp.usage);
        if (rate !== null) {
          tags.push('cache-read: ' + resp.usage.cachedInputTokens + ' (' + (rate * 100).toFixed(1) + '%)');
        }
        if (typeof resp.usage.cacheCreationInputTokens === 'number' && resp.usage.cacheCreationInputTokens > 0) {
          tags.push('cache-write: ' + resp.usage.cacheCreationInputTokens);
        }
      } else {
        tags.push('usage: 未知');
      }
      return {
        label: 'MODEL RESPONSE',
        brief,
        meta: typeof record.durationMs === 'number' ? formatDuration(record.durationMs) : formatShortTime(record.at),
        kindClass: 'kind-model_response',
        tags,
      };
    }
    if (record.type === 'tool_result') {
      const res = record.result || {};
      return {
        label: 'TOOL RESULT',
        brief: 'callId=' + (res.callId || '') + ' · status=' + (res.status || 'unknown'),
        meta: typeof record.durationMs === 'number' ? formatDuration(record.durationMs) : formatShortTime(record.at),
        kindClass: res.status === 'success' ? 'kind-tool_result' : 'kind-error',
        tags: ['status: ' + (res.status || 'unknown'), res.rawOutput ? '含受限原始输出' : '未裁剪'],
      };
    }
    if (record.type === 'hook_event') {
      return {
        label: 'HOOK EVENT',
        brief: (record.hook || 'hook') + ' · ' + (record.phase || '') + ' -> ' + (record.action || ''),
        meta: formatShortTime(record.at),
        kindClass: record.action === 'hook_error' || record.action === 'abort' || record.action === 'force_wrap_up' ? 'kind-error' : 'kind-model_request',
        tags: [record.phase || '', record.action || '', record.detail ? 'detail: ' + record.detail : ''].filter(Boolean),
      };
    }
    if (record.type === 'round_finished') {
      const ok = record.stopReason === 'completed';
      return {
        label: 'ROUND FINISHED',
        brief: stopReasonLabel(record.stopReason, record.detail),
        meta: typeof record.durationMs === 'number' ? formatDuration(record.durationMs) : formatShortTime(record.at),
        kindClass: ok ? 'kind-round_finished' : 'kind-error',
        tags: ['stopReason: ' + record.stopReason, record.detail ? 'detail: ' + record.detail : ''].filter(Boolean),
      };
    }
    return {
      label: String(record.type || 'EVENT').toUpperCase(),
      brief: '',
      meta: formatShortTime(record.at),
      kindClass: '',
      tags: [],
    };
  }

  function renderInspector() {
    els.modeTimelineBtn.classList.toggle('active', state.inspectorMode === 'timeline');
    els.modeJsonBtn.classList.toggle('active', state.inspectorMode === 'json');

    const roundId = state.selectedRoundId;
    const detail = roundId ? state.traceCache.get(roundId) : null;

    if (!roundId || !detail) {
      els.inspectorSubtitle.textContent = '选择一次回答或左侧历史轨迹以检视';
      els.inspectorSummary.style.display = 'none';
      els.copyTraceBtn.disabled = true;
      els.inspectorBody.innerHTML =
        '<div class="inspector-empty">' +
          '<div class="inspector-empty-title">白盒轨迹检视器待命</div>' +
          '<div style="font-size:12.5px;max-width:260px;">提交问题后，这里将实时呈现脱敏后的 Round → Request → Record 执行链路。</div>' +
        '</div>';
      return;
    }

    const s = detail.summary;
    els.copyTraceBtn.disabled = false;
    els.inspectorSubtitle.textContent = 'Round ' + s.roundId.slice(0, 12) + (s.fileName ? ' · ' + s.fileName : '');
    els.inspectorSummary.style.display = 'flex';

    const statusBadge = '<span class="badge ' + badgeClassForStatus(s.stopReason || (s.incomplete ? 'running' : 'completed')) + '">' +
      escapeHtml(s.stopReason ? stopReasonLabel(s.stopReason, s.detail) : (s.incomplete ? '进行中 / 未结束' : '已完成')) +
      '</span>';
    const thinkingBadge = '<span class="badge badge-neutral">thinking: ' + escapeHtml(s.thinking || 'default') + '</span>';
    const sourceBadge = '<span class="badge badge-neutral">' + (s.source === 'live' ? '实时同步' : 'runs/ 只读') + '</span>';

    const incompleteHtml = s.incomplete && (!state.info || !state.info.activeRun || state.info.activeRun.roundId !== s.roundId)
      ? '<div class="incomplete-notice">此轨迹缺少结束事件' + (s.malformedLines > 0 ? '或含 ' + s.malformedLines + ' 行截断记录' : '') + '，仅以只读方式标为「不完整」。</div>'
      : '';

    const cacheRate = computeCacheRate(s.usage);
    const tokenMainValue = s.usage
      ? ((s.usage.inputTokens + s.usage.outputTokens).toLocaleString() + ' tok')
      : '未知';
    const tokenSubMeta = s.usage
      ? ('in ' + s.usage.inputTokens.toLocaleString() + ' · out ' + s.usage.outputTokens.toLocaleString())
      : '';
    const cacheMainValue = cacheRate !== null
      ? (s.usage.cachedInputTokens.toLocaleString() + ' (' + (cacheRate * 100).toFixed(1) + '%)')
      : '未返回';
    const cacheSubMeta = s.usage && cacheRate !== null
      ? (
          '未命中 ' + Math.max(0, s.usage.inputTokens - s.usage.cachedInputTokens).toLocaleString() +
          (typeof s.usage.cacheCreationInputTokens === 'number' && s.usage.cacheCreationInputTokens > 0
            ? ' · 写 ' + s.usage.cacheCreationInputTokens.toLocaleString()
            : '')
        )
      : '';

    els.inspectorSummary.innerHTML =
      '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' + statusBadge + thinkingBadge + sourceBadge + '</div>' +
      '<div class="metric-grid">' +
        '<div class="metric-box"><div class="metric-label">模型步数 / 工具</div><div class="metric-value">' + s.stepCount + ' / ' + s.toolCallCount + '</div></div>' +
        '<div class="metric-box"><div class="metric-label">总耗时</div><div class="metric-value">' + escapeHtml(formatDuration(s.durationMs)) + '</div></div>' +
        '<div class="metric-box" title="' + escapeHtml(formatTokenTooltip(s.usage)) + '"><div class="metric-label">Token 总量</div><div class="metric-value">' + escapeHtml(tokenMainValue) + '</div>' + (tokenSubMeta ? '<div class="metric-sub" style="font-size:11px;color:var(--text-muted);margin-top:2px;">' + escapeHtml(tokenSubMeta) + '</div>' : '') + '</div>' +
        '<div class="metric-box" title="' + escapeHtml(formatTokenTooltip(s.usage)) + '"><div class="metric-label">缓存命中</div><div class="metric-value">' + escapeHtml(cacheMainValue) + '</div>' + (cacheSubMeta ? '<div class="metric-sub" style="font-size:11px;color:var(--text-muted);margin-top:2px;">' + escapeHtml(cacheSubMeta) + '</div>' : '') + '</div>' +
      '</div>' +
      renderInspectorMemoryCard(detail) +
      incompleteHtml;

    if (state.inspectorMode === 'json') {
      const jsonl = detail.records.map((r) => JSON.stringify(r, null, 2)).join('\\n\\n');
      els.inspectorBody.innerHTML = '<pre class="json-viewer">' + escapeHtml(jsonl || '[]') + '</pre>';
      return;
    }

    const nodes = detail.records.map((record) => {
      const meta = describeRecord(record);
      const key = s.roundId + ':' + record.seq;
      const expanded = state.expandedSeqs.has(key);
      const tagsHtml = meta.tags.map((t) => '<span class="badge badge-neutral">' + escapeHtml(t) + '</span>').join('');
      const bodyHtml = expanded
        ? '<div class="trace-node-body"><div class="trace-kv">' + tagsHtml + '</div><pre class="json-viewer">' + escapeHtml(JSON.stringify(record, null, 2)) + '</pre></div>'
        : '';

      return (
        '<div class="trace-node ' + meta.kindClass + '">' +
          '<button type="button" class="trace-node-head" data-toggle-seq="' + escapeHtml(key) + '">' +
            '<div class="trace-node-left">' +
              '<span class="trace-seq">#' + record.seq + '</span>' +
              '<span class="trace-kind">' + escapeHtml(meta.label) + '</span>' +
              '<span class="trace-brief">' + escapeHtml(meta.brief) + '</span>' +
            '</div>' +
            '<div class="trace-node-right"><span>' + escapeHtml(meta.meta) + '</span><span>' + (expanded ? '▾' : '▸') + '</span></div>' +
          '</button>' +
          bodyHtml +
        '</div>'
      );
    }).join('');

    els.inspectorBody.innerHTML = '<div class="timeline">' + (nodes || '<div style="color:var(--text-muted);font-size:12px;">等待首条脱敏事件落盘…</div>') + '</div>';
  }

  function scrollChatToBottom() {
    requestAnimationFrame(() => {
      els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
    });
  }

  function startTimerLoop() {
    if (state.timerHandle) return;
    state.timerHandle = setInterval(() => {
      const timerEls = document.querySelectorAll('[data-live-timer]');
      timerEls.forEach((el) => {
        const iso = el.getAttribute('data-started-at');
        if (!iso) return;
        const elapsed = Math.max(0, Date.now() - new Date(iso).getTime());
        el.textContent = formatDuration(elapsed);
      });
    }, 100);
  }

  function upsertSessionSummary(detail) {
    state.sessionCache.set(detail.id, detail);
    const summary = {
      id: detail.id,
      title: detail.title,
      createdAt: detail.createdAt,
      updatedAt: detail.updatedAt,
      turnCount: detail.turnCount,
      contextTurnCount: detail.contextTurnCount,
      lastRoundId: detail.lastRoundId,
    };
    const idx = state.sessions.findIndex((s) => s.id === detail.id);
    if (idx >= 0) state.sessions[idx] = summary;
    else state.sessions.unshift(summary);
    state.sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  function upsertTraceSummary(summary) {
    const idx = state.traces.findIndex((t) => t.roundId === summary.roundId);
    if (idx >= 0) state.traces[idx] = summary;
    else state.traces.unshift(summary);
    state.traces.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  async function selectSession(sessionId) {
    state.currentSessionId = sessionId;
    const detail = await apiFetch('/api/sessions/' + encodeURIComponent(sessionId));
    upsertSessionSummary(detail);
    if (detail.lastRoundId) {
      await selectTrace(detail.lastRoundId, false);
    }
    renderTopbar();
    renderSidebar();
    renderChat();
    scrollChatToBottom();
  }

  async function selectTrace(roundId, openMobileTrace) {
    state.selectedRoundId = roundId;
    state.autoFollowLiveTrace = Boolean(state.info && state.info.activeRun && state.info.activeRun.roundId === roundId);
    if (!state.traceCache.has(roundId)) {
      try {
        const detail = await apiFetch('/api/traces/' + encodeURIComponent(roundId));
        state.traceCache.set(roundId, detail);
      } catch (err) {
        showToast(err.message || '读取轨迹失败');
      }
    }
    if (openMobileTrace && window.innerWidth <= 1080) {
      state.mobileView = 'trace';
      applyLayoutState();
    }
    renderSidebar();
    renderChat();
    renderInspector();
  }

  async function createNewSession() {
    try {
      const detail = await apiFetch('/api/sessions', { method: 'POST', body: JSON.stringify({}) });
      upsertSessionSummary(detail);
      state.currentSessionId = detail.id;
      renderTopbar();
      renderSidebar();
      renderChat();
      els.composerInput.focus();
      showToast('已创建全新会话');
    } catch (err) {
      showToast(err.message || '创建会话失败');
    }
  }

  async function forkSessionAtTurn(sessionId, upToTurnId) {
    try {
      const forked = await apiFetch('/api/sessions/' + encodeURIComponent(sessionId) + '/fork', {
        method: 'POST',
        body: JSON.stringify({ upToTurnId }),
      });
      upsertSessionSummary(forked);
      state.currentSessionId = forked.id;
      renderTopbar();
      renderSidebar();
      renderChat();
      showToast('已分叉创建新会话分支');
    } catch (err) {
      showToast(err.message || '分叉会话失败');
    }
  }

  async function deleteSessionById(sessionId) {
    try {
      await apiFetch('/api/sessions/' + encodeURIComponent(sessionId), { method: 'DELETE' });
      state.sessionCache.delete(sessionId);
      await hydrateAll(true);
      showToast('已删除会话');
    } catch (err) {
      showToast(err.message || '删除会话失败');
    }
  }

  async function resumeInterruptedTurn(sessionId, turnId, risky) {
    let confirmSideEffectsChecked = false;
    if (risky) {
      const cb = document.querySelector('[data-recovery-confirm="' + CSS.escape(turnId) + '"]');
      confirmSideEffectsChecked = Boolean(cb && cb.checked);
      if (!confirmSideEffectsChecked) {
        showToast('请先核对工作区状态并勾选确认框后再重试');
        return;
      }
    }
    try {
      await apiFetch(
        '/api/sessions/' + encodeURIComponent(sessionId) + '/turns/' + encodeURIComponent(turnId) + '/resume',
        {
          method: 'POST',
          body: JSON.stringify({ confirmSideEffectsChecked }),
        },
      );
      showToast('已发起重试');
    } catch (err) {
      showToast(err.message || '重试失败');
    }
  }

  async function submitPrompt(text) {
    const input = (text !== undefined ? text : els.composerInput.value).trim();
    if (!input) return;
    if (!state.currentSessionId) {
      await createNewSession();
    }
    if (state.info && state.info.activeRun) {
      showToast('当前已有运行中的任务，请先等待或停止');
      return;
    }
    state.autoFollowLiveTrace = true;
    els.composerInput.value = '';
    autoResizeInput();
    try {
      await apiFetch('/api/sessions/' + encodeURIComponent(state.currentSessionId) + '/runs', {
        method: 'POST',
        body: JSON.stringify({ input }),
      });
    } catch (err) {
      els.composerInput.value = input;
      autoResizeInput();
      showToast(err.message || '提交问题失败');
    }
  }

  async function stopActiveRun() {
    try {
      await apiFetch('/api/runs/stop', { method: 'POST', body: JSON.stringify({}) });
      showToast('已发送停止信号，正在安全结算轨迹…');
    } catch (err) {
      showToast(err.message || '停止失败');
    }
  }

  async function changePermissionMode(nextMode) {
    try {
      const res = await apiFetch('/api/permission', {
        method: 'POST',
        body: JSON.stringify({ permissionMode: nextMode }),
      });
      if (state.info) {
        state.info.mode = res.mode;
        state.info.permissionMode = res.permissionMode;
        state.info.toolNames = res.toolNames || [];
        if (res.budget) state.info.budget = res.budget;
        state.info.sessionGrants = res.sessionGrants || [];
      }
      renderTopbar();
      renderChat();
      showToast('已切换至 ' + permissionModeText(res.permissionMode));
    } catch (err) {
      renderTopbar();
      showToast(err.message || '切换权限模式失败');
    }
  }

  async function clearSessionGrants() {
    try {
      await apiFetch('/api/permission/grants/clear', { method: 'POST', body: JSON.stringify({}) });
      if (state.info) state.info.sessionGrants = [];
      renderTopbar();
      showToast('已清空本会话免审批授权');
    } catch (err) {
      showToast(err.message || '清空授权失败');
    }
  }

  async function resolvePendingApproval(requestId, decision) {
    try {
      await apiFetch('/api/approvals/' + encodeURIComponent(requestId) + '/resolve', {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      if (state.info && state.info.pendingApproval && state.info.pendingApproval.id === requestId) {
        state.info.pendingApproval = null;
      }
      renderTopbar();
      renderChat();
    } catch (err) {
      showToast(err.message || '提交审批失败');
    }
  }

  function handleStreamEvent(ev) {
    if (typeof ev.id === 'number' && ev.id > state.lastEventId) {
      state.lastEventId = ev.id;
    }
    if (!state.info) return;

    if (ev.type === 'run_started') {
      state.info.activeRun = ev.activeRun;
      const session = state.sessionCache.get(ev.sessionId);
      if (session) {
        const exists = session.turns.some((t) => t.id === ev.turn.id);
        if (!exists) session.turns.push(ev.turn);
        session.turnCount = session.turns.length;
        session.updatedAt = ev.turn.startedAt;
        if (session.title === '新对话') {
          const clean = ev.turn.input.replace(/\\s+/g, ' ').trim();
          session.title = clean.length > 26 ? clean.slice(0, 26) + '…' : clean;
        }
        upsertSessionSummary(session);
      }
      renderTopbar();
      renderSidebar();
      renderChat();
      scrollChatToBottom();
      return;
    }

    if (ev.type === 'run_stage') {
      state.info.activeRun = ev.activeRun;
      renderTopbar();
      renderChat();
      return;
    }

    if (ev.type === 'trace_record') {
      state.info.activeRun = ev.activeRun;
      upsertTraceSummary(ev.summary);
      let cached = state.traceCache.get(ev.roundId);
      if (!cached) {
        cached = { summary: ev.summary, records: [] };
        state.traceCache.set(ev.roundId, cached);
      } else {
        cached.summary = ev.summary;
      }
      if (!cached.records.some((r) => r.seq === ev.record.seq)) {
        cached.records.push(ev.record);
        cached.records.sort((a, b) => a.seq - b.seq);
      }
      if (ev.sessionId && ev.turnId) {
        const session = state.sessionCache.get(ev.sessionId);
        if (session) {
          const turn = session.turns.find((t) => t.id === ev.turnId);
          if (turn && !turn.roundId) turn.roundId = ev.roundId;
          session.lastRoundId = ev.roundId;
          upsertSessionSummary(session);
        }
      }
      if (state.autoFollowLiveTrace || !state.selectedRoundId) {
        state.selectedRoundId = ev.roundId;
      }
      renderTopbar();
      renderSidebar();
      renderChat();
      renderInspector();
      return;
    }

    if (ev.type === 'project_switched') {
      state.info = ev.state;
      state.sessions = [];
      state.sessionCache.clear();
      state.currentSessionId = null;
      state.traces = [];
      state.traceCache.clear();
      state.selectedRoundId = null;
      state.evalDetailCache.clear();
      state.evalComparison = null;
      state.memoryData = null;
      state.expandedMemorySlots.clear();
      state.memoryEpisodesCache.clear();
      closeProjectModal();
      reloadActiveProjectData().then(() => {
        showToast('已切换项目：' + (ev.project && ev.project.name ? ev.project.name : ev.state.workspaceName) + '（权限已安全回落为 ask）');
      }).catch(() => {});
      return;
    }

    if (ev.type === 'permission_changed') {
      state.info.mode = ev.mode;
      state.info.permissionMode = ev.permissionMode;
      state.info.toolNames = ev.toolNames || [];
      if (ev.budget) state.info.budget = ev.budget;
      state.info.sessionGrants = ev.sessionGrants || [];
      renderTopbar();
      renderChat();
      return;
    }

    if (ev.type === 'approval_required') {
      state.info.pendingApproval = ev.request;
      if (ev.activeRun !== undefined) state.info.activeRun = ev.activeRun;
      renderTopbar();
      renderChat();
      scrollChatToBottom();
      return;
    }

    if (ev.type === 'text_delta') {
      if (state.info.activeRun && state.info.activeRun.turnId === ev.turnId) {
        state.info.activeRun.streamingText = (state.info.activeRun.streamingText || '') + ev.delta;
      }
      const session = state.sessionCache.get(ev.sessionId);
      if (session) {
        const turn = session.turns.find((t) => t.id === ev.turnId);
        if (turn) {
          turn.output = (turn.output || '') + ev.delta;
        }
      }
      renderChat();
      scrollChatToBottom();
      return;
    }

    if (ev.type === 'context_stats') {
      state.info.contextStats = ev.stats;
      renderTopbar();
      return;
    }

    if (ev.type === 'memory_changed') {
      if (ev.snapshot) {
        if (state.memoryData) state.memoryData.snapshot = ev.snapshot;
        else state.memoryData = { snapshot: ev.snapshot, lastRecall: state.info ? state.info.lastMemoryRecall : null, consolidating: false };
        state.info.memoryMode = ev.snapshot.mode;
        state.info.memorySlotCount = ev.snapshot.activeSlotCount;
        state.info.memoryPendingCount = ev.snapshot.pendingEpisodeCount;
      }
      renderTopbar();
      if (state.mainView === 'memory') renderMemoryCenter();
      return;
    }

    if (ev.type === 'memory_recall') {
      state.info.lastMemoryRecall = ev.recall || null;
      if (state.memoryData) state.memoryData.lastRecall = ev.recall || null;
      renderInspector();
      if (state.mainView === 'memory') renderMemoryCenter();
      return;
    }

    if (ev.type === 'approval_resolved') {
      if (state.info.pendingApproval && state.info.pendingApproval.id === ev.requestId) {
        state.info.pendingApproval = null;
      }
      state.info.sessionGrants = ev.sessionGrants || [];
      if (ev.activeRun !== undefined) state.info.activeRun = ev.activeRun;
      renderTopbar();
      renderChat();
      return;
    }

    if (ev.type === 'run_finished') {
      state.info.activeRun = null;
      state.info.pendingApproval = null;
      if (ev.summary) {
        upsertTraceSummary(ev.summary);
        const cached = state.traceCache.get(ev.summary.roundId);
        if (cached) cached.summary = ev.summary;
      }
      const session = state.sessionCache.get(ev.sessionId);
      if (session) {
        const idx = session.turns.findIndex((t) => t.id === ev.turn.id);
        if (idx >= 0) session.turns[idx] = ev.turn;
        else session.turns.push(ev.turn);
        session.turnCount = session.turns.length;
        session.contextTurnCount = session.turns.filter((t) => t.includedInContext).length;
        session.updatedAt = ev.turn.finishedAt || ev.at;
        if (ev.turn.roundId) session.lastRoundId = ev.turn.roundId;
        upsertSessionSummary(session);
      }
      renderTopbar();
      renderSidebar();
      renderChat();
      renderInspector();
      scrollChatToBottom();
    }
  }

  let eventSource = null;
  function connectSse() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    const qs = state.lastEventId > 0 ? '?lastEventId=' + state.lastEventId : '';
    const es = new EventSource('/api/events' + qs);
    eventSource = es;

    es.onopen = () => {
      state.sseConnected = true;
    };
    es.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data);
        handleStreamEvent(parsed);
      } catch {
        // 忽略非 JSON 心跳或未知帧
      }
    };
    es.onerror = () => {
      state.sseConnected = false;
      es.close();
      setTimeout(() => {
        connectSse();
        hydrateAll(true).catch(() => {});
      }, 1500);
    };
  }

  async function hydrateAll(silent) {
    const [info, sessions, traces] = await Promise.all([
      apiFetch('/api/state'),
      apiFetch('/api/sessions'),
      apiFetch('/api/traces'),
    ]);
    state.info = info;
    state.sessions = sessions.sessions || [];
    state.traces = traces.traces || [];

    if (!state.currentSessionId || !state.sessions.some((s) => s.id === state.currentSessionId)) {
      state.currentSessionId = state.sessions[0] ? state.sessions[0].id : null;
    }
    if (state.currentSessionId) {
      const detail = await apiFetch('/api/sessions/' + encodeURIComponent(state.currentSessionId));
      upsertSessionSummary(detail);
    }

    const preferredRound = (info.activeRun && info.activeRun.roundId)
      || state.selectedRoundId
      || (state.traces[0] && state.traces[0].roundId)
      || null;
    if (preferredRound) {
      state.selectedRoundId = preferredRound;
      if (!state.traceCache.has(preferredRound) || silent) {
        const traceDetail = await apiFetch('/api/traces/' + encodeURIComponent(preferredRound)).catch(() => null);
        if (traceDetail) state.traceCache.set(preferredRound, traceDetail);
      }
    }

    renderTopbar();
    renderSidebar();
    renderChat();
    renderInspector();
    if (!silent) scrollChatToBottom();
  }

  async function reloadActiveProjectData() {
    const [info, sessRes, traceRes] = await Promise.all([
      apiFetch('/api/state'),
      apiFetch('/api/sessions'),
      apiFetch('/api/traces'),
    ]);
    state.info = info;
    state.sessions = sessRes.sessions || [];
    state.traces = traceRes.traces || [];
    if (state.sessions.length > 0) {
      await selectSession(state.sessions[0].id);
    } else {
      state.currentSessionId = null;
    }
    renderTopbar();
    renderSidebar();
    renderChat();
    renderInspector();
    if (state.mainView === 'eval') {
      loadEvalRuns(true).catch(() => {});
    } else if (state.mainView === 'memory') {
      loadMemoryState(true).catch(() => {});
    }
  }

  function renderProjectList() {
    if (!els.projectList) return;
    const list = state.projects || [];
    if (list.length === 0) {
      els.projectList.innerHTML = '<div style="padding:16px;text-align:center;color:var(--text-muted);font-size:12.5px;">暂无已登记项目，请在上方输入路径或选择目录打开。</div>';
      return;
    }
    els.projectList.innerHTML = list.map((p) => {
      const badges = [];
      if (p.active) badges.push('<span class="badge badge-ok">当前项目</span>');
      if (p.gitBranch) badges.push('<span class="badge badge-neutral">git:' + escapeHtml(p.gitBranch) + '</span>');
      else if (p.isGitRepo) badges.push('<span class="badge badge-neutral">git</span>');
      badges.push('<span class="badge badge-neutral">' + (p.storageMode === 'isolated' ? '隔离存储' : '本地 runs') + '</span>');
      if (!p.exists) badges.push('<span class="badge badge-error">目录不存在</span>');

      const switchBtn = p.active
        ? ''
        : '<button type="button" class="btn-project-primary" style="height:28px;padding:0 10px;font-size:12px;" data-switch-project-path="' + escapeHtml(p.path) + '"' + (!p.exists ? ' disabled' : '') + '>切换</button>';
      const removeBtn = p.active
        ? ''
        : '<button type="button" class="icon-btn" style="height:28px;padding:0 8px;font-size:12px;" data-remove-project-id="' + escapeHtml(p.id) + '" title="仅从列表移除，不删除磁盘文件">移除</button>';

      return (
        '<div class="project-item' + (p.active ? ' active' : '') + '">' +
          '<div class="project-item-main">' +
            '<div class="project-item-top"><span class="project-item-name">' + escapeHtml(p.name) + '</span>' + badges.join('') + '</div>' +
            '<div class="project-item-path" title="' + escapeHtml(p.path) + '">' + escapeHtml(p.path) + '</div>' +
          '</div>' +
          '<div class="project-item-actions">' + switchBtn + removeBtn + '</div>' +
        '</div>'
      );
    }).join('');
  }

  function renderDirectoryBrowser() {
    if (!els.projectBrowser) return;
    els.projectBrowser.style.display = state.browserOpen ? 'flex' : 'none';
    if (!state.browserOpen) return;
    const data = state.browserData;
    if (!data) {
      els.browserCurrentPath.textContent = '加载中…';
      els.browserEntryList.innerHTML = '';
      return;
    }
    els.browserCurrentPath.textContent = data.currentPath;
    els.browserCurrentPath.title = data.currentPath;
    els.browserUpBtn.disabled = !data.parentPath;
    els.browserSelectCurrentBtn.disabled = !data.canSelectCurrent;
    const items = data.entries || [];
    els.browserEntryList.innerHTML = items.length > 0
      ? items.map((entry) => (
          '<button type="button" class="browser-item" data-browse-dir="' + escapeHtml(entry.path) + '">' +
            '<span>📁 ' + escapeHtml(entry.name) + '</span>' +
            (entry.isGitRepo ? '<span class="badge badge-neutral">git</span>' : '') +
          '</button>'
        )).join('')
      : '<div style="padding:10px;color:var(--text-muted);font-size:12px;">当前目录下无子文件夹</div>';
  }

  async function loadDirBrowser(targetPath) {
    try {
      const qs = targetPath ? '?path=' + encodeURIComponent(targetPath) : '';
      state.browserData = await apiFetch('/api/fs/browse' + qs);
      if (els.projectPathInput && state.browserData && state.browserData.currentPath) {
        els.projectPathInput.value = state.browserData.currentPath;
      }
      renderDirectoryBrowser();
    } catch (err) {
      showToast(err.message || '浏览目录失败');
    }
  }

  async function openProjectModal() {
    if (state.info && state.info.activeRun) {
      showToast('任务运行中，暂不可切换项目');
      return;
    }
    state.projectModalOpen = true;
    if (els.projectModal) els.projectModal.style.display = 'flex';
    if (els.projectPathInput && state.info) {
      els.projectPathInput.value = state.info.workspaceRoot || '';
    }
    try {
      const res = await apiFetch('/api/projects');
      state.projects = res.projects || [];
      renderProjectList();
    } catch (err) {
      showToast(err.message || '加载项目列表失败');
    }
  }

  function closeProjectModal() {
    state.projectModalOpen = false;
    state.browserOpen = false;
    if (els.projectModal) els.projectModal.style.display = 'none';
    if (els.projectBrowser) els.projectBrowser.style.display = 'none';
  }

  async function switchToProject(targetPath) {
    const clean = String(targetPath || '').trim();
    if (!clean) {
      showToast('请输入目标项目目录路径');
      return;
    }
    try {
      if (els.projectOpenBtn) els.projectOpenBtn.disabled = true;
      const res = await apiFetch('/api/projects/switch', {
        method: 'POST',
        body: JSON.stringify({ path: clean }),
      });
      state.projects = res.projects || [];
      state.info = res.state;
      state.sessions = [];
      state.sessionCache.clear();
      state.currentSessionId = null;
      state.traces = [];
      state.traceCache.clear();
      state.selectedRoundId = null;
      state.evalDetailCache.clear();
      state.evalComparison = null;
      state.memoryData = null;
      state.expandedMemorySlots.clear();
      state.memoryEpisodesCache.clear();
      closeProjectModal();
      await reloadActiveProjectData();
      showToast('已切换到项目：' + res.project.name + '（权限已重置为 ask）');
    } catch (err) {
      showToast(err.message || '切换项目失败');
    } finally {
      if (els.projectOpenBtn) els.projectOpenBtn.disabled = false;
    }
  }

  async function pickNativeProject() {
    try {
      if (els.projectPickBtn) els.projectPickBtn.disabled = true;
      const res = await apiFetch('/api/projects/pick', { method: 'POST', body: '{}' });
      if (res.status === 'selected' && res.path) {
        if (els.projectPathInput) els.projectPathInput.value = res.path;
        await switchToProject(res.path);
      } else if (res.status === 'unsupported') {
        state.browserOpen = true;
        renderDirectoryBrowser();
        await loadDirBrowser(state.info ? state.info.workspaceRoot : '');
        showToast(res.message || '已打开内置目录浏览器');
      } else if (res.status === 'error') {
        showToast(res.message || '打开系统选择器失败');
      }
    } catch (err) {
      showToast(err.message || '选择目录失败');
    } finally {
      if (els.projectPickBtn) els.projectPickBtn.disabled = false;
    }
  }

  async function removeProjectEntry(projectId) {
    try {
      const res = await apiFetch('/api/projects/' + encodeURIComponent(projectId), { method: 'DELETE' });
      state.projects = res.projects || [];
      renderProjectList();
      showToast('已从项目列表移除（磁盘文件未受影响）');
    } catch (err) {
      showToast(err.message || '移除项目失败');
    }
  }

  function autoResizeInput() {
    els.composerInput.style.height = 'auto';
    els.composerInput.style.height = Math.min(180, Math.max(44, els.composerInput.scrollHeight)) + 'px';
  }

  function bindEvents() {
    els.newSessionBtn.addEventListener('click', createNewSession);

    if (els.workspaceBadge) {
      els.workspaceBadge.addEventListener('click', openProjectModal);
    }
    if (els.projectModalCloseBtn) {
      els.projectModalCloseBtn.addEventListener('click', closeProjectModal);
    }
    if (els.projectOpenBtn) {
      els.projectOpenBtn.addEventListener('click', () => {
        switchToProject(els.projectPathInput ? els.projectPathInput.value : '');
      });
    }
    if (els.projectPathInput) {
      els.projectPathInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          switchToProject(els.projectPathInput.value);
        } else if (e.key === 'Escape') {
          closeProjectModal();
        }
      });
    }
    if (els.projectPickBtn) {
      els.projectPickBtn.addEventListener('click', pickNativeProject);
    }
    if (els.projectBrowseToggleBtn) {
      els.projectBrowseToggleBtn.addEventListener('click', () => {
        state.browserOpen = !state.browserOpen;
        renderDirectoryBrowser();
        if (state.browserOpen) {
          loadDirBrowser((els.projectPathInput && els.projectPathInput.value) || (state.info && state.info.workspaceRoot) || '');
        }
      });
    }
    if (els.browserUpBtn) {
      els.browserUpBtn.addEventListener('click', () => {
        if (state.browserData && state.browserData.parentPath) {
          loadDirBrowser(state.browserData.parentPath);
        }
      });
    }
    if (els.browserSelectCurrentBtn) {
      els.browserSelectCurrentBtn.addEventListener('click', () => {
        if (state.browserData && state.browserData.currentPath) {
          switchToProject(state.browserData.currentPath);
        }
      });
    }

    if (els.permissionSelect) {
      els.permissionSelect.addEventListener('change', (e) => {
        const next = e.target && e.target.value;
        if (next) changePermissionMode(next);
      });
    }
    if (els.memorySelect) {
      els.memorySelect.addEventListener('change', (e) => {
        const next = e.target && e.target.value;
        if (next) changeMemoryMode(next);
      });
    }
    if (els.grantsClearBtn) {
      els.grantsClearBtn.addEventListener('click', clearSessionGrants);
    }

    if (els.navChatBtn) els.navChatBtn.addEventListener('click', () => setMainView('chat'));
    if (els.navMemoryBtn) els.navMemoryBtn.addEventListener('click', () => setMainView('memory'));
    if (els.navEvalBtn) els.navEvalBtn.addEventListener('click', () => setMainView('eval'));
    if (els.memoryConsolidateBtn) {
      els.memoryConsolidateBtn.addEventListener('click', () => {
        consolidateMemoryNow();
      });
    }
    if (els.memoryRefreshBtn) {
      els.memoryRefreshBtn.addEventListener('click', () => {
        loadMemoryState(false)
          .then(() => showToast('已刷新长期记忆状态'))
          .catch(() => {});
      });
    }
    if (els.memoryClearBtn) {
      els.memoryClearBtn.addEventListener('click', () => {
        clearAllMemory();
      });
    }
    if (els.evalRefreshBtn) {
      els.evalRefreshBtn.addEventListener('click', () => {
        loadEvalRuns(true)
          .then(() => showToast('已刷新评测记录'))
          .catch((err) => showToast(err.message || '刷新失败'));
      });
    }
    if (els.evalSubDetailBtn) {
      els.evalSubDetailBtn.addEventListener('click', () => {
        state.evalSubView = 'detail';
        renderEvalCenter();
      });
    }
    if (els.evalSubCompareBtn) {
      els.evalSubCompareBtn.addEventListener('click', () => {
        state.evalSubView = 'compare';
        loadEvalComparison();
      });
    }

    els.toggleSidebarBtn.addEventListener('click', () => {
      state.sidebarCollapsed = !state.sidebarCollapsed;
      applyLayoutState();
    });

    els.toggleInspectorBtn.addEventListener('click', () => {
      state.inspectorCollapsed = !state.inspectorCollapsed;
      applyLayoutState();
    });

    els.themeBtn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
      document.documentElement.dataset.theme = next;
      localStorage.setItem('harnevo-theme', next);
      updateThemeButton();
    });

    document.querySelectorAll('.mobile-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.mobileView = btn.dataset.view || 'chat';
        applyLayoutState();
      });
    });

    els.modeTimelineBtn.addEventListener('click', () => {
      state.inspectorMode = 'timeline';
      renderInspector();
    });

    els.modeJsonBtn.addEventListener('click', () => {
      state.inspectorMode = 'json';
      renderInspector();
    });

    els.copyTraceBtn.addEventListener('click', async () => {
      const detail = state.selectedRoundId ? state.traceCache.get(state.selectedRoundId) : null;
      if (!detail) return;
      const text = detail.records.map((r) => JSON.stringify(r)).join('\\n');
      try {
        await navigator.clipboard.writeText(text);
        showToast('已复制脱敏 JSONL 轨迹');
      } catch {
        showToast('复制失败，请手动选中复制');
      }
    });

    els.composerInput.addEventListener('input', autoResizeInput);
    els.composerInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (state.info && state.info.activeRun) return;
        submitPrompt();
      }
    });

    els.sendBtn.addEventListener('click', () => {
      if (state.info && state.info.activeRun) stopActiveRun();
      else submitPrompt();
    });

    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        createNewSession();
      } else if ((e.metaKey || e.ctrlKey) && e.key === '.') {
        e.preventDefault();
        state.inspectorCollapsed = !state.inspectorCollapsed;
        applyLayoutState();
      }
    });

    // 委托点击处理：会话切换、轨迹切换、快捷问题、停止按钮、手风琴展开、代码复制
    document.addEventListener('click', async (e) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;

      const closeModalEl = target.closest('[data-close-project-modal]');
      if (closeModalEl) {
        closeProjectModal();
        return;
      }

      const switchProjEl = target.closest('[data-switch-project-path]');
      if (switchProjEl) {
        const p = switchProjEl.getAttribute('data-switch-project-path');
        if (p) await switchToProject(p);
        return;
      }

      const removeProjEl = target.closest('[data-remove-project-id]');
      if (removeProjEl) {
        const pid = removeProjEl.getAttribute('data-remove-project-id');
        if (pid) await removeProjectEntry(pid);
        return;
      }

      const browseDirEl = target.closest('[data-browse-dir]');
      if (browseDirEl) {
        const dirPath = browseDirEl.getAttribute('data-browse-dir');
        if (dirPath) await loadDirBrowser(dirPath);
        return;
      }

      const delSessionBtn = target.closest('[data-delete-session]');
      if (delSessionBtn) {
        const id = delSessionBtn.getAttribute('data-delete-session');
        if (id) await deleteSessionById(id);
        return;
      }

      const forkBtn = target.closest('[data-fork-session]');
      if (forkBtn) {
        const sid = forkBtn.getAttribute('data-fork-session');
        const tid = forkBtn.getAttribute('data-fork-turn');
        if (sid) await forkSessionAtTurn(sid, tid || undefined);
        return;
      }

      const resumeBtn = target.closest('[data-resume-session]');
      if (resumeBtn) {
        const sid = resumeBtn.getAttribute('data-resume-session');
        const tid = resumeBtn.getAttribute('data-resume-turn');
        const risky = resumeBtn.getAttribute('data-resume-risky') === '1';
        if (sid && tid) await resumeInterruptedTurn(sid, tid, risky);
        return;
      }

      const sessionBtn = target.closest('[data-session-id]');
      if (sessionBtn) {
        const id = sessionBtn.getAttribute('data-session-id');
        if (id) await selectSession(id);
        if (window.innerWidth <= 1080) {
          state.sidebarCollapsed = true;
          applyLayoutState();
        }
        return;
      }

      const roundBtn = target.closest('[data-round-id], [data-select-round]');
      if (roundBtn) {
        const rid = roundBtn.getAttribute('data-round-id') || roundBtn.getAttribute('data-select-round');
        if (rid) await selectTrace(rid, true);
        return;
      }

      const starterBtn = target.closest('[data-starter]');
      if (starterBtn) {
        const prompt = starterBtn.getAttribute('data-starter');
        if (prompt) await submitPrompt(prompt);
        return;
      }

      if (target.closest('[data-stop-run]')) {
        await stopActiveRun();
        return;
      }

      const approvalBtn = target.closest('[data-approval-decision]');
      if (approvalBtn) {
        const reqId = approvalBtn.getAttribute('data-approval-req');
        const decision = approvalBtn.getAttribute('data-approval-decision');
        if (reqId && decision) await resolvePendingApproval(reqId, decision);
        return;
      }

      const seqBtn = target.closest('[data-toggle-seq]');
      if (seqBtn) {
        const key = seqBtn.getAttribute('data-toggle-seq');
        if (key) {
          if (state.expandedSeqs.has(key)) state.expandedSeqs.delete(key);
          else state.expandedSeqs.add(key);
          renderInspector();
        }
        return;
      }

      const copyCodeBtn = target.closest('[data-copy-code]');
      if (copyCodeBtn) {
        const block = copyCodeBtn.closest('.md-code-block');
        const codeEl = block ? block.querySelector('pre code') : null;
        if (codeEl) {
          try {
            await navigator.clipboard.writeText(codeEl.textContent || '');
            copyCodeBtn.textContent = '已复制';
            setTimeout(() => { copyCodeBtn.textContent = '复制'; }, 1400);
          } catch {
            showToast('复制失败');
          }
        }
        return;
      }

      // 评测中心交互委托
      const pinBaseBtn = target.closest('[data-pin-baseline]');
      if (pinBaseBtn) {
        const rid = pinBaseBtn.getAttribute('data-pin-baseline');
        if (rid) {
          state.compareBaselineId = rid;
          state.evalSubView = 'compare';
          await loadEvalComparison();
        }
        return;
      }

      const pinCandBtn = target.closest('[data-pin-candidate]');
      if (pinCandBtn) {
        const rid = pinCandBtn.getAttribute('data-pin-candidate');
        if (rid) {
          state.compareCandidateId = rid;
          state.evalSubView = 'compare';
          await loadEvalComparison();
        }
        return;
      }

      const evalCard = target.closest('[data-eval-select]');
      if (evalCard) {
        const rid = evalCard.getAttribute('data-eval-select');
        if (rid) {
          state.evalSubView = 'detail';
          await selectEvalRun(rid);
        }
        return;
      }

      const evalTraceBtn = target.closest('[data-eval-trace-run]');
      if (evalTraceBtn) {
        const runId = evalTraceBtn.getAttribute('data-eval-trace-run');
        const roundId = evalTraceBtn.getAttribute('data-eval-trace-round');
        if (runId && roundId) await openEvalTrialTrace(runId, roundId);
        return;
      }

      const toggleTaskBtn = target.closest('[data-eval-toggle-task]');
      if (toggleTaskBtn) {
        const tid = toggleTaskBtn.getAttribute('data-eval-toggle-task');
        if (tid) {
          if (state.expandedEvalTasks.has(tid)) state.expandedEvalTasks.delete(tid);
          else state.expandedEvalTasks.add(tid);
          renderEvalCenter();
        }
        return;
      }

      const suiteChip = target.closest('[data-eval-suite-filter]');
      if (suiteChip) {
        state.evalSuiteFilter = suiteChip.getAttribute('data-eval-suite-filter') || 'all';
        renderEvalCenter();
        return;
      }

      const tagChip = target.closest('[data-eval-tag-filter]');
      if (tagChip) {
        state.evalTagFilter = tagChip.getAttribute('data-eval-tag-filter') || 'all';
        renderEvalCenter();
        return;
      }

      const cmpFilterChip = target.closest('[data-compare-status-filter]');
      if (cmpFilterChip) {
        state.compareStatusFilter = cmpFilterChip.getAttribute('data-compare-status-filter') || 'all';
        renderEvalCenter();
        return;
      }

      // 长期记忆面板交互委托
      const memFamilyChip = target.closest('[data-mem-family]');
      if (memFamilyChip) {
        state.memoryFamilyFilter = memFamilyChip.getAttribute('data-mem-family') || 'all';
        renderMemoryCenter();
        return;
      }

      const memStatusChip = target.closest('[data-mem-status]');
      if (memStatusChip) {
        state.memoryStatusFilter = memStatusChip.getAttribute('data-mem-status') || 'all';
        renderMemoryCenter();
        return;
      }

      const memProvBtn = target.closest('[data-mem-prov-slot]');
      if (memProvBtn) {
        const slotId = memProvBtn.getAttribute('data-mem-prov-slot');
        const rawIds = memProvBtn.getAttribute('data-mem-prov-ids') || '';
        const ids = rawIds ? rawIds.split(',').filter(Boolean) : [];
        if (slotId) await toggleSlotProvenance(slotId, ids);
        return;
      }

      const memDelBtn = target.closest('[data-mem-delete-slot]');
      if (memDelBtn) {
        const slotId = memDelBtn.getAttribute('data-mem-delete-slot');
        if (slotId) await deleteMemorySlotById(slotId);
        return;
      }
    });

    // 右栏宽度拖拽调节
    if (els.resizer) {
      let dragging = false;
      els.resizer.addEventListener('mousedown', (e) => {
        e.preventDefault();
        dragging = true;
        els.resizer.classList.add('dragging');
        document.body.style.userSelect = 'none';
      });
      window.addEventListener('mousemove', (e) => {
        if (!dragging) return;
        const width = Math.min(680, Math.max(320, window.innerWidth - e.clientX));
        els.inspector.style.width = width + 'px';
      });
      window.addEventListener('mouseup', () => {
        if (!dragging) return;
        dragging = false;
        els.resizer.classList.remove('dragging');
        document.body.style.userSelect = '';
      });
    }
  }

  ${evalClientSource}
  ${memoryClientSource}

  initTheme();
  applyLayoutState();
  bindEvents();
  startTimerLoop();
  hydrateAll(false)
    .then(() => connectSse())
    .catch((err) => showToast(err.message || '初始化工作台失败'));
})();
`
