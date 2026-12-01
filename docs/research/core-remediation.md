# Core hardening remediation

## 范围

本轮只修改任务书允许的 core 文件与测试：

- `src/types.ts`
- `src/util.ts`
- `src/orchestrator.ts`
- `src/registry.ts`
- `src/index.ts`
- `tests/core.test.mjs`
- 本文档

未修改任何 provider、package.json、lockfile 或其他文档。

## 修复内容

### F-01：跨 provider 分数融合

- `rankEvidence` 不再直接比较跨 provider 的原始 `score`。
- 原始分数只用于 provider 内部排序；全局排序改用 RRF（`k=60`）。
- GitHub/security 的高分尺度不再系统性饿死 arXiv、npm、knowledge 等低分 provider。
- item 预算在 RRF 融合之后应用，避免低分 provider 在融合前被截断。

### F-02：去重与引用一致性

- `evidenceKey` 改为 `kind + canonicalUrl`；无 URL 时仍使用 `kind + title + snippet`。
- 重复证据不再拼接不同来源的 `content` 与 `citations`。
- 每个重复组原子选择一个赢家：优先有可验证正文/引用，其次正文长度、snippet、分数。
- 只合并 `metadata.providers`，不合并正文和引用。

### Evidence validator

- 新增 `validateEvidence`：
  - 有 `content` 时必须至少有一条可验证 citation；
  - offset citation 必须满足 `content.slice(start, end) === quote`；
  - 无 offset citation 要求 quote 原样出现在 content 中；
  - 非法 citation 被剥离；content 失去全部合法 citation 时一并剥离；
  - 没有 content 的 citation-only 记录剥离 citations。
- orchestrator 将被剥离的证据以 `invalid_evidence` warning diagnostic 报告。

### F-07：全局预算

- 新增 `deadlineMs`、`maxTotalItems`、`maxDiagnostics`。
- `deadlineMs` 默认 30s；provider 即使忽略 AbortSignal，也会被 `raceWithSignal` 在 deadline 处截断。
- item 预算在融合后截断，并返回 `items_budget_exceeded` diagnostic。
- diagnostic 上限保留一条 `diagnostics_budget_exceeded` 汇总诊断。
- deadline/item 超限都会设置 `truncated=true`。

### F-11：ProviderError 语义

- orchestrator 捕获 `ProviderError` 时保留：
  - `code`
  - `retryable`
  - `provider`
  - `message`
- 普通异常仍映射为 `provider_failed`，调用方取消与 deadline 分别诊断。

### F-15：校验、字符预算与入口导出

- `SearchOrchestrator` 构造参数与 `query.limit` 做整数/范围校验。
- `applyCharBudget` 修复零预算、极小预算和 ellipsis 超预算边界；永不返回超过预算的 item。
- `ProviderRegistry.register` 校验 provider id、kinds 与 search 方法。
- 新增 `createProviderRegistry`、`registerProvider`。
- 包入口导出八条 provider 的 factory、ID 与 options 类型。

## 测试

新增/扩展 core 集成测试覆盖：

- 混合 provider RRF 融合；
- kind+URL 去重与原子 content/citations；
- evidence validator；
- 全局 deadline、item、diagnostic 预算；
- ProviderError code/retryable；
- options 与字符预算边界；
- provider factory 与注册辅助函数导出。

## 验收输出

~~~text
npm run build    PASS
npm test         116/116 PASS
npm run typecheck PASS
~~~
