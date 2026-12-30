/**
 * Web 长期记忆面板与轨迹召回白盒卡片的浏览器端逻辑（内联至 workbenchClientScript）。
 */

export const memoryClientSource = `
  function memoryModeLabel(mode) {
    if (mode === 'off') return '已关闭 (off)';
    if (mode === 'fast') return '快路径 (fast · ~2ms)';
    if (mode === 'mind') return '心智推理 (mind)';
    return '快慢双路径 (auto)';
  }

  function memoryFamilyOf(dimension) {
    if (!dimension) return 'other';
    const prefix = String(dimension).split('.')[0];
    if (prefix === 'user' || prefix === 'role' || prefix === 'relationship' || prefix === 'shared') {
      return prefix;
    }
    return 'other';
  }

  function memoryFamilyLabel(family) {
    const map = {
      all: '全部家族',
      user: 'User · 用户',
      role: 'Role · 助手',
      relationship: 'Relationship · 关系',
      shared: 'Shared · 项目共享',
      other: '其他',
    };
    return map[family] || family;
  }

  async function loadMemoryState(silent) {
    try {
      const data = await apiFetch('/api/memory');
      state.memoryData = data;
      if (state.info && data && data.snapshot) {
        state.info.memoryMode = data.snapshot.mode;
        state.info.memorySlotCount = data.snapshot.activeSlotCount;
        state.info.memoryPendingCount = data.snapshot.pendingEpisodeCount;
        state.info.lastMemoryRecall = data.lastRecall || null;
      }
      renderTopbar();
      renderMemoryCenter();
      renderInspector();
    } catch (err) {
      if (!silent) showToast(err.message || '加载长期记忆失败');
    }
  }

  async function changeMemoryMode(nextMode) {
    try {
      const res = await apiFetch('/api/memory/mode', {
        method: 'POST',
        body: JSON.stringify({ mode: nextMode }),
      });
      if (state.memoryData) {
        state.memoryData.snapshot = res.snapshot;
      } else {
        state.memoryData = { snapshot: res.snapshot, lastRecall: state.info ? state.info.lastMemoryRecall : null, consolidating: false };
      }
      if (state.info) {
        state.info.memoryMode = res.mode;
        state.info.memorySlotCount = res.snapshot.activeSlotCount;
        state.info.memoryPendingCount = res.snapshot.pendingEpisodeCount;
      }
      renderTopbar();
      renderMemoryCenter();
      showToast('已切换长期记忆模式：' + memoryModeLabel(res.mode));
    } catch (err) {
      renderTopbar();
      showToast(err.message || '切换记忆模式失败');
    }
  }

  async function consolidateMemoryNow() {
    if (state.memoryConsolidatingUi) return;
    state.memoryConsolidatingUi = true;
    renderMemoryCenter();
    try {
      const res = await apiFetch('/api/memory/consolidate', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (state.memoryData) {
        state.memoryData.snapshot = res.snapshot;
        state.memoryData.consolidating = false;
      } else {
        state.memoryData = { snapshot: res.snapshot, lastRecall: null, consolidating: false };
      }
      if (state.info) {
        state.info.memorySlotCount = res.snapshot.activeSlotCount;
        state.info.memoryPendingCount = res.snapshot.pendingEpisodeCount;
      }
      const processed = res.result ? res.result.processedTurns : 0;
      showToast(processed > 0 ? ('记忆整理完成：处理 ' + processed + ' 条情节') : '暂无新增待巩固的对话情节');
    } catch (err) {
      showToast(err.message || '记忆整理失败');
    } finally {
      state.memoryConsolidatingUi = false;
      renderTopbar();
      renderMemoryCenter();
    }
  }

  async function deleteMemorySlotById(slotId) {
    try {
      const res = await apiFetch('/api/memory/slots/' + encodeURIComponent(slotId), {
        method: 'DELETE',
      });
      state.expandedMemorySlots.delete(slotId);
      if (state.memoryData) state.memoryData.snapshot = res.snapshot;
      if (state.info) {
        state.info.memorySlotCount = res.snapshot.activeSlotCount;
        state.info.memoryPendingCount = res.snapshot.pendingEpisodeCount;
      }
      renderTopbar();
      renderMemoryCenter();
      showToast('已删除记忆状态槽 [' + slotId + ']');
    } catch (err) {
      showToast(err.message || '删除状态槽失败');
    }
  }

  async function clearAllMemory() {
    if (!window.confirm('确认清空当前项目的全部长期记忆状态槽与原始情节库？此操作不可撤销。')) {
      return;
    }
    try {
      const res = await apiFetch('/api/memory/clear', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      state.expandedMemorySlots.clear();
      state.memoryEpisodesCache.clear();
      state.memoryData = { snapshot: res.snapshot, lastRecall: null, consolidating: false };
      if (state.info) {
        state.info.memorySlotCount = 0;
        state.info.memoryPendingCount = 0;
        state.info.lastMemoryRecall = null;
      }
      renderTopbar();
      renderMemoryCenter();
      renderInspector();
      showToast('已清空当前项目记忆库');
    } catch (err) {
      showToast(err.message || '清空记忆失败');
    }
  }

  async function toggleSlotProvenance(slotId, episodeIds) {
    if (state.expandedMemorySlots.has(slotId)) {
      state.expandedMemorySlots.delete(slotId);
      renderMemoryCenter();
      return;
    }
    state.expandedMemorySlots.add(slotId);
    renderMemoryCenter();
    const missing = (episodeIds || []).filter((id) => !state.memoryEpisodesCache.has(id));
    if (missing.length > 0) {
      try {
        const res = await apiFetch('/api/memory/episodes?ids=' + encodeURIComponent(missing.join(',')));
        for (const ep of (res.episodes || [])) {
          state.memoryEpisodesCache.set(ep.id, ep);
        }
      } catch (err) {
        showToast(err.message || '加载溯源原始对话失败');
      }
      renderMemoryCenter();
    }
  }

  /** 从历史轨迹的 model_request 快照中提取 <memory_context> 注入片段，用于回放历史 Round 的记忆使用情况。 */
  function extractTraceMemoryHint(detail) {
    if (!detail || !Array.isArray(detail.records)) return null;
    for (const rec of detail.records) {
      if (rec.type !== 'model_request' || !rec.snapshot || !Array.isArray(rec.snapshot.messages)) continue;
      const sysMsg = rec.snapshot.messages.find((m) => m && m.role === 'system' && typeof m.content === 'string');
      if (!sysMsg) continue;
      const match = sysMsg.content.match(/<memory_context\\s+strategy="([^"]+)">([\\s\\S]*?)<\\/memory_context>/);
      if (match) {
        const strategy = match[1];
        const body = (match[2] || '').trim();
        const isFast = body.includes('快路径');
        const isMind = body.includes('心智状态与回应建议');
        const isFallback = body.includes('降级检索');
        return {
          strategy,
          route: isMind ? 'mind' : isFast ? 'fast' : isFallback ? 'fallback' : strategy,
          preview: body.slice(0, 220),
          charCount: body.length,
        };
      }
    }
    return null;
  }

  function renderInspectorMemoryCard(detail) {
    const info = state.info;
    const isLatestOrLive = Boolean(
      detail &&
      detail.summary &&
      (
        (info && info.activeRun && info.activeRun.roundId === detail.summary.roundId) ||
        (state.traces.length > 0 && state.traces[0].roundId === detail.summary.roundId)
      )
    );
    const liveRecall = isLatestOrLive && info && info.lastMemoryRecall ? info.lastMemoryRecall : null;

    if (liveRecall && liveRecall.route !== 'off') {
      const routeBadgeClass =
        liveRecall.route === 'mind'
          ? 'badge-completed'
          : liveRecall.route === 'fast'
            ? 'badge-ok'
            : liveRecall.fallbackUsed
              ? 'badge-error'
              : 'badge-neutral';
      const provCount = Array.isArray(liveRecall.provenanceAddedIds) ? liveRecall.provenanceAddedIds.length : 0;
      const slotCount = Array.isArray(liveRecall.selectedSlotIds) ? liveRecall.selectedSlotIds.length : 0;
      const epCount = Array.isArray(liveRecall.recalledEpisodeIds) ? liveRecall.recalledEpisodeIds.length : 0;
      return (
        '<div class="inspector-memory-card">' +
          '<div class="inspector-memory-row">' +
            '<span style="font-weight:600;color:var(--text-primary);">长期记忆召回</span>' +
            '<div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">' +
              '<span class="badge ' + routeBadgeClass + '">route: ' + escapeHtml(liveRecall.route) + '</span>' +
              '<span class="badge badge-neutral">' + escapeHtml(formatDuration(liveRecall.latencyMs)) + '</span>' +
              (provCount > 0 ? '<span class="badge badge-ok">+' + provCount + ' 溯源补回</span>' : '') +
            '</div>' +
          '</div>' +
          '<div style="font-size:11.5px;color:var(--text-secondary);">' +
            '命中槽位: ' + (slotCount > 0 ? escapeHtml(liveRecall.selectedSlotIds.join(', ')) : '无') +
            ' · 原始情节: ' + epCount + ' 条' +
            (liveRecall.routeReason ? ' · 路由: ' + escapeHtml(liveRecall.routeReason) : '') +
          '</div>' +
          (liveRecall.thinking
            ? '<div class="inspector-memory-thinking"><strong>Mind 指导：</strong>' + escapeHtml(liveRecall.thinking) + '</div>'
            : '') +
        '</div>'
      );
    }

    const hint = extractTraceMemoryHint(detail);
    if (!hint) return '';
    return (
      '<div class="inspector-memory-card">' +
        '<div class="inspector-memory-row">' +
          '<span style="font-weight:600;color:var(--text-primary);">历史轨迹记忆注入</span>' +
          '<div style="display:flex;gap:5px;align-items:center;">' +
            '<span class="badge badge-neutral">' + escapeHtml(hint.route) + '</span>' +
            '<span class="badge badge-neutral">' + hint.charCount + ' 字符</span>' +
          '</div>' +
        '</div>' +
        '<div class="inspector-memory-thinking">' + escapeHtml(hint.preview) + (hint.charCount > 220 ? '…' : '') + '</div>' +
      '</div>'
    );
  }

  function renderMemoryCenter() {
    if (!els.memorySidebar || !els.memoryContent) return;
    const data = state.memoryData;
    const snap = data && data.snapshot ? data.snapshot : null;
    const lastRecall = data && data.lastRecall ? data.lastRecall : (state.info ? state.info.lastMemoryRecall : null);
    const busy = Boolean(state.info && state.info.activeRun);
    const consolidating = Boolean(state.memoryConsolidatingUi || (data && data.consolidating));

    if (els.memoryConsolidateBtn) {
      els.memoryConsolidateBtn.disabled = busy || consolidating || !state.info || !state.info.runtimeReady;
      els.memoryConsolidateBtn.textContent = consolidating ? '后台提取中…' : '↻ 重新整理';
    }
    if (els.memoryClearBtn) {
      els.memoryClearBtn.disabled = busy || consolidating || !snap || (snap.totalSlotCount === 0 && snap.episodeCount === 0);
    }

    if (!snap) {
      els.memorySidebar.innerHTML = '<div style="font-size:12.5px;color:var(--text-muted);">正在加载项目记忆…</div>';
      els.memoryContent.innerHTML = '<div class="memory-empty-card"><div>正在加载当前项目的长期记忆状态…</div></div>';
      return;
    }

    const entries = Array.isArray(snap.entries) ? snap.entries : [];
    const familyCounts = { all: entries.length, user: 0, role: 0, relationship: 0, shared: 0 };
    for (const e of entries) {
      const f = memoryFamilyOf(e.dimension);
      if (typeof familyCounts[f] === 'number') familyCounts[f] += 1;
    }

    const familyChips = ['all', 'user', 'role', 'relationship', 'shared']
      .map((f) => (
        '<button type="button" class="memory-chip' + (state.memoryFamilyFilter === f ? ' active' : '') + '" data-mem-family="' + f + '">' +
          '<span>' + escapeHtml(memoryFamilyLabel(f)) + '</span>' +
          '<span style="font-family:var(--font-mono);font-size:11px;opacity:0.75;">' + (familyCounts[f] || 0) + '</span>' +
        '</button>'
      ))
      .join('');

    const statusChips = [
      { id: 'all', label: '全部状态' },
      { id: 'active', label: 'active 活跃' },
      { id: 'superseded', label: 'superseded 已替代' },
      { id: 'closed', label: 'closed 已闭环' },
    ]
      .map((st) => (
        '<button type="button" class="memory-chip' + (state.memoryStatusFilter === st.id ? ' active' : '') + '" data-mem-status="' + st.id + '">' +
          escapeHtml(st.label) +
        '</button>'
      ))
      .join('');

    els.memorySidebar.innerHTML =
      '<div class="memory-kpi-grid">' +
        '<div class="memory-kpi-card"><div class="memory-kpi-label">运行档位</div><div class="memory-kpi-value">' + escapeHtml(snap.mode) + '</div><div class="memory-kpi-sub">' + escapeHtml(snap.schemaName) + '</div></div>' +
        '<div class="memory-kpi-card"><div class="memory-kpi-label">活跃 / 总槽位</div><div class="memory-kpi-value">' + snap.activeSlotCount + ' / ' + snap.totalSlotCount + '</div><div class="memory-kpi-sub">14 维结构化槽</div></div>' +
        '<div class="memory-kpi-card"><div class="memory-kpi-label">原始情节库</div><div class="memory-kpi-value">' + snap.episodeCount + '</div><div class="memory-kpi-sub">runs/memory/</div></div>' +
        '<div class="memory-kpi-card"><div class="memory-kpi-label">待提取情节</div><div class="memory-kpi-value">' + snap.pendingEpisodeCount + '</div><div class="memory-kpi-sub">每轮后自动后台提取</div></div>' +
      '</div>' +
      '<div class="memory-filter-group">' +
        '<div class="memory-filter-title">关键词检索</div>' +
        '<input type="text" id="memory-search-input" class="memory-search-input" placeholder="筛选维度、内容或情境 scope…" value="' + escapeHtml(state.memorySearchQuery || '') + '" />' +
      '</div>' +
      '<div class="memory-filter-group">' +
        '<div class="memory-filter-title">语义家族</div>' +
        '<div class="memory-chip-list">' + familyChips + '</div>' +
      '</div>' +
      '<div class="memory-filter-group">' +
        '<div class="memory-filter-title">生命周期状态</div>' +
        '<div class="memory-chip-list">' + statusChips + '</div>' +
      '</div>';

    const searchInput = document.getElementById('memory-search-input');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        state.memorySearchQuery = (e.target && e.target.value) || '';
        renderMemorySlotsList(entries, lastRecall, busy, consolidating);
      });
    }

    renderMemorySlotsList(entries, lastRecall, busy, consolidating);
  }

  function renderMemorySlotsList(entries, lastRecall, busy, consolidating) {
    if (!els.memoryContent) return;
    const q = (state.memorySearchQuery || '').trim().toLowerCase();
    const filtered = entries.filter((e) => {
      if (state.memoryFamilyFilter !== 'all' && memoryFamilyOf(e.dimension) !== state.memoryFamilyFilter) {
        return false;
      }
      if (state.memoryStatusFilter !== 'all' && e.status !== state.memoryStatusFilter) {
        return false;
      }
      if (q) {
        const hay = (e.id + ' ' + e.dimension + ' ' + (e.scope || '') + ' ' + e.content).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    let recallBannerHtml = '';
    if (lastRecall && lastRecall.route !== 'off') {
      const provIds = Array.isArray(lastRecall.provenanceAddedIds) ? lastRecall.provenanceAddedIds : [];
      recallBannerHtml =
        '<div class="memory-recall-banner">' +
          '<div class="memory-recall-head">' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
              '<strong style="font-size:12.5px;">最近一次在线召回</strong>' +
              '<span class="badge ' + (lastRecall.route === 'mind' ? 'badge-completed' : 'badge-ok') + '">route: ' + escapeHtml(lastRecall.route) + '</span>' +
              (lastRecall.routeReason ? '<span class="badge badge-neutral">' + escapeHtml(lastRecall.routeReason) + '</span>' : '') +
              '<span class="badge badge-neutral">' + escapeHtml(formatDuration(lastRecall.latencyMs)) + '</span>' +
              (provIds.length > 0 ? '<span class="badge badge-ok">溯源补回 +' + provIds.length + '</span>' : '') +
              (lastRecall.fallbackUsed ? '<span class="badge badge-error">降级: ' + escapeHtml(lastRecall.fallbackReason || 'fallback') + '</span>' : '') +
            '</div>' +
            '<span style="font-size:11.5px;color:var(--text-muted);font-family:var(--font-mono);">' + escapeHtml(formatShortTime(lastRecall.updatedAt)) + '</span>' +
          '</div>' +
          '<div style="font-size:12px;color:var(--text-secondary);">' +
            '激活状态槽：' + (lastRecall.selectedSlotIds && lastRecall.selectedSlotIds.length ? escapeHtml(lastRecall.selectedSlotIds.join(', ')) : '无（空选集）') +
            ' · 送入原始情节：' + (lastRecall.recalledEpisodeIds ? lastRecall.recalledEpisodeIds.length : 0) + ' 条' +
          '</div>' +
          (lastRecall.thinking
            ? '<div class="memory-recall-thinking"><strong>Mind 指导（仅当轮有效，不回写历史）：</strong>' + escapeHtml(lastRecall.thinking) + '</div>'
            : '') +
        '</div>';
    }

    if (filtered.length === 0) {
      const isEmptyAll = entries.length === 0;
      const pending = state.memoryData && state.memoryData.snapshot ? state.memoryData.snapshot.pendingEpisodeCount : 0;
      els.memoryContent.innerHTML =
        recallBannerHtml +
        '<div class="memory-empty-card">' +
          '<div style="font-size:14px;font-weight:600;color:var(--text-primary);">' +
            (isEmptyAll ? '当前项目尚未提取长期记忆状态槽' : '没有符合当前筛选条件的状态槽') +
          '</div>' +
          '<div style="font-size:12.5px;max-width:440px;">' +
            (isEmptyAll
              ? (pending > 0
                  ? '当前有 ' + pending + ' 条原始对话情节正在等待或后台自动提取中（约 2 秒后自动刷新；若上次网络异常可点右上角「↻ 重新整理」重试）。'
                  : '在「对话与轨迹」中完成任意一轮对话后，系统会自动在后台静默提取 14 维结构化长期记忆，无需手动操作（零向量化，按项目隔离存放在 runs/memory/）。')
              : '请调整左侧家族/状态过滤条件或清空搜索词。') +
          '</div>' +
        '</div>';
      return;
    }

    const cardsHtml = filtered
      .map((slot) => {
        const statusBadge =
          slot.status === 'active'
            ? '<span class="badge badge-ok">active</span>'
            : slot.status === 'closed'
              ? '<span class="badge badge-completed">closed</span>'
              : '<span class="badge badge-neutral">superseded</span>';
        const epistemicBadge =
          '<span class="badge badge-neutral">' + (slot.epistemic === 'observed' ? '观测 observed' : '推断 inferred') + '</span>';
        const scopePill = slot.scope
          ? '<span class="memory-scope-pill">情境: ' + escapeHtml(slot.scope) + '</span>'
          : '';
        const srcIds = Array.isArray(slot.sourceEpisodeIds) ? slot.sourceEpisodeIds : [];
        const isExpanded = state.expandedMemorySlots.has(slot.id);

        let provBoxHtml = '';
        if (isExpanded) {
          const epItems = srcIds.map((epId) => {
            const ep = state.memoryEpisodesCache.get(epId);
            if (!ep) {
              return '<div class="memory-episode-item"><div class="memory-episode-meta">' + escapeHtml(epId) + '</div><div style="color:var(--text-muted);">正在加载或该情节已被清理…</div></div>';
            }
            return (
              '<div class="memory-episode-item">' +
                '<div class="memory-episode-meta">[' + escapeHtml(ep.id) + ' · ' + escapeHtml(ep.timestamp) + '] ' + escapeHtml(ep.speaker) + '</div>' +
                '<div>' + escapeHtml(ep.content) + '</div>' +
              '</div>'
            );
          });
          provBoxHtml = '<div class="memory-provenance-box">' + epItems.join('') + '</div>';
        }

        return (
          '<article class="memory-slot-card status-' + escapeHtml(slot.status) + '">' +
            '<div class="memory-slot-top">' +
              '<div class="memory-slot-meta">' +
                '<span class="memory-slot-id">' + escapeHtml(slot.id) + '</span>' +
                '<span class="memory-slot-dim">' + escapeHtml(slot.dimension) + '</span>' +
                statusBadge +
                epistemicBadge +
                scopePill +
              '</div>' +
              '<div style="display:flex;align-items:center;gap:6px;">' +
                '<button type="button" class="icon-btn" style="height:26px;padding:0 9px;font-size:11.5px;" data-mem-prov-slot="' + escapeHtml(slot.id) + '" data-mem-prov-ids="' + escapeHtml(srcIds.join(',')) + '">' +
                  (isExpanded ? '收起溯源 ▲' : '溯源证据 (' + srcIds.length + ') ▾') +
                '</button>' +
                '<button type="button" class="icon-btn" style="height:26px;padding:0 9px;font-size:11.5px;color:var(--danger);" data-mem-delete-slot="' + escapeHtml(slot.id) + '"' + (busy || consolidating ? ' disabled' : '') + '>删除</button>' +
              '</div>' +
            '</div>' +
            '<div class="memory-slot-content">' + escapeHtml(slot.content) + '</div>' +
            '<div class="memory-slot-foot">' +
              '<span>溯源指针：' + escapeHtml(srcIds.join(', ') || '无') + '</span>' +
              '<span>更新轮次：#' + slot.updatedAtTurn + '</span>' +
            '</div>' +
            provBoxHtml +
          '</article>'
        );
      })
      .join('');

    els.memoryContent.innerHTML = recallBannerHtml + '<div class="memory-slot-list">' + cardsHtml + '</div>';
  }
`
