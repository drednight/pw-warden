/** Общие типы данных между фронтендом и Rust-командами. */

export interface Recording {
  name: string;
  path: string;
  size: number;
  decoded: boolean;
  tables: string[];
  has_chat: boolean;
}

export interface TableData {
  header: string[];
  rows: string[][];
}

export interface Character {
  id: number;
  nick: string;
  cls: string;
  guild: string;
  guild_id: number;
  level: string;
  post: string;
  merit: string;
  /** Другие ники этого же ID, встреченные в записях. */
  prev_nicks: string[];
  /** Гильдии, в которых персонаж встречался: «Название (ID)». */
  clan_history: string[];
}

export interface Guild {
  id: number;
  name: string;
  members: number;
  unity: number;
  rank: number;
  master: number;
}

export interface PageResult {
  html: string;
  mount?: (root: HTMLElement) => void;
}
