const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { transformSync } = require("next/dist/build/swc");
function compile(file, imports = {}, globals = {}) {
  const { code } = transformSync(readFileSync(path.join(__dirname, file), "utf8"), {
    filename: file,
    jsc: {
      parser: { syntax: "typescript", tsx: file.endsWith("tsx") },
      target: "es2022",
      transform: { react: { runtime: "automatic" } },
    },
    module: { type: "commonjs" },
  });
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (name) => {
      if (name === "node:crypto") return require("node:crypto");
      if (["@/lib/resource-display", "../resource-display", "./resource-display"].includes(name))
        return compile("../lib/resource-display.ts", {}, globals);
      if (["../display-name-contract", "./display-name-contract"].includes(name))
        return compile("../lib/display-name-contract.ts");
      if (
        !Object.hasOwn(imports, name) &&
        ["@/lib/task-detail-read", "../task-detail-read"].includes(name)
      )
        return require("./task-overview-helpers.cjs").detail;
      if (name === "@/lib/report-provider-attribution")
        return compile("../lib/report-provider-attribution.ts");
      if (name === "./task-types" && !Object.hasOwn(imports, name))
        return compile("../lib/task-types.ts");
      if (name === "./connection-summary" && !Object.hasOwn(imports, name))
        return compile("../lib/connection-summary.ts");
      if (name === "./resource-library") return contracts;
      if (
        !Object.hasOwn(imports, name) &&
        ["@/lib/holdings-view", "../holdings-view"].includes(name)
      )
        return require("./holdings-view-helpers.cjs");
      if (
        !Object.hasOwn(imports, name) &&
        ["@/lib/holdings-history", "../holdings-history"].includes(name)
      )
        return require("./holdings-history-helpers.cjs");
      if (
        !Object.hasOwn(imports, name) &&
        ["@/lib/task-overview", "../task-overview"].includes(name)
      )
        return require("./task-overview-helpers.cjs").overview;
      if (
        !Object.hasOwn(imports, name) &&
        ["@/lib/task-overview-request", "../task-overview-request"].includes(name)
      )
        return require("./task-overview-helpers.cjs").request;
      if (name === "./WorkspacePanels")
        return require("./workspace-panel-helpers.cjs").panelStandins(imports);
      if (name === "@/components/WorkspaceAccessBanner" && !Object.hasOwn(imports, name))
        return { WorkspaceAccessBanner: () => null };
      if (name === "@/components/InvitationRequestDialog" && !Object.hasOwn(imports, name))
        return { InvitationRequestDialog: () => null };
      if (["./WorkspaceFeedback", "./ReportDialog"].includes(name))
        return require("./workspace-feedback-helpers.cjs").component(name, imports);
      if (name === "./public-market-json") return compile("../lib/public-market-json.ts");
      if (["@/lib/holdings-publication", "./holdings-publication"].includes(name))
        return compile("../lib/holdings-publication.ts", { "./resource-library": contracts });
      if (["@/lib/user-recovery-route", "../user-recovery-route"].includes(name))
        return compile("../lib/user-recovery-route.ts");
      if (name === "@/lib/workspace-invitations") return compile("../lib/workspace-invitations.ts");
      if (name === "@/lib/user-management") return compile("../lib/user-management.ts");
      if (name === "@/lib/persistent-owner-routes" && !Object.hasOwn(imports, name))
        return compile("../lib/persistent-owner-routes.ts");
      if (name === "@/lib/provider-groups" && !Object.hasOwn(imports, name))
        return compile("../lib/provider-groups.ts");
      if (name === "@/lib/provider-links" && !Object.hasOwn(imports, name))
        return compile("../lib/provider-links.ts");
      if (name === "@/lib/task-execution-helpers" && !Object.hasOwn(imports, name))
        return compile("../lib/task-execution-helpers.ts");
      if (name === "@/lib/workspace-cache") return compile("../lib/workspace-cache.ts");
      if (name === "@/lib/account-preference-reads")
        return compile("../lib/account-preference-reads.ts", {
          "./workspace-cache": compile("../lib/workspace-cache.ts"),
        });
      if (["@/lib/holdings-facts", "./holdings-facts"].includes(name))
        return compile("../lib/holdings-facts.ts");
      if (["@/lib/reference-history", "../reference-history", "./reference-history"].includes(name))
        return compile("../lib/reference-history.ts");
      assert.ok(Object.hasOwn(imports, name), name);
      return imports[name];
    },
    crypto: require("node:crypto").webcrypto,
    atob,
    btoa,
    TextEncoder,
    TextDecoder,
    AbortController,
    Response,
    Uint8Array,
    structuredClone,
    ...globals,
  });
  return module.exports;
}
const watchlist = compile("../lib/watchlist.ts");
const contracts = compile("../lib/resource-library.ts", { "./watchlist": watchlist });
const at = "2026-10-30T10:00:00Z";
const ref = (kind, id = kind) => ({
  kind,
  sourceService: kind === "holdings" ? "portfolio" : "user",
  resourceId: id,
  incarnation: "incarnation_A",
});
const item = (kind, patch = {}) => ({
  ref: ref(kind),
  revision: 1,
  sourceEpoch: 1,
  state: kind === "holdings" ? "active" : "ready",
  snapshotId: kind === "holdings" ? "snapshot_A" : null,
  updatedAt: kind === "holdings" ? null : at,
  encryptedEvidence: kind === "holdings" ? "not_checked" : "not_prepared",
  ...patch,
});
const catalogue = () => ({
  contractVersion: contracts.RESOURCE_CONTRACT,
  profile: "folioview.owner-resource-discovery.v1",
  readAt: at,
  groups: ["holdings", "watchlist", "channel_follows"].map((kind) => ({
    kind,
    sourceService: kind === "holdings" ? "portfolio" : "user",
    status: "available",
    items: [item(kind)],
  })),
});
const channels = (name = "Synthetic Creator", revision = 1) => ({
  revision,
  items: [
    {
      name,
      handleOrUrl: "https://www.youtube.com/@synthetic",
      note: "Manual note",
      followId: "follow_A",
      verification: "user_provided",
      addedAt: at,
    },
  ],
  limit: 50,
});
const stocks = (symbol = "SYNTH") => ({
  items: [{ symbol, name: "Synthetic Inc", instrumentType: "stock", currency: "USD", addedAt: at }],
  limit: 50,
});
const response = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const settle = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((yes) => (resolve = yes));
  return { promise, resolve };
};
module.exports = {
  compile,
  contracts,
  catalogue,
  channels,
  stocks,
  item,
  ref,
  at,
  response,
  settle,
  deferred,
};
