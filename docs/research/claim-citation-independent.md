# Claim Citation 独立验收报告

> 验收时间：2026-11-30（UTC）  
> 验收人：bench-ai-search（独立验收）  
> 范围：`src/citation/**`、`tests/citation.test.mjs`、`docs/research/claim-citation.md`  
> 源码修改：无。仅新增本报告。

## 结论

**PASS。**

`claim citation` 模块满足冻结契约与文档不变式：

- `support / refute / neutral / unknown` 四类标签行为正确；
- 空证据、非法 offset、无相关 citation 均不会产生 confident 判断；
- 每条非 unknown 输出都绑定 evidenceId 与可逐字还原的 citation；
- 无 offset citation 会回填真实 offset；
- 超长 quote 会聚焦到 600 字以内并保持原始 content 偏移；
- NLI 超时、低置信度、非法 quote 均按设计回退或替换为可验证 citation；
- 空证据不会调用 NLI endpoint；
- build、typecheck、citation 专项测试和独立 probe 全部通过。

## 1. 执行的命令

| 命令 | 结果 |
|---|---|
| `npm run build` | PASS，exit 0 |
| `npm run typecheck` | PASS，exit 0 |
| `node --test tests/citation.test.mjs` | PASS，11/11 |
| 独立内联 `node --input-type=module` probe | PASS，11/11 |

独立 probe 未写入源码或测试文件，直接导入 `dist/src/citation/index.js`。

## 2. 专项测试结果

`tests/citation.test.mjs` 11 条全部通过：

1. heuristic support + evidence/citation 绑定；
2. negation mismatch → refute；
3. 相关但覆盖不足 → neutral；
4. 空证据 → unknown + confidence 0；
5. 无 offset citation 回填真实偏移；
6. 非法 offset 被剥离且不能产生置信度；
7. support/refute 冲突 → neutral；
8. NLI 超时回退 heuristic；
9. NLI 成功并重新验证 model quote；
10. NLI quote 不可验证时替换为 heuristic citation；
11. 无证据时不调用 NLI。

## 3. 独立 behavior probe

| Probe | 实际结果 | 判定 |
|---|---|---|
| support | `support`，confidence `0.9066`，evidenceId `e1`，citation slice 与 source content 完全一致 | PASS |
| refute | `refute`，confidence `0.9`，否定极性冲突被识别 | PASS |
| neutral | `neutral`，confidence `0.2875`，低于 0.55 | PASS |
| empty evidence | `unknown`，confidence `0`，citations 为空 | PASS |
| invalid offset | `unknown`，confidence `0`，diagnostic `invalid_evidence_skipped` | PASS |
| offset rebound | `support`，quote 回填到 `start=7, end=40`，slice 完全一致 | PASS |
| long quote focus | `support`，输出 quote 长度 `599`，仍满足 slice 一致 | PASS |
| NLI timeout fallback | `support`，method `heuristic`，diagnostic `nli_timeout` | PASS |
| NLI low confidence fallback | `support`，method `heuristic`，diagnostic `nli_no_usable_predictions` | PASS |
| NLI invalid quote rebound | `support`，method `nli`，diagnostic `nli_quote_invalid`，最终 quote 可在 source content 中还原 | PASS |
| NLI skipped on empty evidence | `unknown`，endpoint hit 数 `0` | PASS |

## 4. 源码不变量复核

### 4.1 四类标签

- `unknown`：`aggregate()` 在无候选或无法绑定最终 judgment 时返回 `unknown + confidence 0`，见 `src/citation/heuristic.ts:231–242, 278–290`。
- `support`：覆盖率 ≥ 0.75 且无矛盾信号，见 `src/citation/heuristic.ts:117–120`。
- `refute`：否定不一致、数字冲突或明确反驳线索，见 `src/citation/heuristic.ts:98–116`。
- `neutral`：覆盖不足，或 support/refute 置信度接近冲突，见 `src/citation/heuristic.ts:121–125, 256–275`。

### 4.2 Quote / offset

- 已有 offset 必须满足整数、范围合法、`content.slice(start,end) === quote`，见 `src/citation/heuristic.ts:54–59`。
- 无 offset 时枚举 content 中全部精确出现位置，选择 claim 覆盖率最高的位置，见 `src/citation/heuristic.ts:60–74`。
- 超长 quote 通过 `focusQuote()` 聚焦，并平移回原始 content 偏移，见 `src/citation/text.ts:149–160`。
- 最终 citation 的 locator 缺失时回退 title、URL 或 evidence ID，见 `src/citation/heuristic.ts:80–86`。

### 4.3 NLI 回退

- endpoint 协议与内嵌凭据校验：`src/citation/nli.ts:61–66, 219–225`。
- timeout、网络错误、非 2xx、JSON 解析失败统一回退 heuristic：`src/citation/nli.ts:242–275`。
- 空结果、低置信度、非法标签、无法绑定 evidence 均回退：`src/citation/nli.ts:277–311`。
- model quote 不可验证时使用 heuristic citation，并记录 `nli_quote_invalid`：`src/citation/nli.ts:103–131`。
- 无候选时跳过 NLI：`src/citation/nli.ts:227–232`。

## 5. 非阻塞观察

1. Heuristic 是词面/否定/数字规则，不理解复杂因果、时间关系与隐含矛盾；文档已明确披露。
2. NLI 聚合中，若一个候选为 entailment、另一个为 neutral，当前实现会选择 support；这是模型阈值与聚合策略问题，不违反本模块“必须可验证引用”的硬不变式。
3. `maxCitations` 在 NLI 聚合路径使用 `options.maxCitations ?? 3`，没有像 heuristic 路径那样做 runtime bounded integer 归一化；调用方遵守类型契约时无问题，非法 runtime 输入不属于本次验收范围。
4. 模块未从根 `src/index.ts` 导出，而是按约定从 `src/citation/index.ts` 直接导入；与文档 API 一致。

以上均不构成 FAIL。

## 6. 最终判定

**PASS。** 未发现会破坏 evidence binding、quote 可验证性、offset 正确性或 NLI fail-safe 回退的阻断问题。
