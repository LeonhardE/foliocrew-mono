const assert = require("node:assert/strict"),
  test = require("node:test");
const { compile } = require("./resource-library-helpers.cjs");
const { hooks } = require("./resource-ui-harness.cjs");

const helpers = compile("../lib/task-execution-helpers.ts");

function makeAssignment(provider, overrides = {}) {
  return {
    assignment: {
      assignmentId: `assign_${provider}`,
      provider,
      taskVersion: 2,
      executionEpoch: 1,
      ruleVersion: 3,
      assignmentVersion: 4,
      executionRoute: "mcp",
      modelId: null,
      credential: { connectionId: `conn_${provider}`, clientId: `cli_${provider}` },
      ...overrides.assignment,
    },
    plan: overrides.plan ?? null,
  };
}

function makeGroup(provider, overrides = {}) {
  return {
    provider,
    current: { connection: { connectionId: `conn_${provider}` }, credential: { status: "active" } },
    availableModels: [],
    defaultModelId: null,
    preferredRoute: "mcp",
    tracks: {
      mcp: true,
      apiKey: false,
      platformTrial: false,
      hasTokenSealedKeys: true,
      hasServerSealedKeys: false,
      ...overrides.tracks,
    },
    apiKey: { configured: false, availableModels: [], defaultModelId: null },
    routineTrigger: overrides.routineTrigger ?? null,
    dispatchMode: "conversational_pickup",
    ...overrides,
  };
}

