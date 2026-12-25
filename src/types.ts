/** Общие типы данных между фронтендом и Rust-командами. */

export interface DiskStats {
  own: number;
  incoming: number;
  trash: number;
  archive: number;
  reports: number;
  database: number;
  backups: number;
  total: number;
}

export interface Recording {
  name: string;
  path: string;
  /** Полный путь к pcap/pcapng (для сторонних папок имя может быть любым). */
  pcap?: string;
  size: number;
  decoded: boolean;
  tables: string[];
  /** CSV в корне записи: damage, deaths, positions, structures, машины… */
  files?: string[];
  has_chat: boolean;
  /** Время изменения папки (для сортировки записей разных форматов имён). */
  modified?: number;
  /** Точное начало записи (Unix-секунды); 0 — неизвестно. */
  started?: number;
  /** Запись исключена из базы, но остаётся на диске. */
  excluded?: boolean;
  /** Запись из папки присланных. */
  incoming?: boolean;
  /** В папке есть pcap/pcapng. */
  has_pcap?: boolean;
  /** В папке есть ключи.txt. */
  has_keys?: boolean;
  /** Ошибка последнего разбора, если была. */
  error?: string;
  /** Запись уже импортирована в базу. */
  in_db?: boolean;
  /** pcap ещё копируется/пишется. */
  busy?: boolean;
}

export interface TableData {
  header: string[];
  rows: string[][];
}

/** Снимок самоцветов грёз в одной своей записи. */
export interface GemSnapshot {
  character_id: number;
  character: string;
  session: string;
  started: number;
  has_inventory: boolean;
  weapon: number | null;
  relic: number | null;
  armor: number | null;
}

/** Камень в гнезде предмета. */
export interface Stone {
  id: number;
  name: string;
}

/** Предмет экипировки из карточки 30504. */
export interface EquipmentItem {
  slot: number;
  item: number;
  /** Прочность хранится в сотых долях: 28600 = 286.00. */
  durability: number;
  max_durability: number;
  /** Камни в гнёздах с названиями из каталога. */
  stones?: Stone[];
  /** Запись, из которой взята экипировка. */
  session: string;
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
  /** Классы, в которых персонаж встречался, с датами. */
  class_history: string[];
  /** Гильдии, в которых персонаж встречался: «Название (ID) · дата». */
  clan_history: string[];
  /** Экипировка из последней карточки 30504. */
  equipment?: EquipmentItem[];
  /** Характеристики из последней открытой карточки (cmd 273). */
  stats?: CharacterStats;
}

export interface CharacterStats {
  time: number;
  /** Запись, из которой карточка. */
  session: string;
  level: number;
  hp: number;
  mp: number;
  attack_level: number;
  defense_level: number;
  crit: number;
  atk_min: number;
  atk_max: number;
  matk_min: number;
  matk_max: number;
  phys_def: number;
  def_metal: number;
  def_wood: number;
  def_water: number;
  def_fire: number;
  def_earth: number;
  accuracy: number;
  dodge: number;
  combat_spirit: number;
  phys_pen: number;
  magic_pen: number;
}

export interface Guild {
  id: number;
  name: string;
  members: number;
  unity: number;
  rank: number;
  master: number;
}

/** Доблесть персонажа в записи. */
export interface MeritPoint {
  id: number;
  nick: string;
  ts: number;
  merit: number;
}

/** Рейтинг единства гильдии в записи. */
export interface UnityPoint {
  id: number;
  name: string;
  ts: number;
  unity: number;
}

/** Что новая запись добавила к базе. */
export interface NewInfo {
  characters: TableData;
  guilds: TableData;
  names: TableData;
  classes: TableData;
  clans: TableData;
  changes: TableData;
  note: string;
  /** Имя записи-источника. */
  source?: string;
  /** Начало записи (Unix-секунды); 0 — неизвестно. */
  started?: number;
}

/** Собеседник в фокусе ГВГ. */
export interface FocusPeer {
  id: number;
  nick: string;
  class: string;
  guild: string;
  hits: number;
  damage: number;
  share: number;
  top_skill: string;
  /** Сетевой ID топ-навыка (0 — не определён). */
  top_skill_id?: number;
  /** Секунд в осадной машине за период. */
  machine_seconds?: number;
  /** Убийства и смерти игрока за период. */
  kills?: number;
  deaths?: number;
}

