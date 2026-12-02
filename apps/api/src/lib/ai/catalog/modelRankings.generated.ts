/**
 * modelRankings.generated.ts
 * 外部免费榜单快照（由 scripts/sync-model-rankings.mjs 生成，勿手工编辑）。
 *
 * 默认空快照：没有导入数据时 UI 不展示排名，不伪造分数。
 * 内置快照用于兜底；运行时可由管理员在设置页导入或按 URL 拉取。
 */

export interface ModelRankingEntry {
  /** 归一化后的模型 key（小写，去 provider 前缀/日期后缀） */
  modelKey: string;
  /** 展示名，用于二次匹配 */
  displayName?: string;
  /** 榜单原始分（如 LMArena Elo） */
  score: number;
  /** 榜单名次；缺失时按 score 排序推导 */
  rank?: number;
  /** 投票/样本数（可选） */
  votes?: number;
}

export interface ModelRankingSnapshot {
  source: string;
  asOf: string | null;
  entries: ModelRankingEntry[];
}

export const MODEL_RANKINGS_SNAPSHOT: ModelRankingSnapshot = {
  source: 'lmarena',
  asOf: null,
  entries: [],
};
