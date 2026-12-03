export const TELEMETRY_DEFAULTS = Object.freeze({
  overviewRange: 'weeklyQuota',
  contextRing: true,
  speedStats: true,
  composerIndicatorTone: 'semantic',
  composerIndicatorCompact: false,
  composerQuota: true,
  composerQuotaWindow: 'auto',
  composerCachePill: true,
  cacheKeepAlive: false,
  cacheKeepAliveMinTokens: 150000,
  cacheKeepAliveMaxPings: 3,
  cacheKeepAliveMaxSessions: 5,
  cacheHotCompactMinTokens: 280000,
  cacheHotCompactMaxSessions: 5,
  imageCompact: true,
  imageCompactMaxEdge: 1568,
  imageCompactDedupRead: true,
  payloadWarnMb: 6,
  tokenUnit: 'compact',
  currency: 'USD',
  progress: true,
  overviewQuota: false,
  subagentTelemetry: true,
  timing: true,
  toolDetails: true
});

export const TELEMETRY_KEYS = Object.freeze(Object.keys(TELEMETRY_DEFAULTS));
