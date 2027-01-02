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


## Runtime key binding acceptance plan (2027-01-02; documentation only)

A subsequent public metadata read established an exact current strict-ZDR row for the candidate (the same model, endpoint name, provider and tag as the single model endpoint row; zero prompt/completion pricing and explicit `safety_retention: false`). This updates the preceding dated 2026-12-31 observation, not the activation decision. It is neither an independent audit nor proof about any customer's API key. The provider policy and account UI observations alone cannot authorize dispatch.

The existing `assistant-provider-vault.ts` seals keys against application-local account/provider identifiers. `assistant-free-router.ts` retrieves the key and reads ordinary current-key metadata, but neither proves the external guardrail's assignment for that exact decrypted key. The generic free router is not this candidate's dispatch contract. No runtime module should import the QA-only evaluator to turn it into an activation switch.

**Smallest next server-only acceptance change (not implemented here):**
- Use a new, separately authorized, short-lived least-privilege management credential scoped to the same workspace, with read-only APIs for key metadata, workspace settings, guardrails, BYOK and observability. Do not provision it, copy it to the client, repurpose an inference credential, or grant write access as part of QA. Keep provider identifiers and credentials secret-managed, out of logs and source files.
- Compute SHA-256 lowercase hex of the exact in-memory raw inference key, using the provider's documented hash identity; require an exact returned hash and workspace match from `GET /keys/{hash}`, plus ordinary-key metadata from `GET /key` obtained using that same inference key. Reject disabled, expired, management, unknown, nonzero or unlimited budget, exhausted quota and inconsistent responses. A key name, masked suffix, application's vault row ID, or screenshot is not a key assignment proof.
- For an existing guardrail, read its exact `GET /guardrails/{id}` and complete `GET /guardrails/{id}/assignments/keys` result (paginated, with total-count consistency); require an exact same-workspace guardrail identity and direct row matching both guardrail ID and calculated key hash. For a model availability policy, the separately documented policy GET includes explicit assigned, opted-out and overridden hashes; do not treat an opt-out or override as assignment. Require fresh explicit strict ZDR for other models, Safety Retention excluded, training/publication disabled and provisional providers excluded on the applicable policy/effective ordinary-key metadata. Do not infer missing policy fields from defaults or labels. The individually addressed policy assignment GET is **excluded**: the provider documents that reading can create an absent assignment and needs read/write privileges.
- Read same-workspace settings for input/output logging, data-discount logging, observability broadcast and shadow routing; require explicit disabled state/no outgoing route, then ensure no applicable broadcast destination or configured BYOK credential for the candidate provider (complete documented result). Historical BYOK use of zero does not prove absence. If the actual workspace or wire schema does not provide unambiguous proof, remain blocked. No broad account listing or traffic/prompt reads are needed.
- Repeat freshness, exact model/endpoint, strict-ZDR row, ordinary-key and policy checks before any separately authorized synthetic dispatch. The exact routing constraints must prohibit fallback, paid endpoints, alternative service tiers and different model/provider identity. Do not treat a routing slug prefix as an immutable endpoint identity. No authenticated management response documented here is atomic with later inference; a policy-change race and provider-side compliance review remain distinct unresolved acceptance gates. Never pass the raw key, calculated hash, policy IDs, full provider payloads, or management credentials through client state, database evidence, error messages or debug logs.

**Synthetic acceptance matrix (prospective, no network):** same raw key vs another raw key with the same display label; wrong/missing workspace; missing, duplicate, incomplete or contradictory assignment pages; opted-out/overridden policy; expired evidence or key rotation between check and use; absent/null or permissive retention/training/logging flags; nonzero/unbounded budget and exhausted free quota; configured BYOK with zero usage; shadow/broadcast destination; non-200, timeout, redirect, schema mismatch and unavailable management endpoint. Each case must refuse without inference and without returning secret evidence. Only an exact, complete synthetic policy binding may qualify for further offline review; `activationAllowed` remains false. Do not test by sending prompts or creating settings.

Official read-only reference contracts:
- https://openrouter.ai/docs/guides/overview/auth/oauth
- https://openrouter.ai/docs/guides/overview/auth/management-api-keys
- https://openrouter.ai/docs/guides/overview/auth/fine-grained-management-keys
- https://openrouter.ai/docs/api/api-reference/api-keys/get-a-single-api-key
- https://openrouter.ai/docs/api/api-reference/guardrails/get-a-guardrail
- https://openrouter.ai/docs/api/api-reference/guardrails/list-key-assignments-for-a-guardrail
- https://openrouter.ai/docs/api/api-reference/guardrail-policies/get-a-model-availability-policy

No actual management key or authenticated API binding has been obtained by this QA review. No settings writes, customer data, inference, merge or deployment. Current decision: **blocked activation**.
