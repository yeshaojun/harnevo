/**
 * Web 评测中心浏览器端交互模块（被 `client.ts` 内联拼装，零外部框架、零内联事件处理）。
 *
 * 职责：驱动评测运行列表加载、单次运行 KPI/任务/Grader 详情、一键调起右侧白盒轨迹面板回放 Trial、
 * 以及任意双版本（Baseline vs Candidate）的可视化 KPI Δ 卡片与逐题差异矩阵。
 */

export const evalClientSource = `
  function formatPct(v) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
    return (v * 100).toFixed(1) + '%';
  }

  function formatSignedPct(v) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
    const sign = v > 0 ? '+' : '';
    return sign + (v * 100).toFixed(1) + '%';
  }

  function formatSignedNumber(v, suffix) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
    const sign = v > 0 ? '+' : '';
    return sign + Math.round(v).toLocaleString() + (suffix || '');
  }

  function deltaClass(v, lowerIsBetter) {
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) < 1e-6) return 'eval-delta-flat';
    const good = lowerIsBetter ? v < 0 : v > 0;
    return good ? 'eval-delta-pos' : 'eval-delta-neg';
  }

  function formatDateTimeShort(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const pad = (n) => String(n).padStart(2, '0');
    return (d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function compareStatusLabel(status) {
    const map = {
      improved: '改善',
      regressed: '退化',
      unchanged: '持平',
      version_changed: '版本已变',
      added: '新增',
      removed: '移除',
    };
    return map[status] || status;
  }

  async function loadEvalRuns(forceReload) {
    const res = await apiFetch('/api/evals');
    state.evalRuns = res.evals || [];
    if (els.navEvalCount) els.navEvalCount.textContent = String(state.evalRuns.length);

    if (state.evalRuns.length > 0) {
      if (!state.selectedEvalRunId || !state.evalRuns.some((r) => r.meta.runId === state.selectedEvalRunId)) {
        state.selectedEvalRunId = state.evalRuns[0].meta.runId;
      }
      if (!state.compareCandidateId || !state.evalRuns.some((r) => r.meta.runId === state.compareCandidateId)) {
        state.compareCandidateId = state.evalRuns[0].meta.runId;
      }
      if (!state.compareBaselineId || !state.evalRuns.some((r) => r.meta.runId === state.compareBaselineId)) {
        state.compareBaselineId = (state.evalRuns[1] || state.evalRuns[0]).meta.runId;
      }
      if (state.selectedEvalRunId && (forceReload || !state.evalDetailCache.has(state.selectedEvalRunId))) {
        const detail = await apiFetch('/api/evals/' + encodeURIComponent(state.selectedEvalRunId)).catch(() => null);
        if (detail) state.evalDetailCache.set(state.selectedEvalRunId, detail);
      }
      if (state.evalSubView === 'compare' && state.compareBaselineId && state.compareCandidateId) {
        await loadEvalComparison();
      }
    } else {
      state.selectedEvalRunId = null;
      state.evalComparison = null;
    }

    renderEvalCenter();
  }

  async function selectEvalRun(runId) {
    state.selectedEvalRunId = runId;
    if (!state.evalDetailCache.has(runId)) {
      const detail = await apiFetch('/api/evals/' + encodeURIComponent(runId)).catch(() => null);
      if (detail) state.evalDetailCache.set(runId, detail);
    }
    renderEvalCenter();
  }

  async function loadEvalComparison() {
    if (!state.compareBaselineId || !state.compareCandidateId) {
      state.evalComparison = null;
      renderEvalCenter();
      return;
    }
    const qs =
      '?baseline=' + encodeURIComponent(state.compareBaselineId) +
      '&candidate=' + encodeURIComponent(state.compareCandidateId);
    const data = await apiFetch('/api/evals/compare' + qs).catch((err) => {
      showToast(err.message || '加载版本对比失败');
      return null;
    });
    state.evalComparison = data;
    renderEvalCenter();
  }

  async function openEvalTrialTrace(runId, roundId) {
    const detail = await apiFetch(
      '/api/evals/' + encodeURIComponent(runId) + '/trials/' + encodeURIComponent(roundId) + '/trace',
    ).catch((err) => {
      showToast(err.message || '加载 Trial 轨迹失败');
      return null;
    });
    if (!detail) return;
    state.traceCache.set(roundId, detail);
    state.selectedRoundId = roundId;
    state.inspectorCollapsed = false;
    state.mobileView = 'trace';
    applyLayoutState();
    renderInspector();
    showToast('已在右侧轨迹面板打开 Trial ' + roundId.slice(0, 8));
  }

  function setMainView(view) {
    state.mainView = view === 'eval' ? 'eval' : view === 'memory' ? 'memory' : 'chat';
    applyLayoutState();
    if (state.mainView === 'eval') {
      loadEvalRuns(true).catch((err) => showToast(err.message || '加载评测记录失败'));
    } else if (state.mainView === 'memory') {
      loadMemoryState(false).catch(() => {});
    }
  }

  function renderEvalSidebar() {
    if (!els.evalRunList) return;
    if (state.evalRuns.length === 0) {
      els.evalRunList.innerHTML =
        '<div style="padding:10px;color:var(--text-muted);font-size:12px;">暂无历史评测记录。</div>';
      return;
    }

    els.evalRunList.innerHTML = state.evalRuns.map((item) => {
      const m = item.meta;
      const k = item.metrics;
      const active = m.runId === state.selectedEvalRunId && state.evalSubView === 'detail';
      const isBase = m.runId === state.compareBaselineId;
      const isCand = m.runId === state.compareCandidateId;
      const pctWidth = Math.round((k.averageScore || 0) * 100);
      return (
        '<div class="eval-run-card' + (active ? ' active' : '') + '" data-eval-select="' + escapeHtml(m.runId) + '">' +
          '<div class="eval-run-card-top">' +
            '<span class="eval-run-label" title="' + escapeHtml(m.runId) + '">' + escapeHtml(m.label) + '</span>' +
            '<span class="eval-run-score">' + formatPct(k.passAt1) + '</span>' +
          '</div>' +
          '<div class="eval-run-meta">' +
            '<span>' + escapeHtml(m.recipe) + '</span>' +
            (m.gitCommit ? '<span>@' + escapeHtml(m.gitCommit) + '</span>' : '') +
            '<span>k=' + m.trialsPerTask + '</span>' +
            '<span>' + escapeHtml(formatDateTimeShort(m.startedAt)) + '</span>' +
          '</div>' +
          '<div class="eval-mini-bar"><div class="eval-mini-bar-fill" style="width:' + pctWidth + '%"></div></div>' +
          '<div class="eval-run-card-actions">' +
            '<button type="button" class="eval-pin-btn' + (isBase ? ' pinned-base' : '') + '" data-pin-baseline="' + escapeHtml(m.runId) + '">' + (isBase ? '✓ 基线 A' : '设为基线 A') + '</button>' +
            '<button type="button" class="eval-pin-btn' + (isCand ? ' pinned-cand' : '') + '" data-pin-candidate="' + escapeHtml(m.runId) + '">' + (isCand ? '✓ 候选 B' : '设为候选 B') + '</button>' +
          '</div>' +
        '</div>'
      );
    }).join('');
  }

  function renderEvalDetailView(detail) {
    const m = detail.meta;
    const k = detail.metrics;
    const allTags = Array.from(new Set(detail.tasks.flatMap((t) => t.tags || [])));
    const filteredTasks = detail.tasks.filter((t) => {
      if (state.evalSuiteFilter !== 'all' && t.suite !== state.evalSuiteFilter) return false;
      if (state.evalTagFilter !== 'all' && !(t.tags || []).includes(state.evalTagFilter)) return false;
      return true;
    });

    const stopChips = Object.entries(k.stopReasons || {}).map(([reason, count]) => (
      '<span class="eval-badge ' + (reason === 'completed' ? 'eval-badge-pass' : 'eval-badge-warn') + '">' +
        escapeHtml(stopReasonLabel(reason)) + ': ' + count +
      '</span>'
    )).join('');

    const taskCards = filteredTasks.map((task) => {
      const expanded = state.expandedEvalTasks.has(task.taskId);
      const pctScore = Math.round((task.averageScore || 0) * 100);
      const passBadgeCls = task.passCount === task.trialCount
        ? 'eval-badge-pass'
        : task.passCount === 0
          ? 'eval-badge-fail'
          : 'eval-badge-warn';

      const bodyHtml = !expanded ? '' : (
        '<div class="eval-task-body">' +
          task.trials.map((trial) => {
            const tBadge = trial.passed ? 'eval-badge-pass' : 'eval-badge-fail';
            const gradersHtml = (trial.graderResults || []).map((g) => {
              const gBadge = g.passed ? 'eval-badge-pass' : 'eval-badge-fail';
              const assertionsHtml = (g.assertions && g.assertions.length)
                ? '<div class="eval-assertion-list">' + g.assertions.map((a) => (
                    '<div>' + (a.passed ? '✓ ' : '✗ ') + escapeHtml(a.name) + (a.detail ? ' — ' + escapeHtml(a.detail) : '') + '</div>'
                  )).join('') + '</div>'
                : '';
              return (
                '<div class="eval-grader-row">' +
                  '<div class="eval-grader-top">' +
                    '<span><strong>' + escapeHtml(g.name) + '</strong> <span class="eval-badge eval-badge-muted">' + escapeHtml(g.kind) + ' · w=' + g.weight + '</span></span>' +
                    '<span class="eval-badge ' + gBadge + '">' + (g.passed ? 'PASS' : 'FAIL') + ' · ' + formatPct(g.score) + '</span>' +
                  '</div>' +
                  (g.detail ? '<div style="margin-top:4px;color:var(--text-secondary);">' + escapeHtml(g.detail) + '</div>' : '') +
                  assertionsHtml +
                '</div>'
              );
            }).join('');

            return (
              '<div class="eval-trial-box">' +
                '<div class="eval-trial-head">' +
                  '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
                    '<span class="eval-badge ' + tBadge + '">Trial #' + trial.trialIndex + ' · ' + (trial.passed ? 'PASS' : 'FAIL') + '</span>' +
                    '<span style="font-family:var(--font-mono);font-size:12px;">得分 ' + formatPct(trial.score) + '</span>' +
                    '<span style="font-family:var(--font-mono);font-size:12px;color:var(--text-secondary);">' + escapeHtml(stopReasonLabel(trial.stopReason, trial.detail)) + ' · ' + trial.stepCount + ' 步 · ' + formatDuration(trial.durationMs) + ' · ' + escapeHtml(formatTokens(trial.usage)) + '</span>' +
                  '</div>' +
                  (trial.roundId
                    ? '<button type="button" class="eval-trace-btn" data-eval-trace-run="' + escapeHtml(m.runId) + '" data-eval-trace-round="' + escapeHtml(trial.roundId) + '">查看白盒轨迹 →</button>'
                    : '') +
                '</div>' +
                (trial.error ? '<div style="margin-top:6px;color:var(--danger);font-size:12px;">异常：' + escapeHtml(trial.error) + '</div>' : '') +
                '<div class="eval-grader-list">' + gradersHtml + '</div>' +
              '</div>'
            );
          }).join('') +
        '</div>'
      );

      return (
        '<div class="eval-task-card">' +
          '<button type="button" class="eval-task-head" data-eval-toggle-task="' + escapeHtml(task.taskId) + '">' +
            '<div class="eval-task-main">' +
              '<div class="eval-task-title-row">' +
                '<span class="eval-task-id">' + escapeHtml(task.taskId) + '</span>' +
                '<span class="eval-badge eval-badge-muted">' + escapeHtml(task.version) + '</span>' +
                '<span class="eval-badge ' + (task.suite === 'regression' ? 'eval-badge-info' : 'eval-badge-warn') + '">' + escapeHtml(task.suite) + '</span>' +
                '<span class="eval-task-title">' + escapeHtml(task.title) + '</span>' +
              '</div>' +
              '<div class="eval-task-tags">' +
                '<span>' + escapeHtml(task.permissionMode ? ('perm:' + task.permissionMode) : ('mode:' + task.mode)) + '</span>' +
                (task.tags || []).map((tag) => '<span>#' + escapeHtml(tag) + '</span>').join('') +
                '<span>中位 ' + formatDuration(task.medianDurationMs) + '</span>' +
                (typeof task.totalTokens === 'number'
                  ? '<span>' +
                    task.totalTokens.toLocaleString() +
                    ' tok' +
                    (typeof task.cachedInputTokens === 'number'
                      ? ' (缓存 ' + formatPct(task.cacheHitRate) + ')'
                      : '') +
                    '</span>'
                  : '') +
              '</div>' +
            '</div>' +
            '<div class="eval-task-stats">' +
              '<span class="eval-badge ' + passBadgeCls + '">' + task.passCount + '/' + task.trialCount + '</span>' +
              '<div class="eval-score-bar-wrap">' +
                '<div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px;"><span>得分</span><span>' + formatPct(task.averageScore) + '</span></div>' +
                '<div class="eval-mini-bar" style="margin-top:0;"><div class="eval-mini-bar-fill" style="width:' + pctScore + '%"></div></div>' +
              '</div>' +
              '<span style="color:var(--text-muted);">' + (expanded ? '▴' : '▾') + '</span>' +
            '</div>' +
          '</button>' +
          bodyHtml +
        '</div>'
      );
    }).join('') || '<div style="padding:20px;color:var(--text-muted);text-align:center;">当前筛选条件下无匹配任务。</div>';

    return (
      '<div class="eval-container">' +
        '<div class="eval-hero">' +
          '<div>' +
            '<h2 class="eval-hero-title">' + escapeHtml(m.label) + '</h2>' +
            '<div class="eval-hero-sub">' +
              '<span>Run: ' + escapeHtml(m.runId) + '</span>' +
              '<span>Recipe: ' + escapeHtml(m.recipe) + '</span>' +
              (m.gitCommit ? '<span>Commit: ' + escapeHtml(m.gitCommit) + '</span>' : '') +
              '<span>k=' + m.trialsPerTask + '</span>' +
              '<span>耗时 ' + formatDuration(m.durationMs) + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="eval-chip-group">' + stopChips + '</div>' +
        '</div>' +

        '<div class="eval-kpi-grid">' +
          '<div class="eval-kpi-card"><div class="eval-kpi-label">pass@1（首次命中）</div><div class="eval-kpi-value">' + formatPct(k.passAt1) + '</div><div class="eval-kpi-sub">' + k.taskCount + ' 题 · ' + k.totalTrials + ' trials</div></div>' +
          '<div class="eval-kpi-card"><div class="eval-kpi-label">pass@k（至少 1 次成功）</div><div class="eval-kpi-value">' + formatPct(k.passAtK) + '</div><div class="eval-kpi-sub">k = ' + m.trialsPerTask + '</div></div>' +
          '<div class="eval-kpi-card"><div class="eval-kpi-label">pass^k（连续稳定通过）</div><div class="eval-kpi-value">' + formatPct(k.passPowerK) + '</div><div class="eval-kpi-sub">面向可靠性的严苛口径</div></div>' +
          '<div class="eval-kpi-card"><div class="eval-kpi-label">综合平均分 / 资源</div><div class="eval-kpi-value">' + formatPct(k.averageScore) + '</div><div class="eval-kpi-sub">中位 ' + formatDuration(k.medianDurationMs) + ' · ' + (typeof k.totalTokens === 'number' ? k.totalTokens.toLocaleString() + ' tok' : 'tok 未知') + (typeof k.cachedInputTokens === 'number' ? ' · 缓存 ' + k.cachedInputTokens.toLocaleString() + ' (' + formatPct(k.cacheHitRate) + ')' : '') + '</div></div>' +
        '</div>' +

        '<div class="eval-filter-bar">' +
          '<div class="eval-chip-group">' +
            ['all', 'regression', 'capability'].map((s) => (
              '<button type="button" class="eval-chip' + (state.evalSuiteFilter === s ? ' active' : '') + '" data-eval-suite-filter="' + s + '">' +
                (s === 'all' ? '全部套件' : s) +
              '</button>'
            )).join('') +
          '</div>' +
          '<div class="eval-chip-group">' +
            ['all'].concat(allTags).map((tag) => (
              '<button type="button" class="eval-chip' + (state.evalTagFilter === tag ? ' active' : '') + '" data-eval-tag-filter="' + escapeHtml(tag) + '">' +
                (tag === 'all' ? '全部标签' : '#' + escapeHtml(tag)) +
              '</button>'
            )).join('') +
          '</div>' +
        '</div>' +

        '<div class="eval-task-list">' + taskCards + '</div>' +
      '</div>'
    );
  }

  function renderEvalCompareView() {
    const optionsHtml = (selectedId) => state.evalRuns.map((item) => {
      const m = item.meta;
      const text = m.label + ' (' + m.recipe + (m.gitCommit ? ' @' + m.gitCommit : '') + ' · ' + formatDateTimeShort(m.startedAt) + ')';
      return '<option value="' + escapeHtml(m.runId) + '"' + (m.runId === selectedId ? ' selected' : '') + '>' + escapeHtml(text) + '</option>';
    }).join('');

    const cmp = state.evalComparison;
    let bodyHtml = '<div style="padding:28px;text-align:center;color:var(--text-muted);">请选择基线（A）与候选（B）两次运行以生成可视化对比。</div>';

    if (cmp) {
      const d = cmp.metricsDelta;
      const s = cmp.summary;
      const statusChips = [
        ['all', '全部 (' + cmp.tasks.length + ')'],
        ['improved', '改善 (' + s.improved + ')'],
        ['regressed', '退化 (' + s.regressed + ')'],
        ['version_changed', '版本已变 (' + s.versionChanged + ')'],
        ['unchanged', '持平 (' + s.unchanged + ')'],
        ['added', '新增 (' + s.added + ')'],
        ['removed', '移除 (' + s.removed + ')'],
      ];
      const rows = cmp.tasks.filter((t) => state.compareStatusFilter === 'all' || t.status === state.compareStatusFilter);

      bodyHtml =
        '<div class="eval-kpi-grid">' +
          '<div class="eval-kpi-card"><div class="eval-kpi-label">Δ pass@1</div><div class="eval-kpi-value ' + deltaClass(d.passAt1, false) + '">' + formatSignedPct(d.passAt1) + '</div><div class="eval-kpi-sub">' + escapeHtml(cmp.baseline.label) + ' → ' + escapeHtml(cmp.candidate.label) + '</div></div>' +
          '<div class="eval-kpi-card"><div class="eval-kpi-label">Δ pass^k（稳定性）</div><div class="eval-kpi-value ' + deltaClass(d.passPowerK, false) + '">' + formatSignedPct(d.passPowerK) + '</div><div class="eval-kpi-sub">连续 k 次全通过变化</div></div>' +
          '<div class="eval-kpi-card"><div class="eval-kpi-label">Δ 综合平均分</div><div class="eval-kpi-value ' + deltaClass(d.averageScore, false) + '">' + formatSignedPct(d.averageScore) + '</div><div class="eval-kpi-sub">含 Partial Credit 梯度</div></div>' +
          '<div class="eval-kpi-card"><div class="eval-kpi-label">Δ 总 Token（越低越优）</div><div class="eval-kpi-value ' + deltaClass(d.totalTokens, true) + '">' + formatSignedNumber(d.totalTokens, ' tok') + '</div><div class="eval-kpi-sub">' + (typeof d.cacheHitRate === 'number' ? 'Δ 缓存命中率 ' + formatSignedPct(d.cacheHitRate) : '下降标绿 · 上升标红') + '</div></div>' +
          '<div class="eval-kpi-card"><div class="eval-kpi-label">Δ 中位耗时（越快越优）</div><div class="eval-kpi-value ' + deltaClass(d.medianDurationMs, true) + '">' + formatSignedNumber(d.medianDurationMs, ' ms') + '</div><div class="eval-kpi-sub">中位数延迟对比</div></div>' +
        '</div>' +

        '<div class="eval-chip-group">' +
          statusChips.map(([key, label]) => (
            '<button type="button" class="eval-chip' + (state.compareStatusFilter === key ? ' active' : '') + '" data-compare-status-filter="' + key + '">' + escapeHtml(label) + '</button>'
          )).join('') +
        '</div>' +

        '<div class="eval-compare-table-wrap">' +
          '<table class="eval-compare-table">' +
            '<thead><tr><th>任务</th><th>状态</th><th>规范版本</th><th>得分对比 (A 蓝 / B 金)</th><th>Δ pass@1</th><th>Δ 得分</th><th>Δ Token</th><th>Δ 耗时</th></tr></thead>' +
            '<tbody>' +
              rows.map((row) => {
                const verCell = row.versionMismatch
                  ? '<span class="eval-badge eval-badge-warn">' + escapeHtml(row.baselineVersion || '?') + ' → ' + escapeHtml(row.candidateVersion || '?') + '</span>'
                  : '<span class="eval-badge eval-badge-muted">' + escapeHtml(row.candidateVersion || row.baselineVersion || '—') + '</span>';
                const aPct = Math.round((row.baselineScore || 0) * 100);
                const bPct = Math.round((row.candidateScore || 0) * 100);
                return (
                  '<tr>' +
                    '<td><div class="eval-task-id">' + escapeHtml(row.taskId) + '</div><div style="font-size:12px;color:var(--text-secondary);">' + escapeHtml(row.title) + '</div></td>' +
                    '<td><span class="eval-badge eval-badge-' + escapeHtml(row.status) + '">' + escapeHtml(compareStatusLabel(row.status)) + '</span></td>' +
                    '<td>' + verCell + '</td>' +
                    '<td>' +
                      '<div class="eval-dual-bars">' +
                        '<div class="eval-dual-bar-row"><span>A</span><div class="eval-dual-bar-track"><div class="eval-dual-bar-a" style="width:' + aPct + '%"></div></div><span>' + formatPct(row.baselineScore) + '</span></div>' +
                        '<div class="eval-dual-bar-row"><span>B</span><div class="eval-dual-bar-track"><div class="eval-dual-bar-b" style="width:' + bPct + '%"></div></div><span>' + formatPct(row.candidateScore) + '</span></div>' +
                      '</div>' +
                    '</td>' +
                    '<td class="' + deltaClass(row.deltaPassAt1, false) + '" style="font-family:var(--font-mono);">' + formatSignedPct(row.deltaPassAt1) + '</td>' +
                    '<td class="' + deltaClass(row.deltaScore, false) + '" style="font-family:var(--font-mono);">' + formatSignedPct(row.deltaScore) + '</td>' +
                    '<td class="' + deltaClass(row.deltaTokens, true) + '" style="font-family:var(--font-mono);">' + formatSignedNumber(row.deltaTokens) + '</td>' +
                    '<td class="' + deltaClass(row.deltaMedianDurationMs, true) + '" style="font-family:var(--font-mono);">' + formatSignedNumber(row.deltaMedianDurationMs, 'ms') + '</td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>';
    }

    return (
      '<div class="eval-container">' +
        '<div class="eval-compare-controls">' +
          '<div class="eval-select-group"><label class="eval-select-label" for="eval-baseline-select">基线版本 (A · Baseline)</label><select id="eval-baseline-select" class="eval-select">' + optionsHtml(state.compareBaselineId) + '</select></div>' +
          '<button type="button" id="eval-swap-btn" class="icon-btn" style="align-self:flex-end;height:34px;" title="互换基线与候选">⇄ 互换</button>' +
          '<div class="eval-select-group"><label class="eval-select-label" for="eval-candidate-select">候选版本 (B · Candidate)</label><select id="eval-candidate-select" class="eval-select">' + optionsHtml(state.compareCandidateId) + '</select></div>' +
        '</div>' +
        bodyHtml +
      '</div>'
    );
  }

  function renderEvalCenter() {
    renderEvalSidebar();
    if (!els.evalContent) return;

    if (els.evalSubDetailBtn) els.evalSubDetailBtn.classList.toggle('active', state.evalSubView === 'detail');
    if (els.evalSubCompareBtn) els.evalSubCompareBtn.classList.toggle('active', state.evalSubView === 'compare');

    if (state.evalRuns.length === 0) {
      els.evalContent.innerHTML =
        '<div class="eval-empty-card">' +
          '<h2>尚未检测到评测记录</h2>' +
          '<p style="color:var(--text-secondary);margin:0;">评测结果自动读取自工作区 <code>runs/evals/&lt;runId&gt;/summary.json</code>。在终端运行以下任一命令后点击左上角刷新即可可视化查看结果与对比版本：</p>' +
          '<pre># 1. 零费用校验 8 道种子任务与 Grader 参考解\\npnpm eval --verify-refs\\n\\n# 2. 跑一次真实模型基线（带版本标签）\\npnpm eval --label baseline-v1 --trials 1\\n\\n# 3. 改动策略后再跑一次，回到本页「双版本对比」即可查看 Δ 变化\\npnpm eval --label ctx-exp-v2 --trials 1</pre>' +
        '</div>';
      return;
    }

    if (state.evalSubView === 'compare') {
      els.evalContent.innerHTML = renderEvalCompareView();
      const baseSel = document.getElementById('eval-baseline-select');
      const candSel = document.getElementById('eval-candidate-select');
      const swapBtn = document.getElementById('eval-swap-btn');
      if (baseSel) {
        baseSel.addEventListener('change', () => {
          state.compareBaselineId = baseSel.value;
          loadEvalComparison();
        });
      }
      if (candSel) {
        candSel.addEventListener('change', () => {
          state.compareCandidateId = candSel.value;
          loadEvalComparison();
        });
      }
      if (swapBtn) {
        swapBtn.addEventListener('click', () => {
          const prev = state.compareBaselineId;
          state.compareBaselineId = state.compareCandidateId;
          state.compareCandidateId = prev;
          loadEvalComparison();
        });
      }
      return;
    }

    const detail = state.selectedEvalRunId ? state.evalDetailCache.get(state.selectedEvalRunId) : null;
    if (!detail) {
      els.evalContent.innerHTML = '<div style="padding:28px;text-align:center;color:var(--text-muted);">正在加载评测详情…</div>';
      return;
    }
    els.evalContent.innerHTML = renderEvalDetailView(detail);
  }
`
