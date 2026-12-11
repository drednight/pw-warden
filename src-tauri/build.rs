use std::path::Path;

fn main() {
    // В CI gvg_report.exe не хранится в git, а Tauri проверяет существование
    // ресурса ещё на этапе build script. Для тестов и обычной сборки хватает
    // пустой заглушки; релизный workflow собирает настоящий exe до cargo build.
    if std::env::var_os("CI").is_some() {
        let exe = Path::new("resources/gvg_report.exe");
        if !exe.exists() {
            let _ = std::fs::create_dir_all("resources");
            let _ = std::fs::write(exe, b"");
        }
    }
    tauri_build::build()
}
