/**
 * Harnevo 工作台浏览器端交互脚本（零外部框架依赖，原生 ESM / DOM）。
 *
 * 职责：驱动会话管理、实时阶段 Loading 与计时、停止取消、SSE 断线补发（绝不重跑任务）、
 * 安全 Markdown 渲染、Round -> Request -> Record 可视化时间线与脱敏 JSON 检视。
 */

import { browserMarkdownSource } from './markdown.js'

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
  };

  const els = {
    workspace: document.getElementById('workspace'),
    sidebar: document.getElementById('sidebar'),
    inspector: document.getElementById('inspector'),
    resizer: document.getElementById('resizer'),
    workspaceBadge: document.getElementById('workspace-badge'),
    modeBadge: document.getElementById('mode-badge'),
    statusDot: document.getElementById('status-dot'),
    statusText: document.getElementById('status-text'),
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

  function formatTokens(usage) {
    if (!usage) return '未知';
    return (usage.inputTokens + usage.outputTokens).toLocaleString() + ' tok';
  }

  function stopReasonLabel(reason, detail) {
    const map = {
      completed: '已完成',
      cancelled: '已停止',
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
    if (status === 'stopped' || status === 'cancelled') return 'badge-stopped';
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
    document.querySelectorAll('.mobile-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === state.mobileView);
    });
  }

  function renderTopbar() {
    const info = state.info;
    if (!info) return;
    els.workspaceBadge.textContent = info.workspaceName;
    els.workspaceBadge.title = info.workspaceRoot;

    if (els.modeBadge) {
      const isCoding = info.mode === 'coding';
      els.modeBadge.textContent = isCoding ? 'Mode: CODING' : 'Mode: READ-ONLY';
      els.modeBadge.style.display = 'inline-flex';
      els.modeBadge.style.borderColor = isCoding ? 'var(--border-accent)' : 'var(--border-subtle)';
      els.modeBadge.style.color = isCoding ? 'var(--accent)' : 'var(--text-secondary)';
    }

    const active = info.activeRun;
    els.statusDot.className = 'status-dot ' + (active ? 'running' : info.runtimeReady ? 'ready' : 'error');
    els.statusText.textContent = active
      ? (active.stopping ? '正在停止' : '运行中')
      : info.runtimeReady
        ? '就绪'
        : '需配置 .env';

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
    const modeLabel = info.mode === 'coding' ? '编码模式（受控读写与命令）' : '只读探索模式';
    els.contextHint.textContent = ctxCount > 0
      ? modeLabel + ' · 同会话连续上下文（已携带 ' + ctxCount + ' 轮）'
      : modeLabel + ' · Enter 发送 · Shift+Enter 换行';
  }

  function renderSidebar() {
    els.sessionList.innerHTML = state.sessions.map((s) => {
      const active = s.id === state.currentSessionId;
      return (
        '<button type="button" class="nav-item' + (active ? ' active' : '') + '" data-session-id="' + escapeHtml(s.id) + '">' +
          '<div class="nav-item-title">' + escapeHtml(s.title) + '</div>' +
          '<div class="nav-item-meta"><span>' + s.turnCount + ' 轮 · 上下文 ' + s.contextTurnCount + '</span><span>' + escapeHtml(formatShortTime(s.updatedAt)) + '</span></div>' +
        '</button>'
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

  function renderLiveRail(activeRun) {
    const order = ['preparing', 'model_request', 'tool_executing', 'finalizing'];
    const labels = {
      preparing: '组装上下文',
      model_request: '模型推理',
      tool_executing: '只读工具',
      finalizing: '整理回答',
    };
    const currentIdx = Math.max(0, order.indexOf(activeRun.stage === 'stopping' ? 'finalizing' : activeRun.stage));
    const elapsed = Math.max(0, Date.now() - new Date(activeRun.startedAt).getTime());

    const stepsHtml = order.map((key, idx) => {
      const cls = activeRun.stage === key ? 'current' : idx < currentIdx ? 'done' : '';
      return '<div class="stage-step ' + cls + '"><span class="stage-pip"></span><span>' + labels[key] + '</span></div>';
    }).join('');

    const toolPill = activeRun.activeToolName
      ? '<span class="badge badge-info">' + escapeHtml(activeRun.activeToolName + (activeRun.activeToolPath ? ' · ' + activeRun.activeToolPath : '')) + '</span>'
      : '';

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
      '</div>'
    );
  }

  function renderChat() {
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
      const statusBadge = '<span class="badge ' + badgeClassForStatus(turn.status) + '">' + escapeHtml(isRunning ? '执行中' : stopReasonLabel(turn.stopReason, turn.detail)) + '</span>';
      const contextChip = turn.status !== 'running'
        ? (turn.includedInContext
            ? '<span class="badge badge-neutral" title="已加入同会话后续上下文">已入上下文</span>'
            : '<span class="badge badge-neutral" title="失败或取消轮次不污染后续上下文">未入上下文</span>')
        : '';

      const metrics = [];
      if (typeof turn.durationMs === 'number') metrics.push('<span class="metric-chip">' + escapeHtml(formatDuration(turn.durationMs)) + '</span>');
      if (turn.usage) metrics.push('<span class="metric-chip">' + escapeHtml(formatTokens(turn.usage)) + '</span>');
      if (turn.roundId) {
        metrics.push(
          '<button type="button" class="trace-jump-btn" data-select-round="' + escapeHtml(turn.roundId) + '">轨迹 #' + escapeHtml(turn.roundId.slice(0, 8)) + '</button>'
        );
      }

      const bodyHtml = isRunning
        ? renderLiveRail(activeRun)
        : (turn.output
            ? '<div class="markdown-body">' + renderSafeMarkdown(turn.output) + '</div>'
            : '<div style="color:var(--text-muted);font-size:13px;">本次运行未生成最终文本输出，可在右侧轨迹查看具体终止原因。</div>');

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

    els.inspectorSummary.innerHTML =
      '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' + statusBadge + thinkingBadge + sourceBadge + '</div>' +
      '<div class="metric-grid">' +
        '<div class="metric-box"><div class="metric-label">模型步数</div><div class="metric-value">' + s.stepCount + '</div></div>' +
        '<div class="metric-box"><div class="metric-label">工具调用</div><div class="metric-value">' + s.toolCallCount + '</div></div>' +
        '<div class="metric-box"><div class="metric-label">总耗时</div><div class="metric-value">' + escapeHtml(formatDuration(s.durationMs)) + '</div></div>' +
        '<div class="metric-box"><div class="metric-label">Token</div><div class="metric-value">' + escapeHtml(formatTokens(s.usage)) + '</div></div>' +
      '</div>' +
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

    if (ev.type === 'run_finished') {
      state.info.activeRun = null;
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

  function autoResizeInput() {
    els.composerInput.style.height = 'auto';
    els.composerInput.style.height = Math.min(180, Math.max(44, els.composerInput.scrollHeight)) + 'px';
  }

  function bindEvents() {
    els.newSessionBtn.addEventListener('click', createNewSession);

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

  initTheme();
  applyLayoutState();
  bindEvents();
  startTimerLoop();
  hydrateAll(false)
    .then(() => connectSse())
    .catch((err) => showToast(err.message || '初始化工作台失败'));
})();
`