/** Навык в фокусе ГВГ. */
export interface FocusSkill {
  id: number;
  name: string;
  hits: number;
  damage: number;
  share: number;
  /** Сколько ударов пришло скриптовой командой 603. */
  script_hits?: number;
}

/** Лечение или положительный навык в фокусе ГВГ. */
export interface FocusSupportSkill {
  id: number;
  name: string;
  /** лечение / очищение / рассеивание / контроль / бафф. */
  kind: string;
  /** true — применил выбранный игрок, false — применили к нему. */
  outgoing: boolean;
  hits: number;
  /** Сумма лечения (только для kind = «лечение»). */
  amount: number;
  targets: number;
}

/** Событие поддержки: когда, каким навыком, на кого и сколько. */
export interface FocusSupportEvent {
  /** Секунды от начала записи. */
  t: number;
  skill: number;
  name: string;
  kind: string;
  outgoing: boolean;
  peer: number;
  peer_name: string;
  amount: number;
}

/** Точка графика урона по времени. */
export interface FocusPoint {
  t: number;
  incoming: number;
  outgoing: number;
}

/** Один удар между двумя игроками. */
export interface FocusHit {
  t: number;
  time: string;
  /** Сетевой ID навыка (0 — автоатака). */
  skill_id?: number;
  skill: string;
  damage: number;
  outgoing: boolean;
}

/** Обмен ударами между двумя персонажами. */
export interface FocusDuel {
  a: number;
  b: number;
  a_nick: string;
  b_nick: string;
  a_damage: number;
  b_damage: number;
  a_hits: number;
  b_hits: number;
  hits: FocusHit[];
  note: string;
}

/** Разбор ГВГ вокруг одного персонажа. */
export interface PlayerSummary {
  id: number;
  nick: string;
  class: string;
  guild: string;
  damage_out: number;
  damage_in: number;
  script_damage?: number;
  heal_out: number;
  heal_in: number;
  kills: number;
  deaths: number;
  machine_seconds: number;
  machine_windows: number;
}

export interface PlayersReport {
  periods: string[];
  players: PlayerSummary[];
  note: string;
}

export interface GvgFocus {
  id: number;
  nick: string;
  class: string;
  guild: string;
  /** Выбранный период: пусто, 20:00 или 22:00. */
  period?: string;
  total_in: number;
  total_out: number;
  script_in?: number;
  script_out?: number;
  script_hits_in?: number;
  script_hits_out?: number;
  heal_out?: number;
  heal_in?: number;
  heal_hits_out?: number;
  heal_hits_in?: number;
  kills?: number;
  deaths?: number;
  hits_in: number;
  hits_out: number;
  machine_seconds?: number;
  machine_count?: number;
  incoming: FocusPeer[];
  outgoing: FocusPeer[];
  incoming_skills: FocusSkill[];
  outgoing_skills: FocusSkill[];
  /** Лечение и положительные навыки по навыкам (602 + 139). */
  support_skills?: FocusSupportSkill[];
  /** События поддержки: время, навык, цель и сумма. */
  support_events?: FocusSupportEvent[];
  timeline: FocusPoint[];
  players: FocusPeer[];
  periods: string[];
  note: string;
}

/** 30-секундная корзина журнала ГВГ. */
export interface GvgJournalBucket {
  /** Секунды от начала записи. */
  t: number;
  hits: number;
  amount: number;
}

/** Строка журнала: тип события и навык. */
export interface GvgJournalRow {
  /** урон / лечение / очищение / рассеивание / контроль / бафф / самоэффект / смерть. */
  kind: string;
  skill: number;
  skill_name: string;
  /** Сколько разных игроков применили и сколько целей затронуто. */
  actors: number;
  targets: number;
  hits: number;
  amount: number;
  /** Секунды от начала записи. */
  first: number;
  last: number;
  /** Смещение пакета первого/последнего события и поток первого. */
  first_offset?: number;
  last_offset?: number;
  stream?: number;
  buckets: GvgJournalBucket[];
}

