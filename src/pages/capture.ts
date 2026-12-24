/** «Захват»: папка сохранения, адаптер, старт и остановка записи. */
import { captureStatus, decodePcap, defaultCaptureDir, devices, inTauri, isAdmin, liveCharacters, pickFolder, restartAsAdmin, startCapture, stopCapture } from "../api";
import type { GemSnapshot, PageResult } from "../types";
import { esc } from "../util";

export function renderCapture(): PageResult {
  return {
    html: `
      <div class="title-row"><h1>Захват</h1><span class="sub">запись трафика порта 29000</span></div>
      <div class="alert" id="cap-admin" style="display:none">
        <b>Нет прав администратора.</b> Захват трафика не запустится.
        <button class="btn sm pri" id="cap-admin-restart" style="margin-left:8px">Перезапустить от администратора</button>
      </div>
      <div class="card"><div class="hd"><span class="t">Начать запись</span><span class="right"><span class="chip ${inTauri() ? "good" : "warn"}"><span class="dot ${inTauri() ? "ok" : "warn"}"></span> ${inTauri() ? "приложение" : "браузер"}</span></span></div>
        <div class="bd">
          <div class="field"><label>Куда сохранить</label>
            <div style="display:flex;gap:8px">
              <input id="cap-dir" style="flex:1" placeholder="стандартная папка проекта" />
              <button class="btn" id="cap-pick">Выбрать папку…</button>
            </div>
            <div class="muted" style="font-size:11px">Старт записи создаёт внутри папку с датой и временем по МСК. Расшифровка идёт сразу во время записи: потоки пишутся в <code>расшифровка\\</code>, а завершённые бои Арены видны на странице «Арена» (автообновление каждые 3 с).</div>
          </div>
          <div class="field"><label>Сетевой адаптер</label>
            <select id="cap-adapter"><option value="">Все адаптеры</option></select>
          </div>
          <div class="field"><label>Порт игры</label><input value="29000" disabled /></div>
          <div style="display:flex;gap:8px">
            <button class="btn pri" id="cap-start" disabled title="Сначала запустите PW Warden от имени администратора">● Начать запись</button>
            <button class="btn" id="cap-stop">■ Остановить</button>
          </div>
          <div class="muted" id="cap-status" style="font-size:12px;margin-top:8px">запись не идёт</div>
          <div class="row" id="cap-lamps" style="display:flex;gap:14px;margin-top:6px;font-size:12px">
            <span class="muted"><span class="dot" id="lamp-hs"></span> рукопожатие: <b id="cap-hs">нет</b></span>
            <span class="muted"><span class="dot" id="lamp-keys"></span> ключи: <b id="cap-keys">0</b></span>
          </div>
        </div>
      </div>
      <div class="card"><div class="hd"><span class="t">Персонажи в записи</span><span class="right"><span class="chip" id="cap-chars-count">0</span><span class="muted" style="font-size:11px">самоцветы грёз из инвентаря</span></span></div>
        <div class="bd"><div id="cap-live-chars" class="muted" style="font-size:12px">запись не идёт</div></div>
      </div>
      <div class="card"><div class="hd"><span class="t">Живой лог</span></div>
        <div class="bd"><div class="log" id="cap-log">готово</div></div>
      </div>`,
    mount: (root) => {
      const logEl = root.querySelector<HTMLElement>("#cap-log")!;
      const log = (s: string) => {
        logEl.textContent += "\n" + s;
        logEl.scrollTop = logEl.scrollHeight;
      };
      const statusEl = root.querySelector<HTMLElement>("#cap-status")!;
      const charsBox = root.querySelector<HTMLElement>("#cap-live-chars")!;
      const charsCount = root.querySelector<HTMLElement>("#cap-chars-count")!;
      const drawLiveChars = (chars: GemSnapshot[]) => {
        charsCount.textContent = String(chars.length);
        if (!chars.length) {
          charsBox.innerHTML = `<div class="muted" style="font-size:12px">ждём данные персонажей…</div>`;
          return;
        }
        charsBox.innerHTML = `<div class="arena-scroll"><table class="gvg-table arena-table">
          <thead><tr><th>Ник</th><th>Оружие</th><th>Доспех</th><th>Реликвия</th></tr></thead>
          <tbody>${chars
            .map((c) => {
              const value = (n: number | null) => (c.has_inventory ? String(n ?? 0) : "—");
              return `<tr><td class="nm">${esc(c.character)}</td>
                <td class="num">${value(c.weapon)}</td>
                <td class="num">${value(c.armor)}</td>
                <td class="num">${value(c.relic)}</td></tr>`;
            })
            .join("")}</tbody>
        </table></div>`;
      };
      let timer: number | undefined;
      let adminUser = false;
      let charsBusy = false;
      let tick = 0;
      const refreshLiveChars = async (running: boolean) => {
        if (!running) {
          charsCount.textContent = "0";
          charsBox.innerHTML = `<div class="muted" style="font-size:12px">запись не идёт</div>`;
          return;
        }
        if (charsBusy) return;
        charsBusy = true;
        try {
          drawLiveChars(await liveCharacters());
        } catch {
          // обновление статуса не должно ломать страницу
        } finally {
          charsBusy = false;
        }
      };
      const updateStatus = async () => {
        if (!root.isConnected) {
          if (timer) window.clearInterval(timer);
          timer = undefined;
          return;
        }
        try {
          const st = await captureStatus();
          const hs = root.querySelector<HTMLElement>("#lamp-hs");
          const kl = root.querySelector<HTMLElement>("#lamp-keys");
          const hsText = root.querySelector<HTMLElement>("#cap-hs");
          const keysText = root.querySelector<HTMLElement>("#cap-keys");
          if (st.running) {
            const skipped = st.skipped > 0 ? ` · отфильтровано ${st.skipped}` : "";
            const live = st.decoded_packets != null ? ` · расшифровка live: ${st.decoded_packets} пакетов` : "";
            statusEl.textContent = `● запись: ${st.packets} пакетов · ${(st.bytes / 1024 / 1024).toFixed(1)} МБ · ${Math.floor(st.seconds)} с${skipped}${live}`;
            statusEl.className = "ok-text";
          } else {
            statusEl.textContent = "запись не идёт";
            statusEl.className = "muted";
          }
          if (tick % 2 === 0 || !st.running) void refreshLiveChars(st.running);
          tick += 1;
          const caught = st.running && st.handshakes > 0;
          if (hs) hs.className = "dot " + (caught ? "ok" : "bad");
          if (kl) kl.className = "dot " + (st.keys > 0 ? "ok" : "bad");
          if (hsText) hsText.textContent = caught ? (st.handshakes > 1 ? `поймано (${st.handshakes})` : "поймано") : "нет";
          if (keysText) keysText.textContent = String(st.keys);
        } catch (e) {
          statusEl.textContent = String(e);
        }
      };
      const startPoll = () => {
        if (timer) return;
        timer = window.setInterval(() => void updateStatus(), 1000);
        void updateStatus();
      };
      const stopPoll = () => {
        if (timer) window.clearInterval(timer);
        timer = undefined;
        void updateStatus();
      };
      void updateStatus();
      root.querySelector<HTMLElement>("#cap-admin-restart")?.addEventListener("click", () => {
        void restartAsAdmin().catch((e) => log("Не удалось перезапустить: " + String(e)));
      });
      void isAdmin().then((admin) => {
        adminUser = admin;
        const start = root.querySelector<HTMLButtonElement>("#cap-start");
        if (!start) return;
        if (admin) {
          start.disabled = false;
          start.title = "";
        } else {
          root.querySelector<HTMLElement>("#cap-admin")!.style.display = "";
          start.disabled = true;
          start.title = "Нужны права администратора";
        }
      });
      const dirInput = root.querySelector<HTMLInputElement>("#cap-dir")!;
      void defaultCaptureDir().then((dir) => {
        if (!dirInput.value) dirInput.value = dir;
      });
      void devices().then((list) => {
        const sel = root.querySelector<HTMLSelectElement>("#cap-adapter")!;
        sel.innerHTML = `<option value="">Все адаптеры</option>` +
          list.map((ip) => `<option value="${ip}">${ip}</option>`).join("");
      });
      root.querySelector("#cap-pick")?.addEventListener("click", async () => {
        const input = root.querySelector<HTMLInputElement>("#cap-dir")!;
        const dir = await pickFolder(input.value);
        if (dir) input.value = dir;
        else if (!inTauri()) log("выбор папки доступен только в приложении PW Warden");
      });
      root.querySelector("#cap-start")?.addEventListener("click", async () => {
        if (!adminUser) {
          log("Запись недоступна: запустите PW Warden от имени администратора.");
          return;
        }
        const dir = root.querySelector<HTMLInputElement>("#cap-dir")!.value;
        const sel = root.querySelector<HTMLSelectElement>("#cap-adapter")!;
        try {
          const file = await startCapture(dir, sel.value ? [sel.value] : []);
          log("запись начата: " + file);
          log("расшифровка идёт во время записи: потоки пишутся в расшифровка\\, Арена обновляется автоматически");
          startPoll();
        } catch (e) {
          log(String(e));
        }
      });
      root.querySelector("#cap-stop")?.addEventListener("click", async () => {
        try {
          const pcap = await stopCapture();
          stopPoll();
          log("запись остановлена" + (pcap ? ": " + pcap : ""));
          if (pcap) {
            log("расшифровка и разбор…");
            log(await decodePcap(pcap));
          }
        } catch (e) {
          log(String(e));
        }
      });
    },
  };
}
