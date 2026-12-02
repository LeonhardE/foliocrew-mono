# Workspace behavior

Routes, source handling and private views use one owner workspace. Persistent Agent behavior
is documented separately in [Agent integration](agent-integration.md).

## Workspace routes

`/` and `/market` both open Market. Resources, Task Center, Agent Management and Settings use
`/resources`, `/tasks`, `/agents` and `/settings`. The retained `/inbox` route opens Task Center. Sidebar links support ordinary
navigation, copied/bookmarked URLs and opening another tab. Direct loads and refresh stay on the
selected page; unknown paths return the normal 404 rather than becoming Market.

The `(workspace)` layout keeps one `WorkspaceShell` mounted across these pages. It owns the
existing encrypted workspace and Market selection state, so internal navigation preserves the
current Worker/session. Supported browsers also retain one memory-only owner session across
reloads and same-account tabs. Logout, owner changes and explicit lock invalidate every connected
private view. Remembering a route does not persist private key material or replace authentication.

Automatic token refresh for the same verified Firebase SDK user revalidates the account without
replacing this owner session or interrupting current private requests and consent responses.
Each private request still obtains a current SDK token. Failed or timed-out account verification,
an authentication rejection, a different SDK user and explicit account retry invalidate the
previous session. This keeps normal credential rotation from causing another Passkey prompt
inside the workspace, across normal reloads and same-account tabs while the browser retains
the shared runtime. Reentry verifies the account and current vault, lifecycle and device authority
before exposing private content. New device rights still require explicit review.

### Unlock lifetime

A same-origin SharedWorker runs the existing closed crypto protocol. The broker only
routes the closed RPC protocol and public availability/lock notifications; it never exports keys.
Private handles and Passkey PRF output remain outside browser storage and cross-tab broadcasts.
A runtime-content/dependency fingerprint separates incompatible deployed worker scripts.