/** Пара «кто → кого» в подробностях одного навыка. */
export interface GvgJournalPair {
  actor: number;
  actor_name: string;
  target: number;
  target_name: string;
  hits: number;
  amount: number;
  first: number;
  last: number;
}

/** Подробности одного навыка журнала. */
export interface GvgJournalPairs {
  kind: string;
  skill: number;
  skill_name: string;
  pairs: GvgJournalPair[];
  note: string;
}

/** Единый журнал ГВГ: все события одной таблицей. */
export interface GvgJournal {
  rows: GvgJournalRow[];
  kinds: string[];
  periods: string[];
  note: string;
  /** Начало записи (Unix), от которого считаны first/last/buckets. */
  started_at?: number;
}

/** Кандидат при поиске персонажа для ассиста. */export interface GvgAssistCandidate {
  id: number;
  nick: string;
  class: string;
  clan: string;
  records: number;
}

/** Кто держал персонажа в ассисте. */
export interface GvgAssistEntry {
  id: number;
  nick: string;
  class: string;
  clan: string;
  records: number;
  first?: number;
  last?: number;
  first_time: string;
  last_time: string;
  share: number;
}

export interface GvgAssist {
  session: string;
  query: string;
  note: string;
  players: GvgAssistCandidate[];
  candidates: GvgAssistCandidate[];
  id: number;
  nick: string;
  class: string;
  clan: string;
  records: number;
  first_time: string;
  last_time: string;
  entries: GvgAssistEntry[];
  classes: string[];
  clans: string[];
}

export interface PageResult {
  html: string;
  mount?: (root: HTMLElement) => void;
}

export interface ArenaPlayer {
  side: number;
  name: string;
  class: string;
  clan: string;
  kills: number;
  deaths: number;
  assists: number;
  rating: number;
  wins: number;
  games: number;
  damage_out: number;
  damage_in: number;
  local: boolean;
}

export interface ArenaHit {
  /** Секунды от начала боя; null — времени пакета нет. */
  t: number | null;
  skill: number;
  name: string;
  damage: number;
  /** Удар из скриптовой команды 603. */
  script?: boolean;
}

export interface ArenaAssist {
  name: string;
  side: number;
  damage: number;
}

export interface ArenaDeath {
  t: number | null;
  killer_name: string;
  victim_name: string;
  killer_side: number;
  victim_side: number;
  /** Ассистенты за 5 секунд до смерти, по убыванию урона. */
  assists?: ArenaAssist[];
}

export interface ArenaDamage {
  attacker: number;
  target: number;
  damage: number;
  hits: number;
  skills: ArenaSkillDamage[];
  events: ArenaHit[];
}

export interface ArenaSkillDamage {
  skill: number;
  name: string;
  damage: number;
  hits: number;
  script_hits?: number;
}

export interface ArenaObserverDamage {
  id: number;
  name: string;
  idx: number | null;
  damage: number;
  hits: number;
  skills: ArenaSkillDamage[];
  events: ArenaHit[];
}

export interface ArenaSummonDamage {
  id: number;
  /** Владелец призыва, если его пакет появления есть в потоке. */
  owner: number | null;
  owner_name: string;
  /** Сторона владельца призыва; для существ без владельца — по цели удара. */
  side: number;
  damage: number;
  hits: number;
  skills: ArenaSkillDamage[];
  events: ArenaHit[];
}

export interface ArenaHealCast {
  t: number | null;
  caster: number | null;
  caster_name: string;
  target: number | null;
  target_name: string;
  skill: number;
  name: string;
}

export interface ArenaHealEvent {
  t: number | null;
  caster: number | null;
  caster_name: string;
  target: number | null;
  target_name: string;
  skill: number;
  name: string;
  amount: number;
}

export interface ArenaSummonCast {
  t: number | null;
  caster: number | null;
  caster_name: string;
  skill: number;
  name: string;
  kind: string;
}

export interface ArenaSupportCast {
  t: number | null;
  caster: number | null;
  caster_name: string;
  target: number | null;
  target_name: string;
  skill: number;
  name: string;
  kind: string;
}

