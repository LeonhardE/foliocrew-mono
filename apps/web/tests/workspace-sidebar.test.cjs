const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { transformSync } = require("next/dist/build/swc");
const { renderToStaticMarkup } = require("react-dom/server");
const jsxRuntime = require("react/jsx-runtime");
const { createTranslator } = require("next-intl");
const english = require("../messages/en.json");

function nodes(tree, predicate) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap((child) => nodes(child, predicate));
  return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
}

function mountSidebar({
  mobile = false,
  privateNavigationDisabled = false,
  canManageUsers = false,
  activeView = "markets",
} = {}) {
  const cells = [];
  const effects = [];
  const navigations = [];
  const mediaListeners = new Set();
  const media = {
    matches: mobile,
    addEventListener: (_event, listener) => mediaListeners.add(listener),
    removeEventListener: (_event, listener) => mediaListeners.delete(listener),
  };
  const attributes = new Set();
  const content = {
    hasAttribute: (name) => attributes.has(name),
    setAttribute: (name) => attributes.add(name),
    removeAttribute: (name) => attributes.delete(name),
  };
  const document = {
    body: { style: { overflow: "auto" } },
    getElementById: (id) => (id === "workspace-content" ? content : null),
    activeElement: null,
  };
  let index = 0;
  let dirty = false;
  const changed = (before, after) =>
    !before || after.some((value, position) => value !== before[position]);
  const imports = {
    react: {
      useState: (initial) => {
        const slot = index++;
        cells[slot] ??= { state: typeof initial === "function" ? initial() : initial };
        return [
          cells[slot].state,
          (next) => {
            const value = typeof next === "function" ? next(cells[slot].state) : next;
            dirty ||= !Object.is(value, cells[slot].state);
            cells[slot].state = value;
          },
        ];
      },
      useRef: (current) => {
        const slot = index++;
        cells[slot] ??= { current };
        return cells[slot];
      },
      useEffect: (effect, dependencies) => {
        const slot = index++;
        if (!cells[slot] || changed(cells[slot].dependencies, dependencies)) {
          effects.push({ slot, effect, dependencies });
        }
      },
    },
    "react/jsx-runtime": jsxRuntime,
    "next/link": { __esModule: true, default: "a" },
    "@/lib/workspace-routes": {
      workspaceHref: (view) => (view === "markets" ? "/market" : "/" + view),
    },
    "next-intl": {
      useTranslations: () => createTranslator({ locale: "en", messages: english }),
    },
    "@/components/AccountControls": {
      AccountControls: ({ collapsed }) =>
        jsxRuntime.jsx("div", { "data-account-collapsed": collapsed }),
    },
    "./WorkspaceSidebar.module.css": {
      __esModule: true,
      default: new Proxy({}, { get: (_target, name) => name }),
    },
  };
  const { code } = transformSync(
    readFileSync(path.join(__dirname, "../components/WorkspaceSidebar.tsx"), "utf8"),
    {
      filename: "WorkspaceSidebar.tsx",
      jsc: {
        parser: { syntax: "typescript", tsx: true },
        target: "es2022",
        transform: { react: { runtime: "automatic" } },
      },
      module: { type: "commonjs" },
    },
  );
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    document,
    window: { matchMedia: () => media },
    require: (name) => {
      if (!(name in imports)) throw new Error(`Unexpected import: ${name}`);
      return imports[name];
    },
  });
  return {
    document,
    attributes,
    navigations,
    render: () => {
      let tree;
      do {
        dirty = false;
        index = 0;
        tree = module.exports.WorkspaceSidebar({
          activeView,
          privateNavigationDisabled,
          canManageUsers,
          onNavigate: (view) => {
            navigations.push(view);
            activeView = view;
          },
        });
        for (const { slot, effect, dependencies } of effects.splice(0)) {
          cells[slot]?.cleanup?.();
          cells[slot] = { dependencies, cleanup: effect() };
        }
      } while (dirty);
      return tree;
    },
    unmount: () => cells.forEach((cell) => cell?.cleanup?.()),
    resize: (compact) => {
      media.matches = compact;
      mediaListeners.forEach((listener) => listener());
    },
  };
}

const button = (tree, label) => {
  const matches = nodes(
    tree,
    (node) => (node.type === "button" || node.type === "a") && node.props["aria-label"] === label,
  );
  assert.equal(matches.length, 1, `Expected one ${label} button`);
  return matches[0];
};

test("uninvited visitors can select Market and private destinations have no href", () => {
  const sidebar = mountSidebar({ privateNavigationDisabled: true });
  const tree = sidebar.render();
  assert.equal(button(tree, "Markets").props.href, "/market");
  const disabled = nodes(tree, (node) => node.props?.["aria-disabled"] === "true");
  assert.equal(disabled.length, 4);
  for (const node of disabled) {
    assert.equal(node.props.role, "link");
    assert.equal(node.props.href, undefined);
    assert.equal(node.props.onClick, undefined);
  }
  sidebar.unmount();
});

