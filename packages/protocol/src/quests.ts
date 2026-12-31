import type { PlayerState } from './player.ts';

export type QuestStatus = 'locked' | 'available' | 'completed' | 'claimed';

export interface QuestTask {
  id: string;
  type: 'item' | 'checkmark' | 'advancement' | 'stat' | 'dimension' | 'kill' | 'other';
  title?: string;
  item?: string;
  count: number;
  progress: number;
  completed: boolean;
  consumeItems?: boolean;
}

export interface QuestReward {
  id: string;
  type: 'item' | 'xp' | 'xp_levels' | 'loot' | 'command' | 'other';
  title?: string;
  item?: string;
  count?: number;
  xp?: number;
  claimed: boolean;
}

export interface QuestChapterImage {
  id?: string;
  image: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  order?: number;
  alpha?: number;
}

export interface QuestEntry {
  id: string;
  chapterId: string;
  title: string;
  subtitle?: string;
  description: string[];
  icon: string;
  iconTexture?: string;
  x: number;
  y: number;
  size?: number;
  shape?: 'circle' | 'square' | 'rsquare' | 'diamond' | 'pentagon' | 'hexagon' | 'octagon' | 'gear' | 'heart' | 'none';
  invisible?: boolean;
  dependencies: string[];
  tasks: QuestTask[];
  rewards: QuestReward[];
  status: QuestStatus;
  canClaim: boolean;
}

export interface QuestChapter {
  id: string;
  title: string;
  group?: string;
  icon: string;
  iconTexture?: string;
  order: number;
  completedCount: number;
  totalCount: number;
  images?: QuestChapterImage[];
  quests: QuestEntry[];
}

export interface QuestBookData {
  available: boolean;
  title: string;
  teamName: string;
  loggedIn?: boolean;
  accountUuid?: string;
  chapters: QuestChapter[];
}

export interface QuestClaimParams {
  questId: string;
  rewardId?: string;
}

export interface QuestCheckmarkParams {
  questId: string;
  taskId: string;
}

export interface QuestSubmitItemsParams {
  questId: string;
  taskId?: string;
}

export interface QuestEmergencyItem {
  item: string;
  count: number;
}

export interface QuestCollectAllRewardsResult {
  ok: boolean;
  claimed: number;
  book?: QuestBookData;
  player?: PlayerState;
}

export interface QuestEmergencyItemsResult {
  ok: boolean;
  items: QuestEmergencyItem[];
  error?: string;
  cooldownRemaining?: number;
  book?: QuestBookData;
  player?: PlayerState;
}
