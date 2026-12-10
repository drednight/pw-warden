// В релизе прячем консольное окно.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    pw_warden_lib::run()
}
