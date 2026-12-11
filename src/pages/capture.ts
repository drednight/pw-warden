/** «Захват»: папка сохранения, адаптер, старт и остановка записи. */
import { captureStatus, decodePcap, defaultCaptureDir, devices, inTauri, pickFolder, startCapture, stopCapture } from "../api";
import type { PageResult } from "../types";

export function renderCapture(): PageResult {
  return {
    html: `
      <div class="title-row"><h1>Захват</h1><span class="sub">запись трафика порта 29000</span></div>
      <div class="card"><div class="hd"><span class="t">Начать запись</span><span class="right"><span class="chip ${inTauri() ? "good" : "warn"}"><span class="dot ${inTauri() ? "ok" : "warn"}"></span> ${inTauri() ? "приложение" : "браузер"}</span></span></div>
        <div class="bd">
          <div class="field"><label>Куда сохранить</label>
            <div style="display:flex;gap:8px">
              <input id="cap-dir" style="flex:1" placeholder="стандартная папка проекта" />
              <button class="btn" id="cap-pick">Выбрать папку…</button>
            </div>
            <div class="muted" style="font-size:11px">Старт записи создаёт внутри папку с датой и временем по МСК.</div>
          </div>
          <div class="field"><label>Сетевой адаптер</label>
            <select id="cap-adapter"><option value="">Все адаптеры</option></select>
          </div>
          <div class="field"><label>Порт игры</label><input value="29000" disabled /></div>
          <div style="display:flex;gap:8px">
            <button class="btn pri" id="cap-start">● Начать запись</button>
            <button class="btn" id="cap-stop">■ Остановить</button>
          </div>
          <div class="muted" id="cap-status" style="font-size:12px;margin-top:8px">запись не идёт</div>
        </div>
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
      let timer: number | undefined;
      const updateStatus = async () => {
        if (!root.isConnected) {
          if (timer) window.clearInterval(timer);
          timer = undefined;
          return;
        }
        try {
          const st = await captureStatus();
          if (st.running) {
            statusEl.textContent = `● запись: ${st.packets} пакетов · ${(st.bytes / 1024 / 1024).toFixed(1)} МБ · ${Math.floor(st.seconds)} с`;
            statusEl.className = "ok-text";
          } else {
            statusEl.textContent = "запись не идёт";
            statusEl.className = "muted";
          }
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
        const dir = root.querySelector<HTMLInputElement>("#cap-dir")!.value;
        const sel = root.querySelector<HTMLSelectElement>("#cap-adapter")!;
        try {
          const file = await startCapture(dir, sel.value ? [sel.value] : []);
          log("запись начата: " + file);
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