/** Эффект навыка на цели (команда 139): очищение, рассеивание, бафф/дебафф. */
export interface ArenaEffectEvent {
  t: number | null;
  caster: number | null;
  caster_name: string;
  target: number | null;
  target_name: string;
  skill: number;
  name: string;
  kind: string;
  duration: number;
  flags: string;
}

/** Один активный статус из снимка команды 125. */
export interface ArenaStatusState {
  id: number;
  params: number[];
  expires_at?: number | null;
  value?: number | null;
}

/** Полный список активных статусов персонажа из команды 125. */
export interface ArenaStatusSnapshot {
  t: number | null;
  target: number | null;
  target_name: string;
  states: ArenaStatusState[];
}

export interface ArenaMatch {
  session: string;
  session_path: string;
  stream: number;
  status: string;
  teams: string[];
  winner: number;
  local_team: number;
  score: number[];
  deaths: number[];
  death_events: ArenaDeath[];
  team_rating: number[];
  team_rating_delta: number[];
  team_games: number[];
  team_damage: number[];
  participants: ArenaPlayer[];
  damage: ArenaDamage[];
  summon_damage: ArenaSummonDamage[];
  heal_casts: ArenaHealCast[];
  heal_events: ArenaHealEvent[];
  support_casts?: ArenaSupportCast[];
  effects?: ArenaEffectEvent[];
  status_events?: ArenaStatusSnapshot[];
  summon_casts: ArenaSummonCast[];
  script_damage?: number;
  script_hits?: number;
  hits: number;
  local_out: number | null;
  local_in: number | null;
  observer_out: ArenaObserverDamage[];
  observer_in: ArenaObserverDamage[];
  started_at: number | null;
  duration: number;
  /** Записи/потоки, из которых этот бой склеен как дубль. */
  merged_sessions: string[];
  note: string;
}

export interface ArenaReport {
  matches: ArenaMatch[];
  sessions: number;
  note: string;
}

export interface ZonePlayer {
  id: number;
  nick: string;
  class: string;
  guild: string;
  damage: number;
  hits: number;
  seen: boolean;
  chat: boolean;
  first: string;
  last: string;
}

export interface Zone {
  name: string;
  region: string;
  x: number;
  y: number;
  from: string;
  to: string;
  players: number;
  damage_players: number;
  seen_players: number;
  chat_authors: number;
  rows: ZonePlayer[];
}

export interface ZoneReport {
  session: string;
  zones: Zone[];
  note: string;
}

export interface GvgClan {
  name: string;
  damage: number;
  hits: number;
  players: number;
  share: number;
}

export interface GvgPlayer {
  rank: number;
  id: number;
  nick: string;
  class: string;
  clan: string;
  recs: number;
  pos: number;
  zero: number;
  damage: number;
  share: number;
  caps: number;
  skills: string;
  /** Первый положительный удар по дракону (Unix-время). */
  first_hit_ts?: number | null;
  /** Первый удар по дракону по МСК: ЧЧ:ММ:СС.ммм. */
  first_hit_text?: string;
  /** Через сколько секунд после появления дракона нанесён первый удар. */
  first_hit_spawn?: number | null;
}

export interface GvgLinkSource {
  id: number;
  nick: string;
  class: string;
  hits: number;
  transferred: number;
  received: number;
}

export interface GvgSkill {
  name: string;
  id: number;
  hits: number;
  damage: number;
  avg: number;
  share: number;
}

export interface GvgLocation {
  region: string;
  zone: string;
  label: string;
  x: number;
  y: number;
  time: string;
  offset: number;
}

export interface GvgGodUse {
  clan: string;
  players: number;
}

/** Кто не смог бить дракона: умер рядом до/во время боя или был в контроле. */
export interface GvgDragonCasualty {
  id: number;
  nick: string;
  class: string;
  clan: string;
  /** Точные секунды от первого удара по дракону: минус — до боя. */
  t?: number | null;
  time_text: string;
  killer: number;
  killer_nick: string;
  killer_class: string;
  killer_clan: string;
  damage: number;
  hits: number;
  controlled: boolean;
  control: string;
}

