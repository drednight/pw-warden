//! Инкрементальный разбор потоков: дочитываем только новые пакеты.
//!
//! Идея: при расшифровке pcap дописывается в конец, а расшифрованные потоки
//! тоже только растут. Значит можно запомнить смещение после последнего
//! разобранного пакета и в следующий раз прогнать извлекатели только по
//! новым пакетам, дописав их строки в существующие CSV. Полностью
//! перечитываются только позиции (прореживание зависит от предыстории) и
//! служебные отчёты.
//!
//! Контекст, который нужен новым пакетам, берётся из контрольной точки:
//! владельцы призывов и база времени чата. Названия гильдий читаются из
//! уже готовой таблицы `guilds.csv`.
//!
//! Безопасность: точка хранит размеры всех выходных файлов. Если прошлый
//! разбор оборвался на середине, файлы откатываются к этим размерам, а
//! перезаписываемые файлы (позиции, отчёт) просто строятся заново. Любое
//! несовпадение потоков или версии парсера ведёт к обычному полному разбору.

use std::collections::{BTreeMap, BTreeSet};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use super::frame::{self, Pkt};
use super::{chat, damage, deaths, effects, heals, observer_context, positions, spawns, structures, tables};
use super::{coverage_of, write_casts, write_chat, write_coverage, write_damage, write_deaths, write_effects, write_heals, write_machine_binds, write_machine_controls, write_positions, write_report, write_revivals, write_structure_attacks, write_structure_hp, write_structure_targets, write_structures, ParseReport, PARSER_VERSION};

/// Имя файла контрольной точки в папке записи.
pub(crate) const FILE: &str = "разбор_чекпоинт.json";
const VERSION: u32 = 1;

/// Перезаписываемые целиком файлы: их нельзя «обрезать по размеру», они
/// просто строятся заново при следующем разборе.
const REWRITTEN: [&str; 10] = [
    "positions.csv",
    "покрытие.csv",
    "разбор.json",
    "skill_casts.csv",
    "structures.csv",
    "structure_attacks.csv",
    "structure_hp.csv",
    "structure_targets.csv",
    "machine_binds.csv",
    "machine_controls.csv",
];

#[derive(Clone, Serialize, Deserialize)]
struct StreamMark {
    /// Длина потока на момент сохранения точки.
    len: u64,
    /// Отпечаток начала потока.
    head: u64,
    /// Отпечаток 64 байт перед разобранным смещением.
    tail: u64,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Checkpoint {
    version: u32,
    parser_version: String,
    /// Поток (`s2c`/`c2s`) -> отпечаток уже разобранной части.
    streams: BTreeMap<String, StreamMark>,
    /// Поток -> смещение после последнего разобранного пакета.
    offsets: BTreeMap<String, usize>,
    /// Владельцы призывов на конец прошлого разбора.
    spawn_owners: BTreeMap<u32, u32>,
    /// База относительного времени чата.
    base_ts: f64,
    /// Размеры выходных файлов после успешного разбора.
    outputs: BTreeMap<String, u64>,
}

fn fnv(bytes: &[u8]) -> u64 {
    crate::fnv64(bytes)
}

fn mark(bytes: &[u8], offset: usize) -> StreamMark {
    let offset = offset.min(bytes.len());
    let span = offset.min(64);
    StreamMark {
        len: bytes.len() as u64,
        head: fnv(&bytes[..span]),
        tail: fnv(&bytes[offset - span..offset]),
    }
}

fn mark_matches(bytes: &[u8], m: &StreamMark, offset: usize) -> bool {
    if (bytes.len() as u64) < m.len || offset > bytes.len() {
        return false;
    }
    let span = offset.min(64);
    fnv(&bytes[..span]) == m.head && fnv(&bytes[offset - span..offset]) == m.tail
}

/// Смещение после последнего разобранного пакета.
fn last_end(packets: &[Pkt]) -> usize {
    packets
        .iter()
        .map(|p| p.body + p.len)
        .max()
        .unwrap_or(0)
}

/// Чистая граница: дальше только неполный пакет или конец потока.
fn clean_boundary(bytes: &[u8], offset: usize) -> bool {
    if offset >= bytes.len() {
        return true;
    }
    matches!(
        pwcap::protocol::next_frame(bytes, offset),
        pwcap::protocol::Frame::Need
    )
}

/// Загрузить точку, если потоки и версия парсера совпадают.
pub(crate) fn load(session_dir: &Path, s2c: &[u8], c2s: &[u8]) -> Option<Checkpoint> {
    let text = std::fs::read_to_string(session_dir.join(FILE)).ok()?;
    let cp: Checkpoint = serde_json::from_str(&text).ok()?;
    if cp.version != VERSION || cp.parser_version != PARSER_VERSION {
        return None;
    }
    for (name, bytes) in [("s2c", s2c), ("c2s", c2s)] {
        let m = cp.streams.get(name)?;
        let off = *cp.offsets.get(name)?;
        if !mark_matches(bytes, m, off) {
            return None;
        }
    }
    // Выходные файлы не должны быть короче сохранённых или пропасть.
    for (rel, size) in &cp.outputs {
        let cur = std::fs::metadata(session_dir.join(rel)).map(|m| m.len()).unwrap_or(0);
        if cur < *size {
            return None;
        }
    }
    Some(cp)
}

pub(crate) fn clear(session_dir: &Path) {
    let _ = std::fs::remove_file(session_dir.join(FILE));
}

fn tmp_name(session_dir: &Path) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    session_dir.join(format!(
        ".parse-tmp-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ))
}

/// Все файлы, которые пишет разбор (для контрольной точки и отката).
fn output_files(session_dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(session_dir) {
        for e in rd.flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().into_owned();
            if p.is_file() && (name.ends_with(".csv") || name == "разбор.json") {
                out.push(p);
            }
        }
    }
    if let Ok(rd) = std::fs::read_dir(session_dir.join("таблицы")) {
        for e in rd.flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().into_owned();
            if p.is_file() && (name.ends_with(".csv") || name.ends_with(".provenance.jsonl")) {
                out.push(p);
            }
        }
    }
    out.sort();
    out
}

