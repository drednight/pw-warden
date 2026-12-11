import type { PageResult } from "../types";

export function renderOverview(): PageResult {
  return {
    html: `
      <div class="title-row"><h1>Обзор</h1><span class="sub">что умеет PW Warden</span></div>
      <div class="tiles">
        <div class="tile"><div class="k">Записей</div><div class="v">5</div><div class="s">в папке записей</div></div>
        <div class="tile g"><div class="k">Персонажей</div><div class="v">1 547</div><div class="s">в базе</div></div>
        <div class="tile w"><div class="k">Гильдий</div><div class="v">233</div><div class="s">с иконками</div></div>
        <div class="tile t"><div class="k">Таблиц</div><div class="v">6</div><div class="s">в последней записи</div></div>
      </div>
      <div class="card"><div class="hd"><span class="t">С чего начать</span></div><div class="bd">
        <div class="filelist">
          <div class="file"><span>◉</span><span class="nm">Захват трафика игры</span><span class="sz">порт 29000</span></div>
          <div class="file"><span>✧</span><span class="nm">Расшифровка записи</span><span class="sz">pcap / pcapng</span></div>
          <div class="file"><span>▧</span><span class="nm">Разборы: персонажи, гильдии, чат, бои</span><span class="sz">таблицы и отчёты</span></div>
          <div class="file"><span>◈</span><span class="nm">База: накопленные данные</span><span class="sz">Данные\\pwwarden.db</span></div>
        </div>
      </div></div>
      <div class="card"><div class="hd"><span class="t">Как устроено</span></div><div class="bd muted">
        Тяжёлая работа (захват, расшифровка, разбор протокола) остаётся в Rust-ядре,
        а все экраны собраны на HTML/CSS/TypeScript: макеты меняются без пересборки логики.
      </div></div>`,
  };
}
