// 模型中心 › 搜索资源的对外出口：注册表、统一搜索引擎与各 Agent 接管策略。
export {
  SEARCH_PRESETS, ALL_SEARCH_KINDS, HUB_SEARCH_KINDS, LANG_PREFS, CRED_MODES, AUTH_STYLES,
  CACHE_MINUTES, FETCH_MODES, AGENT_KEYS, AGENT_SCOPES, AGENT_MODES, DEFAULT_AGENTS, DEFAULT_BUDGET,
  presetOf, detectHubSearchKind, isMimoTokenPlan,
} from './presets.mjs';
export {
  searchOverview, getSearchConfig, resolveSourceExecution,
  createSearchSource, updateSearchSource, deleteSearchSource, reorderSearchSources,
  updateSearchAgent, updateSearchBudget,
  sourceRuntimeStat, noteSourceResult, clearSourceCooldown,
  searchRev, onSearchChange,
  callerCanUseSearch, claudeSearchPolicy, codexSearchPolicy, agySearchPolicy, dimensioSearchPolicy,
  _resetSearchStoreForTests,
} from './store.mjs';
export {
  detectQueryLang, planSearchChain, unifiedSearch, probeSearchSource, probeAllSearchSources,
  simulateSearch, formatSearchText, clearSearchCache,
  extractClaudeWebSearchQuery, buildAnthropicSearchMessage, buildAnthropicSearchSse,
} from './engine.mjs';
export { executeBackend, _setSearchFetchForTests } from './backends.mjs';
