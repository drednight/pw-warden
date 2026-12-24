import type { PageResult } from "../types";
import {
  dbBackup,
  dbPruneBackups,
  dbStats,
  importLegacy,
  settingsGet,
  settingsSave,
  wardenServerConfigGet,
  wardenServerConfigSet,
  wardenServerGenerateKey,
  wardenServerImport
} from "../api";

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
      <div class="card"><div class="hd"><span class="t">Профиль</span></div><div class="bd">
        <div class="field"><label>Мой ник в игре</label>
          <input id="my-nick" placeholder="как в чате, например GeroStraz" />
          <div class="muted" style="font-size:11px">По нему подсвечиваются свои сообщения в чате.</div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;margin-top:8px">
          <button class="btn pri" id="save-profile">Сохранить</button>
          <span class="muted" id="profile-log" style="font-size:12px"></span>
        </div>
      </div></div>
      <div class="card"><div class="hd"><span class="t">Карта ГВГ</span></div><div class="bd">
        <div class="field"><label>Скрывать стоящих с карты через, сек</label>
          <input id="map-stand-sec" type="number" min="5" max="3600" step="5" placeholder="60" />
          <div class="muted" style="font-size:11px">Игрок, который стоит на месте дольше этого времени, исчезает с карты вместе с ником. По умолчанию 60 секунд.</div>
        </div>
        <label style="display:flex;align-items:center;gap:6px;margin-top:8px;font-size:12px;cursor:pointer">
          <input id="map-towers" type="checkbox" checked />
          Показывать башни и кристаллы на карте
        </label>
        <div style="display:flex;gap:8px;align-items:center;margin-top:8px">
          <button class="btn pri" id="save-map">Сохранить</button>
          <span class="muted" id="map-settings-log" style="font-size:12px"></span>
        </div>
      </div></div>
      <div class="card"><div class="hd"><span class="t">Пути и данные</span></div><div class="bd">
        <div class="kv">
          <span class="k">Мои записи</span><span class="v">Данные\\Записи\\Мои</span>
          <span class="k">Присланные</span><span class="v">Данные\\Записи\\Присланные</span>
          <span class="k">Таблицы</span><span class="v">Данные\\Записи\\Мои\\&lt;дата&gt;\\таблицы</span>
          <span class="k">Ключи</span><span class="v">Данные\\ключи\\keys.txt</span>
          <span class="k">База</span><span class="v">Данные\\pwwarden.db</span>
          <span class="k">PWtool</span><span class="v">только импорт, чтение</span>
        </div>
        <div style="display:flex;gap:8px;margin-top:10px;align-items:center;flex-wrap:wrap">
          <button class="btn" id="import-legacy">Импортировать PWtool…</button>
          <button class="btn" id="db-stats">Сводка базы</button>
          <button class="btn" id="db-backup">Снимок базы</button>
          <button class="btn" id="db-prune-backups" title="Оставить 5 самых свежих снимков базы, остальные удалить">Почистить бэкапы</button>
          <span class="muted" id="legacy-log" style="font-size:12px">ключи и CSV-база, если своих файлов ещё нет</span>
        </div>
      </div></div>
      <div class="card"><div class="hd"><span class="t">Сервер приёма Warden</span></div><div class="bd">
        <div class="muted" style="font-size:12px;margin-bottom:8px">Записи с других ПК приходят сюда зашифрованными. Укажите адрес сервера приёма, админ-токен и ключ расшифровки — PW Warden скачает новые записи, расшифрует их и добавит в базу. Публичный ключ передайте на сервер приёма в переменную <code>OWNER_PUBLIC_KEY</code>.</div>
        <div class="field"><label>Адрес сервера приёма</label><input id="ws-url" placeholder="https://warden.example или http://127.0.0.1:8790" /></div>
        <div class="field"><label>Админ-токен сервера</label><input id="ws-token" type="password" placeholder="ADMIN_TOKEN" /></div>
        <div class="field"><label>Приватный ключ расшифровки (age)</label>
          <input id="ws-key" type="password" placeholder="AGE-SECRET-KEY-1..." />
          <div class="muted" style="font-size:11px">Хранится локально в настройках. Не передавайте его другим.</div>
        </div>
        <div class="field"><label>Публичный ключ для сервера</label>
          <input id="ws-public" readonly placeholder="создайте или сохраните ключ" />
        </div>
        <div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap">
          <button class="btn pri" id="ws-save">Сохранить</button>
          <button class="btn" id="ws-gen">Создать ключ</button>
          <button class="btn" id="ws-import">Загрузить записи с сервера</button>
          <span class="muted" id="ws-log" style="font-size:12px"></span>
        </div>
      </div></div>
      <div class="card"><div class="hd"><span class="t">О программе</span></div><div class="bd muted">
        PW Warden ${__APP_VERSION__} · разбор сетевого обмена Perfect World, таблицы, гильдии и бои.
        Логика на Rust (Tauri), интерфейс на TypeScript.
      </div></div>`,
    mount: (root) => {
      const log = root.querySelector<HTMLElement>("#legacy-log");
      const show = (s: string) => {
        if (log) log.textContent = s;
      };
      const nick = root.querySelector<HTMLInputElement>("#my-nick");
      const profileLog = root.querySelector<HTMLElement>("#profile-log");
      const standInput = root.querySelector<HTMLInputElement>("#map-stand-sec");
      const towersInput = root.querySelector<HTMLInputElement>("#map-towers");
      const mapLog = root.querySelector<HTMLElement>("#map-settings-log");
      let autoDecode = true;
      let mapStandSec = 60;
      void settingsGet().then((s) => {
        if (nick) nick.value = s.my_nick;
        autoDecode = s.auto_decode;
        mapStandSec = s.map_stand_sec ?? 60;
        if (standInput) standInput.value = String(mapStandSec);
        if (towersInput) towersInput.checked = s.map_towers !== false;
      });
      const wsUrl = root.querySelector<HTMLInputElement>("#ws-url");
      const wsToken = root.querySelector<HTMLInputElement>("#ws-token");
      const wsKey = root.querySelector<HTMLInputElement>("#ws-key");
      const wsPublic = root.querySelector<HTMLInputElement>("#ws-public");
      const wsLog = root.querySelector<HTMLElement>("#ws-log");
      const wsShow = (s: string) => {
        if (wsLog) wsLog.textContent = s;
      };
      void wardenServerConfigGet()
        .then((c) => {
          if (wsUrl) wsUrl.value = c.url || "";
          if (wsToken) wsToken.value = c.adminToken || "";
          if (wsKey) wsKey.value = c.ageKey || "";
          if (wsPublic) wsPublic.value = c.publicKey || "";
        })
        .catch((e) => wsShow(String(e)));
      root.querySelector("#ws-save")?.addEventListener("click", async () => {
        wsShow("сохраняю…");
        try {
          const c = await wardenServerConfigSet(wsUrl?.value || "", wsToken?.value || "", wsKey?.value || "");
          if (wsPublic) wsPublic.value = c.publicKey || "";
          wsShow("сохранено");
        } catch (e) {
          wsShow(String(e));
        }
      });
      root.querySelector("#ws-gen")?.addEventListener("click", async () => {
        if (!confirm("Создать новый ключ шифрования? Старый приватный ключ будет заменён.")) return;
        wsShow("создаю ключ…");
        try {
          const c = await wardenServerGenerateKey();
          if (wsKey) wsKey.value = c.ageKey || "";
          if (wsPublic) wsPublic.value = c.publicKey || "";
          wsShow("ключ создан; публичный ключ скопируйте в OWNER_PUBLIC_KEY на сервере");
        } catch (e) {
          wsShow(String(e));
        }
      });
      root.querySelector("#ws-import")?.addEventListener("click", async () => {
        wsShow("проверяю сервер приёма…");
        try {
          wsShow(await wardenServerImport());
        } catch (e) {
          wsShow(String(e));
        }
      });
      const saveAll = async (out: HTMLElement | null) => {
        const sec = Math.max(5, Math.min(3600, Math.round(Number(standInput?.value) || mapStandSec)));
        mapStandSec = sec;
        if (standInput) standInput.value = String(sec);
        try {
          await settingsSave(nick?.value.trim() ?? "", autoDecode, mapStandSec, towersInput?.checked !== false);
          if (out) out.textContent = "сохранено";
        } catch (e) {
          if (out) out.textContent = String(e);
        }
      };
      root.querySelector("#save-profile")?.addEventListener("click", () => void saveAll(profileLog));
      root.querySelector("#save-map")?.addEventListener("click", () => void saveAll(mapLog));
      root.querySelector("#import-legacy")?.addEventListener("click", async () => {
        show("импорт…");
        try {
          show(await importLegacy());
        } catch (e) {
          show(String(e));
        }
      });
      root.querySelector("#db-stats")?.addEventListener("click", async () => {
        show("читаю базу…");
        try {
          show(await dbStats());
        } catch (e) {
          show(String(e));
        }
      });
      root.querySelector("#db-backup")?.addEventListener("click", async () => {
        show("делаю снимок…");
        try {
          show("снимок: " + (await dbBackup()));
        } catch (e) {
          show(String(e));
        }
      });
      root.querySelector("#db-prune-backups")?.addEventListener("click", async () => {
        if (!confirm("Удалить старые снимки базы?\n\nОстанутся 5 самых свежих. Сама база и записи не затрагиваются.")) return;
        show("чищу бэкапы…");
        try {
          show(await dbPruneBackups(5));
        } catch (e) {
          show(String(e));
        }
      });
    },
  };
}
