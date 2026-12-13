/** «Расшифровка»: все записи, сторонние файлы и ключи, восстановление ключа. */
import { decodePcap, deleteRecording, deletedRecordings, deriveKeys, importIncomingZip, importKeys, addRecordingDir, openFolder, pickFolder, pickFiles, recordingDirs, recordings, recoverKey, removeRecordingDir, restoreRecording } from "../api";
import type { PageResult, Recording } from "../types";
import { bytes, esc } from "../util";

export async function renderDecode(): Promise<PageResult> {
  const recs = await recordings();
  return {
    html: `
      <div class="title-row"><h1>Расшифровка</h1><span class="sub">pcap / pcapng, ключи, восстановление</span></div>
      <div class="card"><div class="hd"><span class="t">Файлы записей</span><span class="right"><button class="btn sm" id="derive-keys" title="Вывести ключи из рукопожатий в pcap">Найти ключи</button><button class="btn sm pri" id="add-zip" title="Распаковать ZIP в «Присланные» и сразу расшифровать">Добавить ZIP…</button><button class="btn sm" id="add-dir">Добавить папку…</button><span class="chip" id="rec-count">${recs.length}</span></span></div>
        <div class="bd"><div class="filelist scrolly" id="rec-list"></div>
          <div class="filelist" id="dir-list" style="margin-top:8px"></div></div></div>
      <div class="card"><div class="hd"><span class="t">Корзина</span><span class="right"><span class="chip" id="trash-count">0</span></span></div>
        <div class="bd"><div class="filelist" id="trash-list"><div class="muted" style="font-size:12px">пусто</div></div></div></div>
      <div class="card"><div class="hd"><span class="t">Сторонние файлы и ключи</span></div><div class="bd">
        <div class="filelist" id="ext-list"><div class="muted" style="font-size:12px">Можно добавить .pcap/.pcapng и keys.txt проводником; ZIP — кнопкой выше.</div></div>
        <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
          <button class="btn" id="add-pcap">Добавить записи…</button>
          <button class="btn" id="add-keys">Добавить ключи…</button>
          <button class="btn" id="decode-ext">Расшифровать выбранные</button>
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
      // Новые записи сверху; окно списка вмещает 10 строк, остальное — прокрутка.
      const drawRecs = () => {
        listEl.innerHTML = recs.length
          ? recs
              .map(
                (r, i) => `<div class="file">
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
        listEl.querySelectorAll<HTMLElement>("[data-del]").forEach((b) => {
          b.onclick = async () => {
            const i = Number(b.dataset.del);
            const r = recs[i];
            if (!r || !confirm(`Удалить запись «${r.name}»?\nПапка переедет в «_Удалённые» и вернётся вручную.`)) return;
            try {
              log("удалено: " + (await deleteRecording(r.path)));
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
      const ext: string[] = [];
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
          dirs = await addRecordingDir(dir);
          log("папка записей: " + dir);
          recs.splice(0, recs.length, ...(await recordings()));
          drawRecs();
          drawDirs();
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
      };
      void deletedRecordings().then((list) => {
        trash = list;
        drawTrash();
      });
      const drawExt = () => {
        root.querySelector<HTMLElement>("#ext-list")!.innerHTML = ext.length
          ? ext.map((f) => `<div class="file"><span>▣</span><span class="nm">${esc(f)}</span></div>`).join("")
          : `<div class="muted" style="font-size:12px">Можно добавить .pcap/.pcapng и keys.txt проводником; ZIP — кнопкой выше.</div>`;
      };
      root.querySelector("#add-pcap")?.addEventListener("click", async () => {
        ext.push(...(await pickFiles(["pcap", "pcapng"])));
        drawExt();
      });
      root.querySelector("#add-keys")?.addEventListener("click", async () => {
        for (const k of await pickFiles(["txt"])) {
          log("импорт ключей " + k);
          log(await importKeys(k));
        }
      });
      root.querySelector("#decode-ext")?.addEventListener("click", async () => {
        for (const f of ext.filter((x) => /\.(pcap|pcapng)$/i.test(x))) {
          log("расшифровка " + f);
          log(await decodePcap(f));
        }
      });
      root.querySelector("#recover")?.addEventListener("click", async () => {
        const dir = targetEl.value;
        log("восстановление ключа " + dir);
        log(await recoverKey(dir));
      });
      drawRecs();
      drawExt();
    },
  };
}