test("the sidebar starts collapsed and keeps named navigation actions when expanded and collapsed again", () => {
  const sidebar = mountSidebar();
  let tree = sidebar.render();
  assert.equal(tree.props["data-collapsed"], true);
  assert.equal(button(tree, "Expand sidebar").props["aria-expanded"], false);
  assert.equal(button(tree, "Markets").props["aria-current"], "page");
  assert.equal(button(tree, "Settings").props.title, "Settings");
  assert.match(renderToStaticMarkup(tree), /aria-hidden="true"/);
  assert.match(renderToStaticMarkup(tree), /data-account-collapsed="true"/);
  button(tree, "Expand sidebar").props.onClick({ button: 0, preventDefault() {} });
  tree = sidebar.render();
  assert.equal(tree.props["data-collapsed"], false);
  assert.equal(button(tree, "Collapse sidebar").props["aria-expanded"], true);
  assert.match(renderToStaticMarkup(tree), /data-account-collapsed="false"/);
  button(tree, "Settings").props.onClick({ button: 0, preventDefault() {} });
  tree = sidebar.render();
  assert.deepEqual(sidebar.navigations, ["settings"]);
  assert.equal(button(tree, "Settings").props["aria-current"], "page");
  assert.equal(button(tree, "Markets").props["aria-current"], undefined);
  assert.equal(tree.props["data-collapsed"], false);
  button(tree, "Collapse sidebar").props.onClick({ button: 0, preventDefault() {} });
  tree = sidebar.render();
  assert.equal(tree.props["data-collapsed"], true);
  assert.equal(button(tree, "Expand sidebar").props["aria-expanded"], false);
  assert.equal(button(tree, "Settings").props["aria-current"], "page");
  assert.equal(button(tree, "Settings").props.title, "Settings");
  button(tree, "Markets").props.onClick({ button: 0, preventDefault() {} });
  tree = sidebar.render();
  assert.deepEqual(sidebar.navigations, ["settings", "markets"]);
  assert.equal(button(tree, "Markets").props["aria-current"], "page");
  assert.equal(tree.props["data-collapsed"], true);
  sidebar.unmount();
});

test("mobile expansion isolates content and closing with Escape restores focus and scrolling", () => {
  const sidebar = mountSidebar({ mobile: true });
  let tree = sidebar.render();
  assert.equal(tree.props["data-collapsed"], true);
  button(tree, "Expand sidebar").props.onClick({ button: 0, preventDefault() {} });
  tree = sidebar.render();
  assert.equal(tree.props["data-mobile-open"], true);
  assert.equal(sidebar.attributes.has("inert"), true);
  assert.equal(sidebar.document.body.style.overflow, "hidden");
  const dialog = nodes(tree, (node) => node.props?.role === "dialog")[0];
  assert.equal(dialog.props["aria-modal"], true);
  const first = { offsetParent: {}, focus: () => (sidebar.document.activeElement = first) };
  const last = { offsetParent: {}, focus: () => (sidebar.document.activeElement = last) };
  dialog.props.ref.current = {
    querySelectorAll: () => [first, { offsetParent: null }, last],
  };
  let trapped = 0;
  sidebar.document.activeElement = last;
  dialog.props.onKeyDown({
    key: "Tab",
    shiftKey: false,
    preventDefault: () => trapped++,
  });
  assert.equal(sidebar.document.activeElement, first);
  dialog.props.onKeyDown({ key: "Tab", shiftKey: true, preventDefault: () => trapped++ });
  assert.equal(sidebar.document.activeElement, last);
  assert.equal(trapped, 2);
  let focused = false;
  button(tree, "Collapse sidebar").props.ref.current = { focus: () => (focused = true) };
  let prevented = false;
  dialog.props.onKeyDown({ key: "Escape", preventDefault: () => (prevented = true) });
  tree = sidebar.render();
  assert.equal(prevented, true);
  assert.equal(focused, true);
  assert.equal(tree.props["data-collapsed"], true);
  assert.equal(sidebar.attributes.has("inert"), false);
  assert.equal(sidebar.document.body.style.overflow, "auto");
  sidebar.unmount();
});

test("resizing out of mobile mode closes an open overlay and restores the page", () => {
  const sidebar = mountSidebar({ mobile: true });
  let tree = sidebar.render();
  button(tree, "Expand sidebar").props.onClick({ button: 0, preventDefault() {} });
  sidebar.render();
  assert.equal(sidebar.attributes.has("inert"), true);
  sidebar.resize(false);
  tree = sidebar.render();
  assert.equal(tree.props["data-mobile-open"], false);
  assert.equal(sidebar.attributes.has("inert"), false);
  assert.equal(sidebar.document.body.style.overflow, "auto");
  assert.equal(nodes(tree, (node) => node.props?.role === "dialog").length, 0);
  sidebar.unmount();
});

