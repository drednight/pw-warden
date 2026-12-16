/** «Арена»: зарезервированная страница под будущие разборы арены. */
import type { PageResult } from "../types";

export function renderArena(): PageResult {
  return {
    html: `
      <div class="title-row"><h1>Арена</h1><span class="sub">будущие разборы арены · раздел подготовлен</span></div>
      <div class="tiles">
        <div class="tile"><div class="k">Боёв</div><div class="v">—</div><div class="s">появится после разбора</div></div>
        <div class="tile"><div class="k">Участников</div><div class="v">—</div><div class="s">свои и противники</div></div>
        <div class="tile"><div class="k">Урон</div><div class="v">—</div><div class="s">по игрокам и навыкам</div></div>
        <div class="tile"><div class="k">Победы</div><div class="v">—</div><div class="s">серии и рейтинг</div></div>
      </div>
      <div class="card"><div class="hd"><span class="t">Раздел в подготовке</span><span class="right"><span class="chip warn">парсер ещё не подключён</span></span></div>
        <div class="empty">
          <b>Данных арены пока нет</b>
          Страница зарезервирована под будущие разборы арены. Когда появится разбор соответствующих пакетов,
          здесь будут бои, участники, урон, навыки, смерти, таймлайн и итоги.
        </div>
      </div>
      <div class="card"><div class="hd"><span class="t">Что планируется</span></div><div class="bd">
        <div class="filelist">
          <div class="file"><span>⚔</span><span class="nm">Список боёв</span><span class="sz">дата, режим, результат</span></div>
          <div class="file"><span>◈</span><span class="nm">Участники и составы</span><span class="sz">класс, клан, сторона</span></div>
          <div class="file"><span>✦</span><span class="nm">Урон и навыки</span><span class="sz">по игрокам и целям</span></div>
          <div class="file"><span>☠</span><span class="nm">Смерти и таймлайн</span><span class="sz">хронология боя</span></div>
          <div class="file"><span>★</span><span class="nm">Итоги и рейтинг</span><span class="sz">победы, поражения, серии</span></div>
        </div>
        <div class="muted" style="font-size:11px;margin-top:8px">
          Формат отчёта будет согласован с данными, которые удастся разобрать из записей арены.
        </div>
      </div></div>`,
  };
}
