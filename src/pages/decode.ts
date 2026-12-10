/** «Расшифровка»: все записи, сторонние файлы и ключи, восстановление ключа. */
import { pickFiles, recordings, runPwtool } from "../api";
import type { PageResult } from "../types";
import { bytes, esc } from "../util";

export async function renderDecode(): Promise<PageResult> {
  const recs = await recordings();
  return {
    html: `
      <div class="title-row"><h1>Расшифровка</h1><span class="sub">pcap / pcapng, ключи, восстановление</span></div>
      <div class="card"><div class="hd"><span class="t">Файлы записей</span><span class="right"><span class="chip">${recs.length}</span></span></div>
        <div class="bd"><div class="filelist">
          ${recs
            .map(
              (r) =>
                `<div class="file"><span>▣</span><span class="nm">${esc(r.name)}</span><span class="sz">${bytes(r.size)} · таблиц ${r.tables.length}</span><button class="btn sm" data-decode="${esc(r.path)}">расшифровать</button></div>`,
            )
            .join("") || `<div class="muted">Записей нет.</div>`}
        </div></div></div>
      <div class="card"><div class="hd"><span class="t">Сторонние файлы и ключи</span></div><div class="bd">
        <div class="filelist" id="ext-list"><div class="muted" style="font-size:12px">Можно добавить .pcap/.pcapng и keys.txt проводником.</div></div>
        <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
          <button class="btn" id="add-pcap">Добавить записи…</button>
          <button class="btn" id="add-keys">Добавить ключи…</button>
          <button class="btn" id="decode-ext">Расшифровать выбранные</button>
        </div>
      </div></div>
      <div class="card"><div class="hd"><span class="t">Восстановить ключ</span></div><div class="bd">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <label class="muted" style="font-size:12px">Запись:</label>
          <select id="recover-target" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:6px;padding:5px 8px">
            ${recs.map((r) => `<option value="${esc(r.path)}">${esc(r.name)}</option>`).join("")}
          </select>
          <button class="btn" id="recover">Восстановить ключ</button>
        </div>
      </div></div>
      <div class="card"><div class="hd"><span class="t">Журнал</span></div><div class="bd"><div class="log" id="dec-log">готово</div></div></div>`,
    mount: (root) => {
      const logEl = root.querySelector<HTMLElement>("#dec-log")!;
      const log = (s: string) => {
        logEl.textContent += "\n" + s;
        logEl.scrollTop = logEl.scrollHeight;
      };
      const ext: string[] = [];
      const drawExt = () => {
        root.querySelector<HTMLElement>("#ext-list")!.innerHTML = ext.length
          ? ext.map((f) => `<div class="file"><span>▣</span><span class="nm">${esc(f)}</span></div>`).join("")
          : `<div class="muted" style="font-size:12px">Можно добавить .pcap/.pcapng и keys.txt проводником.</div>`;
      };
      root.querySelector("#add-pcap")?.addEventListener("click", async () => {
        ext.push(...(await pickFiles(["pcap", "pcapng"])));
        drawExt();
      });
      root.querySelector("#add-keys")?.addEventListener("click", async () => {
        for (const k of await pickFiles(["txt"])) {
          log("импорт ключей " + k);
          log(await runPwtool(["keys", "import", k]));
        }
      });
      root.querySelectorAll<HTMLElement>("[data-decode]").forEach((b) => {
        b.onclick = async () => {
          const dir = b.dataset.decode!;
          log("расшифровка " + dir);
          log(await runPwtool(["decode", dir + "\\запись.pcap", dir]));
        };
      });
      root.querySelector("#decode-ext")?.addEventListener("click", async () => {
        for (const f of ext.filter((x) => /\.(pcap|pcapng)$/i.test(x))) {
          log("расшифровка " + f);
          log(await runPwtool(["decode", f]));
        }
      });
      root.querySelector("#recover")?.addEventListener("click", async () => {
        const dir = root.querySelector<HTMLSelectElement>("#recover-target")!.value;
        log("восстановление ключа " + dir);
        log(await runPwtool(["recover", dir]));
      });
    },
  };
}
