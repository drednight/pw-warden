/** «Чат»: сообщения из записей отдельной страницей, вне разборов. */
import { chat, chatMany, recordings, saveHtmlPdf, saveTextFile } from "../api";
import { mountGrid } from "../components/grid";
import type { PageResult, TableData } from "../types";
import { esc } from "../util";

interface ChatState {
  pick: string;
  channel: string;
  /** Поиск по тексту сообщения или автору. */
  query: string;
  rows?: TableData;
  key: string;
}

export async function renderChat(): Promise<PageResult> {
  const recs = await recordings();
  return {
    html: `
      <div class="title-row"><h1>Чат</h1><span class="sub">сообщения из записей · отдельно от разборов</span></div>
      <div class="card" style="margin:0 0 10px">
        <div class="hd"><span class="t">Источник</span><span class="right" id="chat-status"></span></div>
        <div class="bd" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <select id="chat-rec" style="flex:1;min-width:260px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px">
            <option value="">— выберите запись —</option>
            <option value="__all__">Все записи с чатом (объединить)</option>
            ${recs
              .filter((r) => r.has_chat)
              .map(
                (r) =>
                  `<option value="${esc(r.path)}">${esc(r.name)}${r.excluded ? " · не в базе" : ""}</option>`,
              )
              .join("")}
          </select>
          <select id="chat-channel" style="background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px">
            <option value="">все каналы</option>
          </select>
          <input id="chat-search" placeholder="поиск по тексту или автору" style="flex:1;min-width:180px;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:7px;padding:6px 9px" />
          <button class="btn sm" id="chat-csv" disabled>⇩ CSV</button>
          <button class="btn sm" id="chat-md" disabled>⇩ Markdown</button>
          <button class="btn sm" id="chat-pdf" disabled>⇩ PDF</button>
        </div>
      </div>
      <div class="card" style="margin:0"><div class="hd"><span class="t" id="chat-title">Сообщения</span>
        <span class="right" id="chat-count"></span></div>
        <div id="chat-empty" class="empty"><b>Запись не выбрана</b>Выберите запись сверху — покажем её чат.</div>
        <div data-gridbox="chat-grid"></div>
      </div>`,
    mount: (root) => {
      const state: ChatState = { pick: "", channel: "", query: "", key: "" };
      const recSelect = root.querySelector<HTMLSelectElement>("#chat-rec")!;
      const channelSelect = root.querySelector<HTMLSelectElement>("#chat-channel")!;
      const searchInput = root.querySelector<HTMLInputElement>("#chat-search")!;
      const status = root.querySelector<HTMLElement>("#chat-status")!;
      const title = root.querySelector<HTMLElement>("#chat-title")!;
      const count = root.querySelector<HTMLElement>("#chat-count")!;
      const empty = root.querySelector<HTMLElement>("#chat-empty")!;
      const csvBtn = root.querySelector<HTMLButtonElement>("#chat-csv")!;
      const mdBtn = root.querySelector<HTMLButtonElement>("#chat-md")!;
      const pdfBtn = root.querySelector<HTMLButtonElement>("#chat-pdf")!;

      const filteredRows = (): string[][] => {
        const rows = state.rows?.rows ?? [];
        const header = state.rows?.header ?? [];
        const ch = header.indexOf("канал");
        const tx = header.indexOf("текст");
        const au = header.indexOf("автор");
        const q = state.query.trim().toLowerCase();
        return rows.filter((r) => {
          if (state.channel && (ch < 0 || r[ch] !== state.channel)) return false;
          if (!q) return true;
          const text = tx >= 0 ? (r[tx] ?? "") : "";
          const author = au >= 0 ? (r[au] ?? "") : "";
          // Весь ряд тоже участвует: поиск по времени и ID не мешает.
          return (
            text.toLowerCase().includes(q) ||
            author.toLowerCase().includes(q) ||
            r.join(" ").toLowerCase().includes(q)
          );
        });
      };

      const draw = () => {
        const rows = filteredRows();
        const header = state.rows?.header ?? [];
        channelSelect.innerHTML =
          `<option value="">все каналы</option>` +
          [...new Set((state.rows?.rows ?? []).map((r) => r[header.indexOf("канал")] ?? ""))]
            .filter(Boolean)
            .sort()
            .map((v) => `<option value="${esc(v)}" ${v === state.channel ? "selected" : ""}>${esc(v)}</option>`)
            .join("");
        count.textContent = state.rows ? `${rows.length}${rows.length === (state.rows.rows.length) ? "" : ` из ${state.rows.rows.length}`} сообщений` : "";
        empty.style.display = state.rows ? "none" : "";
        csvBtn.disabled = mdBtn.disabled = pdfBtn.disabled = !state.rows || !rows.length;
        if (!state.rows) return;
        mountGrid(root, "chat-grid", header, rows, {});
      };

      const load = async () => {
        if (!state.pick) {
          state.rows = undefined;
          state.key = "";
          title.textContent = "Сообщения";
          draw();
          return;
        }
        const key = state.pick;
        if (state.key === key && state.rows) {
          draw();
          return;
        }
        status.textContent = "читаю…";
        try {
          const paths = state.pick === "__all__"
            ? recs.filter((r) => r.has_chat && !r.excluded).map((r) => r.path)
            : [state.pick];
          if (!paths.length) throw new Error("у выбранных записей нет чата");
          state.rows = paths.length > 1 ? await chatMany(paths) : await chat(paths[0]);
          state.key = key;
          state.channel = "";
          state.query = "";
          searchInput.value = "";
          const rec = recs.find((r) => r.path === state.pick);
          title.textContent = `Сообщения · ${state.pick === "__all__" ? `все записи (${paths.length})` : rec?.name ?? ""}`;
          status.textContent = `записей: ${paths.length}`;
        } catch (e) {
          state.rows = undefined;
          status.textContent = `ошибка: ${e}`;
        }
        draw();
      };

      recSelect.onchange = () => {
        state.pick = recSelect.value;
        void load();
      };
      channelSelect.onchange = () => {
        state.channel = channelSelect.value;
        draw();
      };
      searchInput.oninput = () => {
        state.query = searchInput.value;
        draw();
      };
      csvBtn.onclick = () => {
        if (!state.rows) return;
        const rows = filteredRows();
        const lines = [state.rows.header, ...rows].map((r) =>
          r.map((c) => (/[;"\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(";"),
        );
        void saveTextFile("\uFEFF" + lines.join("\r\n"), "Чат", "csv");
      };
      mdBtn.onclick = () => {
        if (!state.rows) return;
        const header = state.rows.header;
        const rows = filteredRows();
        const text = [
          `# Чат · ${title.textContent ?? ""}`,
          "",
          `| ${header.join(" | ")} |`,
          `| ${header.map(() => "---").join(" | ")} |`,
          ...rows.map((r) => `| ${r.map((c) => c.replace(/\|/g, "\\|").replace(/\r?\n/g, " ")).join(" | ")} |`),
        ].join("\n");
        void saveTextFile(text, "Чат", "md");
      };
      pdfBtn.onclick = () => {
        if (!state.rows) return;
        const header = state.rows.header;
        const rows = filteredRows();
        const cell = (c: string) => c.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Чат</title>
<style>
  @page { size: A4; margin: 10mm; }
  body { font-family: "Segoe UI", Arial, sans-serif; color: #1b1b1b; font-size: 11px; }
  h1 { font-size: 18px; margin: 0 0 4px; } .sub { color: #666; margin-bottom: 10px; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #cfcfcf; padding: 3px 5px; vertical-align: top; }
  th { background: #efefef; text-align: left; }
  td { word-break: break-word; }
</style></head><body>
<h1>Чат · ${title.textContent ?? ""}</h1>
<div class="sub">сообщений: ${rows.length}${rows.length === state.rows.rows.length ? "" : ` из ${state.rows.rows.length}`}</div>
<table><thead><tr>${header.map((h) => `<th>${cell(h)}</th>`).join("")}</tr></thead>
<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${cell(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>
</body></html>`;
        void saveHtmlPdf(html, "Чат")
          .then((path) => (status.textContent = path ? `PDF: ${path}` : "сохранение отменено"))
          .catch((e) => (status.textContent = `ошибка PDF: ${e}`));
      };
      draw();
    },
  };
}