/** Один контроль: кто, по кому, каким навыком и когда (время дракона). */
export interface GvgDragonControl {
  source: number;
  source_nick: string;
  source_class: string;
  source_clan: string;
  target: number;
  target_nick: string;
  target_class: string;
  target_clan: string;
  skill: number;
  skill_name: string;
  control: string;
  from: number;
  to: number;
  duration: number;
}

/** Массовый навык (или «Смертельная связь») во время дракона. */
export interface GvgDragonMass {
  id: number;
  nick: string;
  class: string;
  clan: string;
  skill: number;
  skill_name: string;
  targets: number;
  on_dragon: boolean;
  burst: number;
  /** «данные», «список», «данные+список» или «связь». */
  source: string;
  at: number;
  deadly: boolean;
  /** Урон, полученный убийцей за время «Смертельной связи». */
  link_received?: number;
  /** Урон, перенесённый связью на дракона. */
  link_damage?: number;
  /** Число перенесённых ударов по дракону. */
  link_hits?: number;
  /** Источники входящего урона, который был перенесён на дракона. */
  link_sources?: GvgLinkSource[];
}

export interface GvgDragon {
  n: number;
  title: string;
  name: string;
  /** WID дракона: по нему ищутся позиции на карте. */
  mob: number;
  event: string;
  date: string;
  start: string;
  spawn?: string | null;
  win?: string | null;
  start_ts: number;
  end_ts: number;
  spawn_ts?: number | null;
  win_ts?: number | null;
  side?: string | null;
  duration: number;
  total: number;
  pos: number;
  zero: number;
  caps: number;
  players: number;
  clans: GvgClan[];
  gods: GvgGodUse[];
  top_players: GvgPlayer[];
  all_players?: GvgPlayer[];
  skills: GvgSkill[];
  killer: string;
  location?: GvgLocation | null;
  /** Подробно: кто не смог бить дракона (умер рядом или был в контроле). */
  casualties?: GvgDragonCasualty[];
  /** Подробно: контроль по парам «кто → кого». */
  controls?: GvgDragonControl[];
  /** Подробно: массовые навыки во время боя с драконом. */
  mass?: GvgDragonMass[];
}

export interface GvgCoverage {
  damage: number;
  seen: number;
  chat: number;
  players: number;
}

export interface GvgEvent {
  event: string;
  date: string;
  dragons: GvgDragon[];
  coverage?: GvgCoverage | null;
}

export interface GvgSummaryDragon {
  n: number;
  name: string;
  title: string;
  event: string;
  date: string;
  total: number;
}

export interface GvgSummaryPlayer {
  rank: number;
  id: number;
  nick: string;
  class: string;
  clan: string;
  /** Урон по каждому дракону в порядке `summary.dragons`. */
  by_dragon: number[];
  dragons: number;
  damage: number;
  share: number;
}

export interface GvgSummaryClan {
  name: string;
  damage: number;
  players: number;
  rows: GvgSummaryPlayer[];
}

export interface GvgSummary {
  dragons: GvgSummaryDragon[];
  clans: GvgSummaryClan[];
}

export interface GvgReport {
  session: string;
  events: GvgEvent[];
  summary: GvgSummary;
  note: string;
}

export interface GvgMapCell {
  x: number;
  z: number;
  n: number;
}

export interface GvgMapInterval {
  name: string;
  /** WID дракона. */
  mob?: number;
  start: number;
  end: number;
  spawn?: number | null;
  win?: number | null;
  side?: string | null;
}

export interface GvgMapTrack {
  id: number;
  nick: string;
  class: string;
  guild: string;
  kind: string;
  /** Номер соединения в объединённой записи; 0 — обычный трек. */
  stream: number;
  /** ID игрока-владельца для трека осадной машины; 0 — обычный трек. */
  owner?: number;
  /** [время Unix, X, Z] */
  points: [number, number, number][];
  /** HP осадной машины: [время Unix, HP]. */
  hp?: [number, number][];
  /** Привязки водителей машины: [время Unix, ID игрока]. */
  binds?: [number, number][];
}

