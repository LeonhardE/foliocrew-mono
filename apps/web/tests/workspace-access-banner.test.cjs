const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { transformSync } = require("next/dist/build/swc");
const { renderToStaticMarkup } = require("react-dom/server");
const jsx = require("react/jsx-runtime");
const english = require("../messages/en.json");
const { compile } = require("./resource-library-helpers.cjs");

const { INVITATION_REQUIRED_MESSAGE } = compile("../lib/workspace-invitations.ts");

function lookup(messages, key) {
  return key
    .split(".")
    .reduce((acc, part) => (acc && typeof acc === "object" ? acc[part] : undefined), messages);
}

function mountBanner(authOverrides = {}, initialDismissed = false) {
  const storage = new Map(initialDismissed ? [["foliocrew.accessBannerDismissed", "1"]] : []);
  let dismissedState = false;
  const cells = [];
  const effects = [];
  let index = 0;
  let dirty = false;
  let signInCalls = 0;

  const { code } = transformSync(
    readFileSync(path.join(__dirname, "../components/WorkspaceAccessBanner.tsx"), "utf8"),
    {
      filename: "WorkspaceAccessBanner.tsx",
      jsc: {
        parser: { syntax: "typescript", tsx: true },
        target: "es2022",
        transform: { react: { runtime: "automatic" } },
      },
      module: { type: "commonjs" },
    },
  );
  const imports = {
    react: {
      useState: (initial) => {
        const slot = index++;
        cells[slot] ??= { value: initial };
        return [
          cells[slot].value,
          (next) => {
            const resolved = typeof next === "function" ? next(cells[slot].value) : next;
            dirty ||= !Object.is(resolved, cells[slot].value);
            cells[slot].value = resolved;
            dismissedState = resolved;
          },
        ];
      },
      useEffect: (effect, deps) => {
        const slot = index++;
        if (!cells[slot] || JSON.stringify(deps) !== JSON.stringify(cells[slot].deps)) {
          effects.push({ slot, effect, deps });
        }
      },
    },
    "react/jsx-runtime": jsx,
    "next-intl": {
      useTranslations: (ns) => (key) => lookup(english, `${ns}.${key}`) ?? `${ns}.${key}`,
    },
    "@/components/AuthProvider": {
      useAuth: () => ({
        ownerConfigStatus: "ready",
        ownerCapabilities: { portfolio: false, agentHub: false, invitationRequired: true },
        status: "anonymous",
        error: null,
        signIn: async () => {
          signInCalls += 1;
        },
        ...authOverrides,
      }),
    },
    "@/lib/workspace-invitations": { INVITATION_REQUIRED_MESSAGE },
    "./WorkspaceAccessBanner.module.css": {
      __esModule: true,
      default: new Proxy({}, { get: (_target, key) => String(key) }),
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    window: {
      sessionStorage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
      },
    },
    require: (name) => {
      if (!(name in imports)) throw new Error(`Unexpected import: ${name}`);
      return imports[name];
    },
  });

  function render(props = {}) {
    let tree;
    do {
      dirty = false;
      index = 0;
      tree = module.exports.WorkspaceAccessBanner({
        blockedView: false,
        onRequestInvite: () => {},
        ...props,
      });
      for (const { slot, effect, deps } of effects.splice(0)) {
        cells[slot] = { deps };
        effect();
      }
    } while (dirty);
    return tree;
  }

  return {
    accessBannerMode: module.exports.accessBannerMode,
    render,
    storage,
    signInCalls: () => signInCalls,
    dismissed: () => dismissedState,
  };
}

function findAll(node, predicate) {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap((child) => findAll(child, predicate));
  return [...(predicate(node) ? [node] : []), ...findAll(node.props?.children, predicate)];
}

test("WorkspaceAccessBanner hides when config is unready, unrestricted, or authenticated", () => {
  assert.equal(mountBanner({ ownerConfigStatus: "loading" }).render(), null);
  assert.equal(
    mountBanner({ ownerCapabilities: { portfolio: false, agentHub: false } }).render(),
    null,
  );
  assert.equal(mountBanner({ status: "authenticated" }).render(), null);
});

test("default guest banner opens invite request dialog and persists session dismissal", () => {
  let opened = 0;
  const banner = mountBanner();
  const tree = banner.render({ onRequestInvite: () => opened++ });
  assert.ok(tree);
  assert.equal(tree.props["data-tone"], "neutral");
  assert.equal(tree.props.role, "status");
  const buttons = findAll(tree, (node) => node.type === "button");
  assert.equal(buttons.length, 3);
  buttons[0].props.onClick();
  buttons[1].props.onClick();
  assert.equal(opened, 1);
  assert.equal(banner.signInCalls(), 1);
  buttons[2].props.onClick();
  assert.equal(banner.storage.get("foliocrew.accessBannerDismissed"), "1");
  assert.equal(banner.render({ onRequestInvite: () => opened++ }), null);
});

test("denied sign-in and blocked private routes elevate to warning state and override dismiss", () => {
  const denied = mountBanner({ status: "error", error: INVITATION_REQUIRED_MESSAGE }, true);
  const deniedTree = denied.render({ blockedView: false });
  assert.ok(deniedTree);
  assert.equal(deniedTree.props["data-tone"], "warning");
  assert.equal(deniedTree.props.role, "alert");
  const deniedHtml = renderToStaticMarkup(deniedTree);
  assert.match(deniedHtml, /Invitation required/);
  assert.match(deniedHtml, /Try another Google account/);
  assert.doesNotMatch(deniedHtml, /Dismiss notice/);

  const blocked = mountBanner({}, true);
  const blockedTree = blocked.render({ blockedView: true });
  assert.ok(blockedTree);
  assert.equal(blockedTree.props["data-tone"], "warning");
  assert.equal(blockedTree.props.role, "status");
  assert.match(renderToStaticMarkup(blockedTree), /Invite-only workspace/);
});
