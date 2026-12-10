# Shared persistent browser contracts

Version 1.0.0 is an offline trusted-client implementation of the existing
`folioview.persistent-agent-identity.v1`, `folioview.persistent-resource-consent.v1`
and `folioview.persistent-content.v1` contracts. It introduces no wire or P1 changes.
The pure implementation is extracted from the independently checked Hub runtime
core delivered in PR #151. Hub and Web consumers adopt it in their own PRs.

It verifies Root registry chains, original owner/device identity bindings,
resource approval/revocation chains, exact encrypted task/resource/report bindings,
frozen Run manifests and request proofs. Results establish public integrity under
caller-selected trusted expectations; they do not replace current ownership,
permissions, source epochs, Run or operation fences at the service boundary.

The `owner_history` verifier purpose belongs only inside a trusted owner reader,
with independently selected issuance registry and immutable Run/receipt expectations.
Never expose that purpose as a model or HTTP selector. Likewise, raw primitives
are internal composition functions, not a generic application sign/decrypt API.

This package holds no keys, storage, network, OAuth credentials, Worker dispatcher
or UI. Private CryptoKey handles stay inside each consumer's existing closed Worker.
Root/owner private material must never reach an Agent or a page-facing interface.

The separate `dist/private-recovery.mjs` verifier accepts an authenticated Owner response whose nonce
request, vault, device, Root pin, validity window and monotonic boundaries can be checked
locally. A previous authenticated result can supply the local rollback floor. Archive opening
and registry advancement require separate proof.

## Reproduce and consume

Use the exact package lock with `npm ci --ignore-scripts`, then `npm run build`.
Build-time AJV emits standalone validators; the checked browser ESM bundle imports
no packages, CDN scripts or dynamic runtime code. The distribution manifest pins
source, schema snapshot, dependency lock, declarations, tests and bundle bytes.
Consumers may statically import `dist/core.mjs`; adjacent `core.d.mts` provides types.
Consumer builds include the checked bundle and its digest and remain independently
verifiable. Releasing a shared fix does not silently rewrite older fixed assets.

`npm run test:contracts` at the repository root is mandatory locally and in the
repository CI job. It checks the independent public Node/Python vector, actual
nonexportable WebCrypto decryption, original identity/registry signatures, tamper
and pin denial, strict JSON/schemas, hashes and isolated dependency-free import.
Existing live Python/Node and service consumer tests remain separate checks.

Each `Registry.load` creates one `createRegistryCertificateVerifier(rootJwk,
expectedRootKeyId)` for that history attempt. Other trusted browser consumers may
create the same factory once per history load. The returned async function accepts
only a complete certificate JWS and returns `{payload, publicKeyId, payloadDigest}`.
It fixes `fv-control+jws` and `KeyCertificatePayload`; callers cannot supply a type,
validator, previously verified registry or success flag. Successful signature,
closed schema, complete public P-256 key validation/thumbprint and canonical payload
digest checks can be reused. The complete public Root, pinned Root key ID, profile
and protected/payload/signature bytes form the key. Root pin validation precedes
the first verification, and private input snapshots and isolated result copies
prevent mutations across an await or a later hit.

At 128 entries or 1 MiB of encoded keys, payloads and static metadata, new entries
fall back to ordinary full verification. Pending work and failures are never
retained. Each actual private bundle is checked against its original schema and 131 KiB budget
before verification, as is the supplied JSON before copying. Every checkpoint is
still verified and hashed; every entry still checks
identity, issuer/key ID, role/capabilities, active/revoked state, duplicate IDs and
generations, epochs and prior-certificate equality. Entry-list digests include the
current active flag and are always recomputed. Selection always checks the current
time and authority. The memo contains no authorization decision or cross-load,
Worker or session state; discard the factory after each attempt.

`tests/registry-memo.test.mjs` compares full authority with real WebCrypto over 23
checkpoints, 47 unique certificates and 575 entries: signatures decrease from 598
to 70 and certificate schema/thumbprint/payload-digest checks from 575 to 47.
Malformed/extra/private keys, invalid curve points, complete signed-input isolation,
capacity fallback, fresh attempts and mutation during an await are exercised.
A test-only source export reaches the private signature-only mode to exercise the
1 MiB defensive bound independently of the certificate schema's smaller field
limits. This generic mode is not exported by the production distribution.

