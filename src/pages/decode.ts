/** «Расшифровка»: все записи, сторонние файлы и ключи, восстановление ключа. */
import { decodePcap, deleteRecording, deleteRecordingForever, deletedRecordings, deriveKeys, importIncomingFolder, importIncomingRecording, importIncomingZip, importKeys, mergePcaps, openFolder, pickFolder, pickFiles, recordingDirs, recordings, recoverKey, removeRecordingDir, restoreRecording } from "../api";
import type { PageResult, Recording } from "../types";
import { bytes, esc, mskTime } from "../util";

export async function renderDecode(): Promise<PageResult> {
  const recs = await recordings();
  return {
    html: `
      <div class="title-row"><h1>Расшифровка</h1><span class="sub">pcap / pcapng, ключи, восстановление</span></div>
      <div class="card"><div class="hd"><span class="t">Файлы записей</span><span class="right"><button class="btn sm" id="derive-keys" title="Вывести ключи из рукопожатий в pcap">Найти ключи</button><button class="btn sm pri" id="add-zip" title="Распаковать ZIP в «Присланные» и сразу расшифровать">Добавить ZIP…</button><button class="btn sm" id="add-dir" title="Скопировать выбранную папку с записями в «Присланные»">Добавить папку в Присланные…</button><button class="btn sm" id="merge-selected" title="Объединить отмеченные записи с pcap в одну">Объединить выбранные…</button><span class="chip" id="rec-count">${recs.length}</span></span></div>
        <div class="bd"><div class="filelist scrolly" id="rec-list"></div>
          <div class="filelist" id="dir-list" style="margin-top:8px"></div></div></div>
      <div class="card"><div class="hd"><span class="t">Корзина</span><span class="right"><span class="chip" id="trash-count">0</span></span></div>
        <div class="bd"><div class="filelist" id="trash-list"><div class="muted" style="font-size:12px">пусто</div></div></div></div>
      <div class="card"><div class="hd"><span class="t">Сторонние файлы и ключи</span></div><div class="bd">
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
      </div></div>
      <div class="card"><div class="hd"><span class="t">Восстановить ключ</span></div><div class="bd">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <label class="muted" style="font-size:12px">Запись:</label>
          <select id="recover-target" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px"></select>
          <button class="btn" id="recover">Восстановить ключ</button>
        </div>
      </div></div>
      <div class="card"><div class="hd"><span class="t">Журнал</span></div><div class="bd"><div class="log" id="dec-log">готово</div></div></div>`,
    mount: (root) => {
      const logEl = root.querySelector<HTMLElement>("#dec-log")!;
      const listEl = root.querySelector<HTMLElement>("#rec-list")!;
      const targetEl = root.querySelector<HTMLSelectElement>("#recover-target")!;
      const log = (s: string) => {
        logEl.textContent += "\n" + s;
        logEl.scrollTop = logEl.scrollHeight;
      };
      const decodeRec = async (r: Recording) => {
        log("расшифровка " + r.name);
        try {
          log(await decodePcap(r.pcap || r.path + "\\запись.pcap", r.path));
          const fresh = (await recordings()).find((x) => x.path === r.path);
          if (fresh) Object.assign(r, fresh);
          drawRecs();
        } catch (e) {
          log(String(e));
        }
      };
      const selected = new Set<string>();
      // Новые записи сверху; окно списка вмещает 10 строк, остальное — прокрутка.
      const drawRecs = () => {
        for (const p of [...selected]) {
          if (!recs.some((r) => r.path === p)) selected.delete(p);
        }
        listEl.innerHTML = recs.length
          ? recs
              .map(
                (r, i) => `<div class="file">
                  <input type="checkbox" data-pick-rec="${i}" ${selected.has(r.path) ? "checked" : ""} ${r.pcap ? "" : "disabled"} title="${r.pcap ? "Отметить для объединения" : "Нет pcap"}" />
                  <span>▣</span><span class="nm">${esc(r.name)}</span>
                  <span class="sz">${bytes(r.size)}</span>
                  <span class="${r.excluded ? "warn-text" : r.decoded ? "ok-text" : "warn-text"}" style="font-size:11px">${r.excluded ? "не в базе" : r.decoded ? "расшифровано" : "исходная"}</span>
                  ${r.pcap ? `<button class="btn sm" data-decode="${i}">расшифровать</button>` : ""}
                  <button class="btn sm" data-open="${i}" title="Открыть папку записи">папка</button>
                  <button class="btn sm danger" data-del="${i}">удалить</button>
                </div>`,
              )
              .join("")
          : `<div class="muted">Записей нет.</div>`;
        root.querySelector("#rec-count")!.textContent = String(recs.length);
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
        listEl.querySelectorAll<HTMLInputElement>("[data-pick-rec]").forEach((cb) => {
          cb.onchange = () => {
            const r = recs[Number(cb.dataset.pickRec)];
            if (!r) return;
            if (cb.checked) selected.add(r.path);
            else selected.delete(r.path);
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
              recs.splice(0, recs.length, ...(await recordings()));
              drawRecs();
              drawDirs();
            } catch (e) {
              log(String(e));
            }
          };
        });
      };
      root.querySelector("#derive-keys")?.addEventListener("click", async () => {
        log("ищу ключи в записях…");
        try {
          log(await deriveKeys());
          recs.splice(0, recs.length, ...(await recordings()));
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
          recs.splice(0, recs.length, ...(await recordings()));
          drawRecs();
        } catch (e) {
          log(String(e));
        }
      });
      root.querySelector("#merge-selected")?.addEventListener("click", async () => {
        const paths = recs
          .filter((r) => selected.has(r.path))
          .map((r) => r.pcap || `${r.path}\\запись.pcap`)
          .filter(Boolean);
        if (paths.length < 2) {
          log("отметьте минимум две записи с pcap для объединения");
          return;
        }
        try {
          const first = recs.find((r) => selected.has(r.path));
          const date = first?.started ? mskTime(first.started).slice(0, 10) : first?.name || "ГВГ";
          const name = prompt("Название объединённой записи", `${date} — объединённая`);
          if (name === null) return;
          log("объединяю отмеченные записи: " + paths.length);
          const dir = await mergePcaps(paths, undefined, name);
          log("объединённая запись: " + dir);
          log(await decodePcap(`${dir}\\запись.pcap`, dir));
          selected.clear();
          recs.splice(0, recs.length, ...(await recordings()));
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
            recs.splice(0, recs.length, ...(await recordings()));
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
              recs.splice(0, recs.length, ...(await recordings()));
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
            recs.splice(0, recs.length, ...(await recordings()));
            drawRecs();
          } catch (e) {
            log(String(e));
          }
        }
      });
      root.querySelector("#merge-pcap")?.addEventListener("click", async () => {
        const files = await pickFiles(["pcap", "pcapng"]);
        if (files.length < 2) {
          log("для объединения выберите хотя бы два pcap/pcapng");
          return;
        }
        // Ключи — необязательный второй шаг; отмена оставляет рукопожатия.
        const keys = (await pickFiles(["txt"]))[0];
        try {
          const stem = (files[0].split(/[\\/]/).pop() || "ГВГ").replace(/\.(pcapng|pcap)$/i, "");
          const name = prompt("Название объединённой записи", `${stem} — объединённая`);
          if (name === null) return;
          log("объединяю pcap: " + files.length);
          const dir = await mergePcaps(files, keys, name);
          log("объединённая запись: " + dir);
          log(await decodePcap(`${dir}\\запись.pcap`, dir));
          recs.splice(0, recs.length, ...(await recordings()));
          drawRecs();
        } catch (e) {
          log(String(e));
        }
      });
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
      drawRecs();
    },
  };
}
