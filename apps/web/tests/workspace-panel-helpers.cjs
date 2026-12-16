function panelStandins(imports) {
  return {
    UserManagementPanel: imports["@/components/UserManagementPanel"]?.default ?? (() => null),
    SettingsPanel: imports["@/components/SettingsPanel"]?.default,
    ResourcesPanel: imports["@/components/ResourcesPanel"]?.default,
    HoldingsHistoryPanel: imports["@/components/HoldingsHistoryPanel"]?.default ?? (() => null),
    TasksPanel: imports["@/components/TasksPanel"]?.default,
    PersistentAgentsPanel: imports["./PersistentAgentsPanel"]?.PersistentAgentsPanel,
    CandlestickChart: imports["@/components/CandlestickChart"]?.CandlestickChart,
  };
}
module.exports = { panelStandins };