test("navigating from an expanded mobile sidebar closes the overlay and releases content", () => {
  const sidebar = mountSidebar({ mobile: true });
  let tree = sidebar.render();
  button(tree, "Expand sidebar").props.onClick({ button: 0, preventDefault() {} });
  tree = sidebar.render();
  button(tree, "Settings").props.onClick({ button: 0, preventDefault() {} });
  tree = sidebar.render();
  assert.deepEqual(sidebar.navigations, ["settings"]);
  assert.equal(tree.props["data-mobile-open"], false);
  assert.equal(button(tree, "Settings").props["aria-current"], "page");
  assert.equal(sidebar.attributes.has("inert"), false);
  assert.equal(sidebar.document.body.style.overflow, "auto");
  sidebar.unmount();
});

test("resources are reachable from bottom navigation while Markets remains the default", () => {
  const sidebar = mountSidebar();
  let tree = sidebar.render();
  assert.equal(button(tree, "Markets").props["aria-current"], "page");
  button(tree, "Resources").props.onClick({ button: 0, preventDefault() {} });
  tree = sidebar.render();
  assert.equal(button(tree, "Resources").props["aria-current"], "page");
  assert.equal(button(tree, "Markets").props["aria-current"], undefined);
  button(tree, "Tasks").props.onClick({ button: 0, preventDefault() {} });
  tree = sidebar.render();
  assert.equal(button(tree, "Tasks").props["aria-current"], "page");
  assert.equal(button(tree, "Resources").props["aria-current"], undefined);
  button(tree, "Markets").props.onClick({ button: 0, preventDefault() {} });
  tree = sidebar.render();
  assert.equal(button(tree, "Markets").props["aria-current"], "page");
  sidebar.unmount();
});

test("workspace navigation exposes canonical links and retains native modified-click behavior", () => {
  const sidebar = mountSidebar();
  const tree = sidebar.render();
  assert.equal(nodes(tree, (n) => n.type === "a" && n.props.href === "/inbox").length, 0);
  for (const [label, href] of [
    ["Markets", "/market"],
    ["Resources", "/resources"],
    ["Tasks", "/tasks"],
    ["Agent management", "/agents"],
    ["Settings", "/settings"],
  ]) {
    const control = button(tree, label);
    assert.equal(control.type, "a");
    assert.equal(control.props.href, href);
    let prevented = false;
    control.props.onClick({
      button: 0,
      metaKey: true,
      preventDefault() {
        prevented = true;
      },
    });
    control.props.onClick({
      button: 1,
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, false);
  }
  assert.deepEqual(sidebar.navigations, []);
  sidebar.unmount();
});

test("home and section links share local navigation while modified clicks keep their native destinations", () => {
  const sidebar = mountSidebar();
  const tree = sidebar.render();
  for (const [name, href, view] of [
    ["Foliocrew home", "/market", "markets"],
    ["Resources", "/resources", "resources"],
  ]) {
    const link = button(tree, name);
    assert.equal(link.type, "a");
    assert.equal(link.props.href, href);
    let prevented = false;
    link.props.onClick({
      button: 0,
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(sidebar.navigations.at(-1), view);
    const before = sidebar.navigations.length;
    for (const patch of [
      { button: 1 },
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
    ]) {
      link.props.onClick({
        button: 0,
        ...patch,
        preventDefault() {
          throw Error("Modified click must stay native");
        },
      });
      assert.equal(sidebar.navigations.length, before);
    }
  }
  sidebar.unmount();
});

test("resourcesHistory highlights Resources without adding a new top-level sidebar item", () => {
  const sidebar = mountSidebar({ activeView: "resourcesHistory" });
  const tree = sidebar.render();
  const topLinks = nodes(tree, (node) => node.type === "a" && Boolean(node.props?.href)).filter(
    (node) => node.props["aria-label"] !== "Foliocrew home",
  );
  assert.equal(topLinks.length, 5);
  assert.equal(button(tree, "Resources").props["aria-current"], "page");
  assert.equal(button(tree, "Markets").props["aria-current"], undefined);
  sidebar.unmount();
});

test("Users tab renders immediately above Markets only when canManageUsers is true and private navigation is enabled", () => {
  const adminSidebar = mountSidebar({ canManageUsers: true });
  const adminTree = adminSidebar.render();
  const adminLinks = nodes(
    adminTree,
    (node) => node.type === "a" && Boolean(node.props?.href),
  ).filter((node) => node.props["aria-label"] !== "Foliocrew home");
  assert.deepEqual(
    adminLinks.map((node) => [node.props["aria-label"], node.props.href]),
    [
      ["Users", "/users"],
      ["Markets", "/market"],
      ["Resources", "/resources"],
      ["Tasks", "/tasks"],
      ["Agent management", "/agents"],
      ["Settings", "/settings"],
    ],
  );
  adminSidebar.unmount();

  const restrictedSidebar = mountSidebar({ canManageUsers: true, privateNavigationDisabled: true });
  const restrictedTree = restrictedSidebar.render();
  assert.equal(nodes(restrictedTree, (node) => node.props?.["aria-label"] === "Users").length, 0);
  restrictedSidebar.unmount();
});