SharedWorker's browser-controlled extended lifetime provides bounded reload handoff; it is not
durable key storage or an unattended Agent runtime. Closing the browser process or losing the
worker ends the unlock. Unsupported browsers use the existing per-document dedicated Worker and
may require another unlock after reload. A changed runtime version starts a new memory session.
See the [HTML worker lifetime rules](https://html.spec.whatwg.org/multipage/workers.html#the-worker's-lifetime).

Legacy `#inbox/result/...` links normalize to `/inbox` while retaining the fragment. Existing
`agent_request`/`agent_nonce` handoffs normalize to `/agents` while retaining the query; this
handoff keeps its prior precedence over an Inbox fragment. Login stays on the selected path.

## Shared layout and feedback

Settings offers English, 简体中文 and 繁體中文 (`en`, `zh`, `zh-Hant`). The Traditional Chinese
catalog covers the same messages and interpolation values as the other languages. Document language,
title and locale-aware formatting follow the selected language. Generated task defaults map both
Chinese interface variants to the existing `zh` report-language contract; private report content is
not rewritten by a display-language change.

An account's optional Config v2 language choice overrides its legacy language. Without a v2 choice,
the existing saved English/Simplified Chinese preference remains authoritative. Traditional Chinese
and subsequent choices from that independent namespace use exact authenticated language GET/PUTs
with a bounded body and version fence. Unknown saves are read back before another candidate write;
owner changes discard the old language session and late responses. Complete legacy UI saves keep
their original `en`/`zh` shape and cannot erase the independent language choice. Guests change language
only in memory; a newly signed-in account adopts a guest Traditional choice only after confirmed
absence, while an existing account choice wins. No browser language preference, credentials or
private content are persisted by this language controller.

Before body content paints, a small head script applies the last confirmed theme mode, or the
current system appearance while account preferences are unknown. Authentication and Config loading
retain that appearance. Config remains authoritative once loaded; guests keep the light default.
Only `light`, `dark` or `system` is retained under `folioview.theme.v1` in localStorage, with no
identity, language, account preferences or private content. Logout and account changes clear this
display hint. Blocked storage does not prevent rendering or preference loading.

The shell and sidebar keep their DOM during navigation. Private panels mount on first visit and
then keep their DOM, including Settings. Their local code and chart code load in separate chunks;
a stalled or failed chunk offers an in-place retry without reloading the unlocked workspace.
The same failure view also offers an explicit Reload page button. Its localized notice asks users to
save unfinished edits on other pages first and explains that another unlock may be needed. Only a
user click reloads the document; failure and the deadline never do. This recovery entry does not
detect a deployment or a missing chunk, preserve old static assets, or repair documents that loaded
an earlier version of the failure view.
Task code alone loads through a normal effect: while it is pending, the existing loading layout
remains visible; a successful module renders its component directly with current props. This avoids
using parent Suspense solely to wait for the task module. The outer Suspense still protects genuinely
suspending children, and asynchronous failures throw a fixed render error into the same local retry
boundary. Only public component code and its bounded in-flight load are shared; mounted instances,
Owner props and business data are not cached. No task code or hooks start before the task panel is
visited, and the original 15-second module deadline is unchanged.
An initial private route does not start the Market overview/chart requests. A single account-area
Lock action replaces the full-width unlock banner and repeated page controls. Agent navigation is
labelled Agent management. Holdings lifecycle actions and device/key controls use native expandable
sections; pending device/archive/renewal conditions remain visible or open automatically.

Reads taking more than150ms show a localized spinner and an initial skeleton, without invented
percentages. Existing content stays visible while refreshing; failed first loads offer retry rather
than empty-state copy. Unread counts use red corner badges and unread rows use a soft dot. Persistent
reports mark read only after verified opening and a signed state acknowledgement; lost replies keep
the original retry command available even after the report dialog closes. No automatic write retry
or replacement signing is added, and older acknowledgements cannot roll back newer loaded state.

Both report readers use one native modal with a keyboard trap,Escape/backdrop dismissal and focus
restoration without scrolling. User closure animates160ms; lock,hidden/route or identity changes
remove private modal content immediately. New selections cancel an older exit. Sidebar transitions
use240ms,views180ms,buttons100ms,loaded content140ms and report entry200ms. Animation never gates data
publication;system reduced-motion disables movement/loops and closes without an animation timer.
The RunIndicator primitive accepts only a real Agent waiting/running state; owner HTTP activity is
never presented as an Agent Run. Task-center Run wiring remains with HUB-028/WEB-022 after their
contract/provider gates. No new connection migration or manual dispatch is enabled here.

## Memory-only display reuse

Internal navigation preserves the mounted workspace, task editor/selection, sealed draft queue,
resource lists and Inbox filters/selection. It does not lock the Worker or cancel an Agent's native
work. Hidden documents, explicit lock, logout and owner/vault/generation changes clear private
display caches; reentry revalidates through the current Worker. Task names are reused only for the
exact verified task version/fingerprint. A changed background head makes the old editor read-only.

One owner workspace shares bounded LRUs:32 task names,100 legacy report heads,10 report payloads
with a16MiB accounted budget,and2 holdings payloads with a32MiB budget. Two source-scoped valuation
sets share a4MiB accounted budget and are cleared by the same private-session boundary. Accounting includes UTF-8,
UTF-16 and conservative object/key overhead; it is not a browser heap measurement. No decrypted
content or keys are persisted by these caches. Existing encrypted drafts/outboxes remain unchanged.
Reports require fresh authority and exact authenticated record/evidence equality before skipping
decryption. Holdings selection can immediately show a previously verified exact source while its
current authority/head/lifecycle is checked; changed versions,epochs or revoked/deleted sources
invalidate reuse. Explicit refresh rereads and verifies stored ciphertext. Network failure can keep
previous display content with an update-failed state,while actionable authority metadata is cleared.

Task list names use the Owner-only packet query in batches of at most four tasks and two workers.
For32 ordinary packets this takes eight requests, while every packet still passes the existing
Worker verification/decryption and exact full metadata match. A verified name can appear before
another item finishes. Missing, stale or malformed entries stay unavailable; exact remaining-ID
suffixes must shrink, and one item failure cannot relabel another task. Queue ownership survives
metadata refresh without creating extra workers; owner/unlock/hidden/deletion guards remain.
No task editor, draft, grant or command is created by this display work. The existing proxy
request budget remains unchanged, and read-only batch POSTs share the same two-transport pool.

Only opted-in display GETs share in-flight transport,with per-subscriber cancellation,16 keys and8
subscribers per key. Responses are cloned for independent bounded body readers and are never kept
as a fulfilled network cache. Operation/permission checks and writes retain fresh transports and
existing signed-packet/CAS/acknowledgement rules. Cancellation settles even when a transport or SDK ignores abort;
an abandoned read retains its physical transport slot until that send settles. Actual streamed byte
budgets apply to holdings and task-state JSON. Departing Task Center cancels display reads while
retaining scoped caches; unknown writes retain their original pending packet. Task state and manual
progress reads run together and publish only after state verification. Public Agent destination
metadata reuses a60-second route-reentry window and retains its valid origin on refresh failure.
A verified connection remains actionable during display refresh; explicit operations preempt that
refresh and still check fresh authority. Route changes retain draft sealing in flight;
lock/identity/hidden boundaries still cancel it. Manual Run persistence/dispatch remains gated by the
later task/Run contracts and provider validation; this change creates no local Run or schedule.

Agent display discovery uses one Owner-only
`GET /api/v3/provider-connections/{vault}/display` for the current vault, three capability DTOs,
connection inventory, both provider slots and exact candidate credential states. The existing
bounded vault parser and Worker verify the supplied current vault before two local workers verify
every candidate's original signed identity and credential. Browser and proxy reject partial,
duplicate, foreign or contradictory compositions, including the complete four-field current-slot
reference, with at most 32 connections; the proxy retains the original nested DTO schemas.
The original one-MiB transport ceiling and 14-second display deadline cover this entire action.
A legal oversized composition returns only a `separate` transport hint: the client then performs
the original fresh-vault, three-capability and summary reads and all original verification. A hint
never publishes a partial snapshot. Explicit operations still read fresh authority independently.
Legacy ambiguity, expiry, revoked history, pending journals and cancellation retain their existing
meaning. Publication remains atomic; failed refresh retains the previous verified connection/slot
pair with an error. Public Agent-origin configuration remains a separate scoped cached request.

The Agent panel exposes `data-load-scope="agent-connections"` with a truthful loading, ready,
error or locked state. Ready requires the current complete verified snapshot, with no refresh,
staleness or failure. Task Center exposes the same state only for `data-load-scope="task-list"`
on its unselected homepage: current list receipt, all visible names, complete real unread/report
feeds and provider mapping, and the current capability receipt must be ready. Empty lists still
require the current list receipt. Partial, slow, failed or mismatched-owner reads cannot be ready.
These state attributes contain no private identifiers and do not change data loading. Task details
and the resource page do not claim an aggregate ready state; their child reads require independent
inspection.

### Browser timing for the workspace

The browser emits a W3C User Timing measure named `foliocrew.workspace.journey` for opening
Market, the Task Center list, or Agent management. Its duration runs from document navigation
or the workspace navigation action to a paint opportunity with the corresponding content ready.
Market requires a visible real index quote. Task Center and Agent management use the current
visible panel's readiness state. A confirmed empty list is a successful read.

The measure's detail contains three fixed fields: `journey`, `entry`, and `outcome`. Outcomes
are `ready`, `error`, `timeout`, `access_required`, and `interrupted`. An eligible foreground
attempt times out after 15 seconds. A completed access prompt begins a new `after_unlock` interval
when the protected view becomes available. A different page or a background tab interrupts an
unfinished attempt. Task/report links and Agent consent handoffs belong to separate operations.

The most recent measure is available in the browser performance timeline. A `PerformanceObserver`
can consume each completion while the page is open. Collection is local to the browser and works
without a monitoring account. The event carries only the operation, entry type, result, and timing.

## Resource library

Deleting a holdings source clears its saved snapshots and releases its place in the vault.
The browser can reconcile a lost response using its pending signed request and the current
owner's vault and Portfolio state. After confirmation it clears the selection and cached
holdings and opens another available source, if one exists.

Resources presents holdings, the existing Market watchlist, and a manually maintained YouTube
creator list in three tabs. The watchlist reuses the shell's Market controller and existing
User `/api/v1/watchlist`; add/remove acts on that same list without a duplicate list read. Rows carry no
holdings quantities, valuations or portfolio weights, and need no connected broker or passkey.

When Agent Hub is configured, the shared editor requests the optional User watchlist revision.
A saved revision queues an encrypted resource update for existing continuing grants. The owner
can see the sync status in Resources. Market can save while the workspace is locked. If the browser
has a verified local record for that owner's vault, it keeps the acknowledged revision scoped to that
vault across reloads. After the same vault unlocks, the normal retry process rechecks the current
source revision and active grants. On a browser without a matching local record, the pending update
is kept only for the current signed-in tab. Older User deployments keep watchlist editing available
through the legacy response and cannot supply a verified revision for this automatic update.

Creator add/edit/remove uses only User's exact `/api/v1/channel-follows` GET/PUT. Whole-list writes
carry `expectedRevision`, at most 50 closed entries, strict YouTube handle locators and a 128 KiB
UTF-8 budget. Names, handles and notes are user-provided; the UI fetches no YouTube subscriptions,
channel metadata or videos. **Watchlist and creator text remain in User's existing plaintext
domain.** The encryption behavior below applies to CSV holdings and the encrypted workspace.

Current discovery metadata comes from Hub's fixed owner catalogue through the existing Web
forwarder. Available/empty/uninitialized/partial/unavailable/pending/revoked states are distinct;
source failure is never interpreted as an empty list. Discovery is not encrypted Run evidence or
agent authorization. Owners can select their watchlist or YouTube follows while editing a task in
Task Center. Holdings settings can also hand off a current ready or active source through
`onCreateTask({ref, sourceEpoch})`. The handoff sends only the reference and epoch. The owner finishes creating the task in Task Center
and grants access separately. Source changes preserve historical task
and Run evidence.

Reads enforce actual streamed response limits and deadlines, and never cache private rows in
browser storage. A returning tab reuses completed display reads for 30 minutes in the
same login and unlock session. A creator save or holdings snapshot change refreshes relevant
source metadata immediately. Account changes/logout mask rows during
render, abort old fetch/body reads, clear editor drafts and reject stale callbacks. A conflict,
malformed response or uncertain write requires explicit successful reload before another save;
there is no automatic write retry and the local draft remains available for review.

### Holdings names and settings

The compact holdings selector displays an Owner-only encrypted alias or the existing numbered
fallback, plus the import source and loaded timestamp. Data settings opens the shared animated,
keyboard-accessible dialog: rename, update CSV, use in task, verified related task titles, sharing,
and folded access/deletion controls with their existing impact confirmation. Unsupported broker
adapters and the page-wide resource-version explanations are omitted.

Aliases use `folioview.private-display-name.v1` through the fixed Owner-only v3 display-name routes.
The Worker verifies the pinned Root, full source reference/incarnation, original registry checkpoint,
Owner signature, original operation fingerprint and JWE context before displaying a name. Names
are encrypted for the existing Owner recovery recipient; Agent grants, financial versions, source
epochs, historical task bindings and registry history do not change. The browser cannot supply an
unwrapped key or arbitrary upstream route.

A rename seals its original packet into the existing local encrypted storage before submission.
An uncertain result blocks a second candidate. Original-receipt lookup or replay clears it only
after Worker verification. A separate, confirmed Resume editing action first checks that original
result; if absent, it clears only the sealed local retry, explicitly warning that an already sent
request may still complete. It does not cancel a server operation; the next rename uses fresh
current-state CAS. A fresh current read follows recovery so
an older original receipt cannot relabel a newer name. Display names live only in memory, scoped
to Owner/vault/Root/unlock generation and masked while hidden, bounded to ten sources.
The shared 30-minute tab-return window reuses completed names. In-app navigation still
uses the existing short read cache. Leaving the resource page cancels its automatic
capability/listing read lane and stops subsequent Worker or local-packet reads. Late results cannot
publish or extend freshness; returning reuses only a completed, fresh same-scope read. Vault-version
or source-epoch changes invalidate that read. Explicit rename/recovery and their original pending
packets keep their separate write lifecycle. Authority used for writes is freshly checked.

## Import and privacy behavior

1. Sign in with the existing Google/Firebase flow.
2. Create or unlock the system-managed Passkey that protects the encrypted owner archive. There
   is no manual key file or additional password fallback. Unsupported PRF capabilities fail closed.
3. Choose or drop one holdings CSV (up to 4 MB). Both paths use the same importer. Parsing,
   decimal/currency checks, preview and account selection happen
   in the browser. The original file is not uploaded.
4. Optionally name the first import and confirm the selected holdings. Source creation and its
   original receipt precede naming; a failed name confirmation stops the financial upload without
   creating a second source. Cancelling the preview does not upload it. A Worker produces the exact formal v2.0/P1 JWE/JWS carrier;
   only public authority/control material and ciphertext go to Hub/Portfolio.
5. Saved holdings are verified and decrypted in the browser. Navigation within the app preserves
   the current unlocked session; lock, logout or account change terminates the shared crypto
   Worker and clears private views in every connected document.

Google login establishes identity; it is not content-key derivation material. The system Passkey
PRF protects the cloud archive containing the owner's root/recovery keys. Browser device keys
are distinct and locally sealed, and runtime private key handles are nonextractable. Losing every
usable copy of the protecting Passkey can make the existing library unrecoverable by the platform.
Provider support and synchronization must be tested on each supported browser/device combination.

## Wealthsimple format and supported content

The guide follows Wealthsimple's official web export workflow:
[Request a custom statement](https://help.wealthsimple.com/hc/en-ca/articles/35654428540571-Request-a-custom-statement).
Choose **Holdings report (CSV)**, the desired date and accounts, then download the file.
The official article describes field groups but publishes no exact CSV header specification.
The current adapter matches one supplied 21-column export shape, using entirely synthetic tests.
Unknown/missing columns, malformed records and oversized input stop import rather than guessing.

New imports retain selected account labels, stocks/ETFs, exact decimal quantities, native currencies,
native book costs and their derived unit costs, reported prices/values/returns, and conservatively
verified reported cash in the additive holdings-facts profile. An available MIC is retained;
unresolved markets remain unknown. CAD book cost is separate and never treated as USD book cost.
A date-only report label is retained separately from import time; saved `sourceAsOf` remains unknown.
Cash that is not reported stays unknown, buying power is not inferred, and CAD/USD are never
combined without an explicit FX source. Unsupported assets/directions remain visible as exclusions.

### Manual holdings and edits

The resource view can add a position or edit an existing imported position with ticker, quantity,
unit cost and native currency. Ticker lookup uses the public Market instrument search with only
the entered query. Multiple or incomplete matches require an explicit market selection. A retained
legacy position with unknown market/cost may keep that identity; editing never invents its cost.
Multiple accounts stay separate. Zero quantity requires explicit removal confirmation.

Edits are local until the owner reviews and saves the resulting holdings. Reimports offer replacement
or merge; replacement requires consent before overwriting manual values, while merge preserves
manual values by default. New ciphertext snapshots retain per-field import/manual provenance and
the previous snapshot reference. Existing historical snapshots and pinned task inputs are unchanged.
Saving as independent data uses only the selected new import, without copying the prior manual edits.

Saving checks the same owner/unlock generation, source incarnation, authority version and current
snapshot revision before sealing. The existing exact sealed outbox is replayed unchanged after an
uncertain write; edits never bypass source invalidation, signature, AAD or current-permission checks.
No plaintext holdings draft is persisted. The shared profile enforces the existing 192,512-byte
plaintext limit and at most 1,000 positions; number inputs use exact bounded decimal arithmetic.

Legacy payload readers remain supported. The additive profile uses the typed P2 browser validator
and the typed P1 owner publication path supported by SDK 1.3.0. Updating a saved position does not
automatically reshare it with an Agent. Native Agent hosts must be reviewed and upgraded before
acceptance with new-profile inputs; deployment alone does not upgrade those hosts.

### Holdings valuation and allocation

Saved holdings show the value of securities and reported cash in the default portfolio currency.
Weights and gain/loss use securities only.
The selector offers exactly that default followed by native position currencies in the selected
source. A temporary choice never changes the saved facts or account setting; changing the default
or source resets an invalid choice. Stock-market quote pages keep their native currency.

Public price requests contain only canonical instruments or currency pairs, without holdings
quantities, account/source identifiers, unit costs or credentials. Quote cache reads use batches of
50 and at most two concurrent transports. One refresh pass requests every missing or expired
instrument once in groups of four. Quote refresh groups run sequentially because the producer
admits one refresh at a time. The pass stops on a producer quota response. The button checks
the server cache again before another pass. A quote from the prior market session is still usable
and does not start a second request when the provider fetched it within the last 15 minutes.
The loader invokes its supplied fetch function without an options-object receiver, so native
browser fetch can start both quote and FX requests. Returning a restored source to its default
display currency updates the visible selection immediately without another price request.

One Bank of Canada daily-reference observation supplies CAD legs for native/default currencies.
All display crosses are derived locally from that observation. Changing display currency therefore
does not reread ciphertext or fetch another FX date. Exact decimal arithmetic calculates quantity,
price, conversion, portfolio totals and the common allocation denominator; rounding happens only
for display. Native per-unit prices and recorded costs retain their original currency and precision. Unit prices
and costs are displayed with two decimal places.

When a broker report provides better coverage, its recorded market values are shown while the
quote requests run. The user can choose broker or market valuation. Each subtotal uses one price
source and the displayed reference FX; market quote timestamps identify the actual observations.
Broker values are excluded for manually changed quantities. Missing quotes/FX remain unknown and
show a priced subtotal with N/M coverage. Weights and both
charts use that same securities subtotal. Reported cash is also listed by native currency.
Signed cash balances use the displayed reference rate in the headline, and unknown balances or
missing FX leave the headline subtotal incomplete. Older quotes/reference rates are identified, and failed refreshes retain dated values
with an error rather than replacing them with zero. Source dates and attribution live in a closed
details section. Daily reference FX is not advertised as real-time or as an execution rate.

Cumulative unrealized gain/loss is shown for each position and the whole selected holdings source.
The gain/loss dropdown changes all displays together and defaults to percentage. The dropdowns for
valuation source, display currency, and gain/loss share a separate row below the summary. It
uses current market value minus recorded cost, not daily change or realized returns. Aggregate
percentage divides the sum of gains/losses by the sum of costs, rather than averaging percentages.
Recorded native book cost takes priority over quantity times average unit cost; recorded CAD book
cost is a fallback when neither native cost is available. Costs use the same current reference FX
observation as valuation; missing historical FX is not reconstructed. Cash and sold positions are
excluded, and dividends/fees are not separately added. Costs and gains stay in browser memory.

Missing costs, prices or required cost FX show an unavailable row and suppress the overall return
with N/M coverage; a partial return is never presented as the whole portfolio. Zero cost allows an
amount but no percentage. Signed exact decimal arithmetic is rounded only for display. Switching
percentage/amount or display currency does not fetch. CAD-only cost conversion adds a CAD leg to
the existing batched FX read only when needed; ordinary single-currency positions need none.

The animated allocation dialog switches between accessible pie/bar views without network work.
Dense legends group the tail after eleven positions while the table retains every position. Tiny,
zero and unpriced rows have explicit displays. Narrow tables scroll internally with the security
column retained. The valuation module loads only after the saved private view is visited; leaving
the resource page aborts pending price requests while retaining the view and scoped memory.

Revisits reuse bounded owner/unlock/source-version memory and valid temporary currency selections.
Price reads are revalidated after 60 seconds, with explicit refresh available immediately.
A brief tab return retains the completed display. Lock, logout and Owner/vault/generation
changes drop these display sets. They grant no write authority and never reshare Agent inputs. This is a
code/cache policy, not proof of a production latency target; cold/warm/provider timing requires
the separately authorized acceptance window.

### Followed FX and the Market layout

The Market page places followed exchange rates below the radar. A non-USD default currency derives
one USD/default pair; USD derives none. Manual pairs remain when the default changes. Dismissing
the automatic pair is remembered for that default/generation; a changed default starts a new
context. A manually followed pair matching the default stays manual, and removing it also dismisses
the current automatic equivalent. An older action cannot erase a newer context's dismissal.

Manual follows use the existing authenticated User store with at most12 pairs. The automatic entry
can make13 displayed pairs; one public batch remains within the existing20-pair producer bound.
The browser derives the default without a Config-to-User RPC. Preferences and rates load separately
from stocks, and neither changes an individual stock's native price currency.

Confirmed preferences survive internal navigation in account-scoped memory. Reentry/foreground
restoration revalidates metadata after60 seconds without clearing existing rows; there is no polling
timer. Explicit refresh checks the saved follows/default and rates. Config display refreshes are
read-only and cannot resume an uncertain settings mutation. Account changes mask old data before
effects run; uncertain FX writes are read back before another CAS, and conflicting add/remove
intents rebase on the latest pairs rather than overwriting another device's work.

Public FX requests contain currency pairs only, without credentials or portfolio facts. A small
reader validates closed fields, dates, requested identities and exact CAD reference-rate routes,
without loading private crypto. One cache read may be followed by one bounded refresh; failed or
older responses retain dated stale values. Checking authentication/preferences does not invent a
guest, empty list or default. Source/date/staleness remain visible and daily reference rates are
never described as real-time. Bank of Canada supplies these rates without a paid subscription.

Desktop radar and FX cards share the entire left quote panel height, including expanded details.
Only each list scrolls; search, actions and source footer stay outside those regions. The existing
watchlist's inner scroll is removed only inside the radar. Narrow screens stack quote/radar/FX,
with capped card heights and keyboard-focusable lists. Reduced-motion mode removes row animation.

## Private agent Inbox

Results now live in each Task Center detail, grouped by their actual historical
Agent connection. Removing an executor does not remove its history. The
`/inbox` path opens Task Center. Persistent result fragments resolve to the
owning task and open its report dialog. A retired foreground bookmark shows
a local notice without requesting the former report.
Unsaved task edits take precedence over a pending deep link.

The persistent report keeps its original signed evidence. The Worker verifies the pinned root, registry,
Run/manifest/receipt, recipient and AEAD before returning report text. Historical
revisions remain read only; old scheduling claims display Unknown unless the
producer supplies verified trigger provenance. Current assignment does not infer
which Agent produced a historical report.

Metadata loads independently with visible progress, bounded pagination and local
retry. The persistent feed loads one page initially. Further pages require Load more.
The selected task reads one task-history page and reuses its already verified Task Center state,
without a second state GET or an automatic32-page attribution scan. Sparse legacy history remains
explicitly incomplete until its cursor is exhausted. Selected-task pages are bounded to32 memory
entries and metadata to2,048 rows. Loaded unread counts show a lower bound until all pages are loaded.
Only observed result rows request title verification, through a two-item pool without marking
reports read. The task overview does not prefetch report ciphertext. Bodies use the owner/vault/generation scoped memory-only LRU
(10 reports, 16 MiB); metadata/title indexes are bounded to 2,048 resident rows.
List filters, selected row and scroll survive internal navigation. All private
content is hidden on lock/account/generation/visibility changes, and task deletion
invalidates open reports across same-root tabs. An explicit fresh ordinary-task
read precedes displaying a cached report.

Only a successfully presented current report may request its signed read-state CAS.
Prefetching, failed verification, historical reading and hidden dialogs cannot mark
it read. State changes retain the exact original signed packet after an unknown
response; explicit retry replays it rather than creating a replacement operation.
Conflicts require fresh metadata. Star/archive remain available within the dialog;
opening an old revision does not mark the latest revision read.

Background and fresh private reads share a two-transport queue, preserving distinct
fresh authority requests. Only opted-in display GETs coalesce; writes never do.
Queued cancellation cannot dispatch a late request after account change. Task-center
and provider route tables are shared by the browser boundary and server proxy.

The report viewer renders a small React-text Markdown subset with no HTML parsing, images or
automatic linked-page fetching. Links require credential-free HTTPS; citation/model conclusions
remain agent provided. Clipboard export requires a separate explicit plaintext warning. Frozen
input versions stay attached to the selected historical report, without claiming every input was
considered or the platform verified the analysis. Existing published-client trust limitations apply.

Result and revision bookmarks use the closed fragment
`#inbox/result/<resultId>[/revisions/<revision>]`. They contain opaque protocol identifiers only,
never report text, owner identifiers or credentials, and fragments are not sent to the Web server.
Opening a link still requires the current owner's login, unlocked workspace and the normal
receipt/grant/ciphertext verification. An explicit revision preserves historical reading without
marking the latest report read. A pending locked link waits for unlock; signing out or switching
accounts clears the previous session's navigation intent. Muse consent handoffs take precedence.

No cloud setting, IAM grant, database or resource is enabled by this UI change. Real remote Muse
host attachment, production activation and device acceptance keep their existing scope.

## Private task editor

Tasks is an additional bottom-sidebar view; Markets remains the default. It uses the same owner
workspace and Passkey Worker as Resources and Inbox, with Hub-only capability support. Brief and
custom templates edit private goals, output sections, language and delivery expectations on the
device. The existing unified catalogue supplies holdings, watchlist and YouTube references; a
watchlist task needs no broker connection. A selected source is discovery metadata, not evidence
that agent-encrypted inputs are already prepared or access has been granted.

Task-list and resource-catalogue reads publish independently. Each keeps its last successful
metadata during refresh or failure, displays its own loading/error state and offers a local retry.
A stale or refreshing catalogue cannot seed or select resources; saves still fetch current authority,
head and catalogue before sealing. Read failures do not replace the editor or successful task rows.
Brief non-actionable feedback expires after 4.5 seconds; refresh/reentry also clears old notices.
No new persistent cache is introduced here.

The direct task-list GET has a 15-second browser budget. The resource catalogue uses 11.5 seconds.
Both cover token acquisition, response bodies and backoff, and the Web proxy allows 12 seconds per
GET. Hub reserves finalization time inside its cooperative 10-second catalogue budget. A Web GET deadline adds only the fixed
`X-FolioView-Read-Failure: deadline` header to the existing closed error DTO; upstream headers cannot
forge it. Cancellation is silent, while timeout, pre-forward admission, service/network failure and
permission/session rejection have separate fixed UI messages. No server exception text is shown.
Only a GET rejected before forwarding with the existing safe-admission marker and exactly a
one-second retry hint may retry automatically, once, inside its original browser budget. Longer
hints, downstream failures and writes do not retry automatically. Write deadlines, exact signed
retry packets, idempotency and acknowledgement verification retain their existing behavior.

Drafts, including incomplete rules, are PRF-sealed in IndexedDB with owner, vault, task and base
version binding and atomic cross-tab revision checks. The server receives only the existing signed
envelope, opaque bindings and approved metadata. Local preview checks resource requirements and
rule semantics before explicit save. Source scope, key epoch and recipient changes receive
separate confirmation from ordinary edits. New writes use the current registered device and
exact owner device/recovery recipients; saving never silently expands an agent grant.

Task versions are immutable. Explicit pause/resume/archive produces a newly signed encrypted
version and transition intent. Historical views verify the selected chain and writer at the
original time; a historical read does not enable current writes. On conflict the encrypted draft
remains, and the user can explicitly rebase it against a verified current head. A lost response
retains the original signed ciphertext operation durably; recovery resends that exact packet.
Stale keys refuse replay. A verified original acknowledgement is followed by a verified current
head before success is displayed; later failed refresh retains the retry packet and draft.

Lock, logout, hidden pages and owner/generation changes mask private editor state and invalidate
late work. Returning to the same unlocked tab restores the editor and clears any in-progress
confirmation. No task plaintext, private key, PRF output or bearer token is written to URLs, localStorage
or logs. The published-client trust limits described above still apply: an operator able to
replace the client could change the code delivered to a user.

Expected delivery is a local time-zone-aware hint, not a provider schedule or evidence of a missed
run. Saving does not configure Muse, run a model or expose private rules through Config. Handoff
only copies an opaque task ID on explicit action; actual connection consent remains separate.
No cloud configuration, database migration or new resources are part of this change.

Resource cards can hand an opaque source reference and epoch to Tasks. The request is owner-scoped,
revalidated against the current catalogue, and requires a separate explicit start after unlock.
Unreviewed local drafts block edits and transitions until restored or explicitly discarded.
Recovered operations cannot delete a retained draft merely because its task ID matches; only a
reviewed current save clears its associated exact draft revision, and explicit discard uses CAS.

## Holdings lifecycle and recoverable changes

Resources provides explicit review and confirmation for invalidating previous source access,
disconnecting future use, and logically deleting a holdings source. Disconnect preserves unlocked
owner history; deletion hides it, including while acknowledgement is pending. Neither action recalls
already decrypted copies or claims physical erasure of retained ciphertext/backups. Reimporting after
a terminal action requires an explicitly created independent source; creation anchors retain the
existing ten-source limit. Source selection never silently reconnects an old source.

The controller reads Portfolio state before authority synchronization, so a locally advanced pending
fence remains recoverable while Hub still reports the old epoch. A request is not presented as
completed until its exact receipt is acknowledged and current state is reread. A remotely accepted
operation can resume with its owner-authenticated receipt even without a local retry packet.
Unknown state disables saving and access changes. Fresh account-scope comparisons require explicit
invalidation or independent data before changing the saved account set; invalidation retains the CSV
preview for a separate explicit save. Known revoking/terminal state cannot produce a new upload.

The Worker signs only closed source actions. Public creation/mutation packets are persisted before
network submission and replayed unchanged after interruption; no CSV, holdings plaintext or private
key is added to those records. Creation recovery reuses its original source ID and derived incarnation.
Same-source uploads and lifecycle packets stage atomically across tabs. Receipt verification and
local cleanup compare the full original row and respect account/session cancellation. Historical
signature verification permits recovery after renewal without granting old keys new signing rights.
Local cleanup of an unaccepted stale mutation requires a newer epoch or authority version and a
fresh missing receipt; stale creation cleanup requires a cryptographically advanced registry and
the complete current directory. These actions clear local public retry state, never server data.

The Portfolio owner bridge adds only the fixed source-operation synchronization POST with a closed
1 KiB body and exact acknowledged-response validation. Mutation and upload receipt reads accept the
full existing operation-ID alphabet; source and snapshot identifiers retain their own constraints.
No backend, shared contract, cloud permission, broker connection or Muse activation changes are
part of this Web delivery. Synthetic crypto/storage/controller checks and local responsive previews
remain separate from real Google/Passkey and cloud-workload lifecycle acceptance.

### Task center

The unlocked task view shows verified private names with a three-item decryption
pool and a version/scoped memory cache. Name loading does not select the editor or
create a draft. Each failed name can be retried independently. Safe metadata
revisits reuse their brief display cache; writes still fetch fresh authority.

The editor uses Goal → Resources and execution → Review. Advanced output options
stay collapsed. Optional Hub capabilities enable zero or more provider assignments,
Manual/Scheduled modes, user-selected days/time/IANA zone, task-local manual
requests, and Trash/restore. Tasks in Trash can be restored for 30 days. An owner can
confirm permanent removal of the selected task and its reports earlier. Schedule previews skip DST gaps and choose the first
fold occurrence. An Agent-reported enabled plan is distinct from a proven native
schedule or a completed Run. Existing rollout gates remain unchanged.
After capabilities load successfully, task details explain when immediate execution is not
enabled for the account. Loading or failed capability reads do not show that conclusion;
existing run/delete guards and Agent confirmation requirements remain unchanged.

The resource picker retains unavailable discovery rows as disabled choices and provides a local
retry for partial discovery. An existing selection can remain checked by its validated display
reference while its current epoch is unknown; this does not create a selectable binding or grant.
Only the original fresh catalogue and Worker checks can authorize a saved change. Loading and
failed reads do not enable choices, and retry does not clear the editor's retained bindings.

Root-bound controls are signed only in the Worker and sealed into a separate
IndexedDB outbox before transport. Unknown saves retrieve the original receipt,
replay the identical request, or explicitly cancel a never-submitted operation
using the Hub's atomic fingerprint fence. Committed operations cannot be undone by
that recovery action. Task deletion and restore leave old assignments inert.
Manual requests select one or more current executors, survive navigation and
reload, and display actual pickup/Run/result stages. Explicit copy-to-Agent
continuation is offered while waiting; this release does not claim automatic
native dispatch. No production migration or online acceptance is performed.

Reopening a recently viewed task can reuse its verified current detail for 30 seconds. The
eight-entry, 4 MiB page-memory cache requires matching task metadata, vault version and unlock
scope. Explicit metadata refresh, mutation, route exit and lock clear the detail cache.
A brief tab return preserves the current selection and editor.
On first open, the current overview can supply the original encrypted packet after a fresh vault
check. The worker still verifies it and its original receipt time bounds reuse. Historical detail
requests read the requested version. Saves still verify the current vault, task head and resource
bindings before sealing a change.

Task-list navigation does not discover Agent credentials or load the resource catalogue. A task
detail reads the verified assignments for that task. A legacy task with resource bindings can
read its original authority and resolve its connection through the current vault’s provider map.
An executor read failure offers retry in that field. The task editor and Agent Management request
credential discovery when they need the available connections. A resource handoff waits for a
confirmed catalogue before seeding the task, and source read failures keep a local retry.
Leaving the route cancels display discovery while preserving the existing operation lane and
same-session verified state. Task metadata and real report unread feeds still load in full on the
task list; a deferred connection read is not evidence that all visible data met a latency target.
Legacy report attribution independently reads the existing bounded Owner connection list, retaining
revoked actors' historical provider labels only within the current vault. It never grants access,
sets connection state, populates credential views or guesses a provider from client IDs. Per-report
v3 attribution takes precedence; absent attribution remains unknown. This map uses the same scoped,
30-second page-memory reuse with bounded reads/cancellation and explicit retry. Its pending or failed
read cannot mark the result view complete; real unread totals are still computed from the full feeds.

Resource lists retain successful same-owner, vault, unlock-generation, vault-version and source-epoch
snapshots across internal navigation. Returning after 30 seconds revalidates the requested lists.
An uninterrupted foreground visit keeps verified rows usable without polling. Follow-list saves
submit the verified revision, so a concurrent edit is rejected. Starting a refresh temporarily
blocks dependent actions. Going offline or a failed refresh keeps previous rows visible and marks
them stale. Reconnecting rereads the requested sources once when the page is visible. The shared
Market watchlist uses its existing reload path. Failed checks leave an explicit retry.
Follow writes invalidate the catalogue before dispatch, and uncertain writes require a successful
read before another attempt. Holdings updates still invalidate discovery.
Account or vault scope changes mask old rows during render and fence delayed callbacks.

The default holdings category waits for the existing verified workspace scope before requesting
its catalogue. This is the same Owner/vault/unlock prerequisite used by private display names;
it does not wait for name capabilities, feature availability, Portfolio data or an idle workspace.
During initialization the catalogue remains unknown. Becoming eligible starts the required read,
with the existing 30-second same-scope receipt reuse and all Owner, vault, generation and source
fences. Losing this prerequisite cancels only pending catalogue discovery and hides its selection
context; it does not cancel User list reads or follow-list writes. Watchlist and channel categories
read their account lists without requesting the Hub catalogue. Explicit holdings retry and task selection
also require the current catalogue demand. Legacy library callers retain their default discovery.

Eligible automatic resource discovery and private-name reads share one
`GET /api/v3/resources/display` through the existing in-flight display pool. A private host
association records the exact public Vault snapshot already accepted by an existing Worker call;
normal unlock and shared resume publish that association atomically with the unlocked state.
Read-only access remains eligible. Optional association failure preserves the successful original
operation and its independent read paths. Unaccepted replacement objects do not inherit a proof.
The association keeps private copies of the Owner/vault/Root/version/checkpoint/epoch fields and
source refs/epochs; it correlates display data and never installs authority. Original alias
signature/decryption, pending-operation recovery, fresh action checks and write eligibility remain.

Both subscribers validate the complete bounded response before extracting their existing DTO and
require all seven returned scope fields to match. Only the exact `separate/aggregate_too_large`
hint uses the old catalogue/capabilities/list reads. Errors, 404 and malformed or stale-scope replies
stay errors. The optional bounded coalescing scope is local to the existing pool and never enters
URL, headers or body. It prevents a new scope joining an old in-flight read; each subscriber retains
its own cancellation. Read-context changes affect only read lanes, preserving User writes and alias
journals. Explicit catalogue/name refreshes and write acknowledgements keep their original fresh
read paths. Existing independent 30-second receipts are retained, and catalogue-only demand does
not start a name Worker chain. No completed compound response is cached or replayed.

The first verified holdings snapshot can reuse a fresh catalogue or wait for its current read.
Reuse requires the same Auth session and workspace scope, all four source-reference fields,
source epoch and snapshot ID to match the fully validated catalogue. This comparison retains the
original receipt time. A successful mismatch needs a fresh read; a further mismatch stays stale
with explicit retry, and a failed or cancelled read is not retried automatically. Actual snapshot
changes still invalidate discovery immediately. Owner, scope, source and read-serial changes fence
the old observer; a superseding read cannot mark an unconfirmed published head fresh. Legacy callers
without the bound snapshot context retain their existing version invalidation.

The channel-follows list is requested when its category is selected, using the same bounded read,
shared 30-minute tab-return window, explicit retry and revision-based writes. The default holdings category does
not wait for that unused list. Until requested, channels remain unknown rather than an empty list;
selecting the category shows its real loading, failure or saved rows. Leaving this category cancels an unfinished channel read and preserves explicit follow-list writes.

An unlocked holdings error retries the selected source through the existing `readStored` path,
including current vault/authority/metadata checks. It no longer takes the read-only unlock path
that skips the failed Portfolio read. A failed retry remains a failure; the locked vault lifecycle
recovery path is unchanged.

A visible writable shared-unlock resume can restore source selection before source metadata or
content has been read. Resources masks the head metadata, decrypted content and import preview
while hidden. Returning within 30 minutes of a verified read restores that display for the
same selected source and unlock generation. A scope change, expired return or interrupted operation
requires fresh authority. For an unread selected source or a saved head whose content is missing, Resources performs
one `readStored` per Owner/vault/display-cache generation and canonical selected source, through the
existing fresh-vault and Portfolio authority path. Complete writable unlock is required; previews,
new-source flows, unfinished mutations or uploads, busy state and errors keep their original guards.
Hidden/inactive pages and read-only/device-approval sessions do not start this recovery. A successful
empty head in the current display generation and already-restored content do not trigger another
read. Failure stays on the explicit retry path; route reentry and repeated visibility events do not
create an automatic retry loop. Unknown or unread saved holdings show the existing delayed loading
status and cannot expose an actionable empty importer or position editor; only a confirmed empty
head or an explicit new-source flow can start from empty. The source caption waits for actual
content instead of guessing a CSV source. Local pending-operation recovery records remain intact,
and this read never replays a save or source mutation.

Task homepage automatic reads use one fixed Owner-only
`POST /api/v3/tasks/{vault}/overview/query` shared by task metadata, task-center capabilities,
the first persistent report page and the historical provider map. The browser
accepts the earlier complete feed shape during rollout and displays persistent
results. The response retains the 32-task list and 20-row persistent report page
with its cursor. Up to four original encrypted
task packets may be included; successful cached name versions are only bandwidth hints. All
composition and original nested DTO parsing finishes before any part publishes, and the original
two-worker name queue still verifies each uncached task. A null packet section does not complete
missing names: only those names use the original packet query. Visibility restoration may retain
metadata rows while clearing decrypted names. Name backfill waits for that read's validated metadata
receipt and adopts its inline packets before using the original packet query. A superseded receipt
cannot publish a late name or failure, and failed metadata reads require explicit retry. Receipt
replay keeps the original timestamp; this coordination does not extend the 30-second freshness or
remove the existing two-worker verification bound. The locked task page shows the unlock controls.
Task lists and resource selection wait for a verified unlock scope. They resume automatically after
unlock, including when a shared session becomes available. Owner, lock and unlock-generation changes
discard late receipts and names. Partial feeds retain real partial unread counts
and cannot mark the homepage ready. The overview proxy has a 20-second deadline and the browser
allows 24 seconds for queueing, transport and validation. A proxy 503 leaves a separate 15-second
budget for the original task list. A failed first read shows a retry in the task list, which
also rechecks unavailable run controls and report reads. An empty list requires a successful read.

Selecting a current task uses the Owner-only `POST /api/v3/task-center/{vault}/tasks/{task}/detail/query`.
The task and executor views share a request within that selection. A client can request the original
current-vault response and full task metadata in the same transaction. The browser passes the response
through the usual vault and source checks. If that section is unavailable it fetches the original
vault endpoint. Only a fresh, matching full task head can reconfirm an already verified inline packet.
The browser requests a packet only when it needs the ciphertext. For older tasks, the response can
also include the original grant and its provider attribution. Existing packet, task state, ownership
and version checks apply to the corresponding sections. An explicitly unavailable section can use
its original endpoint. Opening a historical version and submitting a command retain their own reads.

A direct link can open a task before the first list page arrives, including a task outside that page.
The opening overview can request the linked task as the first of its four encrypted packets.
The link shares that request with the list. If the task is outside the loaded page, the packet
is unavailable, or the overview fails, the link uses the original authorized task read. After
ten seconds it starts an independent task read. Either read can supply the verified body while
the list keeps its own deadline. When an older server rejects the preference, the page retries the
ordinary overview once and omits that preference for subsequent reads in the same scope.
An automatic link can consume the one-use, five-second
User vault display receipt from unlock. A selection that needs a fresh User vault check starts it
alongside the Hub detail read and verifies both before opening the body. Once a linked task body
is verified, Web requests its control state and manual-run history together from Hub. The Web
proxy verifies the owner, vault and task in returned history rows. Web checks the state in the
Worker and reads the encrypted local outbox before enabling actions for that visit. An older
Hub or an oversized combined response can use the original state and history endpoints.
Starting a run still checks the original authority and active requests for that task.

The single overview cache is local to the task-page hooks and keyed by Owner login, vault,
unlock generation and vault version. Its short receipt lifetime uses the original receipt time.
The rendered list and selected page retain their own 30-minute display window on tab return. Scope changes and hidden pending work fence late results;
replaying a receipt never extends its lifetime. Explicit list and report refreshes, More, selected
details and writes keep their original routes and invalidate display reuse without prewarming.
A soft invalidation removes the reusable receipt and prevents the old attempt from refilling the
cache; existing subscribers may finish subject to each consumer's original serial/scope fence.
Write, scope and lock invalidations also abort the pending attempt. The fixed read-only POST uses the existing bounded read queue; there is no generic POST batching,
write replay or fallback from malformed compositions to a collection of independent reads.

The actual browser Worker has its own directory verifier and consumes the shared static
certificate verifier explicitly. Each history attempt owns a fresh verifier over private Root/JWS
snapshots, bounded to 128 successful entries and one MiB. It can reuse only the verified certificate
payload, public-key thumbprint and payload digest within that attempt. Every checkpoint signature
and original Owner/vault/issuer/role/active/revoked/time/epoch/chain check still runs; no Worker,
session or cross-request authorization result is cached. Private snapshots also bind verification
and adoption across awaits. This does not alter private keys or the Worker RPC protocol.

Agent Management unlock uses the same result-mode unlock with writable-state verification as
Task Center. It keeps the original current/archive/current, Passkey, Worker and device-approval
sequence but does not start a Portfolio holdings read. Resources still read their selected source
when opened; delayed unlock replies cannot restore a previous Owner.

An ordinary explicit `readStored` may use the fixed Owner-only Portfolio
`POST /api/v3/holdings/sources/{source}/view/query` immediately after its fresh current vault has
passed the original Worker verifier. Its exact preconditions come from that same vault, selected
source and Worker authority. The client checks actual local source-mutation journals and upload
outboxes before this attempt and again before adopting its result. A newly discovered journal
returns to the original metadata-first recovery with the same fresh vault context, even before
React renders it; the fallback does not issue another combined view.

A complete view carries the original source metadata and snapshot DTOs. Their vault, source,
reference, revision and retained snapshot epoch must agree; the original Worker still verifies and
opens the ciphertext before metadata/content publish together. A null snapshot represents only a
verified empty source. The two-null `sync_required` and `separate` modes resume the original
metadata-first authority-sync and recovery sequence; malformed, failed or cryptographically invalid
replies do not trigger that fallback. Other `readSaved` callers, writes, unknown acknowledgements,
read-only sessions and device approval retain their original paths. This display read neither
installs client authority nor acknowledges or repeats a pending write.
