// lib/modules/ops/constants.ts
// 本切片写死的运维常量；后续可迁入 settings。

/** interval_sec 下限（秒） */
export const MIN_INTERVAL_SEC = 15;
/** 连续失败开 down 告警的阈值 */
export const FAILS_TO_OPEN = 3;
/** 连续失败升 critical 的阈值 */
export const FAILS_TO_CRITICAL = 10;
/** 每服务器保留检查条数 */
export const KEEP_CHECKS = 500;
/** resolved 告警回收天数 */
export const ALERT_TTL_DAYS = 30;
/** 缺省超时（毫秒） */
export const DEFAULT_TIMEOUT_MS = 5000;
/** 本地模式团队（auth-off 恒为此值） */
export const DEFAULT_TEAM = "local";
/** 保留清理周期（毫秒） */
export const RETENTION_EVERY_MS = 10 * 60 * 1000;
