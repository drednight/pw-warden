/** «Расшифровка»: записи, pcap, ключи, объединение и восстановление. */
import { archiveMergedSources, decodePcap, deleteRecording, deleteRecordingForever, deletedRecordings, deriveKeys, diskStats, dropRecordingPcap, importIncomingFolder, importIncomingRecording, importIncomingZip, importKeys, inTauri, mergePcaps, onDecodeProgress, openFolder, pickFolder, pickFiles, recordingDirs, recordings, recoverKey, removeRecordingDir, restoreRecording, ingestStart, ingestStatus, ingestStop, settingsGet, settingsSave } from "../api";
import type { DecodeProgress } from "../api";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { PageResult, Recording } from "../types";
import { bytes, esc, mskTime, weekLabel, weekStartOf } from "../util";
import { groupRecordingsByDay } from "./rec-groups";

const STAGE_LABEL: Record<DecodeProgress["status"], string> = {
  start: "подготовка",
  keys: "ключи",
  decode: "расшифровка",
  tables: "таблицы",
  db: "база",
  done: "готово",
  cancelled: "остановлено",
  error: "ошибка",
};

/** Отписка от прогресса расшифровки между переходами по страницам. */
let decodeProgressUn: (() => void) | undefined;
/** Отписка от перетаскивания файлов между переходами по страницам. */
let dragDropUn: (() => void) | undefined;

