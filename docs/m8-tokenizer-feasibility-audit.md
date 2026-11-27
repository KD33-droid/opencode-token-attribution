# M8 tokenizer feasibility audit

**Recommendation:** do **not** add a tokenizer dependency. No model-compatible tokenizer is identifiable or available locally. Implement a modular, dependency-free structural byte-to-token heuristic with explicit provenance, keep all values classified `estimated`, and validate against native input buckets in a credential-free fixture.

## 1. Active model and tokenizer identification

- Configured model: `opencode/hy4-flash-free` (`opencode.attribution.jsonc`, `opencode.dev.jsonc`).
- Projected model metadata is `{providerID, id, variant?}` only (`src/collect/allowlist.ts`). No tokenizer field exists in pinned `@opencode/schema` model declarations.
- Local `models.dev` cache has no `hy4-flash-free`; Hy4 appears under different provider identifiers. A free gateway may route to different underlying models.
- **Conclusion:** the model identifier is known; the tokenizer is **not** reliably identifiable. Claims of cl100k/o200k/Hy4 BPE would be fabricated.

## 2. Locally available tokenizer implementations

- Project `node_modules`: no LLM tokenizer or vocabulary. `gtoken`, `iconv-lite`, encoding helpers are unrelated.
- Global npm and OpenCode v2.4.2 binary: no tiktoken/js-tiktoken/gpt-tokenizer, no BPE rank files, no `cl100k`/`o200k_base` strings.
- Python caches contain `tokenizers` archive but no tokenizer data files and no Hy4 tokenizer.
- **Conclusion:** no usable tokenizer can run locally without downloading a model/vocabulary.

## 3. Model-specific tokenizers and dependency cost

Vendoring a tokenizer would add megabytes of vocabulary data, version pinning, platform/native-binding concerns, model-owned licensing risk, and would still be invalidated by gateway model drift. This conflicts with the project's local-only, no-unnecessary-dependency constraints. Not recommended.

## 4. Dependency-free fallback

The existing `src/allocation/serializer.ts` `measureWeight()` is deterministic, bounded (1 MiB args, depth 32, 4096-byte name cap), never invokes getters/`toJSON`, and emits only integers plus closed reason codes. It is already called on `execute.before.input`. It can be reused transiently for `execute.after.result`/`error` without persisting content.

Proposed heuristic: `estimated tokens = ceil(structural bytes / 4)`, method id `fallback_bytes_over_4_v1`, classification `estimated`, never `measured`. The ratio is documented as approximate; no claim of exact BPE equivalence is made.

## 5. Serialization fidelity

Fidelity is lost at canonical-JSON bytes vs BPE tokens, key ordering/escaping, `Freeform` wire encoding, OpenCode's own result rendering/truncation, chat templates, tool schemas, native context/cache accounting, compaction, retries, subagents, nested Code Mode, and payload caps. These are explicit limitations, not hidden errors.

## 6. Validation strategy

With the credential-free fixture, vary one tool's argument/result size while holding context constant; record native `session.step.ended.tokens.input` (and cache buckets separately), the structural byte proxy and the derived heuristic. Check bounds and deterministic estimates. Never overwrite native buckets. Cumulative `session.usage.updated` snapshots are non-additive and must never be summed with per-step values. Real-provider accuracy remains a pilot-entry condition.

## 7. Implementation strategy

- Add a modular estimator interface with tokenizer/method id, estimate function, and fallback behavior.
- Compute footprints transiently inside the correlator's tool hooks; persist only counts, method id and closed reason codes.
- Add additive optional footprint fields to tool records and snapshot rows; keep schemaVersion 2.
- Display combined footprint in existing `Tools:`/`MCP:` lines with `~`, preferring footprint over allocation-share fallback; do not add to native input/output usage.
- No new dependency, network call or persistent raw payload.

Stop condition: if a real tokenizer becomes verifiable and locally available, it can be added behind the same interface; M8 does not require it.