/** Наблюдатель (своё соединение) внутри объединённой записи. */
export interface GvgMapObserver {
  stream: number;
  wid: number;
  nick: string;
  guild: string;
  points: number;
  players: number;
  hits: number;
  damage: number;
  chat: number;
  first: string;
  last: string;
}

export interface StructurePoint {
  t: number;
  v: number;
}

export interface StructureSeries {
  key: number;
  label: string;
  color: string;
  points: StructurePoint[];
}

export interface MachineUsage {
  player: number;
  nick: string;
  guild: string;
  start: number;
  end: number;
  target: number;
  kind: string;
  max_hp: number;
}

export interface MachineOwner {
  machine: number;
  player: number;
  nick: string;
  guild: string;
  kind: string;
  start: number;
  end: number;
}

export interface MachineLoss {
  t: number;
  side: string;
  count: number;
}

export interface MachineControlView {
  t: number;
  player: number;
  nick: string;
  guild: string;
  machine: number;
  item: number;
  cooldown: number;
}

export interface MachineTotal {
  player: number;
  nick: string;
  guild: string;
  seconds: number;
  windows: number;
  kind: string;
}

export interface StructuresReport {
  series: StructureSeries[];
  /** HP отдельных башен и кристаллов для карты ГВГ. */
  map_series?: StructureSeries[];
  usage: MachineUsage[];
  machines: MachineOwner[];
  controls: MachineControlView[];
  losses: MachineLoss[];
  periods: string[];
  intervals: GvgMapInterval[];
  machine_totals: MachineTotal[];
  /** Удары по строениям, сгруппированные по атакующему и строению. */
  attacks?: StructureAttackView[];
  note: string;
}

export interface StructureAttackView {
  attacker: number;
  nick: string;
  guild: string;
  structure: number;
  hits: number;
  first: number;
  last: number;
}

export interface DeathDamage {
  attacker: number;
  nick: string;
  class: string;
  /** Сетевой ID навыка (0 — автоатака). */
  skill_id?: number;
  skill: string;
  damage: number;
  hits: number;
}

export interface DeathAssist {
  attacker: number;
  nick: string;
  class: string;
  damage: number;
  hits: number;
  /** Секунд до смерти от последнего удара. */
  last: number;
}

export interface GvgDeath {
  time: number;
  time_text: string;
  killer: number;
  killer_nick: string;
  killer_class: string;
  killer_clan: string;
  victim: number;
  victim_nick: string;
  victim_class: string;
  victim_clan: string;
  x?: number | null;
  y?: number | null;
  z?: number | null;
  /** Входящий урон за 30 секунд до смерти, по убыванию урона. */
  damage?: DeathDamage[];
  damage_total?: number;
  /** Ассистенты за 10 секунд до смерти, по убыванию урона. */
  assists?: DeathAssist[];
  /** Первое движение после смерти (Unix): примерное возрождение. */
  revived_at?: number | null;
  /** Сколько секунд был мёртв, если возрождение видно. */
  dead_seconds?: number | null;
}

export interface GvgDeathPlayer {
  rank: number;
  id: number;
  nick: string;
  class: string;
  clan: string;
  deaths: number;
  kills: number;
  assists: number;
  /** Суммарное время мёртвым, секунды. */
  dead_seconds?: number;
  kd: number;
}

export interface GvgClanDeaths {
  name: string;
  kills: number;
  deaths: number;
  players: number;
  kd: number;
}

export interface GvgDeaths {
  session: string;
  period: string;
  note: string;
  periods: string[];
  deaths: GvgDeath[];
  players: GvgDeathPlayer[];
  clan_stats: GvgClanDeaths[];
  other_kills: number;
  classes: string[];
  clans: string[];
}