test("computeExecutorReadiness implements the 3-tone truth table and stale invalidation", () => {
  const assignments = [
    makeAssignment("muse"),
    makeAssignment("chatgpt"),
    makeAssignment("claude"),
    makeAssignment("gemini", { assignment: { executionRoute: "platform_trial" } }),
  ];
  const groups = {
    muse: makeGroup("muse"),
    chatgpt: makeGroup("chatgpt"),
    claude: makeGroup("claude"),
    gemini: makeGroup("gemini", {
      tracks: { mcp: false, apiKey: false, platformTrial: true, hasServerSealedKeys: true },
    }),
  };
  const trial = {
    enabled: true,
    month: "2026-12",
    model: "gemini-2.5-flash",
    userLimit: 5,
    userUsed: 1,
    globalLimit: 500,
    globalUsed: 10,
    remainingRuns: 4,
    exhausted: false,
    globalExhausted: false,
  };

  // Initial unconfirmed scheduled state: Gemini Green, ChatGPT/Claude/Muse Amber.
  const initial = helpers.computeExecutorReadiness({
    currentAssignments: assignments,
    scheduled: true,
    activeRuleVersion: 3,
    groupByProvider: groups,
    workState: "needs_subscription",
    geminiTrial: trial,
    pendingConsentProviders: [],
    readinessState: null,
    connectionsPending: false,
  });
  const byProvider = Object.fromEntries(initial.map((item) => [item.provider, item]));
  assert.equal(byProvider.gemini.tone, "positive");
  assert.equal(byProvider.gemini.autoWake, true);
  assert.equal(byProvider.chatgpt.tone, "warning");
  assert.equal(byProvider.chatgpt.actionKind, "enable_chatgpt_work");
  assert.equal(byProvider.claude.tone, "warning");
  assert.equal(byProvider.claude.actionKind, "configure_claude_routine");
  assert.equal(byProvider.muse.tone, "warning");
  assert.equal(byProvider.muse.actionKind, "confirm_muse_setup");

  const summary = helpers.summarizeScheduleReadiness(initial, true);
  assert.equal(summary.mode, "partial");
  assert.equal(summary.autoWakeCount, 1);
  assert.equal(summary.needSetupCount, 3);

  // Confirm Muse + Claude Routine + ChatGPT Work -> all 4 Green!
  const confirmed = helpers.computeExecutorReadiness({
    currentAssignments: assignments,
    scheduled: true,
    activeRuleVersion: 3,
    groupByProvider: {
      ...groups,
      claude: makeGroup("claude", { routineTrigger: { configured: true } }),
    },
    workState: "ready",
    geminiTrial: trial,
    pendingConsentProviders: [],
    readinessState: {
      items: [
        {
          ack: {
            assignmentId: "assign_muse",
            provider: "muse",
            confirmedTaskVersion: 2,
            confirmedExecutionEpoch: 1,
            confirmedRuleVersion: 3,
            confirmedAssignmentVersion: 4,
            confirmedRoute: "mcp",
            confirmedConnectionId: "conn_muse",
            confirmationKind: "external_schedule",
          },
          stale: false,
          staleReasons: [],
        },
      ],
    },
    connectionsPending: false,
  });
  assert.ok(confirmed.every((item) => item.tone === "positive"));
  assert.equal(helpers.summarizeScheduleReadiness(confirmed, true).mode, "all_ready");

  // Schedule bump (ruleVersion 3 -> 4) auto-invalidates Muse ack back to Amber with stale=true.
  const staleAfterEdit = helpers.computeExecutorReadiness({
    currentAssignments: assignments,
    scheduled: true,
    activeRuleVersion: 4,
    groupByProvider: groups,
    workState: "ready",
    geminiTrial: trial,
    pendingConsentProviders: [],
    readinessState: {
      items: [
        {
          ack: {
            assignmentId: "assign_muse",
            provider: "muse",
            confirmedTaskVersion: 2,
            confirmedExecutionEpoch: 1,
            confirmedRuleVersion: 3,
            confirmedAssignmentVersion: 4,
            confirmedRoute: "mcp",
            confirmedConnectionId: "conn_muse",
            confirmationKind: "external_schedule",
          },
          stale: false,
          staleReasons: [],
        },
      ],
    },
    connectionsPending: false,
  });
  const museStale = staleAfterEdit.find((i) => i.provider === "muse");
  assert.equal(museStale.tone, "warning");
  assert.equal(museStale.stale, true);
  assert.ok(museStale.staleReasons.includes("rule_version"));

  // Pending consent and Gemini trial exhaustion show Red blockers.
  const blocked = helpers.computeExecutorReadiness({
    currentAssignments: assignments,
    scheduled: true,
    activeRuleVersion: 3,
    groupByProvider: groups,
    workState: "ready",
    geminiTrial: { ...trial, remainingRuns: 0, exhausted: true },
    pendingConsentProviders: ["muse"],
    readinessState: null,
  });
  assert.equal(blocked.find((i) => i.provider === "muse").tone, "negative");
  assert.equal(blocked.find((i) => i.provider === "muse").actionKind, "approve_consent");
  assert.equal(blocked.find((i) => i.provider === "gemini").tone, "negative");
  assert.equal(blocked.find((i) => i.provider === "gemini").actionKind, "upgrade_gemini_byok");
});

test("useWorkSubscription skips duplicate work-events calls while summary is prefetched or pending", async () => {
  const h = hooks();
  const { useWorkSubscription } = compile(
    "../components/useWorkSubscription.ts",
    { react: h.react },
    { AbortController, document: { visibilityState: "visible" } },
  );
  let calls = 0;
  let prefetched = null;
  let prefetchedPending = true;
  const read = async () => {
    calls++;
    return {
      contractVersion: "folioview.agent-workspace.v2.0",
      connectionId: "conn_cgpt",
      state: "ready",
    };
  };
  let result;
  const draw = () =>
    h.render(() => {
      result = useWorkSubscription(
        "scope_A",
        "vault_A",
        "conn_cgpt",
        read,
        prefetched,
        0,
        prefetchedPending,
      );
      return null;
    });

  draw();
  await Promise.resolve();
  assert.equal(calls, 0, "does not fire work-events while /summary?version=2 is pending");

  prefetchedPending = false;
  prefetched = { state: "ready", connectionId: "conn_cgpt" };
  draw();
  await Promise.resolve();
  assert.equal(calls, 0, "uses prefetched /summary?version=2 state with zero extra HTTP call");
  assert.equal(result.state, "ready");

  const liveResult = await result.verifyLive();
  assert.equal(calls, 1, "explicit verifyLive executes a live GET");
  assert.equal(liveResult, "ready");
  h.close();
});