fn rel(session_dir: &Path, path: &Path) -> String {
    path.strip_prefix(session_dir)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// Откатить дописанные файлы к сохранённым размерам и убрать лишние.
///
/// Перезаписываемые файлы не трогаем: следующий разбор построит их заново.
pub(super) fn prepare_outputs(session_dir: &Path, cp: &Checkpoint) -> Result<(), String> {
    for path in output_files(session_dir) {
        let name = rel(session_dir, &path);
        match cp.outputs.get(&name) {
            Some(size) => {
                let short = name.rsplit('/').next().unwrap_or("");
                // Перезаписываемые файлы (позиции, отчёт, таблицы) строятся заново.
                if REWRITTEN.contains(&short) || name.starts_with("таблицы/") {
                    continue;
                }
                let cur = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                if cur > *size {
                    let f = std::fs::OpenOptions::new()
                        .write(true)
                        .open(&path)
                        .map_err(|e| format!("{}: {e}", path.display()))?;
                    f.set_len(*size).map_err(|e| e.to_string())?;
                }
            }
            None => {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
    Ok(())
}

/// Дописать в файл строки из временного файла (заголовок не дублируется).
fn append_body(dst: &Path, src: &Path) -> Result<(), String> {
    append_body_filtered(dst, src, false)
}

/// Последнее смещение в первой колонке и строки на этом смещении.
fn last_offset_rows(path: &Path) -> (Option<u64>, BTreeSet<String>) {
    let mut last: Option<u64> = None;
    let mut rows = BTreeSet::new();
    if let Ok(text) = std::fs::read_to_string(path) {
        for line in text.lines().skip(1) {
            if line.trim().is_empty() {
                continue;
            }
            let Some(off) = line
                .split(';')
                .next()
                .and_then(|x| x.trim().parse::<u64>().ok())
            else {
                continue;
            };
            match last {
                Some(l) if off < l => {}
                Some(l) if off == l => {
                    rows.insert(line.to_string());
                }
                _ => {
                    last = Some(off);
                    rows.clear();
                    rows.insert(line.to_string());
                }
            }
        }
    }
    (last, rows)
}

/// Дописать строки, отбросив уже записанные (по смещению в первой колонке).
/// Нужно для извлекателей, которые сканируют весь буфер, а не только новые пакеты.
fn append_body_filtered(dst: &Path, src: &Path, dedupe: bool) -> Result<(), String> {
    if !src.is_file() {
        return Ok(());
    }
    let text = std::fs::read_to_string(src).map_err(|e| e.to_string())?;
    let body = text.trim_start_matches('\u{feff}');
    let mut lines = body.lines();
    let _header = lines.next();
    let rest: Vec<&str> = lines.filter(|l| !l.is_empty()).collect();
    if rest.is_empty() {
        return Ok(());
    }
    let (last, mut seen) = if dedupe {
        last_offset_rows(dst)
    } else {
        (None, BTreeSet::new())
    };
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dst)
        .map_err(|e| format!("{}: {e}", dst.display()))?;
    if f.metadata().map(|m| m.len()).unwrap_or(0) == 0 {
        f.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        return Ok(());
    }
    for line in rest {
        if let Some(last) = last {
            let off = line
                .split(';')
                .next()
                .and_then(|x| x.trim().parse::<u64>().ok());
            if let Some(off) = off {
                if off < last {
                    continue;
                }
                if off == last {
                    if seen.contains(line) {
                        continue;
                    }
                    seen.insert(line.to_string());
                }
            }
        }
        f.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
        f.write_all(b"\n").map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Число строк данных в CSV (без заголовка).
fn csv_rows(path: &Path) -> usize {
    std::fs::read_to_string(path)
        .map(|t| t.lines().filter(|l| !l.trim().is_empty()).count().saturating_sub(1))
        .unwrap_or(0)
}

/// Отчёт по готовым файлам и полному кадровому сканированию.
fn build_report(
    session_dir: &Path,
    s2c_scan: &frame::Scan,
    s2c_packets: &[Pkt],
    c2s_scan: &frame::Scan,
    c2s_packets: &[Pkt],
) -> ParseReport {
    let mut report = ParseReport {
        parser_version: PARSER_VERSION.to_string(),
        s2c: coverage_of(s2c_scan, s2c_packets),
        c2s: coverage_of(c2s_scan, c2s_packets),
        gaps: s2c_scan.gaps.len() + c2s_scan.gaps.len(),
        chat: csv_rows(&session_dir.join("чат_весь.csv")),
        damage: csv_rows(&session_dir.join("damage.csv")),
        casts: csv_rows(&session_dir.join("skill_casts.csv")),
        effects: csv_rows(&session_dir.join("effect_events.csv")),
        deaths: csv_rows(&session_dir.join("deaths.csv")),
        revivals: csv_rows(&session_dir.join("возрождения.csv")),
        positions: csv_rows(&session_dir.join("positions.csv")),
        structures: csv_rows(&session_dir.join("structures.csv")),
        structure_attacks: csv_rows(&session_dir.join("structure_attacks.csv")),
        structure_hp: csv_rows(&session_dir.join("structure_hp.csv")),
        structure_targets: csv_rows(&session_dir.join("structure_targets.csv")),
        machine_binds: csv_rows(&session_dir.join("machine_binds.csv")),
        machine_controls: csv_rows(&session_dir.join("machine_controls.csv")),
        ..Default::default()
    };
    if let Ok(rd) = std::fs::read_dir(session_dir.join("таблицы")) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if let Some(stem) = name.strip_suffix(".csv") {
                report
                    .tables
                    .insert(stem.to_string(), csv_rows(&e.path()));
            }
        }
    }
    report.tables.retain(|_, n| *n > 0);
    report
}

/// Записать новый фрагмент во временный файл и дописать его к основному.
fn append_written(
    dst: &Path,
    tmp: &Path,
    write: impl Fn(&Path) -> Result<(), String>,
) -> Result<(), String> {
    write(tmp)?;
    append_body(dst, tmp)?;
    let _ = std::fs::remove_file(tmp);
    Ok(())
}

/// Как `append_written`, но без повторов уже записанных смещений.
fn append_written_after(
    dst: &Path,
    tmp: &Path,
    write: impl Fn(&Path) -> Result<(), String>,
) -> Result<(), String> {
    write(tmp)?;
    append_body_filtered(dst, tmp, true)?;
    let _ = std::fs::remove_file(tmp);
    Ok(())
}

/// Запустить инкрементальный разбор поверх контрольной точки.
#[allow(clippy::too_many_arguments)]
pub(super) fn run(
    session_dir: &Path,
    s2c: &[u8],
    c2s: &[u8],
    s2c_scan: &frame::Scan,
    s2c_packets: &[Pkt],
    c2s_scan: &frame::Scan,
    c2s_packets: &[Pkt],
    cp: &Checkpoint,
) -> Result<ParseReport, String> {
    prepare_outputs(session_dir, cp)?;
    let s2c_off = *cp.offsets.get("s2c").unwrap_or(&0);
    let new_s2c: Vec<Pkt> = s2c_packets
        .iter()
        .copied()
        .filter(|p| p.offset >= s2c_off)
        .collect();

    // Таблицы собираются из всего потока: внутри таблиц есть агрегация
    // (счётчики повторов по паре id+гильдия), которую нельзя слить по строке.
    let tables_dir = session_dir.join("таблицы");
    std::fs::create_dir_all(&tables_dir).map_err(|e| e.to_string())?;
    super::clear_old_tables(&tables_dir);
    let mut fresh_tables = tables::extract(s2c_packets, s2c);
    fresh_tables.extend(super::containers::tables(s2c, s2c_packets));
    let owner_names = super::owner_nicknames(&fresh_tables);
    fresh_tables.sort_by(|a, b| a.name.cmp(b.name));
    for table in &mut fresh_tables {
        if table.is_empty() {
            continue;
        }
        let path = tables_dir.join(format!("{}.csv", table.name));
        table.write_csv(&path)?;
        table.write_provenance(&tables_dir.join(format!("{}.provenance.jsonl", table.name)))?;
    }

    // Владельцы призывов: старые из точки + новые.
    let mut owners = cp.spawn_owners.clone();
    for sp in spawns::extract(s2c, &new_s2c) {
        owners.insert(sp.wid & 0x7FFF_FFFF, sp.owner);
    }
    let owners_hash: std::collections::HashMap<u32, u32> =
        owners.iter().map(|(k, v)| (*k, *v)).collect();

    let base_ts = s2c_packets
        .iter()
        .filter_map(|p| p.ts)
        .fold(cp.base_ts, f64::min);

    let tmp = tmp_name(session_dir);
    let chat_lines = chat::extract(s2c, &new_s2c);
    append_written(&session_dir.join("чат_весь.csv"), &tmp, |p| {
        write_chat(p, &chat_lines, base_ts)
    })?;

    let (is_arena, observer) = observer_context(s2c, s2c_packets);
    let mut damage_hits = damage::extract_all(s2c, &new_s2c);
    if !is_arena && observer != 0 {
        damage_hits.extend(damage::extract_observer(s2c, &new_s2c, observer));
        damage_hits.sort_by_key(|h| h.offset);
    }
    for h in &mut damage_hits {
        if let Some(attacker) = h.attacker {
            if let Some(&owner) = owners.get(&attacker) {
                h.owner = Some(owner);
            }
        }
    }
    append_written_after(&session_dir.join("damage.csv"), &tmp, |p| {
        write_damage(p, &damage_hits)
    })?;
    append_written_after(&session_dir.join("heal_events.csv"), &tmp, |p| {
        write_heals(p, &heals::extract(s2c, &new_s2c), &owners_hash)
    })?;
    append_written_after(&session_dir.join("effect_events.csv"), &tmp, |p| {
        write_effects(p, &effects::extract(s2c, &new_s2c), &owners_hash)
    })?;
    append_written_after(&session_dir.join("deaths.csv"), &tmp, |p| {
        write_deaths(p, &deaths::extract(s2c, &new_s2c))
    })?;
    append_written_after(&session_dir.join("возрождения.csv"), &tmp, |p| {
        write_revivals(p, &deaths::extract_revivals(s2c, &new_s2c))
    })?;

    // Эти извлекатели сканируют весь буфер маркеров, а не список пакетов:
    // дешевле честно пересобрать их целиком, чем ловить повторы на стыке.
    let full_casts = super::casts::extract(s2c, s2c_packets);
    write_casts(
        &session_dir.join("skill_casts.csv"),
        &full_casts,
        &owners_hash,
    )?;
    write_structures(
        &session_dir.join("structures.csv"),
        &structures::extract(s2c, s2c_packets),
    )?;
    write_structure_attacks(
        &session_dir.join("structure_attacks.csv"),
        &structures::extract_attacks(s2c, s2c_packets),
    )?;
    write_structure_hp(
        &session_dir.join("structure_hp.csv"),
        &structures::extract_hp(s2c, s2c_packets),
    )?;
    write_structure_targets(
        &session_dir.join("structure_targets.csv"),
        &structures::extract_targets(s2c, s2c_packets),
    )?;
    write_machine_binds(
        &session_dir.join("machine_binds.csv"),
        &structures::extract_machine_binds(s2c, s2c_packets),
    )?;
    write_machine_controls(
        &session_dir.join("machine_controls.csv"),
        &structures::extract_controls(s2c, s2c_packets),
    )?;

    // Позиции зависят от предыстории прореживания: пересобираем целиком.
    let position_points = positions::extract(s2c, s2c_packets);
    write_positions(&session_dir.join("positions.csv"), &position_points)?;

    // Таблица питомцев строится по полному потоку: владелец мог быть виден
    // в старых пакетах, а навык — в новых.
    let spawn_records = spawns::extract(s2c, s2c_packets);
    let pet_damage = damage::extract_all(s2c, s2c_packets);
    let pet_heals = heals::extract(s2c, s2c_packets);
    let pet_effects = effects::extract(s2c, s2c_packets);
    let pets = super::build_pets_table(
        &spawn_records,
        &pet_damage,
        &pet_heals,
        &full_casts,
        &pet_effects,
        &owner_names,
    );
    let pets_csv = tables_dir.join("питомцы.csv");
    let pets_prov = tables_dir.join("питомцы.provenance.jsonl");
    if pets.is_empty() {
        let _ = std::fs::remove_file(&pets_csv);
        let _ = std::fs::remove_file(&pets_prov);
    } else {
        pets.write_csv(&pets_csv)?;
        pets.write_provenance(&pets_prov)?;
    }

    let report = build_report(session_dir, s2c_scan, s2c_packets, c2s_scan, c2s_packets);
    write_coverage(&session_dir.join("покрытие.csv"), &report.s2c, &report.c2s)?;
    write_report(&session_dir.join("разбор.json"), &report)?;

    save(
        session_dir,
        s2c,
        c2s,
        s2c_packets,
        c2s_packets,
        &owners,
        base_ts,
    );
    Ok(report)
}

/// Сохранить точку продолжения после успешного разбора.
pub(super) fn save(
    session_dir: &Path,
    s2c: &[u8],
    c2s: &[u8],
    s2c_packets: &[Pkt],
    c2s_packets: &[Pkt],
    spawn_owners: &BTreeMap<u32, u32>,
    base_ts: f64,
) {
    // Временные каталоги соединений при объединении записей живут один разбор.
    if session_dir
        .file_name()
        .map(|n| n.to_string_lossy().starts_with(".conn"))
        .unwrap_or(false)
    {
        return;
    }
    let s2c_off = last_end(s2c_packets);
    let c2s_off = last_end(c2s_packets);
    if !clean_boundary(s2c, s2c_off) || !clean_boundary(c2s, c2s_off) {
        clear(session_dir);
        return;
    }
    let mut streams = BTreeMap::new();
    streams.insert("s2c".to_string(), mark(s2c, s2c_off));
    streams.insert("c2s".to_string(), mark(c2s, c2s_off));
    let mut offsets = BTreeMap::new();
    offsets.insert("s2c".to_string(), s2c_off);
    offsets.insert("c2s".to_string(), c2s_off);
    let outputs: BTreeMap<String, u64> = output_files(session_dir)
        .into_iter()
        .filter_map(|p| {
            std::fs::metadata(&p)
                .ok()
                .map(|m| (rel(session_dir, &p), m.len()))
        })
        .collect();
    let cp = Checkpoint {
        version: VERSION,
        parser_version: PARSER_VERSION.to_string(),
        streams,
        offsets,
        spawn_owners: spawn_owners.clone(),
        base_ts,
        outputs,
    };
    if let Ok(text) = serde_json::to_string(&cp) {
        let _ = std::fs::write(session_dir.join(FILE), text);
    }
}
