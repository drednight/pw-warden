//! Краткие метаданные навыков из `src/data/skill_meta.json`.
//!
//! JSON собирается скриптом `tools/build_skill_meta.py` из
//! `PWtool/skills/skills.db::skillstr` (описания клиента). Он даёт только
//! эвристические признаки (лечение/очищение/рассеивание/спасение/контроль/
//! бафф/дебафф) и длительность эффекта для таймлайна. Боевой протокол
//! активного списка статусов не содержит — это вспомогательная оценка.

use std::collections::HashMap;
use std::sync::OnceLock;

use serde_json::Value;

const RAW: &str = include_str!("../../../src/data/skill_meta.json");

pub const HEAL: u8 = 1;
pub const CLEANSE: u8 = 2;
pub const DISPEL: u8 = 4;
pub const SAVE: u8 = 8;
pub const CONTROL: u8 = 16;
pub const BUFF: u8 = 32;
pub const DEBUFF: u8 = 64;

#[derive(Clone, Copy, Debug, Default)]
pub struct SkillMeta {
    /// Длительность эффекта по описанию, секунды; 0 — неизвестна.
    pub duration: f64,
    pub flags: u8,
}

fn table() -> &'static HashMap<u32, SkillMeta> {
    static TABLE: OnceLock<HashMap<u32, SkillMeta>> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut out = HashMap::new();
        let Ok(root) = serde_json::from_str::<Value>(RAW) else {
            return out;
        };
        let Some(skills) = root.get("skills").and_then(|v| v.as_object()) else {
            return out;
        };
        for (k, v) in skills {
            let Ok(id) = k.parse::<u32>() else { continue };
            let Some(arr) = v.as_array() else { continue };
            let duration = arr.first().and_then(|x| x.as_f64()).unwrap_or(0.0);
            let flags = arr.get(1).and_then(|x| x.as_u64()).unwrap_or(0) as u8;
            out.insert(id, SkillMeta { duration, flags });
        }
        out
    })
}

pub fn get(skill: u32) -> SkillMeta {
    table().get(&skill).copied().unwrap_or_default()
}

pub fn has(skill: u32, flag: u8) -> bool {
    get(skill).flags & flag != 0
}

pub fn is_heal(skill: u32) -> bool {
    has(skill, HEAL)
}

pub fn duration(skill: u32) -> Option<f64> {
    let d = get(skill).duration;
    (d > 0.0).then_some(d)
}

/// Короткая подпись основного типа эффекта для таблиц и таймлайна.
pub fn kind(skill: u32) -> &'static str {
    let f = get(skill).flags;
    if f & HEAL != 0 {
        "лечение"
    } else if f & CLEANSE != 0 {
        "очищение"
    } else if f & DISPEL != 0 {
        "рассеивание"
    } else if f & SAVE != 0 {
        "спасение"
    } else if f & CONTROL != 0 {
        "контроль"
    } else if f & BUFF != 0 {
        "бафф"
    } else if f & DEBUFF != 0 {
        "дебафф"
    } else {
        "эффект"
    }
}

/// Попадает ли навык в поддержку (лечение/очищение/рассеивание/спасение/контроль).
pub fn support_kind(skill: u32) -> Option<&'static str> {
    let f = get(skill).flags;
    if f & HEAL != 0 {
        Some("лечение")
    } else if f & CLEANSE != 0 {
        Some("очищение")
    } else if f & DISPEL != 0 {
        Some("рассеивание")
    } else if f & SAVE != 0 {
        Some("спасение")
    } else if f & CONTROL != 0 {
        Some("контроль")
    } else {
        None
    }
}

/// Флаги, которые имеет смысл показывать как активный статус на таймлайне.
#[allow(dead_code)]
pub fn persistent_effect(skill: u32) -> bool {
    let f = get(skill).flags;
    f & (BUFF | DEBUFF | SAVE | CONTROL) != 0 && f & (CLEANSE | DISPEL | HEAL) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_skill_meta() {
        assert!(is_heal(4054));
        assert!(has(3568, CLEANSE));
        assert!(has(3754, DISPEL));
        assert!(has(4068, SAVE));
        assert_eq!(kind(4054), "лечение");
        assert_eq!(kind(3568), "очищение");
    }
}
