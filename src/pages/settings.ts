import type { PageResult } from "../types";

export function renderSettings(): PageResult {
  return {
    html: `
      <div class="title-row"><h1>Настройки</h1><span class="sub">окно, таблицы и пути · сохраняется сразу</span></div>
      <div class="card"><div class="hd"><span class="t">Окно и трей</span><span class="right"><span class="chip good">сохранено</span></span></div><div class="bd">
        <div class="field"><label>Закрытие окна</label><select><option>Свернуть в трей</option><option>Завершить программу</option></select></div>
        <div class="field"><label>Горячая клавиша возврата</label><input value="Ctrl+Alt+P" /></div>
      </div></div>
      <div class="card"><div class="hd"><span class="t">Таблицы</span></div><div class="bd">
        <div class="field"><label>Плотность по умолчанию</label><select><option>Обычная</option><option>Плотная</option></select></div>
        <div class="field"><label>Перенос длинных значений</label><select><option>Выключен</option><option>Включён</option></select></div>
      </div></div>
      <div class="card"><div class="hd"><span class="t">Пути и данные</span></div><div class="bd">
        <div class="kv">
          <span class="k">Записи</span><span class="v">PWtool\\Записи</span>
          <span class="k">Таблицы</span><span class="v">PWtool\\Таблицы</span>
          <span class="k">Отчёты</span><span class="v">PWtool\\Отчёты</span>
          <span class="k">База</span><span class="v">PWtool\\База\\pwtool.db</span>
        </div>
      </div></div>
      <div class="card"><div class="hd"><span class="t">О программе</span></div><div class="bd muted">
        PW Warden 0.1 · разбор сетевого обмена Perfect World, таблицы, гильдии и бои.
        Логика на Rust (Tauri), интерфейс на TypeScript.
      </div></div>`,
  };
}