The schema snapshot bundles 147 `$defs` across 10 shared Python schema files (`schemas.json`, `persistent_agents.json`, `resource_consents.json`, `persistent_content.json`, `agent_credentials.json`, `provider_connections.json`, `task_center.json`, `sealed_agent_keys.json`, `local_report_import.json`, `batch_activation.json`), without definition-name collisions. `build.mjs` also merges five `$defs` (`PrivateRegistryHead`, `PrivateRegistryTransition`, `PrivateArchiveBoundary`, `PrivateResourceVersion`, `PrivateResourceTime`) from `services/common/folioview_shared/encrypted/private_resources.json` at build time, while `private-recovery.schema.json` backs `dist/private-recovery.mjs`. Money/date/URL/private-content semantic checks accompany AJV structure checks. No real account data or private key fixture is stored in this package.

Report Markdown keeps its original entity-decoding, HTML refusal and safe-HTTPS
destination checks. Its internal URL collector uses indexed delimiter positions
and forward-only match cursors, preserving the original inline, reference and
autolink captures and their order without repeatedly scanning unmatched suffixes.
The existing 16,384-character sections, eight-section limit and 98,304-byte Node
persistent result limit remain in force. The typed `markdownDestinations(text)`
core export is a trusted composition primitive for already schema-bounded,
normalized strings; non-string inputs throw `TypeError` without coercion. Callers
retain their own original section limits, entity decoding, HTML refusal and URL
validation. The collector returns captures only; it is not a sanitizer,
authorization check or safe-URL decision, and performs no rendering or network I/O.
`tests/markdown-links.test.mjs` compares complete captures and acceptance with the
previous policy, including Unicode whitespace, multiline references and maximum
bounded adversarial inputs, then exercises genuine signed/encrypted reports.

Owner-approved 90-day credential leases are documented in the
[credential lifecycle contract](../../services/common/folioview_shared/encrypted/docs/agent-credentials.md). The profile is additive; consumers must
implement atomic replacement and current-generation fences before enabling it.

`Registry.load(bundles, now, transferProof?)` also accepts an optional `transferProof` (`{ start, signedTransition }`) backed by `PrivateRegistryHead` and `PrivateRegistryTransition` validators for transferred vault histories.

Additive four-provider contracts export `PROVIDERS`, `EXECUTION_ROUTES`, `providerSlotId`, dual-envelope `HKDF-SHA256 + AES-256-GCM`
key helpers (`sealTokenAgentKeys`/`unsealTokenAgentKeys`/`validateTokenSealedAgentKeys`, `sealServerAgentKeys`/`unsealServerAgentKeys`/`validateServerSealedAgentKeys`),
and the Owner-encrypted `chatgpt` local report import helpers (`sealLocalReportImport`,
`verifyLocalReportImportCarrier`, `inspectLocalReportImportCarrier`, `openLocalReportImport`, `localImportResultId`, `validateLocalReportImportContext`), covered by `tests/four-provider-orchestration.test.mjs`, plus schema validators for
`CenterAssignmentTarget`, `CenterAssignment`, `CenterIntentTarget`, `CenterRunBinding`, and
`CenterAgentOrchestrationControl`.

Batch task activation and executor readiness contracts (`src/batch-activation.mjs`, `tests/batch-activation.test.mjs`) export `TASK_CENTER_BATCH_ACTIVATION_PROFILE` (`folioview.task-center-batch-activation.v1`), `PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE` (`folioview.persistent-activation-context-batch.v1`), `EXECUTOR_READINESS_PROFILE` (`folioview.executor-readiness.v1`, `READINESS_AUTHORITY = "owner_checklist_ack"`, `MAX_BATCH_ACTIVATION_BYTES = 1572864`), runtime helpers (`validateActivationContextBatchRequest`, `validateActivationContextBatchResponse`, `validateBatchActivationRequest`, `validateBatchActivationResponse`, `validateExecutorReadinessAckRequest`, `validateExecutorReadinessAck`, `validateExecutorReadinessState`, `evaluateExecutorReadinessAck`), and standalone validators for `ActivationContextBatchRequest`, `ActivationContextBatchItem`, `ActivationContextBatchResponse`, `BatchProviderActivationEntry`, `TaskCenterBatchActivationRequest`, `TaskCenterBatchActivationResponse`, `ExecutorReadinessAckRequest`, `ExecutorReadinessAck`, `ExecutorReadinessEntry`, and `ExecutorReadinessState`.