test("computeExecutorReadiness surfaces reconnected superseded assignments for 1-click sync or reconnect", () => {
  const active = [makeAssignment("muse")];
  const superseded = [
    makeAssignment("chatgpt", {
      assignment: {
        assignmentId: "assign_chatgpt_old",
        assignmentVersion: 9,
        credential: { connectionId: "conn_chatgpt_old", clientId: "cli_chatgpt" },
      },
      plan: { currentAssignment: false },
    }),
    // Duplicate active provider should not produce a second entry.
    makeAssignment("muse", {
      assignment: { assignmentId: "assign_muse_old", assignmentVersion: 1 },
      plan: { currentAssignment: false },
    }),
    // Disconnected slot with no active credential must emit reconnect_agent.
    makeAssignment("claude", {
      assignment: { assignmentId: "assign_claude_old", assignmentVersion: 2 },
      plan: { currentAssignment: false },
    }),
  ];
  const groups = {
    muse: makeGroup("muse"),
    chatgpt: makeGroup("chatgpt", {
      current: {
        connection: { connectionId: "conn_chatgpt_new", status: "active" },
        credential: { status: "active" },
      },
    }),
    claude: makeGroup("claude", {
      current: {
        connection: { connectionId: "conn_claude", status: "active" },
        credential: { status: "revoked" },
      },
    }),
  };

  const items = helpers.computeExecutorReadiness({
    currentAssignments: active,
    supersededAssignments: superseded,
    scheduled: true,
    activeRuleVersion: 3,
    groupByProvider: groups,
    workState: "ready",
    geminiTrial: null,
    pendingConsentProviders: [],
    readinessState: null,
    connectionsPending: false,
  });

  assert.equal(items.length, 3);
  const byProvider = Object.fromEntries(items.map((item) => [item.provider, item]));
  assert.equal(byProvider.chatgpt.tone, "warning");
  assert.equal(byProvider.chatgpt.actionKind, "sync_updated_connection");
  assert.equal(byProvider.claude.tone, "negative");
  assert.equal(byProvider.claude.actionKind, "reconnect_agent");
  const summary = helpers.summarizeScheduleReadiness(items, true);
  assert.equal(summary.needSetupCount, 3);

  // While connectionsPending is true and geminiTrial is not yet loaded (null),
  // computeExecutorReadiness must not flash upgrade_gemini_byok (0/5 blocked).
  const pendingItems = helpers.computeExecutorReadiness({
    currentAssignments: [
      makeAssignment("gemini", { assignment: { executionRoute: "platform_trial" } }),
    ],
    supersededAssignments: [],
    scheduled: true,
    activeRuleVersion: 3,
    groupByProvider: {
      gemini: makeGroup("gemini", {
        tracks: { mcp: false, apiKey: false, platformTrial: true, hasServerSealedKeys: false },
      }),
    },
    workState: "checking",
    geminiTrial: null,
    pendingConsentProviders: [],
    readinessState: null,
    connectionsPending: true,
  });
  assert.equal(pendingItems[0].tone, "positive");
  assert.equal(pendingItems[0].actionKind, "none");
  assert.equal(pendingItems[0].trialRemaining, undefined);
});