export interface GvgMap {
  /** Вход в локацию: начало отсчёта времени ГВГ `00:00`. */
  entry?: number | null;
  min_x: number;
  max_x: number;
  min_z: number;
  max_z: number;
  heat: GvgMapCell[];
  tracks: GvgMapTrack[];
  dragons: GvgMapTrack[];
  machines: GvgMapTrack[];
  deaths: GvgDeath[];
  intervals: GvgMapInterval[];
  players: number;
  points: number;
  recorder_id?: number | null;
  recorder_nick?: string;
  /** Треки собственных персонажей наблюдателей, по одному на поток. */
  self_tracks?: GvgMapTrack[];
  /** Сводка по всем потокам объединённой записи. */
  observers?: GvgMapObserver[];
  /** Часы ГВГ, по которым есть позиции. */
  periods: string[];
  note: string;
}

export interface GvgSessionCoverage {
  session: string;
  name: string;
  players: number;
  new_players: number;
  guilds: number;
  machines: number;
  new_machines: number;
  structures: number;
  controls: number;
}

export interface GvgCoverageUnion {
  sessions: GvgSessionCoverage[];
  players: number;
  guilds: number;
  machines: number;
  structures: number;
  controls: number;
  note: string;
}

export interface GvgHistoryEntry {
  session: string;
  session_name: string;
  event: string;
  date: string;
  dragons: GvgDragon[];
}

export interface GvgHistory {
  entries: GvgHistoryEntry[];
  summary: GvgSummary;
  deaths?: GvgDeaths | null;
  sessions: number;
  dragons: number;
  note: string;
}

/** Границы окна ГВГ по HP строений. */
export interface GvgWindowSpan {
  window: string;
  start: number;
  end: number;
  dragons: number;
}

/** ГВГ-событие: день и все источники, где оно встречается. */
export interface GvgEventRef {
  date: string;
  /** Пусто для объединённого дня: фильтр по периоду не нужен. */
  event: string;
  /** Окна ГВГ этого дня: `20:00`, `22:00`. */
  windows?: string[];
  /** Границы окон по HP строений. */
  spans?: GvgWindowSpan[];
  sessions: string[];
  sessions_names: string[];
  /** Параллельно sessions: запись сделана мной. */
  sessions_mine?: boolean[];
  /** Ники тех, кто делал записи (мои записи — `моя`). */
  recorders?: string[];
  deaths: number;
  /** Сколько драконов подтверждено в событии. */
  dragons?: number;
}

/** Все данные «Хроники» одним ответом бэкенда. */
export interface GvgChronicle {
  report: GvgReport;
  players: PlayersReport;
  heal: GvgHealReport;
  journal: GvgJournal;
  deaths: GvgDeaths;
  map: GvgMap;
}

/** Событие эффекта навыка на персонаже (команда 139). */
export interface GvgEffectEvent {
  t: number;
  time: string;
  source_id: number;
  source_nick: string;
  source_class: string;
  source_guild: string;
  skill: number;
  name: string;
  kind: string;
  duration: number;
  flags: string;
}

export interface GvgEffects {
  id: number;
  nick: string;
  class: string;
  guild: string;
  base: number;
  span: number;
  events: GvgEffectEvent[];
  /** Времена смертей персонажа от начала (секунды): снимают эффекты. */
  deaths?: number[];
  note: string;
}

export interface GvgSupportSkill {
  id: number;
  name: string;
  kind: string;
  amount: number;
  events: number;
  casts: number;
  effects: number;
  targets: number;
}

export interface GvgHealPair {
  healer: number;
  healer_nick: string;
  healer_class: string;
  healer_guild: string;
  target: number;
  target_nick: string;
  target_class: string;
  target_guild: string;
  amount: number;
  events: number;
  casts: number;
  effects: number;
  skills: GvgSupportSkill[];
}

export interface GvgHealPlayer {
  id: number;
  nick: string;
  class: string;
  guild: string;
  heal_out: number;
  heal_in: number;
  heal_events_out: number;
  heal_events_in: number;
  casts_out: number;
  effects_out: number;
  cleanse: number;
  dispel: number;
  save: number;
  control: number;
  targets: number;
  skills: GvgSupportSkill[];
}

export interface GvgHealReport {
  session: string;
  period: string;
  note: string;
  periods: string[];
  total_heal: number;
  total_events: number;
  total_casts: number;
  total_effects: number;
  players: GvgHealPlayer[];
  pairs: GvgHealPair[];
}
