# QA-only strict free OpenRouter metadata review — not deployable

Base: exact #656 74ab7737cf8a4b4a5b055e171dd41d6b16b1f4b9. The new pure helper is only imported by synthetic unit tests; no runtime changes, credential reads, inference, settings changes, migrations, or grants. It cannot return activationAllowed=true. The current #656 is itself an inactive draft; current main must be separately reconciled and independently tested.

On 2026-12-31 public model endpoint metadata reported z-ai/glm-5.3:free, exactly one Decart endpoint tagged decart/fp4 with prompt/completion zero, no implicit caching. This is a candidate only; its exact current strict ZDR row and independently verified compliance are **not established** by this audit. Synthetic fixtures are not live proof. Public SDK documents SafetyRetention (false excludes this retention class); if the wire shape changes or any explicit field is unavailable, fail closed. Freshness and exact endpoint allowlisting are necessary but not sufficient.

Official references:
- https://openrouter.ai/api/v1/models/z-ai/glm-5.3:free/endpoints
- https://openrouter.ai/api/v1/endpoints/zdr
- https://openrouter.ai/docs/client-sdks/go/models/components/publiczdrendpoint
- https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key
- https://openrouter.ai/docs/guides/routing/provider-selection
- https://openrouter.ai/docs/guides/features/zdr
- https://openrouter.ai/docs/guides/features/input-output-logging
- https://openrouter.ai/provider/decart

The documented ordinary key metadata includes free_model_training_disabled / paid_model_training_disabled and zdr_required.other. Those fields do **not** prove the strict exclusion of Safety Retention, account prompt/output observability logging opt-out, a data-discount opt-out, or absent BYOK configuration. Zero historical BYOK usage is not the same as no configured BYOK. The routing only slug matches an endpoint prefix; fresh exact endpoint inventory, default service tier, and fallback disabled narrow routing but do not establish immutable provider identity. No dispatch from this QA contract. Absolute never-retain claims are forbidden: abuse/legal exceptions and request metadata are distinct.

Owner review (no keys should be pasted into chat):
1. https://openrouter.ai/settings/privacy — disable free and paid model training, use ZDR-only (not Allow Safety Retention) for All other models; turn off opt-in Use of Inputs/Outputs/data-discount.
2. OpenRouter Observability → Input & Output Logging: off for this exact key/workspace (and review workspace-level defaults). Review provider/account BYOK settings; no provider API credentials connected to this route.
3. Confirm zero key spend cap, ordinary non-management API key, remaining free quota and no paid provider/fallback. Do not turn on billing to increase free quota.
4. A trusted server-side account policy verification mechanism, provider compliance review, actual strict endpoint identity, and fail-closed runtime integration on current main must exist before any future separately authorized synthetic inference. Current key metadata cannot complete this proof, therefore activation remains blocked.

NVIDIA Trial (content may be recorded for improvement) and unverified Gemini/Groq billing/privacy remain ineligible. No paid substitution; no customer data or real prompts should be sent while this gate is unresolved.