test("manual tasks do not emit scheduled setup blockers and check active Claude routine status", () => {
  const assignments = [
    makeAssignment("muse"),
    makeAssignment("chatgpt"),
    makeAssignment("claude"),
    makeAssignment("gemini", { assignment: { executionRoute: "platform_trial" } }),
  ];
  const groups = {
    muse: makeGroup("muse"),
    chatgpt: makeGroup("chatgpt"),
    claude: makeGroup("claude", {
      routineTrigger: { configured: true, autoWakeStatus: "needs_relink" },
    }),
    gemini: makeGroup("gemini", {
      tracks: { mcp: false, apiKey: false, platformTrial: true, hasServerSealedKeys: false },
    }),
  };
  const trial = {
    enabled: true,
    month: "2026-12",
    model: "gemini-4-hydrogen",
    userLimit: 3,
    userUsed: 0,
    globalLimit: 60,
    globalUsed: 0,
    remainingRuns: 3,
    exhausted: false,
    globalExhausted: false,
  };

  assert.equal(helpers.isClaudeRoutineActive(groups.claude), false);
  assert.equal(
    helpers.isClaudeRoutineActive(
      makeGroup("claude", { routineTrigger: { configured: true, autoWakeStatus: "active" } }),
    ),
    true,
  );
  assert.equal(
    helpers.resolveWakeCapability("claude", "mcp", groups.claude),
    "conversational_pickup",
  );

  const manualItems = helpers.computeExecutorReadiness({
    currentAssignments: assignments,
    scheduled: false,
    activeRuleVersion: 3,
    groupByProvider: groups,
    workState: "needs_subscription",
    geminiTrial: trial,
    pendingConsentProviders: [],
    readinessState: null,
    connectionsPending: false,
  });
  for (const item of manualItems) {
    assert.equal(item.tone, "positive", `${item.provider} manual should be positive`);
    assert.equal(item.actionKind, "none", `${item.provider} manual should have no blocker`);
  }
  const byProvider = Object.fromEntries(manualItems.map((i) => [i.provider, i]));
  assert.equal(byProvider.claude.source, "manual_pickup");
  assert.equal(byProvider.chatgpt.source, "manual_pickup");
  assert.equal(byProvider.muse.source, "manual_pickup");
  assert.equal(byProvider.gemini.source, "auto_wake_verified");
  const manualSummary = helpers.summarizeScheduleReadiness(manualItems, false);
  assert.equal(manualSummary.mode, "manual");
  assert.equal(manualSummary.needSetupCount, 0);

  // Genuine blockers (consent / revoked / superseded) still surface in manual mode.
  const blockedManual = helpers.computeExecutorReadiness({
    currentAssignments: [makeAssignment("claude")],
    scheduled: false,
    activeRuleVersion: 3,
    groupByProvider: groups,
    pendingConsentProviders: ["claude"],
    readinessState: null,
    connectionsPending: false,
  });
  assert.equal(blockedManual[0].tone, "negative");
  assert.equal(blockedManual[0].actionKind, "approve_consent");

  // Legacy /mcp/v3 connections (hasTokenSealedKeys === false) must never report ready even when Work is subscribed.
  const legacyChatgpt = makeGroup("chatgpt", {
    tracks: {
      mcp: true,
      apiKey: false,
      platformTrial: false,
      hasTokenSealedKeys: false,
      hasServerSealedKeys: false,
    },
  });
  assert.equal(helpers.isLegacyMcpConnection(legacyChatgpt), true);
  assert.equal(
    helpers.resolveWakeCapability("chatgpt", "mcp", legacyChatgpt, "ready"),
    "conversational_pickup",
  );
  const legacyItems = helpers.computeExecutorReadiness({
    currentAssignments: [makeAssignment("chatgpt")],
    scheduled: true,
    activeRuleVersion: 3,
    groupByProvider: { chatgpt: legacyChatgpt },
    workState: "ready",
    geminiTrial: null,
    pendingConsentProviders: [],
    readinessState: null,
    connectionsPending: false,
  });
  assert.equal(legacyItems[0].tone, "negative");
  assert.equal(legacyItems[0].actionKind, "upgrade_mcp_v4");
  assert.equal(legacyItems[0].autoWake, false);
});
