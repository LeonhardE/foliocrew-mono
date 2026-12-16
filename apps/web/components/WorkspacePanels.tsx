"use client";

import {
  Component,
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import { useTranslations } from "next-intl";
import { InlineError, LoadingIndicator } from "./WorkspaceFeedback";

// Literal local imports keep private editors and chart code out of the initial shell.
const modules = {
  users: () =>
    import("./UserManagementPanel").then((m) => ({ default: m.default as ComponentType<any> })),
  settings: () =>
    import("./SettingsPanel").then((m) => ({ default: m.default as ComponentType<any> })),
  resources: () =>
    import("./ResourcesPanel").then((m) => ({ default: m.default as ComponentType<any> })),
  holdingsHistory: () =>
    import("./HoldingsHistoryPanel").then((m) => ({ default: m.default as ComponentType<any> })),
  tasks: () => import("./TasksPanel").then((m) => ({ default: m.default as ComponentType<any> })),
  agents: () =>
    import("./PersistentAgentsPanel").then((m) => ({
      default: m.PersistentAgentsPanel as ComponentType<any>,
    })),
  chart: () =>
    import("./CandlestickChart").then((m) => ({
      default: m.CandlestickChart as ComponentType<any>,
    })),
};

/** A stalled chunk becomes an in-place retry, without reloading the unlocked workspace. */
export async function loadWorkspaceModule<T>(
  load: () => Promise<T>,
  milliseconds = 15000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      load(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error("module_unavailable")), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Cache public code only. Task hooks still mount exclusively after navigation.
let taskComponent: ComponentType<any> | null = null;
let taskLoad: Promise<ComponentType<any>> | null = null;
function loadTaskComponent() {
  if (taskComponent) return Promise.resolve(taskComponent);
  if (taskLoad) return taskLoad;
  const attempt = loadWorkspaceModule(modules.tasks).then((module) => {
    const Content = module.default;
    if (!Content) throw Error("module_unavailable");
    taskComponent = Content;
    return Content;
  });
  taskLoad = attempt;
  const release = () => {
    if (taskLoad === attempt) taskLoad = null;
  };
  void attempt.then(release, release);
  return attempt;
}

function TaskLoader(props: Record<string, any>) {
  const t = useTranslations("workspaceFeedback");
  const [ready, setReady] = useState(() => ({ Content: taskComponent, failed: false }));
  useEffect(() => {
    if (ready.Content) return;
    let stopped = false;
    void loadTaskComponent().then(
      (Content) => {
        if (!stopped) setReady({ Content, failed: false });
      },
      () => {
        if (!stopped) setReady({ Content: null, failed: true });
      },
    );
    return () => {
      stopped = true;
    };
  }, []);
  // Throw during child render so the existing boundary owns the in-place retry.
  if (ready.failed) throw Error("module_unavailable");
  const Content = ready.Content;
  return Content ? (
    <Content {...props} />
  ) : (
    <div style={{ minBlockSize: 180 }}>
      <LoadingIndicator busy label={t("loading")} />
    </div>
  );
}

export class WorkspaceModuleBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

// Reuse each lazy module wrapper across remounts so re-entering views never re-suspend.
const lazyPanels = new Map<string, ComponentType<any>>();
function panelComponent(name: Exclude<keyof typeof modules, "tasks">, attempt: number) {
  const key = `${name}:${attempt}`;
  let cached = lazyPanels.get(key);
  if (!cached) {
    cached = lazy(() => loadWorkspaceModule(modules[name]));
    lazyPanels.set(key, cached);
  }
  return cached;
}

function Panel({
  name,
  panelProps,
}: {
  name: keyof typeof modules;
  panelProps: Record<string, any>;
}) {
  const t = useTranslations("workspaceFeedback");
  const [attempt, setAttempt] = useState(0);
  const Content = useMemo(
    () => (name === "tasks" ? TaskLoader : panelComponent(name, attempt)),
    [name, attempt],
  );
  return (
    <WorkspaceModuleBoundary
      key={`${name}:${attempt}`}
      fallback={
        <div>
          <InlineError
            message={t("moduleUnavailable")}
            retryLabel={t("retry")}
            onRetry={() => setAttempt((n) => n + 1)}
          />
          <p>{t("moduleReloadHelp")}</p>
          <button
            type="button"
            className="account-button secondary"
            onClick={() => window.location.reload()}
          >
            {t("reloadPage")}
          </button>
        </div>
      }
    >
      <Suspense
        fallback={
          name === "chart" ? (
            <div className="state-message" role="status">
              <LoadingIndicator busy label={t("loading")} />
            </div>
          ) : (
            <div style={{ minBlockSize: 180 }}>
              <LoadingIndicator busy label={t("loading")} />
            </div>
          )
        }
      >
        <Content {...panelProps} />
      </Suspense>
    </WorkspaceModuleBoundary>
  );
}
export function UserManagementPanel(
  props: ComponentProps<typeof import("./UserManagementPanel").default>,
) {
  return <Panel name="users" panelProps={props ?? {}} />;
}
export function SettingsPanel(props: ComponentProps<typeof import("./SettingsPanel").default>) {
  return <Panel name="settings" panelProps={props ?? {}} />;
}
export function ResourcesPanel(props: ComponentProps<typeof import("./ResourcesPanel").default>) {
  return <Panel name="resources" panelProps={props ?? {}} />;
}
export function HoldingsHistoryPanel(
  props: ComponentProps<typeof import("./HoldingsHistoryPanel").default>,
) {
  return <Panel name="holdingsHistory" panelProps={props ?? {}} />;
}
export function TasksPanel(props: ComponentProps<typeof import("./TasksPanel").default>) {
  return <Panel name="tasks" panelProps={props ?? {}} />;
}
export function PersistentAgentsPanel(
  props: ComponentProps<typeof import("./PersistentAgentsPanel").PersistentAgentsPanel>,
) {
  return <Panel name="agents" panelProps={props ?? {}} />;
}
export function CandlestickChart(
  props: ComponentProps<typeof import("./CandlestickChart").CandlestickChart>,
) {
  return <Panel name="chart" panelProps={props ?? {}} />;
}
