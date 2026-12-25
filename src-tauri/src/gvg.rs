//! Отчёт ГВГ: урон по драконам из записи, стороны, игроки и навыки.
//!
//! Логика повторяет проверенный внешний скрипт:
//! * дракон определяется по потолку урона (100 000) по одной цели с флагом
//!   0x80000000 и не меньше 20 таких попаданий;
//! * окно боя — ±3 секунды от первого и последнего потолочного удара;
//! * атакующий маскируется старшим битом (флаг события);
//! * 0x78: урон на +13 без навыка; 0x8f: навык u16 на +13, урон на +17.
//! Имя дракона и победа стороны берутся из системного чата по смещению.
//! Кланы определяются по базе; неизвестные остаются «неизвестно», а не
//! приписываются второй стороне.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use serde::Serialize;

use crate::parse::meta;
use crate::store::Db;

pub const CAP: u64 = 100_000;

pub const OUR_CLAN: &str = "Eternals";
#[allow(dead_code)]
pub const ENEMY_CLAN: &str = "Aura";

#[derive(Clone, Debug, Serialize)]
pub struct GvgClan {
    pub name: String,
    pub damage: u64,
    pub hits: usize,
    pub players: usize,
    pub share: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgGodUse {
    pub clan: String,
    pub players: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgPlayer {
    pub rank: usize,
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub clan: String,
    pub recs: usize,
    pub pos: usize,
    pub zero: usize,
    pub damage: u64,
    pub share: f64,
    pub caps: usize,
    pub skills: String,
    /// Первый положительный удар по дракону (Unix-время).
    pub first_hit_ts: Option<f64>,
    /// Первый удар по дракону по МСК: ЧЧ:ММ:СС.ммм.
    pub first_hit_text: String,
    /// Через сколько секунд после появления дракона нанесён первый удар.
    pub first_hit_spawn: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgLinkSource {
    pub id: u32,
    pub nick: String,
    pub class: String,
    /// Сколько перенесённых ударов дал этот источник.
    pub hits: usize,
    /// Сколько урона перенесено на дракона от этого источника.
    pub transferred: u64,
    /// Сколько входящего урона от него получил убийца по этим ударам.
    pub received: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgSkill {
    pub name: String,
    pub id: u32,
    pub hits: usize,
    pub damage: u64,
    pub avg: u64,
    pub share: f64,
}

/// Позиционная отметка из чата: клиент пишет регион, зону и координаты.
#[derive(Clone, Debug, Serialize)]
pub struct GvgLocation {
    pub region: String,
    pub zone: String,
    /// Подпись для отчёта: «Поле Битвы • Поселок ветров».
    pub label: String,
    pub x: i32,
    pub y: i32,
    pub time: String,
    pub offset: i64,
}

/// Кто не смог бить дракона: умер за 25 секунд до него рядом с драконом,
/// умер во время боя, уже нанеся урон, или был в контроле и не бил.
#[derive(Clone, Debug, Serialize)]
pub struct GvgDragonCasualty {
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub clan: String,
    /// Точные секунды от первого удара по дракону: минус — до боя.
    pub t: Option<f64>,
    /// Время смерти по МСК.
    pub time_text: String,
    pub killer: u32,
    pub killer_nick: String,
    pub killer_class: String,
    pub killer_clan: String,
    /// Урон по этому дракону до момента смерти.
    pub damage: u64,
    pub hits: usize,
    /// Был под контролем во время дракона.
    pub controlled: bool,
    /// Навыки контроля через запятую.
    pub control: String,
}

/// Один контроль: кто, по кому, каким навыком и когда (время дракона).
#[derive(Clone, Debug, Serialize)]
pub struct GvgDragonControl {
    pub source: u32,
    pub source_nick: String,
    pub source_class: String,
    pub source_clan: String,
    pub target: u32,
    pub target_nick: String,
    pub target_class: String,
    pub target_clan: String,
    pub skill: u32,
    pub skill_name: String,
    /// Название контроля по навыку: флаги `139` не расшифрованы.
    pub control: String,
    /// Начало от первого удара (может быть меньше нуля).
    pub from: f64,
    /// Конец: смерть, следующее действие цели или конец боя.
    pub to: f64,
    pub duration: f64,
}

/// Массовый навык (или «Смертельная связь») во время дракона.
#[derive(Clone, Debug, Serialize)]
pub struct GvgDragonMass {
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub clan: String,
    pub skill: u32,
    pub skill_name: String,
    /// Разных целей навыка за время дракона.
    pub targets: usize,
    /// Навык попал по дракону.
    pub on_dragon: bool,
    /// Максимум разных целей за 2 секунды.
    pub burst: usize,
    /// «данные», «список», «данные+список» или «связь».
    pub source: String,
    /// Секунда дракона от первого применения.
    pub at: f64,
    /// «Смертельная связь» применена на дракона (Убийца).
    pub deadly: bool,
    /// Урон, полученный убийцей за время связи (без урона от цели-дракона).
    pub link_received: u64,
    /// Урон, перенесённый связью на дракона (доп. удары с extra=0x10).
    pub link_damage: u64,
    /// Число перенесённых ударов по дракону.
    pub link_hits: usize,
    /// От кого пришёл урон, перенесённый на дракона.
    pub link_sources: Vec<GvgLinkSource>,
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgDragon {
    pub n: usize,
    pub title: String,
    pub name: String,
    /// WID цели-дракона: по нему находятся позиции на карте.
    pub mob: u32,
    pub event: String,
    pub date: String,
    pub start: String,
    pub spawn: Option<String>,
    pub win: Option<String>,
    /// Сырые времена для карты/таймлайна.
    pub start_ts: f64,
    pub end_ts: f64,
    pub spawn_ts: Option<f64>,
    pub win_ts: Option<f64>,
    pub side: Option<String>,
    pub duration: f64,
    pub total: u64,
    pub pos: usize,
    pub zero: usize,
    pub caps: usize,
    pub players: usize,
    pub clans: Vec<GvgClan>,
    /// Сколько персонажей каждого клана использовали «Покров света».
    pub gods: Vec<GvgGodUse>,
    pub top_players: Vec<GvgPlayer>,
    pub skills: Vec<GvgSkill>,
    pub killer: String,
    /// Где шёл бой по последней отметке позиции до первого удара.
    pub location: Option<GvgLocation>,
    /// Все игроки дракона: для отчёта и полного списка.
    pub all_players: Vec<GvgPlayer>,
    /// Подробно: кто не смог бить дракона (умер рядом или был в контроле).
    pub casualties: Vec<GvgDragonCasualty>,
    /// Подробно: контроль по парам «кто → кого».
    pub controls: Vec<GvgDragonControl>,
    /// Подробно: массовые навыки во время боя с драконом.
    pub mass: Vec<GvgDragonMass>,
    /// Накопленный урон по 0.25 с: (Eternals, остальные). Только для PDF.
    #[serde(skip)]
    pub chart: Vec<(u64, u64)>,
    #[serde(skip)]
    pub chart_span: f64,
}

/// Дракон в сводке «урон за все ГВГ».
#[derive(Clone, Debug, Serialize)]
pub struct GvgSummaryDragon {
    pub n: usize,
    pub name: String,
    pub title: String,
    pub event: String,
    pub date: String,
    pub total: u64,
}

/// Игрок в сводке: урон по каждому дракону отдельно.
#[derive(Clone, Debug, Serialize)]
pub struct GvgSummaryPlayer {
    pub rank: usize,
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub clan: String,
    /// Суммы по драконам в том же порядке, что и `summary.dragons`.
    pub by_dragon: Vec<u64>,
    pub dragons: usize,
    pub damage: u64,
    pub share: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgSummaryClan {
    pub name: String,
    pub damage: u64,
    pub players: usize,
    pub rows: Vec<GvgSummaryPlayer>,
}

/// Статистика за все ГВГ записи. В строки попадают только те, кто бил дракона.
#[derive(Clone, Debug, Default, Serialize)]
pub struct GvgSummary {
    pub dragons: Vec<GvgSummaryDragon>,
    pub clans: Vec<GvgSummaryClan>,
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgCoverage {
    /// Сколько разных игроков ударило кого-то в зоне (не только дракона).
    pub damage: usize,
    /// Сколько новых персонажей пришло в пакетах появления (92/108).
    pub seen: usize,
    /// Сколько авторов писало в чат, пока шла запись в зоне.
    pub chat: usize,
    /// Объединение ударов и появлений: игроки, которых клиент реально видел в зоне.
    pub players: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgEvent {
    pub event: String,
    pub date: String,
    pub dragons: Vec<GvgDragon>,
    /// Имя записи, если событие пришло из общей истории.
    pub session: Option<String>,
    /// Покрытие зоны: что вообще удалось увидеть, пока персонаж был на локации.
    pub coverage: Option<GvgCoverage>,
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgReport {
    pub session: String,
    pub events: Vec<GvgEvent>,
    pub summary: GvgSummary,
    pub note: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct MapCell {
    pub x: u16,
    pub z: u16,
    pub n: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct MapTrack {
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub guild: String,
    pub kind: String,
    /// Номер соединения в объединённой записи; 0 — обычный трек.
    pub stream: i64,
    /// Владелец осадной машины (ID игрока) для треков машин; 0 — нет.
    #[serde(default)]
    pub owner: u32,
    /// [время Unix, X, Z]
    pub points: Vec<[f64; 3]>,
    /// HP осадной машины: [время Unix, HP].
    #[serde(default)]
    pub hp: Vec<[f64; 2]>,
    /// Привязки водителей машины: [время Unix, ID игрока].
    #[serde(default)]
    pub binds: Vec<(f64, u32)>,
}

/// Наблюдатель (своё соединение) внутри объединённой записи.
#[derive(Clone, Debug, Serialize)]
pub struct MapObserver {
    pub stream: i64,
    pub wid: u32,
    pub nick: String,
    pub guild: String,
    pub points: usize,
    pub players: usize,
    pub hits: usize,
    pub damage: u64,
    pub chat: usize,
    pub first: String,
    pub last: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct MapInterval {
    pub name: String,
    /// WID дракона: разные драконы с одинаковым именем не сливаются.
    pub mob: u32,
    pub start: f64,
    pub end: f64,
    pub spawn: Option<f64>,
    pub win: Option<f64>,
    pub side: Option<String>,
}

/// Урон по жертве перед смертью: один атакующий и один навык.
#[derive(Clone, Debug, Serialize)]
pub struct DeathDamage {
    pub attacker: u32,
    pub nick: String,
    pub class: String,
    /// Сетевой ID навыка (0 — автоатака).
    pub skill_id: u32,
    pub skill: String,
    pub damage: u64,
    pub hits: usize,
}

/// Окно ассиста: урон по жертве за столько секунд до смерти.
pub const ASSIST_WINDOW: f64 = 10.0;

/// Один ассистент: наносил урон жертве незадолго до её смерти.
#[derive(Clone, Debug, Serialize)]
pub struct DeathAssist {
    pub attacker: u32,
    pub nick: String,
    pub class: String,
    pub damage: u64,
    pub hits: usize,
    /// Секунд до смерти от последнего удара.
    pub last: f64,
}

/// Смерть игрока в ГВГ (из пакета `PLAYER_DEAD`, `S2C::CMD 27`).
#[derive(Clone, Debug, Serialize)]
pub struct GvgDeath {
    pub time: f64,
    pub time_text: String,
    pub killer: u32,
    pub killer_nick: String,
    pub killer_class: String,
    pub killer_clan: String,
    pub victim: u32,
    pub victim_nick: String,
    pub victim_class: String,
    pub victim_clan: String,
    /// Координаты жертвы на момент смерти (последняя известная позиция).
    pub x: Option<f32>,
    pub y: Option<f32>,
    pub z: Option<f32>,
    /// Входящий урон за 30 секунд до смерти, по убыванию урона.
    pub damage: Vec<DeathDamage>,
    /// Суммарный входящий урон за 30 секунд до смерти.
    pub damage_total: u64,
    /// Ассистенты: урон по жертве за окно ASSIST_WINDOW до смерти,
    /// кроме убийцы и самой жертвы, по убыванию урона.
    pub assists: Vec<DeathAssist>,
    /// Первое движение жертвы после смерти (Unix): примерное возрождение.
    pub revived_at: Option<f64>,
    /// Сколько секунд жертва была мёртвой, если возрождение видно.
    pub dead_seconds: Option<f64>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct GvgDeathPlayer {
    pub rank: usize,
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub clan: String,
    pub deaths: usize,
    pub kills: usize,
    pub assists: usize,
    /// Суммарное время мёртвым по смертям с известным возрождением, секунды.
    pub dead_seconds: f64,
    pub kd: f64,
}

/// Распределение убийств/смертей по кланам.
#[derive(Clone, Debug, Default, Serialize)]
pub struct GvgClanDeaths {
    pub name: String,
    pub kills: usize,
    pub deaths: usize,
    pub players: usize,
    pub kd: f64,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct GvgDeaths {
    pub session: String,
    pub period: String,
    pub note: String,
    pub periods: Vec<String>,
    pub deaths: Vec<GvgDeath>,
    pub players: Vec<GvgDeathPlayer>,
    /// Убийства и смерти по кланам (Eternals/Aura и другие, если были).
    pub clan_stats: Vec<GvgClanDeaths>,
    /// Смерти, где убийца — моб/NPC/неизвестный (не засчитаны клану).
    pub other_kills: usize,
    pub classes: Vec<String>,
    pub clans: Vec<String>,
}

/// Смерти игроков за период (или за всё ГВГ) по одной или нескольким записям.
///
/// Повторы одного события из разных потоков/записей схлопываются с допуском
/// 2 секунды; повторы внутри одного потока сохраняются.
pub fn deaths(db: &Db, sessions: &[String], period: &str) -> Result<GvgDeaths, String> {
    let conn = db.connection();
    let mut out = GvgDeaths {
        session: sessions.join(" | "),
        period: period.to_string(),
        note: "Смерти игроков по серверной команде PLAYER_DEAD (S2C::CMD 27) внутри опкода 34; \
               позиция — последняя известная точка жертвы перед смертью."
            .to_string(),
        ..Default::default()
    };
    let mut chars: HashMap<u32, (String, String, u32)> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare("SELECT id,nickname,class,COALESCE(guild_id,0) FROM characters")
    {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)? as u32,
                (
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)? as u32,
                ),
            ))
        }) {
            for (id, info) in rows.flatten() {
                chars.insert(id, info);
            }
        }
    }
    let mut guilds: HashMap<u32, String> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare("SELECT id,name FROM guilds") {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?))
        }) {
            for (id, name) in rows.flatten() {
                guilds.insert(id, name);
            }
        }
    }

    struct Raw {
        sid: i64,
        stream: i64,
        time: f64,
        killer: u32,
        victim: u32,
    }
    let mut raw: Vec<Raw> = Vec::new();
    let mut clan_maps: HashMap<i64, HashMap<u32, String>> = HashMap::new();
    for session in sessions {
        let sid: Option<i64> = conn
            .query_row(
                "SELECT id FROM sessions WHERE path=?1",
                params![session],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(sid) = sid else { continue };
        add_pet_chars(&conn, sid, &mut chars);
        if !clan_maps.contains_key(&sid) {
            clan_maps.insert(sid, session_clan_map(db, sid, &chars, &guilds));
        }
        let mut stmt = conn
            .prepare(
                "SELECT COALESCE(stream,0),time,killer,victim FROM deaths
                 WHERE session_id=?1 AND time IS NOT NULL ORDER BY time",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![sid], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, f64>(1)?,
                    r.get::<_, i64>(2)? as u32,
                    r.get::<_, i64>(3)? as u32,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in it.flatten() {
            let (stream, time, killer, victim) = row;
            if killer == 0 || victim == 0 {
                continue;
            }
            raw.push(Raw {
                sid,
                stream,
                time,
                killer,
                victim,
            });
        }
    }
    raw.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal));

    // Записывающие: их смерти важны, даже если клан не определился.
    let recorder_ids: HashSet<u32> = sessions
        .iter()
        .filter_map(|s| recorder_identity(db, s).1)
        .collect();

    // Один и тот же бой виден нескольким наблюдателям/записям.
    // Часы наблюдателей выравниваем так же, как в уроне.
    let shifts = clock_shifts_from(raw.iter().map(|d| {
        (
            (d.sid as usize, d.stream),
            d.time,
            (d.killer, d.victim, 0, 0),
        )
    }));
    let norm = |sid: i64, stream: i64, t: f64| {
        t - shifts.get(&(sid as usize, stream)).copied().unwrap_or(0.0)
    };
    let mut recent: HashMap<(u32, u32), Vec<(f64, i64, i64)>> = HashMap::new();
    let mut kept: Vec<Raw> = Vec::new();
    for d in raw {
        if !in_period(d.time, period) {
            continue;
        }
        let nt = norm(d.sid, d.stream, d.time);
        let entries = recent.entry((d.killer, d.victim)).or_default();
        entries.retain(|(t, _, _)| d.time - *t <= 20.0);
        let duplicate = entries.iter().any(|(t, sid, stream)| {
            (*sid != d.sid || *stream != d.stream) && (nt - norm(*sid, *stream, *t)).abs() <= 5.0
        });
        if duplicate {
            continue;
        }
        entries.push((d.time, d.sid, d.stream));
        kept.push(d);
    }

    // Позиции жертв в момент смерти (последняя точка не позже смерти).
    let mut victims_by_sid: HashMap<i64, HashSet<u32>> = HashMap::new();
    for d in &kept {
        victims_by_sid.entry(d.sid).or_default().insert(d.victim);
    }
    // Возрождения жертв (команда 29): точное закрытие интервала смерти.
    let mut revivals: HashMap<(i64, u32), Vec<f64>> = HashMap::new();
    for (sid, victims) in &victims_by_sid {
        let marks = vec!["?"; victims.len()].join(",");
        let sql = format!(
            "SELECT player,time FROM revivals
             WHERE session_id=? AND time IS NOT NULL AND player IN ({marks}) ORDER BY time"
        );
        let mut vals: Vec<i64> = Vec::with_capacity(victims.len() + 1);
        vals.push(*sid);
        vals.extend(victims.iter().map(|v| *v as i64));
        if let Ok(mut stmt) = conn.prepare(&sql) {
            if let Ok(it) = stmt.query_map(rusqlite::params_from_iter(vals.iter()), |r| {
                Ok((r.get::<_, i64>(0)? as u32, r.get::<_, f64>(1)?))
            }) {
                for (player, time) in it.flatten() {
                    let list = revivals.entry((*sid, player)).or_default();
                    // Одно возрождение видно нескольким потокам объединённой записи.
                    if !list.iter().any(|x| (*x - time).abs() <= 2.5) {
                        list.push(time);
                    }
                }
            }
        }
    }
    let mut positions: HashMap<(i64, u32), Vec<(f64, f32, f32)>> = HashMap::new();
    for (sid, victims) in &victims_by_sid {
        let mut stmt = conn
            .prepare(
                "SELECT character_id,x,z,time FROM positions
                 WHERE session_id=?1 AND time IS NOT NULL ORDER BY time",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![sid], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    r.get::<_, f64>(1)? as f32,
                    r.get::<_, f64>(2)? as f32,
                    r.get::<_, f64>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in it.flatten() {
            let (id, x, z, t) = row;
            if victims.contains(&id) {
                positions.entry((*sid, id)).or_default().push((t, x, z));
            }
        }
    }

    // Входящий урон по жертвам перед смертью: грузим одним запросом на запись.
    let skill_names = load_skill_names(db);
    let mut windows_by_sid: HashMap<i64, (Vec<u32>, f64)> = HashMap::new();
    for d in &kept {
        let e = windows_by_sid
            .entry(d.sid)
            .or_insert_with(|| (Vec::new(), f64::INFINITY));
        if !e.0.contains(&d.victim) {
            e.0.push(d.victim);
        }
        e.1 = e.1.min(d.time - 30.0);
    }
    let mut hits_by_sv: HashMap<(i64, u32), Vec<Hit>> = HashMap::new();
    for (sid, (victims, min_time)) in windows_by_sid {
        if victims.is_empty() {
            continue;
        }
        let marks = vec!["?"; victims.len()].join(",");
        let sql = format!(
            "SELECT attacker,target,skill,damage,time,\"offset\",stream,owner,packet FROM damage_hits
             WHERE session_id=? AND time IS NOT NULL AND time>=? AND target IN ({marks})"
        );
        let mut vals: Vec<i64> = Vec::with_capacity(victims.len() + 2);
        vals.push(sid);
        vals.push(min_time.floor() as i64);
        vals.extend(victims.iter().map(|v| *v as i64));
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let pets = load_session_pets(&conn, sid);
        let it = stmt
            .query_map(rusqlite::params_from_iter(vals.iter()), |r| {
                let raw = (r.get::<_, Option<i64>>(0)?.unwrap_or(0) as u32) & 0x7FFF_FFFF;
                let owner = r.get::<_, Option<i64>>(7)?;
                let (attacker, pet) = resolve_actor(raw, owner, &pets);
                Ok(Hit {
                    attacker,
                    pet,
                    target: r.get::<_, i64>(1)? as u32,
                    skill: r.get::<_, i64>(2)? as u32,
                    damage: r.get::<_, i64>(3)? as u64,
                    time: r.get::<_, Option<f64>>(4)?,
                    offset: r.get::<_, i64>(5)?,
                    stream: r.get::<_, Option<i64>>(6)?.unwrap_or(0),
                    script: r.get::<_, Option<i64>>(8)?.unwrap_or(0) == 603,
                    flag: 0,
                    extra: 0,
                    variant: 0,
                })
            })
            .map_err(|e| e.to_string())?;
        for h in it.flatten() {
            hits_by_sv.entry((sid, h.target)).or_default().push(h);
        }
    }

    let mut periods: BTreeSet<u32> = BTreeSet::new();
    let mut class_set: BTreeSet<String> = BTreeSet::new();
    let mut clan_set: BTreeSet<String> = BTreeSet::new();
    let mut players: BTreeMap<u32, GvgDeathPlayer> = BTreeMap::new();
    let mut infos: HashMap<i64, &HashMap<u32, String>> = HashMap::new();
    for (sid, map) in &clan_maps {
        infos.insert(*sid, map);
    }
    for d in kept {
        let cmap = infos.get(&d.sid).copied();
        let victim_clan = cmap
            .and_then(|m| m.get(&d.victim))
            .cloned()
            .unwrap_or_default();
        // Оставляем смерти участников двух сторон ГВГ и самих записывающих.
        if victim_clan != OUR_CLAN
            && victim_clan != ENEMY_CLAN
            && !recorder_ids.contains(&d.victim)
        {
            continue;
        }
        let killer_clan = cmap
            .and_then(|m| m.get(&d.killer))
            .cloned()
            .unwrap_or_default();
        let (victim_nick, victim_class) = chars
            .get(&d.victim)
            .map(|(n, c, _)| (n.clone(), c.clone()))
            .unwrap_or_default();
        let (killer_nick, killer_class) = if is_nonplayer(d.killer) {
            ("моб/не игрок".to_string(), String::new())
        } else {
            chars
                .get(&d.killer)
                .map(|(n, c, _)| (n.clone(), c.clone()))
                .unwrap_or_else(|| (format!("id {}", d.killer), String::new()))
        };
        let (x, y, z) = if let Some(list) = positions.get(&(d.sid, d.victim)) {
            let idx = list.partition_point(|(t, _, _)| *t <= d.time);
            let p = if idx > 0 {
                Some(list[idx - 1])
            } else if !list.is_empty() {
                Some(list[0])
            } else {
                None
            };
            p.map(|(_, x, z)| (Some(x), None, Some(z)))
                .unwrap_or((None, None, None))
        } else {
            (None, None, None)
        };
        // Возрождение: точная команда 29, иначе первое движение жертвы
        // дальше 30 units от точки смерти.
        let revived_by_pos = match (x, z, positions.get(&(d.sid, d.victim))) {
            (Some(dx), Some(dz), Some(list)) => {
                let idx = list.partition_point(|(t, _, _)| *t <= d.time);
                list[idx..]
                    .iter()
                    .find(|(_, px, pz)| ((px - dx).powi(2) + (pz - dz).powi(2)).sqrt() > 30.0)
                    .map(|(t, _, _)| *t)
            }
            _ => None,
        };
        let revived_at = revivals
            .get(&(d.sid, d.victim))
            .and_then(|times| times.iter().copied().find(|t| *t >= d.time))
            .or(revived_by_pos);
        let dead_seconds = revived_at.map(|t| (t - d.time).max(0.0));
        if let Some(base) = period_base(d.time) {
            periods.insert(base);
        }
        if !victim_class.trim().is_empty() {
            class_set.insert(victim_class.clone());
        }
        if !killer_class.trim().is_empty() {
            class_set.insert(killer_class.clone());
        }
        if !victim_clan.trim().is_empty() {
            clan_set.insert(victim_clan.clone());
        }
        if !killer_clan.trim().is_empty() {
            clan_set.insert(killer_clan.clone());
        }
        let vp = players.entry(d.victim).or_insert_with(|| GvgDeathPlayer {
            id: d.victim,
            nick: victim_nick.clone(),
            class: victim_class.clone(),
            clan: victim_clan.clone(),
            ..Default::default()
        });
        vp.deaths += 1;
        vp.dead_seconds += dead_seconds.unwrap_or(0.0);
        if !is_nonplayer(d.killer) && d.killer != 0 {
            let kp = players.entry(d.killer).or_insert_with(|| GvgDeathPlayer {
                id: d.killer,
                nick: killer_nick.clone(),
                class: killer_class.clone(),
                clan: killer_clan.clone(),
                ..Default::default()
            });
            kp.kills += 1;
        }
        let mut window: Vec<Hit> = hits_by_sv
            .get(&(d.sid, d.victim))
            .map(|v| {
                v.iter()
                    .filter(|h| {
                        h.time
                            .map(|t| t >= d.time - 30.0 && t <= d.time && h.damage > 0)
                            .unwrap_or(false)
                            && hit_actor(h) != d.victim
                            && h.attacker != d.victim
                    })
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        window = dedup_stream_hits(window);
        let mut agg: BTreeMap<(u32, u32), (u64, usize)> = BTreeMap::new();
        let mut damage_total = 0u64;
        for h in &window {
            damage_total += h.damage;
            let e = agg.entry((hit_actor(h), h.skill)).or_default();
            e.0 += h.damage;
            e.1 += 1;
        }
        let mut damage: Vec<DeathDamage> = agg
            .into_iter()
            .map(|((attacker, skill), (dmg, hits))| {
                let (nick, class) = if let Some((n, c, _)) = chars.get(&attacker) {
                    (if n.is_empty() { format!("id {attacker}") } else { n.clone() }, c.clone())
                } else if attacker == 0 || is_nonplayer(attacker) {
                    ("моб/не игрок".to_string(), String::new())
                } else {
                    (format!("id {attacker}"), String::new())
                };
                let skill_name = if skill == 0 {
                    "авто".to_string()
                } else {
                    skill_names
                        .get(&skill)
                        .cloned()
                        .unwrap_or_else(|| format!("навык {skill}"))
                };
                DeathDamage {
                    attacker,
                    nick,
                    class,
                    skill_id: skill,
                    skill: skill_name,
                    damage: dmg,
                    hits,
                }
            })
            .collect();
        damage.sort_by(|a, b| {
            b.damage
                .cmp(&a.damage)
                .then_with(|| a.nick.to_lowercase().cmp(&b.nick.to_lowercase()))
                .then_with(|| a.skill.cmp(&b.skill))
        });
        // Ассисты: кто бил жертву за ASSIST_WINDOW до смерти, кроме убийцы.
        let mut assist_agg: BTreeMap<u32, (u64, usize, f64)> = BTreeMap::new();
        for h in &window {
            let Some(t) = h.time else { continue };
            let actor = hit_actor(h);
            if d.time - t > ASSIST_WINDOW
                || actor == 0
                || actor == d.killer
                || h.attacker == d.killer
                || actor == d.victim
                || h.attacker == d.victim
                || is_nonplayer(h.attacker)
            {
                continue;
            }
            let e = assist_agg.entry(actor).or_insert((0, 0, t));
            e.0 += h.damage;
            e.1 += 1;
            if t > e.2 {
                e.2 = t;
            }
        }
        let mut assists: Vec<DeathAssist> = assist_agg
            .into_iter()
            .map(|(attacker, (damage, hits, last))| {
                let (nick, class) = if let Some((n, c, _)) = chars.get(&attacker) {
                    (if n.is_empty() { format!("id {attacker}") } else { n.clone() }, c.clone())
                } else if is_nonplayer(attacker) {
                    ("моб/не игрок".to_string(), String::new())
                } else {
                    (format!("id {attacker}"), String::new())
                };
                DeathAssist {
                    attacker,
                    nick,
                    class,
                    damage,
                    hits,
                    last: d.time - last,
                }
            })
            .collect();
        assists.sort_by(|a, b| {
            b.damage
                .cmp(&a.damage)
                .then_with(|| a.nick.to_lowercase().cmp(&b.nick.to_lowercase()))
        });
        out.deaths.push(GvgDeath {
            time: d.time,
            time_text: msk_time(d.time),
            killer: d.killer,
            killer_nick,
            killer_class,
            killer_clan,
            victim: d.victim,
            victim_nick,
            victim_class,
            victim_clan,
            x,
            y,
            z,
            damage,
            damage_total,
            assists: assists.clone(),
            revived_at,
            dead_seconds,
        });
        for a in &assists {
            let ap = players.entry(a.attacker).or_insert_with(|| GvgDeathPlayer {
                id: a.attacker,
                nick: a.nick.clone(),
                class: a.class.clone(),
                clan: cmap
                    .and_then(|m| m.get(&a.attacker))
                    .cloned()
                    .unwrap_or_default(),
                ..Default::default()
            });
            ap.assists += 1;
        }
    }
    out.deaths.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal));
    out.periods = periods
        .into_iter()
        .map(|h| format!("{h:02}:00"))
        .collect();
    out.classes = class_set.into_iter().collect();
    out.clans = clan_set.into_iter().collect();
    let mut list: Vec<GvgDeathPlayer> = players.into_values().collect();
    // Как таблица «урон по драконам»: по убыванию убийств, затем смертей.
    list.sort_by(|a, b| {
        b.kills
            .cmp(&a.kills)
            .then_with(|| b.deaths.cmp(&a.deaths))
            .then_with(|| a.nick.to_lowercase().cmp(&b.nick.to_lowercase()))
    });
    for (i, p) in list.iter_mut().enumerate() {
        p.rank = i + 1;
        p.kd = if p.deaths > 0 {
            p.kills as f64 / p.deaths as f64
        } else {
            p.kills as f64
        };
    }

    let mut kills_by_clan: BTreeMap<String, usize> = BTreeMap::new();
    let mut deaths_by_clan: BTreeMap<String, usize> = BTreeMap::new();
    let mut other_kills = 0usize;
    for d in &out.deaths {
        if !d.victim_clan.is_empty() {
            *deaths_by_clan.entry(d.victim_clan.clone()).or_default() += 1;
        }
        if d.killer_nick != "моб/не игрок" && !d.killer_clan.is_empty() {
            *kills_by_clan.entry(d.killer_clan.clone()).or_default() += 1;
        } else {
            other_kills += 1;
        }
    }
    let mut clan_names: BTreeSet<String> = BTreeSet::new();
    clan_names.insert(OUR_CLAN.to_string());
    clan_names.insert(ENEMY_CLAN.to_string());
    clan_names.extend(kills_by_clan.keys().cloned());
    clan_names.extend(deaths_by_clan.keys().cloned());
    let mut clan_stats: Vec<GvgClanDeaths> = clan_names
        .into_iter()
        .map(|name| {
            let kills = kills_by_clan.get(&name).copied().unwrap_or(0);
            let deaths = deaths_by_clan.get(&name).copied().unwrap_or(0);
            let players = list.iter().filter(|p| p.clan == name).count();
            GvgClanDeaths {
                name,
                kills,
                deaths,
                players,
                kd: if deaths > 0 {
                    kills as f64 / deaths as f64
                } else {
                    kills as f64
                },
            }
        })
        .collect();
    clan_stats.sort_by(|a, b| {
        (a.name != OUR_CLAN)
            .cmp(&(b.name != OUR_CLAN))
            .then_with(|| b.kills.cmp(&a.kills))
            .then_with(|| a.deaths.cmp(&b.deaths))
            .then_with(|| a.name.cmp(&b.name))
    });
    out.clan_stats = clan_stats;
    out.other_kills = other_kills;
    out.players = list;
    out.note = format!(
        "Смертей: {}. Убийства и смерти — по PLAYER_DEAD (S2C::CMD 27); своя смерть (BE_KILLED, cmd 28) \
         приходит без ID жертвы и в этот лог не входит. Повторы из разных потоков/записей в пределах 5 с \
         схлопнуты. Клан — по свидетельствам выбранной записи. Убийств вне двух кланов (мобы/неизвестные): {}.",
        out.deaths.len(),
        other_kills
    );
    Ok(out)
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgMap {
    /// Вход в локацию: первая точка своего трека (или самая ранняя на карте).
    /// От неё считается время ГВГ `00:00`.
    pub entry: Option<f64>,
    pub min_x: f32,
    pub max_x: f32,
    pub min_z: f32,
    pub max_z: f32,
    pub heat: Vec<MapCell>,
    pub tracks: Vec<MapTrack>,
    pub dragons: Vec<MapTrack>,
    pub machines: Vec<MapTrack>,
    /// Смерти игроков с координатой (черепки на карте).
    pub deaths: Vec<GvgDeath>,
    /// Промежутки боя с драконом: появление/первый удар — убийство/последний удар.
    pub intervals: Vec<MapInterval>,
    pub players: usize,
    pub points: usize,
    /// Кто вёл запись (из `ник.txt`), и его ID, если он есть в позициях.
    pub recorder_id: Option<u32>,
    pub recorder_nick: String,
    /// Треки собственных персонажей наблюдателей, по одному на поток.
    pub self_tracks: Vec<MapTrack>,
    /// Сводка по всем потокам объединённой записи.
    pub observers: Vec<MapObserver>,
    /// Часы ГВГ, по которым есть позиции: только они показываются в переключателе.
    pub periods: Vec<String>,
    pub note: String,
}

/// Число сообщений чата по потокам из `чат_весь.csv`.
fn chat_counts_from_csv(session_path: &str) -> BTreeMap<i64, usize> {
    let mut out = BTreeMap::new();
    let Ok((h, rows)) = crate::read_csv(&Path::new(session_path).join("чат_весь.csv")) else {
        return out;
    };
    let Some(i) = h.iter().position(|x| x == "поток") else {
        return out;
    };
    for r in &rows {
        if let Ok(stream) = r.get(i).cloned().unwrap_or_default().parse::<i64>() {
            if stream > 0 {
                *out.entry(stream).or_default() += 1;
            }
        }
    }
    out
}

/// Свои треки наблюдателей из `positions.csv`, если база ещё без колонки `поток`.
#[allow(clippy::type_complexity)]
fn stream_positions_from_csv(
    session_path: &str,
    recorder_id: Option<u32>,
    aliases: &HashMap<u32, String>,
    guild_fallback: &HashMap<u32, String>,
) -> (
    BTreeMap<i64, (f64, u32)>,
    BTreeMap<(i64, u32), Vec<[f64; 3]>>,
    BTreeMap<i64, BTreeSet<u32>>,
    BTreeMap<(i64, u32), (String, String)>,
    BTreeSet<i64>,
) {
    let empty = Default::default();
    let Ok((h, rows)) = crate::read_csv(&Path::new(session_path).join("positions.csv")) else {
        return empty;
    };
    let idx = |name: &str| h.iter().position(|x| x == name);
    let (Some(i_id), Some(i_x), Some(i_z), Some(i_t), Some(i_stream)) = (
        idx("id"),
        idx("X"),
        idx("Z"),
        idx("время"),
        idx("поток"),
    ) else {
        return empty;
    };
    let cell = |r: &[String], i: usize| r.get(i).cloned().unwrap_or_default();
    let mut first: BTreeMap<i64, (f64, u32)> = BTreeMap::new();
    let mut pts: BTreeMap<(i64, u32), Vec<[f64; 3]>> = BTreeMap::new();
    let mut ids: BTreeMap<i64, BTreeSet<u32>> = BTreeMap::new();
    let mut names: BTreeMap<(i64, u32), (String, String)> = BTreeMap::new();
    let mut recorder_streams: BTreeSet<i64> = BTreeSet::new();
    for r in &rows {
        let Ok(id) = cell(r, i_id).parse::<u32>() else { continue };
        let Ok(t) = cell(r, i_t).parse::<f64>() else { continue };
        let Ok(stream) = cell(r, i_stream).parse::<i64>() else { continue };
        if stream <= 0 || id == 0 {
            continue;
        }
        let x = cell(r, i_x).parse::<f64>().unwrap_or(0.0);
        let z = cell(r, i_z).parse::<f64>().unwrap_or(0.0);
        first.entry(stream).or_insert((t, id));
        pts.entry((stream, id))
            .or_default()
            .push([t, x, z]);
        ids.entry(stream).or_default().insert(id);
        let nick = aliases.get(&id).cloned().unwrap_or_default();
        let guild = guild_fallback.get(&id).cloned().unwrap_or_default();
        names.entry((stream, id)).or_insert((nick, guild));
        if Some(id) == recorder_id {
            recorder_streams.insert(stream);
        }
    }
    (first, pts, ids, names, recorder_streams)
}

/// Ник и ID записывающего: `ник.txt` рядом с записью, иначе настройка «мой ник».
fn recorder_identity(db: &Db, session_path: &str) -> (String, Option<u32>) {
    let file_nick = std::fs::read_to_string(Path::new(session_path).join("ник.txt"))
        .unwrap_or_default()
        .trim()
        .to_string();
    let my_nick = if file_nick.is_empty() {
        crate::settings::Settings::load().my_nick
    } else {
        file_nick
    };
    let nick = my_nick.trim().to_string();
    let id = if nick.is_empty() {
        None
    } else {
        db.connection()
            .query_row(
                "SELECT id FROM characters WHERE lower(nickname)=lower(?1) LIMIT 1",
                params![nick],
                |r| r.get::<_, i64>(0),
            )
            .optional()
            .ok()
            .flatten()
            .map(|v| v as u32)
    };
    (nick, id)
}

/// Карта ГВГ: тепловая сетка и треки игроков/драконов из `positions`.
/// Появление дракона имеет смысл только незадолго до первого удара.
fn sane_spawn(t: Option<f64>, start: f64) -> Option<f64> {
    // Сообщение о появлении относится к этому дракону только рядом с первым ударом.
    t.filter(|x| *x <= start + 5.0 && *x >= start - 300.0)
}

/// Победа имеет смысл только около последнего удара.
fn sane_win(t: Option<f64>, end: f64) -> Option<f64> {
    t.filter(|x| *x >= end - 5.0 && *x <= end + 60.0)
}

/// Окна драконов для карты/строений без полного пересчёта отчёта:
/// WID с большим числом потолочных ударов, время первого/последнего такого удара.
fn dragon_intervals(db: &Db, sid: i64, period: &str) -> Vec<MapInterval> {
    let conn = db.connection();
    let mut out: Vec<MapInterval> = Vec::new();
    let names: Vec<String> = conn
        .prepare("SELECT text FROM chat_messages WHERE session_id=?1 AND text LIKE '%появился в своем логове%' ORDER BY packet_offset")
        .ok()
        .and_then(|mut stmt| {
            stmt.query_map(params![sid], |r| r.get::<_, String>(0))
                .ok()
                .map(|rows| rows.flatten().map(|t| dragon_name(&t)).collect())
        })
        .unwrap_or_default();
    let mut stmt = match conn.prepare(
        "SELECT target,MIN(time),MAX(time) FROM damage_hits
         WHERE session_id=?1 AND damage=100000 AND (target & 2147483648)!=0 AND time IS NOT NULL
         GROUP BY target HAVING COUNT(*)>=20 ORDER BY MIN(time)",
    ) {
        Ok(s) => s,
        Err(_) => return out,
    };
    let rows = stmt.query_map(params![sid], |r| {
        Ok((
            r.get::<_, i64>(0)? as u32,
            r.get::<_, f64>(1)?,
            r.get::<_, f64>(2)?,
        ))
    });
    let Ok(rows) = rows else { return out };
    for (i, row) in rows.flatten().enumerate() {
        let (mob, first_cap, last_cap) = row;
        let start = first_cap - 3.0;
        if !in_period(start, period) {
            continue;
        }
        out.push(MapInterval {
            name: names.get(i).cloned().unwrap_or_default(),
            mob,
            start,
            end: last_cap + 3.0,
            spawn: None,
            win: None,
            side: None,
        });
    }
    out
}

/// Один ли это объект машины под двумя WID: пересекаются по времени
/// и стоят почти в одной точке (медиана ближайших точек < 40).
fn same_machine_track(a: &[[f64; 3]], b: &[[f64; 3]]) -> bool {
    if a.len() < 3 || b.len() < 3 {
        return false;
    }
    if b[0][0] > a[a.len() - 1][0] + 30.0 || a[0][0] > b[b.len() - 1][0] + 30.0 {
        return false;
    }
    let mut dists: Vec<f64> = Vec::new();
    for p in b.iter().take(80) {
        let idx = a.partition_point(|q| q[0] <= p[0]);
        let mut best = f64::INFINITY;
        for k in [idx.saturating_sub(1), idx.min(a.len() - 1)] {
            if (a[k][0] - p[0]).abs() <= 3.0 {
                best = best.min(((a[k][1] - p[1]).powi(2) + (a[k][2] - p[2]).powi(2)).sqrt());
            }
        }
        if best.is_finite() {
            dists.push(best);
        }
    }
    if dists.len() < 3 {
        return false;
    }
    dists.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
    dists[dists.len() / 2] < 40.0
}

pub fn map(db: &Db, session_path: &str, period: &str) -> Result<GvgMap, String> {
    let conn = db.connection();
    let sid: i64 = conn
        .query_row(
            "SELECT id FROM sessions WHERE path=?1",
            params![session_path],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("запись не в базе: {session_path}"))?;
    let (chars, _guilds, clan_map) = load_session_identity(db, sid);
    // Записывающий: ник из `ник.txt` рядом с записью, иначе из настроек.
    let (recorder_nick, recorder_id) = recorder_identity(db, session_path);
    // Машины: набор WID, основной водитель (по числу записей привязки)
    // и история водителей/HP для показа только реальных машин в момент времени.
    let mut machine_ids: HashSet<u32> = HashSet::new();
    let mut machine_votes: HashMap<u32, HashMap<u32, (String, String, usize)>> = HashMap::new();
    let mut machine_bind_series: BTreeMap<u32, Vec<(f64, u32)>> = BTreeMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT b.machine,b.player,COALESCE(c.nickname,''),b.time
                 FROM machine_binds b
                 LEFT JOIN characters c ON c.id=b.player
                 WHERE b.session_id=?1 AND b.player<>0
                 ORDER BY b.time",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![sid], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    r.get::<_, i64>(1)? as u32,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<f64>>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            let (machine, player, nick, time) = row;
            let guild = clan_map.get(&player).cloned().unwrap_or_default();
            machine_ids.insert(machine);
            if let Some(t) = time {
                let series = machine_bind_series.entry(machine).or_default();
                if series.last().map_or(true, |(lt, lp)| *lp != player || *lt < t) {
                    series.push((t, player));
                }
            }
            let e = machine_votes
                .entry(machine)
                .or_default()
                .entry(player)
                .or_insert((nick, guild, 0));
            e.2 += 1;
        }
    }
    let mut machine_hp_series: BTreeMap<u32, Vec<[f64; 2]>> = BTreeMap::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT structure,time,hp FROM structure_hp
         WHERE session_id=?1 AND time IS NOT NULL ORDER BY time",
    ) {
        if let Ok(rows) = stmt.query_map(params![sid], |r| {
            Ok((
                r.get::<_, i64>(0)? as u32,
                r.get::<_, f64>(1)?,
                r.get::<_, f64>(2)?,
            ))
        }) {
            for (machine, time, hp) in rows.flatten() {
                if machine_ids.contains(&machine) {
                    machine_hp_series
                        .entry(machine)
                        .or_default()
                        .push([time, hp]);
                }
            }
        }
    }
    // Обычная функция, а не замыкание: ниже `machine_votes` ещё сливается
    // при склейке машин-двойников, и замыкание держало бы заимствование.
    fn machine_label(
        votes: &HashMap<u32, HashMap<u32, (String, String, usize)>>,
        machine: u32,
    ) -> (String, String, u32) {
        votes
            .get(&machine)
            .and_then(|v| v.iter().max_by_key(|(_, x)| x.2))
            .map(|(player, x)| {
                let nick = if x.0.is_empty() {
                    format!("машина {machine:#x}")
                } else {
                    x.0.clone()
                };
                (nick, x.1.clone(), *player)
            })
            .unwrap_or_else(|| (format!("машина {machine:#x}"), String::new(), 0))
    }
    let mut machine_pts: BTreeMap<u32, Vec<[f64; 3]>> = BTreeMap::new();
    let (aliases, class_fallback, _guild_fallback) = load_identity_fallbacks(db);
    // Драконы определяют место боя: их позиции и позиции машин есть только
    // на поле ГВГ, в отличие от точек до входа в локацию и после выхода.
    let intervals = dragon_intervals(db, sid, period);
    let mut dragon_names: BTreeMap<u32, String> = BTreeMap::new();
    for i in &intervals {
        if i.mob != 0 {
            dragon_names.insert(i.mob, i.name.clone());
        }
    }
    let dragon_ids: BTreeSet<u32> = dragon_names.keys().copied().collect();
    let mut stmt = conn
        .prepare(
            "SELECT p.character_id,p.x,p.z,p.time,p.stream
             FROM positions p
             WHERE p.session_id=?1 AND p.time IS NOT NULL
             ORDER BY p.time",
        )
        .map_err(|e| e.to_string())?;
    let mut by_id: BTreeMap<u32, (String, String, Vec<[f64; 3]>)> = BTreeMap::new();
    let mut classes: BTreeMap<u32, String> = BTreeMap::new();
    let it = stmt
        .query_map(params![sid], |r| {
            Ok((
                r.get::<_, i64>(0)? as u32,
                r.get::<_, f64>(1)? as f32,
                r.get::<_, f64>(2)? as f32,
                r.get::<_, f64>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut total = 0usize;
    let mut all_hours: BTreeSet<u32> = BTreeSet::new();
    let mut anchor_hours: BTreeSet<u32> = BTreeSet::new();
    // Свои треки наблюдателей: в объединённой записи несколько соединений,
    // и у каждого свой персонаж, который может совпадать с recorder_id.
    let mut stream_first: BTreeMap<i64, (f64, u32)> = BTreeMap::new();
    let mut stream_pts: BTreeMap<(i64, u32), Vec<[f64; 3]>> = BTreeMap::new();
    let mut stream_ids: BTreeMap<i64, BTreeSet<u32>> = BTreeMap::new();
    let mut stream_names: BTreeMap<(i64, u32), (String, String)> = BTreeMap::new();
    let mut recorder_streams: BTreeSet<i64> = BTreeSet::new();
    for row in it {
        let (id, x, z, t, stream) = row.map_err(|e| e.to_string())?;
        let (nick, cls) = chars
            .get(&id)
            .map(|(n, c, _)| (n.clone(), c.clone()))
            .unwrap_or_default();
        let nick = if nick.is_empty() {
            aliases.get(&id).cloned().unwrap_or_default()
        } else {
            nick
        };
        let cls = if cls.is_empty() {
            class_fallback.get(&id).cloned().unwrap_or_default()
        } else {
            cls
        };
        let guild = clan_map.get(&id).cloned().unwrap_or_default();
        if stream > 0 && in_period(t, period) {
            stream_first.entry(stream).or_insert((t, id));
            stream_pts
                .entry((stream, id))
                .or_default()
                .push([t, x as f64, z as f64]);
            stream_ids.entry(stream).or_default().insert(id);
            stream_names
                .entry((stream, id))
                .or_insert_with(|| (nick.clone(), guild.clone()));
            if Some(id) == recorder_id {
                recorder_streams.insert(stream);
            }
        }
        if let Some(base) = period_base(t) {
            all_hours.insert(base);
            if dragon_ids.contains(&id) || machine_ids.contains(&id) {
                anchor_hours.insert(base);
            }
        }
        if !cls.is_empty() {
            classes.insert(id, cls);
        }
        if !in_period(t, period) {
            continue;
        }
        if machine_ids.contains(&id) {
            machine_pts.entry(id).or_default().push([t, x as f64, z as f64]);
            total += 1;
            continue;
        }
        total += 1;
        by_id
            .entry(id)
            .or_insert_with(|| (nick, guild, Vec::new()))
            .2
            .push([t, x as f64, z as f64]);
    }
    // Старые базы ещё без stream в positions: берём потоки прямо из CSV записи.
    if stream_first.is_empty() {
        let (a, b, c, d, e) =
            stream_positions_from_csv(session_path, recorder_id, &aliases, &clan_map);
        stream_first = a;
        stream_pts = b;
        stream_ids = c;
        stream_names = d;
        recorder_streams = e;
    }
    // CSV-фолбэк не знает периода: отсекаем его здесь.
    for pts in stream_pts.values_mut() {
        pts.retain(|p| in_period(p[0], period));
    }
    if by_id.is_empty() && machine_pts.is_empty() {
        return Ok(GvgMap {
            entry: None,
            min_x: 0.0,
            max_x: 1.0,
            min_z: 0.0,
            max_z: 1.0,
            heat: Vec::new(),
            tracks: Vec::new(),
            dragons: Vec::new(),
            machines: Vec::new(),
            deaths: Vec::new(),
            intervals: Vec::new(),
            players: 0,
            points: 0,
            recorder_id: None,
            recorder_nick: String::new(),
            self_tracks: Vec::new(),
            observers: Vec::new(),
            periods: Vec::new(),
            note: "в записи нет позиций за выбранный период".into(),
        });
    }
    let periods = (if anchor_hours.is_empty() {
        all_hours
    } else {
        anchor_hours
    })
    .into_iter()
    .map(|h| format!("{h:02}:00"))
    .collect::<Vec<_>>();
    let (min_x, max_x, min_z, max_z) =
        map_view(&by_id, &machine_pts, &dragon_ids, recorder_id);
    let in_view = |p: &[f64; 3]| {
        let (x, z) = (p[1] as f32, p[2] as f32);
        x >= min_x && x <= max_x && z >= min_z && z <= max_z
    };
    for (_, _, pts) in by_id.values_mut() {
        pts.retain(in_view);
    }
    by_id.retain(|_, (_, _, pts)| !pts.is_empty());
    for pts in machine_pts.values_mut() {
        pts.retain(in_view);
    }
    machine_pts.retain(|_, pts| !pts.is_empty());
    // Один и тот же объект машины иногда приходит под двумя WID (например,
    // корпус и башня танка). Склеиваем такие ID, иначе машина и её водитель
    // задваиваются на карте.
    {
        let ids: Vec<u32> = machine_pts.keys().copied().collect();
        let mut parent: HashMap<u32, u32> = ids.iter().map(|id| (*id, *id)).collect();
        fn root(parent: &mut HashMap<u32, u32>, id: u32) -> u32 {
            let p = parent[&id];
            if p == id {
                return id;
            }
            let r = root(parent, p);
            parent.insert(id, r);
            r
        }
        for i in 0..ids.len() {
            for j in (i + 1)..ids.len() {
                let (a, b) = (ids[i], ids[j]);
                let (ra, rb) = (root(&mut parent, a), root(&mut parent, b));
                if ra == rb || !same_machine_track(&machine_pts[&ra], &machine_pts[&rb]) {
                    continue;
                }
                // Оставляем ID с большим числом точек.
                let (keep, drop) = if machine_pts[&ra].len() >= machine_pts[&rb].len() {
                    (ra, rb)
                } else {
                    (rb, ra)
                };
                parent.insert(drop, keep);
            }
        }
        let pairs: Vec<(u32, u32)> = ids
            .iter()
            .filter_map(|id| {
                let r = root(&mut parent, *id);
                (r != *id).then_some((*id, r))
            })
            .collect();
        for (drop, keep) in pairs {
            if let Some(mut pts) = machine_pts.remove(&drop) {
                let dst = machine_pts.get_mut(&keep).unwrap();
                dst.append(&mut pts);
                dst.sort_by(|a, b| a[0].partial_cmp(&b[0]).unwrap_or(std::cmp::Ordering::Equal));
                dst.dedup_by(|a, b| {
                    (a[0] - b[0]).abs() <= 1.0
                        && ((a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt() <= 40.0
                });
            }
            if let Some(mut hp) = machine_hp_series.remove(&drop) {
                let dst = machine_hp_series.entry(keep).or_default();
                dst.append(&mut hp);
                dst.sort_by(|a, b| a[0].partial_cmp(&b[0]).unwrap_or(std::cmp::Ordering::Equal));
                dst.dedup_by(|a, b| (a[0] - b[0]).abs() <= 1.0 && a[1] == b[1]);
            }
            if let Some(mut binds) = machine_bind_series.remove(&drop) {
                let dst = machine_bind_series.entry(keep).or_default();
                dst.append(&mut binds);
                dst.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
                dst.dedup_by(|a, b| (a.0 - b.0).abs() <= 1.0 && a.1 == b.1);
            }
            if let Some(votes) = machine_votes.remove(&drop) {
                let dst = machine_votes.entry(keep).or_default();
                for (player, v) in votes {
                    let e = dst.entry(player).or_insert(v.clone());
                    e.2 += v.2;
                }
            }
        }
    }
    // Свои треки наблюдателей тоже только в зоне ГВГ.
    for pts in stream_pts.values_mut() {
        pts.retain(in_view);
    }
    stream_pts.retain(|_, pts| !pts.is_empty());
    let kept: usize = by_id.values().map(|(_, _, p)| p.len()).sum::<usize>()
        + machine_pts.values().map(Vec::len).sum::<usize>();
    let hidden = total.saturating_sub(kept);
    let span_x = (max_x - min_x).max(1.0);
    let span_z = (max_z - min_z).max(1.0);

    // Сетка 96×72: этого достаточно для тепловой карты и не грузит UI.
    let (gw, gh) = (96u16, 72u16);
    let mut heat: BTreeMap<(u16, u16), u32> = BTreeMap::new();
    for (_, _, pts) in by_id.values() {
        for p in pts {
            let gx = (((p[1] as f32 - min_x) / span_x) * (gw - 1) as f32).round() as u16;
            let gz = (((p[2] as f32 - min_z) / span_z) * (gh - 1) as f32).round() as u16;
            *heat.entry((gx, gz)).or_default() += 1;
        }
    }
    let heat = heat
        .into_iter()
        .map(|((x, z), n)| MapCell { x, z, n })
        .collect();

    let mut dragons = Vec::new();
    for (id, name) in &dragon_names {
        if let Some((_, _, pts)) = by_id.get(id) {
            dragons.push(MapTrack {
                id: *id,
                nick: name.clone(),
                class: String::new(),
                guild: String::new(),
                kind: "dragon".into(),
                stream: 0,
                owner: 0,
                points: downsample(pts),
                hp: Vec::new(),
                binds: Vec::new(),
            });
        }
    }

    let mut tracks = Vec::new();
    for (id, (nick, guild, pts)) in by_id {
        if dragon_ids.contains(&id) || is_nonplayer(id) {
            continue;
        }
        tracks.push(MapTrack {
            id,
            nick: if nick.is_empty() { format!("id {id}") } else { nick },
            class: classes.get(&id).cloned().unwrap_or_default(),
            guild,
            kind: "player".into(),
            stream: 0,
            owner: 0,
            points: downsample(&pts),
            hp: Vec::new(),
            binds: Vec::new(),
        });
    }
    // Сводка по соединениям: урон берём из уже размеченных потоков урона.
    let mut dmg_by_stream: BTreeMap<i64, (usize, u64)> = BTreeMap::new();
    if let Ok(mut st) = conn.prepare(
        "SELECT stream,COUNT(*),COALESCE(SUM(damage),0) FROM damage_hits
         WHERE session_id=?1 GROUP BY stream",
    ) {
        if let Ok(rows) = st.query_map(params![sid], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)? as usize,
                r.get::<_, i64>(2)? as u64,
            ))
        }) {
            for row in rows.flatten() {
                dmg_by_stream.insert(row.0, (row.1, row.2));
            }
        }
    }
    let mut self_tracks = Vec::new();
    let mut observers = Vec::new();
    let chat_by_stream = chat_counts_from_csv(session_path);
    for (stream, &(first_t, first_id)) in &stream_first {
        let wid = if recorder_streams.contains(stream) {
            recorder_id.unwrap_or(first_id)
        } else {
            first_id
        };
        let Some(pts) = stream_pts.get(&(*stream, wid)).cloned() else {
            continue;
        };
        let (nick, guild) = stream_names
            .get(&(*stream, wid))
            .cloned()
            .unwrap_or_default();
        let (hits, damage) = dmg_by_stream.get(stream).copied().unwrap_or((0, 0));
        let last_t = pts.last().map(|p| p[0]).unwrap_or(first_t);
        observers.push(MapObserver {
            stream: *stream,
            wid,
            nick: if nick.is_empty() {
                format!("id {wid}")
            } else {
                nick.clone()
            },
            guild,
            points: pts.len(),
            players: stream_ids.get(stream).map(|s| s.len()).unwrap_or(0),
            hits,
            damage,
            chat: chat_by_stream.get(stream).copied().unwrap_or(0),
            first: msk_time(first_t),
            last: msk_time(last_t),
        });
        self_tracks.push(MapTrack {
            id: wid,
            nick: if nick.is_empty() {
                format!("поток {stream}")
            } else {
                format!("поток {stream} · {nick}")
            },
            class: String::new(),
            guild: String::new(),
            kind: "self".into(),
            stream: *stream,
            owner: 0,
            points: downsample(&pts),
            hp: Vec::new(),
            binds: Vec::new(),
        });
    }
    let players = tracks.len();
    let dragon_count = dragons.len();
    tracks.sort_by(|a, b| a.nick.to_lowercase().cmp(&b.nick.to_lowercase()));
    let machines = machine_pts
        .into_iter()
        .map(|(id, pts)| {
            let (nick, guild, owner) = machine_label(&machine_votes, id);
            MapTrack {
                id,
                nick,
                class: String::new(),
                guild,
                kind: "machine".into(),
                stream: 0,
                owner,
                points: downsample(&pts),
                hp: machine_hp_series.remove(&id).unwrap_or_default(),
                binds: machine_bind_series.remove(&id).unwrap_or_default(),
            }
        })
        .collect::<Vec<_>>();
    let machine_count = machines.len();
    let entry = map_entry(&self_tracks, &tracks, &machines, &dragons);
    Ok(GvgMap {
        entry,
        min_x,
        max_x,
        min_z,
        max_z,
        heat,
        tracks,
        dragons,
        machines,
        deaths: deaths(db, &[session_path.to_string()], period)
            .map(|r| r.deaths)
            .unwrap_or_default(),
        intervals,
        players,
        points: kept,
        recorder_id,
        recorder_nick,
        self_tracks,
        observers,
        periods,
        note: format!(
            "В локации: {kept} точек; вне поля скрыто: {hidden}. Игроков: {players}; драконов: {dragon_count}; машин: {machine_count}.",
        ),
    })
}

/// Вход в локацию: первая точка своего трека наблюдателя, иначе самая
/// ранняя точка карты. От неё отсчитывается время ГВГ `00:00`.
fn map_entry(
    self_tracks: &[MapTrack],
    tracks: &[MapTrack],
    machines: &[MapTrack],
    dragons: &[MapTrack],
) -> Option<f64> {
    let first = |list: &[MapTrack]| {
        list.iter()
            .filter_map(|t| t.points.first().map(|p| p[0]))
            .fold(f64::INFINITY, f64::min)
    };
    let own = first(self_tracks);
    if own.is_finite() {
        return Some(own);
    }
    let any = first(tracks).min(first(machines)).min(first(dragons));
    any.is_finite().then_some(any)
}

/// Границы карты по драконам и машинам: позиции до входа в локацию и после
/// выхода не растягивают поле боя на километры.
fn map_view(
    by_id: &BTreeMap<u32, (String, String, Vec<[f64; 3]>)>,
    machine_pts: &BTreeMap<u32, Vec<[f64; 3]>>,
    dragon_ids: &BTreeSet<u32>,
    recorder_id: Option<u32>,
) -> (f32, f32, f32, f32) {
    const MARGIN: f32 = 300.0;
    let mut ax = Vec::new();
    let mut az = Vec::new();
    for id in dragon_ids {
        if let Some((_, _, pts)) = by_id.get(id) {
            for p in pts {
                ax.push(p[1] as f32);
                az.push(p[2] as f32);
            }
        }
    }
    if let Some(id) = recorder_id {
        if let Some((_, _, pts)) = by_id.get(&id) {
            for p in pts {
                ax.push(p[1] as f32);
                az.push(p[2] as f32);
            }
        }
    }
    for pts in machine_pts.values() {
        for p in pts {
            ax.push(p[1] as f32);
            az.push(p[2] as f32);
        }
    }
    if !ax.is_empty() {
        return (
            ax.iter().cloned().fold(f32::INFINITY, f32::min) - MARGIN,
            ax.iter().cloned().fold(f32::NEG_INFINITY, f32::max) + MARGIN,
            az.iter().cloned().fold(f32::INFINITY, f32::min) - MARGIN,
            az.iter().cloned().fold(f32::NEG_INFINITY, f32::max) + MARGIN,
        );
    }
    // Драконов и машин нет: берём центральные 98% точек, чтобы единичные
    // выбросы не превращали карту в точку.
    let mut xs: Vec<f32> = by_id
        .values()
        .flat_map(|(_, _, pts)| pts.iter().map(|p| p[1] as f32))
        .collect();
    let mut zs: Vec<f32> = by_id
        .values()
        .flat_map(|(_, _, pts)| pts.iter().map(|p| p[2] as f32))
        .collect();
    xs.sort_by(f32::total_cmp);
    zs.sort_by(f32::total_cmp);
    let pick = |v: &[f32], q: f32| -> f32 {
        if v.is_empty() {
            0.0
        } else {
            v[((v.len() - 1) as f32 * q) as usize]
        }
    };
    let min_x = pick(&xs, 0.01) - 100.0;
    let max_x = pick(&xs, 0.99) + 100.0;
    let min_z = pick(&zs, 0.01) - 100.0;
    let max_z = pick(&zs, 0.99) + 100.0;
    (min_x, max_x.max(min_x + 1.0), min_z, max_z.max(min_z + 1.0))
}

#[derive(Clone, Debug, Serialize)]
pub struct StructurePoint {
    pub t: f64,
    pub v: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct StructureSeries {
    pub key: u32,
    pub label: String,
    pub color: String,
    pub points: Vec<StructurePoint>,
}



#[derive(Clone, Debug, Serialize)]
pub struct MachineUsage {
    pub player: u32,
    pub nick: String,
    pub guild: String,
    pub start: f64,
    pub end: f64,
    pub target: u32,
    pub kind: String,
    pub max_hp: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct MachineOwner {
    pub machine: u32,
    pub player: u32,
    pub nick: String,
    pub guild: String,
    /// Тип машины по стороне: осадная машина атакующих или защитников.
    pub kind: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct MachineLoss {
    pub t: f64,
    pub side: String,
    pub count: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct MachineControlView {
    pub t: f64,
    pub player: u32,
    pub nick: String,
    pub guild: String,
    pub machine: u32,
    pub item: u32,
    pub cooldown: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct MachineTotal {
    pub player: u32,
    pub nick: String,
    pub guild: String,
    pub seconds: f64,
    pub windows: usize,
    pub kind: String,
}

/// Удары по строениям: кто, сколько раз и когда.
#[derive(Clone, Debug, Serialize)]
pub struct StructureAttackView {
    pub attacker: u32,
    pub nick: String,
    pub guild: String,
    pub structure: u32,
    pub hits: u32,
    pub first: f64,
    pub last: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct StructuresReport {
    pub series: Vec<StructureSeries>,
    /// HP отдельных башен и кристаллов для карты (0x1954d..0x1955c).
    pub map_series: Vec<StructureSeries>,
    pub usage: Vec<MachineUsage>,
    pub machines: Vec<MachineOwner>,
    pub controls: Vec<MachineControlView>,
    pub losses: Vec<MachineLoss>,
    /// Часы ГВГ, по которым есть данные: только они показываются в переключателе.
    pub periods: Vec<String>,
    /// Промежутки появления/убийства драконов.
    pub intervals: Vec<MapInterval>,
    /// Итоги владения машинами по игрокам.
    pub machine_totals: Vec<MachineTotal>,
    /// Удары по строениям (маркер 22 0b 0a f4), сгруппированные по атакующему и строению.
    pub attacks: Vec<StructureAttackView>,
    pub note: String,
}

fn structure_label(key: u32) -> Option<(&'static str, &'static str, bool)> {
    // (подпись, цвет, показывать нули)
    match key {
        0x1955f => Some(("Красные: HP строений", "#f05a60", false)),
        0x19560 => Some(("Синие: HP строений", "#6aa0f0", false)),
        _ => None,
    }
}

fn map_structure_label(key: u32) -> Option<(&'static str, &'static str)> {
    match key {
        0x1954d..=0x19552 => Some(("Красные: башня", "#f05a60")),
        0x19553..=0x19558 => Some(("Синие: башня", "#6aa0f0")),
        0x1955b => Some(("Красные: кристалл", "#f05a60")),
        0x1955c => Some(("Синие: кристалл", "#6aa0f0")),
        _ => None,
    }
}

/// История HP башен/кристаллов по глобальным переменным ГВГ.
pub fn structures(db: &Db, session_path: &str, period: &str) -> Result<StructuresReport, String> {
    let conn = db.connection();
    let sid: i64 = conn
        .query_row(
            "SELECT id FROM sessions WHERE path=?1",
            params![session_path],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("запись не в базе: {session_path}"))?;
    let intervals = dragon_intervals(db, sid, period);
    let mut stmt = conn
        .prepare(
            "SELECT key,value,time FROM structures
             WHERE session_id=?1 AND time IS NOT NULL ORDER BY time,\"packet_offset\"",
        )
        .map_err(|e| e.to_string())?;
    let it = stmt
        .query_map(params![sid], |r| {
            Ok((
                r.get::<_, i64>(0)? as u32,
                r.get::<_, i64>(1)? as u32,
                r.get::<_, f64>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut map: BTreeMap<u32, Vec<StructurePoint>> = BTreeMap::new();
    let mut map_raw: BTreeMap<u32, Vec<StructurePoint>> = BTreeMap::new();
    let mut periods: BTreeSet<u32> = BTreeSet::new();
    for row in it {
        let (key, value, time) = row.map_err(|e| e.to_string())?;
        let total = structure_label(key);
        let on_map = map_structure_label(key);
        let keep_zero = match total {
            Some((_, _, keep)) => keep,
            None if on_map.is_some() => true,
            None => continue,
        };
        if let Some(base) = period_base(time) {
            periods.insert(base);
        }
        if value == 0 && !keep_zero {
            continue;
        }
        if !in_period(time, period) {
            continue;
        }
        let list = if total.is_some() {
            map.entry(key).or_default()
        } else {
            map_raw.entry(key).or_default()
        };
        if list.last().map(|p| p.v == value).unwrap_or(false) {
            continue;
        }
        list.push(StructurePoint { t: time, v: value });
    }
    let series = map
        .into_iter()
        .filter_map(|(key, points)| {
            let (label, color, _) = structure_label(key)?;
            Some(StructureSeries {
                key,
                label: label.to_string(),
                color: color.to_string(),
                points,
            })
        })
        .collect::<Vec<_>>();
    let map_series = map_raw
        .into_iter()
        .filter_map(|(key, points)| {
            let (label, color) = map_structure_label(key)?;
            Some(StructureSeries {
                key,
                label: label.to_string(),
                color: color.to_string(),
                points,
            })
        })
        .collect::<Vec<_>>();

    let (chars, _guilds_map, clan_map) = load_session_identity(db, sid);
    // Удары по строениям: агрегируем по «атакующий + строение».
    let mut attacks: Vec<StructureAttackView> = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT attacker,structure,time FROM structure_attacks
                 WHERE session_id=?1 AND time IS NOT NULL ORDER BY time",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![sid], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    r.get::<_, i64>(1)? as u32,
                    r.get::<_, f64>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for (attacker, structure, time) in it.flatten() {
            if attacker == 0
                || attacker == u32::MAX
                || (is_nonplayer(attacker) && !chars.contains_key(&attacker))
                || !in_period(time, period)
            {
                continue;
            }
            if let Some(e) = attacks
                .iter_mut()
                .find(|e| e.attacker == attacker && e.structure == structure)
            {
                e.hits += 1;
                e.first = e.first.min(time);
                e.last = e.last.max(time);
                continue;
            }
            let nick = chars
                .get(&attacker)
                .map(|(n, _, _)| n.clone())
                .unwrap_or_else(|| format!("id {attacker}"));
            attacks.push(StructureAttackView {
                attacker,
                nick,
                guild: clan_map.get(&attacker).cloned().unwrap_or_default(),
                structure,
                hits: 1,
                first: time,
                last: time,
            });
        }
    }
    attacks.sort_by(|a, b| b.hits.cmp(&a.hits).then_with(|| a.nick.cmp(&b.nick)));
    let mut dragon_ids: HashSet<u32> = HashSet::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT target FROM damage_hits WHERE session_id=?1 AND damage=100000",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![sid], |r| Ok(r.get::<_, i64>(0)? as u32))
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            dragon_ids.insert(row);
        }
    }
    let mut max_hp: HashMap<u32, u64> = HashMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT structure,MAX(hp) FROM structure_hp
                 WHERE session_id=?1 GROUP BY structure",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![sid], |r| {
                Ok((r.get::<_, i64>(0)? as u32, r.get::<_, i64>(1)? as u64))
            })
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            max_hp.insert(row.0, row.1);
        }
    }
    // Время «в машине»: цель игрока — строение. Соседние записи с той же
    // целью в пределах 30 секунд считаем одним непрерывным использованием.
    let mut usage: Vec<MachineUsage>;
    {
        let kind_of = |target: u32| -> Option<(u64, &'static str)> {
            let in_hp = max_hp.get(&target).copied();
            let looks_structure = matches!(target >> 20, 0x87f | 0xa7f)
                && !chars.contains_key(&target)
                && !dragon_ids.contains(&target);
            if in_hp.is_none() && !looks_structure {
                return None;
            }
            let hp = in_hp.unwrap_or(0);
            let kind = if hp >= 300_000_000 {
                "кристалл"
            } else if hp >= 50_000_000 {
                "башня"
            } else {
                "строение"
            };
            Some((hp, kind))
        };
        let mut stmt = conn
            .prepare(
                "SELECT player,target,time FROM structure_targets
                 WHERE session_id=?1 AND time IS NOT NULL ORDER BY time",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![sid], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    r.get::<_, i64>(1)? as u32,
                    r.get::<_, f64>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        struct Cur {
            target: u32,
            hp: u64,
            kind: &'static str,
            start: f64,
            end: f64,
        }
        let mut current: HashMap<u32, Cur> = HashMap::new();
        let push = |player: u32, cur: &Cur, out: &mut Vec<(u32, MachineUsage)>| {
            let nick = chars
                .get(&player)
                .map(|(n, _, _)| n.clone())
                .unwrap_or_else(|| format!("id {player}"));
            out.push((
                player,
                MachineUsage {
                    player,
                    nick,
                    guild: clan_map.get(&player).cloned().unwrap_or_default(),
                    start: cur.start,
                    end: cur.end,
                    target: cur.target,
                    kind: cur.kind.to_string(),
                    max_hp: cur.hp,
                },
            ));
        };
        let mut done: Vec<(u32, MachineUsage)> = Vec::new();
        for row in rows.flatten() {
            let (player, target, time) = row;
            if !chars.contains_key(&player) {
                continue;
            }
            let Some((hp, kind)) = kind_of(target) else {
                if let Some(cur) = current.remove(&player) {
                    if in_period(cur.start, period) {
                        push(player, &cur, &mut done);
                    }
                }
                continue;
            };
            if let Some(cur) = current.get_mut(&player) {
                if cur.target == target && time - cur.end <= 30.0 {
                    cur.end = time;
                    continue;
                }
            }
            if let Some(cur) = current.insert(
                player,
                Cur {
                    target,
                    hp,
                    kind,
                    start: time,
                    end: time,
                },
            ) {
                if in_period(cur.start, period) {
                    push(player, &cur, &mut done);
                }
            }
        }
        for (player, cur) in current {
            if in_period(cur.start, period) {
                push(player, &cur, &mut done);
            }
        }
        usage = done.into_iter().map(|(_, u)| u).collect();
        usage.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
        usage.truncate(500);
    }

    // Владение машиной: прямой маркер «WID машины + WID игрока».
    let mut machines = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT machine,player,time FROM machine_binds
                 WHERE session_id=?1 AND time IS NOT NULL ORDER BY time",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![sid], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    r.get::<_, i64>(1)? as u32,
                    r.get::<_, f64>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        struct Cur {
            machine: u32,
            start: f64,
            end: f64,
        }
        let mut current: HashMap<u32, Cur> = HashMap::new();
        let mut spans: Vec<(u32, u32, f64, f64)> = Vec::new();
        for row in rows.flatten() {
            let (machine, player, time) = row;
            if !chars.contains_key(&player) {
                continue;
            }
            if let Some(cur) = current.get_mut(&player) {
                if cur.machine == machine && time - cur.end <= 30.0 {
                    cur.end = time;
                    continue;
                }
            }
            if let Some(cur) = current.insert(
                player,
                Cur {
                    machine,
                    start: time,
                    end: time,
                },
            ) {
                spans.push((cur.machine, player, cur.start, cur.end));
            }
        }
        for (player, cur) in current {
            spans.push((cur.machine, player, cur.start, cur.end));
        }
        for (machine, player, start, end) in spans {
            if !in_period(start, period) {
                continue;
            }
            let nick = chars
                .get(&player)
                .map(|(n, _, _)| n.clone())
                .unwrap_or_else(|| format!("id {player}"));
            let guild = clan_map.get(&player).cloned().unwrap_or_default();
            let kind = if guild == OUR_CLAN {
                "осадная машина защитников".to_string()
            } else if guild == ENEMY_CLAN {
                "осадная машина атакующих".to_string()
            } else {
                "осадная машина".to_string()
            };
            machines.push(MachineOwner {
                machine,
                player,
                nick,
                guild,
                kind,
                start,
                end,
            });
        }
        machines.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
        machines = merge_machine_owners(machines);
        machines.truncate(500);
    }

    // Уничтожение машин по системному чату. Время чата относительное —
    // переводим в абсолютное по started_at записи.
    let mut losses: Vec<MachineLoss>;
    {
        let started_at: f64 = conn
            .query_row(
                "SELECT started_at FROM sessions WHERE id=?1",
                params![sid],
                |r| r.get::<_, Option<f64>>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .flatten()
            .unwrap_or(0.0);
        let mut stmt = conn
            .prepare(
                "SELECT ts,text FROM chat_messages
                 WHERE session_id=?1 AND text LIKE '%Осадная машина%разрушена%'",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![sid], |r| {
                Ok((r.get::<_, Option<String>>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut grouped: BTreeMap<(String, i64), (f64, u32)> = BTreeMap::new();
        for row in rows.flatten() {
            let (ts, text) = row;
            let Some(rel) = ts.and_then(|s| s.parse::<f64>().ok()) else {
                continue;
            };
            let t = if rel > 1_000_000_000.0 {
                rel
            } else {
                started_at + rel
            };
            if !in_period(t, period) {
                continue;
            }
            let side = if text.contains("атакующих") {
                "атакующих"
            } else if text.contains("защитников") {
                "защитников"
            } else {
                continue;
            };
            let key = (side.to_string(), (t * 1000.0).round() as i64);
            let e = grouped.entry(key).or_insert((t, 0));
            e.1 += 1;
        }
        losses = grouped
            .into_iter()
            .map(|((side, _), (t, count))| MachineLoss { t, side, count })
            .collect();
    }
    losses.sort_by(|a, b| a.t.partial_cmp(&b.t).unwrap_or(std::cmp::Ordering::Equal));

    let mut controls = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT player,machine,item,cooldown,time FROM machine_controls
                 WHERE session_id=?1 AND time IS NOT NULL ORDER BY time",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![sid], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    r.get::<_, i64>(1)? as u32,
                    r.get::<_, i64>(2)? as u32,
                    r.get::<_, i64>(3)? as u32,
                    r.get::<_, f64>(4)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            let (player, machine, item, cooldown, t) = row;
            if !in_period(t, period) {
                continue;
            }
            let nick = chars
                .get(&player)
                .map(|(n, _, _)| n.clone())
                .unwrap_or_else(|| format!("id {player}"));
            controls.push(MachineControlView {
                t,
                player,
                nick,
                guild: clan_map.get(&player).cloned().unwrap_or_default(),
                machine,
                item,
                cooldown,
            });
        }
    }
    controls.sort_by(|a, b| a.t.partial_cmp(&b.t).unwrap_or(std::cmp::Ordering::Equal));
    controls.truncate(500);

    // Итоги владения: сумма окон привязки каждого игрока.
    let machine_totals = machine_totals(&machines);
    let periods = periods
        .into_iter()
        .map(|h| format!("{h:02}:00"))
        .collect::<Vec<_>>();

    Ok(StructuresReport {
        note: if series.is_empty() {
            "в записи нет обновлений HP строений".to_string()
        } else {
            "HP строений по 0x195xx; машины и удары по строениям — по маркеру 22 0b 0a f4 00."
                .to_string()
        },
        series,
        map_series,
        usage,
        machines,
        controls,
        losses,
        periods,
        intervals,
        machine_totals,
        attacks,
    })
}

/// Карта ГВГ по нескольким записям: позиции разных клиентов сливаются,
/// одинаковые точки по игроку и времени не задваиваются.
pub fn map_many(db: &Db, sessions: &[String], period: &str) -> Result<GvgMap, String> {
    let pruned = prune_covered_sessions(db, sessions);
    let mut maps = Vec::new();
    for s in &pruned {
        if s.trim().is_empty() {
            continue;
        }
        if let Ok(m) = map(db, s, period) {
            maps.push(m);
        }
    }
    if maps.len() == 1 {
        return Ok(maps.remove(0));
    }
    if maps.is_empty() {
        return Ok(GvgMap {
            entry: None,
            min_x: 0.0,
            max_x: 1.0,
            min_z: 0.0,
            max_z: 1.0,
            heat: Vec::new(),
            tracks: Vec::new(),
            dragons: Vec::new(),
            machines: Vec::new(),
            deaths: Vec::new(),
            intervals: Vec::new(),
            players: 0,
            points: 0,
            recorder_id: None,
            recorder_nick: String::new(),
            self_tracks: Vec::new(),
            observers: Vec::new(),
            periods: Vec::new(),
            note: "в выбранных записях нет позиций".into(),
        });
    }
    let mut min_x = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut min_z = f32::INFINITY;
    let mut max_z = f32::NEG_INFINITY;
    let mut periods: BTreeSet<String> = BTreeSet::new();
    let mut intervals: Vec<MapInterval> = Vec::new();
    let mut tracks: BTreeMap<u32, MapTrack> = BTreeMap::new();
    let mut dragons: BTreeMap<u32, MapTrack> = BTreeMap::new();
    let mut machines: BTreeMap<u32, MapTrack> = BTreeMap::new();
    let mut self_tracks: BTreeMap<(i64, u32), MapTrack> = BTreeMap::new();
    let mut observers: BTreeMap<i64, MapObserver> = BTreeMap::new();
    let mut heat: BTreeMap<(u16, u16), u32> = BTreeMap::new();
    let mut recorder_id: Option<u32> = None;
    let mut recorder_nick = String::new();
    let merge_track = |dst: &mut MapTrack, src: MapTrack| {
        let mut pts: BTreeMap<i64, [f64; 3]> = dst
            .points
            .iter()
            .map(|p| ((p[0] * 2.0).round() as i64, *p))
            .collect();
        for p in src.points {
            pts.entry((p[0] * 2.0).round() as i64).or_insert(p);
        }
        dst.points = pts.into_values().collect();
        if dst.nick.is_empty() {
            dst.nick = src.nick;
        }
        if dst.class.is_empty() {
            dst.class = src.class;
        }
        if dst.guild.is_empty() {
            dst.guild = src.guild;
        }
        if dst.owner == 0 {
            dst.owner = src.owner;
        }
        if !src.hp.is_empty() {
            let mut hp: BTreeMap<i64, [f64; 2]> = dst
                .hp
                .iter()
                .map(|p| ((p[0] * 2.0).round() as i64, *p))
                .collect();
            for p in src.hp {
                hp.entry((p[0] * 2.0).round() as i64).or_insert(p);
            }
            dst.hp = hp.into_values().collect();
        }
        if !src.binds.is_empty() {
            let mut binds: BTreeMap<(i64, u32), (f64, u32)> = dst
                .binds
                .iter()
                .map(|b| (((b.0 * 2.0).round() as i64, b.1), *b))
                .collect();
            for b in src.binds {
                binds
                    .entry(((b.0 * 2.0).round() as i64, b.1))
                    .or_insert(b);
            }
            dst.binds = binds.into_values().collect();
            dst.binds
                .sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        }
    };
    for m in maps {
        if recorder_id.is_none() {
            recorder_id = m.recorder_id;
        }
        if recorder_nick.is_empty() {
            recorder_nick = m.recorder_nick.clone();
        }
        min_x = min_x.min(m.min_x);
        max_x = max_x.max(m.max_x);
        min_z = min_z.min(m.min_z);
        max_z = max_z.max(m.max_z);
        periods.extend(m.periods);
        for i in m.intervals {
            let a = i.spawn.unwrap_or(i.start);
            let b = i.win.unwrap_or(i.end);
            let merge = intervals.iter_mut().find(|e| {
                let same =
                    (i.mob != 0 && e.mob == i.mob) || (!i.name.is_empty() && e.name.eq_ignore_ascii_case(&i.name));
                if !same {
                    return false;
                }
                let ea = e.spawn.unwrap_or(e.start);
                let eb = e.win.unwrap_or(e.end);
                (a - ea).abs() <= 120.0
                    || (b - eb).abs() <= 120.0
                    || (a <= eb + 60.0 && ea <= b + 60.0)
            });
            if let Some(e) = merge {
                e.start = e.start.min(i.start);
                e.end = e.end.max(i.end);
                e.spawn = match (e.spawn, i.spawn) {
                    (Some(x), Some(y)) => Some(x.min(y)),
                    (x, y) => x.or(y),
                };
                e.win = match (e.win, i.win) {
                    (Some(x), Some(y)) => Some(x.max(y)),
                    (x, y) => x.or(y),
                };
                if e.side.is_none() {
                    e.side = i.side;
                }
            } else {
                intervals.push(i);
            }
        }
        for t in m.tracks {
            match tracks.get_mut(&t.id) {
                Some(dst) => merge_track(dst, t),
                None => {
                    tracks.insert(t.id, t);
                }
            }
        }
        for t in m.self_tracks {
            let key = (t.stream, t.id);
            match self_tracks.get_mut(&key) {
                Some(dst) => merge_track(dst, t),
                None => {
                    self_tracks.insert(key, t);
                }
            }
        }
        for o in m.observers {
            observers.entry(o.stream).or_insert(o);
        }
        for t in m.dragons {
            match dragons.get_mut(&t.id) {
                Some(dst) => merge_track(dst, t),
                None => {
                    dragons.insert(t.id, t);
                }
            }
        }
        for t in m.machines {
            match machines.get_mut(&t.id) {
                Some(dst) => merge_track(dst, t),
                None => {
                    machines.insert(t.id, t);
                }
            }
        }
        for c in m.heat {
            *heat.entry((c.x, c.z)).or_default() += c.n;
        }
    }
    let mut tracks = tracks.into_values().collect::<Vec<_>>();
    tracks.sort_by(|a, b| a.nick.to_lowercase().cmp(&b.nick.to_lowercase()));
    let points = tracks.iter().map(|t| t.points.len()).sum::<usize>()
        + machines.values().map(|t| t.points.len()).sum::<usize>();
    let self_track_list: Vec<MapTrack> = self_tracks.into_values().collect();
    let dragon_list: Vec<MapTrack> = dragons.into_values().collect();
    let machine_list: Vec<MapTrack> = machines.into_values().collect();
    let entry = map_entry(&self_track_list, &tracks, &machine_list, &dragon_list);
    Ok(GvgMap {
        entry,
        min_x,
        max_x,
        min_z,
        max_z,
        heat: heat
            .into_iter()
            .map(|((x, z), n)| MapCell { x, z, n })
            .collect(),
        players: tracks.len(),
        tracks,
        dragons: dragon_list,
        machines: machine_list,
        deaths: deaths(db, sessions, period)
            .map(|r| r.deaths)
            .unwrap_or_default(),
        intervals: {
            intervals.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
            intervals
        },
        points,
        recorder_id,
        recorder_nick,
        self_tracks: self_track_list,
        observers: observers.into_values().collect(),
        periods: periods.into_iter().collect(),
        note: format!("объединено записей: {}", sessions.len()),
    })
}

/// Объединённый отчёт по строениям из нескольких записей.
pub fn structures_many(
    db: &Db,
    sessions: &[String],
    period: &str,
) -> Result<StructuresReport, String> {
    let mut reports = Vec::new();
    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut seen_prints: HashSet<u64> = HashSet::new();
    let pruned = prune_covered_sessions(db, sessions);
    for s in &pruned {
        if s.trim().is_empty() {
            continue;
        }
        if !seen_paths.insert(s.clone()) {
            continue;
        }
        if let Some(fp) = session_fingerprint(s) {
            if !seen_prints.insert(fp) {
                continue;
            }
        }
        if let Ok(r) = structures(db, s, period) {
            reports.push(r);
        }
    }
    if reports.is_empty() {
        return Ok(StructuresReport {
            series: Vec::new(),
            map_series: Vec::new(),
            usage: Vec::new(),
            machines: Vec::new(),
            controls: Vec::new(),
            losses: Vec::new(),
            periods: Vec::new(),
            intervals: Vec::new(),
            machine_totals: Vec::new(),
            attacks: Vec::new(),
            note: "в выбранных записях нет данных по строениям".into(),
        });
    }
    let mut series: BTreeMap<u32, BTreeMap<i64, StructurePoint>> = BTreeMap::new();
    let mut map_series: BTreeMap<u32, BTreeMap<i64, StructurePoint>> = BTreeMap::new();
    let mut periods: BTreeSet<String> = BTreeSet::new();
    let mut intervals: BTreeMap<(String, u32, i64, i64), MapInterval> = BTreeMap::new();
    let mut machine_spans: Vec<MachineOwner> = Vec::new();
    let mut controls: Vec<MachineControlView> = Vec::new();
    let mut losses: BTreeMap<String, MachineLoss> = BTreeMap::new();
    let mut attacks: Vec<StructureAttackView> = Vec::new();
    for r in reports {
        periods.extend(r.periods);
        for s in r.series {
            let e = series.entry(s.key).or_default();
            for p in s.points {
                e.insert((p.t * 2.0).round() as i64, p);
            }
        }
        for s in r.map_series {
            let e = map_series.entry(s.key).or_default();
            for p in s.points {
                e.insert((p.t * 2.0).round() as i64, p);
            }
        }
        for i in r.intervals {
            let key = (
                i.name.clone(),
                i.mob,
                (i.spawn.unwrap_or(i.start) * 2.0).round() as i64,
                (i.win.unwrap_or(i.end) * 2.0).round() as i64,
            );
            intervals.entry(key).or_insert(i);
        }
        for m in r.machines {
            machine_spans.push(m);
        }
        for c in r.controls {
            // Одна и та же команда из разных записей: время может отличаться
            // на пару секунд из-за часов отправителей, поэтому сводим с допуском.
            if let Some(e) = controls.iter_mut().find(|e| {
                e.machine == c.machine
                    && e.player == c.player
                    && e.item == c.item
                    && (e.t - c.t).abs() <= 3.0
            }) {
                if e.nick.is_empty() {
                    e.nick = c.nick;
                }
                if e.guild.is_empty() {
                    e.guild = c.guild;
                }
                if c.t < e.t {
                    e.t = c.t;
                }
                continue;
            }
            controls.push(c);
        }
        for l in r.losses {
            let key = format!("{}|{}", l.side, l.t.round() as i64);
            let e = losses.entry(key).or_insert(l.clone());
            e.count = e.count.max(l.count);
        }
        for a in r.attacks {
            if let Some(e) = attacks
                .iter_mut()
                .find(|e| e.attacker == a.attacker && e.structure == a.structure)
            {
                // Одни и те же удары из разных записей не складываем.
                e.hits = e.hits.max(a.hits);
                e.first = e.first.min(a.first);
                e.last = e.last.max(a.last);
            } else {
                attacks.push(a);
            }
        }
    }
    let series = series
        .into_iter()
        .filter_map(|(key, pts)| {
            let (label, color, _) = structure_label(key)?;
            Some(StructureSeries {
                key,
                label: label.to_string(),
                color: color.to_string(),
                points: pts.into_values().collect(),
            })
        })
        .collect::<Vec<_>>();
    let map_series = map_series
        .into_iter()
        .filter_map(|(key, pts)| {
            let (label, color) = map_structure_label(key)?;
            Some(StructureSeries {
                key,
                label: label.to_string(),
                color: color.to_string(),
                points: pts.into_values().collect(),
            })
        })
        .collect::<Vec<_>>();
    let machines = merge_machine_owners(machine_spans);
    let mut machine_totals = machine_totals(&machines);
    machine_totals.sort_by(|a, b| b.seconds.partial_cmp(&a.seconds).unwrap_or(std::cmp::Ordering::Equal));
    controls.sort_by(|a, b| a.t.partial_cmp(&b.t).unwrap_or(std::cmp::Ordering::Equal));
    Ok(StructuresReport {
        series,
        map_series,
        usage: Vec::new(),
        machines,
        controls,
        losses: losses.into_values().collect(),
        periods: periods.into_iter().collect(),
        intervals: intervals.into_values().collect(),
        machine_totals,
        attacks,
        note: format!("объединено записей: {}", sessions.len()),
    })
}

/// Объединённая сводка по игрокам без задвоений ударов из разных записей.
pub fn players_many(
    db: &Db,
    sessions: &[String],
    period: &str,
) -> Result<PlayersReport, String> {
    let rows = resolve_gvg_sessions(db, sessions)?;
    if rows.is_empty() {
        return Ok(PlayersReport {
            periods: Vec::new(),
            players: Vec::new(),
            note: format!("объединено записей: {}", sessions.len()),
        });
    }
    let (mut chars, guilds) = load_chars_guilds(db)?;
    {
        let conn = db.connection();
        add_pets_for_rows(&conn, &rows, &mut chars);
    }
    let (aliases, class_fallback, _) = load_identity_fallbacks(db);
    let (session_maps, clan_map) = merged_clan_maps(db, &rows, &chars, &guilds);
    let merged_hits = load_merged_hits(db, &rows, &session_maps, None)?;
    let merged_heals = load_merged_heals(db, &rows, None)?;
    let info = |id: u32| -> (String, String, String) {
        let (mut nick, mut class, _) = chars.get(&id).cloned().unwrap_or_default();
        if nick.is_empty() {
            nick = aliases.get(&id).cloned().unwrap_or_default();
        }
        if class.is_empty() {
            class = class_fallback.get(&id).cloned().unwrap_or_default();
        }
        let guild = clan_map.get(&id).cloned().unwrap_or_default();
        (nick, class, guild)
    };
    let machines: HashMap<u32, (f64, usize)> = merged_machine_totals(db, &rows, period, &chars)
        .into_iter()
        .map(|(id, (sec, n))| (id, (sec, n as usize)))
        .collect();
    let mut periods: BTreeSet<u32> = BTreeSet::new();
    let mut acc: HashMap<u32, (u64, u64)> = HashMap::new();
    let mut script_acc: HashMap<u32, u64> = HashMap::new();
    let mut heal_acc: HashMap<u32, (u64, u64)> = HashMap::new();
    for h in merged_hits {
        let Some(time) = h.time else { continue };
        let owner_att = h.attacker;
        let att = hit_actor(&h);
        let tgt = h.target;
        let damage = h.damage;
        if is_nonplayer(owner_att) || is_nonplayer(tgt) {
            continue;
        }
        if !matches!(
            clan_map.get(&owner_att).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) || !matches!(
            clan_map.get(&tgt).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) {
            continue;
        }
        if let Some(base) = period_base(time) {
            periods.insert(base);
        }
        if !in_period(time, period) {
            continue;
        }
        if att != 0 {
            acc.entry(att).or_default().0 += damage;
        }
        if tgt != 0 {
            acc.entry(tgt).or_default().1 += damage;
        }
        if h.script && att != 0 {
            *script_acc.entry(att).or_default() += damage;
        }
    }
    for h in merged_heals {
        let Some(time) = h.time else { continue };
        let healer = h.actor();
        let tgt = h.target;
        let amount = h.amount;
        if !matches!(
            clan_map.get(&h.healer).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) || !matches!(
            clan_map.get(&tgt).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) {
            continue;
        }
        if let Some(base) = period_base(time) {
            periods.insert(base);
        }
        if !in_period(time, period) {
            continue;
        }
        heal_acc.entry(healer).or_default().0 += amount;
        heal_acc.entry(tgt).or_default().1 += amount;
    }
    let mut ids: BTreeSet<u32> = acc.keys().copied().collect();
    ids.extend(heal_acc.keys().copied());
    ids.extend(machines.keys().copied());
    let death_report = deaths(db, sessions, period).unwrap_or_default();
    let kills_by: HashMap<u32, u32> = death_report
        .players
        .iter()
        .map(|p| (p.id, p.kills as u32))
        .collect();
    let deaths_by: HashMap<u32, u32> = death_report
        .players
        .iter()
        .map(|p| (p.id, p.deaths as u32))
        .collect();
    let mut players = Vec::new();
    for id in ids {
        if !matches!(
            clan_map.get(&id).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) {
            continue;
        }
        let (nick, class, guild) = info(id);
        let (out, inc) = acc.get(&id).copied().unwrap_or_default();
        let (heal_out, heal_in) = heal_acc.get(&id).copied().unwrap_or_default();
        let (seconds, windows) = machines.get(&id).copied().unwrap_or_default();
        players.push(PlayerSummary {
            id,
            nick: if nick.is_empty() { format!("id {id}") } else { nick },
            class,
            guild,
            damage_out: out,
            damage_in: inc,
            script_damage: script_acc.get(&id).copied().unwrap_or(0),
            heal_out,
            heal_in,
            kills: kills_by.get(&id).copied().unwrap_or(0),
            deaths: deaths_by.get(&id).copied().unwrap_or(0),
            machine_seconds: seconds,
            machine_windows: windows,
        });
    }
    players.sort_by(|a, b| b.damage_out.cmp(&a.damage_out).then(b.heal_out.cmp(&a.heal_out)));
    Ok(PlayersReport {
        periods: periods
            .into_iter()
            .map(|h| format!("{h:02}:00"))
            .collect(),
        players,
        note: format!(
            "Объединено записей: {}. Дубли ударов из разных записей и потоков сведены; питомцы и призывы с известным владельцем показаны отдельными строками «Вид (владелец)» и наследуют сторону владельца, без владельца исключены. Лечение — из команды 602, питомцы-лекари также отдельными строками. Урон наблюдателей из их потоков (команды 142/144) добавлен в обе стороны.",
            sessions.len()
        ),
    })
}

/// Склеивает окна владения одной машиной у одного игрока из разных записей:
/// одинаковый бой, снятый несколькими клиентами, не должен считаться дважды.
fn merge_machine_owners(mut list: Vec<MachineOwner>) -> Vec<MachineOwner> {
    list.sort_by(|a, b| {
        a.player
            .cmp(&b.player)
            .then(a.machine.cmp(&b.machine))
            .then(a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal))
    });
    let mut out: Vec<MachineOwner> = Vec::new();
    for m in list {
        if let Some(last) = out.last_mut() {
            if last.player == m.player && last.machine == m.machine && m.start <= last.end + 30.0 {
                last.start = last.start.min(m.start);
                last.end = last.end.max(m.end);
                if last.nick.is_empty() {
                    last.nick = m.nick;
                }
                if last.guild.is_empty() {
                    last.guild = m.guild;
                }
                if last.kind.is_empty() {
                    last.kind = m.kind;
                }
                continue;
            }
        }
        out.push(m);
    }
    out.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
    out
}

/// Суммарное время владения машиной по каждому игроку.
fn machine_totals(machines: &[MachineOwner]) -> Vec<MachineTotal> {
    let mut totals: BTreeMap<u32, MachineTotal> = BTreeMap::new();
    for m in machines {
        if m.player == 0 {
            continue;
        }
        let e = totals.entry(m.player).or_insert_with(|| MachineTotal {
            player: m.player,
            nick: m.nick.clone(),
            guild: m.guild.clone(),
            seconds: 0.0,
            windows: 0,
            kind: m.kind.clone(),
        });
        e.seconds += (m.end - m.start).max(0.0);
        e.windows += 1;
        e.kind = m.kind.clone();
    }
    let mut out = totals.into_values().collect::<Vec<_>>();
    out.sort_by(|a, b| {
        b.seconds
            .partial_cmp(&a.seconds)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    out
}

/// Не больше ~240 точек на трек: карте не нужна каждая сетевая точка.
fn downsample(points: &[[f64; 3]]) -> Vec<[f64; 3]> {
    if points.len() <= 240 {
        return points.to_vec();
    }
    let mut out = Vec::with_capacity(240);
    let step = points.len() as f64 / 239.0;
    for i in 0..239 {
        out.push(points[(i as f64 * step) as usize]);
    }
    out.push(*points.last().unwrap());
    out
}

/// Собрать отчёт по нескольким записям без двойного счёта.
///
/// Одинаковые события и драконы сводятся: у игрока берётся максимальный
/// урон из всех записей, а не сумма; кланы/навыки пересчитываются из этого.
pub fn build_many(db: &Db, sessions: &[String]) -> Result<GvgReport, String> {
    let mut reports = Vec::new();
    // Одна и та же запись может быть выбрана дважды или лежать под двумя
    // именами (копия). Считаем её один раз: сначала по пути, затем по
    // отпечатку pcap. Записи разных людей с разным трафиком не совпадут.
    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut seen_prints: HashSet<u64> = HashSet::new();
    let pruned = prune_covered_sessions(db, sessions);
    for session in &pruned {
        if session.trim().is_empty() {
            continue;
        }
        if !seen_paths.insert(session.clone()) {
            continue;
        }
        if let Some(fp) = session_fingerprint(session) {
            if !seen_prints.insert(fp) {
                continue;
            }
        }
        if let Ok(report) = build(db, session) {
            reports.push(report);
        }
    }
    // Внутри одной записи драконы не сливаются: разные WID могут быть
    // разными драконами одного события. Сводим только драконов из разных
    // записей, где тот же бой снят другим клиентом.
    let mut groups: BTreeMap<(String, String), Vec<(usize, GvgDragon)>> = BTreeMap::new();
    for (report_idx, report) in reports.iter().enumerate() {
        for event in &report.events {
            let key = (event.event.clone(), event.date.clone());
            let dragons = groups.entry(key).or_default();
            for dragon in &event.dragons {
                if let Some((_, existing)) = dragons
                    .iter_mut()
                    .find(|(src, d)| *src != report_idx && same_dragon(d, dragon))
                {
                    merge_dragon(existing, dragon);
                } else {
                    dragons.push((report_idx, dragon.clone()));
                }
            }
        }
    }
    let mut events = Vec::new();
    for ((event, date), mut entries) in groups {
        let mut dragons: Vec<GvgDragon> = entries.drain(..).map(|(_, d)| d).collect();
        dragons.sort_by(|a, b| a.start.cmp(&b.start));
        for (i, d) in dragons.iter_mut().enumerate() {
            d.n = i + 1;
            if !d.name.is_empty() {
                d.title = format!("Дракон {} ({})", i + 1, d.name);
            }
        }
        events.push(GvgEvent {
            event,
            date,
            dragons,
            session: None,
            coverage: None,
        });
    }
    let summary = build_summary(&events);
    let dragons = events.iter().map(|e| e.dragons.len()).sum::<usize>();
    Ok(GvgReport {
        session: format!("объединённый ({})", sessions.len()),
        events,
        summary,
        note: format!(
            "Объединено записей: {}. Одинаковые события и драконы сведены; у игрока берётся максимальный урон, суммы не складываются. Драконов: {}.",
            sessions.len(),
            dragons
        ),
    })
}

/// Все данные «Хроники» одним ответом: один проход блокировки базы и
/// один RPC-вызов вместо шести параллельных команд.
#[derive(Clone, Debug, Serialize)]
pub struct GvgChronicle {
    pub report: GvgReport,
    pub players: PlayersReport,
    pub heal: GvgHealReport,
    pub journal: GvgJournal,
    pub deaths: GvgDeaths,
    pub map: GvgMap,
}

pub fn chronicle(
    db: &Db,
    sessions: &[String],
    period: &str,
) -> Result<GvgChronicle, String> {
    let report = build_period(db, sessions, period)?;
    let players = players_many(db, sessions, period)?;
    let heal = heal_report(db, sessions, period)?;
    let journal = journal_many(db, sessions, period)?;
    let deaths = deaths(db, sessions, period)?;
    let map = map_many(db, sessions, period)?;
    Ok(GvgChronicle {
        report,
        players,
        heal,
        journal,
        deaths,
        map,
    })
}

/// Отчёт по нескольким записям только за один период ГВГ (`20:00`/`22:00`),
/// при необходимости с датой: `13.12.2026 22:00`.
pub fn build_period(db: &Db, sessions: &[String], period: &str) -> Result<GvgReport, String> {
    let mut r = if sessions.len() == 1 {
        build(db, &sessions[0])?
    } else {
        build_many(db, sessions)?
    };
    let (date, hour) = split_period(period);
    if date.is_some() || !hour.is_empty() {
        r.events.retain(|e| {
            date.map(|d| e.date == d).unwrap_or(true) && (hour.is_empty() || e.event == hour)
        });
        r.summary = build_summary(&r.events);
    }
    Ok(r)
}

/// Отпечаток записи по первым 64 КБ pcap (или расшифрованного потока).
///
/// Нужен, чтобы копия той же записи под другим именем не считалась дважды.
fn session_fingerprint(session: &str) -> Option<u64> {
    use std::hash::{Hash, Hasher};
    let dir = Path::new(session);
    let data = crate::pcap_in(dir)
        .map(|p| crate::file_prefix(&p, 64 * 1024))
        .filter(|b| !b.is_empty())
        .or_else(|| {
            let b = crate::file_prefix(&dir.join("расшифровка").join("s2c.bin"), 64 * 1024);
            if b.is_empty() {
                None
            } else {
                Some(b)
            }
        })?;
    let mut h = std::collections::hash_map::DefaultHasher::new();
    data.hash(&mut h);
    Some(h.finish())
}

/// Секунды от начала суток для строки `ЧЧ:ММ:СС`.
fn time_secs(s: &str) -> Option<i64> {
    let mut parts = s.split(':');
    let h: i64 = parts.next()?.parse().ok()?;
    let m: i64 = parts.next()?.parse().ok()?;
    let sec: i64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some(h * 3600 + m * 60 + sec)
}

/// Драконы одного события считаются одним, если начало отличается не больше
/// чем на `secs`. Если время не разобралось, сравниваем строки точно.
fn starts_within(a: &str, b: &str, secs: i64) -> bool {
    match (time_secs(a), time_secs(b)) {
        (Some(x), Some(y)) => (x - y).abs() <= secs,
        _ => a == b,
    }
}

fn starts_close(a: &str, b: &str) -> bool {
    starts_within(a, b, 60)
}

/// Это один и тот же дракон в двух записях?
///
/// Имя может быть настоящим (`Древний дракон`) или временным WID (`0x87f05661`).
/// У разных клиентов один и тот же моб получает разные WID, поэтому только по
/// имени сравнивать нельзя. Если имена неизвестны, сравниваем время боя и
/// пересечение атакующих: у одного дракона игроки общие, у двух разных —
/// почти не пересекаются.
fn same_dragon(a: &GvgDragon, b: &GvgDragon) -> bool {
    let real = |name: &str| {
        let n = name.trim();
        !n.is_empty() && !n.to_ascii_lowercase().starts_with("0x")
    };
    let an = a.name.trim();
    let bn = b.name.trim();
    let same_name = !an.is_empty() && an.to_lowercase() == bn.to_lowercase();
    let start_close = starts_close(&a.start, &b.start);
    let spawn_close = match (&a.spawn, &b.spawn) {
        (Some(x), Some(y)) => starts_close(x, y),
        _ => false,
    };
    let overlap = match (
        time_secs(&a.start),
        time_secs(&b.start),
    ) {
        (Some(a0), Some(b0)) => {
            let a1 = a0 as f64 + a.duration.max(1.0);
            let b1 = b0 as f64 + b.duration.max(1.0);
            a1.min(b1) - (a0 as f64).max(b0 as f64)
        }
        _ => 0.0,
    };
    let ids = |d: &GvgDragon| -> std::collections::BTreeSet<u32> {
        d.all_players
            .iter()
            .filter(|p| p.id != 0)
            .map(|p| p.id)
            .collect()
    };
    let (ia, ib) = (ids(a), ids(b));
    let common = ia.intersection(&ib).count();
    let smaller = ia.len().min(ib.len()).max(1);
    // 3 общих игрока или треть меньшей стороны — достаточно, чтобы считать
    // бой одним. Два дракона в разных логовах так не совпадают.
    let strong = !ia.is_empty() && !ib.is_empty() && (common >= 3 || common * 100 >= smaller * 30);
    // Настоящие имена берём из сообщений о появлении: сравниваем время
    // появления или начала боя, но не растягиваем на весь час — иначе два
    // разных «Древних дракона» сольются.
    let time_ok = if real(an) && real(bn) {
        start_close || spawn_close
    } else {
        start_close || spawn_close || overlap >= 15.0
    };
    // Запись могла начаться позже дракона: при том же настоящем имени и
    // общих атакующих допускаем расхождение до 10 минут, но не больше.
    let late_ok = same_name && strong && starts_within(&a.start, &b.start, 600);
    if !time_ok && !late_ok {
        return false;
    }
    if same_name {
        return true;
    }
    if real(an) && real(bn) {
        return false; // разные настоящие имена — разные драконы
    }
    strong
}

fn merge_dragon(dst: &mut GvgDragon, src: &GvgDragon) {
    if !src.start.is_empty() && (dst.start.is_empty() || src.start < dst.start) {
        dst.start = src.start.clone();
    }
    dst.total = dst.total.max(src.total);
    dst.duration = dst.duration.max(src.duration);
    dst.pos = dst.pos.max(src.pos);
    dst.zero = dst.zero.max(src.zero);
    dst.caps = dst.caps.max(src.caps);
    if dst.spawn.is_none() {
        dst.spawn = src.spawn.clone();
    }
    if dst.win.is_none() {
        dst.win = src.win.clone();
    }
    if dst.side.is_none() {
        dst.side = src.side.clone();
    }
    if dst.location.is_none() {
        dst.location = src.location.clone();
    }
    if dst.killer.is_empty() {
        dst.killer = src.killer.clone();
    }

    let mut players: HashMap<(u32, String), GvgPlayer> = HashMap::new();
    for p in dst.all_players.iter().chain(src.all_players.iter()) {
        let key = if p.id != 0 {
            (p.id, String::new())
        } else {
            (0, p.nick.clone())
        };
        match players.get_mut(&key) {
            Some(e) => {
                if p.damage > e.damage {
                    e.damage = p.damage;
                    e.skills = p.skills.clone();
                }
                e.pos = e.pos.max(p.pos);
                e.zero = e.zero.max(p.zero);
                e.caps = e.caps.max(p.caps);
                e.recs = e.recs.max(p.recs);
                if let Some(fts) = p.first_hit_ts {
                    if e.first_hit_ts.map_or(true, |cur| fts < cur) {
                        e.first_hit_ts = Some(fts);
                        e.first_hit_text = p.first_hit_text.clone();
                        e.first_hit_spawn = p.first_hit_spawn;
                    }
                }
                if e.nick.is_empty() {
                    e.nick = p.nick.clone();
                }
                if e.class.is_empty() {
                    e.class = p.class.clone();
                }
                if e.clan.is_empty() {
                    e.clan = p.clan.clone();
                }
            }
            None => {
                players.insert(key, p.clone());
            }
        }
    }
    let mut rows: Vec<GvgPlayer> = players.into_values().collect();
    rows.sort_by(|a, b| b.damage.cmp(&a.damage));
    let total = rows.iter().map(|p| p.damage).sum::<u64>().max(dst.total).max(1);
    for (i, p) in rows.iter_mut().enumerate() {
        p.rank = i + 1;
        p.share = 100.0 * p.damage as f64 / total as f64;
    }
    dst.total = total;
    dst.players = rows.len();
    dst.all_players = rows.clone();
    dst.top_players = rows.iter().take(10).cloned().collect();

    let mut clans: BTreeMap<String, (u64, usize, usize)> = BTreeMap::new();
    for p in &rows {
        let name = if p.clan.is_empty() { "неизвестно" } else { &p.clan };
        let e = clans.entry(name.to_string()).or_default();
        e.0 += p.damage;
        e.1 += p.pos;
        e.2 += 1;
    }
    let mut clan_rows: Vec<GvgClan> = clans
        .into_iter()
        .map(|(name, (damage, hits, players))| GvgClan {
            name,
            damage,
            hits,
            players,
            share: 100.0 * damage as f64 / total as f64,
        })
        .collect();
    clan_rows.sort_by(|a, b| b.damage.cmp(&a.damage));
    dst.clans = clan_rows;

    let mut gods: BTreeMap<String, usize> = BTreeMap::new();
    for g in dst.gods.iter().chain(src.gods.iter()) {
        let e = gods.entry(g.clan.clone()).or_default();
        *e = (*e).max(g.players);
    }
    dst.gods = gods
        .into_iter()
        .map(|(clan, players)| GvgGodUse { clan, players })
        .collect();

    let mut skills: HashMap<(u32, String), GvgSkill> = HashMap::new();
    for sk in dst.skills.iter().chain(src.skills.iter()) {
        let key = (sk.id, sk.name.clone());
        match skills.get_mut(&key) {
            Some(e) => {
                e.damage = e.damage.max(sk.damage);
                e.hits = e.hits.max(sk.hits);
            }
            None => {
                skills.insert(key, sk.clone());
            }
        }
    }
    let mut skill_rows: Vec<GvgSkill> = skills.into_values().collect();
    for sk in &mut skill_rows {
        sk.avg = if sk.hits > 0 { sk.damage / sk.hits as u64 } else { 0 };
        sk.share = 100.0 * sk.damage as f64 / total as f64;
    }
    skill_rows.sort_by(|a, b| b.damage.cmp(&a.damage));
    dst.skills = skill_rows;

    // Подробности: одна и та же смерть/навык из нескольких записей не двоится.
    // Часы наблюдателей расходятся: времена второй записи сдвигаем к началу
    // боя первой, иначе «лучшая» строка выбирается по кривым часам.
    let shift = if dst.start_ts > 0.0 && src.start_ts > 0.0 {
        dst.start_ts - src.start_ts
    } else {
        0.0
    };
    let src_cas: Vec<GvgDragonCasualty> = src
        .casualties
        .iter()
        .map(|c| {
            let mut c = c.clone();
            if shift != 0.0 {
                if let Some(v) = c.t.as_mut() {
                    *v += shift;
                }
            }
            c
        })
        .collect();
    let mut fallen: BTreeMap<u32, GvgDragonCasualty> = BTreeMap::new();
    for c in dst.casualties.iter().chain(src_cas.iter()) {
        match fallen.get_mut(&c.id) {
            Some(e) => {
                e.damage = e.damage.max(c.damage);
                e.hits = e.hits.max(c.hits);
                e.controlled |= c.controlled;
                if e.control.is_empty() {
                    e.control = c.control.clone();
                }
                if casualty_rank(c.t) < casualty_rank(e.t) {
                    let (damage, hits, control, controlled) =
                        (e.damage, e.hits, e.control.clone(), e.controlled);
                    *e = c.clone();
                    e.damage = e.damage.max(damage);
                    e.hits = e.hits.max(hits);
                    e.controlled |= controlled;
                    if e.control.is_empty() {
                        e.control = control;
                    }
                }
            }
            None => {
                fallen.insert(c.id, c.clone());
            }
        }
    }
    dst.casualties = fallen.into_values().collect();
    dst.casualties.sort_by(|a, b| {
        a.t.unwrap_or(f64::INFINITY)
            .partial_cmp(&b.t.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.nick.cmp(&b.nick))
    });

    // Контроль: та же пара из двух записей не двоится.
    let mut control_rows: Vec<GvgDragonControl> = dst.controls.clone();
    for c in &src.controls {
        let mut c = c.clone();
        if shift != 0.0 {
            c.from += shift;
            c.to += shift;
        }
        if let Some(e) = control_rows.iter_mut().find(|e| {
            e.source == c.source
                && e.target == c.target
                && e.skill == c.skill
                && (e.from - c.from).abs() <= 2.0
        }) {
            e.from = e.from.min(c.from);
            e.to = e.to.max(c.to);
            e.duration = (e.to - e.from).max(0.0);
        } else {
            control_rows.push(c);
        }
    }
    control_rows.sort_by(|a, b| a.from.partial_cmp(&b.from).unwrap_or(std::cmp::Ordering::Equal));
    dst.controls = control_rows;

    let src_mass: Vec<GvgDragonMass> = src
        .mass
        .iter()
        .map(|m| {
            let mut m = m.clone();
            if shift != 0.0 {
                m.at = (m.at + shift).max(0.0);
            }
            m
        })
        .collect();
    let mut mass: BTreeMap<(u32, u32), GvgDragonMass> = BTreeMap::new();
    for m in dst.mass.iter().chain(src_mass.iter()) {
        match mass.get_mut(&(m.id, m.skill)) {
            Some(e) => {
                e.targets = e.targets.max(m.targets);
                e.burst = e.burst.max(m.burst);
                e.on_dragon |= m.on_dragon;
                e.deadly |= m.deadly;
                e.link_received = e.link_received.max(m.link_received);
                e.link_damage = e.link_damage.max(m.link_damage);
                e.link_hits = e.link_hits.max(m.link_hits);
                if !m.link_sources.is_empty() {
                    let mut by_id: BTreeMap<u32, GvgLinkSource> = e
                        .link_sources
                        .iter()
                        .cloned()
                        .map(|s| (s.id, s))
                        .collect();
                    for s in &m.link_sources {
                        by_id
                            .entry(s.id)
                            .and_modify(|old| {
                                old.nick = if old.nick.is_empty() {
                                    s.nick.clone()
                                } else {
                                    old.nick.clone()
                                };
                                old.class = if old.class.is_empty() {
                                    s.class.clone()
                                } else {
                                    old.class.clone()
                                };
                                old.hits = old.hits.max(s.hits);
                                old.transferred = old.transferred.max(s.transferred);
                                old.received = old.received.max(s.received);
                            })
                            .or_insert_with(|| s.clone());
                    }
                    e.link_sources = by_id.into_values().collect();
                }
                e.at = e.at.min(m.at);
                if e.source != m.source {
                    e.source = if e.source == "связь" || m.source == "связь" {
                        if e.source == "связь" { m.source.clone() } else { e.source.clone() }
                    } else {
                        "данные+список".to_string()
                    };
                }
            }
            None => {
                mass.insert((m.id, m.skill), m.clone());
            }
        }
    }
    dst.mass = mass.into_values().collect();
    dst.mass.sort_by(|a, b| {
        a.at.partial_cmp(&b.at)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.deadly.cmp(&a.deadly))
            .then_with(|| b.burst.cmp(&a.burst))
            .then_with(|| b.targets.cmp(&a.targets))
            .then_with(|| a.nick.cmp(&b.nick))
            .then_with(|| a.skill.cmp(&b.skill))
    });
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgHistoryEntry {
    pub session: String,
    pub session_name: String,
    pub event: String,
    pub date: String,
    pub dragons: Vec<GvgDragon>,
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgHistory {
    pub entries: Vec<GvgHistoryEntry>,
    pub summary: GvgSummary,
    /// Убийства и смерти за все выбранные ГВГ (все периоды).
    pub deaths: Option<GvgDeaths>,
    pub sessions: usize,
    pub dragons: usize,
    pub note: String,
}

/// Границы одного окна ГВГ по времени HP строений.
#[derive(Clone, Debug, Serialize)]
pub struct GvgWindowSpan {
    pub window: String,
    pub start: f64,
    pub end: f64,
    pub dragons: usize,
}

/// Одно ГВГ-событие (день) со всеми источниками, где оно встречается.
#[derive(Clone, Debug, Serialize)]
pub struct GvgEventRef {
    pub date: String,
    /// Пусто для объединённого дня: фильтр по периоду не нужен.
    pub event: String,
    /// Окна ГВГ этого дня: `20:00`, `22:00`.
    pub windows: Vec<String>,
    /// Границы окон по HP строений.
    pub spans: Vec<GvgWindowSpan>,
    pub sessions: Vec<String>,
    pub sessions_names: Vec<String>,
    /// Параллельно `sessions`: запись сделана мной.
    pub sessions_mine: Vec<bool>,
    /// Ники тех, кто делал записи (мои записи — `моя`), без повторов.
    pub recorders: Vec<String>,
    pub deaths: usize,
    /// Сколько драконов подтверждено в событии (по потолочным ударам).
    pub dragons: usize,
}

#[derive(Clone, Debug)]
struct Hit {
    attacker: u32,
    /// Исходный WID питомца/призыва, если удар нанесён существом с известным
    /// владельцем. `attacker` при этом остаётся владельцем (для стороны/клана),
    /// а `pet` позволяет показать питомца отдельной строкой.
    pet: Option<u32>,
    target: u32,
    skill: u32,
    damage: u64,
    time: Option<f64>,
    offset: i64,
    /// Соединение записи. В объединённой записи один и тот же удар виден
    /// нескольким наблюдателям: его нельзя складывать дважды.
    stream: i64,
    /// Удар из скриптовой команды 603 (а не обычного маркера 0x78/0x8f).
    script: bool,
    /// Поля хвоста пакета урона: флаг, доп. признак, вариант урона.
    flag: u8,
    extra: u8,
    variant: u8,
}

/// Питомец/призыв записи: владелец и готовая подпись вида
/// `Великий Баобао (Нaглocть)`.
#[derive(Clone, Debug)]
struct PetActor {
    owner: u32,
    label: String,
}

fn load_session_pets(conn: &rusqlite::Connection, sid: i64) -> HashMap<u32, PetActor> {
    let mut out = HashMap::new();
    let Ok(mut stmt) = conn.prepare(
        "SELECT p.wid,p.owner_id,p.kind,p.owner_nick,COALESCE(c.nickname,'')
         FROM pets p LEFT JOIN characters c ON c.id=p.owner_id
         WHERE p.session_id=?1",
    ) else {
        return out;
    };
    if let Ok(rows) = stmt.query_map(params![sid], |r| {
        Ok((
            r.get::<_, i64>(0)? as u32,
            r.get::<_, i64>(1)? as u32,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
        ))
    }) {
        for (wid, owner, kind, owner_nick, char_nick) in rows.flatten() {
            if wid == 0 {
                continue;
            }
            let kind = kind.trim();
            let kind = if kind.is_empty() { "Питомец" } else { kind };
            let owner_nick = if !owner_nick.trim().is_empty() {
                owner_nick.trim().to_string()
            } else if !char_nick.trim().is_empty() {
                char_nick.trim().to_string()
            } else {
                format!("id {owner}")
            };
            out.insert(
                wid,
                PetActor {
                    owner,
                    label: format!("{kind} ({owner_nick})"),
                },
            );
        }
    }
    out
}

fn add_pet_chars(
    conn: &rusqlite::Connection,
    sid: i64,
    chars: &mut HashMap<u32, (String, String, u32)>,
) {
    for (wid, p) in load_session_pets(conn, sid) {
        chars
            .entry(wid)
            .or_insert_with(|| (p.label, "Питомец".to_string(), 0));
    }
}

/// Атакующий с учётом питомца: `attacker` — владелец (сторона/клан),
/// `pet` — WID существа для отдельной строки и подписи.
fn resolve_actor(
    raw: u32,
    owner: Option<i64>,
    pets: &HashMap<u32, PetActor>,
) -> (u32, Option<u32>) {
    let raw = raw & 0x7FFF_FFFF;
    if let Some(p) = pets.get(&raw) {
        let from_owner = owner.filter(|o| *o > 0).map(|o| o as u32);
        let resolved = from_owner
            .or_else(|| (p.owner > 0).then_some(p.owner))
            .unwrap_or(raw);
        if resolved != raw {
            return (resolved, Some(raw));
        }
    }
    let resolved = resolved_attacker(raw, owner);
    if resolved != raw && pets.contains_key(&raw) {
        (resolved, Some(raw))
    } else {
        (resolved, None)
    }
}

/// Действующее лицо удара: питомец, если удар его, иначе владелец/игрок.
fn hit_actor(h: &Hit) -> u32 {
    h.pet.unwrap_or(h.attacker)
}

/// Добавить подписи питомцев всех записей в общую карту персонажей.
fn add_pets_for_rows(
    conn: &rusqlite::Connection,
    rows: &[GvgSessionRow],
    chars: &mut HashMap<u32, (String, String, u32)>,
) {
    for row in rows {
        add_pet_chars(conn, row.sid, chars);
    }
}

#[derive(Clone, Debug)]
struct Msg {
    text: String,
    offset: i64,
    /// Абсолютное время сообщения (МСК из чата), если известно.
    time: Option<f64>,
}

/// Атакующий удара: для призыва/питомца с известным владельцем — владелец.
fn resolved_attacker(raw: u32, owner: Option<i64>) -> u32 {
    owner.filter(|o| *o > 0).map(|o| o as u32).unwrap_or(raw)
}

/// Событие лечения из `heal_events`: источник и цель уже с учётом владельца.
#[derive(Clone, Debug)]
struct Heal {
    healer: u32,
    /// WID питомца/призыва, если лечение его; `healer` при этом владелец.
    pet: Option<u32>,
    target: u32,
    skill: u32,
    amount: u64,
    time: Option<f64>,
    offset: i64,
    stream: i64,
}

impl Heal {
    fn actor(&self) -> u32 {
        self.pet.unwrap_or(self.healer)
    }
}

fn load_session_heals(
    conn: &rusqlite::Connection,
    sid: i64,
    only: Option<u32>,
) -> Result<Vec<Heal>, String> {
    let pets = load_session_pets(conn, sid);
    let mut out = Vec::new();
    let mut stmt = conn
        .prepare(
            "SELECT source,target,skill,amount,time,\"offset\",stream,source_owner,target_owner
             FROM heal_events WHERE session_id=?1
               AND (?2 IS NULL OR source=?2 OR target=?2 OR source_owner=?2 OR target_owner=?2)",
        )
        .map_err(|e| e.to_string())?;
    let it = stmt
        .query_map(params![sid, only.map(|v| v as i64)], |r| {
            let raw_src = r.get::<_, i64>(0)? as u32;
            let raw_tgt = r.get::<_, i64>(1)? as u32;
            let src_owner = r.get::<_, Option<i64>>(7)?;
            let tgt_owner = r.get::<_, Option<i64>>(8)?;
            let (healer, pet) = resolve_actor(raw_src, src_owner, &pets);
            Ok(Heal {
                healer,
                pet,
                target: resolved_attacker(raw_tgt, tgt_owner),
                skill: r.get::<_, i64>(2)? as u32,
                amount: r.get::<_, i64>(3)?.max(0) as u64,
                time: r.get::<_, Option<f64>>(4)?,
                offset: r.get::<_, i64>(5)?,
                stream: r.get::<_, Option<i64>>(6)?.unwrap_or(0),
            })
        })
        .map_err(|e| e.to_string())?;
    for row in it.flatten() {
        if row.healer != 0 && row.target != 0 && row.amount > 0 {
            out.push(row);
        }
    }
    Ok(out)
}

fn dedup_stream_heals(mut heals: Vec<Heal>) -> Vec<Heal> {
    const TOL: f64 = 2.0;
    heals.sort_by(|a, b| {
        a.time
            .unwrap_or(f64::INFINITY)
            .partial_cmp(&b.time.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.offset.cmp(&b.offset))
    });
    let mut recent: HashMap<(u32, u32, u32, u64), Vec<(f64, i64)>> = HashMap::new();
    let mut out = Vec::with_capacity(heals.len());
    for h in heals {
        let Some(t) = h.time else {
            out.push(h);
            continue;
        };
        let key = (h.actor(), h.target, h.skill, h.amount);
        let entries = recent.entry(key).or_default();
        entries.retain(|(et, _)| t - *et <= TOL + 0.5);
        let duplicate = entries
            .iter()
            .any(|(et, es)| *es != h.stream && (t - *et).abs() <= TOL);
        if duplicate {
            continue;
        }
        entries.push((t, h.stream));
        out.push(h);
    }
    out
}

/// Лечение из нескольких записей без задвоений событий.
///
/// Все записи сводятся в один поток по времени, а окно проверки хранит
/// только последние 2.5 секунды по ключу — иначе на больших объединённых
/// записях получался квадратичный перебор.
fn load_merged_heals(db: &Db, rows: &[GvgSessionRow], only: Option<u32>) -> Result<Vec<Heal>, String> {
    let conn = db.connection();
    let mut all: Vec<(usize, Heal)> = Vec::new();
    for (idx, row) in rows.iter().enumerate() {
        let raw = load_session_heals(&conn, row.sid, only)?;
        all.extend(raw.into_iter().map(|h| (idx, h)));
    }
    all.sort_by(|(sa, a), (sb, b)| {
        a.time
            .unwrap_or(f64::INFINITY)
            .partial_cmp(&b.time.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.offset.cmp(&b.offset))
            .then_with(|| sa.cmp(sb))
    });
    // Выравниваем часы наблюдателей и для лечения: та же проблема, что с уроном.
    let shifts = clock_shifts_from(all.iter().filter_map(|(rank, h)| {
        h.time.map(|t| {
            (
                (*rank, h.stream),
                t,
                (h.actor(), h.target, h.skill, h.amount),
            )
        })
    }));
    let norm = |sid: usize, stream: i64, t: f64| {
        t - shifts.get(&(sid, stream)).copied().unwrap_or(0.0)
    };
    let mut recent: HashMap<(u32, u32, u32, u64), Vec<(f64, usize, i64)>> = HashMap::new();
    let mut kept: Vec<Heal> = Vec::with_capacity(all.len());
    for (sid, h) in all {
        if let Some(t) = h.time {
            let nt = norm(sid, h.stream, t);
            let key = (h.actor(), h.target, h.skill, h.amount);
            let entries = recent.entry(key).or_default();
            entries.retain(|(et, _, _)| t - *et <= 15.0);
            let duplicate = entries.iter().any(|(et, esid, estream)| {
                let en = norm(*esid, *estream, *et);
                if *esid != sid {
                    (nt - en).abs() <= 2.5
                } else {
                    *estream != h.stream && (nt - en).abs() <= 2.0
                }
            });
            if duplicate {
                continue;
            }
            entries.push((t, sid, h.stream));
        }
        kept.push(h);
    }
    Ok(kept)
}

/// Применение навыка (команда 85) с уже разрешённым владельцем призыва.
#[derive(Clone, Debug)]
struct Cast {
    caster: u32,
    pet: Option<u32>,
    target: u32,
    skill: u32,
    time: Option<f64>,
    offset: i64,
    stream: i64,
}

impl Cast {
    fn actor(&self) -> u32 {
        self.pet.unwrap_or(self.caster)
    }
}

/// Эффект навыка на цели (команда 139) с уже разрешённым владельцем.
#[derive(Clone, Debug)]
struct Effect {
    source: u32,
    pet: Option<u32>,
    target: u32,
    skill: u32,
    flags: String,
    time: Option<f64>,
    offset: i64,
    stream: i64,
}

impl Effect {
    fn actor(&self) -> u32 {
        self.pet.unwrap_or(self.source)
    }
}

fn load_session_casts(conn: &rusqlite::Connection, sid: i64) -> Result<Vec<Cast>, String> {
    let pets = load_session_pets(conn, sid);
    let mut out = Vec::new();
    let mut stmt = conn
        .prepare(
            "SELECT source,target,skill,time,\"offset\",stream,source_owner,target_owner
             FROM skill_casts WHERE session_id=?1",
        )
        .map_err(|e| e.to_string())?;
    let it = stmt
        .query_map(params![sid], |r| {
            let raw_src = r.get::<_, i64>(0)? as u32;
            let raw_tgt = r.get::<_, i64>(1)? as u32;
            let src_owner = r.get::<_, Option<i64>>(6)?;
            let tgt_owner = r.get::<_, Option<i64>>(7)?;
            let (caster, pet) = resolve_actor(raw_src, src_owner, &pets);
            Ok(Cast {
                caster,
                pet,
                target: resolved_attacker(raw_tgt, tgt_owner),
                skill: r.get::<_, i64>(2)? as u32,
                time: r.get::<_, Option<f64>>(3)?,
                offset: r.get::<_, i64>(4)?,
                stream: r.get::<_, Option<i64>>(5)?.unwrap_or(0),
            })
        })
        .map_err(|e| e.to_string())?;
    for row in it.flatten() {
        if row.caster != 0 && row.target != 0 && row.skill != 0 {
            out.push(row);
        }
    }
    Ok(out)
}

#[allow(dead_code)]
fn dedup_stream_casts(mut casts: Vec<Cast>) -> Vec<Cast> {
    const TOL: f64 = 2.0;
    casts.sort_by(|a, b| {
        a.time
            .unwrap_or(f64::INFINITY)
            .partial_cmp(&b.time.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.offset.cmp(&b.offset))
    });
    let mut recent: HashMap<(u32, u32, u32), Vec<(f64, i64)>> = HashMap::new();
    let mut out = Vec::with_capacity(casts.len());
    for c in casts {
        let Some(t) = c.time else {
            out.push(c);
            continue;
        };
        let key = (c.actor(), c.target, c.skill);
        let entries = recent.entry(key).or_default();
        entries.retain(|(et, _)| t - *et <= TOL + 0.5);
        if entries.iter().any(|(et, es)| *es != c.stream && (t - *et).abs() <= TOL) {
            continue;
        }
        entries.push((t, c.stream));
        out.push(c);
    }
    out
}

fn load_merged_casts(db: &Db, rows: &[GvgSessionRow]) -> Result<Vec<Cast>, String> {
    let conn = db.connection();
    let mut all: Vec<(usize, Cast)> = Vec::new();
    for (idx, row) in rows.iter().enumerate() {
        let raw = load_session_casts(&conn, row.sid)?;
        all.extend(raw.into_iter().map(|c| (idx, c)));
    }
    all.sort_by(|(sa, a), (sb, b)| {
        a.time
            .unwrap_or(f64::INFINITY)
            .partial_cmp(&b.time.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.offset.cmp(&b.offset))
            .then_with(|| sa.cmp(sb))
    });
    let mut recent: HashMap<(u32, u32, u32), Vec<(f64, usize, i64)>> = HashMap::new();
    let mut kept: Vec<Cast> = Vec::with_capacity(all.len());
    for (sid, c) in all {
        if let Some(t) = c.time {
            let key = (c.actor(), c.target, c.skill);
            let entries = recent.entry(key).or_default();
            entries.retain(|(et, _, _)| t - *et <= 2.5);
            let duplicate = entries.iter().any(|(et, esid, estream)| {
                if *esid != sid {
                    (t - *et).abs() <= 2.5
                } else {
                    *estream != c.stream && (t - *et).abs() <= 2.0
                }
            });
            if duplicate {
                continue;
            }
            entries.push((t, sid, c.stream));
        }
        kept.push(c);
    }
    Ok(kept)
}

fn load_session_effects(
    conn: &rusqlite::Connection,
    sid: i64,
    only: Option<u32>,
) -> Result<Vec<Effect>, String> {
    let pets = load_session_pets(conn, sid);
    let mut out = Vec::new();
    let mut stmt = conn
        .prepare(
            "SELECT source,target,skill,flags,time,\"offset\",stream,source_owner,target_owner
             FROM effect_events WHERE session_id=?1
               AND (?2 IS NULL OR source=?2 OR target=?2 OR source_owner=?2 OR target_owner=?2)",
        )
        .map_err(|e| e.to_string())?;
    let it = stmt
        .query_map(params![sid, only.map(|v| v as i64)], |r| {
            let raw_src = r.get::<_, i64>(0)? as u32;
            let raw_tgt = r.get::<_, i64>(1)? as u32;
            let src_owner = r.get::<_, Option<i64>>(7)?;
            let tgt_owner = r.get::<_, Option<i64>>(8)?;
            let (source, pet) = resolve_actor(raw_src, src_owner, &pets);
            Ok(Effect {
                source,
                pet,
                target: resolved_attacker(raw_tgt, tgt_owner),
                skill: r.get::<_, i64>(2)? as u32,
                flags: r.get::<_, String>(3)?,
                time: r.get::<_, Option<f64>>(4)?,
                offset: r.get::<_, i64>(5)?,
                stream: r.get::<_, Option<i64>>(6)?.unwrap_or(0),
            })
        })
        .map_err(|e| e.to_string())?;
    for row in it.flatten() {
        if row.source != 0 && row.target != 0 && row.skill != 0 {
            out.push(row);
        }
    }
    Ok(out)
}

fn dedup_stream_effects(mut effects: Vec<Effect>) -> Vec<Effect> {
    const TOL: f64 = 2.0;
    effects.sort_by(|a, b| {
        a.time
            .unwrap_or(f64::INFINITY)
            .partial_cmp(&b.time.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.offset.cmp(&b.offset))
    });
    let mut recent: HashMap<(u32, u32, u32, String), Vec<(f64, i64)>> = HashMap::new();
    let mut out = Vec::with_capacity(effects.len());
    for e in effects {
        let Some(t) = e.time else {
            out.push(e);
            continue;
        };
        let key = (e.actor(), e.target, e.skill, e.flags.clone());
        let entries = recent.entry(key).or_default();
        entries.retain(|(et, _)| t - *et <= TOL + 0.5);
        if entries.iter().any(|(et, es)| *es != e.stream && (t - *et).abs() <= TOL) {
            continue;
        }
        entries.push((t, e.stream));
        out.push(e);
    }
    out
}

/// Эффекты из нескольких записей без задвоений.
fn load_merged_effects(
    db: &Db,
    rows: &[GvgSessionRow],
    only: Option<u32>,
) -> Result<Vec<Effect>, String> {
    let conn = db.connection();
    let mut all: Vec<(usize, Effect)> = Vec::new();
    for (idx, row) in rows.iter().enumerate() {
        let raw = load_session_effects(&conn, row.sid, only)?;
        all.extend(raw.into_iter().map(|e| (idx, e)));
    }
    all.sort_by(|(sa, a), (sb, b)| {
        a.time
            .unwrap_or(f64::INFINITY)
            .partial_cmp(&b.time.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.offset.cmp(&b.offset))
            .then_with(|| sa.cmp(sb))
    });
    let mut recent: HashMap<(u32, u32, u32, String), Vec<(f64, usize, i64)>> = HashMap::new();
    let mut kept: Vec<Effect> = Vec::with_capacity(all.len());
    for (sid, e) in all {
        if let Some(t) = e.time {
            let key = (e.actor(), e.target, e.skill, e.flags.clone());
            let entries = recent.entry(key).or_default();
            entries.retain(|(et, _, _)| t - *et <= 2.5);
            let duplicate = entries.iter().any(|(et, esid, estream)| {
                if *esid != sid {
                    (t - *et).abs() <= 2.5
                } else {
                    *estream != e.stream && (t - *et).abs() <= 2.0
                }
            });
            if duplicate {
                continue;
            }
            entries.push((t, sid, e.stream));
        }
        kept.push(e);
    }
    Ok(kept)
}

/// Очищение союзника от негативных эффектов (по skillstr и проверке на записях).
const CLEANSE_SKILLS: &[u32] = &[
    189, 550, 551, 763, 1049, 1141, 1254, 1255, 1573, 1688, 1689, 1835, 2252, 2253, 2628,
    3564, 3565, 3566, 3568, 4061, 5056, 8228, 8229, 8230, 8231, 8232, 8233, 8234, 8235,
];

/// Рассеивание положительных эффектов противника.
const DISPEL_SKILLS: &[u32] = &[319, 670, 671, 813, 1088, 1172, 2252, 2253, 3753, 3754];

/// Контроль и заметные статусные навыки.
const CONTROL_SKILLS: &[u32] = &[1573, 1826, 1835, 1929, 1930, 2252, 2253];

/// Тип известной поддержки по навыку; остальные союзные эффекты
/// классифицируются в цикле как бафф или самоэффект.
fn support_kind(skill: u32) -> Option<&'static str> {
    if crate::parse::heals::is_heal_skill(skill) {
        return Some("лечение");
    }
    if CLEANSE_SKILLS.contains(&skill) {
        return Some("очищение");
    }
    if DISPEL_SKILLS.contains(&skill) {
        return Some("рассеивание");
    }
    if CONTROL_SKILLS.contains(&skill) {
        return Some("контроль");
    }
    None
}

fn support_rank(kind: &str) -> u8 {
    match kind {
        "лечение" => 0,
        "очищение" => 1,
        "рассеивание" => 2,
        "контроль" => 3,
        "бафф" => 4,
        "самоэффект" => 5,
        _ => 6,
    }
}

/// ID мобов/питомцев/призывов: семейство `?7f0xxxxx` и внутрисессионные
/// призывы `0x2000xxxx` (мечи/призраки стража, фантомы, растения, питомцы).
pub(crate) fn is_nonplayer(pid: u32) -> bool {
    ((pid & 0x1FFF_FFFF) >> 20) == 0x7F || (pid & 0xFFFF_0000) == 0x2000_0000
}

fn msk_parts(ts: f64) -> (i64, u32, u32, u32, u32, u32) {
    let secs = ts as i64 + 3 * 3600;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (y, m, d) = crate::civil_from_days(days);
    (
        y,
        m,
        d,
        (rem / 3600) as u32,
        ((rem % 3600) / 60) as u32,
        (rem % 60) as u32,
    )
}

fn msk_date(ts: f64) -> String {
    let (y, m, d, ..) = msk_parts(ts);
    format!("{d:02}.{m:02}.{y}")
}

fn msk_time(ts: f64) -> String {
    let (_, _, _, h, mi, s) = msk_parts(ts);
    format!("{h:02}:{mi:02}:{s:02}")
}

/// Время МСК с миллисекундами: ЧЧ:ММ:СС.ммм.
fn msk_time_ms(ts: f64) -> String {
    let (_, _, _, h, mi, s) = msk_parts(ts);
    let ms = ((ts - ts.floor()) * 1000.0).round() as u32 % 1000;
    format!("{h:02}:{mi:02}:{s:02}.{ms:03}")
}

/// Разобрать `ДД.ММ.ГГГГ ЧЧ:ММ:СС[.ммм]` (время МСК) обратно в Unix-секунды.
fn parse_msk_stamp(text: &str) -> Option<f64> {
    let text = text.trim();
    let (date, time) = text.split_once(' ')?;
    let dp: Vec<i64> = date.split('.').filter_map(|x| x.parse().ok()).collect();
    if dp.len() != 3 {
        return None;
    }
    let (d, m, y) = (dp[0], dp[1], dp[2]);
    let tp: Vec<&str> = time.split(':').collect();
    if tp.len() < 2 {
        return None;
    }
    let h: i64 = tp[0].parse().ok()?;
    let mi: i64 = tp[1].parse().ok()?;
    let sec_part = tp.get(2).copied().unwrap_or("0");
    let (sec, frac) = sec_part.split_once('.').unwrap_or((sec_part, "0"));
    let s: i64 = sec.parse().ok()?;
    let ms: f64 = if frac.is_empty() {
        0.0
    } else {
        format!("0.{frac}").parse().ok()?
    };
    Some(
        (crate::days_from_civil(y, m as u32, d as u32) * 86_400
            + h * 3600
            + mi * 60
            + s
            - 3 * 3600) as f64
            + ms,
    )
}

fn msk_event(ts: f64) -> Option<String> {
    event_window_at(ts).map(|(_, h)| format!("{h:02}:00"))
}

fn msk_event_date(ts: f64) -> Option<String> {
    event_window_at(ts).map(|(d, _)| d)
}

fn dragon_name(text: &str) -> String {
    let name = text.split(" появился").next().unwrap_or(text).trim();
    // Убираем служебные символы в начале, как во внешнем скрипте.
    let start = name
        .char_indices()
        .find(|(_, c)| c.is_alphabetic())
        .map(|(i, _)| i)
        .unwrap_or(0);
    name[start..].to_string()
}

fn parse_messages(msgs: &[Msg]) -> (Vec<(i64, String, Option<f64>)>, Vec<(i64, String, Option<f64>)>) {
    let mut spawns = Vec::new();
    let mut wins = Vec::new();
    for m in msgs {
        if m.text.contains("появился в своем логове") {
            spawns.push((m.offset, dragon_name(&m.text), m.time));
        } else if m.text.contains("победили дракона") {
            let side = if m.text.contains("Защитники победили дракона") {
                Some("защитники")
            } else if m.text.contains("Атакующие победили дракона") {
                Some("атакующие")
            } else {
                None
            };
            if let Some(side) = side {
                wins.push((m.offset, side.to_string(), m.time));
            }
        }
    }
    (spawns, wins)
}

#[derive(Clone, Debug)]
struct Loc {
    offset: i64,
    region: String,
    zone: String,
    x: i32,
    y: i32,
}

/// Позиционные отметки клиента в чате: `<11><Регион·Зона (x, y)><...>`.
fn parse_locations(msgs: &[Msg]) -> Vec<Loc> {
    let mut out = Vec::new();
    for m in msgs {
        let Some(start) = m.text.find("<11><") else { continue };
        let rest = &m.text[start + 5..];
        let Some(end) = rest.find("><") else { continue };
        let body = &rest[..end];
        let Some((name, coords)) = body.rsplit_once(" (") else { continue };
        let coords = coords.trim_end_matches(')');
        let Some((x, y)) = coords.split_once(',') else { continue };
        let (Ok(x), Ok(y)) = (x.trim().parse::<i32>(), y.trim().parse::<i32>()) else {
            continue;
        };
        let (region, zone) = match name.split_once('·') {
            Some((r, z)) => (r.trim().to_string(), z.trim().to_string()),
            None => (String::new(), name.trim().to_string()),
        };
        out.push(Loc {
            offset: m.offset,
            region,
            zone,
            x,
            y,
        });
    }
    out.sort_by_key(|l| l.offset);
    out
}

/// «Поле битвы» -> «Поле Битвы».
fn title_ru(s: &str) -> String {
    s.split(' ')
        .map(|w| {
            let mut ch = w.chars();
            match ch.next() {
                Some(first) => first.to_uppercase().collect::<String>() + &ch.as_str().to_lowercase(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// «Поле битвы·Поле боя Поселок ветров» -> «Поле Битвы • Поселок ветров».
fn loc_label(region: &str, zone: &str) -> String {
    let region = title_ru(region.trim());
    let mut zone = zone.trim();
    if let Some(rest) = zone.strip_prefix("Поле боя ") {
        zone = rest;
    }
    if region.is_empty() {
        zone.to_string()
    } else {
        format!("{region} • {zone}")
    }
}

fn load(db: &Db, session_path: &str) -> Result<Option<(i64, Vec<Hit>, Vec<Msg>, HashMap<u32, (String, String, u32)>, HashMap<u32, String>)>, String> {
    let conn = db.connection();
    let sid: Option<i64> = conn
        .query_row(
            "SELECT id FROM sessions WHERE path=?1",
            params![session_path],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(sid) = sid else { return Ok(None) };
    let pets = load_session_pets(&conn, sid);

    let mut hits = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT attacker,target,skill,damage,time,\"offset\",stream,owner,packet,flag,extra,variant FROM damage_hits WHERE session_id=?1",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![sid], |r| {
                let raw = (r.get::<_, Option<i64>>(0)?.unwrap_or(0) as u32) & 0x7FFF_FFFF;
                let owner = r.get::<_, Option<i64>>(7)?;
                let (attacker, pet) = resolve_actor(raw, owner, &pets);
                Ok(Hit {
                    // Старшие записи могли сохранить флаг события в ID.
                    attacker,
                    pet,
                    target: r.get::<_, i64>(1)? as u32,
                    skill: r.get::<_, i64>(2)? as u32,
                    damage: r.get::<_, i64>(3)? as u64,
                    time: r.get::<_, Option<f64>>(4)?,
                    offset: r.get::<_, i64>(5)?,
                    stream: r.get::<_, Option<i64>>(6)?.unwrap_or(0),
                    script: r.get::<_, Option<i64>>(8)?.unwrap_or(0) == 603,
                    flag: r.get::<_, i64>(9)?.clamp(0, 255) as u8,
                    extra: r.get::<_, i64>(10)?.clamp(0, 255) as u8,
                    variant: r.get::<_, i64>(11)?.clamp(0, 255) as u8,
                })
            })
            .map_err(|e| e.to_string())?;
        for h in it {
            hits.push(h.map_err(|e| e.to_string())?);
        }
    }

    let mut msgs = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT text,packet_offset,ts FROM chat_messages
                 WHERE session_id=?1 AND packet_offset IS NOT NULL ORDER BY packet_offset",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![sid], |r| {
                let stamp: String = r.get::<_, String>(2)?;
                Ok(Msg {
                    text: r.get::<_, String>(0)?,
                    offset: r.get::<_, i64>(1)?,
                    time: parse_msk_stamp(&stamp),
                })
            })
            .map_err(|e| e.to_string())?;
        for m in it {
            msgs.push(m.map_err(|e| e.to_string())?);
        }
    }
    // Если чат ещё не попал в базу (например, файл появился после первого
    // импорта), читаем `чат_весь.csv` напрямую: оттуда берутся появление и
    // убийство дракона.
    if msgs.is_empty() {
        if let Ok((h, rows)) = crate::read_csv(&Path::new(session_path).join("чат_весь.csv")) {
            let text_col = h.iter().position(|c| c == "текст");
            let off_col = h.iter().position(|c| c == "смещение");
            let time_col = h
                .iter()
                .position(|c| c.eq_ignore_ascii_case("Время МСК"))
                .or_else(|| h.iter().position(|c| c.eq_ignore_ascii_case("время")));
            if let (Some(tc), Some(oc)) = (text_col, off_col) {
                for r in rows {
                    if let (Some(text), Some(off)) = (r.get(tc), r.get(oc)) {
                        if let Ok(offset) = off.trim().parse::<i64>() {
                            msgs.push(Msg {
                                text: text.clone(),
                                offset,
                                time: time_col
                                    .and_then(|i| r.get(i))
                                    .and_then(|t| parse_msk_stamp(t)),
                            });
                        }
                    }
                }
            }
        }
    }

    let mut chars = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT id,nickname,class,guild_id FROM characters")
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    (
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<i64>>(3)?.unwrap_or(0) as u32,
                    ),
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in it {
            let (id, v) = row.map_err(|e| e.to_string())?;
            chars.insert(id, v);
        }
    }
    add_pet_chars(&conn, sid, &mut chars);

    let mut guilds = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT id,name FROM guilds")
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        for row in it {
            let (id, name) = row.map_err(|e| e.to_string())?;
            guilds.insert(id, name);
        }
    }

    let (aliases, classes, _) = load_identity_fallbacks(db);
    for (id, nick) in aliases {
        let e = chars
            .entry(id)
            .or_insert_with(|| (String::new(), String::new(), 0));
        if e.0.is_empty() {
            e.0 = nick;
        }
    }
    for (id, class) in classes {
        let e = chars
            .entry(id)
            .or_insert_with(|| (String::new(), String::new(), 0));
        if e.1.is_empty() {
            e.1 = class;
        }
    }

    Ok(Some((sid, hits, msgs, chars, guilds)))
}

/// Запасные ники/классы/гильдии для персонажей, которых нет в `characters`.
fn load_identity_fallbacks(
    db: &Db,
) -> (
    HashMap<u32, String>,
    HashMap<u32, String>,
    HashMap<u32, String>,
) {
    let mut names = HashMap::new();
    if let Ok(mut stmt) = db
        .connection()
        .prepare("SELECT character_id,nickname FROM character_names ORDER BY first_seen")
    {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?))
        }) {
            for (id, nick) in rows.flatten() {
                if !nick.trim().is_empty() {
                    names.insert(id, nick);
                }
            }
        }
    }
    let mut classes = HashMap::new();
    if let Ok(mut stmt) = db
        .connection()
        .prepare("SELECT character_id,class FROM character_classes ORDER BY first_seen")
    {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?))
        }) {
            for (id, class) in rows.flatten() {
                if !class.trim().is_empty() {
                    classes.insert(id, class);
                }
            }
        }
    }
    let mut guild_names = HashMap::new();
    if let Ok(mut stmt) = db.connection().prepare(
        "SELECT gm.character_id,g.name FROM guild_membership gm
         JOIN guilds g ON g.id=gm.guild_id ORDER BY gm.seen_at",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?))
        }) {
            for (id, guild) in rows.flatten() {
                if !guild.trim().is_empty() {
                    guild_names.insert(id, guild);
                }
            }
        }
    }
    (names, classes, guild_names)
}

/// Имена навыков из справочника (импорт из PWtool), если он есть.
fn load_skill_names(db: &Db) -> HashMap<u32, String> {
    let mut out = HashMap::new();
    if let Ok(mut stmt) = db.connection().prepare("SELECT id,name FROM skill_names") {
        if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))) {
            for (id, name) in rows.flatten() {
                out.insert(id as u32, name);
            }
        }
    }
    out
}

/// Убрать повторные удары, записанные разными соединениями объединённой записи.
///
/// В обычной записи все удары идут одним потоком, поэтому дубликатов нет.
/// В объединённой один и тот же удар виден нескольким наблюдателям, а их часы
/// расходятся до ~1,7 с. Ключ удара — атакующий, цель, навык и урон; повтор
/// засчитывается, только если он пришёл из другого потока не позже 2 с.
/// Одинаковые удары внутри одного потока остаются: это реальные повторы.
fn dedup_stream_hits(mut hits: Vec<Hit>) -> Vec<Hit> {
    const TOL: f64 = 2.0;
    hits.sort_by(|a, b| {
        a.time
            .unwrap_or(f64::INFINITY)
            .partial_cmp(&b.time.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.offset.cmp(&b.offset))
    });
    // Часы наблюдателей расходятся на секунды: выравниваем потоки, иначе
    // один и тот же удар остаётся дважды.
    let shifts = clock_shifts_from(hits.iter().filter_map(|h| {
        h.time.map(|t| {
            (
                (0usize, h.stream),
                t,
                (hit_actor(h), h.target, h.skill, h.damage),
            )
        })
    }));
    let norm = |stream: i64, t: f64| t - shifts.get(&(0usize, stream)).copied().unwrap_or(0.0);
    let mut recent: HashMap<(u32, u32, u32, u64, u8, u8, u8), Vec<(f64, i64)>> = HashMap::new();
    let mut out = Vec::with_capacity(hits.len());
    for h in hits {
        let Some(t) = h.time else {
            out.push(h);
            continue;
        };
        let nt = norm(h.stream, t);
        let key = (
            hit_actor(&h),
            h.target,
            h.skill,
            h.damage,
            h.flag,
            h.extra,
            h.variant,
        );
        let entries = recent.entry(key).or_default();
        entries.retain(|(et, _)| t - *et <= 15.0);
        let duplicate = entries
            .iter()
            .any(|(et, es)| *es != h.stream && (nt - norm(*es, *et)).abs() <= TOL);
        if duplicate {
            continue;
        }
        entries.push((t, h.stream));
        out.push(h);
    }
    out
}

/// Клан каждого персонажа по свидетельствам выбранной записи.
///
/// Приоритет только по данным этой сессии:
/// 1. состав клана (`clan.csv` → `clan_members`;
/// 2. `role_clan` этой записи (пакет 4817, точный ID клана);
/// 3. `appearance_guilds` этой записи (блок гильдии в записях появления);
/// 4. `guild_membership` этой сессии (карточки, мастера гильдий и т.п.).
///
/// Глобальная `characters.guild_id` здесь не используется: она хранит
/// последний замеченный клан и приводила к тому, что игрок в отчёте одной
/// записи получал клан из другой. Если в самой записи свидетельств нет,
/// персонаж остаётся без клана и не приписывается ни одной стороне.
fn session_clan_map(
    db: &Db,
    sid: i64,
    _chars: &HashMap<u32, (String, String, u32)>,
    guilds: &HashMap<u32, String>,
) -> HashMap<u32, String> {
    let conn = db.connection();
    let name_of = |gid: u32| -> String { guilds.get(&gid).cloned().unwrap_or_default() };
    let mut out: HashMap<u32, String> = HashMap::new();

    // 1. Состав клана этой записи. Гильдию состава берём по членству
    //    Eternals/Aura этой сессии, иначе — по мастеру из списка гильдий.
    if let Ok(mut stmt) = conn.prepare(
        "SELECT cm.character_id, g.name
         FROM clan_members cm
         JOIN guild_membership gm
           ON gm.character_id=cm.character_id AND gm.session_id=cm.session_id
         JOIN guilds g ON g.id=gm.guild_id
         WHERE cm.session_id=?1 AND g.name IN (?2,?3)
         GROUP BY cm.character_id, g.name
         ORDER BY COUNT(*) DESC",
    ) {
        if let Ok(rows) = stmt.query_map(params![sid, OUR_CLAN, ENEMY_CLAN], |r| {
            Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?))
        }) {
            for (id, name) in rows.flatten() {
                out.entry(id).or_insert(name);
            }
        }
    }
    let roster_clan: Option<String> = conn
        .query_row(
            "SELECT g.name FROM guilds g
             JOIN clan_members cm ON cm.character_id=g.master_id
             WHERE cm.session_id=?1 AND g.name IN (?2,?3)
             ORDER BY g.members DESC LIMIT 1",
            params![sid, OUR_CLAN, ENEMY_CLAN],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if let Some(name) = roster_clan {
        if let Ok(mut stmt) =
            conn.prepare("SELECT character_id FROM clan_members WHERE session_id=?1")
        {
            if let Ok(rows) = stmt.query_map(params![sid], |r| r.get::<_, i64>(0)) {
                for id in rows.flatten() {
                    out.entry(id as u32).or_insert_with(|| name.clone());
                }
            }
        }
    }

    // 2. Роль/клан этой записи (пакет 4817). Поле точное, но есть не у всех.
    if let Ok(mut stmt) = conn.prepare(
        "SELECT CAST(entity_key AS INTEGER), value
         FROM observations
         WHERE session_id=?1 AND parser='tables.role_clan' AND field='Клан'",
    ) {
        if let Ok(rows) = stmt.query_map(params![sid], |r| {
            Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?))
        }) {
            for (cid, value) in rows.flatten() {
                if out.contains_key(&cid) {
                    continue;
                }
                if let Ok(gid) = value.trim().parse::<u32>() {
                    let name = name_of(gid);
                    if !name.is_empty() {
                        out.insert(cid, name);
                    }
                }
            }
        }
    }

    // 3. Появления персонажей этой записи: блок гильдии, вес — «Повторов»
    //    (число записей с этой гильдией).
    let mut appearances: HashMap<u32, HashMap<u32, u32>> = HashMap::new();
    let mut observed_names: HashMap<u32, String> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT CAST(entity_key AS INTEGER), field, value
         FROM observations
         WHERE session_id=?1 AND parser='tables.appearance_guilds'
         ORDER BY id",
    ) {
        if let Ok(rows) = stmt.query_map(params![sid], |r| {
            Ok((
                r.get::<_, i64>(0)? as u32,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        }) {
            let mut pending: Option<(u32, u32)> = None;
            for (cid, field, value) in rows.flatten() {
                match field.as_str() {
                    "Гильдия" => {
                        if let Ok(gid) = value.trim().parse::<u32>() {
                            pending = Some((cid, gid));
                            if gid != 0 {
                                observed_names.entry(gid).or_default();
                            }
                        }
                    }
                    "Название" => {
                        if let Some((pc, gid)) = pending {
                            if pc == cid && gid != 0 && !value.trim().is_empty() {
                                observed_names.insert(gid, value.trim().to_string());
                            }
                        }
                    }
                    "Повторов" => {
                        if let Some((pc, gid)) = pending.take() {
                            if pc == cid && gid != 0 {
                                let weight = value.trim().parse::<u32>().unwrap_or(1).max(1);
                                *appearances
                                    .entry(cid)
                                    .or_default()
                                    .entry(gid)
                                    .or_default() += weight;
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    for (cid, counts) in appearances {
        if out.contains_key(&cid) {
            continue;
        }
        if let Some((gid, _)) = counts
            .iter()
            .max_by_key(|(gid, w)| (**w, std::cmp::Reverse(**gid)))
        {
            let mut name = name_of(*gid);
            if name.is_empty() {
                name = observed_names.get(gid).cloned().unwrap_or_default();
            }
            if !name.is_empty() {
                out.insert(cid, name);
            }
        }
    }

    // 4. Членство этой сессии: мастера гильдий, карточки и прочие точечные
    //    записи. Для оставшихся без иных свидетельств.
    let mut memberships: HashMap<u32, HashMap<u32, u32>> = HashMap::new();
    if let Ok(mut stmt) = conn
        .prepare("SELECT character_id, guild_id FROM guild_membership WHERE session_id=?1")
    {
        if let Ok(rows) = stmt.query_map(params![sid], |r| {
            Ok((r.get::<_, i64>(0)? as u32, r.get::<_, i64>(1)? as u32))
        }) {
            for (cid, gid) in rows.flatten() {
                if gid == 0 {
                    continue;
                }
                *memberships.entry(cid).or_default().entry(gid).or_default() += 1;
            }
        }
    }
    for (cid, counts) in memberships {
        if out.contains_key(&cid) {
            continue;
        }
        if let Some((gid, _)) = counts
            .iter()
            .max_by_key(|(gid, w)| (**w, std::cmp::Reverse(**gid)))
        {
            let name = name_of(*gid);
            if !name.is_empty() {
                out.insert(cid, name);
            }
        }
    }

    // 5. Питомцы/призывы наследуют клан владельца этой записи.
    if let Ok(mut stmt) = conn.prepare("SELECT wid,owner_id FROM pets WHERE session_id=?1") {
        if let Ok(rows) = stmt.query_map(params![sid], |r| {
            Ok((r.get::<_, i64>(0)? as u32, r.get::<_, i64>(1)? as u32))
        }) {
            for (wid, owner) in rows.flatten() {
                if let Some(clan) = out.get(&owner).cloned() {
                    out.insert(wid, clan);
                }
            }
        }
    }

    out
}

/// Персонажи, гильдии и карта кланов этой сессии (только свидетельства записи).
fn load_session_identity(
    db: &Db,
    sid: i64,
) -> (
    HashMap<u32, (String, String, u32)>,
    HashMap<u32, String>,
    HashMap<u32, String>,
) {
    let conn = db.connection();
    let mut chars: HashMap<u32, (String, String, u32)> = HashMap::new();
    if let Ok(mut stmt) =
        conn.prepare("SELECT id,nickname,class,COALESCE(guild_id,0) FROM characters")
    {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)? as u32,
                (
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)? as u32,
                ),
            ))
        }) {
            for (id, info) in rows.flatten() {
                chars.insert(id, info);
            }
        }
    }
    let mut guilds: HashMap<u32, String> = HashMap::new();
    if let Ok(mut stmt) = conn.prepare("SELECT id,name FROM guilds") {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?))
        }) {
            for (gid, name) in rows.flatten() {
                guilds.insert(gid, name);
            }
        }
    }
    let clan_map = session_clan_map(db, sid, &chars, &guilds);
    add_pet_chars(&conn, sid, &mut chars);
    (chars, guilds, clan_map)
}

/// Сырая смерть записи для подробностей дракона.
#[derive(Clone, Copy)]
struct RawDeath {
    time: f64,
    killer: u32,
    victim: u32,
    stream: i64,
}

/// Сырое событие навыка (эффект 139 или применение 85).
struct RawEvent {
    time: f64,
    source: u32,
    /// WID питомца/призыва, если событие его; `source` при этом владелец.
    pet: Option<u32>,
    target: u32,
    skill: u32,
}

impl RawEvent {
    fn actor(&self) -> u32 {
        self.pet.unwrap_or(self.source)
    }
}

/// Один раз прочитать смерти, эффекты и применения навыков записи.
#[allow(clippy::type_complexity)]
fn load_dragon_raw(
    conn: &rusqlite::Connection,
    sid: i64,
    lo: f64,
    hi: f64,
) -> (Vec<RawDeath>, Vec<RawEvent>, Vec<RawEvent>) {
    let pets = load_session_pets(conn, sid);
    let mut deaths = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT time,killer,victim,COALESCE(stream,0) FROM deaths
         WHERE session_id=?1 AND time BETWEEN ?2 AND ?3 ORDER BY time",
    ) {
        if let Ok(rows) = stmt.query_map(params![sid, lo, hi], |r| {
            Ok(RawDeath {
                time: r.get(0)?,
                killer: r.get::<_, i64>(1)? as u32,
                victim: r.get::<_, i64>(2)? as u32,
                stream: r.get(3)?,
            })
        }) {
            deaths.extend(rows.flatten());
        }
    }
    let mut effects = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT time,source,target,skill,source_owner FROM effect_events
         WHERE session_id=?1 AND time BETWEEN ?2 AND ?3 ORDER BY time",
    ) {
        if let Ok(rows) = stmt.query_map(params![sid, lo, hi], |r| {
            let source = r.get::<_, i64>(1)? as u32;
            let owner = r.get::<_, Option<i64>>(4)?;
            let (source, pet) = resolve_actor(source, owner, &pets);
            Ok(RawEvent {
                time: r.get(0)?,
                source,
                pet,
                target: r.get::<_, i64>(2)? as u32,
                skill: r.get::<_, i64>(3)? as u32,
            })
        }) {
            effects.extend(rows.flatten());
        }
    }
    let mut casts = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT time,source,target,skill,source_owner FROM skill_casts
         WHERE session_id=?1 AND time BETWEEN ?2 AND ?3 ORDER BY time",
    ) {
        if let Ok(rows) = stmt.query_map(params![sid, lo, hi], |r| {
            let source = r.get::<_, i64>(1)? as u32;
            let owner = r.get::<_, Option<i64>>(4)?;
            let (source, pet) = resolve_actor(source, owner, &pets);
            Ok(RawEvent {
                time: r.get(0)?,
                source,
                pet,
                target: r.get::<_, i64>(2)? as u32,
                skill: r.get::<_, i64>(3)? as u32,
            })
        }) {
            casts.extend(rows.flatten());
        }
    }
    (deaths, effects, casts)
}

/// Свой персонаж каждого потока для `BE_KILLED` без ID жертвы.
///
/// В объединённой записи несколько наблюдателей: смерть из cmd 28 относится
/// к потоку, в котором записана, а не к основному записывающему. Свой WID
/// потока — записывающий, если он виден в позициях, иначе первый персонаж.
fn self_ids_by_stream(
    conn: &rusqlite::Connection,
    sid: i64,
    deaths: &[RawDeath],
    recorder: Option<u32>,
) -> HashMap<i64, u32> {
    let mut out = HashMap::new();
    let streams: BTreeSet<i64> = deaths
        .iter()
        .filter(|d| d.victim == 0)
        .map(|d| d.stream)
        .collect();
    for stream in streams {
        if let Some(r) = recorder {
            let seen: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM positions
                     WHERE session_id=?1 AND stream=?2 AND character_id=?3)",
                    params![sid, stream, r as i64],
                    |row| row.get(0),
                )
                .unwrap_or(false);
            if seen {
                out.insert(stream, r);
                continue;
            }
        }
        // В обычной записи поток 0: без записывающего жертву не угадать.
        if stream <= 0 {
            continue;
        }
        if let Ok(id) = conn.query_row(
            "SELECT character_id FROM positions
             WHERE session_id=?1 AND stream=?2 ORDER BY time LIMIT 1",
            params![sid, stream],
            |row| row.get::<_, i64>(0),
        ) {
            out.insert(stream, id as u32);
        }
    }
    out
}

/// Позиции нужных персонажей записи: только они нужны для радиуса и времени.
fn load_positions_for(
    conn: &rusqlite::Connection,
    sid: i64,
    ids: &BTreeSet<u32>,
) -> HashMap<u32, Vec<(f64, f32, f32)>> {
    let mut out: HashMap<u32, Vec<(f64, f32, f32)>> = HashMap::new();
    if ids.is_empty() {
        return out;
    }
    let marks = vec!["?"; ids.len()].join(",");
    let sql = format!(
        "SELECT character_id,x,z,time FROM positions
         WHERE session_id=?1 AND time IS NOT NULL AND character_id IN ({marks}) ORDER BY time"
    );
    let Ok(mut stmt) = conn.prepare(&sql) else {
        return out;
    };
    let mut vals: Vec<i64> = Vec::with_capacity(ids.len() + 1);
    vals.push(sid);
    vals.extend(ids.iter().map(|v| *v as i64));
    if let Ok(rows) = stmt.query_map(rusqlite::params_from_iter(vals.iter()), |r| {
        Ok((
            r.get::<_, i64>(0)? as u32,
            r.get::<_, f64>(1)? as f32,
            r.get::<_, f64>(2)? as f32,
            r.get::<_, f64>(3)?,
        ))
    }) {
        for (id, x, z, t) in rows.flatten() {
            out.entry(id).or_default().push((t, x, z));
        }
    }
    out
}

/// Последняя позиция не позже `t` (или первая, если раньше данных нет).
fn nearest_xz(points: &[(f64, f32, f32)], t: f64) -> Option<(f32, f32)> {
    let i = points.partition_point(|(pt, _, _)| *pt <= t);
    if i > 0 {
        let (_, x, z) = points[i - 1];
        Some((x, z))
    } else {
        points.first().map(|(_, x, z)| (*x, *z))
    }
}

fn within_radius(a: (f32, f32), b: (f32, f32), radius: f32) -> bool {
    let (dx, dz) = (a.0 - b.0, a.1 - b.1);
    dx * dx + dz * dz <= radius * radius
}

/// Радиус «рядом с драконом» для таблицы павших: 300 юнитов.
pub const DRAGON_NEAR_RADIUS: f32 = 300.0;

/// Известные массовые навыки ГВГ (подтверждены в docs/ГВГ.md и разборах).
/// «Покров света» сюда не входит: у него отдельная таблица по кланам.
const MASS_SKILLS: &[u32] = &[3568, 3754, 4061];

/// Жёсткий контроль, из-за которого нельзя бить: в отличие от баффов
/// «Затмение»/«Блуждающий призрак» из общего списка `CONTROL_SKILLS`.
const HARD_CC_SKILLS: &[u32] = &[1826, 1929, 1930, 2252, 2253, 3218];

/// Навыки-провокации Оборотня («Дразнящий шлепок», «Призывный рык» и
/// варианты): цель не может бить никого, кроме наложившего эффект.
const TAUNT_SKILLS: &[u32] = &[
    1830, 185, 534, 535, 3877, 3878, 3879, 3880, 3881, 3882, 2116, 2117,
];

/// Длительность провокации по умолчанию: 8 с; «Великий дразнящий шлепок»
/// с сапфировой руной (ID 3880) — 4 с.
fn taunt_duration(skill: u32) -> f64 {
    if skill == 3880 { 4.0 } else { 8.0 }
}

fn is_taunt_skill(skill: u32, skill_names: &HashMap<u32, String>) -> bool {
    if TAUNT_SKILLS.contains(&skill) {
        return true;
    }
    skill_names
        .get(&skill)
        .map(|name| {
            let n = name.to_lowercase();
            (n.contains("дразнящ") && n.contains("шлеп"))
                || n.contains("призывный рык")
                || n.contains("провокац")
        })
        .unwrap_or(false)
}

/// Статусы, при которых контроль/провокация может не пройти:
/// «Свобода выбора» (474), «Уверенность» (88), «Неуязвимость» (76),
/// «Щит жизни» (406), «Боевая позиция» (444), «Неукротимость» (630) и др.
/// Дополняется описаниями из `team_states.json` про иммунитет к негативным
/// эффектам / «Призывному рыку».
fn anti_control_ids() -> &'static HashSet<u16> {
    static IDS: std::sync::OnceLock<HashSet<u16>> = std::sync::OnceLock::new();
    IDS.get_or_init(|| {
        let mut set: HashSet<u16> = [
            76u16, 88, 154, 158, 204, 220, 341, 406, 408, 444, 470, 474, 559, 630,
        ]
        .into_iter()
        .collect();
        let raw = include_str!("../../src/data/team_states.json");
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(raw) {
            if let Some(states) = v.get("states").and_then(|s| s.as_object()) {
                for (k, val) in states {
                    let Ok(id) = k.parse::<u16>() else { continue };
                    let desc = val
                        .get("desc")
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_lowercase();
                    if desc.contains("иммунитет к негативным")
                        || desc.contains("иммунитет к большинству негативных")
                        || desc.contains("избежать наложения большинства негативных")
                        || desc.contains("отражает негативные эффекты")
                        || desc.contains("предотвращает получение урона и негативных эффектов")
                        || desc.contains("иммунитет к умению призывный рык")
                    {
                        set.insert(id);
                    }
                }
            }
        }
        set
    })
}

/// Снимки активных статусов `cmd 125` по цели: только антиконтроль/иммунитет
/// с временем окончания. Нужны, чтобы не считать провокацию прошедшей, если
/// цель в этот момент была под иммунитетом к контролю.
#[derive(Default)]
struct StatusIndex {
    anti: HashMap<u32, Vec<(f64, Vec<(u16, Option<u32>)>)>>,
}

impl StatusIndex {
    fn immune_at(&self, target: u32, time: f64) -> bool {
        let Some(list) = self.anti.get(&target) else {
            return false;
        };
        let ids = anti_control_ids();
        let has_active = |snap: &(f64, Vec<(u16, Option<u32>)>)| {
            snap.1.iter().any(|(id, expires)| {
                ids.contains(id) && expires.map_or(true, |e| e as f64 + 0.5 >= time)
            })
        };
        // Последний полный снимок 125 не позже момента эффекта (+небольшой запас).
        let idx = list.partition_point(|x| x.0 <= time + 0.25);
        if idx > 0 {
            let snap = &list[idx - 1];
            if time - snap.0 <= 5.0 {
                return has_active(snap);
            }
        }
        // Если предыдущего снимка нет, допускаем ближайший после (в пределах 1 с).
        if let Some(snap) = list.get(idx) {
            if snap.0 - time <= 1.0 && has_active(snap) {
                return true;
            }
        }
        false
    }
}

/// Прочитать `cmd 125` из сырых потоков записи (если они есть рядом).
/// Это только для проверки антиконтроля перед строкой провокации в «Контроле».
fn load_status_index(session_path: &str) -> StatusIndex {
    let dir = Path::new(session_path);
    if !dir.is_dir() {
        return StatusIndex::default();
    }
    let Some(times) = crate::sidecar_times(dir) else {
        return StatusIndex::default();
    };
    let streams = if dir.join("расшифровка").is_dir() {
        dir.join("расшифровка")
    } else {
        dir.to_path_buf()
    };
    let Ok(rd) = std::fs::read_dir(&streams) else {
        return StatusIndex::default();
    };
    let ids = anti_control_ids();
    let mut out = StatusIndex::default();
    for ent in rd.flatten() {
        let name = ent.file_name().to_string_lossy().to_string();
        let idx = if name == "s2c.bin" {
            if times.contains_key(&0) {
                Some(0)
            } else if times.len() == 1 {
                times.keys().next().copied()
            } else {
                None
            }
        } else if let Some(rest) = name.strip_prefix("s2c_").and_then(|s| s.strip_suffix(".bin")) {
            rest.parse::<usize>().ok()
        } else {
            None
        };
        let Some(idx) = idx else { continue };
        let Some(tmap) = times.get(&idx) else { continue };
        let Ok(buf) = std::fs::read(ent.path()) else { continue };
        if buf.len() < 2 {
            continue;
        }
        let mut cursor = tmap.cursor("s2c");
        let (_scan, packets) = crate::parse::frame::expand(&buf, &mut cursor);
        for ev in crate::parse::icon_states::extract(&buf, &packets) {
            let Some(time) = ev.time else { continue };
            let active: Vec<(u16, Option<u32>)> = ev
                .states
                .into_iter()
                .filter(|s| ids.contains(&s.id))
                .map(|s| (s.id, s.expires_at))
                .collect();
            out.anti
                .entry(ev.target & 0x7FFF_FFFF)
                .or_default()
                .push((time, active));
        }
    }
    for list in out.anti.values_mut() {
        list.sort_by(|a, b| {
            a.0.partial_cmp(&b.0)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
    }
    out
}

/// Жёсткий контроль или провокация: оба попадают в таблицу «Контроль».
fn is_control_skill(skill: u32, skill_names: &HashMap<u32, String>) -> bool {
    HARD_CC_SKILLS.contains(&skill) || is_taunt_skill(skill, skill_names)
}

/// Время действия «Смертельной связи»: 15 с у «Яньфу», 10 с у базовой.
fn deadly_link_duration(skill: u32) -> f64 {
    if skill == 1876 { 10.0 } else { 15.0 }
}

/// Навык известен как массовый: по списку или по названию в справочнике.
fn known_mass_skill(skill: u32, skill_names: &HashMap<u32, String>) -> bool {
    if MASS_SKILLS.contains(&skill) {
        return true;
    }
    skill_names
        .get(&skill)
        .map(|name| {
            let n = name.to_lowercase();
            n.contains("масс") || n.contains("по области") || n.contains("област")
        })
        .unwrap_or(false)
}

fn control_name(skill: u32, skill_names: &HashMap<u32, String>) -> String {
    skill_names
        .get(&skill)
        .cloned()
        .unwrap_or_else(|| format!("навык {skill}"))
}

/// Порядок выбора строки павшего: смерть в бою важнее смерти до дракона,
/// из двух смертей до дракона ближе к нему, из двух в бою — раньше.
fn casualty_rank(t: Option<f64>) -> (u8, f64) {
    match t {
        Some(v) if v >= 0.0 => (0, v),
        Some(v) => (1, -v),
        None => (2, f64::INFINITY),
    }
}

/// Подробности одного дракона: павшие/в контроле, контроль по парам и
/// массовые навыки.
///
/// Ноль времени — первый удар по дракону (`first`): до боя время
/// отрицательное. Дракон закрывается последним ударом (`end`), массовые
/// навыки считаются только в окне `[first, end]`.
#[allow(clippy::too_many_arguments)]
fn dragon_extras(
    conn: &rusqlite::Connection,
    sid: i64,
    mob: u32,
    first: f64,
    end: f64,
    // Начало окна «за 25 с до дракона»: не раньше конца предыдущего дракона.
    pre_start: f64,
    windowed: &[&Hit],
    session_hits: &[Hit],
    deaths: &[RawDeath],
    effects: &[RawEvent],
    casts: &[RawEvent],
    chars: &HashMap<u32, (String, String, u32)>,
    clan_map: &HashMap<u32, String>,
    skill_names: &HashMap<u32, String>,
    deadly_ids: &HashSet<u32>,
    self_by_stream: &HashMap<i64, u32>,
    recorder: Option<u32>,
    statuses: &StatusIndex,
) -> (Vec<GvgDragonCasualty>, Vec<GvgDragonControl>, Vec<GvgDragonMass>) {
    let side = |id: u32| -> bool {
        matches!(
            clan_map.get(&id).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        )
    };
    let nick_of = |id: u32| -> String {
        chars
            .get(&id)
            .map(|(n, _, _)| n.clone())
            .unwrap_or_else(|| {
                if id == 0 {
                    "неизвестно".to_string()
                } else {
                    format!("id {id}")
                }
            })
    };
    let class_of = |id: u32| chars.get(&id).map(|(_, c, _)| c.clone()).unwrap_or_default();
    let clan_of = |id: u32| -> String {
        if let Some(name) = clan_map.get(&id) {
            name.clone()
        } else if is_nonplayer(id) {
            "Не игрок".to_string()
        } else {
            String::new()
        }
    };
    // Свои для правила «не урон по своим»: та же гильдия/сторона.
    let is_ally = |a: u32, b: u32| -> bool {
        matches!(
            (clan_map.get(&a), clan_map.get(&b)),
            (Some(x), Some(y)) if x == y
        )
    };
    let damage_until = |pid: u32, cutoff: f64| -> (u64, usize) {
        windowed
            .iter()
            .filter(|h| h.attacker == pid && h.time.map(|t| t <= cutoff).unwrap_or(true))
            .fold((0u64, 0usize), |(d, n), h| (d + h.damage, n + 1))
    };

    // Смерти с жертвой: BE_KILLED без ID привязывается к своему персонажу потока.
    let resolved: Vec<RawDeath> = deaths
        .iter()
        .filter_map(|d| {
            let victim = if d.victim == 0 {
                self_by_stream.get(&d.stream).copied().or(recorder)?
            } else {
                d.victim
            };
            (victim != 0).then_some(RawDeath { victim, ..*d })
        })
        .collect();

    // Контроль: только чужой, известными контроль-навыками и провокацией.
    let mut control: Vec<(f64, u32, u32, u32)> = Vec::new();
    for e in effects {
        // «Проклятие небес»/«Затмение» на себе — пассивный щит или бафф.
        if e.time < pre_start
            || e.time > end
            || !is_control_skill(e.skill, skill_names)
            || e.source == e.target
        {
            continue;
        }
        if e.target == 0
            || is_nonplayer(e.target)
            || !side(e.target)
            || !side(e.source)
            || is_ally(e.source, e.target)
        {
            continue;
        }
        if is_taunt_skill(e.skill, skill_names) {
            // 139 по «Призывному рыку» / «Дразнящему шлепку» / «Провокации» —
            // ещё не гарантия агра: цель могла быть в антиконтроле. Если в 125
            // виден активный иммунитет или цель в окне эффекта бьёт кого-то
            // кроме провокатора, агр не сработал (или не удержался).
            if statuses.immune_at(e.target, e.time) {
                continue;
            }
            let duration = taunt_duration(e.skill);
            let source_actor = e.actor();
            let escaped = session_hits.iter().any(|h| {
                h.attacker == e.target
                    && h.target != source_actor
                    && h.target != e.source
                    && h.damage > 0
                    && h.time
                        .map(|t| t >= e.time && t <= e.time + duration)
                        .unwrap_or(false)
            });
            if escaped {
                continue;
            }
        }
        control.push((e.time, e.actor(), e.target, e.skill));
    }
    let control_names = |victim: u32, until: f64| -> String {
        let mut names = BTreeSet::new();
        for (t, _, target, skill) in &control {
            if *target == victim && *t <= until {
                names.insert(control_name(*skill, skill_names));
            }
        }
        names.into_iter().collect::<Vec<_>>().join(", ")
    };

    // Позиции жертв, дракона и записывающего.
    let mut ids: BTreeSet<u32> = BTreeSet::new();
    ids.insert(mob);
    ids.insert(mob & 0x7FFF_FFFF);
    for d in &resolved {
        if d.time >= pre_start && d.time <= end {
            ids.insert(d.victim);
        }
    }
    if let Some(r) = recorder {
        ids.insert(r);
    }
    let positions = load_positions_for(conn, sid, &ids);
    let empty: Vec<(f64, f32, f32)> = Vec::new();
    let dragon_pos = positions
        .get(&mob)
        .or_else(|| positions.get(&(mob & 0x7FFF_FFFF)))
        .unwrap_or(&empty);
    let recorder_pos: Vec<(f64, f32, f32)> = recorder
        .and_then(|r| positions.get(&r).cloned())
        .unwrap_or_default();

    let mut rows: BTreeMap<u32, GvgDragonCasualty> = BTreeMap::new();
    let mut last_death: HashMap<u32, (f64, i64)> = HashMap::new();
    let mut sorted: Vec<&RawDeath> = resolved
        .iter()
        .filter(|d| {
            d.time >= pre_start
                && d.time <= end
                && !is_nonplayer(d.victim)
                && (side(d.victim) || Some(d.victim) == recorder)
        })
        .collect();
    sorted.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal));
    for d in sorted {
        // Одна смерть видна нескольким потокам объединённой записи.
        if let Some((t, stream)) = last_death.get(&d.victim) {
            if *stream != d.stream && (d.time - *t).abs() <= 5.0 {
                continue;
            }
        }
        last_death.insert(d.victim, (d.time, d.stream));
        let (damage, hits) = damage_until(d.victim, d.time);
        let t = d.time - first;
        if d.time < first {
            // Умер до дракона: считаем, только если был рядом с ним.
            let vpos = positions.get(&d.victim).and_then(|p| nearest_xz(p, d.time));
            if let Some(vp) = vpos {
                // «Рядом» — вокруг записывающего рядом с драконом; его трек
                // плотный, позиция дракона бывает всего из пары точек.
                let anchor =
                    nearest_xz(&recorder_pos, d.time).or_else(|| nearest_xz(dragon_pos, d.time));
                if let Some(ap) = anchor {
                    if !within_radius(vp, ap, DRAGON_NEAR_RADIUS) {
                        continue;
                    }
                }
            }
        } else if damage == 0 {
            // В бою показываем только тех, кто успел нанести урон.
            continue;
        }
        let ctrl = control_names(d.victim, d.time);
        let row = GvgDragonCasualty {
            id: d.victim,
            nick: nick_of(d.victim),
            class: class_of(d.victim),
            clan: clan_of(d.victim),
            t: Some(t),
            time_text: msk_time(d.time),
            killer: d.killer,
            killer_nick: if is_nonplayer(d.killer) {
                "моб/не игрок".to_string()
            } else if d.killer == 0 || d.killer == u32::MAX {
                "неизвестно".to_string()
            } else {
                nick_of(d.killer)
            },
            killer_class: class_of(d.killer),
            killer_clan: clan_of(d.killer),
            damage,
            hits,
            controlled: !ctrl.is_empty(),
            control: ctrl,
        };
        match rows.get_mut(&d.victim) {
            Some(old) => {
                old.damage = old.damage.max(row.damage);
                old.hits = old.hits.max(row.hits);
                old.controlled |= row.controlled;
                if old.control.is_empty() {
                    old.control = row.control.clone();
                }
                if casualty_rank(row.t) < casualty_rank(old.t) {
                    let (damage, hits, control, controlled) =
                        (old.damage, old.hits, old.control.clone(), old.controlled);
                    *old = row;
                    old.damage = old.damage.max(damage);
                    old.hits = old.hits.max(hits);
                    old.controlled |= controlled;
                    if old.control.is_empty() {
                        old.control = control;
                    }
                }
            }
            None => {
                rows.insert(d.victim, row);
            }
        }
    }

    // Контроль без смерти: персонаж не нанёс дракону ни одного удара.
    let controlled_ids: BTreeSet<u32> = control.iter().map(|(_, _, target, _)| *target).collect();
    for id in controlled_ids {
        if rows.contains_key(&id) || damage_until(id, end).0 > 0 {
            continue;
        }
        rows.insert(
            id,
            GvgDragonCasualty {
                id,
                nick: nick_of(id),
                class: class_of(id),
                clan: clan_of(id),
                t: None,
                time_text: String::new(),
                killer: 0,
                killer_nick: String::new(),
                killer_class: String::new(),
                killer_clan: String::new(),
                damage: 0,
                hits: 0,
                controlled: true,
                control: control_names(id, end),
            },
        );
    }

    let mut list: Vec<GvgDragonCasualty> = rows.into_values().collect();
    list.sort_by(|a, b| {
        a.t.unwrap_or(f64::INFINITY)
            .partial_cmp(&b.t.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.nick.cmp(&b.nick))
    });

    // Контроль по парам: от кого, по кому, каким навыком и до какого момента.
    // Конец контроля отдельным пакетом не приходит: это смерть, следующее
    // действие цели или конец боя.
    let action_after = |id: u32, from: f64| -> f64 {
        let hit = session_hits
            .iter()
            .filter(|h| h.attacker == id)
            .filter_map(|h| h.time.filter(|t| *t > from))
            .fold(f64::INFINITY, f64::min);
        let cast = casts
            .iter()
            .chain(effects.iter())
            .filter(|e| e.source == id)
            .filter_map(|e| (e.time > from).then_some(e.time))
            .fold(f64::INFINITY, f64::min);
        hit.min(cast)
    };
    let death_after = |id: u32, from: f64| -> f64 {
        resolved
            .iter()
            .filter(|d| d.victim == id && d.time >= from && d.time <= end)
            .map(|d| d.time)
            .fold(f64::INFINITY, f64::min)
    };
    let mut controls: Vec<GvgDragonControl> = control
        .iter()
        .map(|(time, source, target, skill)| {
            let to = if is_taunt_skill(*skill, skill_names) {
                // Провокация длится фиксированное время; удар по самому
                // оборотню/провокатору разрешён и не обрывает эффект.
                (*time + taunt_duration(*skill))
                    .min(death_after(*target, *time))
                    .min(end)
            } else {
                death_after(*target, *time)
                    .min(action_after(*target, *time))
                    .min(end)
            };
            let name = control_name(*skill, skill_names);
            GvgDragonControl {
                source: *source,
                source_nick: nick_of(*source),
                source_class: class_of(*source),
                source_clan: clan_of(*source),
                target: *target,
                target_nick: nick_of(*target),
                target_class: class_of(*target),
                target_clan: clan_of(*target),
                skill: *skill,
                skill_name: name.clone(),
                control: name,
                from: *time - first,
                to: to - first,
                duration: (to - *time).max(0.0),
            }
        })
        .collect();
    controls.sort_by(|a, b| a.from.partial_cmp(&b.from).unwrap_or(std::cmp::Ordering::Equal));
    let mut dedup: Vec<GvgDragonControl> = Vec::new();
    for c in controls {
        if let Some(e) = dedup.iter_mut().find(|e| {
            e.source == c.source
                && e.target == c.target
                && e.skill == c.skill
                && (e.from - c.from).abs() <= 2.0
        }) {
            if c.to > e.to {
                e.to = c.to;
                e.duration = (e.to - e.from).max(0.0);
            }
        } else {
            dedup.push(c);
        }
    }
    let controls = dedup;

    // Кто бил дракона: по этому признаку «Смертельная связь» (self-бафф)
    // считается использованной на драконе, хотя цель у неё всегда своя.
    let dragon_attackers: BTreeSet<u32> = windowed
        .iter()
        .filter(|h| h.target == mob)
        .map(|h| h.attacker)
        .collect();
    // Массовые навыки: события урона, эффектов и применений за время дракона.
    let mut by: BTreeMap<(u32, u32), Vec<(f64, u32)>> = BTreeMap::new();
    for h in session_hits {
        if is_nonplayer(h.attacker) || !side(h.attacker) {
            continue;
        }
        // Автоатака не бывает массовой, даже если за 2 с сменилось 3+ целей.
        if h.skill == 0 || crate::parse::effects::is_noise(h.skill) {
            continue;
        }
        if let Some(t) = h.time.filter(|t| *t >= first && *t <= end) {
            by.entry((hit_actor(h), h.skill)).or_default().push((t, h.target));
        }
    }
    for e in effects.iter().chain(casts.iter()) {
        // «Смертельная связь» вешается в момент начала боя: пара секунд
        // допуска, чтобы событие не потерялось на границе окна.
        let margin = if deadly_ids.contains(&e.skill) { 2.0 } else { 0.0 };
        if e.time < first - margin || e.time > end + margin || e.source == 0 || e.target == 0 {
            continue;
        }
        if is_nonplayer(e.source) || !side(e.source) || crate::parse::effects::is_noise(e.skill) {
            continue;
        }
        by.entry((e.actor(), e.skill))
            .or_default()
            .push((e.time, e.target));
    }
    let mut mass: Vec<GvgDragonMass> = Vec::new();
    for ((src, skill), mut evs) in by {
        evs.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        // Массовость считаем только по враждебным событиям: баффы своей пати,
        // лечение и self-эффекты массовыми не являются.
        let hostile: Vec<(f64, u32)> = evs
            .iter()
            .copied()
            .filter(|(_, t)| *t != src && (*t == mob || !is_ally(src, *t)))
            .collect();
        let targets: BTreeSet<u32> = hostile.iter().map(|(_, t)| *t).collect();
        // Максимум разных враждебных целей в скользящем окне 2 секунды.
        let mut burst = 0usize;
        let mut j = 0usize;
        let mut counts: HashMap<u32, usize> = HashMap::new();
        for i in 0..hostile.len() {
            while j < hostile.len() && hostile[j].0 <= hostile[i].0 + 2.0 {
                *counts.entry(hostile[j].1).or_default() += 1;
                j += 1;
            }
            burst = burst.max(counts.len());
            if let Some(n) = counts.get_mut(&hostile[i].1) {
                *n -= 1;
                if *n == 0 {
                    counts.remove(&hostile[i].1);
                }
            }
        }
        // «Смертельная связь» вешается на себя, поэтому «на драконе» для неё
        // означает участие в бою с драконом, а не цель-дракона.
        let deadly_skill = deadly_ids.contains(&skill);
        let on_dragon = evs.iter().any(|(_, t)| *t == mob)
            || (deadly_skill && dragon_attackers.contains(&src));
        let deadly = deadly_skill && on_dragon;
        let known = known_mass_skill(skill, skill_names) && !hostile.is_empty();
        let data_mass = burst >= 3;
        if !data_mass && !known && !deadly {
            continue;
        }
        let source = match (data_mass, known) {
            (true, true) => "данные+список",
            (true, false) => "данные",
            (false, true) => "список",
            (false, false) => "связь",
        };
        // «Смертельная связь»: сколько урона получил убийца за время
        // действия эффекта и сколько из него перенеслось на дракона.
        // Перенесённые удары приходят обычной автоатакой (skill=0) с
        // дополнительным признаком 0x10 в хвосте пакета урона.
        let (link_received, link_damage, link_hits, link_sources) = if deadly {
            let mut starts: Vec<f64> = effects
                .iter()
                .filter(|e| e.source == src && e.target == src && e.skill == skill)
                .filter_map(|e| {
                    (e.time >= first - 2.0 && e.time <= end + 2.0).then_some(e.time)
                })
                .collect();
            if starts.is_empty() {
                starts = casts
                    .iter()
                    .filter(|c| c.source == src && c.target == src && c.skill == skill)
                    .filter_map(|c| {
                        (c.time >= first - 2.0 && c.time <= end + 2.0).then_some(c.time)
                    })
                    .collect();
            }
            let duration = deadly_link_duration(skill);
            let active = |t: f64| {
                t <= end
                    && starts
                        .iter()
                        .any(|start| t >= *start && t <= *start + duration)
            };
            // Урон от самой цели-дракона не переносится (и в «получено» для
            // таблицы не учитывается). В Hit атакующий уже без старшего бита.
            let target_attacker = mob & 0x7FFF_FFFF;
            let incoming: Vec<&Hit> = session_hits
                .iter()
                .filter(|h| h.target == src && h.attacker != target_attacker && h.damage > 0)
                .filter(|h| h.time.map(active).unwrap_or(false))
                .collect();
            let received: u64 = incoming.iter().map(|h| h.damage).sum();
            let extras: Vec<&Hit> = session_hits
                .iter()
                .filter(|h| {
                    h.attacker == src
                        && h.target == mob
                        && h.extra == 0x10
                        && h.damage > 0
                        && h.time.map(active).unwrap_or(false)
                })
                .collect();
            let transferred: u64 = extras.iter().map(|h| h.damage).sum();
            let hits = extras.len();
            // Сопоставляем перенесённые удары с входящими по варианту и
            // времени (перенос приходит в ту же или следующую метку, обычно
            // 0–0.4 с). Так видно, от кого именно был перенесённый урон.
            let mut used = vec![false; incoming.len()];
            let mut by_src: BTreeMap<u32, (usize, u64, u64)> = BTreeMap::new();
            for ex in &extras {
                let mut best: Option<(f64, usize)> = None;
                if let Some(et) = ex.time {
                    for (i, inc) in incoming.iter().enumerate() {
                        if used[i] || inc.variant != ex.variant {
                            continue;
                        }
                        let Some(it) = inc.time else { continue };
                        if et < it - 0.05 || et - it > 0.65 {
                            continue;
                        }
                        let diff = (et - it).abs();
                        if best.map_or(true, |(b, _)| diff < b) {
                            best = Some((diff, i));
                        }
                    }
                }
                let acc = match best {
                    Some((_, i)) => {
                        used[i] = true;
                        by_src.entry(hit_actor(incoming[i])).or_default()
                    }
                    None => by_src.entry(0).or_default(),
                };
                acc.0 += 1;
                acc.1 += ex.damage;
                if let Some((_, i)) = best {
                    acc.2 += incoming[i].damage;
                }
            }
            let mut sources: Vec<GvgLinkSource> = by_src
                .into_iter()
                .map(|(id, (hits, transferred, received))| GvgLinkSource {
                    id,
                    nick: if id == 0 {
                        "неизвестно".to_string()
                    } else {
                        nick_of(id)
                    },
                    class: class_of(id),
                    hits,
                    transferred,
                    received,
                })
                .collect();
            sources.sort_by(|a, b| {
                b.transferred
                    .cmp(&a.transferred)
                    .then_with(|| b.hits.cmp(&a.hits))
                    .then_with(|| a.nick.cmp(&b.nick))
            });
            (received, transferred, hits, sources)
        } else {
            (0, 0, 0, Vec::new())
        };
        mass.push(GvgDragonMass {
            id: src,
            nick: nick_of(src),
            class: class_of(src),
            clan: clan_of(src),
            skill,
            skill_name: if skill == 0 {
                "Автоатака".to_string()
            } else {
                skill_names
                    .get(&skill)
                    .cloned()
                    .unwrap_or_else(|| format!("навык {skill}"))
            },
            targets: targets.len(),
            on_dragon,
            burst,
            source: source.to_string(),
            at: evs.first().map(|(t, _)| *t).unwrap_or(first) - first,
            deadly,
            link_received,
            link_damage,
            link_hits,
            link_sources,
        });
    }
    mass.sort_by(|a, b| {
        a.at.partial_cmp(&b.at)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.deadly.cmp(&a.deadly))
            .then_with(|| b.burst.cmp(&a.burst))
            .then_with(|| b.targets.cmp(&a.targets))
            .then_with(|| a.nick.cmp(&b.nick))
            .then_with(|| a.skill.cmp(&b.skill))
    });
    (list, controls, mass)
}

/// Собрать отчёт ГВГ по записи.
pub fn build(db: &Db, session_path: &str) -> Result<GvgReport, String> {
    let mut report = GvgReport {
        session: session_path.to_string(),
        events: Vec::new(),
        summary: GvgSummary::default(),
        note: "Цель удара — WID. Имя дракона и победа стороны взяты из системного чата. Оставлены только две стороны ГВГ: \
               Eternals и Aura; клан берётся из состава и наблюдений этой записи, а не из последнего известного клана в базе. \
               Повторные удары из разных потоков объединённой записи не складываются."
            .to_string(),
    };
    let Some((sid, hits, msgs, chars, guilds)) = load(db, session_path)? else {
        return Ok(report);
    };
    // Один и тот же удар из двух потоков объединённой записи — это не два
    // удара. Сначала снимаем дубликаты, затем оставляем только две стороны ГВГ.
    let clan_map = session_clan_map(db, sid, &chars, &guilds);
    let hits: Vec<Hit> = dedup_stream_hits(hits)
        .into_iter()
        .filter(|h| {
            is_nonplayer(h.attacker)
                || matches!(
                    clan_map.get(&h.attacker).map(String::as_str),
                    Some(OUR_CLAN) | Some(ENEMY_CLAN)
                )
        })
        .collect();
    let (spawns, wins) = parse_messages(&msgs);
    let locations = parse_locations(&msgs);
    let skill_names = load_skill_names(db);
    let mut god_ids: HashSet<u32> = skill_names
        .iter()
        .filter(|(_, name)| name.trim() == "Покров света")
        .map(|(id, _)| *id)
        .collect();
    if god_ids.is_empty() {
        god_ids.insert(6070);
    }
    // Все удары записи для массовых навыков: окно дракона фильтрует их по времени.
    let session_hits = &hits;
    let mut caps: HashMap<u32, usize> = HashMap::new();
    for h in &hits {
        if h.damage == CAP && h.target & 0x8000_0000 != 0 {
            *caps.entry(h.target).or_default() += 1;
        }
    }
    let mut mobs: Vec<u32> = caps
        .iter()
        .filter(|(_, c)| **c >= 20)
        .map(|(t, _)| *t)
        .collect();
    mobs.sort_by_key(|m| {
        hits.iter()
            .filter(|h| h.target == *m && h.damage == CAP)
            .map(|h| h.offset)
            .min()
            .unwrap_or(i64::MAX)
    });

    // Подробности драконов: смерти, эффекты контроля и массовые навыки.
    // Читаем только окрестности боёв, а не всю запись: у объединённой записи
    // эффектов бывают сотни тысяч.
    let conn = db.connection();
    let cap_span = hits
        .iter()
        .filter(|h| h.damage == CAP && mobs.contains(&h.target))
        .filter_map(|h| h.time)
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), t| {
            (lo.min(t), hi.max(t))
        });
    let (raw_lo, raw_hi) = if cap_span.0.is_finite() {
        // 150 с запаса: появление до первого удара (до 90 с) и 25 с до него.
        (cap_span.0 - 150.0, cap_span.1 + 60.0)
    } else {
        (-1e18, 1e18)
    };
    let (raw_deaths, raw_effects, raw_casts) = load_dragon_raw(conn, sid, raw_lo, raw_hi);
    let deadly_ids: HashSet<u32> = skill_names
        .iter()
        .filter(|(_, name)| name.to_lowercase().contains("смертельная связь"))
        .map(|(id, _)| *id)
        .collect();
    let status_index = if raw_effects
        .iter()
        .any(|e| is_taunt_skill(e.skill, &skill_names))
    {
        load_status_index(session_path)
    } else {
        StatusIndex::default()
    };
    // Окна «Смертельной связи»: self-эффект и длительность навыка.
    let mut link_windows_by_src: HashMap<u32, Vec<(f64, f64, u32)>> = HashMap::new();
    for e in &raw_effects {
        if e.source != 0 && e.source == e.target && deadly_ids.contains(&e.skill) {
            let duration = deadly_link_duration(e.skill);
            link_windows_by_src
                .entry(e.source)
                .or_default()
                .push((e.time, e.time + duration, e.skill));
        }
    }
    let recorder = recorder_identity(db, session_path).1;
    let self_by_stream = self_ids_by_stream(conn, sid, &raw_deaths, recorder);

    // Сообщение о появлении тратится один раз: иначе дракон без своего
    // сообщения получал бы появление предыдущего.
    let first_offsets: HashMap<u32, (i64, f64)> = mobs
        .iter()
        .filter_map(|m| {
            hits.iter()
                .filter(|h| h.target == *m && h.damage <= CAP && !is_nonplayer(h.attacker))
                .filter_map(|h| h.time.map(|t| (h.offset, t)))
                .min_by_key(|(off, _)| *off)
                .map(|(off, t)| (*m, (off, t)))
        })
        .collect();
    // Сопоставляем по точному времени чата: в объединённой записи смещения
    // потоков пересекаются, а одно и то же системное сообщение приходит
    // нескольким наблюдателям с разной задержкой. Дубликаты появления в
    // пределах 10 с объединяем и берём самое раннее сообщение.
    let mut spawn_events: Vec<(i64, String, f64)> = spawns
        .iter()
        .filter_map(|(off, name, time)| time.map(|t| (*off, name.clone(), t)))
        .collect();
    spawn_events.sort_by(|a, b| a.2.partial_cmp(&b.2).unwrap_or(std::cmp::Ordering::Equal));
    let mut spawn_times: Vec<(i64, String, f64)> = Vec::new();
    for ev in spawn_events {
        let duplicate = spawn_times.last().is_some_and(|last| {
            ev.2 - last.2 <= 10.0 && (ev.1.is_empty() || last.1.is_empty() || ev.1 == last.1)
        });
        if !duplicate {
            spawn_times.push(ev);
        }
    }
    let mut spawn_used = vec![false; spawn_times.len()];
    let mut mob_times: Vec<(u32, f64)> = first_offsets
        .iter()
        .map(|(m, (_, t))| (*m, *t))
        .collect();
    mob_times.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
    let mut spawn_for: HashMap<u32, (i64, String, f64)> = HashMap::new();
    for (m, ft) in mob_times {
        // Ближайшее ещё не занятое появление не позже первого удара.
        let pick = spawn_times
            .iter()
            .enumerate()
            .filter(|(i, (_, _, t))| !spawn_used[*i] && *t <= ft + 5.0 && ft - *t <= 600.0)
            .max_by(|a, b| {
                a.1 .2
                    .partial_cmp(&b.1 .2)
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
        if let Some((i, (off, name, t))) = pick {
            spawn_used[i] = true;
            spawn_for.insert(m, (*off, name.clone(), *t));
        }
    }
    // Конец предыдущего дракона: его бой не должен попасть в «25 с до».
    let mut prev_end = f64::NEG_INFINITY;

    let mut events: BTreeMap<String, Vec<GvgDragon>> = BTreeMap::new();
    let mut event_counters: BTreeMap<String, usize> = BTreeMap::new();
    for (_i, mob) in mobs.iter().enumerate() {
        let rs: Vec<&Hit> = hits
            .iter()
            .filter(|h| h.target == *mob && h.damage <= CAP && !is_nonplayer(h.attacker))
            .collect();
        if rs.is_empty() {
            continue;
        }
        let cap_times: Vec<f64> = rs
            .iter()
            .filter(|h| h.damage == CAP)
            .filter_map(|h| h.time)
            .collect();
        let (t_lo, t_hi) = if cap_times.is_empty() {
            (f64::NEG_INFINITY, f64::INFINITY)
        } else {
            (
                cap_times.iter().cloned().fold(f64::INFINITY, f64::min) - 3.0,
                cap_times.iter().cloned().fold(f64::NEG_INFINITY, f64::max) + 3.0,
            )
        };
        let windowed: Vec<&Hit> = rs
            .iter()
            .cloned()
            .filter(|h| h.time.map(|t| t >= t_lo && t <= t_hi).unwrap_or(false))
            .collect();
        let mut cnt: HashMap<u32, usize> = HashMap::new();
        for h in &windowed {
            *cnt.entry(hit_actor(h)).or_default() += 1;
        }
        let hits: Vec<&Hit> = windowed
            .iter()
            .cloned()
            .filter(|h| {
                let actor = hit_actor(h);
                cnt.get(&actor).copied().unwrap_or(0) >= 3 || chars.contains_key(&actor)
            })
            .collect();
        if hits.is_empty() {
            continue;
        }
        let first = hits
            .iter()
            .filter_map(|h| h.time)
            .fold(f64::INFINITY, f64::min);
        let first = if first.is_finite() { first } else { 0.0 };
        // Перенесённый «Смертельной связью» удар приходит как обычная
        // автоатака (skill=0, extra=0x10). В навыках по дракону показываем
        // его отдельным навыком связи, а не автоатакой.
        let hit_skill = |h: &Hit| -> u32 {
            if h.extra == 0x10 && h.skill == 0 {
                if let Some(t) = h.time {
                    if let Some(list) = link_windows_by_src.get(&h.attacker) {
                        if let Some((_, _, link_skill)) = list
                            .iter()
                            .find(|(start, end, _)| t >= *start - 0.01 && t <= *end + 0.01)
                        {
                            return *link_skill;
                        }
                    }
                }
            }
            h.skill
        };

        #[derive(Default)]
        struct P {
            recs: usize,
            pos: usize,
            zero: usize,
            dmg: u64,
            caps: usize,
            skills: HashMap<u32, usize>,
            first_hit: Option<f64>,
        }
        let mut per: HashMap<u32, P> = HashMap::new();
        for h in &hits {
            let p = per.entry(hit_actor(h)).or_default();
            p.recs += 1;
            p.pos += (h.damage > 0) as usize;
            p.zero += (h.damage == 0) as usize;
            p.dmg += h.damage;
            p.caps += (h.damage == CAP) as usize;
            if h.damage > 0 {
                if let Some(t) = h.time {
                    p.first_hit = Some(p.first_hit.map_or(t, |v| v.min(t)));
                }
                *p.skills.entry(hit_skill(h)).or_default() += 1;
            }
        }

        let clan_of = |pid: u32| -> String {
            if let Some(name) = clan_map.get(&pid) {
                return name.clone();
            }
            if is_nonplayer(pid) {
                "Не игрок".into()
            } else {
                "неизвестно".into()
            }
        };

        let total: u64 = per.values().map(|p| p.dmg).sum();
        let mut rows: Vec<GvgPlayer> = per
            .iter()
            .map(|(id, p)| {
                let (nick, class) = chars
                    .get(id)
                    .map(|(n, c, _)| (n.clone(), c.clone()))
                    .unwrap_or_default();
                let mut skills: Vec<(u32, usize)> = p.skills.iter().map(|(k, v)| (*k, *v)).collect();
                skills.sort_by_key(|(_, v)| std::cmp::Reverse(*v));
                let skills = skills
                    .iter()
                    .take(3)
                    .map(|(k, v)| {
                        let name = if *k == 0 {
                            "Автоатака".to_string()
                        } else {
                            skill_names
                                .get(k)
                                .cloned()
                                .unwrap_or_else(|| format!("навык {k}"))
                        };
                        format!("{name}×{v}")
                    })
                    .collect::<Vec<_>>()
                    .join("; ");
                GvgPlayer {
                    rank: 0,
                    id: *id,
                    nick,
                    class,
                    clan: clan_of(*id),
                    recs: p.recs,
                    pos: p.pos,
                    zero: p.zero,
                    damage: p.dmg,
                    share: if total > 0 {
                        100.0 * p.dmg as f64 / total as f64
                    } else {
                        0.0
                    },
                    caps: p.caps,
                    skills,
                    first_hit_ts: p.first_hit,
                    first_hit_text: p.first_hit.map(msk_time_ms).unwrap_or_default(),
                    first_hit_spawn: None,
                }
            })
            .collect();
        rows.sort_by(|a, b| b.damage.cmp(&a.damage).then_with(|| a.nick.cmp(&b.nick)));
        for (r, row) in rows.iter_mut().enumerate() {
            row.rank = r + 1;
        }

        let mut by_clan: BTreeMap<String, (u64, usize, usize)> = BTreeMap::new();
        for row in &rows {
            let e = by_clan.entry(row.clan.clone()).or_default();
            e.0 += row.damage;
            e.1 += row.pos;
            e.2 += 1;
        }
        let mut clans: Vec<GvgClan> = by_clan
            .into_iter()
            .map(|(name, (damage, hits, players))| GvgClan {
                name,
                damage,
                hits,
                players,
                share: if total > 0 {
                    100.0 * damage as f64 / total as f64
                } else {
                    0.0
                },
            })
            .collect();
        clans.sort_by(|a, b| {
            (a.name != OUR_CLAN)
                .cmp(&(b.name != OUR_CLAN))
                .then_with(|| b.damage.cmp(&a.damage))
                .then_with(|| a.name.cmp(&b.name))
        });

        let mut god_seen: HashSet<u32> = HashSet::new();
        for h in &hits {
            if god_ids.contains(&h.skill) {
                god_seen.insert(hit_actor(h));
            }
        }
        let mut god_by_clan: HashMap<String, usize> = HashMap::new();
        for id in god_seen {
            *god_by_clan.entry(clan_of(id)).or_default() += 1;
        }
        let gods: Vec<GvgGodUse> = clans
            .iter()
            .map(|c| GvgGodUse {
                clan: c.name.clone(),
                players: god_by_clan.get(&c.name).copied().unwrap_or(0),
            })
            .collect();

        let pos_hits: Vec<&Hit> = hits.iter().cloned().filter(|h| h.damage > 0).collect();
        let last_hit = pos_hits
            .iter()
            .chain(hits.iter())
            .filter_map(|h| h.time)
            .fold(f64::NEG_INFINITY, f64::max);
        let last_hit = if last_hit.is_finite() { last_hit } else { first };
        let chart_span = (last_hit - first).max(0.1);
        let chart_step = 0.25;
        let chart_n = ((chart_span / chart_step).ceil() as usize + 2).max(2);
        let mut ce = vec![0u64; chart_n];
        let mut co = vec![0u64; chart_n];
        for h in &pos_hits {
            let t = h.time.unwrap_or(first);
            let i = (((t - first) / chart_step).floor() as usize).min(chart_n - 1);
            if clan_of(h.attacker) == OUR_CLAN {
                ce[i] += h.damage;
            } else {
                co[i] += h.damage;
            }
        }
        for i in 1..chart_n {
            ce[i] += ce[i - 1];
            co[i] += co[i - 1];
        }
        let chart: Vec<(u64, u64)> = (0..chart_n).map(|i| (ce[i], co[i])).collect();
        let first_off = hits.iter().map(|h| h.offset).min().unwrap_or(0);
        let killer = pos_hits
            .last()
            .or_else(|| hits.last())
            .map(|h| hit_actor(h))
            .unwrap_or(0);

        // Где шёл бой: последняя отметка позиции до первого удара.
        let location = locations
            .iter()
            .filter(|l| l.offset < first_off)
            .last()
            .map(|l| GvgLocation {
                region: l.region.clone(),
                zone: l.zone.clone(),
                label: loc_label(&l.region, &l.zone),
                x: l.x,
                y: l.y,
                offset: l.offset,
                time: String::new(),
            });

        let spawn = spawn_for.get(mob).cloned();
        let next_spawn = spawn_times
            .iter()
            .filter(|(_, _, t)| *t > first)
            .map(|(_, _, t)| *t)
            .fold(f64::INFINITY, f64::min);
        let win = wins
            .iter()
            .filter_map(|(off, side, time)| {
                let t = (*time)?;
                (t > first && t < next_spawn).then(|| (*off, side.clone(), t))
            })
            .min_by(|a, b| {
                a.2.partial_cmp(&b.2)
                    .unwrap_or(std::cmp::Ordering::Equal)
            });

        let name = spawn
            .as_ref()
            .map(|(_, n, _)| n.clone())
            .unwrap_or_else(|| format!("0x{mob:08x}"));

        let mut skill_agg: BTreeMap<u32, (usize, u64)> = BTreeMap::new();
        for h in &pos_hits {
            let e = skill_agg.entry(hit_skill(h)).or_default();
            e.0 += 1;
            e.1 += h.damage;
        }
        let mut skills: Vec<GvgSkill> = skill_agg
            .into_iter()
            .map(|(id, (hits, damage))| GvgSkill {
                name: if id == 0 {
                    "Автоатака".to_string()
                } else {
                    skill_names
                        .get(&id)
                        .cloned()
                        .unwrap_or_else(|| format!("Навык {id}"))
                },
                id,
                hits,
                damage,
                avg: if hits > 0 { damage / hits as u64 } else { 0 },
                share: if total > 0 {
                    100.0 * damage as f64 / total as f64
                } else {
                    0.0
                },
            })
            .collect();
        skills.sort_by(|a, b| b.damage.cmp(&a.damage));

        let killer_nick = chars
            .get(&killer)
            .map(|(n, _, _)| n.clone())
            .unwrap_or_else(|| format!("id {killer}"));

        let Some(event) = msk_event(first) else { continue };
        let date = msk_event_date(first).unwrap_or_else(|| msk_date(first));
        let n = {
            let e = event_counters
                .entry(format!("{event}|{date}"))
                .or_insert(0);
            *e += 1;
            *e
        };
        let spawn_ts = spawn
            .as_ref()
            .map(|(_, _, time)| *time)
            .filter(|t| *t <= first + 5.0 && *t >= first - 3600.0);
        let win_ts = win
            .as_ref()
            .map(|(_, _, time)| *time)
            .filter(|t| *t >= last_hit - 5.0 && *t <= last_hit + 3600.0);
        let spawn_time = spawn_ts.map(msk_time);
        let win_time = win_ts.map(msk_time);
        // Через сколько секунд после появления дракона нанесён первый удар.
        for row in &mut rows {
            row.first_hit_spawn = match (spawn_ts, row.first_hit_ts) {
                (Some(sp), Some(fh)) => Some(fh - sp),
                _ => None,
            };
        }
        // Ноль времени подробностей — первый удар по дракону.
        let pre_start = (first - 25.0).max(prev_end);
        let (casualties, controls, mass) = dragon_extras(
            conn,
            sid,
            *mob,
            first,
            last_hit,
            pre_start,
            &windowed,
            session_hits,
            &raw_deaths,
            &raw_effects,
            &raw_casts,
            &chars,
            &clan_map,
            &skill_names,
            &deadly_ids,
            &self_by_stream,
            recorder,
            &status_index,
        );
        prev_end = prev_end.max(last_hit);
        let dragon = GvgDragon {
            n,
            title: format!("Дракон {n} ({name})"),
            name,
            mob: *mob,
            event,
            date,
            start: msk_time(first),
            spawn: spawn_time,
            win: win_time,
            start_ts: first,
            end_ts: last_hit,
            spawn_ts,
            win_ts,
            side: win.map(|(_, side, _)| side),
            duration: (last_hit - first).max(0.0),
            total,
            pos: pos_hits.len(),
            zero: hits.len() - pos_hits.len(),
            caps: rows.iter().map(|r| r.caps).sum(),
            players: rows.len(),
            clans,
            gods,
            top_players: rows.iter().take(10).cloned().collect(),
            skills,
            killer: killer_nick,
            location,
            all_players: rows,
            casualties,
            controls,
            mass,
            chart,
            chart_span,
        };
        events.entry(dragon.event.clone()).or_default().push(dragon);
    }

    report.events = events
        .into_iter()
        .map(|(event, dragons)| {
            let date = dragons
                .first()
                .map(|d| d.date.clone())
                .unwrap_or_default();
            GvgEvent {
                event,
                date,
                dragons,
                session: None,
                coverage: None,
            }
        })
        .collect();
    for ev in &mut report.events {
        ev.coverage = coverage_for(db, sid, ev, &locations);
    }
    report.summary = build_summary(&report.events);
    Ok(report)
}

/// Что удалось увидеть в зоне, пока персонаж в ней находился.
/// Источники: удары по кому угодно, пакеты появления персонажей, авторы чата.
#[derive(Clone, Debug, Serialize)]
pub struct GvgSessionCoverage {
    pub session: String,
    pub name: String,
    pub players: usize,
    pub new_players: usize,
    pub guilds: usize,
    pub machines: usize,
    pub new_machines: usize,
    pub structures: usize,
    pub controls: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgCoverageUnion {
    pub sessions: Vec<GvgSessionCoverage>,
    pub players: usize,
    pub guilds: usize,
    pub machines: usize,
    pub structures: usize,
    pub controls: usize,
    pub note: String,
}

/// Покрытие выбранных записей: что видно в каждой и что добавляет объединение.
pub fn coverage_union(db: &Db, sessions: &[String]) -> Result<GvgCoverageUnion, String> {
    let conn = db.connection();
    let mut all_players: HashSet<u32> = HashSet::new();
    let mut all_guilds: HashSet<String> = HashSet::new();
    let mut all_machines: HashSet<u32> = HashSet::new();
    let mut all_structs: HashSet<u32> = HashSet::new();
    let mut controls = 0usize;
    let mut out = Vec::new();
    for session in sessions {
        let row: Option<(i64, String)> = conn
            .query_row(
                "SELECT id,name FROM sessions WHERE path=?1",
                params![session],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((sid, name)) = row else { continue };
        let (chars_map, _guilds_map, clan_map) = load_session_identity(db, sid);
        let chars: HashSet<u32> = chars_map.keys().copied().collect();
        let pet_ids: HashSet<u32> = conn
            .prepare("SELECT wid FROM pets WHERE session_id=?1")
            .ok()
            .and_then(|mut stmt| {
                stmt.query_map(params![sid], |r| Ok(r.get::<_, i64>(0)? as u32))
                    .ok()
                    .map(|rows| rows.flatten().collect())
            })
            .unwrap_or_default();

        let mut players: HashSet<u32> = HashSet::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT DISTINCT p.character_id FROM positions p
                     WHERE p.session_id=?1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![sid], |r| Ok(r.get::<_, i64>(0)? as u32))
                .map_err(|e| e.to_string())?;
            for id in rows.flatten() {
                if chars.contains(&id) && !pet_ids.contains(&id) {
                    players.insert(id);
                }
            }
        }
        for sql in [
            "SELECT DISTINCT attacker FROM damage_hits WHERE session_id=?1 AND attacker IS NOT NULL",
            "SELECT DISTINCT target FROM damage_hits WHERE session_id=?1",
        ] {
            let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![sid], |r| Ok(r.get::<_, i64>(0)? as u32))
                .map_err(|e| e.to_string())?;
            for id in rows.flatten() {
                if chars.contains(&id) && !pet_ids.contains(&id) {
                    players.insert(id);
                }
            }
        }
        let guilds: HashSet<String> = players
            .iter()
            .filter_map(|id| clan_map.get(id).cloned())
            .filter(|g| !g.is_empty())
            .collect();
        let machines: HashSet<u32> = {
            let mut stmt = conn
                .prepare(
                    "SELECT DISTINCT machine FROM machine_binds
                     WHERE session_id=?1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![sid], |r| Ok(r.get::<_, i64>(0)? as u32))
                .map_err(|e| e.to_string())?;
            rows.flatten().collect()
        };
        let structs: HashSet<u32> = {
            let mut stmt = conn
                .prepare(
                    "SELECT DISTINCT structure FROM structure_hp
                     WHERE session_id=?1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![sid], |r| Ok(r.get::<_, i64>(0)? as u32))
                .map_err(|e| e.to_string())?;
            rows.flatten()
                .filter(|id| !machines.contains(id))
                .collect()
        };
        let ctl: usize = conn
            .query_row(
                "SELECT count(*) FROM machine_controls WHERE session_id=?1",
                params![sid],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0) as usize;

        let new_players = players.difference(&all_players).count();
        let new_machines = machines.difference(&all_machines).count();
        out.push(GvgSessionCoverage {
            session: session.clone(),
            name,
            players: players.len(),
            new_players,
            guilds: guilds.len(),
            machines: machines.len(),
            new_machines,
            structures: structs.len(),
            controls: ctl,
        });
        controls += ctl;
        all_players.extend(players);
        all_guilds.extend(guilds);
        all_machines.extend(machines);
        all_structs.extend(structs);
    }
    Ok(GvgCoverageUnion {
        sessions: out,
        players: all_players.len(),
        guilds: all_guilds.len(),
        machines: all_machines.len(),
        structures: all_structs.len(),
        controls,
        note: "Покрытие = игроки, которых клиент видел в позициях/ударах, плюс машины, строения и использования Чертежа. Объединение нескольких записей увеличивает покрытие: у каждой записи показано, сколько новых игроков и машин она добавляет.".to_string(),
    })
}

fn coverage_for(db: &Db, sid: i64, ev: &GvgEvent, locs: &[Loc]) -> Option<GvgCoverage> {
    let start = ev
        .dragons
        .iter()
        .find_map(|d| d.location.as_ref())
        .map(|l| l.offset)?;
    let end = locs
        .iter()
        .filter(|l| l.offset > start)
        .map(|l| l.offset)
        .min()
        .unwrap_or(i64::MAX);
    let conn = db.connection();

    let mut dmg: HashSet<u32> = HashSet::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT DISTINCT attacker FROM damage_hits
         WHERE session_id=?1 AND \"offset\">=?2 AND \"offset\"<?3",
    ) {
        if let Ok(rows) = stmt.query_map(params![sid, start, end], |r| r.get::<_, i64>(0)) {
            for a in rows.flatten() {
                dmg.insert((a as u32) & 0x7FFF_FFFF);
            }
        }
    }

    let mut seen: HashSet<u32> = HashSet::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT DISTINCT entity_key FROM observations
         WHERE session_id=?1 AND entity IN ('character','character_candidate')
           AND packet_offset>=?2 AND packet_offset<?3",
    ) {
        if let Ok(rows) = stmt.query_map(params![sid, start, end], |r| r.get::<_, String>(0)) {
            for k in rows.flatten() {
                if let Ok(id) = k.trim().parse::<u32>() {
                    seen.insert(id);
                }
            }
        }
    }

    let mut chat: HashSet<u32> = HashSet::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT DISTINCT author_id FROM chat_messages
         WHERE session_id=?1 AND packet_offset>=?2 AND packet_offset<?3
           AND author_id IS NOT NULL",
    ) {
        if let Ok(rows) = stmt.query_map(params![sid, start, end], |r| r.get::<_, i64>(0)) {
            for a in rows.flatten() {
                chat.insert(a as u32);
            }
        }
    }

    let mut all = dmg.clone();
    all.extend(seen.iter().copied());
    if all.is_empty() {
        return None;
    }
    Some(GvgCoverage {
        damage: dmg.len(),
        seen: seen.len(),
        chat: chat.len(),
        players: all.len(),
    })
}

/// ГВГ по всем записям базы: объединяем события каждого разбора.
pub fn history(db: &Db) -> Result<GvgHistory, String> {
    let sessions: Vec<(String, String)> = {
        let conn = db.connection();
        let mut stmt = conn
            .prepare(
                "SELECT s.path, s.name FROM sessions s
                 WHERE EXISTS (SELECT 1 FROM damage_hits d WHERE d.session_id=s.id)
                 ORDER BY s.name",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        it.flatten().collect()
    };
    let count = sessions.len();
    let mut entries = Vec::new();
    for (path, name) in sessions {
        let report = build(db, &path)?;
        for ev in report.events {
            entries.push(GvgHistoryEntry {
                session: path.clone(),
                session_name: name.clone(),
                event: ev.event,
                date: ev.date,
                dragons: ev.dragons,
            });
        }
    }
    entries.sort_by(|a, b| {
        let ka = (&a.date, &a.event, &a.session_name);
        let kb = (&b.date, &b.event, &b.session_name);
        ka.cmp(&kb)
    });
    let dragons = entries.iter().map(|e| e.dragons.len()).sum();
    let flat: Vec<GvgEvent> = entries
        .iter()
        .map(|e| GvgEvent {
            event: e.event.clone(),
            date: e.date.clone(),
            dragons: e.dragons.clone(),
            session: Some(e.session_name.clone()),
            coverage: None,
        })
        .collect();
    let mut gvg_paths: Vec<String> = Vec::new();
    for e in &entries {
        if !gvg_paths.contains(&e.session) {
            gvg_paths.push(e.session.clone());
        }
    }
    let deaths_summary = deaths(db, &gvg_paths, "").ok();
    Ok(GvgHistory {
        entries,
        summary: build_summary(&flat),
        deaths: deaths_summary,
        sessions: count,
        dragons,
        note: "Все драконы из всех записей базы. Кланы считаются по свидетельствам каждой записи; неизвестные не приписываются второй стороне.".to_string(),
    })
}

/// Список ГВГ-событий. День считается ГВГ, если сработал любой критерий:
/// HP строений, дракон (потолочные удары) или ручная пометка.
///
/// Окна (`20:00`/`22:00`) и их границы берутся по времени HP строений;
/// без HP окно ограничивается временем дракона. Ручная пометка `не ГВГ`
/// исключает день из списка, пометка `ГВГ` добавляет его.
pub fn event_list(db: &Db) -> Result<Vec<GvgEventRef>, String> {
    let conn = db.connection();

    // Папки записей проверяем один раз на сессию, а не на каждую строку.
    let mut sessions: HashMap<i64, (String, String, i64)> = HashMap::new();
    let mut path_names: HashMap<String, String> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT id,path,name,started_at FROM sessions")
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in it.flatten() {
            let (sid, path, name, started) = row;
            if Path::new(&path).is_dir() {
                path_names.insert(path.clone(), name.clone());
                sessions.insert(sid, (path, name, started));
            }
        }
    }

    #[derive(Default)]
    struct WinAcc {
        sessions: BTreeSet<String>,
        names: BTreeSet<String>,
        hp_start: f64,
        hp_end: f64,
        drg_start: f64,
        drg_end: f64,
        dragons: BTreeSet<u32>,
    }
    impl WinAcc {
        fn start(&self) -> f64 {
            if self.hp_end > 0.0 { self.hp_start } else { self.drg_start }
        }
        fn end(&self) -> f64 {
            if self.hp_end > 0.0 { self.hp_end } else { self.drg_end }
        }
    }
    let mut windows: BTreeMap<(String, String), WinAcc> = BTreeMap::new();

    // HP строений: именно он определяет ГВГ и границы окон.
    {
        let mut stmt = conn
            .prepare("SELECT session_id,time FROM structure_hp WHERE time IS NOT NULL")
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?)))
            .map_err(|e| e.to_string())?;
        for (sid, t) in it.flatten() {
            let Some((path, name, _)) = sessions.get(&sid) else { continue };
            let Some((date, hour)) = event_window_at(t) else { continue };
            let e = windows
                .entry((date, format!("{hour:02}:00")))
                .or_default();
            e.sessions.insert(path.clone());
            e.names.insert(name.clone());
            if e.hp_start == 0.0 || t < e.hp_start {
                e.hp_start = t;
            }
            e.hp_end = e.hp_end.max(t);
        }
    }

    // Драконы: потолочные удары по WID. Каждый удар относим к его окну,
    // чтобы бой через границу 22:00 не попадал сразу в оба окна.
    {
        let mut stmt = conn
            .prepare(
                "SELECT session_id,target,time FROM damage_hits
                 WHERE damage=100000 AND (target & 2147483648)!=0 AND time IS NOT NULL",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, f64>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        // Считаем попадания по (окно, дракон) вместе с границами времени.
        let mut per: HashMap<(String, String, u32), (usize, f64, f64)> = HashMap::new();
        for (sid, target, t) in it.flatten() {
            if !sessions.contains_key(&sid) {
                continue;
            }
            let Some((date, hour)) = event_window_at(t) else { continue };
            let e = per
                .entry((date, format!("{hour:02}:00"), target as u32))
                .or_insert((0, t, t));
            e.0 += 1;
            e.1 = e.1.min(t);
            e.2 = e.2.max(t);
        }
        for ((date, hour, target), (n, t0, t1)) in per {
            if n < 20 {
                continue;
            }
            let e = windows.entry((date, hour)).or_default();
            e.dragons.insert(target);
            if e.drg_start == 0.0 || t0 < e.drg_start {
                e.drg_start = t0;
            }
            e.drg_end = e.drg_end.max(t1);
        }
    }

    // Смерти внутри уже найденных окон ГВГ.
    let mut deaths: HashMap<(String, String), usize> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT session_id,time FROM deaths WHERE time IS NOT NULL")
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?)))
            .map_err(|e| e.to_string())?;
        for (sid, t) in it.flatten() {
            if !sessions.contains_key(&sid) {
                continue;
            }
            let Some((date, hour)) = event_window_at(t) else { continue };
            let key = (date, format!("{hour:02}:00"));
            if windows.contains_key(&key) {
                *deaths.entry(key).or_default() += 1;
            }
        }
    }

    // Одна папка-событие на день: 20:00 и 22:00 одного дня объединяем.
    #[derive(Default)]
    struct DayAcc {
        sessions: BTreeSet<String>,
        names: BTreeSet<String>,
        spans: Vec<GvgWindowSpan>,
        deaths: usize,
        dragons: usize,
    }
    let mut days: BTreeMap<String, DayAcc> = BTreeMap::new();
    for ((date, hour), a) in windows {
        let key = (date.clone(), hour.clone());
        let start = a.start();
        let end = a.end();
        let d = days.entry(date).or_default();
        d.sessions.extend(a.sessions);
        d.names.extend(a.names);
        d.deaths += deaths.get(&key).copied().unwrap_or(0);
        d.dragons += a.dragons.len();
        d.spans.push(GvgWindowSpan {
            window: hour,
            start,
            end,
            dragons: a.dragons.len(),
        });
    }

    // Ручные пометки: `ГВГ` добавляет день, `не ГВГ` убирает его.
    let mut marks: Vec<(String, bool)> = Vec::new();
    if let Ok(mut stmt) = conn.prepare("SELECT date,marked FROM gvg_marks") {
        if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))) {
            for (date, marked) in rows.flatten() {
                marks.push((date, marked != 0));
            }
        }
    }
    for (date, marked) in marks {
        if !marked {
            days.remove(&date);
            continue;
        }
        let d = days.entry(date.clone()).or_default();
        if d.spans.is_empty() {
            // Окно неизвестно: берём время записей этого дня, иначе номинал.
            let mut hours: BTreeSet<String> = BTreeSet::new();
            for (_, (_, _, started)) in sessions.iter() {
                if *started > 0 && crate::msk_date(*started) == date {
                    if let Some((_, hour)) = event_window_at(*started as f64) {
                        hours.insert(format!("{hour:02}:00"));
                    }
                }
            }
            if hours.is_empty() {
                hours.insert("20:00".to_string());
            }
            for hour in hours {
                d.spans.push(GvgWindowSpan {
                    window: hour,
                    start: 0.0,
                    end: 0.0,
                    dragons: 0,
                });
            }
        }
    }

    let own_root = crate::paths::recordings_root();
    let mut out: Vec<GvgEventRef> = Vec::new();
    for (date, a) in days {
        if a.sessions.is_empty() || a.spans.is_empty() {
            continue;
        }
        let sessions: Vec<String> = a.sessions.into_iter().collect();
        let sessions_mine: Vec<bool> = sessions
            .iter()
            .map(|p| Path::new(p).starts_with(&own_root))
            .collect();
        let mut recorders: Vec<String> = Vec::new();
        for (p, mine) in sessions.iter().zip(sessions_mine.iter()) {
            if *mine {
                if !recorders.iter().any(|r| r == "моя") {
                    recorders.push("моя".to_string());
                }
            } else if let Some(n) = path_names.get(p) {
                for nick in recorder_nicks(n) {
                    if !recorders.contains(&nick) {
                        recorders.push(nick);
                    }
                }
            }
        }
        // «моя» в конце, как в формате «ник+моя».
        if let Some(pos) = recorders.iter().position(|r| r == "моя") {
            let mine = recorders.remove(pos);
            recorders.push(mine);
        }
        let mut spans = a.spans;
        spans.sort_by(|x, y| x.window.cmp(&y.window));
        let windows = spans.iter().map(|s| s.window.clone()).collect();
        out.push(GvgEventRef {
            date,
            event: String::new(),
            windows,
            spans,
            sessions,
            sessions_names: a.names.into_iter().collect(),
            sessions_mine,
            recorders,
            deaths: a.deaths,
            dragons: a.dragons,
        });
    }
    out.sort_by(|a, b| b.date.cmp(&a.date));
    Ok(out)
}

/// Ники из имени папки записи: `13-12-2026 20-45 мешок` → `мешок`.
///
/// Объединённые папки вида `13.12.2026 21_56 (13-12-2026 21-56 Дреднайт +
/// 13-12-2026 21-52 мeшок + ...)` разбираются по частям.
fn recorder_nicks(name: &str) -> Vec<String> {
    let looks_date = |w: &str| {
        w.chars().any(|c| c == '-' || c == '.')
            && w.chars()
                .all(|c| c.is_ascii_digit() || c == '-' || c == '.' || c == '_')
    };
    let looks_time = |w: &str| {
        let mut it = w.split(|c| c == '-' || c == ':' || c == '_');
        matches!((it.next(), it.next(), it.next()), (Some(a), Some(b), None)
            if !a.is_empty()
                && a.len() <= 2
                && b.len() == 2
                && a.chars().all(|c| c.is_ascii_digit())
                && b.chars().all(|c| c.is_ascii_digit()))
    };
    let skip = |w: &str| {
        matches!(
            w.to_lowercase().as_str(),
            "гвг" | "объединенный" | "объединённый" | "merged" | "combined" | "запись" | "моя" | "my" | "all" | "все"
        )
    };
    let mut out: Vec<String> = Vec::new();
    let cleaned = name.replace(['(', ')'], " ");
    for part in cleaned.split('+') {
        let kept: Vec<&str> = part
            .split_whitespace()
            .filter(|w| !looks_date(w) && !looks_time(w) && !skip(w))
            .collect();
        let nick = kept.join(" ").trim().to_string();
        if !nick.is_empty() && !out.contains(&nick) {
            out.push(nick);
        }
    }
    out
}

/// Выгрузка истории ГВГ: по дракону и клану.
pub fn history_export(db: &Db, path: &Path) -> Result<(), String> {
    let hist = history(db)?;
    let head = vec![
        "Запись", "Событие", "Дата", "Дракон", "Время", "Локация", "Клан", "Урон",
        "Игроков", "Доля", "Богов",
    ]
    .into_iter()
    .map(String::from)
    .collect::<Vec<_>>();
    let mut rows = Vec::new();
    for e in &hist.entries {
        for d in &e.dragons {
            let total = d.clans.iter().map(|c| c.damage).sum::<u64>().max(1);
            let loc = d.location.as_ref().map(|l| l.label.clone()).unwrap_or_default();
            for c in &d.clans {
                let gods = d
                    .gods
                    .iter()
                    .find(|g| g.clan == c.name)
                    .map(|g| g.players.to_string())
                    .unwrap_or_default();
                rows.push(vec![
                    e.session_name.clone(),
                    e.event.clone(),
                    e.date.clone(),
                    d.title.clone(),
                    d.start.clone(),
                    loc.clone(),
                    c.name.clone(),
                    c.damage.to_string(),
                    c.players.to_string(),
                    format!("{:.1}%", 100.0 * c.damage as f64 / total as f64),
                    gods,
                ]);
            }
        }
    }
    crate::write_csv(path, &head, &rows)
}

/// Общий PDF-разбор по всем записям: события истории без объединения драконов
/// (одна запись — один блок), чтобы не считать один бой дважды.
/// То же по готовой истории (например, по выбранным записям).
pub fn history_report_from(hist: GvgHistory) -> Result<GvgReport, String> {
    let mut events: Vec<GvgEvent> = hist
        .entries
        .into_iter()
        .map(|e| GvgEvent {
            event: e.event,
            date: e.date,
            dragons: e.dragons,
            session: Some(e.session_name),
            coverage: None,
        })
        .collect();
    let mut n = 0;
    for ev in &mut events {
        for d in &mut ev.dragons {
            n += 1;
            d.n = n;
            d.title = format!("Дракон {n} ({})", d.name);
        }
    }
    let summary = build_summary(&events);
    Ok(GvgReport {
        session: "История ГВГ".to_string(),
        events,
        summary,
        note: "Общий разбор по всем записям базы. Каждая запись идёт отдельным блоком, драконы не объединяются между записями.".to_string(),
    })
}

/// Статистика за все ГВГ: только те, кто нанёс урон, с разбивкой по драконам.
fn build_summary(events: &[GvgEvent]) -> GvgSummary {
    let dragons: Vec<GvgSummaryDragon> = events
        .iter()
        .flat_map(|ev| ev.dragons.iter())
        .map(|d| GvgSummaryDragon {
            n: d.n,
            name: d.name.clone(),
            title: d.title.clone(),
            event: d.event.clone(),
            date: d.date.clone(),
            total: d.total,
        })
        .collect();

    struct Acc {
        nick: String,
        class: String,
        clan: String,
        by: Vec<u64>,
        total: u64,
    }
    let mut acc: HashMap<u32, Acc> = HashMap::new();
    let mut di = 0usize;
    for ev in events {
        for d in &ev.dragons {
            for p in &d.all_players {
                if p.damage == 0 {
                    continue;
                }
                let a = acc.entry(p.id).or_insert_with(|| Acc {
                    nick: p.nick.clone(),
                    class: p.class.clone(),
                    clan: p.clan.clone(),
                    by: vec![0; dragons.len()],
                    total: 0,
                });
                a.by[di] += p.damage;
                a.total += p.damage;
            }
            di += 1;
        }
    }

    let mut by_clan: HashMap<String, Vec<(u32, Acc)>> = HashMap::new();
    for (id, a) in acc {
        by_clan.entry(a.clan.clone()).or_default().push((id, a));
    }
    let mut clans: Vec<GvgSummaryClan> = by_clan
        .into_iter()
        .map(|(name, mut list)| {
            let damage: u64 = list.iter().map(|(_, a)| a.total).sum();
            list.sort_by(|a, b| b.1.total.cmp(&a.1.total).then_with(|| a.1.nick.cmp(&b.1.nick)));
            let rows: Vec<GvgSummaryPlayer> = list
                .into_iter()
                .enumerate()
                .map(|(i, (id, a))| GvgSummaryPlayer {
                    rank: i + 1,
                    id,
                    nick: a.nick,
                    class: a.class,
                    clan: name.clone(),
                    dragons: a.by.iter().filter(|v| **v > 0).count(),
                    by_dragon: a.by,
                    damage: a.total,
                    share: if damage > 0 {
                        100.0 * a.total as f64 / damage as f64
                    } else {
                        0.0
                    },
                })
                .collect();
            GvgSummaryClan {
                name,
                damage,
                players: rows.len(),
                rows,
            }
        })
        .collect();
    clans.sort_by(|a, b| {
        // Свой клан всегда слева, остальные — по урону.
        (a.name != OUR_CLAN)
            .cmp(&(b.name != OUR_CLAN))
            .then_with(|| b.damage.cmp(&a.damage))
            .then_with(|| a.name.cmp(&b.name))
    });
    GvgSummary { dragons, clans }
}

fn who(nick: &str, id: u32) -> String {
    if nick.is_empty() {
        format!("id {id}")
    } else {
        nick.to_string()
    }
}

fn link_sources_text(x: &GvgDragonMass) -> String {
    if x.link_sources.is_empty() {
        return String::new();
    }
    x.link_sources
        .iter()
        .map(|s| {
            format!(
                "{}×{}{}",
                who(&s.nick, s.id),
                s.hits,
                if s.transferred > 0 {
                    format!(" ({})", num(s.transferred))
                } else {
                    String::new()
                }
            )
        })
        .collect::<Vec<_>>()
        .join("; ")
}

fn safe_file(name: &str) -> String {
    name.chars()
        .map(|c| if "\\/:*?\"<>|".contains(c) { '_' } else { c })
        .collect::<String>()
        .trim()
        .to_string()
}

fn md_esc(s: &str) -> String {
    s.replace('|', "\\|").replace(['\r', '\n'], " ")
}

/// Число с пробелами между разрядами: 177254695 -> 177 254 695.
fn num(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push(' ');
        }
        out.push(c);
    }
    out
}

/// K/D: убийства / смерти; без смертей показываем число убийств.
fn kd_text(kills: usize, deaths: usize) -> String {
    if deaths > 0 {
        format!("{:.2}", kills as f64 / deaths as f64)
    } else {
        kills.to_string()
    }
}

/// Короткая запись урона: 177254695 -> 177.25кк.
fn kk(n: u64) -> String {
    format!("{:.2}кк", n as f64 / 1_000_000.0)
}

pub(crate) fn md_table(head: &[&str], rows: &[Vec<String>]) -> String {
    let mut out = String::new();
    out.push_str("| ");
    out.push_str(&head.iter().map(|h| md_esc(h)).collect::<Vec<_>>().join(" | "));
    out.push_str(" |\n|");
    for _ in head {
        out.push_str("---|");
    }
    out.push('\n');
    for r in rows {
        out.push_str("| ");
        out.push_str(&r.iter().map(|c| md_esc(c)).collect::<Vec<_>>().join(" | "));
        out.push_str(" |\n");
    }
    out
}

const REPORT_CSS: &str = r#"
@page { size: A4 landscape; margin: 10mm; }
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html, body { margin: 0; background: #0e1420; color: #e6ebf3; font-family: "Segoe UI", Arial, sans-serif; font-size: 11px; }
.page { page-break-after: always; }
.page:last-child { page-break-after: auto; }
.top { background: #f2b84b; color: #0e1420; padding: 4px 8px; border-radius: 3px; font-weight: 700; letter-spacing: .08em; font-size: 10px; }
h1 { color: #f2b84b; font-size: 30px; margin: 10px 0 4px; }
h2 { color: #f2b84b; font-size: 21px; margin: 8px 0 2px; }
h3 { color: #f2b84b; font-size: 11px; margin: 10px 0 4px; text-transform: uppercase; letter-spacing: .06em; }
.sub { color: #8fa0b8; margin: 2px 0; }
.card { background: #17202f; border-left: 4px solid #f2b84b; border-radius: 8px; padding: 10px 14px; margin: 8px 0; }
.bar { display: flex; height: 26px; border-radius: 13px; overflow: hidden; background: #1a2230; margin: 12px 0 6px; }
.battle { display: flex; align-items: flex-start; gap: 20px; margin: 10px 0 0; }
.battle .bs { flex: 1; }
.battle .bs.r { text-align: right; }
.battle .bname { font-size: 16px; font-weight: 700; }
.battle .bn { font-size: 26px; font-weight: 700; line-height: 1.1; }
.battle .bl { color: #8fa0b8; font-size: 10px; }
.battle .bm { flex: 1.4; text-align: center; padding-top: 6px; font-weight: 600; }
.battle .bm span { display: block; color: #8fa0b8; font-size: 10px; font-weight: 400; margin-top: 2px; }
.seg { display: flex; align-items: center; justify-content: center; color: #fff; font-weight: 700; font-size: 12px; }
.chips { display: flex; gap: 8px; flex-wrap: wrap; margin: 8px 0; }
.chip { background: #0e1420; border: 1px solid #26344b; border-radius: 7px; padding: 5px 10px; color: #8fa0b8; }
.chip b { display: block; color: #e6ebf3; font-size: 13px; }
table { border-collapse: collapse; width: 100%; margin: 4px 0 8px; }
th { background: #1f2c43; color: #f2b84b; text-align: right; padding: 4px 6px; border-bottom: 1px solid #f2b84b; font-weight: 600; }
td { padding: 3px 6px; border-bottom: 1px solid #26344b; text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
th:nth-child(2), td:nth-child(2), th:nth-child(3), td:nth-child(3) { text-align: left; }
.skills th:first-child, .skills td:first-child { text-align: left; }
.evtable th:first-child, .evtable td:first-child { text-align: left; }
tr:nth-child(even) td { background: #121b2a; }
.cols { display: flex; gap: 14px; }
.cols > div { flex: 1; min-width: 0; }
.mut { color: #8fa0b8; }
.player { font-weight: 600; }
.legend { color: #8fa0b8; font-size: 10px; margin-bottom: 4px; }
.chart { background: #17202f; border: 1px solid #26344b; border-radius: 8px; padding: 6px; margin: 8px 0; }
.chart svg { width: 100%; height: 34mm; display: block; }
.bar-cell { position: relative; min-width: 90px; height: 16px; line-height: 14px; }
.bar-cell span { position: absolute; left: 0; bottom: 0; height: 3px; background: rgba(242,184,75,.55); border-radius: 2px; }
.bar-cell b { position: relative; font-weight: 600; }
.info { background: #17202f; border: 1px solid #26344b; border-radius: 8px; padding: 8px 12px; margin: 10px 0 0; }
.info ul { margin: 0; padding-left: 16px; }
.info li { margin: 3px 0; font-size: 10.5px; color: #e6ebf3; }
"#;

fn html_esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn clan_color(name: &str) -> &'static str {
    match name {
        "Eternals" => "#5aa9ff",
        "Aura" => "#ff7a70",
        _ => "#7c8ba3",
    }
}

fn pct(a: u64, b: u64) -> f64 {
    if b > 0 {
        100.0 * a as f64 / b as f64
    } else {
        0.0
    }
}

fn loc_of(d: &GvgDragon) -> String {
    d.location
        .as_ref()
        .map(|l| l.label.clone())
        .unwrap_or_else(|| "—".to_string())
}

/// Накопленный урон по времени: две линии, без внешних библиотек.
fn svg_chart(d: &GvgDragon) -> String {
    let n = d.chart.len();
    if n < 2 {
        return String::new();
    }
    let max = d
        .chart
        .iter()
        .flat_map(|(a, b)| [*a, *b])
        .max()
        .unwrap_or(1)
        .max(1);
    let w = 1200.0f64;
    let h = 190.0f64;
    let pad = 10.0f64;
    let px = |i: usize| pad + (i as f64 / (n - 1) as f64) * (w - 2.0 * pad);
    let py = |v: u64| h - pad - (v as f64 / max as f64) * (h - 2.0 * pad);
    let mut e = String::new();
    let mut o = String::new();
    for (i, (a, b)) in d.chart.iter().enumerate() {
        e.push_str(&format!("{:.1},{:.1} ", px(i), py(*a)));
        o.push_str(&format!("{:.1},{:.1} ", px(i), py(*b)));
    }
    let mut s = String::new();
    let _ = write!(
        s,
        "<div class=\"chart\"><svg viewBox=\"0 0 {w} {h}\" preserveAspectRatio=\"none\">\
         <rect x=\"0\" y=\"0\" width=\"{w}\" height=\"{h}\" fill=\"#17202f\"/>\
         <line x1=\"{pad}\" y1=\"{h2}\" x2=\"{w2}\" y2=\"{h2}\" stroke=\"#26344b\"/>\
         <polyline fill=\"none\" stroke=\"#5aa9ff\" stroke-width=\"2.4\" points=\"{e}\"/>\
         <polyline fill=\"none\" stroke=\"#ff7a70\" stroke-width=\"2.4\" points=\"{o}\"/>\
         </svg><div class=\"sub\">накопленный урон · <span style=\"color:#5aa9ff\">Eternals</span> / \
         <span style=\"color:#ff7a70\">остальные</span> · {:.1} с</div></div>",
        d.chart_span,
        h2 = h - pad,
        w2 = w - pad,
    );
    s
}

/// Тёмный отчёт для печати в PDF (A4 альбомная): HTML без внешних файлов.
pub fn html(r: &GvgReport) -> String {
    html_full(r, "", None, None, None)
}

/// Расширенный отчёт: период, смерти и строения/машины (если переданы).
pub fn html_full(
    r: &GvgReport,
    period: &str,
    death_info: Option<&GvgDeaths>,
    st: Option<&StructuresReport>,
    all_deaths: Option<&GvgDeaths>,
) -> String {
    let mut h = String::with_capacity(96 * 1024);
    let date = r.events.first().map(|e| e.date.clone()).unwrap_or_default();
    let rec = Path::new(&r.session)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| r.session.clone());
    let dragons: Vec<&GvgDragon> = r.events.iter().flat_map(|e| e.dragons.iter()).collect();
    let total: u64 = dragons.iter().map(|d| d.total).sum();
    let players: usize = r.summary.clans.iter().map(|c| c.players).sum();
    let cover_title = if period.trim().is_empty() {
        format!("ГВГ · {date}")
    } else {
        format!("ГВГ {period} · {date}")
    };

    h.push_str("<!doctype html><html lang=\"ru\"><head><meta charset=\"utf-8\"><title>");
    h.push_str(&html_esc(&cover_title));
    h.push_str("</title><style>");
    h.push_str(REPORT_CSS);
    h.push_str("</style></head><body>");

    // Обложка и итоги событий.
    let _ = write!(
        h,
        "<div class=\"page\"><div class=\"top\">РАЗБОР ГВГ · УРОН ПО ДРАКОНАМ</div>\
         <h1>{}</h1>\
         <div class=\"sub\">Запись: <b>{}</b> · событий: {} · драконов: {}</div>\
         <div class=\"chips\"><div class=\"chip\">урон<b>{}</b></div>\
         <div class=\"chip\">игроков<b>{}</b></div>\
         <div class=\"chip\">драконов<b>{}</b></div>",
        html_esc(&cover_title),
        html_esc(&rec),
        r.events.len(),
        dragons.len(),
        num(total),
        players,
        dragons.len()
    );
    if let Some(d) = death_info {
        let _ = write!(
            h,
            "<div class=\"chip\">смертей<b>{}</b></div>",
            d.deaths.len()
        );
    }
    if let Some(s) = st {
        let _ = write!(
            h,
            "<div class=\"chip\">машин<b>{}</b></div><div class=\"chip\">окон машин<b>{}</b></div>",
            s.machine_totals.len(),
            s.machines.len()
        );
    }
    h.push_str("</div>");
    for ev in &r.events {
        let loc = ev
            .dragons
            .iter()
            .find_map(|d| d.location.as_ref())
            .map(|l| l.label.clone())
            .unwrap_or_else(|| "—".to_string());
        let _ = write!(
            h,
            "<div class=\"card\"><div class=\"sub\"><span class=\"top\" style=\"display:inline-block;margin-right:8px\">ГВГ {}</span>\
             {} · Локация: {}{}</div>",
            html_esc(&ev.event),
            html_esc(&ev.date),
            html_esc(&loc),
            ev.session
                .as_ref()
                .map(|s| format!(" · запись: {}", html_esc(s)))
                .unwrap_or_default()
        );
        if let Some(c) = &ev.coverage {
            let _ = write!(
                h,
                "<div class=\"sub\">В зоне: <b>{}</b> игроков · урон {} · появления {} · чат {}</div>",
                c.players, c.damage, c.seen, c.chat
            );
        }
        h.push_str("<table class=\"evtable\"><thead><tr><th>Дракон</th><th>Начало</th><th>Урон</th><th>Игроков</th><th>Победитель</th></tr></thead><tbody>");
        for d in &ev.dragons {
            let side = d.side.clone().unwrap_or_else(|| "—".to_string());
            let _ = write!(
                h,
                "<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
                html_esc(&d.title),
                html_esc(&d.start),
                num(d.total),
                d.players,
                html_esc(&side)
            );
        }
        h.push_str("</tbody></table></div>");
    }
    h.push_str("</div>");

    // Каждый дракон: шапка, полоса кланов, топ игроков и навыков.
    for ev in &r.events {
        for d in &ev.dragons {
            h.push_str("<div class=\"page\">");
            h.push_str("<div class=\"top\">РАЗБОР ГВГ · УРОН ПО ДРАКОНАМ</div>");
            let _ = write!(
                h,
                "<h2>{}</h2><div class=\"sub\">ГВГ {} МСК · начало {} · Локация: {} · победа: {}</div>",
                html_esc(&d.title),
                html_esc(&d.event),
                html_esc(&d.start),
                html_esc(&loc_of(d)),
                html_esc(d.side.as_deref().unwrap_or("—"))
            );
            let lead = d.clans.iter().max_by_key(|c| c.damage);
            let lead_name = lead.map(|c| c.name.clone()).unwrap_or_default();
            let lead_dmg = lead.map(|c| c.damage).unwrap_or(0);
            let second_dmg = d
                .clans
                .iter()
                .filter(|c| c.name != lead_name)
                .map(|c| c.damage)
                .max()
                .unwrap_or(0);
            let total_d: u64 = d.clans.iter().map(|c| c.damage).sum::<u64>().max(1);
            h.push_str("<div class=\"battle\">");
            for (i, c) in d.clans.iter().take(2).enumerate() {
                let _ = write!(
                    h,
                    "<div class=\"bs{}\"><div class=\"bname\" style=\"color:{}\">{}</div>\
                     <div class=\"bn\">{}</div><div class=\"bl\">бивших {}</div></div>",
                    if i == 0 { "" } else { " r" },
                    clan_color(&c.name),
                    html_esc(&c.name),
                    kk(c.damage),
                    c.players
                );
            }
            let _ = write!(
                h,
                "<div class=\"bm\">{} впереди<span>на {} больше · всего {}</span></div>",
                html_esc(&lead_name),
                kk(lead_dmg.saturating_sub(second_dmg)),
                kk(total_d)
            );
            h.push_str("</div>");

            h.push_str("<div class=\"bar\">");
            for c in &d.clans {
                let p = pct(c.damage, total_d);
                let _ = write!(
                    h,
                    "<div class=\"seg\" style=\"width:{:.2}%;background:{}\">{}</div>",
                    p,
                    clan_color(&c.name),
                    if p >= 8.0 { format!("{p:.0}%") } else { String::new() }
                );
            }
            h.push_str("</div><div class=\"sub\">");
            for (i, c) in d.clans.iter().enumerate() {
                if i > 0 {
                    h.push_str(" · ");
                }
                let _ = write!(
                    h,
                    "<span style=\"color:{}\"><b>{}</b></span> {} · {} игр.",
                    clan_color(&c.name),
                    html_esc(&c.name),
                    kk(c.damage),
                    c.players
                );
            }
            h.push_str("</div>");
            h.push_str(&svg_chart(d));
            h.push_str("<div class=\"chips\">");
            for (k, v) in [
                ("урон", num(d.total)),
                ("длительность", format!("{:.1} с", d.duration)),
                ("попаданий", num(d.pos as u64)),
                ("игроков", d.players.to_string()),
                ("×100 000", num(d.caps as u64)),
                ("нулевых", num(d.zero as u64)),
            ] {
                let _ = write!(h, "<div class=\"chip\">{}<b>{}</b></div>", k, v);
            }
            h.push_str("</div>");

            let gods_txt = d
                .gods
                .iter()
                .map(|g| format!("{}: {} персонажей", g.clan, g.players))
                .collect::<Vec<_>>()
                .join(", ");
            let mut info: Vec<String> = Vec::new();
            info.push(format!("Локация: {}.", loc_of(d)));
            if let (Some(sp), Some(win)) = (&d.spawn, &d.win) {
                info.push(format!(
                    "Появление: {sp}; победа стороны {}: {win}.",
                    d.side.clone().unwrap_or_else(|| "—".to_string())
                ));
            }
            info.push(format!(
                "Удары с уроном: {}; нулевых: {}; ровно 100 000: {}; сумма: {}.",
                num(d.pos as u64),
                num(d.zero as u64),
                num(d.caps as u64),
                num(d.total)
            ));
            info.push(format!(
                "Уникальных атакующих: {}; длительность: {:.1} с; последний удар: {}.",
                d.players, d.duration, d.killer
            ));
            if !d.skills.is_empty() {
                let top = d
                    .skills
                    .iter()
                    .take(3)
                    .map(|s| format!("{} — {} ({})", s.name, num(s.damage), s.hits))
                    .collect::<Vec<_>>()
                    .join("; ");
                info.push(format!("Топ навыков: {top}."));
            }
            let clans_txt = d
                .clans
                .iter()
                .map(|c| format!("{}: {} урона / {} игроков", c.name, num(c.damage), c.players))
                .collect::<Vec<_>>()
                .join("; ");
            info.push(format!("Кланы: {clans_txt}."));
            let mut cls: BTreeMap<String, (usize, u64)> = BTreeMap::new();
            let mut gld: BTreeMap<String, (usize, u64)> = BTreeMap::new();
            for p in &d.all_players {
                if !p.class.is_empty() {
                    let e = cls.entry(p.class.clone()).or_default();
                    e.0 += 1;
                    e.1 += p.damage;
                }
                if !p.clan.is_empty() {
                    let e = gld.entry(p.clan.clone()).or_default();
                    e.0 += 1;
                    e.1 += p.damage;
                }
            }
            let mut cls: Vec<_> = cls.into_iter().collect();
            cls.sort_by(|a, b| b.1 .0.cmp(&a.1 .0).then_with(|| b.1 .1.cmp(&a.1 .1)));
            if !cls.is_empty() {
                info.push(format!(
                    "Классы: {}.",
                    cls.iter()
                        .map(|(k, v)| format!("{k} {} · {}", v.0, kk(v.1)))
                        .collect::<Vec<_>>()
                        .join("; ")
                ));
            }
            let mut gld: Vec<_> = gld.into_iter().collect();
            gld.sort_by(|a, b| b.1 .0.cmp(&a.1 .0).then_with(|| b.1 .1.cmp(&a.1 .1)));
            if !gld.is_empty() {
                info.push(format!(
                    "Гильдии: {}.",
                    gld.iter()
                        .map(|(k, v)| format!("{k} {} · {}", v.0, kk(v.1)))
                        .collect::<Vec<_>>()
                        .join("; ")
                ));
            }
            info.push(format!("Было использовано богов: {gods_txt}."));
            h.push_str("<div class=\"info\"><ul>");
            for line in &info {
                let _ = write!(h, "<li>{}</li>", html_esc(line));
            }
            h.push_str("</ul></div>");
            h.push_str("</div><div class=\"page\">");

            h.push_str("<h3>Игроки · все</h3><table><thead><tr><th>№</th><th>Игрок</th><th>Класс</th><th>Клан</th><th>Записей</th><th>Попаданий</th><th>Нулевых</th><th>Урон</th><th>Доля</th><th>×100 000</th></tr></thead><tbody>");
            let max_dmg = d
                .all_players
                .iter()
                .map(|p| p.damage)
                .max()
                .unwrap_or(1)
                .max(1);
            for p in &d.all_players {
                let _ = write!(
                    h,
                    "<tr><td>{}</td><td class=\"player\">{}</td><td>{}</td><td style=\"color:{}\">{}</td>\
                     <td>{}</td><td>{}</td><td>{}</td>\
                     <td><div class=\"bar-cell\"><span style=\"width:{:.1}%\"></span><b>{}</b></div></td>\
                     <td>{:.1}%</td><td>{}</td></tr>",
                    p.rank,
                    html_esc(&who(&p.nick, p.id)),
                    html_esc(&p.class),
                    clan_color(&p.clan),
                    html_esc(&p.clan),
                    p.recs,
                    p.pos,
                    p.zero,
                    pct(p.damage, max_dmg),
                    num(p.damage),
                    p.share,
                    p.caps
                );
            }
            h.push_str("</tbody></table>");

            h.push_str("<h3>Навыки · все</h3><table class=\"skills\"><thead><tr><th>Навык</th><th>Ударов</th><th>Урон</th><th>Средний</th><th>Доля</th></tr></thead><tbody>");
            for s in &d.skills {
                let _ = write!(
                    h,
                    "<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{:.1}%</td></tr>",
                    html_esc(&s.name),
                    s.hits,
                    num(s.damage),
                    num(s.avg),
                    s.share
                );
            }
            h.push_str("</tbody></table>");
            let _ = write!(
                h,
                "<div class=\"sub\">последний удар: <b>{}</b></div>",
                html_esc(&d.killer)
            );
            h.push_str("</div>");
        }
    }

    // Смерти и убийства.
    let all_or_period = all_deaths.or(death_info);
    if let Some(d) = all_or_period {
        let has_any = death_info.map(|x| !x.deaths.is_empty()).unwrap_or(false)
            || all_deaths.map(|x| !x.deaths.is_empty()).unwrap_or(false);
        if has_any {
            h.push_str("<div class=\"page\"><div class=\"top\">РАЗБОР ГВГ · СМЕРТИ И УБИЙСТВА</div><h2>Смерти и убийства</h2>");
            let pd = death_info.filter(|x| !x.deaths.is_empty()).unwrap_or(d);
            let victims = pd.players.iter().filter(|p| p.deaths > 0).count();
            let killers = pd.players.iter().filter(|p| p.kills > 0).count();
            let _ = write!(
                h,
                "<div class=\"chips\"><div class=\"chip\">смертей<b>{}</b></div>\
                 <div class=\"chip\">погибших<b>{}</b></div>\
                 <div class=\"chip\">убийц<b>{}</b></div>\
                 <div class=\"chip\">классов<b>{}</b></div></div>",
                pd.deaths.len(),
                victims,
                killers,
                pd.classes.len()
            );
            h.push_str("<h3>Убийства и смерти по кланам</h3><table><thead><tr><th>Клан</th><th>Убийств</th><th>Смертей</th><th>Игроков</th><th>K/D</th></tr></thead><tbody>");
            for c in &pd.clan_stats {
                let _ = write!(
                    h,
                    "<tr><td style=\"color:{}\">{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
                    clan_color(&c.name),
                    html_esc(&c.name),
                    c.kills,
                    c.deaths,
                    c.players,
                    html_esc(&kd_text(c.kills, c.deaths))
                );
            }
            h.push_str("</tbody></table>");
            if pd.other_kills > 0 {
                let _ = write!(
                    h,
                    "<div class=\"sub\">Убийств мобами/неизвестными (не засчитаны кланам): {}.</div>",
                    pd.other_kills
                );
            }
            let table_title = if all_deaths.is_some() && !period.trim().is_empty() {
                "Игроки: убийства и смерти · за все ГВГ"
            } else {
                "Игроки: убийства и смерти"
            };
            let _ = write!(h, "<h3>{}</h3>", table_title);
            h.push_str("<table><thead><tr><th>№</th><th>Игрок</th><th>Класс</th><th>Клан</th><th>Убийств</th><th>Смертей</th><th>K/D</th><th>Всего</th></tr></thead><tbody>");
            for p in &d.players {
                let _ = write!(
                    h,
                    "<tr><td>{}</td><td class=\"player\">{}</td><td>{}</td><td style=\"color:{}\">{}</td>\
                     <td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
                    p.rank,
                    html_esc(&who(&p.nick, p.id)),
                    html_esc(&p.class),
                    clan_color(&p.clan),
                    html_esc(&p.clan),
                    p.kills,
                    p.deaths,
                    html_esc(&kd_text(p.kills, p.deaths)),
                    p.kills + p.deaths
                );
            }
            h.push_str("</tbody></table>");
            h.push_str("<h3>Все смерти по времени</h3><table><thead><tr><th>Время</th><th>Жертва</th><th>Класс</th><th>Клан</th><th>Убийца</th><th>Класс убийцы</th><th>Клан убийцы</th></tr></thead><tbody>");
            for x in &pd.deaths {
                let _ = write!(
                    h,
                    "<tr><td>{}</td><td class=\"player\">{}</td><td>{}</td><td style=\"color:{}\">{}</td><td class=\"player\">{}</td><td>{}</td><td style=\"color:{}\">{}</td></tr>",
                    html_esc(&x.time_text),
                    html_esc(&who(&x.victim_nick, x.victim)),
                    html_esc(&x.victim_class),
                    clan_color(&x.victim_clan),
                    html_esc(&x.victim_clan),
                    html_esc(&x.killer_nick),
                    html_esc(&x.killer_class),
                    clan_color(&x.killer_clan),
                    html_esc(&x.killer_clan)
                );
            }
            h.push_str("</tbody></table>");
            let _ = write!(h, "<div class=\"sub\">{}</div></div>", html_esc(&d.note));
        }
    }

    // Строения и осадные машины (без ударов машин по строениям).
    if let Some(s) = st {
        if !s.series.is_empty() || !s.machine_totals.is_empty() || !s.losses.is_empty() || !s.controls.is_empty() {
            h.push_str("<div class=\"page\"><div class=\"top\">РАЗБОР ГВГ · СТРОЕНИЯ И ОСАДНЫЕ МАШИНЫ</div><h2>Строения и осадные машины</h2>");
            let _ = write!(
                h,
                "<div class=\"chips\"><div class=\"chip\">точек HP<b>{}</b></div>\
                 <div class=\"chip\">водителей<b>{}</b></div>\
                 <div class=\"chip\">окон владения<b>{}</b></div>\
                 <div class=\"chip\">потерь машин<b>{}</b></div></div>",
                s.series.iter().map(|x| x.points.len()).sum::<usize>(),
                s.machine_totals.len(),
                s.machines.len(),
                s.losses.iter().map(|x| x.count).sum::<u32>()
            );
            if !s.series.is_empty() {
                h.push_str("<h3>HP строений по времени</h3><table><thead><tr><th>Показатель</th><th>Точек</th><th>Старт</th><th>Минимум</th><th>Финиш</th><th>Изменение</th></tr></thead><tbody>");
                for ser in &s.series {
                    let first = ser.points.first();
                    let last = ser.points.last();
                    let min = ser.points.iter().map(|p| p.v).min().unwrap_or(0);
                    let (st_t, _) = first.map(|p| (msk_time(p.t), p.v)).unwrap_or((String::new(), 0));
                    let (en_t, end_v) = last.map(|p| (msk_time(p.t), p.v)).unwrap_or((String::new(), 0));
                    let _ = write!(
                        h,
                        "<tr><td class=\"player\" style=\"color:{}\">{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
                        html_esc(&ser.color),
                        html_esc(&ser.label),
                        ser.points.len(),
                        html_esc(&st_t),
                        num(min as u64),
                        html_esc(&en_t),
                        format!("{} → {} ({})", num(first.map(|p| p.v).unwrap_or(0) as u64), num(end_v as u64), num(first.map(|p| p.v).unwrap_or(0).saturating_sub(end_v) as u64))
                    );
                }
                h.push_str("</tbody></table>");
            }
            if !s.machine_totals.is_empty() {
                h.push_str("<h3>Владение машинами по игрокам</h3><table><thead><tr><th>Игрок</th><th>Клан</th><th>Тип</th><th>Окон</th><th>Секунд</th><th>Время</th></tr></thead><tbody>");
                for m in &s.machine_totals {
                    let _ = write!(
                        h,
                        "<tr><td class=\"player\">{}</td><td style=\"color:{}\">{}</td><td>{}</td><td>{}</td><td>{:.0}</td><td>{}</td></tr>",
                        html_esc(&who(&m.nick, m.player)),
                        clan_color(&m.guild),
                        html_esc(&m.guild),
                        html_esc(&m.kind),
                        m.windows,
                        m.seconds,
                        fmt_secs(m.seconds)
                    );
                }
                h.push_str("</tbody></table>");
            }
            if !s.losses.is_empty() {
                h.push_str("<h3>Уничтожение машин</h3><table><thead><tr><th>Время</th><th>Сторона</th><th>Машин</th></tr></thead><tbody>");
                for l in &s.losses {
                    let _ = write!(
                        h,
                        "<tr><td>{}</td><td>{}</td><td>{}</td></tr>",
                        html_esc(&msk_time(l.t)),
                        html_esc(&l.side),
                        l.count
                    );
                }
                h.push_str("</tbody></table>");
            }
            let _ = write!(h, "<div class=\"sub\">{}</div></div>", html_esc(&s.note));
        }
    }

    // Итоги по классам: урон, смерти, убийства.
    {
        let mut cls: BTreeMap<String, (usize, u64, usize, usize)> = BTreeMap::new();
        for c in &r.summary.clans {
            for p in &c.rows {
                if p.class.is_empty() {
                    continue;
                }
                let e = cls.entry(p.class.clone()).or_default();
                e.0 += 1;
                e.1 += p.damage;
            }
        }
        if let Some(d) = death_info {
            for p in &d.players {
                if p.class.is_empty() {
                    continue;
                }
                let e = cls.entry(p.class.clone()).or_default();
                e.2 += p.deaths;
                e.3 += p.kills;
            }
        }
        if !cls.is_empty() {
            let mut list: Vec<_> = cls.into_iter().collect();
            list.sort_by(|a, b| b.1 .1.cmp(&a.1 .1).then_with(|| b.1 .2.cmp(&a.1 .2)));
            h.push_str("<div class=\"page\"><div class=\"top\">РАЗБОР ГВГ · КЛАССЫ</div><h2>Итоги по классам</h2><table><thead><tr><th>Класс</th><th>Игроков (урон)</th><th>Урон по драконам</th><th>Смертей</th><th>Убийств</th></tr></thead><tbody>");
            for (name, (players, damage, deaths, kills)) in list {
                let _ = write!(
                    h,
                    "<tr><td class=\"player\">{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
                    html_esc(&name),
                    players,
                    num(damage),
                    deaths,
                    kills
                );
            }
            h.push_str("</tbody></table></div>");
        }
    }

    // Сводка за все ГВГ: кланы рядом.
    h.push_str("<div class=\"page\"><div class=\"top\">РАЗБОР ГВГ · УРОН ПО ДРАКОНАМ</div><h2>Урон по драконам за все ГВГ</h2>");
    let legend = r
        .summary
        .dragons
        .iter()
        .map(|d| format!("Д{} — {} ({} МСК)", d.n, d.name, d.event))
        .collect::<Vec<_>>()
        .join(" · ");
    let _ = write!(h, "<div class=\"legend\">{}</div>", html_esc(&legend));
    h.push_str("<div class=\"cols\">");
    for c in &r.summary.clans {
        let _ = write!(
            h,
            "<div><div class=\"sub\"><span style=\"color:{}\"><b>{}</b></span> · {} игроков · {}</div>",
            clan_color(&c.name),
            html_esc(&c.name),
            c.players,
            kk(c.damage)
        );
        h.push_str("<table><thead><tr><th>№</th><th>Игрок</th><th>Класс</th>");
        for d in &r.summary.dragons {
            let _ = write!(h, "<th>Д{}</th>", d.n);
        }
        h.push_str("<th>Всего</th></tr></thead><tbody>");
        for p in &c.rows {
            let _ = write!(
                h,
                "<tr><td>{}</td><td class=\"player\">{}</td><td>{}</td>",
                p.rank,
                html_esc(&who(&p.nick, p.id)),
                html_esc(&p.class)
            );
            for v in &p.by_dragon {
                let _ = write!(h, "<td>{}</td>", if *v > 0 { num(*v) } else { "—".to_string() });
            }
            let _ = write!(h, "<td>{}</td></tr>", num(p.damage));
        }
        h.push_str("</tbody></table></div>");
    }
    h.push_str("</div>");

    h.push_str("<h3>Примечания</h3><ul>");
    for note in [
        "Статистика записана по московскому времени (UTC+3).",
        "Появление, победа и сторона взяты из системного чата; локация — из позиционной отметки клиента.",
        "Нулевые записи урона — удары, пришедшие уже после смерти дракона.",
        "Боги считаются по навыку «Покров света»: уникальные персонажи каждого клана.",
        "Удары осадных машин по строениям исключены из отчётов и списков.",
        "Лечение: в текущем захвате нет пакетов с величиной лечения, поэтому суммы исцеления не строятся.",
    ] {
        let _ = write!(h, "<li>{}</li>", html_esc(note));
    }
    h.push_str("</ul></div>");

    h.push_str("</body></html>");
    h
}

pub fn history_many(db: &Db, sessions: &[String]) -> Result<GvgHistory, String> {
    let report = build_many(db, sessions)?;
    let entries: Vec<GvgHistoryEntry> = report
        .events
        .iter()
        .map(|ev| GvgHistoryEntry {
            session: report.session.clone(),
            session_name: format!("Объединённый ({} записей)", sessions.len()),
            event: ev.event.clone(),
            date: ev.date.clone(),
            dragons: ev.dragons.clone(),
        })
        .collect();
    let dragons = entries.iter().map(|e| e.dragons.len()).sum();
    let deaths_summary = deaths(db, sessions, "").ok();
    Ok(GvgHistory {
        entries,
        summary: report.summary,
        deaths: deaths_summary,
        sessions: sessions.len(),
        dragons,
        note: report.note,
    })
}

/// Выгрузить разбор ГВГ: сводку по драконам, игроков, смерти, машины и Markdown.
pub fn export(db: &Db, session: &str, out_dir: &Path) -> Result<Vec<PathBuf>, String> {
    let r = build(db, session)?;
    let deaths_info = deaths(db, &[session.to_string()], "").ok();
    let mut files = export_report(&r, deaths_info.as_ref(), out_dir)?;
    if let Some(p) = export_machines(db, &[session.to_string()], out_dir)? {
        files.push(p);
    }
    Ok(files)
}

/// Выгрузить объединённый разбор нескольких записей за один период ГВГ.
pub fn export_period_many(
    db: &Db,
    sessions: &[String],
    period: &str,
    out_dir: &Path,
) -> Result<Vec<PathBuf>, String> {
    let r = build_period(db, sessions, period)?;
    let deaths_info = deaths(db, sessions, period).ok();
    let mut files = export_report(&r, deaths_info.as_ref(), out_dir)?;
    if let Some(p) = export_machines(db, sessions, out_dir)? {
        files.push(p);
    }
    Ok(files)
}

/// Выгрузить объединённый разбор нескольких записей.
pub fn export_many(db: &Db, sessions: &[String], out_dir: &Path) -> Result<Vec<PathBuf>, String> {
    let r = build_many(db, sessions)?;
    let deaths_info = deaths(db, sessions, "").ok();
    let mut files = export_report(&r, deaths_info.as_ref(), out_dir)?;
    if let Some(p) = export_machines(db, sessions, out_dir)? {
        files.push(p);
    }
    Ok(files)
}

/// Кто и когда управлял осадными машинами — по маркеру привязки.
fn export_machines(
    db: &Db,
    sessions: &[String],
    out_dir: &Path,
) -> Result<Option<PathBuf>, String> {
    let conn = db.connection();
    let mut rows: Vec<Vec<String>> = Vec::new();
    // Одно и то же окно машины видно в нескольких записях: выгружаем один раз.
    let mut seen_spans: std::collections::HashSet<(u32, u32, i64, i64)> =
        std::collections::HashSet::new();
    for session in sessions {
        let sid: Option<i64> = conn
            .query_row(
                "SELECT id FROM sessions WHERE path=?1",
                params![session],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(sid) = sid else { continue };
        let (chars, _guilds, clan_map) = load_session_identity(db, sid);
        let label = Path::new(session)
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| session.clone());
        let mut stmt = conn
            .prepare(
                "SELECT machine,player,time FROM machine_binds
                 WHERE session_id=?1 AND time IS NOT NULL ORDER BY time",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![sid], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    r.get::<_, i64>(1)? as u32,
                    r.get::<_, f64>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut current: HashMap<u32, (u32, f64, f64)> = HashMap::new();
        let mut spans: Vec<(u32, u32, f64, f64)> = Vec::new();
        for row in it.flatten() {
            let (machine, player, time) = row;
            if !chars.contains_key(&player) {
                continue;
            }
            if let Some(cur) = current.get_mut(&player) {
                if cur.0 == machine && time - cur.2 <= 30.0 {
                    cur.2 = time;
                    continue;
                }
            }
            if let Some(cur) = current.insert(player, (machine, time, time)) {
                spans.push((cur.0, player, cur.1, cur.2));
            }
        }
        for (player, cur) in current {
            spans.push((cur.0, player, cur.1, cur.2));
        }
        spans.sort_by(|a, b| a.2.partial_cmp(&b.2).unwrap_or(std::cmp::Ordering::Equal));
        for (machine, player, start, end) in spans {
            if !seen_spans.insert((
                machine,
                player,
                (start * 10.0).round() as i64,
                (end * 10.0).round() as i64,
            )) {
                continue;
            }
            let nick = chars
                .get(&player)
                .map(|(n, _, _)| n.clone())
                .unwrap_or_else(|| format!("id {player}"));
            let guild = clan_map.get(&player).cloned().unwrap_or_default();
            let kind = if guild == OUR_CLAN {
                "осадная машина защитников"
            } else if guild == ENEMY_CLAN {
                "осадная машина атакующих"
            } else {
                "осадная машина"
            };
            rows.push(vec![
                label.clone(),
                format!("{machine:#x}"),
                kind.to_string(),
                nick,
                player.to_string(),
                guild,
                crate::msk_datetime_ms(start),
                crate::msk_datetime_ms(end),
                format!("{:.1}", end - start),
            ]);
        }
    }
    if rows.is_empty() {
        return Ok(None);
    }
    let head = vec![
        "Запись".to_string(),
        "Машина".to_string(),
        "Тип".to_string(),
        "Игрок".to_string(),
        "ID".to_string(),
        "Клан".to_string(),
        "Начало".to_string(),
        "Конец".to_string(),
        "Секунд".to_string(),
    ];
    let path = out_dir.join("ГВГ_машины.csv");
    crate::write_csv(&path, &head, &rows)?;
    Ok(Some(path))
}

/// Точное время дракона: `+08.200`, `-10.500` (три знака после точки).
fn dragon_time_text(t: f64) -> String {
    let sign = if t < 0.0 { "-" } else { "+" };
    format!("{sign}{:06.3}", t.abs())
}

/// Подпись времени павшего от первого удара по дракону.
fn casualty_time(c: &GvgDragonCasualty) -> String {
    c.t.map(dragon_time_text).unwrap_or_default()
}

/// Секунда павшего от первого удара: минус — до боя.
fn casualty_second(c: &GvgDragonCasualty) -> Option<f64> {
    c.t
}

fn export_report(
    r: &GvgReport,
    death_info: Option<&GvgDeaths>,
    out_dir: &Path,
) -> Result<Vec<PathBuf>, String> {
    if r.events.is_empty() {
        return Err("в записи нет драконов ГВГ".to_string());
    }
    std::fs::create_dir_all(out_dir)
        .map_err(|e| format!("не удалось создать {}: {e}", out_dir.display()))?;
    let mut files = Vec::new();

    // 1. Сводка за все ГВГ: только те, кто бил.
    let mut head = vec![
        "Клан".to_string(),
        "№".to_string(),
        "Игрок".to_string(),
        "ID".to_string(),
        "Класс".to_string(),
    ];
    for d in &r.summary.dragons {
        head.push(format!("Д{} ({}, {})", d.n, d.name, d.event));
    }
    head.extend(["Драконов".to_string(), "Всего".to_string(), "Доля".to_string()]);
    let mut rows: Vec<Vec<String>> = Vec::new();
    for c in &r.summary.clans {
        for p in &c.rows {
            let mut row = vec![
                c.name.clone(),
                p.rank.to_string(),
                who(&p.nick, p.id),
                p.id.to_string(),
                p.class.clone(),
            ];
            for v in &p.by_dragon {
                row.push(if *v > 0 { v.to_string() } else { String::new() });
            }
            row.push(p.dragons.to_string());
            row.push(p.damage.to_string());
            row.push(format!("{:.1}%", p.share));
            rows.push(row);
        }
    }
    let p = out_dir.join("ГВГ_урон_по_драконам.csv");
    crate::write_csv(&p, &head, &rows)?;
    files.push(p);

    // 2. Сводка по драконам.
    let head = vec![
        "Событие", "Дракон", "Начало", "Победа", "Длительность, с", "Записей урона",
        "С уроном", "Нулевых", "Урон", "Игроков", "Локация", "Координаты", "Последний удар",
    ]
    .into_iter()
    .map(String::from)
    .collect::<Vec<_>>();
    let mut rows: Vec<Vec<String>> = Vec::new();
    for d in r.events.iter().flat_map(|e| e.dragons.iter()) {
        rows.push(vec![
            format!("ГВГ {}", d.event),
            d.title.clone(),
            d.start.clone(),
            d.win.clone().unwrap_or_default(),
            format!("{:.1}", d.duration),
            (d.pos + d.zero).to_string(),
            d.pos.to_string(),
            d.zero.to_string(),
            d.total.to_string(),
            d.players.to_string(),
            d.location
                .as_ref()
                .map(|l| l.label.clone())
                .unwrap_or_default(),
            d.location
                .as_ref()
                .map(|l| format!("{}, {}", l.x, l.y))
                .unwrap_or_default(),
            d.killer.clone(),
        ]);
    }
    let p = out_dir.join("ГВГ_сводка.csv");
    crate::write_csv(&p, &head, &rows)?;
    files.push(p);

    // 3. Игроки по каждому дракону (с периодом в имени, чтобы не перезаписать
    //    одноимённых драконов из 20:00 и 22:00).
    for ev in &r.events {
        for d in &ev.dragons {
        let head = vec![
            "№", "Игрок", "ID", "Класс", "Клан", "Записей урона", "Попадание", "Нулевых",
            "Урон", "Доля", "×100 000", "Первый удар от спавна, с", "Навыки",
        ]
        .into_iter()
        .map(String::from)
        .collect::<Vec<_>>();
        let rows = d
            .all_players
            .iter()
            .map(|p| {
                vec![
                    p.rank.to_string(),
                    who(&p.nick, p.id),
                    p.id.to_string(),
                    p.class.clone(),
                    p.clan.clone(),
                    p.recs.to_string(),
                    p.pos.to_string(),
                    p.zero.to_string(),
                    p.damage.to_string(),
                    format!("{:.1}%", p.share),
                    p.caps.to_string(),
                    p.first_hit_spawn.map(|v| format!("{v:+.3}")).unwrap_or_default(),
                    p.skills.clone(),
                ]
            })
            .collect::<Vec<_>>();
        let p = out_dir.join(format!(
            "ГВГ_дракон_{}_{}_{}.csv",
            ev.event.replace(":", "-"),
            d.n,
            safe_file(&d.name)
        ));
        crate::write_csv(&p, &head, &rows)?;
        files.push(p);
        }
    }

    // 3b. Подробности по всем драконам одним CSV: павшие, контроль
    //     и массовые навыки в одной таблице с колонкой «Таблица».
    {
        let head = vec![
            "Событие", "Дракон", "Таблица", "Игрок", "ID", "Класс", "Клан", "Цель",
            "Секунда", "До", "Длит.", "Убийца", "Урон по дракону", "Контроль", "Навык",
            "ID навыка", "Целей", "Всплеск 2 с", "По дракону", "Источник", "Связь",
            "Получено", "Перенесено", "Ударов связи", "От кого",
        ]
        .into_iter()
        .map(String::from)
        .collect::<Vec<_>>();
        let empty = || String::new();
        let mut rows: Vec<Vec<String>> = Vec::new();
        for ev in &r.events {
            for d in &ev.dragons {
                let base = [format!("ГВГ {}", ev.event), d.title.clone()];
                for x in &d.casualties {
                    rows.push(vec![
                        base[0].clone(),
                        base[1].clone(),
                        "павшие".to_string(),
                        who(&x.nick, x.id),
                        x.id.to_string(),
                        x.class.clone(),
                        x.clan.clone(),
                        empty(),
                        casualty_second(x).map(|v| format!("{v:.3}")).unwrap_or_default(),
                        empty(),
                        empty(),
                        x.killer_nick.clone(),
                        x.damage.to_string(),
                        x.control.clone(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                    ]);
                }
                for c in &d.controls {
                    rows.push(vec![
                        base[0].clone(),
                        base[1].clone(),
                        "контроль".to_string(),
                        who(&c.source_nick, c.source),
                        c.source.to_string(),
                        c.source_class.clone(),
                        c.source_clan.clone(),
                        who(&c.target_nick, c.target),
                        format!("{:.3}", c.from),
                        format!("{:.3}", c.to),
                        format!("{:.2}", c.duration),
                        empty(),
                        empty(),
                        c.control.clone(),
                        c.skill_name.clone(),
                        c.skill.to_string(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                    ]);
                }
                for x in &d.mass {
                    rows.push(vec![
                        base[0].clone(),
                        base[1].clone(),
                        "массовые".to_string(),
                        who(&x.nick, x.id),
                        x.id.to_string(),
                        x.class.clone(),
                        x.clan.clone(),
                        empty(),
                        format!("{:.3}", x.at),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                        empty(),
                        x.skill_name.clone(),
                        x.skill.to_string(),
                        x.targets.to_string(),
                        x.burst.to_string(),
                        if x.on_dragon { "да" } else { "нет" }.to_string(),
                        x.source.clone(),
                        if x.deadly { "да" } else { "нет" }.to_string(),
                        x.link_received.to_string(),
                        x.link_damage.to_string(),
                        x.link_hits.to_string(),
                        link_sources_text(x),
                    ]);
                }
            }
        }
        if !rows.is_empty() {
            let p = out_dir.join("ГВГ_драконы_подробно.csv");
            crate::write_csv(&p, &head, &rows)?;
            files.push(p);
        }
    }

    // 4. Покрытие зоны (что клиент увидел, пока был в локации).
    let head = vec![
        "Событие".to_string(),
        "Дата".to_string(),
        "Игроков в зоне".to_string(),
        "Урон".to_string(),
        "Появления".to_string(),
        "Авторов чата".to_string(),
    ];
    let rows: Vec<Vec<String>> = r
        .events
        .iter()
        .filter_map(|ev| {
            ev.coverage.as_ref().map(|c| {
                vec![
                    format!("ГВГ {}", ev.event),
                    ev.date.clone(),
                    c.players.to_string(),
                    c.damage.to_string(),
                    c.seen.to_string(),
                    c.chat.to_string(),
                ]
            })
        })
        .collect();
    if !rows.is_empty() {
        let p = out_dir.join("ГВГ_покрытие_зоны.csv");
        crate::write_csv(&p, &head, &rows)?;
        files.push(p);
    }

    // 4b. Убийства и смерти: CSVs + отдельный Markdown.
    let mut death_md = String::new();
    if let Some(d) = death_info {
        if !d.deaths.is_empty() {
            let head = vec!["Клан", "Убийств", "Смертей", "Игроков", "K/D"]
                .into_iter()
                .map(String::from)
                .collect::<Vec<_>>();
            let rows = d
                .clan_stats
                .iter()
                .map(|c| {
                    vec![
                        c.name.clone(),
                        c.kills.to_string(),
                        c.deaths.to_string(),
                        c.players.to_string(),
                        kd_text(c.kills, c.deaths),
                    ]
                })
                .collect::<Vec<_>>();
            let p = out_dir.join("ГВГ_убийства_и_смерти_по_кланам.csv");
            crate::write_csv(&p, &head, &rows)?;
            files.push(p);

            let head = vec!["№", "Игрок", "ID", "Класс", "Клан", "Убийств", "Смертей", "K/D", "Всего"]
                .into_iter()
                .map(String::from)
                .collect::<Vec<_>>();
            let rows = d
                .players
                .iter()
                .map(|p| {
                    vec![
                        p.rank.to_string(),
                        who(&p.nick, p.id),
                        p.id.to_string(),
                        p.class.clone(),
                        p.clan.clone(),
                        p.kills.to_string(),
                        p.deaths.to_string(),
                        kd_text(p.kills, p.deaths),
                        (p.kills + p.deaths).to_string(),
                    ]
                })
                .collect::<Vec<_>>();
            let p = out_dir.join("ГВГ_убийства_и_смерти_по_игрокам.csv");
            crate::write_csv(&p, &head, &rows)?;
            files.push(p);

            let head = vec![
                "Время", "Жертва", "ID жертвы", "Класс жертвы", "Клан жертвы", "Убийца",
                "ID убийцы", "Класс убийцы", "Клан убийцы", "X", "Z",
            ]
            .into_iter()
            .map(String::from)
            .collect::<Vec<_>>();
            let rows = d
                .deaths
                .iter()
                .map(|x| {
                    vec![
                        x.time_text.clone(),
                        x.victim_nick.clone(),
                        x.victim.to_string(),
                        x.victim_class.clone(),
                        x.victim_clan.clone(),
                        x.killer_nick.clone(),
                        x.killer.to_string(),
                        x.killer_class.clone(),
                        x.killer_clan.clone(),
                        x.x.map(|v| format!("{v:.1}")).unwrap_or_default(),
                        x.z.map(|v| format!("{v:.1}")).unwrap_or_default(),
                    ]
                })
                .collect::<Vec<_>>();
            let p = out_dir.join("ГВГ_смерти_лог.csv");
            crate::write_csv(&p, &head, &rows)?;
            files.push(p);

            let _ = writeln!(death_md, "# Убийства и смерти за все ГВГ\n");
            let _ = writeln!(death_md, "{}\n", d.note);
            let rows = d
                .clan_stats
                .iter()
                .map(|c| {
                    vec![
                        c.name.clone(),
                        c.kills.to_string(),
                        c.deaths.to_string(),
                        c.players.to_string(),
                        kd_text(c.kills, c.deaths),
                    ]
                })
                .collect::<Vec<_>>();
            let _ = writeln!(death_md, "## По кланам\n");
            let _ = writeln!(
                death_md,
                "{}",
                md_table(&["Клан", "Убийств", "Смертей", "Игроков", "K/D"], &rows)
            );
            if d.other_kills > 0 {
                let _ = writeln!(
                    death_md,
                    "\nУбийств мобами/неизвестными (не засчитаны кланам): {}.\n",
                    d.other_kills
                );
            }
            let rows = d
                .players
                .iter()
                .map(|p| {
                    vec![
                        p.rank.to_string(),
                        format!("{} ({})", who(&p.nick, p.id), p.id),
                        p.class.clone(),
                        p.clan.clone(),
                        p.kills.to_string(),
                        p.deaths.to_string(),
                        kd_text(p.kills, p.deaths),
                        (p.kills + p.deaths).to_string(),
                    ]
                })
                .collect::<Vec<_>>();
            let _ = writeln!(death_md, "\n## Игроки: убийства и смерти\n");
            let _ = writeln!(
                death_md,
                "{}",
                md_table(
                    &["№", "Игрок", "Класс", "Клан", "Убийств", "Смертей", "K/D", "Всего"],
                    &rows
                )
            );
            let p = out_dir.join("ГВГ_убийства_и_смерти.md");
            std::fs::write(&p, &death_md)
                .map_err(|e| format!("не удалось записать {}: {e}", p.display()))?;
            files.push(p);
        }
    }

    // 5. Markdown.
    let rec_name = Path::new(&r.session)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| r.session.clone());
    let date = r.events.first().map(|e| e.date.clone()).unwrap_or_default();
    let mut md = String::new();
    let _ = writeln!(md, "# ГВГ · {date}\n\nЗапись: `{rec_name}`\n");
    for ev in &r.events {
        let _ = writeln!(md, "\n## ГВГ {} МСК · {}\n", ev.event, ev.date);
        for d in &ev.dragons {
            let _ = writeln!(md, "### {}\n", d.title);
            let mut facts = vec![format!("начало {}", d.start)];
            match &d.location {
                Some(l) => facts.push(format!("локация: {}", l.label)),
                None => facts.push("локация: нет отметки позиции до боя".to_string()),
            }
            if !d.gods.is_empty() {
                facts.push(format!(
                    "богов: {}",
                    d.gods
                        .iter()
                        .map(|g| format!("{}: {} персонажей", g.clan, g.players))
                        .collect::<Vec<_>>()
                        .join(", ")
                ));
            }
            if let Some(sp) = &d.spawn {
                facts.push(format!("появление {sp}"));
            }
            if let Some(w) = &d.win {
                facts.push(format!("победа {}", d.side.clone().unwrap_or_default()));
                facts.push(format!("время победы {w}"));
            }
            facts.push(format!("длительность {:.1} с", d.duration));
            facts.push(format!("последний удар: {}", d.killer));
            let _ = writeln!(md, "- {}", facts.join("; "));
            let _ = writeln!(
                md,
                "- урон {} · попаданий {} · нулевых {} · игроков {}\n",
                num(d.total), d.pos, d.zero, d.players
            );
            let rows = d
                .clans
                .iter()
                .map(|c| {
                    vec![
                        c.name.clone(),
                        num(c.damage),
                        c.players.to_string(),
                        format!("{:.1}%", c.share),
                    ]
                })
                .collect::<Vec<_>>();
            let _ = writeln!(md, "{}", md_table(&["Клан", "Урон", "Игроков", "Доля"], &rows));
            let rows = d
                .all_players
                .iter()
                .map(|p| {
                    vec![
                        p.rank.to_string(),
                        format!("{} ({})", who(&p.nick, p.id), p.id),
                        p.class.clone(),
                        p.clan.clone(),
                        p.pos.to_string(),
                        num(p.damage),
                        format!("{:.1}%", p.share),
                    ]
                })
                .collect::<Vec<_>>();
            let _ = writeln!(
                md,
                "\n#### Игроки\n\n{}",
                md_table(&["№", "Игрок", "Класс", "Клан", "Попаданий", "Урон", "Доля"], &rows)
            );
            let rows = d
                .skills
                .iter()
                .map(|s| {
                    vec![
                        s.name.clone(),
                        s.id.to_string(),
                        s.hits.to_string(),
                        num(s.damage),
                        num(s.avg),
                        format!("{:.1}%", s.share),
                    ]
                })
                .collect::<Vec<_>>();
            let _ = writeln!(
                md,
                "#### Навыки (топ-25)\n\n{}",
                md_table(&["Навык", "ID", "Ударов", "Урон", "Средний", "Доля"], &rows)
            );
            if !d.casualties.is_empty() {
                let rows = d
                    .casualties
                    .iter()
                    .map(|x| {
                        vec![
                            casualty_time(x),
                            format!("{} ({})", who(&x.nick, x.id), x.id),
                            [x.class.clone(), x.clan.clone()]
                                .into_iter()
                                .filter(|s| !s.is_empty())
                                .collect::<Vec<_>>()
                                .join(" · "),
                            x.killer_nick.clone(),
                            x.damage.to_string(),
                            x.control.clone(),
                        ]
                    })
                    .collect::<Vec<_>>();
                let _ = writeln!(
                    md,
                    "\n#### Не смогли бить дракона\n\n{}",
                    md_table(
                        &["Время", "Игрок", "Класс · клан", "Убийца", "Урон по дракону", "Контроль"],
                        &rows
                    )
                );
            }
            if !d.controls.is_empty() {
                let rows = d
                    .controls
                    .iter()
                    .map(|c| {
                        vec![
                            format!("{} ({})", who(&c.source_nick, c.source), c.source),
                            format!("{} ({})", who(&c.target_nick, c.target), c.target),
                            format!("{} ({})", c.skill_name, c.skill),
                            c.control.clone(),
                            dragon_time_text(c.from),
                            dragon_time_text(c.to),
                            format!("{:.3}", c.duration),
                        ]
                    })
                    .collect::<Vec<_>>();
                let _ = writeln!(
                    md,
                    "\n#### Контроль\n\n{}",
                    md_table(&["От", "По", "Навык", "Контроль", "С", "До", "Длит."], &rows)
                );
            }
            if !d.mass.is_empty() {
                let rows = d
                    .mass
                    .iter()
                    .map(|x| {
                        vec![
                            format!("{} ({})", who(&x.nick, x.id), x.id),
                            [x.class.clone(), x.clan.clone()]
                                .into_iter()
                                .filter(|s| !s.is_empty())
                                .collect::<Vec<_>>()
                                .join(" · "),
                            format!("{} ({})", x.skill_name, x.skill),
                            x.targets.to_string(),
                            x.burst.to_string(),
                            if x.on_dragon { "да" } else { "нет" }.to_string(),
                            x.source.clone(),
                            dragon_time_text(x.at),
                            if x.deadly { "да" } else { "нет" }.to_string(),
                            x.link_received.to_string(),
                            x.link_damage.to_string(),
                            x.link_hits.to_string(),
                            link_sources_text(x),
                        ]
                    })
                    .collect::<Vec<_>>();
                let _ = writeln!(
                    md,
                    "\n#### Массовые навыки\n\n{}",
                    md_table(
                        &["Игрок", "Класс · клан", "Навык", "Целей", "Всплеск 2 с", "По дракону", "Источник", "Секунда", "Смертельная связь", "Получено", "Перенесено", "Ударов связи", "От кого"],
                        &rows
                    )
                );
            }
        }
    }

    let covs: Vec<&GvgEvent> = r.events.iter().filter(|e| e.coverage.is_some()).collect();
    if !covs.is_empty() {
        let _ = writeln!(md, "\n## Покрытие зоны\n");
        let _ = writeln!(
            md,
            "Сколько разных игроков клиент увидел, пока стоял в локации (урон + появления). \
             Чат — мировой, его автор не обязательно находится в зоне.\n"
        );
        let rows: Vec<Vec<String>> = covs
            .iter()
            .map(|ev| {
                let c = ev.coverage.as_ref().unwrap();
                vec![
                    format!("ГВГ {}", ev.event),
                    c.players.to_string(),
                    c.damage.to_string(),
                    c.seen.to_string(),
                    c.chat.to_string(),
                ]
            })
            .collect();
        let _ = writeln!(
            md,
            "{}",
            md_table(&["Событие", "Игроков", "Урон", "Появления", "Чат"], &rows)
        );
    }

    let _ = writeln!(md, "\n## Урон по драконам за все ГВГ\n");
    let legend = r
        .summary
        .dragons
        .iter()
        .map(|d| format!("Д{} — {} ({} МСК)", d.n, d.name, d.event))
        .collect::<Vec<_>>()
        .join(" · ");
    let _ = writeln!(md, "Обозначения: {legend}.\n");
    let _ = writeln!(
        md,
        "Только те, кто нанёс урон хотя бы одному дракону; нулевые удары и не бившие убраны.\n"
    );
    let mut head: Vec<String> = vec!["№".into(), "Игрок".into(), "Класс".into()];
    for d in &r.summary.dragons {
        head.push(format!("Д{}", d.n));
    }
    head.push("Драконов".into());
    head.push("Всего".into());
    for c in &r.summary.clans {
        let rows = c
            .rows
            .iter()
            .map(|p| {
                let mut row = vec![
                    p.rank.to_string(),
                    format!("{} ({})", who(&p.nick, p.id), p.id),
                    p.class.clone(),
                ];
                for v in &p.by_dragon {
                    row.push(if *v > 0 { num(*v) } else { "—".to_string() });
                }
                row.push(p.dragons.to_string());
                row.push(num(p.damage));
                row
            })
            .collect::<Vec<_>>();
        let _ = writeln!(md, "\n### {}: {} игроков\n", c.name, c.players);
        let head_ref: Vec<&str> = head.iter().map(|s| s.as_str()).collect();
        let _ = writeln!(md, "{}", md_table(&head_ref, &rows));
    }
    if !death_md.is_empty() {
        let _ = writeln!(md, "\n{}", death_md);
    }
    let p = out_dir.join("ГВГ_разбор.md");
    std::fs::write(&p, md).map_err(|e| format!("не удалось записать {}: {e}", p.display()))?;
    files.push(p);

    Ok(files)
}

// ─────────────────────────── фокус по персонажу ───────────────────────────

/// Собеседник в фокусе: кто бил героя или кого бил герой.
#[derive(Clone, Debug, Default, Serialize)]
pub struct FocusPeer {
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub guild: String,
    pub hits: u64,
    pub damage: u64,
    /// Доля в общем уроне направления, %.
    pub share: f64,
    pub top_skill: String,
    /// Сетевой ID топ-навыка (0 — не определён).
    pub top_skill_id: u32,
    /// Сколько секунд игрок управлял осадной машиной за период.
    pub machine_seconds: f64,
    /// Убийства и смерти этого игрока за период (по журналу смертей).
    pub kills: u32,
    pub deaths: u32,
}

/// Навык в фокусе: чем били героя или чем бил он.
#[derive(Clone, Debug, Default, Serialize)]
pub struct FocusSkill {
    pub id: u32,
    pub name: String,
    pub hits: u64,
    pub damage: u64,
    pub share: f64,
    /// Сколько ударов навыка пришло скриптовой командой 603.
    pub script_hits: u32,
}

/// Поддержка в фокусе: лечение, очищение, рассеивание, контроль или бафф.
#[derive(Clone, Debug, Default, Serialize)]
pub struct FocusSupportSkill {
    pub id: u32,
    pub name: String,
    /// лечение / очищение / рассеивание / контроль / бафф.
    pub kind: String,
    /// true — применил выбранный игрок, false — применили к нему.
    pub outgoing: bool,
    pub hits: u64,
    /// Сумма лечения (только для kind = «лечение»).
    pub amount: u64,
    pub targets: u64,
}

/// Одно событие поддержки: когда, каким навыком, на кого и сколько.
#[derive(Clone, Debug, Default, Serialize)]
pub struct FocusSupportEvent {
    /// Секунды от начала записи.
    pub t: f64,
    pub skill: u32,
    pub name: String,
    /// лечение / очищение / рассеивание / контроль / бафф / самоэффект.
    pub kind: String,
    /// true — применил выбранный игрок, false — применили к нему.
    pub outgoing: bool,
    pub peer: u32,
    pub peer_name: String,
    /// Сумма лечения (для эффектов 0).
    pub amount: u64,
}

/// Точка графика: секунды от начала записи и урон за отрезок.
#[derive(Clone, Debug, Default, Serialize)]
pub struct FocusPoint {
    pub t: i64,
    pub incoming: u64,
    pub outgoing: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct PlayerSummary {
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub guild: String,
    pub damage_out: u64,
    pub damage_in: u64,
    /// Урон скриптовой командой 603 (входит в damage_out/damage_in).
    pub script_damage: u64,
    pub heal_out: u64,
    pub heal_in: u64,
    pub kills: u32,
    pub deaths: u32,
    pub machine_seconds: f64,
    pub machine_windows: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct PlayersReport {
    pub periods: Vec<String>,
    pub players: Vec<PlayerSummary>,
    pub note: String,
}

/// Сводка по всем игрокам записи: урон в обе стороны, машины, убийства/смерти.
pub fn players(db: &Db, session_path: &str, period: &str) -> Result<PlayersReport, String> {
    let conn = db.connection();
    let sid: i64 = conn
        .query_row(
            "SELECT id FROM sessions WHERE path=?1",
            params![session_path],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("запись не в базе: {session_path}"))?;
    let (aliases, class_fallback, _guild_fallback) = load_identity_fallbacks(db);
    let mut chars: HashMap<u32, (String, String, u32)> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT id,nickname,class,COALESCE(guild_id,0) FROM characters")
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)? as u32,
                ))
            })
            .map_err(|e| e.to_string())?;
        for (id, nick, class, gid) in it.flatten() {
            chars.insert(id, (nick, class, gid));
        }
    }
    add_pet_chars(&conn, sid, &mut chars);
    let mut guilds: HashMap<u32, String> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT id,name FROM guilds")
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        for (gid, name) in it.flatten() {
            guilds.insert(gid, name);
        }
    }
    let clan_map = session_clan_map(db, sid, &chars, &guilds);
    let info = |id: u32| -> (String, String, String) {
        let (mut nick, mut class, gid) = chars.get(&id).cloned().unwrap_or_default();
        if nick.is_empty() {
            nick = aliases.get(&id).cloned().unwrap_or_default();
        }
        if class.is_empty() {
            class = class_fallback.get(&id).cloned().unwrap_or_default();
        }
        let _ = gid;
        let guild = clan_map.get(&id).cloned().unwrap_or_default();
        (nick, class, guild)
    };
    let machine_totals = structures(db, session_path, period)
        .map(|r| r.machine_totals)
        .unwrap_or_default();
    let machines: HashMap<u32, (f64, usize)> = machine_totals
        .iter()
        .map(|m| (m.player, (m.seconds, m.windows)))
        .collect();
    let mut periods: BTreeSet<u32> = BTreeSet::new();
    let mut acc: HashMap<u32, (u64, u64)> = HashMap::new();
    let mut script_acc: HashMap<u32, u64> = HashMap::new();
    let mut heal_acc: HashMap<u32, (u64, u64)> = HashMap::new();
    let mut raw_hits: Vec<Hit> = Vec::new();
    let pets = load_session_pets(&conn, sid);
    let mut stmt = conn
        .prepare(
            "SELECT attacker,target,skill,damage,time,stream,owner,packet FROM damage_hits
             WHERE session_id=?1 AND time IS NOT NULL ORDER BY \"offset\"",
        )
        .map_err(|e| e.to_string())?;
    let it = stmt
        .query_map(params![sid], |r| {
            let raw = (r.get::<_, Option<i64>>(0)?.unwrap_or(0) as u32) & 0x7FFF_FFFF;
            let owner = r.get::<_, Option<i64>>(6)?;
            let (attacker, pet) = resolve_actor(raw, owner, &pets);
            Ok(Hit {
                attacker,
                pet,
                target: r.get::<_, i64>(1)? as u32,
                skill: r.get::<_, i64>(2)? as u32,
                damage: r.get::<_, i64>(3)?.max(0) as u64,
                time: r.get::<_, Option<f64>>(4)?,
                offset: 0,
                stream: r.get::<_, Option<i64>>(5)?.unwrap_or(0),
                script: r.get::<_, Option<i64>>(7)?.unwrap_or(0) == 603,
                flag: 0,
                extra: 0,
                variant: 0,
            })
        })
        .map_err(|e| e.to_string())?;
    for row in it.flatten() {
        raw_hits.push(row);
    }
    for h in dedup_stream_hits(raw_hits) {
        let Some(time) = h.time else { continue };
        let owner_att = h.attacker;
        let att = hit_actor(&h);
        let tgt = h.target;
        let damage = h.damage;
        if is_nonplayer(owner_att) || is_nonplayer(tgt) {
            continue;
        }
        // Только две стороны ГВГ: чужие гильдии и неизвестные не попадают в итоги.
        if !matches!(
            clan_map.get(&owner_att).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) || !matches!(
            clan_map.get(&tgt).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) {
            continue;
        }
        if let Some(base) = period_base(time) {
            periods.insert(base);
        }
        if !in_period(time, period) {
            continue;
        }
        if att != 0 {
            acc.entry(att).or_default().0 += damage;
        }
        if tgt != 0 {
            acc.entry(tgt).or_default().1 += damage;
        }
        if h.script && att != 0 {
            *script_acc.entry(att).or_default() += damage;
        }
    }
    for h in dedup_stream_heals(load_session_heals(&conn, sid, None)?) {
        let Some(time) = h.time else { continue };
        let healer = h.actor();
        let tgt = h.target;
        let amount = h.amount;
        if !matches!(
            clan_map.get(&h.healer).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) || !matches!(
            clan_map.get(&tgt).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) {
            continue;
        }
        if let Some(base) = period_base(time) {
            periods.insert(base);
        }
        if !in_period(time, period) {
            continue;
        }
        heal_acc.entry(healer).or_default().0 += amount;
        heal_acc.entry(tgt).or_default().1 += amount;
    }
    let mut ids: BTreeSet<u32> = acc.keys().copied().collect();
    ids.extend(heal_acc.keys().copied());
    ids.extend(machines.keys().copied());
    let death_report = deaths(db, &[session_path.to_string()], period).unwrap_or_default();
    let kills_by: HashMap<u32, u32> = death_report
        .players
        .iter()
        .map(|p| (p.id, p.kills as u32))
        .collect();
    let deaths_by: HashMap<u32, u32> = death_report
        .players
        .iter()
        .map(|p| (p.id, p.deaths as u32))
        .collect();
    let mut players = Vec::new();
    for id in ids {
        if !matches!(
            clan_map.get(&id).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) {
            continue;
        }
        let (nick, class, guild) = info(id);
        let (out, inc) = acc.get(&id).copied().unwrap_or_default();
        let (heal_out, heal_in) = heal_acc.get(&id).copied().unwrap_or_default();
        let (seconds, windows) = machines.get(&id).copied().unwrap_or_default();
        players.push(PlayerSummary {
            id,
            nick: if nick.is_empty() { format!("id {id}") } else { nick },
            class,
            guild,
            damage_out: out,
            damage_in: inc,
            script_damage: script_acc.get(&id).copied().unwrap_or(0),
            heal_out,
            heal_in,
            kills: kills_by.get(&id).copied().unwrap_or(0),
            deaths: deaths_by.get(&id).copied().unwrap_or(0),
            machine_seconds: seconds,
            machine_windows: windows,
        });
    }
    players.sort_by(|a, b| b.damage_out.cmp(&a.damage_out).then(b.heal_out.cmp(&a.heal_out)));
    Ok(PlayersReport {
        periods: periods
            .into_iter()
            .map(|h| format!("{h:02}:00"))
            .collect(),
        players,
        note: "Убийства и смерти — по PLAYER_DEAD (S2C::CMD 27); своя смерть (BE_KILLED) в лог не входит. Питомцы и призывы с известным владельцем показаны отдельными строками «Вид (владелец)» и наследуют сторону владельца, без владельца исключены. Лечение — из команды 602, питомцы-лекари также отдельными строками. Урон наблюдателей из их потоков (команды 142/144) добавлен в обе стороны. Время в машине — по привязке к осадной машине.".to_string(),
    })
}

/// Разбор ГВГ вокруг одного персонажа.
#[derive(Clone, Debug, Default, Serialize)]
pub struct GvgFocus {
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub guild: String,
    /// Выбранный период ГВГ: пусто, `20:00` или `22:00`.
    pub period: String,
    pub total_in: u64,
    pub total_out: u64,
    /// Урон скриптовой командой 603 (входит в total_in/total_out).
    pub script_in: u64,
    pub script_out: u64,
    pub script_hits_in: u64,
    pub script_hits_out: u64,
    /// Вылечил / получил лечения за период (команда 602).
    pub heal_out: u64,
    pub heal_in: u64,
    pub heal_hits_out: u64,
    pub heal_hits_in: u64,
    /// Сколько раз герой убил / погиб за период (по PLAYER_DEAD).
    pub kills: u32,
    pub deaths: u32,
    pub hits_in: u64,
    pub hits_out: u64,
    /// Время в осадной машине за выбранный период.
    pub machine_seconds: f64,
    pub machine_count: u32,
    /// Кто бил героя.
    pub incoming: Vec<FocusPeer>,
    /// Кого бил герой.
    pub outgoing: Vec<FocusPeer>,
    pub incoming_skills: Vec<FocusSkill>,
    pub outgoing_skills: Vec<FocusSkill>,
    /// Лечение и положительные навыки по навыкам (602 + 139).
    pub support_skills: Vec<FocusSupportSkill>,
    /// События поддержки: время, навык, цель и сумма.
    pub support_events: Vec<FocusSupportEvent>,
    pub timeline: Vec<FocusPoint>,
    /// Все участники записи для выбора.
    pub players: Vec<FocusPeer>,
    /// Часы ГВГ, по которым есть удары.
    pub periods: Vec<String>,
    pub note: String,
}

/// Часы начала ГВГ по МСК. Бои идут только 20:00–22:00 и 22:00–24:00.
pub(crate) const GVG_HOURS: [u32; 2] = [20, 22];

/// День недели по МСК: 0 — воскресенье, 4 — четверг.
fn msk_weekday(y: i64, m: u32, d: u32) -> u32 {
    (crate::days_from_civil(y, m, d) + 4).rem_euclid(7) as u32
}

/// Окно ГВГ для момента времени; `None` — это не время ГВГ.
///
/// ГВГ бывает только в четверг (с 22:00) и в воскресенье (20:00 и 22:00).
/// Время старта может съехать на минуту-две из-за разных территорий,
/// поэтому границы окон чуть мягче.
fn gvg_window(ts: f64) -> Option<u32> {
    let (y, m, d, h, _, _) = msk_parts(ts);
    match msk_weekday(y, m, d) {
        // Воскресенье: окно 20:00 длится до 22:00, затем 22:00.
        // Всё, что раньше 20:00, не ГВГ.
        0 => match h {
            20 | 21 => Some(20),
            22 | 23 => Some(22),
            _ => None,
        },
        // Четверг: только позднее окно, начиная ровно с 22:00.
        4 => match h {
            22 | 23 => Some(22),
            _ => None,
        },
        _ => None,
    }
}

/// Окно ГВГ вместе с датой его начала. Для боёв 22:00, которые
/// перевалили за полночь, дата остаётся датой старта (четверг/воскресенье).
fn event_window_at(ts: f64) -> Option<(String, u32)> {
    let (y, m, d, h, _, _) = msk_parts(ts);
    if let Some(base) = gvg_window(ts) {
        return Some((format!("{d:02}.{m:02}.{y}"), base));
    }
    // Продолжение ночного боя 22:00 после полуночи (00:00–04:59).
    if h < 5 {
        let prev = crate::days_from_civil(y, m, d) - 1;
        let (py, pm, pd) = crate::civil_from_days(prev);
        let dow = msk_weekday(py, pm, pd);
        if dow == 0 || dow == 4 {
            return Some((format!("{pd:02}.{pm:02}.{py}"), 22));
        }
    }
    None
}

/// Период ГВГ может быть с датой: `13.12.2026 22:00` или просто `22:00`.
/// Возвращает (дата, окно).
fn split_period(period: &str) -> (Option<&str>, &str) {
    let p = period.trim();
    if let Some((a, b)) = p.split_once(' ') {
        (Some(a.trim()), b.trim())
    } else if p.contains(':') {
        (None, p)
    } else if p.contains('.') {
        (Some(p), "")
    } else {
        (None, p)
    }
}

/// Час попадает в выбранный период ГВГ.
///
/// Старт — ровно 20:00 или 22:00 по МСК (четверг/воскресенье): всё, что
/// раньше, не считается. Конец не обрезается по 00:00: ночной бой 22:00
/// продолжается и после полуночи, пока в записи есть данные.
fn in_period(time: f64, period: &str) -> bool {
    if period.trim().is_empty() {
        return true;
    }
    let (date, hour) = split_period(period);
    if hour.trim().is_empty() {
        let Some(date) = date else {
            return true;
        };
        if msk_date(time) == date {
            return true;
        }
        return event_window_at(time)
            .map(|(d, _)| d == date)
            .unwrap_or(false);
    }
    let Some(base) = hour.split(':').next().and_then(|x| x.parse::<u32>().ok()) else {
        return true;
    };
    // Периодов вне окон ГВГ не существует.
    if !GVG_HOURS.contains(&base) {
        return false;
    }
    let Some((event_date, win)) = event_window_at(time) else {
        return false;
    };
    if win != base {
        return false;
    }
    if let Some(date) = date {
        if event_date != date {
            return false;
        }
    }
    true
}

/// Начало двухчасового окна ГВГ по времени МСК: `20:xx` и `21:xx` → `20:00`.
fn period_base(time: f64) -> Option<u32> {
    event_window_at(time).map(|(_, h)| h)
}

#[derive(Clone, Debug)]
struct GvgSessionRow {
    sid: i64,
    started: i64,
}

fn prune_cache() -> &'static std::sync::Mutex<HashMap<String, (std::time::Instant, Vec<String>)>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<HashMap<String, (std::time::Instant, Vec<String>)>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

fn prune_covered_sessions(db: &Db, sessions: &[String]) -> Vec<String> {
    // Десятки вызовов за один разбор (отчёт, игроки, лечение, журнал, карта)
    // не должны по десять раз пересчитывать одни и те же потоки позиций.
    let mut sorted = sessions.to_vec();
    sorted.sort();
    let key = sorted.join("|");
    if let Ok(cache) = prune_cache().lock() {
        if let Some((at, value)) = cache.get(&key) {
            if at.elapsed() < std::time::Duration::from_secs(120) {
                return value.clone();
            }
        }
    }
    let conn = db.connection();
    struct Sig {
        path: String,
        total: i64,
        streams: HashMap<(i64, i64, i64), usize>,
    }
    let mut list: Vec<Sig> = Vec::new();
    for session in sessions {
        let Ok(sid) = conn
            .query_row(
                "SELECT id FROM sessions WHERE path=?1",
                params![session],
                |r| r.get::<_, i64>(0),
            )
            .optional()
        else {
            continue;
        };
        let Some(sid) = sid else { continue };
        let mut streams: HashMap<(i64, i64, i64), usize> = HashMap::new();
        let mut total = 0i64;
    if let Ok(mut stmt) = conn.prepare(
        "SELECT stream,COUNT(*),MIN(time),MAX(time) FROM positions
         WHERE session_id=?1 AND time IS NOT NULL GROUP BY stream",
    ) {
            if let Ok(rows) = stmt.query_map(params![sid], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<f64>>(2)?,
                    r.get::<_, Option<f64>>(3)?,
                ))
            }) {
                for (stream, count, mn, mx) in rows.flatten() {
                    let _ = stream;
                    let key = (
                        count,
                        mn.unwrap_or(0.0).mul_add(10.0, 0.0).round() as i64,
                        mx.unwrap_or(0.0).mul_add(10.0, 0.0).round() as i64,
                    );
                    *streams.entry(key).or_default() += 1;
                    total += count;
                }
            }
        }
        list.push(Sig {
            path: session.clone(),
            total,
            streams,
        });
    }
    let mut drop = vec![false; list.len()];
    for i in 0..list.len() {
        if list[i].total == 0 || list[i].streams.is_empty() {
            continue;
        }
        for j in 0..list.len() {
            if i == j || list[j].total <= list[i].total {
                continue;
            }
            // Все потоки позиций i присутствуют в более полной записи j
            // (например, отдельные клиенты внутри объединённой записи).
            let covered = list[i]
                .streams
                .iter()
                .all(|(sig, need)| list[j].streams.get(sig).copied().unwrap_or(0) >= *need);
            if covered {
                drop[i] = true;
                break;
            }
        }
    }
    let result: Vec<String> = list
        .into_iter()
        .zip(drop)
        .filter_map(|(s, d)| (!d).then_some(s.path))
        .collect();
    if let Ok(mut cache) = prune_cache().lock() {
        let ttl = std::time::Duration::from_secs(300);
        cache.retain(|_, (at, _)| at.elapsed() < ttl);
        cache.insert(key, (std::time::Instant::now(), result.clone()));
    }
    result
}

fn resolve_gvg_sessions(db: &Db, sessions: &[String]) -> Result<Vec<GvgSessionRow>, String> {
    let conn = db.connection();
    let pruned = prune_covered_sessions(db, sessions);
    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut seen_prints: HashSet<u64> = HashSet::new();
    let mut out = Vec::new();
    for session in &pruned {
        if !seen_paths.insert(session.clone()) {
            continue;
        }
        if let Some(fp) = session_fingerprint(session) {
            if !seen_prints.insert(fp) {
                continue;
            }
        }
        let row: Option<(i64, i64)> = conn
            .query_row(
                "SELECT id,started_at FROM sessions WHERE path=?1",
                params![session],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some((sid, started)) = row {
            out.push(GvgSessionRow { sid, started });
        }
    }
    Ok(out)
}

fn load_chars_guilds(
    db: &Db,
) -> Result<
    (
        HashMap<u32, (String, String, u32)>,
        HashMap<u32, String>,
    ),
    String,
> {
    let conn = db.connection();
    let mut chars: HashMap<u32, (String, String, u32)> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT id,nickname,class,COALESCE(guild_id,0) FROM characters")
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)? as u32,
                ))
            })
            .map_err(|e| e.to_string())?;
        for (cid, nick, class, gid) in it.flatten() {
            chars.insert(cid, (nick, class, gid));
        }
    }
    let mut guilds: HashMap<u32, String> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT id,name FROM guilds")
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)? as u32, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        for (gid, name) in it.flatten() {
            guilds.insert(gid, name);
        }
    }
    Ok((chars, guilds))
}

/// Карты кланов по каждой записи и объединённая (голосование по записям).
fn merged_clan_maps(
    db: &Db,
    rows: &[GvgSessionRow],
    chars: &HashMap<u32, (String, String, u32)>,
    guilds: &HashMap<u32, String>,
) -> (Vec<HashMap<u32, String>>, HashMap<u32, String>) {
    let session_maps: Vec<HashMap<u32, String>> = rows
        .iter()
        .map(|r| session_clan_map(db, r.sid, chars, guilds))
        .collect();
    let mut votes: HashMap<u32, HashMap<String, usize>> = HashMap::new();
    for map in &session_maps {
        for (cid, name) in map {
            if name.is_empty() {
                continue;
            }
            *votes.entry(*cid).or_default().entry(name.clone()).or_default() += 1;
        }
    }
    let mut out = HashMap::new();
    for (cid, counts) in votes {
        let best = counts
            .into_iter()
            .max_by(|a, b| {
                let rank = |s: &str| usize::from(s == OUR_CLAN || s == ENEMY_CLAN);
                a.1.cmp(&b.1)
                    .then_with(|| rank(&a.0).cmp(&rank(&b.0)))
                    .then_with(|| b.0.cmp(&a.0))
            })
            .map(|(name, _)| name);
        if let Some(name) = best {
            out.insert(cid, name);
        }
    }
    (session_maps, out)
}

fn side_count(map: &HashMap<u32, String>) -> usize {
    map.values()
        .filter(|name| name.as_str() == OUR_CLAN || name.as_str() == ENEMY_CLAN)
        .count()
}

/// Удары из нескольких записей без задвоений: сначала лучшая запись (больше
/// известных участников сторон и потоков), остальные добавляют только новое.
/// Участники боя для выбора в фокусе: те же пары, что проходят фильтр
/// кланов/неигроков, но без загрузки всех ударов в память.
fn load_merged_participants(
    db: &Db,
    rows: &[GvgSessionRow],
    clan_map: &HashMap<u32, String>,
) -> Result<HashSet<u32>, String> {
    let conn = db.connection();
    let mut out = HashSet::new();
    for row in rows {
        let pets = load_session_pets(&conn, row.sid);
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT attacker,target,owner FROM damage_hits WHERE session_id=?1",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![row.sid], |r| {
                Ok((
                    r.get::<_, Option<i64>>(0)?,
                    r.get::<_, i64>(1)? as u32,
                    r.get::<_, Option<i64>>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for (raw_att, tgt, owner) in it.flatten() {
            let raw = (raw_att.unwrap_or(0) as u32) & 0x7FFF_FFFF;
            let (att, pet) = resolve_actor(raw, owner, &pets);
            let actor = pet.unwrap_or(att);
            if att == 0 || actor == 0 || tgt == 0 || is_nonplayer(att) || is_nonplayer(tgt) {
                continue;
            }
            if matches!(clan_map.get(&att).map(String::as_str), Some(OUR_CLAN) | Some(ENEMY_CLAN))
                && matches!(clan_map.get(&tgt).map(String::as_str), Some(OUR_CLAN) | Some(ENEMY_CLAN))
            {
                out.insert(actor);
                out.insert(tgt);
            }
        }
    }
    Ok(out)
}

/// Попарные разницы времён одинаковых событий из разных потоков.
#[derive(Default)]
pub(crate) struct ClockEvidence {
    pairs: HashMap<((usize, i64), (usize, i64)), Vec<f64>>,
    counts: HashMap<(usize, i64), usize>,
}

impl ClockEvidence {
    /// Добавить свидетельства: событие = (наблюдатель, время, ключ).
    ///
    /// Ключ одинаков у одного и того же события в разных потоках: удар
    /// (атакующий, цель, навык, урон), HP строения (строение, HP) и т.п.
    pub(crate) fn add<I>(&mut self, items: I)
    where
        I: IntoIterator<Item = ((usize, i64), f64, (u32, u32, u32, u64))>,
    {
        let mut by_key: BTreeMap<(u32, u32, u32, u64), Vec<((usize, i64), f64)>> = BTreeMap::new();
        for (obs, t, key) in items {
            *self.counts.entry(obs).or_default() += 1;
            by_key.entry(key).or_default().push((obs, t));
        }
        for list in by_key.values() {
            if list.len() < 2 {
                continue;
            }
            for i in 0..list.len() {
                for j in i + 1..list.len() {
                    if list[i].0 == list[j].0 {
                        continue;
                    }
                    let d = list[j].1 - list[i].1;
                    if d.abs() > 12.0 {
                        continue;
                    }
                    let (a, b) = if list[i].0 <= list[j].0 {
                        (list[i].0, list[j].0)
                    } else {
                        (list[j].0, list[i].0)
                    };
                    // d всегда «время b минус время a».
                    let d = if list[i].0 == a { d } else { -d };
                    let e = self.pairs.entry((a, b)).or_default();
                    if e.len() < 2000 {
                        e.push(d);
                    }
                }
            }
        }
    }

    /// Сдвиги часов: пары с устойчивой медианой связываются в граф, от самого
    /// полного потока каждой компоненты считается общий сдвиг.
    pub(crate) fn solve(&mut self) -> HashMap<(usize, i64), f64> {
        let mut edges: HashMap<(usize, i64), Vec<((usize, i64), f64)>> = HashMap::new();
        for ((a, b), mut ds) in std::mem::take(&mut self.pairs) {
            if ds.len() < 30 {
                continue;
            }
            ds.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
            let med = ds[ds.len() / 2];
            let near = ds.iter().filter(|d| (*d - med).abs() <= 2.0).count();
            if near * 100 < ds.len() * 50 {
                continue; // разброс большой: это не одно и то же событие
            }
            edges.entry(a).or_default().push((b, med));
            edges.entry(b).or_default().push((a, -med));
        }
        let mut shifts: HashMap<(usize, i64), f64> = HashMap::new();
        // Детерминированный обход: иначе пограничные события то сходятся, то нет.
        for list in edges.values_mut() {
            list.sort_by_key(|(o, _)| *o);
        }
        let mut roots: Vec<(usize, i64)> = self.counts.keys().copied().collect();
        roots.sort_by(|a, b| {
            self.counts
                .get(b)
                .cmp(&self.counts.get(a))
                .then_with(|| a.cmp(b))
        });
        for root in roots {
            if shifts.contains_key(&root) {
                continue;
            }
            shifts.insert(root, 0.0);
            let mut queue = vec![root];
            while let Some(cur) = queue.pop() {
                let shift = shifts.get(&cur).copied().unwrap_or(0.0);
                for (next, d) in edges.get(&cur).cloned().unwrap_or_default() {
                    if shifts.contains_key(&next) {
                        continue;
                    }
                    shifts.insert(next, shift + d);
                    queue.push(next);
                }
            }
        }
        shifts
    }
}

/// Сдвиги часов наблюдателей по одному источнику свидетельств.
pub(crate) fn clock_shifts_from<I>(items: I) -> HashMap<(usize, i64), f64>
where
    I: IntoIterator<Item = ((usize, i64), f64, (u32, u32, u32, u64))>,
{
    let mut ev = ClockEvidence::default();
    ev.add(items);
    ev.solve()
}

fn load_merged_hits(
    db: &Db,
    rows: &[GvgSessionRow],
    session_maps: &[HashMap<u32, String>],
    only: Option<u32>,
) -> Result<Vec<Hit>, String> {
    let conn = db.connection();
    let mut per_session: Vec<(usize, usize, usize, Vec<Hit>)> = Vec::new();
    let mut stmt = conn
        .prepare(
            "SELECT attacker,target,skill,damage,time,\"offset\",stream,owner,packet,flag,extra,variant FROM damage_hits
             WHERE session_id=?1
               AND (?2 IS NULL OR attacker=?2 OR target=?2 OR owner=?2)",
        )
        .map_err(|e| e.to_string())?;
    for (idx, row) in rows.iter().enumerate() {
        let pets = load_session_pets(&conn, row.sid);
        let mut raw: Vec<Hit> = Vec::new();
        let it = stmt
            .query_map(params![row.sid, only.map(|v| v as i64)], |r| {
                let raw = (r.get::<_, Option<i64>>(0)?.unwrap_or(0) as u32) & 0x7FFF_FFFF;
                let owner = r.get::<_, Option<i64>>(7)?;
                let (attacker, pet) = resolve_actor(raw, owner, &pets);
                Ok(Hit {
                    attacker,
                    pet,
                    target: r.get::<_, i64>(1)? as u32,
                    skill: r.get::<_, i64>(2)? as u32,
                    damage: r.get::<_, i64>(3)?.max(0) as u64,
                    time: r.get::<_, Option<f64>>(4)?,
                    offset: r.get::<_, i64>(5)?,
                    stream: r.get::<_, Option<i64>>(6)?.unwrap_or(0),
                    script: r.get::<_, Option<i64>>(8)?.unwrap_or(0) == 603,
                    flag: r.get::<_, i64>(9)?.clamp(0, 255) as u8,
                    extra: r.get::<_, i64>(10)?.clamp(0, 255) as u8,
                    variant: r.get::<_, i64>(11)?.clamp(0, 255) as u8,
                })
            })
            .map_err(|e| e.to_string())?;
        for h in it.flatten() {
            raw.push(h);
        }
        let streams: HashSet<i64> = raw.iter().map(|h| h.stream).collect();
        let sides = session_maps.get(idx).map(side_count).unwrap_or(0);
        per_session.push((sides, streams.len(), raw.len(), raw));
    }
    // Сначала идут более полные записи: при совпадении удара из двух
    // записей сохраняется версия основной записи.
    per_session.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2.cmp(&a.2))
    });
    let mut all: Vec<(usize, Hit)> = Vec::new();
    for (rank, (_, _, _, hits)) in per_session.into_iter().enumerate() {
        all.extend(hits.into_iter().map(|h| (rank, h)));
    }
    all.sort_by(|(sa, a), (sb, b)| {
        a.time
            .unwrap_or(f64::INFINITY)
            .partial_cmp(&b.time.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.offset.cmp(&b.offset))
            .then_with(|| sa.cmp(sb))
    });
    // Выравниваем часы наблюдателей: один удар у разных записей расходится
    // на секунды, и без этого он остаётся дважды.
    let shifts = clock_shifts_from(all.iter().filter_map(|(rank, h)| {
        h.time.map(|t| {
            (
                (*rank, h.stream),
                t,
                (hit_actor(h), h.target, h.skill, h.damage),
            )
        })
    }));
    let norm = |sid: usize, stream: i64, t: f64| {
        t - shifts.get(&(sid, stream)).copied().unwrap_or(0.0)
    };
    let mut recent: HashMap<(u32, u32, u32, u64), Vec<(f64, usize, i64)>> = HashMap::new();
    let mut kept: Vec<Hit> = Vec::with_capacity(all.len());
    for (sid, h) in all {
        if let Some(t) = h.time {
            let nt = norm(sid, h.stream, t);
            let key = (hit_actor(&h), h.target, h.skill, h.damage);
            let entries = recent.entry(key).or_default();
            // Окно сырых времён с запасом на сдвиг часов.
            entries.retain(|(et, _, _)| t - *et <= 15.0);
            let duplicate = entries.iter().any(|(et, esid, estream)| {
                let en = norm(*esid, *estream, *et);
                if *esid != sid {
                    (nt - en).abs() <= 2.5
                } else {
                    *estream != h.stream && (nt - en).abs() <= 2.0
                }
            });
            if duplicate {
                continue;
            }
            entries.push((t, sid, h.stream));
        }
        kept.push(h);
    }
    Ok(kept)
}

/// Время в осадных машинах по игрокам без задвоений между записями.
fn merged_machine_totals(
    db: &Db,
    rows: &[GvgSessionRow],
    period: &str,
    chars: &HashMap<u32, (String, String, u32)>,
) -> HashMap<u32, (f64, u32)> {
    let conn = db.connection();
    let mut seen: HashSet<(u32, u32, i64)> = HashSet::new();
    let mut binds: Vec<(u32, u32, f64)> = Vec::new();
    for row in rows {
        if let Ok(mut stmt) = conn.prepare(
            "SELECT machine,player,time FROM machine_binds
             WHERE session_id=?1 AND time IS NOT NULL ORDER BY time",
        ) {
            if let Ok(it) = stmt.query_map(params![row.sid], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    r.get::<_, i64>(1)? as u32,
                    r.get::<_, f64>(2)?,
                ))
            }) {
                for (machine, player, time) in it.flatten() {
                    if !chars.contains_key(&player) {
                        continue;
                    }
                    if seen.insert((machine, player, (time * 10.0).round() as i64)) {
                        binds.push((player, machine, time));
                    }
                }
            }
        }
    }
    binds.sort_by(|a, b| a.2.partial_cmp(&b.2).unwrap_or(std::cmp::Ordering::Equal));
    let mut cur: HashMap<u32, (u32, f64, f64)> = HashMap::new();
    let mut spans: Vec<(u32, f64, f64)> = Vec::new();
    for (player, machine, time) in binds {
        if let Some(c) = cur.get_mut(&player) {
            if c.0 == machine && time - c.2 <= 30.0 {
                c.2 = time;
                continue;
            }
        }
        if let Some(c) = cur.insert(player, (machine, time, time)) {
            spans.push((player, c.1, c.2));
        }
    }
    for (player, c) in cur {
        spans.push((player, c.1, c.2));
    }
    let mut out: HashMap<u32, (f64, u32)> = HashMap::new();
    for (player, start, end) in spans {
        if !in_period(start, period) {
            continue;
        }
        let e = out.entry(player).or_default();
        e.0 += (end - start).max(0.0);
        e.1 += 1;
    }
    out
}

fn gvg_base_time(rows: &[GvgSessionRow], hits: &[Hit]) -> f64 {
    let mut base = rows
        .iter()
        .filter(|r| r.started > 1_000_000_000)
        .map(|r| r.started as f64)
        .fold(f64::INFINITY, f64::min);
    if !base.is_finite() {
        base = hits
            .iter()
            .filter_map(|h| h.time)
            .fold(f64::INFINITY, f64::min);
    }
    if base.is_finite() {
        base
    } else {
        0.0
    }
}

/// Разбор ГВГ по одному персонажу: входящие и исходящие удары, навыки, время.
#[allow(dead_code)]
pub fn focus(
    db: &Db,
    session_path: &str,
    id: u32,
    period: &str,
) -> Result<GvgFocus, String> {
    focus_many(db, &[session_path.to_string()], id, period)
}

/// Разбор ГВГ по персонажу по одной или нескольким записям без задвоений.
pub fn focus_many(
    db: &Db,
    sessions: &[String],
    id: u32,
    period: &str,
) -> Result<GvgFocus, String> {
    let mut out = GvgFocus {
        id,
        period: period.to_string(),
        note: "Питомцы и призывы с известным владельцем показаны отдельными строками «Вид (владелец)» и наследуют сторону владельца, без владельца исключены. Цель удара — WID. Имя цели известно, только если её ID есть в базе: \
               остальные показаны номером. Урон наблюдателя по игрокам и по нему (команды 142/144) входит в обе стороны. \
               Лечение — из команды 602, применения очищения/рассеивания/контроля/баффов — из команды 139 (точный наложенный статус и активные бафы в трафике не видны). Время — от начала записи."
            .to_string(),
        ..Default::default()
    };
    let rows = resolve_gvg_sessions(db, sessions)?;
    if rows.is_empty() {
        return Ok(out);
    }
    let (mut chars, guilds) = load_chars_guilds(db)?;
    {
        let conn = db.connection();
        add_pets_for_rows(&conn, &rows, &mut chars);
    }
    let skills = load_skill_names(db);
    let (aliases, class_fallback, _guild_fallback) = load_identity_fallbacks(db);
    let skill_name = |sid: u32| -> String {
        if sid == 0 {
            return "авто".to_string();
        }
        skills
            .get(&sid)
            .cloned()
            .unwrap_or_else(|| format!("навык {sid}"))
    };
    let (session_maps, clan_map) = merged_clan_maps(db, &rows, &chars, &guilds);
    if sessions.len() > 1 {
        out.note = format!(
            "{} Объединено записей: {}; дубли ударов из разных записей и потоков сведены.",
            out.note,
            sessions.len()
        );
    }
    let info = |cid: u32| -> (String, String, String) {
        let (mut nick, mut class, gid) = chars.get(&cid).cloned().unwrap_or_default();
        if nick.is_empty() {
            nick = aliases.get(&cid).cloned().unwrap_or_default();
        }
        if class.is_empty() {
            class = class_fallback.get(&cid).cloned().unwrap_or_default();
        }
        let _ = gid;
        let guild = clan_map.get(&cid).cloned().unwrap_or_default();
        (nick, class, guild)
    };
    let only = if id == 0 { None } else { Some(id) };
    let merged_hits = load_merged_hits(db, &rows, &session_maps, only)?;
    let merged_heals = load_merged_heals(db, &rows, only)?;
    let merged_effects = load_merged_effects(db, &rows, only)?;
    let started = gvg_base_time(&rows, &merged_hits);
    {
        let mut periods: BTreeSet<u32> = BTreeSet::new();
        for h in &merged_hits {
            if let Some(t) = h.time {
                if let Some(base) = period_base(t) {
                    periods.insert(base);
                }
            }
        }
        out.periods = periods
            .into_iter()
            .map(|h| format!("{h:02}:00"))
            .collect();
    }

    // Направление: 0 — били его, 1 — бил он.
    let mut peers: [HashMap<u32, (u64, u64)>; 2] = Default::default();
    let mut peer_skills: [HashMap<(u32, u32), u64>; 2] = Default::default();
    let mut skills_acc: [HashMap<u32, (u64, u64)>; 2] = Default::default();
    let mut skills_script: [HashMap<u32, u32>; 2] = Default::default();
    let mut buckets: BTreeMap<i64, (u64, u64)> = BTreeMap::new();
    let mut outgoing_all: HashMap<u32, (u64, u64)> = HashMap::new();
    let mut participants: HashSet<u32> = load_merged_participants(db, &rows, &clan_map)?;
    // Границы всего боя в выбранном периоде: график рисуется на всём ГВГ,
    // а не только на отрезке активности выбранного персонажа.
    let mut span: Option<(f64, f64)> = None;

    for h in merged_hits {
        let time = h.time;
        if let Some(time) = time {
            if !in_period(time, period) {
                continue;
            }
        } else if !period.trim().is_empty() {
            continue;
        }
        let owner_att = h.attacker;
        let att = hit_actor(&h);
        let tgt = h.target;
        let skill = h.skill;
        let damage = h.damage;
        // Призывы без известного владельца и строения не попадают в урон по игрокам
        // (призывы с владельцем учтены отдельными строками).
        if is_nonplayer(owner_att) || is_nonplayer(tgt) {
            continue;
        }
        if !matches!(
            clan_map.get(&owner_att).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) || !matches!(
            clan_map.get(&tgt).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) {
            continue;
        }
        if let Some(time) = time {
            span = Some(match span {
                None => (time, time),
                Some((a, b)) => (a.min(time), b.max(time)),
            });
        }
        if att != 0 {
            participants.insert(att);
            let e = outgoing_all.entry(att).or_default();
            e.0 += 1;
            e.1 += damage;
        }
        if tgt != 0 {
            participants.insert(tgt);
        }
        let dirs: [Option<usize>; 2] = [
            if tgt == id { Some(0) } else { None },
            if att == id { Some(1) } else { None },
        ];
        for dir in dirs.into_iter().flatten() {
            let peer = if dir == 0 { att } else { tgt };
            if peer == 0 {
                continue;
            }
            let e = peers[dir].entry(peer).or_default();
            e.0 += 1;
            e.1 += damage;
            let se = skills_acc[dir].entry(skill).or_default();
            se.0 += 1;
            se.1 += damage;
            if h.script {
                *skills_script[dir].entry(skill).or_default() += 1;
                if dir == 0 {
                    out.script_in += damage;
                    out.script_hits_in += 1;
                } else {
                    out.script_out += damage;
                    out.script_hits_out += 1;
                }
            }
            *peer_skills[dir].entry((peer, skill)).or_default() += damage;
            if let Some(time) = time {
                let t = ((time - started) / 30.0).floor();
                if t >= 0.0 {
                    let b = buckets.entry(t as i64).or_default();
                    if dir == 0 {
                        b.0 += damage;
                    } else {
                        b.1 += damage;
                    }
                }
            }
        }
    }

    // Поддержка: (навык, применил ли герой, тип) → сумма, срабатывания, цели.
    let mut support_acc: HashMap<(u32, bool, &'static str), (u64, u64, HashSet<u32>)> =
        HashMap::new();
    let mut support_events: Vec<FocusSupportEvent> = Vec::new();
    for h in merged_heals {
        let Some(time) = h.time else {
            if !period.trim().is_empty() {
                continue;
            }
            continue;
        };
        if !in_period(time, period) {
            continue;
        }
        if !matches!(
            clan_map.get(&h.healer).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) || !matches!(
            clan_map.get(&h.target).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) {
            continue;
        }
        let healer = h.actor();
        if healer == id {
            out.heal_out += h.amount;
            out.heal_hits_out += 1;
        }
        if h.target == id {
            out.heal_in += h.amount;
            out.heal_hits_in += 1;
        }
        let direction = if healer == id {
            Some((true, h.target))
        } else if h.target == id {
            Some((false, healer))
        } else {
            None
        };
        if let Some((outgoing, peer)) = direction {
            let e = support_acc.entry((h.skill, outgoing, "лечение")).or_default();
            e.0 += h.amount;
            e.1 += 1;
            e.2.insert(peer);
            support_events.push(FocusSupportEvent {
                t: time - started,
                skill: h.skill,
                name: skill_name(h.skill),
                kind: "лечение".into(),
                outgoing,
                peer,
                peer_name: info(peer).0,
                amount: h.amount,
            });
        }
    }

    for e in merged_effects {
        if crate::parse::effects::is_noise(e.skill) {
            continue;
        }
        let Some(time) = e.time else {
            if !period.trim().is_empty() {
                continue;
            }
            continue;
        };
        if !in_period(time, period) {
            continue;
        }
        if !matches!(
            clan_map.get(&e.source).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) || !matches!(
            clan_map.get(&e.target).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) {
            continue;
        }
        let same_side = clan_map.get(&e.source) == clan_map.get(&e.target);
        let kind = support_kind(e.skill).or_else(|| {
            if same_side {
                Some(if e.source == e.target { "самоэффект" } else { "бафф" })
            } else {
                None
            }
        });
        let Some(kind) = kind else {
            continue;
        };
        // Лечение уже суммировано из команды 602.
        if kind == "лечение" {
            continue;
        }
        let source = e.actor();
        let direction = if source == id {
            Some((true, e.target))
        } else if e.target == id {
            Some((false, source))
        } else {
            None
        };
        if let Some((outgoing, peer)) = direction {
            let entry = support_acc.entry((e.skill, outgoing, kind)).or_default();
            entry.1 += 1;
            entry.2.insert(peer);
            support_events.push(FocusSupportEvent {
                t: time - started,
                skill: e.skill,
                name: skill_name(e.skill),
                kind: kind.to_string(),
                outgoing,
                peer,
                peer_name: info(peer).0,
                amount: 0,
            });
        }
    }

    let (nick, class, guild) = info(id);
    out.nick = nick;
    out.class = class;
    out.guild = guild;
    out.total_in = peers[0].values().map(|v| v.1).sum();
    out.total_out = peers[1].values().map(|v| v.1).sum();
    out.hits_in = peers[0].values().map(|v| v.0).sum();
    out.hits_out = peers[1].values().map(|v| v.0).sum();

    // Время в осадных машинах: окна владения без задвоений записей.
    let machines = merged_machine_totals(db, &rows, period, &chars);
    let machine_secs: HashMap<u32, f64> = machines.iter().map(|(id, v)| (*id, v.0)).collect();
    let machine_cnt: HashMap<u32, u32> = machines.iter().map(|(id, v)| (*id, v.1)).collect();
    out.machine_seconds = machine_secs.get(&id).copied().unwrap_or(0.0);
    out.machine_count = machine_cnt.get(&id).copied().unwrap_or(0);

    let make_peers = |map: &HashMap<u32, (u64, u64)>,
                          tops: &HashMap<(u32, u32), u64>,
                          total: u64|
     -> Vec<FocusPeer> {
        let mut list: Vec<FocusPeer> = map
            .iter()
            .map(|(pid, (hits, damage))| {
                let (nick, class, guild) = info(*pid);
                let top = tops
                    .iter()
                    .filter(|((peer, _), _)| peer == pid)
                    .max_by_key(|(_, dmg)| **dmg)
                    .map(|((_, skill), _)| *skill);
                FocusPeer {
                    id: *pid,
                    nick,
                    class,
                    guild,
                    hits: *hits,
                    damage: *damage,
                    share: if total > 0 {
                        100.0 * *damage as f64 / total as f64
                    } else {
                        0.0
                    },
                    top_skill: top.map(skill_name).unwrap_or_default(),
                    top_skill_id: top.unwrap_or(0),
                    machine_seconds: machine_secs.get(pid).copied().unwrap_or(0.0),
                    kills: 0,
                    deaths: 0,
                }
            })
            .collect();
        list.sort_by(|a, b| b.damage.cmp(&a.damage).then(a.nick.cmp(&b.nick)));
        list
    };
    out.incoming = make_peers(&peers[0], &peer_skills[0], out.total_in);
    out.outgoing = make_peers(&peers[1], &peer_skills[1], out.total_out);

    let make_skills = |map: &HashMap<u32, (u64, u64)>,
                       script: &HashMap<u32, u32>,
                       total: u64|
     -> Vec<FocusSkill> {
        let mut list: Vec<FocusSkill> = map
            .iter()
            .map(|(sid, (hits, damage))| FocusSkill {
                id: *sid,
                name: skill_name(*sid),
                hits: *hits,
                damage: *damage,
                share: if total > 0 {
                    100.0 * *damage as f64 / total as f64
                } else {
                    0.0
                },
                script_hits: script.get(sid).copied().unwrap_or(0),
            })
            .collect();
        list.sort_by(|a, b| b.damage.cmp(&a.damage));
        list
    };
    out.incoming_skills = make_skills(&skills_acc[0], &skills_script[0], out.total_in);
    out.outgoing_skills = make_skills(&skills_acc[1], &skills_script[1], out.total_out);

    out.support_skills = support_acc
        .into_iter()
        .map(|((sid, outgoing, kind), (amount, hits, targets))| FocusSupportSkill {
            id: sid,
            name: skill_name(sid),
            kind: kind.to_string(),
            outgoing,
            hits,
            amount,
            targets: targets.len() as u64,
        })
        .collect();
    out.support_skills.sort_by(|a, b| {
        support_rank(&a.kind)
            .cmp(&support_rank(&b.kind))
            .then_with(|| b.outgoing.cmp(&a.outgoing))
            .then_with(|| b.amount.cmp(&a.amount))
            .then_with(|| b.hits.cmp(&a.hits))
            .then_with(|| a.name.cmp(&b.name))
    });
    support_events.sort_by(|a, b| {
        a.t.partial_cmp(&b.t)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.skill.cmp(&b.skill))
    });
    out.support_events = support_events;

    if let Some((first, last)) = span {
        let min = ((first - started) / 30.0).floor().max(0.0) as i64;
        let max = ((last - started) / 30.0).floor().max(0.0) as i64;
        for t in min..=max {
            let (incoming, outgoing) = buckets.get(&t).copied().unwrap_or((0, 0));
            out.timeline.push(FocusPoint {
                t: t * 30,
                incoming,
                outgoing,
            });
        }
    }

    if id != 0 {
        participants.insert(id);
    }
    let mut players: Vec<FocusPeer> = participants
        .iter()
        .map(|pid| {
            let (nick, class, guild) = info(*pid);
            let (hits, damage) = outgoing_all.get(pid).copied().unwrap_or((0, 0));
            FocusPeer {
                id: *pid,
                nick,
                class,
                guild,
                hits,
                damage,
                machine_seconds: machine_secs.get(pid).copied().unwrap_or(0.0),
                ..Default::default()
            }
        })
        .collect();
    players.sort_by(|a, b| {
        b.damage
            .cmp(&a.damage)
            .then(a.nick.cmp(&b.nick))
            .then(a.id.cmp(&b.id))
    });
    out.players = players;
    if let Ok(dr) = deaths(db, sessions, period) {
        // Парные счёты: сколько раз этот игрок убил героя и сколько раз
        // погиб от героя. Это и есть «кто по кому», а не общие K/D.
        let mut killed_hero: HashMap<u32, u32> = HashMap::new();
        let mut died_to_hero: HashMap<u32, u32> = HashMap::new();
        for d in &dr.deaths {
            if d.victim == id && d.killer != 0 {
                *killed_hero.entry(d.killer).or_default() += 1;
            }
            if d.killer == id && d.victim != 0 {
                *died_to_hero.entry(d.victim).or_default() += 1;
            }
        }
        for peer in out.incoming.iter_mut().chain(out.outgoing.iter_mut()) {
            peer.kills = killed_hero.get(&peer.id).copied().unwrap_or(0);
            peer.deaths = died_to_hero.get(&peer.id).copied().unwrap_or(0);
        }
        if let Some(p) = dr.players.iter().find(|p| p.id == id) {
            out.kills = p.kills as u32;
            out.deaths = p.deaths as u32;
        }
    }
    Ok(out)
}

/// Событие эффекта навыка на выбранном персонаже (для таймлайна бафов/дебафов).
#[derive(Clone, Debug, Serialize)]
pub struct GvgEffectEvent {
    /// Секунды от начала записи.
    pub t: f64,
    pub time: String,
    pub source_id: u32,
    pub source_nick: String,
    pub source_class: String,
    pub source_guild: String,
    pub skill: u32,
    pub name: String,
    pub kind: String,
    /// Длительность по описанию навыка, сек; 0 — неизвестна.
    pub duration: f64,
    pub flags: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgEffects {
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub guild: String,
    pub base: f64,
    /// Максимальное время событий от начала, секунды.
    pub span: f64,
    pub events: Vec<GvgEffectEvent>,
    /// Времена смертей персонажа от начала (секунды): снимают наложенные эффекты.
    pub deaths: Vec<f64>,
    pub note: String,
}

fn load_merged_player_effects(
    db: &Db,
    rows: &[GvgSessionRow],
    id: u32,
) -> Result<Vec<Effect>, String> {
    let conn = db.connection();
    let mut seen: HashMap<(u32, u32, u32, String), Vec<f64>> = HashMap::new();
    let mut kept = Vec::new();
    for row in rows {
        let pets = load_session_pets(&conn, row.sid);
        let mut per: Vec<Effect> = Vec::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT source,target,skill,flags,time,\"offset\",stream,source_owner,target_owner
             FROM effect_events
             WHERE session_id=?1 AND (target=?2 OR target_owner=?2 OR source=?2 OR source_owner=?2)
             ORDER BY time, \"offset\"",
        ) {
            if let Ok(it) = stmt.query_map(params![row.sid, id as i64], |r| {
                let raw_src = r.get::<_, i64>(0)? as u32;
                let raw_tgt = r.get::<_, i64>(1)? as u32;
                let src_owner = r.get::<_, Option<i64>>(7)?;
                let tgt_owner = r.get::<_, Option<i64>>(8)?;
                let (source, pet) = resolve_actor(raw_src, src_owner, &pets);
                Ok(Effect {
                    source,
                    pet,
                    target: resolved_attacker(raw_tgt, tgt_owner),
                    skill: r.get::<_, i64>(2)? as u32,
                    flags: r.get::<_, String>(3)?,
                    time: r.get::<_, Option<f64>>(4)?,
                    offset: r.get::<_, i64>(5)?,
                    stream: r.get::<_, Option<i64>>(6)?.unwrap_or(0),
                })
            }) {
                for e in it.flatten() {
                    if e.target == id {
                        per.push(e);
                    }
                }
            }
        }
        for e in dedup_stream_effects(per) {
            if let Some(t) = e.time {
                let key = (e.actor(), e.target, e.skill, e.flags.clone());
                if let Some(times) = seen.get(&key) {
                    if times.iter().any(|et| (et - t).abs() <= 2.5) {
                        continue;
                    }
                }
            }
            if let Some(t) = e.time {
                seen.entry((e.actor(), e.target, e.skill, e.flags.clone()))
                    .or_default()
                    .push(t);
            }
            kept.push(e);
        }
    }
    kept.sort_by(|a, b| {
        a.time
            .unwrap_or(f64::INFINITY)
            .partial_cmp(&b.time.unwrap_or(f64::INFINITY))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.offset.cmp(&b.offset))
    });
    Ok(kept)
}

/// События эффектов на персонаже для таймлайна бафов/дебафов в ГВГ.
pub fn effects(
    db: &Db,
    sessions: &[String],
    id: u32,
    period: &str,
) -> Result<GvgEffects, String> {
    let mut out = GvgEffects {
        id,
        nick: String::new(),
        class: String::new(),
        guild: String::new(),
        base: 0.0,
        span: 0.0,
        events: Vec::new(),
        deaths: Vec::new(),
        note: "События эффектов — из команды 139 (применение эффекта на цель). Активного списка статусов сервер не присылает; длительность взята из описания навыка, при неизвестной длительности эффект остаётся в последнем состоянии. Очищение/рассеивание/лечение показаны событиями и не считаются длящимися баффами.".into(),
    };
    let rows = resolve_gvg_sessions(db, sessions)?;
    if rows.is_empty() || id == 0 {
        return Ok(out);
    }
    let (mut chars, guilds) = load_chars_guilds(db)?;
    {
        let conn = db.connection();
        add_pets_for_rows(&conn, &rows, &mut chars);
    }
    let skills = load_skill_names(db);
    let (aliases, class_fallback, _) = load_identity_fallbacks(db);
    let (_session_maps, clan_map) = merged_clan_maps(db, &rows, &chars, &guilds);
    let info = |cid: u32| -> (String, String, String) {
        let (mut nick, mut class, _) = chars.get(&cid).cloned().unwrap_or_default();
        if nick.is_empty() {
            nick = aliases.get(&cid).cloned().unwrap_or_default();
        }
        if class.is_empty() {
            class = class_fallback.get(&cid).cloned().unwrap_or_default();
        }
        let guild = clan_map.get(&cid).cloned().unwrap_or_default();
        (nick, class, guild)
    };
    let (nick, class, guild) = info(id);
    out.nick = nick;
    out.class = class;
    out.guild = guild;
    let mut base = rows
        .iter()
        .filter(|r| r.started > 1_000_000_000)
        .map(|r| r.started as f64)
        .fold(f64::INFINITY, f64::min);
    let merged = load_merged_player_effects(db, &rows, id)?;
    if !base.is_finite() {
        base = merged
            .iter()
            .filter_map(|e| e.time)
            .fold(f64::INFINITY, f64::min);
    }
    if !base.is_finite() {
        base = 0.0;
    }
    out.base = base;
    // Смерти персонажа обрывают наложенные эффекты (таймлайн в интерфейсе).
    let conn = db.connection();
    let mut death_times: Vec<f64> = Vec::new();
    for row in &rows {
        if let Ok(mut stmt) = conn.prepare(
            "SELECT time FROM deaths WHERE session_id=?1 AND victim=?2 AND time IS NOT NULL",
        ) {
            if let Ok(it) = stmt.query_map(params![row.sid, id as i64], |r| r.get::<_, f64>(0)) {
                for time in it.flatten() {
                    if !in_period(time, period) {
                        continue;
                    }
                    let t = (time - base).max(0.0);
                    // Одна смерть видна нескольким потокам объединённой записи.
                    if !death_times.iter().any(|x| (x - t).abs() <= 2.5) {
                        death_times.push(t);
                    }
                }
            }
        }
    }
    death_times.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    out.deaths = death_times;
    for e in merged {
        let Some(time) = e.time else { continue };
        if !in_period(time, period) {
            continue;
        }
        let source = e.actor();
        let (snick, sclass, sguild) = info(source);
        let t = (time - base).max(0.0);
        let dur = meta::duration(e.skill).unwrap_or(0.0);
        if t + dur > out.span {
            out.span = t + dur;
        }
        if t > out.span {
            out.span = t;
        }
        out.events.push(GvgEffectEvent {
            t,
            time: msk_time(time),
            source_id: source,
            source_nick: snick,
            source_class: sclass,
            source_guild: sguild,
            skill: e.skill,
            name: skills
                .get(&e.skill)
                .cloned()
                .unwrap_or_else(|| format!("навык {}", e.skill)),
            kind: meta::kind(e.skill).to_string(),
            duration: dur,
            flags: e.flags,
        });
    }
    out.events.sort_by(|a, b| {
        a.t.partial_cmp(&b.t)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.skill.cmp(&b.skill))
    });
    Ok(out)
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct GvgSupportSkill {
    pub id: u32,
    pub name: String,
    pub kind: String,
    pub amount: u64,
    pub events: u64,
    pub casts: u64,
    pub effects: u64,
    /// Сколько разных целей у игрока по этому навыку (для сводки игрока).
    pub targets: u32,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct GvgHealPair {
    pub healer: u32,
    pub healer_nick: String,
    pub healer_class: String,
    pub healer_guild: String,
    pub target: u32,
    pub target_nick: String,
    pub target_class: String,
    pub target_guild: String,
    pub amount: u64,
    pub events: u64,
    pub casts: u64,
    pub effects: u64,
    pub skills: Vec<GvgSupportSkill>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct GvgHealPlayer {
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub guild: String,
    pub heal_out: u64,
    pub heal_in: u64,
    pub heal_events_out: u64,
    pub heal_events_in: u64,
    pub casts_out: u64,
    pub effects_out: u64,
    pub cleanse: u64,
    pub dispel: u64,
    pub save: u64,
    pub control: u64,
    pub targets: u32,
    pub skills: Vec<GvgSupportSkill>,
}

#[derive(Clone, Debug, Serialize)]
pub struct GvgHealReport {
    pub session: String,
    pub period: String,
    pub note: String,
    pub periods: Vec<String>,
    pub total_heal: u64,
    pub total_events: u64,
    pub total_casts: u64,
    pub total_effects: u64,
    pub players: Vec<GvgHealPlayer>,
    pub pairs: Vec<GvgHealPair>,
}

#[derive(Default)]
struct SupportAgg {
    amount: u64,
    events: u64,
    casts: u64,
    effects: u64,
    skills: HashMap<u32, (u64, u64, u64, u64)>, // amount, events, casts, effects
}

fn add_support(
    pair_map: &mut HashMap<(u32, u32), SupportAgg>,
    healer: u32,
    target: u32,
    skill: u32,
    amount: u64,
    events: u64,
    casts: u64,
    effects: u64,
) {
    let p = pair_map.entry((healer, target)).or_default();
    p.amount = p.amount.saturating_add(amount);
    p.events = p.events.saturating_add(events);
    p.casts = p.casts.saturating_add(casts);
    p.effects = p.effects.saturating_add(effects);
    let s = p.skills.entry(skill).or_default();
    s.0 = s.0.saturating_add(amount);
    s.1 = s.1.saturating_add(events);
    s.2 = s.2.saturating_add(casts);
    s.3 = s.3.saturating_add(effects);
}

/// Подробный разбор лечения и поддержки ГВГ: кто кого лечил, очищал,
/// рассеивал и спасал (602 — суммы лечения, 85 — применения, 139 — эффекты).
pub fn heal_report(db: &Db, sessions: &[String], period: &str) -> Result<GvgHealReport, String> {
    let mut out = GvgHealReport {
        session: sessions.join(" | "),
        period: period.to_string(),
        note: "Точный разбор лечения и поддержки: суммы лечения — команда 602 (срабатывания/тики), применения — команда 85, эффекты на целях — команда 139. В таблицу попадают лечение, очищение, рассеивание, спасение (щиты/иммунитет/антисмерть) и контроль; питомцы и растения с известным владельцем показаны отдельными строками «Вид (владелец)» и наследуют сторону владельца. Активного списка статусов в трафике нет, поэтому вид поддержки определяется по навыку (skill_meta.json).".into(),
        periods: Vec::new(),
        total_heal: 0,
        total_events: 0,
        total_casts: 0,
        total_effects: 0,
        players: Vec::new(),
        pairs: Vec::new(),
    };
    let rows = resolve_gvg_sessions(db, sessions)?;
    if rows.is_empty() {
        return Ok(out);
    }
    let (mut chars, guilds) = load_chars_guilds(db)?;
    {
        let conn = db.connection();
        add_pets_for_rows(&conn, &rows, &mut chars);
    }
    let skills = load_skill_names(db);
    let (aliases, class_fallback, _) = load_identity_fallbacks(db);
    let (session_maps, clan_map) = merged_clan_maps(db, &rows, &chars, &guilds);
    let _ = session_maps;
    let info = |cid: u32| -> (String, String, String) {
        let (mut nick, mut class, _) = chars.get(&cid).cloned().unwrap_or_default();
        if nick.is_empty() {
            nick = aliases.get(&cid).cloned().unwrap_or_default();
        }
        if class.is_empty() {
            class = class_fallback.get(&cid).cloned().unwrap_or_default();
        }
        let guild = clan_map.get(&cid).cloned().unwrap_or_default();
        (nick, class, guild)
    };
    let skill_name = |sid: u32| -> String {
        skills
            .get(&sid)
            .cloned()
            .unwrap_or_else(|| format!("навык {sid}"))
    };
    let side_ok = |cid: u32| -> bool {
        matches!(
            clan_map.get(&cid).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        )
    };
    let mut periods: BTreeSet<u32> = BTreeSet::new();
    let mut pair_map: HashMap<(u32, u32), SupportAgg> = HashMap::new();

    for h in load_merged_heals(db, &rows, None)? {
        let Some(time) = h.time else { continue };
        if let Some(base) = period_base(time) {
            periods.insert(base);
        }
        if !in_period(time, period) || !side_ok(h.healer) || !side_ok(h.target) {
            continue;
        }
        if !meta::is_heal(h.skill) {
            continue;
        }
        add_support(&mut pair_map, h.actor(), h.target, h.skill, h.amount, 1, 0, 0);
    }
    for c in load_merged_casts(db, &rows)? {
        let Some(time) = c.time else { continue };
        if let Some(base) = period_base(time) {
            periods.insert(base);
        }
        if !in_period(time, period) || !side_ok(c.caster) || !side_ok(c.target) {
            continue;
        }
        if meta::support_kind(c.skill).is_none() && !meta::is_heal(c.skill) {
            continue;
        }
        add_support(&mut pair_map, c.actor(), c.target, c.skill, 0, 0, 1, 0);
    }
    for e in load_merged_effects(db, &rows, None)? {
        let Some(time) = e.time else { continue };
        if let Some(base) = period_base(time) {
            periods.insert(base);
        }
        if !in_period(time, period) || !side_ok(e.source) || !side_ok(e.target) {
            continue;
        }
        if meta::support_kind(e.skill).is_none() && !meta::is_heal(e.skill) {
            continue;
        }
        add_support(&mut pair_map, e.actor(), e.target, e.skill, 0, 0, 0, 1);
    }

    // Собираем пары и игроков из единой карты.
    let mut player_map: BTreeMap<u32, GvgHealPlayer> = BTreeMap::new();
    let mut player_skills: HashMap<u32, HashMap<u32, (u64, u64, u64, u64, HashSet<u32>)>> =
        HashMap::new();
    let mut player_targets: HashMap<u32, HashSet<u32>> = HashMap::new();
    let mut pairs: Vec<GvgHealPair> = Vec::new();
    for ((healer, target), agg) in pair_map {
        if agg.amount == 0 && agg.events == 0 && agg.casts == 0 && agg.effects == 0 {
            continue;
        }
        let (hn, hc, hg) = info(healer);
        let (tn, tc, tg) = info(target);
        let mut skill_list: Vec<GvgSupportSkill> = agg
            .skills
            .iter()
            .map(|(sid, (amount, events, casts, effects))| {
                let kind = meta::support_kind(*sid)
                    .or_else(|| meta::is_heal(*sid).then_some("лечение"))
                    .unwrap_or("поддержка")
                    .to_string();
                GvgSupportSkill {
                    id: *sid,
                    name: skill_name(*sid),
                    kind,
                    amount: *amount,
                    events: *events,
                    casts: *casts,
                    effects: *effects,
                    targets: 1,
                }
            })
            .collect();
        skill_list.sort_by(|a, b| {
            b.amount
                .cmp(&a.amount)
                .then_with(|| (b.casts + b.effects).cmp(&(a.casts + a.effects)))
                .then_with(|| a.name.cmp(&b.name))
        });
        let heal_pair = skill_list.iter().any(|s| s.kind == "лечение");
        out.total_heal = out.total_heal.saturating_add(if heal_pair { agg.amount } else { 0 });
        out.total_events = out.total_events.saturating_add(agg.events);
        out.total_casts = out.total_casts.saturating_add(agg.casts);
        out.total_effects = out.total_effects.saturating_add(agg.effects);
        let he = player_map.entry(healer).or_insert_with(|| GvgHealPlayer {
            id: healer,
            nick: if hn.is_empty() { format!("id {healer}") } else { hn.clone() },
            class: hc.clone(),
            guild: hg.clone(),
            ..Default::default()
        });
        he.heal_out = he.heal_out.saturating_add(if heal_pair { agg.amount } else { 0 });
        he.heal_events_out = he.heal_events_out.saturating_add(agg.events);
        he.casts_out = he.casts_out.saturating_add(agg.casts);
        he.effects_out = he.effects_out.saturating_add(agg.effects);
        for s in &skill_list {
            match s.kind.as_str() {
                "очищение" => he.cleanse = he.cleanse.saturating_add(s.casts + s.effects),
                "рассеивание" => he.dispel = he.dispel.saturating_add(s.casts + s.effects),
                "спасение" => he.save = he.save.saturating_add(s.casts + s.effects),
                "контроль" => he.control = he.control.saturating_add(s.casts + s.effects),
                _ => {}
            }
        }
        let te = player_map.entry(target).or_insert_with(|| GvgHealPlayer {
            id: target,
            nick: if tn.is_empty() { format!("id {target}") } else { tn.clone() },
            class: tc.clone(),
            guild: tg.clone(),
            ..Default::default()
        });
        if heal_pair {
            te.heal_in = te.heal_in.saturating_add(agg.amount);
            te.heal_events_in = te.heal_events_in.saturating_add(agg.events);
        }
        player_targets.entry(healer).or_default().insert(target);
        let pm = player_skills.entry(healer).or_default();
        for (sid, (amount, events, casts, effects)) in &agg.skills {
            let e = pm.entry(*sid).or_insert((0, 0, 0, 0, HashSet::new()));
            e.0 = e.0.saturating_add(*amount);
            e.1 = e.1.saturating_add(*events);
            e.2 = e.2.saturating_add(*casts);
            e.3 = e.3.saturating_add(*effects);
            e.4.insert(target);
        }
        pairs.push(GvgHealPair {
            healer,
            healer_nick: hn,
            healer_class: hc,
            healer_guild: hg,
            target,
            target_nick: tn,
            target_class: tc,
            target_guild: tg,
            amount: if heal_pair { agg.amount } else { 0 },
            events: agg.events,
            casts: agg.casts,
            effects: agg.effects,
            skills: skill_list,
        });
    }
    pairs.sort_by(|a, b| {
        b.amount
            .cmp(&a.amount)
            .then_with(|| (b.casts + b.effects).cmp(&(a.casts + a.effects)))
            .then_with(|| a.healer_nick.cmp(&b.healer_nick))
            .then_with(|| a.target_nick.cmp(&b.target_nick))
    });
    for (id, p) in &mut player_map {
        if let Some(sm) = player_skills.remove(id) {
            let mut list: Vec<GvgSupportSkill> = sm
                .into_iter()
                .map(|(sid, (amount, events, casts, effects, tg))| {
                    let kind = meta::support_kind(sid)
                        .or_else(|| meta::is_heal(sid).then_some("лечение"))
                        .unwrap_or("поддержка")
                        .to_string();
                    GvgSupportSkill {
                        id: sid,
                        name: skill_name(sid),
                        kind,
                        amount,
                        events,
                        casts,
                        effects,
                        targets: tg.len() as u32,
                    }
                })
                .collect();
            list.sort_by(|a, b| {
                b.amount
                    .cmp(&a.amount)
                    .then_with(|| (b.casts + b.effects).cmp(&(a.casts + a.effects)))
                    .then_with(|| a.name.cmp(&b.name))
            });
            p.skills = list;
        }
        p.targets = player_targets.get(id).map(|x| x.len() as u32).unwrap_or(0);
    }
    let mut players: Vec<GvgHealPlayer> = player_map
        .into_values()
        .filter(|p| p.heal_out > 0 || p.heal_in > 0 || p.casts_out > 0 || p.effects_out > 0)
        .collect();
    players.sort_by(|a, b| {
        b.heal_out
            .cmp(&a.heal_out)
            .then_with(|| (b.casts_out + b.effects_out).cmp(&(a.casts_out + a.effects_out)))
            .then_with(|| b.heal_in.cmp(&a.heal_in))
            .then_with(|| a.nick.cmp(&b.nick))
    });
    out.players = players;
    out.pairs = pairs;
    out.periods = periods.into_iter().map(|h| format!("{h:02}:00")).collect();
    Ok(out)
}

fn hms(sec: i64) -> String {
    format!(
        "{:02}:{:02}:{:02}",
        sec / 3600,
        (sec % 3600) / 60,
        sec % 60
    )
}

fn fmt_secs(sec: f64) -> String {
    let s = sec.max(0.0).round() as i64;
    format!("{}:{:02}", s / 60, s % 60)
}

/// Выгрузить разбор фокуса: время, игроки, навыки и сводку в Markdown.
#[allow(dead_code)]
pub fn export_focus(
    db: &Db,
    session_path: &str,
    id: u32,
    period: &str,
    out_dir: &Path,
) -> Result<Vec<PathBuf>, String> {
    export_focus_many(db, &[session_path.to_string()], id, period, out_dir)
}

/// Выгрузить разбор фокуса по одной или нескольким записям.
pub fn export_focus_many(
    db: &Db,
    sessions: &[String],
    id: u32,
    period: &str,
    out_dir: &Path,
) -> Result<Vec<PathBuf>, String> {
    let f = focus_many(db, sessions, id, period)?;
    if f.id == 0 {
        return Err("сначала выберите персонажа".into());
    }
    std::fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;
    let name = if f.nick.is_empty() {
        format!("#{}", f.id)
    } else {
        f.nick.clone()
    };
    let head = |h: &[&str]| h.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let mut files = Vec::new();

    let p = out_dir.join("урон_по_времени.csv");
    let rows = f
        .timeline
        .iter()
        .map(|x| {
            vec![
                hms(x.t),
                x.t.to_string(),
                num(x.incoming),
                num(x.outgoing),
                (x.incoming as i64 - x.outgoing as i64).to_string(),
            ]
        })
        .collect::<Vec<_>>();
    crate::write_csv(&p, &head(&["время", "секунды", "били его", "бил он", "разница"]), &rows)?;
    files.push(p);

    let mut merged: BTreeMap<u32, (String, String, String, u64, u64, f64)> = BTreeMap::new();
    for x in &f.outgoing {
        let e = merged
            .entry(x.id)
            .or_insert_with(|| (x.nick.clone(), x.class.clone(), x.guild.clone(), 0, 0, 0.0));
        e.3 += x.damage;
        e.5 = e.5.max(x.machine_seconds);
    }
    for x in &f.incoming {
        let e = merged
            .entry(x.id)
            .or_insert_with(|| (x.nick.clone(), x.class.clone(), x.guild.clone(), 0, 0, 0.0));
        e.4 += x.damage;
        e.5 = e.5.max(x.machine_seconds);
    }
    let mut rows = merged
        .into_iter()
        .map(|(pid, (nick, class, guild, out, inc, machine))| {
            vec![
                nick,
                class,
                guild,
                pid.to_string(),
                num(out),
                num(inc),
                (out as i64 - inc as i64).to_string(),
                fmt_secs(machine),
            ]
        })
        .collect::<Vec<_>>();
    rows.sort_by_key(|r| {
        std::cmp::Reverse(r[4].replace(' ', "").parse::<i64>().unwrap_or(0) + r[5].replace(' ', "").parse::<i64>().unwrap_or(0))
    });
    let p = out_dir.join("игроки.csv");
    crate::write_csv(
        &p,
        &head(&["Персонаж", "Класс", "Гильдия", "ID", "Мой урон", "Его урон", "Разница", "В машине"]),
        &rows,
    )?;
    files.push(p);

    let mut rows = Vec::new();
    for (dir, list) in [("я бил", &f.outgoing_skills), ("меня били", &f.incoming_skills)] {
        for k in list {
            rows.push(vec![
                dir.to_string(),
                k.name.clone(),
                k.id.to_string(),
                k.hits.to_string(),
                num(k.damage),
            ]);
        }
    }
    let p = out_dir.join("навыки.csv");
    crate::write_csv(&p, &head(&["Направление", "Навык", "ID", "Ударов", "Урон"]), &rows)?;
    files.push(p);

    let rows = f
        .support_skills
        .iter()
        .map(|s| {
            vec![
                if s.outgoing { "применил" } else { "получил" }.to_string(),
                s.name.clone(),
                s.id.to_string(),
                s.kind.clone(),
                s.hits.to_string(),
                if s.amount > 0 { num(s.amount) } else { String::new() },
                s.targets.to_string(),
            ]
        })
        .collect::<Vec<_>>();
    let p = out_dir.join("поддержка.csv");
    crate::write_csv(
        &p,
        &head(&[
            "Направление",
            "Навык",
            "ID",
            "Тип",
            "Срабатываний",
            "Сумма лечения",
            "Целей",
        ]),
        &rows,
    )?;
    files.push(p);

    let mut md = format!(
        "# ГВГ · фокус: {}\n\nПериод: {}\n\nЗапись: `{}`\n\n",
        name,
        if period.trim().is_empty() { "всё ГВГ" } else { period },
        sessions.join("`, `")
    );
    let _ = writeln!(
        md,
        "| Урон по нему | Урон от него | Удары по нему | Удары от него | Вылечил | Получено лечения | В машине |\n|---:|---:|---:|---:|---:|---:|---:|\n| {} | {} | {} | {} | {} | {} | {} |\n",
        num(f.total_in),
        num(f.total_out),
        f.hits_in,
        f.hits_out,
        num(f.heal_out),
        num(f.heal_in),
        fmt_secs(f.machine_seconds)
    );
    let _ = writeln!(md, "## Игроки\n");
    let head_ref = ["Персонаж", "Класс", "Гильдия", "ID", "Мой урон", "Его урон", "Разница", "В машине"];
    let mut top = merged_rows_for_md(&f);
    top.truncate(20);
    md.push_str(&md_table(&head_ref, &top));
    let _ = writeln!(md, "\n## Навыки\n");
    let _ = writeln!(md, "### Чем бил он\n");
    let head_ref = ["Навык", "Ударов", "Урон"];
    let rows = f
        .outgoing_skills
        .iter()
        .map(|k| vec![k.name.clone(), k.hits.to_string(), num(k.damage)])
        .collect::<Vec<_>>();
    md.push_str(&md_table(&head_ref, &rows));
    let _ = writeln!(md, "\n### Чем били его\n");
    let rows = f
        .incoming_skills
        .iter()
        .map(|k| vec![k.name.clone(), k.hits.to_string(), num(k.damage)])
        .collect::<Vec<_>>();
    md.push_str(&md_table(&head_ref, &rows));
    let _ = writeln!(md, "\n## Лечение и поддержка\n");
    let head_ref = ["Направление", "Навык", "Тип", "Срабатываний", "Сумма лечения", "Целей"];
    let rows = f
        .support_skills
        .iter()
        .map(|s| {
            vec![
                if s.outgoing { "применил" } else { "получил" }.to_string(),
                s.name.clone(),
                s.kind.clone(),
                s.hits.to_string(),
                if s.amount > 0 { num(s.amount) } else { "—".to_string() },
                s.targets.to_string(),
            ]
        })
        .collect::<Vec<_>>();
    md.push_str(&md_table(&head_ref, &rows));
    let p = out_dir.join("ГВГ_фокус.md");
    std::fs::write(&p, md).map_err(|e| e.to_string())?;
    files.push(p);
    Ok(files)
}

fn merged_rows_for_md(f: &GvgFocus) -> Vec<Vec<String>> {
    let mut merged: BTreeMap<u32, (String, String, String, u64, u64, f64)> = BTreeMap::new();
    for x in &f.outgoing {
        let e = merged
            .entry(x.id)
            .or_insert_with(|| (x.nick.clone(), x.class.clone(), x.guild.clone(), 0, 0, 0.0));
        e.3 += x.damage;
        e.5 = e.5.max(x.machine_seconds);
    }
    for x in &f.incoming {
        let e = merged
            .entry(x.id)
            .or_insert_with(|| (x.nick.clone(), x.class.clone(), x.guild.clone(), 0, 0, 0.0));
        e.4 += x.damage;
        e.5 = e.5.max(x.machine_seconds);
    }
    let mut rows = merged
        .into_iter()
        .map(|(pid, (nick, class, guild, out, inc, machine))| {
            vec![
                nick,
                class,
                guild,
                pid.to_string(),
                num(out),
                num(inc),
                (out as i64 - inc as i64).to_string(),
                fmt_secs(machine),
            ]
        })
        .collect::<Vec<_>>();
    rows.sort_by_key(|r| std::cmp::Reverse(r[4].replace(' ', "").parse::<i64>().unwrap_or(0) + r[5].replace(' ', "").parse::<i64>().unwrap_or(0)));
    rows
}

// ─────────────────────────── единый журнал ───────────────────────────

/// 30-секундная корзина журнала: время от начала записи, удары и сумма.
#[derive(Clone, Debug, Default, Serialize)]
pub struct GvgJournalBucket {
    pub t: f64,
    pub hits: u64,
    pub amount: u64,
}

/// Строка журнала: тип события и навык.
#[derive(Clone, Debug, Default, Serialize)]
pub struct GvgJournalRow {
    /// урон / лечение / очищение / рассеивание / контроль / бафф / самоэффект / смерть.
    pub kind: String,
    pub skill: u32,
    pub skill_name: String,
    /// Сколько разных игроков применили и сколько целей затронуто.
    pub actors: u64,
    pub targets: u64,
    pub hits: u64,
    pub amount: u64,
    /// Секунды от начала записи.
    pub first: f64,
    pub last: f64,
    /// Смещение пакета первого/последнего события и поток первого.
    pub first_offset: i64,
    pub last_offset: i64,
    pub stream: i64,
    pub buckets: Vec<GvgJournalBucket>,
}

/// Пара «кто → кого» в подробностях одного навыка.
#[derive(Clone, Debug, Default, Serialize)]
pub struct GvgJournalPair {
    pub actor: u32,
    pub actor_name: String,
    pub target: u32,
    pub target_name: String,
    pub hits: u64,
    pub amount: u64,
    pub first: f64,
    pub last: f64,
}

/// Подробности одного навыка журнала.
#[derive(Clone, Debug, Default, Serialize)]
pub struct GvgJournalPairs {
    pub kind: String,
    pub skill: u32,
    pub skill_name: String,
    pub pairs: Vec<GvgJournalPair>,
    pub note: String,
}

/// Ответ вкладки «Журнал ГВГ»: все события одной таблицей.
#[derive(Clone, Debug, Default, Serialize)]
pub struct GvgJournal {
    pub rows: Vec<GvgJournalRow>,
    pub kinds: Vec<String>,
    pub periods: Vec<String>,
    pub note: String,
    /// Начало записи (Unix), от которого считаны `first`/`last`/`buckets`.
    pub started_at: f64,
}

#[derive(Clone, Copy, Debug)]
struct JournalEvent {
    kind: &'static str,
    skill: u32,
    actor: u32,
    target: u32,
    /// Секунды от начала записи.
    t: f64,
    amount: u64,
    /// Смещение пакета в потоке и номер соединения (вкладка «Источник»).
    offset: i64,
    stream: i64,
}

struct JournalData {
    events: Vec<JournalEvent>,
    periods: BTreeSet<u32>,
    chars: HashMap<u32, (String, String, u32)>,
    /// Начало записи (Unix): к нему привязаны относительные времена событий.
    started: f64,
}

impl JournalData {
    fn nick(&self, id: u32) -> String {
        self.chars.get(&id).map(|x| x.0.clone()).unwrap_or_default()
    }
}

fn load_merged_deaths(db: &Db, rows: &[GvgSessionRow]) -> Result<Vec<(u32, u32, f64, i64, i64)>, String> {
    let conn = db.connection();
    let mut seen: HashMap<(u32, u32), Vec<f64>> = HashMap::new();
    let mut out = Vec::new();
    for row in rows {
        let mut stmt = conn
            .prepare("SELECT killer,victim,time,\"offset\",stream FROM deaths WHERE session_id=?1 AND time IS NOT NULL ORDER BY time")
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![row.sid], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    r.get::<_, i64>(1)? as u32,
                    r.get::<_, f64>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, i64>(4).unwrap_or(0),
                ))
            })
            .map_err(|e| e.to_string())?;
        for (killer, victim, t, offset, stream) in it.flatten() {
            // BE_KILLED пишется без ID жертвы: в журнал без записей не идёт.
            if killer == 0 || victim == 0 {
                continue;
            }
            let key = (killer, victim);
            let times = seen.entry(key).or_default();
            if times.iter().any(|et| (et - t).abs() <= 2.5) {
                continue;
            }
            times.push(t);
            out.push((killer, victim, t, offset, stream));
        }
    }
    Ok(out)
}

fn collect_journal(db: &Db, sessions: &[String], period: &str) -> Result<JournalData, String> {
    let rows_src = resolve_gvg_sessions(db, sessions)?;
    let (mut chars, guilds) = load_chars_guilds(db)?;
    if !rows_src.is_empty() {
        let conn = db.connection();
        add_pets_for_rows(&conn, &rows_src, &mut chars);
    }
    if rows_src.is_empty() {
        return Ok(JournalData {
            events: Vec::new(),
            periods: BTreeSet::new(),
            chars,
            started: 0.0,
        });
    }
    let (session_maps, clan_map) = merged_clan_maps(db, &rows_src, &chars, &guilds);
    let merged_hits = load_merged_hits(db, &rows_src, &session_maps, None)?;
    let merged_heals = load_merged_heals(db, &rows_src, None)?;
    let merged_effects = load_merged_effects(db, &rows_src, None)?;
    let merged_deaths = load_merged_deaths(db, &rows_src)?;
    let started = gvg_base_time(&rows_src, &merged_hits);
    let in_sides = |id: u32| {
        matches!(
            clan_map.get(&id).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        )
    };
    let mut events = Vec::new();
    let mut periods = BTreeSet::new();
    for h in merged_hits {
        let Some(time) = h.time else { continue };
        if let Some(base) = period_base(time) {
            periods.insert(base);
        }
        if !in_period(time, period)
            || !in_sides(h.attacker)
            || !in_sides(h.target)
            || is_nonplayer(h.attacker)
            || is_nonplayer(h.target)
        {
            continue;
        }
        events.push(JournalEvent {
            kind: "урон",
            skill: h.skill,
            actor: hit_actor(&h),
            target: h.target,
            t: time - started,
            amount: h.damage,
            offset: h.offset,
            stream: h.stream,
        });
    }
    for h in merged_heals {
        let Some(time) = h.time else { continue };
        if !in_period(time, period) || !in_sides(h.healer) || !in_sides(h.target) {
            continue;
        }
        events.push(JournalEvent {
            kind: "лечение",
            skill: h.skill,
            actor: h.actor(),
            target: h.target,
            t: time - started,
            amount: h.amount,
            offset: h.offset,
            stream: h.stream,
        });
    }
    for e in merged_effects {
        if crate::parse::effects::is_noise(e.skill) {
            continue;
        }
        let Some(time) = e.time else { continue };
        if !in_period(time, period) || !in_sides(e.source) || !in_sides(e.target) {
            continue;
        }
        let same_side = clan_map.get(&e.source) == clan_map.get(&e.target);
        let kind = support_kind(e.skill).or_else(|| {
            if same_side {
                Some(if e.source == e.target { "самоэффект" } else { "бафф" })
            } else {
                None
            }
        });
        let Some(kind) = kind else { continue };
        // Лечение уже суммировано из команды 602.
        if kind == "лечение" {
            continue;
        }
        events.push(JournalEvent {
            kind,
            skill: e.skill,
            actor: e.actor(),
            target: e.target,
            t: time - started,
            amount: 0,
            offset: e.offset,
            stream: e.stream,
        });
    }
    for (killer, victim, time, offset, stream) in merged_deaths {
        if !in_period(time, period)
            || !in_sides(killer)
            || !in_sides(victim)
            || is_nonplayer(killer)
            || is_nonplayer(victim)
        {
            continue;
        }
        events.push(JournalEvent {
            kind: "смерть",
            skill: 0,
            actor: killer,
            target: victim,
            t: time - started,
            amount: 0,
            offset,
            stream,
        });
    }
    Ok(JournalData {
        events,
        periods,
        chars,
        started,
    })
}

#[derive(Default)]
struct JournalAgg {
    hits: u64,
    amount: u64,
    first: f64,
    last: f64,
    /// Смещение пакета первого/последнего события и поток первого.
    first_offset: i64,
    last_offset: i64,
    stream: i64,
    actors: HashSet<u32>,
    targets: HashSet<u32>,
    buckets: BTreeMap<i64, (u64, u64)>,
}

fn journal_add(agg: &mut HashMap<(u32, &'static str), JournalAgg>, e: &JournalEvent) {
    let x = agg.entry((e.skill, e.kind)).or_insert_with(|| JournalAgg {
        first: e.t,
        last: e.t,
        first_offset: e.offset,
        last_offset: e.offset,
        stream: e.stream,
        ..Default::default()
    });
    x.hits += 1;
    x.amount += e.amount;
    if e.t < x.first {
        x.first = e.t;
        x.first_offset = e.offset;
        x.stream = e.stream;
    }
    if e.t > x.last {
        x.last = e.t;
        x.last_offset = e.offset;
    }
    x.actors.insert(e.actor);
    x.targets.insert(e.target);
    let b = (e.t / 30.0).floor() as i64;
    let z = x.buckets.entry(b).or_default();
    z.0 += 1;
    z.1 += e.amount;
}

fn kind_rank(kind: &str) -> u8 {
    match kind {
        "урон" => 0,
        "лечение" => 1,
        "очищение" => 2,
        "рассеивание" => 3,
        "контроль" => 4,
        "бафф" => 5,
        "самоэффект" => 6,
        "смерть" => 7,
        _ => 8,
    }
}

/// Единый журнал ГВГ: урон, лечение, эффекты и смерти в одной таблице.
pub fn journal_many(db: &Db, sessions: &[String], period: &str) -> Result<GvgJournal, String> {
    let data = collect_journal(db, sessions, period)?;
    let skill_names = load_skill_names(db);
    let mut agg: HashMap<(u32, &'static str), JournalAgg> = HashMap::new();
    for e in &data.events {
        journal_add(&mut agg, e);
    }
    let mut rows: Vec<GvgJournalRow> = agg
        .into_iter()
        .map(|((skill, kind), a)| GvgJournalRow {
            kind: kind.to_string(),
            skill,
            skill_name: if skill == 0 {
                "авто".to_string()
            } else {
                skill_names
                    .get(&skill)
                    .cloned()
                    .unwrap_or_else(|| format!("навык {skill}"))
            },
            actors: a.actors.len() as u64,
            targets: a.targets.len() as u64,
            hits: a.hits,
            amount: a.amount,
            first: a.first,
            last: a.last,
            first_offset: a.first_offset,
            last_offset: a.last_offset,
            stream: a.stream,
            buckets: a
                .buckets
                .into_iter()
                .map(|(b, (hits, amount))| GvgJournalBucket {
                    t: b as f64 * 30.0,
                    hits,
                    amount,
                })
                .collect(),
        })
        .collect();
    rows.sort_by(|a, b| {
        kind_rank(&a.kind)
            .cmp(&kind_rank(&b.kind))
            .then_with(|| b.hits.cmp(&a.hits))
            .then_with(|| b.amount.cmp(&a.amount))
            .then_with(|| a.skill_name.cmp(&b.skill_name))
    });
    let mut kinds: Vec<String> = rows.iter().map(|r| r.kind.clone()).collect();
    kinds.sort_by_key(|k| kind_rank(k));
    kinds.dedup();
    Ok(GvgJournal {
        rows,
        kinds,
        periods: data.periods.into_iter().map(|h| format!("{h:02}:00")).collect(),
        started_at: data.started,
        note: "Урон, лечение и эффекты сведены по одной таблице: тип, навык, число игроков/целей, срабатывания, сумма и первое/последнее время. Учитываются только Eternals/Aura; питомцы и призывы с известным владельцем показаны отдельными строками «Вид (владелец)» и наследуют сторону владельца. Тип эффекта известен для очищения/рассеивания/контроля, остальные союзные эффекты помечены «бафф»/«самоэффект»: точный статус в трафике не расшифрован. Смерти — из PLAYER_DEAD. Клик по строке открывает пары «кто → кого».".to_string(),
    })
}

/// Пары «кто → кого» для одного навыка журнала.
pub fn journal_pairs(
    db: &Db,
    sessions: &[String],
    period: &str,
    kind: &str,
    skill: u32,
) -> Result<GvgJournalPairs, String> {
    let data = collect_journal(db, sessions, period)?;
    let skill_names = load_skill_names(db);
    let mut agg: HashMap<(u32, u32), (u64, u64, f64, f64)> = HashMap::new();
    for e in &data.events {
        if e.kind != kind || e.skill != skill {
            continue;
        }
        let x = agg.entry((e.actor, e.target)).or_insert((0, 0, e.t, e.t));
        x.0 += 1;
        x.1 += e.amount;
        x.2 = x.2.min(e.t);
        x.3 = x.3.max(e.t);
    }
    let total = agg.len();
    let mut pairs: Vec<GvgJournalPair> = agg
        .into_iter()
        .map(|((actor, target), (hits, amount, first, last))| GvgJournalPair {
            actor,
            actor_name: data.nick(actor),
            target,
            target_name: data.nick(target),
            hits,
            amount,
            first,
            last,
        })
        .collect();
    pairs.sort_by(|a, b| {
        b.hits
            .cmp(&a.hits)
            .then_with(|| b.amount.cmp(&a.amount))
            .then_with(|| a.actor_name.cmp(&b.actor_name))
    });
    pairs.truncate(1000);
    Ok(GvgJournalPairs {
        kind: kind.to_string(),
        skill,
        skill_name: if skill == 0 {
            "авто".to_string()
        } else {
            skill_names
                .get(&skill)
                .cloned()
                .unwrap_or_else(|| format!("навык {skill}"))
        },
        pairs,
        note: if total > 1000 {
            format!("Показаны первые 1000 из {total} пар: сузьте период.")
        } else {
            String::new()
        },
    })
}

/// Один удар между двумя игроками.
#[derive(Clone, Debug, Default, Serialize)]
pub struct FocusHit {
    /// Секунды от начала записи.
    pub t: i64,
    /// Время по Москве `ЧЧ:ММ:СС`.
    pub time: String,
    /// Сетевой ID навыка (0 — автоатака).
    pub skill_id: u32,
    pub skill: String,
    pub damage: u64,
    /// true — бил выбранный игрок A, false — B бил A.
    pub outgoing: bool,
}

/// Обмен ударами между двумя персонажами.
#[derive(Clone, Debug, Default, Serialize)]
pub struct FocusDuel {
    pub a: u32,
    pub b: u32,
    pub a_nick: String,
    pub b_nick: String,
    pub a_damage: u64,
    pub b_damage: u64,
    pub a_hits: u64,
    pub b_hits: u64,
    pub hits: Vec<FocusHit>,
    pub note: String,
}

/// Удары между A и B: A по B и B по A, по порядку.
#[allow(dead_code)]
pub fn duel(db: &Db, session_path: &str, a: u32, b: u32, period: &str) -> Result<FocusDuel, String> {
    duel_many(db, &[session_path.to_string()], a, b, period)
}

/// Обмен ударами между двумя персонажами по одной или нескольким записям.
pub fn duel_many(
    db: &Db,
    sessions: &[String],
    a: u32,
    b: u32,
    period: &str,
) -> Result<FocusDuel, String> {
    let mut out = FocusDuel {
        a,
        b,
        ..Default::default()
    };
    let rows = resolve_gvg_sessions(db, sessions)?;
    if rows.is_empty() {
        return Ok(out);
    }
    let (mut chars, guilds) = load_chars_guilds(db)?;
    {
        let conn = db.connection();
        add_pets_for_rows(&conn, &rows, &mut chars);
    }
    let skills = load_skill_names(db);
    let (aliases, _, _) = load_identity_fallbacks(db);
    let nick = |cid: u32| -> String {
        let (nick, _, _) = chars.get(&cid).cloned().unwrap_or_default();
        if nick.is_empty() {
            aliases.get(&cid).cloned().unwrap_or_default()
        } else {
            nick
        }
    };
    out.a_nick = nick(a);
    out.b_nick = nick(b);
    let (session_maps, _) = merged_clan_maps(db, &rows, &chars, &guilds);
    let merged_hits = load_merged_hits(db, &rows, &session_maps, Some(a))?;
    let started = gvg_base_time(&rows, &merged_hits);
    for h in merged_hits {
        let Some(time) = h.time else { continue };
        if !in_period(time, period) {
            continue;
        }
        let att = hit_actor(&h);
        if !((att == a && h.target == b) || (att == b && h.target == a)) {
            continue;
        }
        let outgoing = att == a;
        let damage = h.damage;
        if outgoing {
            out.a_hits += 1;
            out.a_damage += damage;
        } else {
            out.b_hits += 1;
            out.b_damage += damage;
        }
        out.hits.push(FocusHit {
            t: (time - started) as i64,
            time: msk_time(time),
            skill_id: h.skill,
            skill: if h.skill == 0 {
                "авто".into()
            } else {
                skills
                    .get(&h.skill)
                    .cloned()
                    .unwrap_or_else(|| format!("навык {}", h.skill))
            },
            damage,
            outgoing,
        });
    }
    if out.hits.len() > 5000 {
        out.hits.truncate(5000);
        out.note = "Показаны первые 5000 ударов: сузьте период.".into();
    }
    Ok(out)
}

/// Кандидат при поиске персонажа для страницы ассиста.
#[derive(Clone, Debug, Serialize)]
pub struct GvgAssistCandidate {
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub clan: String,
    pub records: usize,
}

/// Кто держал выбранного персонажа в ассисте (выделял его целью).
#[derive(Clone, Debug, Serialize)]
pub struct GvgAssistEntry {
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub clan: String,
    pub records: usize,
    pub first: Option<f64>,
    pub last: Option<f64>,
    pub first_time: String,
    pub last_time: String,
    pub share: f64,
}

/// Ответ страницы «ГВГ · ассист».
#[derive(Clone, Debug, Default, Serialize)]
pub struct GvgAssist {
    pub session: String,
    pub query: String,
    pub note: String,
    /// Все участники ГВГ этой записи (Eternals/Aura) для выбора.
    pub players: Vec<GvgAssistCandidate>,
    pub candidates: Vec<GvgAssistCandidate>,
    pub id: u32,
    pub nick: String,
    pub class: String,
    pub clan: String,
    pub records: usize,
    pub first_time: String,
    pub last_time: String,
    pub entries: Vec<GvgAssistEntry>,
    pub classes: Vec<String>,
    pub clans: Vec<String>,
}

/// Кого игроки выделяли целью в этой записи.
///
/// Отдельного пакета «ассист» в клиенте нет. Ближайшее свидетельство —
/// `structure_targets.csv`: маркер `22 12 11 55 00` даёт пару «игрок → цель».
/// Поэтому здесь показаны все, кто держал выбранного персонажа в цели.
#[allow(dead_code)]
pub fn assist(db: &Db, session_path: &str, query: &str) -> Result<GvgAssist, String> {
    assist_many(db, &[session_path.to_string()], "", query)
}

/// Ассист по одной или нескольким записям с общим списком участников.
pub fn assist_many(
    db: &Db,
    sessions: &[String],
    period: &str,
    query: &str,
) -> Result<GvgAssist, String> {
    let conn = db.connection();
    let mut out = GvgAssist {
        session: sessions.join(" | "),
        query: query.to_string(),
        note: "Отдельного пакета ассиста нет: показаны игроки, которые выделяли этого персонажа целью \
               (structure_targets, маркер 22 12 11 55 00). Клан — по свидетельствам записей."
            .to_string(),
        ..Default::default()
    };
    let rows = resolve_gvg_sessions(db, sessions)?;
    if rows.is_empty() {
        return Ok(out);
    }
    let sids: Vec<i64> = rows.iter().map(|r| r.sid).collect();
    let (chars_full, guilds) = load_chars_guilds(db)?;
    let chars: HashMap<u32, (String, String, u32)> = chars_full.clone();
    let (_, clan_map) = merged_clan_maps(db, &rows, &chars_full, &guilds);

    // События «игрок → цель» из всех записей без задвоений по времени.
    struct TargetRec {
        player: u32,
        target: u32,
        time: Option<f64>,
    }
    let mut recs: Vec<TargetRec> = Vec::new();
    let mut seen_rec: HashSet<(u32, u32, i64)> = HashSet::new();
    for sid in &sids {
        let mut stmt = conn
            .prepare(
                "SELECT player,target,time FROM structure_targets
                 WHERE session_id=?1 ORDER BY packet_offset",
            )
            .map_err(|e| e.to_string())?;
        let it = stmt
            .query_map(params![*sid], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u32,
                    r.get::<_, i64>(1)? as u32,
                    r.get::<_, Option<f64>>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for (player, target, time) in it.flatten() {
            if player == 0 || target == 0 {
                continue;
            }
            if let Some(t) = time {
                if !in_period(t, period) {
                    continue;
                }
                let key = (player, target, (t * 10.0).round() as i64);
                if !seen_rec.insert(key) {
                    continue;
                }
            } else if !period.trim().is_empty() {
                continue;
            }
            recs.push(TargetRec {
                player,
                target,
                time,
            });
        }
    }

    let q = query.trim();
    let records_for = |target: u32| -> usize {
        recs.iter()
            .filter(|r| r.target == target && r.player != target)
            .count()
    };

    // Участники ГВГ: те, кто бил или был целью удара, а также
    // светился в целях/ассисте. Только две стороны ГВГ.
    let mut present: BTreeSet<u32> = BTreeSet::new();
    for sid in &sids {
        let queries = [
            "SELECT DISTINCT COALESCE(NULLIF(owner,0), attacker) FROM damage_hits WHERE session_id=?1 AND attacker IS NOT NULL",
            "SELECT DISTINCT target FROM damage_hits WHERE session_id=?1 AND target IS NOT NULL",
        ];
        for sql in queries {
            if let Ok(mut stmt) = conn.prepare(sql) {
                if let Ok(rows) = stmt.query_map(params![*sid], |r| Ok(r.get::<_, i64>(0)? as u32)) {
                    for id in rows.flatten() {
                        if id != 0 && !is_nonplayer(id) {
                            present.insert(id);
                        }
                    }
                }
            }
        }
    }
    for r in &recs {
        if r.player != 0 && !is_nonplayer(r.player) {
            present.insert(r.player);
        }
        if r.target != 0 && !is_nonplayer(r.target) {
            present.insert(r.target);
        }
    }
    for id in present {
        if !matches!(
            clan_map.get(&id).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        ) {
            continue;
        }
        let (nick, class, _) = chars.get(&id).cloned().unwrap_or_default();
        out.players.push(GvgAssistCandidate {
            id,
            nick,
            class,
            clan: clan_map.get(&id).cloned().unwrap_or_default(),
            records: records_for(id),
        });
    }
    out.players.sort_by(|a, b| {
        a.nick
            .to_lowercase()
            .cmp(&b.nick.to_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });

    if q.is_empty() {
        out.note = "Выберите персонажа из списка участников ГВГ.".to_string();
        return Ok(out);
    }

    // Кандидаты: точное совпадение, затем подстрока. Если запрос — число,
    // сначала пробуем ID персонажа.
    let mut candidate_ids: Vec<u32> = Vec::new();
    if let Ok(id) = q.parse::<u32>() {
        if chars.contains_key(&id) {
            candidate_ids.push(id);
        }
    }
    if candidate_ids.is_empty() {
        if let Ok(mut stmt) = conn
            .prepare("SELECT id FROM characters WHERE nickname=?1 COLLATE NOCASE LIMIT 8")
        {
            if let Ok(rows) = stmt.query_map(params![q], |r| Ok(r.get::<_, i64>(0)? as u32)) {
                candidate_ids.extend(rows.flatten());
            }
        }
    }
    if candidate_ids.is_empty() {
        if let Ok(mut stmt) =
            conn.prepare("SELECT id FROM characters WHERE nickname LIKE ?1 LIMIT 8")
        {
            if let Ok(rows) = stmt.query_map(params![format!("%{q}%")], |r| {
                Ok(r.get::<_, i64>(0)? as u32)
            }) {
                candidate_ids.extend(rows.flatten());
            }
        }
    }
    candidate_ids.sort_unstable();
    candidate_ids.dedup();

    for id in &candidate_ids {
        let (nick, class, _) = chars.get(id).cloned().unwrap_or_default();
        out.candidates.push(GvgAssistCandidate {
            id: *id,
            nick,
            class,
            clan: clan_map.get(id).cloned().unwrap_or_default(),
            records: records_for(*id),
        });
    }
    if out.candidates.len() != 1 {
        return Ok(out);
    }

    let target = out.candidates[0].id;
    out.id = target;
    out.nick = out.candidates[0].nick.clone();
    out.class = out.candidates[0].class.clone();
    out.clan = out.candidates[0].clan.clone();

    let mut agg: HashMap<u32, (usize, Option<f64>, Option<f64>)> = HashMap::new();
    for r in &recs {
        if r.target != target || r.player == target {
            continue;
        }
        let e = agg.entry(r.player).or_insert((0, None, None));
        e.0 += 1;
        if let Some(t) = r.time {
            e.1 = Some(e.1.map_or(t, |v: f64| v.min(t)));
            e.2 = Some(e.2.map_or(t, |v: f64| v.max(t)));
        }
    }
    let mut rows: Vec<(u32, usize, Option<f64>, Option<f64>)> = agg
        .into_iter()
        .map(|(id, (n, first, last))| (id, n, first, last))
        .collect();
    rows.sort_by_key(|(_, records, _, _)| std::cmp::Reverse(*records));
    // Ассист — часть ГВГ: оставляем только две стороны.
    rows.retain(|(id, _, _, _)| {
        matches!(
            clan_map.get(id).map(String::as_str),
            Some(OUR_CLAN) | Some(ENEMY_CLAN)
        )
    });
    out.records = rows.iter().map(|(_, n, _, _)| *n).sum();
    let first = rows.iter().filter_map(|(_, _, f, _)| *f).fold(f64::INFINITY, f64::min);
    if first.is_finite() {
        out.first_time = msk_time(first);
    }
    let last = rows
        .iter()
        .filter_map(|(_, _, _, l)| *l)
        .fold(f64::NEG_INFINITY, f64::max);
    if last.is_finite() {
        out.last_time = msk_time(last);
    }
    let total = out.records.max(1) as f64;
    let mut classes: BTreeSet<String> = BTreeSet::new();
    let mut clans: BTreeSet<String> = BTreeSet::new();
    for (id, records, first, last) in rows {
        let (nick, class) = chars
            .get(&id)
            .map(|(n, c, _)| (n.clone(), c.clone()))
            .unwrap_or_default();
        let clan = clan_map.get(&id).cloned().unwrap_or_default();
        if !class.trim().is_empty() {
            classes.insert(class.clone());
        }
        if !clan.trim().is_empty() {
            clans.insert(clan.clone());
        }
        out.entries.push(GvgAssistEntry {
            id,
            nick,
            class,
            clan,
            records,
            first,
            last,
            first_time: first.map(msk_time).unwrap_or_default(),
            last_time: last.map(msk_time).unwrap_or_default(),
            share: 100.0 * records as f64 / total,
        });
    }
    out.classes = classes.into_iter().collect();
    out.clans = clans.into_iter().collect();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nonplayer_ids_include_arena_summons() {
        assert!(is_nonplayer(0x27f0_6154));
        assert!(is_nonplayer(0x2000_00bb));
        assert!(is_nonplayer(0x2000_386f));
        assert!(!is_nonplayer(0x7b60_e130));
        assert!(!is_nonplayer(0x0000_1fe2));
    }

    #[test]
    fn stream_positions_from_csv_groups_by_stream_and_self_wid() {
        let dir = std::env::temp_dir().join(format!("pwwarden-stream-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let csv = "id;X;Y;Z;время;Время МСК;смещение;поток\n\
                   111;1;2;3;100;мск;1;3\n\
                   222;4;5;6;101;мск;2;3\n\
                   111;7;8;9;102;мск;3;9\n";
        let path = dir.join("positions.csv");
        std::fs::write(&path, csv).unwrap();
        let (first, pts, ids, _, recorders) =
            stream_positions_from_csv(dir.to_str().unwrap(), Some(111), &HashMap::new(), &HashMap::new());
        assert_eq!(first.get(&3), Some(&(100.0, 111)));
        assert_eq!(pts.get(&(3, 111)).map(Vec::len), Some(1));
        assert_eq!(ids.get(&3).map(|v| v.len()), Some(2));
        assert!(recorders.contains(&3));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn gvg_windows_are_sunday_and_thursday_only() {
        let at = |day: i64, h: u32, mi: u32| {
            (crate::days_from_civil(2026, 12, day as u32) * 86_400 + h as i64 * 3600 + mi as i64 * 60
                - 3 * 3600) as f64
        };
        // 13.12.2026 — воскресенье, 17.12.2026 — четверг, 14.12.2026 — понедельник.
        // В 18:00 ГВГ не бывает.
        assert_eq!(gvg_window(at(13, 18, 0)), None);
        assert_eq!(period_base(at(13, 18, 0)), None);
        assert_eq!(msk_event(at(13, 18, 0)), None);
        assert!(!in_period(at(13, 18, 0), "18:00"));
        // Воскресенье: два окна, до 20:00 ничего не считаем.
        assert_eq!(gvg_window(at(13, 19, 55)), None);
        assert_eq!(gvg_window(at(13, 20, 0)), Some(20));
        assert_eq!(gvg_window(at(13, 21, 59)), Some(20));
        assert_eq!(gvg_window(at(13, 22, 0)), Some(22));
        assert_eq!(gvg_window(at(13, 23, 59)), Some(22));
        assert_eq!(msk_event(at(13, 22, 15)).as_deref(), Some("22:00"));
        assert!(in_period(at(13, 22, 15), "22:00"));
        // Четверг: только 22:00, до 22:00 не считаем.
        assert_eq!(gvg_window(at(17, 20, 30)), None);
        assert_eq!(gvg_window(at(17, 21, 55)), None);
        assert_eq!(gvg_window(at(17, 22, 30)), Some(22));
        assert!(!in_period(at(17, 20, 30), "20:00"));
        // Другие дни недели не ГВГ.
        assert_eq!(gvg_window(at(14, 20, 30)), None);
        // Дата в периоде фильтрует конкретное событие.
        assert_eq!(split_period("13.12.2026 22:00"), (Some("13.12.2026"), "22:00"));
        assert!(in_period(at(13, 20, 30), "13.12.2026 20:00"));
        assert!(!in_period(at(13, 20, 30), "14.12.2026 20:00"));
        assert!(in_period(at(13, 20, 30), "13.12.2026"));
        assert!(in_period(at(13, 20, 30), ""));
        // До 20:00 и до 22:00 ничего не считаем.
        assert!(!in_period(at(13, 19, 56), "13.12.2026 20:00"));
        assert!(!in_period(at(13, 21, 55), "13.12.2026 22:00"));
        assert!(in_period(at(13, 21, 55), "13.12.2026 20:00"));
        assert!(in_period(at(13, 22, 0), "13.12.2026 22:00"));
        // Ночной бой 22:00 продолжается после полуночи и остаётся в дате старта.
        assert!(in_period(at(18, 0, 30), "17.12.2026 22:00"));
        assert!(!in_period(at(18, 0, 30), "18.12.2026 22:00"));
        assert_eq!(msk_event(at(18, 0, 30)).as_deref(), Some("22:00"));
        assert_eq!(event_window_at(at(18, 0, 30)).unwrap().0, "17.12.2026");
    }

    #[test]
    fn event_list_requires_dragon_window_and_keeps_real_events() {
        let db = crate::store::Db::open().unwrap();
        if db.connection().query_row("SELECT COUNT(*) FROM sessions", [], |r| r.get::<_, i64>(0)).unwrap() == 0 {
            return;
        }
        let events = event_list(&db).unwrap();
        for e in &events {
            assert!(!e.sessions.is_empty());
            assert!(!e.spans.is_empty(), "у события нет окон: {}", e.date);
            assert_eq!(e.sessions.len(), e.sessions_mine.len());
            assert!(e.event.is_empty(), "день должен быть без фильтра периода: {:?}", e.event);
            for sp in &e.spans {
                assert!(sp.end >= sp.start, "кривое окно {} {}: {}..{}", e.date, sp.window, sp.start, sp.end);
            }
            if e.sessions_mine.iter().any(|m| *m) {
                assert!(e.recorders.iter().any(|r| r == "моя"), "мои записи без пометки: {:?}", e.recorders);
            }
        }
        // Одна папка на день: у 13.12.2026 оба окна в одной записи списка.
        let days: Vec<&str> = events.iter().map(|e| e.date.as_str()).collect();
        let mut uniq = days.clone();
        uniq.sort();
        uniq.dedup();
        assert_eq!(days.len(), uniq.len(), "день встречается дважды: {:?}", days);
        if let Some(e13) = events.iter().find(|e| e.date == "13.12.2026") {
            assert!(e13.windows.iter().any(|w| w == "20:00"), "окна: {:?}", e13.windows);
            assert!(e13.windows.iter().any(|w| w == "22:00"), "окна: {:?}", e13.windows);
        }
        // 17.12.2026: драконов нет, но HP строений есть — это тоже ГВГ.
        assert!(events.iter().any(|e| e.date == "17.12.2026"), "нет события 17.12 по HP строений");
        // Ник вытаскивается из имени папки записи.
        assert_eq!(recorder_nicks("13-12-2026 20-45 мешок"), vec!["мешок"]);
        assert!(recorder_nicks("13.12 ГВГ объединенный").is_empty());
        assert_eq!(recorder_nicks("13-12-2026 21-56 Дреднайт"), vec!["Дреднайт"]);
        assert_eq!(
            recorder_nicks("13.12.2026 21_56 (13-12-2026 21-56 Дреднайт + 13-12-2026 21-52 мeшок + 13-12-2026 20-45 мeшок)"),
            vec!["Дреднайт", "мeшок"]
        );
    }

    #[test]
    fn chat_stamp_parses_to_epoch() {
        let t = parse_msk_stamp("13.12.2026 20:18:50").unwrap();
        assert_eq!(msk_time(t), "20:18:50");
        assert_eq!(msk_date(t), "13.12.2026");
        assert!(parse_msk_stamp("").is_none());
        assert!(parse_msk_stamp("не время").is_none());
    }

    #[test]
    fn dragon_spawn_win_are_sanity_checked() {
        assert_eq!(sane_spawn(Some(90.0), 100.0), Some(90.0));
        assert_eq!(sane_spawn(Some(1000.0), 100.0), None);
        assert_eq!(sane_win(Some(50.0), 100.0), None);
        assert_eq!(sane_win(Some(110.0), 100.0), Some(110.0));
    }

    #[test]
    fn merged_streams_do_not_double_hits() {
        let hit = |t: f64, stream: i64| Hit {
            attacker: 10,
            pet: None,
            target: 20,
            skill: 30,
            damage: 100,
            time: Some(t),
            offset: 0,
            stream,
            script: false,
            flag: 0,
            extra: 0,
            variant: 0,
        };
        // Второй наблюдатель увидел тот же удар на 1,7 с позже.
        let out = dedup_stream_hits(vec![hit(10.0, 3), hit(11.7, 9)]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].stream, 3);
        // Реальные повторы внутри одного потока остаются.
        let out = dedup_stream_hits(vec![hit(10.0, 3), hit(10.4, 3), hit(11.6, 9)]);
        assert_eq!(out.len(), 2);
        // Разные удары с разным уроном не считаются дублями.
        let mut other = hit(10.1, 9);
        other.damage = 101;
        let out = dedup_stream_hits(vec![hit(10.0, 3), other]);
        assert_eq!(out.len(), 2);
    }

    #[test]
    fn machine_ownership_totals_add_windows() {
        let owner = |machine: u32, start: f64, end: f64| MachineOwner {
            machine,
            player: 10,
            nick: "Тест".into(),
            guild: "Aura".into(),
            kind: "атакующих".into(),
            start,
            end,
        };
        let totals = machine_totals(&[owner(1, 100.0, 130.0), owner(2, 200.0, 240.0)]);
        assert_eq!(totals.len(), 1);
        assert_eq!(totals[0].seconds, 70.0);
        assert_eq!(totals[0].windows, 2);
    }

    #[test]
    fn duplicate_machine_windows_from_tworecordings_stay_one() {
        let owner = |start: f64, end: f64| MachineOwner {
            machine: 1,
            player: 10,
            nick: "Тест".into(),
            guild: "Aura".into(),
            kind: "атакующих".into(),
            start,
            end,
        };
        // Два наблюдателя увидели одно окно с небольшим сдвигом времени.
        let merged = merge_machine_owners(vec![owner(100.0, 160.0), owner(101.0, 161.5)]);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].start, 100.0);
        assert_eq!(merged[0].end, 161.5);
        let totals = machine_totals(&merged);
        assert_eq!(totals[0].windows, 1);
        assert_eq!(totals[0].seconds, 61.5);
        // Два реальных разных подхвата с паузой больше 30 секунд не склеиваются.
        let merged = merge_machine_owners(vec![owner(100.0, 160.0), owner(300.0, 340.0)]);
        assert_eq!(merged.len(), 2);
    }

    #[test]
    fn map_crops_to_dragon_area_and_hides_outliers() {
        let dragon = 1u32;
        let mut by_id = BTreeMap::new();
        by_id.insert(
            dragon,
            (String::new(), String::new(), vec![[0.0, 100.0, 200.0]]),
        );
        by_id.insert(
            2,
            (
                "Игрок".into(),
                String::new(),
                vec![[0.0, 50.0, 150.0], [0.0, 5000.0, 5000.0]],
            ),
        );
        let (min_x, max_x, min_z, max_z) =
            map_view(&by_id, &BTreeMap::new(), &BTreeSet::from([dragon]), None);
        assert!(min_x < 100.0 && max_x > 100.0 && min_z < 200.0 && max_z > 200.0);
        assert!(max_x < 5000.0 && max_z < 5000.0);
    }

    #[test]
    fn pet_hits_are_attributed_to_owner() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-pet-owner-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        let c = db.connection();
        c.execute(
            "INSERT INTO sessions(id,path,started_at) VALUES(1,'/rec',1796577430)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guilds(id,name) VALUES(5,'Eternals'),(6,'Aura')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO characters(id,nickname,class,guild_id) VALUES
             (10,'Жертва','Маг',5),(20,'Владелец','Друид',6)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guild_membership(character_id,guild_id,post,session_id,seen_at) VALUES
             (10,5,'',1,''),(20,6,'',1,'')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO damage_hits(session_id,\"offset\",time,attacker,target,skill,damage,owner) VALUES
             (1,1,1796577440.0,20,10,0,500,NULL),
             (1,2,1796577450.0,670040065,10,1879,700,20),
             (1,3,1796577460.0,670040066,10,1879,100,NULL)",
            [],
        )
        .unwrap();
        let p = players(&db, "/rec", "").unwrap();
        let owner = p.players.iter().find(|x| x.id == 20).unwrap();
        let victim = p.players.iter().find(|x| x.id == 10).unwrap();
        assert_eq!(owner.damage_out, 1200);
        assert_eq!(victim.damage_in, 1200);
        let f = focus(&db, "/rec", 10, "").unwrap();
        assert_eq!(f.total_in, 1200);
        assert_eq!(f.incoming[0].id, 20);
        assert_eq!(f.incoming[0].damage, 1200);
        // Без владельца удар призыва не приписывается игроку и отбрасывается.
        assert_eq!(resolved_attacker(0x27f00001, Some(20)), 20);
        assert_eq!(resolved_attacker(0x27f00001, None), 0x27f00001);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn heals_are_summed_and_attributed() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-heal-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        let c = db.connection();
        c.execute(
            "INSERT INTO sessions(id,path,started_at) VALUES(1,'/rec',1796577430)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guilds(id,name) VALUES(5,'Eternals'),(6,'Aura')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO characters(id,nickname,class,guild_id) VALUES
             (10,'Цель','Маг',5),(20,'Лекарь','Жрец',6),(30,'Союзник','Жрец',6)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guild_membership(character_id,guild_id,post,session_id,seen_at) VALUES
             (10,5,'',1,''),(20,6,'',1,''),(30,6,'',1,'')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO heal_events(session_id,\"offset\",time,source,target,skill,amount,source_owner,target_owner,stream) VALUES
             (1,1,1796577440.0,20,10,4054,1000,NULL,NULL,0),
             (1,2,1796577440.0,20,10,4054,1000,NULL,NULL,1),
             (1,3,1796577450.0,670040065,10,3363,300,20,NULL,0),
             (1,4,1796577460.0,10,20,4054,500,NULL,NULL,0)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO effect_events(session_id,\"offset\",time,source,target,skill,source_owner,target_owner,stream) VALUES
             (1,5,1796577470.0,20,10,3568,NULL,NULL,0),
             (1,6,1796577471.0,10,20,3754,NULL,NULL,0),
             (1,7,1796577472.0,20,30,1984,NULL,NULL,0),
             (1,8,1796577473.0,20,20,146,NULL,NULL,0),
             (1,9,1796577474.0,20,10,4054,NULL,NULL,0),
             (1,10,1796577475.0,20,10,2932,NULL,NULL,0)",
            [],
        )
        .unwrap();
        let p = players(&db, "/rec", "").unwrap();
        let healer = p.players.iter().find(|x| x.id == 20).unwrap();
        let target = p.players.iter().find(|x| x.id == 10).unwrap();
        assert_eq!((healer.heal_out, healer.heal_in), (1300, 500));
        assert_eq!((target.heal_out, target.heal_in), (500, 1300));
        let f = focus(&db, "/rec", 20, "").unwrap();
        assert_eq!((f.heal_out, f.heal_hits_out), (1300, 2));
        assert_eq!((f.heal_in, f.heal_hits_in), (500, 1));
        let sup = |id: u32, out: bool, kind: &str| {
            f.support_skills
                .iter()
                .find(|x| x.id == id && x.outgoing == out && x.kind == kind)
                .map(|x| (x.hits, x.amount, x.targets))
        };
        assert_eq!(sup(4054, true, "лечение"), Some((1, 1000, 1)));
        assert_eq!(sup(3363, true, "лечение"), Some((1, 300, 1)));
        assert_eq!(sup(4054, false, "лечение"), Some((1, 500, 1)));
        assert_eq!(sup(3568, true, "очищение"), Some((1, 0, 1)));
        assert_eq!(sup(3754, false, "рассеивание"), Some((1, 0, 1)));
        assert_eq!(sup(1984, true, "бафф"), Some((1, 0, 1)));
        assert_eq!(sup(146, true, "самоэффект"), Some((1, 0, 1)));
        assert!(f.support_events.iter().any(|e| e.skill == 3568 && e.kind == "очищение" && e.peer == 10));
        assert!(f.support_events.iter().any(|e| e.skill == 4054 && e.amount > 0));
        assert!(f.support_skills.iter().all(|x| x.id != 2932));
        let j = journal_many(&db, &["/rec".to_string()], "").unwrap();
        assert!(j.rows.iter().any(|r| r.kind == "лечение" && r.amount > 0));
        assert!(j.rows.iter().any(|r| r.kind == "очищение"));
        assert!(j.rows.iter().all(|r| r.skill != 2932));
        let jp = journal_pairs(&db, &["/rec".to_string()], "", "очищение", 3568).unwrap();
        assert!(jp.pairs.iter().any(|p| p.actor == 20 && p.target == 10));
        // Применение лечащего навыка из 139 не задваивает лечение из 602.
        assert!(f.support_skills.iter().all(|x| !(x.id == 4054 && x.amount == 0)));
        let pm = players_many(&db, &["/rec".to_string()], "").unwrap();
        let healer_m = pm.players.iter().find(|x| x.id == 20).unwrap();
        assert_eq!((healer_m.heal_out, healer_m.heal_in), (1300, 500));
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn heal_report_groups_support_and_effects_timeline() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-heal-report-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        let c = db.connection();
        c.execute("INSERT INTO sessions(id,path,started_at) VALUES(1,'/rec',1796577400)", []).unwrap();
        c.execute("INSERT INTO guilds(id,name) VALUES(5,'Eternals'),(6,'Aura')", []).unwrap();
        c.execute(
            "INSERT INTO characters(id,nickname,class,guild_id) VALUES (10,'Цель','Маг',5),(20,'Лекарь','Жрец',6)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guild_membership(character_id,guild_id,post,session_id,seen_at) VALUES
             (10,5,'',1,''),(20,6,'',1,'')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO heal_events(session_id,\"offset\",time,source,target,skill,amount,source_owner,target_owner,stream) VALUES
             (1,1,1796577440.0,20,10,4054,1000,NULL,NULL,0)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO skill_casts(session_id,\"offset\",time,source,target,skill,source_owner,target_owner,stream) VALUES
             (1,2,1796577442.0,20,10,3568,NULL,NULL,0)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO effect_events(session_id,\"offset\",time,source,target,skill,flags,source_owner,target_owner,stream) VALUES
             (1,3,1796577443.0,10,10,4648,'01000000000000',NULL,NULL,0),
             (1,4,1796577444.0,20,10,3754,'01000000000000',NULL,NULL,0)",
            [],
        )
        .unwrap();
        let r = heal_report(&db, &["/rec".to_string()], "").unwrap();
        assert_eq!(r.total_heal, 1000);
        let healer = r.players.iter().find(|p| p.id == 20).unwrap();
        assert_eq!(healer.heal_out, 1000);
        assert_eq!(healer.cleanse, 1);
        assert_eq!(healer.dispel, 1);
        let target = r.players.iter().find(|p| p.id == 10).unwrap();
        assert_eq!(target.heal_in, 1000);
        assert!(r.pairs.iter().any(|p| p.healer == 20 && p.target == 10 && p.amount == 1000));
        let e = effects(&db, &["/rec".to_string()], 10, "").unwrap();
        assert_eq!(e.events.len(), 2);
        assert!(e.events.iter().any(|x| x.skill == 4648 && x.kind == "бафф"));
        assert!(e.events.iter().any(|x| x.skill == 3754 && x.kind == "рассеивание"));
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn focus_splits_incoming_and_outgoing() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-focus-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        db.connection()
            .execute(
                // 06.12.2026 20:17:10 МСК: попадает в период ГВГ «20:00».
                "INSERT INTO sessions(id,path,started_at) VALUES(1,'/rec',1796577430)",
                [],
            )
            .unwrap();
        db.connection()
            .execute(
                "INSERT INTO characters(id,nickname,class,guild_id) VALUES
                 (10,'Герой','Лучник',5),(20,'Враг','Маг',6)",
                [],
            )
            .unwrap();
        db.connection()
            .execute("INSERT INTO guilds(id,name) VALUES(5,'Eternals'),(6,'Aura')", [])
            .unwrap();
        db.connection()
            .execute(
                "INSERT INTO guild_membership(character_id,guild_id,post,session_id,seen_at) VALUES
                 (10,5,'',1,''),(20,6,'',1,'')",
                [],
            )
            .unwrap();
        db.connection()
            .execute(
                "INSERT INTO damage_hits(session_id,\"offset\",time,attacker,target,skill,damage) VALUES
                 (1,10,1796577440.0,20,10,100,500),
                 (1,20,1796577470.0,10,20,200,300),
                 (1,30,1796577480.0,20,10,100,700)",
                [],
            )
            .unwrap();
        let f = focus(&db, "/rec", 10, "").unwrap();
        assert_eq!(f.total_in, 1200);
        assert_eq!(f.hits_in, 2);
        assert_eq!(f.total_out, 300);
        assert_eq!(f.hits_out, 1);
        assert_eq!(f.incoming[0].id, 20);
        assert_eq!(f.incoming[0].nick, "Враг");
        assert_eq!(f.incoming[0].guild, "Aura");
        assert_eq!(f.incoming[0].damage, 1200);
        assert_eq!(f.outgoing[0].id, 20);
        assert_eq!(f.incoming_skills.len(), 1);
        assert_eq!(f.incoming_skills[0].id, 100);
        assert_eq!(f.incoming_skills[0].damage, 1200);
        // График: 1010 → t=10 (бакет 0), 1050 → t=50 (бакет 1).
        assert_eq!(f.timeline.len(), 2);
        assert_eq!(f.timeline[0].incoming, 500);
        assert_eq!(f.timeline[1].incoming, 700);
        assert!(f.players.iter().any(|p| p.id == 20 && p.nick == "Враг"));
        assert_eq!(f.nick, "Герой");
        // Период 20:00 включает удары, 22:00 — нет.
        let p20 = focus(&db, "/rec", 10, "20:00").unwrap();
        assert_eq!(p20.total_in, 1200);
        let p22 = focus(&db, "/rec", 10, "22:00").unwrap();
        assert_eq!(p22.total_in, 0);
        // Обмен ударами между A и B.
        let d = duel(&db, "/rec", 10, 20, "").unwrap();
        assert_eq!(d.a_nick, "Герой");
        assert_eq!(d.b_nick, "Враг");
        assert_eq!((d.a_hits, d.a_damage), (1, 300));
        assert_eq!((d.b_hits, d.b_damage), (2, 1200));
        assert_eq!(d.hits.len(), 3);
        assert_eq!(d.hits[0].outgoing, false);
        assert_eq!(d.hits[1].outgoing, true);
        // Выгрузка пишет CSV и Markdown.
        let files = export_focus(&db, "/rec", 10, "", &dir.join("отчёты")).unwrap();
        assert!(files.iter().any(|p| p.ends_with("ГВГ_фокус.md")), "{files:?}");
        assert!(files.iter().any(|p| p.ends_with("урон_по_времени.csv")), "{files:?}");
        assert!(files.iter().any(|p| p.ends_with("игроки.csv")), "{files:?}");
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn assist_lists_only_gvg_sides() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-assist-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        let c = db.connection();
        c.execute(
            "INSERT INTO sessions(id,path,started_at) VALUES(1,'/rec',1796577430)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guilds(id,name) VALUES(5,'Eternals'),(6,'Aura'),(7,'Murr')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO characters(id,nickname,class,guild_id) VALUES
             (10,'Цель','Лучник',5),(20,'Друг','Жрец',6),(30,'Чужой','Маг',7)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guild_membership(character_id,guild_id,post,session_id,seen_at) VALUES
             (10,5,'',1,''),(20,6,'',1,''),(30,7,'',1,'')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO structure_targets(session_id,player,target,time) VALUES
             (1,20,10,1000.0),(1,20,10,1010.0),(1,30,10,1020.0)",
            [],
        )
        .unwrap();
        let a = assist(&db, "/rec", "Цель").unwrap();
        assert_eq!(a.id, 10);
        assert_eq!(a.records, 2);
        assert_eq!(a.entries.len(), 1);
        assert_eq!(a.entries[0].id, 20);
        assert_eq!(a.entries[0].clan, "Aura");
        let list = assist(&db, "/rec", "").unwrap();
        let ids: Vec<u32> = list.players.iter().map(|p| p.id).collect();
        assert_eq!(ids, vec![20, 10]); // по алфавиту: Друг, Цель
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn session_clan_map_uses_only_session_evidence() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-clan-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        let c = db.connection();
        c.execute(
            "INSERT INTO sessions(id,path,started_at) VALUES(1,'/rec',1796577430)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guilds(id,name) VALUES(5,'Eternals'),(6,'Aura'),(7,'Murr')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO characters(id,nickname,class,guild_id) VALUES
             (10,'Ошибочный','Маг',5),(20,'БезСвидетельств','Маг',5),(30,'Роль','Маг',7)",
            [],
        )
        .unwrap();
        // 10: глобально Eternals, но в этой записи появление говорит Aura.
        for (field, value) in [("Гильдия", "6"), ("Название", "Aura"), ("Повторов", "3")] {
            c.execute(
                "INSERT INTO observations(session_id,parser,entity,entity_key,field,value)
                 VALUES(1,'tables.appearance_guilds','character','10',?1,?2)",
                params![field, value],
            )
            .unwrap();
        }
        // 30: роль клана этой записи — Eternals.
        c.execute(
            "INSERT INTO observations(session_id,parser,entity,entity_key,field,value)
             VALUES(1,'tables.role_clan','character','30','Клан','5')",
            [],
        )
        .unwrap();
        // 40: в составе клана этой записи.
        c.execute(
            "INSERT INTO characters(id,nickname,class,guild_id) VALUES(40,'Состав','Маг',NULL)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO clan_members(session_id,character_id,nickname) VALUES(1,40,'Состав')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guild_membership(character_id,guild_id,post,session_id,seen_at)
             VALUES(40,5,'Рядовой',1,'')",
            [],
        )
        .unwrap();
        let chars = HashMap::from([
            (10, ("Ошибочный".to_string(), "Маг".to_string(), 5)),
            (20, ("БезСвидетельств".to_string(), "Маг".to_string(), 5)),
            (30, ("Роль".to_string(), "Маг".to_string(), 7)),
            (40, ("Состав".to_string(), "Маг".to_string(), 0)),
        ]);
        let guilds = HashMap::from([
            (5, "Eternals".to_string()),
            (6, "Aura".to_string()),
            (7, "Murr".to_string()),
        ]);
        let map = session_clan_map(&db, 1, &chars, &guilds);
        assert_eq!(map.get(&10).map(String::as_str), Some("Aura"));
        assert!(!map.contains_key(&20), "глобальная гильдия не должна подставляться");
        assert_eq!(map.get(&30).map(String::as_str), Some("Eternals"));
        assert_eq!(map.get(&40).map(String::as_str), Some("Eternals"));
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn deaths_groups_by_clan_and_sorts_players() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-deaths-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        let c = db.connection();
        c.execute(
            "INSERT INTO sessions(id,path,started_at) VALUES(1,'/rec',1796577430)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guilds(id,name) VALUES(5,'Eternals'),(6,'Aura')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO characters(id,nickname,class,guild_id) VALUES
             (10,'Свой','Маг',5),(20,'Враг','Маг',6)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guild_membership(character_id,guild_id,post,session_id,seen_at) VALUES
             (10,5,'',1,''),(20,6,'',1,'')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO deaths(session_id,\"offset\",time,killer,victim,stream) VALUES
             (1,0,1796577440.0,20,10,0),
             (1,1,1796577450.0,20,10,0),
             (1,2,1796577460.0,10,20,0),
             (1,3,1796577470.0,2280652801,20,0)",
            [],
        )
        .unwrap();
        let d = deaths(&db, &["/rec".to_string()], "").unwrap();
        assert_eq!(d.deaths.len(), 4);
        assert_eq!(d.players.len(), 2);
        assert_eq!(d.players[0].id, 20);
        assert_eq!((d.players[0].kills, d.players[0].deaths), (2, 2));
        assert_eq!(d.players[0].rank, 1);
        assert_eq!(d.players[1].id, 10);
        assert_eq!((d.players[1].kills, d.players[1].deaths), (1, 2));
        let e = d.clan_stats.iter().find(|c| c.name == "Eternals").unwrap();
        assert_eq!((e.kills, e.deaths), (1, 2));
        let a = d.clan_stats.iter().find(|c| c.name == "Aura").unwrap();
        assert_eq!((a.kills, a.deaths), (2, 2));
        assert_eq!(d.other_kills, 1);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn death_damage_last_30s_grouped_and_deduped() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-death-dmg-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        let c = db.connection();
        c.execute(
            "INSERT INTO sessions(id,path,started_at) VALUES(1,'/rec',1796577430)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guilds(id,name) VALUES(5,'Eternals'),(6,'Aura')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO characters(id,nickname,class,guild_id) VALUES
             (10,'Жертва','Маг',5),(20,'Убийца','Лучник',6),(30,'Помощник','Жрец',6)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guild_membership(character_id,guild_id,post,session_id,seen_at) VALUES
             (10,5,'',1,''),(20,6,'',1,''),(30,6,'',1,'')",
            [],
        )
        .unwrap();
        // Смерть в t=130. В окно 100..130 входят удары; удар t=99 не входит.
        c.execute(
            "INSERT INTO deaths(session_id,\"offset\",time,killer,victim,stream) VALUES
             (1,0,130.0,20,10,0)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO damage_hits(session_id,\"offset\",time,attacker,target,skill,damage,stream) VALUES
             (1,1,99.0,20,10,0,500,0),
             (1,2,110.0,20,10,0,300,0),
             (1,3,110.8,20,10,0,300,2),
             (1,4,120.0,30,10,0,1000,0),
             (1,5,125.0,20,10,0,700,0),
             (1,6,129.0,10,10,0,999,0)",
            [],
        )
        .unwrap();
        let d = deaths(&db, &["/rec".to_string()], "").unwrap();
        assert_eq!(d.deaths.len(), 1);
        let death = &d.deaths[0];
        assert_eq!(death.damage_total, 2000);
        assert_eq!(death.damage.len(), 2);
        assert_eq!(death.damage[0].nick, "Помощник");
        assert_eq!(death.damage[0].damage, 1000);
        assert_eq!(death.damage[1].nick, "Убийца");
        assert_eq!(death.damage[1].damage, 1000);
        assert_eq!(death.damage[1].hits, 2);
        assert_eq!(death.damage[1].skill, "авто");
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dragon_starts_match_within_minute() {
        assert!(starts_close("10:00:00", "10:00:59"));
        assert!(starts_close("10:01:00", "10:00:01"));
        assert!(!starts_close("10:00:00", "10:01:02"));
        assert!(!starts_close("мусор", "10:00:00"));
        assert!(starts_close("мусор", "мусор"));
    }

    fn sample_dragon(name: &str, start: &str, duration: f64, ids: &[u32]) -> GvgDragon {
        GvgDragon {
            n: 0,
            title: String::new(),
            name: name.to_string(),
            mob: 0,
            event: "20:00".to_string(),
            date: "13.12.2026".to_string(),
            start: start.to_string(),
            spawn: None,
            win: None,
            start_ts: 0.0,
            end_ts: 0.0,
            spawn_ts: None,
            win_ts: None,
            side: None,
            duration,
            total: 0,
            pos: 0,
            zero: 0,
            caps: 0,
            players: ids.len(),
            clans: Vec::new(),
            gods: Vec::new(),
            top_players: Vec::new(),
            skills: Vec::new(),
            killer: String::new(),
            location: None,
            casualties: Vec::new(),
            controls: Vec::new(),
            mass: Vec::new(),
            all_players: ids
                .iter()
                .map(|id| GvgPlayer {
                    rank: 0,
                    id: *id,
                    nick: String::new(),
                    class: String::new(),
                    clan: String::new(),
                    recs: 0,
                    pos: 0,
                    zero: 0,
                    damage: 10,
                    share: 0.0,
                    caps: 0,
                    skills: String::new(),
                    first_hit_ts: None,
                    first_hit_text: String::new(),
                    first_hit_spawn: None,
                })
                .collect(),
            chart: Vec::new(),
            chart_span: 0.0,
        }
    }

    #[test]
    fn same_dragon_matches_unknown_wids_by_players() {
        // Один и тот же моб у двух клиентов имеет разные WID, но общих игроков.
        let a = sample_dragon("0x87f05661", "20:16:58", 300.0, &[1, 2, 3, 4, 5]);
        let b = sample_dragon("0x87f09123", "20:17:10", 280.0, &[1, 2, 3, 4, 99]);
        assert!(same_dragon(&a, &b));

        // Два дракона в разных логовах почти не делят атакующих.
        let c = sample_dragon("0x87f05661", "20:16:58", 300.0, &[1, 2, 3, 4, 5]);
        let d = sample_dragon("0x87f07777", "20:17:00", 300.0, &[10, 11, 12, 13, 14]);
        assert!(!same_dragon(&c, &d));
    }

    #[test]
    fn same_dragon_matches_by_real_name_and_time() {
        let a = sample_dragon("Древний дракон", "20:23:00", 120.0, &[1, 2, 3]);
        let b = sample_dragon("древний дракон", "20:24:00", 100.0, &[7, 8, 9]);
        assert!(same_dragon(&a, &b));

        let far = sample_dragon("Древний дракон", "21:30:00", 120.0, &[1, 2, 3]);
        assert!(!same_dragon(&a, &far));

        // Запись началась позже: имя и атакующие те же, расхождение 5 минут.
        let late = sample_dragon("Древний дракон", "20:28:00", 120.0, &[1, 2, 3, 4]);
        assert!(same_dragon(&a, &late));
    }

    #[test]
    fn merge_dragon_does_not_sum_duplicate_sessions() {
        let mut a = sample_dragon("Древний дракон", "20:23:00", 120.0, &[1, 2]);
        let mut b = sample_dragon("Древний дракон", "20:23:10", 120.0, &[1, 2]);
        for p in &mut a.all_players {
            p.damage = 500;
        }
        for p in &mut b.all_players {
            p.damage = 500;
        }
        a.total = 1000;
        b.total = 1000;
        merge_dragon(&mut a, &b);
        assert_eq!(a.total, 1000, "одни и те же удары не должны складываться");
        assert_eq!(a.all_players[0].damage, 500);
    }

    #[test]
    fn focus_many_merges_clans_and_dedups_hits() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-focus-many-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        let c = db.connection();
        c.execute(
            "INSERT INTO sessions(id,path,started_at) VALUES
             (1,'/rec1',1796577430),(2,'/rec2',1796577430)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guilds(id,name) VALUES(5,'Eternals'),(6,'Aura')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO characters(id,nickname,class,guild_id) VALUES
             (10,'Герой','Маг',5),(20,'Враг','Маг',6),
             (30,'Союзник','Маг',5),(40,'Враг2','Маг',6)",
            [],
        )
        .unwrap();
        // В первой записи кланы известны только для героя и врага,
        // во второй — для всех четверых.
        c.execute(
            "INSERT INTO guild_membership(character_id,guild_id,post,session_id,seen_at) VALUES
             (10,5,'',1,''),(20,6,'',1,''),
             (10,5,'',2,''),(20,6,'',2,''),(30,5,'',2,''),(40,6,'',2,'')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO damage_hits(session_id,\"offset\",time,attacker,target,skill,damage,stream) VALUES
             (1,1,1796577440.0,30,40,0,100,0),
             (1,2,1796577450.0,20,10,0,500,0),
             (2,1,1796577441.0,30,40,0,100,1),
             (2,2,1796577451.5,20,10,0,500,1),
             (2,3,1796577460.0,40,30,0,300,1)",
            [],
        )
        .unwrap();
        let sessions = vec!["/rec1".to_string(), "/rec2".to_string()];
        let f = focus_many(&db, &sessions, 10, "").unwrap();
        assert_eq!(f.total_in, 500);
        assert_eq!(f.incoming.len(), 1);
        assert_eq!(f.incoming[0].id, 20);
        let ids: BTreeSet<u32> = f.players.iter().map(|p| p.id).collect();
        assert!(ids.contains(&30) && ids.contains(&40), "{ids:?}");
        let p = players_many(&db, &sessions, "").unwrap();
        let total: u64 = p.players.iter().map(|x| x.damage_out).sum();
        assert_eq!(total, 900, "дубли ударов между записями не должны суммироваться");
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dragon_details_list_fallen_and_mass_skills() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-dragon-details-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        let c = db.connection();
        c.execute(
            "INSERT INTO sessions(id,path,started_at) VALUES(1,'/rec',1796577430)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guilds(id,name) VALUES(5,'Eternals'),(6,'Aura')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO characters(id,nickname,class,guild_id) VALUES
             (10,'Свой','Жрец',5),(20,'Враг','Убийца',6),(30,'Далёкий','Маг',5),
             (40,'Рядом','Лучник',5),(50,'Убийца2','Маг',6),(60,'СвойПоток','Маг',5)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guild_membership(character_id,guild_id,post,session_id,seen_at) VALUES
             (10,5,'',1,''),(20,6,'',1,''),(30,5,'',1,''),(40,5,'',1,''),(50,6,'',1,''),
             (60,5,'',1,'')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO skill_names(id,name,status,priority) VALUES
             (3568,'Великое рассеивание','точно',3),(33720,'Смертельная связь','точно',3),
             (6070,'Покров света','точно',3),(1826,'Колдовство','точно',3)",
            [],
        )
        .unwrap();
        // Дракон: 20 потолочных ударов и обычные удары по нему.
        let mob: u32 = 0x8000_0000 | 12345;
        for i in 0..20 {
            c.execute(
                "INSERT INTO damage_hits(session_id,\"offset\",time,attacker,target,skill,damage,stream)
                 VALUES(1,?1,?2,20,?3,1001,100000,0)",
                params![100 + i, 1796577440.0 + i as f64, mob as i64],
            )
            .unwrap();
        }
        c.execute(
            &format!(
                "INSERT INTO damage_hits(session_id,\"offset\",time,attacker,target,skill,damage,stream) VALUES
                 (1,200,1796577445.0,20,{mob},1001,500,0),
                 (1,201,1796577460.0,50,{mob},1002,700,0),
                 (1,202,1796577461.0,10,{mob},1002,0,0)"
            ),
            [],
        )
        .unwrap();
        // Смерти: рядом за 10 с до дракона, далеко за 5 с и во время боя.
        c.execute(
            "INSERT INTO deaths(session_id,\"offset\",time,killer,victim,stream) VALUES
             (1,1,1796577420.0,50,40,0),
             (1,2,1796577425.0,50,30,0),
             (1,3,1796577450.0,10,20,0),
             (1,4,1796577422.0,50,0,3)",
            [],
        )
        .unwrap();
        c.execute(
            &format!(
                "INSERT INTO positions(session_id,character_id,x,y,z,time,packet_offset,stream) VALUES
                 (1,40,100,0,100,1796577419,0,0),
                 (1,30,5000,0,5000,1796577424,0,0),
                 (1,{mob},110,0,100,1796577420,0,0),
                 (1,{mob},110,0,100,1796577450,0,0),
                 (1,60,100,0,100,1796577421,0,3)"
            ),
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO chat_messages(session_id,ts,text,packet_offset) VALUES
             (1,'06.12.2026 20:17:10','Древний дракон появился в своем логове',10),
             (1,'06.12.2026 20:17:12.500','Древний дракон появился в своем логове',5),
             (1,'06.12.2026 20:17:40','Атакующие победили дракона - их машины наносят больше урона!',7),
             (1,'06.12.2026 20:17:42','Атакующие победили дракона - их машины наносят больше урона!',12)",
            [],
        )
        .unwrap();
        // Массовое рассеивание по трём игрокам и дракону, «Смертельная
        // связь» по дракону, контроль на своего и массовый бафф.
        c.execute(
            &format!(
                "INSERT INTO effect_events(session_id,\"offset\",time,source,target,skill,flags,stream) VALUES
                 (1,10,1796577441.0,20,10,3568,'',0),
                 (1,11,1796577442.0,20,30,3568,'',0),
                 (1,12,1796577443.0,20,40,3568,'',0),
                 (1,13,1796577444.0,20,{mob},3568,'',0),
                 (1,14,1796577446.0,20,20,33720,'',0),
                 (1,15,1796577445.0,50,10,1826,'',0),
                 (1,16,1796577447.0,10,20,3754,'',0),
                 (1,17,1796577448.0,10,10,4061,'',0)"
            ),
            [],
        )
        .unwrap();
        // Автоатака по трём целям за 2 с не должна попасть в массовые.
        c.execute(
            &format!(
                "INSERT INTO damage_hits(session_id,\"offset\",time,attacker,target,skill,damage,stream) VALUES
                 (1,203,1796577448.0,20,10,0,10,0),
                 (1,204,1796577448.5,20,30,0,10,0),
                 (1,205,1796577449.0,20,40,0,10,0)"
            ),
            [],
        )
        .unwrap();
        // Полученный убийцей урон за время связи и перенесённый на дракона
        // дополнительный удар (extra=0x10, вариант входящего удара).
        c.execute(
            &format!(
                "INSERT INTO damage_hits(session_id,\"offset\",time,attacker,target,skill,damage,flag,extra,variant,stream) VALUES
                 (1,206,1796577447.0,50,20,1002,400,0,0,1,0),
                 (1,207,1796577447.0,20,{mob},0,300,0,16,1,0)"
            ),
            [],
        )
        .unwrap();
        let r = build(&db, "/rec").unwrap();
        let d = &r.events[0].dragons[0];
        assert_eq!(d.name, "Древний дракон");
        // Дубликаты системных сообщений из разных потоков: берём точное
        // время чата и самое раннее появление/победу.
        assert_eq!(d.spawn.as_deref(), Some("20:17:10"));
        assert_eq!(d.win.as_deref(), Some("20:17:40"));
        assert_eq!(d.side.as_deref(), Some("атакующие"));
        assert_eq!(
            d.spawn_ts,
            Some(parse_msk_stamp("06.12.2026 20:17:10").unwrap())
        );
        // Умер за 20 с до первого удара рядом с драконом.
        let near = d.casualties.iter().find(|x| x.id == 40).unwrap();
        assert_eq!(near.t, Some(-20.0));
        assert_eq!(near.killer, 50);
        assert_eq!(near.damage, 0);
        // Та же смерть в 5 км от дракона не попадает.
        assert!(!d.casualties.iter().any(|x| x.id == 30), "{:?}", d.casualties);
        // BE_KILLED без жертвы привязан к своему персонажу потока 3.
        let own = d.casualties.iter().find(|x| x.id == 60).unwrap();
        assert_eq!(own.t, Some(-18.0));
        assert_eq!(own.killer, 50);
        // Бил дракона и умер на 10-й секунде боя.
        let mid = d.casualties.iter().find(|x| x.id == 20).unwrap();
        assert_eq!(mid.t, Some(10.0));
        assert!(mid.damage > 0);
        // В контроле и без урона по дракону.
        let ctrl = d.casualties.iter().find(|x| x.id == 10).unwrap();
        assert!(ctrl.controlled);
        assert_eq!(ctrl.control, "Колдовство");
        assert!(ctrl.t.is_none());
        // Контроль по паре: от 50 по 10, до следующего действия цели.
        let cc = d
            .controls
            .iter()
            .find(|c| c.source == 50 && c.target == 10 && c.skill == 1826)
            .unwrap();
        assert_eq!(cc.from, 5.0);
        assert_eq!(cc.control, "Колдовство");
        assert!(cc.to > cc.from && cc.duration > 0.0);
        // Массовый навык: 4 цели, попал по дракону, найден и по данным, и в списке.
        let m = d
            .mass
            .iter()
            .find(|x| x.id == 20 && x.skill == 3568)
            .unwrap();
        assert_eq!(m.targets, 4);
        assert_eq!(m.burst, 3);
        assert!(m.on_dragon);
        assert_eq!(m.source, "данные+список");
        // «Смертельная связь» видна отдельной строкой: она на себя, но игрок
        // участвовал в бою с драконом.
        let deadly = d
            .mass
            .iter()
            .find(|x| x.id == 20 && x.skill == 33720)
            .unwrap();
        assert!(deadly.deadly);
        assert!(deadly.on_dragon);
        assert_eq!(deadly.source, "связь");
        assert_eq!(deadly.link_received, 400);
        assert_eq!(deadly.link_damage, 300);
        assert_eq!(deadly.link_hits, 1);
        assert_eq!(deadly.link_sources.len(), 1);
        assert_eq!(deadly.link_sources[0].id, 50);
        assert_eq!(deadly.link_sources[0].hits, 1);
        assert_eq!(deadly.link_sources[0].transferred, 300);
        assert_eq!(deadly.link_sources[0].received, 400);
        // Перенесённый удар показывается в навыках дракона отдельной связью,
        // а не автоатакой.
        let link_skill = d
            .skills
            .iter()
            .find(|s| s.id == 33720)
            .expect("связь в навыках по дракону");
        assert_eq!(link_skill.hits, 1);
        assert_eq!(link_skill.damage, 300);
        assert!(!d.skills.iter().any(|s| s.id == 0));
        let p20 = d.all_players.iter().find(|p| p.id == 20).unwrap();
        assert!(p20.skills.contains("Смертельная связь×1"), "{}", p20.skills);
        assert!(p20.first_hit_ts.is_some());
        assert!(!p20.first_hit_text.is_empty());
        assert_eq!(p20.first_hit_spawn, Some(10.0));
        // Известный массовый навык из списка по врагу.
        assert!(d
            .mass
            .iter()
            .any(|x| x.id == 10 && x.skill == 3754 && x.source == "список"));
        // Бафф своей пати (на себя) массовым не считается.
        assert!(!d.mass.iter().any(|x| x.skill == 4061));
        // Автоатака массовым навыком не считается.
        assert!(!d.mass.iter().any(|x| x.skill == 0));
        // Контроль без массовости в таблицу массовых не попадает.
        assert!(!d.mass.iter().any(|x| x.skill == 1826));
        // Массовые навыки идут по времени дракона (от минуса к плюсу).
        let ats: Vec<f64> = d.mass.iter().map(|x| x.at).collect();
        assert!(ats.windows(2).all(|w| w[0] <= w[1]), "{ats:?}");
        assert_eq!(d.mass.first().map(|x| x.skill), Some(3568));
        // CSV + Markdown содержат обе новые таблицы.
        let files = export(&db, "/rec", &dir.join("отчёты")).unwrap();
        let names: Vec<String> = files
            .iter()
            .map(|p| p.file_name().unwrap_or_default().to_string_lossy().to_string())
            .collect();
        assert!(names.iter().any(|n| n == "ГВГ_драконы_подробно.csv"), "{names:?}");
        let details = files
            .iter()
            .find(|p| p.ends_with("ГВГ_драконы_подробно.csv"))
            .and_then(|p| std::fs::read_to_string(p).ok())
            .unwrap_or_default();
        assert!(details.contains("павшие") && details.contains("массовые"), "{details}");
        assert!(details.contains("Ударов связи") && details.contains("От кого"), "{details}");
        let widths: Vec<usize> = details
            .lines()
            .map(|l| l.trim_start_matches('\u{feff}').split(';').count())
            .collect();
        assert!(widths.windows(2).all(|w| w[0] == w[1]), "{widths:?}");
        let md = files
            .iter()
            .find(|p| p.ends_with("ГВГ_разбор.md"))
            .and_then(|p| std::fs::read_to_string(p).ok())
            .unwrap_or_default();
        assert!(md.contains("#### Не смогли бить дракона"), "{md}");
        assert!(md.contains("#### Массовые навыки"), "{md}");
        assert!(md.contains("Ударов связи") && md.contains("От кого"), "{md}");
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dragon_details_include_taunt_control_duration() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-dragon-taunt-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        let c = db.connection();
        c.execute(
            "INSERT INTO sessions(id,path,started_at) VALUES(1,'/rec',1796577430)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guilds(id,name) VALUES(5,'Eternals'),(6,'Aura')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO characters(id,nickname,class,guild_id) VALUES
             (10,'Цель','Воин',5),(20,'Танк','Оборотень',6),
             (30,'ВтораяЦель','Маг',5),(40,'Союзник','Маг',6),
             (50,'Ушёл','Маг',5)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guild_membership(character_id,guild_id,post,session_id,seen_at) VALUES
             (10,5,'',1,''),(20,6,'',1,''),(30,5,'',1,''),(40,6,'',1,''),(50,5,'',1,'')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO skill_names(id,name,status,priority) VALUES
             (534,'Светлый призывный рык','точно',3),
             (3880,'Великий дразнящий шлепок','точно',3)",
            [],
        )
        .unwrap();
        let mob: u32 = 0x8000_0000 | 54321;
        for i in 0..20 {
            c.execute(
                "INSERT INTO damage_hits(session_id,\"offset\",time,attacker,target,skill,damage,stream)
                 VALUES(1,?1,?2,20,?3,1001,100000,0)",
                params![100 + i, 1796577440.0 + i as f64, mob as i64],
            )
            .unwrap();
        }
        c.execute(
            &format!(
                "INSERT INTO effect_events(session_id,\"offset\",time,source,target,skill,flags,stream) VALUES
                 (1,10,1796577446.0,20,10,534,'',0),
                 (1,11,1796577450.0,20,30,3880,'',0),
                 (1,12,1796577448.0,20,40,534,'',0),
                 (1,13,1796577452.0,20,50,534,'',0)"
            ),
            [],
        )
        .unwrap();
        // Цель провокации бьёт самого оборотня: это разрешено и не обрывает
        // действие контроля. Цель 50 после эффекта бьёт дракона — значит,
        // агр на неё не сработал/не удержался, в контроль её не пишем.
        c.execute(
            &format!(
                "INSERT INTO damage_hits(session_id,\"offset\",time,attacker,target,skill,damage,stream) VALUES
                 (1,200,1796577447.0,10,20,0,50,0),
                 (1,201,1796577453.0,50,{mob},0,100,0)"
            ),
            [],
        )
        .unwrap();
        let r = build(&db, "/rec").unwrap();
        let d = &r.events[0].dragons[0];
        let roar = d
            .controls
            .iter()
            .find(|x| x.source == 20 && x.target == 10 && x.skill == 534)
            .expect("провокация «Призывным рыком»");
        assert_eq!(roar.skill_name, "Светлый призывный рык");
        assert_eq!(roar.control, "Светлый призывный рык");
        assert!((roar.from - 6.0).abs() < 1e-6);
        assert!((roar.duration - 8.0).abs() < 1e-6);
        assert!((roar.to - 14.0).abs() < 1e-6);
        let slap = d
            .controls
            .iter()
            .find(|x| x.source == 20 && x.target == 30 && x.skill == 3880)
            .expect("провокация «Дразнящим шлепком»");
        assert!((slap.duration - 4.0).abs() < 1e-6);
        // Эффект на своего персонажа в контроль не попадает.
        assert!(!d.controls.iter().any(|x| x.target == 40));
        // Цель, которая после провокации продолжила бить дракона, не считается
        // под контролем (агра не было / не удержался).
        assert!(!d.controls.iter().any(|x| x.target == 50));
        assert!(!d.casualties.iter().any(|x| x.id == 50));
        // Обе цели не били дракона и отмечены как не способные бить.
        let c10 = d.casualties.iter().find(|x| x.id == 10).unwrap();
        assert!(c10.controlled);
        assert!(c10.control.contains("Светлый призывный рык"));
        let c30 = d.casualties.iter().find(|x| x.id == 30).unwrap();
        assert!(c30.controlled);
        assert!(c30.control.contains("Великий дразнящий шлепок"));
        // Снимок 125 с антиконтролем отменяет провокацию.
        let mut si = StatusIndex::default();
        si.anti.insert(
            77,
            vec![(100.0, vec![(474, Some(200))])],
        );
        assert!(si.immune_at(77, 105.0));
        assert!(!si.immune_at(77, 201.0));
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn death_assists_count_recent_damage() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-assists-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        let c = db.connection();
        c.execute(
            "INSERT INTO sessions(id,path,started_at) VALUES(1,'/rec',1796577430)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guilds(id,name) VALUES(5,'Eternals'),(6,'Aura')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO characters(id,nickname,class,guild_id) VALUES
             (10,'Жертва','Маг',5),(20,'Убийца','Маг',6),(30,'Помощник','Лучник',5),(40,'Далёкий','Маг',5)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guild_membership(character_id,guild_id,post,session_id,seen_at) VALUES
             (10,5,'',1,''),(20,6,'',1,''),(30,5,'',1,''),(40,5,'',1,'')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO deaths(session_id,\"offset\",time,killer,victim,stream) VALUES
             (1,0,1796577440.0,20,10,0)",
            [],
        )
        .unwrap();
        // 30 бьёт жертву за 5 и 1 с до смерти, 40 — за 2 с, 20 (убийца) и
        // удар за 20 с не должны стать ассистами.
        c.execute(
            "INSERT INTO damage_hits(session_id,\"offset\",time,attacker,target,skill,damage,stream) VALUES
             (1,10,1796577435.0,30,10,1001,1500,0),
             (1,11,1796577439.0,30,10,1002,500,0),
             (1,12,1796577420.0,30,10,1001,900,0),
             (1,13,1796577439.5,20,10,1001,7000,0),
             (1,14,1796577438.0,40,10,1001,300,0)",
            [],
        )
        .unwrap();
        // Жертва стояла в точке смерти, а через 12 с оказалась далеко: возрождение.
        c.execute(
            "INSERT INTO positions(session_id,character_id,x,y,z,time,packet_offset,stream) VALUES
             (1,10,0,0,0,1796577438,0,0),
             (1,10,120,0,0,1796577452,0,0)",
            [],
        )
        .unwrap();
        // Точная команда возрождения важнее оценки по позициям (там было бы 12 с).
        c.execute(
            "INSERT INTO revivals(session_id,\"offset\",time,player,kind,stream) VALUES(1,0,1796577445.0,10,2,0)",
            [],
        )
        .unwrap();
        let d = deaths(&db, &["/rec".to_string()], "").unwrap();
        assert_eq!(d.deaths.len(), 1);
        assert_eq!(d.deaths[0].dead_seconds, Some(5.0));
        assert_eq!(d.deaths[0].revived_at, Some(1796577445.0));
        let asx = &d.deaths[0].assists;
        assert_eq!(asx.len(), 2, "{asx:?}");
        assert_eq!(asx[0].attacker, 30);
        assert_eq!(asx[0].damage, 2000);
        assert_eq!(asx[0].hits, 2);
        assert!((asx[0].last - 1.0).abs() < 1e-6);
        assert_eq!(asx[1].attacker, 40);
        assert_eq!(asx[1].damage, 300);
        let p30 = d.players.iter().find(|p| p.id == 30).unwrap();
        assert_eq!((p30.assists, p30.kills, p30.deaths), (1, 0, 0));
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn same_machine_track_detects_wid_duplicates() {
        let a = [
            [100.0, 0.0, 0.0],
            [110.0, 10.0, 10.0],
            [120.0, 20.0, 20.0],
            [130.0, 30.0, 30.0],
        ];
        // Тот же объект под другим WID: чуть другие времена и точки рядом.
        let b = [
            [101.0, 2.0, 1.0],
            [111.0, 12.0, 11.0],
            [121.0, 22.0, 21.0],
            [131.0, 32.0, 31.0],
        ];
        assert!(same_machine_track(&a, &b));
        // Далеко по карте.
        let far = [
            [101.0, 900.0, 900.0],
            [111.0, 910.0, 910.0],
            [121.0, 920.0, 920.0],
        ];
        assert!(!same_machine_track(&a, &far));
        // Другое время.
        let later = [
            [500.0, 0.0, 0.0],
            [510.0, 1.0, 1.0],
            [520.0, 2.0, 2.0],
        ];
        assert!(!same_machine_track(&a, &later));
    }

    #[test]
    fn pets_are_separate_actors_with_own_damage_and_taunt() {
        let dir = std::env::temp_dir().join(format!(
            "pw-warden-pets-{}-{}",
            std::process::id(),
            crate::now_uniq()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open_at(&dir.join("test.db")).unwrap();
        let c = db.connection();
        c.execute(
            "INSERT INTO sessions(id,path,started_at) VALUES(1,'/rec',1796577430)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guilds(id,name) VALUES(5,'Eternals'),(6,'Aura')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO characters(id,nickname,class,guild_id) VALUES
             (10,'Нaглocть','Друид',5),(30,'Враг','Маг',6)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO guild_membership(character_id,guild_id,post,session_id,seen_at) VALUES
             (10,5,'',1,''),(30,6,'',1,'')",
            [],
        )
        .unwrap();
        let pet: u32 = 670040932;
        c.execute(
            "INSERT INTO pets(session_id,wid,owner_id,owner_nick,kind,template,pet_name,skills)
             VALUES(1,?1,10,'Нaглocть','Великий Баобао',37899,'I''mNIT','Автоатака; Провокация')",
            params![pet as i64],
        )
        .unwrap();
        c.execute(
            "INSERT INTO skill_names(id,name,status,priority) VALUES (2116,'Провокация','точно',3)",
            [],
        )
        .unwrap();
        let mob: u32 = 0x8000_0000 | 12345;
        for i in 0..20 {
            c.execute(
                "INSERT INTO damage_hits(session_id,\"offset\",time,attacker,target,skill,damage,stream,owner)
                 VALUES(1,?1,?2,10,?3,1001,100000,0,NULL)",
                params![100 + i, 1796577440.0 + i as f64, mob as i64],
            )
            .unwrap();
        }
        c.execute(
            &format!(
                "INSERT INTO damage_hits(session_id,\"offset\",time,attacker,target,skill,damage,stream,owner) VALUES
                 (1,300,1796577445.0,{pet},{mob},2116,400,0,10),
                 (1,301,1796577446.0,{pet},{mob},0,300,0,10),
                 (1,302,1796577448.0,{pet},30,0,500,0,10)"
            ),
            [],
        )
        .unwrap();
        c.execute(
            &format!(
                "INSERT INTO effect_events(session_id,\"offset\",time,source,target,skill,source_owner,target_owner,stream) VALUES
                 (1,400,1796577447.0,{pet},30,2116,10,NULL,0)"
            ),
            [],
        )
        .unwrap();
        let r = build(&db, "/rec").unwrap();
        let d = &r.events[0].dragons[0];
        let pet_row = d
            .all_players
            .iter()
            .find(|p| p.id == pet)
            .expect("питомец отдельной строкой");
        assert_eq!(pet_row.nick, "Великий Баобао (Нaглocть)");
        assert_eq!(pet_row.class, "Питомец");
        assert_eq!(pet_row.clan, "Eternals");
        assert_eq!(pet_row.damage, 700);
        assert!(pet_row.skills.contains("Провокация") || pet_row.skills.contains("Автоатака"));
        let owner_row = d.all_players.iter().find(|p| p.id == 10).unwrap();
        assert_eq!(owner_row.damage, 2_000_000);
        let taunt = d
            .controls
            .iter()
            .find(|x| x.source == pet && x.skill == 2116)
            .expect("провокация питомца в контроле");
        assert_eq!(taunt.source_nick, "Великий Баобао (Нaглocть)");
        assert_eq!(taunt.skill_name, "Провокация");
        let pm = players(&db, "/rec", "").unwrap();
        let pet_p = pm.players.iter().find(|p| p.id == pet).unwrap();
        assert_eq!(pet_p.nick, "Великий Баобао (Нaглocть)");
        assert_eq!(pet_p.damage_out, 500);
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

}