export async function renderDecode(): Promise<PageResult> {
  const recs = await recordings();
  return {
    html: `
      <div class="title-row"><h1>Расшифровка</h1><span class="sub">записи, pcap, ключи, объединение и восстановление</span></div>

      <div class="card"><div class="hd">
        <span class="t">Записи</span>
        <span class="right" style="flex-wrap:wrap;gap:4px">
          <span class="chip" id="rec-count">${recs.length}</span>
          <input id="rec-filter" placeholder="фильтр по имени" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:4px 8px;font-size:12px;width:150px" />
          <select id="rec-status" title="Что показывать" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:4px 6px;font-size:12px">
            <option value="">ждут внимания</option>
            <option value="pending">не расшифрованы</option>
            <option value="pcap">с pcap</option>
            <option value="decoded">расшифрованы</option>
            <option value="all">все</option>
          </select>
          <select id="rec-week" title="Переключение по неделям" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:4px 6px;font-size:12px"></select>
          <button class="btn sm" id="rec-show-all" title="Показать и уже разобранные записи">Все записи</button>
        </span>
      </div>
        <div class="bd">
          <div class="muted" id="rec-summary" style="font-size:12px;margin-bottom:6px"></div>
          <div id="rec-progress" hidden style="margin:0 0 8px">
            <div style="height:6px;background:var(--bg);border:1px solid var(--border);border-radius:4px;overflow:hidden">
              <i id="rec-progress-fill" style="display:block;height:100%;width:0%;background:linear-gradient(90deg,#6ee7d0,#f0ba62);transition:width .2s"></i>
            </div>
            <div id="rec-progress-text" class="muted" style="font-size:11px;margin-top:3px"></div>
          </div>
          <div class="filelist scrolly" id="rec-list"></div>
          <div class="filelist" id="dir-list" style="margin-top:8px"></div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
            <button class="btn sm pri" id="decode-selected" title="Расшифровать отмеченные записи по очереди">Расшифровать выбранные</button>
            <button class="btn sm" id="merge-selected" title="Объединить отмеченные записи с pcap в одну">Объединить выбранные…</button>
            <button class="btn sm" id="pick-visible" title="Отметить все видимые записи с pcap">Выбрать видимые</button>
            <button class="btn sm" id="pick-none">Снять</button>
            <button class="btn sm" id="derive-keys" title="Вывести ключи из рукопожатий в pcap">Найти ключи</button>
            <button class="btn sm" id="add-zip" title="Распаковать ZIP в «Присланные» и сразу расшифровать">Добавить ZIP…</button>
            <button class="btn sm" id="add-dir" title="Скопировать выбранную папку с записями в «Присланные»">Добавить папку…</button>
          </div>
        </div>
      </div>

      <details class="card"><summary style="cursor:pointer;padding:10px 12px;font-weight:600">Приём записей с Recorder <span class="chip" id="ingest-chip" style="margin-left:6px">выключен</span></summary>
        <div class="bd">
          <div class="muted" style="font-size:12px;margin-bottom:8px">Recorder отправляет ZIP на этот адрес: архив распакуется в «Присланные» и расшифруется сам.</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <label class="muted" style="font-size:12px">Порт <input id="ingest-port" type="number" min="1" max="65535" style="width:90px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:4px 6px" /></label>
            <label class="muted" style="font-size:12px">Токен <input id="ingest-token" type="text" placeholder="любой секрет" style="width:180px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:4px 6px" /></label>
            <button class="btn sm pri" id="ingest-start">Запустить</button>
            <button class="btn sm" id="ingest-stop">Остановить</button>
          </div>
          <div class="muted" id="ingest-addr" style="font-size:12px;margin-top:8px">приём выключен</div>
        </div></details>

      <div class="card"><div class="hd"><span class="t">Журнал</span><span class="right"><button class="btn sm" id="log-clear">Очистить</button></span></div>
        <div class="bd"><div class="log" id="dec-log" style="max-height:220px;overflow:auto">готово</div></div></div>

      <details class="card"><summary style="cursor:pointer;padding:10px 12px;font-weight:600">Размер на диске <span class="chip" id="disk-total" style="margin-left:6px">…</span></summary>
        <div class="bd"><div class="tiles" id="disk-stats" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr))"></div>
          <div style="margin-top:8px"><button class="btn sm" id="disk-refresh">Обновить</button></div></div></details>

      <details class="card"><summary style="cursor:pointer;padding:10px 12px;font-weight:600">Корзина <span class="chip" id="trash-count" style="margin-left:6px">0</span></summary>
        <div class="bd"><div class="filelist" id="trash-list"><div class="muted" style="font-size:12px">пусто</div></div></div></details>

      <details class="card"><summary style="cursor:pointer;padding:10px 12px;font-weight:600">Сторонние файлы и ключи</summary><div class="bd">
        <div class="muted" style="font-size:12px;margin-bottom:8px">
          Запись копируется в <code>Данные\\Записи\\Присланные\\&lt;имя записи&gt;</code> вместе с ключами и расшифровкой.
          Ключи также дописываются в общий <code>ключи\\keys.txt</code>, чтобы работали при повторной расшифровке.
          Несколько pcap от разных обзерверов можно склеить в одну запись — дубли соединений отсеиваются при разборе.
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn pri" id="add-pcap" title="Выбрать pcap, затем файл ключей (можно отменить)">Добавить запись и ключи…</button>
          <button class="btn" id="merge-pcap" title="Склеить несколько pcap/pcapng в одну запись для более точной статистики">Объединить pcap…</button>
          <button class="btn" id="add-keys" title="Только дописать ключи в общий файл">Добавить только ключи…</button>
        </div>
        <div id="drop-zone" class="drop-zone" title="pcap/pcapng и ключи .txt">
          <b>Перетащите файлы сюда</b>
          <span>pcap/pcapng (можно несколько) и ключи .txt — объединю в одну запись</span>
        </div>
      </div></details>

      <details class="card"><summary style="cursor:pointer;padding:10px 12px;font-weight:600">Восстановить ключ</summary><div class="bd">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <label class="muted" style="font-size:12px">Запись:</label>
          <select id="recover-target" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px"></select>
          <button class="btn" id="recover">Восстановить ключ</button>
        </div>
      </div></details>`,
    mount: (root) => {
      const logEl = root.querySelector<HTMLElement>("#dec-log")!;
      const listEl = root.querySelector<HTMLElement>("#rec-list")!;
      const targetEl = root.querySelector<HTMLSelectElement>("#recover-target")!;
      const progressBox = root.querySelector<HTMLElement>("#rec-progress");
      const progressFill = root.querySelector<HTMLElement>("#rec-progress-fill");
      const progressText = root.querySelector<HTMLElement>("#rec-progress-text");
      const decodeBtn = root.querySelector<HTMLButtonElement>("#decode-selected");
      const log = (s: string) => {
        logEl.textContent += "\n" + s;
        logEl.scrollTop = logEl.scrollHeight;
      };

      decodeProgressUn?.();
      decodeProgressUn = undefined;
      dragDropUn?.();
      dragDropUn = undefined;
      void onDecodeProgress((p) => {
        if (!progressBox || !progressFill || !progressText) return;
        progressBox.hidden = false;
        const pct = p.percent != null ? p.percent : p.total ? (100 * p.done) / p.total : 0;
        progressFill.style.width = `${Math.max(2, Math.min(100, pct))}%`;
        progressText.textContent = `${p.done}/${p.total}${p.queued ? ` · в очереди ${p.queued}` : ""} · ${p.name} · ${STAGE_LABEL[p.status] ?? p.status}${p.error ? `: ${p.error}` : ""}`;
      }).then((un) => {
        decodeProgressUn = un;
      });

      const loadDisk = async () => {
        const box = root.querySelector<HTMLElement>("#disk-stats");
        const total = root.querySelector<HTMLElement>("#disk-total");
        if (!box) return;
        try {
          const d = await diskStats();
          const cells: [string, number][] = [
            ["Свои записи", d.own],
            ["Присланные", d.incoming],
            ["Корзина", d.trash],
            ["Архив", d.archive],
            ["Отчёты", d.reports],
            ["База", d.database],
            ["Бэкапы", d.backups],
          ];
          box.innerHTML = cells
            .map(
              ([k, v]) =>
                `<div class="tile"><div class="k">${esc(k)}</div><div class="v" style="font-size:16px">${bytes(v)}</div></div>`,
            )
            .join("");
          if (total) total.textContent = `всего ${bytes(d.total)}`;
        } catch (e) {
          box.innerHTML = `<div class="muted" style="font-size:12px">${esc(String(e))}</div>`;
        }
      };
      root.querySelector("#disk-refresh")?.addEventListener("click", () => void loadDisk());
      void loadDisk();

      // Приём записей от Recorder.
      const ingestPort = root.querySelector<HTMLInputElement>("#ingest-port");
      const ingestToken = root.querySelector<HTMLInputElement>("#ingest-token");
      const ingestChip = root.querySelector<HTMLElement>("#ingest-chip");
      const ingestAddr = root.querySelector<HTMLElement>("#ingest-addr");
      const refreshIngest = async () => {
        try {
          const addr = await ingestStatus();
          if (ingestChip) ingestChip.textContent = addr ? "включён" : "выключен";
          if (ingestAddr) ingestAddr.textContent = addr ? `Приём: ${addr}` : "приём выключен";
        } catch {
          /* приём не запущен */
        }
      };
      void settingsGet()
        .then((st) => {
          if (ingestPort) ingestPort.value = String(st.ingest_port || 47654);
          if (ingestToken) ingestToken.value = st.ingest_token || "";
        })
        .then(refreshIngest)
        .catch(() => {});
      root.querySelector("#ingest-start")?.addEventListener("click", () => {
        void (async () => {
          try {
            const port = Number(ingestPort?.value) || 47654;
            const token = ingestToken?.value.trim() || "";
            const st = await settingsGet();
            await settingsSave(st.my_nick, st.auto_decode, st.map_stand_sec, st.map_towers, port, token);
            log(`приём записей: ${await ingestStart(port, token)}`);
            await refreshIngest();
          } catch (e) {
            log(String(e));
          }
        })();
      });
      root.querySelector("#ingest-stop")?.addEventListener("click", () => {
        void ingestStop().then(refreshIngest);
      });

      const decodeRec = async (r: Recording) => {
        log("расшифровка " + r.name);
        try {
          log(await decodePcap(r.pcap || r.path + "\\запись.pcap", r.path));
          const fresh = (await recordings(true)).find((x) => x.path === r.path);
          if (fresh) Object.assign(r, fresh);
          drawRecs();
        } catch (e) {
          log(String(e));
        }
      };
      const selected = new Set<string>();
      // По умолчанию показываем только то, что ещё требует внимания:
      // уже разобранные записи остаются в базе, но не засоряют список.
      let showAll = false;
      let query = "";
      let week = "";
      let status = "";
      let visibleRows: { r: Recording; i: number }[] = [];
      let decoding = false;
      const openDays = new Set<string>();

      const updateDecodeBtn = () => {
        if (!decodeBtn) return;
        decodeBtn.disabled = decoding;
        decodeBtn.textContent = decoding
          ? "Расшифровка…"
          : `Расшифровать выбранные${selected.size ? ` (${selected.size})` : ""}`;
      };

      const drawRecs = () => {
        for (const p of [...selected]) {
          if (!recs.some((r) => r.path === p)) selected.delete(p);
        }
        const q = query.trim().toLowerCase();
        const shown = recs
          .map((r, i) => ({ r, i }))
          .filter(({ r }) => {
            const byStatus =
              status === "pending"
                ? !r.decoded || r.busy
                : status === "decoded"
                  ? r.decoded
                  : status === "pcap"
                    ? !!r.pcap
                    : status === "all"
                      ? true
                      : showAll || !r.decoded || r.busy;
            return (
              byStatus &&
              (!q || r.name.toLowerCase().includes(q)) &&
              (!week || weekStartOf(r.started ?? 0) === week)
            );
          });
        visibleRows = shown;

        const withPcap = recs.filter((r) => r.pcap).length;
        const decoded = recs.filter((r) => r.decoded).length;
        const pending = recs.filter((r) => !r.decoded || r.busy).length;
        const incoming = recs.filter((r) => r.incoming).length;
        const totalSize = recs.reduce((a, r) => a + r.size, 0);
        const summary = root.querySelector<HTMLElement>("#rec-summary");
        if (summary) {
          summary.textContent = `${recs.length} записей · с pcap ${withPcap} · расшифровано ${decoded} · ждут ${pending} · прислано ${incoming} · ${bytes(totalSize)}`;
        }

        const rowHtml = ({ r, i }: { r: Recording; i: number }, grouped = false) => `<div class="file"${grouped ? ` style="margin-left:10px;border-left:3px solid rgba(120,150,220,.55);background:rgba(120,150,220,.05)"` : ""}>
                  <input type="checkbox" data-pick-rec="${i}" ${selected.has(r.path) ? "checked" : ""} ${r.pcap ? "" : "disabled"} title="${r.pcap ? "Отметить для расшифровки/объединения" : "Нет pcap"}" />
                  <span>${r.decoded ? "▣" : "▢"}</span><span class="nm">${esc(r.name)}</span>
                  <span class="sz">${bytes(r.size)}</span>
                  <span class="${r.excluded ? "warn-text" : r.decoded ? "ok-text" : "warn-text"}" style="font-size:11px">${r.excluded ? "не в базе" : r.decoded ? "расшифровано" : r.busy ? "пишется" : "исходная"}</span>
                  ${r.pcap ? `<button class="btn sm" data-decode="${i}">расшифровать</button>` : ""}
                  ${r.pcap ? `<button class="btn sm" data-droppcap="${i}" title="Удалить исходный pcap, оставив расшифровку и таблицы">pcap −</button>` : ""}
                  <button class="btn sm" data-open="${i}" title="Открыть папку записи">папка</button>
                  <button class="btn sm danger" data-del="${i}">удалить</button>
                </div>`;
        const groups = groupRecordingsByDay(shown);
        listEl.innerHTML = shown.length
          ? groups
              .map((g) => {
                if (g.items.length === 1) return rowHtml(g.items[0]);
                const open = openDays.has(g.key);
                const head = `<div class="file" data-day-toggle="${esc(g.key)}" style="background:rgba(120,150,220,.07);cursor:pointer">
                  <span>📁</span><span class="nm">${esc(g.label)}</span>
                  <span class="sz">${g.items.length} записей</span>
                  <span class="muted" style="font-size:11px">${open ? "свернуть" : "развернуть"}</span>
                </div>`;
                return head + (open ? g.items.map((it) => rowHtml(it, true)).join("") : "");
              })
              .join("")
          : `<div class="muted">${recs.length ? "Под фильтр ничего не подходит." : "Записей нет."}</div>`;
        listEl.querySelectorAll<HTMLElement>("[data-day-toggle]").forEach((h) => {
          h.onclick = () => {
            const key = h.dataset.dayToggle ?? "";
            if (openDays.has(key)) openDays.delete(key);
            else openDays.add(key);
            drawRecs();
          };
        });
        const countEl = root.querySelector("#rec-count");
        if (countEl) countEl.textContent = shown.length === recs.length ? String(recs.length) : `${shown.length} из ${recs.length}`;
        const allBtn = root.querySelector<HTMLElement>("#rec-show-all");
        if (allBtn) allBtn.classList.toggle("pri", showAll);
        updateDecodeBtn();
        const weekSel = root.querySelector<HTMLSelectElement>("#rec-week");
        if (weekSel) {
          const weeks = [...new Set(recs.map((r) => weekStartOf(r.started ?? 0)).filter(Boolean))].sort().reverse();
          weekSel.innerHTML =
            `<option value="">все недели</option>` +
            weeks
              .map((w) => `<option value="${w}" ${week === w ? "selected" : ""}>${weekLabel(w)}</option>`)
              .join("");
        }
        targetEl.innerHTML = recs.map((r) => `<option value="${esc(r.path)}">${esc(r.name)}</option>`).join("");
        listEl.querySelectorAll<HTMLElement>("[data-decode]").forEach((b) => {
          b.onclick = () => {
            const r = recs[Number(b.dataset.decode)];
            if (r) void decodeRec(r);
          };
        });
        listEl.querySelectorAll<HTMLElement>("[data-open]").forEach((b) => {
          b.onclick = () => {
            const r = recs[Number(b.dataset.open)];
            if (!r) return;
            void openFolder(r.path).catch((e) => log(String(e)));
          };
        });
        listEl.querySelectorAll<HTMLElement>("[data-droppcap]").forEach((b) => {
          b.onclick = async () => {
            const i = Number(b.dataset.droppcap);
            const r = recs[i];
            if (!r) return;
            if (!confirm(`Удалить pcap записи «${r.name}»?\n\nРасшифровка и таблицы останутся, но заново расшифровать запись будет нельзя.`)) return;
            try {
              log(await dropRecordingPcap(r.path));
              recs.splice(0, recs.length, ...(await recordings(true)));
              drawRecs();
            } catch (e) {
              log(String(e));
            }
          };
        });
        listEl.querySelectorAll<HTMLInputElement>("[data-pick-rec]").forEach((cb) => {
          cb.onchange = () => {
            const r = recs[Number(cb.dataset.pickRec)];
            if (!r) return;
            if (cb.checked) selected.add(r.path);
            else selected.delete(r.path);
            updateDecodeBtn();
          };
        });
        listEl.querySelectorAll<HTMLElement>("[data-del]").forEach((b) => {
          b.onclick = async () => {
            const i = Number(b.dataset.del);
            const r = recs[i];
            if (!r || !confirm(`Удалить запись «${r.name}»?\nПапка переедет в «_Удалённые» и вернётся вручную.`)) return;
            try {
              log("удалено: " + (await deleteRecording(r.path)));
              selected.delete(r.path);
              recs.splice(i, 1);
              trash = await deletedRecordings();
              drawRecs();
              drawTrash();
            } catch (e) {
              log(String(e));
            }
          };
        });
      };
      let dirs: string[] = [];
      const drawDirs = () => {
        const el = root.querySelector<HTMLElement>("#dir-list");
        if (!el) return;
        el.innerHTML = dirs
          .map(
            (d, i) => `<div class="file"><span>📁</span><span class="nm" title="${esc(d)}">${esc(d)}</span>
              <span class="sz">доп. папка</span>
              <button class="btn sm" data-rmdir="${i}">убрать</button></div>`,
          )
          .join("");
        el.querySelectorAll<HTMLElement>("[data-rmdir]").forEach((b) => {
          b.onclick = async () => {
            const dir = dirs[Number(b.dataset.rmdir)];
            if (!dir) return;
            try {
              dirs = await removeRecordingDir(dir);
              log("папка убрана: " + dir);
              recs.splice(0, recs.length, ...(await recordings(true)));
              drawRecs();
              drawDirs();
            } catch (e) {
              log(String(e));
            }
          };
        });
      };
      root.querySelector("#log-clear")?.addEventListener("click", () => {
        logEl.textContent = "готово";
      });
      root.querySelector("#derive-keys")?.addEventListener("click", async () => {
        log("ищу ключи в записях…");
        try {
          log(await deriveKeys());
          recs.splice(0, recs.length, ...(await recordings(true)));
          drawRecs();
        } catch (e) {
          log(String(e));
        }
      });
      root.querySelector("#add-dir")?.addEventListener("click", async () => {
        const dir = await pickFolder();
        if (!dir) return;
        try {
          log(await importIncomingFolder(dir));
          recs.splice(0, recs.length, ...(await recordings(true)));
          drawRecs();
        } catch (e) {
          log(String(e));
        }
      });
      root.querySelector("#pick-visible")?.addEventListener("click", () => {
        for (const { r } of visibleRows) if (r.pcap) selected.add(r.path);
        drawRecs();
      });
      root.querySelector("#pick-none")?.addEventListener("click", () => {
        selected.clear();
        drawRecs();
      });
      root.querySelector("#decode-selected")?.addEventListener("click", async () => {
        if (decoding) return;
        const list = recs.filter((r) => selected.has(r.path) && r.pcap);
        if (!list.length) {
          log("нет выбранных записей с pcap");
          return;
        }
        decoding = true;
        drawRecs();
        for (const r of list) await decodeRec(r);
        decoding = false;
        selected.clear();
        drawRecs();
      });
      root.querySelector("#merge-selected")?.addEventListener("click", async () => {
        const sources = recs.filter((r) => selected.has(r.path));
        const paths = sources
          .map((r) => r.pcap || `${r.path}\\запись.pcap`)
          .filter(Boolean);
        if (paths.length < 2) {
          log("отметьте минимум две записи с pcap для объединения");
          return;
        }
        try {
          const first = sources[0];
          const stamp = first?.started ? mskTime(first.started) : first?.name || "ГВГ";
          const whose = sources.map((r) => r.name).join(" + ");
          const short = whose.length > 140 ? whose.slice(0, 137) + "…" : whose;
          const name = prompt("Название объединённой записи", `${stamp} (${short})`);
          if (name === null) return;
          log("объединяю отмеченные записи: " + paths.length);
          const dir = await mergePcaps(paths, undefined, name);
          log("объединённая запись: " + dir);
          log(await decodePcap(`${dir}\\запись.pcap`, dir));
          // Источники больше не выбираются в разборах: их pcap уезжает
          // в `_pcap\<дата>`, а старые разборы удаляются.
          log("убираю источники: pcap в архив по датам…");
          log(await archiveMergedSources(sources.map((r) => r.path), dir));
          selected.clear();
          recs.splice(0, recs.length, ...(await recordings(true)));
          drawRecs();
        } catch (e) {
          log(String(e));
        }
      });
      root.querySelector("#add-zip")?.addEventListener("click", async () => {
        const files = await pickFiles(["zip"]);
        if (!files.length) return;
        for (const zip of files) {
          log("распаковка ZIP: " + zip);
          // Новые записи ищем по разнице путей: архив может содержать одну
          // запись, папку ника или несколько записей сразу.
          const before = new Set(recs.map((r) => r.path));
          try {
            const dir = await importIncomingZip(zip);
            log("ZIP распакован: " + dir);
            recs.splice(0, recs.length, ...(await recordings(true)));
            drawRecs();
            const added = recs.filter((r) => !before.has(r.path) && r.pcap);
            if (!added.length) {
              log("новых записей с pcap в архиве нет");
              continue;
            }
            for (const r of added) await decodeRec(r);
          } catch (e) {
            log(String(e));
          }
        }
      });
      void recordingDirs().then((list) => {
        dirs = list;
        drawDirs();
      });
      let trash: Recording[] = [];
      const drawTrash = () => {
        const list = root.querySelector<HTMLElement>("#trash-list");
        const count = root.querySelector<HTMLElement>("#trash-count");
        if (count) count.textContent = String(trash.length);
        if (!list) return;
        list.innerHTML = trash.length
          ? trash
              .map(
                (r, i) => `<div class="file">
                  <span>♻</span><span class="nm">${esc(r.name)}</span>
                  <span class="sz">${bytes(r.size)}</span>
                  <button class="btn sm" data-restore="${i}">вернуть</button>
                  <button class="btn sm danger" data-purge="${i}">удалить навсегда</button>
                </div>`,
              )
              .join("")
          : `<div class="muted" style="font-size:12px">пусто</div>`;
        list.querySelectorAll<HTMLElement>("[data-restore]").forEach((b) => {
          b.onclick = async () => {
            const r = trash[Number(b.dataset.restore)];
            if (!r) return;
            try {
              log("возврат: " + (await restoreRecording(r.path)));
              trash = await deletedRecordings();
              recs.splice(0, recs.length, ...(await recordings(true)));
              drawRecs();
              drawTrash();
            } catch (e) {
              log(String(e));
            }
          };
        });
        list.querySelectorAll<HTMLElement>("[data-purge]").forEach((b) => {
          b.onclick = async () => {
            const r = trash[Number(b.dataset.purge)];
            if (!r || !confirm(`Удалить «${r.name}» навсегда?\nВосстановить её будет нельзя.`)) return;
            try {
              log(await deleteRecordingForever(r.path));
              trash = await deletedRecordings();
              drawTrash();
            } catch (e) {
              log(String(e));
            }
          };
        });
      };
      void deletedRecordings().then((list) => {
        trash = list;
        drawTrash();
      });
      root.querySelector("#add-pcap")?.addEventListener("click", async () => {
        const files = await pickFiles(["pcap", "pcapng"]);
        if (!files.length) return;
        // Второй диалог — ключи; отмена оставляет запись без ключей.
        const keys = (await pickFiles(["txt"]))[0];
        for (const file of files) {
          try {
            log("копирую в Присланные: " + file);
            const dir = await importIncomingRecording(file, keys);
            log("папка записи: " + dir);
            log(await decodePcap(`${dir}\\запись.pcap`, dir));
            recs.splice(0, recs.length, ...(await recordings(true)));
            drawRecs();
          } catch (e) {
            log(String(e));
          }
        }
      });
      /** Объединить pcap в одну запись, расшифровать и обновить список. */
      const mergeAndDecode = async (files: string[], keys?: string) => {
        try {
          const stem = (files[0].split(/[\\/]/).pop() || "ГВГ").replace(/\.(pcapng|pcap)$/i, "");
          const name = prompt("Название объединённой записи", `${stem} — объединённая`);
          if (name === null) return;
          log("объединяю pcap: " + files.length);
          const dir = await mergePcaps(files, keys, name);
          log("объединённая запись: " + dir);
          log(await decodePcap(`${dir}\\запись.pcap`, dir));
          recs.splice(0, recs.length, ...(await recordings(true)));
          drawRecs();
        } catch (e) {
          log(String(e));
        }
      };
      root.querySelector("#merge-pcap")?.addEventListener("click", async () => {
        const files = await pickFiles(["pcap", "pcapng"]);
        if (files.length < 2) {
          log("для объединения выберите хотя бы два pcap/pcapng");
          return;
        }
        // Ключи — необязательный второй шаг; отмена оставляет рукопожатия.
        const keys = (await pickFiles(["txt"]))[0];
        await mergeAndDecode(files, keys);
      });
      // Перетаскивание файлов в окно: сразу объединяем и расшифровываем.
      if (inTauri()) {
        const dropZone = root.querySelector<HTMLElement>("#drop-zone");
        void getCurrentWebview()
          .onDragDropEvent((ev) => {
            if (!root.isConnected) {
              dragDropUn?.();
              dragDropUn = undefined;
              return;
            }
            const payload = ev.payload;
            if (payload.type === "over" || payload.type === "enter") {
              dropZone?.classList.add("over");
            } else if (payload.type === "leave") {
              dropZone?.classList.remove("over");
            } else if (payload.type === "drop") {
              dropZone?.classList.remove("over");
              const paths = payload.paths ?? [];
              const pcaps = paths.filter((p) => /\.(pcapng|pcap)$/i.test(p));
              const keys = paths.find((p) => /\.txt$/i.test(p));
              if (pcaps.length < 2) {
                log("перетащите хотя бы два pcap/pcapng (и при желании .txt с ключами)");
                return;
              }
              void mergeAndDecode(pcaps, keys);
            }
          })
          .then((un) => {
            dragDropUn = un;
          });
      }
      root.querySelector("#add-keys")?.addEventListener("click", async () => {
        for (const k of await pickFiles(["txt"])) {
          log("импорт ключей " + k);
          log(await importKeys(k));
        }
      });
      root.querySelector("#recover")?.addEventListener("click", async () => {
        const dir = targetEl.value;
        log("восстановление ключа " + dir);
        log(await recoverKey(dir));
      });
      root.querySelector<HTMLInputElement>("#rec-filter")!.oninput = (e) => {
        query = (e.target as HTMLInputElement).value;
        drawRecs();
      };
      root.querySelector<HTMLElement>("#rec-show-all")!.onclick = () => {
        showAll = !showAll;
        drawRecs();
      };
      root.querySelector<HTMLSelectElement>("#rec-week")!.onchange = (e) => {
        week = (e.target as HTMLSelectElement).value;
        drawRecs();
      };
      root.querySelector<HTMLSelectElement>("#rec-status")!.onchange = (e) => {
        status = (e.target as HTMLSelectElement).value;
        drawRecs();
      };
      drawRecs();
    },
  };
}
